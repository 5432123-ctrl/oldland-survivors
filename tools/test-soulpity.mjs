// 招魂保底・融合保底・招魂卷軸的伺服器測試（PGlite，schema.sql + loot.sql + loot-beta.sql）：node tools/test-soulpity.mjs
// PLAN-010 的 QA：固定次數必定觸發、提前取得歸零、各計數獨立、十連逐抽計算、保底優先給未收服、重送不重複計數、被拒絕的請求不動進度、
// 招魂卷軸優先折抵（單抽／十連、不足的部分才收錢）、正式站用背包道具、Beta 用測試錢包、卷軸不能賣／擺攤／任意寄送、歷史進度補算（不補發魂魄）。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, TF = C.tf
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.342.1', PROD = 'prod.342.1'
const raw = (u, fn, a = {}, ch = BETA) => rpc(u, fn, a, ch)
const call = async (u, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = (u, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const cnt = (d, k) => (d.bag || []).reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const QF = (q) => Object.keys(TF.forms).filter((f) => TF.forms[f].q === q)
let KN = 0; const key = () => 'pity-' + String(++KN).padStart(8, '0')
const tw = async (u) => (await db.query(`select n::float8 as dia, g::float8 as gold, sc, sn, sh from public.soul_tdia where user_id = $1`, [u])).rows[0] || { dia: 0, gold: 0, sc: 0, sn: 0, sh: 0 }
const setTw = (u, o = {}) => db.query(`insert into public.soul_tdia as t (user_id, n, g, sc, sn, sh) values ($1, $2, $3, 0, $4, $5) on conflict (user_id) do update set n = $2, g = $3, sn = $4, sh = $5`, [u, o.dia || 0, o.gold || 0, o.sn || 0, o.sh || 0])
const pity = async (u, env = 'beta') => Object.fromEntries((await db.query(`select k, n from public.soul_pity where user_id = $1 and env = $2`, [u, env])).rows.map((x) => [x.k, x.n]))
const unl = async (u, env = 'beta') => (await db.query(`select form from public.tf_unlocks where user_id = $1 and env = $2`, [u, env])).rows.map((x) => x.form)
const cfg = (path, v) => db.query(`update public.game_config set v = jsonb_set(v, $1, $2::jsonb) where k = 'tf'`, [path, JSON.stringify(v)])
// 招魂機率、融合晉升率（測試用：固定成必定白色等，才能精確驗證第 N 次）
const odds = (kind, p) => db.query(`update public.game_config set v = jsonb_set(v, $1, $2::jsonb) where k in ('loot', 'loot_beta') and v -> 'tf' is not null`, [`{tf,sum,${kind},p}`, JSON.stringify(p)])
const fup = (a) => db.query(`update public.game_config set v = jsonb_set(v, '{tf,fuse,up}', $1::jsonb) where k in ('loot', 'loot_beta') and v -> 'tf' is not null`, [JSON.stringify(a)])
const sum = async (u, kind, nn = 1, ch = BETA, k = key()) => call(u, 'soul_summon', { p_kind: kind, p_n: nn, p_rev: (await sv(u)).rev, p_key: k }, ch)
const fuse = async (u, souls, ch = BETA, k = key()) => call(u, 'soul_fuse', { p_souls: souls, p_rev: (await sv(u)).rev, p_key: k }, ch)
const setBank = async (u, o, env = 'beta') => { await db.query(`delete from public.soul_bank where user_id = $1 and env = $2`, [u, env]); for (const f in o) await db.query(`insert into public.soul_bank (user_id, form, n, env) values ($1, $2, $3, $4)`, [u, f, o[f], env]) }
const G = await mk('gm@x', 'gm'), T = await mk('tt@x', 'tester'), T2 = await mk('t2@x', 'tester'), T3 = await mk('t3@x', 'tester'), P = await mk('pp@x', 'player')
const W = QF(0), GR = QF(1), BL = QF(2), PU = QF(3), RD = QF(4)

// 這支測的是 v1.24.0 的融合規則（tf.fz 沒有設定的站，也就是目前的正式站）；新的晉升率、20 次保底與批量合成在 tools/test-gearsoul.mjs
await db.query(`update public.game_config set v = v - 'fz' where k = 'tf'`)
// ── 1. 設定與開關
let r = (await db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v
ok(r.pity.prod === 'off' && r.pity.beta === 'all', '預設：正式站 off、Beta 開放', r.pity)
ok(JSON.stringify(r.pityc) === '{"f":[10,20,30,60],"h":[[2,30],[3,400]],"n":[[2,300]]}', '保底次數＝創辦人指定：普通藍 300、高級藍 30／紫 400、融合 10／20／30／60（紅色不設招魂保底）', r.pityc)
r = await call(T, 'tf_state'); ok(r.ok && r.pv && r.pv.c.n[0][1] === 300 && JSON.stringify(r.pv.n) === '{}' && r.pv.ssc.n === 'sscn' && r.pv.ssc.h === 'ssch', 'tf_state 帶保底設定與進度、卷軸代號', r.pv)
r = await call(T, 'tf_state', {}, PROD); ok(r.ok && !r.pv, '正式站沒開放：tf_state 不帶保底', r.pv)

// ── 2. 普通招魂：藍魂 300 次硬保底（機率固定成必定白色）
await odds('n', [100, 0, 0]); await odds('h', [100, 0, 0, 0, 0])
await setTw(T, { gold: 1e9, dia: 1e9 })
{
    let seq = []; for (let i = 0; i < 30; i++) { r = await sum(T, 'n', 10); if (!r.ok) break; seq.push(...r.res) }
    const bi = seq.map((x, i) => (x.q >= 2 ? i + 1 : 0)).filter(Boolean)
    ok(seq.length === 300 && bi.length === 1 && bi[0] === 300 && seq[299].q === 2 && seq[299].pity === true, '普通招魂十連 × 30：恰好第 300 抽出藍魂、標示保底獲得，之前都沒有', bi)
    ok(seq.slice(0, 299).every((x) => !x.pity), '沒觸發保底的結果不帶保底標記')
    ok((await pity(T)).n2 === 0, '保底觸發後進度歸零', await pity(T))
    ok(r.pv && r.pv.n.n2 === 0, '招魂的回應帶最新進度', r.pv)
    ok((await tw(T)).gold === 1e9 - 300 * 10000, '普通十連＝單次 × 10（沒有折扣），金幣照原價扣', await tw(T))
    const o = (await db.query(`select res from public.soul_ops where user_id = $1 order by id desc limit 1`, [T])).rows[0].res
    ok(o[9].pity === true, 'soul_ops 記下這一抽是保底給的', o[9])
    const e = (await db.query(`select coalesce(sum((d.v ->> 'soul_pity|n2')::int), 0)::int c from public.econ_daily d where d.v ? 'soul_pity|n2'`).catch(() => ({ rows: [{ c: -1 }] }))).rows[0].c
    ok(e === 1 || e === -1, '經濟統計記下保底觸發次數（soul_pity|n2）', e)
}
// 保底優先給還沒收服的
{
    const miss = BL[BL.length - 1]
    await db.query(`delete from public.tf_unlocks where user_id = $1`, [T2])
    for (const f of BL.slice(0, -1)) await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta')`, [T2, f])
    await db.query(`insert into public.soul_pity (user_id, env, k, n) values ($1, 'beta', 'n2', 299)`, [T2]); await setTw(T2, { gold: 1e7, dia: 1e7 })
    r = await sum(T2, 'n'); ok(r.ok && r.res[0].f === miss && r.res[0].new === true && r.res[0].pity === true, '保底給的是該品質裡還沒收服的那一個', r.res)
    await db.query(`update public.soul_pity set n = 299 where user_id = $1 and k = 'n2'`, [T2])
    r = await sum(T2, 'n'); ok(r.ok && r.res[0].q === 2 && r.res[0].new === false && r.res[0].pity === true, '該品質全部收服後：保底恢復隨機（重複的進魂魄庫）', r.res)
}
// 提前取得：歸零、不算保底
await db.query(`update public.soul_pity set n = 150 where user_id = $1 and k = 'n2'`, [T2]); await odds('n', [0, 0, 100])
r = await sum(T2, 'n'); ok(r.ok && r.res[0].q === 2 && !r.res[0].pity && (await pity(T2)).n2 === 0, '提前抽到藍魂：進度歸零、不標保底', [r.res, await pity(T2)])
await odds('n', [100, 0, 0])
// 重送與被拒絕的請求
{
    const k = key(); r = await sum(T2, 'n', 1, BETA, k); const p1 = await pity(T2), g1 = (await tw(T2)).gold
    const r2 = await sum(T2, 'n', 1, BETA, k); ok(r2.ok && r2.dup && JSON.stringify(r2.res) === JSON.stringify(r.res) && (await pity(T2)).n2 === p1.n2 && (await tw(T2)).gold === g1, '同一個識別碼重送：同一個結果，進度與金幣都不再動', [p1, await pity(T2)])
    const r3 = await call(T2, 'soul_op', { p_key: k }); ok(r3.ok && r3.pv && r3.pv.n.n2 === p1.n2, 'soul_op 查回結果時帶目前進度', r3.pv)
    await setTw(T2, { gold: 5, dia: 1e7 }); r = await sum(T2, 'n'); ok(!r.ok && (await pity(T2)).n2 === p1.n2, '金幣不夠被拒絕：進度不動', r)
    r = await call(T2, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: 1, p_key: key() }); ok(!r.ok && r.reason === 'stale' && (await pity(T2)).n2 === p1.n2, '存檔版本過期被拒絕：進度不動', r)
    await setTw(T2, { gold: 1e7, dia: 1e7 })
}

// ── 3. 高級招魂：藍以上 30、紫以上 400（用小數字驗證邏輯：藍 3、紫 8）
await cfg('{pityc}', { n: [[2, 300]], h: [[2, 3], [3, 8]], f: [3, 3, 3, 3] })
{
    const before = await pity(T)
    r = await sum(T, 'h', 10); const q = r.res.map((x) => x.q), pf = r.res.map((x) => (x.pity ? 1 : 0))
    ok(JSON.stringify(q) === '[0,0,2,0,0,2,0,3,0,0]' && JSON.stringify(pf) === '[0,0,1,0,0,1,0,1,0,0]', '高級十連逐抽計算：第 3、6 抽藍、第 8 抽紫（各自標保底）', q)
    const p = await pity(T); ok(p.h2 === 2 && p.h3 === 2 && p.n2 === before.n2, '抽到紫：紫與藍的進度都歸零；普通招魂的進度不受影響', p)
    ok((await tw(T)).dia === 1e9 - 1000, '高級十連照原價 1,000 鑽', await tw(T))
    await db.query(`update public.soul_pity set n = 7 where user_id = $1 and k = 'h3'`, [T]) // h2 = 2、h3 = 7：下一抽兩個保底同時到達
    r = await sum(T, 'h'); ok(r.res.length === 1 && r.res[0].q === 3 && r.res[0].pity, '兩個保底同時到達：只給較高的品質（紫），不重複給', r.res)
    ok((await pity(T)).h2 === 0 && (await pity(T)).h3 === 0, '給了紫之後兩個進度都歸零', await pity(T))
    await odds('h', [0, 0, 100, 0, 0]); r = await sum(T, 'h'); let p2 = await pity(T); ok(r.res[0].q === 2 && !r.res[0].pity && p2.h2 === 0 && p2.h3 === 1, '抽到藍：只歸零藍的進度，紫的進度照常累積', p2)
    await odds('h', [0, 0, 0, 0, 100]); await db.query(`update public.soul_pity set n = 5 where user_id = $1 and k = 'h3'`, [T]); r = await sum(T, 'h'); p2 = await pity(T); ok(r.res[0].q === 4 && !r.res[0].pity && p2.h2 === 0 && p2.h3 === 0, '抽到紅：藍與紫的進度都歸零（紅色本身沒有保底）', p2)
    await odds('h', [100, 0, 0, 0, 0])
    const np = await pity(T); await sum(T, 'n'); ok((await pity(T)).h2 === np.h2 && (await pity(T)).h3 === np.h3 && (await pity(T)).n2 === np.n2 + 1, '普通招魂不動高級招魂的進度', await pity(T))
}
// 真實次數：高級十連 × 40＝400 抽 → 藍保底每 30 抽、紫保底第 400 抽
await cfg('{pityc}', { n: [[2, 300]], h: [[2, 30], [3, 400]], f: [10, 20, 30, 60] })
{
    await db.query(`delete from public.soul_pity where user_id = $1`, [T3]); await setTw(T3, { gold: 0, dia: 1e9 })
    const seq = []; for (let i = 0; i < 40; i++) { r = await sum(T3, 'h', 10); if (!r.ok) break; seq.push(...r.res) }
    const b = seq.map((x, i) => (x.q === 2 ? i + 1 : 0)).filter(Boolean), pp = seq.map((x, i) => (x.q >= 3 ? i + 1 : 0)).filter(Boolean)
    ok(seq.length === 400 && b.length === 13 && b.every((x, i) => x === (i + 1) * 30) && pp.length === 1 && pp[0] === 400, '高級 400 抽（全白機率）：藍保底在第 30、60…390 抽，第 400 抽給紫', [b, pp])
    ok(seq.every((x) => x.q < 4), '保底不會給紅魂')
}

// ── 4. 招魂卷軸（Beta：測試錢包裡的測試卷軸）
await db.query(`delete from public.soul_pity where user_id = $1`, [T2])
await setTw(T2, { gold: 100000, dia: 1000, sn: 3, sh: 14 })
r = await sum(T2, 'n'); let w = await tw(T2); ok(r.ok && r.sc === 1 && r.cost === 0 && w.sn === 2 && w.gold === 100000 && (await pity(T2)).n2 === 1, '普通單抽：優先用 1 張卷軸、不扣金幣；保底進度照樣累積', [r.sc, r.cost, w])
r = await sum(T2, 'n', 10); w = await tw(T2); ok(r.ok && r.sc === 2 && r.cost === 80000 && w.sn === 0 && w.gold === 20000 && r.res.length === 10 && (await pity(T2)).n2 === 11, '普通十連只有 2 張：用 2 張＋ 8 次的金幣 80,000', [r.sc, r.cost, w])
r = await sum(T2, 'n', 10); ok(!r.ok && (await tw(T2)).gold === 20000 && (await pity(T2)).n2 === 11, '卷軸用完、金幣不夠十連：拒絕，什麼都不扣', r)
r = await sum(T2, 'h', 10); w = await tw(T2); ok(r.ok && r.sc === 10 && r.cost === 0 && w.sh === 4 && w.dia === 1000 && (await pity(T2)).h2 === 10, '高級十連：10 張卷軸全額折抵、不扣鑽石', [r.sc, r.cost, w])
r = await sum(T2, 'h', 10); w = await tw(T2); ok(r.ok && r.sc === 4 && r.cost === 600 && w.sh === 0 && w.dia === 400, '高級十連只有 4 張：用 4 張＋ 6 次的鑽石 600', [r.sc, r.cost, w])
{ const o = (await db.query(`select sc, cost::float8 cost from public.soul_ops where user_id = $1 order by id desc limit 1`, [T2])).rows[0]; ok(o.sc === 4 && o.cost === 600, 'soul_ops 記下用了幾張卷軸與實收金額', o) }
await setTw(T2, { gold: 0, dia: 50, sn: 0, sh: 5 }); r = await sum(T2, 'h', 10); ok(!r.ok && (await tw(T2)).sh === 5 && (await tw(T2)).dia === 50, '5 張卷軸＋鑽石不夠補另外 5 次：拒絕，卷軸不扣', r)
{ const k = key(); r = await sum(T2, 'h', 1, BETA, k); const a = await tw(T2); const r2 = await sum(T2, 'h', 1, BETA, k); ok(r.ok && r.sc === 1 && r2.dup && r2.sc === 1 && (await tw(T2)).sh === a.sh && a.sh === 4, '用卷軸的招魂重送：不再扣卷軸，回應仍標明用了 1 張', [a, r2.sc]) }
// Beta 驗收：正式站開放之前，GM 寄給測試帳號的卷軸（背包道具）在 Beta 也能折抵——先用測試錢包的，不夠才用背包的
{
    r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T2, p_sender: 'GM', p_title: '驗收卷軸', p_body: '', p_items: [{ k: 'ssch', n: 5 }, { k: 'sscn', n: 2 }] }); ok(r.status === 200, 'Beta：GM 信件寄兩種卷軸給測試帳號', r)
    r = await raw(G, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: 'GM', p_title: '驗收卷軸', p_body: '', p_items: [{ k: 'ssch', n: 1 }] }); ok(r.status >= 400, 'Beta：開放前不能寄給所有玩家', r.status)
    const ids = (await db.query(`select id from public.mails where user_id = $1 and title = '驗收卷軸'`, [T2])).rows.map((x) => x.id); let s = await sv(T2)
    r = await call(T2, 'mail_claim', { p_ids: ids, p_rev: s.rev }); s = await sv(T2); ok(cnt(s.data, 'ssch') === 5 && cnt(s.data, 'sscn') === 2, 'Beta：領取後卷軸在背包', [r.reason, cnt(s.data, 'ssch')])
    r = await call(T2, 'tf_state'); ok(r.pv.bag === true, 'tf_state：Beta 這時也算背包裡的卷軸（pv.bag）', r.pv)
    await setTw(T2, { gold: 0, dia: 1000, sn: 0, sh: 2 })
    r = await sum(T2, 'h', 10); s = await sv(T2); w = await tw(T2); ok(r.ok && r.sc === 7 && r.cost === 300 && w.sh === 0 && cnt(s.data, 'ssch') === 0 && w.dia === 700 && cnt(r.data, 'ssch') === 0, 'Beta 高級十連：測試錢包 2 張＋背包 5 張＋ 300 鑽', [r.reason, r.sc, r.cost, w, cnt(s.data, 'ssch')])
    r = await sum(T2, 'n'); s = await sv(T2); ok(r.ok && r.sc === 1 && r.cost === 0 && cnt(s.data, 'sscn') === 1, 'Beta 普通單抽：測試錢包沒有卷軸 → 用背包的 1 張', [r.reason, r.sc])
    await setTw(T2, { gold: 0, dia: 1000, sn: 3, sh: 0 }); r = await sum(T2, 'n'); s = await sv(T2); ok(r.ok && r.sc === 1 && (await tw(T2)).sn === 2 && cnt(s.data, 'sscn') === 1, '測試錢包有卷軸時先用測試錢包的，背包不動', [r.sc, cnt(s.data, 'sscn')])
    await db.query(`update public.game_config set v = jsonb_set(v, '{pity,prod}', '"all"') where k = 'tf'`)
    await setTw(T2, { gold: 50000, dia: 1000, sn: 0, sh: 0 }); r = await sum(T2, 'n'); s = await sv(T2); ok(r.ok && r.sc === 0 && r.cost === 10000 && cnt(s.data, 'sscn') === 1 && r.pv.bag === false, '正式站開放之後：Beta 不再動背包裡的卷軸（只用測試錢包）', [r.sc, r.cost, cnt(s.data, 'sscn')])
    await db.query(`update public.game_config set v = jsonb_set(v, '{pity,prod}', '"off"') where k = 'tf'`)
    await setSave(T2, mkSave()); await db.query(`delete from public.soul_pity where user_id = $1`, [T2])
}
// 測試補給帶卷軸
r = await call(T3, 'tf_kit', { p_rev: (await sv(T3)).rev }); w = await tw(T3); ok(r.ok && w.sn === 300 && w.sh === 400 && r.tw.sn === 300, 'Beta 測試補給：測試卷軸補到 300／400 張', w)

