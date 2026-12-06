-- OLDLAND Survivors：資產唯讀調查（只有 select，不改任何資料）。在專用 Supabase 專案的 SQL Editor 執行，結果是一格 JSON。
-- 2026-12-06 第一次用在「正式服紫色裝備調查」。v1.0.5 之後同樣的資訊可以直接在 GM 面板的「資產／經濟」分頁看到。
-- 內容：各角色（player／tester／gm）的帳號數、金幣、鑽石、各品質裝備持有量；紫裝（q = 3）逐件明細（位置、強化等級、能對上的掉落場次）；
--       未領郵件與未結算場次裡的紫裝；歷史上賣掉／強化／GM 郵件的紀錄數；識別碼重複。
with cfg as (select v from public.game_config where k = 'loot'),
inv as ( -- 每位玩家存檔裡的每一件道具
    select s.user_id, coalesce(p.role, 'player') as role, p.name, x.loc, x.it
    from public.saves s left join public.profiles p on p.id = s.user_id
    cross join lateral (
        select 'bag' as loc, b.v as it from jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'eq', e.v from jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) e(k, v) where jsonb_typeof(e.v) = 'object'
        union all select 'box', b.v from jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'wh', b.v from jsonb_array_elements(case when jsonb_typeof(s.data -> 'wh') = 'array' then s.data -> 'wh' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object') x),
gear as (select i.*, i.it ->> 'k' as k, (c.v -> 'items' -> (i.it ->> 'k') ->> 'q')::int as q from inv i cross join cfg c where (c.v -> 'items' -> (i.it ->> 'k')) ? 'sell')
select jsonb_pretty(jsonb_build_object(
    'at', now(),
    'accounts', (select jsonb_object_agg(z.role, z.j) from (select coalesce(p.role, 'player') as role, jsonb_build_object('n', count(*), 'gold', coalesce(sum((s.data ->> 'gold')::numeric), 0), 'dia', coalesce(sum((s.data ->> 'dia')::numeric), 0)) as j
        from public.saves s left join public.profiles p on p.id = s.user_id group by 1) z),
    'gear_by_quality', (select jsonb_object_agg(z.kk, z.c) from (select g.role || ':q' || g.q as kk, count(*) as c from gear g group by 1) z),
    'purple', coalesce((select jsonb_agg(jsonb_build_object('user', left(g.user_id::text, 8), 'name', g.name, 'role', g.role, 'loc', g.loc, 'k', g.k, 'u', g.it -> 'u', 'e', coalesce(g.it -> 'e', '0'::jsonb),
            'runs', (select jsonb_agg(jsonb_build_object('dg', r.dungeon, 'diff', r.diff, 'at', r.settled_at)) from public.runs r where r.user_id = g.user_id and r.settled_at is not null
                and exists (select 1 from jsonb_array_elements(r.loot) l(v) where l.v ->> 0 = g.k))) order by g.role, g.name, g.k)
        from gear g where g.q = 3), '[]'::jsonb),
    'purple_in_mail', (select count(*) from public.mails m cross join cfg c, jsonb_array_elements(m.items) a(v) where m.claimed_at is null and m.deleted_at is null and (c.v -> 'items' -> (a.v ->> 'k') ->> 'q') = '3'),
    'purple_in_runs', (select count(*) from public.runs r cross join cfg c, jsonb_array_elements(r.loot) l(v) where r.settled_at is null and (c.v -> 'items' -> (l.v ->> 0) ->> 'q') = '3'),
    'history', jsonb_build_object(
        'sold', (select count(*) from public.audit_log a where a.action = 'shop_sell'),
        'enhance', (select count(*) from public.audit_log a where a.action = 'enhance'),
        'gm_mail_batches', (select count(*) from public.mail_batches)),
    'dup_uid', coalesce((select jsonb_agg(jsonb_build_object('user', left(z.user_id::text, 8), 'u', z.u, 'n', z.c)) from (select i.user_id, i.it ->> 'u' as u, count(*) as c from inv i where i.it ? 'u' group by 1, 2 having count(*) > 1) z), '[]'::jsonb)
)) as report;
