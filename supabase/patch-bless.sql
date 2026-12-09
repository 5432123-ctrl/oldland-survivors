-- OLDLAND Survivors 資料庫更新：v1.9.0 破碎精華・祝福強化石（Beta）。由 tools/gen-patch-bless.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行），之後再執行 supabase/loot-beta.sql（只有測試玩家／GM 的設定）。正式設定 loot.sql 不變。
-- 1. 新段落：Beta 測試錢包（soul_tdia）加上測試強化石／精華／祝福強化石／測試裝備；開關 game_config 'bless'（玩家資產 prod = off、Beta 測試工坊 = tester）；bless_log；
--    enhance_bless（一般強化破碎產出精華、祝福強化）、bless_craft、bless_state、bless_kit／bless_t_enh／bless_t_craft（Beta 測試工坊，只扣測試錢包）、gm_bless_stats、gm_bless_set。
-- 2. 擺攤：破碎精華、祝福強化石可以整包上架（只在玩家資產開放時）；收攤原數量寄回。裝備的擺攤規則不變。
-- 3. GM 信件：玩家資產關閉（off）時不能寄破碎精華與祝福強化石。
-- 舊的 enhance_item 不變（舊版用戶端照常）。正式站的開關是 off：正式站玩家看不到也用不到任何新功能。回退：supabase/patch-bless-rollback.sql。
begin;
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
    with up as (update public.stall_items set state = 'back' where stall_id = p_id and state = 'on' returning id, k, u, e, n)
        select coalesce(jsonb_agg(case when up.u is null then jsonb_build_object('k', up.k, 'n', up.n) -- v1.9.0 整包上架的堆疊道具：原數量寄回
            else jsonb_build_object('k', up.k, 'n', 1, 'u', up.u) || case when up.e > 0 then jsonb_build_object('e', up.e) else '{}'::jsonb end end order by up.id), '[]'::jsonb) into its from up;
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
    -- v1.9.0：破碎精華、祝福強化石只有在玩家資產開放（bless.on.prod）時才能寄；只開放測試帳號（tester）時只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('shard', 'bstone')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'off'
           or (coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'tester'
               and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm')))) then
            raise exception 'bless items locked' using errcode = '22023';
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
    if it.u is null then
        -- v1.9.0 整包的堆疊道具（破碎精華、祝福強化石）：整包都放得進背包才成交（不放暫存箱、不折金幣）
        if not (c -> 'stack') ? it.k then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
        r2 := public._bag_add(d, it.k, it.n, c || '{"box": 0}'::jsonb);
        if coalesce((r2 ->> 'left')::integer, 0) > 0 or coalesce((r2 ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        nu := null;
        d := (r2 -> 'd') || jsonb_build_object('gold', gold - it.price, 'bagNew', true);
    else
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
    -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
    end if;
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
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || '}}' || case when it.u is null and it.n > 1 then ' ×' || it.n else '' end || E'。\n\n售價　　　　◉ ' || to_char(it.price, 'FM999,999,999,990')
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
    perform public._econ(uid, jsonb_build_object('gold_out:stall_buy', it.price, 'stall_buy_n', 1, 'stall_fee', v_fee)
        || case when it.u is null then jsonb_build_object('stall_stack|' || it.k, it.n, 'stall_stack_gold|' || it.k, it.price) else jsonb_build_object('stall_sold|q' || coalesce(it.q, 0), 1) end);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'n', it.n, 'to_u', nu, 'price', it.price, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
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
        -- v1.9.0：破碎精華、祝福強化石可以整包上架 { k, n: 數量, price: 整包售價 }（祝福強化系統對這個帳號開放時；從背包前面的堆疊開始扣）
        if jsonb_typeof(e) = 'object' and jsonb_typeof(e -> 'k') = 'string' and not e ? 'u' then
            k := e ->> 'k';
            if k not in ('shard', 'bstone') or not (c -> 'stack') ? k or not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
            if jsonb_typeof(e -> 'n') is distinct from 'number' or (e ->> 'n') !~ '^[0-9]{1,4}$' or (e ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
            if jsonb_typeof(e -> 'price') is distinct from 'number' or (e ->> 'price') !~ '^[0-9]{1,12}$' then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            pr := (e ->> 'price')::numeric;
            if pr < greatest(coalesce((s ->> 'pmin')::numeric, 1), 1) or pr > coalesce((s ->> 'pmax')::numeric, 99999999) then return jsonb_build_object('ok', false, 'reason', 'price'); end if;
            v := public._bag_take(d || jsonb_build_object('bag', bag), k, (e ->> 'n')::integer);
            if (v ->> 'n')::integer <> (e ->> 'n')::integer then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
            bag := v -> 'd' -> 'bag';
            rows := rows || jsonb_build_array(jsonb_build_object('k', k, 'u', null, 'n', (e ->> 'n')::integer, 'e', 0, 'q', coalesce((c -> 'items' -> k ->> 'q')::integer, 0), 'price', pr));
            continue;
        end if;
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
    insert into public.stall_items (stall_id, env, seller, k, u, e, q, price, n)
        select sid, ch, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric, coalesce((t.x ->> 'n')::integer, 1)
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price', 'n', t.x -> 'n'))) from jsonb_array_elements(rows) t(x)));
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
    mine := st.user_id = uid and st.kind = 'player';
    return jsonb_build_object('ok', true, 'id', st.id, 'name', st.name, 'owner', st.owner, 'mine', mine, 'tint', st.tint, 'rent', st.rent,
        'exp', floor(extract(epoch from st.expires_at))::bigint, 'now', floor(extract(epoch from now()) * 1000)::bigint, 'fee', coalesce((s ->> 'fee')::numeric, 5),
        'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'k', i.k, 'e', i.e, 'price', i.price, 'st', i.state)
                || case when i.qty is not null then jsonb_build_object('n', i.n, 'qty', i.qty) when i.u is null then jsonb_build_object('n', i.n) else '{}'::jsonb end
                || case when mine and i.state = 'sold' then jsonb_build_object('net', i.net, 'at', i.sold_at) else '{}'::jsonb end order by i.id)
            from public.stall_items i where i.stall_id = st.id and (i.qty is null or i.state = 'on')), '[]'::jsonb));
end $$;

-- ───────────────────────── 破碎精華・祝福強化石（v1.9.0，2026-12-09，Beta）─────────────────────────
-- 資源循環：強化石＋多餘的裝備 → 一般強化 → 失敗破碎時回收「破碎精華」（shard）→ 精華＋強化石＋金幣在鐵匠合成「祝福強化石」（bstone）→ 保護高價值裝備。
--   破碎精華：只在一般強化失敗、裝備真的破碎時產生。數量 = 品質基礎 × 破碎前等級係數（loot 設定的 bless.sh：base[品質]、lv[破碎前的 e]）。
--             出售、丟棄、其他方式移除、祝福強化失敗都不產生。金裝（q 5）尚未開放，不產生。
--   祝福強化：成功率、每次的石頭數量（換成祝福強化石）、金幣和一般強化完全一樣；成功 +1，失敗裝備不破碎、不降級，但材料與金幣照扣。
--             安定區（成功率 100%）內不能使用（reason safe），不加成功率、沒有保底、上限 +15、能力成長不變。
--   合成：強化石 bless.craft.st ＋ 破碎精華 bless.craft.sh ＋ 金幣 bless.craft.g → 1 顆祝福強化石，100% 成功，可以一次合成多顆（最多 bless.craft.max）。
--   兩種新道具可以堆疊、放倉庫、GM 信件寄送、照現有擺攤規則在玩家攤位整包販售；沒有拍賣場、不能賣給 NPC、任何怪物／寶箱／通關都不掉落。
-- 開關：game_config 'bless' = { on: { prod: 玩家自己的資產（存檔裡的強化石、裝備；兩站共用存檔，所以在 Beta 站也照這個開關）,
--                                     beta: Beta 測試工坊（只用測試錢包裡的測試資產）} }，各為 off｜tester｜all。掉落設定（_cfg）裡也要有 bless。
-- Beta 隔離：Beta 測試只在「測試工坊」裡進行——測試強化石、測試精華、測試祝福強化石、測試金幣與測試裝備都放在 soul_tdia（Beta 測試錢包），
--   測試裝備永遠只存在錢包裡（tg），沒有任何函式能把它移到存檔、背包、倉庫、信件或攤位，所以用測試材料強化出來的裝備也不會進入正式經濟。
--   正式站完全不讀測試錢包。真實存檔裡的裝備在 Beta 站照正式站的規則（bless.on.prod；目前 off = 只有一般強化、沒有精華）。
alter table public.soul_tdia add column if not exists st integer not null default 0 check (st >= 0);  -- 測試強化石
alter table public.soul_tdia add column if not exists sh integer not null default 0 check (sh >= 0);  -- 測試破碎精華
alter table public.soul_tdia add column if not exists bs integer not null default 0 check (bs >= 0);  -- 測試祝福強化石
alter table public.soul_tdia add column if not exists tg jsonb not null default '[]'::jsonb;          -- 測試裝備 [{ u, k, e }]（只存在這裡）
alter table public.soul_tdia add column if not exists tu integer not null default 0;                  -- 測試裝備的下一個編號
alter table public.soul_tdia add column if not exists tr integer not null default 0;                  -- 測試工坊的版本（防重複送出、多分頁）
insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"off","beta":"tester"}}'::jsonb) on conflict (k) do nothing;
-- 每一次祝福相關的動作（真實資產 src = save、測試工坊 src = test）：統計、追查與 GM 報表用
create table if not exists public.bless_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text,
    role    text,
    src     text not null default 'save' check (src in ('save', 'test')),
    ev      text not null,               -- enh（強化）｜craft（合成）｜kit（測試補給）
    mode    text,                        -- n 一般｜b 祝福
    k       text,
    u       integer,
    q       smallint,
    e       smallint,                    -- 強化前的等級
    ok      boolean,
    broke   boolean not null default false,
    sh      integer not null default 0,  -- 精華：強化破碎產出（+）／合成消耗（−）
    st      integer not null default 0,  -- 消耗的強化石
    bs      integer not null default 0,  -- 祝福強化石：合成產出（+）／祝福強化消耗（−）
    gold    numeric not null default 0,
    n       integer not null default 1
);
create index if not exists bless_log_at on public.bless_log (at);
create index if not exists bless_log_user on public.bless_log (user_id, at desc);
alter table public.bless_log enable row level security;
revoke all on public.bless_log from anon, authenticated;

