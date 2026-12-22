# CEO Dashboard: where the figures come from

The dashboard (`/api/dashboard`, rules in `api/shared/dashboard.js`) is only for accounts with the
role **executive**: everything an admin has, plus this. It shows two kinds of figures:

* **Safety** is worked out live from the incident reports, JHAs and toolbox talks filed in the app.
* **Everything else** comes from the accounting system (Vista, company 1). The app's server cannot
  reach Vista, so a separate function app reads it every night and saves the figures
  (`nightly/`: how it works, how it is set up, what to do when a night fails). The load before
  is kept. An executive can also load a figures file by hand from the CEO Dashboard tab.

## Refreshing the figures by hand

1. `node nightly/print-queries.js 2026-12-21` prints the queries for that day, dates filled in.
   Run each against Vista, read-only. Each returns one row of `a|b|c;a|b|c` strings.
2. Save the results in one raw file, shaped like this (the keys are the column names of the queries):

   ```json
   { "asOf": "2026-12-21", "glClosed": "2026-06", "subClosed": "2026-09", "payroll": "2026-12-12",
     "pl": "…", "yr": "…", "bal": "…", "cashTrend": "…", "ap": "…", "aging": "…", "late": "…",
     "jobs": "…", "cats": "…", "top12": "…", "hrsM": "…", "maintM": "…", "labor": "…" }
   ```

3. `node dev/dashboard/build-facts.js raw.json dashboard-figures-YYYY-MM-DD.json`. It prints a few
   totals: check revenue, cash and payables against Vista before loading.
4. Load the figures file from the dashboard tab.

Never commit a raw or figures file: they are the company's books (`.gitignore` covers
`dashboard-figures-*.json`). `sample-facts.js` is made up, for the tests and the local preview.

## Revenue goals

The company's revenue goals are not accounting figures and are not in this repository. An executive
types them into the dashboard (Financial performance, Company, "Set the revenue goals"): a goal for
the years that have one, and a growth goal a year for the years after. They are kept in their own
document (`dashboard-goals`). Revenue is counted through the last full month and compared with
that many twelfths of the year's goal; in January, before a month of the new year is in, last
year's result is shown. A state's view has no goal: its tile shows the state's revenue for the same
months. More than 5% behind the goal to date turns the area yellow, once 3 full
months are in (`RULES.fin.goal`, `goalMonths`). `pl` reaches back to January of last year;
`yr` carries the revenue of the years before that, so an old year keeps its bar on the chart.

## What each figure is

| Area | From | Notes |
|---|---|---|
| Financial performance | GL balances (`bGLBL`) by account | 4xxx revenue, 5xxx job cost, 6xxx–7xxx overhead less what jobs were charged, 8xxx–9xxx other. The account's second part is the state: 01 California, 02 Texas, anything else corporate. |
| Project profitability, backlog | `bJCJM`, `bJCCM`, `bJCCP` | Open jobs with a contract. State is the contract's department (1xx California, 2xx Texas). Vista holds no cost projections here, so the current estimate stands in. |
| Cash flow | GL cash accounts (10xx), AR lines (`bARTL`), AP (`bAPTD`) | Payables tie to the ledger. Receivables in the sub-ledger carry unapplied credits, shown on their own. |
| Equipment, maintenance | `bEMEM`, `bEMRD`, `bEMCD` | The owned heavy fleet: EM department 20, categories 500–899. Hours are those charged to jobs. Repairs are cost types 1–3 (labor, parts, outside repair). |
| Labor | `bPRTH` | Hourly hours only (regular, light duty, anything paid above straight time). Totals by state, never by person. |
| Production | revenue ÷ hourly hours | Yards per day are not kept anywhere yet. |

## Local preview

`dev/static-server.ps1` answers `/api/dashboard` by running the real rules (`mock-view.js`) over the
made-up figures, or over `.claude/dashboard-facts.local.json` when that file is there (not in git).
`/_dash?on=0` makes the preview account an admin (no dashboard), `?on=1` an executive again.
Revenue goals saved in the preview are kept until the preview server stops.
