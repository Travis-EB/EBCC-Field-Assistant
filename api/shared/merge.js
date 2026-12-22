// Merge rules for the per-user record docs. Used by /api/records (every push)
// and by the send functions, which file a safety record themselves.

// EWT pushes must never destroy stored PDFs. The client's copy of ewt_records
// doesn't know the blob paths /api/send-ewt writes server-side, so a blind
// upsert used to wipe them — leaving only the newest ticket with an openable
// PDF. Merge by (ticketNo, date): keep the stored pdfBlob (or inline pdf) when
// the incoming record arrives without one, and keep tickets that exist only on
// the server (written by send-ewt or another device — the app has no EWT delete).
// The same goes for who a ticket was emailed to: send-ewt writes it, the phone's copy
// never has it, so the stored list stays when the incoming record brings none.
// A ticket an admin has deleted (`removed: { at, by }`, see /api/records) stays deleted:
// the phone that made it still holds its copy and pushes it on every sync. Nothing is
// destroyed by a delete; the record and its PDF are kept so an admin can restore it.
function mergeEwtRecords(prev, next) {
  const key = (r) => ((r && r.ticketNo) || '') + '|' + ((r && r.date) || '');
  const byKey = new Map();
  prev.forEach((r) => { if (r) byKey.set(key(r), r); });
  const out = next.filter(Boolean).map((r) => {
    const old = byKey.get(key(r));
    byKey.delete(key(r));
    if (!old) return r;
    if (!r.pdfBlob && old.pdfBlob) { r.pdfBlob = old.pdfBlob; if (r.pdf) r.pdf = ''; }
    else if (!r.pdfBlob && !r.pdf && old.pdf) { r.pdf = old.pdf; }
    if (!(Array.isArray(r.emailedTo) && r.emailedTo.length) && Array.isArray(old.emailedTo) && old.emailedTo.length) r.emailedTo = old.emailedTo;
    if (old.removed && !r.removed) r.removed = old.removed;
    return r;
  });
  byKey.forEach((r) => out.push(r));
  out.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  // Size guard for the 2MB doc cap: blob-backed records don't need inline
  // copies; blob-less inline PDFs are kept newest-first within a byte budget.
  if (out.length > 100) out.splice(0, out.length - 100);
  let budget = 1500 * 1024, kept = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i];
    if (!r || !r.pdf) continue;
    if (r.pdfBlob) { r.pdf = ''; continue; }
    const len = r.pdf.length;
    if (kept >= 10 || len > 600 * 1024 || len > budget) { r.pdf = ''; }
    else { budget -= len; kept++; }
  }
  return out;
}

// EWT drafts are edited from more than one device (laptop to write, phone to
// collect the signature), so a blind upsert would let whichever device pushed
// last erase the other's drafts. Merge by draft id: newest savedAt wins, and
// a tombstone (deleted on any device) always beats a live copy so deletes
// stick everywhere. Tombstones age out after 30 days.
function mergeEwtDrafts(prev, next) {
  const byId = new Map();
  const consider = (d) => {
    if (!d || !d.id) return;
    const cur = byId.get(d.id);
    if (!cur) { byId.set(d.id, d); return; }
    if (d.tombstone && !cur.tombstone) { byId.set(d.id, d); return; }
    if (cur.tombstone && !d.tombstone) return;
    const a = String(d.savedAt || d.deletedAt || ''), b = String(cur.savedAt || cur.deletedAt || '');
    if (a > b) byId.set(d.id, d);
  };
  prev.forEach(consider);
  next.forEach(consider);
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  const out = [];
  byId.forEach((d) => {
    if (d.tombstone) { const t = Date.parse(d.deletedAt || 0); if (isFinite(t) && t < cutoff) return; }
    out.push(d);
  });
  out.sort((a, b) => String(a.savedAt || a.deletedAt || '').localeCompare(String(b.savedAt || b.deletedAt || '')));
  return out;
}

