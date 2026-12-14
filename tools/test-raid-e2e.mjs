// v1.18.3 團本封包簽章的「雙用戶端」端到端測試（無頭；不是實體裝置）：
//   node tools/test-raid-e2e.mjs
// 做法：
//   伺服器＝PGlite 跑正式的 schema.sql＋loot.sql（tools/pg-mock.mjs）：兩個測試帳號開房、準備、開戰（raid_start 換金鑰），
//   用戶端＝真正的 src/raid.js 建立兩份（主控端 A、隊員 B），畫面與遊戲引擎用最小的替身，戰鬥封包走記憶體裡的中繼（模擬大廳 MQTT：所有訂閱者都收到）。
//   兩邊用 raid_state 拿到的同一把金鑰進場 → 跑模擬戰鬥（主控端每秒 8 次戰況 s、雙方每秒 8 次自己的狀態 p）→ 驗證：
//     ① 正常通訊：雙方收得到彼此、沒有簽章錯誤；② 外人：不知道金鑰的人送到同一個頻道（或猜舊頻道）全部被丟掉；③ 竄改、重播被丟掉；
//     ④ 獎勵結算：兩人都 raid_end win → 伺服器判定通關、兩人各自拿到結算；⑤ 效能：每個封包的簽章＋驗證時間。
// 加 --live：兩個用戶端改走遊戲真正的公開中繼（獨立的測試頻道），量延遲與掉包。
// 沒有涵蓋：實體手機、真正的遊戲畫面與操作、真實的戰鬥引擎（這裡是最小替身）——要兩台裝置實測。
import fs from 'node:fs'
import vm from 'node:vm'
import { performance } from 'node:perf_hooks'
import { boot } from './pg-mock.mjs'

let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } }

