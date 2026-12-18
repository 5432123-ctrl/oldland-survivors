-- OLDLAND Survivors 資料庫更新：新手階段禮包（T-I09）第一步（Beta 階段）。由 tools/gen-patch-nbpack.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：nbpack_log／nbpack_credit 資料表、game_config 'nbpack'（正式站 off、Beta 只開放測試帳號）、nbpack_claim／nbpack_state、
--   新手綁定（nb：擺攤拒絕、賣 ◉1、碎裂不留精華、存檔拿不掉）、登入回應帶禮包狀態、舊補給發放當下記錄份量（live）、
--   任務設定加上 qbeta（Beta 站先試新的新手任務獎勵；正式站的 q 不變）、既有帳號的舊補給額度快照（_nbpack_credit_fill，只做一次）。
-- 內測服玩家不受影響：舊補給照常發放（設定 loot.pot.gift 不動）、新手任務照舊。切換在第二步 release-nbpack.sql（創辦人授權）。
-- 回退：supabase/patch-nbpack-rollback.sql。
begin;
select set_config('ol.reason', 'T-I09 新手階段禮包：第一步（Beta）', true);
create or replace function public.account_bootstrap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    s   public.saves;
    gst boolean := public._is_guest(uid);
    nw  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    -- v1.18.3：角色名單只認「已驗證」的信箱（Google 登入一定已驗證）；避免有人用未驗證的信箱註冊或改信箱冒用名單上的身分
    insert into public.profiles (id, role, guest)
        select uid, coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player'), gst
        on conflict (id) do nothing;
    get diagnostics nw = row_count;
    select * into p from public.profiles where id = uid for update;
    -- 帳號數監控（防止匿名帳號被大量建立）：每日新帳號（依登入方式）與訪客綁定 Google 的次數，只在狀態改變時寫一次
    if nw > 0 then perform public._econ(uid, jsonb_build_object(case when gst then 'acct_new|guest' else 'acct_new|google' end, 1));
    elsif p.guest is distinct from gst then
        if p.guest and not gst then
            perform public._econ(uid, jsonb_build_object('acct_link|google', 1));
            insert into public.audit_log (actor, action, target, detail) values (uid, 'link_google', uid, '{}'::jsonb);
            -- 綁定的 Google 信箱在角色名單（role_grants）上：和用 Google 直接登入的人一樣套用
            if p.role = 'player' then
                update public.profiles set role = coalesce((select g.role from public.role_grants g join auth.users u on lower(u.email) = lower(g.email) where u.id = uid and u.email_confirmed_at is not null), 'player') where id = uid;
            end if;
        end if;
    end if;
    update public.profiles set last_seen = now(), guest = gst where id = uid returning * into p;
    -- 每日登入紀錄（營運數據 v1，@opsdata）：每帳號每台灣日期每站一列，同一天再載入不寫入。只有測試帳號／GM 的 beta 標頭算 Beta（一般玩家一律算正式站）。
    -- 寫入失敗不影響登入（seen_day 還不存在的舊資料庫也照常登入）
    begin
        insert into public.seen_day (user_id, day, env)
            values (uid, (now() at time zone 'Asia/Taipei')::date, case when public._client() ->> 'ch' = 'beta' and p.role in ('tester', 'gm') then 'beta' else 'prod' end)
            on conflict do nothing;
    exception when others then null;
    end;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb),
        -- nbpack：新手階段禮包的狀態（T-I09；登入時一起回傳，不另外發請求）
        'nbpack', public._nbpack_view(uid, p.role, s.data));
end $$;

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
    ef     jsonb;
    eqfix  boolean := false;
    kg     jsonb;
    kfix   boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    if public._ops_gate('save', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護：不接受存檔（丟出錯誤，用戶端照網路錯誤退避重試、保留本機進度）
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
        -- 2026-12-16：停機維護中不建立新角色（第一份存檔）；GM 照常（維護中驗證）。已有存檔的玩家照常存檔（_ops_gate('save') 停機維護不擋）
        if public._ops_gate('newchar', null) is not null then raise exception 'ops maint' using errcode = 'P0001', hint = 'ops'; end if;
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
        perform public._econ(uid, jsonb_build_object('save_conflict', 1)); -- 資產守恆（patch-keep）：版本衝突的次數（每日彙總，多分頁／多裝置的線索）
        return jsonb_build_object('ok', false, 'conflict', true, 'rev', s.rev, 'data', s.data);
    end if;
    d := public._enh_clamp(d, s.data); -- 強化等級只能由 enhance_item 提高
    -- v1.18.3：道具識別碼的計數器（uid）只會增加：不能比雲端的計數器或雲端任何一件道具（含倉庫）的識別碼小。
    -- 調低計數器會讓伺服器之後發給的新裝備沿用既有的識別碼，裝備守恆再把舊裝備的屬性（強化等級）套到新裝備上。
    d := jsonb_set(d, '{uid}', to_jsonb(greatest(
        coalesce(case when jsonb_typeof(d -> 'uid') = 'number' and (d ->> 'uid')::numeric between 0 and 2000000000 then floor((d ->> 'uid')::numeric)::integer end, 0),
        coalesce(case when jsonb_typeof(s.data -> 'uid') = 'number' and (s.data ->> 'uid')::numeric between 0 and 2000000000 then floor((s.data ->> 'uid')::numeric)::integer end, 0),
        coalesce((select max(public._ju(t.x)) from public._inv_all(s.data) t(x)), 0))));
    -- 倉庫（v1.0.3）只能由 wh_move 存取：存檔上的倉庫一律以雲端為準（不分嚴格模式，覆蓋雲端時也一樣），用戶端送來的內容不採用
    d := case when s.data ? 'wh' then jsonb_set(d, '{wh}', s.data -> 'wh') else d - 'wh' end;
    -- 鑽石只能由伺服器發放（郵件附件）：存檔上的鑽石不能比雲端多（不分嚴格模式，覆蓋雲端時也一樣）
    if coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric end, -1) not between 0 and
       coalesce(case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric end, 0) then
        diafix := (d ? 'dia') or (s.data ? 'dia');
        d := case when s.data ? 'dia' then jsonb_set(d, '{dia}', s.data -> 'dia') else d - 'dia' end;
    end if;
    -- v1.1.1：身上不能留著目前職業穿不上的裝備（舊版用戶端轉職時背包滿了會留在身上）。只搬到背包／暫存箱（道具總數不變），回傳修正後的存檔讓用戶端同步
    d := public._keep_new(d, s.data);
    -- v1.9.0：破碎精華與祝福強化石只能由伺服器減少（強化、合成、擺攤、倉庫）。存檔上少了就放回去（舊版用戶端不認得這兩種道具，載入時會丟掉）
    jg := public._bl_keep(uid, d, s.data);
    if (jg ->> 'fixed')::boolean then d := jg -> 'd'; eqfix := true; end if;
    ef := public._eq_fix(d, public._cfg());
    if (ef ->> 'n')::integer > 0 then d := ef -> 'd'; eqfix := true; end if;
    if is_strict and not force then
        if public._keep_on(p.role) then
        -- 資產守恆（patch-keep，2026-12-12）：有自己識別碼的裝備只能由伺服器函式移走（賣出、強化失敗、擺攤、倉庫、回收）。
        -- 存檔上少了的放回去、重複的與伺服器沒有的拿掉、屬性以伺服器為準；放不回去（背包與暫存箱都滿）就整份拒收，回傳雲端的進度。
        kg := public._gear_keep(d, s.data, public._cfg());
        if (kg ->> 'full')::boolean then
            perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'reject');
            return jsonb_build_object('ok', false, 'conflict', true, 'keep', true, 'rev', s.rev, 'data', s.data);
        end if;
        if jsonb_array_length(kg -> 'miss') + jsonb_array_length(kg -> 'dup') + jsonb_array_length(kg -> 'fake') + jsonb_array_length(kg -> 'attr') > 0 then
            d := kg -> 'd'; kfix := true;
            perform public._gear_anom(uid, s.rev, p_rev, kg, p_data, 'fixed');
        end if;
        end if; -- 守恆只看 keep 開關；下面既有的金幣／道具數量與 JOB 檢查不受開關影響
        g := public._save_guard(d, s.data);
        jg := public._job_guard(g -> 'd', s.data, public._cfg()); -- JOB 等級／經驗以雲端為準
        if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix or kfix then
            d := case when coalesce((g ->> 'reset')::boolean, false) then g -> 'd' else jg -> 'd' end;
            if (g ->> 'fixed')::boolean or (jg ->> 'fixed')::boolean or diafix then -- 裝備守恆的修正另外記在 save_anoms／gear_keep（_gear_anom）
                insert into public.audit_log (actor, action, target, detail) values (uid, 'save_fix', uid, jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false)));
                -- 資產監控（v1.0.5）：存檔被伺服器修正記一筆異常；金幣／裝備的變動記進彙總與履歷
                perform public._flag(uid, 'save_fix', case when coalesce((g ->> 'reset')::boolean, false) then 3 else 2 end, public._today(), jsonb_build_object('rev', s.rev, 'reset', coalesce((g ->> 'reset')::boolean, false), 'dia', diafix));
            end if;
            perform public._save_track(uid, s.data, d);
            perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
            perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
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
    perform public._bl_owe(uid, d, s.data); -- v1.18.3：放不回背包的強化材料，存檔確定寫入時才寄信
    perform public._nbpack_live(uid, s.data, d); -- T-I09：舊補給在這次存檔發放 → 記下實際份量（抵扣用）
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
end $$;

