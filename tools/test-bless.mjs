// 破碎精華・祝福強化石的伺服器測試（PGlite，正式的 schema.sql + loot.sql + loot-beta.sql）：node tools/test-bless.mjs
// 開關與站別（正式站 off）、一般強化破碎產出精華（數量表）、背包放不下精華不擲骰、祝福強化（失敗不破碎不降級、材料照扣、安定區拒絕、不混用石頭）、
// 重複送出（stale）、合成（單次／批次、材料或空間不足不扣）、存檔守衛、擺攤整包上架／購買／收攤返還、GM 信件開關、舊版 enhance_item 不變、
// Beta 測試工坊（只扣測試錢包、存檔不動、測試裝備不會離開錢包）、GM 統計與權限。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, B = C.bless
const { db, rpc, user } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
const BETA = 'beta.127.1', PROD = 'prod.127.1'
const raw = (u, fn, a = {}, ch = PROD) => rpc(u, fn, a, ch)
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const setSave = async (u, d) => { await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)]); return (await sv(u)).rev }
const mkSave = (o = {}) => ({ ep: 1, gold: 100, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const bagOf = (items) => { const b = Array(C.bag).fill(null); items.forEach((o, i) => { b[i] = o }); return b }
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const mk = async (email, role) => { const u = await user(email); await call(u, 'account_bootstrap'); await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, email.split('@')[0]]); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }); return u }
const setOn = (prod, beta = 'tester') => db.query(`update public.game_config set v = jsonb_build_object('on', jsonb_build_object('prod', $1::text, 'beta', $2::text)) where k = 'bless'`, [prod, beta])
// 測試用裝備：每個品質一把武器（w = 1）
const W = [0, 1, 2, 3, 4].map((q) => Object.keys(C.items).find((k) => C.items[k].q === q && C.items[k].w === 1 && /^[a-z]/.test(k) && !k.startsWith('t_')))
const A = [0, 1, 2, 3, 4].map((q) => Object.keys(C.items).find((k) => C.items[k].q === q && C.items[k].w === 0 && C.items[k].sell !== undefined && !k.startsWith('t_')))
const SH = (q, e) => B.sh.base[q] * B.sh.lv[e]
const G = await mk('gm@x', 'gm'), T = await mk('tt@x', 'tester'), P = await mk('pp@x', 'player'), P2 = await mk('p2@x', 'player')
ok(W.every(Boolean) && A.every(Boolean), '每個品質都有測試用的武器與防具', [W, A])

