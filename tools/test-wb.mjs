// 世界 BOSS「血月降臨」的伺服器測試：PGlite＋schema.sql＋loot.sql，只在記憶體，不連任何線上服務。
//   node tools/test-wb.mjs
// 涵蓋：開關與站別、排程時間、服務金鑰、資格、名額、位置代號與金鑰、單一操作權、結算只收一次、獎勵只領一次、Beta 不寫存檔、正式站寫存檔。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { boot } from './pg-mock.mjs'
new Function(fs.readFileSync(new URL('../src/wbdef.js', import.meta.url), 'utf8'))()
const { playerKey, topicOf } = globalThis.OL_WBDEF
const { db, rpc, user } = await boot()
const W = {}
const BETA = 'beta.287.0', PROD = 'prod.287.0'
let fail = 0
const ok = (c, m, x) => { console.log(`${c ? '✓' : '✗'} ${m}`, x === undefined ? '' : JSON.stringify(x).slice(0, 260)); if (!c) fail++ }
const q1 = async (s, a = []) => (await db.query(s, a)).rows[0]
const dev = () => ({ sid: crypto.randomUUID(), ctx: [1, 2, 3].map(() => Math.random().toString(36).slice(2, 10)).join('.') })
const call = async (u, d, fn, a = {}, ch = BETA) => { const r = await rpc(u, fn, a, ch, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const CFG = (await q1(`select v from public.game_config where k = 'loot'`)).v
const mkSave = (o = {}) => ({ ep: 1, gold: 1000, dia: 0, cls: 'knight', bag: Array(CFG.bag || 48).fill(null), eq: {}, box: [], wh: [], uid: 100, gift: {}, meta: {}, name: '勇者', ...o })
let nU = 0
const mk = async (role = 'tester', cleared = true) => {
    const u = await user(`wb${++nU}@example.test`), d = dev()
    await call(u, d, 'account_bootstrap')
    await db.query(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, 'wb' + nU])
    await call(u, d, 'save_put', { p_data: mkSave(), p_rev: 0 })
    if (cleared) await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [u])
    return { u, d }
}
const mkKey = async (env, label) => { const k = 'olw_' + crypto.randomBytes(32).toString('base64url'); await db.query(`insert into public.wb_keys (label, hash, env) values ($1, sha256(convert_to($2, 'UTF8')), $3)`, [label, k, env]); return k }
const svc = async (key, what, arg = {}) => { const r = await rpc(null, 'wb_svc', { p_what: what, p_arg: arg }, null, null, null, key === null ? undefined : { 'x-ol-wb-key': key }); return { st: r.status, ...r.body } }
const sv = (u) => q1(`select data, rev from public.saves where user_id = $1`, [u])

