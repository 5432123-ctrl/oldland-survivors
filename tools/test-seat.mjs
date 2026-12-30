// 單一操作權（T-A32～T-A35）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-seat.mjs
// 同一個帳號的「操作階段」= 登入工作階段（JWT session_id）＋分頁（x-ol-ctx 的 tab）。這裡用不同的 sid／ctx 代表不同的裝置與分頁。
import { boot } from './pg-mock.mjs'
import crypto from 'crypto'

const { db, rpc, user } = await boot()
const BETA = 'beta.284.0', PROD = 'prod.284.0'
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 300)); if (!c) fail++ }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
// 一個操作階段（裝置＋分頁）。load()：同一個分頁重新整理（只有「這次載入」變了）
const dev = (sid = crypto.randomUUID(), tab = Math.random().toString(36).slice(2, 10), devid = Math.random().toString(36).slice(2, 10)) => {
    const d = { sid, tab, devid, ld: Math.random().toString(36).slice(2, 10) }
    d.ctx = () => `${d.devid}.${d.tab}.${d.ld}`
    d.load = () => { d.ld = Math.random().toString(36).slice(2, 10); return d }
    d.tab2 = () => dev(sid, Math.random().toString(36).slice(2, 10), devid) // 同一個瀏覽器的另一個分頁（共用登入工作階段）
    return d
}
const call = async (u, d, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch, d.sid, d.ctx()); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const moved = (r) => r && r._err === 400 && r.message === 'moved' && r.hint === 'moved'
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const DG = 'goblin', MOB = Object.keys(CFG.dg[DG].mobs)[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])
const back = (run, s) => db.query(`update public.runs set started_at = started_at - make_interval(secs => $2) where id = $1`, [run, s])
let nU = 0
const mk = async (role = 'tester') => {
    const u = await user(`seat${++nU}@example.test`), d = dev()
    await call(u, d, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, 'seat' + nU])
    await call(u, d, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    await db.query(`delete from public.play_seats where user_id = $1`, [u])
    return u
}
const seatCfg = (v) => db.query(`insert into public.game_config (k, v) values ('seat', $1::jsonb) on conflict (k) do update set v = excluded.v`, [JSON.stringify(v)])

// ── 0. 沒有設定（目前三套環境）：行為完全照舊
{
    const u = await mk(), A = dev(), B = dev()
    let r = await call(u, A, 'seat_claim', { p_take: true }); ok(r.ok && r.on === false, '沒有 seat 設定：seat_claim 回 on: false，不建立操作權', r)
    r = await call(u, B, 'save_put', { p_data: mkSave({ set: { b: 1 } }), p_rev: (await sv(u)).rev }); ok(r.ok === true, '沒有 seat 設定：別的裝置照常操作', r)
}
await seatCfg({ on: { prod: 'off', beta: 'all' } })

