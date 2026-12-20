// 單一操作權（T-A34／T-A35）× 多人團本：同一個角色在另一台裝置進了同一場團本時，原本的裝置要發現並回到登入畫面。
//   node tools/test-seat-raid.mjs
// 伺服器＝PGlite（schema.sql＋loot.sql）；用戶端＝真正的 src/raid.js 三份（甲的第一台、乙、甲的第二台），中繼在記憶體（模擬大廳 MQTT）。
//   ① 伺服器：甲的第二台進入遊戲後，第一台的團本狀態（含開戰金鑰）、團本結算都被拒；第二台照常，同一場只結算一次
//   ② 用戶端：自己的位置出現另一次載入送的封包 → 向伺服器確認（seatDup）；自己送出又收回來的封包、別的隊員的封包不會觸發
// 沒有涵蓋：實體手機、真正的遊戲畫面（要兩台裝置實測）。
import fs from 'node:fs'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { boot } from './pg-mock.mjs'

let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } }
const { db, rpc, user } = await boot()
const BETA = 'beta.284.0'
await db.query(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"off","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
const dev = () => ({ sid: crypto.randomUUID(), ctx: 'd' + Math.random().toString(36).slice(2, 8) + '.t' + Math.random().toString(36).slice(2, 8) + '.l' + Math.random().toString(36).slice(2, 8) })
const call = async (u, d, fn, a = {}) => { const r = await rpc(u, fn, a, BETA, d.sid, d.ctx); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const moved = (r) => r && r._err === 400 && r.hint === 'moved'
const EP = (await db.query(`select v from public.game_config where k = 'epoch'`)).rows[0]?.v ?? 1
const mkSave = (name, cls) => ({ ep: EP, gold: 100, dia: 0, bag: Array(48).fill(null), eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, name, cls })
async function mk(email, name, cls, d) {
    const u = await user(email)
    await call(u, d, 'account_bootstrap'); await call(u, d, 'save_put', { p_data: mkSave(name, cls), p_rev: 0 })
    await db.query(`update public.profiles set name = $2, role = 'tester' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u])
    await call(u, d, 'seat_claim', {})
    return u
}
const A1 = dev(), A2 = dev(), DB = dev()
const UA = await mk('seat-raid-a@x', '甲隊長', 'knight', A1), UB = await mk('seat-raid-b@x', '乙隊員', 'mage', DB)
let r = await call(UA, A1, 'raid_create', { p_boss: 'gobking', p_pub: false })
r = await call(UB, DB, 'raid_join', { p_room: null, p_code: r.room.code }); await call(UB, DB, 'raid_set', { p_op: 'ready' })
r = await call(UA, A1, 'raid_start')
ok(r.ok && r.room && r.room.state === 'run', '伺服器：甲（第一台）開戰', r.reason)
const rmA = r.room, rmB = (await call(UB, DB, 'raid_state')).room

// ① 甲在第二台裝置進入遊戲
r = await call(UA, A2, 'seat_claim', {}); ok(r.ok && r.took, '甲的第二台進入遊戲：取得操作權', r)
r = await call(UA, A1, 'raid_state'); ok(moved(r), '第一台：團本狀態（開戰金鑰）被拒', r)
const rmA2 = (await call(UA, A2, 'raid_state')).room
ok(rmA2 && rmA2.state === 'run' && rmA2.key === rmA.key && rmA2.me === rmA.me, '第二台：拿到同一場、同一個位置（重新連線進場）', rmA2 && { me: rmA2.me })

const bus = { subs: new Map(), sent: 0 }
function client(name) {
    const me = { name, online: true, got: 0, subs: new Set() }
    me.sub = (t) => me.subs.add(t)
    me.unsub = (t) => me.subs.delete(t)
    me.pub = (t, s) => { bus.sent++; for (const c of bus.subs.values()) if (c !== me) for (const f of c.subs) if (f.endsWith('/#') ? t.startsWith(f.slice(0, -1)) : t === f) { c.got++; c.onmsg(t, Buffer.from(s)) } }
    bus.subs.set(name, me)
    return me
}


const SRC = fs.readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8')
const blob = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : blob()), apply: () => blob(), set: () => true })
function makeClient(rm, net, load, dup) {
    const G = { p: { x: 0, y: 0, dir: 4, hp: 100, maxHp: 100, lvl: 10, atkT: 0, moving: false, dead: false }, enemies: [], fx: [], shots: [], projs: [], gems: [], dmgs: [], dg: {}, boss: null, t: 0 }
    const el = () => ({ textContent: '', innerHTML: '', style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [], appendChild() {}, setAttribute() {}, getContext: () => blob(), offsetWidth: 0, clientWidth: 100, clientHeight: 100, dataset: {} })
    const known = {
        $: () => el(), clamp: (v, a, b) => Math.max(a, Math.min(b, v)), rnd: (a, b) => a + Math.random() * (b - a), esc: (s) => String(s),
        G, CLASSES: { knight: { name: '騎士' }, mage: { name: '法師' } }, CLSK: ['knight', 'mage'], BETA: true, state: 'town',
        net: () => net, isTester: () => true, myCls: () => 'knight', mySkin: () => '', show() {}, banner() {}, playBgm() {}, sfx() {},
        spawnEnemy: (k, o) => { const e = { k, x: (o && o.at && o.at[0]) || 0, y: (o && o.at && o.at[1]) || 0, hp: 1, maxHp: 1 }; G.enemies.push(e); return e },
        rpc: async () => ({ ok: false }), acct: () => null, seatLoad: () => load, seatDup: () => { dup.n++ },
    }
    const E = new Proxy(known, { get: (t, k) => (k in t ? t[k] : blob()) })
    const ctx = { window: {}, document: { getElementById: () => el(), createElement: () => el(), querySelector: () => el(), querySelectorAll: () => [], body: el(), addEventListener() {} },
        TextEncoder, TextDecoder, performance, console: { warn() {}, log() {}, error() {} }, Math, JSON, Date, Array, Object, Uint8Array, Uint32Array, DataView, Map, Set, Promise, isFinite, Number, String, Symbol, Proxy, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, Buffer, location: { search: '', href: '' }, navigator: { userAgent: 'node' }, localStorage: { getItem: () => null, setItem() {} } }
    ctx.window = ctx; ctx.window.addEventListener = () => {}; ctx.window.devicePixelRatio = 1
    vm.createContext(ctx); vm.runInContext(SRC, ctx)
    const RAID = ctx.OLRaid(E)
    RAID.R.next = { rm, t: 0, limit: 480, grace: 140 }
    RAID.setup()
    net.onmsg = (t, bytes) => RAID.msg(t, bytes)
    return { RAID, G }
}
const dA1 = { n: 0 }, dB = { n: 0 }, dA2 = { n: 0 }
const A = makeClient(rmA, client('A1'), 'loadA1', dA1), B = makeClient(rmB, client('B'), 'loadB', dB)
const origNow = performance.now.bind(performance)
const run = async (list, sec) => { for (let i = 0; i < 60 * sec; i++) { for (const X of list) try { X.RAID.tick(1 / 60) } catch (_) { } await new Promise((res) => setImmediate(res)); const end = origNow() + 1000 / 60; while (origNow() < end) { } } }
await run([A, B], 2)
ok(dA1.n === 0 && dB.n === 0, '② 只有甲（一台）與乙時：自己收回自己的封包、別的隊員的封包都不會觸發確認', { a: dA1.n, b: dB.n })
const A2c = makeClient(rmA2, client('A2'), 'loadA2', dA2)
await run([A, B, A2c], 2)
ok(dA1.n > 0, `② 甲的第二台進場後：第一台看到自己的位置被另一次載入使用 → 向伺服器確認（${dA1.n} 次，用戶端另有 5 秒的限速）`)
ok(dB.n === 0, '② 乙不受影響（不會因為甲換裝置而觸發）', dB.n)

// 結算：第一台被拒，第二台照常；同一個成員只結算一次
await db.query(`update public.raid_rooms set started_at = started_at - interval '300 seconds' where id = $1`, [rmA.id]).catch(() => { })
const end = (u, d) => call(u, d, 'raid_end', { p_room: rmA.id, p_res: 'win', p_t: 260, p_act: [0, 1], p_rev: 0 })
r = await end(UA, A1); ok(moved(r), '第一台：團本結算被拒（失效裝置不能改變遊戲狀態）', r)
r = await end(UA, A2); ok(!moved(r) && r.ok, '第二台：團本結算照常（等隊友或結算）', r)
await end(UB, DB); r = await end(UA, A2); const r3 = await end(UA, A2)
ok(r3.ok && r3.dup === true, '第二台：重送結算回 dup（不重複發獎）', r3)

console.log(`\n${fail ? '✗' : '✓'} ${pass} 通過、${fail} 失敗`)
process.exit(fail ? 1 : 0)
