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

## v2（2026-12-20，Beta 演練中）

- 古龍會走動：快照多一個 `b: [x, y, 方向 0–7, 動作, 動作已進行秒數, 動作長度, 目標]`；動作名稱在 `src/wbdef.js` 的 `D.ACT`，障礙物在 `D.OBS`（`[x, y, 半徑, 圖]`，伺服器的古龍與用戶端的走位都避開）。
- 古龍動作圖：`python -I tools/worldboss/build-drg2.py 素材包/世界BOSS/drg/Idle assets/v2/wb`（PixelLab 角色 `0774e7f1-…`）；預覽 `drg-preview.py`。
- 數值：v2 只採用 `'wb'.sim` 的排程欄位（gather、intro、limit、late、cap、bots、botDps），自己的數值放 `'wb'.sim.v2`（因為 Beta 與內測服共用資料庫，而內測服還是 v1.20.0）。Beta 的測試場可以指定 `perHp`。
- VPS：只有 Beta 用新程式——`/opt/oldland-wb-beta`（四個檔案）＋ `/etc/systemd/system/oldland-wb@beta.service.d/v2.conf`（ExecStart 改掛這個資料夾）。int／play 仍是 `/opt/oldland-wb`。換正式版時：把四個檔案放進 `/opt/oldland-wb`、刪掉 drop-in、三個服務分別在沒有場次時重啟。

### v2.1（2026-12-20，Beta ?v=294）

- 吐息：動作圖裡的火焰已經拿掉（`build-drg2.py` 的 `FIRE` 方框＋`unfire`），`drg2.json` 的 `mouth` 是五個方向的嘴（相對腳底）；用戶端 `mouth()` 算出世界座標，`fx_jet` 從嘴接到判定範圍的盡頭。噴火時伺服器每拍把古龍朝向轉到火焰的方向（`brTick`），快照的方向＝火焰。`'br'` 事件第 13、14 個值＝判定半寬（弧度）、是否旋轉噴火。
- 旋轉噴火 `spin`：第二階段起，人散在四周（近身＋遠處 < 全體）才用；冷卻見 `cd0.spin`／`cdk.spin`、傷害 `dmg.spin`。
- 討伐輪次：`wave`（預設 900 秒）一到古龍退回崖邊 `rest`（60 秒）癒合後再戰，`limit`（3275）內打幾次算幾次；休息中傷害不採計。快照 `wv: [第幾次, 開始秒數, wave]`、事件 `wv`／`wvs`／`wwarn`。資料庫 `'wb'.sim2` 只給 Beta（活動時段 limit 3275、最後進場 late 3200），內測服的每週場仍是 `'wb'.sim`。
- 特效：`python -I tools/worldboss/build-vfx.py`（PixelLab vfx_workbench 的匯出 → `assets/v2/wb/fx_*.png`＋`fx.json`）；音效 `assets/audio/wb-*.mp3`、戰場音樂 `wb-dragon.mp3`（BGM 鍵 `wb`）。
- 本機：`/__wb/go?...&wave=100&rest=25` 可以把一次討伐縮短來看輪次。

### 第三階段「滅世龍焰」（龍焰對抗，2026-12-24，Beta ?v=352）

- 規則與數值：`wb-sim.mjs` 的 `SIM_DEF.clash`（資料庫 `'wb'.sim.v2.clash` 可覆寫，`off: 1` 關掉）。模式 `k`（蓄力＋對抗）→ 成功 `s`（虛弱，`vu = -1`）或失敗回 `g`。
- 封包：玩家的狀態封包最後多一格 `[對抗編號, 這一次的累計點擊數]`（有這一格＝頁面支援；沒有的人不計入門檻）。伺服器只收差額，每人每秒最多採計 `rate` 下（緩衝 `burst`），超過 `flag` 下／秒只留 `clash_fast` 紀錄。
- 快照：`cl: [編號, 0 蓄力／1 對抗, 剩幾秒, 進度, 門檻, 人數]`、`cp: [位置, 被採計的次數, …]`；事件 `cl`（開始）、`clr`（結果：成功＝反噬傷害與虛弱秒數；失敗＝灼燒％與次數；都帶抵抗最多的三個人）。
- 用戶端（`src/wb.js` 的 `clash*`）：介面 `#wbClash` 蓋住整個畫面（點哪裡都算）、對抗中原地不動（`rooted()`，game.js 的 `readMove`）、空白鍵改成抵抗（`tapKey()`）、失敗的灼燒走 `wbHurt(pct, 'dot', true)`（固定比例）。
- 本機：`/__wb/go?...&hp12=8000000&die=0&v2={"ph2":0.99,"ph3":0.975,"clash":{"first":6,"cd":26}}` 幾秒內進第三階段；`&tap=0` 機器人不點（看失敗）。
- 測試：`node tools/test-wb-sim.mjs` 的「龍焰對抗」段。

## 聖誕節限定世界 BOSS「黑化聖誕老人（煤心・尼古拉斯）」（2026-12-22，本機完成，尚未部署）

