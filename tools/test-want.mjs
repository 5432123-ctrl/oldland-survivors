// 攤位收購（T-WANT）的伺服器測試：PGlite＋正式的 schema.sql＋loot.sql
//   node tools/test-want.mjs
// 驗證：預存、成交（部分成交、收滿）、到貨信、取消與收攤退款、不能賣的物品、重送與超收、鑽石與物品守恆、訪客帳號、開關。
// PGlite 只有一條連線；真正同時送出的請求由 tools/test-want-concurrency.mjs 用實際的 Postgres 驗證。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.397.0', PROD = 'prod.396.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c)
const [G1, G2, G3, G4] = [1, 2, 3, 4].map(gear)
const bagOf = (items, size = C.bag) => { const b = Array(size).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const mails = async (u) => (await db.query(`select * from public.mails where user_id = $1 order by id`, [u])).rows
const one = async (q, a) => (await db.query(q, a)).rows[0]
const all = async (q, a) => (await db.query(q, a)).rows
const open = async (u, wants, o = {}) => { const s = await getSave(u); return call(u, 'stall_open', { p_name: o.name ?? '收購小舖', p_x: o.x ?? 1104, p_y: o.y ?? 872, p_tint: 1, p_items: o.items ?? [], p_rev: o.rev ?? s.rev, p_cur: o.cur ?? 'dia', p_wants: wants }, o.cl) }
const sell = async (u, want, us, price, o = {}) => { const s = await getSave(u); return call(u, 'stall_want_sell', { p_want: want, p_us: us, p_n: o.n ?? (us ? us.length : null), p_price: price, p_rev: o.rev ?? s.rev, p_cur: o.cur ?? 'dia' }, o.cl) }
const claim = async (u, ids) => { const s = await getSave(u); return call(u, 'mail_claim', { p_ids: ids, p_rev: s.rev }) }
const wants = (sid) => all(`select * from public.stall_wants where stall_id = $1 order by id`, [sid])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || []), ...(d.wh || [])].filter((o) => o && o.k === k).reduce((a, o) => a + (o.n || 1), 0)
const reset = async () => { for (const t of ['stall_want_fills', 'stall_wants', 'stall_items', 'stalls', 'mails']) await db.query(`delete from public.${t} where true`) }
// 全服的鑽石：存檔裡的＋收購保管中的＋還沒領的信裡的＋已經回收的手續費（應該恆等於一開始發的）
const diaAll = async () => +(await one(`select coalesce((select sum((data ->> 'dia')::numeric) from public.saves), 0)
    + coalesce((select sum(held) from public.stall_wants), 0)
    + coalesce((select sum((x ->> 'n')::numeric) from public.mails m, jsonb_array_elements(m.items) x where m.claimed_at is null and x ->> 'k' = 'dia'), 0)
    + coalesce((select sum(fee) from public.stall_want_fills), 0) as t`)).t

const A = await user('a@x'), B = await user('b@x'), D = await user('d@x'), GM = await user('gm@x'), P = await user('player@x'), GST = await anon()
for (const u of [A, B, D, GM, P, GST]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester', name = case id when $1 then '收購阿明' when $2 then '賣家小華' else name end where id = any($3)`, [A, B, [A, B, D, GST]])
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
const seedA = (dia = 10000) => setSave(A, mkSave({ dia, gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: G2 }]) }))
const seedB = () => setSave(B, mkSave({ dia: 5, uid: 500, eq: { weapon: { u: 410, k: G3, e: 7 } }, wh: [{ u: 420, k: G3, e: 7 }],
    bag: bagOf([{ u: 401, k: G3, e: 7 }, { u: 402, k: G3, e: 7 }, { u: 403, k: G3, e: 6 }, { u: 404, k: G3, e: 7, nb: 1 }, { u: 405, k: G3, e: 7, lk: 1 }, { u: 406, k: G2, e: 7 }, { u: 407, k: G3, e: 7 }, { u: 408, k: 'stone', n: 60 }, { u: 409, k: G3 }]) }))
let TOTAL0 = 0
const mark = async () => { TOTAL0 = await diaAll() } // 每次重新布置之後記下全服鑽石總量，之後的每一步都應該維持不變

