-- v1.18.3 對外封測前安全稽核的資料庫更新檔：由 tools/gen-patch-1183.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：_staff、_sec_event、_bl_owe
-- 修改（15 個函式）：account_bootstrap、save_put、run_start、_run_drop、_run_finish、_rs_now、_rs_stale、_rs_lock、bug_submit、spec_join、_bl_keep、_raid_view、raid_start、raid_end、_ops_notify_push
-- 權限：收回對外開放的內部函式、撤銷舊版訪客移植函式（T-A07）。
-- 不修改玩家的存檔、資產與帳號。可重複執行。還原：patch-1183-rollback.sql（權限收回不還原）
begin;
create or replace function public._staff() returns boolean
language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('tester', 'gm'))
$$;

-- @sec1183-begin ───────────────────────── v1.18.3 對外封測前安全稽核（2026-12-15） ─────────────────────────
-- 報告：AI自我開發/安全稽核/。這一段放這次新增的內部函式與權限修正；改到既有函式的地方直接改原本的定義。

-- 安全異常事件（內部）：kind = 'security'，同一種異常＋同一個帳號＋同一天合併成一筆（dkey），進事件中心；
--   正式站（或非測試身分）的重要異常推播到營運警報 Telegram（_ops_notify_push，6 小時合併；每小時最多 6 則，超過的留在事件中心下一輪再送）。
--   測試帳號／GM 在 Beta 的異常只進事件中心（測試玩家測漏洞不洗版）。寫入或推播失敗不影響玩家的請求；不自動封鎖、不回收（準則〈二〉：異常只記錄給 GM 判讀）。
--   p_type：raid_dmg（團本回報傷害不合理）、raid_fast（團本討伐快得不合理）、gm_deny（非 GM 呼叫營運函式）… 見報告〈安全事件〉。
create or replace function public._sec_event(p_type text, p_uid uuid, p_title text, p_detail jsonb, p_sev integer default 3) returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    rl  text := (select p.role from public.profiles p where p.id = p_uid);
    nt  text := case when ch = 'beta' and rl in ('tester', 'gm') then 'digest' else 'urgent' end;
    eid bigint;
begin
    begin
        eid := public._event('security', p_sev, left(p_title, 120),
            coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('type', p_type, 'uid', p_uid, 'ch', ch, 'role', coalesce(rl, '?'),
                'name', (select p.name from public.profiles p where p.id = p_uid)),
            'sec:' || p_type || ':' || coalesce(p_uid::text, '-') || ':' || to_char(now() at time zone 'Asia/Taipei', 'YYYYMMDD'),
            nt, case when ch = 'beta' then 'beta' else 'prod' end, 'system');
        if nt = 'urgent' then perform public._ops_notify_push(); end if;
    exception when others then null;
    end;
    return eid;
end $$;
revoke execute on function public._sec_event(text, uuid, text, jsonb, integer) from public, anon, authenticated;

-- 內部函式不對外（Supabase 的預設權限會明確授權給 anon／authenticated，只 revoke from public, anon 不夠；PostgREST 也不擋底線開頭的名稱）
revoke execute on function public._staff() from public, anon, authenticated; -- 定義在 _rs_stale 前面（_rs_lock 用到它）
revoke execute on function public._backup_save(uuid, text), public._enh_clamp(jsonb, jsonb) from public, anon, authenticated;
-- 舊版訪客移植系統（v1.0.6，schema.sql 已經沒有；正式服殘留，T-A07）：撤銷執行權限，表與紀錄保留
do $l$
begin
    if to_regprocedure('public.legacy_submit(jsonb)') is not null then revoke execute on function public.legacy_submit(jsonb) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_list(text)') is not null then revoke execute on function public.gm_legacy_list(text) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_get(bigint)') is not null then revoke execute on function public.gm_legacy_get(bigint) from public, anon, authenticated; end if;
    if to_regprocedure('public.gm_legacy_decide(bigint, boolean, text, text)') is not null then revoke execute on function public.gm_legacy_decide(bigint, boolean, text, text) from public, anon, authenticated; end if;