同一支服務、同一套入場／金鑰鏈／頻道／反作弊／存檔點；`wb_events.cfg.boss === 'xmas'` 的場次由 `xmas-sim.mjs` 的 `XmasSim` 模擬（`wb-server.mjs` 的 `simOf(cfg)` 選擇），其他場次仍是 `WbSim`，古龍的行為沒有改動。

| 檔案 | 用途 |
|---|---|
| `xmas-sim.mjs` | 聖誕版模擬：三階段、平安夜鐘聲（四座鐘合作機制）、禮物轟炸、雪橇衝鋒、煤炭雨、壞孩子名單、緞帶冰封；介面和 `WbSim` 相同，另有 `botsTick`（演練同伴） |
| `../../src/xmasdef.js` | 用戶端與服務共用：場地、鐘與障礙物座標、所有招式的判定形狀（`shapes`／`inShape`，伺服器同伴、測試、用戶端同一來源） |
| `../../src/xmasboss.js` | 用戶端戰場（`window.OLXmasBoss`，由 `src/wb.js` 建立並轉接；`index.html` 要在 `wb.js` 之前載入 `xmasdef.js`、`xmasboss.js`） |
| `build-xb.py` | `python tools/worldboss/build-xb.py <原始檔資料夾>`：把 PixelLab 的動畫幀、場景物件、音效、音樂整理成 `assets/v2/xb/`、`assets/audio/xb-*.mp3`（進場前才載入，不進開頁的素材包） |
| `../test-xmas-sim.mjs` | 模擬測試：設定隔離、20／50 人時間與快照大小、不敲鐘、1／3 人、反作弊、遲到、重啟接回、演練同伴、安全面積 |

- **VPS 服務要複製的檔案（同一層）**：`wb-server.mjs`、`wb-sim.mjs`、`xmas-sim.mjs`、`wbdef.js`、`xmasdef.js`、`net.js`。比古龍多 `xmas-sim.mjs`、`xmasdef.js` 兩個；少了其中一個服務會起不來。
- 設定：`XmasSim` 只採用場次 cfg 的 `gather／intro／limit／late／bots／minN／hpN／hpExp`；生命基準用自己的預設（每人 90 萬、20 人 1800 萬），cfg 有 `xPerHp` 才覆蓋（`xBotDps` 同理），其餘聖誕參數可用 `cfg.x = {…}` 覆蓋。古龍的 `sim.v2.*` 不會套到聖誕場。
- 一場＝集結＋登場＋一次討伐（預設 15 分鐘），沒有輪次。結算 `result` 多了 `boss:'xmas'`、`storm:[煤暴次數, 成功次數]`，rows 多 `bell`（敲響鐘的次數）；獎勵由資料庫直接發（不產生 `wb_rewards`，用戶端不呼叫 `wb_claim`）。
- 快照比古龍多的欄位：`bs:'x'`；煤暴中 `bl`（四座鐘進度）、`bw`（剩餘秒）、`bn`（每座需要人數）、`bk`（要敲響幾座）、`bc`（各鐘目前人數）；`vu`（震暈易傷）、`en`（狂怒）、`sn`（下次煤暴倒數，最後 12 秒）。50 人平均約 1.2KB，和古龍相當。
- 本機：`node tools/worldboss/wb-dev.mjs` 後 `GET /__wb/go?boss=xmas&in=20&gather=30&bots=24[&intro=25&limit=900&xperhp=300000&xbotdps=1500]`（用服務內的演練同伴，不開外部機器人；`xperhp` 調小可以幾分鐘打完）。

## VPS 上的服務（Beta）——2026-12-20 創辦人同意後安裝

服務和 mosquitto 在同一台主機，直接連本機入口（`ws://127.0.0.1:9011`，mount_point `int/`），**不改 mosquitto、Caddy 的設定，不碰 LiveKit 與 n8n**。主題形狀沿用團本的 `r/<代號>/p|s`，流量保護外掛原本就放行。用 `node:22-alpine` 容器執行（主機不安裝 Node）：記憶體上限 256 MB、CPU 半顆、唯讀檔案系統、不帶任何權限（`--cap-drop ALL`）。

| 位置 | 內容 |
|---|---|
| `/opt/oldland-wb/` | `wb-server.mjs`、`wb-sim.mjs`、`wbdef.js`、`net.js`（四個檔案同一層）、`oldland-wb-mon.sh` |
| `/etc/oldland-wb/beta.env`（600） | `WB_DB`、`WB_ANON`（publishable key，和 `src/config.js` 相同）、`WB_MQTT`、`WB_BASE`——沒有機密 |
| `/etc/oldland-wb/beta.key`（600） | `WB_KEY=…`：**只由經營者的電腦寫入**（見下），AI 不讀取 |
| `/etc/systemd/system/oldland-wb@.service` | `deploy/oldland-wb@.service`；沒有金鑰檔就不啟動 |
| `/var/lib/oldland-wb/` | 戰鬥中的存檔點（每 2 秒；服務被重啟時 4 分鐘內接回同一場）與監控的狀態 |
| `/etc/cron.d/oldland-wb` | 每 2 分鐘跑 `oldland-wb-mon.sh`：服務沒在跑、或紀錄出現 `ALERT` 才送 Telegram |

