-- 還原 patch-friend.sql：移除戰友的函式、資料表與設定（戰友關係與待回覆的邀請會一起消失；存檔、資產、聊天、語音不受影響）。
-- 還原後新版用戶端的戰友按鈕會自動隱藏（伺服器沒有這個功能）。
begin;
drop function if exists public.friend_act(text, text);
drop function if exists public.friend_req(text);
drop function if exists public.friend_list();
drop function if exists public._fr_make(uuid, uuid, text, jsonb);
drop function if exists public._fr_lock(uuid, uuid);
drop function if exists public._fr_gate(uuid);
drop function if exists public._fr_blk(uuid, text);
drop function if exists public._fr_vid(uuid);
drop function if exists public._fr_num(jsonb, text, integer);
drop function if exists public._fr_on(text, jsonb, text);
drop function if exists public._fr_cfg();
drop table if exists public.friend_rl;
drop table if exists public.friend_reqs;
drop table if exists public.friends;
delete from public.game_config where k = 'friend';
commit;
notify pgrst, 'reload schema';
