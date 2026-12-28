# 自架 MQTT（mqtt.oldland.tw）

大廳的位置、聊天、廣播提示、觀戰、團本同步用的訊息中繼。2026-12-16 起取代公共 broker（emqx／hivemq）。待辦 T-J09、手冊〈八〉。

```
玩家瀏覽器 ──wss://mqtt.oldland.tw/int?t=<登入憑證>──▶ Caddy（HTTPS）
                                                     ├─ forward_auth ▶ oldland-mqtt-auth（127.0.0.1:9100：ES256 簽章、發行者、到期、網頁來源、每 IP 限速）
                                                     └─ 通過 ▶ mosquitto 127.0.0.1:9011（mount_point int/）　／pub ▶ 9013（pub/）
cron 每 5 分鐘 ▶ oldland-mqtt-mon.sh ▶ /var/log/oldland-mqtt-mon.log，異常送 Telegram
```

| 檔案 | 放到 VPS |
|---|---|
| `oldland.conf` | `/etc/mosquitto/conf.d/oldland.conf` |
| `oldland-game.acl`、`oldland-mon.acl` | `/etc/mosquitto/`（owner mosquitto、600） |
| `auth.json` | `/etc/oldland-mqtt/auth.json`（只有專案代號與網站來源，沒有密鑰） |
| `oldland-mqtt-auth.py`、`oldland-mqtt-mon.sh` | `/opt/oldland-mqtt/` |
| `oldland-mqtt-auth.service` | `/etc/systemd/system/` |
| `Caddyfile.mqtt` | 加在 `/etc/caddy/Caddyfile` 後面（先備份、`caddy validate`、`systemctl reload caddy`） |
| cron | `/etc/cron.d/oldland-mqtt`（`*/5 * * * * root /opt/oldland-mqtt/oldland-mqtt-mon.sh`） |
| `oldland-limit.c` → `oldland-limit.so` | `/usr/lib/oldland/oldland-limit.so`（流量保護外掛，見下方〈流量保護〉；`build-limit.sh` 編譯） |

安裝：`apt-get install mosquitto mosquitto-clients`（python3-cryptography 系統已有）。DNS：Cloudflare `mqtt` A 紀錄 → VPS，DNS only。

測試（在 VPS 上；`net.js` 從 `src/net.js` 複製到 `/opt/oldland-mqtt/`）：

- `python3 test-auth.py`：連線驗證（自己產生金鑰，不碰真的密鑰）
- `docker run --rm --network host -v /opt/oldland-mqtt:/t -w /t node:22-alpine node test-broker.mjs`：環境隔離、ACL、大小上限
- `… node test-load.mjs <人數> <每秒次數> <秒數>`：壓力測試（頻道 loadtest，不影響玩家）

不需要任何私密金鑰；Telegram 共用 `/etc/oldland-backup/telegram.env`（由經營者設定，腳本只讀取）。

## 流量保護（oldland-limit 外掛，待辦 T-A29；2026-12-16 觀察模式、2026-12-17 05:38 UTC 正式啟用，備份 `/root/mqtt-backup/oldland.conf.observe-20261217T053811Z`）

任何拿到登入憑證的人（訪客也是）都能連進來。沒有保護時，一條連線就能用大量小訊息或大訊息灌大廳頻道，broker 會轉送給每一個訂閱者（城鎮約 100 人都訂 `p/#`、`c`…），拖垮手機的流量／電量和 VPS（2 核心，和 LiveKit 語音共用）。

做法：mosquitto 2.0 外掛（`oldland-limit.c`，約 450 行 C），掛在兩個遊戲入口（9011 int、9013 pub）。發佈在 ACL 檢查（`MOSQ_EVT_ACL_CHECK`，WRITE）這一步判斷，遺囑也經過同一關；送給訂閱者（READ）直接略過，幾乎零成本。

