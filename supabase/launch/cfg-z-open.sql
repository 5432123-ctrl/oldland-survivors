-- 開服總開關（Z 線，2026-12-29）——公開測試服（play.oldland.tw）的資料庫，最後一份執行。可以重複執行；任何一項前提不符就整份取消。
-- 順序：schema → loot → cfg-a、b、c、d、e、n → 重置 → cfg-g（關聖誕、世界 BOSS、競技場、金幣擺攤）→ cfg-t（條款同意）→ 這一份 → cfg-z-check.sql 全部為 true → 解除維護。
--   打開：每週活躍任務 act、村莊小瑪莉 vwheel、即時交易與贈送 trade、鑽石擺攤 stall。不動獎池、機率、獎勵與手續費（都已定案）。
--   不在這裡：四人團本由伺服器主持，要等主機服務換成同一版，用 cfg-z-raid.sql 另外打開。
-- 緊急關閉其中一項：update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = '<act｜vwheel｜trade｜stall>';
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '開服總開關（cfg-z）', true);
do $$
declare
    c jsonb := (select jsonb_object_agg(g.k, g.v) from public.game_config g where g.k in ('env_name', 'act', 'vwheel', 'trade', 'stall', 'hunt', 'loot', 'cbtrw', 'wb', 'pvp', 'xmas'));
    k0 text;
begin
    if (c ->> 'env_name') is distinct from 'OLDLAND 公開測試服' then raise exception '這不是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    foreach k0 in array array['act', 'vwheel', 'trade', 'stall', 'hunt', 'loot', 'cbtrw'] loop
        if jsonb_typeof(c -> k0) is distinct from 'object' then raise exception '缺少設定 %：先套新版 schema.sql 與各線 cfg', k0; end if;
    end loop;
    if public._epoch(false) < 2 then raise exception '還沒有重置（世代小於 2）：停止'; end if;
    if c -> 'stall' ->> 'cur' is distinct from 'dia' or (c -> 'stall' ->> 'fee')::numeric is distinct from 5 or (c -> 'trade' ->> 'fee')::numeric is distinct from 5 then raise exception '擺攤還不是鑽石計價，或手續費不是 5％：先跑 cfg-d.sql'; end if;
    if exists (select 1 from public.stalls s where s.closed_at is null and s.cur = 'gold') then raise exception '還有金幣計價的攤位沒有收：停止'; end if;
    if c -> 'loot' ? 'respin' or c -> 'loot' ? 'reroll' then raise exception '副本小瑪莉還在：先跑 loot.sql'; end if;
    if c -> 'cbtrw' -> 'on' ->> 'prod' is distinct from 'all' then raise exception '封測獎勵還沒打開：先跑 cfg-g.sql'; end if;
    if extract(isodow from (c -> 'act' -> 'from' ->> 'prod')::date) <> 1 then raise exception '活躍任務的起算日不是星期一'; end if;
    update public.game_config set v = jsonb_set(v, '{on}', case when jsonb_typeof(v -> 'on') = 'object' then v -> 'on' else '{}'::jsonb end || '{"prod":"all"}'::jsonb), updated_at = now()
     where k in ('act', 'vwheel', 'trade', 'stall') and (jsonb_typeof(v -> 'on') is distinct from 'object' or v -> 'on' ->> 'prod' is distinct from 'all');
end $$;
commit;
select k, v -> 'on' as on_, v -> 'from' as from_ from public.game_config where k in ('act', 'vwheel', 'trade', 'stall') order by k;
