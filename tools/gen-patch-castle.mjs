// 第三章〈失落的王城〉（2026-12-13，Beta）資料庫更新檔
//   node tools/gen-patch-castle.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-castle.sql、supabase/patch-castle-rollback.sql
// 變更三個函式（對現有的設定與一般玩家，行為完全不變）：
//   _wear_ok   items.c 可以是二轉職業本身（只有它能穿）；items.a = 1 的裝備只有二轉職業能穿。現有裝備都沒有 a、c 都是一轉職業 → 結果不變
//   _run_drop  掉落的品質機率表先看副本自己的（dg.pe／pk／pl），沒有才用全域的。現有副本都沒有 → 結果不變
//   _cfg       測試帳號在正式站時，魂魄（tf）照一般玩家的設定：測試中的新魂魄只在 Beta 站（改成 plpgsql，才能呼叫後面才定義的 _soul_env）
// 副本、裝備、魂魄本身只在測試設定（loot-beta.sql，見 src/loot.js 的 CFG.kn）——一般玩家的設定（loot）沒有王城，伺服器也就不認得它。
// PGlite 演練：
//   1. 線上版本＋更新檔（兩次）＝ 新版 schema.sql；資料不變
//   2. 線上版本＋更新檔＋還原檔（兩次）＝ 線上版本
//   3. _wear_ok：正式設定的所有裝備 × 13 個職業，新舊函式結果完全相同；王城裝備的穿戴規則（二轉專屬、職業專武、借穿）
//   4. 一般玩家不能出征王城（設定沒有）；GM 用測試設定出征王城：終局王依副本自己的表擲（把表改成必掉紅色來驗證）、哥布林之夜照舊用全域的表
//   5. _cfg 的魂魄：GM 在 Beta 站 = 測試設定的魂魄；GM 在正式站、一般玩家（兩站）= 一般玩家的魂魄；正式站 GM 的其他設定仍是測試設定
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), LB = read('supabase/loot-beta.sql'), O = show('supabase/schema.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S), WANT = ['_cfg', '_run_drop', '_wear_ok']
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)).sort(), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (changed.join() !== WANT.join() || added.length || removed.length) throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const patch = `-- OLDLAND Survivors 資料庫更新：第三章〈失落的王城〉的伺服器規則（2026-12-13，Beta）。由 tools/gen-patch-castle.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。執行完再執行 supabase/loot-beta.sql（測試設定）。
-- 變更 public._wear_ok（二轉專屬裝備的穿戴規則）、public._run_drop（副本自己的品質機率表 dg.pe／pk／pl）與 public._cfg（測試帳號在正式站時，魂魄照一般玩家的設定）。
-- 對現有的設定與一般玩家，行為完全不變（現有裝備沒有 a 欄位、現有副本沒有自己的表、一般玩家本來就用 loot）；一般玩家的設定（loot）沒有王城。
-- 不改任何存檔、帳號、設定或權限。回退：執行 supabase/patch-castle-rollback.sql。
begin;
${WANT.map((k) => newF.get(k)).join('\n')}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原：取消第三章〈失落的王城〉的伺服器規則。由 tools/gen-patch-castle.mjs 產生，請勿手動修改。可重複執行。
-- 測試設定（loot_beta）裡的王城請另外移除（重新產生並執行沒有 dg.castle 的 loot-beta.sql，或刪掉 loot_beta）。
begin;
${WANT.map((k) => oldF.get(k)).join('\n')}
commit;
`
fs.writeFileSync(new URL('supabase/patch-castle.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-castle-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const snap = async (A) => JSON.stringify((await A.db.query('select user_id, data, rev from public.saves order by user_id')).rows)
const CLS = ['knight', 'mage', 'archer', 'swordsman', 'paladin', 'darkknight', 'archmage', 'warlock', 'cleric', 'sharpshooter', 'bloodarcher', 'kensei', 'asura']
const wearAll = async (db, key) => (await db.query(`select string_agg(it.ik || ':' || cl.c || '=' || public._wear_ok(it.ik, cl.c, g.v)::text, ',' order by it.ik, cl.c) s
    from public.game_config g, jsonb_object_keys(g.v -> 'items') it(ik), unnest($1::text[]) cl(c) where g.k = $2`, [CLS, key])).rows[0].s
// 1、2
const A = await boot({ sql: [O, L, LB] })
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
const s0 = await snap(A), sigOld = await sig(A.db), wOld = await wearAll(A.db, 'loot')
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L, LB] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
// 3
const wNew = await wearAll(A.db, 'loot'), ok3a = wOld === wNew
const W = async (k, c) => (await A.db.query(`select public._wear_ok($1, $2, v) x from public.game_config where k = 'loot_beta'`, [k, c])).rows[0].x
const wearCases = [['k_sword2', 'knight', false], ['k_sword2', 'paladin', true], ['k_sword2', 'darkknight', true], ['k_sword2', 'kensei', false], ['k_staff2', 'cleric', true], ['k_staff2', 'mage', false],
    ['k_body3k', 'kensei', true], ['k_body3k', 'swordsman', false], ['k_body3k', 'paladin', true], ['k_body3m', 'sharpshooter', true], ['k_body3m', 'archer', false], ['k_body3m', 'knight', false],
    ['k_pal4', 'paladin', true], ['k_pal4', 'darkknight', false], ['k_pal4', 'knight', false], ['k_as4', 'asura', true], ['k_as4', 'kensei', false], ['k_head3', 'knight', true], ['k_neck4', 'mage', true], ['g_sword1', 'paladin', true], ['c_body2s', 'asura', true]]
const rows3 = []; let ok3b = true
for (const [k, c, e] of wearCases) { const v = await W(k, c); ok3b = ok3b && v === e; rows3.push(`${v === e ? '✓' : '✗'} ${k}/${c}=${v}`) }
// 4
const P = await A.user('player@example.com'); await A.rpc(P, 'account_bootstrap', {})
const pr = (await A.rpc(P, 'run_start', { p_dungeon: 'castle', p_diff: 0, p_cls: 'knight' }, 'beta.192.1')).body
const ok4a = pr && pr.ok === false
const G = await A.user('gm@example.com'); await A.rpc(G, 'account_bootstrap', {})
await A.db.query(`update public.profiles set role = 'gm' where id = $1`, [G])
await A.db.query(`update public.game_config set v = jsonb_set(v, '{dg,castle,pl}', '[[0,0,0,0,100,0],[0,0,0,0,100,0],[0,0,0,0,100,0]]') where k = 'loot_beta'`)
const start = async (dg, diff) => { const r = (await A.rpc(G, 'run_start', { p_dungeon: dg, p_diff: diff, p_cls: 'knight' }, 'beta.192.1')).body
    if (!r || !r.run) throw new Error('run_start 失敗：' + JSON.stringify(r)); await A.db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [r.run]); return r.run }
