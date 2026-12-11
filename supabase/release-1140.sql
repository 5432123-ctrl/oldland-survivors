-- v1.14.0 正式發布：開放多人團隊討伐（哥布林王）給正式站所有玩家。
-- 只改 game_config 'raid' 的 on.prod（off → all）；函式、資料表、數值、掉落、價格都不動。可重複執行。
-- 前提：patch-raid.sql、patch-raid-log.sql、patch-raid-grace.sql、patch-raid-v2.sql、patch-raid-fast.sql 都已套用（2026-12-11 已確認）。
-- 還原：release-1140-rollback.sql（關回 off；已經發出的獎勵保留在玩家身上）。
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'raid';
commit;
