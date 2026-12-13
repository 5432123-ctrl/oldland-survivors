-- 舊版小王魂魄退役・回復（2026-12-13）。依要回復的站別執行其中一段（不要兩段一起），可重複執行（轉換紀錄已經清空時什麼都不做）。
-- 1. 把那一站轉換過的魂魄改回來（收服紀錄、魂魄庫；回傳 short = 轉換後已經被融合掉、扣不回來的數量，請 GM 另外處理）
-- 2. 套回舊的掉落設定（還有 gking／warden 的 tf.forms）：
--      Beta：git show e1dfc4b:supabase/loot-beta.sql（v=193 的版本）
--      正式站：發布前的 supabase/loot.sql（發布紀錄會寫明 commit）
--    並把用戶端退回對應的版本。只做第 1 步不做第 2 步，舊魂魄會回到收服清單，但招魂池與入體仍然不認得它們。
-- 3. 轉換函式與紀錄表可以留著（不會自己執行）；要完全移除時執行最後一段。
begin;
-- Beta：
select public._soul_retire_undo('beta') as undo;
-- 正式站（發布後才需要；改用這一行）：
-- select public._soul_retire_undo('prod') as undo;
commit;
-- 完全移除（確定不再需要回復紀錄時）：
-- drop function if exists public._soul_retire(text); drop function if exists public._soul_retire_undo(text); drop table if exists public.soul_retire_log;
