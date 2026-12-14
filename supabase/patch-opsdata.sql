-- 營運數據接口 v1（@opsdata，2026-12-15）的資料庫更新檔：由 tools/gen-patch-opsdata.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：欄位 profiles.ref／utm／ref_at、資料表 seen_day、ops_keys（營運部 API 憑證，只存雜湊；套用時是空的＝沒有人能取數）、函式 account_ref、ops_snapshot、ops_attribution、ops_api
-- 修改：account_bootstrap、_asset_prune（登入時寫一列每日登入紀錄；保留期限清理加 seen_day）
-- 不修改玩家的存檔、資產、裝備與帳號；既有帳號的歸因欄位維持 null（不回填）。可重複執行。還原：patch-opsdata-rollback.sql
-- 套用前先跑 supabase/ops-data-audit-readonly.sql 的「套用前」段落。
begin;
-- 前置檢查：要改的既有函式必須是 origin/main（82a508c）的版本或這份更新檔的版本（重複執行）
do $pre$ begin
    if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.account_bootstrap()'::regprocedure) not in ('ac367b313b1298b046515967713b01d8', '4e6e37c7f7b0f527a7f65bb952a440c4') then
        raise exception '正式服的 public.account_bootstrap 和 origin/main 不一致：先查明差異再套用（沒有任何變更）';
    end if;
    if (select md5(p.prosrc) from pg_proc p where p.oid = 'public._asset_prune()'::regprocedure) not in ('8f9906938e88cdc39b38a9979444596d', '14b7306e468122e1dae6ea04f8c628e9') then
        raise exception '正式服的 public._asset_prune 和 origin/main 不一致：先查明差異再套用（沒有任何變更）';
    end if;
end $pre$;

-- @opsdata-begin ───────────────────────── 營運數據接口 v1（2026-12-15，研發部 → AI 營運部；營運部 OPS-001／行銷部 XD-004） ─────────────────────────
-- 交付報告：AI自我開發/營運數據接口/。營運部原稿：oldland-operations/contracts/rnd/patch-ops-data-v1.proposed.sql（研發部審閱後改寫，差異記在報告）。
-- 三件事：A. 玩家來源歸因（profiles.ref／utm／ref_at＋account_ref）　B. 每日登入紀錄（seen_day，account_bootstrap 寫入）
--   C. 營運部取數的 HTTPS 接口 ops_api（2026-12-15 改版：不建立能直接登入資料庫的角色——平台擴充套件對 PUBLIC 開放的權限，任何可登入的角色都會拿到）
-- 不改任何玩家的存檔、資產、裝備、帳號；既有帳號的歸因欄位維持 null（不回填），seen_day 從套用當天開始記錄（不由 last_seen 推算歷史登入）。

-- ── A. 玩家來源歸因：只記第一次、只接受帳號建立 24 小時內、只能寫自己的帳號、伺服器清洗字元與長度
alter table public.profiles add column if not exists ref text;           -- 行銷追蹤碼（A-Z a-z 0-9 _ -，最多 32 字）
alter table public.profiles add column if not exists utm jsonb;          -- {source, medium, campaign, content}，每個值 A-Z a-z 0-9 _ . -，最多 48 字
alter table public.profiles add column if not exists ref_at timestamptz; -- 有值＝已經記過，之後一律不再接受（不能覆寫）
-- 玩家看得到自己的這三欄（profiles_read），但沒有任何 update 權限：只能經過這個函式寫一次
create or replace function public.account_ref(p_ref text, p_utm jsonb default null) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   text := left(regexp_replace(left(coalesce(p_ref, ''), 256), '[^A-Za-z0-9_-]', '', 'g'), 32);
    u   jsonb := '{}'::jsonb;
    n   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if jsonb_typeof(p_utm) = 'object' and pg_column_size(p_utm) <= 2048 then
        select coalesce(jsonb_object_agg(e.key, left(regexp_replace(left(e.value, 256), '[^A-Za-z0-9_.-]', '', 'g'), 48)) filter (where regexp_replace(left(e.value, 256), '[^A-Za-z0-9_.-]', '', 'g') <> ''), '{}'::jsonb) into u
            from jsonb_each_text(p_utm) e where e.key in ('source', 'medium', 'campaign', 'content') and e.value is not null;
    end if;
    if r = '' and u = '{}'::jsonb then return false; end if;
    -- ref_at is null：已經記過（不論來源）就不再改；created_at：上線前的舊帳號與 24 小時以上的帳號一律不歸因給新活動。同時兩個請求時第二個等鎖後條件不成立
    update public.profiles set ref = nullif(r, ''), utm = nullif(u, '{}'::jsonb), ref_at = now()
        where id = uid and ref_at is null and created_at > now() - interval '24 hours';
    get diagnostics n = row_count;
    return n > 0;
end $$;
revoke all on function public.account_ref(text, jsonb) from public, anon, authenticated;
grant execute on function public.account_ref(text, jsonb) to authenticated;

