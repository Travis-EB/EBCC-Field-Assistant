// End-to-end checks of the Active Jobs schedule kinds and the job "move" switch,
// against in-memory storage.
// Run: node dev/api-tests/board.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
// not an admin, but a schedule editor (its own permission) — see schedule.test.js for who may edit
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user', sched: ['TX', 'CA'] };
const A = '26-900-01', B = '26-900-02', C = '26-900-03', D = '26-900-04', E = '26-900-05', F = '26-900-06';
const tpl = require(path.join(apiDir, 'shared/boardTemplates.js'));
const N2 = tpl.BOARD_TEMPLATES['2nd move'].length;   // the current 2nd move checklist
const OLD2 = tpl.SECOND_MOVE_OLD;                    // the one it replaced
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const task = (id, phase, done) => ({ id, text: id, phase, assignee: null, due: '', done: !!done, doneBy: null, doneAt: '', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' });

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: A, name: 'JOB A' }, { code: B, name: 'JOB B', active: true }, { code: C, name: 'JOB C' }, { code: D, name: 'JOB D', active: true }, { code: E, name: 'JOB E', active: true }, { code: F, name: 'JOB F', active: true }] });
  // Job D: put in its 2nd move while the old 2nd move list was current. One old item
  // ticked, one assigned, one dated, two untouched; plus an item somebody typed in.
  const oldTask = (i, extra) => Object.assign(task('d' + i, '2nd move'), { text: OLD2[i] }, extra);
  await h.records.items.upsert({ id: 'board:' + D, ownerId: '__shared__', type: 'project_board', code: D, move: 2, moveChecklistAt: { '2nd move': '2026-12-09T20:00:00Z' },
    tasks: [task('d-start', 'Set up the job'), oldTask(0, { done: true, doneBy: { email: hand.email, name: hand.name }, doneAt: '2026-12-09T21:00:00Z' }), oldTask(1), oldTask(2, { assignee: { email: hand.email, name: hand.name } }), oldTask(3, { due: '2026-12-20' }), oldTask(4), task('d-own', '2nd move')],
    notes: '', minutes: [], contacts: [], summary: { open: 5, done: 1, updatedAt: '', move: 2, parked: 1 }, updatedAt: '' });
  // Job F: the old list added by hand, no move ever set, nothing acted on.
  await h.records.items.upsert({ id: 'board:' + F, ownerId: '__shared__', type: 'project_board', code: F, tasks: OLD2.map((text, i) => Object.assign(task('f' + i, '2nd move'), { text })), notes: '', minutes: [], contacts: [], summary: { open: 5, done: 0, updatedAt: '' }, updatedAt: '' });
  // Job B: a board from before moves existed — first and second move items, no move on it.
  await h.records.items.upsert({ id: 'board:' + B, ownerId: '__shared__', type: 'project_board', code: B, tasks: [task('b1', '1st move'), task('b2', '1st move', true), task('b3', '2nd move'), task('b4', 'General')], notes: '', minutes: [], contacts: [], summary: { open: 3, done: 1, updatedAt: '' }, updatedAt: '' });
  // Job C: never active, but somebody already put second-move items on its board.
  await h.records.items.upsert({ id: 'board:' + C, ownerId: '__shared__', type: 'project_board', code: C, tasks: [task('c1', '2nd move')], notes: '', minutes: [], contacts: [], summary: { open: 1, done: 0, updatedAt: '' }, updatedAt: '' });

  console.log('schedule kinds');
  await ok('machines, people and materials are kept, each with only its own fields; scope items go to the job\'s action items instead', async () => {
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
    assert.deepStrictEqual(Object.keys(by).sort(), ['m1', 'p1', 'p2', 't1', 'x1']);
    assert.strictEqual(by.m1.kind, 'machine'); assert.strictEqual(by.m1.qty, 3); assert.ok(!('amount' in by.m1));
    assert.strictEqual(by.p1.qty, 1); assert.strictEqual(by.p1.linkId, 'm1');
    assert.ok(!by.p2.linkId, 'a person cannot be linked to a scope item');
    assert.strictEqual(by.t1.kind, 'material'); assert.strictEqual(by.t1.amount, '400 tons'); assert.strictEqual(by.t1.qty, 1); assert.ok(!by.t1.linkId);
    assert.strictEqual(by.x1.kind, 'machine'); assert.strictEqual(by.x1.qty, 2);
    const list = await h.call('projects', hand, {});
    const p = list.body.projects.find((x) => x.code === A);
    assert.strictEqual(p.schedule.length, 5);
    const scope = (await board(A)).tasks.filter((t) => t.phase === 'Scope');
    assert.deepStrictEqual(scope.map((n) => n.date + ' ' + n.text), ['2026-12-10 Mass grading — 45,000 CY (was on the schedule 2026-12-10 to 2027-01-15)', '2027-01-16 Fine grade (was on the schedule 2027-01-16 onward)']);
    assert.strictEqual(p.schedule.find((e) => e.id === 't1').amount, '400 tons');
    for (const t of scope) assert.strictEqual((await post('project-board', admin, { mode: 'deleteTask', code: A, id: t.id })).status, 200);   // the counts below are the checklists'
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
    assert.strictEqual(N2, 11);
    assert.strictEqual(r.body.added, N2);
    const b = r.body.board;
    assert.strictEqual(b.move, 2);
    assert.strictEqual(b.tasks.length, 21 + N2, 'nothing is removed');
    assert.deepStrictEqual(b.tasks.filter((t) => t.phase === '2nd move').map((t) => t.text), tpl.BOARD_TEMPLATES['2nd move'], 'in the order of the checklist');
    assert.deepStrictEqual(b.summary.open, N2); assert.strictEqual(b.summary.done, 0);
    assert.strictEqual(b.summary.parked, 21); assert.strictEqual(b.summary.move, 2);
    const list = await h.call('projects', hand, {});
    assert.deepStrictEqual(list.body.projects.find((x) => x.code === A).board.move, 2);
  });
  await ok('anyone can still tick a parked item; it leaves the parked count, not the open count', async () => {
    const b0 = await board(A);
    const parkedItem = b0.tasks.find((t) => t.phase === 'Set up the job');
    const r = await post('project-board', hand, { mode: 'toggleTask', code: A, id: parkedItem.id, done: true });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.board.summary.open, N2);
    assert.strictEqual(r.body.board.summary.parked, 20);
  });
  await ok('a General item counts in every move', async () => {
    const r = await post('project-board', admin, { mode: 'upsertTask', code: A, task: { text: 'Call the super', phase: 'General' } });
    assert.strictEqual(r.body.board.summary.open, N2 + 1);
    assert.strictEqual(r.body.board.summary.parked, 20);
  });
  await ok('an action item can be as long as the longest checklist item', async () => {
    const long = tpl.BOARD_TEMPLATES['2nd move'].reduce((a, b) => (b.length > a.length ? b : a));
    assert.ok(long.length > 200 && long.length <= 300);
    const b0 = await board(A);
    const t = b0.tasks.find((x) => x.text === long);
    const r = await post('project-board', admin, { mode: 'upsertTask', code: A, task: { id: t.id, text: long, phase: '2nd move', due: '2026-12-30' } });
    assert.strictEqual(r.body.board.tasks.find((x) => x.id === t.id).text, long);
    await post('project-board', admin, { mode: 'upsertTask', code: A, task: { id: t.id, text: long, phase: '2nd move', due: '' } });
  });
  await ok('going back and forth never re-adds a checklist item somebody deleted', async () => {
    const b0 = await board(A);
    const gone = b0.tasks.find((t) => t.phase === '2nd move');
    await post('project-board', admin, { mode: 'deleteTask', code: A, id: gone.id });
    const r1 = await post('project-board', admin, { mode: 'setMove', code: A, move: 1 });
    assert.strictEqual(r1.body.added, 0);
    assert.deepStrictEqual({ open: r1.body.board.summary.open, parked: r1.body.board.summary.parked, move: r1.body.board.summary.move }, { open: 21, parked: N2 - 1, move: 1 });
    const r2 = await post('project-board', admin, { mode: 'setMove', code: A, move: 2 });
    assert.strictEqual(r2.body.added, 0);
    assert.strictEqual(r2.body.board.tasks.filter((t) => t.phase === '2nd move').length, N2 - 1);
    assert.ok(!r2.body.board.tasks.some((t) => t.text === gone.text));
  });
  await ok('the 3rd move adds its own list once', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: A, move: 3 });
    assert.strictEqual(r.body.added, 5);
    assert.deepStrictEqual({ open: r.body.board.summary.open, parked: r.body.board.summary.parked }, { open: 6, parked: 20 + N2 - 1 });
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: A, move: 3 })).body.added, 0);
  });
  await ok('on its 3rd move a job shows the 3rd move checklist in its own section; the 1st and 2nd move sections fold away, not lost', async () => {
    const b = await board(A);
    assert.strictEqual(b.move, 3);
    const third = b.tasks.filter((t) => t.phase === '3rd move');
    assert.deepStrictEqual(third.map((t) => t.text), tpl.BOARD_TEMPLATES['3rd move'], 'the 3rd move list as it stands — a new list replaces it in the checklist editor');
    assert.ok(third.every((t) => !t.done));
    assert.ok(b.tasks.some((t) => t.phase === '2nd move') && b.tasks.some((t) => t.phase === 'Set up the job'), 'the earlier moves are still on the board');
    assert.strictEqual(b.summary.move, 3);
    assert.strictEqual(b.summary.open, third.length + b.tasks.filter((t) => t.phase === 'General' && !t.done).length, 'only the 3rd move and General count as open');
    assert.ok(b.summary.parked > 0);
  });
  await ok('taking a job off Active Jobs and putting it back leaves its move alone', async () => {
    await post('projects', admin, { mode: 'setActive', code: A, active: false });
    const r = await post('projects', admin, { mode: 'setActive', code: A, active: true });
    assert.strictEqual(r.body.checklistAdded, 0);
    assert.strictEqual((await board(A)).move, 3);
  });

  console.log('boards from before moves existed');
  await ok('a job with only an older start date is in its 1st move, and the 2nd move list folds away; a picked move stays', async () => {
    const P = '26-9' + '77-01', at = async () => (await h.records.item('projects', '__shared__').read()).resource;
    const doc = await at(); doc.data.push({ code: P, name: 'JOB P', state: 'TX', active: true, start: '2026-12-21', finish: '2026-12-23' });
    await h.records.item('projects', '__shared__').replace(doc);
    await h.records.items.upsert({ id: 'board:' + P, ownerId: '__shared__', type: 'project_board', code: P, secondMoveListV: 2, tasks: [task('p1', '1st move'), task('p2', '2nd move'), task('p3', '2nd move')], notes: '', minutes: [], contacts: [], summary: { open: 3, done: 0, updatedAt: '' }, updatedAt: '' });
    let b = await board(P);
    assert.deepStrictEqual([b.move, b.summary.open, b.summary.parked, b.tasks.length], [1, 1, 2, 3]);
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: P, move: 3 })).status, 200);
    b = await board(P); assert.strictEqual(b.move, 3);
  });
  await ok('with no move set, every section counts and nothing is parked', async () => {
    const r = await post('project-board', hand, { mode: 'toggleTask', code: B, id: 'b4', done: true });
    assert.strictEqual(r.status, 200);
    assert.ok(!('move' in r.body.board));
    assert.deepStrictEqual(r.body.board.summary, { open: 2, done: 2, updatedAt: r.body.board.summary.updatedAt });
  });
  await ok('choosing the 2nd move there keeps the items already on it and adds only the missing ones', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: B, move: 2 });
    assert.strictEqual(r.body.added, N2);
    const s = r.body.board.summary;
    assert.deepStrictEqual({ open: s.open, done: s.done, parked: s.parked, move: s.move }, { open: N2 + 1, done: 1, parked: 1, move: 2 });
  });
  await ok('a job whose board already has later-move items is not put in the 1st move by going active', async () => {
    const r = await post('projects', admin, { mode: 'setActive', code: C, active: true });
    assert.strictEqual(r.body.checklistAdded, 21);
    const b = await board(C);
    assert.ok(!b.move);
    assert.strictEqual(b.summary.open, 22);
    assert.ok(!('parked' in b.summary));
  });

  console.log('the 2nd move list that was replaced');
  await ok('opening a job that carries the old list swaps the untouched old items for the new list, and keeps what people acted on', async () => {
    const r = await h.call('project-board', hand, { query: { code: D } });   // anyone opening the job is enough
    assert.strictEqual(r.status, 200);
    const b = r.body.board, second = b.tasks.filter((t) => t.phase === '2nd move');
    assert.deepStrictEqual(second.filter((t) => OLD2.includes(t.text)).map((t) => t.id).sort(), ['d0', 'd2', 'd3'], 'ticked, assigned and dated stay');
    assert.ok(second.some((t) => t.id === 'd-own'), 'an item somebody typed in stays');
    assert.ok(b.tasks.some((t) => t.id === 'd-start'), 'other sections are not touched');
    assert.deepStrictEqual(second.filter((t) => tpl.BOARD_TEMPLATES['2nd move'].includes(t.text)).map((t) => t.text), tpl.BOARD_TEMPLATES['2nd move']);
    assert.strictEqual(second.length, 3 + 1 + N2);
    assert.strictEqual(b.tasks.find((t) => t.id === 'd0').doneBy.name, hand.name, 'who ticked it is kept');
    assert.deepStrictEqual({ open: b.summary.open, done: b.summary.done, parked: b.summary.parked, move: b.summary.move }, { open: 3 + N2, done: 1, parked: 1, move: 2 });
    const again = (await h.call('project-board', hand, { query: { code: D } })).body.board;
    assert.deepStrictEqual(again.tasks.map((t) => t.id), b.tasks.map((t) => t.id), 'saved once, the same items for everyone');
    const list = await h.call('projects', hand, {});
    assert.strictEqual(list.body.projects.find((x) => x.code === D).board.open, 3 + N2);
  });
  await ok('it happens once: deleting a new item, or switching moves, never brings anything back', async () => {
    const b0 = await board(D);
    const gone = b0.tasks.find((t) => t.text === tpl.BOARD_TEMPLATES['2nd move'][9]);
    await post('project-board', admin, { mode: 'deleteTask', code: D, id: gone.id });
    await post('project-board', admin, { mode: 'setMove', code: D, move: 1 });
    const r = await post('project-board', admin, { mode: 'setMove', code: D, move: 2 });
    assert.strictEqual(r.body.added, 0);
    assert.strictEqual(r.body.board.tasks.filter((t) => t.phase === '2nd move').length, 3 + 1 + N2 - 1);
  });
  await ok('an old item ticked from a screen that had not refreshed yet is kept, not lost', async () => {
    const r = await post('project-board', hand, { mode: 'toggleTask', code: F, id: 'f1', done: true });
    assert.strictEqual(r.status, 200);
    const second = r.body.board.tasks.filter((t) => t.phase === '2nd move');
    assert.deepStrictEqual(second.filter((t) => OLD2.includes(t.text)).map((t) => t.id), ['f1']);
    assert.strictEqual(second.find((t) => t.id === 'f1').done, true);
    assert.strictEqual(second.length, 1 + N2);
    assert.ok(!r.body.board.move, 'the job still has no move');
  });
  await ok('switching a job with the old list to its 2nd move reports the new items it gained', async () => {
    await h.records.items.upsert({ id: 'board:' + E, ownerId: '__shared__', type: 'project_board', code: E, tasks: OLD2.map((text, i) => Object.assign(task('e' + i, '2nd move'), { text })), notes: '', minutes: [], contacts: [], summary: { open: 5, done: 0, updatedAt: '' }, updatedAt: '' });
    const r = await post('project-board', admin, { mode: 'setMove', code: E, move: 2 });
    assert.strictEqual(r.body.added, N2);
    assert.deepStrictEqual(r.body.board.tasks.map((t) => t.text), tpl.BOARD_TEMPLATES['2nd move']);
  });
  await ok('a job that never had the old list is left alone until it enters its 2nd move', async () => {
    const before = h.records._all().find((d) => d.id === 'board:' + C);
    await h.call('project-board', hand, { query: { code: C } });
    const after = h.records._all().find((d) => d.id === 'board:' + C);
    assert.strictEqual(after._etag, before._etag, 'reading it writes nothing');
  });

  console.log(process.exitCode ? '\nFAILED' : '\nall ' + passed + ' passed');
})();
