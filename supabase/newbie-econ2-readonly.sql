-- 普通副本生存經濟（唯讀，v1.18.1 第二輪）：正式服、一般玩家、v1.12.0 新節奏以後的場次，只輸出彙總（沒有帳號、名稱、場次編號）。
-- 在 Supabase SQL Editor 執行；不寫入任何資料。結果是一格文字（每行一組，欄位用 | 分隔）。
-- 裝備分級（出征時穿的裝備，run_obs.c.eq = { 部位: [品質, 強化] }）：
--   wood ＝ 只有武器或沒有裝備，全部白色、沒強化；white ＝ 穿了 2 件以上、全部白色、強化 ≤ 2；dev ＝ 有綠色以上或強化 ≥ 3。
-- 第一段 N：普通難度，依 副本・職業（基礎職業＝二轉前）・裝備分級。第二段 D：全部難度的藥水花費與收入（看藥水價格對全遊戲的影響）。
-- 欄位 N：段|副本|職業|裝備|場|人|通關%|陣亡%|分|帶回金幣|藥水金幣|淨|藥水回復HP|紅|橙|白|最大生命|JOB
-- 欄位 D：段|難度|裝備|場|人|帶回金幣合計|藥水金幣合計|藥水回復HP合計|紅瓶合計|橙瓶合計|白瓶合計
with o as (
    select o.*, coalesce(o.c -> 'eq', '{}'::jsonb) as eq,
           coalesce((o.pots ->> 'pot_r')::numeric, 0) as pr, coalesce((o.pots ->> 'pot_o')::numeric, 0) as po, coalesce((o.pots ->> 'pot_w')::numeric, 0) as pw,
           coalesce(o.gold, 0) + coalesce(o.clear, 0) as inc, coalesce(o.potgold, 0) as pg
    from public.run_obs o
    where o.env = 'prod' and o.role = 'player' and o.pv = 2 and coalesce(o.play_s, 0) >= 60
), g as (
    select o.*,
           (select count(*) from jsonb_each(o.eq)) as n_eq,
           (select coalesce(max((v ->> 0)::integer), -1) from jsonb_each(o.eq) e(k, v) where jsonb_typeof(v) = 'array') as qmax,
           (select coalesce(max((v ->> 1)::integer), 0) from jsonb_each(o.eq) e(k, v) where jsonb_typeof(v) = 'array') as emax
    from o
), t as (
    select g.*, case when g.c is null then 'n/a' when g.qmax >= 1 or g.emax >= 3 then 'dev' when g.n_eq >= 2 then 'white' else 'wood' end as tier,
           pr * 5 + po * 10 + pw * 20 as heal
    from g
), n as (
    select 'N' as s, dungeon, cls, tier, count(*) as runs, count(distinct user_id) as players,
           round(100.0 * count(*) filter (where outcome = 'win') / nullif(count(*), 0)) as win,
           round(100.0 * count(*) filter (where outcome = 'dead') / nullif(count(*), 0)) as dead,
           round(avg(play_s) / 60.0, 1) as mins, round(avg(inc)) as inc, round(avg(pg)) as pg, round(avg(inc - pg)) as net,
           round(avg(heal)) as heal, round(avg(pr), 1) as r, round(avg(po), 1) as o, round(avg(pw), 1) as w,
           round(avg((c ->> 'hp0')::numeric)) as hp0, round(avg(job_lv), 1) as job
    from t where diff = 0 and cls in ('knight', 'mage', 'archer', 'swordsman')
    group by rollup (dungeon, cls, tier)
), d as (
    select 'D' as s, diff, tier, count(*) as runs, count(distinct user_id) as players, round(sum(inc)) as inc, round(sum(pg)) as pg,
           round(sum(heal)) as heal, sum(pr) as r, sum(po) as o, sum(pw) as w
    from t group by rollup (diff, tier)
)
select concat_ws(E'\n',
    (select string_agg(concat_ws('|', s, coalesce(dungeon, '*'), coalesce(cls, '*'), coalesce(tier, '*'), runs, players, win, dead, mins, inc, pg, net, heal, r, o, w, hp0, job), E'\n' order by dungeon nulls last, cls nulls last, tier nulls last) from n),
    (select string_agg(concat_ws('|', s, coalesce(diff::text, '*'), coalesce(tier, '*'), runs, players, inc, pg, heal, r, o, w), E'\n' order by diff nulls last, tier nulls last) from d)
) as result;
