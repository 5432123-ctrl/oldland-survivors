-- OLDLAND Survivors 資料庫更新：v1.7.0 傳奇降臨。由 tools/gen-patch-v170.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。前提：patch-v1.7.0.sql 已執行。
-- runs 多一欄 cv（之後開始的場次記錄用戶端版本）；game_config 'awaken' 加上 gm_v = 119（還沒更新的舊版用戶端不能被指定）；
-- gm_legend_list 回報 old、gm_legend_set 對舊版用戶端回 old；legend_fire 的廣播多帶觸發情境 m（now｜fate）。
-- 不改任何存檔、信件、既有場次或開關；正式站的 GM 指定開關由 patch-v1.7.0-open.sql 另外開啟。回退：執行 supabase/patch-v1.7.0-rollback.sql。
begin;
alter table public.runs add column if not exists cv integer; -- 這一場開始時用戶端的快取版本（index.html 的 ?v=；run_start 寫入）。還沒更新、不認得傳奇事件的舊版用戶端不能被指定（game_config 'awaken' 的 gm_v）
update public.game_config set v = v || '{"gm_v":119}'::jsonb where k = 'awaken' and not (v ? 'gm_v');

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
    insert into public.runs (user_id, dungeon, diff, cls, env, cv) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0)) returning id into rid; -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public.gm_legend_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    ch  text := coalesce(public._client() ->> 'ch', 'prod');
    c   jsonb := public._cfg();
    mv  integer := coalesce((public._aw_cfg() ->> 'gm_v')::integer, 0);
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('on', public._lg_on(), 'env', ch,
        'runs', coalesce((select jsonb_agg(jsonb_build_object('run', x.id, 'uid', x.user_id, 'name', coalesce(x.name, '（未命名）'), 'role', x.role, 'cls', x.cls,
                'jl', coalesce((public._job_lvxp(case when jsonb_typeof(x.data -> 'job') = 'object' then x.data -> 'job' -> x.cls end, c -> 'job') ->> 'lv')::integer, 1),
                'dg', x.dungeon, 'df', x.diff, 's', floor(extract(epoch from now() - x.started_at))::integer, 'ev', x.ev, 'old', coalesce(x.cv, 0) < mv) order by x.started_at desc)
            from (select distinct on (r.user_id) r.id, r.user_id, r.cls, r.dungeon, r.diff, r.started_at, r.settled_at, r.is_test, r.cv, p.name, p.role, s.data,
                         (select e.status || ':' || e.mode from public.legend_events e where e.run = r.id and e.status <> 'cancelled') as ev
                  from public.runs r join public.profiles p on p.id = r.user_id left join public.saves s on s.user_id = r.user_id
                  where r.env = ch and r.started_at > now() - interval '40 minutes' and not p.banned
                  order by r.user_id, r.started_at desc) x
            where x.settled_at is null and not x.is_test), '[]'::jsonb),
        'events', coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'run', y.run, 'name', coalesce(y.name, '（未命名）'), 'by', coalesce(y.byname, 'GM'), 'mode', y.mode, 'secs', y.secs, 'bc', y.bc,
                'st', y.st, 'at', y.created_at, 'fired', y.fired_at, 'dg', y.dungeon, 'df', y.diff, 't', y.t, 'form', y.form) order by y.id desc)
            from (select e.*, p.name, a.name as byname, case when e.status = 'pending' and r.settled_at is not null then 'expired' when e.status = 'pending' and r.id is null then 'expired' else e.status end as st
                  from public.legend_events e left join public.profiles p on p.id = e.user_id left join public.profiles a on a.id = e.actor left join public.runs r on r.id = e.run
                  where e.env = ch order by e.id desc limit 30) y), '[]'::jsonb));
end $$;

create or replace function public.gm_legend_set(p_run uuid, p_form text, p_secs integer, p_mode text, p_bc boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    env text := coalesce(public._client() ->> 'ch', 'prod');
    r   public.runs;
    sc  integer := least(greatest(coalesce(p_secs, 90), 30), 180);
    i   bigint;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if not public._lg_on() then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_form, '') <> 'dk' then return jsonb_build_object('ok', false, 'reason', 'form'); end if;
    if coalesce(p_mode, '') not in ('now', 'fate') then return jsonb_build_object('ok', false, 'reason', 'mode'); end if;
    select * into r from public.runs where id = p_run for update;
    if not found or r.settled_at is not null or r.is_test or r.env is distinct from env then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if coalesce(r.cv, 0) < coalesce((public._aw_cfg() ->> 'gm_v')::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'old'); end if; -- 舊版用戶端不認得傳奇事件：不對它發事件
    if exists (select 1 from public.profiles where id = r.user_id and banned) then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    if exists (select 1 from public.legend_events e where e.run = p_run and e.status <> 'cancelled') then return jsonb_build_object('ok', false, 'reason', 'dup'); end if;
    insert into public.legend_events (run, user_id, actor, env, form, secs, mode, bc, dungeon, diff)
        values (p_run, r.user_id, uid, env, p_form, sc, p_mode, coalesce(p_bc, true), r.dungeon, r.diff) returning id into i;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'legend_set', r.user_id, jsonb_build_object('id', i, 'run', p_run, 'form', p_form, 'secs', sc, 'mode', p_mode, 'bc', coalesce(p_bc, true), 'env', env));
    return jsonb_build_object('ok', true, 'id', i);
end $$;

create or replace function public.legend_fire(p_run uuid, p_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    r   public.runs;
    e   public.legend_events;
    bc  bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into e from public.legend_events where run = p_run and user_id = uid and status = 'pending' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into r from public.runs where id = p_run and user_id = uid;
    if not found or r.settled_at is not null or r.is_test then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
    if exists (select 1 from public.awaken_log l where l.run = p_run and l.claimed_at is not null) then return jsonb_build_object('ok', false, 'reason', 'used'); end if;
    update public.legend_events set status = 'fired', fired_at = now(), t = least(greatest(coalesce(p_t, 0), 0), floor(extract(epoch from now() - r.started_at))::integer + 5) where id = e.id;
    select * into p from public.profiles where id = uid;
    -- 廣播：GM 指定要廣播才發。正式站只有一般玩家上廣播（GM 與測試帳號不上），Beta 都上
    if e.bc and (p.role = 'player' or e.env = 'beta') then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data)
                values (e.env, 'aw', 'aw:' || p_run::text, uid, jsonb_build_object('n', coalesce(p.name, '勇者'), 'dg', r.dungeon, 'df', r.diff, 'f', e.form, 's', e.secs, 'r', p_run::text, 'm', e.mode)) -- m：觸發情境（now 受到召喚｜fate 絕境），只決定廣播文字；事件來源留在 legend_events 與 audit_log，不寫進廣播
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    return jsonb_build_object('ok', true, 'bc', bc);
end $$;
commit;
