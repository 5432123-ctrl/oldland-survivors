-- 遊戲內語音（冒險者酒館，LiveKit）的資料庫更新檔：由 tools/gen-patch-voice.mjs 從 supabase/schema.sql 產生，不要手改。
-- 全部是新增：啟用 pg_net（Supabase 內建的對外 HTTP 擴充，免費）、1 筆設定 voice（正式站關閉、Beta 只開放測試玩家）、4 張資料表、
-- 21 個函式；不修改任何既有函式、資料表或玩家資料；可重複執行。
-- LiveKit 金鑰不在這裡，由經營者另外存進 Vault（livekit_keys ＝「API 金鑰: 密鑰」，或 livekit_keys ＝ 密鑰＋livekit_api_key ＝ API 金鑰）。
-- 還原：patch-voice-rollback.sql
begin;
-- @voice-begin
-- ───────────────────────── 遊戲內語音「冒險者酒館」（LiveKit；2026-12-13 Beta） ─────────────────────────
-- 語音的傳輸交給自架的 LiveKit（wss://voice.oldland.tw）；資料庫只決定「誰、用什麼名字、可以進哪個房間、能做什麼」，以及營運管理。
--   * 進房憑證（LiveKit access token，HS256 JWT）由這裡用 LiveKit 的 API 金鑰簽發。金鑰放在 Supabase Vault（名稱 livekit_keys，
--     內容就是 livekit.yaml 裡 keys: 底下那一行「API 金鑰: 密鑰」），只有 security definer 函式讀得到，用戶端與 GM 介面都拿不到。
--   * 憑證的內容全部由伺服器決定：名字＝profiles.name、身分＝這個帳號的語音代號（voice_ids.vid，不公開帳號 id）、房間＝設定裡有的房間；
--     只能發布麥克風（不能開攝影機、分享螢幕、送資料訊息），不能改自己的名字與資料。同一個帳號再進房會把舊的連線擠掉。
--   * 拿不到憑證：沒登入、帳號停權（profiles.banned）、語音禁言（voice_bans）、這一站沒開放、沒有角色名稱、太頻繁（voice.rl）。
--   * 人數與成員：伺服器用管理憑證向 LiveKit 查詢（pg_net，非同步），結果快取在 voice_rooms；玩家查詢時順便更新（最多每 st 秒一次），
--     用戶端從頭到尾拿不到任何管理權限。更新時發現停權／禁言的人還在房間裡，就請 LiveKit 把他移出。
--   * 不錄音、不保存任何語音內容；只記錄簽發次數（限速）、檢舉與 GM 操作（audit_log）。
--   * 正式站與 Beta 的房間分開（LiveKit 房名 prod-tavern／beta-tavern）；開放對象依站別設定 voice.on = { prod, beta }（off／tester／all）。
--   * 之後的團本、隊伍、公會語音：在 voice.rooms 加房間，並在 _voice_can 加上資格檢查（例如團本成員），不需要改憑證的格式。
do $$ begin
    if exists (select 1 from pg_available_extensions where name = 'pg_net') then create extension if not exists pg_net; end if; -- 對外 HTTP（向 LiveKit 查人數、移出）；本機測試資料庫沒有就略過
end $$;
-- pg_net 的佇列（net.http_request_queue：送出前的請求，含 LiveKit 管理憑證）與回應（net._http_response：房內名單）：
-- Supabase 安裝 pg_net 時由平台的 supabase_admin 把 net 綱要授權給 anon／authenticated，專案的 postgres 收不回（不是授權者）。
-- 實際上用戶端碰不到：Data API 只開放 public、graphql_public（net／vault 回 PGRST106），沒有 pg_graphql，也不在 realtime 的 publication。
-- 另外三層保護：管理憑證只管單一房間（關房只有 roomCreate）、60 秒到期；佇列裡的請求送出就刪；回應讀完就刪（_voice_sync）。