-- ── B. 每日登入紀錄：每個帳號每個台灣日期每站最多一列（account_bootstrap 寫入；同一天再載入是 on conflict do nothing，只查主鍵不寫入）
--   不記 IP、裝置、時間點。開 RLS、沒有 policy、沒有 grant：用戶端不能讀也不能寫。保留 400 天（_asset_prune，和 play_day 相同）
create table if not exists public.seen_day (
    user_id uuid not null references auth.users (id) on delete cascade,
    day     date not null,
    env     text not null,
    primary key (user_id, day, env)   -- 依帳號查（留存世代）；契約欄位 (day, user_id, env) 不變
);
alter table public.seen_day enable row level security;
revoke all on table public.seen_day from public, anon, authenticated;

-- ── C. 營運數據：兩個彙總函式是 stable（資料庫拒絕在裡面寫入）＋ security definer、沒有參數，**不開放給任何角色**；只經由下面的 ops_api 呼叫
-- 每日營運快照（契約 oldland.ops.snapshot/1；查詢內容由營運部產生，研發部審閱後套用。和營運部原稿的差異見 AI自我開發/營運數據接口/）
create or replace function public.ops_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        vp as (select p.id, p.created_at, p.last_seen, coalesce(p.guest, false) as guest, (p.created_at at time zone 'Asia/Taipei')::date as cday
            from public.profiles p where p.role = 'player' and not p.banned),
        pd as (select x.day, x.user_id, x.runs, x.wins, x.play_s, x.gold, x.kills, x.oc, x.dg, x.cls
            from public.play_day x join vp on vp.id = x.user_id cross join d where x.env = 'prod' and x.day > d.d0 - 60),
        ob as (select o.run, o.user_id, o.at, (o.at at time zone 'Asia/Taipei')::date as day, o.dungeon, o.diff, o.cls, o.outcome, o.play_s, o.gold
            from public.run_obs o join vp on vp.id = o.user_id where o.env = 'prod' and o.role = 'player' and o.at > now() - interval '30 days'),
        days as (select (d.d0 - g.i) as day from d cross join generate_series(0, 29) g(i)),
        -- 新手引導：最近 14 天建立的一般玩家（q = 存檔裡的任務進度；t = 各里程碑的時間）
        nb as (select vp.id, vp.created_at, vp.last_seen, s.data -> 'q' as q, coalesce(s.data -> 'q' -> 't', '{}'::jsonb) as t
            from vp left join public.saves s on s.user_id = vp.id where vp.created_at > now() - interval '14 days'),
        -- 每位玩家最近 3 天的金幣效率（異常候選用；只留有 10 分鐘以上戰鬥時間的人）
        gph as (select pd.user_id, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                sum(pd.gold) * 3600.0 / nullif(sum(pd.play_s), 0) as g
            from pd cross join d where pd.day > d.d0 - 3 group by pd.user_id having sum(pd.play_s) >= 600),
        -- 各副本難度的通關秒數中位數（最近 30 天、至少 10 場通關）
        dgm as (select ob.dungeon, ob.diff, percentile_cont(0.5) within group (order by ob.play_s) as p50, count(*) as n
            from ob where ob.outcome = 'win' and ob.play_s > 0 group by 1, 2 having count(*) >= 10),
        gold as (select s.user_id, (s.data ->> 'gold')::numeric as g from public.saves s join vp on vp.id = s.user_id where jsonb_typeof(s.data -> 'gold') = 'number'),
        -- 留存用：新帳號（最近 30 天註冊）、副本活動日、戰鬥日（副本＋團本開戰）
        coh as (select vp.id, vp.cday, vp.guest, (vp.last_seen at time zone 'Asia/Taipei')::date as lday from vp cross join d where vp.cday > d.d0 - 30),
        rday as (select distinct rm.user_id, (rr.started_at at time zone 'Asia/Taipei')::date as day
            from public.raid_members rm join public.raid_rooms rr on rr.id = rm.room join coh on coh.id = rm.user_id
            where rr.env = 'prod' and rr.started_at is not null and rm.joined_at <= rr.started_at and (rm.left_at is null or rm.left_at >= rr.started_at)),
        cdg as (select c.id, bool_or(p.day = c.cday) as d0, bool_or(p.day = c.cday + 1) as d1, bool_or(p.day = c.cday + 3) as d3, bool_or(p.day = c.cday + 7) as d7
            from coh c join pd p on p.user_id = c.id group by c.id),
        ccb as (select c.id, bool_or(a.day = c.cday + 1) as c1, bool_or(a.day = c.cday + 3) as c3, bool_or(a.day = c.cday + 7) as c7
            from coh c join (select pd.user_id, pd.day from pd union select rday.user_id, rday.day from rday) a on a.user_id = c.id group by c.id),
        sold as (select si.seller, si.buyer, si.price, coalesce(si.fee, 0) as fee, st.kind, st.sink
            from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '7 days')
        select jsonb_build_object(
            'schema', 'oldland.ops.snapshot/1',
            'at', now(), 'day', (select d0 from d), 'tz', 'Asia/Taipei',
            'source', jsonb_build_object('env', 'prod', 'simulated', false),
            -- 1. 帳號
            'accounts', (select jsonb_build_object('total', count(*), 'players', count(*) filter (where pp.role = 'player' and not pp.banned), 'banned', count(*) filter (where pp.banned),
                'guest', count(*) filter (where pp.role = 'player' and not pp.banned and coalesce(pp.guest, false)),
                'seen24', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '24 hours'),
                'seen7d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '7 days'),
                'seen30d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '30 days'),
                'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
            -- 2. 每日（最近 30 個台灣日期）：活躍人數、場次、通關、戰鬥秒數、金幣、新帳號
            'daily', (select jsonb_agg(jsonb_build_object('day', ds.day, 'dau', coalesce(a.dau, 0), 'runs', coalesce(a.runs, 0), 'wins', coalesce(a.wins, 0), 'play_s', coalesce(a.play_s, 0),
                    'gold', coalesce(a.gold, 0), 'kills', coalesce(a.kills, 0), 'p50_s', a.p50_s, 'new', coalesce(n.n, 0), 'new_guest', coalesce(n.g, 0)) order by ds.day)
                from days ds
                left join (select pd.day, count(*) as dau, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                    round(percentile_cont(0.5) within group (order by pd.play_s)) as p50_s from pd group by pd.day) a on a.day = ds.day
                left join (select vp.cday, count(*) as n, count(*) filter (where vp.guest) as g from vp group by vp.cday) n on n.cday = ds.day),
            'active', (select jsonb_build_object(
                'wau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 7), 'wau_prev', count(distinct pd.user_id) filter (where pd.day > d.d0 - 14 and pd.day <= d.d0 - 7),
                'mau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 30)) from pd cross join d),
            -- 每人每日戰鬥時間分布（最近 7 天；單位：人日）
            'play_buckets', (select jsonb_build_object('lt5', count(*) filter (where pd.play_s < 300), 'm5_15', count(*) filter (where pd.play_s >= 300 and pd.play_s < 900),
                'm15_30', count(*) filter (where pd.play_s >= 900 and pd.play_s < 1800), 'm30_60', count(*) filter (where pd.play_s >= 1800 and pd.play_s < 3600),
                'm60_120', count(*) filter (where pd.play_s >= 3600 and pd.play_s < 7200), 'gt120', count(*) filter (where pd.play_s >= 7200)) from pd cross join d where pd.day > d.d0 - 7),
            'outcomes_7d', (select jsonb_object_agg(z.k, z.n) from (select o.key as k, sum((o.value #>> '{}')::numeric) as n from pd cross join d cross join lateral jsonb_each(pd.oc) o where pd.day > d.d0 - 7 group by 1) z),
            -- 3. 留存：最近 30 天每個註冊日的新帳號。三種口徑分開，不可互相代替：
            --    d0／d1／d3／d7＝副本活動留存：第 N 個台灣日期有副本結算（play_day）。
            --    c1／c3／c7＝戰鬥留存：第 N 天有副本結算或參加過開戰的團本（團本房間只保留 14 天，更早的世代只算到副本）。
            --    l1／l3／l7＝登入回訪（下限式）：最後登入日（profiles.last_seen）在第 N 天或之後。不是「第 N 天當天有登入」；
            --              逐日登入紀錄要等研發部的 public.seen_day（login 欄位，見 patch-ops-data-v1）。
            'cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'guest', z.guest, 'played', z.played, 'd0', z.p0, 'd1', z.p1, 'd3', z.p3, 'd7', z.p7,
                    'c1', z.c1, 'c3', z.c3, 'c7', z.c7, 'l1', z.l1, 'l3', z.l3, 'l7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where c.guest) as guest, count(g.id) as played,
                    count(*) filter (where g.d0) as p0, count(*) filter (where g.d1) as p1, count(*) filter (where g.d3) as p3, count(*) filter (where g.d7) as p7,
                    count(*) filter (where b.c1) as c1, count(*) filter (where b.c3) as c3, count(*) filter (where b.c7) as c7,
                    count(*) filter (where c.lday >= c.cday + 1) as l1, count(*) filter (where c.lday >= c.cday + 3) as l3, count(*) filter (where c.lday >= c.cday + 7) as l7
                from coh c left join cdg g on g.id = c.id left join ccb b on b.id = c.id group by c.cday) z),
            'login_cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'd1', z.l1, 'd3', z.l3, 'd7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where s.l1) as l1, count(*) filter (where s.l3) as l3, count(*) filter (where s.l7) as l7
                from coh c left join (select c2.id, bool_or(sd.day = c2.cday + 1) as l1, bool_or(sd.day = c2.cday + 3) as l3, bool_or(sd.day = c2.cday + 7) as l7
                    from coh c2 join public.seen_day sd on sd.user_id = c2.id and sd.env = 'prod' group by c2.id) s on s.id = c.id
                where c.cday >= (select min(s0.day) from public.seen_day s0 where s0.env = 'prod') -- 研發部：開始記錄之前註冊的世代沒有逐日登入資料，不輸出（不當成 0）
                group by c.cday) z),
            -- 4. 新手漏斗（最近 14 天的新帳號走到引導的哪一步；口徑同研發部 ops-daily-readonly.sql）
            'newbie', (select jsonb_build_object('accounts', count(*), 'guided', count(*) filter (where nb.q is not null and nb.q ->> 'old' is null),
                'steps', jsonb_build_object('town', count(*) filter (where nb.t ? 's'), 'nb1', count(*) filter (where nb.t ? 'nb1'), 'eq', count(*) filter (where nb.t ? 'eq'), 'nb2', count(*) filter (where nb.t ? 'nb2'),
                    'run', count(*) filter (where nb.t ? 'run'), 'end', count(*) filter (where nb.t ? 'end'), 'nb3', count(*) filter (where nb.t ? 'nb3'), 'nb4', count(*) filter (where nb.t ? 'nb4'),
                    'enh', count(*) filter (where nb.t ? 'enh'), 'done', count(*) filter (where nb.t ? 'done')),
                'skip', count(*) filter (where nb.t ? 'skip'),
                'idle24', count(*) filter (where nb.q is not null and nb.q ->> 'done' is null and not nb.t ? 'skip' and nb.last_seen < now() - interval '24 hours'),
                'secs', jsonb_build_object(
                    'to_run', percentile_cont(0.5) within group (order by (nb.t ->> 'run')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'run' and nb.t ? 's'),
                    'to_end', percentile_cont(0.5) within group (order by (nb.t ->> 'end')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'end' and nb.t ? 's'),
                    'to_done', percentile_cont(0.5) within group (order by (nb.t ->> 'done')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'done' and nb.t ? 's'))) from nb),
            'newbie_claims', (select jsonb_object_agg(z.q, z.n) from (select ql.q, count(*) as n from public.quest_log ql join vp on vp.id = ql.user_id where ql.env = 'prod' and ql.at > now() - interval '14 days' group by 1) z),
            -- 5. 職業：出征場次與人數（play_day.cls；7 天／30 天），以及轉職階段分布（rank_rec 快照：職業、職業系、階段、人數、滿級人數、平均等級）
            'class_runs', (select jsonb_object_agg(z.c, jsonb_build_array(z.r7, z.u7, z.r30, z.u30)) from (
                select e.key as c, coalesce(sum(e.value::numeric) filter (where pd.day > d.d0 - 7), 0) as r7, count(distinct pd.user_id) filter (where pd.day > d.d0 - 7) as u7,
                    sum(e.value::numeric) as r30, count(distinct pd.user_id) as u30
                from pd cross join d cross join lateral jsonb_each_text(pd.cls) e where pd.day > d.d0 - 30 group by 1) z),
            'jobs', (select jsonb_agg(jsonb_build_array(z.cls, z.sys, z.st, z.n, z.mx, z.lv) order by z.st, z.n desc) from (
                select r.cls, r.sys, r.st, count(*) as n, count(*) filter (where r.mx) as mx, round(avg(r.lv), 1) as lv from public.rank_rec r join vp on vp.id = r.user_id group by 1, 2, 3) z),
            'jobs_at', (select m.at from public.rank_meta m where m.id = 1),
            -- 6. 副本：各副本難度的挑戰與通關（run_obs；[副本, 難度, 7天場次, 7天通關, 7天人數, 7天陣亡, 7天撤退, 30天場次, 30天通關, 通關秒數中位數, 最快通關秒數]）
            'dungeons', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n7, z.w7, z.u7, z.dead7, z.ret7, z.n30, z.w30, z.p50, z.mn) order by z.n30 desc) from (
                select ob.dungeon, ob.diff, count(*) filter (where ob.at > now() - interval '7 days') as n7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'win') as w7,
                    count(distinct ob.user_id) filter (where ob.at > now() - interval '7 days') as u7,
                    count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'dead') as dead7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'retreat') as ret7,
                    count(*) as n30, count(*) filter (where ob.outcome = 'win') as w30,
                    round(percentile_cont(0.5) within group (order by ob.play_s) filter (where ob.outcome = 'win')) as p50, min(ob.play_s) filter (where ob.outcome = 'win') as mn
                from ob group by 1, 2) z),
            'first_clears', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n) order by z.dungeon, z.diff) from (
                select f.dungeon, f.diff, count(*) as n from public.run_firsts f join vp on vp.id = f.user_id group by 1, 2) z),
            -- 7. 經濟：每日 × 口徑 × 指標（[日期, 口徑, 指標, 數量]；口徑 faucet 產出／sink 回收／xfer 轉移／gm GM 發放／test 測試補給）
            'econ', (select jsonb_agg(jsonb_build_array(z.day, z.kind, z.m, z.v) order by z.day, z.kind, z.m) from (
                select ed.day, public._econ_kind(ed.m) as kind, ed.m, sum(ed.v) as v from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and public._econ_kind(ed.m) <> 'other' group by 1, 2, 3) z),
            -- 強化成敗、強化石、帳號建立等非金幣指標（[指標, 細項, 7天, 30天]）
            'econ_misc', (select jsonb_agg(jsonb_build_array(z.m, z.dim, z.v7, z.v30) order by z.m, z.dim) from (
                select ed.m, ed.dim, coalesce(sum(ed.v) filter (where ed.day > d.d0 - 7), 0) as v7, sum(ed.v) as v30 from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and ed.m in ('enh_ok', 'enh_fail', 'stone_out:enhance', 'acct_new', 'acct_link', 'job_reset', 'spins') group by 1, 2) z),
            'holdings', (select jsonb_build_object('day', es.day, 'at', es.at, 'player', es.v -> 'player') from public.econ_snap es order by es.day desc limit 1),
            'gold_dist', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(g.g), 0), 'p50', percentile_cont(0.5) within group (order by g.g), 'p90', percentile_cont(0.9) within group (order by g.g),
                'p99', percentile_cont(0.99) within group (order by g.g), 'max', max(g.g),
                'top10', (select coalesce(sum(t.g), 0) from (select g2.g from gold g2 order by g2.g desc limit 10) t)) from gold g),
            -- 前 10 名的持有量；帳號代碼只附在持有全服 10% 以上的人（集中度異常候選），其他人只給數字
            'gold_top', (select jsonb_agg(jsonb_build_array(case when t.g >= 0.1 * (select sum(g3.g) from gold g3) then left(t.user_id::text, 8) end, t.g) order by t.g desc)
                from (select g.user_id, g.g from gold g order by g.g desc limit 10) t),
            -- 穿在身上的裝備強化等級分布（{ 強化等級: 件數 }）
            'enh_dist', (select jsonb_object_agg(z.e, z.n) from (
                select least(greatest((b.x ->> 'e')::numeric, 0), 30)::int as e, count(*) as n
                from public.saves s join vp on vp.id = s.user_id cross join lateral jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) b(kk, x)
                where jsonb_typeof(b.x) = 'object' and b.x ? 'k' and jsonb_typeof(b.x -> 'e') = 'number' group by 1) z),
            -- 8. 市集（最近 7 天成交；玩家之間的成交是轉移，手續費與 GM 供應攤才是回收）
            'market', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(s.price), 0), 'fee', coalesce(sum(s.fee) filter (where not s.sink), 0),
                'sink', coalesce(sum(s.price) filter (where s.sink), 0), 'buyers', count(distinct s.buyer), 'sellers', count(distinct s.seller),
                'open', (select count(*) from public.stalls st where st.env = 'prod' and st.closed_at is null)) from sold s),
            'market_pairs', (select jsonb_agg(jsonb_build_array(left(z.seller::text, 8), left(z.buyer::text, 8), z.n, z.gold) order by z.gold desc) from (
                select s.seller, s.buyer, count(*) as n, sum(s.price) as gold from sold s where s.kind = 'player' and not s.sink group by 1, 2 having count(*) >= 3 order by sum(s.price) desc limit 5) z),
            -- 9. 社群：戰友、團隊討伐（公會尚未實裝，沒有資料表）
            -- 研發部：friends 每段戰友關係是雙向兩列，links／new7d 是列數（≈ 關係數 × 2）；pairs／new7d_pairs 才是關係數。pending 只算一般玩家送出、14 天內還有效的邀請
            'friends', (select jsonb_build_object('links', count(*), 'users', count(distinct f.user_id), 'new7d', count(*) filter (where f.at > now() - interval '7 days'),
                'pairs', count(*) filter (where f.user_id < f.fid), 'new7d_pairs', count(*) filter (where f.user_id < f.fid and f.at > now() - interval '7 days'),
                'pending', (select count(*) from public.friend_reqs r join vp on vp.id = r.from_uid where r.env = 'prod' and r.st = 'p' and r.at > now() - interval '14 days')) from public.friends f join vp on vp.id = f.user_id where f.env = 'prod'),
            'raids', (select jsonb_agg(jsonb_build_array(z.boss, z.r7, z.s7, z.w7, z.f7, z.avg_n, z.solo7, z.r30) order by z.r30 desc) from (
                select rr.boss, count(*) filter (where rr.created_at > now() - interval '7 days') as r7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null) as s7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'win') as w7, count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'fail') as f7,
                    round(avg(rr.n) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null), 2) as avg_n,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null and rr.n = 1) as solo7, count(*) as r30
                from public.raid_rooms rr where rr.env = 'prod' and rr.created_at > now() - interval '30 days' group by 1) z),
            'raid_users', (select jsonb_build_object('u7', count(distinct rm.user_id) filter (where rm.joined_at > now() - interval '7 days'), 'u30', count(distinct rm.user_id))
                from public.raid_members rm join vp on vp.id = rm.user_id where rm.env = 'prod' and rm.joined_at > now() - interval '30 days'),
            -- 10. 玩家回報：標題只在資料庫內用關鍵字分類，不輸出任何玩家寫的文字（分類規則同 src/analyze/feedback.js）。每筆只有 [編號, 日期, 狀態, 類別, 截圖數, 已回覆]
            'bugs', (select jsonb_build_object('by_state', (select jsonb_object_agg(z.state, z.n) from (select state, count(*) as n from public.bug_reports group by 1) z),
                'new7d', count(*) filter (where b.created_at > now() - interval '7 days'), 'cat_v', 1,
                'items', (select jsonb_agg(jsonb_build_array(x.id, (x.created_at at time zone 'Asia/Taipei')::date, x.state,
                        case when x.title ~* '卡|當|閃退|黑畫面|白畫面|讀取|登入|登不|進不|斷線|連線|無法' then 'crash'
                            when x.title ~* '搖桿|操作|手機|觸控|按鈕|直向|橫向|iphone|ios|android|音效|聲音' then 'control'
                            when x.title ~* '消失|不見|沒拿到|沒有拿到|扣|金幣|強化|擺攤|上架|信件|補償|裝備' then 'asset'
                            when x.title ~* '太強|太弱|太難|太簡單|平衡|傷害|判定|掉落|掉寶|機率|難度|王' then 'balance'
                            when x.title ~* '希望|建議|可以.*嗎|能不能|增加|新增|開放|公會|交易' then 'wish'
                            when x.title ~* '錯字|說明|顯示|翻譯|文字|名次|更新' then 'text' else 'other' end,
                        x.shots, x.reply is not null) order by x.created_at desc)
                    from (select bb.id, bb.created_at, bb.state, bb.title, bb.shots, bb.reply from public.bug_reports bb where bb.created_at > now() - interval '30 days' order by bb.created_at desc limit 60) x)) from public.bug_reports b),
            -- 11. 異常來源：遊戲端既有的資產異常旗標、存檔異常、營運事件；加上營運部自己的候選（金幣效率、過快通關、帳號暴增）
            'flags_open', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.new24)) from (select f.kind || '|' || f.sev as kk, count(*) as n, count(*) filter (where f.at > now() - interval '24 hours') as new24
                from public.asset_flags f where f.state = 'open' group by 1) z),
            -- 遊戲端已經判定的高風險旗標（風險 3 以上、最多 10 筆）才附帳號代碼，方便 GM 對照
            'flags_top', (select jsonb_agg(jsonb_build_array(f.id, f.kind, f.sev, f.n, left(f.user_id::text, 8), coalesce(p.role, '?'), f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags where state = 'open' and sev >= 3 order by sev desc, last_at desc limit 10) f left join public.profiles p on p.id = f.user_id),
            'scan_at', (select v -> 'scan_at' from public.game_config where k = 'assets'),
            'save_anoms_7d', (select jsonb_build_object('n', count(*), 'users', count(distinct a.user_id), 'by', (select jsonb_object_agg(z.res, z.n) from (select res, count(*) as n from public.save_anoms where at > now() - interval '7 days' group by 1) z))
                from public.save_anoms a where a.at > now() - interval '7 days'),
            'events_open', (select jsonb_object_agg(z.kk, z.n) from (select e.sev || '|' || e.kind as kk, count(*) as n from public.ops_events e where e.state <> 'closed' group by 1) z),
            'gph_stats', (select jsonb_build_object('n', count(*), 'avg', avg(gph.g), 'sd', stddev_samp(gph.g), 'p50', percentile_cont(0.5) within group (order by gph.g), 'p99', percentile_cont(0.99) within group (order by gph.g)) from gph),
            -- 只附金幣效率達中位數 5 倍以上的帳號（最多 10 個）；其他人只進上面的分布統計
            'gph_top', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.runs, t.wins, t.play_s, t.gold, t.kills, round(t.g)) order by t.g desc)
                from (select * from gph where gph.g >= 5 * (select percentile_cont(0.5) within group (order by g2.g) from gph g2) order by g desc limit 10) t),
            'fast_wins', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.dungeon, t.diff, t.play_s, round(t.p50), t.day) order by t.play_s::numeric / t.p50) from (
                select ob.user_id, ob.dungeon, ob.diff, ob.play_s, m.p50, ob.day from ob join dgm m on m.dungeon = ob.dungeon and m.diff = ob.diff
                where ob.outcome = 'win' and ob.play_s > 0 and ob.at > now() - interval '7 days' and ob.play_s < m.p50 * 0.35 order by ob.play_s::numeric / m.p50 limit 20) t),
            'new_burst', (select jsonb_agg(jsonb_build_array(z.h, z.n) order by z.n desc) from (
                select to_char(date_trunc('hour', vp.created_at at time zone 'Asia/Taipei'), 'YYYY-MM-DD HH24:00') as h, count(*) as n from vp where vp.created_at > now() - interval '48 hours' group by 1 order by count(*) desc limit 3) z),
            'runs_open', (select jsonb_build_object('n', count(*), 'over60', count(*) filter (where r.started_at < now() - interval '60 minutes')) from public.runs r where r.settled_at is null),
            -- 12. 伺服器狀態與資料涵蓋範圍（判斷哪些指標「資料不足」）
            'ops', (select jsonb_build_object('mode', v -> 'prod' -> 'mode', 'pause', v -> 'prod' -> 'pause') from public.game_config where k = 'ops'),
            'coverage', jsonb_build_object(
                'play_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.play_day where env = 'prod'),
                'econ_daily', (select jsonb_build_array(min(day), max(day), count(*)) from public.econ_daily where env = 'prod'),
                'run_obs', (select jsonb_build_array(min((at at time zone 'Asia/Taipei')::date), max((at at time zone 'Asia/Taipei')::date), count(*)) from public.run_obs where env = 'prod'),
                'profiles', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.profiles),
                'seen_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.seen_day where env = 'prod'),
                'raid_rooms', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.raid_rooms where env = 'prod')),
            'db_bytes', pg_database_size(current_database())
        )
    );
