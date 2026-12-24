-- 團本階段鎖定修正（T-RAID2b）的 Beta 演練版：Beta 站的團本最低用戶端版本提高到 350。
-- 主控端決定王的階段與生命：舊頁面當隊長會用舊規則，所以新舊頁面不能混在同一隊。只動 cv.beta（共用庫），內測服與公開測試服的 cv 不動。可重複執行。
-- 還原：把 350 改回 348 再執行一次（用戶端退版時才需要）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', 'T-RAID2b Beta ?v=350：團本最低版本', true);
update public.game_config set v = jsonb_set(v, '{cv,beta}', '350'::jsonb), updated_at = now() where k = 'raid' and coalesce((v -> 'cv' ->> 'beta')::numeric, 0) < 350;
commit;
select jsonb_build_object('cv', v -> 'cv', 'lich_on', v -> 'boss' -> 'lichlord' -> 'on', 'tmin', v -> 'boss' -> 'lichlord' -> 'tmin') as r from public.game_config where k = 'raid';