insert into public.game_config (k, v) values ('voice', jsonb_build_object(
    'on', jsonb_build_object('prod', 'off', 'beta', 'tester'),
    'url', 'wss://voice.oldland.tw', 'api', 'https://voice.oldland.tw',
    'ttl', 180,            -- 憑證有效秒數（只用來進房；連線中的更新由 LiveKit 自己處理）。短一點：禁言前拿到的憑證能用的時間也短
    'st', 10,              -- 人數快取秒數（別人進出酒館的提示可以縮短到 2 秒）
    'rl', jsonb_build_array(3, 40), -- 限速：兩次簽發至少隔 3 秒、每小時最多 40 次
    'rooms', jsonb_build_object('tavern', jsonb_build_object('name', '冒險者酒館', 'max', 20))
)) on conflict (k) do nothing;
-- 2026-12-13：憑證效期 600 → 180 秒。只改還是舊預設值的設定，不覆蓋 GM 改過的值
do $$ begin
    if exists (select 1 from public.game_config where k = 'voice' and v ->> 'ttl' = '600') then
        perform set_config('ol.reason', '語音憑證效期 600 → 180 秒（縮短禁言前憑證可以重用的時間）', true);
        update public.game_config set v = jsonb_set(v, '{ttl}', '180'::jsonb) where k = 'voice' and v ->> 'ttl' = '600';
    end if;
end $$;

create table if not exists public.voice_ids (
    user_id    uuid primary key references auth.users (id) on delete cascade,
    vid        text not null unique,             -- 語音代號（v＋15 個十六進位字）：其他玩家看到的身分，不是帳號 id
    n_tok      integer not null default 0,       -- 累計簽發次數
    last_tok   timestamptz,                      -- 上次簽發
    hr_at      timestamptz,                      -- 限速：這一小時從什麼時候開始算
    hr_n       integer not null default 0,
    room       text,                             -- 上次簽發的 LiveKit 房名
    created_at timestamptz not null default now()
);
create table if not exists public.voice_bans (
    user_id uuid primary key references auth.users (id) on delete cascade,
    until   timestamptz,                         -- null = 永久
    reason  text,
    by_uid  uuid,
    at      timestamptz not null default now()
);
create table if not exists public.voice_reports (
    id       bigint generated always as identity primary key,
    env      text not null,
    room     text not null,
    reporter uuid not null references auth.users (id) on delete cascade,
    target   uuid not null references auth.users (id) on delete cascade,
    r_name   text,
    t_name   text,
    reason   text not null check (reason in ('abuse', 'harass', 'spam', 'noise', 'other')),
    note     text,
    state    text not null default 'open' check (state in ('open', 'done', 'dismissed')),
    gm_note  text,                               -- GM 的處理說明（玩家看不到）
    by_uid   uuid,
    done_at  timestamptz,
    at       timestamptz not null default now()
);
create index if not exists voice_reports_state on public.voice_reports (state, at desc);
create index if not exists voice_reports_rep on public.voice_reports (reporter, at desc);
create table if not exists public.voice_rooms (
    env   text not null,
    room  text not null,                         -- 設定裡的房間代號（tavern）
    n     integer not null default 0,            -- 人數
    ps    jsonb not null default '[]'::jsonb,    -- 成員 [[vid, 名字, 是不是 GM 0/1, 麥克風開著 0/1], …]
    at    timestamptz,                           -- 上次成功更新
    rq    bigint,                                -- 送出後還在等回應的 pg_net 請求
    rq_at timestamptz,
    err   text,                                  -- 上次更新失敗的原因（GM 看）
    primary key (env, room)
);
alter table public.voice_ids enable row level security;
alter table public.voice_bans enable row level security;
alter table public.voice_reports enable row level security;
alter table public.voice_rooms enable row level security;
revoke all on public.voice_ids, public.voice_bans, public.voice_reports, public.voice_rooms from anon, authenticated;

