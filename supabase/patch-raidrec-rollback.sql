-- 還原 patch-raidrec.sql：_raid_gate 換回 v1.19.0 的版本、移除招募訊息的函式與索引、拿掉設定的 rec／cv、刪除招募訊息（只是顯示用的短期資料）。
-- 還原後：新版用戶端的「聊天室招募」按鈕自動隱藏（公開招募照舊），其他團本功能不受影響。可重複執行。
begin;
create or replace function public._raid_gate(p_uid uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare p public.profiles;
begin
    if p_uid is null then raise exception 'not signed in' using errcode = '28000'; end if;
    select * into p from public.profiles where id = p_uid;
    if not found or p.banned then return jsonb_build_object('ok', false, 'reason', 'banned'); end if;
    if public._rs_stale() then return jsonb_build_object('ok', false, 'reason', 'restart'); end if;
    if public._ops_gate('dungeon', null) is not null then return jsonb_build_object('ok', false, 'reason', 'ops'); end if;
    if not public._aw_on(p.role, public._raid_cfg()) then return jsonb_build_object('ok', false, 'reason', 'off'); end if;
    return null;
end $$;
drop function if exists public.raid_rec_post();
drop function if exists public.raid_rec(uuid[]);
drop index if exists public.world_bc_raid;
update public.game_config set v = v - 'rec' - 'cv' where k = 'raid' and (v ? 'rec' or v ? 'cv');
delete from public.world_bc where kind = 'raid';
commit;
notify pgrst, 'reload schema';
