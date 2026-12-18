// /api/equipment — the machines that can be put on the Schedule: Clue's Off-road / Heavy
// assets (see shared/clueEquipment.js). Nothing here prices anything.
//
// GET  -> { equipment: [{ id, name, make, model, year, type, cls, div }], syncedAt, syncedBy }
//         for every signed-in user.
// POST -> admin only:
//   { mode:'clue', dryRun:true }  what a sync would change: { clue: {…}, sig }. Saves nothing.
//   { mode:'clue', sig }          do it. When Clue's list is no longer the one the preview
//         with that sig showed, nothing is saved and the new preview comes back with
//         stale:true. Clue itself is only ever read.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { DOC_ID, DOC_PK, readAssets, readFleet, emptyFleet, planFleet, signFleet } = require('../shared/clueEquipment');

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('equipment ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const { records } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();
  const listOut = (doc) => ({ equipment: doc.data || [], syncedAt: doc.syncedAt || '', syncedBy: doc.syncedBy || '' });

  try {
    if (method === 'GET') return json(context, 200, listOut((await readFleet(records)) || emptyFleet()));

    if (method !== 'POST') return json(context, 405, { error: 'Method not allowed.' });
    if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
    if (String(body.mode || '') !== 'clue') return json(context, 400, { error: 'Unknown mode.' });

    const res = await readAssets();
    if (res.error) { context.log.warn('equipment clue: ' + res.error); return json(context, 503, { error: res.error }); }

    for (let attempt = 0; attempt < 5; attempt++) {
      let doc = await readFleet(records);
      const fresh = !doc;
      if (fresh) doc = emptyFleet();
      const plan = planFleet(doc, res.rows), sig = signFleet(plan);
      const units = plan.units;
      delete plan.units;
      const out = { ok: true, clue: plan, sig };
      if (body.dryRun || String(body.sig || '') !== sig) {
        if (body.dryRun) out.dryRun = true; else out.stale = true;
        return json(context, 200, out);
      }
      const now = new Date().toISOString();
      doc.data = units; doc.syncedAt = now; doc.syncedBy = me.name || me.email; doc.updatedAt = now;
      try {
        if (fresh) await records.items.create(doc);
        else await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        return json(context, 200, Object.assign(out, { done: { added: plan.add.length, removed: plan.gone.length, changed: plan.changed.length } }, listOut(doc)));
      } catch (e) {
        if (e.code !== 412 && e.code !== 409) throw e;   // raced another writer — retry
      }
    }
    return json(context, 503, { error: 'Busy — try again.' });
  } catch (e) {
    context.log.error('equipment', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
