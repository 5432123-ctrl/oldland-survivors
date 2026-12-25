// v1.25.4 上線 SQL 演練：線上版本（c96c5b3）＋ release-1254.sql（兩次）→ 函式等於新版、正式站開關打開、其他設定不變；再還原。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n'), rd = (f) => lf(fs.readFileSync(new URL(f, root), 'utf8')), git = (f, r = 'c96c5b3') => lf(execSync(`git show ${r}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 27 }))
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x)) }
const L = git('supabase/loot.sql'), [A, B] = await Promise.all([boot({ sql: [git('supabase/schema.sql'), L] }), boot({ sql: [git('supabase/schema.sql', '88ada67'), L] }) /* 新版＝v1.25.4 上線當時的 schema */])
const fn = async (d) => JSON.stringify((await d.db.query(`select p.proname, replace(pg_get_functiondef(p.oid), chr(13), '') f, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows)
const cfg = async () => (await A.db.query(`select k, v from public.game_config order by k`)).rows, old = await cfg(), f0 = await fn(A)
for (let i = 0; i < 2; i++) await A.db.exec(rd('supabase/release-1254.sql'))
ok(await fn(A) === await fn(B), '函式與權限＝新版（套兩次）')
const now = await cfg(), H = now.find((r) => r.k === 'bc').v; ok(H.new.prod === 'all' && H.new.beta === 'all', '新公告規則已打開', H)
const strip = (a) => JSON.stringify(a.filter((r) => r.k !== 'bc').map((r) => [r.k, Object.entries(r.v).sort()])); ok(strip(now) === strip(old), '其他設定都沒變')
await A.db.exec(rd('supabase/release-1254-rollback.sql')); const h2 = (await cfg()).find((r) => r.k === 'bc').v; ok(h2.new.prod === 'off' && h2.new.beta === 'all', '還原：只關正式站', h2)
await A.db.exec(rd('supabase/patch-bcrule-rollback.sql')); ok(await fn(A) === f0 && strip(await cfg()) === strip(old), '完整還原＝上線前')
process.exit(bad ? 1 : 0)
