-- OLDLAND Survivors 資料庫更新：世界 BOSS「血月降臨」（PLAN-006）。由 tools/gen-patch-wb.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料，不修改任何既有函式。
-- 套用後：正式站（內測服）關閉、Beta 站只開放測試玩家／GM。伺服器服務的金鑰另外用 node tools/worldboss/wb-key.mjs 產生（只存雜湊）。

-- @wb-begin
-- ── 世界 BOSS「血月降臨」（PLAN-006；T-W01／T-W02）────────────────────────────────────────────
--   每週一場、全服同一場、最多 cap 人。古龍的生命、階段、貢獻由 VPS 上的伺服器服務（tools/worldboss/wb-server.mjs）決定，
--   資料庫負責：排程、資格、名額與位置代號、金鑰發放、戰鬥結果「只收一次」、獎勵「只擲一次、每人只領一次」。
--   * 服務用專用金鑰（請求標頭 x-ol-wb-key，只存雜湊於 wb_keys）呼叫 wb_svc；玩家不能呼叫它的任何動作。
--   * 服務交來的只有「戰鬥結果」；獎勵內容由這裡依設定擲出。服務的金鑰外洩最多能讓一場的貢獻名單不實，不能直接寫資產。
--   * 參加時記下單一操作權的世代（sg）：後來在別處登入＝這個位置失效（名單回報 ok=false，服務不再收它的輸入）。
--   * 站別：Beta 站的場次是測試場——獎勵只記錄、不寫進存檔（和 Beta 團本一樣）。正式站寫存檔、放不下寄 48 小時信件。
--   * 開關：game_config 'wb'.on = { prod, beta }（off／tester／all），預設正式站關閉。數值全部是候選值（PLAN-006），放在 'wb'。
--   這一段（@wb-begin～@wb-end）可以整段重複執行，也就是更新檔 supabase/patch-wb.sql 的全部內容；還原用 supabase/patch-wb-rollback.sql。
insert into public.game_config (k, v) values ('wb', '{"on":{"prod":"off","beta":"tester"},"dow":0,"hh":20,"mm":0,"pre":3600,"cap":50,"need":{"dg":"goblin","df":0},
  "sim":{"gather":300,"intro":25,"limit":900,"late":600,"perHp":200000,"hpN":20,"hpExp":0.5,"minN":10,"vuCrash":12},"testBots":24,
  "rw":{"dg":"castle","src":"lord","pq":[0,0,55,15,3,0],"ppq":[0,40,15,3,0,0],"fpq":[0,40,15,3,0,0],
        "bag":[[100,[["purse2",1,1,1]]]],"pbag":[[100,[["stone",1,3,5]]]],"fbag":[[100,[["stone",1,2,3]]],[100,[["purse1",1,1,1]]]],"heart":null}}'::jsonb) on conflict (k) do nothing;

-- 2026-12-20 難度基準改為「約 20 名正常裝備的玩家認真打」（創辦人）：生命＝perHp × 20 × (人數 ÷ 20)^0.5，至少按 10 人算；已有設定的資料庫在這裡更新這幾個值
update public.game_config set v = jsonb_set(v, '{sim}', coalesce(v -> 'sim', '{}'::jsonb) || '{"perHp":200000,"hpN":20,"hpExp":0.5,"minN":10,"vuCrash":12}'::jsonb)
    where k = 'wb' and coalesce((v -> 'sim' ->> 'hpN')::integer, 0) <> 20;
-- 2026-12-20 世界 BOSS v2（Beta）：活動時段 20:00～21:00（開戰後 3275 秒；古龍還活著就能進場，最後 75 秒不再收新人）。只給 Beta 站（見 _wb_sim）
update public.game_config set v = v || '{"sim2":{"limit":3275,"late":3200}}'::jsonb where k = 'wb' and not (v ? 'sim2');

