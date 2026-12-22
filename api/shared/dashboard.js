// ============================================================================
// THE CEO DASHBOARD: who may see it, the figures it is built from, and how each
// area is judged green / yellow / red.
// ============================================================================
// Used by /api/dashboard. The brief (the CEO's email, 2026-12-21): a high-level
// snapshot of the company's health with the detail behind it; California, Texas and
// the company each on their own; and above all, problems brought to his attention
// before they grow. Green = doing well. Yellow = needs a discussion or a deeper look.
// Red = stop, this needs attention now.
//
// WHO SEES IT
// -----------
// Only accounts with the role 'executive' (shared/auth.js): everything an admin has,
// plus this. Being an admin is NOT enough: these are the company's books. Only an
// executive can make somebody else one (api/users). Every figure is checked for that
// on the server; the browser only hides the tab.
//
// WHERE THE FIGURES COME FROM
// ---------------------------
// The accounting system (Vista) cannot be reached from this app's server, so its figures
// arrive as one "facts" document (id 'dashboard-facts'). A separate function app reads
// Vista every night and saves it (nightly/, which uses cleanFacts and factsDoc from this
// file); an executive can also load a file by hand. See dev/dashboard/README.md. Safety is worked
// out live from the app's own incident reports, JHAs and toolbox talks.
//   facts = { v, asOf:'YYYY-MM-DD', books:{ glClosed, subClosed, payroll },
//     pl:    [{ m:'YYYY-MM', s:'CA'|'TX'|'CO', rev, cost, ovh, oth }]   CO = corporate
//     cash:  { bank:[{ name, bal }], ar, ret, ap, under, over, trend:[{ m, bal }] }
//     ar:    [{ s, cur, d30, d60, d90, old, ret, credits }]   arLate: [{ s, cust, job, amt, days }]
//     ap:    { cur, d30, d60, old }
//     jobs:  [{ job, name, s, pm, contract, orig, billed, recd, retain, cost, est, origEst, cost90, start, close }]
//     eq:    [{ cat, name, units, idle, hrs90, hrs365, maint365 }]
//     eqM:   [{ m, s, hrs, maint }]      eqTop: [{ unit, name, maint365, hrs365 }]
//     labor: [{ m, s, reg, ot, amt, people }]
//     yr:    [{ y, s, rev }] }   revenue of the years before the ones `pl` covers
// Money is whole dollars. A month that has not been closed in the books can still change:
// the view says which months those are.
//
// REVENUE GOALS
// -------------
// The company's revenue goals are typed in by an executive on the dashboard and kept in
// their own document (id 'dashboard-goals'), never in this repository:
//   goals = { years: { '2025': <dollars>, … }, growth: 0.16 }
// A year with no goal of its own grows from the last year that has one. They are the
// company's goals: a state's view shows its own revenue for the same months, with no goal.
const DOC_ID = 'dashboard-facts';
const GOALS_ID = 'dashboard-goals';
const DOC_PK = '__shared__';
const SCOPES = ['ALL', 'CA', 'TX'];
const SCOPE_NAME = { ALL: 'Company', CA: 'California', TX: 'Texas' };

const canSee = (user) => !!user && user.role === 'executive';

// THE RULES. Fractions are of 1 (0.12 = 12%). Change a number here to move a line.
const RULES = {
  fin: { netRed: 0.02, netYellow: 0.06, drop: 0.05, goal: 0.05, goalMonths: 3 },   // margin after overhead, last 3 full months; drop = points below the last 12; goal = how far behind the revenue goal to date is yellow, once goalMonths of the year are in
  job: { red: 0.03, yellow: 0.10, over: 0.02, fade: 0.05, under: 0.10, share: 0.25, small: 100000, gap: 50000 },   // small = a contract too small to raise a yellow; gap = the least unbilled work worth a flag
  cash: { monthsRed: 1, monthsYellow: 2, lateRed: 0.25, lateYellow: 0.10 },
  equip: { utilRed: 0.40, utilYellow: 0.55, dropRed: 0.30, dropYellow: 0.15 },
  maint: { upRed: 0.30, upYellow: 0.15, unit: 2 },                          // cost per machine hour, last 3 months against the last 12
  labor: { otRed: 0.30, otYellow: 0.20 },
  prod: { downRed: 0.25, downYellow: 0.10, late: 0.05 },
  safety: { injuryDays: 14, anyDays: 30, jhaDays: 7 },
  backlog: { red: 3, yellow: 6 },                                           // months of work on the books
};

