-- v1.21.0 正式發布：正式站開放戰友（friend.on.prod → all）。訪客與 Google 帳號規則相同（有名字、沒停權就能用）。
-- 只改 game_config 'friend' 的 on.prod；函式、資料表、上限（50／30／20／30）、冷卻 72 小時、失效 14 天、Beta 設定都不動。可重複執行。
-- 前提：patch-friend.sql 已套用（2026-12-14，已確認）。
-- 不重啟、不設最低版本：舊版用戶端沒有戰友按鈕，照常遊玩；戰友只用新函式，不影響結算與資產。
-- 還原：release-1210-rollback.sql。
begin;
update public.game_config
   set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now()
 where k = 'friend' and v ? 'on';
commit;
