// 尖峰混合負載（T-W03／T-W04，2026-12-21）：在「隔離的」PostgreSQL 上模擬 N 位玩家在同一段時間裡
//   世界 BOSS 結算 → 存檔 → 領獎（狩獵寶箱進背包）→ 開箱 → 領信件 → 持續存檔＋城鎮背景查詢＋restart_state（帶回流量等級）。
//   --mode off：沒有流量管理（目前線上的用戶端）；--mode flow：每個模擬玩家都用真正的 src/flow.js 決定請求的時機。
//   不連任何線上資料庫；只接受 --db 指到本機的測試資料庫（wb-db-load.sh up 建的容器；先 --setup 200 建 200 個角色）。
//   node peak-load.mjs --db … --sql /w/sql/ --peak 100 --mode flow --secs 120 [--pool 15] [--every 10]
// 資產核對：每人寶箱恰好開一次（開箱紀錄 1 筆、背包沒有剩下的寶箱）、信件恰好領一次、存檔版本號增加量＝成功的寫入次數。
import fs from 'node:fs'
import crypto from 'node:crypto'
import pg from 'pg'
const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf('--' + k); return i < 0 ? d : A[i + 1] }
const DBURL = arg('db'); if (!DBURL || !/127\.0\.0\.1|localhost/.test(DBURL)) { console.error('只能連本機的測試資料庫'); process.exit(2) }
const POOL = +arg('pool', 15), TMO = +arg('timeout', 8000), CLIENT = 'prod.299.0'
const N = +arg('peak', 50), MODE = arg('mode', 'off'), SECS = +arg('secs', 120), EVERY = +arg('every', 10)
const pool = new pg.Pool({ connectionString: DBURL, max: POOL }), admin = new pg.Pool({ connectionString: DBURL, max: 2 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), q = (s, a) => admin.query(s, a)
new Function(fs.readFileSync(new URL('./flow.js', import.meta.url), 'utf8'))() // src/flow.js（和遊戲用戶端同一份）
const FLOW = globalThis.OL_FLOW
async function rpc(u, fn, args = {}, hdr = {}) {
    const keys = Object.keys(args), call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
    const t0 = performance.now(), c = await pool.connect(), tw = performance.now() - t0
    try {
        await c.query('begin')
        await c.query(`select set_config('statement_timeout', $4, true), set_config('request.jwt.sub', $1, true), set_config('request.headers', $2, true), set_config('request.jwt.claims', $3, true)`,
            [u ? u.id : '', JSON.stringify({ 'x-ol-client': CLIENT, 'x-ol-ctx': u ? u.ctx : '', ...hdr }), u ? JSON.stringify({ sub: u.id, session_id: u.sid, role: 'authenticated' }) : '', String(TMO)])
        await c.query(`set local role ${u ? 'authenticated' : 'anon'}`)
        const r = (await c.query(`select to_jsonb(${call}) as r`, keys.map((k) => args[k]))).rows[0].r
        await c.query('commit')
        return { ok: true, r, ms: performance.now() - t0, wait: tw }
    } catch (e) {
        await c.query('rollback').catch(() => { })
        const x = new Error(e.message); x.status = e.code === '57014' ? 503 : 500; x.code = e.code; x.ms = performance.now() - t0; throw x
    } finally { c.release() }
}
const mkSave = (i, bag) => ({ ep: 1, gold: 50000 + i, dia: 0, cls: 'knight', bag, eq: {}, box: [], wh: [], uid: i * 100 + 99, gift: {}, meta: { k: 1 }, name: '壓測' + i, job: { knight: { lv: 30, xp: 0 } }, pad: 'x'.repeat(1200) })
const bag0 = (i) => { const b = Array(48).fill(null); b[0] = { k: 'pot_r', n: 300 }; b[1] = { k: 'stone', n: 200 }; for (let j = 2; j < 14; j++) b[j] = { k: 'w_sword' + (j % 5), q: j % 5, e: j % 10, u: i * 100 + j }; return b }

const { us, key } = JSON.parse(fs.readFileSync(new URL('./wb-db-load.users.json', import.meta.url), 'utf8'))
if (us.length < N) { console.error(`測試角色只有 ${us.length} 個，先 --setup ${N}`); process.exit(2) }
const P = us.slice(0, N)
// ── 準備：寶箱開放、存檔重置成固定內容、每人一封信、一場世界 BOSS 場次
await q(`update public.game_config set v = jsonb_set(v, '{chest,on,prod}', '"all"') where k = 'wb' and v ? 'chest'`)
await q(`update public.game_config set v = (v || jsonb_build_object('lv', 0, 'a1', $1::int, 'a2', $2::int)) - 'until' where k = 'flow'`, [+arg('a1', 8), +arg('a2', 13)]) // 自動判斷的門檻（連線池 15：一半以上在跑＝繁忙、幾乎全滿＝過載）
for (let i = 0; i < N; i++) await q(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [P[i].id, mkSave(i, bag0(i))])
await q(`delete from public.mails where user_id = any($1)`, [P.map((u) => u.id)])
const mid = new Map()
for (const u of P) mid.set(u.id, (await q(`insert into public.mails (user_id, to_name, sender, title, body, items) values ($1, '壓測', '奧蘭德營運團隊', '壓測信件', '壓測', '[{"k":"stone","n":3}]') returning id`, [u.id])).rows[0].id)
await q(`update public.wb_events set state = 'done' where state <> 'done'`)
const ev = (await q(`insert into public.wb_events (env, kind, t0, state, cfg) values ('prod', 'weekly', now() - interval '20 minutes', 'run', (select coalesce(v -> 'sim', '{}'::jsonb) from public.game_config where k = 'wb')) returning id`)).rows[0].id
for (let i = 0; i < N; i++) await q(`insert into public.wb_joins (ev, user_id, slot, name, cls) values ($1, $2, $3, $4, 'knight')`, [ev, P[i].id, i, '壓測' + i])
const result = { res: 'win', t: 880, n: N, brk: [1, 2], titles: { dmg: 0, mech: 1, res: 2, last: 0 }, flags: [], rows: P.map((u, i) => ({ slot: i, tier: 1 + (i % 3), sc: 3 + i * 0.01, dmg: 100000, pots: { pot_r: 10 } })) }
const tRun = (await q(`select now() t`)).rows[0].t // 這一場開始的時間：開箱紀錄只算這一場的（同一批測試角色會跑很多場）
const rev0 = new Map((await q(`select user_id, rev from public.saves where user_id = any($1)`, [P.map((u) => u.id)])).rows.map((r) => [r.user_id, r.rev]))

// ── 量測：每個請求的延遲；資料庫每秒的 active 連線數與流量等級
const lat = {}, add = (fn, k, x) => { (lat[fn] ||= { k, xs: [] }).xs.push(x) }
const samp = []; let sampOn = true
;(async () => { while (sampOn) { try { const r = (await q(`select (select count(*) from pg_stat_activity where state = 'active' and backend_type = 'client backend') a, public._flow_now() lv`)).rows[0]; samp.push([+r.a, +r.lv]) } catch (_) { } await sleep(1000) } })()
const tEnd = performance.now() + SECS * 1000
const st0 = performance.now(); try { await rpc(null, 'wb_svc', { p_what: 'end', p_arg: { id: ev, result } }, { 'x-ol-wb-key': key }) } catch (e) { console.log('結算失敗', e.message) }
const tSettle = performance.now() - st0
const gap = Math.round(Math.min(400, 25000 / N)) // 伺服器排隊錯峰（線上已有：cq）
const okSaves = new Map(P.map((u) => [u.id, 0])), opened = new Map(), mailed = new Map(), dropped = { n: 0 }
async function player(u, i) {
    const F = MODE === 'flow' ? FLOW.make() : null
    const call = async (fn, a, h) => {
        const k = FLOW.cls(fn), t0 = performance.now()
        try { const x = F ? await F.run(fn, () => rpc(u, fn, a, h)) : await rpc(u, fn, a, h); add(fn, k, { ok: true, ms: x.ms, wait: x.wait, all: performance.now() - t0 }); return x.r }
        catch (e) { if (e.flow) { dropped.n++; return null } add(fn, k, { ok: false, err: e.status === 503 ? 'timeout' : e.code || e.message, ms: e.ms || 0, all: performance.now() - t0 }); throw e }
    }
    let rev = rev0.get(u.id), bag = bag0(i)
    const save = async () => { try { const r = await call('save_put', { p_data: mkSave(i, bag), p_rev: rev }); if (r && r.ok) { rev = r.rev; okSaves.set(u.id, okSaves.get(u.id) + 1) } else if (r && typeof r.rev === 'number') { rev = r.rev; if (r.data) bag = r.data.bag } return r } catch (_) { return null } }
    const take = (r) => { if (r && r.data && typeof r.rev === 'number') { rev = r.rev; bag = r.data.bag } }
    await sleep(i * gap + Math.random() * gap)
    await save()
    let r = null
    for (let k = 0; k < 4; k++) { try { r = await call('wb_claim', { p_ev: ev, p_rev: rev }); if (r && r.reason === 'stale') { rev = r.rev; continue } break } catch (_) { await sleep(F ? F.backoff(k) : 500) } }
    take(r)
    // 回村莊：背景查詢（錯峰時間之後）
    const poll = () => Promise.all([['raid_state', { p_list: false }], ['wb_info', {}], ['friend_list', {}], ['mail_count', {}], ['stall_list', {}], ['hunt_state', {}]].map(([fn, a]) => call(fn, a).catch(() => null)))
    if (F) { F.calm(12000); poll() } else sleep(12000 + Math.random() * 8000).then(poll) // 沒有流量管理：照線上的舊錯峰（calm 12 秒＋隨機 8 秒）
    // 開箱（同一個 rid 重送）
    await sleep(3000 + Math.random() * 6000)
    const rid = 'lt' + crypto.randomBytes(9).toString('hex')
    for (let k = 0; k < 5; k++) { try { const x = await call('wb_chest_open', { p_rev: rev, p_rid: rid }); if (x && x.ok) { take(x); opened.set(u.id, (opened.get(u.id) || 0) + 1); break } if (x && x.reason === 'stale') { rev = x.rev; await save(); continue } break } catch (_) { await sleep(F ? F.backoff(k) : 800) } }
    // 領信件
    for (let k = 0; k < 4; k++) { try { const x = await call('mail_claim', { p_ids: [mid.get(u.id)], p_rev: rev }); if (x && x.ok) { take(x); mailed.set(u.id, 1); break } if (x && typeof x.rev === 'number') { rev = x.rev; await save(); continue } break } catch (_) { await sleep(F ? F.backoff(k) : 800) } }
    // 持續：定期存檔、30 秒一輪背景查詢、45 秒一次 restart_state（帶回流量等級）
    let nPoll = performance.now() + 30000 * Math.random(), nRs = performance.now() + 45000 * Math.random()
    while (performance.now() < tEnd) {
        await save()
        if (performance.now() >= nPoll) { poll(); nPoll += 30000 }
        if (performance.now() >= nRs) { try { const x = await call('restart_state', { p_ch: 'prod' }); if (F && x && typeof x.flow === 'number') F.server(x.flow) } catch (_) { } nRs += 45000 }
        await sleep(EVERY * 1000 * (0.5 + Math.random()) * (F ? F.saveGap() / 2500 : 1))
    }
}
const tA = performance.now(); await Promise.all(P.map(player)); const dur = (performance.now() - tA) / 1000; sampOn = false
const pct = (a, p) => a.length ? Math.round(a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : 0
const out = { N, mode: MODE, pool: POOL, secs: SECS, settle_ms: Math.round(tSettle), rps: 0, fn: {}, cls: {} }
for (const [fn, o] of Object.entries(lat)) {
    const ms = o.xs.map((x) => x.ms), bad = o.xs.filter((x) => !x.ok)
    out.fn[fn] = { k: o.k, n: o.xs.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), p99: pct(ms, 0.99), max: pct(ms, 1), e2eP95: pct(o.xs.map((x) => x.all), 0.95), err: bad.length, why: [...new Set(bad.map((x) => x.err))].slice(0, 3) }
}
for (const k of ['asset', 'play', 'bg']) { const xs = Object.values(lat).filter((o) => o.k === k).flatMap((o) => o.xs); out.cls[k] = { n: xs.length, p50: pct(xs.map((x) => x.ms), 0.5), p95: pct(xs.map((x) => x.ms), 0.95), p99: pct(xs.map((x) => x.ms), 0.99), err: xs.filter((x) => !x.ok).length, timeouts: xs.filter((x) => x.err === 'timeout').length } }
const all = Object.values(lat).flatMap((o) => o.xs); out.rps = +(all.length / dur).toFixed(1); out.bgDeferred = dropped.n
out.db = { activeP50: pct(samp.map((s) => s[0]), 0.5), activeP95: pct(samp.map((s) => s[0]), 0.95), activeMax: pct(samp.map((s) => s[0]), 1), lv1s: samp.filter((s) => s[1] === 1).length, lv2s: samp.filter((s) => s[1] === 2).length, samples: samp.length }
const ids = P.map((u) => u.id)
const logs = new Map((await q(`select user_id, count(*) n from public.wb_chest_log where user_id = any($1) and env = 'prod' and at >= $2 group by 1`, [ids, tRun])).rows.map((r) => [r.user_id, +r.n]))
const left = new Map((await q(`select s.user_id, coalesce(sum((b ->> 'n')::int) filter (where b ->> 'k' = 'wbchest'), 0) n from public.saves s left join lateral jsonb_array_elements(s.data -> 'bag') b on jsonb_typeof(b) = 'object' where s.user_id = any($1) group by 1`, [ids])).rows.map((r) => [r.user_id, +r.n]))
const ml = new Map((await q(`select user_id, count(*) filter (where claimed_at is not null and id = any($2)) n from public.mails where user_id = any($1) group by 1`, [ids, [...mid.values()]])).rows.map((r) => [r.user_id, +r.n]))
const nowRev = new Map((await q(`select user_id, rev from public.saves where user_id = any($1)`, [ids])).rows.map((r) => [r.user_id, r.rev]))
const chestRw = (await q(`select count(*) filter (where chest > 0) c, count(*) filter (where claimed_at is not null and chest > 0) cc from public.wb_rewards where ev = $1`, [ev])).rows[0]
out.assets = { chestsGranted: +chestRw.c, chestsClaimed: +chestRw.cc, openedOnce: P.filter((u) => logs.get(u.id) === 1).length, openedTwice: P.filter((u) => (logs.get(u.id) || 0) > 1).length, chestLeft: P.filter((u) => left.get(u.id) > 0).length,
    mailOnce: P.filter((u) => ml.get(u.id) === 1).length, clientOpened: opened.size, clientMailed: mailed.size }
console.log(JSON.stringify(out))
await pool.end(); await admin.end(); process.exit(0)
