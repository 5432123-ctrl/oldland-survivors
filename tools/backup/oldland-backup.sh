#!/usr/bin/env bash
# OLDLAND 資料庫外備份（待辦 T-B22）— 安裝在 VPS 的 /opt/oldland-backup/，由 cron 每天執行。
#
#   oldland-backup.sh daily            每日備份（cron；週日那份同時留成每週備份）
#   oldland-backup.sh pre <標籤>        重大版本更新前的額外備份（例：pre v1.19.0）
#   oldland-backup.sh status           列出現有備份與最近的結果
#   oldland-backup.sh test-notify      從 VPS 直接送一則 Telegram 測試私訊（確認 VPS 端的通知管道）
#
# 每一次備份：
#   1. pg_dump（custom 格式，整個資料庫：玩家資料、帳號身分 auth、資產、設定、結構、函式、權限、排程）
#      用專用角色 oldland_backup（只能讀：pg_read_all_data＋bypassrls，另外只能呼叫 ops_backup_report）。
#   2. 完整性檢查：pg_restore --list 讀得出目錄，必要的資料表都在；再把 public＋auth 實際還原到一個
#      不連網的拋棄式 PostgreSQL 容器，逐表比對筆數（和備份後的線上筆數比，容許備份期間的正常遊玩差異）。
#   3. 用 age 公鑰加密（VPS 上只有公鑰；私鑰由經營者保管在 VPS 以外），寫 sha256 與 manifest。
#   4. 輪替：每日留 7 份、每週留 4 份、版本更新前留最近 10 份；空間不足先失敗並通知。
#   5. 結果回報到資料庫 public.ops_backup_report（營運事件中心看得到；失敗＝緊急事件），
#      通知統一由資料庫送到 Telegram Bot 私訊（失敗、完整性驗證失敗、逾時、恢復正常；成功不推播；同一件事 6 小時內合併）。
#      資料庫連不上（回報失敗）時，VPS 才自己直接送 Telegram（同樣 6 小時內不重送；之後恢復時補一則恢復通知）。
#      VPS 的 Telegram 設定在 /etc/oldland-backup/telegram.env（root 0600，set-telegram.sh 寫入；這支程式不把它印到任何地方）。
#      VPS 整台停擺、cron 沒跑的情況由資料庫那邊的排程 _backup_watch 每小時檢查（超過 26 小時沒有成功的備份＝緊急事件＋通知）。
#
# 設定檔：/etc/oldland-backup/backup.env（root、0600，不進 git）；連線密碼在 /etc/oldland-backup/pgpass（0600）。
# 第二套資料庫（2026-12-16 起：公開測試服）：OLB_CONF／OLB_ETC 指到 /etc/oldland-backup/public/，設定檔裡給不同的
#   BACKUP_ROOT、SITE_NAME、OLB_LOCK；Telegram 共用 /etc/oldland-backup/telegram.env（OLB_TG_ENV 可改）。
# 這個檔案在公開的 repo 裡：不可以寫入任何密碼、金鑰、連線字串的密碼部分或玩家資料。
set -Eeuo pipefail
umask 077

CONF=${OLB_CONF:-/etc/oldland-backup/backup.env}
[ -r "$CONF" ] || { echo "找不到設定檔 $CONF" >&2; exit 2; }
# shellcheck disable=SC1090
source "$CONF"
: "${PGHOST:?backup.env 缺 PGHOST}" "${PGUSER:?backup.env 缺 PGUSER}"
PGPORT=${PGPORT:-5432}
PGDATABASE=${PGDATABASE:-postgres}
ETC=${OLB_ETC:-/etc/oldland-backup}
PGPASS=$ETC/pgpass
RECIPIENT=$ETC/age-recipient.txt
ROOT=${BACKUP_ROOT:-/var/backups/oldland}
PG_IMAGE=${PG_IMAGE:-postgres:17-alpine}          # pg_dump 的主版本要 >= 伺服器（Supabase 目前 17）
KEEP_DAILY=${KEEP_DAILY:-7}
KEEP_WEEKLY=${KEEP_WEEKLY:-4}
KEEP_PRE=${KEEP_PRE:-10}
MIN_FREE_MB=${MIN_FREE_MB:-1024}
VERIFY_CPUS=${VERIFY_CPUS:-0.5}                   # 還原檢查容器的資源上限（VPS 上還有語音伺服器）
VERIFY_MEM=${VERIFY_MEM:-512m}
TZ_LOCAL=${TZ_LOCAL:-Asia/Taipei}
HOST_TAG=${HOST_TAG:-$(hostname -s)}
SITE=${SITE_NAME:-OLDLAND}

