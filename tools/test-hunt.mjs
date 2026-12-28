// 自動狩獵・冒險者月卡的伺服器測試（PGlite，正式的 schema.sql＋loot.sql）：node tools/test-hunt.mjs
// 開放對象（站別／角色）、每日免費時間（回報、不回報、重複回報、灌水回報、還在進行中就回報、同時開場、跨日重置、額度用完仍可手動出征）、
// 月卡（只能寄給測試帳號、領信、存檔拿不掉也變不出來、使用／延長／到期、不扣免費時間）、每日鑽石（一天一次、沒月卡不發、資產檢查不誤報）、
// 不能賣／不能擺攤、GM 調整與營運開關、權限。
// PGlite 只有一條連線，沒辦法真的同時送兩個請求：同時開場／同時領鑽石以連續送出驗證（第二個被拒絕），真正的互斥靠帳號列鎖與唯一索引。
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const BETA = 'beta.276.0', PROD = 'prod.276.0'
const call = async (u, fn, a = {}, ch = PROD) => { const r = await rpc(u, fn, a, ch); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => (await db.query(`select data, rev from public.saves where user_id = $1`, [u])).rows[0]
const mkSave = (o = {}) => ({ ep: 1, gold: 0, cls: 'knight', bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const cnt = (d, k) => [...(d.bag || []), ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const mk = async (email, role = 'player') => {
    const u = email ? await user(email) : await anon(); await call(u, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2 where id = $1`, [u, role])
    await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 })
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0) on conflict do nothing`, [u, Object.keys(C.dg)[0]]) // 自動狩獵只開放通關過的副本・難度：測試帳號先當作通關過第一個副本的普通
    return u
}
const q1 = async (sql, a = []) => (await db.query(sql, a)).rows[0]
const back = (run, s) => db.query(`update public.hunt_runs set at = at - make_interval(secs => $2) where run = $1`, [run, s]).then(() => db.query(`update public.runs set started_at = started_at - make_interval(secs => $2) where id = $1`, [run, s]))
const settle = (run) => db.query(`update public.runs set settled_at = now() where id = $1`, [run])
const clearRate = (u) => db.query(`delete from public.runs where user_id = $1 and settled_at is not null`, [u]) // 10 分鐘 12 場的開場上限（測試會開很多場）
const DG = Object.keys(C.dg)[0]
const start = (u, ch = BETA) => call(u, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, ch)
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
const HC = (await q1(`select v from public.game_config where k = 'hunt'`)).v

// ── 0. 設定
ok(HC.on.prod === 'off' && HC.on.beta === 'tester' && HC.unl.prod === 'off' && HC.unl.beta === 'off', '預設：正式站關閉、Beta 只開放測試帳號、沒有全員不限時', HC)
ok(HC.free_s === 3600 && HC.card.days === 30 && HC.card.dia === 200, '每日免費 60 分鐘、月卡 30 天、每日 200 鑽石')
ok(C.stack.mcard === 99 && C.items.mcard && !('sell' in C.items.mcard) && !(C.val && 'mcard' in C.val), '月卡是受管制的道具：可堆疊、沒有賣價、不在可用金幣換算的清單')

const gm = await mk('gm@example.com', 'gm'), t1 = await mk('t1@example.com', 'tester'), t2 = await mk('t2@example.com', 'tester'), pl = await mk('p1@example.com'), gs = await mk(null)

await db.query(`update public.game_config set v = jsonb_set(v, '{fair}', '{"prod":"off","beta":"off"}') where k = 'hunt'`) // 下面先驗舊規則（正式站目前的行為）；T-K04 的新規則在後面單獨驗
// ── 1. 開放對象
let r = await call(pl, 'hunt_state'); ok(r.on === false, '一般玩家在正式站：關閉')
r = await call(pl, 'hunt_state', {}, BETA); ok(r.on === false && r.env === 'prod', '一般玩家送 Beta 標頭：仍算正式站、關閉', r)
r = await call(gs, 'hunt_state', {}, BETA); ok(r.on === false, '訪客（一般玩家）送 Beta 標頭：關閉')
r = await call(t1, 'hunt_state'); ok(r.on === false && r.env === 'prod', '測試帳號在正式站：關閉')
r = await call(t1, 'hunt_state', {}, BETA); ok(r.on === true && r.env === 'beta' && r.left_s === 3600 && r.used_s === 0 && r.card.on === false && r.unl === false, '測試帳號在 Beta：開放，剩 60 分鐘', r)
ok(r.reset > r.now && r.reset - r.now <= 86400000 && new Date(r.reset + 8 * 3600000).getUTCHours() === 0 && new Date(r.reset + 8 * 3600000).getUTCMinutes() === 0, '重置時間＝台灣時間下一個 00:00')
r = await start(pl, PROD); ok(r.ok === false && r.reason === 'hunt_off', '一般玩家不能用自動狩獵開場', r)
r = await start(pl, BETA); ok(r.ok === false && r.reason === 'hunt_off', '一般玩家送 Beta 標頭也不行')
ok((await q1(`select count(*)::int c from public.runs where user_id = $1`, [pl])).c === 0, '被拒絕時沒有開出場次')
r = await call(pl, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); ok(r.ok === true, '手動出征不受影響')

// ── 2. 免費時間：開場、回報、重複回報
r = await start(t1); ok(r.ok === true && r.run && r.hunt.left_s === 3600, '測試帳號在 Beta 開場', r)
const run1 = r.run
let h = await q1(`select * from public.hunt_runs where run = $1`, [run1]); ok(h && h.free === true && h.env === 'beta' && h.closed_at === null, '場次記成「用免費時間」')
r = await call(t1, 'hunt_report', { p_run: run1, p_secs: 100 }, BETA); ok(r.ok === false && r.reason === 'live', '場次還在進行中：不接受回報', r)
await back(run1, 600)
r = await call(t1, 'hunt_state', {}, BETA); ok(r.left_s <= 3000 && r.left_s >= 2990, '進行中的場次先算進已用（剩約 50 分鐘）', r.left_s)
await settle(run1)
r = await call(t1, 'hunt_report', { p_run: run1, p_secs: 500 }, BETA); ok(r.ok === true && r.secs === 500 && r.hunt.left_s === 3100 && r.hunt.used_s === 500, '結算後回報 500 秒：剩 3100 秒', r)
r = await call(t1, 'hunt_report', { p_run: run1, p_secs: 1 }, BETA); ok(r.ok === true && r.secs === 500 && r.hunt.left_s === 3100, '同一場重複回報：不重複計算、也改不了', r)
r = await call(t2, 'hunt_report', { p_run: run1, p_secs: 0 }, BETA); ok(r.ok === false && r.reason === 'norun', '別人的場次不能回報')
r = await call(t1, 'hunt_report', { p_run: '00000000-0000-0000-0000-000000000001', p_secs: 0 }, BETA); ok(r.reason === 'norun', '不存在的場次')

// 回報超過實際經過時間 → 以實際為準；負數 → 0
r = await start(t1); const run2 = r.run; await back(run2, 300); await settle(run2)
r = await call(t1, 'hunt_report', { p_run: run2, p_secs: 99999 }, BETA); ok(r.secs >= 300 && r.secs <= 302 && r.hunt.used_s >= 800 && r.hunt.used_s <= 802, '回報超過實際經過時間：只算實際經過的', r)
r = await start(t1); const run3 = r.run; await back(run3, 120); await settle(run3)
r = await call(t1, 'hunt_report', { p_run: run3, p_secs: -50 }, BETA); ok(r.secs === 0, '負數當成 0', r)
const used3 = r.hunt.used_s

// ── 3. 不回報（重新整理、斷線、換裝置）：整場經過時間都算
r = await start(t1); const run4 = r.run; await back(run4, 900)
r = await start(t1); const run5 = r.run // 新的一場取代舊的（run_start 的同時只有一場）
h = await q1(`select * from public.hunt_runs where run = $1`, [run4]); ok(h.closed_at !== null && h.secs >= 900 && h.secs <= 902, '沒有回報就被新場次取代：整場 900 秒都算', h)
ok(r.hunt.used_s >= used3 + 900 && r.hunt.used_s <= used3 + 903, '已用時間跟著增加', r.hunt)
r = await call(t1, 'hunt_report', { p_run: run4, p_secs: 5 }, BETA); ok(r.secs >= 900, '事後補回報比較小的數字：沒有用')
await back(run5, 200); await settle(run5)
r = await call(t1, 'hunt_state', {}, BETA); h = await q1(`select * from public.hunt_runs where run = $1`, [run5])
ok(h.closed_at !== null && h.secs >= 200 && h.secs <= 202, '已結算但沒回報：下次查詢時結清（整場經過時間）', h)

// ── 4. 額度用完
await clearRate(t1)
r = await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { used_s: 3590 }, p_reason: '測試：額度快用完' }); ok(r.ok === true, 'GM 設定今天已用秒數')
r = await start(t1); ok(r.ok === true && r.hunt.left_s === 10, '還剩 10 秒：可以開場', r.hunt)
const run6 = r.run; await back(run6, 700)
r = await call(t1, 'hunt_state', {}, BETA); ok(r.left_s === 0 && r.used_s === 3600, '場次進行中額度用完：剩 0（顯示不超過上限）', r)
r = await start(t1); ok(r.ok === false && r.reason === 'quota' && r.hunt.left_s === 0, '進行中的場次已經把額度用完：不能再開（同時開好幾場也一樣）', r)
ok((await q1(`select sup from public.runs where id = $1`, [run6])).sup === null, '被拒絕的開場沒有動到進行中的場次（可以正常打完）')
await settle(run6)
r = await call(t1, 'hunt_report', { p_run: run6, p_secs: 650 }, BETA); ok(r.ok === true && r.secs === 650 && r.hunt.left_s === 0, '用完額度的那一場照常結算、回報')
r = await start(t1); ok(r.ok === false && r.reason === 'quota', '額度用完：不能再自動出征')
r = await call(t1, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, BETA); ok(r.ok === true, '額度用完仍然可以手動出征')
r = await start(t2); ok(r.ok === true && r.hunt.left_s === 3600, '別的帳號不受影響（以帳號計算）')
// 換職業不重置（額度不看職業）
r = await call(t1, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'mage' }, BETA); ok(r.ok === false && r.reason === 'quota', '換職業不會重置額度')

// ── 5. 跨日重置：昨天的用量不算今天、不累積
await db.query(`update public.hunt_day set day = day - 1 where user_id = $1`, [t1])
await db.query(`update public.hunt_runs set day = day - 1 where user_id = $1`, [t1])
r = await call(t1, 'hunt_state', {}, BETA); ok(r.left_s === 3600 && r.used_s === 0, '台灣日期換日：回到 60 分鐘（昨天沒用完的不累積、用超過的也不倒扣）', r)
await clearRate(t1)
r = await start(t1); ok(r.ok === true, '換日後可以再開場'); const run7 = r.run
// 跨日的場次算在開場那一天
await db.query(`update public.hunt_runs set day = day - 1 where run = $1`, [run7]); await back(run7, 400); await settle(run7)
r = await call(t1, 'hunt_report', { p_run: run7, p_secs: 400 }, BETA); ok(r.hunt.used_s === 0 && r.hunt.left_s === 3600, '跨日的場次算在開場那一天，不佔新的一天')

// ── 6. 月卡：發放
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: pl, p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 1 }] }); ok(r._err && /mcard locked/.test(r.message), '還沒對所有玩家開放：不能寄給一般玩家', r)
r = await call(gm, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 1 }] }); ok(r._err && /mcard locked/.test(r.message), '不能全服發送')
r = await call(t1, 'gm_mail_send', { p_target: 'one', p_user: t1, p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 1 }] }); ok(r._err === 403, '不是 GM 不能寄信')
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: t1, p_sender: '', p_title: '冒險者月卡', p_body: '測試', p_items: [{ k: 'mcard', n: 2 }] }); ok(!r._err, 'GM 寄給單一測試帳號', r)
let ml = await call(t1, 'mail_list', {}, BETA); const mid = (Array.isArray(ml) ? ml : ml.list || ml.mails || [])[0]
r = await call(t1, 'mail_claim', { p_ids: [mid.id], p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === true && cnt(r.data, 'mcard') === 2, '領信：背包有 2 張月卡', r.reason)
r = await call(t1, 'hunt_state', {}, BETA); ok(r.card.on === false && r.card.until === null, '還沒使用：不開始計算期限')

// 存檔：拿不掉、變不出來
let s = await sv(t1), d2 = JSON.parse(JSON.stringify(s.data)); d2.bag = d2.bag.map((o) => (o && o.k === 'mcard' ? null : o))
r = await call(t1, 'save_put', { p_data: d2, p_rev: s.rev }, BETA); s = await sv(t1); ok(cnt(s.data, 'mcard') === 2, '用戶端存檔把月卡拿掉（丟棄、舊版用戶端不認得）：伺服器放回去', r)
d2 = JSON.parse(JSON.stringify(s.data)); d2.bag[d2.bag.findIndex((o) => o && o.k === 'mcard')].n = 9
r = await call(t1, 'save_put', { p_data: d2, p_rev: s.rev }, BETA); s = await sv(t1); ok(cnt(s.data, 'mcard') === 2, '用戶端存檔把月卡變多：不採用')
s = await sv(pl); d2 = JSON.parse(JSON.stringify(s.data)); d2.bag = [{ k: 'mcard', n: 1 }]
r = await call(pl, 'save_put', { p_data: d2, p_rev: s.rev }); s = await sv(pl); ok(cnt(s.data, 'mcard') === 0, '一般玩家憑空放一張月卡：被拿掉')
// 不能賣、不能擺攤
s = await sv(t1); const mu = s.data.bag.find((o) => o && o.k === 'mcard')
if (mu.u != null) { r = await call(t1, 'shop_sell', { p_uids: [mu.u], p_rev: s.rev }, BETA); ok(cnt((await sv(t1)).data, 'mcard') === 2 && (await sv(t1)).data.gold === s.data.gold, '賣給商人：賣不掉', r) } else ok(true, '月卡沒有識別碼：商人收購介面選不到（shop_sell 只收有識別碼的道具）')
r = await call(t1, 'stall_open', { p_name: '月卡攤', p_x: 0, p_y: 0, p_color: 0, p_items: [{ k: 'mcard', n: 1, price: 100 }], p_rev: (await sv(t1)).rev, p_cur: 'dia' }, BETA); ok(!r.ok && cnt((await sv(t1)).data, 'mcard') === 2, '擺攤：不能上架', r)

// ── 7. 月卡：使用、延長、到期
r = await call(t1, 'mcard_use', { p_rev: 0 }, BETA); ok(r.ok === false && r.reason === 'stale', '存檔版本不對：不使用')
r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev }, PROD); ok(r.ok === false && r.reason === 'off' && cnt((await sv(t1)).data, 'mcard') === 2, '正式站沒開放：不能使用、道具不扣', r)
r = await call(pl, 'mcard_use', { p_rev: (await sv(pl)).rev }); ok(r.ok === false && r.reason === 'off', '一般玩家：不能使用')
const tU = Date.now()
r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev }, BETA)
ok(r.ok === true && cnt(r.data, 'mcard') === 1 && r.hunt.card.on === true && Math.abs(r.hunt.card.until - (tU + 30 * 86400000)) < 60000, '使用一張：扣 1 張、30 天後到期', r.hunt && r.hunt.card)
ok(r.rev === (await sv(t1)).rev, '存檔版本 +1 並回傳')
const u1 = r.hunt.card.until
r = await call(t1, 'mcard_use', { p_rev: r.rev - 1 }, BETA); ok(r.ok === false && r.reason === 'stale' && cnt((await sv(t1)).data, 'mcard') === 1, '重送同一個請求（舊版本）：不會再扣一張', r)
r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === true && cnt(r.data, 'mcard') === 0 && Math.abs(r.hunt.card.until - (u1 + 30 * 86400000)) < 2000, '已經有效時再用一張：延長 30 天', r.hunt && r.hunt.card)
r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === false && r.reason === 'noitem', '沒有月卡了')
ok((await q1(`select count(*)::int c from public.mcard_log where user_id = $1 and ev = 'use'`, [t1])).c === 2 && (await q1(`select count(*)::int c from public.audit_log where actor = $1 and action = 'mcard_use'`, [t1])).c === 2, '使用紀錄與稽核各 2 筆')
r = await call(t1, 'hunt_state'); ok(r.on === false && r.card.on === false, '月卡只在使用的那一站有效（正式站看不到 Beta 的月卡）', r)

