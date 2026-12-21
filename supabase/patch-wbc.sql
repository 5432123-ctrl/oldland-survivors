-- OLDLAND Survivors 資料庫更新：血月古龍狩獵寶箱（T-W03）＋全遊戲共用的流量等級（T-W04）。由 tools/gen-patch-wbc.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。線上版本：b51da7b。
-- 套用後：正式站寶箱關閉（chest.on.prod = off，世界 BOSS 的結算與領獎照舊）、Beta 只開放測試玩家／GM（測試寶箱只顯示結果、不寫存檔）；流量等級自動判斷。
-- 正式站開放寶箱另外用 release SQL（先套 loot.sql 讓設定認得 wbchest）。

begin;

-- @wbc-begin ───────────────────────── 血月古龍狩獵寶箱（2026-12-21，T-W03） ─────────────────────────
--   世界 BOSS 討伐成功後，有效貢獻（tier ≥ 1）的每位玩家得到一個「血月古龍狩獵寶箱」（道具 wbchest），最高貢獻的玩家另外保留現場掉寶（_wb_settle）。
--   * 寶箱是受管制的道具（和冒險者月卡同一套）：只由伺服器放進背包（領獎、信件），沒有賣價＝不能賣、不能擺攤；存檔上少了會被補回（_bl_keep）；
--     用戶端憑空多出來的會被拿掉（_save_guard：不在 val 裡的道具不能比雲端多）。
--   * 開箱只能用伺服器函式 wb_chest_open（回村莊才能開：用戶端只在城鎮顯示按鈕，伺服器擋「世界 BOSS 場次進行中」）。內容依 'wb'.chest 擲出：
--     pq＝[白, 綠, 藍, 紫, 紅, 金] 的實際機率（%，合計 100＝一定開出一件裝備），bag＝附帶的道具（_raid_bag 格式）。用戶端顯示的機率直接讀這份設定（wb_info.chest）。
--   * 開箱的請求帶一個用戶端產生的編號（p_rid）：同一個編號只會開一次，網路斷線後重送拿到同一份結果（wb_chest_log）。
--   * 背包放不下開出來的東西就不開（寶箱留著，不扣、不寄信）。
--   * Beta 站：寶箱記在 wb_tchest（不進存檔），開箱只顯示內容、不寫存檔（和 Beta 的世界 BOSS 獎勵一樣）。測試玩家可以用 wb_chest_test 領測試寶箱體驗開箱。
--   * 開關：'wb'.chest.on = { prod, beta }（off／tester／all），預設正式站關閉。關閉時 _wb_settle 照舊（每個人依階級現場掉寶）。
--   這一段可以整段重複執行；更新檔 supabase/patch-wbc.sql 由 tools/gen-patch-wbc.mjs 產生（這一段＋被修改的既有函式）。
update public.game_config set v = v || jsonb_build_object('chest', '{"on":{"prod":"off","beta":"tester"},"dg":"castle","src":"lord","pq":[0,10,37.5,45,7.5,0],"bag":[[100,[["stone",1,3,5]]],[100,[["purse2",1,1,1]]]]}'::jsonb)
    where k = 'wb' and not (v ? 'chest');
