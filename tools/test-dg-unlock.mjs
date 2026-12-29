// 副本開放與解鎖順序（正式站、一般玩家，只用正式開服的 schema.sql＋loot.sql）：node tools/test-dg-unlock.mjs
//   四個章節 × 三個難度都能開；解鎖順序＝困難以上要先過前一個難度、下一章要先過上一章的普通；不存在的副本與難度不開；
//   沒開場的不留場次；訪客和一般帳號相同；通關才會解鎖（陣亡、撤退不算）。2026-12-29 補：原本只有各章節上線當時的演練檔驗過，之後沒有測試保護
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
const { db, rpc, user, anon } = await boot(), CFG = globalThis.OL_LOOT.CFG, CL = 'prod.400.0'
let n = 0, fail = 0
const ok = (c, m, x) => { n++; if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const one = async (q, a) => (await db.query(q, a)).rows[0]
const call = async (u, f, a = {}) => { const r = await rpc(u, f, a, CL); return r.status !== 200 ? { _err: r.status, ...r.body } : r.body }
const init = async (u) => { await call(u, 'account_bootstrap'); await call(u, 'save_put', { p_data: { ep: 1, cls: 'knight', gold: 0, bag: Array(CFG.bag).fill(null), eq: {}, box: [], wh: [], uid: 900, gift: {}, meta: {}, job: {} }, p_rev: 0 }); return u }
const start = (u, dg, df) => call(u, 'run_start', { p_dungeon: dg, p_diff: df, p_cls: 'knight' })
const forget = (u) => db.query(`update public.runs set started_at = started_at - interval '1 hour' where user_id = $1`, [u]) // 10 分鐘最多開 12 場的限制不是這支要測的
const play = async (u, dg, df, end) => {
    const r = await start(u, dg, df); if (!r.ok) return r
    await db.query(`update public.runs set started_at = now() - interval '400 seconds' where id = $1`, [r.run])
    if (end === 'win') { const l = await call(u, 'run_drop', { p_run: r.run, p_src: 'lord' }); if (!l.ok) return l }
    const s = await call(u, 'run_settle', { p_run: r.run, p_rev: (await one('select rev from public.saves where user_id = $1', [u])).rev, p_t: 400, p_gold: 0, p_kills: 10, p_won: end === 'win', p_hp50: false, p_king: false, p_first: false, p_end: end })
    await forget(u); return s
}
const ORDER = ['goblin', 'crypt', 'castle', 'forge']
ok(CFG.lock === true && Object.keys(CFG.dg).join() === ORDER.join() && ORDER.every((d) => CFG.dg[d].nd === 3), '四個章節、各三個難度，解鎖檢查開啟', Object.keys(CFG.dg))
ok(ORDER.every((d, i) => CFG.dg[d].need === (i ? ORDER[i - 1] : undefined)), '每一章都要先過上一章（第一章不用）')

const open = async (u) => { const o = []; for (const d of ORDER) for (let f = 0; f < 3; f++) { const r = await start(u, d, f); if (r.ok) o.push(d + f); else if (r.reason !== 'locked') o.push(d + f + ':' + (r.reason || r._err)) } await forget(u); return o.join(' ') }
for (const [who, u] of [['一般帳號', await init(await user('lock1@x'))], ['訪客', await init(await anon())]]) {
    let want = ['goblin0']
    ok(await open(u) === want.join(' '), `${who}：新角色只能開第一章普通`, await open(u))
    const c0 = +(await one('select count(*)::int n from public.runs where user_id = $1', [u])).n; await start(u, 'forge', 2)
    ok(+(await one('select count(*)::int n from public.runs where user_id = $1', [u])).n === c0, `${who}：沒解鎖的不會留下場次`)
    for (const e of ['dead', 'retreat']) { const r = await play(u, 'goblin', 0, e); ok(r.ok && await open(u) === want.join(' '), `${who}：${e === 'dead' ? '陣亡' : '撤退'}不會解鎖下一關`, r) }
    // 普通一路打到第四章，再逐一打困難、地獄
    const steps = [...ORDER.map((d) => [d, 0]), ...ORDER.flatMap((d) => [[d, 1], [d, 2]])], can = new Set(want)
    for (const [d, f] of steps) {
        const r = await play(u, d, f, 'win'); if (f < 2) can.add(d + (f + 1)); if (f === 0 && ORDER[ORDER.indexOf(d) + 1]) can.add(ORDER[ORDER.indexOf(d) + 1] + 0)
        want = ORDER.flatMap((x) => [0, 1, 2].map((y) => x + y)).filter((x) => can.has(x)); const now = await open(u)
        ok(r.ok && r.sum && r.sum.won && now === want.join(' '), `${who}：通關 ${d}@${f} → 可以開的共 ${want.length} 個`, [r.reason || r.sum, now])
    }
    ok(want.length === 12, `${who}：最後 12 個難度全部開放`)
}
{ const u = await init(await user('lock2@x')); for (const [d, f, m] of [['nope', 0, '不存在的副本'], ['goblin', 3, '不存在的難度'], ['goblin', -1, '負的難度'], ['goblin', null, '沒有給難度']]) { const r = await start(u, d, f); ok(r.ok === false && r.reason === 'dungeon', `${m}：不開場`, r) } }
console.log(`\n${n - fail}/${n} 通過`); process.exit(fail ? 1 : 0)
