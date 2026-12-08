-- OLDLAND Survivors 資料庫更新：營運管理中心（GM 營運管理優化）。由 tools/gen-patch-ops.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：v1.5.0（commit 7f4e538）。
-- 新增：營運狀態（正常／局部暫停／全服緊急維護，伺服器強制執行）、營運事件與通知佇列、設定變更紀錄、每日遊玩摘要、場次結束方式、GM 供應攤位全額回收、營運總覽與事件中心等 GM 函式。
-- 變更（25）：save_put、rename_with_item、submit_clear、enhance_item、run_start、run_drop、_run_finish、run_settle、run_claim、run_respin、tester_supply、use_jobbook、use_jobreset、mail_claim、wh_move、shop_buy、shop_sell、restart_state、_asset_scan、gm_scan、gm_econ、stall_open、stall_buy、stall_close、gm_stalls
-- 新增函式（28）：_asset_check、_asset_prune、gm_econ_snap、_cfg_log、_ops_now、_ops_emg_at、_ops_gate、_stall_staff、ops_state、_econ_kind、_play_note、_event、gm_ops_get、gm_ops_set、gm_overview、gm_check、gm_upkeep、gm_events、gm_event_set、gm_event_add、gm_audit、gm_cfg_log、gm_player、gm_stall_sink、_rule_set、gm_rule_set、ops_notify_pending、ops_notify_mark
-- 舊版用戶端：run_settle 多一個有預設值的 p_end，舊的呼叫照樣對應；其他玩家函式的參數不變。
-- 不改存檔、信件、帳號、攤位；不改掉寶、價格、手續費、租金等經濟數值。營運狀態預設正常（不暫停任何功能）。
-- 回退：執行 supabase/patch-ops-rollback.sql（函式與權限回到 v1.5.0；新資料表與欄位保留，不刪資料）。
begin;
-- ═══════════════════════════ 營運管理中心（2026-12-08，GM 營運管理優化） ═══════════════════════════
-- 盤點與規劃：AI自我開發/GM管理優化/GM管理盤點與規劃報告-2026-12-08.md；日常營運流程：AI自我開發/營運管理Skill/SKILL.md
-- 1. 營運狀態（game_config 'ops'）：正常營運／局部功能暫停／全服緊急維護。由伺服器強制執行（_ops_gate），不是只隱藏用戶端按鈕。
--    { prod: { mode: normal|emergency, pause: [功能…], msg, since, emg_at, by, at, reason }, beta: { … } }
--    功能：dungeon 新副本入場／market 玩家市場（開攤、購買、收攤）／enhance 強化／mail 信件領取／shop 商店買賣／dg:<副本> 指定副本入場
--    正式站的狀態套用到所有請求（共用資料庫，而且用戶端的站別標頭可以偽造）；Beta 的狀態只另外加在 Beta 的請求上——在 Beta 測試緊急功能不會影響正式站。
--    全服緊急維護：一般玩家與 GM 的遊戲操作（存檔、出征、掉落、結算、補領、強化、信件、商店、倉庫、市場…）一律拒絕；GM 管理函式（gm_*）照常可用。
--    切換與交易、結算不會交錯：受管制的請求先取得共用的交易鎖，切換時取得獨占鎖——切換會等進行中的請求完成，之後的請求都看到新的狀態。
insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"normal","pause":[]},"beta":{"mode":"normal","pause":[]}}'::jsonb) on conflict (k) do nothing;

-- 2. 重大營運事件與通知佇列。異常（asset_flags）是「某位玩家的資產或行為」，營運事件是「整個遊戲的營運」：緊急維護、功能暫停、經濟調控、設定變更、重大事故、需要經營者決策的事。
--    notify：none 不通知／digest 納入營運摘要／decide 需要經營者決策（主動通知）／urgent 重大事故或緊急止損（立即通知）
--    nstate：none／pending 等待送出／sent 已送達（外部通道回報成功才算）／failed 送出失敗（會重試）。目前尚未串接外部通道：pending 不代表經營者已經知道。
create table if not exists public.ops_events (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    last_at    timestamptz not null default now(),
    site       text not null default 'all',
    kind       text not null,
    sev        smallint not null default 1,        -- 1 一般 2 注意 3 重大 4 緊急
    title      text not null,
    detail     jsonb,
    dkey       text,                               -- 去重：同一個 dkey 只有一列，重複發生累加 n
    n          integer not null default 1,
    actor      uuid,
    actor_kind text not null default 'gm',         -- gm／ai／tool／system
    state      text not null default 'open' check (state in ('open', 'watch', 'closed')),
    note       text,
    handled_by uuid,
    handled_at timestamptz,
    notify     text not null default 'none' check (notify in ('none', 'digest', 'decide', 'urgent')),
    nstate     text not null default 'none' check (nstate in ('none', 'pending', 'sent', 'failed')),
    ntries     smallint not null default 0,
    nsent_at   timestamptz,
    nerr       text
);
create unique index if not exists ops_events_dkey on public.ops_events (dkey) where dkey is not null;
create index if not exists ops_events_open on public.ops_events (state, sev desc, last_at desc);
create index if not exists ops_events_notify on public.ops_events (nstate, at) where nstate in ('pending', 'failed');
alter table public.ops_events enable row level security;
revoke all on public.ops_events from anon, authenticated;

-- 3. 設定變更紀錄：game_config 的每一次變更（掉寶表、經濟設定、市場、營運狀態、監控門檻…）都留下修改前後、操作者、原因、站別。
--    原因與操作者類別由呼叫的函式用 set_config('ol.reason' / 'ol.actor', …, true) 帶進來；SQL Editor 直接改的記為 tool。觀戰密鑰（spec）不記錄內容。
create table if not exists public.config_log (
    id         bigint generated always as identity primary key,
    at         timestamptz not null default now(),
    k          text not null,
    old_v      jsonb,
    new_v      jsonb,
    actor      uuid,
    actor_kind text,
    reason     text,
    site       text
);
create index if not exists config_log_k on public.config_log (k, at desc);
alter table public.config_log enable row level security;
revoke all on public.config_log from anon, authenticated;

drop function if exists public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb);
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

create or replace function public.rename_with_item(p_name text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    n    text := normalize(btrim(coalesce(p_name, '')), NFKC);
    prob text;
    d    jsonb;
    r    integer;
    idx  integer;
    cnt  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid for update;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if p.name is null then return jsonb_build_object('ok', false, 'reason', 'unnamed'); end if;
    if p.name = n then return jsonb_build_object('ok', false, 'reason', 'same'); end if;
    prob := public.name_problem_for(n, p.role);
    if prob is not null then return jsonb_build_object('ok', false, 'reason', prob); end if;
    select data, rev into d, r from public.saves where user_id = uid for update;
    if not found or r <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', r); end if;
    select e.i - 1 into idx from jsonb_array_elements(coalesce(d -> 'bag', '[]'::jsonb)) with ordinality as e(v, i)
        where jsonb_typeof(e.v) = 'object' and e.v ->> 'k' = 'rename' order by e.i limit 1;
    if idx is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    begin
        update public.profiles set name = n where id = uid;
    exception when unique_violation then
        return jsonb_build_object('ok', false, 'reason', 'taken');
    end;
    cnt := coalesce((d -> 'bag' -> idx ->> 'n')::integer, 1);
    if cnt > 1 then d := jsonb_set(d, array['bag', idx::text, 'n'], to_jsonb(cnt - 1));
    else d := jsonb_set(d, array['bag', idx::text], 'null'::jsonb); end if;
    d := jsonb_set(d, '{name}', to_jsonb(n));
    update public.saves set data = d, rev = r + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'rename_item', uid, jsonb_build_object('from', p.name, 'to', n));
    return jsonb_build_object('ok', true, 'name', n, 'rev', r + 1);
end $$;

create or replace function public.submit_clear(p_dungeon text, p_diff integer, p_secs integer, p_cls text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12))
        on conflict (dungeon, diff, user_id) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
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
    delete from public.runs where user_id = uid and started_at < now() - interval '3 days';
    insert into public.runs (user_id, dungeon, diff, cls) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12)) returning id into rid;
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public.run_drop(p_run uuid, p_src text, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if p_pots is not null and jsonb_typeof(p_pots) = 'object' then
        update public.runs set pots = public._pots_max(pots, p_pots, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    if p_pgot is not null and jsonb_typeof(p_pgot) = 'object' then
        update public.runs set pgot = public._pots_max(pgot, p_pgot, public._cfg()) where id = p_run and user_id = uid and settled_at is null;
    end if;
    res := public._run_drop(uid, p_run, coalesce(p_src, ''));
    -- 資產監控（v1.0.5）：掉落判定被伺服器拒絕（次數超過出怪規則、時間還沒到）記一筆異常；正常遊玩不會發生，不影響這次回傳的結果
    if res ->> 'reason' in ('limit', 'early') then
        perform public._flag(uid, 'drop_reject', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(coalesce(p_src, ''), 16), 'reason', res ->> 'reason'));
    end if;
    return res;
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
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt)); end if;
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

create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean, p_pots jsonb default null, p_pgot jsonb default null, p_end text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    d   jsonb;
    rv  integer;
    res jsonb;
    won boolean := coalesce(p_won, false);
    oc  text;
    emg timestamptz;
    g   integer := p_gold;
    kl  integer := p_kills;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    if p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    oc := case when won then 'win' when p_end in ('dead', 'retreat', 'restart') then p_end else 'end' end; -- 結束方式（2026-12-08 起；舊版用戶端不帶 = end）
    -- 通關了但終局王的掉落沒送到伺服器（當下斷線）：時間夠就在這裡補擲，討伐寶箱不會因此消失
    -- 全服重啟後才送來的結算（還沒重新載入的分頁、斷線後補結算）：已記錄的戰利品、金幣與經驗照常發放；
    -- 終局王沒有在重啟前倒下（伺服器沒有紀錄）就不算通關——不補擲終局王掉落、不發通關獎勵
    if won and r.lords = 0 and public._rs_stale() then won := false; oc := 'restart'; end if;
    -- 全服緊急維護前就開始的場次（緊急維護期間沒有結算、恢復後才送來）：只承認伺服器已經記錄的戰利品與終局王，
    -- 用戶端回報的金幣與擊殺數不採用（時間跨過維護期間，無法驗證）、不補擲終局王掉落
    emg := public._ops_emg_at();
    if emg is not null and r.started_at < emg then g := 0; kl := 0; won := r.lords >= 1; oc := 'emg'; end if;
    if won and r.lords = 0 then perform public._run_drop(uid, p_run, 'lord'); end if;
    res := public._run_finish(p_run, d, g, p_t, won, p_first, kl, p_pots, p_pgot);
    update public.saves set data = res -> 'd', rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._play_note(uid, r, oc, coalesce((res -> 'sum' ->> 'secs')::integer, 0), res -> 'sum');
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', res -> 'd', 'sum', res -> 'sum');
end $$;

