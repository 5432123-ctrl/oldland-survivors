-- v2.0.0 自動開服（創辦人 2026-12-31 授權）：公開服資料庫自己的排程（pg_cron）在 2026-12-31 12:00 台灣時間結束維護，不依賴任何電腦或工作階段。
--   11:50 起每分鐘做一次健康檢查；12:00 全部通過才開。
--   不通過：保持維護、立刻送 Telegram，之後每分鐘重檢；12:10 還不通過就停止（st=halted），由創辦人決定。
--   只給 SQL Editor 與排程使用，玩家沒有任何權限。提前停止：select public._launch_stop();
create table if not exists public.launch_auto (
    id integer primary key check (id = 1), at timestamptz not null, until timestamptz not null, rid bigint not null, min_v integer not null, page text not null,
    api text not null, apikey text not null, relay text not null, st text not null default 'armed', req jsonb not null default '{}'::jsonb, chk jsonb, chk_at timestamptz, warned timestamptz, opened_at timestamptz
);
alter table public.launch_auto enable row level security;
revoke all on public.launch_auto from public, anon, authenticated;

-- 開服設定核對：cfg-z-check（40 項）與 cfg-z-numbers（32 項）原文，只取 n／item／ok
create or replace function public._launch_cfg() returns table(n integer, item text, ok boolean)
language sql stable security definer set search_path = '' as $lc$
    select q.n::integer, q.item::text, coalesce(q.ok, false) from (
with c as (select k, v from public.game_config), f as (select k, coalesce(v -> 'on' ->> 'prod', v ->> 'on') as o, v from c),
w(n, k, want, item) as (values
    (1, 'act', 'all', '每週活躍任務（P0-20C）'), (2, 'vwheel', 'all', '村莊小瑪莉（P0-11）'), (3, 'trade', 'all', '即時交易與贈送（P0-12）'), (4, 'stall', 'all', '鑽石擺攤（P0-13）'),
    (5, 'hunt', 'all', '自動狩獵（P0-10）'), (6, 'potdrop', 'off', '怪物不掉藥水（P0-02）'), (7, 'wb', 'off', '世界 BOSS 延後（P0-20A）'), (8, 'pvp', 'off', '舊競技場下架（P0-20B）'), (9, 'xmas', 'off', '聖誕活動結束'), (10, 'fin', 'all', '冒險紀念碑保留（刪檔後仍看得到自己的封測紀錄；不可以關）'),
    (11, 'cbtrw', 'all', '封測獎勵（P0-18）'), (12, 'nbpack', 'all', '新手禮包（P1-07B）'), (13, 'raid', 'all', '四人團本'), (14, 'seat', 'all', '單一操作權（P0-16）'),
    (15, 'awk', 'all', '強化覺醒'), (16, 'bless', 'all', '祝福強化'), (17, 'tf', 'all', '招魂'), (18, 'gearlock', 'all', '裝備鎖定'), (19, 'revive', 'all', '副本復活'), (20, 'friend', 'all', '戰友'), (21, 'voice', 'all', '語音'), (22, 'titles', 'all', '稱號'), (23, 'dye', 'all', '染色'), (24, 'quest', 'all', '新手任務')),
x as (
    select w.n, w.item, coalesce(f.o, '（沒有設定）') = w.want or (w.want = 'off' and f.k is null) as ok, coalesce(f.o, '（沒有設定）') as now, w.want from w left join f on f.k = w.k
    union all select 40, '自動狩獵不限時', v -> 'unl' ->> 'prod' = 'all', v -> 'unl' ->> 'prod', 'all' from c where k = 'hunt'
    union all select 41, '團本由伺服器主持（P0-15）', v -> 'srv' -> 'on' ->> 'prod' = 'all', v -> 'srv' -> 'on' ->> 'prod', 'all' from c where k = 'raid'
    union all select 42, '團本服務在線上', exists (select 1 from public.raid_keys k where k.env = 'prod' and k.revoked_at is null and k.last_at > now() - interval '30 seconds'), (select max(k.last_at)::text from public.raid_keys k where k.env = 'prod' and k.revoked_at is null), '30 秒內'
    union all select 43, '巫妖王團本', v -> 'boss' -> 'lichlord' -> 'on' ->> 'prod' = 'all', v -> 'boss' -> 'lichlord' -> 'on' ->> 'prod', 'all' from c where k = 'raid'
    union all select 44, '第一份存檔不能自帶資產', v = '"all"'::jsonb, v #>> '{}', 'all' from c where k = 'loot_strict'
    union all select 45, '資產守恆', v = '"all"'::jsonb, v #>> '{}', 'all' from c where k = 'keep'
    union all select 46, '副本小瑪莉已取消（P0-01）', not (v ? 'respin' or v ? 'reroll'), v ->> 'v', 'v21 以上' from c where k = 'loot'
    union all select 47, '擺攤鑽石計價、手續費 5％', v ->> 'cur' = 'dia' and (v ->> 'fee')::numeric = 5, (v ->> 'cur') || '／' || (v ->> 'fee'), 'dia／5' from c where k = 'stall'
    union all select 48, '活躍任務從星期一起算', extract(isodow from (v -> 'from' ->> 'prod')::date) = 1, v -> 'from' ->> 'prod', '星期一' from c where k = 'act'
    union all select 49, '新手禮包紅色藥水共 500 瓶', (select sum((g ->> 1)::integer) from jsonb_each(v -> 'st') s, jsonb_array_elements(s.value -> 'give') g where g ->> 0 = 'pot_r') = 500, (select sum((g ->> 1)::integer)::text from jsonb_each(v -> 'st') s, jsonb_array_elements(s.value -> 'give') g where g ->> 0 = 'pot_r'), '500' from c where k = 'nbpack'
    union all select 50, '已經重置（世代 2 以上）', public._epoch(false) >= 2, public._epoch(false)::text, '2'
    union all select 52, '封測紀錄已凍結（重置後不會被重算）', coalesce(v -> 'frz' ->> 'prod', '') <> '' and exists (select 1 from public.cbt_rec r where r.env = 'prod' and r.final), v -> 'frz' ->> 'prod', '凍結時間' from c where k = 'fin'
    union all select 53, '封測限定寵物禮包：旺財、黑喵二選一，都是藍色、拾取範圍 +35％', public._cbt_pack_ks() = array['cp_dog', 'cp_cat'] and (select bool_and(v -> k.k ->> 'q' = '2' and v -> k.k ->> 'mag' = '35') from unnest(array['cp_dog', 'cp_cat', 'xp_snow']) k(k)), jsonb_build_object('cp_dog', v -> 'cp_dog', 'cp_cat', v -> 'cp_cat')::text, '2／35' from c where k = 'pets'
    union all select 54, '條款同意：已打開，版本格式正確，最低版本不高於目前版本', v -> 'on' ->> 'prod' = 'all' and (select bool_and(v -> 'v' ->> z.z ~ '^20\d\d-\d\d-\d\d$') from (values ('t'), ('r'), ('p')) z(z)) and v -> 'req' ->> 't' <= v -> 'v' ->> 't' and v -> 'req' ->> 'r' <= v -> 'v' ->> 'r', (v -> 'on' ->> 'prod') || '／' || (v ->> 'v'), 'all' from c where k = 'terms'
    union all select 55, '單一站台：不採用用戶端回報的 beta 站別', coalesce((select v = '"single"'::jsonb from c where k = 'site'), false), coalesce((select v #>> '{}' from c where k = 'site'), '（沒有設定）'), 'single'
    union all select 51, '沒有被暫停的功能', coalesce(v -> 'prod' -> 'pause', '[]'::jsonb) = '[]'::jsonb, v -> 'prod' ->> 'pause', '[]' from c where k = 'ops'
)
select n, item, ok, now, want from x order by coalesce(ok, false), n
    ) q
    union all
    select 1000 + q.n::integer, q.item::text, coalesce(q.ok, false) from (
with c as (select k, v from public.game_config), l as (select v from c where k = 'loot'), a as (select v from c where k = 'act'), w as (select v from c where k = 'vwheel'),
x(n, item, now, want) as (
    select 1, '強化費用（P0-07：+7～+10 五倍、+11～+15 十倍）', v -> 'g', '[50,100,150,200,250,300,2500,3750,5000,7500,20000,30000,40000,60000,100000]'::jsonb from c where k = 'enh'
    union all select 2, '強化石消耗量不變（P0-07）', v -> 'st', '[1,1,2,2,3,3,5,5,10,10,20,20,40,40,80]' from c where k = 'enh'
    union all select 3, '武器強化成功率不變（P0-05）', v -> 'w', '[100,100,100,100,100,100,70,60,50,40,30,20,10,5,1]' from c where k = 'enh'
    union all select 4, '防具與飾品強化成功率不變（P0-05）', v -> 'a', '[100,100,100,100,100,80,70,60,50,40,30,20,10,5,1]' from c where k = 'enh'
    union all select 5, '祝福強化石製作：5 顆石頭、10 個碎片、1,000 金幣（P0-04）', jsonb_build_array(v -> 'bless' -> 'craft' -> 'st', v -> 'bless' -> 'craft' -> 'sh', v -> 'bless' -> 'craft' -> 'g'), '[5,10,1000]' from l
    union all select 10 + d.o, '地獄撿取金幣倍率・' || d.k || '（P0-02F）', v -> 'dg' -> d.k -> 'gr', d.g from l, (values (1, 'goblin', '[1,1,0.35]'::jsonb), (2, 'crypt', '[1,1,0.35]'), (3, 'castle', '[1,1,0.7]'), (4, 'forge', '[1,1,0.7]')) d(o, k, g)
    union all select 20 + d.o, '地獄終局 BOSS 機率表・' || d.k || '（P0-01）', coalesce(v -> 'dg' -> d.k -> 'pl', v -> 'pl') -> 2, d.g from l, (values (1, 'goblin', '[0,0,8,1.234,0.2,0]'::jsonb), (2, 'crypt', '[0,0,8,1.103,0.18,0]'), (3, 'castle', '[0,0,9,0.755,0.097,0]'), (4, 'forge', '[0,0,9,0.854,0.113,0]')) d(o, k, g)
    union all select 30, '藥水售價 20／50／150（P0-02）', v -> 'pot' -> 'buy', '{"pot_r":20,"pot_o":50,"pot_w":150}' from l
    union all select 31, '背包擴充：1,000 鑽石一次加 12 格，基本 48 格、最多 144 格', jsonb_build_array(v -> 'bag', v -> 'bagx'), '[48,{"add":12,"dia":1000,"max":144}]' from l
    union all select 40, '活躍任務：25／50／75／100 點 → 200／400／600／800 鑽（P0-11）', v -> 'tiers', '[[25,200],[50,400],[75,600],[100,800]]' from a
    union all select 41, '活躍任務：開放的任務合計 135 點（P0-11）', (select jsonb_object_agg(t.x ->> 'k', t.x -> 'cap') from jsonb_array_elements(v -> 'tasks') t(x) where (t.x ->> 'on')::boolean), '{"sign":35,"raid4":25,"sortie":30,"clear":20,"week":25}' from a
    union all select 42, '有效參與：180 秒、擊倒精英 1、操作三成（P0-11L）', v -> 'eff', '{"a":0.3,"t":180,"el":1}' from a
    union all select 43, '每週指定挑戰依章節輪替、通過普通的要打困難以上（P0-11M）', v -> 'wkc', '{"rot":["goblin","crypt","castle","forge"],"hard":true}' from a
    union all select 44, '至少一項主動參與才能領獎（P0-11N）', v -> 'gate', 'true' from a
    union all select 50, '村莊小瑪莉：每次 10,000 金幣（P0-11）', v -> 'cost', '10000' from w
    union all select 51, '村莊小瑪莉：獎項與機率（P0-11O）', (select jsonb_agg(jsonb_build_array(t.x ->> 'k', coalesce((t.x ->> 'q')::numeric, (t.x ->> 'n')::numeric), (t.x ->> 'p')::numeric) order by t.o) from jsonb_array_elements(v -> 'pool') with ordinality t(x, o)),
        '[["dia",1000,0.0005],["dia",200,0.004],["dia",50,0.02],["dia",20,0.05],["dia",10,0.07],["gear",4,0.0001],["gear",3,0.001],["gear",2,0.005],["stone",10,0.01],["stone",3,0.06],["stone",1,0.15],["gold",100000,0.001],["gold",20000,0.009],["gold",10000,0.02],["gold",2000,0.22],["gold",1000,0.3794]]' from w
    union all select 52, '村莊小瑪莉：機率合計 1、鑽石期望值 4（P0-11）', (select jsonb_build_array(trim_scale(sum((t.x ->> 'p')::numeric)), trim_scale(sum(case when t.x ->> 'k' = 'dia' then (t.x ->> 'p')::numeric * (t.x ->> 'n')::numeric else 0 end))) from jsonb_array_elements(v -> 'pool') t(x)), '[1,4]' from w
    union all select 53, '村莊小瑪莉：沒有排除任何裝備、四章都在（P0-11）', jsonb_build_array(v -> 'x', v -> 'dg'), '[[],["goblin","crypt","castle","forge"]]' from w
    union all select 60, '交易手續費：收款方 5%、無條件進位（P0-12）', jsonb_build_array(v -> 'fee', v -> 'fee_by', v -> 'fee_round'), '[5,"seller","ceil"]' from c where k = 'trade'
    union all select 61, '交易與贈送可堆疊的道具：強化石、碎片、祝福石（P0-12）', v -> 'stk', '["stone","shard","bstone"]' from c where k = 'trade'
    union all select 62, '擺攤：鑽石、500 金幣、48 小時、5%（P0-13）', jsonb_build_array(v -> 'cur', v -> 'rent', v -> 'hours', v -> 'fee', v -> 'fee_by', v -> 'fee_round'), '["dia",500,48,5,"seller","ceil"]' from c where k = 'stall'
    union all select 70, '新手禮包五階的可堆疊道具（P1-07B、P2-02A）', (select jsonb_object_agg(s.key, (select jsonb_object_agg(g ->> 0, g -> 1) from jsonb_array_elements(s.value -> 'give') g where g ->> 0 in ('pot_r', 'pot_o', 'pot_w', 'stone', 'tfscroll'))) from jsonb_each(v -> 'st') s),
        '{"1":{"pot_r":150,"pot_o":50,"pot_w":10,"stone":10,"tfscroll":10},"5":{"pot_r":120,"pot_o":75,"pot_w":20,"stone":10,"tfscroll":10},"10":{"pot_r":100,"pot_o":100,"pot_w":30,"stone":10,"tfscroll":10},"15":{"pot_r":80,"pot_o":125,"pot_w":50,"stone":10,"tfscroll":10},"20":{"pot_r":50,"pot_o":150,"pot_w":90,"stone":10,"tfscroll":10}}' from c where k = 'nbpack'
    union all select 71, '沒有另外的開局贈送（舊新手藥水已停，P2-02A）', to_jsonb(coalesce(v -> 'pot' ? 'gift', false)), 'false' from l
    union all select 80, '紀錄至少保留 180 天（P0-19）', to_jsonb(least(public._ret_days('run_days'), public._ret_days('obs_days'), public._ret_days('hunt_days'), public._ret_days('raid_days'), public._ret_days('pvp_days')) >= 180), 'true'
    union all select 81, '競速紀錄的可信下限已設定（P2-01A）', v, '{"castle":[20,25,25],"forge":[30,35,30]}' from c where k = 'clear_min')
-- 某一項設定整個不存在時，那一列會消失；最後一列核對項目數，避免「少一列」看起來像全部通過
-- src＝期望值的來源：裁定原文＝01 文件直接寫明；維持現況＝裁定說「不變／維持」，數字取自改版前的線上版（2026-12-28，ce12274）；工程＝裁定沒有寫到這個細節，由工程推算或暫定
select n, item, now is not distinct from want as ok, now, want, case
        when n in (2, 3, 4) then '維持現況' when n = 1 then '裁定原文的倍率 × 維持現況的原價' when n in (21, 22) then '工程（依裁定的每場目標量推算）'
        when n in (23, 24) then '裁定原文 P0-01K（一般 BOSS 與終局 BOSS 等比例調降；機率依裁定的每場目標量推算）' when n = 70 then '紅色藥水＝裁定原文；其他獎勵＝維持現況' when n = 81 then '工程暫定'
        when n = 53 then '裁定原文（範圍是第一至第四章全部裝備）；沒有排除清單＝工程作法' when n = 99 then '檢查用' else '裁定原文' end as src
    from (select * from x union all select 99, '核對項目數完整（少了就是有設定不存在）', to_jsonb((select count(*) from x)), '31') z order by now is not distinct from want, n
    ) q
$lc$;

-- 送出對外檢查（pg_net；結果在下一分鐘讀）
create or replace function public._launch_ask() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare a public.launch_auto; t text := floor(extract(epoch from clock_timestamp()))::text;
begin
    select * into a from public.launch_auto where id = 1;
    update public.launch_auto set req = jsonb_build_object('at', clock_timestamp(),
        'page', net.http_get(url := a.page || 'index.html?t=' || t, timeout_milliseconds := 15000),
        'news', net.http_get(url := a.page || 'src/news.js?t=' || t, timeout_milliseconds := 15000),
        'auth', net.http_get(url := a.api || '/auth/v1/health', headers := jsonb_build_object('apikey', a.apikey), timeout_milliseconds := 15000),
        'rpc', net.http_post(url := a.api || '/rest/v1/rpc/restart_state', body := '{"p_ch":"prod"}'::jsonb, headers := jsonb_build_object('apikey', a.apikey, 'Content-Type', 'application/json'), timeout_milliseconds := 15000),
        'relay', net.http_get(url := a.relay, timeout_milliseconds := 15000)) where id = 1;
end $$;

-- 健康檢查：回傳不通過的項目（空陣列＝全部通過）
create or replace function public._launch_bad() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.launch_auto; b text[] := '{}'; m jsonb := public._maint_now('prod'); o jsonb := public._ops_now('prod'); k integer; ra timestamptz; ok boolean; w text; t text;
begin
    select * into a from public.launch_auto where id = 1;
    if m is null or (m ->> 'id')::bigint is distinct from a.rid then b := array_append(b, '目前的維護不是預定要結束的那一次'); end if;
    if coalesce((o ->> 'emg')::boolean, true) then b := array_append(b, '全服緊急維護開啟中'); end if;
    for t in select '設定 ' || c.n || '：' || c.item from public._launch_cfg() c where not c.ok loop b := array_append(b, t); end loop;
    select count(*) into k from public._launch_cfg(); if k <> 72 then b := array_append(b, '設定核對應為 72 項，現在 ' || k || ' 項'); end if;
    select count(*) into k from public.saves s left join public.profiles p on p.id = s.user_id where coalesce(p.role, '') <> 'gm'; if k > 0 then b := array_append(b, '開服前已有 ' || k || ' 份玩家存檔'); end if;
    select count(*) into k from public.cbt_roster r where r.skip is null and r.google; if k <> 80 then b := array_append(b, '封測獎勵名單應為 80 人，現在 ' || k || ' 人'); end if;
    if not exists (select 1 from public.ops_backups x where x.ok and x.kind in ('daily', 'pre') and x.at > now() - interval '26 hours') then b := array_append(b, '26 小時內沒有成功的備份'); end if;
    select count(*) into k from cron.job_run_details d where d.start_time > now() - interval '15 minutes' and d.status = 'failed'; if k > 0 then b := array_append(b, '資料庫排程 15 分鐘內失敗 ' || k || ' 次'); end if;
    ra := (a.req ->> 'at')::timestamptz;
    if ra is null or ra < clock_timestamp() - interval '3 minutes' then b := array_append(b, '沒有最近的對外檢查結果');
    else
        foreach w in array array['page', 'news', 'auth', 'rpc', 'relay'] loop
            ok := false;
            select case w when 'page' then r.status_code = 200 and strpos(r.content, 'src/game.js?v=' || a.min_v || '"') > 0
                when 'news' then r.status_code = 200 and strpos(r.content, 'v: ''2.0.0''') > 0
                when 'auth' then r.status_code = 200
                when 'rpc' then r.status_code = 200 and strpos(r.content, '"maint"') > 0
                else r.status_code in (200, 400, 403, 404, 426) end into ok from net._http_response r where r.id = (a.req ->> w)::bigint;
            if not coalesce(ok, false) then b := array_append(b, case w when 'page' then '遊戲頁面不是 ?v=' || a.min_v when 'news' then '遊戲頁面沒有開服公告' when 'auth' then '登入服務沒有回應' when 'rpc' then '遊戲接口沒有回應' else '多人連線中繼沒有回應' end); end if;
        end loop;
    end if;
    return to_jsonb(b);
exception when others then return jsonb_build_array('健康檢查本身出錯：' || left(sqlerrm, 200));
end $$;

create or replace function public._launch_stop() returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
    update public.launch_auto set st = 'stopped' where id = 1 and st = 'armed';
    perform cron.unschedule(j.jobname) from cron.job j where j.jobname = 'launch-open';
    return (select st from public.launch_auto where id = 1);
end $$;

create or replace function public._launch_tick() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare a public.launch_auto; bad jsonb; r public.restarts; g bigint; sh jsonb; txt text;
begin
    select * into a from public.launch_auto where id = 1 for update;
    if a.id is null or a.st <> 'armed' then return coalesce(a.st, 'none'); end if;
    if public._maint_now('prod') is null then -- GM 已經手動結束維護
        update public.launch_auto set st = 'manual' where id = 1; perform cron.unschedule(j.jobname) from cron.job j where j.jobname = 'launch-open'; return 'manual';
    end if;
    if now() < a.at - interval '10 minutes' then return 'wait'; end if;
    bad := public._launch_bad();
    if bad = '["沒有最近的對外檢查結果"]'::jsonb and now() < a.at - interval '8 minutes' then perform public._launch_ask(); return 'warm'; end if; -- 第一次：先送出對外檢查
    update public.launch_auto set chk = bad, chk_at = clock_timestamp() where id = 1;
    if jsonb_array_length(bad) > 0 then
        select string_agg('・' || z.x, chr(10)) into txt from (select t.x from jsonb_array_elements_text(bad) t(x) limit 12) z;
        if now() >= a.until then
            update public.launch_auto set st = 'halted' where id = 1; perform cron.unschedule(j.jobname) from cron.job j where j.jobname = 'launch-open';
            perform public._ops_tg_send('🔴 OLDLAND 自動開服已停止：到 ' || to_char(a.until at time zone 'Asia/Taipei', 'HH24:MI') || ' 健康檢查仍沒有通過。伺服器維持維護、資料都還在，需要創辦人決定。' || chr(10) || txt);
            return 'halted';
        end if;
        if a.warned is null or (now() >= a.at and a.warned < a.at) then
            update public.launch_auto set warned = now() where id = 1;
            perform public._ops_tg_send('🔴 OLDLAND 開服健康檢查沒有通過，' || case when now() >= a.at then '已暫緩開服、維持維護' else '還沒到開服時間' end || '。每分鐘重檢到 ' || to_char(a.until at time zone 'Asia/Taipei', 'HH24:MI') || '，通過才會開。' || chr(10) || txt);
        end if;
        perform public._launch_ask(); return 'bad';
    end if;
    if now() < a.at then perform public._launch_ask(); return 'ok-wait'; end if;
    -- 開服：和 gm_maint_end 相同的步驟，操作者是系統
    perform pg_advisory_xact_lock(7742001);
    select * into r from public.restarts x where x.id = a.rid and x.maint_eta is not null and x.cancelled_at is null and x.ended_at is null for update;
    if not found then return 'gone'; end if;
    update public.restarts x set ended_at = now(), ended_by = null, end_why = 'v2.0.0 正式開服（創辦人授權，自動執行）' where x.id = r.id;
    g := (public._rs_now('prod') ->> 'gen')::bigint;
    update public.restarts x set min_v = greatest(x.min_v, a.min_v) where x.id = g;
    sh := public._ops_shift('prod', r.at, array['mail', 'market']);
    insert into public.audit_log (actor, action, detail) values (null, 'maint_end', jsonb_build_object('id', r.id, 'ch', 'prod', 'since', r.at, 'eta', r.maint_eta, 'reason', 'v2.0.0 正式開服（創辦人授權，自動執行）', 'min_v', a.min_v, 'shift', sh));
    perform public._event('resume', 2, 'v2.0.0 正式開服（自動結束維護）', jsonb_build_object('id', r.id, 'min_v', a.min_v, 'shift', sh), null, 'digest', 'prod', 'system');
    update public.launch_auto set st = 'open', opened_at = clock_timestamp() where id = 1;
    perform cron.unschedule(j.jobname) from cron.job j where j.jobname = 'launch-open';
    return 'open';
end $$;
revoke execute on function public._launch_cfg(), public._launch_ask(), public._launch_bad(), public._launch_stop(), public._launch_tick() from public, anon, authenticated;
