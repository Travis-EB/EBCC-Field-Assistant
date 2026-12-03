// /api/project-records — safety records filed against ONE job, across every
// user: JHAs, tailgate talks (toolbox_records) and incident reports. Those
// records live per user (`<userId>:<type>` docs); this is the only place that
// reads across users, so it queries by project code and returns a trimmed
// view (no signature images, no inline PDFs) plus short-lived read links for
// the archived PDFs / photos in the private ewt-pdfs store.
//
// GET ?code= -> { jha:[…], talks:[…], incidents:[…], archived:[…], sssp:[…], generatedAt }
// Any signed-in, non-disabled user (company safety records are shared).
// archived: safety PDFs in the job's Safety folder that no record accounts for
// (the record aged off the filer's account, or never reached it) — so a report
// that exists in Job Books always shows here too. sssp: the job's SSSP files.
//
// POST { code, mode:'backfillSafety' } (ADMIN) -> copies the archived JHA, tailgate-talk
// and incident-report PDFs already filed on this job into its Job Book Safety
// folder — for reports sent before that folder existed. Skips ones already
// there; 100 copies per call ({ more:true } when there are more to do).
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { getEwtContainer, getJobBooksContainer } = require('../shared/blob');
const { jhaFileName, incidentFileName, legacyIncidentFileName, talkFileName, safetyPath,
  numberIncidents, stampAllIncidentNumbers, listSafetyFolder, jobSafetyFiles } = require('../shared/safety');
const { BlobSASPermissions } = require('@azure/storage-blob');
const { readDoc, findProject } = require('../shared/projects');

const TYPES = ['jha_records', 'incident_reports', 'toolbox_records'];
const MAX_PER_TYPE = 300;   // the screen shows the latest few per group and opens the rest on request
const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n || 200);
const yesKeys = (o) => Object.keys(o && typeof o === 'object' ? o : {}).filter((k) => o[k] === true);

