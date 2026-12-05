# v1.0.1 郵件系統上線流程

## 已完成（2026-12-06）

- 正式資料庫（OLDLAND Survivors 專用專案 `odnhsczwyzajolgubmgg`）已套用郵件相關的 SQL：
  - 新增資料表 `mails`、`mail_batches`；
  - 新增函式 `mail_count`、`mail_list`、`mail_read`、`mail_claim`、`mail_delete`、`gm_mail_scope`、`gm_mail_send`、`gm_mail_log`；
  - 更新 `save_put`（鑽石只能由伺服器發放），以及 `_season_backup`／`_season_reset`（重置時一併備份並清除郵件）。
- 套用的是 `schema.sql` 中有變更的部分。演練確認結果和整份 `schema.sql` 完全相同（函式、欄位、索引、權限都一致）。既有的 4 份存檔不受影響。
- `supabase/schema.sql` 仍然可以整份重複執行。
- 網站推送的是測試版：只有測試員／GM 看得到郵件按鈕與公告視窗的 ✕，GM 面板多了「寄送郵件」與「發送紀錄」。

## 測試

- `node tools/test-mail.mjs`：郵件功能（63 項）。
- `node tools/test-mail-upgrade.mjs`：從正式版資料庫（`68eda63`）升級的演練（5 項）。

## 正式公開（使用者試玩確認後）

1. `src/game.js`：`V101_PUBLIC` 改成 `true`。
2. `src/news.js`：把「待公開：v1.0.1 郵件系統」那筆取消註解，放到 `OL_NEWS` 最前面，並填上日期。
3. `package.json` 版本改成 `1.0.1`，`index.html` 的 `?v=` 加一。

不需要再執行 SQL。
