// /api/project-photos — what the app knows about a job's site photos beyond the
// image files themselves: when each was taken, where it sits on the job map, its
// caption, and the daily notes written alongside the photos.
//
// The photos are files in the job book's Site Photos folder (/api/project-files).
// This is one shared doc per job in the records container (id 'photos:<code>',
// ownerId '__shared__'):
//   items: { '<file name>': { takenAt, takenSrc, lat, lng, pin, note, orig, by, at } }
//     takenAt  'YYYY-MM-DDTHH:mm:ss' local time at the camera — the time stamped on the image
//     takenSrc 'exif' (read from the photo) | 'upload' (the photo had none: when it was added)
//     lat/lng  where it sits on the job map; pin 'gps' (from the photo) | 'placed' (by hand)
//     orig     the name of the untouched original file kept beside the stamped copy
//   days:  { 'YYYY-MM-DD': { '<user id>': { name, text, at } } }
//     the journal: one entry per person per day ("What did you see today?")
//
// GET  ?code=            -> { log: { items, days } }
// POST { code, mode, … } -> { ok, log }      any signed-in user, except `remove`:
//   add     { photo: { name, takenAt, takenSrc, lat?, lng?, orig? } }   a photo was just uploaded
//   setPin  { name, lat, lng }   place or move its pin (lat: null takes it off the map)
//   setNote { name, note }       its caption
//   setDay  { day, text }        the signed-in user's own journal entry for that day ('' removes it)
//   remove  { name }             admin only — the photo was deleted
const { getContainers, getPrincipal, ensureUser, isAdmin, json } = require('../shared/auth');
const { readDoc, findProject } = require('../shared/projects');
const { safeName, safeFileName } = require('../shared/blob');

const DOC_PK = '__shared__';
const CAP = { items: 5000, note: 500, day: 4000, bytes: 1.5 * 1024 * 1024 };
const DAY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const TAKEN_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?$/;

const docId = (code) => 'photos:' + safeName(String(code).toLowerCase());
const emptyLog = (code) => ({ id: docId(code), ownerId: DOC_PK, type: 'project_photos', code, items: {}, days: {}, updatedAt: '' });
const publicLog = (doc) => ({ items: (doc && doc.items) || {}, days: (doc && doc.days) || {}, updatedAt: (doc && doc.updatedAt) || '' });
const who = (me) => ({ email: me.email, name: me.name || me.email });
const num = (v, lo, hi) => { const n = typeof v === 'number' ? v : parseFloat(v); return isFinite(n) && n >= lo && n <= hi ? Math.round(n * 1e7) / 1e7 : null; };
// A point, or null. (0, 0) is what a camera with no fix writes — not a place on a job.
function point(lat, lng) {
  const a = num(lat, -90, 90), b = num(lng, -180, 180);
  return a == null || b == null || (a === 0 && b === 0) ? null : { lat: a, lng: b };
}

