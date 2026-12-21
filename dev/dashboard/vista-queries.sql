-- CEO Dashboard: the accounting queries. Read-only, Vista company 1. See README.md.
-- Before running, replace:  @ASOF  the day the figures are for        (2026-12-21)
--                           @Y1    the first day of that year          (2026-01-01)   @YE its last month (2026-12-01)
--                           @P1    the first day of the year before    (2025-01-01)
--                           @D12   the first of the month a year back  (2025-12-01)
--                           @T90 / @T365  90 and 365 days before @ASOF (2026-09-22 / 2025-12-22)
--                           @Q    the first of the month 2 months back (2026-10-01)
-- Each query returns strings of rows 'a|b|c' joined with ';'.

-- 1. pl: month | CA/TX/CO | revenue | job cost | overhead | other
SELECT STRING_AGG(CAST(CONCAT(FORMAT(x.Mth,'yyyy-MM'),'|',x.s,'|',x.rev,'|',x.cost,'|',x.ovh,'|',x.oth) AS varchar(max)), ';') WITHIN GROUP (ORDER BY x.Mth, x.s) pl
FROM (SELECT b.Mth, CASE a.Part2 WHEN '01' THEN 'CA' WHEN '02' THEN 'TX' ELSE 'CO' END s,
        CAST(SUM(CASE WHEN a.Part1 LIKE '4%' THEN -b.NetActivity ELSE 0 END) AS bigint) rev,
        CAST(SUM(CASE WHEN a.Part1 LIKE '5%' THEN b.NetActivity ELSE 0 END) AS bigint) cost,
        CAST(SUM(CASE WHEN a.Part1 LIKE '6%' OR a.Part1 LIKE '7%' THEN b.NetActivity ELSE 0 END) AS bigint) ovh,
        CAST(SUM(CASE WHEN a.Part1 LIKE '8%' OR a.Part1 LIKE '9%' THEN b.NetActivity ELSE 0 END) AS bigint) oth
      FROM bGLAC a JOIN bGLBL b ON b.GLCo=a.GLCo AND b.GLAcct=a.GLAcct
      WHERE a.GLCo=1 AND a.AcctType IN ('I','E') AND a.Part1 >= '4000' AND b.Mth >= '@P1' AND b.Mth <= '@YE'
      GROUP BY b.Mth, CASE a.Part2 WHEN '01' THEN 'CA' WHEN '02' THEN 'TX' ELSE 'CO' END) x;

-- 2. bal (account | name | balance), dec2025 (cash at the start of the year), cashMove (month | change in cash since then), ap (not due | 1-30 | 31-60 | over 60 days past due)
WITH bal AS (SELECT RTRIM(a.GLAcct) acct, a.Description d, CAST(ISNULL(y.BeginBal,0)+ISNULL(t.act,0) AS bigint) bal
             FROM bGLAC a LEFT JOIN bGLYB y ON y.GLCo=a.GLCo AND y.GLAcct=a.GLAcct AND y.FYEMO='@YE'
             OUTER APPLY (SELECT SUM(b.NetActivity) act FROM bGLBL b WHERE b.GLCo=a.GLCo AND b.GLAcct=a.GLAcct AND b.Mth>='@Y1' AND b.Mth<='@YE') t
             WHERE a.GLCo=1 AND (a.GLAcct LIKE '10%' OR RTRIM(a.GLAcct) IN ('1120-','1160-','1350-','2010-','2700-'))),
     mth AS (SELECT b.Mth, SUM(b.NetActivity) act FROM bGLBL b WHERE b.GLCo=1 AND b.GLAcct LIKE '10%' AND b.Mth>='@Y1' AND b.Mth<='@YE' GROUP BY b.Mth),
     run AS (SELECT Mth, SUM(act) OVER (ORDER BY Mth) cum FROM mth),
     ap AS (SELECT DATEDIFF(day,d.DueDate,'@ASOF') days, d.Amount FROM bAPTD d WHERE d.APCo=1 AND d.Status IN (1,2))
