-- 還原 release-1257.sql：兩隻世界 BOSS 回到 v1.25.6 的數值（移除這次加的設定＝用服務程式的預設值）。最低版本只升不降。可重複執行；已經建立的場次不受影響。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原 v1.25.7 世界 BOSS 平衡', true);
update public.game_config set v = v #- '{boss,sim,xHp12}' #- '{boss,sim,x,ph2}' #- '{boss,sim,x,ph3}' #- '{boss,sim,x,stormEvery}' #- '{boss,sim,x,phK}' #- '{boss,sim,x,botDps}', updated_at = now() where k = 'xmas';
update public.game_config set v = v #- '{sim,v2,hp12}' #- '{sim,v2,ph2}' #- '{sim,v2,ph3}' #- '{sim,v2,phK}' #- '{sim,v2,botDps}' #- '{sim,v2,clash,cd}', updated_at = now() where k = 'wb';
commit;
select (select v -> 'boss' -> 'sim' from public.game_config where k = 'xmas') as xmas_sim, (select v -> 'sim' -> 'v2' from public.game_config where k = 'wb') as wb_v2;
