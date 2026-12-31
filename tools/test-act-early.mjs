// 活躍任務 1/1 提早開始（supabase/patch-act-early.sql）：node tools/test-act-early.mjs
//   套用條件、短週（1/1～1/3）的計點與領獎、套用前的場次不補算、1/4 換週與補發、還原
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const PROD = 'prod.377.1', rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const SID = crypto.randomUUID(), CTX = 'devvtest01.tabv01.ld01'
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, PROD, SID, CTX); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u])
let un = 0
const mk = async (role = 'player') => { const u = await user('v' + ++un + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 1e6, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', name: 'v' + un }, p_rev: 0 }); await db.query('update public.profiles set name = $2, role = $3 where id = $1', [u, 'v' + un, role]); return u }
const clock = (t) => db.exec(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select timestamptz '${t}' $$;`)
const cfg = (p) => db.query(`update public.game_config set v = v || $1 where k = 'act'`, [JSON.stringify(p)])
const W0 = '2027-01-04', wk = async (u, w = W0) => (await one('select * from public.act_week where user_id = $1 and env = $3 and wk = $2::date', [u, w, 'prod'])) || { pts: 0, pt: {}, cnt: {} }
// 打一場：真的走 run_start／hunt_run_start → run_drop → run_settle／run_claim。o：dg、df、win、auto、end、sec、el 精英、king、a 操作格數、how
const seat = (on) => db.query(`insert into public.game_config (k, v) values ('seat', $1) on conflict (k) do update set v = public.game_config.v || excluded.v`, [JSON.stringify({ on: { prod: on ? 'all' : 'off' } })])
const run = async (u, o = {}) => {
    if (o.auto) await first(u, o.dg || 'goblin', o.df || 0) // 自動狩獵只能打通關過的
    const st = await call(u, o.auto ? 'hunt_run_start' : 'run_start', { p_dungeon: o.dg || 'goblin', p_diff: o.df || 0, p_cls: 'knight' }); if (!st.ok) return { st }
    const sec = o.sec ?? 390, won = o.win !== false
    await db.query(`update public.runs set started_at = now() - make_interval(secs => $2 + 10), elites = $3, kings = $4, lords = $5, prog = $6 where id = $1`, [st.run, sec, o.el ?? 2, o.king ?? (won ? 1 : 0), won ? 1 : 0, o.prog ? JSON.stringify(o.prog) : null])
    if (o.auto) await db.query(`update public.hunt_runs set at = now() - make_interval(secs => $2 + 10) where run = $1`, [st.run, sec])
    const a = { p_run: st.run, p_rev: (await sv(u)).rev, p_t: sec, p_gold: 10, p_kills: 50, p_won: won, p_hp50: false, p_king: false, p_first: false, p_end: won ? null : o.end || 'dead', p_sg: o.a === null ? null : { v: 1, a: o.a ?? 30 } }
    if (o.how === 'claim') { await seat(true); await call(u, 'seat_claim', { p_take: true }); await db.query('update public.runs set sg = 0, cx = null where id = $1', [st.run]); const z = await call(u, 'run_claim', { p_rev: a.p_rev }); await seat(false); return { st, z, a } } // 補領時採用戰鬥中回報的進度：單一操作權開著的站（正式站）
    return { st, z: await call(u, 'run_settle', a), a }
}
const first = (u, dg, df = 0) => db.query(`insert into public.run_firsts values ($1, $2, $3) on conflict do nothing`, [u, dg, df])
const F = (v) => [v.pt.sortie || 0, v.pt.clear || 0, v.pt.week || 0].join()


const sql = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8').replace(/\r/g, '')
const PATCH = sql('patch-act-early.sql'), BACK = sql('patch-act-early-rollback.sql'), get = async () => (await one(`select v from public.game_config where k = 'act'`)).v
const refuse = async (m) => { const a = JSON.stringify(await get()); let e = ''; try { await db.exec(PATCH) } catch (x) { e = x.message } ok(e && JSON.stringify(await get()) === a, '不套用：' + m, e) }
const W = '2026-12-28'
await cfg({ on: { prod: 'all', beta: 'tester' } }); await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k in ('raid', 'hunt')`)
await clock('2027-01-01 00:15+08'); await refuse('不是公開測試服（沒有 site = single）')
await db.query(`insert into public.game_config (k, v) values ('site', '"single"') on conflict (k) do update set v = excluded.v`)
await clock('2026-12-31 23:59+08'); await refuse('還沒到 1/1'); await clock('2027-01-04 00:00+08'); await refuse('已經 1/4')
await clock('2027-01-01 00:15+08'); await cfg({ on: { prod: 'off', beta: 'tester' } }); await refuse('設定和預期不同'); await cfg({ on: { prod: 'all', beta: 'tester' } })

const A = await mk(), old = await run(A) // 套用前打完的一場
ok(old.z.ok && (await call(A, 'act_sync')).on === false && !(await one('select 1 from public.act_log')), '套用前：不顯示、不計點')
const before = await get(); await db.exec(PATCH); const after = await get()
ok(JSON.stringify({ ...after, from: 0 }) === JSON.stringify({ ...before, from: 0 }) && after.from.prod === W && after.from.beta === before.from.beta, '只改正式站的起算日', after.from)
await db.exec(PATCH); ok(JSON.stringify(await get()) === JSON.stringify(after), '重跑：不再變更')

let r = await call(A, 'act_sync'); ok(r.on && r.sg === 5 && r.pts === 5 && r.wk === W && new Date(r.end).toISOString() === '2027-01-03T16:00:00.000Z', '1/1 進村莊：簽到 +5，截止 1/4 00:00；套用前的場次不補算', [r.pts, r.wk, r.end])
await call(A, 'run_settle', { ...old.a, p_rev: (await sv(A)).rev }); ok((await wk(A, W)).pts === 5, '重送套用前的結算：不計點')
{ const tgt = async (u) => { const t = (await call(u, 'act_sync')).tasks.find((x) => x.k === 'week').tgt; return t.dg + '@' + t.df }, out = []
  for (const l of [[], ['goblin'], ['goblin', 'crypt'], ['goblin', 'crypt', 'castle'], ['goblin', 'crypt', 'castle', 'forge']]) { const U = await mk(); for (const d of l) await first(U, d); out.push(await tgt(U)) }
  ok(out.join() === 'goblin@0,crypt@0,castle@0,forge@0,forge@1', '第一週的指定挑戰：第四章，還沒解鎖就是目前打得到的最後一章', out) }
for (let i = 0; i < 10; i++) await run(A); ok(!(await wk(A, W)).pt.week, '通關過第一章的人：再打第一章不算指定挑戰'); await run(A, { dg: 'crypt' }); ok((await wk(A, W)).pts === 80, '1/1 手動打滿：簽到 5＋出征 30＋通關 20＋指定挑戰 25＝80', (await wk(A, W)).pt)
r = await call(A, 'act_claim', { p_rev: (await sv(A)).rev }); ok(r.ok && r.n === 1200 && (await sv(A)).data.dia === 1200, '領取三個階段：1,200 鑽', r.n)
r = await call(A, 'act_claim', { p_rev: (await sv(A)).rev }); ok(r.ok && r.n === 0 && (await sv(A)).data.dia === 1200, '再領一次：沒有重複', r.n)
for (const d of ['02', '03']) { await clock(`2027-01-${d} 20:00+08`); await call(A, 'act_sync') } ok((await wk(A, W)).pts === 90, '簽到三天、沒打團本：最多 90 點')
await db.query(`select public._act($1, 'prod', 'raid', 'r1', '{"win":true,"part":true,"n":4}')`, [A]); ok((await wk(A, W)).pts === 115, '再加四人團本：115 點')
const S = await mk(); await clock('2027-01-03 23:00+08'); await call(S, 'act_sync'); r = await call(S, 'act_claim', { p_rev: (await sv(S)).rev }); ok(r.n === 0, '只簽到：領不到')
const B = await mk(); await run(B); ok((await wk(B, W)).pts === 30, '（B：達成 25 點沒領）')
await clock('2027-01-04 00:10+08'); await db.query('select public._act_tick()'); await db.query('select public._act_tick()')
const m = async (u) => rows('select items from public.mails where user_id = $1', [u]); const ma = await m(A), mb = await m(B)
ok(ma.length === 1 && ma[0].items[0].n === 800 && mb.length === 1 && mb[0].items[0].n === 200 && !(await m(S)).length, '1/4 換週：沒領的階段各補一封信（A 800、B 200），沒過門檻的沒有', [ma, mb])
r = await call(A, 'act_sync'); ok(r.on && r.wk === '2027-01-04' && r.pts === 5 && r.tasks.find((t) => t.k === 'week').tgt.dg === 'goblin', '1/4 起第二週照原本的排程，從第一章輪替', [r.wk, r.pts])

await clock('2027-01-02 12:00+08'); await db.exec(BACK); ok(JSON.stringify(await get()) === JSON.stringify(before), '還原：設定和原本完全相同'); const C = await mk(); r = await call(C, 'act_sync'); await run(C); ok(r.on === false && (await wk(C, W)).pts === 0, '還原後：1/4 前不顯示、不計點')
ok(!(await one(`select 1 from public.asset_flags where kind = 'act_err'`)), '過程沒有計點錯誤')
console.log(fails ? `\n✗ ${fails}／${n} 項失敗` : `\n✓ ${n} 項全部通過`); process.exit(fails ? 1 : 0)
