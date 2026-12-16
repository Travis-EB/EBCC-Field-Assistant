// End-to-end checks of copying a project information sheet's contacts into a
// job's hub, and its project details (contractor, job address) onto the project, against in-memory storage. The model call is replaced by a stand-in,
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
const details = {};   // file name -> what the sheet says about the project itself
sheet.readSheet = async (pdf, fileName, note) => {
  calls.push({ fileName, note, bytes: pdf.length, pdf });
  await new Promise((r) => setTimeout(r, 30));
  const a = answers[fileName];
  if (a instanceof Error) throw a;
  return { contacts: sheet.cleanFound(a || []), info: sheet.cleanInfo(details[fileName]) };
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

  console.log('the project\'s own details');
  const C = '26-800-03', D = '26-800-04', F_DONE = '26-800-06';
  const addJob = async (code) => { const d = (await h.records.item('projects', '__shared__').read()).resource; d.data.push({ code, name: 'JOB ' + code }); await h.records.items.upsert(d); };
  const listed = async (code) => (await h.call('projects', hand, {})).body.projects.find((p) => p.code === code);
  const PLACE = { contractor: 'Northgate Builders, Inc.', address: '1200 Commerce Pkwy', city: 'Prosper', state: 'Texas' };
  const WANT = { contractor: 'Northgate Builders, Inc.', address: '1200 Commerce Pkwy', city: 'Prosper', state: 'TX' };
  const four = (i) => i && { contractor: i.contractor, address: i.address, city: i.city, state: i.state };
  await ok('one read takes the contacts and the details, and the project list carries them', async () => {
    await addJob(C);
    const none = (await post('project-contacts', hand, { code: C, mode: 'check' })).body;
    assert.strictEqual(none.info, null); assert.strictEqual(none.files, 0); assert.strictEqual(none.reading, false);
    await put(C, FOLDER, 'Sheet.pdf', await pdfOf(1));
    answers['Sheet.pdf'] = SHEET1; details['Sheet.pdf'] = PLACE;
    const n0 = calls.length;
    const r = await post('project-contacts', hand, { code: C, mode: 'read', name: 'Sheet.pdf' });
    assert.strictEqual(r.body.read.added, 4);
    assert.deepStrictEqual(r.body.info, WANT);
    assert.deepStrictEqual(four((await listed(C)).info), WANT);
    const c = (await post('project-contacts', hand, { code: C, mode: 'check' })).body;
    assert.deepStrictEqual(c.info, WANT); assert.strictEqual(c.files, 1); assert.strictEqual(c.pending.length, 0);
    assert.strictEqual(calls.length, n0 + 1);
  });
  await ok('a newer sheet wins; blanks on it take nothing away; an older one only fills what is missing', async () => {
    const p = {};
    sheet.mergeInfo(p, sheet.cleanInfo({ contractor: 'First GC', address: '1 Old Rd', city: 'Dallas', state: 'TX' }), '2026-02-01T00:00:00.000Z');
    sheet.mergeInfo(p, sheet.cleanInfo({ contractor: 'New GC' }), '2026-03-01T00:00:00.000Z');
    assert.deepStrictEqual(sheet.publicInfo(p), { contractor: 'New GC', address: '1 Old Rd', city: 'Dallas', state: 'TX' });
    sheet.mergeInfo(p, sheet.cleanInfo({ contractor: 'Older GC', address: '9 Older Rd', city: 'Plano', state: 'TX' }), '2026-01-01T00:00:00.000Z');
    assert.deepStrictEqual(sheet.publicInfo(p), { contractor: 'New GC', address: '1 Old Rd', city: 'Dallas', state: 'TX' });
    sheet.mergeInfo(p, sheet.cleanInfo({ address: 'SEC of Main & 1st', city: '', state: '' }), '2026-04-01T00:00:00.000Z');
    assert.deepStrictEqual(sheet.publicInfo(p), { contractor: 'New GC', address: 'SEC of Main & 1st', city: '', state: '' }, 'a new street never sits beside the old city');
  });
  await ok('a sheet read before details were taken is read once more, for the details only', async () => {
    await addJob(D);
    await put(D, FOLDER, 'Old.pdf', await pdfOf(1));
    answers['Old.pdf'] = SHEET1;
    await post('project-contacts', hand, { code: D, mode: 'read', name: 'Old.pdf' });
    // as it was left by the version before: no info mark — and an admin has since removed Dana
    const id = require(path.join(apiDir, 'shared/board.js')).boardId(D);
    const doc = (await h.records.item(id, '__shared__').read()).resource;
    doc.contactSources.forEach((s) => { delete s.info; delete s.infoTries; });
    doc.contacts = doc.contacts.filter((c) => c.name !== 'Dana Whitfield');
    await h.records.items.upsert(doc);
    assert.deepStrictEqual((await post('project-contacts', hand, { code: D, mode: 'check' })).body.pending.map((f) => f.name), ['Old.pdf']);
    // the first try fails: the sheet still counts as read, and its contacts stay as they are
    answers['Old.pdf'] = new Error('the AI took too long to answer');
    const bad = (await post('project-contacts', hand, { code: D, mode: 'read', name: 'Old.pdf' })).body;
    assert.strictEqual(bad.ok, false); assert.ok(/information sheet/.test(bad.error));
    assert.deepStrictEqual(bad.board.contactSources.map((s) => [s.status, s.found]), [['done', 4]]);
    answers['Old.pdf'] = SHEET1; details['Old.pdf'] = PLACE;
    const r = (await post('project-contacts', hand, { code: D, mode: 'read', name: 'Old.pdf' })).body;
    assert.deepStrictEqual(r.read, { name: 'Old.pdf', found: 4, added: 0, updated: 0 });
    assert.deepStrictEqual(r.info, WANT);
    assert.ok(!r.board.contacts.some((c) => c.name === 'Dana Whitfield'), 'somebody an admin removed does not come back');
    assert.strictEqual((await post('project-contacts', hand, { code: D, mode: 'check' })).body.pending.length, 0);
  });
  await ok('that second read is given up on after two failures', async () => {
    const S = (o) => Object.assign({ status: 'done', at: '2026-01-01T00:00:00.000Z', tries: 1 }, o);
    const now = Date.now();
    assert.strictEqual(sheet.isPending(S({}), now), true);
    assert.strictEqual(sheet.isPending(S({ infoTries: 1 }), now), true);
    assert.strictEqual(sheet.isPending(S({ infoTries: 2 }), now), false);
    assert.strictEqual(sheet.isPending(S({ info: true }), now), false);
    assert.strictEqual(sheet.isPending(S({ status: 'reading', kept: true, infoTries: 1, at: new Date(now).toISOString() }), now), false, 'being read now');
    assert.strictEqual(sheet.isPending(S({ status: 'reading', kept: true, infoTries: 1 }), now), true, 'that read died');
  });
  await ok('Earth Basics is never the customer, and the state comes out as two letters', async () => {
    assert.strictEqual(sheet.cleanInfo({ contractor: 'Earth Basics Contracting Corp.' }).contractor, '');
    assert.deepStrictEqual(['Texas', 'CA', 'ca.', 'California', 'T.X.', ''].map((s) => sheet.cleanInfo({ state: s }).state), ['TX', 'CA', 'CA', 'CA', 'TX', '']);
    assert.deepStrictEqual(sheet.cleanInfo(null), { contractor: '', address: '', city: '', state: '' });
    assert.strictEqual(sheet.hasInfo(sheet.cleanInfo('nonsense')), false);
  });
  await ok('the information sheet beats a newer proposal in the same folder, which is read after it', async () => {
    const E = '26-800-05'; await addJob(E);
    await put(E, FOLDER, 'EBCC PROJECT INFORMATION SHEET 1.26.24.pdf', await pdfOf(1));
    await new Promise((r) => setTimeout(r, 15));
    await put(E, FOLDER, 'EBCC PROPOSAL - COMBINED CONTRACT.pdf', await pdfOf(1));
    details['EBCC PROJECT INFORMATION SHEET 1.26.24.pdf'] = { contractor: 'Right GC', address: '', city: '', state: '' };
    details['EBCC PROPOSAL - COMBINED CONTRACT.pdf'] = { contractor: 'Wrong GC', address: '5 Proposal Way', city: 'Dallas', state: 'TX' };
    const names = (await post('project-contacts', hand, { code: E, mode: 'check' })).body.pending.map((f) => f.name);
    assert.deepStrictEqual(names, ['EBCC PROJECT INFORMATION SHEET 1.26.24.pdf', 'EBCC PROPOSAL - COMBINED CONTRACT.pdf']);
    let r; for (const name of names) r = await post('project-contacts', hand, { code: E, mode: 'read', name });
    assert.deepStrictEqual(r.body.info, { contractor: 'Right GC', address: '5 Proposal Way', city: 'Dallas', state: 'TX' });
  });
  // A small workbook, zipped by hand the way Excel lays one out.
  const zipOf = (parts) => {
    const zlib = require('zlib'), local = [], central = []; let at = 0;
    Object.keys(parts).forEach((name) => {
      const n = Buffer.from(name), d = zlib.deflateRawSync(Buffer.from(parts[name]));
      const a = Buffer.alloc(30); a.writeUInt32LE(0x04034b50, 0); a.writeUInt16LE(8, 8); a.writeUInt32LE(d.length, 18); a.writeUInt16LE(n.length, 26);
      const b = Buffer.alloc(46); b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(8, 10); b.writeUInt32LE(d.length, 20); b.writeUInt16LE(n.length, 28); b.writeUInt32LE(at, 42);
      local.push(a, n, d); central.push(b, n); at += 30 + n.length + d.length;
    });
    const c = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(parts).length, 10); e.writeUInt32LE(c.length, 12); e.writeUInt32LE(at, 16);
    return Buffer.concat(local.concat([c, e]));
  };
  const BOOK = zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Old" sheetId="2" state="hidden" r:id="rId2"/><sheet name="Updated" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Project Address</t></si><si><r><t>Avenue G </t></r><r><t xml:space="preserve">&amp; 30th St</t></r></si><si><t/></si><si><t>Contractor:</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"/><row r="14"><c r="A14" s="4" t="s"><v>0</v></c><c r="B14" t="s"><v>1</v></c><c r="C14" s="9"/><c r="F14" t="s"><v>2</v></c></row>' +
      '<row r="30"><c r="A30" t="s"><v>3</v></c><c r="B30" t="str"><f>X1</f><v>Fuller &#38; Sons</v></c><c r="C30" t="e"><v>#REF!</v></c><c r="D30"><v>46146</v></c><c r="E30" t="inlineStr"><is><t>typed in</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>999</v></c></row></sheetData></worksheet>',
  });
  await ok('an Excel sheet comes out as its cells; a hidden sheet, blanks and errors do not', async () => {
    const { xlsxText } = require(path.join(apiDir, 'shared/xlsxText.js'));
    assert.strictEqual(xlsxText(BOOK), 'A14=Project Address | B14=Avenue G & 30th St\nA30=Contractor: | B30=Fuller & Sons | D30=46146 | E30=typed in');
    assert.throws(() => xlsxText(Buffer.from('not a workbook at all, just some text')), /not an Excel file/);
    assert.throws(() => xlsxText(Buffer.alloc(0)), /not an Excel file/);
  });
  await ok('a job whose sheet is an Excel file gets its contacts and details like any other', async () => {
    const F = F_DONE; await addJob(F);
    await put(F, FOLDER, 'EBCC PROJECT INFORMATION SHEET.xlsx', BOOK);
    await put(F, FOLDER, 'old format.xls', Buffer.from('x'));
    answers['EBCC PROJECT INFORMATION SHEET.xlsx'] = SHEET1.slice(0, 1); details['EBCC PROJECT INFORMATION SHEET.xlsx'] = PLACE;
    const c = (await post('project-contacts', hand, { code: F, mode: 'check' })).body;
    assert.deepStrictEqual(c.pending.map((f) => f.name), ['EBCC PROJECT INFORMATION SHEET.xlsx']);
    const r = await post('project-contacts', hand, { code: F, mode: 'read', name: 'EBCC PROJECT INFORMATION SHEET.xlsx' });
    assert.strictEqual(r.body.read.added, 1); assert.deepStrictEqual(r.body.info, WANT);
    assert.ok(calls[calls.length - 1].pdf.equals(BOOK), 'the file goes to the reader untouched');
  });
  await ok('the jobs waiting for a first read are listed, each until its sheet has been read', async () => {
    const G = '26-800-07', H = '26-800-08'; await addJob(G); await addJob(H);
    const waiting = async () => (await post('project-contacts', hand, { mode: 'waiting' })).body.waiting;
    const had = await waiting();
    assert.ok(!had.includes(C) && !had.includes(F_DONE), 'a job with its details is not waiting');
    await put(G, FOLDER, 'EBCC PROJECT INFORMATION SHEET.pdf', await pdfOf(1));
    await put(H, FOLDER, 'EBCC PROPOSAL.pdf', await pdfOf(1));
    await put(H, 'Plans', 'Project Information Sheet.pdf', await pdfOf(1));
    const n0 = calls.length;
    const now = await waiting();
    assert.ok(now.includes(G)); assert.ok(!now.includes(H), 'a proposal, or a sheet in another folder, is not a reason to read');
    assert.strictEqual(calls.length, n0, 'asking reads nothing');
    answers['EBCC PROJECT INFORMATION SHEET.pdf'] = []; details['EBCC PROJECT INFORMATION SHEET.pdf'] = { contractor: 'Only A Name' };
    await post('project-contacts', hand, { code: G, mode: 'read', name: 'EBCC PROJECT INFORMATION SHEET.pdf' });
    assert.ok(!(await waiting()).includes(G), 'read once, even when it left something out');
    delete process.env.ANTHROPIC_API_KEY;
    assert.deepStrictEqual(await waiting(), []);
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  });
  await ok('the request asks for both, and the answer is taken apart the same way', async () => {
    assert.deepStrictEqual(sheet.SCHEMA.required, ['project', 'contacts']);
    const real = global.fetch; let sent = null;
    delete require.cache[require.resolve(path.join(apiDir, 'shared/sheetContacts.js'))];
    const fresh = require(path.join(apiDir, 'shared/sheetContacts.js'));
    global.fetch = async (u, o) => { sent = JSON.parse(o.body); return { status: 200, ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ project: PLACE, contacts: SHEET1 }) }] }) }; };
    try {
      const got = await fresh.readSheet(Buffer.from('%PDF'), 'Sheet.pdf', '', Date.now() + 20000);
      assert.deepStrictEqual(got.info, WANT); assert.strictEqual(got.contacts.length, 4);
      assert.ok(/Never Earth Basics itself/.test(sent.system));
      assert.strictEqual(sent.messages[0].content[0].type, 'document');
      await fresh.readSheet(BOOK, 'Sheet.xlsx', '', Date.now() + 20000);
      assert.strictEqual(sent.messages[0].content[0].type, 'text');
      assert.ok(/B14=Avenue G & 30th St/.test(sent.messages[0].content[0].text));
    } finally { global.fetch = real; }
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