// ── 1. 後登入者取得操作權，原裝置被拒絕
{
    const u = await mk(), A = dev(), B = dev()
    let r = await call(u, A, 'seat_claim', {}); ok(r.ok && r.gen === 1 && r.took === false, 'A 進入遊戲：取得操作權 gen 1', r)
    r = await call(u, A, 'save_put', { p_data: mkSave({ gold: 1200 }), p_rev: (await sv(u)).rev }); ok(r.ok === true, 'A 存檔正常')
    r = await call(u, B, 'save_put', { p_data: mkSave({ gold: 9 }), p_rev: (await sv(u)).rev }); ok(moved(r), 'B 還沒進入遊戲：存檔被拒（moved）', r)
    r = await call(u, B, 'account_bootstrap'); ok(r && !r._err, 'B 在登入畫面同步帳號（account_bootstrap）不受影響')
    r = await call(u, B, 'seat_claim', {}); ok(r.ok && r.gen === 2 && r.took === true && typeof r.rev === 'number', 'B 進入遊戲：直接取得操作權（gen 2、took）', r)
    const rv = (await sv(u)).rev, d0 = JSON.stringify((await sv(u)).data)
    for (const [fn, a] of [['save_put', { p_data: mkSave({ gold: 5 }), p_rev: rv }], ['shop_buy', { p_k: Object.keys(CFG.pot.buy)[0], p_rev: rv, p_n: 1 }], ['run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }],
        ['run_claim', { p_rev: rv }], ['hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }], ['raid_state', {}], ['mail_delete', { p_ids: [] }], ['friend_req', { p_name: 'nobody' }], ['chat_key', { p_pub: 'x', p_nid: 'abc' }]]) {
        r = await call(u, A, fn, a); ok(moved(r) && r.details === '2', `A 被取代後：${fn} 被拒（moved，details = 目前世代）`, moved(r) ? undefined : r)
    }
    r = await call(u, A, 'seat_state'); ok(r.ok && r.mine === false && r.gen === 2, 'A 查詢：不是自己的操作權', r)
    r = await call(u, B, 'seat_state'); ok(r.ok && r.mine === true, 'B 查詢：是自己的操作權', r)
    ok((await sv(u)).rev === rv && JSON.stringify((await sv(u)).data) === d0, '存檔沒有被 A 的被拒請求改到（版本與內容都沒變）')
    r = await call(u, A, 'seat_claim', { p_take: false }); ok(r.ok === false && r.reason === 'moved', 'A 自動補取得（背景恢復、自動重連、離線進城）：B 正在用 → 拒絕', r)
    r = await call(u, A, 'claim_name', { p_name: 'seatx' + nU }); ok(!moved(r), '第一次取名（建立角色）不受操作權限制（在進入遊戲之前）', r)
    r = await call(u, A, 'seat_claim', { p_take: true }); ok(r.ok && r.gen === 3 && r.took, 'A 再按一次「進入遊戲」：取回操作權（gen 3），B 被取代', r)
    r = await call(u, B, 'save_put', { p_data: mkSave(), p_rev: (await sv(u)).rev }); ok(moved(r), 'B 之後的操作被拒', r)
}

// ── 2. 重新整理、背景恢復：同一個分頁照常；同一個瀏覽器的另一個分頁也算另一個操作階段
{
    const u = await mk(), A = dev()
    await call(u, A, 'seat_claim', {})
    A.load()
    let r = await call(u, A, 'save_put', { p_data: mkSave({ gold: 1300 }), p_rev: (await sv(u)).rev }); ok(r.ok === true, '同一個分頁重新整理（只換了這次載入）：照常存檔，不會被登出', r)
    r = await call(u, A, 'seat_claim', {}); ok(r.ok && r.gen === 1 && r.took === false, '重新整理後再進入遊戲：同一個操作權，不加世代', r)
    const T2 = A.tab2()
    r = await call(u, T2, 'save_put', { p_data: mkSave(), p_rev: (await sv(u)).rev }); ok(moved(r), '同一個瀏覽器的第二個分頁（共用登入）：沒進入遊戲前不能操作', r)
    r = await call(u, T2, 'seat_claim', {}); ok(r.ok && r.took, '第二個分頁進入遊戲：取得操作權', r)
    r = await call(u, A, 'save_put', { p_data: mkSave(), p_rev: (await sv(u)).rev }); ok(moved(r), '第一個分頁被取代', r)
    // 自動補取得：持有的一邊 10 分鐘沒動靜才成功
    await db.query(`update public.play_seats set at = now() - interval '11 minutes' where user_id = $1`, [u])
    r = await call(u, A, 'seat_claim', { p_take: false }); ok(r.ok && r.took, '自動補取得：持有的一邊 10 分鐘沒有動靜 → 成功', r)
    // 沒有分頁識別的舊用戶端
    r = await rpc(u, 'seat_claim', {}, BETA, A.sid, null); ok(r.status === 200 && r.body.reason === 'ctx', '沒有分頁識別（太舊的用戶端）：不能取得操作權', r.body)
}

// ── 3. T-A32：新裝置進城補領（run_claim）結束舊裝置那一場，照途中回報的進度發金幣；同一場只結算一次
{
    const u = await mk(), A = dev(), B = dev()
    await call(u, A, 'seat_claim', {})
    let r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); const run = r.run; await back(run, 400)
    r = await call(u, A, 'run_drop', { p_run: run, p_src: MOB, p_pr: { g: 380, t: 390, k: 600 } }); ok(r.ok === true, 'A 戰鬥中掉落正常（順便回報進度：金幣 380）', r)
    const g0 = (await sv(u)).data.gold
    r = await call(u, B, 'seat_claim', {}); ok(r.took, 'B 登入取得操作權')
    r = await call(u, A, 'run_drop', { p_run: run, p_src: MOB }); ok(moved(r), 'A 之後的掉落被拒（moved）→ A 會回到登入畫面', r)
    r = await call(u, A, 'run_settle', { p_run: run, p_rev: (await sv(u)).rev, p_t: 420, p_gold: 99999, p_kills: 700, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'retreat' }); ok(moved(r), 'A 不能自己結算（失效裝置不能改變遊戲狀態）', r)
    r = await call(u, B, 'run_claim', { p_rev: (await sv(u)).rev }); ok(r.ok && r.n === 1, 'B 進城補領：結束 A 那一場（依既有的安全中斷規則）', r.ok ? { n: r.n, live: r.live } : r)
    const s = await sv(u), rr = await q1(`select settled_at, outcome, prog from public.runs where id = $1`, [run])
    ok(rr.settled_at && s.data.gold - g0 >= 380, 'A 途中合法取得、已回報的金幣有入帳（受經過時間上限）', { delta: s.data.gold - g0, prog: rr.prog })
    r = await call(u, B, 'run_claim', { p_rev: s.rev }); ok(r.ok && r.n === 0, '再補領一次：沒有東西（不重複發獎）', r)
}

// ── 4. 沒有呼叫 seat_claim 的用戶端（開啟當下還在玩的舊版、或刻意不呼叫的）：第一個會改變狀態的請求就取得，別的操作階段一律被拒
{
    const u = await mk(), A = dev(), T2 = A.tab2(), C = dev(), OLD = 'beta.283.0'
    let r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, OLD); const run = r.run; await back(run, 200)
    const s1 = await q1(`select gen, tab from public.play_seats where user_id = $1`, [u])
    ok(r.ok && s1 && s1.gen === 1 && s1.tab === A.tab, '舊版用戶端（沒有 seat_claim）開場：這個操作階段直接取得操作權（gen 1）', { r, s1 })
    await call(u, A, 'run_drop', { p_run: run, p_src: MOB }, OLD)
    r = await call(u, T2, 'run_claim', { p_rev: (await sv(u)).rev }, OLD); ok(moved(r), '同一個瀏覽器的另一個分頁（舊版）：補領被拒，A 那一場不會被結束', r)
    r = await call(u, C, 'save_put', { p_data: mkSave({ gold: 1 }), p_rev: (await sv(u)).rev }, OLD); ok(moved(r), '另一台裝置（舊版，不呼叫 seat_claim）：存檔被拒——不呼叫 seat_claim 也繞不過', r)
    r = await call(u, C, 'save_put', { p_data: mkSave({ gold: 1 }), p_rev: (await sv(u)).rev }, PROD.replace('prod', 'beta').replace('284', '999')); ok(moved(r), '改版本號假裝新版也一樣被拒', r)
    r = await call(u, A, 'run_drop', { p_run: run, p_src: MOB }, OLD); ok(r.ok === true || r.reason === 'limit', 'A 那一場照常繼續', r)
    r = await call(u, T2, 'seat_claim', { p_take: false }); ok(r.ok === false && r.reason === 'moved', '另一個分頁的自動補取得：A 還在用，不搶', r)
    // 15 分鐘沒有動靜 → 新版的分頁按「進入遊戲」取代，上一場補領
    await db.query(`update public.runs set last_at = now() - interval '16 minutes', started_at = started_at - interval '16 minutes' where id = $1`, [run])
    r = await call(u, T2, 'seat_claim', {}); ok(r.ok && r.took && r.gen === 2, '新版分頁按「進入遊戲」：取代（gen 2）', r)
    r = await call(u, T2, 'run_claim', { p_rev: (await sv(u)).rev }); ok(r.ok && r.n === 1, '取代後補領 A 那一場（依安全中斷規則，只一次）', r)
    r = await call(u, A, 'run_drop', { p_run: run, p_src: MOB }, OLD); ok(moved(r), '舊版的 A 之後的請求被拒', r)
    // 同一個分頁留下的（重新整理、閃退）→ 立刻補領
    r = await call(u, T2, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); const run2 = r.run; await back(run2, 200)
    await call(u, T2, 'run_drop', { p_run: run2, p_src: MOB })
    T2.load(); r = await call(u, T2, 'run_claim', { p_rev: (await sv(u)).rev }); ok(r.ok && r.n === 1, '同一個分頁重新整理後進城：上一場立刻補領（閃退復原照舊）', r)
    // 沒有分頁識別或工作階段（更舊的用戶端、自製請求）：帳號還沒有操作權時也不能取得，一律拒絕
    const u2 = await mk(), N = dev()
    const raw = await rpc(u2, 'save_put', { p_data: mkSave({ gold: 2 }), p_rev: (await sv(u2)).rev }, BETA, N.sid, '')
    const raw2 = await rpc(u2, 'save_put', { p_data: mkSave({ gold: 2 }), p_rev: (await sv(u2)).rev }, BETA, null, N.ctx())
    ok(raw.status === 400 && raw.body.hint === 'moved' && raw2.status === 400 && raw2.body.hint === 'moved' && !(await q1(`select 1 x from public.play_seats where user_id = $1`, [u2])),
        '沒有分頁識別／沒有工作階段的請求：拒絕，也不會取得操作權', { a: raw.status, b: raw2.status })
    // 開啟時要求的最低版本：restart_state 回報給用戶端（舊版在城鎮輪詢時自動更新）；沒開的站不受影響
    await seatCfg({ on: { prod: 'off', beta: 'all' }, minv: { prod: 999, beta: 284 } }) // 各站分開：沒開的站即使設了也不要求
    const rb = (await rpc(null, 'restart_state', { p_ch: 'beta' })).body, rp = (await rpc(null, 'restart_state', { p_ch: 'prod' })).body
    ok(rb.min_v === 284 && rp.min_v === 0, 'restart_state：開啟的站回報自己的 seat.minv（284），沒開的站照舊（0，即使設了 999）', { beta: rb.min_v, prod: rp.min_v })
    r = await call(u, T2, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, OLD); ok(r.ok === true, '最低版本只是提示更新：正在玩的舊版（持有操作權）結算不受影響', r)
    await seatCfg({ on: { prod: 'off', beta: 'all' } })
}

// ── 5. 內測服（prod 站沒開）：完全照舊
{
    const u = await mk(), A = dev(), B = dev()
    await call(u, A, 'seat_claim', {}) // Beta 上取得
    let r = await call(u, B, 'save_put', { p_data: mkSave({ gold: 1500 }), p_rev: (await sv(u)).rev }, PROD); ok(r.ok === true, '內測服的請求：不檢查操作權', r)
    r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, PROD); const run = r.run; await back(run, 200)
    await call(u, A, 'run_drop', { p_run: run, p_src: MOB }, PROD)
    r = await call(u, B, 'run_claim', { p_rev: (await sv(u)).rev }, PROD); ok(r.ok && r.n === 1 && !r.live, '內測服的補領：照舊規則（不分分頁）', r)
}