alter table public.wb_rewards add column if not exists chest integer not null default 0; -- 這一場給了幾個血月古龍狩獵寶箱
alter table public.wb_rewards add column if not exists top boolean not null default false; -- 最高貢獻（保留現場掉寶）
create table if not exists public.wb_tchest ( -- Beta 站的測試寶箱（不進存檔）
    id        bigint generated always as identity primary key,
    user_id   uuid not null references auth.users (id) on delete cascade,
    src       text not null check (src in ('wb', 'test')),
    ref       text not null,
    got_at    timestamptz not null default now(),
    opened_at timestamptz, res jsonb,
    unique (user_id, src, ref)
);
create index if not exists wb_tchest_open on public.wb_tchest (user_id) where opened_at is null;
create table if not exists public.wb_chest_log ( -- 每一次開箱（兩站）：重送用、GM 查核用
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null, rid text not null, res jsonb not null, rev integer,
    at      timestamptz not null default now(),
    unique (user_id, rid)
);
create table if not exists public.wb_memo ( -- 一次性補發的紀錄（例：首次世界 BOSS 紀念寶箱）：同一個標籤每個帳號只發一次
    tag     text not null, user_id uuid not null references auth.users (id) on delete cascade, env text not null,
    mail_id bigint, evs jsonb not null default '[]'::jsonb, at timestamptz not null default now(),
    primary key (tag, user_id)
);
alter table public.wb_tchest enable row level security; alter table public.wb_chest_log enable row level security; alter table public.wb_memo enable row level security;
revoke all on public.wb_tchest, public.wb_chest_log, public.wb_memo from public, anon, authenticated;

create or replace function public._wb_chest_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(c -> 'on') = 'object' then c -> 'on' ->> p_env end, 'off') from (select public._wb_cfg() -> 'chest' as c) x
$$;
-- 這一站的這位玩家能不能開箱
create or replace function public._wb_chest_ok(p_role text, p_env text) returns boolean
language sql stable security definer set search_path = '' as $$
    select m = 'all' or (m = 'tester' and p_role in ('tester', 'gm')) from (select public._wb_chest_mode(p_env) as m) x
