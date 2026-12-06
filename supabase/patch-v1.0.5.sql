-- OLDLAND Survivors 資料庫更新：v1.0.5 資產監控・回收・經濟統計。由 tools/gen-patch-105.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號或既有設定：
--   新增 asset_log／econ_daily／econ_snap／asset_flags／recall_cases／recall_items／recall_comps 七張資料表（用戶端讀不到）、
--   game_config 'assets'（exec = "tester"：回收／凍結／返還只能作用在測試帳號，營運確認後才改成 "all"）與 GM 專用函式；
--   下列既有函式只多了「在同一筆交易裡順手記一筆履歷／彙總」與「凍結中的裝備不能強化、販售」，回傳內容與規則不變：
--   save_put、enhance_item、run_drop、_run_finish、run_settle、run_respin、tester_supply、mail_claim、shop_buy、shop_sell
--   最後替既有裝備建立基準（標成「舊版資產」，不捏造來源）。不回收任何裝備、不發放任何補償。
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
            -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
            perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix));
            perform public._save_track(uid, s.data, d);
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
    perform public._save_track(uid, s.data, d); -- 資產監控（v1.0.5）：只有金幣或道具欄有變動時才會寫入
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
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
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d);
end $$;
revoke execute on function public._enh_clamp(jsonb, jsonb), public.enhance_item(integer, integer) from public, anon;
grant execute on function public.enhance_item(integer, integer) to authenticated;

create or replace function public.run_drop(p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    return res;
end $$;

create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer) returns jsonb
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
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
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
    for e in select t2.x from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        res := public._bag_add(d, e ->> 0, (e ->> 1)::integer, c);
        d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer; sold := sold + (res ->> 'sold')::numeric;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（背包與暫存箱都滿而折成金幣的記 autosell）
            alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0,
                'ev', case when (res ->> 'sold')::numeric > 0 then 'autosell' else case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end end,
                'u', case when (res ->> 'sold')::numeric > 0 then null else res -> 'd' -> 'uid' end,
                'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
        end if;
    end loop;
    if st > 0 then
        res := public._bag_add(d, 'stone', st, c);
        d := res -> 'd'; boxed := boxed + (res ->> 'boxed')::integer;
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 then d := d || jsonb_build_object('bagNew', true); end if;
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
    dim := '|' || r.dungeon || '@' || r.diff; mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, jsonb_build_object('runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'gold_in:autosell' || dim, sold, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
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
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'job', jsum));
end $$;

create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    won boolean := coalesce(p_won, false);
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    -- 通關了但終局王的掉落沒送到伺服器（當下斷線）：時間夠就在這裡補擲，討伐寶箱不會因此消失
    -- 全服重啟後才送來的結算（還沒重新載入的分頁、斷線後補結算）：已記錄的戰利品、金幣與經驗照常發放；
    -- 終局王沒有在重啟前倒下（伺服器沒有紀錄）就不算通關——不補擲終局王掉落、不發通關獎勵
    if won and r.lords = 0 and public._rs_stale() then won := false; end if;
    if won and r.lords = 0 then perform public._run_drop(uid, p_run, 'lord'); end if;
    res := public._run_finish(p_run, d, p_gold, p_t, won, p_first, p_kills);
    update public.saves set data = res -> 'd', rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', res -> 'd', 'sum', res -> 'sum');
end $$;

create or replace function public.run_respin(p_run uuid, p_rev integer, p_pay text default 'gold') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    p    public.profiles;
    r    public.runs;
    d    jsonb;
    rv   integer;
    cost numeric;
    have numeric;
    wh   integer;
    don  boolean;
    lim  integer;
    pay  text := coalesce(p_pay, 'gold');
    fld  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if pay not in ('gold', 'dia') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.lords < 1 or r.board is null or jsonb_typeof(r.board) <> 'array' or jsonb_array_length(r.board) = 0 then return jsonb_build_object('ok', false, 'reason', 'noboard'); end if;
    don := coalesce((c -> 'dia' ->> 'on') = 'all' or ((c -> 'dia' ->> 'on') = 'tester' and p.role in ('tester', 'gm')), false); -- 沒有設定 = 不開放
    lim := case when don then greatest(coalesce((c -> 'dia' ->> 'n')::integer, 0), coalesce((c ->> 'respin')::integer, 0)) else coalesce((c ->> 'respin')::integer, 0) end;
    if r.spins >= lim then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    if pay = 'gold' then
        if r.spins >= coalesce((c ->> 'respin')::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if; -- 金幣只能付第 2 次
        cost := public._at(c -> 'dg' -> r.dungeon -> 'spin', r.diff); fld := 'gold';
    else
        if not don then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        cost := public._at(c -> 'dg' -> r.dungeon -> 'spind' -> r.spins, r.diff); fld := 'dia';
    end if;
    if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    have := case when jsonb_typeof(d -> fld) = 'number' then (d ->> fld)::numeric else 0 end;
    if have < cost then return jsonb_build_object('ok', false, 'reason', fld); end if;
    wh := public._loot_pick(r.board, 2, '[]'::jsonb, '{}'::jsonb);
    update public.runs set spins = spins + 1,
        loot = loot || jsonb_build_array(jsonb_build_array(r.board -> wh ->> 0, (r.board -> wh ->> 1)::integer, 2))
        where id = p_run;
    d := jsonb_set(d, array[fld], to_jsonb(have - cost));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._econ(uid, jsonb_build_object('spins|' || r.dungeon || '@' || r.diff, 1, 'wheel_in:' || fld || '|' || r.dungeon || '@' || r.diff, cost)); -- 資產監控（v1.0.5）：小瑪莉收入
    if pay = 'dia' then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'dia_spin', uid, jsonb_build_object('run', p_run, 'cost', cost, 'spin', r.spins + 2, 'left', have - cost));
    end if;
    return jsonb_build_object('ok', true, 'wheel', wh, 'cost', cost, 'pay', pay, 'spins', r.spins + 1, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.tester_supply(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    u0  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    u0 := coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer end, 0);
    d := public._bag_add(d, 't_blade', 1, c) -> 'd';
    d := public._bag_add(d, 't_guard', 1, c) -> 'd';
    d := public._bag_add(d, 'stone', 300, c) -> 'd';
    d := d || jsonb_build_object('gold', coalesce((d ->> 'gold')::numeric, 0) + 50000, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tester_supply', uid, null);
    -- 資產監控（v1.0.5）
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'supply', 'k', t.x ->> 'k', 'u', t.x -> 'u')) from public._inv(d) t(x)
        where t.x ->> 'k' in ('t_blade', 't_guard') and public._ju(t.x) > u0));
    perform public._econ(uid, jsonb_build_object('gold_in:supply', 50000, 'stone_in:supply', 300));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.mail_claim(p_ids bigint[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    d    jsonb;
    rv   integer;
    m    public.mails;
    res  jsonb;
    got  jsonb := '[]'::jsonb;
    need integer := 0;
    tried integer := 0;
    alog  jsonb := '[]'::jsonb;
    mgold numeric := 0;
    mdia  numeric := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 先鎖存檔、再鎖信（順序固定，不會互卡）
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for m in select * from public.mails where user_id = uid and id = any(coalesce(p_ids, '{}')) and deleted_at is null and claimed_at is null
             and jsonb_array_length(items) > 0 order by created_at, id for update loop
        tried := tried + 1;
        res := public._mail_give(d, m.items, c);
        if (res ->> 'ok')::boolean then
            -- 資產監控（v1.0.5）：附件裡的裝備記下入帳的識別碼（比領取前的配號大的就是這封信放進來的）
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id, 'batch', m.batch_id))) from public._inv(res -> 'd') t(x)
                where (c -> 'items' -> (t.x ->> 'k')) ? 'sell' and public._ju(t.x) > coalesce(case when jsonb_typeof(d -> 'uid') = 'number' then (d ->> 'uid')::numeric end, 0)), '[]'::jsonb);
            mgold := mgold + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'gold'), 0);
            mdia := mdia + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(m.items) t(x) where t.x ->> 'k' = 'dia'), 0);
            d := res -> 'd';
            update public.mails set claimed_at = now(), read_at = coalesce(read_at, now()) where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', m.items));
        else
            need := greatest(need, (res ->> 'need')::integer);
        end if;
    end loop;
    if tried = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if jsonb_array_length(got) = 0 then return jsonb_build_object('ok', false, 'reason', 'room', 'need', need); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_claim', uid, jsonb_build_object('rev', rv + 1, 'mails', got));
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:mail', mgold, 'dia_in:mail', mdia, 'mail_claims', jsonb_array_length(got)));
    return jsonb_build_object('ok', true, 'got', got, 'need', need, 'rev', rv + 1, 'data', d);