-- base64url（JWT 用，沒有 = 補位）
create or replace function public._b64u(p bytea) returns text
language sql immutable set search_path = '' as $$
    select translate(rtrim(replace(replace(encode(p, 'base64'), E'\n', ''), E'\r', ''), '='), '+/', '-_')
$$;
-- HMAC-SHA256：只用內建的 sha256（不依賴 pgcrypto，本機測試資料庫也能跑）；和 Node 的 crypto.createHmac('sha256') 逐位元相同（tools/test-voice.mjs）
create or replace function public._hmac256(p_key bytea, p_msg bytea) returns bytea
language plpgsql immutable set search_path = '' as $$
declare
    k  bytea := p_key;
    ip bytea;
    op bytea;
    i  integer;
begin
    if octet_length(k) > 64 then k := sha256(k); end if;
    k := k || decode(repeat('00', 64 - octet_length(k)), 'hex');
    ip := k; op := k;
    for i in 0..63 loop
        ip := set_byte(ip, i, get_byte(k, i) # 54);  -- 0x36
        op := set_byte(op, i, get_byte(k, i) # 92);  -- 0x5c
    end loop;
    return sha256(op || sha256(ip || p_msg));
end $$;
create or replace function public._jwt_hs256(p_claims jsonb, p_secret text) returns text
language plpgsql immutable set search_path = '' as $$
declare
    h text := public._b64u(convert_to('{"alg":"HS256","typ":"JWT"}', 'UTF8'));
    b text := public._b64u(convert_to(p_claims::text, 'UTF8'));
begin
    return h || '.' || b || '.' || public._b64u(public._hmac256(convert_to(p_secret, 'UTF8'), convert_to(h || '.' || b, 'UTF8')));
end $$;

-- LiveKit 的 API 金鑰：Vault 的 livekit_keys ＝「API 金鑰: 密鑰」（livekit.yaml 的 keys: 底下那一行，前後空白、引號不影響）。
--   回傳 [金鑰, 密鑰]；還沒設定（或本機測試資料庫沒有 Vault）回傳 null。本機測試資料庫用一個同名的假 vault.decrypted_secrets（tools/test-voice.mjs）
create or replace function public._voice_key() returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare
    s text;
    a text;
    m text[];
begin
    -- 兩種存法都可以：① livekit_keys ＝「API 金鑰: 密鑰」一行；② livekit_keys ＝ 只有密鑰，另存 livekit_api_key ＝ API 金鑰
    begin
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into s using 'livekit_keys';
        execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 order by created_at desc limit 1' into a using 'livekit_api_key';
    exception when others then s := null; a := null;
    end;
    s := btrim(regexp_replace(coalesce(s, ''), '["'']', '', 'g'), E' \t\r\n');
    a := btrim(regexp_replace(coalesce(a, ''), '["'']', '', 'g'), E' \t\r\n');
    m := regexp_match(s, '^([A-Za-z0-9_-]{3,64})\s*:\s*([A-Za-z0-9_+/=.-]{16,255})$');
    if m is null and a ~ '^[A-Za-z0-9_-]{3,64}$' and s ~ '^[A-Za-z0-9_+/=.-]{16,255}$' then m := array[a, s]; end if;
    return m;
end $$;
create or replace function public._voice_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'voice'), '{}'::jsonb)
$$;
-- 站別：prod｜beta（用戶端標頭 x-ol-client 的頻道；沒有標頭 = prod）
create or replace function public._voice_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
-- 這一站對這個角色開放了沒有
create or replace function public._voice_on(p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    with o as (select coalesce(case when jsonb_typeof(p_c -> 'on') = 'object' then p_c -> 'on' ->> public._voice_env() end, 'off') as m)
    select coalesce(o.m = 'all' or (o.m = 'tester' and p_role in ('tester', 'gm')), false) from o
$$;
-- 進這個房間的資格（第一版只有公共的酒館＝開放對象都可以；團本、隊伍語音之後在這裡加成員檢查）
create or replace function public._voice_can(p_uid uuid, p_room text, p_rc jsonb) returns boolean
language sql stable set search_path = '' as $$
    select p_uid is not null and jsonb_typeof(p_rc) = 'object' and coalesce(p_rc ->> 'kind', 'public') = 'public'
$$;
-- 語音禁言中？回傳到期時間（永久 = infinity），沒有 = null
create or replace function public._voice_ban(p_uid uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
    select coalesce(b.until, 'infinity'::timestamptz) from public.voice_bans b where b.user_id = p_uid and (b.until is null or b.until > now())
$$;

-- 向 LiveKit 送一個管理請求（RoomService 的 Twirp API；pg_net 在交易結束後才真的送出，不會卡住呼叫的人）。
--   管理憑證只活 60 秒、只在伺服器內部；回傳 pg_net 的請求編號，沒有 pg_net 或金鑰時回傳 null（本機測試資料庫裝一個假的 net.http_post）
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
    if k is null or g is null or coalesce(p_lkroom, '') !~ '^(prod|beta)-[a-z0-9]{1,16}$' or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return null; end if;
    tok := public._jwt_hs256(jsonb_build_object('iss', k[1], 'sub', 'oldland-db', 'nbf', t - 10, 'exp', t + 60, 'video', g), k[2]);
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 4000)' into rid
        using coalesce(c ->> 'api', 'https://voice.oldland.tw') || '/twirp/livekit.RoomService/' || p_fn, p_body,
              jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || tok);
    return rid;
