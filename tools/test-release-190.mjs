// v1.9.0 發布設定演練（PGlite）：線上狀態（2009353 的 schema＋loot＋loot-beta）＋ release-190.sql（兩次）
//   = 新版 schema.sql＋新 loot.sql（且 bless 正式站開放）；release-190-rollback.sql（兩次）回到線上狀態（設定與函式；_bl_keep 留著不使用）
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || '2009353'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const show = (p) => execSync(`git show ${ref}:${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const rel = read('supabase/release-190.sql'), rb = read('supabase/release-190-rollback.sql')
// 擺攤保護範圍是一組矩形，順序不影響規則：比較前先排序
const norm = (k, v) => { if (k !== 'stall') return v; const o = JSON.parse(v); if (o.box) o.box = o.box.map(String).sort(); return JSON.stringify(o) }
const cfg = async (db) => Object.fromEntries((await db.query(`select k, v::text v from public.game_config where k <> 'spec' order by k`)).rows.map((r) => [r.k, norm(r.k, r.v)]))
const fns = async (db) => (await db.query(`select string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows[0].h
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
const fnsX = async (db) => (await db.query(`select string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname <> '_bl_keep'`)).rows[0].h
const A = await boot({ sql: [show('supabase/schema.sql'), show('supabase/loot.sql'), show('supabase/loot-beta.sql')] })
const c0 = await cfg(A.db), f0 = await fnsX(A.db)
await A.db.exec(rel); await A.db.exec(rel)
const B = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql')] })
await B.db.exec(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'bless'`)
const c1 = await cfg(A.db), cb = await cfg(B.db), d1 = diff(c1, cb), f1 = await fns(A.db), fb = await fns(B.db)
const on = JSON.parse(c1.bless).on, L = JSON.parse(c1.loot)
const blOk = on.prod === 'all' && on.beta === 'tester' && !('loot_beta' in c1) && L.bless && L.bless.craft.st === 5 && L.bless.craft.sh === 10 && L.bless.craft.g === 500 && JSON.parse(c0.bless).on.prod === 'off'
await A.db.exec(rb); await A.db.exec(rb)
const c2 = await cfg(A.db), d2 = diff(c2, c0), f2 = await fnsX(A.db)
console.log(`1. 線上＋發布檔（兩次） vs 新版 schema＋loot：${d1.length ? '不同 ✗ ' + d1.join('、') : '設定完全相同 ✓'}；函式${f1 === fb ? '完全相同 ✓' : '不同 ✗'}；正式站開放、loot_beta 刪除、配方 5／10／500：${blOk ? '✓' : '✗'}`)
console.log(`2. 還原檔（兩次） vs 線上：${d2.length ? '不同 ✗ ' + d2.join('、') : '設定完全相同 ✓'}；函式${f2 === f0 ? '回到發布前 ✓（_bl_keep 留著不使用）' : '有變動 ✗'}`)
process.exit(!d1.length && f1 === fb && blOk && !d2.length && f2 === f0 ? 0 : 1)
