// /api/operators — the operator list with A / B / C ratings (see shared/operators.js).
//
// GET  -> { operators: [{ id, name, rating, state, title }], updatedAt, importedAt, importedBy }
//         for every signed-in user (the Schedule's person dropdown, the rating colours
//         and the ABC Operator Program tab all read this). Admins also get phone, email
//         and the people marked inactive.
// POST -> admin only:
//   { mode:'upsert', operator:{ id?, name, rating, state, title, phone, email, active } }
//   { mode:'remove', id }
//   { mode:'import', table:[[cell,…],…], dryRun? }   a spreadsheet read into a table by
//         the browser: the ratings sheet (Name + Grade), or a people list exported from
//         Clue (no grades). shared/clue.js maps the columns. dryRun returns what would
//         happen without saving.
//   { mode:'import', rows:[{ name, rating, … }], dryRun? }   rows already in shape
//   { mode:'clue', dryRun:true }   what Clue's people would change (shared/cluePeople.js):
//         { clue: {…}, sig }. Saves nothing.
//   { mode:'clue', sig }           do it. When it would not come out as the preview with
//         that sig showed, nothing is saved and the new preview comes back with stale:true.
//         Clue itself is only ever read.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { DOC_ID, DOC_PK, CAP, readOps, emptyOps, cleanOp, publicOp, mergeImport, nameKey, newId } = require('../shared/operators');
const clue = require('../shared/clue');
const { readPeople, applyPeople, signPlan } = require('../shared/cluePeople');

const byName = (a, b) => String(a.name).localeCompare(String(b.name));

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('operators ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const { records } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();
  const admin = isAdmin(me);
  const listOut = (doc) => ({
    operators: (doc.data || []).filter((op) => admin || op.active !== false).map((op) => publicOp(op, admin)).sort(byName),
    updatedAt: doc.updatedAt || '', importedAt: doc.importedAt || '', importedBy: doc.importedBy || '',
  });

  try {
    if (method === 'GET') return json(context, 200, listOut((await readOps(records)) || emptyOps()));

    if (method !== 'POST') return json(context, 405, { error: 'Method not allowed.' });
    if (!admin) return json(context, 403, { error: 'Admin only.' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
    const mode = String(body.mode || '');

    // What an import holds is worked out once, outside the write loop.
    let rows = null, columns = null, skipped = 0;
    if (mode === 'import') {
      if (Array.isArray(body.table)) {
        const res = clue.tableToRows(body.table);
        if (res.error) return json(context, 400, { error: res.error });
        rows = res.rows; columns = res.columns; skipped = res.skipped;
      } else if (Array.isArray(body.rows)) rows = body.rows.slice(0, 5000);
      else return json(context, 400, { error: 'Nothing to import.' });
      if (!rows.length) return json(context, 400, { error: 'No people found in that file.' });
    }
    let people = null;
    if (mode === 'clue') {
      const res = await readPeople();
      if (res.error) { context.log.warn('operators clue: ' + res.error); return json(context, 503, { error: res.error }); }
      people = res.users;
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      let doc = await readOps(records);
      const fresh = !doc;
      if (fresh) doc = emptyOps();
      if (!Array.isArray(doc.data)) doc.data = [];
      const now = new Date().toISOString();
      const out = { ok: true };

      if (mode === 'upsert') {
        const op = cleanOp(body.operator);
        if (!op) return json(context, 400, { error: 'Enter the operator\'s name.' });
        const id = String((body.operator && body.operator.id) || '');
        const cur = id ? doc.data.find((x) => x.id === id) : null;
        const clash = doc.data.find((x) => x !== cur && nameKey(x.name) === nameKey(op.name));
        if (clash) return json(context, 409, { error: op.name + ' is already on the list.' });
        const active = !(body.operator && body.operator.active === false);
        if (cur) Object.assign(cur, op, { active, updatedAt: now, updatedBy: me.email });
        else {
          if (doc.data.length >= CAP) return json(context, 400, { error: 'The list is full (' + CAP + ').' });
          doc.data.push(Object.assign({ id: newId() }, op, { active, src: 'manual', createdAt: now, updatedAt: now, updatedBy: me.email }));
        }
      } else if (mode === 'remove') {
        const id = String(body.id || '');
        if (!doc.data.some((x) => x.id === id)) return json(context, 404, { error: 'Not on the list.' });
        doc.data = doc.data.filter((x) => x.id !== id);
      } else if (mode === 'import') {
        out.import = Object.assign(mergeImport(doc, rows, now, me.email), { found: rows.length, skipped, rated: rows.filter((r) => r && r.rating).length });
        if (columns) out.import.columns = columns;
        if (body.dryRun) { out.dryRun = true; return json(context, 200, out); }
        doc.importedAt = now; doc.importedBy = me.name || me.email;
      } else if (mode === 'clue') {
        out.clue = applyPeople(doc, people, now, me.email);
        out.sig = signPlan(out.clue, doc);
        if (body.dryRun || String(body.sig || '') !== out.sig) {
          if (body.dryRun) out.dryRun = true; else out.stale = true;
          return json(context, 200, out);
        }
        doc.importedAt = now; doc.importedBy = me.name || me.email;
      } else return json(context, 400, { error: 'Unknown mode.' });

      doc.updatedAt = now;
      try {
        if (fresh) await records.items.create(doc);
        else await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        return json(context, 200, Object.assign(out, listOut(doc)));
      } catch (e) {
        if (e.code !== 412 && e.code !== 409) throw e;   // raced another writer — retry
      }
    }
    return json(context, 503, { error: 'Busy — try again.' });
  } catch (e) {
    context.log.error('operators', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
