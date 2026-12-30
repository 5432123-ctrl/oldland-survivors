-- 開服前最後核對（唯讀，不含玩家個資）：每一項已裁定功能的正式站開關。ok 必須全部是 true 才能解除維護。
begin transaction read only;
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
select n, item, ok, now, want from x order by coalesce(ok, false), n;
commit;
