// 團本中一位隊員的連線卡死（T-RAIDNET，2027-01-01）：真正的 src/net.js＋src/raid.js（伺服器主持的用戶端）＋團本服務的 Room，中間是假的 WebSocket，虛擬時間快轉。
//   node tools/test-raid-stall.mjs            --src=<另一份 src 資料夾>：用舊版程式跑同樣情境比較（只印數字，不判定）
// 情境：① 連線卡死（沒有關閉通知、瀏覽器 10 秒後才說關閉）② 短暫停頓後資料一次送達 ③ 服務停止送戰況但中繼正常 ④ 網路整個中斷 15 秒
// 沒有涵蓋：真正的手機系統、真正的 mosquitto 與 TCP 行為。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { loadSrcOnce } from './raidsrv/room.mjs'
import { Rig } from './raidsrv/rig.mjs'
const arg = process.argv.find((a) => a.startsWith('--src=')), OLD = !!arg
const dir = OLD ? path.resolve(arg.slice(6)) : new URL('../src', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
loadSrcOnce(dir)
let pass = 0, fail = 0
const ok = (c, m, x) => { if (OLD) { console.log('· ' + m, JSON.stringify(x)); return } if (c) { pass++; console.log('✓ ' + m, JSON.stringify(x ?? '')) } else { fail++; console.log('✗ ' + m, JSON.stringify(x ?? '')) } }
const dec = new TextDecoder(), enc = new TextEncoder(), BASE = 'oldland-survivors/v1/test/'
function world() {
    const R = new Rig({ hpMul: 50, lat: 0.04 }), W = { R, clock: 0, net: 'up', dials: 0, held: [], socks: new Set() }, T = new Map(); let id = 0
    const setT = (f, ms, rep) => { T.set(++id, { at: W.clock + Math.max(0, ms | 0), f, rep: rep ? Math.max(1, ms) : 0 }); return id }
    class WS {
        constructor() { W.dials++; this.readyState = 0; this.subs = new Set(); this.alive = W.net === 'up'; W.socks.add(this); if (this.alive) setT(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen && this.onopen() } }, 300) }
        get bufferedAmount() { return 0 }
        send(u) { if (!this.alive || this.readyState > 1) return; W.pipe(() => this.up(new Uint8Array(u))) }
        up(b) { // 中繼收到用戶端的封包
            let i = 1, mul = 1, len = 0, d; do { d = b[i++]; len += (d & 127) * mul; mul *= 128 } while (d & 128)
            const k = b[0] >> 4, o = b.subarray(i, i + len), s = (p) => { const n = (o[p] << 8) | o[p + 1]; return [dec.decode(o.subarray(p + 2, p + 2 + n)), p + 2 + n] }
            if (k === 1) this.down(new Uint8Array([0x20, 2, 0, 0]))
            else if (k === 8) { for (let p = 2; p < o.length;) { const [t, q] = s(p); this.subs.add(t); p = q + 1 } }
            else if (k === 12) this.down(new Uint8Array([0xD0, 0]))
            else if (k === 3) { const [t, q] = s(0); if (t === BASE + 'r/' + R.tk + '/p') R.fromClient(Buffer.from(o.subarray(q)), 0) }
        }
        down(b) { if (this.alive) W.pipe(() => setT(() => { if (this.alive && this.readyState === 1) this.onmessage && this.onmessage({ data: b.buffer }) }, 40)) }
        close() { if (this.readyState > 1) return; this.readyState = 2; setT(() => { this.readyState = 3; W.socks.delete(this); this.onclose && this.onclose() }, this.alive ? 50 : 10000) } // 對方沒有回應：瀏覽器要等一段時間才通知關閉
    }
    W.pipe = (f) => { if (W.stall) W.held.push(f); else f() } // 短暫停頓：資料排著，恢復時一次送達
    const ctx = { window: {}, WebSocket: WS, TextEncoder, TextDecoder, Uint8Array, setTimeout: (f, ms) => setT(f, ms), clearTimeout: (i) => T.delete(i), setInterval: (f, ms) => setT(f, ms, 1), clearInterval: (i) => T.delete(i), Date: { now: () => W.clock }, Math, console, Promise, Number, encodeURIComponent }
    vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(dir, 'net.js'), 'utf8'), ctx)
    const b = R.bots[0], real = b.msg.bind(b)
    const C = W.C = ctx.window.OLNet.create({ base: BASE.slice(0, -1), id: 'p0', subs: ['p/#', 'r/' + R.tk + '/#'], onMsg: (t, u) => real(t, u) })
    b.o.net = C
    b.msg = (t, u) => { for (const s of W.socks) if (s.alive && s.subs.has(BASE + 'r/' + R.tk + '/#')) { const tb = enc.encode(BASE + t), n = 2 + tb.length + u.length, L = []; let m = n; do { let d = m % 128; m = (m / 128) | 0; if (m) d |= 128; L.push(d) } while (m); const o = new Uint8Array(1 + L.length + n); o[0] = 0x30; o.set(L, 1); let p = 1 + L.length; o[p++] = tb.length >> 8; o[p++] = tb.length & 255; o.set(tb, p); o.set(u, p + tb.length); s.down(o) } }
    W.run = (sec, until) => { for (let i = 0; i < sec * 60; i++) { W.clock += 1000 / 60; for (const [k, t] of [...T]) if (T.has(k) && t.at <= W.clock) { if (t.rep) t.at = W.clock + t.rep; else T.delete(k); t.f() } R.step(); if (until && until()) return (i + 1) / 60 } return until ? null : sec }
    W.P = () => R.room.P.get(0); W.quiet = () => R.room.now - W.P().seen
    W.run(60, () => R.room.B.S.ph > 0 && !R.room.B.S.sf); W.run(3)
    return W
}
const near = (x) => x == null ? null : +x.toFixed(1)
{ // ① 卡死
    const W = world(), d0 = W.dials, dz = W.R.room.B.S.pl[0].dz || 0; if (!(W.quiet() < 1)) throw new Error('沒有正常開打')
    for (const s of W.socks) s.alive = false
    W.run(1); const back = W.run(120, () => W.quiet() < 0.3); W.run(2)
    ok(back != null && back + 1 < 6 && W.dials === d0 + 1, '連線卡死：6 秒內恢復（服務還沒當作離線），只重連一次', { 恢復秒數: near(back == null ? null : back + 1), 重連次數: W.dials - d0 })
    ok((W.R.room.B.S.pl[0].dz || 0) - dz === 0 || !W.P().lost, '恢復後服務繼續收到輸入', { lost: W.P().lost, err: W.R.bots[0].errs })
}
for (const sec of [1, 2, 3]) { // ② 停頓後一次送達
    const W = world(), d0 = W.dials; W.stall = true; W.run(sec); W.stall = false; for (const f of W.held.splice(0)) f(); W.run(8)
    ok(W.dials === d0 && W.quiet() < 0.3, `停頓 ${sec} 秒後資料一次送達：不重連`, { 重連次數: W.dials - d0 })
}
{ // ③ 服務沒有送戰況、中繼正常
    const W = world(), d0 = W.dials, pk = W.R.room.packet; W.R.pub = -1e9; W.run(30); ok(W.dials === d0 && W.C.online, '服務停止送戰況 30 秒、中繼正常：不重連', { 重連次數: W.dials - d0 })
}
{ // ④ 網路整個中斷 15 秒
    const W = world(), d0 = W.dials; W.net = 'down'; for (const s of W.socks) s.alive = false
    W.run(15); const tries = W.dials - d0; W.net = 'up'; const back = W.run(90, () => W.quiet() < 0.3)
    ok(back != null && back < 10 && tries <= 4, '網路中斷 15 秒：恢復後 10 秒內連回，中斷期間嘗試次數不多', { 網路恢復後秒數: near(back), 中斷期間嘗試: tries })
}
console.log(OLD ? '（舊版比較，不判定）' : `${pass} 通過, ${fail} 失敗`); process.exit(fail ? 1 : 0)
