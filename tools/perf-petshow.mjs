// 別人的寵物（T-PETSHOW）的效能量測：村莊畫面內 N 位玩家，同一頁輪流量「沒帶寵物／都帶寵物／都帶寵物＋流暢」的每幀繪製時間。
//   node tools/perf-petshow.mjs [--port 位移] [--cpu 1|4]　限制：桌機無頭 Chrome，量的是 CPU 送出繪圖指令的時間，不等於手機實機。
import { evaluate } from './cdp.mjs'
import { boot } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, CPU = +opt('cpu', 1)
let kill = () => { }, code = 0
try {
    const { c, kill: k } = await boot({ port: +opt('port', 100), limit: 90000 }); kill = k
    if (CPU > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: CPU })
    const r = await evaluate(c, `(async () => {
        const g = window.__game, X = g.XMAS, S = '\\u0001', out = {}; g.Q.dlg = false; document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        X.X.pets = { own: { xp_deer: 1 }, use: 'xp_deer', def: {}, tok: 'a'.repeat(16) }; const p = g.T.p; p.x = 950; p.y = 760; g.zoom = 0.7
        g.NET.c = null; const K = Object.keys(X.PETS), keys = []
        const put = (n) => { g.NET.others.clear(); keys.length = 0; for (let i = 0; i < n; i++) { const x = 950 + ((i * 97) % 760) - 380, y = 760 + ((i * 53) % 440) - 220, k = K[i % 4], o = { k: 4, id: 't' + i, x, y, tx: x, ty: y, bx: x, by: y, at: i, dir: i & 7, moving: i % 2 === 0, cls: 0, skin: '', name: '測' + i, say: '', sayT: 0, st: 0, seen: 1e15, first: -1e9, pk: 1, dashT: 0 }
            o.ptC = k; o.ptK = o.name + S + k + S + 'a'; X.PV.ok.set(o.ptK, true); keys.push(o.ptK); g.NET.others.set(o.id, o) } }
        const pets = (on) => { let i = 0; for (const o of g.NET.others.values()) { o.ptK = on ? keys[i] : ''; i++; if (!on) o.ptG = null } }
        const nap = (ms) => new Promise((r) => setTimeout(r, ms)), med = (a) => { a.sort((x, y) => x - y); return [a[a.length >> 1], a[Math.floor(a.length * 0.95)]].map((v) => +v.toFixed(3)) }
        put(8); pets(true); g.renderTown(); await nap(1500); let fr = 0
        for (const n of [10, 30, 79]) {
            put(n); g.setPut('q', 'high'); g.renderTown(); await nap(300)
            const T = { none: [], pets: [], fast: [], fastnone: [] }, D = {}
            for (let r = 0; r < 8; r++) { for (const m of ['none', 'pets', 'fast', 'fastnone']) {
                g.setPut('q', m.startsWith('fast') ? 'fast' : 'high'); pets(m === 'pets' || m === 'fast')
                for (let i = 0; i < 25; i++) { fr++; for (const o of g.NET.others.values()) if (o.moving) { o.x = o.bx + Math.sin(fr / 9 + o.at) * 40; o.y = o.by + Math.cos(fr / 9 + o.at) * 20 }
                    const a = performance.now(); g.renderTown(); const b = performance.now(); if (i > 4) T[m].push(b - a) }
                D[m] = X.PV.draws } await nap(20) }
            out[n] = { 看得到別人的寵物隻數: D.pets, 流暢時隻數: D.fast, 沒寵物: med(T.none), 都帶寵物: med(T.pets), 流暢_都帶寵物: med(T.fast), 流暢_沒寵物: med(T.fastnone) }
        }
        out.圖 = [X.X.petIm.width, X.X.petIm.height, (X.X.petIm.width * X.X.petIm.height * 4 / 1048576).toFixed(2) + ' MB']; return out })()`)
    console.log(`CPU ${CPU}×（每幀毫秒：[中位數, p95]）`); for (const n in r) console.log(n, JSON.stringify(r[n]))
} catch (e) { console.error(e); code = 1 } finally { kill() }
process.exit(code)
