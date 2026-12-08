-- OLDLAND Survivors：v1.7.0 傳奇降臨正式開放（經營者 2026-12-08 指示）。由 tools/gen-patch-v170.mjs 產生。可重複執行。前提：patch-v1.7.0.sql 已執行。
-- 正式站開放 GM 指定傳奇事件（gm.prod = on）。自然絕境覺醒維持關閉（on.prod = off 不動）。不改任何其他設定與資料。
begin;
select set_config('ol.reason', 'v1.7.0 傳奇降臨正式發布：正式站開放 GM 指定傳奇事件（經營者指示）；自然絕境覺醒維持關閉', true);
update public.game_config set v = jsonb_set(v, '{gm,prod}', '"on"'::jsonb) where k = 'awaken' and v -> 'gm' ->> 'prod' is distinct from 'on';
commit;
