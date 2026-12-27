// 封測自動關服（schema.sql 的 @cbtclose，T-CLOSE）伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-cbt-close.mjs
// 驗證：排定後不提早公布倒數；到公布時間才回傳；時間到由伺服器時間直接關服（不靠排程、不靠 GM）；新舊版用戶端、重新登入、新帳號都不能繼續玩；
//       GM 另排重啟不會讓關服消失；活動結算完才保存紀錄與凍結名單；沒結算完先留一份、結算後重新凍結；出錯會重試；關服後的新帳號不列入；
//       不刪檔（存檔、裝備、寵物、世代都不變）；取消；權限；沒有排定時 restart_state 和以前一樣。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'
import fs from 'node:fs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = 'prod.377.0') => { const r = await rpc(U && U.u, fn, a, ch, U && U.d.sid, U && U.d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const save = (o = {}) => ({ ep: 1, gold: 1000, dia: 5, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const mk = async (nm, role = 'player', guest = false) => {
    const U = { u: guest ? await anon() : await user(nm + '@example.test'), d: dev() }
    await call(U, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3, created_at = now() - interval '5 days' where id = $1`, [U.u, role, nm]); await call(U, 'save_put', { p_data: save(), p_rev: 0 })
    await db.query(`insert into public.seen_day (user_id, env, day) values ($1, 'prod', '2026-12-20') on conflict do nothing`, [U.u]); return U
}
const cfg = async () => (await q1(`select v from public.game_config where k = 'cbt_close'`)).v
const tick = async () => (await q1(`select public._cbt_close_tick() r`)).r
// 時間快轉 s 秒：關服排程與設定一起往前挪
const skip = async (s) => { await db.query(`update public.restarts set at = at - make_interval(secs => $1), maint_eta = maint_eta - make_interval(secs => $1)`, [s]); await db.query(`update public.game_config set v = v || jsonb_build_object('at', (v ->> 'at')::timestamptz - make_interval(secs => $1)) where k = 'cbt_close'`, [s]) }
const st = (U = null, ch) => call(U, 'restart_state', { p_ch: 'prod' }, ch)
const set = (min, extra = '') => q1(`select public._cbt_close_set('prod', now() + interval '${min} minutes', now() + interval '3 days', true, 'CLOSE CBT'${extra}) r`)

const A = await mk('alice'), G = await mk('gm', 'gm'), V = await mk('visitor', 'player', true)
await db.query(`insert into public.pets (user_id, env, k, src) values ($1, 'prod', 'xpet', 'test')`, [A.u])
await db.query(`insert into public.xmas_acct (user_id, env, box) values ($1, 'prod', 2)`, [A.u])
await db.query(`insert into public.game_config (k, v) values ('fin', '{"on":{"prod":"all","beta":"tester"},"ttl":60}') on conflict (k) do update set v = excluded.v`)
await db.query(`update public.game_config set v = jsonb_set(v, '{rank,on,prod}', '"all"') where k = 'xmas'`)
const base = await q1(`select (select md5(string_agg(user_id::text || rev || data::text, ',' order by user_id)) from public.saves) s, (select count(*)::int from public.pets) p, (select v from public.game_config where k = 'epoch') e`)

let r = await st(); ok(r.next === null && r.soon === null && r.ops.maint === null, '沒有排定：restart_state 沒有倒數', r)
for (const f of ['_cbt_close_set', '_cbt_close_tick', '_cbt_close_cancel', '_cbt_close_row', '_cbt_close_ready']) { const x = (await q1(`select bool_or(has_function_privilege(r, p.oid, 'execute')) x from pg_proc p, unnest(array['anon','authenticated']) r where p.proname = $1`, [f])).x; ok(x === false, f + ' 不對外開放', x) }
ok(await db.query(`select public._cbt_close_set('prod', now() + interval '1 hour', now() + interval '1 day', true, 'x')`).then(() => false, () => true), '確認字串不對就拒絕')
ok(await db.query(`select public._cbt_close_set('prod', now() - interval '1 hour', now() + interval '1 day', true, 'CLOSE CBT')`).then(() => false, () => true), '不能排在過去')
ok((await q1(`select public._cbt_close_tick() r`)).r === null, '沒有設定時 tick 什麼都不做')

r = (await set(720)).r; ok(r.ok && r.st === 'wait', '排定 12 小時後關服', r)
r = await st(); ok(r.next === null && r.soon > r.now && Math.abs(r.soon - r.now - 710 * 60000) < 5000, '還沒到公布時間：不顯示倒數，只告訴用戶端什麼時候再問', r)
ok((await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).ok, '倒數前照常出征')
await skip(710 * 60 + 2); await tick()
r = await st(); ok(r.next && r.next.kind === 'cbt' && r.next.at - r.now < 600000 && r.next.at - r.now > 590000 && r.next.lock === 0 && r.soon === null, '關服前 10 分鐘：開始公布倒數', r)
ok(/正式開服/.test(r.next.msg) && /Google/.test(r.next.msg), '公告內容提到 Google 綁定與預計正式開服', r.next.msg)
ok(!(await cfg()).fin, '排行榜還沒鎖榜：不啟動集合演出')
ok((await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })).ok, '倒數期間仍可遊玩')
// GM 另外排一次重啟 → 關服排程被取代 → 下一次 tick 補回來，時間不變
const at0 = (await cfg()).at; r = await call(G, 'gm_restart_set', { p_ch: 'prod', p_minutes: 30, p_reason: '測試', p_msg: '' }); ok(r.ok, 'GM 另外排了重啟')
await tick(); r = await st(); ok(r.next && r.next.kind === 'cbt' && Math.abs(r.next.at - Date.parse(at0)) < 1000, '封測關服照原定時間補回來', r.next)
// 排行榜鎖榜 → 集合演出自動設定
await db.query(`insert into public.xmas_rank_state (env, final_at) values ('prod', now())`); await tick()
r = await call(A, 'fin_info'); ok(r.sch && Math.abs(r.sch.end - Date.parse(at0)) < 1000, '活動結算完成：集合演出自動設定', r); await db.query(`delete from public.xmas_rank_state where env = 'prod'`)

// 時間到：完全沒有執行 tick，也已經關服
await skip(600)
r = await st(); ok(r.next === null || r.next.kind !== 'cbt', '倒數結束'); ok(r.ops.maint && r.ops.maint.kind === 'cbt' && r.ops.mode === 'emergency' && r.gen > 0, '時間到：伺服器直接進入維護（沒有經過任何排程或 GM）', r.ops)
const gen = r.gen
for (const [c, nm] of [['prod.377.0', '沒有重新載入的頁面'], [`prod.377.${gen}`, '重新整理後的頁面'], ['prod.300.0', '舊版用戶端'], ['beta.377.0', '假冒 Beta 標頭'], [undefined, '沒有版本標頭']]) {
    r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, c); ok(r.ok === false && ['ops', 'restart', 'rslock'].includes(r.reason), '不能出征：' + nm, r) }
for (const [f, a] of [['shop_buy', { p_k: 'pot_s', p_n: 1 }], ['hunt_start', {}], ['chat_key', {}]]) { r = await call(A, f, a, `prod.377.${gen}`); ok(r._err || r.ok === false, '不能使用：' + f, r) }
const N = { u: await user('late@example.test'), d: dev() }; await call(N, 'account_bootstrap', {}, `prod.377.${gen}`)
r = await call(N, 'save_put', { p_data: save(), p_rev: 0 }, `prod.377.${gen}`); ok(r._err, '關服後的新帳號不能建立角色', r)
r = await call(A, 'gm_maint_end', { p_id: 1, p_reason: 'xx' }, `prod.377.${gen}`); ok(r._err === 403, '玩家不能自己結束維護', r)
await db.query(`insert into public.seen_day (user_id, env, day) values ($1, 'prod', '2026-12-27') on conflict do nothing`, [N.u])

await tick(); ok((await cfg()).st === 'closed', 'tick：狀態改成已關服')
ok((await q1(`select count(*)::int c from public.cbt_roster`)).c === 0, '10 分鐘內先等中斷的場次結算，不凍結')
await skip(601); await tick(); ok((await cfg()).st === 'closed' && !(await cfg()).partial_at, '活動還沒結算完：先等')
await skip(1200); await tick(); let c = await cfg()
ok(c.st === 'closed' && c.partial_at && c.roster.rows >= 3 && (await q1(`select count(*)::int c from public.cbt_rec where final`)).c === 0, '30 分鐘還沒結算完：先保存一份名單，紀錄還不定案', c)
const p1 = c.partial_at; await tick(); ok((await cfg()).partial_at === p1, '不會每分鐘重複凍結')
await db.query(`insert into public.xmas_rank_state (env, final_at) values ('prod', now())`)
await db.query(`update public.xmas_acct set box = 5 where user_id = $1`, [A.u])
// 出錯 → 復原並重試
await db.exec(`alter function public._cbt_roster_freeze(date, text) rename to _x_freeze`); await tick(); c = await cfg()
ok(c.st === 'closed' && c.nerr === 1 && /_cbt_roster_freeze/.test(c.err) && (await q1(`select count(*)::int c from public.cbt_rec where final`)).c === 0, '凍結出錯：整步復原、記下錯誤', c)
await db.exec(`alter function public._x_freeze(date, text) rename to _cbt_roster_freeze`); await tick(); c = await cfg()
ok(c.st === 'frozen' && c.rec.done && !c.err && c.frozen_at, '下一分鐘重試成功：紀錄與名單都定案', c)
const row = async (u) => q1(`select * from public.cbt_roster where user_id = $1`, [u])
r = await row(A.u); ok(r.google && !r.skip && r.boxes === 5 && r.pets.includes('xpet'), '玩家：有資格，寵物與寵物箱用結算後的數字', r)
r = await row(V.u); ok(r && !r.google, '訪客：照實記下，沒有綁定', r); r = await row(G.u); ok(r.skip === 'role', 'GM 不列入', r)
r = await row(N.u); ok(r && r.skip === 'late', '關服後才建立的帳號不列入', r); ok(c.roster.a_ok === 1, '有資格的人數正確', c.roster)

// 不刪檔
r = await q1(`select (select md5(string_agg(user_id::text || rev || data::text, ',' order by user_id)) from public.saves) s, (select count(*)::int from public.pets) p, (select v from public.game_config where k = 'epoch') e`)
ok(JSON.stringify(r) === JSON.stringify(base), '沒有刪檔：存檔、寵物、世代完全不變', { r, base })
const src = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), sec = src.slice(src.indexOf('-- @cbtclose-begin'), src.indexOf('-- @cbtclose-end'))
ok(!/_season_reset|truncate|delete from/i.test(sec.replace(/--.*/g, '')), '自動關服的程式裡沒有任何刪檔或清除')
const before = JSON.stringify(await cfg()); await tick(); ok(JSON.stringify(await cfg()) === before, '完成後再執行：什麼都不做')
r = await st(); ok(r.ops.maint, '完成後仍然維持維護，不會自己開服')
await db.query(`update public.restarts set maint_eta = now() - interval '1 hour' where maint_eta is not null`); r = await st(); ok(r.ops.maint, '過了預計開服時間也不會自己開服')
const id = r.ops.maint.id; r = await call(G, 'gm_maint_end', { p_id: id, p_reason: '正式開服' }, `prod.377.${gen}`); ok(r.ok, 'GM 可以照常結束維護', r)
r = await st(); ok(!r.ops.maint, '結束後恢復'); 

// 取消與 GM 取消
r = (await set(5)).r; await tick(); ok((await st()).next, '再排一次：倒數出現'); r = (await q1(`select public._cbt_close_cancel() r`)).r; ok(r.ok && !(await st()).next && (await cfg()).st === 'cancel', '取消排程', r); await tick(); ok(!(await st()).next, '取消後不會被補回來')
r = (await set(5)).r; r = await call(G, 'gm_restart_cancel', { p_id: r.rid }, `prod.377.${gen}`); ok(r.ok, 'GM 面板可以取消', r); await tick(); ok(!(await st()).next && (await cfg()).st === 'cancel', 'GM 明確取消：不補回來')
// 演練模式（不凍結）
r = (await q1(`select public._cbt_close_set('beta', now() + interval '1 minutes', now() + interval '1 day', false, 'CLOSE CBT') r`)).r; const fz = (await q1(`select max(frozen_at) x from public.cbt_roster`)).x
await skip(700); await tick(); await tick(); c = await cfg(); ok(c.st === 'frozen' && c.dry && +(await q1(`select max(frozen_at) x from public.cbt_roster`)).x === +fz, 'Beta 演練：只關服，不碰名單', c)
ok(!(await st()).ops.maint && (await call(null, 'restart_state', { p_ch: 'beta' })).ops.maint, 'Beta 關服不影響正式站')
console.log(fails ? `\n✗ ${fails}／${n} 項失敗` : `\n✓ ${n} 項全部通過`); process.exit(fails ? 1 : 0)
