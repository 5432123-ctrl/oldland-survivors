-- 遊戲內語音（冒險者酒館）的還原檔：移除 patch-voice.sql 新增的函式、資料表與設定。
-- 注意：語音檢舉紀錄、語音禁言名單會一起刪除（不影響任何玩家的角色、存檔與資產；GM 操作的 audit_log 保留）。
-- pg_net 擴充與 Vault 裡的 livekit_keys 不在這裡移除（要移除請另外執行最後兩行註解，先確認沒有其他功能在用）。
-- 執行前請先用 gm_voice_close 清空房間（或直接停用），否則已經在房間裡的人要等憑證到期／自己離開才會斷線。
begin;
do $$ begin
    if to_regnamespace('cron') is not null then perform cron.unschedule(j.jobid) from cron.job j where j.jobname in ('voice-ban-guard', 'voice-ban-guard-clean'); end if; -- 守門排程（pg_cron 本身保留）
end $$;
drop function if exists public.gm_voice_test_tokens(text, integer);
drop function if exists public._voice_guard();
drop function if exists public.gm_voice_report_set(bigint, text, text);
drop function if exists public.gm_voice_set(text, text, text);
drop function if exists public.gm_voice_close(text, text, text);
drop function if exists public.gm_voice_kick(uuid, text);
drop function if exists public.gm_voice_ban(uuid, integer, text);
drop function if exists public.gm_voice_list();
drop function if exists public.voice_report(text, text, text);
drop function if exists public.voice_token(text);
drop function if exists public.voice_status(boolean);
drop function if exists public._voice_sync(text, text, numeric);
drop function if exists public._voice_kick(uuid);
drop function if exists public._voice_api(text, text, jsonb);
drop function if exists public._voice_ban(uuid);
drop function if exists public._voice_can(uuid, text, jsonb);
drop function if exists public._voice_on(text, jsonb);
drop function if exists public._voice_env();
drop function if exists public._voice_cfg();
drop function if exists public._voice_key();
drop function if exists public._jwt_hs256(jsonb, text);
drop function if exists public._hmac256(bytea, bytea);
drop function if exists public._b64u(bytea);
drop table if exists public.voice_rooms;
drop table if exists public.voice_reports;
drop table if exists public.voice_bans;
drop table if exists public.voice_ids;
select set_config('ol.reason', '移除遊戲內語音（patch-voice-rollback）', true);
delete from public.game_config where k = 'voice';
commit;
notify pgrst, 'reload schema';
-- drop extension if exists pg_net;
-- delete from vault.secrets where name = 'livekit_keys';
