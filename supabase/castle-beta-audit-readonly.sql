-- v1.16.0 Beta 測試裝備盤點（唯讀；由 tools/gen-castle-purge.mjs 產生）。只彙總件數，依角色（player／tester／gm）分組，不列出玩家。
-- 正常結果：player 全部是 0；衍生資源（賣出金幣、擺攤、破碎精華、寄給一般玩家）全部是 0。
with keys as (select unnest(array['k_head1', 'k_hand1', 'k_foot1', 'k_belt2', 'k_legs2', 'k_neck2', 'k_sword2', 'k_staff2', 'k_bow2', 'k_blade2', 'k_head3', 'k_ring3', 'k_hand3', 'k_sword3', 'k_staff3', 'k_bow3', 'k_blade3', 'k_body3k', 'k_body3m', 'k_neck4', 'k_ring4', 'k_foot4', 'k_pal4', 'k_dk4', 'k_am4', 'k_wl4', 'k_cl4', 'k_ss4', 'k_ba4', 'k_ks4', 'k_as4']::text[]) k),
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