end $ops$;

-- 行銷來源歸因彙總（契約 oldland.mkt.attribution/1；每個代碼每天少於 3 個註冊併入 _other）
create or replace function public.ops_attribution() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        a as (select p.id, (p.created_at at time zone 'Asia/Taipei')::date as day, p.ref as code, coalesce(p.utm ->> 'source', '(none)') as src
            from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is not null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30),
        x as (select a.*, exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod') as fr,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 1) as r1,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 7) as r7 from a),
        c as (select x.code, x.day, count(*) as signups, count(*) filter (where x.fr) as first_runs, count(*) filter (where x.r1) as d1, count(*) filter (where x.r7) as d7 from x group by 1, 2),
        m as (select case when c.signups < 3 then '_other' else c.code end as code, c.day, sum(c.signups) as signups, sum(c.first_runs) as first_runs, sum(c.d1) as d1, sum(c.d7) as d7 from c group by 1, 2)
        select jsonb_build_object(
            'schema', 'oldland.mkt.attribution/1',
            'generatedAt', now(), 'day', (select d0 from d), 'simulated', false,
            'items', coalesce((select jsonb_agg(jsonb_build_object('code', m.code, 'day', m.day, 'visits', 0, 'signups', m.signups, 'first_runs', m.first_runs, 'd1_retained', m.d1, 'd7_retained', m.d7) order by m.day, m.code) from m), '[]'::jsonb),
            'sources', coalesce((select jsonb_agg(jsonb_build_object('day', z.day, 'utm_source', z.src, 'signups', z.n, 'first_runs', z.fr, 'd1_retained', z.r1, 'd7_retained', z.r7) order by z.day, z.src) from (
                select x.day, x.src, count(*) as n, count(*) filter (where x.fr) as fr, count(*) filter (where x.r1) as r1, count(*) filter (where x.r7) as r7 from x group by 1, 2 having count(*) >= 3) z), '[]'::jsonb),
            -- 對照組：同期間沒有 ref 的新帳號（自然流量），只給總數
            'organic', (select jsonb_build_object('signups', count(*)) from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30)
        )
    );
