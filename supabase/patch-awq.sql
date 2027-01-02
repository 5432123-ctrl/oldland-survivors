-- 白、綠、藍裝取消高階強化覺醒（T-AWQ，搭配 ?v=416 之後的頁面）。由 tools/gen-patch-awq.mjs 產生，不要手改。
-- 套用前：Beta 的競技場驗證服務（oldland-pvp@beta）要先換成認得 init.aq 的 pvpcore.js。
-- 只改判定，不動任何存檔、裝備、強化等級與履歷。正式站 minq.prod = 0（維持現況），Beta = 3（只有紫裝以上有覺醒）。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    for r in select * from (values
        ('_awk_code(jsonb,integer)', 'ff5748199bdb2b5512baa4236cbfc834'),
        ('awk_show_ok(jsonb)', '4a1cb55f33e6ee48e8ce2b5e26a95a0a'),
        ('pvp_start(text,text)', 'fbba619eb05796c6a817724481268177')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過，或資料庫不是 ?v=413 的版本）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '白綠藍裝取消覺醒（T-AWQ，只有 Beta）', true);

-- 高階強化覺醒需要的最低品質（2027-01-02：白、綠、藍裝沒有覺醒）：game_config 'awk'.minq = { 站別: 品質 }，沒寫＝0（全部品質都有）。強化等級與紀錄不受影響
create or replace function public._awk_minq() returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce((select case when g.v -> 'minq' ->> public._soul_env() ~ '^[0-5]$' then (g.v -> 'minq' ->> public._soul_env())::integer end from public.game_config g where g.k = 'awk'), 0)
$$;

revoke execute on function public._awk_minq() from public, anon, authenticated;

-- p_t：Beta 試穿等級（0 = 不試穿）
create or replace function public._awk_code(p_d jsonb, p_t integer) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce(max(b.lv * 10 + b.q) filter (where b.lv >= 10 and b.q >= public._awk_minq()), 0) from (
        select case when a.e >= 15 then 15 when a.e >= 12 then 12 when a.e >= 10 then 10 else 0 end lv, a.q from (
            select case when coalesce(p_t, 0) > 0 then p_t else coalesce(case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::integer end, 0) end e,
                   least(greatest(coalesce((public._cfg() -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0), 0), 5) q
            from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) t(kk, x)
            where jsonb_typeof(t.x) = 'object' and exists (select 1 from public.enh_items i where i.k = t.x ->> 'k')) a) b
$$;

