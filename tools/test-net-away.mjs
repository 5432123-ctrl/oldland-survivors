// 背景暫離寬限（2026-12-19）的連線層測試：真正的 src/net.js ＋ 記憶體裡的假 MQTT broker（不連任何外部服務）、可以快轉的時鐘。
//   node tools/test-net-away.mjs
// 驗證：遺囑＝暫離（帶連線序號）、主動關閉＝離開、頁面進快取＝暫離、舊連線的遺囑晚到不蓋掉新連線、
//       wake() 立刻重連（不等退避）、半開連線 3 秒內偵測並重連、寬限期（安靜 36 秒＝漏兩次心跳顯示暫離、60 秒清除）、同帳號重新整理只留新的。
// 沒有涵蓋：真正的 mosquitto（遺囑的實際送出時機、keepalive 1.5 倍）、手機系統切斷連線的實際行為——要實機。
import fs from 'node:fs'
import vm from 'node:vm'

let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } }

// ── 可以快轉的時鐘
let clock = 1e6, tid = 0
const timers = new Map()
const setT = (fn, ms, rep) => { const id = ++tid; timers.set(id, { at: clock + Math.max(0, ms | 0), fn, rep: rep ? Math.max(1, ms | 0) : 0 }); return id }
const clr = (id) => timers.delete(id)
function advance(ms) {
    const end = clock + ms
    for (;;) {
        let next = null
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t]
        if (!next) break
        const [id, t] = next; clock = Math.max(clock, t.at)
        if (t.rep) t.at += t.rep; else timers.delete(id)
        t.fn()
    }
    clock = end
}

// ── 假 broker：解析 MQTT 3.1.1 的 CONNECT（含遺囑）、SUBSCRIBE、PUBLISH、PINGREQ、DISCONNECT
const enc = new TextEncoder(), dec = new TextDecoder()
const broker = { socks: new Set(), log: [], mute: false }
function rl(buf, i) { let mul = 1, len = 0, d; do { d = buf[i++]; len += (d & 127) * mul; mul *= 128 } while (d & 128); return [len, i] }
const s16 = (b, o) => { const n = (b[o] << 8) | b[o + 1]; return [dec.decode(b.subarray(o + 2, o + 2 + n)), o + 2 + n] }
function pubPacket(topic, payload) {
    const tb = enc.encode(topic), pl = typeof payload === 'string' ? enc.encode(payload) : payload
    const body = [tb.length >> 8, tb.length & 255, ...tb, ...pl], len = []; let n = body.length
    do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
    return new Uint8Array([0x30, ...len, ...body])
}
function route(topic, payload, from) {
    broker.log.push([topic, dec.decode(payload)])
    for (const s of broker.socks) {
        if (s === from || !s.ok || s.readyState !== 1) continue
        if ([...s.subs].some((f) => (f.endsWith('#') ? topic.startsWith(f.slice(0, -1)) : f === topic))) s._rx(pubPacket(topic, payload))
    }
}
class FakeWS {
    constructor(url) { this.url = url; this.readyState = 0; this.subs = new Set(); this.ok = false; this.will = null; this.clean = false; broker.socks.add(this); setT(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen && this.onopen() } }, 5) }
    _rx(bytes) { if (this.readyState === 1 && !broker.mute && !this.deaf) setT(() => { if (this.readyState === 1) this.onmessage && this.onmessage({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) }) }, 1) }
    send(data) {
        if (this.readyState !== 1) throw new Error('not open')
        if (this.dead) return // 半開：送出去的東西沒有人收
        const b = data instanceof Uint8Array ? data : new Uint8Array(data), type = b[0] >> 4
        const [len, i] = rl(b, 1), body = b.subarray(i, i + len)
        if (type === 1) { // CONNECT
            let o = 0; [, o] = s16(body, o); o += 1; const fl = body[o++]; o += 2; [, o] = s16(body, o)
            if (fl & 4) { let wt; [wt, o] = s16(body, o); const n = (body[o] << 8) | body[o + 1]; this.will = [wt, body.slice(o + 2, o + 2 + n)] }
            this.ok = true; this._rx(new Uint8Array([0x20, 2, 0, 0]))
        } else if (type === 8) { let o = 2; while (o < body.length) { let t; [t, o] = s16(body, o); o += 1; this.subs.add(t) } }
        else if (type === 10) { let o = 2; while (o < body.length) { let t; [t, o] = s16(body, o); this.subs.delete(t) } }
        else if (type === 3) { const [t, o] = s16(body, 0); route(t, body.slice(o), this) }
        else if (type === 12) this._rx(new Uint8Array([0xD0, 0]))
        else if (type === 14) this.clean = true
    }
    close() { this._drop(true) }
    kill() { this._drop(false) } // broker 那邊看到連線斷了（手機系統切斷、網路掉線）：沒有 DISCONNECT → 代發遺囑
    _drop() { if (this.readyState === 3) return; this.readyState = 3; broker.socks.delete(this); if (!this.clean && this.will) route(this.will[0], this.will[1], this); setT(() => this.onclose && this.onclose(), 1) }
}

