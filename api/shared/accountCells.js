// ============================================================================
// CELL NUMBERS FOR APP ACCOUNTS, out of Clue's people.
// ============================================================================
// Part of "Get people from Clue" (/api/operators { mode:'clue' }): the same read of
// Clue's people also fills in the cell of everybody with a Field Assistant account,
// whatever their job title. Clue is only read; the number is kept on the account
// (user.phone, user.phoneSrc 'clue'), where admins see it in Manage Users.
//
//   * A number an admin typed (phoneSrc 'manual') is never replaced.
//   * Nobody loses a number because Clue has none.
//   * Who is who: the account's email, then the same name, then the looser name match in
//     shared/operators.js. These numbers are for texting people, so when it is not clear
//     who is who the account is left alone and listed, and a match under a name that
//     reads differently (a III, a middle name) is shown with what Clue calls them.
const { nameOf, phoneOf, stateOf } = require('./clue');
const { matchOp, nameKey } = require('./operators');

const text = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
const digits = (v) => String(v || '').replace(/[^0-9]/g, '').replace(/^1(?=[0-9]{10}$)/, '');
const plain = (n) => text(n).toLowerCase().replace(/[^a-z0-9 ]+/g, '');
const GONE = /inactive|deactivat|disabled|terminat|deleted|archived|suspended/i;
// '(714) 555-0100' out of any way of writing a ten-digit US number, '' out of anything else.
const cleanCell = (v) => { const p = phoneOf(v); return /^\([0-9]{3}\) [0-9]{3}-[0-9]{4}$/.test(p) ? p : ''; };

// { found: [{ id, name, phone, title, as? }], same, kept: [names], missing: [{ name, why }],
//   pms: [{ name, state }] }   pms = who Clue says is a project manager
function planCells(accounts, people) {
  const rows = people.filter((u) => u && !GONE.test(text(u.userStatus))).map((u) => ({
    name: nameOf(text(u.firstName) + ' ' + text(u.lastName)), email: text(u.email).toLowerCase(),
    phone: cleanCell(u.phoneNumber), title: text(u.jobTitle), state: stateOf(u.payClass) || stateOf(u.jobTitle),
  })).filter((r) => nameKey(r.name));
  const uses = {};
  rows.forEach((r) => { if (r.email) uses[r.email] = (uses[r.email] || 0) + 1; });
  rows.forEach((r) => { if (uses[r.email] > 1) r.email = ''; });   // a shared address says nothing about who is who

  const out = { found: [], same: 0, kept: [], missing: [], pms: rows.filter((r) => /\bproject\s+manager\b/i.test(r.title)).map((r) => ({ name: r.name, state: r.state })) };
  const list = accounts.filter((u) => u && u.role !== 'disabled');
  const hit = new Map(), taken = new Set();
  const take = (u, r) => { hit.set(u, r); taken.add(r); };
  list.forEach((u) => { const e = text(u.email).toLowerCase(), r = e && rows.find((x) => x.email === e && !taken.has(x)); if (r) take(u, r); });
  const open = () => list.filter((u) => !hit.has(u));
  const twice = new Set();
  // the same name, then the looser match; only when one account and one person fit each other
  [(u, left) => left.filter((r) => nameKey(r.name) === nameKey(u.name)),
   (u, left) => [matchOp(left.map((r) => ({ name: r.name, r })), { name: u.name })].filter(Boolean).map((x) => x.r)].forEach((fits) => {
    const left = rows.filter((r) => !taken.has(r)), want = new Map();
    open().filter((u) => !twice.has(u) && nameKey(u.name)).forEach((u) => {
      const f = fits(u, left);
      if (f.length > 1) twice.add(u); else if (f.length) want.set(f[0], (want.get(f[0]) || []).concat(u));
    });
    want.forEach((us, r) => { if (us.length === 1) take(us[0], r); else us.forEach((u) => twice.add(u)); });
  });

  list.forEach((u) => {
    const r = hit.get(u), name = u.name || u.email;
    if (u.phone && u.phoneSrc === 'manual') { if (r && r.phone && digits(r.phone) !== digits(u.phone)) out.kept.push(name); else out.same++; return; }
    if (r && r.phone) {
      if (digits(r.phone) === digits(u.phone)) { out.same++; return; }
      const f = { id: u.id, name, phone: r.phone, title: r.title };
      if (plain(r.name) !== plain(name)) f.as = r.name;
      out.found.push(f);
    } else if (u.phone) out.same++;
    else out.missing.push({ name, why: twice.has(u) ? 'more than one person could be them' : r ? 'no cell number in Clue' : 'not found in Clue' });
  });
  const az = (a, b) => String(a.name || a).localeCompare(String(b.name || b));
  ['found', 'kept', 'missing', 'pms'].forEach((k) => out[k].sort(az));
  return out;
}

async function saveCells(users, plan, now) {
  for (const f of plan.found) {
    const { resource } = await users.item(f.id, f.id).read();
    if (!resource || resource.phoneSrc === 'manual') continue;
    Object.assign(resource, { phone: f.phone, phoneSrc: 'clue', phoneAt: now });
    await users.items.upsert(resource);
  }
}

module.exports = { planCells, saveCells, cleanCell };
