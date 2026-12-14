-- 多人團本（Beta）資料庫更新檔：由 tools/gen-patch-raid.mjs 從 supabase/schema.sql 產生，不要手改。
-- 全部是新增（4 張資料表、game_config 'raid' 一列、21 個函式），不修改任何既有函式、資料表或玩家資料；可重複執行。還原：patch-raid-rollback.sql
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '多人團本 Beta', true);
-- @raid-begin
-- ───────────────────────── 多人團本（raid；Beta，2026-12-10） ─────────────────────────
-- 即時多人組隊 BOSS 討伐。戰鬥在用戶端進行（隊長端主控 BOSS、各自主控自己的角色，經大廳中繼同步），伺服器管理：
--   * 隊伍房間（建立、加入、邀請、公開招募、隨機匹配、準備、開戰）——raid_rooms／raid_members／raid_invites。不設計時器：逾時的隊員與房間在有人查詢時順便清掉。
--   * 每週次數（台灣時間週一 00:00 重置）：免費 free 次＋鑽石追加 extra 次，只有成功討伐才扣——raid_week。
--   * 結算（raid_end）：每位隊員各自回報、各自擲一次掉落；同一位隊員只結算一次（結果記在 raid_members.res，重送回傳同一份）。
--     通關要過半數隊員回報一致（或第一票 10 秒後沒有反對），而且開戰後至少 tmin 秒、不超過 limit＋緩衝；被多數隊友判定沒有參與的人不發獎勵也不扣次數。
--     伺服器無法驗證用戶端的戰鬥過程（和單人副本相同），保證的是：資格、次數、扣款、掉落只發一次、時間下限與隊員之間的一致性。
--   * 站別隔離：Beta 站的團本是 Beta 專屬功能——追加次數只扣測試錢包（soul_tdia.n），掉落只記錄在結果裡、不寫進存檔；每週次數依站別分開。
--     正式站：扣存檔的鑽石、裝備進背包（放不下寄 48 小時戰利品信）、寫資產履歷與經濟彙總。
--   * 開關：game_config 'raid'.on = { prod, beta }（off／tester／all），預設正式站關閉。掉落機率 boss.<id>.pq＝[白,綠,藍,紫,紅,金]%，從 dg 的 src 掉落池抽。
--   這一段（@raid-begin～@raid-end）可以整段重複執行，也就是更新檔 supabase/patch-raid.sql 的全部內容；還原用 supabase/patch-raid-rollback.sql。
insert into public.game_config (k, v) values ('raid', '{"on":{"prod":"off","beta":"tester"},"free":5,"extra":5,"price":[200,200,200,200,200],"boss":{"gobking":{"dg":"goblin","src":"lord","df":2,"pq":[0,0,50,6,1,0],"min":2,"max":4,"limit":480,"tmin":75,"grace":140,"need":{"dg":"goblin","df":2},"bag":[[100,[["purse2",75,1,1],["purse2",25,2,2]]],[60,[["stone",1,3,5]]],[20,[["jobbook",1,1,1]]],[30,[["pot_w",1,2,2]]]]}}}'::jsonb) on conflict (k) do nothing;
-- v2（2026-12-11）：入場資格 need（曾經通關的一般副本難度；run_firsts）與通關道具 bag（和裝備分開擲）。已經有 bag 的不覆蓋
update public.game_config set v = jsonb_set(v, '{boss,gobking}', (v -> 'boss' -> 'gobking') || '{"need":{"dg":"goblin","df":2},"bag":[[100,[["purse2",75,1,1],["purse2",25,2,2]]],[60,[["stone",1,3,5]]],[20,[["jobbook",1,1,1]]],[30,[["pot_w",1,2,2]]]]}'::jsonb)
    where k = 'raid' and jsonb_typeof(v -> 'boss' -> 'gobking') = 'object' and not ((v -> 'boss' -> 'gobking') ? 'bag');

