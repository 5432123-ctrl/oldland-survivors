// 壓力測試：N 位「虛擬玩家」的 MQTT 混合流量（城鎮走動／站著／單人副本／4 人團本／被觀戰＋觀眾／聊天），量送達率、延遲、每人下載量與中繼吞吐。
// 每種行為的頻率與封包大小取自真正的遊戲用戶端（src/game.js netTick、src/raid.js、觀戰 SPEC；tools/loadtest/town.mjs 錄下的實測紀錄）。
// 所有連線在同一個行程、同一個時鐘：延遲＝送出到收到的單程時間（含中繼排隊）。主題用獨立的大廳代號（預設 lt1），不會出現在任何玩家的畫面上。
//
//   node tools/loadtest/mqtt-load.mjs --url ws://127.0.0.1:18883/mqtt --n 100 --sec 60 [--lobby lt1] [--insecure] [--ramp 20] [--out file.json] [--walk 0.3]
//     --url：ws:// 或 wss://（wss 用 --insecure 可接受自簽憑證，只給隔離測試台用）
//     --ramp：每秒新建幾條連線（集中登入的速度）；--walk：同時在城鎮走動的比例（其餘照預設比例分配）
// 逾時：連線 20 秒、整體 sec+60 秒；結束時關閉所有連線。
import net from 'node:net'
import tls from 'node:tls'
import crypto from 'node:crypto'
import fs from 'node:fs'

const A = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const URL0 = new URL(A('url', 'ws://127.0.0.1:18883/mqtt')), N = +A('n', 50), SEC = +A('sec', 60), LOBBY = A('lobby', 'lt1'), RAMP = +A('ramp', 25), INSECURE = process.argv.includes('--insecure'), OUT = A('out', '')
const BASE = 'oldland-survivors/v1/' + LOBBY + '/', RUN = crypto.randomBytes(3).toString('hex')
const WALK = +A('walk', 0.3)
// --pos：城鎮位置封包的位元組數（預設 300＝有稱號等完整欄位；刪檔封測開服時全員新角色約 90～140）
const POS = +A('pos', 300)
// 角色比例（可用 --mix 改：walk,idle,dg,raid,spec）
const MIX = (A('mix', '') || `${WALK},${(0.6 - WALK).toFixed(2)},0.25,0.12,0.03`).split(',').map(Number)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => performance.timeOrigin + performance.now()
const enc = new TextEncoder()

