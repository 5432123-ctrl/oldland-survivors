-- 還原 v1.9.0 正式發布：正式站關閉祝福強化、正式掉落設定回到 v1.8.0、恢復 loot_beta、save_put／enhance_item 回到發布前（_bl_keep 留著不使用）
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'bless';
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
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'banned', true); end if;
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護：不接受存檔（丟出錯誤，用戶端照網路錯誤退避重試、保留本機進度）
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
    -- v1.1.1：身上不能留著目前職業穿不上的裝備（舊版用戶端轉職時背包滿了會留在身上）。只搬到背包／暫存箱（道具總數不變），回傳修正後的存檔讓用戶端同步
    d := public._keep_new(d, s.data);
    ef := public._eq_fix(d, public._cfg());
    if (ef ->> 'n')::integer > 0 then d := ef -> 'd'; eqfix := true; end if;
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
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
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
    bc    bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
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

-- 由 tools/gen-loot-sql.mjs 從 src/loot.js 產生，請勿手動修改。（掉落表版本 18）
-- 內容：掉落表、轉盤、結算與存檔檢查用的設定（game_config.loot），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('loot', '{"v":18,"qmax":4,"pe":[[10,1,0,0,0,0],[2,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]],"pk":[[0,3,0.5,0,0,0],[0,2,1,0.1,0,0],[0,0,2,0.3,0,0]],"pl":[[0,5,1,0,0,0],[0,0,3,0.3,0,0],[0,0,5,0.6,0.1,0]],"nofb":true,"lock":true,"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":1200},"g_foot1":{"q":1,"w":0,"sell":1200},"g_ring1":{"q":1,"w":0,"sell":1200},"g_hand1":{"q":1,"w":0,"sell":1200},"g_belt1":{"q":1,"w":0,"sell":1200},"g_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":3200},"g_neck2":{"q":2,"w":0,"sell":3200},"g_ring2":{"q":2,"w":0,"sell":3200},"g_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":8800},"g_belt3":{"q":3,"w":0,"sell":8800},"g_foot3":{"q":3,"w":0,"sell":8800},"g_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":22000},"g_hand5":{"q":5,"w":0,"sell":100000},"g_neck5":{"q":5,"w":0,"sell":100000},"g_legs5":{"q":5,"w":0,"sell":100000},"g_ring5":{"q":5,"w":0,"sell":100000},"c_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":1200},"c_hand1":{"q":1,"w":0,"sell":1200},"c_legs1":{"q":1,"w":0,"sell":1200},"c_ring1":{"q":1,"w":0,"sell":1200},"c_neck1":{"q":1,"w":0,"sell":1200},"c_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":3200},"c_ring2":{"q":2,"w":0,"sell":3200},"c_head2":{"q":2,"w":0,"sell":3200},"c_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":8800},"c_neck3":{"q":3,"w":0,"sell":8800},"c_foot3":{"q":3,"w":0,"sell":8800},"c_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":22000},"c_head5":{"q":5,"w":0,"sell":100000},"c_hand5":{"q":5,"w":0,"sell":100000},"c_body5k":{"q":5,"w":0,"sell":100000,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":100000,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":100000},"g_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"g_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"g_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"g_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"g_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"g_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"g_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"c_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"c_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"c_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"c_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"c_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"c_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"c_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"w_sword1":{"q":0,"w":1,"sell":50,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":200,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":50,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":200,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":50,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":200,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":50,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":200,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":50},"w_head2":{"q":0,"w":0,"sell":200},"w_body1":{"q":0,"w":0,"sell":50},"w_body2":{"q":0,"w":0,"sell":200},"w_hand1":{"q":0,"w":0,"sell":50},"w_hand2":{"q":0,"w":0,"sell":200},"w_legs1":{"q":0,"w":0,"sell":50},"w_legs2":{"q":0,"w":0,"sell":200},"w_foot1":{"q":0,"w":0,"sell":50},"w_foot2":{"q":0,"w":0,"sell":200},"w_belt1":{"q":0,"w":0,"sell":50},"w_belt2":{"q":0,"w":0,"sell":200},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"jobreset":{"q":3},"purse":{"q":0},"purse2":{"q":2},"pot_r":{"q":0},"pot_o":{"q":1},"pot_w":{"q":2},"tc_slime":{"q":0,"tc":"slime"},"tc_rabbit":{"q":0,"tc":"rabbit"},"tc_skel":{"q":0,"tc":"skel"},"tc_goblin":{"q":1,"tc":"goblin"},"tc_archer":{"q":1,"tc":"archer"},"tc_ghoul":{"q":1,"tc":"ghoul"},"tc_warrior":{"q":2,"tc":"warrior"},"tc_necro":{"q":2,"tc":"necro"},"tc_cguard":{"q":2,"tc":"cguard"},"tc_gking":{"q":3,"tc":"gking"},"tc_warden":{"q":3,"tc":"warden"},"tc_glord":{"q":4,"tc":"glord"},"tc_lich":{"q":4,"tc":"lich"},"tfscroll":{"q":1}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","g_bow1","g_bow2","g_bow3","g_bow4","g_blade1","g_blade2","g_blade3","g_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"coin":[8,16,32],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,2,2],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2],[36,3],[72,3.4],[108,4.6],[162,5.4],[216,6.5],[288,7.5],[330,8.5]],"ewg":0,"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_legs2",20],["g_neck2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_head1",60],["g_neck2",20],["g_legs2",20],["g_ring2",10]]},"king":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_ring3",30],["g_belt3",25],["g_foot3",25]],"lord":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_sword3",50],["g_staff3",50],["g_bow3",50],["g_blade3",50],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_head1","g_hand1","g_belt1","g_foot1","g_ring1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_ring3","g_belt3","g_foot3","g_sword3","g_staff3","g_bow3","g_blade3","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5"]},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","c_bow1","c_bow2","c_bow3","c_bow4","c_blade1","c_blade2","c_blade3","c_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"need":"goblin","coin":[8,16,32],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,3,3],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"jm":1.1,"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2.2],[36,3],[72,3.6],[108,4.6],[162,5.4],[216,6.4],[288,7.4],[330,8.4]],"ewg":0,"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_neck2",20],["c_ring2",20],["c_head2",20]],"necro":[["c_staff1",100],["c_bow1",100],["c_neck1",60],["c_neck2",40],["c_ring2",40],["c_head2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]]},"king":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_head3",35],["c_foot3",30]],"lord":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_sword3",35],["c_staff3",35],["c_bow3",35],["c_blade3",35],["c_neck3",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_head3","c_foot3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"]}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"jobreset":99,"rename":99,"pot_r":999,"pot_o":999,"pot_w":999,"tc_slime":99,"tc_rabbit":99,"tc_skel":99,"tc_goblin":99,"tc_archer":99,"tc_ghoul":99,"tc_warrior":99,"tc_necro":99,"tc_cguard":99,"tc_gking":99,"tc_warden":99,"tc_glord":99,"tc_lich":99,"tfscroll":99},"pot":{"cd":1,"max":999,"list":["pot_r","pot_o","pot_w"],"heal":{"pot_r":5,"pot_o":10,"pot_w":20},"buy":{"pot_r":20,"pot_o":60,"pot_w":180},"drop":[["pot_r",0.35,3],["pot_o",0.2,2],["pot_w",0.05,1]],"gift":200},"job":{"rate":1,"kill":{"mob":0.08,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[300,600,850],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"all"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"g_bow1":1200,"g_bow2":3200,"g_bow3":8800,"g_bow4":22000,"g_blade1":1200,"g_blade2":3200,"g_blade3":8800,"g_blade4":22000,"c_bow1":1200,"c_bow2":3200,"c_bow3":8800,"c_bow4":22000,"c_blade1":1200,"c_blade2":3200,"c_blade3":8800,"c_blade4":22000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200}},"tf":{"scroll":"tfscroll","price":100,"max":99,"sum":{"n":{"cur":"gold","cost":10000,"p":[85,14.5,0.5]},"h":{"cur":"dia","cost":100,"n10":1000,"p":[65,29,5.7,0.29,0.01]}},"forms":{"slime":{"q":0,"dg":"goblin"},"rabbit":{"q":0,"dg":"goblin"},"skel":{"q":0,"dg":"crypt"},"goblin":{"q":1,"dg":"goblin"},"archer":{"q":1,"dg":"goblin"},"ghoul":{"q":1,"dg":"crypt"},"warrior":{"q":2,"dg":"goblin"},"necro":{"q":2,"dg":"crypt"},"cguard":{"q":2,"dg":"crypt"},"gking":{"q":3,"dg":"goblin"},"warden":{"q":3,"dg":"crypt"},"glord":{"q":4,"dg":"goblin"},"lich":{"q":4,"dg":"crypt"}},"fuse":{"n":4,"up":[0.2,0.1,0.05,0.03],"fee":[100,300,1000,3000]},"sets":{"forest":{"name":"森林的住民","f":["slime","rabbit","goblin"],"b":{"hp":10}},"legion":{"name":"哥布林軍團","f":["goblin","archer","warrior","gking"],"b":{"atk":2}},"crypt":{"name":"亡骨墓穴","f":["skel","ghoul","necro","cguard"],"b":{"def":2}},"undead":{"name":"不死族","f":["skel","ghoul","necro","lich"],"b":{"crit":0.01}},"elite":{"name":"百戰精英","f":["warrior","necro","cguard"],"b":{"aspd":0.02}},"novice":{"name":"初心收藏家","f":["slime","rabbit","skel"],"b":{"spd":0.02}},"hunter":{"name":"遠征獵人","f":["rabbit","archer","ghoul","cguard"],"b":{"hp":10}},"boss":{"name":"王者的證明","f":["gking","warden","glord","lich"],"b":{"atk":3,"hp":20}}},"cap":{"hp":100,"atk":12,"def":8,"aspd":0.08,"spd":0.06,"crit":0.05}}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
delete from public.game_config where k = 'loot_beta'; -- 正式公開：測試設定併入正式設定
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('g_bow1', 'weapon'),
    ('g_bow2', 'weapon'),
    ('g_bow3', 'weapon'),
    ('g_bow4', 'weapon'),
    ('g_blade1', 'weapon'),
    ('g_blade2', 'weapon'),
    ('g_blade3', 'weapon'),
    ('g_blade4', 'weapon'),
    ('c_bow1', 'weapon'),
    ('c_bow2', 'weapon'),
    ('c_bow3', 'weapon'),
    ('c_bow4', 'weapon'),
    ('c_blade1', 'weapon'),
    ('c_blade2', 'weapon'),
    ('c_blade3', 'weapon'),
    ('c_blade4', 'weapon'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor')
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;

-- 由 tools/gen-loot-sql.mjs --beta 從 src/loot.js 產生，請勿手動修改。（掉落表版本 18）
-- 內容：掉落表、轉盤、結算與存檔檢查用的設定（game_config.loot_beta：只有測試玩家／GM 使用，一般玩家仍用 loot），以及可以強化的裝備清單（enh_items）。
insert into public.game_config (k, v) values ('loot_beta', '{"v":18,"qmax":4,"pe":[[10,1,0,0,0,0],[2,0.3,0.05,0,0,0],[0,0,0.1,0,0,0]],"pk":[[0,3,0.5,0,0,0],[0,2,1,0.1,0,0],[0,0,2,0.3,0,0]],"pl":[[0,5,1,0,0,0],[0,0,3,0.3,0,0],[0,0,5,0.6,0.1,0]],"nofb":true,"lock":true,"wear":{"archer":"mage","swordsman":"knight"},"respin":1,"reroll":null,"dia":{"on":"all","n":2},"items":{"g_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"g_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"g_head1":{"q":1,"w":0,"sell":1200},"g_foot1":{"q":1,"w":0,"sell":1200},"g_ring1":{"q":1,"w":0,"sell":1200},"g_hand1":{"q":1,"w":0,"sell":1200},"g_belt1":{"q":1,"w":0,"sell":1200},"g_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"g_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"g_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"g_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"g_legs2":{"q":2,"w":0,"sell":3200},"g_neck2":{"q":2,"w":0,"sell":3200},"g_ring2":{"q":2,"w":0,"sell":3200},"g_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"g_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"g_ring3":{"q":3,"w":0,"sell":8800},"g_belt3":{"q":3,"w":0,"sell":8800},"g_foot3":{"q":3,"w":0,"sell":8800},"g_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"g_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"g_head4":{"q":4,"w":0,"sell":22000},"g_hand5":{"q":5,"w":0,"sell":100000},"g_neck5":{"q":5,"w":0,"sell":100000},"g_legs5":{"q":5,"w":0,"sell":100000},"g_ring5":{"q":5,"w":0,"sell":100000},"c_sword1":{"q":1,"w":1,"sell":1200,"c":"knight"},"c_staff1":{"q":1,"w":1,"sell":1200,"c":"mage"},"c_belt1":{"q":1,"w":0,"sell":1200},"c_hand1":{"q":1,"w":0,"sell":1200},"c_legs1":{"q":1,"w":0,"sell":1200},"c_ring1":{"q":1,"w":0,"sell":1200},"c_neck1":{"q":1,"w":0,"sell":1200},"c_sword2":{"q":2,"w":1,"sell":3200,"c":"knight"},"c_staff2":{"q":2,"w":1,"sell":3200,"c":"mage"},"c_body2k":{"q":2,"w":0,"sell":3200,"c":"knight"},"c_body2m":{"q":2,"w":0,"sell":3200,"c":"mage"},"c_neck2":{"q":2,"w":0,"sell":3200},"c_ring2":{"q":2,"w":0,"sell":3200},"c_head2":{"q":2,"w":0,"sell":3200},"c_sword3":{"q":3,"w":1,"sell":8800,"c":"knight"},"c_staff3":{"q":3,"w":1,"sell":8800,"c":"mage"},"c_head3":{"q":3,"w":0,"sell":8800},"c_neck3":{"q":3,"w":0,"sell":8800},"c_foot3":{"q":3,"w":0,"sell":8800},"c_sword4":{"q":4,"w":1,"sell":22000,"c":"knight"},"c_staff4":{"q":4,"w":1,"sell":22000,"c":"mage"},"c_belt4":{"q":4,"w":0,"sell":22000},"c_head5":{"q":5,"w":0,"sell":100000},"c_hand5":{"q":5,"w":0,"sell":100000},"c_body5k":{"q":5,"w":0,"sell":100000,"c":"knight"},"c_body5m":{"q":5,"w":0,"sell":100000,"c":"mage"},"c_ring5":{"q":5,"w":0,"sell":100000},"g_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"g_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"g_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"g_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"g_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"g_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"g_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"g_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"c_bow1":{"q":1,"w":1,"sell":1200,"c":"archer"},"c_bow2":{"q":2,"w":1,"sell":3200,"c":"archer"},"c_bow3":{"q":3,"w":1,"sell":8800,"c":"archer"},"c_bow4":{"q":4,"w":1,"sell":22000,"c":"archer"},"c_blade1":{"q":1,"w":1,"sell":1200,"c":"swordsman"},"c_blade2":{"q":2,"w":1,"sell":3200,"c":"swordsman"},"c_blade3":{"q":3,"w":1,"sell":8800,"c":"swordsman"},"c_blade4":{"q":4,"w":1,"sell":22000,"c":"swordsman"},"w_sword1":{"q":0,"w":1,"sell":50,"c":"knight"},"w_sword2":{"q":0,"w":1,"sell":200,"c":"knight"},"w_staff1":{"q":0,"w":1,"sell":50,"c":"mage"},"w_staff2":{"q":0,"w":1,"sell":200,"c":"mage"},"w_bow1":{"q":0,"w":1,"sell":50,"c":"archer"},"w_bow2":{"q":0,"w":1,"sell":200,"c":"archer"},"w_blade1":{"q":0,"w":1,"sell":50,"c":"swordsman"},"w_blade2":{"q":0,"w":1,"sell":200,"c":"swordsman"},"w_head1":{"q":0,"w":0,"sell":50},"w_head2":{"q":0,"w":0,"sell":200},"w_body1":{"q":0,"w":0,"sell":50},"w_body2":{"q":0,"w":0,"sell":200},"w_hand1":{"q":0,"w":0,"sell":50},"w_hand2":{"q":0,"w":0,"sell":200},"w_legs1":{"q":0,"w":0,"sell":50},"w_legs2":{"q":0,"w":0,"sell":200},"w_foot1":{"q":0,"w":0,"sell":50},"w_foot2":{"q":0,"w":0,"sell":200},"w_belt1":{"q":0,"w":0,"sell":50},"w_belt2":{"q":0,"w":0,"sell":200},"t_blade":{"q":2,"w":1,"sell":0},"t_guard":{"q":2,"w":0,"sell":0},"stone":{"q":1},"jobbook":{"q":2},"jobreset":{"q":3},"purse":{"q":0},"purse2":{"q":2},"pot_r":{"q":0},"pot_o":{"q":1},"pot_w":{"q":2},"tc_slime":{"q":0,"tc":"slime"},"tc_rabbit":{"q":0,"tc":"rabbit"},"tc_skel":{"q":0,"tc":"skel"},"tc_goblin":{"q":1,"tc":"goblin"},"tc_archer":{"q":1,"tc":"archer"},"tc_ghoul":{"q":1,"tc":"ghoul"},"tc_warrior":{"q":2,"tc":"warrior"},"tc_necro":{"q":2,"tc":"necro"},"tc_cguard":{"q":2,"tc":"cguard"},"tc_gking":{"q":3,"tc":"gking"},"tc_warden":{"q":3,"tc":"warden"},"tc_glord":{"q":4,"tc":"glord"},"tc_lich":{"q":4,"tc":"lich"},"tfscroll":{"q":1},"shard":{"q":2},"bstone":{"q":3}},"dg":{"goblin":{"pre":"g_","all":["g_sword1","g_staff1","g_head1","g_foot1","g_ring1","g_hand1","g_belt1","g_sword2","g_staff2","g_body2k","g_body2m","g_legs2","g_neck2","g_ring2","g_sword3","g_staff3","g_ring3","g_belt3","g_foot3","g_sword4","g_staff4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5","g_bow1","g_bow2","g_bow3","g_bow4","g_blade1","g_blade2","g_blade3","g_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"coin":[8,16,32],"clear":[100,200,400],"first":[300,600,1200],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,2,2],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2],[36,3],[72,3.4],[108,4.6],[162,5.4],[216,6.5],[288,7.5],[330,8.5]],"ewg":0,"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"slime":[["g_ring1",100],["g_belt1",40],["g_ring2",30],["g_neck2",10],["g_legs2",10]],"rabbit":[["g_foot1",100],["g_ring2",40],["g_legs2",20],["g_neck2",10]],"goblin":[["g_head1",100],["g_belt1",80],["g_sword1",50],["g_staff1",50],["g_bow1",50],["g_blade1",50],["g_legs2",30],["g_ring2",10],["g_neck2",10]],"archer":[["g_hand1",100],["g_staff1",40],["g_bow1",40],["g_neck2",40],["g_legs2",30],["g_ring2",10]],"warrior":[["g_sword1",100],["g_blade1",100],["g_head1",60],["g_neck2",20],["g_legs2",20],["g_ring2",10]]},"king":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_ring3",30],["g_belt3",25],["g_foot3",25]],"lord":[["g_sword1",20],["g_staff1",20],["g_bow1",20],["g_blade1",20],["g_head1",15],["g_hand1",15],["g_belt1",15],["g_foot1",10],["g_ring1",10],["g_sword2",30],["g_staff2",30],["g_bow2",30],["g_blade2",30],["g_body2k",25],["g_body2m",25],["g_sword3",50],["g_staff3",50],["g_bow3",50],["g_blade3",50],["g_sword4",35],["g_staff4",35],["g_bow4",35],["g_blade4",35],["g_head4",30],["g_hand5",1],["g_neck5",1],["g_legs5",1],["g_ring5",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",2,26],["purse",1,18],["jobbook",1,12],["stone",3,16],["purse2",1,4],["stone",5,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",3,30],["purse",1,20],["jobbook",1,15],["stone",5,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",5,28],["purse2",1,14],["jobbook",1,14],["stone",8,18],["jobbook",2,6],["stone",12,14]]}],"wheel":["g_sword1","g_staff1","g_bow1","g_blade1","g_head1","g_hand1","g_belt1","g_foot1","g_ring1","g_sword2","g_staff2","g_bow2","g_blade2","g_body2k","g_body2m","g_ring3","g_belt3","g_foot3","g_sword3","g_staff3","g_bow3","g_blade3","g_sword4","g_staff4","g_bow4","g_blade4","g_head4","g_hand5","g_neck5","g_legs5","g_ring5"]},"crypt":{"pre":"c_","all":["c_sword1","c_staff1","c_belt1","c_hand1","c_legs1","c_ring1","c_neck1","c_sword2","c_staff2","c_body2k","c_body2m","c_neck2","c_ring2","c_head2","c_sword3","c_staff3","c_head3","c_neck3","c_foot3","c_sword4","c_staff4","c_belt4","c_head5","c_hand5","c_body5k","c_body5m","c_ring5","c_bow1","c_bow2","c_bow3","c_bow4","c_blade1","c_blade2","c_blade3","c_blade4","w_sword1","w_sword2","w_staff1","w_staff2","w_bow1","w_bow2","w_blade1","w_blade2","w_head1","w_head2","w_body1","w_body2","w_hand1","w_hand2","w_legs1","w_legs2","w_foot1","w_foot2","w_belt1","w_belt2"],"nd":3,"need":"goblin","coin":[8,16,32],"clear":[150,300,600],"first":[450,900,1800],"spin":[1000,5000,10000],"spind":[[5,25,50],[10,50,100]],"sc":[1,3,3],"sf":3,"se":[0.2,0.15,0.06],"sb":[0,0,0],"jm":1.1,"kmax":[1,1,2],"kt":180,"lt":360,"ef":[[90,1],[270,3]],"ew":[[0,2.2],[36,3],[72,3.6],[108,4.6],[162,5.4],[216,6.4],[288,7.4],[330,8.4]],"ewg":0,"en":[1,1.5,2],"ep":[0,0.0019,0.0028],"es":54,"ee":360,"mobs":{"skel":[["c_sword1",100],["c_blade1",100],["c_ring1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]],"ghoul":[["c_hand1",100],["c_belt1",80],["c_neck1",50],["c_neck2",20],["c_ring2",20],["c_head2",20]],"necro":[["c_staff1",100],["c_bow1",100],["c_neck1",60],["c_neck2",40],["c_ring2",40],["c_head2",10]],"cguard":[["c_sword1",80],["c_blade1",80],["c_legs1",60],["c_head2",40],["c_ring2",10],["c_neck2",10]]},"king":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_head3",35],["c_foot3",30]],"lord":[["c_sword1",20],["c_staff1",20],["c_bow1",20],["c_blade1",20],["c_legs1",15],["c_hand1",15],["c_belt1",10],["c_neck1",10],["c_ring1",10],["c_sword2",30],["c_staff2",30],["c_bow2",30],["c_blade2",30],["c_body2k",25],["c_body2m",25],["c_sword3",35],["c_staff3",35],["c_bow3",35],["c_blade3",35],["c_neck3",30],["c_sword4",35],["c_staff4",35],["c_bow4",35],["c_blade4",35],["c_belt4",30],["c_head5",1],["c_hand5",1],["c_ring5",1],["c_body5k",1],["c_body5m",1]],"board":[{"g":[[1,2,2,1.5],[2,1,1,0.5]],"m":[["stone",3,26],["purse",1,18],["jobbook",1,12],["stone",4,16],["purse2",1,4],["stone",6,12]]},{"g":[[2,2,2,1],[3,1,1,0.3]],"m":[["stone",4,30],["purse",1,20],["jobbook",1,15],["stone",6,14],["purse2",1,9]]},{"g":[[2,2,2,1.5],[3,1,1,0.5],[4,1,1,0.1],[5,0,1,0.3]],"m":[["stone",6,30],["purse2",1,15],["jobbook",1,15],["stone",10,20],["stone",15,14]]}],"wheel":["c_sword1","c_staff1","c_bow1","c_blade1","c_legs1","c_hand1","c_belt1","c_neck1","c_ring1","c_sword2","c_staff2","c_bow2","c_blade2","c_body2k","c_body2m","c_head3","c_foot3","c_sword3","c_staff3","c_bow3","c_blade3","c_neck3","c_sword4","c_staff4","c_bow4","c_blade4","c_belt4","c_head5","c_hand5","c_ring5","c_body5k","c_body5m"]}},"val":{"purse":200,"purse2":1000,"rename":300,"nb_box":200,"potion":20},"stack":{"stone":99,"purse":99,"purse2":99,"jobbook":99,"jobreset":99,"rename":99,"pot_r":999,"pot_o":999,"pot_w":999,"tc_slime":99,"tc_rabbit":99,"tc_skel":99,"tc_goblin":99,"tc_archer":99,"tc_ghoul":99,"tc_warrior":99,"tc_necro":99,"tc_cguard":99,"tc_gking":99,"tc_warden":99,"tc_glord":99,"tc_lich":99,"tfscroll":99,"shard":999,"bstone":99},"pot":{"cd":1,"max":999,"list":["pot_r","pot_o","pot_w"],"heal":{"pot_r":5,"pot_o":10,"pot_w":20},"buy":{"pot_r":20,"pot_o":60,"pot_w":180},"drop":[["pot_r",0.35,3],["pot_o",0.2,2],["pot_w",0.05,1]],"gift":200},"job":{"rate":1,"kill":{"mob":0.08,"elite":3,"king":30,"lord":60},"df":[1,0.85,0.6],"cap":[5000,7000,10000],"mps":[9,13,18],"clear":[300,600,850],"book":300,"curve":[60,110,0.75],"max":50,"xv":2,"nodes":{"knight":{"flame":[1,0],"flame_m":[5,1],"flame_a":[3,1],"flame_b":[3,1],"flame_x":[1,3],"kice":[1,0],"kice_m":[5,1],"kice_a":[3,1],"kice_b":[3,1],"kice_x":[1,3],"guard":[1,0],"guard_m":[5,1],"guard_a":[3,1],"guard_b":[3,1],"guard_x":[1,3],"giant":[1,1],"giant_m":[5,1],"giant_a":[3,1],"giant_b":[3,1],"giant_x":[1,3],"gold":[1,1],"gold_m":[5,1],"gold_a":[3,1],"gold_b":[3,1],"gold_x":[1,3],"judge":[1,1],"judge_m":[5,1],"judge_a":[3,1],"judge_b":[3,1],"judge_x":[1,3],"kp_vit":[5,1],"kp_fury":[5,1],"kp_sword":[3,1],"kp_roll":[3,1],"kp_storm":[1,3],"kp_iron":[1,3]},"mage":{"chain":[1,0],"chain_m":[5,1],"chain_a":[3,1],"chain_b":[3,1],"chain_x":[1,3],"ice":[1,0],"ice_m":[5,1],"ice_a":[3,1],"ice_b":[3,1],"ice_x":[1,3],"meteor":[1,0],"meteor_m":[5,1],"meteor_a":[3,1],"meteor_b":[3,1],"meteor_x":[1,3],"poison":[1,1],"poison_m":[5,1],"poison_a":[3,1],"poison_b":[3,1],"poison_x":[1,3],"laser":[1,1],"laser_m":[5,1],"laser_a":[3,1],"laser_b":[3,1],"laser_x":[1,3],"hole":[1,1],"hole_m":[5,1],"hole_a":[3,1],"hole_b":[3,1],"hole_x":[1,3],"mp_cd":[5,1],"mp_shield":[5,1],"mp_orb":[3,1],"mp_blink":[3,1],"mp_over":[1,3],"mp_surge":[1,3]},"archer":{"multi":[1,0],"multi_m":[5,1],"multi_a":[3,1],"multi_b":[3,1],"multi_x":[1,3],"rain":[1,0],"rain_m":[5,1],"rain_a":[3,1],"rain_b":[3,1],"rain_x":[1,3],"bomb":[1,0],"bomb_m":[5,1],"bomb_a":[3,1],"bomb_b":[3,1],"bomb_x":[1,3],"snipe":[1,1],"snipe_m":[5,1],"snipe_a":[3,1],"snipe_b":[3,1],"snipe_x":[1,3],"frost":[1,1],"frost_m":[5,1],"frost_a":[3,1],"frost_b":[3,1],"frost_x":[1,3],"gale":[1,1],"gale_m":[5,1],"gale_a":[3,1],"gale_b":[3,1],"gale_x":[1,3],"ap_eye":[5,1],"ap_focus":[5,1],"ap_bow":[3,1],"ap_roll":[3,1],"ap_storm":[1,3],"ap_dead":[1,3]},"swordsman":{"wave":[1,0],"wave_m":[5,1],"wave_a":[3,1],"wave_b":[3,1],"wave_x":[1,3],"thrust":[1,0],"thrust_m":[5,1],"thrust_a":[3,1],"thrust_b":[3,1],"thrust_x":[1,3],"iai":[1,0],"iai_m":[5,1],"iai_a":[3,1],"iai_b":[3,1],"iai_x":[1,3],"parry":[1,1],"parry_m":[5,1],"parry_a":[3,1],"parry_b":[3,1],"parry_x":[1,3],"dance":[1,1],"dance_m":[5,1],"dance_a":[3,1],"dance_b":[3,1],"dance_x":[1,3],"sever":[1,1],"sever_m":[5,1],"sever_a":[3,1],"sever_b":[3,1],"sever_x":[1,3],"sp_edge":[5,1],"sp_will":[5,1],"sp_blade":[3,1],"sp_step":[3,1],"sp_thousand":[1,3],"sp_final":[1,3]}}},"bag":48,"box":60,"town":{"on":"all"},"wh":96,"shop":{"buy":{"w_sword1":150,"w_sword2":600,"w_staff1":150,"w_staff2":600,"w_bow1":150,"w_bow2":600,"w_blade1":150,"w_blade2":600,"w_head1":100,"w_head2":400,"w_body1":120,"w_body2":480,"w_hand1":80,"w_hand2":320,"w_legs1":100,"w_legs2":400,"w_foot1":80,"w_foot2":320,"w_belt1":80,"w_belt2":320},"sell":{"g_sword1":1200,"g_staff1":1200,"g_head1":1200,"g_foot1":1200,"g_ring1":1200,"g_hand1":1200,"g_belt1":1200,"g_sword2":3200,"g_staff2":3200,"g_body2k":3200,"g_body2m":3200,"g_legs2":3200,"g_neck2":3200,"g_ring2":3200,"g_sword3":8800,"g_staff3":8800,"g_ring3":8800,"g_belt3":8800,"g_foot3":8800,"g_sword4":22000,"g_staff4":22000,"g_head4":22000,"g_hand5":100000,"g_neck5":100000,"g_legs5":100000,"g_ring5":100000,"c_sword1":1200,"c_staff1":1200,"c_belt1":1200,"c_hand1":1200,"c_legs1":1200,"c_ring1":1200,"c_neck1":1200,"c_sword2":3200,"c_staff2":3200,"c_body2k":3200,"c_body2m":3200,"c_neck2":3200,"c_ring2":3200,"c_head2":3200,"c_sword3":8800,"c_staff3":8800,"c_head3":8800,"c_neck3":8800,"c_foot3":8800,"c_sword4":22000,"c_staff4":22000,"c_belt4":22000,"c_head5":100000,"c_hand5":100000,"c_body5k":100000,"c_body5m":100000,"c_ring5":100000,"g_bow1":1200,"g_bow2":3200,"g_bow3":8800,"g_bow4":22000,"g_blade1":1200,"g_blade2":3200,"g_blade3":8800,"g_blade4":22000,"c_bow1":1200,"c_bow2":3200,"c_bow3":8800,"c_bow4":22000,"c_blade1":1200,"c_blade2":3200,"c_blade3":8800,"c_blade4":22000,"w_sword1":50,"w_sword2":200,"w_staff1":50,"w_staff2":200,"w_bow1":50,"w_bow2":200,"w_blade1":50,"w_blade2":200,"w_head1":50,"w_head2":200,"w_body1":50,"w_body2":200,"w_hand1":50,"w_hand2":200,"w_legs1":50,"w_legs2":200,"w_foot1":50,"w_foot2":200,"w_belt1":50,"w_belt2":200}},"tf":{"scroll":"tfscroll","price":100,"max":99,"sum":{"n":{"cur":"gold","cost":10000,"p":[85,14.5,0.5]},"h":{"cur":"dia","cost":100,"n10":1000,"p":[65,29,5.7,0.29,0.01]}},"forms":{"slime":{"q":0,"dg":"goblin"},"rabbit":{"q":0,"dg":"goblin"},"skel":{"q":0,"dg":"crypt"},"goblin":{"q":1,"dg":"goblin"},"archer":{"q":1,"dg":"goblin"},"ghoul":{"q":1,"dg":"crypt"},"warrior":{"q":2,"dg":"goblin"},"necro":{"q":2,"dg":"crypt"},"cguard":{"q":2,"dg":"crypt"},"gking":{"q":3,"dg":"goblin"},"warden":{"q":3,"dg":"crypt"},"glord":{"q":4,"dg":"goblin"},"lich":{"q":4,"dg":"crypt"}},"fuse":{"n":4,"up":[0.2,0.1,0.05,0.03],"fee":[100,300,1000,3000]},"sets":{"forest":{"name":"森林的住民","f":["slime","rabbit","goblin"],"b":{"hp":10}},"legion":{"name":"哥布林軍團","f":["goblin","archer","warrior","gking"],"b":{"atk":2}},"crypt":{"name":"亡骨墓穴","f":["skel","ghoul","necro","cguard"],"b":{"def":2}},"undead":{"name":"不死族","f":["skel","ghoul","necro","lich"],"b":{"crit":0.01}},"elite":{"name":"百戰精英","f":["warrior","necro","cguard"],"b":{"aspd":0.02}},"novice":{"name":"初心收藏家","f":["slime","rabbit","skel"],"b":{"spd":0.02}},"hunter":{"name":"遠征獵人","f":["rabbit","archer","ghoul","cguard"],"b":{"hp":10}},"boss":{"name":"王者的證明","f":["gking","warden","glord","lich"],"b":{"atk":3,"hp":20}}},"cap":{"hp":100,"atk":12,"def":8,"aspd":0.08,"spd":0.06,"crit":0.05}},"bless":{"sh":{"base":[2,3,5,8,12],"lv":[0,0,0,0,0,2,3,4,5,6,8,10,13,16,20]},"craft":{"st":5,"sh":10,"g":500,"max":99}}}'::jsonb)
    on conflict (k) do update set v = excluded.v, updated_at = now();
insert into public.enh_items (k, kind) values
    ('g_sword1', 'weapon'),
    ('g_staff1', 'weapon'),
    ('g_head1', 'armor'),
    ('g_foot1', 'armor'),
    ('g_ring1', 'armor'),
    ('g_hand1', 'armor'),
    ('g_belt1', 'armor'),
    ('g_sword2', 'weapon'),
    ('g_staff2', 'weapon'),
    ('g_body2k', 'armor'),
    ('g_body2m', 'armor'),
    ('g_legs2', 'armor'),
    ('g_neck2', 'armor'),
    ('g_ring2', 'armor'),
    ('g_sword3', 'weapon'),
    ('g_staff3', 'weapon'),
    ('g_ring3', 'armor'),
    ('g_belt3', 'armor'),
    ('g_foot3', 'armor'),
    ('g_sword4', 'weapon'),
    ('g_staff4', 'weapon'),
    ('g_head4', 'armor'),
    ('g_hand5', 'armor'),
    ('g_neck5', 'armor'),
    ('g_legs5', 'armor'),
    ('g_ring5', 'armor'),
    ('c_sword1', 'weapon'),
    ('c_staff1', 'weapon'),
    ('c_belt1', 'armor'),
    ('c_hand1', 'armor'),
    ('c_legs1', 'armor'),
    ('c_ring1', 'armor'),
    ('c_neck1', 'armor'),
    ('c_sword2', 'weapon'),
    ('c_staff2', 'weapon'),
    ('c_body2k', 'armor'),
    ('c_body2m', 'armor'),
    ('c_neck2', 'armor'),
    ('c_ring2', 'armor'),
    ('c_head2', 'armor'),
    ('c_sword3', 'weapon'),
    ('c_staff3', 'weapon'),
    ('c_head3', 'armor'),
    ('c_neck3', 'armor'),
    ('c_foot3', 'armor'),
    ('c_sword4', 'weapon'),
    ('c_staff4', 'weapon'),
    ('c_belt4', 'armor'),
    ('c_head5', 'armor'),
    ('c_hand5', 'armor'),
    ('c_body5k', 'armor'),
    ('c_body5m', 'armor'),
    ('c_ring5', 'armor'),
    ('g_bow1', 'weapon'),
    ('g_bow2', 'weapon'),
    ('g_bow3', 'weapon'),
    ('g_bow4', 'weapon'),
    ('g_blade1', 'weapon'),
    ('g_blade2', 'weapon'),
    ('g_blade3', 'weapon'),
    ('g_blade4', 'weapon'),
    ('c_bow1', 'weapon'),
    ('c_bow2', 'weapon'),
    ('c_bow3', 'weapon'),
    ('c_bow4', 'weapon'),
    ('c_blade1', 'weapon'),
    ('c_blade2', 'weapon'),
    ('c_blade3', 'weapon'),
    ('c_blade4', 'weapon'),
    ('w_sword1', 'weapon'),
    ('w_sword2', 'weapon'),
    ('w_staff1', 'weapon'),
    ('w_staff2', 'weapon'),
    ('w_bow1', 'weapon'),
    ('w_bow2', 'weapon'),
    ('w_blade1', 'weapon'),
    ('w_blade2', 'weapon'),
    ('w_head1', 'armor'),
    ('w_head2', 'armor'),
    ('w_body1', 'armor'),
    ('w_body2', 'armor'),
    ('w_hand1', 'armor'),
    ('w_hand2', 'armor'),
    ('w_legs1', 'armor'),
    ('w_legs2', 'armor'),
    ('w_foot1', 'armor'),
    ('w_foot2', 'armor'),
    ('w_belt1', 'armor'),
    ('w_belt2', 'armor')
    on conflict (k) do update set kind = excluded.kind;
-- 存檔裡還沒開放品質的裝備（qmax 以上，目前是金裝）換成金幣（見 schema.sql 的 _qlock）
select public._qlock() as qlock_saves;

commit;