// ---------- small helpers ----------
const num = (v) => (Number.isFinite(+v) ? +v : 0);
const sum = (xs, f) => xs.reduce((n, x) => n + num(f(x)), 0);
const div = (a, b) => (b ? a / b : null);
const worst = (list) => (list.includes('red') ? 'red' : list.includes('yellow') ? 'yellow' : list.includes('green') ? 'green' : 'none');
const inScope = (scope) => (r) => scope === 'ALL' || r.s === scope;
const addMonths = (m, n) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
// the n full months before month `cur` ('YYYY-MM'), oldest first
const lastMonths = (cur, n) => Array.from({ length: n }, (_, i) => addMonths(cur, i - n));
function workdays(m) {
  let n = 0; const y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1;
  for (let d = new Date(Date.UTC(y, mo, 1)); d.getUTCMonth() === mo; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) n++;
  return n;
}
const pct = (v) => (v == null ? 'n/a' : Math.round(v * 100) + '%');
const pct1 = (v) => (v == null ? 'n/a' : (Math.round(v * 1000) / 10) + '%');
const usd2 = (v) => (v < 0 ? '-' : '') + '$' + (Math.abs(v) / 1e6).toFixed(2) + 'M';
const usd = (v) => { const a = Math.abs(v), s = v < 0 ? '-' : ''; return s + '$' + (a >= 1e6 ? (a / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M' : a >= 1e3 ? Math.round(a / 1e3) + 'K' : Math.round(a)); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => (m ? MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : '');
const dayName = (d) => (d ? MONTHS[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8, 10)) + ', ' + d.slice(0, 4) : '');

// ---------- revenue goals ----------
const goalYears = (g) => Object.keys((g && g.years) || {}).map(Number).filter((y) => num(g.years[y]) > 0).sort((a, b) => a - b);
// The goal for year y: its own, or the last one before it grown by the growth goal. own:false leaves its own out.
function goalFor(g, y, own) {
  const ys = goalYears(g).filter((k) => (own === false ? k < y : k <= y));
  if (!ys.length) return null;
  const from = ys[ys.length - 1];
  return Math.round(num(g.years[from]) * Math.pow(1 + num(g.growth), y - from));
}
// Revenue of the first n months of year y, for the company or one state; null when the figures do not reach that far.
function revenueOf(f, y, n, scope) {
  const want = Array.from({ length: n }, (_, i) => y + '-' + String(i + 1).padStart(2, '0')), mine = inScope(scope || 'ALL');
  const rows = (f.pl || []).filter((x) => want.includes(x.m));
  if (new Set(rows.map((x) => x.m)).size === n) return sum(rows.filter(mine), (x) => x.rev);
  const old = (f.yr || []).filter((x) => x.y === y);
  return n === 12 && old.length ? sum(old.filter(mine), (x) => x.rev) : null;
}
// The months revenue is counted over: January through the last full month, or all of last year while it is still January.
function revenueSpan(cur) {
  const year = +cur.slice(0, 4), full = +cur.slice(5, 7) - 1, y = full > 0 ? year : year - 1, n = full > 0 ? full : 12;
  return { y, n, long: n === 12 ? String(y) : n === 1 ? 'January ' + y : 'January to ' + LONG[n - 1] + ' ' + y, short: n === 12 ? String(y) : (n === 1 ? 'Jan ' : 'Jan to ' + MONTHS[n - 1] + ' ') + y };
}
// What the Financial performance area shows about the goals. Revenue is counted through the
// last full month; in January, before any month of the new year is in, it is last year's result.
function revenueGoals(f, cur, goals) {
  const R = RULES.fin, year = +cur.slice(0, 4), full = +cur.slice(5, 7) - 1, ys = goalYears(goals), growth = num(goals && goals.growth);
  const span = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
  const edit = { growth, years: span(ys.length ? Math.min(ys[0], year - 1) : year - 1, year + 4).map((y) => ({ y, goal: ys.includes(y) ? num(goals.years[y]) : null, auto: goalFor(goals, y, false) })) };
  if (!ys.length) return { set: false, edit };
  const sp = revenueSpan(cur), hy = sp.y, hn = sp.n;
  const actual = revenueOf(f, hy, hn), goalYear = goalFor(goals, hy), head = actual != null && goalYear != null;
  const toDate = head ? Math.round(goalYear * hn / 12) : null, over = head ? actual - toDate : null, share = head ? div(over, toDate) : null;
  const period = sp.long;
  const behind = head && hn >= R.goalMonths && share != null && share < -R.goal, side = hn === 12 ? ' the goal' : ' the goal to date';
  const act = (y) => (y < year ? revenueOf(f, y, 12) : y === year && full > 0 ? revenueOf(f, y, full) : null);
  const years = span(Math.max(ys[0], year - 4), year + 4), last = ys[ys.length - 1];
  const row = (label, goal, got) => { const s = goal && got != null ? got / goal - 1 : null; return { label, goal, actual: got, share: s, status: s == null ? undefined : s >= 0 ? 'green' : 'yellow' }; };
  const rows = [];
  years.forEach((y) => {
    const goal = goalFor(goals, y);
    if (y === year && full > 0) { rows.push(row(y + ', ' + (full === 1 ? 'Jan' : 'Jan to ' + MONTHS[full - 1]), goal == null ? null : Math.round(goal * full / 12), act(y))); rows.push({ label: y + ', full year', goal, actual: null, share: null }); }
    else rows.push(row(String(y), goal, act(y)));
  });
  return {
    set: true, edit, behind, setAt: String((goals && goals.at) || ''), setBy: String((goals && goals.by) || ''),
    why: behind ? 'Revenue for ' + period + ' is ' + pct1(-share) + ' behind' + side + ' (' + usd(-over) + ' short).' : '',
    card: head ? { text: 'Revenue ' + usd2(actual) + ', ' + pct1(Math.abs(share)) + (over >= 0 ? ' above' : ' below') + side, status: over >= 0 ? 'green' : behind ? 'yellow' : 'none' } : null,
    metrics: !head ? [] : [
      { label: 'Revenue, ' + period, value: actual, fmt: 'usd2' },
      { label: hn === 12 ? 'Goal for ' + hy : 'Goal to date', value: toDate, fmt: 'usd2', hint: hn === 12 ? '' : hn + ' of 12 months of the ' + hy + ' goal' },
      { label: 'Over (under)' + side, value: over, fmt: 'usd2', status: over >= 0 ? 'green' : behind ? 'yellow' : undefined, hint: pct1(Math.abs(share)) + (over >= 0 ? ' above' : ' below') },
    ].concat(hn === 12 ? [] : [{ label: 'Goal for all of ' + hy, value: goalYear, fmt: 'usd2', hint: actual >= goalYear ? 'already passed' : usd(goalYear - actual) + ' to go' }])
      .concat(year + 4 > last ? [{ label: 'Growth goal a year', value: growth, fmt: 'pct1', hint: 'for the years after ' + last }] : []),
    chart: { title: 'Revenue against the goal, by year', fmt: 'usd2', foot: full > 0 ? year + ' is ' + (full === 1 ? 'January' : 'January to ' + LONG[full - 1]) + ' so far.' : '',
      series: [{ name: 'Goal', points: years.map((y) => ({ l: String(y), v: goalFor(goals, y) })) }, { name: 'Actual', points: years.map((y) => ({ l: String(y), v: act(y) })) }] },
    table: { title: 'Goals by year', cols: [{ k: 'label', label: 'Year' }, { k: 'goal', label: 'Revenue goal', fmt: 'usd0' }, { k: 'actual', label: 'Actual revenue', fmt: 'usd0' }, { k: 'share', label: 'Above (below)', fmt: 'pct1' }], rows },
  };
}

// ---------- the areas ----------
function financial(f, scope, cur, goals) {
  const rows = (f.pl || []).filter(inScope(scope));
  const over = (months) => { const r = rows.filter((x) => months.includes(x.m)); const rev = sum(r, (x) => x.rev), cost = sum(r, (x) => x.cost), ovh = sum(r, (x) => x.ovh), oth = sum(r, (x) => x.oth); return { rev, cost, ovh: ovh + oth, gp: rev - cost, net: rev - cost - ovh - oth, gm: div(rev - cost, rev), nm: div(rev - cost - ovh - oth, rev) }; };
  const t3 = over(lastMonths(cur, 3)), t12 = over(lastMonths(cur, 12));
  const year = cur.slice(0, 4), ytdM = lastMonths(cur, 12).filter((m) => m.slice(0, 4) === year).concat([cur]);
  const ytd = over(ytdM), prev = over(ytdM.map((m) => addMonths(m, -12)));
  const R = RULES.fin, why = [], net = scope === 'ALL' ? 'Net margin' : 'Margin before corporate overhead';
  let status = 'green';
  if (t3.rev > 0 && (t3.net < 0 || t3.nm < R.netRed)) { status = 'red'; why.push(t3.net < 0 ? 'The last 3 months lost ' + usd(-t3.net) + '.' : net + ' over the last 3 months is ' + pct(t3.nm) + '.'); }
  else if (t3.rev > 0 && (t3.nm < R.netYellow || (t12.nm != null && t3.nm < t12.nm - R.drop))) { status = 'yellow'; why.push(net + ' over the last 3 months is ' + pct(t3.nm) + ', against ' + pct(t12.nm) + ' over the last 12.'); }
  const open = f.books && f.books.subClosed ? lastMonths(cur, 12).concat([cur]).filter((m) => m > f.books.subClosed) : [];
  const soft = lastMonths(cur, 3).filter((m) => open.includes(m)).length;
  if (why.length && soft) why[0] += ' ' + (soft === 3 ? 'All 3' : soft + ' of the 3') + ' months are still open in the books, so this can change.';
  // the revenue goals are the company's; behind them is worth a discussion (yellow), never red by itself
  const g = scope === 'ALL' ? revenueGoals(f, cur, goals) : null;
  if (g && g.behind) { why.push(g.why); if (status === 'green') status = 'yellow'; }
  if (!rows.length) status = 'none';
  // the tile's revenue line: against the goal for the company, the figure itself for a state (same months, so the states add up)
  const sp = revenueSpan(cur), got = rows.length ? revenueOf(f, sp.y, sp.n, scope) : null, all = scope === 'ALL' ? null : revenueOf(f, sp.y, sp.n);
  const mine = got == null || scope === 'ALL' ? [] : [{ label: 'Revenue, ' + sp.long, value: got, fmt: 'usd2', hint: all > 0 ? pct(got / all) + ' of the company' : '' }];
  const months = lastMonths(cur, 12).concat([cur]);
  const corp = scope === 'ALL' ? '' : ' Corporate overhead is not included in a state\'s figures.';
  return {
    key: 'financial', title: 'Financial performance', status, value: ytd.net, fmt: 'usd', sub: 'Net income, ' + year + ' so far' + (scope === 'ALL' ? '' : ', before corporate overhead'),
    why, how: 'Judged on the last 3 full months, after overhead: red when they lost money or the margin is under ' + pct(R.netRed) + ', yellow when it is under ' + pct(R.netYellow) + ' or ' + Math.round(R.drop * 100) + ' points below the last 12 months.' +
      (g && g.set ? ' Also yellow when revenue is more than ' + pct(R.goal) + ' behind the goal to date, once ' + R.goalMonths + ' full months of the year are in.' : ''),
    goalLine: g && g.card ? g.card : got != null ? { text: 'Revenue ' + usd2(got) + ', ' + sp.short } : undefined,
    goals: g ? { set: g.set, edit: g.edit, setAt: g.setAt, setBy: g.setBy, metrics: g.metrics, chart: g.chart, table: g.table } : goalYears(goals).length ? { state: true, metrics: mine } : undefined,
    note: 'Job cost in the books includes equipment and indirect charges at set rates; what jobs were charged above or below the real cost shows up in overhead. That is why the judgement is made after overhead.' + (open.length ? ' The books are closed through ' + monthName(f.books.subClosed) + '. Later months are still open and can change.' : '') + corp,
    metrics: [
      { label: 'Revenue, ' + year, value: ytd.rev, fmt: 'usd', hint: prev.rev ? (ytd.rev >= prev.rev ? 'up ' : 'down ') + pct(Math.abs(ytd.rev / prev.rev - 1)) + ' on the same months last year' : '' },
      { label: 'Gross profit, ' + year, value: ytd.gp, fmt: 'usd', hint: pct(ytd.gm) + ' of revenue' },
      { label: 'Overhead, less what jobs were charged', value: ytd.ovh, fmt: 'usd', hint: ytd.ovh < 0 ? 'jobs were charged more than was spent' : '' },
      { label: 'Net income, ' + year, value: ytd.net, fmt: 'usd', hint: pct(ytd.nm) + ' of revenue' },
      { label: net + ', last 3 months', value: t3.nm, fmt: 'pct', status: status === 'none' ? undefined : status, hint: 'last 12 months ' + pct(t12.nm) },
      { label: 'Net income, last 3 months', value: t3.net, fmt: 'usd', status: t3.net < 0 ? 'red' : undefined },
    ],
    chart: { title: 'Revenue and net income by month', fmt: 'usd', series: [{ name: 'Revenue', points: months.map((m) => ({ m, v: over([m]).rev })) }, { name: 'Net income', points: months.map((m) => ({ m, v: over([m]).net })) }] },
    table: { title: 'By month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }, { k: 'rev', label: 'Revenue', fmt: 'usd' }, { k: 'net', label: 'Net', fmt: 'usd' }, { k: 'nm', label: 'Margin', fmt: 'pct' }, { k: 'cost', label: 'Job cost', fmt: 'usd' }, { k: 'ovh', label: 'Overhead', fmt: 'usd' }, { k: 'flag', label: '' }],
      rows: months.slice().reverse().map((m) => { const o = over([m]); return { m, rev: o.rev, cost: o.cost, ovh: o.ovh, net: o.net, nm: o.nm, flag: m === cur ? 'month in progress' : open.includes(m) ? 'open' : '', status: m !== cur && o.rev > 0 && o.net < 0 ? 'red' : undefined }; }) },
  };
}

// One job, judged. margin = what is left of the contract after the larger of cost so far and the estimate.
function judgeJob(j) {
  const R = RULES.job, contract = num(j.contract), cost = num(j.cost), est = num(j.est);
  // once a job is billed out the estimate no longer matters: what it cost is what it cost
  const billedOut = num(j.billed) >= contract * 0.98, end = billedOut ? cost : Math.max(cost, est);
  const margin = div(contract - end, contract), orig = div(num(j.orig) - num(j.origEst), num(j.orig));
  const billedPct = div(num(j.billed), contract), costPct = div(cost, end), why = [];
  let status = 'green';
  if (cost > contract) { status = 'red'; why.push('cost has passed the contract by ' + usd(cost - contract)); }
  else if (margin != null && margin < R.red) { status = 'red'; why.push('margin is down to ' + pct(margin)); }
  else if (contract >= R.small) {
    if (margin != null && margin < R.yellow) why.push('margin is ' + pct(margin));
    if (!billedOut && est > 0 && cost > est * (1 + R.over)) why.push('cost is ' + usd(cost - est) + ' over the estimate');
    if (orig != null && margin != null && orig - margin > R.fade) why.push('margin has slipped from ' + pct(orig) + ' at bid to ' + pct(margin));
    if (!billedOut && costPct != null && billedPct != null && costPct - billedPct > R.under && (costPct - billedPct) * contract >= R.gap) why.push('work is ' + pct(costPct) + ' done by cost but ' + pct(billedPct) + ' billed');
    if (why.length) status = 'yellow';
  }
  return { job: j.job, name: j.name, s: j.s, pm: j.pm || '', contract, cost, est, margin, orig, billedPct, costPct, left: Math.max(0, contract - num(j.billed)), status, why: why.join('; ') };
}
// Active = still being billed, or still costing real money (a few dollars of late cost on a finished job does not count).
const activeJob = (j) => num(j.contract) > 0 && (num(j.billed) < num(j.contract) * 0.98 || num(j.cost90) > 25000);
const rank = { red: 0, yellow: 1, green: 2 };

function projects(f, scope) {
  const jobs = (f.jobs || []).filter(inScope(scope)).filter(activeJob).map(judgeJob).sort((a, b) => rank[a.status] - rank[b.status] || b.contract - a.contract);
  const total = sum(jobs, (j) => j.contract), red = jobs.filter((j) => j.status === 'red'), yellow = jobs.filter((j) => j.status === 'yellow');
  const margin = div(sum(jobs, (j) => j.contract - Math.max(j.cost, j.est)), total);
  const status = !jobs.length ? 'none' : red.length ? 'red' : sum(yellow, (j) => j.contract) >= total * RULES.job.share ? 'yellow' : 'green';
  return {
    key: 'projects', title: 'Project profitability', status, value: margin, fmt: 'pct', sub: 'Expected margin on ' + jobs.length + ' active job' + (jobs.length === 1 ? '' : 's'),
    why: red.length ? [red.length + ' job' + (red.length === 1 ? ' is' : 's are') + ' red.'] : yellow.length ? [yellow.length + ' job' + (yellow.length === 1 ? ' needs' : 's need') + ' a look.'] : [], quiet: true,
    how: 'Each job\'s margin is its contract less the larger of cost so far and the current estimate (just its cost, once it is billed out). Red: under ' + pct(RULES.job.red) + ', or cost past the contract. Yellow: under ' + pct(RULES.job.yellow) + ', cost over the estimate, margin ' + pct(RULES.job.fade) + ' points below the bid, or cost running ' + pct(RULES.job.under) + ' points ahead of billing. Contracts under ' + usd(RULES.job.small) + ' only ever show red. The area is red with any red job, yellow when yellow jobs are ' + pct(RULES.job.share) + ' of the work.',
    note: 'No cost projections are kept for these jobs, so the current estimate stands in for the cost at completion.',
    metrics: [
      { label: 'Active contracts', value: total, fmt: 'usd', hint: jobs.length + ' jobs' },
      { label: 'Expected margin', value: margin, fmt: 'pct' },
      { label: 'Red jobs', value: red.length, fmt: 'num', status: red.length ? 'red' : undefined },
      { label: 'Yellow jobs', value: yellow.length, fmt: 'num', status: yellow.length ? 'yellow' : undefined },
    ],
    table: { title: 'Active jobs, worst first', cols: [{ k: 'name', label: 'Job' }, { k: 'why', label: 'Why' }, { k: 'margin', label: 'Margin', fmt: 'pct' }, { k: 'orig', label: 'At bid', fmt: 'pct' }, { k: 'contract', label: 'Contract', fmt: 'usd' }, { k: 'cost', label: 'Cost to date', fmt: 'usd' }, { k: 'est', label: 'Estimate', fmt: 'usd' }, { k: 'billedPct', label: 'Billed', fmt: 'pct' }, { k: 'pm', label: 'PM' }],
      rows: jobs.map((j) => Object.assign({}, j, { name: j.job + ' ' + j.name })) },
    alerts: red.concat(yellow).map((j) => ({ sev: j.status, text: j.name + ' (' + j.job + ')', detail: j.why.charAt(0).toUpperCase() + j.why.slice(1) + '.' })),
  };
}

// Where billing is ahead of cost, job by job. The books hold this as two balances only
// (billings in excess of costs, costs in excess of billings), set by accounting's month-end
// WIP adjustment as one total a state, never by job. So the jobs are worked out here:
//   earned = contract x cost so far / the larger of cost so far and the estimate
//   ahead  = billed - earned
// It shows which jobs the balance sits on. It is NOT the books' figure and does not tie to
// it to the dollar: the adjustment is as of a month end and uses accounting's own view of a job.
const AHEAD_ROWS = 15, BILLED_OUT = 0.97;
function billedAhead(f, scope) {
  const jobs = (f.jobs || []).filter(inScope(scope)).filter((j) => num(j.contract) > 0).map((j) => {
    const contract = num(j.contract), cost = num(j.cost), end = Math.max(cost, num(j.est)), done = end ? cost / end : 0, billed = num(j.billed);
    return { name: j.job + ' ' + j.name, ahead: Math.round(billed - contract * done), billed, billedPct: div(billed, contract), cost, est: num(j.est), costPct: done };
  });
  const over = jobs.filter((j) => j.ahead > 0).sort((a, b) => b.ahead - a.ahead), under = jobs.filter((j) => j.ahead < 0);
  if (!over.length && !under.length) return null;
  const many = (n, one, more) => n + ' ' + (n === 1 ? one : more), tot = (xs) => sum(xs, (j) => j.ahead);
  const rest = over.slice(AHEAD_ROWS), out = over.filter((j) => j.billedPct >= BILLED_OUT), rows = over.slice(0, AHEAD_ROWS);
  if (rest.length) rows.push({ name: many(rest.length, 'other job', 'other jobs') + ' billed ahead of cost', ahead: tot(rest), dim: true });
  if (under.length) rows.push({ name: many(under.length, 'job', 'jobs') + ' with cost ahead of billing', ahead: tot(under), dim: true });
  return {
    title: 'Billed ahead of cost, by job',
    lead: over.length ? many(over.length, 'job is', 'jobs are') + ' billed ' + usd(tot(over)) + ' ahead of cost by this measure.' +
      (out.length ? ' ' + usd(tot(out)) + ' of it is on ' + many(out.length, 'job that is', 'jobs that are') + ' ' + pct(BILLED_OUT) + ' or more billed: cost there is below the estimate, so that amount turns into profit unless more cost comes in.' : '') : '',
    cols: [{ k: 'name', label: 'Job' }, { k: 'ahead', label: 'Billed ahead', fmt: 'usd' }, { k: 'billedPct', label: 'Billed', fmt: 'pct' }, { k: 'costPct', label: 'Done by cost', fmt: 'pct' }, { k: 'billed', label: 'Billed to date', fmt: 'usd' }, { k: 'cost', label: 'Cost to date', fmt: 'usd' }, { k: 'est', label: 'Estimate', fmt: 'usd' }],
    rows, foot: [{ name: 'Total, ' + many(over.length + under.length, 'job', 'jobs'), ahead: tot(over) + tot(under) }],
    note: 'Worked out here from each job as of ' + dayName(f.asOf) + ': what has been billed, less the contract times the share of the job done by cost (cost to date against the estimate). The books carry this as one total, from accounting\'s month-end adjustment, not job by job, so this list shows where it sits but does not match the books to the dollar.',
  };
}

function cash(f, scope, cur) {
  const c = f.cash || {}, R = RULES.cash, bank = sum(c.bank || [], (b) => b.bal);
  const spendRows = (f.pl || []).filter((x) => lastMonths(cur, 3).includes(x.m)), spend = sum(spendRows, (x) => x.cost + x.ovh) / 3;
  const months = div(bank, spend);
  const ar = (f.ar || []).filter(inScope(scope)), billed = sum(ar, (a) => a.cur + a.d30 + a.d60 + a.d90 + a.old), late = sum(ar, (a) => a.d90 + a.old), lateShare = div(late, billed) || 0;
  const credits = scope === 'ALL' ? sum(f.ar || [], (a) => a.credits) : sum(ar, (a) => a.credits);
  const ret = scope === 'ALL' ? num(c.ret) : sum(ar, (a) => a.ret), ap = f.ap || {}, apAll = num(ap.cur) + num(ap.d30) + num(ap.d60) + num(ap.old);
  const why = [];
  let status = 'green';
  if (months != null && months < R.monthsRed) { status = 'red'; why.push('Cash covers ' + months.toFixed(1) + ' months of spending.'); }
  if (lateShare > R.lateRed) { status = 'red'; why.push(usd(late) + ' of receivables is more than 60 days past due.'); }
  if (status !== 'red') {
    if (months != null && months < R.monthsYellow) why.push('Cash covers ' + months.toFixed(1) + ' months of spending.');
    if (lateShare > R.lateYellow) why.push(usd(late) + ' of receivables is more than 60 days past due.');
    if (why.length) status = 'yellow';
  }
  if (!f.cash) status = 'none';
  const lateRows = (f.arLate || []).filter(inScope(scope)), ahead = billedAhead(f, scope);
  return {
    key: 'cash', title: 'Cash flow', status, value: bank, fmt: 'usd', sub: 'Cash in the bank' + (scope === 'ALL' ? '' : ' (one account for the whole company)'), why,
    how: 'Red: cash covers less than ' + R.monthsRed + ' month of spending, or over ' + pct(R.lateRed) + ' of receivables is 60+ days past due. Yellow: under ' + R.monthsYellow + ' months, or over ' + pct(R.lateYellow) + ' past due. Billings in excess of costs are shown for information and do not change the colour.',
    note: 'Billings in excess of costs and costs in excess of billings are balances in the books, set by accounting\'s month-end WIP adjustment. Revenue on a job is counted as its cost is spent against its estimate; what has been billed beyond that waits in billings in excess of costs until the cost catches up or the job is closed out. It grows when a job is billed ahead of its cost, when a job costs less than its estimate, or when cost reaches the books after the bill.' +
      (scope === 'ALL' ? '' : ' Cash, payables and those two balances are company figures. Receivables and the list of jobs are this state\'s.'),
    metrics: [
      { label: 'Cash in the bank', value: bank, fmt: 'usd' },
      { label: 'Months of spending covered', value: months, fmt: 'dec', status: months != null && months < R.monthsYellow ? (months < R.monthsRed ? 'red' : 'yellow') : undefined, hint: 'at ' + usd(spend) + ' a month' },
      { label: 'Receivables billed, not paid', value: billed, fmt: 'usd' },
      { label: 'More than 60 days past due', value: late, fmt: 'usd', status: lateShare > R.lateRed ? 'red' : lateShare > R.lateYellow ? 'yellow' : undefined, hint: pct(lateShare) + ' of receivables' },
      { label: 'Retainage held by customers', value: ret, fmt: 'usd' },
      { label: 'Payables', value: apAll, fmt: 'usd', hint: usd(num(ap.d60) + num(ap.old)) + ' over 30 days past due' },
      { label: 'Billings in excess of costs', value: num(c.over), fmt: 'usd', hint: 'billed, not yet counted as revenue' },
      { label: 'Costs in excess of billings', value: num(c.under), fmt: 'usd', hint: 'counted as revenue, not yet billed' },
    ].concat(credits ? [{ label: 'Credits not applied to an invoice', value: -credits, fmt: 'usd', hint: 'payments and credits sitting in receivables' }] : []),
    chart: (c.trend || []).length ? { title: 'Cash at month end', fmt: 'usd', series: [{ name: 'Cash', points: c.trend.map((t) => ({ m: t.m, v: num(t.bal) })) }] } : null,
    table: { title: 'Largest past-due invoices', cols: [{ k: 'cust', label: 'Customer' }, { k: 'job', label: 'Job' }, { k: 'amt', label: 'Amount', fmt: 'usd' }, { k: 'days', label: 'Days past due', fmt: 'num' }],
      rows: lateRows.map((r) => Object.assign({}, r, { status: r.days > 60 ? 'red' : r.days > 30 ? 'yellow' : undefined })) },
    tables: ahead ? [ahead] : [],
    alerts: lateRows.filter((r) => r.days > 60 && r.amt >= 25000).slice(0, 5).map((r) => ({ sev: r.days > 90 ? 'red' : 'yellow', text: r.cust + ' owes ' + usd(r.amt), detail: r.days + ' days past due' + (r.job ? ' on ' + r.job : '') + '.' })),
  };
}

function equipment(f, scope, cur) {
  const R = RULES.equip, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12);
  const rows = (f.eqM || []).filter(inScope(scope)), hrs = (ms) => sum(rows.filter((x) => ms.includes(x.m)), (x) => x.hrs);
  const h3 = hrs(m3), h12 = hrs(m12), units = sum(f.eq || [], (e) => e.units), idle = sum(f.eq || [], (e) => e.idle);
  const avail = units * sum(m3, workdays) * 8, util = scope === 'ALL' ? div(h3, avail) : null, drop = h12 ? 1 - (h3 / 3) / (h12 / 12) : 0;
  const why = [];
  let status = 'green';
  if (util != null && util < R.utilRed) { status = 'red'; why.push('The fleet worked ' + pct(util) + ' of the hours it was available over the last 3 months.'); }
  else if (drop > R.dropRed) { status = 'red'; why.push('Machine hours are down ' + pct(drop) + ' on the 12-month average.'); }
  else {
    if (util != null && util < R.utilYellow) why.push('The fleet worked ' + pct(util) + ' of the hours it was available over the last 3 months.');
    if (drop > R.dropYellow) why.push('Machine hours are down ' + pct(drop) + ' on the 12-month average.');
    if (why.length) status = 'yellow';
  }
  if (!rows.length) status = 'none';
  const cats = (f.eq || []).map((e) => ({ name: e.name, units: e.units, idle: e.idle, hrs90: e.hrs90, per: div(e.hrs90, e.units * 3), util: div(e.hrs90, e.units * sum(m3, workdays) * 8), status: e.units && e.idle >= Math.max(2, e.units / 2) ? 'yellow' : undefined })).sort((a, b) => b.units - a.units);
  return {
    key: 'equipment', title: 'Equipment utilization', status, value: scope === 'ALL' ? util : h3, fmt: scope === 'ALL' ? 'pct' : 'num', sub: scope === 'ALL' ? 'Of available hours worked, last 3 months' : 'Machine hours on this state\'s jobs, last 3 months', why,
    how: 'Hours charged to jobs by owned heavy equipment, against 8 hours a working day for every machine. Red: under ' + pct(R.utilRed) + ', or hours ' + pct(R.dropRed) + ' below the 12-month average. Yellow: under ' + pct(R.utilYellow) + ', or ' + pct(R.dropYellow) + ' below.',
    note: scope === 'ALL' ? '' : 'Machines move between states, so the count of machines and the idle list are for the whole fleet.',
    metrics: [
      { label: 'Machine hours, last 3 months', value: h3, fmt: 'num', hint: 'monthly average over 12 months ' + Math.round(h12 / 12).toLocaleString('en-US') },
      { label: 'Owned heavy machines', value: units, fmt: 'num' },
      { label: 'No hours in 90 days', value: idle, fmt: 'num', status: units && idle / units > 0.25 ? 'yellow' : undefined },
      { label: 'Hours per machine per month', value: div(h3, units * 3), fmt: 'num' },
    ],
    chart: { title: 'Machine hours charged to jobs', fmt: 'num', series: [{ name: 'Hours', points: m12.concat([cur]).map((m) => ({ m, v: hrs([m]) })) }] },
    table: { title: 'By type of machine, last 3 months', cols: [{ k: 'name', label: 'Type' }, { k: 'units', label: 'Machines', fmt: 'num' }, { k: 'idle', label: 'Idle 90 days', fmt: 'num' }, { k: 'hrs90', label: 'Hours', fmt: 'num' }, { k: 'per', label: 'Per machine / month', fmt: 'num' }, { k: 'util', label: 'Utilization', fmt: 'pct' }], rows: cats },
    alerts: scope === 'ALL' && idle >= 3 ? [{ sev: 'yellow', text: idle + ' owned machines have no hours in 90 days', detail: cats.filter((c) => c.idle).map((c) => c.idle + ' ' + c.name).join(', ') + '.' }] : [],
  };
}

function maintenance(f, scope, cur) {
  const R = RULES.maint, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12);
  const rows = (f.eqM || []).filter(inScope(scope)), of = (ms, k) => sum(rows.filter((x) => ms.includes(x.m)), (x) => x[k]);
  const c3 = of(m3, 'maint'), c12 = of(m12, 'maint'), r3 = div(c3, of(m3, 'hrs')), r12 = div(c12, of(m12, 'hrs')), up = r3 != null && r12 ? r3 / r12 - 1 : 0;
  const why = [];
  let status = 'green';
  if (up > R.upRed) { status = 'red'; why.push('Repairs cost $' + Math.round(r3) + ' per machine hour over the last 3 months, up ' + pct(up) + ' on the last 12.'); }
  else if (up > R.upYellow) { status = 'yellow'; why.push('Repairs cost $' + Math.round(r3) + ' per machine hour over the last 3 months, up ' + pct(up) + ' on the last 12.'); }
  if (!rows.length) status = 'none';
  const top = (f.eqTop || []).map((u) => ({ unit: u.unit + ' ' + (u.name || ''), maint365: u.maint365, hrs365: u.hrs365, per: div(u.maint365, u.hrs365), status: r12 && u.hrs365 > 100 && u.maint365 / u.hrs365 > r12 * R.unit ? 'yellow' : undefined }));
  return {
    key: 'maintenance', title: 'Maintenance costs', status, value: r3, fmt: 'usd0', sub: 'Repair cost per machine hour, last 3 months', why,
    how: 'Shop labor, parts and outside repairs on equipment, for each hour machines were charged to jobs. Red: the last 3 months are ' + pct(R.upRed) + ' above the last 12. Yellow: ' + pct(R.upYellow) + ' above. A machine is flagged at ' + R.unit + ' times the fleet\'s cost per hour.',
    note: 'Fuel, depreciation, insurance and the rent paid to All American Equipment are not in these figures.',
    metrics: [
      { label: 'Repairs, last 3 months', value: c3, fmt: 'usd' },
      { label: 'Repairs, last 12 months', value: c12, fmt: 'usd' },
      { label: 'Per machine hour, last 3 months', value: r3, fmt: 'usd0', status: status === 'none' ? undefined : status === 'green' ? undefined : status },
      { label: 'Per machine hour, last 12 months', value: r12, fmt: 'usd0' },
    ],
    chart: { title: 'Repair cost by month', fmt: 'usd', series: [{ name: 'Repairs', points: m12.concat([cur]).map((m) => ({ m, v: of([m], 'maint') })) }] },
    table: scope === 'ALL' ? { title: 'Machines that cost the most to keep running, last 12 months', cols: [{ k: 'unit', label: 'Machine' }, { k: 'maint365', label: 'Repairs', fmt: 'usd' }, { k: 'hrs365', label: 'Hours', fmt: 'num' }, { k: 'per', label: 'Per hour', fmt: 'usd0' }], rows: top } : null,
    alerts: scope === 'ALL' ? top.filter((u) => u.status).slice(0, 4).map((u) => ({ sev: 'yellow', text: u.unit.trim() + ' costs $' + Math.round(u.per) + ' an hour to keep running', detail: usd(u.maint365) + ' of repairs over ' + Math.round(u.hrs365).toLocaleString('en-US') + ' hours in 12 months; the fleet runs at $' + Math.round(r12) + '.' })) : [],
  };
}