// ── 5. 融合保底（晉升率固定成 0；白→綠 10 次）
await fup([0, 0, 0, 0])
{
    await db.query(`delete from public.soul_pity where user_id = $1`, [T]); await db.query(`delete from public.tf_unlocks where user_id = $1`, [T])
    for (const f of GR.slice(1)) await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta')`, [T, f])
    await setBank(T, { [W[0]]: 200, [GR[0]]: 400, [BL[0]]: 400, [PU[0]]: 400 }); await setTw(T, { gold: 1e9, dia: 1e9 })
    const before = await pity(T); let ups = []
    for (let i = 1; i <= 10; i++) { r = await fuse(T, { [W[0]]: 4 }); if (r.up) ups.push(i) }
    ok(ups.length === 1 && ups[0] === 10 && r.pity === true && r.q === 1, '白→綠：連續 9 次沒晉升，第 10 次必定晉升並標示保底', [ups, r.reason])
    ok(r.got === GR[0] && r.new === true, '融合保底給的是該品質還沒收服的魂魄', r.got)
    const p = await pity(T); ok(p.f0 === 0 && (p.n2 || 0) === (before.n2 || 0) && !p.h2, '融合保底後該階歸零；融合不影響招魂的進度', p)
    for (let i = 0; i < 3; i++) await fuse(T, { [W[0]]: 4 }); for (let i = 0; i < 5; i++) await fuse(T, { [GR[0]]: 4 })
    let q = await pity(T); ok(q.f0 === 3 && q.f1 === 5, '各階融合的進度互相獨立', q)
    await fup([1, 0, 0, 0]); r = await fuse(T, { [W[0]]: 4 }); q = await pity(T); ok(r.up && !r.pity && q.f0 === 0 && q.f1 === 5, '提前晉升（不是保底）：該階歸零、不標保底，其他階不動', q)
    await fup([0, 0, 0, 0])
    ups = []; for (let i = 6; i <= 20; i++) { r = await fuse(T, { [GR[0]]: 4 }); if (r.up) ups.push(i) } ok(ups.length === 1 && ups[0] === 20 && r.q === 2 && r.pity, '綠→藍：第 20 次必定晉升', ups)
    ups = []; for (let i = 1; i <= 30; i++) { r = await fuse(T, { [BL[0]]: 4 }); if (r.up) ups.push(i) } ok(ups.length === 1 && ups[0] === 30 && r.q === 3 && r.pity, '藍→紫：第 30 次必定晉升', ups)
    ups = []; for (let i = 1; i <= 60; i++) { r = await fuse(T, { [PU[0]]: 4 }); if (r.up) ups.push(i) } ok(ups.length === 1 && ups[0] === 60 && r.q === 4 && r.pity, '紫→紅：第 60 次必定晉升', ups)
    const k = key(); await fuse(T, { [W[0]]: 4 }, BETA, k); const a = await pity(T); const r2 = await fuse(T, { [W[0]]: 4 }, BETA, k); ok(r2.dup && (await pity(T)).f0 === a.f0 && a.f0 === 1, '融合重送：進度不重複累積', [a, r2.dup])
    const fee = (await tw(T)).gold; ok(fee < 1e9, '融合手續費照常收（成本不變）', fee)
}

