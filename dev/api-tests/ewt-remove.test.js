// An admin deletes one sent extra work ticket in Manage Users, and can restore it
// (/api/records: { action: 'ewt-remove' | 'ewt-restore' }). Nothing is destroyed: the
// ticket is marked and kept. In-memory storage; every name and address is made up.
// Run: node dev/api-tests/ewt-remove.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const { liveEwt, mergeEwtRecords } = require(path.join(apiDir, 'shared/merge.js'));
const { sentTo } = require(path.join(apiDir, 'shared/savedContacts.js'));
const fran = { id: 'u1', email: 'fran@example.com', name: 'Fran Foreman', role: 'user' };
const pat = { id: 'u2', email: 'pat@example.com', name: 'Pat Other', role: 'user' };
const amy = { id: 'u9', email: 'amy@example.com', name: 'Amy Admin', role: 'admin' };
const boss = { id: 'u8', email: 'ceo@example.com', name: 'Chris Exec', role: 'executive' };
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const act = (user, owner, action, ticketNo, date) => h.call('records', user, { method: 'POST', query: owner ? { userId: owner } : {}, body: { action, ticketNo, date } });
const stored = async (id) => (await h.records.item(id + ':ewt_records', id).read()).resource;
const ticket = (no, date, more) => Object.assign({ ts: date + 'T15:00:00.000Z', ticketNo: no, date, customer: 'Example Builders', description: 'Made-up work', signed: true, pdf: '', pdfBlob: 'u1/' + no + '.pdf' }, more);
const phone = () => [ticket('101', '2026-12-01'), ticket('102', '2026-12-02', { emailedTo: [] }), ticket('103', '2026-12-03')];   // the phone's own copy never has the mark

