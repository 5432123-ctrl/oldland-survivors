-- OLDLAND Survivors 資料庫更新：非同步 PVP 競技場＋通用稱號收藏。由 tools/gen-patch-pvp.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。
-- 套用後：正式站（內測服）關閉、Beta 站只開放測試玩家／GM。驗證服務的金鑰另外用 node tools/pvp/pvp-key.mjs 產生（資料庫只存雜湊）。
-- 既有函式只換 gm_ops_set（營運管理中心可以個別暫停「pvp」）。
begin;

-- @title-begin
-- ───────────────────────── 通用稱號收藏（2026-12-23 Beta；競技場每週排名是第一個來源） ─────────────────────────
-- 稱號是榮譽，不帶任何戰鬥屬性：這裡只記「誰在哪一站擁有哪個稱號、到什麼時候、現在戴哪一個」，不寫進存檔（saves.data），
-- 戰鬥、結算、存檔檢查都讀不到它。之後的副本成就、世界 BOSS、節慶、封測紀念、公會戰、攻城戰都呼叫 _title_grant 發放，不必各做一套。
--   * 稱號定義在 game_config 'titles'.defs = { 代碼: { n 名稱, c 顏色, t 階級（排序用）, src 取得方式 } }；不在定義裡的代碼發不出去。
--   * title_owned：收藏（每個帳號・站別・稱號一列）。exp_at = null 是永久；限時稱號到期後這一列留著（收藏與取得次數都保留），只是不能佩戴。
--     再次取得同一個限時稱號＝期限更新成較晚的那個；永久稱號不會被限時的蓋回去。
--   * title_log：每一次取得的紀錄（永久保留）。同一個來源憑證（ref，例如 pvp:2026-12-21）只發一次——發放可以安全重跑。
--   * title_worn：目前佩戴的（每個帳號・站別最多一列）。切換職業不影響；到期的在 title_list 時順手拿掉。
--     所有讀取佩戴稱號的地方都用 _title_live（到期、定義被移除、功能關閉＝沒有佩戴），不依賴清理的時機。
--   * 別人看得到：村莊連線是公開的轉送頻道，所以佩戴的稱號附上伺服器發的展示憑證（title_tok），看到的人批次交給 title_show_ok 核對——
--     伺服器同時確認「這個名字的人現在真的戴著這個稱號」與「憑證是伺服器為這個名字・稱號簽的（今天或昨天）」。不收也不回傳帳號編號。
--   * Beta 與內測服共用資料庫：收藏、佩戴都分站別（env）；Beta 測試拿到的稱號不會出現在內測服。
--   * 開關：game_config 'titles'.on = { prod, beta }（off｜tester｜all），正式站預設 off。
insert into public.game_config (k, v) values ('titles', '{"on":{"prod":"off","beta":"tester"},"defs":{"pvp1":{"n":"奧蘭德戰神","c":"#ffcf4a","t":5,"src":"競技場每週排名第 1 名"},"pvp2":{"n":"不敗戰將","c":"#ff6a5a","t":4,"src":"競技場每週排名第 2～3 名"},"pvp3":{"n":"榮耀鬥士","c":"#c98aff","t":3,"src":"競技場每週排名第 4～10 名"},"pvp4":{"n":"競技精英","c":"#7fb4ff","t":2,"src":"競技場每週排名第 11～30 名"},"pvp5":{"n":"百戰勇者","c":"#8fe08a","t":1,"src":"競技場每週排名第 31～100 名"}}}'::jsonb) on conflict (k) do nothing;

create table if not exists public.title_owned (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    code    text not null check (code ~ '^[a-z0-9_]{1,24}$'),
    got_at  timestamptz not null default now(),   -- 第一次取得
    last_at timestamptz not null default now(),   -- 最近一次取得
    exp_at  timestamptz,                          -- 到期時間（null＝永久）
    n       integer not null default 1,           -- 取得次數
    src     text not null default '',             -- 最近一次的取得來源（顯示用）
    primary key (user_id, env, code)
);
create table if not exists public.title_log (
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    code    text not null,
    at      timestamptz not null default now(),
    exp_at  timestamptz,
    src     text not null default '',
    ref     text not null,                        -- 來源憑證：同一個帳號・站別・稱號・憑證只發一次
    unique (user_id, env, code, ref)
);
create table if not exists public.title_worn (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    code    text not null,
    at      timestamptz not null default now(),
    primary key (user_id, env)
);
alter table public.title_owned enable row level security;
alter table public.title_log enable row level security;
alter table public.title_worn enable row level security;
revoke all on table public.title_owned, public.title_log, public.title_worn from public, anon, authenticated;

