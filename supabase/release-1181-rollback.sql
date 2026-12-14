-- 還原 release-1181.sql 與新手禮包設定：死騎降臨對正式站關閉、禮包藥水換回舊的數字格式（紅 200）。用戶端也要撤回到 v1.18.0（?v 遞增）。
-- 已經領到 3000/500/200 禮包的帳號保留領到的藥水（不回收）。要連函式一起還原：之後再跑 patch-1181-rollback.sql。
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'ng' and v ? 'on';
update public.game_config set v = jsonb_set(v, '{pot,gift}', '200'), updated_at = now() where k = 'loot' and v ? 'pot';
commit;
