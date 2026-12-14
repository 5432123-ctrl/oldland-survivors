-- 社群安全（對外封測前，2026-12-14 Beta）的資料庫更新檔：由 tools/gen-patch-social.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：設定 chat（金鑰效期與限速）、資料表 chat_keys（聊天金鑰登記）／chat_bans（文字禁言）、voice_reports 的 src／ev 欄位（文字檢舉共用語音檢舉表）、
--   函式 chat_key／chat_who／chat_words／chat_report／gm_chat_ban／run_bc（＋3 個內部函式）。
-- 修改：voice_report（沒進過語音的人不能被語音檢舉；同一人 24 小時一次只看語音檢舉）、gm_voice_list（多回傳文字檢舉的來源與證據、文字禁言名單）。
-- 不修改玩家的存檔、資產、帳號；既有的語音檢舉 src 預設為 voice。可重複執行。還原：patch-social-rollback.sql
begin;
-- @social-begin
-- ───────────────────────── 社群安全：聊天身分、戰報、封鎖・檢舉・禁言（對外封測前；2026-12-14 Beta） ─────────────────────────
-- 城鎮聊天走公開的 MQTT 中繼（src/net.js）：任何人不必開遊戲就能往頻道送任何東西，所以「誰說的」不能看封包裡的名字，要能驗證。
--   * 金鑰登記（chat_key）：每個用戶端每次開頁自己產生一把簽章金鑰（WebCrypto ECDSA P-256；私鑰不能匯出、不離開瀏覽器），
--     把公鑰交給伺服器。伺服器把它綁定到「這個帳號、這次連線的大廳代號（net.js 的 id）、這一站」，回傳金鑰代號 kid（預設 3 小時有效）。
--   * 聊天訊息帶 kid 與簽章（內容＝站別｜kid｜大廳代號｜時間｜文字）；位置封包帶 kid。收到的人用 chat_who 批次查 kid 的登記
--     （角色名稱、是不是 GM、公鑰、大廳代號；只在非戰鬥畫面查、結果快取），在本機驗章。顯示的名字與 GM 標記一律來自這裡，不看封包。
--     → 冒用別人或 GM：簽不出別人的訊息（沒有對方的私鑰）；把別人的 kid 抄進自己的位置封包，大廳代號對不上。
--     → 同一個大廳代號，同時只屬於一個帳號（別人登記過、還沒過期就拒絕）。
--   * 禁言（chat_bans）：照樣登記金鑰（城鎮裡照樣看得到人），別人查到的登記帶 m = 1 → 訊息不顯示（改過的用戶端繼續送也一樣）。停權（profiles.banned）查不到。
--   * 不保存任何聊天內容。只有玩家檢舉時，檢舉人附上的對方訊息（含簽章）連同伺服器登記的公鑰存進檢舉紀錄（voice_reports，src = chat），
--     GM 在營運介面用公鑰驗章（確定是對方送的、沒被改過）；處理完 30 天後清掉附件。金鑰登記過期 3 天後刪除。
--   * 戰報（通關／撐了多久）改由伺服器寫進世界廣播（run_bc：只承認伺服器結算過的場次與伺服器採用的遊玩秒數），用戶端不再自己喊。
--   * 正式站與 Beta：大廳頻道分開（用戶端 town1／beta1），金鑰也依站別登記與查詢；Beta 的金鑰只發給測試玩家與 GM（Beta 城鎮本來就只給他們）。
--   * 封鎖名單在用戶端（存檔設定 set.blk，跟著帳號同步），文字聊天與語音共用同一份，以語音代號（voice_ids.vid）辨識——不公開帳號 id。
--   * 文字過濾：用戶端依 chat_words（和角色名稱共用的 banned_words）把不雅字遮成＊；遮罩在「收到的人」那邊做，改過的用戶端也繞不過。
insert into public.game_config (k, v) values ('chat', jsonb_build_object(
    'ttl', 10800,                     -- 金鑰有效秒數（用戶端剩 1 小時就換新的；戰鬥中不換）
    'rl', jsonb_build_array(2, 40)    -- 限速：兩次登記至少隔 2 秒、每小時最多 40 次（重新整理頁面、換分頁都會登記一次）
)) on conflict (k) do nothing;

