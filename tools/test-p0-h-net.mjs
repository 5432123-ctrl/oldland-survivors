// 城鎮同步改版（T-F04）的規則測試：直接測 src/net.js 的 lobby（送出時機、格式、推算、額度），不開瀏覽器、不連線。
//   node tools/test-p0-h-net.mjs
// 「順不順」用數字比：同一段走法、同樣的網路延遲與抖動，改版前（每 0.12 秒送一次位置）與改版後（照速度推算）畫在別人畫面上的角色，
//   和真正的位置差多少（扣掉網路延遲）、每一幀的移動速度忽快忽慢多少。
import fs from 'node:fs'
import vm from 'node:vm'
let bad = 0; const ok = (c, m, x) => { console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x))); if (!c) bad++ }
const ctx = { window: {}, TextEncoder, TextDecoder, Uint8Array, Math, console, Date, Number, WebSocket: class { }, setTimeout, clearTimeout }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(new URL('../src/net.js', import.meta.url), 'utf8'), ctx)
const L = ctx.window.OLNet.lobby

console.log('格式')
{
    const h = L.here(12, 5, 949.6, 750.2, 1); ok(h === 'L12,5,950,750,1' && h.length < 22, '心跳約 15 位元組', h)
    const m = L.mark(h); ok(m.k === 'here' && !m.q && m.c === 12 && m.v === 5 && m.x === 950 && m.y === 750 && m.f === 1, '心跳讀得回來', m)
    const b = L.mark(L.here(3, 9, 1, 2, 0, 183, 4, 1)); ok(b.q && b.t === 183 && b.vw === 4, '出征中的心跳帶經過秒數與觀戰人數；Q＝請大家回報位置', b)
    ok(['L1,2,3', 'L1,2,99999,3,0', 'L1,2,3,4,7', 'Lx,1,1,1,1', 'L1,2,3,4,0,5'].every((x) => L.mark(x) === null), '格式不對的心跳不採用')
    ok(L.mark('A7').k === 'away' && L.mark('').k === 'leave' && L.mark('H7,k0123456789abcde').k === 'beat', '離開、暫離、背景在線訊號的規則不變')
    const c = L.card('N7[1,2,3]'); ok(c.n && c.v === 7 && c.a.length === 3 && !L.card('C8[1]').n && !L.card('C8{"a":1}') && !L.card('C[1]') && !L.card('C8[1'), '名片：N 剛上線／C 更新，壞掉的內容不採用')
    const s = { x: 950, y: 750, f: 1, vx: -126, vy: 126 }, t = L.moveMsg('ab12cd34', 104, s, 5), r = L.move(t); ok(r.id === 'ab12cd34' && r.c === 104 && r.vx === -126 && r.d === 5 && t.length <= 40, '移動：' + t.length + ' 位元組，讀得回來', t)
    ok(L.moveMsg('x'.repeat(16), 999999999, { x: 1810, y: 1357, f: 2, vx: -450, vy: -450 }, 7).length <= 64, '移動最長也在中繼的 64 位元組以內')
    ok(['', 'a,1,2,3', 'a b,1,2,3,4,1,0,0', 'a,1,2,3,9,1,0,0', 'a,1,2,3,4,1,9999,0', 'a,1,2,3,4,1,0,0,5'].every((x) => L.move(x) === null), '格式不對的移動不採用')
}

