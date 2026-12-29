// 擺攤第二版的伺服器測試：間距與禁擺區（村道、固定設施、NPC）、客戶端預覽與伺服器一致、GM 供應攤（權限、庫存、全額回收、履歷）
//   node tools/test-stall2.mjs
// 2026-12-28（P0-13）：成交改用鑽石，供應攤的收入 100% 回收鑽石
// PGlite 只有一條連線：「同時」的請求以連續兩個請求驗證結果；真正的互斥靠交易鎖（開張：advisory lock；購買：買家存檔 → 攤位 → 商品的資料列鎖）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.108.0', PROD = 'prod.105.0'
const call = async (uid, fn, args = {}, cl = BETA) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c)
const [G2, G3] = [2, 3].map(gear)
const bagOf = (items, size = C.bag) => { const b = Array(size).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const cfg = (await db.query(`select v from public.game_config where k = 'stall'`)).rows[0].v
const sum = (d) => (d.bag || []).filter((o) => o && o.k === 'stone').reduce((a, o) => a + (o.n || 1), 0)
const gmOpen = (u, o = {}) => call(u, 'gm_stall_open', { p_name: o.name ?? '流浪商隊', p_owner: o.owner ?? '旅行商人', p_x: o.x ?? 1104, p_y: o.y ?? 872, p_tint: o.tint ?? 2, p_hours: o.hours ?? 2, p_cur: 'dia', p_items: o.items ?? [{ k: G3, e: 5, price: 3000, qty: 2 }, { k: 'stone', n: 10, price: 500, qty: 3 }] }, o.cl)
const open = async (u, items, o = {}) => { const s = await getSave(u); return call(u, 'stall_open', { p_name: o.name ?? '測試小舖', p_x: o.x, p_y: o.y, p_tint: 1, p_items: items, p_rev: s.rev, p_cur: 'dia' }, o.cl) }
const buy = async (u, item, price) => { const s = await getSave(u); return call(u, 'stall_buy', { p_item: item, p_price: price, p_rev: s.rev, p_cur: 'dia' }) }
const reset = async () => { for (const t of ['stall_sales', 'stall_items', 'stalls', 'mails']) await db.query(`delete from public.${t} where true`) }

const A = await user('a@x'), B = await user('b@x'), GM = await user('gm@x'), P = await user('p@x')
for (const u of [A, B, GM, P]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester', name = case id when $1 then '賣家阿明' when $2 then '買家小華' end where id = any($3)`, [A, B, [A, B]])
await db.query(`update public.profiles set role = 'gm', name = '管理員' where id = $1`, [GM])
await db.query(`update public.profiles set name = '路人甲' where id = $1`, [P])

// ── 1. 位置規則：伺服器與客戶端（src/game.js 的 stallSpot 用同一套 JS 規則）在整個村莊逐點一致
const spot = (await import('./stall-spot.mjs')).stallSpot
const pts = []; for (let y = 0; y <= 1357; y += 8) for (let x = 0; x <= 1810; x += 8) pts.push([x, y]) // 整個村莊（1810×1357），每 8 px 一點
const srv = (await db.query(`select t.x, t.y, public._stall_spot(t.x, t.y, $1::jsonb) as r from jsonb_to_recordset($2::jsonb) t(x int, y int)`, [JSON.stringify(cfg), JSON.stringify(pts.map(([x, y]) => ({ x, y })))])).rows
const diff = srv.filter((o) => (o.r ?? null) !== (spot(o.x, o.y, cfg) ?? null))
ok(diff.length === 0, `客戶端預覽與伺服器的可擺位置逐點一致（${srv.length} 點，可擺 ${srv.filter((o) => !o.r).length} 點）`, diff.slice(0, 5))
const why = async (x, y) => (await db.query(`select public._stall_spot($1, $2, $3::jsonb) as r`, [x, y, JSON.stringify(cfg)])).rows[0].r
ok(await why(950, 700) !== null, '噴水池與廣場：不能擺')
ok(await why(1060, 470) !== null && await why(900, 470) !== null, '勇者榜、千里魔鏡前：不能擺')
ok(await why(632, 600) !== null && await why(1108, 790) !== null && await why(792, 790) !== null, 'NPC 與他們面前的空間：不能擺')
ok(await why(700, 620) !== null, '莉娜的攤位旁：不能擺')
ok(await why(640, 980) === 'view', '樹幹與根部：不能擺 → view')
ok(await why(1060, 1180) === null, '樹冠下方的自然遮擋：可以擺（只保護樹幹）')
ok(await why(1440, 830) === 'view' && await why(1440, 860) === null, '路燈：只保護燈座，燈座旁邊可以擺')
ok(await why(170, 960) === 'view' && await why(700, 240) === 'view', '建築的門口通道：不能擺')
ok(await why(1050, 1080) === null && await why(1440, 1110) === null && await why(810, 1205) === null, '拿掉的裝飾房屋原址：可以擺')
ok(await why(950, 840) !== null, '出生點正下方：攤位的布棚不能蓋住剛進村的玩家')
ok(await why(1250, 700) === 'view' && await why(1300, 660) === 'view', '小瑪莉轉輪亭與它前面的空間：不能擺')
ok(await why(1240, 580) === 'road' && await why(1300, 780) === 'road' && await why(1600, 830) === 'road' && await why(450, 1000) === 'road', '村道上（從地面圖算出的石板路）→ road')
ok(await why(425, 1200) !== null && await why(950, 760) !== null, '出征之門與出生點：不能擺')
ok(await why(1104, 872) === null && await why(1592, 1000) === null && await why(216, 1128) === null, '空草地：可以擺')

// ── 2. 間距：左右 gx、上下 gy（矩形，腳底到腳底）。保留空間只限制攤位，不擋玩家走路
await setSave(A, mkSave({ gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: G2 }]) }))
await setSave(B, mkSave({ gold: 5000, uid: 400, bag: bagOf([{ u: 301, k: G2 }]) }))
// 找兩組「位置規則都合法、但距離小於間距」的點（左右一組、上下一組）
const pair = (dx, dy) => { for (let y = 0; y < 1440; y += 8) for (let x = 0; x < 1920; x += 8) { if (spot(x, y, cfg)) continue; for (let d = 8; d < (dx ? cfg.gx : cfg.gy); d += 8) if (!spot(x + (dx ? d : 0), y + (dy ? d : 0), cfg)) return [x, y, d] } }
const [hx, hy, hd] = pair(1, 0), [vx, vy, vd] = pair(0, 1)
let r = await open(A, [{ u: 201, price: 100 }], { x: hx, y: hy })
ok(r.ok, '第一個攤位開張', r)
r = await open(B, [{ u: 301, price: 100 }], { x: hx + hd, y: hy })
ok(r.reason === 'near', `左右距離 ${hd} < ${cfg.gx} → near`, r)
r = await gmOpen(GM, { x: hx + hd, y: hy })
ok(r.reason === 'near', 'GM 供應攤也遵守同樣的間距（沒有專屬位置）', r)
await reset()
await setSave(A, mkSave({ gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: G2 }]) }))
await setSave(B, mkSave({ gold: 5000, uid: 400, bag: bagOf([{ u: 301, k: G2 }]) }))
r = await open(A, [{ u: 201, price: 100 }], { x: vx, y: vy })
ok(r.ok, '另一個位置開張', r)
r = await open(B, [{ u: 301, price: 100 }], { x: vx, y: vy + vd })
ok(r.reason === 'near', `上下距離 ${vd} < ${cfg.gy} → near`, r)
// 同一塊空地「同時」開張：開張要先拿同一把交易鎖再檢查間距，第二個一定看得到第一個
await setSave(B, mkSave({ gold: 5000, uid: 400, bag: bagOf([{ u: 301, k: G2 }]) }))
const [s1, s2] = await Promise.all([open(B, [{ u: 301, price: 100 }], { x: 1104, y: 872 }), gmOpen(GM, { x: 1104 + 40, y: 872 })])
ok(!!s1.ok !== !!s2.ok, '同時在相鄰位置開張：只有一個成功', [s1, s2])
await reset()

