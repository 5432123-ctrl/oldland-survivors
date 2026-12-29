// oldland-limit（流量保護外掛）的測試：用遊戲自己的 src/net.js 模擬一個大廳的正常流量，再加上灌訊息的連線，量送達率、延遲與被擋下的量。
// 只在隔離的測試 broker 上跑（test-limit.sh 會在 VPS 上開一個獨立的容器，埠 19011；不碰正式的 mosquitto）。
//   node test-limit.mjs <情境> [秒數]
//   情境：normal（正常流量）、flood-small／flood-big（正常流量＋量測灌進來的訊息；灌訊息的連線由另一個行程 flooder-small／flooder-big 同時跑）、
//         rules（retain、主題／訂閱白名單、MQTT 5 屬性、超大封包標頭）
// 正常流量（依用戶端程式推出的最壞值）：城鎮 100 人（10 人每 0.12 秒送一次位置＝8.3 次／秒、其他 3 次／秒，約 300 B）、偶爾聊天；
//   團本 4 人（每 0.125 秒：主控端 r/<代號>/s 約 6 KB＋每人 r/<代號>/p 約 3 KB）；觀戰 1 場（s/<id> 每秒 5 次、每次 32 KB 上限），3 位觀眾每 2 秒報到 w/<id>。
import fs from 'node:fs'
globalThis.window = globalThis
new Function(fs.readFileSync(new URL('./net.js', import.meta.url), 'utf8'))()
const MODE = process.argv[2] || 'normal', SEC = +(process.argv[3] || 12)
const URL0 = process.env.OLT_URL || 'ws://127.0.0.1:19011/int', BASE = 'oldland-survivors/v1/loadtest'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const N = 100, RAID = [96, 97, 98, 99], SPEC = 95, VIEW = [90, 91, 92]
const pad = (n) => 'x'.repeat(Math.max(0, n))
const mk = (id, size) => { const h = '[' + Date.now() + ',"' + id + '",'; return h + '"' + pad(size - h.length - 3) + '"]' }
const head = (b) => { const s = Buffer.from(b.subarray(0, 40)).toString('latin1'); const m = /^\[(\d{13}),"([A-Za-z0-9]+)"/.exec(s); return m ? [+m[1], m[2]] : [0, ''] }

const stat = {}, lat = { p: [], r: [], s: [] }, sent = {}
const cls = (sub) => (sub.startsWith('p/') ? 'p' : sub.startsWith('r/') ? 'r' : sub.startsWith('s/') ? 's' : sub.startsWith('w/') ? 'w' : sub)
let flRx = 0, wills = 0, measuring = false
function client(i, extraSubs) {
    const id = 'T' + i
    const subs = ['p/#', 'c', 'rs', 'b', 'k', 'v', 'w/' + id, ...(extraSubs || [])]
    const c = window.OLNet.create({
        url: URL0, base: BASE, id, subs, onStatus() { },
        onMsg: (sub, b) => {
            if (!measuring) return
            if (!b.length) { wills++; return } // 空的位置訊息＝有人離開（遺囑；被斷線的灌訊息連線也會送）
            const [t, from] = head(b)
            if (from === id) return // 自己送的（MQTT 3.1.1 會送回給有訂閱的自己）
            if (from[0] === 'F') { flRx++; return }
            const k = cls(sub); stat[k] = (stat[k] || 0) + 1
            if (t && lat[k] && (lat[k].length < 20000)) lat[k].push(Date.now() - t)
        }
    })
    c.id = id
    return c
}
const send = (c, sub, size) => { if (c.pub(sub, mk(c.id, size))) { const k = cls(sub); sent[k] = (sent[k] || 0) + 1; return true } return false }

const TK = 'a'.repeat(32), cs = []
const FLOODER = MODE.startsWith('flooder')
for (let i = 0; i < (FLOODER ? 0 : N); i++) {
    cs.push(client(i, RAID.includes(i) ? ['r/' + TK + '/#'] : VIEW.includes(i) ? ['s/T' + SPEC] : []))
    if (i % 20 === 19) await sleep(50)
}
for (let i = 0; i < 100 && cs.some((c) => !c.online); i++) await sleep(100)
if (!FLOODER) console.log(`[${MODE}] 正常連線 ${cs.filter((c) => c.online).length}/${N}`)

// 灌訊息的連線（F 開頭）：被斷線會自己重新連（net.js 的重試），重新連上之後繼續灌
const flood = []
function flooder(name, sub, size, perTick, extra) {
    const f = { name, kicks: 0, tx: 0, was: false }
    f.c = window.OLNet.create({ url: URL0, base: BASE, id: name, subs: extra || [], onMsg() { }, onStatus: (s) => { if (s === 'online') f.was = true; if (s === 'offline' && f.was) { f.kicks++; f.was = false } } })
    f.c.id = name; f.sub = sub; f.size = size; f.per = perTick
    flood.push(f)
}
if (MODE === 'flooder-small') {
    flooder('F0', 'c', 40, 50)      // 聊天頻道：每 10 毫秒 50 則（約 5000 則／秒）
    flooder('F4', 'p/F4', 40, 20)   // 位置頻道：約 2000 則／秒
}
if (MODE === 'flooder-big') {
    flooder('F1', 'c', 2000, 10)          // 聊天頻道、每則 2 KB（剛好在大廳每則上限內）：約 1000 則／秒＝2 MB／秒
    flooder('F2', 's/F2', 32768, 1)       // 觀戰頻道、每則 32 KB（上限內）：約 100 則／秒＝3.2 MB／秒；T93 有訂閱（量穿透多少）
    flooder('F3', 'c', 30000, 1)          // 聊天頻道、每則 30 KB（超過大廳每則上限）：約 100 則／秒
}
if (MODE === 'flood-big') cs[93].sub('s/F2')
if (flood.length) { for (let i = 0; i < 50 && flood.some((f) => !f.c.online); i++) await sleep(100) }

const rules = async () => { // 不跑流量：逐項檢查規則
    let n = 0, bad = 0
    const ok = (c, name, got) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + name + (c ? '' : '  → ' + JSON.stringify(got))) }
    const raw = (url, ver) => new Promise((res) => { // 最小的原始 MQTT 連線（測 retain、MQTT 5 屬性、訂閱回應碼）
        const ws = new WebSocket(url, 'mqtt'); ws.binaryType = 'arraybuffer'
        const r = { ws, closed: false, rx: [], send: (b) => { try { ws.send(Uint8Array.from(b)) } catch (_) { } } }
        ws.onclose = () => { r.closed = true }; ws.onerror = () => { }
        ws.onmessage = (e) => r.rx.push(Buffer.from(e.data))
        ws.onopen = () => { r.send(pkt(0x10, [...str('MQTT'), ver || 4, 2, 0, 30, ...(ver === 5 ? [0] : []), ...str('raw' + Math.random().toString(36).slice(2, 8))])); setTimeout(() => res(r), 300) }
    })
    const str = (s) => { const b = Buffer.from(s); return [b.length >> 8, b.length & 255, ...b] }
    const vl = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; o.push(d) } while (n); return o }
    const pkt = (h, body) => [h, ...vl(body.length), ...body]
    const T = (s) => BASE + '/' + s
    const a = cs[0]
    const got = []; measuring = false
    const probe = window.OLNet.create({ url: URL0, base: BASE, id: 'P1', subs: ['c', 'm', 'p/#'], onMsg: (s, x) => got.push([s, Buffer.from(x).toString()]), onStatus() { } })
    for (let i = 0; i < 30 && !probe.online; i++) await sleep(100)

    // retain：帶 retain 的發佈不轉送、也不保留（之後新的訂閱者收不到）
    const r1 = await raw(URL0); r1.send(pkt(0x31, [...str(T('c')), ...Buffer.from('retained!')])); await sleep(500)
    const late = []; const lc = window.OLNet.create({ url: URL0, base: BASE, id: 'P2', subs: ['c'], onMsg: (s, x) => late.push(Buffer.from(x).toString()), onStatus() { } })
    for (let i = 0; i < 30 && !lc.online; i++) await sleep(100); await sleep(400)
    ok(!late.includes('retained!') && !got.some((x) => x[1] === 'retained!'), 'retain 的發佈：沒有任何人收到，也沒有被保留（新的訂閱者收不到）', late)

    // 主題白名單
    a.pub('x/y', 'bad-topic'); a.pub('p/' + 'z'.repeat(50), 'long-id'); a.pub('r/' + TK + '/q', 'bad-raid'); a.pub('m/3', 'bad-topic'); await sleep(400)
    ok(!got.some((x) => /bad-topic|long-id|bad-raid/.test(x[1])), '不在白名單的主題（x/y、過長的代號、r/<代號>/q）不轉送', got)
    a.pub('c', 'y'.repeat(3000)); await sleep(300)
    ok(!got.some((x) => x[1].length === 3000), '大廳頻道每則超過 2 KB：不轉送')
    a.pub('m', 'F0,1,900,750,3,1,178,0'); a.pub('m', 'z'.repeat(80)); await sleep(300)
    ok(got.some((x) => x[0] === 'm' && x[1].length < 30) && !got.some((x) => x[0] === 'm' && x[1].length > 64), '城鎮移動 m：正常的送達、超過 64 位元組不轉送', got.filter((x) => x[0] === 'm'))
    a.pub('c', 'chat-ok'); await sleep(300)
    ok(got.some((x) => x[1] === 'chat-ok') && a.online, '之後正常的訊息照常送達、連線沒被斷（偶發的違規不斷線）')

    // 訂閱白名單與數量上限（看 SUBACK 的回應碼：0x80＝拒絕）
    const r2 = await raw(URL0); const subs = ['#', 'oldland-survivors/v1/#', T('#'), T('+'), T('p/+'), T('s/#'), T('c'), T('m'), T('p/#'), T('r/' + TK + '/#')]
    for (let i = 0; i < subs.length; i++) r2.send(pkt(0x82, [0, i + 1, ...str(subs[i]), 0]))
    await sleep(500)
    const sa = r2.rx.filter((x) => x[0] === 0x90).map((x) => x[x.length - 1])
    ok(sa.length === subs.length && sa.slice(0, 6).every((c) => c === 0x80) && sa.slice(6).every((c) => c === 0), '訂閱：#、萬用字元、s/# 拒絕；c、m、p/#、r/<代號>/# 接受', sa)
    const r3 = await raw(URL0); for (let i = 0; i < 40; i++) r3.send(pkt(0x82, [0, i + 1, ...str(T('s/v' + i)), 0]))
    await sleep(500)
    const sb = r3.rx.filter((x) => x[0] === 0x90).map((x) => x[x.length - 1])
    ok(sb.length === 40 && sb.filter((c) => c === 0).length === 32 && sb.slice(32).every((c) => c === 0x80), '每條連線最多 32 個訂閱（第 33 個起拒絕）', sb)
    for (let i = 0; i < 5; i++) r3.send(pkt(0xA2, [0, 100 + i, ...str(T('s/v' + i))]))
    r3.send(pkt(0x82, [0, 120, ...str(T('s/new1')), 0])); await sleep(400)
    const sc = r3.rx.filter((x) => x[0] === 0x90).map((x) => x[x.length - 1])
    ok(sc[sc.length - 1] === 0, '退訂之後可以再訂（數量跟著減少）', sc.slice(-2))

    // MQTT 5 的訊息屬性（user property）：丟掉
    const r5 = await raw(URL0, 5); const prop = [0x26, ...str('k'), ...str('z'.repeat(500))]
    r5.send(pkt(0x30, [...str(T('c')), ...vl(prop.length), ...prop, ...Buffer.from('v5-props')])); await sleep(400)
    ok(!got.some((x) => x[1] === 'v5-props'), 'MQTT 5 帶屬性的發佈：不轉送')

    // 超大封包標頭（宣稱 268 MB）：記憶體上限擋下＝斷開那條連線；broker 照常運作
    const big = []
    for (let i = 0; i < 3; i++) { const r = await raw(URL0); r.send([0x30, 0xff, 0xff, 0xff, 0x7f, 0, 3, 0x61, 0x2f, 0x62]); big.push(r) }
    await sleep(800)
    ok(big.filter((r) => r.closed).length >= 2, '三條連線各宣稱 268 MB 的封包：至少兩條被斷開（記憶體上限 512 MB）', big.map((r) => r.closed))
    a.pub('c', 'after-big'); await sleep(300)
    ok(got.some((x) => x[1] === 'after-big'), '之後 broker 照常轉送')
    for (const r of [r1, r2, r3, r5, ...big]) try { r.ws.close() } catch (_) { }
    probe.close(); lc.close()
    console.log(`規則 ${n - bad}/${n} 通過`)
    return bad
}

