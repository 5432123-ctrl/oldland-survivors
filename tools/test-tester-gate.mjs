// 測試權限安全性測試（PGlite，正式 schema.sql + loot.sql = 線上現況；沒有 loot_beta）
//   node tools/test-tester-gate.mjs
// ① 用戶端原始碼：測試資格只來自伺服器角色或本機開發主機；不信任本機快取的角色
// ② 一般玩家直接打 API：測試補給、祝福補給、測試副本、GM 函式全部拒絕；存檔裡的 role／tester 欄位被剝除
// ③ 伺服器上所有「測試／GM」函式都自己檢查 profiles.role（不靠用戶端傳來的任何旗標）
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
let fails = 0, n = 0
const ok = (c, msg, x) => { n++; if (!c) { fails++; console.log('✗ ' + msg, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } else console.log('✓ ' + msg) }
const src = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8').replace(/\r/g, '')
// ── ① 原始碼
ok(/const DEV_HOST = \['localhost', '127\.0\.0\.1', '\[::1\]'\]\.includes\(location\.hostname\)/.test(src), '本機測試旗標只在 localhost／127.0.0.1／::1 生效')
ok(/let devTester = DEV_HOST && localStorage\.getItem\(TESTER_KEY\) === '1'/.test(src), 'devTester 要同時是本機開發主機')
ok(/if \(!DEV_HOST\) \{[^}]*removeItem\(TESTER_KEY\)/.test(src), '非本機主機會清掉舊的測試旗標')
ok(/if \(!DEV_HOST\) \{ history\.replaceState[^}]*return \}/.test(src), '非本機主機的 ?tester= 測試碼無效')
ok(!/role: m0?\.role/.test(src), '不從本機快取（-meta）讀取角色')
ok(!/role: ACCT\.role, name: ACCT\.name/.test(src), '不把角色寫進本機快取')
ok(/const isTester = \(\) => devTester \|\| \(!!ACCT\.user && \(ACCT\.role === 'tester' \|\| ACCT\.role === 'gm'\)\)/.test(src), 'isTester 只有 devTester（本機）或伺服器回傳的角色')
const roleSets = [...src.matchAll(/ACCT\.role = ([^;\n]+)/g)].map((m) => m[1])
ok(roleSets.length === 1 && /^r\.role/.test(roleSets[0]), `ACCT.role 只被伺服器回應（account_bootstrap）設定（共 ${roleSets.length} 處）`, roleSets)
// ── ② 打 API
const { db, rpc, user } = await boot({})
const call = async (u, fn, a, cl) => { const r = await rpc(u, fn, a, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mk = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const P = await user('gate-p@example.com'), T = await user('gate-t@example.com'); for (const u of [P, T]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mk(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const rev = async (u) => (await db.query(`select rev from public.saves where user_id=$1`, [u])).rows[0].rev
for (const cl of ['prod.183.1', 'beta.183.1']) {
    let r = await call(P, 'tester_supply', { p_rev: await rev(P) }, cl); ok(r.ok === false && r.reason === 'role', `一般玩家 tester_supply（${cl}）→ 拒絕 role`, r)
    r = await call(P, 'bless_kit', {}, cl); ok(r.ok === false && r.reason === 'role', `一般玩家 bless_kit（${cl}）→ 拒絕 role`, r)
}
let r = await call(T, 'tester_supply', { p_rev: await rev(T) }, 'prod.183.1'); ok(r.ok === false && r.reason === 'prod', '測試帳號在正式站領測試補給 → 拒絕 prod（開發資源不進正式營運）', r)
r = await call(P, 'save_put', { p_data: mk({ role: 'gm', tester: true }), p_rev: await rev(P) })
const d = (await db.query(`select data from public.saves where user_id=$1`, [P])).rows[0].data
ok(!('role' in d) && !('tester' in d) && (await db.query(`select role from public.profiles where id=$1`, [P])).rows[0].role === 'player', '存檔裡的 role／tester 被剝除，伺服器角色不變')
for (const [fn, a] of [['run_start', { p_dungeon: 'crypt', p_diff: 2, p_cls: 'knight' }]]) { r = await call(P, fn, a, 'prod.183.1'); ok(r.ok === false, `一般玩家 ${fn} 測試副本 → 拒絕`, r) }
// ── ③ 所有測試／GM 函式自己驗證角色
const fns = (await db.query(`select p.proname, p.prosrc, has_function_privilege('authenticated', p.oid, 'execute') as auth from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname ~ '^(gm_|tester_|bless_kit|test_)' ) order by 1`)).rows
const bad = fns.filter((f) => f.auth && !/is_gm\(\)|role = 'gm'|role in \('tester', 'gm'\)|role not in \('tester', 'gm'\)|_gm_ok|is_ops/.test(f.prosrc)).map((f) => f.proname)
ok(fns.length >= 5 && !bad.length, `${fns.length} 個 gm_／tester_／bless_kit 函式（開放給登入者的）都在函式內檢查角色`, bad)
console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
