// 跨年活動「奧蘭德・新年的第一道光」（T-NYE，2026-12-31 正式開服當晚；一次性活動）。只有畫面與聲音：不戰鬥、不發獎、不動存檔、沒有碰撞。
//   時程（台灣時間，寫死在這裡；以伺服器時間為準——game.js 的 rsPoll 每 45 秒量一次時差，這裡用同一個值，不為活動多發請求）：
//     23:50 第一次公告 → 23:55 中央村入夜（日夜固定在深夜、雲影與飄雪停下）→ 23:58 第二次公告 → 23:59 六十秒倒數 → 23:59:50 最後十秒大字
//     → 00:00 煙火（120 秒）＋新年公告 → 00:02 煙火結束 → 00:05 天色恢復 → 00:05:30 全部清除（計時器、粒子、畫面元素、音訊節點），之後這支什麼都不做。
//   同步：每個人的畫面都只由「伺服器時間」算出現在演到哪裡（煙火的每一發是固定亂數種子排好的節目表），所以不必廣播、不必同步粒子；
//         中途登入、從副本回村、重新整理，都直接接上現在的進度。
//   哪裡看得到：倒數與公告在村莊、戰鬥、觀戰、結算都看得到（不擋操作、不傳送）；煙火、天色、光影只在中央村畫（離開村莊零成本）。
//   伺服器（supabase/schema.sql 的 @nye）只有兩件事，都不是演出必需的：取消開關（活動開始前問一次；問不到＝照常演出）、GM 在 Beta 開發服的預演時間。
//   預演：Beta 開發服與本機的 GM 在「營運 → 活動 → 跨年煙火」設定預演的「午夜」；同一站在村莊裡的人 15 秒內一起開始。正式站的頁面不讀預演時間。
//   本機：?nye=秒數（幾秒後是午夜）。
// game.js 呼叫 OL_NYE(E) 把需要的東西交過來（和 OL_FIN、OL_XMAS 相同的做法）。
window.OL_NYE = (E) => {
    'use strict'
    const REAL = Date.parse('2027-01-01T00:00:00+08:00') // 一次性：固定的那一刻，不是「每年」或「每天」
    const PRE = 600, NIGHT = 300, SAY2 = 120, CD = 60, BIG = 10, SHOW = 120, BACK = 300, FADE = 25, DONE = BACK + FADE + 5 // 相對午夜的秒數
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname), TESTABLE = !!E.beta || local
    const TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v))
    const SAY = [
        '【跨年活動】冒險者們，2026 年即將結束！今晚午夜，中央村將舉行跨年煙火秀，歡迎大家一同迎接 2027 年！',
        '【跨年活動】距離新的一年只剩下 2 分鐘！請前往中央村水池廣場，一起倒數迎接新年！',
        '【新年快樂】感謝每一位冒險者，在奧蘭德的第一天與我們相遇。願新的一年，每一段冒險都充滿驚喜！'
    ]
    const N = { skew: 0, synced: false, off: false, test: 0, dead: false, timer: 0, asked: 0, askAt: 0, q: null, said: 0, key: 0, tick: -1, hny: false, ui: null, css: null, phase: '', err: 0 }
    const now = () => Date.now() + N.skew
    const base = () => (TESTABLE && N.test ? N.test : N.off ? 0 : REAL)
    const rel = () => { const b = base(); return b ? (now() - b) / 1000 : -1e9 } // 距離午夜的秒數（負的＝還沒到）
    const inGame = () => { const s = E.state; return s === 'town' || s === 'watch' || s === 'over' || E.battle() }
    { // 本機測試
        const q = local ? +new URLSearchParams(location.search).get('nye') : 0
        if (q > 0) N.test = Date.now() + q * 1000
    }
    // 活動已經過了一天以上、又不是可以預演的站：這支完全不啟動（沒有計時器、沒有掛鉤動作）
    if (!TESTABLE && Date.now() > REAL + 86400000) return { dead: true, sync() { }, dn() { }, light() { }, pond() { }, townDraw() { }, clear: () => false, lit: () => 1, poke() { } }

    // ───────────────────────── 節目表：固定種子，每個人算出來的都一樣 ─────────────────────────
    const G = 0, RD = 1, B = 2, P = 3, W = 4
    const COL = ['255,205,96', '255,84,70', '96,170,255', '196,120,255', '255,250,236'], FILL = COL.map((c) => `rgb(${c})`)
    function build() {
        let s = 20270101 >>> 0; const R = () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
        const S = [], pick = (a) => a[(R() * a.length) | 0]
        // t＝爆開的時刻（秒）、x＝左右（-1～1）、h＝高度（0～1）、c／c2＝顏色、z＝大小（0.3～1.4）
        const add = (t, x, h, ty, c, z, c2) => S.push({ t, x, h, ty, c, c2: c2 === undefined ? W : c2, z, fl: 0.85 + z * 0.45 + R() * 0.2, lx: (R() - 0.5) * 0.9, sd: R() * 9, w: R() < 0.34 })
        // 0～15 秒：金色開場（午夜那一瞬間三發同時綻放，之後一發一發慢慢放）
        add(0, 0, 0.9, 'kamuro', G, 1.1); add(0.05, -0.62, 0.6, 'peony', G, 0.75); add(0.1, 0.62, 0.6, 'peony', G, 0.75)
        { const ty = ['willow', 'chrys', 'ring', 'palm', 'peony', 'chrys', 'willow'], xs = [-0.45, 0.4, 0, -0.7, 0.7, -0.2, 0.25]; for (let i = 0; i < 7; i++) add(2 + i * 1.65, xs[i], 0.55 + R() * 0.4, ty[i], G, 0.62 + R() * 0.25) }
        add(13.6, -0.35, 0.8, 'double', G, 0.9, W); add(13.7, 0.35, 0.8, 'double', G, 0.9, W)
        // 15～45 秒：多彩交錯（左、右、中輪流；紅藍紫金白；每五發一組左右對放）
        { const cs = [RD, B, P, G, W], ty = ['peony', 'ring', 'chrys', 'star', 'peony', 'crackle', 'heart', 'ring', 'double']; let t = 15.4, i = 0
            while (t < 44.6) { const c = cs[i % 5], k = ty[i % ty.length], side = i % 3 === 0 ? -1 : i % 3 === 1 ? 1 : 0, x = side * (0.35 + R() * 0.5) + (R() - 0.5) * 0.2, z = 0.45 + R() * 0.3
                if (k === 'heart') add(t, x, 0.6 + R() * 0.3, k, RD, 0.7); else if (k === 'crackle') add(t, x, 0.55 + R() * 0.4, k, W, z); else add(t, x, 0.45 + R() * 0.5, k, c, z, cs[(i + 2) % 5])
                if (i % 5 === 4) add(t + 0.12, -x || 0.5, 0.45 + R() * 0.5, 'peony', cs[(i + 1) % 5], z)
                t += 0.8 + R() * 0.35; i++ } }
        // 45～75 秒：大型煙火與多層爆炸（兩三層不同顏色；中間穿插小的閃光；60 秒三發齊放）
        { const pr = [[G, RD], [B, W], [P, G], [RD, W], [B, P], [G, W]]; let t = 45.6, i = 0
            while (t < 74.4) { const [a, b] = pr[i % pr.length], x = (i % 2 ? 1 : -1) * (0.15 + R() * 0.5)
                add(t, x, 0.7 + R() * 0.25, i % 3 === 2 ? 'triple' : 'double', a, 0.95 + R() * 0.25, b)
                add(t + 0.95 + R() * 0.3, -x * 1.2, 0.4 + R() * 0.3, pick(['crackle', 'ring', 'palm']), pick([W, a, b]), 0.4 + R() * 0.2)
                t += 2.05 + R() * 0.3; i++ }
            add(60, -0.6, 0.8, 'triple', B, 1.05, W); add(60.08, 0, 0.95, 'triple', P, 1.2, G); add(60.16, 0.6, 0.8, 'triple', RD, 1.05, W) }
        // 75～100 秒：節奏逐漸加快（間隔從 0.8 秒縮到 0.22 秒）；地面往上噴的彗星扇
        { const ty = ['peony', 'ring', 'chrys', 'star', 'crackle', 'palm', 'double', 'peony'], cs = [RD, B, P, G, W]; let t = 75.3, gap = 0.8
            while (t < 99.7) { add(t, (R() - 0.5) * 1.8, 0.35 + R() * 0.6, pick(ty), pick(cs), 0.35 + R() * 0.5, pick(cs)); t += gap; gap = Math.max(0.22, gap * 0.955) }
            for (let t2 = 77; t2 < 99; t2 += 4.4) for (let k = -2; k <= 2; k++) add(t2 + Math.abs(k) * 0.07, k * 0.34, 0.5 + (2 - Math.abs(k)) * 0.14, 'comet', k % 2 ? W : G, 0.5) }
        // 100～120 秒：壓軸——大量金色與白色齊射，最後一發最大
        { const ty = ['kamuro', 'willow', 'chrys', 'crackle', 'peony', 'kamuro']; let t = 100.2, i = 0
            while (t < 116.2) { add(t, (R() - 0.5) * 1.9, 0.35 + R() * 0.62, ty[i % ty.length], i % 2 ? W : G, 0.6 + R() * 0.45, i % 2 ? G : W)
                if (i % 11 === 10) for (let k = -1; k <= 1; k++) add(t + 0.06 * (k + 1), k * 0.6, 0.85, 'kamuro', G, 1)
                t += 0.16 + R() * 0.07; i++ }
            for (let k = 0; k < 9; k++) add(116.6 + k * 0.14, (k - 4) * 0.23, 0.55 + R() * 0.4, k % 2 ? 'chrys' : 'kamuro', k % 2 ? W : G, 0.9 + R() * 0.2)
            add(118.9, 0, 0.9, 'kamuro', G, 1.4); add(119.0, -0.5, 0.7, 'crackle', W, 1); add(119.05, 0.5, 0.7, 'crackle', W, 1) }
        for (const q of S) q.tl = q.t - q.fl
        S.sort((a, b) => a.tl - b.tl)
        return S
    }
    let SH = null // 節目表（第一次要用才建立）

    // ───────────────────────── 粒子：固定大小的池子，滿了就蓋掉最舊的 ─────────────────────────
    const F = { cap: 0, n: 0, x: null, y: null, vx: null, vy: null, age: null, life: null, dg: null, gv: null, sz: null, c: null, fl: null, cur: 0, rk: [], last: 0, ts: -1e9, q: 1, slow: 0, lit: [], amb: 0 }
    for (let i = 0; i < 8; i++) F.lit.push({ x: 0, y: 0, c: 0, a: 0, z: 0 }) // 最近爆開的幾發：照亮地面、建築、人物，倒映在水面
    // 每種顏色一張 32×32 的光點（中心偏白、往外淡出）：所有粒子共用，活動結束就放掉
    const SPR = []
    function sprites() { for (const col of COL) { const cv = document.createElement('canvas'); cv.width = cv.height = 32; const g = cv.getContext('2d'), gr = g.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, 'rgba(255,255,255,0.95)'); gr.addColorStop(0.2, `rgba(${col},0.9)`); gr.addColorStop(0.5, `rgba(${col},0.3)`); gr.addColorStop(1, `rgba(${col},0)`); g.fillStyle = gr; g.fillRect(0, 0, 32, 32); SPR.push(cv) } }
    const PX = 950, PY = 592 - 44 // 中央水池上方（水池在 game.js TOWN_OBJ 的 950, 592；換位置時一起改）
    function quality() { const l = E.lvl(); return E.lite() || l >= 2 ? 0.42 : l >= 1 || E.touch() ? 0.68 : 1 } // 畫質「流暢」／精簡特效／手機：減量，但每一發都還在
    function pool() {
        const cap = F.q >= 1 ? 2600 : F.q > 0.5 ? 1500 : 800
        if (F.cap === cap && F.x) return
        F.cap = cap; F.n = 0
        for (const k of ['x', 'y', 'vx', 'vy', 'age', 'life', 'dg', 'gv', 'sz']) F[k] = new Float32Array(cap)
        F.c = new Uint8Array(cap); F.fl = new Uint8Array(cap); F.life.fill(0)
    }
    // fl：1 拖尾、2 閃爍
    function put(x, y, vx, vy, life, c, sz, dg, gv, fl) {
        const i = F.n; F.n = (F.n + 1) % F.cap
        F.x[i] = x; F.y[i] = y; F.vx[i] = vx; F.vy[i] = vy; F.age[i] = 0; F.life[i] = life; F.c[i] = c; F.sz[i] = sz; F.dg[i] = dg; F.gv[i] = gv; F.fl[i] = fl
    }
    const HEART = (a) => [16 * Math.pow(Math.sin(a), 3) / 17, -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 17]
    const STAR = (u) => { const k = u * 10, i = Math.floor(k), f = k - i, r0 = i % 2 ? 0.42 : 1, r1 = i % 2 ? 1 : 0.42, a0 = i * TAU / 10 - Math.PI / 2, a1 = (i + 1) * TAU / 10 - Math.PI / 2; return [(Math.cos(a0) * r0) * (1 - f) + (Math.cos(a1) * r1) * f, (Math.sin(a0) * r0) * (1 - f) + (Math.sin(a1) * r1) * f] }
    function burst(q, x, y, k) {
        const z = q.z, v = 300 * k * (0.55 + z * 0.6), m = (n) => Math.max(6, Math.round(n * F.q * (0.7 + z * 0.4))), rn = Math.random, c = q.c, c2 = q.c2
        const ball = (n, col, sp, life, dg, gv, fl, hollow) => { for (let i = 0; i < n; i++) { const a = rn() * TAU, r = hollow ? 0.9 + rn() * 0.1 : Math.sqrt(rn()) * 0.55 + 0.45; put(x, y, Math.cos(a) * sp * r, Math.sin(a) * sp * r, life * (0.8 + rn() * 0.4), col, 2.6 + z * 1.3, dg, gv, fl) } }
        const shape = (n, col, sp, fn, life) => { const rot = (rn() - 0.5) * 0.5, cr = Math.cos(rot), sr = Math.sin(rot); for (let i = 0; i < n; i++) { const [px, py] = fn(i / n); put(x, y, (px * cr - py * sr) * sp, (px * sr + py * cr) * sp, life, col, 3 + z, 2.3, 34, 0) } }
        switch (q.ty) {
            case 'peony': ball(m(90), c, v, 1.4, 2.4, 60, 0); break
            case 'chrys': ball(m(96), c, v, 1.8, 2.0, 55, 1); break
            case 'ring': { const n = m(56), ti = rn() * Math.PI, sq = 0.55 + rn() * 0.45, ct = Math.cos(ti), st = Math.sin(ti); for (let i = 0; i < n; i++) { const a = i / n * TAU, ex = Math.cos(a) * v, ey = Math.sin(a) * v * sq; put(x, y, ex * ct - ey * st, ex * st + ey * ct, 1.45, c, 3 + z, 2.3, 34, 0) } break }
            case 'double': ball(m(80), c, v, 1.5, 2.3, 55, 0, true); ball(m(44), c2, v * 0.52, 1.25, 2.4, 50, 0); break
            case 'triple': ball(m(80), c, v, 1.65, 2.2, 55, 1, true); ball(m(54), c2, v * 0.66, 1.45, 2.3, 50, 0, true); ball(m(34), W, v * 0.36, 1.15, 2.4, 45, 2); break
            case 'willow': ball(m(80), G, v * 0.8, 2.8, 1.5, 88, 1); break
            case 'kamuro': ball(m(130), G, v * 1.08, 2.6, 1.85, 72, 1); ball(m(30), W, v * 0.5, 1.6, 2.2, 50, 2); break
            case 'palm': { const arms = 7, per = Math.max(3, Math.round(7 * F.q)), a0 = rn() * TAU; for (let i = 0; i < arms; i++) { const a = a0 + i / arms * TAU + (rn() - 0.5) * 0.2; for (let j = 0; j < per; j++) { const sp = v * (0.45 + 0.6 * j / per); put(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 1.6 + rn() * 0.3, j > per - 3 ? W : c, 3 + z, 2.0, 70, 1) } } break }
            case 'star': shape(m(64), c, v * 0.95, STAR, 1.5); break
            case 'heart': shape(m(60), c, v * 0.95, (u) => HEART(u * TAU), 1.6); break
            case 'crackle': ball(m(70), W, v * 0.85, 1.3, 2.3, 45, 2); break
        }
        // 光：這一發照亮的範圍與顏色（挑一個空位，或蓋掉最暗的）
        let L = F.lit[0]; for (const o of F.lit) if (o.a < L.a) L = o
        L.x = x; L.y = y; L.c = q.ty === 'willow' || q.ty === 'kamuro' ? G : q.ty === 'crackle' ? W : c; L.a = Math.min(1, 0.55 + z * 0.4); L.z = z
        snd.boom(z, q.ty === 'crackle' || q.ty === 'triple' || q.ty === 'kamuro')
    }

    // ───────────────────────── 聲音：全部用程式合成（不下載音檔），接在遊戲的音效總音量後面——靜音、音效音量 0 都跟著 ─────────────────────────
    const A = { bus: null, comp: null, noise: null, live: 0, recent: [] }
    const snd = {
        ok() { const au = E.audio(); if (!au.ac || au.ac.state !== 'running' || !au.master || E.quiet() || E.vol() <= 0) return null
            if (!A.bus || A.ac !== au.ac) { A.ac = au.ac; A.comp = au.ac.createDynamicsCompressor(); A.comp.threshold.value = -16; A.comp.knee.value = 10; A.comp.ratio.value = 9; A.comp.attack.value = 0.003; A.comp.release.value = 0.2
                A.bus = au.ac.createGain(); A.bus.gain.value = 0.9; A.bus.connect(A.comp); A.comp.connect(au.master) // 壓縮器：很多發同時爆開也不會爆音
                const len = au.ac.sampleRate * 2, b = au.ac.createBuffer(1, len, au.ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; A.noise = b }
            return au.ac },
        end() { A.live--; try { this.disconnect(); if (this._a) for (const n of this._a) n.disconnect() } catch (_) { } },
        // 一段雜訊：type／freq＝濾波、vol、dur、delay
        nz(ac, type, freq, vol, dur, delay, q) {
            if (A.live >= 26) return
            const t = ac.currentTime + (delay || 0), s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain()
            s.buffer = A.noise; f.type = type; f.frequency.value = freq; if (q) f.Q.value = q
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
            s.connect(f); f.connect(g); g.connect(A.bus); s._a = [f, g]; s.onended = snd.end; A.live++; s.start(t, Math.random() * 1.2, dur + 0.05)
        },
        osc(ac, type, f0, f1, vol, dur, delay) {
            if (A.live >= 26) return
            const t = ac.currentTime + (delay || 0), o = ac.createOscillator(), g = ac.createGain()
            o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur)
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.03, dur * 0.2)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
            o.connect(g); g.connect(A.bus); o._a = [g]; o.onended = snd.end; A.live++; o.start(t); o.stop(t + dur + 0.03)
        },
        // 爆炸：大的低沉、拖得長，還有一聲悶響；小的清脆短促。同一瞬間很多發時，後面的逐漸變小聲
        boom(z, crack) {
            const ac = snd.ok(); if (!ac) return
            const t = ac.currentTime; while (A.recent.length && t - A.recent[0] > 0.45) A.recent.shift()
            if (A.recent.length >= 7) return; A.recent.push(t)
            const k = 1 / (1 + A.recent.length * 0.4), big = clamp((z - 0.3) / 0.9, 0, 1)
            snd.nz(ac, 'lowpass', 2600 - 2100 * big, (0.3 + 0.5 * big) * k, 0.28 + 1.0 * big)
            if (big > 0.45) snd.osc(ac, 'sine', 120 - 40 * big, 42, (0.25 + 0.4 * big) * k, 0.35 + 0.4 * big)
            if (crack) for (let i = 0, n = 5 + ((big * 8) | 0); i < n; i++) snd.nz(ac, 'highpass', 3200 + Math.random() * 2500, 0.07 * k, 0.03 + Math.random() * 0.03, 0.18 + Math.random() * (0.5 + big * 0.5))
        },
        // 升空：有些帶呼嘯聲（頻率往上滑），每一發都有一聲很輕的發射聲
        rise(z, fl, whistle) { const ac = snd.ok(); if (!ac) return; snd.nz(ac, 'lowpass', 500, 0.07, 0.12); if (whistle) snd.osc(ac, 'sine', 620 + Math.random() * 200, 1500 + z * 700 + Math.random() * 300, 0.028, fl * 0.85) },
        // 最後十秒：每秒一下鼓＋一聲提示，最後三秒音高拉高
        tick(n) { const ac = snd.ok(); if (!ac) return; snd.osc(ac, 'sine', 170, 62, 0.4, 0.2); snd.osc(ac, 'triangle', n <= 3 ? 988 : 740, 0, 0.1, 0.16) },
        // 午夜：歡慶的號角和弦＋鈴聲
        cheer() {
            const ac = snd.ok(); if (!ac) return
            const ar = [523.25, 659.25, 783.99, 1046.5, 1318.5]; ar.forEach((f, i) => snd.osc(ac, 'triangle', f, 0, 0.13, 0.5, i * 0.09))
            for (const f of [523.25, 659.25, 783.99, 1046.5]) { snd.osc(ac, 'sawtooth', f, 0, 0.035, 1.6, 0.5); snd.osc(ac, 'triangle', f * 2, 0, 0.05, 1.8, 0.5) }
            for (let i = 0; i < 6; i++) snd.osc(ac, 'sine', [2093, 2637, 3136, 2349, 2794, 3520][i], 0, 0.045, 0.9, 0.55 + i * 0.13)
        },
        free() { try { if (A.bus) A.bus.disconnect(); if (A.comp) A.comp.disconnect() } catch (_) { } A.bus = A.comp = A.noise = A.ac = null; A.recent.length = 0 }
    }

    // ───────────────────────── 天色：23:55 起固定在晴朗的深夜，00:05 交還給原本的日夜循環（兩頭各用 25 秒漸變，不會突然跳） ─────────────────────────
    const nightW = (d) => (d < -NIGHT || d >= BACK + FADE ? 0 : d < -NIGHT + FADE ? (d + NIGHT) / FADE : d < BACK ? 1 : 1 - (d - BACK) / FADE)
    const DEEP = [64, 78, 138]
    function dn(DN) {
        if (N.dead) return
        const w0 = nightW(rel()); if (w0 <= 0) return
        const w = w0 * w0 * (3 - 2 * w0)
        DN.n += (1 - DN.n) * w; for (let i = 0; i < 3; i++) DN.mul[i] = Math.round(DN.mul[i] + (DEEP[i] - DN.mul[i]) * w)
        DN.day = 1 - Math.min(1, DN.n / 0.45) // 雲影、鳥影、蝴蝶跟著淡出：晴朗的夜空
    }
    // 熄燈：最後 10 秒倒數時全村的路燈、窗戶、祭壇與水池反光一起暗下來，煙火結束後再亮回來（減少光害，煙火才清楚）
    const lit = () => { if (N.dead) return 1; const d = rel(); return d < -BIG || d >= SHOW + 8 ? 1 : d < -BIG + 4 ? 1 - (d + BIG) / 4 : d < SHOW + 2 ? 0 : (d - SHOW - 2) / 6 }
    const clear = () => !N.dead && nightW(rel()) > 0.5 // 聖誕活動的飄雪在這段時間停下

    // ───────────────────────── 中央村：煙火（畫在所有人物與建築之上）、照在地面的光、水池的倒影 ─────────────────────────
    function sim(ts, vw, vh) {
        const t = performance.now(), gap = (t - (F.last || t)) / 1000; F.last = t
        const dt = Math.min(0.05, gap)
        if (!SH) SH = build()
        if (!SPR.length) sprites()
        const q = quality() * (F.slow >= 2 ? 0.6 : 1); if (q !== F.q) { F.q = q; pool() } else pool()
        if (gap > 0.6 || ts < F.ts - 0.5 || F.ts < -1e8) { // 剛進村莊、從背景回來、預演重新開始：從現在的進度接上（錯過的不補放）
            F.life.fill(0); F.rk.length = 0; F.cur = 0; while (F.cur < SH.length && SH[F.cur].t < ts - 0.3) F.cur++
            for (const o of F.lit) o.a = 0
        }
        F.ts = ts
        if (gap < 0.2) { F.acc = (F.acc || 0) * 0.95 + gap * 0.05; if (F.acc > 0.045 && ts > 3) { F.slowT = (F.slowT || 0) + gap; if (F.slowT > 2.5 && F.slow < 2) { F.slow++; F.slowT = 0 } } else F.slowT = 0 } // 連續掉到 22 FPS 以下：自動再減量
        // 俯視的村莊沒有天空：水池上空的煙火，在畫面上就是綻放在水池廣場的上方。以水池為中心的一塊範圍，和目前的畫面取交集——
        // 站在水池附近的人，不管站在哪一側、螢幕多小，整場都在畫面裡；離水池很遠的人要走過來才看得到。
        const tall = vh > vw * 1.2, k = clamp(Math.min(vh, vw * 1.25) / 440, 0.65, 1.3), // 直式手機：畫面上方被角色資訊蓋住，煙火往下鋪到水池四周
             Sx = clamp(vw * 0.46, 180, 640), Sy = clamp(vh * 0.55, 170, 460), mg = 46 * k
        const x0 = Math.max(PX - Sx, F.L + mg), x1 = Math.min(PX + Sx, F.L + vw - mg), y0 = Math.max(PY - Sy, F.T + mg + (tall ? vh * 0.1 : 0)), y1 = Math.min(PY + Sy * (tall ? 0.8 : 0.35), F.T + vh - mg * 1.6), box = x1 - x0 > 170 && y1 - y0 > 90
        while (F.cur < SH.length && SH[F.cur].tl <= ts) { const s = SH[F.cur++]; if (ts - s.t < 0.3) { F.rk.push(s); if (ts - s.tl < 0.25) snd.rise(s.z, s.fl, s.w) } }
        const c = E.ctx
        c.save(); c.globalCompositeOperation = 'lighter'
        // 升空中的煙火彈
        for (let i = F.rk.length - 1; i >= 0; i--) {
            const s = F.rk[i], u = (ts - s.tl) / s.fl, bx = box ? x0 + (s.x + 1) / 2 * (x1 - x0) : PX + s.x * Sx, by = box ? y1 - s.h * (y1 - y0) : PY - (s.h - 0.25) * Sy, sx = PX + s.lx * 90, sy = PY + 34
            if (u >= 1) { F.rk[i] = F.rk[F.rk.length - 1]; F.rk.pop(); if (s.ty !== 'comet') burst(s, bx, by, k); continue }
            const e = 1 - Math.pow(1 - u, 2.2), x = sx + (bx - sx) * u + Math.sin(u * 9 + s.sd) * 3 * (1 - u), y = sy + (by - sy) * e
            const cm = s.ty === 'comet', n = cm ? 3 : F.q >= 1 ? 2 : 1
            for (let j = 0; j < n; j++) put(x + (Math.random() - 0.5) * 2, y + Math.random() * 4, (Math.random() - 0.5) * 16, 20 + Math.random() * 30, cm ? 0.7 + Math.random() * 0.5 : 0.3 + Math.random() * 0.25, cm ? s.c : G, cm ? 3.2 : 2.4, 1.5, 50, cm ? 2 : 0)
            c.globalAlpha = 1 - u * 0.4; c.drawImage(SPR[W], x - 7, y - 9, 14, 18)
        }
        // 粒子
        const X = F.x, Y = F.y, VX = F.vx, VY = F.vy, AG = F.age, LF = F.life, DG = F.dg, GV = F.gv, SZ = F.sz, CC = F.c, FL = F.fl
        let last = -1
        c.lineCap = 'round'
        for (let i = 0; i < F.cap; i++) {
            const lf = LF[i]; if (lf <= 0) continue
            const ag = AG[i] += dt; if (ag >= lf) { LF[i] = 0; continue }
            const d = Math.exp(-DG[i] * dt); VX[i] *= d; VY[i] = VY[i] * d + GV[i] * dt; X[i] += VX[i] * dt; Y[i] += VY[i] * dt
            const u = ag / lf, fl = FL[i]; let a = u < 0.65 ? 1 : (1 - u) / 0.35
            if (fl === 2) { if (Math.random() < 0.45) continue; a = Math.min(1, a * 1.4) } // 閃爍
            const ci = CC[i], s = SZ[i] * (1 - u * 0.35), r = s * 2.4
            if (fl === 1) { if (ci !== last) { c.strokeStyle = FILL[ci]; last = ci } c.globalAlpha = a * 0.5; c.lineWidth = s * 0.7; c.beginPath(); c.moveTo(X[i] - VX[i] * 0.1, Y[i] - VY[i] * 0.1 + 1); c.lineTo(X[i], Y[i]); c.stroke() } // 拖尾
            c.globalAlpha = a; c.drawImage(SPR[u < 0.08 ? W : ci], X[i] - r, Y[i] - r, r * 2, r * 2)
        }
        // 爆開瞬間的光暈＋整個畫面淡淡染上那一發的顏色
        let amb = 0, ar = 0, ag2 = 0, ab = 0
        for (const o of F.lit) {
            if (o.a <= 0.01) { o.a = 0; continue }
            const rgb = COL[o.c]; E.scnGlow(o.x, o.y, (120 + 170 * o.z) * k * (1.3 - o.a * 0.45), rgb, o.a * 0.62)
            const p = rgb.split(','); amb += o.a; ar += p[0] * o.a; ag2 += p[1] * o.a; ab += p[2] * o.a
            o.a *= Math.exp(-dt * 3.4)
        }
        F.amb = amb
        c.restore()
        if (amb > 0.05) { c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(0.05, amb * 0.025); c.fillStyle = `rgb(${(ar / amb) | 0},${(ag2 / amb) | 0},${(ab / amb) | 0})`; c.fillRect(F.L, F.T, vw, vh); c.restore() }
    }
    // game.js 的 renderTown 在夜色之後呼叫（世界座標）。出錯三次就停掉演出，不影響村莊
    function townDraw(L, Tp, vw, vh) {
        if (N.dead || N.err >= 3) return
        const d = rel(); if (d < -1.6 || d > SHOW + 6) { if (F.x && d > SHOW + 6) { F.x = null; F.cap = 0; F.rk.length = 0; F.ts = -1e9; for (const o of F.lit) o.a = 0 } return }
        F.L = L; F.T = Tp
        try { sim(d, vw, vh) } catch (e) { N.err++; console.warn('nye', e); try { E.ctx.restore() } catch (_) { } }
    }
    // 光照圖（game.js 的 dnNight，疊加模式）：每一發照亮廣場與附近的建築、人物
    function light(g, dnLight) {
        if (N.dead || F.amb <= 0.02) return
        // 光害控制：同時很多發的時候總亮度有上限，地面只是被染上一層顏色，不會亮得像白天把煙火蓋掉
        const sc = Math.min(1, 1.1 / F.amb)
        for (const o of F.lit) if (o.a > 0.02) { dnLight(g, o.x, o.y + 40, 200 + 150 * o.z, COL[o.c], Math.min(0.34, o.a * 0.4) * sc); dnLight(g, PX, PY + 60, 420, COL[o.c], o.a * 0.07 * sc) }
    }
    // 水池的倒影：畫在噴水池之後（和水池一起依 y 排序，不會蓋到前面的人）
    function pond(o) {
        if (N.dead || F.amb <= 0.02) return
        const c = E.ctx, cx = o.x, cy = o.y - 29, t = performance.now() / 1000
        c.save(); c.globalCompositeOperation = 'lighter'
        for (let i = 0; i < F.lit.length; i++) { const q = F.lit[i]; if (q.a <= 0.03) continue
            c.fillStyle = FILL[q.c]
            for (let j = 0; j < 3; j++) { const side = (i + j) % 2 ? 1 : -1, x = cx + side * (22 + ((i * 7 + j * 9) % 20)) + Math.sin(t * 5 + i + j * 2.1) * 1.5, y = cy + (((i * 5 + j * 7) % 15) - 6) * 0.9
                c.globalAlpha = Math.min(0.85, q.a * (0.55 + 0.3 * Math.sin(t * 9 + i * 1.7 + j))); c.fillRect(Math.round(x - 4 - q.z * 2), Math.round(y), 8 + ((q.z * 4) | 0), 1); c.fillRect(Math.round(x - 2), Math.round(y + 2), 4, 1) } }
        c.restore()
    }

    // ───────────────────────── 倒數介面（不擋操作：pointer-events none；不是彈窗） ─────────────────────────
    function uiOn() {
        if (N.ui) return N.ui
        const st = N.css = document.createElement('style')
        st.textContent = `#nyeUi{position:fixed;inset:0;z-index:8;pointer-events:none;font-family:${E.FONT};text-align:center;color:#ffe2a0}
#nyeUi .nc{position:absolute;left:50%;top:clamp(84px,15vh,128px);transform:translateX(-50%);padding:6px 16px;border:2px solid #ffcf6a;border-radius:8px;background:rgba(20,10,8,.86);font:bold 17px ${E.FONT};white-space:nowrap;text-shadow:0 1px 0 #000}
#nyeUi .nc b{color:#fff3d0;font-size:19px;margin-left:8px;font-variant-numeric:tabular-nums}
#nyeUi .nb{position:absolute;left:0;right:0;top:44%;transform:translateY(-50%);font:900 clamp(110px,30vh,230px)/1 ${E.FONT};color:#ffcf5a;-webkit-text-stroke:3px #5a2c06;text-shadow:0 0 18px #ffb020,0 0 46px #ff9a1a,0 6px 0 #3a1a04}
#nyeUi .nb span{display:inline-block;animation:nyePop 1s ease-out both}
#nyeUi .nb.last span{color:#fff1c0;text-shadow:0 0 22px #ffd04a,0 0 70px #ffae20,0 6px 0 #3a1a04}
@keyframes nyePop{0%{transform:scale(1.9);opacity:0}16%{transform:scale(1);opacity:1}80%{transform:scale(.96);opacity:1}100%{transform:scale(.86);opacity:.25}}
#nyeUi .nh{position:absolute;left:0;right:0;top:36%;transform:translateY(-50%);animation:nyeHny 8s ease-out both}
#nyeUi .nh b{display:block;font:900 clamp(74px,19vh,150px)/1 ${E.FONT};color:#ffd765;-webkit-text-stroke:2px #5a2c06;text-shadow:0 0 20px #ffb020,0 0 60px #ff9a1a,0 5px 0 #3a1a04;letter-spacing:.06em}
#nyeUi .nh span{display:block;margin-top:6px;font:bold clamp(24px,6.4vh,50px)/1.1 ${E.FONT};color:#fff3d0;letter-spacing:.14em;text-shadow:0 0 14px #ffb020,0 3px 0 #3a1a04}
#nyeUi .nh i{display:block;margin-top:14px;font:bold clamp(15px,3.4vh,24px)/1.3 ${E.FONT};font-style:normal;color:#ffe9b8;text-shadow:0 2px 0 #000,0 0 10px #000}
@keyframes nyeHny{0%{transform:translateY(-50%) scale(.5);opacity:0}5%{transform:translateY(-50%) scale(1.08);opacity:1}9%{transform:translateY(-50%) scale(1)}70%{opacity:1}100%{opacity:0}}
#nyeUi.inb .nb{top:26%;font-size:clamp(70px,18vh,130px);opacity:.92}#nyeUi.inb .nh{top:24%}#nyeUi.inb .nh b{font-size:clamp(48px,12vh,90px)}#nyeUi.inb .nh span{font-size:clamp(18px,4.4vh,32px)}
@media (max-width:620px){#nyeUi .nb{font-size:clamp(110px,24vh,190px)}#nyeUi .nh b{font-size:min(24vw,clamp(64px,13vh,110px))}#nyeUi .nh span{font-size:min(7.2vw,clamp(20px,4.6vh,34px));letter-spacing:.06em}#nyeUi .nh i{font-size:min(4.6vw,20px)}}
@media (prefers-reduced-motion:reduce){#nyeUi .nb span,#nyeUi .nh{animation-duration:.01s}}`
        document.head.appendChild(st)
        const el = N.ui = document.createElement('div'); el.id = 'nyeUi'; el.setAttribute('aria-live', 'polite'); document.body.appendChild(el)
        return el
    }
    function uiOff() { if (N.ui) { N.ui.remove(); N.ui = null } if (N.css) { N.css.remove(); N.css = null } N.phase = ''; N.tick = -1 }
    function ui(d) {
        const show = inGame() && d >= -CD && d < 8.5
        if (!show) { if (N.ui && (d >= 8.5 || d < -CD - 1 || !inGame())) { N.ui.textContent = ''; N.phase = '' } return }
        const el = uiOn(); el.classList.toggle('inb', E.state !== 'town')
        if (d < -BIG) { // 六十秒倒數：上方的小牌子
            const s = Math.ceil(-d)
            if (N.phase !== 'c') { N.phase = 'c'; el.innerHTML = '<div class="nc">🎆 跨年倒數<b></b></div>' }
            const b = el.firstChild.lastChild, tx = `0:${String(Math.min(60, s)).padStart(2, '0')}`; if (b.textContent !== tx) b.textContent = tx
        } else if (d < 0) { // 最後十秒：畫面中央的金色大字
            const n = Math.max(1, Math.ceil(-d))
            if (N.phase !== 'b') { N.phase = 'b'; el.innerHTML = '<div class="nb"></div>'; N.tick = -1 }
            if (n !== N.tick) { N.tick = n; const b = el.firstChild; b.classList.toggle('last', n <= 3); b.innerHTML = `<span>${n}</span>`; snd.tick(n) }
        } else if (N.phase !== 'h') { // 午夜
            N.phase = 'h'; el.innerHTML = '<div class="nh"><b>2027</b><span>HAPPY NEW YEAR</span><i>奧蘭德的冒險者們，新年快樂！</i></div>'
            if (d < 3) snd.cheer()
        }
    }

    // ───────────────────────── 公告：時間到了由每個人的畫面自己顯示（同一個伺服器時間，所以同時出現；不經過網路） ─────────────────────────
    function says(d) {
        const b = base(); if (b !== N.key) { N.key = b; N.said = 0; try { N.said = +sessionStorage.getItem('ol-nye-' + b) || 0 } catch (_) { } } // 重新整理不重複公告；預演重新開始就重新來過
        if (!inGame()) return
        const want = d >= 0 ? (d < SHOW ? 3 : 0) : d >= -SAY2 ? 2 : d >= -PRE ? 1 : 0
        if (!want || N.said >= want) return
        N.said = want; try { sessionStorage.setItem('ol-nye-' + b, String(want)) } catch (_) { }
        try { E.say(SAY[want - 1]) } catch (_) { }
    }

    // ───────────────────────── 伺服器：取消開關（正式時程只問一次）、預演時間（只有 Beta 開發服與本機，在村莊裡每 15 秒） ─────────────────────────
    function apply(r) {
        if (!r || !r.ok) return
        if (typeof r.now === 'number' && !N.synced) { N.skew = r.now - Date.now(); N.synced = true }
        N.off = !!r.off
        if (TESTABLE) { const t = +r.test || 0; if (t !== N.test && !(local && !t && N.test && rel() < DONE)) N.test = t } // 本機 ?nye= 設的預演不被伺服器的「沒有預演」蓋掉
    }
    function ask() {
        if (N.q || !E.acct()) return
        N.askAt = Date.now()
        N.q = E.rpc('nye_info', {}).then((r) => { N.q = null; N.asked = 2; apply(r) }, (e) => { N.q = null; N.asked = E.noFn && E.noFn(e) ? 3 : N.asked }) // 3＝伺服器沒有這個函式：不再問，照常演出
    }
    function beat() {
        N.timer = 0
        if (N.dead) return
        let d = -1e9, hot = false
        try {
            d = rel()
            if (N.asked !== 3 && E.acct()) {
                if (TESTABLE) { if (E.state === 'town' && !document.hidden && Date.now() - N.askAt > 15000) ask() }
                else if (!N.asked && d > -PRE - 600 && d < DONE) { N.asked = 1; setTimeout(ask, d < -PRE ? Math.random() * 60000 : 0) } // 活動前 20 分鐘內問一次（錯開一分鐘）
                else if (N.asked === 1 && Date.now() - N.askAt > 120000 && d < -BIG) ask() // 沒問到（弱網路）：兩分鐘後再試
            }
            if (N.off && !TESTABLE) { N.dead = true; uiOff(); return } // 取消了：這一頁不再做任何事
            if (d >= -PRE && d < DONE) { says(d); ui(d); hot = d >= -CD - 2 && d < 12 }
            else if (N.ui) uiOff()
            if (d >= DONE) { // 活動結束：全部清掉
                uiOff(); snd.free(); SPR.length = 0; F.x = F.y = F.vx = F.vy = F.age = F.life = F.dg = F.gv = F.sz = F.c = F.fl = null; F.cap = 0; F.rk.length = 0; SH = null
                if (TESTABLE && N.test) { N.test = 0; N.err = 0 } // 預演結束：回到待命（下一次預演或正式時程）
                if (base() === 0 || now() > REAL + DONE * 1000) { if (!TESTABLE) { N.dead = true; return } }
            }
        } catch (e) { console.warn('nye', e); if (++N.err >= 6) { N.dead = true; uiOff(); return } }
        N.timer = setTimeout(beat, hot ? 100 : 1000)
    }
    N.timer = setTimeout(beat, 1000)

    return {
        lit,
        N, F, REAL, TESTABLE, rel, dn, light, pond, townDraw, clear,
        sync(ms) { if (isFinite(ms)) { N.skew = ms; N.synced = true } }, // game.js 的 rsPoll：伺服器時間
        poke() { N.askAt = 0; if (TESTABLE) ask() }, // GM 設定預演之後：馬上讀一次
        get shells() { return (SH || (SH = build())) }
    }
}
