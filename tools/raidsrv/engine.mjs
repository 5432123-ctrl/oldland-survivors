// 團本伺服器・一位隊員的戰鬥引擎：在沒有畫面的環境執行遊戲本身的程式（src/game.js＋src/raid.js），
// 用開戰時的存檔快照建立角色，由服務餵「這位隊員的輸入」與「戰況」，算出他造成的傷害、受到的傷害、倒地與成長卡。
// 職業、技能樹、技能卡、裝備、魂魄都是遊戲原本的程式，沒有第二份公式；遊戲改數值時服務只要換上同一版的 src/。
//   · 畫面、音效、網路、儲存空間都是空的替身；亂數由服務的程序產生，用戶端不能決定。
//   · 每位隊員一個獨立的執行環境，互不影響。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const FILES = ['news', 'atlas', 'config', 'launch', 'names', 'loot', 'quest', 'raidsim', 'raid', 'jobadv', 'game'] // 順序和 index.html 相同；帳號、連線、城鎮功能不載入
let SCR = null
export function loadSrc(dir) {
    const d = dir || fileURLToPath(new URL('../../src/', import.meta.url))
    SCR = FILES.map((f) => new vm.Script(fs.readFileSync(path.join(d, f + '.js'), 'utf8'), { filename: f + '.js' }))
    if (!globalThis.OL_RAIDSIM) new Function(fs.readFileSync(path.join(d, 'raidsim.js'), 'utf8'))()
    return globalThis.OL_RAIDSIM
}
const noop = () => { }
// 什麼都接受、什麼都不做的物件（代替 DOM 元素、畫布、音效節點）
function sinkMk() {
    const EMPTY = new Set(['textContent', 'innerHTML', 'value', 'className', 'id']), SIZE = new Set(['width', 'height', 'offsetWidth', 'offsetHeight', 'clientWidth', 'clientHeight'])
    const px = new Proxy(function () { }, {
        get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () { } : k === 'then' ? undefined : k === 'length' ? 0 : SIZE.has(k) ? 100 : EMPTY.has(k) ? '' : px),
        set: () => true, has: () => true, apply: () => px, construct: () => px
    })
    return px
}
function sandbox(eng) {
    const S = sinkMk(), store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } }
    const doc = { addEventListener: noop, removeEventListener: noop, querySelector: (q) => (String(q).startsWith('script[') ? null : S), querySelectorAll: () => [], getElementById: () => S, createElement: () => S, createElementNS: () => S, createTextNode: () => S, images: [], styleSheets: [], body: S, documentElement: S, head: S, hidden: false, activeElement: null, cookie: '', title: '' }
    const c = {
        document: doc, localStorage: store(), sessionStorage: store(), navigator: { onLine: true, userAgent: 'raidsrv', language: 'zh-TW' }, location: { hostname: 'raidsrv', protocol: 'http:', search: '', href: 'http://raidsrv/', pathname: '/', origin: 'http://raidsrv', hash: '' },
        performance: { now: () => eng.clock }, setTimeout: () => 0, clearTimeout: noop, setInterval: () => 0, clearInterval: noop, requestAnimationFrame: () => 0, cancelAnimationFrame: noop, addEventListener: noop, removeEventListener: noop,
        innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, screen: { width: 1280, height: 720 }, Image: function () { this.width = 1 }, Audio: function () { return S }, HTMLImageElement: function () { }, MessageChannel: function () { this.port1 = {}; this.port2 = { postMessage: noop } },
        MutationObserver: function () { this.observe = noop }, ResizeObserver: function () { this.observe = noop }, matchMedia: () => ({ matches: false, addEventListener: noop }), getComputedStyle: () => S, history: { replaceState: noop, pushState: noop },
        TextEncoder, TextDecoder, URL, URLSearchParams, crypto: globalThis.crypto, atob, btoa, fetch: () => new Promise(noop), console: { log: noop, info: noop, debug: noop, warn: (...a) => eng.warn(a), error: (...a) => eng.warn(a) }
    }
    c.window = c.self = c.top = c.parent = c
    return c
}

