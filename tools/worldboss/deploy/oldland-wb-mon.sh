#!/bin/bash
# 世界 BOSS 服務的監控（/opt/oldland-wb/oldland-wb-mon.sh，cron 每 2 分鐘）。只讀狀態，不改任何設定。
#   異常才送 Telegram（共用備份的 /etc/oldland-backup/telegram.env，腳本只讀取）：
#     服務已啟用但沒有在跑；服務紀錄裡最近 2 分鐘出現 ALERT（重啟接回場次、結算寫不進去、戰鬥中和中繼斷線、資料庫異常比例過高）；
#     資料庫回應變慢或失敗（直接探測，和世界 BOSS 有沒有在打無關）。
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
# 資料庫回應（T-W02）：每次執行對每個 Supabase 專案問 3 次最便宜的公開函式（restart_state），間隔 15 秒，記下耗時。
#   最近 10 分鐘的取樣裡 30% 以上失敗或超過 3 秒 → 告警（30 分鐘內不重複）；告警後最近 6 次都正常 → 送恢復。
#   只用玩家端本來就公開的 publishable key（各環境的 .env），不需要其他金鑰。
probe_db() {
	local db=$1 anon=$2 h f a now i out code ms n bad recent
	h=$(printf '%s' "$db" | sed -E 's#https?://##; s#[./].*##'); f=$ST/db-$h.log; a=$ST/dbalert-$h
	for i in 1 2 3; do
		out=$(curl -sS -m 10 -o /dev/null -w '%{http_code} %{time_total}' -X POST "$db/rest/v1/rpc/restart_state" -H "apikey: $anon" -H 'content-type: application/json' -d '{"p_ch":"prod"}' 2>/dev/null) || out='000 10'
		code=${out%% *}; ms=$(awk -v t="${out#* }" 'BEGIN{printf "%d", t*1000}')
		echo "$(date +%s) $code $ms" >> "$f"; [ $i -lt 3 ] && sleep 15
	done
	now=$(date +%s); tail -n 200 "$f" | awk -v n=$now '$1 > n-600' > "$f.tmp"; mv "$f.tmp" "$f"
	n=$(wc -l < "$f"); bad=$(awk '$2 != 200 || $3 > 3000' "$f" | wc -l); recent=$(tail -n 6 "$f" | awk '$2 != 200 || $3 > 3000' | wc -l)
	if [ "$n" -ge 6 ] && [ $((bad * 10)) -ge $((n * 3)) ]; then
		if [ ! -f "$a" ] || [ $((now - $(cat "$a"))) -ge 1800 ]; then
			tg_send "🔥 OLDLAND 資料庫（$h）回應異常：最近 10 分鐘 $n 次檢查有 $bad 次失敗或超過 3 秒（$(tail -n 1 "$f" | awk '{print $2" "$3"ms"}')）。玩家可能存檔失敗、卡讀取。" && echo "$now" > "$a"
		fi
	elif [ -f "$a" ] && [ "$recent" -eq 0 ] && [ "$(tail -n 6 "$f" | wc -l)" -ge 6 ]; then
		tg_send "✅ OLDLAND 資料庫（$h）回應已恢復正常" && rm -f "$a"
	fi
}
declare -A SEEN
for f in /etc/oldland-wb/*.env; do
	[ -r "$f" ] || continue
	db=$(sed -n 's/^WB_DB=//p' "$f" | tr -d '\r"'); anon=$(sed -n 's/^WB_ANON=//p' "$f" | tr -d '\r"')
	[ -n "$db" ] && [ -n "$anon" ] && [ -z "${SEEN[$db]:-}" ] || continue
	SEEN[$db]=1; probe_db "$db" "$anon" &
done
wait
exit 0
