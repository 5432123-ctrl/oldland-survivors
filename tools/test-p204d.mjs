// P2-04D：公開服維護中的 GM 團本上線檢查，先在本機照真正的順序走一遍。
//   升級＋開服設定 → 維護中 → 兩個 GM 帳號（暫時給入場資格）→ 團本伺服器主持、王的生命不打折 → 打贏 → 獎勵進真的存檔 → 重置 → 測試的資產與紀錄全部不在。
//   node tools/test-p204d.mjs [gobking|lichlord] [王的生命倍率，預設 1] [lose＝弱裝備，驗證打輸不發獎｜sim＝不打完，直接由服務回報勝利，只驗結算與入帳]　　資料庫 PGlite＋本機中繼＋真的團本服務＋真的用戶端程式當隊員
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
const BOSS = process.argv[2] || 'gobking', HP = +(process.argv[3] || 1), LOSE = process.argv[4] === 'lose', SIM = process.argv[4] === 'sim', OFF = (BOSS === 'gobking' ? 0 : 10) + (LOSE ? 20 : 0)
let pass = 0, fail = 0
const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 700))) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), until = async (f, ms = 30000) => { const t = Date.now(); for (;;) { const r = await f(); if (r) return r; if (Date.now() - t > ms) return null; await sleep(100) } }
const HERE = path.dirname(fileURLToPath(import.meta.url)), STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'p204d-')), MQ = 54441 + OFF, PG = 54442 + OFF, BASE = 'raidtest/v1/pub1'
const rd = (f) => fs.readFileSync(path.join(HERE, '..', f), 'utf8').replace(/\r\n/g, '\n')
const kids = new Set(), run = (f, a, env) => { const p = spawn(process.execPath, [path.join(HERE, f), ...a.map(String)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => p.out += d); kids.add(p); p.on('exit', () => kids.delete(p)); return p }
const { db, rpc, user } = await boot()
const W = {}; new Function('window', rd('src/net.js'))(W)
const one = async (q, a) => (await db.query(q, a)).rows[0]
let GEN = 0, V = 383
const call = async (u, fn, a = {}, hdr) => { const r = await rpc(u, fn, a, `prod.${V}.${GEN}`, undefined, undefined, hdr); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const sv = async (u) => one(`select data, rev from public.saves where user_id = $1`, [u])

// ── ① 封測帳號、公開服設定、維護中
await db.query(`insert into public.game_config (k, v) values ('env_name', '"OLDLAND 公開測試服"') on conflict (k) do update set v = excluded.v`)
await db.exec(`update public.game_config set v = v || '{"on":{"prod":"off","beta":"off"}}'::jsonb where k = 'seat'`)
// 公開服早就開放的功能（全新的本機資料庫預設關閉）：照線上的開關打開
for (const k of ['raid', 'friend', 'titles', 'quest', 'nbpack', 'dye', 'voice', 'tf', 'soul', 'bless', 'hunt', 'awaken', 'awk']) await db.query(`update public.game_config set v = jsonb_set(v, '{on}', case when jsonb_typeof(v -> 'on') = 'object' then (v -> 'on') || '{"prod":"all"}'::jsonb else '{"prod":"all","beta":"all"}'::jsonb end) where k = $1 and v ? 'on'`, [k])
await db.exec(`update public.game_config set v = jsonb_set(jsonb_set(v, '{boss,lichlord,on,prod}', '"all"'), '{norw,on,prod}', '"all"', true) where k = 'raid'`)
const G = [], N = []
for (const [i, n] of ['管理員甲', '管理員乙', '封測玩家'].entries()) { const u = await user(`p${i}@example.com`); await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], uid: 0, gift: {}, meta: {} }, p_rev: 0 }); await db.query(`update public.profiles set name = $2 where id = $1`, [u, n]); (i < 2 ? G : N).push(u) }
await db.query(`update public.profiles set role = 'gm' where id = any($1)`, [G])
for (const x of ['a', 'b', 'c', 'd', 'e', 'n']) { try { await db.exec(rd(`supabase/launch/cfg-${x}.sql`)) } catch (e) { ok(false, `套用 cfg-${x}`, e.message); await db.exec('rollback').catch(() => { }) } }
let r = await call(G[0], 'gm_restart_set', { p_ch: 'prod', p_minutes: 10, p_reason: '開服準備', p_msg: '', p_min_v: 0, p_lock: 5, p_maint: 600 })
await db.query(`update public.restarts set at = now() - interval '1 minute' where id = $1`, [r.id]); GEN = +(await call(null, 'restart_state', { p_ch: 'prod' })).gen
r = await call(null, 'restart_state', { p_ch: 'prod' }); ok(r.ops && r.ops.maint, '伺服器維護中', r)
let f; for (let i = 0; i < 9 && !(f && f.done); i++) f = (await one(`select public._cbt_rec_freeze('FREEZE RECORD', 'prod') x`)).x
await db.query(`select public._cbt_roster_freeze('2026-12-16', 'FREEZE CBT')`)
const keep = async () => JSON.stringify([await one(`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) h, count(*)::int n from public.cbt_roster t`), await one(`select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) h, count(*)::int n from public.cbt_rec t`)])
const keep0 = await keep()

