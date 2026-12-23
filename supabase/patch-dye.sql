-- 角色染色（Beta）：頭髮／服裝固定色票、每個職業各記一組、伺服器保存與驗證，確認套用才消耗 1 瓶染色劑
-- 由 tools/gen-patch-dye.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg。公開測試服 hgtxlzpjnnsxakbiwycr 等正式公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off：內測服沒有染色功能，名單與查看角色的配色代碼一律是 0。

begin;
-- @dye-begin
-- ───────────────────────── 角色染色（T-DYE，2026-12-23 Beta）─────────────────────────
-- 純外觀：頭髮一區、衣服與盔甲一區，各自從固定色票挑一色（0＝原色）；每個職業各記一組，換職業、重新登入、換裝置都還在。不影響任何能力。
-- 1. 配色放在伺服器的 dyes 表（不在存檔裡，用戶端的存檔上傳改不到）；Beta 與正式站各記各的（env）。
-- 2. 染色劑：正式站是背包道具 dye（莉娜用鑽石賣，走既有的 shop_buy；loot 設定的 shop.dia.dye）；Beta 站只動 Beta 測試錢包
--    （soul_tdia：測試鑽石 n → 測試染色劑 dy），不碰存檔裡的真實鑽石與背包。
-- 3. dye_apply：確認套用才消耗 1 瓶（頭髮＋服裝一次算一瓶）；和目前的配色相同＝same，不消耗（重送同一次請求不會重複扣）。
--    沒有染色劑＝noitem。dye_reset：恢復預設，免費。預覽、取消都只在用戶端，不呼叫伺服器。
-- 4. 別人看得到：村莊連線是公開的轉送頻道，所以配色代碼（頭髮×16＋服裝）附上伺服器發的展示憑證
--    tok = sha256(spec.key ':dy:' 站別 '|' 小寫名稱 '|' 職業 '|' 代碼 '|' UTC 日期) 前 16 個十六進位字，核對時接受今天與昨天；
--    團本名單（_raid_view）、世界 BOSS 名單（wb_joins.skin 後面接 #代碼）、查看角色（char_view）直接由伺服器帶出。
-- 開關：game_config 'dye' = { on: { prod, beta }（off｜tester｜all）, price: 單價（鑽石）, nh: 頭髮色數, no: 服裝色數 }。正式站預設 off
insert into public.game_config (k, v) values ('dye', '{"on": {"prod": "off", "beta": "tester"}, "price": 500, "nh": 8, "no": 12}'::jsonb) on conflict (k) do nothing;
alter table public.soul_tdia add column if not exists dy integer not null default 0 check (dy >= 0); -- Beta 測試染色劑
create table if not exists public.dyes (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    cls     text not null,
    h       smallint not null default 0 check (h between 0 and 15), -- 頭髮色票（0＝原色）
    o       smallint not null default 0 check (o between 0 and 15), -- 服裝色票（0＝原色）
    at      timestamptz not null default now(),
    primary key (user_id, env, cls)
);
alter table public.dyes enable row level security;
revoke all on table public.dyes from public, anon, authenticated;

create or replace function public._dye_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce((select case when g.v -> 'on' ->> p_env in ('all', 'tester') then g.v -> 'on' ->> p_env end from public.game_config g where g.k = 'dye'), 'off')
$$;
create or replace function public._dye_on(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select case public._dye_mode(public._soul_env()) when 'all' then true when 'tester' then coalesce(p_role in ('tester', 'gm'), false) else false end
$$;
-- 這個帳號在這一站、這個職業的配色代碼（頭髮×16＋服裝；沒染或這一站關著＝0）
create or replace function public._dye_code(p_uid uuid, p_env text, p_cls text) returns integer
language sql stable security definer set search_path = '' as $$
    select case when public._dye_mode(p_env) = 'off' then 0
        else coalesce((select d.h * 16 + d.o from public.dyes d where d.user_id = p_uid and d.env = p_env and d.cls = p_cls), 0) end
$$;
create or replace function public._dye_tok(p_env text, p_name text, p_cls text, p_code integer, p_day date) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or coalesce(p_name, '') = '' or coalesce(p_code, 0) <= 0 then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':dy:' || p_env || '|' || lower(p_name) || '|' || coalesce(p_cls, '') || '|' || p_code || '|' || p_day, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的狀態（內部）：{ ok, on, env, price, nh, no, cur: dia｜tdia, have: Beta 測試染色劑（正式站＝null，數背包）, bal: Beta 測試鑽石, dyes: { 職業: [頭髮, 服裝] }, cls, code, tok }
create or replace function public._dye_state(p_uid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ev  text := public._soul_env();
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'dye'), '{}'::jsonb);
    cl  text;
    nm  text;
    cd  integer;
