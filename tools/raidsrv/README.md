# 團本伺服器（正式開服優化 P0-15）

團隊首領的戰鬥由這個服務計算，不再由隊員的裝置主持。預設關閉：`game_config 'raid'.srv.on = { prod, beta }`（off｜tester｜all）。

| 檔案 | 用途 |
|---|---|
| `raid-server.mjs` | 主程式：中繼連線、資料庫（`raid_svc`）、分配房間、檢查點接回 |
| `worker.mjs` | 房間執行緒：固定頻率推進、寫檢查點、送戰況 |
| `room.mjs` | 一個房間：首領模擬（`src/raidsim.js`）＋每位隊員的引擎、驗章、結果 |
| `engine.mjs` | 一位隊員的戰鬥引擎：沒有畫面的 `src/game.js`＋`src/raid.js` |
| `raid-key.mjs` | 產生服務金鑰（只印在螢幕，資料庫只存雜湊） |
| `deploy/` | systemd、環境檔範本、監控 |
| `bot.mjs`、`rig.mjs`、`sample.mjs`、`loadtest.mjs` | 只給本機測試：測試玩家、測試台、示範存檔、負載測試 |

- 服務和遊戲用同一份 `src/`：**改到 `game.js`、`raid.js`、`raidsim.js`、`jobadv.js`、`loot.js` 的版本，服務也要換成同一版**（每個環境各放一份），否則畫面和伺服器算的會不同。
- 封包：隊員送 `r/<代號>/p`（房間金鑰簽章，[16]＝個人金鑰簽的輸入），服務送 `r/<代號>/s`。沿用原本的兩個主題，中繼不用改。
- 重新啟動：2 分鐘內的檢查點接回原本的戰鬥（中斷期間時間不走）；接不回來的以失敗結束，不扣次數。

測試：
```
node tools/test-p0-c-sim.mjs      首領模擬和拆分前相同
node tools/test-p0-c-engine.mjs   13 職業、兩隻首領、偽造輸入、離線、重啟（虛擬時間，約 2～5 分鐘）
node tools/test-p0-c-e2e.mjs      資料庫＋中繼＋服務＋隊員的完整流程（實際時間，約 2～3 分鐘）
node tools/test-p0-c-page.mjs     真正的遊戲頁面（要裝 Chrome；--boss lichlord --mobile --shots 資料夾）
node tools/raidsrv/loadtest.mjs 12 95 1 30     房間數 秒數 執行緒 Hz
```

上線順序：主機裝服務（關閉狀態）→ 登記金鑰 → 確認 `raid_keys.last_at` 持續更新 → 用戶端同版發布 → 提高 `raid.cv` → 開 Beta（tester）→ 真人驗收 → 正式站。
