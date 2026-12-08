-- OLDLAND Survivors 資料庫更新：GM 傳奇事件。由 tools/gen-patch-legend.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 legend_events 資料表、runs.env 欄位（之後開始的場次記錄站別）、game_config 'awaken' 加上 gm 開關（正式站 off、Beta on）、
-- gm_legend_list／gm_legend_set／gm_legend_cancel（只有 GM）、legend_take／legend_fire（玩家端：只認自己的場次與伺服器上已有的事件）。
-- run_start 多寫一欄 env；run_drop 的回傳在有待觸發事件時多一個 lg 記號；awaken_claim 一場最多一次傳奇變身；awaken_live 併入指定事件。
-- 不改任何存檔、信件、既有場次或其他設定；正式站在經營者開放前完全不受影響。回退：執行 supabase/patch-legend-rollback.sql。
begin;
-- ───────────────────────── GM 傳奇事件（2026-12-08） ─────────────────────────
-- 正式的營運活動工具：GM 指定一位正在副本裡的玩家（任何帳號：Google、訪客、測試玩家都可以，不必是測試帳號）突然獲得傳奇變身。
--   * 兩種方式：now = 立刻變身；fate = 這一場下一次符合絕境條件（真的要倒下的那一擊）時變身。指定只在那一場有效，場次結束就失效。
--   * 玩家的場次完全照常：不改 runs 的任何欄位，掉落、金幣、強化石、JOB 經驗、討伐寶箱、通關與首次通關獎勵、戰績全部照原本的規則結算，
--     變身前已經拿到的戰利品也原樣保留。變身讓戰鬥變快而間接增加的收益是經營者允許的活動效果（掉落次數與金幣仍受原本的伺服器上限約束）。
--   * 不受自然覺醒的機率、個人冷卻與每日上限限制；但一場最多一次傳奇變身：同一場已經有（未取消的）指定、或已經自然覺醒過，就不能再指定；
--     指定事件觸發過的場次，自然覺醒也不會再登記。持續時間 30～180 秒，由伺服器限制，不能延長或疊加。
--   * 權限：gm_legend_* 只有 GM（is_gm）能呼叫，而且這一站要開放（game_config 'awaken' 的 gm：{ 站別: on | off }，正式站預設 off）。
--     玩家端只有兩個函式：legend_take（讀自己這一場的待觸發事件）與 legend_fire（變身的當下登記），都只認自己的場次、伺服器上已有的待觸發事件。
--   * 送達：不輪詢、不另開連線。GM 指定後在既有的大廳中繼發一個只有場次前 8 碼的提示，對上的玩家才呼叫 legend_take；
--     沒收到提示的（斷線、訊號差）由下一次 run_drop 的回傳順便帶上 lg 記號。提示可以被任何人偽造，但內容只以伺服器為準，偽造不出事件。
--   * 紀錄：legend_events 一列一個事件（操作者、目標、場次、方式、秒數、是否廣播、建立／送達／觸發／取消時間），和自然覺醒（awaken_log）分開；
--     指定與取消另寫 audit_log。分析收益時用 legend_events.run 對 runs（outcome、play_s、loot）即可。
alter table public.runs add column if not exists env text; -- 這一場是從哪一站開始的（run_start 寫入；舊場次是 null）
create table if not exists public.legend_events (
    id           bigint generated always as identity primary key,
    run          uuid not null,
    user_id      uuid not null,          -- 目標玩家
    actor        uuid not null,          -- 指定的 GM
    env          text not null,
    form         text not null,
    secs         integer not null,
    mode         text not null,          -- now 立刻｜fate 下一次絕境
    bc           boolean not null default true,
    status       text not null default 'pending', -- pending 等待觸發｜fired 已觸發｜cancelled 已取消（場次結束還沒觸發的 pending 在畫面上顯示為「已失效」）
    dungeon      text,
    diff         smallint,
    created_at   timestamptz not null default now(),
    seen_at      timestamptz,            -- 玩家的用戶端讀到的時間
    fired_at     timestamptz,
    cancelled_at timestamptz,
    t            integer                 -- 觸發時用戶端回報的戰鬥秒數（只是紀錄）
);
create unique index if not exists legend_events_run on public.legend_events (run) where status <> 'cancelled';
create index if not exists legend_events_at on public.legend_events (created_at);
alter table public.legend_events enable row level security;
revoke all on public.legend_events from anon, authenticated;
update public.game_config set v = v || '{"gm":{"prod":"off","beta":"on"}}'::jsonb where k = 'awaken' and not (v ? 'gm');

