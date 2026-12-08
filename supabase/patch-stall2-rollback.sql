-- OLDLAND Survivors：擺攤第二版退回第一版。由 tools/gen-patch-stall2.mjs 產生，請勿手動修改。可重複執行。
-- 先把營業中的 GM 供應攤收掉（剩下的庫存作廢、不給任何人），再把函式與位置規則換回第一版。玩家攤位繼續營業。
-- 保留：stalls.kind／map、stall_items.n／qty／sold_n、stall_sales 與所有紀錄（GM 追蹤與稽核用）；_season_reset 維持新版（會一併清掉 stall_sales）。
begin;
do $$
declare r record;
begin
    if to_regclass('public.stall_sales') is not null then
        for r in select t.id from public.stalls t where t.closed_at is null and t.kind = 'gm' order by t.id loop perform public._stall_shut(r.id, 'gm', null); end loop;
    end if;
end $$;
create or replace function public.gm_assets(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    pf public.profiles;
    sv public.saves;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into pf from public.profiles where id = p_user;
    if not found then raise exception 'no such player' using errcode = '22023'; end if;
    select * into sv from public.saves where user_id = p_user;
    return jsonb_build_object('id', pf.id, 'name', coalesce(pf.name, sv.data ->> 'name'), 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(p_user), 'created', pf.created_at, 'seen', pf.last_seen,
        'rev', sv.rev, 'upd', sv.updated_at, 'gold', coalesce(sv.data -> 'gold', '0'::jsonb), 'dia', coalesce(sv.data -> 'dia', '0'::jsonb), 'wins', sv.data -> 'wins',
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, c -> 'job')) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items, 'kind', m.kind, 'exp', m.expires_at) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb),
        -- 擺攤：這位玩家攤位上由伺服器保管中的商品
        'stall', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'stall', i.stall_id, 'env', i.env, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'at', i.at) order by i.id)
            from public.stall_items i where i.seller = p_user and i.state = 'on'), '[]'::jsonb),
        -- v1.4.0：回溯沙漏（全職業 JOB 重置）的紀錄
        'resets', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'd', a.detail) order by a.id desc) from public.audit_log a where a.action = 'job_reset' and a.target = p_user), '[]'::jsonb));
end $$;

create or replace function public._stall_spot(p_x integer, p_y integer, p_s jsonb) returns text
language plpgsql immutable set search_path = '' as $$
declare
    a   jsonb := p_s -> 'area';
    w   numeric := coalesce((p_s ->> 'road_w')::numeric, 66);
    ln  jsonb;
    i   integer;
    x1  numeric; y1 numeric; x2 numeric; y2 numeric; t numeric; l2 numeric;
begin
    if p_x is null or p_y is null then return 'area'; end if;
    if jsonb_typeof(a) = 'array' and (p_x < (a ->> 0)::numeric or p_y < (a ->> 1)::numeric or p_x > (a ->> 2)::numeric or p_y > (a ->> 3)::numeric) then return 'area'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'no') = 'array' then p_s -> 'no' else '[]'::jsonb end) n(c)
               where sqrt(power(p_x - (n.c ->> 0)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) * 1.6, 2)) < (n.c ->> 2)::numeric) then return 'blocked'; end if;
    if exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_s -> 'ell') = 'array' then p_s -> 'ell' else '[]'::jsonb end) n(c)
               where power((p_x - (n.c ->> 0)::numeric) / (n.c ->> 2)::numeric, 2) + power((p_y - (n.c ->> 1)::numeric) / (n.c ->> 3)::numeric, 2) < 1) then return 'road'; end if;
    for ln in select n.c from jsonb_array_elements(case when jsonb_typeof(p_s -> 'road') = 'array' then p_s -> 'road' else '[]'::jsonb end) n(c) loop
        for i in 0 .. jsonb_array_length(ln) - 2 loop
            x1 := (ln -> i ->> 0)::numeric; y1 := (ln -> i ->> 1)::numeric; x2 := (ln -> (i + 1) ->> 0)::numeric; y2 := (ln -> (i + 1) ->> 1)::numeric;
            l2 := power(x2 - x1, 2) + power(y2 - y1, 2);
            t := case when l2 = 0 then 0 else greatest(0, least(1, ((p_x - x1) * (x2 - x1) + (p_y - y1) * (y2 - y1)) / l2)) end;
            if sqrt(power(p_x - (x1 + t * (x2 - x1)), 2) + power(p_y - (y1 + t * (y2 - y1)), 2)) < w then return 'road'; end if;
        end loop;
    end loop;
    return null;
