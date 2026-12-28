// 升級測試：從正式站目前的資料庫版本（預設 fa3b909：帳號＋更名卷軸，還沒有掉落／強化／場次／紀錄）開始，
// 放進玩家資料，再套用現在的 supabase/schema.sql＋loot.sql，確認升級不會壞掉、玩家資料都還在，接著能正常備份與重置。
//   node tools/test-upgrade.mjs [舊版 commit=fa3b909]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const ref = process.argv[2] || 'fa3b909'
const old = execSync(`git show ${ref}:supabase/schema.sql`, { encoding: 'utf8', cwd: new URL('..', import.meta.url) })
const { db, rpc, user, refresh } = await boot({ sql: [old] })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const cnt = async (t) => +(await one(`select count(*)::int as n from ${t}`)).n
const save = async (u) => (await one(`select data, rev from public.saves where user_id = $1`, [u]))

// ── 舊版資料庫裡的玩家 ──
const G = await user('gm@example.com'), T = await user('tester@example.com'), P = await user('player@example.com')
for (const u of [G, T, P]) await call(u, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'gm' where id = $1`, [G])
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const bag = (extra) => { const b = Array(30).fill(null); extra.forEach((x, i) => (b[i] = x)); return b }
let r = await call(P, 'save_put', { p_data: { gold: 1234, wins: 3, best: 500, job: { knight: { lv: 4, xp: 20 } }, bag: bag([{ u: 1, k: 'nb_sword' }, { u: 2, k: 'potion', n: 3 }, { u: 3, k: 'nb_box' }]), eq: { head: { u: 4, k: 'nb_head' } }, meta: { might: 2 } }, p_rev: 0 })
ok(r.ok, '舊版：一般玩家存檔（初心者裝備、紅色藥水、王國強化）', r)
r = await call(T, 'save_put', { p_data: { gold: 900, bag: bag([{ u: 1, k: 'potion', n: 2 }]), eq: {} }, p_rev: 0 }); ok(r.ok, '舊版：測試玩家存檔', r)
r = await call(G, 'save_put', { p_data: { gold: 50, bag: bag([]), eq: {} }, p_rev: 0 }); ok(r.ok, '舊版：GM 存檔', r)
for (const [u, nm] of [[G, 'GM老大'], [T, '測試阿明'], [P, '勇者小華']]) { r = await call(u, 'claim_name', { p_name: nm }); ok(r.ok, '舊版：取名 ' + nm, r) }
await db.query(`insert into public.role_grants (email, role) values ('newgm@example.com', 'gm') on conflict do nothing`)
const before = { saves: await cnt('public.saves'), profiles: await cnt('public.profiles'), audit: await cnt('public.audit_log') }

// ── 套用現在的 schema.sql＋loot.sql ──
let err = ''
try { await db.exec(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')); await db.exec(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')) } catch (e) { err = e.message }
ok(!err, `從 ${ref} 升級：schema.sql＋loot.sql 執行成功`, err)
await refresh()
ok(await cnt('public.saves') === before.saves && await cnt('public.profiles') === before.profiles, '升級後存檔與帳號筆數不變')
const roles = Object.fromEntries((await db.query(`select id, role, name from public.profiles`)).rows.map((x) => [x.id, x]))
ok(roles[G].role === 'gm' && roles[T].role === 'tester' && roles[P].name === '勇者小華', '角色權限與名字都在', roles)
ok((await one(`select v from public.game_config where k = 'epoch'`)).v === 1 && (await one(`select v from public.game_config where k = 'loot_strict'`)).v === 'tester', '世代 = 1、嚴格模式只對測試玩家（不影響一般玩家）')
ok(!!(await one(`select v from public.game_config where k = 'loot'`)).v.job.nodes, 'loot.sql：掉落表與 JOB 參數都已寫入')
let s = await save(P)
ok(s.data.gold === 1234 + 60 + 120 && !JSON.stringify(s.data).includes('nb_sword') && !JSON.stringify(s.data).includes('nb_head') && JSON.stringify(s.data).includes('nb_box') && !JSON.stringify(s.data).includes('"potion"'),
    '一次性整理：初心者裝備移除、補給箱保留、紅色藥水每瓶換 20 金幣、舊的王國強化（2 級）退 120 金幣', { gold: s.data.gold })
ok(+(await one(`select count(*)::int as n from public.save_backups where user_id = $1 and reason in ('nb_gear', 'potion')`, [P])).n >= 1, '整理前先備份了玩家的存檔')
ok(s.data.job.knight.lv === 4 && s.data.wins === 3, '其他進度（JOB、勝場）不受影響')

// ── 升級後：還沒更新的舊用戶端與新用戶端都能用 ──
r = await call(P, 'account_bootstrap', {}); ok(r.epoch === 1 && r.strict === false && r.data.gold === s.data.gold, '登入：回傳世代 1、一般玩家非嚴格模式', { epoch: r.epoch, strict: r.strict })
r = await call(P, 'save_put', { p_data: { ...s.data, gold: s.data.gold + 10 }, p_rev: s.rev }); ok(r.ok, '舊用戶端（沒有 ep）照常存檔', r)
s = await save(T); r = await call(T, 'save_put', { p_data: { ...s.data, ep: 1 }, p_rev: s.rev }); ok(r.ok, '新用戶端（ep = 1）測試玩家存檔', r)
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok, '升級後可以開場（掉落系統啟用）', r)
await db.query(`update public.runs set started_at = now() - interval '300 seconds' where id = $1`, [r.run])
s = await save(T); r = await call(T, 'run_settle', { p_run: r.run, p_rev: s.rev, p_t: 300, p_gold: 50, p_kills: 800, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && r.sum.job && r.sum.job.xp > 0, '升級後結算：JOB 經驗由伺服器發放', r.sum)
r = await call(T, 'use_jobbook', { p_cls: 'knight', p_rev: r.rev }); ok(r.ok === false && r.reason === 'noitem', 'use_jobbook 可以呼叫', r)

// ── 可以重跑；接著備份與重置正常 ──
err = ''; try { await db.exec(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')); await db.exec(fs.readFileSync(new URL('../supabase/loot.sql', import.meta.url), 'utf8')) } catch (e) { err = e.message }
ok(!err && await cnt('public.saves') === before.saves, '再跑一次 schema.sql＋loot.sql 也沒問題', err)
r = (await one(`select public._season_backup('升級後手動備份') as r`)).r; ok(r.counts.saves === 3, '手動備份', r)
r = (await one(`select public._season_reset('RESET EPOCH 1') as r`)).r
ok(r.ok && r.to === 2 && await cnt('public.saves') === 0 && await cnt('public.profiles') === 3, '正式重置：存檔清空、帳號保留、世代 2', r)
ok((await one(`select count(*)::int as n from public.role_grants`)).n === 1, '預先授權（role_grants）保留')

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
