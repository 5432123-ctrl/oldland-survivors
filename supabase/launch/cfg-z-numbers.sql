-- 開服前最後核對（二）：創辦人已裁定的「數值」逐項比對（唯讀，不含玩家個資）。cfg-z-check.sql 核對開關，這一份核對數字；兩份的 ok 都全部是 true 才能解除維護。
--   裁定有改才改這裡的期望值；不可以為了通過而改。掉寶率（P0-01）是由各層機率算出來的，由 tools/test-p0-a-loot.mjs 驗證，這裡核對終局 BOSS 的機率表沒有被改過。
begin transaction read only;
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
    from (select * from x union all select 99, '核對項目數完整（少了就是有設定不存在）', to_jsonb((select count(*) from x)), '31') z order by now is not distinct from want, n;
commit;
