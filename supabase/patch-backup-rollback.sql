-- 撤回 patch-backup.sql（資料庫外備份的資料庫部分）。不影響玩家資料；VPS 上已經做好的備份檔不受影響。
-- 先停掉 VPS 的 cron（/etc/cron.d/oldland-backup），否則它每天回報會失敗（備份本身照做，只是沒有回報）。
do $c$
begin
    if to_regnamespace('cron') is not null then perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'backup-watch'; end if;
end $c$;
drop function if exists public._backup_watch();
drop function if exists public._ops_notify_push();
drop function if exists public.ops_backup_report(jsonb);
drop function if exists public._backup_recover(bigint, text, text);
drop function if exists public._ops_notify_test();
drop function if exists public._ops_tg_send(text);
drop function if exists public._ops_tg();
-- ops_events.nreq 欄位保留（只是通知的請求編號）。
do $b$
begin
    if exists (select 1 from pg_roles where rolname = 'oldland_backup') then
        revoke usage on schema public from oldland_backup;
        if exists (select 1 from pg_roles where rolname = 'pg_read_all_data') then revoke pg_read_all_data from oldland_backup; end if;
        drop role oldland_backup;
    end if;
end $b$;
-- 紀錄表保留（只有備份結果，沒有玩家資料）；確定不要時再手動：drop table public.ops_backups;
