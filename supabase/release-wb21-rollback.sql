-- 還原 release-wb21.sql：每週場回到第一版的時段（開戰 15 分鐘、10 分鐘內可加入），拿掉 v2 生命基準與最低版本。可重複執行。
-- 要和 VPS 服務換回 v1（/opt/oldland-wb 的舊檔）一起做；新版 patch-wb.sql 的函式留著不影響第一版。
begin;
update public.game_config
   set v = jsonb_set(v, '{sim}', (coalesce(v -> 'sim', '{}'::jsonb) || '{"limit":900,"late":600}'::jsonb) - 'v2') - 'cv',
       updated_at = now()
 where k = 'wb';
commit;
select v -> 'sim' as sim, v -> 'cv' as cv from public.game_config where k = 'wb';
