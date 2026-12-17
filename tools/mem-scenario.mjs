// iOS「重複發生問題」調查：長時間遊玩的「解碼後圖片＋畫布」記憶體情境量測（開發工具，遊戲不會載入）。
// 用 tools/perf-bench.mjs up 開好的無頭 Chrome（正式 Supabase／MQTT 網域導向 127.0.0.1，不會碰正式服）。
// 情境：城鎮（含 N 位不同職業的假玩家）→ 出征 A → 回城 → 出征 B → 回城 → 出征 C …；每一步記錄
//   ① 素材記憶體（IMG／PG／頁面上的 <img>，寬×高×4）② 畫布（所有活著的 canvas，寬×高×4）③ 每組圖頁明細；
//   另外在「新副本素材載完、還沒釋放舊素材」的瞬間記一次（出征換副本時的尖峰）。
//
//   node tools/perf-bench.mjs up
//   node tools/mem-scenario.mjs <輸出.json> [--root <遊戲資料夾的網址前綴，預設 /index.html>] [--others 13] [--route 1,2,0,1,2] [--vp mobile]
//   node tools/perf-bench.mjs down
// 限制：桌機無頭 Chrome；記的是「圖片解碼後應占的大小」（WebKit 在 iOS 上會在網頁程序、GPU 程序各留一份已畫過的圖，實際可能更多）；
//   未登入：城鎮其他玩家是直接塞進 NET.others 的假玩家（只為了讓遊戲照常下載與繪製他們的職業圖）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CDP_PORT = 9334, WEB_PORT = +(process.env.PB_PORT || 5299)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }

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
    const send = (method, params = {}, ms = 120000) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (wait.has(i)) { wait.delete(i); j(new Error('timeout ' + method)) } }, ms) })
    return { send, on: (m, f) => { if (!on.has(m)) on.set(m, []); on.get(m).push(f) }, off: (m) => on.delete(m), close: () => ws.close() }
}
async function ev(c, expr, ms = 120000) {
    const r = await c.send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true }, ms)
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text)
    return r.result.value
}

// 頁面端：記憶體快照、假玩家、出征（換副本時在釋放前量尖峰）
const PAGE = `(() => {
  const g = window.__game, S = window.__soak
  const mb = (n) => +(n * 4 / 1048576).toFixed(1)
  function mem(label) {
    const seen = new Set(), grp = {}; let px = 0
    const add = (im, k) => { if (!im || seen.has(im)) return; seen.add(im); const n = (im.naturalWidth || im.width || 0) * (im.naturalHeight || im.height || 0); if (!n || n <= 1) return; px += n; grp[k] = (grp[k] || 0) + n }
    for (const k in g.PG) for (const im of g.PG[k] || []) add(im, k)
    for (const k in g.IMG) add(g.IMG[k], 'img')
    for (const im of document.images) add(im, 'dom')
    let cpx = 0, cn = 0; for (const w of S.cv) { const c = w.deref(); if (!c) { S.cv.delete(w); continue } if (c.width && c.height) { cn++; cpx += c.width * c.height } }
    const main = document.getElementById('game'), mpx = main ? main.width * main.height : 0
    const groups = Object.fromEntries(Object.entries(grp).map(([k, v]) => [k, mb(v)]).sort((a, b) => b[1] - a[1]))
    return { label, state: g.state, imgMB: mb(px), cvMB: mb(cpx), cvN: cn, mainMB: mb(mpx), totMB: +(mb(px) + mb(cpx)).toFixed(1), others: g.NET.others.size, groups }
  }
  function fakeOthers(n) {
    const p = g.T && g.T.p; if (!p) return 0
    for (let i = 0; i < n; i++) {
      const id = 'zz' + i, cls = i % 13
      const o = { k: 4, id, x: p.x + Math.cos(i) * 120, y: p.y + Math.sin(i) * 90, at: 0, say: '', sayT: 0, pk: 1, first: performance.now(), tx: p.x + Math.cos(i) * 120, ty: p.y + Math.sin(i) * 90, dir: i & 7, moving: false, st: 0, rd: false, kid: '', t: 0, jl: 50, vw: 0, rid: '', cls, sv: false, dg: 0, df: 0, top: 0, skin: '', tf: '', seen: performance.now(), name: 'T' + i }
      g.NET.others.set(id, o)
    }
    return g.NET.others.size
  }
  function keepOthers() { for (const o of g.NET.others.values()) o.seen = performance.now() }
  async function settle(ms) { const t = Date.now() + ms; while (Date.now() < t) { keepOthers(); await new Promise((r) => setTimeout(r, 250)) } }
  const SETS = (dg) => (g.DUNGEONS[dg] && g.DUNGEONS[dg].set) || ''
  async function sortie(dg, runMs) {
    const out = {}
    g.save.cls = 'knight'
    // 1) 和 startGame 相同的順序：先把這個副本的素材載完（舊副本、其他玩家的職業圖都還在）→ 尖峰
    await (g.loadSet ? g.loadSet(SETS(dg)) : g.need(['set:' + SETS(dg)])) // 新版：loadSet 會先放掉其他副本（舊版沒有匯出 loadSet，用 need＝舊版 startGame 的順序）
    out.peak = mem('peak before release dg' + dg)
    g.start(dg, 0)
    for (let i = 0; i < 200 && g.state !== 'play'; i++) await new Promise((r) => setTimeout(r, 100))
    await new Promise((r) => setTimeout(r, runMs))
    out.play = mem('in battle dg' + dg)
    const G = g.Gx; if (G) G.quit = true
    g.enterTown(true); await settle(4000)
    out.town = mem('back in town after dg' + dg)
    return out
  }
  window.memx = { mem, fakeOthers, settle, sortie }
})()`