// ── 最小的 MQTT 3.1.1 over WebSocket 用戶端（QoS 0）
const vint = (n) => { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; o.push(b) } while (n > 0); return o }
const str = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]) }
const pkt = (h, body) => Buffer.concat([Buffer.from([h, ...vint(body.length)]), body])
function wsCtl(h, payload) { const mask = crypto.randomBytes(4), out = Buffer.alloc(6 + payload.length); out[0] = h; out[1] = 0x80 | payload.length; mask.copy(out, 2); for (let i = 0; i < payload.length; i++) out[6 + i] = payload[i] ^ mask[i & 3]; return out } // 控制框（pong），內容 ≤ 125 位元組
function wsFrame(payload) { const n = payload.length, mask = crypto.randomBytes(4); let h; if (n < 126) h = Buffer.from([0x82, 0x80 | n]); else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x82; h[1] = 0x80 | 126; h.writeUInt16BE(n, 2) } else { h = Buffer.alloc(10); h[0] = 0x82; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(n), 2) } const p = Buffer.from(payload); for (let i = 0; i < n; i++) p[i] ^= mask[i & 3]; return Buffer.concat([h, mask, p]) }
function client(id, subs, onMsg) {
    return new Promise((resolve) => {
        const t0 = now(), port = +URL0.port || (URL0.protocol === 'wss:' ? 443 : 80)
        const opt = { host: URL0.hostname, port, servername: URL0.hostname, rejectUnauthorized: !INSECURE }
        const sock = URL0.protocol === 'wss:' ? tls.connect(opt) : net.connect(opt)
        const c = { id, sock, ok: false, closed: false, rxB: 0, rxN: 0, txN: 0, txB: 0, t0 }
        let buf = Buffer.alloc(0), hs = false, mq = Buffer.alloc(0)
        const to = setTimeout(() => { if (!c.ok) { c.err = 'timeout'; sock.destroy(); resolve(c) } }, 20000)
        sock.setNoDelay(true)
        sock.on(URL0.protocol === 'wss:' ? 'secureConnect' : 'connect', () => { const key = crypto.randomBytes(16).toString('base64'); sock.write(`GET ${URL0.pathname}${URL0.search} HTTP/1.1\r\nHost: ${URL0.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: mqtt\r\nOrigin: https://loadtest.invalid\r\n\r\n`) })
        sock.on('data', (d) => {
            buf = Buffer.concat([buf, d])
            if (!hs) { const i = buf.indexOf('\r\n\r\n'); if (i < 0) return; const head = buf.subarray(0, i).toString(); if (!/ 101 /.test(head.split('\r\n')[0])) { c.err = head.split('\r\n')[0]; sock.destroy(); return } hs = true; buf = buf.subarray(i + 4); sock.write(wsFrame(pkt(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, 2, 0, 60]), str(id)])))) }
            for (;;) { // WebSocket 框（伺服器端不遮罩）
                if (buf.length < 2) break; let n = buf[1] & 127, o = 2
                if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); o = 4 } else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); o = 10 }
                if (buf.length < o + n) break
                const op = buf[0] & 15, pl = buf.subarray(o, o + n); buf = buf.subarray(o + n)
                if (op === 8) { sock.destroy(); break } if (op === 9) { sock.write(wsCtl(0x8A, pl)); continue } if (op === 10) continue // 伺服器的 ping 要回 pong（瀏覽器會自動回；不回約 5 分鐘後被關）
                mq = Buffer.concat([mq, pl])
                for (;;) { // MQTT 封包
                    if (mq.length < 2) break; let i = 1, mul = 1, len = 0, b; do { b = mq[i++]; len += (b & 127) * mul; mul *= 128 } while (b & 128 && i < 5)
                    if (mq.length < i + len) break
                    const type = mq[0] >> 4, body = mq.subarray(i, i + len); mq = mq.subarray(i + len)
                    if (type === 2) { if (body[1] !== 0) { c.err = 'connack ' + body[1]; sock.destroy(); return } let sb = Buffer.from([0, 1]); for (const s of subs) sb = Buffer.concat([sb, str(BASE + s), Buffer.from([0])]); sock.write(wsFrame(pkt(0x82, sb))) }
                    else if (type === 9) { c.ok = true; c.tConn = now() - t0; clearTimeout(to); resolve(c) }
                    else if (type === 3) { const tl = (body[0] << 8) | body[1]; c.rxN++; c.rxB += len + 2; onMsg(c, body.toString('utf8', 2, 2 + tl).slice(BASE.length), body.subarray(2 + tl)) }
                }
            }
        })
        sock.on('error', (e) => { c.err = c.err || e.code || e.message })
        sock.on('close', () => { c.closed = true; clearTimeout(to); if (!c.ok) resolve(c) })
        c.pub = (topic, payload) => { if (c.closed || !c.ok) return false; const b = pkt(0x30, Buffer.concat([str(BASE + topic), Buffer.from(payload)])); c.txN++; c.txB += b.length; sock.write(wsFrame(b)); return true }
        c.ping = () => { if (!c.closed && c.ok) sock.write(wsFrame(Buffer.from([0xC0, 0]))) }
        c.close = () => { try { sock.write(wsFrame(Buffer.from([0xE0, 0]))); sock.end() } catch (_) { } }
    })
}

