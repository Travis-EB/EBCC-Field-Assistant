// Machine hours from Clue for the CEO Dashboard (api/shared/dashboardHours.js), and "Update now"
// (/api/dashboard { mode: 'refresh' | 'hours' }). Clue is stood in for: nothing here reaches it.
// Every machine and figure is made up.
// Run: node dev/api-tests/dashboard-hours.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const sample = require('../dashboard/sample-facts');
const D = require(path.join(apiDir, 'shared', 'dashboard'));
const H = require(path.join(apiDir, 'shared', 'dashboardHours'));
const boss = { id: 'u-boss', email: 'ceo@example.com', name: 'Chris Exec', role: 'executive' };
const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const DAY = '2026-12-21';
const days = (a, b) => { const out = []; for (let t = Date.parse(a + 'T00:00:00Z'); t <= Date.parse(b + 'T00:00:00Z'); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10)); return out; };
const stored = async () => (await h.records.item('dashboard-hours', '__shared__').read()).resource;
const putFacts = (facts) => h.records.items.upsert(D.factsDoc(null, D.cleanFacts(facts).facts, 'test', '2026-12-21T09:00:00Z', true));

// Clue, stood in for. Four of the sample fleet are in it under different spellings; every machine that
// reports runs 2 hours a day and idles half an hour, except on the days listed in `off`.
const ASSETS = [
  { idEquipment: 11, name: '657-9001', serialNumber: 'X1', suborganization: 'Texas', connectivity: 'Telematics' },
  { idEquipment: 12, name: '657 9002 CAT 657G', serialNumber: '', suborganization: 'TX - North', connectivity: 'Telematics' },          // the number first, then words
  { idEquipment: 13, name: 'CAT 657G SCRAPER', serialNumber: 'sn-70002', suborganization: 'California', connectivity: 'GPS Tracker' },   // only the serial number matches (657-9003)
  { idEquipment: 14, name: '772-9004', serialNumber: '', suborganization: '', connectivity: 'Not Connected' },                          // a double that is not connected…
  { idEquipment: 15, name: '772-9004', serialNumber: '', suborganization: 'California', connectivity: 'Telematics' },                   // …loses to the one that is
  { idEquipment: 16, name: 'DO NOT USE 657-9005', serialNumber: 'SN70004', suborganization: 'Texas', connectivity: 'Telematics' },
  { idEquipment: 17, name: 'F-150 PICKUP', serialNumber: 'ZZZZZ', suborganization: 'Texas', connectivity: 'Telematics' },
];
function clue(opts) {
  const o = opts || {}, asked = [];
  const read = async (list, key, what, size, filter) => {
    asked.push({ list, filter: filter || null });
    if (o.fail === list) return { error: 'The database is busy. Try again in a minute.' };
    if (list === 'equipment') return { rows: ASSETS };
    const ids = String(filter.id_equipment).split(','), rows = [];
    days(filter.start_date, filter.end_date).forEach((date) => ids.forEach((id) => {
      if (id === '15' && date >= '2026-11-01') return;   // 772-9004 stopped at the end of October
      if ((o.off || []).includes(date)) return;
      rows.push({ idEquipment: +id, assetName: 'x', date, operatingHours: 2, idleHours: 0.5, multiDays: false });
    }));
    rows.push({ idEquipment: 999, date: filter.start_date, operatingHours: 50 }, { idEquipment: +ids[0], operatingHours: 50 }, null);   // a stranger, and a record with no date
    return { rows: rows.filter((r) => r && key(r) != null) };   // as the real reader does: a record with no key is dropped
  };
  return { read, asked };
}

