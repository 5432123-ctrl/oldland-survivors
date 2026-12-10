-- OLDLAND 裝備與 BOSS 掉落盤查（唯讀，2026-12-10）。全部是 SELECT，不改任何資料；結果是一格 JSON。
-- 只算正式站的一般玩家（排除 GM／測試帳號、Beta 站）。v1.12.0 發布時間 2026-12-10 10:04:19 UTC 前後分開。
with rel as (select timestamptz '2026-12-10 10:04:19+00' as t),
staff as (select id from public.profiles where role in ('gm', 'tester')),
cfg as (select v, updated_at from public.game_config where k = 'loot'),
gear_keys as (select kk as k, (x ->> 'q')::int as q, x ->> 'c' as c, coalesce((x ->> 'w')::int, 0) as w
              from cfg, jsonb_each(cfg.v -> 'items') e(kk, x) where x ? 'sell'),
-- ① 裝備產出履歷（掉落 drop／免費轉盤 wheel／付費再轉 spin），依期間・副本・難度・道具
prod as (
    select a.k, a.ev, a.ref ->> 'dg' as dg, (a.ref ->> 'diff')::int as diff,
           case when a.at < (select t from rel) then 'pre' else 'post' end as per, count(*) as n
    from public.asset_log a
    where a.ev in ('drop', 'wheel', 'spin') and coalesce(a.env, 'prod') = 'prod'
      and coalesce(a.role, 'player') = 'player' and a.user_id not in (select id from staff)
      and a.k in (select k from gear_keys)
    group by 1, 2, 3, 4, 5
),
-- ② 每場摘要（v1.11.0 起的 run_obs）：pv 2 = 新節奏，其餘 = 舊制
obs as (
    select case when o.pv = 2 then 'new' else 'old' end as pace, o.dungeon as dg, o.diff, o.run, o.user_id, o.outcome, o.play_s,
           o.elites, o.kings, o.lords, o.loot, o.cls, o.at
    from public.run_obs o
    where coalesce(o.env, 'prod') = 'prod' and coalesce(o.role, 'player') = 'player' and o.user_id not in (select id from staff)
),
obs_runs as (
    select pace, dg, diff, count(*) as runs, count(distinct user_id) as players,
           count(*) filter (where outcome = 'win') as wins, sum(coalesce(play_s, 0)) as secs,
           sum(elites) as elites, sum(kings) as kings, sum(lords) as lords, min(at) as first_at, max(at) as last_at
    from obs group by 1, 2, 3
),
obs_gear as (
    select o.pace, o.dg, o.diff, g.q, (l.x ->> 2)::int as src, sum((l.x ->> 1)::int) as n
    from obs o, jsonb_array_elements(case when jsonb_typeof(o.loot) = 'array' then o.loot else '[]'::jsonb end) l(x)
    join gear_keys g on g.k = l.x ->> 0
    group by 1, 2, 3, 4, 5
),
obs_out as (select outcome, count(*) n from obs group by 1),
-- ③ 每日彙總（econ_daily，台灣日期）：場次、秒數、通關、各品質裝備（gear:q<品質>:<0 掉落／1 轉盤／2 再轉>）
ed as (
    select d.m, d.dim, sum(d.v) as v, min(d.day) as d0, max(d.day) as d1
    from public.econ_daily d
    where d.env = 'prod' and d.role = 'player' and (d.m in ('runs', 'clears', 'secs') or d.m like 'gear:%' or d.m like 'spins')
    group by 1, 2
),
-- ④ 玩家持有（存檔：背包＋身上＋暫存箱＋倉庫；排除 GM／測試）
hold as (
    select t.x ->> 'k' as k, coalesce((t.x ->> 'e')::int, 0) as e, s.user_id,
           exists (select 1 from jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) q(kk, y) where y ->> 'u' = t.x ->> 'u' and y ->> 'k' = t.x ->> 'k') as worn
    from public.saves s, public._inv_all(s.data) t(x)
    where s.user_id not in (select id from staff) and (t.x ->> 'k') in (select k from gear_keys)
),
mailhold as (
    select t.x ->> 'k' as k, count(*) as n
    from public.mails m, jsonb_array_elements(case when jsonb_typeof(m.items) = 'array' then m.items else '[]'::jsonb end) t(x)
    where m.deleted_at is null and m.user_id not in (select id from staff) and (t.x ->> 'k') in (select k from gear_keys)
    group by 1
),
-- ⑤ 擺攤（正式站）：一般攤位的商品與成交；GM 供應攤另列
stall as (
    select si.k, st.kind, si.state, count(*) as n, round(avg(si.price)) as avg_p, min(si.price) as min_p, max(si.price) as max_p,
           round(avg(si.e), 2) as avg_e, sum(coalesce(si.sold_n, 0)) as sold_n
    from public.stall_items si join public.stalls st on st.id = si.stall_id
    where si.env = 'prod' and si.seller not in (select id from staff)
    group by 1, 2, 3
),
stall_gm as (
    select ss.k, count(*) as n, sum(ss.price) as gold from public.stall_sales ss where ss.env = 'prod' group by 1
),
-- ⑥ 賣給商人（班洛）
npc as (
    select a.k, count(*) as n from public.asset_log a
    where a.ev = 'sell' and coalesce(a.env, 'prod') = 'prod' and coalesce(a.role, 'player') = 'player' and a.user_id not in (select id from staff)
      and a.k in (select k from gear_keys) group by 1
),
-- ⑦ 強化失敗碎裂（enh_fail 且裝備消失）：用 gone／enh_fail 只看次數
enh as (
    select a.k, a.ev, count(*) as n from public.asset_log a
    where a.ev in ('enh_ok', 'enh_fail', 'benh_ok', 'benh_fail') and coalesce(a.env, 'prod') = 'prod' and coalesce(a.role, 'player') = 'player'
      and a.user_id not in (select id from staff) and a.k in (select k from gear_keys)
    group by 1, 2
),
-- ⑧ 世界廣播（藍色以上，有來源：mob 精英／king／lord／wheel）
bc as (
    select w.data ->> 'k' as k, w.data ->> 'src' as src, w.data ->> 'dg' as dg, (w.data ->> 'df')::int as diff,
           case when w.at < (select t from rel) then 'pre' else 'post' end as per, count(*) as n
    from public.world_bc w where w.env = 'prod' and w.kind in ('drop', 'wheel') and coalesce(w.user_id::text, '') not in (select id::text from staff)
    group by 1, 2, 3, 4, 5
)
select jsonb_build_object(
    'now', now(),
    'cfg', (select jsonb_build_object('v', v -> 'v', 'updated_at', updated_at, 'qmax', v -> 'qmax', 'nofb', v -> 'nofb', 'respin', v -> 'respin', 'dia', v -> 'dia',
              'pe', v -> 'pe', 'pk', v -> 'pk', 'pl', v -> 'pl', 'wear', v -> 'wear',
              'dg', (select jsonb_object_agg(dk, jsonb_build_object('mobs', dv -> 'mobs', 'king', dv -> 'king', 'lord', dv -> 'lord', 'board', dv -> 'board', 'wheel', dv -> 'wheel',
                      'kmax', dv -> 'kmax', 'sb', dv -> 'sb', 'p2', dv -> 'p2', 'all_n', jsonb_array_length(dv -> 'all')))
                     from jsonb_each(v -> 'dg') d(dk, dv)),
              'beta_v', (select b.v -> 'v' from public.game_config b where b.k = 'loot_beta'),
              'n_gear', (select count(*) from gear_keys)) from cfg),
    'asset_first', (select min(at) from public.asset_log where ev in ('drop', 'wheel', 'spin')),
    'prod', (select coalesce(jsonb_agg(jsonb_build_array(k, ev, dg, diff, per, n) order by k, ev, dg, diff, per), '[]') from prod),
    'obs_runs', (select coalesce(jsonb_agg(to_jsonb(r) order by pace, dg, diff), '[]') from obs_runs r),
    'obs_gear', (select coalesce(jsonb_agg(jsonb_build_array(pace, dg, diff, q, src, n) order by pace, dg, diff, q, src), '[]') from obs_gear),
    'obs_out', (select jsonb_object_agg(coalesce(outcome, '?'), n) from obs_out),
    'obs_cls', (select jsonb_object_agg(pace || ':' || coalesce(cls, '?'), n) from (select pace, cls, count(*) n from obs group by 1, 2) z),
    'ed', (select coalesce(jsonb_agg(jsonb_build_array(m, dim, v, d0, d1) order by m, dim), '[]') from ed),
    'hold', (select coalesce(jsonb_agg(jsonb_build_array(k, n, users, worn, e_avg, e_max, e7) order by k), '[]') from (
              select k, count(*) n, count(distinct user_id) users, count(*) filter (where worn) worn, round(avg(e), 2) e_avg, max(e) e_max,
                     count(*) filter (where e >= 7) e7 from hold group by 1) z),
    'hold_users', (select count(distinct user_id) from hold),
    'mailhold', (select coalesce(jsonb_object_agg(k, n), '{}') from mailhold),
    'stall', (select coalesce(jsonb_agg(to_jsonb(s) order by k, kind, state), '[]') from stall s),
    'stall_gm', (select coalesce(jsonb_agg(to_jsonb(s) order by k), '[]') from stall_gm s),
    'stall_n', (select jsonb_build_object('stalls', count(*), 'sellers', count(distinct user_id), 'first', min(opened_at)) from public.stalls where env = 'prod' and kind = 'player' and user_id not in (select id from staff)),
    'npc', (select coalesce(jsonb_object_agg(k, n), '{}') from npc),
    'enh', (select coalesce(jsonb_agg(jsonb_build_array(k, ev, n) order by k, ev), '[]') from enh),
    'bc', (select coalesce(jsonb_agg(jsonb_build_array(k, src, dg, diff, per, n) order by k, src), '[]') from bc),
    'players', (select jsonb_build_object('saves', count(*), 'staff', (select count(*) from staff)) from public.saves)
) as audit;
