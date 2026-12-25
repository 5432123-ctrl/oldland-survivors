-- v1.25.3（T-K04）：自動狩獵新的扣時規則上線。兩個資料庫各套一次：共用庫（內測服＋Beta）、公開測試服。可重複執行。
-- 內容＝patch-huntfair.sql（由 tools/gen-patch-huntfair.mjs 產生）＋把開關 hunt.fair 打開。只換三個函式與這一個設定，不動存檔、信件、月卡、已扣的時間。
-- 新舊用戶端都相容（沒有新增 RPC 參數），不提高最低版本、不重啟。
-- 還原：只關新規則＝release-1253-rollback.sql；連函式一起還原＝再套 patch-huntfair-rollback.sql。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.3 自動狩獵扣時規則', true);
create or replace function public._hunt_due(p_uid uuid, p_env text, p_at timestamptz, p_run uuid) returns integer
language plpgsql stable security definer set search_path = '' as $$
declare
    el integer := public._hunt_el(p_at, p_run);
    r  public.runs;
    pt integer;
begin
    if not public._hunt_mode(public._hunt_cfg(), 'fair', (select pr.role from public.profiles pr where pr.id = p_uid), p_env) then return el; end if;
    select * into r from public.runs where id = p_run;
    if not found or (r.settled_at is null and r.sup is null and p_at > now() - interval '2 hours') then return el; end if;
    if coalesce(r.play_s, 0) > 0 then return least(el, r.play_s); end if;
    pt := floor(greatest(public._jnum(r.prog -> 't'), 0))::integer;
    if coalesce(pt, 0) > 0 then return least(el, pt); end if;
    if r.last_at is null and coalesce(jsonb_array_length(r.loot), 0) = 0 and r.elites = 0 and r.kings = 0 and r.lords = 0 then return least(el, 180); end if;
    return el;
end $$;
revoke all on function public._hunt_due(uuid, text, timestamptz, uuid) from public, anon, authenticated;
create or replace function public._hunt_close(p_uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare h record;
begin
    for h in select hr.run, hr.at, hr.env, (r.id is null) as gone, r.settled_at, r.sup from public.hunt_runs hr left join public.runs r on r.id = hr.run
             where hr.user_id = p_uid and hr.closed_at is null order by hr.at for update of hr loop
        continue when not h.gone and h.settled_at is null and h.sup is null and h.at > now() - interval '2 hours';
        perform public._hunt_charge(h.run, public._hunt_due(p_uid, h.env, h.at, h.run));
    end loop;
end $$;
create or replace function public._hunt_view(p_uid uuid, p_role text, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._hunt_cfg();
    td   date := (now() at time zone 'Asia/Taipei')::date;
    fs   integer := greatest(coalesce((c ->> 'free_s')::integer, 0), 0);
    used integer;
    a    public.hunt_acct;
    d    public.hunt_day;
begin
    select * into a from public.hunt_acct where user_id = p_uid and env = p_env;
    select * into d from public.hunt_day where user_id = p_uid and env = p_env and hunt_day.day = td;
    used := coalesce(d.used_s, 0) + coalesce((select sum(public._hunt_due(p_uid, hr.env, hr.at, hr.run)) from public.hunt_runs hr
        where hr.user_id = p_uid and hr.env = p_env and hr.closed_at is null and hr.free and hr.day = td), 0)::integer;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, p_env), 'env', p_env, 'free_s', fs, 'used_s', least(used, fs), 'left_s', greatest(fs - used, 0),
        'reset', floor(extract(epoch from ((td + 1)::timestamp at time zone 'Asia/Taipei')) * 1000), 'now', floor(extract(epoch from now()) * 1000),
        'unl', public._hunt_mode(c, 'unl', p_role, p_env), 'runs', coalesce(d.runs, 0),
        'card', jsonb_build_object('on', coalesce(a.card_until > now(), false), 'until', case when a.card_until is not null then floor(extract(epoch from a.card_until) * 1000) end,
            'days', coalesce((c -> 'card' ->> 'days')::integer, 30), 'dia', coalesce((c -> 'card' ->> 'dia')::integer, 0)),
        'daily', jsonb_build_object('n', coalesce((c -> 'card' ->> 'dia')::integer, 0),
            'got', exists (select 1 from public.mcard_log l where l.user_id = p_uid and l.ev = 'daily' and l.day = td)));
end $$;
update public.game_config set v = jsonb_set(v, '{fair}', '{"prod":"off","beta":"all"}'::jsonb) where k = 'hunt' and not v ? 'fair';
update public.game_config set v = jsonb_set(v, '{fair}', '{"prod":"all","beta":"all"}'::jsonb), updated_at = now() where k = 'hunt';
commit;
select v as hunt, (select string_agg(p.proname || '=' || left(md5(replace(p.prosrc, chr(13), '')), 8), ' ' order by p.proname) from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('_hunt_close', '_hunt_due', '_hunt_view')) as fn from public.game_config where k = 'hunt';
