-- OLDLAND Survivors 資料庫更新：血月古龍全面重整（專屬掉落、專屬裝備、戰鬥紀錄）。由 tools/gen-patch-wbx.mjs 產生，請勿手動修改。
-- 在 OLDLAND 專用的 Supabase 專案執行（絕不是自由人主站）。可以重複執行。
-- 套用後：正式站專屬掉落關閉（ex.on.prod = off，世界 BOSS 的結算與領獎照舊）、Beta 只開放測試玩家／GM。

begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '血月古龍全面重整：專屬掉落', true);

-- @wbx-begin ───────────────────────── 血月古龍專屬掉落（2027-01，世界 BOSS 全面重整） ─────────────────────────
--   討伐成功時，每位有效貢獻（tier ≥ 1）的玩家在原有獎勵（現場掉寶、材料、狩獵寶箱）之外另外抽一次：古龍武器箱 0.5%、古龍防具箱 1%、古龍寵物 1%、沒有 97.5%（'wb'.ex.p）。
--   抽取在結算（_wb_settle → wb_rewards.ex），入帳在領獎（wb_claim）：箱子放進背包、寵物記在 pets；已經有寵物＝換成一個防具箱。
--   箱子是受管制的道具（同狩獵寶箱）：沒有賣價、不能擺攤與交易、少了會補回。開箱 wbx_open：武器箱自選（四把各對應一個一轉職業，二轉通用）、防具箱五個部位機率相同。
--   專屬裝備（dr_）不在強化表（enh_items）＝一般強化、祝福強化都會被伺服器拒絕；能力直接寫在裝備本身，存檔上不帶強化等級。
--   開關 'wb'.ex.on：{ prod, beta } = off｜tester｜all。off＝結算不抽、不能開箱。'wb'.ex.bp：只在 Beta 站用的測試機率（驗收用；沒有＝和正式相同）。
alter table public.wb_rewards add column if not exists ex text;
create table if not exists public.wbx_log ( -- 每一次開古龍寶箱：重送用、GM 查核用
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null, rid text not null, box text not null, res jsonb not null, rev integer,
    at      timestamptz not null default now(),
    unique (user_id, rid)
);
alter table public.wbx_log enable row level security;
revoke all on public.wbx_log from public, anon, authenticated;
update public.game_config set v = v || jsonb_build_object('ex', '{"on":{"prod":"off","beta":"tester"},"p":{"w":0.005,"a":0.01,"p":0.01},"pet":"wp_drake","box":{"wbwbox":["dr_sword","dr_staff","dr_bow","dr_blade"],"wbabox":["dr_head","dr_body","dr_hand","dr_legs","dr_foot"]}}'::jsonb)
    where k = 'wb' and not (v ? 'ex');
update public.game_config set v = v || '{"wp_drake":{"q":4,"mag":75}}'::jsonb where k = 'pets' and not (v ? 'wp_drake');
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v, '{items,wbwbox}', coalesce(v -> 'items' -> 'wbwbox', '{"q":4}'::jsonb)), '{stack,wbwbox}', coalesce(v -> 'stack' -> 'wbwbox', '99'::jsonb)),
        '{items,wbabox}', coalesce(v -> 'items' -> 'wbabox', '{"q":4}'::jsonb)), '{stack,wbabox}', coalesce(v -> 'stack' -> 'wbabox', '99'::jsonb))
    where k in ('loot', 'loot_beta') and jsonb_typeof(v -> 'items') = 'object' and jsonb_typeof(v -> 'stack') = 'object' and not (v -> 'items' ? 'wbwbox' and v -> 'items' ? 'wbabox' and v -> 'stack' ? 'wbwbox' and v -> 'stack' ? 'wbabox');

create or replace function public._wbx_mode(p_env text) returns text
language sql stable security definer set search_path = '' as $$
    select coalesce(case when jsonb_typeof(c -> 'on') = 'object' then c -> 'on' ->> p_env end, 'off') from (select public._wb_cfg() -> 'ex' as c) x
$$;
create or replace function public._wbx_ok(p_role text, p_env text) returns boolean
language sql stable security definer set search_path = '' as $$
    select m = 'all' or (m = 'tester' and p_role in ('tester', 'gm')) from (select public._wbx_mode(p_env) as m) x
