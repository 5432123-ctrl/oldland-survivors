-- OLDLAND Survivors 資料庫更新：血月古龍狩獵寶箱（T-W03）＋全遊戲共用的流量等級（T-W04）的還原。由 tools/gen-patch-wbc.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。線上版本：b51da7b。
-- 既有函式換回線上版本、移除新函式與 flow 設定；資料表與欄位保留（wb_tchest／wb_chest_log／wb_memo、wb_rewards.chest／top：紀錄不刪）。

begin;

create or replace function public._bl_keep(p_uid uuid, p_new jsonb, p_old jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c     jsonb := public._cfg();
    d     jsonb := p_new;
    k     text;
    n0    integer;
    n1    integer;
    r     jsonb;
    fixed boolean := false;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(d) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        r := public._bag_add(d, k, n0 - n1, coalesce(c, '{}'::jsonb) || jsonb_build_object('stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, case k when 'shard' then 999 else 99 end)));
        d := r -> 'd'; fixed := true;
    end loop;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

create or replace function public._bl_owe(p_uid uuid, p_new jsonb, p_old jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text;
    n0 integer;
    n1 integer;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(p_new) <> 'object' then return; end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7') then '奧蘭德營運團隊' else '鐵匠葛倫' end, case when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' else '代為保管的強化材料' end,
                case when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;

create or replace function public._wb_roll(p_res text, p_tier integer, p_brk integer, p_cls text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rw jsonb := public._wb_cfg() -> 'rw'; lc jsonb := public._cfg(); dg jsonb; pool jsonb; gear jsonb := '[]'::jsonb; bag jsonb := '[]'::jsonb; it text; i integer; n integer;
begin
    if jsonb_typeof(rw) is distinct from 'object' then return jsonb_build_object('gear', gear, 'bag', bag); end if; -- 設定漏填＝不發
    dg := public._gear_g2(lc -> 'dg' -> (rw ->> 'dg'), lc); pool := coalesce(dg -> (rw ->> 'src'), '[]'::jsonb);
    if p_res = 'win' then
        n := least(greatest(p_tier, 1), 3); -- 討伐者 1 次、勇者 2 次、英雄 3 次
        for i in 1 .. n loop
            if jsonb_typeof(rw -> 'pq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'pq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        end loop;
        bag := bag || public._raid_bag(rw -> 'bag');
    else
        if p_tier >= 2 and jsonb_typeof(rw -> 'fpq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'fpq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'fbag');
    end if;
    for i in 1 .. least(greatest(p_brk, 0), 3) loop -- 每斷一個部位，每個人多一個部位寶箱（失敗也照發）
        if jsonb_typeof(rw -> 'ppq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'ppq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'pbag');
    end loop;
    select coalesce(jsonb_agg(jsonb_build_array(y.k, y.n2)), '[]'::jsonb) into bag from (select x ->> 0 as k, sum((x ->> 1)::integer) as n2 from jsonb_array_elements(bag) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0 group by 1) y;
    return jsonb_build_object('gear', gear, 'bag', bag);
end $$;

create or replace function public._wb_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; brk integer; rl jsonb; tt jsonb; hs integer := null; hu uuid; tot numeric := 0; x numeric; lc jsonb := public._cfg();
    beams jsonb := '[]'::jsonb; bq integer; n integer := 0; ins integer; h record; bc bigint; pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if e.state = 'done' then return jsonb_build_object('ok', true, 'dup', true, 'heart', (select w.slot from public.wb_joins w where w.ev = p_ev and w.user_id = e.heart), 'beams', coalesce(e.result -> 'beams', '[]'::jsonb)); end if;
    if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    brk := least(coalesce(jsonb_array_length(case when jsonb_typeof(p_result -> 'brk') = 'array' then p_result -> 'brk' else '[]'::jsonb end), 0), 3);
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
        rl := public._wb_roll(res, tier, brk, j.cls);
        tt := (select coalesce(jsonb_agg(z.k), '[]'::jsonb) from jsonb_each(case when jsonb_typeof(p_result -> 'titles') = 'object' then p_result -> 'titles' else '{}'::jsonb end) z(k, v) where jsonb_typeof(z.v) = 'number' and (z.v #>> '{}')::integer = j.slot);
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act')) on conflict do nothing;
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
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', beams, 'n_rw', n), heart = hu, ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', hu, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'brk', brk, 'titles', p_result -> 'titles', 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', hs, 'beams', beams, 'n', n, 'bc', bc);
end $$;

create or replace function public.gm_mail_send(p_target text, p_user uuid, p_sender text, p_title text, p_body text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    its   jsonb;
    snd   text := btrim(coalesce(p_sender, ''));
    ttl   text := btrim(coalesce(p_title, ''));
    bdy   text := btrim(coalesce(p_body, ''));
    tname text;
    b     bigint;
    n     integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_target not in ('one', 'all') then raise exception 'bad target' using errcode = '22023'; end if;
    if snd = '' then snd := '奧蘭德營運團隊'; end if;
    if char_length(snd) > 20 then raise exception 'sender too long' using errcode = '22023'; end if;
    if char_length(ttl) not between 1 and 40 then raise exception 'bad title' using errcode = '22023'; end if;
    if char_length(bdy) > 1000 then raise exception 'body too long' using errcode = '22023'; end if;
    its := public._mail_items(p_items, public._cfg());
    -- v1.13.0：只存在測試設定（loot_beta）、正式設定還沒有的裝備＝Beta 測試資產，只能寄給單一測試帳號或 GM（不會流到一般玩家）
    if exists (select 1 from jsonb_array_elements(its) t(x) where (public._cfg() -> 'items') ? (t.x ->> 'k') and not coalesce((select g.v -> 'items' from public.game_config g where g.k = 'loot'), '{}'::jsonb) ? (t.x ->> 'k'))
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'beta items locked' using errcode = '22023';
    end if;
    -- v1.9.0：破碎精華、祝福強化石只有在玩家資產開放（bless.on.prod）時才能寄；只開放測試帳號（tester）時只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('shard', 'bstone')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'off'
           or (coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'tester'
               and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm')))) then
            raise exception 'bless items locked' using errcode = '22023';
        end if;
    end if;
    -- 冒險者月卡（自動狩獵）：兩站都沒開放時不能寄；還沒對正式站所有玩家開放（hunt.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('mcard', 'mcard7')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') <> 'all'
           and ((coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') = 'off' and coalesce((select g.v -> 'on' ->> 'beta' from public.game_config g where g.k = 'hunt'), 'off') = 'off')
               or p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
            raise exception 'mcard locked' using errcode = '22023';
        end if;
    end if;
    if p_target = 'one' then
        select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_user;
        if not found then raise exception 'no such player' using errcode = '22023'; end if;
    end if;
    insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items)
        values (uid, snd, p_target, case when p_target = 'one' then p_user end, tname, ttl, bdy, its) returning id into b;
    insert into public.mails (batch_id, user_id, to_name, sender, title, body, items)
        select b, p.id, coalesce(p.name, s.data ->> 'name'), snd, ttl, bdy, its
        from public.profiles p left join public.saves s on s.user_id = p.id
        where p_target = 'all' or p.id = p_user;
    get diagnostics n = row_count;
    update public.mail_batches set recipients = n where id = b;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_send', case when p_target = 'one' then p_user end,
        jsonb_build_object('batch', b, 'target', p_target, 'n', n, 'title', ttl, 'items', its));
    return jsonb_build_object('ok', true, 'batch', b, 'n', n);
end $$;

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen',
        'min_v', greatest((g ->> 'min_v')::integer, public._seat_minv(c0)), -- 單一操作權開啟時要求的版本（只提示舊版用戶端更新，不影響結算：見 _seat_minv）
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;

create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb;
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
    if e.ended_at < now() - interval '7 days' then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat);
    if env0 = 'prod' then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        for it in select g #>> '{}' from jsonb_array_elements(w.gear) t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('wb', p_ev))));
            bec := bec || jsonb_build_object('gear:q' || q || ':0|wb', coalesce((bec ->> ('gear:q' || q || ':0|wb'))::numeric, 0) + 1);
            if q >= 4 then perform public._bc_add(uid, 'drop', 'wb:' || p_ev || ':' || uid || ':' || it, jsonb_build_object('k', it, 'q', q, 'src', 'wb')); end if;
        end loop;
        for bx in select x from jsonb_array_elements(w.bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wb', coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|wb'))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_ev, 'wb', 0, mi); end if;
        if jsonb_array_length(w.gear) > 0 or jsonb_array_length(w.bag) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
        perform public._econ(uid, jsonb_build_object('wb|' || e.res, 1) || bec);
    end if;
    res := res || jsonb_build_object('mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end);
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
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900));
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and x.ended_at > now() - interval '7 days'), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'));
end $$;

drop function if exists public._flow_now();
drop function if exists public._wb_chest_lc(p_lc jsonb);
drop function if exists public._wb_chest_mode(p_env text);
drop function if exists public._wb_chest_ok(p_role text, p_env text);
drop function if exists public._wb_chest_roll(p_cls text, p_lc jsonb);
drop function if exists public._wb_chest_view(p_uid uuid, p_role text, p_env text);
drop function if exists public._wb_memo_grant(p_tag text, p_evs uuid[], p_title text, p_body text, p_dry boolean);
drop function if exists public.wb_chest_open(p_rev integer, p_rid text);
drop function if exists public.wb_chest_test(p_n integer);
delete from public.game_config where k = 'flow';
update public.game_config set v = v - 'chest' where k = 'wb' and v ? 'chest';

commit;
