-- v1.19.0 正式發布：自動狩獵對所有玩家開放（hunt.on.prod → all）。
-- 只改 game_config 'hunt' 的 on.prod；每日免費時間（free_s 3600）、不限時（unl：兩站都 off）、月卡天數與鑽石、函式、資料表、掉寶、價格都不動。可重複執行。
-- 前提：這個資料庫已經套用 supabase/patch-hunt.sql（第三版，SHA-256 0521e17e…8167）。
--   內測服＋Beta（odnhsczwyzajolgubmgg）：2026-12-19 約 09:50 UTC 已套用。
--   公開測試服（hgtxlzpjnnsxakbiwycr）：發布當天先套用 patch-hunt.sql，再執行這個檔案。
-- 開放之後：只有親自通關過的副本與難度能自動狩獵（hunt_run_start 檢查 run_firsts）；GM 可以用信件寄冒險者月卡（gm_mail_send 解除「只能寄給測試帳號」）。
-- 沒有任何收費或購買功能；不會寄出任何月卡。
-- 不重啟：舊版頁面沒有自動狩獵，照常手動出征；重新整理後才看得到。
-- 還原：release-1190-rollback.sql（關回 off，正在跑的自動狩獵照常結算，之後不能再開始）。
begin;
select set_config('ol.reason', 'v1.19.0 自動狩獵正式開放', true);
update public.game_config
   set v = jsonb_set(v, '{on,prod}', '"all"'::jsonb), updated_at = now()
 where k = 'hunt' and v ? 'on' and coalesce(v -> 'on' ->> 'prod', 'off') <> 'all';
commit;
select v as hunt, (select count(*) from public.mcard_log) as mcard_log,
       (select count(*) from public.mail_batches b where b.items::text like '%"mcard%') as mcard_mails
  from public.game_config where k = 'hunt';