-- 強化表（和 enhance_item 相同）：{ rate, st: 石頭數量, g: 金幣 }；e ≥ 15 回傳 null
create or replace function public._bl_cost(p_kind text, p_e integer) returns jsonb
language sql immutable set search_path = '' as $$
    select case when p_e is null or p_e < 0 or p_e >= 15 then null else jsonb_build_object(
        'rate', (case when p_kind = 'weapon' then array[100, 100, 100, 100, 100, 100, 70, 60, 50, 40, 30, 20, 10, 5, 1] else array[100, 100, 100, 100, 100, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1] end)[p_e + 1],
        'st', (array[1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80])[p_e + 1],
        'g', (array[50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000])[p_e + 1]) end
$$;
-- 破碎精華的數量：品質 p_q 的裝備在 +p_e 破碎（品質基礎 × 等級係數；金裝與設定以外的品質 = 0）
create or replace function public._bl_shards(p_c jsonb, p_q integer, p_e integer) returns integer
language sql immutable set search_path = '' as $$
    select coalesce((p_c -> 'bless' -> 'sh' -> 'base' ->> p_q)::integer * (p_c -> 'bless' -> 'sh' -> 'lv' ->> least(greatest(p_e, 0), 14))::integer, 0)
$$;
-- 玩家自己的資產（存檔）能不能用：掉落設定有 bless，且 bless.on.prod 對這個角色開放（兩站共用存檔，所以兩站都看 prod）
create or replace function public._bl_real(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_typeof(public._cfg() -> 'bless') = 'object', false) and coalesce((
        select (g.v -> 'on' ->> 'prod') = 'all' or ((g.v -> 'on' ->> 'prod') = 'tester' and p_role in ('tester', 'gm')) from public.game_config g where g.k = 'bless'), false)