// ── 載入真正的 src/net.js
const SRC = fs.readFileSync(new URL('../src/net.js', import.meta.url), 'utf8')
const ctx = { window: {}, WebSocket: FakeWS, TextEncoder, TextDecoder, Uint8Array, setTimeout: (f, ms) => setT(f, ms), clearTimeout: clr, setInterval: (f, ms) => setT(f, ms, true), clearInterval: clr, Date: { now: () => clock }, Math, console, Promise, Number, encodeURIComponent }
vm.createContext(ctx); vm.runInContext(SRC, ctx)
const { create, lobby } = ctx.window.OLNet
ok(typeof create === 'function' && lobby && lobby.AWAY_MS === 60000, '載入：OLNet.create 與 lobby（寬限 60 秒）')

const BASE = 'oldland-survivors/v1/test'
function player(id) {
    const P = { id, got: [], st: [] }
    P.c = create({ base: BASE, id, subs: ['p/#'], onMsg: (sub, b) => P.got.push([sub, dec.decode(b)]), onStatus: (s) => P.st.push(s) })
    return P
}
const sockOf = (id) => [...broker.socks].find((s) => s.will && s.will[0] === BASE + '/p/' + id)
// 用遊戲同一套規則（lobby）模擬觀看者那邊的大廳名單
function viewer() {
    const V = { map: new Map(), t0: clock }
    V.feed = (P) => {
        for (const [sub, txt] of P.got.splice(0)) {
            const id = sub.slice(2), mk = txt[0] === '[' ? null : lobby.mark(txt)
            if (mk) { if (mk.k === 'leave') V.map.delete(id); else lobby.away(V.map.get(id), mk.c, clock); continue }
            const a = JSON.parse(txt); let o = V.map.get(id)
            if (o && !lobby.live(o, a[27] | 0, clock)) continue
            if (!o) { o = { id, vid: a[1] || '', name: 'x' }; V.map.set(id, o); lobby.live(o, a[27] | 0, clock) }
            o.x = a[0]
        }
        lobby.prune(V.map, clock, (o) => o.vid)
    }
    return V
}
const posMsg = (P, x, vid) => JSON.stringify([x, vid || '', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, '', 0, '', 0, '', '', P.c.conn])

// ① 連線與遺囑
const A = player('aaaa'), W = player('wwww'), V = viewer()
advance(50)
ok(A.c.online && W.c.online && A.c.conn > 0 && W.c.conn > 0 && A.c.conn !== W.c.conn, '連線：兩位玩家都連上，各有自己的連線序號', { a: A.c.conn, w: W.c.conn })
const wA = sockOf('aaaa')
ok(wA && dec.decode(wA.will[1]) === 'A' + A.c.conn, '遺囑＝「A<連線序號>」（暫離），不是空字串', wA && dec.decode(wA.will[1]))
A.c.pub('p/aaaa', posMsg(A, 100)); advance(10); V.feed(W)
ok(V.map.get('aaaa') && V.map.get('aaaa').conn === A.c.conn && !V.map.get('aaaa').afk, '觀看者看到 A（帶連線序號）')

// ② 手機系統切斷連線：broker 代發遺囑 → 暫離，不是消失
const c1 = A.c.conn
wA.kill(); advance(20); V.feed(W)
ok(V.map.has('aaaa') && V.map.get('aaaa').away && V.map.get('aaaa').afk, '連線被切斷：A 變成暫離（還在名單上）', V.map.get('aaaa'))
ok(A.c.status === 'offline', 'A 自己知道斷線了（offline）')

// ③ 回到前景：wake() 立刻重連（不等 2 秒的退避）
A.c.wake(); advance(60)
ok(A.c.online && A.c.conn > c1, 'wake()：60 ms 內重新連上，連線序號變大', { on: A.c.online, c: A.c.conn, c1 })
A.c.pub('p/aaaa', posMsg(A, 120)); advance(10); V.feed(W)
ok(V.map.get('aaaa') && !V.map.get('aaaa').afk && V.map.get('aaaa').x === 120 && V.map.get('aaaa').conn === A.c.conn, '回來後送一次位置：暫離解除')

