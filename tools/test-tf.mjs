// 變身卡・合成・收藏的伺服器測試（PGlite，正式的 schema.sql + loot.sql + loot-beta.sql）：node tools/test-tf.mjs
// 開關與站別（正式站 off、一般玩家沒有開放）、卡片不能由存檔憑空變多、使用解鎖（不重複消耗）、合成（原子、機率、不吃解鎖）、買卷軸、
// 帶變身出征（開場失敗不扣卷軸、同一個識別碼重送不重複扣、不多開場）、掉落只在開放的站別與帳號、不影響原本的裝備掉落、結算入帳、擺攤交易卡片、GM 統計與開關。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, TF = C.tf
const { db, rpc, user } = await boot({ beta: true })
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
const un = async (u) => (await db.query(`select form from public.tf_unlocks where user_id = $1 order by form`, [u])).rows.map((x) => x.form)
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const as = (u, ch, sql, args = []) => db.transaction(async (tx) => { await tx.query(`select set_config('request.jwt.sub', $1, true), set_config('request.headers', $2, true)`, [u, JSON.stringify({ 'x-ol-client': ch })]); return (await tx.query(sql, args)).rows })
const G = await mk('gm@x', 'gm'), T = await mk('tt@x', 'tester'), T2 = await mk('t2@x', 'tester'), P = await mk('pp@x', 'player')
const WH = Object.keys(TF.forms).filter((f) => TF.forms[f].q === 0), RED = Object.keys(TF.forms).filter((f) => TF.forms[f].q === 4)