create table if not exists public.wb_keys (
    id         bigint generated always as identity primary key,
    label      text not null unique check (label ~ '^[A-Za-z0-9_.-]{1,40}$'),
    hash       bytea not null unique check (length(hash) = 32),
    env        text not null check (env in ('prod', 'beta')),
    created_at timestamptz not null default now(),
    revoked_at timestamptz,
    last_at    timestamptz
);
create table if not exists public.wb_events (
    id        uuid primary key default gen_random_uuid(),
    env       text not null check (env in ('prod', 'beta')),
    kind      text not null default 'weekly' check (kind in ('weekly', 'test')),
    t0        timestamptz not null,                 -- 裂隙開啟（開始集結）的時間
    state     text not null default 'sched' check (state in ('sched', 'open', 'run', 'done', 'void')),
    cfg       jsonb not null default '{}'::jsonb,   -- 這一場的模擬設定（建立時從 'wb'.sim 複製；測試場可以縮短集結）
    secret    text, anchor text, hz integer,
    st        jsonb, st_at timestamptz,             -- 服務回報的即時狀態（階段、生命千分比、人數）
    res       text, result jsonb, heart uuid,
    by        uuid,
    created_at timestamptz not null default now(), ended_at timestamptz,
    unique (env, t0)
);
create table if not exists public.wb_joins (
    ev        uuid not null references public.wb_events (id) on delete cascade,
    user_id   uuid not null references auth.users (id) on delete cascade,
    slot      integer not null,
    name      text not null, cls text, skin text,
    sg        bigint not null default 0,
    joined_at timestamptz not null default now(),
    primary key (ev, user_id), unique (ev, slot)
);
alter table public.wb_joins add column if not exists pots jsonb not null default '{}'::jsonb; -- 結算時從存檔扣掉的藥水（正式站）／回報的藥水（Beta 只記錄）
create table if not exists public.wb_rewards (
    ev        uuid not null references public.wb_events (id) on delete cascade,
    user_id   uuid not null references auth.users (id) on delete cascade,
    tier      integer not null, score numeric not null default 0,
    titles    jsonb not null default '[]'::jsonb,
    gear      jsonb not null default '[]'::jsonb,   -- 擲出的裝備代碼
    bag       jsonb not null default '[]'::jsonb,   -- [[道具, 數量], …]
    heart     boolean not null default false,
    stat      jsonb,
    claimed_at timestamptz, res jsonb,
    primary key (ev, user_id)
);
alter table public.wb_keys enable row level security; alter table public.wb_events enable row level security;
alter table public.wb_joins enable row level security; alter table public.wb_rewards enable row level security;
revoke all on public.wb_keys, public.wb_events, public.wb_joins, public.wb_rewards from public, anon, authenticated;
create index if not exists wb_events_env_t0 on public.wb_events (env, t0 desc);
create index if not exists wb_rewards_user on public.wb_rewards (user_id) where claimed_at is null;

