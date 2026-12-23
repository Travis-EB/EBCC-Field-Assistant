// ============================================================================
// MACHINE HOURS FROM CLUE, for the CEO Dashboard's Equipment and Maintenance areas.
// ============================================================================
// Travis, 2026-12-22: a machine's hours come from Clue's daily feed (the accounting
// system only gets hours once a month, as charges to jobs), and the state a machine
// is in is its division in Clue. A machine Clue sends no hours for falls back on the
// accounting system's hours; shared/dashboard.js does that part.
//
// CLUE IS ONLY READ (shared/clueApi.js): two lists, both GET.
//   assets              every machine: its name, serial number and division
//   dailycalculations   one record a machine a day: operatingHours, idleHours
//                       (at most 90 days a request; docs: /v1/swagger-ui)
//
// The machines are the accounting system's owned heavy fleet (facts.eqU). Each is
// matched to one Clue asset: by its unit number (Clue's name is the number, or starts
// with it: "657-0134", "657-0134 CAT 657G", "657 0134 SCRAPER"), then by serial number.
// Nothing is asked of Clue about any other asset.
//
// What is kept (document 'dashboard-hours', one for the company):
//   { at, day, hist, units: [{ unit, id, name, div, s, conn, last, h90:[op, idle], m:{ 'YYYY-MM':[op, idle] } }], unmatched:[unit], error, tried }
//     day   the day the hours are read through          last  the last day the machine ran, within 90 days
//     h90   the 90 days ending that day                 m     month by month, back to the same month a year earlier
//     hist  the earliest month that is complete. The year is read a piece at a time (a request
//           takes a few seconds and this server has 45): refreshHours answers { more: true }
//           until it reaches back 12 months, and is simply called again.
// A read that fails changes nothing but `error` and `tried`: yesterday's hours stay.
const { readAll } = require('./clueApi');
const { stateOf } = require('./clue');
const D = require('./dashboard');

const WINDOW = 90;        // the most days Clue answers for in one request
const BUDGET_MS = 15000;  // how long one call keeps starting new requests (each can take a while, and the platform stops a call at 45 s)
const STALE_HOURS = 6;    // how old the hours may be before the dashboard reads them again

const flat = (v) => String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '');
const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const hrs = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const round = (v) => Math.round(v * 10) / 10;
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const lastDay = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10);
const monthsFrom = (a, b) => { const out = []; for (let m = a; m <= b; m = D.addMonths(m, 1)) out.push(m); return out; };

// Which Clue asset is each of the accounting system's machines?
// -> { matched: [{ unit, asset }], missed: [unit] }
function matchUnits(eqU, assets) {
  const byName = new Map(), byFirst = new Map(), bySerial = new Map(), names = [];
  // two assets with one name (Clue keeps a merged double): the one that is connected wins
  const put = (map, key, a) => { const was = map.get(key); if (key && (!was || (/not connected/i.test(was.connectivity || '') && !/not connected/i.test(a.connectivity || '')))) map.set(key, a); };
  (assets || []).forEach((a) => {
    if (!a || a.idEquipment == null || /^do not use\b/i.test(String(a.name || '').trim())) return;
    put(byName, flat(a.name), a);
    put(byFirst, flat(String(a.name || '').trim().split(/\s+/)[0]), a);
    names.push([flat(a.name), a]);
    if (flat(a.serialNumber).length >= 5) put(bySerial, flat(a.serialNumber), a);
  });
  const matched = [], missed = [];
  (eqU || []).forEach((u) => {
    const code = flat(u.unit), serial = flat(u.serial);
    // the number run together with what follows it ("657 0134 SCRAPER"): only when exactly one name begins with it, and the
    // number does not simply go on (657-013 is not 657-0134)
    const begins = code.length >= 5 ? names.filter(([n]) => n.length > code.length && n.startsWith(code) && !/^[0-9]/.test(n.slice(code.length))) : [];
    const asset = (code && (byName.get(code) || byFirst.get(code))) || (begins.length === 1 ? begins[0][1] : null) || (serial.length >= 5 ? bySerial.get(serial) : null);
    if (asset) matched.push({ unit: u.unit, asset }); else missed.push(u.unit);
  });
  return { matched, missed };
}

// Clue's daily records for these assets between two days -> { rows: [{ id, date, op, idle }] } or { error }
async function readDays(read, ids, from, to) {
  const got = await read('hours', (r) => (r && r.idEquipment != null && r.date ? r.idEquipment + '|' + String(r.date).slice(0, 10) : null), 'machine hours', 1000, { id_equipment: ids.join(','), start_date: from, end_date: to });
  if (got.error) return { error: got.error };
  return { rows: got.rows.filter(Boolean).map((r) => ({ id: String(r.idEquipment), date: String(r.date).slice(0, 10), op: hrs(r.operatingHours), idle: hrs(r.idleHours) })).filter((r) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(r.date) && r.date >= from && r.date <= to) };
}

const readDoc = async (records, id) => { try { return (await records.item(id, D.DOC_PK).read()).resource || null; } catch (e) { if (e.code !== 404) throw e; return null; } };

