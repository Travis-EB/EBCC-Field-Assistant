// Turns a raw file of query answers into the figures file the CEO Dashboard loads, for a
// refresh by hand (the nightly update does the same thing by itself):
//   node dev/dashboard/build-facts.js <raw.json> <figures.json>
// The queries: node nightly/print-queries.js. Keep raw and figures files out of the repository.
const fs = require('fs');
const path = require('path');
const { factsFromRaw } = require(path.join(__dirname, '..', '..', 'nightly', 'lib', 'facts'));
const [, , rawFile, outFile] = process.argv;
if (!rawFile || !outFile) { console.error('usage: node build-facts.js <raw.json> <figures.json>'); process.exit(1); }
const facts = factsFromRaw(JSON.parse(fs.readFileSync(rawFile, 'utf8')));
fs.writeFileSync(outFile, JSON.stringify(facts));
const sum = (xs, f) => xs.reduce((t, x) => t + f(x), 0), year = facts.asOf.slice(0, 4);
console.log('as of ' + facts.asOf + ': ' + facts.pl.length + ' profit-and-loss rows, ' + facts.jobs.length + ' jobs, ' + facts.eq.length + ' machine types, ' + facts.labor.length + ' labor rows');
console.log('checks  revenue ' + year + ': ' + sum(facts.pl.filter((x) => x.m.slice(0, 4) === year), (x) => x.rev) + '   cash: ' + sum(facts.cash.bank, (b) => b.bal) + ' (trend ends ' + (facts.cash.trend[facts.cash.trend.length - 1] || {}).bal + ')   payables: ' + (facts.ap.cur + facts.ap.d30 + facts.ap.d60 + facts.ap.old) + ' (ledger ' + facts.cash.ap + ')   repairs: ' + sum(facts.eqM, (x) => x.maint));
