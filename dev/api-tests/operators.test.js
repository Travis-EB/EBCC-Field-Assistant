// End-to-end checks of the operator list (ratings, who sees what) and of the things that read it, against in-memory storage.
// Run: node dev/api-tests/operators.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const ed = { id: 'u-ed', email: 'ed@example.com', name: 'Ed Scheduler', role: 'user', sched: ['TX'] };
const A = '26-920-01';
const clue = require(path.join(apiDir, 'shared/clue.js'));
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const list = async (user) => (await h.call('operators', user, {})).body;

(async () => {
  for (const u of [admin, hand, ed]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: A, name: 'JOB A', state: 'TX', active: true }] });

  console.log('the list');
  await ok('it starts empty, and only an admin can change it', async () => {
    assert.deepStrictEqual((await list(hand)).operators, []);
    assert.strictEqual((await post('operators', hand, { mode: 'upsert', operator: { name: 'Sam Example', rating: 'A' } })).status, 403);
    assert.strictEqual((await post('operators', ed, { mode: 'upsert', operator: { name: 'Sam Example', rating: 'A' } })).status, 403, 'a schedule editor is not an admin');
  });
  let sam;
  await ok('an admin adds an operator; the rating is A, B, C or nothing', async () => {
    let r = await post('operators', admin, { mode: 'upsert', operator: { name: '  Sam   Example ', rating: 'a', state: 'TX', title: 'Blade operator', phone: '555-0100', email: 'Sam@Example.com' } });
    assert.strictEqual(r.status, 200);
    sam = r.body.operators[0];
    assert.strictEqual(sam.name, 'Sam Example'); assert.strictEqual(sam.rating, 'A'); assert.strictEqual(sam.email, 'sam@example.com');
    r = await post('operators', admin, { mode: 'upsert', operator: { name: 'Lee Example', rating: 'D', state: 'ZZ' } });
    const lee = r.body.operators.find((o) => o.name === 'Lee Example');
    assert.strictEqual(lee.rating, ''); assert.strictEqual(lee.state, '');
    assert.strictEqual((await post('operators', admin, { mode: 'upsert', operator: { name: '' } })).status, 400);
    assert.strictEqual((await post('operators', admin, { mode: 'upsert', operator: { name: 'sam example' } })).status, 409, 'the same person twice');
  });
  await ok('everyone sees names and ratings; phone and email are for admins', async () => {
    const mine = (await list(hand)).operators.find((o) => o.id === sam.id);
    assert.deepStrictEqual(mine, { id: sam.id, name: 'Sam Example', rating: 'A', state: 'TX', title: 'Blade operator' });
    const full = (await list(admin)).operators.find((o) => o.id === sam.id);
    assert.strictEqual(full.phone, '555-0100'); assert.strictEqual(full.email, 'sam@example.com');
  });
  await ok('an admin changes a rating and marks someone inactive; inactive people drop off everyone else\'s list', async () => {
    let r = await post('operators', admin, { mode: 'upsert', operator: Object.assign({}, sam, { rating: 'B' }) });
    assert.strictEqual(r.body.operators.find((o) => o.id === sam.id).rating, 'B');
    const lee = r.body.operators.find((o) => o.name === 'Lee Example');
    r = await post('operators', admin, { mode: 'upsert', operator: Object.assign({}, lee, { active: false }) });
    assert.strictEqual(r.body.operators.find((o) => o.id === lee.id).active, false);
    assert.ok(!(await list(hand)).operators.some((o) => o.id === lee.id));
    assert.strictEqual((await post('operators', admin, { mode: 'remove', id: lee.id })).status, 200);
    assert.strictEqual((await post('operators', admin, { mode: 'remove', id: lee.id })).status, 404);
    assert.strictEqual((await list(admin)).operators.length, 1);
  });

  console.log('names and contact details');
  await ok('the spreadsheet import is gone', async () => {
    assert.strictEqual((await post('operators', admin, { mode: 'import', rows: [{ name: 'Robin Sample', rating: 'A' }] })).status, 400);
    assert.strictEqual((await list(admin)).operators.length, 1);
  });
  await ok('a name, a cell and a state as Clue writes them', () => {
    assert.strictEqual(clue.nameOf('EXAMPLE, SAM'), 'Sam Example'); assert.strictEqual(clue.nameOf('Robin Sample'), 'Robin Sample');
    assert.strictEqual(clue.phoneOf('+15555550100'), '(555) 555-0100'); assert.strictEqual(clue.phoneOf('555-0111'), '555-0111', 'not ten digits: left as it came'); assert.strictEqual(clue.phoneOf('714.555.0100 x12'), '714.555.0100 x12');
    assert.strictEqual(clue.stateOf('Grade Checker CA'), 'CA'); assert.strictEqual(clue.stateOf('Foreman TX'), 'TX'); assert.strictEqual(clue.stateOf('Texas'), 'TX'); assert.strictEqual(clue.stateOf('Operator'), '');
  });
  await ok('a loose name match needs exactly one person to fit', () => {
    const ops = require(path.join(apiDir, 'shared/operators.js'));
    const people = [{ name: 'Pat Sample' }, { name: 'Pat Lee Sample' }, { name: 'Chris Example' }];
    assert.strictEqual(ops.matchOp(people, { name: 'Pat Sample' }).name, 'Pat Sample', 'the same name wins');
    assert.strictEqual(ops.matchOp(people, { name: 'Pat Ray Sample' }).name, 'Pat Sample', 'only "Pat Sample" has all its words in it');
    assert.strictEqual(ops.matchOp([{ name: 'Pat Ann Sample' }, { name: 'Pat Lee Sample' }], { name: 'Pat Sample' }), null, 'two fit: no match');
    assert.strictEqual(ops.matchOp(people, { name: 'Dana Example' }), null, 'a shared last name is not a match');
    assert.strictEqual(ops.matchOp(people, { name: 'Chris Q. Example Jr.' }).name, 'Chris Example');
  });

  console.log('on the schedule');
  await ok('a person entry keeps the operator it was picked from; machines never carry one', async () => {
    const r = await post('projects', ed, { mode: 'setSchedule', code: A, schedule: [
      { id: 'p1', kind: 'person', name: 'Sam Example', empId: sam.id, start: '2026-12-10', end: '', note: '' },
      { id: 'p2', kind: 'person', name: 'Typed By Hand', start: '2026-12-10', end: '', note: '' },
      { id: 'm1', kind: 'machine', name: 'Blade: JD772', empId: sam.id, start: '2026-12-10', end: '', note: '' },
    ] });
    assert.strictEqual(r.status, 200);
    const by = {}; r.body.schedule.forEach((e) => { by[e.id] = e; });
    assert.strictEqual(by.p1.empId, sam.id); assert.strictEqual(by.p1.name, 'Sam Example');
    assert.ok(!('empId' in by.p2)); assert.ok(!('empId' in by.m1));
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
