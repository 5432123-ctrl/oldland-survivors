// 產生世界 BOSS 伺服器服務的金鑰（和 tools/ops-api-key.mjs 同一套做法）：金鑰只顯示在這個終端機，資料庫只存 SHA-256。
//   node tools/worldboss/wb-key.mjs <beta|prod> [名稱=wb-<站別>-<日期>]
//   印出：① 金鑰（放進 VPS 的 /etc/oldland-wb/<站別>.env：WB_KEY=…，檔案權限 600）　② 一行 insert（貼到該環境的 Supabase SQL Editor）
//   撤銷：update public.wb_keys set revoked_at = now() where label = '<名稱>';
import crypto from 'node:crypto'
const env = process.argv[2]; if (env !== 'beta' && env !== 'prod') { console.error('用法：node tools/worldboss/wb-key.mjs <beta|prod> [名稱]'); process.exit(1) }
const label = process.argv[3] || `wb-${env}-${new Date().toISOString().slice(0, 10)}`
if (!/^[A-Za-z0-9_.-]{1,40}$/.test(label)) { console.error('名稱只能用英數、底線、點、減號'); process.exit(1) }
const key = 'olw_' + crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(key).digest('hex')
console.log('金鑰（只顯示這一次，不要貼到對話、Git 或文件）：\n  WB_KEY=' + key)
console.log(`\n貼到 SQL Editor：\n  insert into public.wb_keys (label, hash, env) values ('${label}', decode('${hash}', 'hex'), '${env}');`)