// ── 1. 開關：Beta 只有測試玩家、正式站預設不開放
await seedA(); await seedB()
let r = await call(A, 'stall_list', { p_cfg: true })
ok(r.on && r.cfg.want === true && r.cfg.wmax === 4 && r.cfg.wqty === 20, 'Beta 測試玩家：收購開放，附上限參數', r.cfg && { want: r.cfg.want, wmax: r.cfg.wmax })
r = await call(P, 'stall_list', { p_cfg: true }, PROD)
ok(r.on && r.cfg.want === false, '正式站一般玩家：擺攤照常，收購還沒開放', r.cfg && r.cfg.want)
await setSave(P, mkSave({ dia: 5000 }))
r = await open(P, [{ k: G3, e: 0, qty: 1, price: 100 }], { cl: PROD })
ok(!r.ok && r.reason === 'want_off' && (await getSave(P)).data.dia === 5000, '正式站還沒開放時不能建立收購單，不扣任何東西', r)

// ── 2. 建立收購單的檢查：任何一項不合格就整筆不成立、不扣鑽石
const a0 = await getSave(A)
const bad = async (w, why, msg, o) => { const x = await open(A, w, o); const s = await getSave(A); ok(!x.ok && x.reason === why && s.rev === a0.rev && s.data.dia === 10000 && s.data.gold === 5000, msg + ' → ' + why, x) }
await bad([], 'bad', '沒有商品也沒有收購單')
await bad([{ k: G3, e: 7, qty: 1, price: 19 }], 'price', '低於最低價 20 鑽')
await bad([{ k: G3, e: 7, qty: 1, price: 10.5 }], 'price', '小數價格')
await bad([{ k: G3, e: 7, qty: 1, price: -100 }], 'price', '負數價格')
await bad([{ k: G3, e: 7, qty: 1, price: '100' }], 'price', '價格不是數字')
await bad([{ k: G3, e: 7, qty: 0, price: 100 }], 'bad', '數量 0')
await bad([{ k: G3, e: 7, qty: -1, price: 100 }], 'bad', '負數數量')
await bad([{ k: G3, e: 7, qty: 1.5, price: 100 }], 'bad', '小數數量')
await bad([{ k: G3, e: 7, qty: 21, price: 100 }], 'bad', '裝備超過每張單的數量上限')
await bad([{ k: G3, e: 16, qty: 1, price: 100 }], 'bad', '強化等級超過 15')
await bad([{ k: G3, e: 7, lot: 2, qty: 1, price: 100 }], 'bad', '裝備不能設定每組數量')
await bad([{ k: G3, e: 7, qty: 1, price: 100 }, { k: G3, e: 7, qty: 2, price: 200 }], 'bad', '同一種東西兩張單')
await bad([{ k: 'nope', qty: 1, price: 100 }], 'cannot', '不存在的物品')
await bad([{ k: 'jobbook', qty: 1, price: 100 }], 'cannot', '不能交易的道具（勇者手記）')
await bad([{ k: 'stone', e: 3, lot: 10, qty: 1, price: 100 }], 'bad', '堆疊道具不能指定強化等級')
await bad([{ k: 'stone', lot: 1000, qty: 1, price: 100 }], 'bad', '每組數量超過上限')
await bad([1, 2, 3, 4, 5].map((e) => ({ k: G3, e, qty: 1, price: 100 })), 'bad', '超過收購單張數上限')
await bad([{ k: G3, e: 7, qty: 10, price: 1001 }], 'dia', '鑽石不夠預存（差 10 鑽）')
await bad([{ k: G3, e: 7, qty: 1, price: 100 }], 'cur', '畫面幣別和伺服器不同', { cur: 'gold' })
await bad({ k: G3 }, 'bad', '收購單不是陣列')
await mark()

// ── 3. 開張：預存全部鑽石
r = await open(A, [{ k: G3, e: 7, qty: 3, price: 1000 }, { k: 'stone', lot: 10, qty: 5, price: 50 }], { items: [{ u: 201, price: 300 }] })
let sa = await getSave(A)
ok(r.ok && r.hold === 3250 && sa.data.dia === 10000 - 3250 && sa.data.gold === 4500, '開張成功：預存 3 × 1000 ＋ 5 × 50 ＝ 3250 鑽、租金 500 金幣', { r: r.ok ? { hold: r.hold } : r, dia: sa.data.dia, gold: sa.data.gold })
const SID = r.stall
let ws = await wants(SID)
const [WG, WS] = ws
ok(ws.length === 2 && +WG.held === 3000 && +WG.pay === 1000 && +WG.fee === 50 && +WG.net === 950 && +WS.held === 250 && +WS.fee === 3 && +WS.net === 47 && WS.lot === 10, '收購單：每件付出／手續費／實得在開張時算好（5% 無條件進位，賣家負擔）', ws.map((w) => [w.held, w.pay, w.fee, w.net]))
r = await call(B, 'stall_list', {})
ok(r.rows.length === 1 && r.rows[0][7] === 1 && r.rows[0][8] === 2, '攤位清單：第 9 欄是還在收購的單數', r.rows)
r = await call(B, 'stall_view', { p_id: SID })
ok(r.ok && r.want_on && r.wants.length === 2 && r.wants[0].price === 1000 && r.wants[0].net === 950 && r.wants[0].qty === 3 && r.wants[0].got === 0 && !('held' in r.wants[0]), '別人點開攤位：看得到收購單、單價、賣家實得、剩餘數量；看不到保管金額', r.wants)
r = await call(A, 'stall_view', { p_id: SID })
ok(r.mine && r.wants[0].held === 3000, '攤主自己：另外看得到保管中的預存款', r.wants)
const dl = await one(`select src, d, ref from public.dia_log where user_id = $1 order by id desc limit 1`, [A])
ok(dl.src === 'stall_open' && +dl.d === -3250 && dl.ref.want_hold === 3250, '鑽石逐筆紀錄：預存記在 stall_open', dl)
ok(await diaAll() === TOTAL0, '守恆：全服鑽石總量不變（存檔＋保管）', await diaAll())

