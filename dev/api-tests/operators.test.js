// End-to-end checks of the operator list (ratings, the Clue-export import, who sees
// what) and of the things that read it, against in-memory storage.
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
    assert.strictEqual((await post('operators', ed, { mode: 'import', rows: [{ name: 'Sam Example', rating: 'A' }] })).status, 403, 'a schedule editor is not an admin');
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

  console.log('import from a Clue export');
  const table = [
    ['Earth Basics — Employee List', '', '', ''],
    ['Employee Name', 'Operator Grade', 'Cell Phone', 'State', 'Job Title'],
    ['EXAMPLE, SAM', 'A', '', 'Texas', ''],
    ['Robin Sample', 'b', '555-0111', 'CA', 'Scraper operator'],
    ['Jo Placeholder', 'trainee', '', '', 'Laborer'],
    ['', 'A', '', '', ''],
    ['', '', '', '', ''],
  ];
  await ok('the columns are found by their headings, wherever the header row is', () => {
    const res = clue.tableToRows(table);
    assert.deepStrictEqual(res.columns, { name: 'Employee Name', rating: 'Operator Grade', phone: 'Cell Phone', state: 'State', title: 'Job Title' });
    assert.deepStrictEqual(res.rows.map((r) => r.name + '|' + r.rating + '|' + r.state), ['Sam Example|A|TX', 'Robin Sample|B|CA', 'Jo Placeholder||']);
    assert.strictEqual(res.skipped, 1, 'a row with a grade and no name');
    assert.ok(clue.tableToRows([['Foo', 'Bar'], ['1', '2']]).error);
    assert.deepStrictEqual(clue.tableToRows([['First Name', 'Last Name', 'ABC'], ['ROBIN', 'SAMPLE', 'Grade C']]).rows[0], { name: 'Robin Sample', rating: 'C', phone: '', email: '', state: '', title: '' });
    assert.strictEqual(clue.gradeOf('A operator'), 'A'); assert.strictEqual(clue.gradeOf('Apprentice'), ''); assert.strictEqual(clue.gradeOf('Class B'), 'B'); assert.strictEqual(clue.gradeOf(''), '');
  });
  await ok('a dry run says what would happen and saves nothing', async () => {
    const r = await post('operators', admin, { mode: 'import', table, dryRun: true });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.dryRun, true);
    assert.deepStrictEqual([r.body.import.found, r.body.import.added, r.body.import.updated, r.body.import.rated, r.body.import.skipped], [3, 2, 1, 2, 1]);
    assert.strictEqual((await list(admin)).operators.length, 1);
  });
  await ok('the import adds new people, updates ratings by name, and never blanks what is there', async () => {
    const r = await post('operators', admin, { mode: 'import', table });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.import.added, r.body.import.updated], [2, 1]);
    const by = {}; r.body.operators.forEach((o) => { by[o.name] = o; });
    assert.strictEqual(by['Sam Example'].rating, 'A', 'B -> A from the export');
    assert.strictEqual(by['Sam Example'].phone, '555-0100', 'the export had no phone: the one on file stays');
    assert.strictEqual(by['Sam Example'].title, 'Blade operator');
    assert.strictEqual(by['Sam Example'].id, sam.id, 'the same person, not a second row');
    assert.strictEqual(by['Robin Sample'].state, 'CA'); assert.strictEqual(by['Jo Placeholder'].rating, '');
    assert.ok(r.body.importedAt); assert.strictEqual(r.body.importedBy, admin.name);
    const again = await post('operators', admin, { mode: 'import', table });
    assert.deepStrictEqual([again.body.import.added, again.body.import.updated, again.body.import.unchanged], [0, 0, 3], 'importing the same file twice changes nothing');
    assert.strictEqual((await post('operators', admin, { mode: 'import', table: [['Name'], ['']] })).status, 400);
  });
  await ok('someone missing from an export stays on the list', async () => {
    await post('operators', admin, { mode: 'import', rows: [{ name: 'Robin Sample', rating: 'A' }] });
    const names = (await list(admin)).operators.map((o) => o.name);
    assert.deepStrictEqual(names, ['Jo Placeholder', 'Robin Sample', 'Sam Example']);
  });

  console.log('the Clue People directory export');
  // the headings of Clue's people_directory export; the people are made up
  const directory = [
    ['Name', 'User Code', 'Role Name', 'User Status', 'Job Title', 'Pay Class', 'Associated Projects', 'crew', 'Email', 'Phone Number', 'Operational Status', 'Clock In Status'],
    ['Sam Quincy Example', '20001', 'Operator (All Projects)', 'Active', 'Operator', 'Operator TX', 'Job One +2', '', 'sam@example.com', '+15555550100', 'Active Today', ''],
    ['Robin Sample Jr.', '20002', 'Standard (All Projects)', 'Active', 'Operator', 'Operator CA', 'Job, With A Comma +1', '', 'Robin.S@Example.com', '+15555550111', '', ''],
    ['Jo Placeholder', '20003', 'Standard (All Projects)', 'Inactive', 'Laborer', 'Laborer TX', '', '', '', '+15555550122', '', ''],
    ['Lee (Bud) Foreman', '20004', 'Foreman', 'Active', 'Foreman', 'Foreman TX', 'Job One', '', 'lee@example.com', '+15555550133', 'Active Today', ''],
  ];
  await ok('its columns are read: title, state out of Pay Class, cell, email, who is not active — and no grade', () => {
    const res = clue.tableToRows(directory);
    assert.deepStrictEqual(res.columns, { name: 'Name', status: 'User Status', title: 'Job Title', state: 'Pay Class', email: 'Email', phone: 'Phone Number' });
    assert.deepStrictEqual(res.rows[0], { name: 'Sam Quincy Example', rating: '', phone: '(555) 555-0100', email: 'sam@example.com', state: 'TX', title: 'Operator' });
    assert.strictEqual(clue.phoneOf('555-0111'), '555-0111', 'not ten digits: left as it came'); assert.strictEqual(clue.phoneOf('714.555.0100 x12'), '714.555.0100 x12'); assert.strictEqual(clue.phoneOf('(714) 555-0100'), '(714) 555-0100');
    assert.strictEqual(res.rows[1].state, 'CA'); assert.strictEqual(res.rows[1].email, 'robin.s@example.com');
    assert.strictEqual(res.rows[2].active, false); assert.ok(!('active' in res.rows[0]));
    assert.strictEqual(clue.stateOf('Grade Checker CA'), 'CA'); assert.strictEqual(clue.stateOf('Foreman TX'), 'TX'); assert.strictEqual(clue.stateOf('Operator'), '');
  });
  await ok('people already rated keep their name and rating and gain the details; the rest come in not rated', async () => {
    const before = {}; (await list(admin)).operators.forEach((o) => { before[o.name] = o; });
    assert.strictEqual(before['Sam Example'].rating, 'A'); assert.strictEqual(before['Robin Sample'].rating, 'A');
    const r = await post('operators', admin, { mode: 'import', table: directory });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.import.added, r.body.import.updated, r.body.import.rated], [1, 3, 0]);
    const by = {}; r.body.operators.forEach((o) => { by[o.name] = o; });
    assert.ok(!by['Sam Quincy Example'], 'the middle name did not make a second Sam');
    assert.deepStrictEqual([by['Sam Example'].id, by['Sam Example'].rating, by['Sam Example'].state, by['Sam Example'].phone, by['Sam Example'].title], [before['Sam Example'].id, 'A', 'TX', '(555) 555-0100', 'Blade operator'], 'same person, same rating; state and cell from Clue; the title he was given stays');
    assert.strictEqual(by['Robin Sample'].rating, 'A'); assert.strictEqual(by['Robin Sample'].email, 'robin.s@example.com'); assert.strictEqual(by['Robin Sample'].phone, '(555) 555-0111');
    assert.strictEqual(by['Jo Placeholder'].active, false, 'not Active in Clue');
    assert.deepStrictEqual([by['Lee (Bud) Foreman'].rating, by['Lee (Bud) Foreman'].state, by['Lee (Bud) Foreman'].title], ['', 'TX', 'Foreman'], 'new: not rated');
  });
  await ok('a later export finds the same people by email, whatever the name says', async () => {
    const r = await post('operators', admin, { mode: 'import', rows: [{ name: 'Leland Foreman', email: 'LEE@example.com', title: 'Superintendent', phone: '555-0199' }] });
    assert.deepStrictEqual([r.body.import.added, r.body.import.updated], [0, 1]);
    const lee = r.body.operators.find((o) => o.email === 'lee@example.com');
    assert.strictEqual(lee.name, 'Lee (Bud) Foreman', 'the name on the list stays'); assert.strictEqual(lee.title, 'Foreman', 'and so does the title');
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
