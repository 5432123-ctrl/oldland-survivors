// 城鎮同步（T-F04）壓測：同一批虛擬玩家、同樣的走法，用改版前（old）和改版後（new）的送法各跑一次，量每人下載、中繼送出、中繼 CPU、延遲、剛進村多久看齊所有人。
// 規則直接用 src/net.js 的 lobby（送出時機、格式、額度）；名片／心跳／回覆的流程照 src/game.js 的 netTick、netPos 寫（改了那邊要一起改這裡）。只連本機中繼（tools/mqtt-local.mjs，自己開、自己關）。
//   node tools/loadtest/town-sync.mjs --proto new --n 100 --sec 30 [--port 54478] [--mix 0.3,0.3,0.35,0.05] [--card 240] [--out 檔案.json]
//     --mix：一直走、站在村莊、出征中（單人＋團本）、背景自動狩獵 的比例　--card：名片（舊版＝每則位置）的位元組數（新角色約 125、裝備齊全約 240）
//     --join 秒：不量穩定流量，改成 N 人在這段秒數內同時進村（活動開場、中繼重啟），量每個人多久收齊其他人的名片
//     --ext：不開本機中繼，連 127.0.0.1:<port> 上已經在跑的中繼（隔離測試台的 mosquitto；加 --tls 走 HTTPS，不驗證自簽憑證）；--lobby 代號：預設 pub1
//     --virtual：不開中繼、用虛擬時鐘跑（單程延遲 60～140 ms，額度規則相同）。結果不受這台電腦忙不忙影響，人多（200 以上）時用這個；沒有 CPU 數字
// 限制：本機中繼是 Node 寫的，CPU 數字只能前後互相比較，不等於 mosquitto＋Caddy。
import net from 'node:net'
import tls from 'node:tls'
import fs from 'node:fs'
import vm from 'node:vm'
import { spawn } from 'node:child_process'
import { quota, kindOf } from '../mqtt-local.mjs'
const A = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const NEW = A('proto', 'new') === 'new', N = +A('n', 100), SEC = +A('sec', 30), PORT = +A('port', 54478), CARD = +A('card', 240), OUT = A('out', ''), JOIN = +A('join', 0), VIRT = process.argv.includes('--virtual'), EXT = process.argv.includes('--ext'), TLS = process.argv.includes('--tls'), LOBBY = A('lobby', 'pub1'), MIX = A('mix', '0.3,0.3,0.35,0.05').split(',').map(Number)
const ctx = { window: {}, TextEncoder, TextDecoder, Uint8Array, Math, console, Date, Number, WebSocket: class { }, setTimeout, clearTimeout }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(new URL('../../src/net.js', import.meta.url), 'utf8'), ctx); const L = ctx.window.OLNet.lobby
// 虛擬時鐘：EV＝排好的投遞（最小堆積），advance 往前走、同時照 33 ms 跑每位玩家的 tick
let VT = 0, evSeq = 0; const EV = [], V = { st: {}, bad: 0, badEx: [], t0: 0, conns: new Set() }
const less = (a, b) => a.at < b.at || (a.at === b.at && a.n < b.n)
function push(e) { e.n = ++evSeq; let i = EV.push(e) - 1; while (i) { const j = (i - 1) >> 1; if (!less(e, EV[j])) break; EV[i] = EV[j]; i = j } EV[i] = e }
function pop() { const r = EV[0], e = EV.pop(); if (EV.length) { let i = 0; for (;;) { let j = 2 * i + 1; if (j >= EV.length) break; if (j + 1 < EV.length && less(EV[j + 1], EV[j])) j++; if (!less(EV[j], e)) break; EV[i] = EV[j]; i = j } EV[i] = e } return r }
const oneWay = () => 60 + Math.random() * 80
async function advance(ms) { const end = VT + ms; while (VT < end) { VT = Math.min(end, VT + 33); while (EV.length && EV[0].at <= VT) { const e = pop(); e.f() } step() } }
const sleep = (ms) => (VIRT ? advance(ms) : new Promise((r) => setTimeout(r, ms))), now = () => (VIRT ? VT : performance.now()), BASE = `oldland-survivors/v1/${LOBBY}/`
const vint = (n) => { const o = []; do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; o.push(d) } while (n); return o }, str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]) }
const pkt = (h, b) => Buffer.concat([Buffer.from([h, ...vint(b.length)]), b]), frm = (p) => Buffer.concat([p.length < 126 ? Buffer.from([0x82, 0x80 | p.length, 0, 0, 0, 0]) : Buffer.from([0x82, 0xFE, p.length >> 8, p.length & 255, 0, 0, 0, 0]), p]) // 遮罩用全 0：省測試端的 CPU
function vclient(id, subs, on) { // 上行、下行各一段延遲，各自保持順序（同一條 TCP）
    const c = { rxN: 0, rxB: 0, txN: 0, subs: new Set(subs), up: 0, down: 0, ping() { }, end() { } }; V.conns.add(c)
    c.sub = (t) => c.subs.add(t); c.unsub = (t) => c.subs.delete(t)
    c.pub = (t, p) => { c.txN++; c.up = Math.max(c.up, VT + oneWay() / 2); push({ at: c.up, f: () => {
        const why = quota(c, BASE + t, Buffer.byteLength(p), VT / 1000); if (why) { V.bad++; if (V.badEx.length < 5) V.badEx.push([why, t]); return }
        const k = kindOf(BASE + t), st = V.st[k] = V.st[k] || { in: 0, inB: 0, out: 0, outB: 0 }, n = Buffer.byteLength(p) + BASE.length + t.length + 2, B = n + (n < 128 ? 2 : 3) + (n < 123 ? 2 : 4); st.in++; st.inB += B
        const pw = t.startsWith('p/'); for (const d of V.conns) if (d.subs.has(t) || (pw && d.subs.has('p/#'))) { st.out++; st.outB += B; d.down = Math.max(d.down, VT + oneWay() / 2); push({ at: d.down, f: () => { d.rxN++; d.rxB += B; on2.get(d)(t, p) } }) }
    } }) }
    on2.set(c, on); return Promise.resolve(c)
}
const on2 = new Map()
function client(id, subs, on) {
    if (VIRT) return vclient(id, subs, on)
    return new Promise((res) => {
        const s = TLS ? tls.connect({ port: PORT, host: '127.0.0.1', servername: 'localhost', rejectUnauthorized: false }) : net.connect(PORT, '127.0.0.1'), c = { rxN: 0, rxB: 0, txN: 0 }; let b = Buffer.alloc(0), hs = false; s.setNoDelay(true)
        const w = (p) => { if (!s.destroyed) s.write(frm(p)) }, sb = (h, t) => w(pkt(h, Buffer.concat([Buffer.from([0, 1]), ...t.flatMap((x) => [str(BASE + x), ...(h === 0x82 ? [Buffer.from([0])] : [])])])))
        c.pub = (t, p) => { c.txN++; w(pkt(0x30, Buffer.concat([str(BASE + t), Buffer.from(p)]))) }; c.sub = (t) => sb(0x82, [t]); c.unsub = (t) => sb(0xA2, [t]); c.end = () => s.destroy(); c.ping = () => w(Buffer.from([0xC0, 0]))
        s.on(TLS ? 'secureConnect' : 'connect', () => s.write('GET /mqtt HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: eA==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n')); s.on('error', () => { })
        s.on('data', (d) => { b = b.length ? Buffer.concat([b, d]) : d; if (!hs) { const i = b.indexOf('\r\n\r\n'); if (i < 0) return; b = b.subarray(i + 4); hs = true; w(pkt(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, 6, 0, 60]), str('ols-' + id), str(BASE + 'p/' + id), str('A1')]))) }
            let o = 0; for (;;) { if (b.length - o < 2) break; let n = b[o + 1] & 127, h = 2; if (n === 126) { if (b.length - o < 4) break; n = b.readUInt16BE(o + 2); h = 4 } if (b.length - o < h + n) break
                const p = b.subarray(o + h, o + h + n); o += h + n; if (p[0] >> 4 === 2) { sb(0x82, subs); res(c); continue } if (p[0] >> 4 !== 3) continue
                c.rxN++; c.rxB += h + n; let i = 1; while (p[i++] & 128); const tl = p.readUInt16BE(i); on(p.toString('latin1', i + 2 + BASE.length, i + 2 + tl), p.toString('utf8', i + 2 + tl)) }
            b = o ? b.subarray(o) : b })
    })
}
const brk = VIRT || EXT ? { kill() { } } : spawn(process.execPath, [new URL('../mqtt-local.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), String(PORT), '--rules'], { stdio: 'ignore' }); process.on('exit', () => brk.kill())
if (!VIRT && !EXT) for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${PORT}/stats`); break } catch (_) { await sleep(100) } }
const ROLE = ['walk', 'idle', 'dg', 'bg'], cum = MIX.map((_, i) => MIX.slice(0, i + 1).reduce((a, b) => a + b, 0)), lat = [], P = []
let seq = 0; const pubT = new Map() // 移動延遲：代號,序 → 送出時間
const card = (p, inTown) => { const a = [Math.round(p.x), Math.round(p.y), 0, p.f, inTown ? 0 : 1, '', 0, 0, inTown ? 0 : 100, 0, 0, 0, 0, 0, '', '', p.lv, 0, '', 0, 0, '', 0, '', 0, '', 'k0123456789abcde', 1]; const s = JSON.stringify(a); return s.length + 9 < CARD ? JSON.stringify([...a, 'x'.repeat(CARD - s.length - 9)]) : s }
class Player {
    constructor(i) { this.i = i; this.id = 'ls' + i.toString(36).padStart(6, '0'); const f = (i + 0.5) / N; this.role = ROLE[cum.findIndex((c) => f < c + 1e-9)] || 'idle'; const a = Math.random() * 6.28, d = 80 + Math.random() * 420; this.x = 900 + Math.cos(a) * d; this.y = 720 + Math.sin(a) * d * 0.8; this.f = 0; this.lv = 1; this.leg = 0; this.stick = i % 2 === 0; this.s = L.sender(); this.o = new Map(); this.ver = 1; this.hb = -1e9; this.hbj = 0; this.ans = new Map(); this.ansT = 0; this.all = -1e9; this.tk = { n: 8, t: now() }; this.ask = new Map(); this.askQ = new Set(); this.last = -1e9; this.lastM = ''; this.evT = now() + Math.random() * 120000 }
    town() { return this.role === 'walk' || this.role === 'idle' }
    async start() { this.t0 = now(); this.c = await client(this.id, ['p/#', 'c', 'rs', 'b', 'k', 'v', 'w/' + this.id, ...(NEW && this.town() ? ['m'] : [])], (t, x) => this.on(t, x)); this.hello = 'N'; this.t1 = now(); this.up = true }
    see(id, v) { if (id === this.id) return; const o = this.o.get(id) || {}; if (!this.o.has(id)) { this.o.set(id, o); if (!this.full && this.o.size >= N - 1) this.full = now() } o.v = v }
    answer(id, k) { if (id === this.id || this.role === 'bg') return; if (!this.ans.size) this.ansT = now() + 100 + Math.random() * Math.min(1200, 200 + this.o.size * 6); if (this.ans.get(id) !== 'c') this.ans.set(id, k) }
    want(id) { const t = now(); if (id === this.id || t - this.t1 < 2500 || t - (this.ask.get(id) || -1e9) < 8000 || this.askQ.size > 100) return; this.askQ.add(id) }
    on(t, x) {
        if (t === 'm') { const m = L.move(x); if (m && measuring) { const k = pubT.get(x); if (k) lat.push(now() - k) } if (m && !this.o.has(m.id)) this.want(m.id); return }
        if (t[0] === 'w') { if (x[0] === '?') return this.answer(x.slice(1), 'c'); const i = x.indexOf('|'); return this.pos(x.slice(1, i), x.slice(i + 1), true) }
        if (t[0] === 'p') this.pos(t.slice(2), x)
    }
    pos(id, x, d) { if (!x || x[0] === 'A' || x[0] === 'H') return; if (x[0] === '[') { JSON.parse(x); return this.see(id, 0) } const c = L.card(x); if (c) { this.askQ.delete(id); this.see(id, c.v); if (c.n && !d) this.answer(id, 'c'); return } const h = L.mark(x); if (!h) return; if (h.q) this.answer(id, 'p'); const o = this.o.get(id); if (id !== this.id && (!o || o.v !== h.v)) this.want(id) }
    move(dt) { // 走路：鍵盤（八方向、常換方向）與搖桿（角度一直微幅晃動）各半；走 2～6 秒停 0.5～2 秒
        if (this.role !== 'walk') return
        this.leg -= dt
        if (this.leg <= 0) { this.f = this.f && Math.random() < 0.4 ? 0 : 1; this.leg = this.f ? (this.stick ? 2 + Math.random() * 4 : 0.4 + Math.random() * 1.6) : 0.5 + Math.random() * 1.5; const to = Math.atan2(720 - this.y, 900 - this.x), far = Math.hypot(720 - this.y, 900 - this.x) > 500; this.a = far ? to : Math.random() * 6.28; if (!this.stick) this.a = Math.round(this.a / 0.7854) * 0.7854 }
        if (!this.f) return
        if (this.stick) this.a += (Math.random() - 0.5) * 0.12 + Math.sin(now() / 700 + this.i) * 0.02
        this.x = Math.max(30, Math.min(1780, this.x + Math.cos(this.a) * 178 * dt)); this.y = Math.max(80, Math.min(1330, this.y + Math.sin(this.a) * 178 * dt))
    }
    tick(dt) {
        const t = now(), c = this.c, inTown = this.town(); this.move(dt)
        if (this.role === 'bg') { if (t - this.hb > 50000) { this.hb = t - Math.random() * 5000; c.pub('p/' + this.id, 'H1,k0123456789abcde') } return }
        if (!NEW) { const m = card(this, inTown); if ((m !== this.lastM && inTown && t - this.last >= 120) || t - this.last >= 2500) { this.last = t; this.lastM = m; c.pub('p/' + this.id, m) } return }
        L.track(this.s, this.x, this.y, this.f, dt)
        if (inTown && L.due(this.s, this.x, this.y, this.f, t, Math.round(N * (MIX[0] + MIX[1])))) { const m = L.moveMsg(this.id, ++seq, this.s, 0); if (measuring) { pubT.set(m, t); if (pubT.size > 5000) pubT.delete(pubT.keys().next().value) } c.pub('m', m) }
        if (t - (this.chk || 0) < 250 && !this.hello) return; this.chk = t
        const cd = (n) => (n ? 'N' : 'C') + this.ver + card(this, inTown), here = (q) => L.here(1, this.ver, this.x, this.y, this.f, inTown ? 0 : 100, 0, q), sent = () => { this.hb = t; this.hbj = Math.random() * 2000 - 1000 }
        if (t > this.evT && !JOIN) { this.evT = t + 60000 + Math.random() * 120000; this.ver++; this.lv++; c.pub('p/' + this.id, cd()); if (Math.random() < 0.5) c.pub('p/' + this.id, here(1)); sent() } // 每位玩家平均 2 分鐘一次名片變化（出征、回村、換裝），一半是回村（另送 Q）
        if (this.hello) { c.pub('p/' + this.id, cd(1)); this.hello = ''; this.t1 = t; this.all = t; sent() } else if (t - this.hb > L.HB_MS + this.hbj) { c.pub('p/' + this.id, here()); sent() }
        if (this.ans.size && t >= this.ansT) { const w = [...this.ans].filter(([, k]) => k === 'c' || this.s.t > this.hb); this.ans.clear()
            if (w.length > Math.min(6, this.tk.n + (t - this.tk.t) * 0.003)) { const gap = Math.max(3000, this.o.size * 33); if (t - this.all >= gap) { c.pub('p/' + this.id, w.some((x) => x[1] === 'c') ? cd() : here()); this.all = t; sent() } else { for (const [a, k] of w) this.ans.set(a, k); this.ansT = this.all + gap } }
            else for (const [a, k] of w) if (L.take(this.tk, t)) c.pub('w/' + a, '@' + this.id + '|' + (k === 'c' ? cd() : here())) }
        if (this.askQ.size > 10 && t - this.t1 > 15000) { this.askQ.clear(); this.hello = 'N' }
        for (const id of this.askQ) { if (!L.take(this.tk, t)) break; this.askQ.delete(id); this.ask.set(id, t); c.pub('w/' + id, '?' + this.id) }
    }
}
let measuring = false, lt = now()
for (let i = 0; i < N; i++) P.push(new Player(i))
P.sort(() => Math.random() - 0.5)
function step() { const t = now(), dt = Math.min(0.1, (t - lt) / 1000); lt = t; for (const p of P) if (p.up) p.tick(dt) }
const tm = VIRT ? 0 : setInterval(step, 33)
if (!VIRT) setInterval(() => { for (const p of P) if (p.up) p.c.ping() }, 15000)
const q = (a, f) => (a.length ? +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))].toFixed(1) : null), get = async (u) => VIRT || EXT ? (u === '/reset' && (V.st = {}, V.bad = 0, V.badEx = [], V.t0 = VT), { sec: EXT ? SEC : (VT - V.t0) / 1000, cpuSec: 0, st: V.st, bad: V.bad, badEx: V.badEx }) : (await fetch(`http://127.0.0.1:${PORT}${u}`)).json()
const ramp = JOIN || Math.max(3, N / 25); if (VIRT) for (const p of P) { await p.start(); await sleep((1 / N) * ramp * 1000) } else await Promise.all(P.map(async (p, i) => { await sleep((i / N) * ramp * 1000); await p.start() }))
let res
if (JOIN) {
    const t0 = now(), lim = 60000; while (now() - t0 < lim && P.some((p) => p.role !== 'bg' && p.o.size < N * (1 - MIX[3]) - 1)) await sleep(200)
    // 每個人從自己連上算起，到收齊「當時已經在村裡的人」＝全部收齊的時間（最後進來的人才公平，另外列）
    const last = P.slice(-Math.ceil(N / 10)), d = (l) => l.filter((p) => p.full).map((p) => p.full - p.t1); const st = await get('/stats')
    res = { proto: NEW ? 'new' : 'old', N, join: JOIN, allSeenMs: Math.round(now() - t0), full: P.filter((p) => p.full).length, lastTenth: { p50: q(d(last), 0.5), max: q(d(last), 1) }, brokerOut: Object.values(st.st).reduce((a, x) => a + x.out, 0), outMB: +(Object.values(st.st).reduce((a, x) => a + x.outB, 0) / 1e6).toFixed(2), bad: st.bad, badEx: st.badEx }
} else {
    await sleep(NEW ? 5000 : 3000); await get('/reset'); for (const p of P) { p.c.rxN = p.c.rxB = p.c.txN = 0 } measuring = true; const cpu0 = process.cpuUsage(), t0 = now()
    await sleep(SEC * 1000); const st = await get('/stats'), dt = (now() - t0) / 1000, cu = process.cpuUsage(cpu0); measuring = false
    const by = (r) => { const l = P.filter((p) => p.role === r); return l.length ? { n: l.length, rxMsgs: +(l.reduce((a, p) => a + p.c.rxN, 0) / l.length / dt).toFixed(1), rxKB: +(l.reduce((a, p) => a + p.c.rxB, 0) / l.length / dt / 1024).toFixed(2), txMsgs: +(l.reduce((a, p) => a + p.c.txN, 0) / l.length / dt).toFixed(2) } : null }
    const out = Object.fromEntries(Object.entries(st.st).map(([k, x]) => [k, { inPerSec: +(x.in / st.sec).toFixed(1), outPerSec: Math.round(x.out / st.sec), avgB: Math.round(x.inB / x.in) }]))
    res = { proto: NEW ? 'new' : 'old', N, mix: MIX, card: CARD, sec: +dt.toFixed(1), outMsgs: Math.round(Object.values(st.st).reduce((a, x) => a + x.out, 0) / st.sec), outMB: +(Object.values(st.st).reduce((a, x) => a + x.outB, 0) / st.sec / 1e6).toFixed(3), brokerCpuPct: +(100 * st.cpuSec / st.sec).toFixed(1), genCpuPct: +((cu.user + cu.system) / 1e4 / dt).toFixed(1), roles: Object.fromEntries(ROLE.map((r) => [r, by(r)])), kinds: out, moveLatMs: { p50: q(lat, 0.5), p95: q(lat, 0.95) }, missing: P.filter((p) => p.role !== 'bg').reduce((a, p) => a + Math.max(0, Math.round(N * (1 - MIX[3])) - 1 - p.o.size), 0), bad: st.bad, badEx: st.badEx }
}
clearInterval(tm); console.log(JSON.stringify(res)); if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 1)); brk.kill(); for (const p of P) p.c && p.c.end(); setTimeout(() => process.exit(0), 300)
