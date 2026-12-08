-- OLDLAND Survivors 資料庫更新：變身・絕境覺醒。由 tools/gen-patch-awaken.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 awaken_state／awaken_log 資料表、runs.is_test 欄位（預設 false）、game_config 'awaken'（正式站 off、Beta 只開放測試玩家）、
-- awaken_roll（出征時的資格）、awaken_claim（觸發登記＋全服廣播）、awaken_test（GM＋Beta 的測試場次）、awaken_live（千里魔鏡核對）。
-- run_drop／run_settle／run_claim 各加一個判斷：GM 的測試場次（is_test）不擲掉落、不結算、不補領；一般場次的行為完全不變。
-- 不改任何存檔、信件、場次或既有設定；正式站在經營者開放前完全不受影響（舊版用戶端不會呼叫這些函式）。
-- 回退：執行 supabase/patch-awaken-rollback.sql。
begin;
-- ───────────────────────── 變身・絕境覺醒（2026-12-08） ─────────────────────────
-- 戰鬥在用戶端進行，所以伺服器不宣稱「確認玩家真的瀕死」——這一段保證的是伺服器真的管得到的事：
--   * 資格：這一場有沒有覺醒的資格由 awaken_roll 在出征時決定（機率、每個帳號多久才擲一次、個人冷卻、每日全服上限都在這裡），
--     玩家在戰場上做什麼（關自動喝藥、壓低生命、反覆受傷）都不會提高機率；反覆進場／撤退／重登也只有每 gap 秒一次的擲骰。
--   * 廣播：全服廣播只在 awaken_claim 寫入（world_bc），一場最多一則（ukey 唯一）；沒有資格的場次、已結算的場次、開場後真實時間還沒到 min 秒的請求一律拒絕。
--     用戶端自己發不出廣播，也偽造不了別人的覺醒。
--   * 收益：變身不改掉落（次數與時間上限照 _run_drop）、金幣（結算上限照 _run_finish）、JOB 經驗的任何規則。
--   * GM 測試（awaken_test）：只有 GM、只在 Beta 站；這一場標成測試場次（runs.is_test）並清空已記錄的戰利品，之後 run_drop／run_settle／run_claim 都不發任何東西。
-- 管不到的事（如實記錄）：改過的用戶端可以提早知道這一場有資格、可以在沒有瀕死時觸發、可以在自己的畫面上假裝變身——和既有的用戶端戰鬥作弊同一層級；
--   它拿不到更多掉落與金幣（上限同上），也得不到伺服器的廣播與千里魔鏡的傳奇標記（那兩樣只認這裡的紀錄）。
-- 設定 game_config 'awaken'：on = 各站開放對象（off｜tester｜all）、p = 每次擲骰的機率、gap = 同一帳號兩次擲骰的最短間隔秒、cd = 覺醒後的個人冷卻秒、
--   min = 開場後幾秒內不會觸發、day = 每站每天（台灣時間）最多幾次覺醒、need = 帳號至少要有幾場已結算的場次（擋大量新帳號洗機率）、form = 變身、secs = 持續秒數（顯示與核對用）。
alter table public.runs add column if not exists is_test boolean not null default false; -- GM 的變身測試場次：不擲掉落、不結算、不補領
create table if not exists public.awaken_state (
    user_id   uuid primary key references auth.users (id) on delete cascade,
    rolled_at timestamptz,   -- 上一次擲骰
    last_at   timestamptz    -- 上一次真的覺醒
);
create table if not exists public.awaken_log (
    run        uuid primary key,
    user_id    uuid not null,
    env        text not null,
    kind       text not null,          -- fate 絕境覺醒｜test GM 測試
    form       text not null,
    granted_at timestamptz not null default now(),
    claimed_at timestamptz,            -- 觸發（廣播）的時間；null = 有資格但還沒觸發
    t          integer                 -- 用戶端回報的戰鬥秒數（只是紀錄）
);
create index if not exists awaken_log_claimed on public.awaken_log (claimed_at);
alter table public.awaken_state enable row level security;
alter table public.awaken_log enable row level security;
revoke all on public.awaken_state, public.awaken_log from anon, authenticated;
insert into public.game_config (k, v) values ('awaken', '{"on":{"prod":"off","beta":"tester"},"p":0.01,"gap":600,"cd":604800,"min":40,"day":5,"need":3,"form":"dk","secs":90}'::jsonb) on conflict (k) do nothing;