create or replace function public._title_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'titles'), '{}'::jsonb)
$$;
create or replace function public._title_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce((select case when g.v -> 'on' ->> p_env in ('all', 'tester') then g.v -> 'on' ->> p_env end from public.game_config g where g.k = 'titles'), 'off')
$$;
create or replace function public._title_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select case public._title_mode(public._soul_env()) when 'all' then true when 'tester' then coalesce(p_role in ('tester', 'gm'), false) else false end
$$;
-- 這個帳號在這一站「現在有效」的佩戴稱號：有佩戴、還擁有、沒到期、定義還在、這一站沒關。其餘＝null
create or replace function public._title_live(p_uid uuid, p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select case when public._title_mode(p_env) = 'off' then null else (
        select w.code from public.title_worn w join public.title_owned o on o.user_id = w.user_id and o.env = w.env and o.code = w.code
        where w.user_id = p_uid and w.env = p_env and (o.exp_at is null or o.exp_at > now()) and (public._title_cfg() -> 'defs') ? w.code) end
$$;
create or replace function public._title_tok(p_env text, p_name text, p_code text, p_day date) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' or coalesce(p_code, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':tt:' || p_env || '|' || lower(p_name) || '|' || p_code || '|' || p_day, 'UTF8')), 'hex'), 16) end
$$;

-- 發放稱號（內部；任何系統都用這一個）。p_days：有效天數（null 或 0＝永久）。p_ref：來源憑證，同一個憑證重複呼叫不會重複發（回傳 false）。
-- 不在定義裡的代碼、缺帳號／站別／憑證＝false，不寫任何東西。不檢查開關：功能關著時照樣入帳（收藏在，開放後看得到）。
create or replace function public._title_grant(p_uid uuid, p_env text, p_code text, p_days integer, p_src text, p_ref text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
    ex timestamptz := case when coalesce(p_days, 0) > 0 then now() + make_interval(days => least(p_days, 36500)) end;
    k  bigint;
begin
    if p_uid is null or p_env is null or p_env not in ('prod', 'beta') or coalesce(p_code, '') !~ '^[a-z0-9_]{1,24}$' or coalesce(p_ref, '') = '' or char_length(p_ref) > 80
       or not coalesce((public._title_cfg() -> 'defs') ? p_code, false) then return false; end if;
    insert into public.title_log (user_id, env, code, exp_at, src, ref) values (p_uid, p_env, p_code, ex, left(coalesce(p_src, ''), 60), p_ref)
        on conflict (user_id, env, code, ref) do nothing returning id into k;
    if k is null then return false; end if; -- 這個憑證已經發過
    insert into public.title_owned as t (user_id, env, code, exp_at, src) values (p_uid, p_env, p_code, ex, left(coalesce(p_src, ''), 60))
        on conflict (user_id, env, code) do update set n = t.n + 1, last_at = now(), src = excluded.src,
            exp_at = case when t.exp_at is null or excluded.exp_at is null then null else greatest(t.exp_at, excluded.exp_at) end; -- 永久的維持永久；限時的取較晚的期限
    return true;
end $$;

-- 我的稱號收藏（打開收藏介面時讀一次）：{ ok, on, now, defs, own: [{ c 代碼, got 第一次取得, last 最近取得, exp 到期（null＝永久）, n 次數, src, live 還有效 }], wear: 佩戴中的代碼｜null }
-- 到期的佩戴在這裡順手拿掉（收藏與紀錄都留著）。這是唯一的寫入，屬於整理，不改變任何資產：不檢查單一操作權（列在 test-seat 的不需檢查名單）。
create or replace function public.title_list() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    df  jsonb := coalesce(public._title_cfg() -> 'defs', '{}'::jsonb);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._title_on(p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    delete from public.title_worn w where w.user_id = uid and w.env = ev
        and not exists (select 1 from public.title_owned o where o.user_id = uid and o.env = ev and o.code = w.code and (o.exp_at is null or o.exp_at > now()));
    return jsonb_build_object('ok', true, 'on', true, 'now', now(), 'defs', df,
        'own', coalesce((select jsonb_agg(jsonb_build_object('c', o.code, 'got', o.got_at, 'last', o.last_at, 'exp', o.exp_at, 'n', o.n, 'src', o.src,
                'live', o.exp_at is null or o.exp_at > now()) order by coalesce((df -> o.code ->> 't')::numeric, 0) desc, o.code)
            from public.title_owned o where o.user_id = uid and o.env = ev and df ? o.code), '[]'::jsonb),
        'wear', public._title_live(uid, ev));
end $$;

-- 佩戴／取下：p_code = null 或空字串＝不顯示稱號；否則要是這一站擁有、還沒到期的稱號。同一時間只有一個。
-- 回傳 { ok: true, wear } 或 { ok: false, reason: banned｜restart｜ops｜off｜none（沒有這個稱號）｜exp（已到期） }
create or replace function public.title_wear(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    o   public.title_owned;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('title', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._title_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_code, '') = '' then
        delete from public.title_worn w where w.user_id = uid and w.env = ev;
        return jsonb_build_object('ok', true, 'wear', null);
    end if;
    select * into o from public.title_owned t where t.user_id = uid and t.env = ev and t.code = p_code;
    if not found or not coalesce((public._title_cfg() -> 'defs') ? p_code, false) then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if o.exp_at is not null and o.exp_at <= now() then return jsonb_build_object('ok', false, 'reason', 'exp'); end if;
    insert into public.title_worn as w (user_id, env, code) values (uid, ev, p_code)
        on conflict (user_id, env) do update set code = excluded.code, at = now();
    return jsonb_build_object('ok', true, 'wear', p_code);
end $$;

-- 自己的展示憑證（進村莊、換稱號後各取一次）：{ ok, c: 佩戴中的代碼｜null, tok }（沒有佩戴或沒開放＝c null、沒有 tok）。唯讀
create or replace function public.title_tok() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    cd  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._title_on(p.role) then return jsonb_build_object('ok', true, 'c', null); end if;
    cd := public._title_live(uid, ev);
    if cd is null then return jsonb_build_object('ok', true, 'c', null); end if;
    return jsonb_build_object('ok', true, 'c', cd, 'tok', public._title_tok(ev, p.name, cd, (now() at time zone 'utc')::date));
end $$;

-- 核對別人展示的稱號：p_q = [[名稱, 代碼, 憑證], …]（最多 40 筆）→ [true|false, …]。
-- 兩件事都要成立：這個名字的人現在真的戴著這個稱號（伺服器的紀錄）；憑證是伺服器為這個名字・稱號簽的（今天或昨天）。這一站關著時一律 false
create or replace function public.title_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                public._title_mode(public._soul_env()) <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and char_length(x ->> 0) between 1 and 20 and (x ->> 1) ~ '^[a-z0-9_]{1,24}$'
                and x ->> 2 in (public._title_tok(public._soul_env(), x ->> 0, x ->> 1, (now() at time zone 'utc')::date),
                                public._title_tok(public._soul_env(), x ->> 0, x ->> 1, (now() at time zone 'utc')::date - 1))
                and exists (select 1 from public.profiles q where lower(q.name) = lower(x ->> 0) and not q.banned and public._title_live(q.id, public._soul_env()) = x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- GM：發稱號給一位玩家（活動、紀念、補發）。站別＝GM 目前所在的站。p_days null／0＝永久。寫稽核紀錄；憑證用稽核編號，所以每次呼叫都是一次新的取得。
-- 回傳 { ok, name, code, env, exp } 或 { ok: false, reason: bad｜code（沒有這個稱號）｜none（找不到玩家） }
create or replace function public.gm_title_give(p_name text, p_code text, p_days integer, p_note text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    ev  text := public._soul_env();
    t   public.profiles;
    aid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if coalesce(p_name, '') = '' or char_length(p_name) > 20 or coalesce(p_days, 0) < 0 or coalesce(p_days, 0) > 3650 or char_length(btrim(coalesce(p_note, ''))) not between 2 and 200 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    if coalesce(p_code, '') !~ '^[a-z0-9_]{1,24}$' or not coalesce((public._title_cfg() -> 'defs') ? p_code, false) then return jsonb_build_object('ok', false, 'reason', 'code'); end if;
    select * into t from public.profiles q where lower(q.name) = lower(p_name);
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'title_give', t.id, jsonb_build_object('code', p_code, 'days', p_days, 'env', ev, 'note', btrim(p_note))) returning id into aid;
    perform public._title_grant(t.id, ev, p_code, nullif(p_days, 0), 'GM 授予', 'gm:' || aid);
    return jsonb_build_object('ok', true, 'name', t.name, 'code', p_code, 'env', ev,
        'exp', (select o.exp_at from public.title_owned o where o.user_id = t.id and o.env = ev and o.code = p_code));
end $$;
-- GM：一位玩家的稱號（兩站的收藏、佩戴與最近 50 筆取得紀錄）。唯讀
create or replace function public.gm_title_list(p_name text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare t public.profiles;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into t from public.profiles q where lower(q.name) = lower(coalesce(p_name, ''));
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    return jsonb_build_object('ok', true, 'name', t.name, 'defs', coalesce(public._title_cfg() -> 'defs', '{}'::jsonb),
        'own', coalesce((select jsonb_agg(jsonb_build_object('env', o.env, 'c', o.code, 'got', o.got_at, 'last', o.last_at, 'exp', o.exp_at, 'n', o.n, 'src', o.src) order by o.env, o.code)
            from public.title_owned o where o.user_id = t.id), '[]'::jsonb),
        'wear', coalesce((select jsonb_object_agg(w.env, w.code) from public.title_worn w where w.user_id = t.id), '{}'::jsonb),
        'log', coalesce((select jsonb_agg(jsonb_build_object('env', l.env, 'c', l.code, 'at', l.at, 'exp', l.exp_at, 'src', l.src, 'ref', l.ref) order by l.id desc)
            from (select * from public.title_log x where x.user_id = t.id order by x.id desc limit 50) l), '[]'::jsonb));
end $$;

revoke execute on function public._title_cfg(), public._title_mode(text), public._title_on(text), public._title_live(uuid, text), public._title_tok(text, text, text, date),
    public._title_grant(uuid, text, text, integer, text, text), public.title_list(), public.title_wear(text), public.title_tok(), public.title_show_ok(jsonb),
    public.gm_title_give(text, text, integer, text), public.gm_title_list(text) from public, anon, authenticated;
grant execute on function public.title_list(), public.title_wear(text), public.title_tok(), public.title_show_ok(jsonb),
    public.gm_title_give(text, text, integer, text), public.gm_title_list(text) to authenticated;
-- @title-end

-- @pvp-begin
-- ───────────────────────── 非同步 PVP 競技場（2026-12-23 Beta） ─────────────────────────
-- 真人挑戰由 AI 操控的其他玩家角色；防守方在不在線都能被挑戰，被挑戰時什麼都不會變（不通知、不上鎖、不動存檔）。
-- 架構：用戶端即時戰鬥＋伺服器戰後重演驗證。資料庫負責「可信的開場條件、次數、排名、結算只做一次、每週獎勵只發一次」，
--   戰鬥本身由用戶端執行並記下玩家的操作（移動與閃避），驗證服務（VPS 上的 Node，和世界 BOSS 服務同一台）用同一份戰鬥核心重演一次，
--   重演的結果才是勝負——用戶端自己回報的勝負（claim）只拿來比對是否不同步，不影響排名。
--   1. pvp_start：伺服器從雲端存檔讀出雙方的戰鬥配置（_pvp_snap：職業、等級、裝備、技能配點、魂魄、外觀）與亂數種子，寫進 pvp_battles.init。
--      之後雙方換職業、換裝備都不影響這一場。挑戰次數在這裡就扣（放棄、斷線、逾時都不會還）。
--   2. pvp_submit：用戶端交出操作紀錄（不透明字串，資料庫只檢查長度與字元）。最晚 t0 + tmax + grace 秒；超過＝逾時落敗。
--   3. 驗證服務用專用金鑰（請求標頭 x-ol-pvp-key，只存雜湊於 pvp_keys）呼叫 pvp_svc('next') 取工作、pvp_svc('done') 交結果。
--      玩家不能呼叫 pvp_svc 的任何動作。服務的金鑰外洩最多能偽造戰鬥勝負與排名，不能寫入任何存檔、道具或鑽石（獎勵只由每週結算依排名發）。
--   4. _pvp_settle：一場只結算一次（st = 'sub' 才做）。挑戰成功而且「結算當下」挑戰者的名次仍在對手後面，才交換名次。
--   5. 每週結算（_pvp_tick → _pvp_week_settle）：每一個會改動排名的動作都先拿同一把鎖、先結算上一週，
--      所以結算看到的永遠是「跨過週一 00:00（台灣時間）之後第一個動作之前」的排名，不受排程是否準時影響；pvp_weeks 的主鍵保證一週只結算一次。
-- 上鎖順序：存檔列（如果有）→ 競技場的鎖（_pvp_lock，每一站一把）。這一段的函式都不鎖存檔（讀已提交的資料就夠了：配置在開場那一刻定下來）。
-- 站別：Beta 與內測服共用資料庫，所有表都帶 env；Beta 的排名、戰報、獎勵和內測服完全分開。Beta 的每週鑽石只進 Beta 測試錢包（soul_tdia.n），不寄真的鑽石。
-- 測試帳號與 GM：正式站全面開放（on.prod = all）後不能上榜（排名與獎勵屬於玩家），只能看排行榜與戰報；Beta 站只有測試帳號與 GM。
-- 回放：一場一份、所有人共用，存 pvp_replays（文字；格式由戰鬥核心決定，資料庫不解讀），24 小時後清除；排名、勝負與統計留在 pvp_battles／pvp_ladder。
-- 設定 game_config 'pvp'：
--   on { prod, beta }（off｜tester｜all）　cv { prod, beta } 最低用戶端 ?v=　day 每日免費挑戰次數　pick 一次列出幾位對手　pct 可挑戰的範圍（前方名次的百分比）
--   tmax 單場秒數上限　grace 交出操作紀錄的寬限秒數　minw 當週至少發起幾次挑戰才有每週獎勵　tdays 稱號有效天數　rl 每分鐘最多下載幾份回放
--   keep_h 回放保存小時　cap_kb 單份回放上限　all_mb 全部回放上限　rw [[名次起, 名次迄, 稱號代碼, 鑽石], …]　bal 戰鬥平衡覆寫（原樣交給用戶端與驗證服務）
--   數值都是初始方案，改設定就生效；每週獎勵正式定案前由創辦人確認。
insert into public.game_config (k, v) values ('pvp', '{"on":{"prod":"off","beta":"tester"},"cv":{"prod":0,"beta":0},"day":5,"pick":5,"pct":10,"tmax":60,"grace":45,"minw":5,"tdays":7,"rl":12,"keep_h":24,"cap_kb":96,"all_mb":80,"rw":[[1,1,"pvp1",3000],[2,3,"pvp2",2000],[4,10,"pvp3",1000],[11,30,"pvp4",500],[31,100,"pvp5",200]],"bal":{}}'::jsonb) on conflict (k) do nothing;

create table if not exists public.pvp_ladder (
    env       text not null check (env in ('prod', 'beta')),
    user_id   uuid not null references auth.users (id) on delete cascade,
    rk        integer not null check (rk >= 1),     -- 目前名次（每一站各自從 1 起）
    best      integer not null,                     -- 歷史最高名次
    champ     integer not null default 0,           -- 以第 1 名通過每週結算的次數
    w         integer not null default 0,           -- 挑戰勝
    l         integer not null default 0,           -- 挑戰敗（含逾時、放棄）
    dw        integer not null default 0,           -- 防守勝
    dl        integer not null default 0,           -- 防守敗
    joined_at timestamptz not null default now(),
    last_at   timestamptz,                          -- 最近一次挑戰結算
    primary key (env, user_id),
    constraint pvp_ladder_rk unique (env, rk) deferrable initially deferred -- 延後到交易結束才檢查：同一筆交易裡兩個人互換名次
);
create table if not exists public.pvp_day (
    env     text not null check (env in ('prod', 'beta')),
    user_id uuid not null references auth.users (id) on delete cascade,
    day     text not null,                          -- 台灣時間的日期（_today）
    n       integer not null default 0,             -- 這一天發起了幾次挑戰
    primary key (env, user_id, day)
);
create table if not exists public.pvp_wk (
    env     text not null check (env in ('prod', 'beta')),
    user_id uuid not null references auth.users (id) on delete cascade,
    wk      date not null,                          -- 這一週的週一（台灣時間，_raid_wk）
    n       integer not null default 0,             -- 這一週發起了幾次挑戰（每週獎勵資格）
    primary key (env, user_id, wk)
);
create table if not exists public.pvp_battles (
    id      uuid primary key default gen_random_uuid(),
    env     text not null check (env in ('prod', 'beta')),
    atk     uuid not null references auth.users (id) on delete cascade,
    def     uuid not null references auth.users (id) on delete cascade,
    an      text not null,                          -- 開場時的名稱（之後改名不影響戰報）
    dn      text not null,
    ac      text not null,                          -- 開場時的職業
    dc      text not null,
    alv     integer not null default 1,
    dlv     integer not null default 1,
    ark     integer not null,                       -- 開場時的名次
    drk     integer not null,
    seed    bigint not null,
    init    jsonb,                                  -- 開場條件 { v, tmax, bal, a, d }（結算後保留到回放到期；有異常標記的留到這一列刪除）
    key     text not null,                          -- 用戶端的重送識別碼：同一個碼重送 pvp_start 拿回同一場
    st      text not null default 'open' check (st in ('open', 'sub', 'done', 'void')), -- open 戰鬥中｜sub 等驗證｜done 已結算｜void 作廢
    t0      timestamptz not null default now(),
    sub_at  timestamptz,
    done_at timestamptz,
    inp     text,                                   -- 玩家的操作紀錄（不透明；驗證服務解讀）
    claim   jsonb,                                  -- { c: 用戶端自己算的結果, el: 交出時經過的秒數 }（只用來比對不同步）
    res     jsonb,                                  -- 驗證服務重演的結果 { w, t, s, ha, hd, why, h, … }
    win     boolean,                                -- 挑戰者獲勝
    ark1    integer,                                -- 結算後的名次（沒有交換＝null）
    drk1    integer,
    vok     boolean not null default false,         -- 經過驗證服務重演而且操作合法（公開戰報只列這種）
    cv      integer not null default 0,             -- 開場的用戶端版本
    sg      bigint not null default 0,              -- 開場時的操作權世代
    flag    text,                                   -- 異常標記（操作不合法的原因、big 回放過大、verify 驗證一直失敗、stale 太久沒驗證）
    tries   integer not null default 0,             -- 交給驗證服務幾次了
    try_at  timestamptz,
    unique (atk, key)
);
create unique index if not exists pvp_battles_open on public.pvp_battles (atk, env) where st = 'open'; -- 一個帳號在一站同時只有一場進行中
create index if not exists pvp_battles_pub on public.pvp_battles (env, done_at desc) where st = 'done';
create index if not exists pvp_battles_atk on public.pvp_battles (atk, t0 desc);
create index if not exists pvp_battles_def on public.pvp_battles (def, t0 desc);
create index if not exists pvp_battles_st on public.pvp_battles (st, sub_at);
create table if not exists public.pvp_replays (
    battle uuid primary key references public.pvp_battles (id) on delete cascade,
    data   text not null,
    bytes  integer not null,
    at     timestamptz not null default now(),
    keep   boolean not null default false           -- GM 封存（稽核、異常戰鬥）：不受 24 小時與總量上限清除
);
create index if not exists pvp_replays_at on public.pvp_replays (at);
create table if not exists public.pvp_weeks (
    env  text not null check (env in ('prod', 'beta')),
    wk   date not null,                             -- 結算的是哪一週（那一週的週一）
    at   timestamptz not null default now(),
    n    integer not null default 0,                -- 發了幾份獎勵
    note text,                                      -- missed＝這一週沒有結算到（功能關閉或超過一週沒有任何動作），不補發
    primary key (env, wk)
);
create table if not exists public.pvp_week_rw (
    env     text not null check (env in ('prod', 'beta')),
    wk      date not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    rk      integer not null,
    code    text,
    dia     integer not null default 0,
    mail_id bigint,                                 -- 正式站：獎勵信；Beta：null（進測試錢包）
    at      timestamptz not null default now(),
    primary key (env, wk, user_id)
);
create table if not exists public.pvp_keys (
    id         bigint generated always as identity primary key,
    label      text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash       bytea not null unique check (length(hash) = 32),
    env        text not null check (env in ('prod', 'beta')),
    created_at timestamptz not null default now(),
    revoked_at timestamptz,
    last_at    timestamptz
);
-- 查詢頻率（每個帳號・種類一列：目前這一分鐘的起點與次數）。k：q 排行榜與戰報｜r 回放
create table if not exists public.pvp_rl (
    user_id uuid not null references auth.users (id) on delete cascade,
    k       text not null,
    w       timestamptz not null default now(),
    n       integer not null default 0,
    primary key (user_id, k)
);
alter table public.pvp_ladder enable row level security;
alter table public.pvp_day enable row level security;
alter table public.pvp_wk enable row level security;
alter table public.pvp_battles enable row level security;
alter table public.pvp_replays enable row level security;
alter table public.pvp_weeks enable row level security;
alter table public.pvp_week_rw enable row level security;
alter table public.pvp_keys enable row level security;
alter table public.pvp_rl enable row level security;
revoke all on table public.pvp_ladder, public.pvp_day, public.pvp_wk, public.pvp_battles, public.pvp_replays, public.pvp_weeks, public.pvp_week_rw, public.pvp_keys, public.pvp_rl from public, anon, authenticated;

create or replace function public._pvp_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'pvp'), '{}'::jsonb)
$$;
-- 設定裡的數值（不是數字＝預設值；夾在範圍內）
create or replace function public._pvp_num(p_c jsonb, p_k text, p_def numeric, p_lo numeric, p_hi numeric) returns numeric
language sql immutable set search_path = '' as $$
    select least(greatest(case when jsonb_typeof(p_c -> p_k) = 'number' then (p_c ->> p_k)::numeric else p_def end, p_lo), p_hi)
$$;
create or replace function public._pvp_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce((select case when g.v -> 'on' ->> p_env in ('all', 'tester') then g.v -> 'on' ->> p_env end from public.game_config g where g.k = 'pvp'), 'off')
$$;
-- 這一站可以上榜（挑戰、被挑戰、領每週獎勵）的角色：關閉＝沒有；Beta 站＝測試帳號與 GM；正式站 tester＝測試帳號與 GM；正式站 all＝一般玩家（訪客與 Google 登入相同）
create or replace function public._pvp_roles(p_env text) returns text[]
language sql stable security definer set search_path = '' as $$
    select case when public._pvp_mode(p_env) = 'off' then array[]::text[]
        when p_env = 'beta' or public._pvp_mode(p_env) = 'tester' then array['tester', 'gm'] else array['player'] end
$$;
create or replace function public._pvp_role_ok(p_env text, p_role text) returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce(p_role = any(public._pvp_roles(p_env)), false) $$;
create or replace function public._pvp_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$ select public._pvp_role_ok(public._soul_env(), p_role) $$;
-- 可以看（排行榜、戰報、回放）的角色：能上榜的，加上正式站全面開放後的測試帳號與 GM（只能看）
create or replace function public._pvp_see(p_env text, p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select public._pvp_role_ok(p_env, p_role) or (p_env = 'prod' and public._pvp_mode(p_env) = 'all' and coalesce(p_role in ('tester', 'gm'), false))
$$;
-- 競技場的鎖（每一站一把，交易結束時放開）：加入排行榜、開始挑戰、結算、每週結算都先拿它，排名的「讀了再改」不會交錯
create or replace function public._pvp_lock(p_env text) returns void
language sql volatile security definer set search_path = '' as $$
    select pg_advisory_xact_lock(case when p_env = 'beta' then 7742102 else 7742101 end)
$$;
-- 頻率限制：這個帳號這一分鐘內第幾次；超過 p_max 回傳 false（照樣計次）
create or replace function public._pvp_rl(p_uid uuid, p_k text, p_max integer) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare cnt integer;
begin
    insert into public.pvp_rl as r (user_id, k, w, n) values (p_uid, p_k, now(), 1)
        on conflict (user_id, k) do update set
            w = case when r.w <= now() - interval '1 minute' then now() else r.w end,
            n = case when r.w <= now() - interval '1 minute' then 1 else r.n + 1 end
        returning r.n into cnt;
    return cnt <= greatest(coalesce(p_max, 1), 1);
end $$;
-- 每日彙總（明確指定站別：驗證服務與排程的請求沒有站別標頭，不能用 _econ）。寫入失敗不影響呼叫的地方
create or replace function public._pvp_econ(p_env text, p_role text, p_m jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
    begin
        insert into public.econ_daily as d (day, env, role, m, dim, v)
            select (now() at time zone 'Asia/Taipei')::date, p_env, coalesce(p_role, 'player'), split_part(t.k, '|', 1), split_part(t.k, '|', 2), (t.v #>> '{}')::numeric
            from jsonb_each(p_m) t(k, v) where jsonb_typeof(t.v) = 'number' and (t.v #>> '{}')::numeric <> 0 order by t.k
            on conflict (day, env, role, m, dim) do update set v = d.v + excluded.v;
    exception when others then null;
    end;
end $$;

-- 這個帳號適用的掉落設定（和 _cfg 相同的規則，但看的是「被讀的那個帳號」而不是呼叫的人：防守方的配置不能因為挑戰者是誰而不同）
create or replace function public._pvp_lcfg(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(case when exists (select 1 from public.profiles p where p.id = p_uid and p.role in ('tester', 'gm'))
        then (select g.v from public.game_config g where g.k = 'loot_beta') end, (select g.v from public.game_config g where g.k = 'loot'), '{}'::jsonb)
$$;
-- 存檔實際能用的職業：存檔的 cls 要是設定裡有的職業；進階職業要有資格（_job_can，和 run_start 同一個判定），沒有資格＝它的一轉職業；不認得＝knight
create or replace function public._pvp_cls(p_d jsonb, p_cfg jsonb) returns text
language plpgsql stable set search_path = '' as $$
declare
    j  jsonb := p_cfg -> 'job';
    cl text := case when jsonb_typeof(p_d) = 'object' and coalesce(p_d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then p_d ->> 'cls' end;
begin
    if cl is null or j is null or not (coalesce(j -> 'nodes' ? cl, false) or j -> 'adv' -> cl is not null or j -> 'base' -> cl is not null) then return 'knight'; end if;
    if (j -> 'adv' -> cl is not null or j -> 'base' -> cl is not null) and not public._job_can(p_d, cl, p_cfg) then cl := public._cls_base(cl, p_cfg); end if;
    if not coalesce(j -> 'nodes' ? cl, false) then return 'knight'; end if;
    return cl;
end $$;
-- 名片（排行榜、對手清單用）：{ n 名稱, c 職業, lv 這個職業的 JOB 等級, sk 外觀, dy 染色代碼 }。全部讀伺服器的資料；沒有帳號編號
create or replace function public._pvp_card(p_uid uuid, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    p  public.profiles;
    d  jsonb;
    c  jsonb := public._pvp_lcfg(p_uid);
    cl text;
begin
    select * into p from public.profiles where id = p_uid;
    select s.data into d from public.saves s where s.user_id = p_uid;
    if jsonb_typeof(d) is distinct from 'object' then d := '{}'::jsonb; end if;
    cl := public._pvp_cls(d, c);
    return jsonb_build_object('n', coalesce(p.name, '勇者'), 'c', cl,
        'lv', (public._job_lvxp(case when jsonb_typeof(d -> 'job') = 'object' then d -> 'job' -> cl end, public._job_j(coalesce(c -> 'job', '{}'::jsonb), cl)) ->> 'lv')::integer,
        'sk', case when p.role = 'gm' and d ->> 'skin' = 'royal' and cl = 'knight' then 'royal' else '' end,
        'dy', public._dye_code(p_uid, p_env, cl));
end $$;
-- 戰鬥配置（開場時讀一次，寫進 pvp_battles.init）：名片＋
--   eq { 欄位: [道具代碼, 強化等級] }（只列這個職業穿得上、設定裡有的；和查看角色同一套整理）
--   job { 轉職路線上的每個職業: { lv, n { 節點: 等級 }, load [攜帶技能]｜null（沒設定過＝用戶端的預設） } }
--   un [這一站收服的魂魄]　soul 選擇的出征魂魄（要是這一站收服的）
-- 只有戰鬥與外觀需要的：沒有帳號編號、金幣、鑽石、背包、倉庫、資產識別碼。沒有存檔或裝備是空的也回傳合法的配置（Lv 1、沒有裝備）。
-- 等級、裝備與強化、技能配點本來就由伺服器把關（_job_guard、_gear_keep、_enh_clamp），這裡再夾一次範圍。
create or replace function public._pvp_snap(p_uid uuid, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    d   jsonb;
    c   jsonb := public._pvp_lcfg(p_uid);
    j   jsonb := coalesce(c -> 'job', '{}'::jsonb);
    out jsonb := public._pvp_card(p_uid, p_env);
    cl  text := out ->> 'c';
    eq  jsonb := '{}'::jsonb;
    jb  jsonb := '{}'::jsonb;
    sl  text;
    o   jsonb;
    jk  text;
    jr  jsonb;
    sp  text;
begin
    select s.data into d from public.saves s where s.user_id = p_uid;
    if jsonb_typeof(d) is distinct from 'object' then d := '{}'::jsonb; end if;
    if jsonb_typeof(d -> 'eq') = 'object' then
        foreach sl in array array['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2'] loop
            o := d -> 'eq' -> sl;
            continue when jsonb_typeof(o) is distinct from 'object' or coalesce(o ->> 'k', '') !~ '^[a-z0-9_]{1,24}$';
            continue when not coalesce((c -> 'items') ? (o ->> 'k'), false) or not coalesce(public._wear_ok(o ->> 'k', cl, c), false);
            eq := eq || jsonb_build_object(sl, jsonb_build_array(o ->> 'k',
                case when jsonb_typeof(o -> 'e') = 'number' then least(greatest(floor((o ->> 'e')::numeric)::integer, 0), 20) else 0 end));
        end loop;
    end if;
    foreach jk in array (case when public._cls_base(cl, c) <> cl and coalesce(j -> 'nodes' ? public._cls_base(cl, c), false) then array[public._cls_base(cl, c), cl] else array[cl] end) loop
        jr := case when jsonb_typeof(d -> 'job') = 'object' and jsonb_typeof(d -> 'job' -> jk) = 'object' then d -> 'job' -> jk else '{}'::jsonb end;
        jb := jb || jsonb_build_object(jk, jsonb_build_object(
            'lv', (public._job_lvxp(jr, public._job_j(j, jk)) ->> 'lv')::integer,
            'n', coalesce((select jsonb_object_agg(t.k, least(floor((t.v #>> '{}')::numeric)::integer, greatest(coalesce((j -> 'nodes' -> jk -> t.k ->> 0)::integer, 1), 1)))
                from jsonb_each(case when jsonb_typeof(jr -> 'n') = 'object' then jr -> 'n' else '{}'::jsonb end) t(k, v)
                where jsonb_typeof(t.v) = 'number' and (t.v #>> '{}')::numeric >= 1 and coalesce(j -> 'nodes' -> jk ? t.k, false)), '{}'::jsonb),
            'load', case when jsonb_typeof(jr -> 'load') = 'array' then coalesce((select jsonb_agg(e.v order by e.i)
                from jsonb_array_elements(jr -> 'load') with ordinality e(v, i) where jsonb_typeof(e.v) = 'string' and (e.v #>> '{}') ~ '^[a-z0-9_]{1,24}$' and e.i <= 12), '[]'::jsonb) end));
    end loop;
    sp := case when jsonb_typeof(d -> 'set') = 'object' then d -> 'set' ->> 'soul' end;
    if coalesce(sp, '') !~ '^[a-z0-9_]{1,16}$' or not exists (select 1 from public.tf_unlocks u where u.user_id = p_uid and u.form = sp and u.env = p_env) then sp := null; end if;
    return out || jsonb_build_object('eq', eq, 'job', jb, 'soul', sp,
        'un', coalesce((select jsonb_agg(u.form order by u.form) from public.tf_unlocks u where u.user_id = p_uid and u.env = p_env), '[]'::jsonb));
end $$;

-- 可以挑戰的對手（名次在我前面、沒有停權、這一站能上榜的人當中挑 pick 位）：
--   範圍 W = max(pick, ceil(我前面的人數加一 × pct%))，不超過前面的人數。W ≤ pick：就是最接近我的那幾位；
--   否則在這個範圍裡平均取 pick 位，一定包含緊鄰我前面的那一位。停權的人不會被挑到（名次保留，由 GM 處理）。
create or replace function public._pvp_targets(p_env text, p_uid uuid) returns table (t_uid uuid, t_rk integer)
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._pvp_cfg();
    pick integer := public._pvp_num(c, 'pick', 5, 1, 10)::integer;
    pct  numeric := public._pvp_num(c, 'pct', 10, 0, 100);
    rs   text[] := public._pvp_roles(p_env);
    mine integer;
    cnt  integer;
    span integer;
begin
    select l.rk into mine from public.pvp_ladder l where l.env = p_env and l.user_id = p_uid;
    if mine is null then return; end if;
    select count(*) into cnt from public.pvp_ladder l join public.profiles p on p.id = l.user_id
        where l.env = p_env and l.rk < mine and not p.banned and p.role = any(rs);
    if cnt = 0 then return; end if;
    span := least(cnt, greatest(pick, ceil((cnt + 1) * pct / 100.0)::integer));
    return query
        select e.user_id, e.rk from (
            select l.user_id, l.rk, row_number() over (order by l.rk desc) as i from public.pvp_ladder l join public.profiles p on p.id = l.user_id
            where l.env = p_env and l.rk < mine and not p.banned and p.role = any(rs)) e
        where e.i in (select case when span <= pick or pick = 1 then g.k + 1 else 1 + (g.k * (span - 1)) / (pick - 1) end from generate_series(0, least(pick, span) - 1) g(k))
        order by e.rk desc;
end $$;

-- 一場還在 open 的戰鬥當作逾時落敗（沒交操作紀錄）：算一次挑戰失敗、防守方一次防守成功，名次不動。已經不是 open＝不做事
create or replace function public._pvp_expire(p_id uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare b public.pvp_battles;
begin
    update public.pvp_battles set st = 'done', done_at = now(), win = false, res = '{"w":0,"why":"timeout"}'::jsonb, inp = null
        where id = p_id and st = 'open' returning * into b;
    if not found then return false; end if;
    update public.pvp_ladder set l = l + 1, last_at = now() where env = b.env and user_id = b.atk;
    update public.pvp_ladder set dw = dw + 1 where env = b.env and user_id = b.def;
    return true;
end $$;
-- 這一站所有超過期限（tmax + grace，再多等 30 秒）還沒交操作紀錄的戰鬥 → 逾時落敗
create or replace function public._pvp_timeouts(p_env text) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    c jsonb := public._pvp_cfg();
    r record;
    n integer := 0;
begin
    for r in select b.id from public.pvp_battles b where b.env = p_env and b.st = 'open'
             and b.t0 < now() - make_interval(secs => public._pvp_num(c, 'tmax', 60, 10, 600) + public._pvp_num(c, 'grace', 45, 5, 600) + 30) order by b.t0 limit 200 loop
        if public._pvp_expire(r.id) then n := n + 1; end if;
    end loop;
    return n;
end $$;

-- 每週獎勵名單（結算與 GM 試算共用）：依「現在」的排名，名次在獎勵表裡、沒有停權、這一站可以領獎的角色、p_wk 那一週發起的挑戰達到 minw 次。
-- 正式站只發給一般玩家（測試帳號與 GM 就算在榜上也不發：他們的存檔是真的，鑽石不能流進去）；Beta 站是測試帳號與 GM（發到測試錢包）。
-- 不符合資格的人就是沒有獎勵，名次不動、也不遞補。獎勵表漏填或格式不對＝不發。
create or replace function public._pvp_week_rows(p_env text, p_wk date) returns table (r_uid uuid, r_rk integer, r_name text, r_code text, r_dia integer, r_tier integer)
language sql stable security definer set search_path = '' as $$
    select l.user_id, l.rk, p.name, nullif(r.x ->> 2, ''), least(greatest(floor(coalesce((r.x ->> 3)::numeric, 0)), 0), 1000000)::integer, r.i::integer
    from public.pvp_ladder l join public.profiles p on p.id = l.user_id
    join lateral (select t.x, t.i from jsonb_array_elements(case when jsonb_typeof(public._pvp_cfg() -> 'rw') = 'array' then public._pvp_cfg() -> 'rw' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'array' and l.rk between (t.x ->> 0)::integer and (t.x ->> 1)::integer order by t.i limit 1) r on true
    where l.env = p_env and not p.banned and p.role = any(case when p_env = 'prod' then array['player'] else array['tester', 'gm'] end)
      and coalesce((select k.n from public.pvp_wk k where k.env = p_env and k.user_id = l.user_id and k.wk = p_wk), 0) >= public._pvp_num(public._pvp_cfg(), 'minw', 5, 0, 1000)
    order by l.rk
$$;
-- 結算一週（內部；呼叫的地方已經拿著 _pvp_lock）。先寫 pvp_weeks（主鍵＝一週只做一次，第二次呼叫直接回傳 dup）；
-- 每個人一列 pvp_week_rw（主鍵＝同一期同一個帳號只領一次）；稱號用憑證 pvp:<週> 發（_title_grant 自己也只發一次）。
-- 鑽石：正式站寄一封系統信（附件 dia，玩家領信時才進存檔，和 GM 信件同一條路）；Beta 站加到測試錢包（不寄真的鑽石：存檔兩站共用）。
create or replace function public._pvp_week_settle(p_env text, p_wk date) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._pvp_cfg();
    df  jsonb := coalesce(public._title_cfg() -> 'defs', '{}'::jsonb);
    td  integer := public._pvp_num(c, 'tdays', 7, 0, 3650)::integer;
    r   record;
    cnt integer := 0;
    tot numeric := 0;
    bs  jsonb := '{}'::jsonb;
    b   bigint;
    mid bigint;
    its jsonb;
    ttl text := '競技場每週排名獎勵';
    bdy text;
begin
    insert into public.pvp_weeks (env, wk) values (p_env, p_wk) on conflict (env, wk) do nothing;
    if not found then return jsonb_build_object('ok', true, 'dup', true); end if;
    for r in select * from public._pvp_week_rows(p_env, p_wk) loop
        insert into public.pvp_week_rw (env, wk, user_id, rk, code, dia) values (p_env, p_wk, r.r_uid, r.r_rk, r.r_code, r.r_dia) on conflict (env, wk, user_id) do nothing;
        continue when not found;
        cnt := cnt + 1;
        if r.r_code is not null then perform public._title_grant(r.r_uid, p_env, r.r_code, td, '競技場每週排名第 ' || r.r_rk || ' 名', 'pvp:' || p_wk); end if;
        if r.r_rk = 1 then update public.pvp_ladder set champ = champ + 1 where env = p_env and user_id = r.r_uid; end if;
        continue when r.r_dia <= 0;
        tot := tot + r.r_dia;
        if p_env = 'prod' then
            its := jsonb_build_array(jsonb_build_object('k', 'dia', 'n', r.r_dia));
            bdy := '恭喜！' || to_char(p_wk, 'MM/DD') || '～' || to_char(p_wk + 6, 'MM/DD') || ' 這一週的競技場結算，你名列第 ' || r.r_rk || ' 名。'
                || case when r.r_code is not null and df ? r.r_code then '榮譽稱號「' || (df -> r.r_code ->> 'n') || '」已加入你的稱號收藏' || case when td > 0 then '（有效 ' || td || ' 天）' else '' end || '，' else '' end
                || '附上本週的排名獎勵。';
            b := (bs ->> r.r_tier::text)::bigint;
            if b is null then
                insert into public.mail_batches (sender_id, sender, target, target_name, title, body, items) values (null, '競技場管理員', 'all', 'pvp:' || p_wk || ':' || r.r_tier, ttl, '', its) returning id into b;
                bs := bs || jsonb_build_object(r.r_tier::text, b);
            end if;
            insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (b, r.r_uid, r.r_name, '競技場管理員', ttl, bdy, its) returning id into mid;
            update public.mail_batches set recipients = recipients + 1 where id = b;
            update public.pvp_week_rw set mail_id = mid where env = p_env and wk = p_wk and user_id = r.r_uid;
        else
            insert into public.soul_tdia as t (user_id, n) values (r.r_uid, r.r_dia) on conflict (user_id) do update set n = t.n + excluded.n;
        end if;
    end loop;
    update public.pvp_weeks set n = cnt where env = p_env and wk = p_wk;
    insert into public.audit_log (actor, action, target, detail) values (null, 'pvp_week', null, jsonb_build_object('env', p_env, 'wk', p_wk, 'n', cnt, 'dia', tot, 'cur', case when p_env = 'prod' then 'dia' else 'tdia' end, 'batches', bs));
    -- 經濟統計：正式站的鑽石在玩家領信時記成 dia_in:mail（這裡只記發出的份數與總額，不重複算產出）；Beta 記測試貨幣
    perform public._pvp_econ(p_env, case when p_env = 'prod' then 'player' else 'tester' end,
        case when p_env = 'prod' then jsonb_build_object('pvp_rw', cnt, 'pvp_rw_dia', tot) else jsonb_build_object('pvp_rw', cnt, 'tdia_in:pvp', tot) end);
    return jsonb_build_object('ok', true, 'env', p_env, 'wk', p_wk, 'n', cnt, 'dia', tot);
end $$;
-- 每週結算的觸發（懶惰而且準確）：每個會改動排名的動作都先呼叫它。上一週還沒結算、排行榜上有人 → 結算上一週。
-- 只結算「剛結束的那一週」：超過一週沒有任何動作（或功能關閉了一陣子）時，更早的週只在 pvp_weeks 記一筆 missed、不發獎勵——
-- 不能拿現在的排名回頭補發好幾週。結算本身失敗時整段復原（下一個動作再試），不影響呼叫的玩家；失敗會進事件中心。
create or replace function public._pvp_tick(p_env text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
    prev date := public._raid_wk() - 7;
    lastw date;
begin
    perform public._pvp_lock(p_env);
    if public._pvp_mode(p_env) = 'off' then return; end if;
    if exists (select 1 from public.pvp_weeks w where w.env = p_env and w.wk = prev) then return; end if;
    if not exists (select 1 from public.pvp_ladder l where l.env = p_env) then return; end if;
    begin
        select max(w.wk) into lastw from public.pvp_weeks w where w.env = p_env;
        if lastw is not null and lastw < prev - 7 then
            insert into public.pvp_weeks (env, wk, n, note) select p_env, g.d::date, 0, 'missed' from generate_series(lastw + 7, prev - 7, interval '7 days') g(d) on conflict (env, wk) do nothing;
        end if;
        perform public._pvp_week_settle(p_env, prev);
    exception when others then
        begin
            perform public._event('pvp', 3, '競技場每週結算失敗（' || case p_env when 'prod' then '正式站' else 'Beta' end || '）', jsonb_build_object('env', p_env, 'wk', prev, 'err', left(sqlerrm, 300)),
                'pvp_week:' || p_env || ':' || prev, 'urgent', p_env, 'system');
        exception when others then null;
        end;
    end;
end $$;
-- 清理（排程每 10 分鐘；pvp_state 也偶爾順手做，沒有 pg_cron 的環境照樣運作）：
--   逾時的戰鬥 → 落敗；回放超過 keep_h 小時（沒有封存的）→ 刪除；全部回放超過 all_mb → 從最舊的刪到低於上限；
--   回放到期後，沒有異常標記的戰鬥清掉操作紀錄與開場條件（勝負、名次、統計留著）；3 天沒驗證到的作廢；30 天前的戰鬥紀錄刪除（有封存回放的留著）。
create or replace function public._pvp_sweep() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._pvp_cfg();
    kh  integer := public._pvp_num(c, 'keep_h', 24, 1, 720)::integer;
    cap bigint := (public._pvp_num(c, 'all_mb', 80, 1, 2000) * 1048576)::bigint;
begin
    perform public._pvp_timeouts('prod');
    perform public._pvp_timeouts('beta');
    delete from public.pvp_replays r where not r.keep and r.at < now() - make_interval(hours => kh);
    if (select coalesce(sum(r.bytes), 0) from public.pvp_replays r) > cap then
        delete from public.pvp_replays d where d.battle in (
            select x.battle from (select r.battle, sum(r.bytes) over (order by r.at desc, r.battle) as s from public.pvp_replays r where not r.keep) x
            where x.s > cap - (select coalesce(sum(k.bytes), 0) from public.pvp_replays k where k.keep));
    end if;
    update public.pvp_battles b set inp = null, init = null
        where b.st in ('done', 'void') and b.done_at < now() - make_interval(hours => kh) and b.flag is null and (b.inp is not null or b.init is not null)
          and not exists (select 1 from public.pvp_replays r where r.battle = b.id and r.keep);
    update public.pvp_battles b set st = 'void', flag = 'stale', done_at = now() where b.st = 'sub' and b.sub_at < now() - interval '3 days';
    delete from public.pvp_battles b where b.st in ('done', 'void') and coalesce(b.done_at, b.t0) < now() - interval '30 days'
        and not exists (select 1 from public.pvp_replays r where r.battle = b.id and r.keep);
    delete from public.pvp_day d where d.day < to_char((now() at time zone 'Asia/Taipei')::date - 7, 'YYYY-MM-DD');
    delete from public.pvp_wk k where k.wk < public._raid_wk() - 70;
    delete from public.pvp_rl r where r.w < now() - interval '1 day';
end $$;
create or replace function public._pvp_cron() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
    begin perform public._pvp_tick('prod'); exception when others then null; end;
    begin perform public._pvp_tick('beta'); exception when others then null; end;
    begin perform public._pvp_sweep(); exception when others then null; end;
end $$;

-- 戰報的一列（公開資訊：名稱、職業、等級、名次、勝負；沒有帳號編號）
create or replace function public._pvp_row(b public.pvp_battles) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', b.id, 'at', coalesce(b.done_at, b.sub_at, b.t0), 't0', b.t0, 'st', b.st, 'an', b.an, 'ac', b.ac, 'alv', b.alv, 'dn', b.dn, 'dc', b.dc, 'dlv', b.dlv,
        'win', b.win, 'ark', b.ark, 'drk', b.drk, 'ark1', b.ark1, 'drk1', b.drk1, 'sw', b.ark1 is not null,
        't', case when jsonb_typeof(b.res -> 's') = 'number' then b.res -> 's' end, 'why', b.res ->> 'why',
        'rep', exists (select 1 from public.pvp_replays r where r.battle = b.id))
$$;

-- 競技場的狀態（和競技場管理員對話時讀一次；戰鬥中不讀）。第一次來會把你加到排行榜的最後一名。
-- 回傳：沒開放＝{ ok: true, on: false }
--   { ok: true, on: true, now, staff（true＝正式站的測試帳號／GM：只能看、不能上榜，這時 me = null）,
--     me: { rk, best, champ, w, l, dw, dl, left 今天還能挑戰幾次, day 每日次數, wkn 這一週發起的次數, minw 領獎門檻 }｜null,
--     tg: [{ n, c, lv, sk, dy, rk }]（可以挑戰的對手，名次由後到前）, top: [前三名，同樣的形狀],
--     wk: { end 下次結算（下週一 00:00 台灣時間）, rw 獎勵表, tdays 稱號天數 },
--     open: { id, t0, el 已經過的秒數, key, seed, init }｜null（還在期限內、沒交操作紀錄的那一場：重新整理後可以接著打或放著讓它逾時）,
--     cfg: { tmax, grace } }
--   或 { ok: false, reason: banned｜restart｜ops｜cv（請更新版本） }
create or replace function public.pvp_state() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    ev    text := public._soul_env();
    c     jsonb := public._pvp_cfg();
    tmax  integer := public._pvp_num(c, 'tmax', 60, 10, 600)::integer;
    grace integer := public._pvp_num(c, 'grace', 45, 5, 600)::integer;
    dayn  integer := public._pvp_num(c, 'day', 5, 0, 100)::integer;
    wk0   date := public._raid_wk();
    can   boolean;
    me    public.pvp_ladder;
    b     public.pvp_battles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_see(ev, p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('pvp', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> ev)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    can := public._pvp_role_ok(ev, p.role) and p.name is not null and exists (select 1 from public.saves s where s.user_id = uid);
    if can and (not exists (select 1 from public.pvp_ladder l where l.env = ev and l.user_id = uid)
                or not exists (select 1 from public.pvp_weeks w where w.env = ev and w.wk = wk0 - 7)) then
        perform public._pvp_lock(ev);
        perform public._pvp_tick(ev);
        insert into public.pvp_ladder (env, user_id, rk, best)
            select ev, uid, coalesce(max(l.rk), 0) + 1, coalesce(max(l.rk), 0) + 1 from public.pvp_ladder l where l.env = ev
            on conflict (env, user_id) do nothing;
    end if;
    select * into b from public.pvp_battles x where x.atk = uid and x.env = ev and x.st = 'open';
    if found and b.t0 < now() - make_interval(secs => tmax + grace) then perform public._pvp_expire(b.id); b := null; end if;
    if random() < 0.05 then begin perform public._pvp_sweep(); exception when others then null; end; end if;
    select * into me from public.pvp_ladder l where l.env = ev and l.user_id = uid;
    return jsonb_build_object('ok', true, 'on', true, 'now', now(), 'staff', not public._pvp_role_ok(ev, p.role),
        'me', case when me.user_id is not null then jsonb_build_object('rk', me.rk, 'best', me.best, 'champ', me.champ, 'w', me.w, 'l', me.l, 'dw', me.dw, 'dl', me.dl,
            'left', greatest(dayn - coalesce((select d.n from public.pvp_day d where d.env = ev and d.user_id = uid and d.day = public._today()), 0), 0), 'day', dayn,
            'wkn', coalesce((select k.n from public.pvp_wk k where k.env = ev and k.user_id = uid and k.wk = wk0), 0), 'minw', public._pvp_num(c, 'minw', 5, 0, 1000)) end,
        'tg', case when me.user_id is null then '[]'::jsonb else coalesce((select jsonb_agg(public._pvp_card(t.t_uid, ev) || jsonb_build_object('rk', t.t_rk) order by t.t_rk desc)
            from public._pvp_targets(ev, uid) t), '[]'::jsonb) end,
        'top', coalesce((select jsonb_agg(public._pvp_card(z.user_id, ev) || jsonb_build_object('rk', z.rk) order by z.rk) from (
            select l.user_id, l.rk from public.pvp_ladder l join public.profiles q on q.id = l.user_id where l.env = ev and not q.banned order by l.rk limit 3) z), '[]'::jsonb),
        'wk', jsonb_build_object('end', ((wk0 + 7)::timestamp at time zone 'Asia/Taipei'), 'rw', case when jsonb_typeof(c -> 'rw') = 'array' then c -> 'rw' else '[]'::jsonb end,
            'tdays', public._pvp_num(c, 'tdays', 7, 0, 3650)),
        'open', case when b.id is not null then jsonb_build_object('id', b.id, 't0', b.t0, 'el', round(extract(epoch from now() - b.t0)::numeric, 1), 'key', b.key, 'seed', b.seed, 'init', b.init) end,
        'cfg', jsonb_build_object('tmax', tmax, 'grace', grace));
end $$;

-- 排行榜（一頁 50 名，依名次；停權的不列）。唯讀（只寫頻率紀錄）。{ ok, total, off, rows: [{ rk, n, c, lv, sk, dy, w, l, dw, dl, champ, best }] }
--   或 { ok: false, reason: banned｜off｜slow（查太快） }
create or replace function public.pvp_board(p_off integer default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    o   integer := least(greatest(coalesce(p_off, 0), 0), 1000000);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_see(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if not public._pvp_rl(uid, 'q', 40) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    return jsonb_build_object('ok', true, 'off', o,
        'total', (select count(*) from public.pvp_ladder l join public.profiles q on q.id = l.user_id where l.env = ev and not q.banned),
        'rows', coalesce((select jsonb_agg(public._pvp_card(z.user_id, ev) || jsonb_build_object('rk', z.rk, 'w', z.w, 'l', z.l, 'dw', z.dw, 'dl', z.dl, 'champ', z.champ, 'best', z.best) order by z.rk) from (
            select l.* from public.pvp_ladder l join public.profiles q on q.id = l.user_id where l.env = ev and not q.banned order by l.rk offset o limit 50) z), '[]'::jsonb));
end $$;

-- 開始一場挑戰。p_name＝對手的角色名稱（要在我現在的對手清單裡）；p_key＝用戶端產生的重送識別碼（8～40 個英數字、底線、減號）。
-- 同一個 p_key 重送（還在進行中）拿回同一場（again: true，不會多扣次數）。次數在這裡扣，之後放棄、斷線、逾時都不會還。
-- 防守方不會被通知、不會被鎖住，他的存檔與正在進行的活動完全不受影響。
-- 回傳 { ok: true, id, seed, init: { v, tmax, bal, a: 我的配置＋rk, d: 對手的配置＋rk }, t0, left, again }
--   或 { ok: false, reason: banned｜restart｜ops｜off｜staff（測試帳號與 GM 在正式站不上榜）｜cv｜bad（參數）｜join（還沒進排行榜：先呼叫 pvp_state）
--        ｜busy（另一場還在進行中，附 id）｜key（這個識別碼用過了）｜slow（開場太頻繁）｜left（今天的次數用完了）｜self｜gone（對手已經不在你的清單裡：重新整理） }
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

-- 交出這一場的操作紀錄。p_inp：不透明字串（最多 20000 字，只能有英數字與 _ . , : -；格式由戰鬥核心決定）；p_claim：用戶端自己算的結果（選填，小於 500 字）。
-- 只有發起的人能交、只能交一次（已經交過或已經結算＝回傳目前的狀態，不改任何東西）。超過 t0 + tmax + grace 秒＝逾時落敗。
-- 走營運閘門的「結算」類別：停機維護中、競技場被個別暫停時，已經開始的一場照樣能交（和副本結算相同）；全服緊急維護一律擋（那一場之後逾時）。
-- 回傳 { ok: true, st: sub｜done｜void, late（true＝逾時落敗） } 或 { ok: false, reason: banned｜ops｜none（不是你的戰鬥）｜bad（操作紀錄格式不對；可以修正後重送） }
create or replace function public.pvp_submit(p_id uuid, p_inp text, p_claim jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._pvp_cfg();
    b   public.pvp_battles;
    el  numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles q where q.id = uid and q.banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    select * into b from public.pvp_battles x where x.id = p_id and x.atk = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if b.st <> 'open' then return jsonb_build_object('ok', true, 'st', b.st, 'dup', true); end if;
    el := round(extract(epoch from now() - b.t0)::numeric, 1);
    if el > public._pvp_num(c, 'tmax', 60, 10, 600) + public._pvp_num(c, 'grace', 45, 5, 600) then
        perform public._pvp_expire(b.id);
        return jsonb_build_object('ok', true, 'st', 'done', 'late', true);
    end if;
    if p_inp is null or char_length(p_inp) > 20000 or p_inp !~ '^[0-9a-zA-Z_.,:-]*$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.pvp_battles set st = 'sub', sub_at = now(), inp = p_inp,
        claim = jsonb_build_object('el', el, 'c', case when p_claim is not null and char_length(p_claim::text) <= 500 then p_claim end) where id = b.id;
    return jsonb_build_object('ok', true, 'st', 'sub');
end $$;

-- 一場戰鬥的結果。發起的人與防守的人隨時可以看；其他人只能看已經結算的（公開戰報）。唯讀。
-- 回傳 { ok: true, id, at, t0, st, an, ac, alv, dn, dc, dlv, win, ark, drk, ark1, drk1, sw 有沒有交換名次, t 戰鬥秒數, why, rep 回放還在, res: 驗證結果, mine: atk｜def｜null }
--   或 { ok: false, reason: off｜none }
create or replace function public.pvp_result(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    b   public.pvp_battles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._pvp_see(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into b from public.pvp_battles x where x.id = p_id and x.env = ev;
    if not found or (b.st <> 'done' and uid not in (b.atk, b.def)) then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    return public._pvp_row(b) || jsonb_build_object('ok', true, 'res', b.res, 'mine', case when uid = b.atk then 'atk' when uid = b.def then 'def' end);
end $$;

-- 測試環境專用：把自己今天的挑戰次數歸零（Beta 開發服才有；內測服、公開測試服一律拒絕）。
-- 只刪自己今天在 Beta 的那一列次數紀錄；排名、戰績、每週場次、獎勵與戰鬥紀錄都不動。
-- 回傳 { ok: true, left } 或 { ok: false, reason: env（不是測試環境）｜off｜banned }
create or replace function public.pvp_test_reset() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    ev   text := public._soul_env();
    dayn integer := public._pvp_num(public._pvp_cfg(), 'day', 5, 0, 100)::integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if ev is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_role_ok(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    delete from public.pvp_day d where d.env = 'beta' and d.user_id = uid and d.day = public._today();
    return jsonb_build_object('ok', true, 'left', dayn);
end $$;

-- 戰鬥紀錄。p_kind：atk 我發起的（含等驗證的）｜def 我被挑戰的（已結算）｜pub 公開戰報（這一站所有通過驗證的戰鬥）。
-- 一頁 20 筆、新的在前；p_before＝上一頁最後一筆的 at（第一頁不給）。唯讀（只寫頻率紀錄）；完整的回放資料不在這裡，點開才用 pvp_replay 取。
-- 回傳 { ok: true, more, rows: [{ id, at, t0, st, an, ac, alv, dn, dc, dlv, win 挑戰者獲勝, ark, drk, ark1, drk1, sw, t, why, rep }] } 或 { ok: false, reason: banned｜off｜bad｜slow }
create or replace function public.pvp_list(p_kind text, p_before timestamptz default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    rs  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_see(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_kind is null or p_kind not in ('atk', 'def', 'pub') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if not public._pvp_rl(uid, 'q', 40) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    -- atk／def 依開場時間排序與翻頁（at＝開場時間）；pub 依結算時間（at＝結算時間）
    if p_kind = 'atk' then
        select coalesce(jsonb_agg(public._pvp_row(z.r) || jsonb_build_object('at', z.k) order by z.k desc), '[]'::jsonb) into rs from (
            select x as r, x.t0 as k from public.pvp_battles x where x.atk = uid and x.env = ev and x.st in ('sub', 'done', 'void') and (p_before is null or x.t0 < p_before) order by x.t0 desc limit 21) z;
    elsif p_kind = 'def' then
        select coalesce(jsonb_agg(public._pvp_row(z.r) || jsonb_build_object('at', z.k) order by z.k desc), '[]'::jsonb) into rs from (
            select x as r, x.t0 as k from public.pvp_battles x where x.def = uid and x.env = ev and x.st = 'done' and (p_before is null or x.t0 < p_before) order by x.t0 desc limit 21) z;
    else
        select coalesce(jsonb_agg(public._pvp_row(z.r) || jsonb_build_object('at', z.k) order by z.k desc), '[]'::jsonb) into rs from (
            select x as r, x.done_at as k from public.pvp_battles x where x.env = ev and x.st = 'done' and x.vok and (p_before is null or x.done_at < p_before) order by x.done_at desc limit 21) z;
    end if;
    return jsonb_build_object('ok', true, 'more', jsonb_array_length(rs) > 20,
        'rows', coalesce((select jsonb_agg(e.v order by e.i) from jsonb_array_elements(rs) with ordinality e(v, i) where e.i <= 20), '[]'::jsonb));
end $$;

-- 取一場的回放（點選觀看或下載時才呼叫）。任何這一站能看競技場的登入玩家都能看已結算的戰鬥——不限發起的人、防守的人。
-- 每個帳號每分鐘最多 rl 次（預設 12）。回傳 { ok: true, data, bytes, keep, meta: { id, at, an, ac, alv, dn, dc, dlv, win, ark, drk, sw, v } }
--   或 { ok: false, reason: banned｜off｜slow｜none（沒有這一場或還沒結算）｜gone（回放已到期） }
create or replace function public.pvp_replay(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    b   public.pvp_battles;
    r   public.pvp_replays;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._pvp_see(ev, p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if not public._pvp_rl(uid, 'r', public._pvp_num(public._pvp_cfg(), 'rl', 12, 1, 600)::integer) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    select * into b from public.pvp_battles x where x.id = p_id and x.env = ev and x.st = 'done';
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into r from public.pvp_replays x where x.battle = b.id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    return jsonb_build_object('ok', true, 'data', r.data, 'bytes', r.bytes, 'keep', r.keep,
        'meta', jsonb_build_object('id', b.id, 'at', b.done_at, 'an', b.an, 'ac', b.ac, 'alv', b.alv, 'dn', b.dn, 'dc', b.dc, 'dlv', b.dlv, 'win', b.win, 'ark', b.ark, 'drk', b.drk,
            'sw', b.ark1 is not null, 'v', coalesce(b.res -> 'v', '1'::jsonb)));
end $$;

-- 結算一場（內部；只有驗證服務經 pvp_svc 呼叫）。p_res＝重演的結果 { w: 0|1, t 刻數, s 秒數, ha, hd, why, h, v … }；p_rep＝回放（可以沒有）；
-- p_bad＝操作紀錄不合法的原因（超速、閃避冷卻不對、格式錯誤、時間對不上…；有值＝挑戰者落敗）。
-- 一場只結算一次：狀態不是 sub＝{ ok: true, dup: true }，什麼都不改。
-- 名次交換只在「挑戰者獲勝，而且結算當下兩人都還在榜上、挑戰者沒有被停權、挑戰者現在的名次仍在對手後面」時發生——
-- 兩個人先後打贏同一位對手，後結算的那一個只有在對手現在的名次還在他前面時才換得到。
-- 異常只記錄（asset_flags），不自動處分：用戶端自己算的勝負和重演不同（pvp_desync）、同一對 24 小時內贏 3 次以上（pvp_pair）、
-- 前 100 名的防守方幾乎沒穿裝備而落敗（pvp_naked）、操作不合法（pvp_bad；正式站同一個帳號 24 小時內 3 次以上才進事件中心）。
create or replace function public._pvp_settle(p_id uuid, p_res jsonb, p_rep text, p_bad text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb := public._pvp_cfg();
    ev  text;
    b   public.pvp_battles;
    a   public.pvp_ladder;
    d   public.pvp_ladder;
    bad text := nullif(left(btrim(coalesce(p_bad, '')), 40), '');
    rs  jsonb;
    won boolean;
    sw  boolean := false;
    dsy boolean;
    rep boolean := false;
    fl  text;
    nb  integer;
begin
    select x.env into ev from public.pvp_battles x where x.id = p_id;
    if ev is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    perform public._pvp_lock(ev);
    perform public._pvp_tick(ev);
    select * into b from public.pvp_battles x where x.id = p_id for update;
    if b.st <> 'sub' then return jsonb_build_object('ok', true, 'dup', true, 'st', b.st); end if;
    if jsonb_typeof(p_res) is distinct from 'object' or coalesce(p_res ->> 'w', '') not in ('0', '1') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    rs := case when char_length(p_res::text) <= 2000 then p_res else '{}'::jsonb end || jsonb_build_object('w', (p_res ->> 'w')::integer,
        't', least(greatest(floor(public._jnum(p_res -> 't')), 0), 10000000), 's', least(greatest(round(public._jnum(p_res -> 's'), 1), 0), 100000),
        'ha', least(greatest(floor(public._jnum(p_res -> 'ha')), 0), 1000000000), 'hd', least(greatest(floor(public._jnum(p_res -> 'hd')), 0), 1000000000),
        'why', left(coalesce(p_res ->> 'why', ''), 24), 'h', left(coalesce(p_res ->> 'h', ''), 64));
    if bad is not null then rs := rs || jsonb_build_object('w', 0, 'why', 'bad'); end if;
    won := bad is null and (rs ->> 'w') = '1';
    dsy := bad is null and coalesce(jsonb_typeof(b.claim -> 'c' -> 'w') = 'number' and (b.claim -> 'c' -> 'w') <> (rs -> 'w'), false); -- 用戶端自己算的勝負和重演不同
    fl := coalesce(bad, case when dsy then 'desync' end);
    select * into a from public.pvp_ladder l where l.env = ev and l.user_id = b.atk;
    select * into d from public.pvp_ladder l where l.env = ev and l.user_id = b.def;
    update public.pvp_ladder set w = w + case when won then 1 else 0 end, l = l + case when won then 0 else 1 end, last_at = now() where env = ev and user_id = b.atk;
    update public.pvp_ladder set dw = dw + case when won then 0 else 1 end, dl = dl + case when won then 1 else 0 end where env = ev and user_id = b.def;
    if won and a.user_id is not null and d.user_id is not null and a.rk > d.rk
       and not coalesce((select q.banned from public.profiles q where q.id = b.atk), true) then
        update public.pvp_ladder set rk = case when user_id = b.atk then d.rk else a.rk end, best = case when user_id = b.atk then least(best, d.rk) else best end
            where env = ev and user_id in (b.atk, b.def);
        sw := true;
    end if;
    if p_rep is not null and p_rep <> '' then
        if octet_length(p_rep) <= public._pvp_num(c, 'cap_kb', 96, 1, 1024) * 1024 then
            insert into public.pvp_replays (battle, data, bytes) values (b.id, p_rep, octet_length(p_rep)) on conflict (battle) do nothing;
            rep := true;
        else
            fl := coalesce(fl, 'big');
        end if;
    end if;
    update public.pvp_battles set st = 'done', done_at = now(), res = rs, win = won, vok = bad is null, flag = fl,
        ark1 = case when sw then d.rk end, drk1 = case when sw then a.rk end,
        inp = case when fl is null and rep then null else inp end -- 沒有異常、回放也存好了：操作紀錄不留（回放就是紀錄）；有異常的留作證據
        where id = b.id;
    perform public._pvp_econ(ev, (select q.role from public.profiles q where q.id = b.atk), jsonb_build_object('pvp_done', 1, 'pvp_win', case when won then 1 else 0 end, 'pvp_swap', case when sw then 1 else 0 end));
    -- 異常紀錄（只記錄，不處分）
    if bad is not null then
        perform public._flag(b.atk, 'pvp_bad', 2, b.id::text, jsonb_build_object('env', ev, 'why', bad, 'def', b.dn, 'el', b.claim -> 'el'));
        select count(*) into nb from public.pvp_battles x where x.atk = b.atk and x.env = ev and x.st = 'done' and not x.vok and x.flag is not null and x.flag not in ('big') and x.done_at > now() - interval '24 hours';
        if ev = 'prod' and nb >= 3 then
            perform public._sec_event('pvp_bad', b.atk, '競技場：操作紀錄多次無法通過驗證', jsonb_build_object('env', ev, 'n', nb, 'why', bad, 'battle', b.id), 2);
        end if;
    elsif dsy then
        perform public._flag(b.atk, 'pvp_desync', 1, b.id::text, jsonb_build_object('env', ev, 'claim', b.claim -> 'c', 'res', rs, 'cv', b.cv));
    end if;
    if won then
        if (select count(*) from public.pvp_battles x where x.atk = b.atk and x.def = b.def and x.env = ev and x.st = 'done' and x.win and x.done_at > now() - interval '24 hours') >= 3 then
            perform public._flag(b.atk, 'pvp_pair', 1, b.def::text || ':' || public._today(), jsonb_build_object('env', ev, 'an', b.an, 'dn', b.dn));
        end if;
        if b.drk <= 100 and jsonb_typeof(b.init -> 'd' -> 'eq') = 'object' and (select count(*) from jsonb_object_keys(b.init -> 'd' -> 'eq')) <= 3 then
            perform public._flag(b.def, 'pvp_naked', 1, public._today(), jsonb_build_object('env', ev, 'an', b.an, 'dn', b.dn, 'drk', b.drk, 'eq', b.init -> 'd' -> 'eq'));
        end if;
    end if;
    -- TODO（用戶端配合後再開）：挑戰成功登上第 1 名的世界廣播。現有的廣播種類沒有適合的，新的種類舊版用戶端不認得；
    --   而且這裡是驗證服務的請求（沒有站別標頭），要用明確的站別寫入 world_bc，不能直接用 _bc_add。
    return jsonb_build_object('ok', true, 'win', won, 'sw', sw, 'ark1', case when sw then d.rk end, 'drk1', case when sw then a.rk end);
end $$;

-- 驗證服務的接口（只開放給 anon＝用 publishable key 呼叫；真正的身分是請求標頭 x-ol-pvp-key 的專用金鑰，資料庫只存雜湊）。
-- 站別由金鑰決定，不採信請求內容；失敗回 401／{ ok: false }，不丟例外（例外會把請求內容寫進資料庫的錯誤紀錄）。
--   ping → { ok, env, now }
--   next → { ok, jobs: [{ id, seed, init, inp, el 交出時經過的秒數, tries }] }：這一站最舊的 8 場等驗證的戰鬥（10 秒內交出去過的先不重複給）。
--          不改變戰鬥狀態，交回 done 之前會一直重給；同一場給了 20 次還沒結果＝作廢（不算落敗、次數不退），並通知營運。順便把逾時的戰鬥結掉。
--   done { id, res, rep, bad } → _pvp_settle 的回傳（重送＝dup）
create or replace function public.pvp_svc(p_what text, p_arg jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    h    text;
    k    public.pvp_keys;
    env0 text;
    id0  uuid;
    r    record;
    out  jsonb := '[]'::jsonb;
    nv   integer := 0;
begin
    begin h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-pvp-key'; exception when others then h := null; end;
    if h is null or h !~ '^olp_[A-Za-z0-9_-]{43}$' then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    select * into k from public.pvp_keys where hash = sha256(convert_to(h, 'UTF8')) and revoked_at is null for update;
    if not found then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    if k.last_at is null or k.last_at < now() - interval '60 seconds' then update public.pvp_keys set last_at = now() where id = k.id; end if;
    env0 := k.env;
    if p_what = 'ping' then
        return jsonb_build_object('ok', true, 'env', env0, 'now', now());
    elsif p_what = 'next' then
        perform public._pvp_timeouts(env0);
        for r in select x.id, x.atk from public.pvp_battles x where x.env = env0 and x.st = 'sub' and x.tries >= 20 for update loop
            update public.pvp_battles set st = 'void', flag = 'verify', done_at = now() where id = r.id;
            perform public._flag(r.atk, 'pvp_verify', 2, r.id::text, jsonb_build_object('env', env0));
            nv := nv + 1;
        end loop;
        if nv > 0 then
            begin
                perform public._event('pvp', 3, '競技場：有戰鬥一直無法完成驗證，已作廢（' || case env0 when 'prod' then '正式站' else 'Beta' end || '）', jsonb_build_object('env', env0, 'n', nv),
                    'pvp_verify:' || env0 || ':' || public._today(), 'urgent', env0, 'system');
            exception when others then null;
            end;
        end if;
        for r in select x.* from public.pvp_battles x where x.env = env0 and x.st = 'sub' and (x.try_at is null or x.try_at < now() - interval '10 seconds')
                 order by x.sub_at limit 8 for update loop
            update public.pvp_battles set tries = tries + 1, try_at = now() where id = r.id;
            out := out || jsonb_build_object('id', r.id, 'seed', r.seed, 'init', r.init, 'inp', r.inp, 'el', r.claim -> 'el', 'tries', r.tries + 1);
        end loop;
        return jsonb_build_object('ok', true, 'jobs', out);
    elsif p_what = 'done' then
        begin id0 := (p_arg ->> 'id')::uuid; exception when others then id0 := null; end;
        if id0 is null or not exists (select 1 from public.pvp_battles x where x.id = id0 and x.env = env0) then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
        return public._pvp_settle(id0, p_arg -> 'res', case when jsonb_typeof(p_arg -> 'rep') = 'string' then p_arg ->> 'rep' end, case when jsonb_typeof(p_arg -> 'bad') = 'string' then p_arg ->> 'bad' end);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'what');
end $$;

-- ── GM
-- 最近的戰鬥（含異常標記、帳號編號、用戶端回報、驗證次數）。p_env：prod｜beta；p_n：最多 200
create or replace function public.gm_pvp_recent(p_env text, p_n integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true, 'rows', coalesce((select jsonb_agg(public._pvp_row(z.r) || jsonb_build_object('atk', (z.r).atk, 'def', (z.r).def, 'flag', (z.r).flag, 'vok', (z.r).vok, 'claim', (z.r).claim, 'res', (z.r).res,
            'tries', (z.r).tries, 'cv', (z.r).cv, 'keep', coalesce((select k.keep from public.pvp_replays k where k.battle = (z.r).id), false)) order by z.k desc)
        from (select x as r, x.t0 as k from public.pvp_battles x where x.env = p_env order by x.t0 desc limit least(greatest(coalesce(p_n, 50), 1), 200)) z), '[]'::jsonb));
end $$;
-- 封存／取消封存一份回放（稽核、異常戰鬥：封存的不受 24 小時與總量上限清除）。寫稽核紀錄。回放已經清掉＝gone
create or replace function public.gm_pvp_keep(p_id uuid, p_on boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    update public.pvp_replays set keep = coalesce(p_on, true) where battle = p_id;
    get diagnostics n = row_count;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'pvp_keep', null, jsonb_build_object('battle', p_id, 'keep', coalesce(p_on, true)));
    return jsonb_build_object('ok', true, 'keep', coalesce(p_on, true));
end $$;
-- 每週結算：試算（p_dry = true，預設：依現在的排名列出誰會拿到什麼、這一週結算過了沒）或手動執行（和自動結算同一個函式，一週只會做一次）。
-- 只能結算已經結束的週（p_wk＝那一週的週一，不晚於上一週）。排程沒跑、結算失敗後補做用。
create or replace function public.gm_pvp_week(p_env text, p_wk date, p_dry boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env is null or p_env not in ('prod', 'beta') or p_wk is null or p_wk <> date_trunc('week', p_wk::timestamp)::date or p_wk > public._raid_wk() - 7 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if coalesce(p_dry, true) then
        return jsonb_build_object('ok', true, 'dry', true, 'env', p_env, 'wk', p_wk, 'done', (select to_jsonb(w) from public.pvp_weeks w where w.env = p_env and w.wk = p_wk),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('rk', t.r_rk, 'n', t.r_name, 'code', t.r_code, 'dia', t.r_dia) order by t.r_rk) from public._pvp_week_rows(p_env, p_wk) t), '[]'::jsonb),
            'paid', coalesce((select jsonb_agg(jsonb_build_object('rk', x.rk, 'n', (select q.name from public.profiles q where q.id = x.user_id), 'code', x.code, 'dia', x.dia, 'mail', x.mail_id) order by x.rk)
                from public.pvp_week_rw x where x.env = p_env and x.wk = p_wk), '[]'::jsonb));
    end if;
    perform public._pvp_lock(p_env);
    r := public._pvp_week_settle(p_env, p_wk);
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'pvp_week_gm', null, jsonb_build_object('env', p_env, 'wk', p_wk, 'r', r));
    return r;
end $$;
-- 把一位玩家移到排行榜最後一名（他後面的人各往前一名）。停權或確認作弊的帳號占著名次時用；要填原因，寫稽核紀錄。不刪戰績。
create or replace function public.gm_pvp_drop(p_env text, p_name text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    t  public.profiles;
    me public.pvp_ladder;
    mx integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env is null or p_env not in ('prod', 'beta') or char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into t from public.profiles q where lower(q.name) = lower(coalesce(p_name, ''));
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    perform public._pvp_lock(p_env);
    perform public._pvp_tick(p_env);
    select * into me from public.pvp_ladder l where l.env = p_env and l.user_id = t.id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select max(l.rk) into mx from public.pvp_ladder l where l.env = p_env;
    update public.pvp_ladder set rk = case when user_id = t.id then mx else rk - 1 end where env = p_env and rk >= me.rk;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'pvp_drop', t.id, jsonb_build_object('env', p_env, 'from', me.rk, 'to', mx, 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true, 'from', me.rk, 'to', mx);
end $$;

revoke all on function public._pvp_cfg(), public._pvp_num(jsonb, text, numeric, numeric, numeric), public._pvp_mode(text), public._pvp_roles(text), public._pvp_role_ok(text, text), public._pvp_on(text),
    public._pvp_see(text, text), public._pvp_lock(text), public._pvp_rl(uuid, text, integer), public._pvp_econ(text, text, jsonb), public._pvp_lcfg(uuid), public._pvp_cls(jsonb, jsonb),
    public._pvp_card(uuid, text), public._pvp_snap(uuid, text), public._pvp_targets(text, uuid), public._pvp_expire(uuid), public._pvp_timeouts(text), public._pvp_week_rows(text, date),
    public._pvp_week_settle(text, date), public._pvp_tick(text), public._pvp_sweep(), public._pvp_cron(), public._pvp_row(public.pvp_battles), public._pvp_settle(uuid, jsonb, text, text),
    public.pvp_state(), public.pvp_board(integer), public.pvp_start(text, text), public.pvp_submit(uuid, text, jsonb), public.pvp_result(uuid), public.pvp_list(text, timestamptz), public.pvp_replay(uuid),
    public.pvp_svc(text, jsonb), public.gm_pvp_recent(text, integer), public.gm_pvp_keep(uuid, boolean), public.gm_pvp_week(text, date, boolean), public.gm_pvp_drop(text, text, text) from public, anon, authenticated;
grant execute on function public.pvp_state(), public.pvp_board(integer), public.pvp_start(text, text), public.pvp_submit(uuid, text, jsonb), public.pvp_result(uuid), public.pvp_list(text, timestamptz), public.pvp_replay(uuid),
    public.gm_pvp_recent(text, integer), public.gm_pvp_keep(uuid, boolean), public.gm_pvp_week(text, date, boolean), public.gm_pvp_drop(text, text, text) to authenticated;
revoke all on function public.pvp_test_reset() from public, anon, authenticated;
grant execute on function public.pvp_test_reset() to authenticated;
grant execute on function public.pvp_svc(text, jsonb) to anon; -- 驗證服務用 publishable key 呼叫；真正的身分是請求標頭裡的專用金鑰
do $$
begin
    if has_function_privilege('authenticated', 'public.pvp_svc(text, jsonb)', 'execute') or not has_function_privilege('anon', 'public.pvp_svc(text, jsonb)', 'execute') then raise exception 'pvp_svc 的權限不對（只能 anon）'; end if;
    if has_function_privilege('authenticated', 'public._pvp_settle(uuid, jsonb, text, text)', 'execute') or has_function_privilege('anon', 'public._pvp_settle(uuid, jsonb, text, text)', 'execute') then raise exception '_pvp_settle 對外開放了'; end if;
    if has_table_privilege('anon', 'public.pvp_keys', 'select') or has_table_privilege('authenticated', 'public.pvp_keys', 'select') or has_table_privilege('authenticated', 'public.pvp_battles', 'select')
       or has_table_privilege('authenticated', 'public.pvp_ladder', 'select') or has_table_privilege('authenticated', 'public.pvp_replays', 'select') then raise exception 'pvp 資料表開放給了用戶端角色'; end if;
end $$;
-- 排程（pg_cron，Supabase 內建、免費；沒有 pg_cron 的環境例如本機測試資料庫就略過）：每 10 分鐘結算到期的週、清理回放與逾時的戰鬥。同名排程會覆蓋。
do $$
begin
    if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
        create extension if not exists pg_cron;
        perform cron.schedule('pvp-tick', '*/10 * * * *', 'select public._pvp_cron()');
    end if;
end $$;
-- @pvp-end

-- 營運管理中心：可個別暫停的功能多一個 pvp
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
        if not (x in ('dungeon', 'raid', 'market', 'enhance', 'shop', 'mail', 'soul', 'wh', 'job', 'voice', 'chat', 'pvp') or (x like 'dg:%' and dgs ? substr(x, 4))) then return jsonb_build_object('ok', false, 'reason', 'pause', 'k', x); end if;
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
revoke execute on function public.gm_ops_set(text, text, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.gm_ops_set(text, text, jsonb, text, text, jsonb) to authenticated;

commit;
