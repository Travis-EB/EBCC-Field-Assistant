// ============================================================================
// THE OPERATOR IMPORT: turning a spreadsheet into operator rows.
// READ THIS BEFORE CHANGING IT. (The file is named for Clue because the people
// list comes from there; nothing here calls Clue. The calls are in clueApi.js.)
// ============================================================================
// Two kinds of spreadsheet feed the operator list, and neither is a live sync:
//
//   * THE RATINGS. The A / B / C operator ratings are kept in a spreadsheet — not
//     in Clue. A sheet with a Name column and a Grade column sets ratings.
//   * THE PEOPLE. Clue (fleet / dispatch / payroll) holds the employee profiles
//     and its People directory can be exported as a spreadsheet. That brings in
//     names, titles, states, cells and emails — never a rating.
//
//   Either one is dropped on "Import from a spreadsheet" in the ABC Operator
//   Program tab. The browser reads the file into a plain table (rows of cells)
//   and posts it to /api/operators { mode: 'import', table }. tableToRows() below
//   turns that table into operator rows; shared/operators.js merges them in.
//
// WHAT A CLUE EXPORT LOOKS LIKE. Clue's People directory export
// (people_directory_<date>.csv, first seen 2026-12-11) has these headings:
//   Name, User Code, Role Name, User Status, Job Title, Pay Class,
//   Associated Projects, crew, Email, Phone Number, Operational Status, Clock In Status
// From it the import takes the name, Job Title, Email, Phone Number, the state out
// of Pay Class ("Operator TX", "Foreman CA") and whether the person is Active. It
// has NO grade column: the A / B / C ratings are not kept in Clue, so importing the
// directory adds people and fills in contact details, and never changes a rating.
// Ratings come from a list with a Grade column (or are set by hand in the tab).
// COLUMNS also lists other headings a report might use. For a different report:
//   1. look at its header row and add any heading that is missing to COLUMNS;
//   2. if the grade is not a plain A / B / C in one cell, fix gradeOf().
// Clue has an API too (shared/clueApi.js). It is only tested so far, not used for the
// list; if it takes over from the export, turn its people into these same rows.
// ============================================================================

// field -> the headings (lower case, punctuation ignored) that feed it
const COLUMNS = {
  name: ['name', 'employee', 'employee name', 'operator', 'operator name', 'full name', 'display name'],
  first: ['first', 'first name', 'firstname', 'given name'],
  last: ['last', 'last name', 'lastname', 'surname', 'family name'],
  rating: ['rating', 'grade', 'abc', 'abc rating', 'abc grade', 'operator grade', 'operator rating', 'operator class', 'abc class'],
  phone: ['phone', 'cell', 'cell phone', 'mobile', 'mobile phone', 'phone number', 'cell number'],
  email: ['email', 'e-mail', 'email address', 'work email'],
  state: ['state', 'pay class', 'region', 'office', 'work state', 'division'],
  status: ['user status', 'employee status', 'status'],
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
// Clue writes a cell as +17145550100; on the list it reads (714) 555-0100. Anything
// that is not a ten-digit US number is left as it came.
function phoneOf(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  const d = s.replace(/[^0-9]/g, '');
  const ten = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  return /^\+?1?[0-9 ().-]+$/.test(s) && ten.length === 10 ? '(' + ten.slice(0, 3) + ') ' + ten.slice(3, 6) + '-' + ten.slice(6) : s;
}
function stateOf(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (s === 'TX' || s === 'TEXAS' || /^TX\b/.test(s)) return 'TX';
  if (s === 'CA' || s === 'CALIFORNIA' || /^CA\b/.test(s)) return 'CA';
  // Clue's Pay Class carries the state at the end: "Operator TX", "Grade Checker CA"
  const m = /\b(TX|CA)$/.exec(s);
  return m ? m[1] : '';
}

// table = [[cell, …], …] with the header row somewhere in the first ten rows.
// Returns { rows: [{ name, rating, phone, email, state, title, active? }], columns: { field: heading }, skipped }
// (active: false only when the export has a status column and the person is not Active)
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
    const row = { name, rating: gradeOf(cell(r, 'rating')), phone: phoneOf(cell(r, 'phone')), email: cell(r, 'email').toLowerCase(), state: stateOf(cell(r, 'state')), title: cell(r, 'title') };
    if (map.status != null && cell(r, 'status') && !/^active$/i.test(cell(r, 'status'))) row.active = false;
    rows.push(row);
  });
  const columns = {};
  Object.keys(map).forEach((f) => { columns[f] = String(t[head][map[f]]); });
  return { rows, columns, skipped };
}

module.exports = { COLUMNS, gradeOf, nameOf, stateOf, phoneOf, tableToRows };