function labor(f, scope, cur) {
  const R = RULES.labor, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12), rows = (f.labor || []).filter(inScope(scope));
  const of = (ms, k) => sum(rows.filter((x) => ms.includes(x.m)), (x) => x[k]);
  const ot = (ms) => div(of(ms, 'ot'), of(ms, 'ot') + of(ms, 'reg')), o3 = ot(m3), o12 = ot(m12), last = m3[2];
  const why = [];
  let status = 'green';
  if (o3 != null && o3 >= R.otRed) { status = 'red'; why.push('Overtime is ' + pct(o3) + ' of hourly hours over the last 3 months.'); }
  else if (o3 != null && o3 >= R.otYellow) { status = 'yellow'; why.push('Overtime is ' + pct(o3) + ' of hourly hours over the last 3 months.'); }
  if (!rows.length) status = 'none';
  return {
    key: 'labor', title: 'Labor', status, value: o3, fmt: 'pct', sub: 'Overtime share of hourly hours, last 3 months', why,
    how: 'Hourly payroll hours. Red: overtime is ' + pct(R.otRed) + ' of hours or more. Yellow: ' + pct(R.otYellow) + ' or more.',
    note: 'Salaried hours are left out. Nobody is named: these are totals.',
    metrics: [
      { label: 'Hourly hours, last 3 months', value: of(m3, 'reg') + of(m3, 'ot'), fmt: 'num' },
      { label: 'Overtime hours, last 3 months', value: of(m3, 'ot'), fmt: 'num', hint: pct(o3) + ' of hours; last 12 months ' + pct(o12) },
      { label: 'Hourly pay, last 3 months', value: of(m3, 'amt'), fmt: 'usd' },
      { label: 'People paid in ' + monthName(last), value: of([last], 'people'), fmt: 'num' },
    ],
    chart: { title: 'Hourly hours by month', fmt: 'num', series: [{ name: 'Regular', points: m12.concat([cur]).map((m) => ({ m, v: of([m], 'reg') })) }, { name: 'Overtime', points: m12.concat([cur]).map((m) => ({ m, v: of([m], 'ot') })) }] },
    table: { title: 'By month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }, { k: 'reg', label: 'Regular', fmt: 'num' }, { k: 'ot', label: 'Overtime', fmt: 'num' }, { k: 'share', label: 'Overtime share', fmt: 'pct' }, { k: 'people', label: 'People', fmt: 'num' }, { k: 'amt', label: 'Pay', fmt: 'usd' }],
      rows: m12.concat([cur]).reverse().map((m) => ({ m, reg: of([m], 'reg'), ot: of([m], 'ot'), share: ot([m]), people: of([m], 'people'), amt: of([m], 'amt'), status: ot([m]) >= R.otRed ? 'red' : ot([m]) >= R.otYellow ? 'yellow' : undefined })) },
  };
}

