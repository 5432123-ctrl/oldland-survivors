// 壓力測試（隔離環境）：城鎮人數對「一位真人玩家」的影響。真正的遊戲用戶端（無頭 Chrome，src/game.js 原封不動）登入本機後台
// （tools/pg-mock.mjs，PGlite 跑正式 schema），進城後一直走動並每 4 秒說一句話；本機中繼（tools/raid-lag/broker.mjs）
// 同時產生 N 個假的城鎮玩家（和遊戲一樣的 p/<id> 封包）。每一級量：畫面間隔、每幀 JS 時間、主執行緒延遲、長工作、收到的封包與處理時間、JS heap。
// 同時錄下這位玩家送出的每則發佈（給 tools/loadtest/limit-sim.mjs 用流量保護外掛的規則重放）。不連任何線上服務。
//
//   node tools/raid-lag/rig.mjs up                       （本機後台＋靜態伺服器＋中繼）
//   node tools/loadtest/town.mjs --levels 0,10,25,50,100 --sec 30 --hz 8 [--cpu 4] [--vp p] [--out 資料夾] [--name 名稱] [--named]
//   node tools/raid-lag/rig.mjs down
// 量測限制：無頭 Chrome 在桌機上；--cpu 4 只是近似中階手機；假玩家的封包由本機中繼產生（量的是「收」端）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../..')
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p))
const WEB = 5280, PG = 54500, BR = 18883, CDP = 9470
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const NAMED = process.argv.includes('--named')
const LV = arg('levels', '0,10,25,50,100').split(',').map(Number), SEC = +arg('sec', 30), HZ = +arg('hz', 8), CPU = +arg('cpu', 1), VP = arg('vp', 'd')
const OUT = arg('out', path.join(os.tmpdir(), 'oldland-loadtest')), NAME = arg('name', 'town-' + VP + CPU); fs.mkdirSync(OUT, { recursive: true })
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
const r1 = (x) => (x == null ? null : +x.toFixed(1))

