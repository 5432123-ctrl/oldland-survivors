-- v1.25.4 上線：patch-bcrule.sql 的內容＋打開正式站的新規則（bc.new.prod = all）。兩個資料庫各套一次，可重複執行。還原：release-1254-rollback.sql（只關開關）；完整還原 patch-bcrule-rollback.sql。
-- OLDLAND Survivors 資料庫更新：世界公告新規則（T-BCRULE）。由 tools/gen-patch-bcrule.mjs 產生，請勿手動修改。
-- 可重複執行。只動公告的觸發條件與來源，不改掉落、機率、存檔、信件。開關 game_config 'bc'.new：正式站 off（照舊規則）、Beta all。
-- 正式上線：update public.game_config set v = jsonb_set(v, '{new,prod}', '"all"') where k = 'bc'。回退：patch-bcrule-rollback.sql。
begin;
insert into public.game_config (k, v) values ('bc', '{"new":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do nothing;
create or replace function public._bc_new() returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v -> 'new' ->> coalesce(public._client() ->> 'ch', 'prod') from public.game_config gc where gc.k = 'bc') = 'all', false)
$$;
create or replace function public._bc_q(p_old integer) returns integer
language sql stable security definer set search_path = '' as $$ select case when public._bc_new() then 3 else p_old end $$;
create or replace function public._bc_enh(p_to integer, p_win boolean) returns boolean
language sql stable security definer set search_path = '' as $$ select case when public._bc_new() then p_win and p_to >= 10 else p_to >= 8 end $$;
revoke all on function public._bc_new(), public._bc_q(integer), public._bc_enh(integer, boolean) from public, anon, authenticated;
create or replace function public._bc_add(p_uid uuid, p_kind text, p_key text, p_data jsonb) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    p public.profiles;
    ch text := coalesce(public._client() ->> 'ch', 'prod');
    i bigint;
