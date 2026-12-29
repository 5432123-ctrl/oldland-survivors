// JOB 經驗伺服器結算的自動測試：在 PGlite 裡跑正式的 schema.sql + loot.sql（v1.2.0 起正式與測試設定都是 v18）。
//   node tools/test-job.mjs
// 驗證：伺服器公式和用戶端（game.js 的 jobNeed／jobGain）一致、通關由伺服器判定、灌報擊殺數有上限、
//       存檔改不了 JOB 等級／經驗／技能點、勇者手記由伺服器扣與加、新帳號不能帶進本機進度。
import { boot } from './pg-mock.mjs'
import fs from 'node:fs'
import '../src/loot.js'
const { db, rpc, user } = await boot()
// 伺服器用的是正式設定（loot.sql）；src/loot.js 可能已經是較新的測試設定（loot_beta），所以對照公式用資料庫裡的正式 job
const J = (await db.query(`select v -> 'job' as j from public.game_config where k = 'loot'`)).rows[0].j
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const age = (run, secs) => db.query(`update public.runs set started_at = now() - ($2 || ' seconds')::interval where id = $1`, [run, String(secs)])
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const clone = (o) => JSON.parse(JSON.stringify(o))

// ── 用戶端的公式（和 game.js 相同），拿來對照 ──
const need = (l) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const runXp = (d, mob, el, king, lord, won) => Math.floor(((Math.min(mob, J.cap[d]) * J.kill.mob + el * J.kill.elite + king * J.kill.king + lord * J.kill.lord) * J.df[d] + (won ? J.clear[d] : 0)) * J.rate)
const addXp = (lv, xp, v) => { if (lv < J.max) { xp += v; while (lv < J.max && xp >= need(lv)) { xp -= need(lv); lv++ } if (lv >= J.max) xp = 0 } return { lv, xp } }

// ── 公式一致 ──
const sn = (await db.query(`select l, public._job_need(v, l) as n from (select v -> 'job' -> 'curve' as v from public.game_config where k = 'loot') c, generate_series(1, 49) l`)).rows
ok(sn.every((x) => x.n === need(x.l)), '升級需求 1–49 級：伺服器和用戶端完全一致', sn.filter((x) => x.n !== need(x.l)))
const tot = sn.reduce((a, x) => a + x.n, 0)
ok(tot === Array.from({ length: 49 }, (_, i) => need(i + 1)).reduce((a, b) => a + b), `JOB 1→50 共 ${tot} 經驗（曲線沒變，約 24 小時的設計維持）`)
ok((await one(`select public._job_sp(1) a, public._job_sp(10) b, public._job_sp(50) c`)).c === 55, '技能點：50 級共 55 點（和 jobSpAt 相同）')

// ── 帳號：A 測試玩家（嚴格模式）、B 一般玩家 ──
const A = await user('job-a@example.com'), B = await user('job-b@example.com')
await call(A, 'account_bootstrap', {}); await call(B, 'account_bootstrap', {})
await db.query(`update public.profiles set role = 'tester' where id = $1`, [A])
let r = await call(A, 'account_bootstrap', {}); ok(r.strict === true, 'account_bootstrap 告訴用戶端：測試玩家是嚴格模式', r.strict)
r = await call(B, 'account_bootstrap', {}); ok(r.strict === false, '一般玩家目前不是嚴格模式（loot_strict = tester）', r.strict)

// 新帳號第一份存檔：本機帶來的進度一律不收
r = await call(A, 'save_put', { p_data: mkSave({ gold: 99999, name: '亂改', mute: true, cls: 'mage', job: { mage: { lv: 50, xp: 0, n: { chain_m: 5 } } }, bag: [{ u: 1, k: 'jobbook', n: 99 }], wins: 99, dg: { goblin: { clear: 9 } } }), p_rev: 0 })
ok(r.ok && r.fresh && r.data.gold === 0 && !r.data.job && !r.data.bag && !r.data.wins && !r.data.dg && r.data.mute === true && r.data.cls === 'mage', '嚴格模式的新帳號：金幣、JOB、背包、紀錄都不收，只留設定與職業', r.data)
r = await call(B, 'save_put', { p_data: mkSave(), p_rev: 0 }); ok(r.ok && !r.fresh, '一般玩家（非嚴格）照舊建立存檔', r)
await setSave(A, mkSave({ cls: 'knight' }))
let rev = (await getSave(A)).rev

