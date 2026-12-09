-- OLDLAND Survivors 資料庫更新：招魂・魂魄・融合・收藏。由 tools/gen-patch-soul.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）；接著執行 supabase/loot-beta.sql（測試玩家／GM 的設定：招魂價格與機率、融合機率、掉落）。
-- 新增 soul_bank（魂魄庫）、soul_ops（招魂與融合紀錄）、soul_tdia（Beta 測試鑽石）、tf_log.dia／isnew；新函式 soul_summon／soul_fuse／soul_op；移除 tf_use／tf_fuse；tf_state／tf_kit／gm_tf_stats／gm_tf_user 更新。
-- 段落外：_run_drop（只改註解）、_run_finish（副本掉到的魂魄結算時直接入庫，不進背包與寄存信）、_mail_items（魂魄不能當信件附件）、stall_open／stall_buy／_stall_shut（還原成不收魂魄）。
-- 最後執行一次 _soul_migrate()：把 Beta 期間測試帳號的變身卡（背包、倉庫、暫存箱、未領信件、攤位上未售出）轉進魂魄庫，每個帳號寫一筆 audit_log。
-- 正式站的開關仍是 off、正式設定（loot）沒有魂魄：一般玩家的存檔、信件、場次與掉落完全不受影響。回退函式：supabase/patch-soul-rollback.sql。
begin;
create or replace function public._mail_items(p_items jsonb, p_cfg jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
    out jsonb := '[]'::jsonb;
    e   jsonb;
    k   text;
    n   numeric;
    i   integer;
    hit integer;
begin
    if p_items is null or jsonb_typeof(p_items) = 'null' then return out; end if;
    if jsonb_typeof(p_items) <> 'array' then raise exception 'bad items' using errcode = '22023'; end if;
    for e in select t.x from jsonb_array_elements(p_items) with ordinality t(x, i) order by t.i loop
        if jsonb_typeof(e) <> 'object' or jsonb_typeof(e -> 'k') <> 'string' or jsonb_typeof(e -> 'n') <> 'number' then raise exception 'bad item' using errcode = '22023'; end if;
        k := e ->> 'k'; n := (e ->> 'n')::numeric;
        if n <> floor(n) or n < 1 then raise exception 'bad count: %', k using errcode = '22023'; end if;
        if k = 'gold' then
            if n > 100000000 then raise exception 'too much gold' using errcode = '22023'; end if;
        elsif k = 'dia' then
            if n > 1000000 then raise exception 'too many diamonds' using errcode = '22023'; end if;
        else
            if (p_cfg -> 'items' -> k) ? 'tc' then raise exception 'souls cannot be mailed: %', k using errcode = '22023'; end if; -- 魂魄不是道具（見「招魂・魂魄・融合・收藏」）：不能當信件附件
            if k = 'potion' or not ((p_cfg -> 'items') ? k or (p_cfg -> 'val') ? k or (p_cfg -> 'stack') ? k) then raise exception 'unknown item: %', k using errcode = '22023'; end if;
            if coalesce((p_cfg -> 'items' -> k ->> 'q')::integer, 0) > coalesce((p_cfg ->> 'qmax')::integer, 5) and (p_cfg -> 'items' -> k ->> 'sell') is not null then
                raise exception 'quality locked: %', k using errcode = '22023';
            end if;
            if n > (case when (p_cfg -> 'stack') ? k then 9999 else 20 end) then raise exception 'too many: %', k using errcode = '22023'; end if;
        end if;
        hit := null;
        for i in 0 .. jsonb_array_length(out) - 1 loop if out -> i ->> 'k' = k then hit := i; end if; end loop;
        if hit is null then out := out || jsonb_build_array(jsonb_build_object('k', k, 'n', n));
        else out := jsonb_set(out, array[hit::text, 'n'], to_jsonb((out -> hit ->> 'n')::numeric + n)); end if;
    end loop;
    if jsonb_array_length(out) > 10 then raise exception 'too many attachments' using errcode = '22023'; end if;
    return out;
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
        select coalesce(jsonb_agg(jsonb_build_object('k', up.k, 'n', 1, 'u', up.u) || case when up.e > 0 then jsonb_build_object('e', up.e) else '{}'::jsonb end order by up.id), '[]'::jsonb) into its from up;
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
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
    -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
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

-- ───────────────────────── 招魂・魂魄・融合・收藏（2026-12-09；前身：變身卡・合成・收藏，內部命名 tf_／tc_／tfscroll 沿用） ─────────────────────────
-- 怪物的魂魄可以收服。設定在掉落設定的 tf（src/loot.js 的 CFG.tf；測試期間只在 loot_beta），開關在 game_config 'tf'。
--   * 魂魄不是背包道具：第一次取得 → 帳號永久收服（tf_unlocks，計入圖鑑與收藏）；重複取得 → 魂魄庫（soul_bank，只用來融合）。不占背包與倉庫、不能擺攤、不能寄信。
--     所有產出都由伺服器決定並直接入庫（_soul_give）：招魂（soul_summon）、融合（soul_fuse）、副本掉落（_tf_drop 記在 runs.loot 的 tc_<魂魄>，結算時 _run_finish 入庫）、Beta 測試補給（tf_kit）。
--   * 招魂（soul_summon）：普通＝金幣、高級＝鑽石（單次／十次）；價格、貨幣與各品質機率在 tf.sum。扣款、擲骰、入庫、紀錄在同一個交易裡。
--   * 融合（soul_fuse）：魂魄庫裡同品質 n 個 → 1 個（升階機率 fuse.up[品質]，否則同品質隨機一個）；已永久收服的不會被消耗。
--   * 重複請求：招魂與融合都帶用戶端產生的識別碼（soul_ops 唯一鍵）——同一個識別碼重送、另一個分頁重送只回傳原本的結果，不再扣款、不再抽；
--     不同識別碼但存檔版本（rev）過期 → stale。斷線後用 soul_op(識別碼) 查回已完成的結果（只讀）。
--   * 出征（tf_run_start）：選了魂魄入體才呼叫。檢查收服、扣 1 張招魂幡、開場（run_start）在同一個交易裡——開場被拒絕就不扣；
--     p_key（用戶端每次出征產生一次）讓斷線重送、重複點擊都對應到同一場，不會扣第二張，也不會多開一場。
--   * 收藏組合的永久能力由收服紀錄算出（設定 tf.sets，每組只算一次，總量受 tf.cap 限制），不另外發放任何道具，所以沒有「重複領取」。
--   * 開關 game_config 'tf'：on = 各站開放對象（off｜tester｜all）。正式站預設 off：不掉魂魄、不能招魂／融合／購買招魂幡／魂魄入體出征。
--   * Beta 期間的變身卡（背包道具）由 _soul_migrate 一次性轉進魂魄庫（見函式說明）。
-- 管不到的事（如實記錄）：戰鬥在用戶端進行，魂魄的能力加成由用戶端套用——和既有的用戶端戰鬥同一層級；伺服器保證的是魂魄、收服、招魂幡、金幣與鑽石的帳。
alter table public.runs add column if not exists tf text;  -- 這一場入體的魂魄（tf_run_start 寫入）
alter table public.runs add column if not exists tfk text; -- 出征請求的識別碼（同一個識別碼只會開一場、扣一張招魂幡）
create unique index if not exists runs_tfk on public.runs (user_id, tfk) where tfk is not null;
create table if not exists public.tf_unlocks (
    user_id uuid not null references auth.users (id) on delete cascade,
    form    text not null,
    at      timestamptz not null default now(),
    env     text,
    primary key (user_id, form)
);
-- 魂魄與招魂幡的流水（GM 統計與追蹤用）：ev = drop 副本掉落（擲出的當下）｜bank 結算入庫｜sum 招魂｜fuse 融合｜buy 買招魂幡｜run 魂魄入體出征｜kit Beta 測試補給｜mig 變身卡轉換｜use 舊版使用卡片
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
    primary key (user_id, form)
);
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

