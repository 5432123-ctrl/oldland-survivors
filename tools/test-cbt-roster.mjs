// 封測獎勵資格名單（patch-cbt-roster.sql）：node tools/test-cbt-roster.mjs
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
const rd = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
let fails = 0; const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x)); if (!c) fails++ }
const { db } = await boot({ sql: [rd('supabase/schema.sql'), rd('supabase/loot.sql')] })
await db.exec(rd('supabase/patch-cbt-roster.sql')); await db.exec(rd('supabase/patch-cbt-roster.sql'))
const U = {}; const mk = async (n, email, anon) => { U[n] = (await db.query(`insert into auth.users (email, is_anonymous) values ($1, $2) returning id`, [email, anon])).rows[0].id; await db.query(`insert into public.profiles (id) values ($1) on conflict do nothing`, [U[n]]) }
await mk('g', 'A@Example.com', false); await mk('gp', 'b@example.com', false); await mk('guest', null, true); await mk('guestp', null, true); await mk('none', 'c@example.com', false); await mk('old', 'd@example.com', false)
const seen = (n, d) => db.query(`insert into public.seen_day (user_id, day, env) values ($1, $2, 'prod')`, [U[n], d])
await seen('g', '2026-12-20'); await seen('g', '2026-12-21'); await seen('gp', '2026-12-22'); await seen('guest', '2026-12-22'); await seen('guestp', '2026-12-23'); await seen('old', '2026-12-01')
for (const [n, k] of [['gp', 'p_snow'], ['gp', 'p_ginger'], ['guestp', 'p_deer']]) await db.query(`insert into public.pets (user_id, env, k) values ($1, 'prod', $2)`, [U[n], k])
await db.query(`insert into public.pets (user_id, env, k) values ($1, 'beta', 'p_star')`, [U.g])
await db.query(`insert into public.xmas_acct (user_id, env, box) values ($1, 'prod', 2)`, [U.g])
let e = null; try { await db.query(`select public._cbt_roster_freeze('2026-12-18', 'x')`) } catch (x) { e = x }
ok(!!e, '確認字串不對就拒絕')
const r = (await db.query(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT') r`)).rows[0].r
ok(r.rows === 4 && r.a_google === 2 && r.b_pets === 2 && r.b_pets_google === 1 && r.guest_with_pets === 1 && +r.unopened_boxes === 2 && r.dup_email === 0, '凍結的統計', r)
const row = async (n) => (await db.query(`select * from public.cbt_roster where user_id = $1`, [U[n]])).rows[0]
const g = await row('g'), gp = await row('gp'), gu = await row('guestp')
ok(g.email === 'a@example.com' && g.google && g.days === 2 && g.boxes === 2 && g.pets.length === 0, 'Google 帳號：信箱小寫、登入天數、沒開的箱子；Beta 的寵物不算', g)
ok(gp.pets.join() === 'p_ginger,p_snow' && gp.google, '擁有的聖誕寵物', gp.pets)
ok(gu.email === null && !gu.google && gu.pets.join() === 'p_deer', '訪客照實記下（沒有信箱）')
ok(!(await row('none')) && !(await row('old')), '封測期間沒登入、也沒有寵物的帳號不進名單')
await db.query(`delete from public.pets where user_id = $1 and k = 'p_snow'`, [U.gp])
await db.query(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT')`)
ok((await row('gp')).pets.join() === 'p_ginger', '發放前重跑會更新')
await db.query(`delete from auth.users where id = $1`, [U.gp]); ok(!!(await row('gp')), '帳號被刪，名單仍在')
await db.query(`update public.cbt_roster set cbt_at = now() where user_id = $1`, [U.g])
e = null; try { await db.query(`select public._cbt_roster_freeze('2026-12-18', 'FREEZE CBT')`) } catch (x) { e = x }
ok(!!e, '開始發放後不能再凍結')
const acl = (await db.query(`select has_table_privilege('authenticated', 'public.cbt_roster', 'select') a, has_table_privilege('anon', 'public.cbt_roster', 'select') b, has_function_privilege('authenticated', 'public._cbt_roster_freeze(date, text)', 'execute') c`)).rows[0]
ok(!acl.a && !acl.b && !acl.c, '用戶端角色讀不到名單、不能執行凍結', acl)
console.log(fails ? `${fails} 項失敗` : '全部通過'); process.exit(fails ? 1 : 0)