-- 核對別人展示的高強化光效：p_q = [[名稱, 代碼, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站的開關關著（off）時一律 false
create or replace function public.awk_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                coalesce((select g.v -> 'on' ->> public._soul_env() from public.game_config g where g.k = 'awk'), 'off') <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^1[025][0-5]$' and right(x ->> 1, 1) >= public._awk_minq()::text
                and x ->> 2 in (public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date),
                                public._awk_tok(public._soul_env(), x ->> 0, (x ->> 1)::integer, (now() at time zone 'utc')::date - 1)), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- 開始一場挑戰。p_name＝對手的角色名稱（要在我現在的對手清單裡）；p_key＝用戶端產生的重送識別碼（8～40 個英數字、底線、減號）。
-- 同一個 p_key 重送（還在進行中）拿回同一場（again: true，不會多扣次數）。次數在這裡扣，之後放棄、斷線、逾時都不會還。
-- 防守方不會被通知、不會被鎖住，他的存檔與正在進行的活動完全不受影響。
-- 回傳 { ok: true, id, seed, init: { v, tmax, bal, a: 我的配置＋rk, d: 對手的配置＋rk }, t0, left, again }
--   或 { ok: false, reason: banned｜restart｜ops｜off｜staff（測試帳號與 GM 在正式站不上榜）｜cv｜bad（參數）｜join（還沒進排行榜：先呼叫 pvp_state）
--        ｜busy（另一場還在進行中，附 id）｜key（這個識別碼用過了）｜slow（開場太頻繁）｜left（今天的次數用完了）｜self｜gone（對手已經不在你的清單裡：重新整理） }
create or replace function public.pvp_start(p_name text, p_key text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    t     public.profiles;
    ev    text := public._soul_env();
    c     jsonb := public._pvp_cfg();
    tmax  integer := public._pvp_num(c, 'tmax', 60, 10, 600)::integer;
    grace integer := public._pvp_num(c, 'grace', 45, 5, 600)::integer;
    dayn  integer := public._pvp_num(c, 'day', 5, 0, 100)::integer;
    me    public.pvp_ladder;
    b     public.pvp_battles;
    used  integer;
    trk   integer;
    sa    jsonb;
    sd    jsonb;
    hx    text;
    ini   jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('pvp', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._pvp_role_ok(ev, p.role) then return jsonb_build_object('ok', false, 'reason', case when public._pvp_see(ev, p.role) then 'staff' else 'off' end); end if;
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> ev)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    if coalesce(p_key, '') !~ '^[A-Za-z0-9_-]{8,40}$' or coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    perform public._pvp_lock(ev);
    perform public._pvp_tick(ev);
    select * into me from public.pvp_ladder l where l.env = ev and l.user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'join'); end if;
    select * into b from public.pvp_battles x where x.atk = uid and x.env = ev and x.st = 'open';
    if found and b.t0 < now() - make_interval(secs => tmax + grace) then perform public._pvp_expire(b.id); b := null; end if;
    used := coalesce((select d.n from public.pvp_day d where d.env = ev and d.user_id = uid and d.day = public._today()), 0);
    if b.id is not null then
        if b.key = p_key then return jsonb_build_object('ok', true, 'again', true, 'id', b.id, 'seed', b.seed, 'init', b.init, 't0', b.t0, 'left', greatest(dayn - used, 0)); end if;
        return jsonb_build_object('ok', false, 'reason', 'busy', 'id', b.id);
    end if;
    if exists (select 1 from public.pvp_battles x where x.atk = uid and x.key = p_key) then return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    -- 開場次數上限（10 分鐘 12 場；每日次數本來就遠低於此，這是設定被調大或出錯時的保險）
    if (select count(*) from public.pvp_battles x where x.atk = uid and x.t0 > now() - interval '10 minutes') >= 12 then
        perform public._flag(uid, 'pvp_rate', 1, public._today(), jsonb_build_object('env', ev));
        return jsonb_build_object('ok', false, 'reason', 'slow');
    end if;
    if used >= dayn then return jsonb_build_object('ok', false, 'reason', 'left'); end if;
    select * into t from public.profiles q where lower(q.name) = lower(p_name);
    if not found or t.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if t.id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    select g.t_rk into trk from public._pvp_targets(ev, uid) g where g.t_uid = t.id;
    if trk is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    sa := public._pvp_snap(uid, ev) || jsonb_build_object('rk', me.rk);
    sd := public._pvp_snap(t.id, ev) || jsonb_build_object('rk', trk);
    hx := replace(gen_random_uuid()::text, '-', '');
    ini := jsonb_build_object('v', 1, 'tmax', tmax, 'bal', case when jsonb_typeof(c -> 'bal') = 'object' then c -> 'bal' else '{}'::jsonb end, 'a', sa, 'd', sd);
    -- 魂魄附體（PLAN-011，2026-12-24 Beta）：'tf'.pvp 對這一站、這位挑戰者開放時，開場資料多帶 sc（'tf'.pvpc）。戰鬥核心只在有 sc 時讓雙方的出征魂魄附體；競技場不消耗招魂幡
    if public._tf_on(p.role) and coalesce(public._aw_on(p.role, jsonb_build_object('on', (select gc.v -> 'pvp' from public.game_config gc where gc.k = 'tf'))), false) then
        ini := ini || jsonb_build_object('sc', coalesce((select case when jsonb_typeof(gc.v -> 'pvpc') = 'object' then gc.v -> 'pvpc' end from public.game_config gc where gc.k = 'tf'), '{"r":{"3":0.15,"4":0.23},"reso":2,"resoT":4}'::jsonb));
    end if;
    -- 高階強化覺醒的最低品質（2027-01-02）：這一站有設定時，開場資料多帶 aq；戰鬥核心只在有 aq 時依品質排除
    if public._awk_minq() > 0 then ini := ini || jsonb_build_object('aq', public._awk_minq()); end if;
    insert into public.pvp_battles (env, atk, def, an, dn, ac, dc, alv, dlv, ark, drk, seed, init, key, cv, sg)
        values (ev, uid, t.id, sa ->> 'n', sd ->> 'n', sa ->> 'c', sd ->> 'c', (sa ->> 'lv')::integer, (sd ->> 'lv')::integer, me.rk, trk,
            ('x' || substr(hx, 21, 12) || substr(hx, 1, 1))::bit(52)::bigint + 1, -- 1～2^52 的亂數（JavaScript 的整數範圍內）
            ini, p_key, coalesce((public._client() ->> 'v')::integer, 0), public._seat_gen(uid))
        returning * into b;
    insert into public.pvp_day as d (env, user_id, day, n) values (ev, uid, public._today(), 1) on conflict (env, user_id, day) do update set n = d.n + 1;
    insert into public.pvp_wk as k (env, user_id, wk, n) values (ev, uid, public._raid_wk(), 1) on conflict (env, user_id, wk) do update set n = k.n + 1;
    perform public._pvp_econ(ev, p.role, jsonb_build_object('pvp_start', 1));
    return jsonb_build_object('ok', true, 'again', false, 'id', b.id, 'seed', b.seed, 'init', b.init, 't0', b.t0, 'left', greatest(dayn - used - 1, 0));
end $$;

update public.game_config set v = jsonb_set(v, '{minq}', '{"prod": 0, "beta": 3}'), updated_at = now() where k = 'awk';
commit;
select 'ok' as patch, v as awk, md5((select string_agg(p.prosrc, '' order by p.proname) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_awk_minq', '_awk_code', 'awk_show_ok', 'pvp_start'))) as src from public.game_config where k = 'awk';
