-- OLDLAND Survivors 資料庫更新：招魂第四輪（村莊魂魄展示的展示憑證與核對）。由 tools/gen-patch-soul4.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。loot.sql／loot-beta.sql 不變。不改任何資料。
-- 1. tf_state 多回傳 vt：{ 魂魄: 展示憑證 }，只有目前這一站已收服的魂魄（憑證 = 伺服器密鑰＋站別＋名稱＋魂魄的雜湊前 16 字）。
-- 2. soul_show_ok([[名稱, 魂魄, 憑證], …])：別人看到村莊裡的魂魄時批次核對（最多 40 筆；不讀玩家資料表、不寫入）。這一站的招魂開關 off 時一律不成立。
-- 正式站的開關仍是 off：正式站不會出現任何魂魄展示。回退：supabase/patch-soul4-rollback.sql。
begin;
-- ───────────────────────── 招魂・魂魄・融合・收藏（2026-12-09；前身：變身卡・合成・收藏，內部命名 tf_／tc_／tfscroll 沿用） ─────────────────────────
-- 怪物的魂魄可以收服。設定在掉落設定的 tf（src/loot.js 的 CFG.tf；測試期間只在 loot_beta），開關在 game_config 'tf'。
--   * 魂魄不是背包道具：第一次取得 → 帳號永久收服（tf_unlocks，計入圖鑑與收藏）；重複取得 → 魂魄庫（soul_bank，只用來融合）。不占背包與倉庫、不能擺攤、不能寄信。
--     所有產出都由伺服器決定並直接入庫（_soul_give）：招魂（soul_summon）、融合（soul_fuse）、GM 營運活動發放（gm_soul_give）、Beta 測試補給（tf_kit）。
--     **怪物、精英、BOSS、討伐寶箱與通關獎勵都不產出魂魄**（2026-12-09 完整移除狩獵魂魄；新增怪物可以加進招魂池，但不代表牠會掉魂魄）。
--   * 站別隔離：收服（tf_unlocks）與魂魄庫（soul_bank）依站別（env = prod｜beta，_soul_env）分開記——在 Beta 取得的魂魄、用它們融合出來的魂魄、因此完成的收藏，
--     在正式站一律不存在；正式站取得的也不會出現在 Beta。Beta 與正式站共用帳號與存檔，所以測試資產靠這個欄位隔離（測試鑽石另放 soul_tdia）。
--   * 招魂（soul_summon）：普通＝金幣、高級＝鑽石（單次／十次）；價格、貨幣與各品質機率在 tf.sum。扣款、擲骰、入庫、紀錄在同一個交易裡。
--   * 融合（soul_fuse）：魂魄庫裡同品質 n 個 → 1 個（升階機率 fuse.up[品質]，否則同品質隨機一個）；已永久收服的不會被消耗。
--   * 重複請求：招魂與融合都帶用戶端產生的識別碼（soul_ops 唯一鍵）——同一個識別碼重送、另一個分頁重送只回傳原本的結果，不再扣款、不再抽；
--     不同識別碼但存檔版本（rev）過期 → stale。斷線後用 soul_op(識別碼) 查回已完成的結果（只讀）。
--   * 出征（tf_run_start）：選了魂魄入體才呼叫。檢查收服、扣 1 張招魂幡、開場（run_start）在同一個交易裡——開場被拒絕就不扣；
--     p_key（用戶端每次出征產生一次）讓斷線重送、重複點擊都對應到同一場，不會扣第二張，也不會多開一場。
--   * 收藏組合的永久能力由收服紀錄算出（設定 tf.sets，每組只算一次，總量受 tf.cap 限制），不另外發放任何道具，所以沒有「重複領取」。
--   * 開關 game_config 'tf'：on = 各站開放對象（off｜tester｜all）。正式站預設 off：不能招魂／融合／購買招魂幡／魂魄入體出征。
--   * Beta 期間的變身卡（背包道具）由 _soul_migrate 一次性轉進魂魄庫（見函式說明）。
-- 管不到的事（如實記錄）：戰鬥在用戶端進行，魂魄的能力加成由用戶端套用——和既有的用戶端戰鬥同一層級；伺服器保證的是魂魄、收服、招魂幡、金幣與鑽石的帳。
alter table public.runs add column if not exists tf text;  -- 這一場入體的魂魄（tf_run_start 寫入）
alter table public.runs add column if not exists tfk text; -- 出征請求的識別碼（同一個識別碼只會開一場、扣一張招魂幡）
create unique index if not exists runs_tfk on public.runs (user_id, tfk) where tfk is not null;
create table if not exists public.tf_unlocks (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    at      timestamptz not null default now(),
    env     text not null default 'prod', -- 在哪一站收服的（prod｜beta）；兩站各算各的
    primary key (user_id, form, env)
);
-- 魂魄與招魂幡的流水（GM 統計與追蹤用）：ev = sum 招魂｜fuse 融合｜gm GM 營運活動發放｜drop／bank 舊版的副本掉落與結算入庫（2026-12-09 起不再產生）｜buy 買招魂幡｜run 魂魄入體出征｜kit Beta 測試補給｜mig 變身卡轉換｜use 舊版使用卡片
create table if not exists public.tf_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    role    text,
    ev      text not null,
    k       text,            -- 魂魄（tc_<魂魄>）／招魂幡
    q       smallint,        -- 品質
    n       integer not null default 1,
    res     text,            -- fuse：得到的魂魄
    up      boolean,         -- fuse：有沒有升階
    gold    numeric not null default 0,
    ref     jsonb
);
alter table public.tf_log add column if not exists dia numeric not null default 0;
alter table public.tf_log add column if not exists isnew boolean; -- 這一個是不是新收服（否則進魂魄庫）
create index if not exists tf_log_at on public.tf_log (at);
create index if not exists tf_log_user on public.tf_log (user_id, at desc);
-- 魂魄庫：重複取得的魂魄（融合材料）。永久收服的那一個在 tf_unlocks，不在這裡
create table if not exists public.soul_bank (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    n       integer not null default 0 check (n >= 0),
    env     text not null default 'prod', -- 站別（prod｜beta）
    primary key (user_id, form, env)
);
-- 站別隔離（2026-12-09）：舊版的主鍵是 (user_id, form)、不分站別。到這一版為止魂魄只在 Beta 開放過，所以現有的收服與魂魄庫全部算 Beta 的。
-- 只在主鍵還沒有 env 的資料庫執行一次（之後重跑不會再動資料）。
do $$
begin
    if not exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                   where k.conrelid = 'public.tf_unlocks'::regclass and k.contype = 'p' and a.attname = 'env') then
        update public.tf_unlocks set env = 'beta' where env is distinct from 'beta';
        alter table public.tf_unlocks alter column env set default 'prod', alter column env set not null;
        alter table public.tf_unlocks drop constraint tf_unlocks_pkey;
        alter table public.tf_unlocks add primary key (user_id, form, env);
    end if;
    if not exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
                   where k.conrelid = 'public.soul_bank'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.soul_bank add column if not exists env text;
        update public.soul_bank set env = 'beta' where env is distinct from 'beta';
        alter table public.soul_bank alter column env set default 'prod', alter column env set not null;
        alter table public.soul_bank drop constraint soul_bank_pkey;
        alter table public.soul_bank add primary key (user_id, form, env);
    end if;
