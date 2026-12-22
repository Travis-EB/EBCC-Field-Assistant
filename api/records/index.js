// /api/records — per-user field records (Truck Tickets, Load Count, Extra Work Tickets).
// Also the person's saved contacts (type 'saved_contacts', shared/savedContacts.js): a push
// is merged with what is stored and the merged list comes back, so a push is also a pull.
// The first push fills the list with the addresses the person's past reports went to.
//
// Storage shape: one document per (user, type), holding that type's whole blob
// (mirrors the app's localStorage keys). id = `${ownerId}:${type}`.
//
// ISOLATION: a normal user can only read/write their OWN records. Only an admin
// may pass ?userId=<id> to read another user's records. Ownership is derived
// from the trusted client-principal, never from the request body.
//
// DELETING A SENT EXTRA WORK TICKET (Manage Users, admins only):
//   POST ?userId=<owner>  { action: 'ewt-remove' | 'ewt-restore', ticketNo, date }
// The one thing an admin may change on somebody else's records. Nothing is destroyed:
// the ticket is marked `removed: { at, by }` and left out of what people see, its PDF
// stays in storage, and 'ewt-restore' takes the mark off again.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { liveEwt, mergeEwtRecords, mergeEwtDrafts, mergeJhaRecords, mergeIncidentReports } = require('../shared/merge');
const { numberIncidents, stampAllIncidentNumbers, renameIncidentCopy, listUserArchive, userArchiveOrphans } = require('../shared/safety');
const { getEwtContainer } = require('../shared/blob');
const { readDoc } = require('../shared/projects');
const { mergeContacts, seedContacts, SENT_TYPES, SEED } = require('../shared/savedContacts');

