# 世界 BOSS「血月降臨」（PLAN-006）——伺服器服務與開發工具

50 人同場討伐血月古龍。和團本（一位玩家當主控、每人每秒互送 8 次）不同，古龍由**伺服器服務**決定一切：生命、階段、部位、出招、鎮龍弩、救援、勝負與貢獻。50 人的中繼流量約是團本做法的 1/30（每人每秒收 8 份快照、送 6 份自己的狀態）。

```
玩家瀏覽器（src/wb.js）──自己的狀態 r/<進場代號>/p（每秒 6 次，每人各自簽章）──▶ mosquitto（原有的大廳中繼，不改設定）
        ▲                                                                              │
        └────────── 快照 r/<出場代號>/s（每秒 8 份，金鑰鏈簽章）◀── wb-server.mjs（這個服務）
                                                                                       │ HTTPS＋專用金鑰（x-ol-wb-key）
玩家瀏覽器 ──wb_info／wb_join／wb_claim──▶ Supabase（排程、進場、結算、獎勵；supabase/schema.sql 的 @wb 段落）◀── wb_svc ──┘
```

| 檔案 | 用途 |
|---|---|
| `wb-sim.mjs` | 古龍的模擬（純邏輯，不碰網路）：三階段、部位破壞、升空與鎮龍弩、血月審判、心臟、救援、貢獻與評價、傷害上限 |
| `wb-server.mjs` | 服務本體：排程（問資料庫下一場）→ 開場 → 每秒 8 次模擬並發快照 → 結算交給資料庫 |
| `../../src/wbdef.js` | 用戶端與服務共用：場地座標、封包簽章（瀏覽器與 Node 都載入這一份） |
| `wb-bots.mjs` | 機器人玩家（壓力與流程測試） |
| `wb-dev.mjs` | 本機整合環境：測試後台＋中繼＋服務＋遊戲網頁一個指令起來 |
| `wb-key.mjs` | 產生服務金鑰（只顯示在執行的那個終端機） |
| `cut-dragon.py`、`art/` | 古龍母圖切成圖層（身體、頭、左右翼、尾、發光、斷角／折翼） |
| `deploy/` | VPS 安裝用的 systemd 單元 |

## 信任邊界

- **快照**：金鑰鏈簽章（每份快照用下一把金鑰簽、同時公開上一把；錨點由 `wb_join` 交給進場的人）。場內的人拿得到主題名稱，但偽造不了快照；晚到的、金鑰已公開的封包一律不收。
- **玩家的狀態**：每人一把金鑰（資料庫與服務各自從場次密鑰算出，不經過其他玩家），別人冒充不了。
- **傷害**：用戶端送「對各部位的累計傷害」，服務只收差值，並套上限（全場中位數 × 4，另有下限與絕對上限）；超出的部分不採計並留紀錄（`flags`）。倒地、位置、鎮龍弩、救援都由服務判定。**玩家受到的傷害由自己的用戶端照預警圈判定**（和全遊戲一樣）——能做到的作弊是「自己不會倒」，換不到額外獎勵（獎勵看貢獻分級與伺服器擲骰）。
- **獎勵**：只在資料庫擲、只擲一次（`_wb_settle`），領取只一次（`wb_claim`，含單一操作權檢查）。服務交出的結果以「位置代號」對回帳號，不採信結果裡的帳號。
- **服務金鑰**：資料庫只存 SHA-256；金鑰屬於哪一站（beta／prod）由金鑰決定。外洩時 `update public.wb_keys set revoked_at = now() where label = '…'`。

## 本機開發

```
node tools/worldboss/wb-dev.mjs            # http://localhost:5391/beta/
#  登入（Google 登入＝本機測試帳號）→ 建角色 → 進村莊，然後：
#  GET /__wb/go?in=25&gather=15&bots=49[&perhp=40000]   排一場測試場＋49 個機器人（perhp 調小可以幾分鐘打完）
#  GET /__wb/log                                         看服務與機器人的輸出
node tools/test-wb-sim.mjs [人數] [每人每秒傷害]   # 模擬快轉：節奏、分級、作弊上限
node tools/test-wb.mjs                              # 資料庫（PGlite）：排程、進場、結算、領獎
```

## 安裝到 VPS（Beta）——要先取得創辦人同意

服務和 mosquitto 在同一台主機，直接連本機入口（`ws://127.0.0.1:9011`，mount_point `int/`），**不改 mosquitto、Caddy 的設定，不碰 LiveKit 與 n8n**。主題形狀沿用團本的 `r/<代號>/p|s`，流量保護外掛原本就放行。

1. 金鑰（在創辦人自己的終端機，不經過 AI 對話）：`node tools/worldboss/wb-key.mjs beta` → 把印出來的 `insert` 貼到內測服專案的 SQL Editor；`WB_KEY=…` 那一行放進 VPS 的 `/etc/oldland-wb/beta.env`（`chmod 600`）。同一個檔案再加兩行：`WB_DB=https://<專案代號>.supabase.co`、`WB_ANON=<publishable key，和 src/config.js 相同>`。
2. 程式：把 `tools/worldboss/wb-server.mjs`、`wb-sim.mjs`、`src/wbdef.js`、`src/net.js` 複製到 `/opt/oldland-wb/`（四個檔案放同一層）。
3. 服務：`deploy/oldland-wb@.service` → `/etc/systemd/system/`，`systemctl enable --now oldland-wb@beta`（用 node:22-alpine 容器執行，和 tools/mqtt 的測試一樣；主機不必安裝 Node）。
4. 開關：`game_config 'wb'.on.beta` 改成 `tester`（patch-wb 套用後我們先設成 `off`，服務裝好才打開）。
5. 看紀錄：`journalctl -u oldland-wb@beta -f`。每 10 秒一行：狀態、人數、收發量、每次模擬耗時。

停用：`systemctl disable --now oldland-wb@beta`；把 `on.beta` 改回 `off`。

## 出事的時候

| 狀況 | 現在的行為 |
|---|---|
| 服務開場前沒有在跑 | 裂隙不會打開（`wb_join` 回「正在成形」）；5 分鐘後場次作廢，沒有人有損失 |
| 戰鬥中服務當掉 | 玩家看到「戰場訊號中斷」；場次 5 分鐘後作廢，**這一場沒有獎勵**（補償由創辦人決定）。待辦：接 Telegram 通報 |
| 資料庫暫時連不上 | 戰鬥照打；結算每幾秒重試（約 6 分鐘） |
| 營運把場次作廢 | 服務 10 秒內停止這一場 |
| 中繼斷線 | 用戶端與服務各自重連；斷線期間的傷害是累計值，重連後補上（單次上限照算） |
