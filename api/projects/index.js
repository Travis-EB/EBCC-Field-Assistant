// /api/projects — shared Job Books project list (visible to every signed-in user).
//
// GET    -> { projects: [{ code, name, createdAt, createdBy, links }] } (seeds on first use)
// POST   -> { code, name } creates a project (any signed-in user)
// POST   -> { mode:'addLink', code, name, url } adds a Procore/Autodesk-style
//           link to a project (any signed-in user); mode:'removeLink' is admin only
// POST   -> { mode:'setArchived', code, archived } deactivates / reactivates a project
//           (admin only). A deactivated project keeps everything; the app lists it in
//           its own bucket and leaves it out of the project pickers.
// POST   -> { mode:'setMoves', code, moves:[{start,finish} x3] } saves the job's move
//           dates (first, second and third move). The job is then in whichever move
//           the dates say, and its board follows (see shared/schedule.js moveByDates).
//           GET returns every project's `moves` (and `movesSet` once they are saved).
// POST   -> { mode:'setRetention', code, billed } marks a job's retention as billed
//           (admin only). The job comes off the Schedule; nothing else about it changes,
//           and clearing the mark puts it back.
// POST   -> { mode:'clue', dryRun:true } what Clue's projects would change (admin only,
//           shared/clueProjects.js): { clue: {…}, sig }. Saves nothing.
//           { mode:'clue', sig, add:[codes], rename:[codes] } does the picked parts of that
//           preview. When Clue or the list changed since, nothing is saved and the new
//           preview comes back with stale:true. Clue itself is only ever read.
// POST   -> { mode:'restore', code } brings a deleted project back (admin only)
// DELETE -> ?code= takes a project off the list (admin only). Nothing is destroyed:
//           the project's record moves to `deleted` on the same doc and its files stay
//           in blob storage, so 'restore' brings back the project exactly as it was.
//           GET returns the deleted ones to admins as `deleted`.
//
// WHO MAY CHANGE A SCHEDULE: setSchedule, setMoves and setDates are for the schedule
// editors of the job's state only (shared/schedule.js canSchedule) — not admins as
// such. Everyone else reads.
//
// Stored as ONE doc in the records container under ownerId '__shared__', so it
// never collides with per-user record queries. Writes use etag-checked replace
// with retries (same pattern as the ticket-number counter).
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { getJobBooksContainer, safeName } = require('../shared/blob');
const { DOC_ID, DOC_PK, readDoc, findProject, updateProject } = require('../shared/projects');
const { readProjects, planProjects, applyProjects, signProjects } = require('../shared/clueProjects');
const { seedStartChecklist, syncBoardMove, isScope, moveScope, moveScopeEntries } = require('../shared/board');
const { movesOf, movesSaved, cleanMoves, spanOf, moveByDates, canSchedule, NOT_EDITOR } = require('../shared/schedule');

// Starter job books provided by Travis (2026-08)
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
// What can go on a job's schedule. Anything else is read as a machine (the only
// other kind there was before materials). Scope items were a kind until 2026-12:
// they are on the job's Scope/Action Items list now (shared/board.js). A schedule
// never holds one any more — those already saved are moved across as the project
// list is read, and one sent by an older copy of the app is turned into a note.
const SCHEDULE_KINDS = ['machine', 'person', 'material'];

