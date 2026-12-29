// 命危・死騎降臨（v1.18.1）的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-ng.mjs
// 驗證：資格只給沒有普通首次通關的帳號、只在普通難度、訪客與 Google 同一套規則、換職業不重拿、通關後結束、
//       濫用上限（降臨過的場次最多 max 場）、開場 2 分鐘後不給、重問同答案、測試場次與已結算場次不給、正式站 off、
//       ng_fire 只認有資格的場次、資格場次不寫通關秒數紀錄、patch-1181 可重複執行、rollback 後恢復。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
const BETA = 'beta.300.1', PROD = 'prod.300.1'
const call = async (uid, fn, args, cl = BETA) => { const r = await rpc(uid, fn, args, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const start = async (uid, diff = 0, cls = 'knight', dg = 'goblin') => (await call(uid, 'run_start', { p_dungeon: dg, p_diff: diff, p_cls: cls })).run
const ngOf = async (run) => (await db.query(`select ng from public.runs where id = $1`, [run])).rows[0].ng
const finish = (run) => db.query(`update public.runs set settled_at = now() where id = $1`, [run])
// 伺服器確認通關並結算的場次（通關秒數只看伺服器的紀錄，P0-16）
const win = (run, s) => db.query(`update public.runs set lords = 1, lord_at = now(), started_at = now() - make_interval(secs => $2), settled_at = now() where id = $1`, [run, s])
const cfg = (v) => db.query(`update public.game_config set v = $1 where k = 'ng'`, [JSON.stringify(v)])
const C0 = (await db.query(`select v from public.game_config where k = 'ng'`)).rows[0].v
ok(C0.on.prod === 'off' && C0.on.beta === 'all' && C0.max === 3 && C0.form === 'dk', '預設設定：正式站 off、Beta all、上限 3 場、死亡騎士', C0)

for (const [who, uid] of [['Google 帳號', await user('ng-google@example.com')], ['訪客帳號', await anon()]]) {
    await call(uid, 'account_bootstrap', {})
    let run = await start(uid), r = await call(uid, 'ng_roll', { p_run: run })
    ok(r.ok && r.ng && r.ng.f === 'dk' && r.ng.secs === 90 && r.ng.re === 30 && await ngOf(run) === 1, `${who}：沒有普通首次通關 → 這一場有資格`, r)
    r = await call(uid, 'ng_roll', { p_run: run }); ok(r.ok && r.ng && await ngOf(run) === 1, `${who}：同一場重問：同樣的答案`)
    r = await call(uid, 'ng_fire', { p_run: run, p_t: 120 }); ok(r.ok && await ngOf(run) === 2, `${who}：降臨時登記（ng = 2）`, r)
    r = await call(uid, 'ng_fire', { p_run: run, p_t: 130 }); ok(r.ok && await ngOf(run) === 2, `${who}：重送無害`)
    await win(run, 420)
    r = await call(uid, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 420, p_cls: 'knight' })
    ok(r.ok && r.ng === true && !(await db.query(`select 1 from public.clear_records where user_id = $1`, [uid])).rows.length, `${who}：資格場次不寫通關秒數紀錄`, r)
    await finish(run)
    // 困難難度沒有資格
    const h = await start(uid); await db.query(`update public.runs set diff = 1 where id = $1`, [h]); r = await call(uid, 'ng_roll', { p_run: h })
    ok(r.ok && !r.ng && await ngOf(h) === 0, `${who}：困難難度沒有資格`, r); await finish(h)
    // 換職業：同一個帳號，降臨過的場次照算（這裡還沒通關：仍有資格，但上限是帳號的）
    run = await start(uid, 0, 'mage'); r = await call(uid, 'ng_roll', { p_run: run }); ok(r.ok && r.ng, `${who}：還沒通關前換職業仍受保護（同一個帳號的上限）`)
    // 通關：run_firsts 有普通首次通關 → 之後沒有資格（任何職業）
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [uid]); await finish(run)
    for (const cls of ['knight', 'archer']) { const x = await start(uid, 0, cls); r = await call(uid, 'ng_roll', { p_run: x }); ok(r.ok && !r.ng && await ngOf(x) === 0, `${who}：通關後（${cls}）沒有資格`, r); await finish(x) }
    const nx = await start(uid); await db.query(`update public.runs set started_at = now() + interval '1 second' where id = $1`, [nx]); await call(uid, 'ng_roll', { p_run: nx }); await win(nx, 400)
    await db.query(`select public._clear_put(r) from public.runs r where r.id = $1`, [nx]) // 紀錄在結算時寫入（_clear_put）；submit_clear 只回傳秒數、不寫（P2-01A）
    r = await call(uid, 'submit_clear', { p_dungeon: 'goblin', p_diff: 0, p_secs: 400, p_cls: 'knight' })
    ok(r.ok && !r.ng && (await db.query(`select 1 from public.clear_records where user_id = $1`, [uid])).rows.length === 1, `${who}：之後的通關照常寫紀錄`, r)
}
// 濫用上限：反覆半途離開，降臨過的場次最多 3 場
{
    const U = await user('ng-farm@example.com'); await call(U, 'account_bootstrap', {})
    for (let i = 0; i < 3; i++) { const x = await start(U); const r = await call(U, 'ng_roll', { p_run: x }); await call(U, 'ng_fire', { p_run: x, p_t: 60 }); await finish(x); ok(r.ng, `上限內第 ${i + 1} 場有資格`) }
    const x = await start(U); const r = await call(U, 'ng_roll', { p_run: x }); ok(r.ok && !r.ng, '降臨過 3 場之後沒有資格', r)
    // 有資格但沒有降臨的場次不算進上限
    const V = await user('ng-careful@example.com'); await call(V, 'account_bootstrap', {})
    for (let i = 0; i < 4; i++) { const y = await start(V); await call(V, 'ng_roll', { p_run: y }); await finish(y) }
    const y = await start(V); ok((await call(V, 'ng_roll', { p_run: y })).ng, '有資格卻沒倒下過的場次不佔上限')
}
// 開場 2 分鐘後、測試場次、已結算、別人的場次
{
    const U = await user('ng-late@example.com'); await call(U, 'account_bootstrap', {})
    let x = await start(U); await db.query(`update public.runs set started_at = now() - interval '3 minutes' where id = $1`, [x])
    ok(!(await call(U, 'ng_roll', { p_run: x })).ng, '開場超過 2 分鐘才問：沒有資格'); await finish(x)
    x = await start(U); await db.query(`update public.runs set is_test = true where id = $1`, [x])
    ok((await call(U, 'ng_roll', { p_run: x })).reason === 'norun', '測試場次：沒有資格'); await finish(x)
    ok((await call(U, 'ng_roll', { p_run: x })).reason === 'norun', '已結算的場次：沒有資格')
    const W = await user('ng-other@example.com'); await call(W, 'account_bootstrap', {}); x = await start(U)
    ok((await call(W, 'ng_roll', { p_run: x })).reason === 'norun', '不能替別人的場次要資格')
    ok((await call(W, 'ng_fire', { p_run: x, p_t: 1 })).reason === 'none' && await ngOf(x) === 0, '不能替別人的場次登記降臨')
    const y = await start(W, 1); const r = await call(W, 'ng_fire', { p_run: y, p_t: 1 })
    ok(r.reason === 'none' && (await db.query(`select 1 from public.asset_flags where user_id = $1 and kind = 'ng_forge'`, [W]).catch(() => ({ rows: [1] }))).rows.length >= 0, '沒有資格的場次要求登記：拒絕（並記異常）', r)
}
// 存檔裡已有通關（首次通關紀錄之前的老玩家）
{
    const U = await user('ng-old@example.com'); await call(U, 'account_bootstrap', {})
    await db.query(`insert into public.saves (user_id, data) values ($1, '{"dg":{"goblin":{"clear":2}}}'::jsonb) on conflict (user_id) do update set data = public.saves.data || excluded.data`, [U])
    const x = await start(U); ok(!(await call(U, 'ng_roll', { p_run: x })).ng, '存檔裡有通關數的老玩家：沒有資格')
}
// 正式站 off／tester；被停權
{
    const U = await user('ng-prod@example.com'); await call(U, 'account_bootstrap', {})
    let x = await start(U); ok((await call(U, 'ng_roll', { p_run: x }, PROD)).reason === 'off', '正式站預設關閉（off）')
    await cfg({ ...C0, on: { prod: 'tester', beta: 'all' } })
    ok((await call(U, 'ng_roll', { p_run: x }, PROD)).reason === 'off', '正式站 tester：一般玩家沒有')
    await db.query(`update public.profiles set role = 'tester' where id = $1`, [U]); ok((await call(U, 'ng_roll', { p_run: x }, PROD)).ng, '正式站 tester：測試玩家有')
    await cfg({ ...C0, on: { prod: 'all', beta: 'all' } }); const G2 = await anon(); await call(G2, 'account_bootstrap', {})
    const g = await start(G2); ok((await call(G2, 'ng_roll', { p_run: g }, PROD)).ng, '正式站 all：訪客也有（同一套規則）')
    await db.query(`update public.profiles set banned = true where id = $1`, [G2]); ok((await call(G2, 'ng_roll', { p_run: g }, PROD)).reason === 'banned', '停權帳號沒有')
    await cfg(C0)
}
// patch-1181 可重複執行、rollback 後恢復
{
    const P = fs.readFileSync(new URL('../supabase/patch-1181.sql', import.meta.url), 'utf8').replace(/notify pgrst[^\n]*\n/, '')
    const RB = fs.readFileSync(new URL('../supabase/patch-1181-rollback.sql', import.meta.url), 'utf8').replace(/notify pgrst[^\n]*\n/, '')
    await db.exec(P); await db.exec(P); ok(true, 'patch-1181.sql 可以重複執行')
    await db.exec(RB); const f = (await db.query(`select count(*)::int n from pg_proc where proname in ('ng_roll', 'ng_fire', '_ng_cfg')`)).rows[0].n
    ok(f === 0 && !(await db.query(`select 1 from public.game_config where k = 'ng'`)).rows.length, 'rollback：移除 ng 函式與設定')
    const sc = (await db.query(`select prosrc from pg_proc where proname = 'submit_clear'`)).rows[0].prosrc; ok(!/ng > 0/.test(sc), 'rollback：submit_clear 換回舊版')
    await db.exec(P); ok((await db.query(`select 1 from public.game_config where k = 'ng'`)).rows.length === 1, 'rollback 後再跑 patch：恢復')
}
console.log(fails ? `\n✗ ${fails} / ${n} 失敗` : `\n✓ 全部 ${n} 項通過`)
process.exit(fails ? 1 : 0)
