// End-to-end checks of the Schedule (retention billed, move dates, who may edit,
// specific units), against in-memory storage.
// Run: node dev/api-tests/schedule.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const A = '26-910-01', B = '26-910-02', C = '26-910-03', D = '26-910-04';
const tpl = require(path.join(apiDir, 'shared/boardTemplates.js'));
const sched = require(path.join(apiDir, 'shared/schedule.js'));
const N2 = tpl.BOARD_TEMPLATES['2nd move'].length, N3 = tpl.BOARD_TEMPLATES['3rd move'].length;
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const mv = (a, b) => ({ start: a || '', finish: b || '' });
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const proj = async (code, user) => (await h.call('projects', user || hand, {})).body.projects.find((x) => x.code === code);

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    { code: A, name: 'JOB A', state: 'TX', active: true },
    { code: B, name: 'JOB B', state: 'CA', active: true },
    // from before move dates: one start / finish, and put in its 2nd move by hand
    { code: C, name: 'JOB C', state: 'TX', active: true, start: '2026-11-02', finish: '2027-01-15' },
    { code: D, name: 'JOB D', state: 'TX', active: true, start: '2026-06-01', finish: '2026-07-01' },
  ] });
  await h.records.items.upsert({ id: 'board:' + C, ownerId: '__shared__', type: 'project_board', code: C, move: 2, moveChecklistAt: { '2nd move': '2026-12-01T00:00:00Z' }, secondMoveListV: 2,
    tasks: [], notes: '', minutes: [], contacts: [], summary: { open: 0, done: 0, updatedAt: '', move: 2, parked: 0 }, updatedAt: '' });

  console.log('retention billed');
  await ok('only an admin can mark retention billed', async () => {
    const r = await post('projects', hand, { mode: 'setRetention', code: A, billed: true });
    assert.strictEqual(r.status, 403);
    assert.ok(!(await proj(A)).retentionBilled);
  });
  await ok('marking it records who and when, and leaves the job otherwise as it was', async () => {
    const r = await post('projects', admin, { mode: 'setRetention', code: A, billed: true });
    assert.strictEqual(r.status, 200);
    const p = await proj(A);
    assert.strictEqual(p.retentionBilled.by, admin.email);
    assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(p.retentionBilled.at));
    assert.strictEqual(p.active, true, 'still flagged for the schedule, so clearing the mark puts it back');
  });
  await ok('clearing it puts the job back', async () => {
    const r = await post('projects', admin, { mode: 'setRetention', code: A, billed: false });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.retentionBilled, null);
    const p = await proj(A);
    assert.ok(!p.retentionBilled); assert.strictEqual(p.active, true);
  });
  await ok('an unknown job is a 404', async () => {
    assert.strictEqual((await post('projects', admin, { mode: 'setRetention', code: 'nope', billed: true })).status, 404);
  });

  console.log('move dates');
  await ok('the move a job is in follows its saved move dates', () => {
    const p = (moves) => ({ code: 'x', moves });
    const T = '2026-12-11';
    assert.strictEqual(sched.moveByDates({ code: 'x', start: '2026-01-01', finish: '2026-02-01' }, T), 0, 'one start / finish from before move dates never moves a job');
    assert.strictEqual(sched.moveByDates(p([mv(), mv(), mv()]), T), 0);
    assert.strictEqual(sched.moveByDates(p([mv('2026-12-01', '2026-12-20'), mv(), mv()]), T), 1);
    assert.strictEqual(sched.moveByDates(p([mv('2026-12-01', '2026-12-11'), mv(), mv()]), T), 1, 'the finish day itself is still that move');
    assert.strictEqual(sched.moveByDates(p([mv('2026-11-01', '2026-12-10'), mv(), mv()]), T), 2, 'the day after the finish the job rolls on');
    assert.strictEqual(sched.moveByDates(p([mv('2026-10-01', '2026-10-20'), mv('2026-11-01', '2026-11-20'), mv('2027-02-01', '2027-02-10')]), T), 3);
    assert.strictEqual(sched.moveByDates(p([mv('2026-10-01', '2026-10-20'), mv('2026-11-01', '2026-11-20'), mv('2026-11-25', '2026-12-01')]), T), 3, 'never past the third');
    assert.strictEqual(sched.moveByDates(p([mv(), mv('2027-01-05', '2027-01-20'), mv()]), T), 2, 'the first move with a date when none has finished');
    assert.strictEqual(sched.moveByDates(p([mv('2027-01-05'), mv(), mv()]), T), 1);
  });
  await ok('a job from before move dates shows its one start / finish under the move it was put in by hand', async () => {
    const c = await proj(C), d = await proj(D);
    assert.deepStrictEqual(c.moves, [mv(), mv('2026-11-02', '2027-01-15'), mv()]);
    assert.deepStrictEqual(d.moves, [mv('2026-06-01', '2026-07-01'), mv(), mv()], 'the first move when none was picked');
    assert.strictEqual(c.movesSet, false); assert.strictEqual(d.movesSet, false);
    assert.strictEqual((await board(C)).move, 2, 'and the board stays where it was put');
    assert.strictEqual((await board(D)).move, undefined);
  });
  await ok('bad move dates are refused', async () => {
    assert.strictEqual((await post('projects', hand, { mode: 'setMoves', code: A })).status, 400);
    assert.strictEqual((await post('projects', hand, { mode: 'setMoves', code: A, moves: [mv('12/01/2026', '')] })).status, 400);
    const r = await post('projects', hand, { mode: 'setMoves', code: A, moves: [mv(), mv('2027-02-10', '2027-02-01'), mv()] });
    assert.strictEqual(r.status, 400); assert.ok(/2nd move/.test(r.body.error));
    assert.strictEqual((await post('projects', hand, { mode: 'setMoves', code: 'nope', moves: [mv(), mv(), mv()] })).status, 404);
    assert.strictEqual((await proj(A)).movesSet, false);
  });
  await ok('saved move dates come back on the job, with one start / finish kept for older copies of the app', async () => {
    const moves = [mv('2020-01-06', '2020-02-14'), mv('2099-03-01', '2099-03-20'), mv('2099-06-01', '')];
    const r = await post('projects', hand, { mode: 'setMoves', code: A, moves });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.move, 2, 'the first move finished long ago');
    const p = await proj(A);
    assert.deepStrictEqual(p.moves, moves); assert.strictEqual(p.movesSet, true);
    assert.strictEqual(p.start, '2020-01-06'); assert.strictEqual(p.finish, '', 'open-ended while a move has no finish');
    assert.strictEqual(p.movesSetBy, hand.email);
  });
  await ok('the board follows: entering the 2nd move puts its checklist on, once', async () => {
    const b = await board(A);
    assert.strictEqual(b.move, 2);
    assert.strictEqual(b.tasks.filter((t) => t.phase === '2nd move').length, N2);
    assert.strictEqual(b.tasks[0].createdBy.name, 'Move dates');
    assert.strictEqual(b.summary.move, 2); assert.strictEqual(b.summary.open, N2);
    // somebody deletes an item; reading the board again must not put it back
    const gone = b.tasks[0];
    assert.strictEqual((await post('project-board', admin, { mode: 'deleteTask', code: A, id: gone.id })).status, 200);
    assert.strictEqual((await board(A)).tasks.length, N2 - 1);
    assert.strictEqual((await proj(A)).board.move, 2);
  });
  await ok('with move dates the move cannot be switched by hand', async () => {
    const r = await post('project-board', admin, { mode: 'setMove', code: A, move: 1 });
    assert.strictEqual(r.status, 409);
    assert.strictEqual((await board(A)).move, 2);
    assert.strictEqual((await post('project-board', admin, { mode: 'setMove', code: D, move: 1 })).status, 200, 'a job without them still can');
  });
  await ok('pushing the dates moves the job on again, and back, without re-adding a checklist', async () => {
    let r = await post('projects', hand, { mode: 'setMoves', code: A, moves: [mv('2020-01-06', '2020-02-14'), mv('2020-03-01', '2020-03-20'), mv('2099-06-01', '2099-06-20')] });
    assert.strictEqual(r.body.move, 3); assert.strictEqual(r.body.board.move, 3);
    let b = await board(A);
    assert.strictEqual(b.tasks.filter((t) => t.phase === '3rd move').length, N3);
    assert.strictEqual(b.summary.open, N3, 'only the 3rd move items count now');
    r = await post('projects', hand, { mode: 'setMoves', code: A, moves: [mv('2020-01-06', '2020-02-14'), mv('2099-03-01', '2099-03-20'), mv('2099-06-01', '2099-06-20')] });
    assert.strictEqual(r.body.move, 2);
    b = await board(A);
    assert.strictEqual(b.move, 2);
    assert.strictEqual(b.tasks.filter((t) => t.phase === '2nd move').length, N2 - 1, 'the deleted item stays deleted');
    assert.strictEqual(b.tasks.filter((t) => t.phase === '3rd move').length, N3);
  });
  await ok('the project list brings a board along when a finish date has passed overnight', async () => {
    // dates saved straight onto the job (as if the finish passed since anyone opened it)
    const doc = (await h.records.item('projects', '__shared__').read()).resource;
    doc.data.find((x) => x.code === B).moves = [mv('2020-01-06', '2020-02-14'), mv(), mv()];
    await h.records.item('projects', '__shared__').replace(doc);
    const p = await proj(B);
    assert.strictEqual(p.board.move, 2);
    const raw = (await h.records.item('board:' + B.toLowerCase(), '__shared__').read()).resource;
    assert.strictEqual(raw.tasks.length, N2);
  });
  await ok('an older copy of the app can still set one start / finish — until the job has move dates', async () => {
    let r = await post('projects', hand, { mode: 'setDates', code: D, start: '2026-06-02', finish: '2026-07-02' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual((await proj(D)).moves[0], mv('2026-06-02', '2026-07-02'));
    r = await post('projects', hand, { mode: 'setDates', code: A, start: '2026-06-02', finish: '2026-07-02' });
    assert.strictEqual(r.status, 409);
    assert.strictEqual((await proj(A)).start, '2020-01-06');
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
