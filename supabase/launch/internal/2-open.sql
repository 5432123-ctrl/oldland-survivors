-- 內測服＋Beta 共用資料庫：第 2 步，驗收用的開關（schema、loot、cfg-a～n 之後）。可以重複執行。
--   活躍任務、小瑪莉：Beta 給測試者（測試錢包）；內測服也只給測試者，走真的存檔，用來驗收真實扣款與發獎。一般玩家看不到。
--   即時交易：只開 Beta 給測試者（動的是真的存檔）；正式頻道的規則本來就不讓測試者交易與擺攤，內測服先關著。
--   Beta 關掉開服時不開放的世界 BOSS、舊競技場、聖誕活動，畫面和正式開服一致；內測服這幾項不動。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '候選版驗收（internal/2-open）', true);
do $$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') = 'OLDLAND 公開測試服' or (select g.v #>> '{}' from public.game_config g where g.k = 'site') = 'single' then raise exception '這是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if to_regprocedure('public._clear_put(public.runs)') is null or (select (g.v ->> 'v')::integer from public.game_config g where g.k = 'loot') < 21 or (select g.v ->> 'cur' from public.game_config g where g.k = 'stall') is distinct from 'dia'
       or (select g.v -> 'srv' from public.game_config g where g.k = 'raid') is null then raise exception '還沒套完 schema、loot、cfg-a～n：停止'; end if;
    update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"tester","beta":"tester"}'::jsonb), updated_at = now() where k in ('act', 'vwheel');
    update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off","beta":"tester"}'::jsonb), updated_at = now() where k = 'trade';
    update public.game_config set v = jsonb_set(v, '{from,prod}', '"2026-12-28"'), updated_at = now() where k = 'act';
    update public.game_config set v = jsonb_set(v, '{unl}', coalesce(v -> 'unl', '{}'::jsonb) || '{"prod":"all","beta":"all"}'::jsonb), updated_at = now() where k = 'hunt';
    update public.game_config set v = jsonb_set(v, '{on,beta}', '"off"'), updated_at = now() where k in ('wb', 'pvp', 'xmas');
end $$;
commit;
select k, v -> 'on' as on_, coalesce(v -> 'from', v -> 'unl', v -> 'cur', v -> 'srv') as x from public.game_config where k in ('act', 'vwheel', 'trade', 'stall', 'hunt', 'raid', 'wb', 'pvp', 'xmas') order by k;