-- 魂魄入庫：第一次取得 → 永久收服（tf_unlocks），回傳 true；已經收服 → 魂魄庫 +1，回傳 false。
-- p_ev 有值時順手寫一筆流水（k = tc_<魂魄>）。呼叫的地方都已經鎖住這個帳號的存檔，所以同一個帳號不會並行入庫。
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

-- 這個帳號的魂魄庫 { 魂魄: 數量 }（只列還有的）與已收服清單
create or replace function public._soul_bank(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_object_agg(b.form, b.n) from public.soul_bank b where b.user_id = p_uid and b.n > 0), '{}'::jsonb)
$$;
create or replace function public._soul_un(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_agg(u.form order by u.at, u.form) from public.tf_unlocks u where u.user_id = p_uid), '[]'::jsonb)
$$;

-- 這個帳號現在能用的測試鑽石：只有 Beta 站的測試玩家與 GM 才有（其他情況一律 0）
create or replace function public._soul_tdia(p_uid uuid) returns numeric
language sql stable security definer set search_path = '' as $$
    select case when (public._client() ->> 'ch') = 'beta' and (select p.role from public.profiles p where p.id = p_uid) in ('tester', 'gm')
        then coalesce((select t.n from public.soul_tdia t where t.user_id = p_uid), 0) else 0 end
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
    return jsonb_build_object('ok', true, 'on', true, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid),
        'kit', p.role in ('tester', 'gm') and (public._client() ->> 'ch') = 'beta');