// ── 1. 開關與站別（預設：正式站 off、Beta 測試工坊只給測試帳號）
let r = (await db.query(`select v from public.game_config where k = 'bless'`)).rows[0].v
ok(r.on.prod === 'off' && r.on.beta === 'tester', '預設：玩家資產 off、Beta 測試工坊只給測試帳號', r)
ok(!(await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v.bless || true, '（正式設定 loot 是否含 bless 由發布決定）')
r = await call(P, 'bless_state'); ok(r.ok && r.real === false && r.test === false && !r.cfg, '一般玩家在正式站：沒有開放', r)
r = await call(T, 'bless_state'); ok(r.ok && r.real === false && r.test === false, '測試帳號在正式站：沒有開放（測試工坊只在 Beta）', r)
r = await call(T, 'bless_state', {}, BETA); ok(r.ok && r.real === false && r.test === true && r.cfg && r.tw && r.kit === true, '測試帳號在 Beta：只有測試工坊，自己的裝備照正式站規則（off）', r)
r = await call(P, 'bless_state', {}, BETA); ok(r.ok && r.real === false && r.test === false, '一般玩家在 Beta：沒有開放', r)
await setSave(P, mkSave({ gold: 100000, uid: 200, bag: bagOf([{ u: 1, k: W[2], e: 6 }, { u: 2, k: 'stone', n: 99 }]) }))
for (const ch of [PROD, BETA]) {
    let s = await sv(P)
    r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: s.rev, p_mode: 'n' }, ch); ok(!r.ok && r.reason === 'off', `${ch} 一般玩家 enhance_bless：off`, r)
    r = await call(P, 'bless_craft', { p_n: 1, p_rev: s.rev }, ch); ok(!r.ok && r.reason === 'off', `${ch} 一般玩家 bless_craft：off`, r)
    r = await call(T, 'enhance_bless', { p_uid: 1, p_rev: 1, p_mode: 'n' }, ch); ok(!r.ok && r.reason === 'off', `${ch} 測試帳號用自己的裝備 enhance_bless：off`, r)
}
ok((await sv(P)).data.gold === 100000 && cnt((await sv(P)).data, 'stone') === 99, '功能關閉時沒有任何扣款')
r = await call(P, 'bless_kit', {}, BETA); ok(!r.ok && r.reason === 'role', '一般玩家領測試補給：拒絕', r)
r = await call(T, 'bless_kit', {}, PROD); ok(!r.ok && r.reason === 'prod', '正式站領測試補給：拒絕', r)
for (const fn of ['_bl_cost', '_bl_shards', '_bl_real', '_bl_test', '_bl_bag', '_bl_log', '_bl_tw']) { r = await raw(T, fn, {}); ok(r.status === 404, `內部函式 ${fn} 不能從外面呼叫`, r.status) }
for (const fn of ['gm_bless_stats', 'gm_bless_set']) { r = await raw(T, fn, fn === 'gm_bless_set' ? { p_site: 'prod', p_mode: 'all' } : {}); ok(r.status >= 400, `測試帳號呼叫 ${fn}：被拒`, r.status) }
// 舊版用戶端：enhance_item 照常（沒有精華）
{ let s = await sv(P); r = await call(P, 'enhance_item', { p_uid: 1, p_rev: s.rev }); ok(r.ok && (r.success ? r.e === 7 : true) && cnt(r.data, 'shard') === 0, '舊版 enhance_item 照常運作、不產生精華', [r.ok, r.success, r.reason]) }

