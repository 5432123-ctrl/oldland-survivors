-- 團本結算紀錄與異常標記的資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：raid_members.st 一欄、game_config 'raid' 的 log 門檻、3 個函式（_raid_st／_raid_flags／gm_raid_log）；修改：raid_end（多存一份回報統計，判定與獎勵規則不變）。
-- 可重複執行。還原：patch-raid-log-rollback.sql
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '團本結算紀錄', true);
-- @raidlog-begin
-- ── 團本結算紀錄與異常標記（2026-12-11；收集真人 Beta 測試數據用）
--   紀錄本體就是 raid_rooms（人數、開戰／結束時間、結果）＋ raid_members（每位隊員的回報、是否參與、結算結果）；這裡只多存一欄：
--     raid_members.st ＝ 這位隊員結算時回報的戰鬥統計（用戶端看到的：戰鬥秒數、階段、王剩餘生命、各階段合作機制成功／失敗次數、每位隊員的傷害／合作次數／倒地次數／走位量）。
--   用戶端把它放在 raid_end 的 p_act 陣列裡多帶一個物件（舊版用戶端不帶＝st 是 null），不增加請求。
--   異常標記在查詢時才計算（gm_raid_log），門檻在 game_config 'raid'.log，改門檻不用重寫紀錄。標記只給 GM 看：不處罰、不影響通關判定與獎勵。
alter table public.raid_members add column if not exists st jsonb;
update public.game_config set v = v || '{"log":{"fast":150,"gap":30,"dmg":0.7,"diff":0.25}}'::jsonb where k = 'raid' and not (v ? 'log');
-- 從回報陣列裡取出統計物件（太大或格式不對就不存），順便記下用戶端回報的戰鬥秒數
create or replace function public._raid_st(p_act jsonb, p_t integer) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce((select x from jsonb_array_elements(case when jsonb_typeof(p_act) = 'array' then p_act else '[]'::jsonb end) e(x)
            where jsonb_typeof(x) = 'object' and length(x::text) <= 1500 limit 1), '{}'::jsonb) || jsonb_build_object('ct', least(greatest(coalesce(p_t, 0), 0), 99999))
