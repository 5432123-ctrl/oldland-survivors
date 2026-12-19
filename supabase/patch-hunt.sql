-- OLDLAND Survivors 資料庫更新：自動狩獵・冒險者月卡（T-K01）。由 tools/gen-patch-hunt.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行（可重複執行）。不改任何存檔、信件、帳號資料。
-- 內容：hunt_acct／hunt_day／hunt_runs／mcard_log 資料表、game_config 'hunt'（正式站 off、Beta 只開放測試帳號、每日免費 3600 秒、月卡 30 天／每日 200 鑽石）、
--   hunt_state／hunt_run_start／hunt_report／mcard_use／mcard_daily、GM 的 gm_hunt_get／gm_hunt_set／gm_hunt_cfg、
--   月卡道具登記（loot／loot_beta 的 stack.mcard＋items.mcard：受管制、沒有賣價）、存檔拿不掉月卡（_bl_keep）、
--   月卡只能寄給單一測試帳號直到正式站開放（gm_mail_send）、月卡每日鑽石納入鑽石對帳（_asset_check）、功能暫停清單多一項 hunt（gm_ops_get）。
-- 內測服玩家不受影響：hunt.on.prod = off。沒有任何收費功能。
-- 回退：supabase/patch-hunt-rollback.sql。
begin;
select set_config('ol.reason', 'T-K01 自動狩獵與冒險者月卡：Beta', true);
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
        union all -- 鑽石比「郵件領到的＋月卡每日鑽石」還多（鑽石只有這兩個來源）
        select s.user_id, 'dia_mismatch', 3, '', jsonb_build_object('dia', s.data -> 'dia', 'mailed', coalesce(md.d, 0), 'mcard', coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0)) from public.saves s
            left join (select ml.user_id, sum((me.x ->> 'n')::numeric) as d from public.mails ml cross join lateral jsonb_array_elements(ml.items) me(x) where ml.claimed_at is not null and me.x ->> 'k' = 'dia' group by 1) md on md.user_id = s.user_id
            where jsonb_typeof(s.data -> 'dia') = 'number' and (s.data ->> 'dia')::numeric > coalesce(md.d, 0) + coalesce((select sum(l.n) from public.mcard_log l where l.user_id = s.user_id and l.ev = 'daily'), 0)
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
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7'] loop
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
    foreach k in array array['shard', 'bstone', 'mcard', 'mcard7'] loop
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n0 from public._inv(p_old) t(x) where t.x ->> 'k' = k;
        continue when n0 = 0;
        select coalesce(sum(greatest(case when jsonb_typeof(t.x -> 'n') = 'number' then floor((t.x ->> 'n')::numeric)::integer else 1 end, 1)), 0) into n1 from public._inv(p_new) t(x) where t.x ->> 'k' = k;
        continue when n1 >= n0;
        insert into public.mails (user_id, to_name, sender, title, body, items)
        values (p_uid, p_new ->> 'name', case when k in ('mcard', 'mcard7') then '奧蘭德營運團隊' else '鐵匠葛倫' end, case when k in ('mcard', 'mcard7') then '代為保管的冒險者月卡' else '代為保管的強化材料' end,
                case when k in ('mcard', 'mcard7') then '背包放不下的冒險者月卡先替你保管在這裡，記得領取。' else '背包放不下的強化材料先替你保管在這裡，記得領取。' end, jsonb_build_array(jsonb_build_object('k', k, 'n', n0 - n1)));
    end loop;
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

