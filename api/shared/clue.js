// ============================================================================
// CLUE SYNC — STUB.  READ THIS BEFORE CHANGING THE OPERATOR IMPORT.
// ============================================================================
// Clue (fleet / dispatch / payroll) is where employee profiles and the A/B/C
// operator grades live, but Clue has NO API. So there is no live sync, and there
// is nothing here that calls Clue. What stands in for it:
//
//   an admin exports the employee / operator list from Clue as a spreadsheet,
//   and drops it on "Import from a Clue export" in the ABC Operator Program tab.
//   The browser reads the file into a plain table (rows of cells) and posts it to
//   /api/operators { mode: 'import', table }. tableToRows() below turns that
//   table into operator rows; shared/operators.js merges them into the list.
//
// THE ONLY PART THAT IS A GUESS is the column names. No real Clue export has been
// seen yet, so COLUMNS lists the headings such a report is likely to use. When a
// real export is in hand:
//   1. open it, look at the header row;
//   2. add any heading that is missing to the right list in COLUMNS;
//   3. if the grade is not a plain A / B / C in one cell, fix gradeOf().
// Nothing else needs to change. If Clue ever ships an API, replace the import
// with a call here and keep returning the same rows.
// ============================================================================

// field -> the headings (lower case, punctuation ignored) that feed it
const COLUMNS = {
  name: ['name', 'employee', 'employee name', 'operator', 'operator name', 'full name', 'display name'],
  first: ['first', 'first name', 'firstname', 'given name'],
  last: ['last', 'last name', 'lastname', 'surname', 'family name'],
  rating: ['rating', 'grade', 'abc', 'abc rating', 'abc grade', 'operator grade', 'operator rating', 'operator class', 'abc class'],
  phone: ['phone', 'cell', 'cell phone', 'mobile', 'mobile phone', 'phone number', 'cell number'],
  email: ['email', 'e-mail', 'email address', 'work email'],
  state: ['state', 'region', 'office', 'work state', 'division'],
  title: ['title', 'job title', 'position', 'role', 'craft', 'trade'],
};
const norm = (h) => String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// 'A', 'a', 'A operator', 'Grade B' -> 'A' / 'B' / 'C'; anything else -> ''.
function gradeOf(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (/^[ABC]$/.test(s)) return s;
  const m = /^(?:GRADE|CLASS|LEVEL|OPERATOR)?\s*([ABC])(?:\s*[-+]?\s*(?:OPERATOR|GRADE|CLASS|LEVEL)?)?$/.exec(s);
  return m ? m[1] : '';
}
// 'PECOY, TRAVIS J' -> 'Travis J Pecoy'; 'MARIA LOPEZ' -> 'Maria Lopez'.
function nameOf(v) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const comma = s.indexOf(',');
  if (comma > 0) s = (s.slice(comma + 1) + ' ' + s.slice(0, comma)).replace(/\s+/g, ' ').trim();
  if (s && s === s.toUpperCase()) s = s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  return s;
}
function stateOf(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (s === 'TX' || s === 'TEXAS' || /^TX\b/.test(s)) return 'TX';
  if (s === 'CA' || s === 'CALIFORNIA' || /^CA\b/.test(s)) return 'CA';
  return '';
}

// table = [[cell, …], …] with the header row somewhere in the first ten rows.
// Returns { rows: [{ name, rating, phone, email, state, title }], columns: { field: heading }, skipped }
// or { error } when no name column can be found.
function tableToRows(table) {
  const t = (Array.isArray(table) ? table : []).filter((r) => Array.isArray(r)).slice(0, 5000);
  let head = -1, map = null;
  for (let i = 0; i < Math.min(10, t.length) && head < 0; i++) {
    const m = {};
    t[i].forEach((cell, c) => {
      const h = norm(cell);
      if (!h) return;
      Object.keys(COLUMNS).forEach((f) => { if (m[f] == null && COLUMNS[f].includes(h)) m[f] = c; });
    });
    if (m.name != null || (m.first != null && m.last != null)) { head = i; map = m; }
  }
  if (head < 0) return { error: 'Could not find a name column. The first row should have headings such as Name and Grade.' };
  const cell = (r, f) => (map[f] == null ? '' : String(r[map[f]] == null ? '' : r[map[f]]).replace(/\s+/g, ' ').trim());
  const rows = []; let skipped = 0;
  t.slice(head + 1).forEach((r) => {
    const name = nameOf(map.name != null ? cell(r, 'name') : (cell(r, 'first') + ' ' + cell(r, 'last')));
    if (!name) { if (r.some((c) => String(c == null ? '' : c).trim())) skipped++; return; }
    rows.push({ name, rating: gradeOf(cell(r, 'rating')), phone: cell(r, 'phone'), email: cell(r, 'email').toLowerCase(), state: stateOf(cell(r, 'state')), title: cell(r, 'title') });
  });
  const columns = {};
  Object.keys(map).forEach((f) => { columns[f] = String(t[head][map[f]]); });
  return { rows, columns, skipped };
}

module.exports = { COLUMNS, gradeOf, nameOf, stateOf, tableToRows };
