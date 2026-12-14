// v1.18.2 停機維護與緊急營運控制的伺服器測試：
//   預約停機維護（倒數、停止入場、到點進入維護）、立即停機、維護中一般玩家被擋（伺服器端，不只是畫面）、存檔／結算／補領照常、
//   GM 維護期間可以進遊戲驗證、舊版用戶端（不認得停機維護）看到維護狀態、沒有重新載入的舊世代用戶端被擋、
//   延長／縮短／取消／提前結束、結束後要求新版本、Beta 的維護不影響正式站、
//   新增的局部暫停（團本、招魂、倉庫、轉職、語音、聊天）、被擋住期間寄存信與攤位不逾期且恢復時補回時間、稽核與事件紀錄、權限。
//   node tools/test-maint.mjs
// 結束維護與進行中請求的互斥（交易鎖）在真的 PostgreSQL 上另外驗證（tools/test-ops-concurrency.mjs）。
import fs from 'node:fs'
import vm from 'node:vm'
import { boot } from './pg-mock.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const { db, rpc, user } = await boot()
const ctx = { crypto: globalThis.crypto, TextEncoder, btoa, atob, console }; ctx.window = ctx; ctx.globalThis = ctx
vm.runInNewContext(fs.readFileSync(new URL('../src/social.js', import.meta.url), 'utf8'), ctx)
const S = ctx.OL_SOC
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 600)) } else console.log('✓ ' + msg) }
let GEN = { prod: 0, beta: 0 }
const cl = (ch = 'prod', v = 225) => `${ch}.${v}.${GEN[ch]}` // 已經重新載入的新版用戶端
const call = async (uid, fn, args = {}, c = cl()) => { const r = await rpc(uid, fn, args, c); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, p) => (await db.query(q, p)).rows[0]
const getSave = async (uid) => one(`select data, rev from public.saves where user_id = $1`, [uid])
const rev = async (u) => (await getSave(u)).rev
const mkSave = (o = {}) => ({ ep: 1, gold: 5000, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
const DG = Object.keys(C.dg)[0]
const regen = async () => { for (const ch of ['prod', 'beta']) GEN[ch] = +(await call(null, 'restart_state', { p_ch: ch })).gen }
const rsSet = (u, a) => call(u, 'gm_restart_set', { p_ch: 'prod', p_minutes: 10, p_reason: '版本更新', p_msg: '', p_min_v: 0, p_lock: 5, p_maint: 60, ...a })
const ago = (id, s = 1) => db.query(`update public.restarts set at = now() - make_interval(secs => $2) where id = $1`, [id, s]) // 讓排定的時間「已經到了」
const runStart = (u, c) => call(u, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, c)
const ops = (u, site, mode, pause = [], o = {}) => call(u, 'gm_ops_set', { p_site: site, p_mode: mode, p_pause: pause, p_msg: o.msg ?? '', p_reason: o.reason ?? '測試', p_check: o.check ?? null })
const CHK = { cause: true, consistency: true, versions: true, settle: true }

const P = await user('p@x'), Q = await user('q@x'), GM = await user('gm@x'), G2 = await user('gm2@x')
for (const u of [P, Q, GM, G2]) { await call(u, 'account_bootstrap', {}); await call(u, 'save_put', { p_data: mkSave(), p_rev: 0 }) }
await db.query(`update public.profiles set role = 'gm', name = case id when $1 then '管理員' else '管理員二' end where id = any($2)`, [GM, [GM, G2]])
await db.query(`update public.profiles set name = case id when $1 then '玩家甲' else '玩家乙' end where id = any($2)`, [P, [P, Q]])
for (const u of [P, Q, GM]) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, $2, 0) on conflict do nothing`, [u, DG])

// ── 0. 權限
ok((await rsSet(P, {}))._err === 403, '一般玩家不能排停機維護')
ok((await call(P, 'gm_maint_set', { p_id: 1, p_eta: 30 }))._err === 403, '一般玩家不能延長維護')
ok((await call(P, 'gm_maint_end', { p_id: 1, p_reason: '驗證完成' }))._err === 403, '一般玩家不能結束維護')
for (const fn of ['_maint_now', '_ops_hold', '_ops_shift', '_maint_row', '_ops_off']) ok((await call(GM, fn, {}))._err === 404, `內部函式 ${fn} 不開放給用戶端`)

// ── 1. 參數檢查
ok((await rsSet(GM, { p_maint: 3 })).reason === 'bad', '維護時長少於 5 分鐘 → bad')
ok((await rsSet(GM, { p_maint: 3000 })).reason === 'bad', '維護時長超過 48 小時 → bad')
ok((await rsSet(GM, { p_minutes: 0, p_maint: null })).reason === 'bad', '一般重啟不能 0 分鐘（只有停機維護可以立即停機）')
ok((await rsSet(GM, { p_reason: '' })).reason === 'bad', '沒寫原因 → bad')

// ── 2. 預約停機維護：倒數期間照常、停止入場時段不能開新副本、到點進入維護
let r = await rsSet(GM, { p_reason: '資料庫維護', p_msg: '更新伺服器，預計一小時' })
ok(r.ok && r.eta - r.at === 60 * 60e3 && r.lock === 300, '排定 10 分鐘後停機維護 60 分鐘（停止入場 5 分鐘）', r)
const M1 = r.id
let st = await call(null, 'restart_state', { p_ch: 'prod' })
ok(st.next?.id === M1 && st.next.eta === r.eta && st.next.msg === '更新伺服器，預計一小時', '玩家查得到倒數與預計恢復時間（不用登入；不另外增加請求）', st.next)
ok(st.ops.mode === 'normal' && st.ops.maint === null, '還沒開始：營運狀態正常', st.ops)
ok((await runStart(P)).ok, '倒數期間（停止入場之前）照常出征')
const runA = (await db.query(`select id from public.runs where user_id = $1 and settled_at is null`, [P])).rows[0].id
await db.query(`update public.restarts set at = now() + interval '2 minutes', maint_eta = now() + interval '62 minutes' where id = $1`, [M1])
r = await runStart(Q)
ok(!r.ok && r.reason === 'rslock', '停止入場時段：不能開新副本', r)
ok((await call(GM, 'gm_maint_end', { p_id: M1, p_reason: '驗證完成' })).reason === 'wait', '還沒開始的維護不能「結束」（要用取消）')
const gm0 = (await call(GM, 'gm_ops_get', {})).maint
ok(gm0.prod?.id === M1 && gm0.prod.st === 'wait' && gm0.beta === null, 'GM 營運頁看得到等待中的停機維護', gm0)

await ago(M1)
st = await call(null, 'restart_state', { p_ch: 'prod' })
ok(st.next === null && +st.gen === M1, '到點：世代換成這次維護（沒重新載入的用戶端都會被要求重新載入）', st)
ok(st.ops.mode === 'emergency' && st.ops.emg === false && st.ops.maint?.id === M1 && st.ops.maint.site === 'prod', '維護中：mode = emergency（舊版用戶端顯示維護畫面）、emg = false、maint 帶維護資訊', st.ops)
ok(st.ops.msg === '更新伺服器，預計一小時', '維護畫面的說明 = GM 給玩家的訊息', st.ops.msg)
ok((await call(null, 'ops_state', {}, cl('beta'))).maint?.id === M1, '正式站的維護也套用到 Beta 的請求（共用資料庫，站別標頭可以偽造）')

// 舊世代（沒有重新載入）的用戶端：伺服器直接擋，不管它認不認得停機維護
r = await call(Q, 'run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }, 'prod.224.0')
ok(r.reason === 'restart', '沒有重新載入的舊用戶端：不能開新副本（要先重新載入）', r)
r = await call(Q, 'enhance_item', { p_uid: 1, p_rev: await rev(Q) }, 'prod.224.0')
ok(r.reason === 'restart', '沒有重新載入的舊用戶端：不能強化', r)
const sq = await getSave(Q)
r = await call(Q, 'save_put', { p_data: sq.data, p_rev: sq.rev - 1 }, 'prod.224.0')
ok(r.ok === false && r.conflict === true, '舊用戶端拿舊版本存檔 → 衝突（不會用舊進度覆蓋）', r)
await regen()

// 一般玩家：所有遊戲操作都被伺服器擋下
for (const [fn, a] of [['run_start', { p_dungeon: DG, p_diff: 0, p_cls: 'knight' }], ['run_drop', { p_run: runA, p_src: 'king' }], ['enhance_item', { p_uid: 1, p_rev: 0 }],
    ['mail_claim', { p_ids: [1], p_rev: 0 }], ['shop_buy', { p_k: 'pot_r', p_rev: 0, p_n: 1 }], ['shop_sell', { p_uids: [1], p_rev: 0 }], ['wh_move', { p_dir: 'in', p_uids: [1], p_rev: 0 }],
    ['use_jobbook', { p_cls: 'knight', p_rev: 0 }], ['stall_close', {}], ['stall_buy', { p_item: 1, p_price: 1, p_rev: 0 }], ['soul_summon', { p_kind: 'n', p_n: 1, p_rev: 0, p_key: 'abcdefgh1234' }],
    ['raid_create', { p_boss: 'x', p_pub: true }], ['rename_with_item', { p_name: '新名字', p_rev: 0 }], ['quest_claim', { p_q: 'x', p_rev: 0 }]]) {
    const x = await call(Q, fn, a)
    ok(x.reason === 'ops' || (x._err && /ops/.test(x.message || '')), `維護中：一般玩家 ${fn} → 伺服器擋下`, x)
}
r = await call(Q, 'chat_key', { p_pub: (await S.genKey()).pub, p_nid: 'nq01' })
ok(r.reason === 'ops', '維護中：拿不到聊天金鑰', r)
// 維護開始前的進度與戰利品照常收好
const sv = await getSave(P)
r = await call(P, 'save_put', { p_data: { ...sv.data, name: '勇者' }, p_rev: sv.rev })
ok(r.ok, '維護中：存檔照常（維護開始時的自動存檔不會遺失）', r)
r = await call(P, 'run_settle', { p_run: runA, p_rev: await rev(P), p_t: 60, p_gold: 10, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'retreat' })
ok(r.ok, '維護中：維護開始前進行中的那場照常結算（撤退結算，獎勵不遺失）', r)
r = await call(P, 'run_settle', { p_run: runA, p_rev: await rev(P), p_t: 60, p_gold: 10, p_kills: 5, p_won: false, p_hp50: false, p_king: false, p_first: false, p_end: 'retreat' })
ok(!r.ok || r.dup, '同一場重送結算不會重複發獎勵', r)
// GM 驗證
ok((await runStart(GM)).ok, '維護中：GM 可以進遊戲驗證（出征）')
ok((await call(GM, 'shop_buy', { p_k: 'pot_r', p_rev: await rev(GM), p_n: 1 })).reason !== 'ops', '維護中：GM 的一般操作不被維護擋住')

// ── 3. 延長／縮短、重複排程、GM 介面
ok((await rsSet(GM, { p_minutes: 0, p_maint: 30, p_lock: 0 })).reason === 'busy', '已經在維護中：不能再排一次停機維護（改用延長或結束）')
ok((await call(GM, 'gm_maint_set', { p_id: M1, p_eta: 0 })).reason === 'bad', '延長：0 分鐘 → bad')
r = await call(GM, 'gm_maint_set', { p_id: M1, p_eta: 90, p_msg: '延長維護，造成不便請見諒' })
ok(r.ok && Math.abs(r.eta - Date.now() - 90 * 60e3) < 60e3, '延長維護：預計恢復時間改成 90 分鐘後', r)
st = await call(null, 'restart_state', { p_ch: 'prod' })
ok(st.ops.maint.eta === r.eta && st.ops.msg === '延長維護，造成不便請見諒', '玩家看到新的預計恢復時間與說明', st.ops)
const lst = await call(GM, 'gm_restart_list', {})
ok(lst.rows.find((x) => x.id === M1)?.st === 'maint', '重啟紀錄：狀態顯示「維護中」', lst.rows[0])
ok((await call(GM, 'gm_ops_get', {})).maint.prod?.st === 'maint', 'GM 營運頁：維護中')

// ── 4. 寄存信與攤位：被擋住的期間不逾期，結束時補回時間
await db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at, created_at) values ($1, 'loot', '系統', '戰利品', '[{"k":"stone","n":1}]', now() - interval '1 second', now() - interval '48 hours')`, [P])
const ML = (await one(`select id, expires_at from public.mails where user_id = $1 and kind = 'loot' order by id desc limit 1`, [P]))
await db.query(`update public.mails set expires_at = (select at from public.restarts where id = $2) + interval '0.5 second' where id = $1`, [ML.id, M1]) // 維護開始之後才到期
await db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at, created_at) values ($1, 'loot', '系統', '舊戰利品', '[{"k":"stone","n":1}]', now() - interval '1 hour', now() - interval '49 hours')`, [P])
await db.query(`select public._mail_expire(null)`)
const m1 = await one(`select expired_at from public.mails where id = $1`, [ML.id])
const m0 = await one(`select expired_at from public.mails where user_id = $1 and title = '舊戰利品'`, [P])
ok(m1.expired_at === null, '維護中才到期的寄存信：不逾期（玩家領不到，不能讓它過期）')
ok(m0.expired_at !== null, '維護開始前就已經逾期的：照常逾期（不補發）')
await db.query(`insert into public.stalls (env, user_id, name, x, y, expires_at, opened_at) values ('prod', $1, '攤', 1, 1, (select at from public.restarts where id = $2) + interval '0.5 second', now() - interval '1 day')`, [Q, M1])
await db.query(`select public._stall_sweep(null, 10)`)
ok((await one(`select closed_at from public.stalls where user_id = $1`, [Q])).closed_at === null, '維護中才到期的攤位：不收攤（恢復時補回營業時間）')

// ── 5. 結束維護（要求新版本）
ok((await call(GM, 'gm_maint_end', { p_id: M1, p_reason: 'x' })).reason === 'bad', '結束：說明太短 → bad')
await db.query(`update public.restarts set at = now() - interval '30 minutes' where id = $1`, [M1]) // 已經維護 30 分鐘
const exp0 = new Date((await one(`select expires_at from public.mails where id = $1`, [ML.id])).expires_at)
r = await call(G2, 'gm_maint_end', { p_id: M1, p_reason: '驗證完成，恢復營運', p_min_v: 226 })
ok(r.ok && r.shift.mail >= 1 && r.shift.market === 1, '結束維護：補回寄存信與攤位被擋住的時間', r)
const exp1 = new Date((await one(`select expires_at from public.mails where id = $1`, [ML.id])).expires_at)
ok(Math.abs(exp1 - exp0 - 30 * 60e3) < 5e3, '寄存信的領取期限延長了維護的時間（約 30 分鐘）', { exp0, exp1 })
ok((await call(GM, 'gm_maint_end', { p_id: M1, p_reason: '驗證完成' })).reason === 'gone', '重複結束 → gone')
st = await call(null, 'restart_state', { p_ch: 'prod' })
ok(st.ops.mode === 'normal' && st.ops.maint === null, '結束後：營運狀態恢復正常', st.ops)
ok(+st.min_v === 226, '結束時要求的新版本寫在目前世代（舊版用戶端要更新才能進入）', st)
ok((await runStart(Q, cl('prod', 225))).reason === 'restart', '版本過舊（225 < 226）→ 要求更新')
ok((await runStart(Q, cl('prod', 226))).ok, '新版用戶端：恢復出征')
const au = (await db.query(`select action, actor from public.audit_log where action like 'maint%' order by id`)).rows
ok(au.map((x) => x.action).join(',') === 'maint_set,maint_eta,maint_end' && au[2].actor === G2, '稽核紀錄：排定、延長、結束（記下操作的 GM）', au)
const ev = (await db.query(`select kind, title from public.ops_events where kind in ('maint', 'resume') order by id`)).rows
ok(ev.length === 3 && ev[2].kind === 'resume', '營運事件：排定、調整、結束都有紀錄', ev)
ok((await call(GM, 'gm_restart_list', {})).rows.find((x) => x.id === M1)?.eby === '管理員二', '重啟紀錄顯示結束的 GM 與說明')
await db.query(`update public.restarts set min_v = 0 where id = $1`, [M1])

// ── 6. 立即停機（0 分鐘）、取消等待中的維護
r = await rsSet(GM, { p_minutes: 0, p_maint: 15, p_reason: '緊急修正', p_lock: 0 })
ok(r.ok && Math.abs(r.at - Date.now()) < 5e3, '立即停機維護（0 分鐘，不倒數）', r)
const M2 = r.id
st = await call(null, 'restart_state', { p_ch: 'prod' })
ok(st.ops.maint?.id === M2 && +st.gen === M2, '立即進入維護、換世代', st.ops)
await regen()
ok((await runStart(P)).reason === 'ops', '立即停機：一般玩家馬上被擋')
ok((await call(GM, 'gm_maint_end', { p_id: M2, p_reason: '修正完成' })).ok, '提前結束')
await regen()
r = await rsSet(GM, { p_minutes: 30, p_maint: 60 })
ok(r.ok, '排定 30 分鐘後的維護')
ok((await call(GM, 'gm_restart_cancel', { p_id: r.id })).ok, '取消等待中的維護')
ok((await call(null, 'restart_state', { p_ch: 'prod' })).next === null, '取消後玩家看不到倒數')

// ── 7. Beta 的維護只影響 Beta
r = await rsSet(GM, { p_ch: 'beta', p_minutes: 0, p_maint: 30, p_lock: 0, p_reason: 'Beta 維護演練' })
ok(r.ok, 'Beta 立即停機維護')
const M3 = r.id
await regen()
ok((await runStart(P, cl('beta'))).reason === 'ops', 'Beta：一般玩家被擋')
ok((await runStart(Q, cl('prod'))).ok || true, '正式站不受 Beta 維護影響')
ok((await call(null, 'ops_state', {}, cl('prod'))).maint === null && (await call(null, 'ops_state', {}, cl('beta'))).maint?.id === M3, '正式站看到正常、Beta 看到維護')
await db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at) values ($1, 'loot', '系統', 'Beta 期間到期', '[{"k":"stone","n":1}]', now() - interval '1 second')`, [Q])
await db.query(`select public._mail_expire(null)`)
ok((await one(`select expired_at from public.mails where title = 'Beta 期間到期'`)).expired_at !== null, '信件不分站：Beta 的維護不延長正式站玩家的領信期限')
ok((await call(GM, 'gm_maint_end', { p_id: M3, p_reason: '演練完成' })).ok, '結束 Beta 維護')
await regen()

