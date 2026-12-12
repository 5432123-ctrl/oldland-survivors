-- 勇者榜改版・伺服器修補（由 tools/gen-patch-rank.mjs 產生，請勿手動修改）
-- 內容和 schema.sql 的 @rank2 段落逐字相同。可以重複執行（滿級時間的還原只補還沒有紀錄的）。不重啟、不停止進場、不改 min_v。
-- 新增：job_reach（第一次滿級的時間）、rank_rec／rank_board／rank_hist／rank_meta（每小時快照與名次歷史）、
--       存檔觸發器 saves_job_reach、rank_get（新版勇者榜）、_rank_standing（未來稱號的資格判定）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '勇者榜改版（Beta）', true);
-- @rank2 ───────────────────────── 勇者榜改版（五大榜・轉職階段・滿級時間；2026-12-13 Beta） ─────────────────────────
-- 取代舊的 job_rank（舊版用戶端仍在用 job_rank_get，正式公開、舊版用戶端退場後再移除）。
-- 規則（使用者定案 2026-12-13）：
--   * 五大榜：all（全職業）＋每個職業系（最初的一轉職業：knight／mage／archer／swordsman；之後新增的系自動出現）。
--     每位玩家在一個榜只出現一次＝取他在這個範圍內「養成進度最高」的一筆職業紀錄；不同職業的經驗不加總。
--   * 養成進度＝轉職階段（一轉 1、二轉 2…，沿著 job.adv[職業].base 往回數；三轉、四轉加進 job.adv 就自動是 3、4）
--     → JOB 等級 → 這一級的經驗 → 達到這個進度的時間（早的在前）。
--   * 滿級（等級 = 這個職業的上限）：只比「第一次滿級的時間」（job_reach，伺服器記錄），不看經驗——
--     最後一場的溢出經驗本來就不會留在存檔（_job_add 滿級時 xp 歸 0），滿級後繼續出征也不會改變任何排序欄位。
--   * 二轉以上的紀錄要真的有資格（_job_can：前一階段已滿級）而且已經轉職過（有 ua 解鎖時間、等級 > 1、有經驗或目前就是這個職業）；
--     只是打開過技能樹而建立的空紀錄不算。一轉紀錄沒有任何經驗時不上榜。
--   * 只有一般玩家（role = 'player'、沒有停權）；訪客與 Google 相同；GM／測試帳號不列入。
--   * 篩選：rank_get(榜, 篩選) 的篩選是 's<階段>'（例 s2＝只看二轉）或職業代碼（例 paladin），從 rank_rec 即時排名。
--   * 每小時一份快照：不再依賴有人打開勇者榜——任何存檔寫入（結算、手記、進城存檔…）都會順便檢查「這個整點算過了沒」，
--     沒算過就重算（排名只會因為存檔改變而改變，所以沒人遊玩的時段不必重算）。打開勇者榜也會檢查一次。重算失敗保留上一份。
--   * 排名歷史（rank_hist）：五大榜前 100 名的名次每次變動記一筆（含掉出 100 名）；rank_board 記下這次與上次的名次、從何時起維持目前的名次。
--     未來的排名稱號用 _rank_standing(帳號) 在伺服器判定資格（本次不發放任何東西）。
create table if not exists public.job_reach (
    user_id uuid not null references auth.users (id) on delete cascade,
    cls     text not null,
    at      timestamptz,   -- 第一次滿級的時間（src = bound 時是「已確認的最晚時間」；unknown 時是空的）
    lo      timestamptz,   -- src = bound 時：已確認的最早可能時間（參考用，不參與排序）
    src     text not null, -- live 伺服器即時記錄／save 存檔的達成時間 at／obs 達成滿級的那一場結算／bound 從歷史資料推得的上限／unknown
    primary key (user_id, cls)
);
alter table public.job_reach enable row level security;
revoke all on public.job_reach from anon, authenticated;

