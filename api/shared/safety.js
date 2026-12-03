// Safety records: one place for the rules that keep a JHA, tailgate talk or
// incident report findable everywhere it should be.
//
// A safety item lives in three places:
//   1. the filer's account record  (<userId>:jha_records | toolbox_records |
//      incident_reports) — what Manage Users and the Active Jobs safety tab read;
//   2. the filer's PDF archive      (ewt-pdfs/<userId>/<kind>-<code>-<date>-<stamp>.pdf);
//   3. the job's Safety folder      (job-books/<code>/Safety/<name>.pdf).
// The phone used to be the only thing that wrote (1), on its own sync, while
// the send wrote (2) and (3). A phone whose sync was not running therefore
// left a PDF with no record behind it. So:
//   - fileSentRecord: the send itself puts the record on the account;
//   - userArchiveOrphans / jobSafetyFiles: PDFs with no record are still listed;
//   - incidentNumbers: every incident report gets one company-wide number.
const { mergeJhaRecords } = require('./merge');
const { getJobBooksContainer, safeName, safeFileName } = require('./blob');
const { readDoc, findProject } = require('./projects');

// ------------------------------------------------------------------
// 1. The send files the record
// ------------------------------------------------------------------
const MAX_RECORD_JSON = 1000 * 1024;

// The record a client attached to its send, or null when it is not usable.
function cleanRecord(rec, id) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  if (!id || rec.id !== id) return null;
  let text;
  try { text = JSON.stringify(rec); } catch (e) { return null; }
  if (!text || text.length > MAX_RECORD_JSON) return null;
  const out = JSON.parse(text);
  delete out.status;      // list-only tag the app adds on screen
  delete out.__idx;
  return out;
}