function production(f, scope, cur, today) {
  const R = RULES.prod, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12);
  const pl = (f.pl || []).filter(inScope(scope)).filter((x) => x.s !== 'CO'), lab = (f.labor || []).filter(inScope(scope));
  const per = (ms) => div(sum(pl.filter((x) => ms.includes(x.m)), (x) => x.rev), sum(lab.filter((x) => ms.includes(x.m)), (x) => x.reg + x.ot));
  const p3 = per(m3), p12 = per(m12), down = p3 != null && p12 ? 1 - p3 / p12 : 0;
  const late = (f.jobs || []).filter(inScope(scope)).filter(activeJob).filter((j) => j.close && j.close < today && num(j.contract) - num(j.billed) > num(j.contract) * R.late)
    .map((j) => ({ name: j.job + ' ' + j.name, pm: j.pm || '', close: j.close, left: num(j.contract) - num(j.billed), leftPct: div(num(j.contract) - num(j.billed), num(j.contract)), status: 'yellow' })).sort((a, b) => b.left - a.left);
  const why = [];
  let status = 'green';
  if (down > R.downRed) { status = 'red'; why.push('Revenue earned per labor hour is down ' + pct(down) + ' on the last 12 months.'); }
  else {
    if (down > R.downYellow) why.push('Revenue earned per labor hour is down ' + pct(down) + ' on the last 12 months.');
    if (late.length) why.push(late.length + ' job' + (late.length === 1 ? ' is' : 's are') + ' past the planned finish with work left to bill.');
    if (why.length) status = 'yellow';
  }
  const said = down > R.downYellow ? why.slice(0, 1) : [];   // the late jobs are listed one by one
  if (p3 == null && !late.length) status = 'none';
  return {
    key: 'production', title: 'Production', status, value: p3, fmt: 'usd0', sub: 'Revenue earned per hourly labor hour, last 3 months', why, said,
    how: 'Revenue for each hourly hour worked. Red: the last 3 months are ' + pct(R.downRed) + ' below the last 12. Yellow: ' + pct(R.downYellow) + ' below, or a job is past its planned finish with more than ' + pct(R.late) + ' of its contract left to bill.',
    note: 'Yards moved per day are not kept anywhere yet: the daily production reports save a picture, not the numbers. Until they do, this is the closest measure.',
    metrics: [
      { label: 'Per labor hour, last 3 months', value: p3, fmt: 'usd0', status: status === 'red' ? 'red' : down > R.downYellow ? 'yellow' : undefined },
      { label: 'Per labor hour, last 12 months', value: p12, fmt: 'usd0' },
      { label: 'Jobs past the planned finish', value: late.length, fmt: 'num', status: late.length ? 'yellow' : undefined },
    ],
    chart: { title: 'Revenue per labor hour by month', fmt: 'usd0', series: [{ name: 'Per hour', points: m12.map((m) => ({ m, v: per([m]) || 0 })) }] },
    table: { title: 'Past the planned finish, with work left to bill', cols: [{ k: 'name', label: 'Job' }, { k: 'pm', label: 'PM' }, { k: 'close', label: 'Planned finish', fmt: 'date' }, { k: 'left', label: 'Left to bill', fmt: 'usd' }, { k: 'leftPct', label: 'Of contract', fmt: 'pct' }], rows: late },
    alerts: late.slice(0, 4).map((j) => ({ sev: 'yellow', text: j.name + ' is past its planned finish', detail: 'Planned for ' + dayName(j.close) + ', with ' + usd(j.left) + ' (' + pct(j.leftPct) + ') still to bill.' })),
  };
}

