// ============================================================================
// PHONE NOTIFICATIONS (Web Push)
// ============================================================================
// Sends a notification to the phones and computers where somebody turned them on. There
// is no outside service or account: each browser hands out an address at its own maker
// (Google, Apple, Mozilla, Microsoft), and a message encrypted for that one device is
// posted to it (RFC 8030, 8291, 8188), signed with this app's key (VAPID, RFC 8292).
//
// Kept in the records container under '__shared__':
//   'push-keys'      the app's signing key, made the first time it is needed. Losing it
//                    means everybody has to turn notifications on again, so never replace it.
//   'push:<userId>'  { userId, subs: [{ endpoint, p256dh, auth, device, at }] }
// The key and the addresses stay on the server. They are deliberately not in a field
// called `data`, which /api/records hands to an admin.
const crypto = require('crypto');

const DOC_PK = '__shared__';
const APP_URL = process.env.APP_URL || 'https://black-sky-02b506c1e.7.azurestaticapps.net';
const DEVICES = 8;              // per person, the newest
const TTL = 2 * 24 * 3600;      // a phone that is off gets it for this long
const TIMEOUT_MS = 8000;
// The only places a message is ever posted to: the browser makers' push services.
const HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const bytes = (s) => Buffer.from(String(s || ''), 'base64url');

// ---- the app's key ----
let cached = null;
async function getKeys(records) {
  if (cached) return cached;
  const read = async () => { try { return (await records.item('push-keys', DOC_PK).read()).resource || null; } catch (e) { if (e.code !== 404) throw e; return null; } };
  let doc = await read();
  if (!doc) {
    const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' });
    try { await records.items.create({ id: 'push-keys', ownerId: DOC_PK, type: 'push_keys', jwk, createdAt: new Date().toISOString() }); }
    catch (e) { if (e.code !== 409) throw e; }   // another request made it first: theirs is the one
    doc = await read();
  }
  const jwk = doc.jwk;
  cached = { key: crypto.createPrivateKey({ key: jwk, format: 'jwk' }), publicKey: b64u(Buffer.concat([Buffer.from([4]), bytes(jwk.x), bytes(jwk.y)])) };
  return cached;
}

// ---- one message for one device ----
function encrypt(text, sub, fixed) {
  const ua = bytes(sub.p256dh), auth = bytes(sub.auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.key); else ecdh.generateKeys();
  const mine = ecdh.getPublicKey(), salt = fixed ? fixed.salt : crypto.randomBytes(16);
  const hkdf = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hkdf(ecdh.computeSecret(ua), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, mine]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(5); head.writeUInt32BE(4096, 0); head[4] = mine.length;
  return Buffer.concat([salt, head, mine, body]);
}
function signature(endpoint, keys, now) {
  const part = (o) => b64u(JSON.stringify(o));
  const claim = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part({ aud: new URL(endpoint).origin, exp: Math.floor((now || Date.now()) / 1000) + 12 * 3600, sub: APP_URL });
  return 'vapid t=' + claim + '.' + b64u(crypto.sign('sha256', Buffer.from(claim), { key: keys.key, dsaEncoding: 'ieee-p1363' })) + ', k=' + keys.publicKey;
}

// ---- who has it turned on, where ----
const docId = (userId) => 'push:' + userId;
async function readSubs(records, userId) {
  try { return (await records.item(docId(userId), DOC_PK).read()).resource || null; } catch (e) { if (e.code !== 404) throw e; return null; }
}
// What a browser sent -> a subscription, or null when it is not one this app may post to.
function cleanSub(raw, device) {
  const s = raw && typeof raw === 'object' ? raw : {}, k = s.keys || {};
  let url;
  try { url = new URL(String(s.endpoint || '')); } catch (e) { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || !HOSTS.some((h) => h.test(url.hostname)) || url.href.length > 1000) return null;
  if (bytes(k.p256dh).length !== 65 || bytes(k.p256dh)[0] !== 4 || bytes(k.auth).length !== 16) return null;
  return { endpoint: url.href, p256dh: String(k.p256dh), auth: String(k.auth), device: String(device || '').replace(/[^\w .-]/g, '').slice(0, 30) };
}
async function change(records, userId, fn) {
  for (let i = 0; i < 5; i++) {
    let doc = await readSubs(records, userId);
    const fresh = !doc;
    if (fresh) doc = { id: docId(userId), ownerId: DOC_PK, type: 'push_subs', userId, subs: [] };
    const before = JSON.stringify(doc.subs);
    doc.subs = fn(doc.subs || []);
    if (JSON.stringify(doc.subs) === before) return doc.subs;
    doc.updatedAt = new Date().toISOString();
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return doc.subs;
    } catch (e) { if (e.code !== 412 && e.code !== 409) throw e; }
  }
  throw new Error('push doc contention');
}
async function allSubs(records) {
  return (await records.items.query({ query: "SELECT * FROM c WHERE c.ownerId = @o AND c.type = 'push_subs'", parameters: [{ name: '@o', value: DOC_PK }] }, { partitionKey: DOC_PK }).fetchAll()).resources;
}
// A device belongs to whoever turned it on last: taken off everybody else.
async function removeDevice(records, endpoint, except) {
  for (const d of await allSubs(records)) {
    if (d.userId !== except && (d.subs || []).some((s) => s.endpoint === endpoint)) await change(records, d.userId, (xs) => xs.filter((s) => s.endpoint !== endpoint));
  }
}
async function addDevice(records, userId, sub) {
  await removeDevice(records, sub.endpoint, userId);
  return change(records, userId, (xs) => {
    const old = xs.find((s) => s.endpoint === sub.endpoint);
    if (old && old.p256dh === sub.p256dh && old.auth === sub.auth) return xs;
    return xs.filter((s) => s.endpoint !== sub.endpoint).concat(Object.assign({}, sub, { at: new Date().toISOString() })).slice(-DEVICES);
  });
}

// Sends { title, body, job?, tag? } to every device of these people. -> Set of the user
// ids it reached on at least one. A device that is gone is forgotten. Never throws for
// one device's sake.
async function sendTo(context, records, userIds, message) {
  const reached = new Set();
  const docs = (await Promise.all(userIds.map((id) => readSubs(records, id)))).filter((d) => d && (d.subs || []).length);
  if (!docs.length) return reached;
  const keys = await getKeys(records), text = JSON.stringify(message);
  await Promise.all(docs.map((d) => Promise.all(d.subs.map(async (s) => {
    try {
      const r = await fetch(s.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS), body: encrypt(text, s),
        headers: { Authorization: signature(s.endpoint, keys), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(TTL), Urgency: 'high' } });
      if (r.ok) { reached.add(d.userId); return; }
      if (r.status === 404 || r.status === 410) await change(records, d.userId, (xs) => xs.filter((x) => x.endpoint !== s.endpoint));
      else context.log.warn('push ' + new URL(s.endpoint).hostname + ' answered ' + r.status);
    } catch (e) { context.log.warn('push: ' + (e.message || e)); }
  }))));
  return reached;
}

module.exports = { getKeys, encrypt, signature, cleanSub, readSubs, allSubs, addDevice, removeDevice, sendTo };
