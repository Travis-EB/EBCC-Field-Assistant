// ============================================================================
// THE CEO DASHBOARD: who may see it, the figures it is built from, and how each
// area is judged green / yellow / red.
// ============================================================================
// Used by /api/dashboard. The brief (the CEO's email, 2026-12-21): a high-level
// snapshot of the company's health with the detail behind it; California, Texas and
// the company each on their own; and above all, problems brought to his attention
// before they grow. Green = doing well. Yellow = needs a discussion or a deeper look.
// Red = stop, this needs attention now.
// The rules below are the ones Travis set on 2026-12-22, after going through the
// dashboard with the CEO. Where a rule is his, the comment says so.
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
// 1. The accounting system (Vista) cannot be reached from this app's server, so its figures
//    arrive as one "facts" document (id 'dashboard-facts'). A separate function app reads
//    Vista every night, and when an executive taps "Update now", and saves it (nightly/, which
//    uses cleanFacts and factsDoc from this file). See dev/dashboard/README.md.
// 2. Machine hours and the state a machine is in come from Clue's daily feed, read by this
//    app's own server (shared/dashboardHours.js) into the document 'dashboard-hours'.
// 3. Safety is worked out live from the app's own incident reports, JHAs and toolbox talks.
//
//   facts = { v, asOf:'YYYY-MM-DD', books:{ glClosed, subClosed, payroll },
//     pl:    [{ m:'YYYY-MM', s:'CA'|'TX'|'CO', rev, cost, ovh, oth,          CO = corporate
//               wip, sEq, cEq, sInd, cInd, sOvh, cOvh, sHH, cHH }]           v 2 only, see below
//     cash:  { bank:[{ name, bal }], ar, ret, ap, under, over, trend:[{ m, bal }] }
//     ar:    [{ s, cur, d30, d60, d90, old, ret, credits }]   arLate: [{ s, cust, job, amt, days }]
//     ap:    { cur, d30, d60, old }
//     jobs:  [{ job, name, s, pm, contract, orig, billed, recd, retain, cost, est, origEst, cost90, start, close }]
//     eq:    [{ cat, name, units, idle, hrs90, hrs365, maint365 }]
//     eqM:   [{ m, s, hrs, maint }]      eqTop: [{ unit, name, maint365, hrs365 }]
//     eqU:   [{ unit, name, cat, serial, labor, parts, outside, h90, h365, m:[{ m, hrs, maint }] }]   v 2: every owned heavy machine
//     labor: [{ m, s, reg, ot, amt, people, sreg, sot, xreg, xot }]   s* = shop time, x* = on no job and no machine (v 2)
//     otJobs:[{ job, name, s, reg, ot }]   the jobs with the most overtime hours, last 3 full months (v 2)
//     yr:    [{ y, s, rev }] }   revenue of the years before the ones `pl` covers
//   v 2 in pl: wip = the month-end WIP adjustment, already inside rev (billed = rev - wip).
//   Overhead by area, as spent (s..) and as charged to jobs (c..): Eq equipment, Ind shop / project
//   management / safety, Ovh the office, HH heavy haul. ovh = all spent - all charged.
// Money is whole dollars. A month that has not been closed in the books can still change:
// the view says which months those are. Figures from before v 2 still draw: the parts that
// need the new fields are left out until the next update brings them.
//
//   hours = { at, day:'YYYY-MM-DD', hist:'YYYY-MM', units: [{ unit, s:'CA'|'TX'|'', div, last:'YYYY-MM-DD',
//             h90:[operating, idle], m:{ 'YYYY-MM':[operating, idle] } }], unmatched:[unit] }
//   unit = the accounting system's machine number. A machine Clue sends no hours for uses the
//   hours charged to jobs in the accounting system (Travis, 2026-12-22).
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
const HOURS_ID = 'dashboard-hours';
const DOC_PK = '__shared__';
const SCOPES = ['ALL', 'CA', 'TX'];
const SCOPE_NAME = { ALL: 'Company', CA: 'California', TX: 'Texas' };

const canSee = (user) => !!user && user.role === 'executive';

// THE RULES. Fractions are of 1 (0.12 = 12%). Change a number here to move a line.
const RULES = {
  // Travis, 2026-12-22: red = a loss in each of the last `run` full months. Yellow = the last full month is a loss, or its
  // profit is under `line` of one month's share of the year's revenue goal (of its own revenue for a state, which has no
  // goal). Also yellow: revenue more than `goal` behind the goal, once `goalMonths` of the year are in.
  fin: { run: 3, line: 0.08, goal: 0.05, goalMonths: 3 },
  job: { red: 0.03, yellow: 0.10, over: 0.02, fade: 0.05, under: 0.10, share: 0.25, small: 100000, gap: 50000, show: 10 },   // small = a contract too small to raise a yellow; gap = the least unbilled work worth a flag; show = jobs listed before "Show all"
  cash: { monthsRed: 1, monthsYellow: 2, lateRed: 0.25, lateYellow: 0.10, done: 0.98, nearly: 0.90 },   // done = billed out; nearly = close enough that what is left may be retention
  equip: { utilRed: 0.40, utilYellow: 0.55, dropRed: 0.30, dropYellow: 0.15, day: 8 },   // day = hours a machine is counted as available each working day (Travis, 2026-12-22)
  maint: { upRed: 0.30, upYellow: 0.15 },                                   // cost per machine hour, last 3 months against the last 12
  labor: { otRed: 0.30, otYellow: 0.20, jobs: 10 },                         // on all hourly hours together (Travis, 2026-12-22); jobs = how many jobs the overtime list shows
  prod: { downRed: 0.25, downYellow: 0.10, fte: 2080 },                     // fte = the hours a full-time employee works in a year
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
const signed = (v) => (v > 0 ? '+' : '') + usd(v);
const count = (v) => Math.round(v).toLocaleString('en-US');
const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => (m ? MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : '');
const monthLong = (m) => (m ? LONG[+m.slice(5, 7) - 1] : '');
const dayName = (d) => (d ? MONTHS[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8, 10)) + ', ' + d.slice(0, 4) : '');
// 'September to November 2026' for a run of months in one year, or with both years when it crosses one
const span = (ms) => (!ms.length ? '' : ms.length === 1 ? monthLong(ms[0]) + ' ' + ms[0].slice(0, 4)
  : monthLong(ms[0]) + (ms[0].slice(0, 4) === ms[ms.length - 1].slice(0, 4) ? '' : ' ' + ms[0].slice(0, 4)) + ' to ' + monthLong(ms[ms.length - 1]) + ' ' + ms[ms.length - 1].slice(0, 4));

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
// The year a "so far" figure is for and its full months: this year, or all of last year while it is still January.
function revenueSpan(cur) {
  const year = +cur.slice(0, 4), full = +cur.slice(5, 7) - 1, y = full > 0 ? year : year - 1, n = full > 0 ? full : 12;
  return { y, n, sofar: full > 0, name: full > 0 ? y + ' so far' : String(y), through: n === 12 ? '' : LONG[n - 1] };
}
// Revenue for the year so far, the month in progress included (Travis, 2026-12-22: every "so far" figure counts the
// month to date). null when the figures do not reach that far. In January it is last year's result.
function revenueSoFar(f, cur, scope) {
  const sp = revenueSpan(cur), base = revenueOf(f, sp.y, sp.n, scope);
  return base == null ? null : base + (sp.sofar ? sum((f.pl || []).filter(inScope(scope || 'ALL')).filter((x) => x.m === cur), (x) => x.rev) : 0);
}
// What the Financial performance area shows about the goals. Revenue is the year so far, month to date included; it is
// compared with the goal for the FULL months only, because most of a month is billed at its end and a goal that grew
// by the day would make every mid-month look behind (Travis, 2026-12-22).
function revenueGoals(f, cur, goals) {
  const R = RULES.fin, year = +cur.slice(0, 4), full = +cur.slice(5, 7) - 1, ys = goalYears(goals), growth = num(goals && goals.growth);
  const run = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
  const edit = { growth, years: run(ys.length ? Math.min(ys[0], year - 1) : year - 1, year + 4).map((y) => ({ y, goal: ys.includes(y) ? num(goals.years[y]) : null, auto: goalFor(goals, y, false) })) };
  if (!ys.length) return { set: false, edit };
  const sp = revenueSpan(cur), hy = sp.y, hn = sp.n;
  const actual = revenueSoFar(f, cur), goalYear = goalFor(goals, hy), head = actual != null && goalYear != null;
  const toDate = head ? Math.round(goalYear * hn / 12) : null, over = head ? actual - toDate : null, share = head ? div(over, toDate) : null;
  const behind = head && hn >= R.goalMonths && share != null && share < -R.goal, side = hn === 12 ? ' the goal' : ' the goal through ' + sp.through;
  const act = (y) => (y < year ? revenueOf(f, y, 12) : y === year && full > 0 ? revenueSoFar(f, cur) : null);
  const years = run(Math.max(ys[0], year - 4), year + 4), last = ys[ys.length - 1];
  const row = (label, goal, got) => { const s = goal && got != null ? got / goal - 1 : null; return { label, goal, actual: got, share: s, status: s == null ? undefined : s >= 0 ? 'green' : 'yellow' }; };
  const rows = [];
  years.forEach((y) => {
    const goal = goalFor(goals, y);
    if (y === year && full > 0) { rows.push(row(y + ' so far, against the goal through ' + sp.through, goal == null ? null : Math.round(goal * full / 12), act(y))); rows.push({ label: y + ', full year', goal, actual: null, share: null }); }
    else rows.push(row(String(y), goal, act(y)));
  });
  return {
    set: true, edit, behind, setAt: String((goals && goals.at) || ''), setBy: String((goals && goals.by) || ''),
    why: behind ? 'Revenue for ' + sp.name + ' is ' + pct1(-share) + ' behind' + side + ' (' + usd(-over) + ' short).' : '',
    card: head ? { text: 'Revenue ' + usd2(actual) + ', ' + pct1(Math.abs(share)) + (over >= 0 ? ' above' : ' below') + side, status: over >= 0 ? 'green' : behind ? 'yellow' : 'none' } : null,
    metrics: !head ? [] : [
      { label: 'Revenue, ' + sp.name, value: actual, fmt: 'usd2', hint: sp.sofar ? LONG[full] + ' to date included' : '' },
      { label: hn === 12 ? 'Goal for ' + hy : 'Goal through ' + sp.through, value: toDate, fmt: 'usd2', hint: hn === 12 ? '' : hn + ' of 12 months of the ' + hy + ' goal' },
      { label: 'Over (under)' + side, value: over, fmt: 'usd2', status: over >= 0 ? 'green' : behind ? 'yellow' : undefined, hint: pct1(Math.abs(share)) + (over >= 0 ? ' above' : ' below') },
    ].concat(hn === 12 ? [] : [{ label: 'Goal for all of ' + hy, value: goalYear, fmt: 'usd2', hint: actual >= goalYear ? 'already passed' : usd(goalYear - actual) + ' to go' }])
      .concat(year + 4 > last ? [{ label: 'Growth goal a year', value: growth, fmt: 'pct1', hint: 'for the years after ' + last }] : []),
    chart: { title: 'Revenue against the goal, by year', fmt: 'usd2', foot: full > 0 ? year + ' is the year so far.' : '',
      series: [{ name: 'Goal', points: years.map((y) => ({ l: String(y), v: goalFor(goals, y) })) }, { name: 'Actual', points: years.map((y) => ({ l: String(y), v: act(y) })) }] },
    table: { title: 'Goals by year', cols: [{ k: 'label', label: 'Year' }, { k: 'goal', label: 'Revenue goal', fmt: 'usd0' }, { k: 'actual', label: 'Actual revenue', fmt: 'usd0' }, { k: 'share', label: 'Above (below)', fmt: 'pct1' }], rows },
  };
}