end $$;

create or replace function public._stall_shut(p_id bigint, p_why text, p_actor uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    st  public.stalls;
    its jsonb;
    n   integer;
    mid bigint;
begin
    select * into st from public.stalls where id = p_id for update;
    if not found or st.closed_at is not null then return jsonb_build_object('n', 0, 'done', true); end if;
    with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, u, e)
        select coalesce(jsonb_agg(jsonb_build_object('k', up.k, 'n', 1, 'u', up.u) || case when up.e > 0 then jsonb_build_object('e', up.e) else '{}'::jsonb end order by up.id), '[]'::jsonb) into its from up;
    n := jsonb_array_length(its);
    if n > 0 then
        insert into public.mails (user_id, to_name, sender, title, body, items, kind)
            select st.user_id, (select coalesce(p.name, s.data ->> 'name') from public.profiles p left join public.saves s on s.user_id = p.id where p.id = st.user_id),
                '奧蘭德市集', '攤位商品返還',
                '你的攤位「' || st.name || '」' || case p_why when 'expire' then '營業時間已經結束' when 'gm' then '已由營運團隊收攤' else '已經收攤' end
                || E'。\n還沒賣出的 ' || n || E' 件商品隨這封信寄回，強化等級與能力都和上架時相同。\n\n這些是你原本的資產，沒有領取期限；背包放不下時，放得下的先領，其餘繼續留在信裡。',
                its, 'stall'
            returning id into mid;
        update public.stall_items set mail_id = mid where stall_id = p_id and state = 'back';
        perform public._alog(st.user_id, (select jsonb_agg(jsonb_build_object('ev', 'stall_back', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', coalesce(t.x -> 'e', '0'::jsonb), 'ref', jsonb_build_object('stall', p_id, 'mail', mid, 'why', p_why))) from jsonb_array_elements(its) t(x)));
    end if;
    update public.stalls set closed_at = now(), close_why = p_why, back_mail = mid, left_n = 0 where id = p_id;
    insert into public.audit_log (actor, action, target, detail) values (p_actor, 'stall_close', st.user_id, jsonb_build_object('stall', p_id, 'why', p_why, 'back', its, 'mail', mid));
    perform public._econ(st.user_id, jsonb_build_object('stall_close|' || p_why, 1, 'stall_back_n', n));
    return jsonb_build_object('n', n, 'mail', mid);
end $$;

create or replace function public.stall_list(p_cfg boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    p   public.profiles;
    ch  text := public._client() ->> 'ch';
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._stall_on(p.role, s) then return jsonb_build_object('ok', true, 'on', false, 'rows', '[]'::jsonb); end if;
    perform public._stall_sweep(uid, 1);
    perform public._stall_sweep(null, 2);
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from now()) * 1000)::bigint,
        'rows', coalesce((select jsonb_agg(jsonb_build_array(t.id, t.x, t.y, t.tint, t.name, case when t.user_id = uid then 1 else 0 end, floor(extract(epoch from t.expires_at))::bigint, t.left_n) order by t.y, t.id)
            from public.stalls t where t.env = ch and t.closed_at is null and t.expires_at > now()), '[]'::jsonb))
        || case when coalesce(p_cfg, false) then jsonb_build_object('cfg', s - 'on' - 'env' - 'hi_min' - 'hi_x') else '{}'::jsonb end;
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if char_length(nm) not between coalesce((s ->> 'name_min')::integer, 2) and coalesce((s ->> 'name_max')::integer, 12) or nm ~ '[[:cntrl:]<>&"\\]' then return jsonb_build_object('ok', false, 'reason', 'name'); end if;
    if exists (select 1 from public.banned_words b where position(b.word in lower(nm)) > 0) then return jsonb_build_object('ok', false, 'reason', 'name_bad'); end if;
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and coalesce((s ->> 'max')::integer, 8) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    why := public._stall_spot(p_x, p_y, s);
    if why is not null then return jsonb_build_object('ok', false, 'reason', 'spot', 'why', why); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._stall_sweep(uid, 1); -- 自己上一個到期的攤位先收掉
    if exists (select 1 from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null) then return jsonb_build_object('ok', false, 'reason', 'have'); end if;
    perform pg_advisory_xact_lock(hashtext('ol_stall_' || ch)); -- 同一個站的開張排隊：兩個人同時搶同一塊空地只有一個成功
    if exists (select 1 from public.stalls t where t.env = ch and t.closed_at is null and t.expires_at > now()
               and sqrt(power(t.x - p_x, 2) + power((t.y - p_y) * 1.6, 2)) < coalesce((s ->> 'gap')::numeric, 112)) then return jsonb_build_object('ok', false, 'reason', 'near'); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < rent then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'u') is distinct from 'number' or (e ->> 'u') !~ '^[0-9]{1,9}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 負數、小數都不收
        u := (e ->> 'u')::integer; pr := (e ->> 'price')::numeric;
        if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if; -- 零與超過上限的價格不收
        if u = any(seen) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        seen := seen || u;
        idx := null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1; -- 只找背包：穿在身上、放在倉庫的不能直接上架
        if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        k := v ->> 'k';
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

create or replace function public.stall_view(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    s    jsonb := public._stall_cfg();
    ch   text := public._client() ->> 'ch';
    p    public.profiles;
    st   public.stalls;
    mine boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into st from public.stalls where id = p_id;
    if not found or st.env <> ch then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if st.closed_at is not null or st.expires_at <= now() then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
    mine := st.user_id = uid;
    return jsonb_build_object('ok', true, 'id', st.id, 'name', st.name, 'owner', st.owner, 'mine', mine, 'tint', st.tint, 'rent', st.rent,
        'exp', floor(extract(epoch from st.expires_at))::bigint, 'now', floor(extract(epoch from now()) * 1000)::bigint, 'fee', coalesce((s ->> 'fee')::numeric, 5),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'k', i.k, 'e', i.e, 'price', i.price, 'st', i.state)
                || case when mine and i.state = 'sold' then jsonb_build_object('net', i.net, 'at', i.sold_at) else '{}'::jsonb end order by i.id)
            from public.stall_items i where i.stall_id = st.id), '[]'::jsonb));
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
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
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < it.price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
    -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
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

