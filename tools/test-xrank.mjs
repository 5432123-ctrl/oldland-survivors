// 聖誕討伐貢獻排行榜（schema.sql 的 @xrank）的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-xrank.mjs
// 驗證：開關（off／tester／all）；歷史場次自動回溯（不另外存分數）；只算正式場次（測試場、作廢場、第 n 場之後都不算）；
//       排名與同分處理；GM 與停權帳號不列入；第 n 場結算的同一筆交易自動鎖榜發獎；重送結算、再試一次都不重複發；
//       紀錄不齊時暫緩、補齊後由排程補發；排行榜出錯不影響那一場的結算；信件標題與內文；獎勵入帳的數量；
//       紅裝寶箱（只出穿得上的紅裝、綁定、背包滿不扣、版本不符拒絕、Beta 不寫存檔）；Beta 的排行榜與正式站互不影響；權限。
import { boot } from './pg-mock.mjs'
import crypto from 'node:crypto'

const { db, rpc, user } = await boot()
let fails = 0, n = 0
const ok = (c, msg, extra) => { n++; if (!c) { fails++; console.log('✗ ' + msg, extra === undefined ? '' : JSON.stringify(extra).slice(0, 900)) } else console.log('✓ ' + msg) }
const BETA = 'beta.366.1', PROD = 'prod.366.1'
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const qa = async (s, a = []) => (await db.query(s, a)).rows
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (U, fn, a = {}, ch = PROD) => { const r = await rpc(U.u, fn, a, ch, U.d.sid, U.d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'player', save = {}) => {
    const U = { u: await user(`xr${++nU}@example.test`), d: dev(), name: 'xr' + nU }
    await call(U, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [U.u, role, U.name])
    await call(U, 'save_put', { p_data: mkSave(save), p_rev: 0 })
    return U
}
const sv = (U) => q1(`select data, rev from public.saves where user_id = $1`, [U.u])
const acct = async (U, env = 'prod') => (await q1(`select * from public.xmas_acct where user_id = $1 and env = $2`, [U.u, env])) || { orn: 0, pts: 0, box: 0, rbox: 0 }
const setX = (patch) => db.query(`update public.game_config set v = v || $1::jsonb where k = 'xmas'`, [JSON.stringify(patch)])
const setRank = (patch) => db.query(`update public.game_config set v = jsonb_set(v, '{rank}', (v -> 'rank') || $1::jsonb) where k = 'xmas'`, [JSON.stringify(patch)])
const T = (h) => new Date(Date.now() + h * 3600e3).toISOString()
await setX({ t0: T(-72), t1: T(240), t2: T(320), on: { prod: 'all', beta: 'tester' } })
const X0 = (await q1(`select v from public.game_config where k = 'xmas'`)).v
ok(X0.rank && X0.rank.on.prod === 'off' && X0.rank.on.beta === 'tester' && X0.rank.n === 3 && X0.rank.top === 30 && X0.rank.rw.length === 6, '預設設定：正式站 off、Beta 只給測試玩家、3 場、前 30 名、6 段獎勵', X0.rank)
ok(X0.rank.rw[0].rb === 3 && X0.rank.rw[0].pb === 3 && X0.rank.rw[1].rb === 2 && X0.rank.rw[1].pb === 2 && X0.rank.rw[2].rb === 1 && X0.rank.rw[2].pb === 1, '第 1～3 名：紅裝寶箱與聖誕寵物箱 3／2／1（創辦人指定）')

// 一場黑化聖誕老人：建立場次、讓玩家入場、照服務的格式送結算。rows = [[玩家, 貢獻值, 輸出, 等級(預設 2)]]
let slotN = 0, evN = 0
const mkEv = async (env, kind, hoursAgo, rows) => {
    const id = (await q1(`insert into public.wb_events (env, kind, t0, state, cfg) values ($1, $2, now() - make_interval(secs => $3), 'run', '{"boss":"xmas"}'::jsonb) returning id`, [env, kind, hoursAgo * 3600 + ++evN])).id
    const out = []
    for (const [U, sc, dmg, tier] of rows) {
        const slot = slotN++ % 200
        await db.query(`insert into public.wb_joins (ev, user_id, slot, name, cls) values ($1, $2, $3, $4, 'knight')`, [id, U.u, slot, U.name])
        out.push({ slot, tier: tier ?? 2, sc, dmg, res: 0, bz: 1, bell: 1, act: 300, downs: 0, pots: {} })
    }
    return { id, result: { res: 'win', boss: 'xmas', t: 300, n: rows.length, rows: out, flags: [] } }
}
const settle = async (E) => (await q1(`select public._wb_settle($1::uuid, $2::jsonb) r`, [E.id, JSON.stringify(E.result)])).r
const fin = async (env = 'prod') => (await q1(`select * from public.xmas_rank_state where env = $1`, [env])) || {}
const mails = (U) => qa(`select title, body, items, sender, batch_id from public.mails where user_id = $1 and title = '聖誕討伐排行榜獎勵' order by id`, [U.u])

const P = []; for (let i = 0; i < 6; i++) P.push(await mk('player'))
const GM = await mk('gm'), BAN = await mk('player'), TE = await mk('tester')

// ── 1. 開關：正式站 off 時看不到、結算不會發獎
{
    const E1 = await mkEv('prod', 'xmas', 50, [[P[0], 5.5, 900000], [P[1], 4.25, 800000], [P[2], 4.25, 950000], [P[3], 2, 100000], [GM, 9.9, 5000000], [BAN, 8, 4000000], [P[4], 0.3, 10, 0]])
    const s = await settle(E1); ok(s.ok && s.n === 6, '第一場結算：6 人有效貢獻（等級 0 的不入帳，規則不變）', s)
    let r = await call(P[0], 'xmas_rank'); ok(r.ok && r.on === false, '排行榜 off：玩家看不到', r)
    ok(!(await fin()).final_at, 'off：沒有鎖榜')
    const i = await call(P[0], 'xmas_info'); ok(i.on === true && i.rank === false && i.rbox === 0, 'xmas_info：rank = false、rbox = 0', { rank: i.rank, rbox: i.rbox })
    await setRank({ on: { prod: 'all', beta: 'tester' } })
    await db.query(`update public.profiles set banned = true where id = $1`, [BAN.u])
    // 開啟之後：已經結束的那一場直接出現在榜上（回溯）
    r = await call(P[0], 'xmas_rank')
    ok(r.on && r.n === 3 && r.top === 30 && r.fin === null && r.evs.length === 3 && r.evs[0].st === 'done' && r.evs[1].st === 'soon' && r.evs[2].st === 'soon', '開啟後：3 場中 1 場已結算、2 場未開', r.evs)
    ok(r.rows.length === 4 && r.rows.map((x) => x.name).join() === [P[0], P[2], P[1], P[3]].map((x) => x.name).join(), '回溯第一場：排名正確；同分（4.25）比累計輸出；GM 與停權帳號不列入；等級 0 不上榜', r.rows)
    ok(r.rows[0].r === 1 && +r.rows[0].tot === 5.5 && +r.rows[0].sc['1'] === 5.5 && r.rows[0].n === 1 && r.me && r.me.r === 1, '欄位：名次、累計、各場、參戰場次、自己的名次', r.rows[0])
    r = await call(P[4], 'xmas_rank'); ok(r.me === null && r.rows.length === 4, '沒有有效貢獻的人：me = null')
    r = await call(GM, 'xmas_rank'); ok(r.me === null, 'GM 帳號不在榜上')
}

// ── 2. 不算的場次：測試場、作廢場；同分比參戰場次
let E2, E3
{
    const Et = await mkEv('prod', 'test', 40, [[P[3], 10, 1]]); await settle(Et)
    const Ev = await mkEv('prod', 'xmas', 39, [[P[3], 10, 1]]); await db.query(`update public.wb_events set state = 'void' where id = $1`, [Ev.id])
    const Eb = await mkEv('beta', 'xmas', 38, [[P[3], 10, 1]]); await settle(Eb)
    let r = await call(P[0], 'xmas_rank'); ok(r.rows.length === 4 && r.rows[3].name === P[3].name && +r.rows[3].tot === 2 && r.evs[1].st === 'soon', '正式站的測試場、作廢場、Beta 站的場次都不算', r.rows[3])
    E2 = await mkEv('prod', 'xmas', 26, [[P[1], 1.25, 100], [P[2], 3, 100], [P[3], 3.5, 100], [P[5], 5.5, 100]])
    await settle(E2)
    r = await call(P[5], 'xmas_rank')
    // P0 5.5(1 場) P1 5.5(2 場) P2 7.25 P3 5.5(2 場, 輸出 100100) P5 5.5(1 場, 輸出 100)
    ok(r.rows.map((x) => x.name).join() === [P[2], P[1], P[3], P[0], P[5]].map((x) => x.name).join(), '第二場後：同分（5.5）先比參戰場次、再比累計輸出', r.rows.map((x) => [x.name, x.tot, x.n]))
    ok(r.me.r === 5 && r.evs[1].st === 'done' && r.evs[2].st === 'soon' && r.fin === null && !(await fin()).final_at, '2／3 場：還沒鎖榜', r.me)
    ok((await mails(P[2])).length === 0 && (await acct(P[2])).rbox === 0, '還沒結算：沒有信、沒有獎勵')
}

// ── 3. 第三場：排行榜出錯不影響結算 → 紀錄不齊時暫緩 → 補齊後由排程補發
{
    E3 = await mkEv('prod', 'xmas', 2, [[P[0], 3, 500], [P[2], 1, 100], [P[4], 2.5, 100]])
    const rw0 = X0.rank.rw
    await setRank({ rw: [{ a: 'x', b: 1, rb: 1 }] })
    const b0 = (await acct(P[0])).box
    let s = await settle(E3)
    ok(s.ok && s.n === 3 && (await q1(`select state from public.wb_events where id = $1`, [E3.id])).state === 'done' && (await acct(P[0])).box === b0 + 1, '排行榜設定壞掉：第三場照常結算（寵物箱照發）', s)
    ok((await q1(`select count(*)::int c from public.audit_log where action = 'xmas_rank_err'`)).c === 1 && !(await fin()).final_at && (await q1(`select count(*)::int c from public.xmas_rank_final`)).c === 0, '錯誤留下紀錄、沒有鎖榜、沒有半套資料')
    await setRank({ rw: rw0 })
    // 紀錄不齊：第二場少一筆
    const lost = await q1(`delete from public.xmas_boss_log where ev = $1 and user_id = $2 returning *`, [E2.id, P[5].u])
    let t = (await q1(`select public._xmas_rank_try('prod') r`)).r
    ok(t.ok === false && t.reason === 'hold' && !(await fin()).final_at && (await fin()).held_at && (await q1(`select count(*)::int c from public.audit_log where action = 'xmas_rank_hold'`)).c === 1, '貢獻紀錄不齊：暫緩，不發獎', t)
    t = (await q1(`select public._xmas_rank_try('prod') r`)).r
    ok(t.reason === 'hold' && (await q1(`select count(*)::int c from public.audit_log where action = 'xmas_rank_hold'`)).c === 1, '暫緩期間重試：不重複寫稽核')
    await db.query(`insert into public.xmas_boss_log (ev, user_id, tier, score, pts, box, stat, at) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [lost.ev, lost.user_id, lost.tier, lost.score, lost.pts, lost.box, lost.stat, lost.at])
    // 排程（世界 BOSS 服務每 20 秒呼叫）補發
    await db.query(`select public._xmas_sched('prod')`)
    const F = await fin(); ok(F.final_at && F.n === 6 && F.evs.length === 3 && F.held_at === null, '紀錄補齊後：排程自動鎖榜（6 人上榜）', F)
}

// ── 4. 鎖榜後：名次、信件、獎勵入帳、不重複
{
    // 累計：P2 8.25(3) P0 8.5(2) P1 5.5(2) P3 5.5(2) P5 5.5(1) P4 2.5(1)
    const rows = await qa(`select rk, user_id, n, total, rw, mail_id from public.xmas_rank_final where env = 'prod' order by rk`)
    ok(rows.map((x) => x.user_id).join() === [P[0], P[2], P[1], P[3], P[5], P[4]].map((x) => x.u).join(), '最終名次', rows.map((x) => [x.rk, +x.total, x.n]))
    const a0 = await acct(P[0]), a2 = await acct(P[2]), a1 = await acct(P[1]), a3 = await acct(P[3]), a4 = await acct(P[4])
    ok(a0.rbox === 3 && a2.rbox === 2 && a1.rbox === 1 && a3.rbox === 0 && a4.rbox === 0, '紅裝寶箱入帳：3／2／1／0', [a0.rbox, a2.rbox, a1.rbox, a3.rbox])
    // 寵物箱：每場討伐成功 1 個＋名次獎勵
    ok(a0.box === 2 + 3 && a2.box === 3 + 2 && a1.box === 2 + 1 && a3.box === 3 + 1 && a4.box === 1 + 1, '聖誕寵物箱入帳：3／2／1／1（加上每場討伐原本的 1 個；P3 多打過一場測試場）', [a0.box, a2.box, a1.box, a3.box, a4.box])
    const base = async (U) => +(await q1(`select coalesce(sum(pts), 0) s from public.xmas_boss_log l join public.wb_events e on e.id = l.ev where l.user_id = $1 and e.env = 'prod'`, [U.u])).s
    ok(a3.pts === await base(P[3]) + 800 && a4.pts === await base(P[4]) + 800 && a0.pts === await base(P[0]), '聖誕點數入帳：第 4～10 名 +800，前三名沒有', [a3.pts, a4.pts, a0.pts])
    const m0 = await mails(P[0]), m3 = await mails(P[3])
    ok(m0.length === 1 && m0[0].sender === '聖誕老人' && m0[0].items.length === 0 && m0[0].body.includes('第 1 名') && m0[0].body.includes('紅裝寶箱 ×3、聖誕寵物箱 ×3') && m0[0].body.includes('累計貢獻值：8500（參戰 2 場）'), '第 1 名的信：標題、名次、獎勵、累計貢獻值', m0[0])
    ok(m3.length === 1 && m3[0].body.includes('第 4 名') && m3[0].body.includes('聖誕寵物箱 ×1、聖誕點數 ×800') && !m3[0].body.includes('Beta'), '第 4 名的信', m3[0] && m3[0].body)
    ok((await mails(GM)).length === 0 && (await mails(BAN)).length === 0 && (await acct(GM)).rbox === 0, 'GM 與停權帳號：沒有信、沒有名次獎勵')
    const bt = await q1(`select * from public.mail_batches where id = $1`, [m0[0].batch_id]); ok(bt.recipients === 6 && bt.title === '聖誕討伐排行榜獎勵' && bt.target_name === 'xmas-rank-prod' && bt.sender_id === null, '發送紀錄：一批 6 封', bt)
    const au = await q1(`select detail from public.audit_log where action = 'xmas_rank_final'`); ok(au.detail.players === 6 && au.detail.rewarded === 6 && au.detail.rows.length === 6 && au.detail.rows[0].rk === 1 && au.detail.evs.length === 3, '稽核紀錄：完整名次表與場次', au.detail.rows[0])
    ok((await q1(`select count(*)::int c from public.xmas_log where ev = 'rank' and env = 'prod'`)).c === 6, '活動履歷：每位上榜玩家一筆')
    // 不重複：再試、重送第三場的結算、再排程
    const t = (await q1(`select public._xmas_rank_try('prod') r`)).r; ok(t.ok && t.dup === true, '再試一次：已經結算過', t)
    const s = await settle(E3); ok(s.ok && s.dup === true, '重送第三場的結算：已結算', s)
    await db.query(`select public._xmas_sched('prod')`)
    ok((await acct(P[0])).rbox === 3 && (await mails(P[0])).length === 1 && (await q1(`select count(*)::int c from public.mails where title = '聖誕討伐排行榜獎勵'`)).c === 6 && (await q1(`select count(*)::int c from public.audit_log where action = 'xmas_rank_final'`)).c === 1, '獎勵與信件都沒有多發')
    // 第四場不影響已經鎖定的排行榜
    const E4 = await mkEv('prod', 'xmas', 1, [[P[4], 11, 1], [P[5], 11, 1]]); await settle(E4)
    const r = await call(P[4], 'xmas_rank')
    ok(r.fin > 0 && r.rows.length === 6 && r.me.r === 6 && +r.me.tot === 2.5 && r.evs.length === 3 && r.evs.every((x) => x.st === 'done') && r.rbox === 0, '鎖榜後的第四場不算；排行榜維持最終結果', r.me)
    const r0 = await call(P[0], 'xmas_rank'); ok(r0.rbox === 3 && r0.me.r === 1 && +r0.rows[0].sc['1'] === 5.5 && +r0.rows[0].sc['3'] === 3 && r0.rows[0].sc['2'] === undefined, '第 1 名：各場貢獻值（沒參加的場次沒有值）、3 個紅裝寶箱', r0.rows[0])
    ok((await acct(P[4])).rbox === 0 && (await mails(P[4])).length === 1, '第四場之後沒有再發')
}

// ── 5. 紅裝寶箱
{
    const U = P[0]
    let s = await sv(U)
    let r = await call(U, 'xmas_rbox_open', { p_rev: s.rev - 1 }); ok(r.ok === false && r.reason === 'stale' && (await acct(U)).rbox === 3, '存檔版本不符：拒絕、不扣箱子', r)
    r = await call(U, 'xmas_rbox_open', { p_rev: s.rev })
    const it = r.ok && r.data.bag.find((x) => x && x.u === r.u)
    ok(r.ok && r.rbox === 2 && r.got[0][1] === 1 && CFG.items[r.got[0][0]].q === 4 && it && it.k === r.got[0][0] && it.nb === 2 && r.rev === s.rev + 1, '開箱：一件紅色裝備進背包、綁定（nb = 2）、箱子剩 2', r.ok ? { got: r.got, it } : r)
    ok((await q1(`select count(*)::int c from public.asset_log where user_id = $1 and ev = 'xmas'`, [U.u])).c === 1 && (await q1(`select count(*)::int c from public.xmas_log where user_id = $1 and ev = 'rbox'`, [U.u])).c === 1, '開箱留下資產履歷與活動履歷')
    const wear = await q1(`select public._wear_ok($1, 'knight', (select v from public.game_config where k = 'loot')) w`, [r.got[0][0]]); ok(wear.w === true, '開出來的是目前職業穿得上的')
    // 背包滿
    s = await sv(U); const full = { ...s.data, bag: s.data.bag.map((x) => x || { u: 0, k: 'x' }) }
    await db.query(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(coalesce(nullif(x, 'null'::jsonb), '{"k":"pot_r","n":1}'::jsonb)) from jsonb_array_elements(data -> 'bag') t(x))) where user_id = $1`, [U.u]); void full
    r = await call(U, 'xmas_rbox_open', { p_rev: s.rev }); ok(r.ok === false && r.reason === 'full' && (await acct(U)).rbox === 2, '背包滿：拒絕、不扣箱子', r)
    r = await call(P[3], 'xmas_rbox_open', { p_rev: (await sv(P[3])).rev }); ok(r.ok === false && r.reason === 'none', '沒有箱子：拒絕', r)
    const i = await call(U, 'xmas_info'); ok(i.rbox === 2 && i.rank === true, 'xmas_info 帶出剩下的紅裝寶箱', { rbox: i.rbox, rank: i.rank })
}

// ── 6. Beta：只算 from_at 之後的演練、和正式站互不影響、不寫存檔
{
    const pf = await fin('prod')
    let r = await call(TE, 'xmas_rank', {}, BETA); ok(r.on === true && r.rows.length === 0 && r.fin === null && r.tester === true, 'Beta：測試玩家看得到，之前的 Beta 場次不算（from_at 之前）', r.rows)
    r = await call(P[0], 'xmas_test', { p_what: 'rankev' }, BETA); ok(r.ok === false, '一般玩家不能用測試工具', r)
    r = await call(TE, 'xmas_test', { p_what: 'rankev' }, PROD); ok(r.ok === false, '測試工具只在 Beta 站', r)
    for (let k = 0; k < 2; k++) { r = await call(TE, 'xmas_test', { p_what: 'rankev' }, BETA); ok(r.ok, `Beta 模擬第 ${k + 1} 場`, r) }
    r = await call(TE, 'xmas_rank', {}, BETA); ok(r.rows.length === 1 && r.me.r === 1 && r.me.n === 2 && r.fin === null && r.evs[1].st === 'done' && r.evs[2].st === 'soon', 'Beta：2 場後在榜上、還沒鎖榜', r.me)
    const sv0 = await sv(TE)
    r = await call(TE, 'xmas_test', { p_what: 'rankev' }, BETA)
    r = await call(TE, 'xmas_rank', {}, BETA); ok(r.fin > 0 && r.me.r === 1 && r.me.n === 3 && r.rbox === 3, 'Beta：第 3 場後自動鎖榜、第 1 名拿到 3 個紅裝寶箱', r.me)
    const ab = await acct(TE, 'beta'), ap = await acct(TE, 'prod'); ok(ab.rbox === 3 && ab.box === 3 && ap.rbox === 0 && ap.box === 0, 'Beta 的獎勵只在 Beta 測試錢包', [ab.rbox, ab.box, ap.rbox, ap.box])
    const mb = await mails(TE); ok(mb.length === 1 && mb[0].body.includes('Beta 測試站') && mb[0].body.includes('第 1 名'), 'Beta 的信件有測試標示', mb[0] && mb[0].body)
    const pf2 = await fin('prod'); ok(+new Date(pf2.final_at) === +new Date(pf.final_at) && (await q1(`select count(*)::int c from public.xmas_rank_final where env = 'prod'`)).c === 6, '正式站的鎖榜不受 Beta 影響')
    r = await call(TE, 'xmas_rbox_open', { p_rev: 0 }, BETA); const sv1 = await sv(TE)
    ok(r.ok && r.test === true && r.rbox === 2 && !r.data && sv1.rev === sv0.rev, 'Beta 開紅裝寶箱：只回傳內容、不寫存檔', r)
    r = await call(TE, 'xmas_test', { p_what: 'rankreset' }, BETA); ok(r.ok, 'Beta 重置排行榜')
    r = await call(TE, 'xmas_rank', {}, BETA); ok(r.fin === null && r.rows.length === 0 && r.evs.every((x) => x.st === 'soon'), '重置後：空榜、可以重新測試', r.evs)
    for (let k = 0; k < 3; k++) await call(TE, 'xmas_test', { p_what: 'rankev' }, BETA)
    ok((await mails(TE)).length === 2 && (await fin('beta')).final_at, '重置後再跑三場：再結算一次（Beta 測試用）')
    r = await call(TE, 'xmas_test', { p_what: 'rbox', p_n: 2 }, BETA); ok(r.ok && (await acct(TE, 'beta')).rbox === 2 + 3 + 2, '測試工具：加紅裝寶箱')
}

// ── 7. 權限
{
    const pv = await q1(`select has_function_privilege('authenticated', 'public._xmas_rank_try(text)', 'execute') a, has_function_privilege('anon', 'public.xmas_rank()', 'execute') b,
        has_function_privilege('authenticated', 'public.xmas_rank()', 'execute') c, has_function_privilege('authenticated', 'public.xmas_rbox_open(integer)', 'execute') d,
        has_function_privilege('authenticated', 'public._xmas_rank_calc(text)', 'execute') e, has_table_privilege('authenticated', 'public.xmas_rank_final', 'select') f`)
    ok(!pv.a && !pv.b && pv.c && pv.d && !pv.e && !pv.f, '權限：內部函式與資料表不開放，玩家只能呼叫 xmas_rank／xmas_rbox_open', pv)
    const r = await rpc(null, 'xmas_rank', {}, PROD); ok(r.status !== 200 || r.body.ok !== true, '沒登入不能讀', r.status)
}

console.log(`\n${n - fails} / ${n} 通過`)
process.exit(fails ? 1 : 0)