end $$;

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
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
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
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'rev', rv + 1, 'data', d);
end $$;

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
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）
    frz   integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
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
        if public._frozen(uid, u) then frz := frz + 1; continue; end if; -- 回收案件凍結中的裝備不能賣（v1.0.5）
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        total := total + price; n := n + 1;
        alog := alog || jsonb_build_array(jsonb_build_object('ev', 'sell', 'k', v ->> 'k', 'u', u, 'e', coalesce(v -> 'e', '0'::jsonb), 'ref', jsonb_build_object('gold', price)));
        if coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0) >= 3 or v ? 'e' then note := note || jsonb_build_array(v); end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', case when frz > 0 then 'frozen' else 'noitem' end); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('bag', bag, 'gold', gold + total);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    if jsonb_array_length(note) > 0 then
        insert into public.audit_log (actor, action, target, detail) values (uid, 'shop_sell', uid, jsonb_build_object('rev', rv + 1, 'gold', total, 'items', note));
    end if;
    perform public._alog(uid, alog);
    perform public._econ(uid, jsonb_build_object('gold_in:shop_sell', total, 'shop_sell_n', n));
    return jsonb_build_object('ok', true, 'n', n, 'gold', total, 'rev', rv + 1, 'data', d);
end $$;

-- ───────────────────────── 資產監控・回收・經濟統計（v1.0.5） ─────────────────────────
-- 目的：正式營運前把「誰有什麼、從哪裡來、去了哪裡」記在伺服器，GM 可以查詢、偵測異常、回收與補償。
-- 原則（效能）：
--   * 全部在伺服器完成，寫入都搭在既有的交易裡（結算、強化、買賣、領信…）：用戶端不多送任何請求，戰鬥中的請求頻率不變。
--   * 不記錄移動、攻擊、受傷、一般怪物死亡、撿金幣；戰鬥只在結算時記一筆摘要（econ_daily 的每日彙總）。
--   * 只有「裝備」的取得／強化／銷毀／交易／回收寫履歷（asset_log）；經濟統計是每日彙總（econ_daily），查詢不用掃歷史。
--   * 異常掃描（_asset_scan）與持有量統計只在 GM 開啟管理介面時執行，唯讀存檔、不鎖任何玩家資料；一般玩家讀不到這些資料表。
--   * 監控本身出錯不會影響遊戲：_alog／_econ／_flag／_save_track 內部吃掉所有例外（寧可少記一筆，不能讓結算失敗）。
-- 裝備識別碼：帳號 + 存檔內的實體編號 u（_bag_add 由 save.uid 遞增配發，同一帳號內不重複；裝備不能交易，所以 帳號+u 就是全服唯一）。
-- 設定 game_config 'assets'：
--   exec       回收／凍結／返還可以作用的對象：'tester' = 只能對測試玩家與 GM 的帳號執行（測試期間）；'all' = 所有帳號（營運確認後才開）
--   gold_hi／q3_hi／q4_hi／lucky   統計型異常的門檻（金幣持有、紫裝／紅裝持有件數、24 小時內取得紫裝以上件數）
--   keep_days  白／綠裝履歷保留天數（藍裝以上、回收與返還紀錄永久保留）
insert into public.game_config (k, v) values ('assets', '{"exec": "tester", "gold_hi": 1000000, "q3_hi": 8, "q4_hi": 4, "lucky": 4, "keep_days": 90}'::jsonb) on conflict (k) do nothing;

-- 裝備履歷。ev：drop 怪物掉落／wheel 討伐寶箱（免費）／spin 討伐寶箱（付費）／mail 郵件附件／buy 商店購買／supply 測試補給／
--   legacy 舊版資產（v1.0.5 之前就持有，沒有履歷）／enh_ok 強化成功／enh_fail 強化失敗（銷毀）／sell 賣給商人／autosell 背包與暫存箱都滿，結算時自動折成金幣／
--   gone 從存檔消失（用戶端本機賣出或舊版流程）／recall GM 回收／return GM 返還
create table if not exists public.asset_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    ev      text not null,
    k       text not null,
    u       integer,
    q       smallint,
    e       smallint not null default 0,
    env     text,                -- prod／beta（請求來自哪個站）
    role    text,                -- 當下的角色：player／tester／gm
    ref     jsonb                -- 佐證：{ run, dg, diff } / { mail } / { from, rate } / { gold } / { case }
);
create index if not exists asset_log_item on public.asset_log (user_id, u);
create index if not exists asset_log_at on public.asset_log (at);

-- 每日經濟彙總（台灣時間的日期）。m = 指標、dim = 細項（例如 goblin@2）。同一天同一指標只有一列，數值累加。
create table if not exists public.econ_daily (
    day  date not null,
    env  text not null,
    role text not null,
    m    text not null,
    dim  text not null default '',
    v    numeric not null default 0,
    primary key (day, env, role, m, dim)
);
-- 全服持有量快照（每天一列，GM 開啟經濟頁時更新；同一天內 10 分鐘更新一次）
create table if not exists public.econ_snap (
    day date primary key,
    at  timestamptz not null default now(),
    v   jsonb not null
);

-- 異常紀錄。sev 風險：1 低（統計註記）2 中 3 高。同一個帳號・種類・dkey 只有一列（重複發生累加 n、更新 last_at 與證據）。
-- state：open 待處理／watch 觀察中／ok 已確認沒問題。異常不等於作弊：這裡只記錄，不會自動回收或停權。
create table if not exists public.asset_flags (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    last_at    timestamptz not null default now(),
    user_id    uuid,
    kind       text not null,
    sev        smallint not null default 1,
    dkey       text not null default '',
    n          integer not null default 1,
    detail     jsonb,
    state      text not null default 'open' check (state in ('open', 'watch', 'ok')),
    note       text,
    handled_by uuid,
    handled_at timestamptz
);
create unique index if not exists asset_flags_key on public.asset_flags (user_id, kind, dkey);
create index if not exists asset_flags_open on public.asset_flags (state, sev desc, last_at desc);

-- 回收案件。state：draft 已建立（只有清單，玩家不受影響）／frozen 已凍結（清單上的裝備不能強化、不能賣）／done 已執行／void 已作廢
create table if not exists public.recall_cases (
    id         bigint generated always as identity primary key,
    title      text not null,
    reason     text not null,
    filter     jsonb not null,
    comp       jsonb not null default '{}'::jsonb,   -- 補償規則 { dia: { "3": 50 }, gold: { "3": 0 }, enh: true }
    mail       jsonb not null default '{}'::jsonb,   -- 補償信 { sender, title, body }
    state      text not null default 'draft' check (state in ('draft', 'frozen', 'done', 'void')),
    created_by uuid,
    created_at timestamptz not null default now(),
    done_by    uuid,
    done_at    timestamptz,
    sum        jsonb
);
-- 案件裡的每一件裝備。item = 原始資料（含強化等級），回收後留在這裡，不刪除；返還時照這份還回去。
-- state：listed 列入／frozen 凍結／recalled 已回收／missing 執行時已不在（玩家已賣掉或強化失敗，不回收也不補償）／returned 已返還／void 案件作廢
create table if not exists public.recall_items (
    id      bigint generated always as identity primary key,
    case_id bigint not null references public.recall_cases (id),
    user_id uuid not null,
    loc     text not null,       -- bag／eq／box／wh／mail（未領郵件）／run（未結算場次）
    pos     text not null,       -- 存檔內：u；mail：信件編號；run：場次編號
    k       text not null,
    u       integer,
    q       smallint,
    e       smallint not null default 0,
    n       integer not null default 1,
    item    jsonb not null,
    src     text,                -- 建立案件當下查到的取得來源（asset_log 的 ev；pending = 尚未入帳）
    got_at  timestamptz,
    comp    jsonb,               -- 這一件的補償 { dia, gold, stone }
    state   text not null default 'listed' check (state in ('listed', 'frozen', 'recalled', 'missing', 'returned', 'void')),
    at      timestamptz,
    ret_by  uuid,
    ret_at  timestamptz,
    ret_u   integer
);
create unique index if not exists recall_items_key on public.recall_items (case_id, user_id, loc, pos, k);
-- 同一件裝備同時只能在一個進行中的案件裡（不會被兩個案件各回收／補償一次）
create unique index if not exists recall_items_live on public.recall_items (user_id, u, k) where state in ('listed', 'frozen') and u is not null;
create index if not exists recall_items_frozen on public.recall_items (user_id, u) where state = 'frozen';
-- 每個案件每位玩家只發一次補償（主鍵擋重複）
create table if not exists public.recall_comps (
    case_id    bigint not null references public.recall_cases (id),
    user_id    uuid not null,
    items      jsonb not null,
    mail_id    bigint,
    at         timestamptz not null default now(),
    revoked_at timestamptz,
    primary key (case_id, user_id)
);
alter table public.asset_log    enable row level security;
alter table public.econ_daily   enable row level security;
alter table public.econ_snap    enable row level security;
alter table public.asset_flags  enable row level security;
alter table public.recall_cases enable row level security;
alter table public.recall_items enable row level security;
alter table public.recall_comps enable row level security;
revoke all on public.asset_log, public.econ_daily, public.econ_snap, public.asset_flags, public.recall_cases, public.recall_items, public.recall_comps from anon, authenticated;