// ---------- the areas ----------
// The four areas of overhead in the books: what each spent, and the one account that charges it to jobs.
const OVERHEAD = [
  { name: 'Equipment', s: 'sEq', c: 'cEq' },
  { name: 'Shop, project management and safety', s: 'sInd', c: 'cInd' },
  { name: 'Office overhead', s: 'sOvh', c: 'cOvh' },
  { name: 'Heavy haul', s: 'sHH', c: 'cHH' },
];
function financial(f, scope, cur, goals) {
  const R = RULES.fin, rows = (f.pl || []).filter(inScope(scope)), split = rows.some((x) => x.wip !== undefined);
  const have = new Set((f.pl || []).map((x) => x.m));
  const of = (months) => {
    const r = rows.filter((x) => months.includes(x.m)), t = (k) => sum(r, (x) => x[k]);
    const rev = t('rev'), cost = t('cost'), ovh = t('ovh'), oth = t('oth'), wip = t('wip');
    return { any: r.length > 0, rev, wip, billed: rev - wip, cost, ovh, oth, spent: sum(OVERHEAD, (a) => t(a.s)), charged: sum(OVERHEAD, (a) => t(a.c)),
      gp: rev - cost, net: rev - cost - ovh - oth, gm: div(rev - cost, rev), nm: div(rev - cost - ovh - oth, rev) };
  };
  const year = cur.slice(0, 4), fullM = lastMonths(cur, 12).filter((m) => m.slice(0, 4) === year), ytdM = fullM.concat([cur]);
  const ytd = of(ytdM), full = of(fullM), prev = of(fullM.map((m) => addMonths(m, -12)));
  const last3 = lastMonths(cur, R.run), L = last3[last3.length - 1], one = last3.map((m) => of([m])), last = one[one.length - 1];
  const open = f.books && f.books.subClosed ? lastMonths(cur, 12).concat([cur]).filter((m) => m > f.books.subClosed) : [];
  const co = scope === 'ALL' ? '' : ' before corporate overhead';
  // the line a month's profit has to clear to be green
  const gy = +L.slice(0, 4), goal = scope === 'ALL' ? goalFor(goals, gy) : null, line = goal != null ? goal / 12 * R.line : last.rev * R.line;
  const lineIs = goal != null ? pct(R.line) + ' of one month\'s share of the ' + gy + ' revenue goal' : pct(R.line) + ' of the month\'s revenue';
  const wipSay = (o) => (split && Math.abs(o.wip) >= 1000 ? ' That is after a WIP adjustment of ' + signed(o.wip) + '; before it the month ' + (o.net - o.wip >= 0 ? 'made ' : 'lost ') + usd(Math.abs(o.net - o.wip)) + '.' : '');
  // why = the reasons as the main view gives them (the tile and Needs attention). more = the same reasons as the opened
  // area gives them, with what the WIP adjustment did to the month. Travis, 2026-12-28: the WIP part is not on the main view.
  const why = [], more = [], say = (t, wip) => { why.push(t); more.push(t + (wip || '')); };
  let status = 'green', soft = [];
  if (one.every((o) => o.any && o.net < 0)) {
    status = 'red'; soft = last3.filter((m) => open.includes(m));
    say('Each of the last ' + R.run + ' months lost money' + co + ': ' + last3.map((m, i) => monthLong(m) + ' ' + usd(-one[i].net)).join(', ') + '.',
      split && Math.abs(sum(one, (o) => o.wip)) >= 1000 ? ' WIP adjustments over those months came to ' + signed(sum(one, (o) => o.wip)) + '.' : '');
  } else if (last.any && last.net < 0) { status = 'yellow'; soft = [L].filter((m) => open.includes(m)); say(monthLong(L) + ' lost ' + usd(-last.net) + co + '.', wipSay(last)); }
  else if (last.any && last.net < line) { status = 'yellow'; soft = [L].filter((m) => open.includes(m)); say(monthLong(L) + ' made ' + usd(last.net) + co + ', under the ' + usd(line) + ' line (' + lineIs + ').', wipSay(last)); }
  if (why.length && soft.length) { const t = ' ' + (soft.length === 1 ? monthLong(soft[0]) + ' is' : soft.length === last3.length ? 'Those months are' : soft.map(monthLong).join(' and ') + ' are') + ' not closed in the books yet, so this can change.'; why[0] += t; more[0] += t; }
  // the revenue goals are the company's; behind them is worth a discussion (yellow), never red by itself
  const g = scope === 'ALL' ? revenueGoals(f, cur, goals) : null;
  if (g && g.behind) { say(g.why); if (status === 'green') status = 'yellow'; }
  if (!rows.length) status = 'none';
  // the tile's revenue line: against the goal for the company, the figure itself for a state (same months, so the states add up)
  const sp = revenueSpan(cur), got = rows.length ? revenueSoFar(f, cur, scope) : null, all = scope === 'ALL' ? null : revenueSoFar(f, cur);
  const mine = got == null || scope === 'ALL' ? [] : [{ label: 'Revenue, ' + sp.name, value: got, fmt: 'usd2', hint: all > 0 ? pct(got / all) + ' of the company' : '' }];
  const months = lastMonths(cur, 12).concat([cur]);
  // net income of the 12 months ending with m; null where the figures do not reach back a full year
  const roll = (m) => { const ms = lastMonths(addMonths(m, 1), 12); return ms.every((x) => have.has(x)) ? of(ms).net : null; };
  const corp = scope === 'ALL' ? '' : ' Corporate overhead is not included in a state\'s figures.';
  const through = fullM.length ? (fullM.length === 1 ? 'January' : 'January to ' + monthLong(fullM[fullM.length - 1])) : '';
  const monthStatus = status === 'none' || !last.any ? undefined : last.net < 0 ? (status === 'red' ? 'red' : 'yellow') : last.net < line ? 'yellow' : undefined;
  const overhead = split ? [
    { label: 'Overhead spent, ' + year + ' so far', value: ytd.spent, fmt: 'usd2', hint: 'equipment, shop and office costs before any is charged to a job' },
    { label: 'Charged to jobs', value: ytd.charged, fmt: 'usd2', hint: 'what jobs were charged for that overhead, at set rates' },
    { label: 'Overhead not covered by jobs', value: ytd.ovh, fmt: 'usd2', hint: ytd.ovh < 0 ? 'jobs were charged more than was spent' : 'spent, less what jobs were charged' },
  ] : [{ label: 'Overhead not covered by jobs', value: ytd.ovh, fmt: 'usd', hint: ytd.ovh < 0 ? 'jobs were charged more than was spent' : 'overhead spent, less what jobs were charged' }];
  const areas = OVERHEAD.map((a) => { const r = rows.filter((x) => ytdM.includes(x.m)), spent = sum(r, (x) => x[a.s]), charged = sum(r, (x) => x[a.c]); return { name: a.name, spent, charged, gap: spent - charged }; }).filter((a) => a.spent || a.charged);
  return {
    key: 'financial', title: 'Financial performance', status, value: ytd.net, fmt: 'usd', sub: 'Net income, ' + year + ' so far' + (scope === 'ALL' ? '' : ', before corporate overhead'),
    why, whyMore: more.some((t, i) => t !== why[i]) ? more : undefined,
    how: 'Judged month by month on ' + (scope === 'ALL' ? 'net income' : 'income before corporate overhead') + ', the books\' own figure. Red: each of the last ' + R.run + ' full months lost money. Yellow: the last full month lost money, or made less than ' +
      (scope === 'ALL' ? pct(R.line) + ' of one month\'s share of the year\'s revenue goal (' + pct(R.line) + ' of its own revenue when no goal is set)' : pct(R.line) + ' of its own revenue') + '. A month that is not closed yet still counts, and the reason says so.' +
      (g && g.set ? ' Also yellow when revenue is more than ' + pct(R.goal) + ' behind the goal, once ' + R.goalMonths + ' full months of the year are in.' : ''),
    goalLine: g && g.card ? g.card : got != null ? { text: 'Revenue ' + usd2(got) + ', ' + sp.name } : undefined,
    goals: g ? { set: g.set, edit: g.edit, setAt: g.setAt, setBy: g.setBy, metrics: g.metrics, chart: g.chart, table: g.table } : goalYears(goals).length ? { state: true, metrics: mine } : undefined,
    note: (split ? 'Revenue is what was billed plus accounting\'s month-end WIP adjustment, which moves revenue between months to match the work done by cost. ' : '') +
      'Job cost in the books includes equipment and indirect charges at set rates; what jobs were charged above or below the real cost shows up as overhead not covered. That is why the judgement is made after overhead.' +
      (open.length ? ' The books are closed through ' + monthName(f.books.subClosed) + '. Later months can still change.' : '') + corp,
    metrics: [
      { label: 'Revenue, ' + year + ' so far', value: ytd.rev, fmt: 'usd2', hint: prev.rev && through ? through + ' is ' + (full.rev >= prev.rev ? 'up ' : 'down ') + pct(Math.abs(full.rev / prev.rev - 1)) + ' on the same months last year' : '' },
    ].concat(split ? [{ label: 'Billed, ' + year + ' so far', value: ytd.billed, fmt: 'usd2', hint: 'WIP adjustments ' + signed(ytd.wip) + ' bring it to the revenue' }] : []).concat([
      { label: 'Gross profit, ' + year + ' so far', value: ytd.gp, fmt: 'usd2', hint: pct(ytd.gm) + ' of revenue' },
    ]).concat(overhead).concat([
      { label: 'Other income', value: -ytd.oth || 0, fmt: 'usd', hint: 'interest, asset sales and the like, less state taxes' },
      { label: 'Net income, ' + year + ' so far', value: ytd.net, fmt: 'usd2', hint: pct(ytd.nm) + ' of revenue' },
      { label: 'Net income, ' + monthName(L), value: last.any ? last.net : null, fmt: 'usd', status: monthStatus, hint: split && last.any && Math.abs(last.wip) >= 1000 ? 'after a WIP adjustment of ' + signed(last.wip) : '' },
      { label: 'Net income, last 12 months', value: roll(L), fmt: 'usd2', hint: 'the 12 months through ' + monthName(L) },
    ]),
    chart: { title: 'Revenue and net income by month, with the rolling 12-month net income', fmt: 'usd',
      series: [{ name: 'Revenue', points: months.map((m) => ({ m, v: of([m]).rev })) }, { name: 'Net income', points: months.map((m) => ({ m, v: of([m]).net })) }],
      line: { name: 'Net income, rolling 12 months', points: months.map((m) => ({ m, v: m === cur ? null : roll(m) })) } },
    table: { title: 'By month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }].concat(split ? [{ k: 'billed', label: 'Billed', fmt: 'usd' }, { k: 'wip', label: 'WIP adj.', fmt: 'usd' }] : [])
      .concat([{ k: 'rev', label: 'Revenue', fmt: 'usd' }, { k: 'net', label: 'Net', fmt: 'usd' }, { k: 'nm', label: 'Margin', fmt: 'pct' }, { k: 'cost', label: 'Job cost', fmt: 'usd' }, { k: 'ovh', label: 'Overhead not covered', fmt: 'usd' }, { k: 'other', label: 'Other income', fmt: 'usd' }, { k: 'flag', label: '' }]),
      rows: months.slice().reverse().map((m) => { const o = of([m]); return { m, billed: o.billed, wip: o.wip, rev: o.rev, cost: o.cost, ovh: o.ovh, other: -o.oth, net: o.net, nm: o.nm, flag: m === cur ? 'month in progress' : open.includes(m) ? 'not closed yet' : '', status: m !== cur && o.any && o.net < 0 ? 'red' : undefined }; }) },
    tables: areas.length ? [{ title: 'Overhead by area, ' + year + ' so far', cols: [{ k: 'name', label: 'Area' }, { k: 'spent', label: 'Spent', fmt: 'usd' }, { k: 'charged', label: 'Charged to jobs', fmt: 'usd' }, { k: 'gap', label: 'Not covered', fmt: 'usd' }],
      rows: areas, foot: [{ name: 'Total', spent: sum(areas, (a) => a.spent), charged: sum(areas, (a) => a.charged), gap: sum(areas, (a) => a.gap) }],
      note: 'Each area is a group of accounts in the books, with the one account that charges it to jobs: Equip Charge to Jobs, Indirect Job Cost Allocations, Over-head Allocated to Jobs and HH Charge to Jobs. A negative figure under Not covered means jobs were charged more than that area spent.' + corp }] : [],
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
  return { job: j.job, name: j.name, s: j.s, pm: j.pm || '', contract, cost, est, margin, orig, billedPct, costPct, retain: num(j.retain), start: j.start || '', left: Math.max(0, contract - num(j.billed)), status, why: why.join('; ') };
}
// Active = still being billed, or still costing real money (a few dollars of late cost on a finished job does not count).
const activeJob = (j) => num(j.contract) > 0 && (num(j.billed) < num(j.contract) * 0.98 || num(j.cost90) > 25000);
const rank = { red: 0, yellow: 1, green: 2 };

// links = where a job's name leads in Clue: one address for every job (the project budgets and job cost page,
// which is what /api/dashboard passes), or { job number: that job's own address }, or nothing.
function projects(f, scope, links) {
  const linkOf = (j) => (typeof links === 'string' ? links : links && links[j.job]) || '';
  const R = RULES.job, jobs = (f.jobs || []).filter(inScope(scope)).filter(activeJob).map(judgeJob);
  // Travis, 2026-12-22: red and yellow first (worst, then largest), then the rest with the newest start at the top
  jobs.sort((a, b) => rank[a.status] - rank[b.status] || (a.status === 'green' ? String(b.start).localeCompare(String(a.start)) : 0) || b.contract - a.contract);
  const total = sum(jobs, (j) => j.contract), red = jobs.filter((j) => j.status === 'red'), yellow = jobs.filter((j) => j.status === 'yellow');
  const margin = div(sum(jobs, (j) => j.contract - Math.max(j.cost, j.est)), total);
  const status = !jobs.length ? 'none' : red.length ? 'red' : sum(yellow, (j) => j.contract) >= total * R.share ? 'yellow' : 'green';
  return {
    key: 'projects', title: 'Project profitability', status, value: margin, fmt: 'pct', sub: 'Expected margin on ' + many(jobs.length, 'active job', 'active jobs'),
    why: red.length ? [red.length + ' job' + (red.length === 1 ? ' is' : 's are') + ' red.'] : yellow.length ? [yellow.length + ' job' + (yellow.length === 1 ? ' needs' : 's need') + ' a look.'] : [], quiet: true,
    how: 'Each job\'s margin is its contract less the larger of cost so far and the current estimate (just its cost, once it is billed out). Red: under ' + pct(R.red) + ', or cost past the contract. Yellow: under ' + pct(R.yellow) + ', cost over the estimate, margin ' + pct(R.fade) + ' points below the bid, or cost running ' + pct(R.under) + ' points ahead of billing. Contracts under ' + usd(R.small) + ' only ever show red. The area is red with any red job, yellow when yellow jobs are ' + pct(R.share) + ' of the work.',
    note: 'No cost projections are kept for these jobs, so the current estimate stands in for the cost at completion. Billed is everything invoiced as a share of the contract; retention the customer is still holding is inside it and shown beside it.',
    metrics: [
      { label: 'Active contracts', value: total, fmt: 'usd', hint: jobs.length + ' jobs' },
      { label: 'Expected margin', value: margin, fmt: 'pct' },
      { label: 'Red jobs', value: red.length, fmt: 'num', status: red.length ? 'red' : undefined },
      { label: 'Yellow jobs', value: yellow.length, fmt: 'num', status: yellow.length ? 'yellow' : undefined },
    ],
    table: Object.assign({ title: 'Active jobs: red and yellow first, then the newest', limit: R.show, all: 'Show all ' + jobs.length + ' jobs' },
      jobs.some(linkOf) ? { lead: typeof links === 'string' ? 'Tap a job\'s name to open the project budgets and job cost page in Clue.' : 'Tap a job\'s name to open it in Clue.' } : {}, {
      cols: [{ k: 'name', label: 'Job' }, { k: 'why', label: 'Why' }, { k: 'margin', label: 'Margin', fmt: 'pct' }, { k: 'orig', label: 'At bid', fmt: 'pct' }, { k: 'contract', label: 'Contract', fmt: 'usd' }, { k: 'cost', label: 'Cost to date', fmt: 'usd' }, { k: 'est', label: 'Estimate', fmt: 'usd' }, { k: 'billedPct', label: 'Billed', fmt: 'pct' }, { k: 'retain', label: 'Retention held', fmt: 'usd' }, { k: 'start', label: 'Started', fmt: 'month' }, { k: 'pm', label: 'PM' }],
      rows: jobs.map((j) => Object.assign({}, j, { name: j.job + ' ' + j.name }, linkOf(j) ? { link: linkOf(j) } : {})) }),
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

// Jobs that are nearly billed out with no retention on record (the CEO's question about a job "95% billed",
// 2026-12-22). What is left may be retention not invoiced yet, or work not billed yet: the books cannot say which.
function nearlyBilled(f, scope) {
  const R = RULES.cash, rows = (f.jobs || []).filter(inScope(scope)).filter((j) => num(j.contract) > 0 && !(num(j.retain) > 0) && num(j.billed) >= num(j.contract) * R.nearly && num(j.contract) - num(j.billed) >= 1000)
    .map((j) => ({ name: j.job + ' ' + j.name, pm: j.pm || '', contract: num(j.contract), billed: num(j.billed), billedPct: div(num(j.billed), num(j.contract)), left: num(j.contract) - num(j.billed) })).sort((a, b) => b.left - a.left);
  if (!rows.length) return null;
  return {
    title: 'Nearly billed out, with no retention on record',
    lead: many(rows.length, 'job is', 'jobs are') + ' ' + pct(R.nearly) + ' or more billed with no retention recorded in the books, and ' + usd(sum(rows, (r) => r.left)) + ' left to bill between them. That may be retention not invoiced yet or work not billed yet: the books cannot say which.',
    cols: [{ k: 'name', label: 'Job' }, { k: 'left', label: 'Left to bill', fmt: 'usd' }, { k: 'billedPct', label: 'Billed', fmt: 'pct' }, { k: 'billed', label: 'Billed to date', fmt: 'usd' }, { k: 'contract', label: 'Contract', fmt: 'usd' }, { k: 'pm', label: 'PM' }],
    rows, foot: [{ name: 'Total, ' + many(rows.length, 'job', 'jobs'), left: sum(rows, (r) => r.left) }],
  };
}

function cash(f, scope, cur) {
  const c = f.cash || {}, R = RULES.cash, bank = sum(c.bank || [], (b) => b.bal);
  const spendRows = (f.pl || []).filter((x) => lastMonths(cur, 3).includes(x.m)), spend = sum(spendRows, (x) => x.cost + x.ovh) / 3;
  const months = div(bank, spend);
  const ar = (f.ar || []).filter(inScope(scope)), billed = sum(ar, (a) => a.cur + a.d30 + a.d60 + a.d90 + a.old), late = sum(ar, (a) => a.d90 + a.old), lateShare = div(late, billed) || 0;
  const credits = scope === 'ALL' ? sum(f.ar || [], (a) => a.credits) : sum(ar, (a) => a.credits);
  const ret = scope === 'ALL' ? num(c.ret) : sum(ar, (a) => a.ret), ap = f.ap || {}, apAll = num(ap.cur) + num(ap.d30) + num(ap.d60) + num(ap.old);
  // Retention on jobs still being billed is what the listed jobs under 98% billed hold; the rest of the total is on
  // jobs that are billed out (some of them no longer on the list), so it should be collectable.
  const running = Math.min(ret, sum((f.jobs || []).filter(inScope(scope)).filter((j) => num(j.billed) < num(j.contract) * R.done), (j) => j.retain)), finished = Math.max(0, ret - running);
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
  const lateRows = (f.arLate || []).filter(inScope(scope)), ahead = billedAhead(f, scope), nearly = nearlyBilled(f, scope);
  return {
    key: 'cash', title: 'Cash flow', status, value: bank, fmt: 'usd', sub: 'Cash in the bank' + (scope === 'ALL' ? '' : ' (one account for the whole company)'), why,
    goalLine: f.cash ? { text: 'Retention owed to us ' + usd2(ret) } : undefined,
    how: 'Red: cash covers less than ' + R.monthsRed + ' month of spending, or over ' + pct(R.lateRed) + ' of receivables is 60+ days past due. Yellow: under ' + R.monthsYellow + ' months, or over ' + pct(R.lateYellow) + ' past due. Retention and billings in excess of costs are shown for information and do not change the colour.',
    note: 'Retention is money already billed that the customer holds back until the job is accepted. It is not in the receivables figure above. ' +
      'Billings in excess of costs and costs in excess of billings are balances in the books, set by accounting\'s month-end WIP adjustment. Revenue on a job is counted as its cost is spent against its estimate; what has been billed beyond that waits in billings in excess of costs until the cost catches up or the job is closed out. It grows when a job is billed ahead of its cost, when a job costs less than its estimate, or when cost reaches the books after the bill.' +
      (scope === 'ALL' ? '' : ' Cash, payables and those two balances are company figures. Receivables, retention and the lists of jobs are this state\'s.'),
    metrics: [
      { label: 'Cash in the bank', value: bank, fmt: 'usd' },
      { label: 'Months of spending covered', value: months, fmt: 'dec', status: months != null && months < R.monthsYellow ? (months < R.monthsRed ? 'red' : 'yellow') : undefined, hint: 'at ' + usd(spend) + ' a month' },
      { label: 'Receivables billed, not paid', value: billed, fmt: 'usd' },
      { label: 'More than 60 days past due', value: late, fmt: 'usd', status: lateShare > R.lateRed ? 'red' : lateShare > R.lateYellow ? 'yellow' : undefined, hint: pct(lateShare) + ' of receivables' },
      { label: 'Retention owed to us', value: ret, fmt: 'usd2', hint: 'billed, and held by customers until the job is accepted' },
      { label: 'Retention on finished jobs', value: finished, fmt: 'usd2', hint: pct(R.done) + ' or more billed: should be collectable' },
      { label: 'Retention on jobs still being billed', value: running, fmt: 'usd2', hint: 'comes due as those jobs finish' },
      { label: 'Payables', value: apAll, fmt: 'usd', hint: usd(num(ap.d60) + num(ap.old)) + ' over 30 days past due' },
      { label: 'Billings in excess of costs', value: num(c.over), fmt: 'usd', hint: 'billed, not yet counted as revenue' },
      { label: 'Costs in excess of billings', value: num(c.under), fmt: 'usd', hint: 'counted as revenue, not yet billed' },
    ].concat(credits ? [{ label: 'Credits not applied to an invoice', value: -credits, fmt: 'usd', hint: 'payments and credits sitting in receivables' }] : []),
    chart: (c.trend || []).length ? { title: 'Cash at month end', fmt: 'usd', series: [{ name: 'Cash', points: c.trend.map((t) => ({ m: t.m, v: num(t.bal) })) }] } : null,
    table: { title: 'Largest past-due invoices', cols: [{ k: 'cust', label: 'Customer' }, { k: 'job', label: 'Job' }, { k: 'amt', label: 'Amount', fmt: 'usd' }, { k: 'days', label: 'Days past due', fmt: 'num' }],
      rows: lateRows.map((r) => Object.assign({}, r, { status: r.days > 60 ? 'red' : r.days > 30 ? 'yellow' : undefined })) },
    tables: [nearly, ahead].filter(Boolean),
    alerts: lateRows.filter((r) => r.days > 60 && r.amt >= 25000).slice(0, 5).map((r) => ({ sev: r.days > 90 ? 'red' : 'yellow', text: r.cust + ' owes ' + usd(r.amt), detail: r.days + ' days past due' + (r.job ? ' on ' + r.job : '') + '.' })),
  };
}

// Every owned heavy machine as the dashboard counts it (Travis, 2026-12-22): its state is its division in Clue, its
// hours are Clue's operating hours day by day, and a machine Clue has no hours for uses the hours charged to jobs in
// the accounting system. [] when the figures are from before machines came one by one.
//   { unit, name, cat, s:'CA'|'TX'|'', found, src:'db'|'acct', op(month), idle(month), maint(month), h90, last, labor, parts, outside, h365 }
function fleetOf(f, hours, cur) {
  const m13 = lastMonths(cur, 12).concat([cur]);
  const db = new Map(((hours && hours.units) || []).map((u) => [u.unit, u]));
  // Clue's hours are used once they reach back the whole year the dashboard compares with
  const ready = !!(hours && hours.hist && hours.hist <= m13[0]);
  return (f.eqU || []).map((u) => {
    const h = db.get(u.unit), acct = {}; (u.m || []).forEach((x) => { acct[x.m] = x; });
    const got = (m, i) => num(h && h.m && h.m[m] && h.m[m][i]), sends = ready && !!h && m13.some((m) => got(m, 0) > 0);
    return { unit: u.unit, name: u.name, cat: u.cat, s: h ? h.s || '' : '', found: !!h, src: sends ? 'db' : 'acct',
      op: (m) => (sends ? got(m, 0) : num(acct[m] && acct[m].hrs)), idle: (m) => (sends ? got(m, 1) : 0), maint: (m) => num(acct[m] && acct[m].maint),
      h90: sends ? num(h.h90 && h.h90[0]) : num(u.h90), last: sends ? String(h.last || '') : '', labor: num(u.labor), parts: num(u.parts), outside: num(u.outside), h365: num(u.h365) };
  });
}
// The machines a scope counts, or null when it has to fall back on the totals the figures carried before:
// no machines one by one, or (for a state) no division known for any of them yet.
function fleetIn(f, hours, cur, scope) {
  const all = fleetOf(f, hours, cur);
  if (!all.length || (scope !== 'ALL' && !all.some((u) => u.s))) return null;
  return all.filter((u) => scope === 'ALL' || u.s === scope);
}

function equipment(f, scope, cur, hours) {
  const R = RULES.equip, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12), mine = fleetIn(f, hours, cur, scope);
  if (!mine) return equipmentTotals(f, scope, cur);
  const hrs = (ms, list) => sum(list || mine, (u) => sum(ms, (m) => u.op(m))), days = sum(m3, workdays);
  const h3 = hrs(m3), h12 = hrs(m12), units = mine.length, util = div(h3, units * days * R.day), drop = h12 ? 1 - (h3 / 3) / (h12 / 12) : 0;
  const still = mine.filter((u) => !(u.h90 > 0)), sends = mine.filter((u) => u.src === 'db'), quiet = mine.filter((u) => u.src !== 'db');
  const idling = div(sum(sends, (u) => sum(m3, (m) => u.idle(m))), hrs(m3, sends));
  const loose = scope === 'ALL' ? fleetOf(f, hours, cur).filter((u) => !u.s).length : 0, anyState = fleetOf(f, hours, cur).some((u) => u.s);
  const why = [], who = scope === 'ALL' ? 'The fleet' : SCOPE_NAME[scope] + '\'s machines';
  let status = 'green';
  if (util != null && util < R.utilRed) { status = 'red'; why.push(who + ' worked ' + pct(util) + ' of the hours they were available over the last 3 months.'); }
  else if (drop > R.dropRed) { status = 'red'; why.push('Machine hours are down ' + pct(drop) + ' on the 12-month average.'); }
  else {
    if (util != null && util < R.utilYellow) why.push(who + ' worked ' + pct(util) + ' of the hours they were available over the last 3 months.');
    if (drop > R.dropYellow) why.push('Machine hours are down ' + pct(drop) + ' on the 12-month average.');
    if (why.length) status = 'yellow';
  }
  if (!units) status = 'none';
  const names = {}; (f.eq || []).forEach((e) => { names[e.cat] = e.name; });
  const type = (u) => names[u.cat] || u.cat || 'Other', byCat = new Map();
  mine.forEach((u) => { const k = type(u); if (!byCat.has(k)) byCat.set(k, []); byCat.get(k).push(u); });
  const cats = [...byCat].map(([name, list]) => { const h = hrs(m3, list), idle = list.filter((u) => !(u.h90 > 0)).length; return { name, units: list.length, idle, hrs90: h, per: div(h, list.length * 3), util: div(h, list.length * days * R.day), status: idle >= Math.max(2, list.length / 2) ? 'yellow' : undefined }; }).sort((a, b) => b.units - a.units || a.name.localeCompare(b.name));
  const line = (u) => ({ name: u.unit + ' ' + u.name, type: type(u), last: u.last || '', from: u.src === 'db' ? 'Clue' : 'Vista' });
  const tables = [];
  if (still.length) tables.push({ title: 'No hours in 90 days', cols: [{ k: 'name', label: 'Machine' }, { k: 'type', label: 'Type' }, { k: 'last', label: 'Last day with hours', fmt: 'date' }, { k: 'from', label: 'Hours from' }], rows: still.map(line),
    note: 'A dash under Last day with hours means none on record in the last 13 months.' });
  if (quiet.length) tables.push({ title: 'Machines on Vista hours', lead: many(quiet.length, 'machine sends', 'machines send') + ' no hours to Clue, so the hours charged to jobs in Vista are used for ' + (quiet.length === 1 ? 'it' : 'them') + '. Those are posted once a month.',
    cols: [{ k: 'name', label: 'Machine' }, { k: 'type', label: 'Type' }, { k: 'why', label: 'Why' }], rows: quiet.map((u) => Object.assign(line(u), { why: u.found ? 'In Clue, but no hours from it in 13 months' : 'Not found in Clue by unit number or serial number' })) });
  return {
    key: 'equipment', title: 'Equipment utilization', status, value: util, fmt: 'pct', sub: 'Of available hours worked, last 3 months', why,
    how: 'Hours each owned heavy machine ran, against ' + R.day + ' hours a working day for every machine. Red: under ' + pct(R.utilRed) + ', or hours ' + pct(R.dropRed) + ' below the 12-month average. Yellow: under ' + pct(R.utilYellow) + ', or ' + pct(R.dropYellow) + ' below.',
    note: 'Hours are the engine-running hours Clue records for each machine every day' + (hours && hours.day ? ', through ' + dayName(hours.day) : '') + '. A machine is counted in the state of its division in Clue.' +
      (anyState ? '' : ' No machine has a division yet, so only the company view counts machines.') + (loose ? ' ' + many(loose, 'machine has', 'machines have') + ' no division there and ' + (loose === 1 ? 'is' : 'are') + ' counted for the company only.' : ''),
    metrics: [
      { label: 'Machine hours, last 3 months', value: h3, fmt: 'num', hint: 'monthly average over 12 months ' + count(h12 / 12) },
      { label: 'Owned heavy machines', value: units, fmt: 'num', hint: loose ? loose + ' with no division in Clue' : '' },
      { label: 'No hours in 90 days', value: still.length, fmt: 'num', status: units && still.length / units > 0.25 ? 'yellow' : undefined },
      { label: 'Hours per machine per month', value: div(h3, units * 3), fmt: 'num' },
      { label: 'Idling, share of running hours', value: idling, fmt: 'pct', hint: 'engine running, machine not working; last 3 months' },
      { label: 'Machines sending hours', value: sends.length + ' of ' + units, fmt: 'text', hint: quiet.length ? 'the other ' + quiet.length + ' use Vista\'s monthly hours' : 'every machine reports to Clue' },
    ],
    chart: { title: 'Machine hours by month', fmt: 'num', series: [{ name: 'Hours', points: m12.concat([cur]).map((m) => ({ m, v: hrs([m]) })) }] },
    table: { title: 'By type of machine, last 3 months', cols: [{ k: 'name', label: 'Type' }, { k: 'units', label: 'Machines', fmt: 'num' }, { k: 'idle', label: 'Idle 90 days', fmt: 'num' }, { k: 'hrs90', label: 'Hours', fmt: 'num' }, { k: 'per', label: 'Per machine / month', fmt: 'num' }, { k: 'util', label: 'Utilization', fmt: 'pct' }], rows: cats },
    tables,
    alerts: still.length >= 3 ? [{ sev: 'yellow', text: still.length + ' owned machines have no hours in 90 days', detail: cats.filter((c) => c.idle).map((c) => c.idle + ' ' + c.name).join(', ') + '.' }] : [],
  };
}
// Equipment from the totals the figures carried before machines came one by one: hours charged to jobs in the
// accounting system. A state's view has that state's hours and nothing per machine.
function equipmentTotals(f, scope, cur) {
  const R = RULES.equip, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12);
  const rows = (f.eqM || []).filter(inScope(scope)), hrs = (ms) => sum(rows.filter((x) => ms.includes(x.m)), (x) => x.hrs);
  const h3 = hrs(m3), h12 = hrs(m12), units = sum(f.eq || [], (e) => e.units), idle = sum(f.eq || [], (e) => e.idle);
  const avail = units * sum(m3, workdays) * R.day, util = scope === 'ALL' ? div(h3, avail) : null, drop = h12 ? 1 - (h3 / 3) / (h12 / 12) : 0;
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
  const cats = (f.eq || []).map((e) => ({ name: e.name, units: e.units, idle: e.idle, hrs90: e.hrs90, per: div(e.hrs90, e.units * 3), util: div(e.hrs90, e.units * sum(m3, workdays) * R.day), status: e.units && e.idle >= Math.max(2, e.units / 2) ? 'yellow' : undefined })).sort((a, b) => b.units - a.units);
  const all = scope === 'ALL';
  return {
    key: 'equipment', title: 'Equipment utilization', status, value: all ? util : h3, fmt: all ? 'pct' : 'num', sub: all ? 'Of available hours worked, last 3 months' : 'Machine hours on this state\'s jobs, last 3 months', why,
    how: 'Hours charged to jobs by owned heavy equipment, against ' + R.day + ' hours a working day for every machine. Red: under ' + pct(R.utilRed) + ', or hours ' + pct(R.dropRed) + ' below the 12-month average. Yellow: under ' + pct(R.utilYellow) + ', or ' + pct(R.dropYellow) + ' below.',
    note: 'These are the hours charged to jobs in Vista, posted once a month. The machines\' own daily hours and each machine\'s state come from Clue and have not been read yet: tap Update now.' + (all ? '' : ' Until then a state shows the hours on its jobs and nothing per machine.'),
    metrics: [{ label: 'Machine hours, last 3 months', value: h3, fmt: 'num', hint: 'monthly average over 12 months ' + count(h12 / 12) }].concat(all ? [
      { label: 'Owned heavy machines', value: units, fmt: 'num' },
      { label: 'No hours in 90 days', value: idle, fmt: 'num', status: units && idle / units > 0.25 ? 'yellow' : undefined },
      { label: 'Hours per machine per month', value: div(h3, units * 3), fmt: 'num' },
    ] : []),
    chart: { title: 'Machine hours charged to jobs', fmt: 'num', series: [{ name: 'Hours', points: m12.concat([cur]).map((m) => ({ m, v: hrs([m]) })) }] },
    table: all ? { title: 'By type of machine, last 3 months', cols: [{ k: 'name', label: 'Type' }, { k: 'units', label: 'Machines', fmt: 'num' }, { k: 'idle', label: 'Idle 90 days', fmt: 'num' }, { k: 'hrs90', label: 'Hours', fmt: 'num' }, { k: 'per', label: 'Per machine / month', fmt: 'num' }, { k: 'util', label: 'Utilization', fmt: 'pct' }], rows: cats } : null,
    alerts: all && idle >= 3 ? [{ sev: 'yellow', text: idle + ' owned machines have no hours in 90 days', detail: cats.filter((c) => c.idle).map((c) => c.idle + ' ' + c.name).join(', ') + '.' }] : [],
  };
}

// Repairs (shop labor, parts, outside work) for each hour machines ran: the same machines and the same hours as
// Equipment utilization. No machine is raised in Needs attention for its repairs (Travis, 2026-12-22: a rebuild
// cannot be told from repairs in the books, so a machine's cost per hour is shown, never flagged).
function maintenance(f, scope, cur, hours) {
  const R = RULES.maint, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12), mine = fleetIn(f, hours, cur, scope);
  const old = (f.eqM || []).filter(inScope(scope)), ofOld = (ms, k) => sum(old.filter((x) => ms.includes(x.m)), (x) => x[k]);
  const cost = (ms) => (mine ? sum(mine, (u) => sum(ms, (m) => u.maint(m))) : ofOld(ms, 'maint')), hrs = (ms) => (mine ? sum(mine, (u) => sum(ms, (m) => u.op(m))) : ofOld(ms, 'hrs'));
  const c3 = cost(m3), c12 = cost(m12), r3 = div(c3, hrs(m3)), r12 = div(c12, hrs(m12)), up = r3 != null && r12 ? r3 / r12 - 1 : 0;
  const why = [];
  let status = 'green';
  if (up > R.upRed) { status = 'red'; why.push('Repairs cost $' + Math.round(r3) + ' per machine hour over the last 3 months, up ' + pct(up) + ' on the last 12.'); }
  else if (up > R.upYellow) { status = 'yellow'; why.push('Repairs cost $' + Math.round(r3) + ' per machine hour over the last 3 months, up ' + pct(up) + ' on the last 12.'); }
  if (mine ? !mine.length : !old.length) status = 'none';
  const year = m12.concat([cur]);
  const top = mine ? mine.map((u) => { const h = u.src === 'db' ? sum(year, (m) => u.op(m)) : u.h365, all = u.labor + u.parts + u.outside; return { unit: u.unit + ' ' + (u.name || ''), maint365: all, labor: u.labor, parts: u.parts, outside: u.outside, hrs365: h, per: div(all, h) }; }).filter((u) => u.maint365 > 0).sort((a, b) => b.maint365 - a.maint365).slice(0, 12)
    : scope === 'ALL' ? (f.eqTop || []).map((u) => ({ unit: u.unit + ' ' + (u.name || ''), maint365: u.maint365, hrs365: u.hrs365, per: div(u.maint365, u.hrs365) })) : [];
  const cols = [{ k: 'unit', label: 'Machine' }, { k: 'maint365', label: 'Repairs', fmt: 'usd' }].concat(mine ? [{ k: 'labor', label: 'Shop labor', fmt: 'usd' }, { k: 'parts', label: 'Parts', fmt: 'usd' }, { k: 'outside', label: 'Outside repairs', fmt: 'usd' }] : [])
    .concat([{ k: 'hrs365', label: 'Hours', fmt: 'num' }, { k: 'per', label: 'Per hour', fmt: 'usd0' }]);
  return {
    key: 'maintenance', title: 'Maintenance costs', status, value: r3, fmt: 'usd0', sub: 'Repair cost per machine hour, last 3 months', why,
    how: 'Shop labor, parts and outside repairs on owned heavy equipment, for each hour the machines ran. Red: the last 3 months are ' + pct(R.upRed) + ' above the last 12. Yellow: ' + pct(R.upYellow) + ' above. No single machine changes the colour: a rebuild and ordinary repairs look the same in the books.',
    note: 'Fuel, depreciation, insurance and the rent paid to All American Equipment are not in these figures.' + (mine ? ' The hours are the same ones Equipment utilization uses.' + (scope === 'ALL' ? '' : ' A state has the repairs on the machines in its division.') : ''),
    metrics: [
      { label: 'Repairs, last 3 months', value: c3, fmt: 'usd' },
      { label: 'Repairs, last 12 months', value: c12, fmt: 'usd' },
      { label: 'Per machine hour, last 3 months', value: r3, fmt: 'usd0', status: status === 'none' ? undefined : status === 'green' ? undefined : status },
      { label: 'Per machine hour, last 12 months', value: r12, fmt: 'usd0' },
    ],
    chart: { title: 'Repair cost by month', fmt: 'usd', series: [{ name: 'Repairs', points: year.map((m) => ({ m, v: cost([m]) })) }] },
    table: top.length ? { title: 'Machines with the most repairs, last 12 months', cols, rows: top } : null,
  };
}

