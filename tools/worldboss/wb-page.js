// 世界 BOSS 可行性量測（頁面端，需要先注入 tools/perf-bench-page.js）：N 位玩家同場，畫出角色＋名牌＋血條＋技能特效；量收封包的驗章與解析成本
(() => {
    const g = window.__game, pb = window.pb, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const R = g.RAID, orig = {}
    const CLS = Object.keys(g.CLASSES).filter((k) => g.CLASSES[k].base) // 二轉
    let mates = [], N = 0, CAP = null
    const sent = [] // 錄下 ofxTake 收到的特效清單（封包大小用）
    const ot = g.ofxTake
    function hook(on) {
        if (on) {
            for (const k of ['list', 'tick', 'move', 'ground', 'top', 'hit', 'clock', 'under']) orig[k] = R[k]
            R.list = (dl) => { if (!CAP) { for (const m of mates) dl.push(m); return } const P = g.Gx.p; const a = mates.slice().sort((x, y) => (Math.abs(x.x - P.x) + Math.abs(x.y - P.y)) - (Math.abs(y.x - P.x) + Math.abs(y.y - P.y))); for (let i = 0; i < Math.min(CAP.draw, a.length); i++) { a[i].name = i < CAP.names ? a[i].nm0 : ''; dl.push(a[i]) } }
            R.tick = (dt) => { const P = g.Gx.p; for (const m of mates) { m.cx = P.x; m.cy = P.y; m.at += dt; m.a += dt * 0.15; m.x = m.cx + Math.cos(m.a) * m.r; m.y = m.cy + Math.sin(m.a) * m.r * 0.7; m.moving = true; m.dir = ((Math.round(((m.a + Math.PI / 2) / (Math.PI * 2)) * 8) % 8) + 8) % 8 } }
            R.move = () => { }; R.ground = () => { }; R.top = () => { }; R.hit = () => { }; R.clock = () => '0:00'; R.under = () => { }
            g.Gx.raid = true
        } else { for (const k in orig) R[k] = orig[k]; if (g.Gx) g.Gx.raid = false }
    }
    function mk(n) {
        const p = g.Gx.p; mates = []
        for (let i = 0; i < n; i++) {
            const a = (i / Math.max(1, n)) * Math.PI * 2, r = 90 + (i * 37) % 170
            mates.push({ k: 7, s: i + 1, name: '勇者' + (1000 + i), nm0: '勇者' + (1000 + i), cls: CLS[i % CLS.length], skin: '', x: p.x, y: p.y, cx: p.x, cy: p.y, r, a, dir: 4, moving: true, atk: i % 3 === 0, down: false, hp: 80, lvl: 70, at: Math.random() * 3, dt: 0 })
        }
    }
    async function setupN(n, mode, mpFx, cap) {
        CAP = cap || null
        hook(false)
        const name = 'wb_' + n + '_' + mode
        pb.SCENES[name] = { cls: 'knight', dg: 0, df: 2, n: 60, mp: mpFx ? Math.max(0, n - 1) : 0, ofx: mode }
        const r = await pb.setup(name)
        if (!pb.SCENES[name].mp) g.setPut('ofx', mode)
        mk(n - 1); hook(true)
        // 暖身：讓角色圖頁、特效圖頁載完
        for (let k = 0; k < 4; k++) { pb.step(60); await sleep(800) }
        return { ...r, mates: mates.length, cls: CLS }
    }
    function timeN(frames) { const t = pb.time(frames); return t }
    // ── 收封包：和 src/raid.js 一樣的 HMAC（同步 SHA-256）＋ JSON 解析
    let MAC = null
    async function macLib() {
        if (MAC) return MAC
        const src = await (await fetch('src/raid.js?wb=' + Date.now())).text()
        const a = src.indexOf('const SHA_K'), b = src.indexOf('const topicOf')
        MAC = new Function('tenc', 'tdec', src.slice(a, b) + '; return { mac, macKey }')(new TextEncoder(), new TextDecoder())
        return MAC
    }
    function packet(i, q, cast) { // 和 raid.js pubMe() 相同的欄位
        return JSON.stringify([i, 812 + i, -233 - i, 3, 3, 87, 70, 1234567 + q * 311, { k1: 402311, k2: 99812, k3: 51234, u: 8812 }, 7, '', cast, 223411, q, 'a8f3c2d1e9b7'])
    }
    function sizes() {
        const L = sent.map((x) => x.length).sort((a, b) => a - b)
        const q = (p) => L[Math.min(L.length - 1, Math.floor(p * L.length))]
        return { n: L.length, avg: Math.round(L.reduce((a, b) => a + b, 0) / Math.max(1, L.length)), p50: q(0.5), p95: q(0.95), max: L[L.length - 1] }
    }
    function capture(on) {
        if (on) { sent.length = 0; g.ofxTake = function (s, list) { if (sent.length < 5000) sent.push(packet(s, sent.length, list.map(([k, o]) => [k, o]))); return ot.apply(this, arguments) } }
        else g.ofxTake = ot
    }
    function stateJson(n) { // 主控端戰況：現行格式的固定部分＋每位玩家一筆 S.pl（團本實測 4 人平均約 1.1 KB）
        const pl = {}; for (let i = 0; i < n; i++) pl[i] = { on: 1, dn: 0, rv: 0, dc: 123456 + i, ac: { k1: 1, k2: 2 }, dd: 0, mp: 1.5, dt: 0, ra: -9 }
        return JSON.stringify({ ep: 1, h: 0, q: 1234, t: 123.45, Tb: 13, T0: 40, z0: 0, pz: 0, sf: 0, s0: 0, ph: 2, ok: 0, gt: 0, mc: [1, 2, 0, 0], mf: [0, 0, 0, 0], hp: 2512345, mx: 9999999, x: 12.5, y: -150, d: 3, sc: 1.45, R: 640, en: 0, arm: 0, vu: 0, a: { k: 'atk', t: 0.5, dur: 1.2 }, an: 1, ak: 2, ap: 0.4, tg: 3, cd: { atk: 2.1, mech: 5.5, tgt: 0, add: 22, bomb: 3, ok: 0 }, mi: 4, m: null, ad: [{ i: 1, x: 100, y: 50, hp: 900 }, { i: 2, x: -100, y: 50, hp: 900 }], ai: 3, pl, ev: [[101, 120.5, 'tg', 0, 100, 50, 120, 1.2, 70, 0], [102, 121.1, 'hit', 3, 1]], ei: 103, res: null, why: '', wp: 0, dn: 2, ot: 0, okT: 0 })
    }
    async function recv(n, secs) { // n 位玩家各每秒 8 則 p ＋ 主控端每秒 8 則 s：處理 secs 秒份量的 CPU 時間
        const { mac, macKey } = await macLib(), K = macKey('room-key-abc'), tenc = new TextEncoder(), tdec = new TextDecoder()
        const pool = sent.length ? sent : [packet(1, 1, [])]
        const msgs = [], st = stateJson(n)
        for (let i = 0; i < Math.round(8 * (n - 1) * secs); i++) { const b = pool[i % pool.length]; msgs.push(tenc.encode(mac(K, 'p|' + b) + b)) }
        const smsg = tenc.encode(mac(K, 's|' + st) + st), nS = Math.round(8 * secs)
        let best = 1e9, bestS = 1e9, ok = 0
        for (let rep = 0; rep < 3; rep++) { const t0 = performance.now()
        for (const m of msgs) { const str = tdec.decode(m), body = str.slice(16); if (str.slice(0, 16) === mac(K, 'p|' + body)) { JSON.parse(body); ok++ } }
        const t1 = performance.now()
        for (let i = 0; i < nS; i++) { const str = tdec.decode(smsg), body = str.slice(16); if (str.slice(0, 16) === mac(K, 's|' + body)) { JSON.parse(body); ok++ } }
        const t2 = performance.now(); best = Math.min(best, t1 - t0); bestS = Math.min(bestS, t2 - t1) }
        return { n, msgsPerSec: Math.round(msgs.length / secs + nS / secs), pMsPerSec: +(best / secs).toFixed(2), sMsPerSec: +(bestS / secs).toFixed(2), sBytes: smsg.length, ok }
    }
    function done() { hook(false); capture(false); pb.teardown() }
    window.wb = { setupN, timeN, recv, sizes, capture, done, mem: () => pb.mem(), hook }
    return true
})()