// Returns { error, status } on a bad request, otherwise {}.
function apply(doc, body, me, now, admin) {
  const mode = String(body.mode || '');
  if (mode === 'setDay') {
    const day = String(body.day || '');
    if (!DAY_RE.test(day)) return { error: 'Bad date.', status: 400 };
    const text = String(body.text == null ? '' : body.text).trim().slice(0, CAP.day);
    const mine = doc.days[day] && typeof doc.days[day] === 'object' ? doc.days[day] : {};
    if (text) mine[me.id] = { name: me.name || me.email, text, at: now };
    else delete mine[me.id];
    if (Object.keys(mine).length) doc.days[day] = mine; else delete doc.days[day];
    return {};
  }
  const name = safeFileName(mode === 'add' ? (body.photo && body.photo.name) : body.name);
  if (!name) return { error: 'name required.', status: 400 };
  if (mode === 'remove') {
    if (!admin) return { error: 'Admin only.', status: 403 };
    delete doc.items[name];
    return {};
  }
  let it = doc.items[name];
  if (!it) {
    if (Object.keys(doc.items).length >= CAP.items) return { error: 'This job has too many photo records.', status: 409 };
    it = doc.items[name] = { by: who(me), at: now };   // a photo from before pins and captions gets its record on first use
  }
  if (mode === 'add') {
    const p = body.photo;
    const takenAt = String(p.takenAt || '');
    if (!TAKEN_RE.test(takenAt)) return { error: 'Bad capture time.', status: 400 };
    it.takenAt = takenAt;
    it.takenSrc = p.takenSrc === 'exif' ? 'exif' : 'upload';
    const pt = point(p.lat, p.lng);
    if (pt) { it.lat = pt.lat; it.lng = pt.lng; it.pin = 'gps'; }
    const orig = safeFileName(p.orig || '');
    if (orig) it.orig = orig;
    it.by = who(me); it.at = now;
    return {};
  }
  if (mode === 'setPin') {
    if (body.lat == null) { delete it.lat; delete it.lng; delete it.pin; delete it.pinBy; return {}; }
    const pt = point(body.lat, body.lng);
    if (!pt) return { error: 'That is not a place on the map.', status: 400 };
    it.lat = pt.lat; it.lng = pt.lng; it.pin = 'placed'; it.pinBy = who(me).name; it.pinAt = now;
    return {};
  }
  if (mode === 'setNote') {
    const note = String(body.note == null ? '' : body.note).replace(/\s+/g, ' ').trim().slice(0, CAP.note);
    if (note) { it.note = note; it.noteBy = who(me).name; } else { delete it.note; delete it.noteBy; }
    return {};
  }
  return { error: 'Unknown mode.', status: 400 };
}

module.exports = async function (context, req) {
  const principal = getPrincipal(req);
  if (!principal) return json(context, 401, { error: 'Not authenticated.' });
  let me;
  try { me = await ensureUser(principal, principal.email); }
  catch (e) { context.log.error('project-photos ensureUser', e); return json(context, 500, { error: 'Server error.' }); }
  if (me.role === 'disabled') return json(context, 403, { error: 'Account disabled.' });

  const method = (req.method || 'GET').toUpperCase();
  const { records } = await getContainers();
  const read = async (code) => { try { return (await records.item(docId(code), DOC_PK).read()).resource || null; } catch (e) { if (e.code !== 404) throw e; return null; } };

  try {
    if (method === 'GET') {
      const code = String((req.query && req.query.code) || '').trim();
      if (!code) return json(context, 400, { error: 'code required.' });
      const p = findProject(await readDoc(records), code);
      if (!p) return json(context, 404, { error: 'Project not found.' });
      return json(context, 200, { log: publicLog(await read(p.code)) });
    }
    if (method !== 'POST') return json(context, 405, { error: 'Method not allowed.' });

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = null; } }
    if (!body || typeof body !== 'object') return json(context, 400, { error: 'Bad request.' });
    const code = String(body.code || '').trim();
    if (!code) return json(context, 400, { error: 'code required.' });
    if (body.mode === 'add' && (!body.photo || typeof body.photo !== 'object')) return json(context, 400, { error: 'photo required.' });
    const p = findProject(await readDoc(records), code);
    if (!p) return json(context, 404, { error: 'Project not found.' });

    for (let attempt = 0; attempt < 5; attempt++) {
      let doc = await read(p.code);
      const fresh = !doc;
      if (fresh) doc = emptyLog(p.code);
      if (!doc.items || typeof doc.items !== 'object') doc.items = {};
      if (!doc.days || typeof doc.days !== 'object') doc.days = {};
      const now = new Date().toISOString();
      const res = apply(doc, body, me, now, isAdmin(me));
      if (res.error) return json(context, res.status || 400, { error: res.error });
      doc.updatedAt = now;
      if (JSON.stringify(doc).length > CAP.bytes) return json(context, 409, { error: 'This job\'s photo notes are full — shorten some of the older daily notes.' });
      try {
        if (fresh) await records.items.create(doc);
        else await records.item(doc.id, DOC_PK).replace(doc, { accessCondition: { type: 'IfMatch', condition: doc._etag } });
        return json(context, 200, { ok: true, log: publicLog(doc) });
      } catch (e) {
        if (e.code !== 412 && e.code !== 409) throw e;   // raced another writer — retry
      }
    }
    return json(context, 503, { error: 'Busy — try again.' });
  } catch (e) {
    context.log.error('project-photos', e);
    return json(context, 500, { error: 'Server error.' });
  }
};