// ── 1. 開關與站別
let r = (await db.query(`select v from public.game_config where k = 'tf'`)).rows[0].v
ok(r.on.prod === 'off' && r.on.beta === 'tester', '預設：正式站 off、Beta 只給測試玩家', r)
r = await call(T, 'tf_state'); ok(r.ok && r.on === true && r.un.length === 0 && r.kit === true, 'Beta 測試玩家：開放、可領測試補給', r)
r = await call(T, 'tf_state', {}, PROD); ok(r.ok && r.on === false, '測試玩家在正式站：沒有開放', r)
r = await call(P, 'tf_state'); ok(r.ok && r.on === false, '一般玩家在 Beta：沒有開放', r)
r = await call(P, 'tf_state', {}, PROD); ok(r.ok && r.on === false, '一般玩家在正式站：沒有開放', r)
for (const [fn, a] of [['tf_use', { p_k: 'tc_slime', p_rev: 1 }], ['tf_fuse', { p_cards: { tc_slime: 4 }, p_rev: 1 }], ['tf_buy', { p_n: 1, p_rev: 1 }], ['tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'slime', p_rev: 1, p_key: 'k-00000001' }]]) {
    r = await call(P, fn, a, PROD); ok(r.ok === false && r.reason === 'off', `正式站一般玩家呼叫 ${fn}：off`, r)
    r = await call(T, fn, a, PROD); ok(r.ok === false && r.reason === 'off', `正式站測試玩家呼叫 ${fn}：off`, r)
}
r = await call(P, 'tf_kit', { p_rev: 1 }); ok(!r.ok && r.reason === 'role', '一般玩家領測試補給：拒絕', r)
r = await call(T, 'tf_kit', { p_rev: (await sv(T)).rev }, PROD); ok(!r.ok && r.reason === 'prod', '正式站領測試補給：拒絕', r)
for (const fn of ['gm_tf_stats', 'gm_tf_user', 'gm_tf_set']) { r = await raw(T, fn, fn === 'gm_tf_user' ? { p_user: T } : fn === 'gm_tf_set' ? { p_site: 'prod', p_mode: 'all' } : {}); ok(r.status >= 400, `測試玩家呼叫 ${fn}：被拒`, r) }
for (const fn of ['_tf_drop', '_tf_on', '_tf_log', '_tf_bc', '_tf_mob']) { r = await raw(T, fn, {}); ok(r.status === 404, `內部函式 ${fn} 不能從外面呼叫`, r.status) }

// ── 2. 測試補給、存檔守衛
let s = await sv(T)
r = await call(T, 'tf_kit', { p_rev: s.rev })
ok(r.ok && cnt(r.data, 'tc_slime') === 5 && cnt(r.data, 'tc_lich') === 1 && cnt(r.data, 'tfscroll') === 20 && r.rev === s.rev + 1, '測試補給：每種卡片＋20 張卷軸', r.reason)
r = await call(T, 'tf_kit', { p_rev: (await sv(T)).rev }); ok(!r.ok && r.reason === 'cooldown', '測試補給冷卻中', r)
s = await sv(T)
const hack = JSON.parse(JSON.stringify(s.data)); hack.bag.find((o) => o && o.k === 'tc_lich').n = 50; hack.bag[40] = { u: 9001, k: 'tc_glord', n: 9 }; hack.bag.find((o) => o && o.k === 'tfscroll').n = 99
r = await call(T, 'save_put', { p_data: hack, p_rev: s.rev }); s = await sv(T)
ok(cnt(s.data, 'tc_lich') === 1 && cnt(s.data, 'tc_glord') === 1 && cnt(s.data, 'tfscroll') === 20, '改存檔變不出卡片與卷軸（save_put 守衛）', [cnt(s.data, 'tc_lich'), cnt(s.data, 'tc_glord'), cnt(s.data, 'tfscroll')])
const drop = JSON.parse(JSON.stringify(s.data)); drop.bag = drop.bag.map((o) => (o && C.items[o.k] && C.items[o.k].tc ? null : o))
await db.query(`delete from public.game_config where k = 'loot_beta_x'`)
r = await call(T, 'save_put', { p_data: drop, p_rev: s.rev }, PROD); s = await sv(T)
ok(cards(s.data) + (s.data.box || []).reduce((a, o) => a + (o && C.items[o.k].tc ? o.n || 1 : 0), 0) === 5 * 6 + 4 * 3 + 2 * 2 + 2, '舊版／正式站用戶端把不認得的卡片丟掉再存檔：伺服器保留（_keep_new）', cards(s.data))
await setSave(T, mkSave({ gold: 5000, uid: 300, bag: bagOf([{ u: 201, k: 'tc_slime', n: 5 }, { u: 202, k: 'tc_rabbit', n: 5 }, { u: 203, k: 'tc_goblin', n: 5 }, { u: 204, k: 'tc_lich', n: 4 }, { u: 205, k: 'tfscroll', n: 3 }, { u: 206, k: 'tc_skel', n: 2 }]) }))

// ── 3. 使用卡片
s = await sv(T)
r = await call(T, 'tf_use', { p_k: 'tc_slime', p_rev: s.rev - 1 }); ok(!r.ok && r.reason === 'stale', '使用卡片：存檔版本過期 → stale', r)
r = await call(T, 'tf_use', { p_k: 'stone', p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '使用不是卡片的道具：拒絕', r)
r = await call(T, 'tf_use', { p_k: 'tc_dk', p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '死亡騎士沒有卡片：拒絕', r)
r = await call(T, 'tf_use', { p_k: 'tc_gking', p_rev: s.rev }); ok(!r.ok && r.reason === 'noitem', '背包沒有這張卡：拒絕', r)
r = await call(T, 'tf_use', { p_k: 'tc_slime', p_rev: s.rev })
ok(r.ok && r.form === 'slime' && cnt(r.data, 'tc_slime') === 4 && r.un.join() === 'slime' && r.rev === s.rev + 1, '使用卡片：扣 1 張、永久解鎖', r)
r = await call(T, 'tf_use', { p_k: 'tc_slime', p_rev: s.rev }); ok(!r.ok && r.reason === 'stale', '同一個請求重送（舊版本）：stale，不再扣', r)
r = await call(T, 'tf_use', { p_k: 'tc_slime', p_rev: s.rev + 1 }); s = await sv(T)
ok(!r.ok && r.reason === 'have' && cnt(s.data, 'tc_slime') === 4, '已經解鎖的變身再用一次：不消耗卡片', r)
r = await call(T, 'tf_use', { p_k: 'tc_lich', p_rev: s.rev }); ok(r.ok && (await un(T)).join() === 'lich,slime', '解鎖紅色變身', r.reason)

// ── 4. 合成
s = await sv(T)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 3 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '合成：張數不對 → 拒絕', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 2, tc_goblin: 2 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '合成：不同品質 → 拒絕', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 2, stone: 2 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '合成：混入不是卡片的道具 → 拒絕', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: -4, tc_rabbit: 8 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '合成：負數張數 → 拒絕', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_lich: 3, tc_glord: 1 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'top', '合成：紅卡不能再合成', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 2, tc_skel: 2, tc_rabbit: 0 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '合成：0 張的項目 → 拒絕', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_skel: 4 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'noitem' && cnt((await sv(T)).data, 'tc_skel') === 2, '合成：卡片不夠 → 拒絕，什麼都不扣', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 2, tc_rabbit: 2 }, p_rev: s.rev })
let d = r.data
ok(r.ok && cards(d) === cards(s.data) - 4 + 1 && d.gold === 5000 - TF.fuse.fee[0] && C.items[r.got].tc && C.items[r.got].q === (r.up ? 1 : 0) && r.rev === s.rev + 1, '合成：扣 4 張、扣手續費、得到 1 張（同品質或高一階）', r)
r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 2, tc_rabbit: 2 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'stale' && cards((await sv(T)).data) === cards(d), '同一個合成請求重送／另一個分頁用舊版本：stale，不重複扣也不重複得', r)
ok((await un(T)).join() === 'lich,slime', '合成不會消耗已解鎖的變身')
await setSave(T, mkSave({ gold: 50, bag: bagOf([{ u: 1, k: 'tc_goblin', n: 8 }]) })); s = await sv(T)
r = await call(T, 'tf_fuse', { p_cards: { tc_goblin: 4 }, p_rev: s.rev }); ok(!r.ok && r.reason === 'gold' && cnt((await sv(T)).data, 'tc_goblin') === 8, '合成：金幣不夠 → 拒絕，卡片不動', r)
// 背包全滿、材料只是一疊裡的一部分、結果是另一種卡：放不下 → 整筆不成立
const full = Array(C.bag).fill(0).map((_, i) => ({ u: 500 + i, k: 'pot_r', n: 999 })); full[0] = { u: 1, k: 'tc_lich', n: 1 }; full[1] = { u: 2, k: 'tc_slime', n: 99 }; full[2] = { u: 3, k: 'tc_rabbit', n: 1 }; full[3] = { u: 4, k: 'tc_skel', n: 1 }; full[4] = { u: 5, k: 'tc_goblin', n: 1 }; full[5] = { u: 6, k: 'tc_archer', n: 1 }
await setSave(T, mkSave({ gold: 1e6, uid: 900, bag: full }))
let ups = 0, tot = 0, fulls = 0, res = {}
for (let i = 0; i < 260; i++) {
    s = await sv(T)
    if (cnt(s.data, 'tc_slime') < 8) { d = s.data; d.bag[1] = { u: 2, k: 'tc_slime', n: 99 }; for (let j = 2; j < 6; j++) d.bag[j].n = 1; await setSave(T, d); s = await sv(T) }
    r = await call(T, 'tf_fuse', { p_cards: { tc_slime: 4 }, p_rev: s.rev })
    if (!r.ok) { if (r.reason === 'full') fulls++; else { ok(false, '合成意外失敗', r); break } continue }
    tot++; if (r.up) ups++; res[r.got] = (res[r.got] || 0) + 1
}
const rate = ups / tot
ok(tot > 150 && Math.abs(rate - TF.fuse.up[0]) < 0.12, `白卡合成 ${tot} 次：升級率 ${(rate * 100).toFixed(1)}%（設定 ${TF.fuse.up[0] * 100}%）`, res)
ok(Object.keys(res).every((k) => C.items[k].tc && C.items[k].q <= 1) && Object.keys(res).filter((k) => C.items[k].q === 0).length === 3 && Object.keys(res).filter((k) => C.items[k].q === 1).length === 2, '合成結果：同品質與高一階的卡都抽得到（食屍鬼因背包全滿放不下而不成立），不會出現別的道具', res)
ok(fulls > 5 && fulls < 120, `背包全滿、結果是背包裡沒有的卡（食屍鬼）：整筆不成立，共 ${fulls} 次，材料與金幣都沒扣`)
await setSave(T, mkSave({ gold: 1e6, uid: 900, bag: Array(C.bag).fill(0).map((_, i) => (i === 0 ? { u: 1, k: 'tc_ghoul', n: 4 } : { u: 500 + i, k: 'pot_r', n: 999 })) })); s = await sv(T)
r = await call(T, 'tf_fuse', { p_cards: { tc_ghoul: 4 }, p_rev: s.rev })
ok(r.ok && cards(r.data) === 1, '材料整疊用完空出一格：結果放進那一格', r)
const lg = (await db.query(`select ev, count(*)::int c, sum(gold)::int g from public.tf_log where user_id = $1 group by 1`, [T])).rows
ok(lg.find((x) => x.ev === 'fuse').c === tot + 2 && lg.find((x) => x.ev === 'fuse').g === (tot + 1) * TF.fuse.fee[0] + TF.fuse.fee[1] && lg.find((x) => x.ev === 'use').c === 2 && lg.find((x) => x.ev === 'kit').c === 1, '流水紀錄：合成、使用、補給各有紀錄', lg)

