// 產生團本伺服器的專用金鑰。金鑰只印在螢幕一次：放進主機的環境檔（deploy/raid.env.example），資料庫只存雜湊。
//   node tools/raidsrv/raid-key.mjs <名稱> <prod|beta>        → 金鑰＋要在 SQL Editor 執行的 insert
//   停用：update public.raid_keys set revoked_at = now() where label = '<名稱>';
import crypto from 'node:crypto'
const [label, env] = process.argv.slice(2)
if (!/^[A-Za-z0-9_.-]{1,40}$/.test(label || '') || !['prod', 'beta'].includes(env)) { console.error('用法：node tools/raidsrv/raid-key.mjs <名稱> <prod|beta>'); process.exit(1) }
const key = 'olr_' + crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(key).digest('hex')
console.log('RAID_KEY=' + key + '\n')
console.log(`insert into public.raid_keys (label, hash, env) values ('${label}', '\\x${hash}', '${env}');`)
