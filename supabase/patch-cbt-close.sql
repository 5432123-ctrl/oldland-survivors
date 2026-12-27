-- 封測自動關服（T-CLOSE）：伺服器時間到就進入維護，之後自動保存紀錄與資格名單。不刪檔。
-- 由 tools/gen-patch-cbt-close.mjs 產生，請勿手動修改。可以重複執行。先套 patch-fin.sql、patch-cbt-end.sql。
-- 套用後什麼都不會發生：要另外執行 _cbt_close_set 才會排定。
begin;
alter table public.restarts add column if not exists kind text;
alter table public.restarts add column if not exists show_s integer;
create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
    sn timestamptz;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now()
        and (x.show_s is null or x.at <= now() + make_interval(secs => x.show_s)) order by x.at limit 1; -- show_s：還沒到公布時間的排程不回傳（時間到了照樣由伺服器執行）
    select min(x.at - make_interval(secs => x.show_s)) into sn from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now()
        and x.show_s is not null and x.at > now() + make_interval(secs => x.show_s);
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen',
        'min_v', greatest((g ->> 'min_v')::integer, public._seat_minv(c0)), -- 單一操作權開啟時要求的版本（只提示舊版用戶端更新，不影響結算：見 _seat_minv）
        'flow', public._flow_now(), -- 全遊戲共用的尖峰流量等級（0 正常／1 繁忙／2 過載；見 @flow）：舊版用戶端忽略
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'soon', floor(extract(epoch from sn) * 1000)::bigint, -- 下一個倒數開始公布的時間（用戶端在那一刻再問一次，不必等下一輪輪詢）；沒有 = null
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg, 'kind', r.kind,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;
create or replace function public._maint_now(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('id', r.id, 'site', r.ch, 'since', floor(extract(epoch from r.at) * 1000)::bigint, 'eta', floor(extract(epoch from r.maint_eta) * 1000)::bigint,
        'reason', r.reason, 'msg', r.msg, 'kind', r.kind)
    from public.restarts r
    where r.maint_eta is not null and r.cancelled_at is null and r.ended_at is null and r.at <= now() and (r.ch = 'prod' or (r.ch = 'beta' and p_ch = 'beta'))
    order by (r.ch = 'prod') desc, r.at desc limit 1
$$;
-- @cbtclose-begin ───────────────────────── 封測自動關服（T-CLOSE，2026-12-27） ─────────────────────────
-- 封測結束當晚不需要 GM 操作。關服本身就是一筆停機維護（restarts，kind = 'cbt'）：時間到（at <= now()）立刻生效，由伺服器時間決定，
--   不依賴任何排程、GM 的瀏覽器或玩家的時鐘——重新整理、改本機時間、舊版用戶端都一樣被 _ops_gate／_rs_stale 擋下。
--   show_s 秒前 restart_state 才開始公布倒數（關服前 10 分鐘）。
-- 收尾工作由 pg_cron 每分鐘呼叫 _cbt_close_tick()（做完自己移除排程）：
--   關服前：黑化聖誕老人與排行榜都結算完成，才自動設定村莊的集合合照演出（_fin_sch；沒結算完就不演出，不影響關服）。
--   關服後：等 10 分鐘讓中斷的場次結算、存檔送達，再確認活動都已結算 → 保存最終紀錄（_cbt_rec_freeze）→ 凍結資格名單（_cbt_roster_freeze）。
--   活動 30 分鐘後還沒結算完：先凍結一份名單（partial_at），之後每分鐘再確認，結算完成時重新凍結成最終版。
--   任何一步出錯：那一步整個復原、記下錯誤，下一分鐘重試。
-- 完整備份由 VPS 的 oldland-cbtclose.sh 做（讀這裡的狀態，名單凍結之後才備份）；異常由 VPS 送 Telegram。
-- **不會刪檔**：這一段沒有任何地方呼叫 _season_reset，也不清除、不修改玩家資料。結束維護（正式開服）也不會自動發生。
-- 狀態：game_config 'cbt_close' = { ch, rid, at, eta, show, freeze, from, st: wait｜closed｜frozen｜cancel｜ended, fin, partial_at, frozen_at, rec, roster, err, nerr }
create or replace function public._cbt_close_row(p_ch text, p_at timestamptz, p_eta timestamptz, p_show integer) returns bigint
language sql volatile security definer set search_path = '' as $$
    insert into public.restarts (ch, at, reason, msg, min_v, lock_s, created_by, maint_eta, kind, show_s)
    values (p_ch, p_at, '刪檔封測結束',
        '刪檔封測在 ' || to_char(p_at at time zone 'Asia/Taipei', 'FMMM/FMDD HH24:MI') || ' 結束，感謝每一位冒險者。' || chr(10)
        || '參加過封測、並在結束前完成 Google 帳號綁定的玩家，保有封測獎勵資格。' || chr(10)
        || '預計 ' || to_char(p_eta at time zone 'Asia/Taipei', 'FMMM/FMDD') || ' 中午 ' || to_char(p_eta at time zone 'Asia/Taipei', 'HH24:MI') || ' 正式開服。',
        0, 0, null, p_eta, 'cbt', p_show) returning id
$$;

-- 排定（只給 SQL Editor）。p_freeze = false：只關服、不保存紀錄與名單（Beta 演練用）。重複執行＝取代上一次還沒開始的排程。
--   select public._cbt_close_set('prod', '2026-12-27 22:00+08', '2026-12-31 12:00+08', true, 'CLOSE CBT');
create or replace function public._cbt_close_set(p_ch text, p_at timestamptz, p_eta timestamptz, p_freeze boolean, p_confirm text, p_show integer default 600, p_from date default '2026-12-16') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare rid bigint; v0 jsonb;
begin
    if p_confirm is distinct from 'CLOSE CBT' then raise exception '確認字串不符：請輸入 CLOSE CBT' using errcode = '22023'; end if;
    if p_ch is null or p_ch not in ('prod', 'beta') or p_at is null or p_at < now() + interval '30 seconds' or p_eta is null or p_eta <= p_at or p_freeze is null or p_show is null or p_show < 30 then raise exception '參數不對' using errcode = '22023'; end if;
    if public._maint_now(p_ch) is not null then raise exception '這一站已經在維護中'; end if;
    if p_freeze and p_ch <> 'prod' then raise exception '只有正式站可以凍結名單'; end if;
    perform 1 from public.game_config where k = 'restart' for update; -- 和 gm_restart_set 同一把鎖
    update public.restarts set cancelled_at = now(), cancel_why = 'reset' where ch = p_ch and kind = 'cbt' and cancelled_at is null and at > now();
    rid := public._cbt_close_row(p_ch, p_at, p_eta, p_show);
    v0 := jsonb_build_object('ch', p_ch, 'rid', rid, 'at', p_at, 'eta', p_eta, 'show', p_show, 'freeze', p_freeze, 'from', p_from, 'st', 'wait');
    insert into public.game_config (k, v) values ('cbt_close', v0) on conflict (k) do update set v = excluded.v, updated_at = now();
    insert into public.audit_log (actor, action, detail) values (null, 'cbt_close_set', v0);
    if to_regprocedure('cron.schedule(text,text,text)') is not null then
        execute 'select cron.schedule($1, $2, $3)' using 'cbt-close', '* * * * *', 'select public._cbt_close_tick()';
    end if;
    return jsonb_build_object('ok', true) || v0;
end $$;

-- 取消還沒開始的關服（只給 SQL Editor）。已經開始的維護用 GM 面板「結束維護」
create or replace function public._cbt_close_cancel() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c jsonb; n integer;
begin
    select v into c from public.game_config where k = 'cbt_close' for update;
    update public.restarts set cancelled_at = now(), cancel_why = 'cbt_cancel' where id = (c ->> 'rid')::bigint and cancelled_at is null and at > now();
    get diagnostics n = row_count;
    if n > 0 then
        update public.game_config set v = v || '{"st":"cancel"}'::jsonb, updated_at = now() where k = 'cbt_close';
        if coalesce((c ->> 'fin')::boolean, false) then perform public._fin_sch(c ->> 'ch', null); end if;
        insert into public.audit_log (actor, action, detail) values (null, 'cbt_close_cancel', c);
    end if;
    return jsonb_build_object('ok', n > 0);
end $$;

-- 活動結算好了沒（唯讀）：{ ok, wb 還沒結束的世界 BOSS 場次, rank 排行榜還沒鎖榜 }
create or replace function public._cbt_close_ready(p_ch text) returns jsonb
language sql stable security definer set search_path = '' as $$
    with x as (select (select count(*) from public.wb_events e where e.env = p_ch and e.state in ('sched', 'open', 'run')) as wb,
        coalesce((select g.v -> 'rank' -> 'on' ->> p_ch from public.game_config g where g.k = 'xmas'), 'off') <> 'off'
            and not exists (select 1 from public.xmas_rank_state s where s.env = p_ch and s.final_at is not null) as rk)
    select jsonb_build_object('ok', x.wb = 0 and not x.rk, 'wb', x.wb, 'rank', x.rk) from x
$$;

create or replace function public._cbt_close_tick() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c   jsonb; r public.restarts; ch text; t0 timestamptz; rd jsonb; rc jsonb; ro jsonb; e1 text; i integer := 0; nid bigint;
    add jsonb := '{}'::jsonb; stop boolean := false;
begin
    select v into c from public.game_config where k = 'cbt_close' for update;
    if c is null or c ->> 'st' in ('frozen', 'cancel', 'ended') then stop := true;
    else
        ch := c ->> 'ch'; t0 := (c ->> 'at')::timestamptz;
        select * into r from public.restarts where id = (c ->> 'rid')::bigint for update;
        if r.cancelled_at is not null and r.cancel_why = 'replaced' then
            -- GM 另外排了重啟／維護（gm_restart_set 會取代等待中的排程）：封測關服照原定時間補回來
            nid := public._cbt_close_row(ch, t0, (c ->> 'eta')::timestamptz, (c ->> 'show')::integer);
            add := jsonb_build_object('rid', nid);
            insert into public.audit_log (actor, action, detail) values (null, 'cbt_close_restore', jsonb_build_object('old', r.id, 'new', nid, 'at', t0));
        elsif r.id is null or r.cancelled_at is not null then add := '{"st":"cancel"}'::jsonb; -- GM 明確取消
        elsif r.ended_at is not null then add := '{"st":"ended"}'::jsonb; -- GM 結束了維護
        elsif now() < t0 then
            if not coalesce((c ->> 'fin')::boolean, false) and now() >= t0 - make_interval(secs => (c ->> 'show')::integer) then
                rd := public._cbt_close_ready(ch);
                if (rd ->> 'ok')::boolean then
                    begin perform public._fin_sch(ch, t0, 5); add := '{"fin":true}'::jsonb; exception when others then add := jsonb_build_object('err', left(sqlerrm, 300)); end;
                end if;
            end if;
        else
            if c ->> 'st' = 'wait' then
                add := '{"st":"closed"}'::jsonb;
                perform public._event('maint', 3, '封測已自動關服', jsonb_build_object('at', t0, 'eta', c -> 'eta'), 'cbt:closed:' || r.id, 'digest', ch, 'system');
            end if;
            if now() >= t0 + interval '10 minutes' then
                if not (c ->> 'freeze')::boolean then add := add || jsonb_build_object('st', 'frozen', 'frozen_at', now(), 'dry', true);
                else
                    rd := public._cbt_close_ready(ch);
                    begin
                        if (rd ->> 'ok')::boolean then
                            loop rc := public._cbt_rec_freeze('FREEZE RECORD', ch); i := i + 1; exit when (rc ->> 'done')::boolean or i >= 50; end loop;
                            if not (rc ->> 'done')::boolean then raise exception '最終紀錄還沒保存完'; end if;
                        end if;
                        if (rd ->> 'ok')::boolean or (now() >= t0 + interval '30 minutes' and c ->> 'partial_at' is null) then
                            perform public._cbt_roster_freeze((c ->> 'from')::date, 'FREEZE CBT');
                            -- 關服之後才建立的帳號（從維護畫面登入的新帳號）沒有參加過封測：不列入發放
                            update public.cbt_roster k set skip = 'late' from public.profiles p where p.id = k.user_id and p.created_at >= t0 and k.skip is null;
                            ro := public._cbt_roster_stat();
                            if coalesce((ro ->> 'rows')::integer, 0) = 0 then raise exception '資格名單是空的'; end if;
                            add := add || jsonb_build_object('roster', ro, 'ready', rd) || case when (rd ->> 'ok')::boolean
                                then jsonb_build_object('st', 'frozen', 'frozen_at', now(), 'rec', rc, 'err', null) else jsonb_build_object('partial_at', now()) end;
                            perform public._event('maint', 3, case when (rd ->> 'ok')::boolean then '封測資格名單與最終紀錄已保存' else '封測資格名單已先保存（活動還沒結算完）' end,
                                jsonb_build_object('roster', ro, 'rec', rc, 'ready', rd), 'cbt:frozen:' || r.id, 'digest', ch, 'system');
                        end if;
                    exception when others then
                        get stacked diagnostics e1 = message_text;
                        add := add || jsonb_build_object('err', left(e1, 300), 'nerr', coalesce((c ->> 'nerr')::integer, 0) + 1);
                    end;
                end if;
            end if;
        end if;
        if add <> '{}'::jsonb then update public.game_config set v = v || add, updated_at = now() where k = 'cbt_close' returning v into c; end if;
        stop := c ->> 'st' in ('frozen', 'cancel', 'ended');
    end if;
    if stop and to_regprocedure('cron.unschedule(text)') is not null then
        begin execute 'select cron.unschedule($1)' using 'cbt-close'; exception when others then null; end;
    end if;
    return c;
end $$;
revoke execute on function public._cbt_close_row(text, timestamptz, timestamptz, integer), public._cbt_close_set(text, timestamptz, timestamptz, boolean, text, integer, date), public._cbt_close_cancel(),
    public._cbt_close_ready(text), public._cbt_close_tick() from public, anon, authenticated;
do $$
begin
    if has_function_privilege('authenticated', 'public._cbt_close_tick()', 'execute') or has_function_privilege('anon', 'public._cbt_close_set(text, timestamptz, timestamptz, boolean, text, integer, date)', 'execute')
       or not has_function_privilege('anon', 'public.restart_state(text)', 'execute') then raise exception 'cbt_close 的權限不對'; end if;
end $$;
-- @cbtclose-end
commit;
select proname, md5(prosrc) from pg_proc where pronamespace = 'public'::regnamespace and (proname like '\_cbt\_%' or proname in ('restart_state', '_maint_now')) order by 1;