end $$;
-- 招魂與融合的紀錄（每次操作一筆；key = 用戶端的識別碼，重送只回傳這一筆的結果）。kind = n 普通招魂｜h 高級招魂｜f 融合
create table if not exists public.soul_ops (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    key     text not null,
    kind    text not null,
    n       integer not null default 1, -- 招魂次數／融合用掉的個數
    cur     text,                       -- gold｜dia
    cost    numeric not null default 0,
    res     jsonb not null,             -- 招魂 [{ f, q, new }]；融合 { got, q, up, new, use }
    env     text,
    role    text,
    unique (user_id, key)
);
create index if not exists soul_ops_at on public.soul_ops (at);
-- 測試鑽石：Beta 測試補給（tf_kit）發的，只能在 Beta 站的高級招魂使用。和存檔裡的鑽石（data.dia）完全分開——
-- Beta 與正式站共用存檔，測試鑽石如果寫進存檔就能拿到正式站用，所以另外放在這張表，任何正式站的功能都讀不到它。
create table if not exists public.soul_tdia (
    user_id uuid primary key references auth.users (id) on delete cascade,
    n       numeric not null default 0 check (n >= 0)
);
-- Beta 測試錢包（2026-12-09）：同一張表再放測試金幣（g）與測試招魂幡（sc）。Beta 站的普通招魂、融合手續費、購買招魂幡只扣測試金幣，
-- 帶魂魄出征只扣測試招魂幡，測試補給也只補到這裡——不碰存檔裡的真實金幣與背包（存檔兩站共用）。正式站完全不讀這張表。
alter table public.soul_tdia add column if not exists g numeric not null default 0 check (g >= 0);
alter table public.soul_tdia add column if not exists sc integer not null default 0 check (sc >= 0);
alter table public.tf_unlocks enable row level security;
alter table public.tf_log enable row level security;
alter table public.soul_bank enable row level security;
alter table public.soul_ops enable row level security;
alter table public.soul_tdia enable row level security;
revoke all on public.tf_unlocks, public.tf_log, public.soul_bank, public.soul_ops, public.soul_tdia from anon, authenticated;
insert into public.game_config (k, v) values ('tf', '{"on":{"prod":"off","beta":"tester"}}'::jsonb) on conflict (k) do nothing;
-- 舊版（變身卡）的函式：使用卡片與卡片合成已經由收服與魂魄融合取代
drop function if exists public.tf_use(text, integer);
drop function if exists public.tf_fuse(jsonb, integer);
-- 狩獵魂魄（副本掉落）已移除
drop function if exists public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer);
drop function if exists public._tf_mob(jsonb, jsonb);

-- 這個角色在目前這一站能不能用變身卡系統（掉落設定裡要有 tf；開關照 game_config 'tf' 的 on）
create or replace function public._tf_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_typeof(public._cfg() -> 'tf') = 'object', false)
        and coalesce(public._aw_on(p_role, coalesce((select gc.v from public.game_config gc where gc.k = 'tf'), '{}'::jsonb)), false)
$$;

create or replace function public._tf_log(p_uid uuid, p_ev text, p_k text, p_q integer, p_n integer, p_res text, p_up boolean, p_gold numeric, p_ref jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, ref)
            values (p_uid, coalesce(public._client() ->> 'ch', 'prod'), (select p.role from public.profiles p where p.id = p_uid), p_ev, p_k, p_q::smallint, coalesce(p_n, 1), p_res, p_up, coalesce(p_gold, 0), p_ref);
    exception when others then null;
    end;
end $$;