begin
    if p_uid is null or p_key is null then return null; end if;
    begin
        select * into p from public.profiles where id = p_uid;
        if not found or p.banned or not (p.role = 'player' or ch = 'beta') then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ch, p_kind, p_key, p_uid, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('n', coalesce(p.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        if i is not null and i % 200 = 0 then delete from public.world_bc where at < now() - interval '3 days'; end if; -- 偶爾清掉舊的（只是顯示用的短期資料）
        return i;
    exception when others then return null;
    end;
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
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.sup is not null then -- v1.18.3：已經被同一個帳號的新場次取代（同時開好幾場）。不擲掉落；記異常，一天 3 次以上通知營運
        perform public._flag(p_uid, 'run_sup', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(p_src, 16), 'dg', r.dungeon, 'df', r.diff));
        update public.runs set supq = supq + 1 where id = p_run;
        -- T-A33：舊規則（同一天被拒 3 次就通報）會把「正常換裝置，舊裝置那一場還在打」誤判成多開。單一操作權開啟的站改成：
        --   同一天有 3 場以上「不同的」舊場次被取代後還在要求掉落才通報（換一次裝置只會有一場；被踢下線的裝置本來就會先被操作權擋下）
        if (public._seat_on() and (select count(*) from public.runs x where x.user_id = p_uid and x.sup >= (public._today()::timestamp at time zone 'Asia/Taipei') and (x.supq > 0 or x.id = p_run)) >= 3)
           or (not public._seat_on() and coalesce((select f.n from public.asset_flags f where f.user_id = p_uid and f.kind = 'run_sup' and f.dkey = public._today()), 0) >= 3) then
            perform public._sec_event('run_sup', p_uid, '同時進行多場副本並要求掉落', jsonb_build_object('msg', '已被新場次取代的副本仍在要求掉落（同一帳號同時開多場）；掉落已拒絕', 'dg', r.dungeon, 'df', r.diff), 3);
        end if;
        return jsonb_build_object('ok', false, 'reason', 'sup');
    end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    dg := public._gear_g2(dg, c); -- v1.13.0 裝備池擴充：新版用戶端（版本 ≥ gn.cv）的場次用新規則的掉落池 g2；舊版用戶端照舊（品質機率、判定次數都不變）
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
    pq := case when b is null then coalesce(dg -> 'pe', c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(dg -> 'pk', c -> 'pk', c -> 'pq') else coalesce(dg -> 'pl', c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）；第三章起副本可以有自己的表（dg.pe／pk／pl）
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
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board), last_at = now(),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播：紫色以上的裝備掉落（門檻見 _bc_q；討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= public._bc_q(2) then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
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
    xo    integer := 0;         -- 聖誕節活動：這一場入帳的聖誕裝飾（見「聖誕節活動」；活動沒開＝0）
    mi    jsonb := '[]'::jsonb; -- v1.4.6：背包放不下、寄到信箱的戰利品 [{ k, n, u? }]
    malog jsonb := '[]'::jsonb; -- 寄到信箱的裝備履歷（寄出後補上信件編號）
    mres  jsonb := null;
    eu    jsonb;
    sfb   bigint;               -- 全服首殺的廣播編號（第四章起，見 _sfirst）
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
    el := extract(epoch from coalesce(r.sup, now()) - r.started_at); -- v1.18.3：被新場次取代的舊場次只算到被取代為止
    -- 戰鬥時間不會比實際經過的時間長（v1.18.5 T-A25：寬限最多 15 秒且不超過經過時間的一成；固定額度 100 隨經過時間在前 300 秒內長滿）。
    --   正式服 60 天的實際場次：撿到的金幣最多只到舊上限的 32%，新上限不會裁到任何正常場次；開場立刻結算不再有收入。
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + least(15, el * 0.1));
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 * least(1, el / 300) + 2.0 * tt)); -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
        -- 全服首殺（dg.sf1 的副本）：通關判定與秒數都是伺服器的（won、開場到 lord_at），用戶端無法指定（見「全服首殺」）
        if coalesce((dg ->> 'sf1')::integer, 0) = 1 and not coalesce(r.is_test, false) then sfb := public._sfirst(r, coalesce((dg ->> 'sfm')::integer, 0)); end if;
    end if;
    -- 副本不再產出魂魄（2026-12-09 移除狩獵魂魄）：更新當下還在進行的場次如果已經記了 tc_<魂魄>，這裡直接丟掉——不進背包、不寄信、不入庫
    if exists (select 1 from jsonb_array_elements(r.loot) t(x) where (t.x ->> 0) like 'tc\_%') then
        r.loot := coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(r.loot) with ordinality t(x, i) where (t.x ->> 0) not like 'tc\_%'), '[]'::jsonb);
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        -- v1.4.6：放進背包，放不下的寄到信箱（不進暫存箱、不自動出售）
        res := public._loot_put(d, e ->> 0, (e ->> 1)::integer, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到的紫色以上裝備（門檻見 _bc_q）。放進背包或寄到信箱都算取得，只在結算時公告這一次（領信不公告）
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= public._bc_q(2) then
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
    begin xo := public._xmas_run(r, mobs, tt); exception when others then xo := 0; end; -- 聖誕裝飾：寫入失敗不影響結算
    perform public._econ(r.user_id, pecon || jsonb_build_object('pot_gold' || dim, pgold, 'runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'loot_mail' || dim, case when mres is null then 0 else 1 end, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt));
    elsif cap > 0 and g >= cap * 0.6 then -- v1.18.5：貼著上限回報（正常場次最多 32%）只記錄，不裁、不處分
        perform public._flag(r.user_id, 'gold_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt, 'el', round(el)));
    end if;
    -- v1.18.5 T-A26：精英判定數貼著上限（正常通關遠低於此：地獄最多 24／上限 33）只記錄，給 GM 查核
    declare ec numeric := public._elite_cap(case when r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg || (dg -> 'p2') else dg end, r.diff, el);
    begin
        if ec >= 10 and r.elites >= ec - 3 then
            perform public._flag(r.user_id, 'elite_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'elites', r.elites, 'cap', ec, 'el', round(el), 'won', won));
        end if;
    end;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc, 'sf', sfb, 'xo', xo,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;
create or replace function public.enhance_bless(p_uid integer, p_rev integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    d     jsonb;
    d2    jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    kind  text;
    e     integer;
    cs    jsonb;
    rate  integer;
    ng    integer;
    ns    integer;
    gold  numeric;
    q     integer;
    sh    integer := 0;
    mat   text := case when p_mode = 'b' then 'bstone' else 'stone' end;
    res   jsonb;
    win   boolean;
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if;
    if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能強化（見 gear_lock）
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if; -- 安定區不需要（也不能）用祝福強化石
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if public._bl_bag(d, mat) < ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    -- 扣材料與金幣（只扣同一種石頭：一般強化只扣強化石，祝福強化只扣祝福強化石）
    res := public._bag_take(d, mat, ns);
    if (res ->> 'n')::integer <> ns then return jsonb_build_object('ok', false, 'reason', case when p_mode = 'b' then 'bstone' else 'stone' end); end if;
    d := jsonb_set(res -> 'd', '{gold}', to_jsonb(gold - ng));
    -- 一般強化有破碎風險：先確認破碎時的精華放得下（裝備拿掉之後；不放暫存箱、不折金幣），放不下就整筆不做
    if p_mode = 'n' and rate < 100 then
        sh := case when v ? 'nb' then 0 -- T-I09：新手禮包裝備（綁定）碎裂不留破碎精華（精華可以做成能擺攤的祝福強化石）
                   when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then public._bl_shards(c, q, e) else 0 end; -- v1.13.0：測試裝備（試煉之劍、Beta 測試中的新裝備：賣價 0）碎裂不產生真的破碎精華
        if sh > 0 then
            d2 := public._bag_add(jsonb_set(d, path, 'null'::jsonb), 'shard', sh, c || '{"box": 0}'::jsonb);
            if coalesce((d2 ->> 'left')::integer, 0) > 0 or coalesce((d2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'sh', sh); end if;
        end if;
    end if;
    win := rate >= 100 or random() * 100 < rate;
    if win then
        d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1))); sh := 0;
    elsif p_mode = 'n' then
        if sh > 0 then d := d2 -> 'd'; else d := jsonb_set(d, path, 'null'::jsonb); end if;
    end if; -- 祝福強化失敗：裝備原樣（不破碎、不降級）
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win, 'mode', p_mode, 'sh', sh));
    end if;
    if p_mode = 'b' then
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'bstone_out:enhance', ns, case when win then 'benh_ok|q' else 'benh_fail|q' end || q, 1));
    else
        perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || q, 1, 'shard_in|q' || q, sh));
    end if;
    if rate < 100 or q >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when p_mode = 'b' then (case when win then 'benh_ok' else 'benh_fail' end) else (case when win then 'enh_ok' else 'enh_fail' end) end,
            'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate, 'mode', p_mode, 'sh', sh, 'mat', ns))));
    end if;
    perform public._bl_log(uid, 'save', 'enh', p_mode, v ->> 'k', p_uid, q, e, win, p_mode = 'n' and not win, sh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    if public._bc_enh(e + 1, win) then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', q, 'to', e + 1, 'ok', win, 'gone', p_mode = 'n' and not win, 'bless', p_mode = 'b'));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', sh, 'rev', r + 1, 'data', d, 'bc', bc);
