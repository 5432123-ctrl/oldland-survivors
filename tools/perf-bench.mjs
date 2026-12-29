// 全遊戲效能基準（開發工具，遊戲不會載入）。用 Chrome DevTools Protocol 操作一個無頭 Chrome，
// 在固定亂數種子、固定場景下量「每幀 CPU 時間、畫布呼叫數、每幀配置的記憶體、GC、解碼後的圖片與畫布記憶體、開頁載入」。
// 優化前後用同一個指令各跑一次，數字才能直接比較。不需要安裝任何套件（Node 22+ 內建 WebSocket）。
//
//   node tools/perf-bench.mjs up                       啟動：本機靜態伺服器（模擬 GitHub Pages：gzip、max-age=600）＋無頭 Chrome
//   node tools/perf-bench.mjs eval "<JS>"              在遊戲頁執行（探索用；頁面不存在就先開）
//   node tools/perf-bench.mjs run <輸出.json> [選項]   跑整套基準：--vp desktop|mobile  --cpu 1|4（CPU 降速倍率，模擬手機，只是近似）
//                                                       --only 場景名稱,…  --frames 300  --root <要量的遊戲資料夾>
//   node tools/perf-bench.mjs load <輸出.json> [--net 4g|wifi|none] [--root <資料夾>]   開頁載入（冷／熱快取、傳輸量、解析編譯、解碼）
//   node tools/perf-bench.mjs shot <資料夾> [--vp] [--only]   每個場景拍一張固定畫面（優化前後比對畫面用）
//   node tools/perf-bench.mjs down                     關掉 Chrome 與伺服器
//
// 安全：Chrome 用 --host-resolver-rules 把正式 Supabase 與兩個公開 MQTT 中繼的網域全部導向 127.0.0.1（連不上），
//   所以量測時不會登入、不會呼叫正式服的任何函式、也不會連上大廳中繼。遊戲在「未登入」狀態下用本機的試玩（記憶體裡的演習）跑場景。
// 量測限制寫在 AI自我開發/全遊戲效能優化/ 的報告裡：無頭 Chrome 在桌機上、畫布繪製的 GPU 光柵化成本不完全等於手機；
//   CPU 降速只是近似中階手機；手機發熱與耗電這裡量不到。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CDP_PORT = +(process.env.PB_CDP || 9334), WEB_PORT = +(process.env.PB_PORT || 5299)
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p))
const PROFILE = path.join(os.tmpdir(), 'oldland-perf-profile' + (process.env.PB_CDP || '')) // PB_CDP、PB_PORT：平行開發線各用自己的埠、設定檔與狀態檔，互不干擾
const STATE = path.join(os.tmpdir(), 'oldland-perf-state' + (process.env.PB_CDP || '') + '.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const BLOCK = ['odnhsczwyzajolgubmgg.supabase.co', '*.supabase.co', 'broker.emqx.io', 'broker.hivemq.com', 'oldland.tw', '*.oldland.tw', '5432123-ctrl.github.io'] // 2026-12-16：加上自架 MQTT（mqtt.oldland.tw）與官網／公開測試服的網域

// ── 靜態伺服器：和 GitHub Pages 一樣壓縮文字檔、Cache-Control: max-age=600 ──
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' }
function serve(root, port, over) {
    const gz = new Map()
    http.createServer((req, res) => {
        let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
        if (p.endsWith('/')) p += 'index.html'
        let file = path.join(root, p), base = root
        if (over && /^\/(index\.html|gm\.html|sw\.js|src\/|beta\/)/.test(p) && fs.existsSync(path.join(over, p))) { file = path.join(over, p); base = over } // 基準快照：程式用快照，素材用工作目錄
        if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('404') }
        const ext = path.extname(file), type = TYPES[ext] || 'application/octet-stream', st = fs.statSync(file)
        const h = { 'Content-Type': type, 'Cache-Control': 'max-age=600', 'Last-Modified': st.mtime.toUTCString() }
        if (req.headers['if-modified-since'] === h['Last-Modified']) { res.writeHead(304, h); return res.end() }
        const text = /^(text|application\/json|image\/svg)/.test(type)
        if (text && /gzip/.test(req.headers['accept-encoding'] || '')) {
            const k = file + st.mtimeMs; let b = gz.get(k); if (!b) { b = zlib.gzipSync(fs.readFileSync(file), { level: 6 }); gz.set(k, b) }
            res.writeHead(200, { ...h, 'Content-Encoding': 'gzip', 'Content-Length': b.length }); return res.end(b)
        }
        if (req.headers.range) { // 影音的 Range 請求
            const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range), a = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : st.size - 1
            res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${e}/${st.size}`, 'Content-Length': e - a + 1, 'Accept-Ranges': 'bytes' }); return fs.createReadStream(file, { start: a, end: e }).pipe(res)
        }
        res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(file).pipe(res)
    }).listen(port, '127.0.0.1')
}

// ── CDP ──
async function connect() {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()
    let p = list.find((t) => t.type === 'page')
    if (!p) p = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' })).json()
    const ws = new WebSocket(p.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data)
        if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) }
        else if (d.method && on.has(d.method)) for (const f of on.get(d.method)) f(d.params)
    }
    const send = (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) })
    return { send, on: (m, f) => { if (!on.has(m)) on.set(m, []); on.get(m).push(f) }, off: (m) => on.delete(m), close: () => ws.close() }
}
async function evaluate(c, expr, timeout = 600000) {
    const r = await c.send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true, timeout })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
}
async function setVp(c, vp) {
    const V = { desktop: [1280, 720, 1, 0], mobile: [844, 390, 3, 1], portrait: [390, 844, 3, 1] }[vp] || vp.split('x').map(Number)
    await c.send('Emulation.setDeviceMetricsOverride', { width: V[0], height: V[1], deviceScaleFactor: V[2], mobile: !!V[3] })
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: !!V[3], maxTouchPoints: 5 })
    return V
}
// 頁面開始前就裝上的量測掛勾：追蹤畫布（含離屏畫布）的大小，算解碼後的畫布記憶體
const PRE = `(() => {
  // 大廳可以操作的時間點（#loading 出現「按 Enter／進入城鎮」）：在頁面裡記，不受 load 事件（背景圖片也會延後它）影響
  window.__pbReadyAt = 0
  const mo = new MutationObserver(() => { const e = document.getElementById('loading'); if (e && /Enter|進入城鎮/.test(e.textContent)) { window.__pbReadyAt = performance.now(); mo.disconnect() } })
  mo.observe(document, { subtree: true, childList: true, characterData: true })
  const live = new Set(), ce = Document.prototype.createElement
  Document.prototype.createElement = function (t, o) { const e = ce.call(this, t, o); if (String(t).toLowerCase() === 'canvas') live.add(new WeakRef(e)); return e }
  if (window.OffscreenCanvas) { const OC = OffscreenCanvas; window.OffscreenCanvas = function (w, h) { const c = new OC(w, h); live.add(new WeakRef(c)); return c }; window.OffscreenCanvas.prototype = OC.prototype }
  window.__pbCanvases = () => { let n = 0, px = 0, big = []; for (const r of live) { const c = r.deref(); if (!c) { live.delete(r); continue } if (!c.width || !c.height) continue; if (c.isConnected === false && !c.__pbKeep) {} n++; px += c.width * c.height; if (c.width * c.height >= 262144) big.push(c.width + 'x' + c.height) } const g = document.getElementById('game'); return { n, mb: +(px * 4 / 1048576).toFixed(1), big, main: g ? g.width + 'x' + g.height : '' } }
})()`
async function openGame(c, url, opt = {}) {
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable')
    if (!opt.keepPre) await c.send('Page.addScriptToEvaluateOnNewDocument', { source: PRE })
    const done = new Promise((r) => c.on('Page.loadEventFired', r))
    await c.send('Page.navigate', { url }); await Promise.race([done, sleep(60000)])
    // 等遊戲的開頁素材載完（bootLoad 的 loaded）
    for (let i = 0; i < 600; i++) { const ok = await evaluate(c, `!!(window.__game && document.getElementById('loading') && /Enter|進入城鎮/.test(document.getElementById('loading').textContent))`).catch(() => false); if (ok) return true; await sleep(100) }
    throw new Error('game did not finish loading')
}

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === 'up') {
    const root = path.resolve(arg('root', path.join(HERE, '..')))
    const srv = spawn(process.execPath, [fileURLToPath(import.meta.url), '__serve', root, ...(arg('over') ? [path.resolve(arg('over'))] : [])], { detached: true, stdio: 'ignore', env: { ...process.env } }); srv.unref()
    const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1280,720', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-extensions',
        `--host-resolver-rules=${BLOCK.map((h) => 'MAP ' + h + ' 127.0.0.1').join(', ')}`, 'about:blank'], { detached: true, stdio: 'ignore' })
    ch.unref()
    fs.writeFileSync(STATE, JSON.stringify({ srv: srv.pid, chrome: ch.pid, root }))
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`); await fetch(`http://127.0.0.1:${WEB_PORT}/index.html`); console.log('ready: chrome', CDP_PORT, 'web', WEB_PORT, root); process.exit(0) } catch (_) { await sleep(250) } }
    console.error('did not start'); process.exit(1)
} else if (cmd === '__serve') {
    serve(path.resolve(rest[0]), WEB_PORT, rest[1] ? path.resolve(rest[1]) : null)
} else if (cmd === 'down') {
    try { const s = JSON.parse(fs.readFileSync(STATE, 'utf8')); for (const pid of [s.srv, s.chrome]) try { process.kill(pid) } catch (_) { } } catch (_) { }
    try { const c = await connect(); await c.send('Browser.close').catch(() => { }) } catch (_) { }
    console.log('down')
} else if (cmd === 'eval') {
    const c = await connect()
    const here = await evaluate(c, 'location.href').catch(() => '')
    if (!here.includes(':' + WEB_PORT) || process.argv.includes('--fresh')) { await setVp(c, arg('vp', 'desktop')); await c.send('Network.enable'); await c.send('Network.clearBrowserCache'); await openGame(c, `http://127.0.0.1:${WEB_PORT}/index.html?pb=${Date.now()}`) } // --fresh：清快取重開（改過程式後）
    if (!(await evaluate(c, '!!window.pb'))) await evaluate(c, fs.readFileSync(path.join(HERE, 'perf-bench-page.js'), 'utf8'))
    const v = await evaluate(c, rest[0]); console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 1)); c.close()
} else if (cmd === 'run') {
    const out = rest[0]; if (!out) throw new Error('usage: run <out.json>')
    const vp = arg('vp', 'desktop'), cpu = +arg('cpu', 1), frames = +arg('frames', 300)
    const c = await connect()
    const V = await setVp(c, vp)
    await c.send('Network.enable'); await c.send('Network.clearBrowserCache') // 程式檔的 ?v= 沒變也一定拿到工作目錄的最新版
    await openGame(c, `http://127.0.0.1:${WEB_PORT}/index.html?pb=${Date.now()}`)
    await evaluate(c, fs.readFileSync(path.join(HERE, 'perf-bench-page.js'), 'utf8'))
    const ver = await evaluate(c, `(document.querySelector('script[src*="game.js?v="]') || {}).src`)
    const list = await evaluate(c, 'pb.list()'), only = arg('only', '') ? arg('only').split(',') : null
    const q = arg('q', '') // 畫質：auto／high／fast（流暢）。主迴圈每 30 幀檢查一次設定，等它套用（DPR 變了會重設畫布）
    if (q) { await evaluate(c, `((window.__game.save.set = window.__game.save.set || {}).q = ${JSON.stringify(q)}, true)`); await sleep(1500) }
    const res = { at: new Date().toISOString(), ver, vp: V, cpu, frames, q, dpr: await evaluate(c, `(() => { const g = document.getElementById('game'); return +(g.width / g.clientWidth).toFixed(2) })()`), scenes: {} }
    if (cpu > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: cpu })
    for (const name of list) {
        if (only && !only.includes(name)) continue
        process.stdout.write(name + ' … ')
        const r = { setup: await evaluate(c, `pb.setup(${JSON.stringify(name)})`) }
        r.time = await evaluate(c, `pb.time(${frames})`)
        r.calls = await evaluate(c, `pb.calls(60)`)
        r.cover = await evaluate(c, `pb.cover(60)`)
        r.js = await evaluate(c, `pb.jsTime(${frames})`) // 遊戲 JS 本身（繪圖指令換成空函式）
        if (process.argv.includes('--quick')) { r.mem = await evaluate(c, 'pb.mem()'); await evaluate(c, 'pb.teardown()'); res.scenes[name] = r; console.log(`update ${r.time.upd.avg} / render ${r.time.ren.avg} ms (js ${r.js.ren.avg}), cover ${r.cover.screens}, fx ${r.mem.fxMB} MB`); continue } // --quick：只量每幀時間、繪圖呼叫、覆蓋與記憶體（重複多輪取中位數時用）
        // 每幀配置的記憶體（取樣式配置分析，含之後被回收的）：GC 壓力
        await c.send('HeapProfiler.enable')
        await evaluate(c, 'pb.reseed()')
        await c.send('HeapProfiler.collectGarbage')
        await c.send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
        await evaluate(c, `pb.step(${frames})`)
        const hp = (await c.send('HeapProfiler.stopSampling')).profile
        r.alloc = allocSummary(hp, frames)
        // CPU 取樣：哪些函式最花時間（含 GC）
        await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 })
        await evaluate(c, 'pb.reseed()')
        await c.send('Profiler.start'); await evaluate(c, `pb.time(${frames})`); const prof = (await c.send('Profiler.stop')).profile
        r.cpu = cpuSummary(prof)
        r.mem = await evaluate(c, 'pb.mem()')
        // 真實主迴圈（requestAnimationFrame）跑 4 秒：實際幀間隔（無頭 Chrome，畫面不顯示；只當參考）
        r.raf = await evaluate(c, 'pb.raf(4000)')
        await evaluate(c, 'pb.teardown()')
        res.scenes[name] = r
        console.log(`update ${r.time.upd.avg} / render ${r.time.ren.avg} ms (js ${r.js.ren.avg}), alloc ${r.alloc.kbPerFrame} KB/f, gc ${r.cpu.gcPct}%, cover ${r.cover.screens}, img ${r.mem.imgMB} MB, raf p50 ${r.raf.p50}`)
    }
    if (cpu > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(res, null, 1)); console.log('saved', out); c.close()
} else if (cmd === 'shot') {
    // 畫面比對：每個場景暖身後（固定亂數種子、固定步數）畫一幀，存成 PNG；優化前後各拍一次，用 tools/perf-shot-diff.py 比對
    const dir = rest[0]; if (!dir) throw new Error('usage: shot <out-dir>'); fs.mkdirSync(dir, { recursive: true })
    const c = await connect(), V = await setVp(c, arg('vp', 'desktop'))
    await c.send('Network.enable'); await c.send('Network.clearBrowserCache')
    await openGame(c, `http://127.0.0.1:${WEB_PORT}/index.html?pb=${Date.now()}`)
    await evaluate(c, fs.readFileSync(path.join(HERE, 'perf-bench-page.js'), 'utf8'))
    if (arg('q', '')) { await evaluate(c, `((window.__game.save.set = window.__game.save.set || {}).q = ${JSON.stringify(arg('q'))}, true)`); await sleep(1500) } // --q fast：拍流暢模式的畫面
    const list = arg('only', '') ? arg('only').split(',') : await evaluate(c, 'pb.list()')
    for (const name of list) {
        await evaluate(c, `pb.setup(${JSON.stringify(name)})`)
        const data = await evaluate(c, `(() => { const g = window.__game; if (g.gstate === 'town') g.renderTown(); else g.render(); return document.getElementById('game').toDataURL('image/png') })()`)
        fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(data.split(',')[1], 'base64'))
        await evaluate(c, 'pb.teardown()')
        console.log(name, V[0] + 'x' + V[1] + '@' + V[2])
    }
    c.close()
} else if (cmd === 'load') {
    const out = rest[0]; const net = arg('net', 'none'), vp = arg('vp', 'mobile'), cpu = +arg('cpu', 1)
    const c = await connect(); await setVp(c, vp)
    await c.send('Network.enable'); await c.send('Page.enable')
    const NET = { '4g': { latency: 60, downloadThroughput: 9e6 / 8, uploadThroughput: 1.5e6 / 8 }, '3g': { latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 } }[net]
    if (NET) await c.send('Network.emulateNetworkConditions', { offline: false, ...NET })
    if (cpu > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: cpu })
    const runs = {}
    for (const mode of ['cold', 'warm']) {
        if (mode === 'cold') { await c.send('Network.clearBrowserCache'); await c.send('Storage.clearDataForOrigin', { origin: `http://127.0.0.1:${WEB_PORT}`, storageTypes: 'all' }) }
        const reqs = new Map(); let bytes = 0, n = 0
        c.on('Network.responseReceived', (p) => { reqs.set(p.requestId, { url: p.response.url, cached: p.response.fromDiskCache || p.response.fromServiceWorker || p.response.status === 304 }) })
        c.on('Network.loadingFinished', (p) => { const q = reqs.get(p.requestId); if (q) { q.b = p.encodedDataLength; bytes += p.encodedDataLength; n++ } })
        // 追蹤：解析／編譯／執行 JS、圖片解碼、GC
        const ev = []; c.on('Tracing.dataCollected', (p) => ev.push(...p.value)); const tdone = new Promise((r) => c.on('Tracing.tracingComplete', r))
        await c.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'v8', 'disabled-by-default-v8.compile', 'blink.user_timing', 'loading'] }, transferMode: 'ReportEvents' })
        const t0 = Date.now()
        await openGame(c, `http://127.0.0.1:${WEB_PORT}/index.html?ld=${mode}${Date.now()}`)
        const tReady = Date.now() - t0
        const nav = await evaluate(c, `(() => { const n = performance.getEntriesByType('navigation')[0]; return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd) } })()`)
        // 進大廳前下載了什麼：Resource Timing 裡在大廳可操作之前完成的請求
        const rd = await evaluate(c, `(() => { const t = window.__pbReadyAt; let b = 0, n = 0; for (const e of performance.getEntriesByType('resource')) if (e.responseEnd <= t) { b += e.transferSize || 0; n++ } return { t: Math.round(t), kb: Math.round(b / 1024), n } })()`)
        await c.send('Tracing.end'); await tdone
        c.off('Network.responseReceived'); c.off('Network.loadingFinished'); c.off('Tracing.dataCollected'); c.off('Tracing.tracingComplete')
        const sum = (f) => Math.round(ev.filter(f).reduce((a, e) => a + (e.dur || 0), 0) / 1000)
        const main = ev.find((e) => e.name === 'TracingStartedInBrowser'), byUrl = {}
        for (const e of ev) if ((e.name === 'v8.compile' || e.name === 'v8.parseOnBackground' || e.name === 'EvaluateScript' || e.name === 'v8.run') && e.dur) { const u = ((e.args && (e.args.data && e.args.data.url || e.args.fileName)) || '').replace(/^.*\/(src\/)?/, '').replace(/\?.*$/, ''); if (!u) continue; const k = e.name === 'EvaluateScript' || e.name === 'v8.run' ? 'run' : 'compile'; (byUrl[u] = byUrl[u] || { compile: 0, run: 0 })[k] += e.dur / 1000 }
        for (const u in byUrl) { byUrl[u].compile = Math.round(byUrl[u].compile); byUrl[u].run = Math.round(byUrl[u].run) }
        const big = [...reqs.values()].filter((q) => q.b > 30000).sort((a, b) => b.b - a.b).slice(0, 15).map((q) => [q.url.replace(/^.*?:\d+\//, ''), Math.round(q.b / 1024)])
        runs[mode] = { readyMs: tReady, lobbyMs: rd.t, lobbyKB: rd.kb, lobbyReq: rd.n, dcl: nav.dcl, load: nav.load, requests: n, kb: Math.round(bytes / 1024), compileMs: sum((e) => e.name === 'v8.compile'), scriptRunMs: sum((e) => e.name === 'EvaluateScript'), decodeMs: sum((e) => /Decode Image|ImageDecodeTask|Decode LazyPixelRef/.test(e.name)), gcMs: sum((e) => /GC|MinorGC|MajorGC/.test(e.name) && e.ph === 'X'), parseHtmlMs: sum((e) => e.name === 'ParseHTML'), byScript: byUrl, biggest: big }
        console.log(mode, JSON.stringify(runs[mode]))
    }
    if (NET) await c.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    if (cpu > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), net, vp, cpu, runs }, null, 1)); console.log('saved', out); c.close()
} else console.log('commands: up | eval "<js>" | run <out.json> [--vp mobile --cpu 4 --only a,b --frames 300] | load <out.json> [--net 4g] | down')

