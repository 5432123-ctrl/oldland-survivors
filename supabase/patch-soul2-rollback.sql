-- OLDLAND Survivors 資料庫還原：把招魂第二輪還原成 6b3db1c 的版本。由 tools/gen-patch-soul2.mjs 產生，請勿手動修改。可重複執行；之後要再執行 6b3db1c 的 loot-beta.sql。
-- 主鍵還原成 (user_id, form)。soul_bank.env 欄位保留。如果同一個帳號的同一個魂魄在兩站都有紀錄，主鍵無法還原——整個還原會中止（什麼都不改），要先人工決定怎麼合併。
begin;
do $$
begin
    if exists (select 1 from public.tf_unlocks group by user_id, form having count(*) > 1) or exists (select 1 from public.soul_bank group by user_id, form having count(*) > 1) then
        raise exception 'tf_unlocks／soul_bank 有同一個帳號在兩站都持有的魂魄，主鍵無法還原成 (user_id, form)';
    end if;
    if exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
               where k.conrelid = 'public.tf_unlocks'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.tf_unlocks drop constraint tf_unlocks_pkey;
        alter table public.tf_unlocks add primary key (user_id, form);
        alter table public.tf_unlocks alter column env drop default, alter column env drop not null;
    end if;
    if exists (select 1 from pg_catalog.pg_constraint k join pg_catalog.pg_attribute a on a.attrelid = k.conrelid and a.attnum = any (k.conkey)
               where k.conrelid = 'public.soul_bank'::regclass and k.contype = 'p' and a.attname = 'env') then
        alter table public.soul_bank drop constraint soul_bank_pkey;
        alter table public.soul_bank add primary key (user_id, form);
    end if;
end $$;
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

