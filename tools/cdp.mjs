// 實機畫面擷取工具（開發工具，不會被遊戲載入）：用 Chrome DevTools Protocol 操作一個無頭 Chrome，
// 截圖（含 DOM 介面）、錄影（螢幕串流 → ffmpeg）、在頁面執行程式。宣傳素材、官網截圖與介面驗證都用它；不需要安裝任何套件（Node 22+ 內建 WebSocket）。
//
//   node tools/cdp.mjs launch [寬 高]                     啟動無頭 Chrome（背景執行，連接埠 9333，設定檔放在系統暫存資料夾）
//   node tools/cdp.mjs open <網址>                        在同一個分頁打開網址
//   node tools/cdp.mjs vp <寬> <高> [dpr] [mobile]        設定視窗大小（mobile=1 模擬手機觸控；只在這次連線有效，要跨指令請設環境變數 CDP_VP）
//   node tools/cdp.mjs eval "<JS>"                        在頁面執行（支援 await），印出結果
//   node tools/cdp.mjs shot <輸出.png|.jpg|.webp> [x y w h]   截圖（可指定裁切範圍，CSS 像素）
//   node tools/cdp.mjs rec <輸出.mp4> <秒> [JS]            錄影：開始串流 → 執行 JS（例如施放能量技）→ 錄滿秒數 → ffmpeg 轉成 H.264 MP4
//   node tools/cdp.mjs click <x> <y>                      點擊（CSS 像素）
//   node tools/cdp.mjs close                              關掉 Chrome
//
// 注意：錄影是「頁面實際畫出來的畫面」，所以遊戲要在前景跑（無頭 Chrome 一律視為前景）；不要錄 GM 工具、測試介面或個人資料。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const PORT = 9333
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p))
const PROFILE = path.join(os.tmpdir(), 'oldland-cdp-profile')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function pageWs() {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    let p = list.find((t) => t.type === 'page')
    if (!p) p = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json()
    return p.webSocketDebuggerUrl
}
async function connect() {
    const ws = new WebSocket(await pageWs())
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data)
        if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) }
        else if (d.method && on.has(d.method)) on.get(d.method)(d.params)
    }
    const send = (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) })
    return { send, on: (m, f) => on.set(m, f), close: () => ws.close() }
}
async function evaluate(c, expr) {
    const r = await c.send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
}
function saveImg(buf, out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
    const ext = path.extname(out).toLowerCase()
    if (ext === '.png') return fs.writeFileSync(out, buf)
    const tmp = out + '.tmp.png'; fs.writeFileSync(tmp, buf)
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmp, ...(ext === '.webp' ? ['-quality', '84'] : ['-q:v', '3']), out]); fs.unlinkSync(tmp)
}

const [cmd, ...a] = process.argv.slice(2)
if (cmd === 'launch') {
    const w = a[0] || 1280, h = a[1] || 720
    const p = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, `--window-size=${w},${h}`, '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { detached: true, stdio: 'ignore' })
    p.unref()
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); console.log('chrome ready', PORT); process.exit(0) } catch (_) { await sleep(250) } }
    console.error('chrome did not start'); process.exit(1)
}
const c = await connect()
// 視窗模擬只在同一個連線內有效：設定 CDP_VP=寬x高x倍率x手機(0/1)（例如 390x844x3x1），每個指令連線時都會重新套用
if (process.env.CDP_VP) { const [w, h, dpr = 1, mob = 0] = process.env.CDP_VP.split('x').map(Number); await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: !!mob }); await c.send('Emulation.setTouchEmulationEnabled', { enabled: !!mob, maxTouchPoints: 5 }); await sleep(500) } // 等版面的 CSS 轉場跑完
// CDP_PRE：在同一個連線裡、執行指令前先跑的 JS（例如捲到某個位置再截圖；跨連線時視窗模擬會短暫失效、版面會重排）
if (process.env.CDP_PRE) { await evaluate(c, process.env.CDP_PRE); await sleep(+process.env.CDP_PRE_WAIT || 800) }
try {
    if (cmd === 'open') {
        await c.send('Page.enable'); const done = new Promise((r) => c.on('Page.loadEventFired', r))
        await c.send('Page.navigate', { url: a[0] }); await Promise.race([done, sleep(20000)]); console.log('loaded', a[0])
    } else if (cmd === 'vp') {
        const [w, h, dpr = 1, mob = 0] = a.map(Number)
        await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: !!mob })
        await c.send('Emulation.setTouchEmulationEnabled', { enabled: !!mob, maxTouchPoints: 5 })
        console.log('viewport', w, h, dpr, mob ? 'mobile' : '')
    } else if (cmd === 'eval') {
        const v = await evaluate(c, a.join(' ')); console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1))
    } else if (cmd === 'shot') {
        const [out, x, y, w, h] = a
        const opt = { format: 'png', captureBeyondViewport: false }
        if (w) opt.clip = { x: +x, y: +y, width: +w, height: +h, scale: 1 }
        const r = await c.send('Page.captureScreenshot', opt); saveImg(Buffer.from(r.data, 'base64'), out); console.log('saved', out)
    } else if (cmd === 'rec') {
        const [out, secs, js] = a
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olrec-')); const frames = []
        await c.send('Page.enable')
        c.on('Page.screencastFrame', (p) => { frames.push({ t: p.metadata.timestamp, d: p.data }); c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}) })
        await c.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 })
        await sleep(150)
        if (js) evaluate(c, js).catch((e) => console.error('js', e.message))
        await sleep(+secs * 1000)
        await c.send('Page.stopScreencast'); await sleep(100)
        if (frames.length < 2) throw new Error('no frames')
        // 依實際時間戳寫成 ffconcat，保留真實節奏（串流只在畫面有變化時送幀）
        let list = 'ffconcat version 1.0\n'
        frames.forEach((f, i) => { const fn = path.join(dir, `f${String(i).padStart(5, '0')}.jpg`); fs.writeFileSync(fn, Buffer.from(f.d, 'base64')); const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 1 / 30; list += `file '${fn.replace(/\\/g, '/')}'\nduration ${dur.toFixed(4)}\n` })
        fs.writeFileSync(path.join(dir, 'list.txt'), list)
        fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-preset', 'slow', '-movflags', '+faststart', '-an', out])
        const span = frames[frames.length - 1].t - frames[0].t
        console.log('saved', out, frames.length, 'frames /', span.toFixed(2), 's =', (frames.length / span).toFixed(1), 'fps', (fs.statSync(out).size / 1024).toFixed(0), 'KB')
        fs.rmSync(dir, { recursive: true, force: true })
    } else if (cmd === 'click') {
        const [x, y] = a.map(Number)
        for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
        console.log('clicked', x, y)
    } else if (cmd === 'close') {
        await c.send('Browser.close').catch(() => {}); console.log('closed')
    } else console.log('commands: launch open vp eval shot rec click close')
} finally { c.close() }
