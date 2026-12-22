-- 第四章「凜冬熔爐」Beta：全服首殺（每站×副本×難度第一個通關的勇者，伺服器在結算時寫入並廣播）
-- 由 tools/gen-patch-forge.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（公開測試服 hgtxlzpjnnsxakbiwycr 等第四章公開時再套）。
-- 不動玩家存檔、裝備、掉落設定；第四章的掉落設定另外套 loot-beta.sql。

begin;
-- @sfirst-begin
-- ───────────────────────── 全服首殺（第四章起，2026-12-22 Beta） ─────────────────────────
-- 每個站（prod／beta）× 副本 × 難度只有一筆「第一個通關的勇者」，由伺服器在通關結算（_run_finish）的同一筆交易裡寫入，並寫一則世界廣播（kind = sfirst）。
--   * 只記設定裡有 dg.<副本>.sf1 = 1 的副本（第四章起；前三章早就有人通關，不補記）。
--   * 資料只取伺服器的紀錄：通關與否＝伺服器的結算判定（won，要有終局王的擊殺紀錄 runs.lords >= 1）；
--     秒數＝伺服器的時鐘：開場（runs.started_at）到伺服器記錄終局王倒下（runs.lord_at，由觸發器在 lords 從 0 變 1 時寫入）——不用用戶端回報的 p_t，
--     改過的用戶端回報再短的秒數也沒用，而且終局王的擊殺本來就要在 dg.lt（終局王出現的秒數）之後才會被伺服器承認。
--     名稱＝profiles.name、職業＝runs.cls、站別＝runs.env（開場的站）。用戶端沒有寫入這張表的權限，也沒有任何可以指定首殺內容的參數（T-A05 的教訓：不採信用戶端的通關資料）。
--   * 殘餘風險（戰鬥在用戶端計算）：改過的用戶端可以在終局王出現後不久就宣稱擊殺。dg.sfm（秒）設定首殺秒數的下限：比這個快的不記錄（預設 0；依真實數據再調）。
--   * 正式站只有一般玩家（role = player、沒有停權）會拿到首殺；GM 與測試帳號不算。Beta 站（全部是測試帳號）照樣記錄，給測試驗收用。兩站的紀錄互不顯示。
--   * 主鍵 (env, dungeon, diff) + on conflict do nothing：同時通關、網路重送都只會有一筆、一則廣播。寫入失敗一律吞掉，不影響結算本身。
create table if not exists public.dg_sfirst (
    env     text not null,
    dungeon text not null,
    diff    integer not null,
    user_id uuid not null,
    name    text not null,
    cls     text not null default '',
    secs    integer not null,
    run     uuid not null,
    at      timestamptz not null default now(),
    primary key (env, dungeon, diff)
);
alter table public.dg_sfirst enable row level security;
revoke all on public.dg_sfirst from anon, authenticated;
-- 終局王倒下的伺服器時間：_run_drop 把 lords 從 0 加到 1 的那一次更新（含結算時的補擲）。用觸發器寫，不改 _run_drop
alter table public.runs add column if not exists lord_at timestamptz;
create or replace function public._runs_lord_at() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.lord_at := now();
    return new;
end $$;
drop trigger if exists runs_lord_at on public.runs;
create trigger runs_lord_at before update of lords on public.runs for each row when (old.lords = 0 and new.lords > 0) execute function public._runs_lord_at();
revoke execute on function public._runs_lord_at() from public, anon, authenticated;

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
revoke execute on function public._sfirst(public.runs, integer) from public, anon, authenticated;

-- 讀首殺紀錄（討伐委託打開時才讀，戰鬥中不讀）：呼叫者所在站的全部紀錄 { rows: { '<副本>@<難度>': { n 名稱, c 職業, t 秒數, at 毫秒 } } }
create or replace function public.dg_sfirst_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if auth.uid() is null then return jsonb_build_object('rows', '{}'::jsonb); end if;
    return jsonb_build_object('rows', coalesce((select jsonb_object_agg(s.dungeon || '@' || s.diff,
        jsonb_build_object('n', s.name, 'c', s.cls, 't', s.secs, 'at', floor(extract(epoch from s.at) * 1000)::bigint))
        from public.dg_sfirst s where s.env = case when (public._client() ->> 'ch') = 'beta' then 'beta' else 'prod' end), '{}'::jsonb));
end $$;
revoke execute on function public.dg_sfirst_get() from public, anon;
grant execute on function public.dg_sfirst_get() to authenticated;
-- @sfirst-end