// ── 4. 賣給收購單：不能賣的東西一律擋下，不動任何資產
const b0 = await getSave(B)
const no = async (us, why, msg, o = {}) => { const x = await sell(B, o.want ?? WG.id, us, o.price ?? 1000, o); const s = await getSave(B); const w = (await wants(SID))[0]; ok(!x.ok && x.reason === why && s.rev === b0.rev && s.data.dia === 5 && +w.held === 3000 && w.got === 0, msg + ' → ' + why, x) }
await no([403], 'mismatch', '強化等級不同（+6 賣給收 +7 的單）')
await no([409], 'mismatch', '沒強化的同款')
await no([406], 'mismatch', '不同種類的裝備')
await no([404], 'bound', '綁定的裝備')
await no([405], 'locked', '上鎖的裝備')
await no([410], 'noitem', '穿在身上的裝備')
await no([420], 'noitem', '倉庫裡的裝備')
await no([999], 'noitem', '不存在的實體編號')
await no([401, 401], 'bad', '同一件送兩次')
await no([], 'bad', '沒有選任何東西')
await no([401], 'price', '單價和畫面看到的不同', { price: 999 })
await no([401], 'cur', '幣別不同', { cur: 'gold' })
await no([401], 'stale', '存檔版本過舊', { rev: b0.rev - 1 })
await no([401], 'bad', '拿裝備去賣堆疊道具的單', { want: WS.id, price: 50 })
await db.query(`insert into public.recall_cases (id, user_id, state, reason) values (901, $1, 'open', 't') on conflict do nothing`, [B]).catch(() => null)
r = await sell(A, WG.id, [201], 1000)
ok(!r.ok && r.reason === 'own', '不能賣給自己的收購單', r)
r = await sell(P, WG.id, [1], 1000)
ok(!r.ok && r.reason === 'off', '沒有開放的玩家（Beta 站一般玩家）不能賣', r)
r = await sell(B, WG.id, [401], 1000, { cl: PROD })
ok(!r.ok && (r.reason === 'off' || r.reason === 'staff' || r.reason === 'gone'), '從另一個站送來的請求不成交', r)
r = await rpc(null, 'stall_want_sell', { p_want: WG.id, p_us: [401], p_n: 1, p_price: 1000, p_rev: 1, p_cur: 'dia' }, BETA)
ok(r.status !== 200, '沒登入不能呼叫', r.status)

