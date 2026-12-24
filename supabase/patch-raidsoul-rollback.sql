-- 還原 patch-raidsoul.sql：移除 raid_soul 與開關。raid_members.soul／soul_at 兩欄保留（只是紀錄，留著無害）；已經扣掉的招魂幡不退。
begin;
drop function if exists public.raid_soul(uuid, text, integer);
update public.game_config set v = v - 'raid' where k = 'tf' and v ? 'raid';
commit;
notify pgrst, 'reload schema';
