-- v1.10.0 發布前後的唯讀檢查（只有 select，不改任何資料）。在 Supabase SQL Editor 執行，結果是一列 JSON。
-- 發布前：awk.on = {prod: off, beta: tester}；發布後：prod = all。另列出正式存檔裡已達 +10／+12／+15 的裝備數（自動覺醒的對象，只有統計，不列玩家）。
select jsonb_build_object(
    'awk_on', (select v -> 'on' from public.game_config where k = 'awk'),
    'fns', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('_awk_on', '_awk_code', '_awk_tok', 'awk_state', 'awk_show_ok', 'awk_test_set')),
    'spec_key', (select coalesce(v ->> 'key', '') <> '' from public.game_config where k = 'spec'),
    'eq_by_tier', (select coalesce(jsonb_object_agg(t, n), '{}'::jsonb) from (
        select case when e >= 15 then '15' when e >= 12 then '12' else '10' end t, count(*) n
        from (select floor((x.v ->> 'e')::numeric)::integer e from public.saves s join public.profiles p on p.id = s.user_id,
              jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) x(k, v)
              where p.role = 'player' and jsonb_typeof(x.v) = 'object' and jsonb_typeof(x.v -> 'e') = 'number') z where e >= 10 group by 1) y),
    'testers_trying', (select count(*) from public.soul_tdia where awt > 0),
    'checked_at', now()
) as v1100_check;
