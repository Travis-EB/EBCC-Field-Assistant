// Saved contacts for the Send boxes (shared/savedContacts.js, /api/records type
// 'saved_contacts'), and who a ticket was emailed to surviving a sync. In-memory storage.
// Run: node dev/api-tests/saved-contacts.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const { cleanContacts, mergeContacts, sentTo, seedContacts, MAX } = require(path.join(apiDir, 'shared/savedContacts.js'));
const { mergeEwtRecords } = require(path.join(apiDir, 'shared/merge.js'));
const fran = { id: 'u1', email: 'fran@example.com', name: 'Fran Foreman', role: 'user' };
const pat = { id: 'u2', email: 'pat@example.com', name: 'Pat Other', role: 'user' };
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const push = (user, data) => h.call('records', user, { method: 'POST', body: { type: 'saved_contacts', data } });
const doc = async (id) => (await h.records.item(id + ':saved_contacts', id).read()).resource;
const live = (list) => list.filter((c) => !c.gone).map((c) => c.e);
const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-02T10:00:00.000Z', T3 = '2026-12-03T10:00:00.000Z';

(async () => {
  await ok('a list from a phone is cleaned: lower case, real addresses only, one entry each', () => {
    const out = cleanContacts([{ e: ' GC@Example.com ', at: T1 }, { e: 'not an email', at: T1 }, null, 'x', { e: 'gc@example.com', at: T2, gone: 1 }, { e: 'a@b.co', at: 'yesterday' }, { at: T1 }]);
    assert.deepStrictEqual(out, [{ e: 'gc@example.com', at: T2, gone: true }, { e: 'a@b.co', at: '' }]);
    assert.deepStrictEqual(cleanContacts(null), []); assert.deepStrictEqual(cleanContacts('x'), []);
  });
  await ok('two devices merge: the newer entry for an address wins, in either order', () => {
    const phone = [{ e: 'gc@example.com', at: T1 }, { e: 'super@example.com', at: T2 }], laptop = [{ e: 'gc@example.com', at: T3, gone: true }, { e: 'pm@example.com', at: T1 }];
    const want = [{ e: 'gc@example.com', at: T3, gone: true }, { e: 'pm@example.com', at: T1 }, { e: 'super@example.com', at: T2 }];
    assert.deepStrictEqual(mergeContacts(phone, laptop), want); assert.deepStrictEqual(mergeContacts(laptop, phone), want);
    // typed again after it was taken off: it is back
    assert.deepStrictEqual(live(mergeContacts(want, [{ e: 'gc@example.com', at: '2026-12-04T10:00:00.000Z' }])), ['gc@example.com', 'pm@example.com', 'super@example.com']);
  });
  await ok('the list has a limit, and the oldest entries go first', () => {
    const many = Array.from({ length: MAX + 5 }, (_, i) => ({ e: 'p' + i + '@example.com', at: new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString() }));
    const out = mergeContacts(many, []);
    assert.strictEqual(out.length, MAX); assert.ok(!out.some((c) => c.e === 'p0@example.com')); assert.ok(out.some((c) => c.e === 'p' + (MAX + 4) + '@example.com'));
  });
  await ok('past reports: every address they were emailed to, from every kind of report, with the last time it was used', () => {
    const docs = [
      { type: 'ewt_records', data: [{ ts: T1, emailedTo: ['GC@example.com', 'pm@example.com'] }, { ts: T3, emailedTo: ['gc@example.com'] }, { ts: T2 }, null] },
      { type: 'jha_records', data: [{ sentTs: T2, emailedTo: ['safety@example.com', 'bad address'] }] },
      { type: 'trucking_sends', data: [{ ts: T1, emailedTo: ['trucks@example.com'] }] },
      { type: 'ewt_drafts', data: [{ emailedTo: ['draft@example.com'] }] },   // not a report that was sent
      { type: 'load_count', data: { emailedTo: ['x@example.com'] } }, null,
    ];
    assert.deepStrictEqual(sentTo(docs).sort((a, b) => a.e.localeCompare(b.e)), [{ e: 'gc@example.com', at: T3 }, { e: 'pm@example.com', at: T1 }, { e: 'safety@example.com', at: T2 }, { e: 'trucks@example.com', at: T1 }]);
    // the first fill never brings back an address the person took off
    assert.deepStrictEqual(live(seedContacts([{ e: 'gc@example.com', at: T1, gone: true }], docs, T3)), ['pm@example.com', 'safety@example.com', 'trucks@example.com']);
  });

  await h.users.items.upsert(Object.assign({ ownerId: fran.id }, fran)); await h.users.items.upsert(Object.assign({ ownerId: pat.id }, pat));
  await h.records.items.upsert({ id: 'u1:ewt_records', ownerId: 'u1', type: 'ewt_records', data: [{ ticketNo: '21001', date: '2026-12-01', ts: T1, emailedTo: ['gc@example.com', 'office@earthbasics.example'] }] });
  await h.records.items.upsert({ id: 'u1:toolbox_records', ownerId: 'u1', type: 'toolbox_records', data: [{ id: 'tb1', sentTs: T2, emailedTo: ['safety@example.com'] }] });
  await h.records.items.upsert({ id: 'u2:ewt_records', ownerId: 'u2', type: 'ewt_records', data: [{ ticketNo: '31001', date: '2026-12-01', ts: T1, emailedTo: ['pats-gc@example.com'] }] });

  await ok('the first push comes back with the addresses this person\'s own past reports went to', async () => {
    const r = await push(fran, []);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(live(r.body.data), ['gc@example.com', 'office@earthbasics.example', 'safety@example.com']);
    assert.strictEqual((await doc('u1')).seeded, 1);
    assert.deepStrictEqual(live((await push(pat, [])).body.data), ['pats-gc@example.com']);   // each person's list is their own
  });
  await ok('a typed address is saved and one taken off stays off, also after a later report went to it', async () => {
    const r = await push(fran, [{ e: 'super@example.com', at: T3 }, { e: 'gc@example.com', at: T3, gone: true }]);
    assert.deepStrictEqual(live(r.body.data), ['office@earthbasics.example', 'safety@example.com', 'super@example.com']);
    await h.records.items.upsert({ id: 'u1:ewt_records', ownerId: 'u1', type: 'ewt_records', data: [{ ticketNo: '21002', date: '2026-12-04', ts: '2026-12-04T10:00:00.000Z', emailedTo: ['gc@example.com', 'new@example.com'] }] });
    const again = await push(fran, []);   // a second device with nothing saved: it gets the list, and the fill does not run twice
    assert.deepStrictEqual(live(again.body.data), ['office@earthbasics.example', 'safety@example.com', 'super@example.com']);
    assert.ok(again.body.data.some((c) => c.e === 'gc@example.com' && c.gone));
  });
  await ok('a push that is not a list is taken as an empty one, and nobody can write another person\'s list', async () => {
    const r = await push(fran, 'nonsense');
    assert.strictEqual(r.status, 200); assert.strictEqual(live(r.body.data).length, 3);
    const other = await h.call('records', pat, { method: 'POST', query: { userId: 'u1' }, body: { type: 'saved_contacts', data: [{ e: 'x@example.com', at: T3 }] } });
    assert.strictEqual(other.status, 403);
    assert.ok(!live((await doc('u1')).data).includes('x@example.com'));
  });
  await ok('the list comes down with the rest of the person\'s records', async () => {
    const r = await h.call('records', fran, { method: 'GET' });
    assert.deepStrictEqual(live(r.body.records.saved_contacts.data), ['office@earthbasics.example', 'safety@example.com', 'super@example.com']);
  });

  await ok('who a ticket was emailed to survives the phone syncing its own copy of the ticket', async () => {
    const stored = [{ ticketNo: '5', date: '2026-12-05', ts: T1, emailedTo: ['gc@example.com'], pdfBlob: 'u1/x.pdf' }];
    const fromPhone = [{ ticketNo: '5', date: '2026-12-05', ts: T1, pdf: '' }, { ticketNo: '6', date: '2026-12-06', ts: T2, emailedTo: [] }];
    const out = mergeEwtRecords(stored, fromPhone);
    assert.deepStrictEqual(out[0].emailedTo, ['gc@example.com']); assert.strictEqual(out[0].pdfBlob, 'u1/x.pdf'); assert.deepStrictEqual(out[1].emailedTo, []);
    // a newer send of the same ticket to somebody else is what counts
    assert.deepStrictEqual(mergeEwtRecords(stored, [{ ticketNo: '5', date: '2026-12-05', ts: T2, emailedTo: ['pm@example.com'] }])[0].emailedTo, ['pm@example.com']);
  });
  await ok('end to end: a ticket is sent, the phone pushes its copy, and the recipients are still on the record', async () => {
    const sent = await h.call('send-ewt', fran, { method: 'POST', body: { subject: 'EWT', text: 'TICKET', recipients: ['gc@example.com', 'super@example.com'], fileName: 'EWT-7.pdf', pdf: 'A'.repeat(4000), ticket: { ticketNo: '7', date: '2026-12-07' } } });
    assert.strictEqual(sent.body.ok, true);
    await h.call('records', fran, { method: 'POST', body: { type: 'ewt_records', data: [{ ticketNo: '7', date: '2026-12-07', ts: T3, customer: 'Example GC', pdf: '' }] } });
    const rec = (await h.records.item('u1:ewt_records', 'u1').read()).resource.data.find((x) => x.ticketNo === '7');
    assert.deepStrictEqual(rec.emailedTo, ['gc@example.com', 'super@example.com']); assert.strictEqual(rec.customer, 'Example GC');
  });
  console.log(passed + ' passed');
})();