end $l$;
-- 存檔確定寫入前（save_put）：最後要寫入的存檔 p_new 上的破碎精華／祝福強化石比雲端 p_old 少多少（_bl_keep 放不回背包的部分），就寄多少。
-- 只在寫入的那條路徑呼叫，所以被拒收的存檔不會寄信；_save_guard 退回雲端版本時兩邊一樣多，也不會寄。
create or replace function public._bl_owe(p_uid uuid, p_new jsonb, p_old jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text;
    n0 integer;
    n1 integer;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(p_new) <> 'object' then return; end if;
    foreach k in array array['shard', 'bstone'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', '鐵匠葛倫', '代為保管的強化材料', '背包放不下的強化材料先替你保管在這裡，記得領取。', jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;
revoke execute on function public._bl_owe(uuid, jsonb, jsonb) from public, anon, authenticated;
-- 團本封包簽章（v1.18.3）：Beta 站的團本要求用戶端版本 ≥ 227（同一隊都用簽章協定）。正式站在發布時另外提高 cv.prod（release-1183.sql）
update public.game_config set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"beta":227}'::jsonb)
 where k = 'raid' and coalesce((v -> 'cv' ->> 'beta')::integer, 0) < 227;
-- 副本場次被同一個帳號的新場次取代的時間（run_start 寫入；見 run_start、_run_drop、_run_finish）
alter table public.runs add column if not exists sup timestamptz;
-- @sec1183-end

-- ── 修改的既有函式（和 schema.sql 相同）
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
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb));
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
    update public.saves set data = d, rev = s.rev + 1, updated_at = now() where user_id = uid;
    if diafix or eqfix then return jsonb_build_object('ok', true, 'rev', s.rev + 1, 'fixed', true, 'data', d); end if;
    return jsonb_build_object('ok', true, 'rev', s.rev + 1);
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
    -- v1.18.3：一個帳號同一時間只有一場在進行。開新的一場時，還沒結算的舊場次記下「被取代」的時間（runs.sup）：
    --   舊場次不能再擲掉落（_run_drop 拒絕），結算時的時間上限（金幣、擊殺）只算到被取代為止；已經擲到的戰利品照樣能結算或補領，正常玩家不受影響。
    --   原本同時開很多場、各自累積時間與掉落判定，可以把獎勵成倍放大。
    update public.runs set sup = now() where user_id = uid and settled_at is null and sup is null;
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg)) returning id into rid; -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.sup is not null then -- v1.18.3：已經被同一個帳號的新場次取代（同時開好幾場）。不擲掉落；記異常，一天 3 次以上通知營運
        perform public._flag(p_uid, 'run_sup', 2, public._today(), jsonb_build_object('run', p_run, 'src', left(p_src, 16), 'dg', r.dungeon, 'df', r.diff));
        if coalesce((select f.n from public.asset_flags f where f.user_id = p_uid and f.kind = 'run_sup' and f.dkey = public._today()), 0) >= 3 then
            perform public._sec_event('run_sup', p_uid, '同時進行多場副本並要求掉落', jsonb_build_object('msg', '已被新場次取代的副本仍在要求掉落（同一帳號同時開多場）；掉落已拒絕', 'dg', r.dungeon, 'df', r.diff), 3);
        end if;
        return jsonb_build_object('ok', false, 'reason', 'sup');
    end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    dg := public._gear_g2(dg, c); -- v1.13.0 裝備池擴充：新版用戶端（版本 ≥ gn.cv）的場次用新規則的掉落池 g2；舊版用戶端照舊（品質機率、判定次數都不變）
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(dg -> 'pe', c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(dg -> 'pk', c -> 'pk', c -> 'pq') else coalesce(dg -> 'pl', c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）；第三章起副本可以有自己的表（dg.pe／pk／pl）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播（v1.4.1）：藍色以上的裝備掉落（討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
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

create or replace function public._rs_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select jsonb_build_object('gen', r.id, 'min_v', (select coalesce(max(x.min_v), 0) from public.restarts x
                where x.ch = p_ch and x.cancelled_at is null and x.at <= now())) from public.restarts r
        where r.ch = p_ch and r.cancelled_at is null and r.at <= now() order by r.at desc, r.id desc limit 1),
        jsonb_build_object('gen', 0, 'min_v', 0))
$$;

create or replace function public._rs_stale() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
    c jsonb := public._client();
    g jsonb := public._rs_now(c ->> 'ch');
