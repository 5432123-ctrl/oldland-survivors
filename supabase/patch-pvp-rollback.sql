-- OLDLAND Survivors 資料庫更新：非同步 PVP 競技場＋通用稱號收藏的還原。由 tools/gen-patch-pvp.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。
-- 兩站都關閉、移除排程與函式、gm_ops_set 回到套用前；pvp_*／title_* 資料表與 game_config 'pvp'／'titles' 保留（排行榜、戰績、領獎紀錄、稱號收藏都不刪）。
-- 之後重新套用 patch-pvp.sql 會接續原本的資料；開關維持關閉，要再開由人決定。
begin;
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), updated_at = now() where k in ('pvp', 'titles');
do $$
begin
    if to_regnamespace('cron') is not null then perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'pvp-tick'; end if;
end $$;
drop function if exists public._pvp_card(p_uid uuid, p_env text);
drop function if exists public._pvp_cfg();
drop function if exists public._pvp_cls(p_d jsonb, p_cfg jsonb);
drop function if exists public._pvp_cron();
drop function if exists public._pvp_econ(p_env text, p_role text, p_m jsonb);
drop function if exists public._pvp_expire(p_id uuid);
drop function if exists public._pvp_lcfg(p_uid uuid);
drop function if exists public._pvp_lock(p_env text);
drop function if exists public._pvp_mode(p_env text);
drop function if exists public._pvp_num(p_c jsonb, p_k text, p_def numeric, p_lo numeric, p_hi numeric);
drop function if exists public._pvp_on(p_role text);
drop function if exists public._pvp_rl(p_uid uuid, p_k text, p_max integer);
drop function if exists public._pvp_role_ok(p_env text, p_role text);
drop function if exists public._pvp_roles(p_env text);
drop function if exists public._pvp_row(b pvp_battles);
drop function if exists public._pvp_see(p_env text, p_role text);
drop function if exists public._pvp_settle(p_id uuid, p_res jsonb, p_rep text, p_bad text);
drop function if exists public._pvp_snap(p_uid uuid, p_env text);
drop function if exists public._pvp_sweep();
drop function if exists public._pvp_targets(p_env text, p_uid uuid);
drop function if exists public._pvp_tick(p_env text);
drop function if exists public._pvp_timeouts(p_env text);
drop function if exists public._pvp_week_rows(p_env text, p_wk date);
drop function if exists public._pvp_week_settle(p_env text, p_wk date);
drop function if exists public._title_cfg();
drop function if exists public._title_grant(p_uid uuid, p_env text, p_code text, p_days integer, p_src text, p_ref text);
drop function if exists public._title_live(p_uid uuid, p_env text);
drop function if exists public._title_mode(p_env text);
drop function if exists public._title_on(p_role text);
drop function if exists public._title_tok(p_env text, p_name text, p_code text, p_day date);
drop function if exists public.gm_pvp_drop(p_env text, p_name text, p_reason text);
drop function if exists public.gm_pvp_keep(p_id uuid, p_on boolean);
drop function if exists public.gm_pvp_recent(p_env text, p_n integer);
drop function if exists public.gm_pvp_week(p_env text, p_wk date, p_dry boolean);
drop function if exists public.gm_title_give(p_name text, p_code text, p_days integer, p_note text);
drop function if exists public.gm_title_list(p_name text);
drop function if exists public.pvp_board(p_off integer);
drop function if exists public.pvp_list(p_kind text, p_before timestamp with time zone);
drop function if exists public.pvp_replay(p_id uuid);
drop function if exists public.pvp_result(p_id uuid);
drop function if exists public.pvp_start(p_name text, p_key text);
drop function if exists public.pvp_state();
drop function if exists public.pvp_submit(p_id uuid, p_inp text, p_claim jsonb);
drop function if exists public.pvp_svc(p_what text, p_arg jsonb);
drop function if exists public.pvp_test_reset();
drop function if exists public.title_list();
drop function if exists public.title_show_ok(p_q jsonb);
drop function if exists public.title_tok();
drop function if exists public.title_wear(p_code text);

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
                    vc := vc || to_jsonb(public._voice_lk(x, rk) || ':' || coalesce(public._voice_api('DeleteRoom', public._voice_lk(x, rk), jsonb_build_object('room', public._voice_lk(x, rk)))::text, 'nokey'));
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
revoke execute on function public.gm_ops_set(text, text, jsonb, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.gm_ops_set(text, text, jsonb, text, text, jsonb) to authenticated;
commit;
