// A person's saved contacts: the addresses the Send boxes offer again, so nobody types
// the same email every day. One document per person (type 'saved_contacts', written
// through /api/records):
//   data = [{ e: 'name@company.com', at: '<ISO time>', gone?: true }]
//     e     the address, lower case
//     at    when it was last saved, or taken off
//     gone  the person took it off their list. The entry is kept so the address stays
//           off on their other devices, and so the first fill from past reports does
//           not bring it back. Typing the address again saves it again.
//   seeded  on the document: the first fill has been done (SEED below).
// The list is the person's own: nobody else sees it. The page (recipSaved in
// index.html) splits it into Earth Basics addresses and outside ones, and adds the
// few addresses built into the app.
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX = 400;
const SEED = 1;   // raise it to run the first fill again for everybody

// The record types whose entries say who they were emailed to (emailedTo: [addresses]).
const SENT_TYPES = ['ewt_records', 'trucking_sends', 'load_count_sends', 'production_sends', 'jha_records', 'incident_reports', 'toolbox_records'];

const address = (v) => { const e = String(v == null ? '' : v).trim().toLowerCase(); return e.length <= 120 && EMAIL_RE.test(e) ? e : ''; };
const time = (v) => { const s = String(v == null ? '' : v).slice(0, 30); return isFinite(Date.parse(s)) ? s : ''; };

// Whatever a phone sends -> a clean list, one entry an address (the newer one).
function cleanContacts(list) {
  const by = new Map();
  (Array.isArray(list) ? list : []).forEach((c) => {
    const e = address(c && c.e);
    if (!e) return;
    const one = { e, at: time(c.at) };
    if (c.gone) one.gone = true;
    const cur = by.get(e);
    if (!cur || one.at > cur.at) by.set(e, one);
  });
  return [...by.values()];
}

// Two lists into one: for each address the newer entry wins, so what one device saved
// or took off reaches the others. Over the limit, the oldest entries go first.
function mergeContacts(prev, next) {
  let out = cleanContacts(cleanContacts(prev).concat(cleanContacts(next)));
  if (out.length > MAX) out = out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, MAX);
  return out.sort((a, b) => (a.e < b.e ? -1 : a.e > b.e ? 1 : 0));   // plain order, the same on the phone
}

// Every address this person's past reports went to, with the last time each was used.
// docs = their record documents: [{ type, data: [...] }]
function sentTo(docs) {
  const by = new Map();
  (Array.isArray(docs) ? docs : []).forEach((d) => {
    if (!d || !SENT_TYPES.includes(d.type) || !Array.isArray(d.data)) return;
    d.data.forEach((r) => {
      if (!r || r.removed || !Array.isArray(r.emailedTo)) return;   // removed = a ticket an admin deleted
      const at = time(r.sentTs) || time(r.ts) || time(r.updatedAt);
      r.emailedTo.forEach((v) => { const e = address(v); if (e && (!by.has(e) || at > by.get(e))) by.set(e, at); });
    });
  });
  return [...by.entries()].map(([e, at]) => ({ e, at }));
}

// The first fill: add the addresses from past reports that the list has no entry for.
// An address the person has taken off stays off.
function seedContacts(list, docs, now) {
  const have = new Set(cleanContacts(list).map((c) => c.e));
  const fresh = sentTo(docs).filter((c) => !have.has(c.e)).map((c) => ({ e: c.e, at: c.at || now || new Date().toISOString() }));
  return mergeContacts(list, fresh);
}

module.exports = { cleanContacts, mergeContacts, sentTo, seedContacts, SENT_TYPES, SEED, MAX };
