-- @rebuild-begin
-- ───────────────────────── 晨曦城全民重建（T-REBUILD，2027-01-02 Beta） ─────────────────────────
-- 全服玩家把建築材料、金幣、鑽石捐給開放中的工程，換成「重建貢獻點數」；工程的點數滿了就完工。捐出去的資源永久消耗，不發資源、不加戰力。
--   * 建築材料（木材 wood、石材 stone、鐵礦 iron）是帳號上的數量（rb_acct，分站別），不進背包、不進存檔：副本結算時額外入帳（_rb_run，
--     只看伺服器自己記的菁英、頭目、領主數，手動與自動狩獵相同），不取代任何既有掉落。目前不能交易（交易規則由創辦人裁定）。
--   * 工程（rb_proj）：locked 未開放｜open 開放捐獻｜paused 暫停｜done 完工。只有 GM 能開放、暫停、關閉、改需求；只有 open 的工程收捐獻。
--     每一筆捐獻最多收到工程剩下的點數為止：用不到的資源不扣（「已完成或沒開放就不扣」對同時送出的請求也成立——工程列上鎖）。
--   * 個人累計貢獻（rb_acct.pts）跨工程累計、永久保留；每一筆捐獻記在 rb_log（永久、同一個請求代號只算一次）。
--   * 排行榜每天刷新一次（台灣時間換日後第一個讀取或捐獻的人順手刷新；刷新發生在當天任何捐獻入帳之前，所以內容就是 00:00 的狀態），
--     每天留一份快照（rb_rank_hist）。排名只算累計，不因刷新或工程完工歸零。重建期間只預覽稱號、不發。
--   * 最後一項工程完工的那一筆捐獻，在同一個交易裡用實際累計重新結算（_rb_final）：寫入永久名單 rb_final（所有捐過的人）、發前 30 名的限定稱號、之後不再變動。
--   * 站別：Beta 與內測服共用資料庫——材料、貢獻、工程、排行全部分站別；Beta 站的金幣與鑽石只扣測試錢包（soul_tdia），不碰存檔。
--   * 開關 game_config 'rebuild'.on = { prod, beta }（off｜tester｜all），沒有設定＝關閉。數值全部在設定裡（掉落、換算、各工程需求），改設定就生效。
--   * 帳號被刪除時這些紀錄仍然留著（user_id 不設外鍵），名稱另存一份，紀念碑不會少人。
insert into public.game_config (k, v) values ('rebuild', '{
  "on": {"prod": "off", "beta": "tester"},
  "drop": {"elite": 25000, "king": 1, "lord": 3, "cap": 400, "w": [60, 30, 10]},
  "pt": {"wood": 1, "stone": 2, "iron": 4, "gold": 100, "dia": 30},
  "max": {"mat": 99999, "gold": 100000000, "dia": 1000000},
  "proj": {
    "bridge": {"ord": 1, "need": 150000},
    "base":   {"ord": 2, "need": 450000},
    "guild":  {"ord": 3, "need": 500000},
    "market": {"ord": 4, "need": 400000},
    "casino": {"ord": 5, "need": 400000},
    "castle": {"ord": 6, "need": 700000}
  },
  "titles": [[1, 1, "rb1"], [2, 2, "rb2"], [3, 3, "rb3"], [4, 10, "rb4"], [11, 20, "rb5"], [21, 30, "rb6"]]
}'::jsonb) on conflict (k) do nothing;
-- 六種限定稱號（不帶任何能力）。sk＝用戶端畫專屬造型用的代號
update public.game_config g set v = jsonb_set(g.v, '{defs}', coalesce(g.v -> 'defs', '{}'::jsonb) || '{
  "rb1": {"n": "這座城我買的", "c": "#ffd75a", "t": 9, "sk": "rb1", "src": "晨曦城重建貢獻第 1 名"},
  "rb2": {"n": "差點蓋到破產", "c": "#e8eef6", "t": 8, "sk": "rb2", "src": "晨曦城重建貢獻第 2 名"},
  "rb3": {"n": "工地主任", "c": "#ffb347", "t": 7, "sk": "rb3", "src": "晨曦城重建貢獻第 3 名"},
  "rb4": {"n": "不要問我花多少", "c": "#c9a0ff", "t": 6, "sk": "rb4", "src": "晨曦城重建貢獻第 4～10 名"},
  "rb5": {"n": "搬磚搬到懷疑人生", "c": "#e0906a", "t": 5, "sk": "rb5", "src": "晨曦城重建貢獻第 11～20 名"},
  "rb6": {"n": "這裡有我的一塊磚", "c": "#9fd08a", "t": 4, "sk": "rb6", "src": "晨曦城重建貢獻第 21～30 名"}
}'::jsonb) where g.k = 'titles' and not coalesce(g.v -> 'defs', '{}'::jsonb) ? 'rb1';