// Reads the hours again and saves them. day = today at the office ('YYYY-MM-DD').
// -> { ok: true, more, machines, unmatched } or { ok: false, error }
// opts.read stands in for clueApi.readAll in the tests; opts.clock for Date.now.
async function refreshHours(records, day, opts) {
  const o = opts || {}, read = o.read || readAll, clock = o.clock || Date.now, started = clock(), now = new Date(clock()).toISOString();
  const old = await readDoc(records, D.HOURS_ID);
  const fail = async (error) => {
    await records.items.upsert(Object.assign({ id: D.HOURS_ID, ownerId: D.DOC_PK, type: 'dashboard_hours', units: [], unmatched: [] }, old || {}, { error, tried: now }));
    return { ok: false, error };
  };
  const facts = await readDoc(records, D.DOC_ID), eqU = (facts && facts.facts && facts.facts.eqU) || [];
  if (!eqU.length) return { ok: false, error: 'The figures from Vista do not list the machines one by one yet. Tap Update now, then open the dashboard again.' };
  const assets = await read('equipment', 'idEquipment', 'equipment', 500);
  if (assets.error) return fail(assets.error);
  const { matched, missed } = matchUnits(eqU, assets.rows);
  const ids = matched.map((x) => String(x.asset.idEquipment)), cur = day.slice(0, 7), want = D.addMonths(cur, -12);
  const was = new Map(((old && old.units) || []).map((u) => [u.unit, u]));
  // The last 90 days: the 90-day figures, and every month that lies wholly inside them.
  const from = addDays(day, 1 - WINDOW), full0 = from.slice(8) === '01' ? from.slice(0, 7) : D.addMonths(from.slice(0, 7), 1);
  const recent = ids.length ? await readDays(read, ids, from, day) : { rows: [] };
  if (recent.error) return fail(recent.error);
  const byId = new Map(); ids.forEach((id) => byId.set(id, { m: {}, h90: [0, 0], last: '' }));
  const add = (rows, months) => {
    ids.forEach((id) => months.forEach((m) => { byId.get(id).m[m] = [0, 0]; }));
    rows.forEach((r) => { const u = byId.get(r.id), m = r.date.slice(0, 7); if (u && u.m[m]) { u.m[m][0] += r.op; u.m[m][1] += r.idle; } });
  };
  add(recent.rows, monthsFrom(full0, cur));
  recent.rows.forEach((r) => { const u = byId.get(r.id); if (!u) return; u.h90[0] += r.op; u.h90[1] += r.idle; if (r.op > 0 && r.date > u.last) u.last = r.date; });
  // Older months: what was read before stands, as long as it joins up with this read. The rest of the
  // year is read two calendar months at a time, newest first, while there is time left in this call.
  const joins = !!(old && old.hist && old.day && String(old.day).slice(0, 7) >= full0);
  let hist = joins && old.hist < full0 ? old.hist : full0;
  while (ids.length && hist > want && clock() - started < BUDGET_MS) {
    const b = D.addMonths(hist, -1), a = D.addMonths(hist, -2) < want ? want : D.addMonths(hist, -2);
    const past = await readDays(read, ids, a + '-01', lastDay(b));
    if (past.error) break;   // the months read so far are kept; the next call goes on from there
    add(past.rows, monthsFrom(a, b));
    past.rows.forEach((r) => { const u = byId.get(r.id); if (u && r.op > 0 && r.date > u.last) u.last = r.date; });   // for a machine that has stood for more than 90 days
    hist = a;
  }
  const units = matched.map((x) => {
    const u = byId.get(String(x.asset.idEquipment)), before = was.get(x.unit), m = {};
    monthsFrom(want, cur).forEach((k) => { const v = u.m[k] || (joins && before && before.m && before.m[k]) || null; if (v) m[k] = [round(hrs(v[0])), round(hrs(v[1]))]; });
    return { unit: x.unit, id: String(x.asset.idEquipment), name: text(x.asset.name, 80), div: text(x.asset.suborganization, 60), s: stateOf(x.asset.suborganization), conn: text(x.asset.connectivity, 30),
      last: u.last || (before && before.last && before.last >= addDays(day, -400) ? before.last : ''), h90: [round(u.h90[0]), round(u.h90[1])], m };
  });
  await records.items.upsert({ id: D.HOURS_ID, ownerId: D.DOC_PK, type: 'dashboard_hours', v: 1, at: now, day, hist, units, unmatched: missed, error: '', tried: now });
  return { ok: true, more: ids.length > 0 && hist > want, machines: units.length, unmatched: missed.length };
}

// What the dashboard says about the hours it has: { at, day, stale, more, error } or null before the first read.
function hoursNote(doc, day, nowMs) {
  if (!doc) return { at: '', day: '', stale: true, more: false, error: '' };
  const want = D.addMonths(String(day).slice(0, 7), -12), age = doc.at ? nowMs - Date.parse(doc.at) : Infinity;
  // a read that just failed is not tried again on every visit: once an hour
  const waiting = doc.error && doc.tried && nowMs - Date.parse(doc.tried) < 3600000;
  return { at: String(doc.at || ''), day: String(doc.day || ''), stale: !waiting && (!(age < STALE_HOURS * 3600000) || doc.day !== day), more: !waiting && !!doc.at && String(doc.hist || '9999-12') > want, error: String(doc.error || '').slice(0, 300) };
}

module.exports = { matchUnits, refreshHours, hoursNote, readDoc, WINDOW, STALE_HOURS };