end $$;
-- 請 LiveKit 把某人移出（兩站設定裡所有房間都送；人不在房間裡 LiveKit 只會回 not_found）。回傳送出幾個請求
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
            if public._voice_api('RemoveParticipant', ev || '-' || rk, jsonb_build_object('room', ev || '-' || rk, 'identity', v)) is not null then n := n + 1; end if;
        end loop;
    end loop;
    return n;
end $$;

-- 房間成員的快取：等待中的回應到了就寫回；太舊（超過 p_age 秒）就送出新的查詢。拿不到鎖（別人正在更新）就直接回傳快取，不等待。
--   回應裡發現停權／禁言的人，順便請 LiveKit 移出，也不列在成員裡。
create or replace function public._voice_sync(p_env text, p_room text, p_age numeric) returns public.voice_rooms
language plpgsql volatile security definer set search_path = '' as $$
declare
    r    public.voice_rooms;
    lk   text := p_env || '-' || p_room;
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

-- 玩家：語音狀態（進城時、每 30 秒、收到「有人進出酒館」的提示時；p_fresh = 提示觸發，快取超過 2 秒就更新）
-- 回傳 { ok, url, rooms: [{ k, name, n, max, ps: [[名字, GM 0/1, 麥克風 0/1], …], rq: 正在更新, at }], ban: 禁言到期（毫秒；永久 -1） }
--      { ok: false, reason: off（這一站還沒開放給你）| banned | nokey（伺服器還沒設定金鑰）}
create or replace function public.voice_status(p_fresh boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._voice_cfg();
    ve  text := public._voice_env();
    rk  text;
    r   public.voice_rooms;
    res jsonb := '[]'::jsonb;
    b   timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._voice_key() is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
        r := public._voice_sync(ve, rk, case when p_fresh then 2 else coalesce((c ->> 'st')::numeric, 10) end);
        res := res || jsonb_build_array(jsonb_build_object('k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'n', coalesce(r.n, 0), 'max', coalesce((c -> 'rooms' -> rk ->> 'max')::integer, 20),
            'ps', coalesce((select jsonb_agg(jsonb_build_array(e -> 1, e -> 2, e -> 3)) from jsonb_array_elements(r.ps) t(e)), '[]'::jsonb),
            'rq', r.rq is not null, 'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end));
    end loop;
    b := public._voice_ban(uid);
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'rooms', res,
        'ban', case when b is null then null when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end);
end $$;

-- 玩家：進房憑證（按下「加入語音」、斷線重新連線時）。p_room：設定裡的房間代號（tavern）
-- 回傳 { ok, url, token, room（LiveKit 房名）, vid, name, ttl }
--      { ok: false, reason: banned | off | noname | room | vban（until 毫秒；永久 -1）| nokey | slow（太快，sec 秒後再試）| many（這一小時太多次）| full }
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
    lk := ve || '-' || p_room;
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

-- 玩家：檢舉語音房間裡的人。p_vid：對方的語音代號（LiveKit 的 identity）；p_reason：abuse 辱罵／harass 騷擾／spam 洗頻／noise 噪音／other
--   只能檢舉 2 小時內和自己進過同一個房間的人；每人每 24 小時最多 10 次、同一個人 24 小時內只算一次。沒有錄音，GM 依檢舉與其他回報判斷。
-- 回傳 { ok } 或 { ok: false, reason: banned | bad | gone（找不到這個人）| self | dup | many }
create or replace function public.voice_report(p_vid text, p_reason text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    me  public.voice_ids;
    tg  public.voice_ids;
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'noise', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_vid, '') !~ '^v[0-9a-f]{15}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into me from public.voice_ids i where i.user_id = uid;
    select * into tg from public.voice_ids i where i.vid = p_vid;
    if tg.user_id is null or me.user_id is null or me.last_tok < now() - interval '2 hours' or tg.last_tok < now() - interval '2 hours' or tg.room is distinct from me.room then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if tg.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0));
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = tg.user_id and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note)
        values (public._voice_env(), coalesce(me.room, ''), uid, tg.user_id, p.name, (select x.name from public.profiles x where x.id = tg.user_id), p_reason, nt);
    return jsonb_build_object('ok', true);
