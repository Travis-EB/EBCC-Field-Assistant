// Turns what the accounting queries return (dev/dashboard/vista-queries.sql: one
// 'a|b|c;a|b|c' string per query, saved together in a raw file) into the figures file the
// CEO Dashboard loads:   node dev/dashboard/build-facts.js <raw.json> <figures.json>
// It holds no figures itself. Keep the raw and figures files out of the repository.
const fs = require('fs');
const [, , rawFile, outFile] = process.argv;
if (!rawFile || !outFile) { console.error('usage: node build-facts.js <raw.json> <figures.json>'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
const rows = (s) => String(s || '').split(';').filter(Boolean).map((r) => r.split('|'));
const n = (v) => Math.round(Number(v) || 0);
const trim = (job) => String(job || '').replace(/-$/, '');   // Vista writes 26-027-03-

const bal = {}; rows(raw.bal).forEach(([acct, name, v]) => { bal[acct] = { name, v: n(v) }; });
const begin = n(raw.dec2025), year = raw.asOf.slice(0, 4);
// Repairs booked to an account with no state on it are shared out by that month's machine hours.
const hrs = {}, maint = {};
rows(raw.hrsM).forEach(([m, s, h]) => { (hrs[m] = hrs[m] || { CA: 0, TX: 0 })[s === 'CA' ? 'CA' : 'TX'] += n(h); });
rows(raw.maintM).forEach(([m, s, v]) => { (maint[m] = maint[m] || { CA: 0, TX: 0, CO: 0 })[s] += n(v); });
const eqM = [];
Object.keys(Object.assign({}, hrs, maint)).sort().forEach((m) => {
  const h = hrs[m] || { CA: 0, TX: 0 }, c = maint[m] || { CA: 0, TX: 0, CO: 0 }, all = h.CA + h.TX, ca = all ? h.CA / all : 0.5;
  eqM.push({ m, s: 'CA', hrs: h.CA, maint: n(c.CA + c.CO * ca) }, { m, s: 'TX', hrs: h.TX, maint: n(c.TX + c.CO * (1 - ca)) });
});
const ap = String(raw.ap || '').split('|').map(n);
const facts = {
  v: 1, asOf: raw.asOf, books: raw.books,
  pl: rows(raw.pl).map(([m, s, rev, cost, ovh, oth]) => ({ m, s, rev: n(rev), cost: n(cost), ovh: n(ovh), oth: n(oth) })),
  cash: {
    bank: Object.keys(bal).filter((a) => /^10/.test(a)).map((a) => ({ name: bal[a].name, bal: bal[a].v })),
    ar: (bal['1120-'] || {}).v || 0, ret: (bal['1160-'] || {}).v || 0, ap: -((bal['2010-'] || {}).v || 0), under: (bal['1350-'] || {}).v || 0, over: -((bal['2700-'] || {}).v || 0),
    trend: [{ m: (year - 1) + '-12', bal: begin }].concat(rows(raw.cashMove).map(([m, v]) => ({ m, bal: begin + n(v) }))),
  },
  ar: rows(raw.aging).map(([s, cur, d30, d60, d90, old, ret, credits]) => ({ s, cur: n(cur), d30: n(d30), d60: n(d60), d90: n(d90), old: n(old), ret: n(ret), credits: n(credits) })),
  arLate: rows(raw.late).map(([s, cust, job, amt, days]) => ({ s, cust, job: trim(job), amt: n(amt), days: n(days) })),
  ap: { cur: ap[0] || 0, d30: ap[1] || 0, d60: ap[2] || 0, old: ap[3] || 0 },
  jobs: rows(raw.jobs).map(([job, name, s, pm, contract, orig, billed, recd, retain, cost, est, origEst, cost90, start, close]) => ({ job: trim(job), name, s, pm, contract: n(contract), orig: n(orig), billed: n(billed), recd: n(recd), retain: n(retain), cost: n(cost), est: n(est), origEst: n(origEst), cost90: n(cost90), start, close })),
  eq: rows(raw.cats).map(([cat, name, units, idle, hrs90, hrs365, maint365]) => ({ cat, name, units: n(units), idle: n(idle), hrs90: n(hrs90), hrs365: n(hrs365), maint365: n(maint365) })),
  eqM,
  eqTop: rows(raw.top12).map(([unit, name, maint365, hrs365]) => ({ unit, name, maint365: n(maint365), hrs365: n(hrs365) })),
  labor: rows(raw.labor).map(([m, s, reg, ot, amt, people]) => ({ m, s, reg: n(reg), ot: n(ot), amt: n(amt), people: n(people) })),
};
fs.writeFileSync(outFile, JSON.stringify(facts));
const sum = (xs, f) => xs.reduce((t, x) => t + f(x), 0);
console.log('as of ' + facts.asOf + ': ' + facts.pl.length + ' profit-and-loss rows, ' + facts.jobs.length + ' jobs, ' + facts.eq.length + ' machine types, ' + facts.labor.length + ' labor rows');
console.log('checks  revenue ' + year + ': ' + sum(facts.pl.filter((x) => x.m.slice(0, 4) === year), (x) => x.rev) + '   cash: ' + sum(facts.cash.bank, (b) => b.bal) + ' (trend ends ' + facts.cash.trend[facts.cash.trend.length - 1].bal + ')   payables: ' + (facts.ap.cur + facts.ap.d30 + facts.ap.d60 + facts.ap.old) + ' (ledger ' + facts.cash.ap + ')   repairs: ' + sum(eqM, (x) => x.maint));