create or replace function public._lg_on() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(public._aw_cfg() -> 'gm' ->> coalesce(public._client() ->> 'ch', 'prod'), 'off') = 'on'
$$;

-- GM：正在出征的玩家（這一站、40 分鐘內開始、還沒結算；每位玩家只列最新的一場）與最近的事件。
-- 回傳 { on, env, runs: [{ run, uid, name, role, cls, jl, dg, df, s 已進行秒數, ev 這一場的事件狀態 }], events: [{ id, run, name, by, mode, secs, bc, st, at, fired, dg, df, t, form }] }
create or replace function public.gm_legend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    c   jsonb := public._cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('on', public._lg_on(), 'env', ch,
        'runs', coalesce((select jsonb_agg(jsonb_build_object('run', x.id, 'uid', x.user_id, 'name', coalesce(x.name, '（未命名）'), 'role', x.role, 'cls', x.cls,
                'jl', coalesce((public._job_lvxp(case when jsonb_typeof(x.data -> 'job') = 'object' then x.data -> 'job' -> x.cls end, c -> 'job') ->> 'lv')::integer, 1),
                'dg', x.dungeon, 'df', x.diff, 's', floor(extract(epoch from now() - x.started_at))::integer, 'ev', x.ev) order by x.started_at desc)
            from (select distinct on (r.user_id) r.id, r.user_id, r.cls, r.dungeon, r.diff, r.started_at, r.settled_at, r.is_test, p.name, p.role, s.data,
                         (select e.status || ':' || e.mode from public.legend_events e where e.run = r.id and e.status <> 'cancelled') as ev
                  from public.runs r join public.profiles p on p.id = r.user_id left join public.saves s on s.user_id = r.user_id
                  where r.env = ch and r.started_at > now() - interval '40 minutes' and not p.banned
                  order by r.user_id, r.started_at desc) x
            where x.settled_at is null and not x.is_test), '[]'::jsonb),
        'events', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'run', y.run, 'name', coalesce(y.name, '（未命名）'), 'by', coalesce(y.byname, 'GM'), 'mode', y.mode, 'secs', y.secs, 'bc', y.bc,
                'st', y.st, 'at', y.created_at, 'fired', y.fired_at, 'dg', y.dungeon, 'df', y.diff, 't', y.t, 'form', y.form) order by y.id desc)
            from (select e.*, p.name, a.name as byname, case when e.status = 'pending' and r.settled_at is not null then 'expired' when e.status = 'pending' and r.id is null then 'expired' else e.status end as st
                  from public.legend_events e left join public.profiles p on p.id = e.user_id left join public.profiles a on a.id = e.actor left join public.runs r on r.id = e.run
                  where e.env = ch order by e.id desc limit 30) y), '[]'::jsonb));
end $$;

-- GM：指定一場。回傳 { ok: true, id } 或 { ok: false, reason: off | norun | form | mode | dup | used | banned }
create or replace function public.gm_legend_set(p_run uuid, p_form text, p_secs integer, p_mode text, p_bc boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    sc  integer := least(greatest(coalesce(p_secs, 90), 30), 180);
    i   bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_form, '') <> 'dk' then return jsonb_build_object('ok', false, 'reason', 'form'); end if;
    if coalesce(p_mode, '') not in ('now', 'fate') then return jsonb_build_object('ok', false, 'reason', 'mode'); end if;
    select * into r from public.runs where id = p_run for update;
    if not found or r.settled_at is not null or r.is_test or r.env is distinct from env then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if exists (select 1 from public.profiles where id = r.user_id and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status <> 'cancelled') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    insert into public.legend_events (run, user_id, actor, env, form, secs, mode, bc, dungeon, diff)
        values (p_run, r.user_id, uid, env, p_form, sc, p_mode, coalesce(p_bc, true), r.dungeon, r.diff) returning id into i;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legend_set', r.user_id, jsonb_build_object('id', i, 'run', p_run, 'form', p_form, 'secs', sc, 'mode', p_mode, 'bc', coalesce(p_bc, true), 'env', env));
    return jsonb_build_object('ok', true, 'id', i);
end $$;

