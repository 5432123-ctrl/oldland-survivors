// P0-17 分級緊急管理（開發線 E，2026-12-28）的伺服器測試：
//   單一來源（schema 用到的每個 _ops_gate 代碼都在 _ops_feats；GM 介面列出的每一項伺服器都接受；用戶端沒有自己的名稱表）、
//   一般暫停（進行中的打完並正常結算）、指定功能與指定副本停用、緊急停止單一功能（進行中的停下、停止前的收穫不遺失、恢復後結算或補領）、
//   團本與世界 BOSS 的獎勵保留、原因／操作者／時間、信件與攤位期限補回、正式／Beta 分開、權限。
//   node tools/test-p0-e-ops.mjs
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.111.0', PROD = 'prod.111.0'
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const q = async (s, p) => (await db.query(s, p)).rows, one = async (s, p) => (await q(s, p))[0]
const sv = (u) => one(`select data, rev from public.saves where user_id = $1`, [u])
const rev = async (u) => (await sv(u)).rev
const run = (id) => one(`select * from public.runs where id = $1`, [id])
const S = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'), src = (f) => fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')
const DG = Object.keys(C.dg)[0], DG2 = Object.keys(C.dg)[1]
const MOB = Object.keys(C.dg[DG].mobs)[0]
const P = await user('p@x'), Q = await user('q@x'), T = await user('t@x'), GM = await user('gm@x')
for (const u of [P, Q, T, GM]) { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者' }, p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm', name = '管理員' where id = $1`, [GM]); await db.query(`update public.profiles set role = 'tester', name = '測試員' where id = $1`, [T])
await db.query(`update public.profiles set name = case id when $1 then '甲' else '乙' end where id = any($2)`, [P, [P, Q]])
for (const u of [P, Q, T, GM]) for (const d of Object.keys(C.dg)) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0) on conflict do nothing`, [u, d])
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`)
const set = (o = {}) => call(o.u || GM, 'gm_ops_set', { p_site: o.site || 'prod', p_mode: o.mode || 'normal', p_pause: o.pause || [], p_msg: o.msg ?? '維修中', p_reason: o.why ?? '測試原因', p_check: o.check ?? null, ...(o.stop === undefined ? {} : { p_stop: o.stop }) })
const start = (u, dg = DG, cl = PROD) => call(u, 'run_start', { p_dungeon: dg, p_diff: 0, p_cls: 'knight' }, cl), hunt = (u, dg = DG, cl = PROD) => call(u, 'hunt_run_start', { p_dungeon: dg, p_diff: 0, p_cls: 'knight' }, cl)
const settle = async (u, id, o = {}) => call(u, 'run_settle', { p_run: id, p_t: o.t ?? 120, p_gold: o.g ?? 300, p_kills: o.k ?? 80, p_won: !!o.won, p_hp50: false, p_king: false, p_first: false, p_rev: await rev(u), p_end: o.won ? 'win' : 'retreat' })
const back = (id, s) => db.query(`update public.runs set started_at = started_at - make_interval(secs => $2) where id = $1`, [id, s])
const unlim = () => db.query(`update public.runs set started_at = started_at - interval '1 hour' where settled_at is not null`)

// ── 1. 單一來源
const FE = (await one(`select public._ops_feats() v`)).v, keys = new Set(FE.map((f) => f.k))
const used = new Set([...S.matchAll(/_ops_(?:gate|off|stop)\('([a-z]+)'/g)].map((m) => m[1]))
ok([...used].every((k) => keys.has(k)), 'schema.sql 用到的每個功能代碼都登記在 _ops_feats()', [...used].filter((k) => !keys.has(k)))
ok(keys.size === FE.length && FE.every((f) => f.n && /^[a-z]+$/.test(f.k) && ['run', 'asset', 'town', 'social', 'sys'].includes(f.g) && (f.par || []).every((p) => keys.has(p)) && (f.g === 'sys' || f.d)), '代碼不重複，都有名稱、分類與說明，上層代碼存在')
ok(['hunt', 'act', 'vwheel', 'trade', 'market'].every((k) => FE.some((f) => f.k === k && f.g !== 'sys')), 'hunt、act、vwheel、trade、market 都可以個別停用')
const wired = FE.filter((f) => f.g !== 'sys' && !['trade', 'vwheel', 'act'].includes(f.k)); ok(wired.every((f) => used.has(f.k)), '清單上的每一項都真的有伺服器函式在檢查（trade、vwheel、act 等其他開發線接上）', wired.filter((f) => !used.has(f.k)).map((f) => f.k))
let G = await call(GM, 'gm_ops_get')
ok(JSON.stringify(G.feats) === JSON.stringify(FE.filter((f) => f.g !== 'sys').map((f) => f.k)) && G.feat.length === G.feats.length, 'GM 介面拿到的清單就是這一份')
{ const bad = []; for (const k of [...G.feats, ...G.dgs.map((d) => 'dg:' + d)]) for (const a of ['pause', 'stop']) { const r = await set({ site: 'beta', [a]: [k], ...(a === 'pause' ? { stop: [] } : {}) }); if (!r.ok) bad.push([k, a, r]) } ok(!bad.length, 'GM 介面列出的每一項（含每個副本）伺服器都接受暫停與緊急停止', bad) }
{ const bad = []; for (const f of FE.filter((x) => x.g === 'sys')) if ((await set({ site: 'beta', stop: [f.k] })).reason !== 'pause') bad.push(f.k); ok(!bad.length && (await set({ site: 'beta', pause: ['nope'] })).k === 'nope' && (await set({ site: 'beta', stop: ['dg:nope'] })).k === 'dg:nope', '系統步驟、不存在的功能與副本：拒絕', bad) }
ok(!/OPS_FEAT|const FEAT\b/.test(src('game.js') + src('gm-ops.js')), '用戶端與 GM 介面沒有另外維護名稱表')
await set({ site: 'beta', stop: [] })

// ── 2. 一般暫停：擋新的場次，進行中的打完並正常結算
const RUNK = FE.filter((f) => f.g === 'run').map((f) => f.k)
let r = await start(P), a = r.run; await back(a, 300)
r = await set({ pause: RUNK }); ok(r.ok && r.runs === 0, '一般暫停：不會停下進行中的場次', r)
ok((await start(Q)).reason === 'ops' && (await hunt(Q)).reason === 'ops' && (await call(Q, 'raid_create', { p_boss: 'gobking', p_pub: false })).reason === 'ops', '一般暫停：新的出征、自動狩獵、團本都被擋')
ok((await call(P, 'run_drop', { p_run: a, p_src: MOB })).ok, '一般暫停：進行中的場次照常掉落')
r = await settle(P, a); ok(r.ok && r.sum.gold > 0 && (await run(a)).outcome === 'retreat', '一般暫停：進行中的場次照常結算', r)
r = await set(); ok(r.ok && (await start(Q)).ok, '恢復後可以出征'); await unlim()

// ── 3. 指定功能與指定副本停用
await set({ pause: ['shop'] }); ok((await call(P, 'dye_buy', { p_n: 1 })).reason === 'ops' && (await start(P)).ok, '停用商店：染色（下層功能）也停，出征不受影響')
await set({ pause: ['dye'] }); ok((await call(P, 'dye_buy', { p_n: 1 })).reason === 'ops' && (await call(P, 'shop_buy', { p_k: 'zz', p_rev: 1 })).reason !== 'ops', '只停用染色：商店照常')
await set({ pause: ['hunt'] }); ok((await hunt(Q)).reason === 'ops' && (await start(Q)).ok, '只停用自動狩獵：手動出征照常')
await set({ pause: ['dg:' + DG] }); ok((await start(Q)).reason === 'ops' && (await hunt(Q)).reason === 'ops' && (await start(Q, DG2)).ok, '停用單一副本：只擋那個副本（手動與自動都擋）')
await set(); await unlim()

// ── 4. 緊急停止單一功能
r = await hunt(P); const h1 = r.run; await back(h1, 200)
r = await start(Q); const m1 = r.run; await back(m1, 200)
await call(P, 'run_drop', { p_run: h1, p_src: MOB, p_pr: { g: 50, t: 100, k: 30 } }); await db.query(`update public.runs set loot = '[["g_sword1",1,0]]', stones = 2 where id = $1`, [h1])
r = await set({ stop: ['hunt'], msg: '狩獵維修中' }); ok(r.ok && r.runs === 1 && (await run(h1)).stop_at && (await run(h1)).sup && !(await run(m1)).stop_at, '緊急停止自動狩獵：只停下自動狩獵的場次', r)
r = await call(P, 'run_drop', { p_run: h1, p_src: 'lord' }); ok(r.ok === false && r.reason === 'ops' && r.stop === true && (await run(h1)).lords === 0, '停止後：那一場不再有新的掉落（下一次往來就知道要停）', r)
ok((await one(`select count(*)::int n from public.asset_flags where user_id = $1`, [P])).n === 0, '停止後還在送掉落請求不會被記成異常')
{ const g0 = await sv(P); r = await settle(P, h1); ok(r.reason === 'ops' && r.stop && !(await run(h1)).settled_at && (await sv(P)).rev === g0.rev, '停止中：結算先保留，場次與戰利品還在', r)
  r = await call(P, 'run_claim', { p_rev: g0.rev }); ok(r.ok && r.n === 0 && r.held === 1 && !(await run(h1)).settled_at, '停止中：補領略過這一場、不會丟掉', r) }
ok((await call(Q, 'run_drop', { p_run: m1, p_src: MOB })).ok && (await settle(Q, m1)).ok, '手動出征的場次完全不受影響')
ok((await hunt(P)).reason === 'ops', '停止中不能開新的自動狩獵')
{ const o = await call(P, 'ops_state'); ok(o.mode === 'normal' && o.stop.includes('hunt') && o.pause.includes('hunt') && o.nm.hunt === '自動狩獵' && o.msg === '狩獵維修中', '玩家端：知道哪一項停止、名稱與說明（舊版用戶端看 pause）', o) }
ok((await one(`select public._ops_gate('hunt', null) v`)).v === 'stopped', '_ops_gate 分得出停止與暫停')
await set({ stop: [] }); await db.query(`update public.runs set stop_at = stop_at - interval '20 minutes', sup = sup - interval '20 minutes', started_at = started_at - interval '20 minutes' where id = $1`, [h1])
ok((await call(P, 'run_drop', { p_run: h1, p_src: 'lord' })).stop === true, '恢復後：停止過的那一場也不能繼續掉落')
{ const s0 = await sv(P); r = await settle(P, h1, { t: 1400, g: 999999, k: 99999, won: true }); const s1 = await sv(P)
  ok(r.ok && s1.data.bag.some((x) => x && x.k === 'g_sword1') && r.sum.secs <= 220 && !r.sum.won, '恢復後結算：停止前的戰利品拿到，時間只算到停止的那一刻，沒打倒終局王不算通關', r)
  ok(r.sum.gold > 0 && s1.data.gold > s0.data.gold && (await run(h1)).outcome === 'stop', '停止前的金幣照上限發放，結束方式記為「緊急停止」', [r.sum.gold, (await run(h1)).outcome])
  ok((await settle(P, h1)).reason === 'done', '同一場只能結算一次') }
await unlim()
// 停止後關掉網頁：恢復後由補領發放（用途中回報的進度）
r = await hunt(P); const h2 = r.run; await back(h2, 400); await call(P, 'run_drop', { p_run: h2, p_src: MOB, p_pr: { g: 80, t: 200, k: 60 } }); await db.query(`update public.runs set loot = '[]', stones = 0, elites = 0, prog = '{"g":80,"t":200,"k":60}' where id = $1`, [h2])
await set({ stop: ['dg:' + DG] }); ok((await run(h2)).stop_at, '緊急停止單一副本：那個副本進行中的場次也停')
await set({ stop: [] }); { const s0 = await sv(P); r = await call(P, 'run_claim', { p_rev: s0.rev }); ok(r.ok && r.n === 1 && r.data.gold === s0.data.gold + 80 && (await run(h2)).outcome === 'stop', '沒有回來結算：恢復後補領停止前回報過的金幣（沒有裝備的場次也不會被當成空場）', [r.n, r.data && r.data.gold, s0.data.gold]) }
await unlim()
// 已經打倒終局王才被停止 → 照通關
r = await start(Q); const w1 = r.run; await back(w1, 900); await db.query(`update public.runs set lords = 1, lord_at = now() where id = $1`, [w1])
await set({ stop: ['dungeon'] }); ok((await settle(Q, w1, { won: true, t: 850 })).reason === 'ops' && (await call(Q, 'run_respin', { p_run: w1, p_rev: await rev(Q), p_pay: 'gold' })).ok === false, '緊急停止副本出征：結算停下；付費轉盤已取消（一律拒絕）')
await set({ stop: [] }); r = await settle(Q, w1, { won: true, t: 850 }); ok(r.ok && r.sum.won && r.sum.clear > 0 && (await run(w1)).outcome === 'win', '停止前已經打倒終局王：恢復後照通關結算', r)

// ── 5. 團本、世界 BOSS、競技場：停止期間獎勵保留在伺服器
await set({ stop: ['raid', 'wb', 'pvp'] })
ok((await call(P, 'wb_claim', { p_ev: '00000000-0000-0000-0000-000000000000', p_rev: 1 })).stop === true, '世界 BOSS 停止中：領獎先保留')
const RM = '00000000-0000-0000-0000-0000000000aa', RM2 = '00000000-0000-0000-0000-0000000000ab'
await db.query(`insert into public.raid_rooms (id, env, boss, code, leader, key, state, started_at, n) values ($1, 'prod', 'gobking', 'AAAAAA', $2, 'k', 'run', now() - interval '240 seconds', 2)`, [RM, P])
for (const [u, sl] of [[P, 0], [Q, 1]]) await db.query(`insert into public.raid_members (room, user_id, env, name, cls, slot, ready, live) values ($1, $2, 'prod', 'x', 'knight', $3, true, true)`, [RM, u, sl])
const rend = async (u) => call(u, 'raid_end', { p_room: RM, p_res: 'win', p_t: 240, p_act: [0, 1], p_rev: await rev(u) })
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, 2 from unnest($2::text[]) d on conflict do nothing`, [P, Object.keys(C.dg)])
await rend(P); r = await rend(Q); { const o = await one(`select state, result from public.raid_rooms where id = $1`, [RM]); ok(r.reason === 'ops' && r.stop && o.state === 'done' && o.result === 'win' && !(await q(`select 1 from public.raid_members where room = $1 and res is not null`, [RM])).length, '團本停止中：通關照常判定，獎勵先不發、不扣次數', [r, o]) }
await set({ stop: [] })
await db.query(`insert into public.raid_rooms (id, env, boss, code, leader, key, state) values ($1, 'prod', 'gobking', 'BBBBBB', $2, 'k', 'open')`, [RM2, Q]); ok((await one(`select public._raid_enter($1, $2, false) v`, [RM2, P])).v === 'claim', '獎勵還沒領完：先不能換到別的隊伍（換了就領不到）', await one(`select public._raid_enter($1, $2, false) v, public._raid_my($2) m`, [RM2, P]))
r = await rend(P); ok(r.ok && r.win && Array.isArray(r.bag) && r.data, '團本恢復後：重送就領到獎勵', r); ok((await rend(P)).dup === true && (await one(`select public._raid_enter($1, $2, false) v`, [RM2, P])).v !== 'claim', '只領得到一次，領完可以加入新的隊伍')
await set({ stop: ['raid', 'wb', 'pvp'] })
ok((await one(`select public._ops_hit('["dungeon"]', 'raid') a, public._ops_hit('["dungeon"]', 'wb') b, public._ops_hit('["dungeon"]', 'pvp') c, public._ops_hit('["raid"]', 'dungeon') d`)).a && !(await one(`select public._ops_hit('["raid"]', 'dungeon') d`)).d, '停止副本出征會一起停下層的團本、世界 BOSS；反過來不會')
await set({ stop: [] })