end $$;
create or replace function public.enhance_item(p_uid integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rate_w integer[] := array[100, 100, 100, 100, 100, 100, 70, 60, 50, 40, 30, 20, 10, 5, 1];
    rate_a integer[] := array[100, 100, 100, 100, 100, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1];
    stones integer[] := array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80];
    golds  integer[] := array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000];
    uid   uuid := auth.uid();
    p     public.profiles;
    d     jsonb;
    r     integer;
    path  text[];
    v     jsonb;
    w     jsonb;
    kind  text;
    e     integer;
    rate  integer;
    ng    integer;
    ns    integer;
    have  integer;
    gold  numeric;
    i     integer;
    c     integer;
    tk    integer;
    win   boolean;
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._bl_real(p.role) then return public.enhance_bless(p_uid, p_rev, 'n'); end if; -- v1.9.0：祝福強化開放後，舊版用戶端的一般強化也照新規則（爆裝留下破碎精華）
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    -- 找裝備：先找背包，再找身上
    select array['bag', (x.idx - 1)::text], x.val into path, v
        from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality x(val, idx)
        where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    if path is null then
        select array['eq', x.slot], x.val into path, v
            from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) x(slot, val)
            where jsonb_typeof(x.val) = 'object' and x.val ->> 'u' = p_uid::text limit 1;
    end if;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if public._frozen(uid, p_uid) then return jsonb_build_object('ok', false, 'reason', 'frozen'); end if; -- 回收案件凍結中的裝備不能強化（v1.0.5）
    if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能強化（見 gear_lock）
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := case when jsonb_typeof(v -> 'e') = 'number' then greatest(0, floor((v ->> 'e')::numeric)::integer) else 0 end;
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    rate := case when kind = 'weapon' then rate_w[e + 1] else rate_a[e + 1] end;
    ng := golds[e + 1]; ns := stones[e + 1];
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select coalesce(sum(case when jsonb_typeof(sx.x -> 'n') = 'number' then (sx.x ->> 'n')::integer else 1 end), 0) into have
        from jsonb_array_elements(d -> 'bag') sx(x) where jsonb_typeof(sx.x) = 'object' and sx.x ->> 'k' = 'stone';
    if have < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    -- 扣強化石（從背包前面的堆疊開始扣）與金幣
    c := ns;
    for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
        exit when c <= 0;
        w := d -> 'bag' -> i;
        continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> 'stone';
        have := case when jsonb_typeof(w -> 'n') = 'number' then (w ->> 'n')::integer else 1 end;
        tk := least(c, have); c := c - tk;
        if have - tk <= 0 then d := jsonb_set(d, array['bag', i::text], 'null'::jsonb);
        else d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have - tk)); end if;
    end loop;
    d := jsonb_set(d, '{gold}', to_jsonb(gold - ng));
    -- 擲骰（安定值內成功率是 100，一定成功）
    win := rate >= 100 or random() * 100 < rate;
    if win then d := jsonb_set(d, path, jsonb_set(v, '{e}', to_jsonb(e + 1)));
    else d := jsonb_set(d, path, 'null'::jsonb); end if;
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    if rate < 100 then
        insert into public.audit_log (actor, action, target, detail)
            values (uid, 'enhance', uid, jsonb_build_object('k', v ->> 'k', 'u', p_uid, 'from', e, 'rate', rate, 'success', win));
    end if;
    -- 資產監控（v1.0.5）：每日彙總（金幣與強化石消耗、各品質成功／失敗次數）；有風險的強化（或紫裝以上）另外寫裝備履歷
    tk := coalesce(((select gc.v from public.game_config gc where gc.k = 'loot') -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    perform public._econ(uid, jsonb_build_object('gold_out:enhance', ng, 'stone_out:enhance', ns, case when win then 'enh_ok|q' else 'enh_fail|q' end || tk, 1));
    if rate < 100 or tk >= 3 then
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', case when win then 'enh_ok' else 'enh_fail' end, 'k', v ->> 'k', 'u', p_uid, 'e', case when win then e + 1 else e end, 'ref', jsonb_build_object('from', e, 'rate', rate))));
    end if;
    -- 世界廣播：強化成功達到 +10 以上（門檻見 _bc_enh；舊規則是挑戰 +8 以上、不論成敗）
    if public._bc_enh(e + 1, win) then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', tk, 'to', e + 1, 'ok', win, 'gone', not win));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d, 'bc', bc);
end $$;
create or replace function public.raid_end(p_room uuid, p_res text, p_t integer, p_act jsonb, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._raid_cfg();
    lc   jsonb := public._cfg();
    r    public.raid_rooms;
    m    public.raid_members;
    b    jsonb;
    env0 text := public._raid_env();
    el   numeric;
    nr   integer; wins integer; fails integer; okv integer; nt integer; eq integer;
    d    jsonb; rv integer;
    w    public.raid_week;
    fr   integer; ex integer;
    cost numeric := 0; cur text := null; bal numeric;
    dg   jsonb; it text; q integer;
    put  jsonb; mi jsonb := '[]'::jsonb; ml jsonb;
    bag  jsonb; bx jsonb; bec jsonb := '{}'::jsonb;
    res  jsonb; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if p_res is null or p_res not in ('win', 'fail') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 房間
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into r from public.raid_rooms where id = p_room and env = env0 for update;
    if not found or r.state = 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select * into m from public.raid_members where room = p_room and user_id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if m.res is not null then return m.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid)); end if;
    if m.left_at is not null then return jsonb_build_object('ok', false, 'reason', 'left'); end if;
    b := c -> 'boss' -> r.boss;
    if jsonb_typeof(b) is distinct from 'object' or jsonb_typeof(b -> 'pq') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 設定漏填＝不發
    el := extract(epoch from (now() - r.started_at));
    if p_res = 'win' and el < coalesce((b ->> 'tmin')::numeric, 60) and r.result is null then
        perform public._flag(uid, 'raid_early', 2, p_room::text, jsonb_build_object('el', el));
        return jsonb_build_object('ok', false, 'reason', 'early');
    end if;
    if p_res = 'win' and r.result is null and el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then p_res := 'fail'; end if; -- 超過時限才回報的通關不算
    if m.vote is null then
        update public.raid_members set vote = p_res, voted_at = now(), seen_at = now(),
            act = (select coalesce(jsonb_agg(distinct t.n), '[]'::jsonb) from (select case when jsonb_typeof(x) = 'number' then floor((x #>> '{}')::numeric)::integer end as n
                from jsonb_array_elements(case when jsonb_typeof(p_act) = 'array' then p_act else '[]'::jsonb end) e(x)) t where t.n between 0 and 7),
            st = public._raid_st(p_act, p_t)
            where room = p_room and user_id = uid;
        m.vote := p_res;
    end if;
    select count(*) filter (where x.left_at is null), count(*) filter (where x.vote = 'win'), count(*) filter (where x.vote = 'fail'), count(*),
           count(*) filter (where x.vote = 'fail' and x.voted_at < r.started_at + make_interval(secs => coalesce((b ->> 'tmin')::numeric, 60)))
        into nr, wins, fails, nt, eq from public.raid_members x where x.room = p_room and (x.left_at is null or x.vote is not null);
    nt := nt - eq; fails := fails - eq; -- v1.18.5 T-A27：還不可能通關之前就回報失敗＝放棄（等同離開），不再算票
    if r.result is null then
        if wins > 0 and r.first_win is null then r.first_win := now(); update public.raid_rooms set first_win = now() where id = p_room; end if;
        -- v1.18.5 T-A27：nt＝還在隊上的人＋已經回報的人（回報後才離開的也算一票；提早放棄的不算）。
        --   過半數回報失敗才失敗；過半數回報通關才通關；沒有人回報失敗時的平手（例如兩人隊另一人當掉）等 10 秒算通關；
        --   通關與失敗票數相同（說法衝突）算失敗：不發獎勵、也不扣次數——寧可這一場白打，也不讓一個人的說法換到獎勵
        if nt <= 0 or fails * 2 > nt or (fails > 0 and wins = fails and wins + fails = nt) then r.result := 'fail';
        elsif wins * 2 > nt or (fails = 0 and wins * 2 >= nt and r.first_win < now() - interval '10 seconds') then
            r.result := 'win';
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 2, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if; -- v1.18.3：1 → 2
            -- v1.18.3：通關快得不合理（低於 log.fast 秒，預設 150；伺服器經過的秒數）→ 安全事件（事件中心＋營運警報；只記錄，不影響這一場的判定與獎勵）
            if el < coalesce((c -> 'log' ->> 'fast')::numeric, 150) then
                perform public._sec_event('raid_fast', uid, '團本通關快得不合理', jsonb_build_object('msg', '團本 ' || r.boss || ' 開戰 ' || round(el) || ' 秒就判定通關（' || wins || '/' || nr || ' 人回報通關）', 'room', p_room, 'boss', r.boss, 'el', round(el), 'wins', wins, 'n', nr), 2);
            end if;
        elsif el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then r.result := 'fail';
        end if;
        if r.result is not null then update public.raid_rooms set result = r.result, state = 'done', ended_at = now() where id = p_room; end if;
    end if;
    if r.result is null and m.vote = 'fail' then -- v1.18.5 T-A27：放棄的人自己先結算（失敗），隊伍照常繼續
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    if r.result is null then return jsonb_build_object('ok', true, 'wait', true); end if;
    if r.result = 'fail' then
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- v3 無獎勵挑戰：開戰時就決定這一場沒有團本獎勵——照常參與通關判定、傷害統計與異常標記，不發戰利品與金幣袋、不扣次數、不扣鑽石
    if m.rw = 'none' then
        res := jsonb_build_object('win', true, 'norw', true, 'items', '[]'::jsonb);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- 通關：有沒有實際參與。v1.18.5 T-A27：只看「其他」回報通關的隊員，至少 2 人、而且不到一半看到這個人有參與才算掛機
    --   （兩人隊裡一個人的說法不能讓隊友拿不到獎勵；自己那一票不算）
    select count(*) filter (where x.act @> to_jsonb(m.slot::integer)), count(*) into okv, ex from public.raid_members x where x.room = p_room and x.vote = 'win' and x.user_id <> uid;
    if ex >= 2 and okv * 2 < ex then
        res := jsonb_build_object('win', true, 'afk', true, 'items', '[]'::jsonb);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    if env0 = 'prod' and rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    fr := greatest(coalesce((c ->> 'free')::integer, 0), 0);
    ex := least(greatest(coalesce((c ->> 'extra')::integer, 0), 0), coalesce(jsonb_array_length(c -> 'price'), 0));
    insert into public.raid_week (user_id, env, wk) values (uid, env0, public._raid_wk()) on conflict do nothing;
    select * into w from public.raid_week where user_id = uid and env = env0 and wk = public._raid_wk() for update;
    if w.free >= fr then
        if w.paid >= ex or m.rw = 'free' then -- v3：開戰時用免費次數的人，不會因為結算時免費次數不夠而自動改扣鑽石
            res := jsonb_build_object('win', true, 'quota', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cost := (c -> 'price' ->> w.paid)::numeric;
        if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        bal := public._raid_dia(uid);
        if bal < cost or (m.rw = 'paid' and cost > coalesce(m.rwc, 0)) then -- 開戰後把鑽石花掉了（或追加價格比開戰時高）：這一場沒有獎勵、不扣次數
            res := jsonb_build_object('win', true, 'nodia', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cur := case when env0 = 'beta' then 'tdia' else 'dia' end;
    end if;
    -- 掉落：每人獨立擲一次（從 dg 的 src 掉落池抽；v1.13.0 的新掉落池照用戶端版本）
    dg := public._gear_g2(lc -> 'dg' -> (b ->> 'dg'), lc);
    it := public._gear_pick(coalesce(dg -> (b ->> 'src'), '[]'::jsonb), dg -> 'all', b -> 'pq', lc, coalesce(d ->> 'cls', m.cls));
    q := case when it is not null then coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) end;
    -- 通關道具（v2）：和裝備分開擲，不影響裝備機率；設定的第一列是 100% 的金幣袋，所以每次通關至少一樣（不在道具表裡的代碼不發）
    bag := coalesce((select jsonb_agg(x) from jsonb_array_elements(public._raid_bag(b -> 'bag')) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0), '[]'::jsonb);
    -- 世界廣播的來源是團本首領（rb）：dg／df 只是團本借用的掉落池（哥布林之夜・地獄），寫進廣播會顯示成錯的副本（2026-12-21 修正）
    if q >= public._bc_q(2) then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'rb', r.boss)); end if;
    if env0 = 'beta' then
        if cur is not null then update public.soul_tdia t set n = t.n - cost where t.user_id = uid; end if;
    else
        if cur is not null then d := d || jsonb_build_object('dia', bal - cost); end if;
        if it is not null then
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('raid', p_room, 'boss', r.boss))));
        end if;
        for bx in select x from jsonb_array_elements(bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|raid:' || r.boss, coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|raid:' || r.boss))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_room, 'raid:' || r.boss, 0, mi); end if;
        if it is not null or jsonb_array_length(bag) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    update public.raid_week set free = free + case when cur is null then 1 else 0 end, paid = paid + case when cur is null then 0 else 1 end, spent = spent + cost
        where user_id = uid and env = env0 and wk = public._raid_wk();
    res := jsonb_build_object('win', true, 'items', case when it is null then '[]'::jsonb else jsonb_build_array(it) end, 'bag', bag, 'cost', cost, 'cur', cur, 'test', env0 = 'beta', 'mail', ml, 'bc', bc, 't', round(el));
    update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'bag', bag, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n, 'rw', m.rw));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end
        || case when env0 = 'prod' then bec else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;
