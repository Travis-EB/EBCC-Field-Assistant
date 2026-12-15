// /api/clue-status — the "Test Clue connection" button in Manage Users.
//
// GET -> admin only. Asks Clue for one record from each list the app may read and
//        answers with how many there are. Nothing is saved, nothing in Clue changes,
//        and none of the records are sent to the browser.
//   { ok, missing: [setting names], checks: [{ key, label, ok, count, why?, status? }] }
// What Clue said is reported in the body, never as this call's own status: the platform
// turns a 401 or 403 from the API into a trip to the sign-in page.
const { getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { missingSettings, clueGet } = require('../shared/clueApi');

const isoDay = (d) => d.toISOString().slice(0, 10);

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('clue-status ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });

  const missing = missingSettings();
  if (missing.length) return json(context, 200, { ok: false, missing, checks: [] });

  const now = new Date();
  const one = { page_number: 1, page_size: 1 };
  const asks = [
    { key: 'people', label: 'People', query: one },
    { key: 'projects', label: 'Projects', query: one },
    { key: 'equipment', label: 'Equipment', query: one },
    { key: 'planner', label: 'Planner requests, next 30 days', query: Object.assign({ start_date: isoDay(now), end_date: isoDay(new Date(now.getTime() + 30 * 86400000)) }, one) },
  ];
  const checks = await Promise.all(asks.map(async (a) => {
    const r = await clueGet(a.key, a.query);
    if (!r.ok) {
      context.log.warn('clue-status ' + a.key + ': ' + r.why + (r.status ? ' ' + r.status : ''));
      return { key: a.key, label: a.label, ok: false, why: r.why, status: r.status || 0 };
    }
    return { key: a.key, label: a.label, ok: true, count: r.total };
  }));
  return json(context, 200, { ok: checks.every((c) => c.ok), missing: [], checks });
};
