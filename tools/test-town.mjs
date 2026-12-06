// 倉庫與裝備商店（v1.0.3）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-town.mjs
// 驗證：開放對象（town.on）、存入／取出（含堆疊合併、容量、背包滿）、道具總數守恆（不會複製也不會消失）、
//       重送同一個請求不會重複執行、save_put 動不到倉庫、強化等級跟著裝備走、買賣價格與金幣異動、不能買非賣品、不能賣穿在身上或倉庫裡的東西。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const bagOf = (items) => { const b = items.slice(); while (b.length < C.bag) b.push(null); return b }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const setTown = (on) => db.query(`update public.game_config set v = jsonb_set(v, '{town}', $1::jsonb) where k = 'loot'`, [JSON.stringify(on == null ? {} : { on })])
// 帳號擁有的每種道具總數（背包＋身上＋暫存箱＋倉庫）
const census = (d) => { const m = {}; for (const o of [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])]) if (o && o.k) m[o.k] = (m[o.k] || 0) + (o.n || 1); return JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]])) }
const uids = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter(Boolean).map((o) => o.u)

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const T = await user('tester@example.com'), P = await user('player@example.com')
for (const u of [T, P]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])

// ── 設定
ok(C.town && C.town.on === 'all', 'v1.0.3 已公開：town.on = all（所有玩家）')
ok(C.wh === 96, '倉庫 96 格')
{
    const buy = C.shop.buy, ks = Object.keys(buy)
    ok(ks.length === 20 && ks.every((k) => L.GEAR[k] && L.GEAR[k].q === 0), '商店只賣白色基礎裝備（20 件）', ks)
    ok(['knight', 'mage', 'archer', 'swordsman'].every((c) => ks.filter((k) => L.GEAR[k].cls === c).length === 2), '四個職業各有兩把武器')
    ok(ks.every((k) => buy[k] > C.shop.sell[k]), '買價高於收購價（買進再賣出一定虧）', ks.map((k) => [k, buy[k], C.shop.sell[k]]))
    ok(Object.keys(L.GEAR).filter((k) => L.GEAR[k].q > 0).every((k) => !(k in buy)), '綠色以上的裝備都不在商店裡')
    ok(Object.keys(L.GEAR).every((k) => C.items[k].sell === C.shop.sell[k]), '已公開：背包滿自動賣出與存檔檢查也用班洛的收購價')
    const sp = C.shop.sell, want = { w_sword1: 50, w_belt1: 50, w_sword2: 200, w_belt2: 200, g_sword1: 1200, g_sword2: 3200, c_staff3: 8800, g_head4: 22000, g_ring5: 100000 }
    ok(Object.entries(want).every(([k, v]) => sp[k] === v) && Object.keys(L.GEAR).every((k) => sp[k] > 0), '班洛收購價：白 50、皮製白 200、綠 1200、藍 3200、紫 8800、紅 22000、金 100000', want)
}

// ── 開放對象（先切回 tester 模式測隔離，最後再測公開）
await setTown('tester')
{
    await setSave(P, mkSave({ gold: 5000, uid: 1, bag: bagOf([{ u: 1, k: 'g_sword1' }]) })); const rev = (await getSave(P)).rev
    let r = await call(P, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'off', 'tester 模式：一般玩家不能用倉庫', r)
    r = await call(P, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }); ok(r.ok === false && r.reason === 'off', 'tester 模式：一般玩家不能買', r)
    r = await call(P, 'shop_sell', { p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'off', 'tester 模式：一般玩家不能走商店賣', r)
    const s = await getSave(P); ok(s.rev === rev && s.data.gold === 5000 && s.data.bag[0].k === 'g_sword1', '被拒絕時存檔完全沒變')
    r = await rpc(null, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: 1 }); ok(r.status !== 200, '沒登入不能呼叫', r)
    await setTown(null); r = await call(T, 'shop_buy', { p_k: 'w_sword1', p_rev: (await getSave(T)).rev }); ok(r.ok === false && r.reason === 'off', '沒有 town 設定 = 全部不開放', r)
    await setTown('tester')
}

