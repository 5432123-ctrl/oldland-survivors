// 勇者榜改版修補檔演練（PGlite）：目前已發布的 schema（HEAD）＋loot → 建立玩家與既有的滿級紀錄、跑舊勇者榜
//   → 套用 patch-rank.sql 兩次 → 所有函式、資料表和完整的 schema.sql 相同；既有存檔一字不變；滿級時間已還原；新勇者榜可用、舊勇者榜照常
//   → 回復檔兩次 → 函式回到套用前、新資料表移除、存檔仍不變。
//   node tools/test-patch-rank.mjs [基準 commit，預設 HEAD]
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const BASE = process.argv[2] || 'HEAD'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const old = (p) => execSync(`git show ${BASE}:${p}`, { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user, refresh } = await boot({ sql: [old('supabase/schema.sql'), read('supabase/loot.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const HASH = `select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`
const COLS = `select string_agg(table_name || '.' || column_name || ':' || data_type, ',' order by table_name, ordinal_position) h from information_schema.columns where table_schema = 'public'`
const TRG = `select string_agg(tgname, ',' order by tgname) h from pg_trigger where not tgisinternal and tgrelid = 'public.saves'::regclass`
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, name: '勇者', cls: 'knight', ...o })
const U = []
for (const [e, job] of [['a', { knight: { lv: 50, xp: 0, xv: 2, at: Date.parse('2026-12-11T00:00:00Z') } }], ['b', { mage: { lv: 50, xp: 0, xv: 2 } }], ['c', { archer: { lv: 12, xp: 30, xv: 2 } }]]) {
    const u = await user(e + '@x'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`update public.saves set data = jsonb_set(data, '{job}', $2::jsonb) where user_id = $1`, [u, JSON.stringify(job)]); U.push(u)
}
await db.query(`insert into public.run_obs (run, user_id, at, started_at, cls, jobxp, job_lv) values (gen_random_uuid(), $1, '2026-12-09T14:41:58Z', '2026-12-09T14:32:00Z', 'mage', 1262, 50)`, [U[1]])
const SAVES = `select string_agg(user_id::text || md5(data::text) || rev, ',' order by user_id) h from public.saves`
const s0 = (await one(SAVES)).h, h0 = (await one(HASH)).h, c0 = (await one(COLS)).h
const r0 = await call(U[2], 'job_rank_get')
ok(r0.top && r0.top.all.length === 3, '套用前：舊勇者榜可用', r0)
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-rank.sql'))
await refresh()
{
    const ref = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql')] })
    ok((await one(HASH)).h === (await ref.db.query(HASH)).rows[0].h, '套用兩次後：所有函式和完整的 schema.sql 逐字相同')
    ok((await one(COLS)).h === (await ref.db.query(COLS)).rows[0].h, '套用兩次後：所有資料表欄位和完整的 schema.sql 相同')
    ok((await one(TRG)).h === (await ref.db.query(TRG)).rows[0].h, '存檔觸發器和完整的 schema.sql 相同', (await one(TRG)).h)
}
ok((await one(SAVES)).h === s0, '套用修補不動任何玩家存檔')
const jr = (await db.query(`select u.email, j.cls, j.src, j.at from public.job_reach j join auth.users u on u.id = j.user_id order by u.email`)).rows
ok(jr.length === 2 && jr[0].src === 'save' && new Date(jr[0].at).toISOString() === '2026-12-11T00:00:00.000Z' && jr[1].src === 'obs' && new Date(jr[1].at).toISOString() === '2026-12-09T14:41:58.000Z', '既有的滿級時間已還原（save／obs），未滿級的不建立', jr)
const R = await call(U[2], 'rank_get')
ok(R.top && R.top.all.map((x) => x.r).join() === '1,2,3' && R.top.all[0].c === 'mage' && R.me.all.r === 3, '新勇者榜：先滿級的法師第 1、騎士第 2、弓手第 3', R)
const r1 = await call(U[2], 'job_rank_get')
ok(r1.top && r1.top.all.length === 3, '套用後：舊勇者榜（正式站舊版用戶端）照常可用', r1)
await db.query(`update public.saves set data = jsonb_set(data, '{job,archer,lv}', '50') where user_id = $1`, [U[2]])
ok((await one(`select src from public.job_reach where user_id = $1 and cls = 'archer'`, [U[2]])).src === 'live', '套用後：存檔觸發器記下新的滿級時間')
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-rank-rollback.sql'))
ok((await one(HASH)).h === h0 && (await one(COLS)).h === c0 && !(await one(TRG)).h, '回復檔執行兩次後：函式、資料表、觸發器都回到套用前')
await db.query(`update public.saves set data = jsonb_set(data, '{job,archer,lv}', '12') where user_id = $1`, [U[2]])
ok((await one(SAVES)).h === s0, '回復後存檔照常寫入，資料不變')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
