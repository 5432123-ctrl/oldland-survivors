// 把目前的工作版本部署成「公開測試服」（https://play.oldland.tw/，獨立的 GitHub Pages 倉庫＋獨立的 Supabase 專案）：
//   node tools/play.mjs <公開測試服倉庫的工作目錄> [--check]
// 三套環境（2026-12-16）：
//   Beta 開發服  …github.io/oldland-survivors/beta/   tools/beta.mjs     src/config.js（內測服的資料庫，beta 頻道）
//   內測服       …github.io/oldland-survivors/        這個倉庫的 main     src/config.js
//   公開測試服   play.oldland.tw                      tools/play.mjs     env/public.config.js（另一套資料庫、另一個大廳頻道）
// 做法：只複製 Git 追蹤中的遊戲檔案（index.html、gm.html、sw.js、src/、assets/、updates/），把 src/config.js 換成 env/public.config.js，
//   寫入 CNAME／.nojekyll／robots.txt。不複製 beta/、tools/、supabase/、AI自我開發/、素材包/。
//   assets/v2（檔名帶雜湊）只新增不刪除：還開著舊版頁面的玩家要找得到舊檔；其他資料夾與目標同步（多的刪掉）。
//   寫完後檢查：部署裡沒有內測服的專案代號、沒有 beta/、設定是公開測試服的。--check：只檢查設定與來源，不寫入。
// 之後增加伺服器：每一台＝一份 env/<名稱>.config.js＋一個部署目標；這支工具把「設定檔、網域」改成參數即可（目前只有一台，不預先做）。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2), check = args.includes('--check'), dstArg = args.find((a) => !a.startsWith('--'))
const DOMAIN = 'play.oldland.tw', INTERNAL = 'odnhsczwyzajolgubmgg'
const die = (m) => { console.error('✗ ' + m); process.exit(1) }

// 設定檔：在 Node 裡執行一次，讀出 OL_CONFIG
const cfgText = fs.readFileSync(path.join(src, 'env', 'public.config.js'), 'utf8')
const C = (() => { const window = {}; new Function('window', cfgText)(window); return window.OL_CONFIG || {} })()
const ref = (String(C.supabaseUrl).match(/^https:\/\/([a-z0-9]{20})\.supabase\.co$/) || [])[1]
if (!ref) die('env/public.config.js 的 supabaseUrl 還沒填（要是 https://<專案代號>.supabase.co）')
if (ref === INTERNAL) die('env/public.config.js 填的是內測服的 Supabase 專案：公開測試服必須用自己的專案')
if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(C.supabaseKey || '') && !/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(C.supabaseKey || '')) die('env/public.config.js 的 supabaseKey 不是 publishable／anon key')
if (/^eyJ/.test(C.supabaseKey)) { // 舊式 JWT 金鑰：只接受 anon，絕不接受 service_role
    const role = JSON.parse(Buffer.from(C.supabaseKey.split('.')[1], 'base64url').toString('utf8')).role
    if (role !== 'anon') die('env/public.config.js 的 supabaseKey 不是 anon 金鑰（role = ' + role + '）')
}
if (/secret|service_role/i.test(cfgText.replace(/\/\/.*$/gm, ''))) die('env/public.config.js 裡不能有 secret／service_role 金鑰')
if (C.env !== 'public' || C.beta !== false || !/^[a-z][a-z0-9]{1,11}$/.test(C.lobby || '') || ['town1', 'beta1', 'dev'].includes(C.lobby)) die('env/public.config.js：env 要是 public、beta 要是 false、lobby 要是自己的頻道代號（不能是 town1／beta1／dev）')
const own = (() => { const window = {}; new Function('window', fs.readFileSync(path.join(src, 'src', 'config.js'), 'utf8'))(window); return window.OL_CONFIG || {} })()
if (own.lobby === C.lobby || own.supabaseUrl === C.supabaseUrl) die('公開測試服的設定和 src/config.js（內測服）重複了')

const files = execFileSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '--', 'index.html', 'gm.html', 'sw.js', 'src', 'assets', 'updates'], { cwd: src, maxBuffer: 1 << 26 }).toString('utf8').split('\0').filter(Boolean)
if (!files.includes('index.html') || !files.includes('src/game.js') || files.some((f) => f.startsWith('beta/'))) die('來源檔案清單不對')
const dirty = execFileSync('git', ['status', '--porcelain', '--', 'index.html', 'gm.html', 'sw.js', 'src', 'assets', 'updates', 'env'], { cwd: src }).toString('utf8').trim()
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: src }).toString('utf8').trim()
const v = (fs.readFileSync(path.join(src, 'index.html'), 'utf8').match(/src\/game\.js\?v=(\d+)/) || [])[1]
const build = (fs.readFileSync(path.join(src, 'src', 'game.js'), 'utf8').match(/const BUILD = '([^']+)'/) || [])[1]
console.log(`來源 ${head}${dirty ? '（有未提交的修改）' : ''}　v${build}（?v=${v}）　${files.length} 個檔案　→ ${DOMAIN}　Supabase ${ref}　大廳 ${C.lobby}`)
if (check) { console.log('✓ 設定檢查通過（--check：沒有寫入）'); process.exit(0) }
if (dirty) die('遊戲檔案有未提交的修改：先提交，部署的內容才對得上版本紀錄\n' + dirty)

