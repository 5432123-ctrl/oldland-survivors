-- 公開刪檔封測結束（T-CBT-END，2026-12-24）：封測獎勵資格名單＋重置機制改寫。只新增一張表與幾個後台函式，不改任何玩家的存檔、資產、帳號；可重複套用。
-- 2026-12-26 更新（T-FIN 整合）：重置範圍多登記 cbt_rec（保留）、xmas_rank_state／xmas_rank_final／soul_pity（清除）。**先套 patch-fin.sql 再套這一份。**
-- 內容和 schema.sql 的同名段落相同（tools/test-cbt-end.mjs 會比對）。套用後什麼都不會發生：凍結名單、重置都要另外在 SQL Editor 手動執行（流程見 AI自我開發/封測結束/）。
-- 還原：drop function public._cbt_grant(uuid, text), public._cbt_roster_stat(), public._cbt_roster_freeze(date, text), public._season_scope(); 再重套舊版 schema.sql 的 _season_backup／_season_reset；cbt_roster 有資料就不要刪。

-- ───────────────────────── 封測獎勵資格名單（T-CBT-END，2026-12-24） ─────────────────────────
-- 公開刪檔封測結束（2026-12-27 22:00 台灣時間）、刪檔之前凍結一次。創辦人決定（2026-12-24）：
--   A. 參與封測並完成 Google 綁定的帳號：正式開服後贈送一隻藍色品質限定寵物。
--   B. 已取得的聖誕寵物、還沒打開的聖誕寵物箱：正式開服後重新發放（不保留養成進度）。
--   兩項獨立計算；以已驗證的 Google 信箱作為發放依據（訪客沒有資格）；GM、測試帳號、停權帳號不列入發放。
-- 名單記「結束當下」的狀態：訪客、測試帳號也照實記下（skip／google 標記），方便事後核對與申訴。
-- 名單含信箱（個資）：用戶端角色沒有任何權限，只有 SQL Editor（postgres）讀得到；不匯出到倉庫或報告。
create table if not exists public.cbt_roster (
    user_id    uuid primary key,                      -- 不設外鍵：帳號之後被刪也要留下名單
    email      text,                                  -- 凍結當下的信箱（小寫）；訪客是 null
    google     boolean not null default false,        -- 凍結當下已綁定而且信箱已驗證
    role       text,                                  -- 凍結當下的身分（player／tester／gm）
    skip       text,                                  -- 不列入發放的原因（role：GM 或測試帳號｜banned：停權，含自動化測試帳號｜manual：人工排除）；null＝列入
    days       integer not null default 0,            -- 封測期間登入的天數（seen_day）
    first_day  date, last_day date,
    pets       text[] not null default '{}',          -- 擁有的聖誕寵物代碼
    boxes      integer not null default 0,            -- 還沒開的聖誕寵物箱
    frozen_at  timestamptz not null default now(),
    cbt_at     timestamptz, cbt_to  uuid,             -- A 的發放時間與領取的帳號（防重領）
    xmas_at    timestamptz, xmas_to uuid              -- B 的發放時間與領取的帳號
);
create index if not exists cbt_roster_email on public.cbt_roster (email) where email is not null;
alter table public.cbt_roster enable row level security;
revoke all on table public.cbt_roster from public, anon, authenticated;

