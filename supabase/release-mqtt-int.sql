-- 內測服切換自架 MQTT（使用者 2026-12-17 授權；待辦 T-E13）：內測服團本最低用戶端版本提高到 247。
-- 原因：?v=247 起內測服的大廳與團本走自架中繼（wss://mqtt.oldland.tw/int），?v<=244 的舊頁面仍在公共 broker。
--   新舊用戶端在不同中繼，同一隊會完全收不到彼此，所以舊頁面不能再開團／加入（團本 RPC 回 cv →「遊戲有新版本：請重新整理」）。
-- 先決條件：內測服已經在提供 ?v=247（index.html 的 game.js?v=247），而且沒有進行中的團本（release-mqtt-int-check.sql）。
-- 只改 game_config 'raid' 的 cv.prod；Beta（cv.beta）、函式、資料表、BOSS 數值、掉落、價格、次數、無獎勵挑戰、簽章都不動。可重複執行。
-- 還原：release-mqtt-int-rollback.sql（同時把 src/config.js 的 mqttOn 改回 'beta' 並部署新的 ?v）。
update public.game_config
   set v = jsonb_set(v, '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":247}'::jsonb), updated_at = now()
 where k = 'raid' and coalesce((v -> 'cv' ->> 'prod')::integer, 0) < 247;
select v -> 'cv' as raid_cv, v -> 'norw' as raid_norw from public.game_config where k = 'raid';
