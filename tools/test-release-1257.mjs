// v1.25.7（T-W06）世界 BOSS 平衡上線 SQL 演練：release-1257.sql（兩次）→ 兩隻 BOSS 的場次設定經過真正的伺服器函式送進模擬後是核准的數值、生命隨人數等比例、其他設定不變；
//   黑化聖誕老人的場次用 wb_join_soul 登記魂魄、扣 1 張、名單帶得到；再還原。只在記憶體（PGlite），不連任何線上服務。
//   node tools/test-release-1257.mjs
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
import { XmasSim, XSIM_DEF } from './worldboss/xmas-sim.mjs'
import { WbSim, SIM_DEF } from './worldboss/wb-sim.mjs'
const { db, rpc, user } = await boot(), rd = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
let fails = 0, n = 0
const ok = (c, msg, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + msg + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0], eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const cfgs = async () => Object.fromEntries((await db.query(`select k, v from public.game_config where k in ('wb', 'xmas', 'tf') order by k`)).rows.map((r) => [r.k, r.v]))
// 線上現況：wb.sim.v2 只有 perHp、龍焰對抗沒有覆蓋、最低版本 354
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{sim,v2}', '{"perHp":1200000}'), '{cv}', '{"beta":354,"prod":354}') where k = 'wb'`)
const c0 = await cfgs()
for (let i = 0; i < 2; i++) await db.exec(rd('release-1257.sql'))
const c1 = await cfgs(), strip = (c) => { const o = JSON.parse(JSON.stringify(c)); delete o.wb.cv; delete o.wb.sim.v2; delete o.xmas.boss.sim; return o }
ok(eq(strip(c0), strip(c1)), '開關、時段、獎勵、點數等其他設定不變'); ok(eq(c1.wb.cv, { beta: 365, prod: 365 }) && c1.wb.sim.v2.perHp === 1200000, '最低版本 365；原有的 v2 設定保留', c1.wb)
for (const env of ['prod', 'beta']) {
    const x = new XmasSim((await q1(`select public._xmas_sim($1) c`, [env])).c).C, d = new WbSim((await q1(`select public._wb_sim($1) c`, [env])).c).C
    ok(x.hp12 === 16.5e6 && x.ph2 === 0.75 && x.ph3 === 0.45 && x.stormEvery === 60 && eq(x.phK, [1, 0.75, 1.15, 1.45]), env + '：黑化聖誕老人＝核准的數值', x)
    ok(eq(x.dmg, XSIM_DEF.dmg) && x.stunDur === 10 && x.vuK === 2 && x.limit === 900 && x.gather === 300, env + '：聖誕老人的招式基礎傷害、敲鐘成功的暈眩與時限不變')
    ok(d.hp12 === 20e6 && d.ph2 === 0.75 && d.ph3 === 0.5 && d.clash.cd === 65 && eq(d.phK, [1, 0.75, 1.15, 1.45]), env + '：血月古龍＝核准的數值', d)
    ok(eq(d.dmg, SIM_DEF.dmg) && eq({ ...d.clash, cd: 80 }, SIM_DEF.clash) && d.wave === 900, env + '：古龍的招式基礎傷害、龍焰對抗的門檻與失敗傷害不變')
    const hx = new XmasSim((await q1(`select public._xmas_sim($1) c`, [env])).c), hd = new WbSim((await q1(`select public._wb_sim($1) c`, [env])).c)
    ok([1, 6, 12, 17, 50].every((k) => hx.hpFor(k) === 1375000 * k && hd.hpFor(k) === Math.round(20e6 * k / 12)), env + '：生命隨計入人數等比例（每人 137.5 萬／約 166.7 萬）')
}
// 黑化聖誕老人的場次帶魂魄
const BETA = 'beta.365.0', call = async (u, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const svc = async (key, what, arg = {}) => { const r = await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, { 'x-ol-wb-key': key }); return { st: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v, F = Object.keys(c1.tf && c1.tf.forms || (await q1(`select public._cfg() c`)).c.tf.forms)[0]
const mk = async (i, sc) => {
    const u = await user(`r${i}@example.test`); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = 'tester', name = $2 where id = $1`, [u, 'r' + i])
    await call(u, 'save_put', { p_data: { ep: 1, gold: 0, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' }, p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u]); await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta')`, [u, F])
    await db.query(`insert into public.soul_tdia (user_id, sc) values ($1, $2) on conflict (user_id) do update set sc = $2`, [u, sc]); return u
}
const tsc = async (u) => +(await q1(`select sc from public.soul_tdia where user_id = $1`, [u])).sc, rev = async (u) => (await q1(`select rev from public.saves where user_id = $1`, [u])).rev
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"off","beta":"all"}'), '{wb}', '{"prod":"off","beta":"all"}') where k = 'tf'`)
await db.query(`update public.game_config set v = v || jsonb_build_object('dow', (extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7) where k = 'wb'`)
await db.query(`update public.game_config set v = v || jsonb_build_object('t0', now() - interval '1 day', 't1', now() + interval '9 days', 't2', now() + interval '12 days') where k = 'xmas'`)
const KB = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ('t', sha256(convert_to($1, 'UTF8')), 'beta')`, [KB])
const A = await mk(1, 2), B = await mk(2, 0), O = await mk(3, 2)
let r = await call(A, 'xmas_test', { p_what: 'boss', p_n: 20 }); ok(r.ok && r.id, '開黑化聖誕老人演練場', r); const EV = r.id
const ec = (await q1(`select cfg from public.wb_events where id = $1`, [EV])).cfg; ok(ec.boss === 'xmas' && ec.xHp12 === 16500000 && ec.x.stormEvery === 60, '場次帶著新的數值', ec)
await svc(KB, 'open', { id: EV, secret: 'ab'.repeat(32), anchor: 'cd'.repeat(16), hz: 8 }); await db.query(`update public.wb_events set t0 = now() - interval '10 seconds' where id = $1`, [EV])
r = await call(O, 'wb_join_soul', { p_form: F, p_rev: await rev(O) }, 'beta.364.0'); ok(!r.ok && r.reason === 'cv' && await tsc(O) === 2, '舊頁面（364）：要求更新、不扣招魂幡', r)
r = await call(A, 'wb_join_soul', { p_form: F, p_rev: await rev(A) }); ok(r.ok && r.tf === F && await tsc(A) === 1, '黑化聖誕老人：魂魄登記、扣 1 張招魂幡', r)
r = await call(A, 'wb_join_soul', { p_form: F, p_rev: await rev(A) }); ok(r.ok && r.tf === F && await tsc(A) === 1, '重新進場：同一隻、不再扣', r)
r = await call(B, 'wb_join_soul', { p_form: F, p_rev: await rev(B) }); ok(r.ok && r.tf == null && r.tfw === 'noscroll', '沒有招魂幡：照常進場、沒有魂魄', r)
r = await svc(KB, 'roster', { id: EV, st: 1, hp: 1000, n: 2, t: -5 }); ok(r.ok && r.rows.some((x) => x.uid === A && x.skin === '##' + F), '戰場服務的名單帶得到魂魄', r.rows)
r = await svc(KB, 'end', { id: EV, result: { res: 'win', t: 470, n: 1, rows: [{ slot: 0, tier: 3, sc: 9, dmg: 100 }] } }); ok(r.ok && r.n === 1, '結算照常', r)
await db.query(`update public.game_config set v = $1 where k = 'wb'`, [c1.wb]); await db.exec(rd('release-1257-rollback.sql'))
const b = new XmasSim((await q1(`select public._xmas_sim('prod') c`)).c).C, e = new WbSim((await q1(`select public._wb_sim('prod') c`)).c).C
ok(eq(b, new XmasSim({ gather: 300, intro: 25, limit: 900, late: 600, minN: 10, hpN: 20, hpExp: 0.5 }).C) && e.hp12 === 15e6 && eq(e.clash, SIM_DEF.clash) && eq(e.phK, SIM_DEF.phK) && e.ph3 === 0.4, '還原：兩隻 BOSS 回到原本的數值', [b, e])
console.log(`\n${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