// 月卡期間：不扣免費時間
await clearRate(t1)
await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { used_s: 3600 }, p_reason: '測試：免費時間已用完' })
r = await start(t1); ok(r.ok === true, '免費時間用完但月卡有效：可以開場'); const run8 = r.run
h = await q1(`select * from public.hunt_runs where run = $1`, [run8]); ok(h.free === false, '場次記成「月卡」')
await back(run8, 5000); await settle(run8)
r = await call(t1, 'hunt_report', { p_run: run8, p_secs: 4000 }, BETA); h = await q1(`select * from public.hunt_day where user_id = $1 and env = 'beta' and day = (now() at time zone 'Asia/Taipei')::date`, [t1])
ok(r.ok === true && h.used_s === 3600 && h.card_s === 4000, '月卡期間的時間另外統計，不扣免費時間', h)
await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { used_s: 0 }, p_reason: '測試：歸零' })
r = await start(t1); const run9 = r.run; await back(run9, 100); await settle(run9); r = await call(t1, 'hunt_report', { p_run: run9, p_secs: 100 }, BETA); ok(r.hunt.left_s === 3600, '月卡有效期間不消耗每日免費額度')

// ── 8. 每日鑽石
r = await call(t2, 'mcard_daily', { p_rev: (await sv(t2)).rev }, BETA); ok(r.ok === false && r.reason === 'nocard', '沒有月卡：不發')
r = await call(pl, 'mcard_daily', { p_rev: (await sv(pl)).rev }); ok(r.ok === false && r.reason === 'off', '一般玩家：不發')
const dia0 = (await sv(t1)).data.dia || 0
r = await call(t1, 'hunt_state', {}, BETA); ok(r.daily.got === false && r.daily.n === 200, '今天還沒領')
r = await call(t1, 'mcard_daily', { p_rev: 0 }, BETA); ok(r.ok === false && r.reason === 'stale' && ((await sv(t1)).data.dia || 0) === dia0, '存檔版本不對：不發、也不記成已領')
r = await call(t1, 'hunt_state', {}, BETA); ok(r.daily.got === false, '失敗的請求沒有留下已領紀錄')
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === true && r.n === 200 && r.data.dia === dia0 + 200 && r.hunt.daily.got === true, '領到 200 鑽石', r.reason)
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === false && r.reason === 'done' && (await sv(t1)).data.dia === dia0 + 200, '同一天第二次：不發')
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, PROD); ok(r.ok === false, '換站別也不能再領')
ok((await q1(`select count(*)::int c from public._asset_check() x where x.user_id = $1 and x.kind = 'dia_mismatch'`, [t1])).c === 0, '資產檢查：月卡鑽石不算異常')
s = await sv(t1); d2 = JSON.parse(JSON.stringify(s.data)); d2.dia += 500
await call(t1, 'save_put', { p_data: d2, p_rev: s.rev }, BETA); ok((await sv(t1)).data.dia === dia0 + 200, '用戶端存檔把鑽石變多：不採用')
// 隔天（把紀錄挪到昨天）：可以再領一次；兩張月卡不疊加（一天還是一次）
await db.query(`update public.mcard_log set day = day - 1 where user_id = $1 and ev = 'daily'`, [t1])
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === true && r.data.dia === dia0 + 400, '隔天再領一次（用過兩張月卡也是一天 200）')
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.reason === 'done', '隔天的第二次：不發')
ok((await q1(`select coalesce(sum(v), 0)::int c from public.econ_daily where m = 'dia_in:mcard'`)).c === 400, '經濟統計：dia_in:mcard 400')
// 沒登入的那一天不補發：只有今天能領（沒有「補領昨天」的參數與路徑）
ok((await q1(`select count(*)::int c from public.mcard_log where user_id = $1 and ev = 'daily'`, [t1])).c === 2, '每日紀錄 2 筆（昨天、今天）')

