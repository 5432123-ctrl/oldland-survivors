-- 招魂保底・融合保底・招魂卷軸（PLAN-010，2026-12-24）：正式站預設關閉（tf.pity.prod = off），Beta 開放。
-- 由 tools/gen-patch-soulpity.mjs 從 supabase/schema.sql 產生，不要手改。可以重複執行。
begin;
-- @soulpity-begin
-- ── 招魂保底・融合保底・招魂卷軸（PLAN-010，2026-12-24 Beta；創辦人指定的次數）
--   開關：game_config 'tf'.pity（各站 off｜tester｜all；沒有設定＝off＝和以前完全一樣）。數值：'tf'.pityc
--     n／h：[[保底品質, 次數], …]　普通招魂 [[2,300]]；高級招魂 [[2,30],[3,400]]（紅色不設招魂保底）　　f：[白→綠, 綠→藍, 藍→紫, 紫→紅] 的次數
--   規則：固定次數硬保底，各計數獨立（n2、h2、h3、f0～f3）。同一種招魂取得「該品質以上」就把那個計數歸零（抽到紫：紫與藍都歸零；抽到藍：只歸零藍）。
--     保底那一次仍先照機率擲品質，抽到更好的就給更好的；同時到達給較高的品質。保底給的魂魄優先是這一站還沒收服的，都收服了才隨機。
--     融合：同一階連續沒有晉升到第 N 次必定晉升；晉升（不論是不是保底）就歸零。融合得到的魂魄不影響招魂的計數。
--     進度跟著帳號與站別（soul_pity），永久保存；之後調整次數，既有進度保留。
--   招魂卷軸：'tf'.ssc = { n: 普通招魂卷軸的道具代號, h: 高級招魂卷軸的道具代號 }。每張折抵一次；優先用卷軸，不足的部分才扣金幣／鑽石（不足的那幾次每次照單次價格）。
--     機率與保底累積和一般招魂完全相同。正式站：背包裡的道具（受管制：不能賣、不能擺攤、不能交易，只由信件與活動發放）；Beta 站：Beta 測試錢包（soul_tdia.sn／sh）。
--   開放後普通招魂也能十連（價格＝單次 × 10，沒有折扣）。
create table if not exists public.soul_pity (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null,
    k       text not null,              -- n2 普通・藍｜h2 高級・藍以上｜h3 高級・紫以上｜f0～f3 融合（材料的品質）
    n       integer not null default 0 check (n >= 0),
    at      timestamptz not null default now(),
    primary key (user_id, env, k)
);
alter table public.soul_pity enable row level security;
revoke all on public.soul_pity from anon, authenticated;
alter table public.soul_tdia add column if not exists sn integer not null default 0 check (sn >= 0); -- Beta 測試錢包：普通招魂卷軸
alter table public.soul_tdia add column if not exists sh integer not null default 0 check (sh >= 0); -- Beta 測試錢包：高級招魂卷軸
alter table public.soul_ops add column if not exists sc integer not null default 0;                  -- 這一次招魂用掉幾張招魂卷軸
update public.game_config set v = v || '{"pity":{"prod":"off","beta":"all"},"pityc":{"n":[[2,300]],"h":[[2,30],[3,400]],"f":[10,20,30,60]},"ssc":{"n":"sscn","h":"ssch"}}'::jsonb where k = 'tf' and not (v ? 'pity');

