// 正式開服：鐵匠費用（+7～+10 五倍、+11～+15 十倍）與祝福強化石製作費 1,000 金幣（PGlite 跑正式的 schema.sql＋loot.sql）。
//   node tools/test-p0-a-enh.mjs
// 保證：一般強化、祝福強化、測試工坊、GM 回收補償、用戶端顯示都用同一張強化表；成功率、強化石數量、安定值不變；設定缺少時不扣任何東西；
//       schema.sql、loot.sql、cfg-a.sql 可以重複執行。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.378.1', PROD = 'prod.378.1'
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const one = async (q, a = []) => (await db.query(q, a)).rows[0]
const sv = (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const cnt = (d, k) => (d.bag || []).reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const set = async (u, o) => { await db.query(`update public.saves set data = data || $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(o)]); return (await sv(u)).rev }
const mk = async (e, role) => { const u = await user(e + '@example.test'); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2 where id = $1`, [u, role]); await call(u, 'save_put', { p_data: { ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 }); return u }

// ── 1. 固定規格（取消前的表寫死在這裡，不從程式讀）
const G0 = [50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000], WANT = G0.map((g, i) => g * (i < 6 ? 1 : i < 10 ? 5 : 10))
ok(JSON.stringify(C.enh.g) === JSON.stringify(WANT), '費用：+6 以下不變、+7～+10 五倍、+11～+15 十倍', C.enh.g)
ok(C.enh.w.slice(0, 6).every((x) => x === 100) && C.enh.w[6] < 100 && C.enh.a.slice(0, 5).every((x) => x === 100) && C.enh.a[5] < 100, '安定值不變：武器 +6、防具 +5')
const enh = (await one(`select v from public.game_config where k = 'enh'`)).v
ok(['w', 'a', 'st', 'g'].every((k) => JSON.stringify(enh[k]) === JSON.stringify(C.enh[k])), '伺服器的強化表和 src/loot.js 相同', enh)
const gs = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8'), sq = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
ok(/= LCFG\.enh\b/.test(gs) && !/ENH_GOLD\s*=\s*\[/.test(gs), '用戶端沒有另外抄一張費用表')
ok(!/array\[50, ?100, ?150, ?200, ?250, ?300/.test(sq) && !/\[50, ?100, ?150, ?200, ?250, ?300/.test(sq), 'schema.sql 沒有寫死的費用表')

// ── 2. 每一階實際扣款（成功或失敗都扣同樣的數字）
const W = Object.keys(C.items).find((k) => C.items[k].q === 3 && C.items[k].w === 1 && /^[a-z]/.test(k) && !k.startsWith('t_')), A = Object.keys(C.items).find((k) => C.items[k].q === 3 && C.items[k].w === 0 && C.items[k].sell !== undefined && !k.startsWith('t_'))
const P = await mk('p0ae1', 'player'), T = await mk('p0ae2', 'tester')
await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"tester"}}' where k = 'bless'`)
for (const [nm, k, tb] of [['武器', W, 'w'], ['防具', A, 'a']]) {
    const bad = []
    for (let e = 0; e < 15; e++) for (const how of ['item', 'n', 'b']) {
        const rev = await set(P, { gold: 1e6, uid: 100, bag: bagOf([{ u: 1, k, e }, { u: 2, k: 'stone', n: 99 }, { u: 3, k: 'stone', n: 99 }, { u: 4, k: 'bstone', n: 99 }, { u: 5, k: 'bstone', n: 99 }]) })
        const r = how === 'item' ? await call(P, 'enhance_item', { p_uid: 1, p_rev: rev }) : await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: how }), d = (await sv(P)).data
        if (how === 'b' && C.enh[tb][e] >= 100) { if (r.ok || r.reason !== 'safe' || d.gold !== 1e6 || cnt(d, 'bstone') !== 198) bad.push([how, e, r.reason]); continue }
        const m = how === 'b' ? 'bstone' : 'stone', o = how === 'b' ? 'stone' : 'bstone'
        if (!r.ok || 1e6 - d.gold !== WANT[e] || 198 - cnt(d, m) !== C.enh.st[e] || cnt(d, o) !== 198) bad.push([how, e, r.ok || r.reason, 1e6 - d.gold, 198 - cnt(d, m)])
        if (r.ok && r.success && r.e !== e + 1) bad.push([how, e, 'e', r.e])
        if (how === 'b' && r.ok && !r.success && !(d.bag || []).some((x) => x && x.u === 1 && (x.e || 0) === e)) bad.push([how, e, '祝福失敗後裝備變了'])
    }
    ok(!bad.length, `${nm}：+1～+15 的一般強化（新舊兩支）與祝福強化，扣款與石頭數量都符合`, bad)
}
{ // 差 1 金幣就不能強化，而且什麼都不扣
    const bad = []
    for (const e of [6, 9, 10, 14]) for (const how of ['item', 'n', 'b']) { const rev = await set(P, { gold: WANT[e] - 1, bag: bagOf([{ u: 1, k: W, e }, { u: 2, k: 'stone', n: 99 }, { u: 4, k: 'bstone', n: 99 }]) }), r = how === 'item' ? await call(P, 'enhance_item', { p_uid: 1, p_rev: rev }) : await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: how }), s = await sv(P); if (r.ok || r.reason !== 'gold' || s.rev !== rev || s.data.gold !== WANT[e] - 1) bad.push([e, how, r.reason]) }
    ok(!bad.length, '金幣差 1：拒絕，存檔不變', bad)
}
{ // Beta 測試工坊
    const kit = await call(T, 'bless_kit', {}, BETA); ok(kit.ok, '測試工坊補給', kit.reason)
    const bad = []
    for (const e of [5, 6, 9, 10, 14]) { await db.query(`update public.soul_tdia set g = 1000000, st = 500, tg = $2 where user_id = $1`, [T, JSON.stringify([{ u: 1, k: W, e }])]); const t = await one(`select tr from public.soul_tdia where user_id = $1`, [T]), r = await call(T, 'bless_t_enh', { p_u: 1, p_rev: t.tr, p_mode: 'n' }, BETA), a = await one(`select g, st from public.soul_tdia where user_id = $1`, [T]); if (!r.ok || 1e6 - Number(a.g) !== WANT[e] || 500 - Number(a.st) !== C.enh.st[e]) bad.push([e, r.reason, a]) }
    ok(!bad.length, 'Beta 測試工坊扣同一張表的費用', bad)
}
{ // GM 補償的累計
    const bad = []
    for (let e = 0; e <= 15; e++) { const r = (await one(`select public._enh_spent($1) r`, [e])).r, g = WANT.slice(0, e).reduce((a, b) => a + b, 0), s = C.enh.st.slice(0, e).reduce((a, b) => a + b, 0); if (Number(r.gold) !== g || Number(r.stone) !== s) bad.push([e, r, g, s]) }
    ok(!bad.length, 'GM 回收補償的強化累計和費用表一致', bad)
    const c = (await one(`select public._recall_comp('{"gold":{"3":100},"enh":true}'::jsonb, 3, 10, 2) r`)).r; ok(Number(c.gold) === 200 + 2 * WANT.slice(0, 10).reduce((a, b) => a + b, 0), '_recall_comp 用同一份累計', c)
}

