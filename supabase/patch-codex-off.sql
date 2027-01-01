-- 停用典藏錄（T-CODEX）：所有站都關掉。由 tools/gen-patch-codex.mjs 產生，不要手改。可以重複執行。
-- 資料表、登錄紀錄與函式都留著：關閉後入口不出現、不能登錄、裝備收藏的能力不計；已經登錄的裝備不會回來（玩家確認過的永久消耗），重新開放時進度原封不動。
-- 重新開放：update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"tester"}') where k = 'codex';
begin;
set local lock_timeout = '5s';
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '停用典藏錄（T-CODEX）', true);
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'), updated_at = now() where k = 'codex';
commit;
select 'ok' as codex_off, (select v -> 'on' from public.game_config where k = 'codex') as codex_on, (select count(*) from public.codex_slots) as slots_kept;