// ── 5. 成交：賣家立刻拿到鑽石、收購者（不在線上）收到信
r = await sell(B, WG.id, [401], 1000)
let sb = await getSave(B)
ok(r.ok && r.net === 950 && r.fee === 50 && r.left === 2 && sb.data.dia === 955 && !sb.data.bag.some((o) => o && o.u === 401), '賣 1 件：賣家立刻拿到 950 鑽（扣 5% 手續費），裝備離開背包', r.ok ? { net: r.net, dia: sb.data.dia } : r)
ws = await wants(SID)
ok(ws[0].got === 1 && +ws[0].held === 2000 && ws[0].state === 'on', '收購單：已收 1／3，保管金額剩 2000', ws[0])
let ma = await mails(A)
ok(ma.length === 1 && ma[0].kind === 'stall' && ma[0].expires_at === null && ma[0].items.length === 1 && ma[0].items[0].k === G3 && ma[0].items[0].e === 7 && ma[0].title === '收購到貨通知', '收購者收到到貨信：沒有期限、帶強化等級', ma[0] && ma[0].items)
r = await sell(B, WG.id, [401], 1000)
ok(!r.ok && r.reason === 'noitem' && (await getSave(B)).data.dia === 955, '重送同一件：第二次沒有東西可賣，不會再付一次', r)
r = await sell(B, WG.id, [402, 407, 409], 1000)
ok(!r.ok, '混進一件不符合的：整筆不成立', r)
r = await sell(B, WG.id, [402], 1000)
ma = await mails(A)
ok(r.ok && r.left === 1 && ma.length === 1 && ma[0].items.length === 2 && ma[0].read_at === null, '第二次成交：累加在同一封還沒領的到貨信裡（不會每次多一封）', { r: r.ok, n: ma.length, items: ma[0].items.length })
const fl = await all(`select * from public.stall_want_fills order by id`)
ok(fl.length === 2 && fl[0].us[0] === 401 && +fl[0].pay === 1000 && +fl[0].fee === 50 && +fl[0].net === 950 && fl[0].seller === B && fl[0].buyer === A && +fl[0].mail_id === +ma[0].id, '成交紀錄：賣家、收購者、原本的實體編號、金額、到貨信', fl[0])
const al = await all(`select ev, k, u, e, ref from public.asset_log where user_id = $1 and ev = 'want_sold' order by id`, [B])
ok(al.length === 2 && al[0].u === 401 && al[0].e === 7 && al[0].ref.to === A && al[0].ref.want === +WG.id, '資產履歷：賣家這邊每件一筆，指向收購者', al[0])
const au = await one(`select detail from public.audit_log where action = 'want_sell' order by id desc limit 1`)
ok(au && au.detail.net === 950 && au.detail.left === 1, '操作紀錄：want_sell', au && au.detail)
ok(await diaAll() === TOTAL0, '守恆：成交後全服鑽石總量不變（賣家實得＋手續費＋保管＝原本的預存）', await diaAll())
// 收購者領信：放進背包、新的實體編號、強化等級照舊
r = await claim(A, [ma[0].id])
sa = await getSave(A)
const gotG = sa.data.bag.filter((o) => o && o.k === G3)
ok(r.ok && gotG.length === 2 && gotG.every((o) => o.e === 7 && o.u > 300) && gotG[0].u !== gotG[1].u && sa.data.uid >= gotG[1].u, '收購者領信：2 件 +7 進背包，各有自己的新編號', gotG)
r = await claim(A, [ma[0].id])
ok(!r.ok && (await getSave(A)).data.bag.filter((o) => o && o.k === G3).length === 2, '同一封信不能領兩次', r)
// 背包滿：放得下的先領，其餘留在信裡
r = await sell(B, WG.id, [407], 1000)
ws = await wants(SID)
ma = await mails(A)
ok(r.ok && r.left === 0 && ws[0].state === 'done' && +ws[0].held === 0 && ws[0].got === 3 && ma.length === 2 && ma[1].items.length === 1, '收滿：狀態 done、保管金額歸零；前一封領完了所以開新的到貨信', { st: ws[0].state, held: ws[0].held, mails: ma.length })
await db.query(`insert into public.saves (user_id, data, rev) values ($1, '{}', 0) on conflict do nothing`, [D])
await setSave(D, mkSave({ uid: 700, bag: bagOf([{ u: 601, k: G3, e: 7 }]) }))
r = await sell(D, WG.id, [601], 1000)
ok(!r.ok && r.reason === 'full' && (await getSave(D)).data.bag[0].u === 601, '收滿之後不能再賣（不會超收）', r)
sa = await getSave(A)
await setSave(A, { ...sa.data, bag: sa.data.bag.map((o) => o || { u: 9000 + Math.floor(Math.random() * 1e6), k: G1 }) })
r = await claim(A, [ma[1].id])
ok(!r.ok && r.reason === 'room' && (await mails(A))[1].items.length === 1, '背包滿了：到貨信領不了，物品留在信裡不會消失', r)
await setSave(A, sa.data)
r = await claim(A, [ma[1].id])
ok(r.ok && (await getSave(A)).data.bag.filter((o) => o && o.k === G3).length === 3, '清出空位後領到第 3 件', r.ok)
r = await call(B, 'stall_list', {})
ok(r.rows.length === 1 && r.rows[0][8] === 1, '一張單收滿、另一張還在收：攤位繼續營業', r.rows)

