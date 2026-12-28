// 招魂・魂魄・融合・收藏的伺服器測試（PGlite，正式的 schema.sql + loot.sql + loot-beta.sql）：node tools/test-tf.mjs
// 開關與站別（正式站 off、一般玩家沒有開放）、測試補給、招魂（單次／十次、餘額不足不扣、同識別碼重送回同結果、舊版本 stale、普通池不出紫紅、機率抽樣）、
// 融合（只扣魂魄庫、不吃已收服）、soul_op 查回結果、買招魂幡、魂魄入體出征、副本不產出魂魄、站別隔離（Beta／正式站的魂魄互不相通）、GM 營運發放、變身卡轉換守恆、擺攤與信件拒絕魂魄、GM 統計與開關。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, TF = C.tf
const { db, rpc, user } = await boot({ beta: true })
await db.query(`update public.game_config set v = v - 'fz' where k = 'tf'`) // 這支測單次融合的基本規則；v1.24.1 的新晉升率、保底與批量合成在 tools/test-gearsoul.mjs
await db.query(`update public.game_config set v = jsonb_set(v, '{pity}', '{"prod":"off","beta":"off"}') where k = 'tf'`) // 這支測的是原本的招魂／融合規則：保底與招魂卷軸關掉（關掉＝和以前完全一樣）；新規則在 tools/test-soulpity.mjs
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.121.1', PROD = 'prod.121.1'
const raw = (u, fn, a = {}, ch = BETA) => rpc(u, fn, a, ch)
const call = async (u, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = (u, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const cnt = (d, k) => (d.bag || []).reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const cards = (d) => (d.bag || []).reduce((a, o) => a + (o && C.items[o.k] && C.items[o.k].tc ? o.n || 1 : 0), 0)
const un = async (u, env = 'beta') => (await db.query(`select form from public.tf_unlocks where user_id = $1 and env = $2 order by form`, [u, env])).rows.map((x) => x.form)
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const as = (u, ch, sql, args = []) => db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true), set_config('request.headers', $2, true)`, [u, JSON.stringify({ 'x-ol-client': ch })]); return (await tx.query(sql, args)).rows })
const G = await mk('gm@x', 'gm'), T = await mk('tt@x', 'tester'), T2 = await mk('t2@x', 'tester'), P = await mk('pp@x', 'player')
const bank = async (u, env = 'beta') => Object.fromEntries((await db.query(`select form, n from public.soul_bank where user_id = $1 and env = $2 and n > 0`, [u, env])).rows.map((x) => [x.form, x.n]))
const QF = (q) => Object.keys(TF.forms).filter((f) => TF.forms[f].q === q)
let KN = 0; const key = () => 'key-' + String(++KN).padStart(8, '0')
const setBank = async (u, o, unl = []) => { await db.query(`delete from public.soul_bank where user_id = $1`, [u]); await db.query(`delete from public.tf_unlocks where user_id = $1`, [u]); for (const f in o) await db.query(`insert into public.soul_bank (user_id, form, n, env) values ($1, $2, $3, 'beta')`, [u, f, o[f]]); for (const f of unl) await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta')`, [u, f]) }
// Beta 測試錢包（soul_tdia：n 測試鑽石、g 測試金幣、sc 測試招魂幡）
const tw = async (u) => { const x = (await db.query(`select n::float8 as dia, g::float8 as gold, sc from public.soul_tdia where user_id = $1`, [u])).rows[0]; return x || { dia: 0, gold: 0, sc: 0 } }
const setTw = (u, o = {}) => db.query(`insert into public.soul_tdia as t (user_id, n, g, sc) values ($1, $2, $3, $4) on conflict (user_id) do update set n = $2, g = $3, sc = $4`, [u, o.dia || 0, o.gold || 0, o.sc || 0])
const WH = Object.keys(TF.forms).filter((f) => TF.forms[f].q === 0), RED = Object.keys(TF.forms).filter((f) => TF.forms[f].q === 4)

