// 綁定的強化材料（P0-12H）：PGlite＋schema.sql＋loot.sql，只在記憶體。node tools/test-matbound.mjs
// 新手禮包的強化石與用它合成的祝福強化石：不能交易、贈送、擺攤；和一般的疊在一起、存取倉庫、改存檔、合成都不能解除綁定；裝備交易資格不變。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const PROD = 'prod.400.0'
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, PROD); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const setSave = (u, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 1e8, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', job: { knight: { lv: 20, xp: 0 } }, cls: 'knight', ...o })
const bagOf = (a) => { const b = Array(C.bag).fill(null); a.forEach((o, i) => { b[i] = o }); return b }
const cnt = (d, k) => [...(d.bag || []), ...(d.box || []), ...(d.wh || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const mb = (d, k) => (d.mb && d.mb[k]) || 0
const G = Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === 2 && !C.items[k].c && !(C.stack || {})[k])[0], W = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 0 && C.items[k].s === 'weapon') || 'w_sword2'
const cfg = async (k, o) => db.query(`update public.game_config set v = v || $2::jsonb where k = $1`, [k, JSON.stringify(o)])
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
await cfg('nbpack', { on: { prod: 'all', beta: 'all' } }); await cfg('trade', { on: { prod: 'all', beta: 'all' } }); await cfg('stall', { on: { prod: 'all', beta: 'all' } }); await cfg('bless', { on: { prod: 'all', beta: 'all' }, real: 'all' })
const NM = {}, mk = async (nm, d = {}) => { const u = await user(nm + '@x'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); await db.query(`update public.profiles set name = $2 where id = $1`, [u, nm]); await setSave(u, mkSave(d)); NM[u] = nm; return u }
const act = async (u, fn, a = {}) => call(u, fn, { ...a, p_rev: (await sv(u)).rev })
const open = async (u, v) => { await db.query(`delete from public.trades where st <> 'done'`); const r = await call(u, 'trade_ask', { p_name: NM[v] }); if (!r.ok) throw new Error(JSON.stringify(r)); return (await call(v, 'trade_answer', { p_id: r.t.id, p_yes: true })).t }
const set = (u, t, o) => call(u, 'trade_set', { p_id: t.id, p_ver: t.ver, p_dia: 0, p_items: o.items || [], p_stk: o.stk || {} })
const fin = async (t, u, v) => { let r; for (const [w, s] of [[u, 1], [v, 1], [u, 2], [v, 2]]) { r = await call(w, 'trade_ok', { p_id: t.id, p_ver: t.ver, p_step: s, p_rev: (await sv(w)).rev }); if (!r.ok) return r; t = r.t }; return r }
const gift = async (u, v, o) => { const t = await open(u, v), r = await set(u, t, o); return r.ok ? fin(r.t, u, v) : r }
const wr = (await q1(`select v from public.game_config where k = 'stall'`)).v
const stall = async (u, items) => { await db.query(`delete from public.stall_items`); await db.query(`delete from public.stalls`)
    const s = await sv(u); return call(u, 'stall_open', { p_rev: s.rev, p_name: '測試攤位', p_x: SP[0], p_y: SP[1], p_tint: 0, p_items: items, p_cur: wr.cur || 'dia' }) }
const SP = [1104, 872], R = (await q1(`select public._cfg() -> 'bless' -> 'craft' v`)).v

// 1 領新手禮包
const A = await mk('阿明', { bag: bagOf([{ u: 1, k: 'stone', n: 40 }]) }), B = await mk('小華')
let r = await act(A, 'nbpack_claim', { p_stage: 5, p_pick: null }), s = await sv(A)
ok(r.ok && cnt(s.data, 'stone') === 50 && mb(s.data, 'stone') === 10, '領 Lv.5 禮包：強化石 40＋10，綁定 10', [r.reason, s.data.mb])
ok(s.data.bag.filter((o) => o && o.k === 'stone').length === 1, '綁定與非綁定疊在同一格，不多佔背包')
r = await act(A, 'nbpack_claim', { p_stage: 5, p_pick: null }); ok(!r.ok && mb((await sv(A)).data, 'stone') === 10, '重領被擋，綁定數不變', r.reason)
r = await act(A, 'nbpack_claim', { p_stage: 15, p_pick: null }); s = await sv(A); ok(r.ok && mb(s.data, 'stone') === 20 && cnt(s.data, 'stone') === 60, '再領一階：綁定 20', s.data.mb)

// 2 交易與贈送
let t = await open(A, B); const before = JSON.stringify(await sv(A))
r = await set(A, t, { stk: { stone: 41 } }); ok(!r.ok && r.reason === 'mbound' && r.free === 40, '放 41 顆（只有 40 顆能交易）：拒絕', r)
ok(JSON.stringify(await sv(A)) === before, '被拒絕時存檔不變')
r = await set(A, t, { stk: { stone: 40 } }); ok(r.ok, '放 40 顆可以')
{ // 鎖定後才用掉非綁定以外的數量：成交時重新檢查
    const d = (await sv(A)).data; await setSave(A, { ...d, mb: { stone: 25 } }); const f = await fin(r.t, A, B); ok(!f.ok && f.reason === 'mbound', '成交當下再檢查一次：不足就不成交', f.reason); await setSave(A, d) }
r = await gift(A, B, { stk: { stone: 40 } }); s = await sv(A); const sb = await sv(B)
ok(r.ok && cnt(s.data, 'stone') === 20 && mb(s.data, 'stone') === 20 && cnt(sb.data, 'stone') === 40 && mb(sb.data, 'stone') === 0, '贈送 40 顆：自己剩 20 顆全是綁定，對方拿到的不綁定', [s.data.mb, sb.data.mb])
r = await gift(A, B, { stk: { stone: 1 } }); ok(!r.ok && r.reason === 'mbound' && r.free === 0, '只剩綁定的：一顆也不能送', r.reason)

// 3 擺攤
r = await stall(A, [{ k: 'stone', n: 5, price: 1000 }]); ok(!r.ok && r.reason === 'mbound', '綁定的不能擺攤', r)
await setSave(A, mkSave({ dia: 0, bag: bagOf([{ u: 1, k: 'stone', n: 30 }]), mb: { stone: 20 } }))
r = await stall(A, [{ k: 'stone', n: 6, price: 1000 }, { k: 'stone', n: 5, price: 1000 }]); ok(!r.ok && r.reason === 'mbound', '分成兩件一起上架也不能超過可賣的數量', r)
r = await stall(A, [{ k: 'stone', n: 10, price: 1000 }]); s = await sv(A); ok(r.ok && cnt(s.data, 'stone') === 20 && mb(s.data, 'stone') === 20, '可賣的 10 顆能上架，剩下 20 顆都是綁定', [r.reason, r.why])

// 4 合成不能解除綁定
const craft = async (st, bd, bs, bb, k) => { await setSave(A, mkSave({ bag: bagOf([{ u: 1, k: 'stone', n: st }, { u: 2, k: 'shard', n: 500 }, ...(bs ? [{ u: 3, k: 'bstone', n: bs }] : [])]), mb: { ...(bd ? { stone: bd } : {}), ...(bb ? { bstone: bb } : {}) } })); const x = await act(A, 'bless_craft', { p_n: k }); return { x, d: (await sv(A)).data } }
for (const [st, bd, k, wantS, wantB, m] of [[50, 50, 10, 0, 10, '全部用綁定的：成品全綁定'], [50, 10, 4, 0, 2, '綁定 10＋一般 10：2 顆綁定'], [50, 1, 3, 0, 1, '只混 1 顆綁定的：1 顆成品綁定'], [50, 7, 1, 2, 1, '先用綁定的 5 顆，還剩 2 顆綁定'], [50, 0, 5, 0, 0, '沒有綁定的：成品不綁定']]) {
    const { x, d } = await craft(st, bd, 0, 0, k); ok(x.ok && x.nb === wantB && mb(d, 'stone') === wantS && mb(d, 'bstone') === wantB && cnt(d, 'bstone') === k && cnt(d, 'stone') === st - k * R.st, '合成・' + m, [x.reason, x.nb, d.mb]) }
{ const { x, d } = await craft(20, 5, 6, 2, 2); ok(x.ok && mb(d, 'bstone') === 3 && cnt(d, 'bstone') === 8, '原本就有祝福石：綁定數相加（2＋1）', d.mb)
    r = await gift(A, B, { stk: { bstone: 6 } }); ok(!r.ok && r.reason === 'mbound' && r.free === 5, '合成出的綁定祝福石不能送', r); r = await gift(A, B, { stk: { bstone: 5 } }); ok(r.ok, '不綁定的 5 顆可以送', r.reason) }
{ const x = await act(A, 'bless_craft', { p_n: 99 }); ok(!x.ok && mb((await sv(A)).data, 'bstone') === 3, '合成失敗（材料不足）：綁定數不變', x.reason) }

// 5 強化先用綁定的；強化過的裝備照常可以交易
await setSave(A, mkSave({ bag: bagOf([{ u: 1, k: 'stone', n: 100 }, { u: 2, k: G }]), mb: { stone: 50 } }))
let a0 = await sv(A); r = await act(A, 'enhance_bless', { p_uid: 2, p_mode: 'n' }); s = await sv(A)
{ const used = 100 - cnt(s.data, 'stone'); ok(r.ok && used > 0 && mb(s.data, 'stone') === Math.max(0, 50 - used), `強化用了 ${used} 顆：先扣綁定的`, [r.reason, s.data.mb]) }
a0 = s; r = await act(A, 'enhance_item', { p_uid: 2 }); s = await sv(A)
{ const used = cnt(a0.data, 'stone') - cnt(s.data, 'stone'); ok(r.ok && used > 0 && mb(s.data, 'stone') === Math.max(0, mb(a0.data, 'stone') - used), `舊的強化入口用了 ${used} 顆：也先扣綁定的`, [r.reason, s.data.mb]) }
{ const it = s.data.bag.find((o) => o && o.u === 2); ok(it && (it.e | 0) >= 1 && !it.nb, '用綁定材料強化的裝備：沒有被綁定', it); r = await gift(A, B, { items: [2] }); ok(r.ok, '用綁定材料強化的裝備可以交易', r.reason) }
await setSave(A, mkSave({ bag: bagOf([{ u: 1, k: 'bstone', n: 200 }, { u: 2, k: G, e: 7 }]), mb: { bstone: 3 } })); r = await act(A, 'enhance_bless', { p_uid: 2, p_mode: 'b' }); s = await sv(A)
{ const used = 200 - cnt(s.data, 'bstone'); ok(r.ok && used > 0 && mb(s.data, 'bstone') === Math.max(0, 3 - used), `祝福強化用了 ${used} 顆：先扣綁定的`, [r.reason, s.data.mb]); if (used >= 3) ok(!('mb' in s.data), '綁定的用完後欄位消失') }

// 6 倉庫、拆疊、改存檔
await setSave(A, mkSave({ bag: bagOf([{ u: 1, k: 'stone', n: 30 }, { u: 2, k: 'stone', n: 30 }]), mb: { stone: 20 } }))
r = await act(A, 'wh_move', { p_dir: 'in', p_uids: [1] }); s = await sv(A); ok(r.ok && s.data.wh.length === 1 && mb(s.data, 'stone') === 20, '存進倉庫：綁定數不變', r.reason)
r = await gift(A, B, { stk: { stone: 30 } }); s = await sv(A); ok(r.ok && cnt(s.data, 'stone') === 30, '倉庫裡的算在持有數：背包 30 顆可以送，留下 30 顆（含綁定 20）', r.reason)
r = await act(A, 'wh_move', { p_dir: 'out', p_uids: [s.data.wh[0].u] }); r = await gift(A, B, { stk: { stone: 11 } }); ok(!r.ok && r.reason === 'mbound' && r.free === 10, '拿出來後只能再送 10 顆', r)
const put = async (d) => { const c = await sv(A); const x = await call(A, 'save_put', { p_data: d(JSON.parse(JSON.stringify(c.data))), p_rev: c.rev }); return [x, (await sv(A)).data] }
for (const [m, f] of [['刪掉綁定欄位', (d) => { delete d.mb; return d }], ['綁定數改成 0', (d) => ({ ...d, mb: { stone: 0 } })], ['綁定欄位改成別的格式', (d) => ({ ...d, mb: 'x' })], ['綁定數改成負數', (d) => ({ ...d, mb: { stone: -99 } })]]) { const [x, d] = await put(f); ok(x.ok && mb(d, 'stone') === 20, '改存檔・' + m + '：伺服器還原', [x, d.mb]) }
{ const [x, d] = await put((d) => { const i = d.bag.findIndex((o) => o && o.k === 'stone'), o = d.bag[i]; d.bag[i] = { ...o, n: o.n - 12 }; d.bag[20] = { u: ++d.uid, k: 'stone', n: 12 }; return d }); ok(x.ok && !x.fixed && mb(d, 'stone') === 20 && cnt(d, 'stone') === 30, '拆成兩疊：照常接受、綁定數不變', x) }
{ const [x, d] = await put((d) => { d.bag = bagOf([{ u: 77, k: 'stone', n: 30 }]); return d }); ok(x.ok && mb(d, 'stone') === 20 && cnt(d, 'stone') === 30, '合併回一疊：綁定數不變', d.mb) }
{ await setSave(B, mkSave({ bag: bagOf([{ u: 1, k: 'stone', n: 5 }]) })); const c = await sv(B); const x = await call(B, 'save_put', { p_data: { ...c.data, mb: { stone: 5 } }, p_rev: c.rev }); ok(x.ok && !('mb' in (await sv(B)).data), '自己加上綁定欄位：不接受') }
{ await db.query(`update public.game_config set v = '"off"'::jsonb where k = 'keep'`); const c = await sv(A), d = { ...c.data }; delete d.mb; await call(A, 'save_put', { p_data: d, p_rev: c.rev }); ok(mb((await sv(A)).data, 'stone') === 20, '守恆開關關閉時也不能改綁定數') }

// 7 新帳號的第一份存檔、權限
{ const u = await user('new@x'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave({ mb: { stone: 9 } }), p_rev: 0 }); ok(!('mb' in (await sv(u)).data), '第一份存檔不收綁定欄位') }
r = await q1(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like '\\_mat\\_%' and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`)
ok(r.n === 0, '玩家不能直接執行內部函式')
console.log(fails ? `\n${fails}／${n} 項失敗` : `\n全部 ${n} 項通過`); process.exit(fails ? 1 : 0)