// ── 8b. 封測用七日月卡（mcard7）：同樣受管制，效果相同、只有 7 天，期限和 30 天月卡接在一起算
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: pl, p_sender: '', p_title: '七日月卡', p_body: '', p_items: [{ k: 'mcard7', n: 1 }] }); ok(r._err && /mcard locked/.test(r.message), '七日月卡：還沒對所有玩家開放時不能寄給一般玩家', r)
r = await call(gm, 'gm_mail_send', { p_target: 'all', p_user: null, p_sender: '', p_title: '七日月卡', p_body: '', p_items: [{ k: 'mcard7', n: 1 }] }); ok(r._err && /mcard locked/.test(r.message), '七日月卡：不能全服發送')
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: t1, p_sender: '', p_title: '七日月卡', p_body: '封測', p_items: [{ k: 'mcard7', n: 2 }] }); ok(!r._err, '七日月卡：GM 寄給單一測試帳號', r)
ml = await call(t1, 'mail_list', {}, BETA); { const m7 = (Array.isArray(ml) ? ml : ml.list || ml.mails || []).find((m) => !m.claimed_at && JSON.stringify(m.items || '').includes('mcard7'))
    r = await call(t1, 'mail_claim', { p_ids: [m7.id], p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === true && cnt(r.data, 'mcard7') === 2, '領信：背包有 2 張七日月卡', r.reason) }
s = await sv(t1); d2 = JSON.parse(JSON.stringify(s.data)); d2.bag = d2.bag.map((o) => (o && o.k === 'mcard7' ? null : o))
await call(t1, 'save_put', { p_data: d2, p_rev: s.rev }, BETA); ok(cnt((await sv(t1)).data, 'mcard7') === 2, '用戶端存檔把七日月卡拿掉：伺服器放回去')
s = await sv(pl); d2 = JSON.parse(JSON.stringify(s.data)); d2.bag = [{ k: 'mcard7', n: 3 }]
await call(pl, 'save_put', { p_data: d2, p_rev: s.rev }); ok(cnt((await sv(pl)).data, 'mcard7') === 0, '一般玩家憑空放七日月卡：被拿掉')
r = await call(t1, 'shop_sell', { p_items: [{ k: 'mcard7', n: 1 }], p_rev: (await sv(t1)).rev }, BETA); ok(!(r && r.ok === true) && cnt((await sv(t1)).data, 'mcard7') === 2, '七日月卡不能賣給商人', r)
{ const u0 = (await call(t1, 'hunt_state', {}, BETA)).card.until
    r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev, p_k: 'mcard7' }, BETA); ok(r.ok === true && cnt(r.data, 'mcard7') === 1 && Math.abs(r.hunt.card.until - (u0 + 7 * 86400000)) < 2000, '使用七日月卡：期限接在現有月卡後面延長 7 天', r)
    r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev, p_k: 'mcard' }, BETA); ok(r.ok === false && r.reason === 'noitem' && cnt((await sv(t1)).data, 'mcard7') === 1, '指定 30 天月卡但背包只有七日月卡：不會拿七日的去抵')
    r = await call(t1, 'mcard_use', { p_rev: (await sv(t1)).rev, p_k: 'pot_r' }, BETA); ok(r.ok === false && r.reason === 'noitem', '亂填道具代號：當成 30 天月卡處理，不會扣別的道具', r)
    r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.reason === 'done', '七日月卡不會讓今天的每日鑽石多領一次')
    ok((await q1(`select detail ->> 'k' k, n from public.mcard_log where user_id = $1 and ev = 'use' order by at desc limit 1`, [t1])).k === 'mcard7', '使用紀錄記下是哪一種月卡（7 天）') }
