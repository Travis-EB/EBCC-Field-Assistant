// End-to-end checks of the site photo log (capture time, map pins, captions, daily
// notes), against in-memory storage.
// Run: node dev/api-tests/photos.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);

const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user' };
const other = { id: 'u-other', email: 'other@example.com', name: 'Other Hand', role: 'user' };
const A = '26-960-01';
let passed = 0;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const post = (user, body) => h.call('project-photos', user, { method: 'POST', body: Object.assign({ code: A }, body) });
const log = async () => (await h.call('project-photos', hand, { query: { code: A } })).body.log;
const P1 = '2026-12-10-1765400000000-1.jpg', P2 = '2026-12-11-1765400000000-2.jpg', OLD = '2026-10-20-1-1.jpg';

(async () => {
  for (const u of [admin, hand, other]) await h.users.items.upsert(Object.assign({ ownerId: u.id }, u));
  await h.records.items.upsert({ id: 'projects', ownerId: '__shared__', type: 'projects', data: [{ code: A, name: 'JOB A', state: 'TX', active: true }] });

  console.log('photos');
  await ok('a job with no photo log reads as empty; an unknown job is a 404', async () => {
    assert.deepStrictEqual(await log(), { items: {}, days: {}, updatedAt: '' });
    assert.strictEqual((await h.call('project-photos', hand, { query: { code: 'nope' } })).status, 404);
    assert.strictEqual((await h.call('project-photos', hand, { method: 'POST', body: { code: 'nope', mode: 'setDay', day: '2026-12-11', text: 'x' } })).status, 404);
  });
  await ok('a photo with GPS in it goes on the map by itself; one without waits to be placed', async () => {
    let r = await post(hand, { mode: 'add', photo: { name: P1, takenAt: '2026-12-10T14:35:07', takenSrc: 'exif', lat: 33.2361234567, lng: -96.8011, orig: '2026-12-10-1765400000000-1-orig.jpg' } });
    assert.strictEqual(r.status, 200);
    const a = r.body.log.items[P1];
    assert.deepStrictEqual([a.takenAt, a.takenSrc, a.lat, a.lng, a.pin, a.orig, a.by.name], ['2026-12-10T14:35:07', 'exif', 33.2361235, -96.8011, 'gps', '2026-12-10-1765400000000-1-orig.jpg', hand.name]);
    r = await post(hand, { mode: 'add', photo: { name: P2, takenAt: '2026-12-11T09:02', takenSrc: 'whatever', lat: 0, lng: 0 } });
    const b = r.body.log.items[P2];
    assert.strictEqual(b.takenSrc, 'upload'); assert.ok(!('lat' in b) && !('pin' in b), '0,0 is a camera with no fix, not a place');
    assert.strictEqual((await post(hand, { mode: 'add', photo: { name: 'x.jpg', takenAt: 'yesterday' } })).status, 400);
    assert.strictEqual((await post(hand, { mode: 'add' })).status, 400);
  });
  await ok('anyone can place or move a pin, and take it off the map', async () => {
    let r = await post(other, { mode: 'setPin', name: P2, lat: 33.2355, lng: -96.8001 });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual([r.body.log.items[P2].lat, r.body.log.items[P2].lng, r.body.log.items[P2].pin, r.body.log.items[P2].pinBy], [33.2355, -96.8001, 'placed', other.name]);
    r = await post(other, { mode: 'setPin', name: P1, lat: 33.24, lng: -96.81 });
    assert.strictEqual(r.body.log.items[P1].pin, 'placed', 'dragging a GPS pin makes it a placed one');
    assert.strictEqual(r.body.log.items[P1].takenAt, '2026-12-10T14:35:07', 'nothing else about the photo changes');
    assert.strictEqual((await post(other, { mode: 'setPin', name: P1, lat: 91, lng: 0 })).status, 400);
    r = await post(other, { mode: 'setPin', name: P2, lat: null });
    assert.ok(!('lat' in r.body.log.items[P2]) && !('pin' in r.body.log.items[P2]));
  });
  await ok('a photo from before all this gets its record the first time it is captioned or pinned', async () => {
    let r = await post(hand, { mode: 'setNote', name: OLD, note: '  North lot   before lime ' });
    assert.strictEqual(r.body.log.items[OLD].note, 'North lot before lime');
    assert.ok(!r.body.log.items[OLD].takenAt);
    r = await post(hand, { mode: 'setNote', name: OLD, note: '' });
    assert.ok(!('note' in r.body.log.items[OLD]));
  });
  await ok('only an admin removes a photo\'s record', async () => {
    assert.strictEqual((await post(hand, { mode: 'remove', name: OLD })).status, 403);
    const r = await post(admin, { mode: 'remove', name: OLD });
    assert.strictEqual(r.status, 200); assert.ok(!(OLD in r.body.log.items));
  });

  console.log('daily notes');
  await ok('each person keeps their own entry for a day; one never overwrites another', async () => {
    await post(hand, { mode: 'setDay', day: '2026-12-11', text: ' Pad at grade. Water truck down two hours. ' });
    const r = await post(other, { mode: 'setDay', day: '2026-12-11', text: 'Lime truck late' });
    const day = r.body.log.days['2026-12-11'];
    assert.deepStrictEqual(Object.keys(day).sort(), [hand.id, other.id].sort());
    assert.strictEqual(day[hand.id].text, 'Pad at grade. Water truck down two hours.'); assert.strictEqual(day[hand.id].name, hand.name);
    const again = await post(hand, { mode: 'setDay', day: '2026-12-11', text: 'Pad at grade.\nWater truck fixed.' });
    assert.strictEqual(again.body.log.days['2026-12-11'][hand.id].text, 'Pad at grade.\nWater truck fixed.', 'line breaks are kept');
    assert.strictEqual(again.body.log.days['2026-12-11'][other.id].text, 'Lime truck late');
  });
  await ok('clearing your entry removes it (and the day, when it was the last)', async () => {
    let r = await post(other, { mode: 'setDay', day: '2026-12-11', text: '   ' });
    assert.deepStrictEqual(Object.keys(r.body.log.days['2026-12-11']), [hand.id]);
    r = await post(hand, { mode: 'setDay', day: '2026-12-11', text: '' });
    assert.ok(!('2026-12-11' in r.body.log.days));
    assert.strictEqual((await post(hand, { mode: 'setDay', day: '12/11/2026', text: 'x' })).status, 400);
    assert.strictEqual(Object.keys((await log()).items).length, 2, 'the photos are untouched by notes');
  });

  console.log(process.exitCode ? '\nFAILED' : '\n' + passed + ' checks passed');
})();
