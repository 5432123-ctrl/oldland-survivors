import fs from 'node:fs'
// 黑化聖誕老人（XmasSim）的快轉測試：N 個機器人直接餵模擬（不經網路），檢查階段、每一種招式、合作機制成功與失敗、冰封解救、
//   貢獻封頂與反作弊、演練同伴、遲到進場、存檔點接回、快照大小、結算形狀，以及「站在任何一個固定位置不動都會被打到」「每個大型圖形都留有安全區」。
//   node tools/test-xmas-sim.mjs [人數=20] [每人每秒傷害=1640] [--v]
import { XmasSim, XSIM_DEF } from './worldboss/xmas-sim.mjs'
import { WbSim } from './worldboss/wb-sim.mjs'
const { D, ed, dir8 } = globalThis.OL_WBDEF, { X, shapes, inShape } = globalThis.OL_XMASDEF
const N = +(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 20), DPS = +(process.argv[3] || 1640), V = process.argv.includes('--v')
let seed = 20261225; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
const DT = 1 / 8
// 一場：n 人、每人每秒 dps。o：{ mech 去敲鐘（預設 true）, thaw 會去救被冰封的人（預設 true）, cheat 0 號改封包, late 最後幾位晚到, restarts 服務重啟的時間點, cfg, still 站著不動的假人座標 }
function run(n, dps, o = {}) {
    const mech = o.mech !== false, cfg = { gather: 2, intro: 1, ...(o.cfg || {}) }
    let sim = new XmasSim(cfg, rnd), ri = 0; const bots = [], restarts = o.restarts || [], still = o.still || []
    for (let i = 0; i < n; i++) { sim.wall = 0; if (i < n - (o.late || 0)) sim.join(i, { name: 'b' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, late: i >= n - (o.late || 0) }) }
    still.forEach((q, j) => { const s = 60 + j; sim.join(s, { name: 'st' + j, cls: 'mage', lv: 50, uid: 'st' + j }); bots.push({ s, sq: 0, x: q[0], y: q[1], dc: [0, 0, 0, 0, 0], k: 0, dead: 0, stat: j, hits: [] }) })
    let wall = 0, evSeen = 0, bytes = 0, bmax = 0, snaps = 0, overlap = 0; const kinds = {}, log = [], pos = [], sched = [], safeMin = {}, R = { bnMax: 0, fz: 0, thawBy: 0, thawAuto: 0, stormx: [], vuDmg: 0, fzDmgBad: 0, unsafe: [] }
    while (sim.st < D.ST.WIN && wall < 2500) {
        wall += DT
        if (ri < restarts.length && sim.t >= restarts[ri]) { ri++; const q = sim.q; wall += 7; sim = XmasSim.load(JSON.parse(JSON.stringify(sim.dump())), wall, rnd); sim.q = q + 64 }
        const snap = sim.snapshot(), js = JSON.stringify(snap); bytes += js.length; snaps++; if (js.length > bmax) bmax = js.length
        if (snap.bn > R.bnMax) R.bnMax = snap.bn
        if (sim.st === D.ST.FIGHT) { pos.push([snap.b[0], snap.b[1], snap.b[2]]); if (!sim.jump) for (const ob of X.OBS) { const d = ed(snap.b[0], snap.b[1], ob[0], ob[1]); if (d < ob[2] + X.BR + 20) overlap = Math.max(overlap, ob[2] + X.BR + 20 - d) } }
        for (const v of snap.ev) {
            if (v[0] <= evSeen) continue; evSeen = v[0]; const k = v[2] === 'tg' ? 'tg:' + ((v[9] || {}).n || '') : v[2] === 'gift' ? 'gift' + v[5] : v[2]; kinds[k] = (kinds[k] || 0) + 1
            if (V || ['ph', 'tr', 'storm', 'stormx', 'bell', 'end', 'enr'].includes(v[2])) log.push(v.slice(1).join(' '))
            if (v[2] === 'rev') { const b = bots.find((q) => q.s === v[3]); if (b) { b.dead = 0; if (v[5]) { b.x = X.CAMP[0]; b.y = X.CAMP[1] } } }
            if (v[2] === 'fz') R.fz += v[3].length
            if (v[2] === 'thaw') { if (v[4] >= 0) R.thawBy++; else R.thawAuto++ }
            if (v[2] === 'stormx') R.stormx.push(v[3])
            for (const s of shapes(v)) sched.push({ at: v[1] + s.at, s, ev: v[2], grp: v[0] + ':' + (s.wave || 0) })
        }
        // 判定時刻：站著不動的假人有沒有被打到；同一個圖形（同一波）打完，戰場上還剩多少安全的地方
        const dueNow = []; for (let i = sched.length - 1; i >= 0; i--) if (sim.t >= sched[i].at) dueNow.push(sched.splice(i, 1)[0])
        if (dueNow.length) {
            for (const b of bots) if (b.stat != null && dueNow.some((q) => inShape(b.x, b.y, q.s))) b.hits.push(sim.t)
            const byG = {}; for (const q of dueNow) (byG[q.grp] || (byG[q.grp] = [])).push(q)
            for (const g in byG) { const L = byG[g], ev = L[0].ev; if (ev === 'stormx') continue; let tot = 0, safe = 0; for (let x = -740; x <= 740; x += 40) for (let y = -510; y <= 510; y += 28) { if (Math.hypot(x, y / D.YS) > X.R - 20) continue; tot++; if (!L.some((q) => inShape(x, y, q.s))) safe++ } const f = safe / tot; if (safeMin[ev] == null || f < safeMin[ev]) safeMin[ev] = f }
        }
        const frozen = []; for (const p of sim.pl.values()) if (p.fz) frozen.push(p)
        for (const b of bots) {
            if (b.late && sim.t < 120) continue
            if (b.late && !sim.pl.get(b.s)) sim.join(b.s, { name: 'b' + b.s, cls: 'mage', lv: 50, uid: 'u' + b.s })
            const p = sim.pl.get(b.s)
            if (sim.st === D.ST.FIGHT && !b.dead && b.stat == null && !p.fz) {
                const bi = b.s % 4, rank = Math.floor(b.s / 4); let busy = false, tx, ty
                if (mech && snap.m === 's' && rank < snap.bn + 1 && snap.bl[bi] < 100) { tx = X.BELL[bi][0]; ty = X.BELL[bi][1] + 40; busy = true } // 去敲鐘
                else if (o.thaw !== false && b.s % 5 === 4 && frozen.length) { const q = frozen[b.s % frozen.length]; tx = q.x + 20; ty = q.y + 10 }      // 去拆冰封禮物
                else { const B = snap.b, ang = b.s * 2.39996, r = b.s % 3 ? 200 : 400; tx = B[0] + Math.cos(ang) * r; ty = B[1] + Math.sin(ang) * r * D.YS }
                const dx = tx - b.x, dy = ty - b.y, dd = Math.hypot(dx, dy), st = Math.min(dd, 250 * DT); if (dd > 4) { b.x += dx / dd * st; b.y += dy / dd * st }
                if (!busy) b.dc[0] += (o.cheat && b.s === 0 ? 50000 : dps * (0.6 + rnd() * 0.8)) * DT
                if (rnd() < 0.3 * DT) b.k++
                if (rnd() < 0.004 * DT * (snap.ph + 1)) { b.dead = 1; b.dnT = sim.t }
            } else if (sim.st === D.ST.FIGHT && b.stat != null) b.dc[0] += dps * DT
            if (p.fz) { const d0 = p.dmg; b.dc[0] += 99999; sim.input(b.s, [++b.sq, b.x + 300, b.y, 0, 1, 80, b.dc.map(Math.round), b.k, 0, 1], wall); if (p.dmg !== d0 || p.x !== sim.pl.get(b.s).x) R.fzDmgBad++; b.x = p.x; b.y = p.y; continue } // 冰封中硬送傷害與位移：伺服器不採計
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (sim.t - b.dnT > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1], wall)
        }
        sim.step(DT, wall)
    }
    return { sim, r: sim.result(), log, kinds, avg: bytes / snaps, bmax, pos, overlap, bots, safeMin, R }
}
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '  ok  ' : 'FAIL  ') + m + (x !== undefined ? '  ' + JSON.stringify(x) : '')) }

