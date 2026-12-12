// 勇者榜改版（五大榜・轉職階段・滿級時間，2026-12-13）的自動測試：PGlite 跑正式的 schema.sql＋loot.sql。
//   node tools/test-rank2.mjs
// 驗證：滿級時間由伺服器記錄（存檔觸發器）、先滿級但溢出少的玩家排在後滿級但溢出多的前面、滿級後繼續出征不改名次；
//       轉職階段優先（二轉 Lv1 > 一轉 Lv50）、空的二轉紀錄與沒有資格的二轉不算、每人每榜只出現一次、切換職業不影響；
//       五大榜與篩選（階段、單一職業）、GM／測試／停權不上榜、訪客照算；每小時重算不需要有人開榜；
//       名次歷史與 since；回溯沙漏重置後再滿級換新時間；既有滿級時間的還原（save／obs／bound／unknown）；舊版 job_rank_get 照常。
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 700)) } else console.log('✓ ' + msg) }
const call = async (uid, fn, args = {}) => { const r = await rpc(uid, fn, args); if (r.status !== 200) return { _err: r.status, ...r.body }; return r.body }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mkSave = (o = {}) => ({ ep: 1, gold: 100, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {}, ...o })
const getSave = async (uid) => (await db.query(`select data, rev from public.saves where user_id = $1`, [uid])).rows[0]
const setSave = (uid, d) => db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [uid, JSON.stringify(d)])
const C = (await one(`select v from public.game_config where k = 'loot'`)).v, J = C.job
const need = (l, m = 1) => { const [a, b, c] = J.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 * m }
const cumTo = (lv, m = 1) => Array.from({ length: lv - 1 }, (_, i) => need(i + 1, m)).reduce((a, b) => a + b, 0)
// 用伺服器的 _job_add 加經驗（和結算、勇者手記同一個函式），寫回存檔（觸發器會看到）
const addXp = async (uid, cls, xp) => {
    const d = (await getSave(uid)).data
    const r = await one(`select public._job_add($1::jsonb, $2, $3, (select v from public.game_config where k = 'loot')) r`, [JSON.stringify(d), cls, xp])
    await setSave(uid, r.r.d); return r.r
}
const setJob = async (uid, job, o = {}) => { const d = (await getSave(uid)).data; d.job = { ...(d.job || {}), ...job }; Object.assign(d, o); await setSave(uid, d) }
const rebuild = async () => { await db.query(`update public.rank_meta set at = null, tried = null`); await db.query(`select public._rank_tick()`) }
const names = (l) => (l || []).map((x) => x.n).join()
const reach = async (uid, cls) => one(`select at, src, lo from public.job_reach where user_id = $1 and cls = $2`, [uid, cls])

