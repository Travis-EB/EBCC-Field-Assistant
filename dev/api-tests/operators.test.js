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