// ── 倉庫：存入／取出
{
    const items = [{ u: 1, k: 'g_sword1', e: 4 }, { u: 2, k: 'w_head1' }, { u: 3, k: 'stone', n: 60 }, { u: 4, k: 'stone', n: 70 }, { u: 5, k: 'purse', n: 3 }, { u: 6, k: 'c_ring2' }]
    await setSave(T, mkSave({ gold: 1000, uid: 9, bag: bagOf(items), eq: { weapon: { u: 7, k: 'w_sword2', e: 2 } } }))
    let s = await getSave(T), rev = s.rev; const c0 = census(s.data)
    let r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev })
    ok(r.ok && r.moved === 1 && r.data.wh.length === 1 && r.data.wh[0].u === 1 && r.data.wh[0].e === 4 && r.data.bag[0] === null, '存入一件 +4 裝備：倉庫多一件、背包那格清空、強化等級保留', r)
    ok(census(r.data) === c0, '道具總數不變')
    let r2 = await call(T, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }); ok(r2.ok === false && r2.reason === 'stale', '重送同一個請求 → stale', r2)
    s = await getSave(T); ok(s.data.wh.length === 1 && census(s.data) === c0, '重送後倉庫沒有多一件'); rev = s.rev
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '已經不在背包的東西不能再存一次', r)
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [7], p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '穿在身上的裝備不能直接存（要先卸下）', r)
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [3, 4, 5], p_rev: rev })
    const st = r.ok ? r.data.wh.filter((o) => o.k === 'stone').map((o) => o.n) : []
    ok(r.ok && r.moved === 3 && JSON.stringify(st) === '[99,31]' && r.data.wh.find((o) => o.k === 'purse').n === 3, '一次存三疊：強化石 60＋70 在倉庫合併成 99＋31', r && r.data && r.data.wh)
    ok(census(r.data) === c0 && new Set(uids(r.data)).size === uids(r.data).length, '道具總數不變、實體編號沒有重複'); rev = r.rev
    // save_put 動不到倉庫
    const hack = JSON.parse(JSON.stringify(r.data)); hack.wh = [...hack.wh, { u: 50, k: 'c_sword4' }, { u: 51, k: 'stone', n: 99 }]; hack.gold = 1000
    r = await call(T, 'save_put', { p_data: hack, p_rev: rev }); s = await getSave(T)
    ok(r.ok && s.data.wh.length === 4 && !s.data.wh.some((o) => o.k === 'c_sword4') && census(s.data) === c0, '用戶端在存檔的倉庫塞東西 → 伺服器不採用', s.data.wh); rev = s.rev
    const wipe = JSON.parse(JSON.stringify(s.data)); delete wipe.wh
    r = await call(T, 'save_put', { p_data: wipe, p_rev: rev }); s = await getSave(T)
    ok(r.ok && s.data.wh.length === 4 && census(s.data) === c0, '舊版用戶端送來沒有倉庫欄位的存檔 → 倉庫原封不動'); rev = s.rev
    const dup = JSON.parse(JSON.stringify(s.data)); dup.bag[0] = { u: 1, k: 'g_sword1', e: 4 } // 把倉庫裡的那把「複製」回背包
    r = await call(T, 'save_put', { p_data: dup, p_rev: rev }); s = await getSave(T)
    ok(r.ok && r.fixed && s.data.bag[0] === null && census(s.data) === c0, '把倉庫裡的裝備複製一份到背包 → 被存檔檢查拿掉', r); rev = s.rev
    // 取出
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [1], p_rev: rev })
    ok(r.ok && r.data.bag[0] && r.data.bag[0].u === 1 && r.data.bag[0].e === 4 && r.data.wh.length === 3 && census(r.data) === c0, '取出 +4 裝備：回到背包第一個空格，強化等級還在', r); rev = r.rev
    r2 = await call(T, 'save_put', { p_data: r.data, p_rev: rev }); s = await getSave(T)
    ok(r2.ok && !r2.fixed && s.data.bag[0].e === 4, '取出後照常存檔，強化等級不會被清掉', r2); rev = s.rev
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '已經取出的不能再取一次', r)
    r = await call(T, 'wh_move', { p_dir: 'sideways', p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'bad', '方向不對', r)
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [], p_rev: rev }); ok(r.ok === false && r.reason === 'bad', '沒有指定道具', r)
    // 取出堆疊：背包沒有同種堆疊 → 佔一格；部分合併
    const whStone = s.data.wh.filter((o) => o.k === 'stone')
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [whStone[1].u], p_rev: rev }); ok(r.ok && r.data.bag.some((o) => o && o.k === 'stone' && o.n === 31) && census(r.data) === c0, '取出 31 顆強化石', r); rev = r.rev
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [whStone[0].u], p_rev: rev })
    ok(r.ok && JSON.stringify(r.data.bag.filter((o) => o && o.k === 'stone').map((o) => o.n).sort()) === '[31,99]' && !r.data.wh.some((o) => o.k === 'stone') && census(r.data) === c0, '再取出 99 顆：先補滿背包那一疊，剩下的另佔一格', r && r.data && r.data.bag.filter(Boolean)); rev = r.rev
}