create table if not exists public.chat_keys (
    kid     text primary key,                    -- k＋15 個十六進位字（其他玩家看到的只有這個）
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null,                       -- prod | beta
    nid     text not null,                       -- 這次連線的大廳代號
    pub     text not null,                       -- 公鑰：P-256 未壓縮點 65 bytes 的 base64url（87 字）
    at      timestamptz not null default now(),
    exp     timestamptz not null
);
create index if not exists chat_keys_user on public.chat_keys (user_id, at desc);
create index if not exists chat_keys_nid on public.chat_keys (env, nid);
create index if not exists chat_keys_exp on public.chat_keys (exp);
create table if not exists public.chat_bans (
    user_id uuid primary key references auth.users (id) on delete cascade,
    until   timestamptz,                         -- null = 永久
    reason  text,
    by_uid  uuid,
    at      timestamptz not null default now()
);
alter table public.chat_keys enable row level security;
alter table public.chat_bans enable row level security;
revoke all on public.chat_keys, public.chat_bans from anon, authenticated;
-- 檢舉共用語音的檢舉表與 GM 分頁：src 來源（voice 語音／chat 文字）、ev 文字檢舉的證據
alter table public.voice_reports add column if not exists src text not null default 'voice';
alter table public.voice_reports add column if not exists ev jsonb;
do $$ begin
    if not exists (select 1 from pg_constraint where conname = 'voice_reports_src_chk') then
        alter table public.voice_reports add constraint voice_reports_src_chk check (src in ('voice', 'chat'));
    end if;
end $$;

create or replace function public._chat_env() returns text
language sql stable set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end
$$;
create or replace function public._chat_ban(p_uid uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
    select coalesce(b.until, 'infinity'::timestamptz) from public.chat_bans b where b.user_id = p_uid and (b.until is null or b.until > now())
$$;
-- 公鑰格式：P-256 未壓縮點（0x04 開頭、65 bytes）的 base64url
create or replace function public._chat_pub_ok(p text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare b bytea;
begin
    if coalesce(p, '') !~ '^[A-Za-z0-9_-]{87}$' then return false; end if;
    b := decode(translate(p, '-_', '+/') || '=', 'base64');
    return octet_length(b) = 65 and get_byte(b, 0) = 4;
exception when others then return false;
end $$;

-- 登記聊天金鑰：p_pub 公鑰、p_nid 大廳代號。回傳 { ok, kid, vid, n 角色名稱, g 是不是 GM, m 文字禁言到期（毫秒；-1 = 永久；0 = 沒有）, exp, now（毫秒，用戶端拿來校正時鐘） }
--   或 { ok: false, reason: banned | noname | off（Beta 只給測試玩家）| bad | slow | many | nid（大廳代號被別人用了） }
--   文字禁言中照樣登記：金鑰也是城鎮裡顯示名字的依據（禁言只是不能說話，不是從城鎮消失）；別人查到的登記帶 m = 1，訊息一律不顯示。
create or replace function public.chat_key(p_pub text, p_nid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._chat_env();
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'chat'), '{}'::jsonb);
    rl  jsonb;
    b   timestamptz;
    l0  timestamptz;
    nh  integer;
    vd  text;
    ttl integer;
    kd  text;
    ex  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if ev = 'beta' and p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' or not public._chat_pub_ok(p_pub) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    b := public._chat_ban(uid);
    perform pg_advisory_xact_lock(hashtextextended('chatkey:' || uid::text, 0)); -- 同一個帳號同時登記兩次時排隊，限速才準
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[2, 40]'::jsonb end;
    select max(k.at), count(*) into l0, nh from public.chat_keys k where k.user_id = uid and k.at > now() - interval '1 hour';
    if l0 > now() - make_interval(secs => (rl ->> 0)::numeric) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if nh >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if exists (select 1 from public.chat_keys k where k.env = ev and k.nid = p_nid and k.exp > now() and k.user_id <> uid) then return jsonb_build_object('ok', false, 'reason', 'nid'); end if;
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select i.vid into vd from public.voice_ids i where i.user_id = uid;
    ttl := greatest(600, least(coalesce((c ->> 'ttl')::integer, 10800), 86400));
    kd := 'k' || left(md5(uid::text || ':' || p_pub || ':' || clock_timestamp()::text || ':' || random()::text), 15);
    ex := now() + make_interval(secs => ttl);
    insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values (kd, uid, ev, p_nid, p_pub, ex);
    delete from public.chat_keys k where k.exp < now() - interval '3 days'; -- 順便清掉過期 3 天以上的（檢舉只能附 3 天內的訊息）
    return jsonb_build_object('ok', true, 'kid', kd, 'vid', vd, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
        'm', case when b is null then 0 when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end,
        'exp', floor(extract(epoch from ex) * 1000)::bigint, 'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
end $$;

-- 查別人的金鑰登記：[kid, …]（最多 24 個）→ 每個回傳 { k, v 語音代號, n 角色名稱, g GM 0/1, m 文字禁言中 0/1, p 公鑰, i 大廳代號, x 到期（毫秒） }，
--   查不到（不存在、別的站、過期、停權、沒有名字）是 null。只看和呼叫者同一站的。禁言中的人照樣查得到（城鎮裡看得到人），用戶端看到 m = 1 就不顯示他的訊息。
create or replace function public.chat_who(p_kids jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_kids) <> 'array' or jsonb_array_length(p_kids) > 24 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_build_object('k', k.kid, 'v', i.vid, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
                    'm', case when public._chat_ban(k.user_id) is null then 0 else 1 end, 'p', k.pub, 'i', k.nid,
                    'x', floor(extract(epoch from k.exp) * 1000)::bigint)
                from public.chat_keys k join public.profiles p on p.id = k.user_id join public.voice_ids i on i.user_id = k.user_id
                where jsonb_typeof(x) = 'string' and k.kid = x #>> '{}' and k.env = public._chat_env() and k.exp > now()
                  and not p.banned and coalesce(p.name, '') <> ''
            ) order by o) from jsonb_array_elements(p_kids) with ordinality t(x, o)), '[]'::jsonb) end
