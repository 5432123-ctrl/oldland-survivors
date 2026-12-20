-- OLDLAND Survivors 資料庫更新：世界 BOSS「血月降臨」（PLAN-006）的還原。由 tools/gen-patch-wb.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料，不修改任何既有函式。
-- 移除世界 BOSS 的函式與設定；wb_keys／wb_events／wb_joins／wb_rewards 四張資料表保留（紀錄不刪）。

drop function if exists public._wb_cfg();
drop function if exists public._wb_cur(p_env text);
drop function if exists public._wb_hex(p text);
drop function if exists public._wb_mode(p_env text);
drop function if exists public._wb_need(p_uid uuid);
drop function if exists public._wb_next(p_now timestamp with time zone);
drop function if exists public._wb_next(p_now timestamp with time zone, p_env text);
drop function if exists public._wb_roll(p_res text, p_tier integer, p_brk integer, p_cls text);
drop function if exists public._wb_settle(p_ev uuid, p_result jsonb);
drop function if exists public._wb_sim(p_env text);
drop function if exists public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb);
drop function if exists public.wb_info();
drop function if exists public.wb_join();
drop function if exists public.wb_svc(p_what text, p_arg jsonb);
drop function if exists public.wb_test(p_in integer, p_gather integer);
delete from public.game_config where k = 'wb';
