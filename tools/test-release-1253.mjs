// v1.25.3 上線 SQL 演練：線上版本（20b7918）＋ release-1253.sql（兩次）→ 函式等於新版、正式站開關打開、其他設定不變；再還原。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n'), rd = (f) => lf(fs.readFileSync(new URL(f, root), 'utf8')), git = (f) => lf(execSync(`git show 20b7918:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 27 }))
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x)) }
const L = git('supabase/loot.sql'), [A, B] = await Promise.all([boot({ sql: [git('supabase/schema.sql'), L] }), boot({ sql: [rd('supabase/schema.sql'), L] })])
const fn = async (d) => JSON.stringify((await d.db.query(`select p.proname, replace(pg_get_functiondef(p.oid), chr(13), '') f, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows)
const cfg = async () => (await A.db.query(`select k, v from public.game_config order by k`)).rows, old = await cfg(), f0 = await fn(A)
for (let i = 0; i < 2; i++) await A.db.exec(rd('supabase/release-1253.sql'))
ok(await fn(A) === await fn(B), '函式與權限＝新版（套兩次）')
const now = await cfg(), H = now.find((r) => r.k === 'hunt').v; ok(H.fair.prod === 'all' && H.fair.beta === 'all', '扣時規則已打開', H.fair)
delete H.fair; const strip = (a) => JSON.stringify(a.map((r) => [r.k, Object.entries(r.v).sort()])); ok(strip(now) === strip(old), '其他設定都沒變')
await A.db.exec(rd('supabase/release-1253-rollback.sql')); const h2 = (await cfg()).find((r) => r.k === 'hunt').v; ok(h2.fair.prod === 'off' && h2.fair.beta === 'all', '還原：只關正式站', h2.fair)
await A.db.exec(rd('supabase/patch-huntfair-rollback.sql')); ok(await fn(A) === f0 && strip(await cfg()) === strip(old), '完整還原＝上線前')
process.exit(bad ? 1 : 0)