end $$;

-- ── GM（營運管理 → 客服 → 語音）
-- 總覽：開放設定、金鑰與 pg_net 是否就緒、兩站房間的成員（含帳號）、待處理檢舉、禁言名單（打開分頁或按「重新整理」才查詢）
create or replace function public.gm_voice_list() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._voice_cfg();
    rk  text;
    ev  text;
    r   public.voice_rooms;
    rs  jsonb := '[]'::jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
            r := public._voice_sync(ev, rk, 2);
            rs := rs || jsonb_build_array(jsonb_build_object('env', ev, 'k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'max', c -> 'rooms' -> rk -> 'max', 'n', coalesce(r.n, 0), 'err', r.err, 'rq', r.rq is not null,
                'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end,
                'ps', coalesce((select jsonb_agg(jsonb_build_object('vid', q.e ->> 0, 'name', q.e ->> 1, 'gm', (q.e ->> 2)::integer, 'mic', (q.e ->> 3)::integer, 'uid', i.user_id))
                    from jsonb_array_elements(r.ps) q(e) left join public.voice_ids i on i.vid = q.e ->> 0), '[]'::jsonb)));
        end loop;
    end loop;
    return jsonb_build_object('ok', true, 'on', c -> 'on', 'key', public._voice_key() is not null,
        'net', to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is not null,
        'rooms', rs,
        'reports', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'env', x.env, 'room', x.room, 'reporter', x.reporter, 'target', x.target, 'r_name', x.r_name, 't_name', x.t_name,
            'reason', x.reason, 'note', x.note, 'state', x.state, 'gm_note', x.gm_note, 'at', x.at,
            'n7', (select count(*) from public.voice_reports y where y.target = x.target and y.at > now() - interval '7 days'),
            'ban', (select coalesce(b.until::text, 'forever') from public.voice_bans b where b.user_id = x.target and (b.until is null or b.until > now()))) order by x.id desc)
            from (select * from public.voice_reports v where v.state = 'open' or v.at > now() - interval '3 days' order by v.id desc limit 100) x), '[]'::jsonb),
        'bans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.voice_bans b where b.until is null or b.until > now()), '[]'::jsonb));
