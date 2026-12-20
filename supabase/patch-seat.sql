-- OLDLAND Survivors 資料庫更新：單一操作權（T-A32～T-A35）。由 tools/gen-patch-seat.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：play_seats 資料表、runs 新欄位（sg／cx／last_at／prog／supq）、seat_claim／seat_state 與內部檢查（_seat_*）、
--   營運閘門（_ops_gate）與 29 個沒走營運閘門但會改變狀態的函式加上操作權檢查、run_claim 只補領已經結束的場次（T-A32）、
--   還沒有操作權紀錄的帳號：第一個改變狀態的請求取得（舊版用戶端不會呼叫 seat_claim，也繞不過）；restart_state 回報開啟時要求的版本（seat.minv，只提示舊版更新）；
--   run_settle：被取代的舊裝置之後補送結算（新的裝置已補領）不記 dup_settle 異常、
--   被取代場次的安全通報改成「不同的 3 場」（T-A33）、run_drop 多一個選填參數 p_pr（途中進度，補領時使用）。
-- 開放範圍：game_config 'seat' = { on: { prod: off, beta: all } }。內測服（正式站標頭）的請求完全照舊。
-- 回退：supabase/patch-seat-rollback.sql。
begin;
select set_config('ol.reason', 'T-A35 單一操作權：Beta', true);
-- @seat-begin
-- ───────────────────────── 單一操作權（T-A32～T-A35，2026-12-20） ─────────────────────────
-- 傳統 MMORPG 的單一登入規則：同一個帳號在同一套遊戲資料庫裡只有一個有效的「操作階段」（這一節叫它操作權）。
-- 新的裝置／分頁按下「進入遊戲」（seat_claim）就直接取得操作權，不詢問；原本的裝置之後的任何遊戲操作都被伺服器拒絕
-- （例外 'moved'，用戶端收到就回到登入畫面並顯示「您的帳號已於其他裝置登入」）。原本的戰鬥依既有的安全中斷規則處理：
-- 伺服器已經記錄的戰利品、途中回報的進度（run_drop 的 p_pr）由新的裝置進城時補領（run_claim），同一場只結算一次。
--   * 操作階段 = 登入工作階段（JWT 的 session_id，伺服器簽發、用戶端改不了）＋分頁（請求標頭 x-ol-ctx 的 tab：sessionStorage，重新整理不變）。
--     → 重新整理、手機切到背景再回來、短暫斷線：工作階段與分頁都沒變，照常遊玩，不會被登出。
--     → 同一個瀏覽器開第二個分頁（共用 session_id）、另一個瀏覽器或裝置（不同 session_id）：按下「進入遊戲」就取代原本的。
--   * 只有明確的「進入遊戲」會取得操作權（seat_claim p_take = true）。背景恢復、自動重連、重新同步都不會；
--     離線先進城、之後才連上的補取得（p_take = false）只有在沒有人持有、或持有的那一邊 10 分鐘沒有動靜時才會成功。
--   * 檢查（_seat_chk）放在營運閘門 _ops_gate 裡（所有走營運閘門的資產功能一起受管），沒有走營運閘門但會改變遊戲狀態的功能開頭各自呼叫；
--     tools/test-seat.mjs 會列出所有對玩家開放的函式，確認每一個不是有檢查，就是在明列的「不需要檢查」名單（登入、同步、唯讀查詢）。
--   * 取得操作權時，前一個操作階段的聊天金鑰立刻失效：城鎮裡那個重複的角色、私訊與聊天的身分都不再被承認（chat_who 查不到）。
--   * 開放範圍：game_config 'seat' = { "on": { "prod": off|tester|all, "beta": off|tester|all } }（依站別；沒有這一列 = 全部關閉，行為和以前一樣）。
--     內測服與 Beta 共用同一個資料庫：只開 Beta 時，內測服的請求完全照舊（包括 run_claim、run_sup 的舊規則）。
--   * 之後的世界 BOSS、PVP、公會戰、攻城戰：新的對戰功能開頭呼叫 _seat_chk（或走 _ops_gate），參加紀錄記下開場時的操作權世代
--     （_seat_gen；像 runs.sg），換裝置後舊世代的參加紀錄就能當成「已離開」處理，不必各自再做一套多開判斷。
create table if not exists public.play_seats (
    user_id uuid primary key references auth.users (id) on delete cascade,
    gen     bigint not null default 1,                -- 操作權世代：每次被新的操作階段取得就 +1
    sess    uuid,                                     -- 登入工作階段（JWT session_id）
    tab     text,                                     -- 分頁（x-ol-ctx 的 tab）
    dev     text,                                     -- 瀏覽器（x-ol-ctx 的 dev；只是記錄）
    ch      text,                                     -- 取得時的站別（prod／beta；只是記錄）
    since   timestamptz not null default now(),       -- 這一次取得的時間
    at      timestamptz not null default now(),       -- 持有的那一邊最後有動靜（最多每 60 秒更新一次）
    n       integer not null default 0                -- 被取代過幾次（營運觀察用）
);
alter table public.play_seats enable row level security;
revoke all on public.play_seats from anon, authenticated;
alter table public.runs add column if not exists sg bigint not null default 0;       -- 開場時的操作權世代（T-A32）
alter table public.runs add column if not exists cx jsonb;                           -- 開場的用戶端工作階段 { dev, tab, sid }（T-A32）
alter table public.runs add column if not exists last_at timestamptz;                -- 這一場最後一次掉落／回報（T-A32：判斷還在不在打）
alter table public.runs add column if not exists prog jsonb;                         -- 途中回報的進度 { g 金幣, t 秒, k 擊殺 }（run_drop 的 p_pr，只會變多）
alter table public.runs add column if not exists supq smallint not null default 0;   -- 被取代後還要求掉落的次數（T-A33）

-- jsonb 數值（不是數字 = 0）
create or replace function public._jnum(p jsonb) returns numeric
language sql immutable set search_path = '' as $$ select case when jsonb_typeof(p) = 'number' then (p #>> '{}')::numeric else 0 end $$;

-- 這一站有沒有開啟單一操作權（game_config 'seat'.on.<站別>：all／tester；tester 只限測試玩家與 GM）
create or replace function public._seat_on_ch(p_ch text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select case g.v -> 'on' ->> coalesce(p_ch, 'prod') when 'all' then true
        when 'tester' then exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm')) else false end
        from public.game_config g where g.k = 'seat'), false)
$$;
create or replace function public._seat_on() returns boolean
language sql stable security definer set search_path = '' as $$ select public._seat_on_ch(public._client() ->> 'ch') $$;

-- 這個請求的操作階段：{ sess, tab, dev }（沒有 session_id 或分頁 = 缺的那一項是 null）
create or replace function public._seat_me() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cl jsonb; cx jsonb := public._cctx(); se text;
begin
    begin cl := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then cl := null; end;
    se := cl ->> 'session_id';
    if se !~ '^[0-9a-fA-F-]{36}$' then se := null; end if;
    return jsonb_build_object('sess', se, 'tab', cx ->> 'tab', 'dev', cx ->> 'dev');
