// 產生世界 BOSS 伺服器服務的金鑰（和 tools/ops-api-key.mjs 同一套做法）：金鑰只顯示在這個終端機，資料庫只存 SHA-256。
//   node tools/worldboss/wb-key.mjs <beta|prod> [名稱=wb-<站別>-<日期>]
//   印出：① 金鑰（放進 VPS 的 /etc/oldland-wb/<站別>.env：WB_KEY=…，檔案權限 600）　② 一行 insert（貼到該環境的 Supabase SQL Editor）
//   一步完成（建議）：node tools/worldboss/wb-key.mjs <beta|prod> --install root@<主機>
//   撤銷：update public.wb_keys set revoked_at = now() where label = '<名稱>';
import crypto from 'node:crypto'
const env = process.argv[2]; if (env !== 'beta' && env !== 'prod') { console.error('用法：node tools/worldboss/wb-key.mjs <beta|prod> [名稱]'); process.exit(1) }
const label = process.argv[3] || `wb-${env}-${new Date().toISOString().slice(0, 10)}`
if (!/^[A-Za-z0-9_.-]{1,40}$/.test(label)) { console.error('名稱只能用英數、底線、點、減號'); process.exit(1) }
const key = 'olw_' + crypto.randomBytes(32).toString('base64url'), hash = crypto.createHash('sha256').update(key).digest('hex')
// --install <root@主機>：金鑰直接從這台電腦經 SSH 寫進 VPS 的 /etc/oldland-wb/<站別>.key（600），畫面與檔案都不出現金鑰；
//   只把那一行 insert（只有雜湊，不是機密）寫到 tools/worldboss/key-insert-<站別>.sql（不進 Git），再套到資料庫。
const ii = process.argv.indexOf('--install')
if (ii > 0) {
    const host = process.argv[ii + 1]; if (!/^[a-z0-9_-]+@[A-Za-z0-9.-]+$/.test(host || '')) { console.error('用法：node tools/worldboss/wb-key.mjs <beta|prod> --install root@<主機>'); process.exit(1) }
    const { spawnSync } = await import('node:child_process'), fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), url = await import('node:url')
    const lab = process.argv[3] && process.argv[3] !== '--install' ? label : `wb-${env}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`
    const idf = path.join(os.homedir(), '.ssh', 'oldland_ops')
    const r = spawnSync('ssh', ['-i', idf, '-o', 'BatchMode=yes', host, `umask 077; mkdir -p /etc/oldland-wb && cat > /etc/oldland-wb/${env}.key && echo ok`], { input: 'WB_KEY=' + key + '\n', encoding: 'utf8' })
    if (r.status !== 0 || !/ok/.test(r.stdout || '')) { console.error('寫入 VPS 失敗：', (r.stderr || r.error || '').toString().slice(0, 300)); process.exit(1) }
    const out = path.join(path.dirname(url.fileURLToPath(import.meta.url)), `key-insert-${env}.sql`)
    fs.writeFileSync(out, `insert into public.wb_keys (label, hash, env) values ('${lab}', decode('${hash}', 'hex'), '${env}');\n`)
    console.log(`完成：金鑰已寫進 ${host} 的 /etc/oldland-wb/${env}.key（沒有顯示、沒有存在這台電腦）。\n資料庫登記用的那一行（只有雜湊）已寫到 ${out}，請回對話說「金鑰好了」。`)
    process.exit(0)
}
console.log('金鑰（只顯示這一次，不要貼到對話、Git 或文件）：\n  WB_KEY=' + key)
console.log(`\n貼到 SQL Editor：\n  insert into public.wb_keys (label, hash, env) values ('${label}', decode('${hash}', 'hex'), '${env}');`)
