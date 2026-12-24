-- 復原 patch-soulwbpvp.sql（魂魄附體不再進世界 BOSS 與競技場）。wb_joins.soul 欄位留著（不影響任何東西）；已經扣掉的招魂幡不退。
--   Beta 競技場的最低用戶端版本（'pvp'.cv.beta）不往回調：新版頁面沒有 sc 時和舊版相同。
begin;
update public.game_config set v = v - 'wb' - 'pvp' - 'pvpc' where k = 'tf';
drop function if exists public.wb_join_soul(text, integer);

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
commit;
