// v1.13.1 勇者榜同分排序的自動測試（PGlite，正式 schema.sql＋loot.sql）
//   node tools/test-rank-1131.mjs
// 驗證：JOB 經驗由伺服器加上去時記下達成時間（job.<職業>.at）；存檔改不了 at；
//       同等級、同經驗時先達到的名次在前（名次不並列）；重新整理、重算、存檔都不會改變同分玩家的順序；
//       沒有 at 的舊紀錄用場次時間推算；等級、經驗的排序不變。
import { boot } from './pg-mock.mjs'
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args = {}) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const cfg = async () => (await one(`select v from public.game_config where k = 'loot'`)).v
// 用伺服器的 _job_add 加經驗（和結算、勇者手記同一個函式），寫回存檔
const addXp = async (uid, cls, xp) => {
    const d = (await getSave(uid)).data
    const r = await one(`select public._job_add($1::jsonb, $2, $3, (select v from public.game_config where k = 'loot')) r`, [JSON.stringify(d), cls, xp])
    await setSave(uid, r.r.d); return r.r
}
const rebuild = async () => { await db.query(`update public.job_rank_meta set at = null, tried = null`); await db.query(`select public._job_rank_build()`) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 帳號：P1、P2、P3 一般玩家；T 測試玩家（嚴格模式，驗證存檔檢查） ──
const P = []
for (const e of ['r1', 'r2', 'r3']) { const u = await user(e + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); await setSave(u, mkSave({ name: e, cls: 'knight' })); await db.query(`update public.profiles set name = $2 where id = $1`, [u, e]); P.push(u) }
const T = await user('rt@example.com'); await call(T, 'account_bootstrap'); await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await call(T, 'save_put', { p_data: mkSave(), p_rev: 0 }); await setSave(T, mkSave({ cls: 'knight' }))

// ── 1. _job_add 記下達成時間 ──
const t0 = Date.now()
let r = await addXp(P[1], 'knight', 500)
const at1 = r.d.job.knight.at
ok(typeof at1 === 'number' && at1 >= t0 - 5000 && at1 <= Date.now() + 5000, '加經驗時記下伺服器時間（毫秒）', r.d.job.knight)
await sleep(30)
r = await addXp(P[0], 'knight', 500)
ok(r.d.job.knight.at > at1, '後加經驗的玩家時間比較晚', [at1, r.d.job.knight.at])
const c0 = await cfg()
r = await one(`select public._job_add($1::jsonb, 'knight', 0, $2::jsonb) r`, [JSON.stringify((await getSave(P[1])).data), JSON.stringify(c0)])
ok(r.r.d.job.knight.at === at1, '沒有加到經驗：達成時間不變')
const maxd = { job: { knight: { lv: c0.job.max, xp: 0, xv: c0.job.xv, at: 123 } } }
r = await one(`select public._job_add($1::jsonb, 'knight', 999, $2::jsonb) r`, [JSON.stringify(maxd), JSON.stringify(c0)])
ok(r.r.d.job.knight.at === 123, '已滿級：再打也不改達成時間（先滿級的人一直在前）')

// ── 2. 存檔改不了達成時間 ──
await addXp(T, 'knight', 500)
let s = await getSave(T)
r = await call(T, 'save_put', { p_data: s.data, p_rev: s.rev })
ok(r.ok && !r.fixed, '原封不動送回（含 at）：不算修正', r)
s = await getSave(T); const tat = s.data.job.knight.at
const forged = JSON.parse(JSON.stringify(s.data)); forged.job.knight.at = 1
r = await call(T, 'save_put', { p_data: forged, p_rev: s.rev })
s = await getSave(T)
ok(r.ok && r.fixed && s.data.job.knight.at === tat, '用戶端把 at 改早：伺服器換回雲端的值', [r.fixed, s.data.job.knight.at, tat])
const dropped = JSON.parse(JSON.stringify(s.data)); delete dropped.job.knight.at
r = await call(T, 'save_put', { p_data: dropped, p_rev: s.rev })
s = await getSave(T)
ok(s.data.job.knight.at === tat, '用戶端拿掉 at：伺服器補回', s.data.job.knight)
const fake = JSON.parse(JSON.stringify(s.data)); fake.job.mage = { lv: 1, xp: 0, xv: c0.job.xv, at: 5 }
r = await call(T, 'save_put', { p_data: fake, p_rev: s.rev })
s = await getSave(T)
ok(s.data.job.mage && s.data.job.mage.at === undefined, '雲端沒有紀錄的職業：送來的 at 不收', s.data.job.mage)

// ── 3. 同分排序 ──
// P1 先、P0 後到達同樣的等級與經驗；P2 經驗較多（無論時間都在前）
await addXp(P[2], 'knight', 520)
await rebuild()
let R = await call(P[0], 'job_rank_get')
let L = R.top.knight.map((x) => x.n)
ok(L.join() === 'r3,r2,r1', '騎士榜：經驗多的第一；同等級同經驗時先達到的（r2）在前', R.top.knight)
ok(R.top.knight.map((x) => x.r).join() === '1,2,3', '同分不再並列：名次 1、2、3', R.top.knight)
ok(R.me.knight.r === 3 && R.top.all.map((x) => x.n).join() === 'r3,r2,r1', '我的名次與全職業榜一致', [R.me, R.top.all])
// 重新整理、重算、存檔都不改變
const s0 = await getSave(P[0]); await setSave(P[0], s0.data) // 模擬一次存檔（updated_at、rev 改變）
await db.query(`update public.saves set updated_at = now() + interval '1 hour' where user_id = $1`, [P[0]])
await db.query(`update public.profiles set updated_at = now() where id = any($1)`, [P]).catch(() => { })
for (let i = 0; i < 3; i++) { await rebuild(); R = await call(P[1], 'job_rank_get'); if (R.top.knight.map((x) => x.n).join() !== 'r3,r2,r1') break }
ok(R.top.knight.map((x) => x.n).join() === 'r3,r2,r1', '存檔、重新整理、重算 3 次：同分玩家順序不變', R.top.knight)
// 後到的玩家再打一場（經驗變多）就會超前：排序仍以等級、經驗為主
await addXp(P[0], 'knight', 10)
await rebuild(); R = await call(P[0], 'job_rank_get')
ok(R.top.knight.map((x) => x.n).join() === 'r3,r1,r2', '經驗變多的玩家照常往前（等級、經驗優先）', R.top.knight)

// ── 4. 舊紀錄（沒有 at）用場次時間推算 ──
const legacy = async (uid, xp, settled) => {
    const d = (await getSave(uid)).data; d.job = { archer: { lv: 1, xp, xv: c0.job.xv } }; await setSave(uid, d)
    await db.query(`insert into public.runs (user_id, dungeon, diff, cls, started_at, settled_at) values ($1, 'goblin', 0, 'archer', $2::timestamptz - interval '5 minutes', $2::timestamptz)`, [uid, settled])
}
await legacy(P[0], 40, '2026-12-01T10:00:00Z'); await legacy(P[1], 40, '2026-12-02T10:00:00Z')
await rebuild(); R = await call(P[0], 'job_rank_get')
ok(R.top.archer.map((x) => x.n).join() === 'r1,r2' && R.top.archer[1].r === 2, '舊紀錄：最後一場結算較早的在前', R.top.archer)
await db.query(`insert into public.run_obs (run, user_id, at, cls, jobxp) values (gen_random_uuid(), $1, '2026-11-30T00:00:00Z', 'archer', 40)`, [P[1]])
await rebuild(); R = await call(P[0], 'job_rank_get')
ok(R.top.archer.map((x) => x.n).join() === 'r2,r1', '舊紀錄：有逐場紀錄（最後一次拿到 JOB 經驗）時以它為準', R.top.archer)
await addXp(P[0], 'archer', 1)
await rebuild(); R = await call(P[0], 'job_rank_get')
ok(R.top.archer[0].n === 'r1', '舊紀錄的玩家之後拿到經驗：改用伺服器記下的時間', R.top.archer)

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
