// The local preview's stand-in for GET /api/dashboard: node dev/dashboard/mock-view.js <scope> [facts.json]
// Prints the view the real endpoint would send, from made-up figures unless a file is named.
// What dev/static-server.ps1 passes in:
//   DASH_GOALS   the last { mode:'goals', goals } the preview posted
//   DASH_HOURS   '0' = no machine hours have been read from the database yet
//   DASH_ASKED   when "Update now" was tapped and is still waiting (ISO), or ''
//   DASH_LOADED  when the figures were last updated (ISO)
//   DASH_FAILED  set = the last update failed
const path = require('path'), fs = require('fs');
const D = require(path.join(__dirname, '..', '..', 'api', 'shared', 'dashboard'));
const sample = require('./sample-facts');
const scope = D.SCOPES.includes(String(process.argv[2] || '').toUpperCase()) ? process.argv[2].toUpperCase() : 'ALL';
const file = process.argv[3];
const raw = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : sample();
const got = raw.none ? { facts: null } : D.cleanFacts(raw);
if (got.error) throw new Error(got.error);
const today = raw.asOf || new Date().toISOString().slice(0, 10), ago = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
const safety = [
  { kind: 'incident', date: ago(9), s: 'TX', job: '26-901-03', name: 'SAMPLE LOGISTICS PARK', types: ['Near Miss'] },
  { kind: 'incident', date: ago(20), s: 'TX', job: '26-903-03', name: 'EXAMPLE DATA CENTER PAD', types: ['Property Damage'] },
  { kind: 'incident', date: ago(70), s: 'CA', job: '25-902-02', name: 'MADE-UP INDUSTRIAL', types: ['Injury'] },
  { kind: 'jha', date: ago(1), s: 'TX', job: '26-901-03', name: '' }, { kind: 'jha', date: ago(2), s: 'CA', job: '25-902-02', name: '' }, { kind: 'toolbox', date: ago(4), s: 'TX', job: '', name: '' },
];
let goals = null;
try { const g = D.cleanGoals(JSON.parse(process.env.DASH_GOALS || '{}').goals); if (g.goals && Object.keys(g.goals.years).length) goals = Object.assign(g.goals, { at: today + 'T16:00:00Z', by: 'Travis Pecoy' }); } catch (e) { /* nothing posted */ }
const hours = process.env.DASH_HOURS === '0' ? null : sample.hours();
const asked = process.env.DASH_ASKED ? { at: process.env.DASH_ASKED, by: 'Travis Pecoy' } : null;
// a made-up address for each job, the way the server adds the database's (the preview has no database to link to)
const links = {}; ((got.facts && got.facts.jobs) || []).forEach((j) => { links[j.job] = 'https://example.com/projects/' + encodeURIComponent(j.job); });
process.stdout.write(JSON.stringify(Object.assign(D.buildView(got.facts, scope, safety, today, goals, hours, process.env.DASH_LINKS === '0' ? null : links), {
  loadedAt: process.env.DASH_LOADED || today + 'T09:02:00Z', loadedBy: 'the nightly update', auto: true, canUpdate: true, asked,
  hours: hours ? { at: hours.at, day: hours.day, stale: false, more: false, error: '' } : { at: '', day: '', stale: true, more: false, error: '' },
  refresh: process.env.DASH_FAILED ? { at: today + 'T09:00:00Z', ok: false, error: 'The accounting system could not be reached. Check that its address is allowed and the settings are right.' } : { at: process.env.DASH_LOADED || today + 'T09:02:00Z', ok: true, error: '' } })));
