// 魂魄戰鬥原型（PLAN-011，哥布林霸王）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-soulc.mjs [--port 位移] [--shots 資料夾] [--only rule|sim|lab] [--runs 職業:難度,…]
// rule：靈體會追擊與出招、不產生預警、傷害不暴擊也不觸發主人的命中效果、共鳴跟著能量技、低耗能模式照打、團本／競技場／世界王／傳奇變身不動作
// sim ：用 tools/sim-battle-page.js 的機器人跑完整場（演習場次，不擲掉落），量魂魄占主人輸出的比例（整場／終局王戰）
// 沒涵蓋：真人手感、手機實機、觀戰端的畫面
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 140), SHOTS = opt('shots', ''), ONLY = opt('only', ''), on = (k) => !ONLY || ONLY === k, RUNS = opt('runs', 'knight:1,knight:2')
let kill = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: +opt('limit', 900000) }); kill = k0
    const ev = (x) => evaluate(c, x)
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    await ev(`(async () => { const g = window.__game; window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); await import('/tools/sim-battle-page.js'); return 1 })()`)
    if (on('rule')) {
        console.log('規則')
        await ev(`(() => { const g = window.__game; g.start(0, 0); return 1 })()`); await until(`window.__game.gstate === 'play'`, 40000)
        // 測試場：演習場次（不開伺服器場次）、把自然生怪停掉、主人不會死
        await ev(`(() => { const g = window.__game, G = g.G; G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.demo = true; G.dmv = [0, 0, 0]; G.enemies.length = 0; G.p.maxHp = G.p.hp = 1e7; g.nfBegin('glord'); g.setState('play')
            window.mob = (type, dx, dy, o) => { const e = g.spawnEnemy(type, Object.assign({ at: [G.p.x + dx, G.p.y + dy] }, o)); e.hp = e.maxHp = 1e6; e.freeze = 1e6; return e } // 凍住的木樁：不會動、不會出招
            window.T = () => { const S = G.nf.c; return S ? { x: Math.round(S.x), y: Math.round(S.y), act: S.act ? S.act.k : '', n: S.n.slice(), dmg: S.dmg, g: +S.g.toFixed(2) } : null }
            return 1 })()`)
        let a = await ev(`(() => { const g = window.__game, G = g.G; G.weapons = {}; mob('goblin', 240, 0); mob('goblin', 262, 14); mob('goblin', 250, -16); mob('goblin', 232, 20); g.step(4, 1 / 30); const tg0 = G.telegraphs.length; let tgMax = 0, crit = 0
            for (let i = 0; i < 600; i++) { g.update(1 / 30); tgMax = Math.max(tgMax, G.telegraphs.length); for (const n of G.nums) if (String(n.txt).includes('!')) crit++ }
            return { t: T(), tg0, tgMax, crit, far: Math.hypot(G.nf.c.x - G.p.x, G.nf.c.y - G.p.y), hpMin: Math.min(...G.enemies.map((e) => e.hp)), ph: G.p.hp, kx: G.enemies.some((e) => e.kx || e.ky) } })()`)
        ok(a.t && a.t.dmg > 0 && a.far > 120, '靈體離開主人身邊追擊敵人並造成傷害', a); ok(a.t.n[0] > 5 && a.t.n[1] >= 1 && a.t.n[2] >= 1, '20 秒內有魂擊、橫掃、躍擊', a.t.n); ok(a.tgMax === 0, '任何招式都不產生預警', a.tgMax); ok(a.ph === 1e7, '主人沒有因此受傷')
        await shot('fight')
        // 傷害：不暴擊、不吃主人的命中效果；也不再乘主人的加成（傷害已照主人的實際輸出換算）
        a = await ev(`(() => { const g = window.__game, G = g.G, C = g.SOULC.glord; G.st.crit = 1; G.gfx.bolt = 1; G.buffs.b_exec = 3; const fx0 = G.fx.filter((f) => f.key === 'lightning').length; const e = G.enemies[0], S = G.nf.c; const out = []
            for (let i = 0; i < 40; i++) { const h = e.hp; G.soulSrc = 1; g.hitEnemy(e, 200, 1, 0, 0, '#fff'); out.push(h - e.hp) }
            g.step(1, 1 / 30); const base = 200; const h1 = e.hp; g.hitEnemy(e, 10, 1, 0, 0); const own = h1 - e.hp
            const r = { lo: Math.min(...out), hi: Math.max(...out), base: +base.toFixed(2), crit: G.hitCrit, own, bolt: G.fx.filter((f) => f.key === 'lightning').length - fx0, src: G.soulSrc }; G.st.crit = 0; G.gfx.bolt = 0; G.buffs.b_exec = 0; return r })()`)
        ok(a.lo >= Math.max(1, Math.round(a.base * 0.9) - 1) && a.hi <= Math.round(a.base * 1.1) + 1, '傷害在給定值 ±10% 內（暴擊率 100% 也不暴擊）', a); ok(a.crit === 1 && a.own > 10, '主人自己的攻擊照常暴擊', a); ok(a.src === 0, '來源標記用完即清')
        // 共鳴：真的施放能量技
        a = await ev(`(() => { const g = window.__game, G = g.G; const n0 = G.ovN | 0, r0 = G.nf.c.n[3]; G.weapons = { [G.C.start]: 1 }; let seen = '', gmax = 1, sh = 0
            g.whirl(); g.update(1 / 30)
            for (let i = 0; i < 60; i++) { g.update(1 / 30); const S = G.nf.c; if (S.act && S.act.k === 'reso') seen = 'reso'; gmax = Math.max(gmax, S.g) }
            return { ov: (G.ovN | 0) - n0, reso: G.nf.c.n[3] - r0, seen, gmax, tg: G.telegraphs.length } })()`)
        ok(a.ov >= 1 && a.reso === a.ov && a.seen === 'reso' && a.gmax > 1.5, '主人施放能量技 → 靈體放大共鳴一次', a)
        await ev(`(() => { const g = window.__game, G = g.G; G.ovN++; for (let i = 0; i < 14; i++) g.update(1 / 30); return 1 })()`); await sleep(400); await shot('reso')
        // 低耗能（不畫圖）照打；其他模式與傳奇變身不動作
        a = await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; G.weapons = {}; for (let i = 0; i < 120; i++) g.update(1 / 30); const P = [[240, 0], [262, 14], [250, -16], [232, 20]]; const run = (n) => { G.enemies.forEach((e, i) => { e.x = G.p.x + P[i % 4][0]; e.y = G.p.y + P[i % 4][1]; e.kx = e.ky = 0; e.hp = 1e6 }); S.x = G.p.x; S.y = G.p.y; S.act = null; S.cdA = 1; S.cdS = 4; S.cdJ = 7; S.tgT = 0; const d0 = S.dmg; for (let i = 0; i < n; i++) g.update(1 / 30); return S.dmg - d0 }
            const norm = run(600); g.LOWP.q = true; const low = run(600); g.LOWP.q = false; const o = { norm, low }
            for (const k of ['raid', 'pvp', 'wb']) { G[k] = k === 'raid' ? null : true; if (k === 'raid') { o[k] = -1; continue } const n0 = S.n.join(); const x = S.x; o[k] = 0; const d0 = S.dmg; try { for (let i = 0; i < 90; i++) g.soulcTick(1 / 30) } catch (e) { o[k] = String(e) } o[k] = o[k] || S.dmg - d0; G[k] = undefined }
            G.tf = { t: 9 }; const d1 = S.dmg; for (let i = 0; i < 90; i++) g.soulcTick(1 / 30); o.tf = S.dmg - d1; o.vis = g.soulcVis(); G.tf = null
            g.SOULC.off = true; const d2 = S.dmg; for (let i = 0; i < 90; i++) g.soulcTick(1 / 30); o.off = S.dmg - d2; g.SOULC.off = false; return o })()`)
        ok(a.norm > 0 && a.low > a.norm * 0.6 && a.low < a.norm * 1.6, '低耗能模式（不畫圖）魂魄傷害相近', a); ok(a.pvp === 0 && a.wb === 0 && a.tf === 0 && a.off === 0, '競技場、世界王、傳奇變身、關閉開關時不動作', a)
        if (SHOTS) { // 畫面：真的怪群（不是木樁），停在各招式出手後的瞬間（放大 2 倍截主人附近）
            const zoom = async (n) => { await sleep(350); const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 250, y: 90, width: 600, height: 400, scale: 2 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
            await ev(`(() => { const g = window.__game, G = g.G; G.demo = false; G.t = 30; G.p.pl = 20; G.weapons = {}; document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.remove())
                window.pack = (cd) => { G.enemies.length = 0; G.gems.length = 0; for (let i = 0; i < 14; i++) { const a = i * 0.9, e = g.spawnEnemy(i % 5 ? 'goblin' : 'warrior', { at: [G.p.x + 190 + Math.cos(a) * (40 + (i % 4) * 22), G.p.y - 10 + Math.sin(a) * (30 + (i % 3) * 20)] }); e.hp = e.maxHp = 4000 } const S = G.nf.c; S.act = null; S.x = G.p.x + 60; S.y = G.p.y; S.tgT = 0; S.cdA = cd[0]; S.cdS = cd[1]; S.cdJ = cd[2] }
                window.until = (k, st, t0) => { for (let i = 0; i < 400; i++) { g.update(1 / 30); G.gems.length = 0; G.lvlQueue = 0; const a = G.nf.c.act; if (a && a.k === k && a.st === st && a.t >= t0) return true } return false }
                return 1 })()`)
            for (const [k, st, t0, n, cd] of [['atk', 1, 0.03, 'atk', [0, 9, 9]], ['sweep', 1, 0.06, 'sweep', [9, 0, 9]], ['jump', 0, 0.3, 'jump-air', [9, 9, 0]], ['jump', 1, 0.08, 'jump-land', [9, 9, 0]]]) { ok(await ev(`(pack(${JSON.stringify(cd)}), until('${k}', ${st}, ${t0}))`), '畫面：' + n); await zoom(n) }
            await ev(`(() => { const g = window.__game, G = g.G; pack([9, 9, 9]); for (let i = 0; i < 20; i++) g.update(1 / 30); G.ovT = 0; G.enLock = 0; g.whirl(); return until('reso', 0, 0.35) })()`); await zoom('reso-wind')
            await ev(`until('reso', 1, 0.1)`); await zoom('reso-hit')
            await ev(`(() => { const g = window.__game, G = g.G; G.enemies.length = 0; G.ovT = 0; for (let i = 0; i < 90; i++) g.update(1 / 30); G.enemies.length = 0; g.spawnBoss(2); const b = G.boss; b.x = G.p.x + 250; b.y = G.p.y - 20; for (let i = 0; i < 50; i++) { g.update(1 / 30); G.gems.length = 0 } return 1 })()`); await zoom('vs-lord')
            await ev(`(() => { const g = window.__game, G = g.G; G.enemies.length = 0; G.boss = null; G.telegraphs.length = 0; for (let i = 0; i < 90; i++) g.update(1 / 30); G.enemies.length = 0; for (let i = 0; i < 40; i++) g.update(1 / 30); return 1 })()`); await zoom('idle')
        }
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
        await ev(`(() => { const g = window.__game, G = g.G; G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); return 1 })()`); await sleep(500)
    }
    if (on('sim')) {
        console.log('輸出占比（機器人，演習場次）')
        for (const r of RUNS.split(',')) {
            const [cls, df, dg = '0', gear = 'purple7'] = r.split(':')
            const row = await ev(`simRun({ dg: ${dg}, df: ${df}, cls: '${cls}', gear: '${gear}', skill: 'good', drill: true, pace: 0, soul: 'glord', seed: 7, job: 30 })`)
            console.log('  ' + JSON.stringify({ cls, dg: row.dg, df: row.df, gear, won: row.won, min: row.min, lv: row.lvl, bossSec: row.bossSec, n: row.soulN, soulPct: row.soulPct, clearPct: row.clearPct, lordPct: row.lordPct, lordAll: row.lordAll }))
        }
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
    }
    if (on('lab')) { // 木樁王（tools/sim-ult.js 的 boss 情境：二轉 Lv70、紫裝 +7、20 張卡、能量技自然累積）：魂魄占主人輸出的比例
        console.log('木樁王輸出占比（K=' + await ev('window.__game.SOULC.K') + '）')
        await ev(`import('/tools/sim-ult.js').then(() => 1)`)
        const L = opt('cls', await ev(`Object.keys(window.__game.ADV_KIT).join(',')`)).split(','), out = []
        for (const cls of L) { const r = await ev(`ulab({ cls: '${cls}', scen: 'boss', mode: 'nat', secs: 45, soul: 'glord', gear: '${opt('gear', 'purple7')}' })`); out.push(r.soulPct); console.log('  ' + JSON.stringify({ cls, dps: r.dps, soulDps: r.soulDps, soulPct: r.soulPct, casts: r.casts, n: r.soulN })) }
        console.log('  平均 ' + (out.reduce((a, b) => a + b, 0) / out.length).toFixed(1) + '%，最低 ' + Math.min(...out) + '%，最高 ' + Math.max(...out) + '%')
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
    }
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `失敗 ${bad} 項` : '全部通過'); process.exit(bad ? 1 : 0)
