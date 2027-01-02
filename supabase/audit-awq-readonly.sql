-- 唯讀盤點（T-AWQ）：白、綠、藍裝強化 +10 以上的件數、所在位置與玩家數。只有 select，只輸出統計，不輸出玩家名稱或帳號。
with it as materialized (select k, least(greatest(coalesce((v ->> 'q')::integer, 0), 0), 5) q, v ->> 'set' st from jsonb_each(public._cfg() -> 'items') t(k, v)),
raw as materialized (
    select s.user_id, 'eq' loc, x.value o, s.updated_at from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}' end) x
    union all select s.user_id, l.f, x.value, s.updated_at from public.saves s, (values ('bag'), ('wh'), ('box')) l(f), jsonb_array_elements(case when jsonb_typeof(s.data -> l.f) = 'array' then s.data -> l.f else '[]' end) x
    union all select i.seller, 'stall', jsonb_build_object('k', i.k, 'e', i.e, 'u', i.u), i.at from public.stall_items i where i.state = 'on'
    union all select m.user_id, 'mail', x.value, now() from public.mails m, jsonb_array_elements(case when jsonb_typeof(m.items) = 'array' then m.items else '[]' end) x where m.claimed_at is null),
g as materialized (select r.user_id, r.loc, it.q, it.k, (r.o ->> 'e')::integer e, r.updated_at at from raw r join it on it.k = r.o ->> 'k' where jsonb_typeof(r.o) = 'object' and r.o ->> 'e' ~ '^\d+$' and (r.o ->> 'e')::integer >= 10),
low as (select * from g where q <= 2)
select jsonb_pretty(jsonb_build_object(
  'at', now(), 'players', (select count(*) from public.saves), 'active7', (select count(*) from public.saves where updated_at > now() - interval '7 days'),
  'low_by_q_e_loc', (select jsonb_agg(jsonb_build_array(q, e, loc, n, p) order by q, e, loc) from (select q, e, loc, count(*) n, count(distinct user_id) p from low group by 1, 2, 3) z),
  'low_items', (select jsonb_agg(jsonb_build_array(k, e, loc, n) order by e desc, k) from (select k, e, loc, count(*) n from low group by 1, 2, 3) z),
  'low_total', (select count(*) from low), 'low_players', (select count(distinct user_id) from low),
  'low_worn', (select count(*) from low where loc = 'eq'), 'low_worn_players', (select count(distinct user_id) from low where loc = 'eq'),
  'low_worn_players_active7', (select count(distinct user_id) from low where loc = 'eq' and at > now() - interval '7 days'),
  'low_per_player_worn', (select jsonb_agg(n order by n desc) from (select count(*) n from low where loc = 'eq' group by user_id) z),
  'high_by_q_e', (select jsonb_agg(jsonb_build_array(q, e, n, p) order by q, e) from (select q, e, count(*) n, count(distinct user_id) p from g where q >= 3 group by 1, 2) z),
  'awk', (select v from public.game_config where k = 'awk')
)) as r;