$$;
-- Beta 測試工坊能不能用：只有 Beta 站、測試帳號或 GM，掉落設定有 bless，且 bless.on.beta 開放
create or replace function public._bl_test(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
    select coalesce((public._client() ->> 'ch') = 'beta' and p_role in ('tester', 'gm') and jsonb_typeof(public._cfg() -> 'bless') = 'object', false) and coalesce((
        select (g.v -> 'on' ->> 'beta') in ('all', 'tester') from public.game_config g where g.k = 'bless'), false)
$$;
-- 背包裡（只算背包，不算暫存箱）有幾個 p_k
create or replace function public._bl_bag(p_d jsonb, p_k text) returns integer
language sql immutable set search_path = '' as $$
    select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0)::integer
    from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k
$$;
create or replace function public._bl_log(p_uid uuid, p_src text, p_ev text, p_mode text, p_k text, p_u integer, p_q integer, p_e integer, p_ok boolean, p_broke boolean,
    p_sh integer, p_st integer, p_bs integer, p_gold numeric, p_n integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
    begin
        insert into public.bless_log (user_id, env, role, src, ev, mode, k, u, q, e, ok, broke, sh, st, bs, gold, n)
            values (p_uid, coalesce(public._client() ->> 'ch', 'prod'), (select p.role from public.profiles p where p.id = p_uid), p_src, p_ev, p_mode, p_k, p_u, p_q::smallint, p_e::smallint,
                    p_ok, coalesce(p_broke, false), coalesce(p_sh, 0), coalesce(p_st, 0), coalesce(p_bs, 0), coalesce(p_gold, 0), coalesce(p_n, 1));
    exception when others then null;
    end;
end $$;
-- 測試錢包給用戶端的樣子
create or replace function public._bl_tw(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object('st', t.st, 'sh', t.sh, 'bs', t.bs, 'gold', t.g, 'tg', t.tg, 'rev', t.tr) from public.soul_tdia t where t.user_id = p_uid),
        '{"st": 0, "sh": 0, "bs": 0, "gold": 0, "tg": [], "rev": 0}'::jsonb)
