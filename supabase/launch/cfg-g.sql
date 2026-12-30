-- 開服設定（G 線：封測獎勵與活動，P0-18、P0-20A／B）——只套「公開測試服」（play.oldland.tw）的資料庫；套錯資料庫會直接停下來，什麼都不改。
-- 什麼時候執行：這一版的 schema.sql／loot.sql 已經套好、重置（_season_reset）也完成之後，還在停機維護中時執行。可以重複執行。
--   封測 PVP 資料要在「重置之前」先匯出（tools/pvp/export-cbt.mjs），這裡關閉競技場不會刪任何資料。
-- 還原：cfg-g-rollback.sql（開關回到第一次執行前的值）。執行後的檢查：cfg-g-check.sql（唯讀）。
-- 其他開發線的新功能（活躍度 act、村莊小瑪莉 vwheel、交易 trade、自動狩獵不限時…）不在這裡：各自的 cfg 檔負責，cfg-g-check.sql 會列出目前狀態。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '開服設定：封測獎勵與活動（cfg-g）', true);

do $$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') is distinct from 'OLDLAND 公開測試服' then
        raise exception '這不是公開測試服的資料庫（沒有 env_name）：停止，什麼都沒有改';
    end if;
    if to_regprocedure('public._arena_close(text, boolean, text)') is null or to_regprocedure('public.cbtrw_sync()') is null then raise exception '這個資料庫還沒套新版的 schema.sql：停止'; end if;
    if (select count(*) from public.game_config g where g.k in ('xmas', 'wb', 'pvp', 'stall', 'cbtrw')) <> 5 then raise exception '缺少設定列（xmas／wb／pvp／stall／cbtrw）：停止'; end if;
end $$;

-- 第一次執行前的開關（還原用；重複執行不覆蓋）
insert into public.game_config (k, v)
    select 'cfg_g_prev', jsonb_object_agg(g.k, jsonb_build_object('on', g.v -> 'on')) || jsonb_build_object('xmas_rank', (select x.v -> 'rank' -> 'on' from public.game_config x where x.k = 'xmas'))
      from public.game_config g where g.k in ('xmas', 'wb', 'pvp', 'stall', 'cbtrw')
    on conflict (k) do nothing;

-- 一、聖誕活動關閉：掉落、捐贈、兌換、黑化聖誕老人與討伐排行榜都停止，村莊恢復原本的樣子。寵物與還沒開的寵物箱是永久的，不受影響
update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now() where k = 'xmas' and v -> 'on' ->> 'prod' is distinct from 'off';
update public.game_config set v = jsonb_set(v, '{rank,on}', coalesce(v -> 'rank' -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now()
    where k = 'xmas' and jsonb_typeof(v -> 'rank') = 'object' and v -> 'rank' -> 'on' ->> 'prod' is distinct from 'off';
-- 待裁定：活動關閉後打開寵物箱抽到已經有的寵物時怎麼辦。pts＝照舊換成聖誕點數（暫定，和公告時的規則相同，但點數暫時沒有用途）；new＝只抽還沒有的寵物
-- update public.game_config set v = jsonb_set(v, '{pet,odup}', '"new"'), updated_at = now() where k = 'xmas';

-- 二、世界 BOSS 關閉：村莊的預告、天色、通知、裂隙與選單都不出現，每週場不會建立；還沒開始的場次作廢
update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now() where k = 'wb' and v -> 'on' ->> 'prod' is distinct from 'off';
update public.wb_events set state = 'void', ended_at = now() where env = 'prod' and (state = 'sched' or (state = 'open' and not exists (select 1 from public.wb_joins j where j.ev = wb_events.id)));

-- 三、NPC 競技場下架：挑戰、排行、每週獎勵與結算信件停止。上一週與這一週都不發獎勵（封測的排名已經隨重置清空）。稱號收藏不受影響
select public._arena_close('prod', false, 'CLOSE PVP') as arena;

-- 四、擺攤關閉（金幣版；之後由鑽石擺攤的設定檔重新開放）
update public.game_config set v = jsonb_set(v, '{on}', case when jsonb_typeof(v -> 'on') = 'object' then v -> 'on' else '{}'::jsonb end || '{"prod":"off"}'::jsonb), updated_at = now()
    where k = 'stall' and (jsonb_typeof(v -> 'on') is distinct from 'object' or v -> 'on' ->> 'prod' is distinct from 'off');

-- 五、封測獎勵自動發放：建立角色就發。ep = 2：重置過（世代 2 以上）才會真的發，重置前就算打開也不會發
update public.game_config set v = v || jsonb_build_object('on', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb, 'ep', 2), updated_at = now()
    where k = 'cbtrw' and (v -> 'on' ->> 'prod' is distinct from 'all' or v -> 'ep' is distinct from '2'::jsonb);
-- 封測限定寵物禮包（旺財、黑喵二選一）：寵物數值與禮包內容由 schema.sql 寫好，這裡只補缺的、不覆蓋；最後核對，內容不對就停下來（整份退回），避免開服後有資格的人領不到
insert into public.game_config (k, v) values ('pets', '{"cp_dog":{"q":2,"mag":35},"cp_cat":{"q":2,"mag":35}}'::jsonb)
    on conflict (k) do update set v = excluded.v || game_config.v, updated_at = now() where not (game_config.v ?& array['cp_dog', 'cp_cat']);
insert into public.game_config (k, v) values ('cbt', '{"pack":["cp_dog","cp_cat"]}'::jsonb)
    on conflict (k) do update set v = excluded.v || game_config.v, updated_at = now() where not (game_config.v ? 'pack');
do $pack$ begin
    if public._cbt_pack_ks() is distinct from array['cp_dog', 'cp_cat'] then raise exception '封測限定寵物禮包的內容不對（應該是旺財、黑喵）：停止，什麼都沒有改'; end if;
end $pack$;
commit;
