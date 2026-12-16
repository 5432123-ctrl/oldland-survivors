-- v1.18.5 封測前安全修正的資料庫更新檔：由 tools/gen-patch-1185.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：_raid_go、_raid_auto
-- 修改（6 個函式）：run_start、_elite_cap、_run_finish、_raid_out、raid_start、raid_end
-- 不修改玩家的存檔、資產、帳號與設定。可重複執行。還原：patch-1185-rollback.sql
begin;
create or replace function public._raid_go(rid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := public._raid_cfg();
    r   public.raid_rooms; cnt integer; m record; why text;
begin
    select * into r from public.raid_rooms where id = rid for update;
    if not found or r.state <> 'open' then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    select count(*) into cnt from public.raid_members x where x.room = rid and x.live;
    if cnt < coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'few'); end if;
    for m in select x.user_id, x.name, x.ready from public.raid_members x where x.room = rid and x.live order by x.slot loop
        if not m.ready then return jsonb_build_object('ok', false, 'reason', 'unready', 'who', m.name); end if;
        if not public._raid_need(m.user_id, r.boss) then return jsonb_build_object('ok', false, 'reason', 'need', 'who', m.name); end if;
        if not public._raid_norw(m.user_id) then
            why := public._raid_can(m.user_id);
            if why is not null then return jsonb_build_object('ok', false, 'reason', why, 'who', m.name); end if;
        end if;
    end loop;
    -- v1.18.3：開戰時換一把新的頻道金鑰（戰鬥封包的簽章用）。只有開戰當下的隊員拿得到；之前在大廳離開或被踢的人手上的舊金鑰無效
    update public.raid_rooms set state = 'run', started_at = now(), touched_at = now(), n = cnt,
        key = encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex') where id = rid;
    delete from public.raid_invites where room = rid;
    -- v3：獎勵資格在開戰的這一刻決定（伺服器依本週次數、鑽石與玩家自己的選擇），記在隊員紀錄上；結算只照這份紀錄
    update public.raid_members x set rw = y.rw, rwc = case when y.rw = 'paid' then (public._raid_week(x.user_id) ->> 'cost')::numeric end
      from (select z.user_id, case when public._raid_norw(z.user_id) then public._raid_rw(z.user_id, z.pay) end as rw from public.raid_members z where z.room = rid and z.live) y
     where x.room = rid and x.user_id = y.user_id and x.live;
    return null;
end $$;

create or replace function public._raid_auto(p_room uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
    c  jsonb := public._raid_cfg();
    r  public.raid_rooms; n integer; idle numeric;
begin
    select * into r from public.raid_rooms where id = p_room;
    if not found or r.state <> 'open' or not r.auto or public._rs_lock() is not null then return; end if;
    select count(*), extract(epoch from clock_timestamp() - max(m.joined_at)) into n, idle from public.raid_members m where m.room = p_room and m.live;
    if n >= coalesce((c -> 'boss' -> r.boss ->> 'max')::integer, 4) or (n >= coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) and idle >= 12) then
        perform public._raid_go(p_room);
    end if;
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
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('dungeon', p_dungeon) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    -- 重啟前的最後一段時間（game_config 'restart' 的 lock 秒，預設 720 = 一場正常討伐）不再開新副本
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock', 'at', public._rs_lock()); end if;
    dg := c -> 'dg' -> p_dungeon;
    if dg is null or p_diff is null or p_diff < 0 or p_diff >= coalesce((dg ->> 'nd')::integer, 1) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    -- 解鎖檢查（設定 lock = true 時；GM 不受限）：困難以上要有前一個難度的通關紀錄，有 need 的副本要先通關那個副本的普通難度
    if coalesce((c ->> 'lock')::boolean, false) and p.role <> 'gm' then
        if (p_diff > 0 and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff - 1))
           or (dg ? 'need' and not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = dg ->> 'need' and f.diff = 0)) then
            return jsonb_build_object('ok', false, 'reason', 'locked');
        end if;
    end if;
    -- 進階職業（二轉）：這份設定要有開放，而且雲端存檔的一轉職業已達等級上限
    if (c -> 'job' -> 'adv' -> p_cls is not null or c -> 'job' -> 'base' -> p_cls is not null)
       and not public._job_can((select s.data from public.saves s where s.user_id = uid), p_cls, c) then
        return jsonb_build_object('ok', false, 'reason', 'cls');
    end if;
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    -- v1.18.5 T-A25：開場次數上限（10 分鐘 12 場；正式服 60 天的實際最多 4 場）。超過的不開場（這場沒有戰利品）並記錄異常
    if (select count(*) from public.runs x where x.user_id = uid and x.started_at > now() - interval '10 minutes') >= 12 then
        perform public._flag(uid, 'run_rate', 1, public._today(), jsonb_build_object('dg', p_dungeon, 'diff', p_diff));
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    -- v1.18.3：一個帳號同一時間只有一場在進行。開新的一場時，還沒結算的舊場次記下「被取代」的時間（runs.sup）：
    --   舊場次不能再擲掉落（_run_drop 拒絕），結算時的時間上限（金幣、擊殺）只算到被取代為止；已經擲到的戰利品照樣能結算或補領，正常玩家不受影響。
    --   原本同時開很多場、各自累積時間與掉落判定，可以把獎勵成倍放大。
    update public.runs set sup = now() where user_id = uid and settled_at is null and sup is null;
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg)) returning id into rid; -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public._elite_cap(p_dg jsonb, p_diff integer, p_el numeric) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
    te  numeric := greatest(coalesce(p_el, 0), 0) + 15;
    tr  numeric;               -- 隨機精英的結束時間：dg.ee（沒有就是 te）
    ts  numeric;               -- 隨機精英的開始時間：dg.es（沒有就是 90）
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
    tr := least(te, coalesce((p_dg ->> 'ee')::numeric, te));
    ts := coalesce((p_dg ->> 'es')::numeric, 90); -- dg.es：隨機精英開始出現的秒數（v16 起 54；舊設定 90）
    if ep > 0 and tr > ts then
        n := jsonb_array_length(p_dg -> 'ew');
        for i in 0 .. n - 1 loop
            a := greatest((p_dg -> 'ew' -> i ->> 0)::numeric, ts);
            b := case when i < n - 1 then (p_dg -> 'ew' -> (i + 1) ->> 0)::numeric else tr end;
            b := least(b, tr); r := (p_dg -> 'ew' -> i ->> 1)::numeric;
            if b > a then
                lam := lam + r * (b - a);
                if i = n - 1 then -- 最後一段每秒再加 ewg
                    lam := lam + coalesce((p_dg ->> 'ewg')::numeric, 0) * ((b - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2 - (a - (p_dg -> 'ew' -> i ->> 0)::numeric) ^ 2) / 2;
                end if;
            end if;
        end loop;
        lam := lam * coalesce(public._at(p_dg -> 'en', p_diff), 1) * ep;
        -- v1.18.5 T-A26：寬限從 +10 降到 +4（仍保留 5 個標準差）。正式服 60 天的實際通關：地獄最多 24 隻（上限 39 → 33）、困難最多 15 隻（30 → 24）
        return fx + floor(lam + 5 * sqrt(lam) + 4);
    end if;
    return fx;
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
    end if;
    -- 副本不再產出魂魄（2026-12-09 移除狩獵魂魄）：更新當下還在進行的場次如果已經記了 tc_<魂魄>，這裡直接丟掉——不進背包、不寄信、不入庫
    if exists (select 1 from jsonb_array_elements(r.loot) t(x) where (t.x ->> 0) like 'tc\_%') then
        r.loot := coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(r.loot) with ordinality t(x, i) where (t.x ->> 0) not like 'tc\_%'), '[]'::jsonb);
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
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
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;

