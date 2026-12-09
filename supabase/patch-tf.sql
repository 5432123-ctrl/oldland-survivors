-- OLDLAND Survivors 資料庫更新：變身卡・合成・收藏。由 tools/gen-patch-tf.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 新增 tf_unlocks、tf_log 資料表、runs.tf／runs.tfk 欄位、game_config 'tf'（正式站 off、Beta 只給測試玩家）、tf_state／tf_use／tf_fuse／tf_buy／tf_run_start／tf_kit、
-- gm_tf_stats／gm_tf_user／gm_tf_set（只有 GM）。_run_drop 多擲一次變身卡（功能沒開放的站別與帳號回傳空陣列，原本的裝備、強化石、藥水判定一行都沒動）；
-- stall_open／stall_buy／_stall_shut 支援變身卡上架（功能沒開放時和以前完全相同）。
-- 不改任何存檔、信件、既有場次或其他設定；正式站在經營者開放前完全不受影響。回退：執行 supabase/patch-tf-rollback.sql。
begin;
-- ───────────────────────── 變身卡・合成・收藏（2026-12-09） ─────────────────────────
-- 一般變身：怪物的姿態可以收藏成「變身」。設定在掉落設定的 tf（src/loot.js 的 CFG.tf；測試期間只在 loot_beta），開關在 game_config 'tf'。
--   * 變身卡 = 可堆疊的道具 tc_<變身>（受管制：save_put 不能憑空變多）。所有產出都由伺服器決定：副本掉落（_tf_drop，記在 runs.loot，結算時進背包／寄存信）、
--     合成（tf_fuse）、GM 信件、Beta 測試補給（tf_kit）。用戶端自己發不出卡片。
--   * 使用卡片（tf_use）：扣 1 張、帳號永久解鎖（tf_unlocks）。解鎖是帳號的紀錄，不是道具：不會因為轉職、死亡、合成、切換變身而消失，也不能交易。
--   * 出征（tf_run_start）：選了變身才呼叫。檢查解鎖、扣 1 張變身卷軸、開場（run_start）在同一個交易裡——開場被拒絕就不扣卷軸；
--     p_key（用戶端每次出征產生一次）讓斷線重送、重複點擊都對應到同一場，不會扣第二張，也不會多開一場。
--   * 合成（tf_fuse）：同品質 n 張 → 1 張（升級機率 up[品質]，否則同品質隨機一張）；扣材料、扣手續費、發結果在同一個交易裡，以存檔版本（rev）擋重複請求與多分頁。
--   * 收藏組合的永久能力由解鎖紀錄算出（設定 tf.sets，每組只算一次，總量受 tf.cap 限制），不另外發放任何道具，所以沒有「重複領取」。
--   * 交易：還沒使用的卡片可以在既有的擺攤上架（stall_open／stall_buy／_stall_shut 已支援）。
--   * 開關 game_config 'tf'：on = 各站開放對象（off｜tester｜all）。正式站預設 off：不掉卡、不能使用／合成／購買卷軸／帶變身出征、卡片不能上架。
-- 管不到的事（如實記錄）：戰鬥在用戶端進行，變身的能力加成由用戶端套用——和既有的用戶端戰鬥同一層級；伺服器保證的是卡片、解鎖、卷軸與金幣的帳。
alter table public.runs add column if not exists tf text;  -- 這一場帶的一般變身（tf_run_start 寫入）
alter table public.runs add column if not exists tfk text; -- 出征請求的識別碼（同一個識別碼只會開一場、扣一張卷軸）
create unique index if not exists runs_tfk on public.runs (user_id, tfk) where tfk is not null;
create table if not exists public.tf_unlocks (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    at      timestamptz not null default now(),
    env     text,
    primary key (user_id, form)
);
-- 變身卡與卷軸的流水（GM 統計與追蹤用）：ev = drop 副本掉落｜use 使用解鎖｜fuse 合成｜buy 買卷軸｜run 帶變身出征｜kit Beta 測試補給
create table if not exists public.tf_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    role    text,
    ev      text not null,
    k       text,            -- 卡片／變身／卷軸
    q       smallint,        -- 品質
    n       integer not null default 1,
    res     text,            -- fuse：得到的卡片
    up      boolean,         -- fuse：有沒有升級
    gold    numeric not null default 0,
    ref     jsonb
);
create index if not exists tf_log_at on public.tf_log (at);
create index if not exists tf_log_user on public.tf_log (user_id, at desc);
alter table public.tf_unlocks enable row level security;
alter table public.tf_log enable row level security;
revoke all on public.tf_unlocks, public.tf_log from anon, authenticated;
insert into public.game_config (k, v) values ('tf', '{"on":{"prod":"off","beta":"tester"}}'::jsonb) on conflict (k) do nothing;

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