// ── 一場普通通關：經驗由伺服器算 ──
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); let run = r.run
await age(run, 300); for (let i = 0; i < 4; i++) await call(A, 'run_drop', { p_run: run, p_src: 'goblin' })
await age(run, 320); await call(A, 'run_drop', { p_run: run, p_src: 'king' })
await age(run, 650); r = await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
let R = await one(`select elites, kings, lords from public.runs where id = $1`, [run])
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 644, p_gold: 100, p_kills: 3788 + R.elites + R.kings + 1, p_won: true, p_hp50: false, p_king: true, p_first: true })
let want = runXp(0, 3788, R.elites, R.kings, 1, true), w2 = addXp(1, 0, want)
ok(r.ok && r.sum.job && r.sum.job.xp === want && r.sum.job.cls === 'knight', `普通通關：伺服器算的 JOB 經驗 ${r.sum && r.sum.job && r.sum.job.xp} = 用戶端公式 ${want}`, r.sum && r.sum.job)
ok(r.data.job.knight.lv === w2.lv && r.data.job.knight.xp === w2.xp && r.sum.job.lv0 === 1 && r.sum.job.lv1 === w2.lv, `寫進存檔：Lv 1 → Lv ${w2.lv}，這一級 ${w2.xp} 經驗`, r.data.job)
rev = r.rev; let jk = r.data.job.knight

// ── 沒打倒終局王卻回報通關：沒有通關獎勵 ──
const EARLY = (((await db.query(`select (v -> 'dg' -> 'goblin' ->> 'lt')::int lt from public.game_config where k = 'loot'`)).rows[0].lt) || 600) - 60 // 終局王出現前（v1.2.0 起 6:00）
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); run = r.run; await age(run, EARLY)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: EARLY, p_gold: 0, p_kills: 1000, p_won: true, p_hp50: false, p_king: false, p_first: false })
want = runXp(0, Math.min(1000, EARLY * J.mps[0]), 0, 0, 0, false)
ok(r.ok && r.sum.won === false && r.sum.job.xp === want, `謊報通關（終局王沒倒、才 ${EARLY} 秒）→ 只有擊殺經驗 ${want}，沒有通關獎勵`, r.sum)
rev = r.rev

// ── 灌報擊殺數：每秒最多 mps 隻、每場最多 cap 隻 ──
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); run = r.run; await age(run, 120)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 7200, p_gold: 0, p_kills: 1000000, p_won: false, p_hp50: false, p_king: false, p_first: false })
want = runXp(0, Math.floor(135 * J.mps[0]), 0, 0, 0, false)
ok(r.ok && r.sum.job.xp <= want && r.sum.job.xp >= runXp(0, Math.floor(120 * J.mps[0]), 0, 0, 0, false), `開場 2 分鐘回報 100 萬隻、時間 2 小時 → 時間以實際經過為準，最多 ${want} 經驗`, r.sum.job)
rev = r.rev
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); run = r.run; await age(run, 3000)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 3000, p_gold: 0, p_kills: 1000000, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && r.sum.job.xp === runXp(0, J.cap[0], 0, 0, 0, false), `掛機 50 分鐘回報 100 萬隻 → 最多算 cap ${J.cap[0]} 隻（${runXp(0, J.cap[0], 0, 0, 0, false)} 經驗）`, r.sum.job)
rev = r.rev

// ── 中途倒下／撤退：擊殺經驗照拿 ──
jk = (await getSave(A)).data.job.knight
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 1, p_cls: 'mage' }); run = r.run
await age(run, 300); for (let i = 0; i < 6; i++) await call(A, 'run_drop', { p_run: run, p_src: 'goblin' })
R = await one(`select elites, kings, lords from public.runs where id = $1`, [run])
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 300, p_gold: 0, p_kills: 2000 + R.elites, p_won: false, p_hp50: false, p_king: false, p_first: false })
want = runXp(1, 2000, R.elites, 0, 0, false)
ok(r.ok && r.sum.job.xp === want && r.sum.job.cls === 'mage' && r.data.job.mage && r.data.job.knight.lv === jk.lv, `困難第 5 分鐘倒下（法師）→ 擊殺經驗 ${want} 進法師，騎士不受影響`, r.sum.job)
rev = r.rev

// ── 不存在的職業：不給經驗 ──
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'hacker' }); run = r.run; await age(run, 300)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 300, p_gold: 0, p_kills: 500, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && !r.sum.job && !r.data.job.hacker, '不存在的職業 → 沒有 JOB 經驗', r.sum.job); rev = r.rev