console.log('送出時機')
const rnd = (() => { let s = 12345; return () => (s = (s * 16807) % 2147483647) / 2147483647 })()
// 走法：每幀給 [x, y, f]。kb 鍵盤（八方向、常換方向）、js 搖桿（角度一直晃）、line 直走、wall 貼著牆滑、dash 每 2 秒衝刺
function path(kind, sec) {
    const P = []; let x = 900, y = 700, a = 0, leg = 0, f = 1, dash = 0
    for (let i = 0; i < sec * 60; i++) {
        const dt = 1 / 60; leg -= dt
        if (kind === 'line') { a = Math.floor(i / 180) % 2 ? Math.PI : 0; f = 1 }
        else if (leg <= 0) { f = f && rnd() < 0.35 ? 0 : 1; leg = f ? 0.4 + rnd() * (kind === 'js' ? 4 : 1.6) : 0.4 + rnd(); a = rnd() * 6.283; if (kind !== 'js') a = Math.round(a / 0.7854) * 0.7854; if (Math.hypot(x - 900, y - 700) > 400) a = Math.atan2(700 - y, 900 - x) }
        if (kind === 'js' && f) a += (rnd() - 0.5) * 0.1 + Math.sin(i / 40) * 0.02
        if (kind === 'dash' && i % 120 === 60) dash = 0.3
        const v = dash > 0 ? 430 : 178; dash -= dt
        if (f || dash > 0) { x += Math.cos(a) * v * dt; if (kind === 'wall') y += Math.max(0, Math.sin(a)) * v * dt * 0.4; else y += Math.sin(a) * v * dt }
        P.push([x, y, dash > 0 ? 2 : f])
    }
    return P
}
const NETW = (t) => t + 60 + rnd() * 80 // 單程 60～140 ms
function run(P, n, old) {
    const q = [], s = L.sender(), o = { x: P[0][0], y: P[0][1], tx: P[0][0], ty: P[0][1] }; let rel = 0, last = -1e9, key = '', sent = 0, bytes = 0; const R = []
    P.forEach(([x, y, f], i) => {
        const t = i * 1000 / 60; let m = null
        if (old) { const k = [Math.round(x), Math.round(y), f].join(); if ((k !== key && t - last >= 120) || t - last >= 2500) { key = k; last = t; m = [Math.round(x), Math.round(y), f, 0, 0]; bytes += 125 } }
        else { L.track(s, x, y, f, 1 / 60); if (L.due(s, x, y, f, t, n)) { m = [s.x, s.y, s.f, s.vx, s.vy]; bytes += L.moveMsg('ab12cd34', 12, s, 0).length } }
        if (m) { sent++; rel = Math.max(rel, NETW(t)); q.push([rel, m]) }
        while (q.length && q[0][0] <= t) { const [, v] = q.shift(); if (old) { o.tx = v[0]; o.ty = v[1] } else L.put(o, v[0], v[1], v[2], v[3], v[4], t) }
        const [tx, ty] = old ? [o.tx, o.ty] : L.at(o, t), k = Math.min(1, 9 / 60), px = o.x, py = o.y; o.x += (tx - o.x) * k; o.y += (ty - o.y) * k
        R.push([o.x, o.y, Math.hypot(o.x - px, o.y - py) * 60])
    })
    // 找最貼近的延遲（別人看到的一定慢一點），量剩下的誤差；速度抖動＝真的在直線等速走的時候，畫面上每幀速度的標準差
    let best = null
    for (let d = 0; d <= 24; d++) { const e = []; for (let i = d + 30; i < P.length; i++) e.push(Math.hypot(R[i][0] - P[i - d][0], R[i][1] - P[i - d][1])); e.sort((a, b) => a - b); const p95 = e[(e.length * 0.95) | 0]; if (!best || p95 < best.p95) best = { lagMs: Math.round(d * 1000 / 60), p50: +e[e.length >> 1].toFixed(1), p95: +p95.toFixed(1), max: +e[e.length - 1].toFixed(1) } }
    const sp = []; for (let i = 90; i < P.length; i++) { let st = true; const v0x = P[i - 60][0] - P[i - 61][0], v0y = P[i - 60][1] - P[i - 61][1]; for (let j = i - 59; j <= i && st; j++) if (Math.abs(P[j][0] - P[j - 1][0] - v0x) > 0.01 || Math.abs(P[j][1] - P[j - 1][1] - v0y) > 0.01) st = false; if (st && Math.hypot(v0x, v0y) > 2) sp.push(R[i][2]) }
    const mean = sp.reduce((a, b) => a + b, 0) / (sp.length || 1), sd = Math.sqrt(sp.reduce((a, b) => a + (b - mean) ** 2, 0) / (sp.length || 1))
    return { perSec: +(sent / (P.length / 60)).toFixed(2), Bps: Math.round(bytes / (P.length / 60)), ...best, shake: sp.length ? +(100 * sd / mean).toFixed(1) : null }
}
for (const [k, nm] of [['kb', '鍵盤'], ['js', '搖桿'], ['line', '直走來回'], ['wall', '貼牆滑'], ['dash', '走路＋衝刺']]) {
    const P = path(k, 120), a = run(P, 20, true), out = [20, 90, 180, 300].map((n) => [n, run(P, n, false)])
    console.log(`  ${nm} 改版前　每秒 ${a.perSec} 則 ${a.Bps} B　誤差 p50 ${a.p50} p95 ${a.p95} px（落後 ${a.lagMs} ms）　等速時速度抖動 ${a.shake}%`)
    for (const [n, b] of out) console.log(`  ${nm} ${String(n).padStart(3)} 人　每秒 ${b.perSec} 則 ${b.Bps} B　誤差 p50 ${b.p50} p95 ${b.p95} px（落後 ${b.lagMs} ms）　速度抖動 ${b.shake}%`)
    const b = out[0][1], z = out[3][1]
    ok(b.perSec < a.perSec * 0.62 && z.perSec <= 3.4, `${nm}：則數減少，人多時每秒不超過 3.4 則`, [a.perSec, b.perSec, z.perSec])
    ok(b.p95 <= a.p95 * 1.25 + 2 && z.p95 <= 32, `${nm}：畫面誤差和以前相當，300 人時 p95 在 32 px（約半個角色）以內`, [a.p95, b.p95, z.p95])
    if (a.shake !== null) ok(b.shake <= a.shake && z.shake <= a.shake + 2, `${nm}：等速走路時不會比以前一頓一頓`, [a.shake, b.shake, z.shake])
}
{
    const s = L.sender(); let n = 0; for (let t = 0; t < 60000; t += 16) { L.track(s, 900, 700, 0, 0.016); if (L.due(s, 900, 700, 0, t, 10)) n++ } ok(n === 1, '站著 60 秒：移動只送第一則')
    let k = 0; for (let t = 60000; t < 61000; t += 16) { const x = 900 + (t - 59984) * 0.178; L.track(s, x, 700, 1, 0.016); if (L.due(s, x, 700, 1, t, 10)) k++ } const f = L.due(s, s.px, 700, 0, 61130, 10); ok(k <= 2 && f && s.f === 0 && !s.vx, '起步馬上送、停下馬上送，中間不送', { k, s })
}