const port = CDP, dir = path.join(os.tmpdir(), 'oldland-loadtest-prof-' + Date.now())
const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--window-size=1280,720', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-extensions', 'about:blank'], { stdio: 'ignore' })
const kill = () => { try { ch.kill() } catch (_) { } }
process.on('exit', kill)
const guard = setTimeout(() => { console.error('timeout: whole run > 20 min'); kill(); process.exit(2) }, 20 * 60000)
let ws, id = 0; const wait = new Map()
try {
    for (let k = 0; k < 80; k++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); break } catch (_) { await sleep(250) } }
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) } }
    const send = (method, params = {}) => new Promise((r, j) => { const n = ++id; wait.set(n, [r, j]); ws.send(JSON.stringify({ id: n, method, params })); setTimeout(() => { if (wait.has(n)) { wait.delete(n); j(new Error('cdp timeout ' + method)) } }, 60000) })
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text); return r.result.value }
    const shot = async (f) => { const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }); fs.writeFileSync(path.join(OUT, f), Buffer.from(r.data, 'base64')) }
    const click = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }) }
    await send('Page.enable'); await send('Runtime.enable'); await send('Performance.enable'); await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(REPO, 'tools/raid-lag/probe.js'), 'utf8').replaceAll('__INST__', 'T0').replaceAll('__BPORT__', String(BR)) })
    await send('Page.navigate', { url: `http://localhost:${WEB}/index.html?lt=${Date.now()}` })
    let ok = false; for (let k = 0; k < 240 && !ok; k++) { ok = await ev(`!!(window.__game && document.getElementById('loading') && /Enter|進入城鎮|訪客/.test(document.body.innerText))`).catch(() => false); if (!ok) await sleep(500) }
    if (!ok) { await shot('fail-load.jpg'); throw new Error('load') }
    log('loaded; guest', await ev(`[...document.querySelectorAll('button')].filter(b=>b.textContent.includes('訪客')&&b.offsetWidth).map(b=>(b.click(),1)).length`))
    for (let k = 0; k < 40; k++) { if (await ev(`['create','menu','town'].includes(__game.gstate)`).catch(() => false)) break; await sleep(500) }
    const NAME0 = 'Lt' + Date.now().toString(36).slice(-5).replace(/[0-9]/g, (d) => 'abcdefghij'[d])
    const mkChar = async () => { for (let k = 0; k < 6 && (await ev('__game.gstate')) === 'create'; k++) { // 建立角色（同 rig.mjs）
        const c = await ev(`(()=>{const c=document.querySelector('#create');const e=[...c.querySelectorAll('*')].find(e=>e.children.length<4&&e.textContent.trim().startsWith('騎士')&&e.offsetWidth>40);if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`).catch(() => null)
        if (c) await click(c[0], c[1]); await sleep(600)
        const inp = await ev(`(()=>{const e=document.querySelector('#create input');if(!e||!e.offsetWidth)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
        if (inp) { await click(inp[0], inp[1]); await send('Input.insertText', { text: NAME0 }) } await sleep(400)
        const btn = await ev(`(()=>{const e=[...document.querySelectorAll('#create button')].find(b=>b.offsetWidth&&b.textContent.includes('啟程'));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
        if (btn) { await click(btn[0], btn[1]); await sleep(2000) }
        if ((await ev('__game.gstate')) !== 'create') break
        await ev(`(()=>{const i=document.querySelector('#create input');if(!i)return;i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'${NAME0}');i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`).catch(() => { }); await sleep(400)
        await ev(`(()=>{const b=[...document.querySelectorAll('#create button')].find(b=>b.offsetWidth&&b.textContent.includes('啟程'));if(b)b.click()})()`).catch(() => { }); await sleep(2000)
    } }
    let s = ''; for (let k = 0; k < 60 && s !== 'town'; k++) { if ((await ev('__game.gstate').catch(() => '')) === 'create') await mkChar(); s = await ev(`(()=>{const b=document.querySelector('#btnStart'); if(__game.gstate==='menu'&&b)b.click(); const o=[...document.querySelectorAll('#over button')].find(b=>b.offsetWidth&&b.textContent.includes('城鎮')); if(__game.gstate==='over'&&o)o.click(); return __game.gstate})()`).catch(() => ''); if (s !== 'town') await sleep(500) }
    if (s !== 'town') { await shot('fail-town.jpg'); throw new Error('not in town: ' + s) }
    // 關掉新手引導的對話框（若有），等大廳連線
    for (let k = 0; k < 20; k++) { if (await ev(`!!(__game.NET.c && __game.NET.c.online)`).catch(() => false)) break; await sleep(500) }
    log('in town as', NAME0, 'online', await ev(`!!(__game.NET.c && __game.NET.c.online)`))
    if (VP === 'p') await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 3, mobile: true })
    if (CPU > 1) await send('Emulation.setCPUThrottlingRate', { rate: CPU })
    await fetch(`http://127.0.0.1:${BR}/trace?file=${encodeURIComponent(path.join(OUT, NAME + '-trace.jsonl'))}`)
    // 走動：左右交替按住方向鍵；每 4 秒說一句話（聊天有每 10 秒 5 則的限制）
    let walking = true, dirK = 0
    const walker = (async () => { while (walking) { const code = ['KeyD', 'KeyS', 'KeyA', 'KeyW'][dirK++ % 4]; await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: code.slice(3).toLowerCase() }).catch(() => { }); await sleep(1400); await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: code.slice(3).toLowerCase() }).catch(() => { }); await sleep(100) } })()
    let chatN = 0; const chatter = setInterval(() => { ev(`(()=>{const i=document.querySelector('#chatIn');i.value='壓測 ${NAME0} '+(${++chatN});return __game.sendChat(i)})()`).catch(() => { }) }, 4000)
    const res = { name: NAME, cpu: CPU, vp: VP, hz: HZ, sec: SEC, levels: [] }
    for (const N of LV) {
        await fetch(`http://127.0.0.1:${BR}/reset`)
        // --named：先把假玩家的名字登記放進名字快取（真的遊戲向伺服器查；假玩家在本機後台沒有登記，不登記的人遊戲不畫）＝連畫面上的角色一起量
        if (N && NAMED) await ev(`(()=>{const W=__game.WHO,t=performance.now();for(let i=0;i<${N};i++){const id='bot'+i.toString(36)+'x',k='k'+i.toString(16).padStart(15,'0');W.m.set(k,{rec:{k,i:id,n:'壓測'+i,g:0,v:''},t})}})()`)
        if (N) await fetch(`http://127.0.0.1:${BR}/town?n=${N}&hz=${HZ}&sec=${SEC + 8}`)
        await sleep(6000) // 等其他人出現、暖機
        const m0 = await send('Performance.getMetrics'); await ev('__probe.reset()'); const t0 = Date.now()
        await sleep(SEC * 1000)
        const p = await ev(`(()=>{__probe.stop();return {fr:__probe.fr,cost:__probe.cost,lag:__probe.lag,long:__probe.long,cnt:__probe.cnt,ms:__probe.ms,heap:__probe.heap,others:__game.NET.others.size,named:[...__game.NET.others.values()].filter((o)=>o.name!==undefined).length,fetch:__probe.fetch.length}})()`)
        const m1 = await send('Performance.getMetrics'), dt = (Date.now() - t0) / 1000
        const met = (name) => { const a = m0.metrics.find((x) => x.name === name), b = m1.metrics.find((x) => x.name === name); return a && b ? b.value - a.value : null }
        const bst = await (await fetch(`http://127.0.0.1:${BR}/stats`)).json()
        const rxN = Object.entries(p.cnt).filter(([k]) => k.startsWith('rx_')).reduce((a, [, v]) => a + v, 0), rxMs = Object.entries(p.ms).filter(([k]) => k.startsWith('rx_')).reduce((a, [, v]) => a + v, 0)
        const row = { N, others: p.others, named: p.named, fps: r1(1000 / avg(p.fr)), frameP50: r1(q(p.fr, 0.5)), frameP95: r1(q(p.fr, 0.95)), frameP99: r1(q(p.fr, 0.99)), jsPerFrameP50: r1(q(p.cost, 0.5)), jsPerFrameP95: r1(q(p.cost, 0.95)), lagP95: r1(q(p.lag, 0.95)), longTasks: p.long.length, longMs: p.long.reduce((a, x) => a + x[1], 0), mainBusyPct: r1((100 * (met('TaskDuration') || 0)) / dt), scriptPct: r1((100 * (met('ScriptDuration') || 0)) / dt), rxPerSec: r1(rxN / dt), rxHandleMsPerSec: r1(rxMs / dt), heapMB: r1((p.heap.length ? p.heap[p.heap.length - 1][1] : 0) / 1048576), rpc: p.fetch, txTown: p.cnt.tx_town_p || 0, txChat: p.cnt.tx_c || 0, broker: bst.stats }
        res.levels.push(row); log(JSON.stringify({ N, others: row.others, named: row.named, fps: row.fps, p95: row.frameP95, p99: row.frameP99, js95: row.jsPerFrameP95, busy: row.mainBusyPct, rx: row.rxPerSec, rxMs: row.rxHandleMsPerSec, heap: row.heapMB, long: row.longTasks }))
        await shot(`${NAME}-N${N}.jpg`)
        await sleep(N ? 3000 : 500)
    }
    walking = false; clearInterval(chatter); await walker
    await fetch(`http://127.0.0.1:${BR}/trace`)
    fs.writeFileSync(path.join(OUT, NAME + '.json'), JSON.stringify(res, null, 1)); log('saved', path.join(OUT, NAME + '.json'))
} catch (e) { console.error('FAIL', e.message); process.exitCode = 1 } finally { clearTimeout(guard); try { ws && ws.close() } catch (_) { } kill() }
