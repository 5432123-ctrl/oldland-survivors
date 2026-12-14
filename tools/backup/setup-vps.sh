#!/usr/bin/env bash
# OLDLAND 資料庫外備份：在 VPS 上一次性安裝（root 執行；重複執行不會覆蓋已經有的密碼與金鑰）。
#   先把 tools/backup/ 整個資料夾複製到 VPS（例：/opt/oldland-backup/），再執行：sudo bash /opt/oldland-backup/setup-vps.sh
#
# 做的事（只新增，不改既有的服務：LiveKit、n8n、其他容器都不動）：
#   1. 安裝 age（加密）、python3、curl；下載 postgres:17-alpine 映像（pg_dump／pg_restore／還原檢查用）
#   2. 建立 /etc/oldland-backup（700）與 /var/backups/oldland/{daily,weekly,pre}
#   3. 產生資料庫角色 oldland_backup 的隨機密碼，只存在 /etc/oldland-backup/pgpass（600）；
#      另外產生「SCRAM 驗證碼」SQL（/etc/oldland-backup/role-password.sql）給資料庫設定用——驗證碼不是密碼，拿到它也登入不了。
#   4. 產生 age 金鑰：公鑰留在 VPS（加密用）；私鑰（解密用）先放在 /etc/oldland-backup/PRIVATE-age-key.txt，
#      必須搬到 VPS 以外（經營者保管）後從 VPS 刪除，見災難復原操作手冊〈金鑰保管〉。
#   5. cron：每天 19:17 UTC（台灣 03:17）每日備份；logrotate。
set -Eeuo pipefail
umask 077
[ "$(id -u)" = 0 ] || { echo "請用 root 執行" >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
ETC=/etc/oldland-backup
OPT=/opt/oldland-backup
ROOT=/var/backups/oldland
PGHOST_DEFAULT=aws-1-ap-northeast-2.pooler.supabase.com     # Supabase 的 Session pooler（IPv4；直接連線只有 IPv6）
PGUSER_DEFAULT=oldland_backup.odnhsczwyzajolgubmgg          # 角色.專案代號（pooler 的寫法）

echo "== 1. 套件"
command -v docker >/dev/null || { echo "這台 VPS 沒有 docker" >&2; exit 1; }
need=()
for b in age python3 curl flock; do command -v $b >/dev/null || need+=("$b"); done
if [ ${#need[@]} -gt 0 ]; then
    pk=(); for b in "${need[@]}"; do case $b in flock) pk+=(util-linux) ;; *) pk+=("$b") ;; esac; done
    apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${pk[@]}"
fi
docker pull -q postgres:17-alpine
# VPS 每天有 docker image prune -af（清掉沒有容器在用的映像）：留一個不執行的容器，讓備份用的映像不被清掉（不必每天重新下載）
docker container inspect olb-keep >/dev/null 2>&1 || docker create --name olb-keep --label oldland=backup postgres:17-alpine true >/dev/null

echo "== 2. 資料夾"
install -d -m 700 "$ETC" "$ROOT" "$ROOT/daily" "$ROOT/weekly" "$ROOT/pre"
install -d -m 755 "$OPT"
if [ "$HERE" != "$OPT" ]; then install -m 755 "$HERE/oldland-backup.sh" "$OPT/oldland-backup.sh"; fi
chmod 755 "$OPT/oldland-backup.sh"

echo "== 3. 設定與資料庫密碼"
if [ ! -f "$ETC/backup.env" ]; then
    cat > "$ETC/backup.env" <<EOF
# OLDLAND 備份設定（root 0600；不要放進 git）
PGHOST=$PGHOST_DEFAULT
PGPORT=5432
PGDATABASE=postgres
PGUSER=$PGUSER_DEFAULT
BACKUP_ROOT=$ROOT
HOST_TAG=$(hostname -s)
# Telegram 通知的憑證不放這裡：由經營者執行 set-telegram.sh 寫到 /etc/oldland-backup/telegram.env
EOF
    chmod 600 "$ETC/backup.env"
fi
if [ ! -f "$ETC/pgpass" ]; then
    PW=$(python3 -c 'import secrets, string; a = string.ascii_letters + string.digits; print("".join(secrets.choice(a) for _ in range(40)))')
    printf '%s:5432:postgres:%s:%s\n' "$PGHOST_DEFAULT" "$PGUSER_DEFAULT" "$PW" > "$ETC/pgpass"
    chmod 600 "$ETC/pgpass"
    VER=$(printf '%s' "$PW" | python3 -c '
import sys, os, hashlib, hmac, base64
pw = sys.stdin.read().encode(); salt = os.urandom(16); it = 4096
s = hashlib.pbkdf2_hmac("sha256", pw, salt, it)
ck = hmac.new(s, b"Client Key", "sha256").digest(); sk = hmac.new(s, b"Server Key", "sha256").digest()
b = lambda x: base64.b64encode(x).decode()
print("SCRAM-SHA-256$%d:%s$%s:%s" % (it, b(salt), b(hashlib.sha256(ck).digest()), b(sk)))')
    unset PW
    printf -- "-- 在 Supabase SQL Editor 執行（只含 SCRAM 驗證碼，不含密碼）\nalter role oldland_backup with login password '%s';\n" "$VER" > "$ETC/role-password.sql"
    chmod 600 "$ETC/role-password.sql"
    echo "已產生資料庫密碼（只在 $ETC/pgpass）與 $ETC/role-password.sql"
else
    echo "pgpass 已存在：不重產"
fi

echo "== 4. age 金鑰"
if [ ! -s "$ETC/age-recipient.txt" ]; then
    age-keygen -o "$ETC/PRIVATE-age-key.txt" 2>/dev/null
    age-keygen -y "$ETC/PRIVATE-age-key.txt" > "$ETC/age-recipient.txt"
    chmod 600 "$ETC/PRIVATE-age-key.txt"; chmod 644 "$ETC/age-recipient.txt"
    echo "公鑰：$(cat "$ETC/age-recipient.txt")"
    echo "！私鑰在 $ETC/PRIVATE-age-key.txt：演練完要搬到 VPS 以外保管，然後 shred -u 刪除"
else
    echo "公鑰已存在：$(cat "$ETC/age-recipient.txt")"
fi

echo "== 5. 排程"
cat > /etc/cron.d/oldland-backup <<EOF
# OLDLAND 資料庫外備份（tools/backup/oldland-backup.sh）。每天 19:17 UTC＝台灣 03:17（離峰）
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 19 * * * root $OPT/oldland-backup.sh daily >> /var/log/oldland-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/oldland-backup
cat > /etc/logrotate.d/oldland-backup <<'EOF'
/var/log/oldland-backup.log {
    monthly
    rotate 12
    compress
    missingok
    notifempty
}
EOF
touch /var/log/oldland-backup.log; chmod 640 /var/log/oldland-backup.log
echo "完成。下一步：在資料庫套用 supabase/patch-backup.sql 與 $ETC/role-password.sql，然後執行 $OPT/oldland-backup.sh daily"