// Items for this job from every user's safety docs. Preferred: let Cosmos do
// the per-item filter with an ARRAY subquery. Fallback (if the subquery form
// is rejected): pull the docs and filter in Node.
async function fetchItems(records, code, log) {
  const lc = String(code).toLowerCase();
  const typeList = TYPES.map((t) => "'" + t + "'").join(',');
  try {
    const q = {
      query: 'SELECT c.ownerId, c.ownerEmail, c.type, ARRAY(SELECT VALUE r FROM r IN c.data WHERE LOWER(r.projectCode) = @code) AS items ' +
             'FROM c WHERE c.type IN (' + typeList + ') AND EXISTS(SELECT VALUE r FROM r IN c.data WHERE LOWER(r.projectCode) = @code)',
      parameters: [{ name: '@code', value: lc }],
    };
    const { resources } = await records.items.query(q).fetchAll();
    return resources.map((d) => ({ ownerId: d.ownerId, ownerEmail: d.ownerEmail, type: d.type, items: Array.isArray(d.items) ? d.items : [] }));
  } catch (e) {
    log.warn('project-records subquery failed, falling back: ' + (e.message || e));
    const q = { query: 'SELECT c.ownerId, c.ownerEmail, c.type, c.data FROM c WHERE c.type IN (' + typeList + ')' };
    const { resources } = await records.items.query(q).fetchAll();
    return resources.map((d) => ({
      ownerId: d.ownerId, ownerEmail: d.ownerEmail, type: d.type,
      items: (Array.isArray(d.data) ? d.data : []).filter((r) => r && String(r.projectCode || '').toLowerCase() === lc),
    }));
  }
}

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('project-records ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  if (String(req.method || '').toUpperCase() === 'POST') {
    if (!isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    const bcode = String((body && body.code) || '').trim();
    if (!bcode || !body || body.mode !== 'backfillSafety') return json(context, 400, { error: 'Bad request.' });
    try {
      const { users, records } = await getContainers();
      const p = findProject(await readDoc(records), bcode);
      if (!p) return json(context, 404, { error: 'Project not found.' });
      const names = {};
      try {
        const { resources } = await users.items.query('SELECT c.id, c.name, c.email FROM c').fetchAll();
        resources.forEach((u) => { names[u.id] = u.name || u.email; });
      } catch (e) { context.log.warn('backfillSafety names: ' + (e.message || e)); }
      const src = await getEwtContainer();
      const dst = await getJobBooksContainer();
      const docs = await fetchItems(records, p.code, context.log);
      const allIr = [];
      docs.forEach((d) => { if (d.type === 'incident_reports') d.items.forEach((r) => { if (r && r.id) allIr.push(r); }); });
      if (allIr.length) { const n = await numberIncidents(context.log, records, allIr); if (n.created) await stampAllIncidentNumbers(context.log, records); }
      let copied = 0, skipped = 0, missing = 0, more = false;
      outer:
      for (const d of docs) {
        if (!TYPES.includes(d.type)) continue;
        for (const r of d.items) {
          const blob = r && r.pdfBlob ? String(r.pdfBlob) : '';
          if (!blob || !blob.startsWith(String(d.ownerId) + '/')) continue;   // only the filer's own archive
          const who = names[d.ownerId] || d.ownerEmail;
          const name = d.type === 'jha_records' ? jhaFileName(r.date, who)
            : d.type === 'toolbox_records' ? talkFileName(r.date, who, r.id)
            : incidentFileName(r.date, r.type, r.id, r.number);
          const target = dst.getBlockBlobClient(safetyPath(p.code, name));
          try {
            if (await target.exists()) { skipped++; continue; }
            // filed under its pre-numbering name: already here
            if (d.type === 'incident_reports' && await dst.getBlockBlobClient(safetyPath(p.code, legacyIncidentFileName(r.date, r.type, r.id))).exists()) { skipped++; continue; }
            const from = src.getBlockBlobClient(blob);
            if (!(await from.exists())) { missing++; continue; }
            if (copied >= 100) { more = true; break outer; }
            await target.uploadData(await from.downloadToBuffer(), { blobHTTPHeaders: { blobContentType: 'application/pdf' } });
            copied++;
          } catch (e) { context.log.warn('backfillSafety copy ' + blob + ': ' + (e.message || e)); missing++; }
        }
      }
      return json(context, 200, { ok: true, copied, skipped, missing, more });
    } catch (e) {
      context.log.error('project-records backfillSafety', e);
      return json(context, 500, { error: 'Server error.' });
    }
  }

  const code = String((req.query && req.query.code) || '').trim();
  if (!code) return json(context, 400, { error: 'code required.' });

  try {
    const { users, records } = await getContainers();
    const p = findProject(await readDoc(records), code);
    if (!p) return json(context, 404, { error: 'Project not found.' });

    // Display names for the people who filed the records
    const names = {};
    try {
      const { resources } = await users.items.query('SELECT c.id, c.name, c.email FROM c').fetchAll();
      resources.forEach((u) => { names[u.id] = u.name || u.email; });
    } catch (e) { context.log.warn('project-records names: ' + (e.message || e)); }

    // Read links into the private store (15 minutes), or null when blob isn't configured
    let container = null;
    try { container = await getEwtContainer(); } catch (e) { context.log.warn('project-records blob: ' + (e.message || e)); }
    const link = async (path) => {
      if (!container || !path) return null;
      try {
        return await container.getBlockBlobClient(String(path)).generateSasUrl({
          permissions: BlobSASPermissions.parse('r'),
          expiresOn: new Date(Date.now() + 15 * 60 * 1000),
        });
      } catch (e) { return null; }
    };

    const docs = await fetchItems(records, p.code, context.log);
    // Incident numbers (IR-26-001) come from the registry.
    const allIr = [];
    docs.forEach((d) => { if (d.type === 'incident_reports') d.items.forEach((r) => { if (r && r.id) allIr.push(r); }); });
    if (allIr.some((r) => !r.number)) { const n = await numberIncidents(context.log, records, allIr); if (n.created) await stampAllIncidentNumbers(context.log, records); }
    const out = { jha: [], talks: [], incidents: [], archived: [], sssp: [], generatedAt: new Date().toISOString() };
    // What the job's records account for, to spot Safety-folder PDFs that have none.
    const known = { jha: [], talks: [], incidents: [] };
    docs.forEach((d) => d.items.forEach((r) => {
      if (!r) return;
      if (d.type === 'jha_records') known.jha.push({ date: str(r.date, 10), who: [names[d.ownerId], d.ownerEmail, r.preparedBy] });
      else if (d.type === 'toolbox_records') known.talks.push({ date: str(r.date, 10), id: r.id });
      else known.incidents.push({ date: str(r.date, 10), id: r.id, number: r.number || '' });
    }));
    for (const d of docs) {
      const owner = d.ownerId, ownerName = names[owner] || d.ownerEmail || owner;
      for (const r of d.items) {
        if (!r) continue;
        const base = { id: str(r.id, 60), owner, ownerName, date: str(r.date, 10), sent: !!r.sent, sentTs: str(r.sentTs, 30), emailedTo: Array.isArray(r.emailedTo) ? r.emailedTo.slice(0, 10) : [], pdfUrl: await link(r.pdfBlob) };
        const sos = Array.isArray(r.signoffs) ? r.signoffs : [];
        if (d.type === 'jha_records') {
          out.jha.push(Object.assign(base, {
            preparedBy: str(r.preparedBy, 80), contractor: str(r.contractor, 80), description: str(r.description, 400),
            hazards: yesKeys(r.hazards), steps: (Array.isArray(r.steps) ? r.steps : []).filter((s) => s && (s.step || s.hazard || s.control)).length,
            total: sos.length, signedCount: sos.filter((s) => s && s.sig).length, injuredCount: sos.filter((s) => s && s.injured === 'yes').length,
          }));
        } else if (d.type === 'toolbox_records') {
          out.talks.push(Object.assign(base, {
            leader: str(r.leader, 80), topics: yesKeys(r.topics).concat(r.other ? [str(r.other, 120)] : []), comments: str(r.comments, 300),
            attendees: sos.length, signedCount: sos.filter((s) => s && s.sig).length,
          }));
        } else {
          const blobs = Array.isArray(r.photoBlobs) ? r.photoBlobs : [];
          const photoUrls = [];
          for (const b of blobs.slice(0, 12)) { const u = await link(b && b.path); if (u) photoUrls.push(u); }
          const thumbs = Array.isArray(r.photos) ? r.photos : [];
          out.incidents.push(Object.assign(base, {
            number: str(r.number, 20), time: str(r.time, 10), type: str(r.type, 40), reporter: str(r.reporter, 80), involved: str(r.involved, 200), location: str(r.location, 200),
            desc: str(r.desc, 500), injury: str(r.injury, 300), action: str(r.action, 300), witnesses: str(r.witnesses, 200),
            photoCount: Math.max(blobs.length, thumbs.length), photoUrls, thumb: thumbs[0] && thumbs[0].thumb ? String(thumbs[0].thumb).slice(0, 60000) : '',
            // follow-up log (read-only here; entries are added from the report or Manage Users)
            updates: (Array.isArray(r.updates) ? r.updates : []).filter((u) => u && u.text).slice(0, 60)
              .map((u) => ({ ts: str(u.ts, 30), by: str(u.by, 80), text: str(u.text, 2000) })),
          }));
        }
      }
    }
    const newest = (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.sentTs).localeCompare(String(a.sentTs));
    ['jha', 'talks', 'incidents'].forEach((k) => { out[k].sort(newest); out[k] = out[k].slice(0, MAX_PER_TYPE); });

    // The job's Safety folder: SSSPs, and PDFs no record above accounts for.
    try {
      const jb = await getJobBooksContainer();
      const sorted = jobSafetyFiles(await listSafetyFolder(jb, p.code), known);
      const jbLink = async (name) => {
        try {
          return await jb.getBlockBlobClient(safetyPath(p.code, name)).generateSasUrl({
            permissions: BlobSASPermissions.parse('r'),
            expiresOn: new Date(Date.now() + 15 * 60 * 1000),
            contentDisposition: 'inline; filename="' + String(name).replace(/["\\]/g, '') + '"',
          });
        } catch (e) { return null; }
      };
      const saved = (f) => { try { return f.lastModified ? new Date(f.lastModified).toISOString() : ''; } catch (e) { return ''; } };
      for (const a of sorted.archived.slice(0, MAX_PER_TYPE)) {
        out.archived.push({ kind: a.kind, date: a.date, who: str(a.who, 80), type: str(a.type, 60), number: a.number, name: a.name, size: a.size, savedAt: saved(a), pdfUrl: await jbLink(a.name) });
      }
      out.archived.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.savedAt).localeCompare(String(a.savedAt)));
      for (const f of sorted.sssp.slice(0, 60)) out.sssp.push({ name: f.name, size: f.size, savedAt: saved(f), url: await jbLink(f.name) });
      out.sssp.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
    } catch (e) { context.log.warn('project-records safety folder: ' + (e.message || e)); }
    return json(context, 200, out);
  } catch (e) {
    context.log.error('project-records', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