$$;
-- 這一站實際使用的機率（Beta 站可以另外設定測試機率 bp）
create or replace function public._wbx_p(p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when p_env = 'beta' and jsonb_typeof(c -> 'bp') = 'object' then c -> 'bp' else coalesce(c -> 'p', '{}'::jsonb) end from (select public._wb_cfg() -> 'ex' as c) x
$$;
-- 掉落設定加上兩種箱子的堆疊上限（正式的 loot 設定還沒有它們的時候也能放進背包）
create or replace function public._wbx_lc(p_lc jsonb) returns jsonb
language sql immutable set search_path = '' as $$
    select coalesce(p_lc, '{}'::jsonb) || jsonb_build_object('stack', coalesce(p_lc -> 'stack', '{}'::jsonb)
        || jsonb_build_object('wbwbox', coalesce((p_lc -> 'stack' ->> 'wbwbox')::integer, 99), 'wbabox', coalesce((p_lc -> 'stack' ->> 'wbabox')::integer, 99)))
$$;
-- 給用戶端看的資訊：{ on（能不能開箱）, p（機率）, pet, box（兩種箱子各自的內容） }
create or replace function public._wbx_view(p_role text, p_env text) returns jsonb
language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('on', public._wbx_ok(p_role, p_env), 'p', public._wbx_p(p_env), 'pet', c -> 'pet', 'box', c -> 'box', 'test', p_env = 'beta' and jsonb_typeof(c -> 'bp') = 'object')
    from (select public._wb_cfg() -> 'ex' as c) x where jsonb_typeof(x.c) = 'object'
$$;
-- 結算時每位玩家抽一次：回傳 w｜a｜p｜null。開關關著、設定漏填＝不抽。三個機率各自限制在 0～1，加起來超過 1 時照順序取到滿為止
create or replace function public._wb_ex_roll(p_env text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare pr jsonb; r double precision := random(); w numeric; a numeric; pt numeric;
begin
    if public._wbx_mode(p_env) = 'off' then return null; end if;
    pr := public._wbx_p(p_env);
    if jsonb_typeof(pr) is distinct from 'object' then return null; end if;
    w := least(greatest(coalesce((pr ->> 'w')::numeric, 0), 0), 1); a := least(greatest(coalesce((pr ->> 'a')::numeric, 0), 0), 1); pt := least(greatest(coalesce((pr ->> 'p')::numeric, 0), 0), 1);
    if r < w then return 'w'; elsif r < w + a then return 'a'; elsif r < w + a + pt then return 'p'; end if;
    return null;
exception when others then return null; -- 設定寫錯＝不抽（不擋結算）
end $$;
-- 發一隻寵物（每個帳號每一站每種一隻）。回傳 true＝這次新得到；false＝已經有了，或 'pets' 裡沒有這隻的資料
create or replace function public._pet_grant(p_uid uuid, p_env text, p_k text, p_src text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare n integer;
begin
    if p_uid is null or p_env not in ('prod', 'beta') or not coalesce((select g.v ? p_k from public.game_config g where g.k = 'pets'), false) then return false; end if;
    insert into public.pets (user_id, env, k, src) values (p_uid, p_env, p_k, p_src) on conflict do nothing;
    get diagnostics n = row_count;
    return n > 0;
end $$;

-- 玩家：開一個古龍武器箱／防具箱。p_box：wbwbox｜wbabox；p_pick：武器箱要選的武器代碼（防具箱不用給：伺服器隨機）。
--   p_rev：手上的存檔版本；p_rid：用戶端產生的這次開箱編號，重送同一個編號拿到同一份結果（防具箱不會因為重送而重抽）。
--   回傳 { ok, k（得到的裝備）, q, left, rev, data, bc } 或 { ok:false, reason: banned｜restart｜ops｜off｜bad｜battle｜stale（附 rev）｜noitem｜full }
create or replace function public.wbx_open(p_rev integer, p_rid text, p_box text, p_pick text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); lc jsonb; d jsonb; rv integer; lg public.wbx_log;
    pool jsonb; it text; tk jsonb; put jsonb; mi jsonb := '[]'::jsonb; u jsonb; res jsonb; lft integer; bc bigint; n integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if public._ops_stop('wb') then return jsonb_build_object('ok', false, 'reason', 'ops', 'stop', true); end if;
    if not public._wbx_ok(p.role, env0) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if coalesce(p_rid, '') !~ '^[A-Za-z0-9_-]{8,40}$' or coalesce(p_box, '') not in ('wbwbox', 'wbabox') then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into lg from public.wbx_log where user_id = uid and rid = p_rid;
    if found then return lg.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv, 'data', d); end if;
    if exists (select 1 from public.wb_joins j join public.wb_events e on e.id = j.ev where j.user_id = uid and e.env = env0 and e.state in ('open', 'run')) then
        return jsonb_build_object('ok', false, 'reason', 'battle');
    end if;
    lc := public._wbx_lc(public._cfg());
    pool := public._wb_cfg() -> 'ex' -> 'box' -> p_box; n := case when jsonb_typeof(pool) = 'array' then jsonb_array_length(pool) else 0 end;
    -- 箱子的內容要全部都是掉落設定認得的裝備（還沒套用新的掉落設定＝不開，箱子留著）
    if n < 1 or exists (select 1 from jsonb_array_elements_text(pool) t(k) where coalesce(lc -> 'items' -> t.k ->> 'q', '') = '') then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if p_box = 'wbwbox' then
        if p_pick is null or not (pool ? p_pick) then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
        it := p_pick;
    else
        it := pool ->> least(floor(random() * n)::integer, n - 1);
    end if;
    if rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    tk := public._bag_take(d, p_box, 1);
    if coalesce((tk ->> 'n')::integer, 0) < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem', 'rev', rv); end if;
    d := tk -> 'd';
    put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi'; u := put -> 'us' -> 0;
    if jsonb_array_length(mi) > 0 then return jsonb_build_object('ok', false, 'reason', 'full', 'need', 1, 'rev', rv); end if; -- 放不下：整個不開（箱子留在背包、防具箱下次重新抽）
    lft := public._bl_bag(d, p_box);
    d := d || jsonb_build_object('bagNew', true);
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid; rv := rv + 1;
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'use', 'k', p_box, 'ref', jsonb_build_object('rid', p_rid))));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', u, 'ref', jsonb_build_object('wbx', p_rid, 'box', p_box))));
    perform public._econ(uid, jsonb_build_object(p_box || '_open', 1, 'gear:q' || coalesce((lc -> 'items' -> it ->> 'q')::integer, 0) || ':0|wbx', 1, 'wbx:' || it, 1));
    bc := public._bc_add(uid, 'drop', 'wbx:' || uid || ':' || p_rid, jsonb_build_object('k', it, 'q', (lc -> 'items' -> it ->> 'q')::integer, 'src', 'wbx'));
    res := jsonb_build_object('k', it, 'q', (lc -> 'items' -> it ->> 'q')::integer, 'box', p_box, 'left', lft);
    insert into public.wbx_log (user_id, env, rid, box, res, rev) values (uid, env0, p_rid, p_box, res, rv);
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wbx_open', uid, jsonb_build_object('env', env0, 'rid', p_rid, 'box', p_box, 'k', it, 'pick', p_pick));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', d, 'bc', bc);
end $$;
revoke all on function public._wbx_mode(text), public._wbx_ok(text, text), public._wbx_p(text), public._wbx_lc(jsonb), public._wbx_view(text, text), public._wb_ex_roll(text),
    public._pet_grant(uuid, text, text, text), public.wbx_open(integer, text, text, text) from public, anon, authenticated;
