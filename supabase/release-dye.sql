-- 角色染色正式開放（兩個資料庫都套：內測服＋Beta 的共用庫 odnhsczwyzajolgubmgg、公開測試服的庫 hgtxlzpjnnsxakbiwycr）。可重複執行。
-- 這是最後一步。前提（順序不能換）：
--   1. 已套 patch-dye.sql（有 game_config 'dye'、dyes 表、dye_* 函式）——公開測試服的庫還沒套過，要先套；
--   2. 三套環境的新版用戶端已經部署（舊頁面不認得染色劑，所以這個檔案最後才套）。
-- 內容：loot 設定補上染色劑（stack.dye = 99、shop.dia.dye = 500；不整份套 loot.sql，線上其他數值不動），
--   再把 'dye'.on.prod 改成 all（所有玩家，訪客也一樣）；Beta 維持 tester（Beta 只動測試錢包）。色票數量不動。
-- 還原：release-dye-rollback.sql（只關開關：玩家買的染色劑與已保存的配色都留著，重新開放後原樣回來）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '角色染色：正式開放', true);
do $$
begin
    if not exists (select 1 from public.game_config where k = 'dye') then raise exception '沒有 dye 設定：先套 patch-dye.sql'; end if;
    if to_regclass('public.dyes') is null then raise exception '沒有 dyes 表：先套 patch-dye.sql'; end if;
    if (select v -> 'shop' -> 'dia' from public.game_config where k = 'loot') is null or (select v -> 'stack' from public.game_config where k = 'loot') is null then raise exception 'loot 設定的格式不對（沒有 shop.dia 或 stack）'; end if;
end $$;
-- 染色劑這個道具：只在線上的 loot 設定補兩個值（疊加上限 99、莉娜售價 500 鑽石），已經有就不動；不整份覆寫 loot 設定（線上其他數值原樣保留）。
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{stack,dye}', coalesce(v -> 'stack' -> 'dye', '99'::jsonb)), '{shop,dia,dye}', coalesce(v -> 'shop' -> 'dia' -> 'dye', '500'::jsonb)), updated_at = now()
 where k = 'loot' and (v -> 'stack' -> 'dye' is null or v -> 'shop' -> 'dia' -> 'dye' is null);
update public.game_config
   set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), updated_at = now()
 where k = 'dye';
commit;
select (select v -> 'on' from public.game_config where k = 'dye') as dye_on, (select v ->> 'price' from public.game_config where k = 'dye') as price,
       (select v -> 'shop' -> 'dia' ->> 'dye' from public.game_config where k = 'loot') as shop_price, (select count(*) from public.dyes) as dyes_rows;
