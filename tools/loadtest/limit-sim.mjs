// 壓力測試：把「真正的遊戲用戶端」送出的 MQTT 發佈紀錄，用自架 MQTT 流量保護外掛（tools/mqtt/oldland-limit.c）同一套規則重放，
// 回答「正常玩家會不會被丟訊息或斷線」。規則與預設值逐行對照 oldland-limit.c 的 cb_acl／refill／violate（觀察模式只計數、正式模式會扣額度）。
//
//   node tools/loadtest/limit-sim.mjs <trace.jsonl> [更多…] [--stall 連線:第幾秒:毫秒;…] [--stallall 毫秒] [--opt all_msgs=60,…] [--json]
//     trace：tools/raid-lag/broker.mjs 的 GET /trace?file=… 錄下的每則發佈 [毫秒, 連線, 實例, 主題, 內容長度, retain]
//     --stall：模擬某條連線的網路卡住（例：手機切基地台、進電梯）：卡住期間送出的發佈在卡頓結束時一起到達（TCP 會把它們一次送出）
//     --stallall：每條連線各在自己的第一則之後 10 秒卡一次指定毫秒（最壞情況掃描）
// 輸出：每條連線的最大每秒則數／位元組（1 秒滑動視窗）、各額度剩餘的最低點（越接近 0 越危險）、會被丟掉／斷線的次數與原因、入口保險絲。
import fs from 'node:fs'

const argv = process.argv.slice(2), files = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'))
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const O = { all_msgs: 60, all_msgs_burst: 120, all_bytes: 524288, all_bytes_burst: 1048576, fan_msgs: 25, fan_msgs_burst: 50, fan_bytes: 16384, fan_bytes_burst: 49152, small_msgs: 5, small_msgs_burst: 15, global_msgs: 1500, global_bytes: 1048576, strike_kick: 200, strike_decay: 5 }
for (const kv of (arg('opt', '') || '').split(',').filter(Boolean)) { const [k, v] = kv.split('='); O[k] = +v }

