// 玩家擺攤的伺服器測試：PGlite＋正式的 schema.sql＋loot.sql
//   node tools/test-stall.mjs
// 2026-12-28（P0-12／P0-13）：成交改用鑽石（租金仍是金幣 500）、48 小時、手續費 5% 收款方負擔無條件進位、一般強化石可以上架、最低售價 20 鑽。金幣舊攤位的相容見 test-p0-d-stall.mjs
// PGlite 只有一條連線，沒辦法真的同時送兩個請求；「同時購買」以連續兩個買家驗證結果（第二個拿到 sold），真正的互斥靠資料列鎖（買家存檔 → 攤位 → 商品）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.107.0', PROD = 'prod.105.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c)
const [W, G1, G2, G3, G4] = [0, 1, 2, 3, 4].map(gear)
const bagOf = (items, size = C.bag) => { const b = Array(size).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const mails = async (u) => (await db.query(`select * from public.mails where user_id = $1 order by id`, [u])).rows
const alog = async (u, ev) => (await db.query(`select ev, k, u, e, ref, env from public.asset_log where user_id = $1 and ev = $2 order by id`, [u, ev])).rows
const open = async (u, items, o = {}) => { const s = await getSave(u); return call(u, 'stall_open', { p_name: o.name ?? '測試小舖', p_x: o.x ?? 1104, p_y: o.y ?? 872, p_tint: o.tint ?? 1, p_items: items, p_rev: o.rev ?? s.rev, p_cur: o.cur ?? 'dia' }, o.cl) }
const buy = async (u, item, price, o = {}) => { const s = await getSave(u); return call(u, 'stall_buy', { p_item: item, p_price: price, p_rev: o.rev ?? s.rev, p_cur: o.cur ?? 'dia' }, o.cl) }
const claim = async (u, ids) => { const s = await getSave(u); return call(u, 'mail_claim', { p_ids: ids, p_rev: s.rev }) }
const has = (d, u) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].find((o) => o && o.u === u)
const reset = async () => { await db.query(`delete from public.stall_items where true`); await db.query(`delete from public.stalls where true`); await db.query(`delete from public.mails where true`) }

