// 追身重擊原型的手機畫面：node tools/p1m/shot-chk.mjs <輸出資料夾>（埠 54516 起，只連本機）
import fs from 'node:fs'
import { boot, sleep } from '../page-boot.mjs'
import { evaluate } from '../cdp.mjs'
const out = process.argv[2]; let kill = () => {}
try {
    const b = await boot({ ports: { db: 54516, web: 54517, cdp: 54518 }, touch: true, w: 390, h: 844, limit: 90000 }); kill = b.kill; const c = b.c
    await evaluate(c, `(() => { const g = window.__game, s = g.save; s.dg = s.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id; (s.dg[k] = s.dg[k] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 1; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } g.start(0, 2) })()`)
    await b.until(`window.__game.Gx && !window.__game.Gx.ghost && ['play', 'levelup'].includes(window.__game.gstate)`, 40000); await sleep(1500)
    for (const [n, t] of [['預警剛出現', 0.12], ['快爆發', 0.5]]) {
        console.log(await evaluate(c, `(() => { const g = window.__game, G = g.Gx; g.setState('play'); g.BK.chk.on = true; if (!G.boss) g.spawnBoss(2); const e = G.boss; for (const q of [...G.enemies]) if (q !== e) G.enemies.splice(G.enemies.indexOf(q), 1); G.evIdx = 1e9; G.p.hp = G.p.maxHp = 1e6; G.telegraphs.length = 0; G.pending.length = 0; e.act = null; e.gcd = 9; for (const k in e.cds) e.cds[k] = 99; e.x = G.p.x + 120; e.y = G.p.y - 130; e.ckT = 0; let i = 0; for (; i < 400 && !G.telegraphs.some((t) => t.chk && t.t >= ${t}); i++) g.update(1 / 60); const T = G.telegraphs.find((t) => t.chk); g.setState('hold'); return JSON.stringify([i, T && [T.R, T.life, +T.t.toFixed(2)]]) })()`))
        await sleep(400); const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 78 }); fs.writeFileSync(`${out}/追身重擊-390x844-${n}.jpg`, Buffer.from(s.data, 'base64'))
    }
} catch (e) { console.error(e) } finally { kill() }
process.exit(0)
