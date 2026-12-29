// v1.4.6 副本競速紀錄（dg_fast_get）的伺服器測試（PGlite，正式的 schema.sql + loot.sql）：node tools/test-dgfast.mjs
// 每個副本・難度各自的第一名；排除 GM／測試帳號、停權、沒有伺服器通關紀錄（run_firsts）、早於終局王出現的秒數；同秒數先達成者優先；訪客照常列入；未登入拒絕。
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
// v1.12.0：哥布林之夜是新節奏（dg.p2）——只排 pv 2 的紀錄，終局王時間用 p2.lt；舊制（pv 0）的紀錄留在表裡但不排
const lt = +(await db.query(`select v->'dg'->'goblin'->'p2'->>'lt' lt from public.game_config where k = 'loot'`)).rows[0].lt, PV = { goblin: 2 }
const mk = async (email, name, role = 'player') => { const u = email ? await user(email) : await anon(); await rpc(u, 'account_bootstrap', {}); await db.query(`update public.profiles set name = $2, role = $3 where id = $1`, [u, name, role]); return u }
const rec = async (u, dg, df, secs, first = true, at = 'now()', pv = PV[dg] || 0, sv = true) => {
    if (first) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, $3) on conflict do nothing`, [u, dg, df])
    await db.query(`insert into public.clear_records (user_id, dungeon, diff, secs, cls, at, pv, sv) values ($1, $2, $3, $4, 'knight', ${at}, $5, $6)`, [u, dg, df, secs, pv, sv])
}
const A = await mk('a@x', '阿明'), B = await mk('b@x', '小美'), GM = await mk('gm@x', 'GM', 'gm'), T = await mk('t@x', '測試員', 'tester'), BAN = await mk('ban@x', '外掛'), NF = await mk('nf@x', '沒通關'), FAST = await mk('f@x', '太快'), G = await mk(null, '訪客勇者')
await db.query(`update public.profiles set banned = true where id = $1`, [BAN])
await rec(A, 'goblin', 0, lt + 100, true, "now() - interval '1 day'"); await rec(B, 'goblin', 0, lt + 100) // 同秒數：A 先達成
await rec(GM, 'goblin', 0, lt + 1); await rec(T, 'goblin', 0, lt + 2); await rec(BAN, 'goblin', 0, lt + 3); await rec(NF, 'goblin', 0, lt + 4, false); await rec(FAST, 'goblin', 0, lt - 30)
await rec(B, 'goblin', 1, lt + 50); await rec(G, 'goblin', 2, lt + 70)
await rec(B, 'goblin', 0, lt + 70, true, 'now()', 0); await rec(A, 'goblin', 0, lt + 61, true, 'now()', 0) // 舊制（6:00）時代的紀錄：比新制的第一名還快也不排進新制
await rec(G, 'goblin', 1, lt + 5, true, 'now()', 2, false) // P2-01A：升級前由用戶端回報的紀錄，比第一名還快也不排
const r = (await rpc(A, 'dg_fast_get', {})).body
ok(r.top['goblin@0'] && r.top['goblin@0'].n === '阿明' && r.top['goblin@0'].s === lt + 100, '普通：排除 GM／測試／停權／沒有伺服器通關／早於終局王的紀錄，同秒數先達成者優先', r.top)
ok(r.top['goblin@1'] && r.top['goblin@1'].n === '小美', '困難：各難度獨立紀錄', r.top)
ok(r.top['goblin@2'] && r.top['goblin@2'].n === '訪客勇者', '地獄：訪客帳號照常列入', r.top)
ok(Object.keys(r.top).length === 3, '沒有紀錄的副本・難度不出現', Object.keys(r.top))
ok(r.me['goblin@0'] === lt + 100 && Object.keys(r.me).length === 1, '自己的紀錄（me）', r.me)
const f = (await rpc(FAST, 'dg_fast_get', {})).body
ok(f.me['goblin@0'] === lt - 30 && f.top['goblin@0'].n === '阿明', '異常快速的紀錄只留在自己的 me，不上全服紀錄', f)
const gm1 = (await rpc(G, 'dg_fast_get', {})).body
ok(!gm1.me['goblin@1'] && gm1.top['goblin@1'].n === '小美', '升級前的舊紀錄（不是伺服器量的）不進全服，也不算自己的最快', gm1)
const an = await rpc(null, 'dg_fast_get', {})
ok(an.status !== 200, '未登入不能讀', an.status)
const before = (await db.query(`select * from public.clear_records order by 1, 2, 3`)).rows
await rpc(A, 'dg_fast_get', {})
ok(JSON.stringify(before) === JSON.stringify((await db.query(`select * from public.clear_records order by 1, 2, 3`)).rows), '唯讀：不改動任何紀錄')
console.log(`\n${n - fails}/${n} 通過`); process.exit(fails ? 1 : 0)
