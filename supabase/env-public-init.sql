-- OLDLAND 公開測試服（play.oldland.tw）資料庫初始化（三套環境，2026-12-16）
-- 只在「公開測試服專用」的全新 Supabase 專案執行，順序：schema.sql → loot.sql → 這個檔案。可重複執行。
-- 不要在內測服／Beta 開發服共用的專案（odnhsczwyzajolgubmgg）執行：下面第一段會擋下已經有玩家存檔的資料庫。
--
-- 做三件事：
--   1. 標記這套資料庫是單一站台（game_config 'site' = "single"）：beta 標頭一律當正式站（_client），
--      測試補給、Beta 專屬功能、測試錢包、Beta 市集在這套資料庫完全用不到（GM 帳號也一樣）。
--   2. 把功能開關設成和內測服的正式站一致（2026-12-16 唯讀比對內測服的設定雜湊；tools/test-env-public.mjs 驗證：除了下面列出的差異與用不到的 beta 欄位，逐鍵相同）。
--      刻意不同的：
--        voice.on.prod = off —— 語音伺服器（LiveKit）的房間名稱沒有分環境，直接開會和內測服的玩家進同一間酒館；
--                               等伺服器加上房間命名空間、經營者把 LiveKit 金鑰放進這個專案的 Vault 後再開（待辦 T-J03）。
--        quest.since.prod    —— 這套資料庫開始發新手任務獎勵的時間＝初始化當下（所有帳號都是之後才建立的）。
--        epoch               —— 1（新資料庫的第一個世代；用戶端 env/public.config.js 的 epoch 也是 1）。
--        raid.cv             —— 233（v1.18.4 的團本最低用戶端版本）。
--        obs_rel             —— 不建立（內測服各版本的觀察期紀錄，和這套資料庫無關）。
--   3. 開服閘門：建立一筆「進行中的停機維護」。一般玩家只會看到維護畫面（伺服器 _ops_gate 強制，不是只藏按鈕），GM 可以進遊戲驗證。
--      預計恢復時間只是顯示給玩家看的，時間到了不會自動開放；由經營者在 GM 管理 → 全服重啟／停機維護按「結束維護」才開放。
--
-- 沒有帶過來的：玩家帳號、存檔、角色名單（role_grants）、GM／測試帳號、信件、攤位、重啟紀錄、營運事件、備份角色與排程。
-- 第一位 GM：經營者用 Google 登入一次之後，在這個專案的 SQL Editor 執行 schema.sql〈第一位 GM〉那一句（或先寫 role_grants）。

do $$ begin
    if not exists (select 1 from public.game_config where k = 'site' and v = '"single"'::jsonb)
       and (exists (select 1 from public.saves) or exists (select 1 from public.restarts)) then
        raise exception '這套資料庫已經有玩家存檔或重啟紀錄，不是全新的公開測試服資料庫：停止（不要在內測服的專案執行）';
    end if;
end $$;

begin;
select set_config('ol.reason', '公開測試服資料庫初始化（三套環境，2026-12-16）', true);
select set_config('ol.actor', 'tool', true);

-- 1. 單一站台
insert into public.game_config (k, v) values ('site', '"single"'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();
-- 語音房名前綴（2026-12-16）：LiveKit 和內測服共用一台，房名加 pub- 才不會和內測服的 prod-tavern 串房（_voice_lk）
update public.game_config set v = jsonb_set(v, '{ns}', '"pub"'), updated_at = now() where k = 'voice' and (v ->> 'ns') is distinct from 'pub';
-- 營運通知（Telegram）標題用的環境名稱：和內測服共用同一個 Telegram 時分得出是哪一套（_ops_tg_send）
insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();

-- 2. 功能開關（和內測服正式站一致；beta 那一格在這套資料庫用不到，寫成 off）
update public.game_config set v = '"all"'::jsonb, updated_at = now() where k = 'loot_strict' and v is distinct from '"all"'::jsonb;
update public.game_config set v = jsonb_set(v, '{exec}', '"all"'::jsonb), updated_at = now() where k = 'assets' and v ->> 'exec' is distinct from 'all';
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"off"}'::jsonb), updated_at = now()
    where k in ('tf', 'awk', 'bless', 'friend', 'ng') and v -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb;
insert into public.game_config (k, v) values ('peek', '{"on":{"prod":"all","beta":"off"}}'::jsonb) on conflict (k) do update set v = excluded.v, updated_at = now();
-- 絕境覺醒：自然觸發關閉、GM 傳奇事件開放（和內測服正式站相同）
update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), '{gm}', '{"prod":"on","beta":"off"}'::jsonb), updated_at = now()
    where k = 'awaken' and (v -> 'on' is distinct from '{"prod":"off","beta":"off"}'::jsonb or v -> 'gm' is distinct from '{"prod":"on","beta":"off"}'::jsonb);
-- 擺攤：正式站所有玩家
update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"off"}'::jsonb), '{env}', '["prod"]'::jsonb), updated_at = now()
    where k = 'stall' and (v -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb or v -> 'env' is distinct from '["prod"]'::jsonb);
-- 新手任務：開放，獎勵只發給初始化之後建立的帳號（since 只在第一次寫入）
update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"off"}'::jsonb), '{since}',
        jsonb_build_object('prod', coalesce(v -> 'since' ->> 'prod', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')))), updated_at = now()
    where k = 'quest' and (v -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb or v -> 'since' ->> 'prod' is null or v -> 'since' ? 'beta');
-- 團本：開放、招募卡、無獎勵挑戰、最低用戶端版本 233
update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"off"}'::jsonb), '{rec,on}', '{"prod":"all","beta":"off"}'::jsonb),
        '{norw,on}', '{"prod":"all","beta":"off"}'::jsonb), '{cv}', jsonb_build_object('prod', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), 233), 'beta', greatest(coalesce((v -> 'cv' ->> 'prod')::integer, 0), 233))), updated_at = now()
    where k = 'raid' and (v -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb or v -> 'rec' -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb
        or v -> 'norw' -> 'on' is distinct from '{"prod":"all","beta":"off"}'::jsonb or coalesce((v -> 'cv' ->> 'prod')::integer, 0) < 233);
-- 語音：這套資料庫先關閉（見檔頭）
update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"off","beta":"off"}'::jsonb), updated_at = now()
    where k = 'voice' and v -> 'on' is distinct from '{"prod":"off","beta":"off"}'::jsonb;

-- 3. 開服閘門：進行中的停機維護（只在這套資料庫還沒有任何重啟紀錄時建立一次；結束之後重跑這個檔案不會再關一次）
insert into public.restarts (ch, at, reason, msg, min_v, lock_s, maint_eta)
    select 'prod', now(), '封閉測試準備中', '封閉測試尚未開放，請留意官方網站的開放時間。', 0, 0, timestamptz '2026-12-18 20:00:00+08'
    where not exists (select 1 from public.restarts);
commit;

-- 結果（核對用）
select (select v from public.game_config where k = 'site') as site,
       (select string_agg(k || '=' || coalesce(v -> 'on' ->> 'prod', v #>> '{}'), ' ' order by k) from public.game_config
            where k in ('tf', 'awk', 'bless', 'friend', 'ng', 'peek', 'awaken', 'stall', 'quest', 'raid', 'voice', 'loot_strict', 'epoch')) as switches,
       public._maint_now('prod') as gate,
       (select count(*) from public.profiles) as profiles, (select count(*) from public.saves) as saves;