// Make sure record `o.id` is on `o.ownerId`'s account, then stamp it.
//   o.record       the full record as the phone holds it (optional)
//   o.allowInsert  false when someone else (an admin) is acting on the report
//   o.stamp(r)     writes the send details onto the stored record
// Etag-checked, so it cannot wipe a sync that lands at the same moment.
// Returns the stored record, or null when there is nothing to stamp.
async function fileSentRecord(log, records, o) {
  if (!o || !o.id || !o.ownerId || !o.type) return null;
  const docId = o.ownerId + ':' + o.type;
  const incoming = o.allowInsert === false ? null : cleanRecord(o.record, o.id);
  for (let attempt = 0; attempt < 5; attempt++) {
    let doc = null;
    try { doc = (await records.item(docId, o.ownerId).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
    const fresh = !doc;
    if (!doc) doc = { id: docId, ownerId: o.ownerId, ownerEmail: o.ownerEmail || '', type: o.type, data: [] };
    if (!Array.isArray(doc.data)) doc.data = [];
    let i = doc.data.findIndex((x) => x && x.id === o.id);
    if (incoming) {
      if (i < 0) { doc.data.push(JSON.parse(JSON.stringify(incoming))); i = doc.data.length - 1; }
      // A JHA / talk keeps changing through the day (more signatures): take the
      // phone's copy when it is newer. An incident's write-up is frozen once filed.
      else if (o.type !== 'incident_reports' && String(incoming.updatedAt || '') > String(doc.data[i].updatedAt || '')) {
        const old = doc.data[i];
        doc.data[i] = JSON.parse(JSON.stringify(incoming));
        // what earlier sends stamped stays, if the phone's copy never heard back
        ['emailedTo', 'sent', 'sentTs', 'pdfBlob', 'photoBlobs'].forEach((k) => { if (doc.data[i][k] == null && old[k] != null) doc.data[i][k] = old[k]; });
      }
    }
    if (i < 0) return null;
    const r = doc.data[i];
    const now = new Date().toISOString();
    o.stamp(r, now);
    // Later than whatever a phone with a fast clock stamped, so every device adopts it.
    r.updatedAt = String(r.updatedAt || '') >= now ? new Date(Date.parse(r.updatedAt) + 1000).toISOString() : now;
    doc.data = mergeJhaRecords([], doc.data);   // order + the 2MB size guard
    doc.updatedAt = now;
    try {
      if (fresh) await records.items.create(doc);
      else await records.item(docId, o.ownerId).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
      return doc.data.find((x) => x && x.id === o.id) || r;
    } catch (e) {
      if (e.code === 412 || e.code === 409) continue;   // raced a sync — re-read and retry
      throw e;
    }
  }
  if (log && log.warn) log.warn('fileSentRecord: gave up after contention on ' + docId);
  return null;
}

// ------------------------------------------------------------------
// 2. Incident report numbers — IR-<yy>-<nnn>
// ------------------------------------------------------------------
// One sequence for the whole company per calendar year of the incident date:
// IR-26-001, IR-26-002 … then IR-27-001. Job-site and off-site incidents share
// it. The registry (one doc, ownerId '__meta__') maps report id -> number and
// is the only authority: a number is never taken from a client, and a report
// keeps its number for good. The first call numbers everything already on
// file, oldest first.
const REG_ID = 'incident-registry';
const REG_PK = '__meta__';
const IR_NUMBER_RE = /^IR-\d{2}-\d{3,}$/;

function irYear(r) {
  const m = /^(\d{4})-\d{2}-\d{2}/.exec(String((r && r.date) || ''));
  if (m) return m[1].slice(2);
  const t = Date.parse((r && (r.submittedAt || r.createdAt)) || '');
  return String(new Date(isFinite(t) ? t : Date.now()).getUTCFullYear()).slice(2);
}
const irWhen = (r) => String((r && r.date) || '') + ' ' + String((r && r.time) || '') + ' ' + String((r && (r.submittedAt || r.createdAt)) || '');
const irFormat = (yy, n) => 'IR-' + yy + '-' + String(n).padStart(3, '0');
function takeNumber(reg, r) {
  const yy = irYear(r);
  reg.seq[yy] = (reg.seq[yy] || 0) + 1;
  reg.byId[r.id] = irFormat(yy, reg.seq[yy]);
  return reg.byId[r.id];
}

async function readRegistry(records) {
  try { return (await records.item(REG_ID, REG_PK).read()).resource || null; }
  catch (e) { if (e.code !== 404) throw e; return null; }
}

// First use: number every incident report already on any account, oldest first.
async function createRegistry(log, records) {
  const { resources } = await records.items.query("SELECT c.ownerId, c.data FROM c WHERE c.type = 'incident_reports'").fetchAll();
  const all = [];
  (resources || []).forEach((d) => (Array.isArray(d.data) ? d.data : []).forEach((r) => { if (r && r.id) all.push(r); }));
  all.sort((a, b) => irWhen(a).localeCompare(irWhen(b)));
  const reg = { id: REG_ID, ownerId: REG_PK, type: 'incident_registry', seq: {}, byId: {}, createdAt: new Date().toISOString() };
  all.forEach((r) => { if (!reg.byId[r.id]) takeNumber(reg, r); });
  try { await records.items.create(reg); }
  catch (e) { if (e.code !== 409) throw e; }   // another request created it first — use theirs
  if (log && log.info) log.info('incident registry created with ' + Object.keys(reg.byId).length + ' report(s)');
  return true;
}

// Numbers for these reports ({ id, date, time, … }), assigning any that are
// missing. Returns { numbers: { id: 'IR-26-001' }, fresh: [ids just assigned], created: bool }.
async function incidentNumbers(log, records, reports) {
  const list = (Array.isArray(reports) ? reports : []).filter((r) => r && r.id);
  let created = false;
  for (let attempt = 0; attempt < 6; attempt++) {
    let reg = await readRegistry(records);
    if (!reg) { created = (await createRegistry(log, records)) || created; reg = await readRegistry(records); }
    if (!reg) continue;
    if (!reg.seq || typeof reg.seq !== 'object') reg.seq = {};
    if (!reg.byId || typeof reg.byId !== 'object') reg.byId = {};
    const missing = list.filter((r) => !reg.byId[r.id]);
    const pick = () => { const out = {}; list.forEach((r) => { out[r.id] = reg.byId[r.id]; }); return out; };
    if (!missing.length) return { numbers: pick(), fresh: [], created };
    missing.slice().sort((a, b) => irWhen(a).localeCompare(irWhen(b))).forEach((r) => { if (!reg.byId[r.id]) takeNumber(reg, r); });
    try {
      await records.item(REG_ID, REG_PK).replace(reg, { accessCondition: { type: 'IfMatch', condition: reg._etag } });
      return { numbers: pick(), fresh: Array.from(new Set(missing.map((r) => r.id))), created };
    } catch (e) {
      if (e.code !== 412) throw e;   // someone else took a number — re-read and retry
    }
  }
  throw new Error('incident registry contention');
}

// Put the numbers on a list of incident records (in place). Never throws: a
// registry hiccup must not fail a sync or a send. Returns the ids newly numbered.
async function numberIncidents(log, records, list) {
  try {
    const need = (Array.isArray(list) ? list : []).filter((r) => r && r.id);
    if (!need.length) return { fresh: [], created: false };
    const out = await incidentNumbers(log, records, need);
    need.forEach((r) => { if (out.numbers[r.id]) r.number = out.numbers[r.id]; });
    return { fresh: out.fresh, created: out.created };
  } catch (e) {
    if (log && log.warn) log.warn('incident numbering failed: ' + (e.message || e));
    return { fresh: [], created: false };
  }
}

// After the registry is first created: write the numbers onto every account
// doc (so phones pick them up on their next sync) and rename the Job Book
// copies. Best effort — the registry is the authority either way.
async function stampAllIncidentNumbers(log, records) {
  let reg;
  try { reg = await readRegistry(records); } catch (e) { reg = null; }
  if (!reg || !reg.byId) return 0;
  let touched = 0;
  let docs = [];
  try {
    docs = (await records.items.query("SELECT c.id, c.ownerId FROM c WHERE c.type = 'incident_reports'").fetchAll()).resources || [];
  } catch (e) { if (log && log.warn) log.warn('stampAllIncidentNumbers list: ' + (e.message || e)); return 0; }
  for (const ref of docs) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const doc = (await records.item(ref.id, ref.ownerId).read()).resource;
        if (!doc || !Array.isArray(doc.data)) break;
        const now = new Date().toISOString();
        const changed = [];
        doc.data.forEach((r) => {
          if (!r || !r.id || !reg.byId[r.id] || r.number === reg.byId[r.id]) return;
          r.number = reg.byId[r.id];
          r.updatedAt = String(r.updatedAt || '') >= now ? new Date(Date.parse(r.updatedAt) + 1000).toISOString() : now;
          changed.push(r);
        });
        if (!changed.length) break;
        await records.item(ref.id, ref.ownerId).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        touched += changed.length;
        for (const r of changed) await renameIncidentCopy(log, records, r);
        break;
      } catch (e) {
        if (e.code === 412) continue;
        if (log && log.warn) log.warn('stampAllIncidentNumbers ' + ref.id + ': ' + (e.message || e));
        break;
      }
    }
  }
  return touched;
}

