#!/usr/bin/env bash
# OLDLAND 災難復原演練：把一份「加密的資料庫外備份」還原成一套隔離的 Supabase 核心服務，確認真的能恢復遊戲營運。
#   sudo bash drill.sh <備份檔.dump.age> <age 私鑰檔> [演練帳號的 refresh token 檔]
#
# 隔離：全部在本機 Docker（連接埠只開在 127.0.0.1），用全新的 JWT 密鑰；不裝 pg_net／pg_cron（還原的排程與對外呼叫都不會執行），
#       Vault 的密鑰在新環境解不開（本來就是這樣，正式復原時要重新輸入）。完全不寫入正式資料庫。結束後整套刪除。
# 模擬的是「Supabase 專案整個遺失，還原到一個新專案」：
#   新的 supabase/postgres ＋ GoTrue（帳號服務，自己建立 auth 結構）＋ PostgREST（遊戲呼叫的 API），
#   再從備份還原 public 的結構與資料、auth 的資料（帳號、身分、登入憑證）。
# 驗證：帳號登入（演練帳號用原本的 refresh token 換到新的登入）、存檔、新訪客註冊、GM 權限、一般玩家與未登入的權限邊界、
#       交易市場、信件、團本、設定，以及函式／資料表權限與 RLS 政策和正式服一致（雜湊比對，正式服那一份由 SQL Editor 唯讀查詢）。
# 結果：/var/backups/oldland/drill/<時間>/report.json（不含玩家資料：只有筆數、雜湊、耗時、通過與否）
set -Eeu   # 不用 pipefail：這是檢查程式，grep 沒找到（＝沒有錯誤）不能當成中斷；每一項都有明確的 ck 判定
umask 077
[ "$(id -u)" = 0 ] || { echo "請用 root 執行" >&2; exit 1; }
ENC=${1:?用法：drill.sh <備份檔.dump.age> <age 私鑰檔> [refresh token 檔]}
KEY=${2:?缺 age 私鑰檔}
TOKF=${3:-}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT=/var/backups/oldland/drill/$STAMP
mkdir -p "$OUT"; chmod 700 "$OUT"
W=$(mktemp -d /var/backups/oldland/.drill.XXXXXX)
NET=olb-drill
DB=olb-drill-db; AUTH=olb-drill-auth; REST=olb-drill-rest
P_AUTH=59999; P_REST=53000
DB_IMAGE=${DRILL_DB_IMAGE:-}
AUTH_IMAGE=${DRILL_AUTH_IMAGE:-}
REST_IMAGE=${DRILL_REST_IMAGE:-postgrest/postgrest:latest}
PW=$(python3 -c 'import secrets; print(secrets.token_hex(20))')
JWT=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
T0=$(date +%s.%N)
el() { awk -v a="$1" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }'; }
log() { printf '%s %s\n' "$(date -u +%T)" "$*" | tee -a "$OUT/drill.log"; }
down() { docker rm -f -v "$AUTH" "$REST" "$DB" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; }
trap '[ -n "${DRILL_KEEP:-}" ] || down; rm -rf "$W"' EXIT
trap 'log "✗ 演練中斷：第 $LINENO 行"' ERR
latest_tag() { # Docker Hub 上符合前綴的最新標籤
    curl -fsS -m 20 "https://hub.docker.com/v2/repositories/$1/tags?page_size=100&ordering=last_updated&name=$2" \
        | python3 -c 'import json,sys,re; r=[t["name"] for t in json.load(sys.stdin)["results"] if re.fullmatch(sys.argv[1], t["name"])]; print(r[0] if r else "")' "$3"
}
[ -n "$DB_IMAGE" ] || DB_IMAGE="supabase/postgres:$(latest_tag supabase/postgres 17. '17\.[0-9]+\.[0-9]+\.[0-9]+')"
[ -n "$AUTH_IMAGE" ] || AUTH_IMAGE="supabase/gotrue:$(latest_tag supabase/gotrue v2. 'v2\.[0-9]+\.[0-9]+')"
log "映像：$DB_IMAGE  $AUTH_IMAGE  $REST_IMAGE"
declare -A R   # 結果
pass=0; fail=0; FAILS=()
ck() { if [ "$1" = 1 ]; then pass=$((pass + 1)); log "✓ $2"; else fail=$((fail + 1)); FAILS+=("$2"); log "✗ $2 ${3:-}"; fi }

