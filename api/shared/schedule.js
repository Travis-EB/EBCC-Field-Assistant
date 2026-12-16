// The schedule's rules that the server has to know: who may change a job's
// schedule, what a job's move dates look like, and which move a job is in by date.
//
// WHO MAY EDIT
// ------------
// Changing a schedule (move dates, machines, people, materials) is its own
// permission, separate from admin: a short list of people per state. A user's
// states live on their account (`sched: ['TX','CA']`, set from Manage Users). An
// account nobody has set yet falls back to the list below. A job with no state
// can be edited by any schedule editor.
const STATES = ['TX', 'CA'];
const DEFAULT_EDITORS = {
  'jasonb@earthbasics.net': ['TX'],
  'brian@earthbasics.net': ['TX'],
  'ncowles@earthbasics.net': ['TX'],
  'gpecoy@earthbasics.net': ['CA'],
  'daveb@earthbasics.net': ['CA'],
  'travis@earthbasics.net': ['TX', 'CA'],
  'amber@earthbasics.net': ['TX', 'CA'],
};

const cleanStates = (list) => STATES.filter((s) => Array.isArray(list) && list.includes(s));
// The states whose schedules this account may change ([] = view only).
function schedStates(user) {
  if (!user || user.role === 'disabled') return [];
  if (Array.isArray(user.sched)) return cleanStates(user.sched);
  return (DEFAULT_EDITORS[String(user.email || '').toLowerCase()] || []).slice();
}
const jobState = (p) => (p && (p.state === 'TX' || p.state === 'CA') ? p.state : '');
function canSchedule(user, project) {
  const mine = schedStates(user);
  if (!mine.length) return false;
  const st = jobState(project);
  return !st || mine.includes(st);
}
const NOT_EDITOR = 'Only the schedule editors for this job\'s state can change its schedule.';

// MOVE DATES
// ----------
// A job has up to three moves (mobilizations), each with a start and a finish:
// project.moves = [{ start, finish }, { start, finish }, { start, finish }]
// ('' = not set), saved with movesSetAt. Jobs from before moves had dates carry one
// start / finish for the whole job; until somebody saves move dates that reads as
// the dates of the move the job was put in by hand (the first when none was).
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MOVE_NAMES = ['1st move', '2nd move', '3rd move'];
const blankMoves = () => [{ start: '', finish: '' }, { start: '', finish: '' }, { start: '', finish: '' }];
const day = (v) => (DATE_RE.test(String(v || '')) ? String(v) : '');

const movesSaved = (p) => !!(p && Array.isArray(p.moves));
function movesOf(p, manualMove) {
  const out = blankMoves();
  if (movesSaved(p)) {
    p.moves.slice(0, 3).forEach((m, i) => { if (m && typeof m === 'object') out[i] = { start: day(m.start), finish: day(m.finish) }; });
    return out;
  }
  const slot = manualMove === 2 || manualMove === 3 ? manualMove - 1 : 0;
  if (p && (day(p.start) || day(p.finish))) out[slot] = { start: day(p.start), finish: day(p.finish) };
  return out;
}

// What the app sent -> { moves } or { error }.
function cleanMoves(raw) {
  if (!Array.isArray(raw)) return { error: 'moves required.' };
  const moves = blankMoves();
  for (let i = 0; i < 3; i++) {
    const m = raw[i] && typeof raw[i] === 'object' ? raw[i] : {};
    const start = String(m.start || ''), finish = String(m.finish || '');
    if (start && !DATE_RE.test(start)) return { error: 'Bad start date on the ' + MOVE_NAMES[i] + '.' };
    if (finish && !DATE_RE.test(finish)) return { error: 'Bad finish date on the ' + MOVE_NAMES[i] + '.' };
    if (start && finish && finish < start) return { error: 'The ' + MOVE_NAMES[i] + ' finishes before it starts.' };
    moves[i] = { start, finish };
  }
  return { moves };
}

// One start / finish for the whole job, kept on the project for copies of the app
// from before move dates: first start to last finish ('' while a move is open-ended).
function spanOf(moves) {
  const dated = moves.filter((m) => m.start || m.finish);
  const starts = dated.map((m) => m.start).filter(Boolean).sort();
  const open = dated.some((m) => m.start && !m.finish);
  const finishes = dated.map((m) => m.finish).filter(Boolean).sort();
  return { start: starts[0] || '', finish: open ? '' : (finishes[finishes.length - 1] || '') };
}

// Today's date where the job is (the server runs on UTC).
function todayFor(p, now) {
  const tz = jobState(p) === 'CA' ? 'America/Los_Angeles' : 'America/Chicago';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
  } catch (e) { return (now || new Date()).toISOString().slice(0, 10); }
}

// The move a job is in, from its saved move dates: 0 when it has none (the manual
// switch decides; one start / finish from before move dates never moves a job). Otherwise the job rolls forward the day after a move's finish — it is in
// the move after the last one that has finished; before any has finished, in the
// first move that has a date. Never past the third.
// Must match ajMoveByDates in public/index.html.
function moveByDates(p, today) {
  if (!movesSaved(p)) return 0;
  const moves = movesOf(p);
  if (!moves.some((m) => m.start || m.finish)) return 0;
  const t = today || todayFor(p);
  let lastDone = -1;
  moves.forEach((m, i) => { if (m.finish && m.finish < t) lastDone = i; });
  if (lastDone >= 0) return Math.min(3, lastDone + 2);
  return moves.findIndex((m) => m.start || m.finish) + 1;
}

// The move a job starts out in when nobody has picked one and it has no saved move
// dates: the one its older start / finish shows under on the schedule (the first). 0 =
// it has no dates at all. Must match ajMove in public/index.html.
function moveByOldDates(p) {
  return movesSaved(p) ? 0 : movesOf(p).findIndex((m) => m.start || m.finish) + 1;
}

module.exports = { moveByOldDates, STATES, DEFAULT_EDITORS, cleanStates, schedStates, canSchedule, jobState, NOT_EDITOR, DATE_RE, MOVE_NAMES, movesOf, movesSaved, cleanMoves, spanOf, todayFor, moveByDates };