create or replace function public._save_guard(p_new jsonb, p_old jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c      jsonb := public._cfg();
    its    jsonb;
    val    jsonb;
    d      jsonb := p_new;
    rem    jsonb := '{}'::jsonb;   -- 受管制道具還能放幾個（= 雲端的數量）
    fixed  boolean := false;
    v      jsonb;
    k      text;
    key    text;
    i      integer;
    n      integer;
    have   integer;
    box    jsonb := '[]'::jsonb;
    v_old  numeric;
    v_new  numeric;
    allow  numeric := 0;
    gold   numeric;
    ex     numeric;
    nov0   boolean := coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 雲端：已經領過初心者禮包
    nov1   boolean;
begin
    if c is null or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    its := c -> 'items'; val := c -> 'val';
    if nov0 and coalesce(d -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then -- 領過的標記不能清掉
        d := d || jsonb_build_object('gift', case when jsonb_typeof(d -> 'gift') = 'object' then d -> 'gift' else '{}'::jsonb end || jsonb_build_object('novice', p_old -> 'gift' -> 'novice'));
        fixed := true;
    end if;
    nov1 := not nov0 and coalesce(d -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null'); -- 這次存檔才領
    for v in select t.x from public._inv(p_old) t(x) loop
        k := v ->> 'k';
        rem := rem || jsonb_build_object(k, coalesce((rem ->> k)::integer, 0) + greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1));
    end loop;
    if nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'number' then -- 初心者禮包的紅水（舊格式：數字＝紅水瓶數）
        rem := rem || jsonb_build_object('pot_r', coalesce((rem ->> 'pot_r')::integer, 0) + least(greatest((c -> 'pot' ->> 'gift')::integer, 0), 99999));
    elsif nov1 and jsonb_typeof(c -> 'pot' -> 'gift') = 'object' then -- v1.18.1：{ 藥水: 瓶數 }，只認設定裡的治癒藥水
        for key in select x from jsonb_array_elements_text(coalesce(c -> 'pot' -> 'list', '[]'::jsonb)) t(x) loop
            continue when jsonb_typeof(c -> 'pot' -> 'gift' -> key) <> 'number';
            rem := rem || jsonb_build_object(key, coalesce((rem ->> key)::integer, 0) + least(greatest((c -> 'pot' -> 'gift' ->> key)::integer, 0), 99999));
        end loop;
    end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); d := jsonb_set(d, array['bag', i::text, 'n'], to_jsonb(have)); fixed := true;
            else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'eq') = 'object' then
        for key, v in select t.kk, t.x from jsonb_each(d -> 'eq') t(kk, x) loop
            continue when jsonb_typeof(v) <> 'object';
            k := coalesce(v ->> 'k', '');
            continue when val ? k;
            have := coalesce((rem ->> k)::integer, 0);
            if have >= 1 then rem := rem || jsonb_build_object(k, have - 1);
            else d := jsonb_set(d, array['eq', key], 'null'::jsonb); fixed := true; end if;
        end loop;
    end if;
    if jsonb_typeof(d -> 'box') = 'array' then
        for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, i) order by t.i loop
            if jsonb_typeof(v) <> 'object' then fixed := true; continue; end if;
            k := coalesce(v ->> 'k', '');
            if val ? k then box := box || jsonb_build_array(v); continue; end if;
            n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
            have := coalesce((rem ->> k)::integer, 0);
            if have >= n then rem := rem || jsonb_build_object(k, have - n); box := box || jsonb_build_array(v);
            elsif have > 0 then rem := rem || jsonb_build_object(k, 0); box := box || jsonb_build_array(v || jsonb_build_object('n', have)); fixed := true;
            else fixed := true; end if;
        end loop;
        d := jsonb_set(d, '{box}', box);
    end if;
    -- T-I09：舊補給停發後（設定沒有 pot.gift），舊版用戶端自己放進來的補給箱拿掉：不放行它的 ◉200，也不會因為多出的價值讓整份存檔被拒收
    if nov1 and not (c -> 'pot') ? 'gift' then
        have := (select count(*)::integer from public._inv(p_old) t(x) where t.x ->> 'k' = 'nb_box');
        if jsonb_typeof(d -> 'bag') = 'array' then
            for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
                continue when (d -> 'bag' -> i ->> 'k') is distinct from 'nb_box';
                if have > 0 then have := have - 1; else d := jsonb_set(d, array['bag', i::text], 'null'::jsonb); fixed := true; end if;
            end loop;
        end if;
        if jsonb_typeof(d -> 'box') = 'array' then
            box := '[]'::jsonb;
            for v in select t.x from jsonb_array_elements(d -> 'box') with ordinality t(x, o) order by t.o loop
                if (v ->> 'k') is not distinct from 'nb_box' then
                    if have > 0 then have := have - 1; else fixed := true; continue; end if;
                end if;
                box := box || jsonb_build_array(v);
            end loop;
            d := jsonb_set(d, '{box}', box);
        end if;
    end if;
    -- 總值
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_old from public._inv(p_old) t(x);
    select coalesce(sum((coalesce((val ->> (t.x ->> 'k'))::numeric, 0) + coalesce((its -> (t.x ->> 'k') ->> 'sell')::numeric, 0))
        * greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric) else 1 end, 1)), 0) into v_new from public._inv(d) t(x);
    v_old := v_old + case when jsonb_typeof(p_old -> 'gold') = 'number' then (p_old ->> 'gold')::numeric else 0 end;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    v_new := v_new + gold;
    if nov1 and (c -> 'pot') ? 'gift' then
        allow := allow + coalesce((val ->> 'nb_box')::numeric, 0);
    end if;
    allow := allow + greatest(0, public._meta_refund(p_old -> 'meta') - public._meta_refund(d -> 'meta'));
    ex := v_new - v_old - allow;
    if ex > 0 then
        fixed := true;
        if gold >= ex then d := jsonb_set(d, '{gold}', to_jsonb(gold - ex));
        else return jsonb_build_object('d', p_old, 'fixed', true, 'reset', true); end if;
    end if;
    return jsonb_build_object('d', d, 'fixed', fixed);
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

create or replace function public._recall_match(p_f jsonb) returns table (user_id uuid, role text, name text, loc text, pos text, k text, u integer, q integer, e integer, n integer, item jsonb, src text, got_at timestamptz)
language sql stable security definer set search_path = '' as $$
    with c as (select gc.v from public.game_config gc where gc.k = 'loot'),
    pr as (select p.id, p.role, coalesce(p.name, s.data ->> 'name') as name, s.data from public.profiles p left join public.saves s on s.user_id = p.id
           where (p_f ->> 'user' is null or p.id = (p_f ->> 'user')::uuid) and (jsonb_typeof(p_f -> 'roles') is distinct from 'array' or p_f -> 'roles' ? p.role)),
    inv as (
        select pr.id, pr.role, pr.name, l.loc, coalesce(public._ju(l.x)::text, l.pos) as pos, l.x, null::timestamptz as t0 from pr cross join lateral public._inv_loc(coalesce(pr.data, '{}'::jsonb)) l
        union all
        select pr.id, pr.role, pr.name, 'mail', m.id::text, jsonb_build_object('k', me.x ->> 'k', 'n', me.x -> 'n'), m.created_at
            from pr join public.mails m on m.user_id = pr.id and m.claimed_at is null and m.deleted_at is null and (m.expires_at is null or m.expires_at > now()) cross join lateral jsonb_array_elements(m.items) me(x)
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
               where l.user_id = it.id and l.u = it.u and l.k = it.k and l.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest', 'nbpack') order by l.id limit 1) a on true)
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
    return jsonb_build_object('id', pf.id, 'name', coalesce(pf.name, sv.data ->> 'name'), 'role', pf.role, 'banned', pf.banned, 'guest', public._is_guest(p_user), 'created', pf.created_at, 'seen', pf.last_seen,
        'rev', sv.rev, 'upd', sv.updated_at, 'gold', coalesce(sv.data -> 'gold', '0'::jsonb), 'dia', coalesce(sv.data -> 'dia', '0'::jsonb), 'wins', sv.data -> 'wins',
        'job', (select jsonb_object_agg(jb.k, public._job_lvxp(jb.v, public._job_j(c -> 'job', jb.k))) from jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) jb(k, v)),
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = p_user), '[]'::jsonb),
        'items', coalesce((select jsonb_agg(jsonb_build_object('loc', l.loc, 'pos', l.pos, 'k', l.x ->> 'k', 'u', l.x -> 'u', 'e', coalesce(l.x -> 'e', '0'::jsonb), 'n', coalesce(l.x -> 'n', '1'::jsonb),
                'q', c -> 'items' -> (l.x ->> 'k') -> 'q', 'gear', (c -> 'items' -> (l.x ->> 'k')) ? 'sell',
                'src', o.ev, 'at', o.at, 'ref', o.ref, 'frozen', public._frozen(p_user, public._ju(l.x))) order by l.loc, l.pos)
            from public._inv_loc(coalesce(sv.data, '{}'::jsonb)) l left join lateral (select a.ev, coalesce((a.ref ->> 'at')::timestamptz, case when a.ev = 'legacy' then null else a.at end) as at, a.ref from public.asset_log a
                where a.user_id = p_user and a.u = public._ju(l.x) and a.k = l.x ->> 'k' and a.ev in ('drop', 'wheel', 'spin', 'mail', 'buy', 'supply', 'legacy', 'return', 'migrate', 'stall_buy', 'quest', 'nbpack') order by a.id limit 1) o on true), '[]'::jsonb),
        'mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'at', m.created_at, 'items', m.items, 'kind', m.kind, 'exp', m.expires_at) order by m.id) from public.mails m
            where m.user_id = p_user and m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0), '[]'::jsonb),
        'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dg', r.dungeon, 'diff', r.diff, 'at', r.started_at, 'loot', r.loot, 'stones', r.stones) order by r.started_at) from public.runs r
            where r.user_id = p_user and r.settled_at is null and (jsonb_array_length(r.loot) > 0 or r.stones > 0)), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(x) order by x.id desc) from (select a.id, a.at, a.ev, a.k, a.u, a.q, a.e, a.env, a.ref from public.asset_log a where a.user_id = p_user order by a.id desc limit 80) x), '[]'::jsonb),
        'flags', coalesce((select jsonb_agg(to_jsonb(x) order by x.last_at desc) from (select f.id, f.at, f.last_at, f.kind, f.sev, f.n, f.detail, f.state, f.note from public.asset_flags f where f.user_id = p_user order by f.last_at desc limit 40) x), '[]'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('case', i.case_id, 'title', rc.title, 'k', i.k, 'u', i.u, 'e', i.e, 'state', i.state, 'at', i.at, 'comp', i.comp) order by i.id desc)
            from public.recall_items i join public.recall_cases rc on rc.id = i.case_id where i.user_id = p_user), '[]'::jsonb),
        -- 擺攤：這位玩家攤位上由伺服器保管中的商品
        'stall', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'stall', i.stall_id, 'env', i.env, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'at', i.at) order by i.id)
            from public.stall_items i where i.seller = p_user and i.state = 'on' and i.qty is null), '[]'::jsonb),
        -- v1.4.0：回溯沙漏（全職業 JOB 重置）的紀錄
        'resets', coalesce((select jsonb_agg(jsonb_build_object('at', a.at, 'd', a.detail) order by a.id desc) from public.audit_log a where a.action = 'job_reset' and a.target = p_user), '[]'::jsonb));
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

