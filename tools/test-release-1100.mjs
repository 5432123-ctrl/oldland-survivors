// v1.10.0 發布設定演練（PGlite）：目前的 schema＋loot（awk 正式站 off）→ release-1100.sql（兩次）→ 只有 awk.on.prod 變成 all，其他設定與函式完全不變；
// 正式站的一般玩家可以領展示憑證、核對得過，試穿仍然只在 Beta；release-1100-rollback.sql（兩次）回到發布前。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const { db, rpc, user } = await boot({ beta: true })
let n = 0, f = 0; const ok = (c, m, x) => { n++; if (!c) f++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 300))) }
const PROD = 'prod.132.1', BETA = 'beta.132.1'
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const cfg = async () => Object.fromEntries((await db.query(`select k, v::text v from public.game_config where k <> 'spec' order by k`)).rows.map((r) => [r.k, r.v]))
const fns = async () => (await db.query(`select string_agg(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), '' order by p.oid::regprocedure::text) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows[0].h
await db.query(`insert into public.game_config (k, v) values ('spec', '{"key":"k3y"}') on conflict (k) do update set v = jsonb_set(coalesce(public.game_config.v, '{}'::jsonb), '{key}', '"k3y"')`)
const wk = Object.keys(C.items).find((x) => C.items[x].q === 4 && C.items[x].w === 1 && !x.startsWith('t_'))
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: 'x' }, p_rev: 0 }); await db.query(`insert into public.saves (user_id, data, rev) values ($1, $2::jsonb, 1) on conflict (user_id) do update set data = excluded.data`, [u, JSON.stringify({ ep: 1, cls: 'knight', eq: { weapon: { k: wk, e: 12, u: 'w1' } } })]); return u }
const P = await mk('player1@x', 'player'), T = await mk('tester1@x', 'tester')
await call(T, 'awk_test_set', { p_lv: 15 }, BETA)
const c0 = await cfg(), f0 = await fns()
let r = await call(P, 'awk_state'); ok(r.ok && r.on === false, '發布前：正式站一般玩家沒有展示', r)
await db.exec(read('supabase/release-1100.sql')); await db.exec(read('supabase/release-1100.sql'))
const c1 = await cfg(), d1 = Object.keys({ ...c0, ...c1 }).filter((k) => c0[k] !== c1[k])
ok(d1.length === 1 && d1[0] === 'awk' && JSON.parse(c1.awk).on.prod === 'all' && JSON.parse(c1.awk).on.beta === 'tester', '發布檔（兩次）：只有 awk.on.prod = all，其他設定不變', d1)
ok(await fns() === f0, '發布檔：函式完全不變')
r = await call(P, 'awk_state'); ok(r.ok && r.on && r.code === 124 && r.tok.length === 16 && r.test === false && r.t === 0, '正式站一般玩家：+12 紅武器 → 代碼 124、有展示憑證、不能試穿', r)
const tokP = r.tok
r = await call(T, 'awk_state'); ok(r.on && r.code === 124 && r.test === false && r.t === 0, '正式站的測試帳號：試穿不生效（照實際 +12）', r)
r = await call(T, 'awk_test_set', { p_lv: 10 }); ok(r.ok === false && r.reason === 'prod', '正式站不能設定試穿', r)
r = await call(P, 'awk_show_ok', { p_q: [['player1', '124', tokP], ['player1', '154', tokP]] }); ok(Array.isArray(r) && r[0] === true && r[1] === false, '正式站核對：正確的過、改代碼的不過', r)
r = await call(T, 'awk_state', {}, BETA); ok(r.on && r.test === true && r.t === 15 && r.code === 154, 'Beta 不受影響：測試帳號試穿 +15', r)
await db.exec(read('supabase/release-1100-rollback.sql')); await db.exec(read('supabase/release-1100-rollback.sql'))
const c2 = await cfg(), d2 = Object.keys({ ...c0, ...c2 }).filter((k) => c0[k] !== c2[k])
ok(!d2.length && await fns() === f0, '還原檔（兩次）：設定與函式回到發布前', d2)
r = await call(P, 'awk_state'); ok(r.ok && r.on === false, '還原後：正式站沒有展示', r)
const chk = (await db.query(read('supabase/release-1100-check.sql'))).rows[0].v1100_check
ok(chk.fns === 6 && chk.spec_key === true && chk.awk_on.prod === 'off', '唯讀檢查 SQL 可以執行', chk)
console.log(`\n${n - f}/${n} 通過`); process.exit(f ? 1 : 0)