-- ── 內部：記錄（都不會丟出例外）
-- 寫裝備履歷。p_rows = [{ ev, k, u, e, ref }, …]，一次寫完。
create or replace function public._alog(p_uid uuid, p_rows jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare c jsonb;
begin
    if p_uid is null or p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then return; end if;
    begin
        c := public._cfg();
        insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
            select p_uid, t.x ->> 'ev', t.x ->> 'k', (t.x ->> 'u')::integer, (c -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint,
                   coalesce((t.x ->> 'e')::smallint, 0), public._client() ->> 'ch', (select p.role from public.profiles p where p.id = p_uid), t.x -> 'ref'
            from jsonb_array_elements(p_rows) with ordinality t(x, i) where t.x ->> 'k' is not null order by t.i;
    exception when others then null;
    end;
end $$;

-- 累加每日彙總。p_m = { "指標|細項": 數值, … }（沒有 | 就是沒有細項）；0 與 null 不寫。依鍵排序寫入，同時結算的玩家不會互相死結。
create or replace function public._econ(p_uid uuid, p_m jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    if p_m is null or jsonb_typeof(p_m) <> 'object' then return; end if;
    begin
        insert into public.econ_daily as d (day, env, role, m, dim, v)
            select (now() at time zone 'Asia/Taipei')::date, public._client() ->> 'ch', coalesce((select p.role from public.profiles p where p.id = p_uid), 'player'),
                   split_part(t.k, '|', 1), split_part(t.k, '|', 2), (t.v #>> '{}')::numeric
            from jsonb_each(p_m) t(k, v) where jsonb_typeof(t.v) = 'number' and (t.v #>> '{}')::numeric <> 0 order by t.k
            on conflict (day, env, role, m, dim) do update set v = d.v + excluded.v;
    exception when others then null;
    end;
end $$;

-- 記一筆異常（同帳號・種類・dkey 已經有就累加）。已經被 GM 標記過的狀態不會被改掉。
create or replace function public._flag(p_uid uuid, p_kind text, p_sev integer, p_dkey text, p_detail jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.asset_flags as f (user_id, kind, sev, dkey, detail) values (p_uid, p_kind, p_sev, coalesce(p_dkey, ''), p_detail)
            on conflict (user_id, kind, dkey) do update set n = f.n + 1, last_at = now(), detail = excluded.detail, sev = greatest(f.sev, excluded.sev);
    exception when others then null;
    end;
end $$;
create or replace function public._today() returns text
language sql stable set search_path = '' as $$ select to_char(now() at time zone 'Asia/Taipei', 'YYYY-MM-DD') $$;

-- 這件裝備是不是被回收案件凍結（凍結中不能強化、不能賣）
create or replace function public._frozen(p_uid uuid, p_u integer) returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.recall_items i where i.user_id = p_uid and i.u = p_u and i.state = 'frozen')
$$;

-- 強化到 +p_e 累計花掉的金幣與強化石（和 enhance_item 的 golds／stones 同一份表；武器與防具相同）
create or replace function public._enh_spent(p_e integer) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'gold', coalesce((select sum(t.g) from unnest(array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000]) with ordinality t(g, i) where t.i <= p_e), 0),
        'stone', coalesce((select sum(t.s) from unnest(array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80]) with ordinality t(s, i) where t.i <= p_e), 0))
$$;

-- save_put 用：存檔寫入前後的差異。金幣在用戶端的增減（使用金幣袋、洗點…）記進每日彙總；藍裝以上從存檔消失記一筆履歷（gone）。
-- 只有金幣或道具欄真的有變動時才會計算與寫入；一般的存檔（設定、位置、技能配點）不產生任何額外寫入。
create or replace function public._save_track(p_uid uuid, p_old jsonb, p_new jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb;
    g0   numeric;
    g1   numeric;
    gone jsonb;
begin
    begin
        if (p_new -> 'gold') is distinct from (p_old -> 'gold') then
            g0 := case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
            g1 := case when jsonb_typeof(p_new -> 'gold') = 'number' then (p_new ->> 'gold')::numeric else 0 end;
            perform public._econ(p_uid, jsonb_build_object(case when g1 > g0 then 'gold_in:client' else 'gold_out:client' end, abs(g1 - g0)));
        end if;
        if (p_new -> 'bag') is distinct from (p_old -> 'bag') or (p_new -> 'eq') is distinct from (p_old -> 'eq') or (p_new -> 'box') is distinct from (p_old -> 'box') then
            c := public._cfg();
            select jsonb_agg(jsonb_build_object('ev', 'gone', 'k', o.x ->> 'k', 'u', o.x -> 'u', 'e', coalesce(o.x -> 'e', '0'::jsonb))) into gone
                from public._inv(p_old) o(x)
                where coalesce((c -> 'items' -> (o.x ->> 'k') ->> 'q')::integer, 0) >= 2 and (c -> 'items' -> (o.x ->> 'k')) ? 'sell'
                  and not exists (select 1 from public._inv(p_new) w(x) where w.x ->> 'u' = o.x ->> 'u' and w.x ->> 'k' = o.x ->> 'k');
            if gone is not null then perform public._alog(p_uid, gone); end if;
        end if;
    exception when others then null;
    end;
end $$;

-- 帳號擁有的全部道具實體與所在位置（背包、身上、暫存箱、倉庫）
create or replace function public._inv_loc(p_d jsonb) returns table (loc text, pos text, x jsonb)
language sql immutable set search_path = '' as $$
    select 'bag', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'eq', t.k, t.x from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) t(k, x) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'box', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
    union all select 'wh', (t.i - 1)::text, t.x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'wh') = 'array' then p_d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i) where jsonb_typeof(t.x) = 'object' and t.x ? 'k'
$$;
-- 安全地把道具的 u 轉成整數（不是整數回 null）
create or replace function public._ju(p_x jsonb) returns integer
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_x -> 'u') = 'number' and (p_x ->> 'u') ~ '^[0-9]{1,9}$' then (p_x ->> 'u')::integer end
$$;

