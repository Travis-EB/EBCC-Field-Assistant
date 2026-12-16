// ============================================================================
// FILES THAT GO OUT WITH AN EXTRA WORK TICKET
// ============================================================================
// A ticket's attachments are pointers to files in a job book: [{ project, folder, name }].
// (The form puts new photos in the job's Site Photos and outside files in its job book
// first, so everything a ticket carries is kept with the job.) /api/send-ewt turns them
// into mail here.
//
// Graph's simple sendMail takes about 3 MB in one message, ticket PDF included, and a
// bigger one needs a mailbox permission this app does not have. So files are attached
// while they fit, smallest first, and the rest go in the same email as download links
// that need no sign-in and stop working after LINK_DAYS.
const { BlobSASPermissions } = require('@azure/storage-blob');
const { getJobBooksContainer, safeName, safeFileName } = require('./blob');

const CAP = 20;
const LINK_DAYS = 30;
const MAIL_B64_BUDGET = 3.6 * 1024 * 1024;   // as the other sends
const b64Len = (bytes) => Math.ceil(bytes / 3) * 4;

const TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', gif: 'image/gif', webp: 'image/webp', csv: 'text/csv', txt: 'text/plain',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword' };
const typeOf = (name, stored) => TYPES[String(name).toLowerCase().split('.').pop()] || stored || 'application/octet-stream';

// What the form sent -> clean pointers, each once.
function cleanAttachments(list) {
  const out = [], seen = new Set();
  (Array.isArray(list) ? list : []).forEach((f) => {
    if (!f || typeof f !== 'object') return;
    const p = { project: safeName(f.project), folder: safeFileName(f.folder), name: safeFileName(f.name) };
    const key = (p.project + '/' + p.folder + '/' + p.name).toLowerCase();
    if (!p.project || !p.name || seen.has(key) || out.length >= CAP) return;
    seen.add(key); out.push(p);
  });
  return out;
}

// Reads them for a message whose PDF already takes `used` base64 characters.
// -> { files: [{ name, contentType, b64 }], links: [{ name, url }], missing: [names] }
// Throws when storage cannot be read.
async function loadAttachments(list, used) {
  const out = { files: [], links: [], missing: [] };
  if (!list.length) return out;
  const container = await getJobBooksContainer();
  const all = [];
  for (const f of list) {
    const client = container.getBlockBlobClient(f.project + '/' + (f.folder ? f.folder + '/' : '') + f.name);
    if (!(await client.exists())) { out.missing.push(f.name); continue; }
    const props = await client.getProperties();
    all.push({ name: f.name, client, size: props.contentLength || 0, type: typeOf(f.name, props.contentType) });
  }
  if (out.missing.length) return out;
  let total = used;
  all.slice().sort((a, b) => a.size - b.size).forEach((f) => { if (total + b64Len(f.size) <= MAIL_B64_BUDGET) { total += b64Len(f.size); f.fits = true; } });
  for (const f of all) {
    if (f.fits) out.files.push({ name: f.name, contentType: f.type, b64: (await f.client.downloadToBuffer()).toString('base64') });
    else out.links.push({ name: f.name, url: await f.client.generateSasUrl({ permissions: BlobSASPermissions.parse('r'), expiresOn: new Date(Date.now() + LINK_DAYS * 86400000), contentType: f.type, contentDisposition: 'attachment; filename="' + f.name.replace(/["\\]/g, '') + '"' }) });
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// The email's body with the attachments listed: { text } or, with links in it, { html }.
function bodyWith(text, got) {
  if (!got.files.length && !got.links.length) return { text };
  const listed = text + '\n' + ['', 'ATTACHMENTS'].concat(got.files.map((f) => '  - ' + f.name)).join('\n');
  if (!got.links.length) return { text: listed };
  const br = (s) => esc(s).replace(/ {2}/g, '&nbsp; ').replace(/\r?\n/g, '<br>');
  return { html: '<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">' + br(listed) +
    got.links.map((l) => '<br>&nbsp; - <a href="' + esc(l.url) + '">' + esc(l.name) + '</a> (too big to attach: tap to download)').join('') +
    '<br><br>Download links work for ' + LINK_DAYS + ' days.</div>' };
}

module.exports = { CAP, LINK_DAYS, cleanAttachments, loadAttachments, bodyWith };
