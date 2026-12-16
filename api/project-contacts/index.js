// POST /api/project-contacts — copies the contacts on a job's project
// information sheet into the Contacts of the job's hub.
//
// A PDF or Excel file in the job book's "Project Information" folder is read once (by Claude,
// see shared/sheetContacts.js) and what it lists is merged into the contacts on
// the job's board doc. What it says about the project itself — contractor, job
// address, city, state — goes on the project record (project.info), which fills in
// an Extra Work Ticket or Load Count. The app calls this when a file lands in that
// folder, when somebody opens the hub's Contacts tab, and when a job with no details
// yet is picked on one of those forms, so sheets that were already in a job book get
// read the first time anyone looks. Any signed-in user can set it
// off: the contacts come from the file, not from the caller, and a read only
// ever adds to the list.
//
//   { code, mode:'check' }              -> { ok, pending:[{name,size}], sources, info, files, reading }
//        what is waiting to be read; reads nothing, costs nothing. info = the project's
//        details so far (or null), files = how many files there could be read, reading =
//        somebody else's read is running right now
//   { mode:'waiting' }                 -> { ok, waiting:[code] }
//        the jobs whose information sheet has not been read for the project's details;
//        the app reads those in the background, so nobody has to wait for one
//   { code, mode:'read', name }         -> { ok, read:{name,found,added,updated}, board, info, pending:<n left> }
//        reads that one file if it is waiting  (or { ok:false, error, name, pending } when the read fails)
//   { code, mode:'read', name, force }  -> the same, even if it was read before (admin only)
//
// Which files have been read is kept on the board doc (contactSources), keyed by
// file name + size, so a file is paid for once however many people open the tab.
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { getJobBooksContainer, safeName, safeFileName } = require('../shared/blob');
const { readDoc, findProject, updateProject } = require('../shared/projects');
const { DOC_PK, boardId, who, newId, emptyBoard, recompute, publicBoard } = require('../shared/board');
const sheet = require('../shared/sheetContacts');
const geotech = require('../shared/geotech');

const SOURCE_CAP = 40;

async function listSheets(container, code) {
  const prefix = safeName(code) + '/' + sheet.FOLDER + '/';
  const files = [];
  for await (const blob of container.listBlobsFlat({ prefix })) {
    const name = blob.name.slice(prefix.length);
    if (!name || name.includes('/') || !sheet.isReadable(name)) continue;
    files.push({ name, size: blob.properties.contentLength || 0, lastModified: blob.properties.lastModified ? new Date(blob.properties.lastModified).toISOString() : '' });
  }
  // the information sheet itself before anything else filed there, newest first
  const rank = sheet.fileRank;
  return files.sort((a, b) => (rank(a) === rank(b) ? a.name.localeCompare(b.name) : rank(a) < rank(b) ? 1 : -1));
}
const sourcesOf = (doc) => (doc && Array.isArray(doc.contactSources) ? doc.contactSources : []);
const pendingOf = (files, doc, now) => files.filter((f) => sheet.isPending(sourcesOf(doc).find((s) => s.key === sheet.sourceKey(f)), now));
const publicSources = (doc) => sourcesOf(doc).map((s) => ({ name: s.name, size: s.size, status: s.status, at: s.at, by: s.by || '', found: s.found || 0, added: s.added || 0, updated: s.updated || 0, error: s.error || '' }));

// Jobs still missing their details that have an unread information sheet. Only the file
// that calls itself the sheet counts: a proposal in the same folder is read when somebody
// picks the job and the sheet was not enough, not before. One listing, one query.
async function waitingJobs() {
  const { records } = await getContainers();
  const doc = await readDoc(records);
  const jobs = ((doc && doc.data) || []).filter((p) => {
    const i = sheet.publicInfo(p) || {};
    return p && p.code && !p.archived && !(i.contractor && (i.address || i.city));
  });
  if (!jobs.length) return [];
  let container;
  try { container = await getJobBooksContainer(); } catch (e) { return []; }
  const sheets = {};
  for await (const blob of container.listBlobsFlat()) {
    const [job, folder, name, more] = blob.name.split('/');
    if (folder !== sheet.FOLDER || !name || more !== undefined || !sheet.isReadable(name) || !sheet.isNamedSheet(name)) continue;
    (sheets[job] = sheets[job] || []).push({ name, size: blob.properties.contentLength || 0 });
  }
  const { resources } = await records.items.query({ query: "SELECT c.code, c.contactSources FROM c WHERE c.ownerId = @pk AND c.type = 'project_board'", parameters: [{ name: '@pk', value: DOC_PK }] }, { partitionKey: DOC_PK }).fetchAll();
  const boards = {};
  resources.forEach((b) => { if (b && b.code) boards[String(b.code).toLowerCase()] = b; });
  return jobs.filter((p) => pendingOf(sheets[safeName(p.code)] || [], boards[String(p.code).toLowerCase()], Date.now()).length).map((p) => p.code);
}