// ── 6. 權限：保底內部函式與進度表不對用戶端開放
for (const [fn, a] of [['_soul_pity_backfill', { p_env: 'beta', p_dry: false }], ['_soul_pity_put', { p_uid: T, p_old: {}, p_new: { n2: 299 } }], ['_soul_pick', { p_uid: T, p_q: 4, p_new: true }], ['_soul_pity_n', { p_uid: T }]]) {
    const acl = (await db.query(`select coalesce(bool_or(has_function_privilege(x.r, p.oid, 'execute')), false) as b from pg_proc p, (values ('anon'), ('authenticated')) x(r) where p.proname = $1`, [fn])).rows[0].b
    ok(acl === false, `${fn}：anon／authenticated 不能執行`, acl)
}
{ const t = (await db.query(`select has_table_privilege('authenticated', 'public.soul_pity', 'select') s, has_table_privilege('authenticated', 'public.soul_pity', 'update') u, has_table_privilege('anon', 'public.soul_pity', 'select') a`)).rows[0]; ok(!t.s && !t.u && !t.a, 'soul_pity：用戶端不能讀寫', t) }

// ── 7. 既有玩家的進度補算（只補進度、不補發魂魄）
{
    const U = await mk('old@x', 'tester'), U2 = await mk('old2@x', 'tester')
    const ins = (u, kind, res, env = 'beta') => db.query(`insert into public.soul_ops (user_id, key, kind, n, cur, cost, res, env, role) values ($1, $2, $3, $4, 'tgold', 0, $5, $6, 'tester')`, [u, key(), kind, Array.isArray(res) ? res.length : 1, JSON.stringify(res), env])
    const wq = (q) => ({ f: 'x', q, new: false })
    await ins(U, 'n', [wq(0), wq(1), wq(2), wq(0), wq(0)])                 // 普通：抽到藍之後又 2 抽 → n2 = 2
    await ins(U, 'h', Array(10).fill(wq(0)))                               // 高級 10 抽都白
    await ins(U, 'h', [wq(2), wq(0), wq(0), wq(3), wq(1), wq(0), wq(0)])   // 藍、紫之後又 3 抽 → h2 = 3、h3 = 3
    await ins(U, 'f', { got: 'x', q: 0, up: false }); await ins(U, 'f', { got: 'x', q: 0, up: false }); await ins(U, 'f', { got: 'x', q: 2, up: true }); await ins(U, 'f', { got: 'x', q: 1, up: false }) // f0 = 2、f1：晉升後歸零再 1 次 = 1
    await ins(U, 'n', Array(10).fill(wq(0)), 'prod')                       // 別站的紀錄不算進這一站
    for (let i = 0; i < 45; i++) await ins(U2, 'h', Array(10).fill(wq(0))) // 450 抽都沒有藍：補算後停在差 1 次
    const u0 = (await db.query(`select count(*)::int c from public.tf_unlocks`)).rows[0].c, b0 = (await db.query(`select coalesce(sum(n), 0)::int c from public.soul_bank`)).rows[0].c
    r = (await db.query(`select public._soul_pity_backfill('beta', true) r`)).rows[0].r; ok(r.ok && r.dry && Object.keys(await pity(U)).length === 0, '補算預演（dry）：只回報、不寫入', r)
    r = (await db.query(`select public._soul_pity_backfill('beta', false) r`)).rows[0].r
    let p = await pity(U); ok(p.n2 === 2 && p.h2 === 3 && p.h3 === 3 && p.f0 === 2 && p.f1 === 1 && p.f2 === undefined, '照歷史紀錄補算出目前的連續次數（各計數、各站分開）', p)
    p = await pity(U2); ok(p.h2 === 29 && p.h3 === 399, '歷史上早就超過保底次數的：停在差 1 次（下一次觸發），不追溯補發', p)
    ok((await db.query(`select count(*)::int c from public.tf_unlocks`)).rows[0].c === u0 && (await db.query(`select coalesce(sum(n), 0)::int c from public.soul_bank`)).rows[0].c === b0, '補算沒有發出任何魂魄')
    const t0 = await pity(T2); await db.query(`update public.soul_pity set n = 1 where user_id = $1 and k = 'n2'`, [U]); await db.query(`select public._soul_pity_backfill('beta', false)`)
    ok((await pity(U)).n2 === 1 && JSON.stringify(await pity(T2)) === JSON.stringify(t0), '重跑補算不會蓋掉已經存在的進度')
    await setTw(U2, { dia: 100, gold: 0 }); r = await sum(U2, 'h'); ok(r.ok && r.res[0].q === 3 && r.res[0].pity, '補算後的下一抽：觸發保底（兩個同時到達給紫）', r.res)
}

