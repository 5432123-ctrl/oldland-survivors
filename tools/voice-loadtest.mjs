// 語音壓力測試：開一個無頭 Chrome（獨立的暫存設定檔、靜音），載入 tools/voice-loadtest.html，在同一頁裡開 N 個 LiveKit 連線。
//   node tools/voice-loadtest.mjs <tokens.json> [out.json] [scenarios]
//   tokens.json：{ "url": "wss://voice.oldland.tw", "tokens": ["…", …] }（壓測專用房間的短效憑證，由資料庫簽發；不要提交到版本庫）
//   scenarios（選填）："10:2:60,20:3:60,20:20:45" ＝ 人數:開麥人數:秒數
// 量的是用戶端看到的品質（遺失、斷音、抖動、RTT、連線方式）；伺服器的 CPU／記憶體要另外在 VPS 上用 docker stats 看。
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const [tokFile, outFile, scArg] = process.argv.slice(2)
if (!tokFile) { console.error('用法：node tools/voice-loadtest.mjs <tokens.json> [out.json] [10:2:60,20:3:60,20:20:45]'); process.exit(1) }
const T = JSON.parse(fs.readFileSync(tokFile, 'utf8'))
const scenarios = (scArg || '10:2:60,20:3:60,20:20:45').split(',').map((s) => { const [n, pubs, dur] = s.split(':').map(Number); return { name: `${n} 人／${pubs} 人開麥`, n, pubs, dur } })
const need = Math.max(...scenarios.map((s) => s.n))
if (!T.url || !Array.isArray(T.tokens) || T.tokens.length < need) { console.error(`tokens.json 要有 url 與至少 ${need} 個 tokens`); process.exit(1) }
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p))
if (!CHROME) { console.error('找不到 Chrome／Edge'); process.exit(1) }

let done
const finished = new Promise((r) => { done = r })
const srv = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/lt.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(root, 'tools/voice-loadtest.html'))) }
    if (req.method === 'GET' && req.url === '/sdk.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(root, 'src/livekit-client.umd.js'))) }
    if (req.method === 'GET' && req.url === '/cfg') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ url: T.url, tokens: T.tokens, scenarios })) }
    if (req.method === 'POST' && (req.url === '/log' || req.url === '/result')) {
        let b = ''; req.on('data', (d) => { b += d }); req.on('end', () => { res.end('ok'); if (req.url === '/log') console.log(new Date().toISOString().slice(11, 19), b); else done(JSON.parse(b)) })
        return
    }
    res.writeHead(404); res.end()
})
await new Promise((r) => srv.listen(0, '127.0.0.1', r))
const port = srv.address().port
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ol-voice-lt-'))
const ch = spawn(CHROME, ['--headless=new', `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--mute-audio', '--autoplay-policy=no-user-gesture-required',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    `http://127.0.0.1:${port}/lt.html`], { stdio: 'ignore' })
const limit = scenarios.reduce((s, x) => s + x.dur + 40, 60) * 1000
const timer = setTimeout(() => done({ ok: false, err: 'timeout' }), limit)
const cpu0 = process.cpuUsage()
const r = await finished
clearTimeout(timer)
try { ch.kill() } catch (_) { }
srv.close()
setTimeout(() => { try { fs.rmSync(prof, { recursive: true, force: true }) } catch (_) { } }, 1500)
const out = JSON.stringify(r, null, 2)
if (outFile) fs.writeFileSync(outFile, out)
console.log(out)
void cpu0
setTimeout(() => process.exit(r.ok ? 0 : 1), 2000)
