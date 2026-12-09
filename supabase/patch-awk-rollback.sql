-- 還原 patch-awk.sql（v1.10.0 高階強化覺醒的展示憑證與 Beta 試穿）：刪掉函式、設定與試穿欄位。玩家資產不受影響（覺醒能力不寫進存檔）
begin;
drop function if exists public.awk_test_set(integer);
drop function if exists public.awk_show_ok(jsonb);
drop function if exists public.awk_state();
drop function if exists public._awk_tok(text, text, integer, date);
drop function if exists public._awk_code(jsonb, integer);
drop function if exists public._awk_on(text);
alter table public.soul_tdia drop constraint if exists soul_tdia_awt_chk;
alter table public.soul_tdia drop column if exists awt;
delete from public.game_config where k = 'awk';
commit;
