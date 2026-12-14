-- 新手普通副本經濟（唯讀，v1.18.1 盤點用）：正式服、一般玩家、run_obs 的逐場摘要，只輸出彙總（沒有帳號、名稱、場次編號）。
-- 在 Supabase SQL Editor 執行；不寫入任何資料。
-- 欄位：副本@難度、職業、JOB 等級帶（出征時的等級）、場、玩家數、通關率、平均分鐘、平均帶回金幣（撿到＋通關）、平均藥水金幣、平均淨額、淨額 >= 0 的場次比例、
--       平均喝掉的紅／橙／白、平均藥水回復量（HP）、平均帶回的裝備件數。
with r as (
    select o.dungeon || '@' || o.diff as dd, o.cls, o.user_id,
           case when coalesce(o.job_lv, 1) <= 5 then 'J1-5' when o.job_lv <= 15 then 'J6-15' else 'J16+' end as jb,
           o.outcome, o.play_s, coalesce(o.gold, 0) + coalesce(o.clear, 0) as inc, coalesce(o.potgold, 0) as pg,
           coalesce((o.pots ->> 'pot_r')::numeric, 0) as pr, coalesce((o.pots ->> 'pot_o')::numeric, 0) as po, coalesce((o.pots ->> 'pot_w')::numeric, 0) as pw,
           (select count(*) from jsonb_array_elements(case when jsonb_typeof(o.loot) = 'array' then o.loot else '[]'::jsonb end) x where jsonb_typeof(x) = 'array' and x ->> 0 not in ('stone', 'pot_r', 'pot_o', 'pot_w')) as gear
    from public.run_obs o
    where o.env = 'prod' and o.role = 'player' and o.pv = 2 and o.diff = 0 and coalesce(o.play_s, 0) >= 60
)
select dd, cls, jb, count(*) as runs, count(distinct user_id) as players,
       round(100.0 * count(*) filter (where outcome = 'win') / nullif(count(*), 0)) as win_pct,
       round(avg(play_s) / 60.0, 1) as min,
       round(avg(inc)) as income, round(avg(pg)) as potgold, round(avg(inc - pg)) as net,
       round(100.0 * count(*) filter (where inc - pg >= 0) / nullif(count(*), 0)) as net_ok_pct,
       round(avg(pr), 1) as red, round(avg(po), 1) as orange, round(avg(pw), 1) as white,
       round(avg(pr * 5 + po * 10 + pw * 20)) as heal_hp, round(avg(gear), 2) as gear
from r
group by rollup ((dd, cls, jb))
order by dd nulls last, cls, jb;
