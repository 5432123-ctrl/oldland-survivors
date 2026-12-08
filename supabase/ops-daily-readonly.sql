-- OLDLAND Survivors：今日營運檢查（唯讀）。只有 SELECT；第一行把交易設成唯讀，任何寫入都會被資料庫拒絕。
-- 用法見 AI自我開發/營運管理Skill/SKILL.md（「執行今日營運檢查」）：在專用 Supabase 專案 odnhsczwyzajolgubmgg 的 SQL Editor 執行，結果是一格 JSON。
-- 需要營運管理中心的更新檔（patch-ops.sql）已套用（ops_events、config_log、play_day、stalls.sink）。
-- 不呼叫任何會寫資料的函式（gm_scan、gm_upkeep、gm_econ_snap 都不呼叫）；asset_flags 只讀「上次掃描」留下的結果，要重新掃描請 GM 在營運管理按「唯讀檢查」。
-- 金幣口徑：public._econ_kind（產出 faucet／回收 sink／玩家間轉移 xfer／GM 發放 gm／測試補給 test），和經濟健康檢查相同。
set transaction read only;
with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
pr as (select p.id, p.role, p.banned, p.name from public.profiles p)
select jsonb_build_object(
    'at', now(),
    -- 1. 伺服器狀態：營運模式（正式服／Beta）、排程中的重啟
    'ops', (select v from public.game_config where k = 'ops'),
    'restarts', (select jsonb_agg(jsonb_build_array(r.id, r.ch, r.at, r.min_v, r.reason)) from public.restarts r where r.cancelled_at is null and r.at > now() - interval '1 day'),
    -- 2. 事件中心：未處理（open／watch）依風險與種類；最近 15 筆
    'events_open', (select jsonb_object_agg(z.kk, z.n) from (select e.state || '|' || e.sev || '|' || e.kind as kk, count(*) as n from public.ops_events e where e.state <> 'closed' group by 1) z),
    'events_recent', (select jsonb_agg(jsonb_build_array(e.id, e.last_at, e.site, e.kind, e.sev, left(e.title, 60), e.n, e.state, e.notify, e.nstate) order by e.last_at desc)
        from (select * from public.ops_events order by last_at desc limit 15) e),
    -- 3. 通知：待送／失敗（還沒有串接外部通道時，pending 只代表「應該通知」，不是「已通知」）
    'notify', (select jsonb_object_agg(z.kk, z.n) from (select e.notify || '|' || e.nstate as kk, count(*) as n from public.ops_events e where e.notify <> 'none' group by 1) z),
    -- 4. 資產異常紀錄（上次掃描結果）：未處理依種類×風險；新增（24 小時內）
    'flags_open', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.new24)) from (select f.kind || '|' || f.sev as kk, count(*) as n, count(*) filter (where f.at > now() - interval '24 hours') as new24
        from public.asset_flags f where f.state = 'open' group by 1) z),
    'flags_top', (select jsonb_agg(jsonb_build_array(f.id, f.kind, f.sev, f.n, coalesce(p.name, left(f.user_id::text, 8)), coalesce(p.role, '?'), f.last_at) order by f.sev desc, f.last_at desc)
        from (select * from public.asset_flags where state = 'open' order by sev desc, last_at desc limit 15) f left join pr p on p.id = f.user_id),
    'scan', (select jsonb_build_object('scan_at', v -> 'scan_at', 'scan_n', v -> 'scan_n', 'exec', v -> 'exec') from public.game_config where k = 'assets'),
    -- 5. 玩家回報：未處理的 BUG（只看標題與時間；回覆與補償由經營者決定）
    'bugs', (select jsonb_agg(jsonb_build_array(b.id, b.created_at, b.state, coalesce(b.name, '?'), left(b.title, 60), b.shots, b.reply is not null) order by b.created_at desc)
        from public.bug_reports b where b.state in ('open', 'ack')),
    -- 6. 遊玩：今天與昨天（台灣日期）的每日摘要（正式服、一般玩家）；結束方式分布
    'play', (select jsonb_object_agg(z.day, jsonb_build_array(z.u, z.runs, z.wins, z.h, z.gold)) from (
        select pd.day::text as day, count(*) as u, sum(pd.runs) as runs, sum(pd.wins) as wins, round(sum(pd.play_s) / 3600.0, 1) as h, sum(pd.gold) as gold
        from public.play_day pd join pr p on p.id = pd.user_id, d where pd.env = 'prod' and p.role = 'player' and pd.day >= d.d0 - 1 group by pd.day) z),
    'play_oc', (select jsonb_object_agg(z.k, z.n) from (select o.key as k, sum((o.value #>> '{}')::numeric) as n
        from public.play_day pd join pr p on p.id = pd.user_id cross join lateral jsonb_each(pd.oc) o, d where pd.env = 'prod' and p.role = 'player' and pd.day >= d.d0 - 1 group by 1) z),
    -- 7. 場次：還沒結算的（超過 60 分鐘多半是關掉頁面，下次登入時補領；不給尚未達成的通關獎勵）
    'runs_open', (select jsonb_build_object('n', count(*), 'over60', count(*) filter (where r.started_at < now() - interval '60 minutes'),
        'oldest_min', round(extract(epoch from now() - min(r.started_at)) / 60)) from public.runs r where r.settled_at is null),
    -- 8. 經濟：最近 2 天依口徑分類（正式服；一般玩家）＋ GM／測試帳號另列
    'econ', (select jsonb_object_agg(z.kk, z.v) from (select ed.day || '|' || public._econ_kind(ed.m) || '|' || ed.m as kk, sum(ed.v) as v
        from public.econ_daily ed, d where ed.env = 'prod' and ed.role = 'player' and ed.day >= d.d0 - 1 and public._econ_kind(ed.m) <> 'other' group by 1) z),
    'econ_other', (select jsonb_object_agg(z.kk, z.v) from (select ed.role || '|' || public._econ_kind(ed.m) || '|' || ed.m as kk, sum(ed.v) as v
        from public.econ_daily ed, d where ed.env = 'prod' and ed.role <> 'player' and ed.day >= d.d0 - 1 and public._econ_kind(ed.m) <> 'other' group by 1) z),
    -- 9. 市集：開張中的攤位（含 GM 攤位與是否已轉成供應攤）、24 小時內成交
    'stalls_open', (select jsonb_agg(jsonb_build_array(st.id, coalesce(p.role, '?'), st.owner, st.name, st.kind, st.sink, st.left_n, st.expires_at) order by st.id)
        from public.stalls st left join pr p on p.id = st.user_id where st.env = 'prod' and st.closed_at is null),
    'sales_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(si.price), 0), 'fee', coalesce(sum(si.fee) filter (where not st.sink), 0),
        'sink', coalesce(sum(si.price) filter (where st.sink), 0), 'users', count(distinct si.buyer))
        from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '24 hours'),
    'supply_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(ss.price), 0)) from public.stall_sales ss where ss.env = 'prod' and ss.at > now() - interval '24 hours'),
    -- 10. 設定變更（24 小時內）與 GM 操作
    'cfg_changes', (select jsonb_agg(jsonb_build_array(c.id, c.at, c.k, c.actor_kind, c.site, left(coalesce(c.reason, ''), 60)) order by c.at desc)
        from public.config_log c where c.at > now() - interval '24 hours'),
    'gm_actions', (select jsonb_object_agg(z.action, z.n) from (select x.action, count(*) as n from public.audit_log x join pr p on p.id = x.actor
        where p.role = 'gm' and x.at > now() - interval '24 hours' group by 1) z),
    -- 11. 帳號：新帳號（24 小時）、停權、角色分布
    'accounts', (select jsonb_build_object('total', count(*), 'new24', count(*) filter (where pp.created_at > now() - interval '24 hours'),
        'seen24', count(*) filter (where pp.last_seen > now() - interval '24 hours'), 'banned', count(*) filter (where pp.banned),
        'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
    -- 12. 資料量（評估成本與保留期限）
    'sizes', (select jsonb_object_agg(z.t, z.n) from (
        select 'asset_log' as t, count(*) as n from public.asset_log union all select 'audit_log', count(*) from public.audit_log
        union all select 'econ_daily', count(*) from public.econ_daily union all select 'play_day', count(*) from public.play_day
        union all select 'ops_events', count(*) from public.ops_events union all select 'config_log', count(*) from public.config_log
        union all select 'runs', count(*) from public.runs union all select 'mails', count(*) from public.mails) z),
    'db_bytes', pg_database_size(current_database())
)::text as report;
