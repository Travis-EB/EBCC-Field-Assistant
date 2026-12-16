// Who is told about scope items, and when (shared/notify.js through /api/project-board).
// Mail is a stand-in: nothing is sent. The people are made up.
// Run: node dev/api-tests/notify.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const mail = require(path.join(apiDir, 'shared/mail.js'));

const U = (id, name, more) => Object.assign({ id, email: id + '@example.com', name, role: 'user' }, more);
const boss = U('boss', 'Pat Boss', { role: 'admin' }), tx1 = U('tx1', 'Tex One', { role: 'admin', pm: ['TX'] }), tx2 = U('tx2', 'Tex Two', { pm: ['TX'] }),
  ca1 = U('ca1', 'Cal One', { pm: ['CA'] }), both = U('both', 'Both States', { pm: ['TX', 'CA'] }), gone = U('gone', 'Gone Manager', { role: 'disabled', pm: ['TX', 'CA'] }), hand = U('hand', 'Field Hand'), hand2 = U('hand2', 'Other Hand');
const T = '26-950-01', C = '26-950-02', X = '26-950-03';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (user, body) => h.call('project-board', user, { method: 'POST', body });
const add = async (user, code, task) => { const r = await post(user, { mode: 'upsertTask', code, task: Object.assign({ phase: 'Scope', text: 'Lime the site' }, task) }); assert.strictEqual(r.status, 200); return r.body; };
const check = async (user, code, id, done) => (await post(user, { mode: 'toggleTask', code, id, done: done !== false })).body;
const sent = () => h.mails.splice(0).map((m) => [m.fromEmail.split('@')[0], m.recipients.map((r) => r.split('@')[0]).sort().join()]);
const as = (u) => ({ email: u.email, name: u.name });
const last = (b) => b.board.tasks[b.board.tasks.length - 1];

(async () => {
  for (const u of [boss, tx1, tx2, ca1, both, gone, hand, hand2]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: T, name: 'TEX JOB', state: 'TX' }, { code: C, name: 'CAL JOB', state: 'CA' }, { code: X, name: 'NO STATE JOB' }] });

  let item;
  await ok('the person a new scope item is assigned to is told, with the job, the item and a link', async () => {
    const r = await add(boss, T, { assignee: as(hand), due: '2026-12-20', text: 'Lime the site\ncrane path too' });
    item = last(r);
    assert.deepStrictEqual(r.told, { kind: 'assigned', to: ['Field Hand'], phone: [], email: ['Field Hand'], missed: [], ok: true });
    const m = h.mails[0];
    assert.strictEqual(m.subject, 'Scope item for you: TEX JOB');
    ['Pat Boss assigned you', 'TEX JOB (26-950-01)', 'Lime the site\ncrane path too', 'Due: 12/20/2026', '/?job=26-950-01'].forEach((s) => assert.ok(m.text.includes(s), s));
    assert.deepStrictEqual(sent(), [['boss', 'hand']]);
  });
  await ok('a change to the item tells nobody again; somebody new on it is told', async () => {
    assert.ok(!(await add(boss, T, { id: item.id, assignee: as(hand), text: 'Lime all of it' })).told);
    assert.deepStrictEqual(sent(), []);
    await add(boss, T, { id: item.id, assignee: as(hand2) }); assert.deepStrictEqual(sent(), [['boss', 'hand2']]);
  });
  await ok('nobody assigned, yourself, an address with no account, a disabled account: no message', async () => {
    for (const assignee of [null, as(boss), { email: 'stranger@example.org', name: 'Stranger' }, as(gone)]) assert.ok(!(await add(boss, T, { assignee })).told);
    assert.deepStrictEqual(sent(), []);
  });
  await ok('checked off in Texas: the Texas project managers; in California: California\'s', async () => {
    const r = await check(hand, T, item.id);
    assert.deepStrictEqual([r.told.to, r.told.email, r.told.ok], [['Both States', 'Tex One', 'Tex Two'], ['Both States', 'Tex One', 'Tex Two'], true]);
    assert.ok(/^Field Hand checked off a scope item on TEX JOB/.test(h.mails[0].text)); assert.strictEqual(h.mails[0].subject, 'Scope item done: TEX JOB');
    assert.deepStrictEqual(sent(), [['hand', 'both,tx1,tx2']]);
    const c = last(await add(boss, C, {})); await check(hand, C, c.id); assert.deepStrictEqual(sent(), [['hand', 'both,ca1']]);
    const x = last(await add(boss, X, {})); await check(hand, X, x.id); assert.deepStrictEqual(sent(), [['hand', 'both,ca1,tx1,tx2']], 'a job with no state: all of them');
  });
  await ok('unchecking, checking again right away, and checking twice tell nobody', async () => {
    assert.ok(!(await check(hand, T, item.id, false)).told); assert.ok(!(await check(hand, T, item.id)).told); assert.ok(!(await check(hand, T, item.id)).told);
    assert.deepStrictEqual(sent(), []);
  });
  await ok('whoever checked it off is not told', async () => {
    const t = last(await add(boss, T, {})); await check(tx1, T, t.id); assert.deepStrictEqual(sent(), [['tx1', 'both,tx2']]);
  });
  await ok('checklist and other action items tell nobody', async () => {
    const r = await add(boss, T, { phase: 'General', assignee: as(hand) }); assert.ok(!r.told);
    assert.ok(!(await check(hand, T, last(r).id)).told); assert.deepStrictEqual(sent(), []);
  });
  await ok('an email that does not go out does not stop the change, and says so', async () => {
    const real = mail.sendGraphMail;
    for (const bad of [async () => ({ ok: false, reason: 'mail-failed' }), async () => { throw new Error('down'); }]) {
      mail.sendGraphMail = bad;
      const t = last(await add(boss, T, {})); const r = await check(hand, T, t.id);
      assert.strictEqual(last(r).done, true); assert.strictEqual(r.told.ok, false);
    }
    mail.sendGraphMail = real;
  });
  console.log(passed + ' passed');
})();