create table if not exists public.rank_rec (        -- 快照：每位一般玩家每一筆可上榜的職業紀錄（篩選用）
    user_id uuid not null,
    cls     text not null,
    sys     text not null,     -- 職業系（最初的一轉職業）
    st      smallint not null, -- 轉職階段
    lv      integer not null,
    xp      bigint not null,   -- 這一級的經驗（滿級為 0）
    mx      boolean not null,  -- 已滿級
    t       timestamptz,       -- 達到這個進度的時間（滿級：第一次滿級的時間）
    name    text,
    primary key (user_id, cls)
);
alter table public.rank_rec enable row level security;
revoke all on public.rank_rec from anon, authenticated;
create table if not exists public.rank_board (      -- 快照：五大榜（每榜每人一列）
    b       text not null,
    user_id uuid not null,
    gen     integer not null,
    rk      integer not null,
    ord     integer not null,
    cls     text,
    st      smallint,
    lv      integer,
    mx      boolean,
    name    text,
    pk      integer,           -- 上一份快照的名次（新上榜 = 空）
    since   timestamptz not null default now(), -- 從這個時間起維持目前的名次
    primary key (b, gen, user_id)
);
create index if not exists rank_board_ord on public.rank_board (b, gen, ord);
alter table public.rank_board enable row level security;
revoke all on public.rank_board from anon, authenticated;
create table if not exists public.rank_hist (       -- 五大榜前 100 名的名次變動
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    b       text not null,
    user_id uuid not null,
    rk      integer,           -- 新名次（空 = 掉出前 100 名）
    pk      integer,           -- 原名次（空 = 新進前 100 名）
    cls     text,
    st      smallint,
    lv      integer
);
create index if not exists rank_hist_b on public.rank_hist (b, at);
create index if not exists rank_hist_u on public.rank_hist (user_id, at);
alter table public.rank_hist enable row level security;
revoke all on public.rank_hist from anon, authenticated;
create table if not exists public.rank_meta (
    id    smallint primary key default 1 check (id = 1),
    at    timestamptz, tried timestamptz, gen integer not null default 0, n integer, err text
);
alter table public.rank_meta enable row level security;
revoke all on public.rank_meta from anon, authenticated;