// ── 1. 設定：場次設定混著古龍的數值也不受影響
{
    const s = new XmasSim({ gather: 300, intro: 25, limit: 900, late: 600, perHp: 200000, hpN: 20, hpExp: 0.5, minN: 10, vuCrash: 12, v2: { perHp: 1 }, boss: 'xmas', bots: 24 })
    ok(s.C.hp12 === XSIM_DEF.hp12 && s.C.gather === 300 && s.C.limit === 900 && s.C.late === 600 && s.C.bots === 24 && s.C.boss === 'xmas', '只採用排程與人數曲線的欄位，古龍的 perHp 不影響聖誕 BOSS', [s.C.perHp, s.C.limit])
    ok(s.hpFor(12) === 10800000 && s.hpFor(6) === 5400000 && s.hpFor(18) === 16200000 && s.hpFor(24) === 21600000 && s.hpFor(36) === 32400000 && s.hpFor(1) === 900000 && s.hpFor(0) === 900000, '生命依人數等比例：12 人 1080 萬、6 人一半、24 人兩倍、36 人三倍；古龍的 minN／hpExp 不影響', [s.hpFor(6), s.hpFor(12), s.hpFor(24)])
    ok(new XmasSim({ xPerHp: 40000, perHp: 200000 }).C.hp12 === 480000 && new XmasSim({ xHp12: 6000000, perHp: 200000 }).C.hp12 === 6000000 && new XmasSim({ perHp: 200000 }).C.hp12 === XSIM_DEF.hp12, 'xHp12／xPerHp（每人份）才會覆蓋生命基準')
    const d = new XmasSim(s.C); ok(d.C.hp12 === s.C.hp12 && d.C.gather === 300 && d.C.bots === 24, '存檔點裡的完整設定載回來不變')
}
// ── 2. 基準場：N 人認真打、做機制
const a = run(N, DPS)
if (V) console.log(a.log.join('\n'))
console.log(`${N} 人、每人 ${DPS}/秒、做機制：${a.r.res}　${a.r.t} 秒（${(a.r.t / 60).toFixed(1)} 分）　階段時間 ${a.r.phT}　煤暴 ${a.r.storm[0]} 次、鐘聲齊鳴 ${a.r.storm[1]} 次　快照平均 ${Math.round(a.avg)}B 最大 ${a.bmax}B`)
console.log('  出招次數', JSON.stringify(a.kinds))
ok(a.r.res === 'win' && a.r.t >= 480 && a.r.t <= 660, '基準 20 人：8～11 分鐘內擊殺', a.r.t)
ok(a.r.phT[2] > 60 && a.r.phT[3] > a.r.phT[2] + 60, '三個階段都有夠長的時間（第二、三階段各超過一分鐘才轉）', a.r.phT)
for (const k of ['tg:slam', 'tg:slam2', 'tg:sweep', 'tg:sweep2', 'tg:leap', 'tg:coal', 'gift0', 'gift1', 'gift2', 'mark', 'wrap', 'fz', 'lane', 'chk', 'storm', 'stormx', 'bell', 'tr', 'vu']) ok(a.kinds[k] > 0, '出現過：' + k, a.kinds[k] || 0)
ok(a.r.storm[0] >= 3 && a.r.storm[1] >= 2, '合作機制（成功的路）：會去敲鐘的隊伍多次把他震暈', a.r.storm)
ok(a.R.stormx.includes(1), '鐘聲齊鳴 → stormx 1（煤暴取消、暈眩、易傷）')
ok(a.R.fz > 0 && a.R.thawBy > 0, '有人被包成冰封禮物、被隊友拆出來', [a.R.fz, a.R.thawBy, a.R.thawAuto])
ok(a.R.fzDmgBad === 0, '冰封中送來的傷害與位移不採計')
ok(a.r.rows.every((r) => r.tier >= 0 && r.tier <= 3 && Number.isFinite(r.sc)), '每個人都有等級與分數')
{ const t = [0, 0, 0, 0]; a.r.rows.forEach((r) => t[r.tier]++); console.log('  等級分布（無／1／2／3）', t, '稱號', a.r.titles); ok(t[3] >= 1 && t[3] <= Math.ceil(N * 0.2) + 3 && t[1] + t[2] + t[3] >= N - 1, '英雄約前 20%（加稱號得主），認真打的人都有獎勵', t) }
ok(a.r.rows.some((r) => r.bell > 0) && a.r.rows.reduce((s, r) => s + r.bz, 0) > 20, '敲鐘計入貢獻（rows 的 bell、bz）')
ok(a.r.rows.reduce((s, r) => s + r.res, 0) > 0, '救援與解凍計入貢獻')
{ const r0 = a.r.rows[0], keys = ['slot', 'tier', 'sc', 'dmg', 'res', 'bz', 'downs', 'act', 'bell']; ok(keys.every((k) => k in r0) && a.r.res === 'win' && typeof a.r.t === 'number' && typeof a.r.n === 'number' && Array.isArray(a.r.flags) && a.r.titles && a.r.boss === 'xmas', '結算的形狀：{ res, t, n, rows:[{slot,tier,sc,dmg,res,bz,downs,act,pots,bell}], titles, flags }', Object.keys(r0).join(',')) }
// ── 3. 快照大小：50 人場和古龍比
{
    const b50 = run(50, DPS)
    const dr = new WbSim({ gather: 2, intro: 1 }, rnd); for (let i = 0; i < 50; i++) { dr.wall = 0; dr.join(i, { name: 'b' + i, cls: 'mage', uid: 'u' + i }) }
    let w = 0, by = 0, n = 0, mx = 0; const dcs = Array.from({ length: 50 }, () => [0, 0, 0, 0, 0])
    while (dr.st < D.ST.WIN && w < 400) { w += DT; for (let i = 0; i < 50; i++) { dcs[i][0] += 1640 * DT; dr.input(i, [w * 1000 | 0, (i - 25) * 20, 200, 0, 1, 80, dcs[i].map(Math.round), 0, 0, 1], w) } dr.step(DT, w); const L = JSON.stringify(dr.snapshot()).length; by += L; n++; if (L > mx) mx = L }
    console.log(`50 人：${b50.r.res} ${b50.r.t} 秒　快照平均 ${Math.round(b50.avg)}B 最大 ${b50.bmax}B　（古龍 50 人：平均 ${Math.round(by / n)}B 最大 ${mx}B）`)
    ok(b50.r.res === 'win' && Math.abs(b50.r.t - a.r.t) < a.r.t * 0.15, '生命依人數等比例：50 人和 20 人的擊殺時間差不多（人多不會過快擊殺）', [b50.r.t, a.r.t])
    ok(b50.avg <= by / n * 1.15 && b50.bmax <= Math.max(mx * 1.2, 3600) && b50.bmax < 8000, '快照大小在古龍的頻寬預算內（平均不超過古龍的 1.15 倍）', [Math.round(b50.avg), b50.bmax])
    ok(b50.r.storm[1] >= 1 && b50.R.bnMax === 5, '50 人：每座鐘要 5 人，敲得響', [b50.R.bnMax, b50.r.storm])
}
// ── 4. 合作機制（失敗的路）：沒有人去敲鐘
{
    const f = run(N, DPS, { mech: false })
    console.log(`不敲鐘：${f.r.res} ${f.r.t} 秒　煤暴 ${f.r.storm[0]} 次、成功 ${f.r.storm[1]} 次`)
    ok(f.r.storm[0] >= 3 && f.r.storm[1] === 0 && f.R.stormx.every((x) => x === 0) && f.kinds.enr >= 3, '沒有人敲鐘：每次煤暴都落下、他進入狂怒', f.r.storm)
    ok(f.r.res === 'win' || f.r.ph === 3, '失敗有代價但不會卡關：照樣打得下去（沒有鎖血、沒有滅團判定）', [f.r.res, f.r.t])
    ok(f.r.t > a.r.t, '不做機制比做機制慢（少了暈眩易傷）', [f.r.t, a.r.t])
    ok(f.r.rows.every((r) => r.bell === 0), '沒敲鐘就沒有敲鐘貢獻')
}
// ── 5. 人少的場次：1 人、3 人（演練）
{
    const s1 = run(1, 26000), s3 = run(3, 9000)
    console.log(`1 人：${s1.r.res} ${s1.r.t} 秒 煤暴 ${s1.r.storm}　｜ 3 人：${s3.r.res} ${s3.r.t} 秒 煤暴 ${s3.r.storm}`)
    ok(s1.r.storm[1] >= 1 && s1.sim.bn === 1, '1 人：敲響一座鐘就成立', s1.r.storm)
    ok(s3.r.storm[1] >= 1, '3 人：敲響三座鐘就成立', s3.r.storm)
    ok(s1.R.thawAuto > 0 || s1.R.fz === 0, '1 人被冰封：沒有人能救，很快自己掙脫', [s1.R.fz, s1.R.thawAuto])
}
// ── 6. 反作弊：改封包的人
{
    const c = run(20, DPS, { cheat: true }), r0 = c.r.rows.find((r) => r.slot === 0), avg = c.r.rows.reduce((s, r) => s + r.dmg, 0) / c.r.rows.length
    console.log('作弊者被採計', r0.dmg, '平均', Math.round(avg), '超出', r0.over, JSON.stringify(c.r.flags))
    ok(r0.dmg < avg * 8, '改封包的人最多是一般玩家的幾倍（中位數 × 4 的上限）', +(r0.dmg / avg).toFixed(1)); ok(c.r.flags.length === 1 && c.r.flags[0].kind === 'dmg_over', '留下異常紀錄')
    const s = new XmasSim({ gather: 2, intro: 1 }, rnd); s.wall = 0; s.join(0, { uid: 'u0' })
    ok(s.input(0, 'x', 1) === false && s.input(9, [1], 1) === false && s.input(0, [5, 1e9, -1e9, 99, 4095, 999, 'x', -5, 0, 1], 1) === true && s.input(0, [5, 0, 0, 0, 0, 80, [0], 0, 0, 1], 1.2) === false, '壞封包、不存在的位置、重送的序號都不採用；座標與生命被夾在範圍內', [s.pl.get(0).x, s.pl.get(0).hp])
}
// ── 7. 遲到進場、打不完、服務重啟
{
    const l = run(20, DPS, { late: 3 }), lr = l.r.rows.filter((r) => r.late)
    ok(l.r.res === 'win' && lr.length === 3 && lr.every((r) => r.tier >= 1), '開戰後才到的人：照樣進場、有貢獻就有獎勵', lr.map((r) => [r.slot, r.tier, r.act]))
    const s = new XmasSim({ gather: 2, intro: 1 }, rnd); for (let i = 0; i < 12; i++) { s.wall = 0; s.join(i, { uid: 'u' + i }); s.input(i, [1, 0, 300, 0, 1, 80, [0], 0, 0, 1], 0.1) } let w = 0.1; while (s.st < D.ST.FIGHT) { w += DT; for (let i = 0; i < 12; i++) s.input(i, [w * 1000 | 0, 0, 300, 0, 1, 80, [0], 0, 0, 1], w); s.step(DT, w) }
    const mx0 = s.mx, per = XSIM_DEF.hp12 / 12; ok(mx0 === per * 12, '開戰時在場 12 人：1080 萬', mx0)
    s.join(30, { uid: 'u30' }); ok(s.mx === mx0 && s.pl.get(30).late, '中途加入但還沒出手：生命不變（掛在場內不出手不會幫倒忙，也拿不到獎勵）', s.mx)
    s.hit(s.pl.get(0), mx0 / 2); const f0 = s.hp / s.mx; s.hit(s.pl.get(30), 1000); ok(s.mx === mx0 + per && Math.abs((s.hp + 1000) / s.mx - f0) < 1e-6, '中途加入的人第一次打中：最大生命多一人份、現有生命按當下比例補（血條百分比不跳動）', [s.mx, +(s.hp / s.mx).toFixed(4), +f0.toFixed(4)])
    { const m1 = s.mx; s.hit(s.pl.get(30), 1000); s.pl.get(3).seen = -1e9; s.pl.get(4).dead = true; s.step(DT, w += DT); ok(s.mx === m1, '同一個人不重複計入；有人離線、倒地，生命都不會變少', s.mx) }
    const d = run(6, 300); console.log(`弱隊 6 人：${d.r.res} ${d.r.t} 秒 階段 ${d.r.ph}`); ok(d.r.res === 'fail' && d.r.t === 900, '打不完：15 分鐘時限到＝失敗（沒有全滅機制）', d.r.t)
    ok(d.r.rows.every((r) => r.tier >= 1), '失敗的場次：有貢獻的人仍有等級（資料庫給少量聖誕點數）')
    const e = run(N, DPS, { restarts: [-1, 150, 420] }); console.log(`重啟 3 次（集結中、第一階段、第二階段之後）：${e.r.res} ${e.r.t} 秒`)
    { const t0 = a.r.rows.filter((r) => r.tier >= 1).length, t1 = e.r.rows.filter((r) => r.tier >= 1).length; ok(e.r.res === 'win' && Math.abs(e.r.t - a.r.t) < 150 && e.r.rows.length === N && t1 >= t0 - 2 && e.sim instanceof XmasSim, '服務重啟後接回同一場：打得完、每個人的貢獻都還在', [e.r.t, t1]) }
}
// ── 8. 演練同伴（Beta 測試場：1 位真人＋24 位同伴）
{
    const mk = (helps) => {
        const sim = new XmasSim({ gather: 2, intro: 1, bots: 24 }, rnd), bots = []
        for (let i = 0; i < 24; i++) { const slot = 49 - i; sim.wall = 0; sim.join(slot, { uid: 'tb' + slot, name: '演練兵' + i }); bots.push({ slot, sq: 0, x: (rnd() - 0.5) * 500, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, dnT: 0, ox: (rnd() - 0.5) * 260, oy: (rnd() - 0.5) * 120 }) }
        sim.join(0, { uid: 'human', name: '我' }); const me = { x: 0, y: 300, sq: 0, dc: 0 }
        let w = 0
        while (sim.st < D.ST.WIN && w < 1500) {
            w += DT; const s = sim.snapshot()
            if (sim.st === D.ST.FIGHT) { let tx = s.b[0], ty = s.b[1] + 160; if (helps && s.m === 's') { const i = s.bc.findIndex((c, j) => s.bl[j] < 100 && c < s.bn); if (i < 0) { tx = me.x; ty = me.y } else { tx = X.BELL[i][0]; ty = X.BELL[i][1] + 40 } } else me.dc += 1640 * DT; const dx = tx - me.x, dy = ty - me.y, dd = Math.hypot(dx, dy), st = Math.min(dd, 250 * DT); if (dd > 4 && !sim.pl.get(0).fz) { me.x += dx / dd * st; me.y += dy / dd * st } }
            sim.input(0, [++me.sq, me.x, me.y, 0, 1, 80, [Math.round(me.dc)], 0, 0, 1], w); sim.botsTick(bots, DT, w); sim.step(DT, w)
        }
        return sim.result()
    }
    const h = mk(true), nh = mk(false)
    console.log(`演練：真人去補第四座鐘 → ${h.res} ${h.t} 秒（${(h.t / 60).toFixed(1)} 分）煤暴 ${h.storm}　｜ 真人不去 → ${nh.res} ${nh.t} 秒 煤暴 ${nh.storm}`)
    ok(h.res === 'win' && h.t >= 420 && h.t <= 720, '1 人＋24 位同伴的演練：打得完，長度接近正式場（7～12 分鐘）', h.t)
    ok(h.storm[1] >= 2 && h.rows.find((r) => r.slot === 0).bell >= 2, '真人補上少一個人的那座鐘 → 鐘聲齊鳴（成功的路）', h.storm)
    ok(nh.storm[1] === 0 && nh.storm[0] >= 3, '真人不去 → 只響三座、煤暴落下（失敗的路）；同伴不會替真人把機制做完', nh.storm)
    ok(h.rows.filter((r) => String(r.uid).startsWith('tb')).length === 24, '同伴照常出現在結果裡（資料庫的名單沒有它們，不會有獎勵）')
}
// ── 9. 走動、朝向、障礙物；沒有站著不動就安全的位置；每個大型圖形都留有安全區
{
    const SPOTS = [[0, 330, '營火前'], [0, -60, '舞台中央'], [0, -330, '工坊大門前'], [-500, -140, '左上鐘旁'], [440, 320, '右下鐘旁'], [-680, 0, '最左邊'], [690, 20, '最右邊'], [0, 505, '最南邊'], [-300, 120, '左中'], [330, -200, '右上']]
    const z = run(20, DPS, { still: SPOTS.map((q) => [q[0], q[1]]) }), T = z.r.t
    const dirs = new Set(z.pos.map((q) => q[2])), xs = z.pos.map((q) => q[0]), ys = z.pos.map((q) => q[1])
    console.log(`走動：方向 ${[...dirs].sort().join(',')}　x ${Math.min(...xs)}～${Math.max(...xs)}　y ${Math.min(...ys)}～${Math.max(...ys)}　（${T} 秒）`)
    ok(dirs.size === 8, '八個方向都用到（會轉身追擊）', dirs.size); ok(Math.max(...xs) - Math.min(...xs) > 500 && Math.max(...ys) - Math.min(...ys) > 300, '在戰場上到處移動（不是站樁）')
    ok(z.overlap === 0, '不會擠進障礙物（玩家不會被夾住）', Math.round(z.overlap))
    for (const b of z.bots) if (b.stat != null) { const h = [0, ...b.hits, T]; let g = 0; for (let i = 1; i < h.length; i++) g = Math.max(g, h[i] - h[i - 1]); const q = SPOTS[b.stat]; console.log(`  站著不動・${q[2]}：被打 ${b.hits.length} 次、最長 ${Math.round(g)} 秒沒事`); ok(b.hits.length >= T / 30 && g < 100, `站在${q[2]}不動不安全`, [b.hits.length, Math.round(g)]) }
    console.log('  每種圖形判定瞬間，戰場上最少還有多少安全面積', JSON.stringify(Object.fromEntries(Object.entries(z.safeMin).map(([k, v]) => [k, +(v * 100).toFixed(0) + '%']))))
    for (const k of ['tg', 'gift', 'lane', 'chk']) ok(z.safeMin[k] >= 0.25, `${k}：判定的瞬間至少四分之一的戰場是安全的（看得懂、走得到）`, +(z.safeMin[k] || 0).toFixed(2))
}
// 進場前要先載好戰場借用的副本素材包（2026-12-22 事故：永夜雪原少了這一步，選別的副本的帳號 startGame 直接返回、進不去；古龍一直有載）
{
    const rd = (f) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
    const en = (src) => { const a = src.indexOf("E.rpc('wb_join')"); return src.slice(a, a + 200) }
    ok(/E\.loadSet\(E\.wbSet\(\)\)/.test(en(rd('xmasboss.js'))), '永夜雪原進場：先載戰場借用的副本素材包')
    ok(/E\.loadSet\(E\.wbSet\(\)\)/.test(en(rd('wb.js'))), '血月裂隙進場：先載戰場借用的副本素材包')
    ok(/wbSet: \(\) => DUNGEONS\[0\]\.set/.test(rd('game.js')) && /startGame\(0, 0\)/.test(rd('game.js')), 'wbSet 與 wbGo 用的是同一個副本（第一個）')
}
process.exit(fail ? 1 : 0)
