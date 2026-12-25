-- 還原 patch-huntfair.sql（T-K04）：函式回到 20b7918、移除開關。可重複執行。
begin;
create or replace function public._hunt_close(p_uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare h record;
begin
    for h in select hr.run, hr.at, (r.id is null) as gone, r.settled_at, r.sup from public.hunt_runs hr left join public.runs r on r.id = hr.run
             where hr.user_id = p_uid and hr.closed_at is null order by hr.at for update of hr loop
        continue when not h.gone and h.settled_at is null and h.sup is null and h.at > now() - interval '2 hours';
        perform public._hunt_charge(h.run, public._hunt_el(h.at, h.run));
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
    used := coalesce(d.used_s, 0) + coalesce((select sum(public._hunt_el(hr.at, hr.run)) from public.hunt_runs hr
        where hr.user_id = p_uid and hr.env = p_env and hr.closed_at is null and hr.free and hr.day = td), 0)::integer;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, p_env), 'env', p_env, 'free_s', fs, 'used_s', least(used, fs), 'left_s', greatest(fs - used, 0),
        'reset', floor(extract(epoch from ((td + 1)::timestamp at time zone 'Asia/Taipei')) * 1000), 'now', floor(extract(epoch from now()) * 1000),
        'unl', public._hunt_mode(c, 'unl', p_role, p_env), 'runs', coalesce(d.runs, 0),
        'card', jsonb_build_object('on', coalesce(a.card_until > now(), false), 'until', case when a.card_until is not null then floor(extract(epoch from a.card_until) * 1000) end,
            'days', coalesce((c -> 'card' ->> 'days')::integer, 30), 'dia', coalesce((c -> 'card' ->> 'dia')::integer, 0)),
        'daily', jsonb_build_object('n', coalesce((c -> 'card' ->> 'dia')::integer, 0),
            'got', exists (select 1 from public.mcard_log l where l.user_id = p_uid and l.ev = 'daily' and l.day = td)));
end $$;
drop function if exists public._hunt_due(uuid, text, timestamptz, uuid);
update public.game_config set v = v - 'fair' where k = 'hunt';
commit;