create or replace function public._econ_kind(p_m text) returns text
language sql immutable set search_path = '' as $$
    select case
        when p_m in ('gold_out:stall_buy', 'gold_in:stall') then 'xfer'
        when p_m = 'gold_in:supply' then 'test'
        when p_m = 'gold_in:mail' then 'gm'
        when p_m in ('stall_fee', 'wheel_in:gold') then 'sink'
        when p_m like 'gold_in:%' then 'faucet'
        when p_m like 'nbpack_out:%' then 'faucet' -- T-I09：新手階段禮包發出的道具
        when p_m like 'gold_out:%' then 'sink'
        else 'other' end
$$;

create or replace function public.quest_claim(p_q text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    qc   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'quest'), '{}'::jsonb);
    qd   jsonb;
    d    jsonb;
    rv   integer;
    it   jsonb;
    k    text;
    n    integer;
    res  jsonb;
    gold numeric;
    got  jsonb := '[]'::jsonb;
    alog jsonb := '[]'::jsonb;
    econ jsonb := '{}'::jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('quest', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._quest_on(p.role, qc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 功能開放之前就存在的帳號是既有玩家：不補發新手獎勵（since 沒設定的站別一律不發）
    if p.created_at < coalesce((qc -> 'since' ->> (public._client() ->> 'ch'))::timestamptz, 'infinity'::timestamptz) then return jsonb_build_object('ok', false, 'reason', 'old'); end if;
    qd := coalesce(case when public._client() ->> 'ch' = 'beta' and public._nbpack_on(uid, p.role, coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb)) then qc -> 'qbeta' -> p_q end, qc -> 'q' -> p_q); -- T-I09：Beta 上看得到新手禮包的帳號才用新的任務獎勵（qbeta），其他帳號照舊（新手武器＋補給箱），正式上線時併回 q
    if p_q is null or jsonb_typeof(qd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'noquest'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.quest_log l where l.user_id = uid and l.q in (p_q, 'skip')) then return jsonb_build_object('ok', false, 'reason', 'done'); end if; -- 領過了，或已經主動跳過教學（永久結束）
    if qd ? 'pre' and not exists (select 1 from public.quest_log l where l.user_id = uid and l.q = qd ->> 'pre') then return jsonb_build_object('ok', false, 'reason', 'pre'); end if;
    -- 伺服器驗證的條件：run = 真的打過一場（場次紀錄只留幾天，所以每日遊玩摘要也算）；enh = 目前擁有強化過的裝備
    if qd ->> 'need' = 'run' and not exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is not null
            and coalesce(r.play_s, floor(extract(epoch from r.settled_at - r.started_at))::integer) >= coalesce((qd ->> 'secs')::integer, 0))
        and not exists (select 1 from public.play_day pd where pd.user_id = uid and pd.runs > 0 and pd.play_s >= coalesce((qd ->> 'secs')::integer, 0)) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    if qd ->> 'need' = 'enh' and not exists (select 1 from public._inv_all(d) t(x) where jsonb_typeof(t.x -> 'e') = 'number' and (t.x ->> 'e')::numeric >= 1) then
        return jsonb_build_object('ok', false, 'reason', 'need');
    end if;
    -- 發放：全部放得進背包才發（不進暫存箱、不寄信、不折金幣）
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(qd -> 'give') = 'array' then qd -> 'give' else '[]'::jsonb end) with ordinality t(x, i) order by t.i loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 1), 1);
        if k = '@weapon' then k := coalesce(qc -> 'wp' ->> coalesce(d ->> 'cls', 'knight'), qc -> 'wp' ->> 'knight'); end if;
        continue when k is null or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        res := public._bag_add(d, k, n, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
        got := got || jsonb_build_array(jsonb_build_array(k, n));
        if (c -> 'items' -> k) ? 'sell' then alog := alog || jsonb_build_array(jsonb_build_object('k', k, 'ev', 'quest', 'u', d -> 'uid', 'ref', jsonb_build_object('q', p_q))); end if; -- 裝備一次發一件：識別碼就是剛配出來的 uid
        econ := econ || jsonb_build_object(case when k = 'stone' then 'stone_in|quest' else 'quest_out:' || k || '|' || p_q end, n);
    end loop;
    gold := greatest(coalesce((qd ->> 'gold')::numeric, 0), 0);
    if qd ? 'nov0' and exists (select 1 from public.nbpack_credit nr where nr.user_id = uid and nr.box) then gold := 0; end if; -- T-I09：領過舊補給箱（◉200）的帳號，nb1 不再發 ◉200
    if gold > 0 then
        d := d || jsonb_build_object('gold', (case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end) + gold);
        econ := econ || jsonb_build_object('gold_in:quest|' || p_q, gold);
    end if;
    if jsonb_array_length(got) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
    insert into public.quest_log (user_id, q, env, got) values (uid, p_q, public._client() ->> 'ch', jsonb_build_object('gold', gold, 'items', got));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    perform public._econ(uid, econ || jsonb_build_object('quest|' || p_q, 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'gold', gold, 'got', got);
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

create or replace function public._gear_sig(p_d jsonb, p_gk jsonb) returns text
language sql immutable set search_path = '' as $$
    select coalesce(string_agg(z.s, ',' order by z.s), '') from (
        select coalesce(t.x ->> 'u', '?') || ':' || (t.x ->> 'k') || ':' || case when jsonb_typeof(t.x -> 'e') = 'number' then floor((t.x ->> 'e')::numeric)::text else '0' end
            || case when t.x ? 'nb' then ':b' else '' end as s -- T-I09：新手綁定也算（存檔拿掉 nb 會走逐件比對，以雲端為準補回）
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
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'bag:' || i)); end if;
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
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'eq:' || key)); end if;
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
                if public._ge(v) <> public._ge(o -> 'x') or (v ? 'nb') <> ((o -> 'x') ? 'nb') then attr := attr || jsonb_build_array(jsonb_build_object('x', v, 'to', o -> 'x', 'at', 'box:' || i)); end if;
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

