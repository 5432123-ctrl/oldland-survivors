// 逐場戰鬥摘要（run_obs：開服後看通關率、陣亡率、金幣、藥水用的營運資料）：node tools/test-runobs.mjs
//   結算、陣亡、撤退、補領、GM 各記一列；用戶端摘要只是參考，不影響發放；過大或格式不對的不存；重送不多記；寫不進去時結算照常；玩家不能直接讀寫
//   2026-12-29 補：原本只有 v1.11.0 上線當時的演練檔驗過
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot(), C = globalThis.OL_LOOT.CFG, CL = 'prod.400.0'
let n = 0, fail = 0
const ok = (c, m, x) => { n++; if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const call = async (u, f, a = {}) => { const r = await rpc(u, f, a, CL); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const mk = async (role) => { const u = await user(`obs${Math.random()}@x`); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, job: {} }, p_rev: 0 }); if (role) await db.query('update public.profiles set role = $2 where id = $1', [u, role]); return u }
const run = async (u) => { const r = await call(u, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - interval '400 seconds', lord_at = now() - interval '5 seconds', lords = 1, elites = 3, loot = '[["stone",2,0]]' where id = $1`, [r.run]); return r.run }
const settle = async (u, id, o = {}) => call(u, 'run_settle', { p_run: id, p_rev: (await one('select rev from public.saves where user_id = $1', [u])).rev, p_t: 400, p_gold: 50, p_kills: 30, p_won: true, p_hp50: false, p_king: true, p_first: false, p_end: 'win', ...o })
const obs = (id) => one('select * from public.run_obs where run = $1', [id]), pay = (s) => JSON.stringify({ gold: s.gold, clear: s.clear, first: s.first, stones: s.stones, xp: s.job && s.job.xp })
const SG = { v: 1, sg: 1, cls: 'knight', n: 40, lv: 41 }

const A = await mk(), B = await mk(), G = await mk('gm')
let a = await run(A), r = await settle(A, a), o = await obs(a); const plain = r
ok(r.ok && o && o.c === null && o.user_id === A && o.env === 'prod' && o.cv === 400 && o.role === 'player' && o.dungeon === 'goblin' && o.diff === 0 && o.cls === 'knight' && o.outcome === 'win' && o.lords === 1 && o.elites === 3, '沒帶摘要：照常結算，記一列伺服器自己的欄位', o || r)
ok(o && +o.gold === r.sum.gold && +o.stones === r.sum.stones && +o.clear === (r.sum.clear || 0) + (r.sum.first || 0) && +o.jobxp === r.sum.job.xp && +o.play_s >= 395 && +o.play_s <= 410, '金幣、強化石、通關獎勵、經驗、時間和結算內容相同', [o, r.sum])
let b = await run(B); r = await settle(B, b, { p_sg: SG }); o = await obs(b)
ok(r.ok && o.c && o.c.n === 40 && pay(r.sum) === pay(plain.sum), '帶摘要：存起來，發放和不帶摘要完全相同', [pay(r.sum), pay(plain.sum)])
r = await settle(B, b, { p_sg: { ...SG, n: 99 } }); ok(!r.ok && r.reason === 'done' && (await obs(b)).c.n === 40 && +(await one('select count(*)::int n from public.run_obs where run = $1', [b])).n === 1, '重送結算：不會多一列、不覆蓋', r)
for (const [m, sg] of [['超過 8 KB', { junk: 'x'.repeat(9000) }], ['不是物件', [1, 2, 3]]]) { b = await run(B); r = await settle(B, b, { p_sg: sg }); o = await obs(b); ok(r.ok && o && o.c === null, `${m}的摘要：照常結算、摘要不存`, r) }
for (const e of ['dead', 'retreat']) { b = await run(B); await db.query('update public.runs set lords = 0, lord_at = null where id = $1', [b]); r = await settle(B, b, { p_sg: SG, p_won: false, p_end: e }); o = await obs(b); ok(r.ok && o && o.outcome === e && +o.clear === 0, `${e === 'dead' ? '陣亡' : '撤退'}：outcome＝${e}，沒有通關獎勵`, o) }
a = await run(A); r = await call(A, 'run_claim', { p_rev: (await one('select rev from public.saves where user_id = $1', [A])).rev }); o = await obs(a); ok(r.ok && r.n === 1 && o && o.outcome === 'claim', '補領（打完就關網頁）：照常發放並記一列', [r, o])
{ const g = await run(G); r = await settle(G, g); ok(r.ok && (await obs(g)).role === 'gm', 'GM 的場次記 role＝gm（統計時排除）') }
await db.exec('alter table public.run_obs rename to run_obs_x'); b = await run(B); r = await settle(B, b, { p_sg: SG }); await db.exec('alter table public.run_obs_x rename to run_obs')
ok(r.ok && (await one('select settled_at from public.runs where id = $1', [b])).settled_at && !(await obs(b)), '這張表寫不進去時：結算照常完成', r)
ok((await one(`select bool_or(has_table_privilege(r, 'public.run_obs', p)) x from unnest(array['anon','authenticated']) r, unnest(array['select','insert','update','delete']) p`)).x === false && (await one(`select bool_or(has_function_privilege(r, 'public._run_obs(uuid,uuid,jsonb,jsonb)', 'execute')) x from unnest(array['anon','authenticated']) r`)).x === false, '玩家不能直接讀寫這張表，也不能呼叫內部函式')
console.log(`\n${n - fail}/${n} 通過`); process.exit(fail ? 1 : 0)
