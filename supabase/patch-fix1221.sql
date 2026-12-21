-- 2026-12-21 修正：各章節掉落品質範圍（普通 白～藍、困難 綠～紫、地獄 藍～紅）＋團本掉落廣播顯示團本名稱
-- 由 tools/gen-patch-fix1221.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 只動 game_config 'loot' 的 pe、dg.castle.pk／pl／board、qr 四個欄位，與 raid_end 函式；不動玩家存檔、裝備、機率以外的設定。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg、公開測試服 hgtxlzpjnnsxakbiwycr（兩個都要）。掉落表版本 20。

begin;
-- 1. 掉落品質範圍：困難精英不掉白裝；第三章王城回到和其他章節相同的範圍（範圍內的機率不變，超出範圍的品質歸零）；qr 記錄範圍（generator 會擋下違規的表）
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v,
    '{pe}', '[[10,1,0,0,0,0],[0,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]]'::jsonb),
    '{dg,castle,pk}', '[[0,2,1,0,0,0],[0,0,2,0.3,0,0],[0,0,3,0.45,0.05,0]]'::jsonb),
    '{dg,castle,pl}', '[[0,2,3,0,0,0],[0,0,5,0.6,0,0],[0,0,6,0.9,0.15,0]]'::jsonb),
    '{dg,castle,board}', '[{"g":[[1,2,2,1.5],[2,1,1,1]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,14],["stone",5,16],["purse2",1,6],["stone",7,12]]},{"g":[[2,2,2,1.5],[3,1,1,0.5]],"m":[["stone",5,30],["purse",1,18],["jobbook",1,15],["stone",7,14],["purse2",1,10]]},{"g":[[2,2,2,1.5],[3,1,1,0.8],[4,1,1,0.2],[5,0,1,0.3]],"m":[["stone",7,30],["purse2",1,15],["jobbook",1,15],["stone",11,20],["stone",16,14]]}]'::jsonb)
  || jsonb_build_object('qr', '[[0,2],[1,3],[2,4]]'::jsonb)
where k = 'loot' and (v->>'v')::int = 20;

-- 2. 團本結算的世界廣播：來源寫團本首領（rb），不再寫借用的掉落池（哥布林之夜・地獄）
-- @raidend-begin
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
            -- 世界廣播的來源是團本首領（rb）：dg／df 只是團本借用的掉落池（哥布林之夜・地獄），寫進廣播會顯示成錯的副本（2026-12-21 修正）
            if q >= 2 then bc := public._bc_add(uid, 'drop', 'r:' || p_room || ':' || uid, jsonb_build_object('k', it, 'q', q, 'src', 'raid', 'rb', r.boss)); end if;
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
-- @raidend-end
commit;
