// Per-job board document helpers, shared by /api/project-board (which owns the
// board) and /api/projects (which puts the job start-up checklist on a job's
// board the first time the job is made active).
const { safeName, safeFileName } = require('./blob');
const { START_KEY, MOVE_KEYS, SECOND_MOVE_OLD, SCOPE_PHASE, moveOfPhase } = require('./boardTemplates');
// Checklists are per state (shared/checklists.js). Everything below that puts a
// checklist on a board takes `lists` — the lists for the job's state — and falls
// back to the built-in (Texas) lists when it is not given.
const { listsOf, templateItemsFor } = require('./checklists');
const { moveByDates, moveByOldDates } = require('./schedule');
const { updateProject } = require('./projects');

const DOC_PK = '__shared__';
const TASK_CAP = 300;

const boardId = (code) => 'board:' + safeName(String(code).toLowerCase());
const who = (me) => ({ email: me.email, name: me.name || me.email });
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

// The board as the app gets it: no storage internals.
function publicBoard(doc) {
  const out = {};
  Object.keys(doc).forEach((k) => { if (k[0] !== '_' && k !== 'ownerId') out[k] = doc[k]; });
  return out;
}
function emptyBoard(code) {
  return {
    id: boardId(code), ownerId: DOC_PK, type: 'project_board', code,
    tasks: [], notes: '', notesBy: '', notesAt: '', minutes: [], contacts: [],
    summary: { open: 0, done: 0, updatedAt: '' }, updatedAt: '',
  };
}
// The move a job is in: 1, 2 or 3 — or 0 when nobody has said (boards from before
// moves existed). With no move set, every section counts and shows, as it always did.
const moveOf = (doc) => (doc.move === 1 || doc.move === 2 || doc.move === 3 ? doc.move : 0);
// An item is "in view" unless it belongs to a move the job is not in.
function inView(doc, t) {
  const mv = moveOf(doc), m = moveOfPhase(t.phase);
  return !mv || !m || m === mv;
}
// The summary the Active Jobs board shows counts only the items in view; open
// items in the other moves' sections are reported separately as `parked`.
function recompute(doc, now) {
  const view = doc.tasks.filter((t) => inView(doc, t));
  const open = view.filter((t) => !t.done).length;
  doc.summary = { open, done: view.length - open, updatedAt: now };
  if (moveOf(doc)) {
    doc.summary.move = moveOf(doc);
    doc.summary.parked = doc.tasks.filter((t) => !t.done && !inView(doc, t)).length;
  }
  doc.updatedAt = now;
}

// Puts a job in a move. The 2nd and 3rd move checklists go onto the board the
// first time the job enters that move — once per job and move, remembered in
// moveChecklistAt, so going back and forth never re-adds items somebody deleted.
// (The first move's list is the job start-up checklist, added when the job goes
// active.) Returns how many items were added.
function setMove(doc, move, me, now, lists) {
  const had = new Set(doc.tasks.map((t) => t.id));
  upgradeChecklists(doc, now, lists);   // first, so a replaced list is swapped out rather than added to
  doc.move = move; doc.moveSetBy = me.email; doc.moveSetAt = now;
  const key = MOVE_KEYS[move - 1];
  if (move >= 2) {
    if (!doc.moveChecklistAt || typeof doc.moveChecklistAt !== 'object') doc.moveChecklistAt = {};
    if (!doc.moveChecklistAt[key]) {
      doc.moveChecklistAt[key] = now;
      if (key === SECOND_KEY) doc.secondMoveListV = SECOND_LIST_V;
      addTemplate(doc, key, me, now, lists);
    }
  }
  // Counts what this switch put in the move's own section (a list brought up to date included).
  return doc.tasks.filter((t) => t.phase === key && !had.has(t.id)).length;
}

