-- OLDLAND Survivors：v1.11.0 技能隨機成長的營運觀察（唯讀）。只有 SELECT；第一行把交易設成唯讀。
-- 用法見 AI自我開發/遊戲經濟健康檢查Skill/SKILL.md〈五〉v1.11.0 段：在專用 Supabase 專案 odnhsczwyzajolgubmgg 的 SQL Editor 執行，結果是一格 JSON，
-- 存成 AI自我開發/經濟健康報告/raw/<日期>-obs.json（不進版本庫：含逐場資料的統計），再寫觀察報告。
-- 版本切分：場次開始時用戶端的快取版本 cv（run_start 寫入，伺服器可信）。cv >= 136 = v1.11.0；132～135 = v1.10.0；
--   發布當下還在打的舊版場次 cv 是 132，所以不會被算成新版。
-- 資料來源：run_obs（2026-12-09 起每場一列，保留 120 天；伺服器欄位可信，c 是用戶端回報的分析摘要，只做參考）＋ runs（只有最近 3 天，沒有金幣）。
-- 排除：env <> 'prod'、GM／測試／停權帳號、名稱像測試帳號的玩家、GM 的變身測試場次。訪客是一般玩家。
set transaction read only;
with k as (select 136 as v11),
cf as (select v from public.game_config where k = 'loot'),
pl as (select p.id, p.created_at from public.profiles p where p.role = 'player' and not p.banned and coalesce(p.name, '') !~* '(測試|test)'),
src as (
    select o.run, o.user_id, o.cv, o.env, o.dungeon, o.diff, o.cls, o.tf, o.started_at, o.at as ended_at, o.outcome, coalesce(o.play_s, 0) as play_s, o.elites, o.kings, o.lords,
           coalesce(o.gold, 0) + coalesce(o.clear, 0) as gold, coalesce(o.stones, 0) as stones, o.loot, coalesce(o.potgold, 0) as potgold, coalesce(o.jobxp, 0) as jobxp, o.c, true as obs
    from public.run_obs o
    union all
    select r.id, r.user_id, r.cv, r.env, r.dungeon, r.diff, r.cls, r.tf, r.started_at, r.settled_at, r.outcome, coalesce(r.play_s, 0), r.elites, r.kings, r.lords,
           null, r.stones, r.loot, null, null, null, false
    from public.runs r where r.settled_at is not null and not r.is_test and not exists (select 1 from public.run_obs o where o.run = r.id)),
rs as (
    select s.*, case when s.cv >= (select v11 from k) then '1.11.0' when s.cv >= 132 then '1.10.0' when s.cv is null then '?' else '<1.10' end as ver,
           s.dungeon || '@' || s.diff as dg, (s.play_s + 90) / 3600.0 as hrs, -- 每場加 1.5 分鐘整備（和經濟健康檢查的口徑相同）
           (select count(*) from jsonb_array_elements(case when jsonb_typeof(s.loot) = 'array' then s.loot else '[]'::jsonb end) x(v), cf
             where (cf.v -> 'items' -> (x.v ->> 0)) ? 'sell' and (cf.v -> 'items' -> (x.v ->> 0) ->> 'q')::int = 2) as g2,
           (select count(*) from jsonb_array_elements(case when jsonb_typeof(s.loot) = 'array' then s.loot else '[]'::jsonb end) x(v), cf
             where (cf.v -> 'items' -> (x.v ->> 0)) ? 'sell' and (cf.v -> 'items' -> (x.v ->> 0) ->> 'q')::int = 3) as g3,
           (select count(*) from jsonb_array_elements(case when jsonb_typeof(s.loot) = 'array' then s.loot else '[]'::jsonb end) x(v), cf
             where (cf.v -> 'items' -> (x.v ->> 0)) ? 'sell' and (cf.v -> 'items' -> (x.v ->> 0) ->> 'q')::int >= 4) as g4,
           (s.started_at - pl.created_at) < interval '3 days' as newbie
    from src s join pl on pl.id = s.user_id where coalesce(s.env, 'prod') = 'prod'),
-- 用戶端摘要（只有 v1.11.0 的場次有）
sg as (select rs.*, (select max((e.v ->> 0)::int) from jsonb_each(case when jsonb_typeof(rs.c -> 'eq') = 'object' then rs.c -> 'eq' else '{}'::jsonb end) e(k, v)) as gq,
              (select round(avg((e.v ->> 1)::numeric)) from jsonb_each(case when jsonb_typeof(rs.c -> 'eq') = 'object' then rs.c -> 'eq' else '{}'::jsonb end) e(k, v)) as ge,
              (select count(*) from jsonb_object_keys(case when jsonb_typeof(rs.c -> 'w') = 'object' then rs.c -> 'w' else '{}'::jsonb end)) as nw
       from rs where rs.ver = '1.11.0' and jsonb_typeof(rs.c) = 'object'),