create or replace function public._tf_mob(p_cfg jsonb, p_dg jsonb) returns text
language sql volatile set search_path = '' as $$
    select e.value #>> '{}' from jsonb_each(p_dg -> 'tc' -> 'mobs') e
    where coalesce(public._at(p_cfg -> 'tf' -> 'drop' -> 'qm', coalesce((p_cfg -> 'items' -> (e.value #>> '{}') ->> 'q')::integer, 0)), 0) > 0
    order by -ln(1 - random()) / public._at(p_cfg -> 'tf' -> 'drop' -> 'qm', coalesce((p_cfg -> 'items' -> (e.value #>> '{}') ->> 'q')::integer, 0)) limit 1
$$;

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
    -- 魂魄（見「招魂・魂魄・融合・收藏」）：和上面的裝備、強化石、藥水各自獨立擲骰，不佔用也不降低它們的機率。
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

create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    d     jsonb := p_d;
    el    numeric;
    tt    numeric;
    cap   numeric;
    g     numeric;
    clr   numeric := 0;
    fst   numeric := 0;
    st    integer;
    won   boolean;
    isnew integer := 0;
    res   jsonb;
    e     jsonb;
    boxed integer := 0;
    sold  numeric := 0;
    gold  numeric;
    jx    integer;
    jr    jsonb;
    jsum  jsonb := null;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）：這場入帳的裝備
    mobs  integer;
    dim   text;
    pu    jsonb;                -- 治癒藥水：這場要扣的數量
    pk    text;
    pn    integer;
    psum  jsonb := '{}'::jsonb; -- 實際扣掉的 { 藥水: 瓶數 }
    pecon jsonb := '{}'::jsonb;
    pgold numeric := 0;         -- 從背包扣掉的藥水值多少金幣（商店價）
    pg    jsonb;                -- 治癒藥水：這場撿到的（已裁到 pdrop 以內）
    gn    integer;
    pgsum jsonb := '{}'::jsonb; -- 承認撿到的 { 藥水: 瓶數 }
    pkeep jsonb := '{}'::jsonb; -- 撿到沒喝完、放進背包的 { 藥水: 瓶數 }
    ei    bigint;
    bc    bigint;
    mi    jsonb := '[]'::jsonb; -- v1.4.6：背包放不下、寄到信箱的戰利品 [{ k, n, u? }]
    malog jsonb := '[]'::jsonb; -- 寄到信箱的裝備履歷（寄出後補上信件編號）
    mres  jsonb := null;
    eu    jsonb;
    souls jsonb := '[]'::jsonb; -- 招魂系統：這一場入庫的魂魄 [{ f, new }]
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
    dim := '|' || r.dungeon || '@' || r.diff;
    -- 治癒藥水：先扣掉這一場用掉的（之後戰利品才放進背包）
    pu := public._pots_max(r.pots, p_pots, c);
    pg := public._pots_max(r.pgot, p_pgot, c);
    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
        gn := least(coalesce((pg ->> pk)::integer, 0), case when jsonb_typeof(r.pdrop -> pk) = 'number' then (r.pdrop ->> pk)::integer else 0 end);
        if gn > 0 then pgsum := pgsum || jsonb_build_object(pk, gn); pecon := pecon || jsonb_build_object('pot_got:' || pk || dim, gn); end if;
        if gn > pn then -- 撿到的比用掉的多：多的放進背包（放不下的寄到信箱）
            res := public._loot_put(d, pk, gn - pn, c, mi);
            d := res -> 'd'; mi := res -> 'mi';
            pkeep := pkeep || jsonb_build_object(pk, gn - pn);
            continue;
        end if;
        pn := pn - gn;
        continue when pn <= 0;
        res := public._bag_take(d, pk, pn);
        d := res -> 'd'; pn := (res ->> 'n')::integer;
        continue when pn <= 0;
        psum := psum || jsonb_build_object(pk, pn);
        pecon := pecon || jsonb_build_object('pot_use:' || pk || dim, pn);
        pgold := pgold + pn * coalesce((c -> 'pot' -> 'buy' ->> pk)::numeric, 0);
    end loop;
    el := extract(epoch from now() - r.started_at);
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + 15);              -- 戰鬥時間不會比實際經過的時間長
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 + 2.0 * tt));      -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        -- 魂魄（見「招魂・魂魄・融合・收藏」）：不是背包道具，不進背包也不進寄存信——直接入庫（第一次取得永久收服，重複的進魂魄庫）。同一場只結算一次（settled_at），不會重複入庫
        if (c -> 'items' -> (e ->> 0)) ? 'tc' then
            for si in 1 .. greatest(coalesce((e ->> 1)::integer, 1), 1) loop
                souls := souls || jsonb_build_array(jsonb_build_object('f', c -> 'items' -> (e ->> 0) ->> 'tc',
                    'new', public._soul_give(r.user_id, c -> 'items' -> (e ->> 0) ->> 'tc', 'bank', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'df', r.diff))));
            end loop;
            continue;
        end if;
        -- v1.4.6：放進背包，放不下的寄到信箱（不進暫存箱、不自動出售）
        res := public._loot_put(d, e ->> 0, (e ->> 1)::integer, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到的藍色以上裝備。放進背包或寄到信箱都算取得，只在結算時公告這一次（領信不公告）
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(r.user_id, 'wheel', 'w:' || r.id || ':' || ei, jsonb_build_object('k', e ->> 0, 'q', (c -> 'items' -> (e ->> 0) ->> 'q')::integer, 'src', 'wheel', 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（寄到信箱的另外標 ref.mail = 信件編號）
            for eu in select jsonb_array_elements(res -> 'us') loop
                alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
            for eu in select jsonb_array_elements(res -> 'mu') loop
                malog := malog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
        end if;
    end loop;
    if st > 0 then
        res := public._loot_put(d, 'stone', st, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
    end if;
    -- v1.4.6：背包放不下的戰利品合併成一封寄存信（48 小時內領取），和結算在同一個交易裡
    if jsonb_array_length(mi) > 0 then
        mres := public._loot_mail(r.user_id, r.id, r.dungeon, r.diff, mi);
        alog := alog || coalesce((select jsonb_agg(x.v || jsonb_build_object('ref', (x.v -> 'ref') || jsonb_build_object('mail', mres -> 'id')) order by x.i)
            from jsonb_array_elements(malog) with ordinality x(v, i)), '[]'::jsonb);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 or pkeep <> '{}'::jsonb then d := d || jsonb_build_object('bagNew', true); end if;
    -- JOB 經驗（見「JOB 經驗（伺服器結算）」）：通關與否以伺服器記錄的終局王為準（won）
    jx := public._job_run(r, coalesce(p_kills, 0) - r.elites - r.kings - r.lords, tt, won, c);
    if jx > 0 then
        jr := public._job_add(d, r.cls, jx, c);
        d := jr -> 'd';
        if jr ->> 'lv1' is not null then jsum := jsonb_build_object('cls', r.cls, 'xp', jr -> 'xp', 'lv0', jr -> 'lv0', 'lv1', jr -> 'lv1'); end if;
    end if;
    update public.runs set settled_at = now() where id = p_run;
    -- 資產監控（v1.0.5）：裝備履歷＋這一場的結算摘要（每日彙總）。寫入失敗不影響結算
    perform public._alog(r.user_id, alog);
    mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, pecon || jsonb_build_object('pot_gold' || dim, pgold, 'runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'loot_mail' || dim, case when mres is null then 0 else 1 end, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt)); end if;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end, 'souls', souls));
end $$;

create or replace function public._soul_bank(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_uid and b.n > 0), '{}'::jsonb)
$$;

create or replace function public._soul_give(p_uid uuid, p_form text, p_ev text, p_ref jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
    nw integer;
begin
    insert into public.tf_unlocks (user_id, form, env) values (p_uid, p_form, coalesce(public._client() ->> 'ch', 'prod')) on conflict (user_id, form) do nothing;
    get diagnostics nw = row_count;
    if nw = 0 then
        insert into public.soul_bank as b (user_id, form, n) values (p_uid, p_form, 1) on conflict (user_id, form) do update set n = b.n + 1;
    end if;
    if p_ev is not null then
        begin
            insert into public.tf_log (user_id, env, role, ev, k, q, n, isnew, ref)
                values (p_uid, coalesce(public._client() ->> 'ch', 'prod'), (select p.role from public.profiles p where p.id = p_uid), p_ev, 'tc_' || p_form,
                        (public._cfg() -> 'tf' -> 'forms' -> p_form ->> 'q')::smallint, 1, nw = 1, p_ref);
        exception when others then null;
        end;
    end if;
    return nw = 1;
end $$;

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
    return jsonb_build_object('users', users, 'souls', total);
end $$;

create or replace function public._soul_un(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_agg(u.form order by u.at, u.form) from public.tf_unlocks u where u.user_id = p_uid), '[]'::jsonb)
$$;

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
        'own', coalesce((select jsonb_object_agg(x.form, x.c) from (select u.form, count(*) as c from public.tf_unlocks u group by 1) x), '{}'::jsonb),
        'tier', coalesce((select jsonb_object_agg(x.q, x.c) from (select (c -> 'tf' -> 'forms' -> u.form ->> 'q') as q, count(distinct u.user_id) as c from public.tf_unlocks u
            where (c -> 'tf' -> 'forms') ? u.form group by 1) x), '{}'::jsonb),
        'users', (select count(distinct u.user_id) from public.tf_unlocks u),
        'sets', coalesce((select jsonb_object_agg(y.n, y.c) from (select x.n, count(*) as c from (
                select z.user_id, (select count(*) from jsonb_each(c -> 'tf' -> 'sets') s where (s.value -> 'f') <@ z.fs) as n
                from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u group by u.user_id) z) x group by 1) y), '{}'::jsonb),
        'setn', coalesce((select jsonb_object_agg(s.key, (select count(*) from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u group by u.user_id) z where (s.value -> 'f') <@ z.fs))
            from jsonb_each(c -> 'tf' -> 'sets') s), '{}'::jsonb),
        'held', coalesce((select jsonb_object_agg('tc_' || x.form, x.n) from (select b.form, sum(b.n) as n from public.soul_bank b where b.n > 0 group by 1) x), '{}'::jsonb)
            || coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
                from public.saves sv, public._inv_all(sv.data) t(x) where t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'all', x.a, 'tf', x.t) order by x.env)
            from (select coalesce(r.env, 'prod') as env, count(*) as a, count(*) filter (where r.tf is not null) as t from public.runs r where r.started_at >= greatest(t0, now() - interval '3 days') group by 1) x), '[]'::jsonb),
        'forms', coalesce((select jsonb_object_agg(x.k, x.c) from (select l.k, count(*) as c from public.tf_log l where l.ev = 'run' and l.at >= t0 group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('uid', y.user_id, 'name', y.name, 'role', y.role, 'un', y.un, 'cards', y.cards) order by y.un + y.cards desc)
            from (select x.user_id, coalesce(pp.name, '（未命名）') as name, pp.role, x.un, x.cards
                  from (select z.user_id, sum(z.un) as un, sum(z.cards) as cards from (
                            select u.user_id, count(*) as un, 0::bigint as cards from public.tf_unlocks u group by 1
                            union all select b.user_id, 0, sum(b.n) from public.soul_bank b where b.n > 0 group by 1) z group by 1) x
                  join public.profiles pp on pp.id = x.user_id order by x.un + x.cards desc limit 15) y), '[]'::jsonb),
        'warn', coalesce((select jsonb_agg(jsonb_build_object('uid', x.user_id, 'name', coalesce(pp.name, '（未命名）'), 'role', pp.role, 'day', x.day, 'ev', x.ev, 'n', x.n) order by x.n desc)
            from (select l.user_id, (l.at at time zone 'Asia/Taipei')::date as day, l.ev, sum(l.n) as n from public.tf_log l where l.at >= t0 and l.ev in ('drop', 'fuse', 'sum') group by 1, 2, 3
                  having (l.ev = 'drop' and sum(l.n) >= 20) or (l.ev = 'fuse' and count(*) >= 200) or (l.ev = 'sum' and count(*) >= 1000)) x join public.profiles pp on pp.id = x.user_id), '[]'::jsonb));
end $$;

create or replace function public.gm_tf_user(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb := public._cfg();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'un', coalesce((select jsonb_agg(jsonb_build_object('form', u.form, 'at', u.at, 'env', u.env) order by u.at) from public.tf_unlocks u where u.user_id = p_user), '[]'::jsonb),
        'bank', public._soul_bank(p_user),
        'held', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
            from public.saves sv, public._inv_all(sv.data) t(x) where sv.user_id = p_user and t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'log', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'ev', x.ev, 'k', x.k, 'q', x.q, 'n', x.n, 'res', x.res, 'up', x.up, 'new', x.isnew, 'gold', x.gold, 'ref', x.ref) order by x.id desc)
            from (select * from public.tf_log l where l.user_id = p_user order by l.id desc limit 60) x), '[]'::jsonb),
        'ops', coalesce((select jsonb_agg(jsonb_build_object('at', x.at, 'env', x.env, 'kind', x.kind, 'n', x.n, 'cur', x.cur, 'cost', x.cost, 'res', x.res) order by x.id desc)
            from (select * from public.soul_ops o where o.user_id = p_user order by o.id desc limit 30) x), '[]'::jsonb));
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
        if op.kind <> 'f' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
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
    if exists (select 1 from jsonb_each(p_souls) t where coalesce((select b.n from public.soul_bank b where b.user_id = uid and b.form = t.key), 0) < (t.value #>> '{}')::integer) then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    update public.soul_bank b set n = b.n - (p_souls ->> b.form)::integer where b.user_id = uid and p_souls ? b.form;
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
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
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
        if op.kind <> p_kind or op.n <> p_n then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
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

drop function if exists public.gm_soul_give(uuid, text, integer, text);
drop function if exists public._soul_env();
revoke execute on function public._tf_mob(jsonb, jsonb), public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer) from public, anon, authenticated;
commit;
