-- 開服第 3、7、14 天的副本金幣與村莊小瑪莉檢查（唯讀，P0-02F、P0-11O、P2-03A）：各章、各難度、手動／自動的每小時淨收益。正式站、一般玩家（停權、GM、測試者不算）。結果一格 JSON，不含玩家名稱。
--   資料來自逐場摘要 run_obs（保留 180 天），所以第 14 天也看得到開服第一天。結算時沒有回報摘要、或還沒結算的場次不在裡面（missing 會列出場次差）。
--   每列：[週期, 副本, 難度 0 普通 1 困難 2 地獄, 是否自動狩獵, 場次, 人數, 通關率 %, 戰鬥小時, 金幣（撿取＋通關獎勵）, 喝掉的藥水（商店價）, 每小時淨收益, 每人每小時淨收益的中位數, 同上第 90 百分位, 死亡率 %]
--   小時＝戰鬥時間，不含撿寶與回城，所以會比 13 號報告的模擬值（含回城）高一些。每小時超過 50,000 就回報，先檢討第四章（13 號報告第三節）。
--   vw（村莊小瑪莉，P0-11O）：day 每列 [週期, 人數, 次數, 投入金幣, 退回金幣, 鑽石, 一般強化石, 藍裝, 紫裝, 紅裝, 單人最多次數, 前 10 名占的次數 %]
--      th 目前獎池單次的理論值 { gold 退回金幣, dia 鑽石, stone 強化石, only_gold 只拿到金幣的機率 }；all_z 鑽石和理論差幾個標準差（4.5 以上要查）
--      cells 目前獎池每種獎 [代號, 數量或品質, 機率, 實際次數, 理論次數]；old 用舊獎池轉的次數（正式服應該是 0）
--   flow：各來源的收支 [資源 gold／stone／dia, 來源函式, 收入, 支出]，小瑪莉是 vw_spin（金幣是投入減退回後的淨額；每小時彙總一次，最近一小時內的可能還沒算進來）。
--      看三件事：小瑪莉回收金幣占全部支出多少、鑽石占全部產出多少（扣掉 trade_／stall_ 的玩家互轉與信件）、強化石占全部產出多少（預估 5% 以下）。
--   把 days 改成要看的天數：第 3 天填 3、第 7 天填 7、第 14 天填 14。
begin transaction read only;
with p as (select 14 as days),
vp as (select g.v as c, g.v -> 'pool' as pool, md5((g.v -> 'pool')::text) as h, public._vw_ev() as ev from public.game_config g where g.k = 'vwheel' and jsonb_typeof(g.v -> 'pool') = 'array'),
vc as (select e.x ->> 'k' as k, coalesce(e.x ->> 'q', e.x ->> 'n')::numeric as n, (e.x ->> 'p')::numeric as p, (e.o - 1)::integer as i from vp, jsonb_array_elements(vp.pool) with ordinality e(x, o)),
vo as (select v.*, (v.at at time zone 'Asia/Taipei')::date as day from public.vw_ops v join public.profiles f on f.id = v.user_id and f.role = 'player' and not f.banned, p where v.env = 'prod' and coalesce(v.role, 'player') = 'player' and v.at > now() - make_interval(days => p.days)),
vr as (select o.day, o.pool, (t.x ->> 0)::integer as i, t.x ->> 1 as k, (t.x ->> 2)::numeric as n, (l.v -> 'items' -> (t.x ->> 1) ->> 'q')::integer as q, l.v -> 'items' -> (t.x ->> 1) ? 'sell' as gear from vo o cross join lateral jsonb_array_elements(o.res) t(x) cross join (select g.v from public.game_config g where g.k = 'loot') l),
vw as (select 'all' as per, * from vo union all select day::text, * from vo),
vu as (select per, user_id, sum(n) as n, row_number() over (partition by per order by sum(n) desc) as i from vw group by 1, 2),
vg as (select z.per, coalesce(sum(r.n) filter (where r.k = 'stone'), 0) as st, count(*) filter (where r.gear and r.q = 2) as q2, count(*) filter (where r.gear and r.q = 3) as q3, count(*) filter (where r.gear and r.q = 4) as q4 from vr r cross join lateral (values ('all'), (r.day::text)) z(per) group by 1),
vd as (select w.per, count(distinct w.user_id) as us, sum(w.n) as n, sum(w.cost) as cost, sum(w.gold) as gold, sum(w.dia) as dia from vw w group by 1),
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
    'vw', jsonb_build_object(
        'day', (select jsonb_agg(jsonb_build_array(d.per, d.us, d.n, d.cost, d.gold, d.dia, g.st, g.q2, g.q3, g.q4, (select max(u.n) from vu u where u.per = d.per), (select round(100.0 * sum(u.n) / d.n, 1) from vu u where u.per = d.per and u.i <= 10)) order by d.per desc) from vd d join vg g on g.per = d.per),
        'th', (select jsonb_build_object('gold', sum(c.p * c.n) filter (where c.k = 'gold'), 'dia', sum(c.p * c.n) filter (where c.k = 'dia'), 'stone', sum(c.p * c.n) filter (where c.k = 'stone'), 'only_gold', sum(c.p) filter (where c.k = 'gold')) from vc c),
        'all_z', (select round((sum(o.dia) - sum(o.n) * max(vp.ev)) / nullif(sqrt(sum(o.n * o.var)), 0), 2) from vo o, vp),
        'cells', (select jsonb_agg(jsonb_build_array(c.k, c.n, c.p, coalesce(r.c, 0), round(c.p * coalesce(t.n, 0), 1)) order by c.i) from vc c left join (select r.i, count(*) as c from vr r, vp where r.pool = vp.h group by 1) r on r.i = c.i cross join (select sum(o.n) as n from vo o, vp where o.pool = vp.h) t),
        'old', (select coalesce(sum(o.n), 0) from vo o, vp where o.pool <> vp.h)),
    'flow', (select jsonb_agg(jsonb_build_array(z.r, z.src, z.vin, z.vout) order by z.r, z.vin + z.vout desc) from (select s.r, s.src, sum(s.vin) as vin, sum(s.vout) as vout from public.res_sum s, p where s.env = 'prod' and s.role = 'player' and s.day > (now() at time zone 'Asia/Taipei')::date - p.days group by 1, 2) z),
    'gold', (select jsonb_build_object('total', round(sum(z.g)), 'top10', round(sum(z.g) filter (where z.i <= 10)), 'median', round((percentile_cont(0.5) within group (order by z.g))::numeric), 'n', count(*)) -- 玩家手上的金幣：合計、前 10 名合計、中位數
             from (select (s.data ->> 'gold')::numeric as g, row_number() over (order by (s.data ->> 'gold')::numeric desc nulls last) as i from public.saves s join public.profiles f on f.id = s.user_id and f.role = 'player' and not f.banned where jsonb_typeof(s.data -> 'gold') = 'number') z),
    'dia', (select jsonb_build_object('total', round(sum(z.g)), 'top10', round(sum(z.g) filter (where z.i <= 10)), 'median', round((percentile_cont(0.5) within group (order by z.g))::numeric), 'n', count(*)) -- 鑽石存量與集中度
             from (select (s.data ->> 'dia')::numeric as g, row_number() over (order by (s.data ->> 'dia')::numeric desc nulls last) as i from public.saves s join public.profiles f on f.id = s.user_id and f.role = 'player' and not f.banned where jsonb_typeof(s.data -> 'dia') = 'number') z)
)::text as report;
commit;
