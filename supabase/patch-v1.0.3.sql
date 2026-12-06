-- OLDLAND Survivors v1.0.3 資料庫更新（倉庫、裝備商店、新掉落池）。由 tools/gen-patch-103.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會動到任何存檔內容：
--   只新增／更新函式、game_config 'loot'（正式設定，掉落表不變）與 'loot_beta'（新掉落池，只有測試玩家／GM 使用），
--   並把存檔裡已有的通關紀錄補進 run_firsts（解鎖檢查用，不發獎勵）。新功能預設只對測試玩家／GM 開放。
begin;
create or replace function public.save_put(p_data jsonb, p_rev integer, p_force boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    d   jsonb;
    g   jsonb;
    is_strict boolean;
    force  boolean := coalesce(p_force, false);
    diafix boolean := false;
    ep     integer;
    jg     jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    -- 資料世代（見檔案後段「資料重置」）：存檔上的 ep 不是目前的世代 = 重置前的舊存檔（舊分頁、舊版用戶端、本機快取、訪客存檔），一律拒收。
    -- _epoch(true) 會鎖住世代設定那一列，和重置互斥：重置進行中送來的存檔會等重置完成，再用新的世代判斷。
    ep := public._epoch(true);
    if p_data is null or jsonb_typeof(p_data) <> 'object' or coalesce(case when jsonb_typeof(p_data -> 'ep') = 'number' then (p_data ->> 'ep')::integer end, 1) <> ep then
        return jsonb_build_object('ok', false, 'epoch', true, 'ep', ep);
    end if;
    -- 嚴格模式（見「副本掉落・討伐獎勵・結算」）：裝備、強化石、金幣不能由用戶端憑空增加
    is_strict := coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false);
    if p_data is null or jsonb_typeof(p_data) <> 'object' then raise exception 'bad save' using errcode = '22023'; end if;
    if octet_length(p_data::text) > 131072 then raise exception 'save too large' using errcode = '22023'; end if;
    if jsonb_typeof(p_data -> 'gold') is distinct from 'number' or (p_data ->> 'gold')::numeric < 0 or (p_data ->> 'gold')::numeric > 1e12 then
        raise exception 'bad save' using errcode = '22023';
    end if;
    d := (p_data - 'tester' - 'role' - 'migrated') || jsonb_build_object('ep', ep);   -- 權限只看 profiles.role
    if p.name is not null then d := jsonb_set(d, '{name}', to_jsonb(p.name)); end if; -- 名稱只能透過 claim_name 改

    select * into s from public.saves where user_id = uid for update;
    if not found then
        if is_strict then -- 嚴格模式：第一份存檔一律是新角色（訪客存檔、改過的本機存檔都不能帶進帳號）
            d := public._fresh_save(d);
            insert into public.saves (user_id, data, rev) values (uid, d, 1);
            return jsonb_build_object('ok', true, 'rev', 1, 'fresh', true, 'data', d);
        end if;
        insert into public.saves (user_id, data, rev) values (uid, public._enh_clamp(d - 'dia' - 'wh', '{}'::jsonb), 1); -- 鑽石只能由伺服器發放；倉庫只能由 wh_move 存取
        return jsonb_build_object('ok', true, 'rev', 1);
    end if;
    if force and is_strict then force := false; end if; -- 嚴格模式不能「用這台裝置的進度覆蓋雲端」（會略過檢查）；照一般存檔處理（版本不符就回傳雲端的進度）
    if s.rev <> p_rev and not force then
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    if is_strict and not force then
        g := public._save_guard(d, s.data);
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false)));
            update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
            return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d);
        end if;
    end if;
    if force then
        update public.profiles set force_used = true where id = uid;
        perform public._backup_save(uid, 'overwrite');
    elsif not exists (select 1 from public.save_backups where user_id = uid and created_at > now() - interval '20 hours') then
        perform public._backup_save(uid, 'daily');
    end if;
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

create or replace function public._inv_all(p_d jsonb) returns setof jsonb
language sql immutable set search_path = '' as $$
    select t.x from public._inv(p_d) t(x)
    union all
    select w.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'wh') = 'array' then p_d -> 'wh' else '[]'::jsonb end) w(x) where jsonb_typeof(w.x) = 'object' and w.x ? 'k'
