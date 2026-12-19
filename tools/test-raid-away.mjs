// 團本暫離（背景切換、畫面凍結、自己斷線）不能躲傷害、不能降低王的難度（2026-12-19）：
//   node tools/test-raid-away.mjs
// 做法同 tools/test-raid-e2e.mjs：PGlite 跑正式的 schema（開房、開戰、發金鑰），兩份真正的 src/raid.js（主控端 A、隊員 B）＋最小替身引擎、
// 記憶體中繼；兩邊共用一個可以快轉的時鐘（raid.js 用 performance.now 計時），所以「B 停 5 秒」不必真的等。
// 驗證：① 戰鬥中缺席 > 3 秒 → 回來時倒地（佔倒地額度，主控端看得到）；② 缺席 1.5 秒 → 不倒地，期間已落地的攻擊回來時照樣判定；
//       ③ 安全時間（開場集結）缺席 6 秒 → 不倒地；④ 自己網路斷線（收不到也送不出）缺席 5 秒 → 倒地；⑤ 暫離 60 秒內仍算在隊伍人數裡、隊伍列顯示「暫離」；
//       ⑥ 主控端自己切到背景 → 隊員接手，主控端回來讓位並倒地。
// 沒有涵蓋：真正的遊戲畫面與戰鬥引擎、實體手機的背景行為——要兩台裝置實測。
import fs from 'node:fs'
import vm from 'node:vm'
import { boot } from './pg-mock.mjs'

let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 300)) } }

const { db, rpc, user } = await boot()
const C = { bag: 48 }, BETA = 'beta.274.0'
const call = async (u, fn, a = {}) => { const r = await rpc(u, fn, a, BETA); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
const EP = (await db.query(`select v from public.game_config where k = 'epoch'`)).rows[0]?.v ?? 1
const mkSave = (name, cls) => ({ ep: EP, gold: 100, dia: 0, bag: Array(C.bag).fill(null), eq: {}, box: [], wh: [], uid: 0, gift: {}, meta: {}, name, cls })
async function mk(email, name, cls) {
    const u = await user(email)
    await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: mkSave(name, cls), p_rev: 0 })
    await db.query(`update public.saves set data = $2, rev = rev + 1 where user_id = $1`, [u, JSON.stringify(mkSave(name, cls))])
    await db.query(`update public.profiles set name = $2, role = 'tester' where id = $1`, [u, name])
    await db.query(`insert into public.run_firsts (user_id, dungeon, diff) values ($1, 'goblin', 2) on conflict do nothing`, [u])
    return u
}
const UA = await mk('away-a@x', '甲隊長', 'knight'), UB = await mk('away-b@x', '乙隊員', 'mage')
let r = await call(UA, 'raid_create', { p_boss: 'gobking', p_pub: false })
r = await call(UB, 'raid_join', { p_room: null, p_code: r.room.code })
await call(UB, 'raid_set', { p_op: 'ready' })
r = await call(UA, 'raid_start')
ok(r.ok && r.room && r.room.key, '伺服器：開房、開戰，拿到金鑰', r)
const rmA = r.room, rmB = (await call(UB, 'raid_state')).room

