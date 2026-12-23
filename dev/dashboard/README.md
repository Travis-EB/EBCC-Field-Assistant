# CEO Dashboard: where the figures come from

The dashboard (`/api/dashboard`, rules in `api/shared/dashboard.js`) is only for accounts with the
role **executive**: everything an admin has, plus this. The rules for what is red, yellow and green
are the ones Travis set on 2026-12-22 after going through the dashboard with the CEO; each is written
where it is applied, in `api/shared/dashboard.js` (`RULES` and the comments on each area). It shows
three kinds of figures:

* **Safety** is worked out live from the incident reports, JHAs and toolbox talks filed in the app.
* **Machine hours, and the state a machine is in,** come from Clue: its daily feed of operating and
  idle hours, and each asset's division (`api/shared/dashboardHours.js`, read-only). The app's own
  server reads them, in the background, when an executive opens the dashboard and the hours it holds
  are more than 6 hours old. A machine Clue sends no hours for uses the accounting system's hours.
* **Everything else** comes from the accounting system (Vista, company 1). The app's server cannot
  reach Vista, so a separate function app reads it and saves the figures (`nightly/`: how it works,
  how it is set up, what to do when it fails): every night, and when an executive taps
  **Update now** on the dashboard (the figures arrive a few minutes later). The load before is kept.

## Refreshing the figures by hand

1. `node nightly/print-queries.js 2026-12-21` prints the queries for that day, dates filled in.
   Run each against Vista, read-only. Each returns one row of `a|b|c;a|b|c` strings.
2. Save the results in one raw file, shaped like this (the keys are the column names of the queries):

   ```json
   { "asOf": "2026-12-21", "glClosed": "2026-06", "subClosed": "2026-09", "payroll": "2026-12-12",
     "pl": "…", "yr": "…", "bal": "…", "cashTrend": "…", "ap": "…", "aging": "…", "late": "…",
     "jobs": "…", "cats": "…", "top12": "…", "hrsM": "…", "maintM": "…", "units": "…", "unitM": "…",
     "labor": "…", "otJobs": "…" }
   ```

3. `node dev/dashboard/build-facts.js raw.json dashboard-figures-YYYY-MM-DD.json`. It prints a few
   totals: check revenue, cash and payables against Vista before loading.
4. Load the figures: `POST /api/dashboard { "mode": "load", "facts": <the file> }`, signed in as an
   executive. The dashboard no longer has a button for this (it confused people once the nightly
   update was on): it is for the day neither the nightly update nor Update now can run.

Never commit a raw or figures file: they are the company's books (`.gitignore` covers
`dashboard-figures-*.json`). `sample-facts.js` is made up, for the tests and the local preview.

## Revenue goals

The company's revenue goals are not accounting figures and are not in this repository. An executive
types them into the dashboard (Financial performance, Company, "Set the revenue goals"): a goal for
the years that have one, and a growth goal a year for the years after. They are kept in their own
document (`dashboard-goals`). Revenue is the year so far, the month to date included, and it is
compared with the goal for the full months only (most of a month is billed at its end, so a goal
that grew by the day would make every mid-month look behind). In January, before a month of the
new year is in, last year's result is shown. A state's view has no goal: its tile shows the state's
revenue for the same months. More than 5% behind the goal turns the area yellow, once 3 full months
are in (`RULES.fin.goal`, `goalMonths`). The goal also sets the line a month's profit has to clear:
8% of one month's share of the year's goal (`RULES.fin.line`). `pl` reaches back 24 months, or to
January of last year when that is earlier; `yr` carries the revenue of the years before, so an old
year keeps its bar on the chart.

## What each figure is

| Area | From | Notes |
|---|---|---|
| Financial performance | GL balances (`bGLBL`) by account | 4xxx revenue (4099 is the month-end WIP adjustment, shown on its own: billed = revenue less it), 5xxx job cost, 8xxx–9xxx other. Overhead is 6xxx–7xxx in four areas, each spent and charged to jobs through one account: equipment 6000–6098 / 6099, shop, project management and safety 6100–6998 / 6999, heavy haul 6500–6598 / 6599, office 7000–7998 / 7999. The account's second part is the state: 01 California, 02 Texas, anything else corporate. |
| Project profitability, backlog | `bJCJM`, `bJCCM`, `bJCCP` | Open jobs with a contract. State is the contract's department (1xx California, 2xx Texas). Vista holds no cost projections here, so the current estimate stands in. |
| Cash flow | GL cash accounts (10xx), AR lines (`bARTL`), AP (`bAPTD`) | Payables tie to the ledger. Receivables in the sub-ledger carry unapplied credits, shown on their own. |
| Equipment, maintenance | `bEMEM`, `bEMRD`, `bEMCD`, and Clue | The owned heavy fleet: EM department 20, categories 500–899, machine by machine. Hours and each machine's state come from Clue (matched by unit number, then serial number); the hours charged to jobs in Vista stand in for a machine Clue has none for. Repairs are cost types 1–3 (labor, parts, outside repair), shown apart for each machine. No machine is raised for its repairs: a rebuild cannot be told from repairs. |
| Labor | `bPRTH` | Hourly hours only (regular, light duty, anything paid above straight time). Totals by state, never by person. Shop time is time charged to a machine (`Type` M) or to a shop job (00-…); field time is time on jobs. Overtime by job is hours only. |
| Production | billed ÷ hourly hours | Billed, not revenue: the WIP adjustment says nothing about what crews produced. Yards per day are not kept anywhere yet. |

## Local preview

`dev/static-server.ps1` answers `/api/dashboard` by running the real rules (`mock-view.js`) over the
made-up figures, or over `.claude/dashboard-facts.local.json` when that file is there (not in git).
`/_dash?on=0` makes the preview account an admin (no dashboard), `?on=1` an executive again.
`/_dash?facts=sample` uses the made-up figures even when the local file is there (`=local` goes back);
`/_dash?hours=0` is the dashboard before any machine hours were read. Update now is answered as
asked for, and the "new figures" arrive 20 seconds later.
Revenue goals saved in the preview are kept until the preview server stops.
