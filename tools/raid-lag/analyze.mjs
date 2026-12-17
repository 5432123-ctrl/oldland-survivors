// 團本延遲盤查：把 rig.mjs 存的原始 JSON 算成彙整（每個隊員的畫面／主執行緒／封包處理，隊員之間的單程延遲與戰況年齡，位置誤差）。
//   node tools/raid-lag/analyze.mjs <run.json> [更多.json …] [--md]    --json 輸出彙整 JSON（給報告用）
import fs from 'node:fs'
const files = process.argv.slice(2).filter((a) => !a.startsWith('--')), JSONOUT = process.argv.includes('--json')
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
const r1 = (x) => (x == null ? null : +x.toFixed(1))
export function summarize(res) {
    const P = res.probes, N = P.length, SEC = res.args.SEC
    const out = { name: res.name, args: res.args, inst: [], links: [], broker: res.broker.stats, final: res.final }
    // 對照表：封包 → 送出時間（主控端 s：q；每位隊員 p：slot:sq）
    const txS = new Map(), txP = new Map(); let hostI = -1
    const sCnt = P.map((p) => p.tx.filter((t) => t[0] === 1).length)
    hostI = sCnt.indexOf(Math.max(...sCnt)); out.hostSwitch = sCnt.filter((n) => n > 0).length > 1 ? sCnt : null // 量測期間不只一位送過戰況＝換過主控端
    P.forEach((p, i) => { for (const [k, key, t] of p.tx) { if (k === 1) { if (!txS.has(key) || i === hostI) txS.set(key, t) } else txP.set(key, t) } })
    P.forEach((p, i) => {
        const fr = p.fr, o = { i, cpu: res.args.cpu[i], vp: res.args.vps[i], net: res.args.nets[i], voice: res.args.voice[i], host: i === hostI }
        o.fps = r1(1000 / avg(fr)); o.frame = { p50: r1(q(fr, 0.5)), p95: r1(q(fr, 0.95)), p99: r1(q(fr, 0.99)), max: r1(Math.max(...fr)) }
        o.slow = { gt33: +(100 * fr.filter((x) => x > 33.4).length / fr.length).toFixed(1), gt50: +(100 * fr.filter((x) => x > 50).length / fr.length).toFixed(2), gt100: +(100 * fr.filter((x) => x > 100).length / fr.length).toFixed(2) }
        o.jsCost = { mean: r1(avg(p.cost)), p95: r1(q(p.cost, 0.95)), max: r1(Math.max(...p.cost)) }
        o.loopLag = { p95: r1(q(p.lag, 0.95)), p99: r1(q(p.lag, 0.99)), max: r1(Math.max(...p.lag)), gt50: p.lag.filter((x) => x > 50).length }
        o.longTasks = { n: p.long.length, totalMs: p.long.reduce((a, b) => a + b[1], 0), max: p.long.length ? Math.max(...p.long.map((x) => x[1])) : 0 }
        o.rx = {}; for (const k of Object.keys(p.cnt)) if (k.startsWith('rx_')) { const kk = k.slice(3); o.rx[kk] = { perSec: +(p.cnt[k] / SEC).toFixed(1), msPerSec: +((p.ms[k] || 0) / SEC).toFixed(2), msEach: +((p.ms[k] || 0) / p.cnt[k]).toFixed(3) } }
        o.tx = {}; for (const k of Object.keys(p.cnt)) if (k.startsWith('tx_')) { const kk = k.slice(3); o.tx[kk] = { perSec: +(p.cnt[k] / SEC).toFixed(1), kbPerSec: +((p.cnt['txB_' + kk] || 0) / 1024 / SEC).toFixed(1) } }
        o.rxBytes = {}; { const by = {}; for (const [k, , , , b] of p.rx) by[k ? 's' : 'p'] = (by[k ? 's' : 'p'] || 0) + b; for (const k in by) o.rxBytes[k] = +(by[k] / 1024 / SEC).toFixed(1) }
        const ss = p.tx.filter((t) => t[0] === 1); if (ss.length) { o.sSize = { mean: Math.round(avg(ss.map((t) => t[3]))), max: Math.max(...ss.map((t) => t[3])) }; const gaps = []; for (let k = 1; k < ss.length; k++) gaps.push(ss[k][2] - ss[k - 1][2]); o.sSendGap = { p50: r1(q(gaps, 0.5)), p95: r1(q(gaps, 0.95)), max: r1(Math.max(...gaps)) } }
        o.wsBuffered = { max: Math.max(0, ...p.tx.map((t) => t[4])) }
        o.fetch = { n: p.fetch.length, paths: Object.fromEntries([...new Set(p.fetch.map((f) => f[1]))].map((u) => [u, p.fetch.filter((f) => f[1] === u).length])) }
        if (p.heap.length > 2) o.heapMB = { start: +(p.heap[0][1] / 1048576).toFixed(0), end: +(p.heap[p.heap.length - 1][1] / 1048576).toFixed(0) }
        o.cdp = res.cdp[i]
        // 接收端：收到主控端戰況的間隔（畫面上王的更新斷續）與到達延遲
        const rs = p.rx.filter((x) => x[0] === 1); if (rs.length > 1 && !o.host) { const g = []; for (let k = 1; k < rs.length; k++) g.push(rs[k][2] - rs[k - 1][2]); o.sRecvGap = { p50: r1(q(g, 0.5)), p95: r1(q(g, 0.95)), p99: r1(q(g, 0.99)), max: r1(Math.max(...g)), over250: g.filter((x) => x > 250).length } }
        o.stN = p.st.length
        out.inst.push(o)
    })
    // 單程延遲：送出（ws.send 被呼叫）→ 對方的 message 處理開始。本機回環沒有真實網路，所以扣掉輪廓延遲之後剩下的就是「發送端排隊＋中繼＋接收端主執行緒排隊」
    P.forEach((p, j) => {
        const lat = { s: [], p: {} }
        for (const [k, key, t] of p.rx) { if (k === 1) { const ts = txS.get(key); if (ts != null && j !== hostI) lat.s.push(t - ts) } else { const ts = txP.get(key); const from = +key.split(':')[0]; if (ts != null) (lat.p[from] = lat.p[from] || []).push(t - ts) } }
        const row = { to: j }
        if (lat.s.length) row.s = { n: lat.s.length, p50: r1(q(lat.s, 0.5)), p95: r1(q(lat.s, 0.95)), p99: r1(q(lat.s, 0.99)), max: r1(Math.max(...lat.s)) }
        row.p = {}; for (const f in lat.p) row.p[f] = { n: lat.p[f].length, p50: r1(q(lat.p[f], 0.5)), p95: r1(q(lat.p[f], 0.95)), max: r1(Math.max(...lat.p[f])) }
        out.links.push(row)
    })
    // 戰況年齡：接收端每 100 ms 取樣時「畫面上用的那份戰況」是主控端多久以前送出的（q → 送出時間）；王的位置誤差：接收端畫面上的王 vs 主控端自己的王（同一時刻）
    const sortT = (st) => st.map((s) => s.t)
    const H = hostI >= 0 ? P[hostI].st : []
    const nearest = (arr, t) => { let lo = 0, hi = arr.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t < t) lo = m + 1; else hi = m } return arr[lo] }
    out.age = {}; out.bossErr = {}; out.mateErr = {}
    P.forEach((p, j) => {
        if (j === hostI) return
        const ages = [], errR = [], errS = []
        for (const s of p.st) { const ts = txS.get(String(s.q)); if (ts != null) ages.push(s.t - ts); const h = H.length ? nearest(H, s.t) : null; if (h && Math.abs(h.t - s.t) < 60 && s.bx != null && h.bx != null) { errR.push(Math.hypot(s.bx - h.bx, (s.by - h.by) / 0.7)); errS.push(Math.hypot(s.sx - h.sx, (s.sy - h.sy) / 0.7)) } }
        out.age[j] = { n: ages.length, p50: r1(q(ages, 0.5)), p95: r1(q(ages, 0.95)), max: r1(Math.max(...ages)) }
        out.bossErr[j] = { rendered_px: { p50: r1(q(errR, 0.5)), p95: r1(q(errR, 0.95)), max: r1(Math.max(...errR)) }, snapshot_px: { p50: r1(q(errS, 0.5)), p95: r1(q(errS, 0.95)) } }
    })
    // 隊友位置：A 的畫面上畫的 B（m.x,m.y）與 B 自己實際的位置（B 的 px,py）的距離
    const meOf = P.map((p) => (p.st.find((s) => s.me != null) || {}).me)
    P.forEach((p, a) => P.forEach((pb, b) => {
        if (a === b || meOf[b] == null) return
        const errs = [], errRaw = []
        for (const s of p.st) { const m = s.m && s.m[meOf[b]]; if (!m) continue; const t = nearest(pb.st, s.t); if (!t || Math.abs(t.t - s.t) > 60 || t.px == null) continue; errs.push(Math.hypot(m[0] - t.px, (m[1] - t.py) / 0.7)); errRaw.push(Math.hypot(m[2] - t.px, (m[3] - t.py) / 0.7)) }
        if (errs.length) (out.mateErr[a] = out.mateErr[a] || {})[b] = { rendered_px: { p50: r1(q(errs, 0.5)), p95: r1(q(errs, 0.95)) }, lastPacket_px: { p50: r1(q(errRaw, 0.5)), p95: r1(q(errRaw, 0.95)) } }
    }))
    // 出手→血條確認：自己對王的累計傷害 dc 增加的時間 → 主控端戰況（S.pl[自己].dc）也追上這個值並回到自己這邊的時間（含 p 上行、主控端處理、s 下行、兩邊的送出間隔與主執行緒排隊）
    out.ack = {}
    P.forEach((p, j) => {
        const st = p.st.filter((x) => x.dc != null && x.ack != null && x.ack >= 0); if (st.length < 5) return
        const lat = []; let jj = 0
        for (let i = 1; i < st.length; i++) {
            if (st[i].dc <= st[i - 1].dc || i % 3) continue
            if (jj < i) jj = i; while (jj < st.length && st[jj].ack < st[i].dc) jj++
            if (jj < st.length) lat.push(st[jj].t - st[i].t)
        }
        if (lat.length) out.ack[j] = { n: lat.length, p50: r1(q(lat, 0.5)), p95: r1(q(lat, 0.95)), max: r1(Math.max(...lat)) }
    })
    out.profiles = res.profiles
    return out
}
if (import.meta.url === 'file:///' + process.argv[1].replace(/\\/g, '/') || process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
    const all = files.map((f) => summarize(JSON.parse(fs.readFileSync(f, 'utf8'))))
    if (JSONOUT) console.log(JSON.stringify(all, null, 1))
    else for (const s of all) {
        console.log('\n==== ' + s.name, JSON.stringify(s.args))
        for (const o of s.inst) console.log(`#${o.i}${o.host ? ' [主控]' : ''} cpu×${o.cpu} ${o.vp} ${o.net}${o.voice ? ' +語音' : ''}  FPS ${o.fps}  幀 p50 ${o.frame.p50} p95 ${o.frame.p95} p99 ${o.frame.p99} max ${o.frame.max} ms  >33ms ${o.slow.gt33}% >50ms ${o.slow.gt50}% >100ms ${o.slow.gt100}%  JS/幀 ${o.jsCost.mean}（p95 ${o.jsCost.p95}）  迴圈延遲 p95 ${o.loopLag.p95} max ${o.loopLag.max}  長任務 ${o.longTasks.n}（${o.longTasks.totalMs} ms）  rx ${JSON.stringify(o.rx)}  tx ${JSON.stringify(o.tx)}${o.sSize ? '  S 大小 ' + JSON.stringify(o.sSize) + ' 送出間隔 ' + JSON.stringify(o.sSendGap) : ''}${o.sRecvGap ? '  收 S 間隔 ' + JSON.stringify(o.sRecvGap) : ''}  ws 積壓最大 ${o.wsBuffered.max}  heap ${JSON.stringify(o.heapMB)}  fetch ${o.fetch.n}`)
        console.log('單程延遲（送出→對方處理開始，ms）：'); for (const l of s.links) console.log('  →#' + l.to, 's', JSON.stringify(l.s), 'p', JSON.stringify(l.p))
        console.log('戰況年齡', JSON.stringify(s.age)); console.log('出手→血條確認', JSON.stringify(s.ack)); console.log('王位置誤差', JSON.stringify(s.bossErr)); console.log('隊友位置誤差', JSON.stringify(s.mateErr)); console.log('最終', JSON.stringify(s.final))
        console.log('中繼統計', JSON.stringify(s.broker))
    }
}
