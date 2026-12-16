// ============================================================================
// GET PEOPLE FROM CLUE: Clue's people -> the operator list, with a preview first.
// ============================================================================
// Used by /api/operators { mode: 'clue' }. It reads Clue (shared/clueApi.js, which can
// only read) and changes nothing but this app's own operator list.
//
// WHO COMES IN: people whose Clue job title is one of WANTED (Travis, 2026-12-15:
// foremen, grade checkers, anything with "GPS", and operators). To add a title, add a
// line there. The preview lists every other title with its head count, so one that
// should have been in is easy to spot.
//
// WHAT IT DOES TO THE LIST
//   * Somebody new is added, not rated. People who have left are not added.
//   * Somebody already on it gets Clue's cell, email and state where Clue has one. A
//     rating or a name is never touched, a title is only filled in when there is none,
//     and a company email is never swapped for a personal one.
//   * Somebody no longer active in Clue is marked inactive. Nobody is removed, and
//     nobody an admin marked inactive is switched back on.
//
// WHO IS WHO: by the Clue id from an earlier import, then email, then the same name,
// then the looser name match in shared/operators.js. One person on the list is never
// matched to two people in Clue: when it is not clear who is who they are left out and
// named in the preview ("unsure"), for an admin to sort out by hand.
const crypto = require('crypto');
const { clueGet } = require('./clueApi');
const { nameOf, phoneOf, stateOf } = require('./clue');
const { CAP, cleanOp, matchOp, nameKey, newId } = require('./operators');

const WANTED = [
  /\bfore(man|men|person|people|woman|women)\b/i,
  /\bgrade\s*-?\s*checkers?\b/i,
  /gps/i,
  /\boperators?\b/i,
];
const wanted = (title) => WANTED.some((re) => re.test(title));
const COMPANY = /@earthbasics\.net$/i;
// Only a status that plainly says so counts as gone: an unknown word must not switch people off.
const GONE = /inactive|deactivat|disabled|terminat|deleted|archived|suspended/i;

const PAGE = 100, MAX_PAGES = 30;
const text = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const digits = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^1(?=[0-9]{10}$)/, '');

const SAYS = {
  settings: 'Clue is not set up in the app\'s Azure settings yet.',
  token: 'Clue refused the token. Check CLUE_TOKEN_NAME and CLUE_TOKEN in the app\'s Azure settings.',
  denied: 'The Clue token is not allowed to read people.',
  busy: 'Clue is busy. Try again in a minute.',
  timeout: 'Clue took too long to answer. Try again.',
  network: 'Could not reach Clue. Try again in a minute.',
  error: 'Clue answered with an error. Try again in a minute.',
};

// Everybody in Clue: { users } or { error }. All of them or an error, never a part.
async function readPeople() {
  const byId = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await clueGet('people', { page_number: page, page_size: PAGE });
    if (!r.ok) return { error: SAYS[r.why] || SAYS.error };
    const before = byId.size;
    r.data.forEach((u) => { if (u && u.idUser != null) byId.set(String(u.idUser), u); });
    if (r.total != null ? byId.size >= r.total : r.data.length < PAGE) return { users: [...byId.values()] };
    if (byId.size === before) break;   // nothing new on this page, yet Clue says there are more
  }
  return { error: 'Clue sent only part of its people list, so nothing was brought in. Try again.' };
}

const rowOf = (u) => {
  const op = cleanOp({ name: nameOf(text(u.firstName) + ' ' + text(u.lastName)), title: text(u.jobTitle), phone: phoneOf(u.phoneNumber), email: text(u.email), state: stateOf(u.payClass) });
  return op && nameKey(op.name) ? Object.assign(op, { clueId: String(u.idUser), gone: GONE.test(text(u.userStatus)), take: wanted(op.title) }) : null;
};