$$;

-- 進鐵匠時讀一次：{ ok, real: 自己的裝備能不能用破碎精華與祝福強化, test: 能不能用 Beta 測試工坊, cfg: { sh, craft }, tw: 測試錢包（只有 test）, kit: 能不能領測試補給 }
create or replace function public.bless_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rl  boolean;
    ts  boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', true, 'real', false, 'test', false); end if;
    rl := public._bl_real(p.role); ts := public._bl_test(p.role);
    return jsonb_build_object('ok', true, 'real', rl, 'test', ts)
        || case when rl or ts then jsonb_build_object('cfg', public._cfg() -> 'bless') else '{}'::jsonb end
        || case when ts then jsonb_build_object('tw', public._bl_tw(uid), 'kit', not exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'bless_kit' and a.at > now() - interval '1 hour')) else '{}'::jsonb end;
end $$;

-- 強化自己的裝備（一般／祝福）。p_uid = 道具實體的 u，p_rev = 存檔版本，p_mode = 'n' 一般｜'b' 祝福。
-- 一般強化失敗：裝備破碎，依品質與破碎前等級得到破碎精華（擲骰前先確認背包放得下，放不下回 room，什麼都不扣）。
-- 祝福強化失敗：裝備與等級不變，祝福強化石與金幣照扣，沒有精華。
-- 回傳 { ok: true, success, e, rate, mode, sh: 得到的精華, rev, data } 或 { ok: false, reason: banned | restart | ops | off | stale | noitem | frozen | cannot | max | safe | gold | stone | bstone | room | bad }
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
        sh := public._bl_shards(c, q, e);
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
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', q, 'to', e + 1, 'ok', win, 'gone', p_mode = 'n' and not win, 'bless', p_mode = 'b'));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', sh, 'rev', r + 1, 'data', d, 'bc', bc);
end $$;

