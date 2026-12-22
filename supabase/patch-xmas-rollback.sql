-- 還原 patch-xmas.sql：四個既有函式回到套用前、移除活動的函式與設定（活動的資料表與玩家的寵物保留，不刪資料）
-- 由 tools/gen-patch-xmas.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要是 v1.21.0 的資料庫）。公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人確認公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off。不要在世界 BOSS 活動進行中套用。

begin;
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
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc, 'sf', sfb,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;

create or replace function public.wb_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; ev jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false, 'chest', public._wb_chest_view(uid, p.role, env0)); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900));
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and (x.ended_at > now() - interval '7 days' or r.chest > 0)), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'), 'chest', public._wb_chest_view(uid, p.role, env0));
end $$;

create or replace function public.wb_svc(p_what text, p_arg jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    h text; k public.wb_keys; c jsonb := public._wb_cfg(); env0 text; e public.wb_events; t timestamptz; id0 uuid;
begin
    begin h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-wb-key'; exception when others then h := null; end;
    if h is null or h !~ '^olw_[A-Za-z0-9_-]{43}$' then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    select * into k from public.wb_keys where hash = sha256(convert_to(h, 'UTF8')) and revoked_at is null for update;
    if not found then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    if k.last_at is null or k.last_at < now() - interval '60 seconds' then update public.wb_keys set last_at = now() where id = k.id; end if;
    env0 := k.env; -- 站別由金鑰決定（不採信請求內容）
    if p_what = 'sched' then
        update public.wb_events set state = 'void', ended_at = now() where env = env0 and ((state = 'sched' and t0 < now() - interval '4 minutes') or (state in ('open', 'run') and coalesce(st_at, t0) < now() - interval '5 minutes' and t0 < now() - interval '5 minutes'));
        if public._wb_mode(env0) <> 'off' then -- 每週場：開場前 10 分鐘建立
            t := public._wb_next(now(), env0);
            if t is not null and t - now() < interval '10 minutes' and t > now() - interval '4 minutes' then
                insert into public.wb_events (env, kind, t0, cfg) values (env0, 'weekly', t, public._wb_sim(env0)) on conflict (env, t0) do nothing;
            end if;
        end if;
        -- 'open' 但還沒有人進場、開場不到 4 分鐘：服務在「登記金鑰鏈 → 裂隙打開」之間重啟（沒有存檔點），可以重新接手，不要讓這一場作廢
        select * into e from public.wb_events w where w.env = env0 and (w.state = 'sched' or (w.state = 'open' and w.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = w.id))) order by w.t0 limit 1;
        if not found then return jsonb_build_object('ok', true, 'ev', null); end if;
        return jsonb_build_object('ok', true, 'ev', jsonb_build_object('id', e.id, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1), 'kind', e.kind), 'sim', e.cfg);
    end if;
    begin id0 := (p_arg ->> 'id')::uuid; exception when others then id0 := null; end;
    select * into e from public.wb_events where id = id0 and env = env0 for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if p_what = 'open' then
        if e.state <> 'sched' and not (e.state = 'open' and e.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = e.id)) then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        if coalesce(p_arg ->> 'secret', '') !~ '^[0-9a-f]{32,96}$' or coalesce(p_arg ->> 'anchor', '') !~ '^[0-9a-f]{32}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        update public.wb_events set state = 'open', secret = p_arg ->> 'secret', anchor = p_arg ->> 'anchor', hz = least(greatest(coalesce((p_arg ->> 'hz')::integer, 8), 1), 30), st_at = now() where id = e.id;
        return jsonb_build_object('ok', true, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1));
    elsif p_what = 'roster' then
        if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        update public.wb_events set st = jsonb_build_object('st', p_arg -> 'st', 'hp', p_arg -> 'hp', 'n', p_arg -> 'n', 't', p_arg -> 't'), st_at = now(), state = case when coalesce((p_arg ->> 'st')::integer, 0) >= 3 then 'run' else state end where id = e.id;
        return jsonb_build_object('ok', true, 'rows', coalesce((select jsonb_agg(jsonb_build_object('slot', j.slot, 'uid', j.user_id, 'name', j.name, 'cls', j.cls, 'skin', j.skin,
            'ok', j.sg = public._seat_gen(j.user_id) and not coalesce((select pf.banned from public.profiles pf where pf.id = j.user_id), true)) order by j.slot) from public.wb_joins j where j.ev = e.id), '[]'::jsonb));
    elsif p_what = 'end' then
        if jsonb_typeof(p_arg -> 'result') is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return public._wb_settle(e.id, p_arg -> 'result');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'what');
