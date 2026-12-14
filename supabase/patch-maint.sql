-- v1.18.2 停機維護與緊急營運控制的資料庫更新檔：由 tools/gen-patch-maint.mjs 從 supabase/schema.sql 產生，不要手改。
-- 新增：restarts 的 maint_eta／ended_at／ended_by／end_why 欄位（停機維護＝帶預計恢復時間的重啟）、gm_maint_set（延長）、gm_maint_end（結束）、
--   內部函式 _maint_now／_maint_row／_ops_hold／_ops_shift／_ops_off；gm_restart_set 多一個參數 p_maint（停機維護的時長）。
-- 修改（32 個函式）：save_put、rename_with_item、submit_clear、run_drop、run_settle、run_claim、run_respin、tester_supply、use_jobbook、use_jobreset、_mail_expire、wh_move、restart_state、gm_restart_set、gm_restart_list、_stall_sweep、_ops_now、_ops_gate、gm_ops_get、gm_ops_set、quest_claim、soul_summon、soul_fuse、tf_buy、tf_kit、bless_kit、_raid_gate、raid_end、voice_status、voice_token、chat_key、chat_who
--   受管制的操作都帶功能名稱（可以個別暫停：團本、招魂、倉庫、轉職、語音、聊天）；停機維護中一般玩家被伺服器擋下、GM 可以驗證、存檔與結算照常；
--   被擋住的期間寄存信與攤位不逾期，恢復時補回時間；暫停語音或緊急維護時關閉語音房間。
-- 不修改玩家的存檔、資產、帳號，也不改 game_config（營運狀態、經濟與戰鬥設定都不動）。可重複執行。還原：patch-maint-rollback.sql
begin;
-- @maint-ddl-begin
-- v1.18.2 停機維護：排定的重啟可以是「停機維護」——倒數歸零時照常重新載入（世代＋1），之後一直維護中，直到 GM 結束維護。
--   maint_eta：預計恢復時間（給玩家看；時間到了不會自動結束，由 GM 驗證後結束或延長）。null = 一般重啟。
--   ended_at／ended_by／end_why：GM 結束維護的時間、操作者與說明。維護中 = maint_eta 有值、時間已到、沒有結束也沒有取消。
alter table public.restarts add column if not exists maint_eta timestamptz;
alter table public.restarts add column if not exists ended_at timestamptz;
alter table public.restarts add column if not exists ended_by uuid;
alter table public.restarts add column if not exists end_why text;
create index if not exists restarts_maint on public.restarts (ch, at) where maint_eta is not null and cancelled_at is null and ended_at is null;
drop function if exists public.gm_restart_set(text, integer, text, text, integer, integer); -- v1.18.2：多了 p_maint（舊的 6 個參數呼叫照樣對應到新函式）
-- @maint-ddl-end

-- @maint-begin
-- ── 停機維護（v1.18.2）
-- 進行中的停機維護：p_ch = 這個請求的頻道。正式站的維護套用到所有請求（共用資料庫，站別標頭可以偽造）；Beta 的維護只另外加在 Beta 的請求上。
--   回傳 { id, site, since, eta, reason, msg }（時間是毫秒）或 null
create or replace function public._maint_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'site', r.ch, 'since', floor(extract(epoch from r.at) * 1000)::bigint, 'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint,
        'reason', r.reason, 'msg', r.msg)
    from public.restarts r
    where r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null and r.at <= now() and (r.ch = 'prod' or (r.ch = 'beta' and p_ch = 'beta'))
    order by (r.ch = 'prod') desc, r.at desc limit 1
$$;

-- 這項功能（mail 信件領取／market 市場）在這一站從什麼時候開始被擋住（全服緊急維護、停機維護、局部暫停取最早的）；沒有被擋 = null。
--   用途：被擋住的期間，戰利品寄存信不逾期、攤位不到期（_mail_expire、_stall_sweep 不處理這之後才到期的）；恢復時由 _ops_shift 把這段時間補回去。
--   p_env = 'prod'：只看正式站的狀態（信件不分站：Beta 的停機不影響正式站的玩家領信）；'beta'：正式站或 Beta 的狀態都算（Beta 的攤位）。
create or replace function public._ops_hold(p_feat text, p_env text) returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare
    o jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
    s text;
    h timestamptz;
    t timestamptz;
begin
    foreach s in array case when p_env = 'beta' then array['prod', 'beta'] else array['prod'] end loop
        if coalesce(o -> s ->> 'mode', '') = 'emergency' then t := coalesce((o -> s ->> 'since')::timestamptz, now()); h := least(coalesce(h, t), t); end if;
        if jsonb_typeof(o -> s -> 'pause') = 'array' and (o -> s -> 'pause') ? p_feat then t := coalesce((o -> s -> 'pause_at' ->> p_feat)::timestamptz, now()); h := least(coalesce(h, t), t); end if;
        select min(r.at) into t from public.restarts r where r.ch = s and r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null and r.at <= now();
        if t is not null then h := least(coalesce(h, t), t); end if;
    end loop;
    return h;
end $$;

-- 恢復時補回被擋住的時間（不補發任何東西）：p_site 的 p_what（mail：戰利品寄存信的領取期限；market：攤位的營業時間）在 p_from 之後還沒到期的，延長 now() - p_from。
--   信件不分站：只有正式站（套用到所有人）的恢復才延長；攤位依站別（正式站的停機也擋了 Beta 的市集）。回傳 { mail: 封數, market: 攤數, secs }
create or replace function public._ops_shift(p_site text, p_from timestamptz, p_what text[]) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    d  interval := now() - p_from;
    nm integer := 0;
    ns integer := 0;
begin
    if p_from is null or d <= interval '0' then return jsonb_build_object('mail', 0, 'market', 0, 'secs', 0); end if;
    if 'mail' = any(p_what) and p_site = 'prod' and public._ops_hold('mail', 'prod') is null then -- 還有其他原因擋著領信（例如緊急維護中結束了停機維護）：等最後一個解除時再補
        update public.mails m set expires_at = m.expires_at + (now() - greatest(p_from, m.created_at)) -- 停機中才寄出的（例如維護開始時的中斷結算）只補寄出之後被擋住的時間
            where m.expires_at is not null and m.expires_at > p_from and m.claimed_at is null and m.expired_at is null and m.deleted_at is null;
        get diagnostics nm = row_count;
    end if;
    if 'market' = any(p_what) and public._ops_hold('market', case when p_site = 'beta' then 'beta' else 'prod' end) is null then
        update public.stalls t set expires_at = t.expires_at + d
            where t.closed_at is null and t.expires_at > p_from and (p_site = 'prod' or t.env = 'beta')
              and (p_site = 'beta' or public._ops_hold('market', t.env) is null);
        get diagnostics ns = row_count;
    end if;
    return jsonb_build_object('mail', nm, 'market', ns, 'secs', floor(extract(epoch from d))::integer);
end $$;

