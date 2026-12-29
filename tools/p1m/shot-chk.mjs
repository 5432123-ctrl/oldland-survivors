// 八位王追身重擊的畫面：node tools/p1m/shot-chk.mjs <輸出資料夾> [章 0～3] [寬] [高] [埠起點]（只連本機；預設埠 54500 起，每章錯開 3 個，可以四章同時跑）
//   每位王四張：預警（光環還大）、快判定、命中的瞬間、第二段預警。固定住玩家與王的位置，不受其他招式干擾
import fs from 'node:fs'
import { boot, sleep } from '../page-boot.mjs'
import { evaluate } from '../cdp.mjs'
const [out, D = '0', W = '390', H = '844', P0 = '54500'] = process.argv.slice(2), P = +P0 + +D * 3; let kill = () => {}; fs.mkdirSync(out, { recursive: true })
try {
    const b = await boot({ ports: { db: P, web: P + 1, cdp: P + 2 }, touch: true, w: +W, h: +H, limit: 110000 }); kill = b.kill; const c = b.c
    await evaluate(c, `(() => { const g = window.__game, s = g.save; s.dg = s.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id; (s.dg[k] = s.dg[k] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 1; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } g.start(${D}, 2); return 1 })()`)
    await b.until(`window.__game.Gx && !window.__game.Gx.ghost && ['play', 'levelup'].includes(window.__game.gstate)`, 60000); await sleep(1500)
    await evaluate(c, `(() => { const s = document.createElement('style'); s.textContent = '#gtoast,#toast,#banner,#tip,#tiptoast,.gtip{display:none!important}'; document.head.appendChild(s); return [...document.querySelectorAll('body *')].filter((e) => e.children.length === 0 && /強力攻擊的預警/.test(e.textContent)).map((e) => { let q = e; while (q && !q.id) q = q.parentElement; if (q) q.style.setProperty('display', 'none', 'important'); return q && q.id }).join() })()`).then((r) => console.log('藏掉', r))
    for (const tier of [1, 2]) {
        const k = await evaluate(c, `(() => { const g = window.__game, G = g.Gx; g.setState('play'); document.querySelectorAll('.modal,.pop').forEach((e) => e.classList.add('hidden')); G.arena = false; G.boss = null; G.enemies.length = 0; G.bodies = []; G.evIdx = 1e9; g.spawnBoss(${tier}); return G.boss.bk })()`)
        for (const [n, t] of [['1預警', 0.2], ['2快判定', 0.58], ['3命中', 0.86], ['4第二段', 1.35]]) {
            const r = await evaluate(c, `(() => { const g = window.__game, G = g.Gx, e = G.boss, p = G.p; g.setState('play'); G.telegraphs.length = G.pending.length = G.eshots.length = G.fx.length = 0; G.spawnAcc = -1e9; for (const q of [...G.enemies]) if (q !== e) G.enemies.splice(G.enemies.indexOf(q), 1)
                e.x = p.x + 105; e.y = p.y - 95; e.stun = 0; e.sg = null; e.z = 0; e.act = e.cast = null; for (const m of [e.mb, e.fk, e.fg]) if (m) m.act = null; e.state = 'chase'; e.ckT = 0.01; for (let i = 0; i < ${Math.round(t * 60)}; i++) { p.hp = p.maxHp = 9999; p.dead = 0; G.weapons = {}; e.hp = e.maxHp; g.update(1 / 60) } g.setState('hold'); return [G.telegraphs.length, G.fx.length, G.eshots.length, !!e.sg] })()`)
            await sleep(350); const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }); fs.writeFileSync(`${out}/${k}-${n}.jpg`, Buffer.from(s.data, 'base64')); console.log(k, n, JSON.stringify(r))
        }
    }
} catch (e) { console.error(e) } finally { kill() }
setTimeout(() => process.exit(0), 300)