create or replace function public.gm_ops_get() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('now', now(), 'ops', (select gc.v from public.game_config gc where gc.k = 'ops'),
        'feats', '["dungeon","raid","market","enhance","shop","mail","soul","wh","job","voice","chat","hunt"]'::jsonb, -- v1.18.2：可以個別暫停的功能（順序＝畫面上的順序）
        'maint', jsonb_build_object('prod', public._maint_row('prod'), 'beta', public._maint_row('beta')), -- v1.18.2：進行中或下一次的停機維護
        'rs_prod', coalesce((select (gc.v ->> 'prod')::boolean from public.game_config gc where gc.k = 'restart'), false),
        'rules', jsonb_build_object('assets', (select jsonb_build_object('lucky', gc.v -> 'lucky', 'q3_hi', gc.v -> 'q3_hi', 'q4_hi', gc.v -> 'q4_hi', 'gold_hi', gc.v -> 'gold_hi', 'keep_days', gc.v -> 'keep_days', 'rule_ver', coalesce(gc.v -> 'rule_ver', '1'::jsonb)) from public.game_config gc where gc.k = 'assets'),
            'stall', (select jsonb_build_object('hi_min', gc.v -> 'hi_min', 'hi_x', gc.v -> 'hi_x') from public.game_config gc where gc.k = 'stall')),
        'dgs', coalesce((select jsonb_agg(x.k order by x.k) from jsonb_object_keys(coalesce((select gc.v -> 'dg' from public.game_config gc where gc.k = 'loot'), '{}'::jsonb)) x(k)), '[]'::jsonb),
        'runs', (select jsonb_build_object('open', count(*), 'live', count(*) filter (where r.started_at > now() - interval '2 hours')) from public.runs r where r.settled_at is null),
        'events', coalesce((select jsonb_agg(to_jsonb(z) order by z.id desc) from (select e.id, e.at, e.site, e.kind, e.sev, e.title, e.detail, e.nstate, coalesce(p.name, e.actor_kind) as by
            from public.ops_events e left join public.profiles p on p.id = e.actor where e.kind in ('emergency', 'resume', 'pause', 'maint') order by e.id desc limit 20) z), '[]'::jsonb));
end $$;

-- @hunt-begin
-- ───────────────────────── 自動狩獵・冒險者月卡（2026-12-19，Beta） ─────────────────────────
-- 自動狩獵是「一般單人副本的另一種操作方式」：戰鬥、掉落、結算、經驗全部走原本的 run_start／run_drop／run_settle，沒有另一套規則。
-- 伺服器管的只有「能不能用自動狩獵開新的一場」與「用了多久」：
--   每個帳號每個台灣日期有 free_s 秒的免費時間（所有職業共用、不累積到隔天）；月卡有效期間不限時、也不扣免費時間。
--   自動狩獵的場次用 hunt_run_start 開場（包住 run_start／tf_run_start）：沒有額度就不開場；額度在場次進行中用完，照常打完、照常結算，只是不能再開下一場。
--   用掉的時間在結算後由用戶端回報（hunt_report：AI 實際操作的秒數，玩家接管的時間不算），伺服器只採用「不超過這一場實際經過時間」的值；
--   沒有回報的場次（重新整理、斷線、換裝置、關掉分頁）之後整場經過時間都算——所以不回報不會比較省。
--   還沒結清的場次，經過的時間先算進「已用」（_hunt_view），不能靠同時開好幾場或拖著不結算多用。
--   計時都搭在出征與結算當下的請求上，戰鬥中沒有任何請求。
-- 戰鬥在用戶端執行（和手動遊玩同一份信任邊界）：伺服器保證的是額度、月卡期限、每日鑽石與紀錄，不宣稱能分辨「這一場是不是 AI 在操作」。
-- 設定 game_config 'hunt'：
--   on    開放對象，依站別 {"prod": "off"|"tester"|"all", "beta": …}；沒有設定＝關閉
--   unl   這一站「所有人不限時」的對象（封測期間的營運開關，同樣 off／tester／all）
--   free_s 每日免費秒數　dg 可選：只開放清單裡的副本（沒有＝全部單人副本；團本不走 run_start，本來就不能用）
--   card  { days: 一張月卡的天數, dia: 每日登入鑽石, d7: 封測用七日月卡（mcard7）的天數 }
-- 冒險者月卡是背包裡的道具（mcard）：只由信件發放（GM 信件；之後官網付款成功也是寄信），不能賣、不能擺攤，存檔上少了會被補回（_bl_keep）。
--   使用（mcard_use）才開始計算期限；已經有效時再用一張＝延長；每日鑽石（mcard_daily）一個帳號一個台灣日期只有一次，不因為多張月卡或多個站別疊加，當天沒登入不補發。
-- Beta 與內測服共用資料庫與存檔：額度、月卡期限各站分開記（env）；每日鑽石直接進存檔（和正式流程完全相同），所以月卡只能由 GM 寄給單一測試帳號或 GM（gm_mail_send）。
create table if not exists public.hunt_acct (
    user_id    uuid not null references auth.users (id) on delete cascade,
    env        text not null default 'prod',
    card_until timestamptz,
    card_n     integer not null default 0,
    updated_at timestamptz not null default now(),
    primary key (user_id, env)
);
create table if not exists public.hunt_day (
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null default 'prod',
    day     date not null,
    used_s  integer not null default 0, -- 扣免費時間的秒數
    card_s  integer not null default 0, -- 月卡／不限時期間的秒數（只做統計）
    runs    integer not null default 0,
    primary key (user_id, env, day)
);
create table if not exists public.hunt_runs (
    run       uuid primary key,
    user_id   uuid not null references auth.users (id) on delete cascade,
    env       text not null default 'prod',
    day       date not null,          -- 開場時的台灣日期：這一場的時間算在這一天
    free      boolean not null,       -- 開場時用的是免費時間（false＝月卡或不限時）
    at        timestamptz not null default now(),
    secs      integer,
    closed_at timestamptz
);
create index if not exists hunt_runs_open on public.hunt_runs (user_id) where closed_at is null;
create table if not exists public.mcard_log (
    id      bigint generated always as identity primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    env     text not null default 'prod',
    ev      text not null,            -- use 使用月卡｜daily 每日鑽石｜gm GM 調整
    day     date not null,
    n       integer not null default 0,
    at      timestamptz not null default now(),
    detail  jsonb
);
create unique index if not exists mcard_daily_once on public.mcard_log (user_id, day) where ev = 'daily';
create index if not exists mcard_log_user on public.mcard_log (user_id, at);
alter table public.hunt_acct enable row level security;
alter table public.hunt_day enable row level security;
alter table public.hunt_runs enable row level security;
alter table public.mcard_log enable row level security;
revoke all on public.hunt_acct, public.hunt_day, public.hunt_runs, public.mcard_log from anon, authenticated;
insert into public.game_config (k, v) values ('hunt', '{"on":{"prod":"off","beta":"tester"},"unl":{"prod":"off","beta":"off"},"free_s":3600,"card":{"days":30,"dia":200,"d7":7}}'::jsonb)
    on conflict (k) do nothing;

