// Checklists for the per-job action-item board. Kept identical to
// BOARD_TEMPLATES / BOARD_START in public/index.html — the client shows them,
// the server inserts them (mode:'addTemplate', and on its own when a job is
// made active), so both must agree on the text.
const BOARD_TEMPLATES = {
  '1st move': [
    'Plans sent to the model guys',
    'Job book created',
    'Walk the site with the superintendent',
    'Bench the building',
    'Finished floor on the pad confirmed with the PM',
    'Lime scheduled (note the date)',
    'Erosion control in place',
  ],
  '2nd move': [
    'Walk with the concrete guy before demob',
    'Landscape plans received',
    'Walk with the landscaper before mobilizing',
    'Plan changes checked',
    'Rock / base scheduled',
  ],
  '3rd move': [
    'Backfill curbs',
    'Grade sidewalks',
    'Free-spread topsoil',
    'Final walk with the superintendent',
    'Machines called off / equipment released',
  ],
};

// Job start-up checklist — goes onto a job's action items by itself the first
// time the job is made active. One template, three sections (each section is a
// phase on the board). The habits and rules that go with it are not check-off
// items; the app shows those as Reminders above the list.
const START_KEY = 'Job start-up';
const START_CHECKLIST = {
  'Set up the job': [
    'Proctors pulled once clear of Dig Alert (results take 5–7 days)',
    'Site calibrated — surveyors gave at least 4 elevated corners covering the perimeter of the work area',
    'Calibration results shared with the super / foreman',
    'Topo method decided — fly the drone (site clear of vegetation), walk it or drive it',
    'Engineer’s topo checked — yards in the contract at bid compared to existing conditions',
    'Topo uploaded to Works Manager and the PM team alerted',
    'Water decided — hard line, booster pump or long haul (closest to the hydrant and fill area is best)',
    'Site studied and perimeter walked — every existing utility we work near or over identified and addressed',
    'Power poles checked for power drops — where is the electricity going?',
    'Gas lines — crossing instructions from the gas company in hand before any tractor crosses (or no gas lines on site)',
    'Starting point staked and fill prepared',
  ],
  'Study the details': [
    'Job book / proposal studied — the budget and scope',
    'Soils report studied — the rules of the dirt',
    'Job strategy developed and shared with the super — starting point all the way to finish',
    'Takeoff and cut / fill reviewed — quantity windows asked for if not already in the takeoff',
    'Scope lines in the contract read — understand why we are on site',
    'Most challenging area of the job identified and sequenced into the overall strategy',
    'Model checked against the plans',
  ],
  'Stay on schedule': [
    'Finish machines sequenced — the finish comes with you as the O/X moves across the site',
    'Lime ordered ahead of time',
    'Survey scheduled to set the FF pin on the finish pad — BEFORE we lime',
  ],
};
const START_PHASES = Object.keys(START_CHECKLIST);

const BOARD_PHASES = START_PHASES.concat(['1st move', '2nd move', '3rd move', 'General']);

// A job is in one move at a time (1, 2 or 3). Each checklist section belongs to a
// move: the job start-up sections and '1st move' to the first, '2nd move' and
// '3rd move' to their own. 'General' and anything else belong to no move and
// always show. 0 = no move.
const MOVE_KEYS = ['1st move', '2nd move', '3rd move'];
function moveOfPhase(phase) {
  if (START_PHASES.includes(phase)) return 1;
  return MOVE_KEYS.indexOf(phase) + 1;
}

// The items a template adds, each with the phase it lands in. null = no such template.
function templateItems(key) {
  if (key === START_KEY) {
    return START_PHASES.reduce((all, ph) => all.concat(START_CHECKLIST[ph].map((text) => ({ phase: ph, text }))), []);
  }
  const items = Object.prototype.hasOwnProperty.call(BOARD_TEMPLATES, key) ? BOARD_TEMPLATES[key] : null;
  return items ? items.map((text) => ({ phase: key, text })) : null;
}

module.exports = { BOARD_TEMPLATES, BOARD_PHASES, START_KEY, START_CHECKLIST, START_PHASES, MOVE_KEYS, moveOfPhase, templateItems };