sgt as (select sg.*, case when gq is null then '0 無裝備' when gq <= 1 then '1 白綠' when gq = 2 then '2 藍' when gq = 3 then '3 紫' else '4 紅' end || case when coalesce(ge, 0) >= 10 then '+10↑' when coalesce(ge, 0) >= 7 then '+7↑' when coalesce(ge, 0) >= 4 then '+4↑' else '' end as tier,
               case when (c ->> 'job')::int >= 30 then 'J30+' when (c ->> 'job')::int >= 20 then 'J20-29' when (c ->> 'job')::int >= 10 then 'J10-19' else 'J1-9' end as jb,
               case when jsonb_typeof(c -> 'b0') = 'array' and jsonb_typeof(c -> 'b1') = 'array' then greatest((c -> 'b1' ->> 0)::numeric - (c -> 'b0' ->> 0)::numeric, 1) end as bsec,
               case when jsonb_typeof(c -> 'b0') = 'array' and jsonb_typeof(c -> 'b1') = 'array' then (c -> 'b1' ->> 1)::numeric - (c -> 'b0' ->> 1)::numeric end as bdmg
        from sg),
w as (select sgt.run, sgt.cls, sgt.outcome, x.key as sk, (x.value ->> 0)::int as lv, (x.value ->> 12)::int as sig, (x.value ->> 13)::int as gx
      from sgt, jsonb_each(case when jsonb_typeof(sgt.c -> 'w') = 'object' then sgt.c -> 'w' else '{}'::jsonb end) x where jsonb_typeof(x.value) = 'array'),