# ── 1. 解密
TD=$(date +%s.%N)
(cd "$(dirname "$ENC")" && sha256sum -c "$(basename "$ENC").sha256" --status) || { log "加密檔 sha256 不符"; exit 1; }
age -d -i "$KEY" -o "$W/db.dump" "$ENC"
chmod 755 "$W"; chmod 644 "$W/db.dump"   # 容器裡的 postgres 使用者要讀得到；上層 /var/backups/oldland 仍然只有 root 能進
R[decrypt_s]=$(el "$TD")
SHA_RAW=$(sha256sum "$W/db.dump" | cut -d' ' -f1)
MAN="${ENC%.dump.age}.manifest.json"
EXP_RAW=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("sha256_raw",""))' "$MAN" 2>/dev/null || echo "")
ck "$([ -n "$EXP_RAW" ] && [ "$SHA_RAW" = "$EXP_RAW" ] && echo 1 || echo 0)" "解密後的內容和備份當下的 sha256 相同"

# ── 2. 拉起一套新的 Supabase 核心（資料庫＋帳號服務＋API）
TS=$(date +%s.%N)
docker pull -q "$DB_IMAGE" >/dev/null; docker pull -q "$AUTH_IMAGE" >/dev/null; docker pull -q "$REST_IMAGE" >/dev/null
R[pull_s]=$(el "$TS")
TS=$(date +%s.%N)
down; docker network create "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" --cpus 1 --memory 1g -v "$W":/w:ro \
    -e POSTGRES_PASSWORD="$PW" -e JWT_SECRET="$JWT" -e JWT_EXP=3600 -e POSTGRES_DB=postgres "$DB_IMAGE" \
    postgres -c config_file=/etc/postgresql/postgresql.conf -c fsync=off >/dev/null
for i in $(seq 1 120); do docker exec "$DB" pg_isready -U postgres -h localhost -q 2>/dev/null && break; sleep 1; done
sleep 5
SQ() { docker exec -i -e PGPASSWORD="$PW" "$DB" psql -h localhost -U supabase_admin -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }
SQ <<SQL >/dev/null
alter role authenticator with password '$PW';
alter role supabase_auth_admin with password '$PW';
do \$\$ begin if not exists (select 1 from pg_roles where rolname = 'oldland_backup') then create role oldland_backup nologin; end if; end \$\$;
SQL
docker run -d --name "$AUTH" --network "$NET" --cpus 0.5 --memory 256m -p 127.0.0.1:$P_AUTH:9999 \
    -e GOTRUE_API_HOST=0.0.0.0 -e PORT=9999 -e API_EXTERNAL_URL=http://localhost:$P_AUTH \
    -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_DATABASE_URL="postgres://supabase_auth_admin:$PW@$DB:5432/postgres" \
    -e GOTRUE_SITE_URL=http://localhost -e GOTRUE_JWT_SECRET="$JWT" -e GOTRUE_JWT_EXP=3600 -e GOTRUE_JWT_AUD=authenticated \
    -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_JWT_ADMIN_ROLES=service_role \
    -e GOTRUE_EXTERNAL_ANONYMOUS_USERS_ENABLED=true -e GOTRUE_DISABLE_SIGNUP=false -e GOTRUE_MAILER_AUTOCONFIRM=true \
    -e GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true -e GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL=10 "$AUTH_IMAGE" >/dev/null
for i in $(seq 1 90); do curl -fsS -m 3 "http://127.0.0.1:$P_AUTH/health" >/dev/null 2>&1 && break; sleep 1; done
ck "$(curl -fsS -m 3 "http://127.0.0.1:$P_AUTH/health" >/dev/null 2>&1 && echo 1 || echo 0)" "帳號服務（GoTrue）在新資料庫上建立 auth 結構並啟動"
R[stack_s]=$(el "$TS")

