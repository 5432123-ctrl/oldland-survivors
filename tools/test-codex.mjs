// 典藏錄（統一收藏圖鑑，T-CODEX）的伺服器測試：PGlite＋正式的 schema.sql＋loot.sql
//   node tools/test-codex.mjs
// 驗證：開關、登錄資格（種類、強化等級、上鎖、凍結、交易中、穿著／倉庫）、重複登錄、舊存檔版本、裝備守恆、典藏點數與階級獎勵只發一次、
//   Beta 只用測試裝備不碰存檔、站別分開、魂魄收藏不受影響、紀錄與 GM 查詢、重置範圍、未登入與一般帳號的權限。
// PGlite 只有一條連線；真正同時送出的請求由 tools/test-codex-concurrency.mjs 用實際的 Postgres 驗證。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
import '../src/codexdef.js'
const C = globalThis.OL_LOOT.CFG, X = globalThis.OL_CODEX
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.399.0', PROD = 'prod.399.0'
const call = async (uid, fn, args = {}, cl = PROD) => { const r = await rpc(uid, fn, args, cl); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items, size = C.bag) => { const b = Array(size).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const all = async (q, a) => (await db.query(q, a)).rows
const reg = async (u, sid, i, uu, o = {}) => { const s = await getSave(u); return call(u, 'codex_reg', { p_sid: sid, p_i: i, p_u: uu, p_rev: o.rev ?? s.rev }, o.cl) }
const gearN = (d) => [...(d.bag || []), ...Object.values(d.eq || {}), ...(d.box || []), ...(d.wh || [])].filter((o) => o && C.items[o.k] && C.items[o.k].sell).length
const setOn = (prod, beta) => db.query(`update public.game_config set v = jsonb_set(v, '{on}', $1::jsonb) where k = 'codex'`, [JSON.stringify({ prod, beta })])

const A = await user('a@x'), B = await user('b@x'), T = await user('t@x'), GM = await user('gm@x'), GST = await anon()
for (const u of [A, B, T, GM, GST]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set name = case id when $1 then '收藏家阿明' when $2 then '路人小華' else name end where id = any($3)`, [A, B, [A, B]])
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T]); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])

// ── 0. 設定和 src/codexdef.js 一致
{ const c = (await one(`select v from public.game_config where k = 'codex'`)).v
  ok(Object.keys(c.sets).length === Object.keys(X.sets).length && c.ranks.length === X.ranks.length && c.on.prod === 'off' && c.on.beta === 'tester', '資料庫的收藏內容和 codexdef.js 相同；正式站預設關閉、Beta 只有測試玩家', c.on)
  ok(Object.values(c.sets).every((s) => s.s.every(([k]) => C.items[k] && C.items[k].sell && C.items[k].q <= 4 && !/^t_/.test(k))), '每一格都是掉落表裡已開放的正式裝備') }

// ── 1. 開關
let r = await call(A, 'codex_state', {}); ok(r.ok && r.on === false, '正式站關閉時：狀態＝未開放', r)
await setSave(A, mkSave({ uid: 300, bag: bagOf([{ u: 201, k: 'w_sword1' }]) }))
r = await reg(A, 'b1', 0, 201); ok(!r.ok && r.reason === 'off' && gearN((await getSave(A)).data) === 1, '關閉時不能登錄，裝備還在', r)
r = await call(T, 'codex_state', {}, BETA); ok(r.ok && r.on && r.env === 'beta' && r.test === true && r.kit === true && r.pts === 0, 'Beta 測試玩家：開放，用測試裝備', r)
r = await call(B, 'codex_state', {}, BETA); ok(r.ok && r.on === false, 'Beta 一般玩家：未開放', r)
r = await rpc(null, 'codex_reg', { p_sid: 'b1', p_i: 0, p_u: 1, p_rev: 1 }, PROD); ok(r.status !== 200, '未登入不能登錄', r.status)
r = await rpc(null, 'codex_state', {}, PROD); ok(r.status !== 200, '未登入不能讀狀態', r.status)
await setOn('all', 'tester')
r = await call(A, 'codex_state', {}); ok(r.on && r.env === 'prod' && r.test === false && !('tg' in r) && r.n === Object.keys(X.sets).length, '正式站開放後：狀態正常，不帶測試裝備', r)
r = await call(GST, 'codex_state', {}); ok(r.on === true, '訪客帳號同樣開放', r)

// ── 2. 登錄資格（正式站）：不合格的一律不消耗
const seed = () => setSave(A, mkSave({ uid: 500, eq: { weapon: { u: 410, k: 'w_sword1' } }, wh: [{ u: 420, k: 'w_sword1' }], box: [{ u: 430, k: 'w_sword1' }],
    bag: bagOf([{ u: 401, k: 'w_sword1' }, { u: 402, k: 'w_staff1', lk: 1 }, { u: 403, k: 'w_bow1', nb: 1 }, { u: 404, k: 'w_blade1', e: 3 }, { u: 405, k: 'w_sword1', e: 6 }, { u: 406, k: 'w_sword1', e: 5 },
        { u: 407, k: 'stone', n: 60 }, { u: 408, k: 'g_sword2' }, { u: 409, k: 't_blade' }]) }))
await seed()
const a0 = await getSave(A), g0 = gearN(a0.data)
const bad = async (sid, i, u, why, msg, o) => { const x = await reg(A, sid, i, u, o); const s = await getSave(A); ok(!x.ok && x.reason === why && s.rev === a0.rev && gearN(s.data) === g0, msg + ' → ' + why, x) }
await bad('zz', 0, 401, 'bad', '不存在的藏品組')
await bad('b1', 9, 401, 'bad', '不存在的格子')
await bad('b1', -1, 401, 'bad', '負數格子')
await bad('b1', 0, 999, 'noitem', '背包裡沒有這一件')
await bad('b1', 0, 410, 'noitem', '穿在身上的不能登錄')
await bad('b1', 0, 420, 'noitem', '倉庫裡的不能登錄')
await bad('b1', 0, 430, 'noitem', '暫存箱裡的不能登錄')
await bad('b1', 1, 401, 'mismatch', '種類不符（木劍放到法杖格）')
await bad('b1', 0, 407, 'mismatch', '強化石不是裝備')
await bad('b1', 1, 402, 'locked', '上鎖的裝備')
await bad('b5', 0, 401, 'low', '需要 +6，交 +0')
await bad('b5', 0, 406, 'low', '需要 +6，交 +5')
await bad('b1', 0, 401, 'stale', '舊的存檔版本', { rev: a0.rev - 1 })
{ const cid = (await one(`insert into public.recall_cases (title, reason, filter, state) values ('測試', '測試', '{}', 'frozen') returning id`)).id
  await db.query(`insert into public.recall_items (case_id, user_id, loc, pos, k, u, item, state) values ($1, $2, 'bag', '401', 'w_sword1', 401, '{}', 'frozen')`, [cid, A])
  await bad('b1', 0, 401, 'frozen', '被回收案件凍結的裝備'); await db.query(`delete from public.recall_items where user_id = $1`, [A]); await db.query(`delete from public.recall_cases where id = $1`, [cid]) }
await db.query(`insert into public.trades (env, a, b, an, bn, st, ao) values ('prod', $1, $2, 'a', 'b', 'open', '{"dia":0,"items":[{"u":401,"k":"w_sword1","e":0,"q":0}],"stk":{}}')`, [A, B])
await bad('b1', 0, 401, 'trade', '正放在交易視窗裡的裝備')
await db.query(`update public.trades set st = 'cancel' where a = $1`, [A])

// ── 3. 正常登錄：消耗指定的那一件、存檔版本＋1、回傳完整存檔
r = await reg(A, 'b1', 0, 401)
{ const s = await getSave(A)
  ok(r.ok && r.k === 'w_sword1' && r.e === 0 && r.done === false && r.rev === s.rev && r.data && r.pts === 1 && r.got.b1['0'] === 0, '登錄木劍：成功，1 點', r && { ok: r.ok, pts: r.pts, got: r.got, reason: r.reason })
  ok(s.rev === a0.rev + 1 && gearN(s.data) === g0 - 1 && !s.data.bag.some((o) => o && o.u === 401) && s.data.eq.weapon.u === 410 && s.data.wh[0].u === 420, '只少了指定的那一件；身上與倉庫的同種裝備沒動')
  ok(JSON.stringify(r.data) === JSON.stringify(s.data), '回傳的存檔就是雲端的存檔') }
r = await reg(A, 'b1', 0, 405); { const s = await getSave(A); ok(!r.ok && r.reason === 'have' && r.pts === 1 && s.data.bag.some((o) => o && o.u === 405), '同一格再登錄一次 → have，附最新進度，不消耗', r) }
r = await reg(A, 'b1', 2, 403); ok(r.ok && r.pts === 2, '新手綁定的裝備可以登錄（不是交易，只留在自己的帳號）', r)
r = await reg(A, 'b1', 3, 404); ok(r.ok && r.e === 3 && r.pts === 3, '強化超過需要等級的也能登錄（介面會先警告），記下當時的等級', r)
r = await reg(A, 'b5', 0, 405); ok(r.ok && r.e === 6 && r.pts === 3 + 1 * 2, '需要 +6 的格子交 +6：點數 ×2', r)
await db.query(`select public.gear_lock is not null`).catch(() => {})
{ const s = await getSave(A); const d = s.data; const i = d.bag.findIndex((o) => o && o.u === 402); delete d.bag[i].lk; await setSave(A, d) }
r = await reg(A, 'b1', 1, 402); ok(r.ok && r.done === true && r.pts === 6, '解鎖之後可以登錄；四格都滿 → 這一組完成', r)
{ const L = await all(`select ev, k, u, e, ref from public.asset_log where user_id = $1 and ev = 'codex' order by id`, [A]); ok(L.length === 5 && L[0].u === 401 && L[0].ref.sid === 'b1' && L[4].ref.i === 1, '資產履歷：每一件都有 codex 紀錄（藏品組與格子）', L.length)
  const S = await all(`select sid, i, k, u, e, q, need, src, env from public.codex_slots where user_id = $1 order by at, sid, i`, [A]); ok(S.length === 5 && S.every((x) => x.env === 'prod' && x.src === 'bag') && S.find((x) => x.sid === 'b5').need === 6, '登錄履歷：5 筆，記下識別碼、等級、條件', S.length)
  const E = await all(`select m, dim, v from public.econ_daily where m like 'codex%' order by m, dim`); ok(E.find((x) => x.m === 'codex_reg' && x.dim === 'q0' && +x.v === 5) && E.find((x) => x.m === 'codex_set' && +x.v === 1), '每日彙總：登錄件數與完成組數', E) }

// ── 4. 典藏階級：點數到了寄一次獎勵信，之後不再寄
{ // 補到 12 點：b2 六格（6 點）
  const ks = X.sets.b2.s.map(([k]) => k); const d = (await getSave(A)).data; let u = 600; ks.forEach((k, i) => { d.bag[20 + i] = { u: u + i, k } }); await setSave(A, d)
  let up = []; for (let i = 0; i < ks.length; i++) { r = await reg(A, 'b2', i, 600 + i); if (!r.ok) ok(false, 'b2 第 ' + i + ' 格', r); up = up.concat(r.up || []) }
  ok(r.pts === 12 && up.length === 1 && up[0] === 'r1' && r.marks.includes('r1'), '12 點：晉升第一階（只通知一次）', { pts: r.pts, up })
  const M = await all(`select title, items, kind, sender from public.mails where user_id = $1 order by id`, [A]); ok(M.length === 1 && M[0].kind === 'codex' && M[0].items[0].k === 'tfscroll' && M[0].items[0].n === 5, '獎勵信一封：招魂幡 ×5', M)
  const d2 = (await getSave(A)).data; d2.bag[30] = { u: 700, k: 'w_sword2' }; await setSave(A, d2)
  r = await reg(A, 'b3', 0, 700); const M2 = await all(`select id from public.mails where user_id = $1`, [A]); ok(r.ok && r.up.length === 0 && M2.length === 1, '再登錄：不會再寄第一階的信', r.up)
  const mid = (await one(`select mail from public.codex_marks where user_id = $1 and mk = 'r1'`, [A])).mail; ok(mid != null, '階級紀錄連到那一封信')
  const s = await getSave(A); r = await call(A, 'mail_claim', { p_ids: [mid], p_rev: s.rev }); const s2 = await getSave(A)
  ok(r.ok && s2.data.bag.some((o) => o && o.k === 'tfscroll' && o.n === 5), '獎勵信可以領取：招魂幡進背包', r && { ok: r.ok, reason: r.reason }) }

// ── 5. 站別分開；Beta 只用測試裝備、不碰存檔、不寄獎勵信
{ const sT0 = await getSave(T)
  r = await call(T, 'codex_kit', { p_vol: 'base' }, BETA); ok(r.ok && r.tg.length >= 30 && r.tg.length <= 60, 'Beta 測試補給：拿到這一冊需要的測試裝備', r && { ok: r.ok, n: r.tg && r.tg.length, reason: r.reason })
  r = await call(T, 'codex_kit', { p_vol: 'base' }, PROD); ok(!r.ok && r.reason === 'prod', '正式站不能領測試補給', r)
  r = await call(A, 'codex_kit', { p_vol: 'base' }, BETA); ok(!r.ok && r.reason === 'role', '一般玩家不能領測試補給', r)
  r = await call(T, 'codex_kit', { p_vol: 'nope' }, BETA); ok(!r.ok && r.reason === 'bad', '不存在的分冊', r)
  let st = await call(T, 'codex_state', {}, BETA); const tg = st.tg
  const want = (sid, i) => { const [k, e] = X.sets[sid].s[i]; return tg.find((o) => o.k === k && o.e === e) }
  let pts = 0, ups = []
  for (const sid of Object.keys(X.sets).filter((s) => X.sets[s].vol === 'base')) for (let i = 0; i < X.sets[sid].s.length; i++) {
      const cur = (await call(T, 'codex_state', {}, BETA)).tg, [k, e] = X.sets[sid].s[i], it = cur.find((o) => o.k === k && o.e === e)
      if (!it) { ok(false, `測試補給缺 ${sid}#${i} ${k}+${e}`); continue }
      r = await call(T, 'codex_reg', { p_sid: sid, p_i: i, p_u: it.u, p_rev: 0 }, BETA); if (!r.ok) { ok(false, `Beta 登錄 ${sid}#${i}`, r); continue } pts = r.pts; ups = ups.concat(r.up) }
  const exp = Object.values(X.sets).filter((s) => s.vol === 'base').reduce((a, s) => a + s.s.reduce((b, [k, e]) => b + X.qp[C.items[k].q] * (e >= 7 ? 3 : e >= 4 ? 2 : 1), 0), 0)
  ok(pts === exp, `Beta：整冊登錄完成，典藏點數 ${exp}`, pts)
  ok(ups.length === X.ranks.filter((x) => x.p <= exp).length, 'Beta：階級照樣晉升', ups)
  const sT1 = await getSave(T); ok(sT1.rev === sT0.rev && JSON.stringify(sT1.data) === JSON.stringify(sT0.data), 'Beta：存檔完全沒有變')
  ok((await all(`select id from public.mails where user_id = $1`, [T])).length === 0, 'Beta：不寄獎勵信')
  ok((await all(`select 1 from public.asset_log where user_id = $1 and ev = 'codex'`, [T])).length === 0, 'Beta：測試裝備不寫進正式的資產履歷')
  st = await call(T, 'codex_state', {}, BETA); const left = st.tg; ok(left.length === 2 && left.some((o) => o.e === 15) && left.some((o) => o.e === 0), 'Beta：剩下兩件驗收用的測試裝備（+15 與 +0）', left)
  await setOn('all', 'all'); r = await call(T, 'codex_state', {}, PROD); ok(r.on && r.pts === 0 && Object.keys(r.got).length === 0, '同一個帳號在正式站的進度是空的（站別分開）', r.pts)
  r = await call(T, 'codex_reg', { p_sid: 'b1', p_i: 0, p_u: left[0].u, p_rev: (await getSave(T)).rev }, PROD); ok(!r.ok && r.reason === 'noitem', '測試裝備不能拿到正式站登錄', r)
  r = await call(A, 'codex_state', {}, BETA); ok(r.on && r.pts === 0, '正式站的進度不會出現在 Beta', r.pts)
  await setOn('all', 'tester') }

