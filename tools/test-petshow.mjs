// 別人看得到寵物（T-PETSHOW）的伺服器測試：PGlite，只在記憶體。  node tools/test-petshow.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url), rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
let bad = 0; const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, c || x === undefined ? '' : JSON.stringify(x).slice(0, 500)); if (!c) bad++ }
const BETA = 'beta.362.1', PROD = 'prod.362.1'
const { db, rpc, user } = await boot({ beta: true })
const call = async (u, f, a, cl) => { const r = await rpc(u, f, a, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
await db.query(`insert into public.game_config (k, v) values ('spec', '{"key": "test-key"}'::jsonb) on conflict (k) do update set v = excluded.v`)
const mk = async (n) => { const u = await user(n + '@example.test'); await call(u, 'account_bootstrap', {}); await db.query(`update public.profiles set role = 'tester', name = $2 where id = $1`, [u, n]); return u }
const A = await mk('甲甲'), B = await mk('乙乙')
await db.query(`insert into public.pets (user_id, env, k, src) values ($1, 'beta', 'xp_ginger', 'xmas'), ($1, 'beta', 'xp_deer', 'xmas'), ($1, 'prod', 'xp_snow', 'xmas')`, [A])
let r = await call(A, 'xmas_info', {}, BETA); ok(r.ok && r.pets.tok === '', '沒帶寵物：沒有憑證', r.pets)
r = await call(A, 'pet_set', { p_k: 'xp_ginger' }, BETA); const t1 = r.pets.tok; ok(/^[0-9a-f]{16}$/.test(t1), '帶上寵物：回傳 16 碼憑證', r.pets)
r = await call(A, 'pet_set', { p_k: 'xp_star' }, BETA); ok(!r.ok && r.reason === 'none', '沒有的寵物不能帶（拿不到憑證）', r)
const show = (u, q, cl = BETA) => call(u, 'pet_show_ok', { p_q: q }, cl)
r = await show(B, [['甲甲', 'xp_ginger', t1], ['甲甲', 'xp_star', t1], ['乙乙', 'xp_ginger', t1], ['甲甲', 'xp_ginger', '0'.repeat(16)], ['甲甲', 'xp_ginger'], 'x', null, ['甲甲', "a'b", t1]])
ok(JSON.stringify(r) === JSON.stringify([true, false, false, false, false, false, false, false]), '核對：只認本人＋這隻寵物；換寵物、換人、亂填、格式不對都不通過', r)
r = await show(B, [['甲甲', 'xp_ginger', t1]], PROD); ok(r[0] === false, 'Beta 的憑證在正式站不成立', r)
r = await call(A, 'pet_set', { p_k: 'xp_deer' }, BETA); ok(r.pets.tok !== t1 && (await show(B, [['甲甲', 'xp_deer', r.pets.tok]]))[0] === true, '更換寵物：新憑證通過')
r = await call(A, 'pet_set', { p_k: null }, BETA); ok(r.ok && r.pets.tok === '', '收起寵物：沒有憑證', r.pets)
ok((await show(B, Array(41).fill(['甲甲', 'xp_ginger', t1]))).length === 0, '一次超過 40 筆：不處理'); ok((await show(B, { a: 1 })).length === 0 && (await show(B, null)).length === 0, '不是陣列：不處理')
r = await call(null, 'pet_show_ok', { p_q: [] }, BETA); ok(r._err, '未登入不能呼叫', r)
r = await call(B, '_pet_tok', { p_env: 'beta', p_name: '乙乙', p_k: 'xp_star' }, BETA); ok(r._err, '玩家不能直接產生憑證', r)
// 歷史演練（v1.25.6，2026-12-25）：更新檔＝當時的 schema.sql（79c1898）；還原檔＝舊版。現在的升級路徑由 test-p0-upgrade.mjs 驗證
const defs = async (d) => Object.fromEntries((await d.query(`select p.oid::regprocedure::text n, pg_get_functiondef(p.oid) d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prokind = 'f'`)).rows.map((x) => [x.n, x.d + x.a]))
const old = execSync('git show c840428:supabase/schema.sql', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
const N = await boot({ sql: [execSync('git show 79c1898:supabase/schema.sql', { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n'), rd('supabase/loot.sql')] }), P = await boot({ sql: [old, rd('supabase/loot.sql')] }), d0 = await defs(P.db)
const same = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
await P.db.exec(rd('supabase/patch-petshow.sql')); await P.db.exec(rd('supabase/patch-petshow.sql'))
let df = same(await defs(N.db), await defs(P.db)); ok(!df.length, 'v1.25.5＋更新檔（套兩次）＝當時的新版 schema.sql（函式與權限）', df)
await P.db.exec(rd('supabase/patch-petshow-rollback.sql')); df = same(d0, await defs(P.db)); ok(!df.length, '還原檔：回到 v1.25.5', df)
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