create table if not exists public.raid_rooms (
    id         uuid primary key default gen_random_uuid(),
    env        text not null,
    boss       text not null,
    code       text not null,
    pub        boolean not null default false,
    auto       boolean not null default false,   -- 隨機匹配開的房間：人到齊就開戰
    leader     uuid not null,
    state      text not null default 'open',     -- open｜run｜done
    key        text not null,                    -- 中繼頻道名稱（只有隊員拿得到）
    result     text,                             -- win｜fail
    n          smallint,                         -- 開戰時的人數
    created_at timestamptz not null default now(),
    touched_at timestamptz not null default now(),
    started_at timestamptz,
    first_win  timestamptz,
    ended_at   timestamptz
);
create index if not exists raid_rooms_open on public.raid_rooms (env, boss, created_at) where state = 'open';
create index if not exists raid_rooms_code on public.raid_rooms (code) where state = 'open';
create table if not exists public.raid_members (
    room      uuid not null references public.raid_rooms (id) on delete cascade,
    user_id   uuid not null,
    env       text not null,
    name      text not null,
    cls       text,
    slot      smallint not null,
    ready     boolean not null default false,
    live      boolean not null default true,     -- 還在這個房間裡（離開、被清掉、結算完就是 false）
    joined_at timestamptz not null default now(),
    seen_at   timestamptz not null default now(),
    left_at   timestamptz,
    vote      text,
    voted_at  timestamptz,
    act       jsonb,
    res       jsonb,
    primary key (room, user_id)
);
create unique index if not exists raid_members_one on public.raid_members (user_id, env) where live;
create table if not exists public.raid_week (
    user_id uuid not null,
    env     text not null,
    wk      date not null,
    free    integer not null default 0,
    paid    integer not null default 0,
    spent   numeric not null default 0,
    primary key (user_id, env, wk)
);
create table if not exists public.raid_invites (
    id         bigint generated always as identity primary key,
    room       uuid not null references public.raid_rooms (id) on delete cascade,
    from_name  text not null,
    to_uid     uuid not null,
    created_at timestamptz not null default now(),
    unique (room, to_uid)
);
create index if not exists raid_invites_to on public.raid_invites (to_uid);
alter table public.raid_rooms enable row level security;
alter table public.raid_members enable row level security;
alter table public.raid_week enable row level security;
alter table public.raid_invites enable row level security;
revoke all on public.raid_rooms, public.raid_members, public.raid_week, public.raid_invites from anon, authenticated;

create or replace function public._raid_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'raid'), '{}'::jsonb)
$$;
create or replace function public._raid_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
-- 這一週（台灣時間週一 00:00 起）的日期
create or replace function public._raid_wk() returns date
language sql stable set search_path = '' as $$
    select date_trunc('week', now() at time zone 'Asia/Taipei')::date
$$;
-- 這個帳號在這一站能拿來追加討伐的鑽石：Beta＝測試錢包，正式站＝存檔
create or replace function public._raid_dia(p_uid uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when public._raid_env() = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0)
        else coalesce((select case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end from public.saves s where s.user_id = p_uid), 0) end