// ── ② 團本服務上線、改由伺服器主持
const KEY = 'olr_' + 'T'.repeat(43); await db.query(`insert into public.raid_keys (label, hash, env) values ('play', $1, 'prod')`, [crypto.createHash('sha256').update(KEY).digest()])
const zraid = rd('supabase/launch/cfg-z-raid.sql').replace('rv constant integer := 0;', `rv constant integer := ${V};`)
let er = ''; try { await db.exec(zraid) } catch (e) { er = e.message; await db.exec('rollback').catch(() => { }) } ok(/沒有在線上/.test(er), '服務還沒上線：不能開啟', er)
let polls = 0; const srv = http.createServer((q, s) => { let b = ''; q.on('data', (d) => b += d); q.on('end', async () => { if (q.url.endsWith('raid_svc')) polls++; const x = await rpc(null, q.url.split('/').pop(), JSON.parse(b || '{}'), q.headers['x-ol-client'], undefined, undefined, { 'x-ol-raid-key': q.headers['x-ol-raid-key'] }); s.writeHead(x.status, { 'content-type': 'application/json' }); s.end(JSON.stringify(x.body)) }) }).listen(PG, '127.0.0.1')
run('raid-lag/broker.mjs', [MQ, 'limit']); await sleep(700)
const S = run('raidsrv/raid-server.mjs', ['--mqtt', `ws://127.0.0.1:${MQ}`, '--base', BASE, '--db', `http://127.0.0.1:${PG}`, '--anon', 'x', '--env', 'prod', '--id', 'p204d' + OFF, '--state', STATE, '--max', 3, ...(HP < 1 ? ['--devhp', HP] : [])], { RAID_KEY: KEY })
ok(await until(() => polls > 2), '團本服務啟動並持續回報')
er = ''; try { await db.exec(zraid) } catch (e) { er = e.message; await db.exec('rollback').catch(() => { }) } ok(!er, '改由伺服器主持（cfg-z-raid）', er)

