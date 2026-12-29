// P0-14 存檔全面保護（schema.sql 的 _asset_keep、job_reset、item_use）：node tools/test-p0-b-keep.mjs
//   每一種資產（貨幣、設定裡的全部道具、設定不認得的新道具）× 四種情境（舊存檔內容、延遲存檔、雙裝置、斷線重送）：不遺失、不複製、存檔不會一直被修正
//   ＋ 合法的整理背包照常可用（隨機操作）、任意竄改後總量不變（隨機）、洗點與使用道具的伺服器函式。真的同時送出的部分在 test-p0-b-pg.mjs（PostgreSQL）
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
let fail = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fail++; if (!c || !ok.q) console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 900))) }
const S = await boot(), db = S.db, CFG = globalThis.OL_LOOT.CFG, CL = 'prod.400.0'
await db.exec(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const q1 = async (s, a) => (await db.query(s, a)).rows[0]
const rpc = async (u, f, a = {}) => { const r = await S.rpc(u, f, a, CL); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const BAG = CFG.bag, BOX = CFG.box, bagOf = (l) => { const b = Array(Math.max(BAG, l.length)).fill(null); l.forEach((o, i) => { b[i] = o }); return b }
const base = (o = {}) => ({ ep: 1, cls: 'knight', gold: 50000, dia: 700, bag: bagOf([]), eq: {}, box: [], wh: [], uid: 5000, gift: { novice: 1 }, meta: {}, job: {}, name: 'x', ...o })
let sq = 0
const user = async (o) => { const u = await S.user(`p0b${++sq}@x`); await rpc(u, 'account_bootstrap'); await rpc(u, 'save_put', { p_data: base(), p_rev: 0 }); await put(u, o); return u }
const put = (u, o) => db.query('update public.saves set data = $2::jsonb, rev = rev + 1 where user_id = $1', [u, JSON.stringify(base(o))])
const get = (u) => q1('select data, rev from public.saves where user_id = $1', [u])
const clone = (x) => JSON.parse(JSON.stringify(x))
// 總量：貨幣＋每種道具的數量＋每件裝備（識別碼、強化、鎖定…全部屬性）
const inv = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter((o) => o && typeof o === 'object')
const total = (d) => { const t = {}; for (const f in d) if (typeof d[f] === 'number' && !['ep', 'uid', 'rev', 'best', 'wins'].includes(f)) t['$' + f] = d[f]; for (const o of inv(d)) { if (uniq(o)) t[JSON.stringify([o.k, o.u, o.e || 0, o.lk || 0])] = (t[JSON.stringify([o.k, o.u, o.e || 0, o.lk || 0])] || 0) + 1; else t[o.k] = (t[o.k] || 0) + (o.n || 1) } return JSON.stringify(Object.entries(t).sort()) }
const uniq = (o) => (CFG.items[o.k] && CFG.items[o.k].sell != null && !(CFG.stack || {})[o.k]) || o.k === 'nb_box' || o.k === 'zz_gear'
const legal = (d) => { const us = inv(d).map((o) => o.u); return new Set(us).size === us.length && us.every((u) => Number.isInteger(u) && u > 0 && u <= d.uid) && d.box.length <= BOX && d.bag.length <= BAG && inv(d).every((o) => o.n === undefined || (Number.isInteger(o.n) && o.n >= 1)) }

// ── 1. 每一種資產 × 四種情境
const STACK = Object.keys(CFG.stack), GEARS = Object.keys(CFG.items).filter((k) => CFG.items[k].sell != null && !CFG.stack[k])
const kinds = [...STACK.map((k) => ({ k, st: 1 })), { k: 'zz_new', st: 1 }, { k: 'zz_gear' }, { k: 'nb_box' }, ...GEARS.map((k) => ({ k }))]
console.log(`道具 ${kinds.length} 種（堆疊 ${STACK.length + 1}、逐件 ${GEARS.length + 2}）＋貨幣 gold／dia／新貨幣 zcoin`)
{
    ok.q = true
    const u = await user({})
    const bad = { stale: [], delay: [], dual: [], resend: [], loop: [] }
    // 堆疊的一種一種測；逐件的一次 12 種（每種兩件）
    const list = [...kinds.filter((x) => x.st).map((x) => [x]), ...Array.from({ length: Math.ceil((GEARS.length + 2) / 12) }, (_, i) => kinds.filter((x) => !x.st).slice(i * 12, i * 12 + 12))]
    for (const L of list) {
        const K = L[0], G = L.length, cap = K.st ? CFG.stack[K.k] || 99 : 1, A = (u0, m, j = 0) => (K.st ? { u: u0, k: K.k, n: m } : { u: u0 + j * 10, k: L[j].k, e: 0 }), all = (u0, m) => L.map((_, j) => A(u0, m, j))
        const more = Math.min(cap, 7), less = Math.max(1, more - 3)
        const cloud = { bag: bagOf([...all(11, more), ...all(12, 1), { u: 13, k: STACK[0] === K.k ? STACK[1] : STACK[0], n: 1 }]), zcoin: 40 }
        // 舊存檔內容配上最新版本號：變少（撿到／買到之前的內容）、變多（用掉／賣掉之前的內容）、消失
        for (const [t, alter] of [['少', (d) => { if (K.st && more > less) d.bag[0].n = less; else for (let j = 0; j < G; j++) d.bag[j] = null; d.gold -= 500; d.dia -= 5; d.zcoin -= 1 }], ['多', (d) => { all(14, more).forEach((o, j) => { d.bag[30 + j] = o }); d.bag[0].n && (d.bag[0].n = cap); d.gold += 999; d.dia += 9; d.zcoin += 5; d.uid = 6000 }],
            ['全部消失', (d) => { d.bag = bagOf([]); d.gold = 0; delete d.dia; delete d.zcoin }], ['搬到身上與暫存箱並複製', (d) => { d.box = clone(d.bag.slice(0, G * 2)); d.eq = { ring1: clone(d.bag[0]) } }]]) {
            await put(u, cloud); const s = await get(u), t0 = total(s.data), d = clone(s.data); alter(d)
            const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), a = await get(u)
            if (!(r.ok && r.fixed && total(a.data) === t0 && JSON.stringify(r.data) === JSON.stringify(a.data) && legal(a.data))) bad.stale.push([K.k, t, r.ok, r.fixed, r._err, r.message, total(a.data), t0])
            const r2 = await rpc(u, 'save_put', { p_data: r.data || a.data, p_rev: a.rev }); if (!r2.ok || r2.fixed) bad.loop.push([K.k, t, r2]) // 採用伺服器的內容後再存：正常收下，不會一直修正
        }
        // 延遲存檔：伺服器已經有更新的版本，之前送出的存檔才到
        await put(u, cloud); let s = await get(u); const old = clone(s.data); await put(u, { ...cloud, gold: 123, bag: bagOf(all(12, 1)) }); let t0 = total((await get(u)).data)
        let r = await rpc(u, 'save_put', { p_data: old, p_rev: s.rev }); if (!(r.conflict && total((await get(u)).data) === t0 && total(r.data) === t0)) bad.delay.push([K.k, r])
        // 雙裝置：兩邊同一個版本，A 先存（搬動），B 拿同一個版本號存自己的內容
        await put(u, cloud); s = await get(u); t0 = total(s.data); const da = clone(s.data), dbb = clone(s.data); for (let j = 0; j < G; j++) { da.bag[30 + j] = da.bag[j]; da.bag[j] = null; dbb.box.push(dbb.bag[j]); dbb.bag[j] = null } dbb.gold += 100
        const ra = await rpc(u, 'save_put', { p_data: da, p_rev: s.rev }), rb = await rpc(u, 'save_put', { p_data: dbb, p_rev: s.rev }); const a = await get(u)
        if (!(ra.ok && !ra.fixed && rb.conflict && total(a.data) === t0 && a.data.bag[30])) bad.dual.push([K.k, ra, rb.conflict])
        // 斷線重送：同一份存檔送三次（第一次其實有寫入）
        const dc = clone(a.data); dc.bag[47] = dc.bag[30]; dc.bag[30] = null
        const r3 = []; for (let i = 0; i < 3; i++) r3.push(await rpc(u, 'save_put', { p_data: dc, p_rev: a.rev })); const z = await get(u)
        if (!(r3[0].ok && !r3[0].fixed && r3[1].conflict && r3[2].conflict && z.rev === a.rev + 1 && total(z.data) === t0)) bad.resend.push([K.k, r3.map((x) => x.ok)])
    }
    ok.q = false
    ok(!bad.stale.length, '舊存檔內容（變少／變多／全部消失／搬動加複製）：每一種資產的總量都和雲端相同', bad.stale)
    ok(!bad.loop.length, '採用伺服器修正的內容後再存一次就正常收下（不會修正個沒完）', bad.loop)
    ok(!bad.delay.length, '延遲存檔：每一種資產都不受影響，回傳雲端的進度', bad.delay)
    ok(!bad.dual.length, '雙裝置同一個版本號：先到的生效、後到的拒收，總量不變', bad.dual)
    ok(!bad.resend.length, '斷線重送同一份存檔：只生效一次', bad.resend)
}

// ── 2. 隨機整理背包（和用戶端相同的操作）：全部照收、不修正；隨機竄改：總量不變
{
    let seed = 777; const rnd = (m) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % m }
    const gk = (s) => GEARS.find((k) => k.startsWith('g_' + s)), mk = () => {
        const b = bagOf([]), box = []; let id = 100
        for (let i = 0; i < 30; i++) { const j = rnd(BAG); if (b[j]) continue; b[j] = rnd(3) ? { u: ++id, k: STACK[rnd(STACK.length)], n: 1 + rnd(20) } : { u: ++id, k: GEARS[rnd(GEARS.length)], e: rnd(6) } }
        for (let i = 0; i < rnd(8); i++) box.push(rnd(2) ? { u: ++id, k: STACK[rnd(STACK.length)], n: 1 + rnd(9) } : { u: ++id, k: GEARS[rnd(GEARS.length)] })
        return { bag: b, box, uid: id }
    }
    const move = (d) => {
        const i = rnd(BAG), j = rnd(BAG), o = d.bag[i]; if ((o && !o.k) || (d.bag[j] && !d.bag[j].k)) return
        const cap = o && (CFG.stack[o.k] || 0)
        switch (rnd(6)) {
            case 0: d.bag[i] = d.bag[j]; d.bag[j] = o; break // 換位置
            case 1: if (o && d.bag[j] && i !== j && o.k === d.bag[j].k && cap) { const m = Math.min(cap - d.bag[j].n, o.n); if (m > 0) { d.bag[j].n += m; o.n -= m; if (!o.n) d.bag[i] = null } } break // 合併
            case 2: if (o && cap && o.n > 1 && !d.bag[j]) { const m = 1 + rnd(o.n - 1); o.n -= m; d.bag[j] = { u: ++d.uid, k: o.k, n: m } } break // 拆開
            case 3: if (d.box.length && !d.bag[j]) d.bag[j] = d.box.shift(); break // 從暫存箱領到背包
            case 4: { const l = d.bag.filter(Boolean); if (l.some((o) => !o.k)) break; d.bag = bagOf(l.sort((a, b) => (a.k < b.k ? -1 : 1))); break } // 整理
            case 5: if (o && o.k.startsWith('g_ring') && !CFG.items[o.k].cls) { const p = d.eq.ring1; d.eq.ring1 = o; d.bag[i] = p || null } break // 穿戒指
        }
    }
    const u = await user({}); let bad = [], tam = []
    for (let t = 0; t < 60; t++) {
        await put(u, mk()); let s = await get(u); const t0 = total(s.data), d = clone(s.data)
        for (let k = 0; k < 40; k++) move(d)
        const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }); s = await get(u)
        const keep = ['bag', 'eq', 'box'].every((f) => JSON.stringify(Object.entries(d[f])) === JSON.stringify(Object.entries(s.data[f])) || total({ [f]: d[f] }) === total({ [f]: s.data[f] }))
        if (!(r.ok && !r.fixed && total(s.data) === t0 && keep)) bad.push([t, r.ok, r.fixed, r._err])
    }
    ok(!bad.length, '60 份背包各做 40 次整理（換位、合併、拆開、領暫存箱、穿脫）：全部照收、內容照用戶端排的、總量不變', bad)
    const junkL = [0, -5, 1.5, 1e15, '9', null, NaN, true, {}, []], junk = () => { const v = junkL[rnd(junkL.length)]; return v && typeof v === 'object' ? clone(v) : v }
    for (let t = 0; t < 150; t++) {
        await put(u, mk()); let s = await get(u); const t0 = total(s.data), d = clone(s.data)
        for (let k = 0; k < 10; k++) {
            move(d); const i = rnd(BAG), o = d.bag[i] && typeof d.bag[i] === 'object' ? d.bag[i] : null
            switch (rnd(10)) {
                case 9: if (o) o.e = junk(); break
                case 0: d.bag[i] = null; break; case 1: if (o) o.n = junk(); break; case 2: if (o) o.u = junk(); break
                case 3: d.bag[i] = { u: rnd(300), k: rnd(2) ? STACK[rnd(STACK.length)] : GEARS[rnd(GEARS.length)], n: rnd(500) }; break; case 4: if (o) d.box.push(clone(o)); break
                case 5: d.bag[i] = junk(); break; case 6: d.bag.push(o ? clone(o) : null); break; case 7: d.gold = Math.abs(rnd(1e6)); break; case 8: if (o) o.k = STACK[rnd(STACK.length)]; break
            }
        }
        if (t % 10 === 0) d.box = 'x'; if (t % 11 === 0) d.eq = []; if (t % 13 === 0) delete d.bag
        const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), a = await get(u)
        if (total(a.data) !== t0 || r._err || !legal(a.data)) { tam.push([t, r._err, r.message, r.ok, legal(a.data)]); continue }
        const r2 = await rpc(u, 'save_put', { p_data: a.data, p_rev: a.rev }); if (!r2.ok || r2.fixed) tam.push([t, 'loop', r2.fixed])
    }
    ok(!tam.length, '150 份任意竄改的存檔：總量、格式、識別碼都正確，採用後不再修正', tam)
}