// JHAs follow the drafts flow (created on a laptop, signed on a phone), so
// pushes merge by JHA id — newest updatedAt wins — and the merged list goes
// back to the client. Size guard for the 2MB doc cap: signature images are
// stripped from the oldest JHAs first; whole oldest records only as a last
// resort.
// Recent records (last RECENT_DAYS) are sacred: a crew is signing them right
// now, and stripping their signatures looked to foremen like "it won't save".
// Older records have archived PDFs, so they give way first — signatures, then
// the records themselves.
const RECENT_DAYS = 7;
const KEEP_RECORDS = 60;
const SOFT_CAP = 1400 * 1024, HARD_CAP = 1600 * 1024;
function mergeJhaRecords(prev, next) {
  const byId = new Map();
  const consider = (j) => {
    if (!j || !j.id) return;
    const cur = byId.get(j.id);
    if (!cur || String(j.updatedAt || '') > String(cur.updatedAt || '')) byId.set(j.id, j);
  };
  prev.forEach(consider);
  next.forEach(consider);
  let out = [...byId.values()];
  out.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  if (out.length > KEEP_RECORDS) out.splice(0, out.length - KEEP_RECORDS);
  const cutoff = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString().slice(0, 10);
  const isRecent = (j) => String(j.date || '') >= cutoff;
  const stripSigs = (j) => { (j.signoffs || []).forEach((s) => { if (s && s.sig) { size -= s.sig.length; s.sig = ''; s.sigTrimmed = true; } }); };
  let size = JSON.stringify(out).length;
  // 1. signatures off old records, oldest first
  for (let i = 0; i < out.length && size > SOFT_CAP; i++) if (!isRecent(out[i])) stripSigs(out[i]);
  // 2. drop old records entirely (their PDFs are archived)
  while (size > SOFT_CAP && out.length > 1 && !isRecent(out[0])) { size -= JSON.stringify(out[0]).length; out.shift(); }
  // 3. only if the recent week alone is over the hard cap: oldest recent records lose signatures
  for (let i = 0; i < out.length && size > HARD_CAP; i++) stripSigs(out[i]);
  while (out.length > 1 && JSON.stringify(out).length > HARD_CAP) out.shift();
  return out;
}

// Incident reports. A submitted report is the record of what was known at the
// time, so once it is on the account its write-up is frozen: a later push
// cannot change the original fields. The follow-up log belongs to
// /api/incident-update — a push can neither add, alter nor drop an entry.
// (A report the account has never seen keeps whatever log it arrives with, so
// restoring from a device after a wipe does not lose history.)
const IR_FROZEN = ['projectCode', 'projectName', 'offsite', 'date', 'time', 'reporter', 'type', 'types', 'typeOther',
  'involved', 'location', 'desc', 'injury', 'action', 'witnesses', 'photos', 'createdAt', 'submittedAt'];
function cleanUpdates(list) {
  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  return (Array.isArray(list) ? list : []).filter((u) => u && u.id && u.ts && u.text).slice(0, 60)
    .map((u) => ({ id: s(u.id, 40), ts: s(u.ts, 30), by: s(u.by, 80), byEmail: s(u.byEmail, 120), text: s(u.text, 2000) }));
}
function mergeIncidentReports(prev, next) {
  const before = new Map();
  prev.forEach((r) => { if (r && r.id) before.set(r.id, r); });
  const out = mergeJhaRecords(prev, next);
  out.forEach((r) => {
    const old = before.get(r.id);
    if (!old) { if (r.updates) r.updates = cleanUpdates(r.updates); return; }
    if (old === r) return;
    IR_FROZEN.forEach((k) => { if (k in old) r[k] = old[k]; else delete r[k]; });
    if (Array.isArray(old.updates) && old.updates.length) r.updates = old.updates; else delete r.updates;
  });
  return out;
}

// The tickets people see: the ones no admin has deleted.
const liveEwt = (list) => (Array.isArray(list) ? list : []).filter((r) => r && !r.removed);

module.exports = { liveEwt, mergeEwtRecords, mergeEwtDrafts, mergeJhaRecords, mergeIncidentReports, cleanUpdates, IR_FROZEN };