// ------------------------------------------------------------------
// 3. File names in a job's Safety folder
// ------------------------------------------------------------------
const SAFETY_FOLDER = 'Safety';
const day = (d) => (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(d || '')) ? String(d) : 'undated');
const idTail = (id) => String(id || '').replace(/[^a-zA-Z0-9]/g, '').slice(-4);
const irType = (type) => String(type || '').split(',')[0].trim().slice(0, 40) || 'Incident';

// "JHA 2026-11-18 - Tony Blood.pdf" — one JHA per foreman per job per day.
function jhaFileName(date, who) {
  return safeFileName('JHA ' + day(date) + ' - ' + (String(who || '').trim() || 'unknown')) + '.pdf';
}
// "Incident 2026-11-18 - IR-26-007 - Injury.pdf". Reports filed before
// numbering were "Incident 2026-11-18 - Injury - a1b2.pdf" (id tail).
function incidentFileName(date, type, id, number) {
  if (IR_NUMBER_RE.test(String(number || ''))) return safeFileName('Incident ' + day(date) + ' - ' + number + ' - ' + irType(type)) + '.pdf';
  return legacyIncidentFileName(date, type, id);
}
function legacyIncidentFileName(date, type, id) {
  const tail = idTail(id);
  return safeFileName('Incident ' + day(date) + ' - ' + irType(type) + (tail ? ' - ' + tail : '')) + '.pdf';
}
// "Tailgate Talk 2026-11-18 - Tony Blood - x1y2.pdf" — a foreman can hold more
// than one talk a day, so the id tail keeps them apart.
function talkFileName(date, who, id) {
  const tail = idTail(id);
  return safeFileName('Tailgate Talk ' + day(date) + ' - ' + (String(who || '').trim() || 'unknown') + (tail ? ' - ' + tail : '')) + '.pdf';
}
function safetyPath(projectCode, fileName) {
  return safeName(projectCode) + '/' + SAFETY_FOLDER + '/' + fileName;
}

