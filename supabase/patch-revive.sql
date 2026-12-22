-- 單人副本的死亡復活（Beta）：倒下後 10 秒內花鑽石復活（第 1 次 20、第 2 次 50，每場最多 2 次），伺服器驗證扣款、次數與資格
-- 由 tools/gen-patch-revive.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要先套過 patch-forge.sql）。公開測試服 hgtxlzpjnnsxakbiwycr 等正式公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off，內測服的倒下流程不變。

begin;
-- @revive-begin ───────────────────────── 死亡復活（第三、四章 BOSS 改版配套，2026-12-22 Beta） ─────────────────────────
-- 單人副本（有伺服器場次的出征）倒下後的 10 秒內，玩家可以花鑽石原地復活：第 1 次 20、第 2 次 50（game_config 'revive' 的 cost），每場最多 max 次（2）。
-- 戰鬥本來就在用戶端計算，所以復活後的生命全滿、立即施放怒技、3 秒無敵由用戶端處理；伺服器只決定「能不能復活、扣多少、這是第幾次」，並記下次數：
--   * 扣款、次數與資格在同一個交易裡判斷與寫入。鎖的順序：存檔 → 場次（和 run_settle 相同）→ Beta 測試錢包。
--   * p_n＝這一場的第幾次復活，必須等於 runs.revives + 1。同一個 p_n 已經成功過（回應遺失後重送、連點兩下、兩個請求同時送到）→ 回 ok＋dup，不再扣款。
--   * 只限：呼叫者自己的、還沒結算、沒有被新場次取代（sup）、不是 GM 測試場次（is_test）、3 小時內開的、終局王還沒倒下（lords = 0）的單人場次。
--     團本、世界 BOSS、Beta 演習、二轉試玩、新手教學本來就沒有 runs 列，伺服器沒有可以復活的場次。
--   * 站別：Beta 站（用戶端頻道 beta 且是測試帳號／GM，同 _hunt_env）只扣 Beta 測試錢包的測試鑽石（soul_tdia.n）；不夠就拒絕，
--     絕不退回去扣存檔裡的真實鑽石（準則〈四〉8：Beta 與內測服共用存檔）。其他一律是正式站：扣存檔的鑽石（data.dia），要帶目前的存檔版本 p_rev。
--     場次開在哪一站（runs.env）就只能在那一站復活：內測服的場次不能改送 Beta 標頭、用測試鑽石復活。
--   * 開關：game_config 'revive' 的 on.prod／on.beta（off／tester／all）；dg（可省略）＝只開放這些副本。發布時 on.prod = off（內測服維持原本的倒下流程）。
--   * 紀錄：audit_log（action = revive）、econ_daily（dia_out:revive 或 tdia_out:revive，revive|副本@難度）、runs.revives；
--     結算時營運觀察 run_obs.rv、全服首殺 dg_sfirst.rv、最快通關 clear_records.rv 都取伺服器記的次數（用戶端改不了）。
--   * 殘餘風險：伺服器已經扣款、回應在網路上遺失，而且倒數結束前都連不上 → 這一場照倒下結算（扣了鑽石卻沒有復活）。
--     用戶端會在倒數內自動重送同一個 p_n（不會重複扣款）；真的發生時，audit_log 的 revive 紀錄＋runs.outcome 可以讓 GM 核對補償。
--   回傳 { ok: true, n, rv, cost, cur: dia｜tdia, bal: 扣款後的餘額, dup?, rev?, data?（正式站才帶存檔） }
--     或 { ok: false, reason: banned｜restart｜ops｜off｜stale｜norun｜won｜env｜dungeon｜limit｜seq｜dia, rv?: 目前次數, bal?, cost?, rev? }
alter table public.runs add column if not exists revives smallint not null default 0; -- 這一場用了幾次死亡復活（只有 run_revive 會寫）
alter table public.run_obs add column if not exists rv smallint;                       -- 營運觀察：這一場用了幾次死亡復活（發布前的場次是 null）
alter table public.dg_sfirst add column if not exists rv smallint not null default 0;  -- 全服首殺：那一場用了幾次死亡復活
alter table public.clear_records add column if not exists rv smallint not null default 0; -- 最快通關：那一筆紀錄的場次用了幾次死亡復活
insert into public.game_config (k, v) values ('revive', '{"on":{"prod":"off","beta":"all"},"cost":[20,50],"max":2}'::jsonb) on conflict (k) do nothing;