| 保護 | 內容 |
|---|---|
| 每條連線：全部 | 60 則／秒（爆發 120）、512 KB／秒（爆發 1 MB） |
| 每條連線：大廳頻道（`p/<id>`、`m`（城鎮移動，每則最多 64 B）、`c`、`rs`、`b`、`k`、`v`，所有人都收） | 25 則／秒（爆發 50）、16 KB／秒（爆發 48 KB）；每則最多 2 KB |
| 每條連線：觀眾報到與戰友提示（`w/`、`f/`） | 5 則／秒（爆發 15）；每則最多 1 KB／64 B |
| 觀戰 `s/<id>`、團本 `r/<代號>/p`、`r/<代號>/s` | 只算「全部」的額度；每則最多 32 KB |
| 整個入口的大廳保險絲 | 合計 1500 則／秒、1 MB／秒（很多條連線一起灌時，大廳變慢但主機不倒） |
| 主題白名單 | 只收上面那些主題形狀；其他（含過長的代號、`r/<代號>/` 以外的結尾）丟掉 |
| 訂閱白名單 | `c`、`rs`、`b`、`k`、`v`、`p/#`、`s/<id>`、`w/<id>`、`f/<id>`、`r/<代號>/#`；其他（`#`、`+`…）拒絕；每條連線最多 32 個 |
| retain、MQTT 5 訊息屬性 | 丟掉（遊戲只用 MQTT 3.1.1、從不保留） |
| 斷線 | 每次違規記分（超過額度 1 分、主題／大小／retain／屬性 10 分，每秒減 5 分），到 200 分斷開這條連線（遺囑照送）；新連線只給一半的爆發額度 |

額度的推算（用戶端程式的最壞值 × 3 以上）：位置 `p/` 最多每 0.12 秒一次＝8.3 則／秒、約 300 B（`src/game.js` netTick）；聊天 60 字以內；觀戰快照每 0.2 秒一張、狀態改變時立刻補送一張，最大 32 KB（`SPEC.buf`）＝約 160 KB／秒；團本每 0.125 秒一次，主控端送 `r/…/p`＋`r/…/s`＝16 則／秒，估計最大約 4.5 KB＋6 KB（`src/raid.js` pubMe／tick；特效最多 14 個、事件只留 3 秒）＝約 84 KB／秒。一條連線同時最多：16＋0.4 則／秒（團本主控）或 5＋0.4 則／秒＋160 KB／秒（被觀戰）。網路卡住後一次送出的累積封包靠爆發額度吸收，超出的只丟掉不斷線（要連續大量超過才會累積到 200 分）。

`oldland.conf` 另外改了：`message_size_limit 36864`（32 KB＋餘裕）、`max_queued_bytes 1048576`（QoS 0 實際只受 `max_queued_messages 200` 限制，維持不變）、`memory_limit 536870912`（mosquitto 2.0 的 WebSocket 路徑照封包標頭宣稱的長度先配置記憶體、不檢查 `max_packet_size`；超過上限＝斷開那條連線）。**沒有用 `retain_available false`**：它會讓 `$SYS` 統計也不保留，`oldland-mqtt-mon.sh` 讀不到沒有變化的數值（實測），retain 改由外掛丟掉。

記錄（`/var/log/mosquitto/mosquitto.log`）：啟動時每個入口一行 `oldland-limit[int]: enforce …`；斷線 `oldland-limit[int]: kick id=… why=…`（每分鐘最多 30 行）；每分鐘有事才寫一行摘要 `… 60s drop= dropB= kick= fuse= subdeny= clients=`。`oldland-mqtt-mon.sh` 把最近 5 分鐘加總成 `lim=丟掉/斷線/保險絲`，斷線超過 `WARN_KICK`（預設 20）或保險絲啟動時送 Telegram。

### 測試（隔離，在 VPS 上；不碰正式的 broker）

把這個目錄和 `src/net.js` 複製到 VPS 的一個暫存目錄（例 `/root/olt`），`sh test-limit.sh`：另開 ubuntu:26.04 容器（同版 mosquitto 2.0.22）用 `oldland.conf` 改成測試埠 19011／19013／11883，跑 `test-limit.mjs` 各情境與 `test-broker.mjs`，約 2 分鐘，跑完刪掉容器。2026-12-16 的結果：