$$;

create or replace function public._qlock() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._cfg();
    qm  integer := coalesce((c ->> 'qmax')::integer, 5);
    n   integer := 0;
    s   record;
begin
    if c is null then return 0; end if;
    for s in select sv.user_id, sv.data from public.saves sv
        where exists (select 1 from public._inv_all(sv.data) t(x) where coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm) for update loop
        perform public._backup_save(s.user_id, 'qlock');
        update public.saves sv set rev = sv.rev + 1, updated_at = now(), data = sv.data || jsonb_build_object(
            'gold', (case when jsonb_typeof(sv.data -> 'gold') = 'number' then (sv.data ->> 'gold')::numeric else 0 end) + (
                select coalesce(sum(coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'sell')::numeric, 0)), 0) from public._inv_all(sv.data) t(x)
                where coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm),
            'bag', (select coalesce(jsonb_agg(case when jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm then 'null'::jsonb else t.x end order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'bag') = 'array' then sv.data -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)),
            'eq', (select coalesce(jsonb_object_agg(t.kk, case when jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm then 'null'::jsonb else t.x end), '{}'::jsonb)
                    from jsonb_each(case when jsonb_typeof(sv.data -> 'eq') = 'object' then sv.data -> 'eq' else '{}'::jsonb end) t(kk, x)),
            'box', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'box') = 'array' then sv.data -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
                    where not (jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm)),
            'wh', (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(sv.data -> 'wh') = 'array' then sv.data -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
                    where not (jsonb_typeof(t.x) = 'object' and coalesce((c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer, 0) > qm)))
            where sv.user_id = s.user_id;
        n := n + 1;
    end loop;
    return n;
end $$;

revoke execute on function public._inv_all(jsonb) from public, anon, authenticated;
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    insert into public.profiles (id, role)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid), 'player')
        on conflict (id) do nothing;
    update public.profiles set last_seen = now() where id = uid returning * into p;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
end $$;

create or replace function public._firsts_backfill() returns integer
language sql security definer set search_path = '' as $$
    with x as (
        insert into public.run_firsts (user_id, dungeon, diff)
        select s.user_id, split_part(e.key, '@', 1), coalesce(nullif(split_part(e.key, '@', 2), ''), '0')::smallint
        from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'dg') = 'object' then s.data -> 'dg' else '{}'::jsonb end) e
        where jsonb_typeof(e.value) = 'object' and coalesce(e.value ->> 'clear', '') ~ '^[0-9]*[1-9][0-9]*(\.[0-9]+)?$'
          and e.key ~ '^[a-z_]+(@[0-9])?$'
        on conflict do nothing returning 1)
    select count(*)::integer from x
$$;

