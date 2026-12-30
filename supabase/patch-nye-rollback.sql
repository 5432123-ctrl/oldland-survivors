-- 復原 patch-nye.sql（T-NYE）：移除兩個函式與活動設定。頁面問不到函式時照固定時程演出（要取消演出請先保留函式並設 off）。由 tools/gen-patch-nye.mjs 產生。
begin;
drop function if exists public.gm_nye_test(integer);
drop function if exists public.nye_info();
delete from public.game_config where k = 'nye';
commit;
