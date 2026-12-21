// 世界 BOSS 結算後的資料庫壓力測試（T-W02）：在「隔離的」PostgreSQL 上重現一場活動結束後 N 個人同時結算、領獎、存檔、回村莊。
//   不連任何線上資料庫；只接受 --db 指到測試用的 PostgreSQL（建議用 wb-db-load.sh 在 VPS 起一個限制 CPU／記憶體的容器）。
//   node wb-db-load.mjs --db postgres://postgres:x@127.0.0.1:15432/postgres --setup 100          建資料庫結構與 100 個測試角色
//   node wb-db-load.mjs --db … --run 20 --mode old|new [--pool 15] [--timeout 8000]          跑一場：20 人、舊版（同時）或新版（伺服器排隊）
// 每個玩家的請求順序照用戶端：先存檔（結算改過版本 → 衝突，拿回伺服器的存檔）→ 領獎 → 回村莊的背景查詢（團本、世界 BOSS、戰友、信件、擺攤、自動狩獵、覺醒、變身）。
// 連線池預設 15（模擬 PostgREST 在 Nano 規格的連線數）；每個請求在交易裡設定 statement_timeout（預設 8 秒，和線上 authenticated 角色一樣）。
import fs from 'node:fs'
import crypto from 'node:crypto'
import pg from 'pg'

const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf('--' + k); return i < 0 ? d : A[i + 1] }
const DBURL = arg('db'); if (!DBURL || !/127\.0\.0\.1|localhost/.test(DBURL)) { console.error('只能連本機的測試資料庫（--db postgres://…@127.0.0.1:…）'); process.exit(2) }
const SQLDIR = arg('sql', new URL('../../supabase/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const POOL = +arg('pool', 15), TMO = +arg('timeout', 8000), CLIENT = 'prod.296.0'
const pool = new pg.Pool({ connectionString: DBURL, max: POOL })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = (s, a) => pool.query(s, a)

// 以某個玩家的身分呼叫資料庫函式（和 PostgREST 一樣：交易、角色 authenticated、JWT 與標頭放在設定裡）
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
        return { ok: false, err: e.code === '57014' ? 'timeout' : e.message === 'moved' ? 'moved' : (e.code || e.message), ms: performance.now() - t0, wait: tw }
    } finally { c.release() }
}

const mkSave = (i) => {
    const bag = Array(48).fill(null)
    bag[0] = { k: 'pot_r', n: 300 }; bag[1] = { k: 'pot_o', n: 120 }; bag[2] = { k: 'pot_w', n: 40 }; bag[3] = { k: 'stone', n: 200 }
    for (let j = 4; j < 30; j++) bag[j] = { k: 'w_sword' + (j % 5), q: j % 5, e: j % 10, u: i * 100 + j }
    return { ep: 1, gold: 50000 + i, dia: 0, cls: 'knight', bag, eq: {}, box: [], wh: [], uid: i * 100 + 99, gift: {}, meta: { k: 1 }, name: '壓測' + i, job: { knight: { lv: 30, xp: 0 } }, pad: 'x'.repeat(1200) }
}

