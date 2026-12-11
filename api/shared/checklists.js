// The checklists a job's board is given, per state. Texas and California each have
// their own set of the same lists: the three sections of the job start-up checklist
// and the 1st / 2nd / 3rd move checklists. They are edited in the app (the Schedule
// tab's "Checklists"), by admins and by that state's schedule editors.
//
// One shared doc in the records container (id 'checklists', ownerId '__shared__'):
//   { TX: { '<list name>': ['item', …], … }, CA: { … }, updated: { TX: { at, by }, CA: … } }
// The lists in shared/boardTemplates.js are what both states start from: Texas is
// those lists, and California is seeded with a copy of them the first time the doc
// is made, so the two can then be changed apart. A list a state's set does not hold
// falls back to boardTemplates.js. A job with no state uses Texas.
//
// A change applies to jobs that are given the checklist afterwards; a checklist
// already on a job's board is never rewritten.
const { BOARD_TEMPLATES, START_KEY, START_CHECKLIST, START_PHASES, MOVE_KEYS } = require('./boardTemplates');
const { STATES, jobState } = require('./schedule');

const DOC_ID = 'checklists';
const DOC_PK = '__shared__';
const LIST_NAMES = START_PHASES.concat(MOVE_KEYS);   // every list a state has, in order
const ITEM_LEN = 300;   // the board's limit for one action item
const ITEM_CAP = 60;

function defaults() {
  const out = {};
  START_PHASES.forEach((ph) => { out[ph] = START_CHECKLIST[ph].slice(); });
  MOVE_KEYS.forEach((k) => { out[k] = (BOARD_TEMPLATES[k] || []).slice(); });
  return out;
}
const seeded = (now) => ({ id: DOC_ID, ownerId: DOC_PK, type: 'checklists', TX: defaults(), CA: defaults(), seededAt: now, updated: {} });

// One state's lists (every name present, possibly empty).
function listsFor(doc, state) {
  const st = state === 'CA' ? 'CA' : 'TX';
  const out = defaults();
  const saved = doc && doc[st] && typeof doc[st] === 'object' ? doc[st] : {};
  LIST_NAMES.forEach((n) => { if (Array.isArray(saved[n])) out[n] = saved[n].filter((x) => typeof x === 'string' && x.trim()); });
  return out;
}

async function readChecklists(records) {
  try {
    const { resource } = await records.item(DOC_ID, DOC_PK).read();
    return resource || null;
  } catch (e) {
    if (e.code !== 404) throw e;
    return null;
  }
}
// The lists for a job, by its state. If the doc cannot be read the built-in lists are
// used — putting a checklist on a job must never fail over this.
async function listsOf(records, project) {
  let doc = null;
  try { doc = await readChecklists(records); } catch (e) { doc = null; }
  return listsFor(doc, jobState(project));
}

// The items a template adds, each with the section it lands in. `key` is a move
// ('1st move' …) or the job start-up checklist (its three sections together).
// null = no such template.
function templateItemsFor(lists, key) {
  const L = lists || defaults();
  if (key === START_KEY) return START_PHASES.reduce((all, ph) => all.concat((L[ph] || []).map((text) => ({ phase: ph, text }))), []);
  return MOVE_KEYS.includes(key) ? (L[key] || []).map((text) => ({ phase: key, text })) : null;
}

// What the editor sent -> a clean list: one line per item, no blanks, no repeats.
function cleanItems(raw) {
  const seen = new Set(), out = [];
  (Array.isArray(raw) ? raw : []).forEach((x) => {
    const text = String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, ITEM_LEN);
    const key = text.toLowerCase();
    if (!text || seen.has(key) || out.length >= ITEM_CAP) return;
    seen.add(key); out.push(text);
  });
  return out;
}

module.exports = { DOC_ID, DOC_PK, STATES, LIST_NAMES, ITEM_LEN, ITEM_CAP, defaults, seeded, listsFor, readChecklists, listsOf, templateItemsFor, cleanItems };
