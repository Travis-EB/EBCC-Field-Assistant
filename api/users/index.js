// /api/users — ADMIN ONLY, except GET ?scope=directory (any signed-in user):
// a names-and-emails list of active accounts, used to pick a job's foreman.
// GET   -> list all users (id, email, name, role, lastActiveAt, counts).
//          Each with phone + phoneSrc (cell number: 'clue' or 'manual'), title, pm and
//          push (on how many devices they have phone notifications turned on).
// PATCH -> { userId, role } where role in { admin, user, disabled }, and / or
//          { userId, pm: ['TX','CA'] } — the states this person is a project manager for, and / or
//          { userId, phone } — their cell ('' clears it), and / or
//          { userId, title } — their job title ('' clears it), and / or
//          { userId, sched: ['TX','CA'] } — the states whose schedules the user may
//          change ([] = view only). Schedule editing is its own permission, not part
//          of admin; an account nobody has set uses the default list in shared/schedule.js.
const { getContainers, getPrincipal, ensureUser, isAdmin, isExecutive, json, realName, contactName } = require('../shared/auth');
const { schedStates, cleanStates } = require('../shared/schedule');
const { cleanCell, TITLE_LEN } = require('../shared/accountCells');
const { allSubs } = require('../shared/push');

const VALID_ROLES = new Set(['executive', 'admin', 'user', 'disabled']);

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
  const { users, records } = await getContainers();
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
      const push = {};
      try { (await allSubs(records)).forEach((d) => { push[d.userId] = (d.subs || []).length; }); } catch (e) { context.log.warn('users push: ' + (e.message || e)); }
      const out = resources.map((u) => ({
        id: u.id, email: u.email, name: u.name, role: u.role, push: push[u.id] || 0, sched: schedStates(u), pm: cleanStates(u.pm), phone: u.phone || '', phoneSrc: u.phoneSrc || '', title: u.title || '',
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
      const hasPm = !!body && Array.isArray(body.pm);
      const hasPhone = !!body && typeof body.phone === 'string';
      const hasTitle = !!body && typeof body.title === 'string';
      if (!body || !body.userId || (!hasRole && !hasSched && !hasPm && !hasPhone && !hasTitle) || (body.role != null && !hasRole)) {
        return json(context, 400, { error: 'Body must be { userId, role } with a valid role, or { userId, sched }, { userId, pm }, { userId, phone } or { userId, title }.' });
      }
      const cell = hasPhone ? cleanCell(body.phone) : '';
      if (hasPhone && body.phone.trim() && !cell) return json(context, 400, { error: 'Enter a ten-digit cell number, like (214) 555-0100.' });
      if (hasRole && body.userId === me.id && body.role !== me.role) {
        if (isExecutive(me)) return json(context, 400, { error: 'You cannot remove your own executive access.' });
        if (body.role !== 'executive') return json(context, 400, { error: 'You cannot remove your own admin access.' });
      }
      // The executive role opens the company's books: only an executive gives it or takes it away.
      if (hasRole && body.role === 'executive' && !isExecutive(me)) return json(context, 403, { error: 'Only an executive can make somebody an executive.' });
      let target;
      try {
        const { resource } = await users.item(body.userId, body.userId).read();
        target = resource;
      } catch (e) { if (e.code === 404) return json(context, 404, { error: 'User not found.' }); throw e; }
      if (hasRole && target.role === 'executive' && body.role !== 'executive' && !isExecutive(me)) return json(context, 403, { error: 'Only an executive can change an executive\'s role.' });
      if (hasRole) target.role = body.role;
      if (hasSched) target.sched = cleanStates(body.sched);
      if (hasPm) target.pm = cleanStates(body.pm);
      if (hasPhone) { target.phone = cell; target.phoneSrc = cell ? 'manual' : ''; target.phoneAt = new Date().toISOString(); }
      if (hasTitle) { target.title = body.title.replace(/\s+/g, ' ').trim().slice(0, TITLE_LEN); target.titleSrc = target.title ? 'manual' : ''; }
      const { resource } = await users.items.upsert(target);
      return json(context, 200, { ok: true, user: { id: resource.id, role: resource.role, sched: schedStates(resource), pm: cleanStates(resource.pm), phone: resource.phone || '', phoneSrc: resource.phoneSrc || '', title: resource.title || '' } });
    }

    return json(context, 405, { error: 'Method not allowed.' });
  } catch (e) {
    context.log.error('users error', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