// ── 3. GM 供應攤：權限
r = await gmOpen(A)
ok(r._err && /gm only/.test(JSON.stringify(r)), '測試玩家不能建立 GM 供應攤', r)
r = await gmOpen(P)
ok(r._err, '一般玩家不能建立 GM 供應攤', r)
r = await call(A, 'gm_stalls', {})
ok(r._err, '一般玩家不能看 GM 擺攤追蹤', r)
r = await gmOpen(GM, { cl: PROD, owner: '賣家阿明' })
ok(r.reason === 'owner', '正式站：GM 可以開供應攤（v1.5.0；通過開放檢查，這裡因冒用玩家名稱被擋）', r)
r = await gmOpen(GM, { owner: '賣家阿明' })
ok(r.reason === 'owner', '攤主名稱不能冒用玩家的角色名稱', r)
r = await gmOpen(GM, { owner: '路人甲' })
ok(r.reason === 'owner', '一般玩家的名稱也不能用', r)
r = await gmOpen(GM, { name: '官方直營店' })
ok(r.reason === 'name_bad', '店名含保留字', r)
r = await gmOpen(GM, { items: [{ k: 'gold', price: 30, qty: 1 }] })
ok(r.reason === 'item', '不能賣金幣', r)
r = await gmOpen(GM, { items: [{ k: 'dia', price: 30, qty: 1 }] })
ok(r.reason === 'item', '不能賣鑽石', r)
r = await gmOpen(GM, { items: [{ k: 'nope', price: 30, qty: 1 }] })
ok(r.reason === 'item', '不存在的道具', r)
r = await gmOpen(GM, { items: [{ k: G3, e: 16, price: 30, qty: 1 }] })
ok(r.reason === 'bad', '強化等級超過 +15', r)
r = await gmOpen(GM, { items: [{ k: 'stone', n: C.stack.stone + 1, price: 30, qty: 1 }] })
ok(r.reason === 'bad', '一次的數量超過一格的堆疊上限', r)
r = await gmOpen(GM, { items: [{ k: G3, price: 0, qty: 1 }] })
ok(r.reason === 'price', '零價格', r)
r = await gmOpen(GM, { items: [{ k: G3, price: 30, qty: 0 }] })
ok(r.reason === 'bad', '庫存 0', r)
r = await gmOpen(GM, { hours: 0 })
ok(r.reason === 'hours', '營業時數 0', r)
r = await gmOpen(GM, { x: 950, y: 700 })
ok(r.reason === 'spot', '位置也要合法（和玩家同一套規則）', r)
const gmSave0 = await getSave(GM)
r = await gmOpen(GM)
ok(r.ok, 'GM 建立供應攤', r)
const GSID = r.stall
const gs1 = await getSave(GM)
ok(gs1.rev === gmSave0.rev && JSON.stringify(gs1.data) === JSON.stringify(gmSave0.data), '庫存不經過 GM 的背包（GM 存檔沒有任何變化）')
let st = (await db.query(`select * from public.stalls where id = $1`, [GSID])).rows[0]
ok(st.kind === 'gm' && +st.rent === 0 && st.owner === '旅行商人' && st.env === 'beta', '供應攤：kind = gm、不收租、攤主顯示名稱、Beta', st)
r = await gmOpen(GM, { x: 1592, y: 1000 })
ok(r.ok, 'GM 可以同時開多個供應攤（不佔玩家的「每人一個」）', r)
const GSID2 = r.stall
let au = (await db.query(`select action, detail from public.audit_log where action = 'gm_stall_open' and (detail ->> 'stall')::bigint in ($1, $2) order by id`, [GSID, GSID2])).rows
ok(au.length === 2 && au[0].detail.items.length === 2, '稽核紀錄：建立供應攤與內容', au)

