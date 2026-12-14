-- 還原 release-peek.sql：正式站關閉查看角色（回傳 reason off，畫面顯示「還在測試中」）；Beta 測試員照常可用。可重複執行。
begin;
update public.game_config set v = '{"on": {"prod": "off", "beta": "tester"}}'::jsonb, updated_at = now() where k = 'peek';
commit;
