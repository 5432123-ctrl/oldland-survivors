-- v1.18.3 正式發布（使用者授權後才執行）：正式站的團本要求用戶端版本 ≥ 227（封包簽章協定；同一隊都用同一版）。
-- 只改 game_config 'raid' 的 cv.prod；函式、資料表、BOSS 數值、掉落、價格、每週次數都不動。可重複執行。
-- 伺服器端的安全修正已由 patch-1183.sql 套用（共用資料庫，兩站同時生效）。還原：release-1183-rollback.sql
update public.game_config
   set v = jsonb_set(v, '{cv,prod}', '227'), updated_at = now()
 where k = 'raid' and coalesce((v -> 'cv' ->> 'prod')::integer, 0) < 227;
select v -> 'cv' as raid_cv from public.game_config where k = 'raid';
