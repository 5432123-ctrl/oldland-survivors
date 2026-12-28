// v1.24.1 伺服器測試（PGlite）：裝備鎖、魂魄批量合成、新的晉升率與保底。node tools/test-gearsoul.mjs
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, TF = C.tf
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.346.1', PROD = 'prod.345.1'
const call = async (u, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = (u, d) => db.query(`update public.saves set data = data || $2::jsonb, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)])
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const mk = async (e, role = 'player') => { const u = await user(e); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, e.split('@')[0]]); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, cls: 'knight', bag: bagOf([]), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' }, p_rev: 0 }); return u }
const QF = (q) => Object.keys(TF.forms).filter((f) => TF.forms[f].q === q)
let KN = 0; const key = () => 'gs-' + String(++KN).padStart(8, '0')
const cfg = (k, path, v) => db.query(`update public.game_config set v = jsonb_set(v, $2, $3::jsonb) where k = $1`, [k, path, JSON.stringify(v)])
const up = (a) => cfg('tf', '{fz,beta,up}', a)
const setBank = async (u, o, env = 'beta') => { await db.query(`delete from public.soul_bank where user_id = $1 and env = $2`, [u, env]); for (const f in o) await db.query(`insert into public.soul_bank (user_id, form, n, env) values ($1, $2, $3, $4)`, [u, f, o[f], env]) }
const bank = async (u, env = 'beta') => Object.fromEntries((await db.query(`select form, n from public.soul_bank where user_id = $1 and env = $2 and n > 0`, [u, env])).rows.map((x) => [x.form, x.n]))
const setTw = (u, g) => db.query(`insert into public.soul_tdia as t (user_id, n, g) values ($1, 0, $2) on conflict (user_id) do update set g = $2`, [u, g])
const tg = async (u) => (await db.query(`select g::float8 g from public.soul_tdia where user_id = $1`, [u])).rows[0].g
const pity = async (u, env = 'beta') => Object.fromEntries((await db.query(`select k, n from public.soul_pity where user_id = $1 and env = $2`, [u, env])).rows.map((x) => [x.k, x.n]))
const setPity = (u, k, v, env = 'beta') => db.query(`insert into public.soul_pity (user_id, env, k, n) values ($1, $2, $3, $4) on conflict (user_id, env, k) do update set n = $4`, [u, env, k, v])
const own = async (u, env = 'beta') => { for (const f in TF.forms) await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, $3) on conflict do nothing`, [u, f, env]) }
const fuse = async (u, souls, ch = BETA, k = key()) => call(u, 'soul_fuse', { p_souls: souls, p_rev: (await sv(u)).rev, p_key: k }, ch)
const lock = async (u, id, on, ch = BETA, rev) => call(u, 'gear_lock', { p_uid: id, p_on: on, p_rev: rev == null ? (await sv(u)).rev : rev }, ch)
const find = (d, u) => [...d.bag, ...Object.values(d.eq || {}), ...(d.wh || []), ...(d.box || [])].find((o) => o && o.u === u)

