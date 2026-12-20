-- v1.19.3 正式發布：單一操作權（T-A32～T-A35，後登入者取代前登入者）對內測服／公開測試服開放（seat.on.prod → all）。
-- 同一個交易一起設定各站的最低用戶端版本 seat.minv（prod 286、beta 286）：城鎮／登入畫面的舊版頁面約 45 秒內自動更新，
--   戰鬥中的舊版照常打完、照常結算（restart_state 只在城鎮與登入畫面輪詢；_rs_now 與結算不受影響），回城後才更新。
--   這段期間舊版的請求在帳號還沒有操作權紀錄時自動取得（舊版不會呼叫 seat_claim），不會被中斷。
-- 前提：這個資料庫已經套用 supabase/patch-seat.sql（ecbc8a9 版，86212 字元，SHA-256 8d8e07b8567e209c…），而且三套環境的用戶端已是 ?v=286。
--   內測服＋Beta（odnhsczwyzajolgubmgg）：2026-12-20 已套用（Beta 驗證期間）。
--   公開測試服（hgtxlzpjnnsxakbiwycr）：發布當天先套用 patch-seat.sql，再執行這個檔案（site = single：Beta 標頭也當正式站）。
-- 只改 game_config 'seat'；不改函式、資料表、存檔。不重啟。可重複執行。
-- 暫停（立即生效、不必還原函式）：release-1193-rollback.sql。完整還原：再加 patch-seat-rollback.sql。
begin;
select set_config('ol.reason', 'v1.19.3 單一操作權正式開放', true);
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'::jsonb), '{minv}', coalesce(v -> 'minv', '{}'::jsonb) || '{"prod":286,"beta":286}'::jsonb), updated_at = now()
 where k = 'seat' and v ? 'on';
commit;
select v as seat, (select count(*) from public.play_seats) as seats,
       public.restart_state('prod') ->> 'min_v' as prod_min_v, public.restart_state('beta') ->> 'min_v' as beta_min_v
  from public.game_config where k = 'seat';