// Works the people into doc.data (changes it) and says what was done:
// { found, added: [{ name, title, state }], updated: [{ name, as?, fields }], off: [{ name }],
//   unchanged, keptOff: [names], unsure: [{ name, why }], titles: [{ title, n, take }] }
function applyPeople(doc, users, now, by) {
  const all = users.map(rowOf).filter(Boolean);
  // an address shared by several people says nothing about who is who
  const uses = {};
  all.forEach((r) => { if (r.email) uses[r.email] = (uses[r.email] || 0) + 1; });
  all.forEach((r) => { if (uses[r.email] > 1) r.email = ''; });

  const out = { found: 0, added: [], updated: [], off: [], unchanged: 0, keptOff: [], unsure: [], titles: [] };
  const count = new Map();
  all.filter((r) => !r.gone).forEach((r) => {
    const k = r.title.toLowerCase(), t = count.get(k) || { title: r.title, n: 0, take: r.take };
    t.n++; count.set(k, t);
  });
  out.titles = [...count.values()].sort((a, b) => b.n - a.n || a.title.localeCompare(b.title));

  // Somebody who left and came back has two entries in Clue: the active one counts.
  const here = new Set(all.filter((r) => !r.gone).map((r) => nameKey(r.name)));
  const rows = all.filter((r) => (r.gone ? !here.has(nameKey(r.name)) : r.take));
  out.found = rows.filter((r) => !r.gone).length;

  const list = doc.data, claimed = new Map();   // operator -> row
  const claim = (r, op) => { if (op && !claimed.has(op)) { claimed.set(op, r); r.op = op; } };
  const left = () => rows.filter((r) => !r.op);
  rows.forEach((r) => claim(r, list.find((op) => op.clueId && op.clueId === r.clueId)));
  left().forEach((r) => claim(r, r.email && list.find((op) => op.email === r.email && !claimed.has(op))));
  const twins = {};
  left().filter((r) => !r.gone).forEach((r) => { const k = nameKey(r.name); (twins[k] = twins[k] || []).push(r); });
  Object.keys(twins).forEach((k) => {
    if (twins[k].length < 2) return;
    twins[k].forEach((r) => { r.skip = true; });
    out.unsure.push({ name: twins[k][0].name, why: twins[k].length + ' people in Clue have this name' });
  });
  left().filter((r) => !r.skip).forEach((r) => claim(r, list.find((op) => !claimed.has(op) && nameKey(op.name) === nameKey(r.name))));
  // the looser match: only when exactly one person in Clue fits the one on the list, and
  // never to switch somebody off
  const loose = new Map();
  left().filter((r) => !r.skip && !r.gone).forEach((r) => {
    const op = matchOp(list.filter((x) => !claimed.has(x)), { name: r.name });
    if (op) loose.set(op, (loose.get(op) || []).concat(r));
  });
  loose.forEach((rs, op) => {
    if (rs.length === 1) return claim(rs[0], op);
    rs.forEach((r) => { r.skip = true; });
    out.unsure.push({ name: rs.map((r) => r.name).join(' / '), why: 'either could be ' + op.name + ' on the list' });
  });

  rows.filter((r) => !r.skip).forEach((r) => {
    const op = r.op;
    if (!op) {
      if (r.gone) return;
      // a name the list already has belongs to somebody matched to another entry in Clue
      if (list.some((x) => nameKey(x.name) === nameKey(r.name))) { out.unsure.push({ name: r.name, why: 'this name is already on the list for someone else' }); return; }
      if (list.length >= CAP) { out.unsure.push({ name: r.name, why: 'the list is full' }); return; }
      list.push({ id: newId(), name: r.name, rating: '', state: r.state, title: r.title, phone: r.phone, email: r.email, active: true, src: 'clue', clueId: r.clueId, createdAt: now, updatedAt: now, updatedBy: by });
      out.added.push({ name: r.name, title: r.title, state: r.state });
      return;
    }
    if (r.gone) {
      if (op.active === false) { out.unchanged++; return; }
      op.active = false; op.clueId = r.clueId; op.updatedAt = now; op.updatedBy = by;
      out.off.push({ name: op.name });
      return;
    }
    if (op.active === false) out.keptOff.push(op.name);
    const fields = [];
    if (r.phone && digits(r.phone) !== digits(op.phone)) { op.phone = r.phone; fields.push('cell'); }
    if (r.email && r.email !== (op.email || '') && !(COMPANY.test(op.email || '') && !COMPANY.test(r.email))) { op.email = r.email; fields.push('email'); }
    if (r.state && r.state !== (op.state || '')) { op.state = r.state; fields.push('state'); }
    if (r.title && !op.title) { op.title = r.title; fields.push('title'); }
    if (!fields.length) { out.unchanged++; return; }
    op.clueId = r.clueId; op.updatedAt = now; op.updatedBy = by;
    const e = { name: op.name, fields };
    if (nameKey(op.name) !== nameKey(r.name)) e.as = r.name;   // what Clue calls them
    out.updated.push(e);
  });
  const az = (a, b) => String(a.name || a).localeCompare(String(b.name || b));
  ['added', 'updated', 'off', 'keptOff', 'unsure'].forEach((k) => out[k].sort(az));
  return out;
}

// A fingerprint of what a preview showed, values included. The import has to come out
// the same: if Clue or the list changed in between, the admin is shown the new preview.
function signPlan(plan, doc) {
  const names = new Set(plan.added.concat(plan.updated, plan.off).map((x) => x.name));
  const after = doc.data.filter((op) => names.has(op.name)).map((op) => [op.name, op.title, op.state, op.phone, op.email, op.active !== false]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return crypto.createHash('sha256').update(JSON.stringify([plan, after])).digest('hex').slice(0, 24);
}

module.exports = { WANTED, wanted, readPeople, applyPeople, signPlan };