// ── 補領（王倒下後直接關網頁）：精英／王／終局王與通關獎勵照給 ──
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); run = r.run
await age(run, 650); await call(A, 'run_drop', { p_run: run, p_src: 'lord' })
const kn0 = (await getSave(A)).data.job.knight
r = await call(A, 'run_claim', { p_rev: rev }); want = runXp(0, 0, 0, 0, 1, true)
const kn1 = addXp(kn0.lv, kn0.xp, want)
ok(r.ok && r.n === 1 && r.data.job.knight.lv === kn1.lv && r.data.job.knight.xp === kn1.xp, `補領：終局王＋通關 ${want} 經驗`, r.data && r.data.job.knight); rev = r.rev

// ── 存檔改不了等級／經驗 ──
let s = (await getSave(A)).data, t = clone(s); t.job.knight.lv = 49
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.knight.lv === s.job.knight.lv, '把 JOB 等級改成 49 → 換回雲端的等級', r.data && r.data.job.knight); rev = r.rev
t = clone(s); t.job.knight.xp = s.job.knight.xp + 5000
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.knight.xp === s.job.knight.xp, '偷加經驗 → 換回', r.data && r.data.job.knight); rev = r.rev
t = clone(s); t.job.archer = { lv: 30, xp: 0, n: {}, load: null, rs: 0, xv: 2 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.archer.lv === 1, '憑空多一個 JOB 30 的弓手 → 變回 Lv 1', r.data && r.data.job.archer); rev = r.rev
t = clone(s); delete t.job.knight
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.data.job.knight && r.data.job.knight.lv === s.job.knight.lv, '送來的存檔少了騎士的紀錄 → 保留雲端的', r.data && r.data.job); rev = r.rev
t = clone(s); t.job = 'x'
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.data.job.knight.lv === s.job.knight.lv, 'job 不是物件 → 整份換回雲端的', r.data && r.data.job); rev = r.rev
// 正常存檔：等級經驗不變、配點在範圍內 → 不算修正
s = (await getSave(A)).data; const lv = s.job.knight.lv, sp = lv + Math.floor(lv / 10)
t = clone(s); t.job.knight.n = { flame: 1, kice: 1, guard: 1, flame_m: Math.min(5, sp) }; t.job.knight.load = ['flame']; t.job.knight.rs = 0
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && !r.fixed, `正常配點（${Math.min(5, sp)} 點 ≤ 可用 ${sp} 點）→ 通過`, r); rev = r.rev
// 技能點超花
t = clone(t); t.job.knight.n = { flame: 1, kice: 1, guard: 1, flame_m: 5, kice_m: 5, guard_m: 5, kp_storm: 1, giant: 1 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.knight.n.flame_m === Math.min(5, sp) && !r.data.job.knight.n.kice_m && r.data.job.knight.load.join() === 'flame', `技能點超花（${15 + 3 + 1} 點 > ${sp} 點）→ 換回雲端的配點（退點只能由 job_reset，P0-14）`, r.data && r.data.job.knight); rev = r.rev
// 節點等級超過上限也照上限算；不存在的節點不算點數
t = clone((await getSave(A)).data); t.job.knight.n = { ...t.job.knight.n, nothing: 99, flame: 9 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && !r.fixed, '不存在的節點不計點數（用戶端會自己清掉）', r); rev = r.rev
// 洗點次數只由伺服器的 job_reset 增加（P0-14）
t = clone((await getSave(A)).data); t.job.knight.rs = 3
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.knight.rs === 0, '存檔自己加洗點次數 → 換回雲端的', r); rev = r.rev
r = await call(A, 'job_reset', { p_cls: 'knight', p_rev: rev }); ok(r.ok && r.cost === 0 && r.data.job.knight.rs === 1 && JSON.stringify(r.data.job.knight.n) === '{}', '伺服器洗點：第一次免費、次數 +1、點數全退', r); rev = r.rev
t = clone(r.data); t.job.knight.rs = 0
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.job.knight.rs === 1, '洗點次數改回 0（想免費洗點）→ 換回 1', r.data && r.data.job.knight); rev = r.rev
// 舊版經驗（xv 1）：伺服器和用戶端用同樣的比例換算，換算後再存不會被當成修正
await setSave(A, { ...(await getSave(A)).data, job: { ...(await getSave(A)).data.job, mage: { lv: 10, xp: 100, n: {}, load: null, rs: 0, xv: 1 } } }); rev = (await getSave(A)).rev
const v1 = (l) => Math.floor(50 + 25 * (l - 1) + 0.6 * (l - 1) ** 2), mxp = Math.min(need(10) - 1, Math.floor(100 / v1(10) * need(10)))
t = clone((await getSave(A)).data); t.job.mage.xp = mxp; t.job.mage.xv = 2
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && !r.fixed, `舊版經驗換算（Lv 10、100 → ${mxp}）：用戶端與伺服器一致`, r); rev = r.rev