// ── 6. 紀錄、期限、站別
r = await set({ stop: ['market', 'mail'], why: '市場異常' }); G = await call(GM, 'gm_ops_get')
{ const fi = G.ops.prod.fi.market; ok(fi.lv === 'stop' && fi.by === GM && fi.why === '市場異常' && fi.at && G.names[GM] === '管理員', '每一項都記下等級、原因、操作者、時間', fi)
  const e = await one(`select * from public.ops_events order by id desc limit 1`); ok(e.kind === 'stop' && e.sev === 4 && e.title.includes('擺攤市集') && e.actor === GM, '緊急停止寫進事件中心（用中文名稱）', e)
  ok((await one(`select detail from public.audit_log where action = 'ops_set' order by id desc limit 1`))?.detail?.stop?.includes('market') ?? (await one(`select detail from public.audit_log order by id desc limit 1`)).detail.stop.includes('market'), '操作紀錄也有') }
await db.query(`insert into public.mails (user_id, sender, title, body, items, expires_at, created_at) values ($1, 'gm', 't', 'b', '[{"k":"gold","n":5}]', now() + interval '10 minutes', now() - interval '3 hours')`, [P]).catch(async (e) => ok(false, '建立測試信件', String(e)))
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{prod,stop_at,mail}', to_jsonb(now() - interval '2 hours')), '{prod,stop_at,market}', to_jsonb(now() - interval '2 hours')) where k = 'ops'`)
{ const t0 = (await one(`select expires_at t from public.mails where user_id = $1 order by id desc limit 1`, [P])).t; ok((await call(P, 'mail_claim', { p_ids: [1], p_rev: 1 })).reason === 'ops', '停止信件領取：領不了')
  r = await set({ pause: ['mail'], stop: ['market'] }); ok(r.ok && (await one(`select expires_at t from public.mails where user_id = $1 order by id desc limit 1`, [P])).t.getTime() === t0.getTime(), '停止改成暫停：還沒恢復，期限先不動')
  G = await call(GM, 'gm_ops_get'); ok(new Date(G.ops.prod.pause_at.mail) < Date.now() - 7e6, '停止改成暫停：保留最早的開始時間')
  r = await set({ stop: [] }); const t1 = (await one(`select expires_at t from public.mails where user_id = $1 order by id desc limit 1`, [P])).t; ok(t1 - t0 >= 7190e3, '恢復：信件期限補回被停止的時間', [r.shift, (t1 - t0) / 1000]); ok(r.shift && r.shift['prod:mail'] && r.shift['prod:market'], '恢復：信件與攤位都補期限', r.shift) }