begin
    -- v1.18.3：Beta 站只給測試帳號與 GM。一般玩家送 beta 標頭時，正式站的最低版本照樣要遵守（不能用 Beta 標頭讓舊版用戶端繼續玩）
    if c ->> 'ch' = 'beta' and not public._staff() and (c ->> 'v')::integer < (public._rs_now('prod') ->> 'min_v')::integer then return true; end if;
    return (c ->> 'gen')::bigint < (g ->> 'gen')::bigint or (c ->> 'v')::integer < (g ->> 'min_v')::integer;
end $$;

create or replace function public._rs_lock() returns bigint
language sql stable security definer set search_path = '' as $$
    select floor(extract(epoch from min(r.at)) * 1000)::bigint from public.restarts r
    where (r.ch = public._client() ->> 'ch' or (r.ch = 'prod' and not public._staff())) and r.cancelled_at is null and r.at > now() -- v1.18.3：一般玩家送 beta 標頭也照正式站的停止入場
      and r.at <= now() + make_interval(secs => coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720)::double precision)
$$;

create or replace function public.bug_submit(p_title text, p_body text, p_info jsonb, p_shots jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    p     public.profiles;
    t     text := btrim(regexp_replace(coalesce(p_title, ''), '\s+', ' ', 'g'));
    b     text := btrim(coalesce(p_body, ''));
    inf   jsonb := '{}'::jsonb;
    k     text;
    sh    jsonb;
    i     integer := 0;
    raw   bytea;
    rid   bigint;
    shfull boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p.name is null then return jsonb_build_object('ok', false, 'reason', 'noname'); end if; -- v1.18.3：照註解的規則，要先有角色名稱（所有登入方式都一樣）
    if char_length(t) not between 2 and 40 then return jsonb_build_object('ok', false, 'reason', 'title'); end if;
    if char_length(b) not between 5 and 1000 then return jsonb_build_object('ok', false, 'reason', 'body'); end if;
    if p_shots is not null and (jsonb_typeof(p_shots) <> 'array' or jsonb_array_length(p_shots) > 2) then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
    perform pg_advisory_xact_lock(hashtextextended('bug:' || uid::text, 0)); -- 同一個帳號同時送兩筆時排隊，計數才準
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.created_at > now() - interval '24 hours') >= 3 then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if (select count(*) from public.bug_reports r where r.user_id = uid and r.state = 'open') >= 5 then return jsonb_build_object('ok', false, 'reason', 'open'); end if;
    if exists (select 1 from public.bug_reports r where r.user_id = uid and lower(r.title) = lower(t) and r.created_at > now() - interval '7 days') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    if jsonb_typeof(p_info) = 'object' then
        foreach k in array array['v', 'cls', 'scene', 'dev'] loop
            if jsonb_typeof(p_info -> k) = 'string' then inf := inf || jsonb_build_object(k, left(p_info ->> k, 80)); end if;
        end loop;
    end if;
    -- 先檢查每一張截圖，全部合格才寫入
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        if jsonb_typeof(sh) <> 'object' or coalesce(sh ->> 'mime', '') not in ('image/webp', 'image/jpeg', 'image/png') or jsonb_typeof(sh -> 'data') <> 'string' then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
        begin raw := decode(sh ->> 'data', 'base64'); exception when others then return jsonb_build_object('ok', false, 'reason', 'shot'); end;
        if octet_length(raw) < 100 or octet_length(raw) > 307200 then return jsonb_build_object('ok', false, 'reason', 'shot'); end if;
        -- 檔頭要和格式相符（擋掉改副檔名的其他檔案）
        if not ((sh ->> 'mime' = 'image/jpeg' and substring(raw from 1 for 3) = '\xffd8ff'::bytea)
             or (sh ->> 'mime' = 'image/png' and substring(raw from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
             or (sh ->> 'mime' = 'image/webp' and substring(raw from 1 for 4) = '\x52494646'::bytea and substring(raw from 9 for 4) = '\x57454250'::bytea)) then
            return jsonb_build_object('ok', false, 'reason', 'shot');
        end if;
    end loop;
    -- v1.18.3：全服 24 小時內的截圖總量上限 50 MB（資料庫容量有限；大量建立帳號灌截圖會讓整個資料庫變成唯讀）。
    --   超過時文字回報照收、截圖不存，並通知營運（安全事件）。
    shfull := p_shots is not null and jsonb_array_length(p_shots) > 0 and coalesce((select sum(x.bytes) from public.bug_shots x join public.bug_reports r on r.id = x.report_id
        where r.created_at > now() - interval '24 hours'), 0) > 52428800;
    if shfull then
        perform public._sec_event('bug_flood', null, '問題回報截圖量異常', jsonb_build_object('msg', '24 小時內的回報截圖超過 50 MB，之後的截圖暫不保存（文字照收）'), 2);
        p_shots := '[]'::jsonb;
    end if;
    insert into public.bug_reports (user_id, name, title, body, info, shots)
        values (uid, p.name, t, b, inf, coalesce(jsonb_array_length(p_shots), 0)) returning id into rid;
    for sh in select t2.x from jsonb_array_elements(coalesce(p_shots, '[]'::jsonb)) t2(x) loop
        insert into public.bug_shots (report_id, idx, mime, data, bytes) values (rid, i, sh ->> 'mime', sh ->> 'data', octet_length(decode(sh ->> 'data', 'base64')));
        i := i + 1;
    end loop;
    return jsonb_build_object('ok', true, 'id', rid);
end $$;

create or replace function public.spec_join(p_run uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    nm  text;
    vu  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    select * into r from public.runs where id = p_run;
    if not found or r.settled_at is not null or r.started_at < now() - interval '40 minutes' then return jsonb_build_object('ok', false, 'reason', 'end'); end if;
    if r.user_id = uid then return jsonb_build_object('ok', false, 'reason', 'self'); end if;
    if exists (select 1 from public.saves s where s.user_id = r.user_id and jsonb_typeof(s.data -> 'set') = 'object' and s.data -> 'set' -> 'spec' = 'false'::jsonb) then
        return jsonb_build_object('ok', false, 'reason', 'off');
    end if;
    nm := left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = uid), '勇者'), 20);
    -- v1.18.3：觀眾身分 u 不再是帳號編號（觀眾的報到每 2 秒發在公開頻道上，任何人都收得到）：改成這一場專用的代號（同一場同一人固定、不同場不同，推不回帳號）。格式一樣是 36 字
    vu := (md5(public._spec_rs(p_run) || ':viewer:' || uid::text))::uuid::text;
    return jsonb_build_object('ok', true, 'u', vu, 'n', nm, 'k', encode(sha256(convert_to(public._spec_rs(p_run) || '|' || vu || '|' || nm, 'UTF8')), 'hex'));