// 舊的王國強化（meta）：等級不能憑空提高，降低（退費）可以
t = clone((await getSave(A)).data); t.meta = { might: 5, hp: 5 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && JSON.stringify(r.data.meta) === '{}', '改存檔加王國強化（meta）→ 換回雲端的', r.data && r.data.meta); rev = r.rev
s = (await getSave(A)).data; s.meta = { might: 3 }; await setSave(A, s); rev = (await getSave(A)).rev
t = clone(s); t.meta = {}; t.gold += 240
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && r.data.gold === s.gold && r.data.meta.might === 3, '王國強化退費不再由用戶端做（更新時由伺服器退一次，見 test-p0-b-keep.mjs）→ 換回雲端的', r); rev = r.rev
s.meta = {}; await setSave(A, s); rev = (await getSave(A)).rev

// ── 勇者手記 ──
s = (await getSave(A)).data; s.bag = s.bag.map((o) => (o && o.k === 'jobbook' ? null : o)); s.box = s.box.filter((o) => !(o && o.k === 'jobbook')); await setSave(A, s); rev = (await getSave(A)).rev // 討伐寶箱可能給過手記，先清掉
r = await call(A, 'use_jobbook', { p_cls: 'knight', p_rev: rev }); ok(r.ok === false && r.reason === 'noitem', '背包沒有勇者手記 → noitem', r)
s = (await getSave(A)).data; t = clone(s); t.bag[3] = { u: 77, k: 'jobbook', n: 2 }
r = await call(A, 'save_put', { p_data: t, p_rev: rev }); ok(r.ok && r.fixed && !r.data.bag[3], '自己塞勇者手記進背包 → 被拿掉', r.data && r.data.bag[3]); rev = r.rev
s = (await getSave(A)).data; s.bag[3] = { u: 77, k: 'jobbook', n: 2 }; await setSave(A, s); rev = (await getSave(A)).rev // 模擬從討伐寶箱拿到 2 本
r = await call(A, 'use_jobbook', { p_cls: 'knight', p_rev: rev - 1 }); ok(r.ok === false && r.reason === 'stale', '版本不符 → stale（先上傳待存的進度）', r)
const bk = Math.floor(J.book * J.rate), k0 = s.job.knight, k1 = addXp(k0.lv, k0.xp, bk)
r = await call(A, 'use_jobbook', { p_cls: 'knight', p_rev: rev }); ok(r.ok && r.xp === bk && r.data.bag[3].n === 1 && r.data.job.knight.lv === k1.lv && r.data.job.knight.xp === k1.xp, `讀勇者手記：騎士 +${bk} 經驗，手記剩 1 本`, r); rev = r.rev
r = await call(A, 'use_jobbook', { p_cls: 'nobody', p_rev: rev }); ok(r.ok === false && r.reason === 'cls', '不存在的職業 → cls', r)
s = (await getSave(A)).data; s.job.knight = { ...s.job.knight, lv: J.max, xp: 0 }; await setSave(A, s); rev = (await getSave(A)).rev
r = await call(A, 'use_jobbook', { p_cls: 'knight', p_rev: rev }); ok(r.ok === false && r.reason === 'max', 'JOB 已滿 → max（手記不會被吃掉）', r)
r = await call(A, 'use_jobbook', { p_cls: 'mage', p_rev: rev }); ok(r.ok && !r.data.bag[3], '最後一本用掉 → 格子清空', r.data && r.data.bag[3]); rev = r.rev
r = await call(B, 'use_jobbook', { p_cls: 'knight', p_rev: 1 }); ok(r.ok === false && r.reason === 'noitem', '一般玩家也走同一個函式（沒有手記 → noitem）', r)
r = await call(null, 'use_jobbook', { p_cls: 'knight', p_rev: 1 }); ok(r._err, '未登入不能用', r)

