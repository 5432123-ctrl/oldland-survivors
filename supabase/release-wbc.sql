-- 血月古龍狩獵寶箱（T-W03）正式開放。兩個資料庫都套（內測服＋Beta 的共用庫、公開測試服的庫）。可重複執行。待創辦人驗收授權後才執行。
-- 前提（依序）：
--   1. patch-wbc.sql 已套用（兩庫）；
--   2. loot.sql（新版：loot 設定多了 wbchest 的品質與堆疊）已套用——否則信件與背包不認得寶箱；
--   3. 用戶端 ?v=299 已部署到這一站，而且不在世界 BOSS 活動時段（週日 19:30～21:30 不做）。
-- 內容：
--   * 寶箱開放（wb.chest.on.prod = all）：之後的討伐成功場次，有效貢獻的冒險者都拿到寶箱；貢獻第一另外保留現場掉落與拾取獎勵。
--   * 世界 BOSS 最低用戶端版本 'wb'.cv.prod = 299：舊頁面不能進新場次（不認得寶箱的頁面不會領到寶箱）。
-- 還原：release-wbc-rollback.sql（寶箱關閉、cv 回 295；已經發出的寶箱留在玩家身上，之後重新開放時照常能開）。
begin;
update public.game_config
   set v = jsonb_set(v, '{chest,on,prod}', '"all"') || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":299}'::jsonb),
       updated_at = now()
 where k = 'wb' and v ? 'chest';
commit;
select v -> 'chest' -> 'on' as chest_on, v -> 'chest' -> 'pq' as pq, v -> 'cv' as cv, (select (v -> 'items' -> 'wbchest') is not null from public.game_config where k = 'loot') as loot_ok from public.game_config where k = 'wb';
