// 聖誕節活動（schema.sql 的 @xmas）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-xmas.mjs
// 驗證：開關（off／tester／all）與活動時間；狩獵結算的裝飾掉落（固定雜湊、和用戶端算法一致、擊殺上限、每場上限、分站）；
//       捐贈（不能超過手上的、同時送到不重複、樹的階段與完成時間、全服廣播一階一次）；
//       兌換（點數不夠、限購一次、同時送到只成功一次、自選清單外拒絕、裝備綁定 nb=2、背包滿拒絕、Beta 不寫存檔）；
//       紅裝箱只出這個職業穿得上的紅裝；寵物箱（機率表、重複換點數、帶上／收起、別人的寵物不能帶）；
//       黑化聖誕老人：排程時間、場次建立、結算（每場每人一次、重送不重複、失敗只給點數）、古龍場次不受影響；權限。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'

const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.308.1', PROD = 'prod.308.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U.u, fn, a, ch, U.d.sid, U.d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', save = {}) => {
    const U = { u: await user(`xm${++nU}@example.test`), d: dev() }
    await call(U, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [U.u, role, 'xm' + nU])
    await call(U, 'save_put', { p_data: mkSave(save), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [U.u])
    return U
}
const sv = (U) => q1(`select data, rev from public.saves where user_id = $1`, [U.u])
const acct = async (U, env = 'prod') => (await q1(`select * from public.xmas_acct where user_id = $1 and env = $2`, [U.u, env])) || { orn: 0, pts: 0, box: 0, buys: {}, given: 0, got: 0 }
const setCfg = (patch) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'xmas'`, [JSON.stringify(patch)])
const give = (U, col, v, env = 'prod') => db.query(`insert into public.xmas_acct as a (user_id, env, ${col}) values ($1, $2, $3) on conflict (user_id, env) do update set ${col} = a.${col} + excluded.${col}`, [U.u, env, v])
const X0 = (await q1(`select v from public.game_config where k = 'xmas'`)).v
// 用戶端的雜湊（src/xmas.js 的 xh 必須和這個一樣）
const xh = (seed, i) => { let h = (seed + i * 40503) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; return (h ^ (h >>> 16)) >>> 0 }
const hits = (run, from, cnt, rate) => { const seed = parseInt(run.replace(/-/g, '').slice(0, 8), 16); let c = 0; for (let i = 1; i <= cnt; i++) if (xh(seed, from + i) % 100000 < rate) c++; return c }

ok(X0.on.prod === 'off' && X0.on.beta === 'tester' && X0.goal === 30000 && X0.st.length === 5, '預設設定：正式站 off、Beta 只給測試玩家、樹 5 階、門檻 30000', X0.on)
ok(X0.shop.filter((x) => x.lim === 1).reduce((a, x) => a + x.p, 0) === 3800, '四樣限購商品共 3800 點（約 48 小時的狩獵）')
// 活動時間：測試固定用「現在在活動期間」
const T = (h) => new Date(Date.now() + h * 3600e3).toISOString()
await setCfg({ t0: T(-24), t1: T(240), t2: T(320) })

// ── 1. 開關與雜湊
{
    const P = await mk('player'), Te = await mk('tester')
    let i = await call(P, 'xmas_info'); ok(i.ok && i.on === false && i.pets && !('orn' in i), '正式站 off：一般玩家看不到活動（仍回傳寵物）', i)
    i = await call(Te, 'xmas_info', {}, PROD); ok(i.on === false, '正式站 off：測試玩家在正式站也看不到')
    i = await call(Te, 'xmas_info', {}, BETA); ok(i.on === true && i.ph === 1 && i.tree.stage === 1 && i.tree.goal === 30000 && i.tester === true && i.shop.length === 8, 'Beta：測試玩家看得到（階段 1、8 樣商品）', i)
    i = await call(P, 'xmas_info', {}, BETA); ok(i.on === false, 'Beta 頻道的一般玩家（不是測試玩家）＝算正式站，看不到')
    const run = crypto.randomUUID()
    const a = (await q1(`select public._xmas_hits($1::uuid, 0, 5000, 200) a, public._xmas_hits($1::uuid, 1000000, 14, 12000) b`, [run]))
    ok(a.a === hits(run, 0, 5000, 200) && a.b === hits(run, 1000000, 14, 12000) && a.a > 0 && a.a < 40, `雜湊：資料庫與用戶端算法一致（5000 隻 → ${a.a} 個、14 隻精英 → ${a.b} 個）`, a)
    let tot = 0; for (let k = 0; k < 40; k++) tot += hits(crypto.randomUUID(), 0, 2500, 200)
    ok(tot > 150 && tot < 250, `掉落率：40 場 × 2500 隻共 ${tot} 個（期望 200）`)
}
await setCfg({ on: { prod: 'all', beta: 'tester' } })

// ── 2. 狩獵結算的掉落
{
    const P = await mk('player')
    const settle = async (U, kills, t, ch = PROD, won = false) => {
        const s = await call(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, ch); if (!s.ok) throw new Error('run_start ' + JSON.stringify(s))
        const r = await call(U, 'run_settle', { p_run: s.run, p_rev: (await sv(U)).rev, p_t: t, p_gold: 0, p_kills: kills, p_won: won, p_hp50: false, p_king: false, p_first: false }, ch)
        return { run: s.run, r }
    }
    await db.query(`update public.runs set started_at = started_at - interval '10 minutes' where false`)
    let { run, r } = await settle(P, 2500, 330)
    // 場次剛開始就結算：經過時間不到，伺服器會把時間裁到實際經過的秒數 → 擊殺上限很低
    ok(r.ok && typeof r.sum.xo === 'number' && r.sum.xo <= 1, '剛開場就回報 2500 隻：時間上限把擊殺數壓下來，幾乎不掉', r.sum && r.sum.xo)
    // 讓場次看起來打了 330 秒
    const s2 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '330 seconds' where id = $1`, [s2.run])
    const cap = Math.min(2500, CFG.job.cap[0], Math.floor(330 * CFG.job.mps[0]))
    const before = (await acct(P)).orn
    r = await call(P, 'run_settle', { p_run: s2.run, p_rev: (await sv(P)).rev, p_t: 330, p_gold: 0, p_kills: 2500, p_won: false, p_hp50: false, p_king: false, p_first: false })
    const exp = Math.min(hits(s2.run, 0, cap, 200), 40)
    ok(r.ok && r.sum.xo === exp && (await acct(P)).orn === before + exp, `打 330 秒 ${cap} 隻：入帳 ${exp} 個，和用戶端算法一致`, { xo: r.sum && r.sum.xo, exp })
    r = await call(P, 'run_settle', { p_run: s2.run, p_rev: (await sv(P)).rev, p_t: 330, p_gold: 0, p_kills: 2500, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(!r.ok && (await acct(P)).orn === before + exp, '同一場重送結算：不再入帳', r.reason)
    // 灌水的擊殺數與每場上限
    const s3 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '2 hours' where id = $1`, [s3.run])
    await setCfg({ drop: { ...X0.drop, mob: 50000 } })
    const b3 = (await acct(P)).orn
    r = await call(P, 'run_settle', { p_run: s3.run, p_rev: (await sv(P)).rev, p_t: 7000, p_gold: 0, p_kills: 999999, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(r.ok && r.sum.xo === 40 && (await acct(P)).orn === b3 + 40, '回報 999999 隻、掉落率調到 50%：每場上限 40', r.sum && r.sum.xo)
    await setCfg({ drop: X0.drop })
    // 活動時間外
    await setCfg({ t0: T(1) })
    const s4 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - interval '330 seconds' where id = $1`, [s4.run])
    r = await call(P, 'run_settle', { p_run: s4.run, p_rev: (await sv(P)).rev, p_t: 330, p_gold: 0, p_kills: 2500, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(r.ok && r.sum.xo === 0, '活動還沒開始：不掉')
    await setCfg({ t0: T(-24), t1: T(-1) })
    const s5 = await call(P, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); await db.query(`update public.runs set started_at = now() - interval '330 seconds' where id = $1`, [s5.run])
    r = await call(P, 'run_settle', { p_run: s5.run, p_rev: (await sv(P)).rev, p_t: 330, p_gold: 0, p_kills: 2500, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(r.ok && r.sum.xo === 0, '掉落期結束（兌換期）：不掉')
    let d = await call(P, 'xmas_donate', { p_n: 1 }); ok(!d.ok && d.reason === 'off', '兌換期不能再捐贈', d)
    let i = await call(P, 'xmas_info'); ok(i.on && i.ph === 2, '兌換期：活動資訊 ph = 2（村莊仍是聖誕樣貌）')
    await setCfg({ t2: T(-0.5) })
    i = await call(P, 'xmas_info'); ok(i.on === false, '活動結束（過了 t2）：on = false → 用戶端恢復原本的村莊')
    await setCfg({ t0: T(-24), t1: T(240), t2: T(320) })
    // Beta 站的測試玩家：記在 Beta 的錢包
    const Te = await mk('tester')
    const s6 = await call(Te, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, BETA); await db.query(`update public.runs set started_at = now() - interval '330 seconds' where id = $1`, [s6.run])
    await setCfg({ drop: { ...X0.drop, mob: 5000 } })
    r = await call(Te, 'run_settle', { p_run: s6.run, p_rev: (await sv(Te)).rev, p_t: 330, p_gold: 0, p_kills: 2500, p_won: false, p_hp50: false, p_king: false, p_first: false }, BETA)
    ok(r.ok && r.sum.xo > 0 && (await acct(Te, 'beta')).orn === r.sum.xo && (await acct(Te, 'prod')).orn === 0, 'Beta 站的狩獵：裝飾記在 Beta 的錢包，正式站的錢包不動', r.sum && r.sum.xo)
    await setCfg({ drop: X0.drop })
}

// ── 3. 捐贈與聖誕樹
{
    const A = await mk('player'), B = await mk('player')
    let d = await call(A, 'xmas_donate', { p_n: 5 }); ok(!d.ok && d.reason === 'none', '沒有裝飾：不能捐')
    await give(A, 'orn', 3500); await give(B, 'orn', 40000)
    d = await call(A, 'xmas_donate', { p_n: -5 }); ok(!d.ok, '負數：拒絕')
    const t0 = +((await q1(`select total from public.xmas_tree where env = 'prod'`)) || { total: 0 }).total
    d = await call(A, 'xmas_donate', { p_n: 100 }); ok(d.ok && d.n === 100 && d.orn === 3400 && d.pts === 100 && d.given === 100 && +d.tree.total === t0 + 100, '捐 100：裝飾 −100、點數 +100、樹 +100', d)
    const [x, y] = await Promise.all([call(A, 'xmas_donate', { p_n: 3400 }), call(A, 'xmas_donate', { p_n: 3400 })])
    const a = await acct(A)
    ok([x, y].filter((v) => v.ok).length === 1 && a.orn === 0 && a.pts === 3500 && a.given === 3500, '同時送兩次「全部捐出」：只成功一次，點數不會多', { x: x.ok, y: y.ok, a: [a.orn, a.pts] })
    ok(+(await q1(`select total from public.xmas_tree where env = 'prod'`)).total === t0 + 3500, '樹的累計＝實際捐出的數量')
    const bc = async () => (await q1(`select count(*)::int c from public.world_bc where kind = 'xmas' and env = 'prod'`)).c
    ok(await bc() === 1, '樹長到第 2 階：全服廣播一次', await bc())
    d = await call(B, 'xmas_donate', { p_n: 99999 }); ok(d.ok && d.n === 40000 && d.tree.done === true && d.tree.stage === 5 && d.up === true, '捐超過手上的：只捐手上的 40000；樹完成（第 5 階）', d)
    ok(await bc() === 2 && (await q1(`select done_at from public.xmas_tree where env = 'prod'`)).done_at, '跨多階只廣播最新的一階；記下完成時間')
    ok(!(await q1(`select 1 x from public.xmas_tree where env = 'beta'`)) || +(await q1(`select total from public.xmas_tree where env = 'beta'`)).total === 0, 'Beta 的樹不受正式站捐贈影響')
}

// ── 4. 兌換商店（正式站：寫存檔）
{
    const A = await mk('player')
    const buy = async (U, id, pick = null, ch = PROD) => call(U, 'xmas_buy', { p_id: id, p_pick: pick, p_rev: (await sv(U)).rev }, ch)
    let r = await buy(A, 'pot_r'); ok(!r.ok && r.reason === 'pts', '點數不夠：拒絕', r)
    await give(A, 'pts', 5000)
    r = await buy(A, 'pot_r'); const bag = (await sv(A)).data.bag.filter(Boolean)
    ok(r.ok && r.pts === 4995 && bag.some((o) => o.k === 'pot_r' && o.n === 10) && r.data && r.rev, '紅色藥水 ×10：5 點，寫進背包', r.got)
    r = await buy(A, 'pot_r'); ok(r.ok && r.pts === 4990 && (await sv(A)).data.bag.filter(Boolean).find((o) => o.k === 'pot_r').n === 20, '消耗品不限購', r.pts)
    r = await buy(A, 'scroll'); ok(r.ok && (await sv(A)).data.bag.filter(Boolean).some((o) => o.k === 'tfscroll'), '招魂幡可以換', r.reason)
    r = await call(A, 'xmas_buy', { p_id: 'pot_r', p_pick: null, p_rev: 1 }); ok(!r.ok && r.reason === 'stale', '存檔版本不對：stale', r.reason)
    r = await buy(A, 'wpn'); ok(!r.ok && r.reason === 'bad', '自選武器沒帶選擇：拒絕')
    r = await buy(A, 'wpn', 'g_sword4'); ok(!r.ok && r.reason === 'bad', '自選武器選紅武：拒絕')
    r = await buy(A, 'wpn', 'g_ring3'); ok(!r.ok && r.reason === 'bad', '自選武器選飾品：拒絕')
    r = await buy(A, 'pot_r', 'g_sword3'); ok(!r.ok && r.reason === 'bad', '消耗品帶自選：拒絕')
    r = await buy(A, 'nothing'); ok(!r.ok && r.reason === 'bad', '不存在的商品：拒絕')
    const p0 = (await acct(A)).pts
    const [x, y] = await Promise.all([buy(A, 'wpn', 'g_sword3'), buy(A, 'wpn', 'g_sword3')])
    const g = (await sv(A)).data.bag.filter((o) => o && o.k === 'g_sword3')
    ok([x, y].filter((v) => v.ok).length === 1 && g.length === 1 && g[0].nb === 2 && (await acct(A)).pts === p0 - 1000, '同時送兩次自選紫武：只成功一次、只有一件、綁定（nb = 2）、只扣一次點數', { x: x.reason, y: y.reason, g })
    r = await buy(A, 'wpn', 'c_sword3'); ok(!r.ok && r.reason === 'limit', '自選紫武每個帳號一次')
    r = await buy(A, 'arm', 'g_body3k'); ok(r.ok && r.u > 0, '自選紫色防具', r.reason)
    r = await buy(A, 'acc', 'g_ring3'); ok(r.ok, '自選紫色飾品', r.reason)
    r = await buy(A, 'red'); const it = r.ok && CFG.items[r.got[0][0]]
    ok(r.ok && it.q === 4 && (!it.c || it.c === 'knight') && !it.a && (await sv(A)).data.bag.find((o) => o && o.u === r.u).nb === 2, '紅色裝備箱：開出騎士穿得上的紅裝、綁定', r.got)
    r = await buy(A, 'red'); ok(!r.ok && r.reason === 'limit', '紅色裝備箱每個帳號一次')
    ok((await acct(A)).pts === 5000 - 5 - 5 - 12 - 1000 - 800 - 800 - 1200, '點數總帳正確', (await acct(A)).pts)
    const al = (await q1(`select count(*)::int c from public.asset_log where user_id = $1 and ev = 'xmas'`, [A.u])).c
    ok(al === 4, '四件活動裝備都有資產履歷', al)
    // 綁定裝備：不能擺攤、收購價 1（沿用新手禮包的綁定規則：伺服器只看有沒有 nb）
    ok((await q1(`select count(*)::int c from jsonb_array_elements($1::jsonb) t(x) where t.x ? 'nb'`, [JSON.stringify((await sv(A)).data.bag)])).c === 4, '四件都帶綁定標記')
    // 背包滿
    const F = await mk('player', { bag: Array(CFG.bag || 48).fill(0).map((_, i) => ({ k: 'g_sword1', u: i + 1 })), uid: 100 }); await give(F, 'pts', 3000)
    r = await buy(F, 'wpn', 'g_sword3'); ok(!r.ok && r.reason === 'full' && (await acct(F)).pts === 3000 && !(await acct(F)).buys.wpn, '背包滿：拒絕，不扣點數、不佔限購次數', r)
    // 紅裝箱的分布與職業限制
    const cnt = { w: 0, a: 0, c: 0 }; let bad = 0
    for (let i = 0; i < 400; i++) { const k = (await q1(`select public._xmas_red('mage', (select v from public.game_config where k = 'loot')) k`)).k; const I = CFG.items[k]; if (!I || I.q !== 4 || (I.c && I.c !== 'mage') || I.a) bad++; cnt[X0.red.w.includes(k) ? 'w' : X0.red.a.includes(k) ? 'a' : 'c']++ }
    ok(bad === 0 && cnt.w < cnt.c && cnt.c < cnt.a && cnt.w > 20, `紅裝箱 400 次（法師）：全部穿得上；武器 ${cnt.w}＜飾品 ${cnt.c}＜防具 ${cnt.a}`, cnt)
    const k2 = (await q1(`select public._xmas_red('paladin', (select v from public.game_config where k = 'loot')) k`)).k
    ok(!!CFG.items[k2], '二轉職業也開得出來', k2)
    // Beta：不寫存檔
    const Te = await mk('tester'); await give(Te, 'pts', 2000, 'beta')
    const s0 = await sv(Te)
    r = await call(Te, 'xmas_buy', { p_id: 'wpn', p_pick: 'g_sword3', p_rev: 0 }, BETA)
    const s1 = await sv(Te)
    ok(r.ok && r.test === true && !('data' in r) && s1.rev === s0.rev && !(s1.data.bag || []).some(Boolean) && (await acct(Te, 'beta')).pts === 1000 && (await acct(Te, 'beta')).buys.wpn === 1, 'Beta 站兌換：扣 Beta 點數、記限購，但不寫存檔（和內測服的存檔隔離）', r)
    r = await call(Te, 'xmas_buy', { p_id: 'wpn', p_pick: 'g_sword3', p_rev: 0 }, BETA); ok(!r.ok && r.reason === 'limit', 'Beta 站一樣限購一次')
}

// ── 5. 寵物箱與寵物
{
    const A = await mk('player'), B = await mk('player')
    let r = await call(A, 'xmas_box_open'); ok(!r.ok && r.reason === 'none', '沒有寵物箱：不能開')
    await give(A, 'box', 60)
    const seen = {}; let dups = 0, dpts = 0
    for (let i = 0; i < 60; i++) { r = await call(A, 'xmas_box_open'); if (!r.ok) break; seen[r.k] = (seen[r.k] || 0) + 1; if (r.dup) { dups++; dpts += r.dpts } }
    const a = await acct(A)
    ok(a.box === 0 && Object.values(seen).reduce((x, y) => x + y, 0) === 60 && seen.xp_ginger > seen.xp_deer, '開 60 個：箱子歸零，綠色最多', seen)
    ok(dups === 60 - Object.keys(seen).length && a.pts === dups * 100 && dpts === dups * 100, `重複的 ${dups} 隻各換 100 點`, a.pts)
    r = await call(A, 'xmas_box_open'); ok(!r.ok, '開完了不能再開')
    let i = await call(A, 'xmas_info'); ok(i.pets.use && i.pets.own[i.pets.use] >= 1 && i.pets.def.xp_star.mag === 75, '第一隻自動帶上；資訊裡有擁有的寵物與定義', i.pets)
    const first = Object.keys(seen)[0]
    r = await call(A, 'pet_set', { p_k: first }); ok(r.ok && r.pets.use === first, '換一隻帶')
    r = await call(A, 'pet_set', { p_k: null }); ok(r.ok && r.pets.use === null, '收起寵物')
    r = await call(B, 'pet_set', { p_k: 'xp_star' }); ok(!r.ok && r.reason === 'none', '沒有的寵物不能帶')
    r = await call(A, 'pet_set', { p_k: 'nope' }); ok(!r.ok, '不存在的寵物不能帶')
    await setCfg({ t2: T(-0.5), t1: T(-1) })
    await give(B, 'box', 1)
    r = await call(B, 'xmas_box_open'); ok(r.ok && r.pets.use === r.k, '活動結束後：箱子還能開、寵物還在')
    i = await call(B, 'xmas_info'); ok(i.on === false && i.pets.own[r.k] === 1, '活動結束後 xmas_info 仍回傳寵物')
    await setCfg({ t0: T(-24), t1: T(240), t2: T(320) })
}

// ── 6. 黑化聖誕老人
{
    const mkKey = async (env, label) => { const k = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ($1, sha256(convert_to($2, 'UTF8')), $3)`, [label, k, env]); return k }
    const svc = async (key, what, arg = {}) => { const r = await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, { 'x-ol-wb-key': key }); return { st: r.status, ...r.body } }
    const KB = await mkKey('beta', 'x-beta')
    const bt = async (now, env = 'beta') => (await q1(`select to_char(public._xmas_boss_t($1::timestamptz, $2) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') x`, [now, env])).x
    await setCfg({ t0: '2026-12-23T00:00:00+08:00', t1: '2027-01-01T23:59:59+08:00', t2: '2027-01-04T23:59:59+08:00' })
    await db.query(`delete from public.xmas_tree where env = 'beta'`)
    ok(await bt('2026-12-25 19:00+08') === null, '樹還沒完成：沒有場次')
    await db.query(`insert into public.xmas_tree (env, total, done_at) values ('beta', 30000, '2026-12-24 10:00+08')`)
    ok(await bt('2026-12-24 12:00+08') === '2026-12-25 20:00', '樹 12/24 完成 → 12/25 20:00')
    ok(await bt('2026-12-25 20:10+08') === '2026-12-25 20:00', '進行中 → 還是這一場')
    ok(await bt('2026-12-25 21:00+08') === '2026-12-26 20:00', '結束後 → 隔天 20:00（每天一場）')
    ok(await bt('2026-12-27 12:00+08') === '2026-12-27 21:30', '週日（和血月古龍同一天）→ 21:30')
    ok(await bt('2027-01-01 21:00+08') === null, '掉落期結束後沒有場次')
    await db.query(`update public.xmas_tree set done_at = '2026-12-26 20:30+08' where env = 'beta'`)
    ok(await bt('2026-12-26 20:40+08') === '2026-12-27 21:30', '樹在 12/26 20:30 才完成 → 下一場（12/27）')
    // 演練場（Beta 測試工具）
    await setCfg({ t0: T(-24), t1: T(240), t2: T(320) })
    await db.query(`delete from public.xmas_tree where env = 'beta'`)
    await db.query(`update public.game_config set v = jsonb_set(v, '{dow}', to_jsonb(((extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7))) where k = 'wb'`) // 每週場離現在至少兩天
    const Te = await mk('tester'), T2 = await mk('tester'), P = await mk('player')
    let r = await call(P, 'xmas_test', { p_what: 'boss', p_n: 20 }, BETA); ok(!r.ok && r.reason === 'off', '一般玩家不能用測試工具')
    r = await call(Te, 'xmas_test', { p_what: 'boss', p_n: 20 }, PROD); ok(!r.ok && r.reason === 'off', '測試玩家在正式站不能用測試工具')
    r = await call(Te, 'xmas_test', { p_what: 'orn', p_n: 500 }, BETA); ok(r.ok && (await acct(Te, 'beta')).orn === 500 && (await acct(Te, 'prod')).orn === 0, '測試工具：加 Beta 裝飾（不動正式站）')
    r = await call(Te, 'xmas_test', { p_what: 'tree', p_n: 9000 }, BETA); let i = await call(Te, 'xmas_info', {}, BETA); ok(r.ok && i.tree.stage === 3 && !i.tree.done && i.boss.at === null, '測試工具：樹設到 9000（第 3 階）', i.tree)
    r = await call(Te, 'xmas_test', { p_what: 'tree', p_n: 30000 }, BETA); i = await call(Te, 'xmas_info', {}, BETA); ok(i.tree.stage === 5 && i.tree.done && i.boss.at > 0, '樹設到 30000：完成，出現 BOSS 時間', i.boss)
    r = await call(Te, 'xmas_test', { p_what: 'tree', p_n: 100 }, BETA); i = await call(Te, 'xmas_info', {}, BETA); ok(i.tree.stage === 1 && !i.tree.done, '樹設回 100：回到第 1 階（可以反覆看各階段）')
    r = await call(Te, 'xmas_test', { p_what: 'boss', p_n: 20 }, BETA); ok(r.ok && r.id, '開演練場', r)
    const EV = r.id
    const e = await q1(`select kind, cfg from public.wb_events where id = $1`, [EV]); ok(e.kind === 'test' && e.cfg.boss === 'xmas' && e.cfg.limit === 900 && e.cfg.gather === 30, '場次帶 boss = xmas、15 分鐘', e.cfg)
    r = await call(Te, 'xmas_test', { p_what: 'boss', p_n: 20 }, BETA); ok(!r.ok && r.reason === 'busy', '已經有場次：busy')
    let s = await svc(KB, 'sched'); ok(s.ok && s.ev && s.ev.id === EV && s.sim.boss === 'xmas', '服務排程拿到這一場與 boss = xmas', s.ev)
    s = await svc(KB, 'open', { id: EV, secret: 'ab'.repeat(32), anchor: 'cd'.repeat(16), hz: 8 }); ok(s.ok, '服務開場')
    await db.query(`update public.wb_events set t0 = now() - interval '10 seconds' where id = $1`, [EV])
    i = await call(Te, 'wb_info', {}, BETA); ok(i.ev && i.ev.boss === 'xmas', 'wb_info 的場次帶 boss = xmas（用戶端據此換成聖誕 BOSS）', i.ev)
    const j1 = await call(Te, 'wb_join', {}, BETA), j2 = await call(T2, 'wb_join', {}, BETA); ok(j1.ok && j2.ok, '兩個人進場', [j1.reason, j2.reason])
    const result = { res: 'win', t: 500, n: 2, rows: [{ slot: j1.slot, tier: 3, sc: 9, dmg: 100 }, { slot: j2.slot, tier: 0, sc: 0 }, { slot: 40, tier: 3, sc: 5 }] }
    s = await svc(KB, 'end', { id: EV, result }); ok(s.ok && s.n === 1, '結算：有貢獻的 1 人有獎勵（沒貢獻、不在名單的不發）', s)
    let a = await acct(Te, 'beta'); ok(a.box === 1 && a.pts === 350, '英雄（tier 3）：寵物箱 1、聖誕點數 350', [a.box, a.pts])
    ok((await acct(T2, 'beta')).box === 0, '沒有貢獻：沒有寵物箱')
    s = await svc(KB, 'end', { id: EV, result }); a = await acct(Te, 'beta'); ok(s.ok && s.dup && a.box === 1 && a.pts === 350, '重送結算：不重複發')
    ok((await q1(`select count(*)::int c from public.wb_rewards where ev = $1`, [EV])).c === 0, '不產生血月古龍的獎勵（不會跳古龍的領獎）')
    i = await call(Te, 'xmas_info', {}, BETA); ok(i.box === 1 && +i.boss.wins === 1, '活動資訊：寵物箱 1、討伐次數 1')
    r = await call(Te, 'xmas_box_open', {}, BETA); ok(r.ok && r.pets.own[r.k] === 1 && (await q1(`select env from public.pets where user_id = $1`, [Te.u])).env === 'beta', 'Beta 開出的寵物記在 Beta', r.k)
    // 失敗場
    await db.query(`update public.wb_events set t0 = now() - interval '3 hours' where id = $1`, [EV])
    r = await call(Te, 'xmas_test', { p_what: 'boss', p_n: 20 }, BETA); const E2 = r.id
    await svc(KB, 'open', { id: E2, secret: 'ab'.repeat(32), anchor: 'cd'.repeat(16), hz: 8 }); await db.query(`update public.wb_events set t0 = now() - interval '10 seconds' where id = $1`, [E2])
    const k1 = await call(T2, 'wb_join', {}, BETA)
    s = await svc(KB, 'end', { id: E2, result: { res: 'fail', t: 900, n: 1, rows: [{ slot: k1.slot, tier: 2, sc: 3 }] } })
    a = await acct(T2, 'beta'); ok(s.ok && a.box === 0 && a.pts === 80, '討伐失敗：只有少量點數（80），沒有寵物箱', [a.box, a.pts])
    // 正式排程：樹完成＋時間到 → 服務排程時自動建立 kind = xmas 的場次
    await db.query(`update public.wb_events set t0 = now() - interval '3 hours' where id = $1`, [E2])
    const hh = (await q1(`select extract(hour from (now() + interval '5 minutes') at time zone 'Asia/Taipei')::int h, extract(minute from (now() + interval '5 minutes') at time zone 'Asia/Taipei')::int m`))
    await db.query(`update public.game_config set v = jsonb_set(v, '{boss}', (v -> 'boss') || $1::jsonb) where k = 'xmas'`, [JSON.stringify({ at: T(-48), hh: hh.h, mm: hh.m })])
    await db.query(`insert into public.xmas_tree (env, total, done_at) values ('beta', 30000, now() - interval '1 day') on conflict (env) do update set total = 30000, done_at = now() - interval '1 day'`)
    s = await svc(KB, 'sched'); const e3 = await q1(`select kind, cfg, t0 from public.wb_events where env = 'beta' and kind = 'xmas'`)
    ok(s.ok && s.ev && e3 && e3.cfg.boss === 'xmas' && s.ev.kind === 'xmas', '樹完成＋時間到：排程自動建立黑化聖誕老人的場次', s.ev)
    s = await svc(KB, 'sched'); ok((await q1(`select count(*)::int c from public.wb_events where env = 'beta' and kind = 'xmas'`)).c === 1, '重複排程不會多建')
    r = await call(Te, 'xmas_test', { p_what: 'reset' }, BETA); ok(r.ok && (await acct(Te, 'beta')).pts === 0 && !(await q1(`select 1 x from public.pets where user_id = $1`, [Te.u])), '測試工具 reset：清掉自己的 Beta 活動資料')
}

// ── 7. 權限
{
    const A = await mk('player')
    for (const fn of ['_xmas_run', '_xmas_settle', '_xmas_sched', '_xmas_red', '_pet_view', '_xmas_hits']) { const r = await rpc(A.u, fn, {}, PROD, A.d.sid, A.d.ctx); ok(r.status === 404, `內部函式 ${fn} 不能從用戶端呼叫`) }
    const anonCall = await rpc(null, 'xmas_info', {}); ok(anonCall.status !== 200, '未登入不能讀活動資訊', anonCall.status)
    const t = await q1(`select has_table_privilege('authenticated', 'public.xmas_acct', 'select, insert, update, delete') a, has_table_privilege('authenticated', 'public.pets', 'insert') b, has_table_privilege('anon', 'public.xmas_tree', 'update') c,
        has_function_privilege('authenticated', 'public._xmas_run(public.runs, integer, numeric)', 'execute') d, has_function_privilege('anon', 'public.xmas_donate(integer)', 'execute') e`)
    ok(!t.a && !t.b && !t.c && !t.d && !t.e, '資料表與內部函式沒有開放給用戶端角色', t)
    const B = await mk('player'); await db.query(`update public.profiles set banned = true where id = $1`, [B.u]); await give(B, 'orn', 10)
    const r = await call(B, 'xmas_donate', { p_n: 1 }); ok(!r.ok && r.reason === 'banned', '停權帳號不能捐贈')
}

console.log(`\n${n - fails}/${n} 通過` + (fails ? `，${fails} 項失敗` : ''))
process.exit(fails ? 1 : 0)
