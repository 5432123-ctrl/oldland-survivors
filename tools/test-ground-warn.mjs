// 地面攻擊預警的繪製層級：預警外框一定畫在玩家、怪物、王的圖之前（地表之上、角色之下）；大型王擋住預警時會變半透明。
//   node tools/test-ground-warn.mjs [--only goblin|crypt|castle|forge|raid|wb|xmas] [--port <埠位移>] [--shots <資料夾>] [--tt <預警已進行秒數，全長 2 秒>] [--mobs <圍在玩家身邊的怪數>] [--mobile]
// 只連 localhost（PGlite 記憶體資料庫＋本機伺服器＋無頭瀏覽器）；團本、世界王、活動王用本機假場次，只看畫面，不跑戰鬥。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const ONLY = opt('only', ''), SHOTS = opt('shots', '')
let kill = () => {}, bad = 0; const ok = (v, t) => { console.log((v ? '  ✓ ' : '  ✗ ') + t); if (!v) bad++ }
try {
    const { c, until, kill: k0 } = await boot({ port: +opt('port', 60), limit: 400000 }); kill = k0
    if (argv.includes('--mobile')) { await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true }); await sleep(600) }
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
    const shot = async (n) => { if (!SHOTS) return; const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }); fs.writeFileSync(path.join(SHOTS, n + '.jpg'), Buffer.from(s.data, 'base64')) }
    await evaluate(c, `(() => { const g = window.__game, x = g.WBOSS.dbg.E.ctx
        const css = document.createElement('style'); css.textContent = 'body > *:not(canvas):not(:has(canvas)) { visibility: hidden !important }'; document.head.appendChild(css)
        // 記錄一幀的繪製順序：W＝預警外框（drawTgEdges 專用的兩種線色）、I＝貼圖（大於 40px 高的圖才記）
        window.__trace = () => { const L = [], st = x.stroke, di = x.drawImage
            x.stroke = function (...a) { if (/^rgba\\(255, 2(45, 240|36, 220)/.test(x.strokeStyle)) L.push(['W']); return st.apply(this, a) }
            x.drawImage = function (im, ...a) { const h = a.length > 4 ? a[7] : a[3] || im.height; const m = x.getTransform(); L.push(['I', (im.src || 'canvas').split('/').pop().split('?')[0], a.length > 4 ? a[4] : a[0], h, x.globalAlpha, m.e, m.f]); return di.apply(this, [im, ...a]) }
            try { g.render() } finally { x.stroke = st; x.drawImage = di }
            let w = -1; L.forEach((q, i) => { if (q[0] === 'W') w = i })
            return { w, n: L.length, before: [...new Set(L.slice(0, Math.max(0, w)).filter((q) => q[0] === 'I').map((q) => q[1]))], after: [...new Set(L.slice(w + 1).filter((q) => q[0] === 'I').map((q) => q[1]))], al: Math.min(1, ...L.slice(w + 1).filter((q) => q[0] === 'I' && q[3] > 100).map((q) => q[4])) } }
        window.__shapes = (px, py) => { const G = g.Gx, T = G.telegraphs; T.length = 0; window.__tt = ${+opt('tt', 1.85)}
            const a = (dx, dy, R, o, c = 0) => { const t = g.tgAdd(px + dx, py + dy, R, 2, c, o || null); t.t = window.__tt || 1.85; return t }
            a(0, 0, 120); a(-330, 60, 150, { k: 1, a: 0, w: 0.6 }); a(80, 150, 60, { k: 2, a: 0.25, len: 420, w: 34 }); a(330, -60, 150, { k: 5, ri: 80 }); return T.length }
        return 1 })()`)
    const check = async (name, bossRe) => {
        const r = await evaluate(c, '__trace()')
        const hit = r.before.filter((s) => bossRe.test(s))
        ok(r.w >= 0 && !hit.length && r.after.some((s) => bossRe.test(s)), `${name}：外框畫在角色與王之前（之前的圖 ${r.before.length} 種、之後 ${r.after.length} 種${hit.length ? '；錯：' + hit : ''}）${r.after.some((s) => bossRe.test(s)) ? '' : '　之後的圖：' + r.after.slice(0, 12)}`)
        return r
    }
    const ACT = /^(hero_|drg|xb_|rking|goblin_|crypt_|castle_|forge_|.*(king|boss|lich|giant)-)/i
    const DG = await evaluate(c, `window.__game.DUNGEONS.map((d, i) => [i, d.id])`)
    for (const [i, id] of DG) {
        if (ONLY && id !== ONLY) continue
        for (const df of [0, 2]) {
            await evaluate(c, `(() => { const g = window.__game; g.setState('town'); for (const d of g.DUNGEONS) { (g.save.dg[d.id] = g.save.dg[d.id] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 7; if (g.ACCT.firsts) for (const k of [0, 1, 2]) g.ACCT.firsts.add(d.id + '@' + k) } g.start(${i}, ${df}); return 1 })()`)
            await until(`window.__game.Gx && !window.__game.Gx.ghost && window.__game.Gx.dg.id === '${id}' && ['play', 'levelup'].includes(window.__game.gstate)`, 40000); await sleep(1200)
            await evaluate(c, `(() => { const g = window.__game, G = g.Gx; g.setState('play'); G.enemies.length = 0; G.fx.length = 0; G.pending.length = 0; G.p.x = 0; G.p.y = 0; g.spawnBoss(2); const e = G.boss; e.x = e.hx = 170; e.y = e.hy = 150; e.z = 0; e.act = null; e.state = 'chase'
                const n = ({ goblin: 'goblin', crypt: 'skel', castle: 'kfoot', forge: 'fraid' })[G.dg.id]; for (const k of [[-60, 25], [45, 50], [-300, 70], [-230, 90], [300, -100], [-20, -60]]) try { const m = g.spawnEnemy(n, { at: k }); m.x = k[0]; m.y = k[1] } catch (_) {}
                for (let k = 0; k < ${+opt('mobs', 0)}; k++) { const a = k * 2.399963, r = 26 + 17 * Math.sqrt(k), m = g.spawnEnemy(n, { at: [0, 0] }); m.x = Math.cos(a) * r; m.y = Math.sin(a) * r * 0.75 }
                __shapes(0, 0); G.t = ${df ? 560 : 60}; g.setState('hold'); return 1 })()`)
            const r = await check(`${id}・難度 ${df}`, ACT)
            if (opt('dump', '')) console.log(JSON.stringify(r))
            await evaluate(c, `(() => { for (let i = 0; i < 30; i++) { const t = performance.now(); while (performance.now() - t < 20); window.__game.render() } return 1 })()`)
            await shot(`${id}-${df}`)
        }
    }
    // 團本、世界王、活動王：塞一份假場次直接擺出戰場（不連中繼）
    const settle = () => evaluate(c, `(() => { for (let i = 0; i < 25; i++) { const t = performance.now(); while (performance.now() - t < 20); window.__game.render() } return 1 })()`)
    const town = async () => { await evaluate(c, `window.__game.setState('town') || window.__game.enterTown() || 1`); await sleep(1500) }
    if (!ONLY || ONLY === 'raid') {
        await town(); await evaluate(c, `(async () => { const g = window.__game; await g.RAID.dbg.enter({ id: 'x', boss: 'gobking', key: 'k'.repeat(32), me: 0, el: 0, mem: [{ s: 0, n: '甲', c: 'knight', me: 1 }, { s: 1, n: '乙', c: 'mage' }] }); return 1 })()`)
        await until(`window.__game.Gx && window.__game.Gx.raid && window.__game.RAID.B`, 40000); await sleep(800)
        await evaluate(c, `(() => { const g = window.__game, G = g.Gx; g.setState('hold'); G.p.x = 0; G.p.y = 0; const e = G.boss; e.x = e.tx = 170; e.y = e.ty = 150; __shapes(0, 0); return 1 })()`)
        await check('團本・哥布林王', ACT); await settle(); await shot('raid'); await evaluate(c, `window.__game.RAID.stop() || 1`)
    }
    const wbNext = (xm) => `{ id: 'x', slot: 0, key: 'ab'.repeat(16), tin: 'a', tout: 'b', anchor: 'cd'.repeat(16), t0: Date.now() - 400000, gather: 300, intro: 25, now: Date.now()${xm ? ', xm: 1' : ''} }`
    for (const k of ['wb', 'xmas']) { if (ONLY && ONLY !== k) continue
        const X = k === 'xmas'
        await town(); await evaluate(c, `(async () => { const g = window.__game, w = g.WBOSS, E = w.dbg.E; await w.art(); ${X ? "if (w.xm) await w.xm.art();" : ''} await E.loadSet(E.wbSet()); w.W.next = ${wbNext(X)}; window.__go = E.wbGo(); return window.__go })()`)
        await until(`window.__game.Gx && window.__game.Gx.wb`, 40000); await sleep(800)
        const S = (o) => `(() => { const g = window.__game, G = g.Gx, w = g.WBOSS, M = ${X ? 'w.xm' : 'w'}, B = M.B; g.setState('hold'); M.dbg.take(Object.assign({ q: (B.S ? B.S.q : 0) + 1, t: B.t, st: 3, hp: 8e5, mx: 1e6, ht: 0, m: '', ev: [], pl: [], pt: [1000, 1000, 1000], bz: [40, 0, 100, 0], bn: 3, bl: [0, 0, 0, 0], b: [170, 150, 4, 0, 0, 1] }, ${o})); g.setState('play'); G.p.x = 0; G.p.y = 0; for (let i = 0; i < 90; i++) { M.tick(1 / 60) } G.p.x = 0; G.p.y = 0; __shapes(0, 0); g.setState('hold'); return { st: B.st, ents: (B.ents || []).length, ent: !!B.ent } })()`
        console.log(JSON.stringify(await evaluate(c, S('{}'))))
        await check(X ? '活動王・黑化聖誕老人' : '世界王・古龍', ACT); await settle(); await shot(k)
        if (!X) { await evaluate(c, `(() => { const g = window.__game, B = g.WBOSS.B; B.R = 620; B.S.m = 'a'; B.breath = { x: 170, y: 150, t0: B.t + 0.6, warn: 1.8, dur: 4, a0: 2.4, a1: 2.4 + 6.28, w: 0.6, R: 420, spin: 1, resT: 0 }; g.Gx.telegraphs.length = 1; return 1 })()`); await settle(); await shot('wb-spin') }
        await evaluate(c, `window.__game.WBOSS.stop() || 1`)
    }
    console.log(bad ? `失敗 ${bad} 項` : '全部通過')
} catch (e) { console.error(e); bad++ } finally { kill() }
process.exit(bad ? 1 : 0)
