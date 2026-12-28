// 即時交易與贈送（P0-12）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-p0-d-trade.mjs
// 每一次成交都用 snap()／same() 檢查守恆：全服每一種道具的數量不變、全服鑽石＋手續費不變。真正多連線的並發在 test-p0-d-concurrency.mjs。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 800)) } else console.log('✓ ' + msg) }
const BETA = 'beta.400.0', PROD = 'prod.400.0'
const call = async (uid, fn, args = {}, cl = PROD, sid, ctx) => { const r = await rpc(uid, fn, args, cl, sid, ctx); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], qa = async (s, a = []) => (await db.query(s, a)).rows
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const setSave = (u, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (a) => { const b = Array(C.bag).fill(null); a.forEach((o, i) => { b[i] = o }); return b }
const gears = (q) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c && !(C.stack || {})[k])
const W = gears(0)[0], G2 = gears(2)[0], G3 = gears(3)[0], G4 = gears(4)[0]
const cfgSet = (o) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'trade'`, [JSON.stringify(o)])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || []), ...(d.wh || []), ...Object.values(d.eq || {})].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
// 全服的道具（種類＋強化）與鑽石
const snap = async () => {
    const o = { items: {}, dia: 0, gold: 0, fee: 0 }
    for (const { data: d } of await qa(`select data from public.saves`)) { o.dia += d.dia || 0; o.gold += d.gold || 0; for (const x of [...(d.bag || []), ...(d.box || []), ...(d.wh || []), ...Object.values(d.eq || {})]) if (x) { const k = x.k + '+' + (x.e | 0); o.items[k] = (o.items[k] || 0) + (x.n || 1) } }
    o.fee = +(await q1(`select coalesce(sum((res -> 'a' ->> 'fee')::numeric + (res -> 'b' ->> 'fee')::numeric), 0) f from public.trades where st = 'done'`)).f
    return o
}
const sorted = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]))
const same = (a, b) => sorted(a.items) === sorted(b.items) && a.dia + a.fee === b.dia + b.fee && a.gold === b.gold
const uids = (d) => [...(d.bag || []), ...(d.box || []), ...(d.wh || []), ...Object.values(d.eq || {})].filter(Boolean).map((o) => o.u)

const A = await user('a@x'), B = await user('b@x'), D = await user('d@x'), E = await user('e@x'), GM = await user('gm@x'), T = await user('t@x'), GST = await anon()
const NM = new Map([[A, '阿明'], [B, '小華'], [D, '大雄'], [E, '小夫'], [GM, '管理員'], [T, '測試員'], [GST, '訪客甲']])
for (const [u, nm] of NM) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); await db.query(`update public.profiles set name = $2 where id = $1`, [u, nm]) }
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM]); await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const ask = (u, v, cl) => call(u, 'trade_ask', { p_name: NM.get(v) }, cl)
const set = (u, t, o = {}) => call(u, 'trade_set', { p_id: t.id, p_ver: t.ver, p_dia: o.dia ?? 0, p_items: o.items ?? [], p_stk: o.stk ?? {} })
const okk = async (u, t, step, rev) => call(u, 'trade_ok', { p_id: t.id, p_ver: t.ver, p_step: step, p_rev: rev ?? (await sv(u)).rev })
const open = async (u, v) => { await db.query(`delete from public.trades where st <> 'done'`); const r = await ask(u, v); if (!r.ok) throw new Error('ask ' + JSON.stringify(r)); const y = await call(v, 'trade_answer', { p_id: r.t.id, p_yes: true }); if (!y.ok) throw new Error('answer ' + JSON.stringify(y)); return y.t }
// 走完一筆：雙方放入 → 雙方鎖定 → 雙方最終確認。回傳最後一次確認的結果
const deal = async (u, oa, v, ob) => {
    let t = await open(u, v), r
    if (oa) { r = await set(u, t, oa); if (!r.ok) return r; t = r.t }
    if (ob) { r = await set(v, t, ob); if (!r.ok) return r; t = r.t }
    for (const [w, s] of [[u, 1], [v, 1], [u, 2]]) { r = await okk(w, t, s); if (!r.ok) return r }
    return okk(v, t, 2)
}
const unchanged = async (msg, us, f) => { const a = await Promise.all(us.map(sv)); const r = await f(); const b = await Promise.all(us.map(sv)); ok(JSON.stringify(a) === JSON.stringify(b), msg + '：雙方存檔都沒有變動', r); return r }

// ── 1. 開放對象
let r = await call(A, 'trade_state'); ok(r.ok && r.on === false, '預設沒有對正式站開放：入口不出現', r)
r = await ask(A, B); ok(r.reason === 'off', '沒開放：不能提出邀請', r)
r = await call(T, 'trade_state', {}, BETA); ok(r.on === true && r.cfg.fee === 5 && !('lo3' in r.cfg) && !('hi_dia' in r.cfg), 'Beta 的測試玩家：開放（設定不含監控門檻）', r)
await cfgSet({ on: { prod: 'all', beta: 'tester' } })
r = await ask(T, B); ok(r.reason === 'staff', '正式站：營運與測試帳號不能和玩家交易', r)
r = await ask(A, T); ok(r.reason === 'gone', '正式站：玩家也不能邀請測試帳號（只說找不到）', r)

// ── 2. 邀請
await setSave(A, mkSave({ dia: 5000, uid: 300, bag: bagOf([{ u: 201, k: G3, e: 7 }, { u: 202, k: G2 }, { u: 203, k: W, nb: 1 }, { u: 204, k: 'stone', n: 30 }, { u: 205, k: G4, lk: 1 }, { u: 206, k: 'shard', n: 40 }, { u: 207, k: 'pot_r', n: 5 }]), eq: { weapon: { u: 210, k: W } }, wh: [{ u: 220, k: G2 }] }))
await setSave(B, mkSave({ dia: 3000, uid: 50, bag: bagOf([{ u: 7, k: G2, e: 3 }, { u: 8, k: 'stone', n: 5 }]) }))
r = await ask(A, A); ok(r.reason === 'self', '不能邀請自己', r)
r = await call(A, 'trade_ask', { p_name: '沒有這個人' }); ok(r.reason === 'gone', '找不到的名字', r)
r = await ask(A, B); ok(r.ok && r.t.st === 'ask' && r.t.ask === true && r.t.n === '小華', '提出邀請', r)
const T1 = r.t.id
r = await ask(A, B); ok(r.ok && r.t.id === T1, '重送邀請：回到同一筆，不會多一筆', r)
r = await call(B, 'trade_state'); ok(r.t && r.t.id === T1 && r.t.ask === false && r.t.n === '阿明', '受邀方查得到邀請（不靠推播也看得到）', r)
r = await ask(D, B); ok(r.reason === 'tbusy', '對方正在交易或有邀請：不能再邀請', r)
r = await call(D, 'trade_answer', { p_id: T1, p_yes: true }); ok(r.reason === 'closed', '第三人不能代答', r)
r = await call(D, 'trade_state', { p_id: T1 }); ok(!r.t, '第三人看不到別人的交易', r)
r = await call(B, 'trade_answer', { p_id: T1, p_yes: false }); ok(r.ok && r.t.st === 'no', '拒絕', r)
r = await ask(A, B); ok(r.reason === 'wait', '剛被拒絕：要等一下才能再邀請同一人', r)
r = await ask(B, A); ok(r.ok && r.t.ask, '拒絕的人自己可以反過來邀請')
r = await ask(A, B); ok(r.ok && r.t.st === 'open', '互相邀請：直接開始交易', r)
r = await call(A, 'trade_cancel', { p_id: r.t.id }); ok(r.ok && r.t.st === 'cancel', '取消', r)
// 封鎖：任一方封鎖都不能
await setSave(B, { ...(await sv(B)).data, set: { blk: [[(await q1(`select public._fr_vid($1) v`, [A])).v, '阿明']] } })
await db.query(`delete from public.trades where true`)
r = await ask(A, B); ok(r.reason === 'nope', '對方封鎖了你：不能邀請（不說明原因）', r)
r = await ask(B, A); ok(r.reason === 'blocked', '你封鎖了對方：不能邀請', r)
await setSave(B, { ...(await sv(B)).data, set: {} })
// 頻率
await db.query(`insert into public.trades (env, a, b, an, bn, st) select 'prod', $1, $2, 'x', 'y', 'cancel' from generate_series(1, 6)`, [A, D])
r = await ask(A, B); ok(r.reason === 'slow', '一分鐘內邀請太多次：先擋下', r)
// 逾時
let t = await open(A, B)
await db.query(`update public.trades set ts = now() - interval '301 seconds' where id = $1`, [t.id]); r = await call(A, 'trade_state', { p_id: t.id }); ok(r.t.st === 'expire' && r.t.why === 'idle', '五分鐘沒有動作：自動結束', r.t)
t = await open(A, B)
await db.query(`update public.trades set sb = now() - interval '50 seconds' where id = $1`, [t.id]); r = await call(A, 'trade_state', { p_id: t.id }); ok(r.t.st === 'expire' && r.t.why === 'gone', '對方斷線太久：自動結束', r.t)
r = await okk(B, t, 1); ok(r.reason === 'closed', '結束之後不能再確認', r)
r = await ask(A, B); await db.query(`update public.trades set at = now() - interval '31 seconds' where id = $1`, [r.t.id]); r = await call(B, 'trade_answer', { p_id: r.t.id, p_yes: true }); ok(r.reason === 'closed' && r.t.why === 'late', '邀請逾時：不能再接受', r)

// ── 3. 放入內容的檢查：不合格就不成立，存檔不動
t = await open(A, B)
await unchanged('放入內容', [A, B], async () => {
    for (const [o, why, msg] of [[{ items: [210] }, 'noitem', '穿戴中的裝備'], [{ items: [220] }, 'noitem', '倉庫裡的裝備'], [{ items: [999] }, 'noitem', '不存在的裝備'], [{ items: [203] }, 'bound', '綁定的裝備'], [{ items: [205] }, 'locked', '上鎖的裝備'],
        [{ items: [204] }, 'cannot', '把堆疊道具當成裝備'], [{ items: [201, 201] }, 'bad', '同一件放兩次'], [{ stk: { gold: 100 } }, 'cannot', '金幣'], [{ stk: { dia: 100 } }, 'cannot', '鑽石當道具'], [{ stk: { pot_r: 1 } }, 'cannot', '藥水'], [{ stk: { jobbook: 1 } }, 'cannot', '勇者手記'],
        [{ stk: { stone: 31 } }, 'noitem', '超過持有數量'], [{ stk: { stone: -1 } }, 'bad', '負數'], [{ stk: { stone: 1.5 } }, 'bad', '小數'], [{ stk: { stone: '5' } }, 'bad', '數量不是數字'], [{ dia: -5 }, 'bad', '負數鑽石'], [{ dia: 1.5 }, 'bad', '小數鑽石'], [{ dia: 1 }, 'dmin', '低於最低鑽石'], [{ dia: 5001 }, 'dia', '超過持有的鑽石'], [{ dia: 1e9 }, 'bad', '超過上限的鑽石'], [{ items: Array.from({ length: 13 }, (_, i) => i + 1) }, 'many', '超過件數上限']]) {
        const x = await set(A, t, o); ok(!x.ok && x.reason === why, `${msg} → ${why}`, x)
    }
})
await db.query(`insert into public.recall_cases (title, reason, filter) values ('t', 't', '{}')`)
await db.query(`insert into public.recall_items (case_id, user_id, loc, pos, k, u, item, state) values ((select max(id) from public.recall_cases), $1, 'bag', '202', $2, 202, '{}', 'frozen')`, [A, G2])
r = await set(A, t, { items: [202] }); ok(r.reason === 'frozen', '回收凍結中的裝備不能交易', r)
await db.query(`delete from public.recall_items where true`)

// ── 4. 改內容取消雙方確認；兩段確認
r = await okk(A, t, 1); ok(r.reason === 'empty', '雙方都沒放東西：不能確認', r)
r = await set(A, t, { items: [201], stk: { stone: 10 }, dia: 0 }); ok(r.ok && r.t.ver === t.ver + 1 && r.t.mine.items[0].u === 201, '放入裝備與強化石', r)
const t0 = t; t = r.t
r = await call(B, 'trade_state', { p_id: t.id }); ok(r.t.your.items.length === 1 && r.t.your.items[0].k === G3 && r.t.your.items[0].e === 7 && !('u' in r.t.your.items[0]) && r.t.your.stk.stone === 10, '對方看得到內容（不含識別碼）', r.t.your)
r = await set(B, t0, { dia: 1000 }); ok(r.reason === 'ver' && r.t.ver === t.ver, '用舊版本送出內容：不成立，回傳最新內容', r)
r = await set(B, t, { dia: 1000 }); t = r.t
r = await okk(A, t, 2); ok(r.reason === 'lock', '還沒雙方鎖定：不能直接最終確認', r)
r = await okk(A, t, 1); ok(r.ok && r.t.mk === 1 && r.t.yk === 0, 'A 鎖定')
r = await okk(B, t, 1); ok(r.ok && r.t.mk === 1 && r.t.yk === 1, 'B 鎖定')
r = await okk(A, t, 2); ok(r.ok && r.t.st === 'open' && r.t.mk === 2, 'A 最終確認：等對方', r.t)
r = await set(B, t, { dia: 900 }); ok(r.ok && r.t.mk === 0 && r.t.yk === 0, 'B 改內容（少給 100 鑽）：雙方的確認都取消', r.t)
let bad = await unchanged('對舊內容按確認', [A, B], () => okk(A, t, 2)); ok(bad.reason === 'ver', '看到的不是最新內容：確認不成立', bad)
t = r.t
r = await set(B, t, { dia: 900 }); ok(r.ok && r.t.ver === t.ver, '送出相同內容：版本不變')
await okk(A, t, 1); await okk(B, t, 1); r = await okk(A, t, 0); ok(r.ok && r.t.mk === 0 && r.t.yk === 0, '取消確認：雙方都回到未確認', r.t)
r = await set(B, t, { dia: 1000 }); t = r.t

// ── 5. 成交
await okk(A, t, 1); await okk(B, t, 1)
let s0 = await snap(); const a0 = await sv(A), b0 = await sv(B)
r = await okk(B, t, 2, b0.rev - 1); ok(r.reason === 'stale', '自己的存檔版本不符：不成立', r)
r = await okk(B, t, 2); ok(r.ok && r.t.st === 'open', 'B 最終確認')
r = await okk(A, t, 2)
let a1 = await sv(A), b1 = await sv(B)
ok(r.ok && r.t.st === 'done' && r.rev === a0.rev + 1 && JSON.stringify(r.data) === JSON.stringify(a1.data), '成交：回傳自己的新存檔與版本', r.t)
ok(b1.rev === b0.rev + 1, '對方的存檔同時更新')
const got = b1.data.bag.find((o) => o && o.k === G3)
ok(got && got.u === 51 && got.e === 7 && b1.data.uid === 51 && !a1.data.bag.some((o) => o && o.u === 201), '裝備移到對方背包：配對方的新識別碼、強化保留、原主沒有了', got)
ok(cnt(a1.data, 'stone') === 20 && cnt(b1.data, 'stone') === 15, '強化石 10 個：一邊少、一邊多')
ok(b1.data.dia === 2000 && a1.data.dia === 5950, '鑽石 1,000：付款方 −1,000、收款方 +950（手續費 5% 由收款方負擔）', [a1.data.dia, b1.data.dia])
let s1 = await snap(); ok(same(s0, s1), '守恆：全服道具數量不變、鑽石＋手續費不變、金幣不變', { s0, s1 })
r = await call(B, 'trade_state', { p_id: t.id, p_rev: b0.rev }); ok(r.t.st === 'done' && r.rev === b1.rev && r.data.dia === 2000 && r.t.res.got.items[0].u === 51 && !('to_u' in r.t.res.got.items[0]), '對方輪詢：看到成交結果並拿到自己的新存檔', r.t)
bad = await unchanged('成交後重送確認', [A, B], () => okk(A, t, 2, a0.rev)); ok(bad.ok && bad.t.st === 'done' && bad.rev === a1.rev && (await qa(`select 1 from public.trades where st = 'done'`)).length === 1, '重送最終確認：同一份結果，不成交第二次', bad.t)
bad = await unchanged('成交後取消', [A, B], () => call(A, 'trade_cancel', { p_id: t.id })); ok(bad.ok === false && bad.t.st === 'done', '成交後不能取消', bad)
let al = await qa(`select user_id, ev, k, u, e, ref from public.asset_log where ev like 'trade_%' order by id`)
ok(al.length === 2 && al[0].ev === 'trade_out' && al[0].user_id === A && al[0].u === 201 && al[0].ref.to === B && al[0].ref.to_u === 51 && al[1].ev === 'trade_in' && al[1].user_id === B && al[1].u === 51 && al[1].ref.from === A && al[1].ref.from_u === 201, '履歷：兩邊互相指向（帳號＋識別碼）', al)
const dl = await qa(`select user_id, d, ref from public.dia_log where ref ->> 'trade' = $1 order by d`, [String(t.id)])
ok(dl.length === 2 && +dl[0].d === -1000 && dl[0].user_id === B && +dl[1].d === 950 && +dl[1].ref.got === 950, '鑽石逐筆紀錄：雙方各一筆，附交易編號', dl)
// 之後的一般存檔照常
r = await call(B, 'save_put', { p_data: b1.data, p_rev: b1.rev }); ok(r.ok && !r.fixed && (await sv(B)).data.bag.find((o) => o && o.u === 51).e === 7, '收到裝備之後的一般存檔：通過伺服器檢查，強化保留', r)

// ── 6. 混合交換、裝備互換、背包全滿時用自己騰出的格子
s0 = await snap(); r = await deal(A, { items: [202], dia: 101 }, B, { items: [7, 51], stk: { stone: 3 } })
ok(r.ok && r.t.st === 'done', '裝備＋鑽石 換 兩件裝備＋強化石', r)
a1 = await sv(A); b1 = await sv(B)
ok(b1.data.dia === 2000 + 95 && a1.data.dia === 5950 - 101, '手續費無條件進位：101 鑽收 6，實得 95', [a1.data.dia, b1.data.dia])
ok(same(s0, await snap()), '守恆：混合交換')
const back = a1.data.bag.find((o) => o && o.k === G3); ok(back && back.u > 300 && back.e === 7, '換回來的裝備又是新的識別碼（不沿用舊的）', back)
await setSave(D, mkSave({ uid: 200, bag: Array.from({ length: C.bag }, (_, i) => ({ u: i + 1, k: G2 })) })); await setSave(E, mkSave({ uid: 200, bag: Array.from({ length: C.bag }, (_, i) => ({ u: i + 1, k: W })) }))
s0 = await snap(); r = await deal(D, { items: [5] }, E, { items: [9] }); ok(r.ok && same(s0, await snap()), '雙方背包都全滿：一換一可以成交（用自己騰出的格子）', r)
r = await unchanged('背包放不下', [D, E], () => deal(D, { items: [6] }, E, null)); ok(r.reason === 'full' && r.who === 'me' && r.t.mk === 0 && r.t.yk === 0 && r.t.st === 'open', '收的一方背包滿：整筆不成立，回到未確認', r)
// 計數器落後（舊存檔）：新識別碼也不會撞號
await setSave(D, mkSave({ uid: 3, bag: bagOf([{ u: 500, k: G2 }]) })); await setSave(E, mkSave({ uid: 200, bag: bagOf([{ u: 1, k: W }]) }))
r = await deal(E, { items: [1] }, D, null); const du = uids((await sv(D)).data); ok(r.ok && new Set(du).size === du.length && (await sv(D)).data.uid === 501, '識別碼不和現有道具重複', du)

// ── 7. 最終確認之前內容已經不在了
await setSave(A, mkSave({ dia: 500, uid: 300, bag: bagOf([{ u: 1, k: G3, e: 5 }, { u: 2, k: 'stone', n: 10 }]) })); await setSave(B, mkSave({ dia: 500, uid: 50 }))
for (const [edit, why, msg] of [[(d) => { d.bag[0] = null }, 'noitem', '裝備已經賣掉'], [(d) => { d.bag[0].e = 6 }, 'changed', '裝備又強化了'], [(d) => { d.bag[0].lk = 1 }, 'locked', '裝備上鎖了'], [(d) => { d.dia = 10 }, 'dia', '鑽石花掉了'], [(d) => { d.bag[1].n = 2 }, 'noitem', '強化石用掉了'], [(d) => { d.eq = { weapon: d.bag[0] }; d.bag[0] = null }, 'noitem', '裝備穿上了']]) {
    const keep = (await sv(A)).data; t = await open(A, B); t = (await set(A, t, { items: [1], dia: 100, stk: { stone: 5 } })).t
    await okk(A, t, 1); await okk(B, t, 1); await okk(A, t, 2)
    const d = JSON.parse(JSON.stringify(keep)); edit(d); await setSave(A, d)
    r = await unchanged(msg, [A, B], () => okk(B, t, 2)); ok(r.reason === why && r.who === 'you' && r.t.st === 'open' && !r.t.mk && !r.t.yk, `${msg} → ${why}，不成立、雙方重新確認`, r)
    await setSave(A, keep)
}

// ── 8. 贈送
s0 = await snap(); r = await deal(A, { dia: 100 }, B, null); ok(r.ok && r.t.gift === true, '贈送鑽石：對方也要確認收下', r)
ok((await sv(B)).data.dia === 595 && (await sv(A)).data.dia === 400 && same(s0, await snap()), '贈送鑽石同樣收 5%（送 100，收到 95）')
s0 = await snap(); r = await deal(A, { items: [1], stk: { stone: 4 } }, B, null); ok(r.ok && r.t.gift && r.t.res.got.fee === 0 && same(s0, await snap()), '贈送裝備與道具：免費', r.t && r.t.res)
const gr = await q1(`select gift, way, res from public.trades where st = 'done' order by id desc limit 1`); ok(gr.gift && gr.way === 'a', '紀錄標明是贈送與方向', gr)
ok((await q1(`select count(*)::int c from public.audit_log where action = 'gift'`)).c >= 2, '稽核紀錄標明 gift')

// ── 9. 訪客與 Google 帳號同一套規則
await setSave(GST, mkSave({ dia: 200, uid: 9, bag: bagOf([{ u: 1, k: G3 }]) })); await setSave(D, mkSave({ dia: 200, uid: 9, bag: bagOf([{ u: 1, k: G3 }]) }))
await setSave(B, mkSave({ dia: 5000, uid: 50 })); const outs = []
for (const u of [GST, D]) { r = await deal(u, { items: [1] }, B, { dia: 333 }); const x = await sv(u); outs.push([r.ok, r.t && r.t.res.gave.net, x.data.dia, x.data.bag.filter(Boolean).length]) }
ok(outs[0][0] && JSON.stringify(outs[0]) === JSON.stringify(outs[1]) && outs[0][2] === 200 + 333 - 17, '訪客賣與 Google 帳號賣：同樣的條件、同樣的手續費與結果', outs)
r = await deal(B, { dia: 40 }, GST, null); ok(r.ok, '訪客可以收禮')

// ── 10. 換裝置（單一操作權）
await db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"off"}}') on conflict (k) do update set v = excluded.v`)
{
    const dev = () => ({ sid: crypto.randomUUID(), ctx: `dev${Math.random().toString(36).slice(2, 7)}.tab${Math.random().toString(36).slice(2, 7)}.ld${Math.random().toString(36).slice(2, 8)}` })
    const d1 = dev(), d2 = dev(), db1 = dev(), c = (u, d, fn, a) => call(u, fn, a, PROD, d.sid, d.ctx)
    await setSave(A, mkSave({ dia: 500, uid: 300, bag: bagOf([{ u: 1, k: G3 }]) })); await setSave(B, mkSave({ dia: 500, uid: 50 })); await db.query(`delete from public.trades where st <> 'done'`)
    await c(A, d1, 'seat_claim', { p_take: true }); await c(B, db1, 'seat_claim', { p_take: true })
    let x = await c(A, d1, 'trade_ask', { p_name: '小華' }); x = await c(B, db1, 'trade_answer', { p_id: x.t.id, p_yes: true })
    x = await c(A, d1, 'trade_set', { p_id: x.t.id, p_ver: x.t.ver, p_dia: 100, p_items: [1], p_stk: {} }); const tt = x.t
    const k = async (u, d, s) => c(u, d, 'trade_ok', { p_id: tt.id, p_ver: tt.ver, p_step: s, p_rev: (await sv(u)).rev })
    await k(A, d1, 1); await k(B, db1, 1); await k(A, d1, 2)
    await c(A, d2, 'seat_claim', { p_take: true })
    x = await k(A, d1, 2); ok(x._err && x.message === 'moved', '被取代的裝置：不能再操作交易', x)
    x = await c(A, d1, 'trade_state', { p_id: tt.id }); ok(x._err && x.message === 'moved', '被取代的裝置：不能再回報「還在」', x)
    x = await unchanged('舊裝置確認之後換裝置', [A, B], () => k(B, db1, 2)); ok(x.reason === 'moved' && x.t.st === 'open' && !x.t.mk && !x.t.yk, '舊裝置按下的確認不算數：雙方重新確認', x)
    x = await c(A, d2, 'trade_state', {}); ok(x.t && x.t.id === tt.id, '新裝置接手同一筆交易', x.t)
}
await db.query(`delete from public.game_config where k = 'seat'`)