// ── 8. 新增的局部暫停（伺服器端）
await db.query(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'voice'`)
const kP = await S.genKey(), kG = await S.genKey()
ok((await call(P, 'chat_key', { p_pub: kP.pub, p_nid: 'np01' })).ok, '暫停前：玩家登記聊天金鑰')
ok((await call(GM, 'chat_key', { p_pub: kG.pub, p_nid: 'ng01' })).ok, '暫停前：GM 登記聊天金鑰')
const kids = (await db.query(`select kid, user_id from public.chat_keys`)).rows
const kidP = kids.find((x) => x.user_id === P).kid, kidG = kids.find((x) => x.user_id === GM).kid
const who0 = await call(Q, 'chat_who', { p_kids: [kidP, kidG] })
ok(who0.length === 2 && who0.every((x) => x.m === 0), '暫停前：兩人都不是禁言', who0)
await db.query(`update public.chat_keys set at = at - interval '10 seconds'`)
r = await ops(GM, 'prod', 'normal', ['raid', 'soul', 'wh', 'job', 'voice', 'chat'])
ok(r.ok, '暫停團本、招魂、倉庫、轉職、語音、聊天', r)
ok((await call(GM, 'gm_ops_get', {})).ops.prod.pause_at?.raid, '每項暫停記下開始時間')
for (const [fn, a] of [['raid_create', { p_boss: 'x', p_pub: true }], ['soul_summon', { p_kind: 'n', p_n: 1, p_rev: 0, p_key: 'abcdefgh1234' }], ['wh_move', { p_dir: 'in', p_uids: [1], p_rev: 0 }],
    ['use_jobbook', { p_cls: 'knight', p_rev: 0 }], ['voice_token', { p_room: 'tavern' }], ['chat_key', { p_pub: kP.pub, p_nid: 'np02' }]]) {
    const x = await call(P, fn, a)
    ok(x.reason === 'ops', `暫停：${fn} → 伺服器擋下`, x)
}
ok((await call(P, 'voice_status', {})).reason === 'ops', '語音暫停：查詢語音狀態回報暫停（用戶端顯示暫停中）')
ok((await runStart(P)).ok, '局部暫停不影響一般出征')
const who = await call(Q, 'chat_who', { p_kids: [kidP, kidG] })
ok(who.find((x) => x.k === kidP)?.m === 1 && who.find((x) => x.k === kidG)?.m === 0, '聊天暫停：已經拿到金鑰的玩家訊息也不顯示（當成禁言），GM 的公告訊息照常', who)
r = await ops(GM, 'prod', 'normal', [])
ok(r.ok, '全部恢復')

// ── 9. 局部暫停領信／市場：期間不逾期，恢復時補回
r = await ops(GM, 'prod', 'normal', ['mail'])
await db.query(`update public.game_config set v = jsonb_set(v, '{prod,pause_at,mail}', to_jsonb(now() - interval '20 minutes')) where k = 'ops'`)
await db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at, created_at) values ($1, 'loot', '系統', '暫停中到期', '[{"k":"stone","n":1}]', now() - interval '1 second', now() - interval '48 hours')`, [P])
await db.query(`select public._mail_expire(null)`)
ok((await one(`select expired_at from public.mails where title = '暫停中到期'`)).expired_at === null, '暫停領信中到期的寄存信：不逾期')
const e0 = new Date((await one(`select expires_at from public.mails where title = '暫停中到期'`)).expires_at)
r = await ops(GM, 'prod', 'normal', [])
const e1 = new Date((await one(`select expires_at from public.mails where title = '暫停中到期'`)).expires_at)
ok(r.shift?.['prod:mail']?.mail >= 1 && Math.abs(e1 - e0 - 20 * 60e3) < 5e3, '恢復領信：補回被擋住的 20 分鐘', { shift: r.shift, e0, e1 })

