// 中繼實測：兩條連線（A 送、B 收）模擬「隊員 → 中繼 → 主控」，量真正經過中繼的單程時間、遺失、空窗。
// 兩條連線在同一台電腦，時間戳記同一個時鐘 → 單程時間＝玩家 A 的封包經中繼送到玩家 B 的時間（台灣兩位玩家的情況）。
// node tools/raid-lag/mqtt-echo.mjs <url> <秒數> <標籤> [--out file.json]
//   url 例：wss://broker.emqx.io:8084/mqtt、ws://127.0.0.1:19011/（自架：SSH 轉送到 VPS 的 mosquitto 127.0.0.1:9011）
// 流量和團本主控一樣：每 0.125 秒 r/<代號>/p（~300 B）＋ r/<代號>/s（~1.2 KB）。測試頻道代號隨機，不影響玩家。
import fs from 'node:fs'
import crypto from 'node:crypto'
const [url, secS, tag] = process.argv.slice(2)
const SEC = +secS || 60
const outI = process.argv.indexOf('--out'), OUT = outI > 0 ? process.argv[outI + 1] : ''
const KINDS = (process.env.KINDS || "p:300,s:1200").split(",").map((x) => { const [k, n] = x.split(":"); return [k, +n] }), IV = +process.env.IV || 125
const TK = 'lagtest' + crypto.randomBytes(6).toString('hex')
const enc = new TextEncoder()
const vint = (n) => { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; o.push(b) } while (n > 0); return o }
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b] }
const pkt = (h, body) => Uint8Array.from([h, ...vint(body.length), ...body])
const connect = (id) => pkt(0x10, [...str('MQTT'), 4, 2, 0, 60, ...str(id)])
const sub = (t) => pkt(0x82, [0, 1, ...str(t), 0])
const pub = (t, p) => pkt(0x30, [...str(t), ...p])
function open(id, onPub) {
    return new Promise((res, rej) => {
        const t0 = performance.now()
        const ws = new WebSocket(url, ['mqtt']); ws.binaryType = 'arraybuffer'
        let buf = new Uint8Array(0), ok = false
        const to = setTimeout(() => { if (!ok) rej(new Error('connect timeout ' + id)) }, 15000)
        ws.onopen = () => ws.send(connect(id))
        ws.onerror = (e) => { if (!ok) rej(new Error('ws error ' + id)) }
        ws.onclose = () => { ws.closed = true }
        ws.onmessage = (ev) => {
            const now = performance.now()
            const nb = new Uint8Array(buf.length + ev.data.byteLength); nb.set(buf); nb.set(new Uint8Array(ev.data), buf.length); buf = nb
            for (;;) {
                if (buf.length < 2) break
                let m = 1, len = 0, i = 1, b; do { b = buf[i++]; len += (b & 127) * m; m *= 128 } while (b & 128 && i < buf.length)
                if (buf.length < i + len) break
                const h = buf[0], body = buf.subarray(i, i + len); buf = buf.slice(i + len)
                if ((h & 0xf0) === 0x20) { ok = true; clearTimeout(to); ws.connMs = now - t0; res(ws) }
                else if ((h & 0xf0) === 0x30) { const tl = (body[0] << 8) | body[1]; onPub(new TextDecoder().decode(body.subarray(2 + tl)), now) }
            }
        }
    })
}
const rx = []
const B = await open('lagB' + TK.slice(-6), (p, now) => { const k = p.indexOf('|'); if (k > 0) rx.push([+p.slice(0, k), now, p.length]) })
B.send(sub('r/' + TK + '/#'))
const NA = +process.env.NA || 1, AS = []; for (let i = 0; i < NA; i++) AS.push(await open('lagA' + i + TK.slice(-6), () => { })); const A = AS[0]
await new Promise((r) => setTimeout(r, 1500))
const pad = (n) => 'x'.repeat(n)
const tx = new Map(); let seq = 0
const tStart = performance.now()
await new Promise((done) => {
    const iv = setInterval(() => {
        const now = performance.now()
        if (now - tStart > SEC * 1000) { clearInterval(iv); return setTimeout(done, 3000) }
        for (const AA of AS) for (const [k, n] of KINDS) { const q = ++seq; tx.set(q, [now, k]); AA.send(pub('r/' + TK + '/' + k, enc.encode(q + '|' + pad(n)))) }
    }, IV)
})
AS.forEach((x) => x.close()); B.close()
const lat = [], gaps = []; let last = 0, sLast = 0
const got = new Set()
for (const [q, t, n] of rx) { const s = tx.get(q); if (!s || got.has(q)) continue; got.add(q); lat.push(t - s[0]); if (s[1] === 's') { if (sLast) gaps.push(t - sLast); sLast = t } }
const pc = (a, p) => { const b = [...a].sort((x, y) => x - y); return b.length ? +b[Math.min(b.length - 1, Math.floor(b.length * p))].toFixed(1) : null }
const r = {
    tag, url: url.replace(/\?.*/, ''), sec: SEC, at: new Date().toISOString(), connA: +A.connMs.toFixed(0), connB: +B.connMs.toFixed(0),
    sent: tx.size, recv: got.size, lossP: +(100*(1-[...got].filter((q)=>tx.get(q)[1]==="p").length/[...tx.values()].filter((v)=>v[1]==="p").length)).toFixed(1), lossS: +(100*(1-[...got].filter((q)=>tx.get(q)[1]==="s").length/[...tx.values()].filter((v)=>v[1]==="s").length)).toFixed(1), loss: +(100 * (1 - got.size / tx.size)).toFixed(2),
    p50: pc(lat, 0.5), p90: pc(lat, 0.9), p95: pc(lat, 0.95), p99: pc(lat, 0.99), max: lat.length ? +Math.max(...lat).toFixed(0) : null,
    over250: lat.filter((x) => x > 250).length, over500: lat.filter((x) => x > 500).length, over1000: lat.filter((x) => x > 1000).length,
    sGapP95: pc(gaps, 0.95), sGapMax: gaps.length ? +Math.max(...gaps).toFixed(0) : null, sGapOver250: gaps.filter((g) => g > 250).length,
}
console.log(JSON.stringify(r))
if (OUT) fs.appendFileSync(OUT, JSON.stringify(r) + '\n')
process.exit(0)