(async () => {
  await ok('each machine is matched to one asset: by unit number, then by serial number', () => {
    const { matched, missed } = H.matchUnits(sample().eqU, ASSETS);
    assert.deepStrictEqual(matched.map((x) => [x.unit, x.asset.idEquipment]), [['657-9001', 11], ['657-9002', 12], ['657-9003', 13], ['772-9004', 15]]);
    assert.deepStrictEqual(missed, ['657-9004', '657-9005', '657-9006', '657-9007', '772-9008', 'D8-9010', 'D8-9011'], 'an asset marked DO NOT USE is never matched');
    assert.deepStrictEqual(H.matchUnits([], ASSETS), { matched: [], missed: [] }); assert.deepStrictEqual(H.matchUnits(sample().eqU, null).matched, []);
  });
  await ok('the first read brings the last 90 days and the year behind them, and asks Clue for nothing but those machines', async () => {
    await putFacts(sample());
    const c = clue(), out = await H.refreshHours(h.records, DAY, { read: c.read, clock: () => 0 });
    assert.deepStrictEqual(out, { ok: true, more: false, machines: 4, unmatched: 7 });
    assert.deepStrictEqual(c.asked.map((a) => a.list), ['equipment', 'hours', 'hours', 'hours', 'hours', 'hours', 'hours']);
    const wins = c.asked.slice(1).map((a) => a.filter);
    assert.ok(wins.every((w) => w.id_equipment === '11,12,13,15'), 'only the matched machines');
    assert.deepStrictEqual(wins.map((w) => [w.start_date, w.end_date]), [['2026-09-23', '2026-12-21'], ['2026-08-01', '2026-09-30'], ['2026-06-01', '2026-07-31'], ['2026-04-01', '2026-05-31'], ['2026-02-01', '2026-03-31'], ['2025-12-01', '2026-01-31']]);
    assert.ok(wins.every((w) => days(w.start_date, w.end_date).length <= H.WINDOW), 'never more than 90 days a request');
    const d = await stored(), u = (unit) => d.units.find((x) => x.unit === unit);
    assert.deepStrictEqual([d.id, d.ownerId, d.type, d.day, d.hist, d.error, d.unmatched.length], ['dashboard-hours', '__shared__', 'dashboard_hours', DAY, '2025-12', '', 7]);
    assert.deepStrictEqual(Object.keys(u('657-9001').m), ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    assert.deepStrictEqual([u('657-9001').m['2026-02'], u('657-9001').m['2026-10'], u('657-9001').m['2026-12'], u('657-9001').h90, u('657-9001').last], [[56, 14], [62, 15.5], [42, 10.5], [180, 45], DAY]);
    assert.deepStrictEqual([u('657-9001').s, u('657-9002').s, u('657-9003').s, u('657-9003').div, u('772-9004').id], ['TX', 'TX', 'CA', 'California', '15'], 'the state is the division');
    // the machine that stopped in October: its months since are zero, and its last day is still known
    assert.deepStrictEqual([u('772-9004').m['2026-10'], u('772-9004').m['2026-11'], u('772-9004').m['2026-12'], u('772-9004').h90, u('772-9004').last], [[62, 15.5], [0, 0], [0, 0], [78, 19.5], '2026-10-31']);
    assert.ok(!JSON.stringify(d).includes('999') && !JSON.stringify(d).includes('F-150'), 'nothing about any other asset is kept');
  });
  await ok('the dashboard then counts those machines on Clue\'s hours, in the state of their division', async () => {
    const v = D.buildView(D.cleanFacts(sample()).facts, 'ALL', [], DAY, null, await stored()), e = v.areas.find((a) => a.key === 'equipment'), m = (l) => e.metrics.find((x) => x.label.indexOf(l) === 0);
    assert.strictEqual(m('Machines sending hours').value, '4 of 11');
    // September to November: three machines run 2 hours a day (182 each), the one that stopped 122; the other machines are on accounting hours
    assert.strictEqual(m('Machine hours, last 3 months').value, 3 * 182 + 122 + 3 * (125 + 120 + 110));
    const ca = D.buildView(D.cleanFacts(sample()).facts, 'CA', [], DAY, null, await stored()).areas.find((a) => a.key === 'equipment');
    assert.deepStrictEqual(ca.metrics.find((x) => x.label === 'Owned heavy machines').value, 2);
  });
  await ok('a later read asks for the last 90 days only, and keeps the older months it already has', async () => {
    const c = clue({ off: ['2026-12-21'] }), out = await H.refreshHours(h.records, '2026-12-22', { read: c.read, clock: () => 0 });
    assert.deepStrictEqual([out.ok, out.more, c.asked.length], [true, false, 2]);
    assert.deepStrictEqual([c.asked[1].filter.start_date, c.asked[1].filter.end_date], ['2026-09-24', '2026-12-22']);
    const d = await stored(), u = d.units.find((x) => x.unit === '657-9001');
    assert.deepStrictEqual([d.day, d.hist, u.m['2026-02'], u.m['2026-12'], u.h90, u.last], ['2026-12-22', '2025-12', [56, 14], [42, 10.5], [178, 44.5], '2026-12-22'], 'a day Clue has nothing for is simply not counted');
  });
  await ok('the year is read a piece at a time when Clue is slow: each call goes on from where the last one stopped', async () => {
    await h.records.item('dashboard-hours', '__shared__').delete();
    let t = 0; const slow = () => (t += 6000);   // every look at the clock is 6 seconds later
    const first = clue(), a = await H.refreshHours(h.records, DAY, { read: first.read, clock: slow });
    assert.strictEqual(a.more, true); assert.ok(first.asked.length < 7);
    assert.ok((await stored()).hist > '2025-12');
    let calls = 1, out = a, c;
    while (out.more && calls < 8) { t = 0; c = clue(); out = await H.refreshHours(h.records, DAY, { read: c.read, clock: slow }); calls++; }
    assert.ok(out.ok && !out.more && calls > 1 && calls < 8);
    const u = (await stored()).units.find((x) => x.unit === '657-9001');
    assert.deepStrictEqual([(await stored()).hist, Object.keys(u.m).length, u.m['2025-12'], u.m['2026-06']], ['2025-12', 13, [62, 15.5], [60, 15]], 'and ends with the whole year');
    assert.ok(c.asked.slice(1).every((x) => x.filter.start_date >= '2025-12-01'));
    // hours last read months ago do not join up with today's: the year is read again
    const old = await stored(); old.day = '2026-08-10'; await h.records.items.upsert(old);
    const again = clue(); await H.refreshHours(h.records, DAY, { read: again.read, clock: () => 0 });
    assert.strictEqual(again.asked.length, 7);
  });
  await ok('a read that fails keeps the hours it had and says why; one with nothing to match asks Clue for no hours', async () => {
    const before = await stored();
    const out = await H.refreshHours(h.records, DAY, { read: clue({ fail: 'hours' }).read, clock: () => 5 });
    assert.deepStrictEqual(out, { ok: false, error: 'The database is busy. Try again in a minute.' });
    const d = await stored();
    assert.deepStrictEqual([d.units, d.at, d.day, d.hist, d.error, d.tried], [before.units, before.at, before.day, before.hist, 'The database is busy. Try again in a minute.', new Date(5).toISOString()]);
    assert.strictEqual((await H.refreshHours(h.records, DAY, { read: clue({ fail: 'equipment' }).read, clock: () => 5 })).ok, false);
    // figures from before machines came one by one: nothing to match, and nothing is written
    const f = sample(); delete f.eqU; await putFacts(f);
    const c = clue(), none = await H.refreshHours(h.records, DAY, { read: c.read, clock: () => 9 });
    assert.ok(!none.ok && /Tap Update now/.test(none.error)); assert.strictEqual(c.asked.length, 0); assert.strictEqual((await stored()).tried, new Date(5).toISOString());
    // no machine of the fleet in Clue at all: the assets are read, no hours are asked for
    await putFacts(Object.assign(sample(), { eqU: [{ unit: 'ZZ-1', name: 'UNKNOWN', cat: '500', serial: '', labor: 0, parts: 0, outside: 0, h90: 0, h365: 0, m: [] }] }));
    const lone = clue(), r = await H.refreshHours(h.records, DAY, { read: lone.read, clock: () => 9 });
    assert.deepStrictEqual([r, lone.asked.map((x) => x.list)], [{ ok: true, more: false, machines: 0, unmatched: 1 }, ['equipment']]);
    await putFacts(sample());
  });
  await ok('the dashboard knows when its hours are old: after 6 hours, on a new day, while the year is still being read', () => {
    const at = '2026-12-21T15:00:00.000Z', now = Date.parse(at), doc = { at, day: DAY, hist: '2025-12', error: '' };
    assert.deepStrictEqual(H.hoursNote(null, DAY, now), { at: '', day: '', stale: true, more: false, error: '' });
    assert.deepStrictEqual(H.hoursNote(doc, DAY, now + 3600000), { at, day: DAY, stale: false, more: false, error: '' });
    assert.strictEqual(H.hoursNote(doc, DAY, now + 7 * 3600000).stale, true); assert.strictEqual(H.hoursNote(doc, '2026-12-22', now + 3600000).stale, true);
    assert.strictEqual(H.hoursNote(Object.assign({}, doc, { hist: '2026-08' }), DAY, now + 60000).more, true);
    // a read that just failed is left alone for an hour, so every visit does not try again
    const bad = Object.assign({}, doc, { at: '2026-12-20T15:00:00.000Z', error: 'The database is busy.', tried: at });
    assert.deepStrictEqual([H.hoursNote(bad, DAY, now + 600000).stale, H.hoursNote(bad, DAY, now + 600000).error, H.hoursNote(bad, DAY, now + 2 * 3600000).stale], [false, 'The database is busy.', true]);
  });
  await ok('"Update now": an executive asks once, the dashboard says it is waiting, and the next update answers it', async () => {
    assert.strictEqual((await h.call('dashboard', admin, { method: 'POST', body: { mode: 'refresh' } })).status, 403);
    const before = (await h.call('dashboard', boss, { method: 'GET' })).body;
    assert.deepStrictEqual([before.asked, before.canUpdate, before.canLoad], [null, true, undefined], 'no button to load a file any more');
    const a = await h.call('dashboard', boss, { method: 'POST', body: { mode: 'refresh' } });
    assert.deepStrictEqual([a.status, a.body.ok, a.body.already], [200, true, undefined]);
    const ask = (await h.records.item('dashboard-refresh-ask', '__shared__').read()).resource;
    assert.deepStrictEqual([ask.type, ask.by, ask.at], ['dashboard_refresh_ask', 'Chris Exec', a.body.at]);
    const b = await h.call('dashboard', boss, { method: 'POST', body: { mode: 'refresh' } });
    assert.deepStrictEqual([b.body.already, b.body.at], [true, a.body.at], 'a second tap while it waits changes nothing');
    assert.deepStrictEqual((await h.call('dashboard', boss, { method: 'GET' })).body.asked, { at: a.body.at, by: 'Chris Exec' });
    // the update runs (nightly/): its note is newer than the ask
    await h.records.items.upsert({ id: 'dashboard-refresh', ownerId: '__shared__', type: 'dashboard_refresh', at: new Date(Date.now() + 1000).toISOString(), ok: true, error: '', asOf: DAY });
    assert.strictEqual((await h.call('dashboard', boss, { method: 'GET' })).body.asked, null);
    // an ask nothing ever answered stops showing after 20 minutes, and can be made again
    await h.records.items.upsert(D.askDoc('Chris Exec', new Date(Date.now() - 25 * 60000).toISOString())); await h.records.item('dashboard-refresh', '__shared__').delete();
    assert.strictEqual((await h.call('dashboard', boss, { method: 'GET' })).body.asked, null);
    assert.strictEqual((await h.call('dashboard', boss, { method: 'POST', body: { mode: 'refresh' } })).body.already, undefined);
    assert.deepStrictEqual([D.asking(null, null, new Date().toISOString()), D.asking({ at: '' }, null, new Date().toISOString())], [false, false]);
  });
  await ok('the hours are read through the dashboard, by an executive only, and a failure is said plainly', async () => {
    assert.strictEqual((await h.call('dashboard', admin, { method: 'POST', body: { mode: 'hours' } })).status, 403);
    // here Clue is not set up at all (no token in this test): the read fails without leaving the machine
    const r = await h.call('dashboard', boss, { method: 'POST', body: { mode: 'hours' } });
    assert.deepStrictEqual([r.status, r.body.ok], [200, false]); assert.ok(/not set up/.test(r.body.error));
    const v = (await h.call('dashboard', boss, { method: 'GET' })).body;
    assert.ok(/not set up/.test(v.hours.error) && v.hours.stale === false, 'and it is not tried again on every visit');
    assert.strictEqual(v.v, 2); assert.strictEqual(v.areas.length, 9);
    assert.strictEqual((await h.call('dashboard', boss, { method: 'POST', body: { mode: 'nonsense' } })).status, 400);
  });
  console.log(passed + ' passed');
})();