// ── 4. 玩家看到的供應攤和一般攤位一樣
r = await call(B, 'stall_list', {})
let row = (r.rows || []).find((x) => x[0] === GSID)
ok(row && !row.includes('gm') && !JSON.stringify(r).includes('管理員'), '進城清單：沒有 GM 標記、看不到 GM 是誰', r.rows)
r = await call(B, 'stall_view', { p_id: GSID })
ok(r.ok && r.owner === '旅行商人' && r.items.length === 2 && r.items[1].n === 10 && r.items[1].qty === 3 && !JSON.stringify(r).includes('管理員'), '攤位內容：攤主名稱、每次的數量與庫存', r)
const [IG, IS] = r.items.map((x) => x.id)

// ── 5. 購買：全額回收、不寄信、庫存遞減、不超賣
await setSave(B, mkSave({ gold: 300, dia: 20000, uid: 400, bag: bagOf([{ u: 301, k: 'stone', n: C.stack.stone - 4 }]) }))
const g0 = (await db.query(`select coalesce(sum((data ->> 'dia')::numeric), 0) g from public.saves`)).rows[0].g
r = await buy(B, IG, 2999)
ok(r.reason === 'price', '價格和畫面上不同 → 不成交', r)
r = await buy(B, IG, 3000)
ok(r.ok && r.k === G3 && r.e === 5 && r.left === 1 && r.u === 401, '買到 +5 裝備（新的實體編號），剩 1 件', r)
let sb = await getSave(B)
ok(sb.data.dia === 17000 && sb.data.gold === 300 && sb.data.bag.some((o) => o && o.u === 401 && o.k === G3 && o.e === 5), '買家：扣 3000、裝備進背包')
r = await buy(B, IS, 500)
ok(r.ok && r.n === 10 && r.left === 2, '買到 10 個強化石，剩 2 份', r)
sb = await getSave(B)
ok(sum(sb.data) === C.stack.stone - 4 + 10 && sb.data.dia === 16500, '強化石疊進背包（先補滿舊的那格）', sum(sb.data))
const g1 = (await db.query(`select coalesce(sum((data ->> 'dia')::numeric), 0) g from public.saves`)).rows[0].g
ok(+g0 - +g1 === 3500, '全服鑽石總量少了 3500（100% 由系統回收，沒有人收到）', [g0, g1])
ok((await getSave(GM)).rev === gs1.rev, 'GM 的存檔沒有收到任何鑽石')
ok((await db.query(`select count(*)::int c from public.mails`)).rows[0].c === 0, '沒有所得信')
let sales = (await db.query(`select * from public.stall_sales order by id`)).rows
ok(sales.length === 2 && +sales[0].price === 3000 && sales[0].buyer === B && sales[0].buyer_u === 401 && sales[1].n === 10, '成交紀錄（stall_sales）：每一筆的買家、新實體編號、數量、價格', sales)
let al = (await db.query(`select ev, k, u, ref from public.asset_log where user_id = $1 and ev = 'stall_buy' order by id`, [B])).rows
ok(al.length === 2 && al[0].ref.gm === true && al[0].ref.sale === sales[0].id, '買家的資產履歷：stall_buy（標記 gm、對應成交編號）', al)
let ec = (await db.query(`select * from public.econ_daily where true`)).rows
ok(JSON.stringify(ec).includes('dia_out:gm_stall') && !JSON.stringify(ec).includes('gold_out:gm_stall'), '經濟統計：dia_out:gm_stall（鑽石回收，不混進金幣）', ec.slice(0, 2))
r = await buy(B, IG, 3000)
ok(r.ok && r.left === 0, '買到最後一件', r)
r = await buy(B, IG, 3000)
ok(!r.ok && r.reason === 'sold', '庫存 0：不能再買（不超賣）', r)
sb = await getSave(B)
ok(sb.data.dia === 13500, '賣完後再買：沒有扣款')
r = await call(B, 'stall_view', { p_id: GSID })
ok(r.ok && r.items.length === 1 && r.items[0].id === IS, '賣完的品項不再顯示', r)
// 背包放不下：不成交、不扣款
const fullBag = Array(C.bag).fill(0).map((_, i) => ({ u: 500 + i, k: G2 }))
await setSave(B, { ...sb.data, bag: fullBag })
const sbf = await getSave(B)
r = await buy(B, IS, 500)
ok(!r.ok && r.reason === 'full', '背包滿了：不成交', r)
ok((await getSave(B)).data.dia === sbf.data.dia && (await db.query(`select qty from public.stall_items where id = $1`, [IS])).rows[0].qty === 2, '沒有扣款、庫存不變')