// ── 6. 堆疊道具：一組 10 顆 50 鑽
r = await sell(B, WS.id, null, 50, { n: 2 })
sb = await getSave(B)
ok(r.ok && r.n === 20 && r.net === 94 && cnt(sb.data, 'stone') === 40 && sb.data.dia === 2855 + 94, '賣 2 組強化石：扣 20 顆、拿到 2 × 47 鑽', r.ok ? { n: r.n, net: r.net, dia: sb.data.dia } : r)
r = await sell(B, WS.id, null, 50, { n: 4 })
ok(!r.ok && r.reason === 'over' && r.left === 3, '超過剩餘數量：整筆不成立（剩 3 組）', r)
await setSave(B, { ...(await getSave(B)).data, mb: { stone: 35 } })
r = await sell(B, WS.id, null, 50, { n: 1 })
ok(!r.ok && r.reason === 'mbound' && r.free === 5, '綁定的強化石不能賣（40 顆裡 35 顆綁定）', r)
await setSave(B, { ...(await getSave(B)).data, mb: {} })
r = await sell(B, WS.id, null, 50, { n: 0 })
ok(!r.ok && r.reason === 'bad', '賣 0 組', r)
r = await sell(B, WS.id, null, 50, { n: -1 })
ok(!r.ok && r.reason === 'bad', '賣負數組', r)
ma = await mails(A)
const sm = ma[ma.length - 1]
ok(sm.items.length === 1 && sm.items[0].k === 'stone' && sm.items[0].n === 20, '到貨信：20 顆強化石', sm.items)
r = await sell(B, WS.id, null, 50, { n: 1 })
ok(r.ok && (await mails(A)).pop().items[0].n === 30, '再賣 1 組：同一封信累加成 30 顆', r.ok)
ok(await diaAll() === TOTAL0, '守恆：堆疊道具成交後總量不變', await diaAll())

// ── 7. 取消收購：退還還沒成交的預存款
r = await call(B, 'stall_want_cancel', { p_want: WS.id })
ok(!r.ok && r.reason === 'none', '別人不能取消我的收購單', r)
r = await call(A, 'stall_want_cancel', { p_want: WS.id })
ws = await wants(SID)
ok(r.ok && r.amt === 100 && ws[1].state === 'cancel' && +ws[1].held === 0 && +ws[1].refund === 100 && !r.closed, '取消：退還 2 組 × 50 ＝ 100 鑽（已成交的 3 組不退）', r)
r = await call(A, 'stall_want_cancel', { p_want: WS.id })
ok(!r.ok && r.reason === 'done', '重複取消：不會退第二次', r)
r = await sell(B, WS.id, null, 50, { n: 1 })
ok(!r.ok && r.reason === 'closed', '取消之後不能再賣給這張單', r)
const rm = (await mails(A)).pop()
ok(rm.title === '收購預存款退還' && rm.items[0].k === 'dia' && rm.items[0].n === 100 && rm.expires_at === null, '退款信：100 鑽、沒有期限', rm.items)
const dBefore = (await getSave(A)).data.dia
r = await claim(A, (await mails(A)).filter((m) => !m.claimed_at).map((m) => m.id))
sa = await getSave(A)
ok(r.ok && sa.data.dia === dBefore + 100 && cnt(sa.data, 'stone') === 30, '領信：100 鑽退回、30 顆強化石入帳', { dia: sa.data.dia, stone: cnt(sa.data, 'stone') })
ok(sa.data.dia === 10000 - 3 * 1000 - 3 * 50, '收購者最後只付了實際成交的部分（3 件 × 1000 ＋ 3 組 × 50）', sa.data.dia)
r = await call(B, 'stall_list', {})
ok(r.rows.length === 1 && r.rows[0][8] === 0 && r.rows[0][7] === 1, '收購單都結束了，但還有商品在賣：攤位繼續營業', r.rows)
ok(await diaAll() === TOTAL0, '守恆：取消與領信之後總量不變', await diaAll())
r = await call(A, 'stall_close', {})
ok(r.ok && r.n === 1 && !('wn' in r), '收攤：沒有收購中的單，不會多退', r)

