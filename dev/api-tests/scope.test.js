// End-to-end checks of the Scope tab's notes, and of the move of old schedule scope
// items into them, against in-memory storage.
// Run: node dev/api-tests/scope.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const ed = { id: 'u-ed', email: 'ed@example.com', name: 'Ed Scheduler', role: 'user', sched: ['TX'] };
const A = '26-930-01', B = '26-930-02', C = '26-930-03';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const get = async (code, user) => (await h.call('project-board', user || hand, { query: { code } })).body;
const proj = async (code) => (await h.call('projects', hand, {})).body.projects.find((x) => x.code === code);
const rawProj = async (code) => (await h.records.item('projects', '__shared__').read()).resource.data.find((x) => x.code === code);
const entry = (id, kind, name, extra) => Object.assign({ id, kind, name, qty: 1, start: '2026-12-01', end: '2026-12-20', note: '' }, extra);

(async () => {
  for (const u of [admin, hand, ed]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    // A: scope items saved on its schedule before the Scope tab existed
    { code: A, name: 'JOB A', state: 'TX', active: true, schedule: [
      entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading', { amount: '45,000 CY' }), entry('s2', 'scope', 'Lime treatment', { start: '2026-12-08', end: '', note: 'north lot first' }), entry('t1', 'material', 'Lime', { amount: '400 tons' }) ] },
    { code: B, name: 'JOB B', state: 'CA', active: true, schedule: [entry('s9', 'scope', 'Fine grade')] },
    { code: C, name: 'JOB C', state: 'TX' },
  ] });

  console.log('scope items leave the schedule');
  await ok('reading the project list moves every job\'s scope items to its Scope notes, and off the schedule', async () => {
    const a = await proj(A);
    assert.deepStrictEqual(a.schedule.map((e) => e.id), ['m1', 't1']);
    assert.deepStrictEqual((await rawProj(A)).schedule.map((e) => e.id), ['m1', 't1'], 'really removed, not just hidden');
    assert.deepStrictEqual((await rawProj(B)).schedule, []);
    const notes = (await get(A)).board.scopeNotes;
    assert.deepStrictEqual(notes.map((n) => [n.date, n.text, n.by.name, n.src]), [
      ['2026-12-01', 'Mass grading — 45,000 CY (was on the schedule 2026-12-01 to 2026-12-20)', 'Schedule', 'schedule'],
      ['2026-12-08', 'Lime treatment. north lot first (was on the schedule 2026-12-08 onward)', 'Schedule', 'schedule']]);
    assert.strictEqual((await get(B)).board.scopeNotes.length, 1);
  });
  await ok('an older copy of the app re-sending them does not bring them back or double the notes', async () => {
    const stale = [entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading', { amount: '45,000 CY' }), entry('s2', 'scope', 'Lime treatment', { start: '2026-12-08', end: '' }), entry('t1', 'material', 'Lime', { amount: '400 tons' })];
    const r = await post('projects', ed, { mode: 'setSchedule', code: A, schedule: stale });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.schedule.map((e) => e.kind), ['machine', 'material']);
    assert.strictEqual((await get(A)).board.scopeNotes.length, 2);
  });
  await ok('a scope item an older copy adds becomes a note; a note somebody deleted stays deleted', async () => {
    const notes = (await get(A)).board.scopeNotes;
    assert.strictEqual((await post('project-board', admin, { mode: 'deleteScope', code: A, id: notes[0].id })).status, 200);
    const r = await post('projects', ed, { mode: 'setSchedule', code: A, schedule: [entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading'), entry('s7', 'scope', 'Curb backfill', { start: '2027-01-05', end: '2027-01-09' })] });
    assert.strictEqual(r.status, 200);
    const after = (await get(A)).board.scopeNotes.map((n) => n.text);
    assert.deepStrictEqual(after, ['Lime treatment. north lot first (was on the schedule 2026-12-08 onward)', 'Curb backfill (was on the schedule 2027-01-05 to 2027-01-09)']);
  });
  await ok('opening a job moves its scope items even if the project list has not been read since', async () => {
    const doc = (await h.records.item('projects', '__shared__').read()).resource;
    doc.data.find((x) => x.code === C).schedule = [entry('s3', 'scope', 'Topsoil spread')];
    await h.records.item('projects', '__shared__').replace(doc);
    assert.strictEqual((await get(C)).board.scopeNotes.length, 1);
    assert.deepStrictEqual((await rawProj(C)).schedule, []);
  });

  console.log('scope notes');
  let note;
  await ok('admins and the job\'s schedule editors write notes; everyone reads them', async () => {
    assert.strictEqual((await post('project-board', hand, { mode: 'upsertScope', code: C, note: { date: '2026-12-11', text: 'x' } })).status, 403);
    assert.strictEqual((await post('project-board', ed, { mode: 'upsertScope', code: B, note: { date: '2026-12-11', text: 'x' } })).status, 403, 'a Texas editor on a California job');
    let r = await post('project-board', ed, { mode: 'upsertScope', code: C, note: { date: '2026-12-11', text: '  Stay off the west side.\nDon\'t fine grade the crane path.  ' } });
    assert.strictEqual(r.status, 200);
    note = r.body.board.scopeNotes.find((n) => !n.src);
    assert.strictEqual(note.text, 'Stay off the west side.\nDon\'t fine grade the crane path.'); assert.strictEqual(note.by.name, ed.name); assert.strictEqual(note.date, '2026-12-11');
    r = await post('project-board', admin, { mode: 'upsertScope', code: B, note: { date: '2026-12-11', text: 'Admin note' } });
    assert.strictEqual(r.status, 200, 'an admin can on any job');
    assert.ok((await get(C, hand)).board.scopeNotes.some((n) => n.id === note.id));
  });
  await ok('a note needs a date and some text; editing keeps who wrote it and records who changed it', async () => {
    assert.strictEqual((await post('project-board', ed, { mode: 'upsertScope', code: C, note: { date: '', text: 'x' } })).status, 400);
    assert.strictEqual((await post('project-board', ed, { mode: 'upsertScope', code: C, note: { date: '2026-12-11', text: '   ' } })).status, 400);
    assert.strictEqual((await post('project-board', ed, { mode: 'upsertScope', code: C, note: { id: 'gone', date: '2026-12-11', text: 'x' } })).status, 404);
    const r = await post('project-board', admin, { mode: 'upsertScope', code: C, note: { id: note.id, date: '2026-12-12', text: 'Stay off the west side.' } });
    const n = r.body.board.scopeNotes.find((x) => x.id === note.id);
    assert.strictEqual(n.date, '2026-12-12'); assert.strictEqual(n.by.name, ed.name); assert.strictEqual(n.editedBy.name, admin.name);
    assert.strictEqual((await post('project-board', hand, { mode: 'deleteScope', code: C, id: note.id })).status, 403);
    assert.strictEqual((await post('project-board', ed, { mode: 'deleteScope', code: C, id: note.id })).status, 200);
    assert.ok(!(await get(C)).board.scopeNotes.some((x) => x.id === note.id));
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
