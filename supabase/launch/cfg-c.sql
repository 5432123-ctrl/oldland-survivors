-- 開發線 C（團本伺服器主持，P0-15）：已在線上的 game_config 'raid' 要補的設定。可重複執行；由整合／上線時決定執行時間。
-- 1) 補上開關（已有就不動）。兩站都先關閉＝維持原本的流程。
update public.game_config set v = v || '{"srv":{"on":{"prod":"off","beta":"off"},"stale":15}}'::jsonb where k = 'raid' and not (v ? 'srv');
-- 2) 服務裝好、登記金鑰、確認 raid_keys.last_at 每幾秒更新之後才開（先 Beta、再正式）。同時把該站的 raid.cv 提高到含這個功能的 ?v，舊版頁面不能加入伺服器主持的隊伍：
-- update public.game_config set v = jsonb_set(jsonb_set(v, '{srv,on,beta}', '"tester"'), '{cv,beta}', '<新的 ?v>') where k = 'raid';
-- update public.game_config set v = jsonb_set(jsonb_set(v, '{srv,on,prod}', '"all"'), '{cv,prod}', '<新的 ?v>') where k = 'raid';
-- 3) 緊急關閉（之後新開戰的隊伍回到原本的流程；進行中的場次不變）：
-- update public.game_config set v = jsonb_set(v, '{srv,on,prod}', '"off"') where k = 'raid';