end $$;
-- 禁言：p_hours > 0 ＝ 幾小時（最多一年）；-1 ＝ 永久；0 ＝ 解除。禁言時立刻請 LiveKit 把人移出。必填原因
create or replace function public.gm_voice_ban(p_uid uuid, p_hours integer, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rs text := nullif(btrim(coalesce(p_reason, '')), '');
    o  public.voice_bans;
    n  integer := 0;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or p_hours is null or p_hours < -1 or p_hours > 8784 or rs is null or char_length(rs) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not exists (select 1 from public.profiles p where p.id = p_uid) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into o from public.voice_bans b where b.user_id = p_uid;
    if p_hours = 0 then
        delete from public.voice_bans b where b.user_id = p_uid;
    else
        insert into public.voice_bans (user_id, until, reason, by_uid, at) values (p_uid, case when p_hours = -1 then null else now() + make_interval(hours => p_hours) end, rs, auth.uid(), now())
            on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_uid = excluded.by_uid, at = excluded.at;
        n := public._voice_kick(p_uid);
    end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), case when p_hours = 0 then 'voice_unban' else 'voice_ban' end, p_uid,
        jsonb_build_object('hours', p_hours, 'reason', rs, 'from', case when o.user_id is null then null else jsonb_build_object('until', o.until, 'reason', o.reason) end, 'kick', n));
    return jsonb_build_object('ok', true, 'kick', n);