create or replace function public.ops_snapshot() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        vp as (select p.id, p.created_at, p.last_seen, coalesce(p.guest, false) as guest, (p.created_at at time zone 'Asia/Taipei')::date as cday
            from public.profiles p where p.role = 'player' and not p.banned),
        pd as (select x.day, x.user_id, x.runs, x.wins, x.play_s, x.gold, x.kills, x.oc, x.dg, x.cls
            from public.play_day x join vp on vp.id = x.user_id cross join d where x.env = 'prod' and x.day > d.d0 - 60),
        ob as (select o.run, o.user_id, o.at, (o.at at time zone 'Asia/Taipei')::date as day, o.dungeon, o.diff, o.cls, o.outcome, o.play_s, o.gold
            from public.run_obs o join vp on vp.id = o.user_id where o.env = 'prod' and o.role = 'player' and o.at > now() - interval '30 days'),
        days as (select (d.d0 - g.i) as day from d cross join generate_series(0, 29) g(i)),
        -- 新手引導：最近 14 天建立的一般玩家（q = 存檔裡的任務進度；t = 各里程碑的時間）
        nb as (select vp.id, vp.created_at, vp.last_seen, s.data -> 'q' as q, coalesce(s.data -> 'q' -> 't', '{}'::jsonb) as t
            from vp left join public.saves s on s.user_id = vp.id where vp.created_at > now() - interval '14 days'),
        -- 每位玩家最近 3 天的金幣效率（異常候選用；只留有 10 分鐘以上戰鬥時間的人）
        gph as (select pd.user_id, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                sum(pd.gold) * 3600.0 / nullif(sum(pd.play_s), 0) as g
            from pd cross join d where pd.day > d.d0 - 3 group by pd.user_id having sum(pd.play_s) >= 600),
        -- 各副本難度的通關秒數中位數（最近 30 天、至少 10 場通關）
        dgm as (select ob.dungeon, ob.diff, percentile_cont(0.5) within group (order by ob.play_s) as p50, count(*) as n
            from ob where ob.outcome = 'win' and ob.play_s > 0 group by 1, 2 having count(*) >= 10),
        gold as (select s.user_id, (s.data ->> 'gold')::numeric as g from public.saves s join vp on vp.id = s.user_id where jsonb_typeof(s.data -> 'gold') = 'number'),
        -- 留存用：新帳號（最近 30 天註冊）、副本活動日、戰鬥日（副本＋團本開戰）
        coh as (select vp.id, vp.cday, vp.guest, (vp.last_seen at time zone 'Asia/Taipei')::date as lday from vp cross join d where vp.cday > d.d0 - 30),
        rday as (select distinct rm.user_id, (rr.started_at at time zone 'Asia/Taipei')::date as day
            from public.raid_members rm join public.raid_rooms rr on rr.id = rm.room join coh on coh.id = rm.user_id
            where rr.env = 'prod' and rr.started_at is not null and rm.joined_at <= rr.started_at and (rm.left_at is null or rm.left_at >= rr.started_at)),
        cdg as (select c.id, bool_or(p.day = c.cday) as d0, bool_or(p.day = c.cday + 1) as d1, bool_or(p.day = c.cday + 3) as d3, bool_or(p.day = c.cday + 7) as d7
            from coh c join pd p on p.user_id = c.id group by c.id),
        ccb as (select c.id, bool_or(a.day = c.cday + 1) as c1, bool_or(a.day = c.cday + 3) as c3, bool_or(a.day = c.cday + 7) as c7
            from coh c join (select pd.user_id, pd.day from pd union select rday.user_id, rday.day from rday) a on a.user_id = c.id group by c.id),
        sold as (select si.seller, si.buyer, si.price, coalesce(si.fee, 0) as fee, st.kind, st.sink
            from public.stall_items si join public.stalls st on st.id = si.stall_id where si.env = 'prod' and si.state = 'sold' and si.sold_at > now() - interval '7 days')
        select jsonb_build_object(
            'schema', 'oldland.ops.snapshot/1',
            'at', now(), 'day', (select d0 from d), 'tz', 'Asia/Taipei',
            'source', jsonb_build_object('env', 'prod', 'simulated', false),
            -- 1. 帳號
            'accounts', (select jsonb_build_object('total', count(*), 'players', count(*) filter (where pp.role = 'player' and not pp.banned), 'banned', count(*) filter (where pp.banned),
                'guest', count(*) filter (where pp.role = 'player' and not pp.banned and coalesce(pp.guest, false)),
                'seen24', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '24 hours'),
                'seen7d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '7 days'),
                'seen30d', count(*) filter (where pp.role = 'player' and not pp.banned and pp.last_seen > now() - interval '30 days'),
                'roles', (select jsonb_object_agg(z.role, z.n) from (select role, count(*) as n from public.profiles group by 1) z)) from public.profiles pp),
            -- 2. 每日（最近 30 個台灣日期）：活躍人數、場次、通關、戰鬥秒數、金幣、新帳號
            'daily', (select jsonb_agg(jsonb_build_object('day', ds.day, 'dau', coalesce(a.dau, 0), 'runs', coalesce(a.runs, 0), 'wins', coalesce(a.wins, 0), 'play_s', coalesce(a.play_s, 0),
                    'gold', coalesce(a.gold, 0), 'kills', coalesce(a.kills, 0), 'p50_s', a.p50_s, 'new', coalesce(n.n, 0), 'new_guest', coalesce(n.g, 0)) order by ds.day)
                from days ds
                left join (select pd.day, count(*) as dau, sum(pd.runs) as runs, sum(pd.wins) as wins, sum(pd.play_s) as play_s, sum(pd.gold) as gold, sum(pd.kills) as kills,
                    round(percentile_cont(0.5) within group (order by pd.play_s)) as p50_s from pd group by pd.day) a on a.day = ds.day
                left join (select vp.cday, count(*) as n, count(*) filter (where vp.guest) as g from vp group by vp.cday) n on n.cday = ds.day),
            'active', (select jsonb_build_object(
                'wau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 7), 'wau_prev', count(distinct pd.user_id) filter (where pd.day > d.d0 - 14 and pd.day <= d.d0 - 7),
                'mau', count(distinct pd.user_id) filter (where pd.day > d.d0 - 30)) from pd cross join d),
            -- 每人每日戰鬥時間分布（最近 7 天；單位：人日）
            'play_buckets', (select jsonb_build_object('lt5', count(*) filter (where pd.play_s < 300), 'm5_15', count(*) filter (where pd.play_s >= 300 and pd.play_s < 900),
                'm15_30', count(*) filter (where pd.play_s >= 900 and pd.play_s < 1800), 'm30_60', count(*) filter (where pd.play_s >= 1800 and pd.play_s < 3600),
                'm60_120', count(*) filter (where pd.play_s >= 3600 and pd.play_s < 7200), 'gt120', count(*) filter (where pd.play_s >= 7200)) from pd cross join d where pd.day > d.d0 - 7),
            'outcomes_7d', (select jsonb_object_agg(z.k, z.n) from (select o.key as k, sum((o.value #>> '{}')::numeric) as n from pd cross join d cross join lateral jsonb_each(pd.oc) o where pd.day > d.d0 - 7 group by 1) z),
            -- 3. 留存：最近 30 天每個註冊日的新帳號。三種口徑分開，不可互相代替：
            --    d0／d1／d3／d7＝副本活動留存：第 N 個台灣日期有副本結算（play_day）。
            --    c1／c3／c7＝戰鬥留存：第 N 天有副本結算或參加過開戰的團本（團本房間只保留 14 天，更早的世代只算到副本）。
            --    l1／l3／l7＝登入回訪（下限式）：最後登入日（profiles.last_seen）在第 N 天或之後。不是「第 N 天當天有登入」；
            --              逐日登入紀錄要等研發部的 public.seen_day（login 欄位，見 patch-ops-data-v1）。
            'cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'guest', z.guest, 'played', z.played, 'd0', z.p0, 'd1', z.p1, 'd3', z.p3, 'd7', z.p7,
                    'c1', z.c1, 'c3', z.c3, 'c7', z.c7, 'l1', z.l1, 'l3', z.l3, 'l7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where c.guest) as guest, count(g.id) as played,
                    count(*) filter (where g.d0) as p0, count(*) filter (where g.d1) as p1, count(*) filter (where g.d3) as p3, count(*) filter (where g.d7) as p7,
                    count(*) filter (where b.c1) as c1, count(*) filter (where b.c3) as c3, count(*) filter (where b.c7) as c7,
                    count(*) filter (where c.lday >= c.cday + 1) as l1, count(*) filter (where c.lday >= c.cday + 3) as l3, count(*) filter (where c.lday >= c.cday + 7) as l7
                from coh c left join cdg g on g.id = c.id left join ccb b on b.id = c.id group by c.cday) z),
            'login_cohorts', (select jsonb_agg(jsonb_build_object('day', z.cday, 'n', z.n, 'd1', z.l1, 'd3', z.l3, 'd7', z.l7) order by z.cday) from (
                select c.cday, count(*) as n, count(*) filter (where s.l1) as l1, count(*) filter (where s.l3) as l3, count(*) filter (where s.l7) as l7
                from coh c left join (select c2.id, bool_or(sd.day = c2.cday + 1) as l1, bool_or(sd.day = c2.cday + 3) as l3, bool_or(sd.day = c2.cday + 7) as l7
                    from coh c2 join public.seen_day sd on sd.user_id = c2.id and sd.env = 'prod' group by c2.id) s on s.id = c.id
                where c.cday >= (select min(s0.day) from public.seen_day s0 where s0.env = 'prod') -- 研發部：開始記錄之前註冊的世代沒有逐日登入資料，不輸出（不當成 0）
                group by c.cday) z),
            -- 4. 新手漏斗（最近 14 天的新帳號走到引導的哪一步；口徑同研發部 ops-daily-readonly.sql）
            'newbie', (select jsonb_build_object('accounts', count(*), 'guided', count(*) filter (where nb.q is not null and nb.q ->> 'old' is null),
                'steps', jsonb_build_object('town', count(*) filter (where nb.t ? 's'), 'nb1', count(*) filter (where nb.t ? 'nb1'), 'eq', count(*) filter (where nb.t ? 'eq'), 'nb2', count(*) filter (where nb.t ? 'nb2'),
                    'run', count(*) filter (where nb.t ? 'run'), 'end', count(*) filter (where nb.t ? 'end'), 'nb3', count(*) filter (where nb.t ? 'nb3'), 'nb4', count(*) filter (where nb.t ? 'nb4'),
                    'enh', count(*) filter (where nb.t ? 'enh'), 'done', count(*) filter (where nb.t ? 'done')),
                'skip', count(*) filter (where nb.t ? 'skip'),
                'idle24', count(*) filter (where nb.q is not null and nb.q ->> 'done' is null and not nb.t ? 'skip' and nb.last_seen < now() - interval '24 hours'),
                'secs', jsonb_build_object(
                    'to_run', percentile_cont(0.5) within group (order by (nb.t ->> 'run')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'run' and nb.t ? 's'),
                    'to_end', percentile_cont(0.5) within group (order by (nb.t ->> 'end')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'end' and nb.t ? 's'),
                    'to_done', percentile_cont(0.5) within group (order by (nb.t ->> 'done')::numeric - (nb.t ->> 's')::numeric) filter (where nb.t ? 'done' and nb.t ? 's'))) from nb),
            'newbie_claims', (select jsonb_object_agg(z.q, z.n) from (select ql.q, count(*) as n from public.quest_log ql join vp on vp.id = ql.user_id where ql.env = 'prod' and ql.at > now() - interval '14 days' group by 1
                union all select 'nbpack' || g.stage, count(*) from public.nbpack_log g join vp on vp.id = g.user_id where g.env = 'prod' and g.at > now() - interval '14 days' group by g.stage) z),
            -- 5. 職業：出征場次與人數（play_day.cls；7 天／30 天），以及轉職階段分布（rank_rec 快照：職業、職業系、階段、人數、滿級人數、平均等級）
            'class_runs', (select jsonb_object_agg(z.c, jsonb_build_array(z.r7, z.u7, z.r30, z.u30)) from (
                select e.key as c, coalesce(sum(e.value::numeric) filter (where pd.day > d.d0 - 7), 0) as r7, count(distinct pd.user_id) filter (where pd.day > d.d0 - 7) as u7,
                    sum(e.value::numeric) as r30, count(distinct pd.user_id) as u30
                from pd cross join d cross join lateral jsonb_each_text(pd.cls) e where pd.day > d.d0 - 30 group by 1) z),
            'jobs', (select jsonb_agg(jsonb_build_array(z.cls, z.sys, z.st, z.n, z.mx, z.lv) order by z.st, z.n desc) from (
                select r.cls, r.sys, r.st, count(*) as n, count(*) filter (where r.mx) as mx, round(avg(r.lv), 1) as lv from public.rank_rec r join vp on vp.id = r.user_id group by 1, 2, 3) z),
            'jobs_at', (select m.at from public.rank_meta m where m.id = 1),
            -- 6. 副本：各副本難度的挑戰與通關（run_obs；[副本, 難度, 7天場次, 7天通關, 7天人數, 7天陣亡, 7天撤退, 30天場次, 30天通關, 通關秒數中位數, 最快通關秒數]）
            'dungeons', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n7, z.w7, z.u7, z.dead7, z.ret7, z.n30, z.w30, z.p50, z.mn) order by z.n30 desc) from (
                select ob.dungeon, ob.diff, count(*) filter (where ob.at > now() - interval '7 days') as n7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'win') as w7,
                    count(distinct ob.user_id) filter (where ob.at > now() - interval '7 days') as u7,
                    count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'dead') as dead7, count(*) filter (where ob.at > now() - interval '7 days' and ob.outcome = 'retreat') as ret7,
                    count(*) as n30, count(*) filter (where ob.outcome = 'win') as w30,
                    round(percentile_cont(0.5) within group (order by ob.play_s) filter (where ob.outcome = 'win')) as p50, min(ob.play_s) filter (where ob.outcome = 'win') as mn
                from ob group by 1, 2) z),
            'first_clears', (select jsonb_agg(jsonb_build_array(z.dungeon, z.diff, z.n) order by z.dungeon, z.diff) from (
                select f.dungeon, f.diff, count(*) as n from public.run_firsts f join vp on vp.id = f.user_id group by 1, 2) z),
            -- 7. 經濟：每日 × 口徑 × 指標（[日期, 口徑, 指標, 數量]；口徑 faucet 產出／sink 回收／xfer 轉移／gm GM 發放／test 測試補給）
            'econ', (select jsonb_agg(jsonb_build_array(z.day, z.kind, z.m, z.v) order by z.day, z.kind, z.m) from (
                select ed.day, public._econ_kind(ed.m) as kind, ed.m, sum(ed.v) as v from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and public._econ_kind(ed.m) <> 'other' group by 1, 2, 3) z),
            -- 強化成敗、強化石、帳號建立等非金幣指標（[指標, 細項, 7天, 30天]）
            'econ_misc', (select jsonb_agg(jsonb_build_array(z.m, z.dim, z.v7, z.v30) order by z.m, z.dim) from (
                select ed.m, ed.dim, coalesce(sum(ed.v) filter (where ed.day > d.d0 - 7), 0) as v7, sum(ed.v) as v30 from public.econ_daily ed cross join d
                where ed.env = 'prod' and ed.role = 'player' and ed.day > d.d0 - 30 and ed.m in ('enh_ok', 'enh_fail', 'stone_out:enhance', 'acct_new', 'acct_link', 'job_reset', 'spins') group by 1, 2) z),
            'holdings', (select jsonb_build_object('day', es.day, 'at', es.at, 'player', es.v -> 'player') from public.econ_snap es order by es.day desc limit 1),
            'gold_dist', (select jsonb_build_object('n', count(*), 'sum', coalesce(sum(g.g), 0), 'p50', percentile_cont(0.5) within group (order by g.g), 'p90', percentile_cont(0.9) within group (order by g.g),
                'p99', percentile_cont(0.99) within group (order by g.g), 'max', max(g.g),
                'top10', (select coalesce(sum(t.g), 0) from (select g2.g from gold g2 order by g2.g desc limit 10) t)) from gold g),
            -- 前 10 名的持有量；帳號代碼只附在持有全服 10% 以上的人（集中度異常候選），其他人只給數字
            'gold_top', (select jsonb_agg(jsonb_build_array(case when t.g >= 0.1 * (select sum(g3.g) from gold g3) then left(t.user_id::text, 8) end, t.g) order by t.g desc)
                from (select g.user_id, g.g from gold g order by g.g desc limit 10) t),
            -- 穿在身上的裝備強化等級分布（{ 強化等級: 件數 }）
            'enh_dist', (select jsonb_object_agg(z.e, z.n) from (
                select least(greatest((b.x ->> 'e')::numeric, 0), 30)::int as e, count(*) as n
                from public.saves s join vp on vp.id = s.user_id cross join lateral jsonb_each(case when jsonb_typeof(s.data -> 'eq') = 'object' then s.data -> 'eq' else '{}'::jsonb end) b(kk, x)
                where jsonb_typeof(b.x) = 'object' and b.x ? 'k' and jsonb_typeof(b.x -> 'e') = 'number' group by 1) z),
            -- 8. 市集（最近 7 天成交；玩家之間的成交是轉移，手續費與 GM 供應攤才是回收）
            'market', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(s.price), 0), 'fee', coalesce(sum(s.fee) filter (where not s.sink), 0),
                'sink', coalesce(sum(s.price) filter (where s.sink), 0), 'buyers', count(distinct s.buyer), 'sellers', count(distinct s.seller),
                'open', (select count(*) from public.stalls st where st.env = 'prod' and st.closed_at is null)) from sold s),
            'market_pairs', (select jsonb_agg(jsonb_build_array(left(z.seller::text, 8), left(z.buyer::text, 8), z.n, z.gold) order by z.gold desc) from (
                select s.seller, s.buyer, count(*) as n, sum(s.price) as gold from sold s where s.kind = 'player' and not s.sink group by 1, 2 having count(*) >= 3 order by sum(s.price) desc limit 5) z),
            -- 9. 社群：戰友、團隊討伐（公會尚未實裝，沒有資料表）
            -- 研發部：friends 每段戰友關係是雙向兩列，links／new7d 是列數（≈ 關係數 × 2）；pairs／new7d_pairs 才是關係數。pending 只算一般玩家送出、14 天內還有效的邀請
            'friends', (select jsonb_build_object('links', count(*), 'users', count(distinct f.user_id), 'new7d', count(*) filter (where f.at > now() - interval '7 days'),
                'pairs', count(*) filter (where f.user_id < f.fid), 'new7d_pairs', count(*) filter (where f.user_id < f.fid and f.at > now() - interval '7 days'),
                'pending', (select count(*) from public.friend_reqs r join vp on vp.id = r.from_uid where r.env = 'prod' and r.st = 'p' and r.at > now() - interval '14 days')) from public.friends f join vp on vp.id = f.user_id where f.env = 'prod'),
            'raids', (select jsonb_agg(jsonb_build_array(z.boss, z.r7, z.s7, z.w7, z.f7, z.avg_n, z.solo7, z.r30) order by z.r30 desc) from (
                select rr.boss, count(*) filter (where rr.created_at > now() - interval '7 days') as r7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null) as s7,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'win') as w7, count(*) filter (where rr.created_at > now() - interval '7 days' and rr.result = 'fail') as f7,
                    round(avg(rr.n) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null), 2) as avg_n,
                    count(*) filter (where rr.created_at > now() - interval '7 days' and rr.started_at is not null and rr.n = 1) as solo7, count(*) as r30
                from public.raid_rooms rr where rr.env = 'prod' and rr.created_at > now() - interval '30 days' group by 1) z),
            'raid_users', (select jsonb_build_object('u7', count(distinct rm.user_id) filter (where rm.joined_at > now() - interval '7 days'), 'u30', count(distinct rm.user_id))
                from public.raid_members rm join vp on vp.id = rm.user_id where rm.env = 'prod' and rm.joined_at > now() - interval '30 days'),
            -- 10. 玩家回報：標題只在資料庫內用關鍵字分類，不輸出任何玩家寫的文字（分類規則同 src/analyze/feedback.js）。每筆只有 [編號, 日期, 狀態, 類別, 截圖數, 已回覆]
            'bugs', (select jsonb_build_object('by_state', (select jsonb_object_agg(z.state, z.n) from (select state, count(*) as n from public.bug_reports group by 1) z),
                'new7d', count(*) filter (where b.created_at > now() - interval '7 days'), 'cat_v', 1,
                'items', (select jsonb_agg(jsonb_build_array(x.id, (x.created_at at time zone 'Asia/Taipei')::date, x.state,
                        case when x.title ~* '卡|當|閃退|黑畫面|白畫面|讀取|登入|登不|進不|斷線|連線|無法' then 'crash'
                            when x.title ~* '搖桿|操作|手機|觸控|按鈕|直向|橫向|iphone|ios|android|音效|聲音' then 'control'
                            when x.title ~* '消失|不見|沒拿到|沒有拿到|扣|金幣|強化|擺攤|上架|信件|補償|裝備' then 'asset'
                            when x.title ~* '太強|太弱|太難|太簡單|平衡|傷害|判定|掉落|掉寶|機率|難度|王' then 'balance'
                            when x.title ~* '希望|建議|可以.*嗎|能不能|增加|新增|開放|公會|交易' then 'wish'
                            when x.title ~* '錯字|說明|顯示|翻譯|文字|名次|更新' then 'text' else 'other' end,
                        x.shots, x.reply is not null) order by x.created_at desc)
                    from (select bb.id, bb.created_at, bb.state, bb.title, bb.shots, bb.reply from public.bug_reports bb where bb.created_at > now() - interval '30 days' order by bb.created_at desc limit 60) x)) from public.bug_reports b),
            -- 11. 異常來源：遊戲端既有的資產異常旗標、存檔異常、營運事件；加上營運部自己的候選（金幣效率、過快通關、帳號暴增）
            'flags_open', (select jsonb_object_agg(z.kk, jsonb_build_array(z.n, z.new24)) from (select f.kind || '|' || f.sev as kk, count(*) as n, count(*) filter (where f.at > now() - interval '24 hours') as new24
                from public.asset_flags f where f.state = 'open' group by 1) z),
            -- 遊戲端已經判定的高風險旗標（風險 3 以上、最多 10 筆）才附帳號代碼，方便 GM 對照
            'flags_top', (select jsonb_agg(jsonb_build_array(f.id, f.kind, f.sev, f.n, left(f.user_id::text, 8), coalesce(p.role, '?'), f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags where state = 'open' and sev >= 3 order by sev desc, last_at desc limit 10) f left join public.profiles p on p.id = f.user_id),
            'scan_at', (select v -> 'scan_at' from public.game_config where k = 'assets'),
            'save_anoms_7d', (select jsonb_build_object('n', count(*), 'users', count(distinct a.user_id), 'by', (select jsonb_object_agg(z.res, z.n) from (select res, count(*) as n from public.save_anoms where at > now() - interval '7 days' group by 1) z))
                from public.save_anoms a where a.at > now() - interval '7 days'),
            'events_open', (select jsonb_object_agg(z.kk, z.n) from (select e.sev || '|' || e.kind as kk, count(*) as n from public.ops_events e where e.state <> 'closed' group by 1) z),
            'gph_stats', (select jsonb_build_object('n', count(*), 'avg', avg(gph.g), 'sd', stddev_samp(gph.g), 'p50', percentile_cont(0.5) within group (order by gph.g), 'p99', percentile_cont(0.99) within group (order by gph.g)) from gph),
            -- 只附金幣效率達中位數 5 倍以上的帳號（最多 10 個）；其他人只進上面的分布統計
            'gph_top', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.runs, t.wins, t.play_s, t.gold, t.kills, round(t.g)) order by t.g desc)
                from (select * from gph where gph.g >= 5 * (select percentile_cont(0.5) within group (order by g2.g) from gph g2) order by g desc limit 10) t),
            'fast_wins', (select jsonb_agg(jsonb_build_array(left(t.user_id::text, 8), t.dungeon, t.diff, t.play_s, round(t.p50), t.day) order by t.play_s::numeric / t.p50) from (
                select ob.user_id, ob.dungeon, ob.diff, ob.play_s, m.p50, ob.day from ob join dgm m on m.dungeon = ob.dungeon and m.diff = ob.diff
                where ob.outcome = 'win' and ob.play_s > 0 and ob.at > now() - interval '7 days' and ob.play_s < m.p50 * 0.35 order by ob.play_s::numeric / m.p50 limit 20) t),
            'new_burst', (select jsonb_agg(jsonb_build_array(z.h, z.n) order by z.n desc) from (
                select to_char(date_trunc('hour', vp.created_at at time zone 'Asia/Taipei'), 'YYYY-MM-DD HH24:00') as h, count(*) as n from vp where vp.created_at > now() - interval '48 hours' group by 1 order by count(*) desc limit 3) z),
            'runs_open', (select jsonb_build_object('n', count(*), 'over60', count(*) filter (where r.started_at < now() - interval '60 minutes')) from public.runs r where r.settled_at is null),
            -- 12. 伺服器狀態與資料涵蓋範圍（判斷哪些指標「資料不足」）
            'ops', (select jsonb_build_object('mode', v -> 'prod' -> 'mode', 'pause', v -> 'prod' -> 'pause') from public.game_config where k = 'ops'),
            'coverage', jsonb_build_object(
                'play_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.play_day where env = 'prod'),
                'econ_daily', (select jsonb_build_array(min(day), max(day), count(*)) from public.econ_daily where env = 'prod'),
                'run_obs', (select jsonb_build_array(min((at at time zone 'Asia/Taipei')::date), max((at at time zone 'Asia/Taipei')::date), count(*)) from public.run_obs where env = 'prod'),
                'profiles', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.profiles),
                'seen_day', (select jsonb_build_array(min(day), max(day), count(*)) from public.seen_day where env = 'prod'),
                'raid_rooms', (select jsonb_build_array(min((created_at at time zone 'Asia/Taipei')::date), max((created_at at time zone 'Asia/Taipei')::date), count(*)) from public.raid_rooms where env = 'prod')),
            'db_bytes', pg_database_size(current_database())
        )
    );
