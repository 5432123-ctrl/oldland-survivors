-- 還原 release-raid2.sql：把第二章團本「永夜聖所・巫妖王」在這一站關掉（Beta 的開關不動）。可重複執行。
-- 不動的東西：已經發出的獎勵、每週次數、團本最低版本（cv.prod 只升不降）、掉落機率設定。還開著的巫妖王房間直接結束（不結算、不扣次數以外的東西）。
begin;
select set_config('ol.actor', 'tool', true), set_config('ol.reason', '第二章團本「永夜聖所・巫妖王」：關閉正式站', true);
update public.game_config
   set v = jsonb_set(v, '{boss,lichlord,on}', coalesce(v -> 'boss' -> 'lichlord' -> 'on', '{}'::jsonb) || '{"prod":"off"}'::jsonb, true), updated_at = now()
 where k = 'raid' and (v -> 'boss') ? 'lichlord';
update public.raid_rooms set state = 'done', result = 'fail', ended_at = now() where boss = 'lichlord' and env = 'prod' and state in ('open', 'run');
commit;
select v -> 'boss' -> 'lichlord' -> 'on' as lich_on from public.game_config where k = 'raid';
