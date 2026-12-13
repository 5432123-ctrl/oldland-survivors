// 效能基準的頁面端（開發工具，遊戲不會載入）：由 tools/perf-bench.mjs 注入到遊戲頁。
// 場景都是「記憶體裡的演習」：未登入、不開伺服器場次、不掉寶、不結算、不寫存檔；亂數固定種子，前後兩版跑出來的戰鬥一樣。
(() => {
    const g = window.__game
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const R0 = Math.random
    let S = 1
    const seeded = () => { S = (S + 0x6D2B79F5) >>> 0; let t = S; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    let cur = null, snap = null
    // 場景：職業、等級、副本、難度、維持在場上的怪物數量
    const SCENES = {
        town: { town: true },
        k1_300: { cls: 'knight', dg: 0, df: 2, n: 300 },
        m1_300: { cls: 'mage', dg: 0, df: 2, n: 300 },
        k1_500: { cls: 'knight', dg: 0, df: 2, n: 500 },
        crypt_300: { cls: 'archer', dg: 1, df: 2, n: 300 },
        castle_300: { cls: 'kensei', lv: 70, dg: 2, df: 2, n: 300 }, // 第三章王城（測試中；地獄難度：5 種王城怪＋弩手的遠程箭）
        paladin: { cls: 'paladin', lv: 70, dg: 0, df: 2, n: 300 },
        darkknight: { cls: 'darkknight', lv: 70, dg: 0, df: 2, n: 300 },
        archmage: { cls: 'archmage', lv: 70, dg: 0, df: 2, n: 300 },
        warlock: { cls: 'warlock', lv: 70, dg: 0, df: 2, n: 300 },
        cleric: { cls: 'cleric', lv: 70, dg: 0, df: 2, n: 300 },
        sharpshooter: { cls: 'sharpshooter', lv: 70, dg: 0, df: 2, n: 300 },
        bloodarcher: { cls: 'bloodarcher', lv: 70, dg: 0, df: 2, n: 300 },
        kensei: { cls: 'kensei', lv: 70, dg: 0, df: 2, n: 300 },
        asura: { cls: 'asura', lv: 70, dg: 0, df: 2, n: 300 },
        asura_500: { cls: 'asura', lv: 70, dg: 0, df: 2, n: 500 }
    }
    const G = () => g.Gx
    // 每一幀之前：維持怪物數量、玩家不死、不跳升級／寶箱（演習的量測用，不是遊戲規則）
    function pre() {
        const Gx = G(); if (!Gx || !cur || cur.town) return
        const p = Gx.p; p.hp = p.maxHp; p.god = 9; p.xp = 0; Gx.lvlQueue = 0; Gx.spawnAcc = -1e9
        const mobs = Gx.dg.mobs
        for (let i = 0; Gx.enemies.length < cur.n && i < 40; i++) {
            const a = Math.random() * Math.PI * 2, r = 380 + Math.random() * 160
            g.spawnEnemy(mobs[(Math.random() * mobs.length) | 0], { at: [p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * 0.8] })
        }
        // 能量技：滿了就讓遊戲自己放（每 6 秒補滿一次，模擬實戰的高光頻率）
        cur.ut = (cur.ut || 0) + 1 / 60
        if (cur.ut > 6) { cur.ut = 0; Gx.fury = 1; Gx.ovC = Gx.ovNeed; const K = g.ADV_KIT[Gx.cls]; if (K && K.ult && !(Gx.ovT > 0)) K.ult() }
        // 繞圈走：鏡頭移動、撿東西、怪物追著跑
        cur.a = (cur.a || 0) + 0.012
        const j = g.joy; j.on = true; j.ox = 0; j.oy = 0; j.x = Math.cos(cur.a) * 46; j.y = Math.sin(cur.a) * 46
    }
    function step1() { pre(); g.update(1 / 60) }
    async function setup(name) {
        const o = SCENES[name]; if (!o) throw new Error('no scene ' + name)
        cur = { ...o, name }
        S = 12345; Math.random = seeded
        if (o.town) { if (g.gstate !== 'town') g.enterTown(true); await sleep(300); return { state: g.gstate } }
        if (g.gstate !== 'town') { g.enterTown(true); await sleep(200) }
        const C = g.CLASSES[o.cls]
        if (C.base) g.advtStart(o.cls, o.lv || 70); else { g.advtEnd && g.advtEnd(); g.save.cls = o.cls }
        g.start(o.dg, o.df)
        for (let i = 0; i < 400 && g.gstate !== 'play'; i++) await sleep(50)
        if (g.gstate !== 'play') throw new Error('battle did not start: ' + g.gstate)
        g.setState('freeze') // 主迴圈停止更新（照常繪製）：場景只在量測函式裡前進，前後兩版跑出一樣的戰鬥
        const Gx = G()
        for (const k of ['enemies', 'fx', 'shots', 'eshots', 'gems', 'items', 'nums', 'corpses', 'telegraphs']) if (Gx[k]) Gx[k].length = 0
        Gx.p.x = 0; Gx.p.y = 0; S = 12345
        // 帶滿：基本攻擊＋出征的四招技能，全部 Lv10（後期高光場面）
        for (const k of Object.keys(Gx.weapons)) Gx.weapons[k] = 10
        for (const k of (Gx.pool || []).slice(0, 4)) Gx.weapons[k] = 10
        g.calcStats()
        // 暖身 5 秒（讓怪物鋪滿、特效進入穩定狀態），之後才開始量
        g.setState('play'); for (let i = 0; i < 300; i++) step1(); g.setState('freeze')
        snap = { S }
        return { state: g.gstate, cls: Gx.cls, weapons: Gx.weapons, enemies: Gx.enemies.length }
    }
    function reseed() { if (snap) S = snap.S }
    function teardown() { Math.random = R0; cur = null; g.joy.on = false; if (g.gstate === 'play' || g.gstate === 'freeze') { g.enterTown(true) } }
    function stats(a) { const s = a.slice().sort((x, y) => x - y), q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(3); return { avg: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3), p50: q(0.5), p95: q(0.95), max: q(0.999) } }
    // 每幀 CPU 時間：update（遊戲邏輯）與 render（送出繪圖指令）分開量
    const run = (f) => { if (cur && !cur.town) g.setState('play'); try { return f() } finally { if (cur && !cur.town) g.setState('freeze') } }
    function time(n) { reseed(); return run(() => time0(n)) }
    function time0(n) {
        const u = [], r = [], t = []
        for (let i = 0; i < n; i++) {
            const a = performance.now()
            if (cur && cur.town) g.updateTown(1 / 60); else step1()
            const b = performance.now()
            if (cur && cur.town) g.renderTown(); else g.render()
            const c = performance.now(); u.push(b - a); r.push(c - b); t.push(c - a)
        }
        const Gx = G()
        return { upd: stats(u), ren: stats(r), tot: stats(t), enemies: Gx ? Gx.enemies.length : 0, fx: Gx ? Gx.fx.length : 0, nums: Gx && Gx.nums ? Gx.nums.length : 0, shots: Gx ? Gx.shots.length : 0 }
    }
    function step(n) { return run(() => step0(n)) }
    function step0(n) { for (let i = 0; i < n; i++) { if (cur && cur.town) { g.updateTown(1 / 60); g.renderTown() } else { step1(); g.render() } } return true }
    // 每幀畫布呼叫數（包一層計數，量完還原）
    function calls(n) {
        const P = CanvasRenderingContext2D.prototype, cnt = {}, orig = {}, props = {}
        const M = ['drawImage', 'fillText', 'strokeText', 'measureText', 'fill', 'stroke', 'fillRect', 'arc', 'ellipse', 'beginPath', 'save', 'restore', 'createRadialGradient', 'createLinearGradient', 'createPattern', 'setLineDash', 'getImageData', 'putImageData', 'clip', 'setTransform', 'translate', 'rotate', 'scale']
        for (const m of M) { orig[m] = P[m]; P[m] = function () { cnt[m] = (cnt[m] || 0) + 1; return orig[m].apply(this, arguments) } }
        for (const k of ['font', 'filter', 'shadowBlur', 'globalCompositeOperation', 'globalAlpha', 'fillStyle', 'strokeStyle']) {
            const d = Object.getOwnPropertyDescriptor(P, k); props[k] = d
            Object.defineProperty(P, k, { configurable: true, get: d.get, set: function (v) { const key = k === 'filter' ? (v && v !== 'none' ? 'filter(on)' : null) : k === 'shadowBlur' ? (v > 0 ? 'shadowBlur>0' : null) : 'set:' + k; if (key) cnt[key] = (cnt[key] || 0) + 1; d.set.call(this, v) } })
        }
        reseed()
        try { step(n) } finally { for (const m of M) P[m] = orig[m]; for (const k in props) Object.defineProperty(P, k, props[k]) }
        const out = {}; for (const k of Object.keys(cnt).sort()) out[k] = +(cnt[k] / n).toFixed(1); return out
    }
    // 每幀畫素覆蓋量（GPU 填充成本的代理指標）：主畫布上每個繪圖指令蓋到的裝置像素總和 ÷ 畫面像素。
    // 圖片與矩形用實際的目的範圍（含變換、裁到畫面內）；路徑填色用圓／橢圓面積或外框的一半估計。大面積（> 4% 畫面）的指令記下呼叫的函式
    function cover(n) {
        const cv = document.getElementById('game'), main = cv.getContext('2d'), P = CanvasRenderingContext2D.prototype, orig = {}, W = cv.width, H = cv.height, S = W * H
        let tot = 0, add = 0; const by = {}, path = { a: 0, x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9, circ: true }
        const clipA = (c, x, y, w, h) => { const m = c.getTransform(); let a = 1e9, b = 1e9, e = -1e9, f = -1e9; for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) { const X = m.a * px + m.c * py + m.e, Y = m.b * px + m.d * py + m.f; a = Math.min(a, X); b = Math.min(b, Y); e = Math.max(e, X); f = Math.max(f, Y) } const full = (e - a) * (f - b) || 1, cw = Math.max(0, Math.min(W, e) - Math.max(0, a)) * Math.max(0, Math.min(H, f) - Math.max(0, b)); return [cw, cw / full] }
        const rec = (c, px) => { if (c !== main || px <= 0) return; tot += px; if (c.globalCompositeOperation === 'lighter') add += px; if (px > S * 0.04) { const s = (new Error().stack || '').split('\n')[4] || ''; const k = (/at (\S+)/.exec(s) || [])[1] + ':' + ((/:(\d+):\d+\)?$/.exec(s) || [])[1] || ''); by[k] = (by[k] || 0) + px } }
        const wrap = (m, f) => { orig[m] = P[m]; P[m] = function () { try { f(this, arguments) } catch (_) { } return orig[m].apply(this, arguments) } }
        wrap('drawImage', (c, a) => { if (c !== main) return; const [x, y, w, h] = a.length >= 9 ? [a[5], a[6], a[7], a[8]] : a.length >= 5 ? [a[1], a[2], a[3], a[4]] : [a[1], a[2], a[0].width, a[0].height]; rec(c, clipA(c, x, y, w, h)[0]) })
        wrap('fillRect', (c, a) => { if (c === main) rec(c, clipA(c, a[0], a[1], a[2], a[3])[0]) })
        wrap('beginPath', () => { path.a = 0; path.x0 = path.y0 = 1e9; path.x1 = path.y1 = -1e9; path.circ = true })
        const pt = (x, y) => { path.x0 = Math.min(path.x0, x); path.y0 = Math.min(path.y0, y); path.x1 = Math.max(path.x1, x); path.y1 = Math.max(path.y1, y) }
        wrap('arc', (c, a) => { path.a += Math.PI * a[2] * a[2]; pt(a[0] - a[2], a[1] - a[2]); pt(a[0] + a[2], a[1] + a[2]) })
        wrap('ellipse', (c, a) => { path.a += Math.PI * a[2] * a[3]; pt(a[0] - a[2], a[1] - a[3]); pt(a[0] + a[2], a[1] + a[3]) })
        wrap('rect', (c, a) => { path.a += a[2] * a[3]; pt(a[0], a[1]); pt(a[0] + a[2], a[1] + a[3]) })
        wrap('moveTo', (c, a) => { path.circ = false; pt(a[0], a[1]) }); wrap('lineTo', (c, a) => { path.circ = false; pt(a[0], a[1]) })
        wrap('fill', (c) => { if (c !== main || path.x1 < path.x0) return; const [cw, k] = clipA(c, path.x0, path.y0, path.x1 - path.x0, path.y1 - path.y0); const m = c.getTransform(), det = Math.abs(m.a * m.d - m.b * m.c); rec(c, path.circ && path.a ? Math.min(cw, path.a * det * k) : cw * 0.5) })
        reseed()
        try { step(n) } finally { for (const m in orig) P[m] = orig[m] }
        const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, +(v / S / n).toFixed(2)])
        return { screens: +(tot / S / n).toFixed(2), lighter: +(add / S / n).toFixed(2), big: top }
    }
    // 只算遊戲 JS 的繪製時間：主畫布的繪圖指令換成空函式（不送出、不光柵化），量 render() 本身的邏輯與配置成本
    function jsTime(n) {
        const c = document.getElementById('game').getContext('2d'), M = ['drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'fillText', 'strokeText', 'putImageData']
        for (const m of M) c[m] = () => { }
        try { return time(n) } finally { for (const m of M) delete c[m] }
    }
    // 記憶體：JS heap、解碼後的圖片（已載入的圖頁）、畫布
    function mem() {
        const pm = performance.memory || {}, IMG = g.IMG || {}, PG = g.PG || {}
        let ipx = 0, pgN = 0; const seen = new Set()
        const add = (im) => { if (!im || seen.has(im)) return; seen.add(im); ipx += (im.naturalWidth || im.width || 0) * (im.naturalHeight || im.height || 0) }
        for (const k in IMG) add(IMG[k])
        for (const k in PG) for (const im of PG[k] || []) { add(im); pgN++ }
        return { heapMB: +((pm.usedJSHeapSize || 0) / 1048576).toFixed(1), imgMB: +(ipx * 4 / 1048576).toFixed(1), pages: pgN, canvas: window.__pbCanvases ? window.__pbCanvases() : null }
    }
    // 真實主迴圈：讓遊戲自己的 requestAnimationFrame 跑 ms 毫秒，記錄幀間隔
    function raf(ms) {
        reseed(); if (cur && !cur.town) g.setState('play')
        return new Promise((res) => {
            const d = []; let last = 0, t0 = 0
            const tick = (now) => { if (!t0) t0 = now; if (last) d.push(now - last); last = now; if (cur && !cur.town) pre(); if (now - t0 < ms) requestAnimationFrame(tick); else { if (cur && !cur.town) g.setState('freeze'); res({ frames: d.length, ...stats(d), over20: d.filter((x) => x > 20).length, over33: d.filter((x) => x > 33.4).length }) } }
            requestAnimationFrame(tick)
        })
    }
    window.pb = { list: () => Object.keys(SCENES), setup, time, jsTime, step, calls, cover, mem, raf, reseed, teardown, SCENES }
})()
