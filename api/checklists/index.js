// /api/checklists — the checklists jobs are given, per state (see shared/checklists.js).
//
// GET  -> { lists: { TX: { '<list>': [items] }, CA: { … } }, names: ['Set up the job', …,
//           '1st move', '2nd move', '3rd move'], startKey, startPhases, updated, canEdit: ['TX','CA'] }
//         for every signed-in user. The first read makes the doc: Texas = the built-in
//         lists, California = a copy of them.
// POST -> { state: 'TX'|'CA', list: '<name>', items: ['…'] } replaces one list.
//         Admins, and that state's schedule editors. Applies to jobs given the
//         checklist from then on; a checklist already on a job is not changed.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { DOC_ID, DOC_PK, STATES, LIST_NAMES, seeded, listsFor, readChecklists, cleanItems } = require('../shared/checklists');
const { START_KEY, START_PHASES } = require('../shared/boardTemplates');
const { schedStates } = require('../shared/schedule');

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('checklists ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const { records } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();
  const canEdit = isAdmin(me) ? STATES.slice() : schedStates(me);
  const out = (doc) => ({
    lists: { TX: listsFor(doc, 'TX'), CA: listsFor(doc, 'CA') },
    names: LIST_NAMES, startKey: START_KEY, startPhases: START_PHASES,
    updated: (doc && doc.updated) || {}, canEdit,
  });
  // The doc, made on first use so California holds its own copy from the start.
  const load = async () => {
    let doc = await readChecklists(records);
    if (doc) return doc;
    try { await records.items.create(seeded(new Date().toISOString())); } catch (e) { if (e.code !== 409) throw e; }
    return readChecklists(records);
  };

  try {
    if (method === 'GET') return json(context, 200, out(await load()));
    if (method !== 'POST') return json(context, 405, { error: 'Method not allowed.' });

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
    const state = String(body.state || '');
    const list = String(body.list || '');
    if (!STATES.includes(state)) return json(context, 400, { error: 'State must be TX or CA.' });
    if (!LIST_NAMES.includes(list)) return json(context, 400, { error: 'Unknown checklist.' });
    if (!canEdit.includes(state)) return json(context, 403, { error: 'Only admins and the ' + (state === 'TX' ? 'Texas' : 'California') + ' schedule editors can change these checklists.' });
    if (!Array.isArray(body.items)) return json(context, 400, { error: 'items required.' });
    const items = cleanItems(body.items);

    for (let attempt = 0; attempt < 5; attempt++) {
      const doc = await load();
      if (!doc[state] || typeof doc[state] !== 'object') doc[state] = {};
      doc[state][list] = items;
      if (!doc.updated || typeof doc.updated !== 'object') doc.updated = {};
      doc.updated[state] = { at: new Date().toISOString(), by: me.name || me.email, list };
      try {
        await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        return json(context, 200, Object.assign({ ok: true }, out(doc)));
      } catch (e) {
        if (e.code !== 412) throw e;   // raced another writer — retry
      }
    }
    return json(context, 503, { error: 'Busy — try again.' });
  } catch (e) {
    context.log.error('checklists', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
