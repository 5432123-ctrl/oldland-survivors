-- 聖誕節活動（Beta）：聖誕裝飾掉落、捐贈與全服聖誕樹、聖誕老人兌換商店、聖誕寵物、黑化聖誕老人（世界 BOSS 場次）
-- 由 tools/gen-patch-xmas.mjs 產生，請勿手動修改。可以重複執行（結果相同）。
-- 套用位置：內測服＋Beta 共用的 odnhsczwyzajolgubmgg（需要是 v1.21.0 的資料庫）。公開測試服 hgtxlzpjnnsxakbiwycr 等創辦人確認公開時再套。
-- 不動玩家存檔、裝備、掉落設定；正式站（內測服）的開關是 off。不要在世界 BOSS 活動進行中套用。

begin;
-- @xmas-begin ───────────────────────── 聖誕節活動（2026-12-22，T-X01，Beta） ─────────────────────────
-- 一、聖誕裝飾：狩獵（手動與自動都走同一個 _run_finish）依擊殺數掉落，記在帳號的活動錢包（xmas_acct，不佔背包、不能交易）。
--     掉落由伺服器在結算時用「場次編號＋第幾隻」的固定雜湊算出，用戶端用同一個算法在戰鬥中顯示，兩邊一致；擊殺數沿用 JOB 經驗的上限（時間×每秒上限）。
-- 二、捐贈：1 個裝飾＝1 點聖誕點數，同時計入全服聖誕樹（xmas_tree）；樹到最終階段後解鎖黑化聖誕老人（世界 BOSS 的場次，wb_events.kind = 'xmas'）。
-- 三、兌換商店（xmas_buy）：消耗品不限購；自選紫裝與紅裝箱每個帳號各一次，換到的裝備綁定（nb = 2：不能擺攤、收購價 1）。
-- 四、寵物（pets／pet_use）：討伐黑化聖誕老人得到寵物箱（xmas_acct.box），打開得到一隻寵物；寵物只增加拾取範圍。寵物是永久的，活動結束後保留。
-- 開關與所有數值在 game_config 'xmas'（on：off／tester／all，分站）；時間到（t2）或開關關掉，用戶端自動恢復原本的村莊。
-- Beta 和內測服共用資料庫與存檔：所有活動資料都分站（env），Beta 的兌換只回傳內容、不寫存檔（和世界 BOSS 的領獎一樣）。
insert into public.game_config (k, v) values ('xmas', '{"on":{"prod":"off","beta":"tester"},
  "t0":"2026-12-22T00:00:00+08:00","t1":"2027-01-01T23:59:59+08:00","t2":"2027-01-04T23:59:59+08:00",
  "drop":{"mob":200,"elite":12000,"king":1,"lord":1,"cap":40},
  "goal":30000,"st":[0,3000,9000,18000,30000],
  "boss":{"at":"2026-12-25T20:00:00+08:00","hh":20,"mm":0,"shift":90,"pts":[0,150,250,350],"fpts":[0,50,80,120],"sim":{"gather":300,"intro":25,"limit":900,"late":600},"testBots":24},
  "shop":[{"id":"pot_r","k":"pot_r","n":10,"p":5},{"id":"pot_o","k":"pot_o","n":10,"p":12},{"id":"pot_w","k":"pot_w","n":10,"p":30},{"id":"scroll","k":"tfscroll","n":1,"p":12},
          {"id":"wpn","pick":"w","p":1000,"lim":1},{"id":"arm","pick":"a","p":800,"lim":1},{"id":"acc","pick":"c","p":800,"lim":1},{"id":"red","box":1,"p":1200,"lim":1}],
  "pick":{"w":["g_sword3","g_staff3","g_bow3","g_blade3","c_sword3","c_staff3","c_bow3","c_blade3","k_sword3","k_staff3","k_bow3","k_blade3","f_sword3","f_staff3","f_bow3","f_blade3"],
          "a":["g_head3","g_body3k","g_body3m","g_legs3","g_hand3","g_foot3","g_belt3","c_head3","c_body3k","c_body3m","c_legs3","c_hand3","c_foot3","c_foot3b","c_belt3","k_head3","k_hand3","k_body3k","k_body3m","f_head3","f_hand3","f_body3k","f_body3m"],
          "c":["g_ring3","g_neck3","c_ring3","c_neck3","k_ring3","f_ring3"]},
  "red":{"wt":{"w":15,"a":60,"c":25},
         "w":["g_sword4","g_staff4","g_bow4","g_blade4","c_sword4","c_staff4","c_bow4","c_blade4","k_pal4","k_dk4","k_am4","k_wl4","k_cl4","k_ss4","k_ba4","k_ks4","k_as4","f_pal4","f_dk4","f_am4","f_wl4","f_cl4","f_ss4","f_ba4","f_ks4","f_as4"],
         "a":["g_head4","g_hand4","g_foot4","c_belt4","c_body4","c_legs4","k_foot4","f_foot4"],
         "c":["g_ring4","c_neck4","k_neck4","k_ring4","f_neck4","f_ring4"]},
  "pet":{"odds":[["xp_ginger",55],["xp_snow",30],["xp_deer",12],["xp_star",3]],"dup":100}}'::jsonb) on conflict (k) do nothing;