const SEED = [
  ['26-292-03', 'PROSPER RETAIL'],
  ['26-120-03', 'PEPSI CO. TENANT IMPROVEMENTS'],
  ['26-100-03', 'NL35 III PH 1 - SITE & BUILDING 7'],
  ['26-086-03', 'ACN 6 - SHELL'],
  ['26-028-03', 'STREAM HYDE RANCH - PUBLIC'],
  ['26-027-03', 'STREAM HYDE RANCH - PRIVATE'],
  ['26-013-03', 'CORE 5 PLEASANT RUN'],
  ['25-324-03', 'CONSTELLATION ROCK ISLAND'],
  ['25-316-03', 'DFW NORTHWEST DISTRIBUTION aka CORINTH SPEC'],
  ['25-267-03', 'MEDLINE at CROSSROADS 5'],
  ['25-253-03', 'PRESTON CROSSROADS'],
  ['25-251-03', 'NORTHLAKE 35 LOGISTICS PARK III'],
  ['26-179-02', 'HIGHGROVE 1B'],
  ['26-079-02', 'THE HUB @ ONT, BUILDING 9 FINE GRADE'],
  ['26-078-02', 'THE HUB @ ONT, BUILDING 8 FINE GRADE'],
  ['26-077-02', 'THE HUB @ ONT, BUILDING 7 FINE GRADE'],
  ['26-076-02', 'THE HUB @ ONT, BUILDING 6 FINE GRADE'],
  ['26-075-02', 'THE HUB @ ONT, BUILDING 5 FINE GRADE'],
  ['26-059-02', 'JENSEN INFRASTRUCTURE'],
  ['26-050-02', 'THE HUB @ ONT - PHASE 2 POTHOLING'],
  ['26-007-02', 'EASTVALE SQUARE PHASE C'],
  ['25-309-02', 'EASTVALE SQUARE PHASE 2'],
  ['25-079-02', 'FOX FIELD WEST BUILDING 1'],
  ['25-033-02', 'DISTRICT 6 NORTH'],
  ['24-926-00', 'WEST CREEK'],
  ['24-279-02', 'AMAZON HESPERIA CAZ5'],
];

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });

  let me;
  try {
    me = await ensureUser(principal, principal.email);
  } catch (e) {
    context.log.error('projects ensureUser', e);
    return json(context, 500, { error: 'Server error.' });
  }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const { records } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();

  try {
    if (method === 'GET') {
      let doc = await readDoc(records);
      if (!doc) {
        doc = {
          id: DOC_ID, ownerId: DOC_PK, type: 'projects',
          data: SEED.map(([code, name]) => ({
            code, name, createdAt: new Date().toISOString(), createdBy: 'seed',
          })),
        };
        try { await records.items.create(doc); } catch (e) { if (e.code !== 409) throw e; doc = await readDoc(records); }
      }
      // Per-book file totals (one container listing, grouped by project prefix)
      const sizes = {};
      try {
        const container = await getJobBooksContainer();
        for await (const blob of container.listBlobsFlat()) {
          const seg = blob.name.split('/')[0];
          if (!sizes[seg]) sizes[seg] = { n: 0, b: 0, t: 0 };
          sizes[seg].n++;
          sizes[seg].b += blob.properties.contentLength || 0;
          // newest upload — feeds the "Most recent" sort in Job Books
          const t = blob.properties.lastModified ? +new Date(blob.properties.lastModified) : 0;
          if (t > sizes[seg].t) sizes[seg].t = t;
        }
      } catch (e) { /* blob not configured — totals stay zero */ }
      // Action-item summaries from the per-job board docs (one cheap
      // single-partition query) so the Active Jobs board can show "3 open".
      const boards = {};
      try {
        const q = { query: "SELECT c.code, c.summary FROM c WHERE c.ownerId = @pk AND c.type = 'project_board'", parameters: [{ name: '@pk', value: DOC_PK }] };
        const { resources } = await records.items.query(q, { partitionKey: DOC_PK }).fetchAll();
        resources.forEach((b) => { if (b && b.code) boards[String(b.code).toLowerCase()] = b.summary || null; });
      } catch (e) { context.log.warn('projects board join: ' + (e.message || e)); }
      // Scope items still sitting on a schedule go to the job's action items (a few jobs per request;
      // the rest on the next). Whether or not that worked, the list never shows one.
      let moved = 0;
      for (const p of (doc.data || [])) {
        if (!p || !Array.isArray(p.schedule) || !p.schedule.some(isScope)) continue;
        if (moved < 5) { moved++; try { await moveScopeEntries(records, p); } catch (e) { context.log.warn('projects scope move: ' + (e.message || e)); } }
        p.schedule = p.schedule.filter((e) => !isScope(e));
      }
      // A job with move dates is in the move the dates say. Its board normally catches
      // up when somebody opens the job; a job on the schedule whose board is behind
      // (a finish date passed overnight) is brought up here, a few per request.
      let synced = 0;
      for (const p of (doc.data || [])) {
        if (synced >= 6) break;
        if (!p || !p.active || p.archived || p.retentionBilled) continue;
        const mv = moveByDates(p);
        const key = String(p.code).toLowerCase();
        if (!mv || (boards[key] ? boards[key].move === mv : mv < 2)) continue;
        synced++;
        try { const sum = await syncBoardMove(records, p); if (sum) boards[key] = sum; }
        catch (e) { context.log.warn('projects move sync: ' + (e.message || e)); }
      }
      const list = (doc.data || []).map((p) => {
        const s = sizes[safeName(p.code)] || { n: 0, b: 0, t: 0 };
        const board = boards[String(p.code).toLowerCase()] || null;
        return Object.assign({}, p, { fileCount: s.n, totalSize: s.b, lastFileAt: s.t ? new Date(s.t).toISOString() : '', board,
          moves: movesOf(p, board && board.move), movesSet: movesSaved(p) });
      }).sort((a, b) => String(b.code).localeCompare(String(a.code), undefined, { numeric: true }));
      const out = { projects: list };
      // Deleted projects are only ever shown to admins, who can restore them.
      if (isAdmin(me)) {
        out.deleted = (Array.isArray(doc.deleted) ? doc.deleted : []).filter((p) => p && p.code).map((p) => {
          const s = sizes[safeName(p.code)] || { n: 0, b: 0, t: 0 };
          return { code: p.code, name: p.name, state: p.state || '', archived: !!p.archived, deletedAt: p.deletedAt || '', deletedBy: p.deletedBy || '', fileCount: s.n, totalSize: s.b };
        }).sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
      }
      return json(context, 200, out);
    }

    if (method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }

      // ---- project links (Procore / Autodesk / etc.) ----
      const mode = String((body && body.mode) || '');

      // Schedule changes: only the schedule editors for the job's state.
      if (mode === 'setSchedule' || mode === 'setMoves' || mode === 'setDates') {
        const cur = findProject(await readDoc(records), String((body && body.code) || '').trim());
        if (cur && !canSchedule(me, cur)) return json(context, 403, { error: NOT_EDITOR });
      }

      // ---- state (CA/TX) — picks the calculator rate library for the job ----
      if (mode === 'setState') {
        const code = String((body && body.code) || '').trim();
        const state = String((body && body.state) || '').toUpperCase();
        if (!code) return json(context, 400, { error: 'code required.' });
        if (state !== 'CA' && state !== 'TX') return json(context, 400, { error: 'State must be CA or TX.' });
        const p = await updateProject(records, code, (x) => { x.state = state; x.stateSetBy = me.email; x.stateSetAt = new Date().toISOString(); });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        return json(context, 200, { ok: true, state });
      }

      // ---- start / finish dates — drive the Active Jobs board colours ----
      if (mode === 'setDates') {
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
        const start = String((body && body.start) || '');
        const finish = String((body && body.finish) || '');
        if (start && !DATE_RE.test(start)) return json(context, 400, { error: 'Bad start date.' });
        if (finish && !DATE_RE.test(finish)) return json(context, 400, { error: 'Bad finish date.' });
        if (start && finish && finish < start) return json(context, 400, { error: 'Finish is before start.' });
        // Only copies of the app from before move dates send this. Once a job has move
        // dates, its one start / finish is worked out from them and cannot be set apart.
        let hasMoves = false;
        const p = await updateProject(records, code, (x) => {
          hasMoves = movesSaved(x);
          if (hasMoves) return;
          x.start = start; x.finish = finish;
          x.datesSetBy = me.email; x.datesSetAt = new Date().toISOString();
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        if (hasMoves) return json(context, 409, { error: 'This job now has move dates — refresh the app to change them.' });
        return json(context, 200, { ok: true, start, finish });
      }

      // ---- move dates — first, second and third move, each with a start and a finish ----
      if (mode === 'setMoves') {
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const res = cleanMoves(body && body.moves);
        if (res.error) return json(context, 400, { error: res.error });
        const span = spanOf(res.moves);
        const p = await updateProject(records, code, (x) => {
          x.moves = res.moves; x.movesSetBy = me.email; x.movesSetAt = new Date().toISOString();
          // one start / finish for the whole job, for copies of the app from before move dates
          x.start = span.start; x.finish = span.finish;
          x.datesSetBy = me.email; x.datesSetAt = x.movesSetAt;
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        const out = { ok: true, moves: res.moves, movesSet: true, start: span.start, finish: span.finish, move: moveByDates(p) };
        // The dates may have put the job in another move: bring its board along now
        // (adds that move's checklist the first time). If that fails the dates are
        // still saved, and the board catches up the next time it is opened.
        try { const sum = await syncBoardMove(records, p); if (sum) out.board = sum; }
        catch (e) { context.log.warn('projects setMoves board: ' + (e.message || e)); }
        return json(context, 200, out);
      }

      // ---- foreman — one of the Field Assistant accounts ----
      if (mode === 'setForeman') {
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const email = String((body && body.email) || '').trim().toLowerCase();
        const name = String((body && body.name) || '').trim().slice(0, 80);
        if (email && !/^[^ @]+@[^ @]+[.][^ @]+$/.test(email)) return json(context, 400, { error: 'Bad email.' });
        const p = await updateProject(records, code, (x) => {
          if (!email) { delete x.foreman; }
          else { x.foreman = { email, name: name || email, setBy: me.email, setAt: new Date().toISOString() }; }
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        return json(context, 200, { ok: true, foreman: p.foreman || null });
      }

      // ---- active flag (Active Jobs tab) — admin promotes / demotes ----
      if (mode === 'setActive') {
        if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const active = !!(body && body.active);
        let wasActive = false;
        const p = await updateProject(records, code, (x) => {
          wasActive = !!x.active;
          if (active) { x.active = true; x.activeSetBy = me.email; x.activeSetAt = new Date().toISOString(); }
          else { delete x.active; delete x.activeSetBy; delete x.activeSetAt; }
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        const out = { ok: true, active };
        // A job going active gets the job start-up checklist on its action items —
        // once per job. If that write fails the job is still active; an admin can
        // add the checklist from the Action Items tab.
        if (active && !wasActive) {
          try {
            const seeded = await seedStartChecklist(records, p, me);
            out.checklistAdded = seeded.added;
            if (seeded.summary) out.board = seeded.summary;
          } catch (e) { context.log.warn('projects start checklist: ' + (e.message || e)); }
        }
        return json(context, 200, out);
      }

      // ---- retention billed (admin) — the last step of a job. It stays on the Schedule
      //      from the day an admin puts it there until this is marked; the mark takes it
      //      off (its schedule, board and files stay) and clearing it puts it back.
      if (mode === 'setRetention') {
        if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const billed = !!(body && body.billed);
        const p = await updateProject(records, code, (x) => {
          if (billed) x.retentionBilled = { at: new Date().toISOString(), by: me.email };
          else delete x.retentionBilled;
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        return json(context, 200, { ok: true, retentionBilled: p.retentionBilled || null });
      }

      // ---- deactivate / reactivate (admin) — a finished job moves to the Deactivated
      //      bucket in Job Books and out of the pickers. Nothing else about it changes:
      //      files, links, board, schedule and its Active Jobs flag all stay as they are.
      if (mode === 'setArchived') {
        if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const archived = !!(body && body.archived);
        const p = await updateProject(records, code, (x) => {
          if (archived) { x.archived = true; x.archivedBy = me.email; x.archivedAt = new Date().toISOString(); }
          else { delete x.archived; delete x.archivedBy; delete x.archivedAt; }
        });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        return json(context, 200, { ok: true, archived, archivedAt: p.archivedAt || '', archivedBy: p.archivedBy || '' });
      }

      // ---- sync projects from Clue (admin) ----
      if (mode === 'clue') {
        if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const got = await readProjects();
        if (got.error) { context.log.warn('projects clue: ' + got.error); return json(context, 503, { error: got.error }); }
        for (let attempt = 0; attempt < 5; attempt++) {
          const doc = await readDoc(records);
          if (!doc) return json(context, 404, { error: 'No projects.' });
          if (!Array.isArray(doc.data)) doc.data = [];
          const plan = planProjects(doc, got.rows), sig = signProjects(plan), out = { ok: true, clue: plan, sig };
          if (body.dryRun || String(body.sig || '') !== sig) {
            if (body.dryRun) out.dryRun = true; else out.stale = true;
            return json(context, 200, out);
          }
          out.done = applyProjects(doc, plan, body, me, new Date().toISOString());
          try {
            await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
            return json(context, 200, out);
          } catch (e) {
            if (e.code !== 412) throw e;   // raced another writer — retry
          }
        }
        return json(context, 500, { error: 'Busy — try again.' });
      }

      // ---- bring a deleted project back (admin) ----
      if (mode === 'restore') {
        if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        for (let attempt = 0; attempt < 5; attempt++) {
          const doc = await readDoc(records);
          if (!doc) return json(context, 404, { error: 'No projects.' });
          const bin = Array.isArray(doc.deleted) ? doc.deleted : [];
          const p = bin.find((x) => x && same(x.code, code));
          if (!p) return json(context, 404, { error: 'That project is not in the deleted list.' });
          doc.data = doc.data || [];
          if (doc.data.some((x) => x && same(x.code, code))) return json(context, 409, { error: 'A project with that job number is already on the list.' });
          doc.deleted = bin.filter((x) => x !== p);
          delete p.deletedAt; delete p.deletedBy;
          p.restoredAt = new Date().toISOString(); p.restoredBy = me.email;
          doc.data.push(p);
          try {
            await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
            return json(context, 200, { ok: true, project: { code: p.code, name: p.name } });
          } catch (e) {
            if (e.code === 412) continue; // raced another writer — retry
            throw e;
          }
        }
        return json(context, 500, { error: 'Busy — try again.' });
      }

      // ---- job schedule: machines, personnel and materials with date ranges ----
      if (mode === 'setSchedule') {
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
        const raw = Array.isArray(body && body.schedule) ? body.schedule.slice(0, 300) : [];
        const schedule = [];
        const scopeIn = [];   // scope items from an older copy of the app: they go to its action items instead
        for (const it of raw) {
          if (!it || typeof it !== 'object') continue;
          const start = String(it.start || '');
          const end = String(it.end || '');
          if (!DATE_RE.test(start)) continue;
          if (end && (!DATE_RE.test(end) || end < start)) continue;
          if (isScope(it)) { scopeIn.push({ id: String(it.id || '').slice(0, 40), name: String(it.name || '').trim().slice(0, 80), amount: String(it.amount || '').replace(/\s+/g, ' ').trim().slice(0, 40), start, end, note: String(it.note || '').trim().slice(0, 200) }); continue; }
          const kind = SCHEDULE_KINDS.includes(it.kind) ? it.kind : 'machine';
          const entry = {
            id: String(it.id || '').slice(0, 40) || Math.random().toString(36).slice(2, 10),
            kind,
            name: String(it.name || '').trim().slice(0, 80),
            // machines carry a unit count (8 scrapers = one entry, qty 8)
            qty: kind === 'machine' ? Math.min(99, Math.max(1, parseInt(it.qty, 10) || 1)) : 1,
            start, end,
            note: String(it.note || '').trim().slice(0, 200),
            // a person may be linked to one machine entry (operator / crew on it)
            linkId: kind === 'person' ? String(it.linkId || '').slice(0, 40) : '',
          };
          // a person picked from the operator list carries that operator's id; the name
          // is kept alongside so the entry still reads if they come off the list
          if (kind === 'person') {
            const empId = String(it.empId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
            if (empId) entry.empId = empId;
          }
          // a machine may name one specific unit ("772-14") instead of just its class —
          // optional, meant for blades and dozers. A named unit is one machine.
          if (kind === 'machine') {
            const unit = String(it.unit || '').replace(/\s+/g, ' ').trim().slice(0, 24);
            if (unit) { entry.unit = unit; entry.qty = 1; }
          }
          // materials carry a free-text amount ("400 tons")
          if (kind === 'material') {
            const amount = String(it.amount || '').replace(/\s+/g, ' ').trim().slice(0, 40);
            if (amount) entry.amount = amount;
          }
          schedule.push(entry);
        }
        const machineIds = new Set(schedule.filter((x) => x.kind === 'machine').map((x) => x.id));
        schedule.forEach((x) => { if (!x.linkId || !machineIds.has(x.linkId)) delete x.linkId; });
        if (schedule.some((x) => !x.name)) return json(context, 400, { error: 'Every entry needs a name.' });
        const p = await updateProject(records, code, (x) => { x.schedule = schedule; x.scheduleSetBy = me.email; x.scheduleSetAt = new Date().toISOString(); });
        if (!p) return json(context, 404, { error: 'Project not found.' });
        if (scopeIn.length) { try { await moveScope(records, p.code, scopeIn); } catch (e) { context.log.warn('projects scope divert: ' + (e.message || e)); } }
        return json(context, 200, { ok: true, schedule });
      }

      // ---- per-project fuel price (drives CA equipment rate escalation) ----
      if (mode === 'setFuel') {
        const code = String((body && body.code) || '').trim();
        if (!code) return json(context, 400, { error: 'code required.' });
        const raw = body && body.fuelRate;
        const clearing = raw === '' || raw == null;
        const f = Math.round(parseFloat(raw) * 100) / 100;
        if (!clearing && !(isFinite(f) && f > 0 && f < 100)) {
          return json(context, 400, { error: 'Enter a fuel price like 4.25 (or leave empty to clear).' });
        }
        for (let attempt = 0; attempt < 5; attempt++) {
          const doc = await readDoc(records);
          if (!doc) return json(context, 404, { error: 'No projects.' });
          const p = (doc.data || []).find((x) => x && String(x.code).toLowerCase() === code.toLowerCase());
          if (!p) return json(context, 404, { error: 'Project not found.' });
          if (clearing) {
            delete p.fuelRate; delete p.fuelSetBy; delete p.fuelSetAt;
          } else {
            p.fuelRate = f;
            p.fuelSetBy = me.email;
            p.fuelSetAt = new Date().toISOString();
          }
          try {
            await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
            return json(context, 200, { ok: true, fuelRate: clearing ? null : f });
          } catch (e) {
            if (e.code === 412) continue; // raced another writer — retry
            throw e;
          }
        }
        return json(context, 500, { error: 'Busy — try again.' });
      }
      if (mode === 'addLink' || mode === 'removeLink') {
        if (mode === 'removeLink' && !isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
        const code = String((body && body.code) || '').trim();
        let url = String((body && body.url) || '').trim().slice(0, 500);
        const name = String((body && body.name) || '').trim().slice(0, 80);
        if (!code || !url) return json(context, 400, { error: 'code and url required.' });
        if (mode === 'addLink') {
          if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
          try { new URL(url); } catch (_) { return json(context, 400, { error: 'That is not a valid link.' }); }
        }
        for (let attempt = 0; attempt < 5; attempt++) {
          const doc = await readDoc(records);
          if (!doc) return json(context, 404, { error: 'No projects.' });
          const p = (doc.data || []).find((x) => x && String(x.code).toLowerCase() === code.toLowerCase());
          if (!p) return json(context, 404, { error: 'Project not found.' });
          p.links = Array.isArray(p.links) ? p.links : [];
          if (mode === 'addLink') {
            if (p.links.some((l) => l && l.url === url)) return json(context, 409, { error: 'That link is already on this project.' });
            if (p.links.length >= 20) return json(context, 400, { error: 'Link limit reached (20 per project).' });
            let label = name;
            if (!label) { try { label = new URL(url).hostname.replace(/^www\./, ''); } catch (_) { label = url; } }
            p.links.push({ name: label, url, addedBy: me.email, addedAt: new Date().toISOString() });
          } else {
            p.links = p.links.filter((l) => !(l && l.url === url));
          }
          try {
            await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
            return json(context, 200, { ok: true, links: p.links });
          } catch (e) {
            if (e.code === 412) continue; // raced another writer — retry
            throw e;
          }
        }
        return json(context, 500, { error: 'Busy — try again.' });
      }

      const code = String((body && body.code) || '').trim().slice(0, 40);
      const name = String((body && body.name) || '').trim().slice(0, 120);
      if (!code || !name) return json(context, 400, { error: 'Both project code and name are required.' });
      for (let attempt = 0; attempt < 5; attempt++) {
        let doc = await readDoc(records);
        if (!doc) {
          doc = { id: DOC_ID, ownerId: DOC_PK, type: 'projects', data: [] };
          try { await records.items.create(doc); } catch (e) { if (e.code !== 409) throw e; continue; }
          doc = await readDoc(records);
        }
        if ((doc.data || []).some((p) => p && p.code.toLowerCase() === code.toLowerCase())) {
          return json(context, 409, { error: 'A project with that code already exists.' });
        }
        // A deleted project keeps its job number (its files are still stored under it),
        // so a new one cannot quietly take it over.
        if ((Array.isArray(doc.deleted) ? doc.deleted : []).some((p) => p && same(p.code, code))) {
          return json(context, 409, { error: 'A deleted project already has that job number. An admin can restore it from Deleted projects at the bottom of Job Books.' });
        }
        doc.data = doc.data || [];
        doc.data.push({ code, name, createdAt: new Date().toISOString(), createdBy: me.email });
        try {
          await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
          return json(context, 200, { ok: true, project: { code, name } });
        } catch (e) {
          if (e.code === 412) continue; // raced another writer — retry
          throw e;
        }
      }
      return json(context, 500, { error: 'Busy — try again.' });
    }

    if (method === 'DELETE') {
      if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
      const code = String((req.query && req.query.code) || '').trim();
      if (!code) return json(context, 400, { error: 'code required.' });
      for (let attempt = 0; attempt < 5; attempt++) {
        const doc = await readDoc(records);
        if (!doc) return json(context, 404, { error: 'No projects.' });
        // Soft delete: the record (state, fuel rate, links, schedule…) moves to
        // `deleted` instead of being dropped, and no file is touched.
        const gone = (doc.data || []).find((p) => p && same(p.code, code));
        if (!gone) return json(context, 404, { error: 'Project not found.' });
        doc.data = doc.data.filter((p) => p !== gone);
        gone.deletedAt = new Date().toISOString(); gone.deletedBy = me.email;
        doc.deleted = (Array.isArray(doc.deleted) ? doc.deleted : []).filter((p) => p && !same(p.code, code));
        doc.deleted.push(gone);
        try {
          await records.item(DOC_ID, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
          return json(context, 200, { ok: true });
        } catch (e) {
          if (e.code === 412) continue;
          throw e;
        }
      }
      return json(context, 500, { error: 'Busy — try again.' });
    }

    return json(context, 405, { error: 'Method not allowed.' });
  } catch (e) {
    context.log.error('projects', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