create or replace function public.run_claim(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    d   jsonb;
    rv  integer;
    r   public.runs;
    res jsonb;
    n   integer := 0;
    ml  integer := 0; -- v1.4.6：放不下、寄到信箱的場次
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null);
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            d := res -> 'd'; n := n + 1;
            if jsonb_typeof(res -> 'sum' -> 'mail') = 'object' then ml := ml + 1; end if;
        end if;
    end loop;
    if n = 0 then return jsonb_build_object('ok', true, 'n', 0); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'mailed', ml);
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
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    -- 營運管理中心（2026-12-08）：測試補給只在 Beta 站發放、每個帳號 20 小時一次。正式站一律拒絕（開發測試資源不進入正式營運）。
    -- 注意：Beta 與正式站共用存檔，測試帳號與 GM 的資產本身是共用的；防止測試資源流入玩家經濟靠的是「正式市集不開放給測試帳號與 GM 交易」（_stall_staff）。
    if (public._client() ->> 'ch') <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tester_supply' and a.at > now() - interval '20 hours') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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

create or replace function public.use_jobbook(p_cls text, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := public._cfg();
    j   jsonb := c -> 'job';
    d   jsonb;
    rv  integer;
    i   integer;
    v   jsonb;
    n   integer;
    slot integer := null;
    res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if j is null or p_cls is null or not coalesce(j -> 'nodes' ? p_cls, false) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if jsonb_typeof(d -> 'bag') = 'array' then
        for i in 0 .. jsonb_array_length(d -> 'bag') - 1 loop
            v := d -> 'bag' -> i;
            if jsonb_typeof(v) = 'object' and v ->> 'k' = 'jobbook' then slot := i; exit; end if;
        end loop;
    end if;
    if slot is null then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if (public._job_lvxp(d -> 'job' -> p_cls, j) ->> 'lv')::integer >= coalesce((j ->> 'max')::integer, 50) then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
    n := greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1);
    d := jsonb_set(d, array['bag', slot::text], case when n > 1 then v || jsonb_build_object('n', n - 1) else 'null'::jsonb end);
    res := public._job_add(d, p_cls, floor(coalesce((j ->> 'book')::numeric, 0) * coalesce((j ->> 'rate')::numeric, 1))::integer, c);
    d := res -> 'd';
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'xp', res -> 'xp', 'lv0', res -> 'lv0', 'lv1', res -> 'lv1');
end $$;