-- 世界廣播（kind = 'tf'）：正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
create or replace function public._tf_bc(p_uid uuid, p_key text, p_data jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    p  public.profiles;
    ch text := coalesce(public._client() ->> 'ch', 'prod');
    i  bigint;
begin
    begin
        select * into p from public.profiles where id = p_uid;
        if not found or p.banned or not (p.role = 'player' or ch = 'beta') then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ch, 'tf', p_key, p_uid, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('n', coalesce(p.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        return i;
    exception when others then return null;
    end;
end $$;

-- 魂魄資產的站別：prod｜beta（用戶端標頭 x-ol-client 的頻道；沒有標頭 = prod）。收服與魂魄庫的所有讀寫都只看這一站。
-- ol.soul_env：只有伺服器內部的一次性轉換（_soul_migrate）在自己的交易裡指定，用戶端沒有任何途徑能設定它
create or replace function public._soul_env() returns text
language sql stable set search_path = '' as $$
    select coalesce(nullif(current_setting('ol.soul_env', true), ''), case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end)
$$;

-- 魂魄入庫（記在目前這一站，_soul_env）：第一次取得 → 永久收服（tf_unlocks），回傳 true；已經收服 → 魂魄庫 +1，回傳 false。
-- p_ev 有值時順手寫一筆流水（k = tc_<魂魄>）。呼叫的地方都已經鎖住這個帳號的存檔，所以同一個帳號不會並行入庫。
create or replace function public._soul_give(p_uid uuid, p_form text, p_ev text, p_ref jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    nw integer;
    ev text := public._soul_env();
begin
    insert into public.tf_unlocks (user_id, form, env) values (p_uid, p_form, ev) on conflict (user_id, form, env) do nothing;
    get diagnostics nw = row_count;
    if nw = 0 then
        insert into public.soul_bank as b (user_id, form, env, n) values (p_uid, p_form, ev, 1) on conflict (user_id, form, env) do update set n = b.n + 1;
    end if;
    if p_ev is not null then
        begin
            insert into public.tf_log (user_id, env, role, ev, k, q, n, isnew, ref)
                values (p_uid, ev, (select p.role from public.profiles p where p.id = p_uid), p_ev, 'tc_' || p_form,
                        (public._cfg() -> 'tf' -> 'forms' -> p_form ->> 'q')::smallint, 1, nw = 1, p_ref);
        exception when others then null;
        end;
    end if;
    return nw = 1;
end $$;

-- 這個帳號在目前這一站的魂魄庫 { 魂魄: 數量 }（只列還有的）與已收服清單
create or replace function public._soul_bank(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_uid and b.env = public._soul_env() and b.n > 0), '{}'::jsonb)
$$;
create or replace function public._soul_un(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_agg(u.form order by u.at, u.form) from public.tf_unlocks u where u.user_id = p_uid and u.env = public._soul_env()), '[]'::jsonb)
$$;

-- 這個帳號現在能用的測試鑽石：只有 Beta 站的測試玩家與 GM 才有（其他情況一律 0）
create or replace function public._soul_tdia(p_uid uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' and (select p.role from public.profiles p where p.id = p_uid) in ('tester', 'gm')
        then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0) else 0 end
$$;

-- Beta 測試錢包：Beta 站回傳 { dia: 測試鑽石, gold: 測試金幣, sc: 測試招魂幡 }（沒有領過補給 = 全部 0），正式站回傳 null（用戶端照常用存檔裡的金幣、鑽石與背包）
create or replace function public._soul_tw(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when public._soul_env() = 'beta' then coalesce((select jsonb_build_object('dia', t.n, 'gold', t.g, 'sc', t.sc) from public.soul_tdia t where t.user_id = p_uid),
        '{"dia": 0, "gold": 0, "sc": 0}'::jsonb) end
$$;

-- 村莊魂魄展示（2026-12-09）：城鎮連線是公開的轉送頻道，玩家送出的資料都可以被改。所以「我選的魂魄」附上一個伺服器發的展示憑證：
--   tok = sha256(伺服器密鑰 spec.key ':soul:' 站別 '|' 小寫名稱 '|' 魂魄) 的前 16 個十六進位字。只有已收服的魂魄、目前這一站才拿得到；
--   別人看到時把（名稱、魂魄、憑證）批次交給 soul_show_ok 核對（不讀任何資料表、不寫入），核對不過就不畫。Beta 的憑證在正式站核對不過。
create or replace function public._soul_vtok(p_env text, p_name text, p_form text) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':soul:' || p_env || '|' || lower(p_name) || '|' || p_form, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的展示憑證：{ 魂魄: 憑證 }，只有這一站已收服的魂魄
create or replace function public._soul_vt(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(u.form, public._soul_vtok(u.env, p.name, u.form)) from public.tf_unlocks u join public.profiles p on p.id = u.user_id
                     where u.user_id = p_uid and u.env = public._soul_env() and coalesce(p.name, '') <> ''), '{}'::jsonb)
$$;
-- 核對別人展示的魂魄：p_q = [[名稱, 魂魄, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站的招魂開關關著（off）時一律 false。
create or replace function public.soul_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                coalesce((select g.v -> 'on' ->> public._soul_env() from public.game_config g where g.k = 'tf'), 'off') <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                and x ->> 2 = public._soul_vtok(public._soul_env(), x ->> 0, x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

-- 進城時讀一次：{ ok, on, un: [已收服的魂魄], bank: { 魂魄: 魂魄庫裡的數量 }, tdia: 測試鑽石（只有 Beta 站的測試帳號有）, kit: 這個帳號能不能領 Beta 測試補給 }。沒開放 = { ok: true, on: false }
create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb, 'bank', '{}'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'vt', public._soul_vt(uid),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

-- 招魂：p_kind = 'n' 普通（金幣）｜'h' 高級（鑽石）；p_n = 1，或設定有 n10 時可以 10。價格、貨幣、各品質機率都在掉落設定的 tf.sum（沒有設定 = 不能招魂）。
-- 伺服器擲品質（p[品質] %）再從那個品質的魂魄裡平均抽一個；扣款、入庫（_soul_give）、紀錄（soul_ops）、存檔版本在同一個交易裡。
-- p_key：用戶端這一次招魂的識別碼（8～64 個字）。同一個識別碼再送一次（斷線重送、重複點擊、另一個分頁）只回傳原本那一次的結果（dup: true），不再扣款、不再抽。
-- Beta 站：一律只扣 Beta 測試錢包（soul_tdia：普通招魂扣測試金幣 g、高級招魂扣測試鑽石 n；紀錄的 cur = 'tgold'／'tdia'），不夠就拒絕——絕不動存檔裡的真實金幣與鑽石。
-- 回傳 { ok: true, kind, n, res: [{ f, q, new }], cur（gold｜dia｜tdia）, cost, rev, data, un, bank, tdia, bc } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | gold | dia }
create or replace function public.soul_summon(p_kind text, p_n integer, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    sm   jsonb;
    op   public.soul_ops;
    d    jsonb;
    rv   integer;
    cur  text;
    cost numeric;
    bal  numeric;
    r    numeric;
    q    integer;
    i    integer;
    j    integer;
    f    text;
    nw   boolean;
    res  jsonb := '[]'::jsonb;
    ec   jsonb := '{}'::jsonb;
    bc   bigint;
    b2   bigint;
    td   numeric := 0;
    tst  boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sm := c -> 'tf' -> 'sum' -> coalesce(p_kind, '');
    if p_kind is null or p_kind not in ('n', 'h') or p_n is null or p_key is null or char_length(p_key) not between 8 and 64
       or jsonb_typeof(sm) is distinct from 'object' or jsonb_typeof(sm -> 'p') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經招過：回傳原本的結果（不看存檔版本——那一次已經讓版本前進了）
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> p_kind or op.n <> p_n or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d,
            'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
    end if;
    cur := sm ->> 'cur';
    cost := case when p_n = 1 then (sm ->> 'cost')::numeric when p_n = 10 then (sm ->> 'n10')::numeric end;
    if cur is null or cur not in ('gold', 'dia') or cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 設定漏填 = 不能招魂
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bal := case when jsonb_typeof(d -> cur) = 'number' then (d ->> cur)::numeric else 0 end;
    tst := public._soul_env() = 'beta'; -- Beta 站只用測試錢包（存檔那一列已經鎖住，同一個帳號不會並行扣款）
    if tst then
        td := coalesce((select case when cur = 'gold' then t.g else t.n end from public.soul_tdia t where t.user_id = uid), 0);
        if td < cost then return jsonb_build_object('ok', false, 'reason', cur); end if;
    elsif bal < cost then return jsonb_build_object('ok', false, 'reason', cur); end if; -- 金幣／鑽石不夠：什麼都不扣
    for i in 1 .. p_n loop
        r := random() * 100; q := null;
        for j in 0 .. jsonb_array_length(sm -> 'p') - 1 loop
            if r < (sm -> 'p' ->> j)::numeric then q := j; exit; end if;
            r := r - (sm -> 'p' ->> j)::numeric;
        end loop;
        q := coalesce(q, 0); -- 機率合計不到 100 的零頭算最低品質
        f := null;
        select t.key into f from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q order by random() limit 1;
        if f is null then raise exception 'soul pool empty: q%', q using errcode = '22023'; end if; -- 設定錯誤：整筆退回，不扣款
        nw := public._soul_give(uid, f, 'sum', jsonb_build_object('kind', p_kind, 'key', p_key));
        res := res || jsonb_build_array(jsonb_build_object('f', f, 'q', q, 'new', nw));
        ec := ec || jsonb_build_object('soul_got|q' || q, coalesce((ec ->> ('soul_got|q' || q))::integer, 0) + 1);
        if q >= 3 then -- 紫色以上：世界廣播（紅色由用戶端顯示成傳說廣播）
            b2 := public._tf_bc(uid, 'ss:' || uid || ':' || p_key || ':' || i, jsonb_build_object('k', 'tc_' || f, 'q', q, 'src', 'sum', 'kind', p_kind));
            bc := coalesce(b2, bc);
        end if;
    end loop;
    if tst then
        cur := case when cur = 'gold' then 'tgold' else 'tdia' end;
        update public.soul_tdia t set g = t.g - case when cur = 'tgold' then cost else 0 end, n = t.n - case when cur = 'tdia' then cost else 0 end where t.user_id = uid;
        bal := td;
    else
        d := d || jsonb_build_object(cur, bal - cost);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; -- 用測試錢包時存檔內容不變，版本照樣前進（其他分頁同時送出的請求會被擋下）
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, p_kind, p_n, cur, cost, res, coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_summon', uid, jsonb_build_object('kind', p_kind, 'n', p_n, 'cur', cur, 'cost', cost, 'left', bal - cost, 'res', res, 'key', p_key, 'rev', rv + 1));
    perform public._econ(uid, ec || jsonb_build_object(cur || '_out:soul_sum', cost, 'soul_sum|' || p_kind, p_n));
    return jsonb_build_object('ok', true, 'kind', p_kind, 'n', p_n, 'res', res, 'cur', cur, 'cost', cost, 'rev', rv + 1, 'data', d,
        'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'bc', bc);
end $$;

-- 魂魄融合：p_souls = { 魂魄: 數量 }，全部同一個品質、合計剛好 fuse.n 個，只從魂魄庫（重複取得的）扣——已經永久收服的那一個不會被消耗。
-- 升階機率 fuse.up[品質]，否則得到同品質的隨機一個；結果一樣走 _soul_give（還沒收服的直接永久收服，否則進魂魄庫）。扣材料、扣手續費、發結果在同一個交易裡。
-- p_key 和 soul_summon 一樣：同一個識別碼重送只回傳原本的結果。
-- 回傳 { ok: true, got, q, up, new, fee, rev, data, un, bank, bc } 或 { ok: false, reason: banned | restart | ops | off | bad | top | stale | gold | noitem }
create or replace function public.soul_fuse(p_souls jsonb, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    fz   jsonb;
    op   public.soul_ops;
    d    jsonb;
    rv   integer;
    e    record;
    q    integer := null;
    q2   integer;
    tot  integer := 0;
    fee  numeric;
    tst  boolean := false;
    gold numeric;
    up   boolean;
    got  text;
    nw   boolean;
    res  jsonb;
    cnt  integer;
    bc   bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    fz := c -> 'tf' -> 'fuse';
    if p_souls is null or jsonb_typeof(p_souls) <> 'object' or jsonb_typeof(fz) is distinct from 'object' or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> 'f' or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid));
    end if;
    for e in select t.key as k, t.value as v from jsonb_each(p_souls) t order by t.key loop
        if not (c -> 'tf' -> 'forms') ? e.k or jsonb_typeof(e.v) <> 'number' or (e.v #>> '{}') !~ '^[0-9]{1,3}$' or (e.v #>> '{}')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if q is null then q := (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer; elsif q <> (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        tot := tot + (e.v #>> '{}')::integer;
    end loop;
    if q is null or tot <> coalesce((fz ->> 'n')::integer, 4) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if q >= jsonb_array_length(fz -> 'up') then return jsonb_build_object('ok', false, 'reason', 'top'); end if; -- 最高品質不能再融合
    fee := greatest(coalesce(public._at(fz -> 'fee', q), 0), 0);
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    tst := public._soul_env() = 'beta'; -- Beta 站：手續費只扣測試金幣
    gold := case when tst then coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < fee then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    -- 先確認魂魄庫裡每一種都夠，再一起扣（不夠就什麼都不動）
    if exists (select 1 from jsonb_each(p_souls) t where coalesce((select b.n from public.soul_bank b where b.user_id = uid and b.form = t.key and b.env = public._soul_env()), 0) < (t.value #>> '{}')::integer) then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    update public.soul_bank b set n = b.n - (p_souls ->> b.form)::integer where b.user_id = uid and b.env = public._soul_env() and p_souls ? b.form;
    up := random() < coalesce(public._at(fz -> 'up', q), 0);
    q2 := q + case when up then 1 else 0 end;
    select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    if got is null then -- 下一個品質還沒有任何魂魄：照同品質給
        up := false; q2 := q;
        select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    end if;
    if got is null then raise exception 'soul pool empty: q%', q2 using errcode = '22023'; end if;
    nw := public._soul_give(uid, got, null, null);
    if tst then update public.soul_tdia t set g = t.g - fee where t.user_id = uid; else d := d || jsonb_build_object('gold', gold - fee); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            values (uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, tot, 'tc_' || got, up, fee, nw, jsonb_build_object('use', p_souls, 'key', p_key));
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object(case when tst then 'tgold_out:tf_fuse' else 'gold_out:tf_fuse' end, fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end));
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key, jsonb_build_object('k', 'tc_' || got, 'q', q2, 'src', 'fuse')); end if;
    res := jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw);
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, case when tst then 'tgold' else 'gold' end, fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, jsonb_build_object('use', p_souls, 'got', got, 'q', q2, 'up', up, 'new', nw, 'fee', fee, 'key', p_key, 'rev', rv + 1));
    -- 監控（只記錄）：一小時內融合超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'bc', bc);
end $$;

-- 查回一次已經完成的招魂／融合（斷線、關掉祭壇、重新整理之後用同一個識別碼查）：只讀，不會再抽、不扣任何東西。
-- 回傳和當初相同的結果加 dup: true（招魂 { kind, n, res, cur, cost, un, bank }；融合 { kind: 'f', got, q, up, new, fee, un, bank }，都另外帶目前存檔的 rev 與 data）；沒有這個識別碼 = { ok: false, reason: 'none' }
create or replace function public.soul_op(p_key text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    op  public.soul_ops;
    d   jsonb;
    rv  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key and coalesce(o.env, 'prod') = public._soul_env(); -- 只查這一站的紀錄
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select s.data, s.rev into d, rv from public.saves s where s.user_id = uid; -- 目前的存檔（當時已經扣過款）：用戶端直接換上
    if op.kind = 'f' then
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'kind', 'f', 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid));
    end if;
    return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

-- 向招魂師買招魂幡（金幣回收）。Beta 站：只扣測試金幣、招魂幡進 Beta 測試錢包（sc），不進背包。回傳 { ok: true, n, gold, rev, data, tw } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | gold | full }
create or replace function public.tf_buy(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    k    text;
    d    jsonb;
    rv   integer;
    cost numeric;
    gold numeric;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_n is null or p_n < 1 or p_n > coalesce((c -> 'tf' ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    cost := greatest(coalesce((c -> 'tf' ->> 'price')::numeric, 0), 0) * p_n;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if public._soul_env() = 'beta' then -- Beta 站：測試金幣 → 測試招魂幡（存檔內容不變，版本照樣前進）
        if coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) + p_n > 999 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        update public.soul_tdia t set g = t.g - cost, sc = t.sc + p_n where t.user_id = uid;
        update public.saves set rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, jsonb_build_object('cur', 'tgold'));
        perform public._econ(uid, jsonb_build_object('tgold_out:tfscroll', cost));
        return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    res := public._bag_add(d, k, p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - cost, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, null);
    perform public._econ(uid, jsonb_build_object('gold_out:tfscroll', cost, 'tf_scroll_buy', p_n));
    return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d);
end $$;

-- 帶著變身出征：檢查解鎖 → 開場（run_start 的所有規則照舊）→ 扣 1 張變身卷軸，全部在同一個交易裡；任何一步不成立就什麼都不扣。
-- p_key：用戶端這一次出征的識別碼（8～64 個字）。同一個識別碼再送一次（斷線重送、重複點擊）回傳原本那一場，不會再扣卷軸、也不會多開一場。
-- 回傳 run_start 的結果再加上 { tf, rev, data }（重送時多一個 dup: true），或 { ok: false, reason: banned | off | bad | stale | tflock | noscroll | run_start 的各種原因 }
create or replace function public.tf_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    k   text;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    rs  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_form is null or not (c -> 'tf' -> 'forms') ? p_form or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經開過場：回傳那一場（只限還沒結算、和這次相同的副本・難度・變身）
    select * into r from public.runs where user_id = uid and tfk = p_key;
    if found then
        if r.settled_at is not null or r.dungeon <> p_dungeon or r.diff <> p_diff or r.tf is distinct from p_form then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'run', r.id, 'sk', public._spec_rs(r.id), 'tf', r.tf, 'dup', true, 'rev', rv, 'data', d);
    end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form and u.env = public._soul_env()) then return jsonb_build_object('ok', false, 'reason', 'tflock'); end if;
    if public._soul_env() = 'beta' then -- Beta 站：只扣測試招魂幡（Beta 測試錢包），背包裡的招魂幡不動
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    else
        res := public._bag_take(d, k, 1);
        if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    end if;
    rs := public.run_start(p_dungeon, p_diff, p_cls);
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs; end if; -- 開場被拒絕（維護、重啟、未解鎖的難度…）：到這裡還沒寫入任何東西
    if res is null then update public.soul_tdia t set sc = t.sc - 1 where t.user_id = uid; else d := res -> 'd'; end if;
    update public.runs set tf = p_form, tfk = p_key where id = (rs ->> 'run')::uuid;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'run', p_form, (c -> 'tf' -> 'forms' -> p_form ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('run', rs -> 'run', 'dg', p_dungeon, 'df', p_diff));
    perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_run|' || p_form, 1));
    return rs || jsonb_build_object('tf', p_form, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
end $$;

-- Beta 測試補給：只有測試玩家與 GM、只在 Beta 站、每個帳號 1 小時一次。每種魂魄各幾個（依品質 5／5／4／2／1，直接入庫：第一個收服、其餘進魂魄庫）
-- ＋Beta 測試錢包：測試鑽石 3,000、測試金幣 200,000、測試招魂幡 20（各自補到這個數量為止，不累積；只能在 Beta 站使用）。不寫進存檔、不進背包。
-- 測試鑽石不寫進存檔（Beta 與正式站共用存檔），放在 soul_tdia：正式站的任何功能（鑽石轉盤、未來的鑽石用途）都讀不到，也不能轉成存檔裡的鑽石。
-- 測試補給的魂魄記在 Beta 這一站（_soul_env = beta）：正式站看不到、不能用，也不算進正式站的收藏。
create or replace function public.tf_kit(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    f   record;
    res jsonb;
    kd  constant numeric := 3000;
    kg  constant numeric := 200000;
    ks  constant integer := 20;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tf_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        for i in 1 .. (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1] loop perform public._soul_give(uid, f.k, 'kit', null); end loop;
    end loop;
    update public.saves set rev = rv + 1, updated_at = now() where user_id = uid; -- 存檔內容不變（版本前進，讓其他分頁重新讀取）
    insert into public.soul_tdia as t (user_id, n, g, sc) values (uid, kd, kg, ks) on conflict (user_id) do update set n = greatest(t.n, kd), g = greatest(t.g, kg), sc = greatest(t.sc, ks);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, jsonb_build_object('tdia', kd, 'tgold', kg, 'tsc', ks));
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

-- GM：招魂系統的營運統計（最近 p_days 天，1～90）。只讀。
--   on 各站開關、pub 正式設定裡有沒有魂魄、cfg 目前 GM 看到的設定（招魂價格與機率、融合機率與手續費、招魂幡價格）、
--   log 流水彙總（站別×角色×事件×品質：次數、個數、新收服、金幣、升階次數）、sum 招魂產出（站別×角色×普通／高級×品質：個數、新收服）、
--   spend 招魂花費（站別×角色×普通／高級：操作次數、招魂次數、金幣、鑽石）、fuse 融合結果分布、
--   own 各魂魄的收服人數、tier 各品質的收藏人數、users、sets 完成 N 組的人數分布、setn 各組完成人數、held 魂魄庫存量（tc_<魂魄>）、top 持有最多的帳號——這幾項只算「目前這一站」（env）的魂魄資產；held 另含全服招魂幡存量、
--   runs 出征次數與魂魄入體的比例、forms 各魂魄的入體次數、top 持有最多的帳號、warn 異常（單日融合、招魂次數特別多的帳號；舊版的副本掉落紀錄仍會列出）
create or replace function public.gm_tf_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._cfg();
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
    ev   text := public._soul_env();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days, 'env', ev,
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'tf'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'tf' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(c -> 'tf', '{}'::jsonb) - 'forms' - 'sets',
        'log', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ev', x.ev, 'q', x.q, 'c', x.c, 'n', x.n, 'nw', x.nw, 'gold', x.gold, 'up', x.up) order by x.env, x.ev, x.q, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, l.ev, l.q, count(*) as c, sum(l.n) as n, count(*) filter (where l.isnew) as nw, sum(l.gold) as gold, count(*) filter (where l.up) as up
                  from public.tf_log l where l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'sum', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'q', x.q, 'c', x.c, 'nw', x.nw) order by x.env, x.kind, x.role, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, coalesce(l.ref ->> 'kind', '?') as kind, l.q, count(*) as c, count(*) filter (where l.isnew) as nw
                  from public.tf_log l where l.ev = 'sum' and l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'spend', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'ops', x.ops, 'pulls', x.pulls, 'gold', x.gold, 'dia', x.dia, 'tdia', x.tdia, 'tgold', x.tgold) order by x.env, x.kind, x.role)
            from (select coalesce(o.env, 'prod') as env, coalesce(o.role, 'player') as role, o.kind, count(*) as ops, sum(o.n) as pulls,
                         coalesce(sum(o.cost) filter (where o.cur = 'gold'), 0) as gold, coalesce(sum(o.cost) filter (where o.cur = 'dia'), 0) as dia,
                         coalesce(sum(o.cost) filter (where o.cur = 'tdia'), 0) as tdia, coalesce(sum(o.cost) filter (where o.cur = 'tgold'), 0) as tgold
                  from public.soul_ops o where o.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'fuse', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'q', x.q, 'res', x.res, 'c', x.c) order by x.env, x.q, x.res)
            from (select l.env, l.q, l.res, count(*) as c from public.tf_log l where l.ev = 'fuse' and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'own', coalesce((select jsonb_object_agg(x.form, x.c) from (select u.form, count(*) as c from public.tf_unlocks u where u.env = ev group by 1) x), '{}'::jsonb),
        'tier', coalesce((select jsonb_object_agg(x.q, x.c) from (select (c -> 'tf' -> 'forms' -> u.form ->> 'q') as q, count(distinct u.user_id) as c from public.tf_unlocks u
            where u.env = ev and (c -> 'tf' -> 'forms') ? u.form group by 1) x), '{}'::jsonb),
        'users', (select count(distinct u.user_id) from public.tf_unlocks u where u.env = ev),
        'sets', coalesce((select jsonb_object_agg(y.n, y.c) from (select x.n, count(*) as c from (
                select z.user_id, (select count(*) from jsonb_each(c -> 'tf' -> 'sets') s where (s.value -> 'f') <@ z.fs) as n
                from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z) x group by 1) y), '{}'::jsonb),
        'setn', coalesce((select jsonb_object_agg(s.key, (select count(*) from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z where (s.value -> 'f') <@ z.fs))
            from jsonb_each(c -> 'tf' -> 'sets') s), '{}'::jsonb),
        'held', coalesce((select jsonb_object_agg('tc_' || x.form, x.n) from (select b.form, sum(b.n) as n from public.soul_bank b where b.env = ev and b.n > 0 group by 1) x), '{}'::jsonb)
            || coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
                from public.saves sv, public._inv_all(sv.data) t(x) where t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'all', x.a, 'tf', x.t) order by x.env)
            from (select coalesce(r.env, 'prod') as env, count(*) as a, count(*) filter (where r.tf is not null) as t from public.runs r where r.started_at >= greatest(t0, now() - interval '3 days') group by 1) x), '[]'::jsonb),
        'forms', coalesce((select jsonb_object_agg(x.k, x.c) from (select l.k, count(*) as c from public.tf_log l where l.ev = 'run' and l.at >= t0 group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('uid', y.user_id, 'name', y.name, 'role', y.role, 'un', y.un, 'cards', y.cards) order by y.un + y.cards desc)
            from (select x.user_id, coalesce(pp.name, '（未命名）') as name, pp.role, x.un, x.cards
                  from (select z.user_id, sum(z.un) as un, sum(z.cards) as cards from (
                            select u.user_id, count(*) as un, 0::bigint as cards from public.tf_unlocks u where u.env = ev group by 1
                            union all select b.user_id, 0, sum(b.n) from public.soul_bank b where b.env = ev and b.n > 0 group by 1) z group by 1) x
                  join public.profiles pp on pp.id = x.user_id order by x.un + x.cards desc limit 15) y), '[]'::jsonb),
        'warn', coalesce((select jsonb_agg(jsonb_build_object('uid', x.user_id, 'name', coalesce(pp.name, '（未命名）'), 'role', pp.role, 'day', x.day, 'ev', x.ev, 'n', x.n) order by x.n desc)
            from (select l.user_id, (l.at at time zone 'Asia/Taipei')::date as day, l.ev, sum(l.n) as n from public.tf_log l where l.at >= t0 and l.ev in ('drop', 'fuse', 'sum') group by 1, 2, 3
                  having (l.ev = 'drop' and sum(l.n) >= 20) or (l.ev = 'fuse' and count(*) >= 200) or (l.ev = 'sum' and count(*) >= 1000)) x join public.profiles pp on pp.id = x.user_id), '[]'::jsonb));
