-- 還原 v1.25.5 的藥水產出（只改正式站開關，函式留著＝恢復精英與團本給藥水；Beta 維持停止）。兩個資料庫各套一次。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原 v1.25.5 隨機藥水產出', true);
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'potdrop';
commit;
select v as potdrop from public.game_config where k = 'potdrop';