create or replace function public.use_jobreset(p_rev integer, p_books bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    c    jsonb := public._cfg();
    j    jsonb := c -> 'job';
    d    jsonb;
    rv   integer;
    sm   jsonb;
    put  jsonb;
    nj   jsonb := '{}'::jsonb;
    oj   jsonb;
    cls  text;
    tx   uuid := gen_random_uuid();
    bks  bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if j is null then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if exists (select 1 from public.runs r where r.user_id = uid and r.settled_at is null and r.started_at > now() - interval '20 minutes') then
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    if not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end) t(x)
                   where jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = 'jobreset') then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    sm := public._job_sum(d, c); bks := (sm ->> 'books')::bigint;
    if (sm ->> 'total')::bigint <= 0 then return jsonb_build_object('ok', false, 'reason', 'nojob'); end if;
    if p_books is distinct from bks then return sm || jsonb_build_object('ok', false, 'reason', 'changed', 'rev', rv); end if;
    put := public._jobreset_put(d, bks, c);
    if not (put ->> 'ok')::boolean then return sm || jsonb_build_object('ok', false, 'reason', 'room', 'rev', rv); end if;
    d := put -> 'd';
    oj := case when jsonb_typeof(d -> 'job') = 'object' then d -> 'job' else '{}'::jsonb end;
    for cls in select t.k from jsonb_object_keys(sm -> 'cls') t(k) loop
        nj := nj || jsonb_build_object(cls, (case when jsonb_typeof(oj -> cls) = 'object' then oj -> cls else '{}'::jsonb end)
            || jsonb_build_object('lv', 1, 'xp', 0, 'xv', coalesce((j ->> 'xv')::integer, 2), 'n', '{}'::jsonb, 'load', 'null'::jsonb));
    end loop;
    d := d || jsonb_build_object('job', oj || nj);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'job_reset', uid, jsonb_build_object(
        'tx', tx, 'rev', rv + 1, 'env', public._client() ->> 'ch', 'before', sm -> 'cls', 'total', sm -> 'total', 'books', bks, 'book', sm -> 'book',
        'boxed', put -> 'boxed', 'after', (select jsonb_object_agg(t.k, 1) from jsonb_object_keys(nj) t(k))));
    perform public._econ(uid, jsonb_build_object('job_reset', 1, 'jobbook_in:reset', bks));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'tx', tx, 'total', sm -> 'total', 'books', bks, 'boxed', put -> 'boxed', 'before', sm -> 'cls');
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
    nloot integer := 0;
    sgold numeric := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if exists (select 1 from public.profiles where id = uid and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('mail', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 先鎖存檔、再鎖信（順序固定，不會互卡）
    if not found then return jsonb_build_object('ok', false, 'reason', 'nosave'); end if;
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    perform public._mail_expire(uid); -- v1.4.6：逾期的寄存信附件先清除，不能領
    for m in select * from public.mails where user_id = uid and id = any(coalesce(p_ids, '{}')) and deleted_at is null and claimed_at is null
             and jsonb_array_length(items) > 0 and expired_at is null and (expires_at is null or expires_at > now()) order by created_at, id for update loop
        tried := tried + 1;
        if m.kind in ('loot', 'stall') then
            -- v1.4.6 寄存信：放得下的先領，放不下的留在信裡（期限不變）；全部領完才算已領取
            res := public._mail_give_loot(d, m.items, c);
            need := greatest(need, (res ->> 'need')::integer);
            continue when jsonb_array_length(res -> 'got') = 0;
            if m.kind = 'stall' then sgold := sgold + coalesce((select sum((t.x ->> 'n')::numeric) from jsonb_array_elements(res -> 'got') t(x) where t.x ->> 'k' = 'gold'), 0); end if; -- 擺攤成交所得
            alog := alog || coalesce((select jsonb_agg(jsonb_build_object('ev', 'mail', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', coalesce(t.x -> 'e', '0'::jsonb), 'ref', jsonb_build_object('mail', m.id, m.kind, true)))
                from jsonb_array_elements(res -> 'got') t(x) where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb);
            d := res -> 'd'; nloot := nloot + 1;
            update public.mails set items = res -> 'left', read_at = coalesce(read_at, now()),
                claimed_at = case when jsonb_array_length(res -> 'left') = 0 then now() end where id = m.id;
            got := got || jsonb_build_array(jsonb_build_object('id', m.id, 'items', res -> 'got', 'left', res -> 'left'));
            continue;
        end if;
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
    perform public._econ(uid, jsonb_build_object('gold_in:mail', mgold, 'gold_in:stall', sgold, 'dia_in:mail', mdia, 'mail_claims', jsonb_array_length(got) - nloot, 'loot_mail_claims', nloot));
    return jsonb_build_object('ok', true, 'got', got, 'need', need, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.wh_move(p_dir text, p_uids integer[], p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    c     jsonb := public._cfg();
    p     public.profiles;
    d     jsonb;
    rv    integer;
    cap   integer := coalesce((c ->> 'wh')::integer, 96);
    bag_n integer := coalesce((c ->> 'bag')::integer, 48);
    bag   jsonb;
    wh    jsonb;
    u     integer;
    v     jsonb;
    w     jsonb;
    k     text;
    stack integer;
    n     integer;
    n0    integer;
    have  integer;
    a     integer;
    i     integer;
    idx   integer;
    moved integer := 0;
    is_full boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate(null, null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_dir is null or p_dir not in ('in', 'out', 'tidy') or (p_dir <> 'tidy' and coalesce(array_length(p_uids, 1), 0) not between 1 and 200) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if p_dir = 'tidy' then
        w := public._stack_tidy(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end, c,
            case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end);
        d := d || jsonb_build_object('wh', w -> 'l', 'uid', w -> 'uid');
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        return jsonb_build_object('ok', true, 'moved', 0, 'full', false, 'rev', rv + 1, 'data', d);
    end if;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select coalesce(jsonb_agg(t.x order by t.i), '[]'::jsonb) into wh
        from jsonb_array_elements(case when jsonb_typeof(d -> 'wh') = 'array' then d -> 'wh' else '[]'::jsonb end) with ordinality t(x, i)
        where jsonb_typeof(t.x) = 'object' and t.x ? 'k';
    foreach u in array p_uids loop
        continue when u is null;
        if p_dir = 'in' then
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(bag) with ordinality t(x, i)
                where jsonb_typeof(t.x) = 'object' and t.x ? 'k' and t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿倉庫裡現有的堆疊
                for i in 0 .. jsonb_array_length(wh) - 1 loop
                    exit when n <= 0;
                    w := wh -> i;
                    continue when w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    wh := jsonb_set(wh, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 and jsonb_array_length(wh) < cap then
                wh := wh || jsonb_build_array(case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            bag := jsonb_set(bag, array[idx::text], case when n > 0 then v || jsonb_build_object('n', n) else 'null'::jsonb end);
            moved := moved + 1;
        else
            select (t.i - 1)::integer, t.x into idx, v from jsonb_array_elements(wh) with ordinality t(x, i)
                where t.x ->> 'u' = u::text order by t.i limit 1;
            continue when idx is null;
            k := v ->> 'k'; stack := (c -> 'stack' ->> k)::integer;
            n := case when stack is null then 1 else greatest(case when jsonb_typeof(v -> 'n') = 'number' then floor((v ->> 'n')::numeric)::integer else 1 end, 1) end;
            n0 := n;
            if stack is not null then -- 先補滿背包裡現有的堆疊
                for i in 0 .. jsonb_array_length(bag) - 1 loop
                    exit when n <= 0;
                    w := bag -> i;
                    continue when jsonb_typeof(w) <> 'object' or w ->> 'k' <> k;
                    have := greatest(case when jsonb_typeof(w -> 'n') = 'number' then floor((w ->> 'n')::numeric)::integer else 1 end, 1);
                    continue when have >= stack;
                    a := least(n, stack - have); n := n - a;
                    bag := jsonb_set(bag, array[i::text], w || jsonb_build_object('n', have + a));
                end loop;
            end if;
            if n > 0 then
                select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
                if i is not null then
                    bag := jsonb_set(bag, array[i::text], case when stack is null then v else v || jsonb_build_object('n', n) end); n := 0;
                end if;
            end if;
            if n > 0 then is_full := true; end if;
            continue when n = n0;
            if n > 0 then wh := jsonb_set(wh, array[idx::text], v || jsonb_build_object('n', n));
            else wh := wh - idx; end if;
            moved := moved + 1;
        end if;
    end loop;
    if moved = 0 then return jsonb_build_object('ok', false, 'reason', case when is_full then 'full' else 'noitem' end); end if;
    d := d || jsonb_build_object('bag', bag, 'wh', wh);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    return jsonb_build_object('ok', true, 'moved', moved, 'full', is_full, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.shop_buy(p_k text, p_rev integer, p_n integer default 1) returns jsonb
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
    n     integer := coalesce(p_n, 1);
    stack integer;
    room  integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端（見「全服重啟」）
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if not public._town_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    -- 治癒藥水
    price := case when p_k is not null and jsonb_typeof(c -> 'pot' -> 'buy' -> p_k) = 'number' then (c -> 'pot' -> 'buy' ->> p_k)::numeric end;
    if price is not null then
        stack := (c -> 'stack' ->> p_k)::integer;
        if price <= 0 or stack is null or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
        if n < 1 or n > coalesce((c -> 'pot' ->> 'max')::integer, 999) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if gold < price * n then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        select coalesce(sum(case when jsonb_typeof(t.x) = 'null' then stack
                                 when jsonb_typeof(t.x) = 'object' and t.x ->> 'k' = p_k then greatest(stack - greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1), 0)
                                 else 0 end), 0)::integer into room from jsonb_array_elements(bag) t(x);
        if room < n then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := public._bag_add(d || jsonb_build_object('bag', bag), p_k, n, c) -> 'd';
        d := d || jsonb_build_object('gold', gold - price * n, 'bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._econ(uid, jsonb_build_object('gold_out:potion', price * n, 'pot_buy:' || p_k, n)); -- 資產監控：藥水購買量與金幣支出
        return jsonb_build_object('ok', true, 'price', price * n, 'n', n, 'rev', rv + 1, 'data', d);
    end if;
    -- 裝備
    price := case when p_k is not null and jsonb_typeof(c -> 'shop' -> 'buy' -> p_k) = 'number' then (c -> 'shop' -> 'buy' ->> p_k)::numeric end;
    if price is null or price <= 0 or not (c -> 'items') ? p_k then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    if n <> 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if gold < price then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    u := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', u, 'k', p_k));
    d := d || jsonb_build_object('bag', bag, 'uid', u, 'gold', gold - price);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    -- 資產監控（v1.0.5）
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'buy', 'k', p_k, 'u', u, 'ref', jsonb_build_object('gold', price))));
    perform public._econ(uid, jsonb_build_object('gold_out:shop_buy', price, 'shop_buy_n', 1));
    return jsonb_build_object('ok', true, 'u', u, 'price', price, 'n', 1, 'rev', rv + 1, 'data', d);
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

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen', 'min_v', g -> 'min_v',
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720)) end);
end $$;

create or replace function public._asset_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r    record;
    cnt  integer := 0;
begin
    for r in select * from public._asset_check() loop
        perform public._flag(r.user_id, r.kind, r.sev, r.dkey, r.detail); cnt := cnt + 1;
    end loop;
    update public.game_config gc set v = gc.v || jsonb_build_object('scan_at', now(), 'scan_n', cnt), updated_at = now() where gc.k = 'assets';
    return jsonb_build_object('found', cnt, 'pruned', 0);
end $$;

create or replace function public.gm_scan() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    res := public._asset_scan();
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_scan', null, res);
    return res || jsonb_build_object('ok', true);
end $$;

create or replace function public.gm_econ(p_days integer default 7) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    nd   integer := least(greatest(coalesce(p_days, 7), 1), 60);
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if not found then select * into sn from public.econ_snap es order by es.day desc limit 1; end if; -- 今天還沒有快照：用最近一份（介面標示時間）
    return jsonb_build_object('now', now(), 'day', d0, 'hold', sn.v, 'hold_at', sn.at,
        'snaps', coalesce((select jsonb_agg(jsonb_build_object('day', es.day, 'v', es.v) order by es.day) from public.econ_snap es where es.day > d0 - nd), '[]'::jsonb),
        'daily', coalesce((select jsonb_agg(jsonb_build_array(ed.day, ed.env, ed.role, ed.m, ed.dim, ed.v) order by ed.day desc, ed.m, ed.dim, ed.env, ed.role) from public.econ_daily ed where ed.day > d0 - nd), '[]'::jsonb),
        'pending', (select jsonb_build_object('mails', count(*),
            'gold', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'gold')), 0),
            'dia', coalesce(sum((select sum((me.x ->> 'n')::numeric) from jsonb_array_elements(m.items) me(x) where me.x ->> 'k' = 'dia')), 0))
            from public.mails m where m.claimed_at is null and m.deleted_at is null and jsonb_array_length(m.items) > 0),
        'flags', coalesce((select jsonb_object_agg(z.kk, z.cnt) from (select f.state || ':' || f.sev as kk, count(*) as cnt from public.asset_flags f group by 1) z), '{}'::jsonb),
        'recalls', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'state', r.state, 'at', coalesce(r.done_at, r.created_at), 'sum', r.sum) order by r.id desc) from public.recall_cases r), '[]'::jsonb),
        'kinds', coalesce((select jsonb_object_agg(z.m, public._econ_kind(z.m)) from (select distinct ed.m from public.econ_daily ed where ed.day > d0 - nd) z), '{}'::jsonb),
        'exec', coalesce((select gc.v ->> 'exec' from public.game_config gc where gc.k = 'assets'), 'tester'));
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
    insert into public.stall_items (stall_id, env, seller, k, u, e, q, price)
        select sid, ch, uid, t.x ->> 'k', (t.x ->> 'u')::integer, (t.x ->> 'e')::smallint, (t.x ->> 'q')::smallint, (t.x ->> 'price')::numeric
        from jsonb_array_elements(rows) with ordinality t(x, i) order by t.i;
    d := d || jsonb_build_object('bag', bag, 'gold', gold - rent);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._alog(uid, (select jsonb_agg(jsonb_build_object('ev', 'stall_on', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'e', t.x -> 'e', 'ref', jsonb_build_object('stall', sid, 'price', t.x -> 'price'))) from jsonb_array_elements(rows) t(x)));
    perform public._econ(uid, jsonb_build_object('gold_out:stall_rent', rent, 'stall_open', 1, 'stall_list_n', jsonb_array_length(rows)));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_open', uid, jsonb_build_object('stall', sid, 'env', ch, 'name', nm, 'x', p_x, 'y', p_y, 'rent', rent, 'rev', rv + 1, 'items', rows));
    return jsonb_build_object('ok', true, 'stall', sid, 'exp', floor(extract(epoch from ex))::bigint, 'rev', rv + 1, 'data', d);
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
    bag := case when jsonb_typeof(d -> 'bag') = 'array' then d -> 'bag' else '[]'::jsonb end;
    while jsonb_array_length(bag) < bag_n loop bag := bag || 'null'::jsonb; end loop;
    select min(t.i - 1)::integer into i from jsonb_array_elements(bag) with ordinality t(x, i) where jsonb_typeof(t.x) = 'null';
    if i is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if; -- 背包沒有空格：不成交、不扣金幣
    -- 買家：扣金幣、裝備進背包（買家自己的新編號，強化等級照舊）
    nu := (case when jsonb_typeof(d -> 'uid') = 'number' then floor((d ->> 'uid')::numeric)::integer else 0 end) + 1;
    bag := jsonb_set(bag, array[i::text], jsonb_build_object('u', nu, 'k', it.k) || case when it.e > 0 then jsonb_build_object('e', it.e) else '{}'::jsonb end);
    d := d || jsonb_build_object('bag', bag, 'uid', nu, 'gold', gold - it.price, 'bagNew', true);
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
            '你的攤位「' || st.name || '」賣出了 {{item:' || it.k || ':' || it.e || E'}}。\n\n售價　　　　◉ ' || to_char(it.price, 'FM999,999,999,990')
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
    perform public._econ(uid, jsonb_build_object('gold_out:stall_buy', it.price, 'stall_buy_n', 1, 'stall_fee', v_fee, 'stall_sold|q' || coalesce(it.q, 0), 1));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'stall_buy', st.user_id,
        jsonb_build_object('stall', st.id, 'item', it.id, 'env', ch, 'k', it.k, 'e', it.e, 'u', it.u, 'to_u', nu, 'price', it.price, 'fee', v_fee, 'net', v_net, 'mail', mid, 'rev', rv + 1));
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