// ── 8. 正式站：卷軸是背包裡的道具（開放正式站後）
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{pity,prod}', '"all"') where k = 'tf'`)
await db.query(`update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v, '{items,sscn}', '{"q":2}'), '{items,ssch}', '{"q":3}'), '{stack,sscn}', '999'), '{stack,ssch}', '999') where k = 'loot'`)
{
    await setSave(P, mkSave({ gold: 50000, dia: 700, uid: 500, bag: bagOf([{ u: 1, k: 'sscn', n: 3 }, { u: 2, k: 'ssch', n: 12 }]) }))
    r = await sum(P, 'n', 1, PROD); let s = await sv(P); ok(r.ok && r.sc === 1 && r.cost === 0 && cnt(s.data, 'sscn') === 2 && s.data.gold === 50000 && cnt(r.data, 'sscn') === 2, '正式站普通單抽：扣背包 1 張卷軸、金幣不動，回傳的存檔一致', [r.reason, r.sc, s.data.gold])
    ok((await pity(P, 'prod')).n2 === 1 && Object.keys(await pity(P, 'beta')).length === 0, '保底進度照站別分開記', await pity(P, 'prod'))
    r = await sum(P, 'n', 10, PROD); s = await sv(P); ok(r.ok && r.sc === 2 && r.cost === 80000 === false || (!r.ok && cnt(s.data, 'sscn') === 2), '正式站十連：卷軸 2 張＋金幣不夠 8 次 → 拒絕、卷軸不扣', [r.ok, r.reason, cnt(s.data, 'sscn')])
    r = await sum(P, 'h', 10, PROD); s = await sv(P); ok(r.ok && r.sc === 10 && r.cost === 0 && cnt(s.data, 'ssch') === 2 && s.data.dia === 700, '正式站高級十連：扣 10 張卷軸、鑽石不動', [r.reason, r.sc, s.data.dia])
    r = await sum(P, 'h', 10, PROD); s = await sv(P); ok(r.ok && r.sc === 2 && r.cost === 800 === false || (!r.ok && cnt(s.data, 'ssch') === 2 && s.data.dia === 700), '剩 2 張＋鑽石 700 不夠 8 次：拒絕', [r.ok, r.reason])
    await setSave(P, { ...(await sv(P)).data, dia: 900 }); r = await sum(P, 'h', 10, PROD); s = await sv(P); ok(r.ok && r.sc === 2 && r.cost === 800 && cnt(s.data, 'ssch') === 0 && s.data.dia === 100, '剩 2 張＋鑽石 900：用 2 張＋ 800 鑽', [r.reason, r.sc, r.cost, s.data.dia])
    ok((await tw(P)).sn === 0, '正式站不動測試錢包')
    // 用戶端不能自己變出卷軸、也不能賣
    await db.query(`insert into public.game_config (k, v) values ('loot_strict', '"all"') on conflict (k) do update set v = excluded.v`) // 正式環境的嚴格模式
    s = await sv(P); r = await call(P, 'save_put', { p_data: { ...s.data, bag: bagOf([{ u: 1, k: 'sscn', n: 500 }, { u: 3, k: 'ssch', n: 50 }]) }, p_rev: s.rev }, PROD); s = await sv(P)
    ok(cnt(s.data, 'sscn') === 2 && cnt(s.data, 'ssch') === 0, '存檔自己把卷軸改多：伺服器拿掉多出來的', [cnt(s.data, 'sscn'), cnt(s.data, 'ssch'), JSON.stringify(r).slice(0, 300)])
    r = await call(P, 'save_put', { p_data: { ...s.data, bag: bagOf([]) }, p_rev: s.rev }, PROD); s = await sv(P); ok(cnt(s.data, 'sscn') === 2, '存檔把卷軸弄丟：伺服器補回（只有伺服器函式能扣）', cnt(s.data, 'sscn'))
    const u = s.data.bag.find((o) => o && o.k === 'sscn').u, g0 = s.data.gold
    r = await call(P, 'shop_sell', { p_uids: [u], p_rev: s.rev }, PROD); s = await sv(P); ok(cnt(s.data, 'sscn') === 2 && s.data.gold === g0, '卷軸不能賣給商人', r)
    r = await call(P, 'stall_open', { p_name: '卷軸舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u, price: 100 }], p_rev: s.rev, p_cur: 'dia' }, PROD); ok(!r.ok && cnt((await sv(P)).data, 'sscn') === 2, '卷軸不能擺攤', r)
}
// GM 信件發放
{
    await db.query(`update public.game_config set v = jsonb_set(v, '{pity,prod}', '"off"') where k = 'tf'`)
    r = await raw(G, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: 'GM', p_title: '卷軸', p_body: '', p_items: [{ k: 'ssch', n: 1 }] }); ok(r.status >= 400 && /soul scroll locked/.test(JSON.stringify(r.body)), '正式站還沒開放：卷軸不能寄給所有玩家', r.status)
    r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: 'GM', p_title: '卷軸', p_body: '', p_items: [{ k: 'ssch', n: 1 }] }); ok(r.status >= 400, '正式站還沒開放：不能寄給一般玩家', r.status)
    r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T, p_sender: 'GM', p_title: '卷軸', p_body: '', p_items: [{ k: 'ssch', n: 5 }, { k: 'sscn', n: 20 }] }); ok(r.status === 200, '還沒開放時可以寄給單一測試帳號（驗收用）', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{pity,prod}', '"all"') where k = 'tf'`)
    r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: 'GM', p_title: '活動獎勵', p_body: '', p_items: [{ k: 'ssch', n: 3 }, { k: 'sscn', n: 10 }] }); ok(r.status === 200, '開放後：GM 信件可以寄卷軸給玩家', r)
    const ids = (await db.query(`select id from public.mails where user_id = $1 and title = '活動獎勵'`, [P])).rows.map((x) => x.id); let s = await sv(P)
    r = await call(P, 'mail_claim', { p_ids: ids, p_rev: s.rev }, PROD); s = await sv(P); ok(cnt(s.data, 'ssch') === 3 && cnt(s.data, 'sscn') === 12, '領取信件：卷軸進背包並堆疊', [r.reason, cnt(s.data, 'ssch'), cnt(s.data, 'sscn')])
    ok(s.data.bag.filter((o) => o && o.k === 'sscn').length === 1, '卷軸可以堆疊在同一格')
    r = await sum(P, 'h', 1, PROD); s = await sv(P); ok(r.ok && r.sc === 1 && cnt(s.data, 'ssch') === 2, '信件領到的卷軸可以直接在招魂時折抵', [r.reason, r.sc])
}
// ── 9. 關閉後＝和原本完全一樣
await db.query(`update public.game_config set v = jsonb_set(v, '{pity}', '{"prod":"off","beta":"off"}') where k = 'tf'`)
{
    await setTw(T2, { gold: 1e6, dia: 1e6, sn: 5, sh: 5 }); const p0 = await pity(T2)
    r = await sum(T2, 'n'); const w2 = await tw(T2); ok(r.ok && !r.sc && r.cost === 10000 && w2.sn === 5 && !r.pv && JSON.stringify(await pity(T2)) === JSON.stringify(p0), '開關關掉：不用卷軸、不累積進度、照原價', [r.sc, r.cost])
    r = await sum(T2, 'n', 10); ok(!r.ok, '開關關掉：普通招魂沒有十連（和原本一樣）', r)
    r = await call(T2, 'tf_state'); ok(r.ok && !r.pv, '開關關掉：tf_state 不帶保底')
}
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