end $$;
-- 踢出（不禁言，對方可以馬上再進來；用在掛機、誤開麥這類情況）
create or replace function public.gm_voice_kick(p_uid uuid, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or char_length(coalesce(p_reason, '')) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := public._voice_kick(p_uid);
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_kick', p_uid, jsonb_build_object('reason', nullif(btrim(coalesce(p_reason, '')), ''), 'n', n));
    return jsonb_build_object('ok', n > 0, 'n', n, 'reason', case when n = 0 then 'nokey' end);
end $$;
-- 清空房間（緊急停用時用：請 LiveKit 關閉房間，所有人立刻斷線；之後要不要再開放看 voice.on）。必填原因
create or replace function public.gm_voice_close(p_env text, p_room text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare rid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env is null or p_env not in ('prod', 'beta') or coalesce(p_room, '') !~ '^[a-z0-9]{1,16}$' or nullif(btrim(coalesce(p_reason, '')), '') is null or char_length(p_reason) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    rid := public._voice_api('DeleteRoom', p_env || '-' || p_room, jsonb_build_object('room', p_env || '-' || p_room));
    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = p_env and vr.room = p_room;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_close', null, jsonb_build_object('env', p_env, 'room', p_room, 'reason', btrim(p_reason), 'sent', rid is not null));
    return jsonb_build_object('ok', rid is not null, 'reason', case when rid is null then 'nokey' end);
end $$;
-- 開放設定（依站別 off／tester／all）。設定變更另外記在 config_log（原因一起記）
create or replace function public.gm_voice_set(p_site text, p_mode text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') or nullif(btrim(coalesce(p_reason, '')), '') is null or char_length(p_reason) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'voice' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    insert into public.game_config (k, v) values ('voice', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_voice_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on', 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;
-- 檢舉處理：done 已處理／dismissed 不成立／open 重新打開；p_note 是 GM 自己看的說明
create or replace function public.gm_voice_report_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r public.voice_reports;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'done', 'dismissed') or char_length(coalesce(p_note, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.voice_reports x where x.id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    update public.voice_reports x set state = p_state, gm_note = nullif(btrim(coalesce(p_note, '')), ''), by_uid = auth.uid(), done_at = case when p_state = 'open' then null else now() end where x.id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'voice_report_set', r.target, jsonb_build_object('id', p_id, 'state', p_state, 'from', r.state));
    return jsonb_build_object('ok', true);
end $$;

-- 禁言／停權後的守門（不靠玩家觸發）：禁言前拿到的憑證在效期內還能直接連上 LiveKit。
--   效期有兩種：我們發的 ttl 秒，以及連線中 LiveKit 自己換發的憑證（固定 10 分鐘，不受 ttl 影響）。
--   所以最近 max(ttl, 600) + 60 秒內有語音禁言（voice_ban）或帳號停權（set_banned，banned = true）時，pg_cron 每 15 秒呼叫一次：查兩站各房間的名單，
--   名單裡被禁言／停權的人由 _voice_sync 移出（帳號停權的人也因此會被移出語音）。平常沒有禁言時只做一次索引查詢，不向 LiveKit 送請求。
--   回傳這次查了幾個房間
create or replace function public._voice_guard() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._voice_cfg();
    ttl integer := greatest(60, least(coalesce((c ->> 'ttl')::integer, 600), 3600));
    ev  text;
    rk  text;
    n   integer := 0;
begin
    if not exists (select 1 from public.audit_log a where a.action in ('voice_ban', 'set_banned') and a.at > now() - make_interval(secs => greatest(ttl, 600) + 60)
                   and (a.action = 'voice_ban' or a.detail ->> 'banned' = 'true')) then return 0; end if;
    for ev in select unnest(array['prod', 'beta']) loop
        for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) loop
            perform public._voice_sync(ev, rk, 0);
            n := n + 1;
        end loop;
    end loop;
    return n;
end $$;
-- 壓測用的 GM 測試憑證函式（gm_voice_test_tokens）：2026-12-13 壓測完成後移除（需要時見 git 歷史 f188363）
drop function if exists public.gm_voice_test_tokens(text, integer);

revoke execute on function public._b64u(bytea), public._hmac256(bytea, bytea), public._jwt_hs256(jsonb, text), public._voice_key(), public._voice_cfg(), public._voice_env(),
    public._voice_on(text, jsonb), public._voice_can(uuid, text, jsonb), public._voice_ban(uuid), public._voice_api(text, text, jsonb), public._voice_kick(uuid), public._voice_guard(), public._voice_sync(text, text, numeric) from public, anon, authenticated;
revoke execute on function public.voice_status(boolean), public.voice_token(text), public.voice_report(text, text, text), public.gm_voice_list(), public.gm_voice_ban(uuid, integer, text),
    public.gm_voice_kick(uuid, text), public.gm_voice_close(text, text, text), public.gm_voice_set(text, text, text), public.gm_voice_report_set(bigint, text, text) from public, anon;
grant execute on function public.voice_status(boolean), public.voice_token(text), public.voice_report(text, text, text), public.gm_voice_list(), public.gm_voice_ban(uuid, integer, text),
    public.gm_voice_kick(uuid, text), public.gm_voice_close(text, text, text), public.gm_voice_set(text, text, text), public.gm_voice_report_set(bigint, text, text) to authenticated;
-- 守門排程（pg_cron，Supabase 內建、免費；沒有 pg_cron 的環境例如本機測試資料庫就略過）。同名排程會覆蓋，重複執行沒關係。
--   voice-ban-guard：每 15 秒呼叫 _voice_guard（平常只做一次索引查詢）；voice-ban-guard-clean：每天清掉兩天前的執行紀錄（cron.job_run_details）
do $$ begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        create extension if not exists pg_cron;
        perform cron.schedule('voice-ban-guard', '15 seconds', 'select public._voice_guard()');
        perform cron.schedule('voice-ban-guard-clean', '23 4 * * *', $c$delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname in ('voice-ban-guard', 'voice-ban-guard-clean')) and end_time < now() - interval '2 days'$c$);
    end if;
end $$;
-- @voice-end
commit;
notify pgrst, 'reload schema';
