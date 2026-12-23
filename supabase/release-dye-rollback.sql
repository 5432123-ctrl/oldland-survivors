-- 角色染色還原（第一層，幾秒內生效）：關閉正式站的染色功能。可重複執行。
-- 效果：莉娜不再賣染色劑（shop_buy 回 off）、染色坊打不開、所有人的角色顯示回原本的顏色（下次進村莊或重新整理後）。
-- 不刪任何東西：玩家背包裡的染色劑、dyes 表裡保存的配色都留著，重新套 release-dye.sql 就原樣回來。不必退回用戶端；
--   loot 設定裡的染色劑（stack.dye、shop.dia.dye）留著不刪：已經有玩家持有染色劑，而且開關關著時本來就買不到。
-- 第二層（只有伺服器函式本身出問題才用）：patch-dye-rollback.sql，把四個既有函式退回染色前，配色資料仍保留。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '角色染色還原：關閉正式站', true);
update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now() where k = 'dye';
commit;
select (select v -> 'on' from public.game_config where k = 'dye') as dye_on, (select count(*) from public.dyes) as dyes_rows_kept;
