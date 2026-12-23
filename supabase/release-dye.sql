-- 角色染色正式開放（兩個資料庫都套：內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr）。可重複執行。
-- 這是最後一步。前提（順序不能換）：
--   1. 已套 patch-dye.sql（有 game_config 'dye'、dyes 表、dye_* 函式）——公開測試服的庫還沒套過，要先套；
--   2. 已套新版 loot.sql（道具 dye、莉娜的售價 shop.dia.dye）；
--   3. 三套環境的新版用戶端已經部署（舊頁面不認得染色劑，所以開關最後才開）。
-- 內容：只把 'dye'.on.prod 改成 all（所有玩家，訪客也一樣）；Beta 維持 tester（Beta 只動測試錢包）。售價、色票數量不動。
-- 還原：release-dye-rollback.sql（只關開關：玩家買的染色劑與已保存的配色都留著，重新開放後原樣回來）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '角色染色：正式開放', true);
do $$
begin
    if not exists (select 1 from public.game_config where k = 'dye') then raise exception '沒有 dye 設定：先套 patch-dye.sql'; end if;
    if to_regclass('public.dyes') is null then raise exception '沒有 dyes 表：先套 patch-dye.sql'; end if;
    if (select v -> 'shop' -> 'dia' ->> 'dye' from public.game_config where k = 'loot') is null then raise exception 'loot 設定沒有染色劑的售價：先套新版 loot.sql'; end if;
end $$;
update public.game_config
   set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), updated_at = now()
 where k = 'dye';
commit;
select (select v -> 'on' from public.game_config where k = 'dye') as dye_on, (select v ->> 'price' from public.game_config where k = 'dye') as price,
       (select v -> 'shop' -> 'dia' ->> 'dye' from public.game_config where k = 'loot') as shop_price, (select count(*) from public.dyes) as dyes_rows;
