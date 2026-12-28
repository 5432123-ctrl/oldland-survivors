-- 正式開服設定・開發線 E（營運管理：P0-09／P0-10／P0-17／P0-19）。
-- 只準備、尚未執行：正式開服前由上線流程在公開測試服的資料庫執行（在 schema.sql 套用之後）。可以重複執行，結果相同。
-- 這些設定寫在這裡而不是 schema.sql，是因為線上已經有的設定不會被 schema.sql 的 on conflict do nothing 改掉。

-- 1. 自動狩獵不限時（P0-09、P0-10）：所有玩家開放、所有玩家不限時。
--    不限時的狀態下：每日免費額度不扣、用戶端不顯示剩餘時間與月卡；倒下、背包滿、藥水用完、場數與時間上限等停止條件照舊；
--    只有通關過的副本・難度才能自動狩獵的規則照舊（run_firsts）。
--    free_s（每日免費秒數）與 card（月卡天數、鑽石）保留原值不動：月卡不販售、不發放；要不要連每日鑽石一起停用待裁定。
update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', coalesce(v -> 'on', '{}'::jsonb) || '{"prod":"all"}'::jsonb), '{unl}', coalesce(v -> 'unl', '{}'::jsonb) || '{"prod":"all"}'::jsonb) where k = 'hunt';

-- 2. 分級保存（P0-19）：明細至少 180 天、結算完的場次 3 天後搬到封存。batch 與容量警示門檻是工程暫定值（待裁定）。
--    db_mb 對應目前的資料庫磁碟規劃（警示＝4 GB、注意＝6 GB、重大＝7.2 GB；方案調整後一起改）。
insert into public.game_config (k, v) values ('retain', '{"hot_days":3,"run_days":180,"obs_days":180,"hunt_days":180,"raid_days":180,"pvp_days":180,"batch":5000,"db_mb":[4096,6144,7372]}'::jsonb)
    on conflict (k) do update set v = excluded.v || (public.game_config.v - array['run_days', 'obs_days', 'hunt_days', 'raid_days', 'pvp_days']);

-- 3. 高嚴重度資產異常推播：每小時最多幾則（工程暫定 4，待裁定）。已停用的 keep_days（白綠裝履歷 90 天）拿掉，避免誤會
update public.game_config set v = (v - 'keep_days') || jsonb_build_object('push_h', coalesce(v -> 'push_h', '4'::jsonb)) where k = 'assets';

-- 執行後的核對（只讀）
select k, v from public.game_config where k in ('hunt', 'retain', 'assets') order by k;
