-- v1.13.0 Beta 測試裝備盤點（唯讀；由 tools/gen-gear-purge.mjs 產生）。只彙總件數，依角色（player／tester／gm）分組，不列出玩家。
-- 正常結果：player 全部是 0；衍生資源（賣出金幣、擺攤、破碎精華、寄給一般玩家）全部是 0。
with keys as (select unnest(array['g_sword1b', 'g_blade1b', 'g_body1', 'g_legs1', 'g_neck1', 'c_staff1b', 'c_bow1b', 'c_body1', 'c_head1', 'c_foot1', 'g_body2a', 'g_body2s', 'g_hand2', 'g_foot2', 'g_belt2', 'g_head2', 'c_body2a', 'c_body2s', 'c_hand2', 'c_foot2', 'c_belt2', 'c_legs2', 'g_body3k', 'g_body3m', 'g_legs3', 'g_hand3', 'g_head3', 'g_neck3', 'c_body3k', 'c_body3m', 'c_legs3', 'c_hand3', 'c_foot3b', 'c_belt3', 'c_ring3', 'g_hand4', 'g_foot4', 'g_ring4', 'c_body4', 'c_legs4', 'c_neck4']::text[]) k),
role_of as (select p.id, coalesce(p.role, 'player') r from public.profiles p),
inst as (
    select s.user_id, 'bag' loc, x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]' end) x
    union all select s.user_id, 'eq', x from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}' end) e(kk, x)
    union all select s.user_id, 'box', x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'box') = 'array' then s.data -> 'box' else '[]' end) x
    union all select s.user_id, 'wh', x from public.saves s, jsonb_array_elements(case when jsonb_typeof(s.data -> 'wh') = 'array' then s.data -> 'wh' else '[]' end) x
    union all select b.user_id, 'backup', x from public.save_backups b, lateral (
        select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'bag') = 'array' then b.data -> 'bag' else '[]' end) x
        union all select x from jsonb_each(case when jsonb_typeof(b.data -> 'eq') = 'object' then b.data -> 'eq' else '{}' end) e(kk, x)
        union all select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'box') = 'array' then b.data -> 'box' else '[]' end) x
        union all select x from jsonb_array_elements(case when jsonb_typeof(b.data -> 'wh') = 'array' then b.data -> 'wh' else '[]' end) x) t
    union all select m.user_id, 'mail', x from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and m.deleted_at is null
    union all select r.user_id, 'run', jsonb_build_object('k', x ->> 0) from public.runs r, jsonb_array_elements(r.loot) x where r.settled_at is null
    union all select r.user_id, 'board', jsonb_build_object('k', x ->> 0) from public.runs r, jsonb_array_elements(coalesce(r.board, '[]')) x where r.settled_at is null
    union all select si.seller, 'stall', jsonb_build_object('k', si.k) from public.stall_items si where si.state = 'on'
    union all select ri.user_id, 'recall', jsonb_build_object('k', ri.k) from public.recall_items ri
)
select 'holdings' sec, i.loc, coalesce(ro.r, 'player') role, count(*) n, count(distinct i.user_id) users, max(coalesce((i.x ->> 'e')::numeric::int, 0)) max_e,
       count(*) filter (where coalesce((i.x ->> 'e')::numeric, 0) > 0) enhanced
    from inst i join keys on keys.k = i.x ->> 'k' left join role_of ro on ro.id = i.user_id group by 1, 2, 3
union all
select 'leak:' || a.ev, a.env, coalesce(a.role, 'player'), count(*), count(distinct a.user_id), null, null from public.asset_log a join keys on keys.k = a.k
    where a.ev in ('sell', 'stall_on', 'stall_sold', 'stall_buy', 'mail', 'supply') group by 1, 2, 3
union all
select 'enh:' || b.ev || ':' || coalesce(b.mode, ''), b.env, coalesce(b.role, 'player'), count(*), count(distinct b.user_id), sum(b.sh)::int, sum(b.st)::int from public.bless_log b join keys on keys.k = b.k group by 1, 2, 3
order by 1, 2, 3;