// ── 容量：倉庫滿、背包滿
{
    const wh = []; for (let i = 0; i < C.wh - 1; i++) wh.push({ u: 100 + i, k: 'w_belt1' })
    wh.push({ u: 99, k: 'stone', n: 90 })
    await setSave(T, mkSave({ uid: 500, wh, bag: bagOf([{ u: 1, k: 'g_head1' }, { u: 2, k: 'stone', n: 30 }, { u: 3, k: 'jobbook', n: 2 }]) }))
    let s = await getSave(T), rev = s.rev; const c0 = census(s.data)
    let r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }); ok(r.ok === false && r.reason === 'full', '倉庫滿了：裝備存不進去', r)
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [3], p_rev: rev }); ok(r.ok === false && r.reason === 'full', '倉庫滿了：新的一種堆疊也存不進去', r)
    s = await getSave(T); ok(s.rev === rev && census(s.data) === c0, '存不進去時存檔沒變')
    r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [2, 1], p_rev: rev })
    ok(r.ok && r.moved === 1 && r.full === true && r.data.wh.length === C.wh && r.data.wh[C.wh - 1].n === 99 && r.data.bag[1].n === 21 && r.data.bag[0].k === 'g_head1' && census(r.data) === c0, '倉庫滿了但有同種堆疊：補滿到 99，剩下 21 顆留在背包', r && r.data && [r.moved, r.full, r.data.bag.filter(Boolean)]); rev = r.rev
    // 背包滿
    const full = bagOf([]).map((_, i) => ({ u: 1000 + i, k: 'w_foot1' }))
    await setSave(T, mkSave({ uid: 2000, wh: [{ u: 1, k: 'g_ring1' }, { u: 2, k: 'stone', n: 5 }], bag: full })); s = await getSave(T); rev = s.rev
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [1, 2], p_rev: rev }); ok(r.ok === false && r.reason === 'full', '背包滿了：取不出來，東西留在倉庫', r)
    s = await getSave(T); ok(s.data.wh.length === 2 && s.rev === rev, '取不出來時倉庫沒變')
    r = await call(T, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }); ok(r.ok === false && (r.reason === 'gold' || r.reason === 'full'), '背包滿了／沒錢不能買', r)
}

