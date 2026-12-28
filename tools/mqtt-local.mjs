// 本機 MQTT（WebSocket）中繼：測試與壓測用，不會部署。QoS 0、完整主題與結尾 # 的訂閱、遺囑、keepalive 1.5 倍、不轉送給送出的人以外的規則和 mosquitto 相同（自己也訂閱就會收到自己的）。
//   模組：const b = await broker(埠, { rules: true })　b.log 每則發佈、b.stats() 各種主題的進出則數與位元組、b.close()
//   指令：node tools/mqtt-local.mjs <埠> [--rules]　GET /stats 看數字（含這個行程用掉的 CPU 秒數）、/reset 歸零
// rules：照 tools/mqtt/oldland-limit.c 的主題形狀、大小與每條連線的額度檢查，違規的不轉送並記在 b.bad（正式中繼會丟掉，測試要能抓到）。
import http from 'node:http'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
const ROOT = 'oldland-survivors/v1/'
const LIM = { fan: [25, 50, 16384, 49152], small: [5, 15], all: [60, 120, 524288, 1048576] }
export function pubClass(topic) { // 和 oldland-limit.c 的 pub_class 相同；回傳 [種類, 每則上限]
    const m = topic.startsWith(ROOT) && /^[a-z0-9]{1,16}\/(.+)$/.exec(topic.slice(ROOT.length)); if (!m) return ['bad', 0]
    const r = m[1]
    if (r === 'm') return ['fan', 64]
    if (/^(c|rs|b|k|v)$/.test(r) || /^p\/[\w-]{1,40}$/.test(r)) return ['fan', 2048]
    if (/^s\/[\w-]{1,40}$/.test(r) || /^r\/[\w-]{1,64}\/[ps]$/.test(r)) return ['big', 32768]
    if (/^w\/[\w-]{1,40}$/.test(r)) return ['small', 1024]
    if (/^f\/[\w-]{1,40}$/.test(r)) return ['small', 64]
    return ['bad', 0]
}
export const subOk = (topic) => topic.startsWith(ROOT) && /^[a-z0-9]{1,16}\/(m|c|rs|b|k|v|p\/#|[swf]\/[\w-]{1,40}|r\/[\w-]{1,64}\/#)$/.test(topic.slice(ROOT.length))
export const kindOf = (topic) => { const r = topic.replace(/^.*?\/v1\/[a-z0-9]+\//, ''); return /^[prswf]\//.test(r) ? r[0] : r }
// 每條連線的額度（t 秒）：超過就回傳原因，沒超過就扣掉並回傳 ''
export function quota(s, topic, len, t) {
    const [k, max] = pubClass(topic), q = s.q || (s.q = { t, a: 60, ab: 524288, f: 25, fb: 24576, s: 7.5 }), dt = t - q.t; q.t = t
    q.a = Math.min(LIM.all[1], q.a + LIM.all[0] * dt); q.ab = Math.min(LIM.all[3], q.ab + LIM.all[2] * dt); q.f = Math.min(LIM.fan[1], q.f + LIM.fan[0] * dt); q.fb = Math.min(LIM.fan[3], q.fb + LIM.fan[2] * dt); q.s = Math.min(LIM.small[1], q.s + LIM.small[0] * dt)
    const cost = len + topic.length + 4, why = k === 'bad' ? 'topic' : len > max ? 'size' : q.a < 1 || q.ab < cost ? 'rate' : k === 'fan' && (q.f < 1 || q.fb < cost) ? 'rate-lobby' : k === 'small' && q.s < 1 ? 'rate-small' : ''
    if (!why) { q.a--; q.ab -= cost; if (k === 'fan') { q.f--; q.fb -= cost } else if (k === 'small') q.s-- }
    return why
}
const vint = (n) => { const o = []; do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; o.push(d) } while (n); return o }
const frame = (a) => { const n = a.length; return Buffer.concat([n < 126 ? Buffer.from([0x82, n]) : n < 65536 ? Buffer.from([0x82, 126, n >> 8, n & 255]) : (() => { const h = Buffer.alloc(10); h[0] = 0x82; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); return h })(), a]) }
export async function broker(port, { rules = false, keep = true, delay = null } = {}) { // delay：(ms) 每則下行延遲（函式），保持順序
    const B = { log: [], bad: [], conns: new Set(), st: {}, t0: Date.now() }, exact = new Map(), wild = new Set()
    const add = (s, t) => { if (s.subs.has(t)) return; s.subs.add(t); if (t.endsWith('/#')) { const w = { p: t.slice(0, -1), s, t }; s.wild.push(w); wild.add(w) } else { let x = exact.get(t); if (!x) exact.set(t, x = new Set()); x.add(s) } }
    const del = (s, t) => { if (!s.subs.delete(t)) return; if (t.endsWith('/#')) { for (const w of s.wild) if (w.t === t) wild.delete(w); s.wild = s.wild.filter((w) => w.t !== t) } else { const x = exact.get(t); if (x) { x.delete(s); if (!x.size) exact.delete(t) } } }
    const send = (s, f) => { if (s.destroyed) return; if (!delay) return void s.write(f); const at = Math.max(s.rel || 0, Date.now() + delay()); s.rel = at; setTimeout(() => { if (!s.destroyed) s.write(f) }, at - Date.now()) }
    const route = (topic, pl, from) => {
        const k = kindOf(topic), st = B.st[k] = B.st[k] || { in: 0, inB: 0, out: 0, outB: 0, max: 0 }, tb = Buffer.from(topic), body = Buffer.concat([Buffer.from([tb.length >> 8, tb.length & 255]), tb, pl]), f = frame(Buffer.concat([Buffer.from([0x30, ...vint(body.length)]), body]))
        if (keep) B.log.push({ t: Date.now(), id: from ? from.cid : '', topic: topic.replace(/^.*?\/v1\/[a-z0-9]+\//, ''), txt: pl.length < 1500 ? pl.toString() : '', n: pl.length })
        st.in++; st.inB += f.length; if (pl.length > st.max) st.max = pl.length
        const to = (s) => { st.out++; st.outB += f.length; s.rx = (s.rx || 0) + f.length; send(s, f) }
        const x = exact.get(topic); if (x) for (const s of x) to(s)
        for (const w of wild) if (topic.startsWith(w.p)) to(w.s)
    }
    const lim = (s, topic, len) => { const why = quota(s, topic, len, Date.now() / 1000); if (why) B.bad.push([why, topic, len]); return !why }
    const srv = http.createServer((q, r) => { if (q.url === '/reset') { B.st = {}; B.log.length = 0; B.bad.length = 0; B.t0 = Date.now(); B.cpu0 = process.cpuUsage(); for (const s of B.conns) s.rx = 0 } r.end(JSON.stringify(B.stats())) })
    B.stats = () => { const c = process.cpuUsage(B.cpu0 || undefined); return { sec: (Date.now() - B.t0) / 1000, conns: B.conns.size, cpuSec: (c.user + c.system) / 1e6, st: B.st, bad: B.bad.length, badEx: B.bad.slice(0, 5) } }
    srv.on('upgrade', (q, s) => {
        s.setNoDelay(true)
        s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: mqtt\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n')
        s.subs = new Set(); s.wild = []; let b = Buffer.alloc(0), last = Date.now(), will = null, clean = false, ka = 60
        const tm = setInterval(() => { if (will && Date.now() - last > ka * 1500) s.destroy() }, 500), str = (y, o) => { const n = y.readUInt16BE(o); return [y.subarray(o + 2, o + 2 + n), o + 2 + n] }
        s.on('data', (d) => { b = b.length ? Buffer.concat([b, d]) : d; for (;;) {
            if (b.length < 2) return; let n = b[1] & 127, o = 2; if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); o = 4 } else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); o = 10 }
            if (b.length < o + 4 + n) return; const m = b.subarray(o, o + 4), p = Buffer.from(b.subarray(o + 4, o + 4 + n)); for (let i = 0; i < n; i++) p[i] ^= m[i & 3]
            const op = b[0] & 15; b = b.subarray(o + 4 + n); if (op === 8) { s.end(); return } if (op !== 2) continue
            last = Date.now(); let i = 1, x; do x = p[i++]; while (x & 128); const ty = p[0] >> 4, y = p.subarray(i)
            if (ty === 1) { ka = y.readUInt16BE(8) || 60; const [c, o1] = str(y, 10); s.cid = c.toString(); if (y[7] & 4) { const [wt, o2] = str(y, o1), [wm] = str(y, o2); will = [wt.toString(), Buffer.from(wm)] } B.conns.add(s); send(s, frame(Buffer.from([0x20, 2, 0, 0]))) }
            else if (ty === 8 || ty === 10) { let o = 2; const cs = []; while (o < y.length) { let t; [t, o] = str(y, o); t = t.toString(); if (ty === 8) { o++; if (rules && !subOk(t)) { B.bad.push(['sub', t, 0]); cs.push(0x80) } else { add(s, t); cs.push(0) } } else del(s, t) } send(s, frame(ty === 8 ? Buffer.from([0x90, 2 + cs.length, y[0], y[1], ...cs]) : Buffer.from([0xB0, 2, y[0], y[1]]))) }
            else if (ty === 12) send(s, frame(Buffer.from([0xD0, 0]))); else if (ty === 14) clean = true
            else if (ty === 3) { const [t, o] = str(y, 0), topic = t.toString(), pl = Buffer.from(y.subarray(o)); if (!rules || lim(s, topic, pl.length)) route(topic, pl, s) }
        } }); s.on('error', () => { }); s.on('close', () => { clearInterval(tm); for (const t of [...s.subs]) del(s, t); B.conns.delete(s); if (will && !clean) route(...will) })
    })
    await new Promise((r) => srv.listen(port, '127.0.0.1', r))
    B.cut = (id) => { for (const s of B.conns) if (s.cid && s.cid.includes(id)) s.destroy() }
    B.close = () => { for (const s of B.conns) s.destroy(); srv.close() }
    return B
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) { await broker(+process.argv[2], { rules: process.argv.includes('--rules'), keep: false }); console.log('local mqtt on', process.argv[2]) }
