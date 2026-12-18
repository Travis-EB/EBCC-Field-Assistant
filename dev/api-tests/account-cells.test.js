// Checks of the cell numbers "Get people from Clue" puts on app accounts
// (shared/accountCells.js), and of the cell and project manager settings in /api/users,
// against a stand-in for Clue. The people are made up.
// Run: node dev/api-tests/account-cells.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const { planCells } = require(path.join(apiDir, 'shared/accountCells.js'));

let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const admin = { id: 'u1', email: 'pat@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u2', email: 'lee@example.com', name: 'Lee Hand', role: 'user' };
const acct = (id, name, more) => Object.assign({ id, email: id + '@example.com', name, role: 'user' }, more);
const person = (firstName, lastName, phoneNumber, more) => Object.assign({ idUser: firstName + lastName, firstName, lastName, phoneNumber, email: null, jobTitle: 'Mechanic', payClass: null, userStatus: 'Active' }, more);
const got = (p) => p.found.map((f) => f.name + ' ' + f.phone + (f.as ? ' as ' + f.as : ''));
let clue = [];
const calls = [];
global.fetch = async (url, opts) => { calls.push(opts.method); return { ok: true, status: 200, json: async () => ({ success: true, data: clue, total: clue.length }) }; };
process.env.CLUE_TOKEN_NAME = 'x'; process.env.CLUE_TOKEN = 'not-a-real-token';
const ops = (body) => h.call('operators', admin, { method: 'POST', body: Object.assign({ mode: 'clue' }, body) });
const user = async (id) => (await h.users.item(id, id).read()).resource;
const patch = (who, body) => h.call('users', who, { method: 'PATCH', body });

