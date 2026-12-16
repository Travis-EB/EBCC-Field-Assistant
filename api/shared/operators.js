// The operator list: operators, grade checkers and foremen, with an A / B / C rating
// (A is best) for those who have one. One shared doc in the records container (id
// 'operators', ownerId '__shared__'). It feeds the person dropdown on the Schedule, the
// rating colours there, the ABC Personnel Program tab (which leaves foremen out) and
// the phone number on a foreman's contact card.
//
// Where it comes from: admins keep it in the ABC Personnel Program tab, by hand or with
// "Get people from Clue" (shared/cluePeople.js). Ratings are only ever set by hand:
// Clue has none. (Entries with src 'import' came from a spreadsheet import the tab had
// until 2026-12-16.)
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

// Who on the list a person ({ name, email }) is: by email first, then by the same
// name, then by a looser name match — Clue carries middle names ("Casey Bates
// McKinney") where the crews write "Casey McKinney". Loose means: same first name,
// and every word of the shorter name is in the longer one; it only counts when
// exactly one person on the list fits. null when nobody does.
function matchOp(list, who) {
  const email = String((who && who.email) || '').toLowerCase();
  if (email) { const hit = list.find((op) => op.email && op.email === email); if (hit) return hit; }
  const key = nameKey(who && who.name);
  if (!key) return null;
  const same = list.find((op) => nameKey(op.name) === key);
  if (same) return same;
  const words = key.split(' ');
  if (words.length < 2) return null;
  const fits = list.filter((op) => {
    const w = nameKey(op.name).split(' ');
    if (w.length < 2 || w.length === words.length || w[0] !== words[0]) return false;
    const small = w.length < words.length ? w : words, big = w.length < words.length ? words : w;
    return small.every((x) => big.includes(x));
  });
  return fits.length === 1 ? fits[0] : null;
}

// The operator behind a person (a job's foreman, say): null when not on the list.
function findOp(doc, who) { return matchOp((doc && doc.data) || [], who); }

module.exports = { DOC_ID, DOC_PK, CAP, RATINGS, readOps, emptyOps, cleanOp, publicOp, matchOp, findOp, nameKey, newId };