// ④ 舊連線的遺囑晚到：不蓋掉新連線
W.got.push(['p/aaaa', 'A' + c1]); V.feed(W)
ok(!V.map.get('aaaa').afk, '舊連線（序號較小）的暫離晚到：不採用，A 仍在線')
W.got.push(['p/aaaa', posMsg({ c: { conn: c1 } }, 5)]); V.feed(W)
ok(V.map.get('aaaa').x === 120, '舊連線晚到的位置：不採用')

// ⑤ 安靜 36 秒 → 暫離；最後一次位置後 60 秒 → 清掉（不留幽靈）
advance(31000); V.feed(W)
ok(V.map.get('aaaa') && !V.map.get('aaaa').afk, '31 秒沒有消息（只漏一次心跳）：還不算暫離')
advance(5500); V.feed(W)
ok(V.map.get('aaaa') && V.map.get('aaaa').afk, '36 秒沒有消息（例如背景中畫面停了、連線還在）：顯示暫離')
advance(20000); V.feed(W)
ok(V.map.has('aaaa'), '56 秒：還在寬限期，保留')
advance(4500); V.feed(W)
ok(!V.map.has('aaaa'), '超過 60 秒：清掉（真的離線）')

// ⑥ 主動離開（登出、回標題）：空的狀態 → 馬上移除
A.c.pub('p/aaaa', posMsg(A, 130)); advance(10); V.feed(W)
ok(V.map.has('aaaa'), '重新出現')
A.c.close(); advance(10); V.feed(W)
ok(!V.map.has('aaaa') && broker.log.some((l) => l[0] === BASE + '/p/aaaa' && l[1] === ''), '主動關閉：送空的狀態，觀看者馬上移除')

// ⑦ 頁面被收進瀏覽器快取：close(true) 送暫離
const B2 = player('bbbb'); advance(50)
B2.c.pub('p/bbbb', posMsg(B2, 10)); advance(10); V.feed(W)
const cb = B2.c.conn; B2.c.close(true); advance(10); V.feed(W)
ok(V.map.get('bbbb') && V.map.get('bbbb').afk && broker.log.some((l) => l[0] === BASE + '/p/bbbb' && l[1] === 'A' + cb), 'close(true)：送「A<序號>」，觀看者保留成暫離')
// 從快取回來＝新的 create()：連線序號接著數（頁面內只增不減）
const B3 = create({ base: BASE, id: 'bbbb', subs: ['p/#'], onMsg() { } }); advance(50)
ok(B3.conn > cb, '新的連線物件：序號比前一個大（頁面內共用計數）', { cb, n: B3.conn })
B3.pub('p/bbbb', posMsg({ c: B3 }, 11)); advance(10); V.feed(W)
ok(V.map.get('bbbb') && !V.map.get('bbbb').afk, '從快取回來：暫離解除')
W.got.push(['p/bbbb', 'A' + cb]); V.feed(W)
ok(!V.map.get('bbbb').afk, '前一個連線的暫離晚到：不採用')
B3.close()

// ⑧ 退避中呼叫 wake()：不等 15 秒
const C = player('cccc'); advance(50)
broker.refuse = true
const origSend = FakeWS.prototype.send
FakeWS.prototype.send = function (d) { const b = d instanceof Uint8Array ? d : new Uint8Array(d); if (broker.refuse && (b[0] >> 4) === 1) { this._drop(); return } return origSend.call(this, d) }
sockOf('cccc').kill(); advance(40000) // 連不上好幾次：退避已經拉到 15 秒
const fails0 = C.c.online
broker.refuse = false
C.c.wake(); advance(60)
ok(!fails0 && C.c.online, '退避中（下一次重試要 15 秒後）呼叫 wake()：馬上連上')
FakeWS.prototype.send = origSend

// ⑨ 半開連線（看起來連著、其實收不到也送不出去）：wake() 3 秒內發現並重連
const cs = sockOf('cccc'), cc0 = C.c.conn
cs.dead = true; cs.deaf = true // 從這裡開始送出去、收進來的都不見了（broker 那邊還不知道）
advance(6000) // 6 秒沒收到任何東西
C.c.wake(); advance(2900)
const early = C.c.conn === cc0 && C.c.online
advance(600)
ok(early && C.c.conn > cc0 && C.c.online, 'wake() 遇到半開連線：送心跳 3 秒沒有回應 → 0.3 秒後重新連上（不等 50 秒的半開偵測）', { early, cc0, now: C.c.conn })
// 連線正常時 wake() 不做多餘的事
const cc1 = C.c.conn; C.c.pub('p/cccc', '[1,1]'); advance(1000); C.c.wake(); advance(4000)
ok(C.c.conn === cc1 && C.c.online, '連線正常（剛收過東西）：wake() 不重連')