// ── 6. T-A33：換裝置被取代的那一場不再觸發安全事件；不同的 3 場以上才通報
{
    const u = await mk(), A = dev()
    const ev0 = (await q1(`select count(*)::int c from public.ops_events where kind = 'security'`)).c
    await call(u, A, 'seat_claim', {})
    let r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); const ra = r.run; await back(ra, 400)
    r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); await back(r.run, 400)
    let rej = 0; for (let i = 0; i < 5; i++) { r = await call(u, A, 'run_drop', { p_run: ra, p_src: MOB }); if (r.reason === 'sup') rej++ }
    const ev1 = (await q1(`select count(*)::int c from public.ops_events where kind = 'security'`)).c
    ok(rej === 5 && ev1 === ev0, '同一場被取代後要求 5 次掉落：全部拒絕，但不發安全警報', { rej, ev: ev1 - ev0 })
    const runs = [ra]
    for (let k = 0; k < 2; k++) { r = await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); runs.push(r.run); await back(r.run, 400) }
    await call(u, A, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' })
    for (const x of runs) await call(u, A, 'run_drop', { p_run: x, p_src: MOB })
    const ev2 = (await q1(`select count(*)::int c from public.ops_events where kind = 'security'`)).c
    ok(ev2 > ev0, '3 場不同的舊場次都還在要掉落（同時多開）：照常通報', { ev: ev2 - ev0 })
}

