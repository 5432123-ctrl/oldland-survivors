-- OLDLAND Survivors：經濟健康檢查（唯讀）。只有 SELECT；第一行把交易設成唯讀，任何寫入都會被資料庫拒絕。
-- 用法見 AI自我開發/遊戲經濟健康檢查Skill/SKILL.md：在專用 Supabase 專案 odnhsczwyzajolgubmgg 的 SQL Editor 執行，結果是一格 JSON，
-- 存成 AI自我開發/經濟健康報告/raw/<日期>.json，再跑 node tools/econ-report.mjs 產生報告與歷史指標。
-- 統計口徑：正式服（env = 'prod'）、一般玩家（role = 'player' 且未停權）；GM、測試帳號、停權帳號另列，不進主要統計。訪客是一般玩家。
-- 不呼叫任何會寫資料的函式（gm_econ_snap、gm_scan、gm_upkeep 都不呼叫）。
-- 金幣口徑和伺服器 public._econ_kind 相同：產出（gold_in:*）、回收（gold_out:*、stall_fee、wheel_in:gold；含擺攤租金、GM 供應攤全額）、
-- 轉移（玩家間成交 gold_out:stall_buy／賣方實收 gold_in:stall，不算產出或回收）、GM 發放（gold_in:mail）、測試補給（gold_in:supply）另列。
-- 2026-12-28 起擺攤與即時交易以鑽石計價：鑽石不和金幣加總（market 的攤位種類加 _dia；econ 裡是 dia_in:*、dia_out:*、dia_fee:*）。
set transaction read only;
with c as (select v from public.game_config where k = 'loot'),
pl as ( -- 一般玩家（排除 GM／測試／停權）
    select p.id, p.name, p.created_at, p.last_seen, coalesce(u.is_anonymous, false) as guest, coalesce(s.data, '{}'::jsonb) as d, s.updated_at as saved_at
    from public.profiles p left join public.saves s on s.user_id = p.id left join auth.users u on u.id = p.id
    where p.role = 'player' and not p.banned),
ex as (select p.id, case when p.banned then 'banned' else p.role end as why from public.profiles p where p.role <> 'player' or p.banned),
inv as ( -- 存檔裡每一件道具與所在位置
    select pl.id, x.loc, x.it from pl cross join lateral (
        select 'bag' as loc, b.v as it from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'bag') = 'array' then pl.d -> 'bag' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'eq', e.v from jsonb_each(case when jsonb_typeof(pl.d -> 'eq') = 'object' then pl.d -> 'eq' else '{}'::jsonb end) e(k, v) where jsonb_typeof(e.v) = 'object'
        union all select 'eq', e.v from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'eq') = 'array' then pl.d -> 'eq' else '[]'::jsonb end) e(v) where jsonb_typeof(e.v) = 'object'
        union all select 'box', b.v from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'box') = 'array' then pl.d -> 'box' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object'
        union all select 'wh', b.v from jsonb_array_elements(case when jsonb_typeof(pl.d -> 'wh') = 'array' then pl.d -> 'wh' else '[]'::jsonb end) b(v) where jsonb_typeof(b.v) = 'object') x),
iv as (select inv.*, inv.it ->> 'k' as k, (c.v -> 'items' -> (inv.it ->> 'k')) ? 'sell' as gear, (c.v -> 'items' -> (inv.it ->> 'k') ->> 'q')::int as q,
        coalesce((c.v -> 'items' -> (inv.it ->> 'k') ->> 'w')::int, 0) as w,
        greatest(coalesce(case when jsonb_typeof(inv.it -> 'n') = 'number' then (inv.it ->> 'n')::numeric end, 1), 1) as n,
        coalesce(case when jsonb_typeof(inv.it -> 'e') = 'number' then (inv.it ->> 'e')::int end, 0) as e
    from inv cross join c),