end $$;

-- GM：某位玩家的魂魄資產（兩站都列，各自標示）。{ un: [{ form, at, env }], bank: { prod: { 魂魄: 數量 }, beta: { … } }, held: { 招魂幡: 張數 }, log: 最近 60 筆流水, ops: 最近 30 次招魂／融合 }
create or replace function public.gm_tf_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'un', coalesce((select jsonb_agg(jsonb_build_object('form', u.form, 'at', u.at, 'env', u.env) order by u.at) from public.tf_unlocks u where u.user_id = p_user), '[]'::jsonb),
        'bank', jsonb_build_object(
            'prod', coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_user and b.env = 'prod' and b.n > 0), '{}'::jsonb),
            'beta', coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_user and b.env = 'beta' and b.n > 0), '{}'::jsonb)),
        'held', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
            from public.saves sv, public._inv_all(sv.data) t(x) where sv.user_id = p_user and t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'log', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'ev', x.ev, 'k', x.k, 'q', x.q, 'n', x.n, 'res', x.res, 'up', x.up, 'new', x.isnew, 'gold', x.gold, 'ref', x.ref) order by x.id desc)
            from (select * from public.tf_log l where l.user_id = p_user order by l.id desc limit 60) x), '[]'::jsonb),
        'ops', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'kind', x.kind, 'n', x.n, 'cur', x.cur, 'cost', x.cost, 'res', x.res) order by x.id desc)
            from (select * from public.soul_ops o where o.user_id = p_user order by o.id desc limit 30) x), '[]'::jsonb));
