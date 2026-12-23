// Checks of the CEO Dashboard's nightly update (nightly/lib) against a stand-in for
// Vista and for the app's database. Nothing here reaches either; the figures are made up.
// Run: node dev/api-tests/nightly.test.js api
const assert = require('assert');
const path = require('path');
const root = path.resolve(process.argv[2], '..');
const { queries, dates } = require(path.join(root, 'nightly', 'lib', 'queries'));
const { factsFromRaw } = require(path.join(root, 'nightly', 'lib', 'facts'));
const { refresh, plain, dayIn, wanted, ASK_ID } = require(path.join(root, 'nightly', 'lib', 'refresh'));
const D = require(path.join(root, 'api', 'shared', 'dashboard'));
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });

// What a night's queries answer, made up: 13 months of everything.
const NOW = new Date('2026-12-21T09:00:00Z');
const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 7));
const last13 = months.slice(11);
const answers = () => ({
  yr: '2024|CA|9000000;2024|TX|30000000',
  pl: months.map((m) => [m + '|CA|900000|760000|30000|0', m + '|CO|0|0|180000|-10000', m + '|TX|3000000|2500000|60000|-5000'].join(';')).join(';'),
  bal: '1003-|Operating|600000;1016-|Money market|6400000;1120-|Receivables|5200000;1160-|Retentions|2100000;1350-|Costs in excess|150000;2010-|Payables|-1500000;2700-|Billings in excess|-8200000',
  cashTrend: last13.map((m, i) => m + '|' + (6000000 + i * 90000)).join(';'),
  ap: '1200000|250000|40000|10000',
  aging: 'CA|900000|200000|60000|0|100000|400000|-20000;TX|2600000|700000|300000|250000|90000|1700000|0',
  late: 'TX|Sample Developer LLC|26-901-03-|250000|74',
  jobs: '26-901-03-|SAMPLE LOGISTICS PARK|TX|Pat Manager|9000000|8500000|4500000|3900000|450000|3600000|7600000|7200000|1500000|2026-06|2027-08-15;25-902-02-|MADE-UP INDUSTRIAL|CA|Cal Manager|3000000|2600000|2400000|2100000|240000|1900000|2400000|2100000|200000|2025-09|',
  cats: '500|Scrapers - 657|30|4|9000|36000|2600000;700|Blades - 772|4|0|1500|6200|150000',
  top12: '657-9001|SCRAPER|310000|900',
  hrsM: last13.map((m) => m + '|CA|900;' + m + '|TX|3600').join(';'),
  maintM: last13.map((m) => m + '|CA|50000;' + m + '|CO|100000;' + m + '|TX|250000').join(';'),
  labor: last13.map((m) => m + '|CA|3000|400|140000|22;' + m + '|TX|9000|1500|330000|70').join(';'),
  glClosed: '2026-06', subClosed: '2026-09', payroll: '2026-12-12',
});
// stand-ins: `run` answers each query with its own columns; the store is two documents
function world(a, opts) {
  const o = opts || {}, asked = [], docs = { facts: o.facts || null, note: null }, qs = queries('2026-12-21');
  return {
    asked, docs,
    run: async (sql) => {
      asked.push(sql);
      const q = qs.find((x) => x.sql === sql); assert.ok(q, 'only the written queries are run');
      if (o.failOn === q.name) throw new Error(o.error || 'Login failed for user \'svc_dash\'. password=hunter2 server=example-sql.invalid');
      const row = {}; q.cols.forEach((c) => { row[c] = a[c]; }); return row;
    },
    store: { read: async () => docs.facts, save: async (d) => { docs.facts = d; }, note: async (n) => { docs.note = n; } },
  };
}