-- 這一站的復活規則：{ on, env, max, cost: [第 1 次, 第 2 次…]（只到 max 為止）, dg: 開放的副本（null＝全部） }
create or replace function public._rv_rule(p_role text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c  jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'revive'), '{}'::jsonb);
    ev text := public._hunt_env(p_role);
    mx integer := 0;
    cs jsonb := '[]'::jsonb;
begin
    if jsonb_typeof(c -> 'cost') = 'array' then
        mx := least(greatest(coalesce((c ->> 'max')::integer, 0), 0), jsonb_array_length(c -> 'cost'), 9);
        for i in 0 .. mx - 1 loop
            if jsonb_typeof(c -> 'cost' -> i) <> 'number' or (c -> 'cost' ->> i)::numeric <= 0 then mx := i; exit; end if; -- 設定漏填或填 0：從這一次起不開放（不會變成免費）
            cs := cs || jsonb_build_array((c -> 'cost' ->> i)::numeric);
        end loop;
    end if;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, ev) and mx > 0, 'env', ev, 'max', mx, 'cost', cs,
        'dg', case when jsonb_typeof(c -> 'dg') = 'array' then c -> 'dg' end);
exception when others then
    return jsonb_build_object('on', false, 'env', 'prod', 'max', 0, 'cost', '[]'::jsonb, 'dg', null); -- 設定格式錯誤：一律不開放
end $$;

create or replace function public.run_revive(p_run uuid, p_n integer, p_rev integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    rl   jsonb;
    ev   text;
    r    public.runs;
    d    jsonb;
    rv   integer;
    mx   integer;
    cost numeric;
    have numeric;
    cur  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if; -- 全服重啟後還沒重新載入／版本過舊的用戶端
    if public._ops_gate('play', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查（被取代的裝置 → 例外 moved）；緊急維護、停機維護中不復活
    rl := public._rv_rule(p.role); ev := rl ->> 'env'; cur := case when ev = 'beta' then 'tdia' else 'dia' end;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale'); end if;
    select * into r from public.runs where id = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    -- 同一次復活重送（已經成功過）：照樣回成功，不再扣款。正式站附上目前的存檔（回應遺失的那一次扣過款，用戶端要換上新的存檔版本）
    if p_n is not null and p_n >= 1 and r.revives >= p_n then
        return jsonb_build_object('ok', true, 'dup', true, 'n', p_n, 'rv', r.revives, 'cost', 0, 'cur', cur,
            'bal', case when ev = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = uid), 0)
                        when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end)
            || case when ev = 'beta' then '{}'::jsonb else jsonb_build_object('rev', rv, 'data', d) end;
    end if;
    if not coalesce((rl ->> 'on')::boolean, false) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if r.settled_at is not null or r.sup is not null or r.is_test or r.started_at < now() - interval '3 hours' then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    if r.lords >= 1 then return jsonb_build_object('ok', false, 'reason', 'won'); end if; -- 終局王已經倒下（通關後倒下＝光榮戰死，照原本的結算）
    if (case when r.env = 'beta' then 'beta' else 'prod' end) <> ev then return jsonb_build_object('ok', false, 'reason', 'env'); end if;
    if jsonb_typeof(rl -> 'dg') = 'array' and not ((rl -> 'dg') ? r.dungeon) then return jsonb_build_object('ok', false, 'reason', 'dungeon'); end if;
    mx := coalesce((rl ->> 'max')::integer, 0);
    if r.revives >= mx then return jsonb_build_object('ok', false, 'reason', 'limit', 'rv', r.revives); end if;
    if p_n is null or p_n <> r.revives + 1 then return jsonb_build_object('ok', false, 'reason', 'seq', 'rv', r.revives); end if;
    cost := (rl -> 'cost' ->> (p_n - 1))::numeric;
    if cost is null or cost <= 0 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if ev = 'beta' then
        select t.n into have from public.soul_tdia t where t.user_id = uid for update; -- Beta 測試錢包（沒有領過補給＝沒有這一列＝0）
        have := coalesce(have, 0);
    else
        if p_rev is null or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        have := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
    end if;
    if have < cost then return jsonb_build_object('ok', false, 'reason', 'dia', 'bal', have, 'cost', cost, 'rv', r.revives); end if; -- 不夠：什麼都不扣、次數不變
    update public.runs set revives = p_n, last_at = now() where id = p_run;
    if ev = 'beta' then
        update public.soul_tdia t set n = t.n - cost where t.user_id = uid; -- 存檔不動（版本也不前進：戰鬥中的存檔不必重新同步）
    else
        d := jsonb_set(d, '{dia}', to_jsonb(have - cost));
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
    end if;
    insert into public.audit_log (actor, action, target, detail)
        values (uid, 'revive', uid, jsonb_build_object('run', p_run, 'n', p_n, 'cost', cost, 'cur', cur, 'left', have - cost, 'dg', r.dungeon, 'diff', r.diff, 'env', ev));
    perform public._econ(uid, jsonb_build_object(cur || '_out:revive', cost, 'revive|' || r.dungeon || '@' || r.diff, 1));
    return jsonb_build_object('ok', true, 'n', p_n, 'rv', p_n, 'cost', cost, 'cur', cur, 'bal', have - cost)
        || case when ev = 'beta' then '{}'::jsonb else jsonb_build_object('rev', rv, 'data', d) end;
