-- 團本 v1.25.1 上線後觀察（唯讀）：真人隊伍的通關率、戰鬥時間、第三階段滅團。結果一格 JSON，只有彙總，不含玩家名稱與帳號。
-- 內測服與公開測試服各跑一次。since ＝最低版本 351 生效的時間（發布紀錄），之前的場次另外列在 before（只算 v1.25.0 開放之後）對照。
set transaction read only;
with cut as (select timestamptz '2026-12-24 13:35+00' as t0),
rr as (select r.id, r.boss, r.n, coalesce(r.result, 'none') as result, r.started_at, case when r.started_at >= cut.t0 then 'after' else 'before' end as per
         from public.raid_rooms r, cut where r.env = 'prod' and r.started_at >= timestamptz '2026-12-24 10:46+00'),
st as (select distinct on (m.room) m.room, m.st from public.raid_members m join rr on rr.id = m.room where jsonb_typeof(m.st) = 'object' and m.st ? 'ph' order by m.room, (m.vote = rr.result) desc nulls last, m.slot),
z as (select rr.*, (st.st ->> 'ph')::int as ph, (st.st ->> 'ft')::numeric as ft, (st.st ->> 'dn')::numeric as dn, st.st ->> 'why' as why,
             round((st.st ->> 'hp')::numeric / nullif((st.st ->> 'mx')::numeric, 0) * 100) as hp, st.st -> 'mc' as mc, st.st -> 'mf' as mf from rr left join st on st.room = rr.id)
select jsonb_pretty(jsonb_build_object('at', now(), 'since', (select t0 from cut),
    'sum', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select per, boss, n, count(*) as rooms, count(*) filter (where result = 'win') as win, count(*) filter (where result = 'fail') as fail,
        round(percentile_cont(0.5) within group (order by ft) filter (where result = 'win')) as win_ft_p50, min(ft) filter (where result = 'win') as win_ft_min, max(ft) filter (where result = 'win') as win_ft_max,
        round(avg(dn) filter (where result = 'win'), 1) as win_dn, count(*) filter (where result = 'win' and ph < 3) as win_skip,
        count(*) filter (where result = 'fail' and ph = 1) as fail_p1, count(*) filter (where result = 'fail' and ph = 2) as fail_p2, count(*) filter (where result = 'fail' and ph = 3) as fail_p3
        from z group by 1, 2, 3 order by 1, 2, 3) t),
    'fails', (select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (select per, boss, n, ph, hp, round(ft) as ft, dn, why, mc, mf from z where result = 'fail' order by started_at desc limit 40) t),
    'flags', (select coalesce(jsonb_object_agg(f.kind, f.c), '{}'::jsonb) from (select a.kind, count(*) as c from public.asset_flags a, cut where a.kind like 'raid%' and a.at >= cut.t0 group by 1) f))) as report;
