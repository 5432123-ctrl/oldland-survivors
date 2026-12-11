-- v1.14.0 還原：正式站關閉多人團隊討伐（on.prod → off）。Beta 不受影響；已經發出的獎勵與次數紀錄保留。可重複執行。
begin;
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'raid';
commit;