// ── 共用時鐘＋記憶體中繼
let clk = 5e6
const perf = { now: () => clk }
const bus = new Map()
function netOf(name) {
    const me = { name, online: true, deaf: false, subs: new Set() }
    me.sub = (t) => me.subs.add(t); me.unsub = (t) => me.subs.delete(t)
    me.pub = (t, s) => { if (!me.online) return false; for (const c of bus.values()) if (c !== me && c.online && !c.deaf) for (const f of c.subs) if (f.endsWith('/#') ? t.startsWith(f.slice(0, -1)) : t === f) c.onmsg(t, Buffer.from(s)); return true }
    bus.set(name, me); return me
}
const SRC = fs.readFileSync(process.env.RAID_SRC || new URL('../src/raid.js', import.meta.url), 'utf8') // RAID_SRC：拿另一份 raid.js 做對照（例如拿掉修正的版本）
const blob = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k === 'length' ? 0 : k === Symbol.iterator ? function* () {} : blob()), apply: () => blob(), set: () => true })
function makeClient(rm, net) {
    const G = { p: { x: 0, y: 0, dir: 4, hp: 1e9, maxHp: 1e9, lvl: 10, atkT: 0, moving: false, dead: false }, enemies: [], fx: [], shots: [], projs: [], gems: [], dmgs: [], telegraphs: [], pending: [], corpses: [], items: [], dg: {}, boss: null, t: 0 }
    const hurts = []
    const el = () => ({ textContent: '', innerHTML: '', style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => el(), querySelectorAll: () => [], appendChild() {}, setAttribute() {}, getContext: () => blob(), offsetWidth: 0 })
    const known = {
        $: () => el(), clamp: (v, a, b) => Math.max(a, Math.min(b, v)), rnd: (a, b) => a + Math.random() * (b - a), esc: (s) => String(s),
        G, CLASSES: { knight: { name: '騎士' }, mage: { name: '法師' } }, CLSK: ['knight', 'mage'], BETA: true, state: 'town',
        net: () => net, isTester: () => true, myCls: () => 'knight', mySkin: () => '', show() {}, banner() {}, playBgm() {}, sfx() {}, tone() {}, addNum() {}, tgAdd() {}, sprFx() {},
        hurtPlayer: (d) => { hurts.push(d) }, rollChoices: () => [],
        spawnEnemy: (k, o) => { const e = { k, x: (o && o.at && o.at[0]) || 0, y: (o && o.at && o.at[1]) || 0, hp: 1, maxHp: 1 }; G.enemies.push(e); return e },
        rpc: async () => ({ ok: false }), acct: () => null, endRpc: async () => ({ ok: false, reason: 'net' }),
    }
    const E = new Proxy(known, { get: (t, k) => (k in t ? t[k] : blob()) })
    const ctx = { window: {}, document: { getElementById: () => el(), createElement: () => el(), querySelector: () => el(), querySelectorAll: () => [], body: el(), addEventListener() {} },
        TextEncoder, TextDecoder, performance: perf, console: { warn() {}, log() {}, error() {} }, Math, JSON, Date, Array, Object, Uint8Array, Uint32Array, DataView, Map, Set, Promise, isFinite, Number, String, Symbol, Proxy, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, sessionStorage: { getItem: () => null, setItem() {} } }
    ctx.window = ctx; ctx.window.addEventListener = () => {}; ctx.window.devicePixelRatio = 1
    vm.createContext(ctx); vm.runInContext(SRC, ctx)
    const RAID = ctx.OLRaid(E)
    RAID.R.next = { rm, t: 0, limit: 480, grace: 140 }
    RAID.setup()
    net.onmsg = (t, bytes) => RAID.msg(t, bytes)
    const X = { RAID, G, hurts, net }
    X.step = (dt) => { RAID.tick(dt); for (let i = G.pending.length - 1; i >= 0; i--) { const q = G.pending[i]; if ((q.t -= dt) <= 0) { G.pending.splice(i, 1); q.fn() } } }
    return X
}
const A = makeClient(rmA, netOf('A')), B = makeClient(rmB, netOf('B'))
const DT = 1 / 60
// 跑 sec 秒：每格兩邊都 tick（skip 的那一邊不 tick＝畫面停了，但仍然收得到封包，像 Android 背景）
function run(sec, o = {}) { const n = Math.round(sec / DT); for (let i = 0; i < n; i++) { clk += DT * 1000; if (!o.skipA) A.step(DT); if (!o.skipB) B.step(DT) } }
const a = () => A.RAID.B, b = () => B.RAID.B
const toFight = () => { const S = a().S; if (S.ph === 0) { S.T0 = S.t + 0.05 } run(0.5); for (let i = 0; i < 20 && a().S.ph === 0; i++) run(0.25) }
const revive = (X) => { const p = X.G.p; p.dead = 0; p.hp = p.maxHp }
const dn = () => (a().S.dn || 0)

run(1.5)
ok(a().host && !b().host && b().S && a().mates[b().me] && a().mates[b().me].seen, '兩邊連上：甲主控、乙採用甲的戰況')

// ③ 開場集結（安全時間）缺席 6 秒 → 不倒地
ok(a().S.ph === 0, '現在是開場集結（安全時間）', a().S.ph)
run(6, { skipB: true }); run(3)
ok(!B.G.p.dead && !b().awDn, '③ 安全時間缺席 6 秒：回來不倒地')