// CPU 取樣結果：依函式（名稱＋行號）合計自身時間；回傳前 25 名與 GC 佔比
function cpuSummary(prof) {
    const dt = {}, byId = new Map(prof.nodes.map((n) => [n.id, n]))
    for (let i = 0; i < prof.samples.length; i++) { const id = prof.samples[i]; dt[id] = (dt[id] || 0) + (prof.timeDeltas[i + 1] || prof.timeDeltas[i] || 0) }
    const self = {}; let tot = 0
    for (const id in dt) { const n = byId.get(+id), f = n.callFrame, k = (f.functionName || '(anon)') + (f.url ? ':' + (f.lineNumber + 1) + (/game\.js/.test(f.url) ? '' : '@' + f.url.replace(/^.*\//, '').replace(/\?.*$/, '')) : ''); self[k] = (self[k] || 0) + dt[id]; tot += dt[id] }
    const top = Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => [k, +(v / 1000).toFixed(1), +(v / tot * 100).toFixed(1)])
    return { totalMs: +(tot / 1000).toFixed(0), gcPct: +(((self['(garbage collector)'] || 0) / tot) * 100).toFixed(1), top }
}
// 取樣式配置分析：每幀配置量（KB）與配置最多的函式
function allocSummary(prof, frames) {
    const by = {}; let tot = 0
    const walk = (n) => { const s = n.selfSize || 0; if (s) { const f = n.callFrame, k = (f.functionName || '(anon)') + (f.url ? ':' + (f.lineNumber + 1) : ''); by[k] = (by[k] || 0) + s; tot += s } for (const ch of n.children || []) walk(ch) }
    walk(prof.head)
    return { kbPerFrame: +(tot / frames / 1024).toFixed(1), top: Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => [k, +(v / frames / 1024).toFixed(2)]) }
}