// ── 3. 滿載：放得下／放不下
{
    const full = Array.from({ length: BAG }, (_, i) => ({ u: i + 1, k: GEARS[i], e: 0 })), fb = Array.from({ length: BOX }, (_, i) => ({ u: 200 + i, k: 'stone', n: CFG.stack.stone }))
    const u = await user({ bag: full, box: fb }), s = await get(u), t0 = total(s.data), d = clone(s.data)
    d.bag[0] = null; d.box.pop(); d.bag[0] = { u: 900, k: 'pot_r', n: 5 }
    const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), a = await get(u)
    ok(total(a.data) === t0 && (r.fixed || r.conflict), '背包與暫存箱全滿時送來少東西的存檔：總量不變', r)
    const r2 = await rpc(u, 'save_put', { p_data: r.data, p_rev: a.rev }); ok(r2.ok && !r2.fixed, '採用伺服器的內容後正常存檔')
    await put(u, { bag: bagOf([{ u: 1, k: 'pot_r', n: 5000 }]), uid: 3 }); const s2 = await get(u), d2 = clone(s2.data); d2.bag[3] = d2.bag[0]; d2.bag[0] = null
    const r3 = await rpc(u, 'save_put', { p_data: d2, p_rev: s2.rev }); ok(r3.ok && !r3.fixed && (await get(u)).data.bag[3].n === 5000, '既有超過堆疊上限的一格（舊資料）：照常搬動，不拆、不丟', r3)
}

