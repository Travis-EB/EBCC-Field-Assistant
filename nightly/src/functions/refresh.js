// The timer: every night at 09:00 UTC (3 or 4 in the morning in Texas) the CEO Dashboard's
// accounting figures are read from Vista and saved for the app. The work is in
// lib/refresh.js; this file only connects it to Vista and to the app's database.
//
// Settings (the function app's own, never in the repository):
//   VISTA_SQL_HOST, VISTA_SQL_PORT, VISTA_SQL_USER, VISTA_SQL_PASSWORD   the read-only login
//   VISTA_SQL_DATABASE   default 'Viewpoint'
//   COSMOS_ENDPOINT      the app's database; the function signs in as itself (managed identity)
//   COSMOS_CONN          only if a connection string is used instead
// Vista only answers the address Trimble has allowed: this app's traffic leaves through
// one fixed address (README.md).
const { app } = require('@azure/functions');
const { refresh } = require('../../lib/refresh');

const DB = 'ebcc', CONTAINER = 'records', PK = '__shared__', FACTS = 'dashboard-facts', NOTE = 'dashboard-refresh';
const need = (name) => { const v = String(process.env[name] || '').trim(); if (!v) throw new Error(name + ' is not set in the function app\'s settings.'); return v; };

function records() {
  const { CosmosClient } = require('@azure/cosmos');
  const conn = String(process.env.COSMOS_CONN || '').trim();
  const client = conn ? new CosmosClient(conn) : new CosmosClient({ endpoint: need('COSMOS_ENDPOINT'), aadCredentials: new (require('@azure/identity').DefaultAzureCredential)() });
  return client.database(DB).container(CONTAINER);
}
const read = async (c, id) => { try { return (await c.item(id, PK).read()).resource || null; } catch (e) { if (e.code === 404) return null; throw e; } };

async function nightly(context) {
  const log = (m) => context.log(m);
  let pool = null;
  const c = records();
  const store = {
    read: () => read(c, FACTS),
    save: (doc) => c.items.upsert(doc),
    note: (n) => c.items.upsert(Object.assign({ id: NOTE, ownerId: PK, type: 'dashboard_refresh' }, n)),
  };
  // Read-only by construction: one SELECT at a time, reading without taking locks, so
  // nobody working in Vista is ever held up.
  const run = async (sql) => {
    if (!pool) {
      const mssql = require('mssql');
      pool = await new mssql.ConnectionPool({
        server: need('VISTA_SQL_HOST'), port: parseInt(need('VISTA_SQL_PORT'), 10), database: String(process.env.VISTA_SQL_DATABASE || 'Viewpoint'),
        user: need('VISTA_SQL_USER'), password: need('VISTA_SQL_PASSWORD'),
        options: { encrypt: true, trustServerCertificate: false, readOnlyIntent: true },
        connectionTimeout: 30000, requestTimeout: 180000, pool: { max: 1, min: 0 },
      }).connect();
    }
    const res = await pool.request().query('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;\n' + sql);
    return (res.recordset || [])[0] || null;
  };
  try { return await refresh({ run, store, now: new Date(), log }); }
  finally { if (pool) { try { await pool.close(); } catch (e) { /* closing is best effort */ } } }
}

app.timer('dashboardNightly', {
  schedule: '0 0 9 * * *',
  handler: async (timer, context) => {
    const out = await nightly(context);
    if (!out.ok) context.error('CEO Dashboard nightly update failed: ' + out.error);
  },
});

module.exports = { nightly };
