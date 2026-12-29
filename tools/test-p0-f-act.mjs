// 每週活躍度（P0-11）的伺服器規則（PGlite，schema.sql＋loot.sql）
//   node tools/test-p0-f-act.mjs
// 驗證：預設關閉、設定檢查、簽到（台灣時間換日、一天一次、不能重複）、四人團本的定義、手動與自動狩獵分辨、重送與補領不重複計點、
//       草案任務（次數、不同副本、上限）、階段領取（重送、版本不符、鑽石附註）、週界線、未領補發（只發一次、關閉功能也要發、緊急維護時等待）、
//       當週門檻凍結、Beta 只動測試錢包、異常標記、GM 查詢、權限。
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
const PROD = 'prod.377.1', BETA = 'beta.377.1'
const rows = async (q, a) => (await db.query(q, a)).rows, one = async (q, a) => (await rows(q, a))[0]
const call = async (u, fn, a = {}, cl = PROD) => { const r = await rpc(u, fn, a, cl); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one('select data, rev from public.saves where user_id = $1', [u])
const mkSave = (o = {}) => ({ ep: 1, gold: 1e7, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 50, gift: {}, meta: {}, cls: 'knight', ...o })
let un = 0
const mk = async (role = 'player', guest) => {
    const u = guest ? await anon() : await user('u' + ++un + '@example.com'); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query('update public.saves set data = $2, rev = rev + 1 where user_id = $1', [u, JSON.stringify(mkSave({ name: 'n' + un }))])
    await db.query('update public.profiles set name = $2, role = $3 where id = $1', [u, 'n' + ++un, role]); return u
}
const clock = (t) => db.exec(`create or replace function public._act_now() returns timestamptz language sql stable set search_path = '' as $$ select ${t ? `timestamptz '${t}'` : 'now()'} $$;`) // 測試用時鐘（台灣時間）
const cfg = (patch) => db.query(`update public.game_config set v = v || $1 where k = 'act'`, [JSON.stringify(patch)])
const task = (k, p) => db.query(`update public.game_config set v = jsonb_set(v, '{tasks}', (select jsonb_agg(case when e ->> 'k' = $1 then e || $2 else e end order by o) from jsonb_array_elements(v -> 'tasks') with ordinality q(e, o))) where k = 'act'`, [k, JSON.stringify(p)])
const wk = async (u, w, env = 'prod') => one('select * from public.act_week where user_id = $1 and env = $3 and wk = $2::date', [u, w, env])
const claim = async (u, cl, rev) => call(u, 'act_claim', { p_rev: rev ?? (await sv(u)).rev }, cl)

// 計點引擎的測試用一組涵蓋各種規則的任務（不同副本、自動也算、強化、招魂…），和正式的任務清單分開；正式的 135 點清單與有效參與在 test-p0-v-act.mjs
await cfg({ gate: false, tasks: [{"k":"sign","t":"進入村莊簽到","i":"sign","on":true,"ev":"sign","pt":5,"cap":35},{"k":"raid4","t":"四人團本通關","i":"raid","on":true,"ev":"raid","pt":25,"cap":25,"if":{"win":true,"part":true,"n":4}},{"k":"clear","t":"手動通關任一副本","i":"run","on":false,"ev":"run","pt":2,"cap":20,"if":{"win":true,"man":true}},{"k":"hard","t":"手動通關困難以上副本","i":"hard","on":false,"ev":"run","pt":3,"cap":15,"if":{"win":true,"man":true,"df":1}},{"k":"three","t":"手動通關不同的副本","i":"map","on":false,"ev":"run","pt":10,"cap":10,"need":3,"uniq":"dg","if":{"win":true,"man":true}},{"k":"raid1","t":"參加團本（不論勝負）","i":"raid","on":false,"ev":"raid","pt":10,"cap":10,"if":{"part":true}},{"k":"enh","t":"強化裝備","i":"enh","on":false,"ev":"enh","pt":10,"cap":10,"need":10},{"k":"soul","t":"招魂或融合魂魄","i":"soul","on":false,"ev":"soul","pt":10,"cap":10,"need":5},{"k":"run30","t":"通關副本（自動也算）","i":"run","on":false,"ev":"run","pt":10,"cap":10,"need":30,"if":{"win":true}},{"k":"wb","t":"參加世界 BOSS","i":"wb","on":false,"ev":"wb","pt":35,"cap":35,"if":{"weekly":true}},{"k":"pvp","t":"參加競技場","i":"pvp","on":false,"ev":"pvp","pt":25,"cap":25}] })

// ── 1. 預設關閉、設定檢查
await clock('2027-01-04 09:00+08')
const A = await mk(), T = await mk('tester'), G = await mk('gm')
let r = await call(A, 'act_sync'); ok(r.ok && r.on === false && !r.tasks, '預設：正式站關閉，不回傳任何內容', r)
r = await call(A, 'act_sync', {}, BETA); ok(r.on === false, '預設：一般玩家帶 Beta 標頭也看不到', r)
r = await claim(A); ok(r.ok === false && r.reason === 'off', '關閉時不能領取', r)
const bad = async (p, m) => { let e = ''; try { await cfg(p) } catch (x) { e = x.message } ok(/活躍度設定不正確/.test(e), '設定檢查擋下：' + m, e) }
await bad({ tiers: [[50, 200], [25, 400]] }, '階段沒有由小到大'); await bad({ tiers: [[25, 0]] }, '鑽石 0'); await bad({ tiers: [] }, '沒有階段'); await bad({ from: '2027-01-05' }, '開始日不是星期一')
await bad({ on: { prod: 'yes' } }, '開放對象寫錯'); await bad({ tasks: [{ k: 'x', t: 'x', ev: 'run', on: true, pt: 5, cap: 3 }] }, '上限小於配點'); await bad({ tasks: [{ k: 'x', t: 'x', ev: 'run', on: 'true', pt: 5, cap: 5 }] }, '開關不是布林')
await cfg({ on: { beta: 'tester' } }); r = await call(A, 'act_sync'); ok(r.on === false, '開放對象漏填＝不開放', r)
await cfg({ on: { prod: 'all', beta: 'tester' } })

// ── 2. 開始日之前不開
await clock('2027-01-03 23:59+08'); r = await call(A, 'act_sync'); ok(r.on === false && !(await one('select 1 from public.act_log')), '開始日之前：不顯示、不計點', r)

// ── 3. 簽到
await clock('2027-01-04 00:00+08')
r = await call(A, 'act_sync'); ok(r.on && r.sg === 5 && r.pts === 5 && r.wk === '2027-01-04', '第一天進村莊：自動簽到 +5', r)
ok(r.tasks.length === 2 && r.tasks.map((t) => t.k).join() === 'sign,raid4', '只回傳有開放的任務（簽到、四人團本）', r.tasks)
ok(JSON.stringify(r.tiers) === '[[25,200,0],[50,400,0],[75,600,0],[100,800,0]]' && new Date(r.end).toISOString() === '2027-01-10T16:00:00.000Z', '四個階段與截止時間（下週一台灣時間 00:00）', [r.tiers, r.end])
r = await call(A, 'act_sync'); ok(r.sg === 0 && r.pts === 5, '同一天再進村莊：不重複', r)
const par = await Promise.all([1, 2, 3].map(() => call(T, 'act_sync'))); ok(par.reduce((a, x) => a + x.sg, 0) === 5, '同時送出三次：只有一次得分', par.map((x) => x.sg))
await clock('2027-01-04 23:59:59+08'); r = await call(A, 'act_sync'); ok(r.sg === 0, '23:59:59 還是同一天', r)
await clock('2027-01-05 00:00:01+08'); r = await call(A, 'act_sync'); ok(r.sg === 5 && r.pts === 10, '台灣時間換日：可以再簽到', r)
for (const d of ['06', '07', '08', '09', '10']) { await clock(`2027-01-${d} 12:00+08`); await call(A, 'act_sync') }
r = await call(A, 'act_sync'); ok(r.pts === 35 && r.tasks[0].p === 35, '七天全到：35 點（每週上限）', r)
{ const N = await user('nosave@example.com'); await call(N, 'account_bootstrap'); r = await call(N, 'act_sync'); ok(r.on && r.sg === 0 && r.pts === 0, '還沒有存檔的帳號不算進入村莊', r) }
{ const N = await mk('player', true); r = await call(N, 'act_sync'); ok(r.sg === 5, '訪客和 Google 帳號規則相同', r) }
{ await task('sign', { if: { clr: 1 } }); const N = await mk(); r = await call(N, 'act_sync'); ok(r.sg === 0, '參與條件（設定）：沒通關過任何副本不給簽到', r)
  await db.query(`insert into public.run_firsts values ($1, 'goblin', 0)`, [N]); r = await call(N, 'act_sync'); ok(r.sg === 5, '達成條件後同一天補簽', r); await task('sign', { if: {} }) }

// ── 4. 領取
let s0 = await sv(A)
r = await claim(A, PROD, s0.rev - 1); ok(r.reason === 'stale' && (await sv(A)).data.dia === 0, '存檔版本不符：不發', r)
r = await claim(A); ok(r.ok && r.n === 200 && r.t.join() === '25' && r.data.dia === 200 && r.rev === s0.rev + 1, '領取 25 點階段：200 鑽', { n: r.n, t: r.t, rev: r.rev })
ok(r.v.tiers[0][2] === 2 && r.v.tiers[1][2] === 0, '領完的狀態', r.v.tiers)
const dl = await one('select * from public.dia_log where user_id = $1 order by id desc limit 1', [A]); ok(+dl.d === 200 && dl.src === 'act_claim' && dl.ref.act === '2027-01-04' && dl.ref.tiers[0] === 25, '鑽石紀錄附註週次與階段', dl)
r = await claim(A, PROD, s0.rev); ok(r.reason === 'stale' && (await sv(A)).data.dia === 200, '同一個領取請求重送：不重複發', r)
r = await claim(A); ok(r.ok && r.n === 0 && r.rev === (await sv(A)).rev && r.data.dia === 200, '再領一次：沒有可領的', { n: r.n })
{ const N = await mk(); for (const d of ['04', '05', '06', '07', '08']) { await clock(`2027-01-${d} 12:00+08`); await call(N, 'act_sync') } const rv = (await sv(N)).rev; const z = await Promise.all([1, 2, 3].map(() => claim(N, PROD, rv))); ok(z.filter((x) => x.ok && x.n === 200).length === 1 && (await sv(N)).data.dia === 200, '三個領取同時送出：只發一次', z.map((x) => x.n ?? x.reason)) }

// ── 5. 團本：真的走 raid_end
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'raid'`)
await clock('2027-01-10 12:00+08')
const raid = async (us, o = {}) => { // o：n 開戰人數、res、sec、act（各人看到的有參與名單）、left
    const id = crypto.randomUUID(), env = o.env || 'prod'
    await db.query(`insert into public.raid_rooms (id, env, boss, code, leader, state, key, n, started_at) values ($1, $5, 'gobking', $2, $3, 'run', 'k', $4, now() - make_interval(secs => $6))`, [id, id.slice(0, 6), us[0], o.n || us.length, env, o.sec || 300])
    for (let i = 0; i < us.length; i++) await db.query(`insert into public.raid_members (room, user_id, env, name, cls, slot, ready, rw) values ($1, $2, $3, $4, 'knight', $5, true, $6)`, [id, us[i], env, 'm' + i, i, o.rw || 'free'])
    if (o.left !== undefined) await db.query(`update public.raid_members set left_at = now(), live = false where room = $1 and slot = $2`, [id, o.left])
    const out = []
    for (let k = 0; k < 2; k++) for (let i = 0; i < us.length; i++) { if (i === o.left) continue; out[i] = await call(us[i], 'raid_end', { p_room: id, p_res: o.res || 'win', p_t: 200, p_act: o.act || us.map((_, j) => j), p_rev: (await sv(us[i])).rev }, env === 'beta' ? BETA : PROD) }
    return { id, out }
}
const pt = async (u, k, w = '2027-01-04', env = 'prod') => ((await wk(u, w, env)) || { pt: {} }).pt[k] || 0
{
    const M = []; for (let i = 0; i < 4; i++) M.push(await mk())
    let z = await raid(M, { n: 3 }); ok(z.out.every((x) => x.ok && x.win) && !(await pt(M[0], 'raid4')), '三人開戰通關：不算四人團本', z.out.map((x) => x.win ?? x))
    z = await raid(M.slice(0, 4), { res: 'fail' }); ok(!(await pt(M[0], 'raid4')), '四人失敗：不算')
    z = await raid(M, { act: [0, 1, 2] }); const p = []; for (const u of M) p.push(await pt(u, 'raid4')); ok(p.join() === '25,25,25,0', '四人通關：有參與的 25 點，掛機的沒有', [p, z.out.map((x) => x.afk || false)])
    z = await raid(M); ok(await pt(M[0], 'raid4') === 25 && await pt(M[3], 'raid4') === 25, '每週一次封頂；之前掛機的人認真打一場就拿到')
    const c0 = (await one(`select count(*)::int c from public.act_log where task = 'raid4'`)).c
    for (const u of M) await call(u, 'raid_end', { p_room: z.id, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: (await sv(u)).rev }); ok((await one(`select count(*)::int c from public.act_log where task = 'raid4'`)).c === c0, '團本結算重送：不重複計點')
    const N = []; for (let i = 0; i < 4; i++) N.push(await mk())
    z = await raid(N, { left: 3 }); ok(await pt(N[0], 'raid4') === 25 && !(await pt(N[3], 'raid4')), '開戰 4 人、一人中途離開：留下來結算的三人算，離開的不算')
    const Q = []; for (let i = 0; i < 4; i++) Q.push(await mk())
    z = await raid(Q, { rw: 'none' }); ok(z.out[0].norw && await pt(Q[0], 'raid4') === 25, '沒有獎勵的挑戰照樣算（鼓勵帶人）', z.out[0])
    // 參加團本（草案）：不論勝負，但開場就放棄的不算
    await task('raid1', { on: true }); const W = []; for (let i = 0; i < 4; i++) W.push(await mk())
    await raid(W, { res: 'fail', sec: 5 }); ok(!(await pt(W[0], 'raid1')), '草案「參加團本」：開場就放棄不算')
    await raid(W, { res: 'fail', sec: 300 }); ok(await pt(W[0], 'raid1') === 10 && !(await pt(W[0], 'raid4')), '草案「參加團本」：打到底的失敗也算', await pt(W[0], 'raid1')); await task('raid1', { on: false })
}

// ── 6. 副本：真的走 run_start／hunt_run_start → run_settle／run_claim
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'hunt'`)
const run = async (u, o = {}) => { // o：dg、df、win、auto、how（settle｜claim）
    if (o.df || (o.dg && o.dg !== 'goblin')) for (const d of ['goblin', 'crypt', 'castle', 'forge']) for (const f of [0, 1, 2]) await db.query(`insert into public.run_firsts values ($1, $2, $3) on conflict do nothing`, [u, d, f])
    const st = await call(u, o.auto ? 'hunt_run_start' : 'run_start', { p_dungeon: o.dg || 'goblin', p_diff: o.df || 0, p_cls: 'knight' }); if (!st.ok) return { st }
    await db.query(`update public.runs set started_at = now() - interval '400 seconds', lords = $2 where id = $1`, [st.run, o.win === false ? 0 : 1])
    if (o.auto) await db.query(`update public.hunt_runs set at = now() - interval '400 seconds' where run = $1`, [st.run])
    const a = { p_run: st.run, p_rev: (await sv(u)).rev, p_t: 390, p_gold: 10, p_kills: 50, p_won: o.win !== false, p_hp50: false, p_king: false, p_first: false }
    const z = o.how === 'claim' ? await call(u, 'run_claim', { p_rev: a.p_rev }) : await call(u, 'run_settle', a)
    return { st, z, a }
}
for (const k of ['clear', 'hard', 'three', 'run30']) await task(k, { on: true })
{
    const U = await mk(); let z = await run(U); ok(z.z && z.z.ok && await pt(U, 'clear') === 2 && !(await pt(U, 'hard')), '手動通關普通：+2（困難以上不加）', z.st.ok ? z.z.reason || z.z._err || (await wk(U, '2027-01-04')) : z.st)
    let y = await call(U, 'run_settle', z.a); ok(!y.ok && await pt(U, 'clear') === 2, '結算重送：不重複', y.reason)
    y = await call(U, 'run_claim', { p_rev: (await sv(U)).rev }); ok(await pt(U, 'clear') === 2, '結算後再補領：不重複', y.n)
    await run(U, { win: false }); ok(await pt(U, 'clear') === 2, '沒通關：不算')
    await run(U, { how: 'claim' }); ok(await pt(U, 'clear') === 4, '斷線後補領的通關：算一次', await pt(U, 'clear'))
    z = await run(U, { auto: true }); const w = await wk(U, '2027-01-04'); ok(z.z && z.z.ok && w.pt.clear === 4 && w.cnt.run30 === 3, '自動狩獵通關：不算手動，但算「通關副本（自動也算）」', [z.st.reason, w.cnt])
    await run(U, { df: 1 }); await run(U, { df: 2 }); ok(await pt(U, 'hard') === 6, '困難與地獄：各 +3', await pt(U, 'hard'))
    ok(!(await pt(U, 'three')), '不同副本：只打過一種'); await run(U, { dg: 'crypt' }); await run(U, { dg: 'crypt' }); ok((await wk(U, '2027-01-04')).cnt.three === 2, '同一種副本重複打不增加', (await wk(U, '2027-01-04')).cnt)
    await run(U, { dg: 'castle' }); ok(await pt(U, 'three') === 10, '第三種副本：+10')
    for (let i = 0; i < 8; i++) await run(U); const v = await wk(U, '2027-01-04'); ok(v.pt.clear === 20 && v.cnt.clear === 10, '手動通關上限 20', [v.pt, v.cnt])
    ok(v.pts === Object.values(v.pt).reduce((a, b) => a + b, 0) && (await one('select sum(pts)::int s from public.act_log where user_id = $1', [U])).s === v.pts, '總點數＝各任務合計＝逐筆合計', v.pts)
    // 設定改了不會讓已得到的點數變少
    await task('clear', { pt: 1, cap: 10 }); await run(U); ok((await wk(U, '2027-01-04')).pt.clear === 20, '調低配點：已得到的點數不減少'); await task('clear', { pt: 2, cap: 20 })
}
for (const k of ['clear', 'hard', 'three', 'run30']) await task(k, { on: false })