-- 基準：把目前所有存檔裡「還沒有任何履歷」的裝備記成舊版資產（legacy）。不捏造來源；
-- 只有在場次紀錄（runs，只保留 3 天）裡這個帳號、這種裝備剛好只有一筆、帳號也只持有一件時，才把那一場附在 ref 當佐證（from_run）。
-- v1.0.5 更新檔執行一次；可重複執行（已有履歷的不會再寫）。回傳寫了幾筆。
create or replace function public._asset_baseline() returns integer
language sql security definer set search_path = '' as $$
    with c as (select v from public.game_config where k = 'loot'),
    it as (select s.user_id, t.x ->> 'k' as k, public._ju(t.x) as u, coalesce(case when jsonb_typeof(t.x -> 'e') = 'number' then (t.x ->> 'e')::numeric end, 0)::smallint as e,
                  (c.v -> 'items' -> (t.x ->> 'k') ->> 'q')::smallint as q, count(*) over (partition by s.user_id, t.x ->> 'k') as held
           from public.saves s cross join c cross join lateral public._inv_all(s.data) t(x) where (c.v -> 'items' -> (t.x ->> 'k')) ? 'sell'),
    rn as (select r.user_id, e.x ->> 0 as k, count(*) as n, min(r.id::text) as run, min(r.dungeon) as dg, min(r.diff) as diff, min((e.x ->> 2)::integer) as src, min(r.settled_at) as at
           from public.runs r cross join lateral jsonb_array_elements(r.loot) e(x) where r.settled_at is not null group by 1, 2),
    ins as (insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref)
        select it.user_id, 'legacy', it.k, it.u, it.q, it.e, null, (select p.role from public.profiles p where p.id = it.user_id),
               case when it.held = 1 and rn.n = 1 then jsonb_build_object('from_run', true, 'run', rn.run, 'dg', rn.dg, 'diff', rn.diff, 'src', rn.src, 'at', rn.at) end
        from it left join rn on rn.user_id = it.user_id and rn.k = it.k
        where it.u is not null and not exists (select 1 from public.asset_log a where a.user_id = it.user_id and a.u = it.u and a.k = it.k)
        returning 1)
    select count(*)::integer from ins
$$;

-- ── 異常掃描：唯讀掃過所有存檔，把結果寫進 asset_flags。只由 GM 介面觸發（gm_scan），不在任何玩家的請求裡執行。回傳 { found, pruned }
create or replace function public._asset_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
    r    record;
    cnt  integer := 0;
    prn  integer := 0;
    xn   integer;
begin
    if c is null then return jsonb_build_object('found', 0, 'pruned', 0); end if;
    for r in
        with it as (select s.user_id, s.data, l.loc, l.x, l.x ->> 'k' as k, public._ju(l.x) as u,
                           (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer as q, (c -> 'items' -> (l.x ->> 'k')) ? 'sell' as gear,
                           (c -> 'items' -> (l.x ->> 'k')) is not null or (c -> 'val') ? (l.x ->> 'k') or (c -> 'stack') ? (l.x ->> 'k') as known,
                           greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then (l.x ->> 'n')::numeric end, 1), 1) as amt,
                           coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then (l.x ->> 'e')::numeric end, 0) as e
                    from public.saves s cross join lateral public._inv_loc(s.data) l)
        -- 重複識別碼（同一個存檔裡兩個道具用同一個 u）
        select it.user_id, 'dup_uid' as kind, 3 as sev, 'u' || it.u as dkey, jsonb_build_object('u', it.u, 'items', jsonb_agg(jsonb_build_object('k', it.k, 'loc', it.loc, 'e', it.e))) as detail
            from it where it.u is not null group by it.user_id, it.u having count(*) > 1
        union all -- 識別碼超過存檔的配號計數（不是伺服器配出來的）
        select it.user_id, 'uid_ahead', 2, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'uid', it.data -> 'uid') from it
            where it.u is not null and it.u > coalesce(case when jsonb_typeof(it.data -> 'uid') = 'number' then (it.data ->> 'uid')::numeric end, 0)
        union all -- 不存在的道具
        select it.user_id, 'unknown_item', 2, it.k || '@' || it.loc, jsonb_build_object('k', it.k, 'loc', it.loc, 'n', sum(it.amt)) from it where not it.known group by it.user_id, it.k, it.loc
        union all -- 還沒開放的品質
        select it.user_id, 'locked_q', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q) from it where it.gear and it.q > coalesce((c ->> 'qmax')::integer, 5)
        union all -- 強化等級異常：超過 +15、不是整數、或不能強化的裝備有強化值
        select it.user_id, 'enh_bad', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'e', it.e) from it
            where it.e > 15 or it.e <> floor(it.e) or (it.e > 0 and not exists (select 1 from public.enh_items ei where ei.k = it.k))
        union all -- 堆疊數量超過上限
        select it.user_id, 'stack_bad', 2, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'n', it.amt, 'max', coalesce((c -> 'stack' ->> it.k)::numeric, 1)) from it
            where it.amt > coalesce((c -> 'stack' ->> it.k)::numeric, 1)
        union all -- 藍裝以上卻沒有任何履歷（基準之後取得的裝備都應該有）
        select it.user_id, 'no_origin', 2, 'u' || it.u, jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q, 'e', it.e) from it
            where it.gear and it.q >= 2 and it.u is not null and not exists (select 1 from public.asset_log l where l.user_id = it.user_id and l.u = it.u and l.k = it.k)
        union all -- 持有件數偏高（統計註記）
        select it.user_id, 'gear_count', 1, 'q' || it.q, jsonb_build_object('q', it.q, 'n', count(*)) from it where it.gear and it.q >= 3 group by it.user_id, it.q
            having count(*) >= coalesce((a ->> (case when it.q = 3 then 'q3_hi' else 'q4_hi' end))::integer, 8)
        union all -- 倉庫格數超過上限
        select s.user_id, 'wh_over', 2, '', jsonb_build_object('n', jsonb_array_length(s.data -> 'wh'), 'max', coalesce((c ->> 'wh')::integer, 96)) from public.saves s
            where jsonb_typeof(s.data -> 'wh') = 'array' and jsonb_array_length(s.data -> 'wh') > coalesce((c ->> 'wh')::integer, 96)
        union all -- 金幣持有偏高（統計註記）
        select s.user_id, 'gold_high', 1, '', jsonb_build_object('gold', s.data -> 'gold') from public.saves s
            where jsonb_typeof(s.data -> 'gold') = 'number' and (s.data ->> 'gold')::numeric >= coalesce((a ->> 'gold_hi')::numeric, 1000000)
        union all -- 鑽石比「郵件領到的」還多（鑽石只能從郵件取得）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0)) from public.saves s
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0)
        union all -- 通關時間比終局王出場還早
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.secs < 600
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4)
    loop
        perform public._flag(r.user_id, r.kind, r.sev, r.dkey, r.detail); cnt := cnt + 1;
    end loop;
    -- 保留期限：白／綠裝的履歷超過 keep_days 天就清掉（藍裝以上、回收／返還永久保留）；已確認沒問題的低風險異常保留 180 天
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics prn = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics xn = row_count;
    update public.game_config gc set v = gc.v || jsonb_build_object('scan_at', now(), 'scan_n', cnt), updated_at = now() where gc.k = 'assets';
    return jsonb_build_object('found', cnt, 'pruned', prn + xn);
end $$;