end $ops$;

-- 行銷來源歸因彙總（契約 oldland.mkt.attribution/1；每個代碼每天少於 3 個註冊併入 _other）
create or replace function public.ops_attribution() returns jsonb
language plpgsql stable security definer set search_path = '' as $ops$
begin
    -- 同一時間只算一份（營運部同一個交易裡先後呼叫兩個函式可以重入；另一條連線同時呼叫 → busy，稍後重試）
    if not pg_try_advisory_xact_lock(20261215, 1) then raise exception 'ops data busy' using errcode = '55P03'; end if;
    return (
        with d as (select (now() at time zone 'Asia/Taipei')::date as d0),
        a as (select p.id, (p.created_at at time zone 'Asia/Taipei')::date as day, p.ref as code, coalesce(p.utm ->> 'source', '(none)') as src
            from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is not null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30),
        x as (select a.*, exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod') as fr,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 1) as r1,
                exists (select 1 from public.play_day pd where pd.user_id = a.id and pd.env = 'prod' and pd.day = a.day + 7) as r7 from a),
        c as (select x.code, x.day, count(*) as signups, count(*) filter (where x.fr) as first_runs, count(*) filter (where x.r1) as d1, count(*) filter (where x.r7) as d7 from x group by 1, 2),
        m as (select case when c.signups < 3 then '_other' else c.code end as code, c.day, sum(c.signups) as signups, sum(c.first_runs) as first_runs, sum(c.d1) as d1, sum(c.d7) as d7 from c group by 1, 2)
        select jsonb_build_object(
            'schema', 'oldland.mkt.attribution/1',
            'generatedAt', now(), 'day', (select d0 from d), 'simulated', false,
            'items', coalesce((select jsonb_agg(jsonb_build_object('code', m.code, 'day', m.day, 'visits', 0, 'signups', m.signups, 'first_runs', m.first_runs, 'd1_retained', m.d1, 'd7_retained', m.d7) order by m.day, m.code) from m), '[]'::jsonb),
            'sources', coalesce((select jsonb_agg(jsonb_build_object('day', z.day, 'utm_source', z.src, 'signups', z.n, 'first_runs', z.fr, 'd1_retained', z.r1, 'd7_retained', z.r7) order by z.day, z.src) from (
                select x.day, x.src, count(*) as n, count(*) filter (where x.fr) as fr, count(*) filter (where x.r1) as r1, count(*) filter (where x.r7) as r7 from x group by 1, 2 having count(*) >= 3) z), '[]'::jsonb),
            -- 對照組：同期間沒有 ref 的新帳號（自然流量），只給總數
            'organic', (select jsonb_build_object('signups', count(*)) from public.profiles p cross join d where p.role = 'player' and not p.banned and p.ref is null and (p.created_at at time zone 'Asia/Taipei')::date > d.d0 - 30)
        )
    );