// ── 5. 買卷軸
await setSave(T, mkSave({ gold: 1000, uid: 900, bag: bagOf([{ u: 1, k: 'tfscroll', n: 1 }]) })); s = await sv(T)
r = await call(T, 'tf_buy', { p_n: 0, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '買 0 張：拒絕', r)
r = await call(T, 'tf_buy', { p_n: 100, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', '一次買超過上限：拒絕', r)
r = await call(T, 'tf_buy', { p_n: 11, p_rev: s.rev }); ok(!r.ok && r.reason === 'gold', '金幣不夠：拒絕', r)
r = await call(T, 'tf_buy', { p_n: 3, p_rev: s.rev }); ok(r.ok && cnt(r.data, 'tfscroll') === 4 && r.data.gold === 1000 - 3 * TF.price, '買 3 張卷軸：扣金幣', r)
r = await call(T, 'tf_buy', { p_n: 3, p_rev: s.rev }); ok(!r.ok && r.reason === 'stale', '重送：stale', r)

// ── 6. 帶變身出征
const runs = async (u) => (await db.query(`select id, tf, tfk, env from public.runs where user_id = $1 order by started_at`, [u])).rows
const go = async (u, o = {}, ch = BETA) => call(u, 'tf_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight', p_form: 'slime', p_rev: (await sv(u)).rev, p_key: 'key-aaaa-0001', ...o }, ch)
await setSave(T, mkSave({ gold: 1000, uid: 900, bag: bagOf([{ u: 1, k: 'tfscroll', n: 2 }]) }))
r = await go(T, { p_form: 'gking' }); ok(!r.ok && r.reason === 'tflock' && (await runs(T)).length === 0, '還沒解鎖的變身：拒絕、沒有開場', r)
r = await go(T, { p_form: 'dk' }); ok(!r.ok && r.reason === 'bad', '死亡騎士不能用卷軸變身', r)
r = await go(T, { p_key: 'x' }); ok(!r.ok && r.reason === 'bad', '識別碼太短：拒絕', r)
r = await go(T, { p_rev: 1 }); ok(!r.ok && r.reason === 'stale' && cnt((await sv(T)).data, 'tfscroll') === 2, '存檔版本過期：拒絕、不扣卷軸', r)
r = await go(T, { p_dungeon: 'nowhere' }); ok(!r.ok && r.reason === 'dungeon' && cnt((await sv(T)).data, 'tfscroll') === 2 && (await runs(T)).length === 0, '入場失敗（不存在的副本）：不扣卷軸', r)
r = await go(T, { p_diff: 2 }); ok(!r.ok && r.reason === 'locked' && cnt((await sv(T)).data, 'tfscroll') === 2, '入場失敗（還沒解鎖的難度）：不扣卷軸', r)
await db.query(`insert into public.game_config (k, v) values ('ops', '{}'::jsonb) on conflict (k) do nothing`)
s = await sv(T); r = await go(T)
const run1 = r.run
ok(r.ok && r.tf === 'slime' && r.run && r.sk && cnt(r.data, 'tfscroll') === 1 && r.rev === s.rev + 1 && !r.dup, '出征：開場並扣 1 張卷軸', r)
let rr = await runs(T); ok(rr.length === 1 && rr[0].tf === 'slime' && rr[0].tfk === 'key-aaaa-0001' && rr[0].env === 'beta', '場次記下變身與站別', rr)
r = await go(T, { p_rev: s.rev }); ok(r.ok && r.dup && r.run === run1 && cnt(r.data, 'tfscroll') === 1 && r.rev === s.rev + 1 && (await runs(T)).length === 1, '同一個識別碼重送（斷線重連、連點）：回傳同一場，不再扣卷軸、不多開場', r)
r = await go(T); ok(r.ok && r.dup && r.run === run1 && cnt((await sv(T)).data, 'tfscroll') === 1, '再重送一次（新版本）：仍是同一場', r)
r = await go(T, { p_form: 'lich' }); ok(!r.ok && r.reason === 'bad', '同一個識別碼換別的變身：拒絕', r)
r = await go(T, { p_key: 'key-aaaa-0002' }); ok(r.ok && !r.dup && r.run !== run1 && cnt(r.data, 'tfscroll') === 0, '新的出征：再扣 1 張', r)
r = await go(T, { p_key: 'key-aaaa-0003' }); ok(!r.ok && r.reason === 'noscroll' && (await runs(T)).length === 2, '沒有卷軸：拒絕、沒有開場', r)
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok && (await runs(T)).find((x) => x.id === r.run).tf === null, '不帶變身的出征照舊（run_start 沒有改）', r)

// ── 7. 掉落
const roll = async (u, ch, src, diff, N) => { const o = {}; const rows = await as(u, ch, `select public._tf_drop($1::uuid, r, public._cfg(), public._cfg() -> 'dg' -> 'goblin', $2, 0) as x from public.runs r, generate_series(1, $4::int) where r.id = (select id from public.runs where user_id = $1::uuid limit 1) and $3::int = $3::int`, [u, src, diff, N]); for (const x of rows) for (const k of x.x) o[k] = (o[k] || 0) + 1; return o }
await db.query(`update public.runs set diff = 0 where user_id = $1`, [T])
let o = await roll(T, BETA, 'slime', 0, 4000)
ok(Math.abs((o.tc_slime || 0) / 4000 - TF.drop.e[0]) < 0.02 && Object.keys(o).length === 1, `精英史萊姆 4000 次：掉自己的卡 ${((o.tc_slime || 0) / 40).toFixed(1)}%（設定 ${TF.drop.e[0] * 100}%）`, o)
o = await roll(T, BETA, 'warrior', 0, 4000)
ok(Math.abs((o.tc_warrior || 0) / 4000 - TF.drop.e[0] * TF.drop.qm[2]) < 0.012, `精英哥布林戰士 4000 次：藍卡 ${((o.tc_warrior || 0) / 40).toFixed(2)}%（設定 ${(TF.drop.e[0] * TF.drop.qm[2] * 100).toFixed(1)}%）`, o)
o = await roll(T, BETA, 'lord', 0, 4000)
const mobN = Object.keys(o).filter((k) => !['tc_glord', 'tc_gking'].includes(k)).reduce((a, k) => a + o[k], 0)
ok(Math.abs(mobN / 4000 - TF.drop.lm[0]) < 0.03 && (o.tc_gking || 0) / 4000 < 0.04 && (o.tc_glord || 0) / 4000 < 0.012 && (o.tc_slime || 0) > (o.tc_warrior || 0), `終局王 4000 次：小怪卡 ${(mobN / 40).toFixed(1)}%、王卡 ${o.tc_gking || 0} 張、霸王卡 ${o.tc_glord || 0} 張；小怪卡以低品質為主`, o)
o = await roll(T, PROD, 'lord', 0, 500); ok(Object.keys(o).length === 0, '正式站（開關 off）：完全不掉卡', o)
await db.query(`insert into public.runs (user_id, dungeon, diff, cls) values ($1, 'goblin', 0, 'knight')`, [P])
o = await roll(P, BETA, 'lord', 0, 500); ok(Object.keys(o).length === 0, '一般玩家（沒有開放）：完全不掉卡', o)
o = await roll(P, PROD, 'slime', 0, 500); ok(Object.keys(o).length === 0, '正式站一般玩家：完全不掉卡', o)
// 整合：把機率暫時調成必掉，走 run_drop → run_settle
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,drop,l}', '[1,1,1]') where k = 'loot_beta'`)
await setSave(T, mkSave({ gold: 0, uid: 900 })); s = await sv(T)
r = await call(T, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); const run3 = r.run
await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [run3])
r = await call(T, 'run_drop', { p_run: run3, p_src: 'lord' })
ok(r.ok && Array.isArray(r.tc) && r.tc.includes('tc_glord') && Array.isArray(r.items) && !r.items.some((k) => C.items[k].tc), 'run_drop：終局王掉了霸王卡（另外的 tc 欄位），裝備欄位照舊', r)
const bcs = (await db.query(`select kind, data from public.world_bc where kind = 'tf' and ukey like 'tc:' || $1 || ':%' and data ->> 'q' = '4'`, [run3])).rows
ok(bcs.length === 1 && bcs[0].data.k === 'tc_glord' && bcs[0].data.q === 4 && bcs[0].data.n === 'tt', '紅卡掉落：世界廣播一則（Beta 測試玩家也上）', bcs)
r = await call(T, 'run_drop', { p_run: run3, p_src: 'lord' }); ok(r.ok && !r.tc, '終局王重複回報：不再擲', r)
s = await sv(T); r = await call(T, 'run_settle', { p_run: run3, p_rev: s.rev, p_t: 380, p_gold: 100, p_kills: 300, p_won: true, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && cnt(r.data, 'tc_glord') === 1 && r.sum.items.some((e) => e[0] === 'tc_glord'), '結算：卡片進背包', r.reason || r.sum.items)
await db.query(`update public.game_config set v = jsonb_set(v, '{tf,drop,l}', $1::jsonb) where k = 'loot_beta'`, [JSON.stringify(TF.drop.l)])
r = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, PROD); const runP = r.run
await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [runP])
r = await call(P, 'run_drop', { p_run: runP, p_src: 'lord' }, PROD)
ok(r.ok && Array.isArray(r.tc) && r.tc.length === 0 && r.board, '正式站一般玩家的 run_drop：照常運作、沒有卡片', r.reason)