-- 寵物的定義（之後的節慶寵物也放這裡）：q 品質（1 綠 2 藍 3 紫 4 紅）、mag 拾取範圍加成（%）
insert into public.game_config (k, v) values ('pets', '{"xp_ginger":{"q":1,"mag":20},"xp_snow":{"q":2,"mag":35},"xp_deer":{"q":3,"mag":50},"xp_star":{"q":4,"mag":75}}'::jsonb) on conflict (k) do nothing;

create table if not exists public.xmas_acct (
    user_id    uuid not null references auth.users (id) on delete cascade,
    env        text not null check (env in ('prod', 'beta')),
    orn        integer not null default 0 check (orn >= 0),   -- 手上的聖誕裝飾
    pts        integer not null default 0 check (pts >= 0),   -- 聖誕點數
    got        integer not null default 0,                    -- 累計掉落
    given      integer not null default 0,                    -- 累計捐贈
    box        integer not null default 0 check (box >= 0),   -- 還沒開的寵物箱
    buys       jsonb not null default '{}'::jsonb,            -- 限購商品已經換了幾次 { 商品: 次數 }
    updated_at timestamptz not null default now(),
    primary key (user_id, env)
);
create table if not exists public.xmas_tree (
    env     text primary key check (env in ('prod', 'beta')),
    total   bigint not null default 0 check (total >= 0),
    done_at timestamptz
);
create table if not exists public.xmas_log (
    id      bigserial primary key,
    at      timestamptz not null default now(),
    user_id uuid,
    env     text not null,
    ev      text not null,          -- drop｜give｜buy｜box｜boss｜test
    n       integer not null default 0,
    ref     jsonb
);
create table if not exists public.xmas_boss_log (
    ev      uuid not null references public.wb_events (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    tier    integer not null, score numeric not null default 0,
    pts     integer not null default 0, box integer not null default 0,
    stat    jsonb,
    at      timestamptz not null default now(),
    primary key (ev, user_id)
);
create table if not exists public.pets (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    k       text not null,
    n       integer not null default 1,
    src     text,
    got_at  timestamptz not null default now(),
    primary key (user_id, env, k)
);
create table if not exists public.pet_use (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null check (env in ('prod', 'beta')),
    k       text,
    primary key (user_id, env)
);
alter table public.xmas_acct enable row level security; alter table public.xmas_tree enable row level security; alter table public.xmas_log enable row level security;
alter table public.xmas_boss_log enable row level security; alter table public.pets enable row level security; alter table public.pet_use enable row level security;
revoke all on public.xmas_acct, public.xmas_tree, public.xmas_log, public.xmas_boss_log, public.pets, public.pet_use from public, anon, authenticated;
create index if not exists xmas_log_user on public.xmas_log (user_id, at desc);
-- 世界 BOSS 的場次種類多一種 xmas（黑化聖誕老人）
alter table public.wb_events drop constraint if exists wb_events_kind_check;
alter table public.wb_events add constraint wb_events_kind_check check (kind in ('weekly', 'test', 'xmas'));

create or replace function public._xmas_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select gc.v from public.game_config gc where gc.k = 'xmas'), '{}'::jsonb)
$$;
-- 這個角色在這一站看不看得到活動
create or replace function public._xmas_on(p_role text, p_env text) returns boolean
language sql stable security definer set search_path = '' as $$
    select public._hunt_mode(public._xmas_cfg(), 'on', p_role, p_env)
$$;
-- 活動階段：0 還沒開始、1 進行中（掉落・捐贈・兌換）、2 只剩兌換（村莊仍是聖誕樣貌）、3 結束
create or replace function public._xmas_ph(p_c jsonb) returns integer
language plpgsql stable set search_path = '' as $$
declare t0 timestamptz; t1 timestamptz; t2 timestamptz;
begin
    begin t0 := (p_c ->> 't0')::timestamptz; t1 := (p_c ->> 't1')::timestamptz; t2 := (p_c ->> 't2')::timestamptz; exception when others then return 3; end;
    if t0 is null or t1 is null or t2 is null then return 3; end if;
    return case when now() < t0 then 0 when now() <= t1 then 1 when now() <= t2 then 2 else 3 end;