// ── 6. 收攤與到期：剩下的庫存作廢，不轉給任何人
r = await call(GM, 'gm_stall_close', { p_id: GSID, p_note: '測試' })
ok(r.ok, 'GM 收掉供應攤', r)
st = (await db.query(`select * from public.stalls where id = $1`, [GSID])).rows[0]
let its = (await db.query(`select * from public.stall_items where stall_id = $1 order by id`, [GSID])).rows
ok(st.closed_at && its.find((x) => x.id === IS).state === 'back' && (await db.query(`select count(*)::int c from public.mails`)).rows[0].c === 0, '沒賣完的庫存作廢（不寄信、不進 GM 的資產）', its)
ok((await getSave(GM)).rev === gs1.rev, 'GM 的存檔仍然沒有變化')
r = await buy(B, IS, 500)
ok(!r.ok, '收攤後不能再買', r)
await db.query(`update public.stalls set expires_at = now() - interval '1 minute' where id = $1`, [GSID2])
await call(B, 'stall_list', {})
st = (await db.query(`select * from public.stalls where id = $1`, [GSID2])).rows[0]
ok(st.closed_at && st.close_why === 'expire' && (await db.query(`select count(*)::int c from public.mails`)).rows[0].c === 0, '到期：自動收攤，庫存作廢、不寄信', st)
au = (await db.query(`select action from public.audit_log where action like 'gm_stall%' and (detail ->> 'stall')::bigint in ($1, $2) order by id`, [GSID, GSID2])).rows.map((x) => x.action)
ok(au.filter((a) => a === 'gm_stall_buy').length === 3, '稽核紀錄：每一筆 GM 供應攤成交', au)

