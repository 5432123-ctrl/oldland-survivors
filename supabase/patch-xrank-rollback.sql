-- 還原 patch-xrank.sql：四個既有函式回到套用前、移除排行榜的函式與設定（排行榜的資料表、已經發出的獎勵與信件保留，不刪資料）
-- 由 tools/gen-patch-xrank.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：先套內測服＋Beta 共用的 odnhsczwyzajolgubmgg；公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人驗收後再套（需要是 v1.25.7 的資料庫）。
-- 不動玩家存檔、裝備、掉落設定與既有的貢獻紀錄；正式站的開關是 off（不會發任何排名獎勵）。不要在世界 BOSS 活動進行中套用。

begin;
create or replace function public._xmas_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; b jsonb := public._xmas_cfg() -> 'boss'; lc jsonb := public._cfg(); n integer := 0; ins integer; pts integer; bx integer;
    pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer; bc bigint;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found or e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    for r in select y from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y) loop
        tier := least(greatest(coalesce((r ->> 'tier')::integer, 0), 0), 3);
        select * into j from public.wb_joins where ev = p_ev and slot = (r ->> 'slot')::integer;
        continue when not found;
        -- 藥水：和血月古龍一樣由伺服器在結算時處理（正式站從存檔扣，Beta 只記錄）
        pu := public._pots_max(null, r -> 'pots', lc);
        if pu <> '{}'::jsonb then
            if e.env = 'prod' then
                pt := '{}'::jsonb;
                select data, rev into sd, srv from public.saves where user_id = j.user_id for update;
                if found then
                    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
                        continue when pn <= 0;
                        put := public._bag_take(sd, pk, pn); sd := put -> 'd'; pn := (put ->> 'n')::integer;
                        if pn > 0 then pt := pt || jsonb_build_object(pk, pn); end if;
                    end loop;
                    if pt <> '{}'::jsonb then
                        update public.saves set data = sd, rev = srv + 1, updated_at = now() where user_id = j.user_id;
                        perform public._econ(j.user_id, (select jsonb_object_agg('pot_use:' || t.key || '|xmas', t.value) from jsonb_each(pt) t));
                    end if;
                end if;
                pu := pt;
            end if;
            update public.wb_joins set pots = pu where ev = p_ev and user_id = j.user_id;
        end if;
        continue when tier < 1;
        pts := greatest(coalesce(public._at(case when res = 'win' then b -> 'pts' else b -> 'fpts' end, tier), 0), 0)::integer;
        bx := case when res = 'win' then 1 else 0 end;
        insert into public.xmas_boss_log (ev, user_id, tier, score, pts, box, stat) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), pts, bx,
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'downs', r -> 'downs', 'act', r -> 'act', 'bell', r -> 'bell')) on conflict do nothing;
        get diagnostics ins = row_count;
        continue when ins = 0;
        insert into public.xmas_acct as a (user_id, env, pts, box) values (j.user_id, e.env, pts, bx)
            on conflict (user_id, env) do update set pts = a.pts + excluded.pts, box = a.box + excluded.box, updated_at = now();
        insert into public.xmas_log (user_id, env, ev, n, ref) values (j.user_id, e.env, 'boss', pts, jsonb_build_object('ev', p_ev, 'tier', tier, 'box', bx, 'res', res));
        n := n + 1;
    end loop;
    if res = 'win' and n > 0 then
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (case when e.env = 'beta' then 'beta' else 'prod' end, 'xmas', 'xmasb:' || p_ev::text, null,
                jsonb_build_object('b', 1, 'c', n, 't', least(greatest(coalesce(floor((p_result ->> 't')::numeric), 0), 0), 86400)::integer)) on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', '[]'::jsonb, 'n_rw', n), ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', null, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'boss', 'xmas', 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', null, 'beams', '[]'::jsonb, 'n', n, 'bc', bc);
end $$;