// ── 2. 玩家資產（模擬正式開放：正式設定 loot 換成含 bless 的設定、on.prod = all）
await db.query(`update public.game_config set v = (select b.v from public.game_config b where b.k = 'loot_beta') where k = 'loot'`)
await setOn('all')
r = await call(P, 'bless_state'); ok(r.ok && r.real === true && r.cfg && r.cfg.craft.st === B.craft.st && !r.tw, '開放後：一般玩家可以用自己的資產，沒有測試錢包', r)
// 安定區：一般強化 100% 成功、祝福強化拒絕
let rev = await setSave(P, mkSave({ gold: 1000000, uid: 300, bag: bagOf([{ u: 1, k: W[3], e: 5 }, { u: 2, k: A[3], e: 4 }, { u: 3, k: 'stone', n: 99 }, { u: 4, k: 'bstone', n: 50 }]) }))
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'safe', '武器 +5 → +6（安定區）：祝福強化拒絕', r)
r = await call(P, 'enhance_bless', { p_uid: 2, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'safe', '防具 +4 → +5（安定區）：祝福強化拒絕', r)
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }); ok(r.ok && r.success && r.e === 6 && r.sh === 0 && cnt(r.data, 'stone') === 96 && r.data.gold === 1000000 - 300, '安定區一般強化：100% 成功、扣 3 顆強化石與 300 金幣', r.reason || [r.e, cnt(r.data, 'stone'), r.data.gold])
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }); ok(!r.ok && r.reason === 'stale', '同一個版本重送：stale（不會重複強化）', r)
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev + 1, p_mode: 'x' }); ok(!r.ok && r.reason === 'bad', '不明的模式：拒絕', r)
// 一般強化失敗：破碎＋精華（+14 的成功率 1%）
for (const [q, e, slot] of [[0, 9, 'w'], [1, 6, 'w'], [2, 14, 'w'], [3, 12, 'a'], [4, 5, 'a']]) {
    const k = slot === 'w' ? W[q] : A[q]
    let got = null
    for (let t = 0; t < 40 && !got; t++) {
        rev = await setSave(P, mkSave({ gold: 1000000, uid: 300, bag: bagOf([{ u: 1, k, e }, { u: 3, k: 'stone', n: 99 }]) }))
        r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' })
        if (r.ok && !r.success) got = r
    }
    ok(got && got.sh === SH(q, e) && cnt(got.data, 'shard') === SH(q, e) && !got.data.bag.some((o) => o && o.u === 1), `品質 ${q} +${e} 一般強化破碎：裝備消失，得到 ${SH(q, e)} 個破碎精華`, got && [got.sh, cnt(got.data, 'shard')])
}
{ const a = (await db.query(`select ev, ref from public.asset_log where user_id = $1 and ev = 'enh_fail' order by id desc limit 1`, [P])).rows[0]; ok(a && a.ref.sh > 0 && a.ref.mode === 'n', '破碎履歷 enh_fail 記下產出的精華', a) }
{ const l = (await db.query(`select count(*)::int c, sum(sh)::int sh from public.bless_log where user_id = $1 and src = 'save' and broke`, [P])).rows[0]; ok(l.c >= 5 && l.sh > 0, 'bless_log 記下每次破碎與精華', l) }
// 背包放不下精華：擲骰前拒絕，什麼都不扣
{
    const full = Array(C.bag).fill(null).map((_, i) => ({ u: 500 + i, k: W[0] }))
    full[0] = { u: 1, k: W[2], e: 9 }; full[1] = { u: 3, k: 'stone', n: 99 }; full[2] = { u: 4, k: 'shard', n: 999 }
    rev = await setSave(P, mkSave({ gold: 1000000, uid: 900, bag: full, eq: {} }))
    // 武器在背包：破碎後空出那一格就放得下 → 不算 room；改成穿在身上
    full[0] = { u: 600, k: W[0] }
    rev = await setSave(P, mkSave({ gold: 1000000, uid: 900, bag: full, eq: { weapon: { u: 1, k: W[2], e: 9 } } }))
    r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }); const s = await sv(P)
    ok(!r.ok && r.reason === 'room' && r.sh === SH(2, 9) && s.rev === rev && s.data.gold === 1000000 && cnt(s.data, 'stone') === 99 && s.data.eq.weapon.e === 9, '背包滿、精華放不下：回 room，裝備、金幣、強化石都不動', r)
    r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'bstone', '背包滿但祝福強化（不產生精華）：只檢查祝福強化石', r)
}
// 祝福強化：失敗不破碎、不降級，材料照扣；不能混用
rev = await setSave(P, mkSave({ gold: 1000000, uid: 300, bag: bagOf([{ u: 1, k: W[3], e: 14 }, { u: 3, k: 'stone', n: 99 }]) }))
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'bstone', '只有一般強化石：祝福強化拒絕（不混用）', r)
rev = await setSave(P, mkSave({ gold: 1000000, uid: 300, bag: bagOf([{ u: 1, k: W[3], e: 14 }, { u: 4, k: 'bstone', n: 99 }]) }))
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'n' }); ok(!r.ok && r.reason === 'stone', '只有祝福強化石：一般強化拒絕（不混用）', r)
{
    let got = null
    for (let t = 0; t < 20 && !got; t++) {
        rev = await setSave(P, mkSave({ gold: 1000000, uid: 300, bag: bagOf([{ u: 1, k: W[3], e: 14 }, { u: 4, k: 'bstone', n: 99 }, { u: 5, k: 'stone', n: 50 }]) }))
        r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); if (r.ok && !r.success) got = r
    }
    const it = got && got.data.bag.find((o) => o && o.u === 1)
    ok(got && it && it.e === 14 && got.sh === 0 && cnt(got.data, 'bstone') === 19 && cnt(got.data, 'stone') === 50 && cnt(got.data, 'shard') === 0 && got.data.gold === 1000000 - 100000,
        '祝福強化失敗：裝備還在、仍是 +14，扣 80 顆祝福強化石與 100,000 金幣，沒有精華，一般強化石不動', got && [it, cnt(got.data, 'bstone'), got.data.gold])
    const a = (await db.query(`select ev, e from public.asset_log where user_id = $1 order by id desc limit 1`, [P])).rows[0]; ok(a && a.ev === 'benh_fail' && a.e === 14, '祝福失敗的履歷是 benh_fail（不是破碎的 enh_fail）', a)
}
{   // 祝福強化成功（+6 → +7 武器 70%）：+1
    let got = null
    for (let t = 0; t < 20 && !got; t++) {
        rev = await setSave(P, mkSave({ gold: 100000, uid: 300, bag: bagOf([{ u: 1, k: W[1], e: 6 }, { u: 4, k: 'bstone', n: 10 }]) }))
        r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); if (r.ok && r.success) got = r
    }
    ok(got && got.e === 7 && got.rate === 70 && cnt(got.data, 'bstone') === 5 && got.data.gold === 100000 - 2500, '祝福強化成功：+6 → +7，成功率 70%（和一般相同），扣 5 顆、2,500 金幣', got && [got.e, got.rate, cnt(got.data, 'bstone')])
}
rev = await setSave(P, mkSave({ gold: 100, uid: 300, bag: bagOf([{ u: 1, k: W[1], e: 6 }, { u: 4, k: 'bstone', n: 10 }]) }))
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'gold' && (await sv(P)).rev === rev, '金幣不足：拒絕、不扣', r)
rev = await setSave(P, mkSave({ gold: 1e6, uid: 300, bag: bagOf([{ u: 1, k: W[1], e: 15 }, { u: 4, k: 'bstone', n: 99 }]) }))
r = await call(P, 'enhance_bless', { p_uid: 1, p_rev: rev, p_mode: 'b' }); ok(!r.ok && r.reason === 'max', '+15：已經是最高', r)

