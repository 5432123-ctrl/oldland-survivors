-- v1.20.1 世界 BOSS v2.1 正式發布（兩個資料庫都套：內測服＋Beta 的共用庫、公開測試服的庫）。可重複執行。
-- 前提：先套新版 patch-wb.sql（_wb_sim／兩個參數的 _wb_next、_wb_cur 80 分鐘、wb_join 的最低版本檢查），而且今晚的場次已經結算完、沒有進行中的場次。
-- 內容：
--   * 每週場改成活動時段 20:00～21:00：開戰後 3275 秒內古龍活著就能進場（最後 75 秒不收新人）；每次討伐 15 分鐘的節奏在服務程式裡（wb-sim.mjs 的 wave／rest）。
--   * 最低用戶端版本 'wb'.cv = 295（兩站）：v1 的頁面不能進入 v2 伺服器的場次，會被要求重新整理。
--   * 古龍生命提高（創辦人 2026-12-20：第一場 7 人 4 分鐘就打倒，太弱）：v2 的生命基準 sim.v2.perHp = 1200000（20 人約 2400 萬、10 人以下約 1700 萬、50 人約 3800 萬）；之後直接改這個值就能調，不必重新部署。
--   * 開關（on）、獎勵（rw）、第一版的生命欄位（sim.perHp／hpN／hpExp／minN）都不動。
-- 還原：release-wb21-rollback.sql（同時要把 VPS 的服務換回 v1）。
begin;
update public.game_config
   set v = jsonb_set(v, '{sim}', coalesce(v -> 'sim', '{}'::jsonb) || '{"limit":3275,"late":3200}'::jsonb
                                    || jsonb_build_object('v2', coalesce(v -> 'sim' -> 'v2', '{}'::jsonb) || '{"perHp":1200000}'::jsonb))
           || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":295,"beta":295}'::jsonb),
       updated_at = now()
 where k = 'wb';
commit;
select v -> 'on' as "on", v -> 'sim' as sim, v -> 'sim2' as sim2, v -> 'cv' as cv from public.game_config where k = 'wb';