// ── ③ 兩個 GM 帳號：暫時的入場資格與測試裝備（重置時一起清掉）
r = await call(G[0], 'raid_create', { p_boss: BOSS, p_pub: false }); ok(!r.ok, '沒有通關過地獄：連 GM 也進不去', r)
const prep = async () => { try { await db.exec(rd('supabase/launch/gmraid-1-prep.sql')); return '' } catch (e) { await db.exec('rollback').catch(() => { }); return e.message } }
await db.query(`update public.profiles set role = 'player' where id = $1`, [G[1]]); er = await prep(); ok(/剛好兩個/.test(er), '只有一個 GM：準備檔停下來', er); await db.query(`update public.profiles set role = 'gm' where id = $1`, [G[1]])
er = await prep(); ok(!er, '準備檔 gmraid-1-prep 套用成功', er)
if (LOSE) for (const u of G) await db.query(`update public.saves set data = data || $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify({ eq: sampleSave('knight', 1, 0, 5).eq, job: sampleSave('knight', 1, 0, 5).job, cls: 'knight' })])
await db.query(`insert into public.run_firsts (user_id, dungeon, diff) select $1, d, 2 from unnest(array['goblin','crypt']) d`, [N[0]])
r = await call(N[0], 'raid_create', { p_boss: BOSS, p_pub: false }); ok(r.ok === false && r.reason === 'ops', '維護中：一般玩家有資格也進不去', r)
r = await call(G[0], 'raid_create', { p_boss: BOSS, p_pub: false }); ok(r.ok, '維護中：GM 可以開房間', r); const id = r.room.id
r = await call(G[1], 'raid_join', { p_room: null, p_code: r.room.code }); ok(r.ok, '第二個 GM 加入', r); await call(G[1], 'raid_set', { p_op: 'ready' })
r = await call(G[0], 'raid_start'); ok(r.ok && r.room.srv === true && !!r.room.sk, '出發：由伺服器主持', r)
if (!r.ok) { console.log(S.out.slice(-1500)); process.exit(1) }

// ── ④ 打一場（王的生命不打折）
const LIM = BOSS === 'gobking' ? 480 : 540, bots = [], nets = []
for (let i = 0; i < 2; i++) {
    const view = (await call(G[i], 'raid_state')).room, b = {}, net = W.OLNet.create({ url: `ws://127.0.0.1:${MQ}`, base: BASE, id: 'g' + i + Math.random().toString(36).slice(2, 6), subs: [], onMsg: (t, x) => b.bot && b.bot.msg(t, x), onStatus() { } })
    nets.push(net); await until(() => net.online, 5000); bots.push(b.bot = new Bot({ rm: view, save: (await sv(G[i])).data, t: +view.el || 0, limit: LIM, grace: 140, late: false, net }))
}
let last = performance.now(), live = true
const loop = () => { const n = performance.now(); let dt = Math.min(0.25, (n - last) / 1000); last = n; while (dt > 1e-4) { const s = Math.min(1 / 30, dt); for (const b of bots) b.step(s); dt -= s } if (live) setTimeout(loop, 12) }; loop()
ok(await until(() => bots.every((b) => b.B.S), 20000), '兩邊都收到伺服器的戰況'); const h0 = bots[0].B.S.hp
ok(await until(() => bots[0].B.S.hp < h0, 60000), '服務收得到輸入：王有扣血'); r = await call(G[1], 'raid_end', { p_room: id, p_res: 'win', p_t: 300, p_act: [0, 1], p_rev: 0 }); ok(r.wait === true, '戰鬥中自己宣告通關：不接受', r)
const before = []; for (const u of G) before.push(await sv(u))
if (SIM) { await db.query(`update public.raid_rooms set started_at = now() - interval '200 seconds' where id = $1`, [id]); r = await call(null, 'raid_svc', { p_what: 'end', p_arg: { id, res: 'win', t: 190, act: [0, 1], st: { v: 1, pl: {} } } }, { 'x-ol-raid-key': KEY }); ok(!r._err, '服務回報勝利（模擬）', r) }
const D = SIM ? 'win' : await until(() => bots.every((b) => b.B.S.res) && bots[0].B.S.res, 640000); console.log(`   結果 ${D}　${Math.round(bots[0].B.S.t)} 秒　${bots[0].B.S.why || ''}`); ok(D === (LOSE ? 'fail' : 'win'), LOSE ? '打輸' : SIM ? '以模擬的勝利驗結算' : '打贏' + (HP < 1 ? `（王的生命 ×${HP}）` : ''))
const rr = await until(async () => { const x = await one(`select * from public.raid_rooms where id = $1`, [id]); return x.result && x }, 30000); ok(rr && rr.result === D, '勝負由服務寫進資料庫', rr)

// ── ⑤ 獎勵進真的存檔、重複領不會多發
const cnt = (d) => { const m = {}; for (const x of [...(d.bag || []), ...(d.box || [])]) if (x) m[x.k] = (m[x.k] || 0) + (x.n || 1); return m }
for (let i = 0; i < 2 && D === 'win'; i++) {
    const a = await sv(G[i]); r = await call(G[i], 'raid_end', { p_room: id, p_res: 'fail', p_t: 1, p_act: [], p_rev: a.rev }); const b = await sv(G[i]), want = {}; for (const k of r.items || []) want[k] = (want[k] || 0) + 1; for (const [k, n] of r.bag || []) want[k] = (want[k] || 0) + n
    const x = cnt(a.data), y = cnt(b.data), got = {}; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if ((y[k] || 0) !== (x[k] || 0)) got[k] = (y[k] || 0) - (x[k] || 0)
    const s = (o) => JSON.stringify(Object.entries(o).sort()); ok(r.ok && r.win && !r.test && Object.keys(want).length > 0 && s(want) === s(got), `隊員 ${i + 1}：獎勵 ${s(want)} 和存檔增加的完全相同`, [r, got])
    ok(b.data.gold === a.data.gold && (b.data.dia || 0) === (a.data.dia || 0) && JSON.stringify(b.data.eq) === JSON.stringify(a.data.eq), `隊員 ${i + 1}：金幣、鑽石、身上裝備沒有變`)
    const wk = await one(`select free, paid from public.raid_week where user_id = $1`, [G[i]]); ok(wk.free === 1 && wk.paid === 0, `隊員 ${i + 1}：扣一次免費次數`, wk)
    const again = await Promise.all([1, 2, 3].map(() => call(G[i], 'raid_end', { p_room: id, p_res: 'win', p_t: 1, p_act: [], p_rev: b.rev }))), c = await sv(G[i]); ok(again.every((q) => q.dup) && c.rev === b.rev && JSON.stringify(c.data) === JSON.stringify(b.data), `隊員 ${i + 1}：重送三次不多發`)
}
for (let i = 0; i < 2 && LOSE; i++) { const a = await sv(G[i]); r = await call(G[i], 'raid_end', { p_room: id, p_res: 'win', p_t: 300, p_act: [0, 1], p_rev: a.rev }); const b = await sv(G[i]), wk = await one(`select free from public.raid_week where user_id = $1`, [G[i]]); ok(r.ok && r.win === false && JSON.stringify(a.data) === JSON.stringify(b.data) && !(wk && wk.free), `隊員 ${i + 1}：打輸卻回報通關，不發獎勵、不扣次數、存檔不變`, [r, wk]) }
ok((await one(`select count(*)::int n from public.raid_members where room = $1 and (sk is not null or snap is not null)`, [id])).n === 0, '個人金鑰與快照已清空')