end $ops$;

revoke all on function public.ops_snapshot(), public.ops_attribution() from public, anon, authenticated;

-- 營運部的 API 憑證：只存 SHA-256（憑證是 256 位元隨機值，不需要慢雜湊；資料庫外洩也還原不出憑證）。可以同時有多把（輪替：先加新的、營運部換好、再撤銷舊的）
--   新增：經營者在自己電腦執行 node tools/ops-api-key.mjs，把它印出的一行 insert 貼到 SQL Editor（只含雜湊）；憑證本身只顯示在經營者的終端機，不經過 AI 對話與 Git
--   撤銷：update public.ops_keys set revoked_at = now() where label = '<名稱>';（立即生效）
--   開 RLS、沒有 policy、沒有 grant：任何用戶端角色都讀不到
create table if not exists public.ops_keys (
    id                  bigint generated always as identity primary key,
    label               text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash                bytea not null unique check (length(hash) = 32),
    created_at          timestamptz not null default now(),
    expires_at          timestamptz,                 -- null＝不過期（工具預設 180 天）
    revoked_at          timestamptz,                 -- 有值＝已撤銷
    last_used_at        timestamptz,
    last_snapshot_at    timestamptz,                 -- 頻率限制：同一把憑證、同一種查詢 60 秒一次
    last_attribution_at timestamptz,
    n_used              bigint not null default 0
);
alter table public.ops_keys enable row level security;
revoke all on table public.ops_keys from public, anon, authenticated;

