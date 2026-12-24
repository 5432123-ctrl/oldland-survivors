-- 還原 patch-raid2.sql：結束還開著的巫妖王隊伍、四個函式換回 v1.24.1 的版本、移除 _raid_bon 與 boss.lichlord 的設定。
-- 還原後：新版用戶端看不到第二章團本（伺服器不再回傳它的設定），第一章團本不受影響。Beta 的最低用戶端版本維持 348（不影響功能）。可重複執行。
begin;
update public.raid_rooms set state = 'done', result = 'fail', ended_at = now() where boss = 'lichlord' and state in ('open', 'run');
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
        if rm is not null then perform public._raid_auto(rm); end if; -- v1.18.5 T-A28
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
drop function if exists public._raid_bon(uuid, text);
update public.game_config set v = v #- '{boss,lichlord}' where k = 'raid' and (v -> 'boss') ? 'lichlord';
commit;
notify pgrst, 'reload schema';