// ── 8. 擺攤交易卡片
const SW = Object.keys(C.items).find((k) => C.items[k].sell && C.items[k].q === 1 && !C.items[k].c)
await setSave(T, mkSave({ gold: 2000, uid: 900, bag: bagOf([{ u: 11, k: 'tc_glord', n: 3 }, { u: 12, k: SW }, { u: 13, k: 'tfscroll', n: 5 }]) }))
await setSave(T2, mkSave({ gold: 5000, uid: 100 }))
s = await sv(T)
const openA = (items, ch = BETA) => call(T, 'stall_open', { p_name: '卡片小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: items, p_rev: s.rev }, ch)
r = await openA([{ u: 13, price: 100 }]); ok(!r.ok && r.reason === 'cannot', '變身卷軸不能上架', r)
r = await openA([{ u: 11, price: 900 }, { u: 11, price: 950 }, { u: 11, price: 990 }, { u: 11, price: 990 }]); ok(!r.ok && r.reason === 'noitem' && cnt((await sv(T)).data, 'tc_glord') === 3, '上架的張數超過持有：整筆不成立', r)
r = await openA([{ u: 11, price: 900 }, { u: 11, price: 950 }, { u: 12, price: 500 }])
ok(r.ok && cnt(r.data, 'tc_glord') === 1 && !r.data.bag.some((x) => x && x.u === 12), '上架 2 張卡＋1 件裝備：從那一疊拿走 2 張', r)
const stall = r.stall
r = await call(T2, 'stall_view', { p_id: stall }); const its = r.items
ok(r.ok && its.length === 3 && its.filter((x) => x.k === 'tc_glord').length === 2, '攤位上看得到卡片', its)
s = await sv(T2); const card = its.find((x) => x.k === 'tc_glord' && x.price === 900)
r = await call(T2, 'stall_buy', { p_item: card.id, p_price: 900, p_rev: s.rev })
ok(r.ok && cnt(r.data, 'tc_glord') === 1 && r.data.gold === 4100, '買卡：扣金幣、卡片進背包', r)
r = await call(T2, 'stall_buy', { p_item: card.id, p_price: 900, p_rev: s.rev + 1 }); ok(!r.ok && r.reason === 'sold', '同一張卡再買一次：已售出', r)
let ms = (await db.query(`select id, items, kind from public.mails where user_id = $1 order by id`, [T])).rows
ok(ms.length === 1 && ms[0].items[0].k === 'gold' && ms[0].items[0].n === 855, '賣家收到成交所得信（扣 5% 手續費）', ms)
r = await call(T, 'stall_close'); ms = (await db.query(`select id, items, kind from public.mails where user_id = $1 order by id`, [T])).rows
ok(r.ok && ms.length === 2 && ms[1].items.length === 2 && ms[1].items.some((x) => x.k === 'tc_glord' && !('u' in x)) && ms[1].items.some((x) => x.k === SW && x.u === 12), '收攤：沒賣掉的卡片與裝備用信寄回', ms[1])
s = await sv(T); r = await call(T, 'mail_claim', { p_ids: ms.map((x) => x.id), p_rev: s.rev })
s = await sv(T); ok(cnt(s.data, 'tc_glord') === 2 && s.data.bag.some((x) => x && x.k === SW) && s.data.gold === 2000 - 500 + 855, '領信：卡片疊回背包、裝備與金幣都回來', [cnt(s.data, 'tc_glord'), s.data.gold, r])
s = await sv(T); r = await call(T, 'stall_open', { p_name: '卡片小舖', p_x: 1104, p_y: 872, p_tint: 1, p_items: [{ u: s.data.bag.find((x) => x && x.k === 'tc_glord').u, price: 900 }], p_rev: s.rev }, PROD)
ok(!r.ok, '正式站：測試帳號不能擺攤賣卡（測試資產不進正式市集）', r)
const tot2 = async () => { let a = 0; for (const u of [T, T2]) { const x = (await sv(u)).data; a += cnt(x, 'tc_glord') } return a + (await db.query(`select count(*)::int c from public.stall_items where k = 'tc_glord' and state = 'on'`)).rows[0].c }
ok(await tot2() === 3, '交易前後卡片總數不變（3 張）', await tot2())

// ── 9. GM 統計與開關
r = await call(G, 'gm_tf_stats', { p_days: 7 })
ok(r.on.prod === 'off' && r.pub === false && r.own.slime === 1 && r.users === 1 && r.log.some((x) => x.ev === 'fuse' && x.q === 0 && x.c === tot + 1) && r.log.some((x) => x.ev === 'buy' && x.gold === 300) && r.runs.find((x) => x.env === 'beta').tf === 2
    && r.held.tc_glord === 3 && r.top.some((x) => x.name === 'tt') && r.fuse.length > 0 && r.forms.slime === 2 && r.tier['0'] === 1 && r.tier['4'] === 1 && r.stall.some((x) => x.k === 'tc_glord' && x.st === 'sold'), 'GM 統計：開關、流水、合成分布、收藏、存量、市集、使用率、集中度', { log: r.log.length, held: r.held, runs: r.runs, tier: r.tier, stall: r.stall })
await db.query(`insert into public.tf_unlocks (user_id, form) select $1, f from unnest($2::text[]) f on conflict do nothing`, [T, ['rabbit', 'goblin', 'skel']])
r = await call(G, 'gm_tf_stats'); ok(r.sets['2'] === 1 && r.setn.forest === 1 && r.setn.novice === 1 && r.setn.legion === 0, 'GM 統計：收藏組合完成人數（森林的住民、初心收藏家）', { sets: r.sets, setn: r.setn })
r = await call(G, 'gm_tf_user', { p_user: T }); ok(r.un.length === 5 && r.held.tc_glord === 2 && r.log.length > 10, 'GM：個別玩家的變身資產與流水', { un: r.un.length, held: r.held })
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'x' }); ok(!r.ok && r.reason === 'bad', 'GM 開關：不合法的值拒絕', r)
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'all' }); ok(r.ok && r.on.prod === 'all' && r.on.beta === 'tester', 'GM 開關：切換正式站', r)
r = await call(P, 'tf_state', {}, PROD); ok(r.on === false, '正式設定（loot）裡還沒有變身卡：就算開關打開，正式站一般玩家仍然沒有這個功能', r)
r = await call(G, 'gm_tf_set', { p_site: 'prod', p_mode: 'off' }); ok(r.ok && r.on.prod === 'off', 'GM 開關：切回 off', r)
ok((await db.query(`select count(*)::int c from public.audit_log where action = 'gm_tf_set'`)).rows[0].c === 2, '開關操作有履歷')
const ec = (await db.query(`select m, dim, sum(v)::int v from public.econ_daily where m like 'gold_out:tf%' or m like 'tf_%' group by 1, 2 order by 1, 2`)).rows
ok(ec.some((x) => x.m === 'gold_out:tfscroll' && x.v === 300) && ec.some((x) => x.m === 'gold_out:tf_fuse') && ec.some((x) => x.m === 'tf_scroll_use' && x.v === 2), '每日經濟彙總：卷軸與合成的金幣回收、卷軸使用', ec)

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