-- GM：取消還沒觸發的指定。回傳 { ok } 或 { ok: false, reason: none }
create or replace function public.gm_legend_cancel(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    e   public.legend_events;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    update public.legend_events set status = 'cancelled', cancelled_at = now() where id = p_id and status = 'pending' returning * into e;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legend_cancel', e.user_id, jsonb_build_object('id', e.id, 'run', e.run));
    return jsonb_build_object('ok', true);
end $$;

-- 玩家：讀自己這一場還在等待觸發的事件（收到中繼提示或 run_drop 的 lg 記號時才呼叫）。回傳 { ok: true, ev: { f, secs, mode } | null }
create or replace function public.legend_take(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    e   public.legend_events;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', true, 'ev', null); end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' and env = coalesce(public._client() ->> 'ch', 'prod');
    if not found or not exists (select 1 from public.runs r where r.id = p_run and r.user_id = uid and r.settled_at is null and not r.is_test) then return jsonb_build_object('ok', true, 'ev', null); end if;
    if e.seen_at is null then update public.legend_events set seen_at = now() where id = e.id; end if;
    return jsonb_build_object('ok', true, 'ev', jsonb_build_object('f', e.form, 'secs', e.secs, 'mode', e.mode));
end $$;

-- 玩家：變身的當下登記（並依指定寫全服廣播）。回傳 { ok: true, bc } 或 { ok: false, reason: none | late | used }
create or replace function public.legend_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    e   public.legend_events;
    bc  bigint;
begin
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
                values (e.env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', e.form, 's', e.secs, 'r', p_run::text))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;

-- 千里魔鏡核對用（取代上面的版本）：自然覺醒＋GM 指定事件，還在變身時間內、場次還沒結算的場次
create or replace function public.awaken_live() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('r', x.run::text, 'f', x.form, 'left', x.lf)) from (
        select l.run, l.form, (z.secs + 45 - floor(extract(epoch from now() - l.claimed_at)))::integer as lf, l.claimed_at as at
        from public.awaken_log l join public.runs r on r.id = l.run, (select coalesce((public._aw_cfg() ->> 'secs')::integer, 90) as secs) z
        where auth.uid() is not null and l.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null
          and l.claimed_at > now() - make_interval(secs => z.secs + 45)
        union all
        select e.run, e.form, (e.secs + 45 - floor(extract(epoch from now() - e.fired_at)))::integer, e.fired_at
        from public.legend_events e join public.runs r on r.id = e.run
        where auth.uid() is not null and e.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null and e.status = 'fired'
          and e.fired_at > now() - make_interval(secs => e.secs + 45)
        order by 4 desc limit 20) x), '[]'::jsonb))
$$;

revoke execute on function public._lg_on(), public.gm_legend_list(), public.gm_legend_set(uuid, text, integer, text, boolean), public.gm_legend_cancel(bigint), public.legend_take(uuid), public.legend_fire(uuid, integer), public.awaken_live() from public, anon, authenticated;
grant execute on function public.gm_legend_list(), public.gm_legend_set(uuid, text, integer, text, boolean), public.gm_legend_cancel(bigint), public.legend_take(uuid), public.legend_fire(uuid, integer), public.awaken_live() to authenticated;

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
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    insert into public.runs (user_id, dungeon, diff, cls, env) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod')) returning id into rid; -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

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
    -- GM 傳奇事件：這一場有等待觸發的事件時順便帶一個記號（沒收到中繼提示的用戶端靠它；不增加請求）
    if jsonb_typeof(res) = 'object' and exists (select 1 from public.legend_events e where e.run = p_run and e.user_id = uid and e.status = 'pending') then res := res || jsonb_build_object('lg', true); end if;
    return res;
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

create or replace function public.awaken_live() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('rows', coalesce((select jsonb_agg(jsonb_build_object('r', x.run::text, 'f', x.form, 'left', x.lf)) from (
        select l.run, l.form, (z.secs + 45 - floor(extract(epoch from now() - l.claimed_at)))::integer as lf, l.claimed_at as at
        from public.awaken_log l join public.runs r on r.id = l.run, (select coalesce((public._aw_cfg() ->> 'secs')::integer, 90) as secs) z
        where auth.uid() is not null and l.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null
          and l.claimed_at > now() - make_interval(secs => z.secs + 45)
        union all
        select e.run, e.form, (e.secs + 45 - floor(extract(epoch from now() - e.fired_at)))::integer, e.fired_at
        from public.legend_events e join public.runs r on r.id = e.run
        where auth.uid() is not null and e.env = coalesce(public._client() ->> 'ch', 'prod') and r.settled_at is null and e.status = 'fired'
          and e.fired_at > now() - make_interval(secs => e.secs + 45)
        order by 4 desc limit 20) x), '[]'::jsonb))
$$;
commit;