// 沒有月卡的帳號只靠一張七日月卡：7 天、每日鑽石照發
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: t2, p_sender: '', p_title: '七日月卡', p_body: '', p_items: [{ k: 'mcard7', n: 1 }] })
ml = await call(t2, 'mail_list', {}, BETA); { const m7 = (Array.isArray(ml) ? ml : ml.list || ml.mails || []).find((m) => !m.claimed_at && JSON.stringify(m.items || '').includes('mcard7'))
    await call(t2, 'mail_claim', { p_ids: [m7.id], p_rev: (await sv(t2)).rev }, BETA)
    const t0 = Date.now(), dia2 = (await sv(t2)).data.dia || 0
    r = await call(t2, 'mcard_use', { p_rev: (await sv(t2)).rev, p_k: 'mcard7' }, BETA); ok(r.ok === true && r.hunt.card.on === true && Math.abs(r.hunt.card.until - (t0 + 7 * 86400000)) < 5000, '只用一張七日月卡：7 天不限時', r)
    r = await call(t2, 'mcard_daily', { p_rev: (await sv(t2)).rev }, BETA); ok(r.ok === true && r.n === 200 && r.data.dia === dia2 + 200, '七日月卡：每日 200 鑽石')
    // 邊界：月卡還剩 1 秒＝今天還能領；過期 1 秒＝不能領（當天沒登入不補發）
    await db.query(`update public.mcard_log set day = day - 1 where user_id = $1 and ev = 'daily'`, [t2])
    await db.query(`update public.hunt_acct set card_until = now() + interval '2 seconds' where user_id = $1 and env = 'beta'`, [t2])
    r = await call(t2, 'mcard_daily', { p_rev: (await sv(t2)).rev }, BETA); ok(r.ok === true, '邊界：月卡到期前最後一刻登入，當天的鑽石照發')
    await db.query(`update public.mcard_log set day = day - 1 where user_id = $1 and ev = 'daily'`, [t2])
    await db.query(`update public.hunt_acct set card_until = now() - interval '1 second' where user_id = $1 and env = 'beta'`, [t2])
    r = await call(t2, 'mcard_daily', { p_rev: (await sv(t2)).rev }, BETA); ok(r.ok === false && r.reason === 'nocard' && (await sv(t2)).data.dia === dia2 + 400, '邊界：月卡過期 1 秒後登入，不發（不補發過期前沒領的那一天）', r)
    // 邊界：月卡有效時開的場次，打到一半月卡到期——這一場仍算月卡時間，不回頭扣免費額度；下一場才看免費額度
    await db.query(`update public.hunt_acct set card_until = now() + interval '1 hour' where user_id = $1 and env = 'beta'`, [t2])
    await clearRate(t2); r = await start(t2); const rx = r.run; ok(r.ok === true && (await q1(`select free from public.hunt_runs where run = $1`, [rx])).free === false, '月卡有效時開場：記成月卡場次')
    await db.query(`update public.hunt_acct set card_until = now() - interval '1 second' where user_id = $1 and env = 'beta'`, [t2])
    const u0 = (await q1(`select coalesce(sum(used_s), 0)::int n from public.hunt_day where user_id = $1 and env = 'beta'`, [t2])).n // 之前的場次可能已經用掉幾秒（電腦忙的時候不是 0），所以比前後差
    await back(rx, 500); await settle(rx); r = await call(t2, 'hunt_report', { p_run: rx, p_secs: 450 }, BETA)
    ok(r.ok === true && r.hunt.used_s === u0 && r.hunt.card.on === false, '場次進行中月卡到期：這一場不扣免費額度，之後恢復每日免費額度', r.hunt) }
