// Per-job board document helpers, shared by /api/project-board (which owns the
// board) and /api/projects (which puts the job start-up checklist on a job's
// board the first time the job is made active).
const { safeName } = require('./blob');
const { START_KEY, templateItems } = require('./boardTemplates');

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
function recompute(doc, now) {
  const open = doc.tasks.filter((t) => !t.done).length;
  doc.summary = { open, done: doc.tasks.length - open, updatedAt: now };
  doc.updatedAt = now;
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

module.exports = { DOC_PK, TASK_CAP, boardId, who, newId, emptyBoard, recompute, addTemplate, seedStartChecklist };
