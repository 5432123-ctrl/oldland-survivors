-- 晨曦城重建試算用的唯讀查詢（T-REBUILD）：正式站一般玩家（停權、GM、測試者不算）的人口、狩獵時間、擊殺、資產與每日收支。結果一格 JSON，不含玩家名稱與帳號。
--   day：每列 [台灣日期, 有打副本的人數, 場次, 戰鬥小時, 自動狩獵小時, 菁英, 頭目(king), 領主(lord), 金幣收入]
--   ph：每人每日戰鬥小時的分布（有打副本的人‧日）[p25, p50, p75, p90, 平均]
--   dg：每列 [副本, 難度, 是否自動, 場次, 戰鬥小時, 每小時菁英, 每小時頭目, 每小時領主, 每小時金幣]
--   gold／dia：目前持有量 [人數, 合計, p50, p75, p90, p99, 最大, 前 10 名合計]；act7＝七天內打過副本的人
--   flow：最近幾天各來源的 [資源, 來源, 收入, 支出]
begin transaction read only;
with p as (select 14 as days),
pl as (select f.id from public.profiles f where f.role = 'player' and not f.banned),
o as (select o.*, h.run is not null as hunt, (o.started_at at time zone 'Asia/Taipei')::date as day from public.run_obs o join pl on pl.id = o.user_id left join public.hunt_runs h on h.run = o.run, p
      where coalesce(o.env, 'prod') = 'prod' and coalesce(o.role, 'player') = 'player' and o.started_at > now() - make_interval(days => p.days) and o.play_s between 1 and 7200),
ud as (select day, user_id, sum(play_s) / 3600.0 as hr from o group by 1, 2),
sv as (select s.user_id, coalesce((s.data ->> 'gold')::numeric, 0) as gold, coalesce((s.data ->> 'dia')::numeric, 0) as dia, exists (select 1 from o where o.user_id = s.user_id and o.started_at > now() - interval '7 days') as act from public.saves s join pl on pl.id = s.user_id),
x as (select 'gold' as k, 'all' as grp, gold as v from sv union all select 'dia', 'all', dia from sv union all select 'gold', 'act7', gold from sv where act union all select 'dia', 'act7', dia from sv where act),
xr as (select x.*, row_number() over (partition by x.k, x.grp order by x.v desc) as i from x),
hold as (select k, grp, count(*) as n, sum(v) as tot, percentile_cont(array[0.5, 0.75, 0.9, 0.99]) within group (order by v) as q, max(v) as mx, sum(v) filter (where i <= 10) as top10 from xr group by 1, 2)
select jsonb_build_object('at', now(), 'days', (select days from p),
    'players', (select count(*) from pl), 'saves', (select count(*) from sv), 'act7', (select count(*) from sv where act),
    'day', (select jsonb_agg(jsonb_build_array(d.day, d.us, d.n, d.hr, d.hhr, d.el, d.kg, d.ld, d.gold) order by d.day) from (
        select day, count(distinct user_id) as us, count(*) as n, round(sum(play_s) / 3600.0, 1) as hr, round(sum(play_s) filter (where hunt) / 3600.0, 1) as hhr,
               sum(coalesce(elites, 0)) as el, sum(coalesce(kings, 0)) as kg, sum(coalesce(lords, 0)) as ld, round(sum(coalesce(gold, 0) + coalesce(clear, 0))) as gold from o group by 1) d),
    'ph', (select jsonb_build_array(round((percentile_cont(0.25) within group (order by hr))::numeric, 2), round((percentile_cont(0.5) within group (order by hr))::numeric, 2), round((percentile_cont(0.75) within group (order by hr))::numeric, 2),
                                    round((percentile_cont(0.9) within group (order by hr))::numeric, 2), round(avg(hr)::numeric, 2)) from ud),
    'dg', (select jsonb_agg(jsonb_build_array(g.dungeon, g.diff, g.hunt, g.n, g.hr, g.eph, g.kph, g.lph, g.gph) order by g.hr desc) from (
        select dungeon, diff, hunt, count(*) as n, round(sum(play_s) / 3600.0, 1) as hr, round(sum(coalesce(elites, 0)) * 3600.0 / sum(play_s), 1) as eph,
               round(sum(coalesce(kings, 0)) * 3600.0 / sum(play_s), 1) as kph, round(sum(coalesce(lords, 0)) * 3600.0 / sum(play_s), 1) as lph, round(sum(coalesce(gold, 0) + coalesce(clear, 0)) * 3600.0 / sum(play_s)) as gph
        from o group by 1, 2, 3) g),
    'hold', (select jsonb_agg(jsonb_build_array(h.k, h.grp, h.n, round(h.tot), round(h.q[1]), round(h.q[2]), round(h.q[3]), round(h.q[4]), round(h.mx), round(h.top10)) order by h.k, h.grp) from hold h),
    'flow', (select jsonb_agg(jsonb_build_array(z.r, z.src, round(z.vin), round(z.vout)) order by z.r, z.vin + z.vout desc) from (
        select s.r, s.src, sum(s.vin) as vin, sum(s.vout) as vout from public.res_sum s, p where s.env = 'prod' and s.role = 'player' and s.day > (now() at time zone 'Asia/Taipei')::date - p.days group by 1, 2) z)) as j;
rollback;
