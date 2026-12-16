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

安裝：`apt-get install mosquitto mosquitto-clients`（python3-cryptography 系統已有）。DNS：Cloudflare `mqtt` A 紀錄 → VPS，DNS only。

測試（在 VPS 上；`net.js` 從 `src/net.js` 複製到 `/opt/oldland-mqtt/`）：

- `python3 test-auth.py`：連線驗證（自己產生金鑰，不碰真的密鑰）
- `docker run --rm --network host -v /opt/oldland-mqtt:/t -w /t node:22-alpine node test-broker.mjs`：環境隔離、ACL、大小上限
- `… node test-load.mjs <人數> <每秒次數> <秒數>`：壓力測試（頻道 loadtest，不影響玩家）

不需要任何私密金鑰；Telegram 共用 `/etc/oldland-backup/telegram.env`（由經營者設定，腳本只讀取）。