create table if not exists public.rb_proj (
    env       text not null check (env in ('prod', 'beta')),
    id        text not null check (id ~ '^[a-z0-9_]{1,16}$'),
    ord       integer not null default 0,
    need      bigint not null check (need > 0),
    pts       bigint not null default 0 check (pts >= 0),
    st        text not null default 'locked' check (st in ('locked', 'open', 'paused', 'done')),
    opened_at timestamptz,
    done_at   timestamptz,
    done_by   uuid,                      -- 補上最後一筆的人
    primary key (env, id)
);
create table if not exists public.rb_acct (
    user_id  uuid not null,              -- 不設外鍵：帳號刪除後紀念碑仍然留著
    env      text not null check (env in ('prod', 'beta')),
    wood     integer not null default 0 check (wood >= 0),
    stone    integer not null default 0 check (stone >= 0),
    iron     integer not null default 0 check (iron >= 0),
    got      bigint not null default 0,  -- 累計取得的材料（三種合計）
    pts      bigint not null default 0 check (pts >= 0),  -- 個人累計貢獻點數（永久）
    d_mat    bigint not null default 0,  -- 累計捐出的材料、金幣、鑽石
    d_gold   numeric not null default 0,
    d_dia    numeric not null default 0,
    n        integer not null default 0, -- 捐獻次數
    name     text not null default '',   -- 最近一次捐獻時的名稱（帳號不在了才用）
    first_at timestamptz,
    last_at  timestamptz,                -- 最近一次捐獻（同分時先到的排前面）
    primary key (user_id, env)
);
create index if not exists rb_acct_rank on public.rb_acct (env, pts desc) where pts > 0;
create table if not exists public.rb_log (
    id      bigint generated always as identity primary key,
    at      timestamptz not null default now(),
    user_id uuid not null,
    env     text not null,
    proj    text not null,
    key     text not null,
    wood    integer not null default 0,
    stone   integer not null default 0,
    iron    integer not null default 0,
    gold    numeric not null default 0,
    dia     numeric not null default 0,
    pts     bigint not null,
    p0      bigint not null,             -- 這一筆之前、之後的工程點數
    p1      bigint not null,
    cur     text not null default 'save',-- save＝存檔裡的金幣鑽石｜test＝Beta 測試錢包
    res     jsonb not null,              -- 回給玩家的結果（重送時原樣回覆）
    unique (user_id, env, key)
);
create index if not exists rb_log_at on public.rb_log (env, at desc);
create index if not exists rb_log_user on public.rb_log (user_id, env, id desc);
create table if not exists public.rb_state (
    env      text primary key check (env in ('prod', 'beta')),
    ver      bigint not null default 0,  -- 工程狀態每變一次加一
    rank_day date,                       -- 排行榜最近一次刷新的台灣日期
    rank_at  timestamptz,
    final_at timestamptz                 -- 最終結算的時間（有值＝重建結束、資料凍結）
);
create table if not exists public.rb_rank (
    env     text not null,
    user_id uuid not null,
    r       integer not null,
    pts     bigint not null,
    primary key (env, user_id)
);
create index if not exists rb_rank_r on public.rb_rank (env, r);
create table if not exists public.rb_rank_hist (
    env  text not null,
    day  date not null,
    at   timestamptz not null default now(),
    kind text not null default 'day',    -- day 每日快照｜final 最終結算
    n    integer not null,               -- 上榜人數
    tot  bigint not null,                -- 全部人的貢獻合計
    rows jsonb not null,                 -- [[名次, 帳號, 名稱, 點數], …]（全部）
    primary key (env, day, kind)
);
create table if not exists public.rb_final (
    env     text not null,
    user_id uuid not null,
    r       integer not null,
    pts     bigint not null,
    name    text not null,
    title   text,
    at      timestamptz not null default now(),
    primary key (env, user_id)
);
create index if not exists rb_final_r on public.rb_final (env, r);
alter table public.rb_proj enable row level security;
alter table public.rb_acct enable row level security;
alter table public.rb_log enable row level security;
alter table public.rb_state enable row level security;
alter table public.rb_rank enable row level security;
alter table public.rb_rank_hist enable row level security;
alter table public.rb_final enable row level security;
revoke all on public.rb_proj, public.rb_acct, public.rb_log, public.rb_state, public.rb_rank, public.rb_rank_hist, public.rb_final from anon, authenticated;

create or replace function public._rb_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'rebuild'), '{}'::jsonb)
$$;
create or replace function public._rb_on(p_role text, p_env text) returns boolean
language sql stable security definer set search_path = '' as $$
    select public._hunt_mode(public._rb_cfg(), 'on', p_role, p_env)
