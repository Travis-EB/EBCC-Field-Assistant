// What the accounting queries return (lib/queries.js: strings of 'a|b|c' rows joined
// with ';') -> the figures the CEO Dashboard loads (api/shared/dashboard.js says what
// each field is). It holds no figures itself.
const rows = (s) => String(s || '').split(';').filter(Boolean).map((r) => r.split('|'));
const n = (v) => Math.round(Number(v) || 0);
const trim = (job) => String(job || '').trim().replace(/-$/, '');   // Vista writes 26-027-03-

// raw = { asOf, books?, glClosed?, subClosed?, payroll?, pl, yr?, bal, cashTrend, ap, aging, late, jobs, cats, top12, hrsM, maintM, units?, unitM?, labor, otJobs? }
// A raw file from before v2 has no units, unitM or otJobs, and shorter pl and labor rows: the figures it makes are v 1.
// (an older raw file carries dec2025 + cashMove in place of cashTrend)
function factsFromRaw(raw) {
  const bal = {}; rows(raw.bal).forEach(([acct, name, v]) => { bal[acct] = { name, v: n(v) }; });
  const of = (acct) => (bal[acct] ? bal[acct].v : 0);
  // Repairs booked to an account with no state on it are shared out by that month's machine hours.
  const hrs = {}, maint = {};
  rows(raw.hrsM).forEach(([m, s, h]) => { (hrs[m] = hrs[m] || { CA: 0, TX: 0 })[s === 'CA' ? 'CA' : 'TX'] += n(h); });
  rows(raw.maintM).forEach(([m, s, v]) => { (maint[m] = maint[m] || { CA: 0, TX: 0, CO: 0 })[s === 'CA' || s === 'TX' ? s : 'CO'] += n(v); });
  const eqM = [];
  Object.keys(Object.assign({}, hrs, maint)).sort().forEach((m) => {
    const h = hrs[m] || { CA: 0, TX: 0 }, c = maint[m] || { CA: 0, TX: 0, CO: 0 }, all = h.CA + h.TX, ca = all ? h.CA / all : 0.5;
    eqM.push({ m, s: 'CA', hrs: h.CA, maint: n(c.CA + c.CO * ca) }, { m, s: 'TX', hrs: h.TX, maint: n(c.TX + c.CO * (1 - ca)) });
  });
  let trend = rows(raw.cashTrend).map(([m, v]) => ({ m, bal: n(v) }));
  if (!trend.length && raw.cashMove) { const begin = n(raw.dec2025); trend = [{ m: (+raw.asOf.slice(0, 4) - 1) + '-12', bal: begin }].concat(rows(raw.cashMove).map(([m, v]) => ({ m, bal: begin + n(v) }))); }
  const ap = String(raw.ap || '').split('|').map(n);
  // every owned heavy machine, with its months: [{ unit, name, cat, labor, parts, outside, h90, h365, serial, m: [{ m, hrs, maint }] }]
  const months = {}; rows(raw.unitM).forEach(([unit, m, h, c]) => { (months[unit] = months[unit] || []).push({ m, hrs: n(h), maint: n(c) }); });
  const eqU = rows(raw.units).map(([unit, name, cat, labor, parts, outside, h90, h365, serial]) => ({ unit, name, cat, labor: n(labor), parts: n(parts), outside: n(outside), h90: n(h90), h365: n(h365), serial: serial || '', m: months[unit] || [] }));
  const v2 = rows(raw.pl).some((r) => r.length > 6) && eqU.length > 0;
  return {
    v: v2 ? 2 : 1, asOf: raw.asOf, books: raw.books || { glClosed: raw.glClosed || '', subClosed: raw.subClosed || '', payroll: raw.payroll || '' },
    pl: rows(raw.pl).map(([m, s, rev, cost, ovh, oth, wip, sEq, cEq, sInd, cInd, sOvh, cOvh, sHH, cHH]) => Object.assign({ m, s, rev: n(rev), cost: n(cost), ovh: n(ovh), oth: n(oth) },
      wip === undefined ? {} : { wip: n(wip), sEq: n(sEq), cEq: n(cEq), sInd: n(sInd), cInd: n(cInd), sOvh: n(sOvh), cOvh: n(cOvh), sHH: n(sHH), cHH: n(cHH) })),
    cash: {
      bank: Object.keys(bal).filter((a) => /^10/.test(a)).map((a) => ({ name: bal[a].name, bal: bal[a].v })),
      ar: of('1120-'), ret: of('1160-'), ap: -of('2010-'), under: of('1350-'), over: -of('2700-'), trend,
    },
    ar: rows(raw.aging).map(([s, cur, d30, d60, d90, old, ret, credits]) => ({ s, cur: n(cur), d30: n(d30), d60: n(d60), d90: n(d90), old: n(old), ret: n(ret), credits: n(credits) })),
    arLate: rows(raw.late).map(([s, cust, job, amt, days]) => ({ s, cust, job: trim(job), amt: n(amt), days: n(days) })),
    ap: { cur: ap[0] || 0, d30: ap[1] || 0, d60: ap[2] || 0, old: ap[3] || 0 },
    jobs: rows(raw.jobs).map(([job, name, s, pm, contract, orig, billed, recd, retain, cost, est, origEst, cost90, start, close]) => ({ job: trim(job), name, s, pm, contract: n(contract), orig: n(orig), billed: n(billed), recd: n(recd), retain: n(retain), cost: n(cost), est: n(est), origEst: n(origEst), cost90: n(cost90), start, close })),
    eq: rows(raw.cats).map(([cat, name, units, idle, hrs90, hrs365, maint365]) => ({ cat, name, units: n(units), idle: n(idle), hrs90: n(hrs90), hrs365: n(hrs365), maint365: n(maint365) })),
    eqM, eqU,
    eqTop: rows(raw.top12).map(([unit, name, maint365, hrs365]) => ({ unit, name, maint365: n(maint365), hrs365: n(hrs365) })),
    labor: rows(raw.labor).map(([m, s, reg, ot, amt, people, sreg, sot, xreg, xot]) => Object.assign({ m, s, reg: n(reg), ot: n(ot), amt: n(amt), people: n(people) },
      sreg === undefined ? {} : { sreg: n(sreg), sot: n(sot), xreg: n(xreg), xot: n(xot) })),
    otJobs: rows(raw.otJobs).map(([job, name, s, reg, ot]) => ({ job: trim(job), name, s, reg: n(reg), ot: n(ot) })),
    yr: rows(raw.yr).map(([y, s, rev]) => ({ y: n(y), s, rev: n(rev) })),
  };
}

module.exports = { factsFromRaw };