revoke execute on function public._firsts_backfill() from public, anon, authenticated;
create or replace function public._cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(
        (select b.v from public.game_config b where b.k = 'loot_beta'
            and exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm'))),
        (select g.v from public.game_config g where g.k = 'loot'))
$$;

create or replace function public._gear_pick(p_pool jsonb, p_all jsonb, p_pq jsonb, p_cfg jsonb, p_cls text) returns text
language plpgsql volatile set search_path = '' as $$
declare
    its  jsonb := p_cfg -> 'items';
    q    integer := -1;
    r    numeric := random() * 100;
    p    numeric;
    i    integer;
    cand jsonb;
begin
    for i in 0 .. jsonb_array_length(p_pq) - 1 loop
        p := coalesce((p_pq ->> i)::numeric, 0);
        if r < p then q := i; exit; end if;
        r := r - p;
    end loop;
    if q < 0 then return null; end if;
    select jsonb_agg(t.x order by t.i) into cand from jsonb_array_elements(p_pool) with ordinality t(x, i)
        where coalesce((its -> (t.x ->> 0) ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x ->> 0, p_cls, p_cfg));
    -- nofb（v1.0.3 起）：有色裝備只從這個來源的掉落池抽，池裡沒有就不掉（王專屬裝備不會從精英身上掉出來）；白裝仍從整個副本的白裝抽
    if cand is null and q > 0 and coalesce((p_cfg ->> 'nofb')::boolean, false) then return null; end if;
    if cand is null then
        select jsonb_agg(jsonb_build_array(t.x, 1) order by t.i) into cand from jsonb_array_elements_text(coalesce(p_all, '[]'::jsonb)) with ordinality t(x, i)
            where coalesce((its -> t.x ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x, p_cls, p_cfg));
    end if;
    if cand is null then return null; end if;
    return cand -> public._loot_pick(cand, 1, '[]'::jsonb, '{}'::jsonb) ->> 0;
end $$;

create or replace function public._board_make(p_dg jsonb, p_diff integer, p_cls text, p_cfg jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
    bd    jsonb := p_dg -> 'board' -> least(greatest(p_diff, 0), jsonb_array_length(p_dg -> 'board') - 1);
    its   jsonb := p_cfg -> 'items';
    qm    integer := coalesce((p_cfg ->> 'qmax')::integer, 5);
    cells jsonb := '[]'::jsonb;
    mis   jsonb := '[]'::jsonb;
    g     jsonb;
    cand  jsonb;
    q     integer;
    n     integer;
    i     integer;
    j     integer := 0;
    used  numeric := 0;
    tw    numeric := 0;
    e     jsonb;
begin
    for g in select t.x from jsonb_array_elements(bd -> 'g') with ordinality t(x, i) order by t.i loop
        q := (g ->> 0)::integer;
        continue when q > qm;
        -- 有色裝備格只放王／終局王掉落池裡的裝備（dg.wheel，v1.0.3 起）；沒有 wheel 的舊設定用整個副本
        select jsonb_agg(to_jsonb(t.x) order by random()) into cand from jsonb_array_elements_text(case when q > 0 and p_dg ? 'wheel' then p_dg -> 'wheel' else p_dg -> 'all' end) t(x)
            where coalesce((its -> t.x ->> 'q')::integer, 0) = q and (q > 0 or public._wear_ok(t.x, p_cls, p_cfg));
        continue when cand is null;
        n := (g ->> 1)::integer + floor(random() * ((g ->> 2)::integer - (g ->> 1)::integer + 1))::integer;
        for i in 0 .. n - 1 loop
            cells := cells || jsonb_build_array(jsonb_build_array(cand ->> (i % jsonb_array_length(cand)), 1, (g ->> 3)::numeric));
            used := used + (g ->> 3)::numeric;
        end loop;
    end loop;
    while jsonb_array_length(cells) + jsonb_array_length(mis) < 20 loop
        if j < jsonb_array_length(bd -> 'm') then e := bd -> 'm' -> j;
        else e := bd -> 'm' -> public._loot_pick(bd -> 'm', 2, '[]'::jsonb, '{}'::jsonb); end if;
        mis := mis || jsonb_build_array(e); tw := tw + (e ->> 2)::numeric; j := j + 1;
    end loop;
    for e in select t.x from jsonb_array_elements(mis) with ordinality t(x, i) order by t.i loop
        cells := cells || jsonb_build_array(jsonb_build_array(e ->> 0, (e ->> 1)::integer, round((100 - used) * (e ->> 2)::numeric / tw, 4)));
    end loop;
    select jsonb_agg(t.x order by random()) into cells from jsonb_array_elements(cells) t(x);
    return cells;
end $$;

create or replace function public._elite_cap(p_dg jsonb, p_diff integer, p_el numeric) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    te  numeric := greatest(coalesce(p_el, 0), 0) + 15;
    fx  numeric := 0;
    lam numeric := 0;
    ep  numeric;
    e   jsonb;
    n   integer;
    i   integer;
    a   numeric;
    b   numeric;
    r   numeric;
begin
    if not (p_dg ? 'ef') then return 4 + p_el * public._at(p_dg -> 'er', p_diff); end if;
    for e in select jsonb_array_elements(p_dg -> 'ef') loop
        if te >= (e ->> 0)::numeric then fx := fx + (e ->> 1)::numeric; end if;
    end loop;
    ep := coalesce(public._at(p_dg -> 'ep', p_diff), 0);
    if ep > 0 and te > 90 then
        n := jsonb_array_length(p_dg -> 'ew');
        for i in 0 .. n - 1 loop
            a := greatest((p_dg -> 'ew' -> i ->> 0)::numeric, 90);
            b := case when i < n - 1 then (p_dg -> 'ew' -> (i + 1) ->> 0)::numeric else te end;
            b := least(b, te); r := (p_dg -> 'ew' -> i ->> 1)::numeric;
            if b > a then
                lam := lam + r * (b - a);
                if i = n - 1 then -- 最後一段每秒再加 ewg
                    lam := lam + coalesce((p_dg ->> 'ewg')::numeric, 0) * ((b - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2 - (a - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2) / 2;
                end if;
            end if;
        end loop;
        lam := lam * coalesce(public._at(p_dg -> 'en', p_diff), 1) * ep;
        return fx + floor(lam + 5 * sqrt(lam) + 10);
    end if;
    return fx;
end $$;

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
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < 590 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < 290 or (r.kings >= 1 and dg ? 'kmax' and el < 590) then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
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
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl);
end $$;

create or replace function public.run_start(p_dungeon text, p_diff integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    dg  jsonb;
    rid uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    dg := c -> 'dg' -> p_dungeon;
    if dg is null or p_diff is null or p_diff < 0 or p_diff >= coalesce((dg ->> 'nd')::integer, 1) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    -- 解鎖檢查（設定 lock = true 時；GM 不受限）：困難以上要有前一個難度的通關紀錄，有 need 的副本要先通關那個副本的普通難度
    if coalesce((c ->> 'lock')::boolean, false) and p.role <> 'gm' then
        if (p_diff > 0 and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff - 1))
           or (dg ? 'need' and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = dg ->> 'need' and f.diff = 0)) then
            return jsonb_build_object('ok', false, 'reason', 'locked');
        end if;
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    insert into public.runs (user_id, dungeon, diff, cls) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12)) returning id into rid;
    return jsonb_build_object('ok', true, 'run', rid);
