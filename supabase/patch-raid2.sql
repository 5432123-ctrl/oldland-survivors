-- 第二章團本「永夜聖所・巫妖王」（2026-12-24 Beta）的資料庫更新檔：由 tools/gen-patch-raid2.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：_raid_bon（各團本自己的開關 boss.<id>.on；沒有設定＝跟著團本總開關，第一章哥布林王不受影響）、game_config 'raid' 的 boss.lichlord（正式站 off、Beta 測試者）。
-- 修改：raid_create、raid_match、_raid_enter、_raid_out 多問一次 _raid_bon（沒開放的團本看不到、開不了房、匹配不到、進不了隊伍）；Beta 最低用戶端版本 348。
-- 不修改玩家資料、存檔、資產與帳號；結算（raid_end）沒有動。可重複執行。還原：patch-raid2-rollback.sql
begin;
-- @raid2-begin
-- 各團本自己的開關（第二章團本「永夜聖所」起，2026-12-24）：boss.<id>.on ＝ { prod, beta }（off／tester／all，和其他開關一樣依站別與角色判斷）。
--   沒有設定 on＝跟著團本總開關（第一章哥布林王不受影響）。新的團本先只在 Beta 給測試者：共用同一個資料庫的另一站即使改了用戶端，
--   也看不到、開不了房、匹配不到、進不了這個團本的隊伍（raid_create／raid_match／_raid_enter／_raid_out 都問這裡）。
create or replace function public._raid_bon(p_uid uuid, p_boss text) returns boolean
language sql stable security definer set search_path = '' as $$
    select case when jsonb_typeof(x.b) is distinct from 'object' then false when not (x.b ? 'on') then true
        else coalesce(public._aw_on((select p.role from public.profiles p where p.id = p_uid), x.b), false) end
    from (select public._raid_cfg() -> 'boss' -> p_boss as b) x
$$;
revoke execute on function public._raid_bon(uuid, text) from public, anon, authenticated;
-- @raid2-end
create or replace function public.raid_create(p_boss text, p_pub boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text;
begin
    perform public._seat_chk(null); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段就拒絕（見「單一操作權」）
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' or not public._raid_bon(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- _raid_bon：這個團本有沒有對這位玩家開放（第二章團本起）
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
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' or not public._raid_bon(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- _raid_bon：這個團本有沒有對這位玩家開放（第二章團本起）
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
    if not public._raid_bon(p_uid, r.boss) then return 'off'; end if; -- 這個團本沒有對這位玩家開放（各團本自己的開關）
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
            'boss', (select coalesce(jsonb_object_agg(t.key, jsonb_build_object('min', t.value -> 'min', 'max', t.value -> 'max', 'limit', t.value -> 'limit', 'pq', t.value -> 'pq', 'need', t.value -> 'need', 'bag', t.value -> 'bag')), '{}'::jsonb) from jsonb_each(c -> 'boss') t where public._raid_bon(p_uid, t.key))),
        'unl', (select coalesce(jsonb_object_agg(t.key, public._raid_need(p_uid, t.key)), '{}'::jsonb) from jsonb_each(c -> 'boss') t where public._raid_bon(p_uid, t.key)),
        'week', public._raid_week(p_uid), 'room', case when rm is not null then public._raid_view(rm, p_uid) end, 'list', ls,
        'inv', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.from_name, 'boss', r.boss) order by i.id), '[]'::jsonb)
            from public.raid_invites i join public.raid_rooms r on r.id = i.room where i.to_uid = p_uid and r.env = env0 and r.state = 'open' and i.created_at > now() - interval '3 minutes'));
end $$;
-- @raid2cfg-begin
-- 第二章團本「永夜聖所・巫妖王」（lichlord，2026-12-24 Beta）：只在沒有這筆設定時加上（已經調過的不覆蓋）。
--   on：這個團本自己的開關（_raid_bon）——正式站 off、Beta 只給測試者。入場資格：曾經通關亡骨墓穴的地獄難度。
--   掉落從亡骨墓穴終局王的掉落池抽（pq＝[白,綠,藍,紫,紅,金]%，金一定是 0：_gear_pick 不看 qmax）；每週次數與鑽石追加和其他團本共用，不會多出每週產量。
--   limit 540＝討伐時限 9 分鐘；grace 要和 src/raid.js BOSSES.lichlord.grace 相同。Beta 的最低用戶端版本拉到 348（舊頁面沒有這個團本的戰鬥流程）。
update public.game_config set v = jsonb_set(v, '{boss,lichlord}', '{"on":{"prod":"off","beta":"tester"},"dg":"crypt","src":"lord","df":2,"pq":[0,0,80,10,3,0],"min":2,"max":4,"limit":540,"tmin":120,"grace":140,"need":{"dg":"crypt","df":2},"bag":[[100,[["purse2",60,1,1],["purse2",40,2,2]]],[70,[["stone",1,3,5]]],[25,[["jobbook",1,1,1]]],[30,[["pot_w",1,2,2]]]]}'::jsonb, true)
    where k = 'raid' and jsonb_typeof(v -> 'boss') = 'object' and not ((v -> 'boss') ? 'lichlord');
-- 2026-12-24 創辦人決定的掉落機率：藍 80%／紫 10%／紅 3%（Beta 第一版是 50／8／1.5）。只把第一版的值換掉，之後調過的不覆蓋
update public.game_config set v = jsonb_set(v, '{boss,lichlord,pq}', '[0,0,80,10,3,0]'::jsonb)
    where k = 'raid' and v -> 'boss' -> 'lichlord' -> 'pq' = '[0,0,50,8,1.5,0]'::jsonb;
update public.game_config set v = jsonb_set(v, '{cv,beta}', '348'::jsonb, true)
    where k = 'raid' and jsonb_typeof(v -> 'cv') = 'object' and coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 348;
-- @raid2cfg-end
commit;
notify pgrst, 'reload schema';
