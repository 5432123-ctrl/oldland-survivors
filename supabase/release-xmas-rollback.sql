-- v1.22.0 還原：關閉正式站的聖誕節活動（村莊約 60 秒內自動恢復原貌）、世界 BOSS 最低版本改回。可重複執行。
-- 同時要做：用戶端退回 v1.21.0（?v 仍然只遞增）、VPS 三個 oldland-wb 服務放回舊版檔案後重啟。玩家已經拿到的聖誕點數、寵物、兌換到的裝備都保留，不刪。
-- p_cv_prod：內測服共用庫原本是 299、公開測試服原本的值以套用前的查詢結果為準（發布紀錄有寫）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'v1.22.0 還原：關閉聖誕節活動', true);
update public.game_config set v = jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb), updated_at = now() where k = 'xmas';
update public.game_config set v = v || jsonb_build_object('cv', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":299,"beta":295}'::jsonb), updated_at = now() where k = 'wb';
commit;
select (select v -> 'on' from public.game_config where k = 'xmas') as xmas_on, (select v -> 'cv' from public.game_config where k = 'wb') as wb_cv;
