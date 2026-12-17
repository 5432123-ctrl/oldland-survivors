-- 還原 release-mqtt-int.sql：內測服團本最低版本回到 233（v1.18.4 起的值）。
-- 只在「內測服改回公共 broker（mqttOn: 'beta'）並已部署新的 ?v」之後才需要；否則新舊頁面仍可能在不同中繼同隊。
-- 回滾後的新 ?v 一定大於 247，所以其實不必降回 233；保留這個檔案是為了能完整回到切換前的狀態。
update public.game_config
   set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":233}'::jsonb), updated_at = now()
 where k = 'raid' and coalesce((v -> 'cv' ->> 'prod')::integer, 0) = 247;
select v -> 'cv' as raid_cv from public.game_config where k = 'raid';
