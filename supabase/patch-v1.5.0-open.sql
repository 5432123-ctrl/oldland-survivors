-- OLDLAND Survivors 資料庫更新：v1.5.0 玩家市集正式開放（第二步：全服重啟執行後）。由 tools/gen-patch-v150.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-stall3.sql 已執行。
-- 開放設定：正式站所有玩家（訪客與 Google 登入相同）都能擺攤與購買；Beta 站維持只有測試玩家（Beta 的攤位只在 Beta 看得到、買得到）。
-- 租金 500、手續費 5%、營業 24 小時、最多 8 件、每人一個攤位、位置規則都不動。不改任何資料表、存檔、信件、帳號、攤位。
-- 前提：patch-v1.5.0.sql 已執行（舊的 _stall_on 看不懂依站別的設定，會把擺攤整個關掉）。
begin;
update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"env":["prod","beta"]}'::jsonb where k = 'stall' and jsonb_typeof(v -> 'on') = 'string';
commit;