- 正常流量（100 人城鎮、4 人團本、1 場 32 KB 觀戰＋3 位觀眾，每秒約 2.9 萬則送達）：沒有／有外掛的送達率都是 100.00%；四輪交錯的延遲中位數 20～27 ms 對 26～35 ms、p99 66～117 對 101～119 ms，mosquitto CPU 每 10 秒 4.6～5.0 秒對 4.7～5.8 秒，差異在每輪之間的波動內（量測端 node 本身是瓶頸）。單獨量外掛：每次發佈 75 ns、每次轉送 < 5 ns（每秒 450 次發佈＋3.3 萬次轉送 ≈ 0.01% 單核）。
- 小訊息灌爆（另一個行程：`c` 每秒 5000 則＋`p/` 每秒 2000 則）：每條灌訊息的連線一連上就被斷開（以每秒 5000 則計，200 分約 40 毫秒）、重新連上又被斷開（10 秒各 5 次）；正常玩家每人每秒收到的灌訊息約 21 則（全部來自每次重新連線的一半爆發額度），正常流量送達率 100%、延遲和沒有灌的時候相當。
- 大訊息灌爆（`c` 每則 2 KB 每秒 1000 則、`s/` 每則 32 KB 每秒 100 則、`c` 每則 30 KB）：都被斷開；正常玩家每人每秒收到約 4.7 則；正常流量送達率 100%。
- 保險絲（測試時把入口合計調成 100 則／秒）：大廳位置只送出約 4 成、聊天被擋，團本與觀戰（不算在大廳）100%，broker CPU 反而下降。
- 規則 10/10：retain 不轉送也不保留、主題白名單、大廳每則 2 KB、偶發違規不斷線、訂閱白名單與 32 個上限、退訂後可再訂、MQTT 5 屬性、三條連線各宣稱 268 MB 的封包（記憶體上限擋下兩條，之後 broker 照常）。`test-broker.mjs` 12/12。

### 套用到 VPS（經營者／主導者手動做；需要重新啟動 mosquitto＝所有人的大廳連線中斷約 2～4 秒後自動重連）

1. 選人少、沒有團本在打的時段（重啟時團本同步與觀戰會停幾秒，主控端可能換人）。
2. 把這個目錄更新到 `/opt/oldland-mqtt/`，`cd /opt/oldland-mqtt && sh build-limit.sh`（一次性容器編譯，印出 SHA-256），`install -D -m 644 oldland-limit.so /usr/lib/oldland/oldland-limit.so`。
3. 先跑隔離測試確認設定能啟動：`net.js` 放同一目錄後 `sh test-limit.sh`（測的就是這份 `oldland.conf`）。
4. 備份：`cp /etc/mosquitto/conf.d/oldland.conf /root/oldland.conf.bak-$(date +%F)`。
5. **建議先觀察模式**：複製新的 `oldland.conf` 到 `/etc/mosquitto/conf.d/`，在兩個 `plugin_opt_tag` 下面各加一行 `plugin_opt_mode observe`（只計數、記錄，不丟不斷）。`systemctl restart mosquitto`（外掛與 `memory_limit` 不能用 reload 套用）。
6. 檢查：`systemctl is-active mosquitto`；`grep oldland-limit /var/log/mosquitto/mosquitto.log` 有 `oldland-limit[int]: observe … rc=0` 與 `[pub]` 兩行；自己進城鎮、聊天、觀戰、打一場團本都正常。
7. 觀察 24～72 小時（含真人團本與觀戰）：摘要行的 `drop`／`kick` 應該是 0（有的話看 `why=` 再調額度：`plugin_opt_all_bytes` 之類，不必重新編譯）。
8. 拿掉兩行 `plugin_opt_mode observe`、再 `systemctl restart mosquitto` 一次＝正式啟用。同時更新 `/opt/oldland-mqtt/oldland-mqtt-mon.sh`（`lim=` 欄位與通報）。
9. 還原：把備份的 `oldland.conf` 放回去、`systemctl restart mosquitto`（`.so` 留著沒有影響）。