end $$;

create or replace function public._wb_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; brk integer; rl jsonb; tt jsonb; hs integer := null; hu uuid; tot numeric := 0; x numeric; lc jsonb := public._cfg();
    beams jsonb := '[]'::jsonb; bq integer; n integer := 0; ins integer; h record; bc bigint; pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer;
    chs boolean; tops integer; ch integer;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if e.state = 'done' then return jsonb_build_object('ok', true, 'dup', true, 'heart', (select w.slot from public.wb_joins w where w.ev = p_ev and w.user_id = e.heart), 'beams', coalesce(e.result -> 'beams', '[]'::jsonb)); end if;
    if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    brk := least(coalesce(jsonb_array_length(case when jsonb_typeof(p_result -> 'brk') = 'array' then p_result -> 'brk' else '[]'::jsonb end), 0), 3);
    -- 血月古龍狩獵寶箱（2026-12-21，'wb'.chest.on 這一站沒關）：討伐成功時，有效貢獻（tier ≥ 1）的每個人一個寶箱（回村莊才能開）；
    --   只有最高貢獻的那一位保留原本的現場掉寶（依階級擲 pq 與錢袋）；部位寶箱、血月之心、光柱照舊。最高貢獻＝分數（四捨五入到 0.01，和服務送給用戶端的一樣）最高、同分取位置小的
    chs := res = 'win' and public._wb_chest_mode(e.env) <> 'off';
    if chs then
        select (y ->> 'slot')::integer into tops from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y)
            where coalesce((y ->> 'tier')::integer, 0) >= 1 and exists (select 1 from public.wb_joins w where w.ev = p_ev and w.slot = (y ->> 'slot')::integer)
            order by round(coalesce((y ->> 'sc')::numeric, 0) * 100) desc, (y ->> 'slot')::integer limit 1;
    end if;
    for r in select y from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y) loop
        tier := least(greatest(coalesce((r ->> 'tier')::integer, 0), 0), 3);
        select * into j from public.wb_joins where ev = p_ev and slot = (r ->> 'slot')::integer;
        continue when not found;
        -- 藥水（2026-12-20 創辦人：由伺服器在場次結算時處理，不能靠不領獎躲掉）：不論有沒有獎勵，正式站直接從存檔扣（最多扣到背包裡有的）；Beta 只記錄
        pu := public._pots_max(null, r -> 'pots', lc);
        if pu <> '{}'::jsonb then
            if e.env = 'prod' then
                pt := '{}'::jsonb;
                select data, rev into sd, srv from public.saves where user_id = j.user_id for update;
                if found then
                    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
                        continue when pn <= 0;
                        put := public._bag_take(sd, pk, pn); sd := put -> 'd'; pn := (put ->> 'n')::integer;
                        if pn > 0 then pt := pt || jsonb_build_object(pk, pn); end if;
                    end loop;
                    if pt <> '{}'::jsonb then
                        update public.saves set data = sd, rev = srv + 1, updated_at = now() where user_id = j.user_id;
                        perform public._econ(j.user_id, (select jsonb_object_agg('pot_use:' || t.key || '|wb', t.value) from jsonb_each(pt) t));
                    end if;
                end if;
                pu := pt;
            end if;
            update public.wb_joins set pots = pu where ev = p_ev and user_id = j.user_id;
        end if;
        continue when tier < 1;
        rl := public._wb_roll(res, case when chs and j.slot is distinct from tops then 0 else tier end, brk, j.cls);
        ch := case when chs then 1 else 0 end;
        tt := (select coalesce(jsonb_agg(z.k), '[]'::jsonb) from jsonb_each(case when jsonb_typeof(p_result -> 'titles') = 'object' then p_result -> 'titles' else '{}'::jsonb end) z(k, v) where jsonb_typeof(z.v) = 'number' and (z.v #>> '{}')::integer = j.slot);
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat, chest, top) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act'), ch, chs and j.slot = tops) on conflict do nothing;
        get diagnostics ins = row_count;
        continue when ins = 0;
        n := n + 1; tot := tot + tier;
        select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into bq from jsonb_array_elements(rl -> 'gear') t2(g);
        if coalesce(bq, 0) >= 3 then beams := beams || jsonb_build_array(jsonb_build_array(j.slot, bq)); end if; -- 紫色以上：全場看得到光柱
    end loop;
    if res = 'win' and tot > 0 then -- 血月之心：全場一件，權重 討伐者 1：勇者 2：英雄 3
        x := random() * tot;
        for h in select w.slot, w.user_id, rw2.tier from public.wb_rewards rw2 join public.wb_joins w on w.ev = rw2.ev and w.user_id = rw2.user_id where rw2.ev = p_ev order by w.slot loop
            x := x - h.tier; hs := h.slot; hu := h.user_id; exit when x < 0;
        end loop;
        update public.wb_rewards set heart = true where ev = p_ev and user_id = hu;
    end if;
    if res = 'win' and n > 0 then -- 只有演練同伴的演練場（沒有真人得到獎勵）不廣播。全服廣播（world_bc，只有伺服器能寫）：幾個人、多久、血月之心落在誰身上。只在這一場所屬的站顯示；寫不進去不影響結算
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (case when e.env = 'beta' then 'beta' else 'prod' end, 'wb', 'wb:' || p_ev::text, hu,
                jsonb_build_object('c', n, 't', least(greatest(coalesce(floor((p_result ->> 't')::numeric), 0), 0), 86400)::integer, 'n', (select pf.name from public.profiles pf where pf.id = hu)))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', beams, 'n_rw', n) || case when chs then jsonb_build_object('top', tops, 'chest', true) else '{}'::jsonb end, heart = hu, ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', hu, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'brk', brk, 'titles', p_result -> 'titles', 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', hs, 'beams', beams, 'n', n, 'bc', bc, 'top', tops, 'chest', chs);
end $$;

revoke execute on function public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._wb_settle(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.wb_info(), public.wb_svc(text, jsonb) from public, anon, authenticated;
grant execute on function public.wb_info() to authenticated;
grant execute on function public.wb_svc(text, jsonb) to anon;
drop function if exists public.xmas_info(), public.xmas_donate(integer), public.xmas_buy(text, text, integer), public.xmas_box_open(), public.pet_set(text), public.xmas_test(text, integer);
drop function if exists public._xmas_cfg(), public._xmas_on(text, text), public._xmas_ph(jsonb), public._xmas_h(bigint, integer), public._xmas_seed(uuid), public._xmas_hits(uuid, integer, integer, integer),
    public._xmas_run(public.runs, integer, numeric), public._xmas_stage(jsonb, bigint), public._pet_view(uuid, text), public._xmas_boss_t(timestamptz, text), public._xmas_sim(text), public._xmas_sched(text),
    public._xmas_settle(uuid, jsonb), public._xmas_red(text, jsonb);
update public.wb_events set state = 'void', ended_at = now() where kind = 'xmas' and state in ('sched', 'open', 'run');
delete from public.game_config where k = 'xmas';
commit;
