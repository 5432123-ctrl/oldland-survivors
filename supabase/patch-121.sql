-- OLDLAND Survivors 資料庫更新 v1.2.1：全服重啟的「停止副本入場」改由 GM 每次排定時設定。由 tools/gen-patch-121.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。不會改動任何存檔、帳號、資產或設定：
--   restarts 多一個欄位 lock_s（重啟前幾秒停止入場；舊紀錄是 null，照舊用 game_config 'restart' 的 lock 720）。
--   gm_restart_set 多一個參數 p_lock（分鐘，0～倒數；沒給 = 5，舊版 GM 介面照樣可用）；restart_state／gm_restart_list 回傳每次重啟的停止入場秒數。
--   變更的函式：_rs_lock、restart_state、gm_restart_set、gm_restart_list
begin;
alter table public.restarts add column if not exists lock_s integer; -- v1.2.1：重啟前幾秒停止副本入場（GM 每次設定；null = 舊紀錄，用 game_config 'restart' 的 lock）
drop function if exists public.gm_restart_set(text, integer, text, text, integer); -- v1.2.1：多了 p_lock（舊的 5 個參數呼叫照樣對應到新函式）
create or replace function public._rs_lock() returns bigint
language sql stable security definer set search_path = '' as $$
    select floor(extract(epoch from min(r.at)) * 1000)::bigint from public.restarts r
    where r.ch = public._client() ->> 'ch' and r.cancelled_at is null and r.at > now()
      and r.at <= now() + make_interval(secs => coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720)::double precision)
$$;

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen', 'min_v', g -> 'min_v',
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720)) end);
end $$;

create or replace function public.gm_restart_set(p_ch text, p_minutes integer, p_reason text, p_msg text, p_min_v integer default 0, p_lock integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    cfg jsonb;
    rs  text := btrim(coalesce(p_reason, ''));
    ms  text := btrim(coalesce(p_msg, ''));
    mv  integer := greatest(coalesce(p_min_v, 0), 0);
    lk  integer := coalesce(p_lock, least(5, p_minutes)); -- 沒給 = 5 分鐘（倒數比 5 分鐘短就是整段倒數）
    t   timestamptz;
    rid bigint;
    old bigint[];
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_ch is null or p_ch not in ('prod', 'beta') or p_minutes is null or p_minutes < 1 or p_minutes > 1440
       or rs = '' or char_length(rs) > 80 or char_length(ms) > 500 or mv > 999999 or lk < 0 or lk > p_minutes then
        return jsonb_build_object('ok', false, 'reason', 'bad');
    end if;
    select v into cfg from public.game_config where k = 'restart' for update; -- 排程一次一個：同時按下的兩個 GM 依序處理
    if p_ch = 'prod' and not coalesce((cfg ->> 'prod')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'prod_off'); end if;
    with x as (update public.restarts set cancelled_at = now(), cancelled_by = uid, cancel_why = 'replaced'
        where ch = p_ch and cancelled_at is null and at > now() returning id)
    select array_agg(id) into old from x;
    t := now() + make_interval(mins => p_minutes);
    insert into public.restarts (ch, at, reason, msg, min_v, lock_s, created_by) values (p_ch, t, rs, ms, mv, lk * 60, uid) returning id into rid;
    insert into public.audit_log (actor, action, detail) values (uid, 'restart_set',
        jsonb_build_object('id', rid, 'ch', p_ch, 'minutes', p_minutes, 'lock_min', lk, 'at', t, 'reason', rs, 'msg', ms, 'min_v', mv, 'replaced', coalesce(to_jsonb(old), '[]'::jsonb)));
    return jsonb_build_object('ok', true, 'id', rid, 'at', floor(extract(epoch from t) * 1000)::bigint, 'lock', lk * 60);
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
                'lock', coalesce(r.lock_s, (cfg ->> 'lock')::integer, 720), 'by', coalesce(p1.name, 'GM'), 'st', case when r.cancelled_at is not null then 'cancel' when r.at <= now() then 'done' else 'wait' end,
                'cat', floor(extract(epoch from r.cancelled_at) * 1000)::bigint, 'cby', p2.name, 'why', r.cancel_why) j
            from public.restarts r left join public.profiles p1 on p1.id = r.created_by left join public.profiles p2 on p2.id = r.cancelled_by
            order by r.id desc limit 40) t), '[]'::jsonb));
end $$;

revoke execute on function public._client(), public._rs_now(text), public._rs_stale(), public._rs_lock(), public.restart_state(text),
    public.gm_restart_set(text, integer, text, text, integer, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() from public, anon, authenticated;
grant execute on function public.restart_state(text) to anon, authenticated;
grant execute on function public.gm_restart_set(text, integer, text, text, integer, integer), public.gm_restart_cancel(bigint), public.gm_restart_list() to authenticated;
commit;