// 台灣時間換日的界線（伺服器用 Asia/Taipei 的日期）：15:59:59 UTC 還是當天，16:00:00 UTC 是隔天
ok((await q1(`select (timestamptz '2026-12-19 15:59:59+00' at time zone 'Asia/Taipei')::date::text a, (timestamptz '2026-12-19 16:00:00+00' at time zone 'Asia/Taipei')::date::text b`)).a === '2026-12-19', '換日界線：台灣時間 23:59:59 屬於當天')
ok((await q1(`select (timestamptz '2026-12-19 16:00:00+00' at time zone 'Asia/Taipei')::date::text b`)).b === '2026-12-20', '換日界線：台灣時間 00:00:00 屬於隔天')

// ── 8c. 自動狩獵帶魂魄入體（選項）：和手動出征同一條規則（tf_run_start）——每場 1 張招魂幡，同一個識別碼只開一場、只扣一張；不能用時不開場、不扣
{   const tfc = (await q1(`select v -> 'tf' as tf from public.game_config where k = 'loot'`)).tf, sk = tfc && tfc.scroll, form = tfc && Object.keys(tfc.forms || {}).find((f) => f !== 'gking' && f !== 'warden')
    const tfOn = (await call(t1, 'tf_state', {}, BETA)).on === true
    if (!sk || !form || !tfOn) ok(false, '測試環境的招魂系統沒有開（無法驗證魂魄入體）', { sk, form, tfOn })
    else {
        await db.query(`insert into public.tf_unlocks (user_id, form, env) values ($1, $2, 'beta'), ($1, $2, 'prod') on conflict do nothing`, [t1, form])
        const give = async (n) => { await db.query(`insert into public.soul_tdia (user_id, sc) values ($1, $2) on conflict (user_id) do update set sc = excluded.sc`, [t1, n]) } // Beta 站只扣測試錢包裡的招魂幡
        const sc = async () => { const st = await call(t1, 'tf_state', {}, BETA); return st.tw ? +st.tw.sc || 0 : cnt((await sv(t1)).data, sk) }
        await give(2); const sc0 = await sc()
        await clearRate(t1); const hr0 = (await q1(`select count(*)::int c from public.hunt_runs where user_id = $1`, [t1])).c
        r = await call(t1, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight', p_form: form, p_rev: (await sv(t1)).rev, p_key: 'hunt-tf-key-0001' }, BETA)
        const run1 = r.run
        ok(r.ok === true && r.tf === form && (await sc()) === sc0 - 1 && !!r.hunt, '帶魂魄開場：扣 1 張招魂幡、回傳額度狀態', r.reason || r)
        ok((await q1(`select count(*)::int c from public.hunt_runs where run = $1`, [run1])).c === 1 && (await q1(`select tf from public.runs where id = $1`, [run1])).tf === form, '這一場同時是自動狩獵場次與魂魄入體場次')
        r = await call(t1, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight', p_form: form, p_rev: 0, p_key: 'hunt-tf-key-0001' }, BETA)
        ok(r.ok === true && r.run === run1 && (await sc()) === sc0 - 1 && (await q1(`select count(*)::int c from public.hunt_runs where user_id = $1`, [t1])).c === hr0 + 1, '同一個識別碼重送：同一場、不再扣招魂幡、不多記一場')
        await settle(run1); await call(t1, 'hunt_report', { p_run: run1, p_secs: 10 }, BETA)
        r = await call(t1, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight', p_form: form, p_rev: 0, p_key: 'hunt-tf-key-0002' }, BETA)
        ok(r.ok === false && r.reason === 'stale' && (await sc()) === sc0 - 1, '存檔版本不對：不開場、不扣招魂幡', r)
        await give(0); await clearRate(t1); const hr1 = (await q1(`select count(*)::int c from public.hunt_runs where user_id = $1`, [t1])).c
        r = await call(t1, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight', p_form: form, p_rev: (await sv(t1)).rev, p_key: 'hunt-tf-key-0003' }, BETA)
        ok(r.ok === false && (await q1(`select count(*)::int c from public.hunt_runs where user_id = $1`, [t1])).c === hr1, '招魂幡用完：伺服器不開場（用戶端改成不帶魂魄出征，不會自動購買）', r)
        r = await start(t1); ok(r.ok === true && !r.tf, '不帶魂魄照常出征'); await settle(r.run); await call(t1, 'hunt_report', { p_run: r.run, p_secs: 5 }, BETA)
        r = await call(pl, 'hunt_run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight', p_form: form, p_rev: (await sv(pl)).rev, p_key: 'hunt-tf-key-0004' })
        ok(r.ok === false && r.reason === 'hunt_off', '沒開放自動狩獵的玩家：帶魂魄也一樣被擋下，不扣東西')
    } }

// 到期
r = await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { card_days: 0 }, p_reason: '測試：月卡到期' }); ok(r.ok === true, 'GM 讓月卡立刻到期')
r = await call(t1, 'hunt_state', {}, BETA); ok(r.card.on === false && r.left_s === 3600, '到期後回到一般權限，當天免費時間還在', r)
await db.query(`update public.mcard_log set day = day - 1 where user_id = $1 and ev = 'daily'`, [t1])
r = await call(t1, 'mcard_daily', { p_rev: (await sv(t1)).rev }, BETA); ok(r.ok === false && r.reason === 'nocard', '到期後不再發每日鑽石')
await clearRate(t1)
r = await start(t1); ok(r.ok === true && (await q1(`select free from public.hunt_runs where run = $1`, [r.run])).free === true, '到期後開場用免費時間')
await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { used_s: 3600 }, p_reason: '測試：到期且沒有免費時間' })
await settle(r.run); await call(t1, 'hunt_report', { p_run: r.run, p_secs: 0 }, BETA)
r = await start(t1); ok(r.ok === false && r.reason === 'quota', '月卡到期且沒有剩餘免費時間：不能自動出征')

