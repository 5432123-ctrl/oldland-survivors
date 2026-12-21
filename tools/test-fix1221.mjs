// 2026-12-21 四項修正的自動測試（PGlite 跑正式的 schema.sql＋loot.sql，不碰任何線上資料）：
//   node tools/test-fix1221.mjs
// 1. 掉落品質：所有章節同一套 CFG.qr（普通 白～藍、困難 綠～紫、地獄 藍～紅）——用戶端表、伺服器設定、伺服器擲骰（_gear_pick）、討伐寶箱（_board_make）、討伐委託顯示（qRange）
// 2. 二轉裝備：13 個職業 × 全部裝備，伺服器 _wear_ok、loot.js wearOK、game.js canWear 三邊一致；載入存檔的 eqLegal（修正後）和伺服器 _eq_fix 一致，不再卸下合法的二轉裝備
// 3. 團本掉落的世界廣播：來源記團本首領（rb），不再寫哥布林之夜・地獄（dg／df）
import fs from 'node:fs'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 800)) } else console.log('✓ ' + msg) }
const NM = ['白', '綠', '藍', '紫', '紅', '金'], DN = ['普通', '困難', '地獄'], QR = [[0, 2], [1, 3], [2, 4]]
const cfg = (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v

// ───────── 1. 掉落品質
ok(JSON.stringify(C.qr) === JSON.stringify(QR) && JSON.stringify(cfg.qr) === JSON.stringify(QR), '用戶端與伺服器設定都有同一份品質範圍 qr', cfg.qr)
ok(L.qrBad().length === 0, '用戶端設定：每個副本的精英／王／終局王表與討伐寶箱都在範圍內', L.qrBad())
for (const id of Object.keys(C.dg)) for (let d = 0; d < 3; d++) {
    const D = cfg.dg[id], bad = []
    for (const t of ['pe', 'pk', 'pl']) { const row = (D[t] || cfg[t])[d]; row.forEach((p, q) => { if (p > 0 && q <= cfg.qmax && (q < QR[d][0] || q > QR[d][1])) bad.push(t + ' ' + NM[q]) }) }
    for (const g of D.board[d].g) if (g[3] > 0 && g[2] > 0 && g[0] <= cfg.qmax && (g[0] < QR[d][0] || g[0] > QR[d][1])) bad.push('寶箱 ' + NM[g[0]])
    const r = L.qRange(d, '', id)
    ok(!bad.length && r[0] === QR[d][0] && r[1] === QR[d][1], `伺服器設定 ${id}・${DN[d]}：掉落品質 ${NM[r[0]]}～${NM[r[1]]}（討伐委託顯示同一份）`, bad)
}
// 伺服器擲骰：把每一列放大成「一定掉」（同比例），擲 400 次，掉出來的品質必須在範圍內；王專屬池、nofb 規則照舊
for (const id of Object.keys(C.dg)) for (let d = 0; d < 3; d++) for (const [t, src] of [['pe', 'mobs'], ['pk', 'king'], ['pl', 'lord']]) {
    const D = cfg.dg[id], row = (D[t] || cfg[t])[d].map((p, q) => (q <= cfg.qmax ? p : 0)), tot = row.reduce((a, b) => a + b, 0)
    const pq = row.map((p) => (p / tot) * 100), pool = src === 'mobs' ? Object.values(D.mobs).flat() : D[src]
    const r = await db.query(`select public._gear_pick($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, 'paladin') as k from generate_series(1, 400)`, [JSON.stringify(pool), JSON.stringify(D.all), JSON.stringify(pq), JSON.stringify(cfg)])
    const qs = new Set(r.rows.map((x) => x.k).filter(Boolean).map((k) => cfg.items[k].q))
    ok([...qs].every((q) => q >= QR[d][0] && q <= QR[d][1]), `伺服器擲骰 ${id}・${DN[d]}・${t}：掉出的品質 ${[...qs].sort().map((q) => NM[q]).join('') || '（無）'}`)
}
for (const id of Object.keys(C.dg)) for (let d = 0; d < 3; d++) {
    const r = await db.query(`select public._board_make($1::jsonb, $2, 'paladin', $3::jsonb) as b from generate_series(1, 60)`, [JSON.stringify(cfg.dg[id]), d, JSON.stringify(cfg)])
    const qs = new Set(); let sum = true
    for (const { b } of r.rows) { let s = 0; for (const [k, , p] of b) { s += +p; if (cfg.items[k] && cfg.items[k].w !== undefined && !(k in cfg.val) && cfg.items[k].q !== undefined && C.dg[id].all.includes(k)) qs.add(cfg.items[k].q) } if (Math.abs(s - 100) > 0.01) sum = false }
    ok(sum && [...qs].every((q) => q >= QR[d][0] && q <= QR[d][1]), `伺服器討伐寶箱 ${id}・${DN[d]}：60 個盤面的裝備格 ${[...qs].sort().map((q) => NM[q]).join('')}，每個盤面機率合計 100%`)
}
// 範圍內的機率完全沒動（和修改前比，只有超出範圍的被拿掉）
{
    const OLD = { pe: [[10, 1, 0, 0, 0, 0], [2, 0.3, 0.05, 0, 0, 0], [0, 0, 0.1, 0, 0, 0]], kpk: [[0, 2, 1, 0.1, 0, 0], [0, 0, 2, 0.3, 0.02, 0], [0, 0, 3, 0.45, 0.05, 0]], kpl: [[0, 2, 3, 0.3, 0.02, 0], [0, 0, 5, 0.6, 0.1, 0], [0, 0, 6, 0.9, 0.15, 0]] }
    const same = (o, nw) => o.every((row, d) => row.every((p, q) => (q >= QR[d][0] && q <= QR[d][1] ? nw[d][q] === p : nw[d][q] === 0 || q > C.qmax)))
    ok(same(OLD.pe, C.pe) && same(OLD.kpk, C.dg.castle.pk) && same(OLD.kpl, C.dg.castle.pl), '範圍內的品質機率與修改前完全相同（只拿掉超出範圍的品質）')
    ok(JSON.stringify(C.dg.castle.pe) === '[[2,0.3,0.05,0,0,0],[0,0.2,0.1,0.01,0,0],[0,0,0.15,0.02,0,0]]' && JSON.stringify(C.pk) === '[[0,3,0.5,0,0,0],[0,2,1,0.1,0,0],[0,0,2,0.3,0,0]]' && JSON.stringify(C.pl) === '[[0,5,1,0,0,0],[0,0,3,0.3,0,0],[0,0,5,0.6,0.1,0]]', '本來就符合規則的表（第三章精英、前兩章王與終局王）沒有改')
}

// ───────── 2. 二轉裝備的穿戴資格
const GS = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8')
const line = (head) => { const i = GS.indexOf(head); if (i < 0) throw new Error('game.js 找不到 ' + head); return GS.slice(i, GS.indexOf('\n', i)) }
const ADV = C.job.adv, BASES = ['knight', 'mage', 'archer', 'swordsman'], ALL = [...BASES, ...Object.keys(ADV)]
const CLASSES = {}; for (const b of BASES) CLASSES[b] = { wear: C.wear[b] }; for (const k in ADV) CLASSES[k] = { base: ADV[k].base }
const ITEMS = Object.fromEntries(Object.entries(L.GEAR).map(([k, I]) => [k, I]))
const canWear = new Function('CLASSES', `${line('const bcOf = ')}\n${line('const canWear = ')}\nreturn canWear`)(CLASSES)
const srv = {}
for (const r of (await db.query(`select k, c, coalesce(public._wear_ok(k, c, $1::jsonb), false) as ok from unnest($2::text[]) k cross join unnest($3::text[]) c`, [JSON.stringify(cfg), Object.keys(ITEMS), ALL])).rows) srv[r.k + '|' + r.c] = r.ok
let diff = []
for (const k in ITEMS) for (const c of ALL) { const s = srv[k + '|' + c], w = L.wearOK(k, c), cw = canWear(ITEMS[k], c); if (s !== w || s !== cw) diff.push([k, c, s, w, cw]) }
ok(diff.length === 0, `穿戴規則三邊一致：${Object.keys(ITEMS).length} 件裝備 × ${ALL.length} 個職業（伺服器 _wear_ok＝loot.js wearOK＝game.js canWear；SQL 的 null 在 _eq_fix／_gear_pick 裡等同不能穿）`, diff.slice(0, 10))
// 載入存檔時的檢查（eqLegal）：修正前用一轉職業判斷、修正後用存檔的職業
const eqLegalCls = (src) => { const m = src.match(/function eqLegal\(\) \{[\s\S]*?const cls = ([^;]+);/); return m[1] }
const NEW = eqLegalCls(GS)
ok(/save\.cls : 'knight'/.test(NEW) && !/bcOf/.test(NEW), 'game.js eqLegal 用存檔上的職業（和伺服器 _eq_fix 相同）', NEW)
let wrongOld = [], wrongNew = [], keptBad = []
for (const c of Object.keys(ADV)) for (const k in ITEMS) {
    const legal = srv[k + '|' + c], oldKeep = canWear(ITEMS[k], ADV[c].base), newKeep = canWear(ITEMS[k], c)
    if (legal && !oldKeep) wrongOld.push(c + ':' + k)
    if (legal && !newKeep) wrongNew.push(c + ':' + k)
    if (!legal && newKeep) keptBad.push(c + ':' + k)
}
console.log(`  修正前：${wrongOld.length} 組「二轉職業 × 合法裝備」會在載入存檔時被卸下，例如 ${wrongOld.filter((x) => /k_(sword2|pal4)/.test(x)).join('、')}`)
ok(wrongOld.length > 0 && wrongNew.length === 0, `修正後：9 個二轉職業的合法裝備（武器與防具）載入存檔時一件都不卸下（修正前 ${wrongOld.length} 組會被卸下）`, wrongNew)
ok(keptBad.length === 0, '不合法的裝備照舊卸下（例如聖騎士穿闇騎士專武、一轉騎士拿二轉專用劍）', keptBad)
ok(!canWear(ITEMS.k_dk4, 'paladin') && !canWear(ITEMS.k_sword2, 'knight') && canWear(ITEMS.k_sword2, 'paladin') && canWear(ITEMS.k_body3k, 'kensei') && canWear(ITEMS.g_sword4, 'darkknight'), '抽查：闇騎士專武聖騎士不能穿、二轉專用劍一轉騎士不能拿、聖騎士可以；劍豪借穿騎士二轉鎧；二轉照樣用一轉武器')

// 伺服器：二轉職業的存檔穿著合法的二轉裝備，存檔（save_put → _eq_fix）不會被搬走；穿著不合法的仍然收回背包
{
    const P = await user('adv@example.com'); await rpc(P, 'account_bootstrap', {})
    const eq = { weapon: { k: 'k_pal4', u: 1 }, body: { k: 'k_body3k', u: 2 } }, bag = Array(C.bag).fill(null)
    const job = { knight: { lv: 50, xp: 0 }, paladin: { lv: 10, xp: 0 } }
    let r = await rpc(P, 'save_put', { p_data: { ep: 1, cls: 'paladin', job, gold: 0, bag, eq, box: [], uid: 2, gift: {}, meta: {} }, p_rev: 0 })
    let s = (await db.query(`select data from public.saves where user_id = $1`, [P])).rows[0].data
    ok(r.status === 200 && s.eq.weapon && s.eq.weapon.k === 'k_pal4' && s.eq.body && s.eq.body.k === 'k_body3k', '伺服器存檔：聖騎士穿著晨曦誓劍與誓約騎士鎧，存檔後仍在身上', { r: r.body && r.body.reason, eq: s.eq })
    r = await rpc(P, 'save_put', { p_data: { ...s, cls: 'darkknight', job: { ...job, darkknight: { lv: 1, xp: 0 } } }, p_rev: (r.body && r.body.rev) || 1 })
    s = (await db.query(`select data from public.saves where user_id = $1`, [P])).rows[0].data
    ok(!s.eq.weapon && s.bag.some((o) => o && o.k === 'k_pal4') && s.eq.body && s.eq.body.k === 'k_body3k', '伺服器存檔：換成闇騎士時，聖騎士專武收回背包（不消失），誓約騎士鎧（騎士二轉共用）留在身上', { eq: s.eq })
}

// ───────── 3. 團本掉落的世界廣播來源
{
    const SQ = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8')
    const i = SQ.indexOf('create or replace function public.raid_end('), body = SQ.slice(i, SQ.indexOf('end $$;', i))
    ok(/'src', 'raid', 'rb', r\.boss\)/.test(body) && !/'src', 'raid', 'dg'/.test(body), 'raid_end：團本掉落的廣播記 rb（團本首領），不再寫 dg／df（借用的哥布林之夜・地獄掉落池）')
    const def = (await db.query(`select prosrc from pg_proc where proname = 'raid_end'`)).rows[0].prosrc
    ok(/'rb', r\.boss/.test(def), 'PGlite 裡實際建立的 raid_end 也是新版')
    const m = GS.match(/if \(x\.kind === 'drop' && d\.src === 'raid'\) \{[\s\S]*?\n {4}\}/)
    ok(!!m && /B\.title/.test(m[0]) && GS.indexOf(m[0]) < GS.indexOf("const D = DUNGEONS.find((g) => g.id === d.dg), dn = D ?"), 'game.js bcParts：團本掉落先依團本首領顯示（舊紀錄沒有 rb 也一樣），不走副本名稱')
}

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
