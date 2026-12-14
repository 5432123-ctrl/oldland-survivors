-- v1.20.0 正式發布：正式站開放聊天室團本招募（rec.on.prod → all），並要求團本用戶端版本 ≥ 215（cv.prod）。
-- 只改 game_config 'raid' 的 rec.on.prod 與 cv.prod；函式、資料表、BOSS 數值、掉落、價格、每週次數都不動。可重複執行。
-- 前提：patch-raidrec.sql 已套用（2026-12-14 約 06:59 UTC，已確認），而且正式站用戶端已經是 ?v=215。
-- 不重啟：正在進行的團本照常打完並結算（raid_end 不檢查版本）；舊版用戶端只是不能再開／加入新的團本，打開團本會被要求重新整理。
-- 還原：release-1200-rollback.sql。
begin;
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{rec,on,prod}', '"all"'), '{cv,prod}', '215'), updated_at = now()
 where k = 'raid' and v ? 'rec' and v ? 'cv';
commit;