create or replace function public.stall_close() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    s   jsonb := public._stall_cfg();
    ch  text := public._client() ->> 'ch';
    p   public.profiles;
    sid bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._stall_on(p.role, s) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('market', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態（見「營運管理中心」）
    select t.id into sid from public.stalls t where t.user_id = uid and t.env = ch and t.closed_at is null and t.kind = 'player' for update;
    if sid is null then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    return jsonb_build_object('ok', true) || public._stall_shut(sid, 'owner', uid);
end $$;

create or replace function public.gm_stalls(p_user uuid default null, p_env text default 'all', p_limit integer default 60, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('cfg', public._stall_cfg() - 'no' - 'road' - 'ell' - 'area' - 'box' - 'road_pts' - 'rg',
        'open', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select t.id, jsonb_build_object('id', t.id, 'env', t.env, 'kind', t.kind, 'user', t.user_id, 'owner', case when t.kind = 'gm' then t.owner else coalesce(p.name, t.owner) end,
                'by', case when t.kind = 'gm' then p.name end, 'name', t.name, 'x', t.x, 'y', t.y, 'left', t.left_n, 'at', t.opened_at, 'exp', t.expires_at, 'late', t.expires_at <= now(),
                'role', p.role, 'sink', t.sink) as j
            from public.stalls t left join public.profiles p on p.id = t.user_id
            where t.closed_at is null and (p_user is null or t.user_id = p_user) and (coalesce(p_env, 'all') = 'all' or t.env = p_env) order by t.id desc limit 200) x), '[]'::jsonb),
        'rows', coalesce((select jsonb_agg(x.j order by x.ord desc, x.id desc) from (
            select i.id, coalesce(i.sold_at, i.at) as ord, jsonb_build_object('id', i.id, 'stall', i.stall_id, 'sname', t.name, 'kind', t.kind, 'env', i.env, 'st', i.state, 'k', i.k, 'e', i.e, 'q', i.q, 'u', i.u, 'bu', i.buyer_u,
                'n', i.n, 'qty', i.qty, 'sold_n', i.sold_n, 'price', i.price, 'fee', i.fee, 'net', i.net, 'at', i.at, 'sold', i.sold_at, 'why', t.close_why,
                'seller', i.seller, 'sn', case when t.kind = 'gm' then t.owner || '（GM：' || coalesce(ps.name, '?') || '）' else coalesce(ps.name, t.owner) end, 'buyer', i.buyer, 'bn', pb.name, 'mail', i.mail_id,
                'claimed', (select m.claimed_at from public.mails m where m.id = i.mail_id),
                'flag', exists (select 1 from public.asset_flags f where f.kind in ('stall_price', 'stall_cheap') and f.dkey = 'i' || i.id)) as j
            from public.stall_items i join public.stalls t on t.id = i.stall_id left join public.profiles ps on ps.id = i.seller left join public.profiles pb on pb.id = i.buyer
            where (p_user is null or i.seller = p_user or i.buyer = p_user or exists (select 1 from public.stall_sales z where z.item_id = i.id and z.buyer = p_user)) and (coalesce(p_env, 'all') = 'all' or i.env = p_env)
            order by coalesce(i.sold_at, i.at) desc, i.id desc limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0)) x), '[]'::jsonb),
        'sales', coalesce((select jsonb_agg(x.j order by x.id desc) from (
            select z.id, jsonb_build_object('id', z.id, 'at', z.at, 'env', z.env, 'stall', z.stall_id, 'item', z.item_id, 'k', z.k, 'e', z.e, 'n', z.n, 'price', z.price,
                'buyer', z.buyer, 'bn', pb.name, 'bu', z.buyer_u) as j
            from public.stall_sales z left join public.profiles pb on pb.id = z.buyer
            where (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env) order by z.id desc limit 200) x), '[]'::jsonb),
        'sum', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price), 0), 'fee', coalesce(sum(i.fee), 0), 'max', coalesce(max(i.price), 0))
            from public.stall_items i where i.state = 'sold' and i.qty is null and i.sold_at > now() - interval '7 days' and (p_user is null or i.seller = p_user or i.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or i.env = p_env))
            || (select jsonb_build_object('gm_n', count(*), 'gm_gold', coalesce(sum(z.price), 0)) from public.stall_sales z
                where z.at > now() - interval '7 days' and (p_user is null or z.buyer = p_user) and (coalesce(p_env, 'all') = 'all' or z.env = p_env)));
end $$;

create or replace function public._asset_check() returns table (user_id uuid, kind text, sev integer, dkey text, detail jsonb)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
begin
    if c is null then return; end if;
    return query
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
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.secs < coalesce((c -> 'dg' -> cr.dungeon ->> 'lt')::numeric, 600) -- 終局王出現的秒數（掉落設定 dg.lt）
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4);
end $$;

create or replace function public._asset_prune() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    a   jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    n1  integer; n2 integer; n3 integer := 0; n4 integer := 0;
begin
    delete from public.asset_log al where al.at < now() - make_interval(days => coalesce((a ->> 'keep_days')::integer, 90)) and coalesce(al.q, 0) <= 1 and al.ev not in ('recall', 'return');
    get diagnostics n1 = row_count;
    delete from public.asset_flags af where af.state = 'ok' and af.sev = 1 and af.last_at < now() - interval '180 days';
    get diagnostics n2 = row_count;
    if to_regclass('public.play_day') is not null then delete from public.play_day pd where pd.day < (now() at time zone 'Asia/Taipei')::date - 400; get diagnostics n3 = row_count; end if;
    if to_regclass('public.ops_events') is not null then delete from public.ops_events oe where oe.state = 'closed' and oe.sev <= 1 and oe.last_at < now() - interval '365 days'; get diagnostics n4 = row_count; end if;
    return jsonb_build_object('asset_log', n1, 'flags', n2, 'play_day', n3, 'events', n4);
end $$;

create or replace function public.gm_econ_snap() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    d0   date := (now() at time zone 'Asia/Taipei')::date;
    sn   public.econ_snap;
    hold jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select * into sn from public.econ_snap es where es.day = d0;
    if found and sn.at > now() - interval '10 minutes' then return jsonb_build_object('ok', true, 'at', sn.at, 'fresh', false); end if;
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
    return jsonb_build_object('ok', true, 'at', now(), 'fresh', true);
end $$;

create or replace function public._cfg_log() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text := coalesce(new.k, old.k);
begin
    if k = 'spec' then return null; end if;
    if tg_op = 'UPDATE' and (case when jsonb_typeof(old.v) = 'object' then old.v - 'scan_at' - 'scan_n' else old.v end) is not distinct from (case when jsonb_typeof(new.v) = 'object' then new.v - 'scan_at' - 'scan_n' else new.v end) then return null; end if; -- 掃描時間不算設定變更
    begin
        insert into public.config_log (k, old_v, new_v, actor, actor_kind, reason, site)
            values (k, case when tg_op <> 'INSERT' then old.v end, case when tg_op <> 'DELETE' then new.v end, auth.uid(),
                    coalesce(nullif(current_setting('ol.actor', true), ''), case when auth.uid() is null then 'tool' else 'gm' end),
                    nullif(current_setting('ol.reason', true), ''), public._client() ->> 'ch');
    exception when others then null;
    end;
    return null;
end $$;
drop trigger if exists game_config_log on public.game_config;
create trigger game_config_log after insert or update or delete on public.game_config for each row execute function public._cfg_log();

-- 4. 每場的結束方式與每位玩家每天的遊玩摘要（在既有的結算請求裡順手寫，不增加網路請求）
--    runs.outcome：win 通關／dead 陣亡／retreat 撤退／restart 重啟中斷／emg 緊急維護中斷（只承認伺服器紀錄）／claim 斷線或關閉網頁後補領／void 沒有任何紀錄就結束／end 舊版用戶端（沒有回報結束方式）
--    沒有結算的場次（settled_at null）超過 2 小時，在報表裡算「未回來結算」：戰利品留著，玩家下次登入時補領（run_claim），不發未達成的通關獎勵。
--    play_day：一位玩家一天（台灣時間）一列；play_s 是伺服器採用的遊玩秒數（不超過開場到結算的實際時間）；oc = 各結束方式的場數；dg = { 副本@難度: [場數, 通關, 秒數, 金幣] }；cls = { 職業: 場數 }
alter table public.runs add column if not exists outcome text;
alter table public.runs add column if not exists play_s integer;
create index if not exists runs_open on public.runs (started_at) where settled_at is null;
create table if not exists public.play_day (
    day     date not null,
    user_id uuid not null,
    env     text not null default 'prod',
    role    text,
    runs    integer not null default 0,
    wins    integer not null default 0,
    play_s  integer not null default 0,
    gold    numeric not null default 0,
    kills   integer not null default 0,
    oc      jsonb not null default '{}'::jsonb,
    dg      jsonb not null default '{}'::jsonb,
    cls     jsonb not null default '{}'::jsonb,
    primary key (day, user_id, env)
);
create index if not exists play_day_user on public.play_day (user_id, day desc);
alter table public.play_day enable row level security;
revoke all on public.play_day from anon, authenticated;

-- 5. GM 的一般攤位轉成 GM 供應（經營者授權的經濟調控）：成交金幣全額回收（stall_buy 的 sink 分支）
alter table public.stalls add column if not exists sink boolean not null default false;
create index if not exists audit_log_act on public.audit_log (action, at desc);
create index if not exists audit_log_target on public.audit_log (target, at desc);

