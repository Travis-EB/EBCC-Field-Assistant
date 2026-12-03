// POST /api/send-incident — email a submitted Incident Report PDF from the
// signed-in user's own mailbox and archive a copy for the office. Every
// incident report goes to the office safety contacts (ALWAYS_TO) plus whoever
// the user picked, and the matching report in incident_reports is stamped.
//
// Body: { subject, text, recipients[], fileName, pdf (data URI or base64),
//         summary: { reportId, date, projectCode, projectName, type }, ownerId?,
//         record? }
// record: the report as the phone holds it. The send files it on the account
// itself, so a report whose PDF went out is always on the account too — it no
// longer depends on the phone's own sync having run.
// Body { mode:'number', summary:{ reportId, date, time } } -> { ok, number }:
// the report's company-wide number (IR-26-001), asked for before the PDF is
// built so the number is printed on it.
// ownerId (ADMIN only): an admin who added to someone else's follow-up log
// re-issues that person's PDF — it is archived in the owner's folder and the
// owner's record is stamped; the email still goes from the admin's mailbox.
// Reply: { ok:true, sent:true|false, reason?, recipients, archived:bool, pdfBlob }
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { getEwtContainer, safeName } = require('../shared/blob');
const { sendGraphMail } = require('../shared/mail');
const { putSafetyCopy, incidentFileName, legacyIncidentFileName, fileSentRecord, numberIncidents } = require('../shared/safety');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Incident reports always reach the office — Travis's call (2026-10-28).
const ALWAYS_TO = ['chris@earthbasics.net', 'amber@earthbasics.net'];

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { ok: false, error: 'Not authenticated.' });

  let me;
  try {
    me = await ensureUser(principal, principal.email);
  } catch (e) {
    context.log.error('send-incident ensureUser', e);
    return json(context, 500, { ok: false, error: 'Server error.' });
  }
  if (me.role === 'disabled') return json(context, 403, { ok: false, error: 'Account disabled.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
  if (!body || typeof body !== 'object') return json(context, 400, { ok: false, error: 'Bad request.' });

  const s0 = body.summary && typeof body.summary === 'object' ? body.summary : {};
  const reportId0 = String(s0.reportId == null ? '' : s0.reportId).slice(0, 60);
  // The report's number. One registry for the whole company; never throws.
  const numberFor = async () => {
    if (!/^ir_[a-z0-9]{6,40}$/i.test(reportId0)) return '';
    const ref = { id: reportId0, date: String(s0.date || '').slice(0, 10), time: String(s0.time || '').slice(0, 5), submittedAt: new Date().toISOString() };
    try { const { records } = await getContainers(); await numberIncidents(context.log, records, [ref]); } catch (e) { context.log.warn('send-incident number: ' + (e.message || e)); }
    return ref.number || '';
  };
  if (body.mode === 'number') {
    const number = await numberFor();
    return json(context, number ? 200 : 400, number ? { ok: true, number } : { ok: false, error: 'No number available.' });
  }

  const recipients = Array.from(new Set(ALWAYS_TO.concat(
    (Array.isArray(body.recipients) ? body.recipients : []).map((r) => String(r).trim().toLowerCase())
  ))).filter((r) => EMAIL_RE.test(r)).slice(0, 22);
  const subject = String(body.subject || 'EBCC Incident Report').slice(0, 150);
  const text = String(body.text || '').slice(0, 20000);
  const fileName = String(body.fileName || 'Incident_Report.pdf').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80) || 'Incident_Report.pdf';
  let pdfB64 = String(body.pdf || '');
  if (pdfB64.startsWith('data:')) pdfB64 = pdfB64.slice(pdfB64.indexOf(',') + 1);
  if (!pdfB64 || pdfB64.length < 100) return json(context, 400, { ok: false, error: 'Missing PDF.' });
  if (pdfB64.length > 6 * 1024 * 1024) return json(context, 400, { ok: false, error: 'PDF too large.' });
  const s = body.summary && typeof body.summary === 'object' ? body.summary : {};
  const str = (v, n) => String(v == null ? '' : v).slice(0, n || 120);

  // Whose report this is. Only an admin may act on another user's, and only
  // for a report that really is on that user's account.
  let ownerId = me.id;
  const wantOwner = str(body.ownerId, 120);
  if (wantOwner && wantOwner !== me.id) {
    if (!isAdmin(me)) return json(context, 403, { ok: false, error: 'Forbidden.' });
    let found = false;
    try {
      const { records } = await getContainers();
      const od = (await records.item(wantOwner + ':incident_reports', wantOwner).read()).resource;
      found = !!(od && Array.isArray(od.data) && od.data.some((x) => x && x.id === str(s.reportId, 60)));
    } catch (e) { if (e.code !== 404) context.log.warn('send-incident owner check: ' + (e.message || e)); }
    if (!found) return json(context, 404, { ok: false, error: 'Report not found.' });
    ownerId = wantOwner;
  }

  // ---- Archive the PDF + any new photos (same private container as the other sends) ----
  const stamp = Date.now();
  const base = 'incident-' + safeName(str(s.projectCode, 30) || 'noproj') + '-' + safeName(str(s.date, 20) || 'nodate') + '-' + stamp;
  let pdfBlobPath = '';
  let container = null;
  try {
    container = await getEwtContainer();
    pdfBlobPath = ownerId + '/' + base + '.pdf';
    await container.getBlockBlobClient(pdfBlobPath).uploadData(Buffer.from(pdfB64, 'base64'), {
      blobHTTPHeaders: { blobContentType: 'application/pdf' },
    });
  } catch (e) {
    context.log.warn('send-incident blob upload failed: ' + (e.message || e));
    pdfBlobPath = '';
    container = null;
  }

  // ---- Second copy under the job: Job Books > Safety. Off-site incidents have no job. ----
  const number = await numberFor();
  let jobBookFile = '';
  try {
    const { records } = await getContainers();
    jobBookFile = await putSafetyCopy(context.log, records, str(s.projectCode, 40), incidentFileName(s.date, s.type, s.reportId, number),
      Buffer.from(pdfB64, 'base64'), legacyIncidentFileName(s.date, s.type, s.reportId));
  } catch (e) { context.log.warn('send-incident job book copy: ' + (e.message || e)); }
  // Photos: `photos` are new originals (data URIs) to archive; `photoBlobs`
  // are paths already archived by an earlier send — re-attached from the store.
  const newPhotos = [];
  (Array.isArray(body.photos) ? body.photos : []).slice(0, 12).forEach((v, i) => {
    let d = String(v || ''); let type = 'image/jpeg';
    if (d.startsWith('data:')) { const c = d.indexOf(','); type = d.slice(5, c).split(';')[0] || type; d = d.slice(c + 1); }
    if (d.length < 100 || d.length > 6 * 1024 * 1024) return;
    if (type !== 'image/png') type = 'image/jpeg';
    newPhotos.push({ b64: d, type, name: base + '-' + (i + 1) + (type === 'image/png' ? '.png' : '.jpg') });
  });
  const photoBlobs = (Array.isArray(body.photoBlobs) ? body.photoBlobs : [])
    .map((x) => String(x || '')).filter((x) => x.startsWith(ownerId + '/')).slice(0, 12)
    .map((path) => ({ path }));
  const attachments = [];
  const MAIL_B64_BUDGET = 3.6 * 1024 * 1024;
  let used = pdfB64.length;
  if (container) {
    for (const ph of newPhotos) {
      try {
        const path = ownerId + '/' + ph.name;
        await container.getBlockBlobClient(path).uploadData(Buffer.from(ph.b64, 'base64'), { blobHTTPHeaders: { blobContentType: ph.type } });
        photoBlobs.push({ path });
      } catch (e) { context.log.warn('send-incident photo upload failed: ' + (e.message || e)); }
      if (used + ph.b64.length <= MAIL_B64_BUDGET) { attachments.push({ name: 'Photo-' + (attachments.length + 1) + (ph.type === 'image/png' ? '.png' : '.jpg'), contentType: ph.type, b64: ph.b64 }); used += ph.b64.length; }
    }
    // Re-sends: pull previously archived originals back out for the email.
    for (const pb of photoBlobs) {
      if (newPhotos.some((ph) => ownerId + '/' + ph.name === pb.path)) continue;
      try {
        const bc = container.getBlockBlobClient(pb.path);
        if (!(await bc.exists())) continue;
        const b64 = (await bc.downloadToBuffer()).toString('base64');
        if (used + b64.length > MAIL_B64_BUDGET) break;
        attachments.push({ name: 'Photo-' + (attachments.length + 1) + (/\.png$/i.test(pb.path) ? '.png' : '.jpg'), contentType: /\.png$/i.test(pb.path) ? 'image/png' : 'image/jpeg', b64 });
        used += b64.length;
      } catch (e) { context.log.warn('send-incident photo fetch failed: ' + (e.message || e)); }
    }
  } else {
    // No store: still attach the new originals we were handed.
    for (const ph of newPhotos) {
      if (used + ph.b64.length > MAIL_B64_BUDGET) break;
      attachments.push({ name: 'Photo-' + (attachments.length + 1) + (ph.type === 'image/png' ? '.png' : '.jpg'), contentType: ph.type, b64: ph.b64 });
      used += ph.b64.length;
    }
  }

  // ---- Email it ----
  let mail = { ok: false, reason: 'no-recipients' };
  if (recipients.length) mail = await sendGraphMail(context, { fromEmail: me.email, subject, text, recipients, fileName, pdfB64, attachments });

  // ---- File + stamp the report on the owner's account (never blocks the reply) ----
  // The phone's copy rides along in body.record, so the report is on the
  // account even if that phone's own sync never runs.
  let onAccount = false;
  try {
    const { records } = await getContainers();
    const stored = await fileSentRecord(context.log, records, {
      ownerId, ownerEmail: ownerId === me.id ? me.email : '', type: 'incident_reports', id: str(s.reportId, 60),
      record: body.record, allowInsert: ownerId === me.id,
      stamp: (r, now) => {
        r.emailedTo = recipients;
        r.sent = !!mail.sent;
        r.sentTs = now;
        if (pdfBlobPath) r.pdfBlob = pdfBlobPath;
        if (photoBlobs.length) r.photoBlobs = photoBlobs;
        if (number) r.number = number;
      },
    });
    onAccount = !!stored;
  } catch (e) {
    context.log.error('send-incident record stamp', e);
  }

  const out = { ok: true, recipients, archived: !!pdfBlobPath, jobBook: !!jobBookFile, onAccount, number, pdfBlob: pdfBlobPath, photoBlobs, photosArchived: photoBlobs.length, photosAttached: attachments.length };
  if (mail.sent) return json(context, 200, Object.assign(out, { sent: true }));
  return json(context, 200, Object.assign(out, { sent: false, reason: mail.reason, detail: mail.detail }));
};