-- ── 回收：比對、補償計算
-- 依條件找出裝備。p_f = { user: 帳號, roles: ["player"], q: [3], k: ["g_belt3"], src: ["drop", "legacy", …], from, to, emin, emax }（都可省略）
-- 涵蓋背包、身上、暫存箱、倉庫、未領郵件的附件、未結算場次的戰利品。src／got_at 來自履歷的第一筆取得紀錄；沒有履歷 = legacy（舊版資產）。
create or replace function public._recall_match(p_f jsonb) returns table (user_id uuid, role text, name text, loc text, pos text, k text, u integer, q integer, e integer, n integer, item jsonb, src text, got_at timestamptz)
language sql stable security definer set search_path = '' as $$
    with c as (select gc.v from public.game_config gc where gc.k = 'loot'),
    pr as (select p.id, p.role, coalesce(p.name, s.data ->> 'name') as name, s.data from public.profiles p left join public.saves s on s.user_id = p.id
           where (p_f ->> 'user' is null or p.id = (p_f ->> 'user')::uuid) and (jsonb_typeof(p_f -> 'roles') is distinct from 'array' or p_f -> 'roles' ? p.role)),
    inv as (
        select pr.id, pr.role, pr.name, l.loc, coalesce(public._ju(l.x)::text, l.pos) as pos, l.x, null::timestamptz as t0 from pr cross join lateral public._inv_loc(coalesce(pr.data, '{}'::jsonb)) l
        union all
        select pr.id, pr.role, pr.name, 'mail', m.id::text, jsonb_build_object('k', me.x ->> 'k', 'n', me.x -> 'n'), m.created_at
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null cross join lateral jsonb_array_elements(m.items) me(x)
        union all
        select pr.id, pr.role, pr.name, 'run', r.id::text, jsonb_build_object('k', re.k, 'n', re.amt), r.started_at
            from pr join public.runs r on r.user_id = pr.id and r.settled_at is null
            cross join lateral (select t.x ->> 0 as k, sum((t.x ->> 1)::integer) as amt from jsonb_array_elements(r.loot) t(x) group by 1) re),
    it as (select inv.id, inv.role, inv.name, inv.loc, inv.pos, inv.x, inv.t0, inv.x ->> 'k' as k, case when inv.loc in ('mail', 'run') then null else public._ju(inv.x) end as u,
                  (c.v -> 'items' -> (inv.x ->> 'k') ->> 'q')::integer as q,
                  coalesce(case when jsonb_typeof(inv.x -> 'e') = 'number' then floor((inv.x ->> 'e')::numeric) end, 0)::integer as e,
                  case when inv.loc in ('mail', 'run') then greatest(coalesce((inv.x ->> 'n')::integer, 1), 1) else 1 end as amt
           from inv cross join c where (c.v -> 'items' -> (inv.x ->> 'k')) ? 'sell'),
    og as (select it.*, case when it.loc in ('mail', 'run') then 'pending' else coalesce(a.ev, 'legacy') end as src, coalesce(a.at, it.t0) as got_at
           from it left join lateral (select l.ev, coalesce((l.ref ->> 'at')::timestamptz, case when l.ev = 'legacy' then null else l.at end) as at from public.asset_log l
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return') order by l.id limit 1) a on true)
    select og.id, og.role, og.name, og.loc, og.pos, og.k, og.u, og.q, og.e, og.amt, og.x, og.src, og.got_at from og
    where (jsonb_typeof(p_f -> 'q') is distinct from 'array' or p_f -> 'q' @> to_jsonb(og.q))
      and (jsonb_typeof(p_f -> 'k') is distinct from 'array' or p_f -> 'k' ? og.k)
      and (jsonb_typeof(p_f -> 'src') is distinct from 'array' or p_f -> 'src' ? og.src)
      and (p_f ->> 'from' is null or og.got_at >= (p_f ->> 'from')::timestamptz)
      and (p_f ->> 'to' is null or og.got_at <= (p_f ->> 'to')::timestamptz)
      and (p_f ->> 'emin' is null or og.e >= (p_f ->> 'emin')::integer)
      and (p_f ->> 'emax' is null or og.e <= (p_f ->> 'emax')::integer)
      and (og.loc in ('mail', 'run') or og.u is not null)
$$;

-- 一件（p_n 件同樣的）裝備的補償。規則 p_r = { dia: { "品質": 每件鑽石 }, gold: { "品質": 每件金幣 }, enh: true 退還強化花掉的金幣與強化石 }
create or replace function public._recall_comp(p_r jsonb, p_q integer, p_e integer, p_n integer) returns jsonb
language sql immutable set search_path = '' as $$
    select jsonb_build_object(
        'dia', floor(greatest(coalesce((p_r -> 'dia' ->> p_q::text)::numeric, 0), 0)) * p_n,
        'gold', floor(greatest(coalesce((p_r -> 'gold' ->> p_q::text)::numeric, 0), 0)) * p_n + case when coalesce((p_r ->> 'enh')::boolean, false) then (public._enh_spent(p_e) ->> 'gold')::numeric * p_n else 0 end,
        'stone', case when coalesce((p_r ->> 'enh')::boolean, false) then (public._enh_spent(p_e) ->> 'stone')::numeric * p_n else 0 end)
$$;
-- 補償合計 → 郵件附件
create or replace function public._comp_items(p_dia numeric, p_gold numeric, p_stone numeric) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('k', t.k, 'n', t.amt) order by t.o), '[]'::jsonb)
    from (values (1, 'dia', coalesce(p_dia, 0)), (2, 'gold', coalesce(p_gold, 0)), (3, 'stone', coalesce(p_stone, 0))) t(o, k, amt) where t.amt > 0
$$;
-- 回收能不能作用在這個案件的帳號：設定 assets.exec = 'all' 才能動一般玩家；'tester'（預設）只能動測試玩家／GM
create or replace function public._recall_gate(p_case bigint) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester') = 'all'
        or not exists (select 1 from public.recall_items i left join public.profiles p on p.id = i.user_id where i.case_id = p_case and coalesce(p.role, 'player') not in ('tester', 'gm'))
$$;

-- ── GM API（全部先檢查 is_gm()；用戶端只是介面）
-- 玩家資產：貨幣、JOB、全部道具（含位置、識別碼、強化、取得來源與時間、是否凍結）、未領郵件、未結算場次、最近履歷、異常、回收紀錄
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
    return jsonb_build_object('id', pf.id, 'name', coalesce(pf.name, sv.data ->> 'name'), 'role', pf.role, 'banned', pf.banned, 'created', pf.created_at, 'seen', pf.last_seen,
        'rev', sv.rev, 'upd', sv.updated_at, 'gold', coalesce(sv.data -> 'gold', '0'::jsonb), 'dia', coalesce(sv.data -> 'dia', '0'::jsonb), 'wins', sv.data -> 'wins',
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, c -> 'job')) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb));
end $$;

-- 一件裝備的完整履歷（帳號 + u）
create or replace function public.gm_asset_log(p_user uuid, p_u integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.role, a.ref from public.asset_log a
        where a.user_id = p_user and a.u = p_u order by a.id limit 200) x), '[]'::jsonb);
end $$;

-- 異常清單。p_state：open／watch／ok／all。回傳 { scan_at, counts: { "open:3": n, … }, rows: [...] }
create or replace function public.gm_flags(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('scan_at', (select gc.v -> 'scan_at' from public.game_config gc where gc.k = 'assets'),
        'counts', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.sev desc, x.last_at desc) from (
            select f.sev, f.last_at, jsonb_build_object('id', f.id, 'at', f.at, 'last', f.last_at, 'user', f.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'role', coalesce(p.role, 'player'),
                'kind', f.kind, 'sev', f.sev, 'n', f.n, 'detail', f.detail, 'state', f.state, 'note', f.note, 'by', h.name, 'hat', f.handled_at) as j
            from public.asset_flags f left join public.profiles p on p.id = f.user_id left join public.profiles h on h.id = f.handled_by
            where coalesce(p_state, 'open') = 'all' or f.state = coalesce(p_state, 'open')
            order by f.sev desc, f.last_at desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb));
end $$;

