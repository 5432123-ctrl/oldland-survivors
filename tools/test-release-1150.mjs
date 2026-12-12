// v1.15.0 發布設定演練（PGlite）：發布前線上狀態（09b89f1 的 schema＋loot＋loot-beta）＋ release-1150.sql（兩次）
//   = 新版 schema.sql＋新 loot.sql（沒有 loot_beta）；一般玩家（一轉 Lv50）可以二轉出征、Lv49 不行、一轉照常；
//   release-1150-rollback.sql（兩次）回到發布前（設定與函式）。
//   node tools/test-release-1150.mjs [發布前的 commit]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || '09b89f1'
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const show = (p) => execSync(`git show ${ref}:${p}`, { encoding: 'utf8', maxBuffer: 1 << 26 })
const rel = read('supabase/release-1150.sql'), rb = read('supabase/release-1150-rollback.sql')
const norm = (k, v) => { if (k !== 'stall') return v; const o = JSON.parse(v); if (o.box) o.box = o.box.map(String).sort(); return JSON.stringify(o) }
const cfg = async (db) => Object.fromEntries((await db.query(`select k, v::text v from public.game_config where k not in ('spec', 'obs_rel') order by k`)).rows.map((r) => [r.k, norm(r.k, r.v)]))
const fns = async (db) => (await db.query(`select string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows[0].h
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k])
let fails = 0
const ok = (c, m, x) => { if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const A = await boot({ sql: [show('supabase/schema.sql'), show('supabase/loot.sql'), show('supabase/loot-beta.sql')] })
const c0 = await cfg(A.db), f0 = await fns(A.db)
ok(read('supabase/schema.sql').replace(/\r/g, '') === show('supabase/schema.sql').replace(/\r/g, ''), 'schema.sql 和發布前相同（這次不改函式與資料表）')
await A.db.exec(rel); await A.db.exec(rel)
const B = await boot({ sql: [read('supabase/schema.sql'), read('supabase/loot.sql')] })
const c1 = await cfg(A.db), cb = await cfg(B.db), d1 = diff(c1, cb)
ok(!d1.length, '發布前＋發布檔（兩次）＝新版 schema＋loot（設定完全相同，loot_beta 已刪除）', d1)
ok((await fns(A.db)) === (await fns(B.db)) && (await fns(A.db)) === f0, '函式沒有變動')
const obs = (await A.db.query(`select v from public.game_config where k = 'obs_rel'`)).rows[0].v
ok(obs['1.15.0'] && obs['1.15.0'].cv === 183 && obs['1.15.0'].sql_at, 'obs_rel 記錄 v1.15.0（cv 183）')
// 一般玩家的二轉
const { db, rpc, user } = A
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const rec = (lv, o = {}) => ({ lv, xp: 0, n: {}, load: null, rs: 0, xv: 2, ...o })
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const P = await user('rel-p@example.com'), Q = await user('rel-q@example.com'), G = await user(null)
for (const u of [P, Q, G]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
const role = async (u) => (await db.query(`select role from public.profiles where id = $1`, [u])).rows[0]?.role
console.log(`  帳號角色：P=${await role(P)} Q=${await role(Q)} 訪客=${await role(G)}`)
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P, JSON.stringify(mkSave({ cls: 'knight', job: { knight: rec(50) } }))])
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [Q, JSON.stringify(mkSave({ cls: 'mage', job: { mage: rec(49) } }))])
await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [G, JSON.stringify(mkSave({ cls: 'swordsman', job: { swordsman: rec(50) } }))])
let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'paladin' })
ok(r.ok && r.run, '一般玩家（騎士 Lv50）以聖騎士出征 → 可以', r)
r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'archmage' })
ok(r.ok === false && r.reason === 'cls', '一般玩家（沒有法師 Lv50）以魔導士出征 → 拒絕', r)
r = await call(Q, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'warlock' })
ok(r.ok === false && r.reason === 'cls', '一般玩家（法師 Lv49）以咒術師出征 → 拒絕', r)
r = await call(Q, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'mage' })
ok(r.ok && r.run, '一般玩家的一轉照常出征', r)
r = await call(G, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'asura' })
ok(r.ok && r.run, '訪客（武士 Lv50）以修羅出征 → 可以（訪客與 Google 帳號相同）', r)
// 還原
await A.db.exec(rb); await A.db.exec(rb)
const c2 = await cfg(A.db), d2 = diff(c2, c0).filter((k) => k !== 'loot_strict') // loot_strict 是本測試自己改的
ok(!d2.length, '還原檔（兩次）＝發布前設定（loot 沒有 adv、loot_beta 回來）', d2)
console.log(fails ? `✗ ${fails} 項失敗` : '全部通過')
process.exit(fails ? 1 : 0)