-- 這個角色在這一站有沒有保底與招魂卷軸：有＝回傳整個 'tf' 設定（用 pityc、ssc），沒有＝null
create or replace function public._soul_pity_c(p_role text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when coalesce(public._aw_on(p_role, jsonb_build_object('on', g.v -> 'pity')), false) and jsonb_typeof(g.v -> 'pityc') = 'object' then g.v end
    from public.game_config g where g.k = 'tf'
$$;
-- 這個帳號在這一站的保底進度 { 計數: 次數 }
create or replace function public._soul_pity_n(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(t.k, t.n) from public.soul_pity t where t.user_id = p_uid and t.env = public._soul_env()), '{}'::jsonb)
$$;
create or replace function public._soul_pity_put(p_uid uuid, p_old jsonb, p_new jsonb) returns void
language sql security definer set search_path = '' as $$
    insert into public.soul_pity as t (user_id, env, k, n)
        select p_uid, public._soul_env(), x.key, (x.value #>> '{}')::integer from jsonb_each(p_new) x where x.value is distinct from (p_old -> x.key)
        on conflict (user_id, env, k) do update set n = excluded.n, at = now()
$$;
-- Beta 站能不能用背包裡的招魂卷軸：只在正式站的保底與卷軸還沒對所有玩家開放之前（tf.pity.prod <> all）。
--   那時背包裡的卷軸只可能是 GM 寄給測試帳號的測試品，讓「信件 → 領取 → 招魂折抵」可以在 Beta 整段驗收；先用測試錢包的測試卷軸，不夠才用背包的。
--   正式站開放後，背包裡的是玩家真正的卷軸：Beta 站回到只用測試錢包，不動背包。
create or replace function public._soul_ssc_bag() returns boolean
language sql stable security definer set search_path = '' as $$
    select public._soul_env() = 'beta' and coalesce((select g.v -> 'pity' ->> 'prod' from public.game_config g where g.k = 'tf'), 'off') <> 'all'
$$;
-- 給用戶端看的（回應裡的 pv；bag＝Beta 站這時也算背包裡的卷軸）：{ c: { n, h, f }, n: { 計數: 次數 }, ssc }；沒開放＝null。結果裡的 pity: true＝這個魂魄是保底給的
create or replace function public._soul_pity_v(p_uid uuid, p_role text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when c is not null then jsonb_build_object('c', c -> 'pityc', 'n', public._soul_pity_n(p_uid), 'ssc', coalesce(c -> 'ssc', '{}'::jsonb), 'bag', public._soul_ssc_bag()) end from (select public._soul_pity_c(p_role) as c) x
$$;
-- 從某個品質抽一個魂魄（機率均分）；p_new：優先給這一站還沒收服的（保底用），都收服了才隨機
create or replace function public._soul_pick(p_uid uuid, p_q integer, p_new boolean) returns text
language sql volatile security definer set search_path = '' as $$
    select t.key from jsonb_each(public._cfg() -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = p_q
    order by case when p_new and not exists (select 1 from public.tf_unlocks u where u.user_id = p_uid and u.form = t.key and u.env = public._soul_env()) then 0 else 1 end, random() limit 1
$$;
-- 既有玩家的保底進度補算：照 soul_ops（每一次招魂與融合的結果都在）從頭重算目前的連續次數。只補進度，不補發魂魄——
--   算出來已經到達保底次數的，停在「差 1 次」（下一次就會觸發）。只寫還沒有任何進度的計數（重跑不會蓋掉之後累積的進度）。p_dry＝只回報不寫入
create or replace function public._soul_pity_backfill(p_env text, p_dry boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    pc  jsonb := (select g.v -> 'pityc' from public.game_config g where g.k = 'tf');
    o   record;
    x   jsonb;
    e   record;
    cur uuid := null;
    cn  jsonb := '{}'::jsonb;
    nu  integer := 0;
    nr  integer := 0;
    q   integer;
    kk  text;
    w   integer;
begin
    if jsonb_typeof(pc) is distinct from 'object' or p_env not in ('prod', 'beta') then return jsonb_build_object('ok', false, 'reason', 'cfg'); end if;
    for o in select so.user_id, so.kind, so.res, so.id from public.soul_ops so where coalesce(so.env, 'prod') = p_env and so.kind in ('n', 'h', 'f')
             union all select null::uuid, null, null, null order by 1 nulls last, 4 loop
        if cur is distinct from o.user_id then
            if cur is not null then
                nu := nu + 1;
                for e in select t.key, least((t.value #>> '{}')::integer, greatest(coalesce(
                        case when left(t.key, 1) = 'f' then (pc -> 'f' ->> substr(t.key, 2)::integer)::integer
                             else (select (y ->> 1)::integer from jsonb_array_elements(pc -> left(t.key, 1)) y where (y ->> 0) = substr(t.key, 2)) end, 1) - 1, 0)) as n
                         from jsonb_each(cn) t loop
                    continue when e.n <= 0;
                    nr := nr + 1;
                    if not p_dry then insert into public.soul_pity (user_id, env, k, n) values (cur, p_env, e.key, e.n) on conflict (user_id, env, k) do nothing; end if;
                end loop;
            end if;
            cur := o.user_id; cn := '{}'::jsonb;
        end if;
        continue when o.user_id is null;
        if o.kind = 'f' then
            continue when jsonb_typeof(o.res) <> 'object' or (o.res ->> 'q') is null;
            q := (o.res ->> 'q')::integer - case when coalesce((o.res ->> 'up')::boolean, false) then 1 else 0 end; kk := 'f' || q;
            cn := cn || jsonb_build_object(kk, case when coalesce((o.res ->> 'up')::boolean, false) then 0 else coalesce((cn ->> kk)::integer, 0) + 1 end);
        elsif jsonb_typeof(o.res) = 'array' and jsonb_typeof(pc -> o.kind) = 'array' then
            for x in select v from jsonb_array_elements(o.res) with ordinality t(v, i) order by i loop
                q := coalesce((x ->> 'q')::integer, 0);
                for w in select (y ->> 0)::integer from jsonb_array_elements(pc -> o.kind) y loop
                    kk := o.kind || w; cn := cn || jsonb_build_object(kk, case when q >= w then 0 else coalesce((cn ->> kk)::integer, 0) + 1 end);
                end loop;
            end loop;
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'env', p_env, 'dry', p_dry, 'users', nu, 'rows', nr);
end $$;
-- 掉落設定先認得兩種招魂卷軸與堆疊上限（信件附件、領取進背包都看這份設定；正式的 loot.sql 之後會帶同樣的內容）。
--   正式站的開關（tf.pity.prod）打開之前，卷軸只能寄給單一測試帳號或 GM（gm_mail_send）；不在任何掉落表、沒有賣價。
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v, '{items,sscn}', coalesce(v -> 'items' -> 'sscn', '{"q":2}'::jsonb)), '{items,ssch}', coalesce(v -> 'items' -> 'ssch', '{"q":3}'::jsonb)),
        '{stack,sscn}', coalesce(v -> 'stack' -> 'sscn', '999'::jsonb)), '{stack,ssch}', coalesce(v -> 'stack' -> 'ssch', '999'::jsonb))
    where k in ('loot', 'loot_beta') and jsonb_typeof(v -> 'items') = 'object' and jsonb_typeof(v -> 'stack') = 'object' and not (v -> 'items' ? 'sscn' and v -> 'items' ? 'ssch');