end $$;

-- 一次性資產轉換（2026-12-09，招魂重製）：Beta 期間的變身卡是背包道具，現在魂魄不再是道具。
-- 把每個帳號的背包／倉庫／暫存箱、還沒領的信件附件、攤位上還沒賣出的 tc_* 全部入庫：每種第一個永久收服（如果還沒收服），其餘進魂魄庫；原處移除。
-- 已經解鎖的資格（tf_unlocks）原樣保留。轉換後原處不再有 tc_*，所以重跑不會重複轉換；每個帳號寫一筆 audit_log（轉換前各處的數量、新收服的、進魂魄庫的）。
-- 正式站的變身卡從來沒有開放（只有測試玩家與 GM 的存檔會有），一般玩家的存檔不會被動到。
create or replace function public._soul_migrate() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rec   record;
    it    record;
    d     jsonb;
    sec   text;
    arr   jsonb;
    cnt   jsonb;        -- { 魂魄: 總數 }
    src   jsonb;        -- { bag／wh／box／mail／stall: 數量 }
    nw    jsonb;
    bk    jsonb;
    f     text;
    n     integer;
    i     integer;
    m     integer;
    users integer := 0;
    total integer := 0;
begin
    perform set_config('ol.soul_env', 'beta', true); -- 變身卡只在 Beta 存在過：轉出來的魂魄記在 Beta（只影響這個交易）
    for rec in
        select s.user_id as uid from public.saves s where exists (select 1 from public._inv_all(s.data) t(x) where t.x ->> 'k' like 'tc\_%')
        union select ml.user_id from public.mails ml where ml.claimed_at is null and ml.deleted_at is null and (ml.expires_at is null or ml.expires_at > now())
            and exists (select 1 from jsonb_array_elements(ml.items) t(x) where t.x ->> 'k' like 'tc\_%')
        union select si.seller from public.stall_items si where si.state = 'on' and si.k like 'tc\_%'
    loop
        cnt := '{}'::jsonb; src := '{}'::jsonb; nw := '[]'::jsonb; bk := '{}'::jsonb;
        select s.data into d from public.saves s where s.user_id = rec.uid for update;
        if found then
            foreach sec in array array['bag', 'wh', 'box'] loop
                arr := d -> sec;
                continue when jsonb_typeof(arr) is distinct from 'array';
                m := 0;
                for it in select t.x from jsonb_array_elements(arr) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%' loop
                    f := substr(it.x ->> 'k', 4);
                    n := greatest(case when jsonb_typeof(it.x -> 'n') = 'number' then floor((it.x ->> 'n')::numeric)::integer else 1 end, 1);
                    cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + n); m := m + n;
                end loop;
                continue when m = 0;
                src := src || jsonb_build_object(sec, m);
                if sec = 'box' then -- 暫存箱沒有固定格數：直接拿掉
                    d := d || jsonb_build_object(sec, coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(arr) with ordinality t(x, i)
                        where not (jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%')), '[]'::jsonb));
                else -- 背包與倉庫：格子留空
                    d := d || jsonb_build_object(sec, (select jsonb_agg(case when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' like 'tc\_%' then 'null'::jsonb else t.x end order by t.i)
                        from jsonb_array_elements(arr) with ordinality t(x, i)));
                end if;
            end loop;
            if src <> '{}'::jsonb then update public.saves s set data = d, rev = s.rev + 1, updated_at = now() where s.user_id = rec.uid; end if;
        end if;
        -- 還沒領的信件附件（含攤位返還信）：只拿掉 tc_*，其他附件與信件本身不動
        m := 0;
        for it in select ml.id, ml.items from public.mails ml where ml.user_id = rec.uid and ml.claimed_at is null and ml.deleted_at is null and (ml.expires_at is null or ml.expires_at > now())
            and exists (select 1 from jsonb_array_elements(ml.items) t(x) where t.x ->> 'k' like 'tc\_%') for update loop
            for f, n in select substr(t.x ->> 'k', 4), greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)
                from jsonb_array_elements(it.items) t(x) where t.x ->> 'k' like 'tc\_%' loop
                cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + n); m := m + n;
            end loop;
            update public.mails ml set items = coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(it.items) with ordinality t(x, i) where t.x ->> 'k' not like 'tc\_%'), '[]'::jsonb) where ml.id = it.id;
        end loop;
        if m > 0 then src := src || jsonb_build_object('mail', m); end if;
        -- 攤位上還沒賣出的：下架（標成已返還，不寄信），攤位的剩餘件數跟著減，空了就收攤
        m := 0;
        for it in select si.id, si.stall_id, si.k from public.stall_items si where si.seller = rec.uid and si.state = 'on' and si.k like 'tc\_%' for update loop
            f := substr(it.k, 4);
            cnt := cnt || jsonb_build_object(f, coalesce((cnt ->> f)::integer, 0) + 1); m := m + 1;
            update public.stall_items si set state = 'back' where si.id = it.id;
            update public.stalls st set left_n = greatest(st.left_n - 1, 0) where st.id = it.stall_id;
            update public.stalls st set closed_at = now(), close_why = 'soul' where st.id = it.stall_id and st.closed_at is null and st.left_n = 0;
        end loop;
        if m > 0 then src := src || jsonb_build_object('stall', m); end if;
        continue when cnt = '{}'::jsonb;
        for f, n in select t.key, (t.value #>> '{}')::integer from jsonb_each(cnt) t order by t.key loop
            for i in 1 .. n loop
                if public._soul_give(rec.uid, f, null, null) then nw := nw || to_jsonb(f); else bk := bk || jsonb_build_object(f, coalesce((bk ->> f)::integer, 0) + 1); end if;
            end loop;
            total := total + n;
        end loop;
        users := users + 1;
        insert into public.audit_log (actor, action, target, detail) values (null, 'soul_migrate', rec.uid, jsonb_build_object('from', src, 'cards', cnt, 'new', nw, 'bank', bk));
        begin
            insert into public.tf_log (user_id, env, role, ev, n, ref) values (rec.uid, 'beta', (select p.role from public.profiles p where p.id = rec.uid), 'mig', (select sum((t.value #>> '{}')::integer) from jsonb_each(cnt) t), jsonb_build_object('from', src, 'cards', cnt, 'new', nw, 'bank', bk));
        exception when others then null;
        end;
    end loop;
    perform set_config('ol.soul_env', '', true);
    return jsonb_build_object('users', users, 'souls', total);
end $$;

-- GM 營運活動發放魂魄：發到「目前這一站」（GM 操作的那一站）的資產——第一個永久收服、其餘進魂魄庫（_soul_give，流水 ev = 'gm'）。
-- 一次 1～20 個、原因必填，寫操作履歷。魂魄不能用信件寄送，這是 GM 唯一的發放途徑。
-- 回傳 { ok: true, form, n, new: 這次是不是新收服, env } 或 { ok: false, reason: bad | nouser }
create or replace function public.gm_soul_give(p_user uuid, p_form text, p_n integer, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._cfg();
    nw  boolean := false;
    rsn text := btrim(coalesce(p_reason, ''));
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_user is null or p_form is null or not coalesce((c -> 'tf' -> 'forms') ? p_form, false) or p_n is null or p_n < 1 or p_n > 20 or char_length(rsn) < 2 or char_length(rsn) > 200 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    perform 1 from public.saves sv where sv.user_id = p_user for update; -- 和招魂、融合用同一把鎖，不會和玩家自己的操作並行
    if not found then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    for i in 1 .. p_n loop
        if public._soul_give(p_user, p_form, 'gm', jsonb_build_object('by', auth.uid(), 'reason', rsn)) then nw := true; end if;
    end loop;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_soul_give', p_user,
        jsonb_build_object('form', p_form, 'n', p_n, 'new', nw, 'env', public._soul_env(), 'reason', rsn));
    return jsonb_build_object('ok', true, 'form', p_form, 'n', p_n, 'new', nw, 'env', public._soul_env());
end $$;

-- GM：切換某一站的開放對象（off｜tester｜all），寫操作履歷。正式站要運作還需要把掉落設定公開（loot.sql），見 gm_tf_stats 的 pub
create or replace function public.gm_tf_set(p_site text, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'tf' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    insert into public.game_config (k, v) values ('tf', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_tf_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on'));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;

revoke execute on function public._tf_on(text), public._tf_log(uuid, text, text, integer, integer, text, boolean, numeric, jsonb), public._tf_bc(uuid, text, jsonb), public._soul_env(),
    public._soul_give(uuid, text, text, jsonb), public._soul_bank(uuid), public._soul_un(uuid), public._soul_tdia(uuid), public._soul_tw(uuid), public._soul_vtok(text, text, text), public._soul_vt(uuid), public._soul_migrate(), public.soul_show_ok(jsonb),
    public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text), public.gm_soul_give(uuid, text, integer, text) from public, anon, authenticated;
grant execute on function public.soul_show_ok(jsonb) to authenticated;
grant execute on function public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text), public.gm_soul_give(uuid, text, integer, text) to authenticated;
-- 一次性資產轉換：把 Beta 期間的變身卡（背包／倉庫／暫存箱／信件／攤位）轉進魂魄庫。沒有東西可轉時什麼都不做（可重複執行）
select public._soul_migrate() as soul_migrate;
commit;