console.log('── 裝備鎖')
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 和正式服相同：嚴格模式、祝福強化與擺攤開放
await db.query(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}' where k = 'bless'`)
await db.query(`update public.game_config set v = v || '{"on":"all","env":["prod","beta"]}' where k = 'stall'`)
const P = await mk('pp@x'), P2 = await mk('p2@x')
const G2 = Object.keys(C.items).filter((k) => C.items[k].q === 2 && C.items[k].sell > 0 && !C.items[k].c)
const [ga, gb, gc] = G2
await setSave(P, { gold: 1e6, bag: bagOf([{ u: 11, k: ga, e: 5 }, { u: 12, k: gb }, { u: 13, k: 'stone', n: 500 }, { u: 14, k: 'bstone', n: 100 }]), eq: { ring1: null, belt: { u: 15, k: gc, e: 2 } }, wh: [{ u: 16, k: ga, e: 3 }], uid: 100 })
let r = await lock(P, 11, true, PROD); ok(r.reason === 'off', '正式站沒開放：不能上鎖', r)
r = await lock(P, 11, true); ok(r.ok && find(r.data, 11).lk === 1 && find(r.data, 11).e === 5, '背包裝備上鎖（強化等級不變）', r)
let a = await sv(P); r = await lock(P, 11, true); ok(r.ok && r.rev === a.rev, '重複上鎖：冪等、不增加版本')
r = await lock(P, 15, true); ok(r.ok && r.data.eq.belt.lk === 1, '身上的裝備可以上鎖'); r = await lock(P, 16, true); ok(r.ok && r.data.wh[0].lk === 1, '倉庫裡的裝備可以上鎖')
r = await lock(P, 13, true); ok(r.reason === 'cannot', '強化石不能上鎖', r); r = await lock(P, 999, true); ok(r.reason === 'noitem', '不存在的識別碼', r)
r = await lock(P, 11, false, BETA, 1); ok(r.reason === 'stale' && find((await sv(P)).data, 11).lk === 1, '版本不符：拒絕、鎖還在', r)
r = await lock(P2, 11, false); ok(r.reason === 'noitem', '別人的識別碼動不到我的裝備', r)
r = await rpc(null, 'gear_lock', { p_uid: 11, p_on: false, p_rev: 1 }, BETA); ok(r.status !== 200, '沒登入不能呼叫', r.status)
const before = JSON.stringify((await sv(P)).data), rv = (await sv(P)).rev
for (const [ch, nm] of [[BETA, 'Beta'], [PROD, '正式站（v1.24.0 用戶端）']]) {
    for (const [f, x, t] of [['enhance_item', { p_uid: 11, p_rev: rv }, '一般強化'], ['enhance_bless', { p_uid: 11, p_rev: rv, p_mode: 'n' }, '強化 n'], ['enhance_bless', { p_uid: 11, p_rev: rv, p_mode: 'b' }, '祝福強化'], ['enhance_item', { p_uid: 15, p_rev: rv }, '身上的強化'], ['shop_sell', { p_uids: [11], p_rev: rv }, '賣給班洛']]) { r = await call(P, f, x, ch); ok(r.ok === false && r.reason === 'locked', `${nm}：上鎖的裝備拒絕${t}`, r) }
}
r = await call(P, 'stall_open', { p_name: '測試小攤', p_x: 1104, p_y: 872, p_tint: 0, p_items: [{ u: 11, price: 500 }], p_rev: rv, p_cur: 'dia' }, PROD); ok(r.ok === false && r.reason === 'locked', '擺攤：上鎖的裝備不能上架', r)
ok(JSON.stringify((await sv(P)).data) === before && (await sv(P)).rev === rv, '全部被拒絕之後存檔完全沒變')
r = await call(P, 'shop_sell', { p_uids: [11, 12], p_rev: rv }); ok(r.ok && r.n === 1 && find(r.data, 11) && !find(r.data, 12), '混著賣：只賣沒上鎖的那一件', r)
// 竄改存檔
a = await sv(P); let d = structuredClone(a.data); delete d.bag[0].lk; delete d.eq.belt.lk
r = await call(P, 'save_put', { p_data: d, p_rev: a.rev }); a = await sv(P); ok(r.ok && a.data.bag[0].lk === 1 && a.data.eq.belt.lk === 1, '存檔拿掉鎖：伺服器補回', [r.fixed, a.data.bag[0]])
await setSave(P, { bag: bagOf([a.data.bag[0], { u: 20, k: gb }, a.data.bag[2], a.data.bag[3]]) }); a = await sv(P)
d = structuredClone(a.data); d.bag[1].lk = 1; r = await call(P, 'save_put', { p_data: d, p_rev: a.rev }); a = await sv(P); ok(r.ok && !('lk' in a.data.bag[1]), '存檔自己加上鎖：伺服器拿掉（鎖只能由 gear_lock 改）', a.data.bag[1])
d = structuredClone(a.data); d.bag[0] = null; r = await call(P, 'save_put', { p_data: d, p_rev: a.rev }); a = await sv(P); ok(find(a.data, 11) && find(a.data, 11).lk === 1, '存檔丟掉上鎖的裝備：伺服器放回，鎖還在')
{ d = structuredClone(a.data); const i = d.bag.findIndex((o) => o && o.u === 11), w = d.eq.belt; d.bag[i + 10] = d.bag[i]; d.bag[i] = w; d.eq.belt = null; const an0 = (await db.query(`select count(*)::int c from public.save_anoms where user_id = $1`, [P])).rows[0].c
  r = await call(P, 'save_put', { p_data: d, p_rev: a.rev }); const b2 = await sv(P); ok(r.ok && !r.fixed && find(b2.data, 11).lk === 1 && find(b2.data, 15).lk === 1 && b2.data.eq.belt === null && (await db.query(`select count(*)::int c from public.save_anoms where user_id = $1`, [P])).rows[0].c === an0, '搬動位置、卸下上鎖的裝備：正常存檔、鎖跟著走、不算異常', r) }
