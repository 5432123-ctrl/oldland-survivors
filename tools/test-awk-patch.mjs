// patch-awk.sql 的演練（PGlite）：目前正式版的 schema（git HEAD）→ 套用 patch → 還原 → 再套用一次（可重複執行）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || 'HEAD'
const old = execSync(`git show ${ref}:supabase/schema.sql`, { maxBuffer: 1 << 26 }).toString(), loot = fs.readFileSync('supabase/loot.sql', 'utf8')
const { db } = await boot({ sql: [old, loot] })
let n = 0, f = 0; const ok = (c, m) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m) }
const fns = async () => (await db.query(`select count(*)::int c from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like any (array['_awk\_%', 'awk\_%'])`)).rows[0].c
ok(await fns() === 0, '套用前：沒有覺醒函式')
await db.exec(fs.readFileSync('supabase/patch-awk.sql', 'utf8'))
ok(await fns() === 6, '套用後：6 個函式')
const cfg = (await db.query(`select v from public.game_config where k = 'awk'`)).rows[0]
ok(cfg && cfg.v.on.prod === 'off' && cfg.v.on.beta === 'tester', '設定：正式站 off、Beta tester')
await db.exec(fs.readFileSync('supabase/patch-awk.sql', 'utf8')); ok(await fns() === 6, '重複套用不出錯')
await db.exec(fs.readFileSync('supabase/patch-awk-rollback.sql', 'utf8'))
ok(await fns() === 0 && !(await db.query(`select 1 from public.game_config where k = 'awk'`)).rows.length, '還原：函式與設定都移除')
ok(!(await db.query(`select 1 from information_schema.columns where table_name = 'soul_tdia' and column_name = 'awt'`)).rows.length, '還原：試穿欄位移除')
await db.exec(fs.readFileSync('supabase/patch-awk.sql', 'utf8')); ok(await fns() === 6, '還原後可以再套用')
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