const out = path.resolve(process.argv[2] || 'mem-scenario.json')
const nOthers = +arg('others', 13), route = arg('route', '1,2,0,1,2').split(',').map(Number), vp = arg('vp', 'mobile'), root = arg('root', '/index.html')
const V = { desktop: [1280, 720, 1, 0], mobile: [844, 390, 3, 1] }[vp]
const c = await connect()
try {
    await c.send('Emulation.setDeviceMetricsOverride', { width: V[0], height: V[1], deviceScaleFactor: V[2], mobile: !!V[3] })
    await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable'); await c.send('Network.clearBrowserCache')
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fs.readFileSync(path.join(HERE, 'perf-soak-pre.js'), 'utf8') })
    const done = new Promise((r) => c.on('Page.loadEventFired', r))
    await c.send('Page.navigate', { url: `http://127.0.0.1:${WEB_PORT}${root}?mem=${Date.now()}` }); await Promise.race([done, sleep(60000)]); c.off('Page.loadEventFired')
    for (let i = 0; i < 600; i++) { const ok = await ev(c, `!!(window.__game && document.getElementById('loading') && /Enter|進入城鎮/.test(document.getElementById('loading').textContent))`, 10000).catch(() => false); if (ok) break; if (i === 599) throw new Error('game did not load'); await sleep(100) }
    await ev(c, PAGE)
    const steps = []
    const log = (s) => { steps.push(s); console.log(`${s.label.padEnd(34)} img ${String(s.imgMB).padStart(6)} MB  canvas ${String(s.cvMB).padStart(5)} MB (${s.cvN})  total ${s.totMB} MB  others ${s.others}`) }
    log(await ev(c, `memx.mem('login screen')`))
    await ev(c, `(window.__game.enterTown(true), true)`); await sleep(6000)
    log(await ev(c, `memx.mem('town (alone, 6 s)')`))
    await ev(c, `memx.fakeOthers(${nOthers})`); await ev(c, `memx.settle(8000)`)
    log(await ev(c, `memx.mem('town + ${nOthers} other classes')`))
    for (const dg of route) {
        const r = await ev(c, `memx.sortie(${dg}, 5000)`, 300000)
        log(r.peak); log(r.play); log(r.town)
    }
    // 其他玩家都出征去了（還在大廳名單上，但不在城鎮）：40 秒後
    await ev(c, `(() => { for (const o of window.__game.NET.others.values()) o.st = 1; return true })()`); await ev(c, `memx.settle(40000)`, 120000)
    log(await ev(c, `memx.mem('town, others left 40 s ago')`))
    // 討伐委託來回切換三個副本（每次 6 秒）
    for (const dg of [1, 2, 0, 1]) { await ev(c, `(async () => { const g = window.__game, D = g.DUNGEONS[${dg}]; g.save.dgSel = ${dg}; await (g.loadSet ? g.loadSet(D.set) : g.need(['set:' + D.set])); return true })()`, 120000) }
    log(await ev(c, `memx.mem('town, browsed dungeons 1,2,0,1')`))
    fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), vp, nOthers, route, root, steps }, null, 1))
    console.log('saved', out)
} finally { c.close() }
process.exit(0)