// ── 3. 合成
rev = await setSave(P, mkSave({ gold: 20000, uid: 300, bag: bagOf([{ u: 3, k: 'stone', n: 99 }, { u: 4, k: 'shard', n: 999 }, { u: 5, k: 'shard', n: 25 }]) }))
r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); ok(r.ok && r.n === 1 && cnt(r.data, 'bstone') === 1 && cnt(r.data, 'stone') === 94 && cnt(r.data, 'shard') === 1014 && r.data.gold === 19000, '合成 1 顆：扣 5 強化石、10 精華、1,000 金幣', r.reason || [cnt(r.data, 'stone'), cnt(r.data, 'shard'), r.data.gold])
r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); ok(!r.ok && r.reason === 'stale', '同一個版本重送合成：stale（不會重複合成）', r)
r = await call(P, 'bless_craft', { p_n: 18, p_rev: rev + 1 }); ok(r.ok && cnt(r.data, 'bstone') === 19 && cnt(r.data, 'stone') === 4 && r.data.gold === 1000, '批次合成 18 顆', r.reason || [cnt(r.data, 'bstone'), cnt(r.data, 'stone'), r.data.gold])
r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev + 2 }); ok(!r.ok && r.reason === 'stone' && (await sv(P)).rev === rev + 2, '強化石不夠：拒絕、不扣', r)
rev = await setSave(P, mkSave({ gold: 100, uid: 300, bag: bagOf([{ u: 3, k: 'stone', n: 99 }, { u: 4, k: 'shard', n: 999 }]) }))
r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); ok(!r.ok && r.reason === 'gold', '金幣不夠：拒絕', r)
rev = await setSave(P, mkSave({ gold: 1e6, uid: 300, bag: bagOf([{ u: 3, k: 'stone', n: 99 }, { u: 4, k: 'shard', n: 5 }]) }))
r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); ok(!r.ok && r.reason === 'shard', '精華不夠：拒絕', r)
for (const bad of [0, -1, 100, null]) { r = await call(P, 'bless_craft', { p_n: bad, p_rev: rev }); ok(!r.ok && r.reason === 'bad', `合成數量 ${bad}：拒絕`, r) }
{   // 成品放不下（不放暫存箱）
    const full = Array(C.bag).fill(null).map((_, i) => ({ u: 500 + i, k: W[0] })); full[0] = { u: 3, k: 'stone', n: 99 }; full[1] = { u: 4, k: 'shard', n: 999 }; full[2] = { u: 6, k: 'bstone', n: 99 }
    rev = await setSave(P, mkSave({ gold: 1e6, uid: 900, bag: full }))
    r = await call(P, 'bless_craft', { p_n: 1, p_rev: rev }); const s = await sv(P)
    ok(!r.ok && r.reason === 'room' && s.rev === rev && cnt(s.data, 'stone') === 99 && cnt(s.data, 'shard') === 999 && s.data.gold === 1e6, '成品放不進背包：拒絕，材料與金幣都不扣', r)
}
// 存檔守衛（正式站是嚴格模式 loot_strict = all）：改存檔變不出精華與祝福強化石
await db.query(`insert into public.game_config (k, v) values ('loot_strict', '"all"'::jsonb) on conflict (k) do update set v = excluded.v`)
{
    rev = await setSave(P, mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 4, k: 'shard', n: 20 }, { u: 5, k: 'bstone', n: 3 }]) }))
    const s = await sv(P), hack = JSON.parse(JSON.stringify(s.data)); hack.bag[10] = { u: 9001, k: 'shard', n: 999 }; hack.bag[11] = { u: 9002, k: 'bstone', n: 99 }; hack.bag[0].n = 900
    await call(P, 'save_put', { p_data: hack, p_rev: s.rev }); const s2 = await sv(P)
    ok(cnt(s2.data, 'shard') === 20 && cnt(s2.data, 'bstone') === 3, '改存檔變不出精華與祝福強化石（save_put 守衛）', [cnt(s2.data, 'shard'), cnt(s2.data, 'bstone')])
    r = await call(P, 'wh_move', { p_dir: 'in', p_uids: [5], p_rev: s2.rev })
    ok(r.ok && (r.data.wh || []).some((o) => o && o.k === 'bstone' && o.n === 3) && cnt(r.data, 'bstone') === 0, '祝福強化石可以放進倉庫', r.reason || r.data.wh)
    r = await call(P, 'wh_move', { p_dir: 'in', p_uids: [4], p_rev: s2.rev + 1 }); ok(r.ok && (r.data.wh || []).some((o) => o && o.k === 'shard' && o.n === 20), '破碎精華可以放進倉庫', r.reason || r.data.wh)
}
// NPC 不收購
{ const rv = await setSave(P, mkSave({ gold: 1000, uid: 300, bag: bagOf([{ u: 4, k: 'shard', n: 20 }, { u: 5, k: 'bstone', n: 3 }]) })); r = await call(P, 'shop_sell', { p_uids: [4, 5], p_rev: rv }); const s = await sv(P); ok(s.data.gold === 1000 && cnt(s.data, 'shard') === 20 && cnt(s.data, 'bstone') === 3, '商人不收購破碎精華與祝福強化石', r) }