end $$;

-- 目前的操作權世代（沒有人取得過 = 0）
create or replace function public._seat_gen(p_uid uuid) returns bigint
language sql stable security definer set search_path = '' as $$ select coalesce((select s.gen from public.play_seats s where s.user_id = p_uid), 0) $$;

-- 檢查：這個請求是不是這個帳號目前的操作階段。不是 → 例外 'moved'（hint 'moved'，detail = 目前的世代），整個請求不生效。
--   沒有登入（伺服器排程、營運接口）、這一站沒開、第一次取名（p_feat = 'name'）→ 不檢查。
--   這個帳號還沒有人取得過操作權（例如開啟當下還在玩的舊版用戶端，或從不呼叫 seat_claim 的用戶端）：第一個會改變狀態的請求就取得
--   （和空位時的 seat_claim 相同）；之後其他操作階段一律被拒——不呼叫 seat_claim 也繞不過單一操作權。沒有工作階段或分頁識別的請求一律拒絕。
create or replace function public._seat_chk(p_feat text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); s public.play_seats; me jsonb;
begin
    if uid is null or p_feat is not distinct from 'name' or not public._seat_on() then return; end if;
    me := public._seat_me();
    select * into s from public.play_seats where user_id = uid;
    if not found then
        if me ->> 'sess' is null or me ->> 'tab' is null then raise exception 'moved' using errcode = 'P0001', hint = 'moved', detail = '0'; end if;
        insert into public.play_seats (user_id, sess, tab, dev, ch) values (uid, (me ->> 'sess')::uuid, me ->> 'tab', me ->> 'dev', public._client() ->> 'ch')
            on conflict (user_id) do nothing;
        if found then return; end if;
        select * into s from public.play_seats where user_id = uid; -- 同時有另一個請求先取得了
    end if;
    if s.sess::text = me ->> 'sess' and s.tab = me ->> 'tab' then
        if s.at < now() - interval '60 seconds' then update public.play_seats set at = now() where user_id = uid; end if;
        return;
    end if;
    raise exception 'moved' using errcode = 'P0001', hint = 'moved', detail = s.gen::text;
end $$;

-- 開啟單一操作權時要求的最低用戶端版本（game_config 'seat'.minv = { prod: N, beta: N }，各站分開；這一站沒開或沒設 = 0）。restart_state 回報給用戶端：
--   舊版用戶端（不認得「被取代」）在城鎮／登入畫面輪詢時看到就自動更新到新版；戰鬥中不輪詢，打完這一場才更新（不影響正在戰鬥的玩家）。
--   只用來提示更新（版本是用戶端自己報的）；真正的限制是 _seat_chk。各站分開：內測服與 Beta 共用資料庫但 ?v 各自部署，
--   一個共用的數字會讓版本比較低的那一站要求一個它沒有的版本（一直顯示更新畫面）。
create or replace function public._seat_minv(p_ch text) returns integer
language sql stable security definer set search_path = '' as $$
    select case when public._seat_on_ch(p_ch) then coalesce((select case when jsonb_typeof(g.v -> 'minv' -> p_ch) = 'number' then (g.v -> 'minv' ->> p_ch)::integer end
        from public.game_config g where g.k = 'seat'), 0) else 0 end
$$;

-- 取得操作權（按下「進入遊戲」、建立角色後啟程）。p_take = false：自動補取得（離線先進城、之後才連上），只在沒有人持有或對方 10 分鐘沒有動靜時成功。
-- 回傳 { ok: true, on, gen, took（取代了別的操作階段）, rev（雲端存檔版本：和用戶端手上的不同就先重新同步再進城） }
--   或 { ok: false, reason: banned | ctx（用戶端太舊，沒有分頁識別）| moved（p_take = false 而且別人正在用）, gen }
create or replace function public.seat_claim(p_take boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  jsonb;
    se  uuid;
    tb  text;
    s   public.play_seats;
    had boolean;
    rv  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._seat_on() then return jsonb_build_object('ok', true, 'on', false); end if;
    me := public._seat_me(); se := (me ->> 'sess')::uuid; tb := me ->> 'tab';
    if se is null or tb is null then return jsonb_build_object('ok', false, 'reason', 'ctx'); end if;
    select s2.rev into rv from public.saves s2 where s2.user_id = uid;
    perform pg_advisory_xact_lock(hashtextextended('seat:' || uid::text, 0));
    select * into s from public.play_seats where user_id = uid for update;
    had := found;
    if had and s.sess = se and s.tab = tb then
        update public.play_seats set at = now() where user_id = uid;
        return jsonb_build_object('ok', true, 'on', true, 'gen', s.gen, 'took', false, 'rev', rv);
    end if;
    if had and not coalesce(p_take, true) and s.at > now() - interval '10 minutes' then
        return jsonb_build_object('ok', false, 'reason', 'moved', 'gen', s.gen);
    end if;
    if had then
        update public.play_seats set gen = gen + 1, sess = se, tab = tb, dev = me ->> 'dev', ch = public._client() ->> 'ch', since = now(), at = now(), n = n + 1
            where user_id = uid returning * into s;
        -- 前一個操作階段在城鎮與聊天的身分立刻失效（只限開啟了單一操作權的站；沒開的站照舊）
        update public.chat_keys k set exp = now() where k.user_id = uid and k.exp > now() and public._seat_on_ch(k.env);
    else
        insert into public.play_seats (user_id, sess, tab, dev, ch) values (uid, se, tb, me ->> 'dev', public._client() ->> 'ch') returning * into s;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'gen', s.gen, 'took', had, 'rev', rv);
end $$;

-- 我還是這個帳號的操作階段嗎（用戶端在城鎮閒置、從背景回來、收到「別的裝置登入了」的提示時查一次）。持有中會順便更新「最後有動靜」。
-- 回傳 { ok: true, on, mine, gen }
create or replace function public.seat_state() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); s public.play_seats; me jsonb; mine boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._seat_on() then return jsonb_build_object('ok', true, 'on', false, 'mine', true, 'gen', 0); end if;
    select * into s from public.play_seats where user_id = uid;
    if not found then return jsonb_build_object('ok', true, 'on', true, 'mine', false, 'gen', 0, 'free', true); end if;
    me := public._seat_me();
    mine := s.sess::text = me ->> 'sess' and s.tab = me ->> 'tab';
    if mine and s.at < now() - interval '60 seconds' then update public.play_seats set at = now() where user_id = uid; end if;
    return jsonb_build_object('ok', true, 'on', true, 'mine', mine, 'gen', s.gen);
end $$;

revoke execute on function public._jnum(jsonb), public._seat_on_ch(text), public._seat_on(), public._seat_me(), public._seat_gen(uuid), public._seat_chk(text), public._seat_minv(text) from public, anon, authenticated;
revoke execute on function public.seat_claim(boolean), public.seat_state() from public, anon;
grant execute on function public.seat_claim(boolean), public.seat_state() to authenticated;
-- @seat-end

