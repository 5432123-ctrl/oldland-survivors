-- 非同步 PVP 競技場＋稱號收藏正式開放的還原：只關正式站的開關（可重複執行）。
-- 排行榜、戰績、領獎紀錄、稱號收藏與已寄出的獎勵信都留著；重新套 release-pvp.sql 後原樣回來。Beta 不動。
-- 關閉期間：玩家進不了競技場、看不到稱號；每週結算不執行（關閉時跨過的週不補發）；已經開始的戰鬥由驗證服務照常結算或逾時。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '競技場與稱號收藏：關閉正式站', true);
update public.game_config
   set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now()
 where k in ('pvp', 'titles');
commit;
select (select v -> 'on' from public.game_config where k = 'pvp') as pvp_on, (select v -> 'on' from public.game_config where k = 'titles') as titles_on;
