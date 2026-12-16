// Attachments on an Extra Work Ticket (/api/send-ewt, shared/ticketFiles.js), against
// in-memory storage and stand-in mail.
// Run: node dev/api-tests/ewt-files.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const me = { id: 'u1', email: 'foreman@example.com', name: 'Fran Foreman', role: 'user' };
const J = '26-960-01', MB = 1024 * 1024;
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const put = (folder, name, bytes) => h.jobBooks.getBlockBlobClient(J + '/' + (folder ? folder + '/' : '') + name).uploadData(Buffer.alloc(bytes || 1000, 7), {});
const f = (folder, name) => ({ project: J, folder, name });
const send = (attachments, more) => h.call('send-ewt', me, { method: 'POST', body: Object.assign({ subject: 'EWT', text: 'TICKET <b>', recipients: ['gc@example.com'], fileName: 'EWT-1.pdf', pdf: 'A'.repeat(4000), ticket: { ticketNo: '21100', date: '2026-12-16', jobNum: J, attachments } }, more) });
const recs = async () => { try { return (await h.records.item('u1:ewt_records', 'u1').read()).resource.data; } catch (e) { return []; } };

(async () => {
  await h.users.items.upsert(Object.assign({ ownerId: me.id }, me));
  await put('Site Photos', 'a.jpg', 300 * 1024); await put('Plans', 'Plan.pdf', 400 * 1024); await put('', 'Big plans.pdf', 9 * MB); await put('', 'Mid.pdf', 2.2 * MB);

  await ok('a ticket with none goes out as it always did', async () => {
    const r = await send(undefined); assert.deepStrictEqual([r.body.ok, r.body.attached, r.body.linked], [true, 0, []]);
    const m = h.mails.pop(); assert.strictEqual(m.text, 'TICKET <b>'); assert.ok(!m.html); assert.deepStrictEqual(m.attachments, []); assert.strictEqual(m.fromEmail, me.email);
  });
  await ok('files that fit are attached, named in the email, and kept on the record', async () => {
    const r = await send([f('Site Photos', 'a.jpg'), f('Plans', 'Plan.pdf'), f('Plans', 'plan.pdf')]);
    assert.deepStrictEqual([r.body.attached, r.body.linked], [2, []]);
    const m = h.mails.pop(); assert.deepStrictEqual(m.attachments.map((a) => [a.name, a.contentType, Buffer.from(a.b64, 'base64').length]), [['a.jpg', 'image/jpeg', 300 * 1024], ['Plan.pdf', 'application/pdf', 400 * 1024]]);
    assert.ok(m.text.endsWith('ATTACHMENTS\n  - a.jpg\n  - Plan.pdf'));
    assert.deepStrictEqual((await recs())[0].attachments, [f('Site Photos', 'a.jpg'), f('Plans', 'Plan.pdf')]);
  });
  await ok('what does not fit goes as a link in the same email, the small ones still attached', async () => {
    const r = await send([f('', 'Big plans.pdf'), f('', 'Mid.pdf'), f('Site Photos', 'a.jpg'), f('Plans', 'Plan.pdf')]);
    assert.deepStrictEqual([r.body.attached, r.body.linked], [2, ['Big plans.pdf', 'Mid.pdf']]);
    const m = h.mails.pop(); assert.ok(!m.text); assert.ok(m.html.includes('TICKET &lt;b&gt;')); assert.ok(/<a href="https:\/\/fake\/[^"]+">Big plans\.pdf<\/a>/.test(m.html)); assert.ok(/work for 30 days/.test(m.html));
    assert.ok(m.attachments.reduce((n, a) => n + a.b64.length, 4000) <= 3.6 * MB);
  });
  await ok('one that is gone: nothing is sent or recorded, and it says which', async () => {
    const before = JSON.stringify(await recs());
    const r = await send([f('Plans', 'Plan.pdf'), f('Plans', 'Gone.pdf')], { ticket: { ticketNo: '99', date: '2026-12-16', attachments: [f('Plans', 'Gone.pdf')] } });
    assert.deepStrictEqual([r.body.ok, r.body.reason, r.body.missing], [false, 'attachment-missing', ['Gone.pdf']]);
    assert.strictEqual(h.mails.length, 0); assert.strictEqual(JSON.stringify(await recs()), before);
  });
  await ok('only files in a job book: paths that climb out of it are cleaned', async () => {
    const r = await send([{ project: '../x', folder: '../..', name: '../secret.pdf' }, null, 'x', { name: 'no job' }]);
    assert.strictEqual(r.body.reason, 'attachment-missing'); assert.strictEqual(h.mails.length, 0);
  });
  console.log(passed + ' passed');
})();
