// OLDLAND Survivors — 大廳連線層
// 遊戲是純靜態網站（沒有自己的伺服器），所以大廳用公開的 MQTT broker 當訊息中繼：
// 每個玩家把自己的位置 / 聊天發佈到同一組 topic，所有人訂閱它。
// 這裡是一個最小的 MQTT 3.1.1 over WebSocket 用戶端（只做 QoS 0），沒有相依套件。
// 之後若改用自己的伺服器，只要換掉這個檔案、維持 create() 的介面即可。
// 2026-12-16 自架 broker（mqtt.oldland.tw）：opts.url 指定時只連這一台（不退回公共 broker：各環境的頻道與身分驗證都在自架的那台），
//   連線時把登入憑證（Supabase access token）放在網址上，由 VPS 的 Caddy 先驗證（tools/mqtt/）；拿不到憑證就稍後重試。
(() => {
'use strict'
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt']
const enc = new TextEncoder(), dec = new TextDecoder()

function str(s) { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b] }
function packet(head, body) {
    const len = []; let n = body.length
    do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
    return new Uint8Array([head, ...len, ...body])
}

// opts: { base, id, subs: [子 topic…], onMsg(sub, bytes: Uint8Array), onStatus('connecting' | 'online' | 'offline') }
// 只訂閱需要的 topic（預設全部）；觀戰串流這類大流量 topic 用 sub() / unsub() 動態訂閱，沒在看的人不會收到。
function create(opts) {
    const base = opts.base + '/', subs = new Set(opts.subs || ['#'])
    const subPacket = (head, topics) => { const body = [0, 1]; for (const t of topics) { body.push(...str(base + t)); if (head === 0x82) body.push(0) } return packet(head, body) }
    let ws = null, ready = false, closed = false, buf = new Uint8Array(0), pingT = null, retryT = null, fails = 0, broker = 0, lastRx = 0, opening = 0
    const status = (s) => { api.status = s; try { opts.onStatus && opts.onStatus(s) } catch (_) { } }

    function open() {
        if (closed) return
        status('connecting'); ready = false; buf = new Uint8Array(0)
        if (opts.url) { // 自架：先拿登入憑證（可能要先換新），拿到後再連
            const at = ++opening
            Promise.resolve().then(() => opts.token && opts.token()).then((t) => { if (at === opening && !closed) dial(opts.url + (t ? '?t=' + encodeURIComponent(t) : '')) }, () => { if (at === opening && !closed) retry() })
            return
        }
        dial(BROKERS[broker % BROKERS.length])
    }
    function dial(url) {
        let sock
        try { sock = new WebSocket(url, 'mqtt') } catch (_) { return retry() }
        ws = sock; sock.binaryType = 'arraybuffer'
        const guard = setTimeout(() => { if (!ready && ws === sock) sock.close() }, 8000)
        sock.onopen = () => {
            // CONNECT：clean session + 遺囑（斷線時 broker 代發空的狀態 = 離開大廳）
            const cid = 'ols-' + opts.id + '-' + Math.random().toString(36).slice(2, 6)
            sock.send(packet(0x10, [...str('MQTT'), 4, 0x06, 0, 30, ...str(cid), ...str(base + 'p/' + opts.id), 0, 0]))
        }
        sock.onmessage = (ev) => {
            if (ws !== sock) return
            lastRx = Date.now()
            const inc = new Uint8Array(ev.data), m = new Uint8Array(buf.length + inc.length); m.set(buf); m.set(inc, buf.length); buf = m
            for (;;) {
                if (buf.length < 2) return
                let mul = 1, len = 0, i = 1, d
                do { if (i >= buf.length) return; d = buf[i++]; len += (d & 127) * mul; mul *= 128 } while (d & 128 && i < 5)
                if (buf.length < i + len) return
                const type = buf[0] >> 4, flags = buf[0] & 15, body = buf.subarray(i, i + len)
                buf = buf.slice(i + len)
                if (type === 2) { // CONNACK
                    if (body[1] !== 0) { sock.close(); return }
                    clearTimeout(guard); ready = true; fails = 0
                    if (subs.size) sock.send(subPacket(0x82, [...subs])) // 空的 SUBSCRIBE 違反協定（自架的 mosquitto 會斷線）
                    clearInterval(pingT); pingT = setInterval(() => {
                        if (ws !== sock) return
                        if (Date.now() - lastRx > 50000) return sock.close() // 半開連線：太久沒收到任何東西
                        try { sock.send(new Uint8Array([0xC0, 0])) } catch (_) { }
                    }, 15000)
                    status('online')
                } else if (type === 3) { // PUBLISH
                    const tl = (body[0] << 8) | body[1]; let off = 2 + tl
                    const topic = dec.decode(body.subarray(2, off)); if ((flags >> 1) & 3) off += 2
                    if (topic.startsWith(base)) { try { opts.onMsg(topic.slice(base.length), body.subarray(off)) } catch (e) { console.warn('net msg', e) } }
                }
            }
        }
        sock.onclose = () => { clearTimeout(guard); if (ws !== sock) return; clearInterval(pingT); ws = null; ready = false; if (!closed) retry() }
        sock.onerror = () => { }
    }
    function retry() {
        fails++; if (fails % 2 === 0) broker++ // 連兩次失敗才換備援 broker，避免玩家被分散到不同中繼
        status('offline')
        clearTimeout(retryT); retryT = setTimeout(open, Math.min(15000, 1000 * 2 ** Math.min(fails, 4)))
    }
    const api = {
        status: 'offline',
        get online() { return ready },
        // 還在瀏覽器裡排隊、沒送出去的位元組（網路塞住時會變大）：觀戰快照用它判斷要不要丟掉過期的畫面
        get buffered() { return ws ? ws.bufferedAmount : 0 },
        // data：字串或 Uint8Array（二進位）
        pub(sub, data) {
            if (!ready || !ws || ws.readyState !== 1) return false
            try {
                const tb = enc.encode(base + sub), pl = typeof data === 'string' ? enc.encode(data) : data
                const len = []; let n = 2 + tb.length + pl.length
                do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
                const out = new Uint8Array(1 + len.length + 2 + tb.length + pl.length); let o = 0
                out[o++] = 0x30; for (const d of len) out[o++] = d
                out[o++] = tb.length >> 8; out[o++] = tb.length & 255; out.set(tb, o); o += tb.length; out.set(pl, o)
                ws.send(out); return true
            } catch (_) { return false }
        },
        sub(t) { if (subs.has(t)) return; subs.add(t); if (ready && ws) try { ws.send(subPacket(0x82, [t])) } catch (_) { } },
        unsub(t) { if (!subs.delete(t)) return; if (ready && ws) try { ws.send(subPacket(0xA2, [t])) } catch (_) { } },
        close() {
            closed = true; opening++; clearTimeout(retryT); clearInterval(pingT)
            const s = ws; ws = null
            if (s) { try { if (ready) { s.send(packet(0x30, [...str(base + 'p/' + opts.id)])); s.send(new Uint8Array([0xE0, 0])) } s.close() } catch (_) { } }
            ready = false; status('offline')
        }
    }
    open()
    return api
}
window.OLNet = { create }
})()