end $ops$;

revoke all on function public.ops_snapshot(), public.ops_attribution() from public, anon, authenticated;

-- 營運部的 API 憑證：只存 SHA-256（憑證是 256 位元隨機值，不需要慢雜湊；資料庫外洩也還原不出憑證）。可以同時有多把（輪替：先加新的、營運部換好、再撤銷舊的）
--   新增：經營者在自己電腦執行 node tools/ops-api-key.mjs，把它印出的一行 insert 貼到 SQL Editor（只含雜湊）；憑證本身只顯示在經營者的終端機，不經過 AI 對話與 Git
--   撤銷：update public.ops_keys set revoked_at = now() where label = '<名稱>';（立即生效）
--   開 RLS、沒有 policy、沒有 grant：任何用戶端角色都讀不到
create table if not exists public.ops_keys (
    id                  bigint generated always as identity primary key,
    label               text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash                bytea not null unique check (length(hash) = 32),
    created_at          timestamptz not null default now(),
    expires_at          timestamptz,                 -- null＝不過期（工具預設 180 天）
    revoked_at          timestamptz,                 -- 有值＝已撤銷
    last_used_at        timestamptz,
    last_snapshot_at    timestamptz,                 -- 頻率限制：同一把憑證、同一種查詢 60 秒一次
    last_attribution_at timestamptz,
    n_used              bigint not null default 0
);
alter table public.ops_keys enable row level security;
revoke all on table public.ops_keys from public, anon, authenticated;