// ⑩ 同一個帳號重新整理（新的頁面＝新的玩家代號）：只留新的那位
const V2 = viewer()
W.got.length = 0
const D1 = player('d001'); advance(50); D1.c.pub('p/d001', posMsg(D1, 1, 'v0123456789abcde')); advance(10); V2.feed(W)
sockOf('d001').kill(); advance(20); V2.feed(W)
const D2 = player('d002'); advance(50); D2.c.pub('p/d002', posMsg(D2, 2, 'v0123456789abcde')); advance(10); V2.feed(W)
ok(!V2.map.has('d001') && V2.map.has('d002'), '同一個帳號重新整理：舊頁面的暫離身影馬上移除，只留新的', [...V2.map.keys()])

// ⑪ 規則本身
ok(lobby.mark('') && lobby.mark('').k === 'leave' && lobby.mark('A12').c === 12 && lobby.mark('Ax') === null && lobby.mark('hello') === null, 'mark()：空字串＝離開、A<數字>＝暫離、其他不是標記')

// ⑫ 在線名冊（T-ONLINE）：人數和村莊的角色、位置分開判定
{
    const K = (n) => 'k' + String(n).repeat(15).slice(0, 15), VID = { [K(1)]: 'v1', [K(2)]: 'v2', [K(3)]: 'v3' }, vid = (r) => VID[r.kid] || '', L = lobby, M = new Map(); let t = 1000
    const n = () => L.count(M, t, vid, 'me')
    const b = L.mark('H7,' + K(1)); ok(b && b.k === 'beat' && b.c === 7 && b.kid === K(1), 'mark()：H<序號>,<金鑰>＝背景在線訊號')
    ok(!L.mark('H7') && !L.mark('H7,k1') && !L.mark('Hx,' + K(1)) && !L.mark('H7,' + K(1) + 'z'), 'mark()：格式不對的 H 不採用')
    ok(L.on(M, 'a', 5, K(1), t, L.AWAY_MS) === 1 && n() === 1, '位置封包：計入')
    t += 59000; ok(n() === 1, '59 秒沒有位置：還算'); t += 2000; ok(n() === 0 && !M.size, '61 秒：不算，名冊清掉')
    L.on(M, 'a', 5, K(1), t, L.AWAY_MS); L.cut(M, 'a', 5, t); t += 20000; L.on(M, 'a', 5, K(1), t, L.PRES_MS)
    t += 149000; ok(n() === 1, '背景訊號：149 秒內照算（瀏覽器慢慢喚醒也不掉）'); t += 2000; ok(n() === 0, '背景訊號停了 151 秒（凍結）：離線')
    L.on(M, 'a', 5, K(1), t, L.PRES_MS); L.cut(M, 'a', 5, t); t += 61000; ok(n() === 0, '停止狩獵或斷線（暫離）：60 秒後離線')
    L.on(M, 'a', 6, K(1), t, L.PRES_MS); L.cut(M, 'a', 5, t); t += 61000; ok(n() === 1, '舊連線的遺囑晚到：不影響新連線')
    ok(L.on(M, 'a', 5, K(1), t, L.PRES_MS) === -1, '舊連線的訊號晚到：不採用'); ok(L.on(M, 'a', 6, K(1), t, L.PRES_MS) === 0 && L.on(M, 'a', 7, K(1), t, L.PRES_MS) === 1, '換了連線＝重新報到')
    L.on(M, 'b', 1, K(1), t, L.AWAY_MS); ok(n() === 1, '同一個帳號兩個分頁／殘留連線：只算一次')
    L.on(M, 'c', 1, K(2), t, L.AWAY_MS); ok(n() === 2, '不同帳號：分別計入'); ok(L.count(M, t, vid, 'v2') === 1, '自己的殘留連線：不把自己多算一次')
    L.on(M, 'd', 1, K(9), t, L.AWAY_MS); ok(n() === 2, '伺服器沒有登記的金鑰：不算')
    for (let i = 0; i < 900; i++) L.on(M, 'x' + i, 1, K(9), t, L.AWAY_MS); ok(M.size <= 500, '名冊有上限', M.size); t += 61000; ok(L.on(M, 'e', 1, K(3), t, L.AWAY_MS) === 1, '滿了：先清過期的再收新的')
}
// ⑬ 背景計時器一分鐘才醒一次：安靜的大廳裡不會把好的連線當成半開；真的沒有回應才重連
{
    const Q = player('quiet'); advance(50); const s = sockOf('quiet'), c = Q.c.conn; advance(300000); ok(Q.c.online && Q.c.conn === c, '安靜 5 分鐘：同一條連線')
    s.send = () => { }; advance(75000); ok(Q.c.conn > c, '心跳沒有回應：75 秒內發現並重連', [c, Q.c.conn])
}
console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
