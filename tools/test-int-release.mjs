// 內測服＋Beta 共用資料庫升級到候選版的預演（supabase/launch/internal/）：node tools/test-int-release.mjs（PGlite，只在記憶體）
//   線上版（ce12274）→ 1-maint → schema 分段 → loot → cfg → 2-open → 3-end；舊頁面（?v=377）被擋、新頁面照常、資產不變、公開測試服會停下來
import { boot } from './pg-mock.mjs'
import { split } from './split-sql.mjs'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const lf = (s) => s.replace(/\r\n/g, '\n'), rd = (f) => lf(fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')), was = (f) => lf(execSync('git show ce12274:supabase/' + f, { encoding: 'utf8', maxBuffer: 64 << 20 }))
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 600))) }
const B = await boot({ sql: [was('schema.sql'), was('loot.sql')] }), db = B.db, one = async (q, a) => (await db.query(q, a)).rows[0]
const call = async (u, f, a = {}, c = 'prod.377.0') => { const r = await B.rpc(u, f, a, c); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const run = async (s) => { try { await db.exec(s); return '' } catch (e) { try { await db.exec('rollback') } catch { } return String(e.message) } }
for (const k of ['stall', 'wb', 'pvp', 'xmas']) await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = $1`, [k])
await db.query(`update public.game_config set v = '"all"' where k in ('loot_strict', 'keep')`)
const mk = async (n, role) => { const u = await B.user(n + '@example.test'); await call(u, 'account_bootstrap'); const s = await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], uid: 0, gift: {}, meta: {}, job: {} }, p_rev: 0 }); if (!s.ok) throw new Error(JSON.stringify(s)); await db.query(`update public.saves set data = data || '{"gold":50000,"dia":900}' where user_id = $1`, [u]); await db.query(`update public.profiles set role = $2 where id = $1`, [u, role]); return u }
const P = await mk('p', 'player'), T = await mk('t', 'tester'), snap = async () => JSON.stringify((await db.query(`select user_id, data, rev from public.saves order by 1`)).rows)
const s0 = await snap(); let e = await run(rd('launch/internal/1-maint.sql')); ok(!e, '1-maint：兩站進入維護', e)
e = await run(rd('launch/internal/1-maint.sql')); ok(/已經在維護中/.test(e), '重複執行會停下來', e)
let r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(!r.ok, '維護中舊頁面不能出征', r)
e = await run(rd('launch/internal/2-open.sql')); ok(/還沒套完/.test(e), '還沒升級就開開關：停下來', e)
const S = rd('schema.sql'); for (const [i, [a, b]] of split(S).entries()) { e = await run(S.slice(a, b)); ok(!e, `schema 第 ${i + 1} 段`, e) }
for (const f of ['loot.sql', ...'abcden'.split('').map((x) => `launch/cfg-${x}.sql`), 'launch/internal/2-open.sql', 'launch/internal/2-open.sql']) { e = await run(rd(f)); ok(!e, '套用 ' + f, e) }
await B.refresh?.(); ok(await snap() === s0, '玩家存檔、金幣、鑽石完全沒變')
r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, 'prod.378.0'); ok(!r.ok, '結束維護前新頁面也不能出征', r)
e = await run(rd('launch/internal/3-end.sql')); ok(!e, '3-end：結束維護', e)
const gen = +(await one(`select public._rs_now('prod') ->> 'gen' g`)).g, gb = +(await one(`select public._rs_now('beta') ->> 'gen' g`)).g
for (const c of ['prod.377.0', `prod.377.${gen}`]) { r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, c); ok(!r.ok && r.reason === 'restart', `舊頁面（${c}）要重新載入`, r) }
r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, `prod.378.${gen}`); ok(r.ok, '新頁面可以出征', r)
for (const [u, c, w, n] of [[P, `prod.378.${gen}`, false, '內測服一般玩家看不到'], [T, `prod.378.${gen}`, true, '內測服測試者看得到'], [T, `beta.378.${gb}`, true, 'Beta 測試者看得到']]) { r = await call(u, 'act_sync', {}, c); ok(r._err === undefined && (r.ok !== false && r.on !== false) === w, '活躍任務：' + n, r) }
r = (await db.query(`select k, v from public.game_config where k in ('raid', 'wb', 'pvp', 'xmas', 'hunt')`)).rows.reduce((a, x) => ({ ...a, [x.k]: x.v }), {})
ok(r.raid.cv.prod === 378 && r.raid.cv.beta === 378 && r.raid.srv.on.beta === 'off' && r.wb.on.beta === 'off' && r.wb.on.prod === 'all' && r.pvp.on.beta === 'off' && r.xmas.on.beta === 'off' && r.hunt.unl.beta === 'all' && r.hunt.unl.prod === 'all', '團本最低版本、世界 BOSS、自動狩獵的設定', [r.raid.cv, r.raid.srv, r.hunt])
{ await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"all"}') where k = 'seat'`); const b = await snap(); await db.query(`update public.profiles set name = '測試員' where id = $1`, [T]); e = await run(rd('launch/internal/4-smoke.sql')); console.log('  ' + e.slice(0, 1200)); let o = {}; try { o = JSON.parse(e.replace(/^SMOKE /, '')) } catch { }
    ok(/^SMOKE /.test(e) && o.spin === true && o.spin_dup === true && ['prod', 'beta'].every((x) => o[x + '.run'] === true && o[x + '.act'] === true && o[x + '.vwheel'] === true && o[x + '.old_page'] === 'restart'), '4-smoke：線上核對跑得完'); ok(await snap() === b, '4-smoke 之後資料完全回復') }
await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`)
for (const f of ['1-maint', '2-open', '3-end']) { e = await run(rd(`launch/internal/${f}.sql`)); ok(/公開測試服/.test(e), f + '：公開測試服的資料庫會停下來', e) }
console.log(bad ? `\n✗ ${bad} 項失敗` : '\n✓ 全部通過'); process.exit(bad ? 1 : 0)
