// 血月古龍狩獵寶箱（T-W03）與流量等級（T-W04）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-wbc.mjs
// 涵蓋：寶箱只在開關打開的站生效、最高貢獻保留現場掉寶、部位寶箱照發、領獎放進背包（訪客同一套）、放不下寄無期限信、Beta 只記在測試寶箱表、
//   開箱（版本、重送同一個編號、背包滿不開、戰鬥中不開、沒有寶箱）、存檔不能憑空多出或弄丟寶箱、機率分布、超過 7 天仍可領、紀念補發只發一次、GM 信件鎖、流量等級。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
const BETA = 'beta.299.0', PROD = 'prod.299.0'
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (u, d, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'tester', guest = false) => {
    const u = guest ? await anon() : await user(`wbc${++nU}@example.test`), d = dev()
    await call(u, d, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, 'wbc' + ++nU])
    await call(u, d, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    return { u, d }
}
const mkKey = async (env) => { const k = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ($1, sha256(convert_to($2, 'UTF8')), $3)`, ['t-' + env, k, env]); return k }
const svc = async (key, what, arg = {}) => (await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, { 'x-ol-wb-key': key })).body
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].filter((x) => x && x.k === k).reduce((n, x) => n + (x.n || 1), 0)
const rid = () => crypto.randomBytes(9).toString('base64url')
const setWb = (path, val) => db.query(`update public.game_config set v = jsonb_set(v, $1::text[], $2::jsonb) where k = 'wb'`, [path, JSON.stringify(val)])
const KB = await mkKey('beta'), KP = await mkKey('prod')
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 和正式服一樣：所有帳號都是嚴格模式
// 每週場移開（三天後），測試場才排得進去
await db.query(`update public.game_config set v = v || jsonb_build_object('dow', (extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7) where k = 'wb'`)
// 直接建一場「進行中」的場次並讓這些人進場（env、kind 可選）
async function event(env, people, kind = 'test') {
    const id = (await q1(`insert into public.wb_events (env, kind, t0, state, secret, anchor, hz, cfg) values ($1, $2, now() - interval '2 minutes', 'run', $3, $4, 8, '{}') returning id`,
        [env, kind, crypto.randomBytes(24).toString('hex'), crypto.randomBytes(16).toString('hex')])).id
    let s = 0
    for (const p of people) await db.query(`insert into public.wb_joins (ev, user_id, slot, name, cls, sg) values ($1, $2, $3, 'x', 'knight', public._seat_gen($2))`, [id, p.u, s++])
    return id
}
const rowsOf = (scores) => scores.map((sc, i) => ({ slot: i, tier: sc[0], sc: sc[1], dmg: 100 }))

// ── 1. 預設設定與開關
{
    const c = (await q1(`select v -> 'chest' c from public.game_config where k = 'wb'`)).c
    ok(c && c.on.prod === 'off' && c.on.beta === 'tester' && c.pq.reduce((a, b) => a + b, 0) === 100, '預設：正式站關閉、Beta 測試玩家；機率合計 100（一定開出一件裝備）', c)
    const A = await mk('tester'), P = await mk('player')
    let r = await call(A.u, A.d, 'wb_info'); ok(r.chest && r.chest.on === true && r.chest.tn === 0 && r.chest.pq[3] === 45, 'Beta 測試玩家：wb_info 帶寶箱資訊（伺服器的機率）', r.chest)
    r = await call(A.u, A.d, 'wb_info', {}, PROD); ok(r.chest && r.chest.on === false, '正式站關閉時不能開', r.chest)
    r = await call(P.u, P.d, 'wb_chest_test', { p_n: 2 }); ok(r.reason === 'off', '一般玩家不能領測試寶箱', r)
    r = await call(A.u, A.d, 'wb_chest_test', { p_n: 2 }, PROD); ok(r.reason === 'off', '正式站不能領測試寶箱', r)
    r = await call(A.u, A.d, 'wb_chest_open', { p_rev: 1, p_rid: rid() }, PROD); ok(r.reason === 'off', '正式站關閉：不能開箱', r)
}
// ── 2. Beta 討伐成功：每人一箱、最高貢獻保留現場掉寶、部位寶箱照發；寶箱記在測試寶箱表
const T = [await mk(), await mk(), await mk(), await mk()]
{
    const ev = await event('beta', T)
    const result = { res: 'win', t: 700, n: 4, brk: [1], titles: { dmg: 1 }, rows: rowsOf([[3, 4.21], [3, 4.214], [1, 1], [0, 0.1]]) } // 位置 1 的分數最高（四捨五入後 421 對 421 → 同分取位置小的？不：4.214→421、4.21→421 同分 → 位置 0）
    const s = await svc(KB, 'end', { id: ev, result }); ok(s.ok && s.n === 3 && s.chest === true && s.top === 0, '結算：3 人有獎勵、寶箱模式、同分（到 0.01）取位置小的當最高貢獻', s)
    const rw = (await db.query(`select j.slot, w.tier, w.gear, w.bag, w.chest, w.top from public.wb_rewards w join public.wb_joins j on j.ev = w.ev and j.user_id = w.user_id where w.ev = $1 order by j.slot`, [ev])).rows
    ok(rw.length === 3 && rw.every((x) => x.chest === 1), '有效貢獻的每個人一個寶箱', rw.map((x) => [x.slot, x.chest]))
    ok(rw[0].top && !rw[1].top && !rw[2].top, '只有最高貢獻標記 top', rw.map((x) => x.top))
    ok(rw[0].bag.some((b) => b[0] === 'purse2') && !rw[1].bag.some((b) => b[0] === 'purse2') && !rw[2].bag.some((b) => b[0] === 'purse2'), '現場的錢袋只有最高貢獻有', rw.map((x) => x.bag))
    ok(rw.every((x) => x.bag.some((b) => b[0] === 'stone')), '部位寶箱的強化石每個人都有（斷了一個部位）')
    // 現場掉寶的件數：最高貢獻 3 次 pq + 1 次 ppq；其他人只有 ppq（可能沒掉）
    ok(rw[1].gear.length <= 1 && rw[2].gear.length <= 1, '其他人只剩部位寶箱的裝備（最多 1 件）', rw.map((x) => x.gear.length))
    await setWb('{rw,pq}', [0, 0, 100, 0, 0, 0]); await setWb('{rw,ppq}', [0, 0, 0, 0, 0, 0])
    const ev2 = await event('beta', T.slice(0, 2)); await svc(KB, 'end', { id: ev2, result: { res: 'win', t: 600, n: 2, brk: [], rows: rowsOf([[2, 1], [3, 9]]) } })
    const g2 = (await db.query(`select j.slot, w.gear, w.top from public.wb_rewards w join public.wb_joins j on j.ev = w.ev and j.user_id = w.user_id where w.ev = $1 order by j.slot`, [ev2])).rows
    ok(g2[0].gear.length === 0 && g2[1].gear.length === 3 && g2[1].top, '最高貢獻依自己的階級擲現場掉寶（英雄 3 件），其他人沒有現場掉寶', g2.map((x) => [x.slot, x.gear.length]))
    // 失敗：不給寶箱、照舊規則
    const ev3 = await event('beta', T.slice(0, 2)); await svc(KB, 'end', { id: ev3, result: { res: 'fail', t: 900, n: 2, brk: [], rows: rowsOf([[2, 1], [3, 9]]) } })
    ok(Number((await q1(`select coalesce(sum(chest), 0) n from public.wb_rewards where ev = $1`, [ev3])).n) === 0, '討伐失敗：沒有寶箱（照舊）')
    // 領獎（Beta）：只記錄，寶箱進測試寶箱表
    const b0 = await sv(T[1].u)
    let r = await call(T[1].u, T[1].d, 'wb_claim', { p_ev: ev, p_rev: b0.rev }); ok(r.ok && r.test && r.chest === 1 && r.top === false, 'Beta 領獎：回傳寶箱 1 個', { chest: r.chest, top: r.top })
    ok((await sv(T[1].u)).rev === b0.rev, 'Beta 不寫存檔')
    r = await call(T[1].u, T[1].d, 'wb_claim', { p_ev: ev, p_rev: b0.rev }); ok(r.dup, '重複領：同一份結果')
    r = await call(T[1].u, T[1].d, 'wb_info'); ok(r.chest.tn === 1, '測試寶箱 1 個', r.chest)
    // 開箱（Beta）
    const id1 = rid()
    r = await call(T[1].u, T[1].d, 'wb_chest_open', { p_rev: b0.rev, p_rid: id1 }); ok(r.ok && r.test && r.gear.length === 1 && r.left === 0 && r.data == null, 'Beta 開箱：一件裝備、只顯示', r)
    const again = await call(T[1].u, T[1].d, 'wb_chest_open', { p_rev: b0.rev, p_rid: id1 }); ok(again.ok && again.dup && again.gear[0] === r.gear[0], '同一個編號重送：同一份結果（不會再開一個）', again.gear)
    r = await call(T[1].u, T[1].d, 'wb_chest_open', { p_rev: b0.rev, p_rid: rid() }); ok(r.reason === 'noitem', '沒有寶箱了', r)
    ok((await sv(T[1].u)).rev === b0.rev, 'Beta 開箱不寫存檔')
    r = await call(T[1].u, T[1].d, 'wb_chest_open', { p_rev: b0.rev, p_rid: 'x' }); ok(r.reason === 'bad', '編號格式不對', r)
    // 測試寶箱
    r = await call(T[2].u, T[2].d, 'wb_chest_test', { p_n: 9 }); ok(r.ok && r.n === 5, '測試玩家一次最多領 5 個', r)
    for (let i = 0; i < 4; i++) await call(T[2].u, T[2].d, 'wb_chest_test', { p_n: 5 })
    ok((await call(T[2].u, T[2].d, 'wb_info')).chest.tn === 20, '還沒開的最多 20 個')
    await setWb('{rw,pq}', [0, 0, 55, 15, 3, 0]); await setWb('{rw,ppq}', [0, 40, 15, 3, 0, 0])
}
// ── 3. 正式站：開關關閉＝完全照舊（內測服與 Beta 共用資料庫，套用後內測服不變）
const U = [await mk('player'), await mk('player', true), await mk('player')] // 第二位是訪客：同一套規則
await setWb('{on,prod}', 'all')
{
    const ev = await event('prod', U, 'weekly')
    await svc(KP, 'end', { id: ev, result: { res: 'win', t: 700, n: 3, brk: [], rows: rowsOf([[1, 1], [2, 2], [3, 3]]) } })
    const rw = (await db.query(`select chest, top, bag from public.wb_rewards where ev = $1`, [ev])).rows
    ok(rw.length === 3 && rw.every((x) => x.chest === 0 && !x.top && x.bag.some((b) => b[0] === 'purse2')), '正式站關閉：沒有寶箱，每個人照舊現場掉寶', rw.map((x) => [x.chest, x.top]))
}
// ── 4. 正式站打開：領獎進背包、開箱寫存檔
await setWb('{chest,on,prod}', 'all')
const E = await event('prod', U, 'weekly')
{
    const s = await svc(KP, 'end', { id: E, result: { res: 'win', t: 700, n: 3, brk: [1, 2], rows: rowsOf([[1, 1], [2, 2], [3, 3]]) } }); ok(s.ok && s.chest && s.top === 2, '正式站結算：寶箱模式，最高貢獻＝位置 2', s)
    for (const p of U) {
        const b = await sv(p.u), r = await call(p.u, p.d, 'wb_claim', { p_ev: E, p_rev: b.rev }, PROD)
        ok(r.ok && !r.test && r.chest === 1 && cnt(r.data, 'wbchest') === 1, '領獎：寶箱放進背包' + (p === U[1] ? '（訪客）' : ''), { chest: cnt(r.data, 'wbchest'), rev: r.rev })
    }
    // 背包放不下寶箱 → 無期限信件
    const X = await mk('player'); const full = mkSave({ bag: Array(48).fill(0).map((_, i) => ({ k: 'stone', n: 99 })) })
    await db.query(`update public.saves set data = $2 where user_id = $1`, [X.u, full])
    const ev = await event('prod', [X], 'weekly'); await svc(KP, 'end', { id: ev, result: { res: 'win', t: 700, n: 1, brk: [], rows: rowsOf([[1, 1]]) } })
    const r = await call(X.u, X.d, 'wb_claim', { p_ev: ev, p_rev: (await sv(X.u)).rev }, PROD)
    const m = await q1(`select title, expires_at, items from public.mails where id = $1`, [r.cmail])
    ok(r.ok && r.cmail && m && m.expires_at === null && m.items[0].k === 'wbchest' && m.items[0].n === 1, '背包滿：寶箱寄進沒有期限的信件（不是 48 小時寄存信）', m)
}
{
    const P = U[0]; let b = await sv(P.u)
    let r = await call(P.u, P.d, 'wb_chest_open', { p_rev: b.rev + 3, p_rid: rid() }, PROD); ok(r.reason === 'stale' && r.rev === b.rev, '版本不對：先同步', r)
    // 戰鬥中不能開
    const evb = await event('prod', [P], 'weekly')
    r = await call(P.u, P.d, 'wb_chest_open', { p_rev: b.rev, p_rid: rid() }, PROD); ok(r.reason === 'battle', '世界 BOSS 場次進行中不能開（回村莊才能開）', r)
    await db.query(`update public.wb_events set state = 'void' where id = $1`, [evb])
    const id = rid()
    r = await call(P.u, P.d, 'wb_chest_open', { p_rev: b.rev, p_rid: id }, PROD)
    const gear = r.gear && r.gear[0]
    ok(r.ok && !r.test && r.gear.length === 1 && r.rev === b.rev + 1 && cnt(r.data, 'wbchest') === 0 && cnt(r.data, gear) === cnt(b.data, gear) + 1 && r.left === 0, '開箱：扣寶箱、裝備進背包、版本 +1', { gear, q: r.q, bag: r.bag })
    ok(r.bag.some((x) => x[0] === 'stone' && x[1] >= 3 && x[1] <= 5) && r.bag.some((x) => x[0] === 'purse2' && x[1] === 1), '附帶 強化石 3～5、大金幣袋 1', r.bag)
    const inst = r.data.bag.find((x) => x && x.k === gear)
    ok(inst && inst.u > 0 && r.data.bag.filter((x) => x && x.u === inst.u).length === 1 && r.data.uid >= inst.u, '裝備有自己的識別碼（u，不和背包裡其他東西重複）', inst)
    ok(!!(await q1(`select 1 x from public.asset_log where user_id = $1 and k = $2 and ev = 'drop' and ref ->> 'wbc' = $3`, [P.u, gear, id])), '資產履歷記下取得來源（wbc）')
    const again = await call(P.u, P.d, 'wb_chest_open', { p_rev: r.rev, p_rid: id }, PROD)
    ok(again.ok && again.dup && again.gear[0] === gear && (await sv(P.u)).rev === r.rev, '斷線後用同一個編號重送：拿到同一份結果，存檔不變', again)
    r = await call(P.u, P.d, 'wb_chest_open', { p_rev: r.rev, p_rid: rid() }, PROD); ok(r.reason === 'noitem', '沒有寶箱了', r)
    // 背包滿：不開
    const Q = U[2]; b = await sv(Q.u)
    let nu = 9000; const bag = b.data.bag.map((x) => (x && x.k === 'wbchest' ? { ...x, n: 2 } : { k: 'w_sword0', u: ++nu })) // 寶箱 2 個（開一個不會空出格子），其他格子都是裝備
    await db.query(`update public.saves set data = jsonb_set(data, '{bag}', $2) where user_id = $1`, [Q.u, JSON.stringify(bag)])
    const b2 = await sv(Q.u)
    r = await call(Q.u, Q.d, 'wb_chest_open', { p_rev: b2.rev, p_rid: rid() }, PROD)
    const b3 = await sv(Q.u)
    ok(r.reason === 'full' && b3.rev === b2.rev && cnt(b3.data, 'wbchest') === 2, '背包放不下開出來的東西：不開，寶箱還在，存檔不變', r)
    // 存檔不能憑空多出寶箱，也不能弄丟
    const G = U[1]; b = await sv(G.u)
    const more = { ...b.data, bag: b.data.bag.map((x) => (x && x.k === 'wbchest' ? { ...x, n: 9 } : x)) }
    r = await call(G.u, G.d, 'save_put', { p_data: more, p_rev: b.rev }, PROD)
    ok(cnt((await sv(G.u)).data, 'wbchest') === 1, '存檔上憑空多出的寶箱被拿掉', cnt((await sv(G.u)).data, 'wbchest'))
    b = await sv(G.u)
    const less = { ...b.data, bag: b.data.bag.map((x) => (x && x.k === 'wbchest' ? null : x)) }
    r = await call(G.u, G.d, 'save_put', { p_data: less, p_rev: b.rev }, PROD)
    ok(cnt((await sv(G.u)).data, 'wbchest') === 1, '存檔上少了寶箱（舊版用戶端不認得、丟棄）會被補回', cnt((await sv(G.u)).data, 'wbchest'))
    // 擺攤、賣給商人：沒有賣價
    ok(!(CFG.val || {}).wbchest && !((CFG.items || {}).wbchest || {}).sell, '寶箱沒有賣價（不能賣、不能擺攤）')
}
// ── 5. 超過 7 天：有寶箱的獎勵還是能領
{
    const Y = await mk('player'); const ev = await event('prod', [Y], 'weekly')
    await svc(KP, 'end', { id: ev, result: { res: 'win', t: 700, n: 1, brk: [], rows: rowsOf([[1, 1]]) } })
    await db.query(`update public.wb_events set ended_at = now() - interval '30 days' where id = $1`, [ev])
    let r = await call(Y.u, Y.d, 'wb_info', {}, PROD); ok(r.claim.includes(ev), '30 天前的場次：有寶箱的獎勵仍列在待領', r.claim)
    r = await call(Y.u, Y.d, 'wb_claim', { p_ev: ev, p_rev: (await sv(Y.u)).rev }, PROD); ok(r.ok && cnt(r.data, 'wbchest') === 1, '仍可以領', r.chest)
}
// ── 6. 機率分布（直接擲 6000 次）：和設定一致
{
    const lc = CFG, N = 6000
    const r = (await db.query(`select (public._wb_chest_roll('knight', $1::jsonb) -> 'gear' ->> 0) k from generate_series(1, ${N})`, [JSON.stringify(lc)])).rows
    const qs = [0, 0, 0, 0, 0, 0]; let none = 0
    for (const x of r) { if (!x.k) { none++; continue } qs[lc.items[x.k].q]++ }
    const pq = (await q1(`select v -> 'chest' -> 'pq' p from public.game_config where k = 'wb'`)).p
    const dev = qs.map((n, i) => Math.abs(n / N * 100 - pq[i]))
    ok(none === 0 && dev.every((x, i) => x < 4 * Math.sqrt(pq[i] * (100 - pq[i]) / N) + 0.01), '6000 次的品質分布在 4 個標準差內：' + qs.map((n) => (n / N * 100).toFixed(1) + '%').join(' / '), pq)
}
// ── 7. 紀念補發：只寄一次、停權不寄、開箱沒開放前不寄
{
    const evs = (await db.query(`select id from public.wb_events where env = 'prod' and kind = 'weekly' and state = 'done' order by created_at limit 2`)).rows.map((x) => x.id)
    await db.query(`update public.profiles set banned = true where id = $1`, [U[2].u])
    const args = (dry) => [`first-wb`, evs, '血月降臨・首次討伐紀念', '感謝參加', dry]
    let r = await q1(`select public._wb_memo_grant($1, $2::uuid[], $3, $4, $5) r`, args(true)); r = r.r
    ok(r.ok && r.dry && r.n === 2 && r.skip === 0, '試算：兩場都參加的人只算一次、停權帳號不算', r)
    await setWb('{chest,on,prod}', 'off')
    r = (await q1(`select public._wb_memo_grant($1, $2::uuid[], $3, $4, $5) r`, args(false))).r; ok(r.reason === 'chest_off', '正式站還沒開放開箱：不寄', r)
    await setWb('{chest,on,prod}', 'all')
    r = (await q1(`select public._wb_memo_grant($1, $2::uuid[], $3, $4, $5) r`, args(false))).r; ok(r.ok && r.n === 2, '寄出 2 封', r)
    const ms = (await db.query(`select user_id, items, expires_at, batch_id from public.mails where batch_id = $1`, [r.batch])).rows
    ok(ms.length === 2 && ms.every((m) => m.items[0].k === 'wbchest' && m.items[0].n === 1 && m.expires_at === null), '每封一個寶箱、沒有期限', ms.length)
    r = (await q1(`select public._wb_memo_grant($1, $2::uuid[], $3, $4, $5) r`, args(false))).r; ok(r.ok && r.n === 0 && r.skip === 2, '再執行一次：全部跳過（不重複發）', r)
    const P = U[0], m = ms.find((x) => x.user_id === P.u), b = await sv(P.u)
    const c = await call(P.u, P.d, 'mail_claim', { p_ids: [Number((await q1(`select id from public.mails where batch_id = $1 and user_id = $2`, [ms[0].batch_id, P.u])).id)], p_rev: b.rev }, PROD)
    ok(c.ok && cnt(c.data, 'wbchest') === 1, '領信：寶箱進背包（堆疊道具）', c.ok ? cnt(c.data, 'wbchest') : c)
    ok(Number((await q1(`select count(*) n from public.audit_log where action = 'wb_memo_grant'`)).n) === 2, '補發有稽核紀錄')
    ok((await db.query(`select 1 from pg_proc where proname = '_wb_memo_grant' and has_function_privilege('authenticated', oid, 'execute')`)).rows.length === 0, '玩家不能呼叫補發函式')
    await db.query(`update public.profiles set banned = false where id = $1`, [U[2].u])
}
// ── 8. GM 信件：開箱沒有對所有人開放之前，寶箱只能寄給單一測試帳號
{
    const gm = await mk('gm'); await setWb('{chest,on,prod}', 'tester')
    let r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '營運', p_title: 't', p_body: 'b', p_items: [{ k: 'wbchest', n: 1 }] })
    ok(r._err === 400 && /wbchest locked/.test(r.message), '對全服寄寶箱：被擋', r.message)
    await setWb('{chest,on,prod}', 'all')
}
// ── 8b. Beta：GM 用信件把寶箱寄給自己 → 領取進背包 → 從背包開（和正式玩家同一套流程；開出來的東西進背包）
{
    await setWb('{chest,on,prod}', 'off') // 和目前的共用資料庫一樣：正式站關閉、Beta 只開放測試玩家／GM
    // 共用資料庫的掉落設定還沒有寶箱：用 schema 的合併語句補上，其他設定不變
    const before = (await q1(`select v from public.game_config where k = 'loot'`)).v
    await db.query(`update public.game_config set v = (v #- '{items,wbchest}') #- '{stack,wbchest}' where k = 'loot'`)
    // GM／測試玩家讀的是 loot_beta（共用資料庫上有）：也要一起補上
    await db.query(`insert into public.game_config (k, v) select 'loot_beta', v from public.game_config where k = 'loot' on conflict (k) do update set v = excluded.v`)
    const merge = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').match(/update public\.game_config set v = jsonb_set\(jsonb_set\(v, '\{items,wbchest\}'[\s\S]*?;\r?\n/)[0]
    await db.query(merge); await db.query(merge) // 重跑也一樣
    const after = (await q1(`select v from public.game_config where k = 'loot'`)).v
    const lb = (await q1(`select v from public.game_config where k = 'loot_beta'`)).v
    ok(lb.items.wbchest.q === 4 && lb.stack.wbchest === 99, 'loot_beta 也補上寶箱')
    ok(JSON.stringify(after) === JSON.stringify(before) && after.items.wbchest.q === 4 && after.stack.wbchest === 99, '掉落設定只補上寶箱的品質與堆疊（重跑不變、其他設定不動）')
    const gm = await mk('gm'), pl = await mk('player')
    let r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'one', p_user: pl.u, p_sender: '營運', p_title: 't', p_body: 'b', p_items: [{ k: 'wbchest', n: 1 }] })
    ok(r._err === 400 && /wbchest locked/.test(r.message), '開放前：寄給一般玩家被擋', r.message)
    r = await call(gm.u, gm.d, 'gm_mail_send', { p_target: 'one', p_user: gm.u, p_sender: '營運', p_title: '寶箱測試', p_body: 'b', p_items: [{ k: 'wbchest', n: 2 }] })
    ok(r && !r._err, 'GM 寄給自己：可以', r)
    const mid = Number((await q1(`select id from public.mails where user_id = $1 order by id desc limit 1`, [gm.u])).id)
    let b = await sv(gm.u)
    r = await call(gm.u, gm.d, 'mail_claim', { p_ids: [mid], p_rev: b.rev }, BETA)
    b = await sv(gm.u)
    ok(r.ok && cnt(b.data, 'wbchest') === 2, 'Beta 領取信件：2 個寶箱進背包', { ok: r.ok, n: cnt(b.data, 'wbchest') })
    await db.query(`insert into public.wb_tchest (user_id, src, ref) values ($1, 'test', 'x1')`, [gm.u]) // 同時有測試帳本：背包優先
    const id1 = rid()
    r = await call(gm.u, gm.d, 'wb_chest_open', { p_rev: b.rev, p_rid: id1 }, BETA)
    b = await sv(gm.u)
    const gk = r.gear && r.gear[0]
    ok(r.ok && r.test === false && r.data && r.left === 1 && cnt(b.data, 'wbchest') === 1 && cnt(b.data, gk) >= 1 && cnt(b.data, 'stone') >= 3 && cnt(b.data, 'purse2') === 1,
        'Beta 從背包開：扣 1 個寶箱、裝備與材料進背包（不是測試結果）', { test: r.test, left: r.left, gk, n: cnt(b.data, 'wbchest') })
    ok(+(await q1(`select count(*) n from public.wb_tchest where user_id = $1 and opened_at is null`, [gm.u])).n === 1, '測試帳本沒有被動到')
    const r2 = await call(gm.u, gm.d, 'wb_chest_open', { p_rev: b.rev, p_rid: id1 }, BETA)
    ok(r2.ok && r2.dup && JSON.stringify(r2.gear) === JSON.stringify(r.gear) && cnt((await sv(gm.u)).data, 'wbchest') === 1, '同一個請求重送：同一個結果、不再扣寶箱')
    r = await call(gm.u, gm.d, 'wb_chest_open', { p_rev: b.rev - 1, p_rid: rid() }, BETA)
    ok(r.reason === 'stale', '存檔版本不對：拒絕（不會覆蓋）', r.reason)
    b = await sv(gm.u); r = await call(gm.u, gm.d, 'wb_chest_open', { p_rev: b.rev, p_rid: rid() }, BETA)
    ok(r.ok && r.test === false && r.left === 0 && cnt((await sv(gm.u)).data, 'wbchest') === 0, '第二個也從背包開，開完 0 個')
    b = await sv(gm.u); r = await call(gm.u, gm.d, 'wb_chest_open', { p_rev: b.rev, p_rid: rid() }, BETA)
    ok(r.ok && r.test === true && !r.data, '背包沒有寶箱時才開測試帳本（只顯示結果）', { test: r.test })
    const log = await q1(`select count(*) n from public.audit_log where actor = $1 and action = 'wb_chest_open'`, [gm.u])
    ok(+log.n === 3, '每次開箱都有稽核紀錄', log)
    await db.query(`delete from public.game_config where k = 'loot_beta'`)
    await setWb('{chest,on,prod}', 'all')
}
// ── 9. 流量等級（restart_state.flow）
{
    let r = (await rpc(null, 'restart_state', { p_ch: 'prod' })).body; ok(r.flow === 0, '平常：0', r.flow)
    await db.query(`update public.game_config set v = v || jsonb_build_object('lv', 2, 'until', now() + interval '10 minutes') where k = 'flow'`)
    r = (await rpc(null, 'restart_state', { p_ch: 'prod' })).body; ok(r.flow === 2, '營運手動設定：2', r.flow)
    await db.query(`update public.game_config set v = v || jsonb_build_object('until', now() - interval '1 minute') where k = 'flow'`)
    r = (await rpc(null, 'restart_state', { p_ch: 'prod' })).body; ok(r.flow === 0, '手動設定過期：回到 0', r.flow)
    await db.query(`update public.game_config set v = v || '{"a1":0,"a2":1000}'::jsonb where k = 'flow'`)
    r = (await rpc(null, 'restart_state', { p_ch: 'prod' })).body; ok(r.flow === 1, '自動判斷（執行中的查詢數 ≥ a1）：1', r.flow)
    await db.query(`update public.game_config set v = v || '{"a1":14,"a2":28}'::jsonb where k = 'flow'`)
}
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過')
process.exit(fail ? 1 : 0)