// ── 1. 開關與站別
let r = (await db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v
ok(r.on.prod === 'off' && r.on.beta === 'tester', '預設：正式站 off、Beta 只給測試玩家', r)
r = await call(T, 'tf_state'); ok(r.ok && r.on === true && r.un.length === 0 && JSON.stringify(r.bank) === '{}' && r.kit === true, 'Beta 測試玩家：開放、可領測試補給', r)
r = await call(T, 'tf_state', {}, PROD); ok(r.ok && r.on === false, '測試玩家在正式站：沒有開放', r)
r = await call(P, 'tf_state'); ok(r.ok && r.on === false, '一般玩家在 Beta：沒有開放', r)
r = await call(P, 'tf_state', {}, PROD); ok(r.ok && r.on === false, '一般玩家在正式站：沒有開放', r)
for (const [fn, a] of [['soul_summon', { p_kind: 'n', p_n: 1, p_rev: 1, p_key: 'k-00000001' }], ['soul_summon', { p_kind: 'h', p_n: 10, p_rev: 1, p_key: 'k-00000002' }], ['soul_fuse', { p_souls: { slime: 4 }, p_rev: 1, p_key: 'k-00000003' }], ['soul_op', { p_key: 'k-00000001' }], ['tf_buy', { p_n: 1, p_rev: 1 }], ['tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'slime', p_rev: 1, p_key: 'k-00000001' }]]) {
    r = await call(P, fn, a, PROD); ok(r.ok === false && r.reason === 'off', `正式站一般玩家呼叫 ${fn}：off`, r)
    r = await call(T, fn, a, PROD); ok(r.ok === false && r.reason === 'off', `正式站測試玩家呼叫 ${fn}：off`, r)
    r = await call(P, fn, a); ok(r.ok === false && r.reason === 'off', `Beta 一般玩家呼叫 ${fn}：off`, r)
}
ok((await db.query(`select count(*)::int c from public.soul_ops`)).rows[0].c === 0 && (await sv(P)).data.gold === 100, '功能關閉時沒有任何扣款或紀錄')
r = await call(P, 'tf_kit', { p_rev: 1 }); ok(!r.ok && r.reason === 'role', '一般玩家領測試補給：拒絕', r)
r = await call(T, 'tf_kit', { p_rev: (await sv(T)).rev }, PROD); ok(!r.ok && r.reason === 'prod', '正式站領測試補給：拒絕', r)
for (const fn of ['gm_tf_stats', 'gm_tf_user', 'gm_tf_set']) { r = await raw(T, fn, fn === 'gm_tf_user' ? { p_user: T } : fn === 'gm_tf_set' ? { p_site: 'prod', p_mode: 'all' } : {}); ok(r.status >= 400, `測試玩家呼叫 ${fn}：被拒`, r) }
for (const fn of ['_tf_drop', '_soul_env', '_tf_on', '_tf_log', '_tf_bc', '_tf_mob', '_soul_give', '_soul_bank', '_soul_un', '_soul_migrate', 'tf_use', 'tf_fuse']) { r = await raw(T, fn, {}); ok(r.status === 404, `內部／已移除的函式 ${fn} 不能從外面呼叫`, r.status) }

// ── 2. 測試補給、存檔守衛
let s = await sv(T)
r = await call(T, 'tf_kit', { p_rev: s.rev }); const kitN = r.ok ? r.un.length + Object.values(r.bank).reduce((a, b) => a + b, 0) : -1 // 補給的魂魄總數（流水紀錄每個一筆）
ok(r.ok && cards(r.data) === 0 && cnt(r.data, 'tfscroll') === 0 && !r.data.dia && r.data.gold === s.data.gold && JSON.stringify(r.data) === JSON.stringify(s.data) && r.tdia === 3000 && r.tw && r.tw.dia === 3000 && r.tw.gold === 200000 && r.tw.sc === 20
    && r.un.length === Object.keys(TF.forms).length && r.bank.slime === 4 && r.bank.goblin === 4 && r.bank.warrior === 3 && r.bank.gmage === 1 && !('gking' in r.bank) && !r.un.includes('gking') && !r.un.includes('warden') && !('lich' in r.bank) && r.rev === s.rev + 1, '測試補給：每種魂魄直接入庫（第一個收服、其餘進魂魄庫）＋Beta 測試錢包（3,000 測試鑽石、200,000 測試金幣、20 張測試招魂幡）；存檔內容完全不變、背包沒有招魂幡', r.reason || [r.un, r.bank, r.tw])
{ const w = await tw(T); ok(w.dia === 3000 && w.gold === 200000 && w.sc === 20 && cnt((await sv(T)).data, 'tfscroll') === 0, '測試補給寫在 soul_tdia（測試錢包），不在背包', w) }
{ const a = (await db.query(`select detail from public.audit_log where action = 'tf_kit' and actor = $1`, [T])).rows; ok(a.length === 1 && a[0].detail.tgold === 200000 && a[0].detail.tsc === 20 && a[0].detail.tdia === 3000, '測試補給稽核紀錄標明測試貨幣（tdia／tgold／tsc）', a) }
r = await call(T, 'tf_kit', { p_rev: (await sv(T)).rev }); ok(!r.ok && r.reason === 'cooldown', '測試補給冷卻中', r)
s = await sv(T)
const hack = JSON.parse(JSON.stringify(s.data)); if (!hack.bag) hack.bag = Array(C.bag).fill(null); hack.bag[40] = { u: 9001, k: 'tc_glord', n: 9 }; hack.bag[41] = { u: 9002, k: 'tfscroll', n: 99 }; hack.dia = 999999
r = await call(T, 'save_put', { p_data: hack, p_rev: s.rev }); s = await sv(T)
ok(cnt(s.data, 'tc_glord') === 0 && cnt(s.data, 'tfscroll') === 0 && !s.data.dia, '改存檔變不出魂魄、招魂幡與鑽石（save_put 守衛）', [cnt(s.data, 'tc_glord'), cnt(s.data, 'tfscroll'), s.data.dia])
{ const q = await db.query(`select public._asset_check() as x`).then((x) => JSON.stringify(x.rows.map((y) => y.x)), (e) => 'ERR ' + e.message)
  const fl = await db.query(`select to_jsonb(f) x from public.asset_flags f where f.user_id = $1`, [T]).then((x) => x.rows.map((y) => y.x), () => null)
  ok(!q.startsWith('ERR') && fl && !fl.some((x) => JSON.stringify(x).includes('dia_mismatch')), '測試鑽石不會被資產掃描標成鑽石異常', [q.slice(0, 200), fl && fl.length]) }
// Beta 測試錢包：只在 Beta 站、只給測試帳號；Beta 的招魂／融合／買招魂幡／出征只扣測試錢包，不夠就拒絕——存檔裡的真實金幣、鑽石、背包一律不動
r = await call(T, 'tf_state'); ok(r.tdia === 3000 && r.tw && r.tw.dia === 3000 && r.tw.gold === 200000 && r.tw.sc === 20, 'tf_state 回傳測試錢包餘額（tw）', [r.tdia, r.tw])
await setSave(T, mkSave({ gold: 0, dia: 120, uid: 300 })); s = await sv(T)
r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: s.rev, p_key: 'tdia-key-0001' })
ok(r.ok && r.cur === 'tdia' && r.tdia === 2900 && r.tw.dia === 2900 && r.data.dia === 120 && r.rev === s.rev + 1, '高級招魂用測試鑽石：存檔裡的鑽石不動', [r.reason, r.cur, r.tdia])
r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: s.rev, p_key: 'tdia-key-0001' }); ok(r.ok && r.dup && r.cur === 'tdia' && r.tdia === 2900 && r.tw.dia === 2900, '測試鑽石招魂重送：不再扣', [r.reason, r.tdia])
r = await call(T, 'soul_op', { p_key: 'tdia-key-0001' }); ok(r.ok && r.cur === 'tdia' && r.tdia === 2900 && r.tw.dia === 2900, 'soul_op 查回測試鑽石招魂（帶測試錢包）', r)
await setTw(T, { dia: 50, gold: 0, sc: 0 }); await setSave(T, mkSave({ gold: 1e9, dia: 1e9, uid: 300, bag: bagOf([{ u: 1, k: 'tfscroll', n: 50 }]) })); s = await sv(T)
r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: s.rev, p_key: 'tdia-key-0002' })
ok(!r.ok && r.reason === 'dia' && (await sv(T)).data.dia === 1e9 && (await sv(T)).rev === s.rev && (await tw(T)).dia === 50, '測試鑽石不夠：拒絕（不改扣存檔裡的鑽石，就算存檔很有錢）', r)
r = await call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'tdia-key-0003' })
ok(!r.ok && r.reason === 'gold' && (await sv(T)).data.gold === 1e9 && (await sv(T)).rev === s.rev, '測試金幣不夠：普通招魂拒絕（不扣存檔裡的金幣）', r)
await setBank(T, { slime: 4 }, ['slime']); r = await call(T, 'soul_fuse', { p_souls: { slime: 4 }, p_rev: s.rev, p_key: 'tdia-key-0004' })
ok(!r.ok && r.reason === 'gold' && (await sv(T)).data.gold === 1e9 && (await bank(T)).slime === 4, '測試金幣不夠：融合拒絕（不扣存檔裡的金幣、魂魄不動）', r)
r = await call(T, 'tf_buy', { p_n: 1, p_rev: s.rev }); ok(!r.ok && r.reason === 'gold' && (await sv(T)).data.gold === 1e9 && cnt((await sv(T)).data, 'tfscroll') === 50, '測試金幣不夠：買招魂幡拒絕（不扣存檔裡的金幣）', r)
r = await call(T, 'tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'slime', p_rev: s.rev, p_key: 'tdia-key-0005' })
ok(!r.ok && r.reason === 'noscroll' && cnt((await sv(T)).data, 'tfscroll') === 50 && !(await db.query(`select 1 from public.runs where user_id = $1`, [T])).rows.length, '測試招魂幡沒有：出征拒絕（背包裡的招魂幡不能用在 Beta）', r)
{ const x = await db.query(`select (select count(*) from public.soul_tdia where user_id = $1)::int as c, public._soul_tdia($1) as n`, [P]); ok(x.rows[0].c === 0 && +x.rows[0].n === 0, '一般玩家沒有測試鑽石', x.rows[0]) }
await setTw(T, {})

// ── 3. 招魂
await setBank(T, {})
await setSave(T, mkSave({ gold: 777, dia: 55, uid: 300 })); await setTw(T, { gold: 25000, dia: 1150 }); s = await sv(T)
const SAVE0 = JSON.stringify(s.data), same = async () => JSON.stringify((await sv(T)).data) === SAVE0
const S1 = (o, ch = BETA) => call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0001', ...o }, ch)
r = await S1({ p_kind: 'x' }); ok(!r.ok && r.reason === 'bad', '招魂：不存在的種類 → 拒絕', r)
r = await S1({ p_n: 10 }); ok(!r.ok && r.reason === 'bad', '普通招魂沒有十次：拒絕', r)
r = await S1({ p_n: 2 }); ok(!r.ok && r.reason === 'bad', '招魂次數只能 1 或 10', r)
r = await S1({ p_n: -1 }); ok(!r.ok && r.reason === 'bad', '負的次數：拒絕', r)
r = await S1({ p_key: 'x' }); ok(!r.ok && r.reason === 'bad', '識別碼太短：拒絕', r)
r = await S1({ p_rev: s.rev - 1 }); ok(!r.ok && r.reason === 'stale', '存檔版本過期：stale', r)
ok((await tw(T)).gold === 25000 && await same() && (await un(T)).length === 0, '被拒絕的請求都沒有扣款、沒有魂魄')
r = await S1()
const first = r
ok(r.ok && !r.dup && r.kind === 'n' && r.n === 1 && r.cur === 'tgold' && r.cost === 10000 && r.res.length === 1 && TF.forms[r.res[0].f] && TF.forms[r.res[0].f].q === r.res[0].q && r.res[0].q <= 2 && r.res[0].new === true
    && r.tw.gold === 15000 && r.data.gold === 777 && r.rev === s.rev + 1 && r.un.join() === r.res[0].f && JSON.stringify(r.bank) === '{}' && cards(r.data) === 0, '普通招魂（Beta）：扣 10,000 測試金幣、得到 1 個魂魄（第一次 = 永久收服）、不占背包；存檔金幣不動', r)
r = await S1(); ok(r.ok && r.dup === true && JSON.stringify(r.res) === JSON.stringify(first.res) && r.tw.gold === 15000 && r.rev === s.rev + 1 && (await tw(T)).gold === 15000, '同一個識別碼重送（舊版本）：回傳同一個結果，不再扣款、不再抽', r)
r = await S1({ p_rev: s.rev + 1 }); ok(r.ok && r.dup === true && JSON.stringify(r.res) === JSON.stringify(first.res) && (await tw(T)).gold === 15000 && (await un(T)).length === 1, '同一個識別碼用新版本再送：仍是同一個結果', r)
r = await S1({ p_kind: 'h' }); ok(!r.ok && r.reason === 'bad', '同一個識別碼換成高級招魂：拒絕', r)
r = await S1({ p_key: 'sum-key-0002' }); ok(!r.ok && r.reason === 'stale' && (await tw(T)).gold === 15000, '另一個分頁用舊版本、不同識別碼：stale，不扣款', r)
r = await call(T, 'soul_op', { p_key: 'sum-key-0001' }); ok(r.ok && r.dup && r.kind === 'n' && r.n === 1 && r.cur === 'tgold' && r.cost === 10000 && JSON.stringify(r.res) === JSON.stringify(first.res) && r.rev === s.rev + 1 && r.tw.gold === 15000 && r.data.gold === 777 && r.un.length === 1 && (await tw(T)).gold === 15000 && (await sv(T)).rev === s.rev + 1, 'soul_op：查回已完成的招魂（同結果、帶目前存檔與測試錢包），餘額與版本不變', r)
r = await call(T, 'soul_op', { p_key: 'sum-key-9999' }); ok(!r.ok && r.reason === 'none', 'soul_op：沒有執行過的識別碼 → none', r)
r = await call(T2, 'soul_op', { p_key: 'sum-key-0001' }); ok(!r.ok && r.reason === 'none', 'soul_op：查不到別人的紀錄', r)
s = await sv(T); r = await S1({ p_key: 'sum-key-0003' }); ok(r.ok && r.tw.gold === 5000 && r.data.gold === 777, '第二次普通招魂', r.reason)
s = await sv(T); r = await S1({ p_key: 'sum-key-0004' }); ok(!r.ok && r.reason === 'gold' && (await tw(T)).gold === 5000 && (await sv(T)).rev === s.rev, '測試金幣不夠：拒絕、不扣、版本不動', r)
r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: s.rev, p_key: 'sum-key-0005' })
const ten = r
ok(r.ok && r.cur === 'tdia' && r.cost === 1000 && r.res.length === 10 && r.res.every((x) => TF.forms[x.f].q === x.q) && r.tw.dia === 150 && r.tw.gold === 5000 && r.data.dia === 55 && r.data.gold === 777, '高級十次（Beta）：扣 1,000 測試鑽石、得到 10 個魂魄；存檔鑽石不動', r.reason || r.res)
{ const u2 = await un(T), bk = await bank(T); ok(u2.length + Object.values(bk).reduce((a, b) => a + b, 0) === 12, '收服數＋魂魄庫數 = 取得的 12 個（第一次收服、重複進庫）', [u2, bk])
  ok(ten.res.every((x, i) => !x.new || ten.res.findIndex((y) => y.f === x.f) === i), '十次結果裡同一種魂魄只有第一個可能標成新收服', ten.res) }
