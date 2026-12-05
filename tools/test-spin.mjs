// 討伐寶箱（小瑪莉）第 2／3 次轉動的自動測試（v1.0.1）：在 PGlite 裡跑正式的 schema.sql + loot.sql。
//   node tools/test-spin.mjs
// 驗證：第 2 次可用金幣或鑽石、第 3 次只能用鑽石、價格依難度、每場最多 3 次、餘額不足不扣款、
//       重送同一個請求不會重複扣款、獎勵累積到結算、dia.on 開關：'tester' 時只開放測試玩家、一般玩家維持舊規則；'all' 時所有玩家都能用。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setWallet = (uid, gold, dia) => db.query(`update public.saves set data = data || jsonb_build_object('gold', $2::numeric, 'dia', $3::numeric), rev = rev + 1 where user_id = $1`, [uid, gold, dia])
const runRow = async (id) => (await db.query(`select * from public.runs where id = $1`, [id])).rows[0]
const setDia = (v) => db.query(`update public.game_config set v = jsonb_set(v, '{dia}', $1::jsonb) where k = 'loot'`, [JSON.stringify(v)])
// 開一場、改成指定難度、打倒終局王（產生盤面與第 1 次的獎勵）
async function lordRun(uid, diff = 0) {
    const r = await call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set diff = $2, started_at = now() - interval '650 seconds' where id = $1`, [r.run, diff])
    const d = await call(uid, 'run_drop', { p_run: r.run, p_src: 'lord' })
    if (!d.ok || d.wheel == null) throw new Error('lord drop failed ' + JSON.stringify(d))
    return r.run
}
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const T = await user('tester@example.com'), P = await user('player@example.com')
for (const u of [T, P]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
await db.query(`update public.saves set data = $2 where user_id = $1`, [T, JSON.stringify(mkSave({ name: '測試員' }))])
await db.query(`update public.saves set data = $2 where user_id = $1`, [P, JSON.stringify(mkSave({ name: '玩家' }))])

ok(JSON.stringify(C.dg.goblin.spin) === '[1000,5000,10000]' && JSON.stringify(C.dg.crypt.spin) === '[1000,5000,10000]', '第 2 次金幣價格：1000／5000／10000（兩個副本相同）')
ok(JSON.stringify(C.dg.goblin.spind) === '[[5,25,50],[10,50,100]]' && JSON.stringify(C.dg.crypt.spind) === '[[5,25,50],[10,50,100]]', '鑽石價格：第 2 次 5／25／50、第 3 次 10／50／100')
ok(C.dia && C.dia.on === 'all' && C.dia.n === 2, '鑽石轉動已對所有玩家開放，付費轉動最多 2 次（總共 3 次）')

// 下面先模擬「只開放測試玩家」的設定，確認開關正確；最後一段再測 'all'
await setDia({ on: 'tester', n: 2 })

// ── dia.on = 'tester' 時，一般玩家：維持舊規則（只能用金幣再轉 1 次），舊版用戶端（不帶 p_pay）照樣可以用
{
    const run = await lordRun(P, 0); await setWallet(P, 5000, 500); let rev = (await getSave(P)).rev
    let r = await call(P, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'off', '一般玩家：鑽石轉動尚未開放', r)
    r = await call(P, 'run_respin', { p_run: run, p_rev: rev }); ok(r.ok && r.cost === 1000 && r.pay === 'gold' && r.data.gold === 4000 && r.data.dia === 500, '一般玩家：舊版呼叫（不帶付款方式）= 金幣第 2 次 ◉1000', r); rev = r.rev
    r = await call(P, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'gold' }); ok(r.ok === false && r.reason === 'limit', '一般玩家：每場最多再轉 1 次', r)
    r = await call(P, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'limit', '一般玩家：不能用鑽石轉第 3 次', r)
    ok((await getSave(P)).data.dia === 500, '一般玩家的鑽石沒有被扣')
}

// ── 測試玩家：第 2 次用鑽石、第 3 次用鑽石（普通難度）
{
    const run = await lordRun(T, 0); await setWallet(T, 100000, 4); let rev = (await getSave(T)).rev
    let r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'dia', '鑽石不足（4 < 5）→ 不能轉', r)
    ok((await getSave(T)).data.dia === 4 && (await runRow(run)).spins === 0, '鑽石不足時不扣款、不算次數')
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'bitcoin' }); ok(r.ok === false && r.reason === 'off', '不存在的付款方式', r)
    await setWallet(T, 100000, 200); rev = (await getSave(T)).rev
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' })
    ok(r.ok && r.cost === 5 && r.pay === 'dia' && r.spins === 1 && r.data.dia === 195 && r.data.gold === 100000, '第 2 次用鑽石：扣 5 顆，金幣不變', r)
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'stale', '重送同一個請求（舊版本）→ stale，不會重複扣款', r)
    rev = (await getSave(T)).rev; ok((await getSave(T)).data.dia === 195 && (await runRow(run)).spins === 1, '重送後鑽石與次數都沒變')
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'gold' }); ok(r.ok === false && r.reason === 'off', '第 3 次不能用金幣', r)
    ok((await getSave(T)).data.gold === 100000, '第 3 次用金幣被拒：金幣沒扣')
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' })
    ok(r.ok && r.cost === 10 && r.spins === 2 && r.data.dia === 185, '第 3 次用鑽石：扣 10 顆', r); rev = r.rev
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'limit', '每場最多 3 次（第 4 次拒絕）', r)
    ok((await getSave(T)).data.dia === 185, '超過次數不扣款')
    const rw = await runRow(run)
    ok(rw.loot.filter((e) => e[2] === 1).length === 1 && rw.loot.filter((e) => e[2] === 2).length === 2, '三次轉動的獎勵都記在這一場（1 次免費 + 2 次付費）', rw.loot)
    const lg = (await db.query(`select count(*)::int n from public.audit_log where action = 'dia_spin' and actor = $1`, [T])).rows[0].n
    ok(lg === 2, '鑽石轉動都有營運紀錄', lg)
    r = await call(T, 'run_settle', { p_run: run, p_rev: rev, p_t: 660, p_gold: 0, p_kills: 900, p_won: true, p_hp50: false, p_king: true, p_first: false })
    ok(r.ok && r.sum.items.filter((e) => e[2] === 2).length === 2 && r.sum.items.filter((e) => e[2] === 1).length === 1, '結算時三次的獎勵全部發放', r.sum); rev = r.rev
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'norun', '結算後不能再轉', r)
}

// ── 測試玩家：第 2 次用金幣、第 3 次用鑽石（困難、地獄的價格）
for (const [df, g2, d3] of [[1, 5000, 50], [2, 10000, 100]]) {
    const run = await lordRun(T, df); await setWallet(T, 20000, 300); let rev = (await getSave(T)).rev
    let r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'gold' })
    ok(r.ok && r.cost === g2 && r.data.gold === 20000 - g2 && r.data.dia === 300, `難度 ${df}：第 2 次金幣 ◉${g2}`, r); rev = r.rev
    r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' })
    ok(r.ok && r.cost === d3 && r.data.dia === 300 - d3, `難度 ${df}：第 3 次鑽石 ${d3}`, r); rev = r.rev
}
for (const [df, d2] of [[1, 25], [2, 50]]) {
    const run = await lordRun(T, df); await setWallet(T, 0, 300); const rev = (await getSave(T)).rev
    const r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' })
    ok(r.ok && r.cost === d2 && r.data.dia === 300 - d2, `難度 ${df}：第 2 次鑽石 ${d2}`, r)
}
// 機率：鑽石轉動和第 1 次用同一個盤面
{
    const run = await lordRun(T, 0); await setWallet(T, 0, 50); const rev = (await getSave(T)).rev
    const b0 = (await runRow(run)).board
    const r = await call(T, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' })
    const rw = await runRow(run)
    ok(r.ok && JSON.stringify(rw.board) === JSON.stringify(b0) && rw.loot.find((e) => e[2] === 2)[0] === b0[r.wheel][0], '鑽石轉動用同一個盤面，獎勵 = 停下的那一格')
}

// ── 公開設定：dia.on = 'all' 時一般玩家也能用；關閉時測試玩家也不能用
{
    await setDia({ on: 'all', n: 2 })
    const run = await lordRun(P, 0); await setWallet(P, 0, 30); let rev = (await getSave(P)).rev
    let r = await call(P, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok && r.cost === 5, '全面開放後：一般玩家第 2 次可用鑽石', r); rev = r.rev
    r = await call(P, 'run_respin', { p_run: run, p_rev: rev, p_pay: 'dia' }); ok(r.ok && r.cost === 10, '全面開放後：一般玩家第 3 次可用鑽石', r)
    await setDia(null)
    const run2 = await lordRun(T, 0); await setWallet(T, 5000, 50); rev = (await getSave(T)).rev
    r = await call(T, 'run_respin', { p_run: run2, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'off', '鑽石轉動關閉：測試玩家也不能用', r)
    r = await call(T, 'run_respin', { p_run: run2, p_rev: rev }); ok(r.ok && r.cost === 1000, '鑽石轉動關閉：金幣第 2 次照常', r); rev = r.rev
    r = await call(T, 'run_respin', { p_run: run2, p_rev: rev, p_pay: 'dia' }); ok(r.ok === false && r.reason === 'limit', '鑽石轉動關閉：沒有第 3 次', r)
    await setDia(C.dia)
}

// ── 鑽石不能由用戶端自己加；未登入不能轉
{
    const s = await getSave(T)
    const r = await call(T, 'save_put', { p_data: { ...s.data, dia: 999999 }, p_rev: s.rev })
    ok(r.ok && (r.data ? r.data.dia : (await getSave(T)).data.dia) === s.data.dia, '存檔上傳不能自己增加鑽石', r)
    const r2 = await call(null, 'run_respin', { p_run: '00000000-0000-0000-0000-000000000000', p_rev: 1, p_pay: 'dia' }); ok(r2._err, '未登入不能轉', r2)
}

console.log(`\n${n - fails} / ${n} 通過`); process.exit(fails ? 1 : 0)
