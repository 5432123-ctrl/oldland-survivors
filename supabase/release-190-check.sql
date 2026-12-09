-- v1.9.0 發布前後的唯讀檢查（只有 select，不改任何資料）。在 Supabase SQL Editor 執行，結果是一列 JSON。
-- 發布前：shard／bstone 在玩家存檔、倉庫、攤位、信件裡都應該是 0（Beta 測試工坊的材料只在 soul_tdia 測試錢包）；bless.on.prod = off。
-- 發布後：bless.on.prod = all、loot 含 bless、loot_beta 不存在、save_put 已含 _bl_keep。
select jsonb_build_object(
    'bless_on', (select v -> 'on' from public.game_config where k = 'bless'),
    'loot_has_bless', (select v ? 'bless' from public.game_config where k = 'loot'),
    'loot_v', (select v ->> 'v' from public.game_config where k = 'loot'),
    'loot_beta', exists (select 1 from public.game_config where k = 'loot_beta'),
    'fn_enhance_bless', exists (select 1 from pg_proc where proname = 'enhance_bless'),
    'fn_bl_keep', exists (select 1 from pg_proc where proname = '_bl_keep'),
    'save_put_keep', (select pg_get_functiondef(p.oid) like '%_bl_keep%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'save_put'),
    'enhance_item_delegate', (select pg_get_functiondef(p.oid) like '%enhance_bless(p_uid, p_rev, ''n'')%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'enhance_item'),
    'saves_with_mat', (select count(*) from public.saves s where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone'))),
    'mat_in_saves', (select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) from (select t.x ->> 'k' k, sum(greatest(coalesce((t.x ->> 'n')::numeric, 1), 1)) n from public.saves s, public._inv_all(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone') group by 1) z),
    'mat_by_role', (select coalesce(jsonb_object_agg(r, n), '{}'::jsonb) from (select coalesce(p.role, '?') r, count(*) n from public.saves s join public.profiles p on p.id = s.user_id where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone')) group by 1) z),
    'mat_in_stalls', (select count(*) from public.stall_items where k in ('shard', 'bstone')),
    'mat_in_mails', (select count(*) from public.mails m where m.deleted_at is null and m.claimed_at is null and exists (select 1 from jsonb_array_elements(case when jsonb_typeof(m.items) = 'array' then m.items else '[]'::jsonb end) e(x) where e.x ->> 'k' in ('shard', 'bstone'))),
    'test_wallets', (select jsonb_build_object('n', count(*) filter (where st + sh + bs > 0 or jsonb_array_length(tg) > 0), 'sh', coalesce(sum(sh), 0), 'bs', coalesce(sum(bs), 0)) from public.soul_tdia),
    'bless_log', (select coalesce(jsonb_object_agg(src, n), '{}'::jsonb) from (select src, count(*) n from public.bless_log group by 1) z),
    'stalls_open', (select count(*) from public.stalls where closed_at is null),
    'checked_at', now()
) as v190_check;