function backlog(f, scope, cur) {
  const R = RULES.backlog, jobs = (f.jobs || []).filter(inScope(scope)).filter((j) => num(j.contract) > num(j.billed) + 1);
  const left = sum(jobs, (j) => j.contract - j.billed), monthly = sum((f.pl || []).filter(inScope(scope)).filter((x) => lastMonths(cur, 12).includes(x.m)), (x) => x.rev) / 12;
  const months = div(left, monthly), start = addMonths(cur, -3), fresh = (f.jobs || []).filter(inScope(scope)).filter((j) => j.start && j.start >= start);
  const why = [];
  let status = 'green';
  if (months != null && months < R.red) { status = 'red'; why.push('Work on the books covers ' + months.toFixed(1) + ' months at the pace of the last year.'); }
  else if (months != null && months < R.yellow) { status = 'yellow'; why.push('Work on the books covers ' + months.toFixed(1) + ' months at the pace of the last year.'); }
  if (!(f.jobs || []).length) status = 'none';
  return {
    key: 'backlog', title: 'Backlog', status, value: left, fmt: 'usd', sub: 'Under contract and not yet billed', why,
    how: 'Contract value not yet billed on open jobs, against the average monthly revenue of the last 12 months. Red: under ' + R.red + ' months of work. Yellow: under ' + R.yellow + ' months.',
    note: 'Work that has been won but has no contract entered yet is not counted.',
    metrics: [
      { label: 'Left to bill', value: left, fmt: 'usd', hint: jobs.length + ' jobs' },
      { label: 'Months of work', value: months, fmt: 'dec', status: status === 'none' || status === 'green' ? undefined : status, hint: 'at ' + usd(monthly) + ' a month' },
      { label: 'New contracts, last 3 months', value: sum(fresh, (j) => j.contract), fmt: 'usd', hint: fresh.length + ' jobs' },
    ],
    table: { title: 'Work left, largest first', cols: [{ k: 'name', label: 'Job' }, { k: 'pm', label: 'PM' }, { k: 'contract', label: 'Contract', fmt: 'usd' }, { k: 'left', label: 'Left to bill', fmt: 'usd' }, { k: 'close', label: 'Planned finish', fmt: 'date' }],
      rows: jobs.map((j) => ({ name: j.job + ' ' + j.name, pm: j.pm || '', contract: num(j.contract), left: num(j.contract) - num(j.billed), close: j.close || '' })).sort((a, b) => b.left - a.left) },
  };
}