end $$;
-- 固定雜湊（用戶端 src/xmas.js 的 xh 是同一個算法）：32 位元整數混合，回傳 0～4294967295
create or replace function public._xmas_h(p_seed bigint, p_i integer) returns bigint
language sql immutable set search_path = '' as $$
    select z.c # (z.c >> 16) from (select ((y.b # (y.b >> 16)) * 73244475) & 4294967295 as c from (
        select ((x.a # (x.a >> 16)) * 73244475) & 4294967295 as b from (select (p_seed + p_i::bigint * 40503) & 4294967295 as a) x) y) z
$$;
create or replace function public._xmas_seed(p_run uuid) returns bigint
language sql immutable set search_path = '' as $$ select ('x' || left(replace(p_run::text, '-', ''), 8))::bit(32)::bigint $$;
-- 第 p_from+1～p_from+p_n 次判定裡有幾次掉落（p_rate：十萬分之幾）
create or replace function public._xmas_hits(p_run uuid, p_from integer, p_n integer, p_rate integer) returns integer
language sql immutable set search_path = '' as $$
    select count(*)::integer from generate_series(1, least(greatest(coalesce(p_n, 0), 0), 20000)) i
        where public._xmas_h(public._xmas_seed(p_run), p_from + i) % 100000 < least(greatest(coalesce(p_rate, 0), 0), 100000)
$$;
-- 一場狩獵結算時的聖誕裝飾（_run_finish 呼叫）。p_mobs：用戶端回報的一般怪擊殺數（這裡照 JOB 經驗的規則設上限）。回傳入帳的數量
create or replace function public._xmas_run(p_r public.runs, p_mobs integer, p_t numeric) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
    xc jsonb := public._xmas_cfg(); c jsonb; dr jsonb; rl text; env0 text; m integer; n integer;
begin
    if jsonb_typeof(xc -> 'drop') is distinct from 'object' or public._xmas_ph(xc) <> 1 then return 0; end if;
    select p.role into rl from public.profiles p where p.id = p_r.user_id;
    env0 := public._hunt_env(rl);
    if not public._xmas_on(rl, env0) then return 0; end if;
    c := public._cfg(); dr := xc -> 'drop';
    m := least(greatest(coalesce(p_mobs, 0), 0), public._at(c -> 'job' -> 'cap', p_r.diff), floor(greatest(coalesce(p_t, 0), 0) * public._at(c -> 'job' -> 'mps', p_r.diff)))::integer;
    n := public._xmas_hits(p_r.id, 0, m, (dr ->> 'mob')::integer)
       + public._xmas_hits(p_r.id, 1000000, least(p_r.elites, 200), (dr ->> 'elite')::integer)
       + least(p_r.kings, 20) * coalesce((dr ->> 'king')::integer, 0) + least(p_r.lords, 20) * coalesce((dr ->> 'lord')::integer, 0);
    n := least(n, coalesce((dr ->> 'cap')::integer, 40));
    if n <= 0 then return 0; end if;
    insert into public.xmas_acct as a (user_id, env, orn, got) values (p_r.user_id, env0, n, n)
        on conflict (user_id, env) do update set orn = a.orn + excluded.orn, got = a.got + excluded.got, updated_at = now();
    perform public._econ(p_r.user_id, jsonb_build_object('xmas_orn_in|' || p_r.dungeon || '@' || p_r.diff, n));
    return n;
end $$;
-- 聖誕樹目前的階段（1～門檻數）
create or replace function public._xmas_stage(p_c jsonb, p_total bigint) returns integer
language sql immutable set search_path = '' as $$
    select greatest(count(*)::integer, 1) from jsonb_array_elements(case when jsonb_typeof(p_c -> 'st') = 'array' then p_c -> 'st' else '[0]'::jsonb end) t(x) where (t.x #>> '{}')::numeric <= coalesce(p_total, 0)
$$;
-- 寵物：擁有的、帶著的、定義
create or replace function public._pet_view(p_uid uuid, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('own', coalesce((select jsonb_object_agg(t.k, t.n) from public.pets t where t.user_id = p_uid and t.env = p_env), '{}'::jsonb),
        'use', (select u.k from public.pet_use u where u.user_id = p_uid and u.env = p_env),
        'def', coalesce((select gc.v from public.game_config gc where gc.k = 'pets'), '{}'::jsonb))
$$;
-- 黑化聖誕老人下一場的開場時間：聖誕樹完成之後、boss.at 之後，每天 hh:mm（台灣時間）；和每週的世界 BOSS 同一天就往後 shift 分鐘。沒有＝null
create or replace function public._xmas_boss_t(p_now timestamptz, p_env text) returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare
    xc jsonb := public._xmas_cfg(); b jsonb := xc -> 'boss'; wc jsonb := public._wb_cfg(); base timestamptz; fin timestamptz; done timestamptz; g integer; t timestamptz;
begin
    if jsonb_typeof(b) is distinct from 'object' then return null; end if;
    select tr.done_at into done from public.xmas_tree tr where tr.env = p_env;
    if done is null then return null; end if;
    begin base := greatest((b ->> 'at')::timestamptz, done); fin := (xc ->> 't1')::timestamptz; exception when others then return null; end;
    if base is null or fin is null then return null; end if;
    for g in -1 .. 12 loop
        t := (date_trunc('day', p_now at time zone 'Asia/Taipei') + make_interval(days => g, hours => coalesce((b ->> 'hh')::integer, 20), mins => coalesce((b ->> 'mm')::integer, 0))) at time zone 'Asia/Taipei';
        if public._wb_mode(p_env) <> 'off' and extract(dow from t at time zone 'Asia/Taipei')::integer = coalesce((wc ->> 'dow')::integer, 0) then t := t + make_interval(mins => coalesce((b ->> 'shift')::integer, 90)); end if;
        continue when t < base or t + interval '25 minutes' <= p_now;
        return case when t <= fin then t end;
    end loop;
    return null;
end $$;
-- 這一場的模擬設定
create or replace function public._xmas_sim(p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select public._wb_sim(p_env) || coalesce(public._xmas_cfg() -> 'boss' -> 'sim', '{}'::jsonb) || '{"boss":"xmas"}'::jsonb
$$;
-- 世界 BOSS 服務的排程（wb_svc 'sched'）順便建立黑化聖誕老人的場次：開場前 10 分鐘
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
-- 黑化聖誕老人的結算（_wb_settle 轉過來；場次狀態已經檢查過）。有效貢獻（tier ≥ 1）的每個人：討伐成功＝一個寵物箱＋聖誕點數；失敗＝少量聖誕點數。每場每人一次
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

-- 玩家：活動資訊（城鎮讀取，戰鬥中不讀）。活動沒開也回傳寵物（寵物是永久的）。
--   { ok, on, ph, now, t0, t1, t2, orn, pts, got, given, box, buys, tree: { total, goal, st, stage, done }, drop, shop, pick, boss: { at, wins }, pets, tester }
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

-- 玩家：捐贈聖誕裝飾。{ ok, n, orn, pts, given, tree, up（這次捐贈讓樹長大一階） } 或 { ok:false, reason: banned｜restart｜ops｜off｜none }
create or replace function public.xmas_donate(p_n integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); env0 text; a public.xmas_acct; n integer; tot0 bigint; tot bigint; s0 integer; s1 integer; goal bigint; done timestamptz; bc bigint;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    env0 := public._hunt_env(p.role);
    if not public._xmas_on(p.role, env0) or public._xmas_ph(xc) <> 1 then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0 for update;
    n := least(greatest(coalesce(p_n, 0), 0), coalesce(a.orn, 0));
    if not found or n <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    update public.xmas_acct x set orn = x.orn - n, pts = x.pts + n, given = x.given + n, updated_at = now() where x.user_id = uid and x.env = env0 returning * into a;
    insert into public.xmas_tree as t (env, total) values (env0, n) on conflict (env) do update set total = t.total + excluded.total returning t.total, t.done_at into tot, done;
    tot0 := tot - n; goal := coalesce((xc ->> 'goal')::bigint, 0);
    s0 := public._xmas_stage(xc, tot0); s1 := public._xmas_stage(xc, tot);
    if done is null and goal > 0 and tot >= goal then
        update public.xmas_tree t set done_at = now() where t.env = env0 and t.done_at is null;
        done := now();
    end if;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, env0, 'give', n, jsonb_build_object('tot', tot));
    if s1 > s0 then -- 聖誕樹長大：全服廣播（每一階一次）
        begin
            insert into public.world_bc (env, kind, ukey, user_id, data) values (env0, 'xmas', 'xmas:' || env0 || ':' || s1, uid, jsonb_build_object('s', s1, 'n', p.name)) on conflict (ukey) do nothing returning id into bc; -- bc：廣播編號（用戶端拿來在大廳頻道丟提示，其他人才會去讀）
        exception when others then null;
        end;
    end if;
    perform public._econ(uid, jsonb_build_object('xmas_give', n));
    return jsonb_build_object('ok', true, 'n', n, 'orn', a.orn, 'pts', a.pts, 'given', a.given, 'up', s1 > s0,
        'tree', jsonb_build_object('total', tot, 'goal', goal, 'st', xc -> 'st', 'stage', s1, 'done', done is not null), 'bc', bc);
end $$;

-- 紅色裝備箱：先依權重決定部位類別（武器低、防具高），再從這個職業穿得上的紅裝裡隨機一件；這一類沒有穿得上的就從全部穿得上的裡挑
create or replace function public._xmas_red(p_cls text, p_cfg jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare rd jsonb := public._xmas_cfg() -> 'red'; x numeric; tot numeric := 0; cat text; k text; w numeric; it text;
begin
    if jsonb_typeof(rd -> 'wt') is distinct from 'object' then return null; end if;
    select coalesce(sum((t.value #>> '{}')::numeric), 0) into tot from jsonb_each(rd -> 'wt') t;
    x := random() * tot;
    for k, w in select t.key, (t.value #>> '{}')::numeric from jsonb_each(rd -> 'wt') t order by t.key loop
        cat := k; x := x - w; exit when x < 0;
    end loop;
    select t.x #>> '{}' into it from jsonb_array_elements(case when jsonb_typeof(rd -> cat) = 'array' then rd -> cat else '[]'::jsonb end) t(x)
        where (p_cfg -> 'items') ? (t.x #>> '{}') and (p_cfg -> 'items' -> (t.x #>> '{}')) ? 'sell' and public._wear_ok(t.x #>> '{}', p_cls, p_cfg) order by random() limit 1;
    if it is null then
        select t.x #>> '{}' into it from jsonb_each(rd) c2, jsonb_array_elements(case when jsonb_typeof(c2.value) = 'array' then c2.value else '[]'::jsonb end) t(x)
            where (p_cfg -> 'items') ? (t.x #>> '{}') and (p_cfg -> 'items' -> (t.x #>> '{}')) ? 'sell' and public._wear_ok(t.x #>> '{}', p_cls, p_cfg) order by random() limit 1;
    end if;
    return it;
end $$;

-- 玩家：聖誕老人的兌換商店。p_id 商品、p_pick 自選裝備（自選商品才帶）、p_rev 存檔版本。
--   { ok, id, got: [[道具, 數量]], u（裝備實體）, pts, buys, rev, data } ；Beta 站：{ …, test: true }（只回傳內容、不寫存檔）
--   失敗 reason：banned｜restart｜ops｜off｜bad｜limit（已經換過）｜pts（點數不夠）｜stale｜full（背包放不下）
create or replace function public.xmas_buy(p_id text, p_pick text, p_rev integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); c jsonb := public._cfg(); env0 text; a public.xmas_acct; it jsonb; d jsonb; rv integer;
    price integer; lim integer; k text; n integer; res jsonb; i integer; u integer; got jsonb; gear boolean; cnt integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('shop', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    env0 := public._hunt_env(p.role);
    if c is null or not public._xmas_on(p.role, env0) or public._xmas_ph(xc) not in (1, 2) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select t.x into it from jsonb_array_elements(case when jsonb_typeof(xc -> 'shop') = 'array' then xc -> 'shop' else '[]'::jsonb end) t(x) where t.x ->> 'id' = p_id limit 1;
    price := (it ->> 'p')::integer; lim := coalesce((it ->> 'lim')::integer, 0);
    if it is null or price is null or price <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    -- 先鎖存檔、再鎖活動錢包（和狩獵結算的順序一樣）
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or (env0 <> 'beta' and rv is distinct from p_rev) then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    insert into public.xmas_acct (user_id, env) values (uid, env0) on conflict do nothing;
    select * into a from public.xmas_acct x where x.user_id = uid and x.env = env0 for update;
    cnt := coalesce((a.buys ->> p_id)::integer, 0);
    if lim > 0 and cnt >= lim then return jsonb_build_object('ok', false, 'reason', 'limit'); end if;
    if a.pts < price then return jsonb_build_object('ok', false, 'reason', 'pts', 'pts', a.pts); end if;
    if it ? 'pick' then
        if p_pick is null or not coalesce((xc -> 'pick' -> (it ->> 'pick')) ? p_pick, false) or not coalesce((c -> 'items' -> p_pick) ? 'sell', false) or coalesce((c -> 'items' -> p_pick ->> 'q')::integer, 0) <> 3 then
            return jsonb_build_object('ok', false, 'reason', 'bad');
        end if;
        k := p_pick; n := 1;
    elsif it ? 'box' then
        if p_pick is not null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        k := public._xmas_red(case when coalesce(d ->> 'cls', '') ~ '^[a-z_]{1,16}$' then d ->> 'cls' else 'knight' end, c); n := 1;
        if k is null then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    else
        k := it ->> 'k'; n := least(greatest(coalesce((it ->> 'n')::integer, 1), 1), 999);
        if p_pick is not null or k is null or not ((c -> 'items') ? k or (c -> 'stack') ? k) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    end if;
    gear := coalesce((c -> 'items' -> k) ? 'sell', false);
    got := jsonb_build_array(jsonb_build_array(k, n));
    if env0 <> 'beta' then
        res := public._bag_add(d, k, n, c || '{"box":0}'::jsonb);
        if (res ->> 'left')::integer > 0 then return jsonb_build_object('ok', false, 'reason', 'full'); end if;
        d := res -> 'd';
        if gear then -- 活動裝備綁定：nb = 2（不能擺攤、收購價 1、碎裂不留精華；伺服器的綁定判斷只看有沒有 nb）
            u := (d ->> 'uid')::integer;
            select (t.o - 1)::integer into i from jsonb_array_elements(d -> 'bag') with ordinality t(x, o) where t.x ->> 'u' = d ->> 'uid' and t.x ->> 'k' = k limit 1;
            d := jsonb_set(d, array['bag', i::text, 'nb'], '2'::jsonb);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('k', k, 'ev', 'xmas', 'u', u, 'ref', jsonb_build_object('id', p_id))));
        end if;
        d := d || jsonb_build_object('bagNew', true);
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    end if;
    update public.xmas_acct x set pts = x.pts - price, buys = case when lim > 0 then x.buys || jsonb_build_object(p_id, cnt + 1) else x.buys end, updated_at = now()
        where x.user_id = uid and x.env = env0 returning * into a;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, env0, 'buy', price, jsonb_build_object('id', p_id, 'k', k, 'n', n, 'u', u));
    perform public._econ(uid, jsonb_build_object('xmas_pts_out|' || p_id, price, 'xmas_out:' || k, n));
    return jsonb_build_object('ok', true, 'id', p_id, 'got', got, 'u', u, 'pts', a.pts, 'buys', a.buys)
        || case when env0 = 'beta' then jsonb_build_object('test', true) else jsonb_build_object('rev', rv + 1, 'data', d) end;
end $$;

-- 玩家：打開一個聖誕寵物箱。{ ok, k, q, dup（已經有了：換成聖誕點數）, pts, box, pets } 或 { ok:false, reason: banned｜restart｜none }
--   活動結束後仍然可以開（箱子不會過期）
create or replace function public.xmas_box_open() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; xc jsonb := public._xmas_cfg(); env0 text; a public.xmas_acct; od jsonb := xc -> 'pet' -> 'odds'; defs jsonb;
    x numeric; tot numeric := 0; pk text; r jsonb; dup boolean; dp integer := 0;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    env0 := public._hunt_env(p.role);
    select * into a from public.xmas_acct t where t.user_id = uid and t.env = env0 for update;
    if not found or a.box < 1 or jsonb_typeof(od) is distinct from 'array' then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    defs := coalesce((select gc.v from public.game_config gc where gc.k = 'pets'), '{}'::jsonb);
    select coalesce(sum((t.x ->> 1)::numeric), 0) into tot from jsonb_array_elements(od) t(x) where defs ? (t.x ->> 0);
    if tot <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    x := random() * tot;
    for r in select t.x from jsonb_array_elements(od) with ordinality t(x, o) where defs ? (t.x ->> 0) order by t.o loop
        pk := r ->> 0; x := x - (r ->> 1)::numeric; exit when x < 0;
    end loop;
    dup := exists (select 1 from public.pets t where t.user_id = uid and t.env = env0 and t.k = pk);
    if dup then dp := greatest(coalesce((xc -> 'pet' ->> 'dup')::integer, 0), 0); end if;
    insert into public.pets as t (user_id, env, k, src) values (uid, env0, pk, 'xmas') on conflict (user_id, env, k) do update set n = t.n + 1;
    insert into public.pet_use (user_id, env, k) values (uid, env0, pk) on conflict (user_id, env) do nothing; -- 第一隻自動帶上
    update public.xmas_acct t set box = t.box - 1, pts = t.pts + dp, updated_at = now() where t.user_id = uid and t.env = env0 returning * into a;
    insert into public.xmas_log (user_id, env, ev, n, ref) values (uid, env0, 'box', dp, jsonb_build_object('k', pk, 'dup', dup));
    perform public._econ(uid, jsonb_build_object('pet_in|' || pk, 1));
    return jsonb_build_object('ok', true, 'k', pk, 'q', defs -> pk -> 'q', 'dup', dup, 'dpts', dp, 'pts', a.pts, 'box', a.box, 'pets', public._pet_view(uid, env0));
end $$;

-- 玩家：帶上／收起寵物（p_k = null 收起）。{ ok, pets }
create or replace function public.pet_set(p_k text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; env0 text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    env0 := public._hunt_env(p.role);
    if p_k is not null and not exists (select 1 from public.pets t where t.user_id = uid and t.env = env0 and t.k = p_k) then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    insert into public.pet_use as t (user_id, env, k) values (uid, env0, p_k) on conflict (user_id, env) do update set k = excluded.k;
    return jsonb_build_object('ok', true, 'pets', public._pet_view(uid, env0));
end $$;

-- Beta 測試工具（只有 Beta 站的測試玩家／GM；只動 env = 'beta' 的活動資料，不碰存檔與內測服）：
--   boss：開一場黑化聖誕老人演練（p_n 秒後開始集結 30 秒）｜tree：把聖誕樹的累計設成 p_n｜orn：自己加 p_n 個裝飾｜pts：自己加點數｜box：自己加寵物箱｜reset：清掉自己的 Beta 活動資料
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

revoke all on function public._xmas_cfg(), public._xmas_on(text, text), public._xmas_ph(jsonb), public._xmas_h(bigint, integer), public._xmas_seed(uuid), public._xmas_hits(uuid, integer, integer, integer),
    public._xmas_run(public.runs, integer, numeric), public._xmas_stage(jsonb, bigint), public._pet_view(uuid, text), public._xmas_boss_t(timestamptz, text), public._xmas_sim(text), public._xmas_sched(text),
    public._xmas_settle(uuid, jsonb), public._xmas_red(text, jsonb),
    public.xmas_info(), public.xmas_donate(integer), public.xmas_buy(text, text, integer), public.xmas_box_open(), public.pet_set(text), public.xmas_test(text, integer) from public, anon, authenticated;
grant execute on function public.xmas_info(), public.xmas_donate(integer), public.xmas_buy(text, text, integer), public.xmas_box_open(), public.pet_set(text), public.xmas_test(text, integer) to authenticated;
do $$
begin
    if has_table_privilege('anon', 'public.xmas_acct', 'select') or has_table_privilege('authenticated', 'public.xmas_acct', 'select') or has_table_privilege('authenticated', 'public.pets', 'select')
        or has_function_privilege('authenticated', 'public._xmas_settle(uuid, jsonb)', 'execute') or has_function_privilege('anon', 'public.xmas_buy(text, text, integer)', 'execute') then raise exception 'xmas 的權限不對'; end if;
end $$;
-- @xmas-end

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
    xo    integer := 0;         -- 聖誕節活動：這一場入帳的聖誕裝飾（見「聖誕節活動」；活動沒開＝0）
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
    begin xo := public._xmas_run(r, mobs, tt); exception when others then xo := 0; end; -- 聖誕裝飾：寫入失敗不影響結算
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
        'cut', coalesce(p_gold, 0) > cap, 'won', won, 'secs', round(tt), 'mobs', mobs, 'job', jsum, 'pots', psum, 'potgold', pgold, 'pgot', pgsum, 'pkeep', pkeep, 'bc', bc, 'sf', sfb, 'xo', xo,
        'mail', case when mres is null then null else mres || jsonb_build_object('items', mi) end));
end $$;

create or replace function public.wb_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    uid uuid := auth.uid(); p public.profiles; c jsonb := public._wb_cfg(); env0 text := public._raid_env(); md text; e public.wb_events; ev jsonb;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    md := public._wb_mode(env0);
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false, 'chest', public._wb_chest_view(uid, p.role, env0)); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900), 'boss', e.cfg ->> 'boss'); -- boss：xmas＝黑化聖誕老人（沒有＝血月古龍）
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and (x.ended_at > now() - interval '7 days' or r.chest > 0)), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'), 'chest', public._wb_chest_view(uid, p.role, env0));
end $$;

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
        begin perform public._xmas_sched(env0); exception when others then null; end; -- 聖誕節活動：黑化聖誕老人的場次（見「聖誕節活動」）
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

create or replace function public._wb_settle(p_ev uuid, p_result jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    e public.wb_events; r jsonb; j public.wb_joins; res text; tier integer; brk integer; rl jsonb; tt jsonb; hs integer := null; hu uuid; tot numeric := 0; x numeric; lc jsonb := public._cfg();
    beams jsonb := '[]'::jsonb; bq integer; n integer := 0; ins integer; h record; bc bigint; pu jsonb; pt jsonb; sd jsonb; srv integer; put jsonb; pk text; pn integer;
    chs boolean; tops integer; ch integer;
begin
    select * into e from public.wb_events where id = p_ev for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if e.state = 'done' then return jsonb_build_object('ok', true, 'dup', true, 'heart', (select w.slot from public.wb_joins w where w.ev = p_ev and w.user_id = e.heart), 'beams', coalesce(e.result -> 'beams', '[]'::jsonb)); end if;
    if e.state not in ('open', 'run') then return jsonb_build_object('ok', false, 'reason', 'state'); end if;
    if e.cfg ->> 'boss' = 'xmas' then return public._xmas_settle(p_ev, p_result); end if; -- 黑化聖誕老人：獎勵是聖誕點數與寵物箱（見「聖誕節活動」）
    res := case when p_result ->> 'res' = 'win' then 'win' else 'fail' end;
    brk := least(coalesce(jsonb_array_length(case when jsonb_typeof(p_result -> 'brk') = 'array' then p_result -> 'brk' else '[]'::jsonb end), 0), 3);
    -- 血月古龍狩獵寶箱（2026-12-21，'wb'.chest.on 這一站沒關）：討伐成功時，有效貢獻（tier ≥ 1）的每個人一個寶箱（回村莊才能開）；
    --   只有最高貢獻的那一位保留原本的現場掉寶（依階級擲 pq 與錢袋）；部位寶箱、血月之心、光柱照舊。最高貢獻＝分數（四捨五入到 0.01，和服務送給用戶端的一樣）最高、同分取位置小的
    chs := res = 'win' and public._wb_chest_mode(e.env) <> 'off';
    if chs then
        select (y ->> 'slot')::integer into tops from jsonb_array_elements(case when jsonb_typeof(p_result -> 'rows') = 'array' then p_result -> 'rows' else '[]'::jsonb end) t(y)
            where coalesce((y ->> 'tier')::integer, 0) >= 1 and exists (select 1 from public.wb_joins w where w.ev = p_ev and w.slot = (y ->> 'slot')::integer)
            order by round(coalesce((y ->> 'sc')::numeric, 0) * 100) desc, (y ->> 'slot')::integer limit 1;
    end if;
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
        rl := public._wb_roll(res, case when chs and j.slot is distinct from tops then 0 else tier end, brk, j.cls);
        ch := case when chs then 1 else 0 end;
        tt := (select coalesce(jsonb_agg(z.k), '[]'::jsonb) from jsonb_each(case when jsonb_typeof(p_result -> 'titles') = 'object' then p_result -> 'titles' else '{}'::jsonb end) z(k, v) where jsonb_typeof(z.v) = 'number' and (z.v #>> '{}')::integer = j.slot);
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat, chest, top) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act'), ch, chs and j.slot = tops) on conflict do nothing;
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
    update public.wb_events set state = 'done', res = res, result = (p_result - 'rows') || jsonb_build_object('beams', beams, 'n_rw', n) || case when chs then jsonb_build_object('top', tops, 'chest', true) else '{}'::jsonb end, heart = hu, ended_at = now(), secret = null where id = p_ev;
    insert into public.audit_log (actor, action, target, detail) values (null, 'wb_end', hu, jsonb_build_object('ev', p_ev, 'env', e.env, 'kind', e.kind, 'res', res, 't', p_result -> 't', 'n', p_result -> 'n', 'rewarded', n, 'brk', brk, 'titles', p_result -> 'titles', 'flags', p_result -> 'flags'));
    return jsonb_build_object('ok', true, 'heart', hs, 'beams', beams, 'n', n, 'bc', bc, 'top', tops, 'chest', chs);
end $$;

revoke execute on function public._run_finish(uuid, jsonb, integer, integer, boolean, boolean, integer, jsonb, jsonb), public._wb_settle(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.wb_info(), public.wb_svc(text, jsonb) from public, anon, authenticated;
grant execute on function public.wb_info() to authenticated;
grant execute on function public.wb_svc(text, jsonb) to anon;
commit;