drop function if exists public.run_drop(uuid, text, jsonb, jsonb);
create or replace function public._ops_gate(p_feat text, p_dg text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb;
begin
    perform public._seat_chk(p_feat); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段 → 例外 'moved'（見「單一操作權」）
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if coalesce((o ->> 'emg')::boolean, false) then return 'emergency'; end if;
    if jsonb_typeof(o -> 'maint') = 'object' and coalesce(p_feat, '') not in ('save', 'settle', 'claim') and not public.is_gm() then return 'maint'; end if;
    if p_feat is not null and (o -> 'pause') ? p_feat then return 'paused'; end if;
    if p_dg is not null and (o -> 'pause') ? ('dg:' || p_dg) then return 'paused'; end if;
    return null;
end $$;

create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.sup is not null then -- v1.18.3：已經被同一個帳號的新場次取代（同時開好幾場）。不擲掉落；記異常，一天 3 次以上通知營運
        perform public._flag(p_uid, 'run_sup', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(p_src, 16), 'dg', r.dungeon, 'df', r.diff));
        update public.runs set supq = supq + 1 where id = p_run;
        -- T-A33：舊規則（同一天被拒 3 次就通報）會把「正常換裝置，舊裝置那一場還在打」誤判成多開。單一操作權開啟的站改成：
        --   同一天有 3 場以上「不同的」舊場次被取代後還在要求掉落才通報（換一次裝置只會有一場；被踢下線的裝置本來就會先被操作權擋下）
        if (public._seat_on() and (select count(*) from public.runs x where x.user_id = p_uid and x.sup >= (public._today()::timestamp at time zone 'Asia/Taipei') and (x.supq > 0 or x.id = p_run)) >= 3)
           or (not public._seat_on() and coalesce((select f.n from public.asset_flags f where f.user_id = p_uid and f.kind = 'run_sup' and f.dkey = public._today()), 0) >= 3) then
            perform public._sec_event('run_sup', p_uid, '同時進行多場副本並要求掉落', jsonb_build_object('msg', '已被新場次取代的副本仍在要求掉落（同一帳號同時開多場）；掉落已拒絕', 'dg', r.dungeon, 'df', r.diff), 3);
        end if;
        return jsonb_build_object('ok', false, 'reason', 'sup');
    end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    dg := public._gear_g2(dg, c); -- v1.13.0 裝備池擴充：新版用戶端（版本 ≥ gn.cv）的場次用新規則的掉落池 g2；舊版用戶端照舊（品質機率、判定次數都不變）
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(dg -> 'pe', c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(dg -> 'pk', c -> 'pk', c -> 'pq') else coalesce(dg -> 'pl', c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）；第三章起副本可以有自己的表（dg.pe／pk／pl）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board), last_at = now(),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播（v1.4.1）：藍色以上的裝備掉落（討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
end $$;

create or replace function public.awaken_claim(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._aw_cfg();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    l   public.awaken_log;
    el  integer;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into l from public.awaken_log where run = p_run and user_id = uid and kind = 'fate' for update;
    if not found then
        perform public._flag(uid, 'aw_forge', 2, public._today(), jsonb_build_object('run', p_run)); -- 沒有資格的場次要求登記覺醒：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if l.claimed_at is not null then return jsonb_build_object('ok', true, 'bc', null); end if; -- 重送：不重複廣播
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status = 'fired') then return jsonb_build_object('ok', false, 'reason', 'used'); end if; -- 這一場已經有 GM 指定的傳奇變身：一場最多一次
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    el := floor(extract(epoch from now() - r.started_at))::integer;
    if el < greatest(coalesce((c ->> 'min')::integer, 40), 0) - 2 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if public._aw_today(env) >= coalesce((c ->> 'day')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cap'); end if;
    update public.awaken_log set claimed_at = now(), t = least(greatest(coalesce(p_t, 0), 0), el + 5) where run = p_run;
    update public.awaken_state set last_at = now() where user_id = uid;
    -- 正式站只有一般玩家上廣播（GM 與測試帳號不上）；Beta 站的測試玩家與 GM 也上（Beta 的廣播只有 Beta 看得到）
    if p.role = 'player' or env = 'beta' then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', l.form, 's', coalesce((c ->> 'secs')::integer, 90), 'r', p_run::text))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;

create or replace function public.awaken_roll(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._aw_cfg();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    s   public.awaken_state;
    l   public.awaken_log;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    mn  integer := greatest(coalesce((c ->> 'min')::integer, 40), 0);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    select * into l from public.awaken_log where run = p_run;
    if found then -- 同一場重問（網路重送）：回同樣的答案，不重擲
        return jsonb_build_object('ok', true, 'aw', case when l.kind = 'fate' and l.claimed_at is null then jsonb_build_object('f', l.form, 'min', mn) end);
    end if;
    if r.started_at < now() - interval '2 minutes' then return jsonb_build_object('ok', true, 'aw', null); end if; -- 只在開場時擲
    insert into public.awaken_state (user_id) values (uid) on conflict (user_id) do nothing;
    select * into s from public.awaken_state where user_id = uid for update;
    if s.rolled_at is not null and s.rolled_at > now() - make_interval(secs => greatest(coalesce((c ->> 'gap')::integer, 600), 0)) then return jsonb_build_object('ok', true, 'aw', null); end if;
    update public.awaken_state set rolled_at = now() where user_id = uid;
    if s.last_at is not null and s.last_at > now() - make_interval(secs => greatest(coalesce((c ->> 'cd')::integer, 604800), 0)) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if (select count(*) from public.runs x where x.user_id = uid and x.settled_at is not null and not x.is_test and coalesce(x.play_s, 0) >= 60) < coalesce((c ->> 'need')::integer, 3) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if public._aw_today(env) >= coalesce((c ->> 'day')::integer, 5) then return jsonb_build_object('ok', true, 'aw', null); end if;
    if random() >= least(greatest(coalesce((c ->> 'p')::numeric, 0), 0), 1) then return jsonb_build_object('ok', true, 'aw', null); end if;
    insert into public.awaken_log (run, user_id, env, kind, form) values (p_run, uid, env, 'fate', f);
    return jsonb_build_object('ok', true, 'aw', jsonb_build_object('f', f, 'min', mn));
end $$;

create or replace function public.awaken_test(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._aw_cfg();
    r   public.runs;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    nm  text;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public.is_gm() then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if coalesce(public._client() ->> 'ch', 'prod') <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.settled_at is not null then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    update public.runs set is_test = true, loot = '[]'::jsonb, stones = 0, elites = 0, kings = 0, lords = 0, wheel = null, board = null, spins = 0, pots = null, pdrop = null, pgot = null where id = p_run;
    insert into public.awaken_log (run, user_id, env, kind, form, claimed_at) values (p_run, uid, 'beta', 'test', f, now())
        on conflict (run) do update set kind = 'test', claimed_at = now();
    if not r.is_test then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'awaken_test', uid, jsonb_build_object('run', p_run, 'form', f, 'dungeon', r.dungeon, 'diff', r.diff));
    end if;
    select name into nm from public.profiles where id = uid;
    begin
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values ('beta', 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(nm, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', f, 's', coalesce((c ->> 'secs')::integer, 90), 'r', p_run::text))
            on conflict (ukey) do nothing returning id into bc;
    exception when others then bc := null;
    end;
    return jsonb_build_object('ok', true, 'f', f, 'bc', bc);
end $$;

create or replace function public.awk_test_set(p_lv integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._soul_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if not public._awk_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_lv is null or p_lv not in (0, 10, 12, 15) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    insert into public.soul_tdia (user_id, awt) values (uid, p_lv) on conflict (user_id) do update set awt = excluded.awt;
    return public.awk_state();
end $$;

create or replace function public.bless_t_craft(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rc  jsonb := public._cfg() -> 'bless' -> 'craft';
    t   public.soul_tdia;
    nst integer;
    nsh integer;
    ng  numeric;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    if t.st < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if t.sh < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    update public.soul_tdia set st = st - nst, sh = sh - nsh, g = g - ng, bs = bs + p_n, tr = tr + 1 where user_id = uid;
    perform public._bl_log(uid, 'test', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    return jsonb_build_object('ok', true, 'n', p_n, 'tw', public._bl_tw(uid));
end $$;

create or replace function public.bless_t_enh(p_u integer, p_rev integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    t    public.soul_tdia;
    i    integer;
    v    jsonb;
    kind text;
    e    integer;
    cs   jsonb;
    rate integer;
    ns   integer;
    ng   integer;
    q    integer;
    vsh  integer := 0;
    win  boolean;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    select (x.i - 1)::integer, x.v into i, v from jsonb_array_elements(t.tg) with ordinality x(v, i) where x.v ->> 'u' = p_u::text limit 1;
    if i is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := coalesce((v ->> 'e')::integer, 0);
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if p_mode = 'n' and t.st < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if p_mode = 'b' and t.bs < ns then return jsonb_build_object('ok', false, 'reason', 'bstone'); end if;
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    win := rate >= 100 or random() * 100 < rate;
    if not win and p_mode = 'n' then vsh := public._bl_shards(c, q, e); end if;
    update public.soul_tdia set g = g - ng, st = st - case when p_mode = 'n' then ns else 0 end, bs = bs - case when p_mode = 'b' then ns else 0 end, sh = sh + vsh,
        tg = case when win then jsonb_set(tg, array[i::text, 'e'], to_jsonb(e + 1)) when p_mode = 'n' then tg - i else tg end, tr = tr + 1
        where user_id = uid;
    perform public._bl_log(uid, 'test', 'enh', p_mode, v ->> 'k', p_u, q, e, win, p_mode = 'n' and not win, vsh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', vsh, 'tw', public._bl_tw(uid));
end $$;

create or replace function public.friend_act(p_vid text, p_op text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    tu  uuid;
    x   jsonb;
    st  text := 'none';
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' or coalesce(p_op, '') not in ('yes', 'no', 'del', 'cancel') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select i.user_id into tu from public.voice_ids i where i.vid = p_vid;
    if tu is null or tu = uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._fr_lock(uid, tu);
    if p_op = 'yes' then
        if not exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p'
                       and q.at > now() - make_interval(days => public._fr_num(c, 'exp', 14))) then
            if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = tu) then st := 'friend';
            else return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
        else
            if not exists (select 1 from public.profiles q where q.id = tu and not q.banned) or public._fr_blk(tu, public._fr_vid(uid)) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
            x := public._fr_make(uid, tu, ev, c);
            if x is not null then return x; end if;
            st := 'friend';
        end if;
    elsif p_op = 'no' then
        update public.friend_reqs q set st = 'x', at = now() where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p';
    elsif p_op = 'del' then
        delete from public.friends f where f.env = ev and ((f.user_id = uid and f.fid = tu) or (f.user_id = tu and f.fid = uid));
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu;
        insert into public.friend_reqs as q (env, from_uid, to_uid, st, at) values (ev, tu, uid, 'x', now())
            on conflict (env, from_uid, to_uid) do update set st = 'x', at = now();
    else -- cancel
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu and q.st = 'p';
    end if;
    return public.friend_list() || jsonb_build_object('st', st);
end $$;

create or replace function public.friend_req(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    p   public.profiles;
    r   public.friend_reqs;
    mv  text;
    tv  text;
    x   jsonb;
    k   integer;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_name is null or char_length(btrim(p_name)) not between 1 and 20 then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into p from public.profiles q where lower(q.name) = lower(btrim(p_name));
    if not found or p.banned or not public._fr_on(p.role, c, ev) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if p.id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform public._fr_lock(uid, p.id);
    mv := public._fr_vid(uid); tv := public._fr_vid(p.id);
    if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = p.id) then return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name); end if;
    if public._fr_blk(uid, tv) then return jsonb_build_object('ok', false, 'reason', 'blocked'); end if;
    if public._fr_blk(p.id, mv) then return jsonb_build_object('ok', false, 'reason', 'nope'); end if;
    -- 順便清掉這兩個人過期的邀請與冷卻
    delete from public.friend_reqs q where q.env = ev and (q.from_uid in (uid, p.id) or q.to_uid in (uid, p.id))
        and ((q.st = 'p' and q.at < now() - make_interval(days => public._fr_num(c, 'exp', 14))) or (q.st = 'x' and q.at < now() - make_interval(hours => public._fr_num(c, 'cool', 72))));
    -- 對方也邀請過我：直接成為戰友
    if exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = p.id and q.to_uid = uid and q.st = 'p') then
        x := public._fr_make(uid, p.id, ev, c);
        if x is not null then return x; end if;
        return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name);
    end if;
    select * into r from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = p.id;
    if found and r.st = 'p' then return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name); end if; -- 已經送過（重送不重複計算）
    if found and r.st = 'x' then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = uid) >= public._fr_num(c, 'max', 50) then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = p.id) >= public._fr_num(c, 'max', 50)
       or (select count(*) from public.friend_reqs q where q.env = ev and q.to_uid = p.id and q.st = 'p') >= public._fr_num(c, 'inc', 30) then
        return jsonb_build_object('ok', false, 'reason', 'tfull');
    end if;
    if (select count(*) from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.st = 'p') >= public._fr_num(c, 'out', 20) then return jsonb_build_object('ok', false, 'reason', 'outfull'); end if;
    insert into public.friend_rl as l (user_id, d, n) values (uid, current_date, 1)
        on conflict (user_id) do update set d = current_date, n = case when l.d = current_date then l.n + 1 else 1 end
        returning l.n into k;
    if k > public._fr_num(c, 'day', 30) then
        update public.friend_rl l set n = l.n - 1 where l.user_id = uid; -- 沒送出的不算
        return jsonb_build_object('ok', false, 'reason', 'many');
    end if;
    insert into public.friend_reqs (env, from_uid, to_uid, st, at) values (ev, uid, p.id, 'p', now());
    return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name);
end $$;

create or replace function public.hunt_report(p_run uuid, p_secs integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    h   public.hunt_runs;
    en  text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    en := public._hunt_env(p.role);
    select * into h from public.hunt_runs where run = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun', 'hunt', public._hunt_view(uid, p.role, en)); end if;
    if h.closed_at is null then
        if exists (select 1 from public.runs r where r.id = p_run and r.settled_at is null and r.sup is null) then
            return jsonb_build_object('ok', false, 'reason', 'live', 'hunt', public._hunt_view(uid, p.role, en));
        end if;
        perform public._hunt_charge(p_run, least(greatest(coalesce(p_secs, 0), 0), public._hunt_el(h.at, p_run)));
        select * into h from public.hunt_runs where run = p_run;
    end if;
    return jsonb_build_object('ok', true, 'secs', h.secs, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

create or replace function public.job_adv_bc(p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    d   jsonb;
    pr  public.profiles;
    b   text;
    env text;
    i   bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    cfg := public._cfg();
    if uid is null or p_cls is null or cfg -> 'job' -> 'adv' -> p_cls is null then return jsonb_build_object('ok', false); end if;
    b := cfg -> 'job' -> 'adv' -> p_cls ->> 'base';
    select s.data into d from public.saves s where s.user_id = uid;
    if d is null or b is null or not public._job_can(d, p_cls, cfg) then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    env := coalesce(public._client() ->> 'ch', 'prod');
    if pr.role = 'player' then
        i := public._bc_add(uid, 'adv', 'adv:' || uid || ':' || b, jsonb_build_object('c', p_cls));
    elsif env = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (env, 'adv', 'adv:' || uid || ':' || b, uid, jsonb_build_object('c', p_cls, 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;

create or replace function public.legend_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    e   public.legend_events;
    bc  bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    update public.legend_events set status = 'fired', fired_at = now(), t = least(greatest(coalesce(p_t, 0), 0), floor(extract(epoch from now() - r.started_at))::integer + 5) where id = e.id;
    select * into p from public.profiles where id = uid;
    -- 廣播：GM 指定要廣播才發。正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
    if e.bc and (p.role = 'player' or e.env = 'beta') then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (e.env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', e.form, 's', e.secs, 'r', p_run::text, 'm', e.mode)) -- m：觸發情境（now 受到召喚｜fate 絕境），只決定廣播文字；事件來源留在 legend_events 與 audit_log，不寫進廣播
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;

create or replace function public.legend_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    e   public.legend_events;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', true, 'ev', null); end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' and env = coalesce(public._client() ->> 'ch', 'prod');
    if not found or not exists (select 1 from public.runs r where r.id = p_run and r.user_id = uid and r.settled_at is null and not r.is_test) then return jsonb_build_object('ok', true, 'ev', null); end if;
    if e.seen_at is null then update public.legend_events set seen_at = now() where id = e.id; end if;
    return jsonb_build_object('ok', true, 'ev', jsonb_build_object('f', e.form, 'secs', e.secs, 'mode', e.mode));
end $$;

create or replace function public.mail_delete(p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer; k integer;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
    update public.mails set deleted_at = now(), read_at = coalesce(read_at, now())
        where user_id = auth.uid() and id = any(coalesce(p_ids, '{}')) and deleted_at is null and (claimed_at is not null or jsonb_array_length(items) = 0);
    get diagnostics n = row_count;
    select count(*) into k from public.mails where user_id = auth.uid() and id = any(coalesce(p_ids, '{}')) and deleted_at is null;
    return jsonb_build_object('ok', true, 'n', n, 'kept', k);
end $$;

create or replace function public.mail_read(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if auth.uid() is null then raise exception 'not signed in' using errcode = '28000'; end if;
    update public.mails set read_at = now() where id = p_id and user_id = auth.uid() and read_at is null and deleted_at is null;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.ng_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.ng = 0 then
        if found then perform public._flag(uid, 'ng_forge', 2, public._today(), jsonb_build_object('run', p_run)); end if; -- 沒有資格的場次要求登記：正常的用戶端不會發生
        return jsonb_build_object('ok', false, 'reason', 'none');
    end if;
    if r.ng = 1 then update public.runs set ng = 2 where id = p_run; end if;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.ng_roll(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._ng_cfg();
    r   public.runs;
    sv  jsonb;
    f   text := coalesce(nullif(c ->> 'form', ''), 'dk');
    res jsonb;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    res := jsonb_build_object('ok', true, 'ng', jsonb_build_object('f', f, 'secs', least(greatest(coalesce((c ->> 'secs')::integer, 90), 30), 180), 're', least(greatest(coalesce((c ->> 're')::integer, 30), 10), 90)));
    if r.ng > 0 then return res; end if; -- 同一場重問（網路重送）：同樣的答案
    if r.diff <> 0 or r.started_at < now() - interval '2 minutes' then return jsonb_build_object('ok', true, 'ng', null); end if;
    if exists (select 1 from public.run_firsts x where x.user_id = uid and x.diff = 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    select s.data into sv from public.saves s where s.user_id = uid;
    if exists (select 1 from jsonb_each(case when jsonb_typeof(sv -> 'dg') = 'object' then sv -> 'dg' else '{}'::jsonb end) e
               where jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'clear') = 'number' and (e.value ->> 'clear')::numeric > 0) then
        return jsonb_build_object('ok', true, 'ng', null); -- 存檔裡已經有通關（首次通關紀錄之前的老玩家）
    end if;
    if (select count(*) from public.runs x where x.user_id = uid and x.ng = 2) >= greatest(coalesce((c ->> 'max')::integer, 3), 0) then return jsonb_build_object('ok', true, 'ng', null); end if;
    update public.runs set ng = 1 where id = p_run;
    return res;
end $$;

create or replace function public.quest_skip() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    qc  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    insert into public.quest_log (user_id, q, env) values (uid, 'skip', public._client() ->> 'ch') on conflict (user_id, q) do nothing;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.raid_create(p_boss text, p_pub boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._raid_need(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    old := public._raid_my(uid);
    if old is not null and (select o.state from public.raid_rooms o where o.id = old) = 'run' then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if random() < 0.05 then delete from public.raid_rooms where created_at < now() - interval '14 days'; end if;
    insert into public.raid_rooms (env, boss, code, pub, leader, key)
        values (public._raid_env(), p_boss, upper(substr(md5(gen_random_uuid()::text), 1, 6)), coalesce(p_pub, false), uid, md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
        returning id into rid;
    why := public._raid_enter(rid, uid, true);
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_inv(p_id bigint, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    delete from public.raid_invites i where i.id = p_id and i.to_uid = uid returning i.room into rid;
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if coalesce(p_yes, false) then
        perform public._raid_sweep(rid);
        why := public._raid_enter(rid, uid, false);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    end if;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_invite(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms; tu uuid; tr text; fn text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into r from public.raid_rooms where id = rid;
    if r.state <> 'open' or r.auto then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if p_name is null or char_length(trim(p_name)) not between 1 and 24 then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    select p.id, p.role into tu, tr from public.profiles p where lower(p.name) = lower(trim(p_name)) and not p.banned limit 1;
    if tu is null or tu = uid or not public._aw_on(tr, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    if not public._raid_need(tu, r.boss) then return jsonb_build_object('ok', false, 'reason', 'tneed'); end if;
    if (select count(*) from public.raid_invites i where i.room = rid and i.created_at > now() - interval '3 minutes') >= 12 then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    select m.name into fn from public.raid_members m where m.room = rid and m.user_id = uid;
    insert into public.raid_invites (room, from_name, to_uid) values (rid, coalesce(fn, '勇者'), tu)
        on conflict (room, to_uid) do update set created_at = now(), from_name = excluded.from_name;
    return jsonb_build_object('ok', true);
end $$;

create or replace function public.raid_join(p_room uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_room is not null then select r.id into rid from public.raid_rooms r where r.id = p_room and r.env = public._raid_env() and r.state = 'open' and r.pub;
    elsif p_code is not null and char_length(p_code) between 4 and 12 then select r.id into rid from public.raid_rooms r where r.code = upper(trim(p_code)) and r.env = public._raid_env() and r.state = 'open' order by r.created_at desc limit 1;
    end if;
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    why := public._raid_enter(rid, uid, false);
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_match(p_boss text, p_pay boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text; x record;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._raid_need(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    why := case when public._raid_norw(uid) then null else public._raid_can(uid) end;
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    old := public._raid_my(uid);
    if old is not null and (select o.state from public.raid_rooms o where o.id = old) = 'run' then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if old is not null and (select o.auto and o.boss = p_boss from public.raid_rooms o where o.id = old) then
        update public.raid_members set pay = coalesce(p_pay, false) where room = old and user_id = uid and live;
        return public._raid_out(uid, false);
    end if;
    for x in select r.id from public.raid_rooms r where r.env = public._raid_env() and r.boss = p_boss and r.state = 'open' and r.auto and r.touched_at > now() - interval '2 minutes'
        order by r.created_at limit 5 for update skip locked loop
        perform public._raid_sweep(x.id);
        if public._raid_enter(x.id, uid, true) is null then rid := x.id; exit; end if;
    end loop;
    if rid is null then
        insert into public.raid_rooms (env, boss, code, pub, auto, leader, key)
            values (public._raid_env(), p_boss, upper(substr(md5(gen_random_uuid()::text), 1, 6)), true, true, uid, md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text))
            returning id into rid;
        why := public._raid_enter(rid, uid, true);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    end if;
    update public.raid_members set pay = coalesce(p_pay, false) where room = rid and user_id = uid and live;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_rec_post() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c    jsonb := public._raid_cfg(); rc jsonb := coalesce(public._raid_cfg() -> 'rec', '{}'::jsonb);
    env0 text := public._raid_env();
    p    public.profiles; r public.raid_rooms;
    rid  uuid; cnt integer; mx integer; gp integer; lim integer; win integer; t0 timestamptz; k integer; vd text; cl text; i bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    select * into p from public.profiles where id = uid;
    if not public._aw_on(p.role, jsonb_build_object('on', rc -> 'on')) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._chat_ban(uid) is not null then return jsonb_build_object('ok', false, 'reason', 'mute'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if not found or r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'lead'); end if;
    if r.auto or not r.pub then return jsonb_build_object('ok', false, 'reason', 'priv'); end if;
    mx := least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8);
    select count(*) into cnt from public.raid_members m where m.room = rid and m.live;
    if cnt >= mx then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    gp := least(greatest(coalesce((rc ->> 'gap')::integer, 60), 10), 3600);
    lim := least(greatest(coalesce((rc ->> 'max')::integer, 4), 1), 50);
    win := least(greatest(coalesce((rc ->> 'win')::integer, 600), 60), 86400);
    select max(b.at) into t0 from public.world_bc b where b.kind = 'raid' and b.data ->> 'room' = rid::text;
    if t0 is not null and t0 > now() - make_interval(secs => gp) then
        return jsonb_build_object('ok', false, 'reason', 'wait', 'wait', ceil(gp - extract(epoch from (now() - t0))));
    end if;
    select count(*), min(b.at) into k, t0 from public.world_bc b where b.kind = 'raid' and b.user_id = uid and b.at > now() - make_interval(secs => win);
    if k >= lim then return jsonb_build_object('ok', false, 'reason', 'wait', 'wait', ceil(win - extract(epoch from (now() - t0)))); end if;
    select v.vid into vd from public.voice_ids v where v.user_id = uid;
    select m.cls into cl from public.raid_members m where m.room = rid and m.user_id = uid;
    insert into public.world_bc (env, kind, ukey, user_id, data)
        values (env0, 'raid', 'raid:' || rid || ':' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint, uid,
            jsonb_build_object('room', rid, 'boss', r.boss, 'cnt', cnt, 'mx', mx, 'n', left(coalesce(nullif(p.name, ''), '勇者'), 20), 'c', cl, 'v', vd))
        on conflict (ukey) do nothing returning id into i;
    update public.raid_rooms set touched_at = now() where id = rid; -- 有在招募：等待房間不會因為 10 分鐘沒動靜被關掉（每次招募最多延長 10 分鐘）
    return jsonb_build_object('ok', i is not null, 'bc', i, 'gap', gp);
end $$;

create or replace function public.raid_set(p_op text, p_slot integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null and p_op is distinct from 'leave' then return g; end if;
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    rid := public._raid_my(uid);
    if rid is null then return case when g is null then public._raid_out(uid, false) else jsonb_build_object('ok', true) end; end if;
    select * into r from public.raid_rooms where id = rid for update;
    if p_op = 'leave' then
        update public.raid_members set live = false, left_at = now() where room = rid and user_id = uid; -- 戰鬥中離開＝放棄這一場（沒有獎勵、不扣次數）
        if r.state = 'open' then perform public._raid_sweep(rid); end if;
    elsif r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'busy');
    elsif p_op in ('ready', 'unready') then
        update public.raid_members set ready = (p_op = 'ready' or uid = r.leader or r.auto) where room = rid and user_id = uid;
    elsif p_op in ('pub', 'priv') and r.leader = uid and not r.auto then
        update public.raid_rooms set pub = (p_op = 'pub'), touched_at = now() where id = rid;
    elsif p_op = 'kick' and r.leader = uid and not r.auto and p_slot is not null then
        update public.raid_members set live = false, left_at = now() where room = rid and slot = p_slot and live and user_id <> uid;
    elsif p_op in ('pay', 'nopay') then
        update public.raid_members set pay = (p_op = 'pay') where room = rid and user_id = uid and live;
    else return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    if g is not null then return jsonb_build_object('ok', true); end if;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_start() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    rid uuid; r public.raid_rooms; cnt integer; m record; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if r.state = 'run' then return public._raid_out(uid, false); end if;
    if r.state <> 'open' or r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    g := public._raid_go(rid);
    if g is not null then return g; end if;
    return public._raid_out(uid, false);
end $$;

create or replace function public.raid_state(p_list boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    return public._raid_out(uid, coalesce(p_list, false));
end $$;

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen',
        'min_v', greatest((g ->> 'min_v')::integer, public._seat_minv(c0)), -- 單一操作權開啟時要求的版本（只提示舊版用戶端更新，不影響結算：見 _seat_minv）
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;

create or replace function public.run_bc(p_run uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
    pr  public.profiles;
    ev  text := public._chat_env();
    d   jsonb;
    i   bigint;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null or p_run is null then return jsonb_build_object('ok', false); end if;
    select * into r from public.runs x where x.id = p_run and x.user_id = uid;
    if not found or r.settled_at is null or r.settled_at < now() - interval '10 minutes' or r.is_test or coalesce(r.outcome, '') not in ('win', 'dead', 'retreat')
       or coalesce(r.env, 'prod') <> ev then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    d := jsonb_build_object('dg', r.dungeon, 'df', r.diff, 'w', r.outcome = 'win', 't', greatest(0, coalesce(r.play_s, 0)), 'c', r.cls);
    if pr.role = 'player' then
        i := public._bc_add(uid, 'run', 'run:' || p_run, d);
    elsif ev = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data) values (ev, 'run', 'run:' || p_run, uid, d || jsonb_build_object('n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;

create or replace function public.run_claim(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    d   jsonb;
    rv  integer;
    r   public.runs;
    res jsonb;
    n   integer := 0;
    ml  integer := 0; -- v1.4.6：放不下、寄到信箱的場次
    son boolean := false; -- 這一站開啟了單一操作權（T-A32）
    sgn bigint := 0;      -- 目前的操作權世代
    mtab text;            -- 這個分頁
    live integer := 0;    -- 別的分頁還在打、這次沒補領的場次
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    son := public._seat_on();
    if son then sgn := coalesce((select ps.gen from public.play_seats ps where ps.user_id = uid), 0); mtab := public._cctx() ->> 'tab'; end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        -- T-A32（單一操作權開啟的站）：別的分頁開的、還沒被取代、15 分鐘內還有動靜、而且是在目前操作權底下開的場次 = 還在打，這次不補領。
        --   被另一台裝置登入取代（開場時的操作權世代比現在舊）、被新場次取代、同一個分頁留下的（重新整理、閃退）、或 15 分鐘沒有動靜的才補領。
        if son and r.sup is null and r.cx is not null and coalesce(r.cx ->> 'tab', '') <> coalesce(mtab, '') and r.sg >= sgn
           and coalesce(r.last_at, r.started_at) > now() - interval '15 minutes' then
            live := live + 1;
            continue;
        end if;
        if r.is_test or jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := case when son then public._run_finish(r.id, d, coalesce((r.prog ->> 'g')::integer, 0), coalesce((r.prog ->> 't')::integer, 0), r.lords >= 1, true, coalesce((r.prog ->> 'k')::integer, 0), null, null) -- 途中回報過的進度（run_drop 的 p_pr），一樣受經過時間的上限
                else public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null) end;
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            perform public._run_obs(uid, r.id, null, res -> 'sum');
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0, 'live', live); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml, 'live', live);
end $$;

create or replace function public.run_drop(p_run uuid, p_src text, p_pots jsonb default null, p_pgot jsonb default null, p_pr jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if exists (select 1 from public.runs where id = p_run and user_id = uid and is_test) then return jsonb_build_object('ok', false, 'reason', 'void'); end if; -- GM 的變身測試場次：不擲掉落（見「變身・絕境覺醒」）
    if p_pots is not null and jsonb_typeof(p_pots) = 'object' then
        update public.runs set pots = public._pots_max(pots, p_pots, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pgot is not null and jsonb_typeof(p_pgot) = 'object' then
        update public.runs set pgot = public._pots_max(pgot, p_pgot, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pr is not null and jsonb_typeof(p_pr) = 'object' then -- T-A32：進度只會變多；數值的上限在結算時（_run_finish 依實際經過時間）
        update public.runs set prog = jsonb_build_object(
                'g', greatest(coalesce((prog ->> 'g')::integer, 0), least(greatest(public._jnum(p_pr -> 'g'), 0), 10000000)::integer),
                't', greatest(coalesce((prog ->> 't')::integer, 0), least(greatest(public._jnum(p_pr -> 't'), 0), 7200)::integer),
                'k', greatest(coalesce((prog ->> 'k')::integer, 0), least(greatest(public._jnum(p_pr -> 'k'), 0), 1000000)::integer)),
            last_at = now()
            where id = p_run and user_id = uid and settled_at is null;
    end if;
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    -- GM 傳奇事件：這一場有等待觸發的事件時順便帶一個記號（沒收到中繼提示的用戶端靠它；不增加請求）
    if jsonb_typeof(res) = 'object' and exists (select 1 from public.legend_events e where e.run = p_run and e.user_id = uid and e.status = 'pending') then res := res || jsonb_build_object('lg', true); end if;
    return res;
end $$;

create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean, p_pots jsonb default null, p_pgot jsonb default null, p_end text default null, p_sg jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    won boolean := coalesce(p_won, false);
    oc  text;
    emg timestamptz;
    g   integer := p_gold;
    kl  integer := p_kills;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）。單一操作權（T-A33）：比目前操作權世代舊的場次＝換過裝置，
        -- 被取代的那一台之後回來補送中斷戰鬥的結算是正常的（新的裝置已經補領過）→ 不記異常
        if not (public._seat_on() and r.sg < public._seat_gen(uid)) then
            perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run));
        end if;
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    if r.is_test then -- GM 的變身測試場次：直接結案，不發戰利品、金幣、經驗，不記遊玩摘要（見「變身・絕境覺醒」）
        update public.runs set settled_at = now(), outcome = 'void' where id = p_run;
        return jsonb_build_object('ok', false, 'reason', 'void');
    end if;
    oc := case when won then 'win' when p_end in ('dead', 'retreat', 'restart') then p_end else 'end' end; -- 結束方式（2026-12-08 起；舊版用戶端不帶 = end）
    -- 通關了但終局王的掉落沒送到伺服器（當下斷線）：時間夠就在這裡補擲，討伐寶箱不會因此消失
    -- 全服重啟後才送來的結算（還沒重新載入的分頁、斷線後補結算）：已記錄的戰利品、金幣與經驗照常發放；
    -- 終局王沒有在重啟前倒下（伺服器沒有紀錄）就不算通關——不補擲終局王掉落、不發通關獎勵
    if won and r.lords = 0 and public._rs_stale() then won := false; oc := 'restart'; end if;
    -- 全服緊急維護前就開始的場次（緊急維護期間沒有結算、恢復後才送來）：只承認伺服器已經記錄的戰利品與終局王，
    -- 用戶端回報的金幣與擊殺數不採用（時間跨過維護期間，無法驗證）、不補擲終局王掉落
    emg := public._ops_emg_at();
    if emg is not null and r.started_at < emg then g := 0; kl := 0; won := r.lords >= 1; oc := 'emg'; end if;
    if won and r.lords = 0 then perform public._run_drop(uid, p_run, 'lord'); end if;
    res := public._run_finish(p_run, d, g, p_t, won, p_first, kl, p_pots, p_pgot);
    update public.saves set data = res -> 'd', rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._play_note(uid, r, oc, coalesce((res -> 'sum' ->> 'secs')::integer, 0), res -> 'sum');
    perform public._run_obs(uid, p_run, p_sg, res -> 'sum'); -- v1.11.0 營運觀察：逐場摘要（寫入失敗不影響結算）
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', res -> 'd', 'sum', res -> 'sum');
end $$;

create or replace function public.run_start(p_dungeon text, p_diff integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    dg  jsonb;
    rid uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('dungeon', p_dungeon) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    -- 重啟前的最後一段時間（game_config 'restart' 的 lock 秒，預設 720 = 一場正常討伐）不再開新副本
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock', 'at', public._rs_lock()); end if;
    dg := c -> 'dg' -> p_dungeon;
    if dg is null or p_diff is null or p_diff < 0 or p_diff >= coalesce((dg ->> 'nd')::integer, 1) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    -- 解鎖檢查（設定 lock = true 時；GM 不受限）：困難以上要有前一個難度的通關紀錄，有 need 的副本要先通關那個副本的普通難度
    if coalesce((c ->> 'lock')::boolean, false) and p.role <> 'gm' then
        if (p_diff > 0 and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff - 1))
           or (dg ? 'need' and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = dg ->> 'need' and f.diff = 0)) then
            return jsonb_build_object('ok', false, 'reason', 'locked');
        end if;
    end if;
    -- 進階職業（二轉）：這份設定要有開放，而且雲端存檔的一轉職業已達等級上限
    if (c -> 'job' -> 'adv' -> p_cls is not null or c -> 'job' -> 'base' -> p_cls is not null)
       and not public._job_can((select s.data from public.saves s where s.user_id = uid), p_cls, c) then
        return jsonb_build_object('ok', false, 'reason', 'cls');
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    -- v1.18.5 T-A25：開場次數上限（10 分鐘 12 場；正式服 60 天的實際最多 4 場）。超過的不開場（這場沒有戰利品）並記錄異常
    if (select count(*) from public.runs x where x.user_id = uid and x.started_at > now() - interval '10 minutes') >= 12 then
        perform public._flag(uid, 'run_rate', 1, public._today(), jsonb_build_object('dg', p_dungeon, 'diff', p_diff));
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    -- v1.18.3：一個帳號同一時間只有一場在進行。開新的一場時，還沒結算的舊場次記下「被取代」的時間（runs.sup）：
    --   舊場次不能再擲掉落（_run_drop 拒絕），結算時的時間上限（金幣、擊殺）只算到被取代為止；已經擲到的戰利品照樣能結算或補領，正常玩家不受影響。
    --   原本同時開很多場、各自累積時間與掉落判定，可以把獎勵成倍放大。
    update public.runs set sup = now() where user_id = uid and settled_at is null and sup is null;
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv, sg, cx) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg),
        coalesce((select ps.gen from public.play_seats ps where ps.user_id = uid), 0), nullif(public._cctx() - 'src' - 'seq', '{}'::jsonb)) returning id into rid; -- sg／cx（T-A32）：開場時的操作權世代與用戶端工作階段，補領時用來分辨「還在打的別的分頁」與「已經結束的場次」 -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public.spec_join(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    nm  text;
    vu  text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select * into r from public.runs where id = p_run;
    if not found or r.settled_at is not null or r.started_at < now() - interval '40 minutes' then return jsonb_build_object('ok', false, 'reason', 'end'); end if;
    if r.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    if exists (select 1 from public.saves s where s.user_id = r.user_id and jsonb_typeof(s.data -> 'set') = 'object' and s.data -> 'set' -> 'spec' = 'false'::jsonb) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    nm := left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = uid), '勇者'), 20);
    -- v1.18.3：觀眾身分 u 不再是帳號編號（觀眾的報到每 2 秒發在公開頻道上，任何人都收得到）：改成這一場專用的代號（同一場同一人固定、不同場不同，推不回帳號）。格式一樣是 36 字
    vu := (md5(public._spec_rs(p_run) || ':viewer:' || uid::text))::uuid::text;
    return jsonb_build_object('ok', true, 'u', vu, 'n', nm, 'k', encode(sha256(convert_to(public._spec_rs(p_run) || '|' || vu || '|' || nm, 'UTF8')), 'hex'));
end $$;

create or replace function public.tf_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    k   text;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    rs  jsonb;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_form is null or not (c -> 'tf' -> 'forms') ? p_form or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經開過場：回傳那一場（只限還沒結算、和這次相同的副本・難度・變身）
    select * into r from public.runs where user_id = uid and tfk = p_key;
    if found then
        if r.settled_at is not null or r.dungeon <> p_dungeon or r.diff <> p_diff or r.tf is distinct from p_form then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'run', r.id, 'sk', public._spec_rs(r.id), 'tf', r.tf, 'dup', true, 'rev', rv, 'data', d);
    end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form and u.env = public._soul_env()) then return jsonb_build_object('ok', false, 'reason', 'tflock'); end if;
    if public._soul_env() = 'beta' then -- Beta 站：只扣測試招魂幡（Beta 測試錢包），背包裡的招魂幡不動
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    else
        res := public._bag_take(d, k, 1);
        if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    end if;
    rs := public.run_start(p_dungeon, p_diff, p_cls);
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs; end if; -- 開場被拒絕（維護、重啟、未解鎖的難度…）：到這裡還沒寫入任何東西
    if res is null then update public.soul_tdia t set sc = t.sc - 1 where t.user_id = uid; else d := res -> 'd'; end if;
    update public.runs set tf = p_form, tfk = p_key where id = (rs ->> 'run')::uuid;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'run', p_form, (c -> 'tf' -> 'forms' -> p_form ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('run', rs -> 'run', 'dg', p_dungeon, 'df', p_diff));
    perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_run|' || p_form, 1));
    return rs || jsonb_build_object('tf', p_form, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
end $$;
revoke execute on function public.run_drop(uuid, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.run_drop(uuid, text, jsonb, jsonb, jsonb) to authenticated;

insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do nothing;
-- 還原（patch-seat-rollback.sql）會把兩站都關掉；再套用時把 Beta 恢復（正式站的開關不動）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"all"'::jsonb) where k = 'seat' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select v as seat from public.game_config where k = 'seat';
commit;
notify pgrst, 'reload schema';