// Safety, from the app's own records. records = [{ kind:'incident'|'jha'|'toolbox', date:'YYYY-MM-DD', s, job, name, types:[…] }]
function safety(records, scope, today) {
  const R = RULES.safety, rows = (records || []).filter(inScope(scope)), ago = (d) => Math.round((Date.parse(today) - Date.parse(d)) / 86400000);
  const inc = rows.filter((r) => r.kind === 'incident' && r.date && ago(r.date) >= 0).sort((a, b) => b.date.localeCompare(a.date));
  const hurt = inc.filter((r) => (r.types || []).includes('Injury')), within = (list, n) => list.filter((r) => ago(r.date) <= n);
  const jha = rows.filter((r) => r.kind === 'jha' && r.date && ago(r.date) >= 0), talks = rows.filter((r) => r.kind === 'toolbox' && r.date && ago(r.date) >= 0);
  const why = [];
  let status = 'green';
  if (within(hurt, R.injuryDays).length) { status = 'red'; why.push('An injury was reported in the last ' + R.injuryDays + ' days.'); }
  else {
    if (within(inc, R.anyDays).length) why.push(within(inc, R.anyDays).length + ' incident report' + (within(inc, R.anyDays).length === 1 ? '' : 's') + ' in the last ' + R.anyDays + ' days.');
    if (!within(jha, R.jhaDays).length) why.push('No JHA has been filed in the last ' + R.jhaDays + ' days.');
    if (why.length) status = 'yellow';
  }
  const since = hurt.length ? ago(hurt[0].date) : null;
  return {
    key: 'safety', title: 'Safety', status, value: since, fmt: since == null ? 'text' : 'days', sub: since == null ? 'No injury on record in the app' : 'Since the last reported injury', why,
    how: 'From the incident reports, JHAs and toolbox talks filed in this app. Red: an injury reported in the last ' + R.injuryDays + ' days. Yellow: any incident in the last ' + R.anyDays + ' days, or no JHA filed in ' + R.jhaDays + ' days.',
    note: 'Only what crews have filed in the Field Assistant is counted.',
    metrics: [
      { label: 'Incident reports, last 30 days', value: within(inc, 30).length, fmt: 'num', status: within(inc, 30).length ? 'yellow' : undefined },
      { label: 'Incident reports, last 90 days', value: within(inc, 90).length, fmt: 'num' },
      { label: 'Injuries, last 12 months', value: within(hurt, 365).length, fmt: 'num' },
      { label: 'JHAs filed, last 7 days', value: within(jha, 7).length, fmt: 'num', status: within(jha, R.jhaDays).length ? undefined : 'yellow' },
      { label: 'Toolbox talks, last 30 days', value: within(talks, 30).length, fmt: 'num' },
    ],
    table: { title: 'Incident reports, newest first', cols: [{ k: 'date', label: 'Date', fmt: 'date' }, { k: 'name', label: 'Job' }, { k: 'what', label: 'Type' }],
      rows: within(inc, 365).slice(0, 25).map((r) => ({ date: r.date, name: [r.job, r.name].filter(Boolean).join(' '), what: (r.types || []).join(', '), status: (r.types || []).includes('Injury') ? 'red' : undefined })) },
    alerts: within(inc, R.anyDays).slice(0, 4).map((r) => ({ sev: (r.types || []).includes('Injury') && ago(r.date) <= R.injuryDays ? 'red' : 'yellow', text: ((r.types || []).join(', ') || 'Incident') + ' reported' + (r.name ? ' at ' + r.name : ''), detail: 'On ' + dayName(r.date) + '.' })),
  };
}