// ── 9. GM 與營運開關
r = await call(t1, 'gm_hunt_get', { p_user: t1 }); ok(r._err === 403, '不是 GM：不能查')
r = await call(t1, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { card_days: 30 }, p_reason: '自己給自己月卡' }); ok(r._err === 403, '不是 GM：不能改')
r = await call(pl, 'gm_hunt_cfg', { p_patch: { on: { prod: 'all' } }, p_reason: '自己開放' }); ok(r._err === 403, '不是 GM：不能改開關')
r = await call(gm, 'gm_hunt_get', { p_user: t1 }); ok(r.cfg && r.acct.length === 1 && r.log.length >= 4 && r.role === 'tester', 'GM 查看帳號紀錄', r && { a: r.acct, l: r.log && r.log.length })
r = await call(gm, 'gm_hunt_set', { p_user: t1, p_env: 'beta', p_patch: { card_days: 1 }, p_reason: '短' }); ok(r.ok === false && r.reason === 'reason', '沒寫原因：拒絕')
r = await call(gm, 'gm_hunt_set', { p_user: pl, p_env: 'prod', p_patch: { daily_clear: true }, p_reason: '清掉一般玩家的每日紀錄' }); ok(r.ok === false && r.reason === 'tester_only', '清除每日鑽石紀錄只能用在測試帳號')
r = await call(gm, 'gm_hunt_cfg', { p_patch: { card: { dia: 99999 } }, p_reason: '改月卡鑽石' }); ok(r.ok === false && r.reason === 'field', '營運開關不能改月卡內容')
r = await call(gm, 'gm_hunt_cfg', { p_patch: { on: { prod: 'everyone' } }, p_reason: '打錯字的值' }); ok(r.ok === false, '不認得的值：拒絕')
r = await call(gm, 'gm_hunt_cfg', { p_patch: { unl: { beta: 'tester' } }, p_reason: '封測：測試帳號不限時' }); ok(r.ok === true && r.after.unl.beta === 'tester' && r.after.unl.prod === 'off' && r.after.on.beta === 'tester', '開啟「Beta 測試帳號不限時」，其他設定不變', r.after)
ok((await q1(`select count(*)::int c from public.config_log where k = 'hunt'`)).c >= 1, '設定變更有紀錄')
r = await call(t1, 'hunt_state', {}, BETA); ok(r.unl === true && r.card.on === false, '狀態顯示不限時')
await clearRate(t1)
r = await start(t1); ok(r.ok === true && (await q1(`select free from public.hunt_runs where run = $1`, [r.run])).free === false, '不限時期間：免費時間用完也能開場、不扣免費時間')
await call(gm, 'gm_hunt_cfg', { p_patch: { unl: { beta: 'off' }, free_s: 1800 }, p_reason: '關閉不限時、免費改 30 分鐘' })
r = await call(t2, 'hunt_state', {}, BETA); ok(r.free_s === 1800 && r.unl === false, '每日免費秒數可由營運調整', r)
await call(gm, 'gm_hunt_cfg', { p_patch: { free_s: 3600 }, p_reason: '還原成 60 分鐘' })
// 營運暫停（GM 管理 → 功能暫停「自動狩獵」）
await db.query(`update public.game_config set v = jsonb_set(coalesce(v, '{}'::jsonb), '{beta}', coalesce(v -> 'beta', '{}'::jsonb) || '{"pause":["hunt"]}'::jsonb) where k = 'ops'`)
r = await start(t2); const paused = r.ok === false && r.reason === 'ops'
await db.query(`update public.game_config set v = jsonb_set(v, '{beta,pause}', '[]'::jsonb) where k = 'ops'`)
ok(paused, '營運暫停「自動狩獵」：不能自動出征', r)
// 開放正式站
await call(gm, 'gm_hunt_cfg', { p_patch: { on: { prod: 'all' } }, p_reason: '測試：正式站開放所有玩家' })
r = await call(pl, 'hunt_state'); ok(r.on === true && r.left_s === 3600, '正式站開放後：一般玩家 60 分鐘')
r = await call(gs, 'hunt_state'); ok(r.on === true && r.left_s === 3600, '訪客同樣 60 分鐘（同一套規則）')
r = await start(gs, PROD); ok(r.ok === true, '訪客可以自動出征')
r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: gs, p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard', n: 1 }] }); ok(!r._err, '開放後可以寄給一般玩家（訪客）')
ml = await call(gs, 'mail_list'); r = await call(gs, 'mail_claim', { p_ids: [(Array.isArray(ml) ? ml : ml.list || ml.mails)[0].id], p_rev: (await sv(gs)).rev })
r = await call(gs, 'mcard_use', { p_rev: (await sv(gs)).rev }); ok(r.ok === true && r.hunt.card.on === true, '訪客使用月卡')
r = await call(gs, 'mcard_daily', { p_rev: (await sv(gs)).rev }); ok(r.ok === true && r.data.dia === 200, '訪客領每日鑽石')

