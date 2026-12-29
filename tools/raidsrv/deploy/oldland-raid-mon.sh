#!/bin/bash
# 團本伺服器的監控（/opt/oldland-raid/oldland-raid-mon.sh，cron 每 2 分鐘）。只讀狀態；異常才送 Telegram（共用備份的 telegram.env）。
#   服務已啟用但沒有在跑；服務紀錄出現 ALERT（重啟接回、房間錯誤、結果寫不進去、資料庫連不上）。
set -u
TG_ENV=${OLB_TG_ENV:-/etc/oldland-backup/telegram.env}
[ -r "$TG_ENV" ] && . "$TG_ENV"
ST=/var/lib/oldland-raid/mon; mkdir -p "$ST"
tg_send() { # token 不放在指令列（curl 從標準輸入讀網址）
	[ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 2
	local code
	code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" \
		| curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" 2>/dev/null) || code=000
	[ "$code" = 200 ]
}
for f in /etc/oldland-raid/*.key; do
	[ -e "$f" ] || continue
	env=$(basename "$f" .key); u="oldland-raid@$env"
	[ "$(systemctl is-enabled "$u" 2>/dev/null)" = enabled ] || continue
	a=$ST/down-$env; now=$(date +%s)
	if [ "$(systemctl is-active "$u")" != active ]; then
		if [ ! -f "$a" ] || [ $((now - $(cat "$a"))) -ge 21600 ]; then tg_send "⚠️ OLDLAND 團本服務（$env）沒有在執行" && echo "$now" > "$a"; fi
	elif [ -f "$a" ]; then tg_send "✅ OLDLAND 團本服務（$env）已恢復"; rm -f "$a"; fi
	journalctl -u "$u" --cursor-file="$ST/cursor-$env" -o cat --no-pager 2>/dev/null | grep -a 'ALERT ' | tail -n 5 | while IFS= read -r line; do
		tg_send "⚠️ OLDLAND 團本（$env）：$(printf '%s' "$line" | cut -c1-300)"
	done
done
exit 0