SELECT (SELECT STRING_AGG(CONCAT(acct,'|',d,'|',bal),';') FROM bal WHERE ABS(bal)>=1) bal,
       (SELECT CAST(SUM(y.BeginBal) AS bigint) FROM bGLYB y WHERE y.GLCo=1 AND y.GLAcct LIKE '10%' AND y.FYEMO='@YE') dec2025,
       (SELECT STRING_AGG(CONCAT(FORMAT(Mth,'yyyy-MM'),'|',CAST(cum AS bigint)),';') WITHIN GROUP (ORDER BY Mth) FROM run) cashMove,
       (SELECT CONCAT(CAST(SUM(CASE WHEN days<=0 THEN Amount ELSE 0 END) AS bigint),'|',CAST(SUM(CASE WHEN days BETWEEN 1 AND 30 THEN Amount ELSE 0 END) AS bigint),'|',CAST(SUM(CASE WHEN days BETWEEN 31 AND 60 THEN Amount ELSE 0 END) AS bigint),'|',CAST(SUM(CASE WHEN days>60 THEN Amount ELSE 0 END) AS bigint)) FROM ap) ap;

-- 3. aging (state | not due | 1-30 | 31-60 | 61-90 | over 90 | retainage | unapplied credits), late (state | customer | job | amount | days past due)
WITH o AS (SELECT l.ApplyMth, l.ApplyTrans, SUM(l.Amount) amt, SUM(l.Retainage) ret FROM bARTL l WHERE l.ARCo=1 GROUP BY l.ApplyMth, l.ApplyTrans HAVING ABS(SUM(l.Amount))>0.005),
     x AS (SELECT o.amt-o.ret open_, o.ret, DATEDIFF(day, ISNULL(h.DueDate,h.TransDate), '@ASOF') days, CASE LEFT(c.Department,1) WHEN '1' THEN 'CA' WHEN '2' THEN 'TX' ELSE 'CO' END s, RTRIM(h.Contract) Contract, h.CustGroup, h.Customer
           FROM o JOIN bARTH h ON h.ARCo=1 AND h.Mth=o.ApplyMth AND h.ARTrans=o.ApplyTrans LEFT JOIN bJCCM c ON c.JCCo=h.JCCo AND c.Contract=h.Contract)
SELECT (SELECT STRING_AGG(CONCAT(g.s,'|',g.cur,'|',g.d30,'|',g.d60,'|',g.d90,'|',g.old,'|',g.ret,'|',g.credits),';')
        FROM (SELECT s, CAST(SUM(CASE WHEN open_>0 AND days<=0 THEN open_ ELSE 0 END) AS bigint) cur, CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 1 AND 30 THEN open_ ELSE 0 END) AS bigint) d30,
                     CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 31 AND 60 THEN open_ ELSE 0 END) AS bigint) d60, CAST(SUM(CASE WHEN open_>0 AND days BETWEEN 61 AND 90 THEN open_ ELSE 0 END) AS bigint) d90,
                     CAST(SUM(CASE WHEN open_>0 AND days>90 THEN open_ ELSE 0 END) AS bigint) old, CAST(SUM(ret) AS bigint) ret, CAST(SUM(CASE WHEN open_<0 THEN open_ ELSE 0 END) AS bigint) credits FROM x GROUP BY s) g) aging,
       (SELECT STRING_AGG(CONCAT(t.s,'|',REPLACE(t.Name,'|','/'),'|',ISNULL(t.Contract,''),'|',t.amt,'|',t.days),';')
        FROM (SELECT TOP 12 x.s, m.Name, x.Contract, CAST(SUM(x.open_) AS bigint) amt, MAX(x.days) days FROM x JOIN bARCM m ON m.CustGroup=x.CustGroup AND m.Customer=x.Customer
              WHERE x.open_>0 AND x.days>30 GROUP BY x.s, m.Name, x.Contract ORDER BY SUM(x.open_) DESC) t) late;

