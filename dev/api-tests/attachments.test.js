// End-to-end checks of files attached to action items and scope notes, against
// in-memory storage.
// Run: node dev/api-tests/attachments.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const other = { id: 'u-other', email: 'other@example.com', name: 'Other Hand', role: 'user' };
const ed = { id: 'u-ed', email: 'ed@example.com', name: 'Ed Scheduler', role: 'user', sched: ['TX'] };
const A = '26-940-01', B = '26-940-02';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (user, body) => h.call('project-board', user, { method: 'POST', body });
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const put = (code, folder, name) => h.jobBooks.getBlockBlobClient(code + '/' + (folder ? folder + '/' : '') + name).uploadData(Buffer.from('x'), {});
const PLAN = { folder: 'Plans', name: 'Grading plan.pdf' }, LOOSE = { folder: '', name: 'Lime ticket.jpg' };
const names = (item) => (item.files || []).map((f) => (f.folder ? f.folder + '/' : '') + f.name);

(async () => {
  for (const u of [admin, hand, other, ed]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    { code: A, name: 'JOB A', state: 'TX' }, { code: B, name: 'JOB B', state: 'CA' } ] });
  await put(A, 'Plans', 'Grading plan.pdf'); await put(A, '', 'Lime ticket.jpg'); await put(B, 'Plans', 'Other job.pdf');
  for (let i = 1; i <= 11; i++) await put(A, 'Contract', 'Doc ' + i + '.pdf');

  console.log('action items');
  let task;
  await ok('anyone hangs a job-book file on any action item; it records who', async () => {
    task = (await post(admin, { mode: 'upsertTask', code: A, task: { text: 'Get the grading plan signed' } })).body.board.tasks[0];
    const r = await post(hand, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: PLAN });
    assert.strictEqual(r.status, 200);
    const t = r.body.board.tasks[0];
    assert.deepStrictEqual(names(t), ['Plans/Grading plan.pdf']);
    assert.strictEqual(t.files[0].by.name, hand.name); assert.ok(t.files[0].at);
    assert.deepStrictEqual(names((await board(A)).tasks[0]), ['Plans/Grading plan.pdf'], 'saved');
  });
  await ok('the same file twice is one attachment; a file at the top of the job book works too', async () => {
    assert.strictEqual((await post(other, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: PLAN })).status, 200);
    const r = await post(other, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: LOOSE });
    assert.deepStrictEqual(names(r.body.board.tasks[0]), ['Plans/Grading plan.pdf', 'Lime ticket.jpg']);
    assert.strictEqual(r.body.board.tasks[0].files[0].by.name, hand.name, 'the first attachment stands');
  });
  await ok('a file that is not in this job\'s job book is refused', async () => {
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: { folder: 'Plans', name: 'Nope.pdf' } })).status, 404);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: { folder: 'Plans', name: 'Other job.pdf' } })).status, 404, 'another job\'s file');
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: task.id, file: { name: '' } })).status, 400);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: 'gone', file: PLAN })).status, 404);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'minutes', id: task.id, file: PLAN })).status, 400);
    assert.strictEqual(names((await board(A)).tasks[0]).length, 2);
  });
  await ok('taking one off: an admin, whoever attached it, or whoever added the item — nobody else', async () => {
    // hand attached PLAN, other attached LOOSE, admin added the item
    assert.strictEqual((await post(hand, { mode: 'detachFile', code: A, target: 'task', id: task.id, file: LOOSE })).status, 403);
    assert.strictEqual((await post(other, { mode: 'detachFile', code: A, target: 'task', id: task.id, file: LOOSE })).status, 200, 'the one who attached it');
    assert.strictEqual((await post(other, { mode: 'detachFile', code: A, target: 'task', id: task.id, file: PLAN })).status, 403);
    const r = await post(admin, { mode: 'detachFile', code: A, target: 'task', id: task.id, file: PLAN });
    assert.strictEqual(r.status, 200);
    assert.ok(!('files' in r.body.board.tasks[0]), 'nothing left behind');
    assert.ok(await h.jobBooks.getBlockBlobClient(A + '/Plans/Grading plan.pdf').exists(), 'the file itself stays in the job book');
    // an item somebody added themselves: they may clear what others hung on it
    const mine = (await post(hand, { mode: 'upsertTask', code: A, task: { text: 'Mine' } })).body.board.tasks.find((t) => t.text === 'Mine');
    await post(other, { mode: 'attachFile', code: A, target: 'task', id: mine.id, file: PLAN });
    assert.strictEqual((await post(hand, { mode: 'detachFile', code: A, target: 'task', id: mine.id, file: PLAN })).status, 200);
  });
  await ok('a new action item can arrive with its files; editing it later keeps them', async () => {
    let r = await post(hand, { mode: 'upsertTask', code: A, task: { text: 'Lime delivered', files: [LOOSE, LOOSE, PLAN, { name: '' }] } });
    assert.strictEqual(r.status, 200);
    const t = r.body.board.tasks.find((x) => x.text === 'Lime delivered');
    assert.deepStrictEqual(names(t), ['Lime ticket.jpg', 'Plans/Grading plan.pdf']);
    assert.strictEqual((await post(hand, { mode: 'upsertTask', code: A, task: { text: 'Bad', files: [{ folder: 'Plans', name: 'Nope.pdf' }] } })).status, 404);
    assert.ok(!(await board(A)).tasks.some((x) => x.text === 'Bad'), 'nothing was added');
    // an edit — from this copy of the app or an older one — says nothing about files
    r = await post(hand, { mode: 'upsertTask', code: A, task: { id: t.id, text: 'Lime delivered and spread', files: [] } });
    assert.deepStrictEqual(names(r.body.board.tasks.find((x) => x.id === t.id)), ['Lime ticket.jpg', 'Plans/Grading plan.pdf']);
    r = await post(hand, { mode: 'toggleTask', code: A, id: t.id, done: true });
    assert.strictEqual(names(r.body.board.tasks.find((x) => x.id === t.id)).length, 2);
  });
  await ok('one item carries ten files at most', async () => {
    const t = (await post(hand, { mode: 'upsertTask', code: A, task: { text: 'Full' } })).body.board.tasks.find((x) => x.text === 'Full');
    for (let i = 1; i <= 10; i++) assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: t.id, file: { folder: 'Contract', name: 'Doc ' + i + '.pdf' } })).status, 200);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: t.id, file: { folder: 'Contract', name: 'Doc 11.pdf' } })).status, 400);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'task', id: t.id, file: { folder: 'Contract', name: 'Doc 3.pdf' } })).status, 200, 'one already on it is not an eleventh');
  });

  console.log('scope notes');
  let note;
  await ok('admins and the job\'s schedule editors attach to scope notes; nobody else', async () => {
    let r = await post(ed, { mode: 'upsertScope', code: A, note: { date: '2026-12-12', text: 'Stay off the west side.', files: [PLAN] } });
    assert.strictEqual(r.status, 200);
    note = r.body.board.scopeNotes[0];
    assert.deepStrictEqual(names(note), ['Plans/Grading plan.pdf']); assert.strictEqual(note.files[0].by.name, ed.name);
    assert.strictEqual((await post(hand, { mode: 'attachFile', code: A, target: 'scope', id: note.id, file: LOOSE })).status, 403);
    assert.strictEqual((await post(hand, { mode: 'detachFile', code: A, target: 'scope', id: note.id, file: PLAN })).status, 403);
    r = await post(admin, { mode: 'attachFile', code: A, target: 'scope', id: note.id, file: LOOSE });
    assert.deepStrictEqual(names(r.body.board.scopeNotes[0]), ['Plans/Grading plan.pdf', 'Lime ticket.jpg']);
    const nb = (await post(admin, { mode: 'upsertScope', code: B, note: { date: '2026-12-12', text: 'CA note' } })).body.board.scopeNotes[0];
    assert.strictEqual((await post(ed, { mode: 'attachFile', code: B, target: 'scope', id: nb.id, file: { folder: 'Plans', name: 'Other job.pdf' } })).status, 403, 'a Texas editor on a California job');
    assert.strictEqual((await post(ed, { mode: 'attachFile', code: A, target: 'scope', id: 'gone', file: PLAN })).status, 404);
  });
  await ok('editing the note keeps its files; an editor takes one off; everyone sees them', async () => {
    let r = await post(ed, { mode: 'upsertScope', code: A, note: { id: note.id, date: '2026-12-13', text: 'Stay off the west side until steel is up.' } });
    assert.strictEqual(names(r.body.board.scopeNotes[0]).length, 2);
    r = await post(ed, { mode: 'detachFile', code: A, target: 'scope', id: note.id, file: PLAN });
    assert.strictEqual(r.status, 200, 'an editor, though the admin attached the other one');
    assert.deepStrictEqual(names((await board(A)).scopeNotes[0]), ['Lime ticket.jpg']);
    assert.strictEqual((await post(ed, { mode: 'upsertScope', code: A, note: { date: '2026-12-12', text: 'Bad', files: [{ name: 'Nope.pdf' }] } })).status, 404);
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