ord as (select rs.ver, rs.user_id, rs.ended_at, lead(rs.started_at) over (partition by rs.user_id order by rs.started_at) as nxt from rs)
select jsonb_build_object(
    'at', now(), 'v11_cv', (select v11 from k),
    'n', (select jsonb_object_agg(ver, n) from (select ver, count(*) n from rs group by 1) z),
    'n_obs', (select count(*) from rs where obs), 'n_runs_only', (select count(*) from rs where not obs),
    'excluded', (select jsonb_build_object('not_prod', count(*) filter (where coalesce(env, 'prod') <> 'prod'), 'not_player', count(*) filter (where user_id not in (select id from pl))) from src),
    'span', (select jsonb_object_agg(ver, jsonb_build_array(mn, mx)) from (select ver, min(started_at) mn, max(ended_at) mx from rs group by 1) z),
    -- 版本 × 副本・難度：場次、人數、結束方式、平均時長、每小時收益（金幣只有 run_obs 才有）
    'dg', (select jsonb_agg(z order by z.ver, z.dg) from (
        select ver, dg, count(*) n, count(distinct user_id) u, count(*) filter (where outcome = 'win') win, count(*) filter (where outcome = 'dead') dead,
               count(*) filter (where outcome = 'retreat') ret, count(*) filter (where outcome not in ('win', 'dead', 'retreat') or outcome is null) oth,
               round(avg(play_s) / 60.0, 1) min, round(sum(hrs), 2) hrs,
               round(sum(gold) / nullif(sum(hrs) filter (where gold is not null), 0)) gold_h, round(sum(stones) / nullif(sum(hrs), 0), 1) st_h,
               round(sum(g2) / nullif(sum(hrs), 0), 2) blue_h, round(sum(g3) / nullif(sum(hrs), 0), 2) pur_h, round(sum(g4) / nullif(sum(hrs), 0), 3) red_h,
               round(sum(potgold) / nullif(sum(gold), 0) * 100) pot_pct, round(sum(jobxp) / nullif(sum(hrs) filter (where jobxp is not null), 0)) job_h
        from rs group by 1, 2) z),
    'cls', (select jsonb_agg(z order by z.ver, z.cls) from (select ver, cls, count(*) n, count(distinct user_id) u, count(*) filter (where outcome = 'win') win, round(avg(play_s) / 60.0, 1) min from rs group by 1, 2) z),
    'newbie', (select jsonb_agg(z) from (select ver, newbie, count(*) n, count(distinct user_id) u, count(*) filter (where outcome = 'win') win, round(avg(play_s) / 60.0, 1) min from rs group by 1, 2) z),
    -- 結算後 15 分鐘內又出征的比例（重玩意願的近似）
    'again', (select jsonb_object_agg(ver, jsonb_build_array(n, a)) from (select ver, count(*) n, count(*) filter (where nxt is not null and nxt - ended_at < interval '15 minutes') a from ord where ended_at is not null group by 1) z),
    -- 高活躍玩家的影響：各版本前 1／前 3 名玩家的場次占比
    'top', (select jsonb_object_agg(ver, jsonb_build_array(tot, t1, t3)) from (select ver, sum(n) tot, max(n) t1, sum(n) filter (where rk <= 3) t3 from (select ver, user_id, count(*) n, row_number() over (partition by ver order by count(*) desc) rk from rs group by 1, 2) y group by 1) z),
    -- 每日（台灣日期）：出征人數、場次、時間（play_day：只看正式站一般玩家）
    'daily', (select jsonb_agg(z order by z.day) from (
        select d.day, count(distinct d.user_id) u, sum(d.runs) runs, round(sum(d.play_s) / 3600.0, 1) hrs, round(sum(d.runs)::numeric / nullif(count(distinct d.user_id), 0), 1) rpu,
               round(sum(d.play_s) / 60.0 / nullif(count(distinct d.user_id), 0)) mpu, max(d.runs) top1
        from public.play_day d join pl on pl.id = d.user_id where d.env = 'prod' and d.day >= current_date - 14 group by 1) z),
    -- ── 以下只有 v1.11.0 的用戶端摘要 ──
    'sg_n', (select count(*) from sgt),
    'q_offer', (select jsonb_agg(s) from (select i, sum((c -> 'of' ->> i)::int) s from sgt, generate_series(0, 4) gs(i) group by i order by i) z),
    'q_pick', (select jsonb_agg(s) from (select i, sum((c -> 'pk' ->> i)::int) s from sgt, generate_series(0, 4) gs(i) group by i order by i) z),
    'dir', (select jsonb_object_agg(kk, jsonb_build_array(o, p)) from (
        select kk, sum(o) o, sum(p) p from (
            select x.key kk, x.value::int o, 0 p from sgt, jsonb_each_text(case when jsonb_typeof(c -> 'od') = 'object' then c -> 'od' else '{}'::jsonb end) x
            union all select x.key, 0, x.value::int from sgt, jsonb_each_text(case when jsonb_typeof(c -> 'pd') = 'object' then c -> 'pd' else '{}'::jsonb end) x) y group by 1) z),
    'skills', (select jsonb_agg(z order by z.cls, z.n desc) from (
        select cls, sk, count(*) n, round(avg(lv), 1) lv, count(*) filter (where lv >= 10) lv10, count(*) filter (where sig = 1) sig, count(*) filter (where gx = 1) gx, count(*) filter (where outcome = 'win') win
        from w group by 1, 2) z),
    'nskill', (select jsonb_agg(z order by z.nw) from (select nw, count(*) n, count(*) filter (where outcome = 'win') win, round(avg(play_s) / 60.0, 1) min from sgt group by 1) z),
    -- 裝備階段（出征時穿戴的最高品質＋平均強化）× 副本・難度：勝率、時長、王戰秒數與每秒輸出、戰場等級
    'tier', (select jsonb_agg(z order by z.dg, z.tier) from (
        select dg, tier, count(*) n, count(distinct user_id) u, count(*) filter (where outcome = 'win') win, round(avg(play_s) / 60.0, 1) min,
               round(avg(bsec)) bsec, round(avg(bdmg / bsec)) bdps, round(avg((c ->> 'lv')::int)) lv, round(avg(potgold)) pot
        from sgt group by 1, 2) z),
    'job', (select jsonb_agg(z order by z.cls, z.jb) from (select cls, jb, count(*) n, count(*) filter (where outcome = 'win') win, round(avg(play_s) / 60.0, 1) min from sgt group by 1, 2) z),
    'soul', (select jsonb_build_object('nf', count(*) filter (where coalesce(c ->> 'nf', '') <> ''), 'nf_win', count(*) filter (where coalesce(c ->> 'nf', '') <> '' and outcome = 'win'),
                                       'tf', count(*) filter (where (c ->> 'tf')::int > 0), 'tf_win', count(*) filter (where (c ->> 'tf')::int > 0 and outcome = 'win'), 'n', count(*)) from sgt),
    'buff', (select jsonb_object_agg(kk, n) from (select x.key kk, count(*) n from sgt, jsonb_each(case when jsonb_typeof(c -> 'bf') = 'object' then c -> 'bf' else '{}'::jsonb end) x group by 1) z),
    -- 選卡偏好：傷害卡占所選卡的比例 × 勝率（看「只選傷害」是否明顯佔優）
    'dpick', (select jsonb_agg(z order by z.b) from (
        select width_bucket(coalesce((c -> 'pd' ->> 'd')::numeric, 0) / nullif((c ->> 'n')::numeric, 0), 0, 1, 5) b, count(*) n, count(*) filter (where outcome = 'win') win,
               round(avg(bdmg / bsec)) bdps from sgt where (c ->> 'n')::int > 0 group by 1) z)
) as obs;