// ── 7. 聊天身分：取得操作權時，前一個操作階段的聊天金鑰失效
{
    const u = await mk(), A = dev(), B = dev()
    await call(u, A, 'seat_claim', {})
    await db.query(`insert into public.chat_keys (kid, user_id, env, nid, pub, exp) values ('kseattest000001', $1, 'beta', 'abc', 'x', now() + interval '3 hours'), ('kseattest000002', $1, 'prod', 'abd', 'x', now() + interval '3 hours')`, [u])
    await call(u, B, 'seat_claim', {})
    const k = await q1(`select (select exp <= now() from public.chat_keys where kid = 'kseattest000001') b, (select exp > now() from public.chat_keys where kid = 'kseattest000002') p`)
    ok(k.b === true && k.p === true, 'Beta 的舊聊天金鑰失效（城鎮重複角色、私訊不再送到舊裝置）；沒開的內測服金鑰不動', k)
}

// ── 8. 團本：被取代的一方拿不到房間狀態與金鑰
{
    const u = await mk(), A = dev(), B = dev()
    await call(u, A, 'seat_claim', {})
    let r = await call(u, A, 'raid_state', {}); ok(!moved(r), 'A 持有操作權：團本狀態正常', r._err ? r : undefined)
    await call(u, B, 'seat_claim', {})
    r = await call(u, A, 'raid_state', {}); ok(moved(r), 'A 被取代：團本狀態（含開戰金鑰）被拒，不會再自動進場', r)
    r = await call(u, B, 'raid_state', {}); ok(!moved(r), 'B：團本狀態正常')
}