s = await sv(T); r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: s.rev, p_key: 'sum-key-0006' }); ok(!r.ok && r.reason === 'dia' && (await tw(T)).dia === 150, '測試鑽石不夠十次：拒絕、不扣', r)
r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0007' }); ok(r.ok && r.cost === 100 && r.tw.dia === 50 && r.res.length === 1, '高級單次：扣 100 測試鑽石', r.reason)
s = await sv(T); r = await call(T, 'soul_summon', { p_kind: 'h', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0008' }); ok(!r.ok && r.reason === 'dia' && (await tw(T)).dia === 50, '測試鑽石不夠單次：拒絕、不扣', r)
ok(await same(), 'Beta 招魂整段：存檔內容（真實金幣 777、鑽石 55、背包）完全沒變', (await sv(T)).data)
// 兩個請求同時送
await setTw(T, { gold: 50000 }); s = await sv(T)
{ const [a, b] = await Promise.all([call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0010' }), call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0010' })])
  ok(a.ok && b.ok && (a.dup ? 1 : 0) + (b.dup ? 1 : 0) === 1 && JSON.stringify(a.res) === JSON.stringify(b.res) && (await tw(T)).gold === 40000, '同時送兩次同一個請求：只扣一次、兩邊拿到同一個結果', [a.dup, b.dup]) }
{ s = await sv(T); const [a, b] = await Promise.all([call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0011' }), call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'sum-key-0012' })])
  ok((a.ok ? 1 : 0) + (b.ok ? 1 : 0) === 1 && [a, b].find((x) => !x.ok).reason === 'stale' && (await tw(T)).gold === 30000, '兩個分頁同時各招一次（同版本、不同識別碼）：只成立一次', [a.reason, b.reason]) }
// 機率抽樣
await setBank(T2, {}); await setSave(T2, mkSave({ gold: 5, dia: 6, uid: 300 })); await setTw(T2, { gold: 1e9, dia: 1e9 })
const qn = [0, 0, 0, 0, 0], fn = {}; let NN = 0
for (let i = 0; i < 1500; i++) { s = await sv(T2); r = await call(T2, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: key() }); if (!r.ok) { ok(false, '普通招魂抽樣失敗', r); break } NN++; qn[r.res[0].q]++; fn[r.res[0].f] = (fn[r.res[0].f] || 0) + 1 }
ok(NN === 1500 && qn[3] === 0 && qn[4] === 0 && Math.abs(qn[0] / NN - 0.85) < 0.04 && Math.abs(qn[1] / NN - 0.145) < 0.04 && qn[2] / NN < 0.02, `普通招魂 ${NN} 次：白 ${(qn[0] / NN * 100).toFixed(1)}%／綠 ${(qn[1] / NN * 100).toFixed(1)}%／藍 ${(qn[2] / NN * 100).toFixed(2)}%，沒有紫紅`, qn)
ok(QF(0).every((f) => Math.abs((fn[f] || 0) / qn[0] - 1 / QF(0).length) < 0.06) && !fn.dk, `同品質的魂魄機率均分（白色 ${QF(0).length} 種各約 1/${QF(0).length}），沒有死亡騎士`, fn)
ok((await tw(T2)).gold === 1e9 - 1500 * 10000 && (await sv(T2)).data.gold === 5, '抽樣期間測試金幣扣款總額正確（存檔金幣不動）')
const hq = [0, 0, 0, 0, 0]; let HN = 0
for (let i = 0; i < 400; i++) { s = await sv(T2); r = await call(T2, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: s.rev, p_key: key() }); if (!r.ok) { ok(false, '高級招魂抽樣失敗', r); break } for (const x of r.res) { HN++; hq[x.q]++; if (x.f === 'dk') hq[0] = -1e9 } }
ok(HN === 4000 && Math.abs(hq[0] / HN - 0.65) < 0.035 && Math.abs(hq[1] / HN - 0.29) < 0.035 && Math.abs(hq[2] / HN - 0.057) < 0.02 && hq[3] / HN < 0.012 && hq[4] / HN < 0.004, `高級招魂 ${HN} 個：白 ${(hq[0] / HN * 100).toFixed(1)}%／綠 ${(hq[1] / HN * 100).toFixed(1)}%／藍 ${(hq[2] / HN * 100).toFixed(1)}%／紫 ${hq[3]}／紅 ${hq[4]}`, hq)
ok((await tw(T2)).dia === 1e9 - 400 * 1000 && (await sv(T2)).data.dia === 6, '抽樣期間測試鑽石扣款總額正確（存檔鑽石不動）')
{ const u2 = await un(T2), bk = await bank(T2); ok(u2.length + Object.values(bk).reduce((a, b) => a + b, 0) === 1500 + 4000, '5,500 個魂魄全部在收服紀錄＋魂魄庫裡（總量守恆）', [u2.length, bk]) }
// 把紫紅機率調成必出：世界廣播
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,sum,h,p}', '[0,0,0,50,50]') where k = 'loot_beta'`)
s = await sv(T2); r = await call(T2, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: s.rev, p_key: 'sum-key-bc01' })
const bcn = (await db.query(`select data from public.world_bc where kind = 'tf' and ukey like 'ss:%sum-key-bc01:%'`)).rows
ok(r.ok && r.res.every((x) => x.q >= 3) && bcn.length === 10 && bcn.every((x) => x.data.src === 'sum' && x.data.q >= 3 && x.data.n === 't2' && C.items[x.data.k]) && r.bc > 0, '紫色以上的招魂：每個一則世界廣播（src = sum）', [r.reason, bcn.length])
r = await call(T2, 'soul_summon', { p_kind: 'h', p_n: 10, p_rev: s.rev, p_key: 'sum-key-bc01' }); ok(r.ok && r.dup && (await db.query(`select count(*)::int c from public.world_bc where kind = 'tf' and ukey like 'ss:%sum-key-bc01:%'`)).rows[0].c === 10, '重送不會重複廣播')
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,sum,h,p}', $1::jsonb) where k = 'loot_beta'`, [JSON.stringify(TF.sum.h.p)])
// 設定漏填 = 不能招魂
await db.query(`update public.game_config set v = v #- '{tf,sum,n,cost}' where k = 'loot_beta'`)
s = await sv(T2); r = await call(T2, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: key() }); ok(!r.ok && r.reason === 'bad' && (await sv(T2)).rev === s.rev, '設定沒有價格：拒絕（不會免費招魂）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,sum,n,cost}', '10000') where k = 'loot_beta'`)

// ── 4. 融合
await setBank(T, { slime: 5, rabbit: 5, goblin: 5, lich: 4, skel: 2 }, ['slime', 'rabbit', 'goblin', 'lich', 'skel', 'glord'])
await setSave(T, mkSave({ gold: 777, uid: 300 })); await setTw(T, { gold: 5000 }); s = await sv(T)
const F1 = (souls, o = {}) => call(T, 'soul_fuse', { p_souls: souls, p_rev: s.rev, p_key: 'fuse-key-0001', ...o })
r = await F1({ slime: 3 }); ok(!r.ok && r.reason === 'bad', '融合：數量不對 → 拒絕', r)
r = await F1({ slime: 2, goblin: 2 }); ok(!r.ok && r.reason === 'bad', '融合：不同品質 → 拒絕', r)
r = await F1({ slime: 2, stone: 2 }); ok(!r.ok && r.reason === 'bad', '融合：混入不是魂魄的東西 → 拒絕', r)
r = await F1({ tc_slime: 4 }); ok(!r.ok && r.reason === 'bad', '融合：舊的卡片鍵名 → 拒絕', r)
r = await F1({ slime: -4, rabbit: 8 }); ok(!r.ok && r.reason === 'bad', '融合：負數 → 拒絕', r)
r = await F1({ slime: 2, skel: 2, rabbit: 0 }); ok(!r.ok && r.reason === 'bad', '融合：0 個的項目 → 拒絕', r)
r = await F1({ lich: 4 }); ok(!r.ok && r.reason === 'top', '融合：紅色不能再融合', r)
r = await F1({ dk: 4 }); ok(!r.ok && r.reason === 'bad', '融合：死亡騎士不是魂魄', r)
r = await F1({ skel: 4 }); ok(!r.ok && r.reason === 'noitem' && (await bank(T)).skel === 2, '融合：魂魄庫不夠 → 拒絕，什麼都不扣', r)
r = await F1({ slime: 2, rabbit: 2 }, { p_rev: s.rev - 1 }); ok(!r.ok && r.reason === 'stale', '融合：存檔版本過期 → stale', r)
const un0 = (await un(T)).join()
r = await F1({ slime: 2, rabbit: 2 })
const fz1 = r; let bk = await bank(T)
ok(r.ok && !r.dup && TF.forms[r.got] && r.q === TF.forms[r.got].q && r.q === (r.up ? 1 : 0) && r.fee === TF.fuse.fee[0] && r.tw.gold === 5000 - TF.fuse.fee[0] && r.data.gold === 777 && r.rev === s.rev + 1 && (bk.slime || 0) === 3 + (r.got === 'slime' ? 1 : 0) && (bk.rabbit || 0) === 3 + (r.got === 'rabbit' ? 1 : 0)
    && r.new === !un0.split(',').includes(r.got) && cards(r.data) === 0, '融合（Beta）：扣 4 個（只扣魂魄庫）、手續費只扣測試金幣（存檔金幣不動）、得到 1 個（同品質或高一階），結果直接入庫', r)
ok((await db.query(`select cur from public.soul_ops where user_id = $1 and key = 'fuse-key-0001'`, [T])).rows[0].cur === 'tgold', '融合紀錄標成測試金幣（cur = tgold）')
ok(un0.split(',').every((f) => (r.un || []).includes(f)), '融合不會消耗已永久收服的魂魄', [un0, r.un])
r = await F1({ slime: 2, rabbit: 2 }); ok(r.ok && r.dup && r.got === fz1.got && r.up === fz1.up && !('use' in r) && (await tw(T)).gold === 5000 - TF.fuse.fee[0] && (await sv(T)).data.gold === 777 && JSON.stringify(await bank(T)) === JSON.stringify(bk), '同一個融合請求重送：回傳同一個結果，不再扣材料與金幣', r)
r = await F1({ slime: 2, rabbit: 2 }, { p_key: 'fuse-key-0002' }); ok(!r.ok && r.reason === 'stale' && JSON.stringify(await bank(T)) === JSON.stringify(bk), '另一個分頁用舊版本、不同識別碼：stale', r)
r = await call(T, 'soul_op', { p_key: 'fuse-key-0001' }); ok(r.ok && r.dup && r.kind === 'f' && r.got === fz1.got && r.q === fz1.q && r.up === fz1.up && r.new === fz1.new && r.fee === fz1.fee && !('use' in r) && r.data.gold === 777 && r.tw.gold === 5000 - TF.fuse.fee[0], 'soul_op：查回已完成的融合', r)
r = await call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: (await sv(T)).rev, p_key: 'fuse-key-0001' }); ok(!r.ok && r.reason === 'bad', '融合的識別碼拿去招魂：拒絕', r)
await setSave(T, mkSave({ gold: 1e9, uid: 300 })); await setTw(T, { gold: 50 }); await setBank(T, { goblin: 8 }, ['goblin']); s = await sv(T)
r = await F1({ goblin: 4 }, { p_key: 'fuse-key-0003' }); ok(!r.ok && r.reason === 'gold' && (await bank(T)).goblin === 8 && (await sv(T)).data.gold === 1e9, '融合：測試金幣不夠 → 拒絕（存檔有錢也不扣），魂魄不動', r)
await setSave(T, mkSave({ gold: 777, uid: 300 })); await setTw(T, { gold: 1e7 }); await setBank(T, {}, ['slime', 'rabbit', 'skel']); s = await sv(T)
r = await F1({ slime: 2, rabbit: 1, skel: 1 }, { p_key: 'fuse-key-0004' }); ok(!r.ok && r.reason === 'noitem' && (await un(T)).length === 3, '只有永久收服、魂魄庫沒有：不能融合，收服不會被吃掉', r)
await setBank(T, { slime: 4000 }, ['slime'])
let ups = 0, tot = 0; const res = {}; let nws = 0
for (let i = 0; i < 700; i++) { s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { slime: 4 }, p_rev: s.rev, p_key: key() }); if (!r.ok) { ok(false, '融合意外失敗', r); break } tot++; if (r.up) ups++; if (r.new) nws++; res[r.got] = (res[r.got] || 0) + 1 }
ok(tot === 700 && Math.abs(ups / tot - TF.fuse.up[0]) < 0.06, `白色融合 ${tot} 次：升階率 ${(ups / tot * 100).toFixed(1)}%（設定 ${TF.fuse.up[0] * 100}%）`, res)
ok(Object.keys(res).every((f) => TF.forms[f].q <= 1) && QF(0).every((f) => res[f]) && QF(1).every((f) => res[f]), '融合結果：同品質與高一階的魂魄都抽得到，不會出現別的東西', res)
bk = await bank(T); const u3 = await un(T)
ok(nws === u3.length - 1 && Object.values(bk).reduce((a, b) => a + b, 0) === 4000 - 700 * 4 + 700 - nws && (await tw(T)).gold === 1e7 - 700 * TF.fuse.fee[0] && (await sv(T)).data.gold === 777, '融合 700 次：材料、結果（新收服＋入庫）與手續費（測試金幣）的總帳正確，存檔金幣不動', [bk, u3, nws])
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,fuse,up}', '[1,1,1,1]') where k = 'loot_beta'`)
await setBank(T, { gmage: 4 }, ['gmage']); s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { gmage: 4 }, p_rev: s.rev, p_key: 'fuse-key-0005' })
ok(r.ok && r.up && r.q === 4 && QF(4).includes(r.got) && r.new === true && r.bc > 0 && (await db.query(`select data from public.world_bc where ukey like 'sf:%fuse-key-0005'`)).rows[0].data.src === 'fuse', '紫色升紅色：新收服、世界廣播（src = fuse）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,fuse,up}', $1::jsonb) where k = 'loot_beta'`, [JSON.stringify(TF.fuse.up)])
const lg = (await db.query(`select ev, count(*)::int c, sum(gold)::int g from public.tf_log where user_id = $1 group by 1`, [T])).rows
ok(lg.find((x) => x.ev === 'fuse').c === tot + 2 && lg.find((x) => x.ev === 'sum').c >= 14 && lg.find((x) => x.ev === 'kit').c === kitN, '流水紀錄：融合、招魂、補給各有紀錄', lg)
ok((await db.query(`select count(*)::int c from public.audit_log where action in ('soul_summon', 'soul_fuse') and actor = $1`, [T])).rows[0].c >= tot + 2 + 5, '招魂與融合都有稽核紀錄')

// ── 5. 買卷軸
await setSave(T, mkSave({ gold: 1e6, uid: 900, bag: bagOf([{ u: 1, k: 'tfscroll', n: 1 }]) })); await setTw(T, { gold: 10 * TF.price, sc: 1 }); s = await sv(T)
r = await call(T, 'tf_buy', { p_n: 0, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '買 0 張：拒絕', r)
r = await call(T, 'tf_buy', { p_n: 100, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '一次買超過上限：拒絕', r)
r = await call(T, 'tf_buy', { p_n: 11, p_rev: s.rev }); ok(!r.ok && r.reason === 'gold' && (await sv(T)).data.gold === 1e6, '測試金幣不夠：拒絕（存檔有錢也不扣）', r)
r = await call(T, 'tf_buy', { p_n: 3, p_rev: s.rev })
ok(r.ok && r.tw.gold === 7 * TF.price && r.tw.sc === 4 && cnt(r.data, 'tfscroll') === 1 && r.data.gold === 1e6 && r.rev === s.rev + 1 && JSON.stringify((await sv(T)).data) === JSON.stringify(s.data), '買 3 張招魂幡（Beta）：扣測試金幣、招魂幡進測試錢包；存檔金幣與背包不變', r)
r = await call(T, 'tf_buy', { p_n: 3, p_rev: s.rev }); ok(!r.ok && r.reason === 'stale', '重送：stale', r)
await db.query(`update public.soul_tdia set g = 1e6, sc = 998 where user_id = $1`, [T]); s = await sv(T)
r = await call(T, 'tf_buy', { p_n: 2, p_rev: s.rev }); ok(!r.ok && r.reason === 'full' && (await tw(T)).sc === 998, '測試招魂幡上限 999：超過就拒絕', r)
await setTw(T, { gold: 7 * TF.price, sc: 4 })

// ── 6. 帶變身出征
const runs = async (u) => (await db.query(`select id, tf, tfk, env from public.runs where user_id = $1 order by started_at`, [u])).rows
const go = async (u, o = {}, ch = BETA) => call(u, 'tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'slime', p_rev: (await sv(u)).rev, p_key: 'key-aaaa-0001', ...o }, ch)
await setSave(T, mkSave({ gold: 1000, uid: 900, bag: bagOf([{ u: 1, k: 'tfscroll', n: 2 }]) })); await setTw(T, { sc: 2 })
await setBank(T, {}, ['slime', 'lich'])
const bsc = async () => cnt((await sv(T)).data, 'tfscroll')
r = await go(T, { p_form: 'gmage' }); ok(!r.ok && r.reason === 'tflock' && (await runs(T)).length === 0, '還沒解鎖的變身：拒絕、沒有開場', r)
r = await go(T, { p_form: 'dk' }); ok(!r.ok && r.reason === 'bad', '死亡騎士不能用卷軸變身', r)
r = await go(T, { p_key: 'x' }); ok(!r.ok && r.reason === 'bad', '識別碼太短：拒絕', r)
r = await go(T, { p_rev: 1 }); ok(!r.ok && r.reason === 'stale' && (await tw(T)).sc === 2, '存檔版本過期：拒絕、不扣招魂幡', r)
r = await go(T, { p_dungeon: 'nowhere' }); ok(!r.ok && r.reason === 'dungeon' && (await tw(T)).sc === 2 && (await runs(T)).length === 0, '入場失敗（不存在的副本）：不扣招魂幡', r)
r = await go(T, { p_diff: 2 }); ok(!r.ok && r.reason === 'locked' && (await tw(T)).sc === 2, '入場失敗（還沒解鎖的難度）：不扣招魂幡', r)
await db.query(`insert into public.game_config (k, v) values ('ops', '{}'::jsonb) on conflict (k) do nothing`)
s = await sv(T); r = await go(T)
const run1 = r.run
ok(r.ok && r.tf === 'slime' && r.run && r.sk && r.tw && r.tw.sc === 1 && cnt(r.data, 'tfscroll') === 2 && r.data.gold === 1000 && r.rev === s.rev + 1 && !r.dup, '出征（Beta）：開場並扣 1 張測試招魂幡；背包裡的招魂幡不動', r)
let rr = await runs(T); ok(rr.length === 1 && rr[0].tf === 'slime' && rr[0].tfk === 'key-aaaa-0001' && rr[0].env === 'beta', '場次記下變身與站別', rr)
r = await go(T, { p_rev: s.rev }); ok(r.ok && r.dup && r.run === run1 && (await tw(T)).sc === 1 && r.rev === s.rev + 1 && (await runs(T)).length === 1, '同一個識別碼重送（斷線重連、連點）：回傳同一場，不再扣招魂幡、不多開場', r)
r = await go(T); ok(r.ok && r.dup && r.run === run1 && (await tw(T)).sc === 1, '再重送一次（新版本）：仍是同一場', r)
r = await go(T, { p_form: 'lich' }); ok(!r.ok && r.reason === 'bad', '同一個識別碼換別的變身：拒絕', r)
r = await go(T, { p_key: 'key-aaaa-0002' }); ok(r.ok && !r.dup && r.run !== run1 && r.tw.sc === 0 && cnt(r.data, 'tfscroll') === 2, '新的出征：再扣 1 張測試招魂幡', r)
r = await go(T, { p_key: 'key-aaaa-0003' }); ok(!r.ok && r.reason === 'noscroll' && (await runs(T)).length === 2 && await bsc() === 2, '測試招魂幡用完：拒絕、沒有開場（背包還有 2 張也不能用）', r)
ok((await sv(T)).data.gold === 1000 && await bsc() === 2, 'Beta 出征整段：存檔金幣與背包招魂幡完全沒變')
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok && (await runs(T)).find((x) => x.id === r.run).tf === null, '不帶變身的出征照舊（run_start 沒有改）', r)

// ── 7. 副本不產出魂魄（狩獵魂魄已完整移除）
ok(!TF.drop && !Object.keys(C.dg).some((d) => C.dg[d].tc), '設定：沒有 tf.drop，也沒有任何副本的魂魄掉落表')
r = (await db.query(`select (v -> 'tf') ? 'drop' as d, exists (select 1 from jsonb_each(v -> 'dg') e where e.value ? 'tc') as t from public.game_config where k = 'loot_beta'`)).rows[0]
ok(r.d === false && r.t === false, '伺服器的測試設定（loot_beta）：同樣沒有掉落相關項目', r)
await db.query(`update public.runs set settled_at = now() where user_id = $1 and settled_at is null`, [T])
const lg0 = (await db.query(`select count(*)::int c from public.tf_log where ev in ('drop', 'bank')`)).rows[0].c, bc0 = (await db.query(`select count(*)::int c from public.world_bc where kind = 'tf'`)).rows[0].c
await setSave(T, mkSave({ gold: 0, uid: 900 })); await setBank(T, {}, ['glord']); s = await sv(T)
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }); if (!r.ok) r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run3 = r.run
await db.query(`update public.runs set started_at = now() - interval '700 seconds' where id = $1`, [run3])
let tcN = 0, dropN = 0
for (const src of ['slime', 'warrior', 'slime', 'king', 'lord']) { r = await call(T, 'run_drop', { p_run: run3, p_src: src }); if (r.ok) { dropN++; if (!Array.isArray(r.tc) || r.tc.length) tcN++ } }
ok(dropN >= 3 && tcN === 0, `精英、王、終局王的 run_drop（${dropN} 次成功）：tc 一律是空陣列`, r)
r = (await db.query(`select loot from public.runs where id = $1`, [run3])).rows[0].loot
ok(!JSON.stringify(r).includes('tc_'), '場次的戰利品裡沒有魂魄', r)
// 更新當下還在進行的場次如果已經記了魂魄：結算時丟掉——不進背包、不寄信、不入庫、結算摘要裡也沒有
await db.query(`update public.runs set loot = loot || '[["tc_glord",1,0],["tc_slime",2,0]]'::jsonb where id = $1`, [run3])
const m7 = (await db.query(`select count(*)::int c from public.mails where user_id = $1`, [T])).rows[0].c
s = await sv(T); r = await call(T, 'run_settle', { p_run: run3, p_rev: s.rev, p_t: 380, p_gold: 100, p_kills: 300, p_won: true, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && !JSON.stringify(r.data).includes('tc_') && !JSON.stringify(r.sum).includes('tc_') && !('souls' in r.sum) && JSON.stringify(await bank(T)) === '{}' && (await un(T)).join() === 'glord'
    && !(await db.query(`select count(*)::int c from public.mails where user_id = $1 and items::text like '%tc\_%'`, [T])).rows[0].c, '殘留在場次裡的魂魄：結算時丟掉（不進背包、不寄信、不入庫、摘要沒有 souls）', r.reason || r.sum)
// 背包全滿也一樣：不會變成寄存信
await setSave(T, mkSave({ gold: 0, uid: 2000, bag: Array(C.bag).fill(0).map((_, i) => ({ u: 1000 + i, k: 'pot_r', n: 999 })) }))
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run4 = r.run
await db.query(`update public.runs set started_at = now() - interval '400 seconds', loot = '[["tc_glord",1,0],["tc_glord",1,0]]'::jsonb where id = $1`, [run4])
r = await call(T, 'run_settle', { p_run: run4, p_rev: (await sv(T)).rev, p_t: 380, p_gold: 0, p_kills: 300, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && !r.sum.mail && r.sum.items.length === 0 && JSON.stringify(await bank(T)) === '{}' && (await db.query(`select count(*)::int c from public.mails where user_id = $1`, [T])).rows[0].c === m7, '背包全滿＋殘留魂魄：不寄寄存信、不入庫', [r.reason, r.sum])
ok((await db.query(`select count(*)::int c from public.tf_log where ev in ('drop', 'bank')`)).rows[0].c === lg0 && (await db.query(`select count(*)::int c from public.world_bc where kind = 'tf'`)).rows[0].c === bc0, '沒有新的掉落／結算入庫流水，也沒有掉落廣播')
r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, PROD); const runP = r.run
await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [runP])
r = await call(P, 'run_drop', { p_run: runP, p_src: 'lord' }, PROD)
ok(r.ok && Array.isArray(r.tc) && r.tc.length === 0 && !r.board, '正式站一般玩家的 run_drop：照常運作、tc 是空陣列、沒有討伐寶箱盤面', r.reason)

// ── 7b. 站別隔離：Beta 取得的魂魄（與用它們融合、完成的收藏）在正式站不存在，反之亦然。暫時把正式站打開並給正式設定魂魄內容來驗證
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'tf'`)
await db.query(`update public.game_config set v = v || jsonb_build_object('tf', (select g.v -> 'tf' from public.game_config g where g.k = 'loot_beta'), 'items', (v -> 'items') || (select g.v -> 'items' from public.game_config g where g.k = 'loot_beta')) where k = 'loot'`)
await setSave(T, mkSave({ gold: 1e6, uid: 900, bag: bagOf([{ u: 1, k: 'tfscroll', n: 3 }]) })); await setBank(T, { slime: 8, rabbit: 4 }, ['slime', 'rabbit', 'skel', 'lich']); await setTw(T, { dia: 500, gold: 1e6, sc: 5 })
r = await call(T, 'tf_state'); ok(r.on && r.un.length === 4 && r.bank.slime === 8 && r.tw.sc === 5, 'Beta：看得到 Beta 的魂魄與測試錢包', r)
r = await call(T, 'tf_state', {}, PROD); ok(r.ok && r.on === true && r.un.length === 0 && JSON.stringify(r.bank) === '{}' && r.tdia === 0 && r.tw === null, '同一個帳號在正式站（已開放）：Beta 的收服、魂魄庫、測試錢包（tw = null）都不存在', r)
r = await go(T, { p_form: 'lich', p_key: 'key-iso-00001' }, PROD); ok(!r.ok && r.reason === 'tflock' && cnt((await sv(T)).data, 'tfscroll') === 3, '正式站出征不能讓 Beta 的魂魄入體（tflock、不扣招魂幡）', r)
s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { slime: 4 }, p_rev: s.rev, p_key: 'iso-fuse-0001' }, PROD)
ok(!r.ok && r.reason === 'noitem' && (await bank(T)).slime === 8 && (await sv(T)).rev === s.rev, '正式站融合不能用 Beta 的魂魄庫（noitem、不扣手續費）', r)
// 正式站自己取得的：只記在正式站
s = await sv(T); r = await call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'iso-sum-00001' }, PROD)
const pf = r.ok && r.res[0].f
ok(r.ok && r.res[0].new === true && r.un.length === 1 && r.un[0] === pf && JSON.stringify(r.bank) === '{}' && (await un(T, 'prod')).join() === pf && (await un(T)).length === 4, '正式站招魂：就算 Beta 已經收服同一個，正式站也算新收服；只記在正式站', r)
ok(r.ok && r.cur === 'gold' && r.data.gold === 1e6 - 10000 && r.tw === null && (await tw(T)).gold === 1e6, '正式站招魂照舊扣存檔金幣，不碰測試錢包（tw = null）', [r.cur, r.data && r.data.gold, r.tw])
r = await call(T, 'tf_state'); ok(r.un.length === 4 && r.bank.slime === 8 && r.bank.rabbit === 4, 'Beta 的資產不受正式站招魂影響', r)
r = await call(T, 'soul_op', { p_key: 'iso-sum-00001' }); ok(!r.ok && r.reason === 'none', 'soul_op：在 Beta 查不到正式站的招魂紀錄', r)
r = await call(T, 'soul_op', { p_key: 'iso-sum-00001' }, PROD); ok(r.ok && r.dup && r.res[0].f === pf && r.un.length === 1, 'soul_op：在正式站查得到，帶回的是正式站的收服清單', r)
s = await sv(T); r = await call(T, 'soul_summon', { p_kind: 'n', p_n: 1, p_rev: s.rev, p_key: 'iso-sum-00001' }); ok(!r.ok && r.reason === 'bad' && (await sv(T)).rev === s.rev, '同一個識別碼拿到另一站重送：拒絕、不扣款', r)
r = await go(T, { p_form: pf, p_key: 'key-iso-00002' }, PROD); ok(r.ok && r.tf === pf && cnt(r.data, 'tfscroll') === 2 && r.tw === null && (await tw(T)).sc === 5, '正式站出征：正式站收服的魂魄可以入體，扣背包裡的招魂幡；測試招魂幡不能用、也不動', r)
s = await sv(T); r = await call(T, 'tf_buy', { p_n: 1, p_rev: s.rev }, PROD)
ok(r.ok && r.data.gold === s.data.gold - TF.price && cnt(r.data, 'tfscroll') === 3 && !('tw' in r && r.tw) && (await tw(T)).gold === 1e6 && (await tw(T)).sc === 5, '正式站買招魂幡：扣存檔金幣、進背包；測試錢包不動', r)
s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { slime: 4 }, p_rev: s.rev, p_key: 'iso-fuse-0009' }, PROD); ok(!r.ok && r.reason === 'noitem' && (await sv(T)).data.gold === s.data.gold, '（正式站沒有魂魄庫可融合，金幣不動）', r)
await db.query(`update public.runs set settled_at = now() where user_id = $1 and settled_at is null`, [T])
// 反過來：正式站的魂魄在 Beta 不存在
await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, 'glord', 'prod') on conflict do nothing`, [T])
await db.query(`insert into public.soul_bank as b (user_id, form, n, env) values ($1, 'goblin', 4, 'prod') on conflict (user_id, form, env) do update set n = 4`, [T])
r = await call(T, 'tf_state'); ok(!r.un.includes('glord') && !r.bank.goblin, '正式站的收服與魂魄庫在 Beta 看不到', r)
r = await go(T, { p_form: 'glord', p_key: 'key-iso-00003' }); ok(!r.ok && r.reason === 'tflock', 'Beta 出征不能讓正式站的魂魄入體', r)
s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { goblin: 4 }, p_rev: s.rev, p_key: 'iso-fuse-0002' }); ok(!r.ok && r.reason === 'noitem' && (await bank(T, 'prod')).goblin === 4, 'Beta 融合不能用正式站的魂魄庫', r)
// Beta 融合出來的結果只在 Beta
s = await sv(T); r = await call(T, 'soul_fuse', { p_souls: { slime: 4 }, p_rev: s.rev, p_key: 'iso-fuse-0003' })
const pu = await un(T, 'prod'), pb = await bank(T, 'prod')
ok(r.ok && (await bank(T)).slime === 4 + (r.got === 'slime' ? 1 : 0) && pb.goblin === 4 && !pb.slime && pu.length === new Set([pf, 'glord']).size && (await db.query(`select env from public.tf_log where user_id = $1 and ev = 'fuse' order by id desc limit 1`, [T])).rows[0].env === 'beta', 'Beta 融合：只扣 Beta 的魂魄庫、結果只進 Beta；正式站資產不變', [r, pu, pb])
// 收藏（由收服紀錄算出）跟著站別走：Beta 收齊初心收藏家（slime＋rabbit＋skel），正式站的清單裡沒有
r = await call(T, 'tf_state', {}, PROD); ok(['slime', 'rabbit', 'skel'].filter((f) => r.un.includes(f)).length <= (['slime', 'rabbit', 'skel'].includes(pf) ? 1 : 0), '收藏不跨站：Beta 收齊的組合，正式站的收服清單裡沒有', r.un)
// 正式站融合：手續費照舊扣存檔金幣，測試錢包不動
{ s = await sv(T); const w0 = await tw(T); r = await call(T, 'soul_fuse', { p_souls: { goblin: 4 }, p_rev: s.rev, p_key: 'iso-fuse-0004' }, PROD)
  ok(r.ok && r.fee === TF.fuse.fee[TF.forms.goblin.q] && r.data.gold === s.data.gold - TF.fuse.fee[TF.forms.goblin.q] && r.tw === null && JSON.stringify(await tw(T)) === JSON.stringify(w0) && (await db.query(`select cur from public.soul_ops where user_id = $1 and key = 'iso-fuse-0004'`, [T])).rows[0].cur === 'gold', '正式站融合：扣存檔金幣（cur = gold），測試錢包不動', r) }
// 測試補給只發到 Beta
r = await call(T, 'tf_kit', { p_rev: (await sv(T)).rev }, PROD); ok(!r.ok, '測試補給不能在正式站領', r)

// ── 7c. GM 營運活動發放
r = await raw(P, 'gm_soul_give', { p_user: T, p_form: 'slime', p_n: 1, p_reason: '活動獎勵' }); ok(r.status >= 400, '一般玩家不能發放魂魄', r.status)
r = await raw(T, 'gm_soul_give', { p_user: T, p_form: 'slime', p_n: 1, p_reason: '活動獎勵' }); ok(r.status >= 400, '測試玩家不能發放魂魄', r.status)
for (const [a, why] of [[{ p_n: 0 }, '數量 0'], [{ p_n: 21 }, '數量 21'], [{ p_reason: '' }, '沒有原因'], [{ p_reason: ' ' }, '原因只有空白'], [{ p_form: 'dk' }, '死亡騎士'], [{ p_form: 'nope' }, '不存在的魂魄']]) {
    r = await call(G, 'gm_soul_give', { p_user: T, p_form: 'slime', p_n: 1, p_reason: '活動獎勵', ...a }); ok(!r.ok && r.reason === 'bad', `GM 發放：${why} → 拒絕`, r) }
r = await call(G, 'gm_soul_give', { p_user: '00000000-0000-0000-0000-000000000001', p_form: 'slime', p_n: 1, p_reason: '活動獎勵' }); ok(!r.ok && r.reason === 'nouser', 'GM 發放：沒有存檔的帳號 → 拒絕', r)
const gb0 = await bank(T), gp0 = await bank(T, 'prod'), gu0 = await un(T, 'prod'), sv0 = JSON.stringify(await sv(T))
r = await call(G, 'gm_soul_give', { p_user: T, p_form: 'gmage', p_n: 3, p_reason: '周年活動' })
ok(r.ok && r.new === true && r.n === 3 && r.env === 'beta' && (await un(T)).includes('gmage') && (await bank(T)).gmage === 2 && JSON.stringify(await bank(T, 'prod')) === JSON.stringify(gp0) && (await un(T, 'prod')).join() === gu0.join() && JSON.stringify(await sv(T)) === sv0,
    'GM 在 Beta 發放 3 個：第一個永久收服、2 個進魂魄庫；只記在 Beta、不動存檔', r)
r = await call(G, 'gm_soul_give', { p_user: T, p_form: 'gmage', p_n: 20, p_reason: '周年活動' }); ok(r.ok && r.new === false && (await bank(T)).gmage === 22, 'GM 再發 20 個（上限）：全部進魂魄庫', r)
r = await call(G, 'gm_soul_give', { p_user: T, p_form: 'knell', p_n: 2, p_reason: '正式站補發' }, PROD)
ok(r.ok && r.env === 'prod' && r.new === true && (await un(T, 'prod')).includes('knell') && (await bank(T, 'prod')).knell === 1 && !(await un(T)).includes('knell') && !(await bank(T)).knell, 'GM 在正式站發放：只記在正式站，Beta 看不到', r)
const ga = (await db.query(`select actor, target, detail from public.audit_log where action = 'gm_soul_give' order by id`)).rows
ok(ga.length === 3 && ga.every((x) => x.actor === G && x.target === T) && ga[0].detail.form === 'gmage' && ga[0].detail.n === 3 && ga[0].detail.reason === '周年活動' && ga[0].detail.env === 'beta' && ga[2].detail.env === 'prod', 'GM 發放有操作履歷（誰、給誰、魂魄、數量、站別、原因）；被拒絕的不寫', ga.map((x) => x.detail))
const gl = (await db.query(`select env, count(*)::int c, count(*) filter (where isnew)::int nw from public.tf_log where ev = 'gm' and user_id = $1 group by 1 order by 1`, [T])).rows
ok(gl.length === 2 && gl[0].env === 'beta' && gl[0].c === 23 && gl[0].nw === 1 && gl[1].env === 'prod' && gl[1].c === 2 && gl[1].nw === 1, '魂魄流水記下 GM 發放（ev = gm，依站別）', gl)
r = await call(G, 'gm_tf_user', { p_user: T })
ok(r.bank.beta.gmage === 22 && r.bank.prod.knell === 1 && !r.bank.prod.gmage && r.un.some((x) => x.form === 'knell' && x.env === 'prod') && r.un.some((x) => x.form === 'gmage' && x.env === 'beta'), 'GM 玩家追蹤：兩站的收服與魂魄庫分開標示', { bank: r.bank, un: r.un.map((x) => x.form + ':' + x.env) })
r = await call(G, 'gm_tf_stats', { p_days: 7 }); const gsB = r
r = await call(G, 'gm_tf_stats', { p_days: 7 }, PROD)
ok(gsB.env === 'beta' && r.env === 'prod' && gsB.held.tc_gmage >= 22 && !r.held.tc_gmage && r.held.tc_knell === 1 && r.own.knell === 1 && Object.values(r.own).reduce((x, y) => x + y, 0) <= 5 && Object.values(gsB.own).reduce((x, y) => x + y, 0) >= 13 && r.users === 1 && gsB.users === 2 && !r.top.some((x) => x.un > 5) && !('drop' in r.cfg) && !('drop' in gsB.cfg)
    && r.log.some((x) => x.ev === 'gm' && x.env === 'prod') && gsB.log.some((x) => x.ev === 'gm' && x.env === 'beta'), 'GM 統計：收藏、庫存、持有排行只算目前這一站；設定裡沒有掉落；流水有 GM 發放', { b: gsB.held, p: r.held, own: r.own })
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T, p_sender: 'GM', p_title: '魂魄', p_body: '', p_items: [{ k: 'tc_gking', n: 1 }] }); ok(r.status >= 400, '信件仍然不能附魂魄（發放只能走 gm_soul_give）', r.status)
// 還原：正式站關閉、正式設定拿掉魂魄；清掉這一段在正式站留下的資產，後面的測試照 Beta 的情境進行
await db.query(`delete from public.tf_unlocks where user_id = $1 and env = 'prod'`, [T]); await db.query(`delete from public.soul_bank where user_id = $1 and env = 'prod'`, [T])
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'tf'`)
await db.query(`update public.game_config set v = (v - 'tf') || jsonb_build_object('items', (select jsonb_object_agg(e.key, e.value) from jsonb_each(v -> 'items') e where e.key not like 'tc\_%' and e.key <> 'tfscroll')) where k = 'loot'`)
r = await call(T, 'tf_state', {}, PROD); ok(r.ok && r.on === false, '還原後：正式站關閉', r)

