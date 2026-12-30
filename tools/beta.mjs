// 把目前的工作版本做成「測試版」放到另一個資料夾（通常是 main 分支的工作目錄）的 beta/ 底下：
//   node tools/beta.mjs <目標資料夾>
// 正式版（根目錄）完全不動；測試版的頁面用 <base href="../"> 共用根目錄的素材（assets/、assets/v2/），
// 只有 index.html、src/、sw.js 複製一份到 beta/。素材包 assets/v2/ 會一起複製到目標的根目錄（只新增檔案，不動正式版正在用的檔案）。
// 公開正式版時：把開發分支合併回 main，刪掉 beta/ 就好。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dst = path.resolve(process.argv[2] || '')
if (!process.argv[2] || !fs.existsSync(path.join(dst, 'index.html'))) { console.error('用法：node tools/beta.mjs <正式版工作目錄>'); process.exit(1) }
const beta = path.join(dst, 'beta')

fs.rmSync(beta, { recursive: true, force: true })
fs.mkdirSync(path.join(beta, 'src'), { recursive: true })

// index.html：<base href="../"> 讓相對路徑都指到根目錄；程式與樣式改指 beta/src/
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8')
if (!html.includes('<head>')) throw new Error('index.html 沒有 <head>')
html = html.replace('<head>', '<head>\n<base href="../">').replace(/(href|src)="src\//g, '$1="beta/src/')
const build = (fs.readFileSync(path.join(src, 'src', 'game.js'), 'utf8').match(/const BUILD = '([^']+)'/) || [])[1] || '?' // 測試版的版本號跟著 game.js 的 BUILD
html = html.replace(/<title>([^<]*)<\/title>/, `<title>$1（v${build} 測試版）</title>`)
// 放到桌面（PWA）的名稱：三套環境各自不同，裝了也不會互相覆蓋（正式服「奧蘭德」tools/play.mjs、內測服「奧蘭德・內測」＝來源、Beta「奧蘭德 Beta」）
const APP_TITLE = 'name="apple-mobile-web-app-title" content="奧蘭德・內測"'
if (!html.includes(APP_TITLE)) throw new Error('index.html 找不到 apple-mobile-web-app-title（放到桌面的名稱）')
html = html.replace(APP_TITLE, 'name="apple-mobile-web-app-title" content="奧蘭德 Beta"')
fs.writeFileSync(path.join(beta, 'index.html'), html)
// gm.html（營運管理的獨立入口，不載入遊戲本體）：同樣用 <base href="../">，程式指到 beta/src/，「回到遊戲」指回測試版
if (fs.existsSync(path.join(src, 'gm.html'))) {
    let g = fs.readFileSync(path.join(src, 'gm.html'), 'utf8')
    g = g.replace('<head>', '<head>\n<base href="../">').replace(/(href|src)="src\//g, '$1="beta/src/').replace('href="./"', 'href="beta/"').replace(/load\('src\//g, "load('beta/src/")
    g = g.replace(/<title>([^<]*)<\/title>/, '<title>$1（測試版）</title>')
    fs.writeFileSync(path.join(beta, 'gm.html'), g)
}

// src/：樣式表裡的 url(../assets/…) 多一層
for (const f of fs.readdirSync(path.join(src, 'src'))) {
    let s = fs.readFileSync(path.join(src, 'src', f))
    if (f.endsWith('.css')) s = Buffer.from(s.toString('utf8').replace(/url\(\.\.\/assets\//g, 'url(../../assets/'))
    // 加到主畫面（PWA）：測試版是另一個 App（start_url／scope 相對於 beta/src/，自然落在 beta/），名稱標上 Beta；圖示共用根目錄的素材（多一層 ../）
    // App 身分（id）＝start_url：內測服 …/oldland-survivors/、Beta …/beta/、正式服 play.oldland.tw/，三個都不同。manifest 不要寫 "id": "./"——
    //   id 是相對於網域根目錄解析的，內測服和 Beta 會變成同一個 App、互相覆蓋（2026-12-17 用真的 Chrome 驗出來）。之後改 start_url 前要先補上原本的 id
    if (f === 'manifest.webmanifest') { const m = JSON.parse(s.toString('utf8')); m.name = 'OLDLAND 奧蘭德：倖存者（Beta 測試版）'; m.short_name = '奧蘭德 Beta'; for (const i of m.icons || []) i.src = i.src.replace(/^\.\.\/assets\//, '../../assets/'); s = Buffer.from(JSON.stringify(m, null, 2) + '\n') }
    fs.writeFileSync(path.join(beta, 'src', f), s)
}
fs.copyFileSync(path.join(src, 'sw.js'), path.join(beta, 'sw.js'))
// 改版專題（updates/<id>/feature.json＋media/，遊戲內大型改版公告與官網共用）：測試版讀 beta/updates/，正式版根目錄的 updates/ 不動
if (fs.existsSync(path.join(src, 'updates'))) fs.cpSync(path.join(src, 'updates'), path.join(beta, 'updates'), { recursive: true })

// 素材包（檔名帶雜湊，新舊版可以並存）
const v2 = path.join(src, 'assets', 'v2'), out = path.join(dst, 'assets', 'v2')
// 只新增、不刪除：正式版（根目錄的 src/atlas.js）還在用舊雜湊的檔案，測試版換了圖（新雜湊）時兩邊的檔案必須同時存在；
// 公開正式版、合併回 main 之後再跑一次 tools/pack_assets.py 清掉沒人用的舊檔。
if (path.relative(v2, out)) fs.cpSync(v2, out, { recursive: true }) // 目標就是自己（本機測試）時不用複製

// assets/ 其他資料夾（圖示、分級標識…）：目標沒有的檔案補上去；目標已經有但內容不同的不覆蓋（那是內測服正在用的），列出來由人決定
const added = [], differ = [], A = path.join(src, 'assets'), T = path.join(dst, 'assets')
if (path.relative(A, T)) (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name), r = path.relative(A, f), t = path.join(T, r)
        if (e.isDirectory()) { if (r !== 'v2') walk(f) } else if (!fs.existsSync(t)) { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(f, t); added.push(r) } else if (!fs.readFileSync(f).equals(fs.readFileSync(t))) differ.push(r)
    }
})(A)
if (added.length) console.log('assets/ 補上 ' + added.length + ' 個新檔：' + added.slice(0, 12).join('、'))
if (differ.length) console.log('⚠ assets/ 有 ' + differ.length + ' 個檔案內容不同，沒有覆蓋（內測服也在用）：' + differ.slice(0, 12).join('、'))

const size = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0)
console.log(`beta/ ${(size(beta) / 1024).toFixed(0)} KB, assets/v2 ${(size(out) / 1048576).toFixed(1)} MB → ${dst}`)