-- 營運部取數：POST /rest/v1/rpc/ops_api　body {"p_what": "snapshot" | "attribution"}　標頭 x-ol-ops-key: <憑證>（憑證不放網址、不放 body）
--   回 200：和原契約完全相同的 JSON（oldland.ops.snapshot/1、oldland.mkt.attribution/1）
--   回 401 unauthorized（沒帶、格式錯、錯的、撤銷或過期的憑證，不區分）／400 bad_request／429 rate_limited（Retry-After）／503 busy（另一份正在算）
--   失敗一律用 response.status 回應、不丟例外：不在資料庫錯誤紀錄留下任何請求內容。不執行任意 SQL：只有兩個固定查詢
--   保護：同一把憑證同一時間只有一個請求（列鎖）、同一種查詢 60 秒一次、全服同一時間只算一份（建議鎖）、逾時＝anon 角色的 statement_timeout（Supabase 預設 3 秒）
--   只授權給 anon（營運部用公開的 anon 金鑰＋自己的憑證）；登入中的玩家（authenticated）不能呼叫
create or replace function public.ops_api(p_what text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $ops$
declare
    k    text;
    r    public.ops_keys;
    last timestamptz;
    wait integer;
    out  jsonb;
begin
    begin
        k := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-ol-ops-key';
    exception when others then k := null;
    end;
    if k is null or k !~ '^olk_[A-Za-z0-9_-]{43}$' then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    select * into r from public.ops_keys o
        where o.hash = sha256(convert_to(k, 'UTF8')) and o.revoked_at is null and (o.expires_at is null or o.expires_at > now())
        for update;
    if not found then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    if p_what is null or p_what not in ('snapshot', 'attribution') then
        perform set_config('response.status', '400', true); return jsonb_build_object('error', 'bad_request');
    end if;
    last := case p_what when 'snapshot' then r.last_snapshot_at else r.last_attribution_at end;
    if last > now() - interval '60 seconds' then
        wait := greatest(1, ceil(extract(epoch from last + interval '60 seconds' - now()))::integer);
        perform set_config('response.status', '429', true);
        perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', wait::text))::text, true);
        return jsonb_build_object('error', 'rate_limited', 'retry_after', wait);
    end if;
    if not pg_try_advisory_xact_lock(20261215, 1) then
        perform set_config('response.status', '503', true); return jsonb_build_object('error', 'busy');
    end if;
    -- 先記錄這次使用（失敗的計算也算一次，避免反覆重試）
    update public.ops_keys o set last_used_at = now(), n_used = o.n_used + 1,
        last_snapshot_at = case when p_what = 'snapshot' then now() else o.last_snapshot_at end,
        last_attribution_at = case when p_what = 'attribution' then now() else o.last_attribution_at end
        where o.id = r.id;
    begin
        out := case p_what when 'snapshot' then public.ops_snapshot() else public.ops_attribution() end;
    exception when others then -- 不把內部錯誤細節回給呼叫端（逾時與取消不會被這裡攔下，照常中止）
        perform set_config('response.status', '500', true); return jsonb_build_object('error', 'internal');
    end;
    return out;
end $ops$;
revoke all on function public.ops_api(text) from public, anon, authenticated;
grant execute on function public.ops_api(text) to anon;

-- 權限檢查（任何一項不成立 → 整份失敗、交易還原）：
--   1. public 裡沒有對 PUBLIC 開放執行的函式（不能直接呼叫的 trigger／event_trigger 函式除外，例如平台的 rls_auto_enable；其他一律算）
--   2. ops_api 只有 anon 能執行；兩個彙總函式誰都不能執行；ops_keys、seen_day 用戶端角色都沒有任何權限
--   3. 沒有 ops_reader（營運部不使用資料庫登入帳號）
do $$
declare bad text;
begin
    select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype);
    if bad is not null then raise exception '有對 PUBLIC 開放執行的函式（先 revoke from public 再套用）：%', bad; end if;
    if has_function_privilege('public', 'public.ops_api(text)', 'execute') or has_function_privilege('authenticated', 'public.ops_api(text)', 'execute')
        or not has_function_privilege('anon', 'public.ops_api(text)', 'execute') then raise exception 'ops_api 的權限不對（只能 anon）'; end if;
    select string_agg(x.r || ':' || f, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_snapshot()', 'public.ops_attribution()']) f
        where has_function_privilege(x.r, f, 'execute');
    if bad is not null then raise exception '彙總函式開放給了：%', bad; end if;
    select string_agg(x.r || ':' || t, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_keys', 'public.seen_day']) t
        where has_table_privilege(x.r, t, 'select') or has_table_privilege(x.r, t, 'insert') or has_table_privilege(x.r, t, 'update') or has_table_privilege(x.r, t, 'delete');
    if bad is not null then raise exception '資料表開放給了：%', bad; end if;
    if exists (select 1 from pg_roles where rolname = 'ops_reader') then raise exception '不應該有 ops_reader（營運部改用 ops_api）'; end if;
end $$;
-- @opsdata-end

-- ── 修改的既有函式（和 schema.sql 相同）
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    gst boolean := public._is_guest(uid);
    nw  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    -- v1.18.3：角色名單只認「已驗證」的信箱（Google 登入一定已驗證）；避免有人用未驗證的信箱註冊或改信箱冒用名單上的身分
    insert into public.profiles (id, role, guest)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player'), gst
        on conflict (id) do nothing;
    get diagnostics nw = row_count;
    select * into p from public.profiles where id = uid for update;
    -- 帳號數監控（防止匿名帳號被大量建立）：每日新帳號（依登入方式）與訪客綁定 Google 的次數，只在狀態改變時寫一次
    if nw > 0 then perform public._econ(uid, jsonb_build_object(case when gst then 'acct_new|guest' else 'acct_new|google' end, 1));
    elsif p.guest is distinct from gst then
        if p.guest and not gst then
            perform public._econ(uid, jsonb_build_object('acct_link|google', 1));
            insert into public.audit_log (actor, action, target, detail) values (uid, 'link_google', uid, '{}'::jsonb);
            -- 綁定的 Google 信箱在角色名單（role_grants）上：和用 Google 直接登入的人一樣套用
            if p.role = 'player' then
                update public.profiles set role = coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player') where id = uid;
            end if;
        end if;
    end if;
    update public.profiles set last_seen = now(), guest = gst where id = uid returning * into p;
    -- 每日登入紀錄（營運數據 v1，@opsdata）：每帳號每台灣日期每站一列，同一天再載入不寫入。只有測試帳號／GM 的 beta 標頭算 Beta（一般玩家一律算正式站）。
    -- 寫入失敗不影響登入（seen_day 還不存在的舊資料庫也照常登入）
    begin
        insert into public.seen_day (user_id, day, env)
            values (uid, (now() at time zone 'Asia/Taipei')::date, case when public._client() ->> 'ch' = 'beta' and p.role in ('tester', 'gm') then 'beta' else 'prod' end)
            on conflict do nothing;
    exception when others then null;
    end;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
end $$;

create or replace function public._asset_prune() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    a   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    n1  integer; n2 integer; n3 integer := 0; n4 integer := 0; n5 integer := 0;
begin
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics n1 = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics n2 = row_count;
    if to_regclass('public.play_day') is not null then delete from public.play_day pd where pd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n3 = row_count; end if;
    if to_regclass('public.ops_events') is not null then delete from public.ops_events oe where oe.state = 'closed' and oe.sev <= 1 and oe.last_at < now() - interval '365 days'; get diagnostics n4 = row_count; end if;
    if to_regclass('public.seen_day') is not null then delete from public.seen_day sd where sd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n5 = row_count; end if; -- 每日登入紀錄（@opsdata）
    return jsonb_build_object('asset_log', n1, 'flags', n2, 'play_day', n3, 'events', n4, 'seen_day', n5);
end $$;
commit;
notify pgrst, 'reload schema';
