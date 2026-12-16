// /api/project-board — the per-job "diary": action items, notes, meeting
// minutes / look-aheads, and contacts. One shared doc per project in the
// records container (id 'board:<code>', ownerId '__shared__'), separate from
// the projects doc so long minutes bodies and frequent checkbox taps never
// contend with schedule edits.
//
// GET  ?code=            -> { board, foreman } (empty default board when nothing saved yet).
//      foreman = the job's foreman as a contact card { name, email, phone, title } or
//      null — worked out fresh each time from the job and the operator list (where the
//      cell number lives), so the Contacts tab always shows whoever is foreman now.
// POST { code, mode, … } -> { ok, board, added? }   every mode is a server-side
//      delta applied under an etag-checked replace, so two people editing at
//      once can't clobber each other.
//   any user   : upsertTask {task} to ADD an action item; changing or deleting one
//                (upsertTask with an id, deleteTask {id}) is for admins and for the
//                person who added it
//                attachFile {target:'task', id, file:{folder, name}} — hang a file from
//                the job book on an action item (a new item can also arrive with
//                task.files). detachFile takes it off: admins, whoever attached it, and
//                whoever added the item
//   admin only : addTemplate {phase}
//                (the job start-up checklist is also added by /api/projects,
//                 by itself, the first time a job is made active)
//                setMove {move: 1|2|3} — the move the job is in; the summary then
//                counts only that move's sections (plus General), and the 2nd / 3rd
//                move checklist is added the first time the job enters that move.
//                Only for a job without move dates: with them, the job is in the move
//                the dates say and the board follows by itself on every read and write
//                setNotes {notes} · upsertMinutes {entry} · deleteMinutes {id}
//                setContacts {contacts[]}
//   any user   : toggleTask {id, done}   (records who / when)
//   admins and the job's schedule editors :
//                add, change and delete scope items: upsertTask {task:{phase:'Scope', …}},
//                deleteTask. Everyone checks them off and attaches files to them, like
//                any other action item.
//   older copies of the app, from when scope was dated notes on a tab of its own :
//                upsertScope {note:{id?, date, text, files?}} · deleteScope {id} ·
//                attachFile / detachFile {target:'scope'} — the same, on scope items
// An attachment is a pointer to a file in this job's job book, checked to be there
// when it is attached. The file itself is never touched from here.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { readDoc, findProject } = require('../shared/projects');
const { BOARD_PHASES, SCOPE_PHASE } = require('../shared/boardTemplates');
const { DOC_PK, TASK_CAP, boardId, who, newId, emptyBoard, publicBoard, recompute, setMove, followMoveDates, upgradeChecklists, addTemplate, SCOPE_TEXT, isScopeItem, foldScope, moveScopeEntries, sameFile, cleanFile, cleanFiles, attachFile } = require('../shared/board');
const blob = require('../shared/blob');
const { moveByDates, canSchedule } = require('../shared/schedule');
const { readOps, findOp } = require('../shared/operators');
const { listsOf } = require('../shared/checklists');
const { newsOf, tell } = require('../shared/notify');
const { LEN: CONTACT_LEN, CONTACT_CAP } = require('../shared/sheetContacts');

const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// taskText: long enough for the longest scope item, so editing one never cuts it short.
const CAP = { tasks: TASK_CAP, taskText: SCOPE_TEXT, minutes: 100, contacts: CONTACT_CAP, notes: 16000, minutesBody: 6000, bytes: 1.4 * 1024 * 1024 };
const FILE_MODES = new Set(['attachFile', 'detachFile']);
const ADMIN_MODES = new Set(['addTemplate', 'setMove', 'setNotes', 'upsertMinutes', 'deleteMinutes', 'setContacts']);
// An action item belongs to whoever added it: they, and admins, may change or delete it.
const mine = (t, me) => !!(t && t.createdBy && t.createdBy.email && t.createdBy.email === me.email);
const NOT_YOURS = 'Only an admin or the person who added this action item can change it.';
// A scope item belongs to the job: admins and the job's schedule editors (`sched`).
const NOT_SCOPE = 'Only admins and this job\'s schedule editors can add or change scope items.';

const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

function cleanAssignee(a) {
  if (!a || typeof a !== 'object') return null;
  const email = str(a.email, 120).toLowerCase();
  if (!EMAIL_RE.test(email)) return null;
  return { email, name: str(a.name, 80) || email };
}

