-- v1.25.2（T-W05）：血月古龍第三階段「滅世龍焰」龍焰對抗上線——世界 BOSS 最低用戶端版本提高到 354。
--   兩個資料庫各套一次：共用庫 odnhsczwyzajolgubmgg（內測服＋Beta）、公開測試服 hgtxlzpjnnsxakbiwycr。新版用戶端與世界 BOSS 服務都換好之後才套。可重複執行。
-- 為什麼：舊頁面沒有龍焰對抗的介面——進場後不能出力（伺服器不把它算進門檻，也不會讓隊伍白白失敗），但會看著古龍噴火十幾秒卻什麼都不能做。提高最低版本後，舊頁面進場會被要求重新整理。
-- 只動 wb.cv；開關、獎勵、生命、時段都不動。龍焰對抗的數值在 'wb'.sim.v2.clash（沒有設定＝用服務程式的預設值；{"off":1} 可以直接關掉，不必部署）。
-- 還原：最低版本只升不降。要停用龍焰對抗：update public.game_config set v = jsonb_set(v, '{sim,v2,clash}', '{"off":1}'::jsonb, true), updated_at = now() where k = 'wb';
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.25.2 世界 BOSS 最低版本 354', true);
update public.game_config
   set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || jsonb_build_object(
           'prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), 354),
           'beta', greatest(coalesce((v -> 'cv' ->> 'beta')::integer, 0), 354)), true), updated_at = now()
 where k = 'wb';
commit;
select v -> 'on' as "on", v -> 'cv' as cv, v -> 'sim' -> 'v2' -> 'clash' as clash from public.game_config where k = 'wb';
