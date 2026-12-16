// Checks of "Sync projects from Clue" (api/projects mode 'clue', shared/clueProjects.js)
// against a stand-in for Clue. Nothing here reaches the real one; the jobs are made up.
// Run: node dev/api-tests/clue-projects.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user', sched: ['TX'] };
let passed = 0, clue = [], calls = [], status = 200, id = 1;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const job = (code, name, more) => Object.assign({ idProject: id++, code, name, type: 'Project', status: 'active', state: null, lastUpdatedUTC: '2026-12-01T00:00:00Z' }, more);
global.fetch = async (url, o) => {
  calls.push({ url: String(url), method: o.method });
  const q = new URL(url).searchParams, n = +q.get('page_size'), p = +q.get('page_number');
  return { ok: status === 200, status, json: async () => ({ success: true, data: clue.slice((p - 1) * n, p * n), total: clue.length }) };
};
process.env.CLUE_TOKEN_NAME = 'x'; process.env.CLUE_TOKEN = 'not-a-real-token';
const post = (u, body) => h.call('projects', u, { method: 'POST', body: Object.assign({ mode: 'clue' }, body) });
const look = async () => (await post(admin, { dryRun: true })).body;
const doc = async () => (await h.records.item('projects', '__shared__').read()).resource;
const set = (data, deleted) => h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data, deleted: deleted || [] });
const codes = (xs) => xs.map((x) => x.code);