// ── 11. 出征、暫停、停權
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [A])
t = await open(A, B); r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const rs = r
r = await call(B, 'trade_state', { p_id: t.id }); ok((rs.run || rs.id || rs.ok) && r.t.st === 'cancel' && r.t.why === 'battle', '其中一方出征：交易自動取消', { rs: Object.keys(rs), t: r.t })
t = await open(A, B); t = (await set(A, t, { dia: 50 })).t; await okk(A, t, 1); await okk(B, t, 1); await okk(A, t, 2)
const ops = (o) => db.query(`insert into public.game_config (k, v) values ('ops', $1::jsonb) on conflict (k) do update set v = excluded.v`, [JSON.stringify(o)])
await ops({ prod: { pause: ['trade'] } })
r = await unchanged('交易暫停中', [A, B], () => okk(B, t, 2)); ok(r.reason === 'ops', 'GM 暫停交易：不能確認', r)
r = await ask(D, E); ok(r.reason === 'ops', 'GM 暫停交易：不能提出邀請', r)
r = await call(A, 'trade_state'); ok(r.ops === true && r.t && r.t.id === t.id, '暫停時仍然查得到目前的交易', r)
r = await call(A, 'trade_cancel', { p_id: t.id }); ok(r.ok, '暫停時可以取消', r)
await ops({})
t = await open(A, B); t = (await set(A, t, { dia: 50 })).t; await okk(A, t, 1); await okk(B, t, 1); await okk(A, t, 2)
await db.query(`update public.profiles set banned = true where id = $1`, [A])
r = await unchanged('對方被停權', [A, B], () => okk(B, t, 2)); ok(r.reason === 'closed' && r.t.st === 'cancel', '對方在確認之後被停權：不成立', r)
await db.query(`update public.profiles set banned = false where id = $1`, [A])

