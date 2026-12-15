-- 團本無獎勵參與（v3，2026-12-16 Beta）的資料庫更新檔：由 tools/gen-patch-raidnorw.mjs 從 supabase/schema.sql 產生，不要手改。
-- 「能不能參加」與「有沒有獎勵」分開：本週獎勵次數用完、或不選擇用鑽石追加的玩家，仍可建立／加入隊伍、接受邀請、用代碼、隨機匹配並完整參戰（無獎勵挑戰）；
--   獎勵資格在開戰當下由伺服器決定並記在 raid_members.rw，之後不變；無獎勵挑戰不發戰利品與金幣袋、不扣次數、不扣鑽石；追加獎勵只在玩家自己選擇時扣鑽石。
-- 新增：raid_members.pay／rw／rwc 三欄、_raid_norw、_raid_rw、game_config 'raid' 的 norw 開關（正式站 off、Beta tester；已有設定不覆蓋）。
-- 修改：_raid_view、_raid_enter、_raid_out、raid_match（多一個 p_pay，舊單參數版本移除；舊用戶端照常可呼叫）、raid_set、raid_start、raid_end。
-- 正式站開關為 off：正式站的團本規則與修改前完全相同。不修改玩家資料、存檔、資產與帳號。可重複執行。還原：patch-raidnorw-rollback.sql
begin;
-- @raidnorw-cols-begin
-- v3（2026-12-16，無獎勵參與）：「能不能參加」和「有沒有獎勵」分開記錄。
--   pay ＝ 玩家自己選擇這一場要用鑽石追加獎勵（預設否：系統不會自動扣鑽石）；在等待室裡可以切換，隨機匹配時一起送出。
--   rw  ＝ 開戰的那一刻由伺服器決定、之後不再改變的獎勵資格：free 用免費次數｜paid 用鑽石追加｜none 無獎勵挑戰（照常參戰，通關沒有團本獎勵）；
--         null ＝ 這位玩家的站別沒有開啟無獎勵參與（舊規則）。斷線重連、主控交接、重返戰場都不會改變它。
--   rwc ＝ rw = paid 時，開戰當下顯示給玩家的追加價格（結算時不會扣得比這個多）。
alter table public.raid_members add column if not exists pay boolean not null default false;
alter table public.raid_members add column if not exists rw text;
alter table public.raid_members add column if not exists rwc numeric;
-- @raidnorw-cols-end
create or replace function public._raid_norw(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(public._aw_on((select p.role from public.profiles p where p.id = p_uid), public._raid_cfg() -> 'norw'), false)
$$;
create or replace function public._raid_rw(p_uid uuid, p_pay boolean) returns text
language plpgsql stable security definer set search_path = '' as $$
declare w jsonb := public._raid_week(p_uid);
begin
    if (w ->> 'cost') is null then return 'none'; end if;
    if (w ->> 'cost')::numeric <= 0 then return 'free'; end if;
    if coalesce(p_pay, false) and (w ->> 'cost')::numeric <= (w ->> 'dia')::numeric then return 'paid'; end if;
    return 'none';
end $$;
create or replace function public._raid_view(p_room uuid, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'boss', r.boss, 'code', r.code, 'pub', r.pub, 'auto', r.auto, 'state', r.state, 'result', r.result,
        'key', case when r.state = 'run' then r.key end, -- v1.18.3：頻道金鑰只在開戰後給（開戰時重新產生，大廳階段離開或被踢的人拿不到）
        'lead', r.leader = p_uid, 'el', case when r.started_at is not null then round(extract(epoch from (clock_timestamp() - r.started_at))::numeric, 2) end,
        'idle', round(extract(epoch from (clock_timestamp() - (select max(m.joined_at) from public.raid_members m where m.room = r.id and m.live)))::numeric, 1),
        'me', (select m.slot from public.raid_members m where m.room = r.id and m.user_id = p_uid),
        'mem', coalesce((select jsonb_agg(jsonb_build_object('s', m.slot, 'n', m.name, 'c', m.cls, 'r', m.ready, 'l', m.user_id = r.leader, 'me', m.user_id = p_uid, 'on', m.live,
                -- v3 獎勵資格 w：等待中＝照目前的次數與選擇預估；開戰後＝開戰時記下的（不再改變）。null＝這位玩家沒有開啟無獎勵參與（舊規則）
                'w', case when r.state = 'open' then case when public._raid_norw(m.user_id) then public._raid_rw(m.user_id, m.pay) end else m.rw end,
                'pay', case when m.user_id = p_uid then m.pay end) order by m.slot)
            from public.raid_members m where m.room = r.id and (m.live or (r.state <> 'open' and m.left_at is null))), '[]'::jsonb))
    from public.raid_rooms r where r.id = p_room
$$;
create or replace function public._raid_enter(p_room uuid, p_uid uuid, p_ready boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare
    r   public.raid_rooms;
    c   jsonb := public._raid_cfg();
    mx  integer;
    sl  integer;
    nm  text;
    cl  text;
    old uuid;
begin
    select * into r from public.raid_rooms where id = p_room for update;
    if not found or r.state <> 'open' then return 'gone'; end if;
    if exists (select 1 from public.raid_members m where m.room = p_room and m.user_id = p_uid and m.live) then return null; end if;
    if not public._raid_need(p_uid, r.boss) then return 'need'; end if; -- 入場資格：邀請、代碼、公開招募、隨機匹配都走這裡
    mx := least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8);
    if (select count(*) from public.raid_members m where m.room = p_room and m.live) >= mx then return 'full'; end if;
    old := public._raid_my(p_uid);
    if old is not null then
        if (select o.state from public.raid_rooms o where o.id = old) = 'run' then return 'busy'; end if;
        update public.raid_members set live = false, left_at = now() where room = old and user_id = p_uid;
    end if;
    select g into sl from generate_series(0, mx - 1) g where not exists (select 1 from public.raid_members m where m.room = p_room and m.live and m.slot = g) order by g limit 1;
    select coalesce(nullif(p.name, ''), s.data ->> 'name', '勇者'), s.data ->> 'cls' into nm, cl from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_uid;
    insert into public.raid_members (room, user_id, env, name, cls, slot, ready) values (p_room, p_uid, r.env, left(coalesce(nm, '勇者'), 20), cl, sl, p_ready)
        on conflict (room, user_id) do update set live = true, left_at = null, slot = excluded.slot, ready = excluded.ready, seen_at = now(), joined_at = now(), name = excluded.name, cls = excluded.cls, vote = null, voted_at = null, act = null, res = null, pay = false, rw = null, rwc = null;
    update public.raid_rooms set touched_at = now() where id = p_room;
    delete from public.raid_invites where room = p_room and to_uid = p_uid;
    return null;
end $$;
create or replace function public._raid_out(p_uid uuid, p_list boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := public._raid_cfg();
    env0 text := public._raid_env();
    rm   uuid := public._raid_my(p_uid);
    ls   jsonb;
begin
    if rm is not null then
        update public.raid_members set seen_at = now() where room = rm and user_id = p_uid;
        perform public._raid_sweep(rm);
        rm := public._raid_my(p_uid);
    end if;
    if p_list then
        select coalesce(jsonb_agg(x.o order by x.at), '[]'::jsonb) into ls from (
            select jsonb_build_object('id', r.id, 'boss', r.boss, 'n', (select count(*) from public.raid_members m where m.room = r.id and m.live),
                'lead', (select m.name from public.raid_members m where m.room = r.id and m.user_id = r.leader)) as o, r.created_at as at
            from public.raid_rooms r where r.env = env0 and r.state = 'open' and r.pub and not r.auto and r.touched_at > now() - interval '10 minutes'
              and exists (select 1 from public.raid_members m where m.room = r.id and m.live and m.seen_at > now() - interval '25 seconds')
            order by r.created_at limit 20) x;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'env', env0, 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'cfg', jsonb_build_object('free', c -> 'free', 'extra', c -> 'extra', 'price', c -> 'price', 'norw', public._raid_norw(p_uid),
            'boss', (select coalesce(jsonb_object_agg(t.key, jsonb_build_object('min', t.value -> 'min', 'max', t.value -> 'max', 'limit', t.value -> 'limit', 'pq', t.value -> 'pq', 'need', t.value -> 'need', 'bag', t.value -> 'bag')), '{}'::jsonb) from jsonb_each(c -> 'boss') t)),
        'unl', (select coalesce(jsonb_object_agg(t.key, public._raid_need(p_uid, t.key)), '{}'::jsonb) from jsonb_each(c -> 'boss') t),
        'week', public._raid_week(p_uid), 'room', case when rm is not null then public._raid_view(rm, p_uid) end, 'list', ls,
        'inv', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.from_name, 'boss', r.boss) order by i.id), '[]'::jsonb)
            from public.raid_invites i join public.raid_rooms r on r.id = i.room where i.to_uid = p_uid and r.env = env0 and r.state = 'open' and i.created_at > now() - interval '3 minutes'));