-- 從這個副本的小怪卡裡依品質權重（drop.qm）抽一張
create or replace function public._tf_mob(p_cfg jsonb, p_dg jsonb) returns text
language sql volatile set search_path = '' as $$
    select e.value #>> '{}' from jsonb_each(p_dg -> 'tc' -> 'mobs') e
    where coalesce(public._at(p_cfg -> 'tf' -> 'drop' -> 'qm', coalesce((p_cfg -> 'items' -> (e.value #>> '{}') ->> 'q')::integer, 0)), 0) > 0
    order by -ln(1 - random()) / public._at(p_cfg -> 'tf' -> 'drop' -> 'qm', coalesce((p_cfg -> 'items' -> (e.value #>> '{}') ->> 'q')::integer, 0)) limit 1
$$;

-- 內部：替一次掉落判定擲變身卡（_run_drop 呼叫，那裡已經驗過次數與時間）。回傳掉到的卡片陣列（沒開放或沒掉 = []）。p_at = 這批卡片在 runs.loot 裡的起始位置（廣播的唯一鍵用）
create or replace function public._tf_drop(p_uid uuid, p_r public.runs, p_cfg jsonb, p_dg jsonb, p_src text, p_at integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    t   jsonb := p_cfg -> 'tf' -> 'drop';
    tc  jsonb := p_dg -> 'tc';
    out jsonb := '[]'::jsonb;
    k   text;
    q   integer;
    i   integer := 0;
begin
    if jsonb_typeof(t) is distinct from 'object' or jsonb_typeof(tc) is distinct from 'object' then return out; end if;
    if not public._tf_on((select p.role from public.profiles p where p.id = p_uid)) then return out; end if;
    if p_src = 'lord' then
        if tc ? 'lord' and random() < coalesce(public._at(t -> 'l', p_r.diff), 0) then out := out || to_jsonb(tc ->> 'lord'); end if;
        if tc ? 'king' and random() < coalesce(public._at(t -> 'lk', p_r.diff), 0) then out := out || to_jsonb(tc ->> 'king'); end if;
        if random() < coalesce(public._at(t -> 'lm', p_r.diff), 0) then k := public._tf_mob(p_cfg, p_dg); if k is not null then out := out || to_jsonb(k); end if; end if;
    elsif p_src = 'king' then
        if tc ? 'king' and random() < coalesce(public._at(t -> 'k', p_r.diff), 0) then out := out || to_jsonb(tc ->> 'king'); end if;
        if random() < coalesce(public._at(t -> 'km', p_r.diff), 0) then k := public._tf_mob(p_cfg, p_dg); if k is not null then out := out || to_jsonb(k); end if; end if;
    else
        k := tc -> 'mobs' ->> p_src;
        if k is not null and random() < coalesce(public._at(t -> 'e', p_r.diff), 0) * coalesce(public._at(t -> 'qm', coalesce((p_cfg -> 'items' -> k ->> 'q')::integer, 0)), 0) then out := out || to_jsonb(k); end if;
    end if;
    for k in select jsonb_array_elements_text(out) loop
        q := coalesce((p_cfg -> 'items' -> k ->> 'q')::integer, 0);
        perform public._tf_log(p_uid, 'drop', k, q, 1, null, null, 0, jsonb_build_object('run', p_r.id, 'dg', p_r.dungeon, 'df', p_r.diff, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end));
        if q >= 3 then -- 紫色以上的卡片：世界廣播
            perform public._tf_bc(p_uid, 'tc:' || p_r.id || ':' || (p_at + i), jsonb_build_object('k', k, 'q', q, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', p_r.dungeon, 'df', p_r.diff));
        end if;
        i := i + 1;
    end loop;
    return out;
end $$;

-- 進城時讀一次：{ ok, on, un: [已解鎖的變身], kit: 這個帳號能不能領 Beta 測試補給 }。沒開放 = { ok: true, on: false }
create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true,
        'un', coalesce((select jsonb_agg(u.form order by u.at) from public.tf_unlocks u where u.user_id = uid), '[]'::jsonb),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

-- 使用一張變身卡：永久解鎖。已經解鎖過的不會消耗卡片。
-- 回傳 { ok: true, form, rev, data, un } 或 { ok: false, reason: banned | restart | ops | off | bad | have | stale | noitem }
create or replace function public.tf_use(p_k text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    f   text;
    d   jsonb;
    rv  integer;
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    f := c -> 'items' -> coalesce(p_k, '') ->> 'tc';
    if f is null or not (c -> 'tf' -> 'forms') ? f then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = f) then return jsonb_build_object('ok', false, 'reason', 'have'); end if;
    res := public._bag_take(d, p_k, 1);
    if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    d := res -> 'd';
    insert into public.tf_unlocks (user_id, form, env) values (uid, f, coalesce(public._client() ->> 'ch', 'prod'));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'use', p_k, (c -> 'items' -> p_k ->> 'q')::integer, 1, null, null, 0, null);
    perform public._econ(uid, jsonb_build_object('tf_use|q' || coalesce(c -> 'items' -> p_k ->> 'q', '0'), 1));
    return jsonb_build_object('ok', true, 'form', f, 'rev', rv + 1, 'data', d,
        'un', (select jsonb_agg(u.form order by u.at) from public.tf_unlocks u where u.user_id = uid));
end $$;

-- 合成：p_cards = { 卡片: 張數 }，全部同一個品質、合計剛好 fuse.n 張。扣材料、扣手續費、發結果在同一個交易裡。
-- 回傳 { ok: true, got, up, fee, rev, data } 或 { ok: false, reason: banned | restart | ops | off | bad | top | stale | gold | noitem | full }
create or replace function public.tf_fuse(p_cards jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    fz   jsonb;
    d    jsonb;
    rv   integer;
    e    record;
    q    integer := null;
    q2   integer;
    tot  integer := 0;
    n    integer;
    fee  numeric;
    gold numeric;
    up   boolean;
    got  text;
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
    if p_cards is null or jsonb_typeof(p_cards) <> 'object' or jsonb_typeof(fz) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    for e in select t.key as k, t.value as v from jsonb_each(p_cards) t order by t.key loop
        if not coalesce((c -> 'items' -> e.k) ? 'tc', false) or jsonb_typeof(e.v) <> 'number' or (e.v #>> '{}') !~ '^[0-9]{1,3}$' or (e.v #>> '{}')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if q is null then q := (c -> 'items' -> e.k ->> 'q')::integer; elsif q <> (c -> 'items' -> e.k ->> 'q')::integer then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        tot := tot + (e.v #>> '{}')::integer;
    end loop;
    if q is null or tot <> coalesce((fz ->> 'n')::integer, 4) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if q >= jsonb_array_length(fz -> 'up') then return jsonb_build_object('ok', false, 'reason', 'top'); end if; -- 最高品質不能再合成
    fee := greatest(coalesce(public._at(fz -> 'fee', q), 0), 0);
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < fee then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    for e in select t.key as k, t.value as v from jsonb_each(p_cards) t order by t.key loop
        n := (e.v #>> '{}')::integer;
        res := public._bag_take(d, e.k, n);
        if (res ->> 'n')::integer <> n then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if; -- 只認背包裡還沒使用的實體卡片
        d := res -> 'd';
    end loop;
    up := random() < coalesce(public._at(fz -> 'up', q), 0);
    q2 := q + case when up then 1 else 0 end;
    select 'tc_' || f.key into got from jsonb_each(c -> 'tf' -> 'forms') f where (f.value ->> 'q')::integer = q2 and (c -> 'items') ? ('tc_' || f.key) order by random() limit 1;
    if got is null then -- 下一個品質還沒有任何變身：照同品質給
        up := false; q2 := q;
        select 'tc_' || f.key into got from jsonb_each(c -> 'tf' -> 'forms') f where (f.value ->> 'q')::integer = q2 and (c -> 'items') ? ('tc_' || f.key) order by random() limit 1;
    end if;
    if got is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    res := public._bag_add(d, got, 1, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - fee, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'fuse', null, q, tot, got, up, fee, jsonb_build_object('use', p_cards));
    perform public._econ(uid, jsonb_build_object('gold_out:tf_fuse', fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end));
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'tf:' || uid || ':' || (rv + 1), jsonb_build_object('k', got, 'q', q2, 'src', 'fuse')); end if;
    -- 監控（只記錄）：一小時內合成超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return jsonb_build_object('ok', true, 'got', got, 'up', up, 'fee', fee, 'rev', rv + 1, 'data', d, 'bc', bc);
end $$;

-- 向變身導師買變身卷軸（金幣回收）。回傳 { ok: true, n, gold, rev, data } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | gold | full }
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
    if not exists (select 1 from public.tf_unlocks u where u.user_id = uid and u.form = p_form) then return jsonb_build_object('ok', false, 'reason', 'tflock'); end if;
    res := public._bag_take(d, k, 1);
    if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noscroll'); end if;
    rs := public.run_start(p_dungeon, p_diff, p_cls);
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs; end if; -- 開場被拒絕（維護、重啟、未解鎖的難度…）：到這裡還沒寫入任何東西
    d := res -> 'd';
    update public.runs set tf = p_form, tfk = p_key where id = (rs ->> 'run')::uuid;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'run', p_form, (c -> 'tf' -> 'forms' -> p_form ->> 'q')::integer, 1, null, null, 0, jsonb_build_object('run', rs -> 'run', 'dg', p_dungeon, 'df', p_diff));
    perform public._econ(uid, jsonb_build_object('tf_scroll_use', 1, 'tf_run|' || p_form, 1));
    return rs || jsonb_build_object('tf', p_form, 'rev', rv + 1, 'data', d);
end $$;

-- Beta 測試補給：只有測試玩家與 GM、只在 Beta 站、每個帳號 1 小時一次。每種卡片各幾張（依品質 5／5／4／2／1）＋變身卷軸 20 張。
-- Beta 與正式站共用存檔；防止測試資源流入玩家經濟靠的是「正式市集不開放給測試帳號與 GM 交易」（_stall_staff），和既有的 tester_supply 同一套做法。
create or replace function public.tf_kit(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    f   record;
    n   integer;
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tf_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        n := (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1];
        res := public._bag_add(d, 'tc_' || f.k, n, c || '{"box": 0}'::jsonb);
        if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
    end loop;
    res := public._bag_add(d, c -> 'tf' ->> 'scroll', 20, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    d := (res -> 'd') || jsonb_build_object('bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, null);
    perform public._tf_log(uid, 'kit', null, null, 1, null, null, 0, null);
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d);
end $$;

-- GM：變身卡系統的營運統計（最近 p_days 天，1～90）。只讀。
--   on 各站開關、pub 正式設定裡有沒有變身卡、cfg 目前 GM 看到的設定（機率、手續費、價格）、log 流水彙總（站別×角色×事件×品質：次數、張數、金幣、升級次數）、fuse 合成結果分布、
--   own 各變身的解鎖人數、tier 各品質的收藏人數（至少解鎖一個）、sets 完成 N 組的人數分布、setn 各組完成人數、held 全服還沒使用的卡片與卷軸存量（背包＋倉庫＋暫存箱）、
--   stall 市集的卡片、runs 出征次數與帶變身的比例、forms 各變身的使用次數、top 持有最多的帳號（集中度）、warn 異常（單日掉卡、合成次數特別多的帳號）
create or replace function public.gm_tf_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._cfg();
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days, 'env', coalesce(public._client() ->> 'ch', 'prod'),
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'tf'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'tf' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(c -> 'tf', '{}'::jsonb) - 'forms' - 'sets',
        'log', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ev', x.ev, 'q', x.q, 'c', x.c, 'n', x.n, 'gold', x.gold, 'up', x.up) order by x.env, x.ev, x.q, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, l.ev, l.q, count(*) as c, sum(l.n) as n, sum(l.gold) as gold, count(*) filter (where l.up) as up
                  from public.tf_log l where l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'fuse', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'q', x.q, 'res', x.res, 'c', x.c) order by x.env, x.q, x.res)
            from (select l.env, l.q, l.res, count(*) as c from public.tf_log l where l.ev = 'fuse' and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'own', coalesce((select jsonb_object_agg(x.form, x.c) from (select u.form, count(*) as c from public.tf_unlocks u group by 1) x), '{}'::jsonb),
        'tier', coalesce((select jsonb_object_agg(x.q, x.c) from (select (c -> 'tf' -> 'forms' -> u.form ->> 'q') as q, count(distinct u.user_id) as c from public.tf_unlocks u
            where (c -> 'tf' -> 'forms') ? u.form group by 1) x), '{}'::jsonb),
        'users', (select count(distinct u.user_id) from public.tf_unlocks u),
        'sets', coalesce((select jsonb_object_agg(y.n, y.c) from (select x.n, count(*) as c from (
                select z.user_id, (select count(*) from jsonb_each(c -> 'tf' -> 'sets') s where (s.value -> 'f') <@ z.fs) as n
                from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u group by u.user_id) z) x group by 1) y), '{}'::jsonb),
        'setn', coalesce((select jsonb_object_agg(s.key, (select count(*) from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u group by u.user_id) z where (s.value -> 'f') <@ z.fs))
            from jsonb_each(c -> 'tf' -> 'sets') s), '{}'::jsonb),
        'held', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
            from public.saves sv, public._inv_all(sv.data) t(x) where (c -> 'items' -> (t.x ->> 'k')) ? 'tc' or t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'stall', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'k', x.k, 'st', x.state, 'c', x.c, 'min', x.mn, 'max', x.mx) order by x.env, x.k, x.state)
            from (select i.env, i.k, i.state, count(*) as c, min(i.price) as mn, max(i.price) as mx from public.stall_items i
                  where (c -> 'items' -> i.k) ? 'tc' and (i.state = 'on' or i.at >= t0) group by 1, 2, 3) x), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'all', x.a, 'tf', x.t) order by x.env)
            from (select coalesce(r.env, 'prod') as env, count(*) as a, count(*) filter (where r.tf is not null) as t from public.runs r where r.started_at >= greatest(t0, now() - interval '3 days') group by 1) x), '[]'::jsonb),
        'forms', coalesce((select jsonb_object_agg(x.k, x.c) from (select l.k, count(*) as c from public.tf_log l where l.ev = 'run' and l.at >= t0 group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('uid', y.user_id, 'name', y.name, 'role', y.role, 'un', y.un, 'cards', y.cards) order by y.un + y.cards desc)
            from (select x.user_id, coalesce(pp.name, '（未命名）') as name, pp.role, x.un, x.cards
                  from (select sv.user_id, (select count(*) from public.tf_unlocks u where u.user_id = sv.user_id) as un,
                               coalesce((select sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) from public._inv_all(sv.data) t(x) where (c -> 'items' -> (t.x ->> 'k')) ? 'tc'), 0) as cards
                        from public.saves sv) x join public.profiles pp on pp.id = x.user_id where x.un + x.cards > 0 order by x.un + x.cards desc limit 15) y), '[]'::jsonb),
        'warn', coalesce((select jsonb_agg(jsonb_build_object('uid', x.user_id, 'name', coalesce(pp.name, '（未命名）'), 'role', pp.role, 'day', x.day, 'ev', x.ev, 'n', x.n) order by x.n desc)
            from (select l.user_id, (l.at at time zone 'Asia/Taipei')::date as day, l.ev, sum(l.n) as n from public.tf_log l where l.at >= t0 and l.ev in ('drop', 'fuse') group by 1, 2, 3
                  having (l.ev = 'drop' and sum(l.n) >= 60) or (l.ev = 'fuse' and count(*) >= 200)) x join public.profiles pp on pp.id = x.user_id), '[]'::jsonb));
end $$;

-- GM：某位玩家的變身資產。{ un: [{ form, at, env }], held: { 卡片: 張數 }, log: 最近 60 筆流水 }
create or replace function public.gm_tf_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'un', coalesce((select jsonb_agg(jsonb_build_object('form', u.form, 'at', u.at, 'env', u.env) order by u.at) from public.tf_unlocks u where u.user_id = p_user), '[]'::jsonb),
        'held', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
            from public.saves sv, public._inv_all(sv.data) t(x) where sv.user_id = p_user and ((c -> 'items' -> (t.x ->> 'k')) ? 'tc' or t.x ->> 'k' = (c -> 'tf' ->> 'scroll')) group by 1) x), '{}'::jsonb),
        'log', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'ev', x.ev, 'k', x.k, 'q', x.q, 'n', x.n, 'res', x.res, 'up', x.up, 'gold', x.gold, 'ref', x.ref) order by x.id desc)
            from (select * from public.tf_log l where l.user_id = p_user order by l.id desc limit 60) x), '[]'::jsonb));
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