// ── 帳號 ──
const mk = async (name, uid) => { uid = uid || await user(name + '@example.com'); await call(uid, 'account_bootstrap'); await call(uid, 'save_put', { p_data: mkSave(), p_rev: 0 }); await setSave(uid, mkSave({ name, cls: 'knight' })); await db.query(`update public.profiles set name = $2 where id = $1`, [uid, name]); return uid }
const A = await mk('A'), B = await mk('B'), D = await mk('D'), E = await mk('E'), F = await mk('F')
const G = await mk('guest', await anon())
const T = await mk('tester'); await db.query(`update public.profiles set role = 'tester' where id = $1`, [T])
const GM = await mk('gm'); await db.query(`update public.profiles set role = 'gm' where id = $1`, [GM])
await db.query(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`) // 存檔嚴格檢查（正式站）
const X = await mk('banned'); await db.query(`update public.profiles set banned = true where id = $1`, [X])

ok(J.adv && J.adv.paladin && J.adv.paladin.base === 'knight' && J.max === 50 && J.adv.paladin.max === 70, '正式設定有二轉（聖騎士 → 騎士，上限 70）', J.adv && J.adv.paladin)
let st = await one(`select public._job_stage($1::jsonb, 'paladin') s, public._job_stage($1::jsonb, 'knight') k, public._job_stage($2::jsonb, 'x3') x`, [JSON.stringify(J), JSON.stringify({ ...J, adv: { ...J.adv, x3: { base: 'paladin', max: 90, mul: 9 } } })])
ok(st.s.s === 2 && st.s.sys === 'knight' && st.k.s === 1 && st.k.sys === 'knight' && st.x.s === 3 && st.x.sys === 'knight', '轉職階段：騎士 1、聖騎士 2；假設的三轉（base = 聖騎士）自動是 3、仍屬騎士系', st)

// ── 1. 滿級時間：先滿級、溢出少 vs 後滿級、溢出多 ──
await setJob(A, { knight: { lv: 49, xp: need(49) - 100, xv: J.xv } })
await setJob(B, { knight: { lv: 49, xp: need(49) - 6000 > 0 ? need(49) - 6000 : 0, xv: J.xv } })
ok(!(await reach(A, 'knight')), '還沒滿級：沒有滿級紀錄')
let r = await addXp(A, 'knight', 110) // 溢出 10
ok(r.lv1 === 50 && r.d.job.knight.xp === 0, 'A 滿級：最後一場多出的經驗不留在存檔（xp = 0）', r.d.job.knight)
const ra = await reach(A, 'knight')
ok(ra && ra.src === 'live' && ra.at, 'A 滿級的瞬間由伺服器記下時間（live）', ra)
await sleep(40)
r = await addXp(B, 'knight', 9000) // 溢出很多
const rb = await reach(B, 'knight')
ok(r.lv1 === 50 && rb && new Date(rb.at) > new Date(ra.at), 'B 之後滿級（最後一場溢出約 3,000 經驗）', { rb, xp: r.d.job.knight })
for (let i = 0; i < 3; i++) await addXp(B, 'knight', 5000) // 滿級後繼續出征
r = await one(`select public._job_add($1::jsonb, 'knight', 5000, $2::jsonb) r`, [JSON.stringify((await getSave(B)).data), JSON.stringify(C)])
ok(r.r.xp === 0 && r.r.d.job.knight.xp === 0, '滿級後再拿經驗：伺服器不加（回傳 0）', r.r)
ok(JSON.stringify(await reach(B, 'knight')) === JSON.stringify(rb), 'B 滿級後再打 3 場：滿級時間不變')
await rebuild()
let R = await call(A, 'rank_get')
ok(names(R.top.knight) === 'A,B' && R.top.knight[0].r === 1 && R.top.knight[1].r === 2 && R.top.knight.every((x) => x.m === true), '騎士系榜：先滿級但溢出少的 A 第 1，後滿級溢出多的 B 第 2', R.top.knight)
// 重新登入、存檔、重算不改變
await setSave(A, (await getSave(A)).data); await setSave(B, (await getSave(B)).data)
await db.query(`update public.saves set updated_at = now() + interval '1 hour'`)
for (let i = 0; i < 3; i++) await rebuild()
R = await call(B, 'rank_get')
ok(names(R.top.knight) === 'A,B' && JSON.stringify(await reach(A, 'knight')) === JSON.stringify(ra), '存檔、重新整理、重算 3 次：順序與滿級時間都不變', R.top.knight)
// 用戶端送存檔改不了等級，也就不會產生滿級紀錄
let s = await getSave(D); const forged = JSON.parse(JSON.stringify(s.data)); forged.job = { knight: { lv: 50, xp: 0, xv: J.xv } }
r = await call(D, 'save_put', { p_data: forged, p_rev: s.rev })
ok(r.ok && r.fixed && !(await reach(D, 'knight')), '改用戶端把騎士寫成 Lv 50：存檔被換回、沒有滿級紀錄', r)

// ── 2. 轉職階段優先、空紀錄不算、每人每榜一次、切換職業不影響 ──
await setJob(D, { knight: { lv: 50, xp: 0, xv: J.xv }, paladin: { lv: 1, xp: 0, xv: J.xv } }) // paladin 只是打開技能樹建立的空紀錄
await rebuild(); R = await call(D, 'rank_get')
ok(R.top.knight.find((x) => x.n === 'D').s === 1 && R.top.knight.find((x) => x.n === 'D').c === 'knight', '只打開過二轉技能樹的空紀錄（沒有 ua、沒經驗、不是目前職業）不算二轉', R.top.knight)
await setJob(D, { paladin: { lv: 1, xp: 0, xv: J.xv, ua: Date.now() } })
await rebuild(); R = await call(D, 'rank_get')
ok(names(R.top.knight) === 'D,A,B' && R.top.knight[0].s === 2 && R.top.knight[0].lv === 1 && R.top.knight[0].c === 'paladin', '轉職後（ua）：聖騎士 Lv 1 排在所有一轉 Lv 50 之前', R.top.knight)
ok(names(R.top.all) === 'D,A,B' && R.top.all.filter((x) => x.n === 'D').length === 1, '全職業榜：D 只出現一次（取最高進度的聖騎士）', R.top.all)
ok(R.me.knight && R.me.knight.r === 1 && R.me.all.r === 1 && R.me.knight.c === 'paladin', '我的名次：五大榜都有', R.me)
await setJob(D, {}, { cls: 'mage' }); await rebuild(); const R2 = await call(D, 'rank_get')
ok(JSON.stringify(R2.top) === JSON.stringify(R.top), '切換目前職業（騎士 → 法師）：名次完全不變')
// 二轉經驗越多不會掉名次（舊版的問題）
await addXp(D, 'paladin', cumTo(30, 5)); await rebuild(); R = await call(D, 'rank_get')
ok(R.top.all[0].n === 'D' && R.top.all[0].lv === 30 && R.top.all[0].c === 'paladin', '聖騎士 Lv 30（累積已超過一轉 50）：仍是全職業第 1（舊版會掉到 Lv 30 的位置）', R.top.all)
// 沒有資格的二轉紀錄（一轉未滿級）：不算
await setJob(E, { knight: { lv: 20, xp: 5, xv: J.xv }, darkknight: { lv: 40, xp: 10, xv: J.xv, ua: 1 } })
await rebuild(); R = await call(E, 'rank_get')
ok(R.top.knight.find((x) => x.n === 'E').c === 'knight' && R.top.knight.find((x) => x.n === 'E').lv === 20, '一轉未滿級的人存檔裡有二轉紀錄：不算二轉（伺服器看資格）', R.top.knight)

// ── 3. 五大榜、篩選 ──
await setJob(F, { mage: { lv: 50, xp: 0, xv: J.xv }, archmage: { lv: 3, xp: 50, xv: J.xv, ua: 1 }, archer: { lv: 10, xp: 3, xv: J.xv } })
await setJob(G, { swordsman: { lv: 12, xp: 7, xv: J.xv } })
await setJob(T, { knight: { lv: 50, xp: 0, xv: J.xv }, paladin: { lv: 69, xp: 1, xv: J.xv, ua: 1 } })
await setJob(GM, { knight: { lv: 50, xp: 0, xv: J.xv } }); await setJob(X, { knight: { lv: 50, xp: 0, xv: J.xv } })
await rebuild(); R = await call(F, 'rank_get')
ok(['all', 'knight', 'mage', 'archer', 'swordsman'].every((b) => Array.isArray(R.top[b])) && Object.keys(R.top).length === 5, '剛好五個主要榜：全職業、騎士系、法師系、弓手系、武士系', Object.keys(R.top))
ok(names(R.top.all) === 'D,F,A,B,E,guest' || names(R.top.all).startsWith('D,F,A,B'), '全職業：二轉（D 聖騎士 30、F 魔導士 3）→ 一轉 50（A、B）→ 其他', R.top.all)
ok(!names(R.top.all).match(/tester|gm|banned/) && R.top.swordsman.some((x) => x.n === 'guest'), '測試、GM、停權不上榜；訪客照常上榜', R.top.all)
ok(R.top.mage[0].n === 'F' && R.top.mage[0].c === 'archmage' && R.top.archer[0].n === 'F' && R.top.archer[0].c === 'archer', 'F 在法師系是魔導士、在弓手系是弓手（各系各取最高）', [R.top.mage, R.top.archer])
let Fq = await call(A, 'rank_get', { p_b: 'knight', p_f: 's1' })
ok(names(Fq.list) === 'A,B,D,E' && Fq.list[2].c === 'knight' && Fq.list[2].r === 3 && Fq.list[2].m, '篩選騎士系・一轉：D 以他的騎士 Lv 50 出現（滿級最晚 → 滿級者第 3）', Fq.list)
Fq = await call(A, 'rank_get', { p_b: 'knight', p_f: 's2' })
ok(names(Fq.list) === 'D' && Fq.me === null && Fq.cnt === 1, '篩選騎士系・二轉：只有 D；A 沒有二轉 → 沒有名次', Fq)
Fq = await call(A, 'rank_get', { p_b: 'knight', p_f: 'paladin' })
ok(names(Fq.list) === 'D', '篩選單一職業：聖騎士', Fq.list)
Fq = await call(A, 'rank_get', { p_b: 'all', p_f: 's1' })
ok(new Set(Fq.list.map((x) => x.n)).size === Fq.list.length && Fq.list.find((x) => x.n === 'F').c === 'mage', '全職業・一轉：每人只出現一次（F 取法師 50，不是弓手 10）', Fq.list)
Fq = await call(A, 'rank_get', { p_b: 'knight', p_f: "x'; drop table x;--" })
ok(Fq.ok === false, '不合法的篩選參數被拒絕', Fq)
R = await call(T, 'rank_get'); ok(R.ex === true && Object.keys(R.me).length === 0, '測試帳號：顯示不列入排名')

// ── 4. 滿級時間由達成先後決定，A 用回溯沙漏重置後再滿級：換成新的時間 ──
await db.query(`delete from public.runs where user_id = $1`, [A])
s = await getSave(A); s.data.bag[0] = { u: 900, k: 'jobreset', n: 1 }; await setSave(A, s.data)
const pv = await call(A, 'jobreset_preview'); r = await call(A, 'use_jobreset', { p_rev: pv.rev, p_books: pv.books })
ok(r.ok, '回溯沙漏使用成功（既有流程不變）', r)
await rebuild(); R = await call(A, 'rank_get')
ok(!R.top.knight.some((x) => x.n === 'A'), '重置後 A 不再是滿級（一轉 Lv 1 沒經驗 → 不上榜）', R.top.knight)
await setJob(A, { knight: { lv: 49, xp: 0, xv: J.xv } }); await addXp(A, 'knight', need(49))
const ra2 = await reach(A, 'knight')
ok(ra2.src === 'live' && new Date(ra2.at) > new Date(rb.at), '重置後再次滿級：換成新的時間（晚於 B）', ra2)
await rebuild(); Fq = await call(A, 'rank_get', { p_b: 'knight', p_f: 's1' })
ok(names(Fq.list).indexOf('B') < names(Fq.list).indexOf('A'), '一轉滿級的比較：B 現在在 A 前面', Fq.list)

// ── 5. 每小時重算：不需要有人打開勇者榜 ──
await db.query(`update public.rank_meta set at = now() - interval '2 hours', tried = null`)
const g0 = (await one(`select gen from public.rank_meta`)).gen
await setJob(E, { knight: { lv: 21, xp: 0, xv: J.xv } }) // 有人存檔
let m = await one(`select gen, at from public.rank_meta`)
ok(m.gen === g0 + 1 && new Date(m.at) > new Date(Date.now() - 60000), '上個整點之後的第一次存檔：自動重算（沒有人開榜）', [g0, m])
await setJob(E, { knight: { lv: 22, xp: 0, xv: J.xv } })
ok((await one(`select gen from public.rank_meta`)).gen === g0 + 1, '同一個整點內再存檔：不重算')
// 重算失敗不影響存檔
await db.query(`update public.rank_meta set at = null, tried = null`)
await db.query(`alter table public.rank_rec rename column name to name_x`)
await setJob(E, { knight: { lv: 23, xp: 0, xv: J.xv } })
s = await getSave(E); m = await one(`select err, gen from public.rank_meta`)
ok(s.data.job.knight.lv === 23 && m.err && m.gen === g0 + 1, '重算出錯：存檔照常寫入、保留上一份快照、記下錯誤', m)
await db.query(`alter table public.rank_rec rename column name_x to name`)

// ── 6. 名次歷史與 since ──
await rebuild()
const h0 = (await one(`select count(*)::int c from public.rank_hist`)).c
let sinceA = (await one(`select since from public.rank_board where b = 'all' and user_id = $1`, [D])).since
await rebuild()
ok((await one(`select count(*)::int c from public.rank_hist`)).c === h0 && String((await one(`select since from public.rank_board where b = 'all' and user_id = $1`, [D])).since) === String(sinceA), '名次沒變：不寫歷史、since 不變')
await setJob(E, { knight: { lv: 50, xp: 0, xv: J.xv }, paladin: { lv: 40, xp: 0, xv: J.xv, ua: 1 } }) // E 超前 D
await rebuild()
const hs = (await db.query(`select b, rk, pk from public.rank_hist where user_id = $1 and b = 'all' order by id desc limit 1`, [D])).rows[0]
const he = (await db.query(`select b, rk, pk from public.rank_hist where user_id = $1 and b = 'knight' order by id desc limit 1`, [E])).rows[0]
ok(hs && hs.pk === 1 && hs.rk === 2 && he && he.rk === 1, '名次變動寫進歷史：D 全職業 1 → 2、E 騎士系升到第 1', [hs, he])
const sd = await one(`select public._rank_standing($1) s`, [E])
ok(sd.s.all.r === 1 && sd.s.knight.r === 1 && sd.s.all.st === 2 && sd.s.all.since > Date.now() - 60000, '稱號資格判定（伺服器）：E 目前全職業與騎士系第 1、從何時開始', sd.s)
ok(JSON.stringify((await one(`select public._rank_standing($1) s`, [GM])).s) === '{}', 'GM 沒有任何名次')
r = await call(E, '_rank_standing', { p_uid: E }); ok(r._err === 404, '用戶端不能直接呼叫內部函式', r)

// ── 7. 既有滿級時間的還原 ──
const P = []
for (const k of ['r1', 'r2', 'r3', 'r4', 'r5']) P.push(await mk(k))
await db.query(`alter table public.saves disable trigger saves_job_reach`) // 模擬「功能上線前就已經滿級」
await setJob(P[0], { mage: { lv: 50, xp: 0, xv: J.xv, at: Date.parse('2026-12-11T10:00:00Z') } })
await setJob(P[1], { mage: { lv: 50, xp: 0, xv: J.xv } })
await db.query(`insert into public.run_obs (run, user_id, at, started_at, cls, jobxp, job_lv) values (gen_random_uuid(), $1, '2026-12-09T14:41:58Z', '2026-12-09T14:32:00Z', 'mage', 1262, 50), (gen_random_uuid(), $1, '2026-12-09T15:00:00Z', '2026-12-09T14:50:00Z', 'mage', 0, 50)`, [P[1]])
await setJob(P[2], { mage: { lv: 50, xp: 0, xv: J.xv } })
await db.query(`insert into public.run_obs (run, user_id, at, started_at, cls, jobxp, job_lv) values (gen_random_uuid(), $1, '2026-12-09T14:48:17Z', '2026-12-09T14:36:01Z', 'mage', 0, 50)`, [P[2]])
await db.query(`insert into public.save_backups (user_id, data, rev, reason, created_at) values ($1, '{"job":{"mage":{"lv":45}}}', 1, 'daily', '2026-12-09T01:49:53Z'), ($1, '{"job":{"mage":{"lv":50}}}', 2, 'daily', '2026-12-10T04:36:31Z')`, [P[2]])
await setJob(P[3], { mage: { lv: 50, xp: 0, xv: J.xv } })
await db.query(`insert into public.save_backups (user_id, data, rev, reason, created_at) values ($1, '{"job":{"mage":{"lv":40}}}', 1, 'daily', '2026-12-08T00:00:00Z'), ($1, '{"job":{"mage":{"lv":50}}}', 2, 'daily', '2026-12-10T00:00:00Z')`, [P[3]])
await setJob(P[4], { mage: { lv: 50, xp: 0, xv: J.xv } })
await db.query(`alter table public.saves enable trigger saves_job_reach`)
const nres = (await one(`select public._job_reach_restore() n`)).n
const rr = await Promise.all(P.map((u) => reach(u, 'mage')))
ok(nres === 5, '還原：補了 5 筆（已經有紀錄的不動）', nres)
ok(rr[0].src === 'save' && new Date(rr[0].at).toISOString() === '2026-12-11T10:00:00.000Z', '存檔有伺服器寫的達成時間 → 直接採用（save）', rr[0])
ok(rr[1].src === 'obs' && new Date(rr[1].at).toISOString() === '2026-12-09T14:41:58.000Z', '有「拿到經驗後滿級」的那一場 → 那一場的結算時間（obs），不看之後滿級的場次', rr[1])
ok(rr[2].src === 'bound' && new Date(rr[2].at).toISOString() === '2026-12-09T14:36:01.000Z' && new Date(rr[2].lo).toISOString() === '2026-12-09T01:49:53.000Z', '紀錄開始前就滿級 → 上限＝已是滿級的第一場的開始時間、下限＝最後一份未滿級的備份（bound）', rr[2])
ok(rr[3].src === 'bound' && new Date(rr[3].at).toISOString() === '2026-12-10T00:00:00.000Z' && new Date(rr[3].lo).toISOString() === '2026-12-08T00:00:00.000Z', '只有每日備份 → 第一份滿級的備份時間（bound）', rr[3])
ok(rr[4].src === 'unknown' && rr[4].at === null, '完全查不到 → unknown，不捏造時間', rr[4])
ok((await one(`select public._job_reach_restore() n`)).n === 0, '還原可以重複執行（第二次 0 筆）')
await rebuild(); Fq = await call(A, 'rank_get', { p_b: 'mage', p_f: 's1' })
ok(names(Fq.list) === 'r3,r2,r4,r1,F,r5', '法師一轉滿級：依還原的時間排序（上限 14:36:01 的 r3 在 14:41:58 的 r2 前面），unknown 排在同階段滿級者的最後', Fq.list)

// ── 8. 舊版用戶端的 job_rank_get 照常 ──
await db.query(`update public.job_rank_meta set at = null, tried = null`)
R = await call(A, 'job_rank_get'); ok(R.top && R.top.all && R.top.all.length > 0, '舊版勇者榜 job_rank_get 照常可用（正式站舊用戶端）', R.top && R.top.all)

// ── 9. 王者稱號的身分核對（v1.15.1）：不能只靠名字 ──
await db.query(`update public.game_config set v = jsonb_set(coalesce(v, '{}'::jsonb), '{key}', '"k-test"') where k = 'spec'`)
await db.query(`insert into public.game_config (k, v) select 'spec', '{"key":"k-test"}'::jsonb where not exists (select 1 from public.game_config where k = 'spec')`)
await rebuild(); R = await call(A, 'rank_get')
const hold = R.top.all[0], holdN = hold.n
const holdU = (await one(`select user_id from public.rank_board where gen = (select gen from public.rank_meta where id = 1) and b = 'all' and ord = 1`)).user_id
const other = [A, B, D, E, F].find((u) => u !== holdU)
const tk = await call(holdU, 'rank_title_tok', { p_nid: 'abc123' })
ok(tk.ok && tk.bs.includes('all') && /^[0-9a-f]{16}$/.test(tk.tok), '第一名取得展示憑證（附上自己是哪些榜的第一名）', tk)
const no = await call(other, 'rank_title_tok', { p_nid: 'abc123' })
ok(no.ok && no.bs.length === 0 && !no.tok, '不是第一名：拿不到憑證', no)
let v = await call(other, 'rank_title_ok', { p_q: [[holdN, 'abc123', tk.tok]] })
ok(Array.isArray(v[0]) && v[0].includes('all'), '別人核對持有者：名字＋大廳代號＋憑證正確 → 回傳他的榜', v)
v = await call(other, 'rank_title_ok', { p_q: [[holdN, 'zzz999', tk.tok]] })
ok(v[0] === null, '抄憑證但換了大廳代號 → 不通過', v)
v = await call(other, 'rank_title_ok', { p_q: [[holdN, 'abc123', '0000000000000000']] })
ok(v[0] === null, '假冒持有者的名字、自己編憑證 → 不通過', v)
const fake = await call(other, 'rank_title_tok', { p_nid: 'abc123' })
v = await call(other, 'rank_title_ok', { p_q: [[holdN, 'abc123', String(fake.tok || 'ffffffffffffffff')]] })
ok(v[0] === null, '用自己的帳號取憑證再冒用第一名的名字 → 拿不到憑證、不通過', v)
v = await call(other, 'rank_title_ok', { p_q: [['不存在的人', 'abc123', tk.tok]] })
ok(v[0] === null, '真憑證配上別的名字 → 不通過（名字必須是快照裡的第一名）', v)
ok((await call(holdU, 'rank_title_tok', { p_nid: "x'; drop" })).ok === false, '大廳代號格式不對 → 拒絕')
const old = await one(`select public._rank_ttok($1, 'abc123', floor(extract(epoch from now()) / 600)::bigint - 1) a, public._rank_ttok($1, 'abc123', floor(extract(epoch from now()) / 600)::bigint - 2) b`, [holdU])
v = await call(other, 'rank_title_ok', { p_q: [[holdN, 'abc123', old.a], [holdN, 'abc123', old.b]] })
ok(Array.isArray(v[0]) && v[1] === null, '上一個 10 分鐘時段的憑證仍有效，再早就失效', v)
v = await call(other, 'rank_title_ok', { p_q: Array.from({ length: 21 }, () => [holdN, 'abc123', tk.tok]) })
ok(Array.isArray(v) && v.length === 0, '一次超過 20 筆 → 不處理', v)

console.log(`\n${n - fails}/${n} 通過`)
process.exit(fails ? 1 : 0)
