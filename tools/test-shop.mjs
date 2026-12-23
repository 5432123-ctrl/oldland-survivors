// 道具商店（2026-12-18 使用者指定）的伺服器測試：PGlite 跑正式的 schema.sql + loot.sql（+ loot-beta.sql）。node tools/test-shop.mjs
// 品項與單價：紅色治癒藥水 ◉ 20、橙色 ◉ 50、白色 ◉ 150、招魂幡 ◉ 500、更名卷軸 ◆ 500。
// 驗證：用戶端顯示用的設定（loot.js）和伺服器的 game_config 一致；藥水照新價扣金幣；更名卷軸只扣鑽石（鑽石不足、背包滿、數量錯、重送都不成立）；
//       招魂幡 ◉ 500（正式站扣存檔金幣進背包）；舊版用戶端自己用 300 金幣換更名卷軸會被存檔檢查拿掉；經濟統計記到鑽石支出。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const PROD = 'prod.256.1'
const call = async (uid, fn, args, ch = PROD) => { const r = await rpc(uid, fn, args, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, dia: 0, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: { novice: 1 }, meta: {}, name: '勇者', ...o })
const sv = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const econ = async (m, dim = '') => +((await db.query(`select coalesce(sum(v), 0) v from public.econ_daily where m = $1 and dim = $2`, [m, dim])).rows[0].v)

