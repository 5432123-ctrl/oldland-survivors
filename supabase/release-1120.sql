-- v1.12.0 BOSS 自主戰鬥與副本節奏革新・正式發布（由 tools/gen-patch-v1120.mjs 產生，請勿手動修改）
-- 必須在 v1.12.0 用戶端（v=144）部署「之前」套用：新版用戶端的哥布林之夜與亡骨墓穴 5:00 就出終局王，伺服器要先認得新節奏的場次。
-- 套用後、用戶端部署前：所有場次（正式服 v=138、Beta v=143）的快取版本都小於 144 → pv 0，驗證規則和套用前完全相同。
-- 不重啟、不停止進場、不改 min_v。可以重複執行。回復：release-1120-rollback.sql（要先把用戶端退回舊節奏，見該檔說明）。
-- 內容和 schema.sql 的同名函式／段落逐字相同。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.12.0 正式發布：哥布林之夜與亡骨墓穴新節奏（2:30 小王、5:00 終局王）與新版 BOSS', true);

alter table public.runs add column if not exists pv smallint not null default 0; -- v1.12.0：這一場的時間軸規則（0 舊制／2 新節奏；run_start 寫入，見 _pace_pv）
alter table public.run_obs add column if not exists pv smallint; -- v1.12.0：這一場的時間軸規則（0 舊制 6:00／2 新節奏 5:00；發布前的場次是 null）

-- ───────────────────────── v1.12.0 BOSS 自主戰鬥與副本節奏革新（2026-12-10） ─────────────────────────
-- 哥布林之夜改成 2:30 小王、5:00 終局王（用戶端 game.js 的 PACE2）。伺服器要分得出「舊制 6:00」與「新節奏 5:00」的場次，各用各的時間軸驗證：
--   * 掉落設定 dg.<副本>.p2 ＝ 新節奏的規則（kt／lt／es／ee／ef／ew／ep，覆蓋同名欄位）＋ cv（用戶端快取版本 ≥ cv 的場次才是新節奏）。沒有 p2 的副本（亡骨墓穴）一律舊制。
--   * runs.pv：開場（run_start）時用 _pace_pv 決定並記下 0／2，之後的 _run_drop 依這一場的 pv 選規則——發布當下還在打的舊場次、還沒重新整理的舊版用戶端都是 pv 0，照舊用 6:00 驗證；
--     新節奏的場次不能用舊制（王的時間還沒到會被擋下）、舊制的場次也拿不到新節奏較早的王。不放寬任何一邊。
--   * 精英上限（_elite_cap）吃同一份合併後的規則：新節奏 es 45～ee 300、機率 ×1.2，每場的上限和舊制相同。金幣上限、JOB 經驗、通關獎勵、討伐寶箱、轉盤都不看時間軸，沒有改。
--   * 最快通關（clear_records）多一個 pv：新舊時間軸的秒數分開記、不互相覆蓋；dg_fast_get 與資產監控的「異常快速通關」依 pv 用各自的終局王時間。舊制的紀錄原封不動留著。
--   * run_obs.pv：營運觀察逐場摘要帶著這一場的規則（發布前的場次是 null）。
create or replace function public._pace_pv(p_dg jsonb) returns integer
language plpgsql stable set search_path = '' as $$
begin
    if jsonb_typeof(p_dg -> 'p2') = 'object' and coalesce((public._client() ->> 'v')::integer, 0) >= coalesce((p_dg -> 'p2' ->> 'cv')::integer, 2147483647) then return 2; end if;
    return 0;
