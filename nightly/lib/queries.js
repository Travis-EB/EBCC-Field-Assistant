// The accounting queries behind the CEO Dashboard: the one place they are written.
// Read-only, Vista company 1. Each returns ONE row whose columns are strings of rows
// 'a|b|c' joined with ';' (see lib/facts.js for what each column holds).
//
// Used by the nightly update (lib/refresh.js) and, for a refresh by hand, printed by
// print-queries.js. Every date in them is worked out here from the day the figures are
// for: nothing typed by anybody goes into the SQL.
//
// Year ends: balances start from the latest fiscal year Vista has opened that began on
// or before the month a year back, and add every month since. So nothing breaks in
// January while the new fiscal year has not been opened yet.
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
const addDays = (day, n) => iso(new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000));
const monthStart = (day, back) => iso(new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 - (back || 0), 1)));

// The dates the queries use, for the day the figures are for.
function dates(asOf) {
  if (!DAY.test(String(asOf || ''))) throw new Error('asOf must be YYYY-MM-DD');
  return {
    ASOF: asOf,
    CUR: monthStart(asOf, 0),                      // the month in progress
    P1: (+asOf.slice(0, 4) - 1) + '-01-01',        // January of the year before
    Y0: (+asOf.slice(0, 4) - 7) + '-01-01',        // how far back yearly revenue goes (for the revenue goals)
    D12: monthStart(asOf, 12),                     // the same month a year back
    Q: monthStart(asOf, 2),                        // two months back: "the last 3 months" of job cost
    Q1: monthStart(asOf, 3),
    T90: addDays(asOf, -90),
    T365: addDays(asOf, -365),
  };
}

const STATE = (expr) => "CASE LEFT(" + expr + ",1) WHEN '1' THEN 'CA' WHEN '2' THEN 'TX' ELSE 'CO' END";   // a JC department: 1xx California, 2xx Texas
const GLSTATE = (expr) => "CASE " + expr + " WHEN '01' THEN 'CA' WHEN '02' THEN 'TX' ELSE 'CO' END";       // the second part of a GL account