await set({ site: 'beta', stop: ['hunt'] }); ok(!(await call(P, 'ops_state')).stop.includes('hunt') && (await call(T, 'ops_state', {}, BETA)).stop.includes('hunt'), 'Beta 的停止只影響 Beta')
r = await set({ site: 'beta', pause: ['shop'] }); G = await call(GM, 'gm_ops_get'); ok(r.ok && G.ops.beta.stop.includes('hunt') && G.ops.beta.pause.includes('shop'), '舊版管理介面（沒有帶停止清單）不會誤解除停止中的功能')
await set({ site: 'beta', stop: [] }); ok((await one(`select detail->'stop' s, kind k from public.ops_events order by id desc limit 1`)).k === 'resume', '解除緊急停止：事件記為恢復')
ok((await set({ u: P, stop: ['hunt'] }))._err === 403 && (await set({ stop: ['hunt'], why: 'x' })).reason === 'reason', '只有 GM 能切換，而且要填原因')
for (const fn of ['_ops_feats', '_ops_stops', '_ops_stop', '_ops_run_st', '_ops_hit', '_ops_fname']) { const x = await one(`select bool_or(has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')) b from pg_proc p where p.proname = $1`, [fn]); if (x.b) ok(false, '內部函式不開放：' + fn) }
ok(true, '內部函式都不開放給用戶端')
// 全服緊急維護後恢復：停止清單還在
await set({ stop: ['hunt'] }); await set({ mode: 'emergency', stop: ['hunt'] }); ok((await start(P)).reason === 'ops', '全服緊急維護照舊全部擋')
r = await set({ stop: ['hunt'], check: { cause: true, consistency: true, versions: true, settle: true } }); ok(r.ok && (await hunt(P)).reason === 'ops', '解除全服緊急維護後，還沒處理完的功能可以繼續停止', r); await set({ stop: [] })
console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
