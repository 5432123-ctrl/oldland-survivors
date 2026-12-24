-- v1.24.1 正式開放：裝備鎖＋魂魄批量合成、新的融合晉升率與保底（T-FIX1224）。哪個資料庫要開放就套哪個，可重複執行。
--   內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr。
-- 前提：1. 已套 patch-gearsoul.sql；2. 新版用戶端（?v= 不小於 rv）已經部署。
-- 內容：gearlock.on.prod → all；tf.fz.prod ＝ 和 Beta 相同的規則＋最低用戶端版本 cv（還沒更新的頁面融合時會請玩家重新整理，不扣任何東西）。
--   不動任何存檔、魂魄庫、保底進度（soul_pity）。招魂的機率與保底不變。
-- 還原：release-gearsoul-rollback.sql。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.24.1：裝備鎖、魂魄批量合成與新保底正式開放', true);
do $$
declare
    rv constant integer := 347; -- 這次發布的 ?v=
    c  jsonb := (select v from public.game_config where k = 'tf');
begin
    if to_regprocedure('public.gear_lock(integer, boolean, integer)') is null or to_regprocedure('public._soul_fz()') is null or (select prosrc from pg_proc where oid = to_regprocedure('public.soul_fuse(jsonb, integer, text)')) not like '%''cv''%' then raise exception '先套 patch-gearsoul.sql'; end if;
    if coalesce(c -> 'pity' ->> 'prod', 'off') <> 'all' then raise exception '保底在正式站還沒開放（tf.pity.prod）'; end if;
    if c -> 'fz' -> 'beta' is distinct from '{"up":[0.20,0.12,0.11,0.10],"pity":[0,20,20,20],"mx":400}'::jsonb then raise exception 'tf.fz.beta 和驗收過的規則不同'; end if;
    update public.game_config set v = jsonb_set(v, '{fz,prod}', (v -> 'fz' -> 'beta') || jsonb_build_object('cv', rv)), updated_at = now() where k = 'tf';
    update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'gearlock';
end $$;
commit;
select (select v -> 'on' from public.game_config where k = 'gearlock') as gearlock, (select v -> 'fz' from public.game_config where k = 'tf') as fz, (select count(*) from public.soul_pity) as pity_rows, (select sum(n) from public.soul_pity) as pity_sum;