create or replace function public.stall_close() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    ch  text := public._client() ->> 'ch';
    p   public.profiles;
    sid bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select t.id into sid from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null for update;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    return jsonb_build_object('ok', true) || public._stall_shut(sid, 'owner', uid);
end $$;

create or replace function public.gm_stalls(p_user uuid default null, p_env text default 'all', p_limit integer default 60, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('cfg', public._stall_cfg() - 'no' - 'road' - 'ell' - 'area',
        'open', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select t.id, jsonb_build_object('id', t.id, 'env', t.env, 'user', t.user_id, 'owner', coalesce(p.name, t.owner), 'name', t.name, 'x', t.x, 'y', t.y, 'left', t.left_n,
                'at', t.opened_at, 'exp', t.expires_at, 'late', t.expires_at <= now()) as j
            from public.stalls t left join public.profiles p on p.id = t.user_id
            where t.closed_at is null and (p_user is null or t.user_id = p_user) and (coalesce(p_env, 'all') = 'all' or t.env = p_env) order by t.id desc limit 200) x), '[]'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.ord desc, x.id desc) from (
            select i.id, coalesce(i.sold_at, i.at) as ord, jsonb_build_object('id', i.id, 'stall', i.stall_id, 'sname', t.name, 'env', i.env, 'st', i.state, 'k', i.k, 'e', i.e, 'q', i.q, 'u', i.u, 'bu', i.buyer_u,
                'price', i.price, 'fee', i.fee, 'net', i.net, 'at', i.at, 'sold', i.sold_at, 'why', t.close_why,
                'seller', i.seller, 'sn', coalesce(ps.name, t.owner), 'buyer', i.buyer, 'bn', pb.name, 'mail', i.mail_id,
                'claimed', (select m.claimed_at from public.mails m where m.id = i.mail_id),
                'flag', exists (select 1 from public.asset_flags f where f.kind in ('stall_price', 'stall_cheap') and f.dkey = 'i' || i.id)) as j
            from public.stall_items i join public.stalls t on t.id = i.stall_id left join public.profiles ps on ps.id = i.seller left join public.profiles pb on pb.id = i.buyer
            where (p_user is null or i.seller = p_user or i.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or i.env = p_env)
            order by coalesce(i.sold_at, i.at) desc, i.id desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb),
        'sum', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price), 0), 'fee', coalesce(sum(i.fee), 0), 'max', coalesce(max(i.price), 0))
            from public.stall_items i where i.state = 'sold' and i.sold_at > now() - interval '7 days' and (p_user is null or i.seller = p_user or i.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or i.env = p_env)));