async function readBoard(records, code) {
  try { return (await records.item(boardId(code), DOC_PK).read()).resource || null; } catch (e) { if (e.code !== 404) throw e; return null; }
}
// Apply fn(doc) to the job's board under an etag check, creating the board if it
// has none. fn returns false to leave it unsaved. Returns the doc as saved (or as read).
async function updateBoard(records, code, fn) {
  for (let attempt = 0; attempt < 6; attempt++) {
    let doc = await readBoard(records, code);
    const fresh = !doc;
    if (fresh) doc = emptyBoard(code);
    if (fn(doc) === false) return doc;
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return doc;
    } catch (e) {
      if (e.code !== 412 && e.code !== 409) throw e;   // raced another writer — retry
    }
  }
  throw new Error('board doc contention');
}
function setSource(doc, entry) {
  const rest = sourcesOf(doc).filter((s) => s.key !== entry.key);
  doc.contactSources = rest.concat([entry]).slice(-SOURCE_CAP);
}

module.exports = async function (context, req) {
  const started = Date.now();
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('project-contacts ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
  if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
  const mode = String(body.mode || 'check');
  const code = String(body.code || '').trim();
  if (mode === 'waiting') {
    try { return json(context, 200, { ok: true, waiting: process.env.ANTHROPIC_API_KEY ? await waitingJobs() : [] }); }
    catch (e) { context.log.error('project-contacts waiting', e); return json(context, 500, { error: 'Server error.' }); }
  }
  if (!code) return json(context, 400, { error: 'code required.' });

  try {
    const { records } = await getContainers();
    const p = findProject(await readDoc(records), code);
    if (!p) return json(context, 404, { error: 'Project not found.' });
    let container;
    try { container = await getJobBooksContainer(); }
    catch (e) { return json(context, 200, { ok: true, pending: mode === 'check' ? [] : 0, sources: [], info: sheet.publicInfo(p), files: 0, reason: 'blob-not-configured' }); }
    const files = await listSheets(container, p.code);

    if (mode === 'check') {
      const doc = await readBoard(records, p.code);
      const pending = process.env.ANTHROPIC_API_KEY ? pendingOf(files, doc, Date.now()) : [];
      return json(context, 200, { ok: true, pending: pending.map((f) => ({ name: f.name, size: f.size })), sources: publicSources(doc),
        info: sheet.publicInfo(p), files: files.length, reading: files.some((f) => sheet.isReading(sourcesOf(doc).find((s) => s.key === sheet.sourceKey(f)), Date.now())) });
    }
    if (mode !== 'read') return json(context, 400, { error: 'Unknown mode.' });

    const name = safeFileName(body.name || '');
    const force = !!body.force;
    if (force && !isAdmin(me)) return json(context, 403, { error: 'Admin only.' });
    const file = files.find((f) => f.name === name);
    if (!file) return json(context, 404, { error: 'That file is not in the Project Information folder.' });
    if (!process.env.ANTHROPIC_API_KEY) return json(context, 503, { ok: false, error: 'Reading contacts is not set up: ANTHROPIC_API_KEY is missing in the Static Web App configuration.' });
    const key = sheet.sourceKey(file);

    // ---- claim the file, so two people opening the tab at once pay for one read ----
    // prior = the entry of a file whose contacts were filed before: this read is for the
    // project's details only, unless an admin asked for the whole thing again
    let claimed = false, tries = 0, infoTries = 0, prior = null;
    const before = await updateBoard(records, p.code, (doc) => {
      const cur = sourcesOf(doc).find((s) => s.key === key);
      claimed = force ? !sheet.isReading(cur, Date.now()) : sheet.isPending(cur, Date.now());
      if (!claimed) return false;
      prior = !force && sheet.contactsFiled(cur) ? cur : null;
      tries = force ? 1 : prior ? cur.tries || 1 : ((cur && cur.tries) || 0) + 1;
      infoTries = prior ? (cur.infoTries || 0) + 1 : 0;
      const entry = { key, name: file.name, size: file.size, status: 'reading', at: new Date().toISOString(), by: who(me).name, tries };
      if (prior) Object.assign(entry, { kept: true, infoTries, found: cur.found || 0, added: cur.added || 0, updated: cur.updated || 0 });
      setSource(doc, entry);
    });
    const leftAfter = (doc) => pendingOf(files, doc, Date.now()).filter((f) => f.name !== file.name).length;
    if (!claimed) return json(context, 200, { ok: true, read: null, board: publicBoard(before), info: sheet.publicInfo(p), pending: leftAfter(before) });

    // ---- read it ----
    let found = null, info = null, error = '', final = false;
    try {
      if (file.size > sheet.MAX_BYTES) { final = true; throw new Error('the file is too big to be a contact sheet (over ' + Math.round(sheet.MAX_BYTES / 1024 / 1024) + ' MB)'); }
      let bytes = await container.getBlockBlobClient(safeName(p.code) + '/' + sheet.FOLDER + '/' + file.name).downloadToBuffer();
      let note = '';
      // A long document: only its first pages are sent. A PDF the splitter cannot
      // open goes as it is — the reader copes with more than the splitter does.
      if (sheet.isPdf(file.name)) try {
        const pdf = await geotech.openPdf(bytes, 9000);
        try {
          if (pdf.pages > sheet.MAX_PAGES) {
            bytes = await pdf.extract(1, sheet.MAX_PAGES, 9000);
            note = 'These are its first ' + sheet.MAX_PAGES + ' of ' + pdf.pages + ' pages.';
          }
        } finally { pdf.close(); }
      } catch (e) {
        if (e && e.code === 'PDF_PASSWORD') { final = true; throw new Error('the PDF needs a password to open'); }
        context.log.warn('project-contacts: page check skipped for ' + file.name + ': ' + (e.message || e));
      }
      const got = await sheet.readSheet(bytes, file.name, note, started + 38000);
      found = got.contacts; info = got.info;
    } catch (e) {
      error = String((e && e.message) || e).slice(0, 200);
      context.log.warn('project-contacts read ' + p.code + ' / ' + file.name + ': ' + error);
    }

    // ---- file the result ----
    const now = new Date().toISOString();
    // The project's details first: were the entry below marked read and this then failed, they would be lost.
    let after = p;
    if (sheet.hasInfo(info)) after = (await updateProject(records, p.code, (x) => sheet.mergeInfo(x, info, sheet.fileRank(file)))) || p;
    let result = { added: 0, updated: 0 };
    const doc = await updateBoard(records, p.code, (d) => {
      if (prior) {   // contacts untouched; only whether the details have been taken changes
        const entry = { key, name: file.name, size: file.size, status: 'done', at: prior.status === 'done' ? prior.at : now, by: prior.by || '', tries, infoTries: final ? 9 : infoTries, found: prior.found || 0, added: prior.added || 0, updated: prior.updated || 0 };
        if (found) entry.info = true;
        setSource(d, entry);
      } else if (found) {
        result = sheet.mergeContacts(d, found, newId);
        setSource(d, { key, name: file.name, size: file.size, status: 'done', at: now, by: who(me).name, tries, found: found.length, added: result.added, updated: result.updated, info: true });
        if (result.added || result.updated) recompute(d, now);   // counts as an update to the job
      } else {
        setSource(d, { key, name: file.name, size: file.size, status: 'failed', at: now, by: who(me).name, tries: final ? 9 : tries, error });
      }
    });
    if (!found) return json(context, 200, { ok: false, error: (prior ? 'Could not read the project information sheet: ' : 'Could not read the contacts: ') + error + '.', name: file.name, board: publicBoard(doc), info: sheet.publicInfo(after), pending: leftAfter(doc) });
    return json(context, 200, { ok: true, read: { name: file.name, found: prior ? prior.found || 0 : found.length, added: result.added, updated: result.updated }, board: publicBoard(doc), info: sheet.publicInfo(after), pending: leftAfter(doc) });
  } catch (e) {
    context.log.error('project-contacts', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
