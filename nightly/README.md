# The CEO Dashboard's nightly update

Every night at 09:00 UTC (3 or 4 in the morning in Texas) this small Azure function app
reads the accounting figures from Vista and saves them where the CEO Dashboard reads
them. Nothing has to be switched on anywhere. It only ever reads Vista.

It does the same when an executive taps **Update now** on the dashboard. The app leaves an
ask in its database (`dashboard-refresh-ask`); a second timer here looks for one every two
minutes and, when the ask is newer than the last update and less than 20 minutes old, runs
the update. Looking costs one small read. An update that fails leaves its note too, so an
ask is tried once, not every two minutes.

* `lib/queries.js`: the queries, the one place they are written.
* `lib/facts.js`: turns their answers into the dashboard's figures.
* `lib/refresh.js`: the night's work. All or nothing: a failed or thin pull keeps
  yesterday's figures and leaves a note the dashboard shows ("Last night's automatic
  update did not work").
* `src/functions/refresh.js`: the two timers (`dashboardNightly`, `dashboardOnDemand`), the
  connection to Vista and to the app's database.
* Tests: `node dev/api-tests/nightly.test.js api` (stand-ins, made-up figures).

Why a separate app: the Field Assistant's own server cannot run on a timer, and Vista
only answers addresses Trimble has allowed. This app sends everything through one fixed
address (a NAT gateway), which is the address on Trimble's list.

## Setting it up (once)

1. **Azure.** In the Azure portal open Cloud Shell (Bash), upload `azure-setup.sh`, and run
   `bash azure-setup.sh`. It lists what it will create and waits for "yes". At the end it
   prints the fixed address and four values for step 3.
2. **Trimble.** Open a support case asking them to add that address to the Vista
   "TLS Database Endpoint IP whitelist", and to create a read-only SQL login for the
   dashboard (database reader only).
3. **GitHub.** Set the four values as repository variables (they are names and ids, not
   passwords): `NIGHTLY_APP_NAME`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
   `AZURE_SUBSCRIPTION_ID`. Then run the "Dashboard nightly update" workflow: it puts the
   code on the function app. After that it deploys itself whenever this folder changes.
4. **The Vista login.** In the portal: the function app > Settings > Environment variables.
   Add `VISTA_SQL_HOST`, `VISTA_SQL_PORT`, `VISTA_SQL_USER`, `VISTA_SQL_PASSWORD`. Nobody
   else needs to see them, and they are never in this repository.
5. **Try it.** In the portal: the function app > Functions > `dashboardNightly` > Test/Run.
   Then open the CEO Dashboard: the date at the top should be today's, "updated every night".

## When a night fails

The dashboard says so and keeps the last good figures. The reason in plain words is on the
dashboard; the detail is in the function app's log (Monitor > Logs, or Log stream).
Usual causes: the address is not on Trimble's list yet, a setting is missing or mistyped,
or the login's password was changed.

## A refresh by hand

`node nightly/print-queries.js 2026-12-21` prints the queries for a day. Run them
read-only, save the columns in one raw JSON file (`{ "asOf": "2026-12-21", "pl": "…", … }`),
build the figures with `node dev/dashboard/build-facts.js raw.json dashboard-figures-2026-12-21.json`,
and load that file from the dashboard tab. Never commit raw or figures files.