a = await sv(P); r = await call(P, 'wh_move', { p_dir: 'in', p_uids: [11], p_rev: a.rev }); ok(r.ok && r.data.wh.find((o) => o.u === 11).lk === 1, '存入倉庫：鎖跟著走', r)
r = await call(P, 'wh_move', { p_dir: 'out', p_uids: [11], p_rev: r.rev }); ok(r.ok && r.data.bag.find((o) => o && o.u === 11).lk === 1, '從倉庫取出：鎖還在')
await cfg('gearlock', '{on,beta}', 'off'); r = await lock(P, 11, false); ok(r.ok && !('lk' in find(r.data, 11)), '功能關閉時仍可解鎖（不會鎖死）', r); await cfg('gearlock', '{on,beta}', 'all')
r = await call(P, 'shop_sell', { p_uids: [11], p_rev: r.rev }); ok(r.ok && r.n === 1, '解鎖後可以賣出')

console.log('── 融合：設定')
const T = await mk('tt@x', 'tester'), T2 = await mk('t2@x', 'tester'); await own(T); await own(T2)
const W = QF(0), GR = QF(1), BL = QF(2), PU = QF(3)
r = await call(T, 'tf_state'); ok(JSON.stringify(r.pv.c.up) === '[0.2,0.12,0.11,0.1]' && JSON.stringify(r.pv.c.f) === '[0,20,20,20]' && r.pv.c.mx === 400 && r.pv.c.h[1][1] === 400, 'Beta：晉升率 20/12/11/10%、保底 無/20/20/20、一批最多 400；招魂保底不變', r.pv)
r = await call(T, 'tf_state', {}, PROD); ok(!r.pv || !r.pv.c.up, '正式站：沒有新設定', r.pv)
console.log('── 融合：單次與批量')
await up([0, 0, 0, 0]); await setTw(T, 1e9); await setBank(T, { [GR[0]]: 999, [GR[1]]: 999, [W[0]]: 999, [BL[0]]: 999, [PU[0]]: 999 })
for (const [s, t] of [[{ [GR[0]]: 3 }, '3 個'], [{ [GR[0]]: 6 }, '6 個（不是 4 的倍數）'], [{ [GR[0]]: 404 }, '404 個（超過一批上限）'], [{ [GR[0]]: 2, [W[0]]: 2 }, '混品質'], [{ [GR[0]]: -4 }, '負數'], [{ [GR[0]]: 4.5 }, '小數']]) { r = await fuse(T, s); ok(r.reason === 'bad', '拒絕 ' + t, r) }
let g0 = await tg(T); r = await fuse(T, { [GR[0]]: 4 }); ok(r.ok && !r.rs && r.up === false && (await tg(T)) === g0 - 300 && (await pity(T)).f1 === 1, '單次：回應格式不變、手續費 300、保底 +1', r)
// 綠→藍：第 20 次必成功（晉升率 0 時只有保底會晉升）
await setPity(T, 'f1', 0); g0 = await tg(T); const b0 = await bank(T)
r = await fuse(T, { [GR[0]]: 100, [GR[1]]: 60 }); { const ix = r.rs.map((x, i) => (x.up ? i + 1 : 0)).filter(Boolean); ok(r.rs.length === 40 && ix.join() === '20,40' && ix.every((i) => r.rs[i - 1].pity), '批量 40 次（晉升率 0）：恰好第 20、40 次保底晉升', ix); ok((await pity(T)).f1 === 0 && r.pv.n.f1 === 0, '最後一次剛好觸發：進度歸零'); ok((await tg(T)) === g0 - 40 * 300 && r.fee === 12000, '手續費＝40 × 300', r.fee)
  const b1 = await bank(T); const gain = {}; for (const x of r.rs) gain[x.got] = (gain[x.got] || 0) + 1; const use = { [GR[0]]: 100, [GR[1]]: 60 }; ok([...new Set([...Object.keys(b0), ...Object.keys(b1)])].every((f) => (b1[f] || 0) === (b0[f] || 0) - (use[f] || 0) + (gain[f] || 0)), '材料扣 160 個、結果 40 個全部入庫，一個不多一個不少'); ok(r.q === 2 && r.up && r.got === r.rs[19].got, '外層結果＝這一批最好的一個', r.got) }
