-- OLDLAND Survivors：團本設計用的唯讀盤點（玩家裝備強度、職業與 JOB、各章通關人數、團本實際通關數據）。只有 SELECT。
-- 結果是一格 JSON；不含玩家名稱與帳號編號（只有彙總）。第二章團本（2026-12-24）設計前在內測服與公開測試服各跑一次。
set transaction read only;
with c as (select v from public.game_config where k = 'loot'),
pl as (select p.id, p.last_seen, coalesce(s.data, '{}'::jsonb) as d from public.profiles p join public.saves s on s.user_id = p.id where p.role = 'player' and not p.banned),
fz as (select f.user_id as id, max(case when f.dungeon = 'goblin' then f.diff end) as g, max(case when f.dungeon = 'crypt' then f.diff end) as cr,
        max(case when f.dungeon = 'castle' then f.diff end) as ca, max(case when f.dungeon = 'forge' then f.diff end) as fo from public.run_firsts f group by 1),
eq as (select pl.id, e.k as slot, e.v ->> 'k' as k, coalesce(case when jsonb_typeof(e.v -> 'e') = 'number' then (e.v ->> 'e')::int end, 0) as e,
        (c.v -> 'items' -> (e.v ->> 'k') ->> 'q')::int as q, coalesce((c.v -> 'items' -> (e.v ->> 'k') ->> 'w')::int, 0) as w
    from pl cross join c cross join lateral jsonb_each(case when jsonb_typeof(pl.d -> 'eq') = 'object' then pl.d -> 'eq' else '{}'::jsonb end) e(k, v) where jsonb_typeof(e.v) = 'object'),
pp as (select pl.id, pl.d ->> 'cls' as cls, coalesce((pl.d -> 'job' -> (pl.d ->> 'cls') ->> 'lv')::int, 1) as lv, pl.last_seen > now() - interval '7 days' as act,
        coalesce(fz.g, -1) as g, coalesce(fz.cr, -1) as cr, coalesce(fz.ca, -1) as ca, coalesce(fz.fo, -1) as fo,
        (select count(*) from eq where eq.id = pl.id) as n, (select round(avg(eq.q), 2) from eq where eq.id = pl.id) as aq, (select round(avg(eq.e), 2) from eq where eq.id = pl.id) as ae,
        (select max(eq.q) from eq where eq.id = pl.id and eq.w > 0) as wq, (select max(eq.e) from eq where eq.id = pl.id and eq.w > 0) as we, (select sum(eq.e) from eq where eq.id = pl.id) as se
    from pl left join fz on fz.id = pl.id),
