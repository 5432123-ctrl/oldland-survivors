-- 內測服＋Beta 共用資料庫：條款同意（T-TERMS，搭配 ?v=386）。由 tools/gen-patch-terms.mjs 產生，不要手改。
-- 套用後功能是關的，玩家沒有感覺；不動存檔、不需要維護。只能在 18d0367 版的內測服資料庫執行一次；公開測試服開服時用整份 schema.sql，不用這一份。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
        ('_ops_gate(text,text)', 'ba6a668c595f93f108d809aae6c85a03'),
        ('_season_scope()', '9cb43cbe9ff420fbd2d557f3bfd91e8f'),
        ('account_bootstrap()', 'c3847896bd316324475acc1dbf503edd')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（可能已經套過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '條款同意（T-TERMS）', true);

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
    -- 攤主上線：自己到期的攤位收掉、沒賣掉的商品寄回信箱（P0-13）。失敗不影響登入
    begin
        perform public._stall_sweep(uid, 3);
    exception when others then null;
    end;
    select * into s from public.saves where user_id = uid;
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'terms', public._terms_state(uid), 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb),
        -- nbpack：新手階段禮包的狀態（T-I09；登入時一起回傳，不另外發請求）
        'nbpack', public._nbpack_view(uid, p.role, s.data));
end $$;

