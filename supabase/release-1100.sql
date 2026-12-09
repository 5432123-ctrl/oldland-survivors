-- v1.10.0「高階強化裝備覺醒」正式發布（不重啟、不停止副本入場、不強制重新整理）。在 Supabase SQL Editor 執行一次（可重複執行）。
-- 覺醒的函式與設定已由 patch-awk.sql 套用（schema.sql 已包含）；覺醒能力只在用戶端出征時計算，伺服器不結算、不改存檔，
-- 所以這裡只做一件事：正式站開放展示憑證（awk.on.prod = all）。Beta 維持只給測試帳號；試穿（awk_test_set）本來就只在 Beta 站有效。
-- 舊版用戶端（?v=128）不呼叫覺醒函式、不讀連線與觀戰封包的新欄位，不受影響。
-- 還原：supabase/release-1100-rollback.sql
update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"'), updated_at = now() where k = 'awk';