// ── 8. 魂魄不能擺攤、不能寄信；變身卡轉換
const SW = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 1 && !C.items[k].c)
await setSave(T, mkSave({ gold: 2000, uid: 900, bag: bagOf([{ u: 11, k: 'tc_glord', n: 3 }, { u: 12, k: SW }, { u: 13, k: 'tfscroll', n: 5 }]) }))
s = await sv(T)
const openA = (items, ch = BETA) => call(T, 'stall_open', { p_name: '魂魄小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: items, p_rev: s.rev, p_cur: 'dia' }, ch)
r = await openA([{ u: 13, price: 100 }]); ok(!r.ok && r.reason === 'cannot', '招魂幡不能上架', r)
r = await openA([{ u: 11, price: 900 }]); ok(!r.ok && r.reason === 'cannot' && cnt((await sv(T)).data, 'tc_glord') === 3, '魂魄（即使以舊道具的樣子留在背包）不能上架', r)
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T, p_sender: 'GM', p_title: '魂魄', p_body: '', p_items: [{ k: 'tc_slime', n: 1 }] }); ok(r.status >= 400 && /souls cannot be mailed/.test(JSON.stringify(r.body)) && (await db.query(`select count(*)::int c from public.mails where user_id = $1 and title = '魂魄'`, [T])).rows[0].c === 0, 'GM 信件不能附魂魄', r)
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T, p_sender: 'GM', p_title: '招魂幡', p_body: '', p_items: [{ k: 'tfscroll', n: 2 }] }); ok(r.status === 200, 'GM 信件仍然可以附招魂幡', r)
await db.query(`delete from public.mails where user_id = $1`, [T])
// 轉換：背包 3、倉庫 2、暫存箱 1、信件 2（另有強化石）、攤位 1 → 全部入庫，重跑不重複
await setBank(T, {}, ['glord'])
await setSave(T, mkSave({ gold: 2000, uid: 900, bag: bagOf([{ u: 11, k: 'tc_glord', n: 3 }, { u: 12, k: SW }, { u: 13, k: 'tfscroll', n: 5 }]), wh: [{ u: 14, k: 'tc_slime', n: 2 }, null, { u: 15, k: 'stone', n: 4 }], box: [{ u: 16, k: 'tc_lich', n: 1 }] }))
await db.query(`insert into public.mails (user_id, sender, title, body, items) values ($1, 'GM', '舊卡片', '', '[{"k":"tc_slime","n":2},{"k":"stone","n":3}]')`, [T])
const stl = (await db.query(`insert into public.stalls (env, user_id, owner, name, x, y, tint, rent, left_n, expires_at) values ('beta', $1, 'tt', '舊攤', 900, 900, 0, 0, 2, now() + interval '1 day') returning id`, [T])).rows[0].id
await db.query(`insert into public.stall_items (stall_id, env, seller, k, u, e, q, price) values ($1, 'beta', $2, 'tc_gking', null, 0, 3, 100), ($1, 'beta', $2, $3, 77, 0, 1, 120)`, [stl, T, SW])
const rev0 = (await sv(T)).rev, p0 = JSON.stringify((await sv(P)).data)
r = (await db.query(`select public._soul_migrate() as x`)).rows[0].x
s = await sv(T); bk = await bank(T)
ok(r.users === 1 && r.souls === 9 && !JSON.stringify(s.data).includes('tc_') && s.rev === rev0 + 1 && (await un(T)).join() === 'gking,glord,lich,slime' && bk.glord === 3 && bk.slime === 3 && !bk.lich && !bk.gking, '變身卡轉換：9 張 → 新收服 3 種＋魂魄庫 6 個（已收服的霸王 3 張全進庫），存檔裡不再有卡片', [r, bk])
ok(cnt(s.data, 'tfscroll') === 5 && s.data.bag.some((x) => x && x.k === SW) && s.data.wh.some((x) => x && x.k === 'stone' && x.n === 4) && s.data.wh.length === 3 && s.data.gold === 2000, '轉換不動其他道具、金幣與倉庫格子')
const ml = (await db.query(`select items from public.mails where user_id = $1 and title = '舊卡片'`, [T])).rows[0].items
const si = (await db.query(`select k, state from public.stall_items where stall_id = $1 order by id`, [stl])).rows, sl = (await db.query(`select left_n, closed_at from public.stalls where id = $1`, [stl])).rows[0]
ok(ml.length === 1 && ml[0].k === 'stone' && si[0].state === 'back' && si[1].state === 'on' && sl.left_n === 1 && sl.closed_at === null, '信件只拿掉魂魄附件；攤位上的魂魄下架、其他商品照常販售', [ml, si, sl])
r = (await db.query(`select public._soul_migrate() as x`)).rows[0].x
ok(r.users === 0 && r.souls === 0 && JSON.stringify(await bank(T)) === JSON.stringify(bk) && (await sv(T)).rev === rev0 + 1 && JSON.stringify((await sv(P)).data) === p0, '轉換重跑：沒有東西可轉、不重複入庫、其他帳號沒被動到', r)
const am = (await db.query(`select detail from public.audit_log where action = 'soul_migrate' and target = $1`, [T])).rows
ok(am.length === 1 && am[0].detail.from.bag === 3 && am[0].detail.from.wh === 2 && am[0].detail.from.box === 1 && am[0].detail.from.mail === 2 && am[0].detail.from.stall === 1 && am[0].detail.new.length === 3, '轉換有逐帳號的稽核紀錄（轉換前各處數量、新收服、入庫）', am[0] && am[0].detail)
await db.query(`update public.stalls set closed_at = now() where id = $1`, [stl])

