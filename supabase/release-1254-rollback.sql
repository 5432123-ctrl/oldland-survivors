-- 還原 v1.25.4 的世界公告規則（只關正式站開關，函式留著＝回到舊規則；Beta 維持）。兩個資料庫各套一次。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原 v1.25.4 世界公告規則', true);
update public.game_config set v = jsonb_set(v, '{new,prod}', '"off"'), updated_at = now() where k = 'bc';
commit;
select v as bc from public.game_config where k = 'bc';