-- 這一站的停機維護（GM 介面用）：進行中的，或還沒開始的下一次。回傳 { id, ch, st: wait | maint, at, eta, reason, msg, min_v, lock, by } 或 null
create or replace function public._maint_row(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'ch', r.ch, 'st', case when r.at > now() then 'wait' else 'maint' end,
        'at', floor(extract(epoch from r.at) * 1000)::bigint, 'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint, 'set', floor(extract(epoch from r.created_at) * 1000)::bigint,
        'reason', r.reason, 'msg', r.msg, 'min_v', r.min_v, 'lock', r.lock_s, 'by', coalesce(p.name, 'GM'))
    from public.restarts r left join public.profiles p on p.id = r.created_by
    where r.ch = p_ch and r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null
    order by (r.at <= now()) desc, r.at limit 1
$$;

-- GM：延長或縮短停機維護（改預計恢復時間，可以同時改給玩家的說明）。p_eta = 從現在起幾分鐘後恢復（1～2880）；還沒開始的維護不能早於開始時間。
--   p_msg = null 不改說明。回傳 { ok, eta } 或 { ok: false, reason: bad | gone }
create or replace function public.gm_maint_set(p_id bigint, p_eta integer, p_msg text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.restarts;
    e   timestamptz;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_eta is null or p_eta < 1 or p_eta > 2880 or char_length(coalesce(p_msg, '')) > 500 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select * into r from public.restarts x where x.id = p_id and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    e := now() + make_interval(mins => p_eta);
    if e <= r.at then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    update public.restarts x set maint_eta = e, msg = coalesce(btrim(p_msg), x.msg) where x.id = r.id;
    insert into public.audit_log (actor, action, detail) values (uid, 'maint_eta', jsonb_build_object('id', r.id, 'ch', r.ch, 'from', r.maint_eta, 'to', e, 'msg', p_msg));
    perform public._event('maint', 3, '停機維護時間調整（' || case r.ch when 'prod' then '正式站' else 'Beta' end || '）：' || r.reason,
        jsonb_build_object('id', r.id, 'ch', r.ch, 'from', r.maint_eta, 'to', e, 'msg', p_msg), null, 'digest', r.ch, 'gm');
    return jsonb_build_object('ok', true, 'eta', floor(extract(epoch from e) * 1000)::bigint);
end $$;

-- GM：結束停機維護（提前結束也是這個）。p_reason = 說明（2～200 字，例如「驗證完成」）；p_min_v = 結束後要求的最低用戶端版本（0 = 不變；只能提高）。
--   結束後一般玩家立即可以進行遊戲；維護期間被擋住的時間補回戰利品寄存信的領取期限與攤位營業時間（_ops_shift）。
--   還沒開始的維護請用 gm_restart_cancel 取消。回傳 { ok, shift } 或 { ok: false, reason: bad | gone | wait }
create or replace function public.gm_maint_end(p_id bigint, p_reason text, p_min_v integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    r   public.restarts;
    g   bigint;
    sh  jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 or coalesce(p_min_v, 0) < 0 or coalesce(p_min_v, 0) > 999999 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    perform pg_advisory_xact_lock(7742001); -- 和營運狀態切換同一把鎖：進行中的請求做完才結束，之後的請求都看到新的狀態
    select * into r from public.restarts x where x.id = p_id and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
    if r.at > now() then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    update public.restarts x set ended_at = now(), ended_by = uid, end_why = btrim(p_reason) where x.id = r.id;
    if coalesce(p_min_v, 0) > 0 then -- 要求新版本：寫在這個頻道目前的世代（最後一筆已執行的重啟）上
        g := (public._rs_now(r.ch) ->> 'gen')::bigint;
        update public.restarts x set min_v = greatest(x.min_v, p_min_v) where x.id = g;
    end if;
    sh := public._ops_shift(r.ch, r.at, array['mail', 'market']);
    insert into public.audit_log (actor, action, detail) values (uid, 'maint_end', jsonb_build_object('id', r.id, 'ch', r.ch, 'since', r.at, 'eta', r.maint_eta, 'reason', btrim(p_reason), 'min_v', p_min_v, 'shift', sh));
    perform public._event('resume', 2, '停機維護結束（' || case r.ch when 'prod' then '正式站' else 'Beta' end || '）：' || r.reason,
        jsonb_build_object('id', r.id, 'ch', r.ch, 'since', r.at, 'eta', r.maint_eta, 'reason', btrim(p_reason), 'min_v', p_min_v, 'shift', sh,
            'open_runs', (select count(*) from public.runs x where x.settled_at is null and x.started_at > now() - interval '2 hours')), null, 'digest', r.ch, 'gm');
    return jsonb_build_object('ok', true, 'shift', sh);
end $$;
revoke execute on function public._maint_now(text), public._ops_hold(text, text), public._ops_shift(text, timestamptz, text[]), public._maint_row(text),
    public.gm_maint_set(bigint, integer, text), public.gm_maint_end(bigint, text, integer) from public, anon, authenticated;
grant execute on function public.gm_maint_set(bigint, integer, text), public.gm_maint_end(bigint, text, integer) to authenticated;
-- @maint-end

-- ── 新增或修改的函式（和 schema.sql 相同）
create or replace function public._ops_off(p_feat text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare o jsonb := public._ops_now(null);
begin
    return coalesce((o ->> 'emg')::boolean, false) or (jsonb_typeof(o -> 'maint') = 'object' and not public.is_gm()) or (p_feat is not null and (o -> 'pause') ? p_feat);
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
    if public._ops_gate('rename', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    if public._ops_gate('settle', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.18.1：有「命危・死騎降臨」資格的場次（新手的第一次普通通關，runs.ng > 0）不進通關秒數紀錄（見 @ng 段落）
    if coalesce((select x.ng from public.runs x where x.user_id = uid and x.dungeon = p_dungeon and x.diff = p_diff and x.started_at > now() - make_interval(secs => p_secs + 900) order by x.started_at desc limit 1), 0) > 0 then -- 這個副本・難度最近的一場
        return jsonb_build_object('ok', true, 'ng', true);
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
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
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
    if exists (select 1 from public.runs where id = p_run and user_id = uid and is_test) then return jsonb_build_object('ok', false, 'reason', 'void'); end if; -- GM 的變身測試場次：不擲掉落（見「變身・絕境覺醒」）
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
    -- GM 傳奇事件：這一場有等待觸發的事件時順便帶一個記號（沒收到中繼提示的用戶端靠它；不增加請求）
    if jsonb_typeof(res) = 'object' and exists (select 1 from public.legend_events e where e.run = p_run and e.user_id = uid and e.status = 'pending') then res := res || jsonb_build_object('lg', true); end if;
    return res;
end $$;

create or replace function public.run_settle(p_run uuid, p_rev integer, p_t integer, p_gold integer, p_kills integer, p_won boolean, p_hp50 boolean, p_king boolean, p_first boolean, p_pots jsonb default null, p_pgot jsonb default null, p_end text default null, p_sg jsonb default null) returns jsonb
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
    if public._ops_gate('settle', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不結算（場次保留，恢復營運後照下面的規則結算）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.settled_at is not null then
        perform public._flag(uid, 'dup_settle', 1, public._today(), jsonb_build_object('run', p_run)); -- 資產監控（v1.0.5）：同一場重複要求結算（多半是網路重送；已擋下）
        return jsonb_build_object('ok', false, 'reason', 'done');
    end if;
    if r.is_test then -- GM 的變身測試場次：直接結案，不發戰利品、金幣、經驗，不記遊玩摘要（見「變身・絕境覺醒」）
        update public.runs set settled_at = now(), outcome = 'void' where id = p_run;
        return jsonb_build_object('ok', false, 'reason', 'void');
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
    perform public._run_obs(uid, p_run, p_sg, res -> 'sum'); -- v1.11.0 營運觀察：逐場摘要（寫入失敗不影響結算）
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
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 全服緊急維護中不補領（場次保留）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for r in select * from public.runs where user_id = uid and settled_at is null order by started_at loop
        if r.is_test or jsonb_array_length(r.loot) = 0 and r.stones = 0 and r.lords = 0 and r.elites = 0 and r.kings = 0 and r.pots is null and r.pgot is null then
            update public.runs set settled_at = now(), outcome = coalesce(outcome, 'void') where id = r.id; -- 沒有任何紀錄就結束的場次（開場就斷線）
        else
            res := public._run_finish(r.id, d, 0, 0, r.lords >= 1, true, 0, null, null);
            perform public._play_note(uid, r, 'claim', 0, res -> 'sum'); -- 補領：一般怪的擊殺數不明，只算精英／王／終局王與通關；途中回報過的藥水消耗（runs.pots）與撿到的藥水（runs.pgot）照算
            perform public._run_obs(uid, r.id, null, res -> 'sum');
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
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    if public._ops_gate('job', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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
    if not public._job_can(d, p_cls, c) then return jsonb_build_object('ok', false, 'reason', 'cls'); end if; -- 進階職業：要有資格
    if (public._job_lvxp(d -> 'job' -> p_cls, public._job_j(j, p_cls)) ->> 'lv')::integer >= coalesce((public._job_j(j, p_cls) ->> 'max')::integer, 50) then return jsonb_build_object('ok', false, 'reason', 'max'); end if;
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
    if public._ops_gate('job', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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

create or replace function public._mail_expire(p_uid uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare
    m public.mails;
    n integer := 0;
    c jsonb;
    h timestamptz := public._ops_hold('mail', 'prod'); -- v1.18.2：信件領取被擋住（緊急維護、停機維護、暫停領信）的期間，之後才到期的先不清（恢復時補回時間）
begin
    for m in select * from public.mails where (p_uid is null or user_id = p_uid) and expires_at is not null and expires_at <= now() and (h is null or expires_at <= h)
             and claimed_at is null and expired_at is null and deleted_at is null order by id for update skip locked loop
        if c is null then c := public._cfg(); end if;
        update public.mails set lost = items, items = '[]'::jsonb, expired_at = now() where id = m.id;
        perform public._alog(m.user_id, coalesce((select jsonb_agg(jsonb_build_object('ev', 'expire', 'k', t.x ->> 'k', 'u', t.x -> 'u', 'ref', jsonb_build_object('mail', m.id))) from jsonb_array_elements(m.items) t(x)
            where (c -> 'items' -> (t.x ->> 'k')) ? 'sell'), '[]'::jsonb));
        insert into public.audit_log (actor, action, target, detail) values (m.user_id, 'mail_expire', m.user_id, jsonb_build_object('mail', m.id, 'items', m.items, 'exp', m.expires_at));
        perform public._econ(m.user_id, jsonb_build_object('mail_expire', 1));
        n := n + 1;
    end loop;
    return n;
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
    if public._ops_gate('wh', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 營運狀態：全服緊急維護或這項功能暫停中（見「營運管理中心」）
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

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen', 'min_v', g -> 'min_v',
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;

create or replace function public.gm_restart_set(p_ch text, p_minutes integer, p_reason text, p_msg text, p_min_v integer default 0, p_lock integer default null, p_maint integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    rs  text := btrim(coalesce(p_reason, ''));
    ms  text := btrim(coalesce(p_msg, ''));
    mv  integer := greatest(coalesce(p_min_v, 0), 0);
    lk  integer := coalesce(p_lock, least(5, p_minutes)); -- 沒給 = 5 分鐘（倒數比 5 分鐘短就是整段倒數）
    t   timestamptz;
    eta timestamptz;
    rid bigint;
    old bigint[];
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_ch is null or p_ch not in ('prod', 'beta') or p_minutes is null or p_minutes < (case when p_maint is null then 1 else 0 end) or p_minutes > 1440
       or rs = '' or char_length(rs) > 80 or char_length(ms) > 500 or mv > 999999 or lk < 0 or lk > p_minutes
       or (p_maint is not null and (p_maint < 5 or p_maint > 2880)) then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select v into cfg from public.game_config where k = 'restart' for update; -- 排程一次一個：同時按下的兩個 GM 依序處理
    if p_ch = 'prod' and not coalesce((cfg ->> 'prod')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'prod_off'); end if;
    if p_maint is not null and exists (select 1 from public.restarts x where x.ch = p_ch and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null and x.at <= now()) then
        return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
    with x as (update public.restarts set cancelled_at = now(), cancelled_by = uid, cancel_why = 'replaced'
        where ch = p_ch and cancelled_at is null and at > now() returning id)
    select array_agg(id) into old from x;
    t := now() + make_interval(mins => p_minutes);
    if p_maint is not null then eta := t + make_interval(mins => p_maint); end if;
    insert into public.restarts (ch, at, reason, msg, min_v, lock_s, created_by, maint_eta) values (p_ch, t, rs, ms, mv, lk * 60, uid, eta) returning id into rid;
    insert into public.audit_log (actor, action, detail) values (uid, case when eta is null then 'restart_set' else 'maint_set' end,
        jsonb_build_object('id', rid, 'ch', p_ch, 'minutes', p_minutes, 'lock_min', lk, 'at', t, 'reason', rs, 'msg', ms, 'min_v', mv, 'eta', eta, 'replaced', coalesce(to_jsonb(old), '[]'::jsonb)));
    if eta is not null then
        perform public._event('maint', 3, '停機維護排定（' || case p_ch when 'prod' then '正式站' else 'Beta' end || '）：' || rs,
            jsonb_build_object('id', rid, 'ch', p_ch, 'at', t, 'eta', eta, 'lock_min', lk, 'min_v', mv, 'msg', ms), null, 'digest', p_ch, 'gm');
    end if;
    return jsonb_build_object('ok', true, 'id', rid, 'at', floor(extract(epoch from t) * 1000)::bigint, 'lock', lk * 60, 'eta', floor(extract(epoch from eta) * 1000)::bigint);
end $$;

create or replace function public.gm_restart_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare cfg jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    select v into cfg from public.game_config where k = 'restart';
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
        'lock', coalesce((cfg ->> 'lock')::integer, 720), 'prod', coalesce((cfg ->> 'prod')::boolean, false),
        'gen', jsonb_build_object('prod', public._rs_now('prod'), 'beta', public._rs_now('beta')),
        'rows', coalesce((select jsonb_agg(t.j order by t.id desc) from (
            select r.id, jsonb_build_object('id', r.id, 'ch', r.ch, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
                'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg, 'min_v', r.min_v,
                'lock', coalesce(r.lock_s, (cfg ->> 'lock')::integer, 720), 'by', coalesce(p1.name, 'GM'),
                'st', case when r.cancelled_at is not null then 'cancel' when r.at > now() then 'wait' when r.maint_eta is not null and r.ended_at is null then 'maint' else 'done' end,
                'cat', floor(extract(epoch from r.cancelled_at) * 1000)::bigint, 'cby', p2.name, 'why', r.cancel_why,
                'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint, 'eat', floor(extract(epoch from r.ended_at) * 1000)::bigint, 'eby', p3.name, 'ewhy', r.end_why) j -- v1.18.2 停機維護：eta 預計恢復、eat 結束時間、eby 結束的 GM、ewhy 說明；st = maint 維護中
            from public.restarts r left join public.profiles p1 on p1.id = r.created_by left join public.profiles p2 on p2.id = r.cancelled_by left join public.profiles p3 on p3.id = r.ended_by
            order by r.id desc limit 40) t), '[]'::jsonb));
end $$;

create or replace function public._stall_sweep(p_uid uuid, p_n integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare
    r record;
    n integer := 0;
    hp timestamptz := public._ops_hold('market', 'prod'); -- v1.18.2：市場被擋住的期間，之後才到期的攤位先不收（恢復時補回營業時間）
    hb timestamptz := public._ops_hold('market', 'beta');
begin
    for r in select t.id from public.stalls t where t.closed_at is null and t.expires_at <= now() and (p_uid is null or t.user_id = p_uid)
             and (case when t.env = 'beta' then hb else hp end is null or t.expires_at <= case when t.env = 'beta' then hb else hp end)
             order by t.expires_at limit greatest(coalesce(p_n, 1), 1) for update skip locked loop
        perform public._stall_shut(r.id, 'expire', null); n := n + 1;
    end loop;
    return n;
end $$;

create or replace function public._ops_now(p_ch text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    o  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'ops'), '{}'::jsonb);
    ch text := coalesce(p_ch, public._client() ->> 'ch');
    p  jsonb;
    b  jsonb;
    pe boolean;
    be boolean;
    mt jsonb;
begin
    p := coalesce(o -> 'prod', '{}'::jsonb);
    b := case when ch = 'beta' then coalesce(o -> 'beta', '{}'::jsonb) else '{}'::jsonb end;
    pe := coalesce(p ->> 'mode', '') = 'emergency'; be := coalesce(b ->> 'mode', '') = 'emergency';
    mt := public._maint_now(ch);
    -- v1.18.2：emg = 全服緊急維護；maint = 進行中的停機維護（{ id, site, since, eta, reason, msg }）。
    --   停機維護時 mode 也回 emergency：v1.18.2 之前的舊版用戶端因此顯示維護畫面（新版用戶端看 emg／maint 分辨兩者）。伺服器的判斷看 emg 與 maint（_ops_gate），不看 mode。
    return jsonb_build_object('mode', case when pe or be or mt is not null then 'emergency' else 'normal' end, 'emg', pe or be, 'maint', mt,
        'pause', coalesce((select jsonb_agg(z.x order by z.x) from (
            select jsonb_array_elements_text(case when jsonb_typeof(p -> 'pause') = 'array' then p -> 'pause' else '[]'::jsonb end) x
            union select jsonb_array_elements_text(case when jsonb_typeof(b -> 'pause') = 'array' then b -> 'pause' else '[]'::jsonb end)) z), '[]'::jsonb),
        'msg', case when pe then p ->> 'msg' when be then b ->> 'msg' when mt is not null then coalesce(nullif(mt ->> 'msg', ''), mt ->> 'reason') else coalesce(nullif(p ->> 'msg', ''), b ->> 'msg') end,
        'since', case when pe then p -> 'since' when be then b -> 'since' when mt is not null then to_jsonb(to_timestamp((mt ->> 'since')::bigint / 1000.0)) end,
        'site', case when pe then 'prod' when be then 'beta' else mt ->> 'site' end);
end $$;

create or replace function public._ops_gate(p_feat text, p_dg text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb;
begin
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if coalesce((o ->> 'emg')::boolean, false) then return 'emergency'; end if;
    if jsonb_typeof(o -> 'maint') = 'object' and coalesce(p_feat, '') not in ('save', 'settle', 'claim') and not public.is_gm() then return 'maint'; end if;
    if p_feat is not null and (o -> 'pause') ? p_feat then return 'paused'; end if;
    if p_dg is not null and (o -> 'pause') ? ('dg:' || p_dg) then return 'paused'; end if;
    return null;
end $$;

create or replace function public.gm_ops_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'feats', '["dungeon","raid","market","enhance","shop","mail","soul","wh","job","voice","chat"]'::jsonb, -- v1.18.2：可以個別暫停的功能（順序＝畫面上的順序）
        'maint', jsonb_build_object('prod', public._maint_row('prod'), 'beta', public._maint_row('beta')), -- v1.18.2：進行中或下一次的停機維護
        'rs_prod', coalesce((select (gc.v ->> 'prod')::boolean from public.game_config gc where gc.k = 'restart'), false),
        'rules', jsonb_build_object('assets', (select jsonb_build_object('lucky', gc.v -> 'lucky', 'q3_hi', gc.v -> 'q3_hi', 'q4_hi', gc.v -> 'q4_hi', 'gold_hi', gc.v -> 'gold_hi', 'keep_days', gc.v -> 'keep_days', 'rule_ver', coalesce(gc.v -> 'rule_ver', '1'::jsonb)) from public.game_config gc where gc.k = 'assets'),
            'stall', (select jsonb_build_object('hi_min', gc.v -> 'hi_min', 'hi_x', gc.v -> 'hi_x') from public.game_config gc where gc.k = 'stall')),
        'dgs', coalesce((select jsonb_agg(x.k order by x.k) from jsonb_object_keys(coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb)) x(k)), '[]'::jsonb),
        'runs', (select jsonb_build_object('open', count(*), 'live', count(*) filter (where r.started_at > now() - interval '2 hours')) from public.runs r where r.settled_at is null),
        'events', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select e.id, e.at, e.site, e.kind, e.sev, e.title, e.detail, e.nstate, coalesce(p.name, e.actor_kind) as by
            from public.ops_events e left join public.profiles p on p.id = e.actor where e.kind in ('emergency', 'resume', 'pause', 'maint') order by e.id desc limit 20) z), '[]'::jsonb));
end $$;

create or replace function public.gm_ops_set(p_site text, p_mode text, p_pause jsonb, p_msg text, p_reason text, p_check jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    o     jsonb;
    o0    jsonb;
    sites text[];
    s     text;
    ps    jsonb := '[]'::jsonb;
    pa    jsonb;
    x     text;
    leave boolean := false;
    enter boolean := false;
    nw    jsonb;
    sf    integer;
    eid   bigint;
    kd    text;
    sh    jsonb := '{}'::jsonb;
    vc    jsonb := '[]'::jsonb;
    rk    text;
    dgs   jsonb := coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_site is null or p_site not in ('prod', 'beta', 'all') or p_mode is null or p_mode not in ('normal', 'emergency') or char_length(coalesce(p_msg, '')) > 300 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 2 and 200 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    if p_pause is not null and jsonb_typeof(p_pause) <> 'array' then return jsonb_build_object('ok', false, 'reason', 'pause'); end if;
    for x in select distinct t.v from jsonb_array_elements_text(coalesce(p_pause, '[]'::jsonb)) t(v) order by 1 loop
        if not (x in ('dungeon', 'raid', 'market', 'enhance', 'shop', 'mail', 'soul', 'wh', 'job', 'voice', 'chat') or (x like 'dg:%' and dgs ? substr(x, 4))) then return jsonb_build_object('ok', false, 'reason', 'pause', 'k', x); end if;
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
        -- 每項暫停的開始時間：原本就暫停的保留原來的時間，新暫停的記現在
        pa := coalesce((select jsonb_object_agg(t.v, coalesce(o -> s -> 'pause_at' -> t.v, to_jsonb(now()))) from jsonb_array_elements_text(ps) t(v)), '{}'::jsonb);
        nw := jsonb_build_object('mode', p_mode, 'pause', ps, 'pause_at', pa, 'msg', btrim(coalesce(p_msg, '')), 'by', uid, 'at', now(), 'reason', btrim(p_reason));
        if p_mode = 'emergency' then
            nw := nw || jsonb_build_object('since', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'since' end, to_jsonb(now())),
                                           'emg_at', coalesce(case when o -> s ->> 'mode' = 'emergency' then o -> s -> 'emg_at' end, to_jsonb(now())));
        elsif o -> s ? 'emg_at' then nw := nw || jsonb_build_object('emg_at', o -> s -> 'emg_at');
        end if;
        o := jsonb_set(o, array[s], nw, true);
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = o, updated_at = now() where k = 'ops';
    -- 恢復：補回被擋住的時間（設定已經更新，_ops_shift 看得到「現在還有沒有其他原因擋著」）
    foreach s in array sites loop
        if coalesce(o0 -> s ->> 'mode', 'normal') = 'emergency' and p_mode = 'normal' then
            sh := sh || jsonb_build_object(s || ':emg', public._ops_shift(s, (o0 -> s ->> 'since')::timestamptz, array['mail', 'market']));
        end if;
        foreach x in array array['mail', 'market'] loop
            if jsonb_typeof(o0 -> s -> 'pause') = 'array' and (o0 -> s -> 'pause') ? x and not ps ? x then
                sh := sh || jsonb_build_object(s || ':' || x, public._ops_shift(s, coalesce((o0 -> s -> 'pause_at' ->> x)::timestamptz, (o0 -> s ->> 'at')::timestamptz), array[x]));
            end if;
        end loop;
        -- 語音：開始暫停或進入緊急維護時關掉房間（正式站的狀態也擋 Beta 的請求，所以兩站的房間都關）
        if (ps ? 'voice' and not coalesce((o0 -> s -> 'pause') ? 'voice', false)) or (p_mode = 'emergency' and coalesce(o0 -> s ->> 'mode', 'normal') <> 'emergency') then
            for x in select unnest(case when s = 'prod' then array['prod', 'beta'] else array['beta'] end) loop
                for rk in select jsonb_object_keys(coalesce(public._voice_cfg() -> 'rooms', '{}'::jsonb)) loop
                    vc := vc || to_jsonb(x || '-' || rk || ':' || coalesce(public._voice_api('DeleteRoom', x || '-' || rk, jsonb_build_object('room', x || '-' || rk))::text, 'nokey'));
                    update public.voice_rooms vr set n = 0, ps = '[]'::jsonb, at = now(), rq = null, rq_at = null where vr.env = x and vr.room = rk;
                end loop;
            end loop;
        end if;
    end loop;
    kd := case when enter then 'emergency' when leave then 'resume' else 'pause' end;
    eid := public._event(kd, case kd when 'emergency' then 4 when 'resume' then 2 else 3 end,
        case kd when 'emergency' then '全服緊急維護' when 'resume' then '解除全服緊急維護' else case when jsonb_array_length(ps) > 0 then '局部功能暫停：' || (select string_agg(t.v, '、') from jsonb_array_elements_text(ps) t(v)) else '局部功能恢復' end end
            || '（' || case p_site when 'all' then '正式＋Beta' when 'prod' then '正式站' else 'Beta' end || '）',
        jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'msg', p_msg, 'reason', btrim(p_reason), 'before', (select jsonb_object_agg(t, o0 -> t) from unnest(sites) t), 'check', p_check, 'safety_high', sf,
            'open_runs', (select count(*) from public.runs r where r.settled_at is null and r.started_at > now() - interval '2 hours'), 'shift', sh, 'voice', vc),
        null, case kd when 'resume' then 'digest' else 'urgent' end, p_site, 'gm');
    insert into public.audit_log (actor, action, target, detail) values (uid, 'ops_set', null, jsonb_build_object('site', p_site, 'mode', p_mode, 'pause', ps, 'reason', btrim(p_reason), 'event', eid, 'check', p_check, 'shift', sh, 'voice', vc));
    return jsonb_build_object('ok', true, 'ops', o, 'event', eid, 'safety', sf, 'shift', sh);
end $$;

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
    qd := qc -> 'q' -> p_q;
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

create or replace function public.soul_summon(p_kind text, p_n integer, p_rev integer, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    sm   jsonb;
    op   public.soul_ops;
    d    jsonb;
    rv   integer;
    cur  text;
    cost numeric;
    bal  numeric;
    r    numeric;
    q    integer;
    i    integer;
    j    integer;
    f    text;
    nw   boolean;
    res  jsonb := '[]'::jsonb;
    ec   jsonb := '{}'::jsonb;
    bc   bigint;
    b2   bigint;
    td   numeric := 0;
    tst  boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    sm := c -> 'tf' -> 'sum' -> coalesce(p_kind, '');
    if p_kind is null or p_kind not in ('n', 'h') or p_n is null or p_key is null or char_length(p_key) not between 8 and 64
       or jsonb_typeof(sm) is distinct from 'object' or jsonb_typeof(sm -> 'p') is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 同一個識別碼已經招過：回傳原本的結果（不看存檔版本——那一次已經讓版本前進了）
    select * into op from public.soul_ops o where o.user_id = uid and o.key = p_key;
    if found then
        if op.kind <> p_kind or op.n <> p_n or coalesce(op.env, 'prod') <> public._soul_env() then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return jsonb_build_object('ok', true, 'dup', true, 'kind', op.kind, 'n', op.n, 'res', op.res, 'cur', op.cur, 'cost', op.cost, 'rev', rv, 'data', d,
            'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
    end if;
    cur := sm ->> 'cur';
    cost := case when p_n = 1 then (sm ->> 'cost')::numeric when p_n = 10 then (sm ->> 'n10')::numeric end;
    if cur is null or cur not in ('gold', 'dia') or cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if; -- 設定漏填 = 不能招魂
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    bal := case when jsonb_typeof(d -> cur) = 'number' then (d ->> cur)::numeric else 0 end;
    tst := public._soul_env() = 'beta'; -- Beta 站只用測試錢包（存檔那一列已經鎖住，同一個帳號不會並行扣款）
    if tst then
        td := coalesce((select case when cur = 'gold' then t.g else t.n end from public.soul_tdia t where t.user_id = uid), 0);
        if td < cost then return jsonb_build_object('ok', false, 'reason', cur); end if;
    elsif bal < cost then return jsonb_build_object('ok', false, 'reason', cur); end if; -- 金幣／鑽石不夠：什麼都不扣
    for i in 1 .. p_n loop
        r := random() * 100; q := null;
        for j in 0 .. jsonb_array_length(sm -> 'p') - 1 loop
            if r < (sm -> 'p' ->> j)::numeric then q := j; exit; end if;
            r := r - (sm -> 'p' ->> j)::numeric;
        end loop;
        q := coalesce(q, 0); -- 機率合計不到 100 的零頭算最低品質
        f := null;
        select t.key into f from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q order by random() limit 1;
        if f is null then raise exception 'soul pool empty: q%', q using errcode = '22023'; end if; -- 設定錯誤：整筆退回，不扣款
        nw := public._soul_give(uid, f, 'sum', jsonb_build_object('kind', p_kind, 'key', p_key));
        res := res || jsonb_build_array(jsonb_build_object('f', f, 'q', q, 'new', nw));
        ec := ec || jsonb_build_object('soul_got|q' || q, coalesce((ec ->> ('soul_got|q' || q))::integer, 0) + 1);
        if q >= 3 then -- 紫色以上：世界廣播（紅色由用戶端顯示成傳說廣播）
            b2 := public._tf_bc(uid, 'ss:' || uid || ':' || p_key || ':' || i, jsonb_build_object('k', 'tc_' || f, 'q', q, 'src', 'sum', 'kind', p_kind));
            bc := coalesce(b2, bc);
        end if;
    end loop;
    if tst then
        cur := case when cur = 'gold' then 'tgold' else 'tdia' end;
        update public.soul_tdia t set g = t.g - case when cur = 'tgold' then cost else 0 end, n = t.n - case when cur = 'tdia' then cost else 0 end where t.user_id = uid;
        bal := td;
    else
        d := d || jsonb_build_object(cur, bal - cost);
    end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; -- 用測試錢包時存檔內容不變，版本照樣前進（其他分頁同時送出的請求會被擋下）
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, p_kind, p_n, cur, cost, res, coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_summon', uid, jsonb_build_object('kind', p_kind, 'n', p_n, 'cur', cur, 'cost', cost, 'left', bal - cost, 'res', res, 'key', p_key, 'rev', rv + 1));
    perform public._econ(uid, ec || jsonb_build_object(cur || '_out:soul_sum', cost, 'soul_sum|' || p_kind, p_n));
    return jsonb_build_object('ok', true, 'kind', p_kind, 'n', p_n, 'res', res, 'cur', cur, 'cost', cost, 'rev', rv + 1, 'data', d,
        'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid), 'bc', bc);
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
        return (op.res - 'use') || jsonb_build_object('ok', true, 'dup', true, 'fee', op.cost, 'rev', rv, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid));
    end if;
    for e in select t.key as k, t.value as v from jsonb_each(p_souls) t order by t.key loop
        if not (c -> 'tf' -> 'forms') ? e.k or jsonb_typeof(e.v) <> 'number' or (e.v #>> '{}') !~ '^[0-9]{1,3}$' or (e.v #>> '{}')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        if q is null then q := (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer; elsif q <> (c -> 'tf' -> 'forms' -> e.k ->> 'q')::integer then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        tot := tot + (e.v #>> '{}')::integer;
    end loop;
    if q is null or tot <> coalesce((fz ->> 'n')::integer, 4) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if q >= jsonb_array_length(fz -> 'up') then return jsonb_build_object('ok', false, 'reason', 'top'); end if; -- 最高品質不能再融合
    fee := greatest(coalesce(public._at(fz -> 'fee', q), 0), 0);
    if rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    tst := public._soul_env() = 'beta'; -- Beta 站：手續費只扣測試金幣
    gold := case when tst then coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < fee then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    -- 先確認魂魄庫裡每一種都夠，再一起扣（不夠就什麼都不動）
    if exists (select 1 from jsonb_each(p_souls) t where coalesce((select b.n from public.soul_bank b where b.user_id = uid and b.form = t.key and b.env = public._soul_env()), 0) < (t.value #>> '{}')::integer) then
        return jsonb_build_object('ok', false, 'reason', 'noitem');
    end if;
    update public.soul_bank b set n = b.n - (p_souls ->> b.form)::integer where b.user_id = uid and b.env = public._soul_env() and p_souls ? b.form;
    up := random() < coalesce(public._at(fz -> 'up', q), 0);
    q2 := q + case when up then 1 else 0 end;
    select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    if got is null then -- 下一個品質還沒有任何魂魄：照同品質給
        up := false; q2 := q;
        select t.key into got from jsonb_each(c -> 'tf' -> 'forms') t where (t.value ->> 'q')::integer = q2 order by random() limit 1;
    end if;
    if got is null then raise exception 'soul pool empty: q%', q2 using errcode = '22023'; end if;
    nw := public._soul_give(uid, got, null, null);
    if tst then update public.soul_tdia t set g = t.g - fee where t.user_id = uid; else d := d || jsonb_build_object('gold', gold - fee); end if;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    begin
        insert into public.tf_log (user_id, env, role, ev, k, q, n, res, up, gold, isnew, ref)
            values (uid, coalesce(public._client() ->> 'ch', 'prod'), p.role, 'fuse', null, q::smallint, tot, 'tc_' || got, up, fee, nw, jsonb_build_object('use', p_souls, 'key', p_key));
    exception when others then null;
    end;
    perform public._econ(uid, jsonb_build_object(case when tst then 'tgold_out:tf_fuse' else 'gold_out:tf_fuse' end, fee, 'tf_fuse|q' || q, 1, 'tf_fuse_up|q' || q, case when up then 1 else 0 end));
    if up and q2 >= 3 then bc := public._tf_bc(uid, 'sf:' || uid || ':' || p_key, jsonb_build_object('k', 'tc_' || got, 'q', q2, 'src', 'fuse')); end if;
    res := jsonb_build_object('got', got, 'q', q2, 'up', up, 'new', nw);
    insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values (uid, p_key, 'f', tot, case when tst then 'tgold' else 'gold' end, fee, res || jsonb_build_object('use', p_souls), coalesce(public._client() ->> 'ch', 'prod'), p.role);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'soul_fuse', uid, jsonb_build_object('use', p_souls, 'got', got, 'q', q2, 'up', up, 'new', nw, 'fee', fee, 'key', p_key, 'rev', rv + 1));
    -- 監控（只記錄）：一小時內融合超過 300 次
    select count(*) into cnt from public.tf_log l where l.user_id = uid and l.ev = 'fuse' and l.at > now() - interval '1 hour';
    if cnt > 300 then perform public._flag(uid, 'tf_fuse_many', 1, public._today(), jsonb_build_object('n', cnt)); end if;
    return res || jsonb_build_object('ok', true, 'fee', fee, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tw', public._soul_tw(uid), 'bc', bc);
end $$;

create or replace function public.tf_buy(p_n integer, p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._cfg();
    k    text;
    d    jsonb;
    rv   integer;
    cost numeric;
    gold numeric;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('soul', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    k := c -> 'tf' ->> 'scroll';
    if k is null or p_n is null or p_n < 1 or p_n > coalesce((c -> 'tf' ->> 'max')::integer, 99) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    cost := greatest(coalesce((c -> 'tf' ->> 'price')::numeric, 0), 0) * p_n;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    if public._soul_env() = 'beta' then -- Beta 站：測試金幣 → 測試招魂幡（存檔內容不變，版本照樣前進）
        if coalesce((select t.g from public.soul_tdia t where t.user_id = uid), 0) < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
        if coalesce((select t.sc from public.soul_tdia t where t.user_id = uid), 0) + p_n > 999 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        update public.soul_tdia t set g = t.g - cost, sc = t.sc + p_n where t.user_id = uid;
        update public.saves set rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, jsonb_build_object('cur', 'tgold'));
        perform public._econ(uid, jsonb_build_object('tgold_out:tfscroll', cost));
        return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d, 'tw', public._soul_tw(uid));
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    if gold < cost then return jsonb_build_object('ok', false, 'reason', 'gold'); end if;
    res := public._bag_add(d, k, p_n, c || '{"box": 0}'::jsonb);
    if coalesce((res ->> 'left')::integer, 0) > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
    d := (res -> 'd') || jsonb_build_object('gold', gold - cost, 'bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    perform public._tf_log(uid, 'buy', k, null, p_n, null, null, cost, null);
    perform public._econ(uid, jsonb_build_object('gold_out:tfscroll', cost, 'tf_scroll_buy', p_n));
    return jsonb_build_object('ok', true, 'n', p_n, 'gold', cost, 'rev', rv + 1, 'data', d);
end $$;

create or replace function public.tf_kit(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._cfg();
    d   jsonb;
    rv  integer;
    f   record;
    res jsonb;
    kd  constant numeric := 3000;
    kg  constant numeric := 200000;
    ks  constant integer := 20;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'role'); end if;
    if (public._client() ->> 'ch') is distinct from 'beta' then return jsonb_build_object('ok', false, 'reason', 'prod'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._tf_on(p.role) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if exists (select 1 from public.audit_log a where a.actor = uid and a.action = 'tf_kit' and a.at > now() - interval '1 hour') then return jsonb_build_object('ok', false, 'reason', 'cooldown'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    for f in select t.key as k, (t.value ->> 'q')::integer as q from jsonb_each(c -> 'tf' -> 'forms') t order by 2, 1 loop
        for i in 1 .. (array[5, 5, 4, 2, 1])[least(f.q, 4) + 1] loop perform public._soul_give(uid, f.k, 'kit', null); end loop;
    end loop;
    update public.saves set rev = rv + 1, updated_at = now() where user_id = uid; -- 存檔內容不變（版本前進，讓其他分頁重新讀取）
    insert into public.soul_tdia as t (user_id, n, g, sc) values (uid, kd, kg, ks) on conflict (user_id) do update set n = greatest(t.n, kd), g = greatest(t.g, kg), sc = greatest(t.sc, ks);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tf_kit', uid, jsonb_build_object('tdia', kd, 'tgold', kg, 'tsc', ks));
    perform public._econ(uid, jsonb_build_object('tf_kit', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'un', public._soul_un(uid), 'bank', public._soul_bank(uid), 'tdia', public._soul_tdia(uid), 'tw', public._soul_tw(uid));
end $$;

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
    if public._ops_gate('test', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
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

create or replace function public._raid_gate(p_uid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('raid', null) is not null or public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：團本可以單獨暫停（暫停出征也一起擋團本，和之前一樣）
    if not public._aw_on(p.role, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 這一站規定的最低用戶端版本（raid.cv；團本 1.20 起）：同一隊都用同一套傷害規則。沒有設定＝不限制
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((public._raid_cfg() -> 'cv' ->> public._raid_env())::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    return null;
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
            if wins * 2 <= nr then perform public._flag(uid, 'raid_minority', 1, p_room::text, jsonb_build_object('wins', wins, 'fails', fails, 'n', nr)); end if;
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

create or replace function public.voice_status(p_fresh boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._voice_cfg();
    ve  text := public._voice_env();
    rk  text;
    r   public.voice_rooms;
    res jsonb := '[]'::jsonb;
    b   timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('voice', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：語音暫停、停機維護、緊急維護
    if public._voice_key() is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    for rk in select jsonb_object_keys(coalesce(c -> 'rooms', '{}'::jsonb)) order by 1 loop
        r := public._voice_sync(ve, rk, case when p_fresh then 2 else coalesce((c ->> 'st')::numeric, 10) end);
        res := res || jsonb_build_array(jsonb_build_object('k', rk, 'name', c -> 'rooms' -> rk ->> 'name', 'n', coalesce(r.n, 0), 'max', coalesce((c -> 'rooms' -> rk ->> 'max')::integer, 20),
            'ps', coalesce((select jsonb_agg(jsonb_build_array(e -> 1, e -> 2, e -> 3)) from jsonb_array_elements(r.ps) t(e)), '[]'::jsonb),
            'rq', r.rq is not null, 'at', case when r.at is null then null else floor(extract(epoch from r.at) * 1000)::bigint end));
    end loop;
    b := public._voice_ban(uid);
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'rooms', res,
        'ban', case when b is null then null when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end);
end $$;

create or replace function public.voice_token(p_room text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._voice_cfg();
    ve   text := public._voice_env();
    rc   jsonb;
    k    text[];
    v    public.voice_ids;
    vr   public.voice_rooms;
    b    timestamptz;
    rl   jsonb;
    t    bigint := floor(extract(epoch from now()));
    ttl  integer;
    lk   text;
    mx   integer;
    tok  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if not public._voice_on(p.role, c) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('voice', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    rc := case when coalesce(p_room, '') ~ '^[a-z0-9]{1,16}$' then c -> 'rooms' -> p_room end;
    if rc is null or not public._voice_can(uid, p_room, rc) then return jsonb_build_object('ok', false, 'reason', 'room'); end if;
    b := public._voice_ban(uid);
    if b is not null then return jsonb_build_object('ok', false, 'reason', 'vban', 'until', case when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end); end if;
    k := public._voice_key();
    if k is null then return jsonb_build_object('ok', false, 'reason', 'nokey'); end if;
    perform pg_advisory_xact_lock(hashtextextended('voice:' || uid::text, 0)); -- 同一個帳號同時要兩次時排隊，限速才準
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select * into v from public.voice_ids i where i.user_id = uid for update;
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[3, 40]'::jsonb end;
    if v.last_tok > now() - make_interval(secs => (rl ->> 0)::numeric) then
        return jsonb_build_object('ok', false, 'reason', 'slow', 'sec', greatest(1, ceil(extract(epoch from (v.last_tok + make_interval(secs => (rl ->> 0)::numeric) - now()))))::integer);
    end if;
    if v.hr_at > now() - interval '1 hour' and v.hr_n >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    lk := ve || '-' || p_room;
    mx := coalesce((rc ->> 'max')::integer, 20);
    -- 客滿（30 秒內的快取；自己已經在裡面＝重新連線，不算）。LiveKit 本身也會依房間上限拒絕
    select * into vr from public.voice_rooms x where x.env = ve and x.room = p_room;
    if found and vr.at > now() - interval '30 seconds' and vr.n >= mx and not exists (select 1 from jsonb_array_elements(vr.ps) e(q) where e.q ->> 0 = v.vid) then
        return jsonb_build_object('ok', false, 'reason', 'full', 'max', mx);
    end if;
    ttl := greatest(60, least(coalesce((c ->> 'ttl')::integer, 600), 3600));
    tok := public._jwt_hs256(jsonb_build_object(
        'iss', k[1], 'sub', v.vid, 'jti', v.vid || '-' || t, 'name', p.name, 'nbf', t - 10, 'exp', t + ttl,
        'metadata', jsonb_build_object('g', case when p.role = 'gm' then 1 else 0 end)::text,
        'video', jsonb_build_object('room', lk, 'roomJoin', true, 'canPublish', true, 'canSubscribe', true, 'canPublishData', false,
            'canPublishSources', jsonb_build_array('microphone'), 'canUpdateOwnMetadata', false)), k[2]);
    update public.voice_ids i set n_tok = i.n_tok + 1, last_tok = now(), room = lk,
        hr_at = case when i.hr_at > now() - interval '1 hour' then i.hr_at else now() end,
        hr_n = case when i.hr_at > now() - interval '1 hour' then i.hr_n + 1 else 1 end
        where i.user_id = uid;
    return jsonb_build_object('ok', true, 'url', c ->> 'url', 'token', tok, 'room', lk, 'vid', v.vid, 'name', p.name, 'ttl', ttl);
end $$;

create or replace function public.chat_key(p_pub text, p_nid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    ev  text := public._chat_env();
    c   jsonb := coalesce((select g.v from public.game_config g where g.k = 'chat'), '{}'::jsonb);
    rl  jsonb;
    b   timestamptz;
    l0  timestamptz;
    nh  integer;
    vd  text;
    ttl integer;
    kd  text;
    ex  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if coalesce(p.name, '') = '' then return jsonb_build_object('ok', false, 'reason', 'noname'); end if;
    if ev = 'beta' and p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('chat', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- v1.18.2：聊天暫停、停機維護、緊急維護（拿不到新的聊天金鑰）
    if coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' or not public._chat_pub_ok(p_pub) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    b := public._chat_ban(uid);
    perform pg_advisory_xact_lock(hashtextextended('chatkey:' || uid::text, 0)); -- 同一個帳號同時登記兩次時排隊，限速才準
    rl := case when jsonb_typeof(c -> 'rl') = 'array' then c -> 'rl' else '[2, 40]'::jsonb end;
    select max(k.at), count(*) into l0, nh from public.chat_keys k where k.user_id = uid and k.at > now() - interval '1 hour';
    if l0 > now() - make_interval(secs => (rl ->> 0)::numeric) then return jsonb_build_object('ok', false, 'reason', 'slow'); end if;
    if nh >= (rl ->> 1)::integer then return jsonb_build_object('ok', false, 'reason', 'many'); end if;
    if exists (select 1 from public.chat_keys k where k.env = ev and k.nid = p_nid and k.exp > now() and k.user_id <> uid) then return jsonb_build_object('ok', false, 'reason', 'nid'); end if;
    insert into public.voice_ids (user_id, vid) values (uid, 'v' || left(md5(uid::text || ':' || clock_timestamp()::text || ':' || random()::text), 15)) on conflict (user_id) do nothing;
    select i.vid into vd from public.voice_ids i where i.user_id = uid;
    ttl := greatest(600, least(coalesce((c ->> 'ttl')::integer, 10800), 86400));
    kd := 'k' || left(md5(uid::text || ':' || p_pub || ':' || clock_timestamp()::text || ':' || random()::text), 15);
    ex := now() + make_interval(secs => ttl);
    insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values (kd, uid, ev, p_nid, p_pub, ex);
    delete from public.chat_keys k where k.exp < now() - interval '3 days'; -- 順便清掉過期 3 天以上的（檢舉只能附 3 天內的訊息）
    return jsonb_build_object('ok', true, 'kid', kd, 'vid', vd, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
        'm', case when b is null then 0 when b = 'infinity'::timestamptz then -1 else floor(extract(epoch from b) * 1000)::bigint end,
        'exp', floor(extract(epoch from ex) * 1000)::bigint, 'now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
end $$;

create or replace function public.chat_who(p_kids jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_kids) <> 'array' or jsonb_array_length(p_kids) > 24 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_build_object('k', k.kid, 'v', i.vid, 'n', p.name, 'g', case when p.role = 'gm' then 1 else 0 end,
                    'm', case when public._chat_ban(k.user_id) is null and (p.role = 'gm' or not public._ops_off('chat')) then 0 else 1 end, 'p', k.pub, 'i', k.nid, -- v1.18.2：聊天暫停中，GM 以外的人都當成禁言（用戶端不顯示）
                    'x', floor(extract(epoch from k.exp) * 1000)::bigint)
                from public.chat_keys k join public.profiles p on p.id = k.user_id join public.voice_ids i on i.user_id = k.user_id
                where jsonb_typeof(x) = 'string' and k.kid = x #>> '{}' and k.env = public._chat_env() and k.exp > now()
                  and not p.banned and coalesce(p.name, '') <> ''
            ) order by o) from jsonb_array_elements(p_kids) with ordinality t(x, o)), '[]'::jsonb) end
$$;

revoke execute on function public._ops_off(text) from public, anon, authenticated;
revoke execute on function public.gm_restart_set(text, integer, text, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.gm_restart_set(text, integer, text, text, integer, integer, integer) to authenticated;
commit;
notify pgrst, 'reload schema';