// 載入一份沒有畫面的遊戲程式。eng：{ clock（毫秒，由呼叫端推進）, warn(陣列) }；hook(E)：團本模組建立前可以改它的接口
export function bootGame(eng, hook) {
    if (!SCR) loadSrc()
    const c = sandbox(eng); let H = null
    c.OL_HEADLESS = (h) => { H = h }
    vm.createContext(c)
    for (const s of SCR) {
        if (s === SCR[SCR.length - 1]) { const mk = c.OLRaid; c.OLRaid = (E) => { hook(E); return mk(E) } } // 最後一支是 game.js：它會建立團本模組
        s.runInContext(c)
    }
    if (!H) throw new Error('遊戲程式沒有交出戰鬥引擎的入口')
    return H
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const LAG_MAX = 0.6      // 對齊「玩家畫面上的時刻」最多往回幾秒
const HIST = 40
export class Engine {
    // o：{ slot, rm（給 raid.js 的房間內容）, save（存檔快照）, soul（已收服的魂魄）, t, limit, grace, late }
    constructor(o) {
        this.slot = o.slot; this.clock = 1000; this.et = o.t; this.lag = 0.25; this.errs = 0; this.lastErr = ''
        this.q = []; this.cur = null; this.at = null; this.budget = 0; this.dashQ = null; this.dN = null; this.ack = 0; this.sq = 0; this.cast = null; this.nf = ''; this.dt = 1 / 30
        const H = bootGame(this, (E) => { E.srv = { t: () => this.et, out: (a) => { this.cast = a }, move: (p) => this.move(p), held: (p) => { this.pos = [p.x, p.y]; this.budget = 0 } } }) // 建立團本時把服務的接口交進去
        this.H = H; this.R = H.RAID; H.LOWP.q = true; H.LOWP.on = true
        H.load(o.save || {}, o.soul || [])
        H.state = 'play'
        this.R.R.next = { rm: o.rm, t: o.t, limit: o.limit, grace: o.grace, nf: '', nfWhy: '', late: !!o.late }
        H.newGame(0, 0)
        this.B = this.R.B; this.G = H.G
        if (!this.B || this.B.srv !== 'eng') throw new Error('團本沒有建立起來')
        this.pos = [this.G.p.x, this.G.p.y]
    }
    warn(a) { this.errs++; this.lastErr = a.map((x) => (x && x.stack ? x.stack.split('\n').slice(0, 3).join(' | ') : String(x))).join(' ').slice(0, 400) }
    // 魂魄入體（資料庫登記並扣了招魂幡之後）：只有能力，不演儀式；已經開打的不補血
    soul(k, fight) {
        if (this.nf || !this.H.FORMS[k]) return
        const p = this.G.p, r = p.hp / p.maxHp; this.nf = k; this.H.nfBegin(k, true); this.H.calcStats()
        if (fight) p.hp = p.dead ? 0 : Math.max(1, p.maxHp * r)
    }
    // 一筆輸入（已驗章）：[序號, 畫面時間, x, y, 面向, 移動中, 閃避次數, 閃避方向, 閃避時間, 選卡編號, 第幾張, 已套用幾張卡]。T＝服務現在的戰鬥時間
    input(a, T) {
        for (let i = 0; i < 12; i++) if (typeof a[i] !== 'number' || !Number.isFinite(a[i])) return false
        if (a[0] <= this.sq) return false // 序號只會遞增：重播的舊輸入無效
        this.sq = a[0]
        const last = this.q.length ? this.q[this.q.length - 1].t : this.cur ? this.cur.t : -1e9
        const t = clamp(a[1], T - LAG_MAX, T) // 畫面時間不能比服務晚、也不能倒退超過 LAG_MAX
        this.off = Math.max(T - t, (this.off ?? 0) * 0.97)
        if (t > last) { this.q.push({ t, x: clamp(a[2], -900, 900), y: clamp(a[3], -700, 700), fa: a[4], mv: a[5] ? 1 : 0 }); if (this.q.length > 24) this.q.shift() }
        const n = Math.floor(a[6])
        if (this.dN === null || n < this.dN) this.dN = n
        else if (n > this.dN) { this.dN = n; if (!this.dashQ) this.dashQ = { t: clamp(a[8], T - LAG_MAX, T), a: a[7] } }
        this.ack = clamp(Math.floor(a[11]), 0, 999)
        this.R.pick(Math.floor(a[9]), Math.floor(a[10]))
        return true
    }
    // raid.js 的 move 呼叫：往這位隊員送來的位置移動，速度上限＝他這一刻的移動速度（含閃避、減速、技能），多的不算
    move(p) {
        const s = this.at; if (!s) { this.pos = [p.x, p.y]; return }
        const G = this.G, v = Math.hypot(p.mvx || 0, p.mvy || 0), base = G.st.speed * (p.slowT > 0 ? 0.6 : 1), root = this.H.joy.on && !p.moving
        const sp = root ? 0 : Math.max(v, base)
        this.budget = Math.min(this.budget + sp * 1.08 * this.dt, Math.max(sp, base) * 0.3)
        const dx = s.x - this.pos[0], dy = s.y - this.pos[1], d = Math.hypot(dx, dy), k = d > this.budget ? this.budget / d : 1
        if (d > 0) { this.pos[0] += dx * k; this.pos[1] += dy * k; this.budget -= Math.min(this.budget, d) }
        p.x = this.pos[0]; p.y = this.pos[1]
    }
    // 推進一格。T＝服務的戰鬥時間、S＝戰況
    step(dt, T, S) {
        const { H, G, B } = this, p = G.p
        this.dt = dt; this.clock += dt * 1000
        const want = clamp((this.off ?? 0.1) + 0.14, 0.05, LAG_MAX); this.lag += (want - this.lag) * Math.min(1, dt * 2)
        const tgt = T - this.lag; this.et += tgt - this.et > 1 ? tgt - this.et : dt * clamp(1 + (tgt - this.et) * 2, 0.8, 1.25) // 對齊玩家畫面上的時刻：平滑追上，不倒退
        while (this.q.length && this.q[0].t <= this.et) this.cur = this.q.shift()
        const a = this.cur, b = this.q[0]
        if (a) { const k = b ? clamp((this.et - a.t) / Math.max(0.001, b.t - a.t), 0, 1) : 0; this.at = { x: b ? a.x + (b.x - a.x) * k : a.x, y: b ? a.y + (b.y - a.y) * k : a.y } }
        const j = H.joy; j.on = !!(a && a.mv); if (a) { p.fa = a.fa; j.ox = j.oy = 0; j.x = Math.cos(a.fa) * 60; j.y = Math.sin(a.fa) * 60 }
        if (this.dashQ && this.et >= this.dashQ.t) {
            const d = this.dashQ; this.dashQ = null
            if (p.dashCd > 0 && p.dashCd < 0.3) p.dashCd = 0 // 冷卻差不到 0.3 秒：網路的誤差，照算
            p.fa = d.a; const x = p.x, y = p.y; H.dash(); if (p.x !== x || p.y !== y) this.pos = [p.x, p.y]
        }
        B.S = S
        try { H.update(dt) } catch (e) { this.warn([e]) }
        if (G.nums.length > HIST) G.nums.length = 0
    }
    down() { const p = this.G.p; if (!p.dead) { p.hp = 0; p.dead = 0.0001; p.god = 0; p.inv = 0; this.B.bound = false } }
    // 給戰鬥模擬看的樣子
    view() { const p = this.G.p, B = this.B; return { x: p.x, y: p.y, down: !!p.dead, dc: B.dc, dv: B.dv, adc: B.adc, pick: !!B.pick } }
    // 給用戶端的狀態
    status() {
        const G = this.G, p = G.p, B = this.B, r1 = (v) => Math.round(v * 10) / 10
        const o = { t: Math.round(this.et * 1000) / 1000, x: r1(p.x), y: r1(p.y), hp: r1(p.hp), mh: r1(p.maxHp), dn: p.dead ? 1 : 0, lv: p.lvl, ov: r1(G.ovC), on: r1(G.ovNeed), ot: r1(Math.max(0, G.ovT)), a: B.log.length }
        if (B.cards) o.c = [B.cSeq, B.cards, B.lvTot, B.lvDone]
        if (this.ack < B.log.length) o.al = [this.ack, B.log.slice(this.ack)]
        return o
    }
    save() {
        const G = this.G, p = G.p, B = this.B
        return { log: B.log, hp: p.hp, mh: p.maxHp, dead: p.dead, x: p.x, y: p.y, dc: B.dc, dv: B.dv, adc: B.adc, lvPh: B.lvPh, lvInit: B.lvInit, lvTot: B.lvTot, lvDone: B.lvDone, cSeq: B.cSeq, evMax: B.evMax, lvl: p.lvl, qn: G.lvlQueue + (B.cards ? 1 : 0), sgMax: G.sgMax, ov: G.ovC, ovN: G.ovN, on: G.ovNeed, nf: this.nf, sq: this.sq, dN: this.dN, und: G.undying }
    }
    // 服務重新啟動：依成長卡紀錄重建技能，再接上生命、累計傷害與進度
    restore(o) {
        const G = this.G, p = G.p, B = this.B
        for (const ch of o.log) { B.cSeq = -1; B.cards = [ch]; this.R.pick(-1, 0) }
        if (o.nf) this.soul(o.nf, true)
        Object.assign(B, { dc: o.dc, dv: o.dv, adc: o.adc, lvPh: o.lvPh, lvInit: o.lvInit, lvTot: o.lvTot, lvDone: o.lvDone, cSeq: o.cSeq, evMax: o.evMax, cards: null })
        p.lvl = o.lvl; G.lvlQueue = o.qn; G.sgMax = o.sgMax; p.maxHp = o.mh; p.hp = Math.min(o.hp, p.maxHp); p.dead = o.dead; p.x = o.x; p.y = o.y; this.pos = [o.x, o.y]
        G.ovC = o.ov; G.ovN = o.ovN; G.ovNeed = o.on; G.undying = o.und; this.sq = o.sq; this.dN = o.dN
    }
}