function labor(f, scope, cur) {
  const R = RULES.labor, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12), rows = (f.labor || []).filter(inScope(scope)), split = rows.some((x) => x.sreg !== undefined);
  const of = (ms, k) => sum(rows.filter((x) => ms.includes(x.m)), (x) => x[k]);
  const ot = (ms) => div(of(ms, 'ot'), of(ms, 'ot') + of(ms, 'reg')), o3 = ot(m3), o12 = ot(m12), last = m3[2];
  // field = on jobs; shop = on a machine or one of the shop's own jobs; other = on no job and no machine
  const part = (ms) => { const reg = of(ms, 'reg'), o = of(ms, 'ot'), sreg = of(ms, 'sreg'), sot = of(ms, 'sot'), xreg = of(ms, 'xreg'), xot = of(ms, 'xot');
    return { field: reg + o - sreg - sot - xreg - xot, fieldOt: div(o - sot - xot, reg + o - sreg - sot - xreg - xot), shop: sreg + sot, shopOt: div(sot, sreg + sot), other: xreg + xot, otherOt: div(xot, xreg + xot), fot: o - sot - xot, sot }; };
  const p3 = part(m3), why = [];
  let status = 'green';
  const say = 'Overtime is ' + pct(o3) + ' of hourly hours over the last 3 months.' + (split && p3.shop && p3.field ? ' Shop time is at ' + pct(p3.shopOt) + ' and field time at ' + pct(p3.fieldOt) + '.' : '');
  if (o3 != null && o3 >= R.otRed) { status = 'red'; why.push(say); }
  else if (o3 != null && o3 >= R.otYellow) { status = 'yellow'; why.push(say); }
  if (!rows.length) status = 'none';
  const jobs = (f.otJobs || []).filter(inScope(scope)).slice().sort((a, b) => b.ot - a.ot).slice(0, R.jobs).map((j) => ({ name: j.job + ' ' + j.name, ot: j.ot, reg: j.reg, share: div(j.ot, j.ot + j.reg) }));
  const tables = [];
  if (split) tables.push({ title: 'Field and shop, by month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }, { k: 'field', label: 'Field hours', fmt: 'num' }, { k: 'fieldOt', label: 'Field overtime', fmt: 'pct' }, { k: 'shop', label: 'Shop hours', fmt: 'num' }, { k: 'shopOt', label: 'Shop overtime', fmt: 'pct' }, { k: 'other', label: 'Other hours', fmt: 'num' }],
    rows: m12.concat([cur]).reverse().map((m) => Object.assign({ m }, part([m]))),
    note: 'Field is time charged to jobs. Shop is time charged to a machine or to one of the shop\'s own jobs. Other is hourly time charged to no job and no machine.' });
  if (jobs.length) tables.push({ title: 'Jobs with the most overtime, ' + span(m3), cols: [{ k: 'name', label: 'Job' }, { k: 'ot', label: 'Overtime hours', fmt: 'num' }, { k: 'reg', label: 'Regular hours', fmt: 'num' }, { k: 'share', label: 'Overtime share', fmt: 'pct' }], rows: jobs,
    note: 'Hours by job only. Nobody is named and no pay is shown.' });
  return {
    key: 'labor', title: 'Labor', status, value: o3, fmt: 'pct', sub: 'Overtime share of hourly hours, last 3 months', why,
    how: 'Hourly payroll hours, field and shop together. Red: overtime is ' + pct(R.otRed) + ' of hours or more. Yellow: ' + pct(R.otYellow) + ' or more.' + (split ? ' The field and shop split is shown for information and does not change the colour.' : ''),
    note: 'Salaried hours are left out. Nobody is named: these are totals.',
    metrics: [
      { label: 'Hourly hours, last 3 months', value: of(m3, 'reg') + of(m3, 'ot'), fmt: 'num' },
      { label: 'Overtime hours, last 3 months', value: of(m3, 'ot'), fmt: 'num', hint: pct(o3) + ' of hours; last 12 months ' + pct(o12) },
    ].concat(split ? [
      { label: 'Field overtime, last 3 months', value: p3.fieldOt, fmt: 'pct', hint: count(p3.fot) + ' of ' + count(p3.field) + ' hours on jobs' },
      { label: 'Shop overtime, last 3 months', value: p3.shopOt, fmt: 'pct', hint: count(p3.sot) + ' of ' + count(p3.shop) + ' hours on machines and shop jobs' },
    ] : []).concat([
      { label: 'Hourly pay, last 3 months', value: of(m3, 'amt'), fmt: 'usd' },
      { label: 'People paid in ' + monthName(last), value: of([last], 'people'), fmt: 'num' },
    ]),
    chart: { title: 'Hourly hours by month', fmt: 'num', series: [{ name: 'Regular', points: m12.concat([cur]).map((m) => ({ m, v: of([m], 'reg') })) }, { name: 'Overtime', points: m12.concat([cur]).map((m) => ({ m, v: of([m], 'ot') })) }] },
    table: { title: 'By month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }, { k: 'reg', label: 'Regular', fmt: 'num' }, { k: 'ot', label: 'Overtime', fmt: 'num' }, { k: 'share', label: 'Overtime share', fmt: 'pct' }, { k: 'people', label: 'People', fmt: 'num' }, { k: 'amt', label: 'Pay', fmt: 'usd' }],
      rows: m12.concat([cur]).reverse().map((m) => ({ m, reg: of([m], 'reg'), ot: of([m], 'ot'), share: ot([m]), people: of([m], 'people'), amt: of([m], 'amt'), status: ot([m]) >= R.otRed ? 'red' : ot([m]) >= R.otYellow ? 'yellow' : undefined })) },
    tables,
  };
}