const A = await user('a@x'), B = await user('b@x'), D = await user('d@x'), GM = await user('gm@x'), P = await user('player@x'), GST = await anon()
for (const u of [A, B, D, GM, P, GST]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester', name = case id when $1 then '賣家阿明' when $2 then '買家小華' else name end where id = any($3)`, [A, B, [A, B, D, GST]])
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
const seed = () => setSave(A, mkSave({ gold: 2000, uid: 300, bag: bagOf([{ u: 201, k: G3, e: 7 }, { u: 202, k: G2 }, { u: 203, k: W }, { u: 204, k: 'stone', n: 30 }, { u: 205, k: G4, e: 3 }, { u: 206, k: 'jobbook', n: 2 }, { u: 207, k: 'pot_r', n: 50 }]), eq: { body: { u: 210, k: G1, e: 2 } }, wh: [{ u: 220, k: G2 }] }))

// ── 1. 開放對象與環境隔離
await seed()
let r = await call(P, 'stall_list', { p_cfg: true })
ok(r.ok && r.on === false && !r.cfg, '一般玩家在 Beta 站：沒有開放（v1.5.0 起 Beta 市集仍只給測試玩家）', r)
r = await call(P, 'stall_list', { p_cfg: true }, PROD)
ok(r.on === true && r.cfg && r.cfg.rent === 500, '一般玩家在正式站：開放（v1.5.0 正式開放）', r)
r = await call(A, 'stall_list', { p_cfg: true })
ok(r.on && r.cfg && r.cfg.rent === 500 && r.cfg.fee === 5 && r.cfg.max === 8 && r.cfg.hours === 48 && r.cfg.cur === 'dia' && Array.isArray(r.cfg.no) && !('hi_min' in r.cfg), 'Beta 測試玩家：開放，附營運參數與可擺攤範圍（不含監控門檻）', r.cfg && Object.keys(r.cfg))

// ── 2. 開張的檢查：任何一項不合格就整筆不成立
const s0 = await getSave(A)
const bad = async (items, o, why, msg) => { const x = await open(A, items, o); const s = await getSave(A); ok(!x.ok && x.reason === why && s.rev === s0.rev && s.data.gold === 2000, msg + ' → ' + why, x) }
await bad([{ u: 202, price: 100 }], { name: 'a' }, 'name', '店名太短')
await bad([{ u: 202, price: 100 }], { name: '一二三四五六七八九十一二三' }, 'name', '店名太長')
await bad([{ u: 202, price: 100 }], { name: '官方直營店' }, 'name_bad', '店名含保留字')
await bad([{ u: 202, price: 0 }], {}, 'price', '零價格')
await bad([{ u: 202, price: -5 }], {}, 'price', '負數價格')
await bad([{ u: 202, price: 10.5 }], {}, 'price', '小數價格')
await bad([{ u: 202, price: 19 }], {}, 'price', '低於最低售價 20 鑽')
await bad([{ u: 202, price: 1e9 }], {}, 'price', '超過上限的價格')
await bad([{ u: 202, price: '100' }], {}, 'price', '價格不是數字')
await bad([{ u: 210, price: 100 }], {}, 'noitem', '穿在身上的裝備')
await bad([{ u: 220, price: 100 }], {}, 'noitem', '倉庫裡的裝備')
await bad([{ u: 999, price: 100 }], {}, 'noitem', '不存在的實體編號')
await bad([{ u: 202, price: 100 }], { cur: 'gold' }, 'cur', '畫面還是金幣的舊頁面（幣別不符）')
await bad([{ u: 206, price: 100 }], {}, 'cannot', '勇者手記')
await bad([{ u: 207, price: 100 }], {}, 'cannot', '藥水')
await bad([{ u: 202, price: 100 }, { u: 202, price: 200 }], {}, 'bad', '同一件上架兩次')
await bad([], {}, 'bad', '沒有商品')
await bad(Array(9).fill(0).map((_, i) => ({ u: 201 + i, price: 100 })), {}, 'bad', '超過 8 件')
await bad([{ u: 202, price: 100 }], { x: 950, y: 590 }, 'spot', '廣場上（擋路）')
await bad([{ u: 202, price: 100 }], { x: 425, y: 1200 }, 'spot', '出征之門前')
await bad([{ u: 202, price: 100 }], { x: 1108, y: 760 }, 'spot', 'NPC 旁邊')
await bad([{ u: 202, price: 100 }], { x: 10, y: 10 }, 'spot', '地圖範圍外')
await bad([{ u: 202, price: 100 }], { rev: s0.rev - 1 }, 'stale', '存檔版本不符（重送的請求）')
await setSave(A, { ...(await getSave(A)).data, gold: 499 })
r = await open(A, [{ u: 202, price: 100 }])
ok(r.reason === 'gold' && (await getSave(A)).data.gold === 499, '金幣不夠付租金 → gold', r)
// 回收凍結中的裝備不能上架
await seed()
await db.query(`insert into public.recall_cases (title, reason, filter) values ('t', 't', '{}')`)
await db.query(`insert into public.recall_items (case_id, user_id, loc, pos, k, u, item, state) values ((select max(id) from public.recall_cases), $1, 'bag', '202', $2, 202, '{}', 'frozen')`, [A, G2])
r = await open(A, [{ u: 202, price: 100 }]); ok(r.reason === 'frozen', '回收凍結中的裝備不能上架', r)
await db.query(`delete from public.recall_items where true`)

// ── 3. 開張：扣租金、商品交給伺服器保管
await seed()
r = await open(A, [{ u: 201, price: 50000 }, { u: 202, price: 1500 }, { u: 205, price: 99 }], { name: '  阿明的  武器舖 ' })
ok(r.ok && r.stall > 0, '開張成功', r)
const SID = r.stall
let sa = await getSave(A)
ok(sa.data.gold === 1500, '扣租金 500', sa.data.gold)
ok(!has(sa.data, 201) && !has(sa.data, 202) && !has(sa.data, 205) && has(sa.data, 203) && has(sa.data, 210) && has(sa.data, 220), '上架的商品離開背包（不在背包／身上／暫存箱／倉庫），其他道具不動')
let its = (await db.query(`select * from public.stall_items where stall_id = $1 order by id`, [SID])).rows
ok(its.length === 3 && its[0].k === G3 && its[0].u === 201 && its[0].e === 7 && its[0].q === 3 && +its[0].price === 50000 && its.every((x) => x.state === 'on' && x.seller === A && x.env === 'beta'), '伺服器保管：道具代碼、原始實體編號、強化等級、品質、售價都保留', its[0])
ok((await alog(A, 'stall_on')).length === 3, '履歷：上架 3 筆（stall_on）')
r = await open(A, [{ u: 203, price: 30 }], { x: 1592, y: 1000 }); ok(r.reason === 'have', '每人只能有一個營業中的攤位', r)
// 重送「開張」：存檔版本已經前進 → stale，不會再扣一次租金或複製商品
r = await open(A, [{ u: 201, price: 50000 }], { rev: sa.rev - 1 }); ok(r.reason === 'stale' && (await getSave(A)).data.gold === 1500, '重送開張請求：stale，不重複扣款', r)
// 偽造存檔：把上架的商品放回背包再存檔 → 伺服器擋下（嚴格模式）
sa = await getSave(A)
r = await call(A, 'save_put', { p_data: { ...sa.data, bag: bagOf([{ u: 201, k: G3, e: 7 }, ...sa.data.bag.filter(Boolean)]) }, p_rev: sa.rev })
sa = await getSave(A)
ok(!has(sa.data, 201), '改存檔把上架中的商品放回背包：伺服器不採用（不會同時存在兩個地方）', r)
// 位置：別人不能擠在旁邊
await setSave(B, mkSave({ gold: 1000, dia: 100000, uid: 50, bag: bagOf([{ u: 1, k: W }, { u: 2, k: W }]) }))
r = await open(B, [{ u: 1, price: 30 }], { x: 1040, y: 920 }); ok(r.reason === 'near', '太靠近其他攤位 → near', r)

// ── 4. 進城清單與瀏覽
r = await call(B, 'stall_list')
ok(r.on && r.rows.length === 1 && r.rows[0][0] === SID && r.rows[0][4] === '阿明的 武器舖' && r.rows[0][5] === 0 && r.rows[0][7] === 3 && !r.cfg, '進城清單：只有基本資料（位置、店名、顏色、是不是自己的、到期、剩幾件）', r.rows)
ok((await call(A, 'stall_list')).rows[0][5] === 1, '攤主看到的清單標記為自己的攤位')
ok((await call(A, 'stall_list', {}, PROD)).rows.length === 0, '正式站看不到 Beta 的攤位')
r = await call(B, 'stall_view', { p_id: SID })
ok(r.ok && !r.mine && r.owner === '賣家阿明' && r.items.length === 3 && r.items[0].k === G3 && r.items[0].e === 7 && r.items[0].price === 50000 && r.items[0].st === 'on' && r.fee === 5, '點開攤位：完整商品（代碼、強化、售價）', r)
const [I1, I2, I3] = r.items.map((x) => x.id)

// ── 5. 購買
r = await buy(A, I2, 1500); ok(r.reason === 'own', '不能買自己的商品', r)
r = await buy(B, I2, 1400); ok(r.reason === 'price' && r.price === 1500, '確認畫面的價格和伺服器不同：不成交', r)
r = await buy(B, I2, 1500, { cur: 'gold' }); ok(r.reason === 'cur' && r.cur === 'dia', '買家的畫面以為是金幣：不成交', r)
r = await buy(B, I2, 1500, { cl: PROD }); ok(!r.ok && (r.reason === 'gone' || r.reason === 'staff'), '正式站買不到 Beta 攤位的商品（測試帳號在正式站本來就不能交易：staff）', r)
await setSave(B, mkSave({ gold: 99999, dia: 1499, uid: 50 }))
r = await buy(B, I2, 1500); ok(r.reason === 'dia' && (await getSave(B)).data.dia === 1499 && (await getSave(B)).data.gold === 99999, '鑽石不足（金幣再多也不能抵）：不成交、不扣款', r)
await setSave(B, mkSave({ dia: 100000, uid: 50, bag: Array(C.bag).fill(0).map((_, i) => ({ u: i + 1, k: W })) }))
r = await buy(B, I2, 1500)
ok(r.reason === 'full' && (await getSave(B)).data.dia === 100000 && (await db.query(`select state from public.stall_items where id = $1`, [I2])).rows[0].state === 'on', '背包已滿：不成交、不扣鑽石、商品仍在架上', r)
await setSave(B, mkSave({ gold: 777, dia: 100000, uid: 50, bag: bagOf([{ u: 7, k: W }]) }))
const sb0 = await getSave(B)
r = await buy(B, I1, 50000)
ok(r.ok && r.price === 50000 && r.u === 51 && r.e === 7, '購買成功', r)
let sb = await getSave(B)
const got = has(sb.data, 51)
ok(sb.data.dia === 50000 && sb.data.gold === 777 && got && got.k === G3 && got.e === 7 && sb.data.uid === 51, '買家：扣 50,000 鑽石（金幣不動）、裝備進背包（品質與強化等級不變、買家自己的新編號）', got)
its = (await db.query(`select * from public.stall_items where id = $1`, [I1])).rows
ok(its[0].state === 'sold' && its[0].buyer === B && its[0].buyer_u === 51 && +its[0].fee === 2500 && +its[0].net === 47500 && its[0].sold_at, '成交紀錄：買家、新編號、手續費 5% = 2,500、實得 47,500', its[0])
let ma = await mails(A)
ok(ma.length === 1 && ma[0].kind === 'stall' && ma[0].expires_at === null && ma[0].items.length === 1 && ma[0].items[0].k === 'dia' && ma[0].items[0].n === 47500 && ma[0].id === +its[0].mail_id, '賣家所得用信件寄出（◆ 47,500），沒有領取期限', ma[0])
ok((await getSave(A)).data.gold === 1500 && (await getSave(A)).data.dia === 0, '賣家的存檔在領信之前不變（離線也能成交）')
// 重送同一個購買請求（存檔版本已前進）
r = await buy(B, I1, 50000, { rev: sb0.rev }); ok(r.reason === 'stale', '重送購買請求：stale', r)
r = await buy(B, I1, 50000); ok(r.reason === 'sold' && (await getSave(B)).data.dia === 50000, '已售出的商品再買一次：sold，不重複扣款', r)
// 另一位買家搶同一件
await setSave(D, mkSave({ dia: 100000, uid: 10 }))
r = await buy(D, I1, 50000); ok(r.reason === 'sold' && (await getSave(D)).data.dia === 100000 && (await mails(A)).length === 1, '第二位買家搶同一件：sold，不扣款、不重複寄所得', r)
ok((await db.query(`select count(*)::int c from public.asset_log where k = $1 and ev = 'stall_buy'`, [G3])).rows[0].c === 1, '同一件商品只有一筆買入履歷（沒有被複製）')
// 履歷互相指向
const lb = await alog(B, 'stall_buy'), ls = await alog(A, 'stall_sold')
ok(lb.length === 1 && lb[0].u === 51 && lb[0].e === 7 && lb[0].ref.from === A && lb[0].ref.from_u === 201 && lb[0].ref.price === 50000 && lb[0].env === 'beta', '買家履歷 stall_buy：來源帳號＋原始編號＋售價', lb[0])
ok(ls.length === 1 && ls[0].u === 201 && ls[0].ref.to === B && ls[0].ref.to_u === 51 && ls[0].ref.net === 47500 && ls[0].ref.fee === 2500, '賣家履歷 stall_sold：買家帳號＋新編號＋手續費與實得', ls[0])
r = await call(A, 'stall_view', { p_id: SID })
ok(r.mine && r.items[0].st === 'sold' && r.items[0].net === 47500 && r.items[0].at && r.items[1].st === 'on', '攤主查看：成交狀態、實得金額與成交時間', r.items[0])
ok((await call(B, 'stall_list')).rows[0][7] === 2, '清單上的剩餘件數更新為 2')
// 高價交易 → 監控紀錄（不擋交易）
let fl = (await db.query(`select kind, sev, detail from public.asset_flags where kind like 'stall%'`)).rows
ok(fl.length === 1 && fl[0].kind === 'stall_price' && fl[0].detail.cur === 'dia', '50,000 鑽買紫裝 +7：超過高價門檻 20,000 → 記一筆註記（不擋交易）', fl)
// 買家存檔之後照常存得進去（強化等級不會被伺服器歸零）
sb = await getSave(B)
r = await call(B, 'save_put', { p_data: sb.data, p_rev: sb.rev }); sb = await getSave(B)
ok(r.ok && !r.fixed && has(sb.data, 51).e === 7, '買家之後的一般存檔：通過伺服器檢查，強化等級保留', r)
// 買來的裝備可以強化／賣給商人（是一般的資產）
r = await call(B, 'shop_sell', { p_uids: [7], p_rev: sb.rev }); ok(r.ok, '買家其他操作不受影響', r)

// ── 6. 賣家領取所得
r = await claim(A, [ma[0].id])
ok(r.ok && r.data.dia === 47500 && r.data.gold === 1500, '賣家領信：鑽石 +47,500', r.data && r.data.dia)
r = await claim(A, [ma[0].id]); ok(r.reason === 'none' && (await getSave(A)).data.dia === 47500, '所得不能重複領取', r)

// ── 7. 主動收攤：未售商品用信寄回
r = await call(A, 'stall_close', {})
ok(r.ok && r.n === 2 && r.mail, '主動收攤：2 件未售商品寄回', r)
ma = await mails(A); const back = ma[ma.length - 1]
ok(back.kind === 'stall' && back.expires_at === null && back.items.length === 2 && back.items[0].u === 202 && back.items[1].u === 205 && back.items[1].e === 3 && !('e' in back.items[0]), '返還信：帶原本的實體編號與強化等級，沒有期限', back.items)
r = await call(A, 'stall_close', {}); ok(r.reason === 'none' && (await mails(A)).length === ma.length, '重複收攤：沒有攤位，不重複寄送', r)
r = await buy(D, I2, 1500); ok(r.reason === 'closed' && (await getSave(D)).data.dia === 100000, '收攤後不能成交', r)
ok((await call(B, 'stall_list')).rows.length === 0 && (await call(B, 'stall_view', { p_id: SID })).reason === 'closed', '收攤後從清單消失、不能瀏覽')
// 背包只剩一格：放得下的先領，其餘留在信裡
sa = await getSave(A)
await setSave(A, { ...sa.data, bag: Array(C.bag).fill(0).map((_, i) => (i === 0 ? null : { u: 400 + i, k: W })), uid: 500 })
r = await claim(A, [back.id]); sa = await getSave(A)
ok(r.ok && r.need === 1 && has(sa.data, 202) && !has(sa.data, 205), '背包只剩一格：先領一件，另一件留在信裡', { need: r.need, got: r.got })
r = await claim(A, [back.id]); ok(r.reason === 'room', '背包全滿：領不了，附件不消失', r)
await setSave(A, { ...sa.data, bag: sa.data.bag.map((o, i) => (i === 5 ? null : o)) })
r = await claim(A, [back.id]); sa = await getSave(A)
const b205 = has(sa.data, 205)
ok(r.ok && b205 && b205.e === 3 && b205.k === G4, '清出空格後領回：強化等級 +3 保留、原本的編號', b205)
r = await claim(A, [back.id]); ok(r.reason === 'none', '返還的商品不能重複領取', r)
ok([201, 202, 205].map((u) => [...sa.data.bag, ...sa.data.wh].filter((o) => o && o.u === u).length).join() === '0,1,1', '賣家最後持有：售出的 0 件、領回的各 1 件（沒有複製、沒有遺失）')
ok((await alog(A, 'stall_back')).length === 2, '履歷：返還 2 筆（stall_back）')
sa = await getSave(A); r = await call(A, 'save_put', { p_data: sa.data, p_rev: sa.rev })
ok(r.ok && !r.fixed && has((await getSave(A)).data, 205).e === 3, '領回後的一般存檔：通過伺服器檢查')

// ── 8. 到期：不能成交、自動返還、不重複寄
await reset()
await setSave(A, mkSave({ gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: G3, e: 7 }, { u: 202, k: G2 }]) }))
r = await open(A, [{ u: 201, price: 800 }, { u: 202, price: 300 }]); const S2 = r.stall
ok(Math.abs(r.exp * 1000 - Date.now() - 48 * 3600e3) < 120e3, '營業時間 48 小時', r.exp)
const J = (await db.query(`select id from public.stall_items where stall_id = $1 order by id`, [S2])).rows.map((x) => +x.id)
await db.query(`update public.stalls set expires_at = now() - interval '1 minute' where id = $1`, [S2])
r = await buy(D, J[0], 800); ok(r.reason === 'closed' && (await getSave(D)).data.dia === 100000, '到期但還沒收的攤位：不能成交', r)
ok((await call(D, 'stall_view', { p_id: S2 })).reason === 'closed', '到期的攤位不能瀏覽')
r = await call(D, 'stall_list'); // 任何人進城都會順便收掉到期的攤位（攤主不必上線）
let st2 = (await db.query(`select * from public.stalls where id = $1`, [S2])).rows[0]
ma = await mails(A)
ok(r.rows.length === 0 && st2.closed_at && st2.close_why === 'expire' && ma.length === 1 && ma[0].items.length === 2 && ma[0].items[0].e === 7, '到期：別人進城時順便收攤，未售商品寄回攤主（攤主離線也會返還）', { why: st2.close_why, n: ma.length })
await call(D, 'stall_list'); await call(A, 'stall_list'); await call(GM, 'gm_scan', {})
ok((await mails(A)).length === 1, '重複掃描：返還信只寄一次')
r = await open(A, [], {}); // 到期後可以重新開張（不會卡住）
await setSave(A, { ...(await getSave(A)).data, bag: bagOf([{ u: 230, k: W }]) })
r = await open(A, [{ u: 230, price: 21 }]); ok(r.ok, '到期返還後可以重新開張（資產與攤位都不會卡住）', r)
const S3 = r.stall, K = +(await db.query(`select id from public.stall_items where stall_id = $1`, [S3])).rows[0].id

