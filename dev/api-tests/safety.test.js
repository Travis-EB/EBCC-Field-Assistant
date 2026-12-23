// End-to-end checks of the safety-record plumbing against in-memory storage.
// Run: node dev/api-tests/safety.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const safety = require(path.join(apiDir, 'shared/safety.js'));

const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 ' + 'x'.repeat(300)).toString('base64');
const buf = (s) => Buffer.from('%PDF ' + s + ' '.repeat(120));
const admin = { id: 'u-admin', email: 'travis@earthbasics.net', name: 'Travis Pecoy', role: 'admin' };
const nick = { id: 'u-nick', email: 'ncowles@earthbasics.net', name: 'Nick Cowles', role: 'user' };
const tony = { id: 'u-tony', email: 'tony@earthbasics.net', name: 'Tony Blood', role: 'user' };
const CODE = '26-027-03';
let passed = 0, failed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { failed++; console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

(async () => {
  // ---------- seed ----------
  for (const u of [admin, nick, tony]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', data: [{ code: CODE, name: 'STREAM HYDE RANCH - PRIVATE' }, { code: '26-292-03', name: 'PROSPER RETAIL' }] });
  const irA = { id: 'ir_aaaaaaaa1111', projectCode: CODE, projectName: 'STREAM HYDE RANCH - PRIVATE', date: '2026-10-30', time: '09:10', type: 'Near Miss', reporter: 'Nick Cowles', desc: 'a', createdAt: '2026-10-30T14:10:00Z', submittedAt: '2026-10-30T14:20:00Z', updatedAt: '2026-10-30T14:21:00Z', pdfBlob: 'u-nick/incident-26-027-03-2026-10-30-1761834000000.pdf', sent: true, sentTs: '2026-10-30T14:21:00Z' };
  const irB = { id: 'ir_bbbbbbbb2222', projectCode: 'OFFSITE', projectName: 'Off-site (not on a project)', offsite: true, date: '2026-11-12', time: '15:00', type: 'Vehicle / Equipment', reporter: 'Nick Cowles', desc: 'b', createdAt: '2026-11-12T21:00:00Z', submittedAt: '2026-11-12T21:05:00Z', updatedAt: '2026-11-12T21:06:00Z', pdfBlob: 'u-nick/incident-OFFSITE-2026-11-12-1762981500000.pdf', sent: true, sentTs: '2026-11-12T21:06:00Z' };
  const irC = { id: 'ir_cccccccc3333', projectCode: CODE, projectName: 'STREAM HYDE RANCH - PRIVATE', date: '2026-11-05', time: '07:45', type: 'Injury', reporter: 'Tony Blood', desc: 'c', createdAt: '2026-11-05T13:45:00Z', submittedAt: '2026-11-05T13:50:00Z', updatedAt: '2026-11-05T13:51:00Z', pdfBlob: 'u-tony/incident-26-027-03-2026-11-05-1762350600000.pdf', sent: true, sentTs: '2026-11-05T13:51:00Z',
    updates: [{ id: 'u_1', ts: '2026-11-06T10:00:00Z', by: 'Amber Keller', byEmail: 'amber@earthbasics.net', text: 'Seen by doctor.' }] };
  await h.records.items.upsert({ id: 'u-nick:incident_reports', ownerId: 'u-nick', ownerEmail: nick.email, type: 'incident_reports', data: [irA, irB], updatedAt: '2026-11-12T21:06:00Z' });
  await h.records.items.upsert({ id: 'u-tony:incident_reports', ownerId: 'u-tony', ownerEmail: tony.email, type: 'incident_reports', data: [irC], updatedAt: '2026-11-05T13:51:00Z' });
  for (const r of [irA, irB, irC]) await h.ewt.getBlockBlobClient(r.pdfBlob).uploadData(buf(r.id), {});
  await h.jobBooks.getBlockBlobClient(CODE + '/Safety/' + safety.legacyIncidentFileName(irA.date, irA.type, irA.id)).uploadData(buf('A'), {});
  await h.jobBooks.getBlockBlobClient(CODE + '/Safety/' + safety.legacyIncidentFileName(irC.date, irC.type, irC.id)).uploadData(buf('C'), {});
  // The orphan: Nick's Dec 2 report — PDF archived twice over, no record on the account.
  const ORPH_ID = 'ir_mip2x9q0ab7z1';
  const ORPH_BLOB = 'u-nick/incident-26-027-03-2026-12-02-1796261713000.pdf';
  await h.ewt.getBlockBlobClient(ORPH_BLOB).uploadData(buf('orphan'), {});
  await h.ewt.getBlockBlobClient('u-nick/incident-26-027-03-2026-12-02-1796261713000-1.jpg').uploadData(buf('photo'), {});
  const ORPH_FILE = safety.legacyIncidentFileName('2026-12-02', 'Vehicle / Equipment', ORPH_ID);
  await h.jobBooks.getBlockBlobClient(CODE + '/Safety/' + ORPH_FILE).uploadData(buf('orphan'), {});
  await h.jobBooks.getBlockBlobClient(CODE + '/Safety/SSSP - Hyde Ranch.pdf').uploadData(buf('sssp'), {});
  await h.jobBooks.getBlockBlobClient(CODE + '/Safety/JHA 2026-09-01 - Tony Blood.pdf').uploadData(buf('old jha'), {});   // record long gone
  await h.jobBooks.getBlockBlobClient(CODE + '/Plans/site.pdf').uploadData(buf('plan'), {});

  console.log('before numbering');
  await ok('Active Jobs shows the orphan PDF, the aged-off JHA and the SSSP; reports get numbers oldest first', async () => {
    const r = await h.call('project-records', tony, { query: { code: CODE } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.incidents.map((x) => x.number + ' ' + x.date), ['IR-26-002 2026-11-05', 'IR-26-001 2026-10-30']);
    assert.deepStrictEqual(r.body.archived.map((x) => x.kind + ' ' + x.date), ['incident 2026-12-02', 'jha 2026-09-01']);
    assert.strictEqual(r.body.archived[0].type, 'Vehicle _ Equipment');
    assert.ok(/^https:\/\/fake\/job-books\//.test(r.body.archived[0].pdfUrl));
    assert.deepStrictEqual(r.body.sssp.map((x) => x.name), ['SSSP - Hyde Ranch.pdf']);
    assert.strictEqual(r.body.incidents[0].updates.length, 1);
  });
  await ok('registry numbered all three (off-site shares the sequence) and wrote numbers onto both accounts', async () => {
    const reg = (await h.records.item('incident-registry', '__meta__').read()).resource;
    assert.deepStrictEqual(reg.byId, { ir_aaaaaaaa1111: 'IR-26-001', ir_cccccccc3333: 'IR-26-002', ir_bbbbbbbb2222: 'IR-26-003' });
    const n = (await h.records.item('u-nick:incident_reports', 'u-nick').read()).resource;
    assert.deepStrictEqual(n.data.map((x) => x.number), ['IR-26-001', 'IR-26-003']);
    assert.ok(n.data[0].updatedAt > '2026-12-01', 'updatedAt bumped so phones adopt the number');
    const t = (await h.records.item('u-tony:incident_reports', 'u-tony').read()).resource;
    assert.strictEqual(t.data[0].number, 'IR-26-002');
    assert.strictEqual(t.data[0].updates.length, 1, 'follow-up log untouched');
    assert.strictEqual(t.data[0].desc, 'c');
  });
  await ok('Job Book copies took the numbered names; the orphan kept its old name', async () => {
    const names = h.jobBooks._names().filter((x) => x.includes('/Safety/Incident'));
    assert.deepStrictEqual(names, [
      CODE + '/Safety/Incident 2026-10-30 - IR-26-001 - Near Miss.pdf',
      CODE + '/Safety/Incident 2026-11-05 - IR-26-002 - Injury.pdf',
      CODE + '/Safety/' + ORPH_FILE,
    ]);
  });
  await ok('Manage Users (archive=1) lists the orphan under Nick, not his recorded reports or the photo', async () => {
    const r = await h.call('records', admin, { query: { userId: 'u-nick', archive: '1' } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.archive.incidents.map((x) => x.name), ['incident-26-027-03-2026-12-02-1796261713000.pdf']);
    assert.strictEqual(r.body.archive.incidents[0].projectName, 'STREAM HYDE RANCH - PRIVATE');
    assert.strictEqual(r.body.archive.jha.length + r.body.archive.talks.length, 0);
    assert.deepStrictEqual(r.body.records.incident_reports.data.map((x) => x.number), ['IR-26-001', 'IR-26-003']);
    const plain = await h.call('records', nick, { query: {} });
    assert.strictEqual(plain.body.archive, undefined, 'the phone sync call does not pay for the listing');
  });
  await ok('a non-admin cannot read someone else', async () => {
    const r = await h.call('records', tony, { query: { userId: 'u-nick', archive: '1' } });
    assert.strictEqual(r.status, 403);
  });

  console.log("Nick's phone finally syncs");
  const orphanRec = { id: ORPH_ID, projectCode: CODE, projectName: 'STREAM HYDE RANCH - PRIVATE', date: '2026-12-02', time: '18:40', type: 'Vehicle / Equipment', types: ['Vehicle / Equipment'], reporter: 'Nick Cowles',
    involved: 'Operator A, Operator B', location: 'North pad', desc: 'Operator saw a spark in the engine compartment', action: 'Equipment shut down', photos: [{ thumb: 'data:image/jpeg;base64,AAAA' }],
    createdAt: '2026-12-03T01:20:00Z', submittedAt: '2026-12-03T01:35:13Z', updatedAt: '2026-12-03T01:35:20Z', sent: true, sentTs: '2026-12-03T01:35:20Z', pdfBlob: ORPH_BLOB, emailedTo: ['chris@earthbasics.net', 'amber@earthbasics.net'] };
  await ok('the push lands the report with the next number, and the phone gets the numbers back', async () => {
    const phone = [Object.assign({}, irA), Object.assign({}, irB), orphanRec].map((r) => { const c = JSON.parse(JSON.stringify(r)); delete c.number; return c; });
    const r = await h.call('records', nick, { method: 'POST', body: { type: 'incident_reports', data: phone } });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.data.map((x) => x.id + ' ' + x.number), ['ir_aaaaaaaa1111 IR-26-001', 'ir_bbbbbbbb2222 IR-26-003', ORPH_ID + ' IR-26-004']);
    const doc = (await h.records.item('u-nick:incident_reports', 'u-nick').read()).resource;
    assert.strictEqual(doc.data.length, 3);
    assert.strictEqual(doc.data[2].desc, 'Operator saw a spark in the engine compartment');
  });
  await ok('its Job Book copy is renamed and it stops showing as an orphan anywhere', async () => {
    assert.ok(h.jobBooks._blobs.has(CODE + '/Safety/Incident 2026-12-02 - IR-26-004 - Vehicle _ Equipment.pdf'));
    assert.ok(!h.jobBooks._blobs.has(CODE + '/Safety/' + ORPH_FILE));
    const pr = await h.call('project-records', admin, { query: { code: CODE } });
    assert.deepStrictEqual(pr.body.incidents.map((x) => x.number), ['IR-26-004', 'IR-26-002', 'IR-26-001']);
    assert.deepStrictEqual(pr.body.archived.map((x) => x.kind), ['jha']);
    const mu = await h.call('records', admin, { query: { userId: 'u-nick', archive: '1' } });
    assert.strictEqual(mu.body.archive.incidents.length, 0);
  });
  await ok('an admin can now add to its follow-up log', async () => {
    const r = await h.call('incident-update', admin, { method: 'POST', body: { reportId: ORPH_ID, ownerId: 'u-nick', text: 'Follow-up entry.' } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.updates.length, 1);
  });
  await ok('a later push from the phone cannot change the number, the write-up or the log', async () => {
    // dated ahead of the server's clock, so it is the freeze that stops it and not merely an older updatedAt
    const tampered = Object.assign({}, orphanRec, { number: 'IR-26-999', desc: 'edited', updatedAt: new Date(Date.now() + 30 * 86400000).toISOString(), updates: [] });
    const r = await h.call('records', nick, { method: 'POST', body: { type: 'incident_reports', data: [tampered] } });
    const x = r.body.data.find((d) => d.id === ORPH_ID);
    assert.strictEqual(x.number, 'IR-26-004');
    assert.strictEqual(x.desc, 'Operator saw a spark in the engine compartment');
    assert.strictEqual(x.updates.length, 1);
    assert.strictEqual(r.body.data.length, 3, 'reports missing from the push are kept');
  });

  console.log('new reports: the send files the record');
  const NEW_ID = 'ir_newreport0001';
  const newRec = { id: NEW_ID, projectCode: CODE, projectName: 'STREAM HYDE RANCH - PRIVATE', date: '2026-12-04', time: '10:00', type: 'Property Damage', types: ['Property Damage'], reporter: 'Tony Blood', desc: 'Backed into a fence', createdAt: '2026-12-04T16:00:00Z', submittedAt: '2026-12-04T16:05:00Z', updatedAt: '2026-12-04T16:05:00Z', status: 'submitted' };
  await ok('the number is handed out before the PDF is built, and is stable', async () => {
    const a = await h.call('send-incident', tony, { method: 'POST', body: { mode: 'number', summary: { reportId: NEW_ID, date: '2026-12-04', time: '10:00' } } });
    const b = await h.call('send-incident', tony, { method: 'POST', body: { mode: 'number', summary: { reportId: NEW_ID, date: '2026-12-04' } } });
    assert.strictEqual(a.body.number, 'IR-26-005');
    assert.strictEqual(b.body.number, 'IR-26-005');
    const bad = await h.call('send-incident', tony, { method: 'POST', body: { mode: 'number', summary: { reportId: '../x' } } });
    assert.strictEqual(bad.status, 400);
  });
  await ok('send-incident with the record attached: on the account without any sync, numbered, emailed, filed in the Job Book', async () => {
    const before = (await h.records.item('u-tony:incident_reports', 'u-tony').read()).resource.data.length;
    const r = await h.call('send-incident', tony, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'Incident.pdf', pdf: PDF,
      summary: { reportId: NEW_ID, date: '2026-12-04', projectCode: CODE, projectName: 'x', type: 'Property Damage' }, record: Object.assign({}, newRec, { number: 'IR-26-005' }) } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.onAccount, true);
    assert.strictEqual(r.body.number, 'IR-26-005');
    assert.strictEqual(r.body.sent, true);
    const doc = (await h.records.item('u-tony:incident_reports', 'u-tony').read()).resource;
    assert.strictEqual(doc.data.length, before + 1);
    const x = doc.data.find((d) => d.id === NEW_ID);
    assert.strictEqual(x.desc, 'Backed into a fence');
    assert.strictEqual(x.number, 'IR-26-005');
    assert.strictEqual(x.pdfBlob, r.body.pdfBlob);
    assert.strictEqual(x.status, undefined);
    assert.ok(h.jobBooks._blobs.has(CODE + '/Safety/Incident 2026-12-04 - IR-26-005 - Property Damage.pdf'));
    assert.deepStrictEqual(h.mails[h.mails.length - 1].recipients, ['chris@earthbasics.net', 'amber@earthbasics.net']);
  });
  await ok('an older app (no record attached) behaves exactly as before: nothing filed until the phone syncs', async () => {
    await new Promise((r) => setTimeout(r, 15));   // real sends are never in the same millisecond
    const r = await h.call('send-incident', tony, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'Incident.pdf', pdf: PDF,
      summary: { reportId: 'ir_oldshell00001', date: '2026-12-04', projectCode: CODE, projectName: 'x', type: 'Near Miss' } } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.onAccount, false);
    assert.ok(r.body.archived);
  });
  await ok('an admin re-issuing someone else\'s report cannot plant a record, and the report is stamped on the owner', async () => {
    const miss = await h.call('send-incident', admin, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'I.pdf', pdf: PDF, ownerId: 'u-nick',
      summary: { reportId: 'ir_notthere00000', date: '2026-12-04', projectCode: CODE, type: 'Injury' }, record: { id: 'ir_notthere00000', desc: 'planted' } } });
    assert.strictEqual(miss.status, 404);
    const r = await h.call('send-incident', admin, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'I.pdf', pdf: PDF, ownerId: 'u-nick',
      summary: { reportId: ORPH_ID, date: '2026-12-02', projectCode: CODE, type: 'Vehicle / Equipment' }, record: Object.assign({}, orphanRec, { desc: 'planted' }) } });
    assert.strictEqual(r.status, 200);
    const x = (await h.records.item('u-nick:incident_reports', 'u-nick').read()).resource.data.find((d) => d.id === ORPH_ID);
    assert.strictEqual(x.desc, 'Operator saw a spark in the engine compartment');
    assert.ok(x.pdfBlob.startsWith('u-nick/'));
    assert.strictEqual(x.updates.length, 1);
    assert.strictEqual(h.jobBooks._names().filter((n) => n.includes('IR-26-004')).length, 1, 're-issue replaces the copy, no duplicate');
  });
  await ok('two reports numbered at the same instant get different numbers', async () => {
    const [a, b] = await Promise.all([
      h.call('send-incident', tony, { method: 'POST', body: { mode: 'number', summary: { reportId: 'ir_raceaaaaaaa1', date: '2026-12-05' } } }),
      h.call('send-incident', nick, { method: 'POST', body: { mode: 'number', summary: { reportId: 'ir_racebbbbbbb2', date: '2026-12-05' } } }),
    ]);
    assert.notStrictEqual(a.body.number, b.body.number);
    assert.deepStrictEqual([a.body.number, b.body.number].sort(), ['IR-26-007', 'IR-26-008']);
    const y = await h.call('send-incident', tony, { method: 'POST', body: { mode: 'number', summary: { reportId: 'ir_nextyear00001', date: '2027-01-02' } } });
    assert.strictEqual(y.body.number, 'IR-27-001', 'the count restarts each year');
  });

  console.log('JHA and tailgate talk');
  const jha = { id: 'jha_1', projectCode: CODE, projectName: 'STREAM HYDE RANCH - PRIVATE', date: '2026-12-03', preparedBy: 'Tony Blood', contractor: 'EBCC', description: 'Mass grading',
    hazards: { dust: true }, steps: [{ step: 'cut', hazard: 'h', control: 'c' }], signoffs: [{ name: 'A', sig: 'data:image/png;base64,AAAA', injured: 'no' }], createdAt: '2026-12-03T12:00:00Z', updatedAt: '2026-12-03T13:00:00Z' };
  await ok('send-jha files the JHA on an account that has never synced one', async () => {
    const r = await h.call('send-jha', tony, { method: 'POST', body: { subject: 's', text: 't', recipients: ['x@earthbasics.net'], fileName: 'JHA.pdf', pdf: PDF,
      summary: { jhaId: 'jha_1', date: '2026-12-03', projectCode: CODE, projectName: 'x' }, record: jha } });
    assert.strictEqual(r.body.onAccount, true);
    const doc = (await h.records.item('u-tony:jha_records', 'u-tony').read()).resource;
    assert.strictEqual(doc.data.length, 1);
    assert.strictEqual(doc.data[0].signoffs[0].sig, 'data:image/png;base64,AAAA');
    assert.strictEqual(doc.data[0].sent, true);
    assert.deepStrictEqual(doc.data[0].emailedTo, ['x@earthbasics.net']);
    assert.ok(h.jobBooks._blobs.has(CODE + '/Safety/JHA 2026-12-03 - Tony Blood.pdf'));
  });
  await ok('a later copy saved with nobody picked keeps "emailed to", and takes the newer signatures', async () => {
    // The first send stamped the stored copy with the server's clock, so "later" has to be
    // later than that stamp — a fixed time here goes stale the day the real clock passes it.
    const filed = (await h.records.item('u-tony:jha_records', 'u-tony').read()).resource.data[0];
    const newer = Object.assign({}, jha, { updatedAt: new Date(Date.parse(filed.updatedAt) + 60000).toISOString(), signoffs: jha.signoffs.concat([{ name: 'B', sig: 'data:image/png;base64,BBBB', injured: 'no' }]) });
    const r = await h.call('send-jha', tony, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'JHA.pdf', pdf: PDF,
      summary: { jhaId: 'jha_1', date: '2026-12-03', projectCode: CODE }, record: newer } });
    assert.strictEqual(r.body.sent, false);
    const j = (await h.records.item('u-tony:jha_records', 'u-tony').read()).resource.data[0];
    assert.strictEqual(j.signoffs.length, 2);
    assert.strictEqual(j.sent, true);
    assert.deepStrictEqual(j.emailedTo, ['x@earthbasics.net']);
    assert.strictEqual(j.pdfBlob, r.body.pdfBlob);
  });
  await ok('send-toolbox files the talk; Active Jobs shows both with no false "archived" rows', async () => {
    const talk = { id: 'tb_k3x1', projectCode: CODE, projectName: 'x', date: '2026-12-03', leader: 'Tony Blood', topics: { ppe: true }, signoffs: [{ name: 'A', sig: 's' }], createdAt: '2026-12-03T12:00:00Z', updatedAt: '2026-12-03T12:30:00Z' };
    const r = await h.call('send-toolbox', tony, { method: 'POST', body: { subject: 's', text: 't', recipients: [], fileName: 'T.pdf', pdf: PDF, summary: { recordId: 'tb_k3x1', date: '2026-12-03', projectCode: CODE }, record: talk } });
    assert.strictEqual(r.body.onAccount, true);
    const pr = await h.call('project-records', nick, { query: { code: CODE } });
    assert.strictEqual(pr.body.jha.length, 1);
    assert.strictEqual(pr.body.talks.length, 1);
    assert.deepStrictEqual(pr.body.archived.map((x) => x.kind + ' ' + x.date + ' ' + x.type), ['incident 2026-12-04 Near Miss', 'jha 2026-09-01 '], 'only the old-app incident and the aged-off JHA');
  });
  await ok('Manage Users archive: superseded PDFs of a recorded JHA are not orphans; an unrecorded day shows once', async () => {
    await h.ewt.getBlockBlobClient('u-tony/jha-26-027-03-2026-08-20-1755700000000.pdf').uploadData(buf('x'), {});
    await h.ewt.getBlockBlobClient('u-tony/jha-26-027-03-2026-08-20-1755710000000.pdf').uploadData(buf('x'), {});
    const mu = await h.call('records', admin, { query: { userId: 'u-tony', archive: '1' } });
    assert.deepStrictEqual(mu.body.archive.jha.map((x) => x.name), ['jha-26-027-03-2026-08-20-1755710000000.pdf']);
    assert.deepStrictEqual(mu.body.archive.incidents.map((x) => x.date), ['2026-12-04'], 'the old-app incident');
    assert.strictEqual(mu.body.archive.talks.length, 0);
  });

  console.log('SSSP');
  await ok('an SSSP upload is noted on the uploader and listed for the job; deleting it removes the note', async () => {
    const up = await h.call('project-files', tony, { method: 'POST', body: { project: CODE, folder: 'Safety', name: 'SSSP - Rev 2.pdf', contentType: 'application/pdf', data: PDF } });
    assert.strictEqual(up.status, 200);
    const other = await h.call('project-files', tony, { method: 'POST', body: { project: CODE, folder: 'Plans', name: 'SSSP notes.pdf', contentType: 'application/pdf', data: PDF } });
    assert.strictEqual(other.status, 200);
    let doc = (await h.records.item('u-tony:sssp_uploads', 'u-tony').read()).resource;
    assert.deepStrictEqual(doc.data.map((x) => x.projectCode + ' ' + x.name), [CODE + ' SSSP - Rev 2.pdf']);
    const mu = await h.call('records', admin, { query: { userId: 'u-tony', archive: '1' } });
    assert.strictEqual(mu.body.records.sssp_uploads.data.length, 1);
    const pr = await h.call('project-records', nick, { query: { code: CODE } });
    assert.deepStrictEqual(pr.body.sssp.map((x) => x.name).sort(), ['SSSP - Hyde Ranch.pdf', 'SSSP - Rev 2.pdf']);
    const del = await h.call('project-files', admin, { method: 'DELETE', query: { project: CODE, folder: 'Safety', name: 'SSSP - Rev 2.pdf' } });
    assert.strictEqual(del.status, 200);
    doc = (await h.records.item('u-tony:sssp_uploads', 'u-tony').read()).resource;
    assert.strictEqual(doc.data.length, 0);
    const push = await h.call('records', tony, { method: 'POST', body: { type: 'sssp_uploads', data: [] } });
    assert.strictEqual(push.status, 400, 'a phone cannot write the SSSP list');
  });

  const bad = h.logs.filter((l) => l[0] === 'error');
  const warns = h.logs.filter((l) => l[0] === 'warn' && !/subquery failed|falling back/.test(l[1]));
  if (bad.length) process.exitCode = 1;
  console.log('\n' + (process.exitCode ? 'FAILED: ' : '') + passed + ' passed; ' + failed + ' failed; errors logged: ' + bad.length + '; warnings: ' + warns.length);
  bad.concat(warns).slice(0, 12).forEach((l) => console.log('   ' + l[0] + ': ' + l[1].slice(0, 300)));
})();