// A job with move dates is in whichever move the dates say (schedule.moveByDates);
// the board follows. Called whenever a board is read or written, and when the dates
// change, so the right checklist is on the job without anyone switching it. Entering
// the 2nd / 3rd move this way adds that move's checklist exactly as the switch does.
// Returns true when it changed the doc.
const MOVE_DATES = { email: '', name: 'Move dates' };
function followMoveDates(doc, project, now, lists) {
  // With no move on the board yet, a job's older start date puts it in its first move,
  // as the schedule shows it; that never changes a move somebody picked.
  const mv = moveByDates(project) || (moveOf(doc) ? 0 : moveByOldDates(project));
  if (!mv || moveOf(doc) === mv) return false;
  setMove(doc, mv, MOVE_DATES, now, lists);
  recompute(doc, now);
  return true;
}
// The same, for a job whose board is not otherwise being touched. Returns the
// board's summary (null when the job has no board and needs none yet).
async function syncBoardMove(records, project) {
  const mv = moveByDates(project);
  if (!mv) return null;
  const lists = await listsOf(records, project);
  for (let attempt = 0; attempt < 4; attempt++) {
    let doc = null;
    try { doc = (await records.item(boardId(project.code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
    const fresh = !doc;
    if (fresh) { if (mv < 2) return null; doc = emptyBoard(project.code); }
    if (!Array.isArray(doc.tasks)) doc.tasks = [];
    if (!followMoveDates(doc, project, new Date().toISOString(), lists)) return doc.summary || null;
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return doc.summary;
    } catch (e) {
      if (e.code !== 412 && e.code !== 409) throw e; // raced another writer — read again
    }
  }
  return null;
}

// The 2nd move checklist was replaced (2026-12, by the SECOND MOVE CHECKLIST
// 06-19-23). A board that carries the list it replaced — put there by a move
// switch or added by hand — is brought up to date: the old items nobody acted on
// (not ticked, not assigned, no due date) come off, the current list goes on.
// Old items somebody ticked, assigned or dated stay, as does anything else in the
// section. Done once per board (secondMoveListV). Returns true when it changed the doc.
const SECOND_KEY = '2nd move';
const SECOND_LIST_V = 2;
const SYSTEM = { email: '', name: 'Checklist update' };
function upgradeChecklists(doc, now, lists) {
  if (!Array.isArray(doc.tasks) || doc.secondMoveListV >= SECOND_LIST_V) return false;
  const oldText = new Set(SECOND_MOVE_OLD.map((s) => s.toLowerCase()));
  const isOld = (t) => t.phase === SECOND_KEY && oldText.has(String(t.text).toLowerCase());
  const seeded = !!(doc.moveChecklistAt && doc.moveChecklistAt[SECOND_KEY]);
  if (!seeded && !doc.tasks.some(isOld)) return false;   // never had the old list
  doc.tasks = doc.tasks.filter((t) => !(isOld(t) && !t.done && !t.assignee && !t.due));
  addTemplate(doc, SECOND_KEY, SYSTEM, now, lists);
  doc.secondMoveListV = SECOND_LIST_V;
  recompute(doc, now);
  return true;
}

// ---- Scope items ----
// What needs to be done on the job: action items in the 'Scope' section, listed above
// the checklist. Scope was first a kind of schedule entry, then (until 2026-12-16)
// dated notes on a Scope tab of its own, doc.scopeNotes = [{ id, date, text, by, at,
// files?, src? }]. Both become scope items here. `date` on one is the day it is for or
// was written; `src` 'schedule' = it came off the schedule.
const SCOPE_TEXT = 1000;
const isScopeItem = (t) => !!t && t.phase === SCOPE_PHASE;
function scopeItem(n, now) {
  const t = { id: n.id || newId(), text: n.text, phase: SCOPE_PHASE, assignee: null, due: '', done: false, doneBy: null, doneAt: '', date: n.date, createdBy: n.by, createdAt: n.at || now, updatedAt: now };
  if (n.src) t.src = n.src;
  if (Array.isArray(n.files) && n.files.length) t.files = n.files;
  return t;
}
// Turns a board's scope notes into scope items (same ids, files and authors kept).
// Returns true when there were any.
function foldScope(doc, now) {
  const notes = Array.isArray(doc.scopeNotes) ? doc.scopeNotes : [];
  delete doc.scopeNotes;
  if (!notes.length) return false;
  if (!Array.isArray(doc.tasks)) doc.tasks = [];
  const have = new Set(doc.tasks.map((t) => t.id));
  notes.forEach((n) => { if (n && !have.has(n.id)) doc.tasks.push(scopeItem(n, now)); });
  recompute(doc, now);
  return true;
}
const FROM_SCHEDULE = { email: '', name: 'Schedule' };
const isScope = (e) => !!e && e.kind === 'scope';
function scopeText(e) {
  const amount = String(e.amount || '').trim(), note = String(e.note || '').trim();
  const name = String(e.name || '').trim() || 'Scope item';
  return (name + (amount ? ' — ' + amount : '') + (note ? '. ' + note : '') +
    ' (was on the schedule ' + e.start + (e.end ? ' to ' + e.end : ' onward') + ')').slice(0, SCOPE_TEXT);
}
// Puts scope entries from a schedule onto the board as scope items, dated the day each
// one started. Each goes across once: scopeFrom remembers it, so an item somebody has
// since changed or deleted is never brought back by a second pass (or by an older
// copy of the app re-sending the entry). Returns how many were added.
function takeScope(doc, entries, now) {
  foldScope(doc, now);
  if (!Array.isArray(doc.tasks)) doc.tasks = [];
  if (!doc.scopeFrom || typeof doc.scopeFrom !== 'object') doc.scopeFrom = {};
  let added = 0;
  entries.forEach((e) => {
    if (!e || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(e.start || ''))) return;
    const key = String(e.id || '').slice(0, 40) || (String(e.name || '') + '|' + e.start).slice(0, 80);
    if (doc.scopeFrom[key]) return;
    doc.scopeFrom[key] = now;
    doc.tasks.push(scopeItem({ date: e.start, text: scopeText(e), by: FROM_SCHEDULE, at: now, src: 'schedule' }, now));
    added++;
  });
  return added;
}
// Writes them to the job's board (creating it if need be). Returns how many were added.
async function moveScope(records, code, entries) {
  if (!entries.length) return 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    let doc = null;
    try { doc = (await records.item(boardId(code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
    const fresh = !doc;
    if (fresh) doc = emptyBoard(code);
    const now = new Date().toISOString();
    const added = takeScope(doc, entries, now);
    if (!added) return 0;
    recompute(doc, now);
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return added;
    } catch (e) {
      if (e.code !== 412 && e.code !== 409) throw e; // raced another writer — read again
    }
  }
  throw new Error('board doc contention');
}
// One job's migration: its schedule's scope entries become scope items, then come off
// the schedule. The items are written first — if the second step fails the next run
// finds them already taken and only finishes the removal. Returns true when the
// job had any.
async function moveScopeEntries(records, project) {
  const scope = (Array.isArray(project.schedule) ? project.schedule : []).filter(isScope);
  if (!scope.length) return false;
  await moveScope(records, project.code, scope);
  await updateProject(records, project.code, (x) => { if (Array.isArray(x.schedule)) x.schedule = x.schedule.filter((e) => !isScope(e)); });
  return true;
}

// ---- Attachments ----
// An action item can carry files from the job book:
// files: [{ folder, name, by, at }]. Only the pointer lives here — the file stays in
// the job book (/api/project-files), so deleting an item never deletes a file.
const FILES_CAP = 10;
const sameFile = (a, b) => String(a.folder || '').toLowerCase() === String(b.folder || '').toLowerCase() && String(a.name).toLowerCase() === String(b.name).toLowerCase();
// { folder, name } as the job book names them, or null.
function cleanFile(f) {
  if (!f || typeof f !== 'object') return null;
  const name = safeFileName(f.name);
  return name ? { folder: safeFileName(f.folder), name } : null;
}
function cleanFiles(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach((f) => { const c = cleanFile(f); if (c && !out.some((x) => sameFile(x, c))) out.push(c); });
  return out.slice(0, FILES_CAP);
}
// Hangs a file on an item, recording who did. The same file twice changes
// nothing. Returns { error, status } when the item already carries as many as it may.
function attachFile(item, file, me, now) {
  if (!Array.isArray(item.files)) item.files = [];
  if (item.files.some((x) => sameFile(x, file))) return {};
  if (item.files.length >= FILES_CAP) return { error: 'That is the most files one item can carry (' + FILES_CAP + ') — take one off first.', status: 400 };
  item.files.push({ folder: file.folder, name: file.name, by: who(me), at: now });
  return {};
}

// Adds a template's items to the board, skipping any already on it (same phase
// and text). Returns how many were added, or null when there is no such template.
function addTemplate(doc, key, me, now, lists) {
  const items = templateItemsFor(lists, key);
  if (!items) return null;
  const have = new Set(doc.tasks.map((x) => x.phase + '|' + String(x.text).toLowerCase()));
  let added = 0;
  items.forEach((it) => {
    const k = it.phase + '|' + it.text.toLowerCase();
    if (have.has(k) || doc.tasks.length >= TASK_CAP) return;
    have.add(k);
    doc.tasks.push({ id: newId(), text: it.text, phase: it.phase, assignee: null, due: '', done: false, doneBy: null, doneAt: '', createdBy: who(me), createdAt: now, updatedAt: now });
    added++;
  });
  return added;
}

// Puts the job start-up checklist on a job's board — once per job. The board
// remembers it was done (startChecklistAt), so taking a job off Active Jobs and
// putting it back never re-adds items somebody has since deleted.
// `project` is the project (its state picks the checklists); a bare job number
// still works and gets the built-in lists. Returns { added, summary }.
async function seedStartChecklist(records, project, me) {
  const code = typeof project === 'string' ? project : project.code;
  const lists = typeof project === 'string' ? undefined : await listsOf(records, project);
  for (let attempt = 0; attempt < 5; attempt++) {
    let doc = null;
    try { doc = (await records.item(boardId(code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
    const fresh = !doc;
    if (fresh) doc = emptyBoard(code);
    if (!Array.isArray(doc.tasks)) doc.tasks = [];
    if (doc.startChecklistAt) return { added: 0, summary: doc.summary || null };
    const now = new Date().toISOString();
    upgradeChecklists(doc, now, lists);
    const added = addTemplate(doc, START_KEY, me, now, lists) || 0;
    doc.startChecklistAt = now; doc.startChecklistBy = me.email;
    // A job that goes active for the first time starts in its first move — unless
    // its board already carries later-move items, which that would fold away.
    if (!moveOf(doc) && !doc.tasks.some((t) => moveOfPhase(t.phase) > 1)) { doc.move = 1; doc.moveSetBy = me.email; doc.moveSetAt = now; }
    recompute(doc, now);
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return { added, summary: doc.summary };
    } catch (e) {
      if (e.code !== 412 && e.code !== 409) throw e; // raced another writer — retry
    }
  }
  throw new Error('board doc contention');
}

module.exports = { DOC_PK, TASK_CAP, boardId, who, newId, emptyBoard, publicBoard, recompute, moveOf, inView, setMove, followMoveDates, syncBoardMove, upgradeChecklists, addTemplate, seedStartChecklist, SCOPE_TEXT, isScope, isScopeItem, foldScope, takeScope, moveScope, moveScopeEntries, FILES_CAP, sameFile, cleanFile, cleanFiles, attachFile };