// Copy a PDF into the job's Safety folder. Only for codes that are real
// projects (off-site incidents have none). Never throws — a failed copy must
// not fail the send. Returns the blob path, or '' when nothing was saved.
// `replaces`: an older name for the same record, removed once the new copy is in.
async function putSafetyCopy(log, records, projectCode, fileName, buffer, replaces) {
  try {
    if (!projectCode || !fileName || !buffer || !buffer.length) return '';
    const p = findProject(await readDoc(records), projectCode);
    if (!p) return '';
    const container = await getJobBooksContainer();
    const path = safetyPath(p.code, fileName);
    await container.getBlockBlobClient(path).uploadData(buffer, { blobHTTPHeaders: { blobContentType: 'application/pdf' } });
    if (replaces && replaces !== fileName) {
      try { await container.getBlockBlobClient(safetyPath(p.code, replaces)).deleteIfExists(); } catch (e) { /* the new copy is in; a leftover is harmless */ }
    }
    return path;
  } catch (e) {
    if (log && log.warn) log.warn('job book safety copy failed: ' + (e.message || e));
    return '';
  }
}

// A report that just got its number: give its Job Book copy the numbered name.
async function renameIncidentCopy(log, records, r) {
  try {
    if (!r || !r.projectCode || !IR_NUMBER_RE.test(String(r.number || ''))) return false;
    const p = findProject(await readDoc(records), r.projectCode);
    if (!p) return false;
    const container = await getJobBooksContainer();
    const from = container.getBlockBlobClient(safetyPath(p.code, legacyIncidentFileName(r.date, r.type, r.id)));
    if (!(await from.exists())) return false;
    const to = container.getBlockBlobClient(safetyPath(p.code, incidentFileName(r.date, r.type, r.id, r.number)));
    if (!(await to.exists())) await to.uploadData(await from.downloadToBuffer(), { blobHTTPHeaders: { blobContentType: 'application/pdf' } });
    await from.deleteIfExists();
    return true;
  } catch (e) {
    if (log && log.warn) log.warn('rename incident copy failed: ' + (e.message || e));
    return false;
  }
}

// ------------------------------------------------------------------
// 4. PDFs with no record behind them
// ------------------------------------------------------------------
const DATE_RE = '(\\d{4}-\\d{2}-\\d{2}|undated)';
const SAFETY_NAME = {
  jha: new RegExp('^JHA ' + DATE_RE + ' - (.+)\\.pdf$', 'i'),
  talk: new RegExp('^Tailgate Talk ' + DATE_RE + ' - (.+?)(?: - ([A-Za-z0-9]{1,4}))?\\.pdf$', 'i'),
  irNew: new RegExp('^Incident ' + DATE_RE + ' - (IR-\\d{2}-\\d{3,}) - (.+)\\.pdf$', 'i'),
  irOld: new RegExp('^Incident ' + DATE_RE + ' - (.+?)(?: - ([A-Za-z0-9]{1,4}))?\\.pdf$', 'i'),
};
// What a file in a Safety folder is, from the name the app gave it.
function parseSafetyName(name) {
  const n = String(name || '');
  let m;
  if ((m = SAFETY_NAME.irNew.exec(n))) return { kind: 'incident', date: m[1], number: m[2].toUpperCase(), type: m[3], tail: '' };
  if ((m = SAFETY_NAME.irOld.exec(n))) return { kind: 'incident', date: m[1], number: '', type: m[2], tail: m[3] || '' };
  if ((m = SAFETY_NAME.talk.exec(n))) return { kind: 'talk', date: m[1], who: m[2], tail: m[3] || '' };
  if ((m = SAFETY_NAME.jha.exec(n))) return { kind: 'jha', date: m[1], who: m[2] };
  if (/^sssp/i.test(n)) return { kind: 'sssp' };
  return null;
}

