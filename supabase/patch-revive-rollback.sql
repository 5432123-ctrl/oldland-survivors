-- 還原 patch-revive.sql：移除復活的函式與設定，三個既有函式回到套用前（新增的欄位保留，不刪資料）
-- 由 tools/gen-patch-revive.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要先套過 patch-forge.sql）。公開測試服 hgtxlzpjnnsxakbiwycr 等正式公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off，內測服的倒下流程不變。

begin;
drop function if exists public.run_revive(uuid, integer, integer);
drop function if exists public.revive_info();
drop function if exists public._rv_rule(text);
delete from public.game_config where k = 'revive';
create or replace function public._run_obs(p_uid uuid, p_run uuid, p_c jsonb, p_sum jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    r public.runs;
    c jsonb := null;
begin
    begin
        select * into r from public.runs where id = p_run;
        if not found then return; end if;
        if jsonb_typeof(p_c) = 'object' and octet_length(p_c::text) <= 8000 then c := p_c; end if;
        insert into public.run_obs (run, user_id, env, role, cv, pv, dungeon, diff, cls, tf, started_at, outcome, play_s, elites, kings, lords,
                                    gold, clear, stones, loot, pots, potgold, jobxp, job_lv, c)
            values (r.id, p_uid, r.env, (select pp.role from public.profiles pp where pp.id = p_uid), r.cv, r.pv, r.dungeon, r.diff, r.cls, r.tf, r.started_at, r.outcome, r.play_s,
                    r.elites, r.kings, r.lords,
                    nullif(p_sum ->> 'gold', '')::numeric, coalesce(nullif(p_sum ->> 'clear', '')::numeric, 0) + coalesce(nullif(p_sum ->> 'first', '')::numeric, 0),
                    nullif(p_sum ->> 'stones', '')::integer, r.loot, p_sum -> 'pots', nullif(p_sum ->> 'potgold', '')::numeric,
                    nullif(p_sum -> 'job' ->> 'xp', '')::numeric, nullif(p_sum -> 'job' ->> 'lv1', '')::integer, c)
            on conflict (run) do nothing;
        if random() < 0.02 then delete from public.run_obs where at < now() - interval '120 days'; end if;
    exception when others then null;
    end;
end $$;

create or replace function public._sfirst(p_run public.runs, p_min integer) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
    pr public.profiles;
    ev text := case when coalesce(p_run.env, 'prod') = 'beta' then 'beta' else 'prod' end;
    sc integer;
    n  integer;
    i  bigint;
begin
    begin
        if p_run.lord_at is null or p_run.started_at is null then return null; end if;
        sc := floor(extract(epoch from p_run.lord_at - p_run.started_at))::integer;
        if sc < greatest(coalesce(p_min, 0), 1) then return null; end if;
        select * into pr from public.profiles where id = p_run.user_id;
        if not found or pr.banned or (pr.role <> 'player' and ev <> 'beta') then return null; end if;
        insert into public.dg_sfirst (env, dungeon, diff, user_id, name, cls, secs, run)
            values (ev, p_run.dungeon, p_run.diff, p_run.user_id, coalesce(pr.name, '勇者'), coalesce(p_run.cls, ''), sc, p_run.id)
            on conflict do nothing;
        get diagnostics n = row_count;
        if n = 0 then return null; end if;
        insert into public.world_bc (env, kind, ukey, user_id, data)
            values (ev, 'sfirst', 'sf:' || ev || ':' || p_run.dungeon || ':' || p_run.diff, p_run.user_id,
                jsonb_build_object('dg', p_run.dungeon, 'df', p_run.diff, 't', sc, 'c', coalesce(p_run.cls, ''), 'n', coalesce(pr.name, '勇者')))
            on conflict (ukey) do nothing returning id into i;
        return i;
    exception when others then return null;
    end;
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

revoke execute on function public._run_obs(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._sfirst(public.runs, integer) from public, anon, authenticated;
revoke execute on function public.submit_clear(text, integer, integer, text) from public, anon;
grant execute on function public.submit_clear(text, integer, integer, text) to authenticated;
commit;
