-- OLDLAND Survivors 資料庫還原：把招魂第三輪的函式還原成 47f15cd 的版本。由 tools/gen-patch-soul3.mjs 產生，請勿手動修改。可重複執行。
-- soul_tdia 的 g／sc 欄位與已經搬到測試錢包的招魂幡保留（還原後不再使用）。
begin;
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
        'spend', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'ops', x.ops, 'pulls', x.pulls, 'gold', x.gold, 'dia', x.dia, 'tdia', x.tdia) order by x.env, x.kind, x.role)
            from (select coalesce(o.env, 'prod') as env, coalesce(o.role, 'player') as role, o.kind, count(*) as ops, sum(o.n) as pulls,
                         coalesce(sum(o.cost) filter (where o.cur = 'gold'), 0) as gold, coalesce(sum(o.cost) filter (where o.cur = 'dia'), 0) as dia,
                         coalesce(sum(o.cost) filter (where o.cur = 'tdia'), 0) as tdia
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
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid));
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
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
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
    d := d || jsonb_build_object('gold', gold - fee);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            values (uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, tot, 'tc_' || got, up, fee, nw, jsonb_build_object('use', p_souls, 'key', p_key));
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object('gold_out:tf_fuse', fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end));
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key, jsonb_build_object('k', 'tc_' || got, 'q', q2, 'src', 'fuse')); end if;
    res := jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw);
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, 'gold', fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, jsonb_build_object('use', p_souls, 'got', got, 'q', q2, 'up', up, 'new', nw, 'fee', fee, 'key', p_key, 'rev', rv + 1));
    -- 監控（只記錄）：一小時內融合超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'bc', bc);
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
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'kind', 'f', 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid));
    end if;
    return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid));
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
            'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid));
    end if;
    cur := sm ->> 'cur';
    cost := case when p_n = 1 then (sm ->> 'cost')::numeric when p_n = 10 then (sm ->> 'n10')::numeric end;
    if cur is null or cur not in ('gold', 'dia') or cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 設定漏填 = 不能招魂
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bal := case when jsonb_typeof(d -> cur) = 'number' then (d ->> cur)::numeric else 0 end;
    if cur = 'dia' then -- 測試鑽石夠付就用測試鑽石（存檔那一列已經鎖住，同一個帳號不會並行扣款）
        td := public._soul_tdia(uid);
        tst := td >= cost;
    end if;
    if not tst and bal < cost then return jsonb_build_object('ok', false, 'reason', cur); end if; -- 金幣／鑽石不夠：什麼都不扣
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
        cur := 'tdia';
        update public.soul_tdia t set n = t.n - cost where t.user_id = uid;
        bal := td;
    else
        d := d || jsonb_build_object(cur, bal - cost);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; -- 用測試鑽石時存檔內容不變，版本照樣前進（其他分頁同時送出的請求會被擋下）
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, p_kind, p_n, cur, cost, res, coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_summon', uid, jsonb_build_object('kind', p_kind, 'n', p_n, 'cur', cur, 'cost', cost, 'left', bal - cost, 'res', res, 'key', p_key, 'rev', rv + 1));
    perform public._econ(uid, ec || jsonb_build_object(cur || '_out:soul_sum', cost, 'soul_sum|' || p_kind, p_n));
    return jsonb_build_object('ok', true, 'kind', p_kind, 'n', p_n, 'res', res, 'cur', cur, 'cost', cost, 'rev', rv + 1, 'data', d,
        'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'bc', bc);
end $$;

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
    res := public._bag_add(d, c -> 'tf' ->> 'scroll', 20, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        for i in 1 .. (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1] loop perform public._soul_give(uid, f.k, 'kit', null); end loop;
    end loop;
    d := (res -> 'd') || jsonb_build_object('bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.soul_tdia as t (user_id, n) values (uid, kd) on conflict (user_id) do update set n = greatest(t.n, kd);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, jsonb_build_object('tdia', kd));
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid));
end $$;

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

create or replace function public.tf_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._tf_on(p.role) then return jsonb_build_object('ok', true, 'on', false, 'un', '[]'::jsonb, 'bank', '{}'::jsonb); end if;
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

drop function if exists public._soul_tw(uuid);
commit;
