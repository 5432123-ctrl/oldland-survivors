-- v1.13.1 鐵匠鋪強化特效・回復（由 tools/gen-patch-v1131.mjs 產生）：移除 enh_fx_ok。可以重複執行。
-- 回復後新版用戶端仍可使用：別人的強化結果特效不再顯示（只剩敲打動畫），自己的特效不受影響。
begin;
drop function if exists public.enh_fx_ok(jsonb);
commit;