# ── 3. 還原：public 的結構與資料、auth 的資料
TR=$(date +%s.%N)
docker exec "$DB" pg_restore --list /w/db.dump > "$W/toc.txt"
grep -v -E ' (auth|cron|vault|net|storage|realtime|graphql|graphql_public|extensions|supabase_functions|pgbouncer) ' "$W/toc.txt" | grep -E ' public |SCHEMA - public' > "$W/l_public.txt" || true
grep -E '(TABLE DATA|SEQUENCE SET) auth ' "$W/toc.txt" | grep -v -E ' schema_migrations | instances ' > "$W/l_auth.txt" || true
# 先暫停 Supabase 在 public 的「預設權限」（新物件自動開放給 anon／authenticated／service_role）。
# 正式服是逐一 revoke 才收緊的；備份裡的權限只記錄「和 PostgreSQL 預設的差異」，不會再 revoke 一次，
# 不暫停的話還原出來的內部函式與資料表會對所有人開放。備份最後的 DEFAULT ACL 會把預設權限放回去。
DACL=""
for r in postgres supabase_admin; do for o in TABLES FUNCTIONS SEQUENCES; do
    DACL+="alter default privileges for role $r in schema public revoke all on $o from anon, authenticated, service_role;"
done; done
docker exec -i -e PGPASSWORD="$PW" "$DB" psql -h localhost -U supabase_admin -d postgres -qAt -v ON_ERROR_STOP=1 -c "$DACL" >/dev/null
# 正式服的 public 結構（函式、表、RLS、權限）：用 supabase_admin（超級使用者）還原，保留擁有者與權限
docker exec -i -e PGPASSWORD="$PW" "$DB" pg_restore -h localhost -U supabase_admin -d postgres --schema-only -L /dev/stdin /w/db.dump < <(grep -v 'TABLE DATA\|SEQUENCE SET' "$W/l_public.txt") 2> "$W/r_schema.err" || true
# 資料：public＋auth，關掉觸發器（還原時不重算任何東西）
cat "$W/l_public.txt" "$W/l_auth.txt" | grep -E 'TABLE DATA|SEQUENCE SET' > "$W/l_data.txt"
docker exec -i -e PGPASSWORD="$PW" "$DB" pg_restore -h localhost -U supabase_admin -d postgres --data-only --disable-triggers -L /dev/stdin /w/db.dump < "$W/l_data.txt" 2> "$W/r_data.err" || true
R[restore_s]=$(el "$TR")
SE=$(grep -c 'ERROR' "$W/r_schema.err" || true); DE=$(grep -c 'ERROR' "$W/r_data.err" || true)
grep 'ERROR' "$W/r_schema.err" "$W/r_data.err" | sed 's/^[^:]*://' | sort | uniq -c | head -20 > "$OUT/restore-errors.txt" || true
# 預期且無害的錯誤：public schema 已存在、正式服專用角色的 GRANT
UNEXP=$(grep 'ERROR' "$W/r_schema.err" "$W/r_data.err" | grep -v -E 'schema "public" already exists|role "(supabase_read_only_user|oldland_backup)" does not exist' | wc -l)
ck "$([ "$UNEXP" -eq 0 ] && echo 1 || echo 0)" "還原沒有非預期的錯誤（結構 $SE、資料 $DE 個錯誤，非預期 $UNEXP 個；明細 restore-errors.txt）"
docker restart "$AUTH" >/dev/null   # 讓帳號服務重新讀取還原後的帳號
for i in $(seq 1 60); do curl -fsS -m 3 "http://127.0.0.1:$P_AUTH/health" >/dev/null 2>&1 && break; sleep 1; done
docker run -d --name "$REST" --network "$NET" --cpus 0.5 --memory 256m -p 127.0.0.1:$P_REST:3000 \
    -e PGRST_DB_URI="postgres://authenticator:$PW@$DB:5432/postgres" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
    -e PGRST_JWT_SECRET="$JWT" -e PGRST_DB_USE_LEGACY_GUCS=false "$REST_IMAGE" >/dev/null
