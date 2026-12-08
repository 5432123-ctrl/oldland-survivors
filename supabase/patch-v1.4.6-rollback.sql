-- OLDLAND Survivors 資料庫還原 v1.4.6 → v1.4.5。由 tools/gen-patch-146.mjs 產生，請勿手動修改。可重複執行。只刪除唯讀查詢 dg_fast_get()。
begin;
drop function if exists public.dg_fast_get();
commit;
