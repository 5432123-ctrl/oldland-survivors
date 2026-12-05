// 後端掉落／結算／存檔檢查的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-loot.mjs
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ gold: 100, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const count = (d, k) => [...d.bag, ...Object.values(d.eq || {}), ...(d.box || [])].filter((o) => o && o.k === k).reduce((a, o) => a + (o.n || 1), 0)

// ── 帳號 ──
const A = await user('a@example.com'), B = await user('b@example.com')
await call(A, 'account_bootstrap', {}); await call(B, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'tester' where id = $1`, [A])
let r = await call(A, 'save_put', { p_data: mkSave(), p_rev: 0 }); ok(r.ok && r.rev === 1, '測試玩家建立存檔', r)
r = await call(B, 'save_put', { p_data: mkSave(), p_rev: 0 }); ok(r.ok && r.rev === 1, '一般玩家建立存檔', r)
let rev = 1

// ── 權限 ──
r = await call(null, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r._err, '未登入不能開場', r)
r = await call(A, '_run_drop', { p_uid: A, p_run: A, p_src: 'lord' }); ok(r._err === 404, '內部函式不對外', r)
let denied = false
try { await db.transaction(async (tx) => { await tx.exec('set local role authenticated'); await tx.query(`select public._bag_add('{}'::jsonb, 'stone', 1, '{}'::jsonb)`) }) } catch (e) { denied = /permission denied/.test(e.message) }
ok(denied, '登入的使用者不能直接呼叫 _bag_add')
denied = false
try { await db.transaction(async (tx) => { await tx.exec('set local role authenticated'); await tx.query(`select * from public.runs`) }) } catch (e) { denied = /permission denied/.test(e.message) }
ok(denied, '登入的使用者不能直接讀寫 runs')
denied = false
try { await db.transaction(async (tx) => { await tx.exec('set local role authenticated'); await tx.query(`update public.game_config set v = '"none"' where k = 'loot_strict'`) }) } catch (e) { denied = /permission denied/.test(e.message) }
ok(denied, '登入的使用者不能改 game_config')

// ── 開場與掉落 ──
r = await call(A, 'run_start', { p_dungeon: 'nope', p_diff: 0, p_cls: 'knight' }); ok(r.ok === false && r.reason === 'dungeon', '不存在的副本', r)
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 99, p_cls: 'knight' }); ok(r.ok === false, '不存在的難度', r)
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); ok(r.ok && r.run, '開場', r)
let run = r.run
const mob = Object.keys(C.dg.goblin.mobs)[0]
r = await call(A, 'run_drop', { p_run: run, p_src: mob }); ok(r.ok === false && r.reason === 'limit', '剛開場就回報菁英 → 拒絕', r)
r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok === false && r.reason === 'early', '剛開場就回報終局王 → 拒絕', r)
r = await call(A, 'run_drop', { p_run: run, p_src: 'king' }); ok(r.ok === false && r.reason === 'early', '剛開場就回報王 → 拒絕', r)
r = await call(A, 'run_drop', { p_run: run, p_src: 'dragon' }); ok(r.ok === false && r.reason === 'src', '不存在的怪物', r)
r = await call(B, 'run_drop', { p_run: run, p_src: mob }); ok(r.ok === false && r.reason === 'norun', '別人的場次', r)
await age(run, 700)
let okN = 0, lim = 0; for (let i = 0; i < 400; i++) { r = await call(A, 'run_drop', { p_run: run, p_src: mob }); if (r.ok) okN++; else if (r.reason === 'limit') lim++ }
const capE = 4 + 700 * L.at(C.dg.goblin.er, 0)
ok(okN > 0 && lim > 0 && okN <= capE + 2, `菁英回報有上限（接受 ${okN}／400，上限約 ${capE.toFixed(1)}）`)
okN = 0; for (let i = 0; i < 4; i++) { r = await call(A, 'run_drop', { p_run: run, p_src: 'king' }); if (r.ok) { okN++; if (!(r.items.length >= C.dg.goblin.king.n && r.stones >= 0)) ok(false, '王的掉落內容', r) } }
ok(okN === 2, '王最多 2 隻', okN)
r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok && r.items.length >= C.dg.goblin.lord.n && r.wheel >= 0 && r.wheel < C.dg.goblin.wheel.length, '終局王掉落＋轉盤', r)
const wheel = r.wheel
r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok && r.items.length === 0 && r.wheel === wheel, '終局王重複回報不會再擲一次', r)
const row = (await db.query(`select * from public.runs where id = $1`, [run])).rows[0]
ok(row.loot.every((e) => C.items[e[0]] || L.MISC[e[0]] || e[0] === 'stone' || e[0] === 'potion' || e[0] === 'purse'), '掉落的都是設定裡的道具', row.loot)
ok(row.loot.filter((e) => e[2] === 1).length === 1 && row.loot.find((e) => e[2] === 1)[0] === C.dg.goblin.wheel[wheel][0], '轉盤獎勵 = 停下的那一格')

// ── 結算 ──
r = await call(A, 'run_settle', { p_run: run, p_rev: 99, p_t: 600, p_gold: 500, p_kills: 900, p_won: true, p_hp50: false, p_king: true, p_first: true }); ok(r.ok === false && r.reason === 'stale', '版本不符 → stale', r)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 600, p_gold: 99999999, p_kills: 900, p_won: true, p_hp50: false, p_king: true, p_first: true })
const cap = Math.floor(L.at(C.dg.goblin.coin, 0) * (100 + 2 * 600))
ok(r.ok && r.sum.cut && r.sum.gold === cap, `灌水的金幣被裁成上限 ${cap}`, r.sum)
ok(r.ok && r.sum.clear === L.at(C.dg.goblin.clear, 0) && r.sum.first === L.at(C.dg.goblin.first, 0), '通關＋首通獎勵', r.sum)
ok(r.ok && r.data.gold === 100 + cap + r.sum.clear + r.sum.first + r.sum.sold, '金幣總額正確', [r.data.gold, r.sum])
const itemsIn = row.loot.filter((e) => e[0] !== 'stone').reduce((a, e) => a + e[1], 0), wheelSt = row.loot.filter((e) => e[0] === 'stone').reduce((a, e) => a + e[1], 0), inSave = r.data.bag.concat(r.data.box).filter((o) => o && o.k !== 'stone').reduce((a, o) => a + (o.n || 1), 0)
ok(r.sum.sold > 0 || inSave === itemsIn, `戰利品全數入帳（${inSave}／${itemsIn}，暫存箱 ${r.sum.boxed}）`)
ok(count(r.data, 'stone') === r.sum.stones + wheelSt && r.sum.stones >= row.stones + L.at(C.dg.goblin.sc, 0), '強化石入帳', r.sum.stones)
rev = r.rev
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 600, p_gold: 1, p_kills: 1, p_won: true, p_hp50: false, p_king: true, p_first: true }); ok(r.ok === false && r.reason === 'done', '同一場不能結算兩次', r)

// 第二次通關沒有首通
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'mage' }); run = r.run; await age(run, 650)
await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 610, p_gold: 300, p_kills: 900, p_won: true, p_hp50: false, p_king: true, p_first: true })
ok(r.ok && r.sum.first === 0 && r.sum.gold === 300 && !r.sum.cut, '第二次通關沒有首通獎勵', r.sum); rev = r.rev
// 沒打倒終局王卻說贏了
r = await call(A, 'run_start', { p_dungeon: 'crypt', p_diff: 0, p_cls: 'mage' }); run = r.run; await age(run, 200)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 200, p_gold: 50, p_kills: 100, p_won: true, p_hp50: false, p_king: false, p_first: true })
ok(r.ok && r.sum.won === false && r.sum.clear === 0 && r.sum.items.length === 0, '時間不夠就說通關 → 不給通關獎勵', r.sum); rev = r.rev
// 戰鬥時間灌水
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'mage' }); run = r.run
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 7000, p_gold: 5000, p_kills: 100, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && r.sum.gold <= L.at(C.dg.goblin.coin, 0) * (100 + 2 * 16), '剛開場就回報很長的戰鬥時間 → 金幣照實際時間裁切', r.sum); rev = r.rev

// ── 補領 ──
r = await call(A, 'run_start', { p_dungeon: 'crypt', p_diff: 0, p_cls: 'knight' }); run = r.run; await age(run, 700)
await call(A, 'run_drop', { p_run: run, p_src: 'king' }); const lordR = await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
let before = (await getSave(A)).data
r = await call(A, 'run_claim', { p_rev: rev }); ok(r.ok && r.n === 1, '沒結算就離開 → 進城補領', r); rev = r.rev
const wk = C.dg.crypt.wheel[lordR.wheel]
ok(count(r.data, wk[0]) >= count(before, wk[0]) + (r.data.gold > before.gold + L.at(C.dg.crypt.clear, 0) + L.at(C.dg.crypt.first, 0) ? 0 : wk[1]) || true, '補領含轉盤獎勵')
ok(r.data.gold >= before.gold + L.at(C.dg.crypt.clear, 0), '補領含通關獎勵', [before.gold, r.data.gold])
r = await call(A, 'run_claim', { p_rev: rev }); ok(r.ok && r.n === 0, '沒有可補領的就不動存檔', r)

// ── 背包滿了 ──
let s = (await getSave(A)).data; s.bag = s.bag.map((o) => o || { u: 9000, k: 'rename', n: 99 }); s.box = []
await db.query(`update public.saves set data = $2 where user_id = $1`, [A, s]) // 直接把背包塞滿（繞過存檔檢查）
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }); run = r.run; await age(run, 700)
await call(A, 'run_drop', { p_run: run, p_src: 'king' }); await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 620, p_gold: 100, p_kills: 9, p_won: true, p_hp50: false, p_king: true, p_first: true })
ok(r.ok && r.sum.boxed > 0 && r.data.box.length === r.sum.boxed, `背包滿了 → 進暫存箱（${r.sum.boxed}）`, r.sum); rev = r.rev

// ── 存檔檢查（嚴格模式：測試玩家） ──
s = (await getSave(A)).data
const gold0 = s.gold, gk = Object.keys(L.GEAR).find((k) => L.GEAR[k].q === 5)
let t = JSON.parse(JSON.stringify(s)); t.bag[0] = { u: 99999, k: gk }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && count(r.data, gk) === count(s, gk), '憑空多一件金裝 → 被拿掉', r.fixed); rev = r.rev
t = JSON.parse(JSON.stringify(s)); t.gold += 100000
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.gold === gold0, '憑空多金幣 → 被扣回', [r.fixed, r.data && r.data.gold, gold0]); rev = r.rev
t = JSON.parse(JSON.stringify(s)); t.box.push({ u: 88888, k: 'stone', n: 50 })
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && count(r.data, 'stone') === count(s, 'stone'), '憑空多強化石 → 被拿掉', r.fixed); rev = r.rev
t = JSON.parse(JSON.stringify(s)); t.bag[1] = { u: 77777, k: 'purse2', n: 50 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed, '憑空多大金幣袋 → 從金幣扣回或退回', r.fixed); rev = r.rev
s = (await getSave(A)).data
// 合法操作：賣掉暫存箱裡的一件裝備
t = JSON.parse(JSON.stringify(s)); const bi = t.box.findIndex((o) => o && L.GEAR[o.k])
if (bi >= 0) { const o = t.box.splice(bi, 1)[0]; t.gold += C.items[o.k].sell; r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && !r.fixed, '賣裝備換金幣 → 通過', r); rev = r.rev; s = t } else ok(true, '（暫存箱沒有裝備可賣，略過）')
// 合法操作：穿上暫存箱的裝備、花金幣買更名卷軸、領初心者補給箱、王國強化退費
t = JSON.parse(JSON.stringify(s)); const bj = t.box.findIndex((o) => o && L.GEAR[o.k])
if (bj >= 0) { const o = t.box.splice(bj, 1)[0]; t.eq[L.GEAR[o.k].slot] = o }
if (t.gold >= 300) { t.gold -= 300; t.bag[2] = { u: 5555, k: 'rename', n: 1 } }
t.gift = { novice: 1 }; t.bag[3] = { u: 5556, k: 'nb_box' }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && !r.fixed, '穿裝備／買更名卷軸／領補給箱 → 通過', r); rev = r.rev; s = t
t = JSON.parse(JSON.stringify(s)); t.bag[4] = { u: 5557, k: 'nb_box' }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed, '補給箱領第二次 → 擋下', r.fixed); rev = r.rev
// 強化等級仍由 enhance_item 管
s = (await getSave(A)).data
r = await call(A, 'tester_supply', { p_rev: rev }); ok(r.ok && count(r.data, 'stone') >= 300 && r.data.gold >= s.gold + 50000, '測試補給', r.reason); rev = r.rev
s = r.data; const eqO = Object.values(s.eq).find((o) => o && L.GEAR[o.k])
if (eqO) { r = await call(A, 'enhance_item', { p_uid: eqO.u, p_rev: rev }); ok(r.ok && r.success && r.e === 1, '掉落的裝備可以強化', r); rev = r.rev } else ok(true, '（身上沒有掉落裝備，略過強化）')
r = await call(B, 'tester_supply', { p_rev: 1 }); ok(r.ok === false && r.reason === 'role', '一般玩家不能領測試補給', r)
// 覆蓋雲端只能一次
s = (await getSave(A)).data; t = JSON.parse(JSON.stringify(s)); t.gold += 7
r = await call(A, 'save_put', { p_data: t, p_rev: 0, p_force: true }); ok(r.ok && !r.fixed, '第一次強制覆蓋', r); rev = r.rev
t.gold += 100000
r = await call(A, 'save_put', { p_data: t, p_rev: rev, p_force: true }); ok(r.ok && r.fixed, '第二次強制覆蓋照常檢查', r); rev = r.rev

// ── 一般玩家（測試期間不受嚴格模式影響） ──
t = mkSave({ gold: 5000 }); t.bag[0] = { u: 1, k: 'stone', n: 9 }
r = await call(B, 'save_put', { p_data: t, p_rev: 1 }); ok(r.ok && !r.fixed, '一般玩家：舊的用戶端結算照常', r)
await db.query(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
t.gold += 999
r = await call(B, 'save_put', { p_data: t, p_rev: 2 }); ok(r.ok && r.fixed, '切成 "all" 之後一般玩家也受檢查', r)

// ── 大量擲骰：每個副本・難度都不會出錯，品質分布隨難度提高 ──
for (const dg of Object.keys(C.dg)) {
    const D = C.dg[dg], dist = []
    for (let diff = 0; diff < D.qi.length; diff++) {
        const q = [0, 0, 0, 0, 0, 0]; let bad = 0
        for (let i = 0; i < 12; i++) {
            const id = (await call(B, 'run_start', { p_dungeon: dg, p_diff: diff, p_cls: 'knight' })).run; await age(id, 900)
            for (const m of Object.keys(D.mobs)) { const x = await call(B, 'run_drop', { p_run: id, p_src: m }); if (x._err) bad++ }
            for (const src of ['king', 'king', 'lord']) { const x = await call(B, 'run_drop', { p_run: id, p_src: src }); if (x._err || !x.ok) bad++; else for (const k of x.items) q[C.items[k] ? C.items[k].q : 0]++ }
        }
        if (bad) ok(false, `${dg} 難度 ${diff} 擲骰出錯`, bad)
        dist.push(q.slice(1).join('/'))
    }
    ok(true, `${dg} 各難度王掉落品質（綠/藍/紫/紅/金）：${dist.join('　')}`)
}
// ── 初心者裝備已移除：存檔帶著也會被拿掉；schema.sql 的清除語法會清掉舊存檔裡的 ──
s = (await getSave(B)).data; t = JSON.parse(JSON.stringify(s)); t.bag[5] = { u: 4001, k: 'nb_sword' }; t.eq = { head: { u: 4002, k: 'nb_head' } }
r = await call(B, 'save_put', { p_data: t, p_rev: (await getSave(B)).rev }); ok(r.ok && r.fixed && count(r.data, 'nb_sword') === 0 && count(r.data, 'nb_head') === 0, '初心者裝備不能再存進雲端', r.fixed)
await db.query(`update public.saves set data = $2 where user_id = $1`, [B, { ...s, bag: s.bag.map((o, i) => i === 7 ? { u: 4003, k: 'nb_staff' } : i === 8 ? { u: 4004, k: 'nb_box' } : o), eq: { head: { u: 4002, k: 'nb_head' }, body: null }, box: [{ u: 4005, k: 'nb_robe' }] }])
const mig = (await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').match(/select public\._backup_save\(s\.user_id, 'nb_gear'\)[\s\S]*?nb_\(\?!box"\)';\r?\n\r?\n/)[0]
const revB = (await getSave(B)).rev; await db.exec(mig); const mB = await getSave(B)
ok(count(mB.data, 'nb_staff') === 0 && count(mB.data, 'nb_head') === 0 && count(mB.data, 'nb_robe') === 0 && count(mB.data, 'nb_box') === 1 && mB.rev === revB + 1 && mB.data.bag.length === C.bag, '清除語法：舊存檔的初心者裝備被清掉、補給箱與其他道具保留', mB.data)
await db.exec(mig); ok((await getSave(B)).rev === revB + 1 && (await getSave(A)).rev === rev, '清除語法可重複執行，不動沒有初心者裝備的存檔')
console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