// ── 4. 其他欄位照常由用戶端保存；等級經驗、技能點
{
    const u = await user({ job: { knight: { lv: 20, xp: 10, n: { spin: 1 }, load: ['whirl'], rs: 0, xv: 2 } } }), s = await get(u), d = clone(s.data)
    Object.assign(d, { best: 777, wins: 9, mute: true, set: { vol: 3 }, ann: { p: { a: 1 } }, q: { on: 1 }, dgSel: 2, dfSel: 1, skin: 'a', news: 5 })
    const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), a = (await get(u)).data
    ok(r.ok && a.best === 777 && a.wins === 9 && a.mute === true && a.set.vol === 3 && a.dgSel === 2 && a.dfSel === 1, '設定、紀錄這些不是資產的欄位照常保存', { r, a: { best: a.best, wins: a.wins, dgSel: a.dgSel } })
}

// ── 5. 洗點
const N = CFG.job.nodes ? CFG.job.nodes : (await q1(`select public._cfg() -> 'job' -> 'nodes' v`)).v
{
    const nd = N.knight, one = Object.keys(nd).filter((id) => nd[id][1] > 0)
    // 找一組合法的配點：從沒有前置的節點開始，一個一個用存檔加點
    const u = await user({ gold: 5000, job: { knight: { lv: 30, xp: 5, n: {}, load: null, rs: 0, xv: 2 } } }); const got = {}
    for (const id of one) { const s = await get(u), d = clone(s.data); d.job.knight.n = { ...got, [id]: 1 }; const r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }); if (r.ok && !r.fixed) got[id] = 1; if (Object.keys(got).length >= 5) break }
    ok(Object.keys(got).length >= 3, '加點照常由存檔保存', got)
    let s = await get(u), d = clone(s.data); d.job.knight.n = {}
    let r = await rpc(u, 'save_put', { p_data: d, p_rev: s.rev }), a = await get(u)
    ok(r.fixed && Object.keys(got).every((id) => a.data.job.knight.n[id] >= 1), '用存檔把已學會的節點退回：不接受（退點只能由 job_reset）', a.data.job.knight)
    d = clone(a.data); for (const id of one) d.job.knight.n[id] = 99; r = await rpc(u, 'save_put', { p_data: d, p_rev: a.rev }); a = await get(u)
    ok(r.fixed && JSON.stringify(Object.entries(a.data.job.knight.n).filter(([k]) => got[k])) === JSON.stringify(Object.entries(got)) && !one.some((id) => a.data.job.knight.n[id] === 99), '送來不合規則的配點：換回雲端的，不會變成免費洗點', a.data.job.knight)
    d = clone(a.data); d.job.knight.rs = 9; r = await rpc(u, 'save_put', { p_data: d, p_rev: a.rev }); ok(((await get(u)).data.job.knight.rs || 0) === 0, '洗點次數以雲端為準')
    s = await get(u); r = await rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev }); a = await get(u)
    ok(r.ok && r.cost === 0 && a.data.gold === 5000 && Object.keys(a.data.job.knight.n).length === 0 && a.data.job.knight.rs === 1 && a.data.job.knight.lv === 30 && a.data.job.knight.xp === 5, '第一次洗點免費：點數全退、等級經驗不變', r)
    r = await rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev }); ok(r.reason === 'stale' && (await get(u)).rev === a.rev, '重送同一個洗點請求：不會再執行一次', r)
    r = await rpc(u, 'job_reset', { p_cls: 'knight', p_rev: a.rev }); ok(r.reason === 'none', '沒有配點時不收費', r)
    d = clone(a.data); d.job.knight.n = got; r = await rpc(u, 'save_put', { p_data: d, p_rev: a.rev }); ok(r.ok && !r.fixed, '洗點後可以重新配點', r)
    s = await get(u); r = await rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev }); a = await get(u); ok(r.ok && r.cost === 700 && a.data.gold === 4300, '第二次起收費 100＋等級×20', r)
    r = await rpc(u, 'save_put', { p_data: s.data, p_rev: a.rev }); a = await get(u); ok(a.data.gold === 4300, '洗點後送來洗點前的舊存檔：金幣不會退回', { g: a.data.gold })
    await put(u, { gold: 100, job: { knight: { lv: 30, xp: 5, n: got, load: null, rs: 1, xv: 2 } } }); s = await get(u); r = await rpc(u, 'job_reset', { p_cls: 'knight', p_rev: s.rev }); ok(r.reason === 'gold' && total((await get(u)).data) === total(s.data), '金幣不足：什麼都不變', r)
    ok((await rpc(u, 'job_reset', { p_cls: 'nope', p_rev: s.rev })).reason === 'cls', '沒有這個職業')
}