-- 重置的範圍（2026-12-24 改寫，T-CBT-END）：public 的每一張資料表都要明確歸類成「清除」或「保留」。
--   * 有任何資料表沒歸類（新功能加了表卻沒有來這裡登記），備份與重置都會直接報錯、什麼都不動——避免新功能的玩家資料在刪檔後殘留。
--   * 清除＝玩家的遊戲資料與由它衍生的紀錄（角色、資產、養成、排名、社交關係、活動、場次、遊戲紀錄）。
--   * 保留＝帳號識別（profiles，只清角色名稱）、權限與處分、營運設定與營運紀錄、每日登入紀錄、封測獎勵資格名單（cbt_roster）、個人封測冒險紀錄（cbt_rec）。
--   * 清除前整份存進 backup.season_snapshot（可查詢）；另外重置前一定要先在 VPS 做完整的 pg_dump 備份（作業流程見 AI自我開發/封測結束/）。
create or replace function public._season_scope() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    wipe text[] := array[
        -- 角色與資產
        'saves', 'save_backups', 'mails', 'stall_sales', 'stall_items', 'stalls', 'soul_bank', 'soul_tdia', 'tf_unlocks', 'awaken_state', 'awaken_log',
        'dyes', 'title_owned', 'title_worn', 'title_pref', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily',
        'dia_log', -- 鑽石逐筆紀錄（P0-19）
        'gm_shown', -- GM 主動顯示角色的登記（沒有＝隱身）
        -- ── 正式開服優化：各開發線的新資料表各自加在自己的標記下面（每行結尾加逗號）
        --
        -- @wipe:asset（asset 開發線的新資料表加在這行下面）
        --
        -- @wipe:act（act 開發線的新資料表加在這行下面）
        'act_weeks', 'act_week', 'act_log',
        --
        -- @wipe:vwheel（vwheel 開發線的新資料表加在這行下面）
        'vw_ops',
        --
        -- @wipe:trade（trade 開發線的新資料表加在這行下面）
        'trades',
        --
        -- @wipe:raidsrv（raidsrv 開發線的新資料表加在這行下面）
        --
        -- @wipe:retain（retain 開發線的新資料表加在這行下面）
        'run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log', -- 場次封存、逐人每日收支、每日依來源彙總、保留與容量紀錄（P0-19）
        --
        -- @wipe:cbtrw（cbtrw 開發線的新資料表加在這行下面）
        'cbt_rw', -- 封測獎勵的領取通知（P0-18）；「發過了沒有」記在保留的 cbt_roster，重置不會讓人再領一次
        'cbt_packs', -- 封測限定寵物禮包（二選一）
        --
        'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'raid_keys', 'enh_items',
        'terms_ok', -- 條款同意紀錄（T-TERMS）：重置不清，同一版不必再同意
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
end $$;

-- 受管制的操作先呼叫這個：回傳 null = 可以；emergency = 全服緊急維護；maint = 停機維護中（v1.18.2）；stopped = 這項功能緊急停止中（P0-17）；paused = 這項功能（或這個副本）暫停中。
-- 先取得共用的交易鎖（和 gm_ops_set、gm_maint_end 的獨占鎖互斥），再讀狀態：切換進行中送來的請求會等切換完成，用新的狀態判斷。
-- p_feat：這個操作所屬的功能，代碼與說明見 _ops_feats()。
--   save 存檔／settle 結算（一般副本、團本）／claim 補領：停機維護中照常（玩家被擋在維護畫面外，這三種只是把維護開始前的進度與戰利品收好）；全服緊急維護一律擋。
-- 停機維護擋一般玩家，不擋 GM（GM 在維護期間進遊戲驗證）；全服緊急維護連 GM 的遊戲操作也擋（GM 管理函式 gm_* 不經過這裡）。
create or replace function public._ops_gate(p_feat text, p_dg text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb;
begin
    perform public._seat_chk(p_feat); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段 → 例外 'moved'（見「單一操作權」）
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if coalesce((o ->> 'emg')::boolean, false) then return 'emergency'; end if;
    if coalesce(p_feat, '') not in ('save', 'settle', 'claim') and public._terms_need(auth.uid()) then return 'terms'; end if; -- 還沒同意服務條款與玩家管理規章（T-TERMS）：不能建立角色、出征、買賣…；已經打完的收好不擋
    if jsonb_typeof(o -> 'maint') = 'object' and coalesce(p_feat, '') not in ('save', 'settle', 'claim') and not public.is_gm() then return 'maint'; end if;
    if public._ops_hit(o -> 'stop', p_feat, p_dg) then return 'stopped'; end if;
    if public._ops_hit(o -> 'pause', p_feat, p_dg) then return 'paused'; end if;
    return null;
end $$;

do $$
begin
    if has_table_privilege('authenticated', 'public.cbt_rw', 'select') or has_table_privilege('authenticated', 'public.cbt_packs', 'select') or has_function_privilege('authenticated', 'public._cbt_pack_reset(uuid)', 'execute')
        or has_function_privilege('anon', 'public.cbtpet_pick(text)', 'execute') or has_function_privilege('authenticated', 'public._cbtrw_try(uuid, text)', 'execute')
        or has_function_privilege('authenticated', 'public._cbt_grant(uuid, text)', 'execute') or has_function_privilege('authenticated', 'public._arena_close(text, boolean, text)', 'execute')
        or has_function_privilege('anon', 'public.cbtrw_sync()', 'execute') then raise exception 'cbtrw 的權限不對'; end if;
end $$;

-- @p0-cbtrw-end

-- @terms-begin
-- ── 服務條款與玩家管理規章的同意紀錄（T-TERMS，2026-12-30，創辦人選定方案 A）
--   登入成功後，伺服器查不到有效的同意紀錄 → 用戶端顯示「開始之前」視窗；同意前伺服器不讓這個帳號建立角色、出征、買賣（_ops_gate 回 'terms'），不只靠畫面。
--   只存六項：帳號 ID、三份文件的版本、年齡資格聲明、伺服器時間。不存生日、姓名、證件、IP、裝置。跟著帳號走（換裝置、訪客綁定 Google 都不用再同意）；帳號刪除時一起刪除；重置時保留。
--   只新增、不修改：同一版重送保留第一次的時間。
-- 設定 game_config 'terms'：{ on: { prod, beta }（all｜tester｜off，沒設＝關）, v: { t, r, p }（目前的服務條款、管理規章、隱私權政策版本，YYYY-MM-DD）, req: { t, r }（最低要同意到哪一版） }
--   一般改版只改 v，不會要求重新同意；依法需要重新同意的重大變更才把 req 一起提高。和遊戲版本無關。隱私權政策是告知，改版不要求重新同意。
create table if not exists public.terms_ok (
    user_id uuid not null references auth.users (id) on delete cascade,
    t_v     text not null,
    r_v     text not null,
    p_v     text not null,
    age15   boolean not null check (age15),
    at      timestamptz not null default now(),
    primary key (user_id, t_v, r_v, p_v)
);

alter table public.terms_ok enable row level security;

revoke all on public.terms_ok from public, anon, authenticated;

insert into public.game_config (k, v) values ('terms', '{"on":{},"v":{"t":"2026-12-31","r":"2026-12-31","p":"2026-12-31"},"req":{"t":"2026-12-31","r":"2026-12-31"}}'::jsonb) on conflict (k) do nothing;

-- 這個帳號現在需要同意條款嗎（沒有登入、都沒開 = 不需要）
--   不看用戶端回報的站別（x-ol-client 可以改）：同一個資料庫只要有一站對這個帳號打開，就需要
create or replace function public._terms_need(p_uid uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb; rl text;
begin
    if p_uid is null then return false; end if;
    select g.v into c from public.game_config g where g.k = 'terms';
    if c is null or coalesce(c -> 'on', '{}'::jsonb) = '{}'::jsonb then return false; end if;
    select p.role into rl from public.profiles p where p.id = p_uid;
    if not (public._hunt_mode(c, 'on', rl, 'prod') or public._hunt_mode(c, 'on', rl, 'beta')) then return false; end if;
    return not exists (select 1 from public.terms_ok x where x.user_id = p_uid and x.age15 and x.t_v >= coalesce(c -> 'req' ->> 't', '') and x.r_v >= coalesce(c -> 'req' ->> 'r', ''));
end $$;

-- 登入回應帶著的狀態：null＝不用處理；{ v }＝要顯示同意視窗，v 是目前三份文件的版本
create or replace function public._terms_state(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when public._terms_need(p_uid) then (select jsonb_build_object('v', g.v -> 'v') from public.game_config g where g.k = 'terms') end
$$;

-- 玩家：同意目前這一版。p_t／p_r／p_p＝畫面上顯示的版本，和伺服器不同就不記（條款剛更新，先給玩家看新的）；時間由伺服器決定。
--   { ok, again（之前就同意過這一版） } 或 { ok:false, reason: banned｜age（沒有聲明已滿十五歲）｜ver（版本不同，附上目前的 v） }
create or replace function public.terms_accept(p_t text, p_r text, p_p text, p_age boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); c jsonb; n integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    if not exists (select 1 from public.profiles p where p.id = uid and not p.banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if p_age is distinct from true then return jsonb_build_object('ok', false, 'reason', 'age'); end if;
    select g.v -> 'v' into c from public.game_config g where g.k = 'terms';
    if c ->> 't' is null or c ->> 'r' is null or c ->> 'p' is null or p_t is distinct from c ->> 't' or p_r is distinct from c ->> 'r' or p_p is distinct from c ->> 'p' then
        return jsonb_build_object('ok', false, 'reason', 'ver', 'v', c);
    end if;
    insert into public.terms_ok (user_id, t_v, r_v, p_v, age15) values (uid, p_t, p_r, p_p, true) on conflict do nothing;
    get diagnostics n = row_count;
    return jsonb_build_object('ok', true, 'again', n = 0);
end $$;

revoke execute on function public._terms_need(uuid), public._terms_state(uuid) from public, anon, authenticated;

revoke execute on function public.terms_accept(text, text, text, boolean) from public, anon;

grant execute on function public.terms_accept(text, text, text, boolean) to authenticated;

do $$
begin
    if has_table_privilege('authenticated', 'public.terms_ok', 'select') or has_table_privilege('authenticated', 'public.terms_ok', 'insert') or has_function_privilege('authenticated', 'public._terms_need(uuid)', 'execute')
        or has_function_privilege('anon', 'public.terms_accept(text, text, text, boolean)', 'execute') then raise exception 'terms 的權限不對'; end if;
end $$;
-- @terms-end
commit;
select 'ok' as patch, (select v from public.game_config where k = 'terms') as terms;