// ── 9. GM 統計與開關
r = await call(G, 'gm_tf_stats', { p_days: 7 })
const sp = (k) => r.spend.filter((x) => x.kind === k && x.role === 'tester').reduce((a, x) => ({ ops: a.ops + x.ops, pulls: a.pulls + x.pulls, gold: a.gold + x.gold, dia: a.dia + x.dia, tdia: a.tdia + (x.tdia || 0), tgold: a.tgold + (x.tgold || 0) }), { ops: 0, pulls: 0, tdia: 0, tgold: 0, gold: 0, dia: 0 })
ok(r.on.prod === 'off' && r.pub === false && r.own.slime === 2 && r.users === 2 && r.log.some((x) => x.ev === 'fuse' && x.q === 0 && x.c === tot + 2) && r.log.some((x) => x.ev === 'buy' && x.gold === 3 * TF.price) && r.runs.find((x) => x.env === 'beta').tf === 2
    && r.held.tc_glord >= 3 && r.held.tfscroll === 5 && r.top.some((x) => x.name === 'tt') && r.fuse.length > 0 && r.forms.slime >= 2 && r.tier['0'] === 2 && r.tier['4'] >= 1, 'GM 統計：開關、流水、融合分布、收藏、魂魄庫存量、招魂幡存量、使用率、集中度', { users: r.users, forms: r.forms, fuse0: r.log.filter((x) => x.ev === 'fuse'), tot, buy: r.log.filter((x) => x.ev === 'buy'), runs: r.runs, top: r.top.map((x) => x.name), nf: r.fuse.length, tier: r.tier, glord: r.held.tc_glord, sc: r.held.tfscroll, on: r.on, pub: r.pub, slime: r.own.slime })