console.log('收的一方')
{
    const o = {}; L.put(o, 100, 100, 1, 178, 0, 1000); ok(L.at(o, 2000)[0] === 278 && L.going(o, 2000), '照速度往前推算')
    const e = L.at(o, 9000); ok(Math.round(e[0]) === Math.round(100 + 178 * L.EXT_MS / 1000) && !o.moving, '後面的訊息不見了：最多推算 2.6 秒就停下，不會一直走出去', e)
    L.put(o, 300, 100, 0, 178, 0, 9000); ok(L.at(o, 9500)[0] === 300 && !L.going(o, 9500), '停下：回到準確的位置')
}

console.log('暫離與額度')
{
    const M = new Map([['a', { seen: 0, afk: false }]]), nv = () => ''
    L.prune(M, 31000, nv); ok(!M.get('a').afk, '漏一則心跳（31 秒）：不顯示暫離'); L.prune(M, 37000, nv); ok(M.get('a').afk, '連續漏兩則（37 秒）：顯示暫離'); L.prune(M, 61000, nv); ok(!M.size, '60 秒沒消息：移除（規則不變）')
    const b = { n: 8, t: 0 }; let n = 0; for (let t = 0; t < 10000; t += 10) if (L.take(b, t)) n++; ok(n >= 36 && n <= 38, '只回給一個人的訊息：10 秒最多 38 則（中繼每條連線允許 65 則）', n)
    ok(L.rateOf(10)[1] === 120 && L.rateOf(300)[1] === 300 && L.rateOf(1e6)[1] === 300, '人越多，最短間隔越長')
}
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
