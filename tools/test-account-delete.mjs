// 帳號刪除申請的兩份 SQL（supabase/ops/account-delete-*.sql）：PGlite，只在記憶體。node tools/test-account-delete.mjs
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))); if (!v) bad++ }
const { db, rpc, user, anon } = await boot(), q = async (s, a) => (await db.query(s, a)).rows, f = (k) => fs.readFileSync(new URL(`../supabase/ops/account-delete-${k}.sql`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const call = async (u, fn, a) => (await rpc(u, fn, a, 'prod.388.1', crypto.randomUUID(), 'aaaaaaaa.bbbbbbbb.cccccccc')).body
const run = async (t) => { try { const r = await db.exec(t); return { rows: (r.filter((x) => x.rows && x.rows.length).pop() || { rows: [] }).rows } } catch (e) { await db.exec('rollback').catch(() => {}); return { err: e.message } } }
const Z = '00000000-0000-0000-0000-000000000000', chk = (u) => run(f('1-check').replace(Z, u)), exe = (u, nm, k = 'DEL-20270105-01') => run(f('2-exec').replace(Z, u).replace('在這裡填角色名稱', nm).replace('在這裡填案件編號', k))
const mk = async (u, nm) => { await call(u, 'account_bootstrap', {}); await call(u, 'seat_claim', { p_take: true }); const r = await call(u, 'claim_name', { p_name: nm }); await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: [], eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 }); return r.ok }
const A = await user('goner@x.tw'), B = await user('stay@x.tw'), G = await anon(); ok(await mk(A, '要走的人') && await mk(B, '留下的人') && await mk(G, '訪客丙'), '三個帳號：Google 兩個、訪客一個')
await db.query(`insert into public.cbt_roster (user_id, email, google, role, days) values ($1, 'goner@x.tw', true, 'player', 3), ($2, 'stay@x.tw', true, 'player', 3)`, [A, B])
await db.query(`insert into public.rank_rec (user_id, cls, sys, st, lv, xp, mx, name) select x, 'knight', 'base', 0, 1, 0, false, y from (values ($1::uuid, '要走的人'), ($2::uuid, '留下的人')) v(x, y)`, [A, B]).catch((e) => ok(false, '測試資料 rank_rec', e.message))
await db.query(`insert into public.trades (env, a, b, an, bn) values ('prod', $1, $2, '要走的人', '留下的人')`, [A, B]).catch((e) => ok(false, '測試資料 trades', e.message))
await db.query(`update public.trades set st = 'open'`)
await db.query(`insert into public.dg_sfirst (env, dungeon, diff, user_id, name, cls, secs, run) values ('prod', 'forge', 2, $1, '要走的人', 'knight', 400, gen_random_uuid())`, [A]).catch((e) => ok(false, '測試資料 dg_sfirst', e.message))
await db.query(`insert into public.audit_log (action, target, detail) values ('rename_item', $1, '{"from":"從前的名字","to":"要走的人"}')`, [A])
const snap = async () => JSON.stringify([await q('select id from auth.users order by 1'), await q('select * from public.profiles order by id'), await q('select * from public.saves order by user_id'), await q('select * from public.trades'), await q('select * from public.cbt_roster order by user_id')])
const s0 = await snap(); let r = await chk(A); ok(!r.err && r.rows.some((x) => x.資料 === 'saves.user_id' && x.處理方式 === '跟著帳號一起刪除') && r.rows.some((x) => x.資料 === 'trades.a' && x.處理方式 === '不會自動刪除') && /要走的人/.test(r.rows[0].處理方式), '第一步：列出每張表的筆數與處理方式', r); ok(await snap() === s0, '第一步不改任何東西')
for (const [t, a, w] of [['名稱不符', [A, '別人'], /名稱不符/], ['沒有案件編號', [A, '要走的人', 'x'], /案件編號/], ['沒有這個帳號', [crypto.randomUUID(), 'x'], /找不到/], ['沒填就執行', [Z, '在這裡填角色名稱', '在這裡填案件編號'], /案件編號/]]) { r = await exe(...a); ok(w.test(r.err || '') && await snap() === s0, '停下來：' + t, r) }
await db.query(`update public.profiles set role = 'gm' where id = $1`, [B]); r = await exe(B, '留下的人'); ok(/營運或測試/.test(r.err || ''), '停下來：GM 帳號', r); await db.query(`update public.profiles set role = 'player' where id = $1`, [B])
const b0 = JSON.stringify([await q('select * from public.saves where user_id = $1', [B]), await q('select * from public.profiles where id = $1', [B]), await q('select * from public.cbt_roster where user_id = $1', [B])])
ok((await chk(A)).rows.some((x) => /從前的名字/.test(x.資料)) && (await chk(A)).rows.some((x) => /還沒結束的交易/.test(x.資料)), '第一步：列出舊名稱與還沒結束的交易')
const s1 = await snap(); r = await exe(A, '要走的人'); ok(/沒結束的交易/.test(r.err || '') && await snap() === s1, '停下來：交易還沒結束', r); await db.query(`update public.trades set st = 'done', done_at = now()`)
r = await exe(A, '要走的人'); ok(/停權鎖住/.test(r.err || ''), '停下來：還沒鎖住帳號', r); await db.query(`update public.profiles set banned = true where id in ($1, $2)`, [A, G])
r = await exe(A, '要走的人'); ok(!r.err, '執行刪除', r.err); ok(r.rows.some((x) => /audit_log 仍出現名稱/.test(x.處理) && +x.筆數 >= 2), '結果列出仍寫著現名或舊名的操作紀錄', r.rows); { const f1 = (await q('select * from public.dg_sfirst'))[0]; ok(f1 && f1.user_id === A && f1.name === '已刪除玩家', '全服首殺保留名次，只換名稱', f1) }
{ let e = ''; try { await db.query('select public._rank_build()') } catch (x) { e = x.message } ok(!e && !(await q('select 1 from public.rank_rec where user_id = $1', [A])).length, '排行榜重建：不報錯，也不會把人加回來', e) } console.log('  ', JSON.stringify(r.rows))
ok(!(await q('select 1 from auth.users where id = $1', [A])).length && !(await q('select 1 from public.profiles where id = $1', [A])).length && !(await q('select 1 from public.saves where user_id = $1', [A])).length && !(await q('select 1 from public.rank_rec where user_id = $1', [A])).length, '登入帳號、角色、存檔、排行都刪除')
const t = (await q('select * from public.trades'))[0]; ok(t && t.an === '已刪除玩家' && t.bn === '留下的人', '交易紀錄留下、名稱改掉，對方的不動', t); ok((await q('select email from public.cbt_roster where user_id = $1', [A]))[0].email === null, '封測名單的信箱清空')
ok(JSON.stringify([await q('select * from public.saves where user_id = $1', [B]), await q('select * from public.profiles where id = $1', [B]), await q('select * from public.cbt_roster where user_id = $1', [B])]) === b0, '其他玩家的資料完全不變')
const au = (await q(`select * from public.audit_log where action = 'account_delete'`)); ok(au.length === 1 && au[0].detail.case === 'DEL-20270105-01' && !JSON.stringify(au).includes('要走的人') && !JSON.stringify(au).includes('@'), '操作紀錄有案件編號，沒有名稱與信箱', au)
r = await exe(A, '要走的人'); ok(/找不到/.test(r.err || ''), '重複執行：停下來', r); r = await exe(G, '訪客丙', 'DEL-20270105-02'); ok(!r.err && !(await q('select 1 from auth.users where id = $1', [G])).length, '訪客帳號也能刪除', r.err)
console.log(`\n${n - bad}／${n} 通過`); process.exit(bad ? 1 : 0)