$$;
-- 掉落設定加上寶箱的堆疊上限（正式的 loot 設定還沒有 wbchest 的時候也能放進背包）
create or replace function public._wb_chest_lc(p_lc jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(p_lc, '{}'::jsonb) || jsonb_build_object('stack', coalesce(p_lc -> 'stack', '{}'::jsonb) || jsonb_build_object('wbchest', coalesce((p_lc -> 'stack' ->> 'wbchest')::integer, 99)))
$$;
-- 給用戶端看的寶箱資訊：{ on（能不能開）, pq（各品質機率）, bag（附帶道具）, tn（Beta：還沒開的測試寶箱） }
create or replace function public._wb_chest_view(p_uid uuid, p_role text, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('on', public._wb_chest_ok(p_role, p_env), 'pq', c -> 'pq', 'bag', c -> 'bag',
        'tn', case when p_env = 'beta' then (select count(*) from public.wb_tchest t where t.user_id = p_uid and t.opened_at is null) else 0 end)
    from (select public._wb_cfg() -> 'chest' as c) x where jsonb_typeof(x.c) = 'object'
$$;
-- 擲一個寶箱的內容。回傳 { gear: [代碼…], bag: [[道具, 數量]…] }
create or replace function public._wb_chest_roll(p_cls text, p_lc jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c jsonb := public._wb_cfg() -> 'chest'; dg jsonb; pool jsonb; it text; gear jsonb := '[]'::jsonb; bag jsonb;
begin
    if jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(c -> 'pq') is distinct from 'array' then return jsonb_build_object('gear', gear, 'bag', '[]'::jsonb); end if; -- 設定漏填＝不發
    dg := public._gear_g2(p_lc -> 'dg' -> (c ->> 'dg'), p_lc); pool := coalesce(dg -> (c ->> 'src'), '[]'::jsonb);
    it := public._gear_pick(pool, dg -> 'all', c -> 'pq', p_lc, p_cls); if it is not null then gear := to_jsonb(array[it]); end if;
    select coalesce(jsonb_agg(jsonb_build_array(y.k, y.n2)), '[]'::jsonb) into bag from (select x ->> 0 as k, sum((x ->> 1)::integer) as n2 from jsonb_array_elements(public._raid_bag(c -> 'bag')) t(x)
        where (p_lc -> 'items') ? (x ->> 0) and (x ->> 1)::integer > 0 group by 1) y;
    return jsonb_build_object('gear', gear, 'bag', bag);
end $$;

-- 玩家：開一個血月古龍狩獵寶箱。p_rev：手上的存檔版本（先把待上傳的進度送出）；p_rid：用戶端產生的這次開箱編號（8～40 個英數字），重送同一個編號拿到同一份結果。
--   回傳 { ok, gear, bag, q（最高品質）, left（還剩幾個）, test, rev, data } 或 { ok:false, reason: banned｜restart｜ops｜off｜bad｜battle｜stale（附 rev）｜noitem｜full（附 need：需要幾格） }
create or replace function public.wb_chest_open(p_rev integer, p_rid text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); lc jsonb; d jsonb; rv integer; lg public.wb_chest_log; tc public.wb_tchest;
    tk jsonb; rl jsonb; inbag boolean; put jsonb; mi jsonb := '[]'::jsonb; it text; bx jsonb; q integer; mq integer := -1; us jsonb := '[]'::jsonb; bec jsonb := '{}'::jsonb; res jsonb; lft integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if not public._wb_chest_ok(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_rid, '') !~ '^[A-Za-z0-9_-]{8,40}$' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 寶箱
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into lg from public.wb_chest_log where user_id = uid and rid = p_rid;
    if found then return lg.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', case when not coalesce((lg.res ->> 'test')::boolean, false) then d end); end if;
    -- 回村莊才能開：這個帳號在這一站有進行中的世界 BOSS 場次就不開
    if exists (select 1 from public.wb_joins j join public.wb_events e on e.id = j.ev where j.user_id = uid and e.env = env0 and e.state in ('open', 'run')) then
        return jsonb_build_object('ok', false, 'reason', 'battle');
    end if;
    lc := public._wb_chest_lc(public._cfg());
    -- 背包裡的寶箱（正式站，或 Beta 上用 GM 信件寄來的）一律走正式流程：從背包扣、開出來的東西進背包；
    -- Beta 的背包沒有寶箱時，才開 Beta 世界 BOSS 測試場給的測試帳本（只顯示結果）
    inbag := env0 = 'prod' or public._bl_bag(d, 'wbchest') > 0;
    if inbag then
        if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
        tk := public._bag_take(d, 'wbchest', 1);
        if coalesce((tk ->> 'n')::integer, 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        d := tk -> 'd';
        rl := public._wb_chest_roll(d ->> 'cls', lc);
        for it in select g #>> '{}' from jsonb_array_elements(rl -> 'gear') t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi'; us := us || coalesce(put -> 'us', '[]'::jsonb);
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            put := public._loot_put(d, bx ->> 0, (bx ->> 1)::integer, lc, mi); d := put -> 'd'; mi := put -> 'mi';
        end loop;
        if jsonb_array_length(mi) > 0 then -- 放不下：整個不開（什麼都不寫，寶箱留在背包）
            return jsonb_build_object('ok', false, 'reason', 'full', 'need', jsonb_array_length(rl -> 'gear') + jsonb_array_length(rl -> 'bag'), 'rev', rv);
        end if;
    else
        select * into tc from public.wb_tchest where user_id = uid and opened_at is null order by id limit 1 for update;
        if not found then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
        rl := public._wb_chest_roll(d ->> 'cls', lc);
    end if;
    select max(coalesce((lc -> 'items' -> (g #>> '{}') ->> 'q')::integer, 0)) into mq from jsonb_array_elements(rl -> 'gear') t(g);
    if inbag then
        lft := public._bl_bag(d, 'wbchest');
        update public.saves set data = d || jsonb_build_object('bagNew', true), rev = rv + 1, updated_at = now() where user_id = uid;
        d := d || jsonb_build_object('bagNew', true); rv := rv + 1;
        perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'use', 'k', 'wbchest', 'ref', jsonb_build_object('rid', p_rid))));
        for it, q in select g #>> '{}', o from jsonb_array_elements(rl -> 'gear') with ordinality t(g, o) loop
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', us -> (q - 1), 'ref', jsonb_build_object('wbc', p_rid))));
            bec := bec || jsonb_build_object('gear:q' || coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) || ':0|wbc', 1);
            if coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) >= 4 then perform public._bc_add(uid, 'drop', 'wbc:' || uid || ':' || p_rid, jsonb_build_object('k', it, 'q', (lc -> 'items' -> it ->> 'q')::integer, 'src', 'wbc')); end if;
        end loop;
        for bx in select x from jsonb_array_elements(rl -> 'bag') t(x) loop
            bec := bec || jsonb_build_object('drop_out:' || (bx ->> 0) || '|wbc', (bx ->> 1)::numeric);
        end loop;
        perform public._econ(uid, jsonb_build_object('wbchest_open', 1) || bec);
    else
        update public.wb_tchest set opened_at = now(), res = rl where id = tc.id;
        lft := (select count(*) from public.wb_tchest t where t.user_id = uid and t.opened_at is null);
    end if;
    res := jsonb_build_object('gear', rl -> 'gear', 'bag', rl -> 'bag', 'q', mq, 'left', lft, 'test', not inbag);
    insert into public.wb_chest_log (user_id, env, rid, res, rev) values (uid, env0, p_rid, res, rv);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_chest_open', uid, jsonb_build_object('env', env0, 'rid', p_rid, 'gear', rl -> 'gear', 'bag', rl -> 'bag', 'test', not inbag));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when inbag then d end);
end $$;

-- 測試玩家／GM（只限 Beta 站）：領 p_n 個測試寶箱（1～5；還沒開的最多 20 個）。只在 wb_tchest，不進存檔
create or replace function public.wb_chest_test(p_n integer default 1) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare uid uuid := auth.uid(); p public.profiles; n integer := least(greatest(coalesce(p_n, 1), 1), 5); have integer; i integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned or p.role not in ('tester', 'gm') or public._raid_env() <> 'beta' or not public._wb_chest_ok(p.role, 'beta') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    perform 1 from public.profiles where id = uid for update;
    have := (select count(*) from public.wb_tchest t where t.user_id = uid and t.opened_at is null);
    n := least(n, greatest(20 - have, 0));
    for i in 1 .. n loop insert into public.wb_tchest (user_id, src, ref) values (uid, 'test', gen_random_uuid()::text); end loop;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_chest_test', uid, jsonb_build_object('n', n));
    return jsonb_build_object('ok', true, 'n', n, 'tn', have + n);
end $$;

-- 一次性補發（只在 SQL Editor 由營運執行，玩家與 GM 介面都呼叫不到）：指定場次裡有效貢獻（wb_rewards，tier ≥ 1）的真人玩家，每人寄一封附一個寶箱的營運信件。
--   p_tag：補發的標籤（同一個標籤每個帳號只發一次，參加好幾場也只一封）；p_evs：場次編號；p_dry = true 只回報名單統計、不寄。
--   排除：停權帳號、已刪除的存檔。回傳 { ok, tag, n（寄出／會寄出幾封）, skip（已經發過）, roles: {角色: 人數}, evs }
create or replace function public._wb_memo_grant(p_tag text, p_evs uuid[], p_title text, p_body text, p_dry boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r record; n integer := 0; sk integer := 0; roles jsonb := '{}'::jsonb; mid bigint; b bigint; its jsonb := '[{"k":"wbchest","n":1}]'::jsonb; env0 text;
begin
    if coalesce(p_tag, '') !~ '^[a-z0-9_-]{3,40}$' or coalesce(array_length(p_evs, 1), 0) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select min(e.env) into env0 from public.wb_events e where e.id = any(p_evs);
    if env0 is null or (select count(distinct e.env) from public.wb_events e where e.id = any(p_evs)) <> 1 then return jsonb_build_object('ok', false, 'reason', 'evs'); end if;
    if not p_dry and env0 = 'prod' and public._wb_chest_mode('prod') = 'off' then return jsonb_build_object('ok', false, 'reason', 'chest_off'); end if; -- 先開放開箱，再補發
    if not p_dry then
        insert into public.mail_batches (sender_id, sender, target, target_name, title, body, items) values (null, '奧蘭德營運團隊', 'all', p_tag, p_title, p_body, its) returning id into b;
    end if;
    for r in select w.user_id, pf.role, pf.name, jsonb_agg(w.ev) evs from public.wb_rewards w join public.profiles pf on pf.id = w.user_id
             where w.ev = any(p_evs) and w.tier >= 1 and not coalesce(pf.banned, false) and exists (select 1 from public.saves s where s.user_id = w.user_id)
             group by w.user_id, pf.role, pf.name order by min(w.ev::text), w.user_id loop
        if exists (select 1 from public.wb_memo m where m.tag = p_tag and m.user_id = r.user_id) then sk := sk + 1; continue; end if;
        n := n + 1; roles := roles || jsonb_build_object(coalesce(r.role, 'player'), coalesce((roles ->> coalesce(r.role, 'player'))::integer, 0) + 1);
        continue when p_dry;
        insert into public.mails (batch_id, user_id, to_name, sender, title, body, items) values (b, r.user_id, r.name, '奧蘭德營運團隊', p_title, p_body, its) returning id into mid;
        insert into public.wb_memo (tag, user_id, env, mail_id, evs) values (p_tag, r.user_id, env0, mid, r.evs);
    end loop;
    if not p_dry then update public.mail_batches set recipients = n where id = b; end if;
    if not p_dry then insert into public.audit_log (actor, action, target, detail) values (null, 'wb_memo_grant', null, jsonb_build_object('tag', p_tag, 'evs', to_jsonb(p_evs), 'n', n, 'skip', sk, 'batch', b, 'roles', roles)); end if;
    return jsonb_build_object('ok', true, 'dry', p_dry, 'tag', p_tag, 'env', env0, 'n', n, 'skip', sk, 'roles', roles, 'batch', b);
end $$;

revoke all on function public._wb_chest_mode(text), public._wb_chest_ok(text, text), public._wb_chest_lc(jsonb), public._wb_chest_view(uuid, text, text), public._wb_chest_roll(text, jsonb),
    public.wb_chest_open(integer, text), public.wb_chest_test(integer), public._wb_memo_grant(text, uuid[], text, text, boolean) from public, anon, authenticated;
grant execute on function public.wb_chest_open(integer, text), public.wb_chest_test(integer) to authenticated;
-- 掉落設定加上寶箱（只合併這兩個鍵，不改寫其他設定；loot.sql 重新產生時也會有）：GM 信件寄送、領取與背包的堆疊都依這個設定
update public.game_config set v = jsonb_set(jsonb_set(v, '{items,wbchest}', coalesce(v -> 'items' -> 'wbchest', '{"q":4}'::jsonb)), '{stack,wbchest}', coalesce(v -> 'stack' -> 'wbchest', '99'::jsonb))
    where k in ('loot', 'loot_beta') and jsonb_typeof(v -> 'items') = 'object' and jsonb_typeof(v -> 'stack') = 'object' and not (v -> 'items' ? 'wbchest' and v -> 'stack' ? 'wbchest');
-- @wbc-end

-- @flow-begin ───────────────────────── 全遊戲共用的尖峰流量等級（2026-12-21，T-W04） ─────────────────────────
--   用戶端（src/flow.js）依這個等級調節「非必要的背景查詢」：0 正常（不加任何延遲）／1 繁忙（背景查詢放慢、錯開）／2 過載（背景查詢暫緩，只留存檔、結算、領獎、交易）。
--   等級＝max(營運手動設定, 自動判斷)，夾在既有的 restart_state 回應裡（每位玩家本來就每 45 秒查一次，不增加任何請求）。
--   自動判斷：目前正在執行的資料庫查詢數（pg_stat_activity 的 active 用戶端連線）≥ a1 → 1、≥ a2 → 2。看不到別的連線（權限不足）時＝0（照常，不會誤判成過載）。
--   手動：game_config 'flow' = { lv: 0～2, until: 時間 }（營運在活動或事故時用；過期自動失效）。
--   門檻依隔離環境的實測（2026-12-21，連線池 15：正在執行的查詢 ≥ 8 時延遲開始上升、≥ 13 幾乎全滿）。誤判成繁忙只會讓背景查詢少問幾輪，代價很小。
insert into public.game_config (k, v) values ('flow', '{"a1":8,"a2":13,"lv":0}'::jsonb) on conflict (k) do nothing;
update public.game_config set v = v || '{"a1":8,"a2":13}'::jsonb where k = 'flow' and v ->> 'a1' = '14' and v ->> 'a2' = '28'; -- 第一版的預設值換成實測後的門檻（營運改過的不動）
create or replace function public._flow_now() returns integer
language plpgsql stable security definer set search_path = '' as $$
declare c jsonb; m integer := 0; a integer := 0;
begin
    select v into c from public.game_config where k = 'flow';
    if c is null then return 0; end if;
    begin m := case when (c ->> 'until')::timestamptz > now() then least(greatest(coalesce((c ->> 'lv')::integer, 0), 0), 2) else 0 end; exception when others then m := 0; end;
    begin
        select count(*) into a from pg_catalog.pg_stat_activity s where s.state = 'active' and s.backend_type = 'client backend' and s.pid <> pg_catalog.pg_backend_pid();
    exception when others then a := 0;
    end;
    return greatest(m, case when a >= coalesce((c ->> 'a2')::integer, 1000000) then 2 when a >= coalesce((c ->> 'a1')::integer, 1000000) then 1 else 0 end);
end $$;
revoke all on function public._flow_now() from public, anon, authenticated;
-- @flow-end

-- ── 改過的既有函式 ──

create or replace function public._bl_keep(p_uid uuid, p_new jsonb, p_old jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    c     jsonb := public._cfg();
    d     jsonb := p_new;
    k     text;
    n0    integer;
    n1    integer;
    r     jsonb;
    fixed boolean := false;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(d) <> 'object' then return jsonb_build_object('d', d, 'fixed', false); end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(d) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        r := public._bag_add(d, k, n0 - n1, coalesce(c, '{}'::jsonb) || jsonb_build_object('stack', coalesce(c -> 'stack', '{}'::jsonb) || jsonb_build_object(k, case k when 'shard' then 999 else 99 end)));
        d := r -> 'd'; fixed := true;
    end loop;
    return jsonb_build_object('d', d, 'fixed', fixed);
end $$;

create or replace function public._bl_owe(p_uid uuid, p_new jsonb, p_old jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
    k  text;
    n0 integer;
    n1 integer;
begin
    if jsonb_typeof(p_old) <> 'object' or jsonb_typeof(p_new) <> 'object' then return; end if;
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7', 'wbchest') then '奧蘭德營運團隊' else '鐵匠葛倫' end,
                case when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' when k = 'wbchest' then '血月古龍狩獵寶箱（代為保管）' else '代為保管的強化材料' end,
                case when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' when k = 'wbchest' then '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;

create or replace function public._wb_roll(p_res text, p_tier integer, p_brk integer, p_cls text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
    rw jsonb := public._wb_cfg() -> 'rw'; lc jsonb := public._cfg(); dg jsonb; pool jsonb; gear jsonb := '[]'::jsonb; bag jsonb := '[]'::jsonb; it text; i integer; n integer;
begin
    if jsonb_typeof(rw) is distinct from 'object' then return jsonb_build_object('gear', gear, 'bag', bag); end if; -- 設定漏填＝不發
    dg := public._gear_g2(lc -> 'dg' -> (rw ->> 'dg'), lc); pool := coalesce(dg -> (rw ->> 'src'), '[]'::jsonb);
    if p_res = 'win' then
        n := least(greatest(p_tier, 0), 3); -- 討伐者 1 次、勇者 2 次、英雄 3 次；0＝只有部位寶箱（血月古龍狩獵寶箱開放後，最高貢獻以外的人：見 _wb_settle）
        for i in 1 .. n loop
            if jsonb_typeof(rw -> 'pq') = 'array' then it := public._gear_pick(pool, dg -> 'all', rw -> 'pq', lc, p_cls); if it is not null then gear := gear || to_jsonb(it); end if; end if;
        end loop;
        if n > 0 then bag := bag || public._raid_bag(rw -> 'bag'); end if;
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

create or replace function public.gm_mail_send(p_target text, p_user uuid, p_sender text, p_title text, p_body text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid   uuid := auth.uid();
    its   jsonb;
    snd   text := btrim(coalesce(p_sender, ''));
    ttl   text := btrim(coalesce(p_title, ''));
    bdy   text := btrim(coalesce(p_body, ''));
    tname text;
    b     bigint;
    n     integer;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_target not in ('one', 'all') then raise exception 'bad target' using errcode = '22023'; end if;
    if snd = '' then snd := '奧蘭德營運團隊'; end if;
    if char_length(snd) > 20 then raise exception 'sender too long' using errcode = '22023'; end if;
    if char_length(ttl) not between 1 and 40 then raise exception 'bad title' using errcode = '22023'; end if;
    if char_length(bdy) > 1000 then raise exception 'body too long' using errcode = '22023'; end if;
    its := public._mail_items(p_items, public._cfg());
    -- v1.13.0：只存在測試設定（loot_beta）、正式設定還沒有的裝備＝Beta 測試資產，只能寄給單一測試帳號或 GM（不會流到一般玩家）
    if exists (select 1 from jsonb_array_elements(its) t(x) where (public._cfg() -> 'items') ? (t.x ->> 'k') and not coalesce((select g.v -> 'items' from public.game_config g where g.k = 'loot'), '{}'::jsonb) ? (t.x ->> 'k'))
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'beta items locked' using errcode = '22023';
    end if;
    -- v1.9.0：破碎精華、祝福強化石只有在玩家資產開放（bless.on.prod）時才能寄；只開放測試帳號（tester）時只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('shard', 'bstone')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'off'
           or (coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'bless'), 'off') = 'tester'
               and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm')))) then
            raise exception 'bless items locked' using errcode = '22023';
        end if;
    end if;
    -- 冒險者月卡（自動狩獵）：兩站都沒開放時不能寄；還沒對正式站所有玩家開放（hunt.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('mcard', 'mcard7')) then
        if coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') <> 'all'
           and ((coalesce((select g.v -> 'on' ->> 'prod' from public.game_config g where g.k = 'hunt'), 'off') = 'off' and coalesce((select g.v -> 'on' ->> 'beta' from public.game_config g where g.k = 'hunt'), 'off') = 'off')
               or p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
            raise exception 'mcard locked' using errcode = '22023';
        end if;
    end if;
    -- 血月古龍狩獵寶箱（2026-12-21）：正式站還沒對所有玩家開放開箱（wb.chest.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' = 'wbchest')
       and public._wb_chest_mode('prod') <> 'all' and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'wbchest locked' using errcode = '22023';
    end if;
    if p_target = 'one' then
        select coalesce(p.name, s.data ->> 'name') into tname from public.profiles p left join public.saves s on s.user_id = p.id where p.id = p_user;
        if not found then raise exception 'no such player' using errcode = '22023'; end if;
    end if;
    insert into public.mail_batches (sender_id, sender, target, target_user, target_name, title, body, items)
        values (uid, snd, p_target, case when p_target = 'one' then p_user end, tname, ttl, bdy, its) returning id into b;
    insert into public.mails (batch_id, user_id, to_name, sender, title, body, items)
        select b, p.id, coalesce(p.name, s.data ->> 'name'), snd, ttl, bdy, its
        from public.profiles p left join public.saves s on s.user_id = p.id
        where p_target = 'all' or p.id = p_user;
    get diagnostics n = row_count;
    update public.mail_batches set recipients = n where id = b;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mail_send', case when p_target = 'one' then p_user end,
        jsonb_build_object('batch', b, 'target', p_target, 'n', n, 'title', ttl, 'items', its));
    return jsonb_build_object('ok', true, 'batch', b, 'n', n);
end $$;

create or replace function public.restart_state(p_ch text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c0 text := case when p_ch = 'beta' then 'beta' else 'prod' end;
    g  jsonb := public._rs_now(c0);
    r  public.restarts;
begin
    select * into r from public.restarts x where x.ch = c0 and x.cancelled_at is null and x.at > now() order by x.at limit 1;
    return jsonb_build_object('now', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'gen', g -> 'gen',
        'min_v', greatest((g ->> 'min_v')::integer, public._seat_minv(c0)), -- 單一操作權開啟時要求的版本（只提示舊版用戶端更新，不影響結算：見 _seat_minv）
        'flow', public._flow_now(), -- 全遊戲共用的尖峰流量等級（0 正常／1 繁忙／2 過載；見 @flow）：舊版用戶端忽略
        'ops', public._ops_now(c0), -- 營運狀態（2026-12-08，見「營運管理中心」）：舊版用戶端忽略這個欄位；v1.18.2 起含進行中的停機維護（maint）
        'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
        'next', case when r.id is null then null else jsonb_build_object('id', r.id, 'at', floor(extract(epoch from r.at) * 1000)::bigint,
            'set', floor(extract(epoch from r.created_at) * 1000)::bigint, 'reason', r.reason, 'msg', r.msg,
            'lock', coalesce(r.lock_s, (select (gc.v ->> 'lock')::integer from public.game_config gc where gc.k = 'restart'), 720),
            'eta', case when r.maint_eta is not null then floor(extract(epoch from r.maint_eta) * 1000)::bigint end) end); -- eta：這次是停機維護（預計恢復時間）；一般重啟沒有
end $$;

create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb; mc jsonb := '[]'::jsonb; cm bigint; i integer;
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
    if e.ended_at < now() - interval '7 days' and w.chest <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if; -- 有血月古龍狩獵寶箱的獎勵沒有領取期限
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat, 'chest', w.chest, 'top', w.top);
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
        -- 血月古龍狩獵寶箱：放進背包（可堆疊）；背包放不下的另外寄一封沒有期限的信（不是 48 小時的戰利品寄存信：寶箱沒開之前不能因為過期而消失）
        if w.chest > 0 then
            put := public._loot_put(d, 'wbchest', w.chest, public._wb_chest_lc(lc), mc); d := put -> 'd'; mc := put -> 'mi';
            if jsonb_array_length(mc) > 0 then
                insert into public.mails (user_id, to_name, sender, title, body, items) values (uid, d ->> 'name', '奧蘭德營運團隊', '血月古龍狩獵寶箱（代為保管）',
                    '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限；整理好背包後領取，回到村莊就能開啟。', mc) returning id into cm;
            end if;
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', 'wbchest', 'n', w.chest, 'ref', jsonb_build_object('wb', p_ev, 'mail', cm))));
            bec := bec || jsonb_build_object('wbchest_in|wb', w.chest);
        end if;
        if jsonb_array_length(w.gear) > 0 or jsonb_array_length(w.bag) > 0 or w.chest > 0 then d := d || jsonb_build_object('bagNew', true); end if;
        update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
        rv := rv + 1;
        perform public._econ(uid, jsonb_build_object('wb|' || e.res, 1) || bec);
    elsif w.chest > 0 then -- Beta 站：寶箱記在測試寶箱表（不進存檔；開箱只顯示內容，見 wb_chest_open）
        for i in 1 .. least(w.chest, 5) loop
            insert into public.wb_tchest (user_id, src, ref) values (uid, 'wb', p_ev::text || ':' || i) on conflict do nothing;
        end loop;
    end if;
    res := res || jsonb_build_object('cmail', cm, 'mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end);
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
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900));
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and (x.ended_at > now() - interval '7 days' or r.chest > 0)), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'), 'chest', public._wb_chest_view(uid, p.role, env0));
end $$;

commit;