// ── 10. 權限
for (const f of ['_hunt_due', '_hunt_cfg', '_hunt_view', '_hunt_charge', '_hunt_close', '_hunt_el', '_hunt_env', '_hunt_mode']) {
    const x = await q1(`select has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') b, has_function_privilege('public', p.oid, 'execute') c from pg_proc p where p.proname = $1`, [f])
    ok(x && !x.a && !x.b && !x.c, '內部函式不對外：' + f, x)
}
for (const f of ['hunt_state', 'hunt_run_start', 'hunt_report', 'mcard_use', 'mcard_daily', 'gm_hunt_get', 'gm_hunt_set', 'gm_hunt_cfg']) {
    const x = await q1(`select has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') b, has_function_privilege('public', p.oid, 'execute') c, p.prosecdef d, p.proconfig::text g from pg_proc p where p.proname = $1`, [f])
    ok(x && x.a && !x.b && !x.c && x.d && /search_path=/.test(x.g || ''), '玩家函式只開放給登入者、definer＋search_path：' + f, x)
}
for (const t of ['hunt_acct', 'hunt_day', 'hunt_runs', 'mcard_log']) {
    const x = await q1(`select c.relrowsecurity r, has_table_privilege('authenticated', c.oid, 'select') a, has_table_privilege('anon', c.oid, 'select') b from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = $1`, [t])
    ok(x && x.r && !x.a && !x.b, '資料表開 RLS、用戶端不能直接讀：' + t, x)
}
r = await rpc(null, 'hunt_state', {}, BETA); ok(r.status !== 200, '沒登入：不能呼叫')

