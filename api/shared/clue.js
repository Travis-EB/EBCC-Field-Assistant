// How Clue writes a name, a cell and a state -> how the operator list does.
// Used by shared/cluePeople.js. Nothing here calls Clue: the calls are in clueApi.js.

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

module.exports = { nameOf, stateOf, phoneOf };
