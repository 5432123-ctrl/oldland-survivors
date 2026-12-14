-- 戰友（2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-friend.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：資料表 friends、friend_reqs、friend_rl，設定 game_config 'friend'（正式站 off、Beta 只給測試員），函式 friend_list／friend_req／friend_act 與內部的 _fr_*。
-- 不修改任何既有函式、資料表、存檔、資產與帳號（只會替還沒有語音代號的帳號補一個，和聊天登記同一個公式）。可重複執行。還原：patch-friend-rollback.sql
begin;
-- @friend-begin
-- ───────────────────────── 戰友（2026-12-14 Beta） ─────────────────────────
-- 讓一起打過仗的人留下長期的關係：邀請、接受、拒絕、解除；戰友名單跨裝置保存（這裡的資料表），在線與位置由城鎮頻道即時得知（不輪詢資料庫）。
--   * 戰友是雙向的：一方邀請、另一方接受才成立（friends 一段關係存兩列：我 → 他、他 → 我）。待回覆的邀請在 friend_reqs（st = 'p'）。
--   * 只用語音代號（voice_ids.vid，和聊天、語音、封鎖名單同一個公開代號）指稱別人；不回傳帳號 id、email、登入方式。
--   * 在線狀態不存資料庫：用戶端看城鎮頻道的位置封包（a[26] 聊天金鑰 → chat_who 由伺服器背書的名字與語音代號），比對戰友名單的語音代號。
--     名單只在打開戰友視窗、回到城鎮、收到「有變動」的無內容提示（城鎮頻道 f/<語音代號>）時才向伺服器讀；戰鬥中不讀。
--   * 防騷擾：每天最多送 day 次邀請；待回覆的邀請（送出 out、收到 inc）與戰友人數（max）有上限；被拒絕或被解除後，cool 小時內不能再邀請同一人；
--     對方的封鎖名單（存檔設定 set.blk，和聊天、語音共用）裡有我 → 送不出去（nope）；我封鎖的人送來的邀請不顯示。
--   * 正式站與 Beta 分開：每一列記下站別（env，依請求標頭 x-ol-client，和聊天金鑰同一套），各站只看得到自己的；Beta 只開放給測試帳號與 GM。
--   * 開放範圍：game_config 'friend'.on = { prod, beta }（all／tester／off）；沒有這一列時只有 Beta 站的測試員能用。正式公開＝把 prod 改成 all。
--   * 不涉資產、不發獎勵、沒有親密度；不寫 audit_log（社交關係不是資產）。
insert into public.game_config (k, v) values ('friend', jsonb_build_object(
    'on', jsonb_build_object('prod', 'off', 'beta', 'tester'),
    'max', 50,     -- 戰友人數上限
    'inc', 30,     -- 收到、還沒回覆的邀請上限（超過時別人送不進來）
    'out', 20,     -- 送出、還沒被回覆的邀請上限
    'day', 30,     -- 每天最多送出幾次邀請
    'cool', 72,    -- 被拒絕或被解除戰友後，多少小時內不能再邀請同一人
    'exp', 14      -- 沒有回覆的邀請幾天後失效
)) on conflict (k) do nothing;

create table if not exists public.friends (
    env     text not null,                      -- prod | beta
    user_id uuid not null references auth.users (id) on delete cascade,
    fid     uuid not null references auth.users (id) on delete cascade,
    at      timestamptz not null default now(),
    primary key (env, user_id, fid)
);
create index if not exists friends_fid on public.friends (env, fid);
create table if not exists public.friend_reqs (
    env      text not null,
    from_uid uuid not null references auth.users (id) on delete cascade,
    to_uid   uuid not null references auth.users (id) on delete cascade,
    st       text not null default 'p' check (st in ('p', 'x')), -- p 待回覆；x 被拒絕或被解除（at 起 cool 小時內 from 不能再邀請 to）
    at       timestamptz not null default now(),
    primary key (env, from_uid, to_uid)
);
create index if not exists friend_reqs_to on public.friend_reqs (env, to_uid, st);
create table if not exists public.friend_rl (     -- 每天送出的邀請數（每個帳號一列）
    user_id uuid primary key references auth.users (id) on delete cascade,
    d       date not null default current_date,
    n       integer not null default 0
);
alter table public.friends enable row level security;
alter table public.friend_reqs enable row level security;
alter table public.friend_rl enable row level security;
revoke all on public.friends, public.friend_reqs, public.friend_rl from public, anon, authenticated;

