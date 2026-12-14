-- v1.20.0 還原：正式站關閉團本招募（rec.on.prod → off）並取消正式站的最低版本（刪掉 cv.prod）。Beta 不受影響；已經發出的獎勵與次數紀錄保留。可重複執行。
-- 用戶端要一起還原時：先 revert main 的合併提交、?v 進版，再執行這份。
begin;
update public.game_config
   set v = jsonb_set(v #- '{cv,prod}', '{rec,on,prod}', '"off"'), updated_at = now()
 where k = 'raid' and v ? 'rec';
commit;