-- 標記異常的處理狀態（open／watch／ok）與備註
create or replace function public.gm_flag_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fl public.asset_flags;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'watch', 'ok') or char_length(coalesce(p_note, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.asset_flags set state = p_state, note = nullif(btrim(coalesce(p_note, '')), ''), handled_by = auth.uid(), handled_at = now() where id = p_id returning * into fl;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'flag_set', fl.user_id, jsonb_build_object('id', fl.id, 'kind', fl.kind, 'state', p_state, 'note', fl.note));
    return jsonb_build_object('ok', true);
end $$;

-- 立刻掃描一次異常（順便清過期的低價值紀錄）
create or replace function public.gm_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return public._asset_scan() || jsonb_build_object('ok', true);
end $$;

-- 全服經濟：目前持有量（依角色分開；10 分鐘內重複查詢用同一份快照）＋最近 p_days 天的每日彙總＋異常與回收摘要
create or replace function public.gm_econ(p_days integer default 7) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    nd   integer := least(greatest(coalesce(p_days, 7), 1), 60);
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if not found or sn.at < now() - interval '10 minutes' then
        select coalesce(jsonb_object_agg(z.role, z.j), '{}'::jsonb) into hold from (
            select p.role, jsonb_build_object('n', count(*), 'saves', count(s.user_id),
                'gold', coalesce(sum(case when jsonb_typeof(s.data -> 'gold') = 'number' then (s.data ->> 'gold')::numeric else 0 end), 0),
                'dia', coalesce(sum(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end), 0),
                'stone', coalesce(sum(i.stone), 0), 'jobbook', coalesce(sum(i.jobbook), 0),
                'gear', jsonb_build_array(coalesce(sum(i.q0), 0), coalesce(sum(i.q1), 0), coalesce(sum(i.q2), 0), coalesce(sum(i.q3), 0), coalesce(sum(i.q4), 0), coalesce(sum(i.q5), 0)),
                'owners', jsonb_build_array(count(*) filter (where i.q0 > 0), count(*) filter (where i.q1 > 0), count(*) filter (where i.q2 > 0), count(*) filter (where i.q3 > 0), count(*) filter (where i.q4 > 0), count(*) filter (where i.q5 > 0))) as j
            from public.profiles p left join public.saves s on s.user_id = p.id
            left join lateral (select
                sum(case when t.x ->> 'k' = 'stone' then greatest(coalesce(case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::numeric end, 1), 1) else 0 end) as stone,
                sum(case when t.x ->> 'k' = 'jobbook' then greatest(coalesce(case when jsonb_typeof(t.x -> 'n') = 'number' then (t.x ->> 'n')::numeric end, 1), 1) else 0 end) as jobbook,
                count(*) filter (where g.gear and g.q = 0) as q0, count(*) filter (where g.gear and g.q = 1) as q1, count(*) filter (where g.gear and g.q = 2) as q2,
                count(*) filter (where g.gear and g.q = 3) as q3, count(*) filter (where g.gear and g.q = 4) as q4, count(*) filter (where g.gear and g.q = 5) as q5
                from public._inv_all(coalesce(s.data, '{}'::jsonb)) t(x)
                cross join lateral (select (c -> 'items' -> (t.x ->> 'k')) ? 'sell' as gear, (c -> 'items' -> (t.x ->> 'k') ->> 'q')::integer as q) g) i on true
            group by p.role) z;
        insert into public.econ_snap (day, at, v) values (d0, now(), hold) on conflict (day) do update set at = excluded.at, v = excluded.v;
        select * into sn from public.econ_snap es where es.day = d0;
    end if;
    return jsonb_build_object('now', now(), 'day', d0, 'hold', sn.v, 'hold_at', sn.at,
        'snaps', coalesce((select jsonb_agg(jsonb_build_object('day', es.day, 'v', es.v) order by es.day) from public.econ_snap es where es.day > d0 - nd), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_array(ed.day, ed.env, ed.role, ed.m, ed.dim, ed.v) order by ed.day desc, ed.m, ed.dim, ed.env, ed.role) from public.econ_daily ed where ed.day > d0 - nd), '[]'::jsonb),
        'pending', (select jsonb_build_object('mails', count(*),
            'gold', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'gold')), 0),
            'dia', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'dia')), 0))
            from public.mails m where m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0),
        'flags', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'state', r.state, 'at', coalesce(r.done_at, r.created_at), 'sum', r.sum) order by r.id desc) from public.recall_cases r), '[]'::jsonb),
        'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'));
end $$;

-- 回收預覽（唯讀，不寫任何資料）：符合條件的裝備清單、每位玩家與全服的補償合計
create or replace function public.gm_recall_preview(p_filter jsonb, p_comp jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ft jsonb := coalesce(p_filter, '{}'::jsonb);
    rl jsonb := coalesce(p_comp, '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return (with mt as (select t.*, public._recall_comp(rl, t.q, t.e, t.n) as comp,
                              exists (select 1 from public.recall_items i where i.user_id = t.user_id and i.u = t.u and i.k = t.k and i.state in ('listed', 'frozen')) as busy
                       from public._recall_match(ft) t),
        us as (select mt.user_id, min(mt.name) as name, min(mt.role) as role, sum(mt.n) as cnt, sum((mt.comp ->> 'dia')::numeric) as dia, sum((mt.comp ->> 'gold')::numeric) as gold, sum((mt.comp ->> 'stone')::numeric) as stone from mt group by mt.user_id)
        select jsonb_build_object(
            'items', coalesce((select jsonb_agg(jsonb_build_object('user', mt.user_id, 'name', mt.name, 'role', mt.role, 'loc', mt.loc, 'pos', mt.pos, 'k', mt.k, 'u', mt.u, 'q', mt.q, 'e', mt.e, 'n', mt.n,
                'src', mt.src, 'at', mt.got_at, 'comp', mt.comp, 'busy', mt.busy) order by mt.role, mt.name, mt.user_id, mt.k, mt.pos) from mt), '[]'::jsonb),
            'users', coalesce((select jsonb_agg(jsonb_build_object('user', us.user_id, 'name', us.name, 'role', us.role, 'n', us.cnt, 'dia', us.dia, 'gold', us.gold, 'stone', us.stone) order by us.role, us.name) from us), '[]'::jsonb),
            'total', (select jsonb_build_object('n', coalesce(sum(us.cnt), 0), 'users', count(*), 'dia', coalesce(sum(us.dia), 0), 'gold', coalesce(sum(us.gold), 0), 'stone', coalesce(sum(us.stone), 0)) from us),
            'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester')));
end $$;

-- 建立回收案件：把符合條件的裝備列成清單（draft）。這一步不動任何玩家資料。回傳 { ok, id, n } 或 { ok: false, reason: bad | none | overlap }
create or replace function public.gm_recall_create(p_title text, p_reason text, p_filter jsonb, p_comp jsonb, p_mail jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm  uuid := auth.uid();
    ft  jsonb := coalesce(p_filter, '{}'::jsonb);
    rl  jsonb := coalesce(p_comp, '{}'::jsonb);
    ml  jsonb := coalesce(p_mail, '{}'::jsonb);
    cid bigint;
    cnt integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_title, ''))) not between 1 and 40 or char_length(btrim(coalesce(p_reason, ''))) not between 1 and 300
       or char_length(coalesce(ml ->> 'title', '')) > 40 or char_length(coalesce(ml ->> 'body', '')) > 1000 or char_length(coalesce(ml ->> 'sender', '')) > 20 then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    insert into public.recall_cases (title, reason, filter, comp, mail, created_by) values (btrim(p_title), btrim(p_reason), ft, rl, ml, gm) returning id into cid;
    begin
        insert into public.recall_items (case_id, user_id, loc, pos, k, u, q, e, n, item, src, got_at, comp)
            select cid, t.user_id, t.loc, t.pos, t.k, t.u, t.q, t.e, t.n, t.item, t.src, t.got_at, public._recall_comp(rl, t.q, t.e, t.n) from public._recall_match(ft) t;
        get diagnostics cnt = row_count;
    exception when unique_violation then
        raise exception 'overlap' using errcode = 'P0001'; -- 有裝備已經在另一個進行中的案件裡：整個建立動作復原
    end;
    if cnt = 0 then raise exception 'none' using errcode = 'P0001'; end if;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_create', jsonb_build_object('case', cid, 'title', btrim(p_title), 'reason', btrim(p_reason), 'filter', ft, 'comp', rl, 'n', cnt));
    return jsonb_build_object('ok', true, 'id', cid, 'n', cnt);
exception when sqlstate 'P0001' then
    return jsonb_build_object('ok', false, 'reason', sqlerrm);
end $$;

-- 案件清單（新的在前）與單一案件的內容
create or replace function public.gm_recall_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'),
        'rows', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'reason', r.reason, 'state', r.state, 'at', r.created_at, 'by', coalesce(p.name, 'GM'), 'done_at', r.done_at, 'sum', r.sum,
            'n', (select coalesce(sum(i.n), 0) from public.recall_items i where i.case_id = r.id), 'users', (select count(distinct i.user_id) from public.recall_items i where i.case_id = r.id)) order by r.id desc)
            from public.recall_cases r left join public.profiles p on p.id = r.created_by), '[]'::jsonb));
