-- 首次世界 BOSS 紀念補發（2026-12-20 週日 20:00 與 21:00 兩場正式場次）：每位有實際作戰貢獻（評價 tier ≥ 1）的玩家一個血月古龍狩獵寶箱，GM 信件寄送。
--   兩場都參加也只發一個（wb_memo 的 tag＋玩家是主鍵；重跑會跳過已發的人）。不動原本的獎勵。停權帳號、沒有存檔的帳號不發。
--   發放紀錄：wb_memo（每人一筆：信件編號、參加的場次）、mail_batches（一批，收件人數）、audit_log（wb_memo_grant）。
-- 兩個資料庫各自執行（內測服＋Beta 的共用庫只取正式站 env = 'prod' 的場次；公開測試服的庫同樣）。
-- 第一步（現在就可以跑，唯讀）：列出場次與預估人數。第二步（待創辦人授權、release-wbc.sql 之後、玩家已更新到 ?v=299）：把 p_dry 改成 false 再跑一次。
select e.id, e.kind, e.t0 at time zone 'Asia/Taipei' as t0_tpe, e.state, e.res,
       (select count(*) from public.wb_joins j where j.ev = e.id) as joined,
       (select count(*) from public.wb_rewards w where w.ev = e.id and w.tier >= 1) as tier1
  from public.wb_events e
 where e.env = 'prod' and e.kind <> 'test'
   and e.t0 >= timestamptz '2026-12-20 19:30+08' and e.t0 < timestamptz '2026-12-20 22:00+08'
 order by e.t0;
select public._wb_memo_grant('wb-first-1220',
    array(select e.id from public.wb_events e where e.env = 'prod' and e.kind <> 'test' and e.t0 >= timestamptz '2026-12-20 19:30+08' and e.t0 < timestamptz '2026-12-20 22:00+08'),
    '首次血月降臨・紀念寶箱',
    '感謝你參與 12 月 20 日第一次「血月降臨」，和大家一起迎戰血月古龍。這是給參戰冒險者的紀念：血月古龍狩獵寶箱一個。回到村莊後在背包開啟。這封信不會過期。',
    true) as dry_run;