revoke all on function public._soul_ssc_bag(), public._soul_pity_c(text), public._soul_pity_n(uuid), public._soul_pity_put(uuid, jsonb, jsonb), public._soul_pity_v(uuid, text), public._soul_pick(uuid, integer, boolean),
    public._soul_pity_backfill(text, boolean) from public, anon, authenticated;
-- @soulpity-end

create or replace function public._soul_tw(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when public._soul_env() = 'beta' then coalesce((select jsonb_build_object('dia', t.n, 'gold', t.g, 'sc', t.sc, 'sn', t.sn, 'sh', t.sh) from public.soul_tdia t where t.user_id = p_uid),
        '{"dia": 0, "gold": 0, "sc": 0, "sn": 0, "sh": 0}'::jsonb) end
$$;

create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb, 'bank', '{}'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'vt', public._soul_vt(uid), 'pv', public._soul_pity_v(uid, p.role),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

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
    pc   jsonb;            -- 保底與招魂卷軸的設定（這一站沒開放＝null）
    pk   jsonb;            -- 這一種招魂的保底 [[品質, 次數], …]
    pn0  jsonb := '{}'::jsonb;
    pn   jsonb := '{}'::jsonb;
    pit  boolean;
    e    record;
    unit numeric;
    skey text;
    shave integer := 0;
    suse integer := 0;
    swal integer := 0;     -- Beta：測試錢包裡的測試卷軸
    sbag integer := 0;     -- 這一次從背包扣的卷軸
    tk   jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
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
        return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'sc', op.sc, 'rev', rv, 'data', d,
            'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'pv', public._soul_pity_v(uid, p.role));
    end if;
    cur := sm ->> 'cur';
    pc := public._soul_pity_c(p.role);
    unit := (sm ->> 'cost')::numeric;
    cost := case when p_n = 1 then unit when p_n = 10 then coalesce((sm ->> 'n10')::numeric, case when pc is not null then unit * 10 end) end; -- 保底與卷軸開放的站：普通招魂也能十連（單次 × 10）
    if cur is null or cur not in ('gold', 'dia') or cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 設定漏填 = 不能招魂
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bal := case when jsonb_typeof(d -> cur) = 'number' then (d ->> cur)::numeric else 0 end;
    tst := public._soul_env() = 'beta'; -- Beta 站只用測試錢包（存檔那一列已經鎖住，同一個帳號不會並行扣款）
    if pc is not null then
        pk := case when jsonb_typeof(pc -> 'pityc' -> p_kind) = 'array' then pc -> 'pityc' -> p_kind end;
        pn0 := public._soul_pity_n(uid); pn := pn0;
        -- 招魂卷軸：有幾張用幾張（最多 p_n），不足的那幾次才收錢（每次照單次價格）
        skey := pc -> 'ssc' ->> p_kind;
        if skey is not null then
            if tst then swal := greatest(coalesce((select case when p_kind = 'n' then t.sn else t.sh end from public.soul_tdia t where t.user_id = uid), 0), 0); end if;
            shave := swal + case when not tst or public._soul_ssc_bag() then public._bl_bag(d, skey) else 0 end; -- Beta：先用測試錢包的，不夠才用背包的（只在正式站開放之前，見 _soul_ssc_bag）
            suse := least(greatest(shave, 0), p_n);
            sbag := greatest(suse - swal, 0);
            if suse > 0 then cost := (p_n - suse) * unit; end if;
        end if;
    end if;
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
        pit := false;
        if pk is not null then
            -- 保底：這一次沒抽到那個品質以上、而且是第 N 次 → 給那個品質。由高到低看（同時到達給較高的；給了較高的，較低的自然也滿足）
            for e in select (y ->> 0)::integer as qm, (y ->> 1)::integer as nn from jsonb_array_elements(pk) y order by 1 desc loop
                if q < e.qm and e.nn > 0 and coalesce((pn ->> (p_kind || e.qm))::integer, 0) + 1 >= e.nn then q := e.qm; pit := true; end if;
            end loop;
            for e in select (y ->> 0)::integer as qm from jsonb_array_elements(pk) y loop
                pn := pn || jsonb_build_object(p_kind || e.qm, case when q >= e.qm then 0 else coalesce((pn ->> (p_kind || e.qm))::integer, 0) + 1 end);
            end loop;
        end if;
        f := public._soul_pick(uid, q, pit);
        if f is null then raise exception 'soul pool empty: q%', q using errcode = '22023'; end if; -- 設定錯誤：整筆退回，不扣款
        nw := public._soul_give(uid, f, 'sum', jsonb_build_object('kind', p_kind, 'key', p_key));
        res := res || jsonb_build_array(jsonb_build_object('f', f, 'q', q, 'new', nw) || case when pit then jsonb_build_object('pity', true) else '{}'::jsonb end);
        if pit then ec := ec || jsonb_build_object('soul_pity|' || p_kind || q, coalesce((ec ->> ('soul_pity|' || p_kind || q))::integer, 0) + 1); end if;
        ec := ec || jsonb_build_object('soul_got|q' || q, coalesce((ec ->> ('soul_got|q' || q))::integer, 0) + 1);
        if q >= 3 then -- 紫色以上：世界廣播（紅色由用戶端顯示成傳說廣播）
            b2 := public._tf_bc(uid, 'ss:' || uid || ':' || p_key || ':' || i, jsonb_build_object('k', 'tc_' || f, 'q', q, 'src', 'sum', 'kind', p_kind));
            bc := coalesce(b2, bc);
        end if;
    end loop;
    if tst then
        cur := case when cur = 'gold' then 'tgold' else 'tdia' end;
        update public.soul_tdia t set g = t.g - case when cur = 'tgold' then cost else 0 end, n = t.n - case when cur = 'tdia' then cost else 0 end,
            sn = t.sn - case when p_kind = 'n' then suse - sbag else 0 end, sh = t.sh - case when p_kind = 'h' then suse - sbag else 0 end where t.user_id = uid;
        bal := td;
    else
        d := d || jsonb_build_object(cur, bal - cost);
    end if;
    if sbag > 0 then
        tk := public._bag_take(d, skey, sbag);
        if (tk ->> 'n')::integer <> sbag then raise exception 'soul scroll take: % of %', tk ->> 'n', sbag using errcode = '22023'; end if; -- 不該發生（同一個交易裡才數過）：整筆退回
        d := tk -> 'd';
    end if;
    if pc is not null then perform public._soul_pity_put(uid, pn0, pn); end if;
    if suse > 0 then ec := ec || jsonb_build_object('soul_ssc|' || p_kind, suse); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; -- 用測試錢包時存檔內容不變，版本照樣前進（其他分頁同時送出的請求會被擋下）
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role, sc) values (uid, p_key, p_kind, p_n, cur, cost, res, coalesce(public._client() ->> 'ch', 'prod'), p.role, suse);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_summon', uid, jsonb_build_object('kind', p_kind, 'n', p_n, 'cur', cur, 'cost', cost, 'sc', suse, 'left', bal - cost, 'res', res, 'key', p_key, 'rev', rv + 1));
    perform public._econ(uid, ec || jsonb_build_object(cur || '_out:soul_sum', cost, 'soul_sum|' || p_kind, p_n));
    return jsonb_build_object('ok', true, 'kind', p_kind, 'n', p_n, 'res', res, 'cur', cur, 'cost', cost, 'sc', suse, 'rev', rv + 1, 'data', d,
        'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'bc', bc, 'pv', public._soul_pity_v(uid, p.role));
end $$;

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
    pc   jsonb;
    pn0  jsonb := '{}'::jsonb;
    pnn  integer;          -- 這一階的保底次數（沒有＝null）
    pcn  integer := 0;     -- 目前連續沒有晉升的次數
    pit  boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    fz := c -> 'tf' -> 'fuse';
    if p_souls is null or jsonb_typeof(p_souls) <> 'object' or jsonb_typeof(fz) is distinct from 'object' or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> 'f' or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'pv', public._soul_pity_v(uid, p.role));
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
    pc := public._soul_pity_c(p.role);
    if pc is not null then
        pnn := (pc -> 'pityc' -> 'f' ->> q)::integer; pn0 := public._soul_pity_n(uid); pcn := coalesce((pn0 ->> ('f' || q))::integer, 0);
        if not up and pnn > 0 and pcn + 1 >= pnn then up := true; pit := true; end if; -- 融合保底：這一階連續沒有晉升到第 N 次必定晉升
    end if;
    q2 := q + case when up then 1 else 0 end;
    got := public._soul_pick(uid, q2, pit);
    if got is null then -- 下一個品質還沒有任何魂魄：照同品質給
        up := false; q2 := q; pit := false;
        select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    end if;
    if got is null then raise exception 'soul pool empty: q%', q2 using errcode = '22023'; end if;
    nw := public._soul_give(uid, got, null, null);
    if pnn > 0 then perform public._soul_pity_put(uid, pn0, pn0 || jsonb_build_object('f' || q, case when up then 0 else pcn + 1 end)); end if;
    if tst then update public.soul_tdia t set g = t.g - fee where t.user_id = uid; else d := d || jsonb_build_object('gold', gold - fee); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            values (uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, tot, 'tc_' || got, up, fee, nw, jsonb_build_object('use', p_souls, 'key', p_key));
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object(case when tst then 'tgold_out:tf_fuse' else 'gold_out:tf_fuse' end, fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end) || case when pit then jsonb_build_object('soul_pity|f' || q, 1) else '{}'::jsonb end);
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key, jsonb_build_object('k', 'tc_' || got, 'q', q2, 'src', 'fuse')); end if;
    res := jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw) || case when pit then jsonb_build_object('pity', true) else '{}'::jsonb end;
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, case when tst then 'tgold' else 'gold' end, fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, jsonb_build_object('use', p_souls, 'got', got, 'q', q2, 'up', up, 'new', nw, 'fee', fee, 'key', p_key, 'rev', rv + 1));
    -- 監控（只記錄）：一小時內融合超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'bc', bc, 'pv', public._soul_pity_v(uid, p.role));