create or replace function public._wb_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'wb'), '{}'::jsonb)
$$;
-- 這一站的開放對象（off／tester／all）
create or replace function public._wb_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(c -> 'on') = 'object' then c -> 'on' ->> p_env else c ->> 'on' end, 'off') from (select public._wb_cfg() as c) x
$$;
-- 這一站場次的模擬設定：'wb'.sim；Beta 站另外疊上 'wb'.sim2（2026-12-20 世界 BOSS v2：活動時段 20:00～21:00、隨時可以進場——
--   Beta 和內測服共用這個資料庫，內測服還是第一版，所以 v2 的時段只放在 sim2，正式上線時再搬進 sim）
create or replace function public._wb_sim(p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce(c -> 'sim', '{}'::jsonb) || case when p_env = 'beta' and jsonb_typeof(c -> 'sim2') = 'object' then c -> 'sim2' else '{}'::jsonb end from (select public._wb_cfg() as c) x
$$;
-- 下一場每週場次的開場時間（台灣時間 dow hh:mm；正在進行的時段內回傳這一場）
create or replace function public._wb_next(p_now timestamptz, p_env text) returns timestamptz
language sql stable security definer set search_path = '' as $$
    with c as (select public._wb_cfg() as v, public._wb_sim(p_env) as s),
         k as (select coalesce((v ->> 'dow')::integer, 0) as dow, coalesce((v ->> 'hh')::integer, 20) as hh, coalesce((v ->> 'mm')::integer, 0) as mm,
                      coalesce((s ->> 'gather')::integer, 300) + coalesce((s ->> 'intro')::integer, 25) + coalesce((s ->> 'limit')::integer, 900) + 300 as span from c),
         d as (select (date_trunc('day', p_now at time zone 'Asia/Taipei') + make_interval(days => g, hours => k.hh, mins => k.mm)) at time zone 'Asia/Taipei' as t, k.span, k.dow, g from k, generate_series(-1, 7) g)
    select min(d.t) from d where extract(dow from d.t at time zone 'Asia/Taipei')::integer = d.dow and d.t + make_interval(secs => d.span) > p_now
$$;
create or replace function public._wb_next(p_now timestamptz) returns timestamptz
language sql stable security definer set search_path = '' as $$ select public._wb_next(p_now, 'prod') $$;
create or replace function public._wb_need(p_uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
    with n as (select public._wb_cfg() -> 'need' as v)
    select case when jsonb_typeof(n.v) is distinct from 'object' then true
        else exists (select 1 from public.run_firsts f where f.user_id = p_uid and f.dungeon = n.v ->> 'dg' and f.diff >= coalesce((n.v ->> 'df')::integer, 0)) end from n
$$;
-- 這一站目前相關的場次：還沒結束的最早一場；沒有就 null
create or replace function public._wb_cur(p_env text) returns uuid
language sql stable security definer set search_path = '' as $$
    select e.id from public.wb_events e where e.env = p_env and e.state in ('sched', 'open', 'run') and e.t0 > now() - interval '80 minutes' order by e.t0 limit 1 -- v2 的場次最長約 1 小時
$$;
create or replace function public._wb_hex(p text) returns text
language sql immutable set search_path = '' as $$ select left(encode(sha256(convert_to(p, 'UTF8')), 'hex'), 32) $$;

-- 玩家：活動資訊（唯讀）。回傳 { ok, on, now, next（每週場開場時間，毫秒）, pre（幾秒前開始預告）, cap, can（資格）,
--   ev: { id, t0, kind, state, st, n, joined, gather, intro, late } | null, claim: [未領的場次…], tester }
create or replace function public.wb_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; ev jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900));
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and x.ended_at > now() - interval '7 days'), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'));
end $$;