// Everything one scope shows. today = 'YYYY-MM-DD' (defaults to the day the facts are from).
// goals = the revenue goals ({ years, growth, at, by }) or nothing.
function buildView(facts, scope, safetyRecords, today, goals) {
  const f = facts || {}, day = today || f.asOf || new Date().toISOString().slice(0, 10), cur = (f.asOf || day).slice(0, 7);
  const areas = [financial(f, scope, cur, goals), projects(f, scope), cash(f, scope, cur), backlog(f, scope, cur), production(f, scope, cur, f.asOf || day), labor(f, scope, cur), equipment(f, scope, cur), maintenance(f, scope, cur), safety(safetyRecords, scope, day)];
  const alerts = [];
  areas.forEach((a) => {
    // an area that is red or yellow speaks first, then the particular jobs, invoices and machines behind it
    if (a.status === 'red' || a.status === 'yellow') (a.quiet ? [] : a.said || a.why || []).forEach((t) => alerts.push({ sev: a.status, area: a.key, title: a.title, text: t, detail: '' }));
    (a.alerts || []).forEach((x) => alerts.push({ sev: x.sev, area: a.key, title: a.title, text: x.text, detail: x.detail || '' }));
    delete a.alerts; delete a.quiet; delete a.said;
  });
  alerts.sort((a, b) => rank[a.sev] - rank[b.sev]);
  const count = (s) => areas.filter((a) => a.status === s).length;
  return { scope, scopeName: SCOPE_NAME[scope], asOf: f.asOf || '', books: f.books || {}, hasFacts: !!f.asOf, overall: { status: worst(areas.map((a) => a.status)), red: count('red'), yellow: count('yellow'), green: count('green') }, alerts, areas };
}

