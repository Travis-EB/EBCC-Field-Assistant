// Checks of "Sync equipment from Clue" (api/equipment, shared/clueEquipment.js) against
// a stand-in for Clue. Nothing here reaches the real one; the machines are made up.
// Run: node dev/api-tests/clue-equipment.test.js api
const assert = require('assert');
const path = require('path');
const apiDir = path.resolve(process.argv[2]);
const h = require('./harness')(apiDir);
const admin = { id: 'u-admin', email: 'pm@example.com', name: 'Pat Manager', role: 'admin' };
const hand = { id: 'u-hand', email: 'hand@example.com', name: 'Field Hand', role: 'user', sched: ['TX'] };
let passed = 0, clue = [], calls = [], status = 200, id = 1;
const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, (e) => { console.log('  FAIL ' + name + '\n' + (e && e.stack || e)); process.exitCode = 1; });
const unit = (name, more) => Object.assign({ idEquipment: id++, name, make: 'CAT', model: '651K', year: '2019', assetTypeCategory: 'Off-road / Heavy', assetType: 'Scraper', productClass: 'SCRAPER', suborganization: 'Texas', idEquipmentPrimary: null, serialNumber: 'SECRET123', lastSeenLat: 33.1, lastSeenLong: -97.1 }, more);
global.fetch = async (url, o) => {
  calls.push({ url: String(url), method: o.method });
  const q = new URL(url).searchParams, n = +q.get('page_size'), p = +q.get('page_number');
  return { ok: status === 200, status, json: async () => ({ success: true, data: clue.slice((p - 1) * n, p * n), total: clue.length }) };
};
process.env.CLUE_TOKEN_NAME = 'x'; process.env.CLUE_TOKEN = 'not-a-real-token';
const post = (u, body) => h.call('equipment', u, { method: 'POST', body: Object.assign({ mode: 'clue' }, body) });
const look = async () => (await post(admin, { dryRun: true })).body;
const list = async (u) => (await h.call('equipment', u || hand, { method: 'GET' })).body;
const doc = async () => { try { return (await h.records.item('equipment', '__shared__').read()).resource; } catch (e) { return null; } };
const names = (xs) => xs.map((x) => x.name);

(async () => {
  await ok('admins only; nobody else makes the app call Clue', async () => {
    assert.strictEqual((await post(hand, { dryRun: true })).status, 403); assert.strictEqual(calls.length, 0);
    assert.deepStrictEqual((await list()).equipment, [], 'an empty list before the first sync');
  });
  await ok('only Off-road / Heavy comes in; the rest is counted by type', async () => {
    clue = [unit('651-12'), unit('D8-03', { model: 'D8T', assetType: 'Dozer', productClass: 'DOZER' }), unit('PU-44', { assetTypeCategory: 'On-road / Light', assetType: 'Pickup' }), unit('PU-45', { assetTypeCategory: 'On-road / Light', assetType: 'Pickup' }), unit('TR-1', { assetTypeCategory: 'Trailer', assetType: 'Lowboy' }), unit('651-09', { assetTypeCategory: 'off-road/heavy' })];
    const c = (await look()).clue;
    assert.deepStrictEqual(names(c.add), ['651-09', '651-12', 'D8-03'], 'in unit order');
    assert.deepStrictEqual(c.left.other, [{ type: 'On-road / Light', n: 2 }, { type: 'Trailer', n: 1 }]);
    assert.deepStrictEqual([c.found, c.same, c.gone, c.changed], [3, 0, [], []]);
    assert.strictEqual(await doc(), null, 'a preview saves nothing');
  });
  await ok('doubles Clue has merged and entries named DO NOT USE are left out', async () => {
    const first = clue[0].idEquipment;
    clue.push(unit('651-12 (old record)', { idEquipmentPrimary: first }), unit('DO NOT USE - 623'), unit(''));
    clue[0].idEquipmentPrimary = first;   // the primary record names itself
    clue[1].idEquipmentPrimary = 987654;  // a primary that is not on Clue's list: still the machine
    const c = (await look()).clue;
    assert.deepStrictEqual([names(c.add), c.left.doubles, c.left.unused], [['651-09', '651-12', 'D8-03'], 1, 2]);
  });
  await ok('a sync saves the list everybody gets, without serial numbers or locations', async () => {
    const p = await look(), r = (await post(admin, { sig: p.sig })).body;
    assert.deepStrictEqual(r.done, { added: 3, removed: 0, changed: 0 });
    const got = await list();
    assert.deepStrictEqual(got.equipment[2], { id: String(clue[1].idEquipment), name: 'D8-03', make: 'CAT', model: 'D8T', year: '2019', type: 'Dozer', cls: 'DOZER', div: 'Texas' });
    assert.strictEqual(got.syncedBy, 'Pat Manager'); assert.ok(got.syncedAt);
    assert.ok(!/SECRET123|33\.1/.test(JSON.stringify(await doc())));
  });
  await ok('the next sync follows Clue: new, changed and gone units', async () => {
    clue = clue.filter((u) => u.name !== '651-09');
    clue[1].model = 'D8T LGP'; clue.push(unit('140-07', { model: '140M3', assetType: 'Motor Grader' }));
    const p = await look();
    assert.deepStrictEqual([names(p.clue.add), names(p.clue.changed), names(p.clue.gone), p.clue.same], [['140-07'], ['D8-03'], ['651-09'], 1]);
    const r = (await post(admin, { sig: p.sig })).body;
    assert.deepStrictEqual([r.done, names(r.equipment)], [{ added: 1, removed: 1, changed: 1 }, ['140-07', '651-12', 'D8-03']]);
    assert.strictEqual((await look()).clue.same, 3);
  });
  await ok('a preview that is out of date saves nothing and comes back fresh', async () => {
    const p = await look(), before = JSON.stringify(await doc());
    clue.push(unit('836-01', { assetType: 'Compactor' }));
    const r = (await post(admin, { sig: p.sig })).body;
    assert.strictEqual(r.stale, true); assert.deepStrictEqual(names(r.clue.add), ['836-01']);
    assert.strictEqual(JSON.stringify(await doc()), before);
  });
  await ok('when Clue cannot be read nothing changes, and Clue is only ever read', async () => {
    const before = JSON.stringify(await doc()); status = 401;
    const r = await post(admin, { dryRun: true });
    assert.strictEqual(r.status, 503); assert.ok(/token/i.test(r.body.error)); assert.strictEqual(JSON.stringify(await doc()), before);
    status = 200;
    assert.ok(calls.length > 0 && calls.every((c) => c.method === 'GET' && /^https:\/\/public\.getclue\.com\/v1\/assets\?/.test(c.url)), 'GET to the assets list and nothing else');
  });
  console.log(passed + ' passed');
})();