// ── 6. 使用金幣袋、補給箱
{
    const u = await user({ gold: 10, bag: bagOf([{ u: 1, k: 'purse', n: 3 }, { u: 2, k: 'purse2', n: 1 }, { u: 3, k: 'nb_box' }, { u: 4, k: 'stone', n: 2 }]) })
    let s = await get(u), r = await rpc(u, 'item_use', { p_u: 1, p_rev: s.rev }), a = await get(u)
    ok(r.ok && r.gold === 200 && a.data.gold === 210 && a.data.bag[0].n === 2, '金幣袋：+200、少一個', r)
    const rr = await Promise.all([1, 2, 3].map(() => rpc(u, 'item_use', { p_u: 1, p_rev: s.rev }))); ok(rr.every((x) => x.reason === 'stale') && (await get(u)).data.gold === 210, '重送三次：都不生效')
    r = await rpc(u, 'item_use', { p_u: 2, p_rev: a.rev }); a = await get(u); ok(r.ok && a.data.gold === 1210 && a.data.bag[1] === null, '大金幣袋：+1000、最後一個用掉後格子清空')
    r = await rpc(u, 'item_use', { p_u: 3, p_rev: a.rev }); a = await get(u); ok(r.ok && a.data.bag.filter((o) => o && o.k === 'purse').reduce((x, o) => x + o.n, 0) === 3 && !a.data.bag.some((o) => o && o.k === 'nb_box'), '補給箱：箱子消失、得到金幣袋 ×1', r)
    r = await rpc(u, 'save_put', { p_data: { ...clone(s.data), gold: 1210 }, p_rev: a.rev }); a = await get(u); ok(!a.data.bag.some((o) => o && o.k === 'nb_box') && a.data.gold === 1210, '開箱後送來開箱前的舊存檔：箱子不會回來', a.data.bag.filter(Boolean))
    ok((await rpc(u, 'item_use', { p_u: 4, p_rev: a.rev })).reason === 'cannot' && (await rpc(u, 'item_use', { p_u: 99, p_rev: a.rev })).reason === 'noitem', '不能使用的道具、不存在的道具')
    await put(u, { bag: Array.from({ length: BAG }, (_, i) => (i ? { u: i + 10, k: GEARS[i] } : { u: 3, k: 'nb_box' })) }); a = await get(u); r = await rpc(u, 'item_use', { p_u: 3, p_rev: a.rev }); ok(r.ok, '背包滿、打開後剛好有位子：可以開', r)
    ok((await S.rpc(null, 'item_use', { p_u: 1, p_rev: 1 }, CL)).status !== 200, '沒登入不能呼叫')
    for (const f of ['_asset_keep', '_pot_take', '_gold_cap', '_clear_put', '_greed', '_elite_t0', '_job_undone', '_an', '_gear_dirty']) ok((await q1(`select bool_or(has_function_privilege('authenticated', oid, 'execute') or has_function_privilege('anon', oid, 'execute')) x from pg_proc where proname = $1`, [f])).x === false, `內部函式 ${f} 不對外開放`)
}