$$;
-- 設定裡的整數（沒有或不合法＝預設值；不會是負的）
create or replace function public._rb_i(p_v jsonb, p_def bigint) returns bigint
language sql immutable set search_path = '' as $$
    select case when jsonb_typeof(p_v) = 'number' and (p_v #>> '{}')::numeric between 0 and 1e15 then floor((p_v #>> '{}')::numeric)::bigint else p_def end
$$;
-- 這一站的工程列與狀態列：照設定補齊（已經有的不動，需求以資料表為準——GM 改需求改的是資料表）
create or replace function public._rb_seed(p_env text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c jsonb := public._rb_cfg();
begin
    insert into public.rb_state (env) values (p_env) on conflict (env) do nothing;
    if jsonb_typeof(c -> 'proj') = 'object' then
        insert into public.rb_proj (env, id, ord, need)
            select p_env, e.key, public._rb_i(e.value -> 'ord', 0)::integer, greatest(public._rb_i(e.value -> 'need', 1), 1) from jsonb_each(c -> 'proj') e where e.key ~ '^[a-z0-9_]{1,16}$'
            on conflict (env, id) do nothing;
    end if;
end $$;
-- 排名用的名單：有貢獻、沒有被停權；正式站不算 GM 與測試者。同分先到的在前
create or replace function public._rb_calc(p_env text) returns table (r integer, user_id uuid, name text, pts bigint)
language sql stable security definer set search_path = '' as $$
    select (row_number() over (order by a.pts desc, a.last_at, a.user_id))::integer, a.user_id, coalesce(nullif(f.name, ''), nullif(a.name, ''), '冒險者'), a.pts
    from public.rb_acct a left join public.profiles f on f.id = a.user_id
    where a.env = p_env and a.pts > 0 and not coalesce(f.banned, false) and (p_env <> 'prod' or coalesce(f.role, 'player') = 'player')
$$;
-- 名次對應的限定稱號（沒有＝null）
create or replace function public._rb_title(p_c jsonb, p_r integer) returns text
language sql immutable set search_path = '' as $$
    select t.x ->> 2 from jsonb_array_elements(case when jsonb_typeof(p_c -> 'titles') = 'array' then p_c -> 'titles' else '[]'::jsonb end) t(x)
        where p_r between (t.x ->> 0)::integer and (t.x ->> 1)::integer limit 1
$$;
-- 每日刷新排行榜（台灣時間換日後的第一次呼叫才做；同時只有一個人做，其他人直接略過）。重建結束後不再刷新
create or replace function public._rb_tick(p_env text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
    today date := (now() at time zone 'Asia/Taipei')::date;
    s public.rb_state;
begin
    select * into s from public.rb_state x where x.env = p_env;
    if not found or s.final_at is not null or s.rank_day is not distinct from today then return; end if;
    if not pg_try_advisory_xact_lock(7742051, hashtext(p_env)) then return; end if;
    select * into s from public.rb_state x where x.env = p_env for update;
    if s.final_at is not null or s.rank_day is not distinct from today then return; end if;
    delete from public.rb_rank k where k.env = p_env;
    insert into public.rb_rank (env, user_id, r, pts) select p_env, c.user_id, c.r, c.pts from public._rb_calc(p_env) c;
    insert into public.rb_rank_hist (env, day, kind, n, tot, rows)
        select p_env, today, 'day', count(*)::integer, coalesce(sum(c.pts), 0)::bigint, coalesce(jsonb_agg(jsonb_build_array(c.r, c.user_id, c.name, c.pts) order by c.r), '[]'::jsonb) from public._rb_calc(p_env) c
        on conflict (env, day, kind) do nothing;
    update public.rb_state x set rank_day = today, rank_at = now() where x.env = p_env;
end $$;
-- 最終結算：用實際累計重新排名、寫入永久名單、發前 30 名的限定稱號。只會成功一次（final_at）
create or replace function public._rb_settle(p_env text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
    c jsonb := public._rb_cfg();
    s public.rb_state;
    today date := (now() at time zone 'Asia/Taipei')::date;
    x record;
begin
    select * into s from public.rb_state z where z.env = p_env for update;
    if not found or s.final_at is not null then return false; end if;
    if exists (select 1 from public.rb_proj p where p.env = p_env and p.st <> 'done') or not exists (select 1 from public.rb_proj p where p.env = p_env) then return false; end if;
    delete from public.rb_rank k where k.env = p_env;
    insert into public.rb_rank (env, user_id, r, pts) select p_env, k.user_id, k.r, k.pts from public._rb_calc(p_env) k;
    -- 永久名單：所有捐過的人（被排除在排名外的——停權、正式站的 GM 與測試者——也留名，名次 0）
    insert into public.rb_final (env, user_id, r, pts, name, title)
        select p_env, a.user_id, coalesce(k.r, 0), a.pts, coalesce(nullif(f.name, ''), nullif(a.name, ''), '冒險者'), case when k.r is not null then public._rb_title(c, k.r) end
        from public.rb_acct a left join public.rb_rank k on k.env = p_env and k.user_id = a.user_id left join public.profiles f on f.id = a.user_id
        where a.env = p_env and a.pts > 0
        on conflict (env, user_id) do nothing;
    insert into public.rb_rank_hist (env, day, kind, n, tot, rows)
        select p_env, today, 'final', count(*)::integer, coalesce(sum(k.pts), 0)::bigint, coalesce(jsonb_agg(jsonb_build_array(k.r, k.user_id, k.name, k.pts) order by k.r), '[]'::jsonb) from public._rb_calc(p_env) k
        on conflict (env, day, kind) do nothing;
    for x in select f.user_id, f.title from public.rb_final f where f.env = p_env and f.title is not null loop
        perform public._title_grant(x.user_id, p_env, x.title, null, '晨曦城重建', 'rb:final'); -- 同一個憑證只發一次
    end loop;
    update public.rb_state z set final_at = now(), rank_day = today, rank_at = now(), ver = z.ver + 1 where z.env = p_env;
    return true;
end $$;
-- 工程完工（呼叫前已鎖住工程列）。回傳全服廣播的編號；最後一項完工時順便做最終結算
create or replace function public._rb_done(p_env text, p_id text, p_uid uuid, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare bc bigint; fin boolean := false;
begin
    update public.rb_proj p set st = 'done', done_at = now(), done_by = p_uid where p.env = p_env and p.id = p_id and p.st <> 'done';
    if not found then return jsonb_build_object('bc', null, 'final', false); end if;
    update public.rb_state z set ver = z.ver + 1 where z.env = p_env;
    fin := public._rb_settle(p_env);
    begin
        insert into public.world_bc (env, kind, ukey, user_id, data) values (p_env, 'rebuild', 'rb:' || p_env || ':' || p_id, p_uid, jsonb_build_object('p', p_id, 'n', coalesce(p_name, ''), 'fin', fin))
            on conflict (ukey) do nothing returning id into bc;
    exception when others then bc := null;
    end;
    return jsonb_build_object('bc', bc, 'final', fin);
end $$;
-- 一場狩獵結算時的建築材料（_run_finish 呼叫；失敗不影響結算）。只看伺服器記的菁英、頭目、領主數。回傳 { w, s, i }
create or replace function public._rb_run(p_r public.runs) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    c jsonb := public._rb_cfg(); dr jsonb; rl text; env0 text; sd bigint; i integer; n integer := 0; cap integer;
    w0 integer; w1 integer; w2 integer; tot integer; h bigint; got integer[] := array[0, 0, 0];
begin
    dr := c -> 'drop';
    if jsonb_typeof(dr) is distinct from 'object' then return null; end if;
    select p.role into rl from public.profiles p where p.id = p_r.user_id;
    env0 := public._hunt_env(rl);
    if not public._rb_on(rl, env0) then return null; end if;
    if exists (select 1 from public.rb_state s where s.env = env0 and s.final_at is not null) then return null; end if; -- 重建結束：不再掉材料
    w0 := public._rb_i(dr -> 'w' -> 0, 1)::integer; w1 := public._rb_i(dr -> 'w' -> 1, 1)::integer; w2 := public._rb_i(dr -> 'w' -> 2, 1)::integer; tot := greatest(w0 + w1 + w2, 1);
    cap := least(public._rb_i(dr -> 'cap', 400), 5000)::integer;
    sd := public._xmas_seed(p_r.id);
    -- 菁英：每隻照機率（十萬分之幾）掉一個
    for i in 1 .. least(greatest(p_r.elites, 0), 300) loop
        if public._xmas_h(sd, 5000000 + i) % 100000 < least(public._rb_i(dr -> 'elite', 0), 100000) then
            h := public._xmas_h(sd, 6000000 + i) % tot; got[case when h < w0 then 1 when h < w0 + w1 then 2 else 3 end] := got[case when h < w0 then 1 when h < w0 + w1 then 2 else 3 end] + 1; n := n + 1;
        end if;
    end loop;
    -- 頭目、領主：每隻固定掉幾個
    for i in 1 .. least(greatest(p_r.kings, 0), 20) * least(public._rb_i(dr -> 'king', 0), 50)::integer + least(greatest(p_r.lords, 0), 20) * least(public._rb_i(dr -> 'lord', 0), 50)::integer loop
        h := public._xmas_h(sd, 7000000 + i) % tot; got[case when h < w0 then 1 when h < w0 + w1 then 2 else 3 end] := got[case when h < w0 then 1 when h < w0 + w1 then 2 else 3 end] + 1; n := n + 1;
    end loop;
    if n <= 0 then return null; end if;
    if n > cap then -- 超過每場上限：三種等比例縮小
        got[1] := got[1] * cap / n; got[2] := got[2] * cap / n; got[3] := got[3] * cap / n; n := got[1] + got[2] + got[3];
        if n <= 0 then return null; end if;
    end if;
    insert into public.rb_acct as a (user_id, env, wood, stone, iron, got) values (p_r.user_id, env0, got[1], got[2], got[3], n)
        on conflict (user_id, env) do update set wood = a.wood + excluded.wood, stone = a.stone + excluded.stone, iron = a.iron + excluded.iron, got = a.got + excluded.got;
    perform public._econ(p_r.user_id, jsonb_build_object('rb_mat_in|' || p_r.dungeon || '@' || p_r.diff, n));
    return jsonb_build_object('w', got[1], 's', got[2], 'i', got[3]);
end $$;
-- 玩家看到的狀態（工程、自己的材料與貢獻、換算比例）
create or replace function public._rb_view(p_uid uuid, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('on', true, 'env', p_env, 'pt', public._rb_cfg() -> 'pt', 'ver', s.ver, 'final', s.final_at is not null, 'final_at', s.final_at, 'rank_at', s.rank_at,
        'proj', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'ord', p.ord, 'need', p.need, 'pts', least(p.pts, p.need), 'st', p.st, 'done_at', p.done_at) order by p.ord, p.id) from public.rb_proj p where p.env = p_env), '[]'::jsonb),
        'me', (select jsonb_build_object('wood', coalesce(a.wood, 0), 'stone', coalesce(a.stone, 0), 'iron', coalesce(a.iron, 0), 'pts', coalesce(a.pts, 0), 'n', coalesce(a.n, 0),
                   'r', (select k.r from public.rb_rank k where k.env = p_env and k.user_id = p_uid))
               from (select 1) z left join public.rb_acct a on a.user_id = p_uid and a.env = p_env),
        'donors', (select count(*) from public.rb_acct a where a.env = p_env and a.pts > 0),
        'tw', case when p_env = 'beta' then public._soul_tw(p_uid) end)
    from public.rb_state s where s.env = p_env
$$;
-- 讀取重建狀態（進城鎮、每分鐘、打開工程介面時）。順手做每日排行刷新——這是唯一的寫入，屬於整理，不改變任何人的資產
create or replace function public.rb_state() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; env0 text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role);
    if not public._rb_on(p.role, env0) then return jsonb_build_object('ok', true, 'on', false); end if;
    perform public._seat_chk(null); -- 單一操作權：被別的裝置取代的頁面不再讀寫
    perform public._rb_seed(env0);
    perform public._rb_tick(env0);
    return jsonb_build_object('ok', true) || public._rb_view(uid, env0);
end $$;
-- 捐獻。p_key：這一次操作的代號（重送同一個代號只算一次，原樣回覆第一次的結果）。材料、金幣、鑽石可以一起捐；
--   依序收材料 → 金幣 → 鑽石，收到工程剩下的點數為止，用不到的不扣。金幣以「換 1 點要幾枚」為單位，零頭不收。
create or replace function public.rb_donate(p_proj text, p_wood integer, p_stone integer, p_iron integer, p_gold numeric, p_dia integer, p_rev integer, p_key text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._rb_cfg(); env0 text;
    d jsonb; rv integer; lg public.rb_log; a public.rb_acct; pj public.rb_proj; tw public.soul_tdia;
    pw bigint; ps bigint; pi bigint; gpp bigint; dpp bigint;
    ow integer; os integer; oi integer; og numeric; od integer;
    uw integer := 0; us integer := 0; ui integer := 0; ug numeric := 0; ud integer := 0;
    hg numeric; hd numeric; rem bigint; credit bigint; p0 bigint; res jsonb; dn jsonb := '{}'::jsonb; isdone boolean := false;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('rebuild', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    env0 := public._hunt_env(p.role);
    if not public._rb_on(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_key, '') !~ '^[A-Za-z0-9_-]{8,40}$' or coalesce(p_proj, '') !~ '^[a-z0-9_]{1,16}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    ow := least(greatest(coalesce(p_wood, 0), 0), public._rb_i(c -> 'max' -> 'mat', 99999))::integer;
    os := least(greatest(coalesce(p_stone, 0), 0), public._rb_i(c -> 'max' -> 'mat', 99999))::integer;
    oi := least(greatest(coalesce(p_iron, 0), 0), public._rb_i(c -> 'max' -> 'mat', 99999))::integer;
    og := least(greatest(floor(coalesce(p_gold, 0)), 0), public._rb_i(c -> 'max' -> 'gold', 100000000));
    od := least(greatest(coalesce(p_dia, 0), 0), public._rb_i(c -> 'max' -> 'dia', 1000000))::integer;
    pw := public._rb_i(c -> 'pt' -> 'wood', 0); ps := public._rb_i(c -> 'pt' -> 'stone', 0); pi := public._rb_i(c -> 'pt' -> 'iron', 0);
    gpp := public._rb_i(c -> 'pt' -> 'gold', 0); dpp := public._rb_i(c -> 'pt' -> 'dia', 0);
    perform public._rb_seed(env0);
    -- 上鎖順序：這一站的重建狀態列（同一站的捐獻因此一筆一筆來）→ 存檔 → 自己的重建帳 → 測試錢包 → 工程
    perform 1 from public.rb_state z where z.env = env0 for update;
    perform public._rb_tick(env0); -- 換日後的第一筆：先把 00:00 的排行定下來，再入帳
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', null); end if;
    select * into lg from public.rb_log l where l.user_id = uid and l.env = env0 and l.key = p_key;
    if found then -- 同一個代號已經做過：原樣回覆，不再扣
        return lg.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', d) || public._rb_view(uid, env0);
    end if;
    if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    insert into public.rb_acct (user_id, env) values (uid, env0) on conflict (user_id, env) do nothing;
    select * into a from public.rb_acct x where x.user_id = uid and x.env = env0 for update;
    if env0 = 'beta' then
        insert into public.soul_tdia (user_id) values (uid) on conflict (user_id) do nothing;
        select * into tw from public.soul_tdia t where t.user_id = uid for update;
        hg := coalesce(tw.g, 0); hd := coalesce(tw.n, 0);
    else
        hg := case when jsonb_typeof(d -> 'gold') = 'number' then (d ->> 'gold')::numeric else 0 end;
        hd := case when jsonb_typeof(d -> 'dia') = 'number' then (d ->> 'dia')::numeric else 0 end;
    end if;
    if ow > a.wood or os > a.stone or oi > a.iron or og > hg or od > hd then return jsonb_build_object('ok', false, 'reason', 'short') || public._rb_view(uid, env0); end if;
    select * into pj from public.rb_proj x where x.env = env0 and x.id = p_proj for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if pj.st <> 'open' then return jsonb_build_object('ok', false, 'reason', case pj.st when 'done' then 'done' when 'paused' then 'paused' else 'locked' end) || public._rb_view(uid, env0); end if;
    if exists (select 1 from public.rb_state s where s.env = env0 and s.final_at is not null) then return jsonb_build_object('ok', false, 'reason', 'done') || public._rb_view(uid, env0); end if;
    p0 := pj.pts; rem := pj.need - pj.pts;
    if rem <= 0 then return jsonb_build_object('ok', false, 'reason', 'done') || public._rb_view(uid, env0); end if;
    -- 依序收到剩下的點數為止
    if pw > 0 and rem > 0 then uw := least(ow, ceil(rem::numeric / pw))::integer; rem := rem - uw * pw; end if;
    if ps > 0 and rem > 0 then us := least(os, ceil(rem::numeric / ps))::integer; rem := rem - us * ps; end if;
    if pi > 0 and rem > 0 then ui := least(oi, ceil(rem::numeric / pi))::integer; rem := rem - ui * pi; end if;
    if gpp > 0 and rem > 0 then ug := least(floor(og / gpp), rem) * gpp; rem := rem - (ug / gpp)::bigint; end if;
    if dpp > 0 and rem > 0 then ud := least(od, ceil(rem::numeric / dpp))::integer; rem := rem - ud * dpp; end if;
    credit := uw * pw + us * ps + ui * pi + case when gpp > 0 then (ug / gpp)::bigint else 0 end + ud * dpp;
    if credit <= 0 then return jsonb_build_object('ok', false, 'reason', 'none') || public._rb_view(uid, env0); end if;
    -- 扣資源
    if env0 = 'beta' then
        update public.soul_tdia t set g = t.g - ug, n = t.n - ud where t.user_id = uid;
        update public.saves set rev = rv + 1, updated_at = now() where user_id = uid;
    else
        d := d || jsonb_build_object('gold', hg - ug, 'dia', hd - ud);
        perform public._dia_ref(jsonb_build_object('rb', p_proj, 'pts', credit));
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        perform public._dia_ref(null);
    end if;
    update public.rb_acct x set wood = x.wood - uw, stone = x.stone - us, iron = x.iron - ui, pts = x.pts + credit, d_mat = x.d_mat + uw + us + ui, d_gold = x.d_gold + ug, d_dia = x.d_dia + ud,
        n = x.n + 1, name = coalesce(p.name, ''), first_at = coalesce(x.first_at, now()), last_at = now() where x.user_id = uid and x.env = env0;
    update public.rb_proj x set pts = x.pts + credit where x.env = env0 and x.id = p_proj;
    if p0 + credit >= pj.need then dn := public._rb_done(env0, p_proj, uid, p.name); isdone := true; end if;
    res := jsonb_build_object('used', jsonb_build_object('wood', uw, 'stone', us, 'iron', ui, 'gold', ug, 'dia', ud), 'pts', credit, 'proj', p_proj, 'done', isdone, 'fin', coalesce((dn ->> 'final')::boolean, false), 'bc', dn -> 'bc');
    insert into public.rb_log (user_id, env, proj, key, wood, stone, iron, gold, dia, pts, p0, p1, cur, res)
        values (uid, env0, p_proj, p_key, uw, us, ui, ug, ud, credit, p0, p0 + credit, case when env0 = 'beta' then 'test' else 'save' end, res);
    perform public._econ(uid, jsonb_build_object('rb_pts', credit, 'rb_mat_out', uw + us + ui, case when env0 = 'beta' then 'tgold_out:rebuild' else 'gold_out:rebuild' end, ug, case when env0 = 'beta' then 'tdia_out:rebuild' else 'dia_out:rebuild' end, ud));
    return res || jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d) || public._rb_view(uid, env0);
end $$;
-- 排行榜與紀念碑名單（每頁 100 人）。重建期間＝每日刷新的名次；結束後＝永久名單。名稱以現在的角色名稱為準（改名不會掉紀錄），帳號不在了才用當時的名稱。不回傳帳號編號
create or replace function public.rb_rank(p_off integer default 0) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; c jsonb := public._rb_cfg(); env0 text; s public.rb_state; off0 integer := least(greatest(coalesce(p_off, 0), 0), 100000); rows jsonb; me jsonb; tot integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role);
    if not public._rb_on(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into s from public.rb_state x where x.env = env0;
    if s.final_at is not null then
        select count(*) into tot from public.rb_final f where f.env = env0;
        select coalesce(jsonb_agg(jsonb_build_object('r', z.r, 'name', z.name, 'pts', z.pts, 't', z.title) order by z.o), '[]'::jsonb) into rows from (
            select f.r, coalesce(nullif(pf.name, ''), f.name) as name, f.pts, f.title, row_number() over (order by (f.r = 0), f.r, f.pts desc, f.user_id) as o
            from public.rb_final f left join public.profiles pf on pf.id = f.user_id where f.env = env0 order by (f.r = 0), f.r, f.pts desc, f.user_id offset off0 limit 100) z;
        select jsonb_build_object('r', f.r, 'pts', f.pts, 't', f.title) into me from public.rb_final f where f.env = env0 and f.user_id = uid;
    else
        select count(*) into tot from public.rb_rank k where k.env = env0;
        select coalesce(jsonb_agg(jsonb_build_object('r', z.r, 'name', z.name, 'pts', z.pts, 't', public._rb_title(c, z.r)) order by z.r), '[]'::jsonb) into rows from (
            select k.r, coalesce(nullif(pf.name, ''), nullif(a.name, ''), '冒險者') as name, k.pts
            from public.rb_rank k left join public.profiles pf on pf.id = k.user_id left join public.rb_acct a on a.user_id = k.user_id and a.env = env0 where k.env = env0 order by k.r offset off0 limit 100) z;
        select jsonb_build_object('r', k.r, 'pts', k.pts, 't', public._rb_title(c, k.r)) into me from public.rb_rank k where k.env = env0 and k.user_id = uid;
    end if;
    return jsonb_build_object('ok', true, 'final', s.final_at is not null, 'at', coalesce(s.final_at, s.rank_at), 'total', tot, 'off', off0, 'rows', rows, 'me', me,
        'now', (select a.pts from public.rb_acct a where a.user_id = uid and a.env = env0), 'titles', c -> 'titles');
end $$;
-- Beta 測試補給：建築材料各 500（只有 Beta 站的測試者；金幣鑽石用既有的測試錢包補給）
create or replace function public.tester_rb_kit() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._hunt_env(p.role) <> 'beta' or not public._rb_on(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    perform public._seat_chk(null);
    perform public._rb_seed('beta');
    insert into public.rb_acct as a (user_id, env, wood, stone, iron, got) values (uid, 'beta', 500, 500, 500, 1500)
        on conflict (user_id, env) do update set wood = least(a.wood + 500, 99999), stone = least(a.stone + 500, 99999), iron = least(a.iron + 500, 99999), got = a.got + 1500;
    -- 測試金幣與測試鑽石補到 Beta 測試錢包（不碰存檔裡的真實金幣、鑽石）：不足時補到 300 萬／2 萬
    insert into public.soul_tdia as t (user_id, n, g) values (uid, 20000, 3000000) on conflict (user_id) do update set n = greatest(t.n, 20000), g = greatest(t.g, 3000000);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'tester_rb_kit', uid, jsonb_build_object('n', 500));
    return jsonb_build_object('ok', true) || public._rb_view(uid, 'beta');
end $$;

-- ── GM ──
-- 總覽：兩站的工程、各類資源捐獻總量、參與人數、排行刷新與結算時間、目前設定
create or replace function public.gm_rb_state() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    perform public._rb_seed('prod'); perform public._rb_seed('beta');
    return jsonb_build_object('ok', true, 'cfg', public._rb_cfg(), 'envs', (select jsonb_object_agg(s.env, jsonb_build_object('ver', s.ver, 'rank_at', s.rank_at, 'rank_day', s.rank_day, 'final_at', s.final_at,
        'proj', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'ord', p.ord, 'need', p.need, 'pts', p.pts, 'st', p.st, 'opened_at', p.opened_at, 'done_at', p.done_at,
                    'sum', (select jsonb_build_object('n', count(*), 'u', count(distinct l.user_id), 'wood', coalesce(sum(l.wood), 0), 'stone', coalesce(sum(l.stone), 0), 'iron', coalesce(sum(l.iron), 0), 'gold', coalesce(sum(l.gold), 0), 'dia', coalesce(sum(l.dia), 0))
                            from public.rb_log l where l.env = s.env and l.proj = p.id)) order by p.ord, p.id), '[]'::jsonb) from public.rb_proj p where p.env = s.env),
        'tot', (select jsonb_build_object('n', count(*), 'wood', coalesce(sum(l.wood), 0), 'stone', coalesce(sum(l.stone), 0), 'iron', coalesce(sum(l.iron), 0), 'gold', coalesce(sum(l.gold), 0), 'dia', coalesce(sum(l.dia), 0), 'pts', coalesce(sum(l.pts), 0)) from public.rb_log l where l.env = s.env),
        'held', (select jsonb_build_object('u', count(*) filter (where a.pts > 0), 'wood', coalesce(sum(a.wood), 0), 'stone', coalesce(sum(a.stone), 0), 'iron', coalesce(sum(a.iron), 0), 'got', coalesce(sum(a.got), 0)) from public.rb_acct a where a.env = s.env))) from public.rb_state s));