$$;
-- 一場團本的異常標記（文字陣列；沒有異常＝空陣列）
--   split 有人回報通關、有人回報失敗｜minority 沒有過半數就判定通關｜fast 通關時間低於 log.fast 秒｜nostat 通關者沒有回報統計
--   nomech 回報的三個階段有任何一個合作機制成功 0 次｜lowdmg 回報的全隊傷害不到王生命的 log.dmg｜mismatch 隊員之間回報的全隊傷害差距超過 log.diff
--   timegap 用戶端戰鬥秒數和伺服器經過秒數差超過 log.gap｜abandon 沒有人回報就逾時結束
create or replace function public._raid_flags(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    r    public.raid_rooms;
    lg   jsonb := coalesce(public._raid_cfg() -> 'log', '{}'::jsonb);
    f    text[] := '{}';
    nv   integer; wins integer; fails integer; nost integer; nomech integer; gap integer;
    dmax numeric; dmin numeric; mx numeric; pz numeric;
begin
    select * into r from public.raid_rooms where id = p_room;
    if not found or r.started_at is null then return '[]'::jsonb; end if;
    -- 安全時間（選卡、轉階段）不算戰鬥：取回報通關的隊員裡最大的安全秒數，最多到這隻王的結算緩衝（沒有設定時 60）
    select max(least(greatest((m.st ->> 'pz')::numeric, 0), coalesce((public._raid_cfg() #>> array['boss', r.boss, 'grace'])::numeric, 60))) into pz
      from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pz') = 'number';
    select count(*) filter (where m.left_at is null or m.vote is not null), count(*) filter (where m.vote = 'win'), count(*) filter (where m.vote = 'fail'),
           count(*) filter (where m.vote = 'win' and (m.st is null or not (m.st ? 'pl'))),
           count(*) filter (where m.vote = 'win' and m.st ? 'pl' and (jsonb_typeof(m.st -> 'mc') is distinct from 'array'
               or coalesce((m.st -> 'mc' ->> 0)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 1)::numeric, 0) < 1 or coalesce((m.st -> 'mc' ->> 2)::numeric, 0) < 1)),
           count(*) filter (where m.vote = 'win' and m.st ? 'ct' and abs((m.st ->> 'ct')::numeric - extract(epoch from (m.voted_at - r.started_at))) > coalesce((lg ->> 'gap')::numeric, 30))
      into nv, wins, fails, nost, nomech, gap from public.raid_members m where m.room = p_room;
    select max(t.d), min(t.d), max(t.mx) into dmax, dmin, mx from (
        select (select coalesce(sum(case when jsonb_typeof(e.value -> 0) = 'number' then (e.value ->> 0)::numeric else 0 end), 0) from jsonb_each(m.st -> 'pl') e) as d,
               case when jsonb_typeof(m.st -> 'mx') = 'number' then (m.st ->> 'mx')::numeric end as mx
        from public.raid_members m where m.room = p_room and m.vote = 'win' and jsonb_typeof(m.st -> 'pl') = 'object') t;
    if wins > 0 and fails > 0 then f := array_append(f, 'split'); end if;
    if r.result = 'win' then
        if wins * 2 <= nv then f := array_append(f, 'minority'); end if;
        if extract(epoch from (coalesce(r.first_win, r.ended_at) - r.started_at)) - coalesce(pz, 0) < coalesce((lg ->> 'fast')::numeric, 150) then f := array_append(f, 'fast'); end if;
        if nost > 0 then f := array_append(f, 'nostat'); end if;
        if nomech > 0 then f := array_append(f, 'nomech'); end if;
        if dmax is not null and mx > 0 and dmax < mx * coalesce((lg ->> 'dmg')::numeric, 0.7) then f := array_append(f, 'lowdmg'); end if;
        if dmax > 0 and (dmax - dmin) / dmax > coalesce((lg ->> 'diff')::numeric, 0.25) then f := array_append(f, 'mismatch'); end if;
        if gap > 0 then f := array_append(f, 'timegap'); end if;
    elsif r.result = 'fail' and wins + fails = 0 then f := array_append(f, 'abandon');
    end if;
    return to_jsonb(f);
end $$;
-- GM：團本結算紀錄（新的在前）。p_env＝all｜prod｜beta、p_flag＝true 只看有異常標記的場次
create or replace function public.gm_raid_log(p_env text default 'all', p_limit integer default 50, p_offset integer default 0, p_flag boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('log', public._raid_cfg() -> 'log', 'rows', coalesce((select jsonb_agg(x.j order by x.started_at desc) from (
        select r.started_at, jsonb_build_object('id', r.id, 'env', r.env, 'boss', r.boss, 'n', r.n, 'result', r.result, 'state', r.state, 'at', r.started_at, 'end', r.ended_at,
            'sec', round(extract(epoch from (coalesce(r.first_win, r.ended_at) - r.started_at))), 'flags', fl.f,
            'mem', (select coalesce(jsonb_agg(jsonb_build_object('u', m.user_id, 'name', m.name, 'cls', m.cls, 'slot', m.slot, 'vote', m.vote,
                    'vsec', round(extract(epoch from (m.voted_at - r.started_at))), 'left', m.left_at is not null, 'act', m.act,
                    'res', m.res - 'data' - 'bc', 'st', m.st) order by m.slot), '[]'::jsonb) from public.raid_members m where m.room = r.id)) as j
        from public.raid_rooms r cross join lateral (select public._raid_flags(r.id) as f) fl
        where r.started_at is not null and (coalesce(p_env, 'all') = 'all' or r.env = p_env) and (not coalesce(p_flag, false) or jsonb_array_length(fl.f) > 0)
        order by r.started_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) x), '[]'::jsonb));
end $$;
revoke execute on function public._raid_st(jsonb, integer), public._raid_flags(uuid), public.gm_raid_log(text, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.gm_raid_log(text, integer, integer, boolean) to authenticated;
-- @raidlog-end
-- @raidend-begin
create or replace function public.raid_end(p_room uuid, p_res text, p_t integer, p_act jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._raid_cfg();
    lc   jsonb := public._cfg();
    r    public.raid_rooms;
    m    public.raid_members;
    b    jsonb;
    env0 text := public._raid_env();
    el   numeric;
    nr   integer; wins integer; fails integer; okv integer;
    d    jsonb; rv integer;
    w    public.raid_week;
    fr   integer; ex integer;
    cost numeric := 0; cur text := null; bal numeric;
    dg   jsonb; it text; q integer;
    put  jsonb; mi jsonb := '[]'::jsonb; ml jsonb;
    res  jsonb; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if p_res is null or p_res not in ('win', 'fail') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 房間
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into r from public.raid_rooms where id = p_room and env = env0 for update;
    if not found or r.state = 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into m from public.raid_members where room = p_room and user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if m.res is not null then return m.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid)); end if;
    if m.left_at is not null then return jsonb_build_object('ok', false, 'reason', 'left'); end if;
    b := c -> 'boss' -> r.boss;
    if jsonb_typeof(b) is distinct from 'object' or jsonb_typeof(b -> 'pq') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 設定漏填＝不發
    el := extract(epoch from (now() - r.started_at));
    if p_res = 'win' and el < coalesce((b ->> 'tmin')::numeric, 60) and r.result is null then
        perform public._flag(uid, 'raid_early', 2, p_room::text, jsonb_build_object('el', el));
        return jsonb_build_object('ok', false, 'reason', 'early');
    end if;
    if p_res = 'win' and r.result is null and el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then p_res := 'fail'; end if; -- 超過時限才回報的通關不算
    if m.vote is null then
        update public.raid_members set vote = p_res, voted_at = now(), seen_at = now(),
            act = (select coalesce(jsonb_agg(distinct t.n), '[]'::jsonb) from (select case when jsonb_typeof(x) = 'number' then floor((x #>> '{}')::numeric)::integer end as n
                from jsonb_array_elements(case when jsonb_typeof(p_act) = 'array' then p_act else '[]'::jsonb end) e(x)) t where t.n between 0 and 7),
            st = public._raid_st(p_act, p_t)
            where room = p_room and user_id = uid;
        m.vote := p_res;
    end if;
    select count(*) filter (where x.left_at is null), count(*) filter (where x.vote = 'win'), count(*) filter (where x.vote = 'fail') into nr, wins, fails from public.raid_members x where x.room = p_room and (x.left_at is null or x.vote is not null);
    if r.result is null then
        if wins > 0 and r.first_win is null then r.first_win := now(); update public.raid_rooms set first_win = now() where id = p_room; end if;
        if wins * 2 > nr or (wins > fails and r.first_win < now() - interval '10 seconds') then
            r.result := 'win';
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 1, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if;
        elsif fails * 2 >= nr or el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then r.result := 'fail';
        end if;
        if r.result is not null then update public.raid_rooms set result = r.result, state = 'done', ended_at = now() where id = p_room; end if;
    end if;
    if r.result is null then return jsonb_build_object('ok', true, 'wait', true); end if;
    if r.result = 'fail' then
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- 通關：有沒有實際參與（回報通關的隊員裡，過半數看到這個人有參與；自己那一票也算）
    select count(*) filter (where x.act @> to_jsonb(m.slot::integer)) into okv from public.raid_members x where x.room = p_room and x.vote = 'win';
    if okv * 2 <= wins and wins > 0 then
        res := jsonb_build_object('win', true, 'afk', true, 'items', '[]'::jsonb);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    if env0 = 'prod' and rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    fr := greatest(coalesce((c ->> 'free')::integer, 0), 0);
    ex := least(greatest(coalesce((c ->> 'extra')::integer, 0), 0), coalesce(jsonb_array_length(c -> 'price'), 0));
    insert into public.raid_week (user_id, env, wk) values (uid, env0, public._raid_wk()) on conflict do nothing;
    select * into w from public.raid_week where user_id = uid and env = env0 and wk = public._raid_wk() for update;
    if w.free >= fr then
        if w.paid >= ex then
            res := jsonb_build_object('win', true, 'quota', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cost := (c -> 'price' ->> w.paid)::numeric;
        if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        bal := public._raid_dia(uid);
        if bal < cost then -- 開戰後把鑽石花掉了：這一場沒有獎勵、不扣次數
            res := jsonb_build_object('win', true, 'nodia', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cur := case when env0 = 'beta' then 'tdia' else 'dia' end;
    end if;
    -- 掉落：每人獨立擲一次（從 dg 的 src 掉落池抽；v1.13.0 的新掉落池照用戶端版本）
    dg := public._gear_g2(lc -> 'dg' -> (b ->> 'dg'), lc);
    it := public._gear_pick(coalesce(dg -> (b ->> 'src'), '[]'::jsonb), dg -> 'all', b -> 'pq', lc, coalesce(d ->> 'cls', m.cls));
    q := case when it is not null then coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) end;
    if env0 = 'beta' then
        if cur is not null then update public.soul_tdia t set n = t.n - cost where t.user_id = uid; end if;
    else
        if cur is not null then d := d || jsonb_build_object('dia', bal - cost); end if;
        if it is not null then
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('raid', p_room, 'boss', r.boss))));
            if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_room, 'raid:' || r.boss, 0, mi); end if;
            if q >= 2 then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'dg', b ->> 'dg', 'df', (b ->> 'df')::integer)); end if;
        end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    update public.raid_week set free = free + case when cur is null then 1 else 0 end, paid = paid + case when cur is null then 0 else 1 end, spent = spent + cost
        where user_id = uid and env = env0 and wk = public._raid_wk();
    res := jsonb_build_object('win', true, 'items', case when it is null then '[]'::jsonb else jsonb_build_array(it) end, 'cost', cost, 'cur', cur, 'test', env0 = 'beta', 'mail', ml, 'bc', bc, 't', round(el));
    update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;
-- @raidend-end
commit;
