# v1.0.0 封閉測試上線流程

所有 SQL 都在 Supabase（OLDLAND Survivors 專用專案，不是自由人主站）的 **SQL Editor** 執行。

## 已上線（2026-12-05）

- 正式資料庫：已套用 `schema.sql`＋`loot.sql`（commit `68eda63`），備份 snap 1，已重置到世代 2，`loot_strict = 'all'`；GM 帳號保留。
- 網站：commit `68eda63`（`?v=44`），v1.0.0 公告、Google 登入、四大職業、亡骨墓穴、文老爸都已開放。
- 上線檢查：訪客進入、建立角色（弓手）、進入戰鬥都正常。

## 上線前狀態（2026-12-05）

- 網站（GitHub Pages）：已更新到 commit `37bc31b`（`?v=43`），公開設定都還是關的，一般玩家看到的仍是 v0.8.1。
- 正式資料庫：還停在 `fa3b909` 的版本（帳號、角色名稱、更名卷軸）。掉落、強化、場次、紀錄、JOB 結算、資料重置的函式都還沒建立。
- 新網站在舊資料庫上也能正常運作：測試玩家的掉落與 JOB 會自動改成本機計算，等資料庫更新後就自動改由伺服器結算。
- 升級演練：`node tools/test-upgrade.mjs` 從 `fa3b909` 的資料庫放入玩家資料，再套用現在的 SQL，24 項全部通過。

## 第一階段：更新資料庫（不刪角色，現在就可以做）

| 順序 | 檔案 | 怎麼執行 |
|---|---|---|
| 1 | `C:\Users\FANG\Desktop\Project\OLDLAND-Survivors\supabase\schema.sql` | 整份貼上 → Run |
| 2 | `C:\Users\FANG\Desktop\Project\OLDLAND-Survivors\supabase\loot.sql` | 整份貼上 → Run |
| 3 | `C:\Users\FANG\Desktop\Project\OLDLAND-Survivors\supabase\reset-season.sql` 的 **①** | 只選取 ① 那段 → Run（看世代與筆數） |
| 4 | 同一個檔案的 **②** | 只選取 ② 那段 → Run（手動備份，記下回傳的 `snap` 編號） |

注意：

- `schema.sql` 可以重複執行，不會刪掉角色、帳號或存檔。
- 但 `schema.sql` 會整理一次舊存檔，每份存檔改動前都會先備份：
  - 移除已下架的初心者裝備（補給箱保留）；
  - 已移除的紅色藥水每瓶換成 20 金幣。
- `loot.sql` 會寫入掉落表、JOB 參數與各職業技能節點的花費。
- 執行完第一階段後，嚴格模式（伺服器結算）只套用在測試玩家與 GM，一般玩家不受影響。

執行完告訴我，我會確認新函式都已上線，再用測試帳號在正式站試一輪。

## 第二階段：正式重置與開放（等你確認後才執行）

建議找一段人少的時間，以下步驟一次連續做完。

| 順序 | 誰做 | 內容 |
|---|---|---|
| 5 | 你 | `reset-season.sql` 的 **③**：`select public._season_reset('RESET EPOCH 1');`（不可逆；同一個交易裡會再自動備份一次） |
| 6 | 你 | `reset-season.sql` 的 **⑤**：`update public.game_config set v = '"all"'::jsonb, updated_at = now() where k = 'loot_strict';` |
| 7 | 我 | 推送 v1.0.0 公開版本（內容見下方） |
| 8 | 我 | 驗證：正式站一般玩家畫面、測試帳號完整試玩一輪 |

第 7 步的公開版本會改這些：

- `src/config.js`：`epoch: 2`、`accountsPublic: true`。
- `src/game.js`：
  - 以下公開設定全部改成 `true`：`GEAR_PUBLIC`、`ENH_PUBLIC`、`DIFF_PUBLIC`、`JOB_PUBLIC`、`EXP_PUBLIC`、`CREATE_PUBLIC`、`CLASS_PUBLIC`；
  - 亡骨墓穴改成 `open: true` 並拿掉 `test`；
  - 登入畫面的「訪客進度之後登入可以一併轉移到帳號」改成「訪客進度只存在這台裝置，無法轉移到帳號」。
- `src/news.js`：取消 v1.0.0 公告的註解，放到最前面，並填上公開日期。
- `package.json` 的版本改成 `1.0.0`，`index.html` 的快取編號 `?v=` 加一。

## 開放前需要你決定

- 文老爸（`WEN_PUBLIC`）：要不要一起開放？要的話公告也要加一行。
- 測試玩家資格：
  - 測試玩家可以無限次領「測試補給」（每次 50,000 金幣、300 顆強化石、試煉裝備）。
  - 封測玩家請維持一般玩家身分，只把內部人員設成測試玩家或 GM，否則封測數據會失真。

## 出問題時

- 單一玩家需要補回舊資料：照 `reset-season.sql` 最下方的還原語法，從備份還原。
- 網站要退回上一版：`git revert` 公開版本的 commit 再推送即可。資料庫不需要退回，舊版網站在新資料庫上也能運作。
- 暫時關閉嚴格模式：`update public.game_config set v = '"tester"'::jsonb where k = 'loot_strict';`

## 驗證工具

- `node tools/test-upgrade.mjs`：從正式資料庫目前的版本升級。
- `node tools/test-job.mjs`：JOB 伺服器結算。
- `node tools/test-reset.mjs`：備份與重置。
- `node tools/test-loot.mjs`：掉落、結算與存檔檢查。少數掉落機率項目是小樣本抽樣，偶爾會失敗，重跑通常就會過。