-- ── 營運狀態
create or replace function public._ops_now(p_ch text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    o  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
    ch text := coalesce(p_ch, public._client() ->> 'ch');
    p  jsonb;
    b  jsonb;
    pe boolean;
    be boolean;
begin
    p := coalesce(o -> 'prod', '{}'::jsonb);
    b := case when ch = 'beta' then coalesce(o -> 'beta', '{}'::jsonb) else '{}'::jsonb end;
    pe := coalesce(p ->> 'mode', '') = 'emergency'; be := coalesce(b ->> 'mode', '') = 'emergency';
    return jsonb_build_object('mode', case when pe or be then 'emergency' else 'normal' end,
        'pause', coalesce((select jsonb_agg(z.x order by z.x) from (
            select jsonb_array_elements_text(case when jsonb_typeof(p -> 'pause') = 'array' then p -> 'pause' else '[]'::jsonb end) x
            union select jsonb_array_elements_text(case when jsonb_typeof(b -> 'pause') = 'array' then b -> 'pause' else '[]'::jsonb end)) z), '[]'::jsonb),
        'msg', case when pe then p ->> 'msg' when be then b ->> 'msg' else coalesce(nullif(p ->> 'msg', ''), b ->> 'msg') end,
        'since', case when pe then p -> 'since' when be then b -> 'since' end,
        'site', case when pe then 'prod' when be then 'beta' end);
end $$;
-- 最近一次全服緊急維護開始的時間（正式站；Beta 的請求另外看 Beta 的）。之前開始、之後才結算的場次只承認伺服器紀錄（run_settle）
create or replace function public._ops_emg_at() returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare o jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
begin
    return nullif(greatest(coalesce((o -> 'prod' ->> 'emg_at')::timestamptz, '-infinity'::timestamptz),
        case when public._client() ->> 'ch' = 'beta' then coalesce((o -> 'beta' ->> 'emg_at')::timestamptz, '-infinity'::timestamptz) else '-infinity'::timestamptz end), '-infinity'::timestamptz);
end $$;
-- 受管制的操作先呼叫這個：回傳 null = 可以；emergency = 全服緊急維護；paused = 這項功能（或這個副本）暫停中。
-- 先取得共用的交易鎖（和 gm_ops_set 的獨占鎖互斥），再讀狀態：切換進行中送來的請求會等切換完成，用新的狀態判斷。
create or replace function public._ops_gate(p_feat text, p_dg text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb;
begin
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if o ->> 'mode' = 'emergency' then return 'emergency'; end if;
    if p_feat is not null and (o -> 'pause') ? p_feat then return 'paused'; end if;
    if p_dg is not null and (o -> 'pause') ? ('dg:' || p_dg) then return 'paused'; end if;
    return null;
end $$;
-- 正式市集不開放給測試帳號與 GM 交易（開一般攤位、購買）：測試補給與 GM 帳號裡的測試資源不能透過市場流進玩家經濟。
-- GM 的寶物供應走 GM 供應攤（gm_stall_open）或經營者授權轉換的攤位（gm_stall_sink），成交金幣全額回收。設定 stall.staff = true 可以開放（由經營者決定）。
create or replace function public._stall_staff(p_role text, p_s jsonb) returns boolean
language sql stable set search_path = '' as $$
    select (public._client() ->> 'ch') = 'prod' and coalesce(p_role, 'player') in ('gm', 'tester') and not coalesce((p_s ->> 'staff')::boolean, false)
$$;

-- 用戶端查詢營運狀態（不用登入；restart_state 也會帶著，平常不必另外呼叫）
create or replace function public.ops_state() returns jsonb
language sql stable security definer set search_path = '' as $$ select public._ops_now(null) $$;

-- ── 經濟統計口徑（GM 經濟頁、營運總覽、經濟健康檢查共用同一份；改口徑只改這裡）
--   faucet 產出（副本、商人收購、用戶端回報…）／sink 回收（強化、商店、藥水、轉盤、擺攤租金、成交手續費、GM 供應成交）
--   xfer 玩家之間的流通（擺攤成交本金：買家付出、賣家領到所得，不是產出也不是消耗）／gm 經營者發放（GM 郵件：補償、贈送、活動）
--   test 開發測試資源（測試補給，只有 Beta）／other 不是金幣的指標
create or replace function public._econ_kind(p_m text) returns text
language sql immutable set search_path = '' as $$
    select case
        when p_m in ('gold_out:stall_buy', 'gold_in:stall') then 'xfer'
        when p_m = 'gold_in:supply' then 'test'
        when p_m = 'gold_in:mail' then 'gm'
        when p_m in ('stall_fee', 'wheel_in:gold') then 'sink'
        when p_m like 'gold_in:%' then 'faucet'
        when p_m like 'gold_out:%' then 'sink'
        else 'other' end
$$;

-- ── 每場的結束方式＋每日遊玩摘要（run_settle、run_claim 呼叫；寫入失敗不影響結算）
create or replace function public._play_note(p_uid uuid, p_r public.runs, p_oc text, p_secs integer, p_sum jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text := p_r.dungeon || '@' || p_r.diff;
    cl text := coalesce(nullif(p_r.cls, ''), '?');
    w  integer := case when p_oc = 'win' then 1 else 0 end;
    s  integer := greatest(least(coalesce(p_secs, 0), floor(extract(epoch from now() - p_r.started_at))::integer + 60), 0);
    g  numeric := coalesce((p_sum ->> 'gold')::numeric, 0) + coalesce((p_sum ->> 'clear')::numeric, 0) + coalesce((p_sum ->> 'first')::numeric, 0);
    kl integer := greatest(coalesce((p_sum ->> 'mobs')::integer, 0), 0);
begin
    begin
        update public.runs set outcome = coalesce(outcome, p_oc), play_s = s where id = p_r.id;
        insert into public.play_day as x (day, user_id, env, role, runs, wins, play_s, gold, kills, oc, dg, cls)
            values ((now() at time zone 'Asia/Taipei')::date, p_uid, public._client() ->> 'ch', (select pp.role from public.profiles pp where pp.id = p_uid), 1, w, s, g, kl,
                    jsonb_build_object(p_oc, 1), jsonb_build_object(k, jsonb_build_array(1, w, s, g)), jsonb_build_object(cl, 1))
            on conflict (day, user_id, env) do update set runs = x.runs + 1, wins = x.wins + excluded.wins, play_s = x.play_s + excluded.play_s, gold = x.gold + excluded.gold, kills = x.kills + excluded.kills,
                oc = x.oc || jsonb_build_object(p_oc, coalesce((x.oc ->> p_oc)::integer, 0) + 1),
                dg = x.dg || jsonb_build_object(k, jsonb_build_array(coalesce((x.dg -> k ->> 0)::integer, 0) + 1, coalesce((x.dg -> k ->> 1)::integer, 0) + excluded.wins,
                    coalesce((x.dg -> k ->> 2)::integer, 0) + excluded.play_s, coalesce((x.dg -> k ->> 3)::numeric, 0) + excluded.gold)),
                cls = x.cls || jsonb_build_object(cl, coalesce((x.cls ->> cl)::integer, 0) + 1);
    exception when others then null;
    end;
end $$;

-- ── 營運事件（內部）：同一個 dkey 合併（累加 n、重新打開、提高嚴重度）；需要通知的進入通知佇列（同一事件 6 小時內已送達就不重送）
create or replace function public._event(p_kind text, p_sev integer, p_title text, p_detail jsonb, p_dkey text, p_notify text, p_site text, p_actor_kind text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    nt  text := case when p_notify in ('digest', 'decide', 'urgent') then p_notify else 'none' end;
    eid bigint;
begin
    insert into public.ops_events as x (site, kind, sev, title, detail, dkey, actor, actor_kind, notify, nstate)
        values (coalesce(p_site, 'all'), p_kind, least(greatest(coalesce(p_sev, 1), 1), 4), left(p_title, 120), p_detail, p_dkey, auth.uid(), coalesce(p_actor_kind, 'gm'), nt,
                case when nt in ('decide', 'urgent') then 'pending' else 'none' end)
        on conflict (dkey) where dkey is not null do update set n = x.n + 1, last_at = now(), detail = excluded.detail, sev = greatest(x.sev, excluded.sev), title = excluded.title,
            state = case when x.state = 'closed' then 'open' else x.state end,
            notify = case when excluded.notify = 'urgent' or x.notify = 'urgent' then 'urgent' when excluded.notify = 'decide' or x.notify = 'decide' then 'decide' else excluded.notify end,
            nstate = case when excluded.nstate = 'none' then x.nstate when x.nstate = 'sent' and x.nsent_at > now() - interval '6 hours' then 'sent' else 'pending' end
        returning id into eid;
    return eid;
end $$;

-- ── GM：營運狀態
create or replace function public.gm_ops_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'feats', '["dungeon","market","enhance","mail","shop"]'::jsonb,
        'rules', jsonb_build_object('assets', (select jsonb_build_object('lucky', gc.v -> 'lucky', 'q3_hi', gc.v -> 'q3_hi', 'q4_hi', gc.v -> 'q4_hi', 'gold_hi', gc.v -> 'gold_hi', 'keep_days', gc.v -> 'keep_days', 'rule_ver', coalesce(gc.v -> 'rule_ver', '1'::jsonb)) from public.game_config gc where gc.k = 'assets'),
            'stall', (select jsonb_build_object('hi_min', gc.v -> 'hi_min', 'hi_x', gc.v -> 'hi_x') from public.game_config gc where gc.k = 'stall')),
        'dgs', coalesce((select jsonb_agg(x.k order by x.k) from jsonb_object_keys(coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb)) x(k)), '[]'::jsonb),
        'runs', (select jsonb_build_object('open', count(*), 'live', count(*) filter (where r.started_at > now() - interval '2 hours')) from public.runs r where r.settled_at is null),
        'events', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select e.id, e.at, e.site, e.kind, e.sev, e.title, e.detail, e.nstate, coalesce(p.name, e.actor_kind) as by
            from public.ops_events e left join public.profiles p on p.id = e.actor where e.kind in ('emergency', 'resume', 'pause') order by e.id desc limit 20) z), '[]'::jsonb));
end $$;