end $$;

-- 招魂：p_kind = 'n' 普通（金幣）｜'h' 高級（鑽石）；p_n = 1，或設定有 n10 時可以 10。價格、貨幣、各品質機率都在掉落設定的 tf.sum（沒有設定 = 不能招魂）。
-- 伺服器擲品質（p[品質] %）再從那個品質的魂魄裡平均抽一個；扣款、入庫（_soul_give）、紀錄（soul_ops）、存檔版本在同一個交易裡。
-- p_key：用戶端這一次招魂的識別碼（8～64 個字）。同一個識別碼再送一次（斷線重送、重複點擊、另一個分頁）只回傳原本那一次的結果（dup: true），不再扣款、不再抽。
-- 測試鑽石：Beta 站的測試玩家與 GM 做高級招魂時，測試鑽石（soul_tdia）夠付就只扣測試鑽石（紀錄的 cur = 'tdia'），不夠才用自己存檔裡的鑽石；兩種不混著付。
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
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select s.data, s.rev into d, rv from public.saves s where s.user_id = uid; -- 目前的存檔（當時已經扣過款）：用戶端直接換上
    if op.kind = 'f' then
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'kind', 'f', 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid));
    end if;
    return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid));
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

-- Beta 測試補給：只有測試玩家與 GM、只在 Beta 站、每個帳號 1 小時一次。每種魂魄各幾個（依品質 5／5／4／2／1，直接入庫：第一個收服、其餘進魂魄庫）
-- ＋招魂幡 20 張＋測試鑽石 3,000（補到 3,000 為止，不累積；只能在 Beta 站的高級招魂使用）。
-- 測試鑽石不寫進存檔（Beta 與正式站共用存檔），放在 soul_tdia：正式站的任何功能（鑽石轉盤、未來的鑽石用途）都讀不到，也不能轉成存檔裡的鑽石。
-- 測試取得的魂魄不能交易、不是道具；正式站的招魂開關是關的。正式公開前要決定測試帳號的魂魄怎麼處理（tf_log.ev = 'kit'、soul_ops.cur = 'tdia' 可以分辨來源）。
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

-- GM：招魂系統的營運統計（最近 p_days 天，1～90）。只讀。
--   on 各站開關、pub 正式設定裡有沒有魂魄、cfg 目前 GM 看到的設定（招魂價格與機率、融合機率與手續費、招魂幡價格、掉落）、
--   log 流水彙總（站別×角色×事件×品質：次數、個數、新收服、金幣、升階次數）、sum 招魂產出（站別×角色×普通／高級×品質：個數、新收服）、
--   spend 招魂花費（站別×角色×普通／高級：操作次數、招魂次數、金幣、鑽石）、fuse 融合結果分布、
--   own 各魂魄的收服人數、tier 各品質的收藏人數、sets 完成 N 組的人數分布、setn 各組完成人數、held 全服魂魄庫存量（tc_<魂魄>）與招魂幡存量、
--   runs 出征次數與魂魄入體的比例、forms 各魂魄的入體次數、top 持有最多的帳號、warn 異常（單日掉落、融合、招魂次數特別多的帳號）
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

-- GM：某位玩家的魂魄資產。{ un: [{ form, at, env }], bank: { 魂魄: 數量 }, held: { 招魂幡: 張數 }, log: 最近 60 筆流水, ops: 最近 30 次招魂／融合 }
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
    public._tf_drop(uuid, public.runs, jsonb, jsonb, text, integer), public._soul_give(uuid, text, text, jsonb), public._soul_bank(uuid), public._soul_un(uuid), public._soul_tdia(uuid), public._soul_migrate(),
    public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text) from public, anon, authenticated;
grant execute on function public.tf_state(), public.soul_summon(text, integer, integer, text), public.soul_fuse(jsonb, integer, text), public.soul_op(text), public.tf_buy(integer, integer),
    public.tf_run_start(text, integer, text, text, integer, text), public.tf_kit(integer), public.gm_tf_stats(integer), public.gm_tf_user(uuid), public.gm_tf_set(text, text) to authenticated;
-- 一次性資產轉換：把 Beta 期間的變身卡（背包／倉庫／暫存箱／信件／攤位）轉進魂魄庫。沒有東西可轉時什麼都不做（可重複執行）
select public._soul_migrate() as soul_migrate;
commit;
