-- 還原 cfg-g.sql：聖誕活動、世界 BOSS、競技場、擺攤、封測獎勵的開關回到第一次執行 cfg-g.sql 之前的值。只套公開測試服；可以重複執行。
-- 不會還原的：已經作廢的世界 BOSS 場次與競技場戰鬥、pvp_weeks 的 closed 紀錄（那兩週不會補發）、已經發給玩家的封測獎勵（名單標記保留，不會重複發）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原開服設定（cfg-g-rollback）', true);
do $$ begin
    if (select g.v #>> '{}' from public.game_config g where g.k = 'env_name') is distinct from 'OLDLAND 公開測試服' then raise exception '這不是公開測試服的資料庫：停止，什麼都沒有改'; end if;
    if not exists (select 1 from public.game_config where k = 'cfg_g_prev') then raise exception '沒有執行過 cfg-g.sql（找不到之前的開關）：停止'; end if;
end $$;
update public.game_config g set v = jsonb_set(g.v, '{on}', p.v -> g.k -> 'on'), updated_at = now()
    from public.game_config p where p.k = 'cfg_g_prev' and g.k in ('xmas', 'wb', 'pvp', 'stall', 'cbtrw') and jsonb_typeof(p.v -> g.k -> 'on') in ('object', 'string') and g.v -> 'on' is distinct from p.v -> g.k -> 'on';
update public.game_config g set v = jsonb_set(g.v, '{rank,on}', p.v -> 'xmas_rank'), updated_at = now()
    from public.game_config p where p.k = 'cfg_g_prev' and g.k = 'xmas' and jsonb_typeof(p.v -> 'xmas_rank') = 'object' and g.v -> 'rank' -> 'on' is distinct from p.v -> 'xmas_rank';
delete from public.game_config where k = 'cfg_g_prev';
commit;
