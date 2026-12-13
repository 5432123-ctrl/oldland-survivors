// 語音壓力測試：在同一頁裡開 N 個 LiveKit 連線（tools/voice-loadtest.html），量遺失、斷音、抖動、RTT 與連線方式。
//
// 兩種用法：
//   A. 憑證檔：node tools/voice-loadtest.mjs <tokens.json> [out.json] [scenarios] [--probe]
//      tokens.json = { "url": "wss://voice.oldland.tw", "tokens": ["…", …] }（不要提交到版本庫）；會自己開一個無頭 Chrome（獨立暫存設定檔、靜音）。
//   B. 在 Beta 遊戲頁跑（憑證不落地）：node tools/voice-loadtest.mjs --serve <工作資料夾> [scenarios] [--probe] [--hold]
//      不開 Chrome、不碰憑證，只在 127.0.0.1:47392 提供 tools/voice-loadtest.js 並收結果。GM 登入的 Beta 遊戲頁執行：
//        eval(await (await fetch('http://127.0.0.1:47392/lt.js')).text()); OL_LT.beta('http://127.0.0.1:47392')
//      頁面用伺服器函式 gm_voice_test_tokens 自己拿測試憑證（只限 Beta 房間、30 分鐘）。音訊要先有一次使用者點擊（瀏覽器的自動播放規定）。
//      工作資料夾裡：status.json（hold 階段每 2 秒更新）、cmd.txt（寫 rejoin<i> 或 stop 控制 hold 的機器人）、result.json（結果）。
//      --probe：壓測後用前兩張憑證做權限探測。--hold：最後讓 tavern 憑證的機器人留在房間（第 0 個會發出音調），等 cmd.txt 的 stop。
//   scenarios："10:2:60,20:3:60,20:20:45" ＝ 人數:開麥人數:秒數；寫 "-" 表示不跑壓測。
// 量的是用戶端看到的品質；伺服器 CPU／記憶體要在 VPS 上另外用 docker stats 看。
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const flag = (f) => { const i = argv.indexOf(f); if (i < 0) return false; argv.splice(i, 1); return true }
const PM = flag('--serve'), PROBE = flag('--probe'), HOLD = flag('--hold')
const [arg1, arg2, arg3] = argv
const parseSc = (x) => (!x || x === '-' ? [] : x.split(',').map((s) => { const [n, pubs, dur] = s.split(':').map(Number); return { name: `${n} 人／${pubs} 人開麥`, n, pubs, dur } }))
let T = null, outFile = null, dir = null, scenarios
if (PM) {
    if (!arg1) { console.error('用法：node tools/voice-loadtest.mjs --serve <工作資料夾> [scenarios] [--probe] [--hold]'); process.exit(1) }
    dir = path.resolve(arg1); fs.mkdirSync(dir, { recursive: true }); for (const f of ['status.json', 'result.json', 'cmd.txt']) fs.rmSync(path.join(dir, f), { force: true })
    scenarios = parseSc(arg2 === undefined ? '10:2:60,20:3:60,20:20:45' : arg2)
} else {
    if (!arg1) { console.error('用法：node tools/voice-loadtest.mjs <tokens.json> [out.json] [10:2:60,20:3:60,20:20:45]'); process.exit(1) }
    T = JSON.parse(fs.readFileSync(arg1, 'utf8')); outFile = arg2; scenarios = parseSc(arg3 === undefined ? '10:2:60,20:3:60,20:20:45' : arg3)
    const need = Math.max(2, ...scenarios.map((s) => s.n))
    if (!T.url || !Array.isArray(T.tokens) || T.tokens.length < need) { console.error(`tokens.json 要有 url 與至少 ${need} 個 tokens`); process.exit(1) }
}

let done
const finished = new Promise((r) => { done = r })
const send = (res, type, body) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body) }
const srv = http.createServer((req, res) => {
    if (PM) { res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Private-Network', 'true'); res.setHeader('Access-Control-Allow-Headers', '*') } // Beta 頁（https）呼叫本機
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
    if (req.method === 'GET' && req.url === '/lt.js') return send(res, 'text/javascript; charset=utf-8', fs.readFileSync(path.join(root, 'tools/voice-loadtest.js')))
    if (req.method === 'GET' && req.url.startsWith('/lt.html')) return send(res, 'text/html; charset=utf-8', fs.readFileSync(path.join(root, 'tools/voice-loadtest.html')))
    if (req.method === 'GET' && req.url === '/sdk.js') return send(res, 'text/javascript', fs.readFileSync(path.join(root, 'src/livekit-client.umd.js')))
    if (req.method === 'GET' && req.url === '/cfg') return send(res, 'application/json', JSON.stringify(PM ? { scenarios, probe: PROBE, hold: HOLD } : { url: T.url, tokens: T.tokens, tavern: T.tavern || [], scenarios, probe: PROBE, hold: HOLD }))
    if (req.method === 'GET' && req.url === '/cmd') { let c = ''; try { c = dir ? fs.readFileSync(path.join(dir, 'cmd.txt'), 'utf8') : '' } catch (_) { } return send(res, 'text/plain', c) }
    if (req.method === 'POST' && ['/log', '/result', '/status'].includes(req.url)) {
        let b = ''; req.on('data', (d) => { b += d })
        req.on('end', () => {
            res.end('ok')
            if (req.url === '/log') console.log(new Date().toISOString().slice(11, 19), b)
            else if (req.url === '/status') { if (dir) fs.writeFileSync(path.join(dir, 'status.json'), b) }
            else done(JSON.parse(b))
        })
        return
    }
    res.writeHead(404); res.end()
})
await new Promise((r) => srv.listen(PM ? 47392 : 0, '127.0.0.1', r))
const port = srv.address().port
let ch = null, prof = null
if (PM) console.log(`等待 Beta 遊戲頁：eval(await (await fetch('http://127.0.0.1:${port}/lt.js')).text()); OL_LT.beta('http://127.0.0.1:${port}')`)
else {
    const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p))
    if (!CHROME) { console.error('找不到 Chrome／Edge'); process.exit(1) }
    prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ol-voice-lt-'))
    ch = spawn(CHROME, ['--headless=new', `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
        '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
        `http://127.0.0.1:${port}/lt.html`], { stdio: 'ignore' })
}
const limit = (scenarios.reduce((s, x) => s + x.dur + 40, 120) + (HOLD ? 3600 : 0) + (PM ? 1800 : 0)) * 1000
const timer = setTimeout(() => done({ ok: false, err: 'timeout' }), limit)
const r = await finished
clearTimeout(timer)
if (ch) { try { ch.kill() } catch (_) { } }
srv.close()
if (prof) setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }) } catch (_) { } }, 1500)
const out = JSON.stringify(r, null, 2)
if (outFile) fs.writeFileSync(outFile, out)
if (dir) fs.writeFileSync(path.join(dir, 'result.json'), out)
console.log(out)
setTimeout(() => process.exit(r.ok ? 0 : 1), 2000)
