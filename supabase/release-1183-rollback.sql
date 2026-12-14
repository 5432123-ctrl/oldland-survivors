-- 還原 release-1183.sql：正式站團本的最低用戶端版本回到 215（v1.20.0 的設定）。只在正式站用戶端也退回 ?v < 227 時使用。
update public.game_config
   set v = jsonb_set(v, '{cv,prod}', '215'), updated_at = now()
 where k = 'raid';
select v -> 'cv' as raid_cv from public.game_config where k = 'raid';