-- GM：切換營運狀態。p_site = prod／beta／all；p_mode = normal／emergency；p_pause = 暫停的功能 ["market", "dg:goblin", …]；p_msg = 給玩家的說明（300 字內）；p_reason = 原因（必填，留在事件與設定變更紀錄）
--   解除全服緊急維護：p_check = { cause: 原因已排除或受影響功能保持暫停, consistency: 已完成資產一致性檢查, versions: 受影響版本已處理, settle: 待處理結算有安全處理方式 } 都要是 true。
--   回傳 { ok, ops, event, safety: 解除時當下的高風險系統安全項目數（只提供判斷，不阻擋） } 或 { ok: false, reason: bad | reason | pause | check }
--   目前只有 GM（人類）能呼叫；未來 AI 的緊急止損權限另外授權，不經過這個函式擴張。
create or replace function public.gm_ops_set(p_site text, p_mode text, p_pause jsonb, p_msg text, p_reason text, p_check jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    o     jsonb;
    o0    jsonb;
    sites text[];
    s     text;
    ps    jsonb := '[]'::jsonb;
    x     text;
    leave boolean := false;
    enter boolean := false;
    nw    jsonb;
    sf    integer;
    eid   bigint;
    kd    text;
    dgs   jsonb := coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_site not in ('prod', 'beta', 'all') or p_mode is null or p_mode not in ('normal', 'emergency') or char_length(coalesce(p_msg, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    if p_pause is not null and jsonb_typeof(p_pause) <> 'array' then return jsonb_build_object('ok', false, 'reason', 'pause'); end if;
    for x in select distinct t.v from jsonb_array_elements_text(coalesce(p_pause, '[]'::jsonb)) t(v) order by 1 loop
        if not (x in ('dungeon', 'market', 'enhance', 'mail', 'shop') or (x like 'dg:%' and dgs ? substr(x, 4))) then return jsonb_build_object('ok', false, 'reason', 'pause', 'k', x); end if;
        ps := ps || to_jsonb(x);
    end loop;
    sites := case p_site when 'all' then array['prod', 'beta'] else array[p_site] end;
    perform pg_advisory_xact_lock(7742001); -- 等進行中的受管制請求（共用鎖）都完成；切換之後的請求都用新的狀態判斷
    select gc.v into o from public.game_config gc where gc.k = 'ops' for update;
    o := coalesce(o, '{}'::jsonb); o0 := o;
    foreach s in array sites loop
        if coalesce(o -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then leave := true; end if;
        if coalesce(o -> s ->> 'mode', 'normal') <> 'emergency' and p_mode = 'emergency' then enter := true; end if;
    end loop;
    if leave and not (coalesce((p_check ->> 'cause')::boolean, false) and coalesce((p_check ->> 'consistency')::boolean, false)
                      and coalesce((p_check ->> 'versions')::boolean, false) and coalesce((p_check ->> 'settle')::boolean, false)) then
        return jsonb_build_object('ok', false, 'reason', 'check');
    end if;
    if leave then select count(*) into sf from public._asset_check() a where a.sev >= 3; end if;
    foreach s in array sites loop
        nw := jsonb_build_object('mode', p_mode, 'pause', ps, 'msg', btrim(coalesce(p_msg, '')), 'by', uid, 'at', now(), 'reason', btrim(p_reason));
        if p_mode = 'emergency' then
            nw := nw || jsonb_build_object('since', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'since' end, to_jsonb(now())),
                                           'emg_at', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'emg_at' end, to_jsonb(now())));
        elsif o -> s ? 'emg_at' then nw := nw || jsonb_build_object('emg_at', o -> s -> 'emg_at');
        end if;
        o := jsonb_set(o, array[s], nw, true);
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = o, updated_at = now() where k = 'ops';
    kd := case when enter then 'emergency' when leave then 'resume' else 'pause' end;
    eid := public._event(kd, case kd when 'emergency' then 4 when 'resume' then 2 else 3 end,
        case kd when 'emergency' then '全服緊急維護' when 'resume' then '解除全服緊急維護' else case when jsonb_array_length(ps) > 0 then '局部功能暫停：' || (select string_agg(t.v, '、') from jsonb_array_elements_text(ps) t(v)) else '局部功能恢復' end end
            || '（' || case p_site when 'all' then '正式＋Beta' when 'prod' then '正式站' else 'Beta' end || '）',
        jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'msg', p_msg, 'reason', btrim(p_reason), 'before', (select jsonb_object_agg(t, o0 -> t) from unnest(sites) t), 'check', p_check, 'safety_high', sf,
            'open_runs', (select count(*) from public.runs r where r.settled_at is null and r.started_at > now() - interval '2 hours')),
        null, case kd when 'resume' then 'digest' else 'urgent' end, p_site, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'ops_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'reason', btrim(p_reason), 'event', eid, 'check', p_check));
    return jsonb_build_object('ok', true, 'ops', o, 'event', eid, 'safety', sf);
end $$;

-- ── GM：營運總覽（唯讀；不寫快照、不清理任何資料）
--   玩家活躍的定義（伺服器沒有即時在線資料：大廳連線走公開的 MQTT 中繼，不經過資料庫）：
--     login_*：profiles.last_seen（開啟遊戲、載入帳號的時間；之後遊玩不會更新）／save_*：saves.updated_at（最後一次有進度寫入）／runs.live：2 小時內開始、還沒結算的場次
create or replace function public.gm_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    d0 date := (now() at time zone 'Asia/Taipei')::date;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'day', d0,
        'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'players', (select jsonb_build_object('total', count(*), 'player', count(*) filter (where p.role = 'player'), 'guest', count(*) filter (where p.guest), 'banned', count(*) filter (where p.banned),
                'new_24h', count(*) filter (where p.created_at > now() - interval '24 hours'), 'new_7d', count(*) filter (where p.created_at > now() - interval '7 days'),
                'login_1h', count(*) filter (where p.last_seen > now() - interval '1 hour'), 'login_24h', count(*) filter (where p.last_seen > now() - interval '24 hours'), 'login_7d', count(*) filter (where p.last_seen > now() - interval '7 days'))
            from public.profiles p),
        'saves', (select jsonb_build_object('save_15m', count(*) filter (where s.updated_at > now() - interval '15 minutes'), 'save_24h', count(*) filter (where s.updated_at > now() - interval '24 hours')) from public.saves s),
        'runs', (select jsonb_build_object('live', count(*) filter (where r.settled_at is null and r.started_at > now() - interval '2 hours'), 'stuck', count(*) filter (where r.settled_at is null and r.started_at <= now() - interval '2 hours'),
                'start_1h', count(*) filter (where r.started_at > now() - interval '1 hour'), 'start_24h', count(*) filter (where r.started_at > now() - interval '24 hours'),
                'oc_24h', (select coalesce(jsonb_object_agg(z.oc, z.n), '{}'::jsonb) from (select coalesce(r2.outcome, '（未記錄）') oc, count(*) n from public.runs r2 where r2.settled_at > now() - interval '24 hours' group by 1) z))
            from public.runs r),
        'econ', coalesce((select jsonb_agg(to_jsonb(z) order by z.day desc) from (
            select ed.day, sum(ed.v) filter (where public._econ_kind(ed.m) = 'faucet') as faucet, sum(ed.v) filter (where public._econ_kind(ed.m) = 'sink') as sink,
                   sum(ed.v) filter (where ed.m = 'gold_out:stall_buy') as trade, sum(ed.v) filter (where public._econ_kind(ed.m) = 'gm') as gm,
                   sum(ed.v) filter (where ed.m = 'gold_out:gm_stall') as gm_supply, sum(ed.v) filter (where ed.m = 'runs') as runs
            from public.econ_daily ed where ed.day > d0 - 3 and ed.env = 'prod' and ed.role = 'player' group by ed.day) z), '[]'::jsonb),
        'hold', (select jsonb_build_object('day', es.day, 'at', es.at, 'gold', es.v -> 'player' -> 'gold', 'n', es.v -> 'player' -> 'n') from public.econ_snap es order by es.day desc limit 1),
        'market', jsonb_build_object(
            'open', coalesce((select jsonb_object_agg(z.k, z.n) from (select st.env || ':' || case when st.kind = 'gm' then 'gm' when st.sink then 'sink' else 'player' end as k, count(*) n
                from public.stalls st where st.closed_at is null and st.expires_at > now() group by 1) z), '{}'::jsonb),
            'sold_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(i.price), 0)) from public.stall_items i where i.env = 'prod' and i.state = 'sold' and i.qty is null and i.sold_at > now() - interval '24 hours'),
            'gm_24h', (select jsonb_build_object('n', count(*), 'gold', coalesce(sum(x.price), 0)) from public.stall_sales x where x.env = 'prod' and x.at > now() - interval '24 hours')),
        'bugs', jsonb_build_object('open', (select count(*) from public.bug_reports b where b.state = 'open'),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'name', b.name, 'at', b.created_at) order by b.id desc) from (select * from public.bug_reports b2 where b2.state = 'open' order by b2.id desc limit 5) b), '[]'::jsonb)),
        'flags', jsonb_build_object('open', coalesce((select jsonb_object_agg(z.sev, z.n) from (select f.sev, count(*) n from public.asset_flags f where f.state = 'open' group by 1) z), '{}'::jsonb),
            'watch', (select count(*) from public.asset_flags f where f.state = 'watch'),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind, 'sev', f.sev, 'n', f.n, 'name', p.name, 'last', f.last_at) order by f.sev desc, f.last_at desc)
                from (select * from public.asset_flags f2 where f2.state = 'open' order by f2.sev desc, f2.last_at desc limit 6) f left join public.profiles p on p.id = f.user_id), '[]'::jsonb)),
        'events', jsonb_build_object('open', (select count(*) from public.ops_events e where e.state <> 'closed'),
            'unsent', (select count(*) from public.ops_events e where e.nstate in ('pending', 'failed')),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'at', e.last_at, 'kind', e.kind, 'sev', e.sev, 'title', e.title, 'notify', e.notify, 'nstate', e.nstate, 'state', e.state) order by e.sev desc, e.last_at desc)
                from (select * from public.ops_events e2 where e2.state <> 'closed' order by e2.sev desc, e2.last_at desc limit 8) e), '[]'::jsonb)),
        'restart', coalesce((select jsonb_agg(jsonb_build_object('ch', r.ch, 'at', r.at, 'reason', r.reason) order by r.at) from public.restarts r where r.cancelled_at is null and r.at > now()), '[]'::jsonb),
        'scan', (select jsonb_build_object('at', gc.v -> 'scan_at', 'n', gc.v -> 'scan_n') from public.game_config gc where gc.k = 'assets'),
        'upkeep', (select max(a.at) from public.audit_log a where a.action = 'gm_upkeep'),
        'db_mb', pg_database_size(current_database()) / 1048576);
end $$;

-- ── GM：異常的唯讀檢查／例行整理
-- 唯讀檢查：目前所有符合判定的項目（不寫任何資料）。new = 還沒有記在異常紀錄裡的
create or replace function public.gm_check() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return (with a as (select * from public._asset_check()),
        b as (select a.*, not exists (select 1 from public.asset_flags f where f.user_id is not distinct from a.user_id and f.kind = a.kind and f.dkey = a.dkey) as fresh,
                     (select f.state from public.asset_flags f where f.user_id is not distinct from a.user_id and f.kind = a.kind and f.dkey = a.dkey) as st from a)
        select jsonb_build_object('now', now(),
            'kinds', coalesce((select jsonb_object_agg(z.kind, jsonb_build_object('sev', z.sev, 'n', z.n, 'new', z.nw)) from (select b.kind, max(b.sev) sev, count(*) n, count(*) filter (where b.fresh) nw from b group by b.kind) z), '{}'::jsonb),
            'rows', coalesce((select jsonb_agg(jsonb_build_object('user', y.user_id, 'name', p.name, 'role', p.role, 'kind', y.kind, 'sev', y.sev, 'dkey', y.dkey, 'detail', y.detail, 'new', y.fresh, 'state', y.st) order by y.sev desc, y.fresh desc)
                from (select * from b order by b.sev desc, b.fresh desc limit 200) y left join public.profiles p on p.id = y.user_id), '[]'::jsonb)));
