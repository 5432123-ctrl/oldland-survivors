-- P2-04D GM 團本上線檢查 ②：重置「之後」執行（唯讀）。ok 全部要是 true，有一項不是就不能開服。
-- 證明測試產生的資產、場次、排名都沒有留給正式服的玩家。
begin transaction read only;
with t(n, item, ok, now) as (
    select 1, '已經重置（世代 2）', public._epoch(false) = 2, public._epoch(false)::text
    union all select 2, '沒有任何角色存檔', not exists (select 1 from public.saves), (select count(*)::text from public.saves)
    union all select 3, '沒有團本場次、隊員、每週次數', not exists (select 1 from public.raid_rooms) and not exists (select 1 from public.raid_members) and not exists (select 1 from public.raid_week), (select count(*)::text from public.raid_rooms)
    union all select 4, '沒有通關紀錄（入場資格也清掉了）', not exists (select 1 from public.run_firsts) and not exists (select 1 from public.clear_records) and not exists (select 1 from public.dg_sfirst) and not exists (select 1 from public.runs), (select count(*)::text from public.run_firsts)
    union all select 5, '排行榜是空的', not exists (select 1 from public.rank_board) and not exists (select 1 from public.rank_hist) and not exists (select 1 from public.rank_rec) and not exists (select 1 from public.job_rank), (select count(*)::text from public.rank_board)
    union all select 6, '沒有信件、全服廣播、資產履歷、鑽石帳、經濟彙總', not exists (select 1 from public.mails) and not exists (select 1 from public.world_bc) and not exists (select 1 from public.asset_log) and not exists (select 1 from public.dia_log) and not exists (select 1 from public.econ_daily), (select count(*)::text from public.asset_log)
    union all select 7, '活躍任務、稱號、寵物、魂魄是空的', not exists (select 1 from public.act_week) and not exists (select 1 from public.act_log) and not exists (select 1 from public.title_owned) and not exists (select 1 from public.pets) and not exists (select 1 from public.soul_bank), (select count(*)::text from public.pets)
    union all select 8, '團本服務仍在線、仍由伺服器主持', (select v -> 'srv' -> 'on' ->> 'prod' = 'all' from public.game_config where k = 'raid') and exists (select 1 from public.raid_keys where env = 'prod' and revoked_at is null and last_at > now() - interval '30 seconds'), (select max(last_at)::text from public.raid_keys where env = 'prod')
    union all select 9, 'GM 帳號只剩一個（第二個測試用的權限已收回）', (select count(*) from public.profiles where role = 'gm') = 1, (select count(*)::text from public.profiles where role = 'gm')
    union all select 10, '封測名單 176 筆仍在', (select count(*) from public.cbt_roster) = 176, (select count(*)::text from public.cbt_roster)
)
select * from t order by n;
commit;
