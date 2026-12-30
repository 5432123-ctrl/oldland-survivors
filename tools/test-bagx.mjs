// 背包擴充（2026-12-30）的伺服器測試：node tools/test-bagx.mjs
//   第一部分：PGlite（只在記憶體）＋schema.sql＋loot.sql；第二部分：自建拋棄式 PostgreSQL（埠 PGPORT，預設 54641）測真正同時送出的購買。
//   PG=0 只跑第一部分。完全不連任何線上服務。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, BX = C.bagx, PROD = 'prod.400.0', BETA = 'beta.400.0'
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const S = await boot(), { db } = S
const call = async (u, f, a = {}, cl = PROD) => { const r = await S.rpc(u, f, a, cl); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], qa = async (s, a = []) => (await db.query(s, a)).rows
await db.exec(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict';
update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"ask_n":999,"cool":0}'::jsonb where k = 'trade';
update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"},"staff":true,"cur":"dia"}'::jsonb where k = 'stall';
update public.game_config set v = '{"on":{"prod":"all","beta":"all"}}'::jsonb where k = 'gearlock'`)
const gears = (q) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c && !(C.stack || {})[k])
const G0 = gears(0)[0], G2 = gears(2)[0], G3 = gears(3)[0]
const bagOf = (len, a) => { const b = Array(len).fill(null); for (const [i, o] of a) b[i] = o; return b }
const full = (len, u0 = 1000) => bagOf(len, Array.from({ length: len }, (_, i) => [i, { u: u0 + i, k: G2, ...(i % 9 ? { e: i % 9 } : {}), ...(i % 5 ? {} : { lk: 1 }) }]))
const base = (o = {}) => ({ ep: 1, cls: 'knight', gold: 100000, dia: 20000, bag: bagOf(48, []), eq: {}, box: [], wh: [], uid: 5000, gift: { novice: 1 }, meta: {}, job: {}, name: 'x', ...o })
let sq = 0
const mk = async (o = {}, how = 'player') => {
    const id = how === 'guest' ? await S.anon() : await S.user(`bx${++sq}@x`), nm = '勇者' + String.fromCharCode(0x4e00 + ++sq)
    await call(id, 'account_bootstrap'); await call(id, 'save_put', { p_data: base(), p_rev: 0 })
    await db.query('update public.profiles set name = $2, role = $3 where id = $1', [id, nm, how === 'gm' || how === 'tester' ? how : 'player']); await put(id, o); return { id, nm }
}
const put = (u, o) => db.query('update public.saves set data = $2::jsonb, rev = rev + 1 where user_id = $1', [u.id || u, JSON.stringify(base(o))])
const sv = (u) => q1('select data, rev from public.saves where user_id = $1', [u.id])
const buy = async (u, x, cl, rev) => call(u.id, 'shop_buy', { p_k: 'bagx', p_n: x, p_rev: rev ?? (await sv(u)).rev }, cl)
const inv = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter(Boolean)
const tot = (d) => { const t = {}; for (const o of inv(d)) { const k = C.stack[o.k] ? o.k : [o.k, o.u, o.e | 0, o.lk | 0].join(); t[k] = (t[k] || 0) + (o.n || 1) } return JSON.stringify([d.gold, d.dia, d.bagx | 0, Object.keys(t).sort().map((k) => [k, t[k]])]) }
const cap = (x) => Math.min(BX.max, C.bag + BX.add * x), clone = (x) => JSON.parse(JSON.stringify(x)), J = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x)) // 欄位順序不算差異

// ── 1. 設定與連買
ok(BX.dia === 1000 && BX.add === 12 && BX.max === 144 && C.bag === 48, '設定：1,000 鑽石一次 12 格，48 → 144')
{
    const items = full(48); items[3] = { u: 90, k: 'stone', n: 37 }
    const u = await mk({ dia: 8999, bag: items, mb: { stone: 5 }, box: [{ u: 91, k: G3, e: 7 }], wh: [{ u: 92, k: G0 }], uid: 9000 }), bad = []
    for (let x = 1; x <= 8; x++) {
        const a = (await sv(u)).data, r = await buy(u, x), b = await sv(u)
        if (!(r.ok && r.n === x && r.bag === cap(x) && r.price === 1000 && b.data.bagx === x && b.data.dia === a.dia - 1000 && b.data.bag.length === cap(x) && J(b.data.bag.slice(0, 48)) === J(items) && b.data.bag.slice(48).every((o) => o === null)
            && J([b.data.box, b.data.wh, b.data.mb, b.data.uid, b.data.gold]) === J([a.box, a.wh, a.mb, a.uid, a.gold]) && J(r.data) === J(b.data) && r.rev === b.rev)) bad.push([x, r.reason, b.data.bag.length, b.data.dia])
    }
    ok(!bad.length, '背包 48 格全滿時連買 8 次：每次扣 1,000、加 12 格，到 144；原有道具的位置、上鎖、強化、堆疊、綁定數、暫存箱、倉庫都沒變', bad)
    const a = await sv(u), r = await buy(u, 9), r2 = await buy(u, 8), b = await sv(u)
    ok(r.reason === 'bagmax' && r2.reason === 'bagmax' && J(a) === J(b) && b.data.dia === 999, '第 9 次：拒絕（bagmax），鑽石、存檔、版本都不變', [r, r2])
    const L = await qa(`select d, b, a, src, ref from public.dia_log where user_id = $1 and src = 'shop_buy' order by id`, [u.id])
    ok(L.length === 8 && L.every((l, i) => +l.d === -1000 && l.ref && l.ref.bagx === i + 1 && l.ref.to === cap(i + 1)), '鑽石逐筆紀錄 8 筆，註明第幾次與擴充後格數', L.slice(0, 2))
    const A = await qa(`select k, ref from public.asset_log where user_id = $1 and k = 'bagx' order by 1`, [u.id]).catch(async () => qa(`select l.* from public.item_log l where l.user_id = $1 and l.k = 'bagx'`, [u.id]))
    ok(A.length === 8, '資產履歷 8 筆', A.length)
}
// ── 2. 不成立的情況都不扣款
{
    const u = await mk({ dia: 999 }), same = async (m, f, want) => { const a = await sv(u), r = await f(), b = await sv(u); ok((want === '_err' ? r._err : r.reason === want) && J(a) === J(b), m, r) }
    await same('鑽石 999：拒絕（dia）', () => buy(u, 1), 'dia'); await put(u, { dia: 1000 })
    await same('版本不符：拒絕（stale）', () => buy(u, 1, PROD, 1), 'stale')
    await same('次數不是目前＋1（2、0、-1、100、空值）', () => buy(u, 2), 'stale')
    for (const x of [0, -1, 100, 1e9]) { const a = await sv(u), r = await buy(u, x), b = await sv(u); ok(!r.ok && J(a) === J(b), `不合理的次數 ${x}：不成立`, r) }
    const o0 = (await q1(`select v from public.game_config where k = 'ops'`)).v, ops = (o) => db.query(`update public.game_config set v = $1::jsonb where k = 'ops'`, [J(o)])
    await ops({ ...o0, prod: { ...o0.prod, pause: ['shop'] } }); await same('商店暫停中：拒絕（ops）', () => buy(u, 1), 'ops')
    await ops({ ...o0, prod: { ...o0.prod, mode: 'emergency' } }); await same('緊急維護中：拒絕（ops）', () => buy(u, 1), 'ops'); await ops(o0)
    await db.query('update public.profiles set banned = true where id = $1', [u.id]); await same('停權：拒絕', () => buy(u, 1), 'banned'); await db.query('update public.profiles set banned = false where id = $1', [u.id])
    const lc = (await q1(`select v from public.game_config where k = 'loot'`)).v
    await db.exec(`update public.game_config set v = v - 'bagx' where k in ('loot', 'loot_beta')`); await same('伺服器設定還沒有這項商品：拒絕（noitem）', () => buy(u, 1), 'noitem')
    ok((await q1(`select public._bagn(public._cfg(), '{"bagx":3}') as x`)).x === 84, '設定缺少這一段時，已經買過的格數仍然算數'); await db.query(`update public.game_config set v = $1::jsonb where k = 'loot'`, [J(lc)]); await db.query(`update public.game_config set v = $1::jsonb where k = 'loot_beta'`, [J(lc)])
    const r = await buy(u, 1), s = await sv(u); ok(r.ok && s.data.dia === 0 && s.data.bag.length === 60, '剛好 1,000 鑽石：買得起，剩 0')
}
// ── 3. 重送
{
    const u = await mk({ dia: 5000 }), rev = (await sv(u)).rev, R = []
    for (let i = 0; i < 4; i++) R.push(await buy(u, 1, PROD, rev)); let s = await sv(u)
    ok(R[0].ok && R.slice(1).every((r) => r.reason === 'stale') && s.data.dia === 4000 && s.data.bagx === 1, '同一個請求送 4 次：只扣一次', R.map((r) => r.reason || 'ok'))
    const r = await buy(u, 1); s = await sv(u); ok(r.reason === 'stale' && s.data.dia === 4000, '回應沒收到、重新登入拿到新版本後照原本的次數再送：不會多扣', r)
}
// ── 4. GM、測試員、訪客、玩家，正式站與 Beta 站：同一套規則、真的鑽石
for (const [how, cl] of [['gm', PROD], ['tester', BETA], ['gm', BETA], ['guest', PROD], ['player', PROD]]) {
    const u = await mk({ dia: 1500 }, how), r = await buy(u, 1, cl), r2 = await buy(u, 2, cl), s = await sv(u)
    ok(r.ok && r2.reason === 'dia' && s.data.dia === 500 && s.data.bag.length === 60, `${how}（${cl.split('.')[0]}）：扣真的鑽石、擴充真的存檔`, [r.reason, r2.reason])
}
// ── 5. 存檔：重新登入、竄改、舊版頁面
const X8 = (o = {}) => ({ bagx: 8, dia: 777, bag: bagOf(144, [[0, { u: 1, k: G0 }], [47, { u: 2, k: G2, e: 5, lk: 1 }], [48, { u: 3, k: G3, e: 9 }], [60, { u: 4, k: 'stone', n: 44 }], [100, { u: 5, k: 'pot_r', n: 12 }], [143, { u: 6, k: G2, e: 3 }]]), uid: 500, ...o })
// 舊版頁面（?v=382）載入存檔的規則：背包固定 48 格，多的搬到暫存箱後面；暫存箱的東西背包有空位就領回（boxClaim）
const oldLoad = (d, claim) => {
    d = clone(d); const over = d.bag.slice(48).filter(Boolean); d.bag = d.bag.slice(0, 48); while (d.bag.length < 48) d.bag.push(null); d.box = d.box.concat(over)
    if (claim) while (d.box.length) { const o = d.box[0], st = C.stack[o.k]; if (st) { let m = o.n || 1; const room = d.bag.reduce((a, x) => a + (!x ? st : x.k === o.k ? st - (x.n || 1) : 0), 0); if (room < m) break; d.box.shift(); while (m > 0) { const e = d.bag.find((x) => x && x.k === o.k && (x.n || 1) < st); if (e) { const a = Math.min(m, st - (e.n || 1)); e.n = (e.n || 1) + a; m -= a; continue } d.bag[d.bag.indexOf(null)] = { u: ++d.uid, k: o.k, n: m }; m = 0 } } else { const i = d.bag.indexOf(null); if (i < 0) break; d.box.shift(); d.bag[i] = o } }
    return d
}
{
    const u = await mk(X8()), s0 = await sv(u)
    const bs = await call(u.id, 'account_bootstrap'); const got = bs.save || bs; ok(J(bs).includes('"bagx":8') && J((got.data || got).bag || []) !== '[]' || J(bs).includes('"bagx": 8'), '重新登入：拿到 bagx 8 與 144 格', Object.keys(bs))
    let d = clone(s0.data); d.bag[120] = d.bag[48]; d.bag[48] = null; let r = await call(u.id, 'save_put', { p_data: d, p_rev: s0.rev }), s = await sv(u)
    ok(r.ok && !r.fixed && s.data.bag[120].u === 3 && s.data.bag.length === 144 && tot(s.data) === tot(s0.data), '第 2、3 頁搬動後存檔：照收、不修正', r.fixed)
    for (const [m, f] of [['改大（99）', (x) => { x.bagx = 99; x.bag = x.bag.concat(Array(60).fill(null)) }], ['改小（0）、背包截成 48 格', (x) => { x.bagx = 0; x.bag = x.bag.slice(0, 48) }], ['刪掉欄位', (x) => { delete x.bagx }], ['改成字串', (x) => { x.bagx = 'zz' }], ['改成負數', (x) => { x.bagx = -5 }]]) {
        const a = await sv(u); d = clone(a.data); f(d); r = await call(u.id, 'save_put', { p_data: d, p_rev: a.rev }); s = await sv(u)
        ok(r.ok && s.data.bagx === 8 && tot(s.data) === tot(a.data) && s.data.bag.length <= 144, '竄改次數：' + m + ' → 仍是 8 次，道具與鑽石不變', [r.ok, r.reason, s.data.bagx, s.data.bag.length])
    }
    const v = await mk({}), a = await sv(v); d = clone(a.data); d.bagx = 8; d.bag = bagOf(144, []); r = await call(v.id, 'save_put', { p_data: d, p_rev: a.rev }); s = await sv(v)
    ok(r.ok && s.data.bagx === undefined && (await buy(v, 1)).bag === 60, '沒買過的帳號自己加上次數：伺服器拿掉，之後仍從第 1 次買起', [s.data.bagx])
    const w = await S.user('bxnew@x'); await call(w, 'account_bootstrap'); await call(w, 'save_put', { p_data: base({ bagx: 8, bag: bagOf(144, []) }), p_rev: 0 }); s = await sv({ id: w }); ok(!s.data.bagx, '第一份存檔（新角色）帶次數：不採用', s.data.bagx)
}
{
    const u = await mk(X8()), a = await sv(u); let r = await call(u.id, 'save_put', { p_data: oldLoad(a.data), p_rev: a.rev }), s = await sv(u)
    ok(r.ok && !r.fixed && J(s.data.bag) === J(a.data.bag) && J(s.data.box) === J(a.data.box) && s.data.bagx === 8, '舊版頁面存檔（第 49 格以後被搬進暫存箱）：放回原本的格子，一件不少', [r, s.data.box])
    r = await call(u.id, 'save_put', { p_data: oldLoad(s.data, true), p_rev: s.rev }); s = await sv(u); ok(r.ok && tot(s.data) === tot(a.data) && s.data.bagx === 8, '舊版頁面把暫存箱領回前 48 格再存：總數不變', [r.fixed, r.reason])
    // 全滿：背包 144、暫存箱 60（舊頁面的暫存箱變成 156 件）
    const V = await mk({ bagx: 8, bag: full(144), box: Array.from({ length: 60 }, (_, i) => ({ u: 3000 + i, k: G0 })), wh: Array.from({ length: 96 }, (_, i) => ({ u: 4000 + i, k: G2 })), uid: 5000 }); let b = await sv(V)
    for (let i = 0; i < 3; i++) { r = await call(V.id, 'save_put', { p_data: oldLoad((await sv(V)).data), p_rev: (await sv(V)).rev }); s = await sv(V); if (!r.ok || r.fixed || J(s.data.bag) !== J(b.data.bag) || J(s.data.box) !== J(b.data.box)) break }
    ok(r.ok && !r.fixed && J(s.data.bag) === J(b.data.bag) && J(s.data.box) === J(b.data.box), '背包 144、暫存箱 60、倉庫 96 全滿時舊版頁面連存 3 次：完全不變', [r.ok, r.fixed, s.data.bag.filter((x, i) => J(x) !== J(b.data.bag[i])).slice(0, 3), s.data.box.filter((x, i) => J(x) !== J(b.data.box[i])).slice(0, 3)])
    const o = oldLoad(b.data); o.box = o.box.slice(0, 60); r = await call(V.id, 'save_put', { p_data: o, p_rev: s.rev }); s = await sv(V); ok(tot(s.data) === tot(b.data), '舊版頁面把暫存箱截成 60 件（丟掉 96 件）再存：全部補回', [r.ok, r.conflict])
    for (const [m, sql] of [['守恆關閉', `insert into public.game_config (k, v) values ('keep', '"off"') on conflict (k) do update set v = excluded.v`], ['非嚴格模式', `update public.game_config set v = '"off"'::jsonb where k = 'loot_strict'`]]) {
        const k0 = await qa(`select k, v from public.game_config where k in ('keep', 'loot_strict')`); await db.exec(sql)
        const y = await mk(X8()), e = await sv(y); r = await call(y.id, 'save_put', { p_data: { ...oldLoad(e.data), bagx: 0 }, p_rev: e.rev }); s = await sv(y); const f = clone(s.data); f.bagx = 88; const r2 = await call(y.id, 'save_put', { p_data: f, p_rev: s.rev }), t = await sv(y)
        ok(r.ok && J(s.data.bag) === J(e.data.bag) && s.data.bagx === 8 && r2.ok && t.data.bagx === 8, `${m}：舊版頁面存檔後道具與格數都還在，次數改不動`, [r, s.data.bagx, t.data.bagx])
        await db.exec(`delete from public.game_config where k = 'keep'`); for (const c of k0) await db.query(`insert into public.game_config (k, v) values ($1, $2::jsonb) on conflict (k) do update set v = excluded.v`, [c.k, J(c.v)])
    }
    // 存檔大小（上限 131072；瀏覽器關頁前送出的上限是 65536）
    const big = await mk({ bagx: 8, bag: full(144).map((x) => ({ ...x, u: x.u + 1e6, nb: 1, lk: 1, e: 15 })), box: Array.from({ length: 60 }, (_, i) => ({ u: 2e6 + i, k: G2, e: 15, nb: 1, lk: 1 })), wh: Array.from({ length: 96 }, (_, i) => ({ u: 3e6 + i, k: G2, e: 15, nb: 1, lk: 1 })), uid: 4e6 })
    b = await sv(big); const z = Buffer.byteLength(J(b.data)), z2 = +(await q1(`select octet_length(data::text) z from public.saves where user_id = $1`, [big.id])).z, t0 = Date.now(); r = await call(big.id, 'save_put', { p_data: b.data, p_rev: b.rev }); const t1 = Date.now() - t0
    ok(r.ok && z2 < 65536, `背包 144＋暫存箱 60＋倉庫 96 全滿：道具部分 ${z} 位元組（資料庫裡 ${z2}），上限 131,072；存一次 ${t1} 毫秒`)
}
// ── 6. 第 49 格以後的道具在各系統照常可用，總資產守恆
const half = (o = {}) => ({ bagx: 1, bag: [...full(48), ...Array(12).fill(null)], ...o })
{
    let u = await mk(half({ wh: [{ u: 90, k: G3 }, { u: 91, k: 'stone', n: 9 }] })), a = await sv(u), r = await call(u.id, 'wh_move', { p_dir: 'out', p_uids: [90, 91], p_rev: a.rev }), s = await sv(u)
    ok(r.ok && s.data.bag[48].u === 90 && s.data.bag[49].k === 'stone' && s.data.bag.length === 60 && tot(s.data) === tot(a.data), '倉庫取出：前 48 格滿了放到第 49 格', [r.reason, s.data.bag[48]])
    r = await call(u.id, 'wh_move', { p_dir: 'in', p_uids: [90], p_rev: s.rev }); s = await sv(u); ok(r.ok && !s.data.bag[48] && s.data.wh.some((x) => x.u === 90) && tot(s.data) === tot(a.data), '倉庫存入：第 49 格的裝備', r.reason)
    r = await call(u.id, 'shop_buy', { p_k: 'pot_r', p_n: 300, p_rev: s.rev }); s = await sv(u); ok(r.ok && s.data.bag.filter((x) => x && x.k === 'pot_r').reduce((x, o) => x + o.n, 0) === 300 && s.data.bag.length === 60, '商店買藥水：放進擴充的格子', r.reason)
    const f = await mk({ bagx: 1, bag: full(60) }); a = await sv(f); r = await call(f.id, 'shop_buy', { p_k: 'pot_r', p_n: 1, p_rev: a.rev }); ok(r.reason === 'full' && J(a) === J(await sv(f)), '60 格也滿了：不成立、不扣金幣', r)
    const e = await buy(f, 2); s = await sv(f); ok(e.ok && s.data.bag.length === 72 && J(s.data.bag.slice(0, 60)) === J(a.data.bag), '60 格全滿時再擴充：成功，原有 60 件不動', e.reason)
    // 強化第 49 格的裝備、上鎖、賣出
    u = await mk(half({ gold: 1e6 })); a = await sv(u); a.data.bag[50] = { u: 77, k: G0, e: 0 }; a.data.bag[51] = { u: 78, k: 'stone', n: 50 }; a.data.bag[59] = { u: 79, k: G0 }; await put(u, a.data); a = await sv(u)
    r = await call(u.id, 'enhance_item', { p_uid: 77, p_rev: a.rev }); s = await sv(u); ok(r.ok && s.data.bag[50].e === 1 && s.data.bag[51].n < 50 && s.data.bag.length === 60, '強化第 51 格的裝備', r)
    r = await call(u.id, 'gear_lock', { p_uid: 77, p_on: true, p_rev: s.rev }); s = await sv(u); ok(r.ok && s.data.bag[50].lk === 1, '上鎖', r.reason)
    r = await call(u.id, 'shop_sell', { p_uids: [79], p_rev: s.rev }); s = await sv(u); ok(r.ok && !s.data.bag[59] && s.data.bag.length === 60, '賣給班洛', r.reason)
    const m = await mk({ bagx: 8, bag: full(144).map((x) => ({ u: x.u, k: x.k })) }); a = await sv(m); r = await call(m.id, 'shop_sell', { p_uids: a.data.bag.map((x) => x.u), p_rev: a.rev }); s = await sv(m); ok(r.ok && r.n === 144 && s.data.bag.length === 144 && s.data.bag.every((x) => !x), '一次賣出 144 件', [r.reason, r.n])
}
{ // 郵件
    const g = await mk({}, 'gm'), u = await mk(half()), v = await mk({ bagx: 1, bag: full(60) }), its = [{ k: G3, n: 1 }, { k: 'stone', n: 20 }, { k: G0, n: 1 }]
    for (const x of [u, v]) { const r = await call(g.id, 'gm_mail_send', { p_target: 'one', p_user: x.id, p_sender: '', p_title: '測試', p_body: '', p_items: its }); if (r._err) ok(false, '寄信', r) }
    const mid = async (x) => (await q1(`select id from public.mails where user_id = $1 order by id desc limit 1`, [x.id])).id
    let r = await call(u.id, 'mail_claim', { p_ids: [+(await mid(u))], p_rev: (await sv(u)).rev }), s = await sv(u); ok(r.ok && s.data.bag.slice(48).filter(Boolean).length === 3 && s.data.box.length === 0, '郵件：前 48 格滿，附件放進第 49 格以後', [r.reason, r.need])
    r = await call(v.id, 'mail_claim', { p_ids: [+(await mid(v))], p_rev: (await sv(v)).rev }); s = await sv(v); ok(!r.ok && J(s.data.bag) === J(full(60)) && !s.data.box.length, '郵件：60 格都滿 → 不領、不進暫存箱', r)
    // 戰利品寄存信（部分領取）
    const w = await mk({ bagx: 1, bag: bagOf(60, Array.from({ length: 58 }, (_, i) => [i, { u: 1000 + i, k: G2 }])) }); await db.query(`insert into public.mails (user_id, to_name, sender, title, body, items, kind, expires_at) values ($1, 'x', '驛站', 't', '', $2::jsonb, 'loot', now() + interval '1 day')`, [w.id, J([{ k: G3, n: 1, u: 901 }, { k: G3, n: 1, u: 902 }, { k: G3, n: 1, u: 903 }])])
    r = await call(w.id, 'mail_claim', { p_ids: [+(await mid(w))], p_rev: (await sv(w)).rev }); s = await sv(w); ok(s.data.bag.filter(Boolean).length === 60 && s.data.bag.length === 60, '戰利品寄存信：剩 2 格就領 2 件，其餘留在信裡', r)
}
{ // 出征結算
    const go = async (o) => { const u = await mk(o), r = await call(u.id, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); if (!r.ok) { ok(false, 'run_start', r); return }
        await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [r.run]); await db.query(`update public.runs set loot = $2::jsonb where id = $1`, [r.run, J([[G3, 1, 0], [G0, 1, 0], [G2, 1, 0]])]).catch((e) => ok(false, '寫入戰利品', String(e)))
        const z = await call(u.id, 'run_settle', { p_run: r.run, p_rev: (await sv(u)).rev, p_t: 380, p_gold: 10, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'dead' }); return { z, s: await sv(u), u } }
    const cols = (await qa(`select column_name c, data_type t from information_schema.columns where table_name = 'runs' and table_schema = 'public'`)).map((x) => x.c)
    if (cols.includes('loot')) { const a = await go(half()); ok(a && a.z.ok && a.s.data.bag.length === 60 && a.s.data.bag.slice(48).filter(Boolean).length >= 3, '出征結算：戰利品放進第 49 格以後，不寄信', a && [a.z, a.s.data.bag.slice(48)]) } else console.log('· runs 欄位', cols.join())
}
{ // 交易與擺攤
    const A = await mk({ bagx: 1, dia: 5000, bag: bagOf(60, [[55, { u: 21, k: G3, e: 4 }], [56, { u: 22, k: 'stone', n: 30 }]]) }), B = await mk(half({ dia: 5000 })), sum = async () => { const x = (await sv(A)).data, y = (await sv(B)).data; return [x.dia + y.dia, J([...inv(x), ...inv(y)].map((o) => [o.k, o.e | 0, C.stack[o.k] ? 0 : 1, C.stack[o.k] ? o.n : 0]).sort())].join() }
    const t0 = await sum(); let r = await call(A.id, 'trade_ask', { p_name: B.nm }); let t = (await call(B.id, 'trade_answer', { p_id: r.t && r.t.id, p_yes: true })).t
    r = await call(A.id, 'trade_set', { p_id: t.id, p_ver: t.ver, p_dia: 0, p_items: [21], p_stk: { stone: 30 } }); t = r.t; const okk = async (u, st) => call(u.id, 'trade_ok', { p_id: t.id, p_ver: t.ver, p_step: st, p_rev: (await sv(u)).rev })
    for (const [u, st] of [[A, 1], [B, 1], [A, 2], [B, 2]]) r = await okk(u, st)
    const s = await sv(B), a = await sv(A); ok(r.ok && s.data.bag[48] && s.data.bag.slice(48).filter(Boolean).length === 2 && !a.data.bag[55] && a.data.bag.length === 60 && (await sum()) === t0, '交易：從第 56 格給出，對方收進第 49 格以後，雙方總數不變', [r.reason, s.data.bag.slice(48, 51)])
    const u21 = s.data.bag.slice(48).find((x) => x && x.k === G3).u; await call(B.id, 'save_put', { p_data: s.data, p_rev: s.rev })
    r = await call(B.id, 'stall_open', { p_rev: (await sv(B)).rev, p_name: '測試攤位', p_x: 1104, p_y: 872, p_tint: 0, p_items: [{ u: u21, price: 300 }], p_cur: 'dia' }); ok(r.ok && !(await sv(B)).data.bag.some((x) => x && x.u === u21), '擺攤：第 49 格的裝備上架', r)
    const it = await q1(`select id, price from public.stall_items order by id desc limit 1`), D = await mk(half({ dia: 1000 })), F = await mk({ bagx: 1, bag: full(60), dia: 1000 })
    r = await call(F.id, 'stall_buy', { p_item: +it.id, p_price: 300, p_rev: (await sv(F)).rev, p_cur: 'dia' }); ok(r.reason === 'full' && (await sv(F)).data.dia === 1000, '擺攤購買：60 格都滿 → 不成立、不扣鑽石', r)
    r = await call(D.id, 'stall_buy', { p_item: +it.id, p_price: 300, p_rev: (await sv(D)).rev, p_cur: 'dia' }); const d = await sv(D); ok(r.ok && d.data.bag[48].k === G3 && d.data.bag[48].e === 4 && d.data.dia === 700, '擺攤購買：放進第 49 格', r)
}
{ // 轉職收回裝備（_eq_fix）、新手禮包
    const wr = Object.keys(C.items).find((k) => C.items[k].c === 'mage' && /weapon|staff/.test(J(C.items[k]) + k)) || Object.keys(C.items).find((k) => C.items[k].c === 'mage')
    const r = (await q1(`select public._eq_fix($1::jsonb, public._cfg()) r`, [J(base({ ...half(), cls: 'knight', eq: { weapon: { u: 7, k: wr } } }))])).r; ok(r.n === 0 || (r.d.bag[48] && r.d.bag[48].u === 7), '穿不上的裝備收回背包：用到第 49 格', [wr, r.n, r.d.bag[48]])
    const i = (await q1(`select public._bag_add($1::jsonb, $2, 20, public._cfg()) r`, [J(base(half())), G0])).r; ok(i.d.bag.length === 60 && i.d.box.length === 8, '_bag_add：先放滿 60 格，其餘才進暫存箱', [i.d.bag.length, i.d.box.length])
}
// ── 7. 重置後回到 48 格
{
    const u = await mk(X8()); await db.query(`select public._season_reset('RESET EPOCH 1') as r`); await call(u.id, 'account_bootstrap'); const r = await call(u.id, 'save_put', { p_data: { ...X8(), ...base(), ep: 2, bagx: 8, bag: bagOf(144, []) }, p_rev: 0 }), s = await sv(u)
    ok(r.ok && s && !s.data.bagx && (s.data.bag || []).length <= 48, '全服重置後：新角色沒有擴充次數，回到 48 格', [r, s && s.data.bagx])
}
for (const f of ['_bagx(jsonb)', '_bagn(jsonb,jsonb)', '_bag_back(jsonb,jsonb,integer)']) for (const role of ['anon', 'authenticated']) if ((await q1(`select has_function_privilege($1, $2, 'execute') h`, [role, 'public.' + f])).h) ok(false, `${role} 不該能呼叫 ${f}`)

// ── 8. 真正同時送出（獨立連線）
if (process.env.PG !== '0') {
    const BIN = process.env.PGBIN || 'C:/Program Files/Common Files/Reallusion/PostgreSQL/bin', PORT = process.env.PGPORT || '54641', DATA = path.join(os.tmpdir(), 'ol-bagx-pg-' + PORT)
    if (fs.existsSync(DATA)) { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); fs.rmSync(DATA, { recursive: true, force: true }) }
    let z = spawnSync(BIN + '/initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { encoding: 'utf8' }); if (z.status !== 0) throw new Error('initdb：' + z.stderr)
    z = spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c max_connections=80 -c allow_system_table_mods=on -c deadlock_timeout=300ms`, '-l', path.join(DATA, 'log.txt'), '-w', 'start'], { stdio: 'ignore' }); if (z.status !== 0) throw new Error('pg_ctl start 失敗')
    try {
        const run = (sql) => new Promise((res) => { const p = spawn(BIN + '/psql', ['-h', 'localhost', '-p', PORT, '-U', 'postgres', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } }), o = [], e = []; p.stdout.on('data', (d) => o.push(d)); p.stderr.on('data', (d) => e.push(d)); p.stdin.on('error', () => {}); p.on('close', () => res({ out: Buffer.concat(o).toString('utf8').replace(/\r/g, ''), err: Buffer.concat(e).toString('utf8') })); p.stdin.end(sql) })
        const q = async (sql) => { const r = await run(sql); if (r.err.includes('ERROR')) throw new Error(r.err.split('\n').filter((l) => /ERROR|LINE|CONTEXT/.test(l)).join('\n').slice(0, 900)); return r.out.trim() }
        const fix10 = (s) => s.replace(/execute function /g, 'execute procedure ').replace(/language sql volatile set search_path = '' as \$\$ select set_config\((.*)\) \$\$;/g, (m, a) => `language plpgsql volatile set search_path = '' as $$ begin perform set_config(${a}); end $$;`).replace(/ as materialized \(/g, ' as (') // PostgreSQL 10 的寫法
        await q(`create schema ext; create extension if not exists pgcrypto schema ext;
create function pg_catalog.sha256(bytea) returns bytea language sql immutable as $$ select ext.digest($1, 'sha256') $$;
create function pg_catalog.hashtextextended(text, bigint) returns bigint language sql immutable as $$ select ('x' || substr(md5($1 || $2), 1, 16))::bit(64)::bigint $$;
create function pg_catalog.gen_random_uuid() returns uuid language sql volatile as $$ select ext.gen_random_uuid() $$;
create role anon nologin; create role authenticated nologin; create role service_role nologin; create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`)
        const sch = fix10(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')); await q(sch); await q(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')); await q(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
        const lit = (v) => (typeof v === 'number' ? String(v) : `'${(typeof v === 'string' ? v : J(v)).replace(/'/g, "''")}'`)
        const rpc = async (uid, fn, args) => { const r = await run(`begin; select set_config('request.jwt.sub', ${lit(uid)}, true), set_config('request.headers', ${lit({ 'x-ol-client': PROD })}, true); set local role authenticated;\nselect 'R:' || to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}${typeof v === 'object' ? '::jsonb' : ''}`).join(', ')}))::text; commit;`), l = r.out.split('\n').find((x) => x.startsWith('R:')); return l && !r.err.includes('ERROR') ? JSON.parse(l.slice(2)) : { _err: r.err.trim().slice(0, 200) } }
        const get = async (id) => JSON.parse(await q(`select json_build_object('data', data, 'rev', rev)::text from public.saves where user_id = ${lit(id)}`))
        const id = (await q(`insert into auth.users (email) values ('c@x') returning id`)).split('\n')[0]; await rpc(id, 'account_bootstrap', {}); await rpc(id, 'save_put', { p_data: base(), p_rev: 0 })
        const set = (o) => q(`update public.saves set data = ${lit(base(o))}::jsonb, rev = rev + 1 where user_id = ${lit(id)}`), bad = []; let done = 0
        for (let i = 0; i < 6; i++) { // 12 個連線同時買同一次：只成功一次
            await set({ dia: 9000, bag: full(48) }); const { rev } = await get(id), R = await Promise.all(Array.from({ length: 12 }, () => rpc(id, 'shop_buy', { p_k: 'bagx', p_n: 1, p_rev: rev }))), s = await get(id), w = R.filter((r) => r.ok).length; done += w
            if (w !== 1 || s.data.dia !== 8000 || s.data.bagx !== 1 || s.data.bag.length !== 60 || R.some((r) => r._err)) bad.push([w, s.data.dia, R.find((r) => r._err)])
        }
        ok(!bad.length && done === 6, '真的同時：12 個連線送同一次購買 × 6 輪，每輪只成功一次、只扣 1,000', bad)
        await set({ dia: 3000, bagx: 7, bag: full(132) }); const { rev } = await get(id); const R = await Promise.all([...Array.from({ length: 8 }, (_, i) => rpc(id, 'shop_buy', { p_k: 'bagx', p_n: 8, p_rev: rev + (i % 3) })), rpc(id, 'save_put', { p_data: base({ dia: 3000, bag: full(132).slice(0, 48) }), p_rev: rev }), rpc(id, 'shop_buy', { p_k: 'pot_r', p_n: 5, p_rev: rev })]), s = await get(id)
        ok(!R.some((r) => r._err) && s.data.bag.filter((o) => o && o.k === G2).length === 132 && s.data.dia === 3000 - 1000 * R.slice(0, 8).filter((r) => r.ok).length && R.slice(0, 8).filter((r) => r.ok).length <= 1 && s.data.bagx === 7 + R.slice(0, 8).filter((r) => r.ok).length, '最後一次擴充和存檔、買藥水同時送：最多扣一次，132 件都在，不死鎖', R.map((r) => r.reason || r._err || r.ok))
    } finally { spawnSync(BIN + '/pg_ctl', ['-D', DATA, '-m', 'fast', 'stop'], { stdio: 'ignore' }); try { fs.rmSync(DATA, { recursive: true, force: true }) } catch {} }
}
console.log(`\n${n - fails}／${n} 通過`); process.exit(fails ? 1 : 0)