// Files in one job's Safety folder: [{ name, size, lastModified }].
async function listSafetyFolder(container, projectCode) {
  const prefix = safeName(projectCode) + '/' + SAFETY_FOLDER + '/';
  const out = [];
  for await (const b of container.listBlobsFlat({ prefix })) {
    const name = b.name.slice(prefix.length);
    if (!name || name.indexOf('/') >= 0) continue;
    out.push({ name, size: (b.properties && b.properties.contentLength) || 0, lastModified: (b.properties && b.properties.lastModified) || null });
  }
  return out;
}

// Split a job's Safety files into SSSPs and safety PDFs that none of the job's
// records account for (record trimmed off the account after a long time, or it
// never reached the account from the phone that filed it).
//   recs: { jha:[{date, who:[names]}], talks:[{date, id}], incidents:[{date, id, number}] }
function jobSafetyFiles(files, recs) {
  const lower = (s) => String(s || '').toLowerCase();
  const sssp = [], archived = [];
  const parsed = [];
  (files || []).forEach((f) => { const p = parseSafetyName(f.name); if (p) parsed.push(Object.assign({ file: f }, p)); });
  const jhaFiles = parsed.filter((p) => p.kind === 'jha');
  parsed.forEach((p) => {
    if (p.kind === 'sssp') { sssp.push(p.file); return; }
    let matched = false;
    if (p.kind === 'incident') {
      matched = (recs.incidents || []).some((r) => (p.number && r.number === p.number) || (!p.number && r.date === p.date && (!p.tail || lower(idTail(r.id)) === lower(p.tail))));
    } else if (p.kind === 'talk') {
      matched = (recs.talks || []).some((r) => r.date === p.date && (!p.tail || lower(idTail(r.id)) === lower(p.tail)));
    } else {
      const sameDay = (recs.jha || []).filter((r) => r.date === p.date);
      matched = sameDay.some((r) => (r.who || []).some((w) => w && lower(safeFileName(w)) === lower(p.who)));
      // One JHA record and one JHA file that day: the same JHA, whatever the name says.
      if (!matched && sameDay.length === 1 && jhaFiles.filter((x) => x.date === p.date).length === 1) matched = true;
    }
    if (!matched) archived.push({ kind: p.kind, date: p.date === 'undated' ? '' : p.date, who: p.who || '', type: p.type || '', number: p.number || '', name: p.file.name, size: p.file.size, lastModified: p.file.lastModified });
  });
  return { sssp, archived };
}

