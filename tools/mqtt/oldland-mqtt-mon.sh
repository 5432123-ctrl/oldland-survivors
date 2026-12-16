#!/bin/bash
# OLDLAND 自架 MQTT 的負載監控（/opt/oldland-mqtt/oldland-mqtt-mon.sh，cron 每 5 分鐘）。
#   每次寫一行到 /var/log/oldland-mqtt-mon.log：時間、各環境連線數、broker 送出／收到（每分鐘平均）、CPU 負載、記憶體、驗證統計。
#   異常才送 Telegram（共用備份的 /etc/oldland-backup/telegram.env；同一種異常 6 小時內不重送，恢復時送一則）：
#     服務停了（mosquitto／驗證服務／Caddy）、連線數超過 WARN_CONN、送出流量超過 WARN_MB（每分鐘 MB）、系統負載超過 WARN_LOAD。
#   門檻可在 /etc/oldland-mqtt/mon.env 覆寫。只讀統計，不改任何設定。
set -u
WARN_CONN=800; WARN_MB=900; WARN_LOAD=1.6
[ -r /etc/oldland-mqtt/mon.env ] && . /etc/oldland-mqtt/mon.env
TG_ENV=${OLB_TG_ENV:-/etc/oldland-backup/telegram.env}
[ -r "$TG_ENV" ] && . "$TG_ENV"
ST=/var/lib/oldland-mqtt; mkdir -p "$ST"
LOG=/var/log/oldland-mqtt-mon.log

tg_send() { # token 不放在指令列（curl 從標準輸入讀網址）
	[ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 2
	local code
	code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" \
		| curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" 2>/dev/null) || code=000
	[ "$code" = 200 ]
}
alert() { # alert <代號> <0=正常|1=異常> <說明>
	local f=$ST/alert-$1 now; now=$(date +%s)
	if [ "$2" = 1 ]; then
		if [ ! -f "$f" ] || [ $((now - $(cat "$f"))) -ge 21600 ]; then
			tg_send "⚠️ OLDLAND 大廳中繼（MQTT）：$3" && echo "$now" > "$f"
		fi
	elif [ -f "$f" ]; then
		tg_send "✅ OLDLAND 大廳中繼（MQTT）已恢復：$3" ; rm -f "$f"
	fi
}
sys() { mosquitto_sub -h 127.0.0.1 -p 1883 -t "\$SYS/broker/$1" -C 1 -W 3 2>/dev/null || echo 0; }
conn() { ss -Htn state established "( sport = :$1 )" 2>/dev/null | wc -l; }

ts=$(date -u +%FT%TZ)
up_m=$(systemctl is-active mosquitto); up_a=$(systemctl is-active oldland-mqtt-auth); up_c=$(systemctl is-active caddy)
ci=$(conn 9011); cp=$(conn 9013)
if [ "$up_m" = active ]; then
	tot=$(sys clients/connected); ms=$(sys load/messages/sent/1min); bs=$(sys load/bytes/sent/1min); br=$(sys load/bytes/received/1min)
else tot=0; ms=0; bs=0; br=0; fi
load=$(cut -d' ' -f1 /proc/loadavg)
mem=$(awk '/MemAvailable/ {printf "%d", $2/1024}' /proc/meminfo)
mrss=$(ps -o rss= -C mosquitto 2>/dev/null | awk '{s+=$1} END {printf "%d", s/1024}')
mcpu=$(ps -o %cpu= -C mosquitto 2>/dev/null | awk '{s+=$1} END {printf "%.1f", s}')
crss=$(ps -o rss= -C caddy 2>/dev/null | awk '{s+=$1} END {printf "%d", s/1024}')
au=$(python3 -c 'import json,sys
try:
  d=json.load(open("/run/oldland-mqtt/auth.json")); print(sum(d["ok"].values()), sum(d["deny"].values()), ",".join(k+"="+str(v) for k,v in sorted(d["deny"].items())) or "-")
except Exception: print("? ? ?")' 2>/dev/null)
mb=$(awk -v b="${bs%.*}" 'BEGIN {printf "%.1f", b/1048576}')
# 欄位：時間 內測服連線 公開測試服連線 broker總連線 每分鐘送出訊息 每分鐘送出MB 每分鐘收到B 負載 可用記憶體MB mosquittoRSS_MB mosquittoCPU% caddyRSS_MB 驗證通過 驗證拒絕 拒絕原因 服務狀態
echo "$ts int=$ci pub=$cp all=$tot msg/min=${ms%.*} MB/min=$mb in/min=${br%.*} load=$load mem=${mem}M mq=${mrss}M/${mcpu}% caddy=${crss}M auth=$au svc=$up_m/$up_a/$up_c" >> "$LOG"

alert svc "$([ "$up_m$up_a$up_c" = activeactiveactive ] && echo 0 || echo 1)" "服務狀態 mosquitto=$up_m 驗證=$up_a caddy=$up_c"
alert conn "$([ $((ci + cp)) -gt "$WARN_CONN" ] && echo 1 || echo 0)" "連線數 內測服 $ci／公開測試服 $cp（門檻 $WARN_CONN）"
alert bw "$(awk -v a="$mb" -v b="$WARN_MB" 'BEGIN {print (a > b) ? 1 : 0}')" "送出流量 ${mb} MB/分鐘（門檻 $WARN_MB）"
alert load "$(awk -v a="$load" -v b="$WARN_LOAD" 'BEGIN {print (a > b) ? 1 : 0}')" "系統負載 $load（門檻 $WARN_LOAD，2 核心）"
exit 0
