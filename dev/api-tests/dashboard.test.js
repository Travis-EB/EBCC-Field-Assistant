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
const setGoals = (u, goals) => h.call('dashboard', u, { method: 'POST', body: { mode: 'goals', goals } });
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
    assert.ok(/closed through Sep 2026\. Later months can still change/.test(area(all, 'financial').note));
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
    assert.strictEqual(area(v, 'maintenance').status, 'yellow'); assert.ok(/up \d\d% on the last 12/.test(area(v, 'maintenance').why[0]));
    assert.ok(!v.alerts.some((a) => /657-9001|an hour to keep running/.test(a.text)), 'no single machine is raised for its repairs');
    assert.deepStrictEqual(Object.keys(area(v, 'maintenance').table.rows[0]), ['unit', 'maint365', 'labor', 'parts', 'outside', 'hrs365', 'per'], 'repairs are split three ways');
    assert.strictEqual(area(v, 'maintenance').table.rows[0].unit, '657-9001 SCRAPER');
    const c = area(v, 'cash');
    assert.strictEqual(metric(c, 'Cash in the bank').value, 7000000);
    // billings in excess of costs are the books' two balances, shown as they are, and never change the colour
    assert.deepStrictEqual([c.status, c.why], ['green', []], 'more billed ahead than there is cash is not a flag');
    assert.deepStrictEqual([metric(c, 'Billings in excess of costs').value, metric(c, 'Costs in excess of billings').value, metric(c, 'Billings in excess of costs').status], [8200000, 150000, undefined]);
    assert.ok(!v.alerts.some((a) => /ahead of the work/.test(a.text)) && !/cash on hand/.test(c.how));
    assert.strictEqual(metric(c, 'More than 60 days').value, 440000);
    assert.ok(!v.alerts.some((a) => /planned finish/.test(a.text)) && !/planned finish/.test(JSON.stringify(area(v, 'production'))), 'a job past its planned finish is no longer raised');
    assert.strictEqual(area(v, 'backlog').value, 4500000 + 3000000 + 1700000 + 600000);
    assert.strictEqual(area(v, 'equipment').fmt, 'pct'); assert.ok(v.alerts.some((a) => /no hours in 90 days/.test(a.text)));
    assert.strictEqual(v.overall.red + v.overall.yellow + v.overall.green + v.areas.filter((a) => a.status === 'none').length, 9);
  });
  await ok('billed ahead of cost is listed job by job, as an estimate that adds up to its own total', async () => {
    const ahead = (a) => a.tables.find((x) => /^Billed ahead of cost/.test(x.title));
    const t = ahead(area((await get(boss)).body, 'cash')), row = (name) => t.rows.find((r) => r.name.indexOf(name) === 0);
    // 9.0M contract, 3.6M of a 7.6M estimate spent: 4,263,158 earned against 4.5M billed
    assert.deepStrictEqual([t.rows[0].name, t.rows[0].ahead, Math.round(t.rows[0].costPct * 100)], ['26-901-03 SAMPLE LOGISTICS PARK', 236842, 47], 'largest first');
    assert.strictEqual(row('25-902-02').ahead, 25000);
    assert.ok(!row('24-905-03'), 'a job billed and earned in full is not listed');
    // cost past the estimate counts as all done: 5.0M earned against 2.0M billed, and 1,058,824 against 0.3M
    const under = row('2 jobs with cost ahead of billing');
    assert.deepStrictEqual([under.ahead, under.dim, under.billed], [-3000000 - 758824, true, undefined]);
    assert.deepStrictEqual(t.foot, [{ name: 'Total, 4 jobs', ahead: 236842 + 25000 - 3758824 }]);
    assert.ok(/2 jobs are billed \$262K ahead of cost/.test(t.lead) && /does not match the books to the dollar/.test(t.note));
    const tx = area((await get(boss, 'TX')).body, 'cash'), ca = area((await get(boss, 'CA')).body, 'cash');
    assert.deepStrictEqual([ahead(tx).rows.length, ahead(ca).rows.length, ahead(ca).foot[0].name], [2, 1, 'Total, 1 job'], 'a state lists its own jobs');
    assert.ok(/lists of jobs are this state/.test(tx.note) && /WIP adjustment/.test(ca.note));
    // a long list keeps its largest 15 and sums the rest; jobs 97% or more billed are called out
    const f = sample(); f.jobs = Array.from({ length: 20 }, (_, i) => ({ job: '26-9' + String(i).padStart(2, '0') + '-03', name: 'MADE-UP JOB ' + i, s: 'TX', contract: 1000000, billed: i < 3 ? 1000000 : 600000, cost: 400000, est: 800000 + i * 1000 }));
    const many = ahead(area(D.buildView(f, 'ALL', [], f.asOf, null), 'cash'));
    assert.deepStrictEqual([many.rows.length, many.rows[15].name, many.rows[15].dim], [16, '5 other jobs billed ahead of cost', true]);
    assert.strictEqual(many.rows.reduce((n, r) => n + r.ahead, 0), many.foot[0].ahead, 'the rows add up to the total');
    assert.ok(/on 3 jobs that are 97% or more billed/.test(many.lead));
    f.jobs = []; assert.deepStrictEqual(area(D.buildView(f, 'ALL', [], f.asOf, null), 'cash').tables, [], 'no jobs, no lists');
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
  await ok('revenue goals: an executive sets them, later years grow from the last one, and falling behind is yellow', async () => {
    const before = area((await get(boss)).body, 'financial');
    assert.deepStrictEqual([before.goals.set, before.goals.edit.years.map((x) => x.y)], [false, [2025, 2026, 2027, 2028, 2029, 2030]], 'none yet, and the form offers last year to four years on');
    assert.ok(/^Revenue \$\d+\.\d\dM, 2026 so far$/.test(before.goalLine.text) && before.goalLine.status === undefined, 'with no goal the tile still says the revenue');
    assert.strictEqual(area((await get(boss, 'TX')).body, 'financial').goals, undefined, 'and a state has nothing about goals to show');
    assert.strictEqual((await setGoals(admin, { years: [{ y: 2026, goal: 1 }] })).status, 403, 'not an admin');
    for (const bad of [{ years: [{ y: 'soon', goal: 5 }] }, { years: [{ y: 2026, goal: 'lots' }] }, { years: [{ y: 2026, goal: -5 }] }, { years: [{ y: 2026, goal: 5 }], growth: 9 }]) assert.strictEqual((await setGoals(boss, bad)).status, 400);
    const r = await setGoals(boss, { years: [{ y: 2025, goal: 30000000 }, { y: 2026, goal: 40000000 }, { y: 2027, goal: '' }, { y: 2028, goal: 0 }], growth: 0.1, junk: 'x' });
    assert.deepStrictEqual([r.status, r.body.years], [200, 2]);
    const doc = (await h.records.item('dashboard-goals', '__shared__').read()).resource;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(doc.goals)), { years: { 2025: 30000000, 2026: 40000000 }, growth: 0.1 }); assert.strictEqual(doc.setBy, 'Chris Exec');
    assert.deepStrictEqual([2024, 2025, 2026, 2027, 2028].map((y) => D.goalFor(doc.goals, y)), [null, 30000000, 40000000, 44000000, 48400000], 'a year without a goal grows from the last one');
    // the figures are kept in whole dollars, so the month in progress (a part of a month) is rounded row by row
    const f = sample(), rev = (y, n) => f.pl.filter((x) => x.m.slice(0, 4) === String(y) && +x.m.slice(5) <= n).reduce((t, x) => t + Math.round(x.rev), 0);
    const v = (await get(boss)).body, fin = area(v, 'financial'), g = fin.goals, m = (label) => g.metrics.find((x) => x.label.indexOf(label) === 0);
    assert.strictEqual(m('Revenue, 2026 so far').value, rev(2026, 12), 'the month to date is counted'); assert.strictEqual(m('Revenue, 2026 so far').hint, 'December to date included');
    assert.deepStrictEqual([m('Goal through November').value, m('Goal through November').hint], [Math.round(40000000 * 11 / 12), '11 of 12 months of the 2026 goal'], 'the goal is for the full months only');
    assert.deepStrictEqual([m('Over (under)').value, m('Over (under)').status], [rev(2026, 12) - Math.round(40000000 * 11 / 12), 'green']);
    assert.deepStrictEqual([m('Goal for all of 2026').value, m('Growth goal').value, g.setBy], [40000000, 0.1, 'Chris Exec']);
    assert.deepStrictEqual(g.table.rows.map((x) => x.label), ['2025', '2026 so far, against the goal through November', '2026, full year', '2027', '2028', '2029', '2030']);
    assert.deepStrictEqual([g.table.rows[0].goal, g.table.rows[0].actual, g.table.rows[0].status, g.table.rows[3].goal, g.table.rows[3].actual], [30000000, rev(2025, 12), 'green', 44000000, null]);
    assert.deepStrictEqual(g.chart.series[0].points.map((p) => p.v), [30000000, 40000000, 44000000, 48400000, 53240000, 58564000]);
    assert.deepStrictEqual(g.chart.series[1].points.map((p) => p.v), [rev(2025, 12), rev(2026, 12), null, null, null, null]);
    assert.ok(fin.goalLine.status === 'green' && /above the goal through November/.test(fin.goalLine.text));
    assert.strictEqual(fin.status, before.status, 'ahead of the goal changes no colour'); assert.ok(!fin.why.some((t) => /behind/.test(t)));
    assert.ok(/8% of the month's revenue/.test(before.why[0]) && /8% of one month's share of the 2026 revenue goal/.test(fin.why[0]), 'once there is a goal, the month is judged against it');
    // a state has no goal: its tile says its own revenue for the same months, and the states add up to the company
    const st = (s) => f.pl.filter((x) => x.s === s && x.m.slice(0, 4) === '2026').reduce((t, x) => t + Math.round(x.rev), 0), m2 = (v) => '$' + (v / 1e6).toFixed(2) + 'M';
    const tx = area((await get(boss, 'TX')).body, 'financial'), ca = area((await get(boss, 'CA')).body, 'financial');
    assert.deepStrictEqual([tx.goalLine, ca.goalLine], [{ text: 'Revenue ' + m2(st('TX')) + ', 2026 so far' }, { text: 'Revenue ' + m2(st('CA')) + ', 2026 so far' }]);
    assert.ok(st('TX') > 0 && st('CA') > 0 && st('TX') + st('CA') <= rev(2026, 12));
    assert.deepStrictEqual([tx.goals.state, tx.goals.set, tx.goals.metrics.length, tx.goals.metrics[0].label, tx.goals.metrics[0].value], [true, undefined, 1, 'Revenue, 2026 so far', st('TX')], 'the goals are the company\'s, not a state\'s');
    assert.ok(/^\d+% of the company$/.test(tx.goals.metrics[0].hint));
    // far behind: yellow, said in the reasons and in Needs attention
    await setGoals(boss, { years: [{ y: 2026, goal: 80000000 }], growth: 0.1 });
    const late = (await get(boss)).body, lf = area(late, 'financial');
    assert.ok(lf.why.some((t) => /is \d+(\.\d)?% behind the goal through November/.test(t))); assert.strictEqual(lf.status, before.status === 'green' ? 'yellow' : before.status);
    assert.ok(late.alerts.some((a) => a.area === 'financial' && /behind the goal/.test(a.text))); assert.ok(/more than 5% behind the goal/.test(lf.how));
    assert.strictEqual(lf.goals.metrics.find((x) => /^Over/.test(x.label)).status, 'yellow');
    // in January no month of the new year is in yet: last year's result is shown
    const whole = (o) => D.cleanFacts(o).facts;   // as the figures are kept: whole dollars
    const goals = { years: { 2026: 80000000 }, growth: 0.1 }, jan = area(D.buildView(whole(Object.assign(sample(), { asOf: '2027-01-10' })), 'ALL', [], '2027-01-10', goals), 'financial').goals;
    assert.deepStrictEqual(jan.metrics.slice(0, 2).map((x) => x.label), ['Revenue, 2026', 'Goal for 2026']); assert.strictEqual(jan.metrics[0].value, rev(2026, 12));
    assert.deepStrictEqual(jan.table.rows.map((x) => x.label), ['2026', '2027', '2028', '2029', '2030', '2031']);
    const janTx = area(D.buildView(whole(Object.assign(sample(), { asOf: '2027-01-10' })), 'TX', [], '2027-01-10', goals), 'financial');
    assert.deepStrictEqual([janTx.goalLine.text, janTx.goals.metrics[0].label], ['Revenue ' + m2(st('TX')) + ', 2026', 'Revenue, 2026']);
    // a year the monthly figures no longer reach comes from the yearly totals
    const old = Object.assign(sample(), { yr: [{ y: 2025, s: 'TX', rev: 20000000 }, { y: 2025, s: 'CA', rev: 5000000 }, { y: 'x', rev: 1 }] }); old.pl = old.pl.filter((x) => x.m >= '2026-01');
    assert.deepStrictEqual(D.cleanFacts(old).facts.yr, [{ y: 2025, s: 'TX', rev: 20000000 }, { y: 2025, s: 'CA', rev: 5000000 }]);
    const row = (facts) => area(D.buildView(facts, 'ALL', [], '2026-12-21', { years: { 2025: 30000000 }, growth: 0 }), 'financial').goals.table.rows[0];
    assert.deepStrictEqual([row(D.cleanFacts(old).facts).actual, row(Object.assign(old, { yr: [] })).actual], [25000000, null]);
    // a state with no figures at all shows no revenue line
    assert.strictEqual(area(D.buildView(Object.assign(sample(), { pl: sample().pl.filter((x) => x.s !== 'CA') }), 'CA', [], '2026-12-21', goals), 'financial').goalLine, undefined);
    // and they can be taken away
    assert.strictEqual((await setGoals(boss, { years: [] })).status, 200); assert.strictEqual(area((await get(boss)).body, 'financial').goals.set, false);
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