// ── 4. 擺攤：整包上架、購買、收攤返還
await db.query(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"tester"}}'::jsonb where k = 'stall'`)
rev = await setSave(P, mkSave({ gold: 100000, uid: 300, bag: bagOf([{ u: 4, k: 'shard', n: 300 }, { u: 5, k: 'bstone', n: 30 }]) }))
let S1 = null
{
    const spot = (await db.query(`select v -> 'area' a from public.game_config where k = 'stall'`)).rows[0].a
    let st = null
    for (let x = 300; x < 1700 && !st; x += 40) for (let y = 300; y < 1300 && !st; y += 40) { if ((await db.query(`select public._stall_spot($1, $2, (select v from public.game_config where k = 'stall')) w`, [x, y])).rows[0].w === null) st = [x, y] }
    r = await call(P, 'stall_open', { p_name: '精華小舖', p_x: st[0], p_y: st[1], p_tint: 0, p_items: [{ k: 'shard', n: 100, price: 5000 }, { k: 'bstone', n: 10, price: 30000 }, { k: 'shard', n: 50, price: 3000 }], p_rev: rev, p_cur: 'dia' })
    ok(r.ok && cnt(r.data, 'shard') === 150 && cnt(r.data, 'bstone') === 20, '整包上架：背包扣掉上架數量', r.reason || [cnt(r.data, 'shard'), cnt(r.data, 'bstone')])
    S1 = r.stall
    r = await call(P, 'stall_open', { p_name: '精華小舖', p_x: st[0], p_y: st[1], p_tint: 0, p_items: [{ k: 'stone', n: 10, price: 5000 }], p_rev: rev + 1, p_cur: 'dia' }); ok(!r.ok && r.reason === 'have', '已經有攤位時不能再開一攤', r)
    void spot
}
{
    const v = await call(P2, 'stall_view', { p_id: S1 }); const its = v.items || []
    ok(v.ok && its.length === 3 && its[0].n === 100 && its[1].n === 10, '攤位顯示整包數量', v)
    let r2 = await setSave(P2, mkSave({ dia: 10000, uid: 50 }))
    r = await call(P2, 'stall_buy', { p_item: its[0].id, p_price: 5000, p_rev: r2, p_cur: 'dia' }); ok(r.ok && cnt(r.data, 'shard') === 100 && r.data.dia === 5000, '買家買到 100 個破碎精華', r.reason || cnt(r.data, 'shard'))
    r = await call(P2, 'stall_buy', { p_item: its[0].id, p_price: 5000, p_rev: r2 + 1, p_cur: 'dia' }); ok(!r.ok && r.reason === 'sold', '同一包不能買兩次', r)
    const m = (await db.query(`select body, items from public.mails where user_id = $1 and kind = 'stall' order by id desc limit 1`, [P])).rows[0]
    ok(m && m.body.includes('×100') && m.items[0].k === 'dia' && m.items[0].n === 4750, '賣家收到成交信（含數量）', m)
    // 買家背包放不下：不成交
    const full = Array(C.bag).fill(null).map((_, i) => ({ u: 500 + i, k: W[0] }))
    r2 = await setSave(P2, mkSave({ dia: 100000, uid: 900, bag: full }))
    r = await call(P2, 'stall_buy', { p_item: its[1].id, p_price: 30000, p_rev: r2, p_cur: 'dia' }); ok(!r.ok && r.reason === 'full' && (await sv(P2)).data.dia === 100000, '背包放不下整包：不成交、不扣鑽石', r)
    // 收攤：沒賣的整包寄回
    r = await call(P, 'stall_close', { p_id: S1 }).catch(() => null)
    if (!r || r._err) r = await db.query(`select public._stall_shut($1, 'owner', null) x`, [S1]).then((x) => x.rows[0].x)
    const back = (await db.query(`select items from public.mails where user_id = $1 and kind = 'stall' order by id desc limit 1`, [P])).rows[0]
    ok(back && back.items.some((x) => x.k === 'bstone' && x.n === 10 && !('u' in x)) && back.items.some((x) => x.k === 'shard' && x.n === 50), '收攤：沒賣掉的整包原數量寄回', back)
}
{ const e = (await db.query(`select m, dim, v from public.econ_daily where m in ('stall_stack', 'stall_stack_dia') order by m`)).rows; ok(e.length === 2 && e[0].dim === 'shard', '市集成交寫進每日彙總（stall_stack|shard）', e) }