if (MODE === 'rules') {
    const bad = await rules()
    for (const c of cs) c.close(); await sleep(300); process.exit(bad ? 1 : 0)
}

// 正常流量（＋灌訊息）
const next = new Map(), now0 = Date.now()
if (FLOODER) await sleep(3000) // 等量測的那一邊（100 條連線）先連上、開始量
for (const c of cs) next.set(c, now0 + Math.random() * 300)
measuring = true
const t0 = Date.now()
const tick = setInterval(() => {
    const t = Date.now()
    cs.forEach((c, i) => {
        if (t < next.get(c)) return
        if (RAID.includes(i)) { // 團本：每 0.125 秒；主控端（96）多送戰況
            send(c, 'r/' + TK + '/p', 3000); if (i === 96) send(c, 'r/' + TK + '/s', 6000)
            if (Math.random() < 0.05) send(c, 'p/' + c.id, 300) // 戰鬥中的位置心跳（每 2.5 秒）
            next.set(c, t + 125); return
        }
        if (i === SPEC) { send(c, 's/' + c.id, 32768); if (Math.random() < 0.08) send(c, 'p/' + c.id, 300); next.set(c, t + 200); return } // 觀戰：每 0.2 秒一張 32 KB
        send(c, 'p/' + c.id, 300)
        if (VIEW.includes(i) && Math.random() < 0.06) send(c, 'w/T' + SPEC, 250) // 觀眾報到：約每 2 秒
        if (Math.random() < 0.004) send(c, 'c', 200)
        next.set(c, t + (i < 10 ? 120 : 333))
    })
}, 10)
const ftick = setInterval(() => { for (const f of flood) if (f.c.online) for (let k = 0; k < f.per; k++) if (f.c.pub(f.sub, mk(f.name, f.size))) f.tx++ }, 10)
await sleep(SEC * 1000)
clearInterval(tick); clearInterval(ftick)
await sleep(1500)
measuring = false
const dt = (Date.now() - t0) / 1000
const expect = { p: (sent.p || 0) * (N - 1), c: (sent.c || 0) * (N - 1), r: (sent.r || 0) * 3, s: (sent.s || 0) * VIEW.length, w: sent.w || 0 }
const q = (a, p) => { if (!a.length) return '-'; a.sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(a.length * p))] }
const rx = Object.values(stat).reduce((a, b) => a + b, 0)
if (FLOODER) {
    for (const f of flood) console.log(`  灌訊息 ${f.name}（${f.sub}、每則 ${f.size} B）：嘗試送出 ${f.tx}（每秒 ${(f.tx / SEC).toFixed(0)}）、被斷線 ${f.kicks} 次`)
    for (const f of flood) f.c.close(); await sleep(300); process.exit(0)
}
console.log(`[${MODE}] ${SEC} 秒；正常訊息 送出 ${Object.values(sent).reduce((a, b) => a + b, 0)}、收到 ${rx}（每秒 ${(rx / dt).toFixed(0)}）`)
for (const k of ['p', 'c', 'r', 's', 'w']) console.log(`  ${k}: 送出 ${sent[k] || 0}、應收 ${expect[k]}、收到 ${stat[k] || 0}、送達率 ${expect[k] ? (100 * (stat[k] || 0) / expect[k]).toFixed(2) : '-'}%` + (lat[k] ? `、延遲 p50 ${q(lat[k], 0.5)} / p95 ${q(lat[k], 0.95)} / p99 ${q(lat[k], 0.99)} ms` : ''))
console.log(`  正常玩家收到灌訊息的量：合計 ${flRx}、平均每人每秒 ${(flRx / N / dt).toFixed(2)} 則；離開（遺囑）${wills}`)
console.log('JSON ' + JSON.stringify({ mode: MODE, sent, expect, stat, flRx, wills, p50: { p: q(lat.p, 0.5), r: q(lat.r, 0.5), s: q(lat.s, 0.5) }, p99: { p: q(lat.p, 0.99), r: q(lat.r, 0.99), s: q(lat.s, 0.99) }}))
for (const c of cs) c.close(); for (const f of flood) f.c.close()
await sleep(300)
process.exit(0)