(async () => {
  await ok('by email, then name; any job title; a name that reads differently is pointed out', async () => {
    const p = planCells([acct('a', 'Ann Office'), acct('b', 'Bo Boss III'), acct('c', 'Cy Field')], [
      person('ANNA', 'OFFICE-SMITH', '+12145550101', { email: 'A@example.com' }), person('Bo', 'Boss', '+12145550102'), person('Cy', 'Ray Field', '2145550103')]);
    assert.deepStrictEqual(p.found.map((f) => f.title), ['Mechanic', 'Mechanic', 'Mechanic']);
    assert.deepStrictEqual(got(p), ['Ann Office (214) 555-0101 as Anna Office-Smith', 'Bo Boss III (214) 555-0102 as Bo Boss', 'Cy Field (214) 555-0103 as Cy Ray Field']);
  });
  await ok('nobody gets a number when it is not clear whose it is', async () => {
    const p = planCells([acct('a', 'Bo Boss Jr'), acct('b', 'Bo Boss III'), acct('c', 'Kit Twin'), acct('d', 'No Body'), acct('e', 'Max Short')], [
      person('Bo', 'Boss', '+12145550102'), person('Kit', 'Twin', '+12145550103'), person('Kit', 'Twin', '+12145550104'), person('Max', 'Short', '555-0100', { jobTitle: 'Other' })]);
    assert.deepStrictEqual(p.found, []);
    assert.deepStrictEqual(p.missing.map((m) => [m.name, m.why]), [['Bo Boss III', 'more than one person could be them'], ['Bo Boss Jr', 'more than one person could be them'], ['Kit Twin', 'more than one person could be them'], ['Max Short', 'no cell number in the database'], ['No Body', 'not found in the database']]);
  });
  await ok('people gone from Clue, disabled accounts and shared addresses are left out', async () => {
    const p = planCells([acct('a', 'Ann Office'), acct('b', 'Old Hand', { role: 'disabled' }), acct('c', 'Cy Field')], [
      person('Ann', 'Office', '+12145550101', { userStatus: 'Inactive' }), person('Old', 'Hand', '+12145550102'),
      person('X', 'One', '+12145550103', { email: 'c@example.com' }), person('X', 'Two', '+12145550104', { email: 'c@example.com' })]);
    assert.deepStrictEqual([p.found, p.missing.map((m) => m.name)], [[], ['Ann Office', 'Cy Field']]);
  });
  await ok('a typed number stays; one Clue no longer has stays; the same one is not a change', async () => {
    const p = planCells([acct('a', 'Ann Office', { phone: '(214) 555-0199', phoneSrc: 'manual' }), acct('b', 'Bo Boss', { phone: '(214) 555-0102', phoneSrc: 'clue' }), acct('c', 'Cy Field', { phone: '(214) 555-0103', phoneSrc: 'clue' })],
      [person('Ann', 'Office', '+12145550101', { jobTitle: '' }), person('Bo', 'Boss', '214.555.0102', { jobTitle: 'No Job Title' })]);
    assert.deepStrictEqual([p.found, p.kept, p.same, p.missing], [[], ['Ann Office'], 2, []]);
  });
  await ok('a title on its own is a change; a typed one stays', async () => {
    const same = { phone: '(214) 555-0101', phoneSrc: 'clue' };
    const p = planCells([acct('a', 'Ann Office', same), acct('b', 'Bo Boss', { title: 'Boss', titleSrc: 'manual' }), acct('c', 'Cy Field', { title: 'Driver', titleSrc: 'clue' })],
      [person('Ann', 'Office', '+12145550101', { jobTitle: 'Estimator' }), person('Bo', 'Boss', null), person('Cy', 'Field', null)]);
    assert.deepStrictEqual(p.found, [{ id: 'a', name: 'Ann Office', phone: '', title: 'Estimator' }, { id: 'c', name: 'Cy Field', phone: '', title: 'Mechanic' }]);
    assert.deepStrictEqual(p.missing.map((m) => m.name), ['Bo Boss', 'Cy Field'], 'still without a cell');
  });
  await ok('who Clue calls a project manager, with the state', async () => {
    const p = planCells([], [person('Pam', 'Lead', null, { jobTitle: 'Project Manager', payClass: 'Salary TX' }), person('Al', 'Other', null, { jobTitle: 'Operations Manager' })]);
    assert.deepStrictEqual(p.pms, [{ name: 'Pam Lead', state: 'TX' }]);
  });
  await ok('the preview saves nothing; the import puts the numbers on the accounts', async () => {
    for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
    clue = [person('Lee', 'Hand', '+12145550105', { jobTitle: 'Driver' })];
    const p = (await ops({ dryRun: true })).body;
    assert.deepStrictEqual(got(p.clue.cells), ['Lee Hand (214) 555-0105']); assert.ok(!(await user('u2')).phone);
    clue[0].phoneNumber = '+12145550106';
    const stale = (await ops({ sig: p.sig })).body; assert.ok(stale.stale); assert.ok(!(await user('u2')).phone, 'a number that changed since the preview is shown again first');
    assert.ok((await ops({ sig: stale.sig, accounts: ['u1'] })).body.ok); assert.ok(!(await user('u2')).phone, 'somebody unticked is left alone');
    assert.ok((await ops({ sig: stale.sig, accounts: ['u2'] })).body.ok);
    const u = await user('u2'); assert.deepStrictEqual([u.phone, u.phoneSrc, u.title, u.titleSrc, u.role], ['(214) 555-0106', 'clue', 'Driver', 'clue', 'user']);
    assert.ok(calls.length && calls.every((m) => m === 'GET'), 'Clue is only read');
  });
  await ok('an admin types a cell and says who is a project manager, where; nobody else can', async () => {
    assert.strictEqual((await patch(hand, { userId: 'u2', phone: '2145550107' })).status, 403);
    assert.strictEqual((await patch(hand, { userId: 'u2', pm: ['TX'] })).status, 403);
    assert.strictEqual((await patch(admin, { userId: 'u2', phone: '555-01' })).status, 400);
    const r = await patch(admin, { userId: 'u2', phone: '214 555 0107' }); assert.deepStrictEqual([r.body.user.phone, r.body.user.phoneSrc], ['(214) 555-0107', 'manual']);
    assert.deepStrictEqual((await patch(admin, { userId: 'u2', pm: ['TX', 'NV'] })).body.user.pm, ['TX']);
    const l = (await h.call('users', admin, {})).body.users.find((x) => x.id === 'u2'); assert.deepStrictEqual([l.phone, l.pm, l.role], ['(214) 555-0107', ['TX'], 'user']);
    assert.strictEqual((await patch(admin, { userId: 'u2', phone: '' })).body.user.phone, '');
    assert.strictEqual((await patch(hand, { userId: 'u2', title: 'CEO' })).status, 403);
    assert.strictEqual((await patch(admin, { userId: 'u2', title: '  Lead   driver ' })).body.user.title, 'Lead driver');
  });
  await ok('cell numbers are for admins: the list everyone gets has none', async () => {
    await patch(admin, { userId: 'u2', phone: '2145550107' });
    const r = await h.call('users', hand, { query: { scope: 'directory' } });
    assert.strictEqual(r.status, 200); assert.ok(r.body.users.length); assert.ok(!/555/.test(JSON.stringify(r.body)));
  });
  console.log(passed + ' passed');
})();