ok(r.spend.every((x) => 'tgold' in x) && sp('n').pulls === 1500 + 5 && sp('n').tgold === 1504 * 10000 && sp('n').gold === 10000 && sp('n').dia === 0 && sp('h').pulls === 4000 + 10 + 11 + 1 && sp('h').tdia === 400 * 1000 + 1000 + 1000 + 100 + 100 && sp('h').dia === 0 && sp('h').gold === 0 && sp('h').tgold === 0 && sp('f').ops === tot + 4
    && r.spend.filter((x) => x.env === 'beta').every((x) => x.gold === 0 && x.dia === 0)
    && r.sum.filter((x) => x.kind === 'n').reduce((a, x) => a + x.c, 0) === 1505 && r.sum.filter((x) => x.kind === 'h').reduce((a, x) => a + x.c, 0) === 4022 && !r.sum.some((x) => x.kind === 'n' && x.q >= 3) && r.sum.some((x) => x.nw > 0)
    && r.cfg.sum.n.cost === 10000 && r.cfg.sum.h.n10 === 1000, 'GM 統計：普通／高級招魂次數、各品質產出與新收服；Beta 只有測試金幣（tgold）與測試鑽石（tdia），真實金幣／鑽石只來自正式站', { n: sp('n'), h: sp('h'), f: sp('f'), sum: r.sum.length })