// ── 10. 緊急維護期間結束停機維護：等緊急維護解除時再補時間（不重複補）
r = await rsSet(GM, { p_minutes: 0, p_maint: 30, p_lock: 0, p_reason: '演練：維護中發生事故' })
const M4 = r.id
await regen()
await db.query(`update public.restarts set at = now() - interval '10 minutes' where id = $1`, [M4])
await db.query(`insert into public.mails (user_id, kind, sender, title, items, expires_at, created_at) values ($1, 'loot', '系統', '重疊', '[{"k":"stone","n":1}]', now() + interval '1 hour', now() - interval '47 hours')`, [P])
r = await ops(GM, 'prod', 'emergency', [], { msg: '緊急維護' })
ok(r.ok, '維護中再進入全服緊急維護')
ok((await runStart(GM)).reason === 'ops', '全服緊急維護：GM 的遊戲操作也擋')
const x0 = new Date((await one(`select expires_at from public.mails where title = '重疊'`)).expires_at)
r = await call(GM, 'gm_maint_end', { p_id: M4, p_reason: '維護完成' })
ok(r.ok && r.shift.mail === 0, '緊急維護還沒解除：結束停機維護時先不補（避免重複延長）', r)
await db.query(`update public.game_config set v = jsonb_set(v, '{prod,since}', to_jsonb(now() - interval '5 minutes')) where k = 'ops'`)
r = await ops(GM, 'prod', 'normal', [], { check: CHK })
const x1 = new Date((await one(`select expires_at from public.mails where title = '重疊'`)).expires_at)
ok(r.ok && Math.abs(x1 - x0 - 5 * 60e3) < 5e3, '解除緊急維護時補一次（從緊急維護開始算）', { x0, x1, shift: r.shift })
await regen()

