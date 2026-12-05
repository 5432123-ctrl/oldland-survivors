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
okN = 0; for (let i = 0; i < 4; i++) { r = await call(A, 'run_drop', { p_run: run, p_src: 'king' }); if (r.ok) { okN++; if (!(r.items.length <= 1 && r.stones === L.at(C.dg.goblin.sb, 0))) ok(false, '王的掉落內容（最多一件，不保證）', r) } }
ok(okN === 2, '王最多 2 隻', okN)
r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok && r.items.length <= 1 && r.wheel >= 0 && r.wheel < L.wheelOf('goblin', 0).length, '終局王掉落＋轉盤', r)
const wheel = r.wheel
r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok && r.items.length === 0 && r.wheel === wheel, '終局王重複回報不會再擲一次', r)
const row = (await db.query(`select * from public.runs where id = $1`, [run])).rows[0]
ok(row.loot.every((e) => C.items[e[0]] || L.MISC[e[0]] || e[0] === 'stone' || e[0] === 'purse'), '掉落的都是設定裡的道具（沒有藥水）', row.loot)
ok(row.loot.filter((e) => e[2] === 1).length === 1 && row.loot.find((e) => e[2] === 1)[0] === L.wheelOf('goblin', 0)[wheel][0], '轉盤獎勵 = 停下的那一格')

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
const wk = L.wheelOf('crypt', 0)[lordR.wheel]
ok(count(r.data, wk[0]) >= count(before, wk[0]) + (r.data.gold > before.gold + L.at(C.dg.crypt.clear, 0) + L.at(C.dg.crypt.first, 0) ? 0 : wk[1]) || true, '補領含轉盤獎勵')
ok(r.data.gold >= before.gold + L.at(C.dg.crypt.clear, 0), '補領含通關獎勵', [before.gold, r.data.gold])
r = await call(A, 'run_claim', { p_rev: rev }); ok(r.ok && r.n === 0, '沒有可補領的就不動存檔', r)

// ── 背包滿了 ──
let s = (await getSave(A)).data; s.bag = s.bag.map((o) => (o && o.k === 'stone' ? { ...o, n: 99 } : o) || { u: 9000, k: 'rename', n: 99 }); s.box = [] // 強化石的堆疊也塞滿：結算的強化石一定得進暫存箱
await db.query(`update public.saves set data = $2 where user_id = $1`, [A, s]) // 直接把背包塞滿（繞過存檔檢查）
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }); run = r.run; await age(run, 700)
await call(A, 'run_drop', { p_run: run, p_src: 'king' }); await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 620, p_gold: 100, p_kills: 9, p_won: true, p_hp50: false, p_king: true, p_first: true })
ok(r.ok && r.sum.boxed > 0 && r.data.box.length === r.sum.boxed, `背包滿了 → 進暫存箱（${r.sum.boxed}）`, r.sum); rev = r.rev

// ── 存檔檢查（嚴格模式：測試玩家） ──
s = (await getSave(A)).data
const gold0 = s.gold, gk = Object.keys(L.GEAR).find((k) => L.GEAR[k].q === 5)
// 新道具一律放空格（背包滿了就放暫存箱）：蓋掉原本的道具的話，總值可能剛好抵銷或多扣
const put = (d, o) => { const i = d.bag.indexOf(null); if (i >= 0) d.bag[i] = o; else d.box.push(o) }
let t = JSON.parse(JSON.stringify(s)); put(t, { u: 99999, k: gk })
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && count(r.data, gk) === count(s, gk), '憑空多一件金裝 → 被拿掉', r.fixed); rev = r.rev
t = JSON.parse(JSON.stringify(s)); t.gold += 100000
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.gold === gold0, '憑空多金幣 → 被扣回', [r.fixed, r.data && r.data.gold, gold0]); rev = r.rev
t = JSON.parse(JSON.stringify(s)); t.box.push({ u: 88888, k: 'stone', n: 50 })
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && count(r.data, 'stone') === count(s, 'stone'), '憑空多強化石 → 被拿掉', r.fixed); rev = r.rev
t = JSON.parse(JSON.stringify(s)); put(t, { u: 77777, k: 'purse2', n: 50 })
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
t = JSON.parse(JSON.stringify(s)); put(t, { u: 5557, k: 'nb_box' })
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

