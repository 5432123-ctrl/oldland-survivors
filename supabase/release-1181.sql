-- v1.18.1 正式發布（新手體驗）：在 patch-1181.sql 與 loot.sql（新手禮包 紅 3000・橙 500・白 200）之後執行。
-- 1. 命危・死騎降臨對所有玩家開放（game_config 'ng' 的 on.prod → all）。
-- 2. 刪掉測試設定 loot_beta：它和 loot 只差在禮包藥水（新的 loot.sql 已經一樣），測試玩家改用正式設定。
-- 不改玩家資料、存檔與資產；藥水價格（紅 20・橙 60・白 180）、金幣產出、通關獎勵、掉落都不動。可重複執行。
-- 還原：release-1181-rollback.sql（再撤用戶端）。
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'ng' and v ? 'on';
delete from public.game_config where k = 'loot_beta';
commit;
select k, v -> 'on' as on, (select v -> 'pot' -> 'gift' from public.game_config where k = 'loot') as gift, (select count(*) from public.game_config where k = 'loot_beta') as loot_beta from public.game_config where k = 'ng';