-- 玩家：走進裂隙。成功回傳 { ok, id, slot, key（自己的輸入金鑰）, tin, tout（頻道）, anchor（快照金鑰鏈的錨點）, hz, t0, now, gather, intro }
--   失敗 reason：banned｜restart｜ops｜off｜need（還沒通關門檻副本）｜none（現在沒有場次）｜early｜late｜full｜wait（服務還沒準備好，稍後再試）
create or replace function public.wb_join() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; j public.wb_joins;
    sl integer; mx integer; nm text; cl text; sk text; late integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    -- 最低用戶端版本（'wb'.cv = { prod, beta }）：古龍的戰場協定改版時，舊版頁面不能進入新版伺服器的場次
    if coalesce((public._client() ->> 'v')::integer, 0) < coalesce((c -> 'cv' ->> env0)::integer, 0) then return jsonb_build_object('ok', false, 'reason', 'cv'); end if;
    if not public._wb_need(uid) then return jsonb_build_object('ok', false, 'reason', 'need'); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0) for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if now() < e.t0 then return jsonb_build_object('ok', false, 'reason', 'early'); end if;
    if e.state = 'sched' or e.secret is null then return jsonb_build_object('ok', false, 'reason', 'wait'); end if;
    late := coalesce((e.cfg ->> 'gather')::integer, 300) + coalesce((e.cfg ->> 'intro')::integer, 25) + coalesce((e.cfg ->> 'late')::integer, 600);
    select * into j from public.wb_joins where ev = e.id and user_id = uid;
    if not found then
        if now() > e.t0 + make_interval(secs => late) then return jsonb_build_object('ok', false, 'reason', 'late'); end if;
        mx := least(greatest(coalesce((c ->> 'cap')::integer, 50), 1), 200);
        select g into sl from generate_series(0, mx - 1) g where not exists (select 1 from public.wb_joins x where x.ev = e.id and x.slot = g) order by g limit 1;
        if sl is null then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        select s.data ->> 'name', s.data ->> 'cls', case when p.role = 'gm' and s.data ->> 'skin' = 'royal' and s.data ->> 'cls' = 'knight' then 'royal' else '' end
            into nm, cl, sk from public.saves s where s.user_id = uid;
        insert into public.wb_joins (ev, user_id, slot, name, cls, skin, sg) values (e.id, uid, sl, left(coalesce(nullif(p.name, ''), nm, '勇者'), 20), cl, coalesce(sk, ''), public._seat_gen(uid)) returning * into j;
    else
        update public.wb_joins set sg = public._seat_gen(uid) where ev = e.id and user_id = uid returning * into j; -- 重新進場（重連、換裝置後回來）：同一個位置
    end if;
    return jsonb_build_object('ok', true, 'id', e.id, 'slot', j.slot, 'key', public._wb_hex('oldland-wb-key|' || e.secret || '|' || j.slot || '|' || uid),
        'tin', public._wb_hex('oldland-wb-topic|in|' || e.secret), 'tout', public._wb_hex('oldland-wb-topic|out|' || e.secret), 'anchor', e.anchor, 'hz', e.hz,
        't0', floor(extract(epoch from e.t0) * 1000), 'now', floor(extract(epoch from clock_timestamp()) * 1000),
        'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'kind', e.kind);
end $$;

-- 一位參加者的獎勵（結算時由 _wb_settle 呼叫一次）。回傳 { gear: [代碼…], bag: [[道具, 數量]…] }
create or replace function public._wb_roll(p_res text, p_tier integer, p_brk integer, p_cls text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rw jsonb := public._wb_cfg() -> 'rw'; lc jsonb := public._cfg(); dg jsonb; pool jsonb; gear jsonb := '[]'::jsonb; bag jsonb := '[]'::jsonb; it text; i integer; n integer;
begin
    if jsonb_typeof(rw) is distinct from 'object' then return jsonb_build_object('gear', gear, 'bag', bag); end if; -- 設定漏填＝不發
    dg := public._gear_g2(lc -> 'dg' -> (rw ->> 'dg'), lc); pool := coalesce(dg -> (rw ->> 'src'), '[]'::jsonb);
    if p_res = 'win' then
        n := least(greatest(p_tier, 1), 3); -- 討伐者 1 次、勇者 2 次、英雄 3 次
        for i in 1 .. n loop
            if jsonb_typeof(rw -> 'pq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'pq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        end loop;
        bag := bag || public._raid_bag(rw -> 'bag');
    else
        if p_tier >= 2 and jsonb_typeof(rw -> 'fpq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'fpq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'fbag');
    end if;
    for i in 1 .. least(greatest(p_brk, 0), 3) loop -- 每斷一個部位，每個人多一個部位寶箱（失敗也照發）
        if jsonb_typeof(rw -> 'ppq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'ppq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        bag := bag || public._raid_bag(rw -> 'pbag');
    end loop;
    select coalesce(jsonb_agg(jsonb_build_array(y.k, y.n2)), '[]'::jsonb) into bag from (select x ->> 0 as k, sum((x ->> 1)::integer) as n2 from jsonb_array_elements(bag) t(x) where (lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0 group by 1) y;
    return jsonb_build_object('gear', gear, 'bag', bag);
end $$;

-- 結算（只做一次）：把服務交來的結果對回 wb_joins（以位置代號對帳號，不採信結果裡的帳號），擲出每個人的獎勵、抽出血月之心。
create or replace function public._wb_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; brk integer; rl jsonb; tt jsonb; hs integer := null; hu uuid; tot numeric := 0; x numeric; lc jsonb := public._cfg();
    beams jsonb := '[]'::jsonb; bq integer; n integer := 0; ins integer; h record; bc bigint; pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if e.state = 'done' then return jsonb_build_object('ok', true, 'dup', true, 'heart', (select w.slot from public.wb_joins w where w.ev = p_ev and w.user_id = e.heart), 'beams', coalesce(e.result -> 'beams', '[]'::jsonb)); end if;
    if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    brk := least(coalesce(jsonb_array_length(case when jsonb_typeof(p_result -> 'brk') = 'array' then p_result -> 'brk' else '[]'::jsonb end), 0), 3);
    for r in select y from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y) loop
        tier := least(greatest(coalesce((r ->> 'tier')::integer, 0), 0), 3);
        select * into j from public.wb_joins where ev = p_ev and slot = (r ->> 'slot')::integer;
        continue when not found;
        -- 藥水（2026-12-20 創辦人：由伺服器在場次結算時處理，不能靠不領獎躲掉）：不論有沒有獎勵，正式站直接從存檔扣（最多扣到背包裡有的）；Beta 只記錄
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
                        perform public._econ(j.user_id, (select jsonb_object_agg('pot_use:' || t.key || '|wb', t.value) from jsonb_each(pt) t));
                    end if;
                end if;
                pu := pt;
            end if;
            update public.wb_joins set pots = pu where ev = p_ev and user_id = j.user_id;
        end if;
        continue when tier < 1;
        rl := public._wb_roll(res, tier, brk, j.cls);
        tt := (select coalesce(jsonb_agg(z.k), '[]'::jsonb) from jsonb_each(case when jsonb_typeof(p_result -> 'titles') = 'object' then p_result -> 'titles' else '{}'::jsonb end) z(k, v) where jsonb_typeof(z.v) = 'number' and (z.v #>> '{}')::integer = j.slot);
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act')) on conflict do nothing;
        get diagnostics ins = row_count;
        continue when ins = 0;
        n := n + 1; tot := tot + tier;
        select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into bq from jsonb_array_elements(rl -> 'gear') t2(g);
        if coalesce(bq, 0) >= 3 then beams := beams || jsonb_build_array(jsonb_build_array(j.slot, bq)); end if; -- 紫色以上：全場看得到光柱
    end loop;
    if res = 'win' and tot > 0 then -- 血月之心：全場一件，權重 討伐者 1：勇者 2：英雄 3
        x := random() * tot;
        for h in select w.slot, w.user_id, rw2.tier from public.wb_rewards rw2 join public.wb_joins w on w.ev = rw2.ev and w.user_id = rw2.user_id where rw2.ev = p_ev order by w.slot loop
            x := x - h.tier; hs := h.slot; hu := h.user_id; exit when x < 0;
        end loop;
        update public.wb_rewards set heart = true where ev = p_ev and user_id = hu;
    end if;
    if res = 'win' and n > 0 then -- 只有演練同伴的演練場（沒有真人得到獎勵）不廣播。全服廣播（world_bc，只有伺服器能寫）：幾個人、多久、血月之心落在誰身上。只在這一場所屬的站顯示；寫不進去不影響結算
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (case when e.env = 'beta' then 'beta' else 'prod' end, 'wb', 'wb:' || p_ev::text, hu,
                jsonb_build_object('c', n, 't', least(greatest(coalesce(floor((p_result ->> 't')::numeric), 0), 0), 86400)::integer, 'n', (select pf.name from public.profiles pf where pf.id = hu)))
                on conflict (ukey) do nothing returning id into bc;
        exception when others then bc := null;
        end;
    end if;
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', beams, 'n_rw', n), heart = hu, ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', hu, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'brk', brk, 'titles', p_result -> 'titles', 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', hs, 'beams', beams, 'n', n, 'bc', bc);
end $$;

-- 伺服器服務的接口（HTTPS＋專用金鑰；玩家沒有金鑰）。p_what：sched｜open｜roster｜end
create or replace function public.wb_svc(p_what text, p_arg jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    h text; k public.wb_keys; c jsonb := public._wb_cfg(); env0 text; e public.wb_events; t timestamptz; id0 uuid;
begin
    begin h := (nullif(current_setting('request.headers', true), '')::jsonb) ->> 'x-ol-wb-key'; exception when others then h := null; end;
    if h is null or h !~ '^olw_[A-Za-z0-9_-]{43}$' then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    select * into k from public.wb_keys where hash = sha256(convert_to(h, 'UTF8')) and revoked_at is null for update;
    if not found then perform set_config('response.status', '401', true); return jsonb_build_object('ok', false, 'reason', 'key'); end if;
    if k.last_at is null or k.last_at < now() - interval '60 seconds' then update public.wb_keys set last_at = now() where id = k.id; end if;
    env0 := k.env; -- 站別由金鑰決定（不採信請求內容）
    if p_what = 'sched' then
        update public.wb_events set state = 'void', ended_at = now() where env = env0 and ((state = 'sched' and t0 < now() - interval '4 minutes') or (state in ('open', 'run') and coalesce(st_at, t0) < now() - interval '5 minutes' and t0 < now() - interval '5 minutes'));
        if public._wb_mode(env0) <> 'off' then -- 每週場：開場前 10 分鐘建立
            t := public._wb_next(now(), env0);
            if t is not null and t - now() < interval '10 minutes' and t > now() - interval '4 minutes' then
                insert into public.wb_events (env, kind, t0, cfg) values (env0, 'weekly', t, public._wb_sim(env0)) on conflict (env, t0) do nothing;
            end if;
        end if;
        -- 'open' 但還沒有人進場、開場不到 4 分鐘：服務在「登記金鑰鏈 → 裂隙打開」之間重啟（沒有存檔點），可以重新接手，不要讓這一場作廢
        select * into e from public.wb_events w where w.env = env0 and (w.state = 'sched' or (w.state = 'open' and w.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = w.id))) order by w.t0 limit 1;
        if not found then return jsonb_build_object('ok', true, 'ev', null); end if;
        return jsonb_build_object('ok', true, 'ev', jsonb_build_object('id', e.id, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1), 'kind', e.kind), 'sim', e.cfg);
    end if;
    begin id0 := (p_arg ->> 'id')::uuid; exception when others then id0 := null; end;
    select * into e from public.wb_events where id = id0 and env = env0 for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if p_what = 'open' then
        if e.state <> 'sched' and not (e.state = 'open' and e.t0 > now() - interval '4 minutes' and not exists (select 1 from public.wb_joins j where j.ev = e.id)) then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        if coalesce(p_arg ->> 'secret', '') !~ '^[0-9a-f]{32,96}$' or coalesce(p_arg ->> 'anchor', '') !~ '^[0-9a-f]{32}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        update public.wb_events set state = 'open', secret = p_arg ->> 'secret', anchor = p_arg ->> 'anchor', hz = least(greatest(coalesce((p_arg ->> 'hz')::integer, 8), 1), 30), st_at = now() where id = e.id;
        return jsonb_build_object('ok', true, 'left', round(extract(epoch from e.t0 - clock_timestamp())::numeric, 1));
    elsif p_what = 'roster' then
        if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
        update public.wb_events set st = jsonb_build_object('st', p_arg -> 'st', 'hp', p_arg -> 'hp', 'n', p_arg -> 'n', 't', p_arg -> 't'), st_at = now(), state = case when coalesce((p_arg ->> 'st')::integer, 0) >= 3 then 'run' else state end where id = e.id;
        return jsonb_build_object('ok', true, 'rows', coalesce((select jsonb_agg(jsonb_build_object('slot', j.slot, 'uid', j.user_id, 'name', j.name, 'cls', j.cls, 'skin', j.skin,
            'ok', j.sg = public._seat_gen(j.user_id) and not coalesce((select pf.banned from public.profiles pf where pf.id = j.user_id), true)) order by j.slot) from public.wb_joins j where j.ev = e.id), '[]'::jsonb));
    elsif p_what = 'end' then
        if jsonb_typeof(p_arg -> 'result') is distinct from 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        return public._wb_settle(e.id, p_arg -> 'result');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'what');
end $$;

-- 玩家：領取一場的獎勵（每場每人一次）。Beta 站：只回傳內容、不寫存檔。正式站：寫進背包（放不下寄 48 小時信件）。
--   回傳 { ok, res, tier, titles, gear, bag, heart, test, mail, rev, data } 或 { ok:false, reason: banned｜ops｜none｜stale }
-- p_pots：保留給 ?v=289 的用戶端，不使用。藥水改在場次結算（_wb_settle）時由資料庫直接扣，領獎時只顯示扣了多少。
drop function if exists public.wb_claim(uuid, integer);
create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 獎勵
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into e from public.wb_events where id = p_ev and env = env0 and state = 'done';
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into w from public.wb_rewards where ev = p_ev and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if w.claimed_at is not null then return w.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv); end if;
    if e.ended_at < now() - interval '7 days' then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat);
    if env0 = 'prod' then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        for it in select g #>> '{}' from jsonb_array_elements(w.gear) t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('wb', p_ev))));
            bec := bec || jsonb_build_object('gear:q' || q || ':0|wb', coalesce((bec ->> ('gear:q' || q || ':0|wb'))::numeric, 0) + 1);
            if q >= 4 then perform public._bc_add(uid, 'drop', 'wb:' || p_ev || ':' || uid || ':' || it, jsonb_build_object('k', it, 'q', q, 'src', 'wb')); end if;
        end loop;
        for bx in select x from jsonb_array_elements(w.bag) t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wb', coalesce((bec ->> ('drop_out:' || (bx ->> 0) || '|wb'))::numeric, 0) + (bx ->> 1)::numeric);
        end loop;
        if jsonb_array_length(mi) > 0 then ml := public._loot_mail(uid, p_ev, 'wb', 0, mi); end if;
        if jsonb_array_length(w.gear) > 0 or jsonb_array_length(w.bag) > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
        perform public._econ(uid, jsonb_build_object('wb|' || e.res, 1) || bec);
    end if;
    res := res || jsonb_build_object('mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end);
end $$;

-- 測試玩家／GM（只限 Beta 站）：排一場測試場。p_in：幾秒後開裂隙（20～900）；p_gather：集結幾秒（10～300）。同時只能有一場還沒結束的場次。
create or replace function public.wb_test(p_in integer, p_gather integer default 30) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); sm jsonb := public._wb_sim('beta'); e uuid;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if public._wb_mode('beta') = 'off' then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    perform pg_advisory_xact_lock(7742006);
    if public._wb_cur('beta') is not null then return jsonb_build_object('ok', false, 'reason', 'busy'); end if;
    -- 不影響每週的正式場次：演練場整場（集結＋登場＋15 分鐘＋結算）要在下一場正式場次的預告開始前結束
    if public._wb_next(now(), 'beta') - make_interval(secs => coalesce((c ->> 'pre')::integer, 3600)) < now() + make_interval(secs => least(greatest(coalesce(p_in, 60), 20), 900) + least(greatest(coalesce(p_gather, 30), 10), 300) + 25 + coalesce((sm ->> 'limit')::integer, 900) + 120) then
        return jsonb_build_object('ok', false, 'reason', 'soon');
    end if;
    insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + make_interval(secs => least(greatest(coalesce(p_in, 60), 20), 900)),
        sm || jsonb_build_object('gather', least(greatest(coalesce(p_gather, 30), 10), 300),
            'bots', least(greatest(coalesce((c ->> 'testBots')::integer, 0), 0), 45)), uid) returning id into e; -- bots：演練同伴（服務扮演的玩家，不會有獎勵），人數在設定的 testBots

    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_test', uid, jsonb_build_object('ev', e, 'in', p_in, 'gather', p_gather));
    return jsonb_build_object('ok', true, 'id', e);
end $$;

revoke all on function public._wb_cfg(), public._wb_mode(text), public._wb_sim(text), public._wb_next(timestamptz), public._wb_next(timestamptz, text), public._wb_need(uuid), public._wb_cur(text), public._wb_hex(text), public._wb_roll(text, integer, integer, text), public._wb_settle(uuid, jsonb),
    public.wb_info(), public.wb_join(), public.wb_svc(text, jsonb), public.wb_claim(uuid, integer, jsonb), public.wb_test(integer, integer) from public, anon, authenticated;
grant execute on function public.wb_info(), public.wb_join(), public.wb_claim(uuid, integer, jsonb), public.wb_test(integer, integer) to authenticated;
grant execute on function public.wb_svc(text, jsonb) to anon; -- 伺服器服務用 publishable key 呼叫；真正的身分是請求標頭裡的專用金鑰
do $$
begin
    if has_function_privilege('authenticated', 'public.wb_svc(text, jsonb)', 'execute') or not has_function_privilege('anon', 'public.wb_svc(text, jsonb)', 'execute') then raise exception 'wb_svc 的權限不對（只能 anon）'; end if;
    if has_table_privilege('anon', 'public.wb_keys', 'select') or has_table_privilege('authenticated', 'public.wb_keys', 'select') or has_table_privilege('authenticated', 'public.wb_events', 'select') then raise exception 'wb 資料表開放給了用戶端角色'; end if;
end $$;
-- @wb-end