end $$;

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
    foreach k in array array['shard', 'bstone'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(d) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        r := public._bag_add(d, k, n0 - n1, coalesce(c, '{}'::jsonb) || jsonb_build_object('stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, case k when 'shard' then 999 else 99 end)));
        d := r -> 'd'; fixed := true;
    end loop;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

create or replace function public._raid_view(p_room uuid, p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'boss', r.boss, 'code', r.code, 'pub', r.pub, 'auto', r.auto, 'state', r.state, 'result', r.result,
        'key', case when r.state = 'run' then r.key end, -- v1.18.3：頻道金鑰只在開戰後給（開戰時重新產生，大廳階段離開或被踢的人拿不到）
        'lead', r.leader = p_uid, 'el', case when r.started_at is not null then round(extract(epoch from (clock_timestamp() - r.started_at))::numeric, 2) end,
        'idle', round(extract(epoch from (clock_timestamp() - (select max(m.joined_at) from public.raid_members m where m.room = r.id and m.live)))::numeric, 1),
        'me', (select m.slot from public.raid_members m where m.room = r.id and m.user_id = p_uid),
        'mem', coalesce((select jsonb_agg(jsonb_build_object('s', m.slot, 'n', m.name, 'c', m.cls, 'r', m.ready, 'l', m.user_id = r.leader, 'me', m.user_id = p_uid, 'on', m.live) order by m.slot)
            from public.raid_members m where m.room = r.id and (m.live or (r.state <> 'open' and m.left_at is null))), '[]'::jsonb))
    from public.raid_rooms r where r.id = p_room
$$;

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
    select count(*) into cnt from public.raid_members x where x.room = rid and x.live;
    if cnt < coalesce((c -> 'boss' -> r.boss ->> 'min')::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'few'); end if;
    for m in select x.user_id, x.name, x.ready from public.raid_members x where x.room = rid and x.live order by x.slot loop
        if not m.ready then return jsonb_build_object('ok', false, 'reason', 'unready', 'who', m.name); end if;
        if not public._raid_need(m.user_id, r.boss) then return jsonb_build_object('ok', false, 'reason', 'need', 'who', m.name); end if;
        why := public._raid_can(m.user_id);
        if why is not null then return jsonb_build_object('ok', false, 'reason', why, 'who', m.name); end if;
    end loop;
    -- v1.18.3：開戰時換一把新的頻道金鑰（戰鬥封包的簽章用）。只有開戰當下的隊員拿得到；之前在大廳離開或被踢的人手上的舊金鑰無效
    update public.raid_rooms set state = 'run', started_at = now(), touched_at = now(), n = cnt,
        key = encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex') where id = rid;
    delete from public.raid_invites where room = rid;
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
    nr   integer; wins integer; fails integer; okv integer;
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
    select count(*) filter (where x.left_at is null), count(*) filter (where x.vote = 'win'), count(*) filter (where x.vote = 'fail') into nr, wins, fails from public.raid_members x where x.room = p_room and (x.left_at is null or x.vote is not null);
    if r.result is null then
        if wins > 0 and r.first_win is null then r.first_win := now(); update public.raid_rooms set first_win = now() where id = p_room; end if;
        if wins * 2 > nr or (wins > fails and r.first_win < now() - interval '10 seconds') then
            r.result := 'win';
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 2, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if; -- v1.18.3：1 → 2
            -- v1.18.3：通關快得不合理（低於 log.fast 秒，預設 150；伺服器經過的秒數）→ 安全事件（事件中心＋營運警報；只記錄，不影響這一場的判定與獎勵）
            if el < coalesce((c -> 'log' ->> 'fast')::numeric, 150) then
                perform public._sec_event('raid_fast', uid, '團本通關快得不合理', jsonb_build_object('msg', '團本 ' || r.boss || ' 開戰 ' || round(el) || ' 秒就判定通關（' || wins || '/' || nr || ' 人回報通關）', 'room', p_room, 'boss', r.boss, 'el', round(el), 'wins', wins, 'n', nr), 2);
            end if;
        elsif fails * 2 >= nr or el > coalesce((b ->> 'limit')::numeric, 480) + coalesce((b ->> 'grace')::numeric, 60) then r.result := 'fail';
        end if;
        if r.result is not null then update public.raid_rooms set result = r.result, state = 'done', ended_at = now() where id = p_room; end if;
    end if;
    if r.result is null then return jsonb_build_object('ok', true, 'wait', true); end if;
    if r.result = 'fail' then
        res := jsonb_build_object('win', false);
        update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
        return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
    end if;
    -- 通關：有沒有實際參與（回報通關的隊員裡，過半數看到這個人有參與；自己那一票也算）
    select count(*) filter (where x.act @> to_jsonb(m.slot::integer)) into okv from public.raid_members x where x.room = p_room and x.vote = 'win';
    if okv * 2 <= wins and wins > 0 then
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
        if w.paid >= ex then
            res := jsonb_build_object('win', true, 'quota', true, 'items', '[]'::jsonb);
            update public.raid_members set res = res, live = false where room = p_room and user_id = uid;
            return res || jsonb_build_object('ok', true, 'week', public._raid_week(uid));
        end if;
        cost := (c -> 'price' ->> w.paid)::numeric;
        if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        bal := public._raid_dia(uid);
        if bal < cost then -- 開戰後把鑽石花掉了：這一場沒有獎勵、不扣次數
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
    insert into public.audit_log (actor, action, target, detail) values (uid, 'raid_end', uid, jsonb_build_object('room', p_room, 'boss', r.boss, 'env', env0, 'item', it, 'q', q, 'bag', bag, 'cost', cost, 'cur', cur, 'el', round(el), 't', p_t, 'n', r.n));
    perform public._econ(uid, jsonb_build_object('raid|' || r.boss, 1) || case when cur is not null then jsonb_build_object(cur || '_out:raid', cost) else '{}'::jsonb end
        || case when it is not null and env0 = 'prod' then jsonb_build_object('gear:q' || q || ':0|raid:' || r.boss, 1) else '{}'::jsonb end
        || case when env0 = 'prod' then bec else '{}'::jsonb end);
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'week', public._raid_week(uid));
end $$;

create or replace function public._ops_notify_push() returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    e   record;
    msg text;
    req bigint;
    n   integer := 0;
    tw  text;
    sq  integer;
begin
    if to_regclass('net._http_response') is not null then
        execute $q$
            update public.ops_events x set nstate = 'failed',
                   nerr = left(coalesce('HTTP ' || r.status_code, '') || coalesce(' ' || r.error_msg, '') || case when r.timed_out then ' timeout' else '' end, 200)
              from net._http_response r
             where x.nstate = 'sent' and x.nreq = r.id and (r.status_code is null or r.status_code not between 200 and 299)
        $q$;
    end if;
    if public._ops_tg() is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then return 0; end if;
    -- v1.18.3：安全異常（kind = 'security'，_sec_event）也推播；只推 urgent，每小時最多 6 則（大量帳號同時觸發時不洗版，其餘留在事件中心，下一輪再送）
    sq := greatest(6 - (select count(*) from public.ops_events x where x.kind = 'security' and x.nsent_at > now() - interval '1 hour')::integer, 0);
    for e in select x.id, x.kind, x.dkey, x.title, x.detail, x.n, x.last_at, x.state from public.ops_events x
             where ((x.kind = 'backup' and x.notify <> 'none') or (x.kind = 'security' and x.notify = 'urgent')) and x.state <> 'closed'
               and (x.nstate = 'pending' or (x.nstate = 'failed' and x.ntries < 8)) order by x.id limit 5 loop
        tw := to_char(e.last_at at time zone 'Asia/Taipei', 'MM-DD HH24:MI');
        if e.kind = 'security' then
            if sq <= 0 then continue; end if;
            sq := sq - 1;
            msg := '🚨 OLDLAND 安全警示：' || e.title
                || E'\n時間：' || tw || '（台灣）'
                || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次（同一帳號同一天合併）' else '' end
                || coalesce(E'\n玩家：' || (e.detail ->> 'name'), '') || coalesce('（' || left(e.detail ->> 'uid', 8) || '）', '')
                || coalesce(E'\n站別：' || (e.detail ->> 'ch'), '')
                || coalesce(E'\n摘要：' || left(e.detail ->> 'msg', 300), '')
                || E'\n處理：營運管理 → 事件中心（安全）。只是異常紀錄，不代表已確認作弊；處分由經營者決定。';
            req := public._ops_tg_send(msg);
            update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
            n := n + 1;
            continue;
        end if;
        msg := case when e.dkey like 'backup:ok:%' then '🟢 ' when e.dkey = 'backup:stale' then '🟠 ' else '🔴 ' end || 'OLDLAND ' || e.title
            || E'\n時間：' || tw || '（台灣）'
            || case when e.n > 1 then E'\n累計：第 ' || e.n || ' 次' else '' end
            || coalesce(E'\n步驟：' || (e.detail ->> 'step'), '')
            || coalesce(E'\n原因：' || left(e.detail ->> 'err', 300), '')
            || case when e.dkey = 'backup:stale' then E'\n最後一次成功：' || coalesce(to_char((e.detail ->> 'last_ok')::timestamptz at time zone 'Asia/Taipei', 'MM-DD HH24:MI') || '（台灣）', '沒有紀錄') else '' end
            || case when e.dkey like 'backup:ok:%' then E'\n已自動結案：' || coalesce((select string_agg(case v when 'backup:fail' then '備份失敗' when 'backup:verify' then '完整性驗證失敗' else '逾時' end, '、')
                                                                          from jsonb_array_elements_text(e.detail -> 'resolved') v), '')
                    else E'\n處理：營運管理 → 事件中心；VPS 紀錄 /var/log/oldland-backup.log' end;
        req := public._ops_tg_send(msg);
        update public.ops_events set nstate = 'sent', ntries = ntries + 1, nsent_at = now(), nerr = null, nreq = req where id = e.id;
        n := n + 1;
    end loop;
    return n;
end $$;
commit;
notify pgrst, 'reload schema';