um as ( -- 未領信件附件（含戰利品寄存信）
    select m.user_id as id, m.kind, m.expires_at, a.v as it from public.mails m, jsonb_array_elements(m.items) a(v)
    where m.claimed_at is null and m.deleted_at is null and m.user_id in (select id from pl)),
rn as ( -- 最近 3 天的副本場次（runs 只放 3 天，之後搬到 run_arc；逐場看更久用 launch/econ-watch-readonly.sql，每日彙總 econ 不受影響）
    select r.*, (r.started_at at time zone 'Asia/Taipei')::date as day, coalesce(x.why, 'player') as who,
        extract(epoch from (r.settled_at - r.started_at)) as dur, r.lords > 0 as won,
        (r.wheel is not null)::int + coalesce(r.spins, 0) as turns
    from public.runs r left join ex x on x.id = r.user_id),
rx as ( -- 每場的理論期望裝備（目前生效的 pe／pk／pl，副本自己的表優先；討伐寶箱 2026-12-28 取消，沒有盤面設定就是 0）與實際裝備（依品質）
    select rn.id, rn.user_id, rn.dungeon, rn.diff, rn.cls, rn.day, rn.who, rn.dur, rn.won, rn.turns, rn.elites, rn.kings, rn.lords, rn.stones, rn.settled_at, rn.started_at, rn.pots,
        (select jsonb_agg(round((rn.elites * coalesce((coalesce(c.v -> 'dg' -> rn.dungeon -> 'pe', c.v -> 'pe') -> rn.diff ->> q)::numeric, 0) + rn.kings * coalesce((coalesce(c.v -> 'dg' -> rn.dungeon -> 'pk', c.v -> 'pk') -> rn.diff ->> q)::numeric, 0)
             + rn.lords * coalesce((coalesce(c.v -> 'dg' -> rn.dungeon -> 'pl', c.v -> 'pl') -> rn.diff ->> q)::numeric, 0)
             + rn.turns * coalesce((select sum((g ->> 3)::numeric * ((g ->> 1)::numeric + (g ->> 2)::numeric) / 2) from jsonb_array_elements(c.v -> 'dg' -> rn.dungeon -> 'board' -> rn.diff -> 'g') g
                 where (g ->> 0)::int = q and q <= (c.v ->> 'qmax')::int), 0)) / 100, 5) order by q) from generate_series(0, 5) q) as expq,
        (select jsonb_agg(coalesce((select sum((l.v ->> 1)::numeric) from jsonb_array_elements(rn.loot) l(v)
             where (c.v -> 'items' -> (l.v ->> 0)) ? 'sell' and (c.v -> 'items' -> (l.v ->> 0) ->> 'q')::int = q), 0) order by q) from generate_series(0, 5) q) as gotq,
        (select coalesce(sum((p.value #>> '{}')::numeric) filter (where p.key = 'pot_r'), 0) * coalesce((c.v -> 'pot' -> 'buy' ->> 'pot_r')::numeric, 20) + coalesce(sum((p.value #>> '{}')::numeric) filter (where p.key = 'pot_o'), 0) * coalesce((c.v -> 'pot' -> 'buy' ->> 'pot_o')::numeric, 60)
              + coalesce(sum((p.value #>> '{}')::numeric) filter (where p.key = 'pot_w'), 0) * coalesce((c.v -> 'pot' -> 'buy' ->> 'pot_w')::numeric, 180)
         from jsonb_each(case when jsonb_typeof(rn.pots) = 'object' then rn.pots else '{}'::jsonb end) p) as potg
    from rn cross join c),
al as ( -- 裝備履歷（正式服、一般玩家）
    select a.*, extract(epoch from (now() - a.at)) / 3600 as age_h from public.asset_log a where coalesce(a.env, 'prod') = 'prod' and a.user_id in (select id from pl)),
ed as (select * from public.econ_daily where env = 'prod')
select jsonb_build_object(
    'at', now(),
    'cfg', (select jsonb_build_object('v', c.v -> 'v', 'qmax', c.v -> 'qmax', 'pe', c.v -> 'pe', 'pk', c.v -> 'pk', 'pl', c.v -> 'pl', 'pot', c.v -> 'pot', 'job_cap', c.v -> 'job' -> 'cap',
            'dg', (select jsonb_object_agg(dd.k, jsonb_build_object('sc', dd.x -> 'sc', 'se', dd.x -> 'se', 'sb', dd.x -> 'sb', 'clear', dd.x -> 'clear', 'first', dd.x -> 'first', 'spin', dd.x -> 'spin', 'coin', dd.x -> 'coin',
                'board_g', (select jsonb_agg(b -> 'g') from jsonb_array_elements(dd.x -> 'board') b))) from jsonb_each(c.v -> 'dg') dd(k, x)),
            'updated_at', (select updated_at from public.game_config where k = 'loot'),
            'strict', (select v from public.game_config where k = 'loot_strict'), 'epoch', (select v from public.game_config where k = 'epoch')) from c),
    'span', jsonb_build_object('first_profile', (select min(created_at) from public.profiles), 'season_reset', (select max(at) from public.audit_log where action = 'season_reset'),
        'econ_from', (select min(day) from ed), 'alog_from', (select min(at) from public.asset_log), 'runs_from', (select min(started_at) from public.runs)),
    'excluded', (select jsonb_object_agg(why, n) from (select why, count(*) as n from ex group by why) z),
    -- 每位一般玩家一列（陣列欄位見 tools/econ-report.mjs 的 P 索引）
    'players', (select jsonb_agg(jsonb_build_array(
        pl.name, left(pl.id::text, 8), pl.guest, round(extract(epoch from pl.created_at)), round(extract(epoch from pl.last_seen)), pl.d ->> 'cls',
        (select jsonb_object_agg(j.key, coalesce((j.value ->> 'lv')::int, 1)) from jsonb_each(case when jsonb_typeof(pl.d -> 'job') = 'object' then pl.d -> 'job' else '{}'::jsonb end) j where jsonb_typeof(j.value) = 'object'),
        coalesce(case when jsonb_typeof(pl.d -> 'gold') = 'number' then (pl.d ->> 'gold')::numeric end, 0),
        coalesce(case when jsonb_typeof(pl.d -> 'dia') = 'number' then (pl.d ->> 'dia')::numeric end, 0),
        (select jsonb_object_agg(z.k, z.n) from (select iv.k, sum(iv.n) as n from iv where iv.id = pl.id and not coalesce(iv.gear, false) group by iv.k) z),
        (select jsonb_agg(coalesce((select count(*) from iv where iv.id = pl.id and iv.gear and iv.q = gs.qq), 0) order by gs.qq) from generate_series(0, 5) gs(qq)),
        (select jsonb_agg(jsonb_build_array(iv.q, iv.e, iv.w) order by iv.w desc, iv.q desc) from iv where iv.id = pl.id and iv.loc = 'eq' and iv.gear),
        coalesce((pl.d ->> 'wins')::numeric, 0),
        (select jsonb_object_agg(g.key, (g.value ->> 'clear')::numeric) from jsonb_each(case when jsonb_typeof(pl.d -> 'dg') = 'object' then pl.d -> 'dg' else '{}'::jsonb end) g
            where jsonb_typeof(g.value) = 'object' and coalesce(g.value ->> 'clear', '0') ~ '^[0-9.]+$' and (g.value ->> 'clear')::numeric > 0),
        (select jsonb_build_array(count(*), coalesce(round(sum(least(rx.dur, 3600))), 0), count(*) filter (where rx.won), coalesce(sum(rx.potg), 0)) from rx where rx.user_id = pl.id),
        (select jsonb_agg(jsonb_build_array(iv.q, iv.e) order by iv.q desc, iv.e desc) from iv where iv.id = pl.id and iv.gear and (iv.q >= 3 or iv.e >= 6)),
        round(extract(epoch from pl.saved_at))
    ) order by pl.created_at) from pl),
    -- 每日經濟彙總（台灣日期；正式服）：一般玩家逐日逐項；GM／測試只給總和
    'econ', (select jsonb_object_agg(z.kk, z.v) from (select ed.day || '|' || ed.m || '|' || ed.dim as kk, sum(ed.v) as v from ed where ed.role = 'player' group by 1) z),
    'econ_other', (select jsonb_object_agg(z.kk, z.v) from (select ed.role || '|' || ed.m as kk, sum(ed.v) as v from ed where ed.role <> 'player' group by 1) z),
    -- 每日活躍（有紀錄的活動：出征、資產履歷、營運紀錄、存檔），台灣日期
    'daily_users', (select jsonb_object_agg(z.day, jsonb_build_array(z.any_n, z.run_n, z.new_n)) from (
        select d.day, (select count(distinct t.uid) from (
                select r.user_id as uid from rn r where r.day = d.day and r.who = 'player'
                union select a.user_id from al a where (a.at at time zone 'Asia/Taipei')::date = d.day
                union select x.actor from public.audit_log x where x.actor in (select id from pl) and (x.at at time zone 'Asia/Taipei')::date = d.day
                union select pl.id from pl where (pl.last_seen at time zone 'Asia/Taipei')::date = d.day or (pl.saved_at at time zone 'Asia/Taipei')::date = d.day) t) as any_n,
            (select count(distinct r.user_id) from rn r where r.day = d.day and r.who = 'player') as run_n,
            (select count(*) from pl where (pl.created_at at time zone 'Asia/Taipei')::date = d.day) as new_n
        from (select generate_series((select (min(created_at) at time zone 'Asia/Taipei')::date from public.profiles),(now() at time zone 'Asia/Taipei')::date, interval '1 day')::date as day) d) z),
    -- 最近 3 天的場次（一般玩家），依副本・難度
    'runs', (select jsonb_object_agg(z.kk, z.j) from (select rx.dungeon || '@' || rx.diff as kk, jsonb_build_object(
            'n', count(*), 'settled', count(*) filter (where rx.settled_at is not null), 'won', count(*) filter (where rx.won), 'users', count(distinct rx.user_id),
            'dur_avg', round(avg(rx.dur) filter (where rx.settled_at is not null and rx.dur < 3600)), 'dur_med', round((percentile_cont(0.5) within group (order by rx.dur) filter (where rx.settled_at is not null and rx.dur < 3600))::numeric),
            'dur_won_med', round((percentile_cont(0.5) within group (order by rx.dur) filter (where rx.won and rx.dur < 3600))::numeric),
            'elites', sum(rx.elites), 'kings', sum(rx.kings), 'lords', sum(rx.lords), 'turns', sum(rx.turns), 'stones', sum(rx.stones),
            'pot_avg', round(avg(rx.potg) filter (where rx.settled_at is not null)), 'pot_med', round((percentile_cont(0.5) within group (order by rx.potg) filter (where rx.settled_at is not null))::numeric),
            'pot_zero', count(*) filter (where rx.settled_at is not null and coalesce(rx.potg, 0) = 0),
            'exp', (select jsonb_agg(round(s, 4) order by q) from (select q, sum((e.value #>> '{}')::numeric) as s from rx r2, jsonb_array_elements(r2.expq) with ordinality e(value, q)
                where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' and r2.settled_at is not null group by q) y),
            'got', (select jsonb_agg(s order by q) from (select q, sum((e.value #>> '{}')::numeric) as s from rx r2, jsonb_array_elements(r2.gotq) with ordinality e(value, q)
                where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' and r2.settled_at is not null group by q) y),
            -- 只算掉落設定最後更新（game_config.loot.updated_at）之後開始的場次：和目前生效的掉落表同一版本
            'nv', count(*) filter (where rx.settled_at is not null and rx.started_at >= (select updated_at from public.game_config where k = 'loot')),
            'expv', (select jsonb_agg(round(s, 4) order by q) from (select q, sum((e.value #>> '{}')::numeric) as s from rx r2, jsonb_array_elements(r2.expq) with ordinality e(value, q)
                where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' and r2.settled_at is not null and r2.started_at >= (select updated_at from public.game_config where k = 'loot') group by q) y),
            'gotv', (select jsonb_agg(s order by q) from (select q, sum((e.value #>> '{}')::numeric) as s from rx r2, jsonb_array_elements(r2.gotq) with ordinality e(value, q)
                where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' and r2.settled_at is not null and r2.started_at >= (select updated_at from public.game_config where k = 'loot') group by q) y),
            'cls', (select jsonb_object_agg(cc, nn) from (select coalesce(r2.cls, '?') as cc, count(*) as nn from rx r2 where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' group by 1) y),
            'pot_cls', (select jsonb_object_agg(cc, nn) from (select coalesce(r2.cls, '?') as cc, round(avg(r2.potg)) as nn from rx r2 where r2.dungeon = rx.dungeon and r2.diff = rx.diff and r2.who = 'player' and r2.settled_at is not null group by 1) y)
        ) as j from rx where rx.who = 'player' group by rx.dungeon, rx.diff) z),
    'runs_day', (select jsonb_object_agg(z.day, jsonb_build_array(z.n, z.u, z.w)) from (select rx.day, count(*) as n, count(distinct rx.user_id) as u, count(*) filter (where rx.won) as w from rx where rx.who = 'player' group by rx.day) z),
    'runs_cls', (select jsonb_object_agg(coalesce(z.cls, '?'), jsonb_build_array(z.n, z.u)) from (select rx.cls, count(*) as n, count(distinct rx.user_id) as u from rx where rx.who = 'player' group by rx.cls) z),
    'runs_other', (select jsonb_object_agg(z.who, z.n) from (select rx.who, count(*) as n from rx where rx.who <> 'player' group by 1) z),
    -- 裝備履歷：事件 × 品質 × 期間（24 時／3 天／7 天／全部）
    'alog', (select jsonb_object_agg(z.kk, jsonb_build_array(z.h24, z.d3, z.d7, z.al)) from (
        select a.ev || '|' || coalesce(a.q::text, '-') as kk, count(*) filter (where a.age_h <= 24) as h24, count(*) filter (where a.age_h <= 72) as d3,
            count(*) filter (where a.age_h <= 168) as d7, count(*) as al from al a group by 1) z),
    'alog_src', (select jsonb_object_agg(z.kk, z.n) from (select a.ev || '|' || coalesce(a.ref ->> 'dg', '?') || '@' || coalesce(a.ref ->> 'diff', '?') || '|' || coalesce(a.q::text, '-') as kk, count(*) as n
        from al a where a.ev in ('drop', 'wheel', 'spin') group by 1) z),
    'enh', (select jsonb_object_agg(z.kk, z.n) from (select coalesce(a.ref ->> 'from', '?') || '|' || case when coalesce((c.v -> 'items' -> a.k ->> 'w')::int, 0) = 1 then 'w' else 'a' end || '|' || a.ev || '|' || coalesce(a.ref ->> 'rate', '?') as kk, count(*) as n
        from al a cross join c where a.ev in ('enh_ok', 'enh_fail') group by 1) z),
    'enh_fail_q', (select jsonb_object_agg(z.kk, z.n) from (select coalesce(a.q::text, '-') || '|+' || coalesce(a.ref ->> 'from', '?') as kk, count(*) as n from al a where a.ev = 'enh_fail' group by 1) z),
    'enh_users', (select count(distinct a.user_id) from al a where a.ev in ('enh_ok', 'enh_fail')),
    -- 目前存在的裝備：位置 × 品質、品質 × 強化等級、持有人數
    'gear_loc', (select jsonb_object_agg(z.kk, z.n) from (select iv.loc || '|' || iv.q as kk, count(*) as n from iv where iv.gear group by 1
        union all select 'mail|' || (c.v -> 'items' -> (um.it ->> 'k') ->> 'q'), count(*) from um cross join c where (c.v -> 'items' -> (um.it ->> 'k')) ? 'sell' group by 1) z),
    'gear_enh', (select jsonb_object_agg(z.kk, z.n) from (select iv.q || '|' || iv.e || '|' || case when iv.w = 1 then 'w' else 'a' end as kk, count(*) as n from iv where iv.gear group by 1) z),
    'gear_owners', (select jsonb_agg(coalesce((select count(distinct iv.id) from iv where iv.gear and iv.q = gs.qq), 0) order by gs.qq) from generate_series(0, 5) gs(qq)),
    'stack_total', (select jsonb_object_agg(z.k, jsonb_build_array(z.n, z.owners)) from (select iv.k, sum(iv.n) as n, count(distinct iv.id) as owners from iv where not coalesce(iv.gear, false) group by iv.k) z),
    'mail_pending', jsonb_build_object(
        'items', (select jsonb_object_agg(z.k, z.n) from (select coalesce(um.kind, 'gm') || '|' || (um.it ->> 'k') as k, sum(greatest(coalesce((um.it ->> 'n')::numeric, 1), 1)) as n from um group by 1) z),
        'mails', (select count(*) from public.mails m where m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0 and m.user_id in (select id from pl)),
        'loot_expiring_24h', (select count(*) from public.mails m where m.kind = 'loot' and m.claimed_at is null and m.deleted_at is null and m.expires_at < now() + interval '24 hours' and m.user_id in (select id from pl))),
    -- GM 發放（信件批次的附件 × 收件人數；含補償）
    'gm_mail', (select jsonb_object_agg(z.k, z.n) from (select (a.v ->> 'k') as k, sum(greatest(coalesce((a.v ->> 'n')::numeric, 1), 1) * greatest(b.recipients, 1)) as n
        from public.mail_batches b, jsonb_array_elements(b.items) a(v) group by 1) z),
    'gm_mail_claimed', (select jsonb_object_agg(z.k, z.n) from (select (a.v ->> 'k') as k, sum(greatest(coalesce((a.v ->> 'n')::numeric, 1), 1)) as n
        from public.mails m, jsonb_array_elements(m.items) a(v) where m.claimed_at is not null and m.batch_id is not null and m.user_id in (select id from pl) group by 1) z),
    'gm_batches', (select jsonb_agg(jsonb_build_array(b.created_at::date, b.target, b.recipients, left(b.title, 30), b.items) order by b.id) from public.mail_batches b),
    -- 異常紀錄與資料品質
    'flags', (select jsonb_agg(jsonb_build_array(f.kind, f.sev, f.state, f.n, coalesce(p.name, left(f.user_id::text, 8)), coalesce(p.role, '?'), p.banned, f.last_at::date) order by f.sev desc, f.last_at desc) from public.asset_flags f left join public.profiles p on p.id = f.user_id),
    'dup_u', (select jsonb_agg(jsonb_build_array(left(z.id::text, 8), z.u, z.n)) from (select t.id, t.u, count(*) as n from (
        select iv.id, iv.it ->> 'u' as u from iv where iv.it ? 'u' union all select um.id, um.it ->> 'u' from um where um.it ? 'u') t group by 1, 2 having count(*) > 1) z),
    'no_u_gear', (select count(*) from iv where iv.gear and not (iv.it ? 'u')),
    'untraced_gear', (select count(*) from iv where iv.gear and iv.it ? 'u' and not exists (select 1 from public.asset_log a where a.user_id = iv.id and a.u = (iv.it ->> 'u')::int)),
    -- 市集（正式服）：依「賣方身分 > 買方身分」與攤位種類分組。一般攤位的成交是金幣轉移（手續費才是回收）；
    -- GM 供應攤（kind = 'gm'，成交在 stall_sales）與轉成供應攤的 GM 一般攤位（sink = true）全額回收。陣列：[件數, 成交金額, 手續費, 買家人數]
    'market', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.gold, z.fee, z.users)) from (
        select coalesce(sp.role, '?') || '>' || coalesce(bp.role, '?') || '|' || t.kind as kk, count(*) as n, sum(t.price) as gold, sum(t.fee) as fee, count(distinct t.buyer) as users -- 種類後面有 _dia 的是鑽石成交（to_jsonb 寫法：還沒有 cur 欄位的資料庫一律算金幣）
        from (select si.buyer, si.price, case when coalesce((to_jsonb(st) ->> 'sink')::boolean, false) then 0 else coalesce((to_jsonb(si) ->> 'fee')::numeric, 0) end as fee, st.user_id as seller,
                     case when coalesce((to_jsonb(st) ->> 'sink')::boolean, false) then 'sink' else 'xfer' end || case when to_jsonb(si) ->> 'cur' = 'dia' then '_dia' else '' end as kind
              from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold'
              union all select ss.buyer, ss.price, 0, st.user_id, 'supply' || case when to_jsonb(ss) ->> 'cur' = 'dia' then '_dia' else '' end from public.stall_sales ss join public.stalls st on st.id = ss.stall_id where ss.env = 'prod') t
        left join public.profiles sp on sp.id = t.seller left join public.profiles bp on bp.id = t.buyer group by 1) z),
    'market_open', (select jsonb_agg(jsonb_build_array(st.id, coalesce(p.role, '?'), st.name, st.left_n, coalesce((to_jsonb(st) ->> 'sink')::boolean, false) or st.kind = 'gm', st.opened_at::date, st.expires_at)) from public.stalls st
        left join public.profiles p on p.id = st.user_id where st.env = 'prod' and st.closed_at is null),
    'recalls', (select jsonb_agg(jsonb_build_array(r.id, r.state, left(r.title, 30), r.sum)) from public.recall_cases r),
    -- v1.9.0 破碎精華・祝福強化石（一般玩家的真實資產；src = 'test' 是 Beta 測試工坊，只計筆數）。存量看 stack_total 的 shard／bstone
    'bless', (select jsonb_build_object(
        'on', (select g.v -> 'on' from public.game_config g where g.k = 'bless'),
        'broke', (select jsonb_object_agg(z.kk, jsonb_build_array(z.c, z.sh)) from (select l.q || '|+' || l.e as kk, count(*) as c, sum(l.sh) as sh from public.bless_log l
            where l.src = 'save' and l.ev = 'enh' and l.broke and coalesce(l.role, 'player') = 'player' group by 1) z),
        'enh', (select jsonb_object_agg(z.kk, jsonb_build_array(z.c, z.st, z.bs, z.gold)) from (select l.mode || '|' || l.ok as kk, count(*) as c, sum(l.st) as st, -sum(l.bs) as bs, sum(l.gold) as gold
            from public.bless_log l where l.src = 'save' and l.ev = 'enh' and coalesce(l.role, 'player') = 'player' group by 1) z),
        'craft', (select jsonb_build_array(count(*), sum(l.bs), -sum(l.sh), sum(l.st), sum(l.gold)) from public.bless_log l where l.src = 'save' and l.ev = 'craft' and coalesce(l.role, 'player') = 'player'),
        'test', (select count(*) from public.bless_log l where l.src = 'test'))),
    'audit_actions', (select jsonb_object_agg(z.action, z.n) from (select x.action, count(*) as n from public.audit_log x group by 1) z)
)::text as report;