create or replace function public.wb_chest_open(p_rev integer, p_rid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); lc jsonb; d jsonb; rv integer; lg public.wb_chest_log; tc public.wb_tchest;
    tk jsonb; rl jsonb; inbag boolean; put jsonb; mi jsonb := '[]'::jsonb; it text; bx jsonb; q integer; mq integer := -1; us jsonb := '[]'::jsonb; bec jsonb := '{}'::jsonb; res jsonb; lft integer; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._wb_chest_ok(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_rid, '') !~ '^[A-Za-z0-9_-]{8,40}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 寶箱
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into lg from public.wb_chest_log where user_id = uid and rid = p_rid;
    if found then return lg.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when not coalesce((lg.res ->> 'test')::boolean, false) then d end); end if;
    -- 回村莊才能開：這個帳號在這一站有進行中的世界 BOSS 場次就不開
    if exists (select 1 from public.wb_joins j join public.wb_events e on e.id = j.ev where j.user_id = uid and e.env = env0 and e.state in ('open', 'run')) then
        return jsonb_build_object('ok', false, 'reason', 'battle');
    end if;
    lc := public._wb_chest_lc(public._cfg());
    -- 背包裡的寶箱（正式站，或 Beta 上用 GM 信件寄來的）一律走正式流程：從背包扣、開出來的東西進背包；
    -- Beta 的背包沒有寶箱時，才開 Beta 世界 BOSS 測試場給的測試帳本（只顯示結果）
    inbag := env0 = 'prod' or public._bl_bag(d, 'wbchest') > 0;
    if inbag then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        tk := public._bag_take(d, 'wbchest', 1);
        if coalesce((tk ->> 'n')::integer, 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        d := tk -> 'd';
        rl := public._wb_chest_roll(d ->> 'cls', lc);
        for it in select g #>> '{}' from jsonb_array_elements(rl -> 'gear') t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi'; us := us || coalesce(put -> 'us', '[]'::jsonb);
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
        end loop;
        if jsonb_array_length(mi) > 0 then -- 放不下：整個不開（什麼都不寫，寶箱留在背包）
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', jsonb_array_length(rl -> 'gear') + jsonb_array_length(rl -> 'bag'), 'rev', rv);
        end if;
    else
        select * into tc from public.wb_tchest where user_id = uid and opened_at is null order by id limit 1 for update;
        if not found then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        rl := public._wb_chest_roll(d ->> 'cls', lc);
    end if;
    select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into mq from jsonb_array_elements(rl -> 'gear') t(g);
    if inbag then
        lft := public._bl_bag(d, 'wbchest');
        update public.saves set data = d || jsonb_build_object('bagNew', true), rev = rv + 1, updated_at = now() where user_id = uid;
        d := d || jsonb_build_object('bagNew', true); rv := rv + 1;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'use', 'k', 'wbchest', 'ref', jsonb_build_object('rid', p_rid))));
        for it, q in select g #>> '{}', o from jsonb_array_elements(rl -> 'gear') with ordinality t(g, o) loop
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', us -> (q - 1), 'ref', jsonb_build_object('wbc', p_rid))));
            bec := bec || jsonb_build_object('gear:q' || coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) || ':0|wbc', 1);
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wbc', (bx ->> 1)::numeric);
        end loop;
        perform public._econ(uid, jsonb_build_object('wbchest_open', 1) || bec);
    else
        update public.wb_tchest set opened_at = now(), res = rl where id = tc.id;
        lft := (select count(*) from public.wb_tchest t where t.user_id = uid and t.opened_at is null);
    end if;
    for it, q in select t.g #>> '{}', t.o from jsonb_array_elements(rl -> 'gear') with ordinality t(g, o) loop -- 世界廣播：開出的紫色以上裝備
        if coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) >= public._bc_q(4) then
            bc := coalesce(public._bc_add(uid, 'drop', 'wbc:' || uid || ':' || p_rid || ':' || q, jsonb_build_object('k', it, 'q', (lc -> 'items' -> it ->> 'q')::integer, 'src', 'wbc')), bc);
        end if;
    end loop;
    res := jsonb_build_object('gear', rl -> 'gear', 'bag', rl -> 'bag', 'q', mq, 'left', lft, 'test', not inbag);
    insert into public.wb_chest_log (user_id, env, rid, res, rev) values (uid, env0, p_rid, res, rv);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_chest_open', uid, jsonb_build_object('env', env0, 'rid', p_rid, 'gear', rl -> 'gear', 'bag', rl -> 'bag', 'test', not inbag));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when inbag then d end, 'bc', bc);
