-- v1.18.4 正式發布（使用者 2026-12-16 授權）：正式站啟用「團本無獎勵參與」，並要求團本用戶端版本 ≥ 233。
-- 先決條件：patch-raidnorw.sql 已套用，而且正式站已經在提供 ?v=233（舊版用戶端看不懂無獎勵規則，所以同時提高最低版本：
-- 舊版用戶端打開團本大廳會收到「請更新」，不會在不知道規則的情況下進入無獎勵挑戰；已經開打的舊版團本照舊結算，不受影響）。
-- 只改 game_config 'raid' 的 norw.on 與 cv；函式、資料表、BOSS 數值、掉落、價格、每週次數都不動。可重複執行。
-- 還原：release-1184-rollback.sql
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{norw,on}', '{"prod":"all","beta":"all"}'::jsonb), '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":233,"beta":233}'::jsonb),
       updated_at = now()
 where k = 'raid' and v ? 'norw'
   and (v -> 'norw' -> 'on' is distinct from '{"prod":"all","beta":"all"}'::jsonb
        or coalesce((v -> 'cv' ->> 'prod')::integer, 0) < 233 or coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 233);
select v -> 'norw' as raid_norw, v -> 'cv' as raid_cv from public.game_config where k = 'raid';