// 進入戰鬥
toFight()
ok(a().S.ph >= 1 && b().S.ph >= 1, '進入第一階段（戰鬥中）', a().S.ph)
run(1)

// ⑤ 暫離 60 秒內仍算在隊伍人數裡；隊伍列標示
ok(A.RAID.crew() === 2, '⑤ 兩人都在：隊伍人數 2', A.RAID.crew())

// ① 戰鬥中缺席 5 秒（畫面停了，封包照收）→ 回來倒地
const dn0 = dn()
run(5, { skipB: true })
ok(A.RAID.crew() === 2, '⑤ 乙暫離 5 秒：主控端仍算 2 人（王的出手頻率不變）', A.RAID.crew())
run(3)
ok(B.G.p.dead && b().awDn === 1, '① 戰鬥中缺席 5 秒：回來時倒地（暫離判定）', { dead: B.G.p.dead, n: b().awDn })
run(1)
ok(dn() === dn0 + 1, '① 主控端記到一次倒地（全隊倒地額度）', { before: dn0, now: dn() })
revive(B); run(1)

// ② 缺席 1.5 秒 → 不倒地；期間落地的攻擊（打在乙站的位置）回來時照樣判定
B.G.p.x = 40; B.G.p.y = 30; run(0.5)
const S = a().S, h0 = B.hurts.length
S.ev.push([S.ei++, +S.t.toFixed(2), 'tg', 0, 40, 30, 80, 0.4, 4321, { kind: 'env' }]) // 0.4 秒後落地、打在乙的位置
run(1.5, { skipB: true })
run(2)
ok(!B.G.p.dead && b().awDn === 1, '② 缺席 1.5 秒：不倒地', b().awDn)
ok(B.hurts.slice(h0).includes(4321), '② 缺席期間已經落地的攻擊：回來時在原地照樣判定（不會因為不在場而躲掉）', B.hurts.slice(h0))
// 對照：沒有缺席時同樣的攻擊也會打到（確認不是重複判定）
const h1 = B.hurts.length
S.ev.push([S.ei++, +a().S.t.toFixed(2), 'tg', 0, 40, 30, 80, 0.4, 4322, { kind: 'env' }])
run(2)
ok(B.hurts.slice(h1).filter((d) => d === 4322).length === 1, '② 對照：在場時同一種攻擊只判定一次', B.hurts.slice(h1))

// ④ 自己的網路斷了（收不到也送不出，畫面照跑）5 秒 → 回來倒地
B.net.online = false; run(5); B.net.online = true; run(3)
ok(B.G.p.dead && b().awDn === 2, '④ 自己斷線 5 秒（畫面照跑、王的戰況停住）：重新連上後倒地', { dead: B.G.p.dead, n: b().awDn })
revive(B); run(1)
// 短暫斷線 0.5 秒 → 不倒地
B.net.online = false; run(0.5); B.net.online = true; run(3)
ok(!B.G.p.dead && b().awDn === 2, '④ 斷線 0.5 秒：不倒地', b().awDn)

// ⑤ 隊伍列：6 秒以上沒有消息＝「暫離」，60 秒以上＝「離線」，人數也跟著
run(10, { skipB: true })
ok(A.RAID.crew() === 2, '⑤ 乙暫離 10 秒：主控端仍算 2 人', A.RAID.crew())
run(52, { skipB: true })
ok(A.RAID.crew() === 1, '⑤ 乙暫離超過 60 秒：才不算在人數裡（像真的離開）', A.RAID.crew())
run(3)
ok(B.G.p.dead && b().awDn === 3, '⑤ 乙回來：倒地', b().awDn)
revive(B); run(2)

// ⑥ 主控端自己切到背景 5 秒：乙接手；甲回來讓位，而且倒地
const ep0 = a().S.ep
run(5, { skipA: true })
ok(b().host && b().S.ep > ep0, '⑥ 主控端停了：乙接手主控', { bh: b().host, ep: b().S.ep, ep0 })
run(3)
ok(!a().host && a().S.h === b().me, '⑥ 甲回來：聽到更新一輪的戰況，讓出主控', { ah: a().host, h: a().S.h })
ok(A.G.p.dead && a().awDn === 1, '⑥ 甲（原主控端）缺席 5 秒：回來時倒地（暫離判定）', { dead: A.G.p.dead, n: a().awDn })

console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
