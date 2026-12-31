-- 還原 patch-act-early.sql：起算日改回 2027-01-04（1/4 之前不顯示入口、不計點）。已經得到的點數保留，達成而沒領的階段在 1/4 換週時照常寄信。
update public.game_config set v = jsonb_set(v, '{from,prod}', '"2027-01-04"') where k = 'act' and v -> 'from' ->> 'prod' = '2026-12-28';
select v -> 'on' as "on", v -> 'from' as "from" from public.game_config where k = 'act';
