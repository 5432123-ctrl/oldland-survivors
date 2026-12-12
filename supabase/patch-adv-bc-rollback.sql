-- 還原 patch-adv-bc.sql：拿掉 job_adv_bc。舊的用戶端不會呼叫它；新的用戶端呼叫失敗只是不廣播，轉職照常。已經寫入的廣播（world_bc kind = adv）是短期顯示資料，3 天後自動清掉。
begin;

drop function if exists public.job_adv_bc(text);

commit;
