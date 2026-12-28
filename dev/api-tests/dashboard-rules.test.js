// The CEO Dashboard's rules as Travis set them on 2026-12-22, after going through the dashboard
// with the CEO (api/shared/dashboard.js). Every figure here is made up.
// Run: node dev/api-tests/dashboard-rules.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const sample = require('../dashboard/sample-facts');
const D = require(path.join(apiDir, 'shared', 'dashboard'));
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const DAY = '2026-12-21', CUR = '2026-12';
const area = (v, key) => v.areas.find((a) => a.key === key);
const metric = (a, label) => a.metrics.find((m) => m.label.indexOf(label) === 0);
const view = (facts, scope, opts) => { const o = opts || {}; return D.buildView(D.cleanFacts(facts).facts, scope || 'ALL', o.safety || [], DAY, o.goals || null, o.hours || null, o.links || null); };
const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 7));   // 2025-01 … 2026-12

// Profit and loss made to order: every month earns 1,000,000 and nets 200,000 in each state, unless `net` says otherwise
// for a month ({ '2026-11': -30000 }) or `wip` gives it a WIP adjustment. v1 = rows as they were before the WIP split.
function books(net, wip, v1) {
  const f = sample();
  f.pl = [];
  months.forEach((m) => ['TX', 'CA'].forEach((s) => {
    const n = (net && net[m] != null ? net[m] : 400000) / 2, w = (wip && wip[m] ? wip[m] : 0) / 2;
    const row = { m, s, rev: 1000000, cost: 1000000 - n - 30000, ovh: 30000, oth: 0 };
    f.pl.push(v1 ? row : Object.assign(row, { wip: w, sEq: 100000, cEq: 90000, sInd: 40000, cInd: 50000, sOvh: 30000, cOvh: 0, sHH: 0, cHH: 0 }));
  }));
  f.books = { glClosed: '2026-11', subClosed: '2026-11', payroll: '2026-12-12' };
  return f;
}
const fin = (f, scope, goals) => area(view(f, scope, { goals }), 'financial');