end $$;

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
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'kind', 'f', 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'pv', public._soul_pity_v(uid, p.role));
    end if;
    return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'sc', op.sc, 'pv', public._soul_pity_v(uid, p.role), 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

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
    kn  constant integer := 300; -- 測試用招魂卷軸：補到剛好能把每一個招魂保底走完一次的數量
    kh  constant integer := 400;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tf_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        for i in 1 .. (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1] loop perform public._soul_give(uid, f.k, 'kit', null); end loop;
    end loop;
    update public.saves set rev = rv + 1, updated_at = now() where user_id = uid; -- 存檔內容不變（版本前進，讓其他分頁重新讀取）
    insert into public.soul_tdia as t (user_id, n, g, sc) values (uid, kd, kg, ks) on conflict (user_id) do update set n = greatest(t.n, kd), g = greatest(t.g, kg), sc = greatest(t.sc, ks);
    if public._soul_pity_c(p.role) is not null then update public.soul_tdia t set sn = greatest(t.sn, kn), sh = greatest(t.sh, kh) where t.user_id = uid; end if;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, jsonb_build_object('tdia', kd, 'tgold', kg, 'tsc', ks));
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

create or replace function public._bl_keep(p_uid uuid, p_new jsonb, p_old jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c     jsonb := public._cfg();
    d     jsonb := p_new;
    k     text;
    n0    integer;
    n1    integer;
    r     jsonb;
    fixed boolean := false;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest', 'sscn', 'ssch'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(d) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        r := public._bag_add(d, k, n0 - n1, coalesce(c, '{}'::jsonb) || jsonb_build_object('stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, case k when 'shard' then 999 else 99 end)));
        d := r -> 'd'; fixed := true;
    end loop;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