if (!dstArg) die('用法：node tools/play.mjs <公開測試服倉庫的工作目錄> [--check]')
const dst = path.resolve(dstArg)
if (!fs.existsSync(path.join(dst, '.git'))) die('目標不是 Git 倉庫的工作目錄：' + dst)
if (dst === src || fs.existsSync(path.join(dst, 'supabase', 'schema.sql')) || fs.existsSync(path.join(dst, 'beta'))) die('目標看起來是遊戲的開發倉庫（內測服），不是公開測試服的倉庫：' + dst)

// 放到桌面（PWA）的名稱：三套環境各自不同，裝了也不會互相覆蓋。來源（＝內測服）是「奧蘭德・內測」，正式服是「奧蘭德」；Beta 見 tools/beta.mjs。
//   正式服在自己的網域（play.oldland.tw），App 身分（manifest id）本來就和內測服、Beta 分開；這裡只改名稱。
const APP_IN = 'name="apple-mobile-web-app-title" content="奧蘭德・內測"', APP_OUT = 'name="apple-mobile-web-app-title" content="奧蘭德"'
function appName(f, buf) {
    if (f === 'index.html') { const h = buf.toString('utf8'); if (!h.includes(APP_IN)) die('index.html 找不到 apple-mobile-web-app-title（放到桌面的名稱）'); return Buffer.from(h.replace(APP_IN, APP_OUT)) }
    if (f === 'src/manifest.webmanifest') { const m = JSON.parse(buf.toString('utf8')); m.name = 'OLDLAND 奧蘭德：倖存者'; m.short_name = '奧蘭德'; return Buffer.from(JSON.stringify(m, null, 2) + '\n') }
    return buf
}
// 同步：assets/v2 只新增；其他由這支工具管理的路徑，目標多出來的檔案刪掉
const want = new Set(files)
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else out.push(p) } return out }
let del = 0, put = 0
for (const top of ['src', 'assets', 'updates']) {
    const d = path.join(dst, top); if (!fs.existsSync(d)) continue
    for (const p of walk(d)) { const r = path.relative(dst, p).split(path.sep).join('/'); if (!want.has(r) && !r.startsWith('assets/v2/')) { fs.rmSync(p); del++ } }
}
for (const f of files) {
    const a = path.join(src, f), b = path.join(dst, f), data = f === 'src/config.js' ? Buffer.from(cfgText) : appName(f, fs.readFileSync(a))
    if (fs.existsSync(b) && fs.readFileSync(b).equals(data)) continue
    fs.mkdirSync(path.dirname(b), { recursive: true }); fs.writeFileSync(b, data); put++
}
fs.writeFileSync(path.join(dst, 'CNAME'), DOMAIN + '\n')
fs.writeFileSync(path.join(dst, '.nojekyll'), '')
fs.writeFileSync(path.join(dst, 'robots.txt'), 'User-agent: *\nDisallow: /gm.html\n')
fs.writeFileSync(path.join(dst, 'README.md'), `# OLDLAND Survivors — 公開測試服（${DOMAIN}）\n\n這個倉庫只放部署產物，由遊戲開發倉庫的 \`tools/play.mjs\` 產生，不要直接在這裡修改。\n\n- 來源：oldland-survivors ${head}（v${build}，?v=${v}）\n`)

// 部署後檢查（隔離）
const bad = []
for (const p of walk(dst)) {
    const r = path.relative(dst, p).split(path.sep).join('/'); if (r.startsWith('.git/')) continue
    if (r.startsWith('beta/') || r.startsWith('supabase/') || r.startsWith('tools/')) bad.push('不該出現的檔案：' + r)
    if (/\.(js|html|json|css|md|txt)$/.test(r) && fs.statSync(p).size < 4e6 && fs.readFileSync(p, 'utf8').includes(INTERNAL)) bad.push('出現內測服的專案代號：' + r)
}
const out = (() => { const window = {}; new Function('window', fs.readFileSync(path.join(dst, 'src', 'config.js'), 'utf8'))(window); return window.OL_CONFIG || {} })()
if (out.supabaseUrl !== C.supabaseUrl || out.lobby !== C.lobby || out.env !== 'public') bad.push('部署裡的 src/config.js 不是公開測試服的設定')
if (fs.existsSync(path.join(src, 'src', 'manifest.webmanifest')) && (!fs.readFileSync(path.join(dst, 'index.html'), 'utf8').includes(APP_OUT) || JSON.parse(fs.readFileSync(path.join(dst, 'src', 'manifest.webmanifest'), 'utf8')).short_name !== '奧蘭德')) bad.push('放到桌面的名稱不是正式服的「奧蘭德」')
if (bad.length) die('隔離檢查沒過：\n  ' + bad.slice(0, 20).join('\n  '))
const size = walk(dst).filter((p) => !path.relative(dst, p).startsWith('.git')).reduce((n, p) => n + fs.statSync(p).size, 0)
console.log(`✓ 寫入 ${put} 個檔案、刪除 ${del} 個舊檔，共 ${(size / 1048576).toFixed(1)} MB → ${dst}\n  隔離檢查通過：沒有 beta/、沒有內測服的專案代號、設定是公開測試服的。\n  接著在目標資料夾提交並推送（GitHub Pages 約 1 分鐘生效）。`)