(async () => {
  await ok('Financial: green when the last month clears 8% of its revenue, and nothing is said', () => {
    const a = fin(books());
    assert.deepStrictEqual([a.status, a.why], ['green', []]);
    assert.ok(/Red: each of the last 3 full months lost money\. Yellow: the last full month lost money, or made less than 8% of one month's share of the year's revenue goal/.test(a.how));
  });
  await ok('Financial: yellow when the last full month makes less than the line, or loses money', () => {
    const thin = fin(books({ '2026-11': 100000 }));   // 8% of 2,000,000 is 160,000
    assert.deepStrictEqual([thin.status, thin.why], ['yellow', ['November made $100K, under the $160K line (8% of the month\'s revenue).']]);
    assert.strictEqual(metric(thin, 'Net income, Nov 2026').status, 'yellow');
    const loss = fin(books({ '2026-11': -30000 }));
    assert.deepStrictEqual([loss.status, loss.why], ['yellow', ['November lost $30K.']]);
    // one bad month a while back changes nothing: only the last full month counts for yellow
    assert.strictEqual(fin(books({ '2026-09': -500000 })).status, 'green');
    // and the month in progress is not judged at all
    assert.strictEqual(fin(books({ '2026-12': -500000 })).status, 'green');
  });
  await ok('Financial: red only when each of the last three full months lost money', () => {
    const red = fin(books({ '2026-09': -10000, '2026-10': -20000, '2026-11': -30000 }));
    assert.deepStrictEqual([red.status, red.why], ['red', ['Each of the last 3 months lost money: September $10K, October $20K, November $30K.']]);
    assert.strictEqual(fin(books({ '2026-10': -20000, '2026-11': -30000 })).status, 'yellow', 'two in a row is yellow');
    assert.strictEqual(fin(books({ '2026-08': -1, '2026-09': -1, '2026-10': -1 })).status, 'green', 'three in a row that ended is not red');
  });
  await ok('Financial: the company is judged against 8% of a month\'s share of the revenue goal, a state against its own revenue', () => {
    const goals = { years: { 2026: 25200000 }, growth: 0 };   // a month's share is 2,100,000: the line is 168,000 (and revenue is ahead of the goal)
    const a = fin(books({ '2026-11': 165000 }), 'ALL', goals);
    assert.deepStrictEqual([a.status, a.why], ['yellow', ['November made $165K, under the $168K line (8% of one month\'s share of the 2026 revenue goal).']]);
    assert.strictEqual(fin(books({ '2026-11': 170000 }), 'ALL', goals).status, 'green');
    assert.strictEqual(fin(books({ '2026-11': 165000 })).status, 'green', 'with no goal, 165,000 clears 8% of the month\'s 2,000,000');
    // a state has no goal: 8% of its own 1,000,000, before corporate overhead
    const tx = fin(books({ '2026-11': 100000 }), 'TX', goals);
    assert.deepStrictEqual([tx.status, tx.why[0]], ['yellow', 'November made $50K before corporate overhead, under the $80K line (8% of the month\'s revenue).']);
    assert.ok(/made less than 8% of its own revenue/.test(tx.how) && !/revenue goal/.test(tx.how));
    assert.strictEqual(fin(books({ '2026-11': 400000 }), 'TX', goals).status, 'green');
  });
  await ok('Financial: the opened area says how much of the month was the WIP adjustment, the main view does not; both say when the month is not closed', () => {
    const wipped = books({ '2026-11': -1700000 }, { '2026-11': -2200000 }), a = fin(wipped);
    assert.deepStrictEqual([a.why, a.whyMore], [['November lost $1.70M.'], ['November lost $1.70M. That is after a WIP adjustment of -$2.20M; before it the month made $500K.']]);
    assert.deepStrictEqual(view(wipped).alerts.filter((x) => x.area === 'financial').map((x) => x.text), ['November lost $1.70M.'], 'Needs attention says it the short way too');
    assert.strictEqual(metric(a, 'Net income, Nov 2026').hint, 'after a WIP adjustment of -$2.20M');
    const up = fin(books({ '2026-11': 100000 }, { '2026-11': 300000 }));
    assert.ok(/That is after a WIP adjustment of \+\$300K; before it the month lost \$200K\.$/.test(up.whyMore[0]) && !/WIP/.test(up.why[0]));
    const reds = fin(books({ '2026-09': -10000, '2026-10': -20000, '2026-11': -30000 }, { '2026-10': -50000 }));
    assert.deepStrictEqual([reds.why, reds.whyMore], [['Each of the last 3 months lost money: September $10K, October $20K, November $30K.'], ['Each of the last 3 months lost money: September $10K, October $20K, November $30K. WIP adjustments over those months came to -$50K.']]);
    const open = books({ '2026-11': -30000 }); open.books.subClosed = '2026-10';
    assert.deepStrictEqual([fin(open).why[0], fin(open).whyMore], ['November lost $30K. November is not closed in the books yet, so this can change.', undefined], 'with no WIP adjustment there is one way to say it');
    const both = books({ '2026-11': -1700000 }, { '2026-11': -2200000 }); both.books.subClosed = '2026-10';
    assert.deepStrictEqual([fin(both).why[0], fin(both).whyMore[0]], ['November lost $1.70M. November is not closed in the books yet, so this can change.', 'November lost $1.70M. That is after a WIP adjustment of -$2.20M; before it the month made $500K. November is not closed in the books yet, so this can change.']);
    assert.ok(fin(open).table.rows.find((r) => r.m === '2026-11').flag === 'not closed yet' && fin(open).table.rows[0].flag === 'month in progress');
    const three = books({ '2026-09': -1, '2026-10': -1, '2026-11': -1 }); three.books.subClosed = '2026-09';
    assert.ok(/October and November are not closed in the books yet, so this can change\.$/.test(fin(three).why[0]));
  });
  await ok('Financial: Billed, WIP adjustment and Revenue sit side by side by month, and overhead is spent, charged and not covered', () => {
    const a = fin(books(null, { '2026-11': -200000 }));
    assert.deepStrictEqual(a.table.cols.map((c) => c.k), ['m', 'billed', 'wip', 'rev', 'net', 'nm', 'cost', 'ovh', 'other', 'flag']);
    const nov = a.table.rows.find((r) => r.m === '2026-11');
    assert.deepStrictEqual([nov.billed, nov.wip, nov.rev], [2200000, -200000, 2000000], 'billed plus the adjustment is the revenue');
    // 12 months of the year (December counted whole here): spent 170,000 a state a month, charged 140,000
    assert.deepStrictEqual(['Overhead spent', 'Charged to jobs', 'Overhead not covered'].map((l) => metric(a, l).value), [12 * 2 * 170000, 12 * 2 * 140000, 12 * 2 * 30000]);
    assert.strictEqual(metric(a, 'Billed, 2026 so far').value, 24000000 + 200000); assert.strictEqual(metric(a, 'Other income').value, 0);
    const t = a.tables[0];
    assert.deepStrictEqual([t.title, t.rows.map((r) => [r.name, r.spent, r.charged, r.gap])], ['Overhead by area, 2026 so far', [['Equipment', 2400000, 2160000, 240000], ['Shop, project management and safety', 960000, 1200000, -240000], ['Office overhead', 720000, 0, 720000]]]);
    assert.deepStrictEqual(t.foot, [{ name: 'Total', spent: 4080000, charged: 3360000, gap: 720000 }]);
    // figures from before the split still draw, without the new columns
    const old = fin(books(null, null, true));
    assert.deepStrictEqual(old.table.cols.map((c) => c.k), ['m', 'rev', 'net', 'nm', 'cost', 'ovh', 'other', 'flag']);
    assert.ok(!metric(old, 'Billed') && !metric(old, 'Overhead spent') && metric(old, 'Overhead not covered').value === 720000 && old.tables.length === 0);
    assert.ok(!/WIP/.test(fin(books({ '2026-11': -30000 }, null, true)).why[0]));
  });
  await ok('Financial: one chart, monthly bars with the rolling 12-month net income as a line', () => {
    const a = fin(books({ '2026-11': -800000 }));
    assert.deepStrictEqual([a.chart.series.map((s) => s.name), a.chart.line.name], [['Revenue', 'Net income'], 'Net income, rolling 12 months']);
    const pt = (m) => a.chart.line.points.find((p) => p.m === m).v;
    assert.deepStrictEqual([pt('2025-12'), pt('2026-10'), pt('2026-11'), pt(CUR)], [12 * 400000, 12 * 400000, 11 * 400000 - 800000, null], 'the month in progress has no point');
    assert.strictEqual(metric(a, 'Net income, last 12 months').value, 11 * 400000 - 800000);
    // where the figures do not reach back a full year, the line simply starts later
    const short = books(); short.pl = short.pl.filter((x) => x.m >= '2025-06');
    assert.deepStrictEqual(fin(short).chart.line.points.slice(0, 6).map((p) => p.v), [null, null, null, null, null, 12 * 400000]);
  });
  await ok('Production: judged on what was billed for each labor hour, with billed per full-time employee', () => {
    // revenue falls in the autumn only because of WIP adjustments: billed per hour is flat, so nothing is raised
    const f = books(null, { '2026-09': -600000, '2026-10': -600000, '2026-11': -600000 });
    f.pl.forEach((x) => { if (x.wip) x.rev += x.wip; });   // the adjustment took revenue off; billed stayed 1,000,000
    f.labor = months.slice(11).flatMap((m) => [{ m, s: 'TX', reg: 4000, ot: 1000, amt: 1, people: 1, sreg: 0, sot: 0, xreg: 0, xot: 0 }, { m, s: 'CA', reg: 4000, ot: 1000, amt: 1, people: 1, sreg: 0, sot: 0, xreg: 0, xot: 0 }]);
    const p = area(view(f), 'production');
    assert.deepStrictEqual([p.status, p.why, p.value, p.sub], ['green', [], 200, 'Billed per hourly labor hour, last 3 months']);
    assert.strictEqual(metric(p, 'Revenue per labor hour, last 3 months').value, 140, 'revenue is shown beside it, after the adjustment');
    assert.strictEqual(metric(p, 'Billed per full-time employee').value, 24000000 / (120000 / 2080));
    assert.deepStrictEqual(p.table.cols.map((c) => c.k), ['m', 'billed', 'hrs', 'per', 'revPer']);
    // billed itself falling is still raised
    const low = books(); low.labor = f.labor; low.pl.forEach((x) => { if (x.m >= '2026-09' && x.m <= '2026-11') x.rev = 700000; });
    assert.deepStrictEqual([area(view(low), 'production').status, area(view(low), 'production').why], ['yellow', ['Billed per labor hour is down 24% on the last 12 months.']]);
    // before the split there is only revenue to go on, and it says so
    const old = books(null, null, true); old.labor = f.labor.map((x) => ({ m: x.m, s: x.s, reg: x.reg, ot: x.ot, amt: 1, people: 1 }));
    assert.strictEqual(area(view(old), 'production').sub, 'Revenue per hourly labor hour, last 3 months');
  });
  await ok('Labor: field and shop apart, coloured on all hours together, with the jobs that have the most overtime', () => {
    const v = view(sample()), a = area(v, 'labor');
    // September to November, both states: 36,000 regular and 10,800 overtime. Shop: 6,900 regular, 3,540 overtime. Other: 1,650 and 150.
    assert.strictEqual(a.status, 'yellow'); assert.strictEqual(a.why[0], 'Overtime is 23% of hourly hours over the last 3 months. Shop time is at 34% and field time at 21%.');
    assert.strictEqual(metric(a, 'Shop overtime').hint, '3,540 of 10,440 hours on machines and shop jobs'); assert.strictEqual(metric(a, 'Field overtime').hint, '7,110 of 34,560 hours on jobs');
    const split = a.tables.find((t) => t.title === 'Field and shop, by month'), nov = split.rows.find((r) => r.m === '2026-11');
    assert.deepStrictEqual([nov.field, nov.shop, nov.other], [15600 - 3480 - 600, 3480, 600], 'field is what is left after shop and other');
    const jobs = a.tables.find((t) => /^Jobs with the most overtime, September to November 2026$/.test(t.title));
    assert.deepStrictEqual(jobs.rows.map((r) => [r.name, r.ot]), [['26-901-03 SAMPLE LOGISTICS PARK', 3100], ['26-903-03 EXAMPLE DATA CENTER PAD', 1400], ['25-902-02 MADE-UP INDUSTRIAL', 380], ['26-904-03 PLACEHOLDER RETAIL', 90]]);
    assert.ok(/Nobody is named and no pay is shown/.test(jobs.note) && !/amt|pay/i.test(jobs.cols.map((c) => c.k).join()));
    const ca = area(view(sample(), 'CA'), 'labor');
    assert.deepStrictEqual(ca.tables.find((t) => /^Jobs with/.test(t.title)).rows.map((r) => r.name), ['25-902-02 MADE-UP INDUSTRIAL'], 'a state lists its own jobs');
    // shop time alone being high does not change the colour: it is the whole that is judged
    const f = sample(); f.labor.forEach((x) => { x.ot = 500; x.sreg = 1000; x.sot = 450; });
    assert.strictEqual(area(view(f), 'labor').status, 'green');
    const many = sample(); many.otJobs = Array.from({ length: 25 }, (_, i) => ({ job: '26-9' + i, name: 'JOB', s: 'TX', reg: 100, ot: i }));
    assert.strictEqual(area(view(many), 'labor').tables.find((t) => /^Jobs with/.test(t.title)).rows.length, 10, 'ten jobs at most');
  });
  await ok('Cash flow: retention is on the tile, split into finished and running jobs, and nearly billed jobs with none on record are listed', () => {
    const f = sample();
    f.jobs.push({ job: '26-906-02', name: 'NEARLY DONE', s: 'CA', pm: 'Cal Manager', contract: 600000, orig: 600000, billed: 570000, recd: 500000, retain: 0, cost: 500000, est: 520000, origEst: 520000, cost90: 30000, start: '2026-05', close: '' });
    const a = area(view(f), 'cash');
    assert.deepStrictEqual(a.goalLine, { text: 'Retention owed to us $2.10M' });
    // running = what the listed jobs under 98% billed hold (450 + 200 + 30 + 240 thousand); the rest of the books' total is on finished jobs
    assert.deepStrictEqual(['Retention owed to us', 'Retention on finished jobs', 'Retention on jobs still being billed'].map((l) => metric(a, l).value), [2100000, 1180000, 920000]);
    assert.ok(!a.metrics.some((m) => /retainage/i.test(m.label + m.hint)), 'the word is retention');
    const t = a.tables.find((x) => /^Nearly billed out/.test(x.title));
    assert.deepStrictEqual([t.rows.map((r) => [r.name, r.left, Math.round(r.billedPct * 100)]), t.foot], [[['26-906-02 NEARLY DONE', 30000, 95]], [{ name: 'Total, 1 job', left: 30000 }]]);
    assert.ok(/the books cannot say which/.test(t.lead));
    assert.ok(a.tables.indexOf(t) < a.tables.findIndex((x) => /^Billed ahead/.test(x.title)));
    // a job with retention recorded, or one fully billed, is not on that list; a state has its own retention
    assert.ok(!area(view(sample()), 'cash').tables.some((x) => /^Nearly billed out/.test(x.title)));
    const tx = area(view(f, 'TX'), 'cash');
    assert.deepStrictEqual([tx.goalLine.text, metric(tx, 'Retention on jobs still').value, tx.status], ['Retention owed to us $1.70M', 680000, 'green']);
  });
  await ok('Job list: red and yellow first, then the newest start, ten shown before Show all, with the retention each job holds', () => {
    const f = sample();
    for (let i = 0; i < 12; i++) f.jobs.push({ job: '26-95' + String(i).padStart(2, '0') + '-03', name: 'GREEN JOB ' + i, s: 'TX', pm: '', contract: 1000000 + i, orig: 1000000, billed: 500000, recd: 0, retain: i * 1000, cost: 400000, est: 800000, origEst: 800000, cost90: 50000, start: '2026-' + String(i + 1).padStart(2, '0'), close: '' });
    const links = { '26-903-03': 'https://example.com/projects/77' };
    const p = area(view(f, 'ALL', { links }), 'projects'), t = p.table;
    assert.deepStrictEqual(t.rows.slice(0, 2).map((r) => [r.job, r.status]), [['26-903-03', 'red'], ['26-904-03', 'yellow']]);
    assert.deepStrictEqual(t.rows.slice(2, 6).map((r) => r.start), ['2026-12', '2026-11', '2026-10', '2026-09'], 'then the newest start first');
    assert.strictEqual(t.rows[t.rows.length - 1].job, '25-902-02', 'the oldest start is last');
    assert.deepStrictEqual([t.limit, t.all, t.rows.length], [10, 'Show all 16 jobs', 16]);
    assert.ok(t.cols.some((c) => c.k === 'retain' && c.label === 'Retention held') && t.rows[0].retain === 200000);
    assert.deepStrictEqual([t.rows[0].link, t.rows[1].link], ['https://example.com/projects/77', undefined], 'a job links to Clue when its address is known');
    assert.ok(/open it in Clue/.test(t.lead));
    // one address for every job (the budgets page), which is what the live site passes; no address, no links and no line about them
    const all = area(view(f, 'ALL', { links: 'https://example.com/budgets' }), 'projects').table, none = area(view(f), 'projects').table;
    assert.ok(all.rows.length === 16 && all.rows.every((r) => r.link === 'https://example.com/budgets') && /project budgets and job cost page in Clue/.test(all.lead));
    assert.ok(none.rows.every((r) => r.link === undefined) && !('lead' in none));
    assert.deepStrictEqual([all.title, all.limit, all.all, all.cols.length], [t.title, 10, 'Show all 16 jobs', t.cols.length]);
  });
  await ok('Safety: reports are counted by type, and a near miss alone does not turn it yellow', () => {
    const ago = (n) => new Date(Date.parse(DAY) - n * 86400000).toISOString().slice(0, 10), jha = { kind: 'jha', date: ago(1), s: 'TX', job: '', name: '' };
    const near = { kind: 'incident', date: ago(5), s: 'TX', job: '26-901-03', name: 'SAMPLE LOGISTICS PARK', types: ['Near Miss'] }, dmg = { kind: 'incident', date: ago(12), s: 'TX', job: '26-903-03', name: 'EXAMPLE DATA CENTER PAD', types: ['Property Damage'] };
    const only = area(view(sample(), 'ALL', { safety: [jha, near, Object.assign({}, near, { date: ago(8), types: ['near miss'] })] }), 'safety');
    assert.deepStrictEqual([only.status, only.why], ['green', []]);
    assert.deepStrictEqual([metric(only, 'Incident reports, last 30 days').value, metric(only, 'Incident reports, last 30 days').status], [2, undefined], 'they are still counted, just not flagged');
    const v = view(sample(), 'ALL', { safety: [jha, near, dmg, { kind: 'incident', date: ago(200), s: 'CA', job: '', name: '', types: ['Near Miss', 'Property Damage'] }] }), a = area(v, 'safety');
    assert.deepStrictEqual([a.status, a.why], ['yellow', ['1 incident report in the last 30 days, not counting 1 near miss.']]);
    assert.deepStrictEqual(a.tables[0].rows.map((r) => [r.type, r.d30, r.d90, r.d365]), [['Near Miss', 1, 1, 2], ['Property Damage', 1, 1, 2]]);
    assert.deepStrictEqual(v.alerts.filter((x) => x.area === 'safety').map((x) => x.text), ['1 incident report in the last 30 days, not counting 1 near miss.', 'Property Damage reported at EXAMPLE DATA CENTER PAD'], 'the near miss is not in Needs attention');
    // a near miss that also damaged something counts, and an injury is still red
    assert.strictEqual(area(view(sample(), 'ALL', { safety: [jha, Object.assign({}, near, { types: ['Near Miss', 'Property Damage'] })] }), 'safety').status, 'yellow');
    assert.strictEqual(area(view(sample(), 'ALL', { safety: [jha, Object.assign({}, near, { types: ['Injury'] })] }), 'safety').status, 'red');
  });
  await ok('Equipment: a machine is in the state of its division, on Clue\'s hours, with Vista hours for one that sends none', () => {
    const hours = sample.hours(), all = area(view(sample(), 'ALL', { hours }), 'equipment');
    assert.deepStrictEqual([metric(all, 'Owned heavy machines').value, metric(all, 'Owned heavy machines').hint, metric(all, 'Machines sending hours').value], [11, '1 with no division in Clue', '7 of 11']);
    // the seven that send hours run 1.3 times what jobs are charged; the others have no hours either way
    const run = [75, 117, 130, 125, 133, 120, 110].map((h) => Math.round(h * 1.3)), h3 = 3 * run.reduce((a, b) => a + b, 0);
    assert.strictEqual(metric(all, 'Machine hours, last 3 months').value, h3);
    assert.strictEqual(all.value, h3 / (11 * (22 + 22 + 21) * 8), 'against 8 hours a working day for every machine');
    assert.ok(Math.abs(metric(all, 'Idling, share of running hours').value - 0.2) < 0.01);
    assert.strictEqual(metric(all, 'No hours in 90 days').value, 4);
    const quiet = all.tables.find((t) => t.title === 'Machines on Vista hours');
    assert.deepStrictEqual(quiet.rows.map((r) => [r.name, /^Not found/.test(r.why)]), [['657-9005 SCRAPER', false], ['657-9006 SCRAPER', false], ['657-9007 SCRAPER', false], ['D8-9011 DOZER', true]]);
    assert.ok(/through Dec 21, 2026/.test(all.note));
    // a state counts the machines whose division is that state: every fourth one is in California
    const tx = area(view(sample(), 'TX', { hours }), 'equipment'), ca = area(view(sample(), 'CA', { hours }), 'equipment');
    assert.deepStrictEqual([metric(tx, 'Owned heavy machines').value, metric(ca, 'Owned heavy machines').value, tx.fmt, ca.fmt], [8, 2, 'pct', 'pct']);
    assert.strictEqual(metric(tx, 'Machine hours, last 3 months').value + metric(ca, 'Machine hours, last 3 months').value, h3, 'the two states add up when every machine that runs has a division');
    assert.deepStrictEqual(ca.table.rows.map((r) => [r.name, r.units]), [['Blades - 772', 1], ['Scrapers - 657', 1]]);
    assert.ok(tx.why.every((w) => !/fleet/i.test(w)));
  });
  await ok('Equipment: before Clue\'s hours are read, the Vista hours stand in and a state shows hours only', () => {
    const all = area(view(sample()), 'equipment');
    assert.deepStrictEqual([metric(all, 'Machines sending hours').value, metric(all, 'Machine hours, last 3 months').value], ['0 of 11', 3 * (75 + 117 + 130 + 125 + 133 + 120 + 110)]);
    const tx = area(view(sample(), 'TX'), 'equipment');
    assert.deepStrictEqual([tx.fmt, tx.sub, tx.metrics.length, tx.table], ['num', 'Machine hours on this state\'s jobs, last 3 months', 1, null]);
    assert.ok(/have not been read yet: tap Update now/.test(tx.note));
    // while the year is still being read in pieces, Clue's hours are not used yet (the divisions are)
    const part = sample.hours(); part.hist = '2026-10';
    const half = area(view(sample(), 'ALL', { hours: part }), 'equipment');
    assert.deepStrictEqual([metric(half, 'Machines sending hours').value, metric(half, 'Owned heavy machines').hint], ['0 of 11', '1 with no division in Clue']);
    assert.strictEqual(metric(area(view(sample(), 'CA', { hours: part }), 'equipment'), 'Owned heavy machines').value, 2);
    // figures from before machines came one by one: the old totals
    const old = sample(); delete old.eqU; old.v = 1;
    assert.deepStrictEqual([metric(area(view(old), 'equipment'), 'Owned heavy machines').value, D.cleanFacts(old).facts.v], [36, 1]);
  });
  await ok('Maintenance: the same machines and hours as Equipment, repairs split three ways, and no machine raised', () => {
    const hours = sample.hours(), v = view(sample(), 'ALL', { hours }), m = area(v, 'maintenance'), e = area(v, 'equipment');
    const c3 = 66100 * 3 + 25800 * 1.5 * 2;   // every machine's repairs for three months, and the scraper's jump in October and November
    assert.strictEqual(metric(m, 'Repairs, last 3 months').value, c3);
    assert.strictEqual(m.value, c3 / metric(e, 'Machine hours, last 3 months').value, 'divided by the hours Equipment shows');
    assert.deepStrictEqual(m.table.cols.map((c) => c.label), ['Machine', 'Repairs', 'Shop labor', 'Parts', 'Outside repairs', 'Hours', 'Per hour']);
    const top = m.table.rows[0];
    assert.deepStrictEqual([top.unit, top.maint365, top.labor + top.parts + top.outside, top.hrs365], ['657-9001 SCRAPER', 309600, 309600, Math.round(75 * 1.3) * 12 + Math.round(Math.round(75 * 1.3) * 0.65)]);
    assert.ok(m.table.rows.every((r) => r.status === undefined) && !v.alerts.some((a) => a.area === 'maintenance' && /657-/.test(a.text)));
    assert.ok(/No single machine changes the colour/.test(m.how));
    const ca = area(view(sample(), 'CA', { hours }), 'maintenance');
    assert.deepStrictEqual(ca.table.rows.map((r) => r.unit), ['657-9004 SCRAPER', '772-9004 BLADE'], 'a state has the machines in its division');
    // with no hours read yet a state falls back on the repairs booked to its accounts
    assert.strictEqual(metric(area(view(sample(), 'CA'), 'maintenance'), 'Repairs, last 3 months').value, 210000);
  });
  await ok('the figures keep the new fields and nothing else, and older figures stay as they were', () => {
    const f = sample(); f.pl[0].junk = 1; f.eqU[0].junk = 1; f.eqU[0].m[0].junk = 1; f.otJobs.push({ name: 'no job number' }); f.labor[0].junk = 1;
    const got = D.cleanFacts(f).facts;
    assert.strictEqual(got.v, 2); assert.ok(!/junk/.test(JSON.stringify(got)));
    assert.deepStrictEqual(Object.keys(got.pl[0]), ['m', 's', 'rev', 'cost', 'ovh', 'oth', 'wip', 'sEq', 'cEq', 'sInd', 'cInd', 'sOvh', 'cOvh', 'sHH', 'cHH']);
    assert.deepStrictEqual(Object.keys(got.eqU[0]), ['unit', 'name', 'cat', 'serial', 'labor', 'parts', 'outside', 'h90', 'h365', 'm']);
    assert.deepStrictEqual([got.eqU.length, got.otJobs.length, Object.keys(got.labor[0]).length], [11, 4, 10]);
    const old = books(null, null, true); delete old.eqU; delete old.otJobs; old.labor = old.labor.map((x) => ({ m: x.m, s: x.s, reg: x.reg, ot: x.ot, amt: x.amt, people: x.people }));
    const was = D.cleanFacts(old).facts;
    assert.deepStrictEqual([was.v, Object.keys(was.pl[0]), Object.keys(was.labor[0]), was.eqU, was.otJobs], [1, ['m', 's', 'rev', 'cost', 'ovh', 'oth'], ['m', 's', 'reg', 'ot', 'amt', 'people'], [], []]);
    assert.strictEqual(D.buildView(was, 'ALL', [], DAY, null).v, 1); assert.strictEqual(view(sample()).v, 2);
  });
  console.log(passed + ' passed');
})();
