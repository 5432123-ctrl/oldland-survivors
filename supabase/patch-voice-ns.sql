-- 語音房名的環境前綴（2026-12-16，三套環境）：所有組 LiveKit 房名的地方改用 _voice_lk(站, 房)。
--   game_config.voice.ns 沒設定（內測服）＝房名不變；公開測試服設 'pub'（本檔最後），房名變成 pub-prod-tavern，和內測服的 prod-tavern 分開，
--   公開測試服 GM 的關房、踢人也只會打到自己的房間。可重複執行；兩個專案都套用。套用前確認 SQL Editor 網址的專案代號。

create or replace function public._voice_lk(p_env text, p_room text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce((select (gc.v ->> 'ns') || '-' from public.game_config gc where gc.k = 'voice' and (gc.v ->> 'ns') ~ '^[a-z0-9]{1,8}$'), '') || p_env || '-' || p_room
$$;

create or replace function public._voice_api(p_fn text, p_lkroom text, p_body jsonb) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    k   text[] := public._voice_key();
    c   jsonb := public._voice_cfg();
    t   bigint := floor(extract(epoch from now()));
    tok text;
    rid bigint;
    -- 每種呼叫只給需要的權限：查名單／移出某人 = 只管這一個房間（roomAdmin + room）；關房 = roomCreate（LiveKit 規定）。有效 60 秒
    g   jsonb := case p_fn when 'ListParticipants' then jsonb_build_object('room', p_lkroom, 'roomAdmin', true)
                           when 'RemoveParticipant' then jsonb_build_object('room', p_lkroom, 'roomAdmin', true)
                           when 'DeleteRoom' then jsonb_build_object('roomCreate', true) end;
begin
    if k is null or g is null or coalesce(p_lkroom, '') !~ '^([a-z0-9]{1,8}-)?(prod|beta)-[a-z0-9]{1,16}$' or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    tok := public._jwt_hs256(jsonb_build_object('iss', k[1], 'sub', 'oldland-db', 'nbf', t - 10, 'exp', t + 60, 'video', g), k[2]);
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 4000)' into rid
        using coalesce(c ->> 'api', 'https://voice.oldland.tw') || '/twirp/livekit.RoomService/' || p_fn, p_body,
              jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || tok);
    return rid;
end $$;

create or replace function public._voice_kick(p_uid uuid) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    v  text := (select i.vid from public.voice_ids i where i.user_id = p_uid);
    rk text;
    ev text;
    n  integer := 0;
begin
    if v is null then return 0; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(public._voice_cfg() -> 'rooms', '{}'::jsonb)) loop
            if public._voice_api('RemoveParticipant', public._voice_lk(ev, rk), jsonb_build_object('room', public._voice_lk(ev, rk), 'identity', v)) is not null then n := n + 1; end if;
        end loop;
    end loop;
    return n;
end $$;

create or replace function public._voice_sync(p_env text, p_room text, p_age numeric) returns public.voice_rooms
language plpgsql volatile security definer set search_path = '' as $$
declare
    r    public.voice_rooms;
    lk   text := public._voice_lk(p_env, p_room);
    code integer;
    body text;
    tout boolean;
    emsg text;
    got  integer := 0;
    j    jsonb;
    x    jsonb;
    xps  jsonb := '[]'::jsonb;
    xv   text;
    u    uuid;
    rl   text;
    mic  integer;
    rid  bigint;
