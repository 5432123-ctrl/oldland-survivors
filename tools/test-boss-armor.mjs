// 王的霸體回歸測試：連續受擊＋緩速＋擊退時，王的移動與出招要和沒被打時完全一樣；一般怪仍會被緩速；王自己的破綻（stun）仍會讓牠停下來。
//   node tools/test-boss-armor.mjs [--only goblin|crypt|castle|forge] [--port <埠位移，平行跑時錯開>] [--game <另一份 game.js>] [--shots <資料夾>]
// 只連 localhost（PGlite 記憶體資料庫＋本機伺服器＋無頭瀏覽器）；帳號是本機訪客，結束就消失。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const ONLY = opt('only', ''), SHOTS = opt('shots', ''), GAME = opt('game', path.join(ROOT, 'src/game.js'))
let kill = () => {}
let bad = 0; const ok = (v, t) => { console.log((v ? '  ✓ ' : '  ✗ ') + t); if (!v) bad++ }
try {
    const { c, until, kill: k0 } = await boot({ port: +opt('port', 0), files: { 'game.js': GAME } }); kill = k0
    await evaluate(c, `(() => { const g = window.__game
        const mul = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
        // 固定亂數、玩家不動也不出手；mode 1＝每幀命中（擊退 400）＋緩速；攻擊方用另一條亂數，不影響王的決策
        window.__run = (tier, mode, sec, type) => { const G = g.Gx, real = Math.random, sq = mul(7), atk = mul(99); let rv = sq(); const sim = () => rv // 同一幀的亂數固定：受擊特效多用幾次亂數，也不會改變王的決策
           
            G.enemies.length = 0; G.telegraphs.length = 0; G.pending.length = 0; G.eshots.length = 0; G.fx.length = 0; G.graves = []; G.weapons = {}; G.t = 100; G.boss = null; G.evIdx = 1e9; G.bodies = []; G.k3s = G.k3t = G.k3b = null // 第三章的觀察與王令：每一輪都從頭開始
            G.p.x = 0; G.p.y = 0; G.p.dead = false; Math.random = sim; const tr = []; let stun = 0
            try { let e; if (type) e = g.spawnEnemy(type, { at: [420, 0] }); else { g.spawnBoss(tier); e = G.boss } e.id = 1000; e.x = e.hx = G.p.x + 420; e.y = e.hy = G.p.y; const hp = e.hp
                for (let i = 0; i < sec * 60; i++) { G.p.hp = G.p.maxHp = 1e9; G.weapons = {}; G.lvlQueue = 0
                    if (mode) { Math.random = atk; e.slow = 3; g.hitEnemy(e, 1, -1, 0, 400); e.hp = hp; if (e.m) e.m.dmT = 0; if (e.mb) e.mb.dmT = 0; if (e.fk) e.fk.dmT = 0; Math.random = sim }
                    rv = sq(); for (let k = G.enemies.length - 1; k >= 0; k--) if (G.enemies[k] !== e) G.enemies.splice(k, 1)
                    g.setState('play'); g.update(1 / 60); if (e.stun > 0) stun++; tr.push([+(e.x - G.p.x).toFixed(1), +(e.y - G.p.y).toFixed(1), e.state || '', (e.act && e.act.k) || (e.cast && e.cast.k) || (e.mb && e.mb.act && e.mb.act.k) || (e.fk && e.fk.act && e.fk.act.k) || (e.fg && e.fg.act && e.fg.act.k) || '']) }
                window.__e = e } finally { Math.random = real }
            return { tr, stun, st: g.state } }
        return 1 })()`)
    const DG = await evaluate(c, `window.__game.DUNGEONS.map((d, i) => [i, d.id, d.king, d.lord])`)
    for (const [i, id, king, lord] of DG) {
        if (ONLY && id !== ONLY) continue
        await evaluate(c, `(() => { const g = window.__game; g.setState('town'); for (const d of g.DUNGEONS) { (g.save.dg[d.id] = g.save.dg[d.id] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 1; if (g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@0') } g.start(${i}, 0); return 1 })()`)
        await until(`window.__game.Gx && !window.__game.Gx.ghost && window.__game.Gx.dg.id === '${id}' && ['play', 'levelup'].includes(window.__game.gstate)`, 40000); await sleep(1500)
        await evaluate(c, `window.__game.setState('hold')`).catch(() => {})
        for (const tier of [1, 2]) {
            const r = await evaluate(c, `(() => { const g = window.__game; g.setState('play'); const a = __run(${tier}, 0, 30), b = __run(${tier}, 1, 30); g.setState('hold')
                let dv = -1; for (let i = 0; i < a.tr.length; i++) if (Math.hypot(a.tr[i][0] - b.tr[i][0], a.tr[i][1] - b.tr[i][1]) > 1 || a.tr[i][2] !== b.tr[i][2] || a.tr[i][3] !== b.tr[i][3]) { dv = i; break }
                const path = (t) => { let s = 0; for (let i = 1; i < 60; i++) s += Math.hypot(t[i][0] - t[i - 1][0], t[i][1] - t[i - 1][1]); return Math.round(s) }
                return { r: +window.__e.r.toFixed(1), cr: +(window.__e.cr || 0).toFixed(1), sc: window.__e.scale, dv, da: dv < 0 ? '' : JSON.stringify([a.tr[dv], b.tr[dv], a.tr[dv+1], b.tr[dv+1]]), a1: path(a.tr), b1: path(b.tr), acts: [...new Set(b.tr.map((x) => x[3]).filter(Boolean))] } })()`)
            if (opt('dump', '')) console.log(await evaluate(c, `(() => { const g = window.__game; g.setState('play'); const q = __run(${tier}, 0, 1); g.setState('hold'); return JSON.stringify(q.tr.slice(0, 20)) + ' p=' + [g.Gx.p.x, g.Gx.p.y] })()`))
            ok(r.dv < 0, `${id} ${tier === 1 ? king || 'king' : lord || 'king'}：被連打＋緩速 30 秒與沒被打一致（第一秒移動 ${r.a1} → ${r.b1} px；體型 ×${r.sc}、受擊半徑 ${r.r}、碰撞 ${r.cr}；出招 ${r.acts.join('、') || '（重擊）'}${r.dv < 0 ? '' : `；第 ${(r.dv / 60).toFixed(2)} 秒開始不同 ${r.da}`}）`)
        }
        if (SHOTS) for (const [n, set] of [['wind', "e.state='wind';e.windLen=1;e.stT=0.7;e.stun=0;e.hurt=0.14;e.at=5;e.hfA=4.95"], ['atk', "e.state='wind';e.windLen=1;e.stT=0.7;e.stun=0;e.hurt=0.14;e.at=5;e.hfA=4.8"], ['stun', "e.state='chase';e.stun=2;e.hurt=0.14"]]) {
            await evaluate(c, `(() => { const g = window.__game, e = window.__e; e.x = g.Gx.p.x + 130; e.y = g.Gx.p.y; e.z = 0; e.dir = 0; e.act = null; g.Gx.telegraphs.length = 0; g.Gx.fx.length = 0; ${set}; const css = document.createElement('style'); css.textContent = 'body > *:not(canvas):not(:has(canvas)) { visibility: hidden !important }'; document.head.appendChild(css); if (g.Gx.say) g.Gx.say = null; g.render(); return (e.hfA !== undefined) + ' ' + (e.at - e.hfA).toFixed(3) + ' ' + g.gstate })()`).then((v) => opt('dump', '') && console.log(id, n, v))
            const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(SHOTS, `${id}-${n}.jpg`), Buffer.from(s.data, 'base64'))
        }
    }
    if (!ONLY || ONLY === 'forge') {
    const m = await evaluate(c, `(() => { const g = window.__game; g.setState('play'); const G = g.Gx, e = g.spawnEnemy('fraid', { at: [G.p.x + 400, G.p.y] }), q = (s) => { e.x = e.hx = G.p.x + 400; e.y = e.hy = G.p.y; e.lg = 0; e.lgCd = 9; e.kx = e.ky = 0; e.slow = s; const x = e.x; for (let k = 0; k < 20; k++) g.update(1 / 60); return Math.abs(e.x - x) }; const a = q(0), b = q(3); g.setState('hold'); return [a, b] })()`)
    ok(m[1] < m[0] * 0.7, `一般怪仍會被緩速（${m[0].toFixed(1)} → ${m[1].toFixed(1)} px）`)
    const s = await evaluate(c, `(() => { const g = window.__game; g.setState('play'); __run(2, 0, 1); const e = window.__e; e.fg.act = null; e.stun = 1; const x = e.x, y = e.y; for (let k = 0; k < 50; k++) g.update(1 / 60); const d = Math.hypot(e.x - x, e.y - y); for (let k = 0; k < 20; k++) g.update(1 / 60); g.setState('hold'); return [d, e.stun] })()`)
    ok(s[0] < 1 && s[1] <= 0, `王自己的破綻仍會停住，時間到恢復（位移 ${s[0].toFixed(1)} px）`)
    }
    console.log(bad ? `失敗 ${bad} 項` : '全部通過')
} catch (e) { console.error(e); bad++ } finally { kill() }
process.exit(bad ? 1 : 0)