end $$;
revoke execute on function public._pace_pv(jsonb) from public, anon, authenticated;
alter table public.clear_records add column if not exists pv smallint not null default 0; -- 0 舊制（發布前的紀錄都是）／2 新節奏
do $$ begin
    if (select count(*) from pg_index i cross join lateral unnest(i.indkey) k where i.indrelid = 'public.clear_records'::regclass and i.indisprimary) < 4 then
        alter table public.clear_records drop constraint clear_records_pkey;
        alter table public.clear_records add primary key (dungeon, diff, user_id, pv);
    end if;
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
    if public._ops_gate(null, null) is not null then raise exception 'ops emergency' using errcode = 'P0001', hint = 'ops'; end if; -- 全服緊急維護
    if coalesce(p_dungeon, '') !~ '^[a-z0-9_]{1,24}$' or p_diff is null or p_diff not between 0 and 9 or p_secs is null or p_secs not between 60 and 7200 then
        raise exception 'bad record' using errcode = '22023';
    end if;
    -- v1.12.0：紀錄依場次規則分開（pv：0 舊制／2 新節奏，和 run_start 同一個判斷），新舊時間軸的秒數不互相覆蓋
    insert into public.clear_records as r (dungeon, diff, user_id, secs, cls, pv) values (p_dungeon, p_diff, uid, p_secs, left(coalesce(p_cls, ''), 12), public._pace_pv((select g.v from public.game_config g where g.k = 'loot') -> 'dg' -> p_dungeon))
        on conflict (dungeon, diff, user_id, pv) do update set secs = excluded.secs, cls = excluded.cls, at = now() where excluded.secs < r.secs;
    return jsonb_build_object('ok', true);
end $$;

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
    insert into public.runs (user_id, dungeon, diff, cls, env, cv, pv) values (uid, p_dungeon, p_diff, left(coalesce(p_cls, ''), 12), coalesce(public._client() ->> 'ch', 'prod'), coalesce((public._client() ->> 'v')::integer, 0), public._pace_pv(dg)) returning id into rid; -- pv（v1.12.0）：這一場的時間軸規則，開場時決定、之後不變 -- env：這一場從哪一站開始（GM 傳奇事件只列出自己這一站的場次）
    return jsonb_build_object('ok', true, 'run', rid, 'sk', public._spec_rs(rid)); -- sk：這一場的觀戰密鑰（v1.4.1，見「觀戰金鑰」）
end $$;

