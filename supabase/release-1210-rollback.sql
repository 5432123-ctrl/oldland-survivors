-- v1.21.0 還原：正式站關閉戰友（friend.on.prod → off）。Beta 不受影響。已建立的戰友關係與邀請保留在資料表裡（關閉期間看不到也用不了，重新開啟後恢復）。可重複執行。
-- 用戶端要一起還原時：先 revert main 的合併提交、?v 進版，再執行這份。
begin;
update public.game_config
   set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now()
 where k = 'friend' and v ? 'on';
commit;
