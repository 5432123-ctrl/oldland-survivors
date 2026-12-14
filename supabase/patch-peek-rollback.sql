-- 還原 patch-peek.sql：移除 char_view（沒有資料要清）。還原後新版用戶端打開角色資訊會顯示「伺服器還沒有開放這個功能」，其他功能不受影響。
begin;
drop function if exists public.char_view(text);
drop table if exists public.peek_rl;
commit;
notify pgrst, 'reload schema';