MODE=${1:-}
LABEL=${2:-}
NOW_UTC=$(date -u +%Y%m%dT%H%M%SZ)
T0=$(date +%s.%N)
WORK=""
VC=""                                               # 還原檢查容器名稱
STEP="init"

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
el() { awk -v a="$1" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }'; }
jstr() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$1"; }

TG_ENV=${OLB_TG_ENV:-/etc/oldland-backup/telegram.env}
[ -r "$TG_ENV" ] && . "$TG_ENV"
DIRECT_FLAG=$ROOT/.direct-alert                      # VPS 直接送過警報的時間（資料庫連不上時）；恢復時用
tg_send() { # Telegram 私訊。token 不放在指令列與紀錄裡（curl 從標準輸入讀網址）；成功回 0
    [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] || return 2
    local code
    code=$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_CHAT_ID" \
        | curl -sS -m 20 -o /dev/null -w '%{http_code}' -K - --data-urlencode "text=$1" --data-urlencode "disable_web_page_preview=true" 2>/dev/null) || code=000
    [ "$code" = 200 ]
}
notify_direct() { # 資料庫連不上時才用：VPS 自己送（6 小時內不重送）
    local msg="$1" now last=0
    now=$(date +%s)
    [ -f "$DIRECT_FLAG" ] && last=$(cat "$DIRECT_FLAG" 2>/dev/null || echo 0)
    if [ $((now - last)) -lt 21600 ]; then log "（6 小時內已直接通知過，這次不重送）"; return 0; fi
    if tg_send "$msg"; then echo "$now" > "$DIRECT_FLAG"; log "已從 VPS 直接送出 Telegram 通知"
    else log "VPS 直接通知失敗（沒有設定 telegram.env，或 Telegram 沒收下）"; fi
}

psql_q() { # psql（容器）對正式資料庫：$1 = SQL（從標準輸入送，才能用 :'變數'）；其餘參數原樣傳給 psql
    local sql=$1; shift
    printf '%s\n' "$sql" | docker run --rm -i --network host -e PGPASSFILE=/pgpass -e PGSSLMODE=require -e PGCONNECT_TIMEOUT=20 \
        -v "$PGPASS":/pgpass:ro "$PG_IMAGE" \
        psql -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -X -At -v ON_ERROR_STOP=1 "$@" -f -
}

REPORT_OUT=""
report() { # 回報到資料庫；成功回 0（REPORT_OUT＝資料庫的回應）。資料庫連不上時回 1（呼叫端決定要不要由 VPS 直接通知）
    REPORT_OUT=$(psql_q "select public.ops_backup_report(:'j'::jsonb)" -v j="$1" 2>/dev/null) && [ -n "$REPORT_OUT" ] && return 0
    log "回報資料庫失敗"; return 1
}

cleanup() {
    [ -n "$VC" ] && docker rm -f -v "$VC" >/dev/null 2>&1 || true
    [ -n "$WORK" ] && [ -d "$WORK" ] && rm -rf "$WORK" || true
}

fail() {
    local why=$1
    log "失敗：$why（步驟 $STEP）"
    [ -n "$WORK" ] && [ -f "$WORK/toc.txt" ] && cp "$WORK/toc.txt" "$ROOT/last-fail-toc.txt" 2>/dev/null || true
    if report "{\"ok\": false, \"kind\": $(jstr "${KIND:-$MODE}"), \"label\": $(jstr "$LABEL"), \"host\": $(jstr "$HOST_TAG"), \"step\": $(jstr "$STEP"), \"err\": $(jstr "${why:0:400}"), \"total_s\": $(el "$T0")}"; then
        log "已回報資料庫（Telegram 通知由資料庫送，6 小時內合併）"
    else
        notify_direct "🔴 $SITE 資料庫外備份失敗（資料庫也連不上，由 VPS 直接通知）"$'\n'"主機：$HOST_TAG"$'\n'"步驟：$STEP"$'\n'"原因：${why:0:300}"$'\n'"紀錄：VPS /var/log/oldland-backup.log"
    fi
    cleanup
    exit 1
}