// ── 3. 設定缺少或格數不對：整個請求中止，不扣款
for (const [w, v] of [['沒有設定', null], ['少一格', { ...enh, g: enh.g.slice(0, 14) }], ['少一欄', { w: enh.w, a: enh.a, st: enh.st }]]) {
    await db.query(`delete from public.game_config where k = 'enh'`); if (v) await db.query(`insert into public.game_config (k, v) values ('enh', $1)`, [JSON.stringify(v)])
    const rev = await set(P, { gold: 1e6, bag: bagOf([{ u: 1, k: W, e: 3 }, { u: 2, k: 'stone', n: 99 }, { u: 4, k: 'bstone', n: 99 }]) }), a = await call(P, 'enhance_item', { p_uid: 1, p_rev: rev }), b = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }), s = await sv(P)
    ok(a._err >= 400 && b._err >= 400 && s.rev === rev && s.data.gold === 1e6 && cnt(s.data, 'stone') === 99, `強化表${w}：強化中止，存檔不變`, [a, b])
}
// ── 4. 祝福強化石製作費
const run = (f) => db.exec(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))
await run('loot.sql')
{
    const B = C.bless.craft; ok(B.g === 1000, '設定：1,000 金幣')
    for (const k of [1, 5]) { const rev = await set(P, { gold: 20000, bag: bagOf([{ u: 2, k: 'stone', n: 99 }, { u: 3, k: 'shard', n: 99 }, { u: 6, k: 'shard', n: 99 }, { u: 7, k: 'shard', n: 99 }]) }), s0 = (await sv(P)).data, r = await call(P, 'bless_craft', { p_n: k, p_rev: rev }), d = (await sv(P)).data; ok(r.ok && 20000 - d.gold === 1000 * k && cnt(d, 'bstone') === k && cnt(s0, 'stone') - cnt(d, 'stone') === B.st * k && cnt(s0, 'shard') - cnt(d, 'shard') === B.sh * k, `製作 ${k} 顆：扣 ${1000 * k} 金幣，材料不變`, r.reason || [d.gold, cnt(d, 'bstone')]) }
    const rev = await set(P, { gold: 999, bag: bagOf([{ u: 2, k: 'stone', n: 99 }, { u: 3, k: 'shard', n: 99 }]) }), r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); ok(!r.ok && r.reason === 'gold' && (await sv(P)).data.gold === 999, '999 金幣：不能製作，不扣', r)
}