end $$;
create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb; mc jsonb := '[]'::jsonb; cm bigint; i integer; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 獎勵
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into e from public.wb_events where id = p_ev and env = env0 and state = 'done';
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into w from public.wb_rewards where ev = p_ev and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if w.claimed_at is not null then return w.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv); end if;
    if e.ended_at < now() - interval '7 days' and w.chest <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if; -- 有血月古龍狩獵寶箱的獎勵沒有領取期限
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat, 'chest', w.chest, 'top', w.top);
    if env0 = 'prod' then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        for it in select g #>> '{}' from jsonb_array_elements(w.gear) t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('wb', p_ev))));
            bec := bec || jsonb_build_object('gear:q' || q || ':0|wb', coalesce((bec ->> ('gear:q' || q || ':0|wb'))::numeric, 0) + 1);
        end loop;
        for bx in select x from jsonb_array_elements(w.bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wb', coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|wb'))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_ev, 'wb', 0, mi); end if;
        -- 血月古龍狩獵寶箱：放進背包（可堆疊）；背包放不下的另外寄一封沒有期限的信（不是 48 小時的戰利品寄存信：寶箱沒開之前不能因為過期而消失）
        if w.chest > 0 then
            put := public._loot_put(d, 'wbchest', w.chest, public._wb_chest_lc(lc), mc); d := put -> 'd'; mc := put -> 'mi';
            if jsonb_array_length(mc) > 0 then
                insert into public.mails (user_id, to_name, sender, title, body, items) values (uid, d ->> 'name', '奧蘭德營運團隊', '血月古龍狩獵寶箱（代為保管）',
                    '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限；整理好背包後領取，回到村莊就能開啟。', mc) returning id into cm;
            end if;
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', 'wbchest', 'n', w.chest, 'ref', jsonb_build_object('wb', p_ev, 'mail', cm))));
            bec := bec || jsonb_build_object('wbchest_in|wb', w.chest);
        end if;
        if jsonb_array_length(w.gear) > 0 or jsonb_array_length(w.bag) > 0 or w.chest > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
        perform public._econ(uid, jsonb_build_object('wb|' || e.res, 1) || bec);
    elsif w.chest > 0 then -- Beta 站：寶箱記在測試寶箱表（不進存檔；開箱只顯示內容，見 wb_chest_open）
        for i in 1 .. least(w.chest, 5) loop
            insert into public.wb_tchest (user_id, src, ref) values (uid, 'wb', p_ev::text || ':' || i) on conflict do nothing;
        end loop;
    end if;
    -- 世界廣播：這次領到的紫色以上裝備（第幾件＝唯一鍵的一部分，同名兩件也各一則）；編號回傳給用戶端去提示大廳
    for it, i in select t.g #>> '{}', t.o::integer from jsonb_array_elements(w.gear) with ordinality t(g, o) loop
        q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
        if q >= public._bc_q(4) then bc := coalesce(public._bc_add(uid, 'drop', 'wb:' || p_ev || ':' || uid || ':' || i, jsonb_build_object('k', it, 'q', q, 'src', 'wb')), bc); end if;
    end loop;
    res := res || jsonb_build_object('cmail', cm, 'mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'bc', bc);
end $$;
create or replace function public.xmas_buy(p_id text, p_pick text, p_rev integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); c jsonb := public._cfg(); env0 text; a public.xmas_acct; it jsonb; d jsonb; rv integer;
    price integer; lim integer; k text; n integer; res jsonb; i integer; u integer; got jsonb; gear boolean; cnt integer; lid bigint; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    env0 := public._hunt_env(p.role);
    if c is null or not public._xmas_on(p.role, env0) or public._xmas_ph(xc) not in (1, 2) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select t.x into it from jsonb_array_elements(case when jsonb_typeof(xc -> 'shop') = 'array' then xc -> 'shop' else '[]'::jsonb end) t(x) where t.x ->> 'id' = p_id limit 1;
    price := (it ->> 'p')::integer; lim := coalesce((it ->> 'lim')::integer, 0);
    if it is null or price is null or price <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    -- 先鎖存檔、再鎖活動錢包（和狩獵結算的順序一樣）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or (env0 <> 'beta' and rv is distinct from p_rev) then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    insert into public.xmas_acct (user_id, env) values (uid, env0) on conflict do nothing;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0 for update;
    cnt := coalesce((a.buys ->> p_id)::integer, 0);
    if lim > 0 and cnt >= lim then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    if a.pts < price then return jsonb_build_object('ok', false, 'reason', 'pts', 'pts', a.pts); end if;
    if it ? 'pick' then
        if p_pick is null or not coalesce((xc -> 'pick' -> (it ->> 'pick')) ? p_pick, false) or not coalesce((c -> 'items' -> p_pick) ? 'sell', false) or coalesce((c -> 'items' -> p_pick ->> 'q')::integer, 0) <> 3 then
            return jsonb_build_object('ok', false, 'reason', 'bad');
        end if;
        k := p_pick; n := 1;
    elsif it ? 'box' then
        if p_pick is not null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        k := public._xmas_red(case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end, c); n := 1;
        if k is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    else
        k := it ->> 'k'; n := least(greatest(coalesce((it ->> 'n')::integer, 1), 1), 999);
        if p_pick is not null or k is null or not ((c -> 'items') ? k or (c -> 'stack') ? k) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    end if;
    gear := coalesce((c -> 'items' -> k) ? 'sell', false);
    got := jsonb_build_array(jsonb_build_array(k, n));
    if env0 <> 'beta' then
        res := public._bag_add(d, k, n, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
        if gear then -- 活動裝備綁定：nb = 2（不能擺攤、收購價 1、碎裂不留精華；伺服器的綁定判斷只看有沒有 nb）
            u := (d ->> 'uid')::integer;
            select (t.o - 1)::integer into i from jsonb_array_elements(d -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = d ->> 'uid' and t.x ->> 'k' = k limit 1;
            d := jsonb_set(d, array['bag', i::text, 'nb'], '2'::jsonb);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('k', k, 'ev', 'xmas', 'u', u, 'ref', jsonb_build_object('id', p_id))));
        end if;
        d := d || jsonb_build_object('bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    end if;
    update public.xmas_acct x set pts = x.pts - price, buys = case when lim > 0 then x.buys || jsonb_build_object(p_id, cnt + 1) else x.buys end, updated_at = now()
        where x.user_id = uid and x.env = env0 returning * into a;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, env0, 'buy', price, jsonb_build_object('id', p_id, 'k', k, 'n', n, 'u', u)) returning id into lid;
    if gear and it ? 'box' and public._bc_new() and coalesce((c -> 'items' -> k ->> 'q')::integer, 0) >= 3 then -- 世界廣播：裝備箱開出的紫色以上裝備（舊規則沒有這一則）；自選裝備是商店購買，不公告
        bc := public._bc_add(uid, 'drop', 'xm:' || lid, jsonb_build_object('k', k, 'q', (c -> 'items' -> k ->> 'q')::integer, 'src', 'xbox'));
    end if;
    perform public._econ(uid, jsonb_build_object('xmas_pts_out|' || p_id, price, 'xmas_out:' || k, n));
    return jsonb_build_object('ok', true, 'id', p_id, 'got', got, 'u', u, 'pts', a.pts, 'buys', a.buys, 'bc', bc)
        || case when env0 = 'beta' then jsonb_build_object('test', true) else jsonb_build_object('rev', rv + 1, 'data', d) end;
end $$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.4 世界公告新規則上線', true);
update public.game_config set v = jsonb_set(v, '{new,prod}', '"all"'), updated_at = now() where k = 'bc';
commit;
select (select v from public.game_config where k = 'bc') as bc, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_bc_add', '_run_drop', '_run_finish', 'enhance_bless', 'enhance_item', 'raid_end', 'wb_chest_open', 'wb_claim', 'xmas_buy', '_bc_new', '_bc_q', '_bc_enh')) as fn;
