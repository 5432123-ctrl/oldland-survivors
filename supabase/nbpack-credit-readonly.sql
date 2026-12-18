-- T-I09 新手階段禮包：舊「初心者補給」實際領到哪一版的唯讀判定（只有 select）。不輸出帳號識別碼，只輸出序號與證據。
-- 舊補給：v1.18.1（2026-12-14 11:55:57 UTC 套用設定）之前是紅水 200；之後是紅 3000／橙 500／白 200。
-- 證據順序（可信的實際紀錄優先，不用建立日期推定）：
--   A. 存檔備份：最後一份「還沒領」與第一份「已領」的時間都落在切換點同一側 → 確定。
--   B. 藥水增量：同一段時間窗內（還沒領的備份 → 已領的備份或目前存檔）橙水增加 ≥ 300 或白水增加 ≥ 100 → 新版；
--      橙、白都沒增加且紅水增加 150–1000 → 舊版。
--   其餘 → unknown（交由安全轉換規則處理）。
with
cut as (select '2026-12-14T11:55:57Z'::timestamptz as t),
acc as (
    select p.id, p.created_at, s.data, s.updated_at
    from public.profiles p join public.saves s on s.user_id = p.id
    where coalesce(s.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')
),
pc as ( -- 某份存檔裡的紅／橙／白藥水總數（背包、身上、暫存箱、倉庫）
    select a.id,
        (select max(b.created_at) from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null')) as t_no,
        (select min(b.created_at) from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')) as t_yes,
        a.created_at, a.updated_at, a.data
    from acc a
),
ev as (
    select pc.*,
        (select b.data from public.save_backups b where b.user_id = pc.id and b.created_at = pc.t_no limit 1) as d_no,
        coalesce((select b.data from public.save_backups b where b.user_id = pc.id and b.created_at = pc.t_yes limit 1), pc.data) as d_yes
    from pc
),
cnt as (
    select ev.*,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(coalesce(ev.d_no, '{}'::jsonb)) x where x ->> 'k' = 'pot_r') as r0,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(coalesce(ev.d_no, '{}'::jsonb)) x where x ->> 'k' = 'pot_o') as o0,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(coalesce(ev.d_no, '{}'::jsonb)) x where x ->> 'k' = 'pot_w') as w0,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(ev.d_yes) x where x ->> 'k' = 'pot_r') as r1,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(ev.d_yes) x where x ->> 'k' = 'pot_o') as o1,
        (select coalesce(sum(coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(ev.d_yes) x where x ->> 'k' = 'pot_w') as w1
    from ev
),
cls as (
    select c.*, cut.t,
        greatest(c.created_at, coalesce(c.t_no, c.created_at)) as lo,
        coalesce(c.t_yes, c.updated_at) as hi,
        case
            when c.t_yes is not null and c.t_yes < cut.t then 'old:backup'
            when c.t_yes is null and c.updated_at < cut.t then 'old:save_time'
            when greatest(c.created_at, coalesce(c.t_no, c.created_at)) >= cut.t then 'new:backup'
            when (c.o1 - c.o0) >= 300 or (c.w1 - c.w0) >= 100 then 'new:potions'
            when (c.o1 - c.o0) <= 0 and (c.w1 - c.w0) <= 0 and (c.r1 - c.r0) between 150 and 1000 then 'old:potions'
            else 'unknown' end as verdict
    from cnt c, cut
)
select jsonb_pretty(jsonb_build_object(
    'now', now(),
    'claimed', (select count(*) from cls),
    'verdicts', (select jsonb_object_agg(verdict, n) from (select verdict, count(*) n from cls group by 1) z),
    'rows', (select jsonb_agg(jsonb_build_object('i', i, 'v', verdict, 'created', created_at::date, 'lo', lo, 'hi', hi, 'has_no_bk', d_no is not null, 'has_yes_bk', t_yes is not null,
                 'd_r', r1 - r0, 'd_o', o1 - o0, 'd_w', w1 - w0) order by i)
             from (select cls.*, row_number() over (order by created_at) i from cls) z where verdict not in ('old:backup'))
)) as credit;