create or replace function public._bl_owe(p_uid uuid, p_new jsonb, p_old jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text;
    n0 integer;
    n1 integer;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(p_new) <> 'object' then return; end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest', 'sscn', 'ssch'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7', 'wbchest') then '奧蘭德營運團隊' when k in ('sscn', 'ssch') then '招魂師莫迪恩' else '鐵匠葛倫' end,
                case when k in ('sscn', 'ssch') then '代為保管的招魂卷軸' when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' when k = 'wbchest' then '血月古龍狩獵寶箱（代為保管）' else '代為保管的強化材料' end,
                case when k in ('sscn', 'ssch') then '背包放不下的招魂卷軸先替你保管在這裡，記得領取。' when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' when k = 'wbchest' then '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;

create or replace function public.gm_mail_send(p_target text, p_user uuid, p_sender text, p_title text, p_body text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    its   jsonb;
    snd   text := btrim(coalesce(p_sender, ''));
    ttl   text := btrim(coalesce(p_title, ''));
    bdy   text := btrim(coalesce(p_body, ''));
    tname text;
    b     bigint;
    n     integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_target not in ('one', 'all') then raise exception 'bad target' using errcode = '22023'; end if;
    if snd = '' then snd := '奧蘭德營運團隊'; end if;
    if char_length(snd) > 20 then raise exception 'sender too long' using errcode = '22023'; end if;
    if char_length(ttl) not between 1 and 40 then raise exception 'bad title' using errcode = '22023'; end if;
    if char_length(bdy) > 1000 then raise exception 'body too long' using errcode = '22023'; end if;
    its := public._mail_items(p_items, public._cfg());
    -- v1.13.0：只存在測試設定（loot_beta）、正式設定還沒有的裝備＝Beta 測試資產，只能寄給單一測試帳號或 GM（不會流到一般玩家）
    if exists (select 1 from jsonb_array_elements(its) t(x) where (public._cfg() -> 'items') ? (t.x ->> 'k') and not coalesce((select g.v -> 'items' from public.game_config g where g.k = 'loot'), '{}'::jsonb) ? (t.x ->> 'k'))
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'beta items locked' using errcode = '22023';
    end if;
    -- v1.9.0：破碎精華、祝福強化石只有在玩家資產開放（bless.on.prod）時才能寄；只開放測試帳號（tester）時只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('shard', 'bstone')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'off'
           or (coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'tester'
               and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm')))) then
            raise exception 'bless items locked' using errcode = '22023';
        end if;
    end if;
    -- 冒險者月卡（自動狩獵）：兩站都沒開放時不能寄；還沒對正式站所有玩家開放（hunt.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('mcard', 'mcard7')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') <> 'all'
           and ((coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') = 'off' and coalesce((select g.v -> 'on' ->> 'beta' from public.game_config g where g.k = 'hunt'), 'off') = 'off')
               or p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
            raise exception 'mcard locked' using errcode = '22023';
        end if;
    end if;
    -- 招魂卷軸（2026-12-24）：正式站的保底與招魂卷軸還沒對所有玩家開放（tf.pity.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('sscn', 'ssch'))
       and coalesce((select g.v -> 'pity' ->> 'prod' from public.game_config g where g.k = 'tf'), 'off') <> 'all'
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'soul scroll locked' using errcode = '22023';
    end if;
    -- 血月古龍狩獵寶箱（2026-12-21）：正式站還沒對所有玩家開放開箱（wb.chest.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' = 'wbchest')
       and public._wb_chest_mode('prod') <> 'all' and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'wbchest locked' using errcode = '22023';
    end if;
    if p_target = 'one' then
        select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_user;
        if not found then raise exception 'no such player' using errcode = '22023'; end if;
    end if;
    insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items)
        values (uid, snd, p_target, case when p_target = 'one' then p_user end, tname, ttl, bdy, its) returning id into b;
    insert into public.mails (batch_id, user_id, to_name, sender, title, body, items)
        select b, p.id, coalesce(p.name, s.data ->> 'name'), snd, ttl, bdy, its
        from public.profiles p left join public.saves s on s.user_id = p.id
        where p_target = 'all' or p.id = p_user;
    get diagnostics n = row_count;
    update public.mail_batches set recipients = n where id = b;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_send', case when p_target = 'one' then p_user end,
        jsonb_build_object('batch', b, 'target', p_target, 'n', n, 'title', ttl, 'items', its));
    return jsonb_build_object('ok', true, 'batch', b, 'n', n);
end $$;

-- 既有玩家的保底進度補算（只補 Beta 這一站；只補進度、不補發魂魄；正式站在開放時另外執行）
select public._soul_pity_backfill('beta', false) as backfill;
commit;
select (select v -> 'pity' from public.game_config where k = 'tf') as pity, (select v -> 'pityc' from public.game_config where k = 'tf') as pityc, (select count(*) from public.soul_pity) as pity_rows,
    (select v -> 'items' ? 'sscn' from public.game_config where k = 'loot') as loot_items, has_function_privilege('authenticated', 'public._soul_pity_backfill(text, boolean)', 'execute') as leak;
