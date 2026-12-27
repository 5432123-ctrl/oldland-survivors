#!/usr/bin/env bash
# 封測自動關服的 VPS 端（T-CLOSE，2026-12-27）：安裝在 /opt/oldland-cbtclose/，由 cron 每分鐘執行（只有 12/27 21:00～12/28 11:59 台灣時間）。
#   關服本身由資料庫的伺服器時間決定，不靠這支程式。它只做兩件事：
#   1. 從外面確認：該出現倒數時有倒數、該關服時真的關了、資格名單真的保存了；不對才送 Telegram（正常不推播）。
#   2. 名單凍結之後做公開測試服的完整備份（oldland-backup.sh pre cbt-end，含還原檢查），另存一份到 keep/ 永久保存（不參與輪替）。
# 只讀資料庫（備份角色），不會刪檔、不會結束維護。做完寫 done，之後每次執行直接離開。
# 測試：CC_T0／CC_ST／CC_NOW 與 CC_PROBE／CC_STATE／CC_BACKUP／CC_TG 可以換成假的指令（tools/cbtclose/test-cbtclose.sh）。
set -uo pipefail
umask 077
T0=${CC_T0:-$(date -d '2026-12-27T22:00:00+08:00' +%s)}
NOW=${CC_NOW:-$(date +%s)}
ST=${CC_ST:-/var/lib/oldland-cbtclose}
CONF=/etc/oldland-backup/public/backup.env
WBENV=/etc/oldland-wb/play.env
mkdir -p "$ST"
exec 8>"$ST/lock"; flock -n 8 || exit 0
[ -e "$ST/done" ] && exit 0
D=$((NOW - T0))
log() { printf '%s [%+d] %s\n' "$(date -u +%FT%TZ)" "$D" "$*"; }

