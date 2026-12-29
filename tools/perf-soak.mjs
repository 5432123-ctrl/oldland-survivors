// 長時間遊玩耐久測試（開發工具，遊戲不會載入）。重現「越打越頓、重開就好」：連續跑「城鎮 → 出征 → 撤退結算 → 回城」循環，
// 每 20 秒記錄幀間隔、JS heap、DOM 與事件監聽、畫布、解碼圖片、計時器、音訊節點、WebSocket、場上物件數；
// 每次回城強制 GC 後再記一次 heap（區分「真的留著」與「還沒回收的垃圾」）；
// 在指定的時間點（例：0／15／30／60 分）跑同一個固定戰鬥場景（tools/perf-bench-page.js 的 k1_300，固定亂數種子），最後重新整理頁面再跑一次。
//
//   node tools/perf-bench.mjs up                 先啟動本機伺服器＋無頭 Chrome（正式 Supabase、MQTT、官網網域都導向 127.0.0.1）
//   node tools/perf-soak.mjs run <輸出資料夾> [--min 60] [--marks 0,15,30,60] [--vp mobile] [--run 180] [--scene k1_300] [--snap]
//   node tools/perf-soak.mjs down（＝ perf-bench.mjs down）
// 輸出：samples.jsonl（每 20 秒）、cycles.jsonl（每個循環）、bench.json（各時間點的固定場景）、heap-*.json（--snap：GC 後依建構子的物件統計）
// 限制：無頭 Chrome 在桌機上；未登入（本機演習：沒有伺服器結算、掉寶、存檔、大廳連線）；量不到手機發熱降頻與 GPU。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CDP_PORT = +(process.env.PB_CDP || 9334), WEB_PORT = +(process.env.PB_PORT || 5299)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const flag = (k) => process.argv.includes('--' + k)

async function connect() {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(5000) })).json()
    let p = list.find((t) => t.type === 'page')
    if (!p) p = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' })).json()
    const ws = new WebSocket(p.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; setTimeout(() => j(new Error('cdp connect timeout')), 10000) })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data)
        if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) }
        else if (d.method && on.has(d.method)) for (const f of on.get(d.method)) f(d.params)
    }
    ws.onclose = () => { for (const [, [, j]] of wait) j(new Error('cdp closed')); wait.clear() }
    const send = (method, params = {}, ms = 900000) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (wait.has(i)) { wait.delete(i); j(new Error('timeout ' + method)) } }, ms) })
    return { send, on: (m, f) => { if (!on.has(m)) on.set(m, []); on.get(m).push(f) }, off: (m) => on.delete(m), close: () => ws.close() }
}
async function ev(c, expr, ms = 900000) {
    const r = await c.send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true }, ms)
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
}
async function metrics(c) { const m = (await c.send('Performance.getMetrics', {}, 30000)).metrics, o = {}; for (const x of m) o[x.name] = x.value; return o }
async function gcHeap(c) { await c.send('HeapProfiler.collectGarbage', {}, 60000); await sleep(300); await c.send('HeapProfiler.collectGarbage', {}, 60000); const m = await metrics(c); return { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), totMB: +(m.JSHeapTotalSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners, docs: m.Documents } }
async function open(c, vp) {
    const V = { desktop: [1280, 720, 1, 0], mobile: [844, 390, 3, 1] }[vp] || vp.split('x').map(Number)
    await c.send('Emulation.setDeviceMetricsOverride', { width: V[0], height: V[1], deviceScaleFactor: V[2], mobile: !!V[3] })
    await c.send('Emulation.setTouchEmulationEnabled', { enabled: !!V[3], maxTouchPoints: 5 })
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable'); await c.send('HeapProfiler.enable'); await c.send('Network.enable'); await c.send('Network.clearBrowserCache')
    if (!open.pre) { open.pre = true; await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(HERE, 'perf-soak-pre.js'), 'utf8') }) }
    const done = new Promise((r) => c.on('Page.loadEventFired', r))
    await c.send('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}/index.html?soak=${Date.now()}` }); await Promise.race([done, sleep(60000)]); c.off('Page.loadEventFired')
    for (let i = 0; i < 600; i++) { const ok = await ev(c, `!!(window.__game && document.getElementById('loading') && /Enter|進入城鎮/.test(document.getElementById('loading').textContent))`, 10000).catch(() => false); if (ok) break; if (i === 599) throw new Error('game did not load'); await sleep(100) }
    for (const f of ['sim-battle-page.js', 'perf-bench-page.js', 'perf-soak-page.js']) await ev(c, fs.readFileSync(path.join(HERE, f), 'utf8'), 30000)
    await ev(c, `(window.__game.enterTown(true), true)`, 10000); await sleep(1500)
}
// 固定戰鬥場景：同一個種子、同一隻怪物數；update／render 的每幀毫秒數、記憶體
async function bench(c, scene, label) {
    await ev(c, `window.soak.botOff(), true`, 5000)
    const setup = await ev(c, `pb.setup(${JSON.stringify(scene)})`, 120000)
    const t = await ev(c, `pb.time(300)`, 120000), t2 = await ev(c, `pb.time(300)`, 120000)
    const raf = await ev(c, `pb.raf(5000)`, 60000)
    const mem = await ev(c, `pb.mem()`, 10000)
    await ev(c, `pb.teardown(), true`, 30000); await sleep(1500)
    const h = await gcHeap(c)
    return { label, scene, at: new Date().toISOString(), setup, upd: t2.upd, ren: t2.ren, tot: t2.tot, first: t.tot, raf, mem, gc: h }
}
// GC 後的 heap 依建構子統計（快照不存檔，只留前 60 名）
async function heapStat(c) {
    const chunks = []; c.on('HeapProfiler.addHeapSnapshotChunk', (p) => chunks.push(p.chunk))
    await c.send('HeapProfiler.collectGarbage', {}, 60000)
    await c.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, 600000); c.off('HeapProfiler.addHeapSnapshotChunk')
    const s = JSON.parse(chunks.join('')), m = s.snapshot.meta, nf = m.node_fields, F = nf.length, iT = nf.indexOf('type'), iN = nf.indexOf('name'), iS = nf.indexOf('self_size'), types = m.node_types[0]
    const by = {}, N = s.nodes
    for (let i = 0; i < N.length; i += F) { const ty = types[N[i + iT]]; const k = ty === 'object' || ty === 'native' || ty === 'closure' ? ty + ':' + s.strings[N[i + iN]].slice(0, 60) : ty; const o = by[k] || (by[k] = [0, 0]); o[0]++; o[1] += N[i + iS] }
    return Object.entries(by).map(([k, [n, b]]) => ({ k, n, kb: Math.round(b / 1024) })).sort((a, b) => b.kb - a.kb).slice(0, 300)
}

