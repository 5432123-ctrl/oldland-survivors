// 競技場驗證服務的金鑰（和 tools/worldboss/wb-key.mjs 同一套做法）：資料庫只存 SHA-256（pvp_keys），金鑰本身只在 VPS 的 /etc/oldland-pvp/<服務>.key（600）。
// 金鑰不會顯示在畫面上、不進 Git、不經過 AI 對話；畫面只印資料庫登記用的 insert（只有雜湊，不是機密）。
//
// 建議（經營者在自己的終端機執行一次，三套環境一起）：
//   node tools/pvp/pvp-key.mjs --install-all root@<VPS>
//   → 產生三把金鑰，經 SSH 直接寫進 VPS（畫面、檔案都不出現金鑰）：
//       beta.key  Beta 開發服（內測服專案，站別 beta）
//       int.key   內測服（內測服專案，站別 prod）
//       play.key  公開測試服（公開測試服專案，站別 prod）
//     資料庫登記用的 insert 寫到 tools/pvp/key-insert-int.sql、key-insert-play.sql（不進 Git），再套到各自的 SQL Editor。
// 只換一套：node tools/pvp/pvp-key.mjs --install <beta|int|play> root@<VPS>
// 本機開發（驗證服務跑在自己的電腦）：node tools/pvp/pvp-key.mjs <beta|prod> [名稱]
//   → 金鑰寫進使用者目錄下的 .oldland/pvp-<名稱>.key（只有自己能讀），畫面只印檔案位置與 insert。
// 撤銷：update public.pvp_keys set revoked_at = now() where label = '<名稱>';
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SVC = { beta: { db: 'int', env: 'beta' }, int: { db: 'int', env: 'prod' }, play: { db: 'play', env: 'prod' } }
const make = () => { const key = 'olp_' + crypto.randomBytes(32).toString('base64url'); return { key, hash: crypto.createHash('sha256').update(key).digest('hex') } }
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
const here = path.dirname(fileURLToPath(import.meta.url))
const a = process.argv.slice(2)
const USAGE = '用法：node tools/pvp/pvp-key.mjs --install-all root@<VPS>　或　--install <beta|int|play> root@<VPS>　或（本機開發）<beta|prod> [名稱]'

if (a[0] === '--install-all' || a[0] === '--install') {
    const names = a[0] === '--install-all' ? Object.keys(SVC) : [a[1]], host = a[0] === '--install-all' ? a[1] : a[2]
    if (!names.every((n) => SVC[n]) || !/^[a-z0-9_-]+@[A-Za-z0-9.-]+$/.test(host || '')) { console.error(USAGE); process.exit(1) }
    const idf = path.join(os.homedir(), '.ssh', 'oldland_ops'), rows = { int: [], play: [] }
    for (const n of names) {
        const { key, hash } = make(), s = SVC[n]
        // 金鑰只走 SSH 的標準輸入（不在指令列、不在畫面）
        const r = spawnSync('ssh', ['-i', idf, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', host, `umask 077; mkdir -p /etc/oldland-pvp && cat > /etc/oldland-pvp/${n}.key && echo ok`], { input: 'PVP_KEY=' + key + '\n', encoding: 'utf8' })
        if (r.status !== 0 || !/ok/.test(r.stdout || '')) { console.error(`寫入 VPS 失敗（${n}）：`, (r.stderr || r.error || '').toString().slice(0, 300)); process.exit(1) }
        rows[s.db].push(`insert into public.pvp_keys (label, hash, env) values ('pvp-${n}-${stamp}', decode('${hash}', 'hex'), '${s.env}');`)
        console.log(`  ✓ ${n}：金鑰已寫進 ${host}:/etc/oldland-pvp/${n}.key`)
    }
    for (const db of ['int', 'play']) if (rows[db].length) fs.writeFileSync(path.join(here, `key-insert-${db}.sql`), rows[db].join('\n') + '\n')
    console.log(`\n完成。金鑰沒有顯示、也沒有存在這台電腦。\n資料庫登記用的 insert（只有雜湊）在 tools/pvp/key-insert-*.sql。請回對話說「金鑰好了」。`)
    process.exit(0)
}

const env = a[0]; if (env !== 'beta' && env !== 'prod') { console.error(USAGE); process.exit(1) }
const label = a[1] || `pvp-${env}-${stamp}`
if (!/^[A-Za-z0-9_.-]{1,40}$/.test(label)) { console.error('名稱只能用英數、底線、點、減號'); process.exit(1) }
const { key, hash } = make()
// 本機開發：金鑰寫進使用者目錄（不在專案資料夾裡，不會被提交），只有自己能讀；已經有同名的檔案就停下來，不覆蓋
const dir = path.join(os.homedir(), '.oldland'), file = path.join(dir, `pvp-${label}.key`)
fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
try { fs.writeFileSync(file, 'PVP_KEY=' + key + '\n', { mode: 0o600, flag: 'wx' }) } catch (e) { console.error('寫不進金鑰檔（同名的檔案已經存在？）：' + file); process.exit(1) }
try { fs.chmodSync(file, 0o600) } catch (_) { }
console.log(`金鑰已寫進 ${file}（沒有顯示在畫面上；不要貼到對話、Git 或文件）。`)
if (process.platform === 'win32') console.log('注意：Windows 不套用 600 權限，這個檔案靠使用者目錄本身的存取權保護；正式環境請用 --install 直接寫進 VPS。')
console.log(`\n貼到 SQL Editor：\n  insert into public.pvp_keys (label, hash, env) values ('${label}', decode('${hash}', 'hex'), '${env}');`)