const ALLOWED_TYPES = new Set([
  'trucking_tickets', 'load_count', 'load_count_sends', 'ewt_records', 'ewt_drafts',
  'jha_records', 'production_sends', 'incident_reports', 'trucking_sends', 'toolbox_records',
  // Posted spreads (explicit snapshots for admin review)
  'cpy_posts', 'flat_posts', 'lime_posts', 'flexbase_posts',
  // Calculator tabs — synced so admins can review what's being priced out
  'cpy_state', 'flat_state', 'lime_state', 'flexbase_state',
  // The addresses the Send boxes offer again
  'saved_contacts',
]);

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });

  let me;
  try {
    me = await ensureUser(principal, principal.email);
  } catch (e) {
    context.log.error('records ensureUser', e);
    return json(context, 500, { error: 'Server error.' });
  }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const { records, users } = await getContainers();
  const method = (req.method || 'GET').toUpperCase();

  // Resolve which owner's data we're acting on.
  const requestedUserId = req.query && req.query.userId;
  let ownerId = me.id;
  if (requestedUserId && requestedUserId !== me.id) {
    if (!isAdmin(me)) return json(context, 403, { error: 'Forbidden.' });
    ownerId = requestedUserId; // admin viewing another user
  }

  try {
    if (method === 'GET') {
      const { resources } = await records.items
        .query({
          query: 'SELECT c.type, c.data, c.updatedAt FROM c WHERE c.ownerId = @o',
          parameters: [{ name: '@o', value: ownerId }],
        }, { partitionKey: ownerId })
        .fetchAll();
      const out = {};
      resources.forEach((r) => { out[r.type] = { data: r.data, updatedAt: r.updatedAt }; });
      // Every incident report carries its company-wide number. Reports filed
      // before numbering get theirs here (the registry is the authority).
      const irs = out.incident_reports && Array.isArray(out.incident_reports.data) ? out.incident_reports.data : [];
      if (irs.some((r) => r && r.id && !r.number)) {
        const n = await numberIncidents(context.log, records, irs);
        if (n.created) await stampAllIncidentNumbers(context.log, records);
      }
      const reply = { ownerId, records: out };
      // ?archive=1 (Manage Users): safety PDFs in this person's archive that
      // have no record on the account — trimmed off after a long time, or never
      // synced from the phone that filed them. They stay findable here.
      if (req.query && req.query.archive === '1') {
        try {
          const arr = (k) => (out[k] && Array.isArray(out[k].data) ? out[k].data : []);
          const blobs = await listUserArchive(await getEwtContainer(), ownerId);
          const archive = userArchiveOrphans(blobs, { jha_records: arr('jha_records'), toolbox_records: arr('toolbox_records'), incident_reports: arr('incident_reports') });
          const names = {};
          try { (((await readDoc(records)) || {}).data || []).forEach((p) => { if (p && p.code) names[String(p.code).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 30)] = p.name || ''; }); } catch (e) { /* names are a nicety */ }
          ['jha', 'talks', 'incidents'].forEach((k) => archive[k].forEach((a) => { a.projectName = names[a.projectCode] || ''; }));
          reply.archive = archive;
        } catch (e) {
          context.log.warn('records archive listing: ' + (e.message || e));
          reply.archive = { jha: [], talks: [], incidents: [], error: true };
        }
      }
      return json(context, 200, reply);
    }

    if (method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
      // An admin deletes one sent extra work ticket, or restores it (see the top of this file).
      if (body && (body.action === 'ewt-remove' || body.action === 'ewt-restore')) {
        if (!isAdmin(me)) return json(context, 403, { error: 'Only an admin can delete a ticket.' });
        let doc = null;
        try { doc = (await records.item(ownerId + ':ewt_records', ownerId).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
        const list = doc && Array.isArray(doc.data) ? doc.data : [], same = (a, b) => String(a == null ? '' : a) === String(b == null ? '' : b);
        const hits = list.filter((r) => r && same(r.ticketNo, body.ticketNo) && same(r.date, body.date));
        if (!hits.length) return json(context, 404, { error: 'That ticket is not on this account any more. Go back and open the person again.' });
        const at = new Date().toISOString();
        hits.forEach((r) => { if (body.action === 'ewt-remove') r.removed = { at, by: String(me.name || me.email || '').slice(0, 80) }; else delete r.removed; });
        doc.updatedAt = at;
        await records.items.upsert(doc);
        try {   // the count on the person's card in Manage Users
          const owner = (await users.item(ownerId, ownerId).read()).resource;
          if (owner) { owner.counts = owner.counts || {}; owner.counts.ewt_records = liveEwt(list).length; await users.items.upsert(owner); }
        } catch (e) { context.log.warn('ewt count after ' + body.action + ': ' + (e.message || e)); }
        context.log('ewt ticket ' + body.action + ' by ' + me.email + ' on ' + ownerId + ': ' + String(body.ticketNo || '').slice(0, 30) + ' ' + String(body.date || '').slice(0, 12));
        return json(context, 200, { ok: true, updatedAt: at, data: list });
      }
      // Writing another user's data is otherwise not allowed, even for admins (admins review, not edit).
      if (ownerId !== me.id) return json(context, 403, { error: 'Cannot write to another user.' });
      if (!body || !ALLOWED_TYPES.has(body.type)) {
        return json(context, 400, { error: 'Body must be { type, data } with a valid type.' });
      }
      let merged = null; // returned to the client so it can adopt the merged view
      if ((body.type === 'ewt_records' || body.type === 'ewt_drafts' || body.type === 'jha_records' || body.type === 'incident_reports' || body.type === 'toolbox_records') && Array.isArray(body.data)) {
        try {
          let existing = null;
          try { existing = (await records.item(me.id + ':' + body.type, me.id).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
          const prev = existing && Array.isArray(existing.data) ? existing.data : [];
          body.data = body.type === 'ewt_records' ? mergeEwtRecords(prev, body.data)
            : body.type === 'incident_reports' ? mergeIncidentReports(prev, body.data)
            : (body.type === 'jha_records' || body.type === 'toolbox_records') ? mergeJhaRecords(prev, body.data)
            : mergeEwtDrafts(prev, body.data);
          if (body.type === 'ewt_drafts' || body.type === 'jha_records' || body.type === 'incident_reports' || body.type === 'toolbox_records') merged = body.data;
        } catch (e) { context.log.warn(body.type + ' merge failed', e); }
      }
      // Saved contacts: merged by address, and filled once from the person's past reports.
      let seeded;
      if (body.type === 'saved_contacts') {
        let existing = null;
        try { existing = (await records.item(me.id + ':saved_contacts', me.id).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
        let list = mergeContacts(existing && existing.data, body.data);
        seeded = existing && existing.seeded;
        if (seeded !== SEED) {
          try {
            const { resources } = await records.items
              .query({ query: 'SELECT c.type, c.data FROM c WHERE c.ownerId = @o AND c.type IN (' + SENT_TYPES.map((t) => "'" + t + "'").join(', ') + ')', parameters: [{ name: '@o', value: me.id }] }, { partitionKey: me.id })
              .fetchAll();
            list = seedContacts(list, resources, new Date().toISOString());
            seeded = SEED;
          } catch (e) { context.log.warn('saved contacts first fill: ' + (e.message || e)); }   // the list is still saved; the fill is tried again on the next push
        }
        body.data = list; merged = list;
      }
      // Incident reports: the number comes from the registry, never from the
      // phone — set it on every report, assigning one to any report new to it.
      let newlyNumbered = [];
      if (body.type === 'incident_reports' && Array.isArray(body.data)) {
        const n = await numberIncidents(context.log, records, body.data);
        if (n.created) await stampAllIncidentNumbers(context.log, records);
        newlyNumbered = body.data.filter((r) => r && n.fresh.indexOf(r.id) >= 0);
      }
      const now = new Date().toISOString();
      const doc = {
        id: me.id + ':' + body.type,
        ownerId: me.id,
        ownerEmail: me.email,
        type: body.type,
        data: body.data,
        updatedAt: now,
      };
      if (seeded != null) doc.seeded = seeded;
      await records.items.upsert(doc);
      // A report that just got its number: its Job Book copy takes the numbered name.
      for (const r of newlyNumbered.slice(0, 5)) await renameIncidentCopy(context.log, records, r);

      // Light activity log: record counts + last active on the user doc.
      try {
        const count = Array.isArray(body.data)
          ? (body.type === 'ewt_records' ? liveEwt(body.data) : body.data).length
          : (body.data && typeof body.data === 'object' ? 1 : 0);
        me.counts = me.counts || {};
        me.counts[body.type] = count;
        me.lastActiveAt = now;
        await users.items.upsert(me);
      } catch (e) { context.log.warn('count update failed', e); }

      return json(context, 200, merged ? { ok: true, updatedAt: now, data: merged } : { ok: true, updatedAt: now });
    }

    if (method === 'DELETE') {
      if (ownerId !== me.id && !isAdmin(me)) return json(context, 403, { error: 'Forbidden.' });
      const type = req.query && req.query.type;
      if (!type || !ALLOWED_TYPES.has(type)) return json(context, 400, { error: 'Valid ?type= required.' });
      try {
        await records.item(ownerId + ':' + type, ownerId).delete();
      } catch (e) { if (e.code !== 404) throw e; }
      return json(context, 200, { ok: true });
    }

    return json(context, 405, { error: 'Method not allowed.' });
  } catch (e) {
    context.log.error('records error', e);
    if (e && (e.code === 413 || /too large/i.test(e.message || ''))) {
      return json(context, 400, { error: 'Record too large — reopen the app so it can auto-trim old PDFs.' });
    }
    return json(context, 500, { error: 'Server error.' });
  }
};

module.exports.mergeJhaRecords = mergeJhaRecords;
module.exports.mergeIncidentReports = mergeIncidentReports;
