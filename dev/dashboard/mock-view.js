// The local preview's stand-in for GET /api/dashboard: node dev/dashboard/mock-view.js <scope> [facts.json]
// Prints the view the real endpoint would send, from made-up figures unless a file is named.
// DASH_GOALS = the last { mode:'goals', goals } the preview posted (dev/static-server.ps1 keeps it).
const path = require('path'), fs = require('fs');
const D = require(path.join(__dirname, '..', '..', 'api', 'shared', 'dashboard'));
const scope = D.SCOPES.includes(String(process.argv[2] || '').toUpperCase()) ? process.argv[2].toUpperCase() : 'ALL';
const file = process.argv[3];
const raw = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : require('./sample-facts')();
const got = raw.none ? { facts: null } : D.cleanFacts(raw);
if (got.error) throw new Error(got.error);
const today = raw.asOf || new Date().toISOString().slice(0, 10), ago = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
const safety = [
  { kind: 'incident', date: ago(9), s: 'TX', job: '26-901-03', name: 'SAMPLE LOGISTICS PARK', types: ['Near Miss'] },
  { kind: 'incident', date: ago(70), s: 'CA', job: '25-902-02', name: 'MADE-UP INDUSTRIAL', types: ['Injury'] },
  { kind: 'jha', date: ago(1), s: 'TX', job: '26-901-03', name: '' }, { kind: 'jha', date: ago(2), s: 'CA', job: '25-902-02', name: '' }, { kind: 'toolbox', date: ago(4), s: 'TX', job: '', name: '' },
];
let goals = null;
try { const g = D.cleanGoals(JSON.parse(process.env.DASH_GOALS || '{}').goals); if (g.goals && Object.keys(g.goals.years).length) goals = Object.assign(g.goals, { at: today + 'T16:00:00Z', by: 'Travis Pecoy' }); } catch (e) { /* nothing posted */ }
process.stdout.write(JSON.stringify(Object.assign(D.buildView(got.facts, scope, safety, today, goals), { loadedAt: today + 'T15:00:00Z', loadedBy: process.env.DASH_FAILED ? 'the nightly update' : 'Travis Pecoy', auto: !!process.env.DASH_FAILED, canLoad: true,
  refresh: process.env.DASH_FAILED ? { at: today + 'T09:00:00Z', ok: false, error: 'The accounting system could not be reached. Check that its address is allowed and the settings are right.' } : null })));