# 公開與 auth 的每張表的確切筆數：schema.table|筆數（一行一張）
COUNT_SQL="select n.nspname || '.' || c.relname || '|' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and n.nspname in ('public', 'auth') and not c.relispartition order by 1"
# 一定要在備份裡的資料表（缺任何一張＝備份不完整）
REQ_TABLES="auth.users auth.identities auth.refresh_tokens public.profiles public.saves public.save_backups public.game_config public.mails public.stalls public.stall_items public.runs public.raid_rooms public.audit_log public.asset_log public.restarts public.ops_events"

do_status() {
    echo "== $ROOT"
    for d in daily weekly pre; do
        echo "-- $d"
        { ls -1t "$ROOT/$d" 2>/dev/null | grep '\.age$' || true; } | while read -r f; do
            printf '  %s  %s\n' "$(du -h "$ROOT/$d/$f" | cut -f1)" "$f"
        done
    done
    echo "-- 磁碟"; df -h "$ROOT" | tail -1
    echo "-- 最近 10 行紀錄"; tail -n 10 /var/log/oldland-backup.log 2>/dev/null || true
}

rotate() { # $1 = 資料夾，$2 = 保留份數（依檔名時間新到舊）
    local dir=$1 keep=$2 n=0
    { ls -1 "$dir" 2>/dev/null | grep '\.dump\.age$' || true; } | sort -r | while read -r f; do
        n=$((n + 1))
        if [ $n -gt "$keep" ]; then
            local base=${f%.dump.age}
            rm -f "$dir/$base".dump.age "$dir/$base".dump.age.sha256 "$dir/$base".manifest.json "$dir/$base".toc.txt
            log "輪替刪除 $dir/$base"
        fi
    done
}

case "$MODE" in
    daily) KIND=daily; DEST=$ROOT/daily ;;
    pre) [ -n "$LABEL" ] || { echo "用法：$0 pre <標籤，例如 v1.19.0>" >&2; exit 2; }
         [[ "$LABEL" =~ ^[A-Za-z0-9._-]{1,40}$ ]] || { echo "標籤只能用英數 . _ -" >&2; exit 2; }
         KIND=pre; DEST=$ROOT/pre ;;
    status) do_status; exit 0 ;;
    test-notify)
        if tg_send "🔔 $SITE 營運通知測試（VPS 端，$HOST_TAG）"$'\n'"時間：$(TZ=$TZ_LOCAL date '+%m-%d %H:%M:%S')（台灣）"$'\n'"收到這則＝資料庫連不上時，VPS 也能直接通知你。"; then
            echo "已送出（Telegram 回 200）"; exit 0
        else echo "送出失敗：沒有 $TG_ENV，或 Telegram 沒收下（token／chat id 錯、還沒對 bot 按 /start）" >&2; exit 1; fi ;;
    *) echo "用法：$0 daily | pre <標籤> | status | test-notify" >&2; exit 2 ;;
esac

trap 'fail "指令失敗（第 $LINENO 行）"' ERR   # 只有備份模式才把錯誤當成備份失敗（status／test-notify 不回報）
trap cleanup EXIT

# ── 0. 前置檢查
STEP=lock
exec 9>"${OLB_LOCK:-/run/oldland-backup.lock}"
flock -n 9 || fail "上一次備份還在執行"
STEP=precheck
for b in docker age python3 curl flock sha256sum; do command -v $b >/dev/null || fail "缺少指令 $b"; done
[ -r "$PGPASS" ] || fail "缺少 $PGPASS"
[ -s "$RECIPIENT" ] || fail "缺少 age 公鑰 $RECIPIENT"
mkdir -p "$ROOT/daily" "$ROOT/weekly" "$ROOT/pre"
FREE_MB=$(df -Pm "$ROOT" | awk 'NR == 2 { print $4 }')
[ "$FREE_MB" -ge "$MIN_FREE_MB" ] || fail "磁碟剩 ${FREE_MB} MB（下限 ${MIN_FREE_MB} MB）"
WORK=$(mktemp -d "$ROOT/.work.XXXXXX")
chmod 700 "$WORK"
NAME="oldland-$NOW_UTC-$KIND${LABEL:+-$LABEL}"
log "開始 $NAME"

# ── 1. pg_dump
STEP=dump
TD=$(date +%s.%N)
docker run --rm --network host -e PGPASSFILE=/pgpass -e PGSSLMODE=require -e PGCONNECT_TIMEOUT=20 \
    -v "$PGPASS":/pgpass:ro -v "$WORK":/w "$PG_IMAGE" \
    pg_dump -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -Fc -Z 6 --lock-wait-timeout=60s -f /w/db.dump 2> "$WORK/dump.err" \
    || fail "pg_dump 失敗：$(tail -c 300 "$WORK/dump.err")"
