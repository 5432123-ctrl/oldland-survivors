-- v1.22.0「奧蘭德的聖誕節」正式發布（兩個資料庫都套：內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr）。可重複執行。
-- 前提：已套 patch-xmas.sql（有 game_config 'xmas'、xmas_acct），新版用戶端（?v=311）與三個世界 BOSS 服務（oldland-wb@beta／int／play）已換成新版，而且沒有進行中的世界 BOSS 場次。
-- 內容：
--   * 聖誕節活動正式站開放：'xmas'.on.prod = all（Beta 維持 tester）。活動時間、掉落、門檻、商店、寵物都用 patch-xmas.sql 的預設，不動。
--   * 世界 BOSS 最低用戶端版本 'wb'.cv = 311（兩站）：新版服務送出的招式傷害是「佔最大生命的百分比」，舊頁面會當成固定數值，所以舊頁面不能進場，會被要求重新整理。
--   * 世界 BOSS 的生命基準在服務程式裡（wb-sim.mjs hp12 = 15,000,000、xmas-sim.mjs hp12 = 10,800,000）；要調整時設 'wb'.sim.v2.hp12，這裡不寫，維持程式預設。
-- 還原：release-xmas-rollback.sql（同時把用戶端退回 v1.21.0、VPS 的服務換回舊版）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.22.0 奧蘭德的聖誕節：正式開放', true);
do $$
begin
    if not exists (select 1 from public.game_config where k = 'xmas') then raise exception '沒有 xmas 設定：先套 patch-xmas.sql'; end if;
    if to_regclass('public.xmas_acct') is null then raise exception '沒有 xmas_acct：先套 patch-xmas.sql'; end if;
    if exists (select 1 from public.wb_events where state in ('open', 'run') and t0 > now() - interval '80 minutes') then raise exception '有進行中的世界 BOSS 場次，結束後再套'; end if;
end $$;
update public.game_config
   set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), updated_at = now()
 where k = 'xmas';
update public.game_config
   set v = v || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":311,"beta":311}'::jsonb), updated_at = now()
 where k = 'wb';
commit;
select (select v -> 'on' from public.game_config where k = 'xmas') as xmas_on, (select v ->> 't0' from public.game_config where k = 'xmas') as t0,
       (select v -> 'cv' from public.game_config where k = 'wb') as wb_cv, (select v -> 'on' from public.game_config where k = 'wb') as wb_on;
