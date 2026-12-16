// End-to-end checks of scope items (the 'Scope' section of a job's action items), and of
// what used to be scope — schedule entries, then dated notes — becoming them, against
// in-memory storage.
// Run: node dev/api-tests/scope.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const ed = { id: 'u-ed', email: 'ed@example.com', name: 'Ed Scheduler', role: 'user', sched: ['TX'] };
const A = '26-930-01', B = '26-930-02', C = '26-930-03', D = '26-930-04', E = '26-930-05';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const get = async (code, user) => (await h.call('project-board', user || hand, { query: { code } })).body;
const proj = async (code) => (await h.call('projects', hand, {})).body.projects.find((x) => x.code === code);
const rawProj = async (code) => (await h.records.item('projects', '__shared__').read()).resource.data.find((x) => x.code === code);
const scopeOf = (b) => b.tasks.filter((t) => t.phase === 'Scope');
const entry = (id, kind, name, extra) => Object.assign({ id, kind, name, qty: 1, start: '2026-12-01', end: '2026-12-20', note: '' }, extra);

(async () => {
  for (const u of [admin, hand, ed]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    // A: scope items saved on its schedule, from when scope was a kind of schedule entry
    { code: A, name: 'JOB A', state: 'TX', active: true, schedule: [
      entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading', { amount: '45,000 CY' }), entry('s2', 'scope', 'Lime treatment', { start: '2026-12-08', end: '', note: 'north lot first' }), entry('t1', 'material', 'Lime', { amount: '400 tons' }) ] },
    { code: B, name: 'JOB B', state: 'CA', active: true, schedule: [entry('s9', 'scope', 'Fine grade')] },
    { code: C, name: 'JOB C', state: 'TX' }, { code: D, name: 'JOB D', state: 'TX' }, { code: E, name: 'JOB E', state: 'TX' },
  ] });

  console.log('scope items leave the schedule');
  await ok('reading the project list moves every job\'s scope items to its action items, and off the schedule', async () => {
    const a = await proj(A);
    assert.deepStrictEqual(a.schedule.map((e) => e.id), ['m1', 't1']);
    assert.deepStrictEqual((await rawProj(A)).schedule.map((e) => e.id), ['m1', 't1'], 'really removed, not just hidden');
    assert.deepStrictEqual((await rawProj(B)).schedule, []);
    const items = scopeOf((await get(A)).board);
    assert.deepStrictEqual(items.map((n) => [n.date, n.text, n.createdBy.name, n.src]), [
      ['2026-12-01', 'Mass grading — 45,000 CY (was on the schedule 2026-12-01 to 2026-12-20)', 'Schedule', 'schedule'],
      ['2026-12-08', 'Lime treatment. north lot first (was on the schedule 2026-12-08 onward)', 'Schedule', 'schedule']]);
    assert.strictEqual(scopeOf((await get(B)).board).length, 1);
    assert.strictEqual((await proj(A)).board.open, 2, 'they count as open action items');
  });
  await ok('an older copy of the app re-sending them does not bring them back or double them', async () => {
    const stale = [entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading', { amount: '45,000 CY' }), entry('s2', 'scope', 'Lime treatment', { start: '2026-12-08', end: '' }), entry('t1', 'material', 'Lime', { amount: '400 tons' })];
    const r = await post('projects', ed, { mode: 'setSchedule', code: A, schedule: stale });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.schedule.map((e) => e.kind), ['machine', 'material']);
    assert.strictEqual(scopeOf((await get(A)).board).length, 2);
  });
  await ok('a scope entry an older copy adds becomes a scope item; one somebody deleted stays deleted', async () => {
    const items = scopeOf((await get(A)).board);
    assert.strictEqual((await post('project-board', admin, { mode: 'deleteTask', code: A, id: items[0].id })).status, 200);
    const r = await post('projects', ed, { mode: 'setSchedule', code: A, schedule: [entry('m1', 'machine', 'Blade: JD772'), entry('s1', 'scope', 'Mass grading'), entry('s7', 'scope', 'Curb backfill', { start: '2027-01-05', end: '2027-01-09' })] });
    assert.strictEqual(r.status, 200);
    const after = scopeOf((await get(A)).board).map((n) => n.text);
    assert.deepStrictEqual(after, ['Lime treatment. north lot first (was on the schedule 2026-12-08 onward)', 'Curb backfill (was on the schedule 2027-01-05 to 2027-01-09)']);
  });
  await ok('opening a job moves its scope items even if the project list has not been read since', async () => {
    const doc = (await h.records.item('projects', '__shared__').read()).resource;
    doc.data.find((x) => x.code === C).schedule = [entry('s3', 'scope', 'Topsoil spread')];
    await h.records.item('projects', '__shared__').replace(doc);
    assert.strictEqual(scopeOf((await get(C)).board).length, 1);
    assert.deepStrictEqual((await rawProj(C)).schedule, []);
  });

  console.log('scope notes from the old Scope tab');
  await ok('opening a job turns its notes into open scope items: text, date, author and files kept, once', async () => {
    const PDF = { folder: 'Plans', name: 'Grading plan.pdf', by: { email: ed.email, name: ed.name }, at: '2026-12-12T15:00:00Z' };
    await h.records.items.upsert({ id: 'board:' + D, ownerId: '__shared__', type: 'project_board', code: D, move: 2, notes: '', minutes: [], contacts: [], updatedAt: '', secondMoveListV: 2,
      tasks: [{ id: 'k1', text: 'Bench the building', phase: '2nd move', assignee: null, due: '', done: true, createdBy: { email: '', name: '' }, createdAt: '2026-12-01' }], summary: { open: 0, done: 1, updatedAt: '', move: 2, parked: 0 },
      scopeNotes: [{ id: 'n1', date: '2026-12-12', text: 'Lime the site.\nCrane path included.', by: { email: ed.email, name: ed.name }, at: '2026-12-12T15:00:00Z', files: [PDF] }, { id: 'n2', date: '2026-12-13', text: 'Move topsoil', by: { email: admin.email, name: admin.name }, at: '2026-12-13T15:00:00Z' }] });
    for (let i = 0; i < 2; i++) {
      const bd = (await get(D)).board;
      assert.ok(!('scopeNotes' in bd));
      assert.deepStrictEqual(scopeOf(bd).map((t) => [t.id, t.text, t.date, t.done, t.createdBy.name, (t.files || []).length]), [
        ['n1', 'Lime the site.\nCrane path included.', '2026-12-12', false, ed.name, 1], ['n2', 'Move topsoil', '2026-12-13', false, admin.name, 0]]);
      assert.deepStrictEqual([bd.summary.open, bd.summary.done, bd.summary.parked], [2, 1, 0], 'scope counts whatever move the job is in');
    }
  });
  await ok('a change to a board nobody has opened since does not lose its notes', async () => {
    await h.records.items.upsert({ id: 'board:' + E, ownerId: '__shared__', type: 'project_board', code: E, tasks: [], notes: '', minutes: [], contacts: [], summary: { open: 0, done: 0 }, updatedAt: '',
      scopeNotes: [{ id: 'n9', date: '2026-12-12', text: 'Keep me', by: { email: ed.email, name: ed.name }, at: '2026-12-12T15:00:00Z' }] });
    const r = await post('project-board', hand, { mode: 'upsertTask', code: E, task: { text: 'Call the lab' } });
    assert.deepStrictEqual(r.body.board.tasks.map((t) => [t.phase, t.text]), [['Scope', 'Keep me'], ['General', 'Call the lab']]);
  });

  console.log('scope items');
  const up = (user, code, task) => post('project-board', user, { mode: 'upsertTask', code, task: Object.assign({ phase: 'Scope' }, task) });
  let item;
  await ok('admins and the job\'s schedule editors add them; everyone sees them and checks them off', async () => {
    assert.strictEqual((await up(hand, C, { text: 'x' })).status, 403);
    assert.strictEqual((await up(ed, B, { text: 'x' })).status, 403, 'a Texas editor on a California job');
    assert.strictEqual((await up(admin, B, { text: 'Admin item' })).status, 200, 'an admin can on any job');
    let r = await up(ed, C, { text: '  Lime the north lot.\nThen the pad.  ', date: '2026-12-16' });
    assert.strictEqual(r.status, 200);
    item = scopeOf(r.body.board).find((t) => !t.src);
    assert.deepStrictEqual([item.text, item.date, item.createdBy.name, item.done], ['Lime the north lot.\nThen the pad.', '2026-12-16', ed.name, false]);
    r = await post('project-board', hand, { mode: 'toggleTask', code: C, id: item.id, done: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(scopeOf((await get(C, hand)).board).find((t) => t.id === item.id).doneBy.name, hand.name);
  });
  await ok('only they change or delete one, or turn an action item into one', async () => {
    assert.strictEqual((await up(hand, C, { id: item.id, text: 'Mine now' })).status, 403);
    assert.strictEqual((await up(hand, C, { id: item.id, text: 'Mine now', phase: 'General' })).status, 403);
    assert.strictEqual((await post('project-board', hand, { mode: 'deleteTask', code: C, id: item.id })).status, 403);
    const own = (await up(hand, C, { text: 'Call the lab', phase: 'General' })).body.board.tasks.find((t) => t.text === 'Call the lab');
    assert.strictEqual((await up(hand, C, { id: own.id, text: 'Call the lab' })).status, 403);
    const r = await up(ed, C, { id: item.id, text: 'Lime the north lot.' });
    const t = r.body.board.tasks.find((x) => x.id === item.id);
    assert.deepStrictEqual([t.text, t.date, t.createdBy.name], ['Lime the north lot.', '2026-12-16', ed.name], 'another editor\'s change keeps who wrote it and when');
    assert.strictEqual((await post('project-board', ed, { mode: 'deleteTask', code: C, id: item.id })).status, 200);
  });
  await ok('an older copy of the app still adds, changes and deletes scope notes: they are scope items', async () => {
    const old = (user, note) => post('project-board', user, { mode: 'upsertScope', code: C, note });
    assert.strictEqual((await old(hand, { date: '2026-12-11', text: 'x' })).status, 403);
    assert.strictEqual((await old(ed, { date: '', text: 'x' })).status, 400);
    assert.strictEqual((await old(ed, { date: '2026-12-11', text: '   ' })).status, 400);
    assert.strictEqual((await old(ed, { id: 'gone', date: '2026-12-11', text: 'x' })).status, 404);
    const t = scopeOf((await old(ed, { date: '2026-12-11', text: 'From the old tab' })).body.board).find((x) => x.text === 'From the old tab');
    assert.strictEqual(t.date, '2026-12-11');
    const r = await old(admin, { id: t.id, date: '2026-12-12', text: 'Changed' });
    assert.deepStrictEqual(scopeOf(r.body.board).filter((x) => x.id === t.id).map((x) => [x.date, x.text]), [['2026-12-12', 'Changed']]);
    assert.strictEqual((await post('project-board', hand, { mode: 'deleteScope', code: C, id: t.id })).status, 403);
    assert.strictEqual((await post('project-board', ed, { mode: 'deleteScope', code: C, id: t.id })).status, 200);
    assert.ok(!(await get(C)).board.tasks.some((x) => x.id === t.id));
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