// ── 7. 緊急開關：keep 關掉時照原本的規則；整份 schema 重跑一次結果不變、舊的王國強化退費只發一次
{
    const u = await user({ gold: 100, meta: { hp: 2 }, bag: bagOf([{ u: 1, k: 'stone', n: 5 }]) })
    const fs = await import('node:fs'), sql = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
    await db.exec(sql); const a = await get(u); await db.exec(sql); const b = await get(u)
    ok(a.data.gold === 100 + 120 && JSON.stringify(a.data.meta) === '{}' && b.data.gold === a.data.gold && b.rev === a.rev, '重跑 schema：舊的王國強化退費一次（120），再跑不會重複', [a.data.gold, b.data.gold])
    ok((await q1(`select count(*)::int c from public.save_backups where user_id = $1 and reason = 'meta'`, [u])).c === 1, '退費前有備份')
    await db.exec(`update public.game_config set v = '"off"'::jsonb where k = 'keep'`)
    const r = await rpc(u, 'save_put', { p_data: { ...b.data, gold: 1e6 }, p_rev: b.rev }); ok(r.ok && r.fixed && (await get(u)).data.gold === b.data.gold, '守恆開關關閉時：原本「不能憑空變多」的檢查照常', r)
    await db.exec(`update public.game_config set v = '"all"'::jsonb where k = 'keep'`)
}
console.log(fail ? `\n✗ ${fail} 項失敗（共 ${n}）` : `\n✓ 全部通過（${n} 項）`); process.exit(fail ? 1 : 0)