// ---------- taking the facts in ----------
const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const int = (v) => Math.round(num(v));
const month = (v) => (/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : '');
const date = (v) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(v || '')) ? String(v) : '');
const st = (v) => (v === 'CA' || v === 'TX' ? v : 'CO');
const list = (v, cap, f) => (Array.isArray(v) ? v.slice(0, cap).map((x) => f(x && typeof x === 'object' ? x : {})).filter(Boolean) : []);

// What was sent -> clean facts, or { error }. Nothing but these fields is kept.
function cleanFacts(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (!date(r.asOf)) return { error: 'The figures need the date they are from (asOf).' };
  const b = r.books || {}, c = r.cash || {}, ap = r.ap || {};
  const facts = {
    v: 1, asOf: date(r.asOf), books: { glClosed: month(b.glClosed), subClosed: month(b.subClosed), payroll: date(b.payroll) },
    pl: list(r.pl, 400, (x) => (month(x.m) ? { m: month(x.m), s: st(x.s), rev: int(x.rev), cost: int(x.cost), ovh: int(x.ovh), oth: int(x.oth) } : null)),
    cash: { bank: list(c.bank, 20, (x) => ({ name: text(x.name, 60), bal: int(x.bal) })), ar: int(c.ar), ret: int(c.ret), ap: int(c.ap), under: int(c.under), over: int(c.over), trend: list(c.trend, 40, (x) => (month(x.m) ? { m: month(x.m), bal: int(x.bal) } : null)) },
    ar: list(r.ar, 6, (x) => ({ s: st(x.s), cur: int(x.cur), d30: int(x.d30), d60: int(x.d60), d90: int(x.d90), old: int(x.old), ret: int(x.ret), credits: int(x.credits) })),
    arLate: list(r.arLate, 40, (x) => ({ s: st(x.s), cust: text(x.cust, 80), job: text(x.job, 20), amt: int(x.amt), days: int(x.days) })),
    ap: { cur: int(ap.cur), d30: int(ap.d30), d60: int(ap.d60), old: int(ap.old) },
    jobs: list(r.jobs, 400, (x) => (text(x.job, 20) ? { job: text(x.job, 20), name: text(x.name, 80), s: st(x.s), pm: text(x.pm, 60), contract: int(x.contract), orig: int(x.orig), billed: int(x.billed), recd: int(x.recd), retain: int(x.retain), cost: int(x.cost), est: int(x.est), origEst: int(x.origEst), cost90: int(x.cost90), start: month(x.start), close: date(x.close) } : null)),
    eq: list(r.eq, 80, (x) => ({ cat: text(x.cat, 10), name: text(x.name, 60), units: int(x.units), idle: int(x.idle), hrs90: int(x.hrs90), hrs365: int(x.hrs365), maint365: int(x.maint365) })),
    eqM: list(r.eqM, 200, (x) => (month(x.m) ? { m: month(x.m), s: st(x.s), hrs: int(x.hrs), maint: int(x.maint) } : null)),
    eqTop: list(r.eqTop, 30, (x) => ({ unit: text(x.unit, 20), name: text(x.name, 60), maint365: int(x.maint365), hrs365: int(x.hrs365) })),
    labor: list(r.labor, 200, (x) => (month(x.m) ? { m: month(x.m), s: st(x.s), reg: int(x.reg), ot: int(x.ot), amt: int(x.amt), people: int(x.people) } : null)),
    yr: list(r.yr, 60, (x) => (int(x.y) >= 2000 && int(x.y) <= 2100 ? { y: int(x.y), s: st(x.s), rev: int(x.rev) } : null)),
  };
  if (!facts.pl.length && !facts.jobs.length) return { error: 'The figures are empty.' };
  return { facts };
}

// The document the figures are kept in. The load before is kept (`prev`) so a bad one can
// be seen and undone. auto = it came from the nightly update, not from somebody's file.
function factsDoc(old, facts, by, now, auto) {
  return { id: DOC_ID, ownerId: DOC_PK, type: 'dashboard_facts', facts, loadedAt: now, loadedBy: by, auto: !!auto,
    prev: old && old.facts ? { facts: old.facts, loadedAt: old.loadedAt || '', loadedBy: old.loadedBy || '', auto: !!old.auto } : null };
}
const NOTE_ID = 'dashboard-refresh';   // what the nightly update last did: { at, ok, error, asOf }

// The revenue goals as typed -> { goals } or { error }. years: [{ y, goal }] or { year: goal };
// a year with no amount is left out (it is worked out from the growth goal). growth is a fraction.
function cleanGoals(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, years = {};
  const rows = Array.isArray(r.years) ? r.years : Object.keys(r.years || {}).map((y) => ({ y, goal: r.years[y] }));
  for (const x of rows.slice(0, 60)) {
    const y = Number(x && x.y), goal = Number(x && x.goal);
    if (x == null || x.goal == null || x.goal === '' || goal === 0) continue;
    if (!Number.isInteger(y) || y < 2000 || y > 2100) return { error: 'A goal needs the year it is for.' };
    if (!Number.isFinite(goal) || goal < 0 || goal > 1e11) return { error: 'The goal for ' + y + ' is not an amount.' };
    years[y] = Math.round(goal);
  }
  const growth = r.growth == null || r.growth === '' ? 0 : Number(r.growth);
  if (!Number.isFinite(growth) || growth < -0.9 || growth > 5) return { error: 'The growth goal is not a percentage.' };
  return { goals: { years, growth: Math.round(growth * 10000) / 10000 } };
}
const goalsDoc = (goals, by, now) => ({ id: GOALS_ID, ownerId: DOC_PK, type: 'dashboard_goals', goals, setAt: now, setBy: by });

// Job number -> state: the last pair of digits is the division (02 California, 03 Texas).
const jobState = (code) => { const m = /-(0[23])-?$/.exec(String(code || '').trim()); return m ? (m[1] === '02' ? 'CA' : 'TX') : 'CO'; };

module.exports = { DOC_ID, DOC_PK, NOTE_ID, GOALS_ID, SCOPES, RULES, canSee, buildView, cleanFacts, factsDoc, cleanGoals, goalsDoc, goalFor, judgeJob, jobState, workdays, lastMonths };
