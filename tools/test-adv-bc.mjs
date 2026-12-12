// 正式二轉流程（Beta v180）：二轉達成廣播 job_adv_bc 的自動測試（PGlite，正式 schema.sql + loot.sql + loot-beta.sql）
//   node tools/test-adv-bc.mjs
// 驗證：一般玩家在正式設定下永遠不會廣播；測試玩家只在 Beta 廣播、要一轉滿級；同一條職業線只廣播一次；不改存檔；
//       舊版 schema（沒有這個函式）＋ patch-adv-bc.sql 套兩次 ＝ 新版。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) } else console.log('✓ ' + msg) }
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const rec = (lv, o = {}) => ({ lv, xp: 0, n: {}, load: null, rs: 0, xv: 2, ...o })
{
    const { db, rpc, user } = await boot({ beta: true })
    const call = async (uid, fn, args, cl) => { const r = await rpc(uid, fn, args, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
    const bcs = async () => (await db.query(`select env, kind, ukey, data from public.world_bc where kind = 'adv' order by id`)).rows
    const A = await user('bc-a@example.com'), B = await user('bc-b@example.com'), C = await user('bc-c@example.com')
    for (const u of [A, B, C]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
    await db.query(`update public.profiles set role = 'tester', name = '測試甲' where id = $1`, [A])
    await db.query(`update public.profiles set name = '玩家乙' where id = $1`, [B])
    await db.query(`update public.profiles set role = 'tester', name = '測試丙' where id = $1`, [C])
    await setSave(A, mkSave({ cls: 'paladin', job: { knight: rec(50), paladin: rec(1, { n: { hsword: 1 } }) } }))
    await setSave(B, mkSave({ cls: 'knight', job: { knight: rec(50) } }))
    await setSave(C, mkSave({ cls: 'knight', job: { knight: rec(49) } }))
    const s0 = (await db.query(`select data, rev from public.saves where user_id = $1`, [A])).rows[0]
    let r = await call(B, 'job_adv_bc', { p_cls: 'paladin' }, 'prod.180.1')
    ok(r.ok === false && !(await bcs()).length, '一般玩家（一轉 Lv50）：正式設定沒有二轉 → 不廣播', r)
    r = await call(B, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    ok(r.ok === false, '一般玩家從 Beta 呼叫也一樣（伺服器設定決定，不看用戶端）', r)
    r = await call(A, 'job_adv_bc', { p_cls: 'paladin' }, 'prod.180.1')
    ok(r.ok === false && !(await bcs()).length, '測試玩家在正式服：不廣播（測試帳號不上正式服的系統公告）', r)
    r = await call(A, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    let L = await bcs()
    ok(r.ok === true && r.bc > 0 && L.length === 1 && L[0].env === 'beta' && L[0].data.c === 'paladin' && L[0].data.n === '測試甲', '測試玩家在 Beta、一轉 Lv50：廣播一則（env = beta、職業、名稱）', { r, L })
    r = await call(A, 'job_adv_bc', { p_cls: 'darkknight' }, 'beta.180.1')
    ok(r.ok === false && (await bcs()).length === 1, '同一條職業線的第二個分支：不再廣播（每個帳號每條職業線一則）', r)
    r = await call(A, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    ok(r.ok === false && (await bcs()).length === 1, '重送：不重複', r)
    r = await call(C, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    ok(r.ok === false && (await bcs()).length === 1, '一轉 Lv49：沒有資格 → 不廣播', r)
    r = await call(C, 'job_adv_bc', { p_cls: 'knight' }, 'beta.180.1')
    ok(r.ok === false, '不是二轉職業：不廣播', r)
    r = await call(C, 'job_adv_bc', { p_cls: null }, 'beta.180.1')
    ok(r.ok === false, '參數是空的：ok = false、不報錯', r)
    r = await call(null, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    ok(r.ok === false || r._err, '沒有登入：不廣播', r)
    const s1 = (await db.query(`select data, rev from public.saves where user_id = $1`, [A])).rows[0]
    ok(s1.rev === s0.rev && JSON.stringify(s1.data) === JSON.stringify(s0.data), '存檔完全沒有變（版本、內容）')
    await db.query(`update public.profiles set banned = true where id = $1`, [C])
    await db.query(`update public.saves set data = jsonb_set(data, '{job,knight,lv}', '50') where user_id = $1`, [C])
    r = await call(C, 'job_adv_bc', { p_cls: 'paladin' }, 'beta.180.1')
    ok(r.ok === false, '停權帳號：不廣播', r)
    r = await call(A, 'bc_list', { p_after: 0 }, 'beta.180.1')
    ok(r.rows && r.rows.some((x) => x.kind === 'adv' && x.d.c === 'paladin'), 'Beta 的 bc_list 讀得到這則', r)
    r = await call(B, 'bc_list', { p_after: 0 }, 'prod.180.1')
    ok(r.rows && !r.rows.some((x) => x.kind === 'adv'), '正式服的 bc_list 讀不到（環境分開）', r)
}
// ── 舊版 schema ＋ 更新檔（套兩次）＝ 新版 ──
{
    const cur = read('../supabase/schema.sql').replace(/\r\n/g, '\n')
    const a = cur.indexOf('\n-- 二轉達成的全服廣播（Beta v180）'), z = cur.indexOf('grant execute on function public.job_adv_bc(text) to authenticated;')
    const old = cur.slice(0, a) + cur.slice(z + 'grant execute on function public.job_adv_bc(text) to authenticated;'.length)
    const { db } = await boot({ beta: true, sql: [old, read('../supabase/loot.sql'), read('../supabase/loot-beta.sql')] })
    ok(!(await db.query(`select 1 from pg_proc where proname = 'job_adv_bc'`)).rows.length, '舊版 schema 沒有 job_adv_bc')
    const patch = read('../supabase/patch-adv-bc.sql'); await db.exec(patch); await db.exec(patch)
    const def = async (d) => (await d.query(`select pg_get_functiondef('public.job_adv_bc(text)'::regprocedure) f`)).rows[0].f
    const { db: d2 } = await boot({ beta: true })
    ok((await def(db)).replace(/\r/g, '') === (await def(d2)).replace(/\r/g, ''), '更新檔套兩次後的函式定義 ＝ 新版 schema.sql')
    await db.exec(read('../supabase/patch-adv-bc-rollback.sql')); await db.exec(read('../supabase/patch-adv-bc-rollback.sql'))
    ok(!(await db.query(`select 1 from pg_proc where proname = 'job_adv_bc'`)).rows.length, '還原檔（套兩次）拿掉函式')
}
console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