// ── ⑥ 重置：測試的資產與紀錄全部不在；名單、團本設定與服務保留
live = false; for (const n of nets) n.close()
const z = (await one(`select public._season_reset('RESET EPOCH 1') x`)).x; ok(z.ok && z.to === 2 && !Object.keys(z.left).length, '重置完成，沒有殘留', z.left)
for (const t of ['saves', 'raid_rooms', 'raid_members', 'raid_week', 'run_firsts', 'runs', 'asset_log', 'dia_log', 'econ_daily', 'world_bc', 'rank_board', 'clear_records', 'mails', 'act_week']) { const n = (await one(`select count(*)::int n from public.${t}`)).n; ok(n === 0, `${t} 清空`, n) }
ok(await keep() === keep0, '封測資格名單與最終紀錄沒有被測試改動')
await db.query(`update public.profiles set role = 'player' where id = $1`, [G[1]]).catch(async () => { await db.query(`update public.profiles set role = '' where id = $1`, [G[1]]) }); ok(!(await one(`select role from public.profiles where id = $1`, [G[1]])).role.includes('gm'), '第二個帳號的 GM 權限已收回')
const chk = async (f) => { const q = (await db.exec(rd('supabase/launch/' + f))).filter((x) => x.rows.length).pop().rows; return q.filter((x) => x.ok === false) }
r = (await chk('gmraid-2-check.sql')).filter((x) => +x.n !== 10); ok(!r.length, '重置後核對檔 gmraid-2-check 全部為真（名單 176 筆只有正式資料庫才對得上）', r)
const p0 = polls; await until(() => polls > p0 + 3, 20000); const c1 = await one(`select v -> 'srv' -> 'on' ->> 'prod' o, (v -> 'cv' ->> 'prod')::int cv, exists (select 1 from public.raid_keys where env = 'prod' and last_at > now() - interval '15 seconds') live from public.game_config where k = 'raid'`); ok(polls > p0 + 3 && c1.o === 'all' && c1.cv === V && c1.live, '重置後團本服務仍在線、設定不變', c1)
let e3 = ''; for (const x of ['g', 'z-open']) try { await db.exec(rd(`supabase/launch/cfg-${x}.sql`)) } catch (e) { e3 += x + ':' + e.message; await db.exec('rollback').catch(() => { }) } ok(!e3, '接著套用 cfg-g、cfg-z-open', e3)
er = await prep(); ok(/已經重置過/.test(er), '重置後不能再放測試裝備', er); r = (await chk('cfg-z-check.sql')).filter((x) => [13, 41, 42, 43].includes(+x.n)); ok(!r.length, '總核對的團本四項為真（全部 37 項在真實備份演練驗證：tools/rehearse）', r); r = await chk('cfg-z-numbers.sql'); ok(!r.length, '數值核對全部為真', r)
r = await call(G[0], 'raid_create', { p_boss: BOSS, p_pub: false }); ok(!r.ok, '重置後 GM 帳號也沒有留下入場資格', r)
if (fail) console.log(S.out.slice(-2000))
for (const p of kids) p.kill(); srv.close(); await sleep(300); fs.rmSync(STATE, { recursive: true, force: true })
console.log(`\n${pass} 通過, ${fail} 失敗`); process.exit(fail ? 1 : 0)