// ── 12. 異常標記（只標記，不擋、不處分）
await db.query(`delete from public.trades where true`); await db.query(`delete from public.asset_flags where true`)
await setSave(A, mkSave({ dia: 90000, uid: 300, bag: bagOf([1, 2, 3, 4].map((u) => ({ u, k: G4, e: u === 1 ? 10 : 0 })).concat([{ u: 9, k: W }, { u: 10, k: W }])) })); await setSave(B, mkSave({ dia: 90000, uid: 50 }))
const flags = () => qa(`select user_id, kind, sev, dkey, detail from public.asset_flags where kind like 'trade_%' order by id`)
await deal(A, { items: [1] }, B, { dia: 5000 }); ok((await flags()).length === 0, '合理價格：不標記', await flags())
await deal(A, { items: [2] }, B, { dia: 20 }); let f = await flags(); ok(f.length === 1 && f[0].kind === 'trade_cheap' && f[0].user_id === A && f[0].sev === 2 && f[0].detail.back === 20 && f[0].detail.ref === 1000, '低價轉讓紅裝：標記給出的一方', f)
await deal(A, { items: [9] }, B, null); ok((await flags()).length === 1, '送白裝：不標記')
await deal(A, { items: [3] }, B, null); f = await flags(); ok(f.filter((x) => x.kind === 'trade_cheap').length === 2 && f.some((x) => x.kind === 'trade_oneway' && x.user_id === A && x.detail.to === B && x.detail.n === 3), '同一對帳號反覆單向轉移 3 次：標記', f.map((x) => x.kind))
await deal(A, { dia: 25000 }, B, { dia: 2 }); ok((await flags()).some((x) => x.kind === 'trade_big' && x.sev === 2), '大額鑽石：標記')
for (const u of [D, E]) { await setSave(u, mkSave({ uid: 20, bag: bagOf([{ u: 1, k: G3 }]) })); await deal(u, { items: [1] }, B, null) }
f = (await flags()).find((x) => x.kind === 'trade_funnel'); ok(f && f.user_id === B && f.detail.n === 3 && f.detail.from.length === 3, '短時間從 3 個帳號集中到同一帳號：標記收下的一方', f)
ok(!(await qa(`select 1 from public.profiles where banned`)).length, '只標記，沒有任何帳號被處分')

