-- 還原 release-1184.sql：正式站關閉團本無獎勵參與（回到 v1.18.3 規則：次數用完自動扣鑽石追加），Beta 回到只限測試員，
-- 團本最低用戶端版本回到 227。已經開打的場次照開戰時記錄的獎勵資格結算（rw），不受影響。
-- 用戶端如果也要退回 ?v < 233，必須先執行這份。
update public.game_config
   set v = jsonb_set(jsonb_set(v, '{norw,on}', '{"prod":"off","beta":"tester"}'::jsonb), '{cv}', coalesce(v -> 'cv', '{}'::jsonb) || '{"prod":227,"beta":227}'::jsonb),
       updated_at = now()
 where k = 'raid' and v ? 'norw';
select v -> 'norw' as raid_norw, v -> 'cv' as raid_cv from public.game_config where k = 'raid';
