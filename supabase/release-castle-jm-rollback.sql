-- 還原：王城章節 JOB 倍率 1.5 → 1.2（2026-12-13 公開的 ?v=199；只動 game_config.loot 的 dg.castle.jm 這一個值，玩家資料不受影響）
-- 用戶端顯示的「通關 JOB」也要一起改回：src/loot.js 的 dg.castle.jm 改回 1.2、重新產生 supabase/loot.sql、?v= 遞增。
update public.game_config set v = jsonb_set(v, '{dg,castle,jm}', '1.2'::jsonb), updated_at = now() where k = 'loot' and v -> 'dg' ? 'castle';
select k, v -> 'dg' -> 'castle' ->> 'jm' as castle_jm from public.game_config where k in ('loot', 'loot_beta');