end $$;
-- 開放／暫停／關閉工程、改需求。p_act：open｜pause｜close（回到未開放，已累積的點數保留）｜need（p_need＝新的需求；已經累積到的話立刻完工）
create or replace function public.gm_rb_proj(p_env text, p_id text, p_act text, p_need bigint, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare pj public.rb_proj; o jsonb; dn jsonb := '{}'::jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env not in ('prod', 'beta') or coalesce(p_act, '') not in ('open', 'pause', 'close', 'need') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    perform public._rb_seed(p_env);
    perform 1 from public.rb_state z where z.env = p_env for update; -- 和捐獻同一個上鎖順序
    select * into pj from public.rb_proj x where x.env = p_env and x.id = p_id for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if pj.st = 'done' or exists (select 1 from public.rb_state s where s.env = p_env and s.final_at is not null) then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    o := to_jsonb(pj);
    if p_act = 'need' then
        if p_need is null or p_need < 1 or p_need > 1000000000000 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        update public.rb_proj x set need = p_need where x.env = p_env and x.id = p_id;
        if pj.st = 'open' and pj.pts >= p_need then dn := public._rb_done(p_env, p_id, null, ''); end if;
    else
        update public.rb_proj x set st = case p_act when 'open' then 'open' when 'pause' then 'paused' else 'locked' end, opened_at = case when p_act = 'open' then coalesce(x.opened_at, now()) else x.opened_at end
            where x.env = p_env and x.id = p_id;
        if p_act = 'open' and pj.pts >= pj.need then dn := public._rb_done(p_env, p_id, null, ''); end if;
    end if;
    update public.rb_state z set ver = z.ver + 1 where z.env = p_env;
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_rb_proj', null, jsonb_build_object('env', p_env, 'id', p_id, 'act', p_act, 'need', p_need, 'reason', btrim(p_reason), 'before', o));
    return jsonb_build_object('ok', true, 'proj', (select to_jsonb(x) from public.rb_proj x where x.env = p_env and x.id = p_id), 'bc', dn -> 'bc');
end $$;
-- 改設定：on（各站開放對象）、pt（換算）、drop（掉落）。只收白名單裡的欄位，必填原因；修改前後由 config_log 自動留下
create or replace function public.gm_rb_cfg(p_patch jsonb, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare o jsonb; n jsonb; kk text; ss text; v jsonb;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_patch is null or jsonb_typeof(p_patch) <> 'object' or (select count(*) from jsonb_object_keys(p_patch)) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select gc.v into o from public.game_config gc where gc.k = 'rebuild' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := o;
    for kk in select jsonb_object_keys(p_patch) loop
        v := p_patch -> kk;
        if jsonb_typeof(v) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
        for ss in select jsonb_object_keys(v) loop
            if kk = 'on' then
                if ss not in ('prod', 'beta') or coalesce(v ->> ss, '') not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            elsif kk = 'pt' then
                if ss not in ('wood', 'stone', 'iron', 'gold', 'dia') or jsonb_typeof(v -> ss) <> 'number' or (v ->> ss)::numeric not between 0 and 1000000 or (v ->> ss)::numeric <> floor((v ->> ss)::numeric) then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            elsif kk = 'drop' then
                if ss not in ('elite', 'king', 'lord', 'cap') or jsonb_typeof(v -> ss) <> 'number' or (v ->> ss)::numeric not between 0 and 100000 or (v ->> ss)::numeric <> floor((v ->> ss)::numeric) then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            else return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk);
            end if;
        end loop;
        n := jsonb_set(n, array[kk], coalesce(n -> kk, '{}'::jsonb) || v);
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = n, updated_at = now() where k = 'rebuild';
    return jsonb_build_object('ok', true, 'before', o, 'after', n);
end $$;
-- 捐獻紀錄（新的在前；可依玩家名稱篩選；p_before＝上一頁最後一筆的編號）
create or replace function public.gm_rb_log(p_env text, p_name text, p_limit integer, p_before bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true, 'rows', (select coalesce(jsonb_agg(to_jsonb(z) order by z.id desc), '[]'::jsonb) from (
        select l.id, l.at, l.user_id, coalesce(f.name, '') as name, l.proj, l.wood, l.stone, l.iron, l.gold, l.dia, l.pts, l.p0, l.p1, l.cur
        from public.rb_log l left join public.profiles f on f.id = l.user_id
        where l.env = p_env and (coalesce(p_name, '') = '' or lower(f.name) = lower(btrim(p_name))) and (p_before is null or l.id < p_before)
        order by l.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) z));
end $$;
-- 排行與個人貢獻（GM 看的是即時累計，含被排除在排名外的帳號）
create or replace function public.gm_rb_rank(p_env text, p_limit integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true, 'rows', (select coalesce(jsonb_agg(to_jsonb(z) order by z.pts desc, z.last_at), '[]'::jsonb) from (
        select a.user_id, coalesce(nullif(f.name, ''), a.name) as name, coalesce(f.role, '') as role, coalesce(f.banned, false) as banned, a.pts, a.n, a.d_mat, a.d_gold, a.d_dia, a.wood, a.stone, a.iron, a.got, a.first_at, a.last_at,
               (select k.r from public.rb_rank k where k.env = p_env and k.user_id = a.user_id) as r
        from public.rb_acct a left join public.profiles f on f.id = a.user_id where a.env = p_env and (a.pts > 0 or a.got > 0)
        order by a.pts desc, a.last_at limit least(greatest(coalesce(p_limit, 100), 1), 500)) z),
        'hist', (select coalesce(jsonb_agg(jsonb_build_object('day', h.day, 'kind', h.kind, 'at', h.at, 'n', h.n, 'tot', h.tot) order by h.day desc, h.kind), '[]'::jsonb) from public.rb_rank_hist h where h.env = p_env));
end $$;
-- 異常捐獻（只列出來給 GM 判讀，不自動處理）：單筆點數特別大、一分鐘內很多筆、單日捐獻占全服比例高、持有材料超過累計取得
create or replace function public.gm_rb_odd(p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('ok', true,
        'big', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from (select l.id, l.at, coalesce(f.name, '') as name, l.proj, l.pts, l.gold, l.dia, l.wood + l.stone + l.iron as mat from public.rb_log l left join public.profiles f on f.id = l.user_id
                    where l.env = p_env order by l.pts desc limit 20) z),
        'burst', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from (select coalesce(f.name, '') as name, date_trunc('minute', l.at) as m, count(*) as n, sum(l.pts) as pts from public.rb_log l left join public.profiles f on f.id = l.user_id
                    where l.env = p_env group by 1, 2 having count(*) >= 20 order by 3 desc limit 20) z),
        'day', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from (select x.day, x.name, x.pts, round(100.0 * x.pts / nullif(x.tot, 0), 1) as pct from (
                    select (l.at at time zone 'Asia/Taipei')::date as day, coalesce(f.name, '') as name, sum(l.pts) as pts, sum(sum(l.pts)) over (partition by (l.at at time zone 'Asia/Taipei')::date) as tot
                    from public.rb_log l left join public.profiles f on f.id = l.user_id where l.env = p_env group by 1, 2) x where x.pts * 2 >= x.tot and x.tot > 0 order by x.day desc limit 30) z),
        'neg', (select coalesce(jsonb_agg(to_jsonb(z)), '[]'::jsonb) from (select coalesce(f.name, '') as name, a.got, a.d_mat, a.wood + a.stone + a.iron as held from public.rb_acct a left join public.profiles f on f.id = a.user_id
                    where a.env = p_env and a.d_mat + a.wood + a.stone + a.iron > a.got limit 50) z));
