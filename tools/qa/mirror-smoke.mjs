// 千里魔鏡線上實測：甲手動出征看得到、自動狩獵看不到。node tools/qa/mirror-smoke.mjs [甲 14] [乙 13]。甲會出征第一章兩次、隨即撤退（免費次數不受影響）
import { open, ok, fails } from './lib.mjs'
const [A = 14, B = 13] = process.argv.slice(2), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), P = {}, nm = +A === 14 ? '驗收交易乙' : '驗收交易甲'
try {
    P.b = await open('int', +B); P.a = await open('int', +A); const { a, b } = P
    const row = async () => { await b.ev('(__game.openMirror(), 1)'); await sleep(1500); const t = await b.ev(`document.querySelector('#info').innerText`); return t.includes(nm) }
    const join = (id) => b.ev(`(async () => { try { return await OLAccount.rpc('spec_join', { p_run: '${id}' }) } catch (x) { return { status: x.status, m: String(x.message) } } })()`)
    await a.ev('(__game.start(0, 0), 1)'); ok(await a.until(`__game.gstate === 'play' && !!__game.G.run.id && __game.G.run.hunt !== 1`, 30000), '甲手動出征'); let hit = false; for (let i = 0; i < 16 && !hit; i++) { hit = await row(); if (!hit) await sleep(1500) } ok(hit, '手動戰鬥：魔鏡看得到')
    let id = await a.ev('__game.G.run.id'), r = await join(id); ok(r && r.ok && !!r.k, '手動戰鬥：伺服器准許觀看', { ok: r && r.ok, reason: r && r.reason })
    await a.ev('(__game.enterTown(true), 1)'); await sleep(4000); await a.ev('(__game.HUNT.start(), 1)'); ok(await a.until(`__game.gstate === 'play' && !!__game.G.run.id && __game.G.run.hunt === 1`, 40000), '甲自動狩獵'); await sleep(9000); let seen = false; for (let i = 0; i < 4; i++) { seen = seen || await row(); await sleep(1500) } ok(!seen, '自動狩獵：魔鏡看不到')
    id = await a.ev('__game.G.run.id'); r = await join(id); ok(r && r.ok === false && r.reason === 'hunt' && !r.k, '自動狩獵：伺服器拒絕觀看', r)
    await a.ev(`(__game.HUNT.stop('manual', true), __game.enterTown(true), 1)`); await sleep(4000); ok(!a.errs.length && !b.errs.length, '沒有程式錯誤', [...a.errs, ...b.errs].slice(0, 3))
} catch (e) { ok(false, '中斷', e.stack.slice(0, 400)) } finally { for (const k in P) await P[k].close() }
process.exit(fails() ? 1 : 0)