-- 職業的轉職階段與職業系：{ s 階段, sys 職業系 }（沿著 job.adv[職業].base 往回找，最多 9 階）
create or replace function public._job_stage(p_j jsonb, p_cls text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
    c text := p_cls;
    s integer := 1;
begin
    while p_j -> 'adv' -> c ->> 'base' is not null and s < 9 loop c := p_j -> 'adv' -> c ->> 'base'; s := s + 1; end loop;
    return jsonb_build_object('s', s, 'sys', c);
end $$;

-- 存檔寫入時：記下「第一次滿級」的時間（上一版存檔未滿級、這一版滿級），並順便做每小時的勇者榜重算。
--   等級只會由伺服器函式提高（_job_guard 擋下用戶端），所以這裡看到的跨過滿級一定是結算、手記或 GM 操作。
--   回溯沙漏重置後再次滿級會換成新的時間（重置後以重置後的資料為準）。任何錯誤都不影響存檔本身。
create or replace function public._job_reach_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    j   jsonb;
    v_cls text;
    r   jsonb;
    o   jsonb;
    mx  integer;
begin
    if new.data -> 'job' is distinct from old.data -> 'job' and jsonb_typeof(new.data -> 'job') = 'object' then
        begin
            j := (select g.v -> 'job' from public.game_config g where g.k = 'loot');
            if j is not null then
                for v_cls, r in select t.k, t.x from jsonb_each(new.data -> 'job') t(k, x) loop
                    continue when not coalesce(j -> 'nodes' ? v_cls, false) or jsonb_typeof(r) <> 'object' or jsonb_typeof(r -> 'lv') <> 'number';
                    mx := coalesce((public._job_j(j, v_cls) ->> 'max')::integer, 50);
                    continue when (r ->> 'lv')::numeric < mx;
                    o := case when jsonb_typeof(old.data -> 'job') = 'object' then old.data -> 'job' -> v_cls end;
                    continue when jsonb_typeof(o -> 'lv') = 'number' and (o ->> 'lv')::numeric >= mx;
                    insert into public.job_reach (user_id, cls, at, lo, src) values (new.user_id, v_cls, now(), null, 'live')
                        on conflict (user_id, cls) do update set at = excluded.at, lo = null, src = 'live';
                end loop;
            end if;
        exception when others then null;
        end;
    end if;
    begin perform public._rank_tick(); exception when others then null; end;
    return new;
end $$;
drop trigger if exists saves_job_reach on public.saves;
create trigger saves_job_reach after update on public.saves for each row execute function public._job_reach_trg();

-- 一次性（可重複執行，只補還沒有紀錄的）：替「已經滿級、還沒有滿級時間」的紀錄從可靠的歷史資料還原時間。不改任何存檔。
--   1. 存檔裡伺服器寫的達成時間 job.<職業>.at（v1.13.1 起；滿級後不再變）→ src save
--   2. run_obs 裡「拿到經驗後等級變成滿級」的那一場的結算時間（v1.11.0 起）→ src obs
--   3. 都沒有（在記錄開始前就滿級、或用勇者手記升上去）：用「已經是滿級的第一場出征的開始時間」當上限（手記只能在城鎮使用），
--      再不行用每日存檔備份第一次出現滿級的時間；lo 記下最後一次看到未滿級的備份時間 → src bound
--   4. 完全查不到 → src unknown、時間空著（排在同階段滿級玩家的最後；不捏造時間）
create or replace function public._job_reach_restore() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    j  jsonb := (select g.v -> 'job' from public.game_config g where g.k = 'loot');
    x  record;
    mx integer;
    t  timestamptz;
    v_lo timestamptz;
    v_src text;
    n  integer := 0;
begin
    if j is null then return 0; end if;
    for x in select s.user_id, e.key as cls, e.value as r from public.saves s, jsonb_each(case when jsonb_typeof(s.data -> 'job') = 'object' then s.data -> 'job' else '{}'::jsonb end) e
             where coalesce(j -> 'nodes' ? e.key, false) and jsonb_typeof(e.value -> 'lv') = 'number'
               and not exists (select 1 from public.job_reach jr where jr.user_id = s.user_id and jr.cls = e.key) loop
        mx := coalesce((public._job_j(j, x.cls) ->> 'max')::integer, 50);
        continue when (x.r ->> 'lv')::numeric < mx;
        t := null; v_lo := null; v_src := 'unknown';
        if jsonb_typeof(x.r -> 'at') = 'number' then t := to_timestamp((x.r ->> 'at')::numeric / 1000); v_src := 'save'; end if;
        if t is null then
            select min(o.at) into t from public.run_obs o where o.user_id = x.user_id and o.cls = x.cls and o.jobxp > 0 and o.job_lv >= mx;
            if t is not null then v_src := 'obs'; end if;
        end if;
        if t is null then
            select min(o.started_at) into t from public.run_obs o where o.user_id = x.user_id and o.cls = x.cls and o.job_lv >= mx;
            if t is null then
                select min(b.created_at) into t from public.save_backups b where b.user_id = x.user_id and jsonb_typeof(b.data -> 'job' -> x.cls -> 'lv') = 'number' and (b.data -> 'job' -> x.cls ->> 'lv')::numeric >= mx;
            end if;
            if t is not null then
                v_src := 'bound';
                select max(b.created_at) into v_lo from public.save_backups b where b.user_id = x.user_id and b.created_at < t
                    and coalesce(case when jsonb_typeof(b.data -> 'job' -> x.cls -> 'lv') = 'number' then (b.data -> 'job' -> x.cls ->> 'lv')::numeric end, 1) < mx;
            end if;
        end if;
        insert into public.job_reach (user_id, cls, at, lo, src) values (x.user_id, x.cls, t, v_lo, v_src) on conflict (user_id, cls) do nothing;
        n := n + 1;
    end loop;
    return n;
end $$;

-- 重算一份快照（rank_rec → rank_board 新的一代 → rank_hist 名次變動 → 刪掉舊的一代）。回傳 rank_rec 筆數
create or replace function public._rank_build() returns integer
language plpgsql security definer set search_path = '' as $$
declare
    c   jsonb := (select g.v from public.game_config g where g.k = 'loot');
    j   jsonb := c -> 'job';
    g0  integer := coalesce((select m.gen from public.rank_meta m where m.id = 1), 0);
    g1  integer := g0 + 1;
    n   integer;
begin
    if j is null then return 0; end if;
    delete from public.rank_rec where true; -- pg_safeupdate
    insert into public.rank_rec (user_id, cls, sys, st, lv, xp, mx, t, name)
        select z.user_id, z.cls, z.sys, z.st, z.lv, case when z.mx then 0 else z.xp end, z.mx,
               case when z.mx then (select jr.at from public.job_reach jr where jr.user_id = z.user_id and jr.cls = z.cls)
                    else coalesce(z.at, (select max(o.at) from public.run_obs o where o.user_id = z.user_id and o.cls = z.cls and o.jobxp > 0)) end,
               z.name
        from (
            select y.*, y.lv >= y.lvmax as mx from (
                select sv.user_id, e.key as cls, left(coalesce(p.name, sv.data ->> 'name', '勇者'), 20) as name,
                       (public._job_stage(j, e.key) ->> 'sys') as sys, (public._job_stage(j, e.key) ->> 's')::smallint as st,
                       (public._job_lvxp(e.value, public._job_j(j, e.key)) ->> 'lv')::integer as lv,
                       (public._job_lvxp(e.value, public._job_j(j, e.key)) ->> 'xp')::bigint as xp,
                       coalesce((public._job_j(j, e.key) ->> 'max')::integer, 50) as lvmax,
                       case when jsonb_typeof(e.value -> 'at') = 'number' then to_timestamp((e.value ->> 'at')::numeric / 1000) end as at,
                       e.value as r, sv.data as d
                from public.saves sv join public.profiles p on p.id = sv.user_id,
                     jsonb_each(case when jsonb_typeof(sv.data -> 'job') = 'object' then sv.data -> 'job' else '{}'::jsonb end) e
                where p.role = 'player' and not p.banned and coalesce(j -> 'nodes' ? e.key, false) and jsonb_typeof(e.value) = 'object'
            ) y
            where case when y.st = 1 then y.lv > 1 or y.xp > 0
                       else public._job_can(y.d, y.cls, c) and (y.r ? 'ua' or y.lv > 1 or y.xp > 0 or y.d ->> 'cls' = y.cls) end
        ) z;
    get diagnostics n = row_count;
    -- 五大榜：每人在每個榜取最高進度的一筆
    insert into public.rank_board (b, user_id, gen, rk, ord, cls, st, lv, mx, name, pk, since)
        select q.b, q.user_id, g1, q.rk, q.ord, q.cls, q.st, q.lv, q.mx, q.name, o.rk,
               case when o.rk is not null and o.rk = q.rk then o.since else now() end
        from (
            select w.*, rank() over (partition by w.b order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last) as rk,
                   row_number() over (partition by w.b order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last, w.user_id) as ord
            from (
                select distinct on (u.b, u.user_id) u.* from (
                    select 'all' as b, r.* from public.rank_rec r union all select r.sys as b, r.* from public.rank_rec r) u
                order by u.b, u.user_id, u.st desc, u.lv desc, u.xp desc, u.t asc nulls last, u.cls
            ) w
        ) q
        left join public.rank_board o on o.b = q.b and o.gen = g0 and o.user_id = q.user_id;
    -- 名次變動（前 100 名）：新進、名次改變、掉出
    insert into public.rank_hist (b, user_id, rk, pk, cls, st, lv)
        select coalesce(nw.b, od.b), coalesce(nw.user_id, od.user_id), nw.rk, od.rk, coalesce(nw.cls, od.cls), coalesce(nw.st, od.st), coalesce(nw.lv, od.lv)
        from (select * from public.rank_board where gen = g1 and ord <= 100) nw
        full join (select * from public.rank_board where gen = g0 and ord <= 100) od on od.b = nw.b and od.user_id = nw.user_id
        where nw.rk is distinct from od.rk;
    delete from public.rank_board where gen <> g1;
    insert into public.rank_meta (id, gen) values (1, g1) on conflict (id) do update set gen = excluded.gen;
    return n;
end $$;

-- 每小時最多重算一次（這個整點算過就跳過；剛失敗 10 分鐘內不重試；別人正在算就用舊的）
create or replace function public._rank_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare
    m public.rank_meta;
    n integer;
begin
    select * into m from public.rank_meta where id = 1;
    if m.at is not null and m.at >= date_trunc('hour', now()) then return; end if;
    if m.tried is not null and m.tried > now() - interval '10 minutes' and (m.at is null or m.tried > m.at) then return; end if;
    if not pg_try_advisory_xact_lock(hashtext('oldland_rank2')) then return; end if;
    begin
        n := public._rank_build();
        insert into public.rank_meta (id, at, tried, n, err) values (1, now(), now(), n, null)
            on conflict (id) do update set at = excluded.at, tried = excluded.tried, n = excluded.n, err = null;
    exception when others then
        insert into public.rank_meta (id, tried, err) values (1, now(), left(sqlerrm, 200))
            on conflict (id) do update set tried = excluded.tried, err = excluded.err;
    end;
end $$;

-- 未來排名稱號的資格判定（伺服器端，本次不發放任何東西）：這個帳號目前在五大榜的名次與「從何時起維持這個名次」。
--   回傳 { 榜: { r 名次, since 毫秒, st 階段, c 職業 } }；不在榜上的榜不列。GM／測試帳號、停權帳號一律是 {}。
create or replace function public._rank_standing(p_uid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_object_agg(r.b, jsonb_build_object('r', r.rk, 'since', floor(extract(epoch from r.since) * 1000)::bigint, 'st', r.st, 'c', r.cls)), '{}'::jsonb)
    from public.rank_board r where r.user_id = p_uid and r.gen = (select m.gen from public.rank_meta m where m.id = 1)
$$;

-- 開勇者榜。p_f = ''：五大榜各前 20 名＋自己在五大榜的名次（切換主頁籤不必再連線）
--   回傳 { at, gen, top: { 榜: [{ r, n, c, s, lv, m }] }, me: { 榜: { r, c, s, lv, m } }, cnt: { 榜: 人數 }, ex }
-- p_f = 's<階段>' 或職業代碼：只回傳這個榜在這個篩選下的前 20 名與自己的名次 { at, b, f, list, me, cnt, ex }
create or replace function public.rank_get(p_b text default 'all', p_f text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    g    integer;
    v_at bigint;
    v_st integer;
    res  jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then raise exception 'no profile' using errcode = '28000'; end if;
    perform public._rank_tick();
    select m.gen, floor(extract(epoch from m.at) * 1000)::bigint into g, v_at from public.rank_meta m where m.id = 1;
    if coalesce(p_f, '') = '' then
        return jsonb_build_object('at', v_at, 'gen', g, 'ex', p.role <> 'player' or p.banned,
            'top', coalesce((select jsonb_object_agg(t.b, t.l) from (
                select r.b, jsonb_agg(jsonb_build_object('r', r.rk, 'n', r.name, 'c', r.cls, 's', r.st, 'lv', r.lv, 'm', r.mx) order by r.ord) as l
                from public.rank_board r where r.gen = g and r.ord <= 20 group by r.b) t), '{}'::jsonb),
            'cnt', coalesce((select jsonb_object_agg(t.b, t.n) from (select r.b, count(*) as n from public.rank_board r where r.gen = g group by r.b) t), '{}'::jsonb),
            'me', coalesce((select jsonb_object_agg(r.b, jsonb_build_object('r', r.rk, 'c', r.cls, 's', r.st, 'lv', r.lv, 'm', r.mx)) from public.rank_board r where r.gen = g and r.user_id = uid), '{}'::jsonb));
    end if;
    if coalesce(p_b, '') !~ '^[a-z0-9_]{1,24}$' or p_f !~ '^[a-z0-9_]{1,24}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    v_st := case when p_f ~ '^s[1-9]$' then substr(p_f, 2)::integer end;
    with f as (
        select r.* from public.rank_rec r
        where (p_b = 'all' or r.sys = p_b) and (case when v_st is not null then r.st = v_st else r.cls = p_f end)),
    w as (select distinct on (f.user_id) f.* from f order by f.user_id, f.st desc, f.lv desc, f.xp desc, f.t asc nulls last, f.cls),
    q as (select w.*, rank() over (order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last) as rk,
                 row_number() over (order by w.st desc, w.lv desc, w.xp desc, w.t asc nulls last, w.user_id) as ord from w)
    select jsonb_build_object('at', v_at, 'b', p_b, 'f', p_f, 'ex', p.role <> 'player' or p.banned, 'cnt', (select count(*) from q),
        'list', coalesce((select jsonb_agg(jsonb_build_object('r', q.rk, 'n', q.name, 'c', q.cls, 's', q.st, 'lv', q.lv, 'm', q.mx) order by q.ord) from q where q.ord <= 20), '[]'::jsonb),
        'me', (select jsonb_build_object('r', q.rk, 'c', q.cls, 's', q.st, 'lv', q.lv, 'm', q.mx) from q where q.user_id = uid))
    into res;
    return res;
end $$;

select public._job_reach_restore();

revoke execute on function public._job_stage(jsonb, text), public._job_reach_trg(), public._job_reach_restore(), public._rank_build(), public._rank_tick(), public._rank_standing(uuid) from public, anon, authenticated;
revoke execute on function public.rank_get(text, text) from public, anon;
grant execute on function public.rank_get(text, text) to authenticated;
-- 王者稱號的身分核對（v1.15.1）：城鎮的頭頂稱號不能只看名字（大廳的名字是各用戶端自己送的，可以假冒）。
--   持有者向伺服器取一個展示憑證（綁定 帳號＋這次連線的大廳代號＋10 分鐘時段，用伺服器金鑰簽），隨位置一起送出；
--   看到的人把「名字＋大廳代號＋憑證」批次交給 rank_title_ok 核對：名字必須是目前快照的第一名、憑證必須是這個帳號為這個大廳代號簽的（這個或上一個時段）。
--   假冒名字的人拿不到別人帳號的憑證；抄別人的憑證也要同時冒用對方的大廳代號，而且 20 分鐘內就失效。
create or replace function public._rank_ttok(p_uid uuid, p_nid text, p_b bigint) returns text
language sql stable security definer set search_path = '' as $$
    select case when coalesce((select g.v ->> 'key' from public.game_config g where g.k = 'spec'), '') = '' or p_uid is null or coalesce(p_nid, '') = '' then '' else
        left(encode(sha256(convert_to((select g.v ->> 'key' from public.game_config g where g.k = 'spec') || ':rank:' || p_uid::text || '|' || p_nid || '|' || p_b, 'UTF8')), 'hex'), 16) end
$$;
-- 自己的展示憑證：{ ok, bs: [拿到第一名的榜], tok }（沒有第一名時沒有 tok）
create or replace function public.rank_title_tok(p_nid text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    bs  jsonb;
begin
    if uid is null or coalesce(p_nid, '') !~ '^[a-z0-9]{1,16}$' then return jsonb_build_object('ok', false); end if;
    select jsonb_agg(r.b order by r.b) into bs from public.rank_board r where r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.user_id = uid;
    if bs is null then return jsonb_build_object('ok', true, 'bs', '[]'::jsonb); end if;
    return jsonb_build_object('ok', true, 'bs', bs, 'tok', public._rank_ttok(uid, p_nid, floor(extract(epoch from now()) / 600)::bigint));
end $$;
-- 核對別人：[[名字, 大廳代號, 憑證], …]（最多 20 筆）→ 每筆回傳他目前拿到第一名的榜（陣列），核對不過是 null
create or replace function public.rank_title_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) <> 'array' or jsonb_array_length(p_q) > 20 then '[]'::jsonb
        else coalesce((select jsonb_agg((
                select jsonb_agg(r.b order by r.b) from public.rank_board r
                where jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and length(x ->> 1) <= 16
                  and r.gen = (select m.gen from public.rank_meta m where m.id = 1) and r.ord = 1 and r.name = x ->> 0
                  and x ->> 2 in (public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint),
                                  public._rank_ttok(r.user_id, x ->> 1, floor(extract(epoch from now()) / 600)::bigint - 1))
            ) order by i) from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;
revoke execute on function public._rank_ttok(uuid, text, bigint) from public, anon, authenticated;
revoke execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) from public, anon;
grant execute on function public.rank_title_tok(text), public.rank_title_ok(jsonb) to authenticated;
-- @rank2-end
commit;
