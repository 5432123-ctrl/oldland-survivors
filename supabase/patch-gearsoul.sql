-- v1.24.1：裝備鎖、魂魄批量合成、融合晉升率與保底（2026-12-24）。只開 Beta；正式站不開（gearlock.on.prod = off、tf.fz 沒有 prod）。
-- 由 tools/gen-patch-gearsoul.mjs 從 supabase/schema.sql 產生，不要手改。可以重複執行。
begin;
-- 融合的新規則（v1.24.1）：'tf'.fz = { 站別: { up: [白→綠, 綠→藍, 藍→紫, 紫→紅], pity: [次數, …]（0＝沒有保底）, mx: 一批最多幾個材料 } }。
--   有設定的站別：晉升率與保底次數用這裡的，而且可以一次放 4 的倍數（每 4 個一組，依序獨立判定）；沒有設定＝照原本的 fuse.up／pityc.f、一次只收 4 個。
--   保底進度（soul_pity 的 f0～f3）沿用原本的紀錄，不歸零：已經累積到新門檻以上的，下一次必定晉升。
update public.game_config set v = v || '{"fz":{"beta":{"up":[0.20,0.12,0.11,0.10],"pity":[0,20,20,20],"mx":400}}}'::jsonb where k = 'tf' and not (v ? 'fz');
create or replace function public._soul_fz() returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when jsonb_typeof(g.v -> 'fz' -> public._soul_env()) = 'object' then g.v -> 'fz' -> public._soul_env() end from public.game_config g where g.k = 'tf'
$$;
revoke all on function public._soul_fz() from public, anon, authenticated;
-- @lock-begin
-- 玩家自己上鎖／解鎖一件裝備。鎖是道具上的屬性 lk（存檔裡 { u, k, e, lk: 1 }），只有這個函式能改：
--   · 存檔（save_put）送來的 lk 一律以雲端為準（_gear_sig／_gear_keep），用戶端拿不掉也加不上；倉庫本來就以雲端為準。
--   · 上鎖期間：一般／祝福強化、班洛收購、擺攤上架一律由伺服器拒絕（reason: locked）。沒有開關，不分站別。
--   · 不影響：穿脫、背包整理、存取倉庫（裝備沒有變動或消失，鎖會跟著走）；GM 回收照舊。
-- 開關：game_config 'gearlock'.on（各站 off｜tester｜all）只管能不能「上鎖」；解鎖永遠可以（關掉功能時不會把裝備鎖死）。
-- 之後新增任何會讓裝備變動或消失的功能（分解、轉移、交易…）都要先檢查 v ? 'lk'。
insert into public.game_config (k, v) values ('gearlock', '{"on":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do nothing;
-- 回傳 { ok: true, u, on, rev, data } 或 { ok: false, reason: banned | restart | ops | off | bad | stale | noitem | cannot }
create or replace function public.gear_lock(p_uid integer, p_on boolean, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    d    jsonb;
    rv   integer;
    path text[];
    v    jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('gearlock', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護；也檢查單一操作權
    if p_uid is null or p_on is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if p_on and not coalesce(public._aw_on(p.role, (select g.v from public.game_config g where g.k = 'gearlock')), false) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select array[l.loc, l.pos], l.x into path, v from public._inv_loc(d) l
        where l.loc in ('bag', 'eq', 'wh') and public._ju(l.x) = p_uid order by l.loc, l.pos limit 1;
    if path is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if not public._gear_keys(public._cfg()) ? (v ->> 'k') then return jsonb_build_object('ok', false, 'reason', 'cannot'); end if; -- 只有裝備能上鎖
    if (v ? 'lk') = p_on then return jsonb_build_object('ok', true, 'u', p_uid, 'on', p_on, 'rev', rv, 'data', d); end if; -- 已經是這個狀態：不增加版本
    d := jsonb_set(d, path, case when p_on then v || '{"lk":1}'::jsonb else v - 'lk' end);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'u', p_uid, 'on', p_on, 'rev', rv + 1, 'data', d);
end $$;
revoke execute on function public.gear_lock(integer, boolean, integer) from public, anon, authenticated;
grant execute on function public.gear_lock(integer, boolean, integer) to authenticated;

create or replace function public._gear_sig(p_d jsonb, p_gk jsonb) returns text
language sql immutable set search_path = '' as $$
    select coalesce(string_agg(z.s, ',' order by z.s), '') from (
        select coalesce(t.x ->> 'u', '?') || ':' || (t.x ->> 'k') || ':' || case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::text else '0' end
            || case when t.x ? 'nb' then ':b' else '' end -- T-I09：新手綁定也算（存檔拿掉 nb 會走逐件比對，以雲端為準補回）
            || case when t.x ? 'lk' then ':l' else '' end as s -- 裝備鎖也算（鎖只能由 gear_lock 上／解；存檔拿掉或加上 lk 都以雲端為準）
        from (select x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'bag') = 'array' then p_d -> 'bag' else '[]'::jsonb end) x
              union all select x from jsonb_each(case when jsonb_typeof(p_d -> 'eq') = 'object' then p_d -> 'eq' else '{}'::jsonb end) e(k, x)
              union all select x from jsonb_array_elements(case when jsonb_typeof(p_d -> 'box') = 'array' then p_d -> 'box' else '[]'::jsonb end) x) t
        where jsonb_typeof(t.x) = 'object' and p_gk ? (t.x ->> 'k')) z