// -> [{ name, cols: [the columns it returns], sql }]
function queries(asOf) {
  const d = dates(asOf);
  return [
    // pl: every month from January of last year. yr: revenue by year for the years before that.
    { name: 'profit and loss', cols: ['pl', 'yr'], sql: `
SELECT (SELECT STRING_AGG(CAST(CONCAT(z.y,'|',z.s,'|',z.rev) AS varchar(max)), ';') WITHIN GROUP (ORDER BY z.y, z.s)
        FROM (SELECT YEAR(b.Mth) y, ${GLSTATE('a.Part2')} s, CAST(SUM(-b.NetActivity) AS bigint) rev
              FROM bGLAC a JOIN bGLBL b ON b.GLCo=a.GLCo AND b.GLAcct=a.GLAcct
              WHERE a.GLCo=1 AND a.AcctType IN ('I','E') AND a.Part1 LIKE '4%' AND b.Mth >= '${d.Y0}' AND b.Mth < '${d.P1}'
              GROUP BY YEAR(b.Mth), ${GLSTATE('a.Part2')}) z) yr,
       STRING_AGG(CAST(CONCAT(FORMAT(x.Mth,'yyyy-MM'),'|',x.s,'|',x.rev,'|',x.cost,'|',x.ovh,'|',x.oth) AS varchar(max)), ';') WITHIN GROUP (ORDER BY x.Mth, x.s) pl
FROM (SELECT b.Mth, ${GLSTATE('a.Part2')} s,
        CAST(SUM(CASE WHEN a.Part1 LIKE '4%' THEN -b.NetActivity ELSE 0 END) AS bigint) rev,
        CAST(SUM(CASE WHEN a.Part1 LIKE '5%' THEN b.NetActivity ELSE 0 END) AS bigint) cost,
        CAST(SUM(CASE WHEN a.Part1 LIKE '6%' OR a.Part1 LIKE '7%' THEN b.NetActivity ELSE 0 END) AS bigint) ovh,
        CAST(SUM(CASE WHEN a.Part1 LIKE '8%' OR a.Part1 LIKE '9%' THEN b.NetActivity ELSE 0 END) AS bigint) oth
      FROM bGLAC a JOIN bGLBL b ON b.GLCo=a.GLCo AND b.GLAcct=a.GLAcct
      WHERE a.GLCo=1 AND a.AcctType IN ('I','E') AND a.Part1 >= '4000' AND b.Mth >= '${d.P1}' AND b.Mth <= '${d.CUR}'
      GROUP BY b.Mth, ${GLSTATE('a.Part2')}) x` },

    { name: 'cash and balances', cols: ['bal', 'cashTrend', 'ap'], sql: `
WITH fy AS (SELECT TOP 1 FYEMO, BeginMth FROM bGLFY WHERE GLCo=1 AND BeginMth <= '${d.D12}' ORDER BY FYEMO DESC),
     bal AS (SELECT RTRIM(a.GLAcct) acct, a.Description d,
               CAST(ISNULL(y.BeginBal,0) + ISNULL((SELECT SUM(b.NetActivity) FROM bGLBL b WHERE b.GLCo=a.GLCo AND b.GLAcct=a.GLAcct AND b.Mth >= fy.BeginMth AND b.Mth <= '${d.CUR}'),0) AS bigint) bal
             FROM bGLAC a CROSS JOIN fy LEFT JOIN bGLYB y ON y.GLCo=a.GLCo AND y.GLAcct=a.GLAcct AND y.FYEMO=fy.FYEMO
             WHERE a.GLCo=1 AND (a.GLAcct LIKE '10%' OR RTRIM(a.GLAcct) IN ('1120-','1160-','1350-','2010-','2700-'))),
     mth AS (SELECT b.Mth, SUM(b.NetActivity) act FROM bGLBL b CROSS JOIN fy WHERE b.GLCo=1 AND b.GLAcct LIKE '10%' AND b.Mth >= fy.BeginMth AND b.Mth <= '${d.CUR}' GROUP BY b.Mth),
     run AS (SELECT Mth, SUM(act) OVER (ORDER BY Mth) cum FROM mth),
     beg AS (SELECT ISNULL(SUM(y.BeginBal),0) bb FROM bGLYB y CROSS JOIN fy WHERE y.GLCo=1 AND y.GLAcct LIKE '10%' AND y.FYEMO=fy.FYEMO),
     ap AS (SELECT DATEDIFF(day,t.DueDate,'${d.ASOF}') days, t.Amount FROM bAPTD t WHERE t.APCo=1 AND t.Status IN (1,2))
SELECT (SELECT STRING_AGG(CAST(CONCAT(acct,'|',REPLACE(d,'|','/'),'|',bal) AS varchar(max)),';') FROM bal WHERE ABS(bal)>=1) bal,
       (SELECT STRING_AGG(CAST(CONCAT(FORMAT(run.Mth,'yyyy-MM'),'|',CAST(beg.bb + run.cum AS bigint)) AS varchar(max)),';') WITHIN GROUP (ORDER BY run.Mth) FROM run CROSS JOIN beg WHERE run.Mth >= '${d.D12}') cashTrend,
       (SELECT CONCAT(CAST(ISNULL(SUM(CASE WHEN days<=0 THEN Amount ELSE 0 END),0) AS bigint),'|',CAST(ISNULL(SUM(CASE WHEN days BETWEEN 1 AND 30 THEN Amount ELSE 0 END),0) AS bigint),'|',CAST(ISNULL(SUM(CASE WHEN days BETWEEN 31 AND 60 THEN Amount ELSE 0 END),0) AS bigint),'|',CAST(ISNULL(SUM(CASE WHEN days>60 THEN Amount ELSE 0 END),0) AS bigint)) FROM ap) ap` },

    { name: 'receivables', cols: ['aging', 'late'], sql: `
WITH o AS (SELECT l.ApplyMth, l.ApplyTrans, SUM(l.Amount) amt, SUM(l.Retainage) ret FROM bARTL l WHERE l.ARCo=1 GROUP BY l.ApplyMth, l.ApplyTrans HAVING ABS(SUM(l.Amount))>0.005),
     x AS (SELECT o.amt-o.ret open_, o.ret, DATEDIFF(day, ISNULL(h.DueDate,h.TransDate), '${d.ASOF}') days, ${STATE('c.Department')} s, RTRIM(h.Contract) Contract, h.CustGroup, h.Customer
           FROM o JOIN bARTH h ON h.ARCo=1 AND h.Mth=o.ApplyMth AND h.ARTrans=o.ApplyTrans LEFT JOIN bJCCM c ON c.JCCo=h.JCCo AND c.Contract=h.Contract)
SELECT (SELECT STRING_AGG(CAST(CONCAT(g.s,'|',g.cur,'|',g.d30,'|',g.d60,'|',g.d90,'|',g.old,'|',g.ret,'|',g.credits) AS varchar(max)),';')
        FROM (SELECT s, CAST(SUM(CASE WHEN open_>0 AND days<=0 THEN open_ ELSE 0 END) AS bigint) cur, CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 1 AND 30 THEN open_ ELSE 0 END) AS bigint) d30,
                     CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 31 AND 60 THEN open_ ELSE 0 END) AS bigint) d60, CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 61 AND 90 THEN open_ ELSE 0 END) AS bigint) d90,
                     CAST(SUM(CASE WHEN open_>0 AND days>90 THEN open_ ELSE 0 END) AS bigint) old, CAST(SUM(ret) AS bigint) ret, CAST(SUM(CASE WHEN open_<0 THEN open_ ELSE 0 END) AS bigint) credits FROM x GROUP BY s) g) aging,
       (SELECT STRING_AGG(CAST(CONCAT(t.s,'|',REPLACE(REPLACE(t.Name,'|','/'),';',','),'|',ISNULL(t.Contract,''),'|',t.amt,'|',t.days) AS varchar(max)),';')
        FROM (SELECT TOP 12 x.s, m.Name, x.Contract, CAST(SUM(x.open_) AS bigint) amt, MAX(x.days) days FROM x JOIN bARCM m ON m.CustGroup=x.CustGroup AND m.Customer=x.Customer
              WHERE x.open_>0 AND x.days>30 GROUP BY x.s, m.Name, x.Contract ORDER BY SUM(x.open_) DESC) t) late` },

    { name: 'jobs', cols: ['jobs'], sql: `
SELECT STRING_AGG(CAST(CONCAT(RTRIM(j.Job),'|',REPLACE(REPLACE(RTRIM(j.Description),'|','/'),';',','),'|',${STATE('c.Department')},'|',REPLACE(REPLACE(ISNULL(pm.Name,''),'|','/'),';',','),'|',CAST(c.ContractAmt AS bigint),'|',CAST(c.OrigContractAmt AS bigint),'|',CAST(c.BilledAmt AS bigint),'|',CAST(c.ReceivedAmt AS bigint),'|',CAST(c.CurrentRetainAmt AS bigint),'|',p.cost,'|',p.est,'|',p.origEst,'|',p.cost90,'|',FORMAT(c.StartMonth,'yyyy-MM'),'|',ISNULL(FORMAT(c.ProjCloseDate,'yyyy-MM-dd'),'')) AS varchar(max)), ';') WITHIN GROUP (ORDER BY j.Job) jobs
FROM bJCJM j JOIN bJCCM c ON c.JCCo=j.JCCo AND c.Contract=j.Contract LEFT JOIN bJCMP pm ON pm.JCCo=j.JCCo AND pm.ProjectMgr=j.ProjectMgr
CROSS APPLY (SELECT CAST(ISNULL(SUM(q.ActualCost),0) AS bigint) cost, CAST(ISNULL(SUM(q.CurrEstCost),0) AS bigint) est, CAST(ISNULL(SUM(q.OrigEstCost),0) AS bigint) origEst,
                    CAST(ISNULL(SUM(CASE WHEN q.Mth>='${d.Q}' THEN q.ActualCost ELSE 0 END),0) AS bigint) cost90 FROM bJCCP q WHERE q.JCCo=j.JCCo AND q.Job=j.Job) p
WHERE j.JCCo=1 AND j.JobStatus=1 AND c.ContractAmt>0 AND j.Job NOT LIKE '00-%' AND (c.BilledAmt < c.ContractAmt*0.98 OR p.cost90 > 0 OR c.StartMonth >= '${d.Q1}')` },

    { name: 'equipment', cols: ['cats', 'top12', 'hrsM', 'maintM'], sql: `
WITH f AS (SELECT e.Equipment, e.Category, e.Description FROM bEMEM e WHERE e.EMCo=1 AND e.Status='A' AND e.Department='20' AND e.Category BETWEEN '500' AND '899'),
     h AS (SELECT r.Equipment, SUM(CASE WHEN r.ActualDate>='${d.T90}' THEN r.TimeUnits ELSE 0 END) h90, SUM(r.TimeUnits) h365 FROM bEMRD r WHERE r.EMCo=1 AND r.ActualDate>='${d.T365}' AND r.TimeUM='HRS' GROUP BY r.Equipment),
     c AS (SELECT t.Equipment, SUM(t.Dollars) m365 FROM bEMCD t WHERE t.EMCo=1 AND t.ActualDate>='${d.T365}' AND t.EMCostType IN (1,2,3) GROUP BY t.Equipment),
     u AS (SELECT f.Equipment, f.Category, f.Description, ISNULL(h.h90,0) h90, ISNULL(h.h365,0) h365, ISNULL(c.m365,0) m365 FROM f LEFT JOIN h ON h.Equipment=f.Equipment LEFT JOIN c ON c.Equipment=f.Equipment),
     hm AS (SELECT r.Mth, ${STATE('cm.Department')} s, SUM(r.TimeUnits) hrs FROM bEMRD r JOIN f ON f.Equipment=r.Equipment
            LEFT JOIN bJCJM jm ON jm.JCCo=r.JCCo AND jm.Job=r.Job LEFT JOIN bJCCM cm ON cm.JCCo=jm.JCCo AND cm.Contract=jm.Contract
            WHERE r.EMCo=1 AND r.Mth>='${d.D12}' AND r.TimeUM='HRS' GROUP BY r.Mth, ${STATE('cm.Department')}),
     mm AS (SELECT t.Mth, ${GLSTATE("RIGHT(RTRIM(t.GLTransAcct),2)")} s, SUM(t.Dollars) maint FROM bEMCD t JOIN f ON f.Equipment=t.Equipment
            WHERE t.EMCo=1 AND t.Mth>='${d.D12}' AND t.EMCostType IN (1,2,3) GROUP BY t.Mth, ${GLSTATE("RIGHT(RTRIM(t.GLTransAcct),2)")})
SELECT (SELECT STRING_AGG(CAST(CONCAT(g.Category,'|',REPLACE(REPLACE(RTRIM(g.d),'|','/'),';',','),'|',g.units,'|',g.idle,'|',g.h90,'|',g.h365,'|',g.m365) AS varchar(max)),';')
        FROM (SELECT u.Category, MAX(k.Description) d, COUNT(*) units, SUM(CASE WHEN u.h90=0 THEN 1 ELSE 0 END) idle, CAST(SUM(u.h90) AS bigint) h90, CAST(SUM(u.h365) AS bigint) h365, CAST(SUM(u.m365) AS bigint) m365
              FROM u LEFT JOIN bEMCM k ON k.EMCo=1 AND k.Category=u.Category GROUP BY u.Category) g) cats,
       (SELECT STRING_AGG(CAST(CONCAT(RTRIM(t.Equipment),'|',REPLACE(REPLACE(RTRIM(t.Description),'|','/'),';',','),'|',CAST(t.m365 AS bigint),'|',CAST(t.h365 AS bigint)) AS varchar(max)),';') FROM (SELECT TOP 12 * FROM u ORDER BY m365 DESC) t) top12,
       (SELECT STRING_AGG(CAST(CONCAT(FORMAT(Mth,'yyyy-MM'),'|',s,'|',CAST(hrs AS bigint)) AS varchar(max)),';') WITHIN GROUP (ORDER BY Mth, s) FROM hm) hrsM,
       (SELECT STRING_AGG(CAST(CONCAT(FORMAT(Mth,'yyyy-MM'),'|',s,'|',CAST(maint AS bigint)) AS varchar(max)),';') WITHIN GROUP (ORDER BY Mth, s) FROM mm) maintM` },

    { name: 'labor', cols: ['labor'], sql: `
SELECT STRING_AGG(CAST(CONCAT(x.m,'|',x.s,'|',x.reg,'|',x.ot,'|',x.amt,'|',x.people) AS varchar(max)),';') WITHIN GROUP (ORDER BY x.m, x.s) labor
FROM (SELECT FORMAT(h.PostDate,'yyyy-MM') m, CASE h.TaxState WHEN 'CA' THEN 'CA' WHEN 'TX' THEN 'TX' ELSE 'CO' END s,
        CAST(SUM(CASE WHEN c.Factor<=1 THEN h.Hours ELSE 0 END) AS bigint) reg, CAST(SUM(CASE WHEN c.Factor>1 THEN h.Hours ELSE 0 END) AS bigint) ot,
        CAST(SUM(h.Amt) AS bigint) amt, COUNT(DISTINCT h.Employee) people
      FROM bPRTH h JOIN bPREC c ON c.PRCo=h.PRCo AND c.EarnCode=h.EarnCode
      WHERE h.PRCo=1 AND h.PostDate>='${d.D12}' AND h.PostDate<='${d.ASOF}' AND (h.EarnCode IN (1,29) OR c.Factor>1) AND h.Hours<>0
      GROUP BY FORMAT(h.PostDate,'yyyy-MM'), CASE h.TaxState WHEN 'CA' THEN 'CA' WHEN 'TX' THEN 'TX' ELSE 'CO' END) x` },

    { name: 'closed months', cols: ['glClosed', 'subClosed', 'payroll'], sql: `
SELECT FORMAT(LastMthGLClsd,'yyyy-MM') glClosed, FORMAT(LastMthSubClsd,'yyyy-MM') subClosed, (SELECT FORMAT(MAX(PREndDate),'yyyy-MM-dd') FROM bPRTH WHERE PRCo=1 AND PREndDate<='${d.ASOF}') payroll FROM bGLCO WHERE GLCo=1` },
  ].map((q) => Object.assign(q, { sql: q.sql.trim() }));
}

module.exports = { queries, dates };