create or replace function public._raid_out(p_uid uuid, p_list boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := public._raid_cfg();
    env0 text := public._raid_env();
    rm   uuid := public._raid_my(p_uid);
    ls   jsonb;
begin
    if rm is not null then
        update public.raid_members set seen_at = now() where room = rm and user_id = p_uid;
        perform public._raid_sweep(rm);
        rm := public._raid_my(p_uid);
        if rm is not null then perform public._raid_auto(rm); end if; -- v1.18.5 T-A28
    end if;
    if p_list then
        select coalesce(jsonb_agg(x.o order by x.at), '[]'::jsonb) into ls from (
            select jsonb_build_object('id', r.id, 'boss', r.boss, 'n', (select count(*) from public.raid_members m where m.room = r.id and m.live),
                'lead', (select m.name from public.raid_members m where m.room = r.id and m.user_id = r.leader)) as o, r.created_at as at
            from public.raid_rooms r where r.env = env0 and r.state = 'open' and r.pub and not r.auto and r.touched_at > now() - interval '10 minutes'
              and exists (select 1 from public.raid_members m where m.room = r.id and m.live and m.seen_at > now() - interval '25 seconds')
            order by r.created_at limit 20) x;
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'env', env0, 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'cfg', jsonb_build_object('free', c -> 'free', 'extra', c -> 'extra', 'price', c -> 'price', 'norw', public._raid_norw(p_uid),
            'boss', (select coalesce(jsonb_object_agg(t.key, jsonb_build_object('min', t.value -> 'min', 'max', t.value -> 'max', 'limit', t.value -> 'limit', 'pq', t.value -> 'pq', 'need', t.value -> 'need', 'bag', t.value -> 'bag')), '{}'::jsonb) from jsonb_each(c -> 'boss') t)),
        'unl', (select coalesce(jsonb_object_agg(t.key, public._raid_need(p_uid, t.key)), '{}'::jsonb) from jsonb_each(c -> 'boss') t),
        'week', public._raid_week(p_uid), 'room', case when rm is not null then public._raid_view(rm, p_uid) end, 'list', ls,
        'inv', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.from_name, 'boss', r.boss) order by i.id), '[]'::jsonb)
            from public.raid_invites i join public.raid_rooms r on r.id = i.room where i.to_uid = p_uid and r.env = env0 and r.state = 'open' and i.created_at > now() - interval '3 minutes'));
end $$;

create or replace function public.raid_start() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); g jsonb := public._raid_gate(uid);
    c   jsonb := public._raid_cfg();
    rid uuid; r public.raid_rooms; cnt integer; m record; why text;
begin
    if g is not null then return g; end if;
    if public._rs_lock() is not null then return jsonb_build_object('ok', false, 'reason', 'rslock'); end if;
    rid := public._raid_my(uid);
    if rid is null then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    perform public._raid_sweep(rid);
    select * into r from public.raid_rooms where id = rid for update;
    if r.state = 'run' then return public._raid_out(uid, false); end if;
    if r.state <> 'open' or r.leader <> uid then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    g := public._raid_go(rid);
    if g is not null then return g; end if;
    return public._raid_out(uid, false);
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
    if env0 = 'beta' then
        if cur is not null then update public.soul_tdia t set n = t.n - cost where t.user_id = uid; end if;
    else
        if cur is not null then d := d || jsonb_build_object('dia', bal - cost); end if;
        if it is not null then
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('raid', p_room, 'boss', r.boss))));
            if q >= 2 then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'dg', b ->> 'dg', 'df', (b ->> 'df')::integer)); end if;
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

revoke execute on function public._raid_go(uuid) from public, anon, authenticated;
revoke execute on function public._raid_auto(uuid) from public, anon, authenticated;
commit;
notify pgrst, 'reload schema';