if (A.includes('--setup')) {
    const N = +arg('setup', 100), rd = (f) => fs.readFileSync(SQLDIR + f, 'utf8')
    console.log('建立資料庫結構…')
    await q(`do $$ begin create role anon nologin; create role authenticated nologin; create role service_role nologin; exception when duplicate_object then null; end $$;
        create schema if not exists auth;
        create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
        create table if not exists auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now());
        create or replace function auth.uid() returns uuid language sql stable as $f$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $f$;
        grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;`)
    for (const f of ['schema.sql', 'loot.sql']) { const t = Date.now(); await q(rd(f)); console.log(f, Date.now() - t, 'ms') }
    await q(`insert into public.game_config (k, v) values ('wb', '{}'::jsonb) on conflict (k) do nothing`)
    await q(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"},"cv":{"prod":296,"beta":296}}'::jsonb where k = 'wb'`)
    const us = []
    for (let i = 0; i < N; i++) {
        const id = (await q(`insert into auth.users (email) values ($1) returning id`, [`lt${i}@example.test`])).rows[0].id
        const u = { id, sid: crypto.randomUUID(), ctx: 'lt.' + i + '.1' }
        let r = await rpc(u, 'account_bootstrap'); if (!r.ok) throw new Error('bootstrap ' + r.err)
        await q(`update public.profiles set name = $2 where id = $1`, [id, '壓測' + i])
        r = await rpc(u, 'save_put', { p_data: mkSave(i), p_rev: 0 }); if (!r.ok || !r.r.ok) throw new Error('save ' + JSON.stringify(r))
        await q(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 0) on conflict do nothing`, [id])
        us.push(u)
    }
    const key = 'olw_' + crypto.randomBytes(32).toString('base64url')
    await q(`insert into public.wb_keys (label, hash, env) values ('loadtest', sha256(convert_to($1, 'UTF8')), 'prod')`, [key])
    fs.writeFileSync(new URL('./wb-db-load.users.json', import.meta.url), JSON.stringify({ us, key }))
    console.log('完成：', N, '個測試角色')
    await pool.end(); process.exit(0)
}

// ── 持續負載（2026-12-21，T-J11）：N 人同時在線 D 秒，每人每 S 秒存檔一次（±50% 隨機），每 30 秒做一輪城鎮背景查詢。
//   node wb-db-load.mjs --db … --steady 50 --secs 180 --every 10
if (A.includes('--steady')) {
    const N = +arg('steady', 20), SECS = +arg('secs', 180), EVERY = +arg('every', 10)
    const { us } = JSON.parse(fs.readFileSync(new URL('./wb-db-load.users.json', import.meta.url), 'utf8'))
    const P = us.slice(0, N), lat = {}, add = (fn, r) => { (lat[fn] ||= []).push(r) }
    const revs = new Map((await q(`select user_id, rev from public.saves where user_id = any($1)`, [P.map((u) => u.id)])).rows.map((r) => [r.user_id, r.rev]))
    const rev0 = new Map(revs), okSaves = new Map(P.map((u) => [u.id, 0]))
    const POLL = [['mail_count', {}], ['hunt_state', {}], ['raid_state', { p_list: false }], ['wb_info', {}]]
    const tEnd = performance.now() + SECS * 1000
    async function player(u, i) {
        await sleep(Math.random() * EVERY * 1000)
        let nextPoll = performance.now() + Math.random() * 30000
        while (performance.now() < tEnd) {
            const r = await rpc(u, 'save_put', { p_data: mkSave(i), p_rev: revs.get(u.id) }); add('save_put', r)
            if (r.ok && r.r && r.r.ok) { revs.set(u.id, r.r.rev); okSaves.set(u.id, okSaves.get(u.id) + 1) } else if (r.ok && r.r && typeof r.r.rev === 'number') revs.set(u.id, r.r.rev)
            if (performance.now() >= nextPoll) { await Promise.all(POLL.map(([fn, a]) => rpc(u, fn, a).then((x) => add(fn, x)))); nextPoll += 30000 }
            await sleep(EVERY * 1000 * (0.5 + Math.random()))
        }
    }
    const tA = performance.now(); await Promise.all(P.map(player)); const dur = (performance.now() - tA) / 1000
    const pct = (a, p) => a.length ? Math.round(a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : 0
    const out = { steady: N, secs: SECS, every: EVERY, pool: POOL, rps: 0, fn: {} }
    for (const [fn, xs] of Object.entries(lat)) {
        const ms = xs.map((x) => x.ms), bad = xs.filter((x) => !x.ok || (x.r && x.r.ok === false))
        out.fn[fn] = { n: xs.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), p99: pct(ms, 0.99), max: pct(ms, 1), waitP95: pct(xs.map((x) => x.wait), 0.95), err: bad.length, why: [...new Set(bad.map((x) => x.err || x.r.reason))].slice(0, 3) }
    }
    const all = Object.values(lat).flat()
    out.rps = +(all.length / dur).toFixed(1)
    out.total = { n: all.length, timeouts: all.filter((x) => x.err === 'timeout').length, over1s: all.filter((x) => x.ms > 1000).length, over3s: all.filter((x) => x.ms > 3000).length }
    // 資產核對：資料庫的存檔版本號增加量＝成功存檔次數（沒有遺失或重複寫入）
    const now = new Map((await q(`select user_id, rev from public.saves where user_id = any($1)`, [P.map((u) => u.id)])).rows.map((r) => [r.user_id, r.rev]))
    out.assets = { revMismatch: P.filter((u) => now.get(u.id) - rev0.get(u.id) !== okSaves.get(u.id)).length }
    console.log(JSON.stringify(out))
    await pool.end(); process.exit(0)
}

// ── 跑一場：建場次 → N 人進場 → 服務結算 → N 個用戶端的結算後流程
const N = +arg('run', 20), MODE = arg('mode', 'old')
const { us, key } = JSON.parse(fs.readFileSync(new URL('./wb-db-load.users.json', import.meta.url), 'utf8'))
const P = us.slice(0, N)
await q(`update public.wb_events set state = 'done' where state <> 'done'`); await q(`delete from public.wb_events where env = 'prod' and t0 > now() - interval '1 hour'`)
const ev = (await q(`insert into public.wb_events (env, kind, t0, state, cfg) values ('prod', 'weekly', now() - interval '20 minutes', 'run', (select coalesce(v -> 'sim', '{}'::jsonb) from public.game_config where k = 'wb')) returning id`)).rows[0].id
for (let i = 0; i < N; i++) await q(`insert into public.wb_joins (ev, user_id, slot, name, cls) values ($1, $2, $3, $4, 'knight')`, [ev, P[i].id, i, '壓測' + i])
const revs = new Map((await q(`select user_id, rev from public.saves where user_id = any($1)`, [P.map((u) => u.id)])).rows.map((r) => [r.user_id, r.rev]))
const result = { res: 'win', t: 880, n: N, brk: [1, 2], titles: { dmg: 0, mech: 1, res: 2, last: 0 }, flags: [], rows: P.map((u, i) => ({ slot: i, tier: 1 + (i % 3), sc: 3, dmg: 100000, pots: { pot_r: 150 + i, pot_o: 20, pot_w: 2 } })) }

const lat = {}, add = (fn, r) => { (lat[fn] ||= []).push(r) }
const t0 = performance.now()
const st = await rpc(null, 'wb_svc', { p_what: 'end', p_arg: { id: ev, result } }, { 'x-ol-wb-key': key }); add('wb_svc end', st)
const tSettle = performance.now() - t0
if (!st.ok || !st.r.ok) console.log('結算失敗', JSON.stringify(st).slice(0, 300))
const gap = N <= 1 ? 0 : Math.round(Math.min(400, 25000 / N))
const TOWN = [['raid_state', { p_list: false }], ['wb_info', {}], ['friend_list', {}], ['mail_count', {}], ['stall_list', {}], ['hunt_state', {}], ['awk_state', {}], ['tf_state', {}]]
async function player(u, i) {
    const dly = MODE === 'new' ? (i > 0 ? i * gap + Math.random() * gap : 0) : Math.random() * 300 // 舊版：結算畫面出來後幾乎同時領（各台裝置只差幾百毫秒）
    await sleep(4000 * 0 + dly)
    let rev = revs.get(u.id)
    // 1. 領獎前先送出待上傳的進度（結算扣藥水已經改了版本 → 衝突，拿回伺服器的存檔）
    let r = await rpc(u, 'save_put', { p_data: mkSave(i), p_rev: rev }); add('save_put', r)
    if (r.ok && r.r && typeof r.r.rev === 'number') rev = r.r.rev
    // 2. 領獎
    r = await rpc(u, 'wb_claim', { p_ev: ev, p_rev: rev }); add('wb_claim', r)
    if (r.ok && r.r && r.r.reason === 'stale') { r = await rpc(u, 'wb_claim', { p_ev: ev, p_rev: r.r.rev }); add('wb_claim', r) }
    // 3. 看結算畫面幾秒後回村莊：背景查詢（新版在錯峰時間之後再隨機分散 0～8 秒）
    await sleep(MODE === 'new' ? Math.max(0, 12000 - (performance.now() - t0 - tSettle - dly)) + Math.random() * 8000 : 2000 + Math.random() * 3000)
    await Promise.all(TOWN.map(([fn, a]) => rpc(u, fn, a).then((x) => add(fn, x))))
}
const tA = performance.now()
await Promise.all(P.map(player))
const tAll = performance.now() - tA
const pct = (a, p) => a.length ? Math.round(a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : 0
const out = { N, mode: MODE, pool: POOL, settle_ms: Math.round(tSettle), flow_s: +(tAll / 1000).toFixed(1), fn: {} }
for (const [fn, xs] of Object.entries(lat)) {
    const ms = xs.map((x) => x.ms), bad = xs.filter((x) => !x.ok || (x.r && x.r.ok === false && !['dup', 'stale'].includes(x.r.reason) && !x.r.conflict))
    out.fn[fn] = { n: xs.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), max: pct(ms, 1), waitP95: pct(xs.map((x) => x.wait), 0.95), err: bad.length, why: [...new Set(bad.map((x) => x.err || x.r.reason))].slice(0, 3) }
}
const all = Object.values(lat).flat()
out.total = { n: all.length, timeouts: all.filter((x) => x.err === 'timeout').length, over3s: all.filter((x) => x.ms > 3000).length }
// 資產核對：每個人的獎勵只領一次、藥水不為負
const chk = (await q(`select count(*) filter (where claimed_at is not null) c, count(*) n from public.wb_rewards where ev = $1`, [ev])).rows[0]
const neg = (await q(`select count(*) n from public.saves s, jsonb_array_elements(s.data -> 'bag') b where s.user_id = any($1) and jsonb_typeof(b) = 'object' and (b ->> 'n')::numeric < 0`, [P.map((u) => u.id)])).rows[0].n
out.assets = { rewards: +chk.n, claimed: +chk.c, negBag: +neg }
console.log(JSON.stringify(out))
await pool.end()