金鑰（經營者在自己的終端機執行一次；金鑰不顯示、不存在電腦上、不經過 AI 對話）：

```
node tools/worldboss/wb-key.mjs beta --install root@<VPS>
```

它把金鑰經 SSH 直接寫進 VPS 的 `beta.key`，並把資料庫登記用的那一行（只有 SHA-256 雜湊，不是機密）寫到 `tools/worldboss/key-insert-beta.sql`（不進 Git）。把那一行套到內測服專案的 SQL Editor 後：`systemctl enable --now oldland-wb@beta`，再把 `game_config 'wb'.on.beta` 改成 `tester`。

更新程式：複製四個檔案到 `/opt/oldland-wb/` → `systemctl restart oldland-wb@beta`（戰鬥中重啟會接回同一場，但還是避開活動時間）。
看紀錄：`journalctl -u oldland-wb@beta -f`。每 10 秒一行：狀態、人數、收發量、每次模擬耗時。
停用：`systemctl disable --now oldland-wb@beta`；把 `on.beta` 改回 `off`。換金鑰：再跑一次上面的指令、套用新的那一行、撤銷舊的、重啟服務。

### Beta 測試場與演練同伴

Beta 的測試玩家／GM 在村莊的血月預告卡上可以「排一場測試場」（`wb_test`）。測試場會帶 `game_config 'wb'.testBots` 位**演練同伴**（目前 35）：由服務自己扮演的玩家，會輸出、拉鎮龍弩、倒地與重生，讓一個人也看得到多人討伐的畫面。它們不在資料庫的名單上，結算時不會產生任何獎勵；真的玩家被分到同一個位置時同伴會讓位。每週的正式場次沒有同伴。

## 出事的時候

| 狀況 | 現在的行為 |
|---|---|
| 服務開場前沒有在跑 | 裂隙不會打開（`wb_join` 回「正在成形」）；5 分鐘後場次作廢，沒有人有損失 |
| 戰鬥中服務當掉或被重啟 | systemd 5 秒內重啟，讀存檔點接回同一場（玩家看到幾秒「戰場訊號中斷」，貢獻都還在；重啟那幾秒戰鬥時間不走），並送 Telegram。超過 4 分鐘沒接回：場次 5 分鐘後作廢，**這一場沒有獎勵**（補償由創辦人決定） |
| 資料庫暫時連不上 | 戰鬥照打；結算每幾秒重試（約 6 分鐘），還是失敗就送 Telegram；服務重啟後會再送一次（資料庫只收一次） |
| 營運把場次作廢 | 服務 10 秒內停止這一場 |
| 中繼斷線 | 用戶端與服務各自重連；斷線期間的傷害是累計值，重連後補上（單次上限照算） |

## v3 全面重整（2027-01-01，Beta ?v=403，T-W08）

- 模擬 `wb-sim.mjs`：速度與施招 200%、單一弱點（`wk`）、血月護鱗與生命門檻（`gate`）、月石共鳴（`rs`）、藥水霜化（`frost`，伺服器不計藥水）、血月侵蝕（封包 `a[12]`）、30 秒自動復活（`revSec`）、全滅（`wipe`）。數值在 `SIM_DEF`，資料庫 `'wb'.sim.v2` 可覆寫。
- 前後比較與情境：`node tools/worldboss/sim-v3.mjs`；測試 `node tools/test-wb-sim.mjs`。
- 專屬掉落：`schema.sql` 的 `@wbx` 段；更新檔 `node tools/gen-patch-wbx.mjs`（含 PGlite 演練）；測試 `node tools/test-wbx.mjs`。開關 `'wb'.ex.on`，Beta 驗收機率 `'wb'.ex.bp`（`release-wbx-beta.sql`／`-rollback.sql`）。
- 寵物圖集：`python -I tools/pet_sheet_fly.py`（素材只有一組拍翅動畫，待機與移動共用）。
- VPS：Beta 用 `/opt/oldland-wb-beta`（`wb-server.mjs`、`wb-sim.mjs`、`wbdef.js`、`net.js`）；int／play 仍是 `/opt/oldland-wb` 的舊版。
- 驗收報告：`AI自我開發/世界BOSS重整/血月古龍全面重整-驗收報告-2027-01-01.md`。

### 2027-01-01 v3 正式上線

v2.2.0、?v=404 三套環境；`/opt/oldland-wb`（int／play 共用）與 `/opt/oldland-wb-beta` 都是 v3，舊版在 `/root/wb-prod-bak-20270101`。發布設定 `supabase/release-wbx.sql`（還原 `release-wbx-rollback.sql`），預演 `tools/test-release-wbx.mjs`。