create or replace function public._fr_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'friend'), '{}'::jsonb)
$$;
-- 這個角色在這一站能不能用戰友（沒有設定＝只有 Beta 站的測試員與 GM）
create or replace function public._fr_on(p_role text, p_c jsonb, p_env text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(case p_c -> 'on' ->> p_env when 'all' then true when 'tester' then p_role in ('tester', 'gm') when 'off' then false end,
                    p_env = 'beta' and p_role in ('tester', 'gm'))
$$;
create or replace function public._fr_num(p_c jsonb, p_k text, p_d integer) returns integer
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_c -> p_k) = 'number' then greatest(floor((p_c ->> p_k)::numeric)::integer, 0) else p_d end
$$;
-- 帳號的語音代號（公開代號；沒有就建立一個，和 chat_key／voice 同一個公式）
create or replace function public._fr_vid(p_uid uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v text;
begin
    select i.vid into v from public.voice_ids i where i.user_id = p_uid;
    if v is null then
        insert into public.voice_ids (user_id, vid) values (p_uid, 'v' || left(md5(p_uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
        select i.vid into v from public.voice_ids i where i.user_id = p_uid;
    end if;
    return v;
end $$;
-- p_uid 的封鎖名單（存檔設定 set.blk：[[語音代號, 名字], …]）裡有沒有 p_vid
create or replace function public._fr_blk(p_uid uuid, p_vid text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select exists (select 1 from jsonb_array_elements(s.data -> 'set' -> 'blk') e where jsonb_typeof(e) = 'array' and e ->> 0 = p_vid)
                     from public.saves s where s.user_id = p_uid and jsonb_typeof(s.data -> 'set' -> 'blk') = 'array'), false)
$$;
-- 共同的身分檢查：回傳 null（可以用）或 { ok: false, reason }
create or replace function public._fr_gate(p_uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if not public._fr_on(p.role, public._fr_cfg(), public._chat_env()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    return null;
end $$;
-- 兩個帳號依固定順序上鎖（同一對同時操作時排隊；人數上限才準）
create or replace function public._fr_lock(a uuid, b uuid) returns void
language plpgsql volatile set search_path = '' as $$
begin
    perform pg_advisory_xact_lock(hashtextextended('fr:' || least(a, b)::text, 0));
    perform pg_advisory_xact_lock(hashtextextended('fr:' || greatest(a, b)::text, 0));
end $$;
-- 成為戰友（呼叫前已上鎖）：雙方都還有空位才成立；兩個方向的邀請一起清掉
create or replace function public._fr_make(p_me uuid, p_you uuid, p_env text, p_c jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare mx integer := public._fr_num(p_c, 'max', 50);
begin
    if exists (select 1 from public.friends f where f.env = p_env and f.user_id = p_me and f.fid = p_you) then return null; end if;
    if (select count(*) from public.friends f where f.env = p_env and f.user_id = p_me) >= mx then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if (select count(*) from public.friends f where f.env = p_env and f.user_id = p_you) >= mx then return jsonb_build_object('ok', false, 'reason', 'tfull'); end if;
    insert into public.friends (env, user_id, fid) values (p_env, p_me, p_you), (p_env, p_you, p_me) on conflict do nothing;
    delete from public.friend_reqs r where r.env = p_env and ((r.from_uid = p_me and r.to_uid = p_you) or (r.from_uid = p_you and r.to_uid = p_me));
    return null;
end $$;

-- 戰友名單：{ ok, me 自己的語音代號, max, fr: [[語音代號, 名字, 職業, JOB 等級, 最後上線（毫秒，到分）]], inc: [[語音代號, 名字, 職業, JOB 等級, 送出時間]], out: [[語音代號, 名字, 送出時間]] }
--   或 { ok: false, reason: banned | noname | off }。只讀。停權的人不出現；我封鎖的人送來的邀請不出現。
create or replace function public.friend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    ex  interval;
    bl  jsonb;
begin
    if g is not null then return g; end if;
    ex := make_interval(days => public._fr_num(c, 'exp', 14));
    select case when jsonb_typeof(s.data -> 'set' -> 'blk') = 'array' then s.data -> 'set' -> 'blk' end into bl from public.saves s where s.user_id = uid;
    bl := coalesce(bl, '[]'::jsonb);
    return jsonb_build_object('ok', true, 'max', public._fr_num(c, 'max', 50),
        'me', (select i.vid from public.voice_ids i where i.user_id = uid),
        'fr', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1),
                    floor(extract(epoch from date_trunc('minute', greatest(p.last_seen, (select max(k.at) from public.chat_keys k where k.user_id = f.fid and k.env = ev)))) * 1000)::bigint)
                order by p.name)
            from public.friends f join public.profiles p on p.id = f.fid join public.voice_ids i on i.user_id = f.fid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = f.fid) sv on true
            where f.env = ev and f.user_id = uid and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb),
        'inc', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, coalesce(sv.cl, 'knight'), coalesce(sv.lv, 1), floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.from_uid join public.voice_ids i on i.user_id = r.from_uid
            left join lateral (select case when coalesce(s.data ->> 'cls', '') ~ '^[a-z_]{1,16}$' then s.data ->> 'cls' end as cl,
                    case when jsonb_typeof(s.data -> 'job' -> (s.data ->> 'cls') -> 'lv') = 'number' then least(greatest(floor((s.data -> 'job' -> (s.data ->> 'cls') ->> 'lv')::numeric)::integer, 1), 99) end as lv
                from public.saves s where s.user_id = r.from_uid) sv on true
            where r.env = ev and r.to_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''
              and not exists (select 1 from jsonb_array_elements(bl) e where jsonb_typeof(e) = 'array' and e ->> 0 = i.vid)), '[]'::jsonb),
        'out', coalesce((select jsonb_agg(jsonb_build_array(i.vid, p.name, floor(extract(epoch from r.at) * 1000)::bigint) order by r.at desc)
            from public.friend_reqs r join public.profiles p on p.id = r.to_uid join public.voice_ids i on i.user_id = r.to_uid
            where r.env = ev and r.from_uid = uid and r.st = 'p' and r.at > now() - ex and not p.banned and coalesce(p.name, '') <> ''), '[]'::jsonb));
