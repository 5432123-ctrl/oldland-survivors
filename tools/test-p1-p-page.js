// 效能模式測試的頁面端（開發工具，遊戲不會載入）：由 tools/test-p1-p-perf.mjs 注入。未登入、記憶體裡的演習，不連任何服務。
(() => {
    const g = window.__game, QL = g.QL, R0 = Math.random, P0 = performance.now.bind(performance)
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    let S = 1, VT = 0
    const seeded = () => { S = (S + 0x6D2B79F5) >>> 0; let t = S; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    // 固定亂數與時鐘裡執行一段同步程式：主迴圈、計時器都插不進來，同樣的輸入一定得到同樣的結果
    // 音效的音高（看真實的播放時間決定要不要播）與畫面震動、粒子用另一串亂數：它們不影響勝負，也不該打亂戰鬥那一串
    let S2 = 99; const loose = () => { S2 = (Math.imul(S2, 1103515245) + 12345) >>> 0; return S2 / 4294967296 }
    const battleRnd = () => (/at sfx /.test(new Error().stack.split('\n').slice(2, 5).join()) ? loose() : seeded())
    const paint = () => { const r = Math.random; Math.random = loose; try { g.render() } finally { Math.random = r } }
    const sealed = (f) => { const r = Math.random, n = performance.now; Math.random = battleRnd; performance.now = () => VT; try { return f() } finally { Math.random = r; performance.now = n } }
    const mode = (q) => { g.setPut('q', q); if (QL.mode !== q) g.qlReset() }
    const MODES = ['high', 'mid', 'fast']
    // 開一場：副本 dg、難度 df、職業 cls；boss 1 小王／2 終局王；gt 從幾秒開始
    async function open({ dg = 0, df = 2, cls = 'knight', boss = 2, gt = 200, seed = 7 }) {
        if (g.gstate !== 'town') { g.enterTown(true); await sleep(150) }
        const C = g.CLASSES[cls]; if (C.base) g.advtStart(cls, 70); else { g.advtEnd && g.advtEnd(); g.save.cls = cls }
        for (const d of g.DUNGEONS) for (let k = 0; k < 3; k++) { const id = k ? d.id + '@' + k : d.id; (g.save.dg[id] = g.save.dg[id] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 7; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + k) } // 沒解鎖的副本會被改成第一章
        const old = g.Gx; Math.random = () => 0.5; g.start(dg, df)
        for (let i = 0; i < 1200 && (g.Gx === old || g.gstate !== 'play'); i++) await sleep(25)
        Math.random = R0; if (g.gstate !== 'play') throw new Error('開場失敗 ' + g.gstate); if (g.Gx.dg.id !== g.DUNGEONS[dg].id) throw new Error('進錯副本 ' + g.Gx.dg.id)
        g.setState('freeze'); const G = g.Gx
        for (const k of ['enemies', 'fx', 'shots', 'eshots', 'gems', 'items', 'nums', 'corpses', 'telegraphs', 'pending']) G[k].length = 0
        S = seed; VT = 1e6; G.p.x = G.p.y = 0; G.p.god = 0; G.p.inv = 0; G.t = gt
        for (const k of Object.keys(G.weapons)) G.weapons[k] = 3
        for (const k of (G.pool || []).slice(0, 3)) G.weapons[k] = 3
        G.evIdx = G.dg.events.length // 時間軸的王與菁英波不出場：場上只有指定的那隻王
        g.calcStats(); if (boss) sealed(() => { g.spawnBoss(boss); const e = G.boss; e.x = e.hx = 260; e.y = e.hy = 40 })
        return G
    }
    const h = (a, x) => Math.imul(a ^ (Math.round(x * 1000) | 0), 16777619) >>> 0
    function digest(G) { // 會影響勝負的全部狀態
        const p = G.p; let v = 2166136261
        for (const x of [G.t, G.kills, G.gold, p.x, p.y, p.hp, p.xp, p.lvl, p.dashT, p.dashCd, p.inv, G.ovC || 0, G.fury || 0, G.enemies.length, G.fx.length, G.pending.length, S]) v = h(v, x)
        for (const e of G.enemies) { v = h(v, e.x); v = h(v, e.y); v = h(v, e.hp); v = h(v, e.stT || 0) }
        for (const t of G.telegraphs) { v = h(v, t.x); v = h(v, t.y); v = h(v, t.R); v = h(v, t.t); v = h(v, t.life) }
        for (const k of ['shots', 'eshots', 'gems', 'items']) for (const o of G[k]) { v = h(v, o.x); v = h(v, o.y) }
        return v
    }
    const DR = { n: 0, slam: 0 }
    // 照劇本走：繞圈、每 3.1 秒翻滾一次；生命每一步補滿，只累計受到的傷害與次數（看的是判定，不是輸贏）
    function sim({ sec = 20, hz = 60, split = true, draw = null, watch = null, each = null, walk = 1 }) {
        const G = g.Gx, p = G.p, j = g.joy, dt = 1 / hz, N = Math.round(sec * hz), out = { dg: [], dmg: 0, hits: 0, slam: 0, rolls: 0, k0: G.kills, ms: 0 }, smax = g.SUB.max
        let dashAt = 1.3, hp0 = G.boss ? G.boss.hp : 0, el = 0, last = 0
        const D0 = G.stat ? G.stat.slamN | 0 : 0; if (!split) g.SUB.max = 1
        sealed(() => {
            try {
                for (let i = 0; i < N; i++) {
                    el += dt; VT += dt * 1000; p.hp = p.maxHp; p.dead = 0; G.lvlQueue = 0; G.endT = 0
                    const a = el * 0.9; j.on = !!walk; j.ox = j.oy = 0; j.x = Math.cos(a) * 46; j.y = Math.sin(a) * 46
                    if (el >= dashAt) { dashAt += 3.1; p.dashCd = 0; g.dash(); out.rolls++ }
                    g.setState('play'); if (watch) watch(true)
                    g.battleStep(dt)
                    if (watch) watch(false); g.setState('freeze')
                    if (p.hp < p.maxHp - 0.001) { out.dmg += p.maxHp - p.hp; out.hits++ }
                    if (draw) paint()
                    if (each) each(G, el)
                    if (el - last >= 1) { last = el; out.dg.push(digest(G)) }
                }
            } finally { g.SUB.max = smax; j.on = false }
        })
        out.kills = G.kills - out.k0; out.slam = (G.stat ? G.stat.slamN | 0 : 0) - D0; out.boss = G.boss ? hp0 - G.boss.hp : 0; out.end = digest(G)
        return out
    }
    // 戰鬥更新期間有沒有人讀 QL（效能模式）：把三個欄位換成會記帳的 getter
    function trap() {
        const v = { lvl: QL.lvl, mid: QL.mid, lite: QL.lite }, hit = {}; let on = false
        for (const k of Object.keys(v)) Object.defineProperty(QL, k, { configurable: true, enumerable: true, get() { if (on) { const s = (new Error().stack || '').split('\n')[2] || ''; hit[k + (/at (\S+)/.exec(s) || [])[1]] = 1 } return v[k] }, set(x) { v[k] = x } })
        return { watch: (x) => { on = x }, off() { for (const k in v) Object.defineProperty(QL, k, { configurable: true, enumerable: true, writable: true, value: v[k] }); return Object.keys(hit) } }
    }
    // ── 預警的繪圖內容：同一瞬間，把「有這個預警」和「沒有這個預警」各畫一次，多出來的繪圖指令就是它（座標換回遊戲世界，和解析度無關）──
    const cv = document.getElementById('game'), ctx = cv.getContext('2d')
    const PATH = ['moveTo', 'lineTo', 'arc', 'rect', 'ellipse', 'quadraticCurveTo', 'closePath'], INK = ['fill', 'stroke', 'fillRect', 'strokeRect', 'drawImage']
    const sty = (s) => (typeof s === 'string' ? s : Object.prototype.toString.call(s))
    function record(f) {
        const L = [], r = (x) => (typeof x === 'number' ? Math.round(x * 10) / 10 : x); let path = []
        const rel = () => { const m = ctx.getTransform(), k = 1 / g.DPR; return [r(m.a * k), r(m.b * k), r(m.c * k), r(m.d * k), '@' + r(m.e * k), r(m.f * k) + '@'].join() }
        for (const m of PATH) ctx[m] = function (...a) { path.push(m + a.map(r).join()); return CanvasRenderingContext2D.prototype[m].apply(ctx, a) }
        ctx.beginPath = function () { path = []; return CanvasRenderingContext2D.prototype.beginPath.call(ctx) }
        for (const m of INK) ctx[m] = function (...a) {
            const st = m === 'stroke' || m === 'strokeRect'
            if (m === 'drawImage') L.push(['drawImage', String((a[0].src || 'cv').split('/').pop()).slice(0, 24), a.slice(1).map(r).join(), rel(), r(ctx.globalAlpha)].join('|'))
            else L.push([m, m === 'fill' || m === 'stroke' ? path.join(' ') : a.map(r).join(), rel(), sty(st ? ctx.strokeStyle : ctx.fillStyle), st ? ctx.lineWidth : '', r(ctx.globalAlpha), ctx.globalCompositeOperation].join('|'))
            return CanvasRenderingContext2D.prototype[m].apply(ctx, a)
        }
        try { f() } finally { for (const m of [...PATH, ...INK, 'beginPath']) delete ctx[m] }
        return L
    }
    const minus = (a, b) => { const m = new Map(); for (const x of b) m.set(x, (m.get(x) || 0) + 1); return a.filter((x) => { const n = m.get(x) || 0; if (n) { m.set(x, n - 1); return false } return true }) }
    // 跨模式比對：指令、形狀、大小、顏色、線寬、透明度都要相同；位置容許 1 個畫面像素（各解析度把鏡頭對齊到自己的像素格）
    const near = (a, b) => { const cut = (x) => { const m = /@(-?[\d.]+),(-?[\d.]+)@/.exec(x); return [x.replace(m[0], ''), +m[1], +m[2]] }, B = b.map(cut); return a.filter((x) => { const [k, e, f] = cut(x), i = B.findIndex((q) => q && q[0] === k && Math.abs(q[1] - e) <= 1.01 && Math.abs(q[2] - f) <= 1.01); if (i < 0) return true; B[i] = null; return false }) }
    function frameOf() { const sh = g.Gx.shake; g.Gx.shake = 0; sealed(paint); g.Gx.shake = sh }
    // 一個物件 t（預警或特效）在三種模式畫了什麼。list：它所在的陣列
    function inkOf(t, list) {
        const out = {}, q0 = g.setOf().q, tg = g.Gx.telegraphs, far = { x: 9e6, y: 9e6, R: 10, t: 0, life: 9, c: 0 }
        tg.push(far) // 遠方的替身：拿掉 t 之後場上仍然有預警，地面特效讓開（變淡）的程度不變
        for (const m of MODES) { // 換檔後先空畫一張（圖頁、快取的圖就緒），再記錄
            mode(m); frameOf(); const A = record(frameOf), i = list.indexOf(t); list.splice(i, 1)
            const B = record(frameOf); list.splice(i, 0, t); out[m] = minus(A, B)
        }
        tg.splice(tg.indexOf(far), 1); mode(q0); return out
    }
    // 同一件事用像素看：有／沒有預警兩張圖不同的地方＝看得到的範圍（換算成 CSS 像素的遮罩）
    function maskOf(t, list) {
        const out = {}, q0 = g.setOf().q, w = innerWidth, hh = innerHeight, tmp = document.createElement('canvas'); tmp.width = w; tmp.height = hh; const x = tmp.getContext('2d', { willReadFrequently: true })
        const grab = () => { frameOf(); x.clearRect(0, 0, w, hh); x.imageSmoothingEnabled = true; x.drawImage(cv, 0, 0, w, hh); return x.getImageData(0, 0, w, hh).data }
        for (const m of MODES) { mode(m); const A = grab(), i = list.indexOf(t); list.splice(i, 1); const B = grab(); list.splice(i, 0, t); const M = new Uint8Array(w * hh); let n = 0; for (let k = 0; k < M.length; k++) if (Math.abs(A[k * 4] - B[k * 4]) + Math.abs(A[k * 4 + 1] - B[k * 4 + 1]) + Math.abs(A[k * 4 + 2] - B[k * 4 + 2]) > 18) { M[k] = 1; n++ } out[m] = { M, n } }
        mode(q0)
        // 覆蓋率：a 的每一個預警像素，b 在 2 個像素內也有（斜紋的細線在不同解析度會差一兩個像素，看的是涵蓋的範圍）
        const cov = (a, b) => { let h = 0, u = 0; for (let k = 0; k < a.M.length; k++) if (a.M[k]) { u++; q: for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (b.M[k + dy * w + dx]) { h++; break q } } return u ? h / u : 0 }, two = (m) => +Math.min(cov(out.high, out[m]), cov(out[m], out.high)).toFixed(4)
        return { n: MODES.map((m) => out[m].n), mid: two('mid'), low: two('fast') }
    }
    const sigOf = (t) => [t.k | 0, t.c | 0, t.ig ? 'ig' : '', t.wedge ? 'wedge' : '', t.half ? 'half' : '', t.k3 || ''].join('/')
    const digestInk = (o) => ({ n: MODES.map((m) => o[m].length), miss: near(o.high, o.fast), missMid: near(o.high, o.mid), extra: near(o.fast, o.high) })
    window.P1P = { g, mode, MODES, open, sim, digest, trap, inkOf, maskOf, sigOf, digestInk, record, frameOf, minus, near, sealed, sleep, seed: (v) => { S = v }, vt: (v) => { VT = v } }
})()
