-- OLDLAND v1.9.0 破碎精華與祝福強化石：設計前的正式服強化經濟盤點（唯讀，一格 JSON）。
-- 口徑同經濟健康檢查：正式服、一般玩家（role = 'player' 且未停權）；GM／測試另列 other。只有 SELECT。
set transaction read only;
with c as (select v from public.game_config where k = 'loot'),
pl as (select p.id, p.name, coalesce(s.data, '{}'::jsonb) as d, greatest(p.last_seen, s.updated_at) as seen
    from public.profiles p left join public.saves s on s.user_id = p.id where p.role = 'player' and not p.banned),
inv as (select pl.id, x.loc, x.it from pl cross join lateral (
        select 'bag' as loc, b.v as it from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'bag') = 'array' then pl.d -> 'bag' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'eq', e.v from jsonb_each(case when jsonb_typeof(pl.d -> 'eq') = 'object' then pl.d -> 'eq' else '{}'::jsonb end) e(k, v) where jsonb_typeof(e.v) = 'object'
        union all select 'box', b.v from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'box') = 'array' then pl.d -> 'box' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'wh', b.v from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'wh') = 'array' then pl.d -> 'wh' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'mail', a.v from public.mails m, jsonb_array_elements(m.items) a(v) where m.user_id = pl.id and m.claimed_at is null and m.deleted_at is null and jsonb_typeof(a.v) = 'object') x),
iv as (select inv.id, inv.loc, inv.it ->> 'k' as k, (c.v -> 'items' -> (inv.it ->> 'k')) ? 'sell' as gear,
        coalesce((c.v -> 'items' -> (inv.it ->> 'k') ->> 'q')::int, 0) as q, coalesce((c.v -> 'items' -> (inv.it ->> 'k') ->> 'w')::int, 0) as w,
        greatest(coalesce(case when jsonb_typeof(inv.it -> 'n') = 'number' then (inv.it ->> 'n')::numeric end, 1), 1) as n,
        coalesce(case when jsonb_typeof(inv.it -> 'e') = 'number' then (inv.it ->> 'e')::int end, 0) as e
    from inv cross join c),
st as (select pl.id, pl.name, coalesce((select sum(iv.n) from iv where iv.id = pl.id and iv.k = 'stone'), 0) as n,
        coalesce((select count(*) from iv where iv.id = pl.id and iv.gear), 0) as g, pl.seen,
        coalesce((pl.d ->> 'gold')::numeric, 0) as gold from pl),
ed as (select * from public.econ_daily where env = 'prod' and role = 'player'),
al as (select a.* from public.asset_log a where coalesce(a.env, 'prod') = 'prod' and a.user_id in (select id from pl))
select jsonb_build_object(
  'at', now(),
  'players', (select count(*) from pl), 'act3', (select count(*) from pl where seen > now() - interval '3 days'), 'act1', (select count(*) from pl where seen > now() - interval '1 day'),
  'stone', jsonb_build_object('total', (select sum(n) from st), 'holders', (select count(*) from st where n > 0),
      'pct', (select jsonb_build_array(percentile_disc(0.5) within group (order by n), percentile_disc(0.75) within group (order by n), percentile_disc(0.9) within group (order by n)) from st where n > 0),
      'top', (select jsonb_agg(jsonb_build_array(left(name, 8), n, g, round(gold)) order by n desc) from (select * from st order by n desc limit 12) z),
      'by_loc', (select jsonb_object_agg(loc, s) from (select loc, sum(n) as s from iv where k = 'stone' group by loc) z)),
  'daily', (select jsonb_agg(jsonb_build_object('d', day, 'm', mm) order by day) from (
      select day, jsonb_object_agg(m, s) as mm from (select day, m, sum(v) as s from ed where day > current_date - 9 and (m like '%stone%' or m in ('gold_out:enhance', 'enh_ok', 'enh_fail', 'runs', 'clears', 'secs')) group by day, m) y group by day) z),
  'enh_q', (select jsonb_object_agg(m || '|' || dim, s) from (select m, dim, sum(v) as s from ed where m in ('enh_ok', 'enh_fail') group by m, dim) z),
  'gear', (select jsonb_agg(jsonb_build_array(q, w, e, cnt) order by q, w, e) from (select q, w, e, count(*) as cnt from iv where gear group by q, w, e) z),
  'gear_loc', (select jsonb_agg(jsonb_build_array(q, loc, cnt) order by q, loc) from (select q, loc, count(*) as cnt from iv where gear group by q, loc) z),
  'gear_in', (select jsonb_agg(jsonb_build_array(day, q, s) order by day, q) from (select day, substring(m from 'gear:q([0-9])')::int as q, sum(v) as s from ed where m like 'gear:q%' and day > current_date - 9 group by 1, 2) z),
  'alog', (select jsonb_agg(jsonb_build_array(ev, q, cnt) order by ev, q) from (select ev, q, count(*) as cnt from al where at > now() - interval '7 days' and ev in ('drop','wheel','spin','buy','sell','enh_ok','enh_fail','stall_buy') group by ev, q) z),
  'enh_from', (select jsonb_agg(jsonb_build_array(f, q, ok, cnt) order by f, q, ok) from (select (ref ->> 'from')::int as f, q, ev = 'enh_ok' as ok, count(*) as cnt from al where ev in ('enh_ok','enh_fail') and ref ? 'from' group by 1, 2, 3) z),
  'shop_buy', (select jsonb_object_agg(m, s) from (select m || '|' || dim as m, sum(v) as s from ed where m like '%shop%' group by m, dim) z),
  'stall', (select jsonb_agg(jsonb_build_array(i.k, i.q, i.e, i.price, i.state, i.sold_at::date) order by i.id) from public.stall_items i join public.stalls t on t.id = i.stall_id where i.env = 'prod' and t.kind = 'player'),
  'gm_sales', (select jsonb_agg(jsonb_build_array(k, e, n, price, at::date)) from public.stall_sales where env = 'prod'),
  'other_stone', (select sum(greatest(coalesce(case when jsonb_typeof(b.v -> 'n') = 'number' then (b.v ->> 'n')::numeric end, 1), 1)) from public.profiles p join public.saves s on s.user_id = p.id,
      jsonb_array_elements(case when jsonb_typeof(s.data -> 'bag') = 'array' then s.data -> 'bag' else '[]'::jsonb end) b(v) where (p.role <> 'player' or p.banned) and b.v ->> 'k' = 'stone')
) as r;
