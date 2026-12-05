-- OLDLAND Survivors — 封測換版：所有玩家的角色資料重新開始（資料重置）
-- 在 Supabase SQL Editor 一段一段執行（選取那一段再按 Run），不要整份一次跑。
--
-- 整合後的執行順序（v1.0.0 封閉測試）：
--   A. supabase/schema.sql 全部執行（資料重置、JOB 伺服器結算、新帳號規則；可重複執行，不刪資料）
--   B. supabase/loot.sql 全部執行（掉落表＋JOB 參數與各職業技能節點花費；改過 src/loot.js 要先跑 node tools/gen-loot-sql.mjs）
--   C. 這個檔案的 ①（看狀態）→ ②（手動備份，記下 snap）
--   D. 確認後：③ 正式重置（世代 1 → 2）
--   E. ⑤ 把嚴格模式開給所有人（封測期間：掉落、金幣、JOB 全由伺服器結算；新帳號不能帶進本機進度）
--   F. 更新網站：src/config.js 的 epoch 改成 2，連同公開設定一起部署（流程見 README「封測換版重置」）
--
-- 會清除：角色名稱、雲端存檔（金幣、等級、裝備、背包、技能、JOB、討伐紀錄）、存檔備份、副本場次、首通紀錄、最速通關紀錄（勇者榜與討伐委託的紀錄）。
-- 會保留：Google 帳號、GM／測試玩家資格（profiles.role）、停權狀態、預先授權（role_grants）、營運紀錄（audit_log）。
-- 重置後世代 +1：舊的本機快取、訪客存檔、沒關的舊分頁、舊版用戶端都不能再寫回雲端或轉移成新角色。

-- ① 看目前的狀態（世代與各資料表筆數）
select (select v from public.game_config where k = 'epoch') as epoch,
       (select count(*) from auth.users) as accounts,
       (select count(*) from public.profiles where role in ('gm', 'tester')) as gm_and_testers,
       (select count(*) from public.saves) as saves,
       (select count(*) from public.save_backups) as save_backups,
       (select count(*) from public.runs) as runs,
       (select count(*) from public.run_firsts) as run_firsts,
       (select count(*) from public.clear_records) as clear_records;

-- ② 先單獨備份一次（不清除任何資料，可以重複執行）。記下回傳的 snap 編號
select public._season_backup('重置前手動備份');

-- ③ 正式重置（不可逆，確認後才執行）。確認字串是 'RESET EPOCH ' + ① 看到的世代，例如目前是 1 就輸入 'RESET EPOCH 1'。
--    同一個交易裡會再自動備份一次，然後清除、世代 +1。字串不對會直接報錯，什麼都不會動。
-- select public._season_reset('RESET EPOCH 1');

-- ④ 重置後：把 src/config.js 的 epoch 改成新的世代（例如 2）並更新網站，訪客與本機的舊存檔就會在玩家下次開啟遊戲時自動封存、重新開始。

-- ⑤ 嚴格模式開給所有人（原本只有測試玩家與 GM）。之後每個帳號的掉落、金幣、JOB 都只能由伺服器發放：
-- update public.game_config set v = '"all"'::jsonb, updated_at = now() where k = 'loot_strict';
-- 確認：select v from public.game_config where k in ('epoch', 'loot_strict');

-- ── 查詢與還原（需要時）──
-- 各次備份的內容：
--   select snap, ep, note, tbl, count(*), min(at) from backup.season_snapshot group by 1, 2, 3, 4 order by 1, 4;
-- 某位玩家在某次備份裡的存檔：
--   select row from backup.season_snapshot where snap = <編號> and tbl = 'saves' and row ->> 'user_id' = (select id::text from auth.users where email = '<信箱>');
-- 只還原一位玩家的舊存檔（例如客服補償；存檔會蓋上目前的世代）：
--   insert into public.saves (user_id, data, rev)
--       select (row ->> 'user_id')::uuid, (row -> 'data') || jsonb_build_object('ep', public._epoch(false)), 1
--       from backup.season_snapshot where snap = <編號> and tbl = 'saves' and row ->> 'user_id' = '<user id>'
--   on conflict (user_id) do update set data = excluded.data, rev = public.saves.rev + 1, updated_at = now();