// ── 10. 自動狩獵：舊裝置狩獵中被取代 → 那一場由新裝置補領結清，每日額度只算一次，兩邊不會同時狩獵
{
    const u = await mk(), A = dev(), B = dev()
    await call(u, A, 'seat_claim', {})
    let r = await call(u, A, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); const ha = r.run
    ok(r.ok === true && r.hunt && r.hunt.left_s > 3000, 'A 開始自動狩獵', r.hunt && r.hunt.left_s)
    await back(ha, 600); await db.query(`update public.hunt_runs set at = at - interval '600 seconds' where run = $1`, [ha])
    await call(u, A, 'run_drop', { p_run: ha, p_src: MOB, p_pr: { g: 500, t: 590, k: 900 } })
    r = await call(u, B, 'seat_claim', {}); ok(r.took, 'B 登入取得操作權')
    r = await call(u, A, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); ok(moved(r), 'A 的自動狩獵不能再開下一場（moved）', r)
    r = await call(u, A, 'hunt_report', { p_run: ha, p_secs: 600 }); ok(moved(r), 'A 不能回報狩獵時間', r)
    r = await call(u, B, 'run_claim', { p_rev: (await sv(u)).rev }); ok(r.ok && r.n === 1, 'B 進城補領：A 的狩獵場次結清', r.ok ? { n: r.n } : r)
    r = await call(u, B, 'hunt_state'); ok(r.on && r.used_s >= 590 && r.used_s <= 700 && !r.open, 'B 看到的每日額度：A 已用的時間只算一次、沒有進行中的場次', { used: r.used_s, left: r.left_s, open: r.open })
    r = await call(u, B, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); ok(r.ok === true && r.hunt.left_s <= 3600 - 590, 'B 接著自動狩獵：剩餘額度正確', r.hunt && r.hunt.left_s)
}