// ── 商店：買
{
    await setSave(T, mkSave({ gold: 700, uid: 10, bag: bagOf([{ u: 1, k: 'g_head1' }]) })); let s = await getSave(T), rev = s.rev
    let r = await call(T, 'shop_buy', { p_k: 'w_sword1', p_rev: rev })
    ok(r.ok && r.price === 150 && r.u === 11 && r.data.gold === 550 && r.data.uid === 11 && r.data.bag[1] && r.data.bag[1].k === 'w_sword1' && r.data.bag[1].u === 11 && !('e' in r.data.bag[1]), '買木劍：扣 150、放進背包空格、沒有強化', r)
    let r2 = await call(T, 'shop_buy', { p_k: 'w_sword1', p_rev: rev }); ok(r2.ok === false && r2.reason === 'stale', '重送同一個購買請求 → stale，不會重複扣款', r2)
    s = await getSave(T); ok(s.data.gold === 550 && s.data.bag.filter(Boolean).length === 2, '重送後金幣與背包都沒變'); rev = s.rev
    r = await call(T, 'shop_buy', { p_k: 'w_bow2', p_rev: rev }); ok(r.ok === false && r.reason === 'gold', '金幣不足（550 < 600）', r)
    for (const k of ['g_sword1', 'c_sword4', 'stone', 'purse2', 'jobbook', 't_blade', 'nope', '', null]) { r = await call(T, 'shop_buy', { p_k: k, p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '非賣品不能買：' + k, r) }
    s = await getSave(T); ok(s.rev === rev && s.data.gold === 550, '買不到時不扣款')
    r = await call(T, 'shop_buy', { p_k: 'w_body2', p_rev: rev }); ok(r.ok && r.price === 480 && r.data.gold === 70, '買皮甲 480', r); rev = r.rev
    r2 = await call(T, 'save_put', { p_data: r.data, p_rev: rev }); ok(r2.ok && !r2.fixed, '買完照常存檔，不會被存檔檢查修正', r2)
}

// ── 商店：賣
{
    const items = [{ u: 1, k: 'w_sword1' }, { u: 2, k: 'g_sword1', e: 3 }, { u: 3, k: 'c_staff3' }, { u: 4, k: 'g_head4' }, { u: 5, k: 'stone', n: 10 }, { u: 6, k: 'purse', n: 2 }, { u: 7, k: 't_blade' }]
    await setSave(T, mkSave({ gold: 100, uid: 20, bag: bagOf(items), eq: { ring1: { u: 8, k: 'g_ring3' } }, wh: [{ u: 9, k: 'c_sword4' }], box: [{ u: 10, k: 'g_belt1' }] }))
    let s = await getSave(T), rev = s.rev
    const logs0 = (await db.query(`select count(*)::int n from public.audit_log where action = 'shop_sell'`)).rows[0].n
    let r = await call(T, 'shop_sell', { p_uids: [1], p_rev: rev }); ok(r.ok && r.n === 1 && r.gold === 50 && r.data.gold === 150 && r.data.bag[0] === null, '賣木劍：+50', r); rev = r.rev
    let r2 = await call(T, 'shop_sell', { p_uids: [1], p_rev: rev - 1 }); ok(r2.ok === false && r2.reason === 'stale', '重送同一個賣出請求 → stale', r2)
    r2 = await call(T, 'shop_sell', { p_uids: [1], p_rev: rev }); ok(r2.ok === false && r2.reason === 'noitem', '同一件不能賣第二次', r2)
    r = await call(T, 'shop_sell', { p_uids: [5, 6, 7, 8, 9, 10, 999], p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '強化石、金幣袋、試煉裝備、身上的、倉庫裡的、暫存箱裡的都不能賣', r)
    s = await getSave(T); ok(s.rev === rev && s.data.gold === 150, '賣不掉時金幣沒變')
    r = await call(T, 'shop_sell', { p_uids: [2, 3, 4, 5, 2], p_rev: rev })
    ok(r.ok && r.n === 3 && r.gold === 1200 + 8800 + 22000 && r.data.gold === 32150 && r.data.bag.filter(Boolean).length === 3, '一次賣綠＋紫＋紅（同一件列兩次只算一次、強化石跳過）：+32,000', r); rev = r.rev
    const lg = (await db.query(`select detail from public.audit_log where action = 'shop_sell' order by id desc`)).rows
    ok(lg.length === logs0 + 1 && lg[0].detail.items.length === 3 && lg[0].detail.gold === 32000, '強化過與紫色以上的賣出有營運紀錄（白裝沒有）', lg[0])
    ok(r.data.eq.ring1.k === 'g_ring3' && r.data.wh[0].k === 'c_sword4' && r.data.box[0].k === 'g_belt1', '身上、倉庫、暫存箱的東西都還在')
    r2 = await call(T, 'save_put', { p_data: r.data, p_rev: rev }); ok(r2.ok && !r2.fixed, '賣完照常存檔', r2)
}

// ── 金裝封鎖（_qlock）也會處理倉庫裡的
{
    await setSave(T, mkSave({ gold: 10, uid: 5, wh: [{ u: 1, k: 'g_ring5' }, { u: 2, k: 'g_ring1' }], bag: bagOf([{ u: 3, k: 'c_ring5' }]) }))
    const r = (await db.query(`select public._qlock() as n`)).rows[0], s = await getSave(T)
    ok(r.n === 1 && s.data.gold === 10 + C.items.g_ring5.sell + C.items.c_ring5.sell && s.data.wh.length === 1 && s.data.wh[0].k === 'g_ring1' && s.data.bag[0] === null, `倉庫與背包裡的金裝各換成賣價（${C.items.g_ring5.sell} 金幣）`, s.data)
}

// ── 公開（town.on = all）：一般玩家可以用；新帳號的第一份存檔不能自帶倉庫
{
    await setTown('all')
    await setSave(P, mkSave({ gold: 300, uid: 1, bag: bagOf([{ u: 1, k: 'g_sword1' }]) })); let rev = (await getSave(P)).rev
    let r = await call(P, 'wh_move', { p_dir: 'in', p_uids: [1], p_rev: rev }); ok(r.ok && r.data.wh.length === 1, '公開後：一般玩家可以用倉庫', r); rev = r.rev
    r = await call(P, 'shop_buy', { p_k: 'w_staff1', p_rev: rev }); ok(r.ok && r.data.gold === 150, '公開後：一般玩家可以買', r); rev = r.rev
    r = await call(P, 'shop_sell', { p_uids: [r.u], p_rev: rev }); ok(r.ok && r.data.gold === 200, '公開後：一般玩家可以賣（+50）', r)
    const N = await user('new@example.com'); await call(N, 'account_bootstrap', {})
    r = await call(N, 'save_put', { p_data: mkSave({ gold: 99999, wh: [{ u: 1, k: 'c_sword4' }] }), p_rev: 0 }); const s = await getSave(N)
    ok(r.ok && !s.data.wh && s.data.gold === 0, '新帳號的第一份存檔：不收倉庫內容', s.data)
    await setTown('tester')
}

console.log(`\n${n - fails} / ${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
