// Phone notifications (shared/push.js, /api/push) against in-memory storage and a stand-in
// for the browser makers' push services. Nothing is sent anywhere.
// Run: node dev/api-tests/push.test.js api
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const push = require(path.join(apiDir, 'shared/push.js'));

let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const b = (s) => Buffer.from(s, 'base64url');
const U = (id, name, more) => Object.assign({ id, email: id + '@example.com', name, role: 'user' }, more);
const boss = U('boss', 'Pat Boss', { role: 'admin' }), pm1 = U('pm1', 'Pam One', { pm: ['TX'] }), pm2 = U('pm2', 'Sam Two', { pm: ['TX'] }), hand = U('hand', 'Field Hand');
const T = '26-970-01';

// A made-up device: what a browser gives out, and how it reads a message.
function device(n, host) {
  const e = crypto.createECDH('prime256v1'); e.generateKeys(); const auth = crypto.randomBytes(16);
  const endpoint = 'https://' + (host || 'fcm.googleapis.com') + '/fcm/send/' + n;
  return { endpoint, sub: { endpoint, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
    open(body) {
      const salt = body.subarray(0, 16), len = body[20], as = body.subarray(21, 21 + len), data = body.subarray(21 + len), ua = e.getPublicKey();
      const hk = (i, s, inf, k) => Buffer.from(crypto.hkdfSync('sha256', i, s, inf, k));
      const ikm = hk(e.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
      const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
      d.setAuthTag(data.subarray(data.length - 16));
      const p = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]); assert.strictEqual(p[p.length - 1], 2);
      return JSON.parse(p.subarray(0, p.length - 1).toString('utf8'));
    } };
}
let posts = [], answer = {};
global.fetch = async (url, o) => { posts.push({ url: String(url), o }); const s = answer[url] || 201; if (s === 'down') throw new Error('down'); return { ok: s < 300, status: s }; };
const took = () => posts.splice(0);
const call = (u, body) => h.call('push', u, body ? { method: 'POST', body } : {});
const on = (u, d) => call(u, { mode: 'on', sub: d.sub, device: 'iPhone' });
const board = (u, body) => h.call('project-board', u, { method: 'POST', body: Object.assign({ code: T }, body) });

(async () => {
  for (const u of [boss, pm1, pm2, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: T, name: 'TEX JOB', state: 'TX' }] });

  await ok('the encryption gives the worked example in RFC 8291, byte for byte', async () => {
    const out = push.encrypt('When I grow up, I want to be a watermelon', { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, { key: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') });
    assert.strictEqual(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });
  const phone = device('a'), tablet = device('b', 'web.push.apple.com');
  await ok('turned on per device; the key is made once and its private half never leaves the server', async () => {
    assert.strictEqual((await call(null)).status, 401);
    const k = (await call(pm1)).body; assert.deepStrictEqual([b(k.publicKey).length, k.devices], [65, 0]);
    assert.strictEqual((await call(pm2)).body.publicKey, k.publicKey);
    assert.strictEqual((await on(pm1, phone)).body.devices, 1); assert.strictEqual((await on(pm1, phone)).body.devices, 1); assert.strictEqual((await on(pm1, tablet)).body.devices, 2);
    const d = (await h.records.item('push-keys', '__shared__').read()).resource.jwk.d; assert.ok(d);
    for (const r of [k, (await call(pm1)).body, (await h.call('users', boss, {})).body, (await h.call('records', boss, { query: { userId: '__shared__' } })).body]) { const s = JSON.stringify(r); assert.ok(!s.includes(d)); assert.ok(!s.includes('fcm.googleapis')); }
  });
  await ok('only the browser makers\' addresses are taken', async () => {
    for (const e of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x', '']) assert.strictEqual((await call(pm1, { mode: 'on', sub: Object.assign({}, phone.sub, { endpoint: e }) })).status, 400, e);
    assert.strictEqual((await call(pm1, { mode: 'on', sub: { endpoint: phone.endpoint, keys: { p256dh: 'x', auth: 'y' } } })).status, 400);
  });
  await ok('a test goes to all of the person\'s own devices, signed, and readable only there', async () => {
    assert.strictEqual((await call(pm1, { mode: 'test' })).body.sent, true);
    const ps = took(); assert.deepStrictEqual(ps.map((p) => p.url).sort(), [phone.endpoint, tablet.endpoint].sort());
    const p = ps.find((x) => x.url === phone.endpoint); assert.strictEqual(phone.open(p.o.body).title, 'Field Assistant'); assert.throws(() => tablet.open(p.o.body));
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(p.o.headers.Authorization), pub = b(m[4]);
    const claims = JSON.parse(b(m[2])); assert.strictEqual(claims.aud, 'https://fcm.googleapis.com'); assert.ok(claims.exp * 1000 < Date.now() + 24 * 3600e3); assert.ok(/^https:/.test(claims.sub));
    const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
    assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, b(m[3])));
    assert.strictEqual((await call(hand, { mode: 'test' })).body.sent, false);
  });
  let item;
  await ok('a scope item checked off: phones that are on get a notification, everyone else the email', async () => {
    item = (await board(boss, { mode: 'upsertTask', task: { phase: 'Scope', text: 'Lime\nthe site' } })).body.board.tasks[0];
    const r = (await board(hand, { mode: 'toggleTask', id: item.id, done: true })).body.told;
    assert.deepStrictEqual(r, { kind: 'done', to: ['Pam One', 'Sam Two'], phone: ['Pam One'], email: ['Sam Two'], missed: [], ok: true });
    const m = phone.open(took().find((x) => x.url === phone.endpoint).o.body);
    assert.deepStrictEqual([m.title, m.body, m.job], ['Scope item done', 'TEX JOB: Lime the site (checked off by Field Hand)', T]);
    assert.deepStrictEqual(h.mails.splice(0).map((x) => x.recipients), [['pm2@example.com']]);
  });
  await ok('a device that is gone is forgotten; when none can be reached the email goes instead', async () => {
    answer[phone.endpoint] = 410; answer[tablet.endpoint] = 'down';
    const r = (await board(boss, { mode: 'upsertTask', task: { phase: 'Scope', text: 'Grade', assignee: { email: pm1.email, name: pm1.name } } })).body.told;
    assert.deepStrictEqual([r.phone, r.email, r.ok], [[], ['Pam One'], true]); assert.deepStrictEqual(h.mails.splice(0).map((x) => x.recipients), [['pm1@example.com']]);
    answer = {}; took(); assert.strictEqual((await call(pm1)).body.devices, 1);
  });
  await ok('a device follows whoever turned it on last, and can be turned off', async () => {
    await on(pm2, tablet); assert.strictEqual((await call(pm1)).body.devices, 0); assert.strictEqual((await call(pm2)).body.devices, 1);
    assert.deepStrictEqual((await h.call('users', boss, {})).body.users.map((u) => [u.id, u.push]).sort(), [['boss', 0], ['hand', 0], ['pm1', 0], ['pm2', 1]]);
    await call(pm2, { mode: 'off', endpoint: tablet.endpoint }); assert.strictEqual((await call(pm2)).body.devices, 0);
  });
  console.log(passed + ' passed');
})();
