// ============================================================================
// SYNC EQUIPMENT FROM CLUE: Clue's Off-road / Heavy assets -> the machines that can be
// put on the Schedule. Preview first.
// ============================================================================
// Used by /api/equipment { mode: 'clue' }. Clue is only ever read (shared/clueApi.js).
//
// Travis, 2026-12-18: the Schedule's machine choices are Clue's assets of the type
// "Off-road / Heavy". ONLY the Schedule: the rate libraries the tickets and calculators
// price from (EQUIPMENT_LIBRARY_TX / _CA in public/index.html) are not touched, and
// neither is anything already on a job's schedule.
//
// The list here is a copy of Clue's: a sync replaces it. One shared doc in the records
// container (id 'equipment', ownerId '__shared__'):
//   data: [{ id, name, make, model, year, type, cls, div }]
//     id   Clue's idEquipment          name  the unit as Clue names it
//     type Clue's asset type           cls   the company's own product class
//     div  the division / region it sits in
// Left out and counted: every other asset type, a double (a record Clue has merged into
// another one that is also on its list), and entries named "DO NOT USE". Deactivated
// units are not sent by Clue at all.
// Most of the fleet carries an idEquipmentPrimary that is not its own id and is not on
// the list either (seen 2026-12-18: 65 of 79), so that alone does not make a double.
const crypto = require('crypto');
const { readAll } = require('./clueApi');

const DOC_ID = 'equipment';
const DOC_PK = '__shared__';
const CAP = 3000;
const WANTED = 'offroadheavy';   // "Off-road / Heavy", however it is spaced or cased

const text = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 200);
const flat = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const heavy = (r) => flat(r.assetTypeCategory) === WANTED || flat(r.assetType) === WANTED;

const readAssets = () => readAll('equipment', 'idEquipment', 'equipment', 500);

async function readFleet(records) {
  try { return (await records.item(DOC_ID, DOC_PK).read()).resource || null; }
  catch (e) { if (e.code !== 404) throw e; return null; }
}
const emptyFleet = () => ({ id: DOC_ID, ownerId: DOC_PK, type: 'equipment', data: [], updatedAt: '' });

const unitOf = (r) => ({
  id: String(r.idEquipment), name: text(r.name, 80), make: text(r.make, 40), model: text(r.model, 40), year: text(r.year, 8),
  // when the asset type itself says Off-road / Heavy, the kind of machine is in the product class
  type: text(flat(r.assetType) === WANTED ? '' : r.assetType, 60), cls: text(r.productClass, 60), div: text(r.suborganization, 60),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// { units: [the list as it would be], found, add: [unit], gone: [unit], changed: [unit], same,
//   left: { other: [{ type, n }], doubles, unused } }
function planFleet(doc, rows) {
  const out = { units: [], found: 0, add: [], gone: [], changed: [], same: 0, left: { other: [], doubles: 0, unused: 0 } };
  const other = new Map();
  const ids = new Set(rows.filter(Boolean).map((r) => String(r.idEquipment)));
  rows.forEach((r) => {
    if (!r) return;
    if (!heavy(r)) { const k = text(r.assetTypeCategory, 60) || text(r.assetType, 60) || 'No type'; other.set(k, (other.get(k) || 0) + 1); return; }
    const primary = r.idEquipmentPrimary == null ? '' : String(r.idEquipmentPrimary);
    if (primary && primary !== String(r.idEquipment) && ids.has(primary)) { out.left.doubles++; return; }
    const u = unitOf(r);
    if (!u.name || /^do not use\b/i.test(u.name)) { out.left.unused++; return; }
    out.units.push(u);
  });
  out.units.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id.localeCompare(b.id));
  out.units = out.units.slice(0, CAP);
  out.found = out.units.length;
  const here = new Map(((doc && doc.data) || []).map((u) => [String(u.id), u]));
  out.units.forEach((u) => { const was = here.get(u.id); if (!was) out.add.push(u); else if (same(was, u)) out.same++; else out.changed.push(u); here.delete(u.id); });
  out.gone = [...here.values()];
  out.left.other = [...other].map(([type, n]) => ({ type, n })).sort((a, b) => b.n - a.n || a.type.localeCompare(b.type));
  return out;
}

// A fingerprint of a preview: a sync has to be of the same one.
const signFleet = (plan) => crypto.createHash('sha256').update(JSON.stringify(plan.units)).digest('hex').slice(0, 24);

module.exports = { DOC_ID, DOC_PK, readAssets, readFleet, emptyFleet, planFleet, signFleet };
