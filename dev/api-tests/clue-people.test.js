// Checks of "Get people from Clue" (api/operators mode 'clue', shared/cluePeople.js)
// against a stand-in for Clue. Nothing here reaches the real one; the people are made up.
// Run: node dev/api-tests/clue-people.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const { wanted } = require(path.join(apiDir, 'shared/cluePeople.js'));

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user', sched: ['TX'] };
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

let clue = [], calls = [], status = 200, short = false, id = 100;
const person = (firstName, lastName, jobTitle, more) => Object.assign({ idUser: id++, firstName, lastName, jobTitle, phoneNumber: null, email: null, payClass: null, userStatus: 'Active' }, more);
global.fetch = async (url, opts) => {
  calls.push({ url: String(url), method: opts.method });
  const q = new URL(url).searchParams, n = +q.get('page_size'), p = +q.get('page_number');
  const data = short && p > 1 ? [] : clue.slice((p - 1) * n, p * n);
  return { ok: status === 200, status, json: async () => ({ success: true, data, total: clue.length }) };
};
process.env.CLUE_TOKEN_NAME = 'field-assistant'; process.env.CLUE_TOKEN = 'not-a-real-token';
const post = (user, body) => h.call('operators', user, { method: 'POST', body: Object.assign({ mode: 'clue' }, body) });
const look = async () => (await post(admin, { dryRun: true })).body;
const bring = async () => { const p = await look(); return (await post(admin, { sig: p.sig })).body; };
const setList = (data) => h.records.items.upsert({ id: 'operators', ownerId: '__shared__', type: 'operators', data, updatedAt: '' });
const saved = async () => (await h.records.item('operators', '__shared__').read()).resource.data;
const one = async (name) => (await saved()).find((o) => o.name === name);
const names = (xs) => xs.map((x) => x.name);