// ── 1. 設定：用戶端（loot.js）＝伺服器（game_config）
ok(C.pot.buy.pot_r === 20 && C.pot.buy.pot_o === 50 && C.pot.buy.pot_w === 150, '藥水 20／50／150', C.pot.buy)
ok(C.tf.price === 500, '招魂幡 ◉ 500', C.tf.price)
ok(C.shop.dia && C.shop.dia.rename === 500 && C.shop.dia.dye === 500 && Object.keys(C.shop.dia).length === 2, '用鑽石賣的道具：更名卷軸 ◆ 500、染色劑 ◆ 500', C.shop.dia)
ok(!('rename' in C.val), '更名卷軸不再是用戶端可以用金幣換的有價道具（不在 val）', C.val)
ok(C.pot.heal.pot_r === 5 && C.pot.heal.pot_o === 10 && C.pot.heal.pot_w === 20, '藥水效果不變（5／10／20）')
for (const k of ['loot', 'loot_beta']) {
    const v = (await db.query(`select v from public.game_config where k = $1`, [k])).rows[0]
    if (!v) { ok(true, `（沒有 ${k}）`); continue }
    const g = v.v
    const same = (a, b) => Object.keys(b).length === Object.keys(a || {}).length && Object.keys(b).every((x) => a[x] === b[x])
    ok(same(g.pot.buy, C.pot.buy) && g.tf.price === C.tf.price && same(g.shop.dia, C.shop.dia) && !('rename' in g.val), `伺服器 ${k} 和用戶端同一份價格`, { pot: g.pot.buy, tf: g.tf.price, dia: g.shop.dia })
}

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 現況：存檔檢查對所有人生效
const P = await user('player@example.com'), G = await anon()
for (const u of [P, G]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'tf'`) // 招魂系統在正式站開放（現況）

for (const [who, uid] of [['Google 帳號', P], ['訪客帳號', G]]) {
    // ── 2. 藥水
    await setSave(uid, mkSave({ gold: 1000 })); let s = await sv(uid)
    let r = await call(uid, 'shop_buy', { p_k: 'pot_r', p_n: 1, p_rev: s.rev })
    ok(r.ok && r.price === 20 && r.data.gold === 980 && cnt(r.data, 'pot_r') === 1, `${who}：紅水 1 瓶 ◉ 20`, r)
    r = await call(uid, 'shop_buy', { p_k: 'pot_o', p_n: 1, p_rev: r.rev })
    ok(r.ok && r.price === 50 && r.data.gold === 930 && cnt(r.data, 'pot_o') === 1, `${who}：橙水 1 瓶 ◉ 50`, r)
    r = await call(uid, 'shop_buy', { p_k: 'pot_w', p_n: 2, p_rev: r.rev })
    ok(r.ok && r.price === 300 && r.data.gold === 630 && cnt(r.data, 'pot_w') === 2, `${who}：白水 2 瓶 ◉ 300`, r)

    // ── 3. 招魂幡（正式站：存檔金幣 → 背包）
    r = await call(uid, 'tf_buy', { p_n: 1, p_rev: r.rev })
    ok(r.ok && r.gold === 500 && r.data.gold === 130 && cnt(r.data, 'tfscroll') === 1, `${who}：招魂幡 1 張 ◉ 500`, r)
    s = await sv(uid); r = await call(uid, 'tf_buy', { p_n: 1, p_rev: s.rev })
    ok(!r.ok && r.reason === 'gold' && (await sv(uid)).data.gold === 130, `${who}：金幣不足買不了招魂幡`, r)

    // ── 4. 更名卷軸（鑽石）
    await db.query(`update public.saves set data = data || '{"dia": 1200}'::jsonb, rev = rev + 1 where user_id = $1`, [uid]); s = await sv(uid)
    r = await call(uid, 'shop_buy', { p_k: 'rename', p_n: 1, p_rev: s.rev })
    ok(r.ok && r.price === 500 && r.cur === 'dia' && r.data.dia === 700 && r.data.gold === 130 && cnt(r.data, 'rename') === 1, `${who}：更名卷軸 1 張 ◆ 500，金幣不動`, r)
    const again = await call(uid, 'shop_buy', { p_k: 'rename', p_n: 1, p_rev: s.rev })
    ok(!again.ok && again.reason === 'stale' && (await sv(uid)).data.dia === 700, `${who}：重送同一個請求不會重複扣鑽石`, again)
    s = await sv(uid); r = await call(uid, 'shop_buy', { p_k: 'rename', p_n: 2, p_rev: s.rev })
    ok(!r.ok && r.reason === 'dia' && (await sv(uid)).data.dia === 700 && cnt((await sv(uid)).data, 'rename') === 1, `${who}：鑽石不足（要 1000、有 700）整筆不成立`, r)
    for (const bad of [0, -1, 100]) { r = await call(uid, 'shop_buy', { p_k: 'rename', p_n: bad, p_rev: s.rev }); ok(!r.ok && r.reason === 'bad', `${who}：數量 ${bad} 拒絕`, r) }
}

// ── 5. 背包滿、沒有鑽石的玩家
{
    const full = mkSave({ dia: 5000, gold: 0 }); full.bag = full.bag.map((_, i) => ({ u: i + 10, k: 'w_head1' })); await setSave(P, full); let s = await sv(P)
    let r = await call(P, 'shop_buy', { p_k: 'rename', p_n: 1, p_rev: s.rev }); ok(!r.ok && r.reason === 'full' && (await sv(P)).data.dia === 5000, '背包滿：不扣鑽石', r)
    await setSave(P, mkSave({ gold: 1e6 })); s = await sv(P)
    r = await call(P, 'shop_buy', { p_k: 'rename', p_n: 1, p_rev: s.rev }); ok(!r.ok && r.reason === 'dia' && (await sv(P)).data.gold === 1e6, '沒有鑽石：有金幣也買不了更名卷軸', r)
}

// ── 6. 舊版用戶端（?v ≤ 255）自己用 300 金幣換更名卷軸：存檔檢查拿掉卷軸
{
    await setSave(P, mkSave({ gold: 1000, dia: 0 })); let s = await sv(P)
    const t = JSON.parse(JSON.stringify(s.data)); t.gold -= 300; t.bag[0] = { u: 555, k: 'rename', n: 1 }
    const r = await call(P, 'save_put', { p_data: t, p_rev: s.rev })
    const d = (await sv(P)).data
    ok(r.ok && r.fixed && cnt(d, 'rename') === 0, '用戶端自己變出的更名卷軸被拿掉', { r: { ok: r.ok, fixed: r.fixed }, rename: cnt(d, 'rename'), gold: d.gold })
    ok(d.gold >= 700, `（舊版用戶端照舊扣了自己的金幣：${d.gold}——更新提示會讓玩家換到新版）`)
    const t2 = JSON.parse(JSON.stringify(d)); t2.dia = 9999
    const r2 = await call(P, 'save_put', { p_data: t2, p_rev: (await sv(P)).rev }); ok(r2.ok && ((await sv(P)).data.dia | 0) === 0, '用戶端不能自己改鑽石', r2)
}

// ── 7. 經濟統計
ok(await econ('dia_out:shop_buy') === 1000, '鑽石支出（兩個帳號各 ◆ 500）', await econ('dia_out:shop_buy'))
ok(await econ('shop_dia', 'rename') === 2, '更名卷軸購買量 2', await econ('shop_dia', 'rename'))
ok(await econ('gold_out:tfscroll') === 1000, '招魂幡金幣回收 ◉ 1000', await econ('gold_out:tfscroll'))

console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