-- 營運部取數：POST /rest/v1/rpc/ops_api　body {"p_what": "snapshot" | "attribution"}　標頭 x-ol-ops-key: <憑證>（憑證不放網址、不放 body）
--   回 200：和原契約完全相同的 JSON（oldland.ops.snapshot/1、oldland.mkt.attribution/1）
--   回 401 unauthorized（沒帶、格式錯、錯的、撤銷或過期的憑證，不區分）／400 bad_request／429 rate_limited（Retry-After）／503 busy（另一份正在算）
--   失敗一律用 response.status 回應、不丟例外：不在資料庫錯誤紀錄留下任何請求內容。不執行任意 SQL：只有兩個固定查詢
--   保護：同一把憑證同一時間只有一個請求（列鎖）、同一種查詢 60 秒一次、全服同一時間只算一份（建議鎖）、逾時＝anon 角色的 statement_timeout（Supabase 預設 3 秒）
--   只授權給 anon（營運部用公開的 anon 金鑰＋自己的憑證）；登入中的玩家（authenticated）不能呼叫
create or replace function public.ops_api(p_what text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $ops$
declare
    k    text;
    r    public.ops_keys;
    last timestamptz;
    wait integer;
    out  jsonb;
begin
    begin
        k := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-ol-ops-key';
    exception when others then k := null;
    end;
    if k is null or k !~ '^olk_[A-Za-z0-9_-]{43}$' then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    select * into r from public.ops_keys o
        where o.hash = sha256(convert_to(k, 'UTF8')) and o.revoked_at is null and (o.expires_at is null or o.expires_at > now())
        for update;
    if not found then
        perform set_config('response.status', '401', true); return jsonb_build_object('error', 'unauthorized');
    end if;
    if p_what is null or p_what not in ('snapshot', 'attribution') then
        perform set_config('response.status', '400', true); return jsonb_build_object('error', 'bad_request');
    end if;
    last := case p_what when 'snapshot' then r.last_snapshot_at else r.last_attribution_at end;
    if last > now() - interval '60 seconds' then
        wait := greatest(1, ceil(extract(epoch from last + interval '60 seconds' - now()))::integer);
        perform set_config('response.status', '429', true);
        perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', wait::text))::text, true);
        return jsonb_build_object('error', 'rate_limited', 'retry_after', wait);
    end if;
    if not pg_try_advisory_xact_lock(20261215, 1) then
        perform set_config('response.status', '503', true); return jsonb_build_object('error', 'busy');
    end if;
    -- 先記錄這次使用（失敗的計算也算一次，避免反覆重試）
    update public.ops_keys o set last_used_at = now(), n_used = o.n_used + 1,
        last_snapshot_at = case when p_what = 'snapshot' then now() else o.last_snapshot_at end,
        last_attribution_at = case when p_what = 'attribution' then now() else o.last_attribution_at end
        where o.id = r.id;
    begin
        out := case p_what when 'snapshot' then public.ops_snapshot() else public.ops_attribution() end;
    exception when others then -- 不把內部錯誤細節回給呼叫端（逾時與取消不會被這裡攔下，照常中止）
        perform set_config('response.status', '500', true); return jsonb_build_object('error', 'internal');
    end;
    return out;
end $ops$;
revoke all on function public.ops_api(text) from public, anon, authenticated;
grant execute on function public.ops_api(text) to anon;

-- 權限檢查（任何一項不成立 → 整份失敗、交易還原）：
--   1. public 裡沒有對 PUBLIC 開放執行的函式（不能直接呼叫的 trigger／event_trigger 函式除外，例如平台的 rls_auto_enable；其他一律算）
--   2. ops_api 只有 anon 能執行；兩個彙總函式誰都不能執行；ops_keys、seen_day 用戶端角色都沒有任何權限
--   3. 沒有 ops_reader（營運部不使用資料庫登入帳號）
do $$
declare bad text;
begin
    select string_agg(p.oid::regprocedure::text, ', ') into bad from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and has_function_privilege('public', p.oid, 'execute') and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype);
    if bad is not null then raise exception '有對 PUBLIC 開放執行的函式（先 revoke from public 再套用）：%', bad; end if;
    if has_function_privilege('public', 'public.ops_api(text)', 'execute') or has_function_privilege('authenticated', 'public.ops_api(text)', 'execute')
        or not has_function_privilege('anon', 'public.ops_api(text)', 'execute') then raise exception 'ops_api 的權限不對（只能 anon）'; end if;
    select string_agg(x.r || ':' || f, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_snapshot()', 'public.ops_attribution()']) f
        where has_function_privilege(x.r, f, 'execute');
    if bad is not null then raise exception '彙總函式開放給了：%', bad; end if;
    select string_agg(x.r || ':' || t, ', ') into bad from unnest(array['public', 'anon', 'authenticated']) x(r), unnest(array['public.ops_keys', 'public.seen_day']) t
        where has_table_privilege(x.r, t, 'select') or has_table_privilege(x.r, t, 'insert') or has_table_privilege(x.r, t, 'update') or has_table_privilege(x.r, t, 'delete');
    if bad is not null then raise exception '資料表開放給了：%', bad; end if;
    if exists (select 1 from pg_roles where rolname = 'ops_reader') then raise exception '不應該有 ops_reader（營運部改用 ops_api）'; end if;
end $$;

-- ───────────────────────── 新手階段禮包（T-I09，2026-12-18） ─────────────────────────
-- 取代一次性的「初心者補給箱＋治癒藥水」：一轉 JOB 等級（四個一轉職業取最高）到 1／5／10／15／20 各領一次，錯過可以補領、可以跳著領。
-- 每個帳號每一階一筆 nbpack_log（主鍵擋重複）；換職業、二轉、回溯沙漏、換裝置、訪客綁定 Google 都不會讓已領的階段重新可領。
-- 等級只看雲端存檔的 job.*.lv（由伺服器結算，_job_guard 擋用戶端改動）。內容與自選候選只在設定 game_config 'nbpack'：
--   on  開放對象，依站別 {"prod": "off"|"all", "beta": "tester"}　st { 階: { give [[道具, 數量], …], pick [可自選的裝備代號] } }
--   credit_at 既有帳號的「舊補給額度」快照完成的時間（_nbpack_credit_fill 只跑一次）
-- 禮包裝備帶實體標記 nb: 1（新手綁定）：不能擺攤（stall_open）、賣給商人只值 ◉1（shop_sell）、強化碎裂不留破碎精華（enhance_bless／bless_t_enh），
--   存檔上拿掉 nb 會被裝備守恆以雲端為準補回（_gear_sig 含 nb）。強化、祝福強化、覺醒、穿戴、倉庫照常。
-- 既有玩家：已經從舊制度拿到的治癒藥水（nbpack_credit，只用伺服器紀錄判定）與任務強化石（quest_log 實際紀錄）從 Lv.1 起依序抵扣，扣到 0 為止。
create table if not exists public.nbpack_log (
    user_id uuid not null references auth.users (id) on delete cascade,
    stage   integer not null,
    env     text not null default 'prod',
    at      timestamptz not null default now(),
    lv      integer not null,
    pick    text,
    got     jsonb not null,  -- { items: [[道具, 數量], …], u: [裝備識別碼], ded: { 道具: 抵扣數量 } }
    primary key (user_id, stage)
);
create index if not exists nbpack_log_at on public.nbpack_log (at);
alter table public.nbpack_log enable row level security;
revoke all on public.nbpack_log from anon, authenticated;
-- 舊「初心者補給」實際拿到的份量（抵扣用）。src：證據來源
--   v110 = 2026-12-06 v1.1.0 之前領的（備份 bak_v110 已有領取標記；那時補給箱沒有附藥水）
--   backup = 存檔備份與存檔時間把領取時間夾在同一個版本內　potions = 領取前後的藥水增量判定　unknown = 證據不足，按較少的份量（對玩家有利）
--   live = 補給發放當下由 save_put 記錄（設定 pot.gift 的實際值）
create table if not exists public.nbpack_credit (
    user_id uuid primary key references auth.users (id) on delete cascade,
    pot     jsonb not null default '{}'::jsonb, -- { pot_r: n, pot_o: n, pot_w: n }
    box     boolean not null default true,      -- 拿過補給箱（◉200）：nb1 的 ◉200 不再發
    src     text not null,
    at      timestamptz not null default now()
);
alter table public.nbpack_credit enable row level security;
revoke all on public.nbpack_credit from anon, authenticated;
insert into public.game_config (k, v) values ('nbpack', '{"on":{"prod":"off","beta":"tester"},"st":{
  "1":{"give":[["pot_r",1000],["pot_o",50],["pot_w",10],["stone",10],["tfscroll",10]],"pick":["w_sword2","w_staff2","w_bow2","w_blade2"]},
  "5":{"give":[["pot_r",800],["pot_o",75],["pot_w",20],["stone",10],["tfscroll",10],["w_body2",1]]},
  "10":{"give":[["pot_r",600],["pot_o",100],["pot_w",30],["stone",10],["tfscroll",10]],"pick":["g_sword1","c_sword1","g_sword1b","g_staff1","c_staff1","c_staff1b","g_bow1","c_bow1","c_bow1b","g_blade1","c_blade1","g_blade1b"]},
  "15":{"give":[["pot_r",400],["pot_o",125],["pot_w",50],["stone",10],["tfscroll",10],["c_legs1",1]]},
  "20":{"give":[["pot_r",200],["pot_o",150],["pot_w",90],["stone",10],["tfscroll",10]],"pick":["g_sword2","c_sword2","g_staff2","c_staff2","g_bow2","c_bow2","g_blade2","c_blade2"]}},
  "oldgift":{"e1":{"pot_r":200},"e2":{"pot_r":3000,"pot_o":500,"pot_w":200}}}'::jsonb)
    on conflict (k) do nothing;

-- 一轉 JOB 最高等級（雲端存檔）
create or replace function public._nbpack_lv(p_d jsonb) returns integer
language sql immutable set search_path = '' as $$
    select greatest(1, coalesce(max(floor((p_d -> 'job' -> c ->> 'lv')::numeric)::integer), 1))
    from unnest(array['knight', 'mage', 'archer', 'swordsman']) c
    where jsonb_typeof(p_d -> 'job' -> c -> 'lv') = 'number'
$$;