// ── 伺服器：兩個測試帳號、Beta 團本
const { db, rpc, user } = await boot()
const C = { bag: 48 }
const BETA = 'beta.227.0'
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, BETA); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const EP = (await db.query(`select v from public.game_config where k = 'epoch'`)).rows[0]?.v ?? 1
const mkSave = (name, cls) => ({ ep: EP, gold: 100, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, name, cls })
async function mk(email, name, cls) {
    const u = await user(email)
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(name, cls), p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(mkSave(name, cls))])
    await db.query(`update public.profiles set name = $2, role = 'tester' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
const UA = await mk('e2e-a@x', '甲隊長', 'knight'), UB = await mk('e2e-b@x', '乙隊員', 'mage')
let r = await call(UA, 'raid_create', { p_boss: 'gobking', p_pub: false })
ok(r.ok && r.room && r.room.key === null, '伺服器：開房成功，開戰前不發金鑰', r.room && r.room.key)
const code = r.room.code
r = await call(UB, 'raid_join', { p_room: null, p_code: code })
ok(r.ok, '伺服器：隊員加入', r)
r = await call(UB, 'raid_set', { p_op: 'ready' })
r = await call(UA, 'raid_start')
ok(r.ok && r.room && r.room.state === 'run' && /^[0-9a-f]{64}$/.test(r.room.key), '伺服器：開戰，發出新的 64 碼金鑰', r)
const rmA = r.room, rmB = (await call(UB, 'raid_state')).room
ok(rmB && rmB.key === rmA.key && rmB.me !== rmA.me, '兩位隊員拿到同一把金鑰、不同的位置', { a: rmA.me, b: rmB && rmB.me })

// ── 記憶體中繼（模擬大廳 MQTT 的主題訂閱，含萬用字元 #）
const bus = { subs: new Map(), sent: 0 }
function client(name) {
    const me = { name, online: true, got: 0, subs: new Set() }
    me.sub = (t) => me.subs.add(t)
    me.unsub = (t) => me.subs.delete(t)
    me.pub = (t, s) => { bus.sent++; for (const c of bus.subs.values()) if (c !== me) for (const f of c.subs) if (f.endsWith('/#') ? t.startsWith(f.slice(0, -1)) : t === f) { c.got++; c.onmsg(t, Buffer.from(s)) } }
    bus.subs.set(name, me)
    return me
}

// ── 用戶端：真正的 src/raid.js，引擎用最小替身
const SRC = fs.readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8')
const blob = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : blob()), apply: () => blob(), set: () => true })
function makeClient(rm, net) {
    const G = { p: { x: 0, y: 0, dir: 4, hp: 100, maxHp: 100, lvl: 10, atkT: 0, moving: false, dead: false }, enemies: [], fx: [], shots: [], projs: [], gems: [], dmgs: [], dg: {}, boss: null, t: 0 }
    const el = () => ({ textContent: '', innerHTML: '', style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [], appendChild() {}, setAttribute() {}, getContext: () => blob(), offsetWidth: 0, clientWidth: 100, clientHeight: 100, dataset: {} })
    const known = {
        $: () => el(), clamp: (v, a, b) => Math.max(a, Math.min(b, v)), rnd: (a, b) => a + Math.random() * (b - a), esc: (s) => String(s),
        G, CLASSES: { knight: { name: '騎士' }, mage: { name: '法師' } }, CLSK: ['knight', 'mage'], BETA: true, state: 'town',
        net: () => net, isTester: () => true, myCls: () => 'knight', mySkin: () => '', show() {}, banner() {}, playBgm() {}, sfx() {},
        spawnEnemy: (k, o) => { const e = { k, x: (o && o.at && o.at[0]) || 0, y: (o && o.at && o.at[1]) || 0, hp: 1, maxHp: 1 }; G.enemies.push(e); return e },
        rpc: async () => ({ ok: false }), acct: () => null,
    }
    const E = new Proxy(known, { get: (t, k) => (k in t ? t[k] : blob()) })
    const ctx = { window: {}, document: { getElementById: () => el(), createElement: () => el(), querySelector: () => el(), querySelectorAll: () => [], body: el(), addEventListener() {} },
        TextEncoder, TextDecoder, performance, console: { warn() {}, log() {}, error() {} }, Math, JSON, Date, Array, Object, Uint8Array, Uint32Array, DataView, Map, Set, Promise, isFinite, Number, String, Symbol, Proxy, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, Buffer, location: { search: '', href: '' }, navigator: { userAgent: 'node' }, localStorage: { getItem: () => null, setItem() {} } }
    ctx.window = ctx; ctx.window.addEventListener = () => {}; ctx.window.devicePixelRatio = 1
    vm.createContext(ctx); vm.runInContext(SRC, ctx)
    const RAID = ctx.OLRaid(E)
    RAID.R.next = { rm, t: 0, limit: 480, grace: 140 }
    RAID.setup()
    net.onmsg = (t, bytes) => RAID.msg(t, bytes)
    return { RAID, G }
}
let A, B
try { A = makeClient(rmA, client('A')); B = makeClient(rmB, client('B')) } catch (e) { ok(false, '用戶端建立（真正的 raid.js）', String(e.stack).slice(0, 400)) }
if (A && B) {
    ok(A.RAID.B && B.RAID.B && A.RAID.B.tk === B.RAID.B.tk && A.RAID.B.tk.length === 32 && A.RAID.B.tk !== rmA.key.slice(0, 32), '兩邊算出同一個頻道代號（金鑰的雜湊，不是金鑰本身）')
    const net = { A: bus.subs.get('A'), B: bus.subs.get('B') }
    // 模擬 20 秒：每 1/60 秒一格。B 走動，A 是主控端（B 晚 0.5 秒進場）
    let tA = 0, tB = 0, maxTick = 0, nTick = 0, totTick = 0
    const step = (X, dt) => { const t0 = performance.now(); X.RAID.tick(dt); const d = performance.now() - t0; maxTick = Math.max(maxTick, d); totTick += d; nTick++ }
    const origNow = performance.now.bind(performance)
    for (let i = 0; i < 60 * 20; i++) {
        B.G.p.x = Math.round(Math.sin(i / 30) * 200); B.G.p.y = Math.round(Math.cos(i / 30) * 100); B.G.p.moving = true
        try { step(A, 1 / 60) } catch (e) { if (!tA++) console.log('  A tick 例外：', String(e).slice(0, 200)) }
        if (i > 30) try { step(B, 1 / 60) } catch (e) { if (!tB++) console.log('  B tick 例外：', String(e).slice(0, 200)) }
        await new Promise((r) => setImmediate(r))
        const end = origNow() + 1000 / 60; while (origNow() < end) { /* 真實經過時間（raid.js 用 performance.now 計時） */ }
    }
    const a = A.RAID.B, b = B.RAID.B
    ok(net.A.got > 50 && net.B.got > 50, `正常通訊：主控端收到 ${net.A.got} 個、隊員收到 ${net.B.got} 個封包`)
    ok(a.bad === 0 && b.bad === 0, '正常通訊：沒有任何簽章錯誤', { a: a.bad, b: b.bad })
    ok(a.host === true && b.host === false && b.S && b.S.h === a.me, '主控端：甲主控、乙採用甲的戰況', { ah: a.host, bh: b.host, h: b.S && b.S.h })
    const mB = a.mates[b.me]
    ok(mB && mB.seen && Math.abs(mB.tx - B.G.p.x) <= 20 && mB.sq > 0, '隊員的位置與序號送到主控端（最後一包最多落後 0.125 秒）', mB && { tx: mB.tx, x: B.G.p.x, sq: mB.sq })
    ok(b.S && Math.abs(b.S.hp - a.S.hp) <= a.S.mx * 0.05 && b.S.mx === a.S.mx, '隊員看到的王血量與主控端一致', b.S && { a: a.S.hp, b: b.S.hp })

    // ② 外人：不知道金鑰（用另一把金鑰簽、或沒有簽章）送到同一個頻道
    const sB0 = JSON.stringify(b.S), badB0 = b.bad, x = client('X')
    const fake = JSON.stringify(Object.assign({}, a.S, { hp: 1, q: (a.S.q || 0) + 999, ep: a.S.ep + 5, h: 9 }))
    x.pub('r/' + a.tk + '/s', '0123456789abcdef' + fake)
    x.pub('r/' + a.tk + '/s', fake)
    x.pub('r/' + a.tk + '/p', '0123456789abcdef' + JSON.stringify([b.me === 0 ? 1 : 0, 0, 0, 0, 4, 0, 1, 1e9, {}, 0, '', 0, 1e9, Date.now() * 2]))
    x.pub('r/' + rmA.key + '/s', 'x' + fake) // 用金鑰本身當頻道（舊協定）：沒有人訂閱
    ok(JSON.stringify(b.S) === sB0 && b.bad === badB0 + 3 && a.bad >= 1, '外人：偽造的戰況與隊員狀態全部被丟掉（3 個假封包都記為簽章錯誤）', { bad: b.bad - badB0, aBad: a.bad })
    // ③ 竄改：拿一個真的封包改內容；重播：把隊員的舊封包原封不動再送一次
    const sq0 = mB.sq, tx0 = mB.tx
    let last = null; const spy = net.B.pub; net.B.pub = (t, s) => { if (t.endsWith('/p')) last = [t, s]; spy(t, s) }
    for (let i = 0; i < 20 && !last; i++) { B.RAID.tick(1 / 60); const end = origNow() + 17; while (origNow() < end) { } }
    net.B.pub = spy
    const seq1 = a.mates[b.me].sq
    const tam = last[1].slice(0, 16) + last[1].slice(16).replace(/^\[(\d+),(-?\d+)/, (m, s, xx) => `[${s},${+xx + 300}`)
    x.pub(last[0], tam)
    ok(a.mates[b.me].sq === seq1 && a.bad >= 2, '竄改：改過內容的真封包被丟掉')
    a.mates[b.me].sq = seq1; x.pub(last[0], last[1])
    ok(a.mates[b.me].sq === seq1, '重播：原封不動的舊封包（序號沒有比較新）不被採用')

    // ⑤ 效能：每個封包「簽章＋驗證」的時間（這次執行的機器）
    const N = 4000, body = last[1].slice(16), t0 = performance.now()
    for (let i = 0; i < N; i++) { const mm = A.RAID.B.mk; A.RAID.msg(last[0], Buffer.from(last[1])) }
    const per = (performance.now() - t0) / N
    console.log(`  效能：收一個隊員封包（驗證＋解析）平均 ${(per * 1000).toFixed(1)} µs；4 人隊伍每秒約 8×4 個 p＋8 個 s ≈ ${(per * 40).toFixed(2)} ms／秒（不到一幀的 ${(per * 40 / 16.7 * 100).toFixed(1)}%）`)
    console.log(`  模擬戰鬥 tick：平均 ${(totTick / nTick).toFixed(3)} ms、最長 ${maxTick.toFixed(2)} ms（替身引擎，不含畫面）`)
    ok(per < 0.2, '效能：每個封包的驗證在 0.2 ms 以內（桌機）', per)
}

// ⑥ --live：同樣兩個用戶端改走遊戲真正使用的公開中繼（src/net.js 的 MQTT broker），用獨立的測試頻道（不是遊戲大廳的頻道）
if (process.argv.includes('--live') && rmA.key) {
    const NET = fs.readFileSync(new URL('../src/net.js', import.meta.url), 'utf8'), nctx = { window: {}, WebSocket, TextEncoder, TextDecoder, Uint8Array, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, console }
    vm.createContext(nctx); vm.runInContext(NET, nctx)
    const base = 'oldland-e2e-' + Math.random().toString(36).slice(2, 10), sentAt = new Map(), lat = []
    const liveNet = (name) => new Promise((res) => {
        const w = { name, got: 0, onmsg: null }
        const c = nctx.window.OLNet.create({ base, id: 'e2e' + name + Math.random().toString(36).slice(2, 6), subs: ['zz'], onMsg: (t, b) => { w.got++; const k = Buffer.from(b).toString('latin1').slice(0, 16), t0 = sentAt.get(k); if (t0) lat.push(performance.now() - t0); w.onmsg && w.onmsg(t, b) }, onStatus: (st) => { if (st === 'online') res(w) } })
        w.c = c; Object.defineProperty(w, 'online', { get: () => c.online })
        w.sub = (t) => c.sub(t); w.unsub = (t) => c.unsub(t)
        w.pub = (t, str) => { sentAt.set(str.slice(0, 16), performance.now()); return c.pub(t, str) }
        setTimeout(() => res(null), 15000)
    })
    const [nA, nB] = await Promise.all([liveNet('A'), liveNet('B')])
    ok(nA && nB, '公開中繼：兩個用戶端都連上（' + base + '）')
    if (nA && nB) {
        const LA = makeClient(rmA, nA), LB = makeClient(rmB, nB)
        let mx = 0, tot = 0, n = 0, last = performance.now(), gapMax = 0
        const until = performance.now() + 25000
        let i = 0
        while (performance.now() < until) {
            LB.G.p.x = Math.round(Math.sin(i / 30) * 200); LB.G.p.y = Math.round(Math.cos(i / 30) * 100); LB.G.p.moving = true; i++
            const t0 = performance.now(); LA.RAID.tick(1 / 60); if (i > 30) LB.RAID.tick(1 / 60); const d = performance.now() - t0; mx = Math.max(mx, d); tot += d; n++
            await new Promise((r) => setTimeout(r, 16))
            const now = performance.now(); gapMax = Math.max(gapMax, now - last); last = now
        }
        const a = LA.RAID.B, b = LB.RAID.B
        lat.sort((x, y) => x - y)
        const q = (f) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(lat.length * f))].toFixed(0) : '-'
        console.log(`  公開中繼 25 秒：甲收到 ${nA.got}、乙收到 ${nB.got} 個封包；單程延遲 中位數 ${q(0.5)} ms、95% ${q(0.95)} ms、最大 ${q(1)} ms；兩邊 tick 平均 ${(tot / n).toFixed(3)} ms`)
        ok(nA.got > 100 && nB.got > 100, '公開中繼：雙方持續收到彼此的封包')
        ok(a.bad === 0 && b.bad === 0, '公開中繼：簽章全部驗證通過（沒有被中繼改動）', { a: a.bad, b: b.bad })
        ok(a.host && !b.host && b.S && b.S.h === a.me && a.mates[b.me] && a.mates[b.me].sq > 0, '公開中繼：主控端與隊員同步（戰況、位置、序號）')
        nA.c.close(); nB.c.close()
    }
}

// ④ 獎勵結算：兩人回報通關 → 伺服器判定、各自拿到結算（時間拉到合理的 4 分鐘）
await db.query(`update public.raid_rooms set started_at = now() - interval '240 seconds' where id = $1`, [rmA.id])
const ra = await call(UA, 'raid_end', { p_room: rmA.id, p_res: 'win', p_t: 240, p_act: [rmA.me, rmB.me], p_rev: 0 })
const rb = await call(UB, 'raid_end', { p_room: rmA.id, p_res: 'win', p_t: 240, p_act: [rmA.me, rmB.me], p_rev: 0 })
ok((ra.ok && (ra.win || ra.wait)) && rb.ok && rb.win === true, '結算：兩人回報通關 → 伺服器判定通關', { ra, rb })
const ra2 = await call(UA, 'raid_end', { p_room: rmA.id, p_res: 'win', p_t: 240, p_act: [rmA.me, rmB.me], p_rev: 0 })
ok(ra2.ok && ra2.win === true && Array.isArray(rb.bag) && rb.bag.length > 0, '結算：兩人都拿到通關獎勵（Beta 測試掉落）', { a: ra2.bag, b: rb.bag })
const ra3 = await call(UA, 'raid_end', { p_room: rmA.id, p_res: 'win', p_t: 240, p_act: [rmA.me, rmB.me], p_rev: 0 })
ok(ra3.dup === true, '結算：重送不會重複發獎（dup）', ra3)

console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