end $$;

-- ───────────────────────── 倉庫・裝備商店（v1.0.3） ─────────────────────────
-- 城鎮的兩個 NPC：倉庫管理員（酷酷虎）與裝備商人（班洛）。倉庫存取、買賣裝備與金幣異動全部在這裡完成：
--   wh_move    背包 ⇄ 倉庫。倉庫是存檔裡的 wh 陣列（緊密排列，沒有空格），同一個帳號的所有職業共用，最多 game_config.loot 的 wh 格。
--              可堆疊的道具會先補滿對面現有的堆疊；放不下的部分留在原處（不會消失、不會折成金幣）。身上穿著的裝備要先卸下才能存。
--   shop_buy   用金幣買一件商店販售的裝備（loot 的 shop.buy：道具 → 價格，只有白色基礎裝備），直接放進背包空格；背包滿了不能買。
--   shop_sell  把背包裡的裝備賣掉，每件得到 loot 的 shop.sell[k]（班洛的收購價；沒有列的照 items[k].sell）。強化過或紫色以上的會留營運紀錄。
-- 防複製／重複交易：每個函式都先鎖住存檔那一列，而且 p_rev 必須等於目前的存檔版本（成功後版本 +1）——
--   同一個請求重送、兩台裝置同時操作，第二個都會拿到 stale，不會重複扣款或複製道具。
-- 道具是「搬移」不是「複製再刪除」：同一個交易裡從來源拿掉、放進目的地，任何一步失敗整個交易復原。
-- save_put 不採用用戶端送來的 wh（見 save_put），所以改用戶端或改存檔都動不到倉庫。
-- 開放對象：loot 的 town.on = 'tester'（只有測試玩家／GM）或 'all'（所有玩家）；沒有設定 = 不開放。

create or replace function public._town_on(p_role text, p_cfg jsonb) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce((p_cfg -> 'town' ->> 'on') = 'all' or ((p_cfg -> 'town' ->> 'on') = 'tester' and p_role in ('tester', 'gm')), false)
$$;