begin
    select s.data ->> 'cls' into cl from public.saves s where s.user_id = p_uid;
    select p.name into nm from public.profiles p where p.id = p_uid;
    cd := public._dye_code(p_uid, ev, cl);
    return jsonb_build_object('ok', true, 'on', true, 'env', ev,
        'price', case when jsonb_typeof(c -> 'price') = 'number' then (c ->> 'price')::numeric else 0 end,
        'nh', least(greatest(coalesce((c ->> 'nh')::integer, 0), 0), 15), 'no', least(greatest(coalesce((c ->> 'no')::integer, 0), 0), 15),
        'cur', case when ev = 'beta' then 'tdia' else 'dia' end,
        'have', case when ev = 'beta' then coalesce((select t.dy from public.soul_tdia t where t.user_id = p_uid), 0) end,
        'bal', case when ev = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0) end,
        'dyes', coalesce((select jsonb_object_agg(d.cls, jsonb_build_array(d.h, d.o)) from public.dyes d where d.user_id = p_uid and d.env = ev), '{}'::jsonb),
        'cls', cl, 'code', cd, 'tok', public._dye_tok(ev, nm, cl, cd, (now() at time zone 'utc')::date));
end $$;

-- 城鎮讀一次（戰鬥中不讀）。沒開放＝{ ok: true, on: false }
create or replace function public.dye_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._dye_on(p.role) then return jsonb_build_object('ok', true, 'on', false); end if;
    return public._dye_state(uid);
end $$;

-- Beta 站買測試染色劑：測試鑽石 → 測試染色劑（存檔完全不動）。正式站回 shop（請走 shop_buy 買背包道具 dye）
create or replace function public.dye_buy(p_n integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb;
    cost numeric;
    have numeric;
    dy0  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._dye_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._soul_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'shop'); end if;
    if p_n is null or p_n < 1 or p_n > 99 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select g.v into c from public.game_config g where g.k = 'dye';
    cost := case when jsonb_typeof(c -> 'price') = 'number' then (c ->> 'price')::numeric else 0 end;
    if cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 設定漏填或填 0：不賣（不會變成免費）
    cost := cost * p_n;
    select t.n, t.dy into have, dy0 from public.soul_tdia t where t.user_id = uid for update; -- 沒領過 Beta 測試補給＝沒有這一列＝0
    have := coalesce(have, 0); dy0 := coalesce(dy0, 0);
    if have < cost then return jsonb_build_object('ok', false, 'reason', 'dia', 'bal', have, 'cost', cost); end if;
    if dy0 + p_n > 99 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    update public.soul_tdia t set n = t.n - cost, dy = t.dy + p_n where t.user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'dye_buy', uid, jsonb_build_object('n', p_n, 'cost', cost, 'cur', 'tdia', 'env', 'beta'));
    perform public._econ(uid, jsonb_build_object('tdia_out:dye', cost, 'dye_buy', p_n));
    return public._dye_state(uid) || jsonb_build_object('bought', p_n, 'cost', cost);
end $$;

