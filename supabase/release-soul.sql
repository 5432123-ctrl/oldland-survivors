-- 魂魄附體・招魂保底・招魂卷軸 正式開放（T-SOULREL；建議版本 v1.24.0）。哪個資料庫要開放就套哪個：
--   內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr。可重複執行。
-- 這是最後一步。前提（順序不能換，缺一項這個檔會自己停下來）：
--   1. 已套 patch-raidsoul.sql、patch-soulwbpvp.sql、patch-soulpity.sql（公開測試服三個都還沒套）；
--   2. 掉落設定認得招魂卷軸 sscn／ssch（patch-soulpity.sql 已帶入；新的 loot.sql 內容相同）；
--   3. 新版用戶端已經部署（SOULC_PUBLIC = true），下面的 rv 改成這次發布的 ?v=；
--   4. 這個站的競技場驗證服務已經換成新的 pvpcore.js（VPS：/opt/oldland-pvp 更新後重啟 oldland-pvp@int／@play，拿掉 Beta 的 drop-in）——
--      沒換就打開 tf.pvp，用戶端和驗證服務算出來的戰鬥會不一致，戰鬥全部驗證失敗。還沒換就把下面的 open_pvp 設成 false；
--   5. 競技場本身（T-PVP）還沒公告時，open_pvp 維持 true 或 false 由創辦人決定（魂魄在競技場雙方都附體、不消耗招魂幡）。
-- 內容：
--   * 'tf'.raid／wb／pvp／pity 的 prod → all（魂魄附體進團本、世界 BOSS、競技場；保底與招魂卷軸）；
--   * 最低用戶端版本：'raid'.cv.prod、'wb'.cv.prod、'pvp'.cv.prod 提高到 rv（團本位置封包多一格、世界 BOSS 名單的外觀字串多一段、競技場開場資料多 sc，舊頁面不能混進來）；
--   * 既有玩家的保底進度補算（只補正式站這一站；只補進度、不補發魂魄；已經有進度的計數不動）。
-- 還原：release-soul-rollback.sql（只關開關；進度、卷軸、已收服的魂魄都留著）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '魂魄附體・招魂保底・招魂卷軸：正式開放', true);
do $$
declare
    rv       constant integer := 344;      -- ★ 發布時填這次的 ?v=（例如 345）；0＝還沒填，會停下來
    open_pvp constant boolean := true;    -- ★ 這個站的競技場驗證服務已經換成新核心才能是 true
    c  jsonb := (select v from public.game_config where k = 'tf');
    lc jsonb := (select v from public.game_config where k = 'loot');
begin
    if rv <= 0 then raise exception '先把 rv 改成這次發布的 ?v='; end if;
    if c is null or not (c ? 'raid' and c ? 'wb' and c ? 'pvp' and c ? 'pvpc' and c ? 'pity' and c ? 'pityc' and c ? 'ssc') then raise exception '缺少 tf 的設定：先套 patch-raidsoul.sql、patch-soulwbpvp.sql、patch-soulpity.sql'; end if;
    if to_regprocedure('public.raid_soul(uuid, text, integer)') is null and not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'raid_soul') then raise exception '沒有 raid_soul：先套 patch-raidsoul.sql'; end if;
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'wb_join_soul') then raise exception '沒有 wb_join_soul：先套 patch-soulwbpvp.sql'; end if;
    if to_regclass('public.soul_pity') is null or to_regprocedure('public._soul_pity_backfill(text, boolean)') is null then raise exception '沒有 soul_pity：先套 patch-soulpity.sql'; end if;
    if not ((lc -> 'items') ? 'sscn' and (lc -> 'items') ? 'ssch' and (lc -> 'stack') ? 'sscn' and (lc -> 'stack') ? 'ssch') then raise exception '掉落設定還不認得招魂卷軸：先套新的 loot.sql'; end if;
    if (lc -> 'items' -> 'sscn') ? 'sell' or (lc -> 'val') ? 'sscn' or (lc -> 'val') ? 'ssch' then raise exception '招魂卷軸不該有賣價'; end if;
    if coalesce(c -> 'on' ->> 'prod', 'off') <> 'all' then raise exception '招魂系統在正式站還沒開放（tf.on.prod）'; end if;
    update public.game_config set v = v || jsonb_build_object(
            'raid', coalesce(v -> 'raid', '{}'::jsonb) || '{"prod":"all"}'::jsonb,
            'wb',   coalesce(v -> 'wb', '{}'::jsonb) || '{"prod":"all"}'::jsonb,
            'pvp',  coalesce(v -> 'pvp', '{}'::jsonb) || jsonb_build_object('prod', case when open_pvp then 'all' else 'off' end),
            'pity', coalesce(v -> 'pity', '{}'::jsonb) || '{"prod":"all"}'::jsonb), updated_at = now()
     where k = 'tf';
    update public.game_config set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object('prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), rv))), updated_at = now()
     where k in ('raid', 'wb', 'pvp');
end $$;
select public._soul_pity_backfill('prod', false) as backfill;
commit;
select (select jsonb_build_object('on', v -> 'on', 'raid', v -> 'raid', 'wb', v -> 'wb', 'pvp', v -> 'pvp', 'pity', v -> 'pity', 'pityc', v -> 'pityc') from public.game_config where k = 'tf') as tf,
       (select jsonb_object_agg(k, v -> 'cv') from public.game_config where k in ('raid', 'wb', 'pvp')) as cv,
       (select count(*) from public.soul_pity where env = 'prod') as prod_pity_rows,
       (select count(*) from public.pvp_keys where env = 'prod' and revoked_at is null) as prod_pvp_keys;