// ── 13. GM 查核、履歷、回收、資產檢查
r = await call(A, 'gm_trades'); ok(r._err === 403, '一般玩家不能查交易紀錄', r)
r = await call(GM, 'gm_trades'); ok(r.rows.length === 7 && r.sum.n === 7 && r.sum.gift === 4 && r.rows[0].an && r.rows[0].res.a, 'GM 交易紀錄：雙方、內容、手續費、時間與 7 天合計', { n: r.rows.length, sum: r.sum })
r = await call(GM, 'gm_trades', { p_kind: 'gift' }); ok(r.rows.length === 4 && r.rows.every((x) => x.gift), '只看贈送'); r = await call(GM, 'gm_trades', { p_kind: 'low' }); ok(r.rows.length === 2, '只看單向低價', r.rows.length)
r = await call(GM, 'gm_trades', { p_kind: 'flag' }); ok(r.rows.length === 5 && r.rows.every((x) => x.flag), '只看有標記的', r.rows.length); r = await call(GM, 'gm_trades', { p_user: D }); ok(r.rows.length === 1, '只看某位玩家')
r = await call(GM, 'gm_trades', { p_user: A, p_with: B }); ok(r.rows.length === 5, '只看某一對帳號')
r = await call(GM, 'gm_player', { p_user: B }); ok(Array.isArray(r.xfers) && r.xfers.length === 7, '玩家檔案：即時交易與贈送', r.xfers && r.xfers.length)
const hot = (await sv(B)).data.bag.find((o) => o && o.k === G4 && o.e === 10)
await setSave(E, mkSave({ dia: 9000, uid: 700 })); await deal(B, { items: [hot.u] }, E, { dia: 6000 })
const eu = (await sv(E)).data.bag.find((o) => o && o.k === G4).u
r = await call(GM, 'gm_asset_log', { p_user: B, p_u: hot.u }); ok(r.some((x) => x.hop === 1 && x.who === A) && r.some((x) => x.hop === 0 && x.ev === 'trade_in') && r.some((x) => x.hop === -1 && x.who === E && x.u === eu), '裝備履歷：往前追到前一手、往後追到現在的持有人', r.map((x) => x.hop + ':' + x.ev))
r = await call(GM, 'gm_assets', { p_user: E }); ok(r.items.find((x) => x.u === eu).src === 'trade_in', '玩家資產：取得來源顯示為即時交易')
// 攤位保管中的裝備：回收得到；資產檢查認得
await db.query(`update public.game_config set v = v || '{"exec":"all"}'::jsonb where k = 'assets'`)
const stall = async (u, items) => call(u, 'stall_open', { p_name: '測試小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: items, p_rev: (await sv(u)).rev, p_cur: 'dia' })
r = await call(GM, 'gm_recall_create', { p_title: '交易後回收', p_reason: '測試', p_filter: { q: [4], user: E, src: ['trade_in'] }, p_comp: {}, p_mail: {} }); const case1 = r.id
ok(r.ok || r.id, '已交易的裝備：可以從現在的持有人建立回收案件（來源＝即時交易）', r)
r = await stall(E, [{ u: eu, price: 3000 }]); ok(r.ok, '案件建立後（未凍結）上架', r); const sid = r.stall
r = await call(GM, 'gm_recall_preview', { p_filter: { q: [4], user: E }, p_comp: {} }); ok(r.items.length === 1 && r.items[0].loc === 'stall' && r.items[0].u === eu, '回收搜尋：找得到攤位保管中的裝備', r.items)
r = await call(GM, 'gm_recall_exec', { p_id: case1, p_confirm: 'RECALL ' + case1 })
const sit = await q1(`select state from public.stall_items where stall_id = $1`, [sid]), sst = await q1(`select left_n, closed_at, close_why from public.stalls where id = $1`, [sid])
ok(r.ok && sit.state === 'back' && sst.left_n === 0 && sst.close_why === 'recall' && !(await sv(E)).data.bag.some((o) => o && o.k === G4), '執行回收：從攤位收走、不寄回、攤位收掉', { r, sit, sst })
await db.query(`update public.stalls set expires_at = now() - interval '1 hour' where id = $1`, [sid]); await call(GM, 'gm_scan'); ok(!(await qa(`select 1 from public.mails where user_id = $1 and items @> $2::jsonb`, [E, JSON.stringify([{ k: G4 }])])).length, '回收之後不會再寄回給攤主')
// 資產檢查：正常交易不誤報；同一件同時存在兩邊會被抓到
await db.query(`delete from public.asset_flags where true`); await db.query(`insert into public.mails (user_id, title, body, sender, items, kind, claimed_at) select id, 'x', 'x', 'x', '[{"k":"dia","n":200000}]', 'gm', now() from public.profiles`)
await call(GM, 'gm_scan'); f = await qa(`select kind, user_id, detail from public.asset_flags where kind in ('moved_dup', 'stall_dup', 'stall_stuck', 'dia_mismatch')`); ok(f.length === 0, '資產檢查：正常交易與擺攤之後沒有誤報', f)
{
    const old = JSON.parse(JSON.stringify((await sv(A)).data)); old.bag[20] = { u: 2, k: G4 }; await setSave(A, old) // 模擬：交易出去的那一件又出現在原主的存檔
    await setSave(B, { ...(await sv(B)).data, bag: bagOf([{ u: 900, k: G3 }]) }); r = await stall(B, [{ u: 900, price: 500 }]); const b9 = (await sv(B)).data; b9.bag[3] = { u: 900, k: G3 }; await setSave(B, b9)
    await db.query(`update public.stalls set expires_at = now() - interval '2 hours' where id = $1`, [r.stall])
    const ck = await qa(`select user_id, kind, sev, detail from public._asset_check()`)
    ok(ck.some((x) => x.kind === 'moved_dup' && x.user_id === A && x.detail.u === 2), '交易出去的裝備還在原主存檔：標記'); ok(ck.some((x) => x.kind === 'stall_dup' && x.user_id === B && x.detail.u === 900), '攤位保管中的裝備同時在存檔裡：標記'); ok(ck.some((x) => x.kind === 'stall_stuck' && x.user_id === B), '到期太久沒收的攤位：標記')
}
{   // 鑽石：交易收入算合法來源，憑空多出來的才標記
    await db.query(`delete from public.mails where user_id = $1`, [GST]); await db.query(`delete from public.dia_log where user_id = $1`, [GST]); await setSave(GST, mkSave({ dia: 0, uid: 9, bag: bagOf([{ u: 1, k: G3 }]) })); await db.query(`delete from public.dia_log where user_id = $1`, [GST])
    await setSave(D, mkSave({ dia: 500, uid: 9 })); await deal(GST, { items: [1] }, D, { dia: 400 })
    let ck = (await qa(`select detail from public._asset_check() where user_id = $1 and kind = 'dia_mismatch'`, [GST])); ok(ck.length === 0 && (await sv(GST)).data.dia === 380, '交易得到的鑽石算合法來源：不誤報', ck)
    await setSave(GST, { ...(await sv(GST)).data, dia: 9999 }); ck = (await qa(`select detail from public._asset_check() where user_id = $1 and kind = 'dia_mismatch'`, [GST])); ok(ck.length === 1, '多出來的鑽石：標記', ck)
}

// ── 14. 經濟統計與營運數據
const ec = Object.fromEntries((await qa(`select m, public._econ_kind(m) as kind, sum(v)::float as v from public.econ_daily where m like 'dia_%' or m like 'trade_%' group by 1, 2`)).map((x) => [x.m, [x.kind, x.v]]))
const T7 = await q1(`select sum((ao ->> 'dia')::numeric + (bo ->> 'dia')::numeric)::float as d from public.trades where st = 'done'`)
ok(ec['dia_out:trade'][0] === 'dia_xfer' && ec['dia_in:trade'][0] === 'dia_xfer' && ec['dia_fee:trade'][0] === 'dia_sink' && ec['dia_out:trade'][1] === ec['dia_in:trade'][1] + ec['dia_fee:trade'][1] && ec['trade_n'], '每日彙總：付出＝收到＋手續費；手續費算回收、其餘算玩家之間流通', ec)
ok(!(await qa(`select 1 from public.econ_daily where m like 'gold_%trade%'`)).length, '即時交易不產生任何金幣統計', T7)
r = await call(GM, 'gm_overview'); ok(r.market && r.market.xfer_24h.n > 0 && 'dia' in r.market.sold_24h, 'GM 總覽：24 小時交易與鑽石成交', r.market)
r = await call(GM, 'gm_ops_get'); ok(r.rules.trade && r.rules.trade.ow_n === 3 && r.rules.stall.lo3 === 100, 'GM 規則：交易與擺攤門檻', r.rules)
r = await call(GM, 'gm_rule_set', { p_k: 'trade', p_patch: { ow_n: 5 }, p_reason: '調整交易監控門檻' }); ok(r.ok && (await q1(`select v -> 'ow_n' as x from public.game_config where k = 'trade'`)).x === 5, 'GM 可以調整監控門檻', r)
r = await call(GM, 'gm_rule_set', { p_k: 'trade', p_patch: { fee: 0 }, p_reason: '調整交易監控門檻' }); ok(!r.ok && (await q1(`select v -> 'fee' as x from public.game_config where k = 'trade'`)).x === 5, '手續費不在監控門檻的調整範圍', r)
const op = (await q1(`select public.ops_snapshot() as o`)).o; ok(op.trades && op.trades.n > 0 && Array.isArray(op.econ_dia) && !(op.econ || []).some((x) => /^dia_/.test(x[1])), '營運快照：鑽石另外列，不混進金幣口徑', op.trades)
const sc = (await q1(`select public._season_scope() as o`)).o; ok(!(sc.unknown || []).length && JSON.stringify(sc).includes('trades'), '重置範圍有涵蓋交易資料表', sc.unknown)

// ── 15. 手續費改成付款方負擔（待裁定的另一種設定）也守恆
await cfgSet({ fee_by: 'buyer' }); await setSave(D, mkSave({ dia: 105, uid: 9 })); await setSave(E, mkSave({ uid: 9 }))
r = await deal(D, { dia: 101 }, E, null); ok(r.reason === 'dia', '付款方負擔：連手續費不夠付就不成立', r)
s0 = await snap(); r = await deal(D, { dia: 100 }, E, null); ok(r.ok && (await sv(D)).data.dia === 0 && (await sv(E)).data.dia === 100 && same(s0, await snap()), '付款方負擔：付 105、對方收到 100')
await cfgSet({ fee_by: 'seller' })
// 直接呼叫內部函式
for (const fn of ['_tr_settle', '_tr_live', '_tr_take']) { const x = await call(A, fn, {}); ok(x._err, `內部函式 ${fn} 不能由玩家呼叫`) }

console.log(`\n${n - fails}/${n} 通過${fails ? `，${fails} 失敗` : ''}`)
process.exit(fails ? 1 : 0)