$$;
-- 本週次數：{ free, extra, fu 已用免費, pu 已用追加, left 還能討伐幾次, cost 下一次要花的鑽石（免費＝0，用完＝null）, dia, reset 下次重置（毫秒） }
create or replace function public._raid_week(p_uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := public._raid_cfg();
    fr integer := greatest(coalesce((c ->> 'free')::integer, 0), 0);
    ex integer := least(greatest(coalesce((c ->> 'extra')::integer, 0), 0), coalesce(jsonb_array_length(c -> 'price'), 0));
    w  public.raid_week;
    fu integer; pu integer;
begin
    select * into w from public.raid_week where user_id = p_uid and env = public._raid_env() and wk = public._raid_wk();
    fu := least(coalesce(w.free, 0), fr); pu := least(coalesce(w.paid, 0), ex);
    return jsonb_build_object('free', fr, 'extra', ex, 'fu', fu, 'pu', pu, 'left', (fr - fu) + (ex - pu),
        'cost', case when fu < fr then 0 when pu < ex then (c -> 'price' ->> pu)::numeric end,
        'dia', public._raid_dia(p_uid),
        'reset', floor(extract(epoch from ((public._raid_wk() + 7)::timestamp at time zone 'Asia/Taipei')) * 1000));
end $$;
-- 這位隊員現在能不能出戰（有剩餘次數，而且追加次數付得起）：null＝可以，否則 quota｜dia
create or replace function public._raid_can(p_uid uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare w jsonb := public._raid_week(p_uid);
begin
    if (w ->> 'cost') is null then return 'quota'; end if;
    if (w ->> 'cost')::numeric > (w ->> 'dia')::numeric then return 'dia'; end if;
    return null;
end $$;
-- 入場資格（v2）：boss.<id>.need ＝ { dg, df }（或多個條件的陣列，全部都要符合）：曾經通關 dg 副本的 df 難度（或更高難度）。
--   以伺服器的通關紀錄 run_firsts 為準（v1.0.3 起已把存檔裡的舊紀錄補進來），永久保留、不受每週重置影響。沒有設定 need＝不限制。
create or replace function public._raid_need(p_uid uuid, p_boss text) returns boolean
language sql stable security definer set search_path = '' as $$
    with n as (select public._raid_cfg() -> 'boss' -> p_boss -> 'need' as v),
         l as (select x from n, jsonb_array_elements(case jsonb_typeof(n.v) when 'array' then n.v when 'object' then jsonb_build_array(n.v) else '[]'::jsonb end) e(x))
    select not exists (select 1 from l where not exists (select 1 from public.run_firsts f where f.user_id = p_uid and f.dungeon = l.x ->> 'dg' and f.diff >= coalesce((l.x ->> 'df')::integer, 0)))
$$;
-- 通關道具（v2）：boss.<id>.bag ＝ [[機率%, [[道具, 權重, 最少, 最多], …]], …]，每一列獨立擲一次，中了就從選項依權重抽一個。回傳 [[道具, 數量], …]
create or replace function public._raid_bag(p_bag jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
    out jsonb := '[]'::jsonb; e jsonb; o jsonb; tot numeric; r numeric; pick jsonb; lo integer; hi integer;
begin
    if jsonb_typeof(p_bag) is distinct from 'array' then return out; end if;
    for e in select x from jsonb_array_elements(p_bag) t(x) loop
        if jsonb_typeof(e -> 1) is distinct from 'array' or random() * 100 >= coalesce((e ->> 0)::numeric, 0) then continue; end if;
        select sum(greatest(coalesce((y ->> 1)::numeric, 0), 0)) into tot from jsonb_array_elements(e -> 1) t(y);
        if coalesce(tot, 0) <= 0 then continue; end if;
        r := random() * tot; pick := null;
        for o in select y from jsonb_array_elements(e -> 1) t(y) loop
            pick := o; r := r - greatest(coalesce((o ->> 1)::numeric, 0), 0);
            exit when r < 0;
        end loop;
        lo := greatest(coalesce((pick ->> 2)::integer, 1), 1); hi := greatest(coalesce((pick ->> 3)::integer, lo), lo);
        out := out || jsonb_build_array(jsonb_build_array(pick ->> 0, lo + floor(random() * (hi - lo + 1))::integer));
    end loop;
    return out;
end $$;
-- 順便清理：等待中的房間裡 25 秒沒回報的隊員離隊、隊長不在就換人、沒人就關閉；10 分鐘沒動靜的等待房間關閉；超過時限的戰鬥關閉。
create or replace function public._raid_sweep(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    r   public.raid_rooms;
    c   jsonb := public._raid_cfg();
    lim integer;
    nl  uuid;
begin
    select * into r from public.raid_rooms where id = p_room for update;
    if not found or r.state = 'done' then return; end if;
    if r.state = 'open' then
        update public.raid_members set live = false, left_at = now() where room = p_room and live and seen_at < now() - interval '25 seconds';
        select m.user_id into nl from public.raid_members m where m.room = p_room and m.live order by (m.user_id = r.leader) desc, m.slot limit 1;
        if nl is null or r.touched_at < now() - interval '10 minutes' then
            update public.raid_members set live = false, left_at = coalesce(left_at, now()) where room = p_room and live;
            update public.raid_rooms set state = 'done', ended_at = now() where id = p_room;
            delete from public.raid_invites where room = p_room;
        elsif nl <> r.leader then
            update public.raid_rooms set leader = nl where id = p_room;
            update public.raid_members set ready = true where room = p_room and user_id = nl;
        end if;
    else
        lim := coalesce((c -> 'boss' -> r.boss ->> 'limit')::integer, 480);
        if r.started_at < now() - make_interval(secs => lim + 180) then
            update public.raid_members set live = false where room = p_room and live;
            update public.raid_rooms set state = 'done', result = coalesce(result, 'fail'), ended_at = coalesce(ended_at, now()) where id = p_room;
        end if;
    end if;
end $$;
-- 給隊員看的房間內容
create or replace function public._raid_view(p_room uuid, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'boss', r.boss, 'code', r.code, 'pub', r.pub, 'auto', r.auto, 'state', r.state, 'result', r.result, 'key', r.key,
        'lead', r.leader = p_uid, 'el', case when r.started_at is not null then round(extract(epoch from (clock_timestamp() - r.started_at))::numeric, 2) end,
        'idle', round(extract(epoch from (clock_timestamp() - (select max(m.joined_at) from public.raid_members m where m.room = r.id and m.live)))::numeric, 1),
        'me', (select m.slot from public.raid_members m where m.room = r.id and m.user_id = p_uid),
        'mem', coalesce((select jsonb_agg(jsonb_build_object('s', m.slot, 'n', m.name, 'c', m.cls, 'r', m.ready, 'l', m.user_id = r.leader, 'me', m.user_id = p_uid, 'on', m.live) order by m.slot)
            from public.raid_members m where m.room = r.id and (m.live or (r.state <> 'open' and m.left_at is null))), '[]'::jsonb))
    from public.raid_rooms r where r.id = p_room
$$;
-- 這個帳號目前所在的房間
create or replace function public._raid_my(p_uid uuid) returns uuid
language sql stable security definer set search_path = '' as $$
    select m.room from public.raid_members m where m.user_id = p_uid and m.env = public._raid_env() and m.live limit 1
$$;
-- 進入房間（內部）：先離開原本的房間，再佔一個空位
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
        on conflict (room, user_id) do update set live = true, left_at = null, slot = excluded.slot, ready = excluded.ready, seen_at = now(), joined_at = now(), name = excluded.name, cls = excluded.cls, vote = null, voted_at = null, act = null, res = null;
    update public.raid_rooms set touched_at = now() where id = p_room;
    delete from public.raid_invites where room = p_room and to_uid = p_uid;
    return null;
end $$;
-- 共用的開頭檢查：回傳 null＝可以，否則 { ok:false, reason }
create or replace function public._raid_gate(p_uid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._aw_on(p.role, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 這一站規定的最低用戶端版本（raid.cv；團本 1.20 起）：同一隊都用同一套傷害規則。沒有設定＝不限制
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((public._raid_cfg() -> 'cv' ->> public._raid_env())::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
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
        'cfg', jsonb_build_object('free', c -> 'free', 'extra', c -> 'extra', 'price', c -> 'price',
            'boss', (select coalesce(jsonb_object_agg(t.key, jsonb_build_object('min', t.value -> 'min', 'max', t.value -> 'max', 'limit', t.value -> 'limit', 'pq', t.value -> 'pq', 'need', t.value -> 'need', 'bag', t.value -> 'bag')), '{}'::jsonb) from jsonb_each(c -> 'boss') t)),
        'unl', (select coalesce(jsonb_object_agg(t.key, public._raid_need(p_uid, t.key)), '{}'::jsonb) from jsonb_each(c -> 'boss') t),
        'week', public._raid_week(p_uid), 'room', case when rm is not null then public._raid_view(rm, p_uid) end, 'list', ls,
        'inv', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.from_name, 'boss', r.boss) order by i.id), '[]'::jsonb)
            from public.raid_invites i join public.raid_rooms r on r.id = i.room where i.to_uid = p_uid and r.env = env0 and r.state = 'open' and i.created_at > now() - interval '3 minutes'));
end $$;

-- 狀態＋輪詢：本週次數、所在房間、邀請；p_list＝要不要公開招募中的隊伍。等待室裡每 2 秒左右呼叫一次（同時回報「我還在」）。
create or replace function public.raid_state(p_list boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
begin
    if g is not null then return g; end if;
    return public._raid_out(uid, coalesce(p_list, false));
end $$;
create or replace function public.raid_create(p_boss text, p_pub boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text;
begin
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
-- 加入：p_room（公開隊伍清單）或 p_code（隊伍代碼）
create or replace function public.raid_join(p_room uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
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
-- 隨機匹配：找一個還有空位的匹配房間，沒有就開一個新的等人。匹配房間的隊員一律算已準備。
create or replace function public.raid_match(p_boss text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    old uuid; rid uuid; why text; x record;
begin
    if g is not null then return g; end if;
    if p_boss is null or jsonb_typeof(c -> 'boss' -> p_boss) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._raid_need(uid, p_boss) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    why := public._raid_can(uid);
    if why is not null then return jsonb_build_object('ok', false, 'reason', why); end if;
    old := public._raid_my(uid);
    if old is not null and (select o.state from public.raid_rooms o where o.id = old) = 'run' then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    if old is not null and (select o.auto and o.boss = p_boss from public.raid_rooms o where o.id = old) then return public._raid_out(uid, false); end if;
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
    return public._raid_out(uid, false);
end $$;
-- 等待室裡的操作：p_op＝ready｜unready｜pub｜priv｜leave｜kick（p_slot）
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
    else return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    if g is not null then return jsonb_build_object('ok', true); end if;
    return public._raid_out(uid, false);
end $$;
-- 邀請（依角色名稱）：對方在團本介面或城鎮裡會看到邀請。p_name 找不到或不在這一站開放名單內都回 nouser（不洩漏帳號資訊）。
create or replace function public.raid_invite(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; r public.raid_rooms; tu uuid; tr text; fn text;
begin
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
-- 回覆邀請：p_yes＝加入，否則拒絕（刪掉邀請）
create or replace function public.raid_inv(p_id bigint, p_yes boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    rid uuid; why text;
begin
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
-- 開戰（隊長）：人數夠、全員準備、每個人都還有次數（追加次數要付得起）。回傳房間內容（含中繼頻道）。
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
        why := public._raid_can(m.user_id);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why, 'who', m.name); end if;
    end loop;
    update public.raid_rooms set state = 'run', started_at = now(), touched_at = now(), n = cnt where id = rid;
    delete from public.raid_invites where room = rid;
    return public._raid_out(uid, false);
end $$;
-- 結算（每位隊員各自呼叫；p_res＝win｜fail、p_act＝我看到有實際參與的隊員位置 [0..3]、p_rev＝存檔版本（正式站發裝備時用））。
--   回傳 { ok, wait:true }＝還在等其他隊員回報（1～2 秒後重送）；{ ok, win, items, cost, week, … }＝這個人的最終結果（重送回傳同一份）。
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
    bag  jsonb; bx jsonb; bec jsonb := '{}'::jsonb;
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
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'bag', bag, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end
        || case when env0 = 'prod' then bec else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;
-- @raidend-end

revoke execute on function public._raid_need(uuid, text), public._raid_bag(jsonb) from public, anon, authenticated;
revoke execute on function public._raid_cfg(), public._raid_env(), public._raid_wk(), public._raid_dia(uuid), public._raid_week(uuid), public._raid_can(uuid), public._raid_sweep(uuid),
    public._raid_view(uuid, uuid), public._raid_my(uuid), public._raid_enter(uuid, uuid, boolean), public._raid_gate(uuid), public._raid_out(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.raid_state(boolean), public.raid_create(text, boolean), public.raid_join(uuid, text), public.raid_match(text), public.raid_set(text, integer),
    public.raid_invite(text), public.raid_inv(bigint, boolean), public.raid_start(), public.raid_end(uuid, text, integer, jsonb, integer) from public, anon;
grant execute on function public.raid_state(boolean), public.raid_create(text, boolean), public.raid_join(uuid, text), public.raid_match(text), public.raid_set(text, integer),
    public.raid_invite(text), public.raid_inv(bigint, boolean), public.raid_start(), public.raid_end(uuid, text, integer, jsonb, integer) to authenticated;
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
-- @raidgrace-begin
-- 結算緩衝（秒）：開戰後超過「時限＋grace」才回報的通關不算。安全選卡與變身演出不計入時限（最多 77 秒），加上原本 60 秒的集合／網路緩衝 ＝ 140；沒有這個值時維持 60。
update public.game_config set v = jsonb_set(v, '{boss,gobking,grace}', '140'::jsonb) where k = 'raid' and v #> '{boss,gobking}' is not null and not ((v #> '{boss,gobking}') ? 'grace');
-- @raidgrace-end
-- 擺攤的位置規則：討伐團長葛蕾塔（1500, 668）的互動空間不能擺攤（和其他 NPC 相同大小的保護框）
update public.game_config set v = jsonb_set(v, '{box}', (v -> 'box') || '[[1436,624,1564,764]]'::jsonb)
 where k = 'stall' and jsonb_typeof(v -> 'box') = 'array' and not (v -> 'box') @> '[[1436,624,1564,764]]'::jsonb;
-- @raidrec-begin
-- ───────────────────────── 團本招募訊息（聊天室；2026-12-14 Beta） ─────────────────────────
-- 公開招募的隊長在聊天室發一則招募訊息（目標王、隊長、人數），其他人從訊息直接加入；訊息的狀態（招募中／額滿／已出發／取消／解散）跟著房間即時更新。
--   * 發訊息（raid_rec_post）：只有「這一站、等待中、公開、不是隨機匹配、還沒滿」的房間的隊長能發；被禁言（chat_bans）的人不能發。
--     防洗頻：同一個房間至少隔 gap 秒（預設 60）、同一個人 win 秒（預設 600）內最多 max 則（預設 4）；超過回 wait＝還要等幾秒。
--     內容由伺服器決定（房間、王、人數、隊長名字＝profiles.name、職業、語音代號＝封鎖用），寫進既有的世界廣播 world_bc（kind = raid），
--     送達沿用世界廣播：用戶端拿到編號，在大廳中繼發「有新廣播」的提示，其他人向伺服器讀（bc_list，2 分鐘內）。
--   * 讀狀態（raid_rec）：只讀、只回這一站「發過招募訊息」的房間（最多 12 間）：st＝open 招募中｜full 額滿｜run 已出發｜priv 取消招募｜gone 解散，
--     n／mx 人數、mem 隊員（名字、職業、隊長）。城鎮裡、畫面上還有招募訊息時才查（戰鬥中不查）。
--   * 加入沿用 raid_join(p_room)：伺服器照舊檢查公開、人數、入場資格、正在戰鬥中不能換隊。
--   * 開關：raid.rec.on ＝ { prod, beta }（off／tester／all）。正式站上線前是 off。
--   * 同一場團本的傷害規則（版本 cv）：raid.cv ＝ { prod, beta } 這一站最低的用戶端版本；比它舊的用戶端不能使用團本大廳（_raid_gate 回 cv），
--     避免同一隊裡有人用舊的傷害規則主控王（回 cv）。沒有設定＝不限制。
update public.game_config set v = v || '{"rec":{"on":{"prod":"off","beta":"tester"},"gap":60,"max":4,"win":600}}'::jsonb where k = 'raid' and not (v ? 'rec');
update public.game_config set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"beta":213}'::jsonb)
 where k = 'raid' and coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 213;
create index if not exists world_bc_raid on public.world_bc ((data ->> 'room')) where kind = 'raid';
create or replace function public.raid_rec_post() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c    jsonb := public._raid_cfg(); rc jsonb := coalesce(public._raid_cfg() -> 'rec', '{}'::jsonb);
    env0 text := public._raid_env();
    p    public.profiles; r public.raid_rooms;
    rid  uuid; cnt integer; mx integer; gp integer; lim integer; win integer; t0 timestamptz; k integer; vd text; cl text; i bigint;
begin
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
create or replace function public.raid_rec(p_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid(); c jsonb := public._raid_cfg(); env0 text := public._raid_env(); p public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._aw_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    return jsonb_build_object('ok', true, 'rows', coalesce((
        select jsonb_agg(jsonb_build_object('id', r.id, 'boss', r.boss, 'mx', x.mx, 'n', x.n,
            'st', case when r.state = 'open' and (x.n = 0 or r.touched_at < now() - interval '10 minutes' or not exists (select 1 from public.raid_members m where m.room = r.id and m.live and m.seen_at > now() - interval '25 seconds')) then 'gone'
                       when r.state = 'open' and r.pub and x.n >= x.mx then 'full' when r.state = 'open' and r.pub then 'open' when r.state = 'open' then 'priv'
                       when r.started_at is not null then 'run' else 'gone' end,
            'mem', case when r.state = 'open' then (select coalesce(jsonb_agg(jsonb_build_array(m.name, m.cls, m.user_id = r.leader) order by m.slot), '[]'::jsonb)
                from public.raid_members m where m.room = r.id and m.live) else '[]'::jsonb end))
        from public.raid_rooms r
        cross join lateral (select least(coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4), 8) as mx,
            (select count(*)::integer from public.raid_members m where m.room = r.id and m.live) as n) x
        where r.id = any (p_ids[1:12]) and r.env = env0
          and exists (select 1 from public.world_bc b where b.kind = 'raid' and b.data ->> 'room' = r.id::text and b.env = env0)), '[]'::jsonb));
end $$;
revoke execute on function public.raid_rec_post(), public.raid_rec(uuid[]) from public, anon;
grant execute on function public.raid_rec_post(), public.raid_rec(uuid[]) to authenticated;
-- @raidrec-end
-- @raid-end
commit;