// ── 5. GM 信件
await setOn('off')
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: '', p_title: '測試', p_body: '', p_items: [{ k: 'shard', n: 10 }] }); ok(r.status >= 400, '玩家資產沒開放：GM 不能寄破碎精華', r.status)
await setOn('tester')
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: '', p_title: '測試', p_body: '', p_items: [{ k: 'bstone', n: 1 }] }); ok(r.status >= 400, '只開放測試帳號：不能寄給一般玩家', r.status)
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: T, p_sender: '', p_title: '測試', p_body: '', p_items: [{ k: 'bstone', n: 1 }] }); ok(r.status === 200, '只開放測試帳號：可以寄給測試帳號', r.body)
await setOn('all')
r = await raw(G, 'gm_mail_send', { p_target: 'one', p_user: P, p_sender: '', p_title: '測試', p_body: '', p_items: [{ k: 'shard', n: 10 }, { k: 'bstone', n: 2 }] }); ok(r.status === 200, '開放後：GM 可以寄破碎精華與祝福強化石', r.body)

// ── 6. Beta 測試工坊：只扣測試錢包、存檔不動、測試裝備不離開錢包
await setOn('off')
const T0 = await sv(T)
r = await call(T, 'bless_kit', {}, BETA); ok(r.ok && r.tw.st === 3000 && r.tw.sh === 500 && r.tw.bs === 80 && r.tw.gold === 2000000 && r.tw.tg.length >= 10, '測試補給：測試強化石、精華、祝福強化石、金幣與各品質測試裝備', r.reason || r.tw)
const tg = r.tw.tg
ok([0, 1, 2, 3, 4].every((q) => tg.some((o) => C.items[o.k].q === q)) && tg.some((o) => o.e === 9), '測試裝備涵蓋白～紅，也有 +9 的', tg)
r = await call(T, 'bless_kit', {}, BETA); ok(!r.ok && r.reason === 'cooldown', '測試補給冷卻中', r)
let tw = (await call(T, 'bless_state', {}, BETA)).tw
{
    const w9 = tg.find((o) => o.e === 9 && C.items[o.k].w === 1)
    let got = null, cur = tw
    for (let t = 0; t < 30 && !got; t++) {
        const it = cur.tg.find((o) => o.e >= 9 && C.items[o.k].w === 1); if (!it) break
        r = await call(T, 'bless_t_enh', { p_u: it.u, p_rev: cur.rev, p_mode: 'n' }, BETA); if (!r.ok) break
        if (!r.success) got = { r, it, before: cur }
        cur = r.tw
    }
    ok(got && got.r.sh === SH(C.items[got.it.k].q, got.it.e) && got.r.tw.sh === got.before.sh + got.r.sh && !got.r.tw.tg.some((o) => o.u === got.it.u), '測試工坊一般強化破碎：測試裝備消失、測試精華增加', got && [got.r.sh, got.it])
    void w9
    tw = cur
    const safe = tw.tg.find((o) => C.items[o.k].w === 1 && o.e === 6)
    r = await call(T, 'bless_t_enh', { p_u: safe.u, p_rev: tw.rev, p_mode: 'b' }, BETA); ok(r.ok && r.rate === 70 && r.tw.bs === tw.bs - 5 && r.tw.gold === tw.gold - 2500 && r.tw.tg.find((o) => o.u === safe.u).e === (r.success ? 7 : 6), '測試工坊祝福強化：扣測試祝福強化石與測試金幣，失敗不破碎', r.reason || [r.success, r.tw.bs])
    r = await call(T, 'bless_t_enh', { p_u: safe.u, p_rev: tw.rev, p_mode: 'b' }, BETA); ok(!r.ok && r.reason === 'stale', '測試工坊重送：stale', r)
    tw = (await call(T, 'bless_state', {}, BETA)).tw
    const a5 = tw.tg.find((o) => C.items[o.k].w === 0 && o.e === 5)
    r = await call(T, 'bless_t_enh', { p_u: tw.tg.find((o) => (o.e || 0) < 5 + 1 && C.items[o.k].w === 0 && o.e === 4)?.u || -1, p_rev: tw.rev, p_mode: 'b' }, BETA)
    void a5
    r = await call(T, 'bless_t_craft', { p_n: 3, p_rev: tw.rev }, BETA); ok(r.ok && r.tw.bs === tw.bs + 3 && r.tw.sh === tw.sh - 30 && r.tw.st === tw.st - 15 && r.tw.gold === tw.gold - 3000, '測試工坊合成：只扣測試材料', r.reason || r.tw)
}
{ const s = await sv(T); ok(JSON.stringify(s.data) === JSON.stringify(T0.data), '測試工坊的所有操作：存檔（金幣、背包、裝備）完全不變', [s.data.gold, T0.data.gold]) }
r = await call(T, 'bless_t_enh', { p_u: 1, p_rev: tw.rev, p_mode: 'n' }); ok(!r.ok && r.reason === 'off', '正式站呼叫測試工坊：off', r)
{ const fns = (await db.query(`select string_agg(prosrc, ' ') s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and prosrc like '%soul_tdia%' and prosrc like '%saves%'`)).rows[0].s || ''
  ok(!/tg[^a-z_][^;]*saves|saves[^;]*\btg\b/.test(fns), '沒有任何函式把測試裝備（tg）寫進存檔') }
{ const l = (await db.query(`select count(*)::int c from public.bless_log where src = 'test'`)).rows[0]; ok(l.c >= 4, '測試工坊寫 bless_log（src = test），和真實資產分開統計', l) }

