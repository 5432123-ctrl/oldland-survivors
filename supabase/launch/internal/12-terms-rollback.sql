-- 復原 12-terms.sql：把改過的函式換回 18d0367 版，並關閉功能。資料表與已經存的同意紀錄都留著。由 tools/gen-patch-terms.mjs 產生，不要手改。
begin;
set local lock_timeout = '5s';
set local check_function_bodies = off;
do $guard$ declare r record; begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    for r in select * from (values
        ('_ops_gate(text,text)', '947350e4216827b837134d681a8f73ba'),
        ('_season_scope()', '4b7f5f8e1448c29f90ec87b9f961347a'),
        ('account_bootstrap()', 'a638cb068321dbb67379d00229f2e041')) x(sig, src) loop
        if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.' || r.sig) and md5(p.prosrc) = r.src) then raise exception '% 和預期的版本不同（還沒套用更新檔，或之後又改過）：停止，什麼都沒有改', r.sig; end if;
    end loop;
end $guard$;
update public.game_config set v = jsonb_set(v, '{on}', '{}'), updated_at = now() where k = 'terms';
CREATE OR REPLACE FUNCTION public._ops_gate(p_feat text, p_dg text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o jsonb;
begin
    perform public._seat_chk(p_feat); -- 單一操作權（T-A35）：不是這個帳號目前的操作階段 → 例外 'moved'（見「單一操作權」）
    perform pg_advisory_xact_lock_shared(7742001);
    o := public._ops_now(null);
    if coalesce((o ->> 'emg')::boolean, false) then return 'emergency'; end if;
    if jsonb_typeof(o -> 'maint') = 'object' and coalesce(p_feat, '') not in ('save', 'settle', 'claim') and not public.is_gm() then return 'maint'; end if;
    if public._ops_hit(o -> 'stop', p_feat, p_dg) then return 'stopped'; end if;
    if public._ops_hit(o -> 'pause', p_feat, p_dg) then return 'paused'; end if;
    return null;
end $function$;

CREATE OR REPLACE FUNCTION public._season_scope()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
end $function$;

CREATE OR REPLACE FUNCTION public.account_bootstrap()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    return jsonb_build_object('role', p.role, 'banned', p.banned, 'name', p.name, 'guest', gst, 'rev', coalesce(s.rev, 0), 'data', s.data, 'updated_at', s.updated_at, 'epoch', public._epoch(false),
        -- strict：這個帳號是否在嚴格模式（掉落、金幣、JOB 由伺服器結算；用戶端據此不提供「轉移訪客進度」）
        'strict', coalesce((select case gc.v #>> '{}' when 'all' then true when 'tester' then p.role in ('tester', 'gm') else false end from public.game_config gc where gc.k = 'loot_strict'), false),
        -- firsts：伺服器記錄的通關（'副本@難度'），用戶端據此判斷能不能出征下一個難度（設定 lock = true 時）
        'firsts', coalesce((select jsonb_agg(f.dungeon || '@' || f.diff order by f.dungeon, f.diff) from public.run_firsts f where f.user_id = uid), '[]'::jsonb),
        -- nbpack：新手階段禮包的狀態（T-I09；登入時一起回傳，不另外發請求）
        'nbpack', public._nbpack_view(uid, p.role, s.data));
end $function$;
commit;
select 'ok' as rollback;
