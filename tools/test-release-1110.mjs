// v1.11.0 發布演練（PGlite）：v1.10.0 的 schema（git 383d4d8）＋loot → 舊版用戶端開一場 → 套用 patch-v1.11.0.sql（兩次）→
//   舊場次用舊參數照常結算、新用戶端帶 p_sg 結算、重送不重複、壞掉的摘要不影響結算、補領也記一列、結算內容和沒帶摘要時完全相同；
//   套用後的函式和完整的 schema.sql 逐字相同；回復檔（兩次）回到 v1.10.0 的函式，帶 p_sg 的呼叫回 404（用戶端會改成不帶摘要重送）。
//   node tools/test-release-1110.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const OLD = execSync('git show 383d4d8:supabase/schema.sql', { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user, refresh } = await boot({ sql: [OLD, read('supabase/loot.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const OLDC = 'prod.132.1', NEWC = 'prod.136.1'
const call = async (u, fn, a = {}, ch = OLDC) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const getSave = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const mkSave = () => ({ ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', cls: 'knight' })
const fnHash = async (names) => (await db.query(`select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = any($1)`, [names])).rows[0].h
const NAMES = ['run_settle', 'run_claim', '_run_obs']
const norm = (x) => JSON.stringify({ ...x, bc: null, job: x.job && x.job.xp }) // 同一個帳號連續結算，JOB 等級會累積：只比這場得到的經驗
const mkRun = async (u, ch, loot = [['stone', 2, 0]]) => {
    const r = await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, ch)
    await db.query(`update public.runs set started_at = now() - interval '700 seconds', lords = 1, elites = 3, loot = $2 where id = $1`, [r.run, JSON.stringify(loot)])
    return r.run
}
const base = { p_t: 600, p_gold: 50, p_kills: 30, p_won: true, p_hp50: false, p_king: true, p_first: false, p_end: 'win' }
const settle = async (u, run, extra = {}, ch = OLDC) => { const s = await getSave(u); return call(u, 'run_settle', { p_run: run, p_rev: s.rev, ...base, ...extra }, ch) }
const SG = { v: 1, b: '1.11.0', sg: 1, cls: 'knight', job: 12, eq: { weapon: [3, 9] }, w: { sword: [10, 45, 20, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0] }, n: 40, of: [60, 35, 18, 6, 1], pk: [20, 12, 6, 2, 0], od: { d: 30 }, pd: { d: 12 }, lv: 41, t: 640, b0: [480, 90000, 38], b1: [600, 150000] }
const A = await user('a@x'), B = await user('b@x'), GM = await user('gm@x')
for (const u of [A, B, GM]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
const f0 = await fnHash(NAMES)

// 1. 發布前：舊版函式、舊版用戶端
let run0 = await mkRun(A, OLDC), r = await settle(A, run0); ok(r.ok, '發布前：舊版用戶端照常結算', r)
const sum0 = r.sum
const inflight = await mkRun(A, OLDC) // 發布當下還在打的舊版場次
r = await settle(A, await mkRun(B, OLDC), { p_sg: SG }); ok(r._err === 404, '發布前：伺服器還不認得 p_sg → 404（用戶端改成不帶摘要重送）', r)

// 2. 套用 patch（兩次）
await db.exec(read('supabase/patch-v1.11.0.sql')); await db.exec(read('supabase/patch-v1.11.0.sql')); await refresh()
const f1 = await fnHash(NAMES)
{ const ref = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql')] }); const h = (await ref.db.query(`select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = any($1)`, [NAMES])).rows[0].h
  ok(h === f1, '套用兩次後：run_settle／run_claim／_run_obs 和完整 schema.sql 逐字相同')
  const all = async (d) => (await d.query(`select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows[0].h
  ok(await all(db) === await all(ref.db), '套用後：所有函式和完整 schema.sql 相同（沒有動到其他函式）') }
ok((await db.query(`select count(*)::int c from public.run_obs`)).rows[0].c === 0, '套用時不回填舊場次')

// 3. 發布當下還在打的舊版場次：舊參數照常結算，記一列（沒有用戶端摘要）
r = await settle(A, inflight); ok(r.ok, '舊版場次：套用後用舊參數照常結算', r)
ok(norm(r.sum) === norm(sum0), '舊版場次：結算內容和套用前完全相同', [r.sum, sum0])
let o = (await db.query(`select * from public.run_obs where run = $1`, [inflight])).rows[0]
ok(o && o.c === null && o.cv === 132 && o.env === 'prod' && o.outcome === 'win' && o.role === 'player' && +o.stones === +r.sum.stones && o.lords === 1, '舊版場次：記一列（cv 132、沒有摘要、伺服器欄位正確）', o)

// 4. 新版用戶端帶 p_sg
const run1 = await mkRun(B, NEWC); r = await settle(B, run1, { p_sg: SG }, NEWC); ok(r.ok, '新版：帶 p_sg 照常結算', r)
ok(norm(r.sum) === norm(sum0), '新版：結算內容和不帶摘要時完全相同（摘要不影響發放）', [r.sum, sum0])
o = (await db.query(`select * from public.run_obs where run = $1`, [run1])).rows[0]
ok(o && o.cv === 136 && o.c && o.c.n === 40 && o.c.of[4] === 1 && o.c.b1[0] === 600, '新版：摘要存進 run_obs.c', o)
r = await settle(B, run1, { p_sg: { ...SG, n: 99 } }, NEWC); ok(r.ok === false && r.reason === 'done', '重送：回 done', r)
ok((await db.query(`select count(*)::int c, max((c->>'n')::int) n from public.run_obs where run = $1`, [run1])).rows[0].n === 40, '重送：不會多一列、也不會覆蓋摘要')
const run2 = await mkRun(B, NEWC); r = await settle(B, run2, { p_sg: { junk: 'x'.repeat(9000) } }, NEWC); ok(r.ok, '超過 8 KB 的摘要：照常結算', r)
o = (await db.query(`select c from public.run_obs where run = $1`, [run2])).rows[0]; ok(o && o.c === null, '超過 8 KB 的摘要：不存')
const run3 = await mkRun(B, NEWC); r = await settle(B, run3, { p_sg: [1, 2, 3] }, NEWC); ok(r.ok && (await db.query(`select c from public.run_obs where run = $1`, [run3])).rows[0].c === null, '不是物件的摘要：照常結算、不存', r)
const run4 = await mkRun(B, NEWC); r = await settle(B, run4, { p_sg: SG, p_won: false, p_end: 'dead' }, NEWC)
o = (await db.query(`select outcome from public.run_obs where run = $1`, [run4])).rows[0]; ok(r.ok && o.outcome === 'dead', '陣亡：outcome = dead', o)
const run5 = await mkRun(B, NEWC); r = await settle(B, run5, { p_sg: SG, p_won: false, p_end: 'retreat' }, NEWC)
o = (await db.query(`select outcome from public.run_obs where run = $1`, [run5])).rows[0]; ok(r.ok && o.outcome === 'retreat', '撤退：outcome = retreat', o)

// 5. 補領（王倒下後關掉網頁）：記一列，outcome = claim
const run6 = await mkRun(A, NEWC); let s = await getSave(A); r = await call(A, 'run_claim', { p_rev: s.rev }, NEWC)
o = (await db.query(`select outcome, c from public.run_obs where run = $1`, [run6])).rows[0]; ok(r.ok && r.n === 1 && o && o.outcome === 'claim' && o.c === null, '補領：照常發放並記一列', [r.n, o])

// 6. GM 場次：一樣記下（分析時用 role 排除）
const run7 = await mkRun(GM, NEWC); r = await settle(GM, run7, { p_sg: SG }, NEWC)
o = (await db.query(`select role from public.run_obs where run = $1`, [run7])).rows[0]; ok(r.ok && o.role === 'gm', 'GM 的場次：role = gm（分析時排除）', o)

// 7. run_obs 寫入失敗不影響結算
await db.exec(`alter table public.run_obs rename to run_obs_x`)
const run8 = await mkRun(B, NEWC); r = await settle(B, run8, { p_sg: SG }, NEWC); ok(r.ok, 'run_obs 不能寫入時：結算照常完成', r)
await db.exec(`alter table public.run_obs_x rename to run_obs`)
ok((await db.query(`select count(*)::int c from public.runs where settled_at is null and id = $1`, [run8])).rows[0].c === 0, 'run_obs 不能寫入時：場次仍然結案')

// 8. 玩家不能直接讀寫 run_obs
r = await call(B, '_run_obs', { p_uid: B, p_run: run8, p_c: SG, p_sum: {} }); ok(r._err === 404, '玩家不能呼叫 _run_obs', r)

// 9. 回復（兩次）
await db.exec(read('supabase/patch-v1.11.0-rollback.sql')); await db.exec(read('supabase/patch-v1.11.0-rollback.sql')); await refresh()
const f2 = await fnHash(['run_settle', 'run_claim'])
ok(f2 === (await (async () => { const x = f0.split(',').filter((y) => !y.startsWith('_run_obs')); return x.join(',') })()), '回復檔（兩次）：run_settle／run_claim 回到 v1.10.0', [f2.slice(0, 120), f0.slice(0, 120)])
r = await settle(A, await mkRun(A, NEWC)); ok(r.ok, '回復後：不帶 p_sg 照常結算', r)
r = await settle(A, await mkRun(A, NEWC), { p_sg: SG }); ok(r._err === 404, '回復後：帶 p_sg → 404（用戶端改成不帶摘要重送）', r)
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