// A user's archived safety PDFs (ewt-pdfs/<userId>/<kind>-<code>-<date>-<stamp>.pdf).
const ARCHIVE_RE = /^(jha|toolbox|incident)-(.+)-(\d{4}-\d{2}-\d{2}|nodate)-(\d{10,})\.pdf$/;
async function listUserArchive(container, userId) {
  const out = [];
  for (const kind of ['jha', 'toolbox', 'incident']) {
    const prefix = userId + '/' + kind + '-';
    for await (const b of container.listBlobsFlat({ prefix })) {
      const name = b.name.slice(userId.length + 1);
      const m = ARCHIVE_RE.exec(name);
      if (!m) continue;   // photos share the prefix
      out.push({ kind: m[1], code: m[2], date: m[3] === 'nodate' ? '' : m[3], stamp: +m[4], name, size: (b.properties && b.properties.contentLength) || 0 });
    }
  }
  return out;
}
// Which of those have no record on the account. Each send writes a new PDF, so
// earlier versions of a record that IS on the account are not orphans:
//   - a PDF a record points at is covered;
//   - a JHA is one per job per day, so any JHA record that day covers it;
//   - a talk / incident PDF is covered when a record for the same job and day
//     was sent at or after it (it is an earlier version of that record).
// Returns { jha:[], talks:[], incidents:[] }, newest first.
function userArchiveOrphans(blobs, byType) {
  const KEY = { jha: 'jha_records', toolbox: 'toolbox_records', incident: 'incident_reports' };
  const OUT = { jha: 'jha', toolbox: 'talks', incident: 'incidents' };
  const out = { jha: [], talks: [], incidents: [] };
  const stampOf = (path) => { const m = /-(\d{10,})\.pdf$/.exec(String(path || '')); return m ? +m[1] : 0; };
  const seenJha = {};
  (blobs || []).slice().sort((a, b) => b.stamp - a.stamp).forEach((b) => {
    const recs = (byType[KEY[b.kind]] || []).filter(Boolean);
    if (recs.some((r) => String(r.pdfBlob || '').split('/').slice(1).join('/') === b.name)) return;
    const same = recs.filter((r) => safeName(String(r.projectCode || '').slice(0, 30) || 'noproj') === b.code && String(r.date || '') === b.date);
    if (b.kind === 'jha') {
      if (same.length) return;
      const k = b.code + '|' + b.date;
      if (seenJha[k]) return;       // only the newest PDF of an unrecorded JHA day
      seenJha[k] = true;
    } else if (same.some((r) => Math.max(stampOf(r.pdfBlob), Date.parse(r.sentTs || '') || 0) >= b.stamp)) {
      return;
    }
    out[OUT[b.kind]].push({ name: b.name, projectCode: b.code, date: b.date, savedAt: new Date(b.stamp).toISOString(), size: b.size });
  });
  return out;
}

// ------------------------------------------------------------------
// 5. SSSP uploads — who put a plan in a job's Safety folder
// ------------------------------------------------------------------
// An SSSP is a file, not a form, so nothing on the uploader's account said
// they filed it. Each upload is noted on <userId>:sssp_uploads (server-written
// only) so it shows under that person in Manage Users.
const SSSP_TYPE = 'sssp_uploads';
async function noteSsspUpload(log, records, user, projectCode, name, remove) {
  try {
    if (!user || !user.id || !projectCode || !name) return;
    const docId = user.id + ':' + SSSP_TYPE;
    const key = String(projectCode) + '|' + String(name);
    for (let attempt = 0; attempt < 4; attempt++) {
      let doc = null;
      try { doc = (await records.item(docId, user.id).read()).resource; } catch (e) { if (e.code !== 404) throw e; }
      const fresh = !doc;
      if (fresh && remove) return;
      if (!doc) doc = { id: docId, ownerId: user.id, ownerEmail: user.email || '', type: SSSP_TYPE, data: [] };
      const list = (Array.isArray(doc.data) ? doc.data : []).filter((x) => x && x.id !== key);
      if (remove && list.length === (Array.isArray(doc.data) ? doc.data.length : 0)) return;
      if (!remove) list.push({ id: key, projectCode: String(projectCode), name: String(name), ts: new Date().toISOString() });
      doc.data = list.slice(-300);
      doc.updatedAt = new Date().toISOString();
      try {
        if (fresh) await records.items.create(doc);
        else await records.item(docId, user.id).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        return;
      } catch (e) { if (e.code !== 412 && e.code !== 409) throw e; }
    }
  } catch (e) {
    if (log && log.warn) log.warn('noteSsspUpload: ' + (e.message || e));
  }
}

module.exports = {
  fileSentRecord, cleanRecord,
  incidentNumbers, numberIncidents, stampAllIncidentNumbers, IR_NUMBER_RE,
  SAFETY_FOLDER, jhaFileName, incidentFileName, legacyIncidentFileName, talkFileName, safetyPath, putSafetyCopy, renameIncidentCopy,
  parseSafetyName, listSafetyFolder, jobSafetyFiles, listUserArchive, userArchiveOrphans,
  SSSP_TYPE, noteSsspUpload,
};
