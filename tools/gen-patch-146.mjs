// v1.4.6 資料庫更新檔（副本競速紀錄的唯讀查詢 dg_fast_get）：
//   node tools/gen-patch-146.mjs [線上目前的版本 commit=HEAD]  →  supabase/patch-v1.4.6.sql、supabase/patch-v1.4.6-rollback.sql
// 只新增一個唯讀函式，不改任何既有函式、資料表或設定，正式服的舊版用戶端不受影響。PGlite 演練：
//   1. 線上版本＋更新檔（執行兩次）＝ 整份新版 schema.sql，既有存檔、帳號、首通與通關紀錄一個位元組都不變
//   2. 線上版本＋更新檔＋還原檔（執行兩次）＝ 線上版本
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const fns = (src) => { const m = new Map(), re = /^create or replace function public\.(\w+)\(/gm; let x
    while ((x = re.exec(src))) { const e = src.indexOf('$$;', src.indexOf('$$', x.index) + 2); m.set(x[1], src.slice(x.index, e + 3)) }
    return m }
const oldF = fns(O), newF = fns(S)
const changed = [...newF.keys()].filter((k) => oldF.has(k) && oldF.get(k) !== newF.get(k)), added = [...newF.keys()].filter((k) => !oldF.has(k)), removed = [...oldF.keys()].filter((k) => !newF.has(k))
if (changed.length || removed.length || added.join() !== 'dg_fast_get') throw new Error(`函式變動和預期不同：新增 ${added} 變更 ${changed} 刪除 ${removed}`)
const mark = '-- ───────────────────────── 副本競速紀錄（v1.4.6）'
if (S.indexOf(mark) < 0) throw new Error('找不到 v1.4.6 段落')
const sec = S.slice(S.indexOf(mark)).trimEnd()
const patch = `-- OLDLAND Survivors 資料庫更新 v1.4.6：副本競速紀錄的唯讀查詢。由 tools/gen-patch-146.mjs 產生，請勿手動修改。
-- 在 OLDLAND Survivors 專用 Supabase 專案的 SQL Editor 整份執行一次（可重複執行）。
-- 只新增函式 dg_fast_get()（讀 clear_records／run_firsts／profiles），不改任何既有函式、資料表、設定、存檔或資產；正式服用戶端不會呼叫它。
-- 回退：執行 supabase/patch-v1.4.6-rollback.sql。
begin;
${sec}
commit;
`
const rollback = `-- OLDLAND Survivors 資料庫還原 v1.4.6 → v1.4.5。由 tools/gen-patch-146.mjs 產生，請勿手動修改。可重複執行。只刪除唯讀查詢 dg_fast_get()。
begin;
drop function if exists public.dg_fast_get();
commit;
`
fs.writeFileSync(new URL('supabase/patch-v1.4.6.sql', root), patch)
fs.writeFileSync(new URL('supabase/patch-v1.4.6-rollback.sql', root), rollback)
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, case when k = 'spec' then 'random' else v::text end v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'idx:' || indexname k, indexdef v from pg_indexes where schemaname = 'public' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('').replace(/\{([^{}]*=[^{}]*)\}$/, (m, g) => '{' + g.split(',').sort().join(',') + '}')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const seed = async (A) => {
    const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {})
    await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
    await A.db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    await A.db.query(`insert into public.clear_records (user_id, dungeon, diff, secs, cls) values ($1, 'goblin', 0, 600, 'knight') on conflict do nothing`, [u])
    return u
}
const snap = async (A) => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query('select * from public.run_firsts order by 1, 2, 3')).rows,
    (await A.db.query('select * from public.clear_records order by 1, 2, 3')).rows])
const A = await boot({ sql: [O, OL] }), u = await seed(A), s0 = await snap(A), sigOld = await sig(A.db)
await A.db.exec(patch); await A.db.exec(patch); await A.refresh()
const B = await boot({ sql: [S, L] }), d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap(A)) === s0
const r = (await A.rpc(u, 'dg_fast_get', {})).body, live = r && r.top && r.top['goblin@0'] && r.top['goblin@0'].s === 600 && r.me['goblin@0'] === 600
await A.db.exec(rollback); await A.db.exec(rollback); await A.refresh()
const d2 = diff(await sig(A.db), sigOld), k2 = (await snap(A)) === s0
console.log(`patch-v1.4.6.sql ${(patch.length / 1024).toFixed(1)} KB；新增 ${added}`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}；更新後查詢 ${live ? '正常 ✓' : '異常 ✗ ' + JSON.stringify(r)}`)
console.log(`2. 還原檔（兩次） vs ${ref}：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}；資料${k2 ? '沒變 ✓' : '被改動 ✗'}`)
process.exit(!d1.length && !d2.length && k1 && k2 && live ? 0 : 1)
