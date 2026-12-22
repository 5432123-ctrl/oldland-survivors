// 聖誕節活動更新檔的升級測試：舊版（v1.21.0）的 schema.sql＋patch-xmas.sql（套兩次）＝新版 schema.sql；還原檔讓四個既有函式回到舊版。
//   node tools/test-xmas-patch.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.XMAS_BASE || 'b6097d4'
const old = execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
let fails = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 500)); if (!c) fails++ }
const defs = async (db) => Object.fromEntries((await db.query(`select p.oid::regprocedure::text n, pg_get_functiondef(p.oid) d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prokind = 'f'`)).rows.map((r) => [r.n, r.d + '\n' + r.a]))
const tabs = async (db) => JSON.stringify((await db.query(`select table_name t, column_name c, data_type d, column_default f from information_schema.columns where table_schema = 'public' order by 1, ordinal_position`)).rows)
const A = await boot({ sql: [rd('supabase/schema.sql'), rd('supabase/loot.sql')] }), B = await boot({ sql: [old, rd('supabase/loot.sql')] })
const O0 = await defs(B.db)
await B.db.exec(rd('supabase/patch-xmas.sql')); await B.db.exec(rd('supabase/patch-xmas.sql'))
const da = await defs(A.db), db_ = await defs(B.db)
const diff = [...new Set([...Object.keys(da), ...Object.keys(db_)])].filter((k) => da[k] !== db_[k])
ok(diff.length === 0, '舊版＋更新檔（套兩次）的所有函式與權限＝新版 schema.sql', diff.slice(0, 8))
ok(await tabs(A.db) === await tabs(B.db), '資料表與欄位相同')
const cfg = async (db) => JSON.stringify((await db.query(`select k, v from public.game_config where k in ('xmas', 'pets') order by k`)).rows)
ok(await cfg(A.db) === await cfg(B.db), '活動設定相同')
ok((await B.db.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname = 'wb_events_kind_check'`)).rows[0].d.includes('xmas'), 'wb_events.kind 接受 xmas')
await B.db.exec(rd('supabase/patch-xmas-rollback.sql'))
const O1 = await defs(B.db)
const d2 = [...new Set([...Object.keys(O0), ...Object.keys(O1)])].filter((k) => O0[k] !== O1[k])
ok(d2.length === 0, '還原檔：所有函式與權限回到舊版', d2.slice(0, 8))
ok((await B.db.query(`select count(*)::int c from public.game_config where k = 'xmas'`)).rows[0].c === 0 && (await B.db.query(`select to_regclass('public.pets') is not null x`)).rows[0].x, '還原後活動設定移除、寵物資料表保留')
await B.db.exec(rd('supabase/patch-xmas.sql'))
ok(Object.keys(await defs(B.db)).length === Object.keys(da).length, '還原後可以再套用')
// v1.22.0 發布檔：開放正式站、世界 BOSS 最低版本 311；可重複執行；還原檔關閉
{ const q = async () => (await A.db.query("select (select v -> 'on' ->> 'prod' from public.game_config where k = 'xmas') o, (select v -> 'on' ->> 'beta' from public.game_config where k = 'xmas') b, (select v -> 'cv' ->> 'prod' from public.game_config where k = 'wb') c, (select v -> 'on' from public.game_config where k = 'wb') w")).rows[0]
    const w0 = JSON.stringify((await q()).w); await A.db.exec(rd('supabase/release-xmas.sql')); await A.db.exec(rd('supabase/release-xmas.sql')); const r = await q()
    ok(r.o === 'all' && r.b === 'tester' && r.c === '311' && JSON.stringify(r.w) === w0, '發布檔（套兩次）：xmas.on.prod = all、Beta 不變、wb.cv.prod = 311、世界 BOSS 開關不動', r)
    await A.db.exec(rd('supabase/release-xmas-rollback.sql')); const r2 = await q(); ok(r2.o === 'off' && r2.b === 'tester' && r2.c === '299', '發布還原檔：正式站關閉、最低版本改回', r2) }
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