(async () => {
  await ok('the queries only read, and every date in them is worked out from the day', async () => {
    const qs = queries('2026-12-21');
    assert.deepStrictEqual(qs.map((q) => q.cols.join(',')), ['pl,yr', 'bal,cashTrend,ap', 'aging,late', 'jobs', 'cats,top12,hrsM,maintM,units,unitM', 'labor,otJobs', 'glClosed,subClosed,payroll']);
    qs.forEach((q) => {
      assert.ok(/^(SELECT|WITH)\b/.test(q.sql), q.name + ' starts with SELECT or WITH');
      assert.ok(!/\b(INSERT|UPDATE|DELETE|MERGE|EXEC|EXECUTE|DROP|ALTER|CREATE|TRUNCATE|GRANT|INTO)\b/i.test(q.sql), q.name + ' changes nothing');
      assert.ok(!/;/.test(q.sql.replace(/'[^']*'/g, '')), q.name + ' is one statement');
      assert.ok(!/\$\{|undefined|NaN/.test(q.sql), q.name + ' has every date filled in');
    });
    assert.deepStrictEqual(dates('2026-12-21'), { ASOF: '2026-12-21', CUR: '2026-12-01', P1: '2025-01-01', Y0: '2019-01-01', D12: '2025-12-01', PL0: '2024-12-01', Q: '2026-10-01', Q1: '2026-09-01', T90: '2026-09-22', T365: '2025-12-21' });
    // profit and loss reaches back 24 months or to January of last year, whichever is earlier, so the rolling year is always whole
    assert.deepStrictEqual([dates('2027-01-05').PL0, dates('2026-06-15').PL0, dates('2026-01-31').PL0], ['2025-01-01', '2024-06-01', '2024-01-01']);
    assert.ok(/b\.Mth >= '2024-12-01' AND b\.Mth <= '2026-12-01'/.test(qs[0].sql));
    assert.ok(/RTRIM\(a\.Part1\) = '4099' THEN -b\.NetActivity/.test(qs[0].sql) && /x\.wip,'\|',x\.sEq,'\|',x\.cEq/.test(qs[0].sql), 'the WIP adjustment and overhead by area come in the same rows');
    assert.ok(/h\.PostDate>='2026-09-01' AND h\.PostDate<'2026-12-01'/.test(qs[5].sql) && /h\.Job NOT LIKE '00-%'/.test(qs[5].sql), 'overtime by job is for the last 3 full months, real jobs only');
    assert.ok(!/Employee[^)]*\|/.test(qs[5].sql.split('otJobs')[0].split('FROM (SELECT TOP 40')[1]), 'overtime by job carries no person');
    assert.deepStrictEqual([dates('2027-01-05').CUR, dates('2027-01-05').P1, dates('2027-01-05').D12, dates('2027-01-05').Q], ['2027-01-01', '2026-01-01', '2026-01-01', '2026-11-01'], 'across the year end');
    assert.strictEqual(dates('2027-03-31').Q, '2027-01-01'); assert.strictEqual(dates('2028-02-29').D12, '2027-02-01');
    assert.throws(() => queries("2026-12-21'; DROP TABLE x --")); assert.throws(() => queries(''));
    assert.ok(/BeginMth <= '2026-01-01'/.test(queries('2027-01-05')[1].sql), 'balances start from a fiscal year that exists');
    assert.ok(/b\.Mth >= '2020-01-01' AND b\.Mth < '2026-01-01'/.test(queries('2027-01-05')[0].sql), 'the years before the monthly figures come as yearly revenue');
  });
  await ok('the answers become the figures the dashboard reads', async () => {
    const f = factsFromRaw(Object.assign({ asOf: '2026-12-21' }, answers()));
    assert.deepStrictEqual(f.books, { glClosed: '2026-06', subClosed: '2026-09', payroll: '2026-12-12' });
    assert.deepStrictEqual(f.yr, [{ y: 2024, s: 'CA', rev: 9000000 }, { y: 2024, s: 'TX', rev: 30000000 }]);
    assert.deepStrictEqual(factsFromRaw(Object.assign({ asOf: '2026-12-21' }, answers(), { yr: '' })).yr, [], 'no earlier years is not an error');
    assert.deepStrictEqual(f.cash.bank, [{ name: 'Operating', bal: 600000 }, { name: 'Money market', bal: 6400000 }]);
    assert.deepStrictEqual([f.cash.ar, f.cash.ret, f.cash.ap, f.cash.under, f.cash.over, f.cash.trend.length], [5200000, 2100000, 1500000, 150000, 8200000, 13]);
    assert.strictEqual(f.jobs[0].job, '26-901-03', 'without the trailing dash'); assert.strictEqual(f.jobs[1].close, '');
    const dec = f.eqM.filter((x) => x.m === '2026-12');
    assert.deepStrictEqual(dec, [{ m: '2026-12', s: 'CA', hrs: 900, maint: 70000 }, { m: '2026-12', s: 'TX', hrs: 3600, maint: 330000 }], 'repairs with no state are shared out by machine hours');
    assert.ok(!D.cleanFacts(f).error);
    assert.strictEqual(D.buildView(D.cleanFacts(f).facts, 'ALL', [], '2026-12-21').areas.length, 9);
  });
  await ok('the newer answers bring the WIP adjustment, overhead by area, every machine, shop time and overtime by job', async () => {
    const a = answers();
    a.pl = months.map((m) => [m + '|CA|900000|760000|30000|0|-10000|90000|80000|30000|20000|10000|0|0|0', m + '|CO|0|0|180000|-10000|0|0|0|0|0|480000|320000|30000|10000', m + '|TX|3000000|2500000|60000|-5000|100000|300000|280000|60000|40000|20000|0|0|0'].join(';')).join(';');
    a.units = '657-9001|SCRAPER, 657G|500|150000|120000|30000|225|900|SN70001;772-9004|BLADE|700|20000|16000|4000|400|1600|';
    a.unitM = last13.map((m) => '657-9001|' + m + '|75|25000').join(';') + ';772-9004|2026-11|133|3300';
    a.labor = last13.map((m) => m + '|CA|3000|400|140000|22|300|80|150|0;' + m + '|TX|9000|1500|330000|70|2000|500|400|50').join(';');
    a.otJobs = '26-901-03-|SAMPLE LOGISTICS PARK|TX|9000|3100;25-902-02-|MADE-UP INDUSTRIAL|CA|4200|380';
    const f = factsFromRaw(Object.assign({ asOf: '2026-12-21' }, a));
    assert.strictEqual(f.v, 2);
    assert.deepStrictEqual(f.pl[2], { m: '2025-01', s: 'TX', rev: 3000000, cost: 2500000, ovh: 60000, oth: -5000, wip: 100000, sEq: 300000, cEq: 280000, sInd: 60000, cInd: 40000, sOvh: 20000, cOvh: 0, sHH: 0, cHH: 0 });
    assert.deepStrictEqual([f.eqU.length, f.eqU[0].unit, f.eqU[0].name, f.eqU[0].serial, f.eqU[0].labor + f.eqU[0].parts + f.eqU[0].outside, f.eqU[0].m.length, f.eqU[1].serial, f.eqU[1].m], [2, '657-9001', 'SCRAPER, 657G', 'SN70001', 300000, 13, '', [{ m: '2026-11', hrs: 133, maint: 3300 }]]);
    assert.deepStrictEqual(f.labor[1], { m: '2025-12', s: 'TX', reg: 9000, ot: 1500, amt: 330000, people: 70, sreg: 2000, sot: 500, xreg: 400, xot: 50 });
    assert.deepStrictEqual(f.otJobs, [{ job: '26-901-03', name: 'SAMPLE LOGISTICS PARK', s: 'TX', reg: 9000, ot: 3100 }, { job: '25-902-02', name: 'MADE-UP INDUSTRIAL', s: 'CA', reg: 4200, ot: 380 }]);
    const kept = D.cleanFacts(f); assert.ok(!kept.error); assert.deepStrictEqual([kept.facts.v, kept.facts.eqU.length, kept.facts.pl[2].wip], [2, 2, 100000]);
    // answers from before all this still make figures, marked as the older kind
    const old = factsFromRaw(Object.assign({ asOf: '2026-12-21' }, answers()));
    assert.deepStrictEqual([old.v, old.eqU, old.otJobs, Object.keys(old.pl[0]), Object.keys(old.labor[0])], [1, [], [], ['m', 's', 'rev', 'cost', 'ovh', 'oth'], ['m', 's', 'reg', 'ot', 'amt', 'people']]);
  });
  await ok('"Update now": an ask is run once, when it is newer than the last update and still fresh', async () => {
    const now = new Date('2026-12-21T15:10:00Z'), ask = { id: ASK_ID, at: '2026-12-21T15:08:30.000Z', by: 'Chris Exec' };
    assert.strictEqual(ASK_ID, 'dashboard-refresh-ask');
    assert.strictEqual(wanted(ask, { at: '2026-12-21T09:00:05.000Z', ok: true }, now), true, 'asked after this morning\'s update');
    assert.strictEqual(wanted(ask, null, now), true, 'no update has ever run');
    assert.strictEqual(wanted(ask, { at: '2026-12-21T15:09:40.000Z', ok: true }, now), false, 'already done');
    assert.strictEqual(wanted(ask, { at: '2026-12-21T15:09:40.000Z', ok: false, error: 'x' }, now), false, 'a failed update is not tried again every two minutes');
    assert.strictEqual(wanted(ask, { at: '2026-12-21T09:00:05.000Z' }, new Date('2026-12-21T15:40:00Z')), false, 'an ask half an hour old is nobody waiting');
    assert.strictEqual(wanted(null, null, now), false); assert.strictEqual(wanted({ id: ASK_ID }, null, now), false);
    // and running it is the same update as the night's
    const w = world(answers(), {}), out = await refresh({ run: w.run, store: w.store, now });
    assert.strictEqual(out.ok, true); assert.strictEqual(wanted(ask, w.docs.note, now), false, 'the note it leaves answers the ask');
  });
  await ok('a good night saves the figures, keeps the ones before, and notes that it worked', async () => {
    const w = world(answers(), { facts: { id: 'dashboard-facts', facts: { asOf: '2026-12-20' }, loadedAt: 'x', loadedBy: 'Chris Exec' } });
    const out = await refresh({ run: w.run, store: w.store, now: NOW });
    assert.deepStrictEqual(out, { ok: true, asOf: '2026-12-21', jobs: 2 });
    assert.strictEqual(w.asked.length, 7);
    const d = w.docs.facts;
    assert.deepStrictEqual([d.id, d.ownerId, d.type, d.loadedBy, d.auto, d.facts.asOf, d.prev.facts.asOf, d.prev.loadedBy], ['dashboard-facts', '__shared__', 'dashboard_facts', 'the nightly update', true, '2026-12-21', '2026-12-20', 'Chris Exec']);
    assert.deepStrictEqual(w.docs.note, { at: NOW.toISOString(), ok: true, error: '', asOf: '2026-12-21' });
  });
  await ok('a night that fails changes nothing, and says why without giving anything away', async () => {
    const before = { id: 'dashboard-facts', facts: { asOf: '2026-12-20' } };
    const w = world(answers(), { facts: before, failOn: 'jobs' });
    const out = await refresh({ run: w.run, store: w.store, now: NOW });
    assert.strictEqual(out.ok, false); assert.strictEqual(w.docs.facts, before, 'yesterday\'s figures stay');
    assert.deepStrictEqual([w.docs.note.ok, w.docs.note.error], [false, 'The accounting system refused the login.']);
    assert.ok(!/hunter2|svc_dash|example-sql/.test(JSON.stringify(w.docs.note)));
    assert.ok(/could not be reached/.test(plain(new Error('Failed to connect to host:1433 in 30000ms'))));
    assert.ok(/VISTA_SQL_HOST is not set/.test(plain(new Error('VISTA_SQL_HOST is not set in the function app\'s settings.'))));
    assert.ok(!/secret/.test(plain(new Error('something odd with secret=abc'))));
  });
  await ok('figures too thin to be real are not saved', async () => {
    for (const [col, why] of [['jobs', /no jobs/], ['pl', /only 0 months/], ['bal', /no bank balance/], ['labor', /no payroll/]]) {
      const a = answers(); a[col] = null;
      const before = { id: 'dashboard-facts', facts: { asOf: '2026-12-20' } }, w = world(a, { facts: before });
      const out = await refresh({ run: w.run, store: w.store, now: NOW });
      assert.strictEqual(out.ok, false, col); assert.ok(why.test(out.error), col + ': ' + out.error); assert.strictEqual(w.docs.facts, before);
    }
  });
  await ok('the day is the office\'s, not the server\'s', async () => {
    assert.strictEqual(dayIn(new Date('2026-12-22T03:30:00Z')), '2026-12-21'); assert.strictEqual(dayIn(new Date('2026-12-22T09:00:00Z')), '2026-12-22');
  });
  console.log(passed + ' passed');
})();
