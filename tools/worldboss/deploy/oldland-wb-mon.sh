#!/bin/bash
# 世界 BOSS 服務的監控（/opt/oldland-wb/oldland-wb-mon.sh，cron 每 2 分鐘）。只讀狀態，不改任何設定。
#   異常才送 Telegram（共用備份的 /etc/oldland-backup/telegram.env，腳本只讀取）：
#     服務已啟用但沒有在跑；服務紀錄裡最近 2 分鐘出現 ALERT（重啟接回場次、結算寫不進去、戰鬥中和中繼斷線、問不到資料庫）。
set -u
TG_ENV=${OLB_TG_ENV:-/etc/oldland-backup/telegram.env}
[ -r "$TG_ENV" ] && . "$TG_ENV"
ST=/var/lib/oldland-wb/mon; mkdir -p "$ST"
tg_send() { # token 不放在指令列（curl 從標準輸入讀網址）
	[ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 2
	local code
	code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" \
		| curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" 2>/dev/null) || code=000
	[ "$code" = 200 ]
}
for f in /etc/oldland-wb/*.key; do
	[ -e "$f" ] || continue
	env=$(basename "$f" .key); u="oldland-wb@$env"
	[ "$(systemctl is-enabled "$u" 2>/dev/null)" = enabled ] || continue
	a=$ST/down-$env; now=$(date +%s)
	if [ "$(systemctl is-active "$u")" != active ]; then
		if [ ! -f "$a" ] || [ $((now - $(cat "$a"))) -ge 21600 ]; then tg_send "⚠️ OLDLAND 世界 BOSS 服務（$env）沒有在執行" && echo "$now" > "$a"; fi
	elif [ -f "$a" ]; then tg_send "✅ OLDLAND 世界 BOSS 服務（$env）已恢復"; rm -f "$a"; fi
	# 服務自己寫的 ALERT 行：用游標接續，每一行只送一次
	journalctl -u "$u" --cursor-file="$ST/cursor-$env" -o cat --no-pager 2>/dev/null | grep -a 'ALERT ' | tail -n 5 | while IFS= read -r line; do
		tg_send "⚠️ OLDLAND 世界 BOSS（$env）：$(printf '%s' "$line" | cut -c1-300)"
	done
done
exit 0