await db.query(`insert into public.tf_unlocks (user_id, form, env) select $1, f, 'beta' from unnest($2::text[]) f on conflict do nothing`, [T, ['rabbit', 'goblin', 'skel']])
r = await call(G, 'gm_tf_stats'); ok(r.setn.forest >= 1 && r.setn.novice >= 1, 'GM 統計：收藏組合完成人數（森林的住民、初心收藏家）', { sets: r.sets, setn: r.setn })
r = await call(G, 'gm_tf_user', { p_user: T }); ok(r.un.length === 7 && r.un.every((x) => x.env === 'beta') && r.bank.beta.glord === 3 && JSON.stringify(r.bank.prod) === '{}' && r.held.tfscroll === 5 && r.log.length > 10 && r.ops.length === 30 && r.ops[0].kind, 'GM：個別玩家的魂魄資產、流水與招魂／融合紀錄', { un: r.un.length, bank: r.bank, held: r.held })
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'x' }); ok(!r.ok && r.reason === 'bad', 'GM 開關：不合法的值拒絕', r)
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'all' }); ok(r.ok && r.on.prod === 'all' && r.on.beta === 'tester', 'GM 開關：切換正式站', r)
r = await call(P, 'tf_state', {}, PROD); ok(r.on === false, '正式設定（loot）裡還沒有魂魄：就算開關打開，正式站一般玩家仍然沒有這個功能', r)
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'off' }); ok(r.ok && r.on.prod === 'off', 'GM 開關：切回 off', r)
ok((await db.query(`select count(*)::int c from public.audit_log where action = 'gm_tf_set'`)).rows[0].c === 2, '開關操作有履歷')
const ec = (await db.query(`select m, dim, sum(v)::bigint v, public._econ_kind(m) kd from public.econ_daily where m like 'gold_out:tf%' or m like 'tf_%' or m like '%soul%' or m like 'tgold_out:%' group by 1, 2 order by 1, 2`)).rows.map((x) => ({ ...x, v: Number(x.v) }))
const es = (m) => ec.filter((x) => x.m === m).reduce((a, x) => a + x.v, 0)
ok(es('tgold_out:tfscroll') === 3 * TF.price && es('gold_out:tfscroll') === TF.price && es('gold_out:tf_fuse') === TF.fuse.fee[TF.forms.goblin.q] && ec.some((x) => x.m === 'gold_out:tf_fuse' && x.kd === 'sink') && es('tgold_out:tf_fuse') === (700 + 2) * TF.fuse.fee[0] + TF.fuse.fee[3] && es('tf_scroll_use') === 3
    && es('gold_out:soul_sum') === 10000 && ec.find((x) => x.m === 'gold_out:soul_sum').kd === 'sink' && es('tgold_out:soul_sum') === 1504 * 10000 && es('dia_out:soul_sum') === 0 && es('tdia_out:soul_sum') === 402200
    && ec.filter((x) => x.m.startsWith('tgold_out:') || x.m.startsWith('tdia_out:')).every((x) => x.kd !== 'sink' && x.kd !== 'faucet')
    && ec.filter((x) => x.m === 'soul_sum' && x.dim === 'h').reduce((a, x) => a + x.v, 0) === 4022 && ec.some((x) => x.m === 'soul_got' && /^q[0-4]$/.test(x.dim)), '每日經濟彙總：Beta 的測試金幣／測試鑽石另記 tgold_out／tdia_out（不算回收），真實金幣回收只來自正式站；次數與各品質產出；招魂幡與融合手續費', ec.map((x) => [x.m, x.dim, x.v]))

