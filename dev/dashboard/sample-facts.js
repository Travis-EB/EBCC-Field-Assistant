// Made-up figures for the CEO Dashboard: used by the tests and the local preview.
// Nothing here is from the company's books. asOf is fixed so the tests do not drift.
const months = (from, n) => Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1 + i, 1)); return d.toISOString().slice(0, 7); });
const M = months('2025-01', 24);   // 2025-01 … 2026-12
const wave = (i, base, swing) => Math.round(base + swing * Math.sin(i / 2));

module.exports = function sampleFacts() {
  const pl = [];
  M.forEach((m, i) => {
    const part = m === '2026-12' ? 0.3 : 1;   // the month in progress
    pl.push({ m, s: 'TX', rev: wave(i, 3000000, 500000) * part, cost: wave(i, 2500000, 300000) * part, ovh: 60000 * part, oth: -5000 * part });
    pl.push({ m, s: 'CA', rev: wave(i + 3, 900000, 200000) * part, cost: wave(i + 3, 760000, 150000) * part, ovh: 30000 * part, oth: 0 });
    pl.push({ m, s: 'CO', rev: 0, cost: 0, ovh: 180000 * part, oth: -10000 * part });
  });
  const labor = [], eqM = [];
  M.slice(11).forEach((m, i) => {
    const part = m === '2026-12' ? 0.4 : 1;
    labor.push({ m, s: 'TX', reg: 9000 * part, ot: (i > 8 ? 3200 : 1500) * part, amt: 330000 * part, people: 70 });
    labor.push({ m, s: 'CA', reg: 3000 * part, ot: 400 * part, amt: 140000 * part, people: 22 });
    eqM.push({ m, s: 'TX', hrs: 3600 * part, maint: (i > 9 ? 420000 : 300000) * part });
    eqM.push({ m, s: 'CA', hrs: 900 * part, maint: 70000 * part });
  });
  return {
    v: 1, asOf: '2026-12-21', books: { glClosed: '2026-06', subClosed: '2026-09', payroll: '2026-12-12' },
    pl,
    cash: { bank: [{ name: 'Operating', bal: 600000 }, { name: 'Money market', bal: 6400000 }], ar: 5200000, ret: 2100000, ap: 1500000, under: 150000, over: 8200000,
      trend: M.slice(11).map((m, i) => ({ m, bal: 6000000 + i * 90000 })) },
    ar: [{ s: 'TX', cur: 2600000, d30: 700000, d60: 300000, d90: 250000, old: 90000, ret: 1700000, credits: 0 }, { s: 'CA', cur: 900000, d30: 200000, d60: 60000, d90: 0, old: 100000, ret: 400000, credits: -20000 }],
    arLate: [{ s: 'TX', cust: 'Sample Developer LLC', job: '26-901-03', amt: 250000, days: 74 }, { s: 'CA', cust: 'Example Builders Inc', job: '25-902-02', amt: 100000, days: 131 }, { s: 'TX', cust: 'Placeholder GC', job: '26-903-03', amt: 180000, days: 41 }],
    ap: { cur: 1200000, d30: 250000, d60: 40000, old: 10000 },
    jobs: [
      { job: '26-901-03', name: 'SAMPLE LOGISTICS PARK', s: 'TX', pm: 'Pat Manager', contract: 9000000, orig: 8500000, billed: 4500000, recd: 3900000, retain: 450000, cost: 3600000, est: 7600000, origEst: 7200000, cost90: 1500000, start: '2026-06', close: '2027-08-15' },
      { job: '26-903-03', name: 'EXAMPLE DATA CENTER PAD', s: 'TX', pm: 'Pat Manager', contract: 5000000, orig: 5000000, billed: 2000000, recd: 1500000, retain: 200000, cost: 4950000, est: 4300000, origEst: 4300000, cost90: 900000, start: '2026-03', close: '2026-10-30' },
      { job: '26-904-03', name: 'PLACEHOLDER RETAIL', s: 'TX', pm: 'Sam Lead', contract: 2000000, orig: 2000000, billed: 300000, recd: 0, retain: 30000, cost: 900000, est: 1700000, origEst: 1500000, cost90: 600000, start: '2026-10', close: '2027-03-01' },
      { job: '25-902-02', name: 'MADE-UP INDUSTRIAL', s: 'CA', pm: 'Cal Manager', contract: 3000000, orig: 2600000, billed: 2400000, recd: 2100000, retain: 240000, cost: 1900000, est: 2400000, origEst: 2100000, cost90: 200000, start: '2025-09', close: '2027-01-15' },
      { job: '24-905-03', name: 'FINISHED AND BILLED', s: 'TX', pm: 'Sam Lead', contract: 4000000, orig: 4000000, billed: 4000000, recd: 4000000, retain: 0, cost: 3300000, est: 3300000, origEst: 3300000, cost90: 0, start: '2024-05', close: '2025-06-01' },
    ],
    eq: [{ cat: '500', name: 'Scrapers - 657', units: 30, idle: 4, hrs90: 9000, hrs365: 36000, maint365: 2600000 }, { cat: '700', name: 'Blades - 772', units: 4, idle: 0, hrs90: 1500, hrs365: 6200, maint365: 150000 }, { cat: '602', name: 'Dozers - D8', units: 2, idle: 1, hrs90: 400, hrs365: 2100, maint365: 120000 }],
    eqM,
    eqTop: [{ unit: '657-9001', name: 'SCRAPER', maint365: 310000, hrs365: 900 }, { unit: '657-9002', name: 'SCRAPER', maint365: 120000, hrs365: 1400 }, { unit: '772-9004', name: 'BLADE', maint365: 40000, hrs365: 1600 }],
    labor,
  };
};