// ── 只有通關過的副本・難度才能自動狩獵（伺服器看 run_firsts）
{
    const nu = await mk('fresh@example.com', 'tester'); await db.query(`delete from public.run_firsts where user_id = $1`, [nu])
    const before = await q1(`select count(*)::int n from public.runs where user_id = $1`, [nu])
    r = await start(nu); ok(r.ok === false && r.reason === 'hunt_clear', '沒通關過：不能自動狩獵', r)
    ok((await q1(`select count(*)::int n from public.runs where user_id = $1`, [nu])).n === before.n && !(await q1(`select 1 x from public.hunt_runs where user_id = $1`, [nu])), '被擋下時沒有開場次、沒有扣額度')
    r = await call(nu, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, BETA); ok(r.ok === true, '手動出征不受影響', r)
    await db.query(`update public.runs set settled_at = now() where user_id = $1`, [nu]); await clearRate(nu)
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0)`, [nu, DG])
    r = await start(nu); ok(r.ok === true, '通關過普通：可以自動狩獵普通', r.reason)
    await settle(r.run); await clearRate(nu)
    r = await call(nu, 'hunt_run_start', { p_dungeon: DG, p_diff: 1, p_cls: 'knight' }, BETA); ok(r.ok === false && r.reason === 'hunt_clear', '還沒通關過的難度：不能自動狩獵', r)
    const DG2 = Object.keys(C.dg)[1]
    if (DG2) { r = await call(nu, 'hunt_run_start', { p_dungeon: DG2, p_diff: 0, p_cls: 'knight' }, BETA); ok(r.ok === false && r.reason === 'hunt_clear', '還沒通關過的副本：不能自動狩獵', r) }
    r = await call(nu, 'hunt_run_start', { p_dungeon: null, p_diff: 0, p_cls: 'knight' }, BETA); ok(r.ok === false, '副本代號是空的：擋下', r)
}

// ── T-K04：沒有回報的場次（網頁被關掉、重新整理、補結算）用伺服器記下的戰鬥時間算，不再算整場經過時間；依站別開關（hunt.fair）
{
    const fu = await mk('fair@example.com', 'tester'), used = async () => (await call(fu, 'hunt_state', {}, BETA)).used_s
    const reset = async () => { await db.query(`delete from public.hunt_day where user_id = $1`, [fu]); await db.query(`delete from public.hunt_runs where user_id = $1`, [fu]); await db.query(`delete from public.runs where user_id = $1`, [fu]) }
    const run = async (sec, set = '') => { await reset(); const x = await start(fu); if (!x.ok) throw new Error(JSON.stringify(x)); await back(x.run, sec); if (set) await db.query(`update public.runs set ${set} where id = $1`, [x.run]); return x.run }
    const setFair = (v) => db.query(`update public.game_config set v = jsonb_set(v, '{fair}', $1::jsonb) where k = 'hunt'`, [JSON.stringify(v)])
    ok(HC.fair && HC.fair.prod === 'off' && HC.fair.beta === 'all', '新規則預設只在 Beta', HC.fair)
    await setFair({ prod: 'off', beta: 'all' })
    await run(3300, `settled_at = now(), play_s = 76, elites = 1`); ok(await used() === 76, '補結算過的場次：只算 76 秒戰鬥，不算 55 分鐘', await used())
    await run(3300, `settled_at = now(), play_s = 76`); await used(); ok(await used() === 76, '再查一次不會重複扣')
    await run(1800, `settled_at = now(), play_s = 0, outcome = 'claim', elites = 2, last_at = now(), prog = '{"t":300,"g":1,"k":1}'`); ok(await used() === 300, '只補領戰利品：用途中回報的進度 300 秒')
    await run(1800, `settled_at = now(), outcome = 'void'`); ok(await used() === 180, '開場就中斷、沒有任何收穫：最多 180 秒')
    await run(90, `settled_at = now(), outcome = 'void'`); ok(await used() <= 95, '開場就中斷但時間很短：不超過實際經過時間')
    await run(1800, `settled_at = now(), play_s = 0, elites = 2, loot = '[["stone",1]]'`); ok(await used() >= 1799, '有收穫但沒有任何時間紀錄：照舊算整場（不回報不會比較省）')
    await run(500, `settled_at = now(), play_s = 900`); ok(await used() <= 505, '戰鬥時間灌大：不超過實際經過時間')
    await run(1200); const lv = await used(); ok(lv >= 1199, '還在進行中的場次照舊用經過時間估（不能同時開很多場）', lv)
    await run(9000, `prog = '{"t":120}', elites = 1`); ok(await used() === 120, '超過 2 小時沒結算：用途中進度，不再扣 2 小時')
    { const id = await run(700, `settled_at = now(), play_s = 400`); const x = await call(fu, 'hunt_report', { p_run: id, p_secs: 350 }, BETA); ok(x.ok && x.secs === 350 && x.hunt.used_s === 350, '正常回報不受影響', x) }
    await setFair({ prod: 'off', beta: 'off' }); await run(3300, `settled_at = now(), play_s = 76, elites = 1`); ok(await used() >= 3299, '關閉開關＝完全回到舊規則')
    await setFair({ prod: 'off', beta: 'all' }); await reset()
}

// ── v1.19.0 正式開放（supabase/release-1190.sql，再執行一次＝冪等；最後用還原檔關回去）
{
    const fs = await import('node:fs'), rel = (f) => fs.readFileSync(new URL('../supabase/' + f, import.meta.url), 'utf8')
    const mails0 = (await q1(`select count(*)::int n from public.mail_batches`)).n, logs0 = (await q1(`select count(*)::int n from public.mcard_log`)).n
    await db.exec(rel('release-1190.sql')); await db.exec(rel('release-1190.sql'))
    const H2 = (await q1(`select v from public.game_config where k = 'hunt'`)).v
    ok(H2.on.prod === 'all' && H2.unl.prod === 'off' && H2.unl.beta === 'off' && H2.free_s === 3600 && H2.card.days === 30 && H2.card.dia === 200 && H2.card.d7 === 7, '正式開放：所有玩家可用、仍然沒有全員不限時、免費 60 分鐘與月卡設定不變', H2)
    ok((await q1(`select count(*)::int n from public.mail_batches`)).n === mails0 && (await q1(`select count(*)::int n from public.mcard_log`)).n === logs0, '正式開放不寄信、不發月卡')
    const np = await mk('np@example.com'), ng = await mk(null) // 一般玩家、訪客（mk 已記下第一個副本普通難度通關）
    for (const [u, who] of [[np, 'Google 登入的一般玩家'], [ng, '訪客']]) {
        r = await call(u, 'hunt_state'); ok(r.on === true && r.env === 'prod' && r.left_s === 3600 && r.unl === false && r.card.on === false, who + '：開放，每日免費 60 分鐘', r)
        r = await start(u, PROD); ok(r.ok === true && r.hunt.left_s === 3600, who + '：通關過的副本可以自動狩獵', r.reason)
        await back(r.run, 300); await settle(r.run); r = await call(u, 'hunt_report', { p_run: r.run, p_secs: 120 }); ok(r.ok === true && r.hunt.left_s <= 3480, who + '：回報後扣免費時間', r.hunt && r.hunt.left_s)
        await clearRate(u)
        r = await call(u, 'hunt_run_start', { p_dungeon: DG, p_diff: 1, p_cls: 'knight' }); ok(r.ok === false && r.reason === 'hunt_clear', who + '：沒通關過的難度仍然擋下', r)
    }
    r = await call(gm, 'gm_mail_send', { p_target: 'one', p_user: np, p_sender: '', p_title: '月卡', p_body: '', p_items: [{ k: 'mcard7', n: 1 }] }); ok(r.ok === true || (!r._err && r.id), '正式開放後：GM 可以把七日月卡寄給一般玩家', r)
    r = await call(np, 'hunt_state'); ok(r.card.on === false, '寄出的月卡要玩家自己領信、使用才生效')
    await db.exec(rel('release-1190-rollback.sql'))
    r = await call(np, 'hunt_state'); ok(r.on === false, '還原：正式站關閉', r)
    r = await start(np, PROD); ok(r.ok === false && r.reason === 'hunt_off', '還原後不能再開始自動狩獵', r)
    r = await call(np, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }); ok(r.ok === true, '還原後手動出征不受影響', r.reason)
}

console.log(`\n${n - fails} / ${n}`)
process.exit(fails ? 1 : 0)