end $$;
-- 例行整理：逾期寄存信的附件、到期攤位收攤（這兩件在玩家打開信箱／市場時也會順便做）；p_prune = true 時另外執行保留期限清理（_asset_prune）
create or replace function public.gm_upkeep(p_prune boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    res := jsonb_build_object('expired', public._mail_expire(null), 'stalls', public._stall_sweep(null, 500));
    if coalesce(p_prune, false) then res := res || jsonb_build_object('pruned', public._asset_prune()); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_upkeep', null, res);
    return res || jsonb_build_object('ok', true);
end $$;

-- ── GM：營運事件
create or replace function public.gm_events(p_state text default 'open', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(z) order by z.sev desc, z.last_at desc) from (
        select e.id, e.at, e.last_at, e.site, e.kind, e.sev, e.title, e.detail, e.n, e.state, e.note, e.notify, e.nstate, e.ntries, e.nsent_at, e.nerr, e.actor_kind, coalesce(p.name, e.actor_kind) as by, h.name as hby, e.handled_at
        from public.ops_events e left join public.profiles p on p.id = e.actor left join public.profiles h on h.id = e.handled_by
        where coalesce(p_state, 'open') = 'all' or (coalesce(p_state, 'open') = 'open' and e.state <> 'closed') or e.state = p_state
        order by e.sev desc, e.last_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb);
end $$;
create or replace function public.gm_event_set(p_id bigint, p_state text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.ops_events;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_state is null or p_state not in ('open', 'watch', 'closed') or char_length(coalesce(p_note, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.ops_events set state = p_state, note = nullif(btrim(coalesce(p_note, '')), ''), handled_by = auth.uid(), handled_at = now() where id = p_id returning * into e;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'event_set', null, jsonb_build_object('id', p_id, 'state', p_state, 'note', e.note));
    return jsonb_build_object('ok', true);
end $$;
-- GM 手動記錄營運事件（例：經營者授權的經濟調控、需要決策的事、事故紀錄）。p_kind = econ_control／incident／decision／note
create or replace function public.gm_event_add(p_kind text, p_sev integer, p_title text, p_detail jsonb, p_notify text default 'none', p_dkey text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare eid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_kind is null or p_kind not in ('econ_control', 'incident', 'decision', 'note') or char_length(btrim(coalesce(p_title, ''))) not between 2 and 120
       or (p_detail is not null and jsonb_typeof(p_detail) <> 'object') or coalesce(p_notify, 'none') not in ('none', 'digest', 'decide', 'urgent') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    eid := public._event(p_kind, p_sev, btrim(p_title), p_detail, nullif(btrim(coalesce(p_dkey, '')), ''), p_notify, 'all', 'gm');
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'event_add', null, jsonb_build_object('id', eid, 'kind', p_kind, 'title', btrim(p_title)));
    return jsonb_build_object('ok', true, 'id', eid);
end $$;

-- ── GM：操作履歷（audit_log）與設定變更紀錄（config_log）
create or replace function public.gm_audit(p_action text default null, p_user uuid default null, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object(
        'actions', coalesce((select jsonb_object_agg(z.action, z.n) from (select a.action, count(*) n from public.audit_log a group by 1) z), '{}'::jsonb),
        'rows', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (
            select a.id, a.at, a.action, a.actor, coalesce(pa.name, case when a.actor is null then '（工具／SQL）' end) as actor_name, pa.role as actor_role, a.target, pt.name as target_name, a.detail
            from public.audit_log a left join public.profiles pa on pa.id = a.actor left join public.profiles pt on pt.id = a.target
            where (p_action is null or p_action = '' or a.action = p_action) and (p_user is null or a.actor = p_user or a.target = p_user)
            order by a.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb));
end $$;
-- 設定變更：每一筆列出改了哪些鍵（小的值附上前後內容；大的值只給大小，例如掉寶表）
create or replace function public.gm_cfg_log(p_k text default null, p_limit integer default 30, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (
        select l.id, l.at, l.k, l.actor_kind, coalesce(p.name, l.actor_kind) as by, l.reason, l.site,
            (select jsonb_object_agg(kk.key, jsonb_build_object('old', case when length(coalesce(l.old_v -> kk.key, 'null'::jsonb)::text) <= 300 then l.old_v -> kk.key else to_jsonb('（' || length((l.old_v -> kk.key)::text) || ' 字元）') end,
                                                               'new', case when length(coalesce(l.new_v -> kk.key, 'null'::jsonb)::text) <= 300 then l.new_v -> kk.key else to_jsonb('（' || length((l.new_v -> kk.key)::text) || ' 字元）') end))
             from (select key from jsonb_each(case when jsonb_typeof(l.old_v) = 'object' then l.old_v else '{}'::jsonb end) union select key from jsonb_each(case when jsonb_typeof(l.new_v) = 'object' then l.new_v else '{}'::jsonb end)) kk
             where (l.old_v -> kk.key) is distinct from (l.new_v -> kk.key)) as diff,
            case when jsonb_typeof(l.new_v) is distinct from 'object' or jsonb_typeof(l.old_v) is distinct from 'object' then jsonb_build_object('old', case when length(coalesce(l.old_v, 'null'::jsonb)::text) <= 300 then l.old_v end, 'new', case when length(coalesce(l.new_v, 'null'::jsonb)::text) <= 300 then l.new_v end) end as raw
        from public.config_log l left join public.profiles p on p.id = l.actor
        where p_k is null or p_k = '' or l.k = p_k
        order by l.id desc limit least(greatest(coalesce(p_limit, 30), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) z), '[]'::jsonb);
end $$;

-- ── GM：玩家檔案（資產、裝備來源、未領信件、攤位保管等用 gm_assets；這裡補場次、遊玩摘要、交易、BUG 回報、GM 郵件、管理履歷）
create or replace function public.gm_player(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if not exists (select 1 from public.profiles where id = p_user) then raise exception 'no such player' using errcode = '22023'; end if;
    return jsonb_build_object(
        'email', (select u.email from auth.users u where u.id = p_user),
        'runs', coalesce((select jsonb_agg(to_jsonb(z) order by z.at desc) from (select r.id, r.dungeon dg, r.diff, r.cls, r.started_at as at, r.settled_at, r.outcome, r.play_s, r.lords, r.elites, jsonb_array_length(r.loot) loot
            from public.runs r where r.user_id = p_user order by r.started_at desc limit 20) z), '[]'::jsonb),
        'days', coalesce((select jsonb_agg(to_jsonb(z) order by z.day desc) from (select pd.day, pd.env, pd.runs, pd.wins, pd.play_s, pd.gold, pd.kills, pd.oc, pd.dg, pd.cls from public.play_day pd where pd.user_id = p_user order by pd.day desc limit 21) z), '[]'::jsonb),
        'trades', coalesce((select jsonb_agg(to_jsonb(z) order by z.at desc) from (
            select coalesce(i.sold_at, i.at) as at, case when i.seller = p_user then 'sell' else 'buy' end side, i.state, i.env, i.k, i.u, i.e, i.q, i.price, i.fee, i.net, i.stall_id stall,
                   (select pp.name from public.profiles pp where pp.id = case when i.seller = p_user then i.buyer else i.seller end) as other
            from public.stall_items i where (i.seller = p_user or i.buyer = p_user) and i.qty is null
            union all
            select x.at, 'buy_gm', 'sold', x.env, x.k, x.buyer_u, x.e, null, x.price, null, null, x.stall_id, 'GM 供應' from public.stall_sales x where x.buyer = p_user
            order by 1 desc limit 40) z), '[]'::jsonb),
        'bugs', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'title', b.title, 'state', b.state, 'at', b.created_at, 'reply', b.reply) order by b.id desc) from public.bug_reports b where b.user_id = p_user), '[]'::jsonb),
        'gm_mails', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'at', m.created_at, 'title', m.title, 'items', m.items, 'claimed', m.claimed_at, 'batch', m.batch_id) order by m.id desc)
            from (select * from public.mails m2 where m2.user_id = p_user and m2.batch_id is not null order by m2.id desc limit 30) m), '[]'::jsonb),
        'audit', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select a.id, a.at, a.action, coalesce(pa.name, '（工具／SQL）') actor, a.detail from public.audit_log a left join public.profiles pa on pa.id = a.actor
            where a.target = p_user and a.actor is distinct from p_user order by a.id desc limit 30) z), '[]'::jsonb));
end $$;