begin
    insert into public.voice_rooms (env, room) values (p_env, p_room) on conflict (env, room) do nothing;
    select * into r from public.voice_rooms vr where vr.env = p_env and vr.room = p_room for update skip locked;
    if not found then select * into r from public.voice_rooms vr where vr.env = p_env and vr.room = p_room; return r; end if;
    if r.rq is not null then
        begin
            execute 'select status_code, content, timed_out, error_msg from net._http_response where id = $1' into code, body, tout, emsg using r.rq;
            get diagnostics got = row_count;
        exception when others then got := 0;
        end;
        if got > 0 then
            begin execute 'delete from net._http_response where id = $1' using r.rq; exception when others then null; end; -- 名單讀完就刪，不在 pg_net 留 6 小時
            if code = 200 then
                begin j := body::jsonb; exception when others then j := null; end;
                for x in select t.p from jsonb_array_elements(case when jsonb_typeof(j -> 'participants') = 'array' then j -> 'participants' else '[]'::jsonb end) t(p) loop
                    xv := left(coalesce(x ->> 'identity', ''), 40);
                    u := null; rl := null;
                    select i.user_id, p.role into u, rl from public.voice_ids i left join public.profiles p on p.id = i.user_id where i.vid = xv;
                    if u is not null and (coalesce((select p.banned from public.profiles p where p.id = u), false) or public._voice_ban(u) is not null) then
                        perform public._voice_api('RemoveParticipant', lk, jsonb_build_object('room', lk, 'identity', xv));
                        continue;
                    end if;
                    mic := case when exists (select 1 from jsonb_array_elements(case when jsonb_typeof(x -> 'tracks') = 'array' then x -> 'tracks' else '[]'::jsonb end) tr(t)
                        where (upper(coalesce(tr.t ->> 'source', '')) = 'MICROPHONE' or upper(coalesce(tr.t ->> 'type', '')) = 'AUDIO')
                          and coalesce(tr.t ->> 'muted', 'false') <> 'true') then 1 else 0 end;
                    xps := xps || jsonb_build_array(jsonb_build_array(xv, left(coalesce(x ->> 'name', ''), 20), case when rl = 'gm' then 1 else 0 end, mic));
                end loop;
                update public.voice_rooms vr set n = jsonb_array_length(xps), ps = xps, at = now(), rq = null, rq_at = null, err = null where vr.env = p_env and vr.room = p_room returning * into r;
            elsif code = 404 or coalesce(body, '') ~* 'not_found|does not exist' then -- 房間還沒有人進去過（或沒人之後被關掉了）
                update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null, err = null where vr.env = p_env and vr.room = p_room returning * into r;
            else
                update public.voice_rooms vr set rq = null, rq_at = now(), err = left(coalesce(code::text, '') || ' ' || coalesce(case when tout then 'timeout' end, emsg, body, ''), 200)
                    where vr.env = p_env and vr.room = p_room returning * into r;
            end if;
        end if;
    end if;
    -- 送新的查詢：快取舊了，而且 ① 沒有等待中的請求（或等超過 8 秒）② 上一次失敗的話隔 30 秒再試（語音伺服器異常時不會一直打）
    if (r.at is null or r.at < now() - make_interval(secs => greatest(p_age, 1)))
       and (case when r.rq is not null then r.rq_at < now() - interval '8 seconds'
                 when r.err is not null then r.rq_at is null or r.rq_at < now() - interval '30 seconds'
                 else true end) then
        rid := public._voice_api('ListParticipants', lk, jsonb_build_object('room', lk));
        if rid is not null then update public.voice_rooms vr set rq = rid, rq_at = now() where vr.env = p_env and vr.room = p_room returning * into r; end if;
    end if;
    return r;
end $$;