create or replace function public._run_drop(p_uid uuid, p_run uuid, p_src text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    r     public.runs;
    c     jsonb := public._cfg();
    dg    jsonb;
    pq    jsonb;
    wl    jsonb;
    its   jsonb;
    pool  jsonb;
    b     jsonb;
    el    numeric;
    res   jsonb := '[]'::jsonb;
    add   jsonb := '[]'::jsonb;
    k     text;
    st    integer := 0;
    wh    integer;
    i     integer;
    pt    jsonb := null; -- 精英掉落的治癒藥水 [藥水, 瓶數]
    pr    numeric;
    pe    jsonb;
    bc    bigint;
begin
    select * into r from public.runs where id = p_run and user_id = p_uid and settled_at is null for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    dg := c -> 'dg' -> r.dungeon; its := c -> 'items';
    if r.pv = 2 and jsonb_typeof(dg -> 'p2') = 'object' then dg := dg || (dg -> 'p2'); end if; -- v1.12.0 新節奏的場次：王的出現時間與精英上限用 p2 的時間軸（舊制場次 pv 0 照舊用 6:00 的規則，不放寬）
    el := extract(epoch from now() - r.started_at);
    if p_src = 'lord' then
        if r.lords >= 1 then return jsonb_build_object('ok', true, 'items', '[]'::jsonb, 'stones', 0, 'wheel', r.wheel, 'board', r.board); end if; -- 同一場只擲一次
        if el < coalesce((dg ->> 'lt')::numeric, 600) - 10 then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.lt：終局王出現的秒數（v16 起 360；舊設定 600）
        b := dg -> 'lord';
    elsif p_src = 'king' then
        -- 一般王：kmax[難度] 次（普通・困難 1 次，地獄 2 次；沒有 kmax 的舊設定 2 次）。第二隻在終局（10:00）才出現
        if r.kings >= coalesce(public._at(dg -> 'kmax', r.diff)::integer, 2) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
        if el < coalesce((dg ->> 'kt')::numeric, 300) - 10 or (r.kings >= 1 and dg ? 'kmax' and el < coalesce((dg ->> 'lt')::numeric, 600) - 10) then return jsonb_build_object('ok', false, 'reason', 'early'); end if; -- dg.kt：一般王出現的秒數
        b := dg -> 'king';
    else
        pool := dg -> 'mobs' -> p_src;
        if pool is null then return jsonb_build_object('ok', false, 'reason', 'src'); end if;
        if el < 60 or r.elites >= public._elite_cap(dg, r.diff, el) then return jsonb_build_object('ok', false, 'reason', 'limit'); end if; -- 依出怪規則驗證精英數
    end if;
    -- 這個難度的掉落機率表（超過長度取最後一列）：精英用 pe，王・終局王用 pq。各擲一次，不保證掉裝備
    pq := case when b is null then coalesce(c -> 'pe', c -> 'pq') when p_src = 'king' then coalesce(c -> 'pk', c -> 'pq') else coalesce(c -> 'pl', c -> 'pq') end; -- 精英 pe、王 pk、終局王 pl（舊設定：王與終局王共用 pq）
    pq := pq -> least(r.diff, jsonb_array_length(pq) - 1);
    -- 還沒開放的品質（> qmax，例如金裝）直接截掉：機率不轉給其他品質，算沒掉
    select jsonb_agg(t.x order by t.i) into pq from jsonb_array_elements(pq) with ordinality t(x, i)
        where t.i <= coalesce((c ->> 'qmax')::integer, 5) + 1;
    if b is not null then pool := b; end if;
    k := public._gear_pick(pool, dg -> 'all', pq, c, r.cls);
    if k is not null then res := res || to_jsonb(k); end if;
    if b is not null then st := public._at(dg -> 'sb', r.diff)::integer;
    elsif random() < public._at(dg -> 'se', r.diff) then st := 1; end if;
    for k in select jsonb_array_elements_text(res) loop add := add || jsonb_build_array(jsonb_build_array(k, 1, 0)); end loop;
    -- 精英：治癒藥水另外擲一次（設定 pot.drop = [[藥水, 機率, 瓶數], …]，剩下的機率不掉），和裝備、強化石互不影響
    if b is null and jsonb_typeof(c -> 'pot' -> 'drop') = 'array' then
        pr := random();
        for pe in select jsonb_array_elements(c -> 'pot' -> 'drop') loop
            if pr < (pe ->> 1)::numeric then pt := jsonb_build_array(pe ->> 0, (pe ->> 2)::integer); exit; end if;
            pr := pr - (pe ->> 1)::numeric;
        end loop;
    end if;
    if p_src = 'lord' then
        wl := public._board_make(dg, r.diff, r.cls, c); -- 討伐寶箱：每場重新產生盤面，再依每格的機率抽一格
        wh := public._loot_pick(wl, 2, '[]'::jsonb, '{}'::jsonb);
        add := add || jsonb_build_array(jsonb_build_array(wl -> wh ->> 0, (wl -> wh ->> 1)::integer, 1));
    end if;
    update public.runs set loot = loot || add, stones = stones + st, wheel = coalesce(wh, wheel), board = coalesce(wl, board),
        pdrop = case when pt is null then pdrop else coalesce(pdrop, '{}'::jsonb) || jsonb_build_object(pt ->> 0, coalesce((pdrop ->> (pt ->> 0))::integer, 0) + (pt ->> 1)::integer) end,
        elites = elites + case when b is null then 1 else 0 end,
        kings = kings + case when p_src = 'king' then 1 else 0 end,
        lords = lords + case when p_src = 'lord' then 1 else 0 end
        where id = p_run;
    -- 世界廣播（v1.4.1）：藍色以上的裝備掉落（討伐寶箱的格子等轉盤演出、結算時才公告，見 _run_finish）
    for i in 0 .. jsonb_array_length(res) - 1 loop
        if coalesce((its -> (res ->> i) ->> 'q')::integer, 0) >= 2 then
            bc := coalesce(public._bc_add(p_uid, 'drop', 'd:' || p_run || ':' || (jsonb_array_length(r.loot) + i),
                jsonb_build_object('k', res ->> i, 'q', (its -> (res ->> i) ->> 'q')::integer, 'src', case when p_src in ('king', 'lord') then p_src else 'mob' end, 'dg', r.dungeon, 'df', r.diff)), bc);
        end if;
    end loop;
    return jsonb_build_object('ok', true, 'items', res, 'stones', st, 'wheel', wh, 'board', wl, 'pot', pt, 'bc', bc, 'tc', '[]'::jsonb); -- tc：副本不再掉魂魄（2026-12-09 移除），欄位留給還沒更新的用戶端
end $$;

create or replace function public._asset_check() returns table (user_id uuid, kind text, sev integer, dkey text, detail jsonb)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
    c    jsonb := (select gc.v from public.game_config gc where gc.k = 'loot');
    a    jsonb := coalesce((select gc.v from public.game_config gc where gc.k = 'assets'), '{}'::jsonb);
    j    jsonb := c -> 'job';
begin
    if c is null then return; end if;
    return query
        with it as (select s.user_id, s.data, l.loc, l.x, l.x ->> 'k' as k, public._ju(l.x) as u,
                           (c -> 'items' -> (l.x ->> 'k') ->> 'q')::integer as q, (c -> 'items' -> (l.x ->> 'k')) ? 'sell' as gear,
                           (c -> 'items' -> (l.x ->> 'k')) is not null or (c -> 'val') ? (l.x ->> 'k') or (c -> 'stack') ? (l.x ->> 'k') as known,
                           greatest(coalesce(case when jsonb_typeof(l.x -> 'n') = 'number' then (l.x ->> 'n')::numeric end, 1), 1) as amt,
                           coalesce(case when jsonb_typeof(l.x -> 'e') = 'number' then (l.x ->> 'e')::numeric end, 0) as e
                    from public.saves s cross join lateral public._inv_loc(s.data) l)
        -- 重複識別碼（同一個存檔裡兩個道具用同一個 u）
        select it.user_id, 'dup_uid' as kind, 3 as sev, 'u' || it.u as dkey, jsonb_build_object('u', it.u, 'items', jsonb_agg(jsonb_build_object('k', it.k, 'loc', it.loc, 'e', it.e))) as detail
            from it where it.u is not null group by it.user_id, it.u having count(*) > 1
        union all -- 識別碼超過存檔的配號計數（不是伺服器配出來的）
        select it.user_id, 'uid_ahead', 2, 'u' || it.u, jsonb_build_object('u', it.u, 'k', it.k, 'loc', it.loc, 'uid', it.data -> 'uid') from it
            where it.u is not null and it.u > coalesce(case when jsonb_typeof(it.data -> 'uid') = 'number' then (it.data ->> 'uid')::numeric end, 0)
        union all -- 不存在的道具
        select it.user_id, 'unknown_item', 2, it.k || '@' || it.loc, jsonb_build_object('k', it.k, 'loc', it.loc, 'n', sum(it.amt)) from it where not it.known group by it.user_id, it.k, it.loc
        union all -- 還沒開放的品質
        select it.user_id, 'locked_q', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q) from it where it.gear and it.q > coalesce((c ->> 'qmax')::integer, 5)
        union all -- 強化等級異常：超過 +15、不是整數、或不能強化的裝備有強化值
        select it.user_id, 'enh_bad', 3, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'e', it.e) from it
            where it.e > 15 or it.e <> floor(it.e) or (it.e > 0 and not exists (select 1 from public.enh_items ei where ei.k = it.k))
        union all -- 堆疊數量超過上限
        select it.user_id, 'stack_bad', 2, 'u' || coalesce(it.u::text, it.k), jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'n', it.amt, 'max', coalesce((c -> 'stack' ->> it.k)::numeric, 1)) from it
            where it.amt > coalesce((c -> 'stack' ->> it.k)::numeric, 1)
        union all -- 藍裝以上卻沒有任何履歷（基準之後取得的裝備都應該有）
        select it.user_id, 'no_origin', 2, 'u' || it.u, jsonb_build_object('k', it.k, 'u', it.u, 'loc', it.loc, 'q', it.q, 'e', it.e) from it
            where it.gear and it.q >= 2 and it.u is not null and not exists (select 1 from public.asset_log l where l.user_id = it.user_id and l.u = it.u and l.k = it.k)
        union all -- 持有件數偏高（統計註記）
        select it.user_id, 'gear_count', 1, 'q' || it.q, jsonb_build_object('q', it.q, 'n', count(*)) from it where it.gear and it.q >= 3 group by it.user_id, it.q
            having count(*) >= coalesce((a ->> (case when it.q = 3 then 'q3_hi' else 'q4_hi' end))::integer, 8)
        union all -- 倉庫格數超過上限
        select s.user_id, 'wh_over', 2, '', jsonb_build_object('n', jsonb_array_length(s.data -> 'wh'), 'max', coalesce((c ->> 'wh')::integer, 96)) from public.saves s
            where jsonb_typeof(s.data -> 'wh') = 'array' and jsonb_array_length(s.data -> 'wh') > coalesce((c ->> 'wh')::integer, 96)
        union all -- 金幣持有偏高（統計註記）
        select s.user_id, 'gold_high', 1, '', jsonb_build_object('gold', s.data -> 'gold') from public.saves s
            where jsonb_typeof(s.data -> 'gold') = 'number' and (s.data ->> 'gold')::numeric >= coalesce((a ->> 'gold_hi')::numeric, 1000000)
        union all -- 鑽石比「郵件領到的」還多（鑽石只能從郵件取得）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0)) from public.saves s
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0)
        union all -- 通關時間比終局王出場還早
        select cr.user_id, 'fast_clear', 2, cr.dungeon || '@' || cr.diff, jsonb_build_object('dg', cr.dungeon, 'diff', cr.diff, 'secs', cr.secs, 'at', cr.at) from public.clear_records cr where cr.secs < coalesce((case when cr.pv = 2 then c -> 'dg' -> cr.dungeon -> 'p2' ->> 'lt' else c -> 'dg' -> cr.dungeon ->> 'lt' end)::numeric, 600) -- 終局王出現的秒數（掉落設定 dg.lt；v1.12.0 新節奏的紀錄用 dg.p2.lt）
        union all -- JOB 經驗超過帳號存在時間內可能取得的上限（每小時 2 萬）
        select s.user_id, 'job_fast', 2, t.cls, jsonb_build_object('cls', t.cls, 'lv', t.lv, 'hours', round((extract(epoch from now() - p.created_at) / 3600)::numeric, 1)) from public.saves s
            join public.profiles p on p.id = s.user_id
            cross join lateral (select jj.k as cls, (public._job_lvxp(jj.v, j) ->> 'lv')::integer as lv from jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) jj(k, v)) t
            where j is not null and t.lv > 1
              and (select coalesce(sum(public._job_need(j -> 'curve', g.i)), 0) from generate_series(1, t.lv - 1) g(i)) > 20000 * (extract(epoch from now() - p.created_at) / 3600 + 1)
        union all -- 24 小時內取得紫裝以上的件數偏高（統計註記：運氣好不代表作弊）
        select l.user_id, 'lucky', 1, public._today(), jsonb_build_object('n', count(*), 'items', jsonb_agg(jsonb_build_object('k', l.k, 'ev', l.ev, 'at', l.at))) from public.asset_log l
            where l.at > now() - interval '24 hours' and l.q >= 3 and l.ev in ('drop', 'wheel', 'spin') group by l.user_id
            having count(*) >= coalesce((a ->> 'lucky')::integer, 4);
