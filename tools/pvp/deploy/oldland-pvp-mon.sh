#!/bin/bash
# 競技場驗證服務的監控（/opt/oldland-pvp/oldland-pvp-mon.sh，cron 每 2 分鐘）。只讀狀態，不改任何設定。
#   異常才送 Telegram（共用備份的 /etc/oldland-backup/telegram.env，腳本只讀取）：
#     服務已啟用但沒有在跑（6 小時內不重複）、恢復時送一次；服務紀錄裡新出現的 ALERT 行（資料庫連不上、驗證排隊過久、重演失敗）；
#     10 分鐘內重啟 3 次以上（一直當掉）。
set -u
TG_ENV=${OLB_TG_ENV:-/etc/oldland-backup/telegram.env}
[ -r "$TG_ENV" ] && . "$TG_ENV"
ST=/var/lib/oldland-pvp/mon; mkdir -p "$ST"
tg_send() { # token 不放在指令列（curl 從標準輸入讀網址）
	[ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 2
	local code
	code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" \
		| curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" 2>/dev/null) || code=000
	[ "$code" = 200 ]
}
for f in /etc/oldland-pvp/*.key; do
	[ -e "$f" ] || continue
	env=$(basename "$f" .key); u="oldland-pvp@$env"
	[ "$(systemctl is-enabled "$u" 2>/dev/null)" = enabled ] || continue
	a=$ST/down-$env; now=$(date +%s)
	if [ "$(systemctl is-active "$u")" != active ]; then
		if [ ! -f "$a" ] || [ $((now - $(cat "$a"))) -ge 21600 ]; then tg_send "⚠️ OLDLAND 競技場驗證服務（$env）沒有在執行：戰鬥結果會停在「驗證中」" && echo "$now" > "$a"; fi
	elif [ -f "$a" ]; then tg_send "✅ OLDLAND 競技場驗證服務（$env）已恢復"; rm -f "$a"; fi
	n=$(systemctl show "$u" -p NRestarts --value 2>/dev/null); n=${n:-0}; p=$ST/restarts-$env; old=$(cat "$p" 2>/dev/null || echo "$n 0")
	on=${old% *}; ot=${old#* }
	if [ $((now - ot)) -ge 600 ]; then
		if [ "$ot" != 0 ] && [ $((n - on)) -ge 3 ]; then tg_send "⚠️ OLDLAND 競技場驗證服務（$env）10 分鐘內重啟了 $((n - on)) 次"; fi
		echo "$n $now" > "$p"
	fi
	journalctl -u "$u" --cursor-file="$ST/cursor-$env" -o cat --no-pager 2>/dev/null | grep -a 'ALERT ' | tail -n 5 | while IFS= read -r line; do
		tg_send "⚠️ OLDLAND 競技場（$env）：$(printf '%s' "$line" | cut -c1-300)"
	done
done
exit 0
