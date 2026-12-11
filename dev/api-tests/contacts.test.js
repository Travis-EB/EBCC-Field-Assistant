// End-to-end checks of copying a project information sheet's contacts into a
// job's hub, against in-memory storage. The model call is replaced by a stand-in,
// so this spends nothing.
// Run: node dev/api-tests/contacts.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const sheet = require(path.join(apiDir, 'shared/sheetContacts.js'));
const { PDFDocument } = require(path.join(apiDir, 'node_modules/@cantoo/pdf-lib'));

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const A = '26-800-01', B = '26-800-02';
const FOLDER = 'Project Information';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (fn, user, body) => h.call(fn, user, { method: 'POST', body });
const pdfOf = async (pages) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage([300, 300]); return Buffer.from(await d.save()); };
const put = (code, folder, name, buf) => h.jobBooks.getBlockBlobClient(code + '/' + (folder ? folder + '/' : '') + name).uploadData(buf, {});
const board = async (code) => (await h.call('project-board', hand, { query: { code } })).body.board;
const pick = (c) => ({ role: c.role, name: c.name, company: c.company, phone: c.phone, email: c.email, note: c.note });

// ---- the stand-in for the model ----
const calls = [];
const answers = {};   // file name -> contacts | Error
sheet.readSheet = async (pdf, fileName, note) => {
  calls.push({ fileName, note, bytes: pdf.length, pdf });
  await new Promise((r) => setTimeout(r, 30));
  const a = answers[fileName];
  if (a instanceof Error) throw a;
  return sheet.cleanFound(a || []);
};
const SHEET1 = [
  { role: 'GC Superintendent', name: 'Dana Whitfield', company: 'Northgate Builders', phone: '(214) 555-0142', email: 'DWhitfield@northgate.example', note: 'Office 214-555-0100 · 400 Commerce St, Dallas TX' },
  { role: 'GC Project Manager', name: 'Luis Ortega', company: 'Northgate Builders', phone: '214-555-0177', email: 'lortega@northgate.example', note: '' },
  { role: 'Civil Engineer', name: 'Priya Nair', company: 'Halff Example Engineering', phone: '', email: 'pnair@halff.example', note: '' },
  { role: 'Testing Lab', name: '', company: 'Lone Star Testing', phone: '972-555-0190', email: '', note: 'Call a day ahead' },
];