$$;

create or replace function public._gear_keep(p_new jsonb, p_old jsonb, p_cfg jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    d     jsonb := p_new;
    bag_n integer := coalesce((p_cfg ->> 'bag')::integer, 48);
    box_n integer := coalesce((p_cfg ->> 'box')::integer, 60);
    gk    jsonb := public._gear_keys(p_cfg);
    old   jsonb := '{}'::jsonb;  -- u → { x: 雲端的道具, at: 雲端的位置 }
    seen  jsonb := '{}'::jsonb;
    bag   jsonb;
    eq    jsonb;
    box   jsonb := '[]'::jsonb;
    v     jsonb;
    o     jsonb;
    key   text;
    u     text;
    i     integer;
    j     integer;
    miss  jsonb := '[]'::jsonb;
    dup   jsonb := '[]'::jsonb;
    fake  jsonb := '[]'::jsonb;
    attr  jsonb := '[]'::jsonb;
    nofit boolean := false;
begin
    if p_cfg is null or jsonb_typeof(d) <> 'object' or jsonb_typeof(p_old) <> 'object' then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    -- 快速路徑：兩邊的裝備（識別碼、種類、強化等級）完全一樣（絕大多數的存檔）= 只是搬動位置，不用逐件比對
    if public._gear_sig(d, gk) = public._gear_sig(p_old, gk) then
        return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', false);
    end if;
    select coalesce(jsonb_object_agg(z.u, z.o), '{}'::jsonb) into old from (
        select distinct on (l.x ->> 'u') l.x ->> 'u' as u, jsonb_build_object('x', l.x, 'at', l.loc || ':' || l.pos, 'n', count(*) over (partition by l.x ->> 'u')) as o
        from public._inv_loc(p_old) l
        where l.loc <> 'wh' and public._ju(l.x) is not null and gk ? (l.x ->> 'k')
        order by l.x ->> 'u', l.loc, l.pos) z;
    -- 用戶端送來的：背包、身上、暫存箱，逐件看。同一個識別碼最多留到雲端的件數（雲端本來就重複的舊資料不由這裡刪除）
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    for i in 0 .. jsonb_array_length(bag) - 1 loop
        v := bag -> i;
        continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
        u := case when public._ju(v) is null then null else v ->> 'u' end;
        o := case when u is null then null else old -> u end;
        if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'bag:' || i)); bag := jsonb_set(bag, array[i::text], 'null'::jsonb);
        else
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'bag:' || i)); end if;
                bag := jsonb_set(bag, array[i::text], o -> 'x');
            end if;
        end if;
    end loop;
    eq := case when jsonb_typeof(d -> 'eq') = 'object' then d -> 'eq' else null end;
    if eq is not null then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) order by t.kk loop
            continue when jsonb_typeof(v) <> 'object' or not gk ? (v ->> 'k');
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            elsif coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'eq:' || key)); eq := jsonb_set(eq, array[key], 'null'::jsonb);
            else
                seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
                if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'eq:' || key)); end if;
                eq := jsonb_set(eq, array[key], o -> 'x');
            end if;
            end if;
        end loop;
    end if;
    i := 0;
    for v in select t.x from jsonb_array_elements(case when jsonb_typeof(d -> 'box') = 'array' then d -> 'box' else '[]'::jsonb end) with ordinality t(x, n) order by t.n loop
        if jsonb_typeof(v) = 'object' and gk ? (v ->> 'k') then
            u := case when public._ju(v) is null then null else v ->> 'u' end;
            o := case when u is null then null else old -> u end;
            if o is null or o -> 'x' ->> 'k' is distinct from v ->> 'k' then fake := fake || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            if coalesce((seen ->> u)::integer, 0) >= coalesce((o ->> 'n')::integer, 1) then dup := dup || jsonb_build_array(jsonb_build_object('x', v, 'at', 'box:' || i)); i := i + 1; continue; end if;
            seen := seen || jsonb_build_object(u, coalesce((seen ->> u)::integer, 0) + 1);
            if v is distinct from o -> 'x' then -- 屬性以雲端為準；強化等級或新手綁定（nb，T-I09）不同才算異常（其他只是格式差異，例如 e: 0 寫不寫）
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') or (v ? 'lk') <> ((o -> 'x') ? 'lk') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'box:' || i)); end if;
                v := o -> 'x';
            end if;
        end if;
        box := box || jsonb_build_array(v); i := i + 1;
    end loop;
    -- 雲端有、送來的存檔沒有的：放回去（依雲端的位置排序，結果固定）
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    for u, o in select t.k, t.v from jsonb_each(old) t(k, v) where not seen ? t.k order by t.v ->> 'at', t.k loop
        j := null;
        if o ->> 'at' like 'bag:%' then
            i := substr(o ->> 'at', 5)::integer;
            if i < jsonb_array_length(bag) and jsonb_typeof(bag -> i) = 'null' then j := i; end if;
        end if;
        if j is null then select min(t.n - 1)::integer into j from jsonb_array_elements(bag) with ordinality t(x, n) where jsonb_typeof(t.x) = 'null'; end if;
        if j is not null then
            bag := jsonb_set(bag, array[j::text], o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'bag:' || j));
        elsif jsonb_array_length(box) < box_n then
            box := box || jsonb_build_array(o -> 'x');
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', 'box:' || (jsonb_array_length(box) - 1)));
        else
            nofit := true;
            miss := miss || jsonb_build_array(jsonb_build_object('x', o -> 'x', 'at', o ->> 'at', 'to', null));
        end if;
    end loop;
    if jsonb_array_length(miss) + jsonb_array_length(dup) + jsonb_array_length(fake) + jsonb_array_length(attr) > 0 then
        d := d || jsonb_build_object('bag', bag, 'box', box) || case when eq is not null then jsonb_build_object('eq', eq) else '{}'::jsonb end;
    end if;
    return jsonb_build_object('d', d, 'miss', miss, 'dup', dup, 'fake', fake, 'attr', attr, 'full', nofit);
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
    -- 世界廣播（v1.4.1）：挑戰 +8 以上（不論成功或失敗）。失敗時裝備已在上面刪除（gone）
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', tk, 'to', e + 1, 'ok', win, 'gone', not win));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'rev', r + 1, 'data', d, 'bc', bc);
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
    if e + 1 >= 8 then
        bc := public._bc_add(uid, 'enh', 'e:' || uid || ':' || (r + 1), jsonb_build_object('k', v ->> 'k', 'q', q, 'to', e + 1, 'ok', win, 'gone', p_mode = 'n' and not win, 'bless', p_mode = 'b'));
    end if;
    return jsonb_build_object('ok', true, 'success', win, 'e', case when win then e + 1 else e end, 'rate', rate, 'mode', p_mode, 'sh', sh, 'rev', r + 1, 'data', d, 'bc', bc);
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
    lkn   integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
        price := case when v ? 'nb' and coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 then 1 -- T-I09：新手禮包裝備（綁定）只值 ◉1
            when coalesce((c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric, 0) > 0 -- 本來就能賣的裝備，才用班洛的收購價（shop.sell）
            then coalesce((c -> 'shop' -> 'sell' ->> (v ->> 'k'))::numeric, (c -> 'items' -> (v ->> 'k') ->> 'sell')::numeric) else 0 end;
        continue when price <= 0;
        if public._frozen(uid, u) then frz := frz + 1; continue; end if; -- 回收案件凍結中的裝備不能賣（v1.0.5）
        if v ? 'lk' then lkn := lkn + 1; continue; end if; -- 裝備鎖：上鎖的裝備不能賣（見 gear_lock）
        bag := jsonb_set(bag, array[idx::text], 'null'::jsonb);
        total := total + price; n := n + 1;
        alog := alog || jsonb_build_array(jsonb_build_object('ev', 'sell', 'k', v ->> 'k', 'u', u, 'e', coalesce(v -> 'e', '0'::jsonb), 'ref', jsonb_build_object('gold', price)));
        if coalesce((c -> 'items' -> (v ->> 'k') ->> 'q')::integer, 0) >= 3 or v ? 'e' then note := note || jsonb_build_array(v); end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', false, 'reason', case when frz > 0 then 'frozen' when lkn > 0 then 'locked' else 'noitem' end); end if;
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
        if v ? 'nb' then return jsonb_build_object('ok', false, 'reason', 'bound'); end if; -- T-I09：新手禮包裝備（綁定）不能上架
        if v ? 'lk' then return jsonb_build_object('ok', false, 'reason', 'locked'); end if; -- 裝備鎖：上鎖的裝備不能上架（見 gear_lock）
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

create or replace function public._soul_pity_v(p_uid uuid, p_role text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when c is not null then jsonb_build_object('c', (c -> 'pityc') || coalesce((select jsonb_build_object('f', z.f -> 'pity', 'up', z.f -> 'up', 'mx', z.f -> 'mx') from (select public._soul_fz() as f) z where z.f is not null), '{}'::jsonb), 'n', public._soul_pity_n(p_uid), 'ssc', coalesce(c -> 'ssc', '{}'::jsonb), 'bag', public._soul_ssc_bag()) end from (select public._soul_pity_c(p_role) as c) x
$$;

create or replace function public._soul_pity_backfill(p_env text, p_dry boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    pc  jsonb := (select g.v -> 'pityc' from public.game_config g where g.k = 'tf');
    o   record;
    x   jsonb;
    e   record;
    cur uuid := null;
    cn  jsonb := '{}'::jsonb;
    nu  integer := 0;
    nr  integer := 0;
    q   integer;
    kk  text;
    w   integer;
begin
    if jsonb_typeof(pc) is distinct from 'object' or p_env not in ('prod', 'beta') then return jsonb_build_object('ok', false, 'reason', 'cfg'); end if;
    for o in select so.user_id, so.kind, so.res, so.id from public.soul_ops so where coalesce(so.env, 'prod') = p_env and so.kind in ('n', 'h', 'f')
             union all select null::uuid, null, null, null order by 1 nulls last, 4 loop
        if cur is distinct from o.user_id then
            if cur is not null then
                nu := nu + 1;
                for e in select t.key, least((t.value #>> '{}')::integer, greatest(coalesce(
                        case when left(t.key, 1) = 'f' then (pc -> 'f' ->> substr(t.key, 2)::integer)::integer
                             else (select (y ->> 1)::integer from jsonb_array_elements(pc -> left(t.key, 1)) y where (y ->> 0) = substr(t.key, 2)) end, 1) - 1, 0)) as n
                         from jsonb_each(cn) t loop
                    continue when e.n <= 0;
                    nr := nr + 1;
                    if not p_dry then insert into public.soul_pity (user_id, env, k, n) values (cur, p_env, e.key, e.n) on conflict (user_id, env, k) do nothing; end if;
                end loop;
            end if;
            cur := o.user_id; cn := '{}'::jsonb;
        end if;
        continue when o.user_id is null;
        if o.kind = 'f' then
            continue when jsonb_typeof(o.res) <> 'object' or (o.res ->> 'q') is null;
            for x in select t.v from jsonb_array_elements(case when jsonb_typeof(o.res -> 'rs') = 'array' then o.res -> 'rs' else jsonb_build_array(o.res) end) with ordinality t(v, i) order by t.i loop -- 批量融合：rs 逐組
                q := (x ->> 'q')::integer - case when coalesce((x ->> 'up')::boolean, false) then 1 else 0 end; kk := 'f' || q;
                cn := cn || jsonb_build_object(kk, case when coalesce((x ->> 'up')::boolean, false) then 0 else coalesce((cn ->> kk)::integer, 0) + 1 end);
            end loop;
        elsif jsonb_typeof(o.res) = 'array' and jsonb_typeof(pc -> o.kind) = 'array' then
            for x in select v from jsonb_array_elements(o.res) with ordinality t(v, i) order by i loop
                q := coalesce((x ->> 'q')::integer, 0);
                for w in select (y ->> 0)::integer from jsonb_array_elements(pc -> o.kind) y loop
                    kk := o.kind || w; cn := cn || jsonb_build_object(kk, case when q >= w then 0 else coalesce((cn ->> kk)::integer, 0) + 1 end);
                end loop;
            end loop;
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'env', p_env, 'dry', p_dry, 'users', nu, 'rows', nr);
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
    tst  boolean := false;
    gold numeric;
    up   boolean;
    got  text;
    nw   boolean;
    res  jsonb;
    cnt  integer;
    bc   bigint;
    pc   jsonb;
    pn0  jsonb := '{}'::jsonb;
    pnn  integer;          -- 這一階的保底次數（沒有＝null）
    pcn  integer := 0;     -- 目前連續沒有晉升的次數
    pit  boolean := false;
    zc   jsonb := public._soul_fz(); -- 這一站的新規則（沒有＝null：照原本的機率、一次一組）
    grp  integer;          -- 每組幾個
    ng   integer;          -- 幾組
    i    integer;
    pr   numeric;
    rs   jsonb := '[]'::jsonb;
    ups  integer := 0;
    pits integer := 0;
    bcs  jsonb := '[]'::jsonb;
    x    record;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    fz := c -> 'tf' -> 'fuse';
    if p_souls is null or jsonb_typeof(p_souls) <> 'object' or jsonb_typeof(fz) is distinct from 'object' or p_key is null or char_length(p_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> 'f' or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'pv', public._soul_pity_v(uid, p.role));
    end if;
    if zc is not null and (public._client() ->> 'v')::integer < coalesce((zc ->> 'cv')::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 還沒更新的頁面顯示的是舊機率與舊保底：請玩家重新整理（bad 的說明就是「請重新整理後再試」），什麼都不扣
    for e in select t.key as k, t.value as v from jsonb_each(p_souls) t order by t.key loop
        if not (c -> 'tf' -> 'forms') ? e.k or jsonb_typeof(e.v) <> 'number' or (e.v #>> '{}') !~ '^[0-9]{1,3}$' or (e.v #>> '{}')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if q is null then q := (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer; elsif q <> (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        tot := tot + (e.v #>> '{}')::integer;
    end loop;
    grp := greatest(coalesce((fz ->> 'n')::integer, 4), 1);
    if q is null or tot % grp <> 0 or tot > (case when zc is null then grp else greatest(coalesce((zc ->> 'mx')::integer, grp), grp) end) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if q >= jsonb_array_length(fz -> 'up') then return jsonb_build_object('ok', false, 'reason', 'top'); end if; -- 最高品質不能再融合
    ng := tot / grp;
    fee := greatest(coalesce(public._at(fz -> 'fee', q), 0), 0) * ng;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    tst := public._soul_env() = 'beta'; -- Beta 站：手續費只扣測試金幣
    gold := case when tst then coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < fee then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    -- 先確認魂魄庫裡每一種都夠，再一起扣（不夠就什麼都不動）
    if exists (select 1 from jsonb_each(p_souls) t where coalesce((select b.n from public.soul_bank b where b.user_id = uid and b.form = t.key and b.env = public._soul_env()), 0) < (t.value #>> '{}')::integer) then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    update public.soul_bank b set n = b.n - (p_souls ->> b.form)::integer where b.user_id = uid and b.env = public._soul_env() and p_souls ? b.form;
    pr := coalesce(public._at(coalesce(zc -> 'up', fz -> 'up'), q), 0);
    pc := public._soul_pity_c(p.role);
    if pc is not null then
        pnn := coalesce(zc -> 'pity' ->> q, case when zc is null then pc -> 'pityc' -> 'f' ->> q end)::integer; pn0 := public._soul_pity_n(uid); pcn := coalesce((pn0 ->> ('f' || q))::integer, 0);
    end if;
    for i in 1 .. ng loop -- 一組一組依序判定（保底計數逐組推進）
        pit := false;
        up := random() < pr;
        if not up and pnn > 0 and pcn + 1 >= pnn then up := true; pit := true; end if; -- 融合保底：這一階連續沒有晉升到第 N 次必定晉升
        q2 := q + case when up then 1 else 0 end;
        got := public._soul_pick(uid, q2, pit);
        if got is null then -- 下一個品質還沒有任何魂魄：照同品質給
            up := false; q2 := q; pit := false;
            select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
        end if;
        if got is null then raise exception 'soul pool empty: q%', q2 using errcode = '22023'; end if;
        nw := public._soul_give(uid, got, null, null);
        pcn := case when up then 0 else pcn + 1 end;
        ups := ups + case when up then 1 else 0 end; pits := pits + case when pit then 1 else 0 end;
        rs := rs || jsonb_build_array(jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw) || case when pit then jsonb_build_object('pity', true) else '{}'::jsonb end);
    end loop;
    if pnn > 0 then perform public._soul_pity_put(uid, pn0, pn0 || jsonb_build_object('f' || q, pcn)); end if;
    if tst then update public.soul_tdia t set g = t.g - fee where t.user_id = uid; else d := d || jsonb_build_object('gold', gold - fee); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin -- 流水：每一組一筆（機率與晉升數照組數算）；整批用同一個識別碼，材料明細只記在第一筆
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            select uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, grp, 'tc_' || (t.v ->> 'got'), (t.v ->> 'up')::boolean, fee / ng, (t.v ->> 'new')::boolean,
                jsonb_build_object('key', p_key) || case when t.i = 1 then jsonb_build_object('use', p_souls) else '{}'::jsonb end || case when ng > 1 then jsonb_build_object('i', t.i) else '{}'::jsonb end
            from jsonb_array_elements(rs) with ordinality t(v, i) order by t.i;
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object(case when tst then 'tgold_out:tf_fuse' else 'gold_out:tf_fuse' end, fee, 'tf_fuse|q' || q, ng, 'tf_fuse_up|q' || q, ups) || case when pits > 0 then jsonb_build_object('soul_pity|f' || q, pits) else '{}'::jsonb end);
    -- 全服廣播：紫色以上的晉升。一批最多 3 則（最好的優先），不洗版
    if q + 1 >= 3 then
        for x in select t.v ->> 'got' as got, (t.v ->> 'q')::integer as q, t.i from jsonb_array_elements(rs) with ordinality t(v, i) where (t.v ->> 'up')::boolean order by (t.v ->> 'new')::boolean desc, t.i limit 3 loop
            bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key || case when x.i > 1 then ':' || x.i else '' end, jsonb_build_object('k', 'tc_' || x.got, 'q', x.q, 'src', 'fuse'));
            if bc is not null then bcs := bcs || to_jsonb(bc); end if;
        end loop;
        bc := (bcs ->> 0)::bigint;
    end if;
    -- 外層結果 = 這一批最好的一組（品質 → 新收服 → 順序）；只有一組時和以前的格式完全相同
    select t.v into res from jsonb_array_elements(rs) with ordinality t(v, i) order by (t.v ->> 'q')::integer desc, (t.v ->> 'new')::boolean desc, t.i limit 1;
    if ng > 1 then res := res || jsonb_build_object('rs', rs); end if;
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, case when tst then 'tgold' else 'gold' end, fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, (res - 'rs') || jsonb_build_object('use', p_souls, 'fee', fee, 'key', p_key, 'rev', rv + 1) || case when ng > 1 then jsonb_build_object('sets', ng, 'ups', ups, 'pits', pits) else '{}'::jsonb end);
    -- 監控（只記錄）：一小時內融合超過 300 次（批量算一次）
    select count(distinct l.ref ->> 'key') into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'bc', bc, 'bcs', bcs, 'pv', public._soul_pity_v(uid, p.role));
