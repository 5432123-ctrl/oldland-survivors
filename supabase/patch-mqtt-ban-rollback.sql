-- 還原 patch-mqtt-ban.sql（驗證服務查不到時會放行，所以可以先還原資料庫再改驗證服務，也可以反過來）。可重複執行。
begin;
drop function if exists public.mqtt_ok();
commit;
notify pgrst, 'reload schema';