-- @runfin-begin
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean);
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer);
drop function if exists public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb);
-- p_kills = 用戶端回報的總擊殺數（JOB 經驗用：扣掉伺服器記錄的精英／王／終局王就是一般怪，會再裁切）
-- p_pots = 用戶端回報這一場用掉的治癒藥水 { 藥水: 瓶數 }（和 run_drop 途中回報的 runs.pots 逐項取較大值）：從背包扣掉，最多扣到背包裡有的數量。
--   陣亡、撤退、通關都走這裡，同一場只會結算一次（settled_at），所以不會重複扣，也不會因為重新整理而復原。
-- p_pgot = 用戶端回報撿到的精英掉落藥水（和 runs.pgot 取較大值，每種最多承認到伺服器擲出的 runs.pdrop）。
--   撿到的先抵這場用掉的：用掉比撿到多 → 差額從背包扣；撿到比用掉多 → 差額放進背包（沒撿到的不算）
create or replace function public._run_finish(p_run uuid, p_d jsonb, p_gold integer, p_t integer, p_won boolean, p_first boolean, p_kills integer, p_pots jsonb default null, p_pgot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    d     jsonb := p_d;
    el    numeric;
    tt    numeric;
    cap   numeric;
    g     numeric;
    clr   numeric := 0;
    fst   numeric := 0;
    st    integer;
    won   boolean;
    isnew integer := 0;
    res   jsonb;
    e     jsonb;
    boxed integer := 0;
    sold  numeric := 0;
    gold  numeric;
    jx    integer;
    jr    jsonb;
    jsum  jsonb := null;
    alog  jsonb := '[]'::jsonb; -- 資產監控（v1.0.5）：這場入帳的裝備
    mobs  integer;
    dim   text;
    pu    jsonb;                -- 治癒藥水：這場要扣的數量
    pk    text;
    pn    integer;
    psum  jsonb := '{}'::jsonb; -- 實際扣掉的 { 藥水: 瓶數 }
    pecon jsonb := '{}'::jsonb;
    pgold numeric := 0;         -- 從背包扣掉的藥水值多少金幣（商店價）
    pg    jsonb;                -- 治癒藥水：這場撿到的（已裁到 pdrop 以內）
    gn    integer;
    pgsum jsonb := '{}'::jsonb; -- 承認撿到的 { 藥水: 瓶數 }
    pkeep jsonb := '{}'::jsonb; -- 撿到沒喝完、放進背包的 { 藥水: 瓶數 }
    ei    bigint;
    bc    bigint;
    mi    jsonb := '[]'::jsonb; -- v1.4.6：背包放不下、寄到信箱的戰利品 [{ k, n, u? }]
    malog jsonb := '[]'::jsonb; -- 寄到信箱的裝備履歷（寄出後補上信件編號）
    mres  jsonb := null;
    eu    jsonb;
    sfb   bigint;               -- 全服首殺的廣播編號（第四章起，見 _sfirst）
begin
    select * into r from public.runs where id = p_run for update;
    dg := c -> 'dg' -> r.dungeon;
    dim := '|' || r.dungeon || '@' || r.diff;
    -- 治癒藥水：先扣掉這一場用掉的（之後戰利品才放進背包）
    pu := public._pots_max(r.pots, p_pots, c);
    pg := public._pots_max(r.pgot, p_pgot, c);
    for pk, pn in select t.key, (t.value #>> '{}')::integer from jsonb_each(pu) t order by t.key loop
        gn := least(coalesce((pg ->> pk)::integer, 0), case when jsonb_typeof(r.pdrop -> pk) = 'number' then (r.pdrop ->> pk)::integer else 0 end);
        if gn > 0 then pgsum := pgsum || jsonb_build_object(pk, gn); pecon := pecon || jsonb_build_object('pot_got:' || pk || dim, gn); end if;
        if gn > pn then -- 撿到的比用掉的多：多的放進背包（放不下的寄到信箱）
            res := public._loot_put(d, pk, gn - pn, c, mi);
            d := res -> 'd'; mi := res -> 'mi';
            pkeep := pkeep || jsonb_build_object(pk, gn - pn);
            continue;
        end if;
        pn := pn - gn;
        continue when pn <= 0;
        res := public._bag_take(d, pk, pn);
        d := res -> 'd'; pn := (res ->> 'n')::integer;
        continue when pn <= 0;
        psum := psum || jsonb_build_object(pk, pn);
        pecon := pecon || jsonb_build_object('pot_use:' || pk || dim, pn);
        pgold := pgold + pn * coalesce((c -> 'pot' -> 'buy' ->> pk)::numeric, 0);
    end loop;
    el := extract(epoch from coalesce(r.sup, now()) - r.started_at); -- v1.18.3：被新場次取代的舊場次只算到被取代為止
    -- 戰鬥時間不會比實際經過的時間長（v1.18.5 T-A25：寬限最多 15 秒且不超過經過時間的一成；固定額度 100 隨經過時間在前 300 秒內長滿）。
    --   正式服 60 天的實際場次：撿到的金幣最多只到舊上限的 32%，新上限不會裁到任何正常場次；開場立刻結算不再有收入。
    tt := least(greatest(coalesce(p_t, 0), 0), 7200, el + least(15, el * 0.1));
    cap := floor(public._at(dg -> 'coin', r.diff) * (100 * least(1, el / 300) + 2.0 * tt)); -- 這段時間最多撿得到的金幣
    g := least(greatest(coalesce(p_gold, 0), 0), cap);
    won := coalesce(p_won, false) and r.lords >= 1;
    st := r.stones;
    if won then
        clr := public._at(dg -> 'clear', r.diff);
        insert into public.run_firsts (user_id, dungeon, diff) values (r.user_id, r.dungeon, r.diff) on conflict do nothing;
        get diagnostics isnew = row_count;
        if isnew = 1 and coalesce(p_first, false) then fst := public._at(dg -> 'first', r.diff); st := st + (dg ->> 'sf')::integer; end if;
        st := st + public._at(dg -> 'sc', r.diff)::integer;
        -- 全服首殺（dg.sf1 的副本）：通關判定與秒數都是伺服器的（won、開場到 lord_at），用戶端無法指定（見「全服首殺」）
        if coalesce((dg ->> 'sf1')::integer, 0) = 1 and not coalesce(r.is_test, false) then sfb := public._sfirst(r, coalesce((dg ->> 'sfm')::integer, 0)); end if;
    end if;
    -- 副本不再產出魂魄（2026-12-09 移除狩獵魂魄）：更新當下還在進行的場次如果已經記了 tc_<魂魄>，這裡直接丟掉——不進背包、不寄信、不入庫
    if exists (select 1 from jsonb_array_elements(r.loot) t(x) where (t.x ->> 0) like 'tc\_%') then
        r.loot := coalesce((select jsonb_agg(t.x order by t.i) from jsonb_array_elements(r.loot) with ordinality t(x, i) where (t.x ->> 0) not like 'tc\_%'), '[]'::jsonb);
    end if;
    for e, ei in select t2.x, t2.i from jsonb_array_elements(r.loot) with ordinality t2(x, i) order by t2.i loop
        -- v1.4.6：放進背包，放不下的寄到信箱（不進暫存箱、不自動出售）
        res := public._loot_put(d, e ->> 0, (e ->> 1)::integer, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
        -- 世界廣播（v1.4.1）：小瑪莉（討伐寶箱與再轉）轉到的藍色以上裝備。放進背包或寄到信箱都算取得，只在結算時公告這一次（領信不公告）
        if (e ->> 2)::integer > 0 and (c -> 'items' -> (e ->> 0)) ? 'sell' and coalesce((c -> 'items' -> (e ->> 0) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(r.user_id, 'wheel', 'w:' || r.id || ':' || ei, jsonb_build_object('k', e ->> 0, 'q', (c -> 'items' -> (e ->> 0) ->> 'q')::integer, 'src', 'wheel', 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
        if (c -> 'items' -> (e ->> 0)) ? 'sell' then -- 裝備：記下入帳的識別碼（寄到信箱的另外標 ref.mail = 信件編號）
            for eu in select jsonb_array_elements(res -> 'us') loop
                alog := alog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
            for eu in select jsonb_array_elements(res -> 'mu') loop
                malog := malog || jsonb_build_array(jsonb_build_object('k', e ->> 0, 'ev', case (e ->> 2)::integer when 0 then 'drop' when 1 then 'wheel' else 'spin' end, 'u', eu,
                    'ref', jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'src', (e ->> 2)::integer)));
            end loop;
        end if;
    end loop;
    if st > 0 then
        res := public._loot_put(d, 'stone', st, c, mi);
        d := res -> 'd'; mi := res -> 'mi';
    end if;
    -- v1.4.6：背包放不下的戰利品合併成一封寄存信（48 小時內領取），和結算在同一個交易裡
    if jsonb_array_length(mi) > 0 then
        mres := public._loot_mail(r.user_id, r.id, r.dungeon, r.diff, mi);
        alog := alog || coalesce((select jsonb_agg(x.v || jsonb_build_object('ref', (x.v -> 'ref') || jsonb_build_object('mail', mres -> 'id')) order by x.i)
            from jsonb_array_elements(malog) with ordinality x(v, i)), '[]'::jsonb);
    end if;
    gold := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
    d := d || jsonb_build_object('gold', gold + g + clr + fst + sold);
    if jsonb_array_length(r.loot) > 0 or st > 0 or pkeep <> '{}'::jsonb then d := d || jsonb_build_object('bagNew', true); end if;
    -- JOB 經驗（見「JOB 經驗（伺服器結算）」）：通關與否以伺服器記錄的終局王為準（won）
    jx := public._job_run(r, coalesce(p_kills, 0) - r.elites - r.kings - r.lords, tt, won, c);
    if jx > 0 then
        jr := public._job_add(d, r.cls, jx, c);
        d := jr -> 'd';
        if jr ->> 'lv1' is not null then jsum := jsonb_build_object('cls', r.cls, 'xp', jr -> 'xp', 'lv0', jr -> 'lv0', 'lv1', jr -> 'lv1'); end if;
    end if;
    update public.runs set settled_at = now() where id = p_run;
    -- 資產監控（v1.0.5）：裝備履歷＋這一場的結算摘要（每日彙總）。寫入失敗不影響結算
    perform public._alog(r.user_id, alog);
    mobs := coalesce(p_kills, 0) - r.elites - r.kings - r.lords;
    perform public._econ(r.user_id, pecon || jsonb_build_object('pot_gold' || dim, pgold, 'runs' || dim, 1, 'clears' || dim, case when won then 1 else 0 end, 'gold_in:pickup' || dim, g, 'gold_in:clear' || dim, clr + fst,
            'loot_mail' || dim, case when mres is null then 0 else 1 end, 'stone_in' || dim, st, 'jobxp' || dim, jx, 'secs' || dim, round(tt))
        || coalesce((select jsonb_object_agg(z.kk, z.amt) from (
            select case when (c -> 'items' -> (x.v ->> 0)) ? 'sell' then 'gear:q' || coalesce(c -> 'items' -> (x.v ->> 0) ->> 'q', '0') || ':' || (x.v ->> 2)
                        else case when (x.v ->> 2)::integer > 0 then 'wheel_out:' else 'drop_out:' end || (x.v ->> 0) end || dim as kk, sum((x.v ->> 1)::numeric) as amt
            from jsonb_array_elements(r.loot) x(v) group by 1) z), '{}'::jsonb));
    if coalesce(p_gold, 0) > cap then perform public._flag(r.user_id, 'gold_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt));
    elsif cap > 0 and g >= cap * 0.6 then -- v1.18.5：貼著上限回報（正常場次最多 32%）只記錄，不裁、不處分
        perform public._flag(r.user_id, 'gold_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'gold', p_gold, 'cap', cap, 't', tt, 'el', round(el)));
    end if;
    -- v1.18.5 T-A26：精英判定數貼著上限（正常通關遠低於此：地獄最多 24／上限 33）只記錄，給 GM 查核
    declare ec numeric := public._elite_cap(case when r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg || (dg -> 'p2') else dg end, r.diff, el);
    begin
        if ec >= 10 and r.elites >= ec - 3 then
            perform public._flag(r.user_id, 'elite_hi', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'elites', r.elites, 'cap', ec, 'el', round(el), 'won', won));
        end if;
    end;
    if mobs > least(public._at(c -> 'job' -> 'cap', r.diff), floor(tt * public._at(c -> 'job' -> 'mps', r.diff))) then
        perform public._flag(r.user_id, 'kills_cap', 1, public._today(), jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 'kills', mobs, 't', tt));
    end if;
    if coalesce(p_gold, 0) > cap or exists (select 1 from jsonb_array_elements(r.loot) x(v) where coalesce((c -> 'items' -> (x.v ->> 0) ->> 'q')::integer, 0) >= 4) then
        insert into public.audit_log (actor, action, target, detail) values (r.user_id, 'run_settle', r.user_id,
            jsonb_build_object('run', r.id, 'dg', r.dungeon, 'diff', r.diff, 't', tt, 'el', round(el), 'gold', p_gold, 'cap', cap, 'won', won, 'loot', r.loot));
    end if;
    return jsonb_build_object('d', d, 'sum', jsonb_build_object('gold', g, 'clear', clr, 'first', fst, 'stones', st, 'items', r.loot, 'boxed', boxed, 'sold', sold,
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc, 'sf', sfb,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;
-- @runfin-end
commit;