-- 4. jobs: job | name | state | PM | contract | original contract | billed | received | retainage | cost | estimate | original estimate | cost in the last 3 months | start month | planned finish
SELECT STRING_AGG(CAST(CONCAT(RTRIM(j.Job),'|',REPLACE(RTRIM(j.Description),'|','/'),'|',CASE LEFT(c.Department,1) WHEN '1' THEN 'CA' WHEN '2' THEN 'TX' ELSE 'CO' END,'|',ISNULL(pm.Name,''),'|',CAST(c.ContractAmt AS bigint),'|',CAST(c.OrigContractAmt AS bigint),'|',CAST(c.BilledAmt AS bigint),'|',CAST(c.ReceivedAmt AS bigint),'|',CAST(c.CurrentRetainAmt AS bigint),'|',p.cost,'|',p.est,'|',p.origEst,'|',p.cost90,'|',FORMAT(c.StartMonth,'yyyy-MM'),'|',ISNULL(FORMAT(c.ProjCloseDate,'yyyy-MM-dd'),'')) AS varchar(max)), ';') WITHIN GROUP (ORDER BY j.Job) jobs
FROM bJCJM j JOIN bJCCM c ON c.JCCo=j.JCCo AND c.Contract=j.Contract LEFT JOIN bJCMP pm ON pm.JCCo=j.JCCo AND pm.ProjectMgr=j.ProjectMgr
CROSS APPLY (SELECT CAST(ISNULL(SUM(q.ActualCost),0) AS bigint) cost, CAST(ISNULL(SUM(q.CurrEstCost),0) AS bigint) est, CAST(ISNULL(SUM(q.OrigEstCost),0) AS bigint) origEst,
                    CAST(ISNULL(SUM(CASE WHEN q.Mth>='@Q' THEN q.ActualCost ELSE 0 END),0) AS bigint) cost90 FROM bJCCP q WHERE q.JCCo=j.JCCo AND q.Job=j.Job) p
WHERE j.JCCo=1 AND j.JobStatus=1 AND c.ContractAmt>0 AND j.Job NOT LIKE '00-%' AND (c.BilledAmt < c.ContractAmt*0.98 OR p.cost90 > 0 OR c.StartMonth >= DATEADD(month,-1,'@Q'));

-- 5. cats (category | name | machines | idle 90 days | hours 90 days | hours 12 months | repairs 12 months), top12 (machine | name | repairs | hours),
--    hrsM (month | state | hours charged to jobs), maintM (month | state | repairs)
WITH f AS (SELECT e.Equipment, e.Category, e.Description FROM bEMEM e WHERE e.EMCo=1 AND e.Status='A' AND e.Department='20' AND e.Category BETWEEN '500' AND '899'),
     h AS (SELECT r.Equipment, SUM(CASE WHEN r.ActualDate>='@T90' THEN r.TimeUnits ELSE 0 END) h90, SUM(r.TimeUnits) h365 FROM bEMRD r WHERE r.EMCo=1 AND r.ActualDate>='@T365' AND r.TimeUM='HRS' GROUP BY r.Equipment),
     c AS (SELECT d.Equipment, SUM(d.Dollars) m365 FROM bEMCD d WHERE d.EMCo=1 AND d.ActualDate>='@T365' AND d.EMCostType IN (1,2,3) GROUP BY d.Equipment),
     u AS (SELECT f.Equipment, f.Category, f.Description, ISNULL(h.h90,0) h90, ISNULL(h.h365,0) h365, ISNULL(c.m365,0) m365 FROM f LEFT JOIN h ON h.Equipment=f.Equipment LEFT JOIN c ON c.Equipment=f.Equipment),
     hm AS (SELECT r.Mth, CASE LEFT(cm.Department,1) WHEN '1' THEN 'CA' WHEN '2' THEN 'TX' ELSE 'CO' END s, SUM(r.TimeUnits) hrs FROM bEMRD r JOIN f ON f.Equipment=r.Equipment
            LEFT JOIN bJCJM jm ON jm.JCCo=r.JCCo AND jm.Job=r.Job LEFT JOIN bJCCM cm ON cm.JCCo=jm.JCCo AND cm.Contract=jm.Contract
            WHERE r.EMCo=1 AND r.Mth>='@D12' AND r.TimeUM='HRS' GROUP BY r.Mth, CASE LEFT(cm.Department,1) WHEN '1' THEN 'CA' WHEN '2' THEN 'TX' ELSE 'CO' END),
     mm AS (SELECT d.Mth, CASE RIGHT(RTRIM(d.GLTransAcct),2) WHEN '01' THEN 'CA' WHEN '02' THEN 'TX' ELSE 'CO' END s, SUM(d.Dollars) maint FROM bEMCD d JOIN f ON f.Equipment=d.Equipment
            WHERE d.EMCo=1 AND d.Mth>='@D12' AND d.EMCostType IN (1,2,3) GROUP BY d.Mth, CASE RIGHT(RTRIM(d.GLTransAcct),2) WHEN '01' THEN 'CA' WHEN '02' THEN 'TX' ELSE 'CO' END)
