-- 非同步 PVP 競技場＋稱號收藏正式開放（哪個資料庫要開放就套哪個；內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr）。可重複執行。
-- 這是最後一步。前提（順序不能換）：
--   1. 已套 patch-pvp.sql（有 game_config 'pvp'／'titles'、pvp_*／title_* 資料表與函式）；
--   2. 這個站的驗證服務已經在跑，而且登記了金鑰（node tools/pvp/pvp-key.mjs）——沒有驗證服務，戰鬥只會停在「等待驗證」；
--   3. 新版用戶端已經部署（有需要時先把 'pvp'.cv.prod 設成最低的 ?v= 版本）；
--   4. 每週獎勵（稱號＋鑽石）已經由創辦人確認。
-- 內容：把 'pvp'.on.prod 與 'titles'.on.prod 改成 all（所有玩家，訪客也一樣）；Beta 維持原樣（Beta 的獎勵只進測試錢包）。
--   正式站的排行榜只屬於一般玩家：開放前如果有測試帳號／GM 留在正式站的排行榜上（例如先用 tester 模式試過），這裡把他們移出並把名次補齊；戰鬥紀錄不動。
-- 還原：release-pvp-rollback.sql（只關開關：排行榜、戰績、稱號收藏都留著，重新開放後原樣回來）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '競技場與稱號收藏：正式開放', true);
do $$
begin
    if not exists (select 1 from public.game_config where k = 'pvp') or not exists (select 1 from public.game_config where k = 'titles') then raise exception '沒有 pvp／titles 設定：先套 patch-pvp.sql'; end if;
    if to_regclass('public.pvp_ladder') is null or to_regclass('public.title_owned') is null then raise exception '沒有 pvp_ladder／title_owned 表：先套 patch-pvp.sql'; end if;
    if to_regprocedure('public.pvp_svc(text, jsonb)') is null then raise exception '沒有 pvp_svc：先套 patch-pvp.sql'; end if;
    if not exists (select 1 from public.pvp_keys where env = 'prod' and revoked_at is null) then raise notice '注意：這個資料庫還沒有登記正式站的驗證服務金鑰，戰鬥會停在等待驗證'; end if;
end $$;
delete from public.pvp_ladder l using public.profiles p where l.env = 'prod' and p.id = l.user_id and p.role <> 'player';
update public.pvp_ladder l set rk = z.r
  from (select user_id, row_number() over (order by rk)::integer as r from public.pvp_ladder where env = 'prod') z
 where l.env = 'prod' and l.user_id = z.user_id and l.rk <> z.r;
update public.game_config
   set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), updated_at = now()
 where k in ('pvp', 'titles');
commit;
select (select v -> 'on' from public.game_config where k = 'pvp') as pvp_on, (select v -> 'on' from public.game_config where k = 'titles') as titles_on,
       (select v -> 'cv' from public.game_config where k = 'pvp') as pvp_cv, (select count(*) from public.pvp_ladder where env = 'prod') as prod_ladder,
       (select count(*) from public.pvp_keys where env = 'prod' and revoked_at is null) as prod_keys;