create or replace function public._xmas_sched(p_env text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare xc jsonb := public._xmas_cfg(); t timestamptz;
begin
    if coalesce(xc -> 'on' ->> p_env, 'off') = 'off' or public._xmas_ph(xc) <> 1 then return; end if;
    t := public._xmas_boss_t(now(), p_env);
    if t is not null and t - now() < interval '10 minutes' and t > now() - interval '4 minutes' then
        insert into public.wb_events (env, kind, t0, cfg) values (p_env, 'xmas', t, public._xmas_sim(p_env)) on conflict (env, t0) do nothing;
    end if;
end $$;

create or replace function public.xmas_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); env0 text; ph integer; a public.xmas_acct; tr public.xmas_tree; pv jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role); pv := public._pet_view(uid, env0); ph := public._xmas_ph(xc);
    if not public._xmas_on(p.role, env0) or ph not in (1, 2) then return jsonb_build_object('ok', true, 'on', false, 'pets', pv); end if;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0;
    select * into tr from public.xmas_tree x where x.env = env0;
    return jsonb_build_object('ok', true, 'on', true, 'ph', ph, 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        't0', floor(extract(epoch from (xc ->> 't0')::timestamptz) * 1000), 't1', floor(extract(epoch from (xc ->> 't1')::timestamptz) * 1000), 't2', floor(extract(epoch from (xc ->> 't2')::timestamptz) * 1000),
        'orn', coalesce(a.orn, 0), 'pts', coalesce(a.pts, 0), 'got', coalesce(a.got, 0), 'given', coalesce(a.given, 0), 'box', coalesce(a.box, 0), 'buys', coalesce(a.buys, '{}'::jsonb),
        'tree', jsonb_build_object('total', coalesce(tr.total, 0), 'goal', coalesce((xc ->> 'goal')::bigint, 0), 'st', xc -> 'st', 'stage', public._xmas_stage(xc, coalesce(tr.total, 0)), 'done', tr.done_at is not null),
        'drop', xc -> 'drop', 'shop', xc -> 'shop', 'pick', xc -> 'pick',
        'boss', jsonb_build_object('at', floor(extract(epoch from public._xmas_boss_t(now(), env0)) * 1000), 'pts', xc -> 'boss' -> 'pts',
            'wins', (select count(*) from public.xmas_boss_log l join public.wb_events w on w.id = l.ev where l.user_id = uid and w.env = env0 and l.box > 0)),
        'pets', pv, 'tester', env0 = 'beta' and p.role in ('tester', 'gm'));
end $$;

create or replace function public.xmas_test(p_what text, p_n integer default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); wc jsonb := public._wb_cfg(); e uuid; goal bigint := coalesce((xc ->> 'goal')::bigint, 0); v integer; span integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' or not public._xmas_on(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_what = 'boss' then
        if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
        if public._wb_mode('beta') = 'off' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
        perform pg_advisory_xact_lock(7742006);
        if public._wb_cur('beta') is not null then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
        v := least(greatest(coalesce(p_n, 60), 20), 900);
        span := v + 30 + 25 + coalesce((public._xmas_sim('beta') ->> 'limit')::integer, 900) + 120;
        if public._wb_next(now(), 'beta') - make_interval(secs => coalesce((wc ->> 'pre')::integer, 3600)) < now() + make_interval(secs => span)
            or coalesce(public._xmas_boss_t(now(), 'beta') - interval '15 minutes' < now() + make_interval(secs => span), false) then
            return jsonb_build_object('ok', false, 'reason', 'soon');
        end if;
        insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + make_interval(secs => v),
            public._xmas_sim('beta') || jsonb_build_object('gather', 30, 'bots', least(greatest(coalesce((xc -> 'boss' ->> 'testBots')::integer, 0), 0), 45)), uid) returning id into e;
        insert into public.audit_log (actor, action, target, detail) values (uid, 'xmas_test', uid, jsonb_build_object('what', 'boss', 'ev', e, 'in', v));
        return jsonb_build_object('ok', true, 'id', e);
    elsif p_what = 'tree' then
        v := least(greatest(coalesce(p_n, 0), 0), (goal * 2)::integer);
        insert into public.xmas_tree as t (env, total, done_at) values ('beta', v, case when goal > 0 and v >= goal then now() end)
            on conflict (env) do update set total = excluded.total, done_at = case when goal > 0 and excluded.total >= goal then coalesce(t.done_at, now()) end;
    elsif p_what in ('orn', 'pts', 'box') then
        v := least(greatest(coalesce(p_n, 0), 1), case when p_what = 'box' then 20 else 5000 end);
        insert into public.xmas_acct as a (user_id, env, orn, pts, box) values (uid, 'beta', case when p_what = 'orn' then v else 0 end, case when p_what = 'pts' then v else 0 end, case when p_what = 'box' then v else 0 end)
            on conflict (user_id, env) do update set orn = a.orn + excluded.orn, pts = a.pts + excluded.pts, box = a.box + excluded.box, updated_at = now();
    elsif p_what = 'reset' then
        delete from public.xmas_acct a where a.user_id = uid and a.env = 'beta';
        delete from public.pet_use a where a.user_id = uid and a.env = 'beta';
        delete from public.pets a where a.user_id = uid and a.env = 'beta';
    else
        return jsonb_build_object('ok', false, 'reason', 'what');
    end if;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, 'beta', 'test', coalesce(v, 0), jsonb_build_object('what', p_what));
    return jsonb_build_object('ok', true);
end $$;

drop function if exists public.xmas_rank(), public.xmas_rbox_open(integer), public._xmas_rank_try(text), public._xmas_rank_calc(text), public._xmas_rank_evs(text), public._xmas_rank_rw(integer), public._xmas_rank_txt(jsonb);
update public.game_config set v = v - 'rank' where k = 'xmas';
commit;