end $$;

create or replace function public.dg_fast_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    return jsonb_build_object(
        'top', coalesce((select jsonb_object_agg(t.dungeon || '@' || t.diff, jsonb_build_object('n', t.name, 's', t.secs, 'c', t.cls)) from (
            select distinct on (r.dungeon, r.diff) r.dungeon, r.diff, r.secs, r.cls,
                   left(coalesce(p.name, (select s.data ->> 'name' from public.saves s where s.user_id = r.user_id), '勇者'), 20) as name
            from public.clear_records r join public.profiles p on p.id = r.user_id
            where p.role = 'player' and not p.banned
              and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end -- v1.12.0：有新節奏的副本只排新節奏的紀錄（舊制 6:00 的紀錄留在資料表裡，不和新制比較）
              and r.secs >= coalesce((case when r.pv = 2 then c -> 'dg' -> r.dungeon -> 'p2' ->> 'lt' else c -> 'dg' -> r.dungeon ->> 'lt' end)::numeric, 0)
              and exists (select 1 from public.run_firsts f where f.user_id = r.user_id and f.dungeon = r.dungeon and f.diff = r.diff)
            order by r.dungeon, r.diff, r.secs, r.at) t), '{}'::jsonb),
        'me', coalesce((select jsonb_object_agg(r.dungeon || '@' || r.diff, r.secs) from public.clear_records r where r.user_id = uid and r.pv = case when (c -> 'dg' -> r.dungeon) ? 'p2' then 2 else 0 end), '{}'::jsonb));
