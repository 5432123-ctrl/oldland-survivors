// 治癒藥水的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql + loot-beta.sql（測試設定）。
//   node tools/test-potion.mjs
// 驗證：批量購買（價格、堆疊、背包滿、金幣不足、數量上限）、訪客與 Google 帳號同一套規則、save_put 變不出藥水、
//       結算時扣除（通關／陣亡／撤退）、重複結算不重複扣、途中回報＋補領（重新整理、換裝置）不會復原、
//       回報超過持有量只扣到持有量、倉庫存取、經濟統計（購買量、消耗量、金幣支出）、舊版用戶端（不帶新參數）照常運作。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG
const { db, rpc, user, anon } = await boot({ beta: true })
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const bagOf = (items) => { const b = items.slice(); while (b.length < C.bag) b.push(null); return b }
const mkSave = (o = {}) => ({ ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: { novice: 1 }, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const whCnt = (d, k) => (d.wh || []).reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const econ = async (m, dim = '') => +((await db.query(`select coalesce(sum(v), 0) v from public.econ_daily where m = $1 and dim = $2`, [m, dim])).rows[0].v)
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])

await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const T = await user('tester@example.com'), G = await anon(), P = await user('player@example.com')
for (const u of [T, G, P]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'tester' where id in ($1, $2)`, [T, G]) // 測試期間藥水設定只在 loot_beta（測試玩家／GM）

// ── 設定
const PT = C.pot
ok(PT && PT.cd === 1 && JSON.stringify(PT.list) === '["pot_r","pot_o","pot_w"]', '三種藥水共用 1 秒冷卻', PT)
ok(PT.heal.pot_r === 5 && PT.heal.pot_o === 10 && PT.heal.pot_w === 20 && PT.buy.pot_r === 20 && PT.buy.pot_o === 60 && PT.buy.pot_w === 180, '恢復 5／10／20、價格 20／60／180（使用者指定的初步數值）')
ok(PT.buy.pot_r / PT.heal.pot_r < PT.buy.pot_o / PT.heal.pot_o && PT.buy.pot_o / PT.heal.pot_o < PT.buy.pot_w / PT.heal.pot_w, '越高階的藥水，每點生命越貴')
ok(PT.list.every((k) => !(k in C.val) && C.stack[k] === 999 && C.items[k] && !('sell' in C.items[k]) && L.MISC[k]), '藥水是受管制的可堆疊道具（不在 val、沒有賣價）')

// ── 購買
for (const [who, uid] of [['Google 帳號', T], ['訪客帳號', G]]) {
    await setSave(uid, mkSave({ gold: 10000 })); let s = await getSave(uid)
    let r = await call(uid, 'shop_buy', { p_k: 'pot_r', p_n: 30, p_rev: s.rev })
    ok(r.ok && r.price === 600 && r.n === 30 && r.data.gold === 9400 && cnt(r.data, 'pot_r') === 30, `${who}：買 30 瓶紅水，扣 600 金幣`, r)
    const again = await call(uid, 'shop_buy', { p_k: 'pot_r', p_n: 30, p_rev: s.rev })
    ok(again.ok === false && again.reason === 'stale' && cnt((await getSave(uid)).data, 'pot_r') === 30, `${who}：重送同一個請求不會重複購買`, again)
    r = await call(uid, 'shop_buy', { p_k: 'pot_w', p_n: 10, p_rev: r.rev })
    ok(r.ok && r.price === 1800 && r.data.gold === 7600 && cnt(r.data, 'pot_w') === 10, `${who}：買 10 瓶白水，扣 1800 金幣`, r)
    r = await call(uid, 'shop_buy', { p_k: 'pot_o', p_n: 200, p_rev: r.rev })
    ok(r.ok === false && r.reason === 'gold', `${who}：金幣不足不能買`, r)
    s = await getSave(uid); ok(s.data.gold === 7600 && cnt(s.data, 'pot_o') === 0, `${who}：被拒絕時存檔沒變`)
}
{
    await setSave(T, mkSave({ gold: 1e6 })); let s = await getSave(T)
    let r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 0, p_rev: s.rev }); ok(r.ok === false && r.reason === 'bad', '數量 0 不行', r)
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 1000, p_rev: s.rev }); ok(r.ok === false && r.reason === 'bad', '一次超過 999 瓶不行', r)
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: -5, p_rev: s.rev }); ok(r.ok === false && r.reason === 'bad', '負數不行', r)
    r = await call(T, 'shop_buy', { p_k: 'stone', p_n: 5, p_rev: s.rev }); ok(r.ok === false && r.reason === 'noitem', '不賣的東西不能買', r)
    r = await call(T, 'shop_buy', { p_k: 'w_sword1', p_n: 2, p_rev: s.rev }); ok(r.ok === false && r.reason === 'bad', '裝備一次只能買一件', r)
    r = await call(T, 'shop_buy', { p_k: 'w_sword1', p_rev: s.rev }); ok(r.ok && r.data.bag[0].k === 'w_sword1', '舊版呼叫方式（不帶 p_n）照常買裝備', r)
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 999, p_rev: r.rev }); ok(r.ok && cnt(r.data, 'pot_r') === 999, '一次買 999 瓶：一格放滿')
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 500, p_rev: r.rev }); ok(r.ok && cnt(r.data, 'pot_r') === 1499 && r.data.bag.filter((o) => o && o.k === 'pot_r').length === 2, '再買 500 瓶：開第二格')
    // 背包滿
    const full = bagOf([{ u: 1, k: 'pot_r', n: 990 }]).map((o, i) => o || { u: i + 10, k: 'w_head1' })
    await setSave(T, mkSave({ gold: 1e6, uid: 100, bag: full })); s = await getSave(T)
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 10, p_rev: s.rev }); ok(r.ok === false && r.reason === 'full', '背包只剩 9 瓶的空間：買 10 瓶整筆不成立', r)
    r = await call(T, 'shop_buy', { p_k: 'pot_r', p_n: 9, p_rev: s.rev }); ok(r.ok && cnt(r.data, 'pot_r') === 999 && r.data.box.length === 0, '買 9 瓶剛好補滿堆疊（不進暫存箱）', r)
    r = await call(T, 'shop_buy', { p_k: 'pot_o', p_n: 1, p_rev: r.rev }); ok(r.ok === false && r.reason === 'full', '沒有空格：不能買別種藥水', r)
}
// 一般玩家（測試期間用正式設定 loot，還沒有藥水）
{
    await setSave(P, mkSave({ gold: 5000 })); const s = await getSave(P)
    const r = await call(P, 'shop_buy', { p_k: 'pot_r', p_n: 5, p_rev: s.rev }); ok(r.ok === false && r.reason === 'noitem', '公開前：一般玩家（正式設定）買不到藥水', r)
}
// ── save_put 變不出藥水（嚴格模式）
{
    await setSave(T, mkSave({ gold: 1000, uid: 5, bag: bagOf([{ u: 1, k: 'pot_r', n: 10 }]) })); let s = await getSave(T)
    let r = await call(T, 'save_put', { p_data: mkSave({ gold: 1000, uid: 5, bag: bagOf([{ u: 1, k: 'pot_r', n: 500 }, { u: 2, k: 'pot_w', n: 50 }]) }), p_rev: s.rev })
    s = await getSave(T); ok(r.ok && r.fixed && cnt(s.data, 'pot_r') === 10 && cnt(s.data, 'pot_w') === 0 && s.data.gold === 1000, '用戶端把藥水改多：伺服器改回原本的數量', r)
    r = await call(T, 'save_put', { p_data: mkSave({ gold: 0, uid: 5, bag: bagOf([{ u: 1, k: 'pot_r', n: 60 }]) }), p_rev: s.rev })
    s = await getSave(T); ok(cnt(s.data, 'pot_r') === 10, '也不能用金幣在用戶端「換」藥水（只能走 shop_buy）', s.data.gold)
}
// ── 結算扣除
const startRun = async (uid, diff = 0) => (await call(uid, 'run_start', { p_dungeon: 'goblin', p_diff: diff, p_cls: 'knight' })).run
const settle = async (uid, run, o = {}) => call(uid, 'run_settle', { p_run: run, p_rev: (await getSave(uid)).rev, p_t: 300, p_gold: 200, p_kills: 500, p_won: false, p_hp50: false, p_king: false, p_first: false, ...o })
for (const [who, uid] of [['Google 帳號', T], ['訪客帳號', G]]) {
    await setSave(uid, mkSave({ gold: 0, uid: 9, bag: bagOf([{ u: 1, k: 'pot_r', n: 40 }, { u: 2, k: 'pot_o', n: 10 }, { u: 3, k: 'pot_w', n: 5 }]) }))
    let run = await startRun(uid); await age(run, 320)
    let r = await settle(uid, run, { p_pots: { pot_r: 12, pot_o: 3, pot_w: 0 } })
    ok(r.ok && cnt(r.data, 'pot_r') === 28 && cnt(r.data, 'pot_o') === 7 && cnt(r.data, 'pot_w') === 5 && r.data.gold === 200, `${who}：陣亡／撤退結算扣掉用掉的藥水（紅 12、橙 3），沒用的完整保留`, r.sum)
    ok(r.sum.pots.pot_r === 12 && r.sum.pots.pot_o === 3 && !('pot_w' in r.sum.pots) && r.sum.potgold === 12 * 20 + 3 * 60, `${who}：結算摘要列出消耗與等值金幣`, r.sum)
    const dup = await settle(uid, run, { p_pots: { pot_r: 12, pot_o: 3 } })
    ok(dup.ok === false && dup.reason === 'done' && cnt((await getSave(uid)).data, 'pot_r') === 28, `${who}：同一場重複結算不會再扣一次`, dup)
    // 回報超過持有量
    run = await startRun(uid); await age(run, 320)
    r = await settle(uid, run, { p_pots: { pot_r: 5000, pot_w: -3, pot_x: 9, stone: 4 } })
    ok(r.ok && cnt(r.data, 'pot_r') === 0 && cnt(r.data, 'pot_o') === 7 && cnt(r.data, 'pot_w') === 5 && r.sum.pots.pot_r === 28, `${who}：回報超過持有量只扣到 0；負數、不存在的藥水、其他道具都不理會`, r.sum)
    // 舊版用戶端（不帶 p_pots）
    run = await startRun(uid); await age(run, 320)
    const a = { p_run: run, p_rev: (await getSave(uid)).rev, p_t: 300, p_gold: 10, p_kills: 50, p_won: false, p_hp50: false, p_king: false, p_first: false }
    r = await call(uid, 'run_settle', a); ok(r.ok && cnt(r.data, 'pot_o') === 7, `${who}：舊版用戶端（不帶 p_pots）照常結算，不扣藥水`, r)
}
// ── 通關結算也扣
{
    await setSave(T, mkSave({ gold: 0, uid: 9, bag: bagOf([{ u: 1, k: 'pot_w', n: 20 }]) }))
    const run = await startRun(T); await age(run, 700)
    await call(T, 'run_drop', { p_run: run, p_src: 'lord' })
    const r = await settle(T, run, { p_won: true, p_t: 640, p_first: true, p_pots: { pot_w: 6 } })
    ok(r.ok && r.sum.won && cnt(r.data, 'pot_w') === 14, '通關結算：扣掉用掉的白水', r.sum)
}
// ── 重新整理／關掉網頁：途中回報＋補領
{
    await setSave(T, mkSave({ gold: 0, uid: 9, bag: bagOf([{ u: 1, k: 'pot_r', n: 50 }]) }))
    let run = await startRun(T); await age(run, 200)
    let r = await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pots: { pot_r: 8 } }); ok(r.ok, '掉落請求順便回報已用掉 8 瓶', r)
    r = await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pots: { pot_r: 3 } })
    ok((await db.query(`select pots from public.runs where id = $1`, [run])).rows[0].pots.pot_r === 8, '回報的數量只會變多（較小的值不會蓋掉）')
    r = await call(T, 'run_drop', { p_run: run, p_src: 'warrior' }); ok(!r._err && (await db.query(`select pots from public.runs where id = $1`, [run])).rows[0].pots.pot_r === 8, '舊版用戶端（不帶 p_pots）的掉落請求照常運作')
    // 玩家直接關掉網頁、清掉本機紀錄：下次進城補領
    r = await call(T, 'run_claim', { p_rev: (await getSave(T)).rev })
    ok(r.ok && r.n === 1 && cnt(r.data, 'pot_r') === 42, '沒有結算就離開：補領時照途中回報的數量扣（不會復原）', r)
    r = await call(T, 'run_claim', { p_rev: (await getSave(T)).rev }); ok(r.ok && r.n === 0 && cnt((await getSave(T)).data, 'pot_r') === 42, '再補領一次不會重複扣')
    // 途中回報 8、結算回報 15 → 取較大值，只扣一次
    run = await startRun(T); await age(run, 320)
    await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pots: { pot_r: 8 } })
    r = await settle(T, run, { p_pots: { pot_r: 15 } }); ok(r.ok && cnt(r.data, 'pot_r') === 27, '途中回報 8、結算回報 15：扣 15（不是 23）', r.sum)
    // 結算回報比途中少（改過的用戶端想少報）→ 至少扣途中回報的
    run = await startRun(T); await age(run, 320)
    await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pots: { pot_r: 10 } })
    r = await settle(T, run, { p_pots: { pot_r: 0 } }); ok(r.ok && cnt(r.data, 'pot_r') === 17, '結算時少報：至少扣途中回報過的數量', r.sum)
    // 只喝了水、沒有打倒任何精英就離開：途中沒有回報 → 這場什麼都沒記錄（藥水靠用戶端檢查點補結算，見 game.js ckRecover）
    const other = await startRun(G); r = await call(G, 'run_drop', { p_run: run, p_src: 'warrior', p_pots: { pot_r: 99 } })
    ok((await db.query(`select pots from public.runs where id = $1`, [other])).rows[0].pots === null, '不能替別人的場次回報')
}
// ── 倉庫
{
    await setSave(T, mkSave({ gold: 0, uid: 9, bag: bagOf([{ u: 1, k: 'pot_r', n: 300 }, { u: 2, k: 'pot_w', n: 20 }]) }))
    let r = await call(T, 'wh_move', { p_dir: 'in', p_uids: [1, 2], p_rev: (await getSave(T)).rev })
    ok(r.ok && whCnt(r.data, 'pot_r') === 300 && whCnt(r.data, 'pot_w') === 20 && cnt(r.data, 'pot_r') === 0, '藥水可以存進倉庫', r)
    // 倉庫裡的藥水不會被結算扣到（沒帶在身上）
    const run = await startRun(T); await age(run, 320)
    r = await settle(T, run, { p_pots: { pot_r: 50 } }); ok(r.ok && whCnt(r.data, 'pot_r') === 300 && !r.sum.pots.pot_r, '放在倉庫的藥水沒帶出征：不會被扣', r.sum)
    const wu = r.data.wh.find((o) => o.k === 'pot_r').u
    r = await call(T, 'wh_move', { p_dir: 'out', p_uids: [wu], p_rev: r.rev }); ok(r.ok && cnt(r.data, 'pot_r') === 300, '從倉庫取出')
}
// ── 經濟統計
{
    const buyR = await econ('pot_buy:pot_r'), goldOut = await econ('gold_out:potion'), useR = await econ('pot_use:pot_r', 'goblin@0'), pg = await econ('pot_gold', 'goblin@0')
    ok(buyR === 30 + 30 + 999 + 500 + 9 && goldOut > 0, `經濟統計：藥水購買量（紅 ${buyR} 瓶）與金幣支出（◉ ${goldOut}）`)
    ok(useR > 0 && pg > 0, `經濟統計：各副本・難度的藥水消耗量（goblin@0 紅 ${useR} 瓶，等值 ◉ ${pg}）`)
}
console.log(fails ? `\n✗ ${fails} / ${n} 失敗` : `\n✓ 全部 ${n} 項通過`)
process.exit(fails ? 1 : 0)
