-- 創辦人驗收：各帳號從配置完成到現在的後台紀錄與資產核對（唯讀）。在內測服資料庫的 SQL Editor 執行；只列驗收帳號。
-- 核對：建立帳號以來每一筆金幣／強化石／鑽石收支的合計 ＝ 現在持有。差 0 才算通過（強化石上架擺攤期間、放在信箱裡的不在持有內）。
with q as (select distinct on (l.target) l.target as u, l.at, l.detail ->> 'preset' as pre from public.audit_log l where l.action = 'qa_preset' order by l.target, l.at desc),
     h as (select q.u, (s.data ->> 'gold')::numeric as g, coalesce((s.data ->> 'dia')::numeric, 0) as d, (select coalesce(sum(coalesce((i.x ->> 'n')::numeric, 1)), 0) from public._inv_all(s.data) i(x) where i.x ->> 'k' = 'stone') as s, s.updated_at as up from q join public.saves s on s.user_id = q.u),
     -- 逐筆收支每小時併入 res_day 再刪掉，兩張都要讀。從建立帳號起算，所以合計要剛好等於現在持有
     l as (select x.user_id as u, x.env, x.src, sum(x.g) as g, sum(x.s) as s, sum(x.d) as d from public.res_log x join q on q.u = x.user_id group by 1, 2, 3
           union all select x.user_id, x.env, x.src, sum(case when x.r = 'gold' then x.vin - x.vout else 0 end), sum(case when x.r = 'stone' then x.vin - x.vout else 0 end), sum(case when x.r = 'dia' then x.vin - x.vout else 0 end) from public.res_day x join q on q.u = x.user_id group by 1, 2, 3),
     r as (select q.u, coalesce(sum(l.g), 0) as g, coalesce(sum(l.s), 0) as s, coalesce(sum(l.d), 0) as d from q left join l on l.u = q.u group by q.u)
select p.name as "帳號", q.pre as "階段", p.last_seen as "最後上線",
    jsonb_build_object('金幣', h.g - r.g, '強化石', h.s - r.s, '鑽石', h.d - r.d) as "資產差額（要全 0）",
    jsonb_build_object('金幣', h.g, '強化石', h.s, '鑽石', h.d) as "現在持有",
    (select jsonb_object_agg(z.k, z.v) from (select l.env || '.' || l.src as k, jsonb_build_array(sum(l.g), sum(l.s), sum(l.d)) as v from l where l.u = q.u group by 1) z) as "收支來源 [金幣,石,鑽石]",
    (select jsonb_agg(jsonb_build_array(g.src, g.d, g.ref) order by g.id) from public.dia_log g where g.user_id = q.u and g.at > q.at) as "鑽石逐筆",
    (select jsonb_agg(jsonb_build_array(z.env, z.dungeon, z.diff, coalesce(z.outcome, '未結束'), coalesce(z.play_s, extract(epoch from z.settled_at - z.started_at)::integer), z.pots, case when hr.run is not null then '自動' else '手動' end, z.cv) order by z.started_at) from public.runs z left join public.hunt_runs hr on hr.run = z.id where z.user_id = q.u and z.started_at > q.at) as "場次 [站,副本,難度,結果,秒,藥水,操作,版本]",
    (select jsonb_agg(jsonb_build_array(rr.boss, coalesce(rr.result, rr.state), rr.n, extract(epoch from rr.ended_at - rr.started_at)::integer, rr.srv, rm.rw) order by rr.created_at) from public.raid_members rm join public.raid_rooms rr on rr.id = rm.room where rm.user_id = q.u and rr.created_at > q.at) as "團本 [王,結果,人數,秒,伺服器主持,獎勵]",
    (select jsonb_agg(jsonb_build_array(t.id, t.st, t.gift, t.why, t.res) order by t.id) from public.trades t where q.u in (t.a, t.b) and t.at > q.at) as "交易",
    (select jsonb_agg(jsonb_build_array(i.id, i.k, i.e, i.n, i.price, i.state, i.fee, i.net) order by i.id) from public.stall_items i where q.u in (i.seller, i.buyer) and i.at > q.at) as "擺攤",
    (select jsonb_agg(jsonb_build_array(v.env, v.n, v.cost, v.dia, v.gold, v.items) order by v.id) from public.vw_ops v where v.user_id = q.u and v.at > q.at) as "小瑪莉 [站,次,花費,鑽石,金幣,物品]",
    (select jsonb_agg(jsonb_build_array(a.env, a.wk, a.pts, a.got, a.dia)) from public.act_week a where a.user_id = q.u) as "活躍 [站,週,點,已領,鑽石]",
    (select jsonb_agg(jsonb_build_array(f.kind, f.n, f.detail)) from public.asset_flags f where f.user_id = q.u and f.last_at > q.at and f.kind not in ('job_fast', 'gear_count')) as "異常（已排除配置造成的註記）",
    (select jsonb_agg(jsonb_build_array(b.title, b.body)) from public.bug_reports b where b.user_id = q.u) as "遊戲內回報"
from q join public.profiles p on p.id = q.u join h on h.u = q.u join r on r.u = q.u order by p.created_at;