el as (select * from pp where cr >= 2), -- 第二章團本的入場資格：通關過亡骨墓穴・地獄
rr as (select r.*, extract(epoch from (r.ended_at - r.started_at)) as dur from public.raid_rooms r where r.env = 'prod' and r.started_at is not null),
rm as (select m.room, m.st, m.vote, m.rw, m.res, m.cls, r.boss, r.n, r.result from public.raid_members m join rr r on r.id = m.room where m.st is not null and m.st ? 'ph')
select jsonb_pretty(jsonb_build_object(
    'at', now(),
    'players', (select jsonb_build_object('all', count(*), 'act7', count(*) filter (where act)) from pp),
    'firsts', (select jsonb_build_object('goblin', jsonb_build_array(count(*) filter (where g >= 0), count(*) filter (where g >= 1), count(*) filter (where g >= 2)),
        'crypt', jsonb_build_array(count(*) filter (where cr >= 0), count(*) filter (where cr >= 1), count(*) filter (where cr >= 2)),
        'castle', jsonb_build_array(count(*) filter (where ca >= 0), count(*) filter (where ca >= 1), count(*) filter (where ca >= 2)),
        'forge', jsonb_build_array(count(*) filter (where fo >= 0), count(*) filter (where fo >= 1), count(*) filter (where fo >= 2)),
        'act7_crypt_hell', count(*) filter (where cr >= 2 and act), 'act7_goblin_hell', count(*) filter (where g >= 2 and act)) from pp),
    'elig_cls', (select jsonb_object_agg(t.cls, t.n) from (select coalesce(cls, '?') as cls, count(*) as n from el group by 1) t),
    'elig_lv', (select jsonb_build_object('p10', percentile_cont(0.1) within group (order by lv), 'p25', percentile_cont(0.25) within group (order by lv), 'p50', percentile_cont(0.5) within group (order by lv),
        'p75', percentile_cont(0.75) within group (order by lv), 'p90', percentile_cont(0.9) within group (order by lv)) from el),
    'elig_gear', (select jsonb_build_object('n', count(*), 'slots_p50', percentile_cont(0.5) within group (order by n),
        'avgq', jsonb_build_array(percentile_cont(0.1) within group (order by aq), percentile_cont(0.25) within group (order by aq), percentile_cont(0.5) within group (order by aq), percentile_cont(0.75) within group (order by aq), percentile_cont(0.9) within group (order by aq)),
        'avge', jsonb_build_array(percentile_cont(0.1) within group (order by ae), percentile_cont(0.25) within group (order by ae), percentile_cont(0.5) within group (order by ae), percentile_cont(0.75) within group (order by ae), percentile_cont(0.9) within group (order by ae)),
        'wpn_e', jsonb_build_array(percentile_cont(0.1) within group (order by we), percentile_cont(0.25) within group (order by we), percentile_cont(0.5) within group (order by we), percentile_cont(0.75) within group (order by we), percentile_cont(0.9) within group (order by we))) from el where n > 0),
    'elig_wpn_q', (select jsonb_object_agg(coalesce(t.wq, -1), t.n) from (select wq, count(*) as n from el group by 1) t),
    'elig_wpn_e', (select jsonb_object_agg(coalesce(t.we, -1), t.n) from (select we, count(*) as n from el group by 1) t),
    'gobhell_gear', (select jsonb_build_object('n', count(*),
        'avgq', jsonb_build_array(percentile_cont(0.25) within group (order by aq), percentile_cont(0.5) within group (order by aq), percentile_cont(0.75) within group (order by aq)),
        'avge', jsonb_build_array(percentile_cont(0.25) within group (order by ae), percentile_cont(0.5) within group (order by ae), percentile_cont(0.75) within group (order by ae)),
        'wpn_e', jsonb_build_array(percentile_cont(0.25) within group (order by we), percentile_cont(0.5) within group (order by we), percentile_cont(0.75) within group (order by we))) from pp where g >= 2 and n > 0),
    'raid_rooms', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select boss, n, coalesce(result, 'none') as result, count(*) as rooms, round(avg(dur)) as avg_s,
        round(percentile_cont(0.5) within group (order by dur)) as p50_s, round(min(dur)) as min_s, min(started_at)::date as d0, max(started_at)::date as d1 from rr group by 1, 2, 3 order by 1, 2, 3) t),
    'raid_week', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select date_trunc('week', started_at)::date as wk, count(*) as rooms, count(*) filter (where result = 'win') as wins from rr group by 1 order by 1) t),
    'raid_players', (select count(distinct m.user_id) from public.raid_members m join rr on rr.id = m.room),
    'raid_st_win', (select jsonb_build_object('n', count(*), 'ft_p25', percentile_cont(0.25) within group (order by (st ->> 'ft')::numeric), 'ft_p50', percentile_cont(0.5) within group (order by (st ->> 'ft')::numeric),
        'ft_p75', percentile_cont(0.75) within group (order by (st ->> 'ft')::numeric), 'ft_min', min((st ->> 'ft')::numeric), 'dn_avg', round(avg((st ->> 'dn')::numeric), 2), 'en_avg', round(avg((st ->> 'en')::numeric), 2),
        'lv_avg', round(avg((st ->> 'lv')::numeric), 1)) from rm where vote = 'win' and result = 'win'),
    'raid_st_win_n', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select n, count(*) as votes, round(percentile_cont(0.5) within group (order by (st ->> 'ft')::numeric)) as ft_p50, round(avg((st ->> 'dn')::numeric), 1) as dn
        from rm where vote = 'win' and result = 'win' group by 1 order by 1) t),
    'raid_st_fail', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select coalesce(st ->> 'why', '') as why, (st ->> 'ph')::int as ph, count(*) as votes,
        round(avg((st ->> 'hp')::numeric / nullif((st ->> 'mx')::numeric, 0)), 2) as hp_left, round(avg((st ->> 'ft')::numeric)) as ft from rm where vote = 'fail' group by 1, 2 order by 3 desc) t),
    'raid_mech', (select jsonb_build_object('mc', jsonb_build_array(sum((st -> 'mc' ->> 0)::int), sum((st -> 'mc' ->> 1)::int), sum((st -> 'mc' ->> 2)::int)),
        'mf', jsonb_build_array(sum((st -> 'mf' ->> 0)::int), sum((st -> 'mf' ->> 1)::int), sum((st -> 'mf' ->> 2)::int))) from rm where jsonb_typeof(st -> 'mc') = 'array'),
    'raid_cls', (select jsonb_object_agg(t.cls, t.n) from (select coalesce(m.cls, '?') as cls, count(*) as n from public.raid_members m join rr on rr.id = m.room group by 1) t),
    'raid_rw', (select jsonb_object_agg(t.rw, t.n) from (select coalesce(m.rw, 'old') as rw, count(*) as n from public.raid_members m join rr on rr.id = m.room where rr.result = 'win' group by 1) t),
    'raid_dps', (select jsonb_build_object('n', count(*), 'd_p25', percentile_cont(0.25) within group (order by (st ->> 'd')::numeric / nullif((st ->> 'ft')::numeric, 0)),
        'd_p50', percentile_cont(0.5) within group (order by (st ->> 'd')::numeric / nullif((st ->> 'ft')::numeric, 0)), 'd_p75', percentile_cont(0.75) within group (order by (st ->> 'd')::numeric / nullif((st ->> 'ft')::numeric, 0)),
        'd_p90', percentile_cont(0.9) within group (order by (st ->> 'd')::numeric / nullif((st ->> 'ft')::numeric, 0))) from rm where (st ->> 'ft')::numeric > 60 and (st ->> 'd')::numeric > 0)
)) as report;
