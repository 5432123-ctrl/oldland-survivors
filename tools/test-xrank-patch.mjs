// 聖誕討伐貢獻排行榜更新檔的升級測試：v1.25.7 的 schema.sql＋patch-xrank.sql（套兩次）＝新版 schema.sql；還原檔讓既有函式回到舊版；發布檔只開正式站。
//   node tools/test-xrank-patch.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('../', import.meta.url)
const rd = (f) => fs.readFileSync(new URL(f, root), 'utf8').replace(/\r\n/g, '\n')
const BASE = process.env.XRANK_BASE || '4972178'
const old = execSync(`git show ${BASE}:supabase/schema.sql`, { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).replace(/\r\n/g, '\n')
let fails = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 500)); if (!c) fails++ }
const defs = async (db) => Object.fromEntries((await db.query(`select p.oid::regprocedure::text n, pg_get_functiondef(p.oid) d, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.prokind = 'f'`)).rows.map((r) => [r.n, r.d + '\n' + r.a]))
const tabs = async (db) => JSON.stringify((await db.query(`select table_name t, column_name c, data_type d, column_default f from information_schema.columns where table_schema = 'public' order by 1, 2`)).rows)
const A = await boot({ sql: [rd('supabase/schema.sql'), rd('supabase/loot.sql')] }), B = await boot({ sql: [old, rd('supabase/loot.sql')] })
const O0 = await defs(B.db)
// 套用前：一筆既有的貢獻紀錄與活動錢包（套用後要原封不動）
const u = (await B.db.query(`insert into auth.users (email) values ('a@example.test') returning id`)).rows[0].id
await B.db.query(`insert into public.xmas_acct (user_id, env, pts, box) values ($1, 'prod', 77, 2)`, [u])
await B.db.exec(rd('supabase/patch-xrank.sql')); await B.db.exec(rd('supabase/patch-xrank.sql'))
const da = await defs(A.db), db_ = await defs(B.db)
const diff = [...new Set([...Object.keys(da), ...Object.keys(db_)])].filter((k) => da[k] !== db_[k])
ok(diff.length === 0, '舊版＋更新檔（套兩次）的所有函式與權限＝新版 schema.sql', diff.slice(0, 8))
ok(await tabs(A.db) === await tabs(B.db), '資料表與欄位相同')
const cfg = async (db) => JSON.stringify((await db.query(`select v from public.game_config where k = 'xmas'`)).rows[0].v)
ok(await cfg(A.db) === await cfg(B.db), '活動設定相同（rank：正式站 off）')
const a = (await B.db.query(`select pts, box, rbox from public.xmas_acct where user_id = $1`, [u])).rows[0]
ok(a.pts === 77 && a.box === 2 && a.rbox === 0, '既有的活動錢包不變，紅裝寶箱從 0 開始', a)
ok((await B.db.query(`select count(*)::int c from public.xmas_rank_state where env = 'beta' and from_at is not null`)).rows[0].c === 1 && (await B.db.query(`select count(*)::int c from public.xmas_rank_state where env = 'prod'`)).rows[0].c === 0, 'Beta 的排行榜從套用時間開始算；正式站沒有狀態')
// 發布檔
{ const q = async (db) => (await db.query("select v -> 'rank' -> 'on' ->> 'prod' p, v -> 'rank' -> 'on' ->> 'beta' b, v -> 'on' ->> 'prod' x from public.game_config where k = 'xmas'")).rows[0]
    const r0 = await q(B.db); await B.db.exec(rd('supabase/release-xrank.sql')); await B.db.exec(rd('supabase/release-xrank.sql')); const r = await q(B.db)
    ok(r0.p === 'off' && r.p === 'all' && r.b === 'tester' && r.x === r0.x, '發布檔（套兩次）：rank.on.prod = all，Beta 與活動本身的開關不動', r)
    await B.db.exec(rd('supabase/release-xrank-rollback.sql')); ok((await q(B.db)).p === 'off', '發布還原檔：正式站關閉') }
await B.db.exec(rd('supabase/patch-xrank-rollback.sql'))
const O1 = await defs(B.db)
const d2 = [...new Set([...Object.keys(O0), ...Object.keys(O1)])].filter((k) => O0[k] !== O1[k])
ok(d2.length === 0, '還原檔：所有函式與權限回到舊版', d2.slice(0, 8))
ok(!(await B.db.query(`select v ? 'rank' x from public.game_config where k = 'xmas'`)).rows[0].x && (await B.db.query(`select to_regclass('public.xmas_rank_final') is not null x`)).rows[0].x, '還原後排行榜設定移除、資料表保留')
await B.db.exec(rd('supabase/patch-xrank.sql'))
ok(Object.keys(await defs(B.db)).length === Object.keys(da).length, '還原後可以再套用')
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