(async () => {
  await ok('the job titles: foremen, grade checkers, anything with GPS, operators', async () => {
    ['Foreman', 'Foremen', 'General Foreman', 'Grade Checker', 'GRADE CHECKER', 'Grade-checker', 'GPS Technician', 'Lead GPS/Survey', 'Operator', 'Blade operator', 'Equipment Operators'].forEach((t) => assert.ok(wanted(t), t));
    ['Operations Manager', 'Mechanic', 'Laborer', 'Grader', 'Superintendent', 'Project Manager', ''].forEach((t) => assert.ok(!wanted(t), t));
  });
  await ok('admins only; nobody else makes the app call Clue', async () => {
    assert.strictEqual((await post(hand, { dryRun: true })).status, 403); assert.strictEqual((await post(null, { dryRun: true })).status, 401);
    assert.strictEqual(calls.length, 0);
  });
  await ok('a preview saves nothing; the import saves what it showed', async () => {
    await setList([{ id: 'op1', name: 'Sam Example', rating: 'A', state: 'TX', title: 'Finish blade', phone: '214-555-0100', email: '', active: true }]);
    clue = [
      person('SAM', 'EXAMPLE', 'Operator', { phoneNumber: '+12145550100', email: 'Sam@example.com', payClass: 'Operator CA' }),
      person('Robin', 'Sample', 'GPS Tech', { phoneNumber: '+17145550101', payClass: 'Operator TX' }),
      person('Max', 'Wrench', 'Mechanic'), person('Pay', 'Roll', null), person('Gone', 'Already', 'Operator', { userStatus: 'Inactive' }),
    ];
    const before = JSON.stringify(await saved());
    const p = await look();
    assert.strictEqual(JSON.stringify(await saved()), before);
    assert.deepStrictEqual(p.clue.added, [{ name: 'Robin Sample', title: 'GPS Tech', state: 'TX' }]);
    assert.deepStrictEqual(p.clue.updated, [{ name: 'Sam Example', fields: ['email', 'state'] }], 'the same cell written another way is not a change');
    assert.deepStrictEqual([p.clue.found, p.clue.off.length], [2, 0]);
    assert.deepStrictEqual(p.clue.titles.filter((t) => !t.take), [{ title: '', n: 1, take: false }, { title: 'Mechanic', n: 1, take: false }]);
    const r = (await post(admin, { sig: p.sig })).body;
    assert.ok(r.ok && !r.stale && r.importedAt);
    const sam = await one('Sam Example'), robin = await one('Robin Sample');
    assert.deepStrictEqual([sam.id, sam.rating, sam.title, sam.email, sam.state], ['op1', 'A', 'Finish blade', 'sam@example.com', 'CA']);
    assert.deepStrictEqual([robin.rating, robin.phone, robin.active, robin.src], ['', '(714) 555-0101', true, 'clue']);
    assert.strictEqual((await saved()).length, 2);
  });
  await ok('a second time there is nothing left to do', async () => {
    const p = (await look()).clue;
    assert.deepStrictEqual([p.added, p.updated, p.off, p.unchanged], [[], [], [], 2]);
  });
  await ok('somebody who left is marked inactive, not removed, and keeps the rating', async () => {
    clue[0].userStatus = 'INACTIVE';
    assert.deepStrictEqual(names((await look()).clue.off), ['Sam Example']);
    await bring();
    const sam = await one('Sam Example'); assert.deepStrictEqual([sam.active, sam.rating], [false, 'A']);
    clue[0].userStatus = 'Active';
    const p = (await look()).clue; assert.deepStrictEqual([p.keptOff, p.updated], [['Sam Example'], []], 'not switched back on by itself');
  });
  await ok('a status word the app does not know never switches anybody off', async () => {
    clue[1].userStatus = 'Invited'; assert.strictEqual((await look()).clue.off.length, 0); clue[1].userStatus = null; assert.strictEqual((await look()).clue.off.length, 0);
  });
  await ok('an old inactive entry does not switch off somebody with a newer active one, whatever their title', async () => {
    await setList([{ id: 'op1', name: 'Sam Example', rating: 'B', active: true }, { id: 'op2', name: 'Lee Example', rating: 'C', active: true }]);
    clue = [person('Sam', 'Example', 'Operator', { userStatus: 'Inactive' }), person('Sam', 'Example', 'Superintendent'), person('Lee', 'Q Example', 'Operator', { userStatus: 'Inactive' })];
    assert.deepStrictEqual((await look()).clue.off, [], 'nor does a name that is only close');
  });
  await ok('two people are never folded into one', async () => {
    await setList([{ id: 'op1', name: 'Juan Example', rating: 'A', title: 'Foreman', phone: '(214) 555-0111', active: true }]);
    clue = [person('Juan Carlos', 'Example', 'Operator', { phoneNumber: '+12145550122' }), person('Juan', 'Example', 'Foreman', { phoneNumber: '+12145550111' })];
    let p = (await look()).clue;
    assert.deepStrictEqual([names(p.added), p.unchanged], [['Juan Carlos Example'], 1]);
    clue = [person('Juan Carlos', 'Example', 'Operator'), person('Juan Luis', 'Example', 'Operator')];
    p = (await look()).clue; assert.deepStrictEqual([p.added.length, p.updated.length, names(p.unsure)], [0, 0, ['Juan Carlos Example / Juan Luis Example']]);
    clue = [person('Kit', 'Twin', 'Operator'), person('Kit', 'Twin', 'Foreman')];
    p = (await look()).clue; assert.deepStrictEqual([p.added.length, names(p.unsure)], [0, ['Kit Twin']]);
    clue = [person('Juan Carlos', 'Example', 'Operator', { phoneNumber: '+12145550122' })];
    p = (await look()).clue; assert.deepStrictEqual(p.updated, [{ name: 'Juan Example', fields: ['cell'], as: 'Juan Carlos Example' }]);
  });
  await ok('an address several people share matches nobody; a company email is not swapped for a personal one', async () => {
    await setList([{ id: 'op1', name: 'Sam Example', email: 'office@example.com', title: 'x', active: true }, { id: 'op2', name: 'Lee Example', email: 'lee@earthbasics.net', title: 'x', active: true }]);
    clue = [person('Ana', 'New', 'Operator', { email: 'office@example.com' }), person('Bo', 'New', 'Operator', { email: 'office@example.com' }), person('Lee', 'Example', 'Operator', { email: 'lee@example.com' })];
    const p = (await look()).clue; assert.deepStrictEqual([names(p.added), p.updated], [['Ana New', 'Bo New'], []]);
  });
  await ok('when Clue or the list changed since the preview, nothing is saved and the new preview comes back', async () => {
    await setList([]); clue = [person('Robin', 'Sample', 'Operator', { phoneNumber: '+12145550100' })];
    const p = await look(); clue[0].phoneNumber = '+12145550199';
    const r = (await post(admin, { sig: p.sig })).body;
    assert.ok(r.stale); assert.deepStrictEqual(await saved(), []);
    assert.ok((await post(admin, {})).body.stale, 'no sig, no import'); assert.deepStrictEqual(await saved(), []);
    assert.ok(!(await post(admin, { sig: r.sig })).body.stale); assert.strictEqual((await saved()).length, 1);
  });
  await ok('every page is read; a list that stops short is an error, not a smaller import', async () => {
    await setList([]); clue = Array.from({ length: 139 }, (_, i) => person('Hand' + i, 'Example', 'Operator'));
    calls = []; assert.strictEqual((await look()).clue.added.length, 139); assert.strictEqual(calls.length, 2);
    short = true; const r = await post(admin, { dryRun: true }); short = false;
    assert.strictEqual(r.status, 503); assert.ok(/only part/.test(r.body.error));
  });
  await ok('a refused token says so, as a 503 and not a 401', async () => {
    status = 401; const r = await post(admin, { dryRun: true }); status = 200;
    assert.strictEqual(r.status, 503); assert.ok(/refused the token/.test(r.body.error));
  });
  await ok('every call to Clue in all of this was a GET of the people list', async () => {
    assert.ok(calls.length); calls.forEach((c) => { assert.strictEqual(c.method, 'GET'); assert.ok(c.url.startsWith('https://public.getclue.com/v1/users?')); });
  });
  console.log(passed + ' passed');
})();
