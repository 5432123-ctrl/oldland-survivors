-- 停用晨曦城重建（T-REBUILD）：所有站都關掉。由 tools/gen-patch-rebuild.mjs 產生，不要手改。可以重複執行。
-- 資料表、工程進度、個人貢獻、捐獻紀錄與函式都留著：關閉後入口不出現、不掉建材、不能捐獻（不扣任何資源）；已經捐出去的不會回來，重新開放時進度原封不動。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'rebuild';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用晨曦城重建（T-REBUILD）', true);
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'rebuild';
commit;
select 'ok' as rebuild_off, (select v -> 'on' from public.game_config where k = 'rebuild') as rebuild_on, (select count(*) from public.rb_log) as log_kept;
