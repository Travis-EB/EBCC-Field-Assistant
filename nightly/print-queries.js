// For a refresh by hand: prints the accounting queries with their dates filled in.
//   node nightly/print-queries.js [YYYY-MM-DD]      (today when no date is given)
// Run each against Vista (read-only), save the columns in one raw file, then
//   node dev/dashboard/build-facts.js raw.json dashboard-figures-YYYY-MM-DD.json
const { queries } = require('./lib/queries');
const asOf = process.argv[2] || new Date().toISOString().slice(0, 10);
queries(asOf).forEach((q, i) => console.log('-- ' + (i + 1) + '. ' + q.name + '  ->  ' + q.cols.join(', ') + '\n' + q.sql + ';\n'));