DUMP_S=$(el "$TD")
BYTES_RAW=$(stat -c %s "$WORK/db.dump")
[ "$BYTES_RAW" -gt 100000 ] || fail "備份檔太小（$BYTES_RAW bytes）"
SHA_RAW=$(sha256sum "$WORK/db.dump" | cut -d' ' -f1)
# 備份完成後的線上筆數（之後拿來比對；備份期間玩家照常遊玩，熱門表會有小差異）
STEP=live_counts
psql_q "$COUNT_SQL" > "$WORK/live.txt" || fail "讀取線上筆數失敗"

# ── 2. 完整性檢查
STEP=toc
docker run --rm --network none -v "$WORK":/w "$PG_IMAGE" pg_restore --list /w/db.dump > "$WORK/toc.txt" || fail "pg_restore --list 讀不出備份目錄"
TOC_N=$(grep -cv '^;' "$WORK/toc.txt" || true)
MISSING=""
for t in $REQ_TABLES; do
    s=${t%%.*}; r=${t#*.}
    grep -q "TABLE DATA $s $r " "$WORK/toc.txt" || MISSING="$MISSING $t"
done
[ -z "$MISSING" ] || fail "備份缺少資料表：$MISSING"
for x in "FUNCTION public " "POLICY public " "ACL public " "TABLE DATA cron job " "TABLE DATA vault secrets "; do
    grep -q "$x" "$WORK/toc.txt" || fail "備份目錄裡沒有 $x"
done

STEP=verify_restore
TV=$(date +%s.%N)
VC="olb-verify-$$"
docker run -d --name "$VC" --network none --cpus "$VERIFY_CPUS" --memory "$VERIFY_MEM" \
    -e POSTGRES_PASSWORD=verify -e POSTGRES_HOST_AUTH_METHOD=trust -v "$WORK":/w "$PG_IMAGE" \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off >/dev/null
# 用 TCP（-h localhost）問：容器第一次啟動時會先開一個只聽 unix socket 的暫時伺服器做初始化、再關掉重開；
#   用 socket 問會把它當成已經就緒，下一刻正好在重開就誤判「沒有啟動」（2026-12-26 公開測試服每日備份因此失敗一次）
for i in $(seq 1 120); do docker exec "$VC" pg_isready -U postgres -h localhost -q 2>/dev/null && break; sleep 1; done
docker exec "$VC" pg_isready -U postgres -h localhost -q || fail "還原檢查用的資料庫沒有啟動"
sleep 2
docker exec -i "$VC" psql -U postgres -X -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
-- 只為了讓 public＋auth 能完整還原：Supabase 的角色與 extensions schema（不是正式設定）
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create role authenticator nologin; create role supabase_auth_admin nologin; create role supabase_admin nologin;
create schema extensions; create extension pgcrypto with schema extensions; create extension "uuid-ossp" with schema extensions;
create schema auth;   -- pg_restore -n 不會自己建立 schema
SQL
docker exec "$VC" pg_restore -U postgres -d postgres -n public -n auth --no-owner --no-privileges /w/db.dump 2> "$WORK/restore.err" || true
RERR=$(grep -c 'ERROR' "$WORK/restore.err" || true)
docker exec "$VC" psql -U postgres -X -At -c "$COUNT_SQL" > "$WORK/restored.txt" || fail "讀取還原後的筆數失敗"
docker rm -f -v "$VC" >/dev/null; VC=""
VERIFY_S=$(el "$TV")
# 比對：還原後每張表都要有；線上有資料的表還原後不能是空的；帳號與存檔類的表差距不超過 2 筆（備份期間的新帳號）
CMP=$(python3 - "$WORK/live.txt" "$WORK/restored.txt" <<'PY'
import sys, json
def rd(p):
    d = {}
    for l in open(p):
        l = l.strip()
        if '|' in l: k, v = l.rsplit('|', 1); d[k] = int(v)
    return d
live, rest = rd(sys.argv[1]), rd(sys.argv[2])
key = {'auth.users', 'auth.identities', 'public.profiles', 'public.saves'}
bad, diff = [], {}
for k, v in live.items():
    r = rest.get(k)
    if r is None: bad.append(k + ':missing'); continue
    if r != v: diff[k] = r - v
    if v > 0 and r == 0: bad.append(k + ':empty')
    if k in key and abs(r - v) > 2: bad.append(k + ':%+d' % (r - v))
print(json.dumps({'tables': len(rest), 'rows': sum(rest.values()), 'live_rows': sum(live.values()), 'diff': diff, 'bad': bad,
                  'users': rest.get('auth.users', 0), 'saves': rest.get('public.saves', 0)}, ensure_ascii=False))
PY
) || fail "筆數比對程式失敗"
echo "$CMP" > "$WORK/compare.json"
BAD=$(python3 -c 'import json,sys; print(" ".join(json.load(open(sys.argv[1]))["bad"]))' "$WORK/compare.json")
[ "$RERR" -eq 0 ] || fail "還原檢查有 $RERR 個錯誤：$(grep ERROR "$WORK/restore.err" | head -3 | tr '\n' ' ' | cut -c1-300)"
[ -z "$BAD" ] || fail "還原後的筆數不符：$BAD"

# ── 3. 加密與存放
STEP=encrypt
age -R "$RECIPIENT" -o "$WORK/db.dump.age" "$WORK/db.dump"
rm -f "$WORK/db.dump"                                  # 明文不落地保存
BYTES=$(stat -c %s "$WORK/db.dump.age")
SHA=$(sha256sum "$WORK/db.dump.age" | cut -d' ' -f1)
STEP=store
mv "$WORK/db.dump.age" "$DEST/$NAME.dump.age"
echo "$SHA  $NAME.dump.age" > "$DEST/$NAME.dump.age.sha256"
cp "$WORK/toc.txt" "$DEST/$NAME.toc.txt"
DOW=$(TZ=$TZ_LOCAL date +%u)                           # 7 = 週日（台灣時間）
WEEKLY=false
if [ "$KIND" = daily ] && [ "$DOW" = 7 ]; then
    ln -f "$DEST/$NAME.dump.age" "$ROOT/weekly/$NAME.dump.age"
    ln -f "$DEST/$NAME.dump.age.sha256" "$ROOT/weekly/$NAME.dump.age.sha256"
    cp "$WORK/toc.txt" "$ROOT/weekly/$NAME.toc.txt"
    WEEKLY=true
fi
TOTAL_S=$(el "$T0")
MANIFEST=$(cat <<EOF
{"ok": true, "kind": "$KIND", "label": $(jstr "$LABEL"), "host": $(jstr "$HOST_TAG"), "name": "$NAME",
 "bytes": $BYTES, "bytes_raw": $BYTES_RAW, "sha256": "$SHA", "sha256_raw": "$SHA_RAW",
 "dump_s": $DUMP_S, "verify_s": $VERIFY_S, "total_s": $TOTAL_S, "toc": $TOC_N, "restore_err": $RERR, "weekly": $WEEKLY,
 "check": $CMP, "free_mb": $FREE_MB}
EOF
)
echo "$MANIFEST" > "$DEST/$NAME.manifest.json"
[ "$WEEKLY" = true ] && cp "$DEST/$NAME.manifest.json" "$ROOT/weekly/"

# ── 4. 輪替
STEP=rotate
rotate "$ROOT/daily" "$KEEP_DAILY"
rotate "$ROOT/weekly" "$KEEP_WEEKLY"
rotate "$ROOT/pre" "$KEEP_PRE"

# ── 5. 回報
STEP=report
if report "$(echo "$MANIFEST" | tr '\n' ' ')"; then
    if [ -f "$DIRECT_FLAG" ]; then                     # 之前資料庫連不上、VPS 直接送過警報 → 補一則恢復（資料庫已經送過恢復就不重複）
        case "$REPORT_OUT" in *'"recovered": true'*) ;; *) tg_send "🟢 $SITE 資料庫外備份恢復正常（$HOST_TAG）"$'\n'"$(TZ=$TZ_LOCAL date '+%m-%d %H:%M')（台灣）備份成功、已回報資料庫。" || true ;; esac
        rm -f "$DIRECT_FLAG"
    fi
else
    notify_direct "🟠 $SITE 備份成功，但回報資料庫失敗（$HOST_TAG）"$'\n'"備份檔在 VPS；資料庫那邊 26 小時後會判定逾時。請檢查資料庫連線。"
fi
log "完成 $NAME：加密後 $BYTES bytes、pg_dump ${DUMP_S}s、還原檢查 ${VERIFY_S}s、合計 ${TOTAL_S}s"
trap - ERR
exit 0