// ── 主題分類（pub_class）
const ROOT = 'oldland-survivors/v1/'
const seg = (s, max) => { const m = /^[A-Za-z0-9_-]*/.exec(s)[0]; return m.length && m.length <= max && (s.length === m.length || s[m.length] === '/') ? m.length : 0 }
function cls(topic) {
    let t = topic; if (!t.startsWith(ROOT)) { const j = t.indexOf('/'); t = j >= 0 && t.slice(j + 1).startsWith(ROOT) ? t.slice(j + 1) : null }
    if (!t || topic.length > 160) return ['BAD', 0]
    const m = /^([a-z0-9]{1,16})\/(.*)$/.exec(t.slice(ROOT.length)); if (!m) return ['BAD', 0]
    const r = m[2]
    if (r === 'm') return ['FAN', 64]
    if (['c', 'rs', 'b', 'k', 'v'].includes(r)) return ['FAN', 2048]
    if (r[1] === '/') {
        const s = r.slice(2)
        if (r[0] === 'p') { const n = seg(s, 40); if (n && n === s.length) return ['FAN', 2048] }
        if (r[0] === 's') { const n = seg(s, 40); if (n && n === s.length) return ['BIG', 32768] }
        if (r[0] === 'w') { const n = seg(s, 40); if (n && n === s.length) return ['SMALL', 1024] }
        if (r[0] === 'f') { const n = seg(s, 40); if (n && n === s.length) return ['SMALL', 64] }
        if (r[0] === 'r') { const n = seg(s, 64); if (n && s[n] === '/' && (s[n + 1] === 'p' || s[n + 1] === 's') && s.length === n + 2) return ['BIG', 32768] }
    }
    return ['BAD', 0]
}
const kindOf = (topic) => { const r = topic.replace(/^.*?\/v1\/[a-z0-9]+\//, ''); return r.startsWith('r/') ? 'raid_' + r.slice(-1) : r.startsWith('p/') ? 'town_p' : r.split('/')[0] }

// ── 讀紀錄＋卡頓注入
let ev = []
for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (!line) continue; const [t, c, inst, topic, len, ret] = JSON.parse(line); ev.push({ t, c: f + '#' + c, inst, topic, len, ret, ta: t }) }
ev.sort((a, b) => a.t - b.t)
const first = new Map(); for (const e of ev) if (!first.has(e.c)) first.set(e.c, e.t)
const stalls = (arg('stall', '') || '').split(';').filter(Boolean).map((s) => { const [c, at, ms] = s.split(':'); return { c, at: +at * 1000, ms: +ms } })
const SA = +arg('stallall', 0)
for (const e of ev) {
    const t0 = first.get(e.c)
    for (const s of stalls) if (e.c.endsWith('#' + s.c) && e.t - t0 >= s.at && e.t - t0 < s.at + s.ms) e.ta = t0 + s.at + s.ms
    if (SA && e.t - t0 >= 10000 && e.t - t0 < 10000 + SA) e.ta = t0 + 10000 + SA
}
ev.sort((a, b) => a.ta - b.ta || a.t - b.t)

// ── 重放（正式模式：通過的才扣額度；違規記分、到 strike_kick 斷線並重新給一半爆發額度）
const C = new Map(), G = { gm: O.global_msgs * 2, gb: O.global_bytes * 2, glast: 0, fuse: 0 }
const ent = (c, t) => { let e = C.get(c); if (!e) { e = { last: t, am: O.all_msgs_burst / 2, ab: O.all_bytes_burst / 2, fm: O.fan_msgs_burst / 2, fb: O.fan_bytes_burst / 2, sm: O.small_msgs_burst / 2, st: 0, min: { am: 1e9, ab: 1e9, fm: 1e9, fb: 1e9, sm: 1e9 }, drop: {}, kick: 0, n: 0, kinds: {}, win: [], peak: { m: 0, b: 0, fm: 0, fb: 0 }, maxLen: {} }; C.set(c, e) } return e }
const viol = (e, why, pts) => { e.drop[why] = (e.drop[why] || 0) + 1; e.st += pts; if (e.st >= O.strike_kick) { e.st = 0; e.kick++; e.am = O.all_msgs_burst / 2; e.ab = O.all_bytes_burst / 2; e.fm = O.fan_msgs_burst / 2; e.fb = O.fan_bytes_burst / 2; e.sm = O.small_msgs_burst / 2 } }
for (const x of ev) {
    const t = x.ta / 1000, e = ent(x.c, t), [k, max] = cls(x.topic), kind = kindOf(x.topic)
    e.n++; e.inst = x.inst; e.kinds[kind] = (e.kinds[kind] || 0) + 1; e.maxLen[kind] = Math.max(e.maxLen[kind] || 0, x.len)
    // 1 秒滑動視窗（到達時間）
    const cost = x.len + x.topic.length + 4 // 外掛算 payloadlen + strlen(topic)；mount_point 'int/' 也在主題裡（+4）
    e.win.push([x.ta, cost, k === 'FAN']); while (e.win.length && e.win[0][0] <= x.ta - 1000) e.win.shift()
    let wb = 0, wf = 0, wfb = 0; for (const w of e.win) { wb += w[1]; if (w[2]) { wf++; wfb += w[1] } }
    e.peak.m = Math.max(e.peak.m, e.win.length); e.peak.b = Math.max(e.peak.b, wb); e.peak.fm = Math.max(e.peak.fm, wf); e.peak.fb = Math.max(e.peak.fb, wfb)
    if (k === 'BAD') { viol(e, 'topic', 10); continue } if (x.ret) { viol(e, 'retain', 10); continue } if (x.len > max) { viol(e, 'size', 10); continue }
    const dt = t - e.last; if (dt > 0) { e.am = Math.min(O.all_msgs_burst, e.am + O.all_msgs * dt); e.ab = Math.min(O.all_bytes_burst, e.ab + O.all_bytes * dt); e.fm = Math.min(O.fan_msgs_burst, e.fm + O.fan_msgs * dt); e.fb = Math.min(O.fan_bytes_burst, e.fb + O.fan_bytes * dt); e.sm = Math.min(O.small_msgs_burst, e.sm + O.small_msgs * dt); e.st = Math.max(0, e.st - O.strike_decay * dt); e.last = t }
    if (e.am < 1 || e.ab < cost) { viol(e, 'rate', 1); continue }
    if (k === 'FAN' && (e.fm < 1 || e.fb < cost)) { viol(e, 'rate-lobby', 1); continue }
    if (k === 'SMALL' && e.sm < 1) { viol(e, 'rate-small', 1); continue }
    if (k === 'FAN') {
        const gd = t - G.glast; if (gd > 0) { G.gm = Math.min(O.global_msgs * 2, G.gm + O.global_msgs * gd); G.gb = Math.min(O.global_bytes * 2, G.gb + O.global_bytes * gd); G.glast = t }
        if (G.gm < 1 || G.gb < cost) { G.fuse++; e.drop.fuse = (e.drop.fuse || 0) + 1; continue }
        G.gm -= 1; G.gb -= cost; e.fm -= 1; e.fb -= cost
    } else if (k === 'SMALL') e.sm -= 1
    e.am -= 1; e.ab -= cost
    for (const q of ['am', 'ab', 'fm', 'fb', 'sm']) if (e[q] < e.min[q]) e.min[q] = e[q]
}
const pct = (v, cap) => (v >= 1e9 ? '–' : Math.round((100 * v) / cap) + '%')
const rows = [...C.entries()].map(([c, e]) => ({ conn: c.split('#').pop(), inst: e.inst, n: e.n, kinds: e.kinds, maxLen: e.maxLen, peakMsgs1s: e.peak.m, peakBytes1s: e.peak.b, peakLobbyMsgs1s: e.peak.fm, peakLobbyBytes1s: e.peak.fb, minLeft: { all_msgs: pct(e.min.am, O.all_msgs_burst), all_bytes: pct(e.min.ab, O.all_bytes_burst), lobby_msgs: pct(e.min.fm, O.fan_msgs_burst), lobby_bytes: pct(e.min.fb, O.fan_bytes_burst), small: pct(e.min.sm, O.small_msgs_burst) }, drop: e.drop, kick: e.kick }))
const tot = { events: ev.length, conns: C.size, dropped: rows.reduce((a, r) => a + Object.values(r.drop).reduce((x, y) => x + y, 0), 0), kicks: rows.reduce((a, r) => a + r.kick, 0), fuse: G.fuse, stall: SA || stalls }
if (argv.includes('--json')) console.log(JSON.stringify({ tot, rows, opt: O }))
else {
    console.log(JSON.stringify(tot))
    for (const r of rows.filter((r) => !r.inst || !r.inst.startsWith('bot'))) console.log(JSON.stringify(r))
}