grant execute on function public.wbx_open(integer, text, text, text) to authenticated;
-- @wbx-end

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
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest', 'wbwbox', 'wbabox', 'sscn', 'ssch'] loop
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
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7', 'wbchest', 'wbwbox', 'wbabox', 'sscn', 'ssch'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7', 'wbchest', 'wbwbox', 'wbabox') then '奧蘭德營運團隊' when k in ('sscn', 'ssch') then '招魂師莫迪恩' else '鐵匠葛倫' end,
                case when k in ('sscn', 'ssch') then '代為保管的招魂卷軸' when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' when k in ('wbwbox', 'wbabox') then '古龍寶箱（代為保管）' when k = 'wbchest' then '血月古龍狩獵寶箱（代為保管）' else '代為保管的強化材料' end,
                case when k in ('sscn', 'ssch') then '背包放不下的招魂卷軸先替你保管在這裡，記得領取。' when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' when k in ('wbwbox', 'wbabox') then '背包放不下的古龍寶箱先替你保管在這裡，記得領取。' when k = 'wbchest' then '背包放不下的血月古龍狩獵寶箱先替你保管在這裡。這封信沒有領取期限。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
end $$;

create or replace function public._season_scope() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    wipe text[] := array[
        -- 角色與資產
        'saves', 'save_backups', 'mails', 'stall_want_fills', 'stall_wants', 'stall_sales', 'stall_items', 'stalls', 'soul_bank', 'soul_tdia', 'tf_unlocks', 'awaken_state', 'awaken_log',
        'codex_slots', 'codex_marks', -- 典藏錄（T-CODEX）：登錄紀錄與階級跟著角色資產一起重置
        'dyes', 'title_owned', 'title_worn', 'title_pref', 'pets', 'pet_use', 'hunt_acct', 'hunt_day', 'hunt_runs', 'nbpack_credit', 'nbpack_log', 'quest_log', 'job_reach',
        'wb_tchest', 'wb_memo', 'xmas_acct', 'xmas_tree', 'xmas_boss_log', 'xmas_rank_state', 'xmas_rank_final', 'soul_pity', 'legend_events', 'recall_comps', 'recall_items', 'recall_cases',
        -- 場次、紀錄、排名
        'runs', 'run_firsts', 'clear_records', 'dg_sfirst', 'rank_board', 'rank_hist', 'rank_rec', 'rank_meta', 'job_rank', 'job_rank_meta',
        'raid_invites', 'raid_members', 'raid_rooms', 'raid_week', 'wb_joins', 'wb_rewards', 'wb_events', 'wbx_log', 'world_bc',
        'pvp_replays', 'pvp_battles', 'pvp_day', 'pvp_wk', 'pvp_ladder', 'pvp_week_rw', 'pvp_weeks',
        -- 社交關係與連線狀態
        'friends', 'friend_reqs', 'friend_rl', 'peek_rl', 'pvp_rl', 'play_seats', 'handoffs', 'voice_rooms',
        -- 由遊戲資料衍生的紀錄（留著會和新世代的資產對不上；分析用的完整內容在備份裡）
        'asset_log', 'asset_flags', 'save_anoms', 'bless_log', 'tf_log', 'soul_ops', 'soul_retire_log', 'title_log', 'mcard_log', 'xmas_log', 'wb_chest_log',
        'run_obs', 'play_day', 'econ_daily',
        'dia_log', -- 鑽石逐筆紀錄（P0-19）
        'gm_shown', -- GM 主動顯示角色的登記（沒有＝隱身）
        -- ── 正式開服優化：各開發線的新資料表各自加在自己的標記下面（每行結尾加逗號）
        --
        -- @wipe:asset（asset 開發線的新資料表加在這行下面）
        --
        -- @wipe:act（act 開發線的新資料表加在這行下面）
        'act_weeks', 'act_week', 'act_log',
        --
        -- @wipe:vwheel（vwheel 開發線的新資料表加在這行下面）
        'vw_ops',
        --
        -- @wipe:trade（trade 開發線的新資料表加在這行下面）
        'trades',
        --
        -- @wipe:raidsrv（raidsrv 開發線的新資料表加在這行下面）
        --
        -- @wipe:retain（retain 開發線的新資料表加在這行下面）
        'run_arc', 'res_log', 'res_day', 'res_sum', 'retain_log', -- 場次封存、逐人每日收支、每日依來源彙總、保留與容量紀錄（P0-19）
        --
        -- @wipe:cbtrw（cbtrw 開發線的新資料表加在這行下面）
        'cbt_rw', -- 封測獎勵的領取通知（P0-18）；「發過了沒有」記在保留的 cbt_roster，重置不會讓人再領一次
        'cbt_packs', -- 封測限定寵物禮包（二選一）
        --
        'econ_snap'];
    keep text[] := array[
        'profiles', 'role_grants', 'chat_bans', 'voice_bans', 'voice_ids', 'voice_reports', 'chat_keys', 'bug_reports', 'bug_shots', 'banned_words',
        'game_config', 'config_log', 'audit_log', 'mail_batches', 'restarts', 'ops_backups', 'ops_events', 'ops_keys', 'pvp_keys', 'wb_keys', 'raid_keys', 'enh_items',
        'terms_ok', -- 條款同意紀錄（T-TERMS）：重置不清，同一版不必再同意
        'seen_day', 'cbt_roster', 'cbt_rec']; -- cbt_rec：個人封測冒險紀錄的最終版（T-FIN），刪檔後玩家仍然看得到
    al text[];
