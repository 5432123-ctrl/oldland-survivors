// 真實備份的隔離還原：主機上的加密備份 → 串流到這台電腦的記憶體解密 → 串流進主機上「沒有網路、資料放記憶體」的拋棄式容器。
//   node tools/rehearse/restore.mjs <主機上的 .dump.age 路徑> <私鑰檔>　　先執行 vps.sh up（看門狗與資源上限）
// 不在這台電腦存加密檔或明文；不上傳、不印出私鑰。
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decrypt } from './age.mjs'
const HOST = 'root@76.13.208.70', SSH = ['-i', path.join(os.homedir(), '.ssh/oldland_ops'), '-o', 'BatchMode=yes', HOST]
export const ssh = (cmd, input) => new Promise((res, rej) => { const p = spawn('ssh', [...SSH, cmd], { stdio: ['pipe', 'pipe', 'pipe'] }), o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d)); p.on('error', rej)
    p.on('close', (c) => (c ? rej(new Error(`ssh ${c}: ${Buffer.concat(e).toString().slice(0, 600)}`)) : res(Buffer.concat(o)))); p.stdin.on('error', () => {}); p.stdin.end(input) })
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex'), [, , ENC, KEY] = process.argv, T = Date.now(), el = () => ((Date.now() - T) / 1000).toFixed(1) + ' 秒'
if (!/^\/var\/backups\/oldland(-public)?\/(keep|daily|pre|weekly)\/[\w./-]+\.dump\.age$/.test(ENC || '') || /\.\./.test(ENC)) throw new Error('只接受備份資料夾裡的備份')
await ssh('systemctl is-active olt-watch')
const man = JSON.parse(await ssh(`cat ${ENC.replace(/dump\.age$/, 'manifest.json')}`)), enc = await ssh(`cat ${ENC}`)
if (sha(enc) !== man.sha256) throw new Error('加密檔的 SHA-256 不符'); console.log(`✓ 加密檔 SHA-256 與備份紀錄相同（${enc.length} 位元組，${el()}）`)
const raw = decrypt(enc, fs.readFileSync(KEY, 'utf8')); if (sha(raw) !== man.sha256_raw || raw.length !== man.bytes_raw) throw new Error('解密後的內容不符'); console.log(`✓ 解密後 SHA-256 與備份當下相同（${raw.length} 位元組，${el()}）`)
await ssh(`docker rm -f -v olt-db >/dev/null 2>&1; docker run -d --name olt-db --label olt=1 --cgroup-parent olt.slice --network none --cpus 1.2 --memory 2300m --tmpfs /w:size=300m --tmpfs /pg:size=1500m -e PGDATA=/pg/data -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-alpine -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_wal_size=256MB -c wal_level=minimal -c max_wal_senders=0 -c shared_buffers=256MB >/dev/null
for i in $(seq 1 60); do docker exec olt-db pg_isready -U postgres -h localhost -q && break; sleep 1; done; sleep 1`)
await ssh('docker exec -i olt-db sh -c "umask 077; cat > /w/db.dump"', raw)
console.log((await ssh(`docker exec -i olt-db sh -s`, `set -e
psql -U postgres -X -q -v ON_ERROR_STOP=1 <<'S'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create role authenticator nologin; create role supabase_auth_admin nologin; create role supabase_admin nologin superuser;
create role supabase_read_only_user nologin; create role dashboard_user nologin; create role oldland_backup nologin;
S
for d in real; do
psql -U postgres -X -q -c "create database $d"
psql -U postgres -d $d -X -q -v ON_ERROR_STOP=1 -c 'create schema extensions; create extension pgcrypto with schema extensions; create extension "uuid-ossp" with schema extensions; create schema auth; grant usage on schema auth, extensions to anon, authenticated, service_role'
done
pg_restore --list /w/db.dump | awk '/ SCHEMA - /{print $6}' | sort | tr '\\n' ' '; echo
pg_restore --list /w/db.dump | grep -E '^[0-9]+; [0-9]+ [0-9]+ (SCHEMA - (backup|bak_[a-z0-9_]+) |ACL - SCHEMA (public|backup|bak_[a-z0-9_]+) |DEFAULT ACL )|^[0-9]+; [0-9]+ [0-9]+ .* (public|auth|backup|bak_[a-z0-9_]+) ' | grep -v ' EVENT TRIGGER ' | sort -u -t';' -k1,1 > /w/ids.txt
pg_restore --list /w/db.dump | grep -F -f /w/ids.txt -x > /w/l.txt; wc -l < /w/l.txt
s=$(date +%s); pg_restore -U postgres -d real --no-owner -L /w/l.txt /w/db.dump 2> /w/err.txt || true; echo "還原 $(( $(date +%s) - s )) 秒"
echo "錯誤 $(grep -c 'ERROR' /w/err.txt || true)"; grep ERROR /w/err.txt | sed 's/^[^:]*: //' | cut -c1-170 | sort | uniq -c | head -20
psql -U postgres -d real -X -At -c "select pg_size_pretty(pg_database_size('real'))"
`)).toString()); console.log('完成', el())

