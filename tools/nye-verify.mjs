// 跨年活動（T-NYE）的實頁驗收：本機 PGlite＋兩個無頭 Chrome（同一台伺服器、兩個玩家）。只連本機。
//   node tools/nye-verify.mjs <輸出資料夾> [touch]
// 驗證：①兩個玩家裝置時鐘差 7 分鐘，倒數與煙火進度仍然一致（以伺服器時間為準） ②演出中重新整理：直接接上目前進度、不重播公告
//       ③煙火每一幀花的時間（效能） ④煙火結束後粒子清空、燈亮回來；活動結束後天色、介面、暫時狀態全部還原
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const [out = 'nye-verify', touch = ''] = process.argv.slice(2), TOUCH = touch === 'touch'
const PO = +(process.env.NYE_PORT || 0), ports = { db: 54691 + PO, web: 5691 + PO, cdp: 9691 + PO }
fs.mkdirSync(out, { recursive: true })
let bad = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 400))) }
const sz = TOUCH ? { w: 740, h: 360 } : { w: 1280, h: 720 }
const A = await boot({ ports, ...sz, touch: TOUCH, limit: 900000, wait: 60000 })
const B = await boot({ ports: { ...ports, cdp: ports.cdp + 20 }, share: 0, name: '巡路人乙', ...sz, touch: TOUCH, limit: 900000, wait: 60000 })
const ea = (x) => evaluate(A.c, x), eb = (x) => evaluate(B.c, x)
const shot = async (P, nm) => fs.writeFileSync(path.join(out, nm + '.jpg'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })).data, 'base64'))
const ST = `(() => { const g = window.__game, M = g.NYE, F = M.F; let n = 0; if (F.life) for (let i = 0; i < F.cap; i++) if (F.life[i] > 0) n++; return { d: M.rel(), srv: Date.now() + M.N.skew, cur: F.cur, n, cap: F.cap, lit: M.lit(), clear: M.clear(), dn: g.DN.n, mul: g.DN.mul.join(','), ui: (document.querySelector('#nyeUi') || {}).innerText || '', hasUi: !!document.querySelector('#nyeUi'), skew: M.N.skew, err: window.__err, nerr: M.N.err || 0 } })()`
const both = async () => { const [a, b] = await Promise.all([ea(ST), eb(ST)]); return { a, b } }
const until = async (t) => { for (;;) { const d = await ea('window.__game.NYE.rel()'); if (d >= t) return; await sleep(Math.min(500, Math.max(30, (t - d) * 1000 - 30))) } }
const setMid = (ms) => Promise.all([ea, eb].map((e) => e(`(() => { window.__game.NYE.N.test = ${ms}; return 1 })()`)))
try {
    for (const e of [ea, eb]) await e(`(() => { const g = window.__game; g.T.p.x = 950 + (g.me ? 0 : 0); g.T.p.y = 742; window.__err = []; g.NYE.N.asked = 3; addEventListener('error', (x) => __err.push(x.message)); return 1 })()`)
    await eb(`(() => { window.__game.T.p.x = 1010; return 1 })()`)
    // ① 乙的裝置時鐘撥快 7 分鐘，等下一次和伺服器對時
    const base = await both()
    await eb(`(() => { const o = Date.now; Date.now = () => o() + 420000; return 1 })()`)
    let sk = 0; for (let i = 0; i < 140; i++) { sk = await eb('window.__game.NYE.N.skew'); if (Math.abs(sk - base.b.skew + 420000) < 3000) break; await sleep(500) }
    ok(Math.abs(sk - base.b.skew + 420000) < 3000, '乙的裝置時鐘快 7 分鐘：和伺服器對時後自動修正', { before: Math.round(base.b.skew), after: Math.round(sk) })
    const mid = Math.round((await ea(ST)).srv) + 13000; await setMid(mid)
    for (const t of [-9.5, -4.5, 0.6, 6.5, 14.5]) {
        await until(t); const s = await both()
        ok(Math.abs(s.a.d - s.b.d) < 0.25 && s.a.ui === s.b.ui && Math.abs(s.a.cur - s.b.cur) <= 1, `兩個玩家同步（${t} 秒）`, { 甲: +s.a.d.toFixed(2), 乙: +s.b.d.toFixed(2), 畫面: s.a.ui.replace(/\n/g, '／').slice(0, 30), 甲第幾發: s.a.cur, 乙第幾發: s.b.cur })
        if (t === 6.5) { await shot(A, 'sync-a'); await shot(B, 'sync-b') }
    }
    // ③ 效能：包住每一幀的煙火繪製，量花的時間與幀間隔（甲）
    await ea(`(() => { const M = window.__game.NYE, f = M.townDraw, P = window.__perf = { ms: [], gap: [], last: 0 }; M.townDraw = function (a, b, c, d) { const t = performance.now(); f(a, b, c, d); const e = performance.now(); P.ms.push(e - t); if (P.last) P.gap.push(t - P.last); P.last = t }; return 1 })()`)
    const PERF = `(() => { const P = window.__perf, s = (a) => { if (!a.length) return null; const b = a.slice().sort((x, y) => x - y); return { avg: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2), p95: +b[Math.floor(b.length * 0.95)].toFixed(2), max: +b[b.length - 1].toFixed(2), n: a.length } }; const r = { draw: s(P.ms), frame: s(P.gap) }; P.ms = []; P.gap = []; P.last = 0; return r })()`
    const perf = {}
    const seg = async (name, from, to) => { const m = Math.round((await ea(ST)).srv) - from * 1000; await setMid(m); await sleep(1500); await ea(PERF); await until(to); perf[name] = { ...(await ea(PERF)), ...(({ n, cap }) => ({ 粒子: n, 上限: cap }))(await ea(ST)) }; console.log('效能', name, JSON.stringify(perf[name])) }
    await seg('多彩交錯 20～32 秒', 18, 32)
    // ② 演出中重新整理（甲）：接上目前進度、不重播公告
    const m2 = Math.round((await ea(ST)).srv) - 40000; await setMid(m2)
    await sleep(1500); await A.c.send('Page.reload'); await A.until(`window.__game && document.readyState === 'complete' && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 60000); await A.until(`(window.__game.gstate === 'town' && !!window.__game.NYE) || (document.querySelector('#btnStart').click(), false)`, 60000); await sleep(2500)
    await ea(`(() => { const g = window.__game; g.T.p.x = 950; g.T.p.y = 742; window.__err = []; g.NYE.N.asked = 3; g.NYE.N.test = ${m2}; return 1 })()`); await sleep(2500)
    { const s = await both(); const txt = await ea(`document.body.innerText.includes('【新年快樂】')`)
        ok(Math.abs(s.a.d - s.b.d) < 0.3 && Math.abs(s.a.cur - s.b.cur) <= 1 && s.a.n > 0, '重新整理後直接接上目前進度', { 甲: +s.a.d.toFixed(2), 乙: +s.b.d.toFixed(2), 甲第幾發: s.a.cur, 乙第幾發: s.b.cur, 甲粒子: s.a.n })
        ok(!txt && s.a.ui === '', '重新整理後不重播公告與新年畫面', { 公告: txt, ui: s.a.ui }) }
    await ea(`(() => { const M = window.__game.NYE, f = M.townDraw, P = window.__perf = { ms: [], gap: [], last: 0 }; M.townDraw = function (a, b, c, d) { const t = performance.now(); f(a, b, c, d); const e = performance.now(); P.ms.push(e - t); if (P.last) P.gap.push(t - P.last); P.last = t }; return 1 })()`)
    await seg('大型多層 56～68 秒', 54, 68)
    await seg('壓軸 104～120 秒', 102, 120)
    await shot(A, 'finale')
    // ④ 煙火結束：粒子清空、燈亮回來
    await until(131); let s = (await both()).a
    ok(s.n === 0 && s.cap === 0 && s.lit === 1, '煙火結束（131 秒）：粒子與粒子池清空、全村的燈亮回來', { 粒子: s.n, 池: s.cap, 燈: s.lit }); await shot(A, 'after-show')
    ok(s.clear === true && s.mul === '64,78,138', '00:02～00:05 仍是晴朗的夜空', { mul: s.mul })
    await seg('煙火結束後（基準）', 135, 141)
    // 活動結束：天色、天氣、介面還原
    await setMid(Math.round((await ea(ST)).srv) - 318000); await sleep(3000); { const w = (await both()).a; ok(w.d > 320 && w.clear === false, '00:05 之後不再固定天氣，天色開始漸漸恢復', { d: +w.d.toFixed(1), 天色: w.mul }) }
    for (let i = 0; i < 80 && !(await ea('window.__game.NYE.N.test === 0')); i++) await sleep(500) // 演出結束（330 秒）：預演時間自己清掉
    await sleep(1200); s = (await both()).a
    ok(s.d < -1000 && s.clear === false && s.lit === 1 && !s.hasUi && s.n === 0 && s.cap === 0, '活動結束（00:05:30）：倒數介面移除、粒子池釋放、不再固定天氣', { clear: s.clear, ui: s.hasUi, cap: s.cap })
    // 原本的天色：用遊戲自己的日夜關鍵格與時鐘重算一次，和畫面實際用的比對（測試世界剛好是深夜時，兩者顏色本來就一樣，所以不能只比顏色）
    const nat = await ea(`(() => { const g = window.__game, D = g.DN, K = D.key, t = D.t; let i = 0; while (i < K.length - 2 && K[i + 1][0] <= t) i++; const a = K[i], b = K[i + 1], x = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))), f = x * x * (3 - 2 * x); const want = [0, 1, 2].map((c) => Math.round(a[c + 2] + (b[c + 2] - a[c + 2]) * f)); return { 實際: D.mul.join(','), 原本應有: want.join(','), 夜色: +D.n.toFixed(3), 原本夜色: +(a[1] + (b[1] - a[1]) * f).toFixed(3) } })()`)
    ok(Math.abs(nat.夜色 - nat.原本夜色) < 0.02 && nat.實際.split(',').every((v, i) => Math.abs(v - nat.原本應有.split(',')[i]) <= 2), '天色回到原本的日夜循環（和遊戲自己的日夜時鐘算出來的一樣）', nat); await shot(A, 'restored')
    const e2 = await both(); ok(!e2.a.err.length && !e2.b.err.length && !e2.a.nerr && !e2.b.nerr, '整個流程沒有程式錯誤', { 甲: e2.a.err, 乙: e2.b.err })
    fs.writeFileSync(path.join(out, 'perf.json'), JSON.stringify(perf, null, 1))
} finally { A.kill(); B.kill() }
console.log(bad ? `\n${bad} 項沒過（共 ${n} 項）` : `\n全部通過（${n} 項）`)
process.exit(bad ? 1 : 0)
