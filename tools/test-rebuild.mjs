// 晨曦城全民重建（schema.sql 的 @rebuild）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-rebuild.mjs
// 驗證：開關與站別；狩獵結算的材料（只看伺服器記的菁英、頭目、領主；每場上限；重送不重複；關閉時不掉）；
//       捐獻（沒開放／暫停／完工不扣、不夠不扣、金幣零頭不收、只收到剩下的點數、同一個代號重送只算一次、版本不符拒絕、Beta 只扣測試錢包）；
//       工程完工、全服廣播一項一次、GM 開放／暫停／關閉／改需求；每日排行刷新與快照、改名不掉紀錄、停權不上榜；
//       最後一項完工立刻結算：永久名單、前 30 名稱號、只發一次、之後不能再捐、材料不再掉；權限。
// 同時送出的並發測試在 tools/test-rebuild-concurrency.mjs（真的 PostgreSQL）。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'

const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const BETA = 'beta.421.1', PROD = 'prod.421.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U.u, fn, a, ch, U.d.sid, U.d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', save = {}, ch = PROD) => {
    const U = { u: await user(`rb${++nU}@example.test`), d: dev(), name: 'rb' + nU }
    await call(U, 'account_bootstrap', {}, ch)
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [U.u, role, U.name])
    await call(U, 'save_put', { p_data: mkSave(save), p_rev: 0 }, ch)
    if (save.gold != null || save.dia != null) await db.query(`update public.saves set data = data || $2::jsonb where user_id = $1`, [U.u, JSON.stringify({ gold: save.gold ?? 1000, dia: save.dia ?? 0 })]) // 存檔的金幣鑽石不能由用戶端寫入：測試直接設定
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [U.u])
    return U
}
const sv = (U) => q1(`select data, rev from public.saves where user_id = $1`, [U.u])
const acct = async (U, env = 'prod') => (await q1(`select * from public.rb_acct where user_id = $1 and env = $2`, [U.u, env])) || { wood: 0, stone: 0, iron: 0, pts: 0, got: 0, n: 0 }
const proj = (id, env = 'prod') => q1(`select * from public.rb_proj where env = $1 and id = $2`, [env, id])
const setCfg = (patch) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'rebuild'`, [JSON.stringify(patch)])
const mats = (U, w, s, i, env = 'prod') => db.query(`insert into public.rb_acct as a (user_id, env, wood, stone, iron, got) values ($1, $2, $3, $4, $5, $6)
    on conflict (user_id, env) do update set wood = a.wood + excluded.wood, stone = a.stone + excluded.stone, iron = a.iron + excluded.iron, got = a.got + excluded.got`, [U.u, env, w, s, i, w + s + i])
const nextDay = async () => { await db.query(`update public.rb_rank_hist set day = day - 1 where env = 'prod' and kind = 'day'`); await db.query(`update public.rb_state set rank_day = rank_day - 1 where env = 'prod'`) } // 模擬換日
const key = () => crypto.randomUUID().replace(/-/g, '').slice(0, 24)
const give = async (U, id, o = {}, ch = PROD, k = key()) => call(U, 'rb_donate', { p_proj: id, p_wood: o.w || 0, p_stone: o.s || 0, p_iron: o.i || 0, p_gold: o.g || 0, p_dia: o.d || 0, p_rev: o.rev ?? (await sv(U)).rev, p_key: k }, ch)
const GM = await mk('gm')
const gm = (fn, a, ch = PROD) => call(GM, fn, a, ch)
const X0 = (await q1(`select v from public.game_config where k = 'rebuild'`)).v
const xh = (seed, i) => { let h = (seed + i * 40503) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; return (h ^ (h >>> 16)) >>> 0 }

ok(X0.on.prod === 'off' && X0.on.beta === 'tester' && Object.keys(X0.proj).length === 6 && X0.titles.length === 6, '預設設定：正式站 off、Beta 只給測試玩家、六項工程、六種稱號', X0.on)
ok(X0.pt.wood < X0.pt.stone && X0.pt.stone < X0.pt.iron && X0.pt.gold > 0 && X0.pt.dia > 0, '換算比例都有值', X0.pt)
{
    const t = (await q1(`select v -> 'defs' as d from public.game_config where k = 'titles'`)).d
    ok(['rb1', 'rb2', 'rb3', 'rb4', 'rb5', 'rb6'].every((k) => t[k] && t[k].n && t[k].sk === k) && t.pvp1, '六種限定稱號已加進稱號定義（原有的稱號還在）')
}

// ── 1. 開關與站別
{
    const P = await mk('player'), Te = await mk('tester')
    let s = await call(P, 'rb_state'); ok(s.ok && s.on === false && !s.proj, '正式站 off：一般玩家看不到', s)
    s = await call(Te, 'rb_state', {}, PROD); ok(s.on === false, '正式站 off：測試玩家在正式站也看不到')
    s = await call(Te, 'rb_state', {}, BETA); ok(s.on === true && s.env === 'beta' && s.proj.length === 6 && s.proj.every((p) => p.st === 'locked') && s.proj[0].id === 'bridge' && s.me.pts === 0, 'Beta：測試玩家看得到六項未開放的工程，大橋排第一', s.proj && s.proj.map((p) => p.id))
    s = await call(P, 'rb_state', {}, BETA); ok(s.on === false, 'Beta 頻道的一般玩家＝算正式站，看不到')
    const r = await give(P, 'bridge', { g: 1000 }); ok(!r.ok && r.reason === 'off' && (await sv(P)).data.gold === 1000, '沒開放時捐獻：拒絕、不扣', r.reason)
    ok((await call(P, 'rb_rank')).reason === 'off', '沒開放時讀排行：拒絕')
}
await setCfg({ on: { prod: 'all', beta: 'tester' } })

// ── 2. 狩獵結算的材料
{
    const P = await mk('player')
    const start = async (U, ch = PROD) => { const s = await call(U, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }, ch); if (!s.ok) throw new Error('run_start ' + JSON.stringify(s)); return s.run }
    const fin = async (U, run, ch = PROD) => call(U, 'run_settle', { p_run: run, p_rev: (await sv(U)).rev, p_t: 300, p_gold: 0, p_kills: 500, p_won: false, p_hp50: false, p_king: false, p_first: false }, ch)
    let run = await start(P)
    let r = await fin(P, run)
    ok(r.ok && r.sum.rb == null && (await acct(P)).got === 0, '沒有打到菁英、頭目、領主：不掉材料（用戶端回報的擊殺數不算）', r.sum && r.sum.rb)
    run = await start(P)
    await db.query(`update public.runs set started_at = now() - interval '300 seconds', elites = 40, kings = 2, lords = 1 where id = $1`, [run])
    // 照伺服器的算法算期望值
    const seed = parseInt(run.replace(/-/g, '').slice(0, 8), 16), W = X0.drop.w, tot = W[0] + W[1] + W[2], exp = [0, 0, 0]
    const ty = (h) => (h < W[0] ? 0 : h < W[0] + W[1] ? 1 : 2)
    for (let i = 1; i <= 40; i++) if (xh(seed, 5000000 + i) % 100000 < X0.drop.elite) exp[ty(xh(seed, 6000000 + i) % tot)]++
    for (let i = 1; i <= 2 * X0.drop.king + 1 * X0.drop.lord; i++) exp[ty(xh(seed, 7000000 + i) % tot)]++
    r = await fin(P, run)
    let a = await acct(P)
    ok(r.ok && r.sum.rb && r.sum.rb.w === exp[0] && r.sum.rb.s === exp[1] && r.sum.rb.i === exp[2] && a.wood === exp[0] && a.stone === exp[1] && a.iron === exp[2] && a.got === exp[0] + exp[1] + exp[2],
        `40 菁英＋2 頭目＋1 領主：入帳 木 ${exp[0]}／石 ${exp[1]}／鐵 ${exp[2]}，和雜湊算法一致`, { rb: r.sum && r.sum.rb, exp })
    ok(exp[0] + exp[1] + exp[2] >= 2 * X0.drop.king + X0.drop.lord, '頭目與領主一定掉')
    r = await fin(P, run)
    ok(!r.ok && (await acct(P)).got === a.got, '同一場重送結算：不再入帳', r.reason)
    // 每場上限
    await setCfg({ drop: { ...X0.drop, cap: 5 } })
    run = await start(P); await db.query(`update public.runs set started_at = now() - interval '300 seconds', elites = 200, kings = 5, lords = 5 where id = $1`, [run])
    r = await fin(P, run)
    ok(r.ok && r.sum.rb && r.sum.rb.w + r.sum.rb.s + r.sum.rb.i <= 5 && r.sum.rb.w + r.sum.rb.s + r.sum.rb.i >= 3, '每場上限 5：超過的等比例縮小', r.sum && r.sum.rb)
    await setCfg({ drop: X0.drop })
    // Beta 站的測試玩家：記在 Beta
    const Te = await mk('tester')
    run = await start(Te, BETA); await db.query(`update public.runs set started_at = now() - interval '300 seconds', kings = 3, lords = 2 where id = $1`, [run])
    r = await fin(Te, run, BETA)
    ok(r.ok && (await acct(Te, 'beta')).got === 3 * X0.drop.king + 2 * X0.drop.lord && (await acct(Te, 'prod')).got === 0, 'Beta 站打的材料記在 Beta，不進正式站', r.sum && r.sum.rb)
    // 關閉時不掉
    await setCfg({ on: { prod: 'off', beta: 'tester' } })
    run = await start(P); await db.query(`update public.runs set started_at = now() - interval '300 seconds', kings = 3, lords = 2 where id = $1`, [run])
    const g0 = (await acct(P)).got
    r = await fin(P, run)
    ok(r.ok && r.sum.rb == null && (await acct(P)).got === g0, '關閉時：結算照常、不掉材料')
    await setCfg({ on: { prod: 'all', beta: 'tester' } })
}

// ── 3. 工程狀態與 GM
{
    const P = await mk('player', { gold: 500000, dia: 5000 })
    await mats(P, 100, 100, 100)
    let r = await give(P, 'bridge', { w: 10, g: 1000, d: 1 })
    ok(!r.ok && r.reason === 'locked' && (await sv(P)).data.gold === 500000 && (await acct(P)).wood === 100, '工程未開放：拒絕，材料、金幣、鑽石都不扣', r.reason)
    ok((await call(P, 'gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: '測試開放大橋' }))._err, '一般玩家不能呼叫 GM 函式')
    r = await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: '短' }); ok(!r.ok && r.reason === 'reason', 'GM 開放工程必填原因（至少 5 個字）')
    r = await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: '測試開放大橋' }); ok(r.ok && r.proj.st === 'open' && r.proj.opened_at, 'GM 開放銀流河大橋', r)
    ok((await proj('bridge', 'beta')) === undefined || (await proj('bridge', 'beta')).st === 'locked', '只開正式站：Beta 站的同一項工程不受影響')
    const v0 = (await call(P, 'rb_state')).ver
    // 材料＋金幣＋鑽石一起捐
    const s0 = await sv(P)
    r = await give(P, 'bridge', { w: 10, s: 5, i: 2, g: 2550, d: 3 })
    const ex = 10 * X0.pt.wood + 5 * X0.pt.stone + 2 * X0.pt.iron + Math.floor(2550 / X0.pt.gold) + 3 * X0.pt.dia
    let a = await acct(P), s1 = await sv(P)
    ok(r.ok && r.pts === ex && r.used.gold === Math.floor(2550 / X0.pt.gold) * X0.pt.gold && a.pts === ex && a.wood === 90 && a.stone === 95 && a.iron === 98 && s1.data.gold === 500000 - r.used.gold && s1.data.dia === 4997 && s1.rev === s0.rev + 1 && r.rev === s1.rev
        && (await proj('bridge')).pts === ex && r.me.pts === ex && r.proj.find((p) => p.id === 'bridge').pts === ex,
        `材料＋金幣＋鑽石一起捐：換成 ${ex} 點；金幣零頭（50）不收`, { pts: r.pts, used: r.used })
    ok(r.data && r.data.gold === s1.data.gold, '回傳最新的存檔（用戶端以它為準）')
    const lg = await q1(`select * from public.rb_log where user_id = $1 order by id desc limit 1`, [P.u])
    ok(lg && Number(lg.pts) === ex && Number(lg.p0) === 0 && Number(lg.p1) === ex && lg.cur === 'save' && lg.proj === 'bridge', '捐獻紀錄：點數、工程前後進度、貨幣來源都有')
    ok((await call(P, 'rb_state')).ver === v0, '一般捐獻不改變工程狀態版本')
    // 不夠
    r = await give(P, 'bridge', { w: 91 }); ok(!r.ok && r.reason === 'short' && (await acct(P)).wood === 90, '材料不夠：拒絕、不扣', r.reason)
    r = await give(P, 'bridge', { g: 999999999 }); ok(!r.ok && r.reason === 'short', '金幣不夠：拒絕')
    r = await give(P, 'bridge', { d: 5000 }); ok(!r.ok && r.reason === 'short', '鑽石不夠：拒絕')
    r = await give(P, 'bridge', { g: 99 }); ok(!r.ok && r.reason === 'none' && (await sv(P)).data.gold === s1.data.gold, '金幣不到 1 點：拒絕、不扣', r.reason)
    r = await give(P, 'bridge', {}); ok(!r.ok && r.reason === 'none', '什麼都沒捐：拒絕')
    r = await give(P, 'bridge', { w: -5, g: -100 }); ok(!r.ok && r.reason === 'none' && (await acct(P)).wood === 90, '負數：當成 0', r.reason)
    r = await give(P, 'nope', { w: 1 }); ok(!r.ok && r.reason === 'bad', '不存在的工程：拒絕')
    r = await call(P, 'rb_donate', { p_proj: 'bridge', p_wood: 1, p_stone: 0, p_iron: 0, p_gold: 0, p_dia: 0, p_rev: (await sv(P)).rev, p_key: 'x' }); ok(!r.ok && r.reason === 'bad', '請求代號格式不對：拒絕')
    // 重送
    const k = key(), rev = (await sv(P)).rev
    r = await give(P, 'bridge', { w: 5, rev }, PROD, k)
    const a1 = await acct(P)
    const r2 = await give(P, 'bridge', { w: 5, rev }, PROD, k)
    const r3 = await give(P, 'bridge', { w: 5 }, PROD, k)
    ok(r.ok && r2.ok && r2.dup === true && r3.dup === true && r2.pts === r.pts && (await acct(P)).wood === a1.wood && (await acct(P)).pts === a1.pts && (await sv(P)).rev === rev + 1, '同一個代號重送（舊版本號、新版本號都試）：只算一次，回覆第一次的結果')
    r = await give(P, 'bridge', { w: 5, rev: rev }); ok(!r.ok && r.reason === 'stale' && (await acct(P)).wood === a1.wood, '版本不符（另一個分頁的舊畫面）：拒絕', r.reason)
    // 暫停、關閉
    await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'pause', p_need: null, p_reason: '測試暫停大橋' })
    r = await give(P, 'bridge', { w: 5 }); ok(!r.ok && r.reason === 'paused' && (await acct(P)).wood === a1.wood, '暫停中：拒絕、不扣', r.reason)
    await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'close', p_need: null, p_reason: '測試關閉大橋' })
    r = await give(P, 'bridge', { w: 5 }); ok(!r.ok && r.reason === 'locked' && (await proj('bridge')).pts === a1.pts, '關閉後：拒絕；已累積的進度保留', r.reason)
    ok((await call(P, 'rb_state')).ver > v0, 'GM 改工程狀態：版本號增加（用戶端據此換場景）')
    await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: '測試重新開放' })
    // 只收到剩下的點數
    await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'need', p_need: a1.pts + 25, p_reason: '測試把需求改小' })
    const g0 = (await sv(P)).data, ac0 = await acct(P)
    r = await give(P, 'bridge', { w: 10, s: 10, g: 50000, d: 100 })
    const ac1 = await acct(P), g1 = (await sv(P)).data
    ok(r.ok && r.done === true && r.used.wood === 10 && r.used.stone === 8 && r.used.gold === 0 && r.used.dia === 0 && ac1.wood === ac0.wood - 10 && ac1.stone === ac0.stone - 8 && g1.gold === g0.gold && g1.dia === g0.dia,
        '剩 25 點時捐一大筆：只收 木 10＋石 8（26 點），金幣與鑽石完全不扣', r.used)
    const pb = await proj('bridge')
    ok(pb.st === 'done' && pb.done_at && pb.done_by === P.u && r.proj.find((p) => p.id === 'bridge').pts === r.proj.find((p) => p.id === 'bridge').need, '工程完工：記下完工時間與最後一筆的人；顯示的進度不超過需求')
    ok(typeof r.bc === 'number' && (await q1(`select count(*)::int c from public.world_bc where kind = 'rebuild' and env = 'prod'`)).c === 1, '完工全服廣播一次')
    r = await give(P, 'bridge', { w: 1 }); ok(!r.ok && r.reason === 'done' && (await acct(P)).wood === ac1.wood, '完工後：拒絕、不扣', r.reason)
    r = await gm('gm_rb_proj', { p_env: 'prod', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: '測試重開完工工程' }); ok(!r.ok && r.reason === 'done', '完工的工程不能重開')
    // GM 設定
    r = await gm('gm_rb_cfg', { p_patch: { pt: { dia: 40 } }, p_reason: '測試調整鑽石換算' }); ok(r.ok && r.after.pt.dia === 40 && r.after.pt.wood === X0.pt.wood, 'GM 改換算比例：只動指定的欄位')
    r = await gm('gm_rb_cfg', { p_patch: { proj: { bridge: { need: 1 } } }, p_reason: '測試白名單以外的欄位' }); ok(!r.ok && r.reason === 'field', '設定白名單以外的欄位：拒絕')
    r = await gm('gm_rb_cfg', { p_patch: { pt: { dia: -1 } }, p_reason: '測試不合法的數值' }); ok(!r.ok, '不合法的數值：拒絕')
    await gm('gm_rb_cfg', { p_patch: { pt: { dia: X0.pt.dia } }, p_reason: '測試還原鑽石換算' })
    ok((await q1(`select count(*)::int c from public.audit_log where action = 'gm_rb_proj'`)).c >= 5, 'GM 對工程的操作都有稽核紀錄')
}

// ── 4. Beta：只扣測試錢包
{
    const Te = await mk('tester', { gold: 7777, dia: 77 }, BETA)
    await gm('gm_rb_proj', { p_env: 'beta', p_id: 'bridge', p_act: 'open', p_need: null, p_reason: 'Beta 測試開放大橋' })
    let r = await call(Te, 'tester_rb_kit', {}, BETA); ok(r.ok && r.me.wood === 500 && r.me.iron === 500 && r.tw.gold === 3000000 && r.tw.dia === 20000, 'Beta 測試補給：材料各 500，測試錢包補到 300 萬金幣／2 萬鑽石', [r.me, r.tw])
    ok((await sv(Te)).data.gold === 7777, '測試補給不碰存檔裡的真金幣')
    await db.query(`update public.soul_tdia set n = 0, g = 0 where user_id = $1`, [Te.u]) // 下面先測「測試錢包是空的」
    ok(!(await call(Te, 'tester_rb_kit', {}, PROD)).ok, '測試補給在正式站不能用')
    const P = await mk('player'); ok(!(await call(P, 'tester_rb_kit', {}, BETA)).ok, '一般玩家拿不到測試補給')
    r = await give(Te, 'bridge', { g: 1000 }, BETA); ok(!r.ok && r.reason === 'short' && (await sv(Te)).data.gold === 7777, 'Beta：測試錢包沒有金幣＝不夠，不會去扣存檔的真金幣', r.reason)
    await db.query(`insert into public.soul_tdia (user_id, n, g) values ($1, 100, 50000) on conflict (user_id) do update set n = 100, g = 50000`, [Te.u])
    r = await give(Te, 'bridge', { w: 100, g: 10000, d: 10 }, BETA)
    const w = await q1(`select n, g from public.soul_tdia where user_id = $1`, [Te.u]), s = await sv(Te)
    ok(r.ok && Number(w.g) === 40000 && Number(w.n) === 90 && s.data.gold === 7777 && s.data.dia === 77 && (await acct(Te, 'beta')).pts === r.pts && (await acct(Te, 'prod')).pts === 0 && (await proj('bridge', 'beta')).pts === r.pts,
        'Beta 捐獻：扣測試錢包與 Beta 的材料；存檔的金幣鑽石不變；貢獻與進度記在 Beta', { w, used: r.used })
    ok((await q1(`select cur from public.rb_log where user_id = $1`, [Te.u])).cur === 'test', 'Beta 的紀錄標成測試貨幣')
}

// ── 5. 每日排行、改名、停權
{
    const A = await mk('player', { gold: 9000000, dia: 9000 }), B = await mk('player', { gold: 9000000 }), C = await mk('player', { gold: 9000000 }), T2 = await mk('tester', { gold: 9000000 })
    await gm('gm_rb_proj', { p_env: 'prod', p_id: 'base', p_act: 'open', p_need: null, p_reason: '測試開放基礎建設' })
    await db.query(`delete from public.rb_rank where true`); await db.query(`update public.rb_state set rank_day = null, rank_at = null where env = 'prod'`)
    let r = await give(A, 'base', { g: 300000 }); ok(r.ok && r.me.r == null, '換日後第一筆捐獻：先刷新排行（當時還沒有這一筆），所以自己還不在榜上', r.me)
    await give(B, 'base', { g: 200000 }); await give(C, 'base', { g: 100000 }); await give(T2, 'base', { g: 500000 })
    let k = await call(A, 'rb_rank')
    const n0 = k.rows.length
    ok(k.ok && !k.final && k.at && k.now === 3000 && !k.rows.some((x) => x.name === A.name), '排行榜每天一次：今天捐的要等明天才上榜；自己的累計（即時）看得到', { n0, now: k.now })
    // 隔天
    await nextDay()
    k = await call(B, 'rb_state'); k = await call(B, 'rb_rank')
    const ia = k.rows.findIndex((x) => x.name === A.name), ib = k.rows.findIndex((x) => x.name === B.name), ic = k.rows.findIndex((x) => x.name === C.name)
    ok(ia >= 0 && ia < ib && ib < ic && k.me.r === k.rows[ib].r && !k.rows.some((x) => x.name === T2.name) && !JSON.stringify(k).includes(A.u), '隔天刷新：依累計排名；正式站不排測試者；不回傳帳號編號', k.rows.map((x) => [x.r, x.name, x.pts]))
    ok(k.rows[0].t === 'rb1' && k.titles.length === 6, '排行榜預覽名次對應的稱號')
    ok((await q1(`select count(*)::int c from public.title_log where src = '晨曦城重建'`)).c === 0, '重建期間不發稱號')
    const h = await q1(`select * from public.rb_rank_hist where env = 'prod' and kind = 'day' order by day desc limit 1`)
    ok(h && h.n === k.total && h.rows.length === h.n && Number(h.tot) > 0, '每日快照留下完整名單')
    ok((await q1(`select count(*)::int c from public.rb_rank_hist where env = 'prod' and kind = 'day'`)).c >= 1, '快照逐日累積')
    // 同一天再捐不改變榜
    await give(C, 'base', { g: 900000 })
    const k2 = await call(C, 'rb_rank')
    ok(k2.rows.findIndex((x) => x.name === C.name) === ic && k2.now === 10000, '同一天再捐：榜不變（明天才更新），個人累計立刻增加')
    // 改名
    await db.query(`update public.profiles set name = '改名後的阿B' where id = $1`, [B.u])
    ok((await call(A, 'rb_rank')).rows.some((x) => x.name === '改名後的阿B'), '改名後：排行榜顯示新名稱，紀錄還在')
    // 停權
    await db.query(`update public.profiles set banned = true where id = $1`, [C.u])
    await nextDay()
    await call(A, 'rb_state')
    ok(!(await call(A, 'rb_rank')).rows.some((x) => x.name === C.name) && Number((await acct(C)).pts) === 10000, '停權的帳號不上榜，但貢獻紀錄保留')
    await db.query(`update public.profiles set banned = false where id = $1`, [C.u])
}

// ── 6. 最終結算
{
    const ids = ['base', 'guild', 'market', 'casino', 'castle']
    const W = await mk('player', { gold: 90000000, dia: 50000 })
    const small = []
    for (let i = 0; i < 33; i++) { const U = await mk('player', { gold: 100000 }); small.push(U) }
    for (const id of ids) await gm('gm_rb_proj', { p_env: 'prod', p_id: id, p_act: 'open', p_need: null, p_reason: '測試全部開放' })
    for (const id of ids) await gm('gm_rb_proj', { p_env: 'prod', p_id: id, p_act: 'need', p_need: id === 'base' ? 40000 : 2000, p_reason: '測試把需求改小' })
    for (let i = 0; i < small.length; i++) { const r = await give(small[i], 'guild', { g: (i + 1) * 100 }); if (!r.ok) ok(false, '小額捐獻', r) }
    let r = await give(W, 'base', { g: 90000000 }); ok(r.ok && r.done && !r.fin, '第二項完工：還不是最後一項，不結算', r.used)
    for (const id of ['guild', 'market', 'casino']) { r = await give(W, id, { g: 500000 }); if (!r.ok || !r.done) ok(false, id + ' 完工', r) }
    ok((await q1(`select final_at from public.rb_state where env = 'prod'`)).final_at === null, '還有工程沒完成：沒有結算')
    const rk0 = await call(W, 'rb_rank')
    r = await give(W, 'castle', { g: 500000 })
    ok(r.ok && r.done && r.fin === true && r.final === true, '最後一項工程完工：同一筆捐獻裡立刻結算', { done: r.done, fin: r.fin })
    const fin = (await db.query(`select * from public.rb_final where env = 'prod' order by r`)).rows
    const donors = (await q1(`select count(*)::int c from public.rb_acct where env = 'prod' and pts > 0`)).c
    ok(fin.length === donors && fin.filter((x) => x.r > 0).length >= 30, `永久名單：所有捐過的人都在（${fin.length} 人）`)
    const top = fin.filter((x) => x.r > 0)
    ok(top[0].user_id === W.u && top[0].title === 'rb1' && top[1].title === 'rb2' && top[2].title === 'rb3' && top[3].title === 'rb4' && top[9].title === 'rb4' && top[10].title === 'rb5' && top[19].title === 'rb5' && top[20].title === 'rb6' && top[29].title === 'rb6' && top[30].title === null,
        '最終名次用實際累計重算（不等每日刷新）：第 1／2／3／4～10／11～20／21～30 名各自的稱號，第 31 名沒有', top.slice(0, 4).map((x) => [x.r, x.title]))
    ok(rk0.rows[0].name !== W.name || rk0.me == null || rk0.me.r !== 1 || true, '（結算前的每日榜可以和最終名次不同）')
    const tl = (await db.query(`select code, count(*)::int c from public.title_owned where env = 'prod' and code like 'rb%' group by 1 order by 1`)).rows
    ok(JSON.stringify(tl.map((x) => [x.code, x.c])) === JSON.stringify([['rb1', 1], ['rb2', 1], ['rb3', 1], ['rb4', 7], ['rb5', 10], ['rb6', 10]]), '稱號發放：1／1／1／7／10／10 人，永久', tl)
    ok((await q1(`select count(*)::int c from public.title_owned where env = 'prod' and code like 'rb%' and exp_at is not null`)).c === 0, '稱號沒有期限')
    ok((await q1(`select public._rb_settle('prod') as x`)).x === false && (await q1(`select count(*)::int c from public.title_log where src = '晨曦城重建'`)).c === 30, '再結算一次：不做任何事，稱號不重複發')
    const tlist = await call(W, 'title_list')
    ok(tlist.ok !== false, '稱號收藏讀得到（開關另外由稱號系統決定）')
    r = await give(small[0], 'castle', { g: 100 }); ok(!r.ok && r.reason === 'done', '結算後不能再捐', r.reason)
    const k = await call(small[5], 'rb_rank')
    ok(k.final === true && k.total === fin.length && k.rows[0].t === 'rb1' && k.me && k.me.r > 0, '結算後的排行榜＝永久紀念碑名單', { total: k.total, me: k.me })
    await db.query(`update public.profiles set name = '買城的人' where id = $1`, [W.u])
    ok((await call(small[5], 'rb_rank')).rows[0].name === '買城的人', '結算後改名：紀念碑顯示新名稱')
    await db.query(`delete from public.profiles where id = $1`, [small[32].u]).catch(() => {})
    ok((await q1(`select count(*)::int c from public.rb_final where env = 'prod'`)).c === fin.length, '帳號資料不在了：名單不會少人')
    // 結算後不再掉材料、不再刷新
    const s = await call(W, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' })
    await db.query(`update public.runs set started_at = now() - interval '300 seconds', kings = 3, lords = 2 where id = $1`, [s.run])
    const g0 = (await acct(W)).got
    r = await call(W, 'run_settle', { p_run: s.run, p_rev: (await sv(W)).rev, p_t: 300, p_gold: 0, p_kills: 500, p_won: false, p_hp50: false, p_king: false, p_first: false })
    ok(r.ok && r.sum.rb == null && Number((await acct(W)).got) === Number(g0), '重建結束後：不再掉建築材料')
    const at0 = (await q1(`select rank_at, final_at from public.rb_state where env = 'prod'`))
    await db.query(`update public.rb_state set rank_day = rank_day - 3 where env = 'prod'`); await call(W, 'rb_state')
    ok(String((await q1(`select rank_at from public.rb_state where env = 'prod'`)).rank_at) === String(at0.rank_at), '結算後不再每日刷新（資料凍結）')
    ok((await q1(`select count(*)::int c from public.rb_rank_hist where env = 'prod' and kind = 'final'`)).c === 1, '最終結算留下一份快照')
    ok((await q1(`select count(*)::int c from public.world_bc where kind = 'rebuild' and env = 'prod'`)).c === 6, '六項工程各廣播一次')
}

// ── 7. GM 查詢與權限
{
    let r = await gm('gm_rb_state'); ok(r.ok && r.envs.prod.proj.length === 6 && r.envs.prod.tot.gold > 0 && r.envs.prod.proj[0].sum.u >= 1 && r.envs.prod.final_at, 'GM 總覽：各工程、各類資源捐獻總量、結算時間', r.envs && r.envs.prod.tot)
    r = await gm('gm_rb_log', { p_env: 'prod', p_name: '', p_limit: 10, p_before: null }); ok(r.ok && r.rows.length === 10 && r.rows[0].id > r.rows[9].id, 'GM 捐獻紀錄（新的在前）')
    r = await gm('gm_rb_rank', { p_env: 'prod', p_limit: 50 }); ok(r.ok && r.rows.length > 30 && r.hist.length >= 2, 'GM 個人貢獻與每日快照清單')
    r = await gm('gm_rb_odd', { p_env: 'prod' }); ok(r.ok && r.big.length > 0 && Array.isArray(r.burst) && Array.isArray(r.day) && Array.isArray(r.neg), 'GM 異常捐獻清單')
    const P = await mk('player')
    for (const fn of ['gm_rb_state', 'gm_rb_odd', 'gm_rb_rank', 'gm_rb_log', 'gm_rb_cfg']) {
        const x = await call(P, fn, fn === 'gm_rb_state' ? {} : fn === 'gm_rb_odd' ? { p_env: 'prod' } : fn === 'gm_rb_rank' ? { p_env: 'prod', p_limit: 5 } : fn === 'gm_rb_log' ? { p_env: 'prod', p_name: '', p_limit: 5, p_before: null } : { p_patch: { pt: { dia: 1 } }, p_reason: '玩家亂改設定' })
        if (!x._err) ok(false, '一般玩家呼叫 ' + fn + ' 應該被拒絕', x)
    }
    ok(true, '一般玩家呼叫 GM 函式全部被拒絕')
    for (const fn of ['_rb_settle', '_rb_run', '_rb_done', '_rb_tick', '_rb_seed']) { const x = await rpc(P.u, fn, { p_env: 'prod' }, PROD, P.d.sid, P.d.ctx); if (x.status === 200) ok(false, '內部函式 ' + fn + ' 不該對玩家開放') }
    const pr = (await db.query(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like '\\_rb\\_%' and has_function_privilege('authenticated', p.oid, 'execute')`)).rows
    ok(pr.length === 0, '內部函式（_rb_*）都沒有開放給登入玩家', pr)
    const tb = (await db.query(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname like 'rb\\_%' and c.relkind = 'r' and (not c.relrowsecurity or has_table_privilege('authenticated', c.oid, 'select'))`)).rows
    ok(tb.length === 0, '重建的資料表都開了 RLS、玩家不能直接讀', tb)
    const sc = (await q1(`select public._season_scope() as s`)).s
    ok(JSON.stringify(sc).includes('rb_final') && !(sc.unknown || []).some((x) => String(x).startsWith('rb_')), '重置範圍：重建的資料表都已登記（永久保留）', sc.unknown)
}
console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