$$;

-- 聊天的不雅字（和角色名稱共用 banned_words 的 bad 類；reserved 類只用在名字）。v = 清單的雜湊，用戶端沒變就不用重抓
create or replace function public.chat_words() returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null then '{}'::jsonb else
        (select jsonb_build_object('v', left(md5(coalesce(string_agg(w.word, '|' order by w.word), '')), 12), 'w', coalesce(jsonb_agg(w.word order by w.word), '[]'::jsonb))
         from public.banned_words w where w.kind = 'bad') end
$$;

-- 檢舉一則聊天：p_kid 對方的金鑰代號、p_reason abuse 辱罵／harass 騷擾／spam 洗頻／other、p_note 補充（選填，200 字）、
--   p_ev 對方的訊息 [{ k, i, t, m, s }, …]（1～6 則，原封不動的簽章訊息）。伺服器另外記下登記的公鑰，GM 用它驗章（檢舉人捏造不了內容）。
--   限制：同一站、3 天內登記的金鑰；檢舉人自己要在這一站登記過金鑰（看得到聊天的人）；同一人 24 小時一次；每人每 24 小時最多 10 次（和語音合計）。
-- 回傳 { ok } 或 { ok: false, reason: banned | bad | gone | self | dup | many }
create or replace function public.chat_report(p_kid text, p_reason text, p_note text, p_ev jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    k   public.chat_keys;
    ev  text := public._chat_env();
    nt  text := nullif(btrim(regexp_replace(coalesce(p_note, ''), '\s+', ' ', 'g')), '');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p_reason, '') not in ('abuse', 'harass', 'spam', 'other') or char_length(coalesce(nt, '')) > 200 or coalesce(p_kid, '') !~ '^k[0-9a-f]{15}$'
       or jsonb_typeof(p_ev) <> 'array' or jsonb_array_length(p_ev) not between 1 and 6
       or exists (select 1 from jsonb_array_elements(p_ev) e(m) where jsonb_typeof(m) <> 'object' or m ->> 'k' is distinct from p_kid
                  or coalesce(m ->> 'i', '') !~ '^[a-z0-9]{1,16}$' or jsonb_typeof(m -> 't') <> 'number' or jsonb_typeof(m -> 'm') <> 'string' or char_length(m ->> 'm') > 60
                  or coalesce(m ->> 's', '') !~ '^[A-Za-z0-9_-]{40,120}$' or exists (select 1 from jsonb_object_keys(m) x where x not in ('v', 'k', 'i', 't', 'm', 's'))) then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select * into k from public.chat_keys x where x.kid = p_kid and x.env = ev and x.at > now() - interval '3 days';
    if not found or not exists (select 1 from public.chat_keys x where x.user_id = uid and x.env = ev and x.at > now() - interval '1 day') then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if k.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0)); -- 和語音檢舉同一把鎖：每天的次數合計
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = k.user_id and r.src = 'chat' and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note, src, ev)
        values (ev, 'town', uid, k.user_id, p.name, (select x.name from public.profiles x where x.id = k.user_id), p_reason, nt, 'chat',
                jsonb_build_object('kid', k.kid, 'nid', k.nid, 'pub', k.pub, 'env', k.env, 'ka', floor(extract(epoch from k.at) * 1000)::bigint, 'msgs', p_ev));
    update public.voice_reports r set ev = null where r.ev is not null and r.state <> 'open' and r.done_at < now() - interval '30 days'; -- 隱私：處理完 30 天的證據順便清掉
    return jsonb_build_object('ok', true);
