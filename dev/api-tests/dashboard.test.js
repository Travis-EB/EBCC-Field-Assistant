// Checks of the CEO Dashboard (api/dashboard, shared/dashboard.js). The figures are made
// up (dev/dashboard/sample-facts.js); nothing here is from the company's books.
// Run: node dev/api-tests/dashboard.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const sample = require('../dashboard/sample-facts');
const D = require(path.join(apiDir, 'shared', 'dashboard'));
const boss = { id: 'u-boss', email: 'ceo@example.com', name: 'Chris Exec', role: 'executive' };
const lead = { id: 'u-lead', email: 'lead@example.com', name: 'Tess Lead', role: 'executive' };
const A = require(path.join(apiDir, 'shared', 'auth'));
const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const get = (u, scope) => h.call('dashboard', u, { method: 'GET', query: scope ? { scope } : {} });
const load = (u, facts) => h.call('dashboard', u, { method: 'POST', body: { mode: 'load', facts } });
const area = (v, key) => v.areas.find((a) => a.key === key);
const metric = (a, label) => a.metrics.find((m) => m.label.indexOf(label) === 0);

(async () => {
  await ok('nobody without access gets a figure: not a field hand, not an admin', async () => {
    for (const u of [hand, admin]) {
      assert.strictEqual((await get(u)).status, 403);
      assert.strictEqual((await load(u, sample())).status, 403);
    }
    assert.deepStrictEqual([D.canSee(boss), D.canSee(admin), D.canSee(hand), D.canSee({ role: 'disabled' }), D.canSee(null)], [true, false, false, false, false]);
    assert.deepStrictEqual([A.isAdmin(boss), A.isAdmin(admin), A.isAdmin(hand), A.isExecutive(admin)], [true, true, false, false], 'an executive can do what an admin can');
    assert.ok(A.EXECUTIVE_EMAILS.includes('travis@earthbasics.net'), 'there is always one executive');
  });
  await ok('before any figures are loaded the dashboard says so, and safety still works', async () => {
    const v = (await get(boss)).body;
    assert.strictEqual(v.hasFacts, false); assert.strictEqual(area(v, 'financial').status, 'none'); assert.ok(area(v, 'safety'));
  });
  await ok('loading keeps only the known fields, and keeps the load before it', async () => {
    const f = sample(); f.secret = 'x'; f.jobs[0].ssn = '000-00-0000'; f.pl.push({ m: 'nonsense', s: 'TX', rev: 1 });
    const r = await load(lead, f);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.jobs, 5); assert.strictEqual(r.body.months, 24);
    const doc = (await h.records.item('dashboard-facts', '__shared__').read()).resource;
    assert.ok(!/secret|ssn|nonsense/.test(JSON.stringify(doc))); assert.strictEqual(doc.prev, null); assert.strictEqual(doc.loadedBy, 'Tess Lead');
    await load(lead, sample());
    assert.ok((await h.records.item('dashboard-facts', '__shared__').read()).resource.prev.facts, 'the load before is kept');
    assert.strictEqual((await load(lead, { asOf: 'yesterday' })).status, 400);
    const v = (await get(boss)).body;
    assert.deepStrictEqual([v.auto, v.refresh, v.loadedBy], [false, null, 'Tess Lead'], 'loaded by hand; the nightly update has not run');
    await h.records.items.upsert({ id: 'dashboard-refresh', ownerId: '__shared__', type: 'dashboard_refresh', at: '2026-12-22T09:00:05Z', ok: false, error: 'The accounting system refused the login.', asOf: '2026-12-22' });
    assert.deepStrictEqual((await get(boss)).body.refresh, { at: '2026-12-22T09:00:05Z', ok: false, error: 'The accounting system refused the login.' }, 'a night that failed is passed on');
    await h.records.items.upsert({ id: 'dashboard-refresh', ownerId: '__shared__', type: 'dashboard_refresh', at: '2026-12-23T09:00:05Z', ok: true, error: 'stale text', asOf: '2026-12-23' });
    assert.deepStrictEqual((await get(boss)).body.refresh, { at: '2026-12-23T09:00:05Z', ok: true, error: '' });
  });
  await ok('the company view adds up, and each state stands on its own', async () => {
    const all = (await get(boss)).body, tx = (await get(boss, 'tx')).body, ca = (await get(boss, 'CA')).body;
    assert.deepStrictEqual([all.scope, tx.scope, ca.scope, all.areas.length], ['ALL', 'TX', 'CA', 9]);
    const rev = (v) => metric(area(v, 'financial'), 'Revenue').value;
    assert.strictEqual(rev(all), rev(tx) + rev(ca));
    assert.ok(area(all, 'financial').value < area(tx, 'financial').value + area(ca, 'financial').value, 'corporate overhead only counts for the company');
    assert.strictEqual(area(tx, 'projects').table.rows.length, 3); assert.strictEqual(area(ca, 'projects').table.rows.length, 1, 'a finished, billed job is not active');
    assert.ok(/still open/.test(area(all, 'financial').note));
  });
  await ok('jobs are judged: over the contract is red, a slipping margin yellow, a healthy one green', async () => {
    const j = (o) => D.judgeJob(Object.assign({ job: 'x', name: 'x', contract: 1000000, orig: 1000000, billed: 500000, cost: 400000, est: 800000, origEst: 800000 }, o));
    assert.strictEqual(j({}).status, 'green');
    assert.strictEqual(j({ cost: 1100000 }).status, 'red'); assert.ok(/passed the contract/.test(j({ cost: 1100000 }).why));
    assert.strictEqual(j({ est: 990000 }).status, 'red');
    assert.strictEqual(j({ est: 930000 }).status, 'yellow');
    assert.strictEqual(j({ cost: 850000, billed: 900000 }).status, 'yellow', 'cost over the estimate');
    assert.strictEqual(j({ est: 880000, orig: 1000000, origEst: 800000 }).status, 'yellow', 'faded from the bid');
    assert.strictEqual(j({ cost: 600000, billed: 300000 }).status, 'yellow', 'cost ahead of billing');
    const v = (await get(boss, 'TX')).body, p = area(v, 'projects');
    assert.strictEqual(p.status, 'red'); assert.strictEqual(p.table.rows[0].job, '26-903-03', 'worst first');
    assert.ok(v.alerts.some((a) => a.sev === 'red' && /EXAMPLE DATA CENTER PAD/.test(a.text)));
    assert.ok(v.alerts.findIndex((a) => a.sev === 'yellow') > v.alerts.findIndex((a) => a.sev === 'red'), 'red is listed first');
  });
  await ok('the other areas raise what they should on the sample figures', async () => {
    const v = (await get(boss)).body;
    assert.strictEqual(area(v, 'labor').status, 'yellow', 'Texas overtime climbed'); assert.ok(/Overtime is 2\d%/.test(area(v, 'labor').why[0]));
    assert.strictEqual(area(v, 'maintenance').status, 'yellow'); assert.ok(v.alerts.some((a) => /657-9001/.test(a.text)), 'one machine far over the fleet');
    const c = area(v, 'cash');
    assert.strictEqual(metric(c, 'Cash in the bank').value, 7000000); assert.strictEqual(c.status, 'yellow'); assert.ok(c.why.some((t) => /ahead of the work/.test(t)));
    assert.strictEqual(metric(c, 'More than 60 days').value, 440000);
    assert.ok(area(v, 'production').table.rows.some((r) => /EXAMPLE DATA CENTER PAD/.test(r.name)), 'past its planned finish');
    assert.strictEqual(area(v, 'backlog').value, 4500000 + 3000000 + 1700000 + 600000);
    assert.strictEqual(area(v, 'equipment').fmt, 'pct'); assert.ok(v.alerts.some((a) => /no hours in 90 days/.test(a.text)));
    assert.strictEqual(v.overall.red + v.overall.yellow + v.overall.green + v.areas.filter((a) => a.status === 'none').length, 9);
  });
  await ok('safety is read live from the app: an injury this week is red, by state', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const ago = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
    await h.records.items.upsert({ id: 'incident_reports', ownerId: 'u-hand', type: 'incident_reports', data: [{ id: 'i1', date: ago(3), projectCode: '26-901-03', projectName: 'SAMPLE LOGISTICS PARK', types: ['Injury'] }, { id: 'i2', date: ago(50), projectCode: '25-902-02', projectName: 'MADE-UP INDUSTRIAL', type: 'Near Miss' }, { id: 'bad' }] });
    await h.records.items.upsert({ id: 'jha_records', ownerId: 'u-hand', type: 'jha_records', data: [{ id: 'j1', date: ago(1), projectCode: '25-902-02', projectName: 'MADE-UP INDUSTRIAL' }] });
    const tx = area((await get(boss, 'TX')).body, 'safety'), ca = area((await get(boss, 'CA')).body, 'safety'), all = (await get(boss)).body;
    assert.deepStrictEqual([tx.status, tx.value, ca.status], ['red', 3, 'green']);
    assert.ok(tx.why.concat(['']).join(' ').length && /No JHA/.test(area((await get(boss, 'TX')).body, 'safety').why.join(' ')) === false, 'red speaks for itself');
    assert.ok(all.alerts[0].sev === 'red' && all.alerts.some((a) => a.area === 'safety' && /Injury reported at SAMPLE LOGISTICS PARK/.test(a.text)));
    assert.strictEqual(area(all, 'safety').table.rows.length, 2);
  });
  await ok('only an executive makes an executive, or changes one; an executive does what an admin does', async () => {
    await h.users.items.upsert(Object.assign({}, hand)); await h.users.items.upsert(Object.assign({}, lead)); await h.users.items.upsert(Object.assign({}, admin));
    const patch = (u, body) => h.call('users', u, { method: 'PATCH', body });
    const role = async (id) => (await h.users.item(id, id).read()).resource.role;
    assert.strictEqual((await patch(admin, { userId: 'u-hand', role: 'executive' })).status, 403, 'an admin cannot hand it out');
    assert.strictEqual((await patch(admin, { userId: 'u-admin', role: 'executive' })).status, 403, 'nor take it');
    assert.strictEqual((await patch(admin, { userId: 'u-lead', role: 'user' })).status, 403, 'nor take it away from an executive');
    assert.strictEqual((await patch(admin, { userId: 'u-lead', role: 'disabled' })).status, 403);
    assert.strictEqual(await role('u-lead'), 'executive');
    assert.strictEqual((await patch(admin, { userId: 'u-hand', role: 'admin' })).status, 200, 'admins still manage admins and users');
    assert.strictEqual((await patch(admin, { userId: 'u-admin', role: 'user' })).status, 400, 'and still cannot drop their own admin');
    assert.strictEqual((await patch(lead, { userId: 'u-hand', role: 'executive' })).status, 200);
    assert.strictEqual(await role('u-hand'), 'executive');
    assert.strictEqual((await get(Object.assign({}, hand, { role: 'executive' }))).status, 200, 'and now sees the dashboard');
    assert.strictEqual((await patch(lead, { userId: 'u-lead', role: 'admin' })).status, 400, 'an executive cannot drop their own');
    assert.strictEqual((await patch(lead, { userId: 'u-hand', role: 'user' })).status, 200, 'an executive can take it away from another');
    assert.strictEqual((await patch(lead, { userId: 'u-admin', title: 'Estimator' })).status, 200, 'everything else an admin does is open to an executive');
    assert.strictEqual((await h.call('users', lead, { method: 'GET' })).status, 200);
    assert.strictEqual((await patch(hand, { userId: 'u-hand', role: 'admin' })).status, 403);
  });
  console.log(passed + ' passed');
})();
