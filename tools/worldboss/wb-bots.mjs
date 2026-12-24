// 世界 BOSS 機器人：N 個連線各自當一位玩家（送輸入、收快照並照金鑰鏈驗章），量測中繼流量、延遲與驗章成本。
//   node tools/worldboss/wb-bots.mjs <N=50> [--mqtt ws://127.0.0.1:18883] [--base wbtest] [--secret test] [--dps 290] [--sec 0＝打到結束] [--from 0]
import fs from 'node:fs'
globalThis.window = globalThis
new Function(fs.readFileSync(new URL('../../src/net.js', import.meta.url), 'utf8'))()
new Function(fs.readFileSync(new URL('../../src/wbdef.js', import.meta.url), 'utf8'))()
const { D, macKey, mac, chainStep, topicOf, playerKey, packIn } = globalThis.OL_WBDEF
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] }
const N = +(process.argv[2] || 50), MQTT = arg('mqtt', 'ws://127.0.0.1:18883'), BASE = arg('base', 'wbtest'), SECRET = arg('secret', 'test'), DPS = +arg('dps', 290), SEC = +arg('sec', 0), FROM = +arg('from', 0), TAP = +arg('tap', 2.3), DIE = +arg('die', 1)
const UIDS = arg('uids', '') ? JSON.parse(fs.readFileSync(arg('uids', ''), 'utf8')) : {} // 接資料庫的場次：位置 → 帳號（wb-dev.mjs 產生）
const inT = 'r/' + topicOf(SECRET, 'in') + '/p', outT = 'r/' + topicOf(SECRET, 'out') + '/s', sleep = (ms) => new Promise((r) => setTimeout(r, ms)), dec = new TextDecoder()
const M = { rx: 0, rxB: 0, ok: 0, bad: 0, late: 0, gap: 0, vms: 0, lat: [], tx: 0 }
let world = null // 第一個機器人解出來的最新快照（大家共用來決定行動）
function mkBot(i) {
    const slot = FROM + i, b = { slot, sq: 0, x: (Math.random() - 0.5) * 500, y: 300 + Math.random() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, tgt: [0, 2, 3, 1, 0][i % 5], K: macKey(playerKey(SECRET, slot, UIDS[slot] || 'bot' + slot)), kq: -1, key: '', buf: new Map(), evSeen: 0 }
    b.c = window.OLNet.create({ url: MQTT, base: BASE, id: 'B' + slot, subs: [outT.replace(/s$/, '#')], onMsg: (sub, bytes) => { if (sub === outT) recv(b, bytes) } })
    return b
}
// 金鑰鏈驗章（和用戶端 src/wb.js 同一套規則）：第 q 份帶 K[q−1]；確認 K[q−1] 接得回已知的鏈之後，才採用先前存著的第 q−1 份
function recv(b, bytes) {
    M.rx++; M.rxB += bytes.length
    const t0 = performance.now(), s = dec.decode(bytes), m = s.slice(0, 16), prev = s.slice(16, 48), json = s.slice(48)
    const qm = /^\{"q":(\d+)/.exec(json); if (!qm) { M.bad++; return }
    const q = +qm[1]
    if (q <= b.kq + 0 && b.kq >= 0 && q <= b.kq) { M.late++; return } // 這一份的金鑰已經公開過：不收
    if (b.kq < 0) { b.kq = q - 1; b.key = prev } // 機器人：第一把當錨點（正式用戶端的錨點來自 wb_join）
    else if (q - 1 > b.kq) { let k = prev, n = q - 1 - b.kq; if (n > 400) { M.bad++; return } for (let i = 0; i < n; i++) k = chainStep(k); if (k !== b.key) { M.bad++; return } if (n > 1) M.gap += n - 1; b.kq = q - 1; b.key = prev }
    const old = b.buf.get(q - 1)
    if (old) { b.buf.delete(q - 1); if (mac(macKey(prev), old.json) === old.m) { M.ok++; apply(b, JSON.parse(old.json), old.at) } else M.bad++ }
    for (const k of b.buf.keys()) if (k < q - 1) b.buf.delete(k)
    b.buf.set(q, { m, json, at: Date.now() })
    M.vms += performance.now() - t0
}
function apply(b, s, at) {
    if (b.slot === FROM) { world = s; if (s.now) M.lat.push(at - s.now) }
    for (const v of s.ev) { if (v[0] <= b.evSeen) continue; b.evSeen = v[0]; if (v[2] === 'rev' && v[3] === b.slot) b.dead = 0; if (b.slot === FROM && ['ph', 'fly', 'crash', 'judge', 'brk', 'heart', 'end', 'cl', 'clr'].includes(v[2])) console.log('  事件', v.slice(1).join(' ')) }
}
function act(b) {
    const w = world, fight = w && w.st === D.ST.FIGHT
    if (fight && !b.dead) {
        let tgt = b.tgt
        if (w.m === 'a' && b.slot % 2) { const z = D.BZ[(b.slot >> 1) % 4]; b.x += (z[0] - b.x) * 0.25; b.y += (z[1] - b.y) * 0.25 }
        else { const B = w.b || [D.boss[0], D.boss[1]], ang = b.slot * 2.39996, r = b.slot % 3 ? 230 : 430; b.x += (B[0] + Math.cos(ang) * r - b.x) * 0.06 + (Math.random() - 0.5) * 24; b.y += (B[1] + Math.sin(ang) * r * D.YS - b.y) * 0.06 + (Math.random() - 0.5) * 10 }
        if (w.ht) tgt = 4
        b.dc[tgt] += DPS * (0.6 + Math.random() * 0.8) / D.IN_HZ
        if (Math.random() < 0.05) b.k++
        if (Math.random() < 0.0008 * (w.ph + 1) * DIE) b.dead = 1
    }
    // 龍焰對抗：每個機器人每秒點 TAP 下（--tap，預設 2.3，約略高於門檻的每人份量；--tap 0＝全部不點，看失敗）
    let ck = [0, 0]; const L = w && w.cl
    if (L && L[1] === 1 && !b.dead) { if (b.clId !== L[0]) { b.clId = L[0]; b.clN = 0 } b.clN += TAP * (0.8 + Math.random() * 0.4) / D.IN_HZ; ck = [L[0], Math.floor(b.clN)] }
    const json = JSON.stringify([++b.sq, Math.round(b.x), Math.round(b.y), 0, (b.dead ? 4 : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1, 0, ck])
    if (b.c.pub(inT, packIn(b.K, b.slot, json))) M.tx++
}
const bots = []
for (let i = 0; i < N; i++) { bots.push(mkBot(i)); if (i % 10 === 9) await sleep(60) }
for (let i = 0; i < 80 && bots.some((b) => !b.c.online); i++) await sleep(100)
console.log(`連上 ${bots.filter((b) => b.c.online).length}/${N}`)
const t0 = Date.now()
const iv = setInterval(() => { for (const b of bots) act(b) }, 1000 / D.IN_HZ)
const rep = setInterval(() => {
    const w = world
    console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${w ? `st ${w.st} t ${w.t} hp ${(w.hp / w.mx * 100).toFixed(1)}% ph ${w.ph}${w.m}` : '（還沒收到快照）'} | 每人收 ${(M.rx / N / 10).toFixed(1)}/s ${(M.rxB / N / 10 / 1024).toFixed(1)}KB/s（平均 ${(M.rxB / Math.max(1, M.rx)) | 0}B）驗過 ${M.ok} 壞 ${M.bad} 晚到 ${M.late} 漏 ${M.gap} | 驗章 ${(M.vms / Math.max(1, M.rx)).toFixed(3)}ms/份 | 送 ${(M.tx / N / 10).toFixed(1)}/s`)
    M.rx = M.rxB = M.ok = M.vms = M.tx = 0
}, 10000)
for (;;) { await sleep(500); if ((SEC && Date.now() - t0 > SEC * 1000) || (world && world.st >= D.ST.WIN && world.res)) break }
clearInterval(iv); clearInterval(rep)
if (world && world.res) console.log('結果', world.res.res, world.res.t, '秒', '稱號', JSON.stringify(world.res.titles), '等級分布', [0, 1, 2, 3].map((t) => world.res.rows.filter((r) => r[1] === t).length).join('/'))
console.log('總計 壞', M.bad, '晚到', M.late, '漏', M.gap)
for (const b of bots) b.c.close()
await sleep(300); process.exit(0)