end $$;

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

-- 掉落設定：只加上哥布林之夜與亡骨墓穴的新節奏規則 p2 與版本號（其餘內容一個字都不動；測試玩家的 loot_beta 如果存在也一起加）
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{dg,goblin,p2}', '{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2],[30,3],[60,3.4],[90,4.6],[135,5.4],[180,6.5],[240,7.5],[275,8.5]],"ep":[0,0.00228,0.00336]}'::jsonb), '{dg,crypt,p2}', '{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2.2],[30,3],[60,3.6],[90,4.6],[135,5.4],[180,6.4],[240,7.4],[275,8.4]],"ep":[0,0.00228,0.00336]}'::jsonb), '{v}', '19'::jsonb), updated_at = now()
    where k in ('loot', 'loot_beta') and v -> 'dg' ? 'goblin' and v -> 'dg' ? 'crypt' and ((v -> 'dg' -> 'goblin' -> 'p2') is distinct from '{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2],[30,3],[60,3.4],[90,4.6],[135,5.4],[180,6.5],[240,7.5],[275,8.5]],"ep":[0,0.00228,0.00336]}'::jsonb or (v -> 'dg' -> 'crypt' -> 'p2') is distinct from '{"cv":144,"kt":150,"lt":300,"es":45,"ee":300,"ef":[[75,1],[225,3]],"ew":[[0,2.2],[30,3],[60,3.6],[90,4.6],[135,5.4],[180,6.4],[240,7.4],[275,8.4]],"ep":[0,0.00228,0.00336]}'::jsonb);
-- 營運觀察：記下這次發布的時間、版本與副本規則（之後的分析用它切分 v1.11.0／v1.11.1／v1.12.0；at 只在第一次套用時寫入）
insert into public.game_config (k, v) values ('obs_rel', jsonb_build_object('1.12.0', '{"v":"1.12.0","cv":144,"loot":19,"rules":{"goblin":{"pv":2,"kt":150,"lt":300,"xp":1.2,"elite":1.2,"boss":"gk2","hp":[1.25,1.5,1.7]},"crypt":{"pv":2,"kt":150,"lt":300,"xp":1.2,"elite":1.2,"boss":"lk2","hp":[1,1.15,1.3]}},"prev":{"1.11.0":{"cv":136,"at":"2026-12-09T14:21:31Z"},"1.11.1":{"cv":137,"at":"2026-12-09T15:33:41Z"}}}'::jsonb || jsonb_build_object('sql_at', now())))
    on conflict (k) do update set v = public.game_config.v || case when public.game_config.v ? '1.12.0' then '{}'::jsonb else excluded.v end, updated_at = now();
commit;