create or replace function public._aw_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'awaken'), '{}'::jsonb)
$$;
create or replace function public._aw_on(p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    with c as (select coalesce(case when jsonb_typeof(p_c -> 'on') = 'object' then p_c -> 'on' ->> (public._client() ->> 'ch') else p_c ->> 'on' end, 'off') as o)
    select coalesce(c.o = 'all' or (c.o = 'tester' and p_role in ('tester', 'gm')), false) from c
$$;
-- 這一站今天（台灣時間）已經有幾次覺醒
create or replace function public._aw_today(p_env text) returns integer
language sql stable security definer set search_path = '' as $$
    select count(*)::integer from public.awaken_log l
    where l.kind = 'fate' and l.env = p_env and l.claimed_at is not null and (l.claimed_at at time zone 'Asia/Taipei')::date = (now() at time zone 'Asia/Taipei')::date
$$;

-- 出征後呼叫一次：這一場有沒有覺醒的資格。回傳 { ok: true, aw: { f 變身, min 秒 } | null } 或 { ok: false, reason: banned | off | norun }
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

-- 觸發的當下登記並寫全服廣播。回傳 { ok: true, bc: 廣播編號 | null } 或 { ok: false, reason: banned | off | none | late | early | cap }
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

-- GM 測試：只有 GM、只在 Beta 站。把進行中的這一場標成測試場次並清空已記錄的戰利品（之後不擲掉落、不結算、不補領），再回傳要測試的變身。
-- 回傳 { ok: true, f, bc } 或 { ok: false, reason: role | env | norun }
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

-- 千里魔鏡核對用：這一站目前還在變身時間內（觸發後 secs＋45 秒內、場次還沒結算）的場次。回傳 { rows: [{ r 場次, f 變身, left 秒 }] }
create or replace function public.awaken_live() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('r', x.run::text, 'f', x.form, 'left', x.lf)) from (
        select l.run, l.form, (coalesce((public._aw_cfg() ->> 'secs')::integer, 90) + 45 - floor(extract(epoch from now() - l.claimed_at)))::integer as lf
        from public.awaken_log l join public.runs r on r.id = l.run
        where auth.uid() is not null and l.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null
          and l.claimed_at > now() - make_interval(secs => coalesce((public._aw_cfg() ->> 'secs')::integer, 90) + 45)
        order by l.claimed_at desc limit 20) x), '[]'::jsonb))
$$;

revoke execute on function public._aw_cfg(), public._aw_on(text, jsonb), public._aw_today(text), public.awaken_roll(uuid), public.awaken_claim(uuid, integer), public.awaken_test(uuid), public.awaken_live() from public, anon, authenticated;
grant execute on function public.awaken_roll(uuid), public.awaken_claim(uuid, integer), public.awaken_test(uuid), public.awaken_live() to authenticated;

create or replace function public.run_drop(p_run uuid, p_src text, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if exists (select 1 from public.runs where id = p_run and user_id = uid and is_test) then return jsonb_build_object('ok', false, 'reason', 'void'); end if; -- GM 的變身測試場次：不擲掉落（見「變身・絕境覺醒」）
    if p_pots is not null and jsonb_typeof(p_pots) = 'object' then
        update public.runs set pots = public._pots_max(pots, p_pots, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pgot is not null and jsonb_typeof(p_pgot) = 'object' then
        update public.runs set pgot = public._pots_max(pgot, p_pgot, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    return res;
end $$;

create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean, p_pots jsonb default null, p_pgot jsonb default null, p_end text default null) returns jsonb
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
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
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
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', res -> 'd', 'sum', res -> 'sum');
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if r.is_test or jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null);
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml);
end $$;
commit;