create or replace function public.voice_token(p_room text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._voice_cfg();
    ve   text := public._voice_env();
    rc   jsonb;
    k    text[];
    v    public.voice_ids;
    vr   public.voice_rooms;
    b    timestamptz;
    rl   jsonb;
    t    bigint := floor(extract(epoch from now()));
    ttl  integer;
    lk   text;
    mx   integer;
    tok  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('voice', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    rc := case when coalesce(p_room, '') ~ '^[a-z0-9]{1,16}$' then c -> 'rooms' -> p_room end;
    if rc is null or not public._voice_can(uid, p_room, rc) then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    b := public._voice_ban(uid);
    if b is not null then return jsonb_build_object('ok', false, 'reason', 'vban', 'until', case when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end); end if;
    k := public._voice_key();
    if k is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    perform pg_advisory_xact_lock(hashtextextended('voice:' || uid::text, 0)); -- 同一個帳號同時要兩次時排隊，限速才準
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select * into v from public.voice_ids i where i.user_id = uid for update;
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[3, 40]'::jsonb end;
    if v.last_tok > now() - make_interval(secs => (rl ->> 0)::numeric) then
        return jsonb_build_object('ok', false, 'reason', 'slow', 'sec', greatest(1, ceil(extract(epoch from (v.last_tok + make_interval(secs => (rl ->> 0)::numeric) - now()))))::integer);
    end if;
    if v.hr_at > now() - interval '1 hour' and v.hr_n >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    lk := public._voice_lk(ve, p_room);
    mx := coalesce((rc ->> 'max')::integer, 20);
    -- 客滿（30 秒內的快取；自己已經在裡面＝重新連線，不算）。LiveKit 本身也會依房間上限拒絕
    select * into vr from public.voice_rooms x where x.env = ve and x.room = p_room;
    if found and vr.at > now() - interval '30 seconds' and vr.n >= mx and not exists (select 1 from jsonb_array_elements(vr.ps) e(q) where e.q ->> 0 = v.vid) then
        return jsonb_build_object('ok', false, 'reason', 'full', 'max', mx);
    end if;
    ttl := greatest(60, least(coalesce((c ->> 'ttl')::integer, 600), 3600));
    tok := public._jwt_hs256(jsonb_build_object(
        'iss', k[1], 'sub', v.vid, 'jti', v.vid || '-' || t, 'name', p.name, 'nbf', t - 10, 'exp', t + ttl,
        'metadata', jsonb_build_object('g', case when p.role = 'gm' then 1 else 0 end)::text,
        'video', jsonb_build_object('room', lk, 'roomJoin', true, 'canPublish', true, 'canSubscribe', true, 'canPublishData', false,
            'canPublishSources', jsonb_build_array('microphone'), 'canUpdateOwnMetadata', false)), k[2]);
    update public.voice_ids i set n_tok = i.n_tok + 1, last_tok = now(), room = lk,
        hr_at = case when i.hr_at > now() - interval '1 hour' then i.hr_at else now() end,
        hr_n = case when i.hr_at > now() - interval '1 hour' then i.hr_n + 1 else 1 end
        where i.user_id = uid;
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'token', tok, 'room', lk, 'vid', v.vid, 'name', p.name, 'ttl', ttl);
end $$;

create or replace function public.gm_voice_close(p_env text, p_room text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare rid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env is null or p_env not in ('prod', 'beta') or coalesce(p_room, '') !~ '^[a-z0-9]{1,16}$' or nullif(btrim(coalesce(p_reason, '')), '') is null or char_length(p_reason) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    rid := public._voice_api('DeleteRoom', public._voice_lk(p_env, p_room), jsonb_build_object('room', public._voice_lk(p_env, p_room)));
    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = p_env and vr.room = p_room;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_close', null, jsonb_build_object('env', p_env, 'room', p_room, 'reason', btrim(p_reason), 'sent', rid is not null));
    return jsonb_build_object('ok', rid is not null, 'reason', case when rid is null then 'nokey' end);
end $$;

create or replace function public.gm_ops_set(p_site text, p_mode text, p_pause jsonb, p_msg text, p_reason text, p_check jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    o     jsonb;
    o0    jsonb;
    sites text[];
    s     text;
    ps    jsonb := '[]'::jsonb;
    pa    jsonb;
    x     text;
    leave boolean := false;
    enter boolean := false;
    nw    jsonb;
    sf    integer;
    eid   bigint;
    kd    text;
    sh    jsonb := '{}'::jsonb;
    vc    jsonb := '[]'::jsonb;
    rk    text;
    dgs   jsonb := coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_site not in ('prod', 'beta', 'all') or p_mode is null or p_mode not in ('normal', 'emergency') or char_length(coalesce(p_msg, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    if p_pause is not null and jsonb_typeof(p_pause) <> 'array' then return jsonb_build_object('ok', false, 'reason', 'pause'); end if;
    for x in select distinct t.v from jsonb_array_elements_text(coalesce(p_pause, '[]'::jsonb)) t(v) order by 1 loop
        if not (x in ('dungeon', 'raid', 'market', 'enhance', 'shop', 'mail', 'soul', 'wh', 'job', 'voice', 'chat') or (x like 'dg:%' and dgs ? substr(x, 4))) then return jsonb_build_object('ok', false, 'reason', 'pause', 'k', x); end if;
        ps := ps || to_jsonb(x);
    end loop;
    sites := case p_site when 'all' then array['prod', 'beta'] else array[p_site] end;
    perform pg_advisory_xact_lock(7742001); -- 等進行中的受管制請求（共用鎖）都完成；切換之後的請求都用新的狀態判斷
    select gc.v into o from public.game_config gc where gc.k = 'ops' for update;
    o := coalesce(o, '{}'::jsonb); o0 := o;
    foreach s in array sites loop
        if coalesce(o -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then leave := true; end if;
        if coalesce(o -> s ->> 'mode', 'normal') <> 'emergency' and p_mode = 'emergency' then enter := true; end if;
    end loop;
    if leave and not (coalesce((p_check ->> 'cause')::boolean, false) and coalesce((p_check ->> 'consistency')::boolean, false)
                      and coalesce((p_check ->> 'versions')::boolean, false) and coalesce((p_check ->> 'settle')::boolean, false)) then
        return jsonb_build_object('ok', false, 'reason', 'check');
    end if;
    if leave then select count(*) into sf from public._asset_check() a where a.sev >= 3; end if;
    foreach s in array sites loop
        -- 每項暫停的開始時間：原本就暫停的保留原來的時間，新暫停的記現在
        pa := coalesce((select jsonb_object_agg(t.v, coalesce(o -> s -> 'pause_at' -> t.v, to_jsonb(now()))) from jsonb_array_elements_text(ps) t(v)), '{}'::jsonb);
        nw := jsonb_build_object('mode', p_mode, 'pause', ps, 'pause_at', pa, 'msg', btrim(coalesce(p_msg, '')), 'by', uid, 'at', now(), 'reason', btrim(p_reason));
        if p_mode = 'emergency' then
            nw := nw || jsonb_build_object('since', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'since' end, to_jsonb(now())),
                                           'emg_at', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'emg_at' end, to_jsonb(now())));
        elsif o -> s ? 'emg_at' then nw := nw || jsonb_build_object('emg_at', o -> s -> 'emg_at');
        end if;
        o := jsonb_set(o, array[s], nw, true);
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = o, updated_at = now() where k = 'ops';
    -- 恢復：補回被擋住的時間（設定已經更新，_ops_shift 看得到「現在還有沒有其他原因擋著」）
    foreach s in array sites loop
        if coalesce(o0 -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then
            sh := sh || jsonb_build_object(s || ':emg', public._ops_shift(s, (o0 -> s ->> 'since')::timestamptz, array['mail', 'market']));
        end if;
        foreach x in array array['mail', 'market'] loop
            if jsonb_typeof(o0 -> s -> 'pause') = 'array' and (o0 -> s -> 'pause') ? x and not ps ? x then
                sh := sh || jsonb_build_object(s || ':' || x, public._ops_shift(s, coalesce((o0 -> s -> 'pause_at' ->> x)::timestamptz, (o0 -> s ->> 'at')::timestamptz), array[x]));
            end if;
        end loop;
        -- 語音：開始暫停或進入緊急維護時關掉房間（正式站的狀態也擋 Beta 的請求，所以兩站的房間都關）
        if (ps ? 'voice' and not coalesce((o0 -> s -> 'pause') ? 'voice', false)) or (p_mode = 'emergency' and coalesce(o0 -> s ->> 'mode', 'normal') <> 'emergency') then
            for x in select unnest(case when s = 'prod' then array['prod', 'beta'] else array['beta'] end) loop
                for rk in select jsonb_object_keys(coalesce(public._voice_cfg() -> 'rooms', '{}'::jsonb)) loop
                    vc := vc || to_jsonb(public._voice_lk(x, rk) || ':' || coalesce(public._voice_api('DeleteRoom', public._voice_lk(x, rk), jsonb_build_object('room', public._voice_lk(x, rk)))::text, 'nokey'));
                    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = x and vr.room = rk;
                end loop;
            end loop;
        end if;
    end loop;
    kd := case when enter then 'emergency' when leave then 'resume' else 'pause' end;
    eid := public._event(kd, case kd when 'emergency' then 4 when 'resume' then 2 else 3 end,
        case kd when 'emergency' then '全服緊急維護' when 'resume' then '解除全服緊急維護' else case when jsonb_array_length(ps) > 0 then '局部功能暫停：' || (select string_agg(t.v, '、') from jsonb_array_elements_text(ps) t(v)) else '局部功能恢復' end end
            || '（' || case p_site when 'all' then '正式＋Beta' when 'prod' then '正式站' else 'Beta' end || '）',
        jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'msg', p_msg, 'reason', btrim(p_reason), 'before', (select jsonb_object_agg(t, o0 -> t) from unnest(sites) t), 'check', p_check, 'safety_high', sf,
            'open_runs', (select count(*) from public.runs r where r.settled_at is null and r.started_at > now() - interval '2 hours'), 'shift', sh, 'voice', vc),
        null, case kd when 'resume' then 'digest' else 'urgent' end, p_site, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'ops_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'reason', btrim(p_reason), 'event', eid, 'check', p_check, 'shift', sh, 'voice', vc));
    return jsonb_build_object('ok', true, 'ops', o, 'event', eid, 'safety', sf, 'shift', sh);
end $$;

revoke execute on function public._voice_lk(text, text) from public, anon, authenticated;

-- 公開測試服才設前綴：用 game_config.site = 'single'（只有公開測試服有）判斷，內測服不會被設定
update public.game_config set v = jsonb_set(v, '{ns}', '"pub"'), updated_at = now()
    where k = 'voice' and (v ->> 'ns') is distinct from 'pub'
      and exists (select 1 from public.game_config s where s.k = 'site' and s.v #>> '{}' = 'single');

select public._voice_lk('prod', 'tavern') prod_room, public._voice_lk('beta', 'tavern') beta_room,
       (select count(*) from pg_proc where proname in ('_voice_kick', '_voice_sync', 'voice_token', 'gm_voice_close') and prosrc like '%_voice_lk%') fn_ok,
       has_function_privilege('authenticated', 'public._voice_lk(text, text)', 'execute') auth_can_exec;
