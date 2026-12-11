-- 訪客跨瀏覽器接續（patch-handoff.sql）的還原檔：移除 6 個函式與 handoffs 資料表。可重複執行。
-- 不影響任何帳號、登入狀態與玩家資料（接續單只是暫存的流程紀錄）；audit_log 的紀錄保留。
begin;
drop function if exists public.handoff_new(text, text, text);
drop function if exists public.handoff_cancel(text);
drop function if exists public.handoff_ack(text);
drop function if exists public.handoff_state(text);
drop function if exists public.handoff_claim(text, text, text);
drop function if exists public._handoff_roll(text);
drop table if exists public.handoffs;
commit;
notify pgrst, 'reload schema';