// ── 9. 全部賣完自動收攤；訪客帳號同一套規則
await setSave(GST, mkSave({ dia: 1000, uid: 5 }))
r = await buy(GST, K, 21)
st2 = (await db.query(`select * from public.stalls where id = $1`, [S3])).rows[0]
ok(r.ok && st2.closed_at && st2.close_why === 'sold' && (await getSave(GST)).data.dia === 979, '訪客帳號（測試玩家）照常購買；最後一件賣出後攤位自動收攤', { r: r.ok, why: st2.close_why })
ma = await mails(A)
ok(ma[ma.length - 1].items[0].n === 19, '售價 21：手續費 1.05 無條件進位為 2，實得 19', ma[ma.length - 1].items)
ok((await call(A, 'stall_close', {})).reason === 'none', '已自動收攤：沒有東西可以再返還')

// ── 10. 監控：異常高價、低價轉移、同一對買賣多次交易
await reset()
await setSave(A, mkSave({ gold: 9000, uid: 300, bag: bagOf([{ u: 1, k: W }, { u: 2, k: G4, e: 8 }, ...[3, 4, 5, 6, 7, 8].map((u) => ({ u, k: W }))]) }))
r = await open(A, [{ u: 1, price: 5000000 }, { u: 2, price: 20 }, ...[3, 4, 5, 6, 7, 8].map((u) => ({ u, price: 30 }))])
const Q = (await db.query(`select id from public.stall_items where stall_id = $1 order by id`, [r.stall])).rows.map((x) => +x.id)
await setSave(B, mkSave({ dia: 6000000, uid: 50 }))
r = await buy(B, Q[0], 5000000); ok(r.ok, '自由定價：白裝賣 5,000,000 照樣成交（不自動封鎖）', r)
r = await buy(B, Q[1], 20); ok(r.ok, '紅裝 +8 賣 20 鑽照樣成交', r)
for (const q of Q.slice(2, 5)) await buy(B, q, 30)
fl = (await db.query(`select kind, sev, user_id, detail from public.asset_flags where kind like 'stall%' order by kind`)).rows
ok(fl.some((f) => f.kind === 'stall_price' && f.sev === 2 && f.detail.price === 5000000 && f.detail.seller === A && f.detail.buyer === B), '異常高價交易：記一筆中風險異常（買賣雙方、商品、價格）', fl.map((f) => f.kind))
ok(fl.some((f) => f.kind === 'stall_cheap' && f.detail.price === 20 && f.detail.ref === 1000), '高階裝備遠低於參考門檻：記一筆註記')
ok(fl.some((f) => f.kind === 'stall_pair' && f.detail.n >= 5), '同一對買賣雙方 24 小時內 5 筆以上：記一筆註記')
ok(!(await db.query(`select banned from public.profiles where id = any($1)`, [[A, B]])).rows.some((x) => x.banned), '異常只記錄，不自動停權')