// Returns { error, status } on a bad request, otherwise { added?, news? }. news = something
// about a scope item other people are told of once it is saved (shared/notify.js).
function apply(doc, body, me, now, admin, lists, sched) {
  let mode = String(body.mode || '');
  const locked = (t) => (isScopeItem(t) ? (sched ? '' : NOT_SCOPE) : (admin || mine(t, me) ? '' : NOT_YOURS));   // why this person may not change it
  if (mode === 'upsertScope') {
    // From an older copy of the app: a scope note is a scope item now.
    const n = body.note && typeof body.note === 'object' ? body.note : {};
    if (!DATE_RE.test(str(n.date, 10))) return { error: 'Pick a date.', status: 400 };
    const was = n.id ? doc.tasks.find((x) => x.id === String(n.id)) : null;
    if (n.id && !was) return { error: 'That note is no longer there.', status: 404 };
    body = { task: { id: n.id, text: n.text, date: n.date, files: n.files, phase: SCOPE_PHASE, assignee: was && was.assignee, due: was && was.due } };
    mode = 'upsertTask';
  }
  if (mode === 'deleteScope') mode = 'deleteTask';
  if (mode === 'upsertTask') {
    const t = body.task && typeof body.task === 'object' ? body.task : {};
    const text = str(t.text, CAP.taskText);
    if (!text) return { error: 'Action item text is required.', status: 400 };
    const due = str(t.due, 10);
    if (due && !DATE_RE.test(due)) return { error: 'Bad due date.', status: 400 };
    const phase = BOARD_PHASES.includes(t.phase) ? t.phase : 'General';
    if (phase === SCOPE_PHASE && !sched) return { error: NOT_SCOPE, status: 403 };
    const date = DATE_RE.test(str(t.date, 10)) ? str(t.date, 10) : '';   // scope items: the day it was written
    const assignee = cleanAssignee(t.assignee);
    const cur = t.id ? doc.tasks.find((x) => x.id === String(t.id)) : null;
    if (cur) {
      if (locked(cur)) return { error: locked(cur), status: 403 };
      const before = Object.assign({}, cur);
      Object.assign(cur, { text, phase, assignee, due, updatedAt: now });
      if (date) cur.date = date;
      return { news: newsOf(before, cur, now) };
    } else {
      if (doc.tasks.length >= CAP.tasks) return { error: 'Too many action items (max ' + CAP.tasks + ').', status: 400 };
      const fresh = { id: newId(), text, phase, assignee, due, done: false, doneBy: null, doneAt: '', createdBy: who(me), createdAt: now, updatedAt: now };
      if (date) fresh.date = date;
      cleanFiles(t.files).forEach((f) => attachFile(fresh, f, me, now));
      doc.tasks.push(fresh);
      return { news: newsOf(null, fresh, now) };
    }
  }
  if (FILE_MODES.has(mode)) {
    if (body.target !== 'task' && body.target !== 'scope') return { error: 'Unknown target.', status: 400 };
    const id = str(body.id, 40);
    const item = doc.tasks.find((x) => x.id === id);
    if (!item) return { error: 'Action item not found.', status: 404 };
    const file = cleanFile(body.file);
    if (!file) return { error: 'Pick a file.', status: 400 };
    if (mode === 'attachFile') {
      const r = attachFile(item, file, me, now);
      if (r.error) return r;
    } else {
      const cur = (item.files || []).find((x) => sameFile(x, file));
      // Whoever attached it, and whoever may change the item it is on.
      if (cur && locked(item) && !(cur.by && cur.by.email === me.email)) return { error: 'Only an admin, the person who attached this file, or the person who added the item can take it off.', status: 403 };
      item.files = (item.files || []).filter((x) => !sameFile(x, file));
      if (!item.files.length) delete item.files;
    }
    item.updatedAt = now;
    return {};
  }
  if (mode === 'addTemplate') {
    // `phase` names the template: a move ('1st move' …) or the job start-up checklist.
    const added = addTemplate(doc, String(body.phase || ''), me, now, lists);
    if (added == null) return { error: 'Unknown template.', status: 400 };
    return { added };
  }
  if (mode === 'setMove') {
    // Which move the job is in. Action Items then shows that move's sections and
    // folds the other moves' away; the 2nd / 3rd move checklist is added the first time.
    const move = parseInt(body.move, 10);
    if (move !== 1 && move !== 2 && move !== 3) return { error: 'Move must be 1, 2 or 3.', status: 400 };
    return { added: setMove(doc, move, me, now, lists) };
  }
  if (mode === 'deleteTask') {
    const id = str(body.id, 40);
    const cur = doc.tasks.find((x) => x.id === id);
    if (cur && locked(cur)) return { error: locked(cur), status: 403 };
    doc.tasks = doc.tasks.filter((x) => x.id !== id);
    return {};
  }
  if (mode === 'toggleTask') {
    const id = str(body.id, 40);
    const t = doc.tasks.find((x) => x.id === id);
    if (!t) return { error: 'Action item not found.', status: 404 };
    const done = !!body.done, before = Object.assign({}, t);
    t.done = done; t.doneBy = done ? who(me) : null; t.doneAt = done ? now : ''; t.updatedAt = now;
    const news = done ? newsOf(before, t, now) : null;
    if (news) t.doneToldAt = now;
    return { news };
  }
  if (mode === 'setNotes') {
    doc.notes = str(body.notes, CAP.notes);
    doc.notesBy = who(me).name; doc.notesAt = now;
    return {};
  }
  if (mode === 'upsertMinutes') {
    const e = body.entry && typeof body.entry === 'object' ? body.entry : {};
    const date = str(e.date, 10);
    if (!DATE_RE.test(date)) return { error: 'Pick a date.', status: 400 };
    const kind = e.kind === 'lookahead' ? 'lookahead' : 'minutes';
    const title = str(e.title, 120) || (kind === 'lookahead' ? '3-week look-ahead' : 'Meeting minutes');
    const text = str(e.body, CAP.minutesBody);
    if (!text) return { error: 'Add some notes first.', status: 400 };
    const cur = e.id ? doc.minutes.find((x) => x.id === String(e.id)) : null;
    if (cur) Object.assign(cur, { kind, date, title, body: text, updatedAt: now });
    else {
      if (doc.minutes.length >= CAP.minutes) return { error: 'Too many entries — delete old minutes first.', status: 400 };
      doc.minutes.push({ id: newId(), kind, date, title, body: text, createdBy: who(me), createdAt: now, updatedAt: now });
    }
    return {};
  }
  if (mode === 'deleteMinutes') {
    const id = str(body.id, 40);
    doc.minutes = doc.minutes.filter((x) => x.id !== id);
    return {};
  }
  if (mode === 'setContacts') {
    const raw = Array.isArray(body.contacts) ? body.contacts.slice(0, CAP.contacts) : [];
    const was = new Map((doc.contacts || []).map((c) => [c.id, c]));
    const L = CONTACT_LEN;
    const next = raw.filter((c) => c && typeof c === 'object').map((c) => {
      const o = {
        id: str(c.id, 40) || newId(),
        role: str(c.role, L.role), name: str(c.name, L.name), company: str(c.company, L.company),
        phone: str(c.phone, L.phone), email: str(c.email, L.email).toLowerCase(), note: str(c.note, L.note),
      };
      // A contact copied from the project information sheet stays marked as the
      // sheet's until an admin changes it; from then on a re-read leaves it alone.
      const old = was.get(o.id);
      if (old && old.src && ['role', 'name', 'company', 'phone', 'email', 'note'].every((k) => (old[k] || '') === o[k])) o.src = old.src;
      return o;
    }).filter((c) => c.name || c.company || c.phone || c.email);
    // base = the contacts the form was opened with. Anything on the job that was not
    // among them arrived since (a sheet was read, or someone else added it) and is kept,
    // instead of being wiped by a save from a form that never showed it.
    if (Array.isArray(body.base)) {
      const base = new Set(body.base.map(String));
      (doc.contacts || []).forEach((c) => { if (c && !base.has(c.id) && !next.some((n) => n.id === c.id)) next.push(c); });
    }
    doc.contacts = next.slice(0, CAP.contacts);
    return {};
  }
  return { error: 'Unknown mode.', status: 400 };
}

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('project-board ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const method = (req.method || 'GET').toUpperCase();
  const { records, users } = await getContainers();

  try {
    if (method === 'GET') {
      const code = String((req.query && req.query.code) || '').trim();
      if (!code) return json(context, 400, { error: 'code required.' });
      const projects = await readDoc(records);
      const p = findProject(projects, code);
      if (!p) return json(context, 404, { error: 'Project not found.' });
      // Scope entries still on this job's schedule become scope items before the board is read.
      try { await moveScopeEntries(records, p); } catch (e) { context.log.warn('project-board scope move: ' + (e.message || e)); }
      let doc = null;
      // A board still carrying a checklist that has since been replaced is brought up
      // to date as it is read (and saved, so everyone gets the same items). So is one
      // whose job has moved on by its move dates.
      const dated = moveByDates(p);
      const lists = await listsOf(records, p);   // the checklists for this job's state
      for (let attempt = 0; attempt < 3; attempt++) {
        doc = null;
        try { doc = (await records.item(boardId(p.code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
        const fresh = !doc;
        if (fresh) { if (dated < 2) break; doc = emptyBoard(p.code); }   // entering the 2nd / 3rd move puts its checklist on
        if (!Array.isArray(doc.tasks)) doc.tasks = [];
        const now = new Date().toISOString();
        const folded = foldScope(doc, now);   // notes from the old Scope tab
        const upgraded = upgradeChecklists(doc, now, lists);
        const moved = followMoveDates(doc, p, now, lists);
        if (!folded && !upgraded && !moved) { if (fresh) doc = null; break; }
        try {
          if (fresh) await records.items.create(doc);
          else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
          break;
        } catch (e) {
          if (e.code !== 412 && e.code !== 409) throw e;   // someone else wrote it first — read again
          doc = null;
        }
      }
      if (!doc) { try { doc = (await records.item(boardId(p.code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; } }
      // The foreman as a contact: name and email from the job, cell from the operator list.
      let foreman = null;
      if (p.foreman && p.foreman.email) {
        let op = null;
        try { op = findOp(await readOps(records), p.foreman); } catch (e) { context.log.warn('project-board foreman: ' + (e.message || e)); }
        foreman = { name: p.foreman.name || p.foreman.email, email: p.foreman.email, phone: (op && op.phone) || '', title: (op && op.title) || '' };
      }
      return json(context, 200, { board: publicBoard(doc || emptyBoard(p.code)), foreman });
    }

    if (method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
      if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
      const code = String(body.code || '').trim();
      if (!code) return json(context, 400, { error: 'code required.' });
      const mode = String(body.mode || '');
      if (ADMIN_MODES.has(mode) && !isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
      const projects = await readDoc(records);
      const p = findProject(projects, code);
      if (!p) return json(context, 404, { error: 'Project not found.' });
      // A file being attached has to be in this job's job book. (If storage cannot be
      // asked, the attachment is let through rather than refused.)
      const attaching = mode === 'attachFile' ? [cleanFile(body.file)]
        : mode === 'upsertTask' && body.task && !body.task.id ? cleanFiles(body.task.files)
        : mode === 'upsertScope' && body.note && !body.note.id ? cleanFiles(body.note.files) : [];
      for (const f of attaching.filter(Boolean)) {
        let there = true;
        try { there = await (await blob.getJobBooksContainer()).getBlockBlobClient(blob.safeName(p.code) + '/' + (f.folder ? f.folder + '/' : '') + f.name).exists(); }
        catch (e) { context.log.warn('project-board attach check: ' + (e.message || e)); }
        if (!there) return json(context, 404, { error: '"' + f.name + '" is not in this job\'s job book.' });
      }
      if (mode === 'setMove' && moveByDates(p)) return json(context, 409, { error: 'This job\'s move follows its move dates — change the dates on the Schedule tab.' });
      const lists = await listsOf(records, p);   // the checklists for this job's state

      for (let attempt = 0; attempt < 5; attempt++) {
        let doc = null;
        try { doc = (await records.item(boardId(p.code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
        const fresh = !doc;
        if (fresh) doc = emptyBoard(p.code);
        const now = new Date().toISOString();
        if (!Array.isArray(doc.tasks)) doc.tasks = [];
        foldScope(doc, now);   // first, so a note being changed is found as the item it has become
        const res = apply(doc, body, me, now, isAdmin(me), lists, isAdmin(me) || canSchedule(me, p));
        if (res.error) return json(context, res.status || 400, { error: res.error });
        // After the change, so an old checklist item somebody has just ticked counts as acted on and stays.
        upgradeChecklists(doc, now, lists);
        followMoveDates(doc, p, now, lists);
        recompute(doc, now);
        if (JSON.stringify(doc).length > CAP.bytes) return json(context, 409, { error: 'This job\'s board is full — delete old minutes to make room.' });
        try {
          if (fresh) await records.items.create(doc);
          else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
          const out = { ok: true, board: publicBoard(doc) };
          if (res.added != null) out.added = res.added;
          if (res.news) { const told = await tell(context, { users, records }, res.news, p, me); if (told) out.told = told; }
          return json(context, 200, out);
        } catch (e) {
          if (e.code !== 412 && e.code !== 409) throw e; // raced another writer — retry
        }
      }
      return json(context, 503, { error: 'Busy — try again.' });
    }

    return json(context, 405, { error: 'Method not allowed.' });
  } catch (e) {
    context.log.error('project-board', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
