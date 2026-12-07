// v1.4.0 資料庫更新演練（回溯沙漏）：node tools/verify-patch-140.mjs [線上目前的版本 commit=HEAD]
// 在 PGlite 確認：
//   1. 線上版本＋patch-v1.4.0.sql（執行兩次）＝ 整份新版 schema.sql（掉落設定仍是舊的 loot.sql）：函式、權限、資料表、設定完全相同
//   2. 再套新版 loot.sql ＝ 整份新版 schema.sql＋loot.sql
//   3. 線上版本＋更新檔＋patch-v1.4.0-rollback.sql ＝ 線上版本（可以完整還原）
//   4. 每一步既有存檔、帳號、設定、重啟紀錄、首通紀錄一個位元組都不變
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), ref = process.argv[2] || 'HEAD'
const read = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const show = (f) => execSync(`git show ${ref}:${f}`, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 }).replace(/\r\n/g, '\n')
const S = read('supabase/schema.sql'), L = read('supabase/loot.sql'), O = show('supabase/schema.sql'), OL = show('supabase/loot.sql')
const P = read('supabase/patch-v1.4.0.sql'), RB = read('supabase/patch-v1.4.0-rollback.sql')
const CR = String.fromCharCode(13)
const sig = async (db) => new Map([...(await db.query(`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' k, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' order by 1`)).rows,
    ...(await db.query(`select 'cfg:' || k k, v::text v from public.game_config order by k`)).rows,
    ...(await db.query(`select 'col:' || table_name || '.' || column_name k, data_type || coalesce(column_default, '') v from information_schema.columns where table_schema = 'public' order by 1`)).rows,
    ...(await db.query(`select 'tbl:' || c.relname k, c.relrowsecurity::text || coalesce(c.relacl::text, '') v from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows].map((x) => [x.k, String(x.v).split(CR).join('')]))
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
const A = await boot({ sql: [O, OL] })
const u = await A.user('p@example.com'), gm = await A.user('gm@example.com')
await A.rpc(gm, 'account_bootstrap', {}); await A.db.query(`update public.profiles set role = 'gm' where id = $1`, [gm])
await A.rpc(u, 'account_bootstrap', {})
await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {}, job: { knight: { lv: 12, xp: 300, xv: 2, n: {} } } }, p_rev: 0 })
await A.rpc(gm, 'gm_restart_set', { p_ch: 'beta', p_minutes: 30, p_reason: '舊排程', p_msg: '', p_min_v: 0, p_lock: 5 })
const snap = async () => JSON.stringify([(await A.db.query('select user_id, data, rev, updated_at from public.saves order by user_id')).rows,
    (await A.db.query('select id, role, banned, name from public.profiles order by id')).rows, (await A.db.query('select * from public.restarts order by id')).rows,
    (await A.db.query('select count(*) from public.run_firsts')).rows, (await A.db.query('select count(*) from public.mails')).rows])
const s0 = await snap(), sigOld = await sig(A.db)
await A.db.exec(P); await A.db.exec(P); await A.refresh()
const B = await boot({ sql: [S, OL] })
const d1 = diff(await sig(A.db), await sig(B.db)), k1 = (await snap()) === s0
// 更新後、套 loot.sql 前：舊設定沒有回溯沙漏，預覽與使用都不會出錯、不會改資料
const pv = (await A.rpc(u, 'jobreset_preview', {})).body
const k1b = (await snap()) === s0
await A.db.exec(L); await A.refresh()
const C = await boot({ sql: [S, L] })
const d2 = diff(await sig(A.db), await sig(C.db)), k2 = (await snap()) === s0
// 還原演練：另一個資料庫做「舊版＋更新檔＋還原檔」
const D = await boot({ sql: [O, OL] })
await D.db.exec(P); await D.db.exec(RB); await D.db.exec(RB); await D.refresh()
const d3 = diff(await sig(D.db), sigOld)
console.log(`patch-v1.4.0.sql ${(P.length / 1024).toFixed(1)} KB、rollback ${(RB.length / 1024).toFixed(1)} KB`)
console.log(`1. ${ref}＋更新檔（兩次） vs 新版 schema＋舊 loot：${d1.length ? '不同 ✗ ' + d1.join('、') : '完全相同 ✓'}；資料${k1 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`   套 loot 前預覽：${JSON.stringify({ ok: pv.ok, total: pv.total, books: pv.books, have: pv.have })}；資料${k1b ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`2. 再套新版 loot.sql vs 新版 schema＋loot：${d2.length ? '不同 ✗ ' + d2.join('、') : '完全相同 ✓'}；資料${k2 ? '沒變 ✓' : '被改動 ✗'}`)
console.log(`3. ${ref}＋更新檔＋還原檔（兩次） vs ${ref}：${d3.length ? '不同 ✗ ' + d3.join('、') : '完全相同 ✓'}`)
process.exit(!d1.length && !d2.length && !d3.length && k1 && k1b && k2 ? 0 : 1)