// Travis, 2026-12-22: judged on what was BILLED for each hourly hour, not on revenue. The month-end WIP adjustment moves
// revenue between months and says nothing about what a crew produced. Jobs past a planned finish are no longer raised:
// the planned finish in the accounting system is not kept up.
function production(f, scope, cur) {
  const R = RULES.prod, m3 = lastMonths(cur, 3), m12 = lastMonths(cur, 12);
  const pl = (f.pl || []).filter(inScope(scope)).filter((x) => x.s !== 'CO'), lab = (f.labor || []).filter(inScope(scope)), split = pl.some((x) => x.wip !== undefined);
  const rev = (ms) => sum(pl.filter((x) => ms.includes(x.m)), (x) => x.rev), billed = (ms) => sum(pl.filter((x) => ms.includes(x.m)), (x) => x.rev - num(x.wip));
  const hrs = (ms) => sum(lab.filter((x) => ms.includes(x.m)), (x) => x.reg + x.ot), per = (ms) => div(billed(ms), hrs(ms));
  const p3 = per(m3), p12 = per(m12), down = p3 != null && p12 ? 1 - p3 / p12 : 0, what = split ? 'Billed' : 'Revenue';
  const why = [];
  let status = 'green';
  if (down > R.downRed) { status = 'red'; why.push(what + ' per labor hour is down ' + pct(down) + ' on the last 12 months.'); }
  else if (down > R.downYellow) { status = 'yellow'; why.push(what + ' per labor hour is down ' + pct(down) + ' on the last 12 months.'); }
  if (p3 == null) status = 'none';
  return {
    key: 'production', title: 'Production', status, value: p3, fmt: 'usd0', sub: what + ' per hourly labor hour, last 3 months', why,
    how: what + ' for each hourly hour worked. Red: the last 3 months are ' + pct(R.downRed) + ' below the last 12. Yellow: ' + pct(R.downYellow) + ' below.',
    note: (split ? 'Billed is used, not revenue: the month-end WIP adjustment moves revenue between months and says nothing about what crews produced. ' : '') +
      'Yards moved per day are not kept anywhere yet: the daily production reports save a picture, not the numbers. Until they do, this is the closest measure.',
    metrics: [
      { label: what + ' per labor hour, last 3 months', value: p3, fmt: 'usd0', status: status === 'none' || status === 'green' ? undefined : status },
      { label: what + ' per labor hour, last 12 months', value: p12, fmt: 'usd0' },
      { label: what + ' per full-time employee, last 12 months', value: div(billed(m12), hrs(m12) / R.fte), fmt: 'usd', hint: 'hourly hours divided by ' + count(R.fte) + ' a year; salaried staff are not counted' },
    ].concat(split ? [{ label: 'Revenue per labor hour, last 3 months', value: div(rev(m3), hrs(m3)), fmt: 'usd0', hint: 'after the WIP adjustment; last 12 months $' + count(div(rev(m12), hrs(m12)) || 0) }] : []),
    chart: { title: what + ' per labor hour by month', fmt: 'usd0', series: [{ name: 'Per hour', points: m12.map((m) => ({ m, v: per([m]) || 0 })) }] },
    table: { title: 'By month', cols: [{ k: 'm', label: 'Month', fmt: 'month' }, { k: 'billed', label: what, fmt: 'usd' }, { k: 'hrs', label: 'Labor hours', fmt: 'num' }, { k: 'per', label: 'Per hour', fmt: 'usd0' }].concat(split ? [{ k: 'revPer', label: 'Revenue per hour', fmt: 'usd0' }] : []),
      rows: m12.slice().reverse().map((m) => ({ m, billed: billed([m]), hrs: hrs([m]), per: per([m]), revPer: div(rev([m]), hrs([m])) })) },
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
// Travis, 2026-12-22: reports are counted by type, and a near miss by itself does not turn the area yellow
// (reporting one is what crews should do). A report with any other type on it still counts.
const nearMiss = (t) => /near\s*-?\s*miss/i.test(String(t || ''));
const onlyNearMiss = (r) => (r.types || []).length > 0 && (r.types || []).every(nearMiss);
function safety(records, scope, today) {
  const R = RULES.safety, rows = (records || []).filter(inScope(scope)), ago = (d) => Math.round((Date.parse(today) - Date.parse(d)) / 86400000);
  const inc = rows.filter((r) => r.kind === 'incident' && r.date && ago(r.date) >= 0).sort((a, b) => b.date.localeCompare(a.date));
  const hurt = inc.filter((r) => (r.types || []).includes('Injury')), within = (list, n) => list.filter((r) => ago(r.date) <= n);
  const jha = rows.filter((r) => r.kind === 'jha' && r.date && ago(r.date) >= 0), talks = rows.filter((r) => r.kind === 'toolbox' && r.date && ago(r.date) >= 0);
  const counted = within(inc, R.anyDays).filter((r) => !onlyNearMiss(r)), near = within(inc, R.anyDays).length - counted.length;
  const why = [];
  let status = 'green';
  if (within(hurt, R.injuryDays).length) { status = 'red'; why.push('An injury was reported in the last ' + R.injuryDays + ' days.'); }
  else {
    if (counted.length) why.push(many(counted.length, 'incident report', 'incident reports') + ' in the last ' + R.anyDays + ' days' + (near ? ', not counting ' + many(near, 'near miss', 'near misses') : '') + '.');
    if (!within(jha, R.jhaDays).length) why.push('No JHA has been filed in the last ' + R.jhaDays + ' days.');
    if (why.length) status = 'yellow';
  }
  const since = hurt.length ? ago(hurt[0].date) : null;
  // by type: a report with two types counts under each; one with none is "No type given"
  const kinds = new Map();
  within(inc, 365).forEach((r) => ((r.types || []).length ? r.types : ['No type given']).forEach((t) => { if (!kinds.has(t)) kinds.set(t, []); kinds.get(t).push(r); }));
  const byType = [...kinds].map(([type, list]) => ({ type, d30: within(list, 30).length, d90: within(list, 90).length, d365: list.length, status: type === 'Injury' && within(list, R.injuryDays).length ? 'red' : undefined })).sort((a, b) => b.d365 - a.d365 || a.type.localeCompare(b.type));
  const said = (list) => { const n = {}; list.forEach((r) => ((r.types || []).length ? r.types : ['no type']).forEach((t) => { n[t] = (n[t] || 0) + 1; })); return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b)).map((t) => n[t] + ' ' + t.toLowerCase()).join(', '); };
  return {
    key: 'safety', title: 'Safety', status, value: since, fmt: since == null ? 'text' : 'days', sub: since == null ? 'No injury on record in the app' : 'Since the last reported injury', why,
    how: 'From the incident reports, JHAs and toolbox talks filed in this app. Red: an injury reported in the last ' + R.injuryDays + ' days. Yellow: an incident report in the last ' + R.anyDays + ' days that is more than a near miss, or no JHA filed in ' + R.jhaDays + ' days. A near miss by itself does not change the colour.',
    note: 'Only what crews have filed in the Field Assistant is counted. A report marked with more than one type is counted under each of them.',
    metrics: [
      { label: 'Incident reports, last 30 days', value: within(inc, 30).length, fmt: 'num', status: counted.length ? 'yellow' : undefined, hint: said(within(inc, 30)) },
      { label: 'Incident reports, last 90 days', value: within(inc, 90).length, fmt: 'num', hint: said(within(inc, 90)) },
      { label: 'Injuries, last 12 months', value: within(hurt, 365).length, fmt: 'num' },
      { label: 'JHAs filed, last 7 days', value: within(jha, 7).length, fmt: 'num', status: within(jha, R.jhaDays).length ? undefined : 'yellow' },
      { label: 'Toolbox talks, last 30 days', value: within(talks, 30).length, fmt: 'num' },
    ],
    table: { title: 'Incident reports, newest first', cols: [{ k: 'date', label: 'Date', fmt: 'date' }, { k: 'name', label: 'Job' }, { k: 'what', label: 'Type' }],
      rows: within(inc, 365).slice(0, 25).map((r) => ({ date: r.date, name: [r.job, r.name].filter(Boolean).join(' '), what: (r.types || []).join(', '), status: (r.types || []).includes('Injury') ? 'red' : undefined })) },
    tables: byType.length ? [{ title: 'Incident reports by type', cols: [{ k: 'type', label: 'Type' }, { k: 'd30', label: 'Last 30 days', fmt: 'num' }, { k: 'd90', label: 'Last 90 days', fmt: 'num' }, { k: 'd365', label: 'Last 12 months', fmt: 'num' }], rows: byType }] : [],
    alerts: counted.slice(0, 4).map((r) => ({ sev: (r.types || []).includes('Injury') && ago(r.date) <= R.injuryDays ? 'red' : 'yellow', text: ((r.types || []).join(', ') || 'Incident') + ' reported' + (r.name ? ' at ' + r.name : ''), detail: 'On ' + dayName(r.date) + '.' })),
  };
}