-- p_dir：'in' 背包 → 倉庫、'out' 倉庫 → 背包。p_uids：要搬的道具實體（u），依序處理，一次最多 200 個。
-- 回傳 { ok: true, moved: 搬了幾件, full: 有東西因為對面滿了沒搬（或只搬了一部分）, rev, data }
--   或 { ok: false, reason: banned | off | bad | stale | noitem | full }
create or replace function public.wh_move(p_dir text, p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    cap   integer := coalesce((c ->> 'wh')::integer, 96);
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    wh    jsonb;
    u     integer;
    v     jsonb;
    w     jsonb;
    k     text;
    stack integer;
    n     integer;
    n0    integer;
    have  integer;
    a     integer;
    i     integer;
    idx   integer;
    moved integer := 0;
    is_full boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_dir is null or p_dir not in ('in', 'out') or coalesce(array_length(p_uids, 1), 0) not between 1 and 200 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) into wh
        from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k';
    foreach u in array p_uids loop
        continue when u is null;
        if p_dir = 'in' then
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
                where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿倉庫裡現有的堆疊
                for i in 0 .. jsonb_array_length(wh) - 1 loop
                    exit when n <= 0;
                    w := wh -> i;
                    continue when w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    wh := jsonb_set(wh, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 and jsonb_array_length(wh) < cap then
                wh := wh || jsonb_build_array(case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            bag := jsonb_set(bag, array[idx::text], case when n > 0 then v || jsonb_build_object('n', n) else 'null'::jsonb end);
            moved := moved + 1;
        else
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(wh) with ordinality t(x, i)
                where t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿背包裡現有的堆疊
                for i in 0 .. jsonb_array_length(bag) - 1 loop
                    exit when n <= 0;
                    w := bag -> i;
                    continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    bag := jsonb_set(bag, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 then
                select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if i is not null then
                    bag := jsonb_set(bag, array[i::text], case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
                end if;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            if n > 0 then wh := jsonb_set(wh, array[idx::text], v || jsonb_build_object('n', n));
            else wh := wh - idx; end if;
            moved := moved + 1;
        end if;
    end loop;
    if moved = 0 then return jsonb_build_object('ok', false, 'reason', case when is_full then 'full' else 'noitem' end); end if;
    d := d || jsonb_build_object('bag', bag, 'wh', wh);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'moved', moved, 'full', is_full, 'rev', rv + 1, 'data', d);
end $$;

-- 買一件商店的裝備。回傳 { ok: true, u: 新道具的實體編號, price, rev, data } 或 { ok: false, reason: banned | off | stale | noitem | gold | full }
create or replace function public.shop_buy(p_k text, p_rev integer) returns jsonb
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'rev', rv + 1, 'data', d);
end $$;

-- 賣掉背包裡的裝備（p_uids：道具實體的 u，一次最多 100 件；不能賣的、找不到的會跳過）。
-- 回傳 { ok: true, n: 賣了幾件, gold: 得到的金幣, rev, data } 或 { ok: false, reason: banned | off | bad | stale | noitem }
create or replace function public.shop_sell(p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    bag   jsonb;
    u     integer;
    v     jsonb;
    idx   integer;
    price numeric;
    total numeric := 0;
    n     integer := 0;
    note  jsonb := '[]'::jsonb;
    gold  numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(array_length(p_uids, 1), 0) not between 1 and 100 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    foreach u in array p_uids loop
        continue when u is null;
        select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
            where jsonb_typeof(t.x) = 'object' and t.x ->> 'u' = u::text order by t.i limit 1;
        continue when idx is null;
        price := case when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 -- 本來就能賣的裝備，才用班洛的收購價（shop.sell）
            then coalesce((c -> 'shop' -> 'sell' ->> (v ->> 'k'))::numeric, (c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric) else 0 end;
        continue when price <= 0;
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        total := total + price; n := n + 1;
        if coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0) >= 3 or v ? 'e' then note := note || jsonb_build_array(v); end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('bag', bag, 'gold', gold + total);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if jsonb_array_length(note) > 0 then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'shop_sell', uid, jsonb_build_object('rev', rv + 1, 'gold', total, 'items', note));
    end if;
    return jsonb_build_object('ok', true, 'n', n, 'gold', total, 'rev', rv + 1, 'data', d);
end $$;

revoke execute on function public._town_on(text, jsonb), public.wh_move(text, integer[], integer), public.shop_buy(text, integer), public.shop_sell(integer[], integer) from public, anon, authenticated;
grant execute on function public.wh_move(text, integer[], integer), public.shop_buy(text, integer), public.shop_sell(integer[], integer) to authenticated;

-- 由 tools/gen-loot-sql.mjs 從 src/loot.js 產生，請勿手動修改。（掉落表版本 8）
-- 內容：掉落表、轉盤、結算與存檔檢查用的設定（game_config.loot），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('loot', '{"v":8,"qmax":4,"pe":[[30,2.4,0.9,0,0,0],[15,1.5,1.2,0.3,0,0],[0,0,1.5,0.6,0.15,0]],"pq":[[30,8,3,0,0,0],[15,5,4,1,0,0],[0,0,5,2,0.5,0]],"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":20,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":20,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":20},"g_foot1":{"q":1,"w":0,"sell":20},"g_ring1":{"q":1,"w":0,"sell":20},"g_hand1":{"q":1,"w":0,"sell":20},"g_belt1":{"q":1,"w":0,"sell":20},"g_sword2":{"q":2,"w":1,"sell":50,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":50,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":50,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":50,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":50},"g_neck2":{"q":2,"w":0,"sell":50},"g_ring2":{"q":2,"w":0,"sell":50},"g_sword3":{"q":3,"w":1,"sell":120,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":120,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":120},"g_belt3":{"q":3,"w":0,"sell":120},"g_foot3":{"q":3,"w":0,"sell":120},"g_sword4":{"q":4,"w":1,"sell":300,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":300,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":300},"g_hand5":{"q":5,"w":0,"sell":800},"g_neck5":{"q":5,"w":0,"sell":800},"g_legs5":{"q":5,"w":0,"sell":800},"g_ring5":{"q":5,"w":0,"sell":800},"c_sword1":{"q":1,"w":1,"sell":20,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":20,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":20},"c_hand1":{"q":1,"w":0,"sell":20},"c_legs1":{"q":1,"w":0,"sell":20},"c_ring1":{"q":1,"w":0,"sell":20},"c_neck1":{"q":1,"w":0,"sell":20},"c_sword2":{"q":2,"w":1,"sell":50,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":50,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":50,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":50,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":50},"c_ring2":{"q":2,"w":0,"sell":50},"c_head2":{"q":2,"w":0,"sell":50},"c_sword3":{"q":3,"w":1,"sell":120,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":120,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":120},"c_neck3":{"q":3,"w":0,"sell":120},"c_foot3":{"q":3,"w":0,"sell":120},"c_sword4":{"q":4,"w":1,"sell":300,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":300,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":300},"c_head5":{"q":5,"w":0,"sell":800},"c_hand5":{"q":5,"w":0,"sell":800},"c_body5k":{"q":5,"w":0,"sell":800,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":800,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":800},"w_sword1":{"q":0,"w":1,"sell":5,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":5,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":5,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":5,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":5,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":5,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":5,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":5,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":5},"w_head2":{"q":0,"w":0,"sell":5},"w_body1":{"q":0,"w":0,"sell":5},"w_body2":{"q":0,"w":0,"sell":5},"w_hand1":{"q":0,"w":0,"sell":5},"w_hand2":{"q":0,"w":0,"sell":5},"w_legs1":{"q":0,"w":0,"sell":5},"w_legs2":{"q":0,"w":0,"sell":5},"w_foot1":{"q":0,"w":0,"sell":5},"w_foot2":{"q":0,"w":0,"sell":5},"w_belt1":{"q":0,"w":0,"sell":5},"w_belt2":{"q":0,"w":0,"sell":5},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"purse":{"q":0},"purse2":{"q":2}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"coin":[1,2,3],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[2,3,5],"sf":3,"se":[0.25,0.35,0.45],"sb":[1,2,3],"er":[0.03,0.12,0.2],"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",20]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_foot3",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_legs2",30],["g_belt3",8]],"archer":[["g_hand1",100],["g_legs2",40],["g_neck2",40],["g_staff1",40],["g_staff2",25],["g_foot3",10]],"warrior":[["g_sword1",100],["g_head1",60],["g_sword2",40],["g_body2k",35],["g_body2m",35],["g_sword3",8],["g_staff3",8],["g_belt3",8]]},"king":[["g_sword2",30],["g_staff2",30],["g_body2k",25],["g_body2m",25],["g_neck2",25],["g_ring3",16],["g_sword3",14],["g_staff3",14],["g_belt3",10],["g_foot3",10],["g_head4",5]],"lord":[["g_sword3",20],["g_staff3",20],["g_ring3",16],["g_belt3",14],["g_foot3",14],["g_sword4",6],["g_staff4",6],["g_head4",5],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[0,4,6,6],[1,1,3,4],[2,0,2,3]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[0,2,4,5],[1,1,3,2.5],[2,1,3,2],[3,0,2,1]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,1,3,2.5],[3,1,3,1],[4,0,2,0.5],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}]},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"coin":[1,2,3],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[3,4,6],"sf":3,"se":[0.3,0.4,0.5],"sb":[2,3,4],"er":[0.04,0.12,0.2],"mobs":{"skel":[["c_sword1",100],["c_ring1",80],["c_legs1",60],["c_head2",30]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_foot3",8]],"necro":[["c_staff1",100],["c_neck1",60],["c_staff2",40],["c_body2m",30],["c_neck2",30],["c_ring2",30],["c_staff3",8]],"cguard":[["c_sword1",80],["c_legs1",60],["c_sword2",40],["c_body2k",35],["c_head2",35],["c_sword3",8],["c_head3",6]]},"king":[["c_sword2",30],["c_staff2",30],["c_body2k",25],["c_body2m",25],["c_head2",20],["c_neck2",20],["c_ring2",20],["c_head3",16],["c_sword3",12],["c_staff3",12],["c_neck3",10],["c_foot3",10],["c_belt4",5]],"lord":[["c_sword3",18],["c_staff3",18],["c_neck3",16],["c_foot3",14],["c_head3",12],["c_sword4",6],["c_staff4",6],["c_belt4",5],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[0,4,6,6],[1,1,3,4],[2,0,2,3]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[0,2,4,5],[1,1,3,2.5],[2,1,3,2],[3,0,2,1]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,1,3,2.5],[3,1,3,1],[4,0,2,0.5],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}]}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"rename":99},"job":{"rate":1,"kill":{"mob":0.13,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[400,600,800],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"tester"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200}}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor')
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;

-- 由 tools/gen-loot-sql.mjs --beta 從 src/loot.js 產生，請勿手動修改。（掉落表版本 10）
-- 內容：掉落表、轉盤、結算與存檔檢查用的設定（game_config.loot_beta：只有測試玩家／GM 使用，一般玩家仍用 loot），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('loot_beta', '{"v":10,"qmax":4,"pe":[[10,1,0,0,0,0],[2,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]],"pk":[[0,3,0.5,0,0,0],[0,2,1,0.2,0,0],[0,0,2,0.5,0,0]],"pl":[[0,5,1,0,0,0],[0,0,3,0.5,0,0],[0,0,5,1,0.2,0]],"nofb":true,"lock":true,"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":20,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":20,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":20},"g_foot1":{"q":1,"w":0,"sell":20},"g_ring1":{"q":1,"w":0,"sell":20},"g_hand1":{"q":1,"w":0,"sell":20},"g_belt1":{"q":1,"w":0,"sell":20},"g_sword2":{"q":2,"w":1,"sell":50,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":50,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":50,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":50,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":50},"g_neck2":{"q":2,"w":0,"sell":50},"g_ring2":{"q":2,"w":0,"sell":50},"g_sword3":{"q":3,"w":1,"sell":120,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":120,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":120},"g_belt3":{"q":3,"w":0,"sell":120},"g_foot3":{"q":3,"w":0,"sell":120},"g_sword4":{"q":4,"w":1,"sell":300,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":300,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":300},"g_hand5":{"q":5,"w":0,"sell":800},"g_neck5":{"q":5,"w":0,"sell":800},"g_legs5":{"q":5,"w":0,"sell":800},"g_ring5":{"q":5,"w":0,"sell":800},"c_sword1":{"q":1,"w":1,"sell":20,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":20,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":20},"c_hand1":{"q":1,"w":0,"sell":20},"c_legs1":{"q":1,"w":0,"sell":20},"c_ring1":{"q":1,"w":0,"sell":20},"c_neck1":{"q":1,"w":0,"sell":20},"c_sword2":{"q":2,"w":1,"sell":50,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":50,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":50,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":50,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":50},"c_ring2":{"q":2,"w":0,"sell":50},"c_head2":{"q":2,"w":0,"sell":50},"c_sword3":{"q":3,"w":1,"sell":120,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":120,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":120},"c_neck3":{"q":3,"w":0,"sell":120},"c_foot3":{"q":3,"w":0,"sell":120},"c_sword4":{"q":4,"w":1,"sell":300,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":300,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":300},"c_head5":{"q":5,"w":0,"sell":800},"c_hand5":{"q":5,"w":0,"sell":800},"c_body5k":{"q":5,"w":0,"sell":800,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":800,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":800},"w_sword1":{"q":0,"w":1,"sell":5,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":5,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":5,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":5,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":5,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":5,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":5,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":5,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":5},"w_head2":{"q":0,"w":0,"sell":5},"w_body1":{"q":0,"w":0,"sell":5},"w_body2":{"q":0,"w":0,"sell":5},"w_hand1":{"q":0,"w":0,"sell":5},"w_hand2":{"q":0,"w":0,"sell":5},"w_legs1":{"q":0,"w":0,"sell":5},"w_legs2":{"q":0,"w":0,"sell":5},"w_foot1":{"q":0,"w":0,"sell":5},"w_foot2":{"q":0,"w":0,"sell":5},"w_belt1":{"q":0,"w":0,"sell":5},"w_belt2":{"q":0,"w":0,"sell":5},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"purse":{"q":0},"purse2":{"q":2}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"coin":[1,2,3],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[2,3,5],"sf":3,"se":[0.25,0.35,0.45],"sb":[1,2,3],"kmax":[1,1,2],"ef":[[150,1],[450,3]],"ew":[[0,2],[60,3],[120,3.4],[180,4.6],[270,5.4],[360,6.5],[480,7.5]],"ewg":0.016666666666666666,"en":[1,1.5,2],"ep":[0,0.005,0.008],"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_legs2",20],["g_neck2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10]],"warrior":[["g_sword1",100],["g_head1",60],["g_neck2",20],["g_legs2",20],["g_ring2",10]]},"king":[["g_sword1",20],["g_staff1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_body2k",25],["g_body2m",25],["g_ring3",30],["g_belt3",25],["g_foot3",25]],"lord":[["g_sword1",20],["g_staff1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_body2k",25],["g_body2m",25],["g_sword3",50],["g_staff3",50],["g_sword4",35],["g_staff4",35],["g_head4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}],"wheel":["g_sword1","g_staff1","g_head1","g_hand1","g_belt1","g_foot1","g_ring1","g_sword2","g_staff2","g_body2k","g_body2m","g_ring3","g_belt3","g_foot3","g_sword3","g_staff3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5"]},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"need":"goblin","coin":[1,2,3],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[3,4,6],"sf":3,"se":[0.3,0.4,0.5],"sb":[2,3,4],"kmax":[1,1,2],"ef":[[150,1],[450,3]],"ew":[[0,2.2],[60,3],[120,3.6],[180,4.6],[270,5.4],[360,6.4],[480,7.4]],"ewg":0.016666666666666666,"en":[1,1.5,2],"ep":[0,0.005,0.008],"mobs":{"skel":[["c_sword1",100],["c_ring1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_neck2",20],["c_ring2",20],["c_head2",20]],"necro":[["c_staff1",100],["c_neck1",60],["c_neck2",40],["c_ring2",40],["c_head2",10]],"cguard":[["c_sword1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]]},"king":[["c_sword1",20],["c_staff1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_body2k",25],["c_body2m",25],["c_head3",35],["c_foot3",30]],"lord":[["c_sword1",20],["c_staff1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_body2k",25],["c_body2m",25],["c_sword3",35],["c_staff3",35],["c_neck3",30],["c_sword4",35],["c_staff4",35],["c_belt4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}],"wheel":["c_sword1","c_staff1","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_sword2","c_staff2","c_body2k","c_body2m","c_head3","c_foot3","c_sword3","c_staff3","c_neck3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"]}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"rename":99},"job":{"rate":1,"kill":{"mob":0.13,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[400,600,800],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"tester"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200}}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor')
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;

select public._firsts_backfill() as firsts_backfill;
commit;