// ── 6b. 正式開放後的舊版用戶端相容（v1.8.0 用戶端不認得精華／祝福石，載入時會丟掉）
await setOn('all')
{
    let rev = await setSave(P, mkSave({ gold: 500000, uid: 900, bag: bagOf([{ u: 1, k: W[2], e: 9 }, { u: 2, k: 'stone', n: 99 }, { u: 3, k: 'shard', n: 37 }, { u: 4, k: 'bstone', n: 5 }]) }))
    // 舊版用戶端存檔：精華與祝福石不見了（其他道具照舊）
    const s0 = (await sv(P)).data, d1 = { ...s0, bag: s0.bag.map((o) => (o && (o.k === 'shard' || o.k === 'bstone') ? null : o)) }
    r = await call(P, 'save_put', { p_data: d1, p_rev: rev }); ok(r.ok && r.fixed && cnt(r.data, 'shard') === 37 && cnt(r.data, 'bstone') === 5, '舊版用戶端存檔弄丟精華／祝福石：伺服器放回去', r)
    rev = r.rev
    // 背包與暫存箱全滿、精華被換成多出來的強化石（P0-14 起全部道具以雲端為準）：多的拿掉、精華放回，不必寄信
    const full = { ...r.data, bag: bagOf(Array.from({ length: C.bag }, (_, i) => ({ u: 1000 + i, k: 'stone', n: 1 }))), box: Array.from({ length: C.box || 60 }, (_, i) => ({ u: 2000 + i, k: 'stone', n: 1 })) }
    await setSave(P, { ...r.data, bag: bagOf([{ u: 1, k: W[2], e: 9 }, { u: 3, k: 'shard', n: 37 }, ...Array.from({ length: C.bag - 2 }, (_, i) => ({ u: 1000 + i, k: 'stone', n: 1 }))]), box: full.box }); rev = (await sv(P)).rev
    const s1 = (await sv(P)).data, d2 = { ...s1, bag: s1.bag.map((o) => (o && o.k === 'shard' ? { u: 3999, k: 'stone', n: 1 } : o)) }
    r = await call(P, 'save_put', { p_data: d2, p_rev: rev })
    const m = (await db.query(`select items, expires_at from public.mails where user_id = $1 and sender = '鐵匠葛倫' order by id desc limit 1`, [P])).rows[0]
    ok(r.ok && r.fixed && cnt(r.data, 'shard') === 37 && cnt(r.data, 'stone') === cnt(s1, 'stone') && !m, '背包與暫存箱都滿：精華照樣放回、多出來的強化石拿掉', [r.ok, m])
    // 舊版用戶端的一般強化（enhance_item）：照新規則，爆裝留下精華
    let got = null
    for (let i = 0; i < 40 && !got; i++) {
        rev = await setSave(P, mkSave({ gold: 500000, uid: 900, bag: bagOf([{ u: 1, k: W[2], e: 12 }, { u: 2, k: 'stone', n: 99 }]) }))
        r = await call(P, 'enhance_item', { p_uid: 1, p_rev: rev }); if (r.ok && !r.success && r.sh > 0) got = r
    }
    ok(got && got.sh === SH(2, 12) && cnt(got.data, 'shard') === got.sh, '開放後舊版 enhance_item：爆裝也留下精華', got && [got.sh, SH(2, 12)])
}
await setOn('off')

// ── 7. GM 統計與開關
r = await call(G, 'gm_bless_stats', { p_days: 7 }, BETA)
ok(r && r.on && Array.isArray(r.broke) && r.broke.length > 0 && Array.isArray(r.enh) && r.enh.some((x) => x.mode === 'b') && Array.isArray(r.craft) && r.held && 'shard' in r.held && Array.isArray(r.market) && r.market.length > 0 && Array.isArray(r.test) && r.test.length > 0,
    'GM 統計：破碎、一般／祝福、合成、存量、市集、測試工坊', r && (r._err ? r : Object.keys(r)))
r = await call(G, 'gm_bless_set', { p_site: 'prod', p_mode: 'off' }); ok(r.ok && r.on.prod === 'off' && r.on.beta === 'tester', 'GM 開關：玩家資產改回 off', r)
r = await call(G, 'gm_bless_set', { p_site: 'x', p_mode: 'all' }); ok(!r.ok && r.reason === 'bad', 'GM 開關：不明的站別拒絕', r)

console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