-- 凍結：p_from = 封測開始日（台灣日期）。開始發放之前可以重跑（更新資格欄位；人工排除 manual 會保留）。
create or replace function public._cbt_roster_freeze(p_from date, p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
    if p_confirm is distinct from 'FREEZE CBT' then raise exception '確認字串不符：請輸入 FREEZE CBT' using errcode = '22023'; end if;
    if exists (select 1 from public.cbt_roster where cbt_at is not null or xmas_at is not null) then raise exception '已經開始發放，名單不能再凍結'; end if;
    insert into public.cbt_roster as r (user_id, email, google, role, skip, days, first_day, last_day, pets, boxes, frozen_at)
    select u.id,
           case when coalesce(u.is_anonymous, false) then null else lower(u.email) end,
           not coalesce(u.is_anonymous, false) and u.email is not null and u.email_confirmed_at is not null,
           p.role, case when p.role in ('gm', 'tester') then 'role' when coalesce(p.banned, false) then 'banned' end,
           coalesce(s.days, 0), s.d0, s.d1, coalesce(pt.ks, '{}'), coalesce(x.box, 0), now()
      from auth.users u
      left join public.profiles p on p.id = u.id
      left join (select sd.user_id, count(*)::int days, min(sd.day) d0, max(sd.day) d1 from public.seen_day sd where sd.env = 'prod' and sd.day >= p_from group by sd.user_id) s on s.user_id = u.id
      left join (select t.user_id, array_agg(t.k order by t.k) ks from public.pets t where t.env = 'prod' group by t.user_id) pt on pt.user_id = u.id
      left join public.xmas_acct x on x.user_id = u.id and x.env = 'prod'
     where s.user_id is not null or pt.user_id is not null or coalesce(x.box, 0) > 0
    on conflict (user_id) do update set email = excluded.email, google = excluded.google, role = excluded.role,
        skip = case when r.skip = 'manual' then r.skip else excluded.skip end, days = excluded.days,
        first_day = excluded.first_day, last_day = excluded.last_day, pets = excluded.pets, boxes = excluded.boxes, frozen_at = excluded.frozen_at;
    get diagnostics n = row_count;
    insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_roster_freeze', null, jsonb_build_object('rows', n, 'from', p_from));
    return public._cbt_roster_stat();
end $$;

-- 名單的統計（不含信箱，可以貼進報告核對）
create or replace function public._cbt_roster_stat() returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('ok', true, 'rows', count(*),
        'a_ok', count(*) filter (where google and skip is null and days > 0),
        'b_ok', count(*) filter (where google and skip is null and (cardinality(pets) > 0 or boxes > 0)),
        'b_pets', coalesce(sum(cardinality(pets)) filter (where google and skip is null), 0), 'b_boxes', coalesce(sum(boxes) filter (where google and skip is null), 0),
        'guests', count(*) filter (where not google), 'guest_pets', count(*) filter (where not google and (cardinality(pets) > 0 or boxes > 0)),
        'skipped', count(*) filter (where skip is not null),
        'dup_email', (select count(*) from (select email from public.cbt_roster where google and skip is null group by email having count(*) > 1) d),
        'a_sent', count(*) filter (where cbt_at is not null), 'b_sent', count(*) filter (where xmas_at is not null), 'frozen_at', max(frozen_at))
      from public.cbt_roster
$$;

-- 發放（正式開服後由伺服器呼叫；用戶端不能直接呼叫）：依 p_uid 目前已驗證的 Google 信箱比對名單，所以正式服換資料庫（user id 不同）也對得上。
--   A：限定寵物的代碼放在 game_config 'cbt'.pet；還沒設定就不發、也不標記（之後再發）。　B：寵物寫回 pets、寵物箱加回 xmas_acct.box。
--   兩項各自在同一個交易裡「鎖住名單列 → 檢查還沒發 → 發放 → 寫入發放時間」，重複呼叫、同時呼叫都只會發一次。
-- 回傳 { ok, a（這次發了限定寵物）, a_wait（有資格但寵物還沒設定）, pets（這次補發的聖誕寵物）, boxes } 或 { ok:false, reason: guest }
create or replace function public._cbt_grant(p_uid uuid, p_env text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    em text;
    pk text := (select gc.v ->> 'pet' from public.game_config gc where gc.k = 'cbt');
    r  public.cbt_roster;
    a  boolean := false; aw boolean := false; ps text[] := '{}'; bx integer := 0;
begin
    select lower(u.email) into em from auth.users u where u.id = p_uid and not coalesce(u.is_anonymous, false) and u.email is not null and u.email_confirmed_at is not null;
    if em is null then return jsonb_build_object('ok', false, 'reason', 'guest'); end if;
    if p_env not in ('prod', 'beta') then raise exception 'bad env'; end if;
    for r in select * from public.cbt_roster c where c.email = em and c.google and c.skip is null order by c.frozen_at, c.user_id for update loop
        if r.days > 0 and r.cbt_at is null and not a then
            if pk is null or pk = '' then aw := true;
            else
                insert into public.pets (user_id, env, k, src) values (p_uid, p_env, pk, 'cbt') on conflict do nothing;
                update public.cbt_roster set cbt_at = now(), cbt_to = p_uid where user_id = r.user_id;
                a := true;
            end if;
        end if;
        if r.xmas_at is null and (cardinality(r.pets) > 0 or r.boxes > 0) then
            insert into public.pets (user_id, env, k, src) select p_uid, p_env, k, 'cbt-xmas' from unnest(r.pets) k on conflict do nothing;
            if r.boxes > 0 then
                insert into public.xmas_acct as x (user_id, env, box) values (p_uid, p_env, r.boxes) on conflict (user_id, env) do update set box = x.box + excluded.box, updated_at = now();
            end if;
            update public.cbt_roster set xmas_at = now(), xmas_to = p_uid where user_id = r.user_id;
            ps := ps || r.pets; bx := bx + r.boxes;
        end if;
    end loop;
    if a or cardinality(ps) > 0 or bx > 0 then
        insert into public.audit_log (actor, action, target, detail) values (null, 'cbt_grant', p_uid, jsonb_build_object('a', a, 'pets', ps, 'boxes', bx, 'env', p_env));
    end if;
    return jsonb_build_object('ok', true, 'a', a, 'a_wait', aw and not a, 'pets', to_jsonb(ps), 'boxes', bx);
end $$;
revoke execute on function public._cbt_roster_freeze(date, text), public._cbt_roster_stat(), public._cbt_grant(uuid, text) from public, anon, authenticated;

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
        'dyes', 'title_owned', 'title_worn', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily', 'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'enh_items',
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

-- 備份：把會被重置清掉的資料表（加上 profiles）整份存進 backup.season_snapshot。回傳 { snap, ep, counts }
create or replace function public._season_backup(p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    sn bigint := nextval('backup.season_snap_seq');
    ep integer := public._epoch(false);
    sc jsonb := public._season_scope();
    t  text;
    n  integer;
    cnt jsonb := '{}'::jsonb;
begin
    if jsonb_array_length(sc -> 'unknown') > 0 or jsonb_array_length(sc -> 'both') > 0 then
        raise exception '重置範圍沒有涵蓋所有資料表：沒歸類 %、重複歸類 %（到 _season_scope 登記）', sc -> 'unknown', sc -> 'both';
    end if;
    for t in select x from jsonb_array_elements_text((sc -> 'wipe') || '["profiles"]'::jsonb) x where x not in (select jsonb_array_elements_text(sc -> 'gone')) loop
        execute format('insert into backup.season_snapshot (snap, ep, note, tbl, row) select $1, $2, $3, %L, to_jsonb(x) from public.%I x', t, t) using sn, ep, p_note;
        get diagnostics n = row_count;
        if n > 0 or t in ('profiles', 'saves', 'save_backups', 'runs', 'run_firsts', 'clear_records', 'mails') then cnt := cnt || jsonb_build_object(t, n); end if;
    end loop;
    return jsonb_build_object('snap', sn, 'ep', ep, 'counts', cnt);
end $$;

-- 正式重置。p_confirm 必須是 'RESET EPOCH <目前世代>'（例如 'RESET EPOCH 1'），避免誤執行。
-- 同一個交易裡：鎖住世代 → 檢查範圍 → 備份 → 清除 → 世代 +1 → 寫營運紀錄。任何一步失敗都會整個復原。回傳 { ok, from, to, snap, counts, left }
-- 有封測獎勵資格名單這張表、名單卻是空的（還沒凍結）就拒絕：名單要用的寵物與登入資料，重置後就查不到了。
create or replace function public._season_reset(p_confirm text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    ep  integer;
    bk  jsonb;
    sc  jsonb;
    lst text;
    lf  jsonb := '{}'::jsonb;
    t   text;
    n   bigint;
begin
    ep := public._epoch(false);
    perform 1 from public.game_config where k = 'epoch' for update; -- 先鎖住：重置期間送來的存檔會等到重置完成，再被新世代拒收
    if p_confirm is distinct from 'RESET EPOCH ' || ep then
        raise exception '確認字串不符：請輸入 RESET EPOCH %', ep using errcode = '22023';
    end if;
    if to_regclass('public.cbt_roster') is not null and exists (select 1 from public.pets) and not exists (select 1 from public.cbt_roster) then
        raise exception '封測獎勵資格名單還沒凍結：先執行 _cbt_roster_freeze';
    end if;
    bk := public._season_backup('season reset ' || ep || ' -> ' || (ep + 1)); -- 範圍有沒歸類的資料表會在這裡報錯
    sc := public._season_scope();
    select string_agg(format('public.%I', x), ', ') into lst from jsonb_array_elements_text(sc -> 'wipe') x where x not in (select jsonb_array_elements_text(sc -> 'gone'));
    execute 'truncate table ' || lst; -- 一次清完：保留的資料表如果有外鍵指向被清除的表，這裡會報錯、整個復原
    update public.profiles set name = null, force_used = false where true;
    update public.game_config set v = to_jsonb(ep + 1), updated_at = now() where k = 'epoch';
    for t in select x from jsonb_array_elements_text(sc -> 'wipe') x where x not in (select jsonb_array_elements_text(sc -> 'gone')) loop -- 清完再數一次，回報給執行的人核對
        execute format('select count(*) from public.%I', t) into n;
        if n > 0 then lf := lf || jsonb_build_object(t, n); end if;
    end loop;
    insert into public.audit_log (actor, action, target, detail) values (null, 'season_reset', null, jsonb_build_object('from', ep, 'to', ep + 1, 'snap', bk -> 'snap', 'counts', bk -> 'counts', 'left', lf));
    return jsonb_build_object('ok', true, 'from', ep, 'to', ep + 1, 'snap', bk -> 'snap', 'counts', bk -> 'counts', 'left', lf);
end $$;

-- 只給 SQL Editor（postgres）用：玩家、GM 都不能從遊戲呼叫
revoke execute on function public._epoch(boolean), public._season_scope(), public._season_backup(text), public._season_reset(text) from public, anon, authenticated;