(async () => {
  await ok('admins only; nobody else makes the app call Clue', async () => {
    await set([]); assert.strictEqual((await post(hand, { dryRun: true })).status, 403); assert.strictEqual(calls.length, 0);
  });
  await ok('the job number decides, however it is written: no doubles', async () => {
    await set([{ code: '26-292-03', name: 'PROSPER RETAIL', state: 'TX', schedule: [{ id: 'm' }] }, { code: '26-100-02', name: 'OLD NAME', state: 'CA' }, { code: '25-001-03', name: 'NO STATE' }]);
    clue = [job(' 26 292 03 ', 'Prosper  Retail'), job('2610002', 'New Name'), job('25-001-03', 'No State'), job('26-300-03', 'Brand New'), job('26-301-02', 'Cal New', { state: 'TX' }), job('26-300-03', 'Brand New', { lastUpdatedUTC: '2026-12-02' })];
    const c = (await look()).clue;
    assert.deepStrictEqual(c.add, [{ code: '26-301-02', name: 'Cal New', state: 'CA' }, { code: '26-300-03', name: 'Brand New', state: 'TX' }]);
    assert.deepStrictEqual(c.rename, [{ code: '26-100-02', name: 'New Name', was: 'OLD NAME' }], 'a name that only differs in case or spaces is the same');
    assert.deepStrictEqual([c.states, c.same, c.twice], [[{ code: '25-001-03', name: 'NO STATE', state: 'TX' }], 1, []]);
  });
  await ok('only what was picked is saved, and a job already here keeps everything', async () => {
    const before = JSON.stringify(await doc()), p = await look(); assert.strictEqual(JSON.stringify(await doc()), before, 'a preview saves nothing');
    const r = (await post(admin, { sig: p.sig, add: ['26-300-03', '99-999-99'], rename: [] })).body;
    assert.deepStrictEqual(r.done, { added: 1, renamed: 0, states: 1 });
    const d = (await doc()).data; assert.deepStrictEqual(codes(d), ['26-292-03', '26-100-02', '25-001-03', '26-300-03']);
    assert.deepStrictEqual([d[0].name, d[0].schedule, d[1].name, d[2].state], ['PROSPER RETAIL', [{ id: 'm' }], 'OLD NAME', 'TX']);
    assert.deepStrictEqual([d[3].name, d[3].state, d[3].src, d[3].createdBy, !!d[3].active], ['Brand New', 'TX', 'clue', admin.email, false]);
    const q = await look(); assert.deepStrictEqual(codes(q.clue.add), ['26-301-02'], 'a second time it is not offered again');
    await post(admin, { sig: q.sig, add: [], rename: ['26-100-02'] }); assert.strictEqual((await doc()).data[1].name, 'New Name');
  });
  await ok('closed jobs and things with no job number are left out; a deleted job stays deleted', async () => {
    await set([{ code: '26-400-03', name: 'DONE JOB', state: 'TX' }, { code: '26-401-03', name: 'PARKED', state: 'TX', archived: true }], [{ code: '26-402-03', name: 'BINNED' }]);
    clue = [job('26-400-03', 'Done Job', { status: 'closed' }), job('26-401-03', 'Parked', { status: 'closed' }), job('26-402-03', 'Binned'), job('26-403-03', 'Old', { status: 'closed' }), job('YARD', 'Ennis Yard', { type: 'Yard' }), job('', 'Overhead'), job('26-405-03', '')];
    const c = (await look()).clue;
    assert.deepStrictEqual([c.add, codes(c.closedHere), codes(c.deleted), c.left], [[], ['26-400-03'], ['26-402-03'], { closed: 1, yards: 1, noNumber: ['26-405-03', 'Overhead'] }]);
  });
  await ok('one number under two names in Clue is one job, and pointed out', async () => {
    await set([]); clue = [job('26-500-03', 'Phase A'), job('26-500-03', 'Phase B', { lastUpdatedUTC: '2026-12-09' }), job('26-500-03', 'Closed C', { status: 'closed', lastUpdatedUTC: '2026-12-10' })];
    const c = (await look()).clue; assert.deepStrictEqual([c.add.map((x) => x.name), c.twice], [['Phase B'], [{ code: '26-500-03', names: ['Phase B', 'Phase A'] }]]);
  });
  await ok('a shop or yard with a number is offered on its own, in its own state, and can be picked', async () => {
    await set([]); clue = [job('00-001-02', 'TX Shop', { type: 'Shop' }), job('00-001-02', 'DO NOT USE', { lastUpdatedUTC: '2026-12-11' }), job('00-001-01', 'Main Shop', { type: 'Shop', state: 'California' }), job('26-700-03', 'A job')];
    const p = await look();
    assert.deepStrictEqual([p.clue.yards, codes(p.clue.add), p.clue.twice], [[{ code: '00-001-02', name: 'TX Shop', state: 'TX' }, { code: '00-001-01', name: 'Main Shop', state: 'CA' }], ['26-700-03'], []]);
    assert.strictEqual((await post(admin, { sig: p.sig, add: ['00-001-02'] })).body.done.added, 1);
    const d = (await doc()).data; assert.deepStrictEqual(d.map((x) => [x.code, x.name, x.state]), [['00-001-02', 'TX Shop', 'TX']]);
    assert.deepStrictEqual(codes((await look()).clue.yards), ['00-001-01']);
  });
  await ok('when Clue or the list changed since the preview, nothing is saved and the new one comes back', async () => {
    await set([]); clue = [job('26-600-03', 'One')]; const p = await look(); clue.push(job('26-601-03', 'Two'));
    const r = (await post(admin, { sig: p.sig, add: ['26-600-03'] })).body; assert.ok(r.stale); assert.deepStrictEqual((await doc()).data, []); assert.strictEqual(r.clue.add.length, 2);
  });
  await ok('every page is read; Clue saying no is a 503 with the reason; only GETs of the project list', async () => {
    clue = Array.from({ length: 310 }, (_, i) => job('26-' + String(i).padStart(3, '0') + '-03', 'Job ' + i)); assert.strictEqual((await look()).clue.add.length, 310);
    status = 403; const r = await post(admin, { dryRun: true }); status = 200; assert.strictEqual(r.status, 503); assert.ok(/not allowed to read projects/.test(r.body.error));
    calls.forEach((c) => { assert.strictEqual(c.method, 'GET'); assert.ok(c.url.startsWith('https://public.getclue.com/v1/projects?')); });
  });
  console.log(passed + ' passed');
})();