end $$;

revoke all on function public._rb_cfg(), public._rb_on(text, text), public._rb_i(jsonb, bigint), public._rb_seed(text), public._rb_calc(text), public._rb_title(jsonb, integer), public._rb_tick(text), public._rb_settle(text),
    public._rb_done(text, text, uuid, text), public._rb_run(public.runs), public._rb_view(uuid, text), public.rb_state(), public.rb_donate(text, integer, integer, integer, numeric, integer, integer, text), public.rb_rank(integer),
    public.tester_rb_kit(), public.gm_rb_state(), public.gm_rb_proj(text, text, text, bigint, text), public.gm_rb_cfg(jsonb, text), public.gm_rb_log(text, text, integer, bigint), public.gm_rb_rank(text, integer), public.gm_rb_odd(text)
    from public, anon, authenticated;
grant execute on function public.rb_state(), public.rb_donate(text, integer, integer, integer, numeric, integer, integer, text), public.rb_rank(integer), public.tester_rb_kit(),
    public.gm_rb_state(), public.gm_rb_proj(text, text, text, bigint, text), public.gm_rb_cfg(jsonb, text), public.gm_rb_log(text, text, integer, bigint), public.gm_rb_rank(text, integer), public.gm_rb_odd(text) to authenticated;
-- @rebuild-end
