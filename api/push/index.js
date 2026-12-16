// /api/push — phone notifications for the signed-in user (shared/push.js).
//
// GET  -> { publicKey, devices }          the key a browser needs to turn them on
// POST { mode:'on', sub, device }         this device gets them, for this user only
//      { mode:'off', endpoint }           this device no longer does
//      { mode:'test' }                    one to all of the user's own devices -> { sent }
const { getContainers, getPrincipal, ensureUser, json } = require('../shared/auth');
const { getKeys, cleanSub, readSubs, addDevice, removeDevice, sendTo } = require('../shared/push');

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  try {
    const me = await ensureUser(principal, principal.email);
    if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });
    const { records } = await getContainers();
    if ((req.method || 'GET').toUpperCase() === 'GET') {
      const doc = await readSubs(records, me.id);
      return json(context, 200, { publicKey: (await getKeys(records)).publicKey, devices: ((doc && doc.subs) || []).length });
    }
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    const mode = body && typeof body === 'object' ? body.mode : '';
    if (mode === 'on') {
      const sub = cleanSub(body.sub, body.device);
      if (!sub) return json(context, 400, { error: 'This browser\'s notifications are not supported.' });
      return json(context, 200, { ok: true, devices: (await addDevice(records, me.id, sub)).length });
    }
    if (mode === 'off') {
      await removeDevice(records, String(body.endpoint || ''));
      return json(context, 200, { ok: true });
    }
    if (mode === 'test') {
      const got = await sendTo(context, records, [me.id], { title: 'Field Assistant', body: 'Notifications are working on this device.', tag: 'test' });
      return json(context, 200, { ok: true, sent: got.size > 0 });
    }
    return json(context, 400, { error: 'Unknown mode.' });
  } catch (e) {
    context.log.error('push', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
