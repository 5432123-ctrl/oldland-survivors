-- 還原 config-raid2-tmin.sql 的門檻（巫妖王最短通關時間 75 → 120 秒）。已結案的異常紀錄不動。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '還原：巫妖王最短通關時間 120 秒', true);
update public.game_config set v = jsonb_set(v, '{boss,lichlord,tmin}', '120'::jsonb), updated_at = now()
 where k = 'raid' and (v -> 'boss' -> 'lichlord' ->> 'tmin')::numeric = 75;
commit;
select v -> 'boss' -> 'lichlord' -> 'tmin' as tmin from public.game_config where k = 'raid';
