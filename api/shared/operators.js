// The operator list: every operator with their A / B / C rating (A is best). One
// shared doc in the records container (id 'operators', ownerId '__shared__').
// It feeds three things from the same data: the person dropdown on the Schedule,
// the rating colours there, and the ABC Operator Program tab. It also holds the
// phone number a foreman's contact card shows.
//
// Where it comes from: admins keep it in the ABC Operator Program tab — by hand,
// or by importing a spreadsheet exported from Clue (see shared/clue.js: Clue has
// no API, so that import is the "sync").
const DOC_ID = 'operators';
const DOC_PK = '__shared__';
const CAP = 1500;
const RATINGS = ['A', 'B', 'C'];
const LEN = { name: 80, phone: 30, email: 120, title: 60 };

const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const newId = () => 'op' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
// Names are matched without case, punctuation or generational suffixes: "Garry PeCoy III" = "garry pecoy".
const nameKey = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(jr|sr|ii|iii|iv)\b/g, ' ').replace(/\s+/g, ' ').trim();

async function readOps(records) {
  try {
    const { resource } = await records.item(DOC_ID, DOC_PK).read();
    return resource || null;
  } catch (e) {
    if (e.code !== 404) throw e;
    return null;
  }
}
const emptyOps = () => ({ id: DOC_ID, ownerId: DOC_PK, type: 'operators', data: [], updatedAt: '' });

// What the app sent -> a clean operator (no id), or null when it has no name.
function cleanOp(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const name = str(o.name, LEN.name);
  if (!name) return null;
  const rating = RATINGS.includes(String(o.rating || '').toUpperCase()) ? String(o.rating).toUpperCase() : '';
  const state = o.state === 'TX' || o.state === 'CA' ? o.state : '';
  const email = str(o.email, LEN.email).toLowerCase();
  return { name, rating, state, title: str(o.title, LEN.title), phone: str(o.phone, LEN.phone), email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '' };
}

// Everyone sees name, rating, state and title. Phone and email are for admins (and
// are used server-side for a foreman's contact card).
function publicOp(op, full) {
  const out = { id: op.id, name: op.name, rating: op.rating || '', state: op.state || '', title: op.title || '' };
  if (op.active === false) out.active = false;
  if (full) { out.phone = op.phone || ''; out.email = op.email || ''; out.src = op.src || ''; out.updatedAt = op.updatedAt || ''; }
  return out;
}

// Merge imported rows into the list — additive, by name. Someone not on the list is
// added; someone on it gets the import's rating and any field the import has a value
// for (a blank in the import never wipes what is there). Nobody is removed: a person
// missing from an export stays until an admin takes them off.
// Returns { added, updated, unchanged }.
function mergeImport(doc, rows, now, by) {
  const byKey = new Map(doc.data.map((op) => [nameKey(op.name), op]));
  let added = 0, updated = 0, unchanged = 0;
  rows.forEach((raw) => {
    const row = cleanOp(raw);
    if (!row) return;
    const key = nameKey(row.name);
    if (!key) return;
    const cur = byKey.get(key);
    if (!cur) {
      if (doc.data.length >= CAP) return;
      const op = Object.assign({ id: newId() }, row, { active: true, src: 'import', createdAt: now, updatedAt: now, updatedBy: by });
      doc.data.push(op); byKey.set(key, op); added++;
      return;
    }
    let changed = false;
    ['rating', 'state', 'title', 'phone', 'email'].forEach((f) => { if (row[f] && row[f] !== (cur[f] || '')) { cur[f] = row[f]; changed = true; } });
    if (cur.active === false) { cur.active = true; changed = true; }
    if (changed) { cur.updatedAt = now; cur.updatedBy = by; updated++; } else unchanged++;
  });
  return { added, updated, unchanged };
}

// The operator behind a person: by email first, then by name. null when not on the list.
function findOp(doc, who) {
  const list = (doc && doc.data) || [];
  const email = String((who && who.email) || '').toLowerCase();
  if (email) { const hit = list.find((op) => op.email && op.email === email); if (hit) return hit; }
  const key = nameKey(who && who.name);
  return (key && list.find((op) => nameKey(op.name) === key)) || null;
}

module.exports = { DOC_ID, DOC_PK, CAP, RATINGS, readOps, emptyOps, cleanOp, publicOp, mergeImport, findOp, nameKey, newId };