end $$;

-- 邀請成為戰友（依角色名稱；入口的名字都來自伺服器：聊天與城鎮＝chat_who、勇者榜＝rank_get、團本＝raid_members、勇者資訊＝char_view）。
--   對方剛好也邀請過我 → 直接成為戰友（st = friend）。
-- 回傳 { ok, st: sent | friend, v 對方的語音代號, n 名字 } 或 { ok: false, reason:
--   banned | noname | off | gone（找不到、停權、這一站不能用）| self | blocked（我封鎖了他）| nope（對方不接受）| wait（cool 小時內被拒絕或解除過）|
--   full（我的戰友滿了）| tfull（對方的戰友或待回覆邀請滿了）| outfull（我送出的邀請太多）| many（今天送太多次） }
create or replace function public.friend_req(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    p   public.profiles;
    r   public.friend_reqs;
    mv  text;
    tv  text;
    x   jsonb;
    k   integer;
begin
    if g is not null then return g; end if;
    if p_name is null or char_length(btrim(p_name)) not between 1 and 20 then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into p from public.profiles q where lower(q.name) = lower(btrim(p_name));
    if not found or p.banned or not public._fr_on(p.role, c, ev) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if p.id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform public._fr_lock(uid, p.id);
    mv := public._fr_vid(uid); tv := public._fr_vid(p.id);
    if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = p.id) then return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name); end if;
    if public._fr_blk(uid, tv) then return jsonb_build_object('ok', false, 'reason', 'blocked'); end if;
    if public._fr_blk(p.id, mv) then return jsonb_build_object('ok', false, 'reason', 'nope'); end if;
    -- 順便清掉這兩個人過期的邀請與冷卻
    delete from public.friend_reqs q where q.env = ev and (q.from_uid in (uid, p.id) or q.to_uid in (uid, p.id))
        and ((q.st = 'p' and q.at < now() - make_interval(days => public._fr_num(c, 'exp', 14))) or (q.st = 'x' and q.at < now() - make_interval(hours => public._fr_num(c, 'cool', 72))));
    -- 對方也邀請過我：直接成為戰友
    if exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = p.id and q.to_uid = uid and q.st = 'p') then
        x := public._fr_make(uid, p.id, ev, c);
        if x is not null then return x; end if;
        return jsonb_build_object('ok', true, 'st', 'friend', 'v', tv, 'n', p.name);
    end if;
    select * into r from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = p.id;
    if found and r.st = 'p' then return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name); end if; -- 已經送過（重送不重複計算）
    if found and r.st = 'x' then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = uid) >= public._fr_num(c, 'max', 50) then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    if (select count(*) from public.friends f where f.env = ev and f.user_id = p.id) >= public._fr_num(c, 'max', 50)
       or (select count(*) from public.friend_reqs q where q.env = ev and q.to_uid = p.id and q.st = 'p') >= public._fr_num(c, 'inc', 30) then
        return jsonb_build_object('ok', false, 'reason', 'tfull');
    end if;
    if (select count(*) from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.st = 'p') >= public._fr_num(c, 'out', 20) then return jsonb_build_object('ok', false, 'reason', 'outfull'); end if;
    insert into public.friend_rl as l (user_id, d, n) values (uid, current_date, 1)
        on conflict (user_id) do update set d = current_date, n = case when l.d = current_date then l.n + 1 else 1 end
        returning l.n into k;
    if k > public._fr_num(c, 'day', 30) then
        update public.friend_rl l set n = l.n - 1 where l.user_id = uid; -- 沒送出的不算
        return jsonb_build_object('ok', false, 'reason', 'many');
    end if;
    insert into public.friend_reqs (env, from_uid, to_uid, st, at) values (ev, uid, p.id, 'p', now());
    return jsonb_build_object('ok', true, 'st', 'sent', 'v', tv, 'n', p.name);