// ── 8. 只有收購單的攤位：收滿或全部取消就自動收攤
await reset(); await seedA(); await seedB(); await mark()
r = await open(A, [{ k: G3, e: 7, qty: 1, price: 500 }])
const S2 = r.stall; ws = await wants(S2)
ok(r.ok && (await call(B, 'stall_list', {})).rows[0][7] === 0, '只掛收購單也可以開張（沒有商品）', r.ok)
r = await sell(B, ws[0].id, [401], 500)
const st2 = await one(`select closed_at, close_why, want_n from public.stalls where id = $1`, [S2])
ok(r.ok && st2.closed_at && st2.close_why === 'sold' && st2.want_n === 0, '唯一的收購單收滿：攤位自動收攤、把空地讓出來', st2)
r = await open(A, [{ k: G3, e: 7, qty: 2, price: 500 }, { k: G2, e: 0, qty: 1, price: 100 }])
const S3 = r.stall; ws = await wants(S3)
r = await call(A, 'stall_want_cancel', { p_want: ws[0].id })
ok(r.ok && r.amt === 1000 && !r.closed, '取消第一張：攤位還有另一張單', r)
r = await call(A, 'stall_want_cancel', { p_want: ws[1].id })
ok(r.ok && r.amt === 100 && r.closed && (await one(`select closed_at from public.stalls where id = $1`, [S3])).closed_at, '取消最後一張：沒有東西在賣也沒有在收 → 自動收攤', r)

// ── 9. 收攤與到期：還在收購的單全部退款
r = await open(A, [{ k: G3, e: 7, qty: 3, price: 500 }, { k: G2, e: 0, qty: 2, price: 100 }], { items: [{ u: 201, price: 300 }] })
const S4 = r.stall; ws = await wants(S4)
await sell(B, ws[0].id, [402], 500)
r = await call(A, 'stall_close', {})
ok(r.ok && r.n === 1 && r.wn === 2 && r.wamt === 1200, '主動收攤：未售商品寄回，另外一封信退還 2 × 500 ＋ 2 × 100 ＝ 1200 鑽', r)
ws = await wants(S4)
ok(ws.every((w) => w.state === 'back' && +w.held === 0) && +ws[0].refund === 1000 && +ws[1].refund === 200, '收購單狀態 back，保管金額歸零', ws.map((w) => [w.state, w.held, w.refund]))
r = await sell(B, ws[0].id, [407], 500)
ok(!r.ok && r.reason === 'closed' && (await getSave(B)).data.bag.some((o) => o && o.u === 407), '收攤之後不能再賣', r)
r = await call(A, 'stall_want_cancel', { p_want: ws[0].id })
ok(!r.ok && r.reason === 'closed', '收攤之後取消：已經退過了，不會再退', r)
ok(await diaAll() === TOTAL0, '守恆：收攤後總量不變', await diaAll())
await claim(A, (await mails(A)).filter((m) => !m.claimed_at).map((m) => m.id))
r = await open(A, [{ k: G3, e: 7, qty: 2, price: 500 }])
const S5 = r.stall; ws = await wants(S5)
await db.query(`update public.stalls set expires_at = now() - interval '1 minute' where id = $1`, [S5])
r = await sell(B, ws[0].id, [407], 500)
ok(!r.ok && r.reason === 'closed', '到期但還沒收的攤位：不能成交', r)
await db.query(`select public._stall_tick()`)
ws = await wants(S5)
const em = (await mails(A)).pop()
ok(ws[0].state === 'back' && +ws[0].refund === 1000 && em.title === '收購預存款退還' && em.items[0].n === 1000 && em.body.includes('營業時間已經結束'), '到期（排程收攤，攤主不在線上）：預存款用信退還', { st: ws[0].state, items: em.items })
await db.query(`select public._stall_tick()`)
ok((await mails(A)).filter((m) => m.title === '收購預存款退還' && !m.claimed_at).length === 1, '排程重跑：不會退第二次', null)
ok(await diaAll() === TOTAL0, '守恆：到期退款後總量不變', await diaAll())

// ── 10. 商品賣完但還有收購單：攤位繼續營業
await reset(); await seedA(); await seedB()
await setSave(D, mkSave({ dia: 1000 })); await mark()
r = await open(A, [{ k: G3, e: 7, qty: 1, price: 500 }], { items: [{ u: 201, price: 300 }] })
const S6 = r.stall; ws = await wants(S6)
const it6 = await one(`select id from public.stall_items where stall_id = $1`, [S6])
r = await call(D, 'stall_buy', { p_item: it6.id, p_price: 300, p_rev: (await getSave(D)).rev, p_cur: 'dia' })
let st6 = await one(`select closed_at, left_n, want_n from public.stalls where id = $1`, [S6])
ok(r.ok && !st6.closed_at && st6.left_n === 0 && st6.want_n === 1, '最後一件商品賣掉：還有收購單，攤位不收', st6)
r = await sell(B, ws[0].id, [401], 500)
st6 = await one(`select closed_at, close_why from public.stalls where id = $1`, [S6])
ok(r.ok && st6.closed_at && st6.close_why === 'sold', '收購單也收滿：這時才自動收攤', st6)
ok(await diaAll() === TOTAL0 - 15, '守恆：買商品（手續費 15 鑽由既有流程回收）＋收購成交後，其餘總量不變', await diaAll())