SELECT (SELECT STRING_AGG(CONCAT(g.Category,'|',RTRIM(g.d),'|',g.units,'|',g.idle,'|',g.h90,'|',g.h365,'|',g.m365),';')
        FROM (SELECT u.Category, MAX(k.Description) d, COUNT(*) units, SUM(CASE WHEN u.h90=0 THEN 1 ELSE 0 END) idle, CAST(SUM(u.h90) AS bigint) h90, CAST(SUM(u.h365) AS bigint) h365, CAST(SUM(u.m365) AS bigint) m365
              FROM u LEFT JOIN bEMCM k ON k.EMCo=1 AND k.Category=u.Category GROUP BY u.Category) g) cats,
       (SELECT STRING_AGG(CONCAT(RTRIM(t.Equipment),'|',RTRIM(t.Description),'|',CAST(t.m365 AS bigint),'|',CAST(t.h365 AS bigint)),';') FROM (SELECT TOP 12 * FROM u ORDER BY m365 DESC) t) top12,
       (SELECT STRING_AGG(CONCAT(FORMAT(Mth,'yyyy-MM'),'|',s,'|',CAST(hrs AS bigint)),';') WITHIN GROUP (ORDER BY Mth, s) FROM hm) hrsM,
       (SELECT STRING_AGG(CONCAT(FORMAT(Mth,'yyyy-MM'),'|',s,'|',CAST(maint AS bigint)),';') WITHIN GROUP (ORDER BY Mth, s) FROM mm) maintM;

-- 6. labor: month | state | regular hours | overtime hours | pay | people   (hourly only; totals, nobody named)
SELECT STRING_AGG(CONCAT(x.m,'|',x.s,'|',x.reg,'|',x.ot,'|',x.amt,'|',x.people),';') WITHIN GROUP (ORDER BY x.m, x.s) labor
FROM (SELECT FORMAT(h.PostDate,'yyyy-MM') m, CASE h.TaxState WHEN 'CA' THEN 'CA' WHEN 'TX' THEN 'TX' ELSE 'CO' END s,
        CAST(SUM(CASE WHEN c.Factor<=1 THEN h.Hours ELSE 0 END) AS bigint) reg, CAST(SUM(CASE WHEN c.Factor>1 THEN h.Hours ELSE 0 END) AS bigint) ot,
        CAST(SUM(h.Amt) AS bigint) amt, COUNT(DISTINCT h.Employee) people
      FROM bPRTH h JOIN bPREC c ON c.PRCo=h.PRCo AND c.EarnCode=h.EarnCode
      WHERE h.PRCo=1 AND h.PostDate>='@D12' AND h.PostDate<=DATEADD(day,10,'@ASOF') AND (h.EarnCode IN (1,29) OR c.Factor>1) AND h.Hours<>0
      GROUP BY FORMAT(h.PostDate,'yyyy-MM'), CASE h.TaxState WHEN 'CA' THEN 'CA' WHEN 'TX' THEN 'TX' ELSE 'CO' END) x;

-- books: the last closed months, for the "still open" note
SELECT FORMAT(LastMthGLClsd,'yyyy-MM') glClosed, FORMAT(LastMthSubClsd,'yyyy-MM') subClosed, (SELECT FORMAT(MAX(PREndDate),'yyyy-MM-dd') FROM bPRTH WHERE PRCo=1) payroll FROM bGLCO WHERE GLCo=1;
