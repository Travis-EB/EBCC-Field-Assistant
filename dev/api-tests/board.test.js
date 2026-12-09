// End-to-end checks of the Active Jobs schedule kinds and the job "move" switch,
// against in-memory storage.
// Run: node dev/api-tests/board.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const A = '26-900-01', B = '26-900-02', C = '26-900-03';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const task = (id, phase, done) => ({ id, text: id, phase, assignee: null, due: '', done: !!done, doneBy: null, doneAt: '', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' });

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: A, name: 'JOB A' }, { code: B, name: 'JOB B', active: true }, { code: C, name: 'JOB C' }] });
  // Job B: a board from before moves existed — first and second move items, no move on it.
  await h.records.items.upsert({ id: 'board:' + B, ownerId: '__shared__', type: 'project_board', code: B, tasks: [task('b1', '1st move'), task('b2', '1st move', true), task('b3', '2nd move'), task('b4', 'General')], notes: '', minutes: [], contacts: [], summary: { open: 3, done: 1, updatedAt: '' }, updatedAt: '' });
  // Job C: never active, but somebody already put second-move items on its board.
  await h.records.items.upsert({ id: 'board:' + C, ownerId: '__shared__', type: 'project_board', code: C, tasks: [task('c1', '2nd move')], notes: '', minutes: [], contacts: [], summary: { open: 1, done: 0, updatedAt: '' }, updatedAt: '' });

  console.log('schedule kinds');
  await ok('machines, people, materials and scope items are all kept, each with only its own fields', async () => {
    const r = await post('projects', hand, { mode: 'setSchedule', code: A, schedule: [
      { id: 'm1', kind: 'machine', name: 'Scraper: CAT657', qty: 3, amount: 'ignored', start: '2026-12-10', end: '2026-12-20', note: '' },
      { id: 'p1', kind: 'person', name: 'Sam Operator', qty: 5, linkId: 'm1', start: '2026-12-10', end: '', note: '' },
      { id: 'p2', kind: 'person', name: 'Lee Grade', linkId: 's1', start: '2026-12-10', end: '', note: '' },
      { id: 't1', kind: 'material', name: 'Lime', qty: 9, amount: '  400   tons ', linkId: 'm1', start: '2026-12-14', end: '2026-12-16', note: 'north lot' },
      { id: 's1', kind: 'scope', name: 'Mass grading', amount: '45,000 CY', start: '2026-12-10', end: '2027-01-15', note: '' },
      { id: 's2', kind: 'scope', name: 'Fine grade', start: '2027-01-16', end: '', note: '' },
      { id: 'x1', kind: 'whatever', name: 'Water Truck', qty: 2, start: '2026-12-10', end: '', note: '' },
      { id: 'bad', kind: 'material', name: 'No date' },
    ] });
    assert.strictEqual(r.status, 200);
    const by = {}; r.body.schedule.forEach((e) => { by[e.id] = e; });
    assert.deepStrictEqual(Object.keys(by).sort(), ['m1', 'p1', 'p2', 's1', 's2', 't1', 'x1']);
    assert.strictEqual(by.m1.kind, 'machine'); assert.strictEqual(by.m1.qty, 3); assert.ok(!('amount' in by.m1));
    assert.strictEqual(by.p1.qty, 1); assert.strictEqual(by.p1.linkId, 'm1');
    assert.ok(!by.p2.linkId, 'a person cannot be linked to a scope item');
    assert.strictEqual(by.t1.kind, 'material'); assert.strictEqual(by.t1.amount, '400 tons'); assert.strictEqual(by.t1.qty, 1); assert.ok(!by.t1.linkId);
    assert.strictEqual(by.s1.kind, 'scope'); assert.strictEqual(by.s1.amount, '45,000 CY');
    assert.ok(!('amount' in by.s2));
    assert.strictEqual(by.x1.kind, 'machine'); assert.strictEqual(by.x1.qty, 2);
    const list = await h.call('projects', hand, {});
    const p = list.body.projects.find((x) => x.code === A);
    assert.strictEqual(p.schedule.length, 7);
    assert.strictEqual(p.schedule.find((e) => e.id === 't1').amount, '400 tons');
  });
  await ok('a nameless material is refused', async () => {
    const r = await post('projects', hand, { mode: 'setSchedule', code: A, schedule: [{ id: 't9', kind: 'material', name: ' ', start: '2026-12-10' }] });
    assert.strictEqual(r.status, 400);
  });

  console.log('moves');
  await ok('a job going active for the first time starts in its 1st move with the start-up checklist', async () => {
    const r = await post('projects', admin, { mode: 'setActive', code: A, active: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.checklistAdded, 21);
    assert.deepStrictEqual({ open: r.body.board.open, done: r.body.board.done, move: r.body.board.move, parked: r.body.board.parked }, { open: 21, done: 0, move: 1, parked: 0 });
    assert.strictEqual((await board(A)).move, 1);
  });
  await ok('only an admin can change the move, and only to 1, 2 or 3', async () => {
    assert.strictEqual((await post('project-board', hand, { mode: 'setMove', code: A, move: 2 })).status, 403);
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: A, move: 4 })).status, 400);
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: A })).status, 400);
    assert.strictEqual((await board(A)).move, 1);
  });
  await ok('the 2nd move puts its checklist on the job and parks the first move sections', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: A, move: 2 });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.added, 5);
    const b = r.body.board;
    assert.strictEqual(b.move, 2);
    assert.strictEqual(b.tasks.length, 26, 'nothing is removed');
    assert.deepStrictEqual(b.summary.open, 5); assert.strictEqual(b.summary.done, 0);
    assert.strictEqual(b.summary.parked, 21); assert.strictEqual(b.summary.move, 2);
    const list = await h.call('projects', hand, {});
    assert.deepStrictEqual(list.body.projects.find((x) => x.code === A).board.move, 2);
  });
  await ok('anyone can still tick a parked item; it leaves the parked count, not the open count', async () => {
    const b0 = await board(A);
    const parkedItem = b0.tasks.find((t) => t.phase === 'Set up the job');
    const r = await post('project-board', hand, { mode: 'toggleTask', code: A, id: parkedItem.id, done: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.board.summary.open, 5);
    assert.strictEqual(r.body.board.summary.parked, 20);
  });
  await ok('a General item counts in every move', async () => {
    const r = await post('project-board', admin, { mode: 'upsertTask', code: A, task: { text: 'Call the super', phase: 'General' } });
    assert.strictEqual(r.body.board.summary.open, 6);
    assert.strictEqual(r.body.board.summary.parked, 20);
  });
  await ok('going back and forth never re-adds a checklist item somebody deleted', async () => {
    const b0 = await board(A);
    const gone = b0.tasks.find((t) => t.phase === '2nd move');
    await post('project-board', admin, { mode: 'deleteTask', code: A, id: gone.id });
    const r1 = await post('project-board', admin, { mode: 'setMove', code: A, move: 1 });
    assert.strictEqual(r1.body.added, 0);
    assert.deepStrictEqual({ open: r1.body.board.summary.open, parked: r1.body.board.summary.parked, move: r1.body.board.summary.move }, { open: 21, parked: 4, move: 1 });
    const r2 = await post('project-board', admin, { mode: 'setMove', code: A, move: 2 });
    assert.strictEqual(r2.body.added, 0);
    assert.strictEqual(r2.body.board.tasks.filter((t) => t.phase === '2nd move').length, 4);
    assert.ok(!r2.body.board.tasks.some((t) => t.text === gone.text));
  });
  await ok('the 3rd move adds its own list once', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: A, move: 3 });
    assert.strictEqual(r.body.added, 5);
    assert.deepStrictEqual({ open: r.body.board.summary.open, parked: r.body.board.summary.parked }, { open: 6, parked: 24 });
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: A, move: 3 })).body.added, 0);
  });
  await ok('taking a job off Active Jobs and putting it back leaves its move alone', async () => {
    await post('projects', admin, { mode: 'setActive', code: A, active: false });
    const r = await post('projects', admin, { mode: 'setActive', code: A, active: true });
    assert.strictEqual(r.body.checklistAdded, 0);
    assert.strictEqual((await board(A)).move, 3);
  });

  console.log('boards from before moves existed');
  await ok('with no move set, every section counts and nothing is parked', async () => {
    const r = await post('project-board', hand, { mode: 'toggleTask', code: B, id: 'b4', done: true });
    assert.strictEqual(r.status, 200);
    assert.ok(!('move' in r.body.board));
    assert.deepStrictEqual(r.body.board.summary, { open: 2, done: 2, updatedAt: r.body.board.summary.updatedAt });
  });
  await ok('choosing the 2nd move there keeps the items already on it and adds only the missing ones', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: B, move: 2 });
    assert.strictEqual(r.body.added, 5);
    const s = r.body.board.summary;
    assert.deepStrictEqual({ open: s.open, done: s.done, parked: s.parked, move: s.move }, { open: 6, done: 1, parked: 1, move: 2 });
  });
  await ok('a job whose board already has later-move items is not put in the 1st move by going active', async () => {
    const r = await post('projects', admin, { mode: 'setActive', code: C, active: true });
    assert.strictEqual(r.body.checklistAdded, 21);
    const b = await board(C);
    assert.ok(!b.move);
    assert.strictEqual(b.summary.open, 22);
    assert.ok(!('parked' in b.summary));
  });

  console.log(process.exitCode ? '\nFAILED' : '\nall ' + passed + ' passed');
})();