const cfgB = JSON.parse((await A.db.query(`select v::text v from public.game_config where k = 'loot_beta'`)).rows[0].v)
const lordPool = new Set(cfgB.dg.castle.lord.map((e) => e[0])), reds = [...lordPool].filter((k) => cfgB.items[k].q === 4)
let ok4b = true; const got = {}
for (let i = 0; i < 12; i++) {
    const run = await start('castle', i % 3), r = (await A.rpc(G, 'run_drop', { p_run: run, p_src: 'lord' }, 'beta.192.1')).body
    const k = r && r.items && r.items[0]; got[k] = (got[k] || 0) + 1
    if (!k || !reds.includes(k)) { ok4b = false; console.log('   ✗ 王城終局王沒有依副本的表掉紅色：', JSON.stringify(r).slice(0, 200)) }
}
// 哥布林之夜（沒有自己的表）：全域表的終局王普通難度沒有紅色 → 12 場都不會掉紅色
let ok4c = true
for (let i = 0; i < 12; i++) {
    const run = await start('goblin', 0), r = (await A.rpc(G, 'run_drop', { p_run: run, p_src: 'lord' }, 'beta.192.1')).body
    const k = r && r.items && r.items[0]; if (!r || r.ok === false || (k && cfgB.items[k].q >= 4)) { ok4c = false; console.log('   ✗ 哥布林之夜：', JSON.stringify(r).slice(0, 200)) }
}
// 5
const nForms = async (uid, ch) => A.db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.sub', $1, true), set_config('request.headers', $2, true)`, [uid, JSON.stringify({ 'x-ol-client': ch + '.192.1' })])
    return (await tx.query(`select (select count(*) from jsonb_object_keys(public._cfg() -> 'tf' -> 'forms'))::int n, (public._cfg() -> 'dg') ? 'castle' c`)).rows[0] })
const nB = Object.keys(cfgB.tf.forms).length, nL = Object.keys(JSON.parse(L.match(/values \('loot', '(.*)'::jsonb\)/s)[1].replace(/''/g, "'")).tf.forms).length
const f5 = { gmBeta: await nForms(G, 'beta'), gmProd: await nForms(G, 'prod'), plBeta: await nForms(P, 'beta'), plProd: await nForms(P, 'prod') }
const ok5 = nB > nL && f5.gmBeta.n === nB && f5.gmBeta.c && f5.gmProd.n === nL && f5.gmProd.c && f5.plBeta.n === nL && !f5.plBeta.c && f5.plProd.n === nL && !f5.plProd.c
// 還原
await A.db.query(`update public.game_config set v = jsonb_set(v, '{dg,castle,pl}', $1::jsonb) where k = 'loot_beta'`, [JSON.stringify(JSON.parse(LB.match(/values \('loot_beta', '(.*)'::jsonb\)/s)[1].replace(/''/g, "'")).dg.castle.pl)])
const C = await boot({ sql: [O, L, LB] }), sigC = await sig(C.db)
await C.db.exec(patch); await C.db.exec(rollback); await C.db.exec(rollback)
const d2 = diff(await sig(C.db), sigC)
console.log(`patch-castle.sql ${(patch.length / 1024).toFixed(1)} KB；變更 ${changed}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}`)
console.log(`3. _wear_ok：正式設定 ${wOld.split(',').length} 組（裝備×職業）新舊${ok3a ? '完全相同 ✓' : '不同 ✗'}；王城規則 ${ok3b ? '✓' : '✗'}\n   ${rows3.join('  ')}`)
console.log(`5. 魂魄：GM Beta 站 ${f5.gmBeta.n}、GM 正式站 ${f5.gmProd.n}、一般玩家 ${f5.plBeta.n}／${f5.plProd.n}（測試設定 ${nB}、一般 ${nL}）；GM 正式站仍有王城設定 ${f5.gmProd.c} ${ok5 ? '✓' : '✗'}`)
console.log(`4. 一般玩家出征王城：${ok4a ? '拒絕 ✓ (' + pr.reason + ')' : '✗ ' + JSON.stringify(pr)}；王城終局王用副本自己的表 ${ok4b ? '✓' : '✗'} ${JSON.stringify(got)}；哥布林之夜照舊 ${ok4c ? '✓' : '✗'}`)
process.exit(!d1.length && !d2.length && k1 && ok3a && ok3b && ok4a && ok4b && ok4c && ok5 ? 0 : 1)
