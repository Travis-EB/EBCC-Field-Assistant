// Per-job board document helpers, shared by /api/project-board (which owns the
// board) and /api/projects (which puts the job start-up checklist on a job's
// board the first time the job is made active).
const { safeName } = require('./blob');
const { START_KEY, MOVE_KEYS, moveOfPhase, templateItems } = require('./boardTemplates');

const DOC_PK = '__shared__';
const TASK_CAP = 300;

const boardId = (code) => 'board:' + safeName(String(code).toLowerCase());
const who = (me) => ({ email: me.email, name: me.name || me.email });
const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);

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
function setMove(doc, move, me, now) {
  doc.move = move; doc.moveSetBy = me.email; doc.moveSetAt = now;
  if (move < 2) return 0;
  const key = MOVE_KEYS[move - 1];
  if (!doc.moveChecklistAt || typeof doc.moveChecklistAt !== 'object') doc.moveChecklistAt = {};
  if (doc.moveChecklistAt[key]) return 0;
  doc.moveChecklistAt[key] = now;
  return addTemplate(doc, key, me, now) || 0;
}

// Adds a template's items to the board, skipping any already on it (same phase
// and text). Returns how many were added, or null when there is no such template.
function addTemplate(doc, key, me, now) {
  const items = templateItems(key);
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
// Returns { added, summary }.
async function seedStartChecklist(records, code, me) {
  for (let attempt = 0; attempt < 5; attempt++) {
    let doc = null;
    try { doc = (await records.item(boardId(code), DOC_PK).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
    const fresh = !doc;
    if (fresh) doc = emptyBoard(code);
    if (!Array.isArray(doc.tasks)) doc.tasks = [];
    if (doc.startChecklistAt) return { added: 0, summary: doc.summary || null };
    const now = new Date().toISOString();
    const added = addTemplate(doc, START_KEY, me, now) || 0;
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

module.exports = { DOC_PK, TASK_CAP, boardId, who, newId, emptyBoard, recompute, moveOf, inView, setMove, addTemplate, seedStartChecklist };
