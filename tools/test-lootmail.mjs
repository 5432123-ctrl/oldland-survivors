// v1.4.6 戰利品寄存信（背包放不下的戰利品寄到信箱，48 小時內領取）的伺服器測試：PGlite＋正式的 schema.sql＋loot.sql
//   node tools/test-lootmail.mjs
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const cnt = (d, k) => [...(d.bag || []), ...(d.box || []), ...(d.wh || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const gear = (q) => Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].cls)
const [W, G2, G3, G4] = [gear(0), gear(2), gear(3), gear(4)]
const fullBag = (keep = 0, k = W) => Array(C.bag).fill(0).map((_, i) => (i < C.bag - keep ? { u: i + 1, k } : null))
const mails = async (u) => (await db.query(`select * from public.mails where user_id = $1 order by id`, [u])).rows
const alog = async (u, ev) => (await db.query(`select ev, k, u, ref from public.asset_log where user_id = $1 and ev = $2 order by id`, [u, ev])).rows
// 一場已打完的副本：直接寫好伺服器記錄的戰利品 [k, n, 來源 0 掉落／1 小瑪莉]
const mkRun = async (u, loot, { stones = 0, lords = 1 } = {}) => {
    const r = await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '700 seconds', lords = $3, stones = $4, loot = $2 where id = $1`, [r.run, JSON.stringify(loot), lords, stones])
    return r.run
}
const settle = async (u, run, won = true) => { const s = await getSave(u); return call(u, 'run_settle', { p_run: run, p_rev: s.rev, p_t: 600, p_gold: 50, p_kills: 30, p_won: won, p_hp50: false, p_king: false, p_first: false }) }
const claim = async (u, ids) => { const s = await getSave(u); return call(u, 'mail_claim', { p_ids: ids, p_rev: s.rev }) }

const A = await user('a@x'), B = await user('b@x'), GM = await user('gm@x')
for (const u of [A, B, GM]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])

// 1. 背包有空間：正常放進背包、不寄信
await setSave(A, mkSave())
let r = await settle(A, await mkRun(A, [[G3, 1, 0], ['stone', 3, 0]]))
ok(r.ok && !r.sum.mail && cnt(r.data, G3) === 1 && (await mails(A)).length === 0, '背包有空間：正常取得、不寄信', r.sum)

// 2. 背包全滿：藍／紫／紅裝與強化石全部寄到信箱，一封信、不進暫存箱、不折成金幣
await setSave(A, mkSave({ bag: fullBag(), uid: 500, gold: 1000 }))
let run = await mkRun(A, [[G2, 1, 0], [G3, 1, 0], [G4, 1, 1], ['stone', 5, 0]], { stones: 2 })
r = await settle(A, run)
let M = await mails(A)
ok(r.ok && M.length === 1 && M[0].kind === 'loot' && r.sum.mail && r.sum.mail.id === M[0].id, '背包全滿：一場的溢出合併成一封寄存信', { sum: r.sum, n: M.length })
ok(!r.sum.sold && !r.sum.boxed && r.data.box.length === 0, '不再進暫存箱、不再自動出售', r.sum)
ok(r.data.gold === 1000 + r.sum.gold + r.sum.clear + r.sum.first, '金幣照原本方式入帳（沒有出售所得）', [r.data.gold, r.sum])
const its = M[0].items
ok([G2, G3, G4].every((k) => its.some((x) => x.k === k && x.n === 1 && Number.isInteger(x.u))), '藍裝／紫裝／紅裝都在信裡，各帶實體編號 u', its)
ok(its.find((x) => x.k === 'stone').n === 5 + 2 + (C.dg.goblin.sc ? +[].concat(C.dg.goblin.sc)[0] : 0) || its.find((x) => x.k === 'stone').n >= 7, '強化石（掉落＋結算）合併成一格附件', its)
const us = its.filter((x) => x.u).map((x) => x.u)
ok(new Set(us).size === us.length && us.every((u) => u > 500 && u <= r.data.uid), '實體編號不重複、不超過存檔配號（不會被判成異常）', { us, uid: r.data.uid })
ok(Math.abs(new Date(M[0].expires_at) - Date.now() - 48 * 3600e3) < 60e3, '期限 = 寄出後 48 小時', M[0].expires_at)
const dl = await alog(A, 'drop'), wl = await alog(A, 'wheel')
ok(dl.filter((x) => x.ref && x.ref.mail === M[0].id).length === 2 && wl.some((x) => x.k === G4 && x.ref.mail === M[0].id), '履歷：取得事件照記，標上寄存信編號', { dl, wl })
const bcs = (await db.query(`select * from public.world_bc where ukey like $1`, ['w:' + run + '%'])).rows
ok(bcs.length === 1 && bcs[0].data.k === G4, '小瑪莉紅裝：取得當下世界廣播一次（寄到信箱也公告）', bcs)

// 3. 重複結算：不會再寄、不會複製
r = await settle(A, run)
ok(r.reason === 'done' && (await mails(A)).length === 1, '重送結算：已結算，不重複寄信', r)

// 4. 部分堆疊：背包只剩強化石的堆疊空間 → 先補滿堆疊、只寄剩下的
const stk = C.stack.stone
await setSave(A, mkSave({ bag: [...fullBag(1).slice(0, -1), { u: 900, k: 'stone', n: stk - 4 }], uid: 900 }))
r = await settle(A, await mkRun(A, [['stone', 10, 0]], { stones: 0 }))
M = await mails(A)
const st = r.sum.stones + 10
ok(r.ok && cnt(r.data, 'stone') === stk && M[1].items.length === 1 && M[1].items[0].k === 'stone' && M[1].items[0].n === st - 4, `部分堆疊：先補滿背包的 ${stk} 個，剩下 ${st - 4} 個寄出`, { bag: cnt(r.data, 'stone'), mail: M[1].items })

// 5. 陣亡、撤退（won = false）與補領（run_claim）一樣寄到信箱
await setSave(A, mkSave({ bag: fullBag(), uid: 1000 }))
r = await settle(A, await mkRun(A, [[G3, 1, 0]], { lords: 0 }), false)
ok(r.ok && !r.sum.won && r.sum.mail && r.sum.mail.items[0].k === G3, '陣亡／撤退結算：溢出的裝備寄到信箱', r.sum)
await mkRun(A, [[G2, 1, 0], [G3, 1, 1]])
let s = await getSave(A)
r = await call(A, 'run_claim', { p_rev: s.rev })
M = await mails(A)
ok(r.ok && r.n === 1 && r.mailed === 1 && M.at(-1).items.some((x) => x.k === G2) && M.at(-1).items.some((x) => x.k === G3), '補領（關掉網頁沒結算）：放不下的一樣寄到信箱', { r: { n: r.n, mailed: r.mailed }, items: M.at(-1).items })

// 6. 領取：背包全滿 → 附件全部保留；空出 1 格 → 只領 1 件，其餘留在信裡、期限不變
const big = M[1 + 1] // 第 3 封：陣亡那場（1 件紫裝）
const multi = M.at(-1) // 補領那封：2 件
await setSave(A, mkSave({ bag: fullBag(), uid: 2000 }))
r = await claim(A, [multi.id])
let mm = (await mails(A)).find((x) => x.id === multi.id)
const n0 = multi.items.length
ok(r.ok === false && r.reason === 'room' && mm.items.length === n0 && !mm.claimed_at, '背包不足：不領、附件不消耗', { r, items: mm.items })
s = await getSave(A); s.data.bag[0] = null; await setSave(A, s.data)
r = await claim(A, [multi.id])
mm = (await mails(A)).find((x) => x.id === multi.id)
s = await getSave(A)
const got1 = r.got && r.got[0].items[0]
ok(r.ok && r.got.length === 1 && r.got[0].items.length === 1 && mm.items.length === n0 - 1 && !mm.claimed_at && +new Date(mm.expires_at) === +new Date(multi.expires_at), '空出 1 格：只領 1 件，其餘留在信裡、期限不變', { got: r.got, left: mm.items })
ok(s.data.bag[0] && s.data.bag[0].u === got1.u && s.data.bag[0].k === got1.k && cnt(s.data, got1.k) === 1, '領到的裝備保留原本的實體編號', s.data.bag[0])
const ml = await alog(A, 'mail')
ok(ml.some((x) => x.u === got1.u && x.ref.loot && x.ref.mail === multi.id), '履歷：領取記 mail（同一個實體編號）', ml)
r = await claim(A, [multi.id]); mm = (await mails(A)).find((x) => x.id === multi.id)
ok(r.ok === false && r.reason === 'room' && mm.items.length === n0 - 1, '重送領取（背包又滿）：不重複發放、附件仍保留', r)
s = await getSave(A); s.data.bag[1] = null; s.data.bag[2] = null; await setSave(A, s.data)
r = await claim(A, [multi.id]); mm = (await mails(A)).find((x) => x.id === multi.id)
s = await getSave(A)
ok(r.ok && mm.claimed_at && mm.items.length === 0 && cnt(s.data, G2) + cnt(s.data, G3) === 2, '再空出位置：剩下的領完，信件變成已領取', { r, mm })
r = await claim(A, [multi.id]); s = await getSave(A)
ok(r.ok === false && r.reason === 'none' && cnt(s.data, G2) + cnt(s.data, G3) === 2, '已領完再領：none，不會複製', r)
const tw = (await db.query(`select count(*)::int n from public.asset_log where user_id = $1 and u = $2`, [A, got1.u])).rows[0].n
ok(tw === 2, '同一件裝備只有「取得」與「領取」兩筆履歷', tw)

// 7. 部分堆疊的領取
await setSave(A, mkSave({ bag: [...fullBag(1).slice(0, -1), { u: 3000, k: 'stone', n: stk - 3 }], uid: 3000 }))
const sm = (await mails(A))[1]
r = await claim(A, [sm.id]); const sm2 = (await mails(A)).find((x) => x.id === sm.id); s = await getSave(A)
ok(r.ok && r.got[0].items[0].n === 3 && sm2.items[0].n === sm.items[0].n - 3 && !sm2.claimed_at && cnt(s.data, 'stone') === stk, '可堆疊的附件：補滿背包堆疊、剩下的數量留在信裡', { got: r.got, left: sm2.items })

// 8. 48 小時期限：逾期不能領、附件被清除並記錄；列表顯示已失效
await setSave(A, mkSave())
await db.query(`update public.mails set expires_at = now() - interval '1 second' where id = $1`, [big.id])
let c = await call(A, 'mail_count', {})
const c0 = (await db.query(`select count(*) filter (where claimed_at is null and jsonb_array_length(items) > 0)::int n from public.mails where user_id = $1`, [A])).rows[0].n
ok(c.unclaimed === c0 - 1, '紅點：逾期（還沒清除）的不算未領', { c, c0 })
r = await claim(A, [big.id]); s = await getSave(A)
const bm = (await mails(A)).find((x) => x.id === big.id)
ok(r.ok === false && r.reason === 'none' && cnt(s.data, G3) === 0, '逾期：不能領（舊版用戶端或重送同樣被拒）', r)
ok(bm.expired_at && bm.items.length === 0 && bm.lost.length === 1 && bm.lost[0].k === G3, '逾期附件被清除，原本內容留存在 lost', bm)
const ex = await alog(A, 'expire'), au = (await db.query(`select * from public.audit_log where action = 'mail_expire' and target = $1`, [A])).rows
ok(ex.some((x) => x.k === G3 && x.u === bm.lost[0].u) && au.length === 1, '履歷 expire＋稽核 mail_expire', { ex, au: au.length })
const L = await call(A, 'mail_list', {}), lr = L.find((x) => x.id === big.id)
ok(lr && lr.kind === 'loot' && lr.exp && lr.expired_at && lr.lost.length === 1 && lr.items.length === 0, '信件列表：顯示期限與已失效的附件', lr)
r = await call(A, 'mail_delete', { p_ids: [big.id] })
ok(r.n === 1, '已失效的寄存信可以刪除', r)
const st0 = await mails(A); await call(A, 'mail_list', {})
ok(JSON.stringify(st0) === JSON.stringify(await mails(A)), '重新整理（再讀一次列表）不會重設期限', null)

// 9. GM 例行整理（gm_upkeep；2026-12-08 起和異常掃描分開）清除所有玩家逾期的寄存信
await setSave(B, mkSave({ bag: fullBag(), uid: 100 }))
await settle(B, await mkRun(B, [[G3, 1, 0]]))
await db.query(`update public.mails set expires_at = now() - interval '1 minute' where user_id = $1`, [B])
r = await call(GM, 'gm_scan', {})
ok(r.ok && !(await mails(B))[0].expired_at, 'GM 異常掃描不再順便清除信件（掃描、整理、清理分開）', r)
r = await call(GM, 'gm_upkeep', {})
ok(r.ok && r.expired === 1 && (await mails(B))[0].expired_at, 'GM 例行整理：清除離線玩家逾期的附件', r)

// 10. 一般 GM 信件不受影響：沒有期限、背包不夠整封不領
r = await call(GM, 'gm_mail_send', { p_target: 'one', p_user: A, p_sender: '', p_title: '補償', p_body: '', p_items: [{ k: G2, n: 2 }, { k: 'gold', n: 10 }] })
const gm = (await mails(A)).at(-1)
ok(r.ok && gm.kind === null && gm.expires_at === null, 'GM 信件：沒有期限、不是寄存信', gm)
await setSave(A, mkSave({ bag: fullBag(1) }))
r = await claim(A, [gm.id]); s = await getSave(A)
ok(r.ok === false && r.reason === 'room' && r.need === 1 && cnt(s.data, G2) === 0, 'GM 信件：背包不夠時照舊整封不領', r)
await db.query(`update public.mails set created_at = now() - interval '30 days' where id = $1`, [gm.id]); await call(A, 'mail_list', {})
ok(!(await mails(A)).find((x) => x.id === gm.id).expired_at, 'GM 信件：放很久也不會失效', null)

// 11. 權限：內部函式不對外
for (const f of ['_loot_put', '_loot_mail', '_mail_expire', '_mail_give_loot']) { r = await rpc(A, f, {}); ok(r.status !== 200, `內部函式 ${f} 不對外`, r.status) }

console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
