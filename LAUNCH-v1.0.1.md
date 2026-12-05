# v1.0.1 上線流程（郵件、設定、戰鬥彈幕、自動拾取、討伐寶箱第三轉）

## 已完成（2026-12-06）

### 第一批：郵件系統

- 正式資料庫（OLDLAND Survivors 專用專案 `odnhsczwyzajolgubmgg`）已套用郵件相關的 SQL：
  - 新增資料表 `mails`、`mail_batches`；
  - 新增函式 `mail_count`、`mail_list`、`mail_read`、`mail_claim`、`mail_delete`、`gm_mail_scope`、`gm_mail_send`、`gm_mail_log`；
  - 更新 `save_put`（鑽石只能由伺服器發放），以及 `_season_backup`／`_season_reset`（重置時一併備份並清除郵件）。
- 網站推送的是測試版：只有測試員／GM 看得到郵件按鈕與公告視窗的 ✕，GM 面板多了「寄送郵件」與「發送紀錄」。

### 第二批：設定、戰鬥彈幕、自動拾取、討伐寶箱第三轉

- 正式資料庫已套用第二批 SQL：
  - `run_respin` 多了第三個參數 `p_pay`（`'gold'` 或 `'dia'`），舊的兩個參數版本已移除；
  - `_fresh_save` 新存檔會保留 `set`（玩家設定）；
  - `game_config 'loot'` 更新：每個副本多了 `spind`（鑽石轉動價格），並新增 `dia = { on: 'tester', n: 2 }`，目前只有測試員／GM 能用鑽石轉動、轉到第三次。
- 兩批套用的都是 `schema.sql`／`loot.sql` 中有變更的部分，演練確認結果和整份檔案完全相同（函式、欄位、權限、設定都一致）。既有的 4 份存檔不受影響。
- `supabase/schema.sql` 仍然可以整份重複執行。
- 用戶端功能都只對測試員／GM 開放（`V101_PUBLIC = false`）：
  - 城鎮與戰鬥中的設定齒輪（音樂、音效音量，顯示戰鬥彈幕），訪客存在本機，登入玩家存在帳號；
  - 戰鬥中其他玩家的聊天以彈幕顯示；按 Enter 或 💬 暫停並開啟聊天輸入；
  - 打倒最終王後，地上的金幣、裝備、強化石自動飛向玩家；
  - 討伐寶箱最多轉 3 次：第 2 次可付金幣或鑽石，第 3 次只能付鑽石，可隨時「領取並結算」。

## 測試

- `node tools/test-mail.mjs`：郵件功能（63 項）。
- `node tools/test-mail-upgrade.mjs`：從正式版資料庫（`68eda63`）升級的演練（5 項）。
- `node tools/test-spin.mjs`：討伐寶箱付費轉動（37 項）：價格、扣款、重送不重複扣、第三次只收鑽石、`dia` 開關。
- `node tools/test-loot.mjs`：掉落與討伐寶箱（111 項）。

## 正式公開（使用者試玩確認後）

1. `src/game.js`：`V101_PUBLIC` 改成 `true`。
2. `src/loot.js`：`dia.on` 改成 `'all'`，執行 `node tools/gen-loot-sql.mjs`，再到正式資料庫的 SQL Editor 執行產生的 `supabase/loot.sql`（只更新設定，不動存檔）。
3. `src/news.js`：把待公開的 v1.0.1 那筆取消註解，放到 `OL_NEWS` 最前面，並填上日期。
4. `package.json` 版本改成 `1.0.1`，`index.html` 的 `?v=` 加一。