-- 在鐵匠合成祝福強化石 p_n 顆（自己的資產）。材料不夠、或成品放不進背包（不放暫存箱）就整筆不做。
-- 回傳 { ok: true, n, rev, data } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | stone | shard | gold | room }
create or replace function public.bless_craft(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    rc   jsonb := c -> 'bless' -> 'craft';
    d    jsonb;
    r    integer;
    nst  integer;
    nsh  integer;
    ng   numeric;
    gold numeric;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('enhance', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_real(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if public._bl_bag(d, 'stone') < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if public._bl_bag(d, 'shard') < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if gold < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    d := public._bag_take(d, 'stone', nst) -> 'd';
    d := public._bag_take(d, 'shard', nsh) -> 'd';
    res := public._bag_add(d, 'bstone', p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 or coalesce((res ->> 'boxed')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - ng, 'bagNew', true);
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    perform public._econ(uid, jsonb_build_object('gold_out:bless_craft', ng, 'stone_out:craft', nst, 'shard_out:craft', nsh, 'bstone_in:craft', p_n, 'bless_craft_ops', 1));
    perform public._bl_log(uid, 'save', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'bless_craft', uid, jsonb_build_object('n', p_n, 'st', nst, 'sh', nsh, 'gold', ng, 'rev', r + 1));
    return jsonb_build_object('ok', true, 'n', p_n, 'rev', r + 1, 'data', d);
end $$;

-- ── Beta 測試工坊（只在 Beta 站、只給測試帳號與 GM；只讀寫測試錢包 soul_tdia，不碰存檔）
-- 測試補給：測試強化石、測試精華、測試祝福強化石、測試金幣補到固定量；每個品質補一組在安定值的測試裝備（武器＋防具）與幾件已經衝高的。每小時一次。
create or replace function public.bless_kit() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    t   public.soul_tdia;
    vtg jsonb;
    vtu integer;
    f   record;
    addg jsonb := '[]'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'bless_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    insert into public.soul_tdia (user_id) values (uid) on conflict (user_id) do nothing;
    select * into t from public.soul_tdia where user_id = uid for update;
    vtg := coalesce(t.tg, '[]'::jsonb); vtu := coalesce(t.tu, 0);
    -- 每個品質（白～紅）各挑一把武器、一件防具：安定值（武器 +6、防具 +5）各一件，藍色以上另外各一件 +9 的武器
    for f in select x.q, x.kind, x.k from (
                select (c -> 'items' -> ei.k ->> 'q')::integer as q, ei.kind, ei.k, row_number() over (partition by (c -> 'items' -> ei.k ->> 'q')::integer, ei.kind order by ei.k) as rn
                from public.enh_items ei where (c -> 'items') ? ei.k and ei.k not like 't\_%' and coalesce((c -> 'items' -> ei.k ->> 'q')::integer, 9) <= least(coalesce((c ->> 'qmax')::integer, 4), 4)) x
             where x.rn = 1 order by x.q, x.kind desc loop
        vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', case when f.kind = 'weapon' then 6 else 5 end));
        if f.q >= 2 and f.kind = 'weapon' then vtu := vtu + 1; addg := addg || jsonb_build_array(jsonb_build_object('u', vtu, 'k', f.k, 'e', 9)); end if;
    end loop;
    vtg := vtg || addg;
    if jsonb_array_length(vtg) > 60 then vtg := (select coalesce(jsonb_agg(x.v order by x.i), '[]'::jsonb) from jsonb_array_elements(vtg) with ordinality x(v, i) where x.i > jsonb_array_length(vtg) - 60); end if;
    update public.soul_tdia set st = greatest(st, 3000), sh = greatest(sh, 500), bs = greatest(bs, 80), g = greatest(g, 2000000), tg = vtg, tu = vtu, tr = tr + 1 where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'bless_kit', uid, jsonb_build_object('tst', 3000, 'tsh', 500, 'tbs', 80, 'tgold', 2000000, 'tgear', jsonb_array_length(addg)));
    perform public._bl_log(uid, 'test', 'kit', null, null, null, null, null, true, false, 0, 0, 0, 0, jsonb_array_length(addg));
    return jsonb_build_object('ok', true, 'tw', public._bl_tw(uid));
end $$;

-- 測試工坊：強化測試裝備 p_u（一般／祝福），規則和 enhance_bless 完全相同，但只扣測試錢包；p_rev = 測試工坊版本（tw.rev）
create or replace function public.bless_t_enh(p_u integer, p_rev integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    t    public.soul_tdia;
    i    integer;
    v    jsonb;
    kind text;
    e    integer;
    cs   jsonb;
    rate integer;
    ns   integer;
    ng   integer;
    q    integer;
    vsh  integer := 0;
    win  boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_mode is null or p_mode not in ('n', 'b') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    select (x.i - 1)::integer, x.v into i, v from jsonb_array_elements(t.tg) with ordinality x(v, i) where x.v ->> 'u' = p_u::text limit 1;
    if i is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    select ei.kind into kind from public.enh_items ei where ei.k = v ->> 'k';
    if kind is null then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if;
    e := coalesce((v ->> 'e')::integer, 0);
    if e >= 15 then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    cs := public._bl_cost(kind, e); rate := (cs ->> 'rate')::integer; ns := (cs ->> 'st')::integer; ng := (cs ->> 'g')::integer;
    if p_mode = 'b' and rate >= 100 then return jsonb_build_object('ok', false, 'reason', 'safe'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    if p_mode = 'n' and t.st < ns then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if p_mode = 'b' and t.bs < ns then return jsonb_build_object('ok', false, 'reason', 'bstone'); end if;
    q := coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0);
    win := rate >= 100 or random() * 100 < rate;
    if not win and p_mode = 'n' then vsh := public._bl_shards(c, q, e); end if;
    update public.soul_tdia set g = g - ng, st = st - case when p_mode = 'n' then ns else 0 end, bs = bs - case when p_mode = 'b' then ns else 0 end, sh = sh + vsh,
        tg = case when win then jsonb_set(tg, array[i::text, 'e'], to_jsonb(e + 1)) when p_mode = 'n' then tg - i else tg end, tr = tr + 1
        where user_id = uid;
    perform public._bl_log(uid, 'test', 'enh', p_mode, v ->> 'k', p_u, q, e, win, p_mode = 'n' and not win, vsh, case when p_mode = 'n' then ns else 0 end, case when p_mode = 'b' then -ns else 0 end, ng, 1);
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', vsh, 'tw', public._bl_tw(uid));
end $$;

-- 測試工坊：用測試材料合成測試祝福強化石 p_n 顆
create or replace function public.bless_t_craft(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rc  jsonb := public._cfg() -> 'bless' -> 'craft';
    t   public.soul_tdia;
    nst integer;
    nsh integer;
    ng  numeric;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if not public._bl_test(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_n is null or p_n < 1 or p_n > coalesce((rc ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    nst := (rc ->> 'st')::integer * p_n; nsh := (rc ->> 'sh')::integer * p_n; ng := (rc ->> 'g')::numeric * p_n;
    select * into t from public.soul_tdia where user_id = uid for update;
    if not found or t.tr <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'tw', public._bl_tw(uid)); end if;
    if t.st < nst then return jsonb_build_object('ok', false, 'reason', 'stone'); end if;
    if t.sh < nsh then return jsonb_build_object('ok', false, 'reason', 'shard'); end if;
    if t.g < ng then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    update public.soul_tdia set st = st - nst, sh = sh - nsh, g = g - ng, bs = bs + p_n, tr = tr + 1 where user_id = uid;
    perform public._bl_log(uid, 'test', 'craft', null, 'bstone', null, null, null, true, false, -nsh, nst, p_n, ng, p_n);
    return jsonb_build_object('ok', true, 'n', p_n, 'tw', public._bl_tw(uid));
end $$;

-- GM：破碎精華與祝福強化石的營運統計（最近 p_days 天，1～90）。只讀。只算真實資產（src = save）；測試工坊另外列在 test。
--   on 開關、cfg 設定、broke 各品質的破碎件數與產出精華、enh 一般／祝福 × 品質 × 成功失敗、craft 合成（次數、顆數、精華、強化石、金幣）、
--   daily 每日（台灣時間）：精華產出／消耗、祝福強化石合成／消耗、強化石淨消耗（econ：產出 − 消耗）、held 全服存量（背包＋倉庫＋暫存箱＋信件＋攤位）、
--   top 持有最多的帳號、hi 高強化裝備（+8 以上）的件數分布、market 攤位成交（件數、數量、均價、買賣雙方集中度）、test 測試工坊用量
create or replace function public.gm_bless_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days,
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'bless'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'bless' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(public._cfg() -> 'bless', '{}'::jsonb),
        'broke', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'q', x.q, 'c', x.c, 'sh', x.sh) order by x.env, x.role, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, l.q, count(*) as c, sum(l.sh) as sh from public.bless_log l
                  where l.src = 'save' and l.ev = 'enh' and l.broke and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'enh', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'mode', x.mode, 'q', x.q, 'ok', x.ok, 'fail', x.fail, 'st', x.st, 'bs', x.bs, 'gold', x.gold) order by x.env, x.role, x.mode, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, l.mode, l.q, count(*) filter (where l.ok) as ok, count(*) filter (where not l.ok) as fail,
                         sum(l.st) as st, -sum(l.bs) as bs, sum(l.gold) as gold
                  from public.bless_log l where l.src = 'save' and l.ev = 'enh' and l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'craft', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ops', x.ops, 'n', x.n, 'sh', x.sh, 'st', x.st, 'gold', x.gold) order by x.env, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, count(*) as ops, sum(l.bs) as n, -sum(l.sh) as sh, sum(l.st) as st, sum(l.gold) as gold
                  from public.bless_log l where l.src = 'save' and l.ev = 'craft' and l.at >= t0 group by 1, 2) x), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_object('day', x.day, 'env', x.env, 'm', x.m, 'v', x.v) order by x.day, x.env, x.m)
            from (select d.day, d.env, d.m, sum(d.v) as v from public.econ_daily d
                  where d.day >= (t0 at time zone 'Asia/Taipei')::date and d.role = 'player'
                    and d.m in ('shard_in', 'shard_out:craft', 'bstone_in:craft', 'bstone_out:enhance', 'stone_in', 'wheel_out:stone', 'stone_out:enhance', 'stone_out:craft', 'benh_ok', 'benh_fail', 'enh_ok', 'enh_fail')
                    and (d.dim = '' or d.m in ('shard_in', 'benh_ok', 'benh_fail', 'enh_ok', 'enh_fail', 'wheel_out:stone'))
                  group by 1, 2, 3) x), '[]'::jsonb),
        'held', (select jsonb_build_object(
                'shard', coalesce(sum(case when t.x ->> 'k' = 'shard' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'bstone', coalesce(sum(case when t.x ->> 'k' = 'bstone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'stone', coalesce(sum(case when t.x ->> 'k' = 'stone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) end), 0),
                'users_shard', count(distinct s.user_id) filter (where t.x ->> 'k' = 'shard'), 'users_bstone', count(distinct s.user_id) filter (where t.x ->> 'k' = 'bstone'))
            from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player', public._inv(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone', 'stone')),
        'held_mail', coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum((t.x ->> 'n')::numeric) as n from public.mails m, jsonb_array_elements(m.items) t(x)
            where m.claimed_at is null and m.deleted_at is null and m.expired_at is null and t.x ->> 'k' in ('shard', 'bstone') group by 1) x), '{}'::jsonb),
        'held_stall', coalesce((select jsonb_object_agg(x.k, x.n) from (select i.k, sum(i.n) as n from public.stall_items i where i.state = 'on' and i.k in ('shard', 'bstone') group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('user', y.user_id, 'name', y.name, 'shard', y.sh, 'bstone', y.bs) order by y.sh + y.bs * 10 desc) from (
            select s.user_id, pr.name, sum(case when t.x ->> 'k' = 'shard' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) else 0 end) as sh,
                   sum(case when t.x ->> 'k' = 'bstone' then greatest(coalesce(floor((t.x ->> 'n')::numeric), 1), 1) else 0 end) as bs
            from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player', public._inv(s.data) t(x) where t.x ->> 'k' in ('shard', 'bstone')
            group by 1, 2 order by 3 + 4 * 10 desc limit 10) y), '[]'::jsonb),
        'hi', coalesce((select jsonb_object_agg(x.e, x.c) from (select (t.x ->> 'e')::integer as e, count(*) as c from public.saves s join public.profiles pr on pr.id = s.user_id and pr.role = 'player',
            public._inv(s.data) t(x) where jsonb_typeof(t.x -> 'e') = 'number' and (t.x ->> 'e')::integer >= 8 group by 1) x), '{}'::jsonb),
        'market', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'k', x.k, 'c', x.c, 'n', x.n, 'gold', x.gold, 'unit', x.unit, 'sellers', x.sellers, 'buyers', x.buyers, 'top_seller', x.ts) order by x.env, x.k)
            from (select i.env, i.k, count(*) as c, sum(i.n) as n, sum(i.price) as gold, round(sum(i.price) / greatest(sum(i.n), 1), 1) as unit,
                         count(distinct i.seller) as sellers, count(distinct i.buyer) as buyers,
                         round(100.0 * max(z.c) / greatest(count(*), 1), 1) as ts
                  from public.stall_items i left join lateral (select count(*) as c from public.stall_items i2 where i2.k = i.k and i2.env = i.env and i2.state = 'sold' and i2.sold_at >= t0
                        group by i2.seller order by 1 desc limit 1) z on true
                  where i.state = 'sold' and i.k in ('shard', 'bstone') and i.sold_at >= t0 group by 1, 2) x), '[]'::jsonb),
        'test', coalesce((select jsonb_agg(jsonb_build_object('ev', x.ev, 'mode', x.mode, 'c', x.c, 'ok', x.ok, 'broke', x.broke, 'sh', x.sh, 'bs', x.bs, 'users', x.users) order by x.ev, x.mode)
            from (select l.ev, l.mode, count(*) as c, count(*) filter (where l.ok) as ok, count(*) filter (where l.broke) as broke, sum(l.sh) as sh, sum(l.bs) as bs, count(distinct l.user_id) as users
                  from public.bless_log l where l.src = 'test' and l.at >= t0 group by 1, 2) x), '[]'::jsonb));
