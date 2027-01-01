-- OLDLAND Survivors：血月古龍全面重整——Beta 驗收設定（只影響 Beta 站）。先套 patch-wbx.sql 與 loot-beta.sql。可以重複執行。
-- 在 OLDLAND 專用的 Supabase 專案（內測服＋Beta：odnhsczwyzajolgubmgg）執行；不要在公開測試服執行。
--   1. Beta 的世界 BOSS 最低頁面版本 403（舊頁面不認得弱點、護鱗、月石共鳴的封包）
--   2. 只在 Beta 用的驗收機率 ex.bp：武器箱／防具箱／寵物各 30%（正式機率 ex.p 不動：0.5%／1%／1%）。驗收完用 release-wbx-beta-rollback.sql 拿掉
--   3. Beta 的世界 BOSS 開關 on.beta = tester（套用前是 off）：測試玩家／GM 才能用「測試場」驗收；Beta 每週日 20:00 的場次也只有測試玩家看得到
-- 不動：正式站開關（ex.on.prod = off）、每週場排程、內測服的最低版本。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '血月古龍全面重整：Beta 驗收設定', true);
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object('beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), 403)), true),
                     '{ex,bp}', '{"w":0.3,"a":0.3,"p":0.3}'::jsonb, true)
           || jsonb_build_object('on', (case when jsonb_typeof(v -> 'on') = 'object' then v -> 'on' else '{}'::jsonb end) || '{"beta":"tester"}'::jsonb), updated_at = now()
 where k = 'wb' and jsonb_typeof(v -> 'ex') = 'object';
commit;
select v -> 'on' as "on", v -> 'cv' as cv, v -> 'ex' as ex, v -> 'sim' as sim, v -> 'sim2' as sim2 from public.game_config where k = 'wb';
