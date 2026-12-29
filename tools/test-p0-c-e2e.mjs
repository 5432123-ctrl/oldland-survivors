// 團本伺服器主持・端到端：資料庫（schema.sql，PGlite）＋本機 MQTT 中繼＋團本伺服器（獨立程序）＋真正的用戶端程式當隊員。
//   node tools/test-p0-c-e2e.mjs　　埠 54421（中繼）、54422（資料庫接口）
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { boot } from './pg-mock.mjs'
import { Bot } from './raidsrv/bot.mjs'
import { sampleSave } from './raidsrv/sample.mjs'
let pass = 0, fail = 0
const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 500))) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, ms = 30000) => { const t = Date.now(); for (;;) { const r = await f(); if (r) return r; if (Date.now() - t > ms) return null; await sleep(100) } }
const HERE = path.dirname(fileURLToPath(import.meta.url)), STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'raidsrv-')), MQ = 54421, PG = 54422, BASE = 'raidtest/v1/dev'
const kids = new Set(), run = (f, a, env) => { const p = spawn(process.execPath, [path.join(HERE, f), ...a.map(String)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { p.out += d; if (process.env.V) process.stdout.write(d) }); kids.add(p); p.on('exit', () => kids.delete(p)); return p }

// ── 資料庫與帳號
const { db, rpc, user } = await boot(), PROD = 'prod.377.0'
const W = {}; new Function('window', fs.readFileSync(path.join(HERE, '../src/net.js'), 'utf8'))(W) // 不設全域 window：PGlite 會以為在瀏覽器裡
const one = async (q, a) => (await db.query(q, a)).rows[0]
const call = async (u, fn, a = {}, cl = PROD, hdr) => { const r = await rpc(u, fn, a, cl, undefined, undefined, hdr); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const cfg = (path, v) => db.query(`update public.game_config set v = jsonb_set(v, $1::text[], $2::jsonb, true) where k = 'raid'`, [path, JSON.stringify(v)])
const ep0 = (await one(`select v from public.game_config where k = 'epoch'`))?.v ?? 1, ep = typeof ep0 === 'number' ? ep0 : 1
await cfg(['on', 'prod'], 'all'); await cfg(['cv', 'prod'], 0); await cfg(['norw', 'on', 'prod'], 'all')
for (const b of ['gobking', 'lichlord']) await cfg(['boss', b, 'tmin'], 20)
await db.exec(`update public.game_config set v = v || '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'seat'`)
const CLS = ['paladin', 'archer', 'mage', 'swordsman']
const mk = async (name, cls) => {
    const u = await user(name + '@example.com'); await call(u, 'account_bootstrap')
    const d = { ep, gold: 100, dia: 0, bag: Array(48).fill(null), box: [], uid: 99, gift: {}, ...sampleSave(cls, 4, 12), name }
    await call(u, 'save_put', { p_data: { ep, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(d)]); await db.query(`update public.profiles set name = $2 where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, i from unnest(array['goblin','crypt','castle','forge']) d, generate_series(0, 2) i on conflict do nothing`, [u]); return u
}
const U = []; for (let i = 0; i < 4; i++) U.push(await mk('隊員' + i, CLS[i]))
const KEY = 'olr_' + 'T'.repeat(43), HK = { 'x-ol-raid-key': KEY } // 測試用的假金鑰
await db.query(`insert into public.raid_keys (label, hash, env) values ('test', $1, 'prod')`, [crypto.createHash('sha256').update(KEY).digest()])
const svc = (what, arg, k = KEY) => call(null, 'raid_svc', { p_what: what, p_arg: arg }, 'prod.0.0', k ? { 'x-ol-raid-key': k } : undefined)
let dbDown = false, polls = 0
const srv = http.createServer((q, s) => { let b = ''; q.on('data', (d) => b += d); q.on('end', async () => { if (dbDown) { s.writeHead(503); return s.end('{}') } if (q.url.endsWith('raid_svc')) polls++; const r = await rpc(null, q.url.split('/').pop(), JSON.parse(b || '{}'), q.headers['x-ol-client'], undefined, undefined, { 'x-ol-raid-key': q.headers['x-ol-raid-key'] }); s.writeHead(r.status, { 'content-type': 'application/json' }); s.end(JSON.stringify(r.body)) }) }).listen(PG, '127.0.0.1')
const room4 = async (boss) => { for (const u of U) await call(u, 'raid_set', { p_op: 'leave' }); let r = await call(U[0], 'raid_create', { p_boss: boss, p_pub: false }); const code = r.room.code, id = r.room.id; for (const u of U.slice(1)) { r = await call(u, 'raid_join', { p_room: null, p_code: code }); await call(u, 'raid_set', { p_op: 'ready' }) } return id }

// ── ① 開關關閉：和現在的流程完全相同
let id = await room4('gobking'), r = await call(U[0], 'raid_start')
ok(r.ok && r.room.state === 'run' && r.room.srv === false && r.room.sk === undefined && r.room.key, '開關預設關閉：照原本的流程開戰（沒有個人金鑰、不由服務主持）', r.room || r)
ok((await one(`select count(*)::int n from public.raid_members where room = $1 and (sk is not null or snap is not null)`, [id])).n === 0, '關閉時不留快照')
ok((await svc('poll', { have: [], max: 5 })).fresh.length === 0, '服務看不到不是它主持的房間')
ok((await svc('end', { id, res: 'win', t: 100, act: [0], st: {} })).reason === 'none', '服務也不能寫入不是它主持的房間')
await db.query(`update public.raid_rooms set started_at = now() - interval '200 seconds' where id = $1`, [id]); await db.exec(`update public.raid_keys set last_at = null`)
await call(U[0], 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: 0 }); await call(U[1], 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: 0 }); r = await call(U[2], 'raid_end', { p_room: id, p_res: 'win', p_t: 200, p_act: [0, 1, 2, 3], p_rev: (await one(`select rev from public.saves where user_id = $1`, [U[2]])).rev })
ok(r.ok && r.win && !r.wait, '關閉時照舊由隊員回報決定', r)

// ── ② 開啟但服務不在：不能出發，也不退回舊流程
await cfg(['srv', 'on', 'prod'], 'all'); id = await room4('gobking'); r = await call(U[0], 'raid_start'); ok(r.reason === 'srv', '服務沒有連線：不能出發', r)
await svc('poll', { have: [], max: 0 }); r = await call(U[0], 'raid_start'); ok(r.reason === 'srvfull', '服務滿載：不能出發', r)
await cfg(['srv', 'on', 'prod'], 'tester'); await svc('poll', { have: [], max: 5 }); r = await call(U[0], 'raid_start'); ok(r.ok && r.room.srv === false, '只開放測試玩家時：一般隊伍照原本的流程', r.room || r)
await cfg(['srv', 'on', 'prod'], 'all')

// ── ③ 服務金鑰
ok((await svc('poll', {}, null))._err === 401 && (await svc('poll', {}, 'olr_' + 'X'.repeat(43)))._err === 401 && (await svc('poll', {}, "olr_' or 1=1"))._err === 401, '沒有金鑰、錯的金鑰：401')
ok([403, 404].includes((await call(U[0], 'raid_svc', { p_what: 'poll', p_arg: {} }, PROD, HK))._err), '登入的玩家不能呼叫服務接口（即使有金鑰）')
await db.exec(`update public.raid_keys set env = 'beta'`); await db.exec(`update public.raid_keys set env = 'prod'`)

// ── ④ 真的打一場
const broker = run('raid-lag/broker.mjs', [MQ, 'limit']); await sleep(700)
const startSrv = () => run('raidsrv/raid-server.mjs', ['--mqtt', `ws://127.0.0.1:${MQ}`, '--base', BASE, '--db', `http://127.0.0.1:${PG}`, '--anon', 'x', '--env', 'prod', '--id', 'test', '--state', STATE, '--devhp', '0.12', '--max', 3], { RAID_KEY: KEY })
let S = startSrv(); await until(() => /團本伺服器啟動/.test(S.out)); await until(() => polls > 2)
const bots = [null, null, null, null], nets = []
const join = async (i, view) => {
    if (nets[i]) nets[i].close()
    const b = { net: null }, net = nets[i] = W.OLNet.create({ url: `ws://127.0.0.1:${MQ}`, base: BASE, id: 'p' + i + Math.random().toString(36).slice(2, 6), subs: [], onMsg: (t, x) => b.bot && b.bot.msg(t, x), onStatus() { } })
    await until(() => net.online, 5000)
    const d = (await one(`select data from public.saves where user_id = $1`, [U[i]])).data
    b.bot = bots[i] = new Bot({ rm: { ...view, mem: view.mem }, save: d, t: +view.el || 0, limit: 480, grace: 140, late: +view.el > 20, net }); return bots[i]
}
let last = performance.now(), live = true
const loop = () => { const n = performance.now(); let dt = Math.min(0.25, (n - last) / 1000); last = n; while (dt > 1e-4) { const s = Math.min(1 / 30, dt); for (const b of bots) if (b) b.step(s); dt -= s } if (live) setTimeout(loop, 12) }; loop()
id = await room4('gobking'); r = await call(U[0], 'raid_start')
ok(r.ok && r.room.srv === true && /^[0-9a-f]{64}$/.test(r.room.sk), '開戰：由服務主持，本人拿到個人金鑰', r.room || r)
const V = []; for (const u of U) V.push((await call(u, 'raid_state')).room)
ok(new Set(V.map((v) => v.sk)).size === 4 && V.every((v) => !JSON.stringify(v.mem).includes('"sk"')), '每位隊員的個人金鑰不同，看不到別人的')
ok((await one(`select jsonb_agg(snap -> 'save' ? 'eq' and not (snap -> 'save' ? 'bag')) j from public.raid_members where room = $1`, [id])).j.every(Boolean), '開戰時存了存檔快照（沒有背包等大欄位）')
await db.query(`update public.saves set data = jsonb_set(data, '{eq}', '{}'::jsonb) where user_id = $1`, [U[1]]) // 開戰後換裝備
for (let i = 0; i < 4; i++) await join(i, (await call(U[i], 'raid_state')).room)
ok(await until(() => bots.every((b) => b.B.S), 15000), '四位隊員都收到服務的戰況')
await until(() => bots[0].B.S.ph > 0, 30000)
// 偽造：隊員自己宣告通關
r = await call(U[2], 'raid_end', { p_room: id, p_res: 'win', p_t: 300, p_act: [0, 1, 2, 3, { v: 1, d: 9e9 }], p_rev: 0 }); ok(r.ok && r.wait === true && !r.win, '戰鬥中宣告通關：不接受，等服務的結果', r)
for (const u of U) r = await call(u, 'raid_end', { p_room: id, p_res: 'win', p_t: 300, p_act: [0, 1, 2, 3], p_rev: 0 })
ok(r.wait === true && (await one(`select result, state from public.raid_rooms where id = $1`, [id])).state === 'run', '全隊一起宣告通關：也不接受')
ok((await one(`select count(*)::int n from public.raid_members where room = $1 and vote is not null`, [id])).n === 0, '隊員回報的勝負沒有被記錄')
ok((await svc('end', { id, res: 'win', t: 5, act: [0, 1, 2, 3], st: {} }))._err === undefined && (await one(`select state from public.raid_rooms where id = $1`, [id])).state === 'run', '服務回報的通關早於最短時間：不接受')

// ── ⑤ 戰鬥中重新整理頁面、服務當掉重啟
nets[3].close(); bots[3] = null; await sleep(1500); const vb = (await call(U[3], 'raid_state')).room; ok(vb && vb.srv && vb.sk === V[3].sk && +vb.el > 10, '重新整理：從伺服器拿回同一場')
await join(3, vb); ok(await until(() => bots[3].B.S && bots[3].B.log.length >= 9, 10000), '重新整理後接回戰鬥，成長卡補齊')
const t1 = bots[0].B.S.t, h1 = bots[0].B.S.hp; S.kill('SIGKILL'); await sleep(3000); ok(fs.readdirSync(STATE).some((f) => f.includes(id)), '服務突然停止：檢查點在'); const ck = JSON.parse(fs.readFileSync(path.join(STATE, `test-${id}.json`), 'utf8')).ck
const at = Date.now(); S = startSrv(); ok(await until(() => /接回房間/.test(S.out), 15000), '服務重新啟動：接回同一個房間')
ok(await until(() => bots[0].B.rq > at, 15000) && bots[0].B.S.t < ck.t + 1 + (Date.now() - at) / 1000 && bots[0].B.S.hp <= ck.S.hp && ck.S.hp >= h1, '用戶端不用重新整理就收到接續的戰況（中斷期間時間不走）', [t1, ck.t, bots[0].B.S.t, h1, ck.S.hp, bots[0].B.S.hp, Date.now() - at])

// ── ⑥ 結束、寫入結果、領取
dbDown = true
const D = await until(() => bots.every((b) => b.B.S && b.B.S.res) && bots[0].B.S.res, 200000); ok(D, '打到分出勝負：' + D + '（' + (bots[0].B.S.why || '') + '）'); await sleep(2500); dbDown = false
const rr = await until(async () => { const x = await one(`select * from public.raid_rooms where id = $1`, [id]); return x.result && x }, 30000)
ok(rr && rr.result === D && rr.state === 'done', '結果寫進資料庫（連不上時重試到成功）', rr && [rr.result, rr.state])
const mem = (await db.query(`select * from public.raid_members where room = $1 order by slot`, [id])).rows
ok(mem.every((m) => m.sk === null && m.snap === null && m.vote === D && m.st && m.st.srv === 1), '結束後快照與金鑰清空，統計是服務算的', mem[0].st)
const dmg = mem[0].st.pl; ok(Object.keys(dmg).length === 4 && dmg[1][0] > 0, '開戰後換裝備不影響這一場（照快照計算）', dmg)
const flip = D === 'win' ? 'fail' : 'win'; r = await svc('end', { id, res: flip, t: 300, act: [], st: {} }); ok(r.dup && r.res === D, '服務重送不同的結果：以第一次為準', r)
const sv = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u]), got = []
for (const u of U) { const a = await sv(u); r = await call(u, 'raid_end', { p_room: id, p_res: flip, p_t: 1, p_act: [], p_rev: a.rev }); got.push(r) }
ok(got.every((x) => x.ok && x.win === (D === 'win')), '每位隊員領到的是服務的結果（隊員送相反的結果也一樣）', got.map((x) => [x.ok, x.win, x.reason]))
const s0 = await sv(U[0]), w0 = await one(`select free from public.raid_week where user_id = $1`, [U[0]]); const again = await Promise.all([1, 2, 3].map(() => call(U[0], 'raid_end', { p_room: id, p_res: 'win', p_t: 1, p_act: [], p_rev: s0.rev }))), s1 = await sv(U[0])
ok(again.every((x) => x.dup) && s1.rev === s0.rev && JSON.stringify(s1.data) === JSON.stringify(s0.data) && JSON.stringify(await one(`select free from public.raid_week where user_id = $1`, [U[0]])) === JSON.stringify(w0), '重送領取：不重複發獎、不重複扣次數')
if (D === 'win') ok(got.filter((x) => (x.bag || []).length > 0).length >= 3, '通關有發獎勵', got.map((x) => x.bag))