end $$;

-- GM：切換某一站的開放對象（off｜tester｜all），寫操作履歷。prod = 玩家自己的資產（兩站共用存檔），beta = Beta 測試工坊
create or replace function public.gm_bless_set(p_site text, p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    v0 jsonb;
    v1 jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_mode is null or p_site not in ('prod', 'beta') or p_mode not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select gc.v into v0 from public.game_config gc where gc.k = 'bless' for update;
    v0 := coalesce(v0, '{}'::jsonb);
    v1 := v0 || jsonb_build_object('on', coalesce(case when jsonb_typeof(v0 -> 'on') = 'object' then v0 -> 'on' end, '{}'::jsonb) || jsonb_build_object(p_site, p_mode));
    insert into public.game_config (k, v) values ('bless', v1) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_bless_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'from', v0 -> 'on', 'to', v1 -> 'on'));
    return jsonb_build_object('ok', true, 'on', v1 -> 'on');
end $$;

revoke execute on function public._bl_cost(text, integer), public._bl_shards(jsonb, integer, integer), public._bl_real(text), public._bl_test(text), public._bl_bag(jsonb, text),
    public._bl_log(uuid, text, text, text, text, integer, integer, integer, boolean, boolean, integer, integer, integer, numeric, integer), public._bl_tw(uuid),
    public.bless_state(), public.enhance_bless(integer, integer, text), public.bless_craft(integer, integer), public.bless_kit(), public.bless_t_enh(integer, integer, text),
    public.bless_t_craft(integer, integer), public.gm_bless_stats(integer), public.gm_bless_set(text, text) from public, anon, authenticated;
grant execute on function public.bless_state(), public.enhance_bless(integer, integer, text), public.bless_craft(integer, integer), public.bless_kit(), public.bless_t_enh(integer, integer, text),
    public.bless_t_craft(integer, integer), public.gm_bless_stats(integer), public.gm_bless_set(text, text) to authenticated;
commit;