// ── 9. 涵蓋檢查：所有對玩家開放、會寫入資料的函式（包括透過內部函式寫入的），不是一開始就檢查操作權，就是在明列的例外（每一個都要有理由）
{
    const FREE = {
        account_bootstrap: '登入：取得角色與存檔，還沒有操作階段', account_ref: '登入：帳號編號', terms_accept: '登入：同意條款在取得操作權之前，只新增自己的同意紀錄，不碰存檔與資產', seat_claim: '操作權本身', seat_state: '操作權本身',
        handoff_new: '訪客換瀏覽器接續：帳號層級，換手時本來就不是原本的操作階段', handoff_state: '同上', handoff_claim: '同上', handoff_ack: '同上', handoff_cancel: '同上',
        bug_submit: '回報問題：不改變遊戲狀態', bug_mine: '同上（已讀）', bug_shot: '同上（截圖）', bug_unseen: '唯讀', chat_report: '檢舉：不改變遊戲狀態', voice_report: '檢舉：不改變遊戲狀態',
        name_problem: '唯讀', name_problem_for: '唯讀', mail_list: '唯讀查詢（只清掉過期信件）', mail_count: '唯讀查詢', title_list: '唯讀查詢（只順手拿掉到期的佩戴）',
        stall_list: '唯讀查詢（只寫查詢頻率）', stall_view: '唯讀查詢', rank_get: '唯讀查詢（快取）', job_rank_get: '唯讀查詢（快取）', char_view: '唯讀查詢（只寫查詢頻率）', hunt_state: '唯讀查詢',
        pvp_board: '唯讀查詢（只寫查詢頻率）', pvp_list: '唯讀查詢（只寫查詢頻率）', pvp_replay: '唯讀查詢（只寫查詢頻率）', cbt_record: '封測紀錄：唯讀查詢，只把算好的結果存成自己的快取',
        mqtt_ok: '中繼站驗證', is_gm: '唯讀', ops_state: '唯讀', restart_state: '唯讀' }
    const scan = async () => {
        const all = (await db.query(`select p.proname n, p.provolatile v, p.prosrc src, has_function_privilege('authenticated', p.oid, 'execute') a from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public'`)).rows
        const F = new Map() // 名稱 → { w: 會不會寫入（含呼叫到的函式）, chk: 自己有沒有檢查, calls }
        for (const r of all) {
            const src = r.src.replace(/--[^\n]*/g, ''), o = F.get(r.n) || { a: false, v: false, w: false, chk: true, calls: new Set() }
            o.a ||= r.a; o.v ||= r.v === 'v'; o.w ||= /\b(insert\s+into|update|delete\s+from)\s+(only\s+)?(public\.)?[a-z_]+/i.test(src.replace(/for\s+(no\s+key\s+)?update/gi, ''))
            o.chk &&= /_seat_chk\(|_ops_gate\(/.test(src); for (const m of src.matchAll(/\b([a-z_0-9]+)\s*\(/g)) o.calls.add(m[1]); F.set(r.n, o)
        }
        for (let ch = true; ch;) { ch = false; for (const o of F.values()) if (!o.w && [...o.calls].some((c) => F.get(c) && F.get(c).w)) { o.w = true; ch = true } }
        const open = [...F].filter(([n, o]) => o.a && !/^(_|gm_|ops_)/.test(n))
        return { F, open, miss: open.filter(([n, o]) => (o.v || o.w) && !(n in FREE) && !o.chk).map(([n]) => n), inner: [...F].filter(([n, o]) => o.a && n[0] === '_').map(([n]) => n) }
    }
    const a = await scan()
    ok(a.miss.length === 0, `對玩家開放、會寫入的函式都有操作權檢查（${a.open.length} 個開放函式）`, a.miss)
    ok(Object.keys(FREE).every((n) => a.F.has(n)), '例外名單裡沒有已經不存在的函式', Object.keys(FREE).filter((n) => !a.F.has(n)))
    ok(Object.keys(FREE).every((n) => !a.F.get(n) || !a.F.get(n).chk || n === 'seat_claim' || n === 'handoff_new'), '例外名單裡沒有其實已經有檢查的函式', Object.keys(FREE).filter((n) => a.F.get(n) && a.F.get(n).chk))
    // 這個檢查真的抓得到新漏接的函式：直接寫入、透過內部函式寫入（自己標成 stable 也一樣）、只在註解裡寫了檢查
    await db.exec(`create function public.zz_direct() returns void language sql as $$ update public.saves set updated_at = now() where user_id = auth.uid() $$;
        create function public._zz_in() returns void language plpgsql as $$ begin delete from public.mails where false; end $$;
        create function public.zz_inner() returns void language plpgsql stable as $$ begin perform public._zz_in(); end $$;
        create function public.zz_note() returns void language plpgsql as $$ begin -- public._seat_chk(
            perform public._zz_in(); end $$;
        create function public.zz_good() returns void language plpgsql as $$ begin perform public._seat_chk(null); perform public._zz_in(); end $$;
        revoke execute on function public._zz_in() from public, anon, authenticated;
        grant execute on function public.zz_direct(), public.zz_inner(), public.zz_note(), public.zz_good() to authenticated`)
    const b = await scan()
    ok(b.miss.sort().join() === 'zz_direct,zz_inner,zz_note', '新增沒有檢查的函式時抓得到（直接寫入、透過內部函式寫入、只寫在註解裡）；有檢查的不會誤報', b.miss)
    await db.exec('drop function public.zz_direct(), public.zz_inner(), public.zz_note(), public.zz_good(), public._zz_in()')
}

console.log(fail ? `\n✗ ${fail} 項失敗` : '\n✓ 全部通過')
process.exit(fail ? 1 : 0)