(async () => {
  for (const u of [admin, hand]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: A, name: 'JOB A', active: true }, { code: B, name: 'JOB B' }] });
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  await put(A, FOLDER, 'Project Info Sheet.pdf', await pdfOf(2));
  await put(A, FOLDER, 'site photo.jpg', Buffer.from('jpg'));
  await put(A, 'Plans', 'Grading Plan.pdf', await pdfOf(1));
  await put(A, '', 'Loose.pdf', await pdfOf(1));
  answers['Project Info Sheet.pdf'] = SHEET1;

  console.log('finding the sheet');
  await ok('only PDFs in the Project Information folder are waiting; checking reads nothing', async () => {
    const r = await post('project-contacts', hand, { code: A, mode: 'check' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.pending.map((f) => f.name), ['Project Info Sheet.pdf']);
    assert.strictEqual(calls.length, 0);
    assert.strictEqual((await post('project-contacts', hand, { code: B, mode: 'check' })).body.pending.length, 0);
  });
  await ok('a file somewhere else in the job book, or a job that does not exist, is refused', async () => {
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'read', name: 'Grading Plan.pdf' })).status, 404);
    assert.strictEqual((await post('project-contacts', hand, { code: '99-000-00', mode: 'check' })).status, 404);
    assert.strictEqual(calls.length, 0);
  });

  console.log('reading it');
  await ok('anyone opening the job gets the sheet read: every contact lands in the hub', async () => {
    const r = await post('project-contacts', hand, { code: A, mode: 'read', name: 'Project Info Sheet.pdf' });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.read, { name: 'Project Info Sheet.pdf', found: 4, added: 4, updated: 0 });
    assert.strictEqual(r.body.pending, 0);
    const cs = r.body.board.contacts;
    assert.deepStrictEqual(cs.map(pick), SHEET1.map((c) => Object.assign({}, c, { email: c.email.toLowerCase() })));
    assert.ok(cs.every((c) => c.id && c.src === 'sheet'));
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].note, '', 'a short sheet goes whole');
    const b = await board(A);
    assert.strictEqual(b.contacts.length, 4);
    assert.deepStrictEqual(b.contactSources.map((s) => [s.name, s.status, s.found, s.added, s.by]), [['Project Info Sheet.pdf', 'done', 4, 4, 'Field Hand']]);
  });
  await ok('it is read once: nothing is waiting afterwards and asking again costs nothing', async () => {
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.length, 0);
    const r = await post('project-contacts', hand, { code: A, mode: 'read', name: 'Project Info Sheet.pdf' });
    assert.strictEqual(r.body.read, null);
    assert.strictEqual(r.body.board.contacts.length, 4);
    assert.strictEqual(calls.length, 1);
  });
  await ok('only an admin can have a file read again', async () => {
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'read', name: 'Project Info Sheet.pdf', force: true })).status, 403);
    const r = await post('project-contacts', admin, { code: A, mode: 'read', name: 'Project Info Sheet.pdf', force: true });
    assert.deepStrictEqual(r.body.read, { name: 'Project Info Sheet.pdf', found: 4, added: 0, updated: 0 }, 'the same sheet twice adds nobody twice');
    assert.strictEqual(r.body.board.contacts.length, 4);
    assert.strictEqual(calls.length, 2);
  });

  console.log('what people typed is theirs');
  await ok('a save from a form opened before the read keeps what the read added', async () => {
    await put(B, FOLDER, 'Info.pdf', await pdfOf(1));
    answers['Info.pdf'] = SHEET1.slice(0, 2);
    // the admin opens the form on an empty list, types one contact…
    const typed = { id: '', role: 'Trucking', name: 'Dispatch', company: 'Durango Example Trucking', phone: '972-555-0188', email: '', note: '' };
    // …meanwhile the sheet is read…
    await post('project-contacts', hand, { code: B, mode: 'read', name: 'Info.pdf' });
    // …then the admin saves.
    const r = await post('project-board', admin, { mode: 'setContacts', code: B, contacts: [typed], base: [] });
    assert.deepStrictEqual(r.body.board.contacts.map((c) => c.name).sort(), ['Dana Whitfield', 'Dispatch', 'Luis Ortega']);
    // a save that lists what the form showed, minus one: that one is gone, as asked
    const shown = r.body.board.contacts;
    const r2 = await post('project-board', admin, { mode: 'setContacts', code: B, contacts: shown.filter((c) => c.name !== 'Luis Ortega'), base: shown.map((c) => c.id) });
    assert.deepStrictEqual(r2.body.board.contacts.map((c) => c.name).sort(), ['Dana Whitfield', 'Dispatch']);
    // an app that has not updated sends no base: it replaces the list, as it always did
    const r3 = await post('project-board', admin, { mode: 'setContacts', code: B, contacts: r2.body.board.contacts.slice(0, 1) });
    assert.strictEqual(r3.body.board.contacts.length, 1);
  });
  await ok('a revised sheet updates the contacts it put there, fills blanks on typed ones, and never overwrites an admin', async () => {
    const cur = (await board(A)).contacts;
    // the admin corrects Luis's phone by hand, and types in a contact the sheet also lists (no phone yet)
    const edited = cur.map((c) => (c.name === 'Luis Ortega' ? Object.assign({}, c, { phone: '214-555-9999' }) : c))
      .concat([{ id: '', role: '', name: 'Sam Reyes', company: '', phone: '', email: '', note: 'met on the site walk' }]);
    const saved = (await post('project-board', admin, { mode: 'setContacts', code: A, contacts: edited, base: cur.map((c) => c.id) })).body.board.contacts;
    assert.ok(!saved.find((c) => c.name === 'Luis Ortega').src, 'changed by hand: no longer the sheet\'s');
    assert.strictEqual(saved.find((c) => c.name === 'Dana Whitfield').src, 'sheet', 'untouched: still the sheet\'s');
    await put(A, FOLDER, 'Project Info Sheet rev2.pdf', await pdfOf(3));
    answers['Project Info Sheet rev2.pdf'] = [
      Object.assign({}, SHEET1[0], { phone: '(214) 555-0143' }),               // Dana has a new number
      Object.assign({}, SHEET1[1], { phone: '214-555-0177', note: 'Day shift' }), // Luis: the sheet still has the old number
      { role: 'Surveyor', name: 'Sam Reyes', company: 'Reyes Survey', phone: '817-555-0111', email: 'sam@reyes.example', note: 'ignored: typed note stays' },
      { role: 'Owner', name: 'Ava Brooks', company: 'Terrell Example Logistics', phone: '469-555-0123', email: '', note: '' },
    ];
    const r = await post('project-contacts', hand, { code: A, mode: 'read', name: 'Project Info Sheet rev2.pdf' });
    assert.deepStrictEqual(r.body.read, { name: 'Project Info Sheet rev2.pdf', found: 4, added: 1, updated: 3 });
    const by = {}; r.body.board.contacts.forEach((c) => { by[c.name || c.company] = c; });
    assert.strictEqual(by['Dana Whitfield'].phone, '(214) 555-0143');
    assert.strictEqual(by['Luis Ortega'].phone, '214-555-9999', 'the admin\'s number stays');
    assert.strictEqual(by['Luis Ortega'].note, 'Day shift', 'a blank is filled');
    assert.deepStrictEqual(pick(by['Sam Reyes']), { role: 'Surveyor', name: 'Sam Reyes', company: 'Reyes Survey', phone: '817-555-0111', email: 'sam@reyes.example', note: 'met on the site walk' });
    assert.strictEqual(by['Ava Brooks'].src, 'sheet');
    assert.ok(by['Lone Star Testing'], 'someone the new sheet leaves out is not removed');
    assert.strictEqual(r.body.board.contacts.length, 6);
  });

  console.log('when a read goes wrong');
  await ok('a failed read is tried once more by itself, then left for an admin', async () => {
    await put(A, FOLDER, 'Scan.pdf', await pdfOf(1));
    answers['Scan.pdf'] = new Error('the AI took too long to answer');
    const n0 = calls.length;
    const r1 = await post('project-contacts', hand, { code: A, mode: 'read', name: 'Scan.pdf' });
    assert.strictEqual(r1.status, 200); assert.strictEqual(r1.body.ok, false);
    assert.ok(/took too long/.test(r1.body.error));
    assert.strictEqual(r1.body.board.contacts.length, 6, 'nothing is lost');
    assert.deepStrictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.map((f) => f.name), ['Scan.pdf']);
    await post('project-contacts', hand, { code: A, mode: 'read', name: 'Scan.pdf' });
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.length, 0);
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'read', name: 'Scan.pdf' })).body.read, null);
    assert.strictEqual(calls.length, n0 + 2);
    answers['Scan.pdf'] = [{ role: 'Inspector', name: 'Jo Lin', company: 'City of Example', phone: '972-555-0101', email: '', note: '' }];
    const r = await post('project-contacts', admin, { code: A, mode: 'read', name: 'Scan.pdf', force: true });
    assert.deepStrictEqual(r.body.read, { name: 'Scan.pdf', found: 1, added: 1, updated: 0 });
    const src = (await post('project-contacts', hand, { code: A, mode: 'check' })).body.sources.find((s) => s.name === 'Scan.pdf');
    assert.strictEqual(src.status, 'done'); assert.strictEqual(src.error, '');
  });
  await ok('two people opening the tab at the same moment pay for one read', async () => {
    await put(A, FOLDER, 'Subs.pdf', await pdfOf(1));
    answers['Subs.pdf'] = [{ role: 'Lime', name: 'Carla Reyes', company: 'Example Lime Co', phone: '817-555-0199', email: '', note: '' }];
    const n0 = calls.length;
    const [x, y] = await Promise.all([
      post('project-contacts', hand, { code: A, mode: 'read', name: 'Subs.pdf' }),
      post('project-contacts', admin, { code: A, mode: 'read', name: 'Subs.pdf' }),
    ]);
    assert.strictEqual(calls.length, n0 + 1);
    assert.strictEqual([x, y].filter((r) => r.body.read).length, 1);
    assert.strictEqual((await board(A)).contacts.filter((c) => c.name === 'Carla Reyes').length, 1);
  });
  await ok('only the first pages of a long document are sent', async () => {
    await put(A, FOLDER, 'Whole Spec Book.pdf', await pdfOf(14));
    answers['Whole Spec Book.pdf'] = [];
    const r = await post('project-contacts', hand, { code: A, mode: 'read', name: 'Whole Spec Book.pdf' });
    assert.deepStrictEqual(r.body.read, { name: 'Whole Spec Book.pdf', found: 0, added: 0, updated: 0 });
    const c = calls[calls.length - 1];
    assert.strictEqual(c.note, 'These are its first 10 of 14 pages.');
    assert.strictEqual((await PDFDocument.load(c.pdf)).getPageCount(), 10);
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.length, 0, 'a file with no contacts is not read again');
  });
  await ok('with no API key nothing is offered and nothing is read', async () => {
    await put(A, FOLDER, 'Later.pdf', await pdfOf(1));
    delete process.env.ANTHROPIC_API_KEY;
    const n0 = calls.length;
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.length, 0);
    assert.strictEqual((await post('project-contacts', hand, { code: A, mode: 'read', name: 'Later.pdf' })).status, 503);
    assert.strictEqual(calls.length, n0);
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    assert.deepStrictEqual((await post('project-contacts', hand, { code: A, mode: 'check' })).body.pending.map((f) => f.name), ['Later.pdf']);
  });

  console.log('what the model sends is cut to fit');
  await ok('bad emails and phones are dropped, nameless entries skipped, long text cut', async () => {
    const out = sheet.cleanFound([
      { role: 'x'.repeat(90), name: '  Al   Kim ', company: 'ACME', phone: 'call the office', email: 'not an email', note: 'n'.repeat(900) },
      { role: 'Owner', name: '', company: '', phone: '555-0100', email: 'a@b.example', note: '' },
      null, 'text',
      { name: 'Bo', email: ' Bo@Example.COM ' },
    ]);
    assert.strictEqual(out.length, 2);
    assert.deepStrictEqual([out[0].name, out[0].phone, out[0].email, out[0].role.length, out[0].note.length], ['Al Kim', '', '', 40, 300]);
    assert.deepStrictEqual(pick(out[1]), { role: '', name: 'Bo', company: '', phone: '', email: 'bo@example.com', note: '' });
  });
  await ok('the same person is recognised across spellings of the company, and two people at one office number stay two', async () => {
    assert.ok(sheet.sameContact({ name: 'Dana Whitfield', company: 'Northgate Builders, Inc.' }, { name: 'dana  whitfield', company: 'Northgate Builders' }));
    assert.ok(!sheet.sameContact({ name: 'Dana Whitfield', company: 'Northgate' }, { name: 'Dana Whitfield', company: 'Halff' }));
    assert.ok(!sheet.sameContact({ name: 'A One', phone: '214-555-0100', email: 'office@x.example' }, { name: 'B Two', phone: '214-555-0100', email: 'office@x.example' }));
    assert.ok(sheet.sameContact({ name: '', company: 'Lone Star Testing' }, { name: '', company: 'lone star testing' }));
    assert.ok(!sheet.sameContact({ name: '', company: 'Lone Star Testing' }, { name: 'Jo Lin', company: 'Lone Star Testing' }));
  });

  console.log(process.exitCode ? '\nFAILED' : '\nall ' + passed + ' passed');
})();
