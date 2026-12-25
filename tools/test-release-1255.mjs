// v1.25.5 上線 SQL 演練：線上版本（88ada67）＋ release-1255.sql（兩次）→ 函式等於新版、兩站都停止隨機藥水、其他設定與存檔不變、實際抽不到藥水；再還原。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const root = new URL('..', import.meta.url), lf = (s) => s.replace(/\r\n/g, '\n'), rd = (f) => lf(fs.readFileSync(new URL(f, root), 'utf8')), git = (f, r = '88ada67') => lf(execSync(`git show ${r}:${f}`, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 27 }))
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, c ? '' : JSON.stringify(x)) }
const L = git('supabase/loot.sql'), [A, B] = await Promise.all([boot({ sql: [git('supabase/schema.sql'), L] }), boot({ sql: [git('supabase/schema.sql', '6d4eed0'), L] }) /* 新版＝v1.25.5 的 schema */])
const fn = async (d) => JSON.stringify((await d.db.query(`select p.proname, replace(pg_get_functiondef(p.oid), chr(13), '') f, coalesce(p.proacl::text, '') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' order by 1, 2`)).rows)
const cfg = async () => (await A.db.query(`select k, v from public.game_config order by k`)).rows, sw = async () => (await cfg()).find((r) => r.k === 'potdrop')?.v
const u = await A.user('p@example.com'); await A.rpc(u, 'account_bootstrap', {}); await A.rpc(u, 'save_put', { p_data: { gold: 77, bag: Array(48).fill(null), eq: {} }, p_rev: 0 })
await A.db.query(`update public.saves set data = data || '{"bag":[{"u":1,"k":"pot_r","n":321},{"u":2,"k":"pot_w","n":7}]}'::jsonb where user_id = $1`, [u])
const sv = async () => JSON.stringify((await A.db.query('select user_id, data, rev, updated_at from public.saves')).rows), v0 = await sv()
const pots = async () => (await A.db.query(`select count(*)::int n from generate_series(1, 600) g, lateral jsonb_array_elements(public._raid_bag(case when g > 0 then '[[100,[["pot_w",1,2,2]]]]'::jsonb end)) x where x ->> 0 like 'pot_%'`)).rows[0].n
const old = await cfg(), f0 = await fn(A)
ok(await pots() === 600, '上線前團本會給藥水')
for (let i = 0; i < 2; i++) await A.db.exec(rd('supabase/release-1255.sql'))
ok(await fn(A) === await fn(B), '函式與權限＝新版（套兩次）')
const H = await sw(); ok(H.on.prod === 'off' && H.on.beta === 'off', '兩站都停止隨機藥水', H); ok(await pots() === 0, '上線後抽 600 次都沒有藥水')
const strip = (a) => JSON.stringify(a.filter((r) => r.k !== 'potdrop').map((r) => [r.k, Object.entries(r.v).sort()])); ok(strip(await cfg()) === strip(old), '其他設定都沒變'); ok(await sv() === v0, '玩家存檔與持有的藥水不變')
await A.db.exec(rd('supabase/release-1255-rollback.sql')); const h2 = await sw(); ok(h2.on.prod === 'all' && h2.on.beta === 'off' && await pots() === 600, '還原：正式站恢復給藥水', h2)
await A.db.exec(rd('supabase/patch-potsrc-rollback.sql')); ok(await fn(A) === f0 && strip(await cfg()) === strip(old) && !await sw(), '完整還原＝上線前'); ok(await sv() === v0, '還原後存檔仍不變')
process.exit(bad ? 1 : 0)