end $$;

-- 回覆與管理：p_vid 對方的語音代號、p_op = yes（接受他的邀請）| no（拒絕）| del（解除戰友）| cancel（收回我送出的邀請）。
-- 回傳最新的 friend_list()（加上 st：friend | none）；或 { ok: false, reason: banned | noname | off | bad | gone（沒有這份邀請／這個人）| full | tfull }
--   拒絕與解除：對方 cool 小時內不能再邀請我（被解除的一方不會因為重送邀請一直打擾對方）。
create or replace function public.friend_act(p_vid text, p_op text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    g   jsonb := public._fr_gate(uid);
    c   jsonb := public._fr_cfg();
    ev  text := public._chat_env();
    tu  uuid;
    x   jsonb;
    st  text := 'none';
begin
    if g is not null then return g; end if;
    if coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' or coalesce(p_op, '') not in ('yes', 'no', 'del', 'cancel') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select i.user_id into tu from public.voice_ids i where i.vid = p_vid;
    if tu is null or tu = uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._fr_lock(uid, tu);
    if p_op = 'yes' then
        if not exists (select 1 from public.friend_reqs q where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p'
                       and q.at > now() - make_interval(days => public._fr_num(c, 'exp', 14))) then
            if exists (select 1 from public.friends f where f.env = ev and f.user_id = uid and f.fid = tu) then st := 'friend';
            else return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
        else
            if not exists (select 1 from public.profiles q where q.id = tu and not q.banned) or public._fr_blk(tu, public._fr_vid(uid)) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
            x := public._fr_make(uid, tu, ev, c);
            if x is not null then return x; end if;
            st := 'friend';
        end if;
    elsif p_op = 'no' then
        update public.friend_reqs q set st = 'x', at = now() where q.env = ev and q.from_uid = tu and q.to_uid = uid and q.st = 'p';
    elsif p_op = 'del' then
        delete from public.friends f where f.env = ev and ((f.user_id = uid and f.fid = tu) or (f.user_id = tu and f.fid = uid));
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu;
        insert into public.friend_reqs as q (env, from_uid, to_uid, st, at) values (ev, tu, uid, 'x', now())
            on conflict (env, from_uid, to_uid) do update set st = 'x', at = now();
    else -- cancel
        delete from public.friend_reqs q where q.env = ev and q.from_uid = uid and q.to_uid = tu and q.st = 'p';
    end if;
    return public.friend_list() || jsonb_build_object('st', st);
end $$;

revoke execute on function public._fr_cfg(), public._fr_on(text, jsonb, text), public._fr_num(jsonb, text, integer), public._fr_vid(uuid), public._fr_blk(uuid, text),
    public._fr_gate(uuid), public._fr_lock(uuid, uuid), public._fr_make(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.friend_list(), public.friend_req(text), public.friend_act(text, text) from public, anon;
grant execute on function public.friend_list(), public.friend_req(text), public.friend_act(text, text) to authenticated;
-- @friend-end
commit;
notify pgrst, 'reload schema';