-- 確認套用：p_cls 要是目前的職業；p_h／p_o＝色票編號（0＝這一區維持原色，兩區都 0 請用 dye_reset）。消耗 1 瓶染色劑。
-- 正式站要帶存檔版本 p_rev（背包會變動）；回傳新的存檔。Beta 站只動測試錢包，存檔與版本都不變。
create or replace function public.dye_apply(p_cls text, p_h integer, p_o integer, p_rev integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb;
    ev  text := public._soul_env();
    d   jsonb;
    rv  integer;
    cur public.dyes;
    idx integer;
    cnt integer;
    dy0 integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._dye_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select g.v into c from public.game_config g where g.k = 'dye';
    if p_h is null or p_o is null or p_h < 0 or p_o < 0 or p_h > least(coalesce((c ->> 'nh')::integer, 0), 15) or p_o > least(coalesce((c ->> 'no')::integer, 0), 15)
        or (p_h = 0 and p_o = 0) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 鎖住這個帳號：同時送兩次也是一次一次來
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale'); end if;
    if p_cls is null or p_cls is distinct from (d ->> 'cls') or p_cls !~ '^[a-z]{1,16}$' then return jsonb_build_object('ok', false, 'reason', 'cls'); end if;
    select * into cur from public.dyes where user_id = uid and dyes.env = ev and cls = p_cls;
    if found and cur.h = p_h and cur.o = p_o then return jsonb_build_object('ok', false, 'reason', 'same'); end if; -- 已經是這個配色（含重送）：不消耗
    if ev = 'beta' then
        select t.dy into dy0 from public.soul_tdia t where t.user_id = uid for update;
        if coalesce(dy0, 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        update public.soul_tdia t set dy = t.dy - 1 where t.user_id = uid;
    else
        if p_rev is null or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        if not coalesce((public._cfg() -> 'stack') ? 'dye', false) then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if; -- 設定裡還沒有這個道具（存檔檢查不認得它）：不收
        select e.i - 1 into idx from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality as e(v, i)
            where jsonb_typeof(e.v) = 'object' and e.v ->> 'k' = 'dye' order by e.i limit 1;
        if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        cnt := coalesce(case when jsonb_typeof(d -> 'bag' -> idx -> 'n') = 'number' then floor((d -> 'bag' -> idx ->> 'n')::numeric)::integer end, 1);
        if cnt > 1 then d := jsonb_set(d, array['bag', idx::text, 'n'], to_jsonb(cnt - 1));
        else d := jsonb_set(d, array['bag', idx::text], 'null'::jsonb); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    insert into public.dyes as t (user_id, env, cls, h, o) values (uid, ev, p_cls, p_h, p_o)
        on conflict (user_id, env, cls) do update set h = excluded.h, o = excluded.o, at = now();
    insert into public.audit_log (actor, action, target, detail)
        values (uid, 'dye_apply', uid, jsonb_build_object('cls', p_cls, 'h', p_h, 'o', p_o, 'from', case when cur.user_id is not null then jsonb_build_array(cur.h, cur.o) end, 'env', ev));
    perform public._econ(uid, jsonb_build_object('dye_use', 1));
    return public._dye_state(uid) || case when ev = 'beta' then '{}'::jsonb else jsonb_build_object('rev', rv, 'data', d) end;
end $$;

-- 恢復預設（免費、不消耗、不退還染色劑）
create or replace function public.dye_reset(p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._soul_env();
    n   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._dye_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_cls is null or p_cls !~ '^[a-z]{1,16}$' then return jsonb_build_object('ok', false, 'reason', 'cls'); end if;
    delete from public.dyes where user_id = uid and dyes.env = ev and cls = p_cls;
    get diagnostics n = row_count;
    if n > 0 then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'dye_reset', uid, jsonb_build_object('cls', p_cls, 'env', ev));
    end if;
    return public._dye_state(uid);
end $$;

-- 核對別人展示的配色：p_q = [[名稱, 職業, 代碼, 憑證], …]（最多 40 筆）→ [true|false, …]。這一站關著（off）時一律 false
create or replace function public.dye_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                public._dye_mode(public._soul_env()) <> 'off'
                and jsonb_typeof(x) = 'array' and length(x ->> 3) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^[a-z]{1,16}$' and (x ->> 2) ~ '^[1-9][0-9]{0,2}$'
                and x ->> 3 in (public._dye_tok(public._soul_env(), x ->> 0, x ->> 1, (x ->> 2)::integer, (now() at time zone 'utc')::date),
                                public._dye_tok(public._soul_env(), x ->> 0, x ->> 1, (x ->> 2)::integer, (now() at time zone 'utc')::date - 1)), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

revoke execute on function public._dye_mode(text), public._dye_on(text), public._dye_code(uuid, text, text), public._dye_tok(text, text, text, integer, date), public._dye_state(uuid),
    public.dye_state(), public.dye_buy(integer), public.dye_apply(text, integer, integer, integer), public.dye_reset(text), public.dye_show_ok(jsonb) from public, anon, authenticated;
grant execute on function public.dye_state(), public.dye_buy(integer), public.dye_apply(text, integer, integer, integer), public.dye_reset(text), public.dye_show_ok(jsonb) to authenticated;
-- @dye-end

create or replace function public.char_view(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    me  public.profiles;
    p   public.profiles;
    d   jsonb;
    c   jsonb := public._cfg();
    j   jsonb;
    ev  text := public._soul_env();
    cl  text;
    eq  jsonb := '{}'::jsonb;
    sl  text;
    o   jsonb;
    sp  text;
    jb  jsonb := '{}'::jsonb;
    jk  text;
    jr  jsonb;
    x   jsonb;
    rk  jsonb;
    lc  jsonb := (select g.v from public.game_config g where g.k = 'loot');
    pc  jsonb := (select g.v from public.game_config g where g.k = 'peek');
    k   integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into me from public.profiles where id = uid;
    if not found or me.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    -- 開放範圍（game_config 'peek'：{"on": {"prod": "all"|"tester"|"off", "beta": …}}）；沒有設定＝只有 Beta 站的測試員（公開前）
    if not coalesce(case pc -> 'on' ->> ev when 'all' then true when 'tester' then me.role in ('tester', 'gm') when 'off' then false end,
                    ev = 'beta' and me.role in ('tester', 'gm')) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    -- 頻率上限：每個帳號每分鐘 rl 次（預設 20；用戶端同一位 60 秒內不重查，正常點開遠低於此）。超過回傳 slow，不查詢
    insert into public.peek_rl as r (user_id, w, n) values (uid, now(), 1)
        on conflict (user_id) do update set
            w = case when r.w <= now() - interval '1 minute' then now() else r.w end,
            n = case when r.w <= now() - interval '1 minute' then 1 else r.n + 1 end
        returning r.n into k;
    if k > (case when jsonb_typeof(pc -> 'rl') = 'number' then greatest((pc ->> 'rl')::numeric, 1) else 20 end) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if coalesce(p_name, '') = '' or char_length(p_name) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into p from public.profiles where lower(name) = lower(p_name);
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select s.data into d from public.saves s where s.user_id = p.id;
    if jsonb_typeof(d) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    j := coalesce(c -> 'job', lc -> 'job');
    cl := case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end;
    -- 穿戴中的裝備：固定的 10 格，每格 [道具代碼, 強化等級]
    if jsonb_typeof(d -> 'eq') = 'object' then
        foreach sl in array array['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2'] loop
            o := d -> 'eq' -> sl;
            continue when jsonb_typeof(o) <> 'object' or coalesce(o ->> 'k', '') !~ '^[a-z0-9_]{1,24}$';
            eq := eq || jsonb_build_object(sl, jsonb_build_array(o ->> 'k',
                case when jsonb_typeof(o -> 'e') = 'number' then least(greatest(floor((o ->> 'e')::numeric)::integer, 0), 20) else 0 end));
        end loop;
    end if;
    -- 各職業的 JOB 等級（玩過的才列：等級 > 1 或目前的職業）：{ 職業: [等級, 滿級 1/0] }
    if j is not null and jsonb_typeof(d -> 'job') = 'object' then
        for jk, jr in select t.k, t.x from jsonb_each(d -> 'job') t(k, x) loop
            continue when not coalesce(j -> 'nodes' ? jk, false) or jsonb_typeof(jr) <> 'object';
            x := public._job_lvxp(jr, public._job_j(j, jk));
            continue when (x ->> 'lv')::integer <= 1 and jk <> cl;
            jb := jb || jsonb_build_object(jk, jsonb_build_array((x ->> 'lv')::integer,
                case when (x ->> 'lv')::integer >= coalesce((public._job_j(j, jk) ->> 'max')::integer, 50) then 1 else 0 end));
        end loop;
    end if;
    -- 魂魄：選擇的出征魂魄要是這一站收服的
    sp := case when jsonb_typeof(d -> 'set') = 'object' then d -> 'set' ->> 'soul' end;
    if coalesce(sp, '') !~ '^[a-z0-9_]{1,16}$' or not exists (select 1 from public.tf_unlocks u where u.user_id = p.id and u.form = sp and u.env = ev) then sp := null; end if;
    -- 勇者榜名次（一般玩家才有）
    select coalesce(jsonb_object_agg(r.b, r.rk), '{}'::jsonb) into rk from public.rank_board r
        where r.user_id = p.id and r.gen = (select m.gen from public.rank_meta m where m.id = 1);
    return jsonb_build_object('ok', true, 'n', p.name, 'c', cl, 'g', case when p.role = 'gm' then 1 else 0 end,
        'sk', case when p.role = 'gm' and d ->> 'skin' = 'royal' and cl = 'knight' then 'royal' else '' end,
        'dy', public._dye_code(p.id, ev, cl), -- 角色染色（T-DYE）：這一站、目前職業的配色代碼
        'eq', eq, 'job', jb, 'soul', sp,
        'sn', (select count(*) from public.tf_unlocks u where u.user_id = p.id and u.env = ev),
        'rk', rk,
        'clr', coalesce((select jsonb_object_agg(f.dungeon, f.df) from (select r.dungeon, max(r.diff) as df from public.run_firsts r where r.user_id = p.id group by r.dungeon) f), '{}'::jsonb),
        'fast', coalesce((select jsonb_agg(jsonb_build_array(t.dungeon, t.diff, t.secs) order by t.dungeon, t.diff) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.user_id
            from public.clear_records r join public.profiles q on q.id = r.user_id
            where q.role = 'player' and not q.banned
              and r.pv = case when (lc -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end
              and r.secs >= coalesce((case when r.pv = 2 then lc -> 'dg' -> r.dungeon -> 'p2' ->> 'lt' else lc -> 'dg' -> r.dungeon ->> 'lt' end)::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
              and exists (select 1 from public.clear_records m where m.user_id = p.id and m.dungeon = r.dungeon and m.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t where t.user_id = p.id), '[]'::jsonb));
end $$;

create or replace function public._raid_view(p_room uuid, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'boss', r.boss, 'code', r.code, 'pub', r.pub, 'auto', r.auto, 'state', r.state, 'result', r.result,
        'key', case when r.state = 'run' then r.key end, -- v1.18.3：頻道金鑰只在開戰後給（開戰時重新產生，大廳階段離開或被踢的人拿不到）
        'lead', r.leader = p_uid, 'el', case when r.started_at is not null then round(extract(epoch from (clock_timestamp() - r.started_at))::numeric, 2) end,
        'idle', round(extract(epoch from (clock_timestamp() - (select max(m.joined_at) from public.raid_members m where m.room = r.id and m.live)))::numeric, 1),
        'me', (select m.slot from public.raid_members m where m.room = r.id and m.user_id = p_uid),
        'mem', coalesce((select jsonb_agg(jsonb_build_object('s', m.slot, 'n', m.name, 'c', m.cls, 'r', m.ready, 'l', m.user_id = r.leader, 'me', m.user_id = p_uid, 'on', m.live,
                'dy', public._dye_code(m.user_id, m.env, m.cls), -- 角色染色（T-DYE）：隊友看得到的配色代碼（伺服器帶出，戰鬥中不另外查）
                -- v3 獎勵資格 w：等待中＝照目前的次數與選擇預估；開戰後＝開戰時記下的（不再改變）。null＝這位玩家沒有開啟無獎勵參與（舊規則）
                'w', case when r.state = 'open' then case when public._raid_norw(m.user_id) then public._raid_rw(m.user_id, m.pay) end else m.rw end,
                'pay', case when m.user_id = p_uid then m.pay end) order by m.slot)
            from public.raid_members m where m.room = r.id and (m.live or (r.state <> 'open' and m.left_at is null))), '[]'::jsonb))
    from public.raid_rooms r where r.id = p_room
$$;

create or replace function public.wb_join() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; j public.wb_joins;
    sl integer; mx integer; nm text; cl text; sk text; late integer; dc integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 最低用戶端版本（'wb'.cv = { prod, beta }）：古龍的戰場協定改版時，舊版頁面不能進入新版伺服器的場次
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> env0)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    if not public._wb_need(uid) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0) for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if now() < e.t0 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if e.state = 'sched' or e.secret is null then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    late := coalesce((e.cfg ->> 'gather')::integer, 300) + coalesce((e.cfg ->> 'intro')::integer, 25) + coalesce((e.cfg ->> 'late')::integer, 600);
    select * into j from public.wb_joins where ev = e.id and user_id = uid;
    if not found then
        if now() > e.t0 + make_interval(secs => late) then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
        mx := least(greatest(coalesce((c ->> 'cap')::integer, 50), 1), 200);
        select g into sl from generate_series(0, mx - 1) g where not exists (select 1 from public.wb_joins x where x.ev = e.id and x.slot = g) order by g limit 1;
        if sl is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        select s.data ->> 'name', s.data ->> 'cls', case when p.role = 'gm' and s.data ->> 'skin' = 'royal' and s.data ->> 'cls' = 'knight' then 'royal' else '' end
            into nm, cl, sk from public.saves s where s.user_id = uid;
        insert into public.wb_joins (ev, user_id, slot, name, cls, skin, sg) values (e.id, uid, sl, left(coalesce(nullif(p.name, ''), nm, '勇者'), 20), cl, coalesce(sk, ''), public._seat_gen(uid)) returning * into j;
    else
        update public.wb_joins set sg = public._seat_gen(uid) where ev = e.id and user_id = uid returning * into j; -- 重新進場（重連、換裝置後回來）：同一個位置
    end if;
    -- 角色染色（T-DYE）：配色代碼接在 skin 後面（skin#代碼），戰場服務原樣轉給其他玩家；舊版頁面只認 'royal'，多出來的字會被忽略
    dc := public._dye_code(uid, case when env0 = 'beta' then 'beta' else 'prod' end, j.cls);
    if split_part(coalesce(j.skin, ''), '#', 2) is distinct from (case when dc > 0 then dc::text else '' end) then
        update public.wb_joins set skin = split_part(coalesce(j.skin, ''), '#', 1) || case when dc > 0 then '#' || dc else '' end where ev = e.id and user_id = uid returning * into j;
    end if;
    return jsonb_build_object('ok', true, 'id', e.id, 'slot', j.slot, 'key', public._wb_hex('oldland-wb-key|' || e.secret || '|' || j.slot || '|' || uid),
        'tin', public._wb_hex('oldland-wb-topic|in|' || e.secret), 'tout', public._wb_hex('oldland-wb-topic|out|' || e.secret), 'anchor', e.anchor, 'hz', e.hz,
        't0', floor(extract(epoch from e.t0) * 1000), 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'kind', e.kind);
end $$;

create or replace function public.shop_buy(p_k text, p_rev integer, p_n integer default 1) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    price numeric;
    gold  numeric;
    i     integer;
    u     integer;
    n     integer := coalesce(p_n, 1);
    stack integer;
    room  integer;
    dia   numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    -- 治癒藥水
    price := case when p_k is not null and jsonb_typeof(c -> 'pot' -> 'buy' -> p_k) = 'number' then (c -> 'pot' -> 'buy' ->> p_k)::numeric end;
    if price is not null then
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        if n < 1 or n > coalesce((c -> 'pot' ->> 'max')::integer, 999) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if gold < price * n then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('gold', gold - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._econ(uid, jsonb_build_object('gold_out:potion', price * n, 'pot_buy:' || p_k, n)); -- 資產監控：藥水購買量與金幣支出
        return jsonb_build_object('ok', true, 'price', price * n, 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 用鑽石賣的道具（loot 的 shop.dia：道具 → 單價；2026-12-18 起 更名卷軸 ◆ 500）。鑽石只由伺服器扣，用戶端的存檔不能改鑽石
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'dia' -> p_k) = 'number' then (c -> 'shop' -> 'dia' ->> p_k)::numeric end;
    if price is not null then
        -- 染色劑（T-DYE）：染色功能在這一站對這個帳號開放才賣；Beta 站一律不走這裡（只動 Beta 測試錢包，見 dye_buy）
        if p_k = 'dye' and (public._soul_env() = 'beta' or not public._dye_on(p.role)) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or (c -> 'val') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if; -- 有金幣價值（val）的道具用戶端可以自己換，不能同時用鑽石賣
        if n < 1 or n > stack then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        dia := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
        if dia < price * n then return jsonb_build_object('ok', false, 'reason', 'dia'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('dia', dia - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'ref', jsonb_build_object('dia', price * n, 'n', n))));
        perform public._econ(uid, jsonb_build_object('dia_out:shop_buy', price * n, 'shop_dia|' || p_k, n)); -- 資產監控：鑽石支出與購買量
        return jsonb_build_object('ok', true, 'price', price * n, 'cur', 'dia', 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 裝備
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if n <> 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'n', 1, 'rev', rv + 1, 'data', d);
end $$;

revoke execute on function public.char_view(text) from public, anon;
grant execute on function public.char_view(text) to authenticated;
revoke execute on function public._raid_view(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.wb_join() from public, anon, authenticated;
grant execute on function public.wb_join() to authenticated;
revoke execute on function public.shop_buy(text, integer, integer) from public, anon, authenticated;
grant execute on function public.shop_buy(text, integer, integer) to authenticated;
commit;