tg() {
	if [ -n "${CC_TG:-}" ]; then "$CC_TG" "$1"; return; fi
	. /etc/oldland-backup/telegram.env
	local code
	code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" | curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" 2>/dev/null) || code=000
	[ "$code" = 200 ]
}
alert() { # $1 代號（同一件事 15 分鐘內只送一次） $2 內容
	local f=$ST/alert-$1; [ -f "$f" ] && [ $((NOW - $(cat "$f"))) -lt 900 ] && return 0
	log "ALERT $1：$2"; tg "🔴 OLDLAND 封測自動關服（公開測試服）：$2" && echo "$NOW" > "$f"
}
probe() { # 玩家看到的狀態（公開函式 restart_state）
	if [ -n "${CC_PROBE:-}" ]; then "$CC_PROBE"; return; fi
	local db anon; db=$(sed -n 's/^WB_DB=//p' $WBENV | tr -d '\r"'); anon=$(sed -n 's/^WB_ANON=//p' $WBENV | tr -d '\r"')
	curl -sS -m 12 -X POST "$db/rest/v1/rpc/restart_state" -H "apikey: $anon" -H 'content-type: application/json' -d '{"p_ch":"prod"}' 2>/dev/null
}
state() { # 資料庫的收尾狀態（備份角色，唯讀）
	if [ -n "${CC_STATE:-}" ]; then "$CC_STATE"; return; fi
	( . "$CONF"; printf '%s\n' "select v || jsonb_build_object('job', exists (select 1 from cron.job where jobname = 'cbt-close' and active)) from public.game_config where k = 'cbt_close'" \
		| docker run --rm -i --network host -e PGPASSFILE=/pgpass -e PGSSLMODE=require -e PGCONNECT_TIMEOUT=20 -v "$OLB_ETC/pgpass":/pgpass:ro postgres:17-alpine \
		psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -X -At -v ON_ERROR_STOP=1 -f - ) 2>/dev/null
}
jq_() { python3 -c 'import json,sys
try: d=json.load(sys.stdin)
except Exception: sys.exit(0)
for k in sys.argv[1].split("."):
    d = d.get(k) if isinstance(d, dict) else None
print("" if d is None else str(d).lower() if isinstance(d, bool) else d)' "$1"; }
backup() { # $1 標籤：備份（含還原檢查）→ 確認名單在裡面 → 另存到 keep/
	if [ -n "${CC_BACKUP:-}" ]; then "$CC_BACKUP" "$1"; return; fi
	local root f
	OLB_CONF=$CONF /opt/oldland-backup/oldland-backup.sh pre "$1" >> /var/log/oldland-backup-public.log 2>&1 || return 1
	root=$(. "$CONF"; echo "$BACKUP_ROOT"); f=$(ls -1t "$root/pre/"*"-pre-$1.dump.age" 2>/dev/null | head -1); [ -n "$f" ] || return 1
	f=${f%.dump.age}
	(cd "$root/pre" && sha256sum -c --quiet "$(basename "$f").dump.age.sha256") || return 1
	for t in cbt_roster cbt_rec saves profiles pets; do grep -q "TABLE DATA public $t " "$f.toc.txt" || { log "備份裡沒有 $t"; return 1; }; done
	mkdir -p "$root/keep" && cp -p "$f".* "$root/keep/" && (cd "$root/keep" && sha256sum -c --quiet "$(basename "$f").dump.age.sha256") && chmod 400 "$root/keep/$(basename "$f")".* && log "已永久保存 $root/keep/$(basename "$f").dump.age"
}
try_backup() { # $1 標籤 $2 完成記號。失敗下一分鐘重試
	[ -e "$ST/$2" ] && return 0
	if backup "$1"; then date -u +%FT%TZ > "$ST/$2"; rm -f "$ST/fail-$2"; log "備份完成 $1"; return 0; fi
	local n; n=$(($(cat "$ST/fail-$2" 2>/dev/null || echo 0) + 1)); echo "$n" > "$ST/fail-$2"; log "備份失敗 $1（第 $n 次）"
	[ "$n" -ge 3 ] && alert backup "關服後的完整備份連續失敗 $n 次，會繼續重試。伺服器維持維護、玩家資料都還在。"
	return 1
}

[ $D -lt -3600 ] && exit 0
if [ $D -lt 0 ]; then
	if [ $D -lt -600 ]; then # 前一小時：確認排程還在（確認過一次就好）
		[ -e "$ST/pre-ok" ] && exit 0
		S=$(state); if [ "$(jq_ st <<<"$S")" = wait ] && [ "$(jq_ job <<<"$S")" = true ]; then touch "$ST/pre-ok"; log "排程正常"; else alert pre "關服前檢查：找不到關服排程（狀態 $(jq_ st <<<"$S")）。請立刻確認。"; fi
	elif [ $D -ge -540 ]; then
		[ -e "$ST/cd-ok" ] && exit 0
		if [ "$(probe | jq_ next.kind)" = cbt ]; then touch "$ST/cd-ok"; log "倒數已公布"; else alert cd "倒數應該已經開始，但伺服器沒有回傳封測結束倒數。"; fi
	fi
	exit 0
fi
if [ ! -e "$ST/closed-ok" ]; then
	if [ "$(probe | jq_ ops.maint.kind)" = cbt ]; then touch "$ST/closed-ok"; log "已關服"; elif [ $D -ge 45 ]; then alert closed "已經過了 22:00，但從外面檢查伺服器沒有進入封測結束的維護。請立刻確認。"; fi
fi
[ $D -lt 600 ] && exit 0
S=$(state); s=$(jq_ st <<<"$S")
if [ "$s" = frozen ]; then
	if try_backup cbt-end final-ok; then touch "$ST/done"; log "全部完成：名單 $(jq_ roster.rows <<<"$S") 列、有資格 $(jq_ roster.a_ok <<<"$S")、最終紀錄 $(jq_ rec.total <<<"$S")"; fi
	exit 0
fi
if [ -n "$(jq_ partial_at <<<"$S")" ]; then
	alert partial "活動結算 30 分鐘後仍沒有完成（$(jq_ ready <<<"$S")）。資格名單已先保存一份並備份；結算完成後會自動更新。"
	try_backup cbt-end-partial partial-ok || true
elif [ $D -ge 2100 ]; then
	alert freeze "關服 35 分鐘後資格名單還沒保存（狀態 ${s:-讀不到}，$(jq_ err <<<"$S")）。伺服器維持維護、資料都還在。"
	try_backup cbt-end-nofreeze nofreeze-ok || true
fi
exit 0