// ── 7. GM 擺攤追蹤
r = await call(GM, 'gm_stalls', {})
ok(r.sales && r.sales.length === 3 && r.sum.gm_n === 3 && +r.sum.gm_dia === 6500 && !+r.sum.gm_gold && r.rows.some((x) => x.kind === 'gm' && x.qty !== null), 'GM 追蹤：供應攤成交明細與 7 天回收金額（和玩家成交分開）', r.sum)
ok(!('box' in r.cfg) && !('rg' in r.cfg), 'GM 追蹤：不傳送位置規則的大資料', Object.keys(r.cfg))

// ── 8. 一般攤位不受影響（每人一個、可以和 GM 攤並存）
await setSave(A, mkSave({ gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: G2 }]) }))
r = await open(A, [{ u: 201, price: 100 }], { x: 1104, y: 872 })
ok(r.ok, '一般攤位照常開張（GM 攤收掉後位置可以用）', r)
r = await gmOpen(GM, { x: 216, y: 1128 })
ok(r.ok, 'GM 攤與一般攤位並存', r)
r = await call(A, 'stall_list', {})
ok(r.rows.filter((x) => x[5] === 1).length === 1, '攤主自己的攤位標記不受 GM 攤影響', r.rows)
r = await call(A, 'stall_close', {})
ok(r.ok, '玩家收攤只收自己的一般攤位', r)
ok((await db.query(`select count(*)::int c from public.stalls where kind = 'gm' and closed_at is null`)).rows[0].c === 1, 'GM 攤仍在營業')

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
process.exit(fails ? 1 : 0)