end $$;

drop function if exists public.gm_stall_open(text, text, integer, integer, integer, numeric, jsonb);
drop function if exists public._stall_near(integer, integer, text, jsonb);
drop index if exists public.stalls_one_player;
create unique index if not exists stalls_one on public.stalls (user_id, env) where closed_at is null;
update public.game_config set v = (v - 'geo' - 'gx' - 'gy' - 'sv' - 'box' - 'rg' - 'road_pts' - 'gm_max' - 'gm_qty' - 'gm_hours' - 'no' - 'road' - 'road_w' - 'gap' - 'ell' - 'area') || '{"gap":112,"area":[70,120,1740,1320],"no":[[262,190,138],[1690,215,118],[1060,415,66],[900,432,62],[170,900,122],[1590,540,102],[560,480,92],[1300,900,76],[700,175,116],[1240,175,108],[1050,1080,116],[1440,1110,108],[810,1205,116],[480,110,62],[930,120,80],[1460,130,80],[70,420,80],[60,700,62],[80,1200,80],[240,1310,62],[620,1330,80],[910,1300,62],[1230,1330,90],[1560,1330,62],[1740,1250,80],[1750,1040,64],[1770,700,62],[1770,420,62],[1260,520,64],[1380,560,62],[470,400,64],[900,980,62],[380,620,62],[640,960,64],[832,522,56],[1068,522,56],[548,300,56],[1450,280,56],[250,660,56],[1440,820,56],[330,1150,56],[960,1112,56],[1108,706,120],[1632,308,120],[306,300,120],[632,516,120],[1236,318,120],[792,706,120],[425,1232,170],[1060,432,120],[900,436,110],[950,750,150],[425,1160,120]],"ell":[[950,588,300,150]],"road_w":66,"road":[[[288,188],[500,250],[700,312],[750,412],[800,475]],[[1725,219],[1500,288],[1475,362],[1312,425],[1162,475]],[[0,538],[175,600],[250,700],[500,712],[700,662]],[[1200,675],[1500,775],[1810,862]],[[875,738],[700,812],[500,900],[388,1038],[438,1357]]]}'::jsonb where k = 'stall';
commit;