// Everything one scope shows. today = 'YYYY-MM-DD' (defaults to the day the facts are from).
// goals = the revenue goals ({ years, growth, at, by }) or nothing. hours = Clue's machine hours (the
// 'dashboard-hours' document) or nothing. links = where job names lead in Clue (see projects) or nothing.
function buildView(facts, scope, safetyRecords, today, goals, hours, links) {
  const f = facts || {}, day = today || f.asOf || new Date().toISOString().slice(0, 10), cur = (f.asOf || day).slice(0, 7);
  const areas = [financial(f, scope, cur, goals), projects(f, scope, links), cash(f, scope, cur), backlog(f, scope, cur), production(f, scope, cur), labor(f, scope, cur), equipment(f, scope, cur, hours), maintenance(f, scope, cur, hours), safety(safetyRecords, scope, day)];
  const alerts = [];
  areas.forEach((a) => {
    // an area that is red or yellow speaks first, then the particular jobs, invoices and machines behind it
    if (a.status === 'red' || a.status === 'yellow') (a.quiet ? [] : a.said || a.why || []).forEach((t) => alerts.push({ sev: a.status, area: a.key, title: a.title, text: t, detail: '' }));
    (a.alerts || []).forEach((x) => alerts.push({ sev: x.sev, area: a.key, title: a.title, text: x.text, detail: x.detail || '' }));
    delete a.alerts; delete a.quiet; delete a.said;
  });
  alerts.sort((a, b) => rank[a.sev] - rank[b.sev]);
  const tally = (s) => areas.filter((a) => a.status === s).length;
  return { scope, scopeName: SCOPE_NAME[scope], asOf: f.asOf || '', books: f.books || {}, hasFacts: !!f.asOf, v: f.v || (f.asOf ? 1 : 0), overall: { status: worst(areas.map((a) => a.status)), red: tally('red'), yellow: tally('yellow'), green: tally('green') }, alerts, areas };
}