end $$;

-- GM：文字禁言。p_hours > 0 ＝ 幾小時（最多一年）；-1 ＝ 永久；0 ＝ 解除。用戶端最晚 5 分鐘內重新查到 m = 1（GM 介面另外發提示，大家立刻重查）。必填原因
create or replace function public.gm_chat_ban(p_uid uuid, p_hours integer, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rs text := nullif(btrim(coalesce(p_reason, '')), '');
    o  public.chat_bans;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_uid is null or p_hours is null or p_hours < -1 or p_hours > 8784 or rs is null or char_length(rs) > 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not exists (select 1 from public.profiles p where p.id = p_uid) then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into o from public.chat_bans b where b.user_id = p_uid;
    if p_hours = 0 then
        delete from public.chat_bans b where b.user_id = p_uid;
    else
        insert into public.chat_bans (user_id, until, reason, by_uid, at) values (p_uid, case when p_hours = -1 then null else now() + make_interval(hours => p_hours) end, rs, auth.uid(), now())
            on conflict (user_id) do update set until = excluded.until, reason = excluded.reason, by_uid = excluded.by_uid, at = excluded.at;
    end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), case when p_hours = 0 then 'chat_unban' else 'chat_ban' end, p_uid,
        jsonb_build_object('hours', p_hours, 'reason', rs, 'from', case when o.user_id is null then null else jsonb_build_object('until', o.until, 'reason', o.reason) end));
    return jsonb_build_object('ok', true);
end $$;