end $$;

-- 用戶端在城鎮讀一次（戰鬥中不讀）：這一站的復活規則與錢包。{ ok, on, max, cost: [...], dg, cur: dia｜tdia, bal }
create or replace function public.revive_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    rl  jsonb;
begin
    if uid is null then return jsonb_build_object('ok', false); end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', true, 'on', false); end if;
    rl := public._rv_rule(p.role);
    if not coalesce((rl ->> 'on')::boolean, false) then return jsonb_build_object('ok', true, 'on', false); end if;
    return jsonb_build_object('ok', true, 'on', true, 'max', rl -> 'max', 'cost', rl -> 'cost', 'dg', rl -> 'dg',
        'cur', case when rl ->> 'env' = 'beta' then 'tdia' else 'dia' end,
        'bal', case when rl ->> 'env' = 'beta' then coalesce((select t.n from public.soul_tdia t where t.user_id = uid), 0)
                    else coalesce((select case when jsonb_typeof(s.data -> 'dia') = 'number' then (s.data ->> 'dia')::numeric else 0 end from public.saves s where s.user_id = uid), 0) end);
end $$;
revoke execute on function public._rv_rule(text) from public, anon, authenticated;
revoke execute on function public.run_revive(uuid, integer, integer), public.revive_info() from public, anon, authenticated;
grant execute on function public.run_revive(uuid, integer, integer), public.revive_info() to authenticated;
-- @revive-end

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
                                    gold, clear, stones, loot, pots, potgold, jobxp, job_lv, c, rv)
            values (r.id, p_uid, r.env, (select pp.role from public.profiles pp where pp.id = p_uid), r.cv, r.pv, r.dungeon, r.diff, r.cls, r.tf, r.started_at, r.outcome, r.play_s,
                    r.elites, r.kings, r.lords,
                    nullif(p_sum ->> 'gold', '')::numeric, coalesce(nullif(p_sum ->> 'clear', '')::numeric, 0) + coalesce(nullif(p_sum ->> 'first', '')::numeric, 0),
                    nullif(p_sum ->> 'stones', '')::integer, r.loot, p_sum -> 'pots', nullif(p_sum ->> 'potgold', '')::numeric,
                    nullif(p_sum -> 'job' ->> 'xp', '')::numeric, nullif(p_sum -> 'job' ->> 'lv1', '')::integer, c, r.revives) -- rv：死亡復活次數（伺服器記的，見 @revive）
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
        insert into public.dg_sfirst (env, dungeon, diff, user_id, name, cls, secs, run, rv)
            values (ev, p_run.dungeon, p_run.diff, p_run.user_id, coalesce(pr.name, '勇者'), coalesce(p_run.cls, ''), sc, p_run.id, coalesce(p_run.revives, 0)) -- rv：那一場的死亡復活次數（見 @revive）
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
    ng  integer;
    rvs integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if p.id is null or p.banned then raise exception 'not allowed' using errcode = '42501'; end if;
    if public._ops_gate('settle', null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.18.1：有「命危・死騎降臨」資格的場次（新手的第一次普通通關，runs.ng > 0）不進通關秒數紀錄（見 @ng 段落）
    -- 死亡復活（@revive）：同一場的復活次數（runs.revives）一起記進紀錄（clear_records.rv），用戶端無法指定
    select x.ng, x.revives into ng, rvs from public.runs x where x.user_id = uid and x.dungeon = p_dungeon and x.diff = p_diff and x.started_at > now() - make_interval(secs => p_secs + 900) order by x.started_at desc limit 1; -- 這個副本・難度最近的一場
    if coalesce(ng, 0) > 0 then
        return jsonb_build_object('ok', true, 'ng', true);
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv, rv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon), coalesce(rvs, 0))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, rv = excluded.rv, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._run_obs(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public._sfirst(public.runs, integer) from public, anon, authenticated;
revoke execute on function public.submit_clear(text, integer, integer, text) from public, anon;
grant execute on function public.submit_clear(text, integer, integer, text) to authenticated;
commit;