begin
    select coalesce(array_agg(c.relname::text order by c.relname), '{}') into al from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p');
    return jsonb_build_object('wipe', to_jsonb(wipe), 'keep', to_jsonb(keep),
        'unknown', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(al) x where x <> all (wipe) and x <> all (keep) and x not like 'bak\_%'), -- bak_ 開頭＝歷次發布留下的備份表，一律保留
        'gone', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe || keep) x where x <> all (al)),
        'both', (select coalesce(jsonb_agg(x), '[]'::jsonb) from unnest(wipe) x where x = any (keep)));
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
        insert into public.wb_rewards (ev, user_id, tier, score, titles, gear, bag, stat, chest, top, ex) values (p_ev, j.user_id, tier, coalesce((r ->> 'sc')::numeric, 0), tt, rl -> 'gear', rl -> 'bag',
            jsonb_strip_nulls(jsonb_build_object('dmg', r -> 'dmg', 'res', r -> 'res', 'bz', r -> 'bz', 'kills', r -> 'kills', 'downs', r -> 'downs', 'act', r -> 'act',
                'rs', r -> 'rs', 'imm', r -> 'imm', 'er', r -> 'er', 'dth', r -> 'dth', 'deadT', r -> 'deadT', 'heal', r -> 'heal', 'cl', r -> 'cl')), ch, chs and j.slot = tops,
            case when res = 'win' then public._wb_ex_roll(e.env) end) on conflict do nothing; -- ex：古龍專屬掉落（原有獎勵之外另外抽一次，@wbx）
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
    -- 招魂卷軸（2026-12-24）：正式站的保底與招魂卷軸還沒對所有玩家開放（tf.pity.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('sscn', 'ssch'))
       and coalesce((select g.v -> 'pity' ->> 'prod' from public.game_config g where g.k = 'tf'), 'off') <> 'all'
       and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'soul scroll locked' using errcode = '22023';
    end if;
    -- 血月古龍狩獵寶箱（2026-12-21）：正式站還沒對所有玩家開放開箱（wb.chest.on.prod <> all）之前，只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' = 'wbchest')
       and public._wb_chest_mode('prod') <> 'all' and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'wbchest locked' using errcode = '22023';
    end if;
    -- 古龍武器箱／防具箱（2027-01）：正式站還沒開放（wb.ex.on.prod <> all）之前，同樣只能寄給單一測試帳號或 GM
    if exists (select 1 from jsonb_array_elements(its) t(x) where t.x ->> 'k' in ('wbwbox', 'wbabox'))
       and public._wbx_mode('prod') <> 'all' and (p_target <> 'one' or not exists (select 1 from public.profiles pp where pp.id = p_user and pp.role in ('tester', 'gm'))) then
        raise exception 'wbx locked' using errcode = '22023';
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

