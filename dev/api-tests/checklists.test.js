// End-to-end checks of the per-state checklists (Texas / California) and of the
// boards they are put on, against in-memory storage.
// Run: node dev/api-tests/checklists.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const tx = { id: 'u-tx', email: 'tx@example.com', name: 'Tex Editor', role: 'user', sched: ['TX'] };
const ca = { id: 'u-ca', email: 'ca@example.com', name: 'Cal Editor', role: 'user', sched: ['CA'] };
const T1 = '26-950-01', C1 = '26-950-02', N1 = '26-950-03', T2 = '26-950-04', C2 = '26-950-05';
const tpl = require(path.join(apiDir, 'shared/boardTemplates.js'));
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const lists = async (user) => (await h.call('checklists', user || hand, {})).body;
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const texts = (b, phase) => b.tasks.filter((t) => t.phase === phase).map((t) => t.text);
const mv = (a, b) => ({ start: a || '', finish: b || '' });

(async () => {
  for (const u of [admin, hand, tx, ca]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    { code: T1, name: 'TEXAS ONE', state: 'TX' }, { code: C1, name: 'CALIFORNIA ONE', state: 'CA' }, { code: N1, name: 'NO STATE' },
    { code: T2, name: 'TEXAS TWO', state: 'TX', active: true }, { code: C2, name: 'CALIFORNIA TWO', state: 'CA', active: true },
  ] });

  console.log('two sets of checklists');
  await ok('Texas is the current lists; California starts as a copy of them', async () => {
    const r = await lists();
    assert.deepStrictEqual(r.names, ['Set up the job', 'Study the details', 'Stay on schedule', '1st move', '2nd move', '3rd move']);
    assert.deepStrictEqual(r.lists.TX['2nd move'], tpl.BOARD_TEMPLATES['2nd move']);
    assert.deepStrictEqual(r.lists.TX['Set up the job'], tpl.START_CHECKLIST['Set up the job']);
    assert.deepStrictEqual(r.lists.CA, r.lists.TX);
    assert.deepStrictEqual(r.lists.TX['3rd move'], tpl.BOARD_TEMPLATES['3rd move'], 'the 3rd move keeps the list it has');
    const saved = (await h.records.item('checklists', '__shared__').read()).resource;
    assert.deepStrictEqual(saved.CA['1st move'], tpl.BOARD_TEMPLATES['1st move'], 'California holds its own copy from the first read');
  });
  await ok('who can change them: admins both, a schedule editor their own state, nobody else', async () => {
    assert.deepStrictEqual((await lists(admin)).canEdit, ['TX', 'CA']);
    assert.deepStrictEqual((await lists(ca)).canEdit, ['CA']);
    assert.deepStrictEqual((await lists(hand)).canEdit, []);
    assert.strictEqual((await post('checklists', hand, { state: 'CA', list: '3rd move', items: ['x'] })).status, 403);
    assert.strictEqual((await post('checklists', tx, { state: 'CA', list: '3rd move', items: ['x'] })).status, 403);
    assert.strictEqual((await post('checklists', ca, { state: 'NV', list: '3rd move', items: ['x'] })).status, 400);
    assert.strictEqual((await post('checklists', ca, { state: 'CA', list: 'Made up', items: ['x'] })).status, 400);
    assert.strictEqual((await post('checklists', ca, { state: 'CA', list: '3rd move' })).status, 400);
  });
  await ok('California changes its 2nd move list; Texas is untouched', async () => {
    const r = await post('checklists', ca, { state: 'CA', list: '2nd move', items: ['  Call USA North 811  ', 'Walk the site with the super', '', 'walk the site with the super', 'Confirm water source'] });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.lists.CA['2nd move'], ['Call USA North 811', 'Walk the site with the super', 'Confirm water source'], 'trimmed, blanks and repeats dropped');
    assert.deepStrictEqual(r.body.lists.TX['2nd move'], tpl.BOARD_TEMPLATES['2nd move']);
    assert.strictEqual(r.body.updated.CA.by, ca.name); assert.strictEqual(r.body.updated.CA.list, '2nd move');
  });
  await ok('Texas can empty and refill its 3rd move list (the slot stays)', async () => {
    let r = await post('checklists', tx, { state: 'TX', list: '3rd move', items: [] });
    assert.deepStrictEqual(r.body.lists.TX['3rd move'], []);
    assert.deepStrictEqual(r.body.lists.CA['3rd move'], tpl.BOARD_TEMPLATES['3rd move']);
    r = await post('checklists', tx, { state: 'TX', list: '3rd move', items: ['New third move item one', 'New third move item two'] });
    assert.deepStrictEqual(r.body.lists.TX['3rd move'], ['New third move item one', 'New third move item two']);
  });

  console.log('what jobs are given');
  await ok('a job is given its own state\'s checklists when it enters a move by its dates', async () => {
    const past = [mv('2020-01-06', '2020-02-14'), mv('2099-03-01', '2099-03-20'), mv()];
    assert.strictEqual((await post('projects', admin, { mode: 'setRetention', code: T2, billed: false })).status, 200);
    assert.strictEqual((await post('projects', tx, { mode: 'setMoves', code: T2, moves: past })).status, 200);
    assert.strictEqual((await post('projects', ca, { mode: 'setMoves', code: C2, moves: past })).status, 200);
    assert.deepStrictEqual(texts(await board(T2), '2nd move'), tpl.BOARD_TEMPLATES['2nd move']);
    assert.deepStrictEqual(texts(await board(C2), '2nd move'), ['Call USA North 811', 'Walk the site with the super', 'Confirm water source']);
  });
  await ok('the same for the switch, the start-up checklist and "Add a checklist"', async () => {
    await post('checklists', ca, { state: 'CA', list: 'Stay on schedule', items: ['California-only start-up item'] });
    let r = await post('projects', admin, { mode: 'setActive', code: C1, active: true });
    assert.strictEqual(r.body.checklistAdded, tpl.START_CHECKLIST['Set up the job'].length + tpl.START_CHECKLIST['Study the details'].length + 1);
    assert.deepStrictEqual(texts(await board(C1), 'Stay on schedule'), ['California-only start-up item']);
    r = await post('projects', admin, { mode: 'setActive', code: T1, active: true });
    assert.strictEqual(r.body.checklistAdded, 21);
    r = await post('project-board', admin, { mode: 'setMove', code: T1, move: 3 });
    assert.strictEqual(r.body.added, 2);
    assert.deepStrictEqual(texts(r.body.board, '3rd move'), ['New third move item one', 'New third move item two']);
    r = await post('project-board', admin, { mode: 'addTemplate', code: C1, phase: '2nd move' });
    assert.strictEqual(r.body.added, 3);
    r = await post('project-board', admin, { mode: 'addTemplate', code: N1, phase: '3rd move' });
    assert.deepStrictEqual(texts(r.body.board, '3rd move'), ['New third move item one', 'New third move item two'], 'a job with no state uses Texas');
  });
  await ok('changing a list later does not rewrite a checklist already on a job', async () => {
    await post('checklists', ca, { state: 'CA', list: '2nd move', items: ['Completely different'] });
    assert.deepStrictEqual(texts(await board(C2), '2nd move'), ['Call USA North 811', 'Walk the site with the super', 'Confirm water source']);
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