create or replace function public._hunt_cfg() returns jsonb
language sql stable security definer set search_path = '' as $$
    select coalesce((select g.v from public.game_config g where g.k = 'hunt'), '{}'::jsonb)
$$;
-- 這個請求算哪一站：只有測試帳號／GM 的 beta 標頭算 Beta，其他一律正式站
create or replace function public._hunt_env(p_role text) returns text
language sql stable security definer set search_path = '' as $$
    select case when public._client() ->> 'ch' = 'beta' and p_role in ('tester', 'gm') then 'beta' else 'prod' end
$$;
-- 設定裡 p_k（on／unl）在這一站對這個角色是否成立；沒有設定＝不成立
create or replace function public._hunt_mode(p_c jsonb, p_k text, p_role text, p_env text) returns boolean
language sql immutable set search_path = '' as $$
    select coalesce(case p_c -> p_k ->> p_env when 'all' then true when 'tester' then p_role in ('tester', 'gm') else false end, false)
$$;
-- 一場還沒結清的自動狩獵到現在算幾秒（場次已被取代或已結算＝算到那個時間；最多 2 小時；場次紀錄已清除＝0）
create or replace function public._hunt_el(p_at timestamptz, p_run uuid) returns integer
language sql stable security definer set search_path = '' as $$
    select coalesce((select least(greatest(floor(extract(epoch from coalesce(r.sup, r.settled_at, now()) - p_at))::integer, 0), 7200) from public.runs r where r.id = p_run), 0)