-- 這個帳號還沒抵扣完的舊額度 { 道具: 數量 }（舊補給藥水＋任務強化石 − 已抵扣），每次重新計算
create or replace function public._nbpack_left(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    with cr as (
        select t.k, sum(t.n)::integer as n from (
            select e.key as k, case when jsonb_typeof(e.value) = 'number' then greatest(floor((e.value #>> '{}')::numeric)::integer, 0) else 0 end as n
                from public.nbpack_credit c, jsonb_each(c.pot) e where c.user_id = p_uid
            union all
            select 'stone', coalesce((it ->> 1)::integer, 0) from public.quest_log l, jsonb_array_elements(case when jsonb_typeof(l.got -> 'items') = 'array' then l.got -> 'items' else '[]'::jsonb end) it
                where l.user_id = p_uid and it ->> 0 = 'stone'
            union all
            select e.key, -coalesce((e.value #>> '{}')::integer, 0) from public.nbpack_log g, jsonb_each(case when jsonb_typeof(g.got -> 'ded') = 'object' then g.got -> 'ded' else '{}'::jsonb end) e
                where g.user_id = p_uid
        ) t group by t.k)
    select coalesce(jsonb_object_agg(k, n) filter (where n > 0), '{}'::jsonb) from cr
$$;

-- 用戶端顯示用（account_bootstrap 一起回傳，不另外發請求）：{ on, lv, st, got: { 階: { at, pick, items, ded } }, left }
-- 開放對象：game_config 'nbpack' 的 on（all／tester／off，依站別）；另外可以設 only = [帳號 id, …]：有設定時只有清單裡的帳號看得到、領得到
-- （Beta 驗收用專用測試帳號，避免既有的測試玩家在共用存檔上提前領到真的道具；沒有 only 時行為不變）
-- fresh = 時間：這個時間之後建立的帳號也算在 only 裡（Beta 新建的角色一律走新的新手流程；之前就在的測試帳號不受影響）
-- 新手任務的 Beta 獎勵（qbeta）也照這個判斷：任務獎勵和禮包永遠同一套，不會出現「任務改發禮包、禮包卻看不到」的帳號
create or replace function public._nbpack_on(p_uid uuid, p_role text, p_c jsonb) returns boolean
language sql stable set search_path = '' as $$
    select public._quest_on(p_role, p_c) and (jsonb_typeof(p_c -> 'only') is distinct from 'array' or (p_c -> 'only') ? p_uid::text
        or (jsonb_typeof(p_c -> 'fresh') = 'string' and exists (select 1 from public.profiles pf where pf.id = p_uid and pf.created_at >= (p_c ->> 'fresh')::timestamptz)))
$$;

create or replace function public._nbpack_view(p_uid uuid, p_role text, p_d jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    with nc as (select coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb) as v)
    select jsonb_build_object(
        'on', public._nbpack_on(p_uid, p_role, nc.v),
        'lv', public._nbpack_lv(p_d),
        'st', nc.v -> 'st',
        'got', coalesce((select jsonb_object_agg(g.stage::text, jsonb_build_object('at', g.at, 'pick', g.pick, 'items', g.got -> 'items', 'ded', g.got -> 'ded')) from public.nbpack_log g where g.user_id = p_uid), '{}'::jsonb),
        'left', public._nbpack_left(p_uid))
    from nc
$$;

create or replace function public.nbpack_state() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('on', false); end if;
    return public._nbpack_view(uid, p.role, (select s.data from public.saves s where s.user_id = uid));
end $$;

-- 領取一個階段。p_pick：有自選的階段要給候選清單裡的裝備代號；p_rev：用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- 回傳 { ok: true, rev, data, stage, got: { items, u, ded } }
--   或 { ok: false, reason: banned | restart | ops | off | nostage | stale | done（附 got） | lv（附 lv） | bad | full（附 need：需要幾格空位、free：目前空位） }
-- 一個交易：鎖存檔列、檢查、抵扣、全部放得進背包才發（不進暫存箱、不寄信、不折金幣）、寫紀錄。
create or replace function public.nbpack_claim(p_stage integer, p_pick text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    c     jsonb := public._cfg();
    nc    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb);
    sd    jsonb;
    d     jsonb;
    rv    integer;
    lv    integer;
    lft   jsonb;
    it    jsonb;
    k     text;
    n     integer;
    dd    integer;
    res   jsonb;
    give  jsonb := '[]'::jsonb;
    items jsonb := '[]'::jsonb;
    ded   jsonb := '{}'::jsonb;
    us    jsonb := '[]'::jsonb;
    alog  jsonb := '[]'::jsonb;
    econ  jsonb;
    got   jsonb;
    i     integer;
    sim   jsonb;
    free  integer;
    used  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('quest', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if c is null or not public._nbpack_on(uid, p.role, nc) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sd := nc -> 'st' -> (p_stage::text);
    if p_stage is null or jsonb_typeof(sd) is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'nostage'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select g.got into got from public.nbpack_log g where g.user_id = uid and g.stage = p_stage;
    if found then return jsonb_build_object('ok', false, 'reason', 'done', 'got', got); end if;
    lv := public._nbpack_lv(d);
    if lv < p_stage then return jsonb_build_object('ok', false, 'reason', 'lv', 'lv', lv); end if;
    -- 自選：候選清單內、而且是真的裝備；沒有自選的階段不接受 p_pick
    if jsonb_typeof(sd -> 'pick') = 'array' then
        if p_pick is null or not (sd -> 'pick') ? p_pick or not (c -> 'items' -> p_pick) ? 'sell' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    elsif p_pick is not null then return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    -- 抵扣（舊額度從低階開始用掉）
    lft := public._nbpack_left(uid);
    for it in select t.x from jsonb_array_elements(case when jsonb_typeof(sd -> 'give') = 'array' then sd -> 'give' else '[]'::jsonb end) with ordinality t(x, o) order by t.o loop
        k := it ->> 0; n := greatest(coalesce((it ->> 1)::integer, 0), 0);
        continue when k is null or n <= 0 or not ((c -> 'items') ? k or (c -> 'stack') ? k);
        dd := least(n, coalesce((lft ->> k)::integer, 0));
        if dd > 0 then ded := ded || jsonb_build_object(k, dd); lft := lft || jsonb_build_object(k, (lft ->> k)::integer - dd); n := n - dd; end if;
        if n > 0 then give := give || jsonb_build_array(jsonb_build_array(k, n)); end if;
    end loop;
    if jsonb_typeof(sd -> 'pick') = 'array' then give := give || jsonb_build_array(jsonb_build_array(p_pick, 1)); end if;
    -- 背包：照順序放（先補同類堆疊、再用空格），任何一樣放不下就整份不發，回傳需要幾格
    sim := d;
    for it in select t.x from jsonb_array_elements(give) t(x) loop
        res := public._bag_add(sim, it ->> 0, (it ->> 1)::integer, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then
            select count(*) into free from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) <> 'object';
            free := free + greatest(coalesce((c ->> 'bag')::integer, 48) - jsonb_array_length(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end), 0);
            sim := d;
            for i in 0 .. jsonb_array_length(give) - 1 loop sim := public._bag_add(sim, give -> i ->> 0, (give -> i ->> 1)::integer, c || '{"box":0,"bag":120}'::jsonb) -> 'd'; end loop;
            select count(*) into used from jsonb_array_elements(sim -> 'bag') t(x) where jsonb_typeof(t.x) = 'object';
            select used - count(*) into used from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x) where jsonb_typeof(t.x) = 'object';
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', used, 'free', free);
        end if;
        sim := res -> 'd';
        if (c -> 'items' -> (it ->> 0)) ? 'sell' then -- 裝備：一次一件，識別碼就是剛配出來的 uid；寫上新手綁定
            select (t.o - 1)::integer into i from jsonb_array_elements(sim -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = sim ->> 'uid' and t.x ->> 'k' = it ->> 0 limit 1;
            sim := jsonb_set(sim, array['bag', i::text, 'nb'], '1'::jsonb);
            us := us || jsonb_build_array((sim ->> 'uid')::integer);
            alog := alog || jsonb_build_array(jsonb_build_object('k', it ->> 0, 'ev', 'nbpack', 'u', (sim ->> 'uid')::integer, 'ref', jsonb_build_object('stage', p_stage)));
        end if;
        items := items || jsonb_build_array(it);
    end loop;
    d := sim || jsonb_build_object('bagNew', true);
    got := jsonb_build_object('items', items, 'u', us, 'ded', ded);
    insert into public.nbpack_log (user_id, stage, env, lv, pick, got) values (uid, p_stage, coalesce(public._client() ->> 'ch', 'prod'), lv, case when jsonb_typeof(sd -> 'pick') = 'array' then p_pick end, got);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, alog);
    econ := jsonb_build_object('nbpack|' || p_stage, 1);
    for it in select t.x from jsonb_array_elements(items) t(x) loop
        econ := econ || jsonb_build_object(case when it ->> 0 = 'stone' then 'stone_in|nbpack' else 'nbpack_out:' || (it ->> 0) end, (it ->> 1)::integer);
    end loop;
    perform public._econ(uid, econ);
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'stage', p_stage, 'got', got);
end $$;

-- 既有帳號的舊補給額度快照（更新檔執行一次；之後由 save_put 在發放當下記錄 live）。只用伺服器紀錄判定，不用帳號建立時間推定。
-- 版本切換點：e1 → e2 = 設定變更紀錄中 loot.pot.gift 第一次變成 { 藥水: 瓶數 } 的時間（內測服 2026-12-14 11:55:57 UTC）。
-- 回傳各證據來源的筆數；已經做過（credit_at 有值）就不再做。
create or replace function public._nbpack_credit_fill() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    nc   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'nbpack'), '{}'::jsonb);
    e1   jsonb := coalesce(nc -> 'oldgift' -> 'e1', '{"pot_r":200}'::jsonb);
    e2   jsonb := coalesce(nc -> 'oldgift' -> 'e2', '{"pot_r":3000,"pot_o":500,"pot_w":200}'::jsonb);
    cut  timestamptz := (select min(l.at) from public.config_log l where l.k = 'loot' and jsonb_typeof(l.new_v -> 'pot' -> 'gift') = 'object');
    v110 uuid[] := '{}';
    a    record;
    t_no timestamptz;
    t_ys timestamptz;
    d0   jsonb;
    d1   jsonb;
    lo   timestamptz;
    hi   timestamptz;
    src  text;
    pot  jsonb;
    out  jsonb := '{}'::jsonb;
begin
    if nc ? 'credit_at' then return jsonb_build_object('skip', nc -> 'credit_at'); end if;
    if to_regclass('bak_v110.saves') is not null then
        execute $q$select coalesce(array_agg(b.user_id), '{}') from bak_v110.saves b where coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')$q$ into v110;
    end if;
    for a in select pr.id, pr.created_at, s.data, s.updated_at from public.profiles pr join public.saves s on s.user_id = pr.id
             where coalesce(s.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null')
               and not exists (select 1 from public.nbpack_credit c where c.user_id = pr.id) loop
        select max(b.created_at) into t_no from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null');
        select min(b.created_at) into t_ys from public.save_backups b where b.user_id = a.id and coalesce(b.data -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null');
        lo := greatest(a.created_at, coalesce(t_no, a.created_at));
        hi := coalesce(t_ys, a.updated_at); -- 領取標記最晚在這個時間就已經在存檔裡
        if a.id = any(v110) then src := 'v110'; pot := '{}'::jsonb;
        elsif cut is null or hi < cut then src := 'backup'; pot := e1;
        elsif lo >= cut then src := 'backup'; pot := e2;
        else
            d0 := (select b.data from public.save_backups b where b.user_id = a.id and b.created_at = t_no limit 1);
            d1 := coalesce((select b.data from public.save_backups b where b.user_id = a.id and b.created_at = t_ys limit 1), a.data);
            if (select coalesce(sum(case when x ->> 'k' = 'pot_o' then 1 when x ->> 'k' = 'pot_w' then 3 else 0 end * coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(d1) x)
             - (select coalesce(sum(case when x ->> 'k' = 'pot_o' then 1 when x ->> 'k' = 'pot_w' then 3 else 0 end * coalesce((x ->> 'n')::integer, 1)), 0) from public._inv_all(coalesce(d0, '{}'::jsonb)) x) >= 300 then
                src := 'potions'; pot := e2;
            else src := 'unknown'; pot := e1; end if;
        end if;
        insert into public.nbpack_credit (user_id, pot, box, src) values (a.id, pot, true, src) on conflict (user_id) do nothing;
        out := out || jsonb_build_object(src, coalesce((out ->> src)::integer, 0) + 1);
    end loop;
    update public.game_config set v = v || jsonb_build_object('credit_at', now(), 'credit_n', out) where k = 'nbpack';
    return out;
end $$;

-- 舊補給還在發放的期間（設定有 pot.gift）：save_put 在「這次存檔第一次出現領取標記」時記下實際份量（伺服器設定值，不看用戶端）
create or replace function public._nbpack_live(p_uid uuid, p_old jsonb, p_new jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    g jsonb;
begin
    if coalesce(p_old -> 'gift' ->> 'novice', '') not in ('', '0', 'false', 'null') or coalesce(p_new -> 'gift' ->> 'novice', '') in ('', '0', 'false', 'null') then return; end if;
    g := public._cfg() -> 'pot' -> 'gift';
    if g is null then return; end if; -- 已經停發：舊版用戶端寫的標記不代表真的拿到（補給箱與藥水都被 _save_guard 拿掉）
    begin
        insert into public.nbpack_credit (user_id, pot, box, src)
            values (p_uid, case jsonb_typeof(g) when 'number' then jsonb_build_object('pot_r', g) when 'object' then g else '{}'::jsonb end, true, 'live')
            on conflict (user_id) do nothing;
    exception when others then null;
    end;
end $$;

revoke execute on function public._nbpack_lv(jsonb), public._nbpack_on(uuid, text, jsonb), public._nbpack_left(uuid), public._nbpack_view(uuid, text, jsonb), public._nbpack_credit_fill(), public._nbpack_live(uuid, jsonb, jsonb),
    public.nbpack_state(), public.nbpack_claim(integer, text, integer) from public, anon, authenticated;
grant execute on function public.nbpack_state(), public.nbpack_claim(integer, text, integer) to authenticated;

update public.game_config set v = v || jsonb_build_object('qbeta', '{"nb1":{"gold":200,"nov0":true},"nb3":{"pre":"nb1","need":"run","secs":20,"gold":300},"nb4":{"pre":"nb3","give":[["jobbook",1]]},"nb5":{"pre":"nb4","need":"enh","gold":500}}'::jsonb) where k = 'quest';
-- 還原（patch-nbpack-rollback.sql）會把兩站都關掉；再套用第一步時把 Beta 恢復成只開放測試帳號（正式站的開關不動：第二步上線後重跑也不會關掉正式站）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"'::jsonb) where k = 'nbpack' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select public._nbpack_credit_fill() as nbpack_credit;
commit;