end $$;

create or replace function public.gm_tf_stats(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._cfg();
    days integer := least(greatest(coalesce(p_days, 7), 1), 90);
    t0   timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 7), 1), 90));
    ev   text := public._soul_env();
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('days', days, 'env', ev,
        'on', coalesce((select gc.v -> 'on' from public.game_config gc where gc.k = 'tf'), '{}'::jsonb),
        'pub', coalesce(jsonb_typeof((select g.v -> 'tf' from public.game_config g where g.k = 'loot')) = 'object', false),
        'cfg', coalesce(c -> 'tf', '{}'::jsonb) - 'forms' - 'sets',
        'log', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'ev', x.ev, 'q', x.q, 'c', x.c, 'n', x.n, 'nw', x.nw, 'gold', x.gold, 'up', x.up) order by x.env, x.ev, x.q, x.role)
            from (select l.env, coalesce(l.role, 'player') as role, l.ev, l.q, count(*) as c, sum(l.n) as n, count(*) filter (where l.isnew) as nw, sum(l.gold) as gold, count(*) filter (where l.up) as up
                  from public.tf_log l where l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'sum', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'q', x.q, 'c', x.c, 'nw', x.nw) order by x.env, x.kind, x.role, x.q)
            from (select l.env, coalesce(l.role, 'player') as role, coalesce(l.ref ->> 'kind', '?') as kind, l.q, count(*) as c, count(*) filter (where l.isnew) as nw
                  from public.tf_log l where l.ev = 'sum' and l.at >= t0 group by 1, 2, 3, 4) x), '[]'::jsonb),
        'spend', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'role', x.role, 'kind', x.kind, 'ops', x.ops, 'pulls', x.pulls, 'gold', x.gold, 'dia', x.dia, 'tdia', x.tdia, 'tgold', x.tgold) order by x.env, x.kind, x.role)
            from (select coalesce(o.env, 'prod') as env, coalesce(o.role, 'player') as role, o.kind, count(*) as ops, sum(o.n) as pulls,
                         coalesce(sum(o.cost) filter (where o.cur = 'gold'), 0) as gold, coalesce(sum(o.cost) filter (where o.cur = 'dia'), 0) as dia,
                         coalesce(sum(o.cost) filter (where o.cur = 'tdia'), 0) as tdia, coalesce(sum(o.cost) filter (where o.cur = 'tgold'), 0) as tgold
                  from public.soul_ops o where o.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'fuse', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'q', x.q, 'res', x.res, 'c', x.c) order by x.env, x.q, x.res)
            from (select l.env, l.q, l.res, count(*) as c from public.tf_log l where l.ev = 'fuse' and l.at >= t0 group by 1, 2, 3) x), '[]'::jsonb),
        'own', coalesce((select jsonb_object_agg(x.form, x.c) from (select u.form, count(*) as c from public.tf_unlocks u where u.env = ev group by 1) x), '{}'::jsonb),
        'tier', coalesce((select jsonb_object_agg(x.q, x.c) from (select (c -> 'tf' -> 'forms' -> u.form ->> 'q') as q, count(distinct u.user_id) as c from public.tf_unlocks u
            where u.env = ev and (c -> 'tf' -> 'forms') ? u.form group by 1) x), '{}'::jsonb),
        'users', (select count(distinct u.user_id) from public.tf_unlocks u where u.env = ev),
        'sets', coalesce((select jsonb_object_agg(y.n, y.c) from (select x.n, count(*) as c from (
                select z.user_id, (select count(*) from jsonb_each(c -> 'tf' -> 'sets') s where (s.value -> 'f') <@ z.fs) as n
                from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z) x group by 1) y), '{}'::jsonb),
        'setn', coalesce((select jsonb_object_agg(s.key, (select count(*) from (select u.user_id, jsonb_agg(u.form) as fs from public.tf_unlocks u where u.env = ev group by u.user_id) z where (s.value -> 'f') <@ z.fs))
            from jsonb_each(c -> 'tf' -> 'sets') s), '{}'::jsonb),
        'held', coalesce((select jsonb_object_agg('tc_' || x.form, x.n) from (select b.form, sum(b.n) as n from public.soul_bank b where b.env = ev and b.n > 0 group by 1) x), '{}'::jsonb)
            || coalesce((select jsonb_object_agg(x.k, x.n) from (select t.x ->> 'k' as k, sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)) as n
                from public.saves sv, public._inv_all(sv.data) t(x) where t.x ->> 'k' = (c -> 'tf' ->> 'scroll') group by 1) x), '{}'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('env', x.env, 'all', x.a, 'tf', x.t) order by x.env)
            from (select coalesce(r.env, 'prod') as env, count(*) as a, count(*) filter (where r.tf is not null) as t from public.runs r where r.started_at >= greatest(t0, now() - interval '3 days') group by 1) x), '[]'::jsonb),
        'forms', coalesce((select jsonb_object_agg(x.k, x.c) from (select l.k, count(*) as c from public.tf_log l where l.ev = 'run' and l.at >= t0 group by 1) x), '{}'::jsonb),
        'top', coalesce((select jsonb_agg(jsonb_build_object('uid', y.user_id, 'name', y.name, 'role', y.role, 'un', y.un, 'cards', y.cards) order by y.un + y.cards desc)
            from (select x.user_id, coalesce(pp.name, '（未命名）') as name, pp.role, x.un, x.cards
                  from (select z.user_id, sum(z.un) as un, sum(z.cards) as cards from (
                            select u.user_id, count(*) as un, 0::bigint as cards from public.tf_unlocks u where u.env = ev group by 1
                            union all select b.user_id, 0, sum(b.n) from public.soul_bank b where b.env = ev and b.n > 0 group by 1) z group by 1) x
                  join public.profiles pp on pp.id = x.user_id order by x.un + x.cards desc limit 15) y), '[]'::jsonb),
        'warn', coalesce((select jsonb_agg(jsonb_build_object('uid', x.user_id, 'name', coalesce(pp.name, '（未命名）'), 'role', pp.role, 'day', x.day, 'ev', x.ev, 'n', x.n) order by x.n desc)
            from (select l.user_id, (l.at at time zone 'Asia/Taipei')::date as day, l.ev, sum(l.n) as n from public.tf_log l where l.at >= t0 and l.ev in ('drop', 'fuse', 'sum') group by 1, 2, 3
                  having (l.ev = 'drop' and sum(l.n) >= 20) or (l.ev = 'fuse' and count(distinct l.ref ->> 'key') >= 200) or (l.ev = 'sum' and count(*) >= 1000)) x join public.profiles pp on pp.id = x.user_id), '[]'::jsonb));
end $$;
commit;
select (select v -> 'on' from public.game_config where k = 'gearlock') as gearlock, (select v -> 'fz' from public.game_config where k = 'tf') as fz, has_function_privilege('authenticated', 'public.gear_lock(integer, boolean, integer)', 'execute') as can_lock,
    has_function_privilege('anon', 'public.gear_lock(integer, boolean, integer)', 'execute') or has_function_privilege('authenticated', 'public._soul_fz()', 'execute') as leak;