for i in $(seq 1 60); do curl -fsS -m 3 "http://127.0.0.1:$P_REST/" >/dev/null 2>&1 && break; sleep 1; done
R[total_restore_s]=$(el "$TS")

# ── 4. 資料一致性（和備份裡的筆數比；和正式服的比對用下面輸出的雜湊）
COUNT_SQL="select n.nspname || '.' || c.relname || '|' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r','p') and n.nspname in ('public','auth') and not c.relispartition order by 1"
SQ -c "$COUNT_SQL" > "$OUT/counts.txt"
# 備份裡每張表的筆數（從備份本身數 COPY 的列數）
for t in public.saves public.profiles auth.users auth.identities auth.refresh_tokens public.mails public.stalls public.stall_items public.raid_rooms public.game_config public.save_backups; do
    s=${t%%.*}; r=${t#*.}
    inb=$(docker exec "$DB" pg_restore -a -n "$s" -t "$r" -f - /w/db.dump 2>/dev/null | awk '/^COPY /{f=1;next} /^\\\.$/{f=0} f{n++} END{print n+0}')
    got=$(grep "^$t|" "$OUT/counts.txt" | cut -d'|' -f2)
    ck "$([ "$inb" = "$got" ] && echo 1 || echo 0)" "$t 筆數和備份相同（$got）" "備份 $inb"
    R["n_$t"]=$got
done
# 正式服比對用的雜湊（同一段 SQL 在正式服 SQL Editor 唯讀執行，看 tools/backup/drill-compare.sql）
CUT=$(basename "$ENC" | sed -E 's/^oldland-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z.*/\1-\2-\3T\4:\5:\6Z/')
R[cut]=$CUT
SQ -q -v cut="$CUT" -f - < "$(dirname "$0")/drill-compare.sql" > "$OUT/hashes.txt" 2>"$W/h.err" || log "雜湊查詢失敗：$(head -c 300 "$W/h.err")"

# ── 5. 用真的帳號服務與 API 走一次遊戲會做的事
A="http://127.0.0.1:$P_AUTH"; API="http://127.0.0.1:$P_REST"
mint() { python3 - "$JWT" "$1" "$2" <<'PY'
import sys, json, hmac, hashlib, base64, time
k, sub, role = sys.argv[1], sys.argv[2], sys.argv[3]
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
h = b(json.dumps({'alg': 'HS256', 'typ': 'JWT'}).encode()); t = int(time.time())
p = {'role': role, 'iat': t, 'exp': t + 600}
if sub: p.update({'sub': sub, 'aud': 'authenticated'})
p = b(json.dumps(p).encode())
print(h + '.' + p + '.' + b(hmac.new(k.encode(), (h + '.' + p).encode(), hashlib.sha256).digest()))
PY
}
ANON=$(mint "" anon)
rpc() { curl -sS -m 20 -o "$W/rpc.json" -w '%{http_code}' -X POST "$API/rpc/$1" -H "Authorization: Bearer $2" -H 'Content-Type: application/json' -H 'x-ol-client: prod.226.0' -d "${3:-{\}}"; }
jq_() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d, "json": json}))' "$W/rpc.json" "$1" 2>/dev/null; }