// ── 11. 訪客帳號：同一套規則
await reset(); await seedA(); await seedB()
await setSave(GST, mkSave({ dia: 3000, uid: 50, bag: bagOf([{ u: 11, k: G3, e: 7 }]) })); await mark()
r = await open(GST, [{ k: G2, e: 0, qty: 1, price: 200 }], { x: 1592, y: 1000, name: '訪客收購' })
ok(r.ok && (await getSave(GST)).data.dia === 2800, '訪客可以建立收購單（訪客是登入方式，不是玩家階級）', r.ok)
r = await open(A, [{ k: G3, e: 7, qty: 1, price: 500 }])
ws = await wants(r.stall)
r = await sell(GST, ws[0].id, [11], 500)
ok(r.ok && (await getSave(GST)).data.dia === 2800 + 475, '訪客可以賣給收購單，立刻拿到鑽石', r.ok)

ok(await diaAll() === TOTAL0, '守恆：訪客交易後總量不變', await diaAll())
// ── 12. 開關關掉之後：不能再成交，但預存款拿得回來
await reset(); await seedA(); await seedB(); await mark()
r = await open(A, [{ k: G3, e: 7, qty: 2, price: 500 }])
ws = await wants(r.stall)
await db.query(`update public.game_config set v = jsonb_set(v, '{want,beta}', '"off"') where k = 'stall'`)
r = await sell(B, ws[0].id, [401], 500)
ok(!r.ok && r.reason === 'off', '收購功能關閉：不能成交', r)
r = await open(B, [{ k: G2, e: 0, qty: 1, price: 100 }], { x: 1592, y: 1000 })
ok(!r.ok && r.reason === 'want_off', '收購功能關閉：不能建立新的收購單', r)
r = await call(A, 'stall_want_cancel', { p_want: ws[0].id })
ok(r.ok && r.amt === 1000 && r.closed, '收購功能關閉：取消照樣退款', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{want,beta}', '"tester"') where k = 'stall'`)
ok(await diaAll() === TOTAL0, '守恆：關閉期間總量不變', await diaAll())

// ── 13. 資料表的最後一道防線：超收、保管金額對不上都寫不進去
await reset(); await seedA(); await seedB(); await mark()
r = await open(A, [{ k: G3, e: 7, qty: 2, price: 500 }])
ws = await wants(r.stall)
const tryq = async (q) => { try { await db.query(q, [ws[0].id]); return 'ok' } catch (e) { return e.message } }
ok(/stall_wants_(got|held|done)_chk/.test(await tryq(`update public.stall_wants set got = 3 where id = $1`)), '直接把已收件數改成超過收購數量：被資料表擋下', null)
ok(/stall_wants_(got|held|done)_chk/.test(await tryq(`update public.stall_wants set got = 1 where id = $1`)), '只加件數、不動保管金額：被擋下', null)
ok(/stall_wants_(got|held|done)_chk/.test(await tryq(`update public.stall_wants set held = held + 1 where id = $1`)), '保管金額憑空變多：被擋下', null)
ok(/stall_wants_(got|held|done)_chk/.test(await tryq(`update public.stall_wants set refund = 500 where id = $1`)), '退款和保管重複計算：被擋下', null)
// 玩家不能直接讀寫資料表、不能呼叫內部函式
for (const [q, msg] of [[`select * from public.stall_wants`, '讀收購單資料表'], [`update public.stall_wants set held = 0 where true`, '改收購單資料表'], [`select * from public.stall_want_fills`, '讀成交紀錄'],
    [`select public._stall_want_back(1, null, 'back', 'x')`, '呼叫內部退款函式'], [`select public._want_on('gm', '{}'::jsonb)`, '呼叫內部開關函式']]) {
    let e = null
    try { await db.transaction(async (tx) => { await tx.exec(`set local role authenticated`); await tx.query(q) }) } catch (x) { e = x.code }
    ok(e === '42501', '玩家身分直接' + msg + '：沒有權限', e)
}

// ── 14. 經濟統計口徑、GM 追蹤、重置範圍
r = await sell(B, ws[0].id, [401], 500)
const ek = await all(`select distinct public._econ_kind(m) as kind, m from (values ('dia_out:want_hold'), ('dia_in:want_sell'), ('dia_fee:want')) t(m) order by 2`)
ok(ek.find((x) => x.m === 'dia_out:want_hold').kind === 'dia_xfer' && ek.find((x) => x.m === 'dia_in:want_sell').kind === 'dia_xfer' && ek.find((x) => x.m === 'dia_fee:want').kind === 'dia_sink', '統計口徑：預存與賣家實得＝玩家之間流通、手續費＝回收', ek)
r = await call(GM, 'gm_stalls', { p_user: null, p_env: 'all' })
ok(r.wants && r.wants.length === 1 && r.wants[0].held === 500 && r.fills.length === 1 && r.fills[0].sn === '賣家小華' && r.wsum.held === 500 && r.open[0].wants === 1, 'GM 擺攤追蹤：收購單、成交紀錄、保管總額', r.wsum)
r = await call(B, 'gm_stalls', {})
ok(r._err === 403, '一般玩家不能看 GM 追蹤', r)
const sc = (await one(`select public._season_scope() as s`)).s
ok(JSON.stringify(sc).includes('stall_wants') && JSON.stringify(sc).includes('stall_want_fills'), '重置範圍：兩張新資料表都已登記', null)
// 舊版頁面（不帶 p_wants）照常開張
r = await call(B, 'stall_open', { p_name: '舊版頁面', p_x: 1592, p_y: 1000, p_tint: 0, p_items: [{ u: 402, price: 100 }], p_rev: (await getSave(B)).rev, p_cur: 'dia' })
ok(r.ok && !('hold' in r), '舊版頁面不帶收購參數：照常開張', r.ok ? 1 : r)
ok(await diaAll() === TOTAL0, '守恆：全部測試結束，全服鑽石總量仍然等於一開始發的', await diaAll())

// ── 15. 破碎精華（結晶碎片）與祝福強化石（創辦人 2027-01-01 指定）
await reset(); await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'bless'`)
{ const a0 = await getSave(A), b0 = await getSave(B), T1 = async () => +(await one(`select coalesce((select sum((data ->> 'dia')::numeric) from public.saves), 0) + coalesce((select sum(held) from public.stall_wants), 0) + coalesce((select sum(fee) from public.stall_want_fills), 0) as n`)).n
    await setSave(A, mkSave({ dia: 20000, gold: 5000 })); await setSave(B, mkSave({ dia: 0, bag: bagOf([{ u: 1, k: 'shard', n: 500 }, { u: 2, k: 'bstone', n: 30 }]), mb: { bstone: 25 } }))
    const t0 = await T1(), q = await open(A, [{ k: 'shard', lot: 100, qty: 3, price: 200 }, { k: 'bstone', lot: 5, qty: 2, price: 1000 }])
    ok(q.ok && q.hold === 2600, '收購破碎精華與祝福強化石：預存 3×200＋2×1000 ＝ 2,600 鑽', q)
    const [ws1, ws2] = await all(`select * from public.stall_wants where state = 'on' order by id`)
    let x = await sell(B, ws1.id, null, 200, { n: 3 }), y = await getSave(B)
    ok(x.ok && x.n === 300 && cnt(y.data, 'shard') === 200 && y.data.dia === 570, '賣 300 個破碎精華：實得 570 鑽（扣 5%）', x.ok ? { n: x.n, dia: y.data.dia } : x)
    x = await sell(B, ws2.id, null, 1000, { n: 2 })
    ok(!x.ok && x.reason === 'mbound' && x.free === 5, '綁定的祝福強化石不能賣（30 顆裡 25 顆綁定）', x)
    x = await sell(B, ws2.id, null, 1000, { n: 1 }); y = await getSave(B)
    ok(x.ok && cnt(y.data, 'bstone') === 25 && y.data.dia === 570 + 950, '沒綁定的 5 顆可以賣：實得 950 鑽', x.ok ? y.data.dia : x)
    const its = (await mails(A)).flatMap((m) => m.items)
    ok(its.some((i) => i.k === 'shard' && i.n === 300) && its.some((i) => i.k === 'bstone' && i.n === 5), '到貨信：300 個破碎精華、5 顆祝福強化石', its)
    await claim(A, (await mails(A)).map((m) => m.id)); y = await getSave(A)
    ok(cnt(y.data, 'shard') === 300 && cnt(y.data, 'bstone') === 5, '收購者領到材料', { s: cnt(y.data, 'shard'), b: cnt(y.data, 'bstone') })
    ok(await T1() === t0, '守恆：兩種材料成交後鑽石總量不變', await T1())
    await reset(); await setSave(A, a0.data); await setSave(B, b0.data) }

console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 失敗` : ''))
process.exit(fails ? 1 : 0)
