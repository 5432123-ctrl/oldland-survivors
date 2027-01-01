-- OLDLAND Survivors v2.2.0：血月古龍全面重整——正式發布（兩個資料庫都套：內測服＋Beta 的共用庫、公開服的庫）。可以重複執行。
-- 前提：先套 patch-wbx.sql 與新版 loot.sql；世界 BOSS 服務（VPS）已換成新版；沒有進行中的場次。創辦人 2027-01-01 授權（這週日 1/3 20:00 首次討伐）。
--   1. 古龍專屬額外掉落對所有玩家開放：ex.on.prod = all、ex.on.beta = all；拿掉 Beta 驗收用的機率 ex.bp（正式機率 ex.p 不動：武器箱 0.5%／防具箱 1%／寵物 1%）
--   2. 世界 BOSS 最低頁面版本 cv = 404（兩站）：舊頁面不認得弱點、護鱗、月石共鳴的封包
--   3. 每週場開關 on.prod = all（公開服原本是 off：開服後還沒開放；內測服原本就是 all）。on.beta 不動。排程（dow／hh／mm：週日 20:00）、獎勵（rw）、狩獵寶箱（chest）、生命（sim）都不動
-- 還原：release-wbx-rollback.sql（同時要把 VPS 的服務換回舊版）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v2.2.0 血月古龍全面重整：正式發布', true);
update public.game_config
   set v = (jsonb_set(v #- '{ex,bp}', '{ex,on}', '{"prod":"all","beta":"all"}'::jsonb, true)
            || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object(
                   'prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), 404), 'beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), 404)))
            || jsonb_build_object('on', (case when jsonb_typeof(v -> 'on') = 'object' then v -> 'on' else '{}'::jsonb end) || '{"prod":"all"}'::jsonb)),
       updated_at = now()
 where k = 'wb' and jsonb_typeof(v -> 'ex') = 'object';
commit;
select v -> 'on' as "on", v -> 'cv' as cv, v -> 'ex' as ex, v -> 'dow' as dow, v -> 'hh' as hh, v -> 'mm' as mm, public._wb_next(now(), 'prod') as next_prod from public.game_config where k = 'wb';