end $$;
create or replace function public.gm_recall_get(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare rc public.recall_cases;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    return jsonb_build_object('ok', true, 'id', rc.id, 'title', rc.title, 'reason', rc.reason, 'state', rc.state, 'filter', rc.filter, 'comp', rc.comp, 'mail', rc.mail, 'at', rc.created_at, 'done_at', rc.done_at, 'sum', rc.sum,
        'by', (select coalesce(p.name, 'GM') from public.profiles p where p.id = rc.created_by), 'done_by', (select coalesce(p.name, 'GM') from public.profiles p where p.id = rc.done_by),
        'gate', public._recall_gate(rc.id), 'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'user', i.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'role', coalesce(p.role, 'player'), 'loc', i.loc, 'pos', i.pos, 'k', i.k, 'u', i.u, 'q', i.q, 'e', i.e, 'n', i.n,
            'src', i.src, 'got', i.got_at, 'comp', i.comp, 'state', i.state, 'at', i.at, 'ret_at', i.ret_at, 'ret_u', i.ret_u) order by p.role, p.name, i.user_id, i.id)
            from public.recall_items i left join public.profiles p on p.id = i.user_id where i.case_id = rc.id), '[]'::jsonb),
        'comps', coalesce((select jsonb_agg(jsonb_build_object('user', cp.user_id, 'name', coalesce(p.name, '（尚未建立角色）'), 'items', cp.items, 'mail', cp.mail_id, 'at', cp.at, 'revoked', cp.revoked_at,
            'claimed', (select m.claimed_at from public.mails m where m.id = cp.mail_id)) order by p.name) from public.recall_comps cp left join public.profiles p on p.id = cp.user_id where cp.case_id = rc.id), '[]'::jsonb));
end $$;

