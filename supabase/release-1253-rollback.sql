-- 還原 v1.25.3 的扣時規則（只關開關，函式留著＝正式站回到舊規則；Beta 維持）。兩個資料庫各套一次。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原 v1.25.3 自動狩獵扣時規則', true);
update public.game_config set v = jsonb_set(v, '{fair,prod}', '"off"'), updated_at = now() where k = 'hunt' and v ? 'fair';
commit;
select v -> 'fair' as fair from public.game_config where k = 'hunt';