-- ── GM：把 GM 帳號自己的一般攤位轉成 GM 供應（經營者授權的經濟調控）
--   商品不動（同一件、原本的識別碼、強化等級、履歷），只改成交後的金幣去向：之後的成交全額由系統回收，不寄所得給 GM。
--   已經成交、GM 還沒領的所得信：p_sink_mails = true 時一起作廢（金幣不進 GM 的資產，記為 GM 供應回收）；已領的不動。已完成的交易本身不撤銷。
--   只能轉換 GM 自己（角色 gm）的攤位；同時記一筆營運事件（經濟調控）。回傳 { ok, stall, on, sold, mails } 或 { ok: false, reason: gone | owner | done | reason }
create or replace function public.gm_stall_sink(p_id bigint, p_reason text, p_sink_mails boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    st  public.stalls;
    non integer;
    nsd integer;
    nm  integer := 0;
    gm  numeric := 0;
    r   record;
    eid bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select * into st from public.stalls where id = p_id for update; -- 和購買同一個鎖（攤位），轉換前後的成交不會交錯
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if st.kind <> 'player' or not exists (select 1 from public.profiles pf where pf.id = st.user_id and pf.role = 'gm') then return jsonb_build_object('ok', false, 'reason', 'owner'); end if;
    if st.sink then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    update public.stalls set sink = true where id = p_id;
    select count(*) filter (where i.state = 'on'), count(*) filter (where i.state = 'sold') into non, nsd from public.stall_items i where i.stall_id = p_id;
    if coalesce(p_sink_mails, true) then
        for r in select i.id, i.buyer, i.net, m.id as mid from public.stall_items i join public.mails m on m.id = i.mail_id
                 where i.stall_id = p_id and i.state = 'sold' and m.claimed_at is null and m.deleted_at is null for update of m loop
            update public.mails set deleted_at = now(), body = body || E'\n\n（經營者授權的經濟調控：這筆所得由系統回收）' where id = r.mid;
            perform public._econ(r.buyer, jsonb_build_object('gold_out:gm_stall', coalesce(r.net, 0)));
            nm := nm + 1; gm := gm + coalesce(r.net, 0);
        end loop;
    end if;
    eid := public._event('econ_control', 2, '經營者授權的經濟調控：攤位 #' || p_id || ' 轉為 GM 供應（成交金幣全額回收）',
        jsonb_build_object('stall', p_id, 'env', st.env, 'name', st.name, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'reason', btrim(p_reason),
            'items', (select jsonb_agg(jsonb_build_object('item', i.id, 'k', i.k, 'u', i.u, 'e', i.e, 'q', i.q, 'price', i.price, 'state', i.state) order by i.id) from public.stall_items i where i.stall_id = p_id)),
        'stall_sink:' || p_id, 'digest', st.env, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'gm_stall_sink', st.user_id, jsonb_build_object('stall', p_id, 'env', st.env, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'reason', btrim(p_reason), 'event', eid));
    return jsonb_build_object('ok', true, 'stall', p_id, 'on', non, 'sold', nsd, 'mails', nm, 'mail_gold', gm, 'event', eid);
end $$;

-- ── 可演進的營運監控門檻（不是固定的系統安全規則）：只能改白名單裡的監控門檻，不能碰經濟數值、掉寶、權限或安全規則。
--   每次修改：版本 +1、修改前後與原因寫進 config_log（觸發器）與營運事件。AI 從 SQL Editor／服務端呼叫 _rule_set(…, 'ai')；GM 從介面呼叫 gm_rule_set。
--   assets：lucky（24 小時紫裝以上件數）、q3_hi／q4_hi（持有紫／紅裝件數）、gold_hi（持有金幣）、keep_days（白綠裝履歷保留天數，最少 30）
--   stall：hi_min／hi_x（成交價異常高：不低於 hi_min，且是商人收購價的 hi_x 倍以上）
create or replace function public._rule_set(p_k text, p_patch jsonb, p_reason text, p_actor text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    allow text[] := case p_k when 'assets' then array['lucky', 'q3_hi', 'q4_hi', 'gold_hi', 'keep_days'] when 'stall' then array['hi_min', 'hi_x'] end;
    o     jsonb;
    n     jsonb;
    x     record;
begin
    if allow is null or p_patch is null or jsonb_typeof(p_patch) <> 'object' or (select count(*) from jsonb_object_keys(p_patch)) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    for x in select * from jsonb_each(p_patch) loop
        if not (x.key = any(allow)) or jsonb_typeof(x.value) <> 'number' or (x.value #>> '{}')::numeric <= 0 or (x.key = 'keep_days' and (x.value #>> '{}')::numeric < 30) then
            return jsonb_build_object('ok', false, 'reason', 'field', 'k', x.key);
        end if;
    end loop;
    select gc.v into o from public.game_config gc where gc.k = p_k for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := o || p_patch || case when p_k = 'assets' then jsonb_build_object('rule_ver', coalesce((o ->> 'rule_ver')::integer, 1) + 1) else '{}'::jsonb end;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', coalesce(p_actor, 'gm'), true);
    update public.game_config set v = n, updated_at = now() where k = p_k;
    perform public._event('config', 1, '監控門檻調整：' || p_k || ' ' || (select string_agg(kk || ' ' || coalesce(o ->> kk, '—') || '→' || (p_patch ->> kk), '、') from jsonb_object_keys(p_patch) kk),
        jsonb_build_object('k', p_k, 'before', (select jsonb_object_agg(kk, o -> kk) from jsonb_object_keys(p_patch) kk), 'after', p_patch, 'reason', btrim(p_reason)), null, 'digest', 'all', coalesce(p_actor, 'gm'));
    return jsonb_build_object('ok', true, 'before', (select jsonb_object_agg(kk, o -> kk) from jsonb_object_keys(p_patch) kk), 'after', p_patch, 'ver', n -> 'rule_ver');
end $$;
create or replace function public.gm_rule_set(p_k text, p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return public._rule_set(p_k, p_patch, p_reason, 'gm');
end $$;

-- ── 通知佇列（給未來的外部通知程式，用 service_role 呼叫；一般帳號與 GM 都不能呼叫）。
--   取出待送的通知（pending／failed 且重試次數 < 8），送出後回報結果：成功才記 sent；失敗記錯誤、累加次數。目前還沒有串接任何外部通道。
create or replace function public.ops_notify_pending(p_limit integer default 20) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(to_jsonb(z) order by z.sev desc, z.at), '[]'::jsonb) from (
        select e.id, e.at, e.last_at, e.site, e.kind, e.sev, e.title, e.detail, e.n, e.notify, e.nstate, e.ntries from public.ops_events e
        where e.nstate in ('pending', 'failed') and e.ntries < 8 order by e.sev desc, e.at limit least(greatest(coalesce(p_limit, 20), 1), 100)) z
$$;
create or replace function public.ops_notify_mark(p_id bigint, p_ok boolean, p_err text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
    update public.ops_events set nstate = case when p_ok then 'sent' else 'failed' end, ntries = ntries + 1, nsent_at = case when p_ok then now() else nsent_at end, nerr = case when p_ok then null else left(p_err, 300) end where id = p_id;
    return jsonb_build_object('ok', found);
end $$;

revoke execute on function public._cfg_log(), public._ops_now(text), public._ops_emg_at(), public._ops_gate(text, text), public._stall_staff(text, jsonb), public._econ_kind(text),
    public._play_note(uuid, public.runs, text, integer, jsonb), public._event(text, integer, text, jsonb, text, text, text, text), public._rule_set(text, jsonb, text, text),
    public.ops_notify_pending(integer), public.ops_notify_mark(bigint, boolean, text),
    public.ops_state(), public.gm_ops_get(), public.gm_ops_set(text, text, jsonb, text, text, jsonb), public.gm_overview(), public.gm_check(), public.gm_upkeep(boolean),
    public.gm_events(text, integer, integer), public.gm_event_set(bigint, text, text), public.gm_event_add(text, integer, text, jsonb, text, text),
    public.gm_audit(text, uuid, integer, integer), public.gm_cfg_log(text, integer, integer), public.gm_player(uuid), public.gm_stall_sink(bigint, text, boolean), public.gm_rule_set(text, jsonb, text)
    from public, anon, authenticated;
grant execute on function public.ops_state() to anon, authenticated;
grant execute on function public.gm_ops_get(), public.gm_ops_set(text, text, jsonb, text, text, jsonb), public.gm_overview(), public.gm_check(), public.gm_upkeep(boolean),
    public.gm_events(text, integer, integer), public.gm_event_set(bigint, text, text), public.gm_event_add(text, integer, text, jsonb, text, text),
    public.gm_audit(text, uuid, integer, integer), public.gm_cfg_log(text, integer, integer), public.gm_player(uuid), public.gm_stall_sink(bigint, text, boolean), public.gm_rule_set(text, jsonb, text) to authenticated;
grant execute on function public.ops_notify_pending(integer), public.ops_notify_mark(bigint, boolean, text) to service_role;


revoke execute on function public._cfg(), public._at(jsonb, integer), public._loot_pick(jsonb, integer, jsonb, jsonb), public._gear_pick(jsonb, jsonb, jsonb, jsonb, text), public._wear_ok(text, text, jsonb), public._keep_new(jsonb, jsonb), public._eq_fix(jsonb, jsonb), public._board_make(jsonb, integer, text, jsonb), public._bag_add(jsonb, text, integer, jsonb), public._bag_take(jsonb, text, integer), public._pots_max(jsonb, jsonb, jsonb),
    public._run_drop(uuid, uuid, text), public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._save_guard(jsonb, jsonb), public._inv(jsonb), public._inv_all(jsonb), public._meta_refund(jsonb),
    public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) from public, anon, authenticated;
grant execute on function public.run_start(text, integer, text), public.run_drop(uuid, text, jsonb, jsonb), public.run_settle(uuid, integer, integer, integer, integer, boolean, boolean, boolean, boolean, jsonb, jsonb, text),
    public.run_claim(integer), public.run_respin(uuid, integer, text), public.tester_supply(integer) to authenticated;

revoke execute on function public._alog(uuid, jsonb), public._econ(uuid, jsonb), public._flag(uuid, text, integer, text, jsonb), public._today(), public._frozen(uuid, integer), public._enh_spent(integer),
    public._save_track(uuid, jsonb, jsonb), public._inv_loc(jsonb), public._ju(jsonb), public._asset_baseline(), public._asset_check(), public._asset_scan(), public._asset_prune(), public._recall_match(jsonb), public._recall_comp(jsonb, integer, integer, integer),
    public._comp_items(numeric, numeric, numeric), public._recall_gate(bigint),
    public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer), public.gm_econ_snap(),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) from public, anon, authenticated;
grant execute on function public.gm_assets(uuid), public.gm_asset_log(uuid, integer), public.gm_flags(text, integer, integer), public.gm_flag_set(bigint, text, text), public.gm_scan(), public.gm_econ(integer), public.gm_econ_snap(),
    public.gm_recall_preview(jsonb, jsonb), public.gm_recall_create(text, text, jsonb, jsonb, jsonb), public.gm_recall_list(), public.gm_recall_get(bigint), public.gm_recall_freeze(bigint, boolean),
    public.gm_recall_void(bigint), public.gm_recall_exec(bigint, text), public.gm_recall_return(bigint, bigint[]) to authenticated;
commit;
