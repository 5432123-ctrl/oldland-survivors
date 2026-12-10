// v1.13.1 鐵匠鋪強化特效・結果核對 enh_fx_ok 的伺服器測試（PGlite，正式的 schema.sql + loot.sql + loot-beta.sql）：node tools/test-enhfx-1131.mjs
// 真的強化之後，別的玩家核對：結果相符才 true；種類不符、名字不存在、超過 12 秒、格式不對都是 false。
//   enhance_bless（目前的用戶端）：安定區必定成功、一般強化失敗碎裂（3）、祝福強化失敗保留（4）都查得到；
//   enhance_item（祝福強化關閉時的舊路徑）：有風險的強化查得到；測試工坊（bless_t_enh）的結果不通過；
//   沒登入拒絕；一次最多 20 筆；函式只讀（不改存檔與紀錄）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot({ beta: true })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const BETA = 'beta.151.1'
const call = async (u, fn, a = {}, ch) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const bag = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const mk = async (email, name, role = 'player') => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const setSave = async (u, d) => { await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)]); return (await sv(u)).rev }
const age = () => db.exec(`update public.bless_log set at = at - interval '13 seconds'; update public.audit_log set at = at - interval '13 seconds' where action = 'enhance'`)
const W = Object.keys(C.items).find((k) => C.items[k].q === 2 && C.items[k].w === 1 && /^[a-z]/.test(k) && !k.startsWith('t_'))
const A = await mk('a@x', 'Smith'), B = await mk('b@x', 'Watcher'), T = await mk('t@x', 'Tester', 'tester')
const chk = (u, q) => call(u, 'enh_fx_ok', { p_q: q })
const kit = (o = {}) => mkSave({ gold: 10000000, uid: 900, bag: bag([{ u: 1, k: W, e: 3 }, { u: 2, k: 'stone', n: 999 }, { u: 3, k: 'bstone', n: 999 }]), ...o })
// 模擬正式站現況：祝福強化開放（含 bless 的設定、on.prod = all）
await db.query(`update public.game_config set v = (select b.v from public.game_config b where b.k = 'loot_beta') where k = 'loot'`)
await db.query(`update public.game_config set v = jsonb_build_object('on', jsonb_build_object('prod', 'all', 'beta', 'all')) where k = 'bless'`)