// ── 角色與流量（每 50 ms 一個節拍）
const ROLES = ['walk', 'idle', 'dg', 'raid', 'spec']
const cum = MIX.map((x, i) => MIX.slice(0, i + 1).reduce((a, b) => a + b, 0))
const roleOf = (i) => { const f = (i + 0.5) / N; return ROLES[cum.findIndex((c) => f < c + 1e-9)] || 'idle' }
const pad = (n) => 'x'.repeat(Math.max(0, n))
const body = (n, extra = '') => '[' + Math.round(now() * 10) / 10 + ',"' + RUN + '"' + extra + ',"' + pad(n - 30 - extra.length) + '"]'
const lat = {}, cnt = {}, echo = {}, KIND = (t) => (t.startsWith('p/') ? 'town_p' : t.startsWith('r/') ? 'raid_' + t.slice(-1) : t.split('/')[0])
const onMsg = (c, topic, pl) => { const k = KIND(topic), m = /^\[(\d+(?:\.\d+)?),"([0-9a-f]{6})","([^"]+)"/.exec(pl.toString('latin1', 0, 64)); if (m && m[3] === c.id) { echo[k] = (echo[k] || 0) + 1; return } cnt[k] = (cnt[k] || 0) + 1; if (!on) return; if (m && m[2] === RUN && (cnt[k] & 7) === 0) (lat[k] = lat[k] || []).push(now() - +m[1]) }
let on = false
const P = [], groups = []
const t00 = now()
const guard = setTimeout(() => { console.error('timeout: whole run'); for (const p of P) p.c && p.c.close(); process.exit(2) }, (SEC + 90) * 1000)
for (let i = 0; i < N; i++) {
    const role = roleOf(i), pid = 'lt' + RUN + i.toString(36)
    const subs = ['c', 'rs', 'b', 'k', 'v', 'p/#']
    const p = { i, role, pid }
    if (role === 'raid') { const g = Math.floor(groups.length && groups[groups.length - 1].m.length < 4 ? groups.length - 1 : groups.length); if (!groups[g]) groups[g] = { code: 'ltr' + RUN + g, m: [] }; groups[g].m.push(p); p.g = groups[g]; p.host = groups[g].m.length === 1; subs.push('r/' + groups[g].code + '/#') }
    if (role === 'spec') { subs.push('w/' + pid) }
    P.push(p); p.subs = subs
}
// 觀眾：每位被觀戰的人配 2 位站在城鎮的玩家
const specs = P.filter((p) => p.role === 'spec'), idlers = P.filter((p) => p.role === 'idle')
specs.forEach((s, k) => { for (const w of idlers.slice(k * 2, k * 2 + 2)) { w.watch = s.pid; w.subs.push('s/' + s.pid) } })
console.log(JSON.stringify({ url: URL0.origin + URL0.pathname, N, SEC, roles: Object.fromEntries(ROLES.map((r) => [r, P.filter((p) => p.role === r).length])), raids: groups.length, watchers: P.filter((p) => p.watch).length }))
// 集中登入：每秒 RAMP 條
const tc0 = now()
await Promise.all(P.map(async (p, k) => { await sleep((k / RAMP) * 1000); p.c = await client(p.pid, p.subs, onMsg) }))
const conn = P.filter((p) => p.c && p.c.ok), fail = P.filter((p) => !p.c || !p.c.ok)
const tConn = conn.map((p) => p.c.tConn).sort((a, b) => a - b), qq = (a, f) => (a.length ? +a[Math.min(a.length - 1, Math.floor(a.length * f))].toFixed(1) : null)
console.log(JSON.stringify({ connected: conn.length, failed: fail.length, errs: [...new Set(fail.map((p) => p.c && p.c.err))].slice(0, 5), connectMs: { p50: qq(tConn, 0.5), p95: qq(tConn, 0.95), max: qq(tConn, 1) }, rampSec: +((now() - tc0) / 1000).toFixed(1) }))
await sleep(2000)
// 流量
const sent = {}, txAdd = (k, n) => (sent[k] = (sent[k] || 0) + n), xp = {}, xAdd = (k, n) => (xp[k] = (xp[k] || 0) + n) // 團本：應收＝同隊其他人數（隊伍可能不滿 4 人）
let tick = 0
const tm = setInterval(() => {
    tick++
    for (const p of P) {
        const c = p.c; if (!c || !c.ok) continue
        const ev = (hz) => Math.random() < hz / 20
        if (p.role === 'walk' && ev(8.3)) { if (c.pub('p/' + p.pid, body(POS, ',\"' + p.pid + '\"'))) txAdd('town_p', 1) }
        else if (p.role !== 'walk' && ev(0.4)) { if (c.pub('p/' + p.pid, body(POS - 20, ',\"' + p.pid + '\"'))) txAdd('town_p', 1) }
        if ((p.role === 'walk' || p.role === 'idle') && ev(1 / 60)) { if (c.pub('c', body(160, ',\"' + p.pid + '\"'))) txAdd('c', 1) }
        if (p.role === 'spec' && tick % 4 === 0) { if (c.pub('s/' + p.pid, body(5600, ',\"' + p.pid + '\"'))) txAdd('s', 1) } // 觀戰快照每 0.2 秒、約 5.6 KB（被觀戰者附近的怪與特效；上限 32 KB）
        if (p.watch && ev(0.1)) { if (c.pub('w/' + p.watch, body(120, ',\"' + p.pid + '\"'))) txAdd('w', 1) }
    }
    // 團本：每 0.125 秒（約每 2.5 個節拍；用 5 個節拍送 2 次）每位隊員 r/<代號>/p ~300 B，主控端另外送 r/<代號>/s ~1.2 KB
    if (tick % 5 === 0 || tick % 5 === 3) for (const g of groups) for (const p of g.m) { const c = p.c; if (!c || !c.ok) continue; if (c.pub('r/' + g.code + '/p', body(300, ',\"' + p.pid + '\"'))) (txAdd('raid_p', 1), xAdd('raid_p', g.m.length - 1)); if (p.host && c.pub('r/' + g.code + '/s', body(1200, ',\"' + p.pid + '\"'))) (txAdd('raid_s', 1), xAdd('raid_s', g.m.length - 1)) }
    if (tick % 600 === 0) for (const p of P) p.c && p.c.ping()
}, 50)
await sleep(3000) // 暖機
for (const k in cnt) cnt[k] = 0; for (const k in echo) echo[k] = 0; for (const k in sent) sent[k] = 0; for (const k in xp) xp[k] = 0; for (const p of P) if (p.c) { p.c.rxB = p.c.rxN = 0 } on = true
const tm0 = now(), cpu0 = process.cpuUsage() // 壓測端自己的 CPU（太高＝量到的是壓測端的瓶頸，不是中繼）
const perSec = []; const sampler = setInterval(() => { perSec.push(P.reduce((a, p) => a + (p.c ? p.c.rxN : 0), 0)) }, 1000)
await sleep(SEC * 1000)
on = false; clearInterval(tm); clearInterval(sampler)
const dur = (now() - tm0) / 1000, cpuU = process.cpuUsage(cpu0), genCpuPct = +((100 * (cpuU.user + cpuU.system)) / 1e6 / dur).toFixed(1)
await sleep(1500)
// 應收＝每則發佈 × 訂閱它的其他連線數
const subsOf = (k) => (k === 'town_p' || k === 'c' ? conn.length - 1 : k === 'raid_p' ? 3 : k === 'raid_s' ? 3 : k === 's' ? 2 : k === 'w' ? 1 : 0)
const rows = {}
for (const k of new Set([...Object.keys(sent), ...Object.keys(cnt)])) { const exp = k in xp ? xp[k] : (sent[k] || 0) * subsOf(k), L = (lat[k] || []).sort((a, b) => a - b); rows[k] = { sentPerSec: +((sent[k] || 0) / dur).toFixed(1), recvPerSec: +((cnt[k] || 0) / dur).toFixed(0), deliveryPct: exp ? +((100 * (cnt[k] || 0)) / exp).toFixed(2) : null, latP50: qq(L, 0.5), latP95: qq(L, 0.95), latP99: qq(L, 0.99), latMax: qq(L, 1) } }
const rx = conn.map((p) => p.c.rxB / dur / 1024).sort((a, b) => a - b), rxN = conn.map((p) => p.c.rxN / dur).sort((a, b) => a - b)
const dropped = conn.filter((p) => p.c.closed).length
const res = { N, SEC, genCpuPct, pos: POS, url: URL0.origin + URL0.pathname, connected: conn.length, failed: fail.length, droppedDuring: dropped, connectMs: { p50: qq(tConn, 0.5), p95: qq(tConn, 0.95), max: qq(tConn, 1) }, totalRecvPerSec: +(rxN.reduce((a, b) => a + b, 0)).toFixed(0), totalRecvMBps: +(rx.reduce((a, b) => a + b, 0) / 1024).toFixed(2), perPlayerRecvKBps: { p50: qq(rx, 0.5), p95: qq(rx, 0.95), max: qq(rx, 1) }, perPlayerRecvMsgs: { p50: qq(rxN, 0.5), max: qq(rxN, 1) }, kinds: rows, perSecTotalMin: perSec.length > 2 ? Math.min(...perSec.slice(1).map((v, i) => v - perSec[i])) : null, roles: Object.fromEntries(ROLES.map((r) => [r, P.filter((p) => p.role === r).length])) }
console.log(JSON.stringify(res))
if (OUT) fs.writeFileSync(OUT, JSON.stringify(res, null, 1))
for (const p of P) p.c && p.c.close()
clearTimeout(guard); await sleep(500); process.exit(0)
