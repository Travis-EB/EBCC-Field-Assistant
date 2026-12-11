// /api/users — ADMIN ONLY, except GET ?scope=directory (any signed-in user):
// a names-and-emails list of active accounts, used to pick a job's foreman.
// GET   -> list all users (id, email, name, role, lastActiveAt, counts).
// PATCH -> { userId, role } where role in { admin, user, disabled }, and / or
//          { userId, sched: ['TX','CA'] } — the states whose schedules the user may
//          change ([] = view only). Schedule editing is its own permission, not part
//          of admin; an account nobody has set uses the default list in shared/schedule.js.
const { getContainers, getPrincipal, ensureUser, isAdmin, json, realName, contactName } = require('../shared/auth');
const { schedStates, cleanStates } = require('../shared/schedule');

const VALID_ROLES = new Set(['admin', 'user', 'disabled']);

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });

  let me;
  try {
    me = await ensureUser(principal, principal.email);
  } catch (e) {
    context.log.error('users ensureUser', e);
    return json(context, 500, { error: 'Server error.' });
  }
  const { users } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'GET' && req.query && req.query.scope === 'directory') {
    if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });
    const { resources } = await users.items.query("SELECT c.id, c.email, c.name, c.role FROM c WHERE c.role != 'disabled'").fetchAll();
    const out = resources.map((u) => ({ id: u.id, email: u.email, name: u.name || u.email }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return json(context, 200, { users: out });
  }

  if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });

  try {
    if (method === 'GET') {
      const { resources } = await users.items.query('SELECT * FROM c').fetchAll();
      // Heal names in one pass: any account still showing its email as the
      // name gets the contact-list name NOW, instead of waiting for that
      // user's next visit (ensureUser only fixes whoever is making a request).
      for (const u of resources) {
        if (u.nameSource === 'user') continue;
        if (realName(u.name, u.email)) continue;
        const listName = contactName(u.email);
        if (!listName) continue;
        u.name = listName;
        u.nameSource = 'contacts';
        try { await users.items.upsert(u); } catch (e) { context.log.warn('name heal failed for ' + u.email, e); }
      }
      const out = resources.map((u) => ({
        id: u.id, email: u.email, name: u.name, role: u.role, sched: schedStates(u),
        createdAt: u.createdAt, lastActiveAt: u.lastActiveAt, counts: u.counts,
      }));
      out.sort((a, b) => (b.lastActiveAt || '').localeCompare(a.lastActiveAt || ''));
      return json(context, 200, { users: out });
    }

    if (method === 'PATCH') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
      const hasRole = !!body && VALID_ROLES.has(body.role);
      const hasSched = !!body && Array.isArray(body.sched);
      if (!body || !body.userId || (!hasRole && !hasSched) || (body.role != null && !hasRole)) {
        return json(context, 400, { error: 'Body must be { userId, role } with a valid role, or { userId, sched }.' });
      }
      if (hasRole && body.userId === me.id && body.role !== 'admin') {
        return json(context, 400, { error: 'You cannot remove your own admin access.' });
      }
      let target;
      try {
        const { resource } = await users.item(body.userId, body.userId).read();
        target = resource;
      } catch (e) { if (e.code === 404) return json(context, 404, { error: 'User not found.' }); throw e; }
      if (hasRole) target.role = body.role;
      if (hasSched) target.sched = cleanStates(body.sched);
      const { resource } = await users.items.upsert(target);
      return json(context, 200, { ok: true, user: { id: resource.id, role: resource.role, sched: schedStates(resource) } });
    }

    return json(context, 405, { error: 'Method not allowed.' });
  } catch (e) {
    context.log.error('users error', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
