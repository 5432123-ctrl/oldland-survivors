// 實機畫面擷取工具（開發工具，不會被遊戲載入）：用 Chrome DevTools Protocol 操作一個無頭 Chrome，
// 截圖（含 DOM 介面）、錄影（螢幕串流 → ffmpeg）、在頁面執行程式。宣傳素材、官網截圖與介面驗證都用它；不需要安裝任何套件（Node 22+ 內建 WebSocket）。
//
//   node tools/cdp.mjs launch [寬 高]                     啟動無頭 Chrome（背景執行，連接埠 9333，設定檔放在系統暫存資料夾）
//   node tools/cdp.mjs open <網址>                        在同一個分頁打開網址
//   node tools/cdp.mjs vp <寬> <高> [dpr] [mobile]        設定視窗大小（mobile=1 模擬手機觸控；只在這次連線有效，要跨指令請設環境變數 CDP_VP）
//   node tools/cdp.mjs eval "<JS>"                        在頁面執行（支援 await），印出結果
//   node tools/cdp.mjs shot <輸出.png|.jpg|.webp> [x y w h]   截圖（可指定裁切範圍，CSS 像素）
//   node tools/cdp.mjs rec <輸出.mp4> <秒> [JS] [--audio sfx|bgm|all|none]
//                                                         錄影：開始串流 → 執行 JS（例如施放能量技）→ 錄滿秒數 → ffmpeg 轉成 H.264 MP4
//                                                         音訊（2026-12-14）：預設 sfx＝只錄遊戲音效（戰鬥取樣音效＋程式合成音效），不錄背景音樂；
//                                                         bgm＝只錄背景音樂、all＝兩者、none＝不錄（舊行為）。頁面不是遊戲或音訊沒開時自動退回無音軌。
//                                                         錄到的聲音來源另存成 <輸出>.audio.json（素材授權判斷用，見 tools/promo-batch.mjs）
//                                                         --stem（2026-12-15）：另外把背景音樂錄成同長、對齊的分軌 <輸出>.bgm.m4a（音效與配樂可以各自控制）
//   node tools/cdp.mjs click <x> <y>                      點擊（CSS 像素）
//   node tools/cdp.mjs close                              關掉 Chrome
//
// 注意：錄影是「頁面實際畫出來的畫面」，所以遊戲要在前景跑（無頭 Chrome 一律視為前景）；不要錄 GM 工具、測試介面或個人資料。
// 音訊做法：在錄影的頁面裡從遊戲的音訊環境（window.__game.ac）多接一條錄音分支（MediaStreamDestination ＋ MediaRecorder，Opus）。
//   遊戲的音效全部經過 audMaster()，背景音樂各自的增益節點直接接到輸出、不經過 audMaster()，所以接 audMaster() 就只有音效。
//   Chrome 以 --mute-audio 啟動也錄得到（靜音只作用在喇叭輸出），錄影時電腦不會出聲。遊戲本體沒有任何修改。
// 也可以當模組用：import { launch, connect, evaluate, record } from './cdp.mjs'（tools/promo-batch.mjs）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PORT = 9333
export const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p))
const PROFILE = path.join(os.tmpdir(), 'oldland-cdp-profile')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 啟動無頭 Chrome；回傳子行程（detached 時呼叫端不用管它）
export async function launch({ port = PORT, profile = PROFILE, w = 1280, h = 720, detached = false, args = [] } = {}) { // args：額外的 Chrome 參數。預設只連得到本機（測試不會碰到線上的資料庫與大廳中繼）；真的要連線上時設環境變數 OL_ONLINE=1
    const p = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${w},${h}`, '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...(process.env.OL_ONLINE === '1' || args.some((x) => x.startsWith('--host-resolver-rules')) ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1']), ...args, 'about:blank'], detached ? { detached: true, stdio: 'ignore' } : { stdio: 'ignore' })
    if (detached) p.unref()
    for (let i = 0; i < 240; i++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); return p } catch (_) { await sleep(250) } } // 最多 60 秒：電腦很忙時（多條測試同時跑）開得慢
    try { p.kill() } catch (_) { }
    throw new Error('chrome did not start')
}
async function pageWs(port) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    let p = list.find((t) => t.type === 'page')
    if (!p) p = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
    return p.webSocketDebuggerUrl
}
export async function connect(port = PORT) {
    const ws = new WebSocket(await pageWs(port))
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
export async function evaluate(c, expr) {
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

// ── 頁面裡的錄音分支（字串形式，交給 Runtime.evaluate 執行）────────────────────
// 開始：接上錄音分支，並記下這段時間播出的聲音（取樣音效的 AudioBuffer、程式合成的振盪器）
const AUDIO_START = (mode, stem) => `(async () => {
    const g = window.__game
    if (!g || !g.audMaster) return { ok: false, why: '頁面不是遊戲' }
    if (g.audioWake) g.audioWake()
    const ac = g.ac, master = g.audMaster()
    if (!ac || !master) return { ok: false, why: '遊戲音訊沒有開（靜音，或音樂與音效音量都是 0）' }
    if (ac.state !== 'running') await ac.resume().catch(() => {})
    const mode = ${JSON.stringify(mode)}, dst = ac.createMediaStreamDestination(), taps = []
    if (mode !== 'bgm') { master.connect(dst); taps.push([master, dst]) }
    // 背景音樂分軌（stem，2026-12-15）：另一條錄音分支只接背景音樂，和主音軌同時開始、同時結束，行銷部可以各自依授權決定用不用
    const sdst = ${stem ? 'true' : 'false'} ? ac.createMediaStreamDestination() : null
    const bgmOn = new Set(), bgms = new Set()
    const tapBgm = () => { for (const k in (g.bgmNode || {})) { const n = g.bgmNode[k]; if (!n || bgmOn.has(n)) continue; bgmOn.add(n); if (mode !== 'sfx') { n.connect(dst); taps.push([n, dst]) } if (sdst) { n.connect(sdst); taps.push([n, sdst]) } } if (g.bgmNow) bgms.add(g.bgmNow) }
    tapBgm(); const poll = setInterval(tapBgm, 200) // 錄影中才開始播的背景音樂（例如首領登場）也接上
    const used = new Map(), osc = { n: 0 }
    const B = AudioBufferSourceNode.prototype, O = OscillatorNode.prototype, b0 = B.start, o0 = O.start
    B.start = function (...a) { if (this.buffer) used.set(this.buffer, (used.get(this.buffer) || 0) + 1); return b0.apply(this, a) }
    O.start = function (...a) { osc.n++; return o0.apply(this, a) }
    const mk = (d) => { const r = new MediaRecorder(d.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 }), ch = []; r.ondataavailable = (e) => { if (e.data.size) ch.push(e.data) }; return [r, ch] }
    const [rec, chunks] = mk(dst), [srec, schunks] = sdst ? mk(sdst) : [null, null]
    rec.start(); if (srec) srec.start()
    window.__olRec = { rec, chunks, srec, schunks, taps, used, osc, poll, bgms, restore: () => { B.start = b0; O.start = o0 }, t0: performance.timeOrigin + performance.now(), bgm: g.bgmNow || null }
    return { ok: true, t0: window.__olRec.t0, state: ac.state }
})()`
// 停止：回傳音檔（base64）與聲音來源。取樣音效靠「把遊戲的音檔自己解碼一次、比對長度」認出是哪一個檔案（遊戲沒有公開音檔對照表）
const AUDIO_STOP = `(async () => {
    const R = window.__olRec; if (!R) return null
    clearInterval(R.poll)
    const stop = (r) => new Promise((ok) => { r.onstop = ok; r.stop() })
    await Promise.all([stop(R.rec), R.srec ? stop(R.srec) : null])
    R.restore(); for (const [a, b] of R.taps) try { a.disconnect(b) } catch (_) {}
    const g = window.__game, ac = g.ac
    const names = ['hit', 'sword-fight', 'hurt-man', 'death-man', 'monster-death', 'monster-landing', 'heavy-slash', 'roll', 'miss', 'soul-0', 'soul-1', 'soul-2', 'soul-3', 'soul-4']
    const known = []
    for (const n of names) { try { const b = await ac.decodeAudioData(await (await fetch('assets/audio/' + n + '.mp3')).arrayBuffer()); known.push([n, b.length, b.numberOfChannels]) } catch (_) {} }
    const samples = {}, synth = { buffers: 0, oscillators: R.osc.n }
    for (const [buf, n] of R.used) { const k = known.find(([, len, ch]) => len === buf.length && ch === buf.numberOfChannels); if (k) samples[k[0]] = (samples[k[0]] || 0) + n; else synth.buffers += n }
    const b64 = async (ch) => { const u8 = new Uint8Array(await new Blob(ch, { type: 'audio/webm' }).arrayBuffer()); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s) }
    const out = { b64: await b64(R.chunks), stem: R.schunks ? await b64(R.schunks) : null, samples, synth, bgm: R.bgm, bgms: [...R.bgms] }
    delete window.__olRec
    return out
})()`
// 錄影。audio：'sfx'（預設）｜'bgm'｜'all'｜'none'。回傳 { out, frames, seconds, fps, audio: { mode, track, samples, synth, bgm } | null }
export async function record(c, out, secs, { js = null, audio = 'sfx', stem = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olrec-')); const frames = []
    await c.send('Page.enable')
    c.on('Page.screencastFrame', (p) => { frames.push({ t: p.metadata.timestamp, d: p.data }); c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {}) })
    let aud = null
    if (audio !== 'none') {
        aud = await evaluate(c, AUDIO_START(audio, stem)).catch((e) => ({ ok: false, why: e.message }))
        if (!aud.ok) { console.error('audio: 不錄音軌（' + aud.why + '）'); aud = null }
    }
    await c.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 })
    await sleep(150)
    if (js) evaluate(c, js).catch((e) => console.error('js', e.message))
    await sleep(+secs * 1000)
    await c.send('Page.stopScreencast'); await sleep(100)
    const got = aud ? await evaluate(c, AUDIO_STOP) : null
    if (frames.length < 2) throw new Error('no frames')
    // 依實際時間戳寫成 ffconcat，保留真實節奏（串流只在畫面有變化時送幀）
    let list = 'ffconcat version 1.0\n'
    frames.forEach((f, i) => { const fn = path.join(dir, `f${String(i).padStart(5, '0')}.jpg`); fs.writeFileSync(fn, Buffer.from(f.d, 'base64')); const dur = i + 1 < frames.length ? frames[i + 1].t - f.t : 1 / 30; list += `file '${fn.replace(/\\/g, '/')}'\nduration ${dur.toFixed(4)}\n` })
    fs.writeFileSync(path.join(dir, 'list.txt'), list)
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
    const span = frames[frames.length - 1].t - frames[0].t
    const vargs = ['-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt')]
    const venc = ['-vf', 'fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-preset', 'slow']
    let info = null
    if (got && got.b64) {
        // 對齊：錄音開始（頁面時鐘，毫秒）與第一幀（螢幕串流時間戳，秒）都是同一台電腦的牆上時間
        const webm = path.join(dir, 'a.webm'); fs.writeFileSync(webm, Buffer.from(got.b64, 'base64'))
        const lag = aud.t0 / 1000 - frames[0].t, D = (span + 1 / 30).toFixed(3) // lag > 0：音訊比畫面晚開始
        const af = (lag >= 0 ? `adelay=${Math.round(lag * 1000)}:all=1,` : `atrim=start=${(-lag).toFixed(3)},asetpts=PTS-STARTPTS,`) + `apad,atrim=0:${D},alimiter=limit=0.891:level=false,aresample=48000`
        try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...vargs, '-i', webm, ...venc, '-af', af, '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-t', D, '-movflags', '+faststart', out], { stdio: ['ignore', 'ignore', 'pipe'] }) }
        catch (e) { // 這段時間完全沒有聲音時，錄音檔是空的：改成一條無聲音軌（畫面照常）
            console.error('audio: 錄音是空的，改用無聲音軌')
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...vargs, '-f', 'lavfi', '-t', D, '-i', 'anullsrc=r=48000:cl=stereo', ...venc, '-c:a', 'aac', '-b:a', '96k', '-t', D, '-movflags', '+faststart', out])
            got.samples = {}; got.synth = { oscillators: 0, buffers: 0 }
        }
        info = { mode: audio, track: audio === 'all' ? 'sfx+bgm' : audio, samples: got.samples, synth: got.synth, bgm: audio === 'sfx' ? null : got.bgm, bgms: audio === 'sfx' ? [] : got.bgms, offsetSec: +lag.toFixed(3) }
        if (got.stem && got.bgms && got.bgms.length) try { // 背景音樂分軌：和影片同長、同樣的對齊，存成 <影片>.bgm.m4a
            const sw = path.join(dir, 's.webm'), sout = out.replace(/\.mp4$/i, '') + '.bgm.m4a'; fs.writeFileSync(sw, Buffer.from(got.stem, 'base64'))
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', sw, '-af', af, '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-t', D, '-movflags', '+faststart', sout])
            info.stem = { file: path.basename(sout), bgms: got.bgms }
        } catch (e) { console.error('stem: 背景音樂分軌沒有輸出（' + String(e.message || e).split('\n')[0] + '）') }
        fs.writeFileSync(out + '.audio.json', JSON.stringify(info, null, 1))
    } else {
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...vargs, ...venc, '-movflags', '+faststart', '-an', out])
    }
    fs.rmSync(dir, { recursive: true, force: true })
    return { out, frames: frames.length, seconds: +span.toFixed(2), fps: +(frames.length / span).toFixed(1), audio: info }
}

// ── 指令列 ─────────────────────────────────────────────────
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [cmd, ...raw] = process.argv.slice(2)
    const ai = raw.indexOf('--audio'), audioMode = ai >= 0 ? raw[ai + 1] : 'sfx'
    const a = (ai >= 0 ? raw.filter((_, i) => i !== ai && i !== ai + 1) : raw).filter((x) => x !== '--stem')
    if (cmd === 'launch') {
        try { await launch({ w: a[0] || 1280, h: a[1] || 720, detached: true }); console.log('chrome ready', PORT); process.exit(0) } catch (e) { console.error(e.message); process.exit(1) }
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
            if (!['sfx', 'bgm', 'all', 'none'].includes(audioMode)) throw new Error('--audio 只能是 sfx、bgm、all、none')
            const r = await record(c, out, secs, { js, audio: audioMode, stem: process.argv.includes('--stem') })
            const au = r.audio ? `audio ${r.audio.track}（取樣 ${Object.keys(r.audio.samples).join(',') || '無'}；合成 ${r.audio.synth.oscillators + r.audio.synth.buffers}）` : 'no audio'
            console.log('saved', out, r.frames, 'frames /', r.seconds, 's =', r.fps, 'fps', (fs.statSync(out).size / 1024).toFixed(0), 'KB', au)
        } else if (cmd === 'click') {
            const [x, y] = a.map(Number)
            for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
            console.log('clicked', x, y)
        } else if (cmd === 'close') {
            await c.send('Browser.close').catch(() => {}); console.log('closed')
        } else console.log('commands: launch open vp eval shot rec click close')
    } finally { c.close() }
}
