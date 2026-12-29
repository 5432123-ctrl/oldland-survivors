-- 開服第 3、7、14 天的副本金幣檢查（唯讀，P0-02F、P2-03A）：各章、各難度、手動／自動的每小時淨收益。正式站、一般玩家（停權、GM、測試者不算）。結果一格 JSON，不含玩家名稱。
--   資料來自逐場摘要 run_obs（保留 180 天），所以第 14 天也看得到開服第一天。結算時沒有回報摘要、或還沒結算的場次不在裡面（missing 會列出場次差）。
--   每列：[週期, 副本, 難度 0 普通 1 困難 2 地獄, 是否自動狩獵, 場次, 人數, 通關率 %, 戰鬥小時, 金幣（撿取＋通關獎勵）, 喝掉的藥水（商店價）, 每小時淨收益, 每人每小時淨收益的中位數, 同上第 90 百分位, 死亡率 %]
--   小時＝戰鬥時間，不含撿寶與回城，所以會比 13 號報告的模擬值（含回城）高一些。每小時超過 50,000 就回報，先檢討第四章（13 號報告第三節）。
--   把 days 改成要看的天數：第 3 天填 3、第 7 天填 7、第 14 天填 14。
begin transaction read only;
with p as (select 14 as days),
o as (select o.run, o.user_id, o.dungeon, o.diff, h.run is not null as hunt, o.play_s, o.outcome, o.lords, coalesce(o.gold, 0) as gold, coalesce(o.clear, 0) as clr, coalesce(o.potgold, 0) as pot, (o.started_at at time zone 'Asia/Taipei')::date as day
      from public.run_obs o join public.profiles f on f.id = o.user_id and f.role = 'player' and not f.banned left join public.hunt_runs h on h.run = o.run, p
      where coalesce(o.env, 'prod') = 'prod' and coalesce(o.role, 'player') = 'player' and o.started_at > now() - make_interval(days => p.days) and o.play_s between 1 and 7200),
w as (select *, 'all' as per from o union all select *, day::text from o),
u as (select per, dungeon, diff, hunt, user_id, sum(gold + clr - pot) * 3600 / sum(play_s) as net from w group by 1, 2, 3, 4, 5 having sum(play_s) >= 1800),
g as (select per, dungeon, diff, hunt, count(*) as n, count(distinct user_id) as us, round(100.0 * count(*) filter (where lords > 0) / count(*), 1) as win, round(sum(play_s) / 3600.0, 1) as hr,
             round(sum(gold + clr)) as gin, round(sum(pot)) as pot, round(sum(gold + clr - pot) * 3600 / sum(play_s)) as net, round(100.0 * count(*) filter (where outcome = 'dead') / count(*), 1) as dead
      from w group by 1, 2, 3, 4)
select jsonb_build_object('at', now(), 'days', (select days from p), 'spec', (select jsonb_object_agg(d.k, d.x -> 'gr') from public.game_config c, jsonb_each(c.v -> 'dg') d(k, x) where c.k = 'loot'),
    'runs', (select jsonb_agg(jsonb_build_array(g.per, g.dungeon, g.diff, g.hunt, g.n, g.us, g.win, g.hr, g.gin, g.pot, g.net,
                 (select round((percentile_cont(0.5) within group (order by u.net))::numeric) from u where (u.per, u.dungeon, u.diff, u.hunt) = (g.per, g.dungeon, g.diff, g.hunt)),
                 (select round((percentile_cont(0.9) within group (order by u.net))::numeric) from u where (u.per, u.dungeon, u.diff, u.hunt) = (g.per, g.dungeon, g.diff, g.hunt)), g.dead) order by g.per, g.dungeon, g.diff, g.hunt) from g),
    'missing', (select count(*) from (select r.id from public.runs r, p where r.settled_at is not null and r.started_at > now() - make_interval(days => p.days) union all select a.id from public.run_arc a, p where a.settled_at is not null and a.started_at > now() - make_interval(days => p.days)) z where not exists (select 1 from public.run_obs o where o.run = z.id)),
    'gold', (select jsonb_build_object('total', round(sum(z.g)), 'top10', round(sum(z.g) filter (where z.i <= 10)), 'median', round((percentile_cont(0.5) within group (order by z.g))::numeric), 'n', count(*)) -- 玩家手上的金幣：合計、前 10 名合計、中位數
             from (select (s.data ->> 'gold')::numeric as g, row_number() over (order by (s.data ->> 'gold')::numeric desc nulls last) as i from public.saves s join public.profiles f on f.id = s.user_id and f.role = 'player' and not f.banned where jsonb_typeof(s.data -> 'gold') = 'number') z),
    'dia', (select jsonb_build_object('total', round(sum(z.g)), 'top10', round(sum(z.g) filter (where z.i <= 10)), 'median', round((percentile_cont(0.5) within group (order by z.g))::numeric), 'n', count(*)) -- 鑽石存量與集中度
             from (select (s.data ->> 'dia')::numeric as g, row_number() over (order by (s.data ->> 'dia')::numeric desc nulls last) as i from public.saves s join public.profiles f on f.id = s.user_id and f.role = 'player' and not f.banned where jsonb_typeof(s.data -> 'dia') = 'number') z)
)::text as report;
commit;