# 5a. 演練帳號：用正式服發給它的 refresh token 在新環境換登入（JWT 密鑰不同也要能換）
if [ -n "$TOKF" ] && [ -s "$TOKF" ]; then
    RT=$(tr -d ' \r\n' < "$TOKF")
    code=$(curl -sS -m 20 -o "$W/tok.json" -w '%{http_code}' -X POST "$A/token?grant_type=refresh_token" -H 'Content-Type: application/json' -d "{\"refresh_token\": \"$RT\"}")
    unset RT
    AT=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("access_token",""))' "$W/tok.json" 2>/dev/null || echo "")
    PUID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["user"]["id"])' "$W/tok.json" 2>/dev/null || echo "")
    ck "$([ "$code" = 200 ] && [ -n "$AT" ] && echo 1 || echo 0)" "演練帳號（訪客）用原本的 refresh token 在新環境登入" "HTTP $code"
    if [ -n "$AT" ]; then
        code=$(rpc account_bootstrap "$AT")
        ck "$([ "$code" = 200 ] && [ "$(jq_ 'd["name"]')" = "備份演練" ] && echo 1 || echo 0)" "演練帳號 account_bootstrap：同一個角色名稱與存檔" "HTTP $code $(head -c 200 "$W/rpc.json")"
        R[probe_rev]=$(jq_ 'd["rev"]'); R[probe_save]=$(jq_ 'json.dumps(d["data"], sort_keys=True, ensure_ascii=False)' | md5sum | cut -c1-12)
        ck "$([ "${R[probe_rev]}" = "${DRILL_REV:-x}" ] && [ "${R[probe_save]}" = "${DRILL_SAVE:-x}" ] && echo 1 || echo 0)" "演練帳號的存檔版本與內容和備份前一致（rev ${R[probe_rev]}／${R[probe_save]}，預期 ${DRILL_REV:-?}／${DRILL_SAVE:-?}）"
        code=$(rpc mail_list "$AT"); ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "信箱（mail_list）" "HTTP $code"
        R[probe_mails]=$(jq_ 'len(d) if isinstance(d, list) else len(d.get("mails", d.get("list", [])))')
        code=$(rpc stall_list "$AT" '{"p_cfg": true}'); ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "交易市場（stall_list）" "HTTP $code"
        R[market]=$(head -c 160 "$W/rpc.json" | tr -d '\n')
        code=$(rpc raid_rec "$AT" '{"p_ids": []}'); ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "團本招募（raid_rec）" "HTTP $code"
        code=$(rpc restart_state "$AT" '{"p_ch": "prod"}'); ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "營運狀態（restart_state）" "HTTP $code"
        code=$(rpc gm_overview "$AT"); ck "$([ "$code" = 403 ] || [ "$code" = 400 ] && echo 1 || echo 0)" "一般玩家不能用 GM 函式" "HTTP $code"
        # 直接查存檔表：要嘛被拒（401／403），要嘛最多只看得到自己那一筆（RLS）
        code=$(curl -sS -m 20 -o "$W/tbl.json" -w '%{http_code}' "$API/saves?select=user_id" -H "Authorization: Bearer $AT")
        others=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(sum(1 for r in d if r.get("user_id")!=sys.argv[2]) if isinstance(d,list) else 0)' "$W/tbl.json" "$PUID" 2>/dev/null || echo err)
        ck "$({ [ "$code" = 401 ] || [ "$code" = 403 ] || { [ "$code" = 200 ] && [ "$others" = 0 ]; }; } && echo 1 || echo 0)" "一般玩家直接查存檔表看不到別人的資料（RLS／權限）" "HTTP $code，別人的列 $others"
    fi
else
    log "（沒有提供演練帳號的 refresh token：略過 5a）"
fi
# 5b. 新訪客註冊（帳號服務能正常發新帳號）
code=$(curl -sS -m 20 -o "$W/new.json" -w '%{http_code}' -X POST "$A/signup" -H 'Content-Type: application/json' -d '{}')
NT=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("access_token",""))' "$W/new.json" 2>/dev/null || echo "")
ck "$([ "$code" = 200 ] && [ -n "$NT" ] && echo 1 || echo 0)" "新訪客註冊" "HTTP $code"
[ -n "$NT" ] && { code=$(rpc account_bootstrap "$NT"); ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "新訪客建立角色（account_bootstrap）" "HTTP $code"; }
# 5c. GM：還原後的 GM 帳號（JWT 由新環境簽發）能用營運函式
GMID=$(SQ -c "select id from public.profiles where role = 'gm' order by created_at limit 1")
if [ -n "$GMID" ]; then
    code=$(rpc gm_overview "$(mint "$GMID" authenticated)")
    ck "$([ "$code" = 200 ] && echo 1 || echo 0)" "GM 帳號（${GMID:0:8}）能開營運總覽（is_gm 讀到還原的角色）" "HTTP $code $(head -c 200 "$W/rpc.json")"