// ── 1. 排程時間（台灣時間週日 20:00）
{
    const nx = async (t) => (await q1(`select to_char(public._wb_next($1::timestamptz) at time zone 'Asia/Taipei', 'YYYY-MM-DD HH24:MI') x`, [t])).x
    ok(await nx('2026-12-20 19:00+08') === '2026-12-20 20:00', '週日 19:00 → 當天 20:00')
    ok(await nx('2026-12-20 20:10+08') === '2026-12-20 20:00', '活動進行中 → 還是這一場')
    ok(await nx('2026-12-20 21:00+08') === '2026-12-27 20:00', '結束後 → 下週日')
    ok(await nx('2026-12-23 03:00+08') === '2026-12-27 20:00', '週三 → 這週日')
}
// ── 2. 服務金鑰
const KB = await mkKey('beta', 'test-beta'), KP = await mkKey('prod', 'test-prod')
{
    ok((await svc(null, 'sched')).st === 401, '沒有金鑰 → 401')
    ok((await svc('olw_' + 'A'.repeat(43), 'sched')).st === 401, '錯的金鑰 → 401')
    const a = await mk(); const r = await rpc(a.u, 'wb_svc', { p_what: 'sched', p_arg: {} }, BETA, a.d.sid, a.d.ctx, { 'x-ol-wb-key': KB })
    ok(r.status === 403, '登入的玩家不能呼叫服務接口（就算拿到金鑰）', r.status)
    const s = await svc(KB, 'sched'); ok(s.ok && s.ev === null, '平常沒有場次', s)
    await db.query(`update public.wb_keys set revoked_at = now() where label = 'test-beta'`)
    ok((await svc(KB, 'sched')).st === 401, '撤銷的金鑰 → 401')
    await db.query(`update public.wb_keys set revoked_at = null where label = 'test-beta'`)
}
// ── 3. 開關與站別
const A = await mk(), B = await mk(), C = await mk(), P = await mk('player'), N = await mk('tester', false)
{
    let r = await call(P.u, P.d, 'wb_info'); ok(r.ok && r.on === false, 'Beta 只開放測試玩家：一般玩家看不到', r)
    r = await call(A.u, A.d, 'wb_info'); ok(r.ok && r.on && r.can && r.ev === null && r.cap === 50 && r.pre === 3600, '測試玩家看得到活動資訊', r)
    r = await call(A.u, A.d, 'wb_info', {}, PROD); ok(r.ok && r.on === false, '正式站預設關閉（同一個資料庫的內測服不受影響）', r)
    r = await call(A.u, A.d, 'wb_join'); ok(r.reason === 'none', '沒有場次不能進場', r)
    r = await call(A.u, A.d, 'wb_join', {}, PROD); ok(r.reason === 'off', '正式站不能進場', r)
    r = await call(P.u, P.d, 'wb_test', { p_in: 20 }); ok(r.reason === 'off', '一般玩家不能排測試場', r)
    r = await call(A.u, A.d, 'wb_test', { p_in: 20 }, PROD); ok(r.reason === 'off', '正式站不能排測試場', r)
}
// ── 4. 測試場：排程 → 開場 → 進場
// 每週場移到三天後：測試場要整段（v2 約一小時）排在下一個每週場的預告之前，不然離週日晚上太近時會被擋（'soon'），測試就跟著現在的時間變
await db.query(`update public.game_config set v = v || jsonb_build_object('dow', (extract(dow from now() at time zone 'Asia/Taipei')::int + 3) % 7) where k = 'wb'`)
let EV, SECRET = crypto.randomBytes(24).toString('hex'), ANCHOR = crypto.randomBytes(16).toString('hex')
{
    let r = await call(A.u, A.d, 'wb_test', { p_in: 20, p_gather: 10 }); ok(r.ok && r.id, '測試玩家排一場測試場', r); EV = r.id
    r = await call(B.u, B.d, 'wb_test', { p_in: 20 }); ok(r.reason === 'busy', '同時只能有一場', r)
    let s = await svc(KP, 'sched'); ok(s.ok && s.ev === null, '正式站的金鑰看不到 Beta 的場次', s)
    s = await svc(KB, 'sched'); ok(s.ok && s.ev && s.ev.id === EV && s.ev.left > 10 && s.ev.left <= 20 && s.sim.gather === 10 && s.sim.limit === 3275 && s.sim.late === 3200, '服務看到場次與這一場的設定（Beta：v2 的活動時段 sim2）', s)
    r = await call(A.u, A.d, 'wb_join'); ok(r.reason === 'early', '時間還沒到不能進場', r)
    ok((await svc(KB, 'open', { id: EV, secret: 'zz', anchor: ANCHOR })).reason === 'bad', '金鑰格式不對不收')
    ok((await svc(KP, 'open', { id: EV, secret: SECRET, anchor: ANCHOR })).reason === 'none', '別的站的金鑰不能開這一場')
    await db.query(`update public.wb_events set t0 = now() - interval '1 second' where id = $1`, [EV])
    r = await call(A.u, A.d, 'wb_join'); ok(r.reason === 'wait', '服務還沒準備好：稍後再試', r)
    s = await svc(KB, 'open', { id: EV, secret: SECRET, anchor: ANCHOR, hz: 8 }); ok(s.ok, '服務登記金鑰鏈', s)
    ok((await svc(KB, 'open', { id: EV, secret: SECRET, anchor: ANCHOR })).ok, '還沒有人進場：同一場可以重新登記（服務重啟接手）')
    W.dupOpen = () => svc(KB, 'open', { id: EV, secret: SECRET, anchor: ANCHOR })
    await db.query(`update public.game_config set v = v || '{"cv":{"beta":999999}}'::jsonb where k = 'wb'`)
    r = await call(A.u, A.d, 'wb_join'); ok(r.reason === 'cv', '舊版頁面（低於 wb.cv）不能進場', r)
    await db.query(`update public.game_config set v = v - 'cv' where k = 'wb'`)
    r = await call(A.u, A.d, 'wb_join')
    ok((await W.dupOpen()).reason === 'state', '有人進場之後不能重新開場（金鑰鏈不會被換掉）')
    ok(r.ok && r.slot === 0 && r.anchor === ANCHOR && r.hz === 8 && r.gather === 10, 'A 進場：位置 0', { slot: r.slot, hz: r.hz })
    ok(r.key === playerKey(SECRET, 0, A.u) && r.tin === topicOf(SECRET, 'in') && r.tout === topicOf(SECRET, 'out'), '資料庫算的金鑰與頻道＝服務算的（同一條式子）')
    const r2 = await call(B.u, B.d, 'wb_join'); ok(r2.ok && r2.slot === 1 && r2.key !== r.key, 'B 進場：位置 1、金鑰不同')
    const r3 = await call(A.u, A.d, 'wb_join'); ok(r3.ok && r3.slot === 0 && r3.key === r.key, 'A 重新進場：同一個位置')
    r = await call(N.u, N.d, 'wb_join'); ok(r.reason === 'need', '還沒通關哥布林之夜・普通不能參加', r)
    r = await call(P.u, P.d, 'wb_join'); ok(r.reason === 'off', '一般玩家（Beta 未開放）不能參加', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{cap}', '2') where k = 'wb'`)
    r = await call(C.u, C.d, 'wb_join'); ok(r.reason === 'full', '滿了', r)
    await db.query(`update public.game_config set v = jsonb_set(v, '{cap}', '50') where k = 'wb'`)
    r = await call(C.u, C.d, 'wb_join'); ok(r.ok && r.slot === 2, 'C 進場：位置 2')
    r = await call(A.u, A.d, 'wb_info'); ok(r.ev && r.ev.joined && r.ev.n === 3 && r.ev.state === 'open', '活動資訊：已進場、3 人', r.ev)
}
// ── 5. 名單、單一操作權
{
    let s = await svc(KB, 'roster', { id: EV, st: 1, hp: 1000, n: 3, t: -5 })
    ok(s.ok && s.rows.length === 3 && s.rows.every((x) => x.ok) && s.rows[0].uid === A.u && s.rows[0].cls === 'knight', '名單：3 人都有效', s.rows[0])
    await db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
    const c1 = dev(), c2 = dev()
    let r = await call(C.u, c1, 'seat_claim', { p_take: true }); ok(r.ok, 'C 在裝置 1 取得操作權')
    r = await call(C.u, c1, 'wb_join'); ok(r.ok && r.slot === 2, 'C 在裝置 1 重新進場')
    r = await call(C.u, c2, 'seat_claim', { p_take: true }); ok(r.ok && r.took, 'C 在裝置 2 登入（取代裝置 1）')
    s = await svc(KB, 'roster', { id: EV, st: 3, hp: 900, n: 3, t: 5 })
    ok(s.rows[2].ok === false && s.rows[0].ok, '被取代的位置失效（服務不再收它的輸入）', s.rows[2])
    r = await call(C.u, c1, 'wb_join'); ok(r._err === 400 && r.message === 'moved', '舊裝置不能再進場', r)
    r = await call(C.u, c2, 'wb_join'); ok(r.ok && r.slot === 2, '新裝置進場：接回同一個位置')
    s = await svc(KB, 'roster', { id: EV, st: 3, hp: 800, n: 3, t: 9 }); ok(s.rows[2].ok, '新裝置的位置有效')
    ok((await q1(`select state from public.wb_events where id = $1`, [EV])).state === 'run', '開戰後場次狀態＝進行中')
    await db.query(`update public.game_config set v = '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'seat'`)
}
// ── 6. 結算只收一次；Beta 站只記錄、不寫存檔
{
    const result = { res: 'win', t: 640, n: 3, brk: [1, 2], titles: { dmg: 0, mech: 1, res: 1, last: 0 }, flags: [],
        rows: [{ slot: 0, uid: 'x', tier: 3, sc: 4.2, dmg: 9000 }, { slot: 1, uid: 'x', tier: 2, sc: 3 }, { slot: 2, tier: 0, sc: 0.1 }, { slot: 9, tier: 3, sc: 9 }] }
    ok((await svc(KP, 'end', { id: EV, result })).reason === 'none', '別的站的金鑰不能結算')
    const s = await svc(KB, 'end', { id: EV, result }); ok(s.ok && s.n === 2 && (s.heart === 0 || s.heart === 1), '結算：2 人有獎勵（沒貢獻的、不在名單上的位置不發）、血月之心落在其中一人', s)
    const s2 = await svc(KB, 'end', { id: EV, result: { ...result, rows: [{ slot: 2, tier: 3 }] } }); ok(s2.ok && s2.dup && s2.heart === s.heart, '重送結算：不重擲、不改結果', s2)
    const rw = (await db.query(`select w.tier, w.titles, w.gear, w.bag, w.heart, j.slot from public.wb_rewards w join public.wb_joins j on j.ev = w.ev and j.user_id = w.user_id where w.ev = $1 order by j.slot`, [EV])).rows
    ok(rw.length === 2 && rw[0].tier === 3 && rw[1].tier === 2, '獎勵只有 2 筆', rw.map((x) => [x.slot, x.tier, x.gear.length, x.bag]))
    ok(JSON.stringify(rw[0].titles.sort()) === '["dmg","last"]' && JSON.stringify(rw[1].titles.sort()) === '["mech","res"]', '稱號記在對的人身上', rw.map((x) => x.titles))
    ok(rw.every((x) => x.bag.some((b) => b[0] === 'stone' && b[1] >= 6 && b[1] <= 10)) && rw.filter((x) => x.bag.some((b) => b[0] === 'purse2')).length === 1, '兩個部位寶箱的強化石（各 3～5）；錢袋只有最高貢獻（Beta 開了血月古龍狩獵寶箱，見 test-wbc）', rw.map((x) => x.bag))
    ok(rw.filter((x) => x.heart).length === 1, '血月之心只有一件')
    { const b = (await db.query(`select env, kind, data from public.world_bc where ukey = $1`, ['wb:' + EV])).rows; ok(b.length === 1 && b[0].env === 'beta' && b[0].kind === 'wb' && b[0].data.c === 2 && b[0].data.t === 640 && typeof b[0].data.n === 'string' && s.bc > 0 && s2.bc == null, '擊殺的全服廣播：一則、只在這一站、帶人數／時間／血月之心得主', b[0]) }
    ok((await q1(`select secret from public.wb_events where id = $1`, [EV])).secret === null, '結束後清掉場次密鑰')
    const b0 = await sv(A.u)
    let r = await call(A.u, A.d, 'wb_claim', { p_ev: EV, p_rev: b0.rev }); ok(r.ok && r.test === true && r.tier === 3 && r.res === 'win' && r.data == null, 'A 領獎（Beta：只顯示）', { gear: r.gear, bag: r.bag, heart: r.heart })
    const b1 = await sv(A.u); ok(b1.rev === b0.rev && JSON.stringify(b1.data) === JSON.stringify(b0.data), 'Beta 站不寫存檔')
    r = await call(A.u, A.d, 'wb_claim', { p_ev: EV, p_rev: b0.rev }); ok(r.ok && r.dup, '重複領：回傳同一份結果')
    r = await call(C.u, C.d, 'wb_claim', { p_ev: EV, p_rev: 1 }); ok(r.reason === 'none', '沒有獎勵的人領不到', r)
    r = await call(A.u, A.d, 'wb_info'); ok(r.ev === null && r.claim.length === 0, '領完後沒有待領')
    r = await call(B.u, B.d, 'wb_info'); ok(r.claim.length === 1 && r.claim[0] === EV, 'B 還有一場待領', r.claim)
    r = await call(A.u, A.d, 'wb_join'); ok(r.reason === 'none', '結束後不能進場', r)
}
// ── 7. 正式站：每週場自動建立、獎勵寫進存檔一次
{
    await db.query(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{rw,pq}', '[0,0,100,0,0,0]') where k = 'wb'`)
    // 把每週時間設成「現在＋5 分鐘」那一刻（台灣時間的星期與時分）
    const t = await q1(`select extract(dow from x)::int d, extract(hour from x)::int h, extract(minute from x)::int m from (select (now() + interval '5 minutes') at time zone 'Asia/Taipei' x) y`)
    await db.query(`update public.game_config set v = v || jsonb_build_object('dow', $1::int, 'hh', $2::int, 'mm', $3::int) where k = 'wb'`, [t.d, t.h, t.m])
    let s = await svc(KP, 'sched'); ok(s.ok && s.ev && s.ev.kind === 'weekly' && s.ev.left > 180 && s.ev.left <= 300, '開場前 10 分鐘內自動建立每週場', s.ev)
    const s1 = await svc(KP, 'sched'); ok(s1.ev.id === s.ev.id, '重複詢問不會多建')
    ok(s1.sim && s1.sim.limit === 900 && s1.sim.late === 600, '正式站（內測服）的每週場還是第一版的時段：Beta 的 sim2 不影響它', s1.sim)
    { const o1 = await svc(KP, 'open', { id: s.ev.id, secret: 'ab'.repeat(24), anchor: 'cd'.repeat(16), hz: 8 }); const s2 = await svc(KP, 'sched'); ok(o1.ok && s2.ev && s2.ev.id === s.ev.id, '服務在裂隙打開前重啟：還沒有人進場的場次可以重新接手', s2.ev) }
    { const t = await call(A.u, A.d, 'wb_test', { p_in: 20, p_gather: 10 }, BETA); ok(t.reason === 'soon' || t.reason === 'busy', '正式場次快開始時不能排演練場（不影響正式排程）', t) }
    const E2 = s.ev.id, sec2 = crypto.randomBytes(24).toString('hex')
    await svc(KP, 'open', { id: E2, secret: sec2, anchor: ANCHOR, hz: 8 })
    await db.query(`update public.wb_events set t0 = now() - interval '1 second' where id = $1`, [E2])
    let r = await call(P.u, P.d, 'wb_join', {}, PROD); ok(r.ok && r.slot === 0 && r.key === playerKey(sec2, 0, P.u), '一般玩家在正式站進場')
    r = await call(A.u, A.d, 'wb_join', {}, PROD); ok(r.ok && r.slot === 1, '測試玩家也可以')
    const addPot = (u, k, n) => db.query(`update public.saves set data = jsonb_set(data, '{bag}', coalesce(data -> 'bag', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('k', $2::text, 'n', $3::int))) where user_id = $1`, [u, k, n])
    await addPot(P.u, 'pot_r', 5); await addPot(A.u, 'pot_o', 4)
    const rp0 = (await sv(P.u)).rev, ra0 = (await sv(A.u)).rev
    s = await svc(KP, 'end', { id: E2, result: { res: 'win', t: 600, n: 3, brk: [], titles: { dmg: 0 }, rows: [{ slot: 0, tier: 1, sc: 2, pots: { pot_r: 9, pot_w: 3, hack: 5 } }, { slot: 1, tier: 3, sc: 5 }, { slot: 1, tier: 0, sc: 0, pots: { pot_o: 2 } }] } }); ok(s.ok && s.n === 2, '正式站結算', s)
    {
        const cnt = (d, k) => (d.bag || []).filter((x) => x && x.k === k).reduce((n, x) => n + (x.n || 1), 0), bp = await sv(P.u), ba = await sv(A.u)
        const jp = await q1(`select pots from public.wb_joins where ev = $1 and user_id = $2`, [E2, P.u]), ja = await q1(`select pots from public.wb_joins where ev = $1 and user_id = $2`, [E2, A.u])
        ok(cnt(bp.data, 'pot_r') === 0 && bp.rev === rp0 + 1 && jp.pots.pot_r === 5 && !jp.pots.pot_w && !jp.pots.hack, '藥水在結算時就從存檔扣（最多扣到背包裡有的、沒有的與不存在的道具不扣），不必等領獎', [cnt(bp.data, 'pot_r'), jp.pots])
        ok(cnt(ba.data, 'pot_o') === 2 && ba.rev === ra0 + 1 && ja.pots.pot_o === 2, '沒有獎勵的那一列也照扣', [cnt(ba.data, 'pot_o'), ja.pots])
    }
    const b0 = await sv(P.u)
    r = await call(P.u, P.d, 'wb_claim', { p_ev: E2, p_rev: b0.rev + 5 }, PROD); ok(r.reason === 'stale', '存檔版本不對：先同步', r)
    r = await call(P.u, P.d, 'wb_claim', { p_ev: E2, p_rev: b0.rev, p_pots: { pot_r: 9 } }, PROD)
    ok(r.ok && r.pots && r.pots.pot_r === 5, '領獎只顯示結算時扣了多少（舊用戶端帶的藥水參數不再扣）', r.pots)
    ok(r.ok && r.test === false && r.gear.length === 1 && r.rev === b0.rev + 1 && r.data, '領獎：寫進存檔', { gear: r.gear, bag: r.bag })
    const b1 = await sv(P.u), inBag = b1.data.bag.filter((x) => x && x.k === r.gear[0]).length
    ok(inBag === 1, '裝備進了背包（一件）', inBag)
    r = await call(P.u, P.d, 'wb_claim', { p_ev: E2, p_rev: b1.rev }, PROD); const b2 = await sv(P.u)
    ok(r.ok && r.dup && b2.rev === b1.rev, '重複領不會再給一次')
    ok(Number((await q1(`select count(*) n from public.audit_log where action in ('wb_end', 'wb_claim', 'wb_test')`)).n) >= 5, '有稽核紀錄')
    r = await call(P.u, P.d, 'wb_claim', { p_ev: EV, p_rev: b2.rev }, PROD); ok(r.reason === 'none', '不能在正式站領 Beta 場次的獎勵', r)
}
// ── 8. 服務中斷：場次作廢（不會卡住下一場）
{
    await db.query(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') || jsonb_build_object('dow', ((v ->> 'dow')::int + 3) % 7) where k = 'wb'`) // 每週時間移到三天後（不然 Beta 站也會自動建立每週場）
    const a = await call(A.u, A.d, 'wb_test', { p_in: 20 }); ok(a.ok, '再排一場')
    await svc(KB, 'sched'); await svc(KB, 'open', { id: a.id, secret: SECRET, anchor: ANCHOR })
    await db.query(`update public.wb_events set t0 = now() - interval '10 minutes', st_at = now() - interval '6 minutes' where id = $1`, [a.id])
    const s = await svc(KB, 'sched'); ok(s.ok && s.ev === null && (await q1(`select state from public.wb_events where id = $1`, [a.id])).state === 'void', '服務 5 分鐘沒回報：場次作廢')
    ok((await svc(KB, 'end', { id: a.id, result: { res: 'win', rows: [] } })).reason === 'state', '作廢的場次不能結算')
}
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過')
process.exit(fail ? 1 : 0)