const [cmd, ...rest] = process.argv.slice(2)
if (cmd === 'run') {
    const out = path.resolve(rest[0] || 'soak-out'); fs.mkdirSync(out, { recursive: true })
    const MIN = +arg('min', 60), marks = arg('marks', '0,15,30,60').split(',').map(Number).filter((m) => m <= MIN), vp = arg('vp', 'mobile'), runSec = +arg('run', 180), scene = arg('scene', 'k1_300')
    const ROT = [{ dg: 0, df: 2, cls: 'knight' }, { dg: 1, df: 2, cls: 'archmage' }, { dg: 2, df: 2, cls: 'asura' }, { dg: 0, df: 2, cls: 'sharpshooter' }, { dg: 1, df: 2, cls: 'paladin' }, { dg: 2, df: 2, cls: 'mage' }]
    const c = await connect(); await open(c, vp)
    const T0 = Date.now(), el = () => (Date.now() - T0) / 60000, wr = (f, o) => fs.appendFileSync(path.join(out, f), JSON.stringify(o) + '\n')
    const benches = [], done = new Set()
    console.log(`soak ${MIN} min, vp ${vp}, run ${runSec}s, marks ${marks.join('/')} → ${out}`)
    if (flag('snap')) fs.writeFileSync(path.join(out, 'heap-start.json'), JSON.stringify(await heapStat(c)))
    let stop = false
    const sampler = (async () => {
        let m0 = await metrics(c)
        while (!stop) {
            await sleep(20000); if (stop) break
            try {
                const m = await metrics(c), p = await ev(c, 'soak.sample()', 15000), dt = m.Timestamp - m0.Timestamp
                wr('samples.jsonl', { t: +el().toFixed(2), heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), totMB: +(m.JSHeapTotalSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners, docs: m.Documents, scriptPct: +((m.ScriptDuration - m0.ScriptDuration) / dt * 100).toFixed(1), taskPct: +((m.TaskDuration - m0.TaskDuration) / dt * 100).toFixed(1), layouts: m.LayoutCount - m0.LayoutCount, styles: m.RecalcStyleCount - m0.RecalcStyleCount, ...p })
                m0 = m
            } catch (e) { console.log('sample err', e.message) }
        }
    })()
    let n = 0
    try {
        while (el() < MIN) {
            for (const mk of marks) if (!done.has(mk) && el() >= mk) { done.add(mk); process.stdout.write(`[${el().toFixed(1)}m] bench @${mk} … `); const b = await bench(c, scene, mk + 'm'); benches.push(b); fs.writeFileSync(path.join(out, 'bench.json'), JSON.stringify(benches, null, 1)); console.log(`upd ${b.upd.avg} ren ${b.ren.avg} tot p95 ${b.tot.p95} ms, raf p95 ${b.raf.p95}, heap(gc) ${b.gc.heapMB} MB, img ${b.mem.imgMB} MB`) }
            const o = ROT[n % ROT.length]
            const r = await ev(c, `soak.cycle(${JSON.stringify({ ...o, runSec })})`, (runSec + 180) * 1000)
            const h = await gcHeap(c)
            n++; wr('cycles.jsonl', { n, t: +el().toFixed(2), ...r, gc: h })
            console.log(`[${el().toFixed(1)}m] cycle ${n} ${o.cls}@${o.dg}/${o.df} gt ${r.gt}s kills ${r.kills} lvl ${r.lvl} end ${r.end}${r.err ? ' ERR ' + r.err : ''} | heap(gc) ${h.heapMB} MB nodes ${h.nodes} listeners ${h.listeners}`)
        }
        for (const mk of marks) if (!done.has(mk)) { done.add(mk); const b = await bench(c, scene, mk + 'm'); benches.push(b); console.log(`bench @${mk}: upd ${b.upd.avg} ren ${b.ren.avg} heap(gc) ${b.gc.heapMB}`) }
        if (flag('snap')) fs.writeFileSync(path.join(out, 'heap-end.json'), JSON.stringify(await heapStat(c)))
        stop = true; await sampler
        // 重新整理後：同一個場景
        await open(c, vp)
        const b = await bench(c, scene, 'reload'); benches.push(b)
        console.log(`[reload] upd ${b.upd.avg} ren ${b.ren.avg} tot p95 ${b.tot.p95} ms, raf p95 ${b.raf.p95}, heap(gc) ${b.gc.heapMB} MB`)
        fs.writeFileSync(path.join(out, 'bench.json'), JSON.stringify(benches, null, 1))
    } finally { stop = true; c.close() }
    console.log('done', out); process.exit(0)
} else if (cmd === 'late') { // 單場後期：固定種子、固定 300 隻怪繞圈打，模擬推進到各時間點（遊戲秒），每點量 120 幀的 update／render（地上寶石會一路累積）
    // node tools/perf-soak.mjs late <out.json> [--vp mobile] [--cpu 4] [--q auto|fast] [--scene k1_300] [--at 10,205,400,725]
    const c = await connect(); const vp = arg('vp', 'mobile'), cpu = +arg('cpu', 1), q = arg('q', ''), scene = arg('scene', 'k1_300'), at = arg('at', '10,205,400,725').split(',').map(Number)
    await open(c, vp)
    if (q) { await ev(c, `((window.__game.save.set = window.__game.save.set || {}).q = ${JSON.stringify(q)}, true)`); await sleep(1500) }
    await c.send('Emulation.setCPUThrottlingRate', { rate: cpu })
    await ev(c, `pb.setup(${JSON.stringify(scene)}).then(() => true)`, 120000)
    const res = { at: new Date().toISOString(), vp, cpu, q, scene, dpr: await ev(c, `+(document.getElementById('game').width / document.getElementById('game').clientWidth).toFixed(2)`), pts: [] }
    let tg = 5 // setup 暖身 5 秒
    for (const t of at) {
        const n = Math.max(0, Math.round((t - tg) * 60)); for (let k = 0; k < n; k += 600) await ev(c, `pb.step(${Math.min(600, n - k)})`, 600000); tg = t
        const r = await ev(c, `(() => { const r = pb.time(120), G = window.__game.Gx; return { t: ${t}, upd: r.upd.avg, ren: r.ren.avg, tot: r.tot.avg, p95: r.tot.p95, gems: G.gems.length, items: G.items.length, co: G.corpses.length, fx: G.fx.length, nums: G.nums.length } })()`, 600000)
        res.pts.push(r); console.log(JSON.stringify(r)); tg += 2
    }
    await c.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    fs.writeFileSync(rest[0], JSON.stringify(res, null, 1)); c.close(); process.exit(0)
} else if (cmd === 'open') { // 只開頁進城鎮（之後用 eval 檢查）：node tools/perf-soak.mjs open [mobile|desktop]
    const c = await connect(); await open(c, rest[0] || 'mobile'); console.log('opened'); c.close(); process.exit(0)
} else if (cmd === 'eval') {
    const c = await connect(); console.log(JSON.stringify(await ev(c, rest[0], 120000), null, 1)); c.close(); process.exit(0)
} else console.log('commands: run <outdir> [--min 60 --marks 0,15,30,60 --vp mobile --run 180 --scene k1_300 --snap] | eval "<js>"')