fi
# 5d. 未登入
code=$(curl -sS -m 20 -o "$W/rpc.json" -w '%{http_code}' "$API/profiles?select=id&limit=1" -H "Authorization: Bearer $ANON")
ck "$([ "$code" = 401 ] || [ "$code" = 403 ] || [ "$(head -c 2 "$W/rpc.json")" = '[]' ] && echo 1 || echo 0)" "未登入不能讀玩家資料表" "HTTP $code"
code=$(rpc save_put "$ANON" '{"p_data": {}, "p_rev": 0}'); ck "$([ "$code" != 200 ] && echo 1 || echo 0)" "未登入不能寫存檔" "HTTP $code"
# 資料庫層的權限（序號 sequence 在正式服本來就是 Supabase 預設開放，API 碰不到，不算）：還原後 anon 不能碰任何資料表、不能執行任何內部函式（_ 開頭），和正式服一樣
n=$(SQ -c "select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v') and has_table_privilege('anon', c.oid, 'select,insert,update,delete')")
ck "$([ "$n" = 0 ] && echo 1 || echo 0)" "anon 沒有任何 public 資料表權限（預設權限沒有被還原放大）" "$n 個"
n=$(SQ -c "select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '\_%' and has_function_privilege('anon', p.oid, 'execute')")
ck "$([ "$n" = 0 ] && echo 1 || echo 0)" "anon 不能執行任何內部函式（_ 開頭）" "$n 個"
# 5e. 正式服的排程與 Vault（新環境要重新建立，列出來給復原手冊用）
docker exec "$DB" pg_restore -a -n cron -t job -f - /w/db.dump 2>/dev/null | awk '/^COPY /{f=1;next} /^\\\.$/{f=0} f' | cut -f2,3,4 > "$OUT/cron-jobs.txt" || true
R[cron_jobs]=$(wc -l < "$OUT/cron-jobs.txt")
R[vault_secrets]=$(docker exec "$DB" pg_restore -a -n vault -t secrets -f - /w/db.dump 2>/dev/null | awk '/^COPY /{f=1;next} /^\\\.$/{f=0} f{n++} END{print n+0}')
docker exec "$DB" pg_restore -a -n vault -t secrets -f - /w/db.dump 2>/dev/null | awk '/^COPY /{f=1;next} /^\\\.$/{f=0} f' | cut -f2 > "$OUT/vault-names.txt" || true

docker logs "$AUTH" 2>&1 | grep -iE 'error|"level":"warn"' | tail -30 > "$OUT/auth-errors.txt" || true
R[total_s]=$(el "$T0")
{
    echo "{"
    echo "  \"at\": \"$STAMP\", \"backup\": \"$(basename "$ENC")\", \"images\": [\"$DB_IMAGE\", \"$AUTH_IMAGE\", \"$REST_IMAGE\"],"
    echo "  \"pass\": $pass, \"fail\": $fail, \"fails\": $(python3 -c 'import json,sys; print(json.dumps(sys.argv[1:], ensure_ascii=False))' "${FAILS[@]+"${FAILS[@]}"}"),"
    for k in "${!R[@]}"; do printf '  "%s": %s,\n' "$k" "$(python3 -c 'import json,sys; v=sys.argv[1]; print(v if v.replace(".","",1).isdigit() else json.dumps(v, ensure_ascii=False))' "${R[$k]}")"; done
    echo "  \"ok\": $([ $fail = 0 ] && echo true || echo false)"
    echo "}"
} > "$OUT/report.json"
cp "$W/toc.txt" "$OUT/" 2>/dev/null || true
log "演練結束：通過 $pass、失敗 $fail；解密 ${R[decrypt_s]}s、還原 ${R[restore_s]}s、從零到可服務 ${R[total_restore_s]}s、全程 ${R[total_s]}s；報告 $OUT/report.json"
[ $fail = 0 ] || exit 1
