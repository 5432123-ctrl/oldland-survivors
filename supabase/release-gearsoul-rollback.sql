-- release-gearsoul.sql 的還原：正式站關閉上鎖、融合回到 v1.24.0 的機率與保底（一次一組）。可重複執行。
-- 只關開關：已上鎖的裝備仍受保護、仍可解鎖；保底進度、魂魄都保留。用戶端同時退回 LOCK_PUBLIC = false（?v= 照樣遞增）。Beta 不動。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.24.1：還原（關閉正式站的新規則）', true);
update public.game_config set v = v #- '{fz,prod}', updated_at = now() where k = 'tf';
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'gearlock';
commit;
select (select v -> 'on' from public.game_config where k = 'gearlock') as gearlock, (select v -> 'fz' from public.game_config where k = 'tf') as fz;