// ── 7. 強化、招魂、融合
{
    await task('enh', { on: true }); await task('soul', { on: true }); await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'tf'`)
    const U = await mk(), K = (await one(`select k from public.enh_items where kind = 'weapon' order by k limit 1`)).k
    const seed = async () => { const d = mkSave({ dia: 1e6 }); d.bag[0] = { u: 1, k: K, e: 0 }; d.bag[1] = { u: 2, k: 'stone', n: 999 }; d.uid = 60; await db.query('update public.saves set data = $2, rev = rev + 1 where user_id = $1', [U, JSON.stringify(d)]) }
    let e = 0, last; for (let i = 0; i < 12; i++) { if (i % 4 === 0) await seed(); const rv = (await sv(U)).rev; last = await call(U, 'enhance_item', { p_uid: 1, p_rev: rv }); if (last.ok) e++; if (i === 0) { const dup = await call(U, 'enhance_item', { p_uid: 1, p_rev: rv }); ok(dup.reason === 'stale', '強化重送：被擋下') } if (e === 9) ok(!(await pt(U, 'enh')), '強化 9 次：還沒有') }
    ok(e >= 10 && await pt(U, 'enh') === 10 && (await wk(U, '2027-01-04')).cnt.enh === 10, '強化 10 次（不論成敗）：+10', [e, last.reason, (await wk(U, '2027-01-04')) && (await wk(U, '2027-01-04')).cnt])
    await seed(); const key = crypto.randomUUID(); let z = await call(U, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: (await sv(U)).rev, p_key: key })
    if (!z.ok) z = await call(U, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: (await sv(U)).rev, p_key: key })
    ok(z.ok && (await wk(U, '2027-01-04')).cnt.soul === 1, '招魂 1 次：進度 1', z.reason || z.message)
    await call(U, 'soul_summon', { p_kind: z.kind, p_n: 1, p_rev: (await sv(U)).rev, p_key: key }); ok((await wk(U, '2027-01-04')).cnt.soul === 1, '招魂重送：不重複')
    const z2 = await call(U, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: (await sv(U)).rev, p_key: crypto.randomUUID() }); ok(z2.ok && await pt(U, 'soul') === 10, '十連招魂：一次補滿 5 次，+10', z2.reason)
    { // 融合：真的走 soul_fuse（一批算好幾組）
        const V = await mk(), f = (await one(`select key f from public.game_config g, jsonb_each(g.v -> 'tf' -> 'forms') e where g.k = 'loot' and (e.value ->> 'q')::int = 1 order by key limit 1`)) || {}
        const need = (await one(`select v -> 'tf' -> 'fuse' f from public.game_config where k = 'loot'`)).f, ns = JSON.stringify(need)
        await db.query('update public.saves set data = $2, rev = rev + 1 where user_id = $1', [V, JSON.stringify(mkSave({ gold: 1e9 }))]); await db.query(`insert into public.soul_bank (user_id, form, env, n) values ($1, $2, 'prod', 200)`, [V, f.f])
        const per = need.need || need.n || 10, a = { p_souls: { [f.f]: Array.isArray(per) ? per[1] : typeof per === 'object' ? per['1'] : per }, p_rev: (await sv(V)).rev, p_key: crypto.randomUUID() }
        const y = await call(V, 'soul_fuse', a); ok(y.ok && (await wk(V, '2027-01-04')).cnt.soul === 1, '融合 1 組：進度 1', [y.reason || y.message, f, ns.slice(0, 200)]); await call(V, 'soul_fuse', a); ok((await wk(V, '2027-01-04'))?.cnt.soul === 1, '融合重送：不重複')
    }
    await task('enh', { on: false }); await task('soul', { on: false })
}

// ── 8. 週界線與補發
const B = await mk(), D = await mk()
for (const d of ['04', '05', '06', '07', '08']) { await clock(`2027-01-${d} 20:00+08`); await call(B, 'act_sync'); await call(D, 'act_sync') } // 25 點
await claim(D) // D 自己領了
for (const u of [B, D]) await db.query(`select public._act($1, 'prod', 'raid', $2, '{"win":true,"part":true,"n":4}')`, [u, 'r:' + crypto.randomUUID()]) // 50 點
await clock('2027-01-11 00:00:30+08'); await db.query('select public._act_tick()'); ok((await wk(B, '2027-01-04')).closed_at === null, '星期一 00:05 之前：排程還不關帳（等進行中的結算）')
// 功能這時候被關掉、又遇到緊急維護
await cfg({ on: { prod: 'off', beta: 'tester' } }); await clock('2027-01-11 00:10+08')
await db.query(`insert into public.game_config (k, v) values ('ops', '{"prod":{"mode":"emergency"}}') on conflict (k) do update set v = excluded.v`); await db.query('select public._act_tick()'); ok((await wk(B, '2027-01-04')).closed_at === null, '緊急維護中：先不發')
await db.query(`update public.game_config set v = '{"prod":{"mode":"normal","pause":["act"]}}' where k = 'ops'`); await db.query('select public._act_tick()'); ok((await wk(B, '2027-01-04')).closed_at === null, '活躍度暫停中：先不發')
await db.query(`update public.game_config set v = '{}' where k = 'ops'`); await db.query('select public._act_tick()')
let ms = await rows('select * from public.mails where user_id = $1', [B]); ok(ms.length === 1 && ms[0].items[0].k === 'dia' && ms[0].items[0].n === 600 && ms[0].expires_at === null && (await wk(B, '2027-01-04')).aut.join() === '25,50', '沒領的兩個階段：補發一封 600 鑽、不會過期（功能關掉也照發）', ms)
ms = await rows('select * from public.mails where user_id = $1', [D]); ok(ms.length === 1 && ms[0].items[0].n === 400, '自己領過 25 點階段的：只補 50 點階段', ms)
await db.query('select public._act_tick()'); await call(B, 'act_sync'); ok((await rows('select 1 from public.mails where user_id = $1', [B])).length === 1 && (await one(`select count(*)::int c from public.act_week where closed_at is null and wk < '2027-01-11'`)).c === 0, '重跑排程、再進村莊：不會再發，全部關帳')
await cfg({ on: { prod: 'all', beta: 'tester' } })
r = await call(B, 'act_sync'); ok(r.wk === '2027-01-11' && r.pts === 5 && r.last && r.last.n === 600 && r.tiers.every((t) => t[2] === 0), '新的一週從 0 開始，並告知上週補發', r)
r = await claim(B); ok(r.ok && r.n === 0, '新的一週領不到上週的階段', r.n)
{ const id = (await one('select id from public.mails where user_id = $1', [B])).id, a = await call(B, 'mail_claim', { p_ids: [id], p_rev: (await sv(B)).rev }), b = await call(B, 'mail_claim', { p_ids: [id], p_rev: (await sv(B)).rev }); ok(a.ok && (await sv(B)).data.dia === 600, '補發信件領取一次，重領不會再給', [a.reason, b.reason, b.n]) }
{ // 沒有排程的環境：自己進村莊就會關帳
    const N = await mk(); for (const d of ['11', '12', '13', '14', '15']) { await clock(`2027-01-${d} 20:00+08`); await call(N, 'act_sync') }
    await clock('2027-01-18 00:00:01+08'); const z = await Promise.all([1, 2].map(() => call(N, 'act_sync'))); ok((await rows('select 1 from public.mails where user_id = $1', [N])).length === 1 && z[0].pts === 5, '沒有排程也不會漏：下次進村莊時補發，兩個請求同時來也只有一封')
    // 關帳之後才輪到的上週結算（交易在換週前開始）：算進新的一週，不遺失
    await clock('2027-01-17 23:59:59+08'); await db.query(`select public._act($1, 'prod', 'raid', 'late', '{"win":true,"part":true,"n":4}')`, [N]); ok((await wk(N, '2027-01-11')).pts === 25 && (await wk(N, '2027-01-18')).pts === 30, '關帳後才到的得分：算進新的一週')
}
// 門檻只影響下一週
await clock('2027-01-19 12:00+08'); await cfg({ tiers: [[10, 100], [120, 900]] }); r = await call(B, 'act_sync'); ok(r.tiers.length === 4, '週中改門檻：這一週不變', r.tiers)
await clock('2027-01-25 12:00+08'); r = await call(B, 'act_sync'); ok(JSON.stringify(r.tiers) === '[[10,100,0],[120,900,0]]', '下一週採用新門檻', r.tiers); await cfg({ tiers: [[25, 200], [50, 400], [75, 600], [100, 800]] })

// ── 9. Beta：和正式站分開，只動測試錢包
await clock('2027-02-01 12:00+08'); { const bk = await sv(T)
    for (const d of ['01', '02', '03', '04', '05']) { await clock(`2027-02-${d} 12:00+08`); await call(T, 'act_sync', {}, BETA) }
    const t0 = +(await one('select coalesce((select n from public.soul_tdia where user_id = $1), 0) n', [T])).n
    r = await claim(T, BETA); const s1 = await sv(T); ok(r.ok && r.n === 200 && !r.data && +r.tdia === t0 + 200 && s1.rev === bk.rev && JSON.stringify(s1.data) === JSON.stringify(bk.data), 'Beta 領取：進測試錢包，存檔完全不變', { n: r.n, tdia: r.tdia })
    ok(!(await wk(T, '2027-02-01')) && (await wk(T, '2027-02-01', 'beta')).pts === 25, 'Beta 與正式站的點數分開')
    await db.query(`select public._act($1, 'beta', 'raid', 'bx', '{"win":true,"part":true,"n":4}')`, [T]); await clock('2027-02-08 01:00+08'); await db.query('select public._act_tick()')
    ok(+(await one('select n from public.soul_tdia where user_id = $1', [T])).n === t0 + 600 && !(await one('select 1 from public.mails where user_id = $1 and title like $2', [T, '上週活躍%'])), 'Beta 週末補發也進測試錢包、不寄信') }

// ── 10. 世界 BOSS 接點（預設關閉）、計點失敗不影響原功能、異常標記
{ const ev = crypto.randomUUID(), U = await mk(), col = (await rows(`select column_name c from information_schema.columns where table_name = 'wb_events' and is_nullable = 'NO' and column_default is null`)).map((x) => x.c)
  const val = { id: ev, env: 'prod', kind: 'weekly', day: '2027-02-08', wk: '2027-02-08', open_at: 'now', start_at: 'now', close_at: 'now', opens: 'now', starts: 'now', ends: 'now', state: 'done', key: 'k', chan: 'k' }; const cs = [...new Set(['id', 'env', 'kind', ...col])]
  let made = true; try { await db.query(`insert into public.wb_events (${cs.join()}) values (${cs.map((_, i) => '$' + (i + 1)).join()})`, cs.map((c) => val[c] ?? 'now')) } catch (e) { made = false; console.log('  wb_events 欄位', cs, e.message) }
  if (made) { await db.query(`insert into public.wb_rewards (ev, user_id, tier) values ($1, $2, 1)`, [ev, U]); ok(!(await wk(U, '2027-02-08')), '世界 BOSS 任務關閉：不計點'); await task('wb', { on: true }); await db.query('delete from public.wb_rewards'); await db.query(`insert into public.wb_rewards (ev, user_id, tier) values ($1, $2, 1)`, [ev, U]); ok(await pt(U, 'wb', '2027-02-08') === 35, '世界 BOSS 任務打開設定就生效：35 點'); await task('wb', { on: false }) } else ok(false, '世界 BOSS 接點測試資料') }
{ const U = await mk(); await task('pvp', { on: true }); await db.query(`select public._act($1, 'prod', 'pvp', 'p:1')`, [U]); await db.query(`select public._act($1, 'prod', 'pvp', 'p:1')`, [U]); ok(await pt(U, 'pvp', '2027-02-08') === 25, '新 PVP 接點：打開設定並呼叫就生效'); await task('pvp', { on: false })
  await task('clear', { on: true }); await db.exec(`alter table public.act_log add constraint zz check (task <> 'clear') not valid`); const z = await run(U); ok(z.z.ok && (await one(`select 1 from public.asset_flags where user_id = $1 and kind = 'act_err'`, [U])), '計點壞掉：副本照常結算，並留下標記', z.z.reason); await db.exec('alter table public.act_log drop constraint zz'); await task('clear', { on: false }) }
{ const U = await mk(); await cfg({ flag: { win: [[10, 60]], day: 3 } }); await task('wb', { on: true }); await task('clear', { on: true })
  await call(U, 'act_sync'); await db.query(`select public._act($1, 'prod', 'raid', 'a', '{"win":true,"part":true,"n":4}')`, [U]); ok(!(await one(`select 1 from public.asset_flags where user_id = $1 and kind = 'act_speed'`, [U])), '30 點：正常'); await db.query(`select public._act($1, 'prod', 'wb', 'a', '{"weekly":true}')`, [U])
  const f = await one(`select * from public.asset_flags where user_id = $1 and kind = 'act_speed'`, [U]); ok(f && (await wk(U, '2027-02-08')).pts === 65, '10 分鐘內 65 點：標記，但點數照給', f && f.detail)
  for (let i = 0; i < 3; i++) await run(U); ok(await one(`select 1 from public.asset_flags where user_id = $1 and kind = 'act_runs'`, [U]), '一天手動通關過多：標記'); await task('wb', { on: false }); await task('clear', { on: false }) }

// ── 11. 暫停、GM、權限、重置範圍
await db.query(`update public.game_config set v = '{"prod":{"mode":"normal","pause":["act"]}}' where k = 'ops'`); { const N = await mk(); r = await call(N, 'act_sync'); ok(r.on && r.pause === true && r.sg === 0, '暫停中：看得到狀態、不簽到', r); r = await claim(N); ok(r.reason === 'ops', '暫停中：不能領', r) } await db.query(`update public.game_config set v = '{}' where k = 'ops'`)
r = await call(A, 'gm_act'); ok(r._err === 403, '一般玩家不能看 GM 查詢', r)
r = await call(G, 'gm_act', { p_env: 'prod', p_weeks: 10 }); const w1 = r.weeks && r.weeks.find((x) => x.wk === '2027-01-04'); const chk = await one(`select sum(dia)::int d, count(*) filter (where pts >= 25)::int h from public.act_week a join public.profiles p on p.id = a.user_id where a.wk = '2027-01-04' and a.env = 'prod' and p.role = 'player'`)
ok(w1 && w1.tiers[0].hit === chk.h && w1.dia === chk.d && w1.tiers[0].got >= 2 && w1.tiers[1].aut >= 2, 'GM 每週彙總：階段達成、領取、補發與鑽石', w1)
r = await call(G, 'gm_act_user', { p_uid: B, p_env: 'prod' }); ok(r.weeks.some((x) => x.wk === '2027-01-04' && x.pts === 50 && x.dia === 600) && r.log.length > 5, 'GM 查個別玩家', r.weeks && r.weeks.length)
for (const t of ['act_week', 'act_weeks', 'act_log']) { let no = false; try { await db.transaction(async (q) => { await q.exec('set local role authenticated'); await q.query('select * from public.' + t) }) } catch (_) { no = true } ok(no, '玩家讀不到 ' + t) }
ok((await one(`select has_function_privilege('authenticated', 'public._act(uuid,text,text,text,jsonb,integer)', 'execute') h`)).h === false, '玩家不能直接呼叫計點')
const sc = (await one('select public._season_scope() v')).v; ok(!sc.unknown.length && !sc.both.length && !sc.gone.length, '重置範圍已登記', sc)
ok((await one(`select count(*)::int c from public.asset_flags where kind = 'act_err' and detail ->> 'err' not like '%zz%'`)).c === 0, '整個過程沒有其他計點錯誤', await rows(`select detail from public.asset_flags where kind = 'act_err' limit 3`))
const tot = await one(`select (select coalesce(sum(dia), 0) from public.act_week where env = 'prod')::int a, (select coalesce(sum(d), 0) from public.dia_log where src = 'act_claim')::int + (select coalesce(sum((items -> 0 ->> 'n')::int), 0) from public.mails where title = '上週活躍獎勵補發')::int b`); ok(tot.a === tot.b && tot.a > 0, '帳面平衡：記錄的發出＝領取＋補發信', tot)
// ── 12. 整份 schema.sql 再執行一次：設定、進度與每一週的階段都保留
{ const snap = async () => JSON.stringify([(await one(`select v from public.game_config where k = 'act'`)).v, await one(`select count(*)::int c, sum(pts)::int p, sum(dia)::int d from public.act_week`), await one('select count(*)::int c from public.act_log'), await rows('select * from public.act_weeks order by env, wk')]), a = await snap()
  let e = ''; try { await db.exec(fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')) } catch (x) { e = x.message } ok(!e && await snap() === a, 'schema.sql 重跑：不出錯，設定與進度不變', e) }
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