// 1. enhance_bless 安定區：必定成功（audit_log 沒有紀錄，bless_log 有）
let rev = await setSave(A, kit())
let r = await call(A, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }); ok(r.ok && r.success && r.rate >= 100, '安定區一般強化：成功', r)
r = await chk(B, [['Smith', 2], ['smith', 2], ['Smith', 3], ['Smith', 4], ['Nobody', 2], ['Watcher', 2]])
ok(JSON.stringify(r) === '[true,true,false,false,false,false]', '安定區成功：種類 2 通過（名稱不分大小寫）；3／4、不存在的人、沒強化的人都不通過', r)
r = await chk(A, [['Smith', 2]]); ok(JSON.stringify(r) === '[true]', '自己查自己也一致', r)
await age(); r = await chk(B, [['Smith', 2]]); ok(JSON.stringify(r) === '[false]', '超過 12 秒的紀錄：不通過', r)
// 2. enhance_bless 一般強化失敗（碎裂）與祝福強化失敗（保留）：+13 重複試到失敗
const fail = async (mode) => { for (let i = 0; i < 80; i++) { await age(); const rv = await setSave(A, kit({ bag: bag([{ u: 1, k: W, e: 13 }, { u: 2, k: 'stone', n: 999 }, { u: 3, k: 'bstone', n: 999 }]) })); const x = await call(A, 'enhance_bless', { p_uid: 1, p_rev: rv, p_mode: mode }); if (x.ok && !x.success) return x; if (!x.ok) return x } return null }
r = await fail('n'); ok(r && r.ok && !r.success, '一般強化 +13：失敗', r)
r = await chk(B, [['Smith', 3], ['Smith', 2], ['Smith', 4]]); ok(JSON.stringify(r) === '[true,false,false]', '一般強化失敗：種類 3 通過，2／4 不通過', r)
r = await fail('b'); ok(r && r.ok && !r.success, '祝福強化 +13：失敗（裝備保留）', r)
r = await chk(B, [['Smith', 4], ['Smith', 3], ['Smith', 2]]); ok(JSON.stringify(r) === '[true,false,false]', '祝福強化失敗：種類 4 通過，3／2 不通過', r)
// 3. 舊路徑 enhance_item（祝福強化關閉時）：有風險的強化寫 audit_log
await age(); await db.query(`update public.game_config set v = jsonb_build_object('on', jsonb_build_object('prod', 'off', 'beta', 'off')) where k = 'bless'`)
rev = await setSave(A, kit({ bag: bag([{ u: 1, k: W, e: 9 }, { u: 2, k: 'stone', n: 999 }]) }))
r = await call(A, 'enhance_item', { p_uid: 1, p_rev: rev }); const want = r.success ? 2 : 3
ok(r.ok && r.rate < 100, '舊路徑 enhance_item +9：有結果', r)
r = await chk(B, [['Smith', want], ['Smith', 5 - want]]); ok(JSON.stringify(r) === '[true,false]', '舊路徑：結果相符的種類通過，另一種不通過', r)
// 4. 測試工坊（Beta 測試帳號、測試錢包）：不通過
await age(); await db.query(`update public.game_config set v = jsonb_build_object('on', jsonb_build_object('prod', 'off', 'beta', 'tester')) where k = 'bless'`)
r = await call(T, 'bless_kit', {}, BETA)
const tw = r && r.tw, tb = (r && r.ok) ? (await call(T, 'bless_state', {}, BETA)) : null
const tu = tb && tb.tw && Array.isArray(tb.tw.bag) ? (tb.tw.bag.find((o) => o && C.items[o.k] && C.items[o.k].w === 1) || {}).u : null
if (tu) {
    r = await call(T, 'bless_t_enh', { p_u: tu, p_rev: tb.tw.rev, p_mode: 'n' }, BETA)
    ok(r.ok, '測試工坊強化：有結果', r)
    r = await chk(B, [['Tester', 2], ['Tester', 3], ['Tester', 4]]); ok(JSON.stringify(r) === '[false,false,false]', '測試工坊的結果：一律不通過', r)
} else {
    const c0 = (await db.query(`select count(*)::int c from public.bless_log where src = 'test'`)).rows[0].c
    await db.query(`insert into public.bless_log (user_id, src, ev, mode, ok) values ($1, 'test', 'enh', 'n', true)`, [T])
    r = await chk(B, [['Tester', 2]]); ok(JSON.stringify(r) === '[false]', '測試工坊（src = test）的紀錄：不通過', [r, c0, tw])
}
// 5. 別人代寫的 audit_log（actor 不是本人，例如 GM 操作）不算
await age(); await db.query(`insert into public.audit_log (actor, action, target, detail) values ($2, 'enhance', $1, '{"success":true}')`, [A, B])
r = await chk(B, [['Smith', 2]]); ok(JSON.stringify(r) === '[false]', 'actor 不是本人的紀錄：不通過', r)
// 6. 格式與限制
r = await chk(B, [['Smith', 1], ['Smith', 0], ['Smith', '2x'], 'Smith', [''], ['x'.repeat(21), 2], null]); ok(JSON.stringify(r) === '[false,false,false,false,false,false,false]', '格式不對：一律 false（長度和輸入一致）', r)
r = await chk(B, Array(21).fill(['Smith', 2])); ok(JSON.stringify(r) === '[]', '超過 20 筆：回傳空陣列', r)
r = await chk(B, { a: 1 }); ok(JSON.stringify(r) === '[]', '不是陣列：回傳空陣列', r)
r = await rpc(null, 'enh_fx_ok', { p_q: [['Smith', 2]] }); ok(r.status >= 400 || JSON.stringify(r.body) === '[]', '沒登入：拒絕', r.status)
// 7. 只讀
{
    const cnt = async () => (await db.query(`select (select count(*) from public.audit_log) + (select count(*) from public.bless_log) c`)).rows[0].c
    const a0 = await cnt(), s0 = JSON.stringify(await sv(A))
    await chk(B, [['Smith', 2], ['Smith', 3]])
    ok(await cnt() === a0 && JSON.stringify(await sv(A)) === s0, '核對不寫任何紀錄、不動存檔')
    const v = (await db.query(`select provolatile v from pg_proc where proname = 'enh_fx_ok'`)).rows[0].v; ok(v === 's', '函式宣告為 stable（只讀）', v)
}
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
