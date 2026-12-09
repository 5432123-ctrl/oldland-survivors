-- 還原 v1.10.0 正式發布：正式站關閉高階強化覺醒的展示憑證（新版用戶端同時要把 AW_PUBLIC 改回 false 才會停用覺醒能力）
update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"'), updated_at = now() where k = 'awk';