-- 戰報：結算完成後用戶端呼叫一次（結算畫面，不在戰鬥中），回傳 { ok, bc 廣播編號 }；用戶端拿到編號就在大廳頻道發提示（和掉寶廣播同一條路）。
--   * 只承認伺服器的紀錄：自己的場次、10 分鐘內結算、不是測試場次、結束方式是 win／dead／retreat；時間用伺服器採用的遊玩秒數（runs.play_s）。
--   * 站別：場次開始的站要和這次請求的站相同（Beta 的戰報不會出現在正式站）。
--   * 一般玩家走 _bc_add（role = player、沒有停權）；測試帳號／GM 只在 Beta 廣播（和二轉廣播相同）。ukey = run:<場次>：重送不重複。
--   * 任何錯誤都回 ok = false，不影響結算本身。
create or replace function public.run_bc(p_run uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.runs;
    pr  public.profiles;
    ev  text := public._chat_env();
    d   jsonb;
    i   bigint;
begin
    if uid is null or p_run is null then return jsonb_build_object('ok', false); end if;
    select * into r from public.runs x where x.id = p_run and x.user_id = uid;
    if not found or r.settled_at is null or r.settled_at < now() - interval '10 minutes' or r.is_test or coalesce(r.outcome, '') not in ('win', 'dead', 'retreat')
       or coalesce(r.env, 'prod') <> ev then return jsonb_build_object('ok', false); end if;
    select * into pr from public.profiles where id = uid;
    if not found or pr.banned then return jsonb_build_object('ok', false); end if;
    d := jsonb_build_object('dg', r.dungeon, 'df', r.diff, 'w', r.outcome = 'win', 't', greatest(0, coalesce(r.play_s, 0)), 'c', r.cls);
    if pr.role = 'player' then
        i := public._bc_add(uid, 'run', 'run:' || p_run, d);
    elsif ev = 'beta' then
        insert into public.world_bc (env, kind, ukey, user_id, data) values (ev, 'run', 'run:' || p_run, uid, d || jsonb_build_object('n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
    end if;
    return jsonb_build_object('ok', i is not null, 'bc', i);
exception when others then return jsonb_build_object('ok', false);
end $$;

revoke execute on function public._chat_env(), public._chat_ban(uuid), public._chat_pub_ok(text) from public, anon, authenticated;
revoke execute on function public.chat_key(text, text), public.chat_who(jsonb), public.chat_words(), public.chat_report(text, text, text, jsonb), public.gm_chat_ban(uuid, integer, text), public.run_bc(uuid) from public, anon;
grant execute on function public.chat_key(text, text), public.chat_who(jsonb), public.chat_words(), public.chat_report(text, text, text, jsonb), public.gm_chat_ban(uuid, integer, text), public.run_bc(uuid) to authenticated;
-- @social-end

-- ── 語音段落裡改過的函式（和 schema.sql 的 @voice 段落相同）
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
    -- 2026-12-14（社群安全）：文字聊天也會建立語音代號（封鎖名單共用），沒進過語音的人 last_tok／room 是空的 → 一律算「不在同一個房間」
    if tg.user_id is null or me.user_id is null or me.last_tok is null or tg.last_tok is null or me.last_tok < now() - interval '2 hours' or tg.last_tok < now() - interval '2 hours' or tg.room is distinct from me.room then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if tg.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    perform pg_advisory_xact_lock(hashtextextended('vrep:' || uid::text, 0));
    if exists (select 1 from public.voice_reports r where r.reporter = uid and r.target = tg.user_id and r.src = 'voice' and r.at > now() - interval '24 hours') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if (select count(*) from public.voice_reports r where r.reporter = uid and r.at > now() - interval '24 hours') >= 10 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    insert into public.voice_reports (env, room, reporter, target, r_name, t_name, reason, note)
        values (public._voice_env(), coalesce(me.room, ''), uid, tg.user_id, p.name, (select x.name from public.profiles x where x.id = tg.user_id), p_reason, nt);
    return jsonb_build_object('ok', true);
end $$;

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
        -- 2026-12-14（社群安全）：文字聊天的檢舉也在這張表（src = chat，ev = 檢舉人附上的訊息＋伺服器登記的公鑰，GM 介面在瀏覽器裡驗章）；文字禁言另外列（cbans）
        'reports', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'env', x.env, 'room', x.room, 'reporter', x.reporter, 'target', x.target, 'r_name', x.r_name, 't_name', x.t_name,
            'reason', x.reason, 'note', x.note, 'state', x.state, 'gm_note', x.gm_note, 'at', x.at, 'src', x.src, 'ev', x.ev,
            'n7', (select count(*) from public.voice_reports y where y.target = x.target and y.at > now() - interval '7 days'),
            'ban', (select coalesce(b.until::text, 'forever') from public.voice_bans b where b.user_id = x.target and (b.until is null or b.until > now())),
            'cban', (select coalesce(b.until::text, 'forever') from public.chat_bans b where b.user_id = x.target and (b.until is null or b.until > now()))) order by x.id desc)
            from (select * from public.voice_reports v where v.state = 'open' or v.at > now() - interval '3 days' order by v.id desc limit 100) x), '[]'::jsonb),
        'bans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.voice_bans b where b.until is null or b.until > now()), '[]'::jsonb),
        'cbans', coalesce((select jsonb_agg(jsonb_build_object('uid', b.user_id, 'name', (select p.name from public.profiles p where p.id = b.user_id), 'until', b.until, 'reason', b.reason, 'at', b.at) order by b.at desc)
            from public.chat_bans b where b.until is null or b.until > now()), '[]'::jsonb));
end $$;
commit;
notify pgrst, 'reload schema';
