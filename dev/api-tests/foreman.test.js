// End-to-end checks of the foreman's contact card (the job's foreman, with the cell
// number from the operator list), against in-memory storage.
// Run: node dev/api-tests/foreman.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const A = '26-940-01', B = '26-940-02';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const get = async (code, user) => (await h.call('project-board', user || hand, { query: { code } })).body;

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [
    { code: A, name: 'JOB A', state: 'TX', active: true, foreman: { email: 'lead@example.com', name: 'Lee Lead' } },
    { code: B, name: 'JOB B', state: 'CA', active: true },
  ] });

  console.log('the foreman as a contact');
  await ok('the job\'s foreman comes with the board: name and email from the job, cell from the operator list', async () => {
    let f = (await get(A)).foreman;
    assert.deepStrictEqual(f, { name: 'Lee Lead', email: 'lead@example.com', phone: '', title: '' }, 'not on the operator list yet: no cell');
    await post('operators', admin, { mode: 'upsert', operator: { name: 'Lee Lead', rating: 'A', phone: '555-0144', title: 'Foreman' } });
    f = (await get(A)).foreman;
    assert.deepStrictEqual(f, { name: 'Lee Lead', email: 'lead@example.com', phone: '555-0144', title: 'Foreman' }, 'matched by name');
    assert.strictEqual((await get(B)).foreman, null);
  });
  await ok('it follows the job: a new foreman is the one on the card, matched by email first', async () => {
    await post('operators', admin, { mode: 'upsert', operator: { name: 'Robin R. Sample', phone: '555-0155', email: 'robin@example.com' } });
    assert.strictEqual((await post('projects', hand, { mode: 'setForeman', code: A, email: 'Robin@Example.com', name: 'Robin Sample' })).status, 200);
    assert.deepStrictEqual((await get(A)).foreman, { name: 'Robin Sample', email: 'robin@example.com', phone: '555-0155', title: '' });
    assert.strictEqual((await post('projects', hand, { mode: 'setForeman', code: A, email: '' })).status, 200);
    assert.strictEqual((await get(A)).foreman, null);
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
