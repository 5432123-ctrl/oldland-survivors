-- cfg-g.sql 執行後的檢查（唯讀，不改任何資料）。ok 欄全部要是 true；最後幾列是「目前狀態」，給人核對。不含玩家個資。
begin transaction read only;
with c as (select k, v from public.game_config), x as (
    select 1 as n, '公開測試服的資料庫' as item, (select v #>> '{}' from c where k = 'env_name') = 'OLDLAND 公開測試服' as ok, (select v #>> '{}' from c where k = 'env_name') as now
    union all select 2, '聖誕活動關閉（掉落、捐贈、兌換、黑化聖誕老人）', not public._xmas_on('player', 'prod') and not public._xmas_on('gm', 'prod'), (select v -> 'on' ->> 'prod' from c where k = 'xmas')
    union all select 3, '聖誕討伐排行榜關閉', coalesce((select v -> 'rank' -> 'on' ->> 'prod' from c where k = 'xmas'), 'off') = 'off', (select v -> 'rank' -> 'on' ->> 'prod' from c where k = 'xmas')
    union all select 4, '世界 BOSS 關閉', public._wb_mode('prod') = 'off', public._wb_mode('prod')
    union all select 5, '沒有等待開場或進行中的世界 BOSS 場次', not exists (select 1 from public.wb_events where env = 'prod' and state in ('sched', 'open', 'run')), (select count(*)::text from public.wb_events where env = 'prod' and state in ('sched', 'open', 'run'))
    union all select 6, '競技場關閉', public._pvp_mode('prod') = 'off', public._pvp_mode('prod')
    union all select 7, '競技場上一週、這一週都不會再結算', (select count(*) from public.pvp_weeks where env = 'prod' and wk in (public._raid_wk(), public._raid_wk() - 7)) = 2, (select string_agg(wk || ':' || coalesce(note, 'n=' || n), ' ' order by wk) from public.pvp_weeks where env = 'prod' and wk >= public._raid_wk() - 7)
    union all select 8, '沒有進行中或等待驗證的競技場戰鬥', not exists (select 1 from public.pvp_battles where env = 'prod' and st in ('open', 'sub')), (select count(*)::text from public.pvp_battles where env = 'prod' and st in ('open', 'sub'))
    union all select 9, '擺攤關閉', not public._stall_on('player', public._stall_cfg()), (select v ->> 'on' from c where k = 'stall')
    union all select 10, '封測獎勵：設定開啟、世代門檻 2', (select v -> 'on' ->> 'prod' = 'all' and v -> 'ep' = '2'::jsonb from c where k = 'cbtrw'), (select v::text from c where k = 'cbtrw')
    union all select 11, '封測獎勵：已經重置，現在建立角色就會發放', public._cbtrw_live(), '世代 ' || public._epoch(false)
    union all select 12, '封測名單還在，而且已經凍結', (public._cbt_roster_stat() ->> 'rows')::integer > 0, public._cbt_roster_stat()::text
    union all select 13, '稱號收藏維持開放', public._title_mode('prod') <> 'off', public._title_mode('prod')
    union all select 14, '封測限定寵物禮包：旺財、黑喵二選一，都是藍色、拾取範圍 +35％', public._cbt_pack_ks() = array['cp_dog', 'cp_cat'] and (select bool_and(v -> k.k ->> 'q' = '2' and v -> k.k ->> 'mag' = '35') from unnest(array['cp_dog', 'cp_cat', 'xp_snow']) k(k)), jsonb_build_object('cp_dog', v -> 'cp_dog', 'cp_cat', v -> 'cp_cat')::text from c where k = 'pets'
    union all select 90 + row_number() over (order by k)::integer, '目前狀態：' || k, null, coalesce(v -> 'on' ->> 'prod', v ->> 'on')
        from c where k in ('act', 'vwheel', 'trade', 'hunt', 'fin', 'raid', 'titles', 'voice', 'friend', 'quest', 'nbpack', 'dye', 'cbt') and (v ? 'on' or k = 'cbt')
)
select n, item, ok, now from x order by n;
commit;