(async () => {
  for (const u of [fran, pat, amy, boss]) await h.users.items.upsert(JSON.parse(JSON.stringify(u)));
  await h.ewt.getBlockBlobClient('u1/102.pdf').uploadData(Buffer.from('pdf'), {});
  await h.call('records', fran, { method: 'POST', body: { type: 'ewt_records', data: [ticket('101', '2026-12-01'), ticket('102', '2026-12-02', { emailedTo: ['gc@example.com'] }), ticket('103', '2026-12-03')] } });

  await ok('only an admin can delete a ticket: not the person who made it, not somebody else', async () => {
    assert.strictEqual((await act(fran, null, 'ewt-remove', '102', '2026-12-02')).status, 403);
    assert.strictEqual((await act(pat, 'u1', 'ewt-remove', '102', '2026-12-02')).status, 403);
    assert.ok(!(await stored('u1')).data.some((r) => r.removed));
    // and an admin still cannot push records onto somebody else's account
    assert.strictEqual((await h.call('records', amy, { method: 'POST', query: { userId: 'u1' }, body: { type: 'ewt_records', data: [] } })).status, 403);
  });
  await ok('an admin deletes one ticket: it is marked, kept with its PDF, and the others are untouched', async () => {
    const r = await act(amy, 'u1', 'ewt-remove', '102', '2026-12-02');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.ok, true);
    assert.deepStrictEqual(r.body.data.map((t) => [t.ticketNo, !!t.removed]), [['101', false], ['102', true], ['103', false]]);
    const doc = await stored('u1'), gone = doc.data.find((t) => t.ticketNo === '102');
    assert.strictEqual(doc.data.length, 3, 'nothing is destroyed');
    assert.strictEqual(gone.removed.by, 'Amy Admin'); assert.ok(isFinite(Date.parse(gone.removed.at)));
    assert.deepStrictEqual([gone.pdfBlob, gone.emailedTo, gone.customer], ['u1/102.pdf', ['gc@example.com'], 'Example Builders'], 'the ticket itself is as it was');
    assert.ok(await h.ewt.getBlockBlobClient('u1/102.pdf').exists(), 'the PDF stays in storage');
    assert.deepStrictEqual([doc.ownerId, doc.type], ['u1', 'ewt_records']);
    assert.strictEqual((await h.users.item('u1', 'u1').read()).resource.counts.ewt_records, 2, 'the count on the person\'s card');
    assert.deepStrictEqual(liveEwt(doc.data).map((t) => t.ticketNo), ['101', '103']);
  });
  await ok('it stays deleted when the phone that made it syncs its own copy again', async () => {
    await h.call('records', fran, { method: 'POST', body: { type: 'ewt_records', data: phone() } });
    const doc = await stored('u1'), gone = doc.data.find((t) => t.ticketNo === '102');
    assert.strictEqual(gone.removed.by, 'Amy Admin'); assert.deepStrictEqual(gone.emailedTo, ['gc@example.com']);
    assert.strictEqual(doc.data.filter((t) => t.removed).length, 1);
    assert.strictEqual((await h.users.item('u1', 'u1').read()).resource.counts.ewt_records, 2);
    // the merge by itself: the stored mark is carried, a ticket with no mark gets none
    const out = mergeEwtRecords([ticket('1', '2026-12-01', { removed: { at: 'x', by: 'y' } }), ticket('2', '2026-12-01')], [ticket('1', '2026-12-01'), ticket('2', '2026-12-01')]);
    assert.deepStrictEqual(out.map((t) => !!t.removed), [true, false]);
  });
  await ok('an admin sees the deleted ticket in the person\'s records, marked, and it is left out of saved contacts', async () => {
    const got = (await h.call('records', amy, { method: 'GET', query: { userId: 'u1' } })).body.records.ewt_records.data;
    assert.deepStrictEqual(got.filter((t) => t.removed).map((t) => t.ticketNo), ['102']);
    assert.deepStrictEqual(sentTo([{ type: 'ewt_records', data: got }]), [], 'who a deleted ticket went to is not offered again');
  });
  await ok('restore puts it back, and it stays back through the next sync', async () => {
    const r = await act(boss, 'u1', 'ewt-restore', '102', '2026-12-02');
    assert.strictEqual(r.status, 200); assert.ok(!r.body.data.some((t) => t.removed), 'an executive is an admin too');
    await h.call('records', fran, { method: 'POST', body: { type: 'ewt_records', data: phone() } });
    const doc = await stored('u1');
    assert.ok(!doc.data.some((t) => 'removed' in t)); assert.strictEqual(doc.data.length, 3);
    assert.strictEqual((await h.users.item('u1', 'u1').read()).resource.counts.ewt_records, 3);
  });
  await ok('a ticket that is not there is refused, and nothing else is touched', async () => {
    assert.strictEqual((await act(amy, 'u1', 'ewt-remove', '999', '2026-12-02')).status, 404);
    assert.strictEqual((await act(amy, 'u1', 'ewt-remove', '102', '2026-12-09')).status, 404, 'the number and the date both have to match');
    assert.strictEqual((await act(amy, 'u2', 'ewt-remove', '102', '2026-12-02')).status, 404, 'somebody with no tickets');
    assert.ok(!(await stored('u1')).data.some((t) => t.removed));
  });
  await ok('an admin can delete a ticket of their own, and sending the same ticket again brings it back', async () => {
    const sendIt = () => h.call('send-ewt', amy, { method: 'POST', body: { subject: 'EWT', text: 'TICKET', recipients: ['gc@example.com'], fileName: 'EWT-7.pdf', pdf: 'A'.repeat(4000), ticket: { ticketNo: '7', date: '2026-12-07', customer: 'Example Builders' } } });
    assert.strictEqual((await sendIt()).body.ok, true);
    assert.strictEqual((await act(amy, null, 'ewt-remove', '7', '2026-12-07')).status, 200);
    assert.strictEqual((await stored('u9')).data[0].removed.by, 'Amy Admin');
    assert.strictEqual((await h.users.item('u9', 'u9').read()).resource.counts.ewt_records, 0);
    assert.strictEqual((await sendIt()).body.ok, true);
    const doc = await stored('u9');
    assert.deepStrictEqual([doc.data.length, 'removed' in doc.data[0]], [1, false], 'a new send is a live ticket again');
  });
  console.log(passed + ' passed');
})();