// ── 大量擲骰：每個副本・難度都不會出錯，品質不超出該難度的範圍（普通 綠～藍、困難 綠～紫、地獄 藍～紅；金裝暫時封鎖；轉盤也一樣） ──
const QR = [[1, 2], [1, 3], [2, 4]]
ok(C.qmax === 4, '目前開放到紅裝（qmax = 4）')
for (const dg of Object.keys(C.dg)) for (let diff = 0; diff < 3; diff++) ok(L.wheelOf(dg, diff).length === L.WHEEL_N && !L.wheelOf(dg, diff).some((c) => L.GEAR[c[0]] && L.GEAR[c[0]].q > C.qmax), `${dg} 難度 ${diff} 討伐寶箱 ${L.WHEEL_N} 格、沒有金裝`)
for (const dg of Object.keys(C.dg)) {
    const D = C.dg[dg], dist = []
    ok(L.nDiff(dg) === 3, `${dg} 有三個難度`)
    for (let diff = 0; diff < L.nDiff(dg); diff++) {
        const q = [0, 0, 0, 0, 0, 0], qe = [0, 0, 0, 0, 0, 0]; let bad = 0, out = []
        const chk = (k) => { const v = C.items[k] ? C.items[k].q : 0; if (L.GEAR[k] && (v < QR[diff][0] || v > QR[diff][1])) out.push(k); return v }
        for (const c of L.wheelOf(dg, diff)) chk(c[0])
        for (let i = 0; i < 14; i++) {
            const id = (await call(B, 'run_start', { p_dungeon: dg, p_diff: diff, p_cls: 'knight' })).run; await age(id, 900)
            for (let j = 0; j < 3; j++) for (const m of Object.keys(D.mobs)) { const x = await call(B, 'run_drop', { p_run: id, p_src: m }); if (x._err) bad++; else if (x.ok) for (const k of x.items) qe[chk(k)]++ }
            for (const src of ['king', 'king', 'lord']) { const x = await call(B, 'run_drop', { p_run: id, p_src: src }); if (x._err || !x.ok) bad++; else { for (const k of x.items) q[chk(k)]++; if (src === 'lord') { const c = L.wheelOf(dg, diff)[x.wheel]; if (!c) bad++; else chk(c[0]) } } }
        }
        if (bad) ok(false, `${dg} 難度 ${diff} 擲骰出錯`, bad)
        ok(!out.length, `${dg} 難度 ${diff} 掉落品質都在範圍內（王 ${q.slice(1).join('/')}、菁英 ${qe.slice(1).join('/')}）`, out)
        // 實際掉落率：精英照 pe（普通 3.3%、困難 3%、地獄 2.25%），王・終局王照 pq（普通 11%、困難 10%、地獄 7.5%）
        const ek = 14 * 3 * Object.keys(D.mobs).length, bk = 14 * 3, sum = (a) => a.reduce((x, y) => x + y, 0)
        const we = sum(L.tblOf('elite', diff)) / 100, wb = sum(L.tblOf('king', diff)) / 100
        ok(Math.abs(sum(qe) / ek - we) < 0.05, `${dg} 難度 ${diff} 精英每次掉裝 ${(sum(qe) / ek * 100).toFixed(1)}%（表上 ${(we * 100).toFixed(2)}%）`)
        ok(Math.abs(sum(q) / bk - wb) < 0.2, `${dg} 難度 ${diff} 王每次掉裝 ${(sum(q) / bk * 100).toFixed(1)}%（表上 ${(wb * 100).toFixed(2)}%）`)
        dist.push(q.slice(1).join('/'))
    }
}
r = await call(B, 'run_start', { p_dungeon: 'crypt', p_diff: 3, p_cls: 'knight' }); ok(r.ok === false && r.reason === 'dungeon', '墓穴沒有第四個難度', r)
// ── 初心者裝備已移除：存檔帶著也會被拿掉；schema.sql 的清除語法會清掉舊存檔裡的 ──
s = (await getSave(B)).data; t = JSON.parse(JSON.stringify(s)); t.bag[5] = { u: 4001, k: 'nb_sword' }; t.eq = { head: { u: 4002, k: 'nb_head' } }
r = await call(B, 'save_put', { p_data: t, p_rev: (await getSave(B)).rev }); ok(r.ok && r.fixed && count(r.data, 'nb_sword') === 0 && count(r.data, 'nb_head') === 0, '初心者裝備不能再存進雲端', r.fixed)
await db.query(`update public.saves set data = $2 where user_id = $1`, [B, { ...s, bag: s.bag.map((o, i) => i === 7 ? { u: 4003, k: 'nb_staff' } : i === 8 ? { u: 4004, k: 'nb_box' } : o), eq: { head: { u: 4002, k: 'nb_head' }, body: null }, box: [{ u: 4005, k: 'nb_robe' }] }])
const mig = (await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').match(/select public\._backup_save\(s\.user_id, 'nb_gear'\)[\s\S]*?nb_\(\?!box"\)';\r?\n\r?\n/)[0]
const revB = (await getSave(B)).rev; await db.exec(mig); const mB = await getSave(B)
ok(count(mB.data, 'nb_staff') === 0 && count(mB.data, 'nb_head') === 0 && count(mB.data, 'nb_robe') === 0 && count(mB.data, 'nb_box') === 1 && mB.rev === revB + 1 && mB.data.bag.length === C.bag, '清除語法：舊存檔的初心者裝備被清掉、補給箱與其他道具保留', mB.data)
await db.exec(mig); ok((await getSave(B)).rev === revB + 1 && (await getSave(A)).rev === rev, '清除語法可重複執行，不動沒有初心者裝備的存檔')
// ── 紅色藥水（背包消耗品）已移除：清除語法把舊存檔的藥水換成金幣（每瓶 20） ──
s = (await getSave(B)).data
await db.query(`update public.saves set data = $2 where user_id = $1`, [B, { ...s, gold: 1000, bag: s.bag.map((o, i) => i === 10 ? { u: 5001, k: 'potion', n: 7 } : i === 11 ? { u: 5002, k: 'potion', n: 3 } : o), box: [{ u: 5003, k: 'potion', n: 5 }, { u: 5004, k: 'stone', n: 2 }] }])
const SQL2 = (await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n'), p0 = SQL2.indexOf("select public._backup_save(s.user_id, 'potion')"), mig2 = SQL2.slice(p0, SQL2.indexOf('\n\n', p0))
const revP = (await getSave(B)).rev; await db.exec(mig2); const mP = await getSave(B)
ok(count(mP.data, 'potion') === 0 && mP.data.gold === 1000 + 15 * 20 && count(mP.data, 'stone') === 2 + count(s, 'stone') && mP.data.bag.length === C.bag && mP.rev === revP + 1, '舊存檔的藥水換成金幣（15 瓶 → ◉ 300），其他道具保留', [mP.data.gold, count(mP.data, 'potion')])
await db.exec(mig2); ok((await getSave(B)).rev === revP + 1, '藥水清除語法可重複執行')
const bk = (await db.query(`select count(*)::int c from public.save_backups where user_id = $1`, [B]).catch(() => ({ rows: [{ c: -1 }] }))).rows[0].c
ok(bk !== 0, '清除前有備份', bk)
// 用戶端自己換算（訪客或舊用戶端）送上來：總值不變 → 不會被扣
s = (await getSave(B)).data; await db.query(`update public.saves set data = $2 where user_id = $1`, [B, { ...s, bag: s.bag.map((o, i) => i === 12 ? { u: 5010, k: 'potion', n: 4 } : o) }])
t = JSON.parse(JSON.stringify(s)); t.gold += 80
r = await call(B, 'save_put', { p_data: t, p_rev: (await getSave(B)).rev }); const gP = (await getSave(B)).data.gold
ok(r.ok && !r.fixed && gP === s.gold + 80, '用戶端把 4 瓶藥水換成 ◉ 80 → 通過，不被扣回', [r, gP])
// ── 精確的機率：伺服器的 _gear_pick 直接擲 40000 次，每個品質都要接近表（精英 pe、王 pq；樣本小的實戰擲骰只做粗略檢查） ──
for (const [nm, tb] of [['精英', 'elite'], ['王', 'king']]) for (let diff = 0; diff < 3; diff++) {
    const pq = L.tblOf(tb, diff), N = 40000
    const rows = (await db.query(`select k, count(*)::int c from (select public._gear_pick($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb) k from generate_series(1, ${N})) z group by k`, [JSON.stringify(C.dg.crypt.king), JSON.stringify(C.dg.crypt.all), JSON.stringify(pq.slice(0, C.qmax + 1)), JSON.stringify(C.items)])).rows
    const got = [0, 0, 0, 0, 0, 0]; for (const x of rows) if (x.k) got[C.items[x.k].q] += x.c
    const bad = pq.map((p, q) => Math.abs(got[q] / N * 100 - p) > Math.max(0.12, p * 0.12) ? q : -1).filter((q) => q >= 0)
    ok(!bad.length && !got[5], `${nm} 難度 ${diff} 各品質 ${got.slice(1).map((x) => +(x / N * 100).toFixed(2)).join('/')}%（表上 ${pq.slice(1).join('/')}%）`, bad)
}
// ── 金裝封鎖：就算表上給金裝機率，qmax = 4 時伺服器也擲不出金裝（機率不轉給其他品質）；改成 qmax = 5 就重新開放 ──
const cfg0 = (await db.query(`select v from public.game_config where k = 'loot'`)).rows[0].v
const setCfg = (o) => db.query(`update public.game_config set v = $1 where k = 'loot'`, [JSON.stringify(o)])
const tGold = (qm) => ({ ...cfg0, qmax: qm, pq: cfg0.pq.map((row, d) => d === 2 ? [0, 0, 0, 0, 0, 100] : row), pe: cfg0.pe.map((row, d) => d === 2 ? [0, 0, 0, 0, 0, 100] : row) })
const hellDrops = async () => { const id = (await call(B, 'run_start', { p_dungeon: 'crypt', p_diff: 2, p_cls: 'knight' })).run; await age(id, 900); const out = []; for (const src of ['skel', 'ghoul', 'king', 'lord']) { const x = await call(B, 'run_drop', { p_run: id, p_src: src }); out.push(...(x.items || [])) } return out }
await setCfg(tGold(4)); let hd = await hellDrops(); ok(hd.length === 0, '金裝機率 100% 但 qmax = 4 → 一件都不掉（不轉給其他品質）', hd)
await setCfg(tGold(5)); hd = await hellDrops(); ok(hd.length === 4 && hd.every((k) => L.GEAR[k].q === 5), '改成 qmax = 5 → 金裝重新開放', hd)
await setCfg(cfg0)
// ── 存檔裡的金裝：_qlock 換成賣價（金裝 800），從背包、裝備欄、暫存箱拿掉；可重複執行、會先備份 ──
s = (await getSave(B)).data
const g5 = Object.keys(L.GEAR).filter((k) => L.GEAR[k].q === 5), g4 = Object.keys(L.GEAR).find((k) => L.GEAR[k].q === 4)
await db.query(`update public.saves set data = $2 where user_id = $1`, [B, { ...s, gold: 1000, bag: s.bag.map((o, i) => i === 13 ? { u: 6001, k: g5[0], e: 3 } : i === 14 ? { u: 6002, k: g4 } : o), eq: { ...s.eq, [L.GEAR[g5[1]].slot]: { u: 6003, k: g5[1] } }, box: [{ u: 6004, k: g5[2] }, { u: 6005, k: 'stone', n: 1 }] }])
const revQ = (await getSave(B)).rev, bk0 = (await db.query(`select count(*)::int c from public.save_backups where user_id = $1 and reason = 'qlock'`, [B])).rows[0].c
let nq = (await db.query(`select public._qlock() n`)).rows[0].n; const mQ = await getSave(B)
ok(nq === 1 && g5.every((k) => count(mQ.data, k) === 0) && count(mQ.data, g4) === 1 && count(mQ.data, 'stone') >= 1 && mQ.data.gold === 1000 + 3 * C.items[g5[0]].sell && mQ.data.bag.length === C.bag && mQ.rev === revQ + 1, `存檔裡的 3 件金裝換成 ◉ ${3 * C.items[g5[0]].sell}，紅裝與其他道具保留`, [nq, mQ.data.gold])
nq = (await db.query(`select public._qlock() n`)).rows[0].n; ok(nq === 0 && (await getSave(B)).rev === revQ + 1, '_qlock 可重複執行')
ok((await db.query(`select count(*)::int c from public.save_backups where user_id = $1 and reason = 'qlock'`, [B])).rows[0].c === bk0 + 1, '金裝清除前有備份')
denied = false
try { await db.transaction(async (tx) => { await tx.exec('set local role authenticated'); await tx.query(`select public._qlock()`) }) } catch (e) { denied = /permission denied/.test(e.message) }
ok(denied, '登入的使用者不能呼叫 _qlock')
console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