-- 凍結／解除凍結：清單上的裝備不能強化、不能賣（仍可穿戴與搬移）。回傳 { ok, n } 或 { ok: false, reason: gone | state | gate }
create or replace function public.gm_recall_freeze(p_id bigint, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    rc  public.recall_cases;
    cnt integer;
    frz boolean := coalesce(p_on, true);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state <> (case when frz then 'draft' else 'frozen' end) then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    update public.recall_items ri set state = case when frz then 'frozen' else 'listed' end where ri.case_id = p_id and ri.state in ('listed', 'frozen');
    get diagnostics cnt = row_count;
    update public.recall_cases set state = case when frz then 'frozen' else 'draft' end where id = p_id;
    insert into public.audit_log (actor, action, detail) values (auth.uid(), case when frz then 'recall_freeze' else 'recall_unfreeze' end, jsonb_build_object('case', p_id, 'n', cnt));
    return jsonb_build_object('ok', true, 'n', cnt);
end $$;

-- 作廢還沒執行的案件（解除凍結，清單保留作紀錄）
create or replace function public.gm_recall_void(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rc public.recall_cases;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state not in ('draft', 'frozen') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    update public.recall_items ri set state = 'void' where ri.case_id = p_id and ri.state in ('listed', 'frozen');
    update public.recall_cases set state = 'void', done_by = auth.uid(), done_at = now() where id = p_id;
    insert into public.audit_log (actor, action, detail) values (auth.uid(), 'recall_void', jsonb_build_object('case', p_id));
    return jsonb_build_object('ok', true);
end $$;

-- 執行回收。p_confirm 必須是 'RECALL <案件編號>'。同一個交易裡：鎖案件 → 逐位玩家鎖存檔、備份、拿掉裝備（原始資料留在 recall_items）、存檔版本 +1 →
-- 寄補償信（每位玩家一封）→ 案件標成 done。任何一步失敗整個復原；案件只能執行一次（第二次回 state）。
-- 存檔版本 +1 之後，玩家還開著的舊畫面下一次存檔／結算會拿到 conflict／stale 並同步成伺服器的進度；save_put 的存檔檢查也不收比雲端多的裝備，
-- 所以回收掉的裝備不會被舊的用戶端寫回來。執行時已經不在玩家身上的（已賣掉、強化失敗）標成 missing：不回收、不補償。
-- 回傳 { ok: true, recalled, missing, users, dia, gold, stone } 或 { ok: false, reason: gone | state | confirm | gate }
create or replace function public.gm_recall_exec(p_id bigint, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm    uuid := auth.uid();
    c     jsonb := public._cfg();
    rc    public.recall_cases;
    usr   uuid;
    it    public.recall_items;
    d     jsonb;
    rv    integer;
    has   boolean;
    v     jsonb;
    idx   integer;
    slot  text;
    hit   boolean;
    chg   boolean;
    nn    integer;
    ne    integer;
    logs  jsonb;
    cmp   jsonb;
    its   jsonb;
    bid   bigint;
    mid   bigint;
    tname text;
    n_ok  integer := 0;
    n_ms  integer := 0;
    n_us  integer := 0;
    t_d   numeric := 0;
    t_g   numeric := 0;
    t_s   numeric := 0;
    u_d   numeric;
    u_g   numeric;
    u_s   numeric;
    snd   text;
    ttl   text;
    bdy   text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state not in ('draft', 'frozen') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if p_confirm is distinct from 'RECALL ' || p_id then return jsonb_build_object('ok', false, 'reason', 'confirm'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    snd := coalesce(nullif(btrim(coalesce(rc.mail ->> 'sender', '')), ''), '奧蘭德營運團隊');
    ttl := coalesce(nullif(btrim(coalesce(rc.mail ->> 'title', '')), ''), left(rc.title, 40));
    bdy := btrim(coalesce(rc.mail ->> 'body', ''));
    for usr in select distinct ri.user_id from public.recall_items ri where ri.case_id = p_id and ri.state in ('listed', 'frozen') order by 1 loop
        select s.data, s.rev into d, rv from public.saves s where s.user_id = usr for update; -- 先鎖存檔，再鎖信與場次（和 mail_claim／run_settle 同樣的順序）
        has := found; chg := false; logs := '[]'::jsonb; u_d := 0; u_g := 0; u_s := 0;
        for it in select * from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state in ('listed', 'frozen') order by ri.id loop
            hit := false; nn := it.n; v := null; idx := null; slot := null;
            if it.loc = 'mail' then
                select coalesce(sum((me.x ->> 'n')::integer), 0) into nn from public.mails m cross join lateral jsonb_array_elements(m.items) me(x)
                    where m.id = it.pos::bigint and m.user_id = usr and m.claimed_at is null and m.deleted_at is null and me.x ->> 'k' = it.k;
                if nn > 0 then
                    update public.mails m set items = (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) from jsonb_array_elements(m.items) with ordinality t(x, i) where t.x ->> 'k' <> it.k)
                        where m.id = it.pos::bigint and m.user_id = usr and m.claimed_at is null;
                    hit := true;
                end if;
            elsif it.loc = 'run' then
                select coalesce(sum((re.x ->> 1)::integer), 0) into nn from public.runs r cross join lateral jsonb_array_elements(r.loot) re(x)
                    where r.id = it.pos::uuid and r.user_id = usr and r.settled_at is null and re.x ->> 0 = it.k;
                if nn > 0 then
                    update public.runs r set loot = (select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) from jsonb_array_elements(r.loot) with ordinality t(x, i) where t.x ->> 0 <> it.k)
                        where r.id = it.pos::uuid and r.user_id = usr and r.settled_at is null;
                    hit := true;
                end if;
            elsif has then -- 存檔裡的裝備：用 u 與 k 找（建立案件之後玩家可能把它在背包／身上／倉庫之間搬過）
                select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) with ordinality t(x, i)
                    where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                if idx is not null then d := jsonb_set(d, array['bag', idx::text], 'null'::jsonb); hit := true; end if;
                if not hit then
                    select t.kk, t.x into slot, v from jsonb_each(case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else '{}'::jsonb end) t(kk, x)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if slot is not null then d := jsonb_set(d, array['eq', slot], 'null'::jsonb); hit := true; end if;
                end if;
                if not hit then
                    select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, i)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if idx is not null then d := jsonb_set(d, '{box}', (d -> 'box') - idx); hit := true; end if;
                end if;
                if not hit then
                    select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
                        where jsonb_typeof(t.x) = 'object' and public._ju(t.x) = it.u and t.x ->> 'k' = it.k limit 1;
                    if idx is not null then d := jsonb_set(d, '{wh}', (d -> 'wh') - idx); hit := true; end if;
                end if;
                if hit then chg := true; end if;
            end if;
            if hit then
                if v is null then v := it.item; end if;
                -- 以執行當下的實際狀態為準（強化等級可能在建立案件之後變過）重算這一件的補償
                ne := case when it.u is null then 0 else coalesce(case when jsonb_typeof(v -> 'e') = 'number' then floor((v ->> 'e')::numeric)::integer end, 0) end;
                cmp := public._recall_comp(rc.comp, it.q, ne, nn);
                update public.recall_items ri set state = 'recalled', at = now(), item = v, n = nn, comp = cmp, e = ne where ri.id = it.id;
                u_d := u_d + (cmp ->> 'dia')::numeric; u_g := u_g + (cmp ->> 'gold')::numeric; u_s := u_s + (cmp ->> 'stone')::numeric;
                logs := logs || jsonb_build_array(jsonb_build_object('ev', 'recall', 'k', it.k, 'u', it.u, 'e', ne, 'ref', jsonb_build_object('case', p_id, 'loc', it.loc, 'n', nn)));
                n_ok := n_ok + nn;
            else
                update public.recall_items ri set state = 'missing', at = now(), comp = null where ri.id = it.id;
                n_ms := n_ms + 1;
            end if;
        end loop;
        if chg then
            perform public._backup_save(usr, 'recall');
            update public.saves s set data = d, rev = rv + 1, updated_at = now() where s.user_id = usr;
        end if;
        perform public._alog(usr, logs);
        its := public._comp_items(u_d, u_g, u_s);
        if jsonb_array_length(its) > 0 then
            its := public._mail_items(its, c); -- 檢查上限（超過會丟例外，整個執行復原）
            select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = usr;
            insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items, recipients) values (gm, snd, 'one', usr, tname, ttl, bdy, its, 1) returning id into bid;
            insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (bid, usr, tname, snd, ttl, bdy, its) returning id into mid;
            insert into public.recall_comps (case_id, user_id, items, mail_id) values (p_id, usr, its, mid); -- 主鍵 (case, user)：同一個案件不會補償第二次
            t_d := t_d + u_d; t_g := t_g + u_g; t_s := t_s + u_s;
        end if;
        if jsonb_array_length(logs) > 0 then n_us := n_us + 1; end if;
    end loop;
    update public.recall_cases set state = 'done', done_by = gm, done_at = now(),
        sum = jsonb_build_object('recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s) where id = p_id;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_exec', jsonb_build_object('case', p_id, 'title', rc.title, 'recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s));
    perform public._econ(gm, jsonb_build_object('recall_n', n_ok, 'comp:dia', t_d, 'comp:gold', t_g, 'comp:stone', t_s));
    return jsonb_build_object('ok', true, 'recalled', n_ok, 'missing', n_ms, 'users', n_us, 'dia', t_d, 'gold', t_g, 'stone', t_s);
end $$;

-- 返還：把已回收的裝備照原始資料（含強化等級）還給玩家，放進背包空格（背包滿了放暫存箱），配新的識別碼。p_items = recall_items 的編號（null = 整個案件）。
-- 一件只能返還一次。玩家這個案件的裝備全部返還、而且補償信還沒領取時，補償信一併收回；已經領取的補償不追回（由 GM 另行處理），結果裡會註明。
-- 回傳 { ok: true, returned, full: 放不下而沒還的件數, revoked: 收回幾封補償信, kept: 補償已領取的玩家數 } 或 { ok: false, reason: gone | state | gate | none }
create or replace function public.gm_recall_return(p_id bigint, p_items bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    gm   uuid := auth.uid();
    c    jsonb := public._cfg();
    rc   public.recall_cases;
    usr  uuid;
    it   public.recall_items;
    d    jsonb;
    rv   integer;
    bag  jsonb;
    box  jsonb;
    nu   integer;
    bi   integer;
    j    integer;
    v    jsonb;
    logs jsonb;
    n_ok integer := 0;
    n_fl integer := 0;
    n_rv integer := 0;
    n_kp integer := 0;
    cp   public.recall_comps;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into rc from public.recall_cases where id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if rc.state <> 'done' then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if not public._recall_gate(p_id) then return jsonb_build_object('ok', false, 'reason', 'gate'); end if;
    for usr in select distinct ri.user_id from public.recall_items ri where ri.case_id = p_id and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by 1 loop
        select s.data, s.rev into d, rv from public.saves s where s.user_id = usr for update;
        continue when not found;
        bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
        while jsonb_array_length(bag) < coalesce((c ->> 'bag')::integer, 48) loop bag := bag || 'null'::jsonb; end loop;
        box := case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end;
        nu := case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end;
        logs := '[]'::jsonb;
        for it in select * from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled' and (p_items is null or ri.id = any(p_items)) order by ri.id for update loop
            -- 一列可能是好幾件（未領郵件／未結算場次裡的同一種裝備）；全部放得下才返還這一列
            if (select count(*) from jsonb_array_elements(bag) t(x) where jsonb_typeof(t.x) = 'null') + greatest(coalesce((c ->> 'box')::integer, 60) - jsonb_array_length(box), 0) < it.n then n_fl := n_fl + it.n; continue; end if;
            for j in 1 .. it.n loop
                nu := nu + 1;
                v := jsonb_build_object('u', nu, 'k', it.k) || case when it.u is not null and it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end;
                select min(t.i - 1)::integer into bi from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if bi is not null then bag := jsonb_set(bag, array[bi::text], v); else box := box || jsonb_build_array(v); end if;
                logs := logs || jsonb_build_array(jsonb_build_object('ev', 'return', 'k', it.k, 'u', nu, 'e', case when it.u is not null then it.e else 0 end, 'ref', jsonb_build_object('case', p_id, 'old_u', it.u, 'item', it.id)));
            end loop;
            update public.recall_items ri set state = 'returned', ret_by = gm, ret_at = now(), ret_u = nu where ri.id = it.id;
            n_ok := n_ok + it.n;
        end loop;
        if jsonb_array_length(logs) > 0 then
            perform public._backup_save(usr, 'recall_return');
            update public.saves s set data = d || jsonb_build_object('bag', bag, 'box', box, 'uid', nu, 'bagNew', true), rev = rv + 1, updated_at = now() where s.user_id = usr;
            perform public._alog(usr, logs);
            -- 這位玩家在這個案件已經沒有「已回收」的裝備：補償信還沒領就收回
            if not exists (select 1 from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled') then
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    update public.mails m set deleted_at = now() where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set revoked_at = now() where rq.case_id = p_id and rq.user_id = usr; n_rv := n_rv + 1; else n_kp := n_kp + 1; end if;
                end if;
            else
                -- 只返還一部分：補償信還沒領的話，把內容改成「還沒返還的那幾件」的補償，避免裝備拿回去了補償也照領
                select * into cp from public.recall_comps rq where rq.case_id = p_id and rq.user_id = usr and rq.revoked_at is null for update;
                if found then
                    select public._comp_items(sum(coalesce((ri.comp ->> 'dia')::numeric, 0)), sum(coalesce((ri.comp ->> 'gold')::numeric, 0)), sum(coalesce((ri.comp ->> 'stone')::numeric, 0))) into v
                        from public.recall_items ri where ri.case_id = p_id and ri.user_id = usr and ri.state = 'recalled';
                    update public.mails m set items = v where m.id = cp.mail_id and m.claimed_at is null and m.deleted_at is null;
                    if found then update public.recall_comps rq set items = v where rq.case_id = p_id and rq.user_id = usr; else n_kp := n_kp + 1; end if;
                end if;
            end if;
        end if;
    end loop;
    if n_ok = 0 and n_fl = 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.audit_log (actor, action, detail) values (gm, 'recall_return', jsonb_build_object('case', p_id, 'items', to_jsonb(p_items), 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp));
    perform public._econ(gm, jsonb_build_object('return_n', n_ok));
    return jsonb_build_object('ok', true, 'returned', n_ok, 'full', n_fl, 'revoked', n_rv, 'kept', n_kp);
end $$;

revoke execute on function public._alog(uuid, jsonb), public._econ(uuid, jsonb), public._flag(uuid, text, integer, text, jsonb), public._today(), public._frozen(uuid, integer), public._enh_spent(integer),
    public._save_track(uuid, jsonb, jsonb), public._inv_loc(jsonb), public._ju(jsonb), public._asset_baseline(), public._asset_scan(), public._recall_match(jsonb), public._recall_comp(jsonb, integer, integer, integer),
    public._comp_items(numeric, numeric, numeric), public._recall_gate(bigint),
    public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) from public, anon, authenticated;
grant execute on function public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) to authenticated;

-- 基準：既有裝備記成舊版資產（可重複執行）
-- 純計算的內部函式，用戶端不需要直接呼叫
revoke all on function public._elite_cap(jsonb, integer, numeric) from public, anon, authenticated;

select public._asset_baseline();

commit;
