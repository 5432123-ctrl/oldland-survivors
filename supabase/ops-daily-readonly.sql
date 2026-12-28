-- OLDLAND Survivors：今日營運檢查（唯讀）。只有 SELECT；第一行把交易設成唯讀，任何寫入都會被資料庫拒絕。
-- 用法見 AI自我開發/營運管理Skill/SKILL.md（「執行今日營運檢查」）：在專用 Supabase 專案 odnhsczwyzajolgubmgg 的 SQL Editor 執行，結果是一格 JSON。
-- 需要營運管理中心的更新檔（patch-ops.sql）已套用（ops_events、config_log、play_day、stalls.sink），以及任務系統的更新檔（patch-quest.sql：quest_log）。
-- 不呼叫任何會寫資料的函式（gm_scan、gm_upkeep、gm_econ_snap 都不呼叫）；asset_flags 只讀「上次掃描」留下的結果，要重新掃描請 GM 在營運管理按「唯讀檢查」。
-- 金幣口徑：public._econ_kind（產出 faucet／回收 sink／玩家間轉移 xfer／GM 發放 gm／測試補給 test），和經濟健康檢查相同。
set transaction read only;
with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
pr as (select p.id, p.role, p.banned, p.name from public.profiles p),
-- 新手引導：最近 14 天建立的帳號（不含 GM）。q = 存檔裡的任務進度（src/quest.js 的 save.q）；t = 各里程碑的時間（秒）；back = 建立帳號的隔天之後還有遊玩紀錄
nb as (select p.id, p.role, p.created_at, p.last_seen, s.data -> 'q' as q, coalesce(s.data -> 'q' -> 't', '{}'::jsonb) as t,
        exists (select 1 from public.play_day pd where pd.user_id = p.id and pd.day > (p.created_at at time zone 'Asia/Taipei')::date) as back
    from public.profiles p left join public.saves s on s.user_id = p.id where p.created_at > now() - interval '14 days' and p.role <> 'gm')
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
    'sales_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(si.price) filter (where coalesce(to_jsonb(si) ->> 'cur', 'gold') = 'gold'), 0), 'fee', coalesce(sum(si.fee) filter (where not st.sink and coalesce(to_jsonb(si) ->> 'cur', 'gold') = 'gold'), 0),
        'sink', coalesce(sum(si.price) filter (where st.sink and coalesce(to_jsonb(si) ->> 'cur', 'gold') = 'gold'), 0), -- 鑽石成交另計（2026-12-28 起擺攤以鑽石計價）
        'dia', coalesce(sum(si.price) filter (where to_jsonb(si) ->> 'cur' = 'dia'), 0), 'dia_fee', coalesce(sum(si.fee) filter (where not st.sink and to_jsonb(si) ->> 'cur' = 'dia'), 0), 'dia_sink', coalesce(sum(si.price) filter (where st.sink and to_jsonb(si) ->> 'cur' = 'dia'), 0), 'users', count(distinct si.buyer))
        from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '24 hours'),
    'supply_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(ss.price) filter (where coalesce(to_jsonb(ss) ->> 'cur', 'gold') = 'gold'), 0), 'dia', coalesce(sum(ss.price) filter (where to_jsonb(ss) ->> 'cur' = 'dia'), 0)) from public.stall_sales ss where ss.env = 'prod' and ss.at > now() - interval '24 hours'),
    -- 10. 設定變更（24 小時內）與 GM 操作
    'cfg_changes', (select jsonb_agg(jsonb_build_array(c.id, c.at, c.k, c.actor_kind, c.site, left(coalesce(c.reason, ''), 60)) order by c.at desc)
        from public.config_log c where c.at > now() - interval '24 hours'),
    'gm_actions', (select jsonb_object_agg(z.action, z.n) from (select x.action, count(*) as n from public.audit_log x join pr p on p.id = x.actor
        where p.role = 'gm' and x.at > now() - interval '24 hours' group by 1) z),
    -- 11. 帳號：新帳號（24 小時）、停權、角色分布
    'accounts', (select jsonb_build_object('total', count(*), 'new24', count(*) filter (where pp.created_at > now() - interval '24 hours'),
        'seen24', count(*) filter (where pp.last_seen > now() - interval '24 hours'), 'banned', count(*) filter (where pp.banned),
        'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
    -- 13. 新手引導「冒險者的第一步」（任務系統開放的站別才有資料；Beta 測試期間只有測試玩家）：最近 14 天的新帳號走到哪一步。
    --     steps：走到各里程碑的帳號數（town 第一次進城開始引導 → nb1 和巴洛克談過 → eq 穿上裝備 → nb2 出征前準備完成 → run 第一次出征 → end 第一次結算
    --            → nb3 回報 → nb4 見過雷恩並開過技能樹 → enh 第一次強化 → done 完成）；skip 跳過（新手教學是一次性的，沒有重新體驗）
    --     at：還沒完成也沒跳過的人停在哪個任務（[人數, 其中超過 24 小時沒上線]）；secs：從進城到各里程碑的中位秒數
    --     d1：建立滿一天的帳號裡，隔天之後有回來玩的人數（依引導結果分：done 完成／skip 跳過／mid 中途／none 沒有引導資料）
    'newbie', (select jsonb_build_object(
        'accounts', count(*), 'by_role', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from nb group by 1) z),
        'guided', count(*) filter (where nb.q is not null and nb.q ->> 'old' is null),
        'steps', jsonb_build_object('town', count(*) filter (where nb.t ? 's'), 'nb1', count(*) filter (where nb.t ? 'nb1'), 'eq', count(*) filter (where nb.t ? 'eq'), 'nb2', count(*) filter (where nb.t ? 'nb2'),
            'run', count(*) filter (where nb.t ? 'run'), 'end', count(*) filter (where nb.t ? 'end'), 'nb3', count(*) filter (where nb.t ? 'nb3'), 'nb4', count(*) filter (where nb.t ? 'nb4'),
            'enh', count(*) filter (where nb.t ? 'enh'), 'done', count(*) filter (where nb.t ? 'done')),
        'skip', count(*) filter (where nb.t ? 'skip'),
        'at', (select jsonb_object_agg(z.s, jsonb_build_array(z.n, z.idle)) from (select x.q ->> 's' as s, count(*) as n, count(*) filter (where x.last_seen < now() - interval '24 hours') as idle
            from nb x where x.q is not null and x.q ->> 'old' is null and x.q ->> 'done' is null and x.q ->> 's' is not null group by 1) z),
        'secs', jsonb_build_object(
            'to_nb1', percentile_cont(0.5) within group (order by (nb.t ->> 'nb1')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'nb1' and nb.t ? 's' and not nb.t ? 're'),
            'to_run', percentile_cont(0.5) within group (order by (nb.t ->> 'run')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'run' and nb.t ? 's' and not nb.t ? 're'),
            'to_end', percentile_cont(0.5) within group (order by (nb.t ->> 'end')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'end' and nb.t ? 's' and not nb.t ? 're'),
            'to_done', percentile_cont(0.5) within group (order by (nb.t ->> 'done')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'done' and nb.t ? 's' and not nb.t ? 're')),
        'd1', jsonb_build_object('base', count(*) filter (where nb.created_at < now() - interval '1 day'), 'back', count(*) filter (where nb.back and nb.created_at < now() - interval '1 day'),
            'done', jsonb_build_array(count(*) filter (where nb.created_at < now() - interval '1 day' and nb.t ? 'done'), count(*) filter (where nb.back and nb.created_at < now() - interval '1 day' and nb.t ? 'done')),
            'skip', jsonb_build_array(count(*) filter (where nb.created_at < now() - interval '1 day' and nb.t ? 'skip' and not nb.t ? 'done'), count(*) filter (where nb.back and nb.created_at < now() - interval '1 day' and nb.t ? 'skip' and not nb.t ? 'done')),
            'mid', jsonb_build_array(count(*) filter (where nb.created_at < now() - interval '1 day' and nb.t ? 's' and not nb.t ? 'done' and not nb.t ? 'skip'), count(*) filter (where nb.back and nb.created_at < now() - interval '1 day' and nb.t ? 's' and not nb.t ? 'done' and not nb.t ? 'skip')),
            'none', jsonb_build_array(count(*) filter (where nb.created_at < now() - interval '1 day' and not nb.t ? 's'), count(*) filter (where nb.back and nb.created_at < now() - interval '1 day' and not nb.t ? 's')))
        ) from nb),
    -- 任務獎勵的實際領取（伺服器紀錄 quest_log；站別|任務 → 人數）。nb3 = 打完第一場並回報、nb5 = 完成基礎教學（之後邀請碼的「有效遊玩」也看這張表）
    'newbie_claims', (select jsonb_object_agg(z.kk, z.n) from (select ql.env || '|' || ql.q as kk, count(*) as n from public.quest_log ql where ql.at > now() - interval '14 days' group by 1) z),
    -- 14. 祝福強化（v1.9.0）：24 小時內一般玩家的爆裝、精華產出、合成、祝福強化；開關狀態與單人異常（單日合成 ≥ 300 顆或精華進帳 ≥ 3,000）
    'bless_24h', (select jsonb_build_object('on', (select g.v -> 'on' from public.game_config g where g.k = 'bless'),
        'broke', count(*) filter (where l.ev = 'enh' and l.broke), 'shard_in', coalesce(sum(l.sh) filter (where l.ev = 'enh'), 0),
        'craft', coalesce(sum(l.bs) filter (where l.ev = 'craft'), 0), 'b_ok', count(*) filter (where l.ev = 'enh' and l.mode = 'b' and l.ok), 'b_fail', count(*) filter (where l.ev = 'enh' and l.mode = 'b' and not l.ok),
        'test', (select count(*) from public.bless_log t where t.src = 'test' and t.at > now() - interval '24 hours'),
        'warn', (select jsonb_agg(jsonb_build_array(left(z.user_id::text, 8), z.bs, z.sh)) from (select x.user_id, coalesce(sum(x.bs) filter (where x.ev = 'craft'), 0) as bs, coalesce(sum(x.sh) filter (where x.ev = 'enh'), 0) as sh
            from public.bless_log x where x.src = 'save' and x.at > now() - interval '24 hours' and coalesce(x.role, 'player') = 'player' group by 1) z where z.bs >= 300 or z.sh >= 3000))
        from public.bless_log l where l.src = 'save' and l.at > now() - interval '24 hours' and coalesce(l.role, 'player') = 'player'),
    -- 12. 資料量（評估成本與保留期限）
    -- v1.11.0 營運觀察（2026-12-09 起）：24 小時內正式站一般玩家的場次摘要是否正常寫入——結算數 vs run_obs 列數、新版（cv >= 136）帶摘要的比例、舊版場次還剩多少
    'obs_24h', (select jsonb_build_object(
        'settled', (select count(*) from public.runs r join public.profiles p on p.id = r.user_id where p.role = 'player' and coalesce(r.env, 'prod') = 'prod' and r.settled_at > now() - interval '24 hours' and not r.is_test),
        'rows', count(*), 'v11', count(*) filter (where o.cv >= 136), 'v11_c', count(*) filter (where o.cv >= 136 and o.c is not null), 'old', count(*) filter (where o.cv < 136),
        'oc', (select jsonb_object_agg(coalesce(x.outcome, '?'), x.n) from (select outcome, count(*) n from public.run_obs where at > now() - interval '24 hours' and env = 'prod' and role = 'player' group by 1) x))
        from public.run_obs o where o.at > now() - interval '24 hours' and o.env = 'prod' and o.role = 'player'),
    'sizes', (select jsonb_object_agg(z.t, z.n) from (
        select 'asset_log' as t, count(*) as n from public.asset_log union all select 'audit_log', count(*) from public.audit_log
        union all select 'econ_daily', count(*) from public.econ_daily union all select 'play_day', count(*) from public.play_day
        union all select 'ops_events', count(*) from public.ops_events union all select 'config_log', count(*) from public.config_log
        union all select 'quest_log', count(*) from public.quest_log union all select 'bless_log', count(*) from public.bless_log union all select 'runs', count(*) from public.runs union all select 'mails', count(*) from public.mails union all select 'run_obs', count(*) from public.run_obs) z),
    'db_bytes', pg_database_size(current_database())
)::text as report;
