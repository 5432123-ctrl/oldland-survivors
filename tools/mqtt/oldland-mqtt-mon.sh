#!/bin/bash
# OLDLAND 自架 MQTT 的負載監控（/opt/oldland-mqtt/oldland-mqtt-mon.sh，cron 每 5 分鐘）。
#   每次寫一行到 /var/log/oldland-mqtt-mon.log：時間、各環境連線數、broker 送出／收到（每分鐘平均）、CPU 負載、記憶體、驗證統計。
#   異常才送 Telegram（共用備份的 /etc/oldland-backup/telegram.env；同一種異常 6 小時內不重送，恢復時送一則）：
#     服務停了（mosquitto／驗證服務／Caddy）、連線數超過 WARN_CONN、送出流量超過 WARN_MB（每分鐘 MB）、系統負載超過 WARN_LOAD、
#     流量保護外掛（oldland-limit）5 分鐘內斷開超過 WARN_KICK 條連線，或大廳保險絲啟動（有人用很多條連線一起灌）。
#   門檻可在 /etc/oldland-mqtt/mon.env 覆寫。只讀統計，不改任何設定。
set -u
WARN_CONN=800; WARN_MB=900; WARN_LOAD=1.6; WARN_KICK=20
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
# 2026-12-29：內測服＋Beta 有自己的中繼（oldland-mqtt-int，9021／監控 1884）；公開測試服沿用 mosquitto（9013／監控 1883）。兩個都算進連線數與流量
sys1() { mosquitto_sub -h 127.0.0.1 -p "$2" -t "\$SYS/broker/$1" -C 1 -W 3 2>/dev/null || echo 0; }
sys() { awk -v a="$(sys1 "$1" 1883)" -v b="$(sys1 "$1" 1884)" 'BEGIN {printf "%.2f", a + b}'; }
conn() { ss -Htn state established "( sport = :$1 )" 2>/dev/null | wc -l; }

ts=$(date -u +%FT%TZ)
up_m=$(systemctl is-active mosquitto); up_i=$(systemctl is-active oldland-mqtt-int); up_a=$(systemctl is-active oldland-mqtt-auth); up_c=$(systemctl is-active caddy)
ci=$(($(conn 9011) + $(conn 9021))); cp=$(conn 9013)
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
# 流量保護外掛最近 5 分鐘的摘要行（每分鐘一行、有事才寫）：丟掉的訊息數、斷開的連線數、保險絲啟動次數
lim=$({ tail -n 5000 /var/log/mosquitto/mosquitto.log 2>/dev/null; journalctl -u oldland-mqtt-int --since -6min -o cat --no-pager 2>/dev/null; } | awk -v t="$(($(date +%s) - 300))" '
	/oldland-limit\[/ && / drop=/ && $1 + 0 >= t { for (i = 1; i <= NF; i++) { split($i, kv, "="); if (kv[1] == "drop") d += kv[2]; if (kv[1] == "kick") k += kv[2]; if (kv[1] == "fuse") f += kv[2] } }
	END { printf "%d/%d/%d", d, k, f }')
lk=$(echo "$lim" | cut -d/ -f2); lf=$(echo "$lim" | cut -d/ -f3)
# 欄位：時間 內測服連線 公開測試服連線 broker總連線 每分鐘送出訊息 每分鐘送出MB 每分鐘收到B 負載 可用記憶體MB mosquittoRSS_MB mosquittoCPU% caddyRSS_MB 驗證通過 驗證拒絕 拒絕原因 流量保護（5分鐘：丟掉/斷線/保險絲） 服務狀態
echo "$ts int=$ci pub=$cp all=${tot%.*} msg/min=${ms%.*} MB/min=$mb in/min=${br%.*} load=$load mem=${mem}M mq=${mrss}M/${mcpu}% caddy=${crss}M auth=$au lim=$lim svc=$up_m/$up_i/$up_a/$up_c" >> "$LOG"

alert svc "$([ "$up_m$up_i$up_a$up_c" = activeactiveactiveactive ] && echo 0 || echo 1)" "服務狀態 公開服中繼=$up_m 內測服中繼=$up_i 驗證=$up_a caddy=$up_c"
alert conn "$([ $((ci + cp)) -gt "$WARN_CONN" ] && echo 1 || echo 0)" "連線數 內測服 $ci／公開測試服 $cp（門檻 $WARN_CONN）"
alert bw "$(awk -v a="$mb" -v b="$WARN_MB" 'BEGIN {print (a > b) ? 1 : 0}')" "送出流量 ${mb} MB/分鐘（門檻 $WARN_MB）"
alert load "$(awk -v a="$load" -v b="$WARN_LOAD" 'BEGIN {print (a > b) ? 1 : 0}')" "系統負載 $load（門檻 $WARN_LOAD，2 核心）"
alert limit "$([ "$lk" -gt "$WARN_KICK" ] || [ "$lf" -gt 0 ] && echo 1 || echo 0)" "流量保護 5 分鐘內斷開 $lk 條灌訊息的連線、大廳保險絲 $lf 次（門檻 $WARN_KICK；詳情 grep oldland-limit /var/log/mosquitto/mosquitto.log；內測服看 journalctl -u oldland-mqtt-int）"
exit 0