end $$;
create or replace function public.raid_set(p_op text, p_slot integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms;
begin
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
    if g is not null then return g; end if;
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if r.state = 'run' then return public._raid_out(uid, false); end if;
    if r.state <> 'open' or r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select count(*) into cnt from public.raid_members x where x.room = rid and x.live;
    if cnt < coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'few'); end if;
    for m in select x.user_id, x.name, x.ready from public.raid_members x where x.room = rid and x.live order by x.slot loop
        if not m.ready then return jsonb_build_object('ok', false, 'reason', 'unready', 'who', m.name); end if;
        if not public._raid_need(m.user_id, r.boss) then return jsonb_build_object('ok', false, 'reason', 'need', 'who', m.name); end if;
        if not public._raid_norw(m.user_id) then
            why := public._raid_can(m.user_id);
            if why is not null then return jsonb_build_object('ok', false, 'reason', why, 'who', m.name); end if;
        end if;
    end loop;
    -- v1.18.3：開戰時換一把新的頻道金鑰（戰鬥封包的簽章用）。只有開戰當下的隊員拿得到；之前在大廳離開或被踢的人手上的舊金鑰無效
    update public.raid_rooms set state = 'run', started_at = now(), touched_at = now(), n = cnt,
        key = encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex') where id = rid;
    delete from public.raid_invites where room = rid;
    -- v3：獎勵資格在開戰的這一刻決定（伺服器依本週次數、鑽石與玩家自己的選擇），記在隊員紀錄上；結算只照這份紀錄
    update public.raid_members x set rw = y.rw, rwc = case when y.rw = 'paid' then (public._raid_week(x.user_id) ->> 'cost')::numeric end
      from (select z.user_id, case when public._raid_norw(z.user_id) then public._raid_rw(z.user_id, z.pay) end as rw from public.raid_members z where z.room = rid and z.live) y
     where x.room = rid and x.user_id = y.user_id and x.live;
    return public._raid_out(uid, false);
