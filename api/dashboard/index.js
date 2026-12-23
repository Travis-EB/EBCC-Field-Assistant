// /api/dashboard — the CEO Dashboard (see shared/dashboard.js). Every call is refused
// unless the account is an executive; being an admin is not enough.
//
// GET  ?scope=ALL|CA|TX -> the view for that scope: { scope, asOf, loadedAt, loadedBy, auto, refresh, asked, hours, overall,
//         alerts: [{ sev, area, title, text, detail }], areas: [{ key, title, status, value, fmt, … }] }
//         asked = an "Update now" still waiting ({ at, by }) or null; hours = what is known of Clue's machine hours ({ at, day, stale, more, error })
// POST { mode:'refresh' } -> "Update now": ask the nightly function app for fresh accounting figures. It looks every couple of minutes.
// POST { mode:'hours' }   -> read the machine hours from Clue again (shared/dashboardHours.js). { ok, more }: more = call again, the year is read in pieces.
// POST { mode:'load', facts } -> replace the accounting figures from a file. The one before is kept (`prev`) so a bad load can be seen and undone.
//         No button does this any more (the nightly update and Update now took its place); it stays for the day those cannot run.
// POST { mode:'goals', goals:{ years:[{ y, goal }], growth } } -> set the company's revenue goals (growth is a fraction: 0.16).
const { getContainers, getPrincipal, ensureUser, json } = require('../shared/auth');
const { DOC_ID, DOC_PK, NOTE_ID, GOALS_ID, HOURS_ID, ASK_ID, SCOPES, canSee, buildView, cleanFacts, factsDoc, cleanGoals, goalsDoc, askDoc, asking, jobState } = require('../shared/dashboard');
const { refreshHours, hoursNote } = require('../shared/dashboardHours');

// Where a job's name in Project profitability leads: Clue's project budgets and job cost page (Travis, 2026-12-23).
// It is one page for every job, the list of projects, not a job's own page.
const JOB_PAGE = 'https://beta.getclue.com/projects-directory/budgets?view=wip';

// Today's date at the office (the server runs on UTC).
const officeDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

async function readDoc(records, id) {
  try { return (await records.item(id || DOC_ID, DOC_PK).read()).resource || null; }
  catch (e) { if (e.code !== 404) throw e; return null; }
}

// The app's own safety records, as the dashboard reads them. A broken record is skipped.
const KINDS = { incident_reports: 'incident', jha_records: 'jha', toolbox_records: 'toolbox' };
async function safetyRecords(records) {
  const { resources } = await records.items.query("SELECT c.type, c.data FROM c WHERE c.type IN ('incident_reports', 'jha_records', 'toolbox_records')").fetchAll();
  const out = [];
  (resources || []).forEach((d) => (Array.isArray(d.data) ? d.data : []).forEach((r) => {
    if (!r || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(String(r.date || ''))) return;
    const types = Array.isArray(r.types) ? r.types : String(r.type || '').split(/\s*,\s*/).filter(Boolean);
    out.push({ kind: KINDS[d.type], date: String(r.date).slice(0, 10), s: jobState(r.projectCode), job: String(r.projectCode || '').slice(0, 20), name: String(r.projectName || '').slice(0, 80), types: types.map((t) => String(t).slice(0, 40)).slice(0, 8) });
  }));
  return out;
}

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('dashboard ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });
  if (!canSee(me)) return json(context, 403, { error: 'The CEO Dashboard is for executives only.' });

  const { records } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();
  try {
    if (method === 'GET') {
      const scope = SCOPES.includes(String((req.query && req.query.scope) || '').toUpperCase()) ? String(req.query.scope).toUpperCase() : 'ALL';
      const [doc, note, safety, set, hours, ask] = await Promise.all([readDoc(records), readDoc(records, NOTE_ID), safetyRecords(records), readDoc(records, GOALS_ID), readDoc(records, HOURS_ID), readDoc(records, ASK_ID)]);
      const goals = set && set.goals ? Object.assign({}, set.goals, { at: set.setAt || '', by: set.setBy || '' }) : null;
      const today = officeDay(), now = new Date().toISOString();
      const view = buildView(doc && doc.facts, scope, safety, today, goals, hours, JOB_PAGE);
      // auto = the figures come from the nightly update; refresh = what it did last (null before its first night)
      return json(context, 200, Object.assign(view, { loadedAt: (doc && doc.loadedAt) || '', loadedBy: (doc && doc.loadedBy) || '', auto: !!(doc && doc.auto), canUpdate: true,
        refresh: note ? { at: String(note.at || ''), ok: note.ok === true, error: note.ok === true ? '' : String(note.error || '').slice(0, 300) } : null,
        asked: asking(ask, note, now) ? { at: String(ask.at), by: String(ask.by || '').slice(0, 80) } : null,
        hours: hoursNote(hours, today, Date.now()) }));
    }
    if (method !== 'POST') return json(context, 405, { error: 'Method not allowed.' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    const now = new Date().toISOString();
    if (body && body.mode === 'goals') {
      const g = cleanGoals(body.goals);
      if (g.error) return json(context, 400, { error: g.error });
      await records.items.upsert(goalsDoc(g.goals, me.name || me.email, now));
      return json(context, 200, { ok: true, years: Object.keys(g.goals.years).length });
    }
    if (body && body.mode === 'refresh') {
      // one ask at a time: a second tap while the first is still waiting changes nothing
      const [ask, note] = await Promise.all([readDoc(records, ASK_ID), readDoc(records, NOTE_ID)]);
      if (asking(ask, note, now)) return json(context, 200, { ok: true, at: String(ask.at), already: true });
      await records.items.upsert(askDoc(me.name || me.email, now));
      return json(context, 200, { ok: true, at: now });
    }
    if (body && body.mode === 'hours') {
      const out = await refreshHours(records, officeDay());
      if (!out.ok) context.log.warn('dashboard hours: ' + out.error);
      return json(context, 200, out);
    }
    if (!body || body.mode !== 'load') return json(context, 400, { error: 'Unknown mode.' });
    const got = cleanFacts(body.facts);
    if (got.error) return json(context, 400, { error: got.error });
    await records.items.upsert(factsDoc(await readDoc(records), got.facts, me.name || me.email, now, false));
    return json(context, 200, { ok: true, asOf: got.facts.asOf, loadedAt: now, jobs: got.facts.jobs.length, months: new Set(got.facts.pl.map((x) => x.m)).size });
  } catch (e) {
    context.log.error('dashboard', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