revoke execute on function public._tf_on(text), public._tf_log(uuid, text, text, integer, integer, text, boolean, numeric, jsonb), public._tf_bc(uuid, text, jsonb), public._tf_mob(jsonb, jsonb),
    public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer), public.tf_state(), public.tf_use(text, integer), public.tf_fuse(jsonb, integer), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text) from public, anon, authenticated;
grant execute on function public.tf_state(), public.tf_use(text, integer), public.tf_fuse(jsonb, integer), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text) to authenticated;

create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
    tcs   jsonb := '[]'::jsonb; -- 變身卡
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(c -> 'pk', c -> 'pq') else coalesce(c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    -- 變身卡（見「變身卡・合成・收藏」）：和上面的裝備、強化石、藥水各自獨立擲骰，不佔用也不降低它們的機率。
    -- 記在這一場的戰利品裡，結算時和裝備一起放進背包（放不下的同樣寄到信箱）。功能沒開放的站別／帳號回傳空陣列
    tcs := public._tf_drop(p_uid, r, c, dg, p_src, jsonb_array_length(r.loot) + jsonb_array_length(add));
    for k in select jsonb_array_elements_text(tcs) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播（v1.4.1）：藍色以上的裝備掉落（討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    if jsonb_array_length(tcs) > 0 then -- 紫色以上的變身卡也有世界廣播（_tf_drop 寫入）：回傳最新的編號讓用戶端通知其他人
        select greatest(coalesce(bc, 0), coalesce(max(w.id), 0)) into bc from public.world_bc w where w.user_id = p_uid and w.kind = 'tf' and w.ukey like 'tc:' || p_run || ':%';
        if bc = 0 then bc := null; end if;
    end if;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', tcs);
end $$;

create or replace function public._stall_shut(p_id bigint, p_why text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    st  public.stalls;
    its jsonb;
    cnt integer;
    mid bigint;
begin
    select * into st from public.stalls where id = p_id for update;
    if not found or st.closed_at is not null then return jsonb_build_object('n', 0, 'done', true); end if;
    if st.kind = 'gm' then
        with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, e, n, qty)
            select coalesce(jsonb_agg(jsonb_build_object('item', up.id, 'k', up.k, 'e', up.e, 'n', up.n, 'qty', up.qty) order by up.id), '[]'::jsonb) into its from up;
        update public.stalls set closed_at = now(), close_why = p_why, left_n = 0 where id = p_id;
        insert into public.audit_log (actor, action, target, detail) values (p_actor, 'gm_stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'void', its));
        perform public._econ(st.user_id, jsonb_build_object('gm_stall_close|' || p_why, 1));
        return jsonb_build_object('n', 0, 'void', jsonb_array_length(its));
    end if;
    with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, u, e)
        select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('k', up.k, 'n', 1, 'u', up.u)) || case when up.e > 0 then jsonb_build_object('e', up.e) else '{}'::jsonb end order by up.id), '[]'::jsonb) into its from up;
    cnt := jsonb_array_length(its);
    if cnt > 0 then
        insert into public.mails (user_id, to_name, sender, title, body, items, kind)
            select st.user_id, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = st.user_id),
                '奧蘭德市集', '攤位商品返還',
                '你的攤位「' || st.name || '」' || case p_why when 'expire' then '營業時間已經結束' when 'gm' then '已由營運團隊收攤' else '已經收攤' end
                || E'。\n還沒賣出的 ' || cnt || E' 件商品隨這封信寄回，強化等級與能力都和上架時相同。\n\n這些是你原本的資產，沒有領取期限；背包放不下時，放得下的先領，其餘繼續留在信裡。',
                its, 'stall'
            returning id into mid;
        update public.stall_items set mail_id = mid where stall_id = p_id and state = 'back';
        perform public._alog(st.user_id, (select jsonb_agg(jsonb_build_object('ev', 'stall_back', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', coalesce(t.x -> 'e', '0'::jsonb), 'ref', jsonb_build_object('stall', p_id, 'mail', mid, 'why', p_why))) from jsonb_array_elements(its) t(x)));
    end if;
    update public.stalls set closed_at = now(), close_why = p_why, back_mail = mid, left_n = 0 where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (p_actor, 'stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'back', its, 'mail', mid));
    perform public._econ(st.user_id, jsonb_build_object('stall_close|' || p_why, 1, 'stall_back_n', cnt));
    return jsonb_build_object('n', cnt, 'mail', mid);
end $$;

create or replace function public.stall_open(p_name text, p_x integer, p_y integer, p_tint integer, p_items jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    p     public.profiles;
    d     jsonb;
    rv    integer;
    nm    text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
    bag   jsonb;
    e     jsonb;
    v     jsonb;
    k     text;
    idx   integer;
    u     integer;
    pr    numeric;
    gold  numeric;
    rent  numeric := greatest(coalesce((s ->> 'rent')::numeric, 500), 0);
    why   text;
    sid   bigint;
    ex    timestamptz;
    seen  integer[] := '{}';
    rows  jsonb := '[]'::jsonb;
    tn    integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and coalesce((s ->> 'max')::integer, 8) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    why := public._stall_spot(p_x, p_y, s);
    if why is not null then return jsonb_build_object('ok', false, 'reason', 'spot', 'why', why); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._stall_sweep(uid, 1); -- 自己上一個到期的攤位先收掉
    if exists (select 1 from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null and t.kind = 'player') then return jsonb_build_object('ok', false, 'reason', 'have'); end if;
    perform pg_advisory_xact_lock(hashtext('ol_stall_' || ch)); -- 同一個站的開張排隊：兩個人同時搶同一塊空地只有一個成功
    if public._stall_near(p_x, p_y, ch, s) then return jsonb_build_object('ok', false, 'reason', 'near'); end if; -- 第二版：左右 gx、上下 gy 的矩形間距
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < rent then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'u') is distinct from 'number' or (e ->> 'u') !~ '^[0-9]{1,9}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 負數、小數都不收
        u := (e ->> 'u')::integer; pr := (e ->> 'price')::numeric;
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 零與超過上限的價格不收
        idx := null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1; -- 只找背包：穿在身上、放在倉庫的不能直接上架
        if idx is null then return jsonb_build_object('ok', false, 'reason', case when u = any(seen) then 'bad' else 'noitem' end); end if; -- 同一件裝備上架兩次 → bad
        k := v ->> 'k';
        -- 變身卡（見「變身卡・合成・收藏」）：還沒使用的卡片可以上架，一格商品 = 1 張，從背包那一疊拿走 1 張（同一疊可以上架好幾張）；已解鎖的變身不是道具，不能交易
        if (c -> 'items' -> k) ? 'tc' and public._tf_on(p.role) then
            tn := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            bag := jsonb_set(bag, array[idx::text], case when tn <= 1 then 'null'::jsonb else v || jsonb_build_object('n', tn - 1) end);
            rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', null, 'e', 0, 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
            continue;
        end if;
        if u = any(seen) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        seen := seen || u;
        -- 第一版只開放裝備（有收購價、不可堆疊、品質已開放）；強化石、手記、藥水、沙漏等道具一律不能上架
        if coalesce((c -> 'items' -> k ->> 'sell')::numeric, 0) <= 0 or (c -> 'stack') ? k or (c -> 'val') ? k
           or coalesce((c -> 'items' -> k ->> 'q')::integer, 0) > coalesce((c ->> 'qmax')::integer, 5) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        if public._frozen(uid, u) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', u, 'e', case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, least(15, floor((v ->> 'e')::numeric)::integer)) else 0 end,
            'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
    end loop;
    ex := now() + make_interval(mins => round(greatest(coalesce((s ->> 'hours')::numeric, 24), 0.01) * 60)::integer);
    insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at)
        values (ch, uid, coalesce(p.name, d ->> 'name', '勇者'), nm, p_x, p_y,
            case when coalesce(p_tint, 0) between 0 and coalesce((s ->> 'tints')::integer, 6) - 1 then coalesce(p_tint, 0) else 0 end, rent, jsonb_array_length(rows), ex)
        returning id into sid;
    insert into public.stall_items (stall_id, env, seller, k, u, e, q, price)
        select sid, ch, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price'))) from jsonb_array_elements(rows) t(x)));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_rent', rent, 'stall_open', 1, 'stall_list_n', jsonb_array_length(rows)));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_open', uid, jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'x', p_x, 'y', p_y, 'rent', rent, 'rev', rv + 1, 'items', rows));
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.stall_buy(p_item bigint, p_price numeric, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    s     jsonb := public._stall_cfg();
    ch    text := public._client() ->> 'ch';
    p     public.profiles;
    d     jsonb;
    rv    integer;
    sid   bigint;
    st    public.stalls;
    it    public.stall_items;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    gold  numeric;
    i     integer;
    nu    integer;
    v_fee numeric;
    v_net numeric;
    mid   bigint;
    ref   numeric;
    lft   integer;
    stk   integer;
    room  integer;
    sale  bigint;
    r2    jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._stall_staff(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'staff'); end if; -- 正式市集不開放測試帳號與 GM 交易（見「營運管理中心」）
    -- 鎖的順序固定：買家存檔 → 攤位 → 商品（收攤是 攤位 → 商品，不會互卡）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select i2.stall_id into sid from public.stall_items i2 where i2.id = p_item;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into st from public.stalls where id = sid for update;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into it from public.stall_items where id = p_item for update;
    if it.state = 'sold' then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
    if it.state <> 'on' or st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if; -- 到期但還沒收的攤位也不能成交
    if st.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'own'); end if;
    if p_price is null or p_price <> it.price then return jsonb_build_object('ok', false, 'reason', 'price', 'price', it.price); end if;
    if not (c -> 'items') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    if st.kind = 'gm' then
        -- GM 供應攤：庫存由伺服器建立（不來自任何玩家）；成交金幣全額由系統回收，不進 GM 的資產、不寄所得信、沒有手續費
        if coalesce(it.qty, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'sold'); end if;
        gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
        if gold < it.price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
        stk := (c -> 'stack' ->> it.k)::integer;
        if stk is null then
            select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
            if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
            bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
            d := d || jsonb_build_object('bag', bag, 'uid', nu);
        else
            -- 可堆疊的道具：先確認背包放得下全部數量（不放進暫存箱、不折成金幣），放不下就不成交
            room := coalesce((select sum(greatest(stk - case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::integer else 1 end, 0)) from jsonb_array_elements(bag) t(x)
                              where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = it.k), 0)
                  + stk * (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null')::integer;
            if room < it.n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            r2 := public._bag_add(d || jsonb_build_object('bag', bag), it.k, it.n, c);
            if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
            d := r2 -> 'd'; nu := null;
        end if;
        d := d || jsonb_build_object('gold', gold - it.price, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        update public.stall_items set qty = qty - 1, sold_n = sold_n + 1, sold_at = now(), state = case when qty - 1 <= 0 then 'sold' else 'on' end where id = it.id;
        insert into public.stall_sales (item_id, stall_id, env, buyer, buyer_u, k, e, n, price) values (it.id, st.id, ch, uid, nu, it.k, it.e, it.n, it.price) returning id into sale;
        if it.qty - 1 <= 0 then
            lft := greatest(st.left_n - 1, 0);
            update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        end if;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'price', it.price, 'n', it.n, 'gm', true))));
        perform public._econ(uid, jsonb_build_object('gold_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, it.n));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'sale', sale, 'env', ch, 'k', it.k, 'e', it.e, 'n', it.n, 'to_u', nu, 'price', it.price, 'left', it.qty - 1, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'n', it.n, 'u', nu, 'price', it.price, 'left', it.qty - 1, 'rev', rv + 1, 'data', d);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < it.price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    if (c -> 'stack') ? it.k then
        -- 可堆疊的商品（變身卡，一格 1 張）：疊進背包現有的那一疊或放空格；放不下（不進暫存箱）就不成交、不扣金幣
        r2 := public._bag_add(d || jsonb_build_object('bag', bag), it.k, 1, c || '{"box": 0}'::jsonb);
        if coalesce((r2 ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := null;
        d := (r2 -> 'd') || jsonb_build_object('gold', gold - it.price, 'bagNew', true);
    else
        select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
        if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
        -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
        nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
        bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
        d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if st.sink then
        -- 經營者授權的經濟調控（GM 的一般攤位轉成 GM 供應，見 gm_stall_sink）：成交金幣全額由系統回收，不寄所得給 GM、沒有手續費；
        -- 商品是 GM 原本保管在這裡的那一件（保留原本的識別碼與履歷，不另外生成），買家拿到自己帳號的新識別碼，兩邊的履歷互相指向
        update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = it.price, net = 0 where id = it.id;
        lft := greatest(st.left_n - 1, 0);
        update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id;
        perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'sink', true, 'to', uid, 'to_u', nu))));
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
            'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'from', st.user_id, 'from_u', it.u, 'gm', true))));
        perform public._econ(uid, jsonb_build_object('gold_out:gm_stall', it.price, 'gm_stall_n', 1, 'gm_stall|' || it.k, 1));
        insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_buy', st.user_id,
            jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'sink', true, 'rev', rv + 1));
        return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'price', it.price, 'rev', rv + 1, 'data', d);
    end if;
    -- 賣家：售價 − 手續費，用沒有期限的信寄出
    v_fee := floor(it.price * greatest(least(coalesce((s ->> 'fee')::numeric, 5), 100), 0) / 100);
    v_net := it.price - v_fee;
    insert into public.mails (user_id, to_name, sender, title, body, items, kind)
        select st.user_id, (select coalesce(pp.name, sv.data ->> 'name') from public.profiles pp left join public.saves sv on sv.user_id = pp.id where pp.id = st.user_id),
            '奧蘭德市集', '攤位成交通知',
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || E'}}。\n\n售價　　　　◉ ' || to_char(it.price, 'FM999,999,999,990')
            || E'\n市集手續費　◉ ' || to_char(v_fee, 'FM999,999,999,990') || '（' || coalesce(s ->> 'fee', '5') || E'%）\n實得　　　　◉ ' || to_char(v_net, 'FM999,999,999,990')
            || E'\n\n所得隨這封信寄上，沒有領取期限。',
            case when v_net > 0 then jsonb_build_array(jsonb_build_object('k', 'gold', 'n', v_net)) else '[]'::jsonb end, 'stall'
        returning id into mid;
    update public.stall_items set state = 'sold', buyer = uid, buyer_u = nu, sold_at = now(), fee = v_fee, net = v_net, mail_id = mid where id = it.id;
    lft := greatest(st.left_n - 1, 0);
    update public.stalls set left_n = lft, closed_at = case when lft = 0 then now() end, close_why = case when lft = 0 then 'sold' end where id = st.id; -- 全部賣完就自動收攤，把空地讓出來
    -- 履歷：賣家與買家各一筆，互相指向對方（帳號＋實體編號），GM 可以一路追到最初的取得來源
    perform public._alog(st.user_id, jsonb_build_array(jsonb_build_object('ev', 'stall_sold', 'k', it.k, 'u', it.u, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'fee', v_fee, 'net', v_net, 'to', uid, 'to_u', nu, 'mail', mid))));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'stall_buy', 'k', it.k, 'u', nu, 'e', it.e,
        'ref', jsonb_build_object('stall', st.id, 'item', it.id, 'price', it.price, 'from', st.user_id, 'from_u', it.u))));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_buy', it.price, 'stall_buy_n', 1, 'stall_fee', v_fee, 'stall_sold|q' || coalesce(it.q, 0), 1));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
    -- 監控（只記錄，不擋交易、不自動處分）：異常高價、高階裝備低於商人收購價、同一對買賣雙方 24 小時內多次交易
    ref := coalesce((c -> 'shop' -> 'sell' ->> it.k)::numeric, (c -> 'items' -> it.k ->> 'sell')::numeric, 0);
    if it.price >= greatest(coalesce((s ->> 'hi_min')::numeric, 100000), ref * coalesce((s ->> 'hi_x')::numeric, 30)) then
        perform public._flag(uid, 'stall_price', 2, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'ref', ref));
    elsif (coalesce(it.q, 0) >= 3 or it.e >= 7) and it.price < ref then
        perform public._flag(st.user_id, 'stall_cheap', 1, 'i' || it.id, jsonb_build_object('item', it.id, 'stall', st.id, 'seller', st.user_id, 'buyer', uid, 'k', it.k, 'e', it.e, 'price', it.price, 'ref', ref));
    end if;
    if (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours') >= 5 then
        perform public._flag(uid, 'stall_pair', 1, st.user_id::text || '@' || public._today(), jsonb_build_object('seller', st.user_id, 'buyer', uid,
            'n', (select count(*) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours'),
            'gold', (select sum(x.price) from public.stall_items x where x.seller = st.user_id and x.buyer = uid and x.sold_at > now() - interval '24 hours')));
    end if;
    return jsonb_build_object('ok', true, 'k', it.k, 'e', it.e, 'u', nu, 'price', it.price, 'rev', rv + 1, 'data', d);
end $$;
commit;