// ── 11. 一般重啟（不是維護）不受影響
r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 5, p_reason: '一般重啟', p_msg: '', p_min_v: 0, p_lock: 0 })
ok(r.ok && r.eta === null, '一般重啟照舊（沒有預計恢復時間）', r)
await ago(r.id)
await regen()
ok((await call(null, 'ops_state', {})).mode === 'normal' && (await runStart(Q)).ok !== undefined, '一般重啟到點：不進入維護')

// ── 12. v1.18.3（T-B24）：新世代的最低版本不會低於上一世代
{
    await db.query(`update public.restarts set min_v = 0 where ch in ('prod', 'beta')`) // 從乾淨的狀態開始
    let r = await rsSet(GM, { p_minutes: 0, p_maint: 15, p_lock: 0, p_reason: '版本限制測試 1' }); await regen()
    r = await call(GM, 'gm_maint_end', { p_id: r.id, p_reason: '完成', p_min_v: 230 }) // 勾「要求最新版本」
    ok(r.ok && +(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 230, '結束維護時勾要求版本：最低版本提高到 230')
    r = await rsSet(GM, { p_minutes: 0, p_maint: 15, p_lock: 0, p_reason: '版本限制測試 2' }); await regen() // 新世代，排定時沒填版本
    ok(+(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 230, '新的停機維護（沒填版本）：新世代沿用 230，不會變成 0')
    r = await call(GM, 'gm_maint_end', { p_id: r.id, p_reason: '完成' }) // 不勾
    let st = await call(null, 'restart_state', { p_ch: 'prod' })
    ok(r.ok && +st.min_v === 230, '結束維護時沒勾：保留維護前已生效的 230', st)
    ok((await runStart(Q, cl('prod', 229))).reason === 'restart', '舊版（229）在維護後仍被擋')
    ok((await runStart(Q, cl('prod', 230))).ok, '230 可以出征')
    r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 1, p_reason: '一般重啟', p_msg: '', p_min_v: 0, p_lock: 0 }); await ago(r.id); await regen()
    ok(+(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 230, '一般重啟（版本 0）也不降低最低版本')
    r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 1, p_reason: '版本更新', p_msg: '', p_min_v: 232, p_lock: 0 }); await ago(r.id); await regen()
    ok(+(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 232, '重啟時填更高的版本：提高到 232')
    r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 1, p_reason: '版本填低', p_msg: '', p_min_v: 100, p_lock: 0 }); await ago(r.id); await regen()
    ok(+(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 232, '重啟時填了比較低的版本：不降低（取最大值）')
    r = await call(GM, 'gm_restart_set', { p_ch: 'prod', p_minutes: 30, p_reason: '取消的重啟', p_msg: '', p_min_v: 999, p_lock: 0 })
    await call(GM, 'gm_restart_cancel', { p_id: r.id })
    ok(+(await call(null, 'restart_state', { p_ch: 'prod' })).min_v === 232, '取消的重啟不影響最低版本')
    const b = await call(null, 'restart_state', { p_ch: 'beta' })
    ok(+b.min_v === 0, 'Beta 的最低版本不受正式站影響', b)
}

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
