-- 多人團本：鑽石追加改成固定每場 200 鑽石（2026-12-11 使用者授權）。
-- 只改 game_config 'raid' 的 price（[20,30,40,50,60] → [200,200,200,200,200]）；免費 5 場、追加上限 5 場、成功才扣、函式與其他設定都不動。可重複執行。
-- Beta 與正式站共用這份設定：套用後兩邊立刻生效（Beta 扣測試鑽石、正式站扣存檔鑽石）。還原：config-raid-price-rollback.sql。
begin;
update public.game_config set v = jsonb_set(v, '{price}', '[200,200,200,200,200]'::jsonb), updated_at = now() where k = 'raid';
commit;