end $$;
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
    bag  jsonb; bx jsonb; bec jsonb := '{}'::jsonb;
    res  jsonb; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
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
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 2, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if; -- v1.18.3：1 → 2
            -- v1.18.3：通關快得不合理（低於 log.fast 秒，預設 150；伺服器經過的秒數）→ 安全事件（事件中心＋營運警報；只記錄，不影響這一場的判定與獎勵）
            if el < coalesce((c -> 'log' ->> 'fast')::numeric, 150) then
                perform public._sec_event('raid_fast', uid, '團本通關快得不合理', jsonb_build_object('msg', '團本 ' || r.boss || ' 開戰 ' || round(el) || ' 秒就判定通關（' || wins || '/' || nr || ' 人回報通關）', 'room', p_room, 'boss', r.boss, 'el', round(el), 'wins', wins, 'n', nr), 2);
            end if;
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
    -- v3 無獎勵挑戰：開戰時就決定這一場沒有團本獎勵——照常參與通關判定、傷害統計與異常標記，不發戰利品與金幣袋、不扣次數、不扣鑽石
    if m.rw = 'none' then
        res := jsonb_build_object('win', true, 'norw', true, 'items', '[]'::jsonb);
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
        if w.paid >= ex or m.rw = 'free' then -- v3：開戰時用免費次數的人，不會因為結算時免費次數不夠而自動改扣鑽石
            res := jsonb_build_object('win', true, 'quota', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cost := (c -> 'price' ->> w.paid)::numeric;
        if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        bal := public._raid_dia(uid);
        if bal < cost or (m.rw = 'paid' and cost > coalesce(m.rwc, 0)) then -- 開戰後把鑽石花掉了（或追加價格比開戰時高）：這一場沒有獎勵、不扣次數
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
    -- 通關道具（v2）：和裝備分開擲，不影響裝備機率；設定的第一列是 100% 的金幣袋，所以每次通關至少一樣（不在道具表裡的代碼不發）
    bag := coalesce((select jsonb_agg(x) from jsonb_array_elements(public._raid_bag(b -> 'bag')) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0), '[]'::jsonb);
    if env0 = 'beta' then
        if cur is not null then update public.soul_tdia t set n = t.n - cost where t.user_id = uid; end if;
    else
        if cur is not null then d := d || jsonb_build_object('dia', bal - cost); end if;
        if it is not null then
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('raid', p_room, 'boss', r.boss))));
            if q >= 2 then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'dg', b ->> 'dg', 'df', (b ->> 'df')::integer)); end if;
        end if;
        for bx in select x from jsonb_array_elements(bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|raid:' || r.boss, coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|raid:' || r.boss))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_room, 'raid:' || r.boss, 0, mi); end if;
        if it is not null or jsonb_array_length(bag) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    update public.raid_week set free = free + case when cur is null then 1 else 0 end, paid = paid + case when cur is null then 0 else 1 end, spent = spent + cost
        where user_id = uid and env = env0 and wk = public._raid_wk();
    res := jsonb_build_object('win', true, 'items', case when it is null then '[]'::jsonb else jsonb_build_array(it) end, 'bag', bag, 'cost', cost, 'cur', cur, 'test', env0 = 'beta', 'mail', ml, 'bc', bc, 't', round(el));
    update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'bag', bag, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n, 'rw', m.rw));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end
        || case when env0 = 'prod' then bec else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;
drop function if exists public.raid_match(text);
create or replace function public.raid_match(p_boss text, p_pay boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text; x record;
begin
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
revoke execute on function public._raid_norw(uuid), public._raid_rw(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.raid_match(text, boolean) from public, anon;
grant execute on function public.raid_match(text, boolean) to authenticated;
-- @raidnorw-cfg-begin
-- 無獎勵參與（v3，2026-12-16 Beta）的開關：正式站 off（舊規則不變）、Beta 測試玩家。已經有設定的不覆蓋
update public.game_config set v = v || '{"norw":{"on":{"prod":"off","beta":"tester"}}}'::jsonb where k = 'raid' and not (v ? 'norw');
-- @raidnorw-cfg-end
commit;
notify pgrst, 'reload schema';
