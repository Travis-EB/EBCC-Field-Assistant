// ============================================================================
// SYNC PROJECTS FROM CLUE: Clue's projects -> the app's project list, preview first.
// ============================================================================
// Used by /api/projects { mode: 'clue' }. Clue is only ever read (shared/clueApi.js).
//
// WHO IS WHO: the job number, and nothing else (Travis, 2026-12-16: it never changes).
// It is compared without spaces, dashes or case, so '26 292 03' is 26-292-03.
//
// WHAT IT DOES
//   * A job that is active in Clue and not in the app is offered, with its name and state.
//   * A job in both keeps everything it has here. When Clue has another name for it that
//     is offered too; a state is only filled in when the job has none.
//   * Shops and yards that have a number are offered on their own (`yards`). Their
//     number says nothing about the state (TX Shop is 00-001-02), so Clue's state or the
//     name does.
//   * Closed jobs, anything without a job number, and entries named "DO NOT USE" are left
//     out and counted. A job closed in Clue is listed, not touched: it may still be on the
//     Schedule waiting for its retention.
//   * A project somebody deleted here is not brought back (restore it in Job Books).
// An admin picks which new jobs and which names to take.
const crypto = require('crypto');
const { readAll } = require('./clueApi');
const { stateOf } = require('./clue');

const JOB = /^([0-9]{2})([0-9]{3})([0-9]{2})$/;
const keyOf = (code) => String(code == null ? '' : code).toLowerCase().replace(/[^a-z0-9]/g, '');
const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const plain = (s) => text(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// The last two digits of a job number are the division: 02 California, 03 Texas.
const DIVISION = { '02': 'CA', '03': 'TX' };

const readProjects = () => readAll('projects', 'idProject', 'projects');

// { add: [{ code, name, state }], yards: [the same], rename: [{ code, name, was }], states: [{ code, name, state }],
//   same, closedHere: [{ code, name }], deleted: [{ code, name }], twice: [{ code, names }],
//   left: { closed, yards, noNumber: [names] } }
function planProjects(doc, rows) {
  const out = { add: [], yards: [], rename: [], states: [], same: 0, closedHere: [], deleted: [], twice: [], left: { closed: 0, yards: 0, noNumber: [] } };
  const here = new Map(), gone = new Set();
  ((doc && doc.data) || []).forEach((p) => { if (p && p.code) here.set(keyOf(p.code), p); });
  ((doc && doc.deleted) || []).forEach((p) => { if (p && p.code) gone.add(keyOf(p.code)); });

  const jobs = new Map();
  rows.forEach((r) => {
    if (!r || /^do not use\b/i.test(text(r.name))) return;
    const m = JOB.exec(keyOf(r.code)), name = text(r.name, 120);
    const job = { key: keyOf(r.code), name, open: /^active$/i.test(text(r.status)), yard: /shop|yard/i.test(text(r.type)), at: String(r.lastUpdatedUTC || ''), state: stateOf(r.state) };
    if (!m || !name) { if (job.open && !job.yard) out.left.noNumber.push(name || text(r.code, 40) || 'No name'); else if (job.yard) out.left.yards++; else out.left.closed++; return; }
    job.code = m[1] + '-' + m[2] + '-' + m[3];
    job.state = job.yard ? job.state || stateOf(name) : DIVISION[m[3]] || job.state;
    jobs.set(job.key, (jobs.get(job.key) || []).concat(job));
  });

  jobs.forEach((list, key) => {
    // The same number twice in Clue is one job: the open entry counts, then the latest.
    list.sort((a, b) => (b.open - a.open) || b.at.localeCompare(a.at));
    const j = list[0], p = here.get(key);
    if (new Set(list.filter((x) => x.open).map((x) => plain(x.name))).size > 1) out.twice.push({ code: j.code, names: list.filter((x) => x.open).map((x) => x.name) });
    if (p) {
      let same = true;
      if (!j.open) { if (!p.archived) out.closedHere.push({ code: p.code, name: p.name }); }
      else if (plain(j.name) !== plain(p.name)) { out.rename.push({ code: p.code, name: j.name, was: p.name }); same = false; }
      if (!p.state && j.state) { out.states.push({ code: p.code, name: p.name, state: j.state }); same = false; }
      if (same) out.same++;
    } else if (!j.open) out.left.closed++;
    else if (gone.has(key)) out.deleted.push({ code: j.code, name: j.name });
    else out[j.yard ? 'yards' : 'add'].push({ code: j.code, name: j.name, state: j.state });
  });
  const newest = (a, b) => b.code.localeCompare(a.code, undefined, { numeric: true });
  ['add', 'yards', 'rename', 'states', 'closedHere', 'deleted', 'twice'].forEach((k) => out[k].sort(newest));
  out.left.noNumber.sort((a, b) => a.localeCompare(b));
  return out;
}

// Puts the picked parts of a plan on the list (changes doc.data). -> how many of each.
function applyProjects(doc, plan, pick, me, now) {
  const want = (list, codes) => { const s = new Set((Array.isArray(codes) ? codes : []).map(keyOf)); return list.filter((x) => s.has(keyOf(x.code))); };
  const find = (code) => doc.data.find((p) => p && keyOf(p.code) === keyOf(code));
  const add = want(plan.add.concat(plan.yards), pick.add), rename = want(plan.rename, pick.rename);
  add.forEach((j) => {
    const p = { code: j.code, name: j.name, createdAt: now, createdBy: me.email, src: 'clue' };
    if (j.state) { p.state = j.state; p.stateSetBy = 'clue'; p.stateSetAt = now; }
    doc.data.push(p);
  });
  rename.forEach((j) => { const p = find(j.code); if (p) { p.name = j.name; p.nameSetBy = me.email; p.nameSetAt = now; } });
  plan.states.forEach((j) => { const p = find(j.code); if (p && !p.state) { p.state = j.state; p.stateSetBy = 'clue'; p.stateSetAt = now; } });
  return { added: add.length, renamed: rename.length, states: plan.states.length };
}

// A fingerprint of a preview: an import has to be of the same one.
const signProjects = (plan) => crypto.createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 24);

module.exports = { readProjects, planProjects, applyProjects, signProjects };