$$;
-- 結清一場：記下秒數並算進那一天
create or replace function public._hunt_charge(p_run uuid, p_secs integer) returns void
language plpgsql security definer set search_path = '' as $$
declare h public.hunt_runs;
begin
    update public.hunt_runs set secs = greatest(coalesce(p_secs, 0), 0), closed_at = now() where run = p_run and closed_at is null returning * into h;
    if not found then return; end if;
    insert into public.hunt_day (user_id, env, day, used_s, card_s, runs)
        values (h.user_id, h.env, h.day, case when h.free then h.secs else 0 end, case when h.free then 0 else h.secs end, 1)
        on conflict (user_id, env, day) do update set used_s = public.hunt_day.used_s + excluded.used_s, card_s = public.hunt_day.card_s + excluded.card_s, runs = public.hunt_day.runs + 1;
    perform public._econ(h.user_id, jsonb_build_object('hunt_s|' || case when h.free then 'free' else 'card' end, h.secs, 'hunt_run|' || case when h.free then 'free' else 'card' end, 1));
end $$;
-- 把已經結束（結算、被新場次取代、超過 2 小時）卻沒有回報的場次結清：整場經過時間都算
create or replace function public._hunt_close(p_uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare h record;
begin
    for h in select hr.run, hr.at, (r.id is null) as gone, r.settled_at, r.sup from public.hunt_runs hr left join public.runs r on r.id = hr.run
             where hr.user_id = p_uid and hr.closed_at is null order by hr.at for update of hr loop
        continue when not h.gone and h.settled_at is null and h.sup is null and h.at > now() - interval '2 hours';
        perform public._hunt_charge(h.run, public._hunt_el(h.at, h.run));
    end loop;
end $$;
-- 用戶端顯示與判斷用：{ on, env, free_s, used_s, left_s, reset（下次重置，毫秒）, now, unl, card: { on, until, days, dia }, daily: { n, got }, runs }
create or replace function public._hunt_view(p_uid uuid, p_role text, p_env text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
    c    jsonb := public._hunt_cfg();
    td   date := (now() at time zone 'Asia/Taipei')::date;
    fs   integer := greatest(coalesce((c ->> 'free_s')::integer, 0), 0);
    used integer;
    a    public.hunt_acct;
    d    public.hunt_day;
begin
    select * into a from public.hunt_acct where user_id = p_uid and env = p_env;
    select * into d from public.hunt_day where user_id = p_uid and env = p_env and hunt_day.day = td;
    used := coalesce(d.used_s, 0) + coalesce((select sum(public._hunt_el(hr.at, hr.run)) from public.hunt_runs hr
        where hr.user_id = p_uid and hr.env = p_env and hr.closed_at is null and hr.free and hr.day = td), 0)::integer;
    return jsonb_build_object('on', public._hunt_mode(c, 'on', p_role, p_env), 'env', p_env, 'free_s', fs, 'used_s', least(used, fs), 'left_s', greatest(fs - used, 0),
        'reset', floor(extract(epoch from ((td + 1)::timestamp at time zone 'Asia/Taipei')) * 1000), 'now', floor(extract(epoch from now()) * 1000),
        'unl', public._hunt_mode(c, 'unl', p_role, p_env), 'runs', coalesce(d.runs, 0),
        'card', jsonb_build_object('on', coalesce(a.card_until > now(), false), 'until', case when a.card_until is not null then floor(extract(epoch from a.card_until) * 1000) end,
            'days', coalesce((c -> 'card' ->> 'days')::integer, 30), 'dia', coalesce((c -> 'card' ->> 'dia')::integer, 0)),
        'daily', jsonb_build_object('n', coalesce((c -> 'card' ->> 'dia')::integer, 0),
            'got', exists (select 1 from public.mcard_log l where l.user_id = p_uid and l.ev = 'daily' and l.day = td)));
end $$;

-- 目前的額度與月卡狀態（登入進城、打開討伐委託時問一次）。順便結清沒有回報的場次
create or replace function public.hunt_state() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('on', false); end if;
    perform public._hunt_close(uid);
    return public._hunt_view(uid, p.role, public._hunt_env(p.role));
end $$;

-- 用自動狩獵開一場。p_form／p_rev／p_key：帶魂魄出征時和 tf_run_start 相同；不帶魂魄時都給 null。
-- 回傳 run_start／tf_run_start 的結果再加上 hunt（最新狀態）；
--   不能開場：{ ok: false, reason: hunt_off | hunt_dg | quota（附 hunt）| run_start／tf_run_start 自己的原因（banned、restart、rslock、ops、dungeon、locked、cls、busy、stale、noscroll…） }
create or replace function public.hunt_run_start(p_dungeon text, p_diff integer, p_cls text, p_form text default null, p_rev integer default null, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._hunt_cfg();
    en  text;
    v   jsonb;
    rs  jsonb;
    rid uuid;
    fr  boolean;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid for update; -- 同一個帳號的開場排隊（額度判斷不會被同時送出的請求繞過）
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    en := public._hunt_env(p.role);
    if not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'hunt_off'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if jsonb_typeof(c -> 'dg') = 'array' and not (c -> 'dg') ? coalesce(p_dungeon, '') then return jsonb_build_object('ok', false, 'reason', 'hunt_dg'); end if;
    -- 只有這個帳號通關過的副本・難度才能自動狩獵（2026-12-19 創辦人指定；看伺服器的首次通關紀錄 run_firsts，不看用戶端）。手動出征不受影響
    if not exists (select 1 from public.run_firsts f where f.user_id = uid and f.dungeon = p_dungeon and f.diff = p_diff) then return jsonb_build_object('ok', false, 'reason', 'hunt_clear'); end if;
    v := public._hunt_view(uid, p.role, en);
    fr := not (coalesce((v -> 'card' ->> 'on')::boolean, false) or coalesce((v ->> 'unl')::boolean, false));
    if fr and coalesce((v ->> 'left_s')::integer, 0) <= 0 then return jsonb_build_object('ok', false, 'reason', 'quota', 'hunt', v); end if;
    rs := case when p_form is null then public.run_start(p_dungeon, p_diff, p_cls) else public.tf_run_start(p_dungeon, p_diff, p_cls, p_form, p_rev, p_key) end;
    if not coalesce((rs ->> 'ok')::boolean, false) then return rs || jsonb_build_object('hunt', v); end if; -- 開場被拒絕：到這裡還沒寫入任何東西
    rid := (rs ->> 'run')::uuid;
    perform public._hunt_close(uid); -- 之前沒回報的場次（剛被這一場取代）在這裡結清
    insert into public.hunt_runs (run, user_id, env, day, free) values (rid, uid, en, (now() at time zone 'Asia/Taipei')::date, fr) on conflict (run) do nothing;
    delete from public.hunt_runs where user_id = uid and at < now() - interval '14 days';
    return rs || jsonb_build_object('hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 結算後回報這一場 AI 實際操作了幾秒（玩家接管的時間不算）。只在場次已經結算或被取代之後接受；同一場只算一次。
-- 回傳 { ok: true, secs, hunt } 或 { ok: false, reason: norun | live, hunt }
create or replace function public.hunt_report(p_run uuid, p_secs integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    h   public.hunt_runs;
    en  text;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun'); end if;
    en := public._hunt_env(p.role);
    select * into h from public.hunt_runs where run = p_run and user_id = uid for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'norun', 'hunt', public._hunt_view(uid, p.role, en)); end if;
    if h.closed_at is null then
        if exists (select 1 from public.runs r where r.id = p_run and r.settled_at is null and r.sup is null) then
            return jsonb_build_object('ok', false, 'reason', 'live', 'hunt', public._hunt_view(uid, p.role, en));
        end if;
        perform public._hunt_charge(p_run, least(greatest(coalesce(p_secs, 0), 0), public._hunt_el(h.at, p_run)));
        select * into h from public.hunt_runs where run = p_run;
    end if;
    return jsonb_build_object('ok', true, 'secs', h.secs, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 使用背包裡的一張冒險者月卡：扣道具、啟用或延長期限，一個交易完成。p_rev：用戶端手上的存檔版本（先把待上傳的進度送出再呼叫）。
-- p_k：mcard（30 天）或 mcard7（封測用七日月卡）；兩種的效果相同（不限時自動狩獵＋每日鑽石），只有天數不同，期限接在一起算。
-- 回傳 { ok: true, rev, data, hunt } 或 { ok: false, reason: banned | restart | ops | off | stale（附 rev）| noitem }
drop function if exists public.mcard_use(integer);
create or replace function public.mcard_use(p_rev integer, p_k text default 'mcard') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid  uuid := auth.uid();
    p    public.profiles;
    c    jsonb := public._hunt_cfg();
    en   text;
    d    jsonb;
    rv   integer;
    res  jsonb;
    kk   text := case when p_k = 'mcard7' then 'mcard7' else 'mcard' end;
    days integer := greatest(coalesce(case when p_k = 'mcard7' then coalesce((c -> 'card' ->> 'd7')::integer, 7) else (c -> 'card' ->> 'days')::integer end, 0), 0);
    til  timestamptz;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    en := public._hunt_env(p.role);
    if days <= 0 or not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    res := public._bag_take(d, kk, 1);
    if (res ->> 'n')::integer < 1 then return jsonb_build_object('ok', false, 'reason', 'noitem'); end if;
    d := res -> 'd';
    insert into public.hunt_acct (user_id, env, card_until, card_n) values (uid, en, now() + make_interval(days => days), 1)
        on conflict (user_id, env) do update set card_until = greatest(coalesce(public.hunt_acct.card_until, now()), now()) + make_interval(days => days), card_n = public.hunt_acct.card_n + 1, updated_at = now()
        returning card_until into til;
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.mcard_log (user_id, env, ev, day, n, detail) values (uid, en, 'use', (now() at time zone 'Asia/Taipei')::date, days, jsonb_build_object('until', til, 'k', kk));
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mcard_use', uid, jsonb_build_object('env', en, 'k', kk, 'days', days, 'until', til));
    perform public._alog(uid, jsonb_build_array(jsonb_build_object('k', kk, 'ev', 'use', 'ref', jsonb_build_object('until', til))));
    perform public._econ(uid, jsonb_build_object('mcard_use', 1));
    return jsonb_build_object('ok', true, 'rev', rv + 1, 'data', d, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- 月卡的每日登入鑽石：月卡有效、今天（台灣日期）還沒領過才發；一個帳號一天一次（唯一索引擋重複與同時送出）。
-- 回傳 { ok: true, n, rev, data, hunt } 或 { ok: false, reason: banned | restart | ops | off | nocard | done | stale（附 rev） }
create or replace function public.mcard_daily(p_rev integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    uid uuid := auth.uid();
    p   public.profiles;
    c   jsonb := public._hunt_cfg();
    en  text;
    d   jsonb;
    rv  integer;
    n   integer := greatest(coalesce((c -> 'card' ->> 'dia')::integer, 0), 0);
    td  date := (now() at time zone 'Asia/Taipei')::date;
    got integer;
begin
    if uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('hunt', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    en := public._hunt_env(p.role);
    if n <= 0 or not public._hunt_mode(c, 'on', p.role, en) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    if not exists (select 1 from public.hunt_acct a where a.user_id = uid and a.env = en and a.card_until > now()) then return jsonb_build_object('ok', false, 'reason', 'nocard'); end if;
    select data, rev into d, rv from public.saves where user_id = uid for update;
    if not found or rv <> p_rev then return jsonb_build_object('ok', false, 'reason', 'stale', 'rev', rv); end if;
    insert into public.mcard_log (user_id, env, ev, day, n) values (uid, en, 'daily', td, n) on conflict do nothing;
    get diagnostics got = row_count;
    if got = 0 then return jsonb_build_object('ok', false, 'reason', 'done'); end if;
    d := jsonb_set(d, '{dia}', to_jsonb(coalesce(case when jsonb_typeof(d -> 'dia') = 'number' then floor((d ->> 'dia')::numeric) end, 0) + n));
    update public.saves set data = d, rev = rv + 1, updated_at = now() where user_id = uid;
    insert into public.audit_log (actor, action, target, detail) values (uid, 'mcard_daily', uid, jsonb_build_object('env', en, 'n', n, 'day', td));
    perform public._econ(uid, jsonb_build_object('dia_in:mcard', n));
    return jsonb_build_object('ok', true, 'n', n, 'rev', rv + 1, 'data', d, 'hunt', public._hunt_view(uid, p.role, en));
end $$;

-- GM：查看設定與某個帳號的額度／月卡紀錄（唯讀）
create or replace function public.gm_hunt_get(p_user uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    return jsonb_build_object('cfg', public._hunt_cfg(), 'now', now(),
        'acct', coalesce((select jsonb_agg(to_jsonb(a) order by a.env) from public.hunt_acct a where a.user_id = p_user), '[]'::jsonb),
        'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day desc, d.env) from (select * from public.hunt_day x where x.user_id = p_user order by x.day desc limit 14) d), '[]'::jsonb),
        'log', coalesce((select jsonb_agg(to_jsonb(l) order by l.at desc) from (select * from public.mcard_log x where x.user_id = p_user order by x.at desc limit 40) l), '[]'::jsonb),
        'role', (select pr.role from public.profiles pr where pr.id = p_user));
end $$;
-- GM：調整某個帳號在某一站的月卡期限或今天已用的免費時間（測試與客服用；每次都寫稽核紀錄）。
--   p_patch：card_days 數字（0＝立刻到期；其他＝從現在起算幾天，可以有小數，例如 0.001 測試到期）、used_s 今天已用秒數、
--            daily_clear true＝清掉今天的每日鑽石紀錄（會讓今天可以再領一次，所以只能用在測試帳號或 GM 身上）
create or replace function public.gm_hunt_set(p_user uuid, p_env text, p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    td  date := (now() at time zone 'Asia/Taipei')::date;
    rl  text;
    cd  numeric;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_env not in ('prod', 'beta') or p_patch is null or jsonb_typeof(p_patch) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select pr.role into rl from public.profiles pr where pr.id = p_user;
    if not found then return jsonb_build_object('ok', false, 'reason', 'nouser'); end if;
    if p_patch ? 'card_days' then
        if jsonb_typeof(p_patch -> 'card_days') <> 'number' or (p_patch ->> 'card_days')::numeric not between 0 and 3660 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', 'card_days'); end if;
        cd := (p_patch ->> 'card_days')::numeric;
        insert into public.hunt_acct (user_id, env, card_until) values (p_user, p_env, now() + make_interval(secs => (cd * 86400)::double precision))
            on conflict (user_id, env) do update set card_until = excluded.card_until, updated_at = now();
    end if;
    if p_patch ? 'used_s' then
        if jsonb_typeof(p_patch -> 'used_s') <> 'number' or (p_patch ->> 'used_s')::numeric not between 0 and 86400 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', 'used_s'); end if;
        insert into public.hunt_day (user_id, env, day, used_s) values (p_user, p_env, td, floor((p_patch ->> 'used_s')::numeric)::integer)
            on conflict (user_id, env, day) do update set used_s = excluded.used_s;
    end if;
    if coalesce((p_patch ->> 'daily_clear')::boolean, false) then
        if rl not in ('tester', 'gm') then return jsonb_build_object('ok', false, 'reason', 'tester_only'); end if;
        delete from public.mcard_log l where l.user_id = p_user and l.ev = 'daily' and l.day = td;
    end if;
    insert into public.mcard_log (user_id, env, ev, day, detail) values (p_user, p_env, 'gm', td, p_patch || jsonb_build_object('reason', btrim(p_reason)));
    insert into public.audit_log (actor, action, target, detail) values (auth.uid(), 'gm_hunt_set', p_user, jsonb_build_object('env', p_env, 'patch', p_patch, 'reason', btrim(p_reason)));
    return jsonb_build_object('ok', true, 'acct', (select to_jsonb(a) from public.hunt_acct a where a.user_id = p_user and a.env = p_env));
end $$;
-- GM：營運開關（開放對象 on、全員不限時 unl、每日免費秒數 free_s）。月卡天數與鑽石數是定價的一部分，不放在這裡。
--   p_patch 例：{"on":{"beta":"tester","prod":"off"}}、{"unl":{"prod":"all"}}、{"free_s":3600}
create or replace function public.gm_hunt_cfg(p_patch jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    o jsonb;
    n jsonb;
    kk text;
    ss text;
begin
    if not public.is_gm() then raise exception 'gm only' using errcode = '42501'; end if;
    if p_patch is null or jsonb_typeof(p_patch) <> 'object' or (select count(*) from jsonb_object_keys(p_patch)) = 0 then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    if char_length(btrim(coalesce(p_reason, ''))) not between 5 and 500 then return jsonb_build_object('ok', false, 'reason', 'reason'); end if;
    select gc.v into o from public.game_config gc where gc.k = 'hunt' for update;
    if not found then return jsonb_build_object('ok', false, 'reason', 'bad'); end if;
    n := o;
    for kk in select jsonb_object_keys(p_patch) loop
        if kk in ('on', 'unl') then
            if jsonb_typeof(p_patch -> kk) <> 'object' then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            for ss in select jsonb_object_keys(p_patch -> kk) loop
                if ss not in ('prod', 'beta') or coalesce(p_patch -> kk ->> ss, '') not in ('off', 'tester', 'all') then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            end loop;
            n := jsonb_set(n, array[kk], coalesce(n -> kk, '{}'::jsonb) || (p_patch -> kk));
        elsif kk = 'free_s' then
            if jsonb_typeof(p_patch -> kk) <> 'number' or (p_patch ->> kk)::numeric not between 0 and 86400 then return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk); end if;
            n := jsonb_set(n, array[kk], to_jsonb(floor((p_patch ->> kk)::numeric)::integer));
        else return jsonb_build_object('ok', false, 'reason', 'field', 'k', kk);
        end if;
    end loop;
    perform set_config('ol.reason', btrim(p_reason), true); perform set_config('ol.actor', 'gm', true);
    update public.game_config set v = n, updated_at = now() where k = 'hunt';
    return jsonb_build_object('ok', true, 'before', o, 'after', n);
end $$;

revoke all on function public._hunt_cfg(), public._hunt_env(text), public._hunt_mode(jsonb, text, text, text), public._hunt_el(timestamptz, uuid), public._hunt_charge(uuid, integer), public._hunt_close(uuid),
    public._hunt_view(uuid, text, text), public.hunt_state(), public.hunt_run_start(text, integer, text, text, integer, text), public.hunt_report(uuid, integer), public.mcard_use(integer, text), public.mcard_daily(integer),
    public.gm_hunt_get(uuid), public.gm_hunt_set(uuid, text, jsonb, text), public.gm_hunt_cfg(jsonb, text) from public, anon, authenticated;
grant execute on function public.hunt_state(), public.hunt_run_start(text, integer, text, text, integer, text), public.hunt_report(uuid, integer), public.mcard_use(integer, text), public.mcard_daily(integer),
    public.gm_hunt_get(uuid), public.gm_hunt_set(uuid, text, jsonb, text), public.gm_hunt_cfg(jsonb, text) to authenticated;
-- @hunt-end

update public.game_config set v = jsonb_set(jsonb_set(v, '{stack,mcard}', '99'::jsonb), '{items,mcard}', '{"q":3}'::jsonb) where k in ('loot', 'loot_beta') and v ? 'items' and v ? 'stack';
update public.game_config set v = jsonb_set(jsonb_set(v, '{stack,mcard7}', '99'::jsonb), '{items,mcard7}', '{"q":2}'::jsonb) where k in ('loot', 'loot_beta') and v ? 'items' and v ? 'stack';
-- 封測用七日月卡的天數（設定已經存在的資料庫補上；已經有就不動）
update public.game_config set v = jsonb_set(v, '{card,d7}', '7'::jsonb) where k = 'hunt' and v ? 'card' and not (v -> 'card') ? 'd7';
-- 還原（patch-hunt-rollback.sql）會把兩站都關掉；再套用時把 Beta 恢復成只開放測試帳號（正式站的開關不動）
update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"'::jsonb) where k = 'hunt' and coalesce(v -> 'on' ->> 'beta', 'off') = 'off';
select v as hunt from public.game_config where k = 'hunt';
commit;