用戶端（`src/game.js` netMsg／specRecv／specIn、`src/raid.js` msg）另外先檢查長度再解碼／驗簽、觀眾報到每秒最多驗 40 次：跟著下一次網站部署出去，和 broker 的套用互不相依。

### 驗證服務：每帳號連線上限與停權檢查（T-A29，2026-12-16）
- 同一個帳號（環境＋sub）每分鐘最多 `OLM_SUB_RATE`（預設 20）條新連線，超過回 429（換 IP 也算同一個帳號）。用戶端重連是 1、2、4、8、15 秒退避，正常一分鐘最多約 6 次。
- `auth.json` 的環境有 `key`（該專案公開的 publishable key）時，連線前用玩家自己的憑證呼叫 `rpc/mqtt_ok`（`supabase/patch-mqtt-ban.sql`）：停權回 403。結果快取 `OLM_BAN_TTL`（60）秒；逾時（`OLM_BAN_TIMEOUT` 2 秒）、函式還沒套用（404）、服務暫停＝放行且不快取。從 VPS 到 Supabase 一次約 0.6～1.2 秒，每個帳號每分鐘最多多等一次。
- 只影響新連線：已連上的停權帳號要到下一次重連才擋（最多等登入憑證到期約 1 小時）。統計：`/run/oldland-mqtt/auth.json` 的 `deny.subrate`、`deny.banned`、`ban.err`。
- 測試：`python3 test-auth.py`（VPS 上、同目錄放 `oldland-mqtt-auth.py`；用假的 rpc 服務，不碰正式服務）。
- 套用順序：兩個資料庫套 `patch-mqtt-ban.sql` → 更新 `/opt/oldland-mqtt/oldland-mqtt-auth.py` 與 `/etc/oldland-mqtt/auth.json`（先備份）→ `systemctl restart oldland-mqtt-auth`（只影響建立中的連線，已連上的不受影響）→ `python3 oldland-mqtt-auth.py check`。還原：放回備份、重啟；資料庫用 `patch-mqtt-ban-rollback.sql`（驗證服務查不到會放行，先後都可以）。

### 新增 MQTT 頻道時

外掛只放行白名單裡的主題形狀（`pub_class`、`sub_ok`）。遊戲加新頻道前先改 `oldland-limit.c` 並重新套用，否則新頻道的訊息會被丟掉（還會被記違規分）。

### 剩餘風險

- 每條連線各自一份額度：同一個人開很多條連線（不同裝置／IP、或同一 IP 每分鐘 30 次的驗證限速內慢慢累積），合計可以超過單條的上限；只有入口保險絲（1500 則／秒）兜底。根治要「每個帳號」的額度：驗證服務記下帳號與連線代號、外掛照帳號計算（中期）。
- 被停權（`profiles.banned`）的帳號仍能連線（驗證服務只驗憑證、不讀資料庫）。建議：Supabase 的 Custom Access Token Hook（資料庫函式）在停權帳號的憑證加上一個宣告，驗證服務看到就拒絕——不需要任何密鑰、執行時零成本，但要等憑證更新（最多 1 小時）或重新連線才生效。或者驗證服務拿玩家自己的憑證呼叫一個唯讀 RPC（快取幾分鐘），立即生效但每次連線多一次請求。都要動資料庫與 Supabase 設定，由經營者決定。停權帳號本來就拿不到聊天金鑰，能做的只剩在額度內送位置與提示。
- 觀戰快照與團本封包本身沒有中繼端的內容驗證（T-A30）：外掛只限制量；觀眾端與隊員端照舊自己驗證。
- `mosquitto` 2.0 的 WebSocket 路徑：單一封包的記憶體只靠 `memory_limit` 兜底（一條連線最多可以讓 broker 配置約 256 MB，全部合計 512 MB）。
- 團本封包的大小上限 32 KB 是從程式推估（特效最多 14 個、事件 3 秒），沒有用真人團本量過；觀察模式的 `why=size` 會告訴我們。
