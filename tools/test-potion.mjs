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
await db.query(`update public.game_config set v = '{"on":{"prod":"all","beta":"off"}}' where k = 'potdrop'`) // 隨機藥水預設停用（test-potsrc.mjs）；這支打開開關，驗證原本的機制還是好的
const PT = C.pot
ok(PT && PT.cd === 1 && JSON.stringify(PT.list) === '["pot_r","pot_o","pot_w"]', '三種藥水共用 1 秒冷卻', PT)
ok(PT.heal.pot_r === 5 && PT.heal.pot_o === 10 && PT.heal.pot_w === 20 && PT.buy.pot_r === 20 && PT.buy.pot_o === 50 && PT.buy.pot_w === 150, '恢復 5／10／20、價格 20／50／150（使用者 2026-12-18 指定）')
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
    ok(r.ok && r.price === 1500 && r.data.gold === 7900 && cnt(r.data, 'pot_w') === 10, `${who}：買 10 瓶白水，扣 1500 金幣`, r)
    r = await call(uid, 'shop_buy', { p_k: 'pot_o', p_n: 200, p_rev: r.rev })
    ok(r.ok === false && r.reason === 'gold', `${who}：金幣不足不能買`, r)
    s = await getSave(uid); ok(s.data.gold === 7900 && cnt(s.data, 'pot_o') === 0, `${who}：被拒絕時存檔沒變`)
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
// 一般玩家（v1.1.0 公開後：正式設定 loot 也有藥水）
{
    await setSave(P, mkSave({ gold: 5000 })); const s = await getSave(P)
    const r = await call(P, 'shop_buy', { p_k: 'pot_r', p_n: 5, p_rev: s.rev }); ok(r.ok && cnt(r.data, 'pot_r') === 5, '公開後：一般玩家（正式設定）買得到藥水', r)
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
    ok(r.sum.pots.pot_r === 12 && r.sum.pots.pot_o === 3 && !('pot_w' in r.sum.pots) && r.sum.potgold === 12 * 20 + 3 * 50, `${who}：結算摘要列出消耗與等值金幣`, r.sum)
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
// ── 菁英掉落的治癒藥水（伺服器擲骰；撿到才算；撿到的先抵用掉的）
{
    const D = PT.drop
    ok(JSON.stringify(D) === '[["pot_r",0.35,3],["pot_o",0.2,2],["pot_w",0.05,1]]', '掉落表：紅 35%×3、橙 20%×2、白 5%×1、不掉 40%', D)
    const cntK = { pot_r: 0, pot_o: 0, pot_w: 0, none: 0 }, bad = []; let N = 0, sumOk = true
    for (let i = 0; i < 100; i++) {
        const run = await startRun(T); await age(run, 700); const got = { pot_r: 0, pot_o: 0, pot_w: 0 }
        for (let j = 0; j < 4; j++) {
            const r = await call(T, 'run_drop', { p_run: run, p_src: 'warrior' }); if (!r.ok) { bad.push(r); continue }
            N++; if (r.pot) { cntK[r.pot[0]]++; got[r.pot[0]] += r.pot[1]; if (r.pot[1] !== { pot_r: 3, pot_o: 2, pot_w: 1 }[r.pot[0]]) bad.push(r.pot) } else cntK.none++
        }
        const pd = (await db.query(`select pdrop from public.runs where id = $1`, [run])).rows[0].pdrop || {}
        if (['pot_r', 'pot_o', 'pot_w'].some((k) => (pd[k] | 0) !== got[k])) sumOk = false
        await db.query(`update public.runs set settled_at = now() where id = $1`, [run])
    }
    const f = (k) => cntK[k] / N
    ok(N === 400 && !bad.length, '精英掉落 400 次都成功，瓶數照表（紅 3、橙 2、白 1）', { N, bad: bad.slice(0, 3) })
    ok(Math.abs(f('pot_r') - 0.35) < 0.07 && Math.abs(f('pot_o') - 0.2) < 0.06 && Math.abs(f('pot_w') - 0.05) < 0.035 && Math.abs(f('none') - 0.4) < 0.07, `機率接近設定（紅 ${(f('pot_r') * 100).toFixed(0)}%、橙 ${(f('pot_o') * 100).toFixed(0)}%、白 ${(f('pot_w') * 100).toFixed(0)}%、不掉 ${(f('none') * 100).toFixed(0)}%）`, cntK)
    ok(sumOk, '伺服器把每次擲出的藥水累計在 runs.pdrop')
    let run = await startRun(T); await age(run, 700)
    let r = await call(T, 'run_drop', { p_run: run, p_src: 'lord' }); ok(r.ok && r.pot == null, '王／終局王不掉藥水（只有精英）', r)
    // 正式設定（一般玩家）公開後也有 pot.drop：精英會掉藥水
    await setSave(P, mkSave({})); const pr = await startRun(P); await age(pr, 700)
    let any = false; for (let j = 0; j < 12; j++) { r = await call(P, 'run_drop', { p_run: pr, p_src: 'warrior' }); if (r.pot) any = true }
    ok(any, '公開後：正式設定（一般玩家）的精英也會掉藥水')
    const setDrop = (id, pd) => db.query(`update public.runs set pdrop = $2 where id = $1`, [id, JSON.stringify(pd)])
    for (const [who, uid] of [['Google 帳號', T], ['訪客帳號', G]]) {
        // 撿到比用掉多：多的放進背包；回報超過伺服器擲出的只算到擲出的量；沒掉過的不算
        await setSave(uid, mkSave({ gold: 0, uid: 9, bag: bagOf([{ u: 1, k: 'pot_r', n: 10 }]) }))
        run = await startRun(uid); await age(run, 320); await setDrop(run, { pot_r: 6, pot_o: 2 })
        r = await settle(uid, run, { p_pots: { pot_r: 2 }, p_pgot: { pot_r: 9, pot_o: 2, pot_w: 5 } })
        ok(r.ok && cnt(r.data, 'pot_r') === 14 && cnt(r.data, 'pot_o') === 2 && cnt(r.data, 'pot_w') === 0 && r.sum.potgold === 0, `${who}：撿到紅 6（回報 9 只算 6）、喝 2 → 背包紅 +4、橙 +2；沒掉過的白水回報不算`, r.sum)
        ok(r.sum.pgot.pot_r === 6 && r.sum.pgot.pot_o === 2 && r.sum.pkeep.pot_r === 4 && !Object.keys(r.sum.pots).length, `${who}：結算摘要列出撿到與帶回的藥水`, r.sum)
        const dup = await settle(uid, run, { p_pots: { pot_r: 2 }, p_pgot: { pot_r: 6, pot_o: 2 } })
        ok(dup.ok === false && cnt((await getSave(uid)).data, 'pot_r') === 14, `${who}：重複結算不會再給一次`, dup)
        // 用掉比撿到多：差額從背包扣，只有差額算金幣成本
        run = await startRun(uid); await age(run, 320); await setDrop(run, { pot_r: 3 })
        r = await settle(uid, run, { p_pots: { pot_r: 10 }, p_pgot: { pot_r: 3 } })
        ok(r.ok && cnt(r.data, 'pot_r') === 7 && r.sum.pots.pot_r === 7 && r.sum.potgold === 7 * 20, `${who}：撿到 3、喝 10 → 背包扣 7（藥水成本只算 7 瓶）`, r.sum)
        // 掉了但沒撿（沒回報）：不給
        run = await startRun(uid); await age(run, 320); await setDrop(run, { pot_r: 3, pot_w: 1 })
        r = await settle(uid, run, {}); ok(r.ok && cnt(r.data, 'pot_r') === 7 && cnt(r.data, 'pot_w') === 0, `${who}：掉了但沒撿到的藥水不會帶回`, r.sum)
    }
    // 途中回報撿到的（掉落請求順便帶）＋關掉網頁 → 補領照給，且只給一次；不能替別人回報
    await setSave(T, mkSave({ gold: 0, uid: 9, bag: bagOf([]) }))
    run = await startRun(T); await age(run, 320); await setDrop(run, { pot_o: 4 })
    await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pgot: { pot_o: 4 }, p_pots: { pot_o: 1 } })
    await call(T, 'run_drop', { p_run: run, p_src: 'warrior', p_pgot: { pot_o: 1 } })
    ok((await db.query(`select pgot from public.runs where id = $1`, [run])).rows[0].pgot.pot_o === 4, '途中回報撿到的數量只會變多')
    const other = await startRun(G); await call(G, 'run_drop', { p_run: run, p_src: 'warrior', p_pgot: { pot_o: 99 } })
    ok((await db.query(`select pgot from public.runs where id = $1`, [run])).rows[0].pgot.pot_o === 4 && (await db.query(`select pgot from public.runs where id = $1`, [other])).rows[0].pgot === null, '不能替別人的場次回報撿到的藥水')
    await db.query(`update public.runs set settled_at = now() where user_id = $1 and id <> $2 and settled_at is null`, [T, run])
    r = await call(T, 'run_claim', { p_rev: (await getSave(T)).rev })
    const pd2 = (await db.query(`select pdrop from public.runs where id = $1`, [run])).rows[0].pdrop.pot_o
    ok(r.ok && r.n === 1 && cnt(r.data, 'pot_o') === Math.min(4, pd2) - 1, `沒結算就離開：補領時照途中回報（撿到 4、喝 1）帶回 ${Math.min(4, pd2) - 1} 瓶`, r)
    r = await call(T, 'run_claim', { p_rev: (await getSave(T)).rev }); ok(r.ok && r.n === 0, '再補領一次不會重複給')
    ok(await econ('pot_got:pot_r', 'goblin@0') >= 12, '經濟統計：各副本・難度撿到的藥水（pot_got）')
}
// ── 初心者禮包：附送 pot.gift 的治癒藥水（v1.18.1：紅 3000・橙 500・白 200；每格最多 999 瓶，分成好幾格；第一次領的那次存檔才放行），領過不能清掉標記重領
// T-I09 起停發（改由新手階段禮包，見 tools/test-nbpack.mjs）：設定 loot.pot.gift 已移除。下面在「設定還有 pot.gift 的過渡期」（Beta 階段、內測服正式切換前）驗證舊規則，最後驗證停發後的行為。
{
    const G0 = { pot_r: 3000, pot_o: 500, pot_w: 200 }
    ok(!PT.gift, 'T-I09：用戶端設定已不含初心者禮包藥水（改由新手階段禮包分階段發放）', PT.gift)
    await db.query(`update public.game_config set v = jsonb_set(v, '{pot,gift}', $1::jsonb) where k in ('loot', 'loot_beta')`, [JSON.stringify(G0)]) // 過渡期
    const fresh = { ep: 1, gold: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }
    const split = (k, n, u0) => { const r = []; for (let m = n, i = 0; m > 0; m -= 999, i++) r.push({ u: u0 + i, k, n: Math.min(m, 999) }); return r }
    const gifted = (r, o = 500, w = 200) => ({ ...fresh, uid: 40, gift: { novice: 1 }, bag: bagOf([{ u: 1, k: 'nb_box' }, ...split('pot_r', r, 2), ...split('pot_o', o, 20), ...split('pot_w', w, 30)]) })
    const pots = (d) => [cnt(d, 'pot_r'), cnt(d, 'pot_o'), cnt(d, 'pot_w')].join('/')
    ok(gifted(3000).bag.filter((o) => o && o.k === 'pot_r').map((o) => o.n).join(',') === '999,999,999,3', '紅 3000 瓶放成 4 格（999・999・999・3），每格不超過堆疊上限')
    for (const [who, uid] of [['Google 帳號', await user('newbie@example.com')], ['訪客帳號', await anon()]]) {
        await call(uid, 'account_bootstrap', {})
        await call(uid, 'save_put', { p_data: fresh, p_rev: 0 }); let s = await getSave(uid)
        let r = await call(uid, 'save_put', { p_data: gifted(3000), p_rev: s.rev }); s = await getSave(uid)
        ok(r.ok && pots(s.data) === '3000/500/200' && cnt(s.data, 'nb_box') === 1 && s.data.gift.novice === 1 && s.data.bag.every((o) => !o || (o.n || 1) <= 999), `${who}：第一次領禮包：補給箱＋紅 3000・橙 500・白 200`, r)
        r = await call(uid, 'save_put', { p_data: { ...s.data, gift: {}, bag: gifted(5994, 999, 999).bag }, p_rev: s.rev }); s = await getSave(uid)
        ok(pots(s.data) === '3000/500/200' && s.data.gift.novice === 1, `${who}：清掉領取標記再領一次：標記改回、藥水不增加`, { r, n: pots(s.data) })
        r = await call(uid, 'save_put', { p_data: { ...s.data, bag: gifted(5994, 999, 999).bag }, p_rev: s.rev }); s = await getSave(uid)
        ok(pots(s.data) === '3000/500/200', `${who}：領過之後不能再多變出藥水`)
        r = await call(uid, 'save_put', { p_data: { ...s.data, set: { snd: 0 } }, p_rev: s.rev }); s = await getSave(uid)
        ok(r.ok && pots(s.data) === '3000/500/200' && s.data.set && s.data.set.snd === 0, `${who}：領完後一般存檔照常（藥水不被誤刪）`, r)
    }
    { // 背包放不下的部分放暫存箱（用戶端 lootStore）：伺服器把背包＋暫存箱一起算
        const B = await anon(); await call(B, 'account_bootstrap', {}); await call(B, 'save_put', { p_data: fresh, p_rev: 0 }); let s = await getSave(B)
        const g = gifted(3000); const bag = g.bag.slice(), box = []
        for (let i = 0; i < bag.length; i++) if (bag[i] && bag[i].k === 'pot_r' && bag[i].n === 999 && box.length < 2) { box.push(bag[i]); bag[i] = null }
        const r = await call(B, 'save_put', { p_data: { ...g, bag, box }, p_rev: s.rev }); s = await getSave(B)
        ok(r.ok && pots(s.data) === '3000/500/200' && (s.data.box || []).length === 2, '一部分放在暫存箱：照樣全部放行', { r, n: pots(s.data) })
    }
    // 已經領過舊版禮包（紅 200 或 紅 500・橙 100・白 50）的帳號：不補發
    {
        const OLD = await user('veteran@example.com'); await call(OLD, 'account_bootstrap', {})
        await call(OLD, 'save_put', { p_data: fresh, p_rev: 0 }); await setSave(OLD, { ...fresh, uid: 5, gift: { novice: 1 }, bag: bagOf([{ u: 2, k: 'pot_r', n: 120 }]) }); let s = await getSave(OLD)
        const r = await call(OLD, 'save_put', { p_data: { ...s.data, bag: gifted(3000).bag }, p_rev: s.rev }); s = await getSave(OLD)
        ok(pots(s.data) === '120/0/0' && cnt(s.data, 'nb_box') === 0, '已經領過舊版禮包的帳號：不會再收到新禮包的藥水', { r, n: pots(s.data) })
    }
    const U = await user('greedy@example.com'); await call(U, 'account_bootstrap', {})
    await call(U, 'save_put', { p_data: fresh, p_rev: 0 }); let s = await getSave(U)
    await call(U, 'save_put', { p_data: gifted(9990, 999, 999), p_rev: s.rev }); s = await getSave(U)
    ok(pots(s.data) === '3000/500/200', '第一次領時多報（紅 9990・橙 999・白 999）：只給 3000/500/200', pots(s.data))
    // 舊版用戶端（禮包只給 200 瓶紅水）在新設定下：照樣放行它給的量
    const W = await anon(); await call(W, 'account_bootstrap', {}); await call(W, 'save_put', { p_data: fresh, p_rev: 0 }); s = await getSave(W)
    await call(W, 'save_put', { p_data: { ...fresh, uid: 3, gift: { novice: 1 }, bag: bagOf([{ u: 1, k: 'nb_box' }, { u: 2, k: 'pot_r', n: 200 }]) }, p_rev: s.rev }); s = await getSave(W)
    ok(pots(s.data) === '200/0/0' && cnt(s.data, 'nb_box') === 1 && s.data.gift.novice === 1, '舊版用戶端（禮包 200 瓶紅水）：照常領取', pots(s.data))
    // 舊格式（數字＝紅水瓶數）仍然相容
    const cfg0 = (await db.query(`select k, v from public.game_config where k in ('loot', 'loot_beta')`)).rows
    await db.query(`update public.game_config set v = jsonb_set(v, '{pot,gift}', '200') where k in ('loot', 'loot_beta')`)
    const O = await user('oldfmt@example.com'); await call(O, 'account_bootstrap', {}); await call(O, 'save_put', { p_data: fresh, p_rev: 0 }); s = await getSave(O)
    await call(O, 'save_put', { p_data: gifted(3000), p_rev: s.rev }); s = await getSave(O)
    ok(pots(s.data) === '200/0/0', '舊格式 pot.gift = 200：只放行 200 瓶紅水（所以正式站要先換設定、再換用戶端）', pots(s.data))
    for (const x of cfg0) await db.query(`update public.game_config set v = $2 where k = $1`, [x.k, x.v])
    // 停發之後（設定沒有 pot.gift）：舊版用戶端照舊發的補給箱與藥水都不放行，但這份存檔的其他進度照常寫入（不會整份被拒收）
    await db.query(`update public.game_config set v = v #- '{pot,gift}' where k in ('loot', 'loot_beta')`)
    const Z = await anon(); await call(Z, 'account_bootstrap', {}); await call(Z, 'save_put', { p_data: fresh, p_rev: 0 }); s = await getSave(Z)
    const zr = await call(Z, 'save_put', { p_data: { ...gifted(3000), set: { snd: 0 } }, p_rev: s.rev }); s = await getSave(Z)
    ok(zr.ok && pots(s.data) === '0/0/0' && cnt(s.data, 'nb_box') === 0 && s.data.set && s.data.set.snd === 0, 'T-I09 停發後：舊版用戶端的補給箱與藥水被拿掉，其他進度照常寫入', { zr: zr.ok, n: pots(s.data), box: cnt(s.data, 'nb_box') })
}
// ── 經濟統計
{
    const buyR = await econ('pot_buy:pot_r'), goldOut = await econ('gold_out:potion'), useR = await econ('pot_use:pot_r', 'goblin@0'), pg = await econ('pot_gold', 'goblin@0')
    ok(buyR === 30 + 30 + 999 + 500 + 9 + 5 && goldOut > 0, `經濟統計：藥水購買量（紅 ${buyR} 瓶）與金幣支出（◉ ${goldOut}）`)
    ok(useR > 0 && pg > 0, `經濟統計：各副本・難度的藥水消耗量（goblin@0 紅 ${useR} 瓶，等值 ◉ ${pg}）`)
}
console.log(fails ? `\n✗ ${fails} / ${n} 失敗` : `\n✓ 全部 ${n} 項通過`)
process.exit(fails ? 1 : 0)