// ── 滿級：經驗停在 0，再打也不會超過 ──
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0), ($1, 'goblin', 1) on conflict do nothing`, [A]) // 地獄要先通關困難（v1.0.3 lock）
r = await call(A, 'run_start', { p_dungeon: 'goblin', p_diff: 2, p_cls: 'knight' }); run = r.run; await age(run, 300)
r = await call(A, 'run_settle', { p_run: run, p_rev: rev, p_t: 300, p_gold: 0, p_kills: 3000, p_won: false, p_hp50: false, p_king: false, p_first: false })
ok(r.ok && r.data.job.knight.lv === J.max && r.data.job.knight.xp === 0 && r.sum.job.xp === 0, 'JOB 50 之後經驗不再累積', r.sum.job); rev = r.rev
// 一次跨很多級
await setSave(A, { ...(await getSave(A)).data, job: { ...(await getSave(A)).data.job, archer: { lv: 1, xp: 0, xv: 2 } } }); rev = (await getSave(A)).rev
const big = (await one(`select public._job_add($1::jsonb, 'archer', 200000, (select v from public.game_config where k = 'loot')) as r`, [JSON.stringify((await getSave(A)).data)])).r
ok(big.d.job.archer.lv === J.max && big.d.job.archer.xp === 0 && big.lv1 === J.max, '一次加 20 萬經驗：升到 50 級，經驗歸 0')

// ── 一般玩家（loot_strict = tester）：本機算的 JOB 照舊可以存；切成 "all" 後一樣受檢查 ──
s = (await getSave(B)).data; t = clone(s); t.job = { knight: { lv: 7, xp: 10, n: {}, load: null, rs: 0, xv: 2 } }
r = await call(B, 'save_put', { p_data: t, p_rev: (await getSave(B)).rev }); ok(r.ok && !r.fixed, '一般玩家（非嚴格）：本機 JOB 照舊', r)
await db.query(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
t = clone((await getSave(B)).data); t.job.knight.lv = 30
r = await call(B, 'save_put', { p_data: t, p_rev: (await getSave(B)).rev }); ok(r.ok && r.fixed && r.data.job.knight.lv === 7, '切成 "all"：一般玩家也不能改 JOB 等級', r.data && r.data.job)
r = await call(B, 'account_bootstrap', {}); ok(r.strict === true, '切成 "all"：account_bootstrap 回報嚴格模式')
r = await call(B, 'save_put', { p_data: t, p_rev: 0, p_force: true }); ok(r.ok === false && r.conflict, '嚴格模式不能用「這台裝置的進度覆蓋雲端」', r)

// ── 測試設定（loot_beta，src/loot.js）：難度收益與章節倍率 dg.jm ──
await db.exec(fs.readFileSync(new URL('../supabase/loot-beta.sql', import.meta.url), 'utf8'))
const LB = globalThis.OL_LOOT.CFG, JB = LB.job
const jr = async (dg, d, mobs, el, k, l, won, key) => (await one(`select public._job_run(jsonb_populate_record(null::public.runs, $1::jsonb), $2, 600, $3, (select v from public.game_config where k = $4)) x`,
    [JSON.stringify({ dungeon: dg, diff: d, elites: el, kings: k, lords: l }), mobs, won, key])).x
const wantB = (dg, d, mobs, el, k, l, won) => Math.floor(((Math.min(mobs, JB.cap[d]) * JB.kill.mob + el * JB.kill.elite + k * JB.kill.king + l * JB.kill.lord) * JB.df[d] + (won ? JB.clear[d] : 0)) * JB.rate * ((LB.dg[dg] && LB.dg[dg].jm) || 1))
for (const [dg, d] of [['goblin', 0], ['goblin', 2], ['crypt', 1], ['crypt', 2]]) {
    const x = await jr(dg, d, 3000, 8, d === 2 ? 2 : 1, 1, true, 'loot_beta'), w = wantB(dg, d, 3000, 8, d === 2 ? 2 : 1, 1, true)
    ok(x === w, `測試設定 ${dg}@${d}：伺服器 ${x} = 用戶端公式 ${w}（含章節倍率 ${(LB.dg[dg] && LB.dg[dg].jm) || 1}）`)
}
const g0 = await jr('goblin', 1, 3000, 8, 1, 1, true, 'loot_beta'), c0 = await jr('crypt', 1, 3000, 8, 1, 1, true, 'loot_beta')
ok(Math.abs(c0 / g0 - 1.1) < 0.01, `同樣的戰果，亡骨墓穴是哥布林之夜的 1.1 倍（${g0} → ${c0}）`)
{ const g1 = await jr('goblin', 1, 3000, 8, 1, 1, true, 'loot'), c1 = await jr('crypt', 1, 3000, 8, 1, 1, true, 'loot'); ok(g1 === g0 && c1 === c0, `正式設定和測試設定一樣（v1.2.0 公開後）：墓穴 ${c1} = 哥布林 ${g1} × 1.1`) }

console.log(`\n${n - fails}／${n} 通過`)
process.exit(fails ? 1 : 0)
