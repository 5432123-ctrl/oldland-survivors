// v1.13.1 修補檔演練（PGlite）：v1.13.0（b5fe7ac）的 schema＋loot → 先套用 patch-1131-fx.sql（Beta 測試時就套用，兩次；只多 enh_fx_ok、其他函式不變）
//   → 再套用 patch-1131.sql（正式發布時，兩次）→ 所有函式和完整的 schema.sql 逐字相同、索引存在；
//   既有玩家的存檔與勇者榜資料不變（只有重算時排序規則不同）；回復檔（兩次）→ 函式回到 v1.13.0、索引拿掉。
//   node tools/test-patch-1131.mjs
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { boot } from './pg-mock.mjs'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const old = (p) => execSync('git show b5fe7ac:' + p, { maxBuffer: 1 << 26 }).toString()
const { db, rpc, user } = await boot({ sql: [old('supabase/schema.sql'), old('supabase/loot.sql')] })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const HASH = `select string_agg(p.oid::regprocedure::text || '=' || md5(replace(pg_get_functiondef(p.oid), chr(13), '')), ',' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f'`
const IDX = `select count(*)::int c from pg_indexes where schemaname = 'public' and indexname = 'run_obs_user'`
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, name: '勇者', cls: 'knight', ...o })
const A = await user('a@x'); await call(A, 'account_bootstrap'); await call(A, 'save_put', { p_data: mkSave(), p_rev: 0 })
await db.query(`update public.saves set data = jsonb_set(data, '{job}', '{"knight":{"lv":5,"xp":3,"cum":120}}') where user_id = $1`, [A])
const s0 = await one(`select data, rev from public.saves where user_id = $1`, [A]), h0 = (await one(HASH)).h
ok((await one(IDX)).c === 0, '套用前：沒有 run_obs_user 索引')

const FXN = `select count(*)::int c from pg_proc where proname = 'enh_fx_ok'`
const HASH0 = HASH.replace("p.prokind = 'f'", "p.prokind = 'f' and p.proname <> 'enh_fx_ok'")
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-1131-fx.sql'))
ok((await one(FXN)).c === 1 && (await one(HASH0)).h === h0.split(',').filter((x) => !x.startsWith('enh_fx_ok(')).join(','), '套用 fx 修補兩次：多了 enh_fx_ok，其他函式和 v1.13.0 相同')
ok(JSON.stringify(await one(`select data, rev from public.saves where user_id = $1`, [A])) === JSON.stringify(s0), '套用 fx 修補不動玩家存檔')
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-1131.sql'))
{
    const ref = await boot({ sql: [read('supabase/schema.sql'), old('supabase/loot.sql')] })
    ok((await one(HASH)).h === (await ref.db.query(HASH)).rows[0].h, '套用兩次後：所有函式和完整的 schema.sql 逐字相同')
}
ok((await one(IDX)).c === 1, '套用後：run_obs_user 索引存在')
const s1 = await one(`select data, rev from public.saves where user_id = $1`, [A])
ok(JSON.stringify(s1) === JSON.stringify(s0), '套用修補不動玩家存檔（沒有 at 的舊紀錄照舊）')
{
    const r = await call(A, 'save_put', { p_data: s1.data, p_rev: s1.rev })
    const s2 = await one(`select data from public.saves where user_id = $1`, [A])
    ok(r.ok && s2.data.job.knight.lv === 5 && !s2.data.job.knight.at, '舊紀錄（沒有 at）照常存檔，不會被補上或擋下', r)
    const n2 = await one(`select public._job_rank_build() n`)
    ok(n2.n >= 1, '套用後勇者榜可以重算', n2)
}
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-1131-rollback.sql'))
for (let i = 0; i < 2; i++) await db.exec(read('supabase/patch-1131-fx-rollback.sql'))
ok((await one(HASH)).h === h0, '兩份回復檔各執行兩次後：函式回到 v1.13.0（enh_fx_ok 移除）')
ok((await one(IDX)).c === 0, '回復後：索引拿掉')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