// ---------- taking the facts in ----------
const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const int = (v) => Math.round(num(v));
const month = (v) => (/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(String(v || '')) ? String(v) : '');
const date = (v) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(v || '')) ? String(v) : '');
const st = (v) => (v === 'CA' || v === 'TX' ? v : 'CO');
const list = (v, cap, f) => (Array.isArray(v) ? v.slice(0, cap).map((x) => f(x && typeof x === 'object' ? x : {})).filter(Boolean) : []);
// the fields a v 2 row carries on top of a v 1 row: kept only when the row has them
const more = (x, keys) => { const o = {}; if (x[keys[0]] !== undefined) keys.forEach((k) => { o[k] = int(x[k]); }); return o; };
const PL2 = ['wip', 'sEq', 'cEq', 'sInd', 'cInd', 'sOvh', 'cOvh', 'sHH', 'cHH'], LABOR2 = ['sreg', 'sot', 'xreg', 'xot'];

// What was sent -> clean facts, or { error }. Nothing but these fields is kept.
function cleanFacts(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (!date(r.asOf)) return { error: 'The figures need the date they are from (asOf).' };
  const b = r.books || {}, c = r.cash || {}, ap = r.ap || {};
  const eqU = list(r.eqU, 400, (x) => (text(x.unit, 20) ? { unit: text(x.unit, 20), name: text(x.name, 60), cat: text(x.cat, 10), serial: text(x.serial, 40), labor: int(x.labor), parts: int(x.parts), outside: int(x.outside), h90: int(x.h90), h365: int(x.h365),
    m: list(x.m, 30, (y) => (month(y.m) ? { m: month(y.m), hrs: int(y.hrs), maint: int(y.maint) } : null)) } : null));
  const facts = {
    v: r.v === 2 && eqU.length ? 2 : 1, asOf: date(r.asOf), books: { glClosed: month(b.glClosed), subClosed: month(b.subClosed), payroll: date(b.payroll) },
    pl: list(r.pl, 400, (x) => (month(x.m) ? Object.assign({ m: month(x.m), s: st(x.s), rev: int(x.rev), cost: int(x.cost), ovh: int(x.ovh), oth: int(x.oth) }, more(x, PL2)) : null)),
    cash: { bank: list(c.bank, 20, (x) => ({ name: text(x.name, 60), bal: int(x.bal) })), ar: int(c.ar), ret: int(c.ret), ap: int(c.ap), under: int(c.under), over: int(c.over), trend: list(c.trend, 40, (x) => (month(x.m) ? { m: month(x.m), bal: int(x.bal) } : null)) },
    ar: list(r.ar, 6, (x) => ({ s: st(x.s), cur: int(x.cur), d30: int(x.d30), d60: int(x.d60), d90: int(x.d90), old: int(x.old), ret: int(x.ret), credits: int(x.credits) })),
    arLate: list(r.arLate, 40, (x) => ({ s: st(x.s), cust: text(x.cust, 80), job: text(x.job, 20), amt: int(x.amt), days: int(x.days) })),
    ap: { cur: int(ap.cur), d30: int(ap.d30), d60: int(ap.d60), old: int(ap.old) },
    jobs: list(r.jobs, 400, (x) => (text(x.job, 20) ? { job: text(x.job, 20), name: text(x.name, 80), s: st(x.s), pm: text(x.pm, 60), contract: int(x.contract), orig: int(x.orig), billed: int(x.billed), recd: int(x.recd), retain: int(x.retain), cost: int(x.cost), est: int(x.est), origEst: int(x.origEst), cost90: int(x.cost90), start: month(x.start), close: date(x.close) } : null)),
    eq: list(r.eq, 80, (x) => ({ cat: text(x.cat, 10), name: text(x.name, 60), units: int(x.units), idle: int(x.idle), hrs90: int(x.hrs90), hrs365: int(x.hrs365), maint365: int(x.maint365) })),
    eqM: list(r.eqM, 200, (x) => (month(x.m) ? { m: month(x.m), s: st(x.s), hrs: int(x.hrs), maint: int(x.maint) } : null)),
    eqTop: list(r.eqTop, 30, (x) => ({ unit: text(x.unit, 20), name: text(x.name, 60), maint365: int(x.maint365), hrs365: int(x.hrs365) })),
    eqU,
    labor: list(r.labor, 200, (x) => (month(x.m) ? Object.assign({ m: month(x.m), s: st(x.s), reg: int(x.reg), ot: int(x.ot), amt: int(x.amt), people: int(x.people) }, more(x, LABOR2)) : null)),
    otJobs: list(r.otJobs, 60, (x) => (text(x.job, 20) ? { job: text(x.job, 20), name: text(x.name, 80), s: st(x.s), reg: int(x.reg), ot: int(x.ot) } : null)),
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
const NOTE_ID = 'dashboard-refresh';   // what the last update did, the nightly one or one asked for: { at, ok, error, asOf }
// "Update now": an executive asks for fresh figures by leaving this document ({ at, by }); the nightly function app
// looks for it every couple of minutes and runs when the ask is newer than the last update (nightly/).
const ASK_ID = 'dashboard-refresh-ask';
const askDoc = (by, now) => ({ id: ASK_ID, ownerId: DOC_PK, type: 'dashboard_refresh_ask', at: now, by });
// An ask still waiting: newer than the last update, and not so old that the update must have been lost.
const ASK_MINUTES = 20;
const asking = (ask, note, now) => !!(ask && ask.at && (!note || !note.at || String(ask.at) > String(note.at)) && Date.parse(now) - Date.parse(ask.at) < ASK_MINUTES * 60000);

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

module.exports = { DOC_ID, DOC_PK, NOTE_ID, GOALS_ID, HOURS_ID, ASK_ID, SCOPES, RULES, canSee, buildView, cleanFacts, factsDoc, cleanGoals, goalsDoc, askDoc, asking, goalFor, judgeJob, jobState, workdays, lastMonths, addMonths, fleetOf };