create or replace function public.pet_show_ok(p_q jsonb) returns jsonb
language sql stable security definer set search_path = '' as $$
    select case when auth.uid() is null or jsonb_typeof(p_q) is distinct from 'array' or jsonb_array_length(p_q) > 40 then '[]'::jsonb
        else coalesce((select jsonb_agg(coalesce(
                jsonb_typeof(x) = 'array' and length(x ->> 2) = 16 and length(x ->> 0) <= 20 and (x ->> 1) ~ '^[xcw]p_[a-z0-9_]{1,16}$'
                and x ->> 2 = public._pet_tok(public._soul_env(), x ->> 0, x ->> 1), false) order by i)
            from jsonb_array_elements(p_q) with ordinality t(x, i)), '[]'::jsonb) end
$$;

create or replace function public.wb_claim(p_ev uuid, p_rev integer, p_pots jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_variable
declare
    uid uuid := auth.uid(); p public.profiles; env0 text := public._raid_env(); e public.wb_events; w public.wb_rewards; lc jsonb := public._cfg();
    d jsonb; rv integer; put jsonb; mi jsonb := '[]'::jsonb; ml jsonb; it text; bx jsonb; q integer; bec jsonb := '{}'::jsonb; res jsonb; mc jsonb := '[]'::jsonb; cm bigint; i integer; bc bigint;
    xk text; xp text; xr jsonb; xm jsonb := '[]'::jsonb; xmail bigint; -- 古龍專屬掉落（@wbx）
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._ops_gate('claim', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if; -- 含單一操作權檢查
    if public._ops_stop('wb') then return jsonb_build_object('ok', false, 'reason', 'ops', 'stop', true); end if; -- P0-17：世界 BOSS 緊急停止中：獎勵保留，恢復後再領
    select data, rev into d, rv from public.saves where user_id = uid for update; -- 固定的上鎖順序：存檔 → 獎勵
    if not found then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', 0); end if;
    select * into e from public.wb_events where id = p_ev and env = env0 and state = 'done';
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    select * into w from public.wb_rewards where ev = p_ev and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'none'); end if;
    if w.claimed_at is not null then return w.res || jsonb_build_object('ok', true, 'dup', true, 'rev', rv); end if;
    if e.ended_at < now() - interval '7 days' and w.chest <= 0 then return jsonb_build_object('ok', false, 'reason', 'none'); end if; -- 有血月古龍狩獵寶箱的獎勵沒有領取期限
    res := jsonb_build_object('res', e.res, 'tier', w.tier, 'titles', w.titles, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'test', env0 = 'beta', 'stat', w.stat, 'chest', w.chest, 'top', w.top);
    if env0 = 'prod' and rv is distinct from p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    -- 古龍專屬掉落（@wbx）：w 武器箱｜a 防具箱｜p 寵物。寵物直接記在 pets（每一站各自一份）；已經有這隻寵物＝換成一個古龍防具箱。箱子在正式站放進背包，Beta 站只顯示（不進存檔）
    if w.ex is not null then
        xk := case w.ex when 'w' then 'wbwbox' when 'a' then 'wbabox' end;
        if w.ex = 'p' then
            xp := coalesce(public._wb_cfg() -> 'ex' ->> 'pet', '');
            if xp <> '' and public._pet_grant(uid, env0, xp, 'wb') then xr := jsonb_build_object('t', 'p', 'pet', xp);
            else xk := 'wbabox'; xr := jsonb_build_object('t', 'a', 'dup', xp); end if;
        else xr := jsonb_build_object('t', w.ex); end if;
        if xk is not null then xr := xr || jsonb_build_object('k', xk); end if;
        res := res || jsonb_build_object('ex', xr);
    end if;
    if env0 = 'prod' then
        if xk is not null then -- 放進背包（可堆疊）；放不下的另外寄一封沒有期限的信（和狩獵寶箱相同）
            put := public._loot_put(d, xk, 1, public._wbx_lc(lc), xm); d := put -> 'd'; xm := put -> 'mi';
            if jsonb_array_length(xm) > 0 then
                insert into public.mails (user_id, to_name, sender, title, body, items) values (uid, d ->> 'name', '奧蘭德營運團隊', '古龍寶箱（代為保管）',
                    '背包放不下的古龍寶箱先替你保管在這裡。這封信沒有領取期限；整理好背包後領取，回到村莊就能開啟。', xm) returning id into xmail;
            end if;
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', xk, 'n', 1, 'ref', jsonb_build_object('wb', p_ev, 'mail', xmail))));
            bec := bec || jsonb_build_object(xk || '_in|wb', 1); d := d || jsonb_build_object('bagNew', true);
        end if;
        if xr ->> 't' = 'p' then bec := bec || jsonb_build_object('pet:' || xp || '|wb', 1); end if;
        for it in select g #>> '{}' from jsonb_array_elements(w.gear) t(g) loop
            put := public._loot_put(d, it, 1, lc, mi); d := put -> 'd'; mi := put -> 'mi';
            q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
            perform public._alog(uid, jsonb_build_array(jsonb_build_object('ev', 'drop', 'k', it, 'u', coalesce(put -> 'us' -> 0, put -> 'mu' -> 0), 'ref', jsonb_build_object('wb', p_ev))));
            bec := bec || jsonb_build_object('gear:q' || q || ':0|wb', coalesce((bec ->> ('gear:q' || q || ':0|wb'))::numeric, 0) + 1);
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
    -- 世界廣播：這次領到的紫色以上裝備（第幾件＝唯一鍵的一部分，同名兩件也各一則）；編號回傳給用戶端去提示大廳
    for it, i in select t.g #>> '{}', t.o::integer from jsonb_array_elements(w.gear) with ordinality t(g, o) loop
        q := coalesce((lc -> 'items' -> it ->> 'q')::integer, 0);
        if q >= public._bc_q(4) then bc := coalesce(public._bc_add(uid, 'drop', 'wb:' || p_ev || ':' || uid || ':' || i, jsonb_build_object('k', it, 'q', q, 'src', 'wb')), bc); end if;
    end loop;
    res := res || jsonb_build_object('cmail', cm, 'mail', ml, 'pots', (select jj.pots from public.wb_joins jj where jj.ev = p_ev and jj.user_id = uid));
    update public.wb_rewards set claimed_at = now(), res = res where ev = p_ev and user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'wb_claim', uid, jsonb_build_object('ev', p_ev, 'env', env0, 'tier', w.tier, 'gear', w.gear, 'bag', w.bag, 'heart', w.heart, 'ex', xr));
    return res || jsonb_build_object('ok', true, 'rev', rv, 'data', case when env0 = 'prod' then d end, 'bc', bc);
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
    if not (md = 'all' or (md = 'tester' and p.role in ('tester', 'gm'))) then return jsonb_build_object('ok', true, 'on', false, 'chest', public._wb_chest_view(uid, p.role, env0), 'ex', public._wbx_view(p.role, env0)); end if;
    select * into e from public.wb_events where id = public._wb_cur(env0);
    if found then
        ev := jsonb_build_object('id', e.id, 't0', floor(extract(epoch from e.t0) * 1000), 'kind', e.kind, 'state', e.state, 'st', case when e.st_at > now() - interval '30 seconds' then e.st end,
            'n', (select count(*) from public.wb_joins j where j.ev = e.id), 'joined', exists (select 1 from public.wb_joins j where j.ev = e.id and j.user_id = uid),
            'gather', coalesce((e.cfg ->> 'gather')::integer, 300), 'intro', coalesce((e.cfg ->> 'intro')::integer, 25), 'late', coalesce((e.cfg ->> 'late')::integer, 600), 'limit', coalesce((e.cfg ->> 'limit')::integer, 900), 'boss', e.cfg ->> 'boss'); -- boss：xmas＝黑化聖誕老人（沒有＝血月古龍）
    end if;
    return jsonb_build_object('ok', true, 'on', true, 'now', floor(extract(epoch from clock_timestamp()) * 1000), 'next', floor(extract(epoch from public._wb_next(now(), env0)) * 1000),
        'pre', coalesce((c ->> 'pre')::integer, 3600), 'cap', coalesce((c ->> 'cap')::integer, 50), 'can', public._wb_need(uid), 'ev', ev,
        'claim', coalesce((select jsonb_agg(r.ev order by x.t0) from public.wb_rewards r join public.wb_events x on x.id = r.ev where r.user_id = uid and r.claimed_at is null and x.env = env0 and (x.ended_at > now() - interval '7 days' or r.chest > 0)), '[]'::jsonb),
        'tester', env0 = 'beta' and p.role in ('tester', 'gm'), 'chest', public._wb_chest_view(uid, p.role, env0), 'ex', public._wbx_view(p.role, env0));
end $$;

commit;