// ── ⑦ 直接模擬服務：通關、掛機、離開、逾時
const quick = async (res, act, pre) => { const i = await room4('gobking'); await svc('poll', { have: [], max: 5 }); const x = await call(U[0], 'raid_start'); if (!x.ok) return { x }; if (pre) await pre(i); await db.query(`update public.raid_rooms set started_at = now() - interval '200 seconds' where id = $1`, [i]); const e = await svc('end', { id: i, res, t: 190, act, st: { v: 1, pl: {} } }); return { i, e, g: await Promise.all(U.map(async (u) => call(u, 'raid_end', { p_room: i, p_res: 'fail', p_t: 1, p_act: [], p_rev: (await sv(u)).rev }))) } }
S.kill('SIGTERM'); await until(() => !kids.has(S), 8000); await db.exec(`update public.raid_keys set last_at = now(), st = '{"max":5}'`)
let q = await quick('win', [0, 1, 3]); ok(q.g && q.g[0].win && !q.g[0].afk && q.g[2].afk === true && !(q.g[2].items || []).length && (q.g[0].bag || []).length > 0, '服務判定沒有參與的人：沒有獎勵；其他人照發', q.g || q)
q = await quick('win', [0, 1, 2, 3], async () => call(U[3], 'raid_set', { p_op: 'leave' })); ok(q.g[3].reason === 'left' && q.g[0].win, '中途離開的人：沒有獎勵', q.g[3])
id = await room4('gobking'); await svc('poll', { have: [], max: 5 }); await call(U[0], 'raid_start'); r = await svc('poll', { have: [], max: 5 }); ok(r.fresh.length === 1 && r.fresh[0].mem.length === 4 && r.fresh[0].mem[0].save.eq, '服務拿到要主持的房間、名單與快照')
await call(U[3], 'raid_set', { p_op: 'leave' }); r = await svc('poll', { have: [id], max: 5 }); ok(r.fresh.length === 0 && r.live[id].mem.find((m) => m.s === 3).left === true && r.live[id].mem.length === 4, '離開的人即時通知服務', r.live)
await db.query(`update public.raid_rooms set srv_at = now() - interval '130 seconds' where id = $1`, [id]); r = await call(U[0], 'raid_end', { p_room: id, p_res: 'win', p_t: 1, p_act: [], p_rev: 0 }); ok(r.ok && r.win === false && !r.wait, '服務超過 120 秒沒有回報：以失敗結束（不扣次數）', r)
ok((await svc('end', { id, res: 'win', t: 300, act: [0], st: {} })).res === 'fail', '之後服務才送來的通關：不改變結果')
// 換裝置登入：個人金鑰換新
await db.exec(`update public.game_config set v = v || '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'seat'`)
id = await room4('gobking'); await svc('poll', { have: [], max: 5 }); r = await call(U[0], 'raid_start'); const k0 = r.room.sk; await db.query(`insert into public.play_seats (user_id, sess, tab, gen) values ($1, gen_random_uuid(), 'abcd1234', 7) on conflict (user_id) do update set gen = play_seats.gen + 1`, [U[0]])
r = await svc('poll', { have: [id], max: 5 }); ok(r.live[id].mem[0].sk !== k0 && (await call(U[0], 'raid_state')).room.sk === r.live[id].mem[0].sk, '換裝置登入後個人金鑰換新，服務同步收到', r)
live = false; for (const n of nets) n.close(); for (const p of kids) p.kill(); srv.close(); await sleep(300); fs.rmSync(STATE, { recursive: true, force: true })
if (fail) console.log(S.out.slice(-3000))
console.log(`\n${pass} 通過, ${fail} 失敗`); process.exit(fail ? 1 : 0)