// ── 村莊魂魄展示：展示憑證（只有這一站已收服的魂魄）與核對（Beta 的憑證在正式站不成立；開關 off 一律不成立；改名、改魂魄、偽造都不成立）
{
    const st = await call(T, 'tf_state'), nm = (await db.query(`select name from public.profiles where id = $1`, [T])).rows[0].name, mine = st.un[0], notMine = Object.keys(TF.forms).find((f) => !st.un.includes(f))
    ok(st.vt && Object.keys(st.vt).length === st.un.length && st.un.every((f) => /^[0-9a-f]{16}$/.test(st.vt[f])), '展示憑證：每個已收服的魂魄一張（Beta）', st.vt)
    r = await call(P, 'soul_show_ok', { p_q: [[nm, mine, st.vt[mine]], [nm.toUpperCase(), mine, st.vt[mine]], ['別人', mine, st.vt[mine]], [nm, notMine || 'lich', st.vt[mine]], [nm, mine, '0123456789abcdef']] })
    ok(JSON.stringify(r) === '[true,true,false,false,false]', 'Beta 的玩家核對：本人的憑證成立；換名字、換魂魄、偽造都不成立', r)
    r = await call(P, 'soul_show_ok', { p_q: [[nm, mine, st.vt[mine]]] }, PROD); ok(JSON.stringify(r) === '[false]', '正式站核對 Beta 的憑證：不成立（正式站開關 off、站別不同）', r)
    const pv = (await call(P, 'tf_state', {}, PROD)); ok(pv.on === false && !pv.vt, '正式站一般玩家：沒有展示憑證', pv)
    r = await call(P, 'soul_show_ok', { p_q: Array(41).fill([nm, mine, st.vt[mine]]) }); ok(JSON.stringify(r) === '[]', '一次最多核對 40 筆', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"off"') where k = 'tf'`)
    r = await call(P, 'soul_show_ok', { p_q: [[nm, mine, st.vt[mine]]] }); ok(JSON.stringify(r) === '[false]', 'Beta 開關 off：一律不成立', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"') where k = 'tf'`)
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
