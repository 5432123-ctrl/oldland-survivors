// 世界 BOSS 可行性量測（2026-12-20）：N 位玩家同場畫出角色、名牌、血條與技能特效，量繪製時間與收封包（驗章＋解析）成本。
// 先 node tools/perf-bench.mjs up，再：node tools/worldboss/wbdrive.mjs <out.json> --vp mobile|desktop --cpu 4 --ns 1,10,20,30,50,100,200 --modes full,lite,off --frames 240 [--cap 30/10]
import fs from 'node:fs'
const A = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const out = process.argv[2], vp = A('vp', 'mobile'), cpu = +A('cpu', 4), NS = A('ns', '1,10,20,30,50,100,200').split(',').map(Number), MODES = A('modes', 'full,lite,off').split(','), CAPV = A('cap', ''), FR = +A('frames', 240)
const ROOT = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'), HERE = new URL('.', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')
const list = await (await fetch('http://127.0.0.1:9334/json/list')).json(), p = list.find((t) => t.type === 'page')
const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r))
let id = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id) } }
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: `(async()=>{ return (${e}) })()`, awaitPromise: true, returnByValue: true, timeout: 900000 }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 600)); return r.result.result.value }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const V = { desktop: [1280, 720, 1, false], mobile: [844, 390, 3, true] }[vp]
await send('Emulation.setDeviceMetricsOverride', { width: V[0], height: V[1], deviceScaleFactor: V[2], mobile: V[3] })
await send('Network.enable'); await send('Network.clearBrowserCache')
await send('Page.navigate', { url: 'http://127.0.0.1:5299/index.html?wb=' + Date.now() })
for (let i = 0; i < 400; i++) { const r = await ev(`!!(window.__game && document.getElementById('loading') && /Enter|進入城鎮/.test(document.getElementById('loading').textContent))`).catch(() => false); if (r) break; await sleep(150) }
await ev(fs.readFileSync(ROOT + '/tools/perf-bench-page.js', 'utf8'))
await ev(fs.readFileSync(HERE + 'wb-page.js', 'utf8'))
const res = { vp, cpu, frames: FR, at: new Date().toISOString(), rows: [] }
await ev('wb.capture(true)')
for (const n of NS) for (const mode of (n === 1 ? ['full'] : MODES)) {
    const t0 = Date.now()
    const su = await ev(`wb.setupN(${n}, '${mode}', true, ${CAPV ? JSON.stringify({ draw: +CAPV.split('/')[0], names: +CAPV.split('/')[1] }) : 'null'})`)
    if (cpu > 1) await send('Emulation.setCPUThrottlingRate', { rate: cpu })
    const t = await ev(`wb.timeN(${FR})`)
    const rc = await ev(`wb.recv(${n}, 1)`)
    if (cpu > 1) await send('Emulation.setCPUThrottlingRate', { rate: 1 })
    const mem = await ev('wb.mem()')
    if (n === 50 || n === 200 || n === 100) { const s = await send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); fs.writeFileSync(`${out.replace(/\.json$/, '')}-${n}-${mode}.jpg`, Buffer.from(s.result.data, 'base64')) }
    const row = { n, mode, mates: su.mates, upd: t.upd, ren: t.ren, tot: t.tot, fx: t.fx, mir: t.mir, ofx: t.ofx, recv: rc, mem, sec: (Date.now() - t0) / 1000 }
    res.rows.push(row)
    console.log(`N=${n} ${mode}: upd ${t.upd.avg} ren ${t.ren.avg} tot p95 ${t.tot.p95} | fx ${t.fx} mir ${t.mir} | recv ${rc.msgsPerSec}/s p ${rc.pMsPerSec} ms/s s ${rc.sMsPerSec} ms/s (${rc.sBytes} B) | heap ${mem.heapMB || ''} fx ${mem.fxMB || ''}`)
    fs.writeFileSync(out, JSON.stringify(res, null, 1))
}
res.sizes = await ev('wb.sizes()')
console.log('packet sizes', JSON.stringify(res.sizes))
await ev('wb.done()')
fs.writeFileSync(out, JSON.stringify(res, null, 1))
ws.close()
