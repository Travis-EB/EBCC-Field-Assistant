// End-to-end checks of the Schedule (retention billed, move dates, who may edit,
// specific units), against in-memory storage.
// Run: node dev/api-tests/schedule.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const A = '26-910-01', B = '26-910-02';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const proj = async (code, user) => (await h.call('projects', user || hand, {})).body.projects.find((x) => x.code === code);

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    { code: A, name: 'JOB A', state: 'TX', active: true },
    { code: B, name: 'JOB B', state: 'CA', active: true },
  ] });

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

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