// ── 11. GM 追蹤
r = await call(B, 'gm_stalls', {}); ok(r._err === 403, '一般玩家不能查 GM 交易紀錄', r)
r = await call(GM, 'gm_stalls', {})
const row = r.rows.find((x) => x.id === Q[0])
ok(r.open.length === 1 && row && row.st === 'sold' && row.seller === A && row.buyer === B && row.sn === '賣家阿明' && row.bn === '買家小華' && row.price === 5000000 && row.fee === 250000 && row.net === 4750000 && row.sold && row.flag === true && row.u === 1 && row.bu, 'GM 交易紀錄：買賣雙方、商品、價格、手續費、成交時間、異常標記', row)
ok(r.sum.n === 5 && r.sum.dia === 5000110 && r.sum.dfee === 250007 && !+r.sum.gold, 'GM 摘要：7 天成交件數、金額、手續費', r.sum)
ok((await call(GM, 'gm_stalls', { p_user: D })).rows.length === 0 && (await call(GM, 'gm_stalls', { p_user: B })).rows.length === 5, 'GM 可以只看某位玩家的交易')
// 履歷串接：先給賣家那件一筆掉落紀錄，再從買家那邊查
await db.query(`insert into public.asset_log (user_id, ev, k, u, q, e, env, role, ref) values ($1, 'drop', $2, 2, 4, 0, 'beta', 'tester', '{"dg":"goblin","diff":2}')`, [A, G4])
const bu = r.rows.find((x) => x.id === Q[1]).bu
r = await call(GM, 'gm_asset_log', { p_user: B, p_u: bu })
ok(r.length >= 4 && r[r.length - 1].ev === 'stall_buy' && r[r.length - 1].hop === 0 && r.some((x) => x.ev === 'drop' && x.who === A && x.hop === 1) && r.some((x) => x.ev === 'stall_sold' && x.hop === 1), 'GM 裝備履歷：從買家一路接回賣家的上架、成交與最初掉落', r.map((x) => x.hop + ':' + x.ev))
r = await call(GM, 'gm_assets', { p_user: A })
ok(r.stall.length === 3 && r.stall[0].price === 30 && r.stall[0].cur === 'dia', 'GM 玩家資產：看得到攤位上保管中的商品', r.stall)
r = await call(GM, 'gm_assets', { p_user: B })
ok(r.items.find((x) => x.u === bu).src === 'stall_buy', 'GM 玩家資產：買來的裝備取得來源顯示為擺攤購買')
r = await call(GM, 'gm_stall_close', { p_id: (await call(GM, 'gm_stalls', {})).open[0].id, p_note: '測試' })
ok(r.ok && r.n === 3 && (await mails(A)).some((m) => m.title === '攤位商品返還' && m.items.length === 3), 'GM 強制收攤：未售商品寄回攤主', r)
// 經濟彙總
const ec = Object.fromEntries((await db.query(`select m || case when dim <> '' then '|' || dim else '' end k, sum(v)::float v from public.econ_daily where m like 'stall%' or m like 'gold_%stall%' or m like 'dia_%stall%' group by 1`)).rows.map((x) => [x.k, x.v]))
ok(ec['gold_out:stall_rent'] >= 1500 && ec['dia_out:stall_buy'] > 0 && ec['dia_fee:stall'] > 0 && ec['dia_in:stall'] === 47500 && !ec['gold_out:stall_buy'] && !ec['gold_in:stall'] && !ec['stall_fee'], '每日經濟彙總：租金、購買支出、手續費、賣家領取的所得', ec)
// 鑽石守恆：買家付出 = 賣家實得 + 手續費
const tot = (await db.query(`select sum(price)::float p, sum(fee)::float f, sum(net)::float n from public.stall_items where state = 'sold'`)).rows[0]
ok(tot.p === tot.f + tot.n, '鑽石守恆：售價 = 手續費 + 賣家實得', tot)

// ── 12. 停權、全服重啟
await db.query(`update public.profiles set banned = true where id = $1`, [D])
ok((await buy(D, Q[5], 30)).reason === 'banned', '停權帳號不能購買')
await db.query(`update public.profiles set banned = false where id = $1`, [D])
console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 失敗` : ''))
process.exit(fails ? 1 : 0)