// ── 6. 魂魄收藏不受影響（收藏能力仍由 tf_unlocks 推導，這次沒有搬資料）
{ await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'x_test', 'prod')`, [A]).catch(async () => { await db.query(`insert into public.tf_unlocks (user_id, form) values ($1, 'x_test')`, [A]) })
  const n0 = (await one(`select count(*)::int n from public.tf_unlocks where user_id = $1`, [A])).n
  const d = (await getSave(A)).data; d.bag[31] = { u: 800, k: 'w_staff2' }; await setSave(A, d); r = await reg(A, 'b3', 1, 800)
  ok(r.ok && (await one(`select count(*)::int n from public.tf_unlocks where user_id = $1`, [A])).n === n0, '登錄裝備不會動到魂魄收藏紀錄') }

// ── 7. GM 查詢與權限
r = await call(GM, 'gm_codex_user', { p_user: A }); ok(r.ok && r.pts.prod === 14 && r.slots.length === 13 && r.marks.length === 1 && r.marks[0].mail != null, 'GM：玩家的登錄履歷、點數與階級', r && { pts: r.pts, n: r.slots && r.slots.length })
r = await call(GM, 'gm_codex_stats', {}); ok(r.ok && r.env.prod.users === 1 && r.env.prod.slots === 13 && r.env.prod.q[0] === 13 && r.env.beta.users === 1 && r.env.prod.ranks.r1 === 1, 'GM：全站概況', r && r.env && r.env.prod)
r = await rpc(A, 'gm_codex_user', { p_user: A }, PROD); ok(r.status !== 200, '一般玩家不能呼叫 GM 查詢', r.status)
r = await rpc(A, 'gm_codex_stats', {}, PROD); ok(r.status !== 200, '一般玩家不能看全站概況', r.status)
for (const f of ['_cx_cfg', '_cx_view', '_cx_pts', '_cx_on', '_cx_tg']) { r = await rpc(A, f, {}, PROD); ok(r.status === 404, `內部函式 ${f} 不能直接呼叫`, r.status) }
{ const acl = await all(`select p.proname n from pg_proc p where p.pronamespace = 'public'::regnamespace and (p.proname like '\\_cx\\_%' or p.proname like 'codex\\_%' or p.proname like 'gm\\_codex%') and has_function_privilege('anon', p.oid, 'execute')`); ok(acl.length === 0, '匿名角色沒有任何典藏函式的執行權', acl)
  const t = await all(`select c.relname n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'codex\\_%' and c.relkind = 'r' and (not c.relrowsecurity or has_table_privilege('authenticated', c.oid, 'select'))`); ok(t.length === 0, '資料表開了 RLS，玩家不能直接讀寫', t) }

// ── 8. 營運閘門、封鎖、重置範圍
{ const sc = (await one(`select public._season_scope() s`)).s; ok(sc.wipe.includes('codex_slots') && sc.wipe.includes('codex_marks') && !sc.unknown.length, '重置範圍：典藏資料表列在會清除的清單，沒有未分類的表', sc.unknown)
  ok((await one(`select public._ops_feats() f`)).f.some((x) => x.k === 'codex'), '營運功能清單有「收藏圖鑑」，可以單獨暫停')
  await db.query(`update public.profiles set banned = true where id = $1`, [B]); await setSave(B, mkSave({ bag: bagOf([{ u: 1, k: 'w_sword1' }]) }))
  r = await reg(B, 'b1', 0, 1); ok(!r.ok && r.reason === 'banned', '被封鎖的帳號不能登錄', r); await db.query(`update public.profiles set banned = false where id = $1`, [B]) }

// ── 9. 全部登錄：點數總和與階級數（正式站路徑，直接給裝備）
{ const U = await user('full@x'); await call(U, 'account_bootstrap', {}); await call(U, 'save_put', { p_data: mkSave(), p_rev: 0 })
  let u = 1000, tot = 0, ups = [], g = 0
  for (const sid of Object.keys(X.sets)) { const S = X.sets[sid].s, d = (await getSave(U)).data; d.bag = bagOf(S.map(([k, e]) => (e ? { u: ++u, k, e } : { u: ++u, k }))); const u0 = u - S.length; await setSave(U, d)
      for (let i = 0; i < S.length; i++) { r = await reg(U, sid, i, u0 + 1 + i); if (!r.ok) { ok(false, `全部登錄 ${sid}#${i}`, r); continue } g++; ups = ups.concat(r.up) }
      if (!r.done) ok(false, sid + ' 應該完成') }
  const exp = Object.values(X.sets).reduce((a, s) => a + s.s.reduce((b, [k, e]) => b + X.qp[C.items[k].q] * (e >= 7 ? 3 : e >= 4 ? 2 : 1), 0), 0)
  ok(r.pts === exp && g === Object.values(X.sets).reduce((a, s) => a + s.s.length, 0), `全部登錄：${g} 格、${exp} 點`, r.pts)
  ok(ups.length === X.ranks.length && new Set(ups).size === ups.length, '八個階級各晉升一次', ups)
  const M = await all(`select items from public.mails where user_id = $1 and kind = 'codex'`, [U]); ok(M.length === X.ranks.length, '獎勵信一階一封', M.length)
  ok(gearN((await getSave(U)).data) === 0, '交出去的裝備全部消耗，沒有多也沒有少') }

console.log(fails ? `✗ ${fails}／${n} 項失敗` : `✓ ${n} 項全部通過`); process.exit(fails ? 1 : 0)
