// 團本延遲盤查用的本機 MQTT（WebSocket）中繼：只給 tools/raid-lag/ 用，不會部署。
// 和 mosquitto 一樣只做 QoS 0 的發佈／訂閱（含 # 與 + 萬用字元），另外：
//   - 每條連線可以設「網路輪廓」：單程延遲（上行、下行）、抖動、偶發卡頓（TCP 隊頭阻塞：卡住期間的訊息一起延後送出）。保持每條連線內的順序。
//   - 統計每種主題的則數／位元組／最大單則（r/*/s 團本戰況、r/*/p 隊員狀態、p/* 城鎮位置…），GET /stats 取得、/reset 歸零。
//   - GET /profile?inst=A&up=ms&down=ms&jit=ms&stall=每則機率&stallms=卡頓長度 即時改輪廓；POST /town?n=100&hz=8&sec=60 在本機產生 n 個假的城鎮玩家（模擬大廳流量）。
// 連線用網址 ?inst=A 辨識是哪個瀏覽器實例。
//   node tools/raid-lag/broker.mjs [port=18883]
import http from 'node:http'
import crypto from 'node:crypto'
import fs from 'node:fs'

const PORT = +(process.argv[2] || 18883), LIMIT = process.argv[3] === 'limit' // limit：套用線上中繼的規則（tools/mqtt/oldland-limit.c）：訂閱格式白名單、每條連線每秒 60 則（爆發 120）。服務的測試一定要開，否則測不出線上會被拒絕的寫法
const SUB_OK = /^[^/]+\/v1\/[a-z0-9]{1,16}\/(c|rs|b|k|v|m|p\/#|[swf]\/[\w-]{1,40}|r\/[\w-]{1,64}\/#)$/
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const conns = new Set()
let trace = null, cidN = 0 // 壓力測試的發佈紀錄（GET /trace?file=…）
const profiles = new Map() // inst → { up, down, jit, stall, stallms }
const prof = (inst) => profiles.get(inst) || { up: 0, down: 0, jit: 0, stall: 0, stallms: 0, lim: 0, burst: 0 }
let stats = {}
const kindOf = (t) => { // 主題（去掉 base 之後）分類
    const i = t.indexOf('/v1/'); const s = i >= 0 ? t.slice(i + 4) : t
    const j = s.indexOf('/'); const rest = j >= 0 ? s.slice(j + 1) : s // 去掉 dev／town1／beta1
    if (rest.startsWith('r/')) return rest.endsWith('/s') ? 'raid_s' : rest.endsWith('/p') ? 'raid_p' : 'raid_x'
    if (rest.startsWith('p/')) return 'town_p'
    return rest.split('/')[0]
}
const bump = (k, dir, n) => { const o = (stats[k] = stats[k] || { in: 0, inB: 0, out: 0, outB: 0, max: 0 }); if (dir === 'drop') { o.drop = (o.drop || 0) + 1; return } if (dir === 'in') { o.in++; o.inB += n; if (n > o.max) o.max = n } else { o.out++; o.outB += n } }

function frame(payload, op = 2) {
    const n = payload.length; let h
    if (n < 126) h = Buffer.from([0x80 | op, n]); else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2) } else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2) }
    return Buffer.concat([h, payload])
}
function topicMatch(f, t) {
    if (f === t) return true
    const a = f.split('/'), b = t.split('/')
    for (let i = 0; i < a.length; i++) { if (a[i] === '#') return true; if (i >= b.length) return false; if (a[i] !== '+' && a[i] !== b[i]) return false }
    return a.length === b.length
}
// 依輪廓延後執行，並保持這條連線上的順序（只增不減的釋放時間）
function later(c, dir, fn) {
    const p = prof(c.inst), base = dir === 'up' ? p.up : p.down
    if (!base && !p.jit && !p.stall && !(c.holdUntil > Date.now())) return fn()
    const now = Date.now()
    if (c.holdUntil > now) { const k0 = dir === 'up' ? 'lastUp' : 'lastDn'; const at0 = Math.max(c.holdUntil, c[k0]); c[k0] = at0; return void setTimeout(fn, at0 - now) }
    if (dir === 'down' && p.stall && Math.random() < p.stall) c.stallUntil = now + p.stallms // 每則下行訊息有 p.stall 的機率開始一次卡頓（約每 1/p.stall 則一次）
    let at = now + base + Math.random() * p.jit
    if (dir === 'down' && c.stallUntil > at) at = c.stallUntil
    const k = dir === 'up' ? 'lastUp' : 'lastDn'; if (at < c[k]) at = c[k]; c[k] = at
    setTimeout(fn, Math.max(0, at - now))
}
function sendFrame(c, buf) { if (!c.sock.destroyed) c.sock.write(frame(buf)) }
function route(from, topic, pkt) {
    const kind = kindOf(topic); bump(kind, 'in', pkt.length)
    for (const c of conns) {
        if (c === from) continue
        let hit = false; for (const f of c.subs) if (topicMatch(f, topic)) { hit = true; break }
        if (hit) { bump(kind, 'out', pkt.length); later(c, 'down', () => sendFrame(c, pkt)) }
    }
}
function onPacket(c, d) {
    const type = d[0] >> 4
    let i = 1, mul = 1, len = 0, b; do { b = d[i++]; len += (b & 127) * mul; mul *= 128 } while (b & 128)
    if (type === 1) sendFrame(c, Buffer.from([0x20, 2, 0, 0]))
    else if (type === 8) {
        const id = d.subarray(i, i + 2); let o = i + 2; const codes = []
        while (o < d.length) { const tl = (d[o] << 8) | d[o + 1]; const f = d.toString('utf8', o + 2, o + 2 + tl); o += 2 + tl + 1; if (LIMIT && !SUB_OK.test(f)) { bump('sub', 'drop'); codes.push(0x80); continue } c.subs.add(f); codes.push(0) }
        sendFrame(c, Buffer.from([0x90, 2 + codes.length, id[0], id[1], ...codes]))
    } else if (type === 10) {
        const id = d.subarray(i, i + 2); let o = i + 2
        while (o < d.length) { const tl = (d[o] << 8) | d[o + 1]; c.subs.delete(d.toString('utf8', o + 2, o + 2 + tl)); o += 2 + tl }
        sendFrame(c, Buffer.from([0xB0, 2, id[0], id[1]]))
    } else if (type === 12) sendFrame(c, Buffer.from([0xD0, 0]))
    else if (type === 3) {
        const tl = (d[i] << 8) | d[i + 1], topic = d.toString('utf8', i + 2, i + 2 + tl)
        if (trace) trace.write(JSON.stringify([Date.now(), c.cid, c.inst, topic, len - 2 - tl - (((d[0] >> 1) & 3) ? 2 : 0), d[0] & 1]) + '\n') // 壓力測試：記下每則發佈（tools/loadtest/limit-sim.mjs 用流量保護外掛的規則重放）
        const pkt = Buffer.from(d) // 原封不動轉送（QoS 0：標頭一樣）
        const pf = LIMIT ? { lim: 60, burst: 120 } : prof(c.inst); if (pf.lim) { // 每條連線發佈頻率上限（模擬公共 broker：超過就丟掉，不排隊）
            const now = Date.now(), cap = pf.burst || pf.lim; c.tok = Math.min(cap, (c.tok == null ? cap : c.tok) + ((now - (c.tokT || now)) / 1000) * pf.lim); c.tokT = now
            if (c.tok < 1) { bump(kindOf(topic), 'drop', pkt.length); return } c.tok -= 1
        }
        later(c, 'up', () => route(c, topic, pkt))
    }
}
const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname === '/stats') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ stats, conns: conns.size })) }
    if (u.pathname === '/reset') { stats = {}; return res.end('ok') }
    if (u.pathname === '/trace') { if (trace) { trace.end(); trace = null } const f = u.searchParams.get('file'); if (f) trace = fs.createWriteStream(f); return res.end('ok') } // ?file=路徑 開始記錄每則發佈；不帶參數＝停止
    if (u.pathname === '/profile') { const q = u.searchParams; profiles.set(q.get('inst'), { up: +q.get('up') || 0, down: +q.get('down') || 0, jit: +q.get('jit') || 0, stall: +q.get('stall') || 0, stallms: +q.get('stallms') || 0, lim: +q.get('lim') || 0, burst: +q.get('burst') || 0 }); return res.end('ok') }
    if (u.pathname === '/hold') { const ms = +u.searchParams.get('ms') || 3000; for (const c of conns) if (c.inst === u.searchParams.get('inst')) c.holdUntil = Date.now() + ms; return res.end('ok') }
    if (u.pathname === '/town') { townBots(+u.searchParams.get('n') || 100, +u.searchParams.get('hz') || 8, +u.searchParams.get('sec') || 60); return res.end('ok') }
    res.writeHead(404); res.end()
})
srv.on('upgrade', (req, sock) => {
    const u = new URL(req.url, 'http://x'), key = req.headers['sec-websocket-key']
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key + GUID).digest('base64') + '\r\n' + (req.headers['sec-websocket-protocol'] ? 'Sec-WebSocket-Protocol: mqtt\r\n' : '') + '\r\n')
    sock.setNoDelay(true)
    const c = { cid: ++cidN, sock, subs: new Set(), inst: u.searchParams.get('inst') || '?', lastUp: 0, lastDn: 0, stallUntil: 0, holdUntil: 0 }
    conns.add(c)
    let buf = Buffer.alloc(0)
    sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk])
        for (;;) {
            if (buf.length < 2) return
            const op = buf[0] & 15; let n = buf[1] & 127, o = 2
            if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4 } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10 }
            const masked = buf[1] & 128; if (buf.length < o + (masked ? 4 : 0) + n) return
            let payload = Buffer.from(buf.subarray(o + (masked ? 4 : 0), o + (masked ? 4 : 0) + n))
            if (masked) { const m = buf.subarray(o, o + 4); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3] }
            buf = buf.subarray(o + (masked ? 4 : 0) + n)
            if (op === 8) { sock.end(frame(Buffer.alloc(0), 8)); return } else if (op === 9) sock.write(frame(payload, 10)); else if (op === 2 || op === 0) { try { onPacket(c, payload) } catch (e) { console.error('pkt', e.message) } }
        }
    })
    const gone = () => conns.delete(c); sock.on('close', gone); sock.on('error', gone)
})
// 假的城鎮玩家（模擬大廳上其他人在城鎮裡跑動）：和遊戲送的 p/<id> 一樣的 JSON 陣列，約 300 位元組
function townBots(n, hz, sec) {
    const base = 'oldland-survivors/v1/dev/p/'
    const bots = Array.from({ length: n }, (_, i) => ({ id: 'bot' + i.toString(36) + 'x', kid: 'k' + i.toString(16).padStart(15, '0'), x: 400 + Math.random() * 1200, y: 400 + Math.random() * 800, a: Math.random() * 6.28 }))
    const pad = ['', 0, 0, 0, 0, 0, 0, '', 0, 0, 0, 0, 0, 0, '', '', 0, 0, '', 0, 0, '', 0, '', '', '', 'k0123456789abcde']
    const t0 = Date.now(), tm = setInterval(() => {
        if (Date.now() - t0 > sec * 1000) return clearInterval(tm)
        for (const b of bots) {
            if (Math.random() > hz / 10) continue
            b.a += (Math.random() - 0.5) * 0.4; b.x += Math.cos(b.a) * 12; b.y += Math.sin(b.a) * 9
            const a = [Math.round(b.x), Math.round(b.y), (b.a * 1.27) & 7, 1, 0, '勇者' + b.id, 0, 0, 0, b.id.length % 4, 0, 0, 0, 0, '', '', 12, 0, '', 0, 0, '', 0, '', '', '', b.kid]
            const topic = Buffer.from(base + b.id), body = Buffer.from(JSON.stringify(a)), rl = []; let r = 2 + topic.length + body.length
            do { let d = r % 128; r = (r / 128) | 0; if (r) d |= 128; rl.push(d) } while (r)
            const pkt = Buffer.concat([Buffer.from([0x30, ...rl, topic.length >> 8, topic.length & 255]), topic, body])
            route({ subs: new Set() }, base + b.id, pkt)
        }
    }, 100)
}
srv.listen(PORT, '127.0.0.1', () => console.log('raid-lag broker on', PORT))