// 跨批累計
await setPity(T, 'f2', 0); r = await fuse(T, { [BL[0]]: 28 }); ok((await pity(T)).f2 === 7 && r.rs.every((x) => !x.up), '藍 7 次：進度 7'); r = await fuse(T, { [BL[0]]: 48 }); ok((await pity(T)).f2 === 19 && r.rs.every((x) => !x.up), '再 12 次：進度 19（連續 19 次失敗）'); r = await fuse(T, { [BL[0]]: 4 }); ok(r.up && r.pity && r.q === 3 && (await pity(T)).f2 === 0, '第 20 次（單次）必定晉升、歸零', r)
await setPity(T, 'f3', 15); r = await fuse(T, { [PU[0]]: 40 }); ok(r.rs[4].pity && r.rs.filter((x) => x.up).length === 1 && (await pity(T)).f3 === 5, '紫→紅：已累積 15，批量 10 次 → 第 5 次保底、之後從 0 累積到 5', [r.rs.map((x) => x.up), await pity(T)])
ok(r.bcs.length === 1 && r.bc === r.bcs[0], '紅色晉升有全服廣播', r.bcs)
ok((await pity(T)).f1 === 0 && (await pity(T)).f2 === 0, '各品質的保底互相獨立')
// 白→綠沒有保底
await setPity(T, 'f0', 7); r = await fuse(T, { [W[0]]: 400 }); ok(r.rs.length === 100 && r.rs.every((x) => !x.up && !x.pity) && (await pity(T)).f0 === 7, '白→綠：100 次都不晉升也不觸發保底；舊紀錄原樣保留', await pity(T))
// 自然成功歸零
await up([1, 1, 1, 1]); await setPity(T, 'f1', 13); r = await fuse(T, { [GR[0]]: 12 }); ok(r.rs.every((x) => x.up && !x.pity) && (await pity(T)).f1 === 0, '自然晉升：歸零、不標保底')
// 舊進度超過新門檻
await up([0, 0, 0, 0]); await setPity(T, 'f3', 45); await setBank(T, { [PU[0]]: 400, [GR[0]]: 400 }); r = await fuse(T, { [PU[0]]: 8 }); ok(r.rs[0].pity && !r.rs[1].up && (await pity(T)).f3 === 1, '舊的紫→紅進度 45（舊門檻 60）：沒有歸零，下一次就保底晉升', r.rs)
// 整批不做
await setTw(T, 300 * 5 - 1); let bk = JSON.stringify(await bank(T)), pt = JSON.stringify(await pity(T)); r = await fuse(T, { [GR[0]]: 20 }); ok(r.reason === 'gold' && JSON.stringify(await bank(T)) === bk && JSON.stringify(await pity(T)) === pt && (await tg(T)) === 1499, '金幣差 1：整批拒絕，什麼都沒動', r)
await setTw(T, 1e9); await setBank(T, { [GR[0]]: 7, [GR[1]]: 4 }); r = await fuse(T, { [GR[0]]: 8 }); ok(r.reason === 'noitem' && (await bank(T))[GR[0]] === 7, '材料不足：整批拒絕', r)
// 重送、查詢、併發
await setBank(T, { [GR[0]]: 400 }); { const k = key(); r = await fuse(T, { [GR[0]]: 40 }, BETA, k); const s1 = [await bank(T), await pity(T), await tg(T)]; const r2 = await fuse(T, { [GR[0]]: 40 }, BETA, k); ok(r2.dup && JSON.stringify(r2.rs) === JSON.stringify(r.rs) && JSON.stringify([await bank(T), await pity(T), await tg(T)]) === JSON.stringify(s1), '同一個識別碼重送：同一批結果，不再扣、不再累計'); const q = await call(T, 'soul_op', { p_key: k }); ok(q.ok && q.kind === 'f' && JSON.stringify(q.rs) === JSON.stringify(r.rs) && !q.use, '斷線後查回：整批結果都在')
  const lg = (await db.query(`select count(*)::int c, sum(n)::int n, sum(gold)::float8 g, count(*) filter (where up)::int u from public.tf_log where user_id = $1 and ref ->> 'key' = $2`, [T, k])).rows[0]; ok(lg.c === 10 && lg.n === 40 && lg.g === 3000 && lg.u === r.rs.filter((x) => x.up).length, '流水：每次合成一筆，數量與費用加總正確', lg) }
{ const rev = (await sv(T)).rev, before2 = (await bank(T))[GR[0]]; const rs = await Promise.all([1, 2, 3].map(() => call(T, 'soul_fuse', { p_souls: { [GR[0]]: 40 }, p_rev: rev, p_key: key() }))); ok(rs.filter((x) => x.ok).length === 1 && rs.filter((x) => x.reason === 'stale').length === 2, '同時送三批（同一個版本）：只成功一批', rs.map((x) => x.reason || 'ok')) }
// 廣播上限
await up([1, 1, 1, 1]); await setBank(T, { [BL[0]]: 80 }); r = await fuse(T, { [BL[0]]: 80 }); ok(r.rs.length === 20 && r.bcs.length === 3, '一批 20 個紫色晉升：最多廣播 3 則', r.bcs)
// 機率（統計）與「批量＝逐次」
await up([0.2, 0.12, 0.11, 0.1])
for (const [q, f, p] of [[0, W[0], 0.2], [1, GR[0], null], [2, BL[0], null], [3, PU[0], null]]) {
    let u = 0, N = 0; await setPity(T, 'f' + q, 0); for (let i = 0; i < 30; i++) { await setBank(T, { [f]: 400 }); r = await fuse(T, { [f]: 400 }); u += r.rs.filter((x) => x.up).length; N += r.rs.length }
    const p0 = [0.2, 0.12, 0.11, 0.1][q]; let E = p0; if (q) { let m = 0; for (let k = 0; k < 20; k++) m += (1 - p0) ** k; E = 1 / m } // 含保底的長期晉升率 = 1／平均次數
    const sd = Math.sqrt(E * (1 - E) / N); ok(Math.abs(u / N - E) < 4 * sd, `品質 ${q}：${N} 次實際晉升 ${(u / N * 100).toFixed(1)}%（理論含保底 ${(E * 100).toFixed(1)}%）`)
}
console.log('── 正式站（舊規則）不受影響')
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{pity,prod}', '"all"') where k = 'tf'`)
await setSave(T2, { gold: 1e6 }); await setBank(T2, { [GR[0]]: 400 }, 'prod')
r = await fuse(T2, { [GR[0]]: 8 }, PROD); ok(r.reason === 'bad', '正式站：一次仍然只收 4 個', r)
await setPity(T2, 'f1', 19, 'prod'); r = await call(T2, 'tf_state', {}, PROD); ok(r.pv.c.f.join() === '10,20,30,60' && !r.pv.c.up && !r.pv.c.mx, '正式站：保底次數仍是 10/20/30/60', r.pv.c)
r = await fuse(T2, { [GR[0]]: 4 }, PROD); ok(r.ok && r.pity && r.up && !r.rs && (await pity(T2, 'prod')).f1 === 0 && (await sv(T2)).data.gold === 1e6 - 300, '正式站：原本的單次融合與保底照常', r)
// 歷史補算認得批量
await db.query(`delete from public.soul_pity where user_id = $1`, [T]); await db.query(`delete from public.soul_ops where user_id = $1`, [T]); await up([0, 0, 0, 0]); await setBank(T, { [GR[0]]: 400 }); await fuse(T, { [GR[0]]: 28 }); await fuse(T, { [GR[0]]: 4 }); await db.query(`delete from public.soul_pity where user_id = $1`, [T])
await db.query(`select public._soul_pity_backfill('beta', false)`); ok((await pity(T)).f1 === 8, '進度補算：批量的每一次都算進去（7＋1＝8）', await pity(T))
console.log(`${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
