// THE NIGHTLY UPDATE of the CEO Dashboard's accounting figures. The same work is done when an
// executive taps "Update now" on the dashboard (src/functions/refresh.js looks for the ask).
//
// refresh({ run, store, now, log }) reads Vista with the queries in lib/queries.js, turns
// the answers into figures (lib/facts.js), checks them with the dashboard's own rules for
// what a figures file may hold (api/shared/dashboard.js: cleanFacts), and saves them where
// the dashboard reads them. All or nothing: if any query fails, or the figures come back
// too thin to be believed, yesterday's figures stay and the failure is written down so
// the dashboard can say the update did not work.
//   run(sql)    -> the first row of a read-only query           (src/functions/refresh.js: Vista)
//   store.read()        -> the figures document, or null         (the app's database)
//   store.save(doc)     store.note({ at, ok, error, asOf })     the note is its own document
// Nothing here writes to Vista: the queries are SELECTs and that is all `run` is given.
const fs = require('fs');
const path = require('path');
const { queries } = require('./queries');
const { factsFromRaw } = require('./facts');
// The dashboard's rules ship beside this file when deployed (the deploy copies them in);
// in the repository they are read from the API's own folder.
const local = path.join(__dirname, 'dashboard.js');
const D = require(fs.existsSync(local) ? local : path.join(__dirname, '..', '..', 'api', 'shared', 'dashboard.js'));

// Today's date at the office (the function runs on UTC).
const dayIn = (now, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// What to say when it fails: never a password, a server name or a whole stack.
function plain(e) {
  const m = String((e && e.message) || e || 'Unknown error').replace(/\s+/g, ' ');
  if (/login failed/i.test(m)) return 'The accounting system refused the login.';
  if (/ETIMEOUT|ESOCKET|ECONNREFUSED|ENOTFOUND|failed to connect|timeout/i.test(m)) return 'The accounting system could not be reached. Check that its address is allowed and the settings are right.';
  if (/not set/i.test(m) || /^The figures/.test(m)) return m.slice(0, 200);
  if (/permission|denied/i.test(m)) return 'The login is not allowed to read what the dashboard needs.';
  return 'The update stopped on an error. The function\'s log has the detail.';
}

// Figures too thin to be real: better to keep yesterday's than to show a company with no jobs.
function thin(f) {
  const months = new Set(f.pl.map((x) => x.m)).size;
  if (months < 12) return 'The figures came back with only ' + months + ' months of profit and loss, so they were not saved.';
  if (!f.jobs.length) return 'The figures came back with no jobs, so they were not saved.';
  if (!f.cash.bank.length) return 'The figures came back with no bank balance, so they were not saved.';
  if (!f.labor.length || !f.eqM.length) return 'The figures came back with no payroll or equipment hours, so they were not saved.';
  return '';
}

async function refresh({ run, store, now, log }) {
  const at = (now || new Date()).toISOString(), asOf = dayIn(now || new Date());
  const say = log || (() => {});
  try {
    const raw = { asOf };
    for (const q of queries(asOf)) {
      const row = (await run(q.sql)) || {};
      q.cols.forEach((c) => { raw[c] = row[c] == null ? '' : String(row[c]); });
      say('read ' + q.name);
    }
    const got = D.cleanFacts(factsFromRaw(raw));
    if (got.error) throw new Error('The figures could not be used: ' + got.error);
    const why = thin(got.facts);
    if (why) throw new Error(why);
    await store.save(D.factsDoc(await store.read(), got.facts, 'the nightly update', at, true));
    await store.note({ at, ok: true, error: '', asOf });
    say('saved figures as of ' + asOf + ': ' + got.facts.jobs.length + ' jobs');
    return { ok: true, asOf, jobs: got.facts.jobs.length };
  } catch (e) {
    const error = plain(e);
    say('FAILED: ' + ((e && e.message) || e));
    try { await store.note({ at, ok: false, error, asOf }); } catch (x) { say('could not write the note: ' + ((x && x.message) || x)); }
    return { ok: false, asOf, error };
  }
}

// "Update now": an executive's ask is waiting when it is newer than the last update and not
// so old that nobody is waiting for it any more (the rule is the dashboard's own: D.asking).
const wanted = (ask, note, now) => D.asking(ask, note, (now || new Date()).toISOString());

module.exports = { refresh, plain, dayIn, wanted, ASK_ID: D.ASK_ID };