// ── 5. 套用腳本：先舊設定、照順序套用、重複執行；沒有先跑 loot.sql 就擋下
{
    const L0 = (await one(`select v from public.game_config where k = 'loot'`)).v
    await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"off"}}' where k = 'potdrop'`)
    await db.query(`update public.game_config set v = $1 where k = 'loot'`, [JSON.stringify({ ...L0, v: 20, respin: [500] })])
    const e = await run('launch/cfg-a.sql').then(() => '', (x) => x.message); await db.exec('rollback').catch(() => {})
    ok(/loot\.sql/.test(e) && (await one(`select v from public.game_config where k = 'potdrop'`)).v.on.prod === 'all', '還是舊掉落表：cfg-a.sql 中止，什麼都沒改', e)
    for (let i = 0; i < 2; i++) { await run('schema.sql'); await run('loot.sql'); await run('loot-beta.sql'); await run('launch/cfg-a.sql') }
    ok((await one(`select v from public.game_config where k = 'potdrop'`)).v.on.prod === 'off' && JSON.stringify((await one(`select v from public.game_config where k = 'loot'`)).v) === JSON.stringify(L0), 'schema → loot → cfg-a 可以重複執行，結果相同')
    const f = await db.query(`select p.proname, r.rolname from pg_proc p cross join pg_roles r where p.pronamespace = 'public'::regnamespace and p.proname in ('_enh_tab', '_bl_cost', '_enh_spent', '_recall_comp', '_run_drop', '_pot_drop') and r.rolname in ('anon', 'authenticated') and has_function_privilege(r.oid, p.oid, 'execute')`); ok(!f.rows.length, '內部函式玩家不能直接呼叫', f.rows)
    ok(!(await one(`select count(*)::int c from pg_proc where proname = '_board_make'`)).c, '盤面函式已移除')
}
console.log(`\n${n - fails}／${n} 項通過`); process.exit(fails ? 1 : 0)
