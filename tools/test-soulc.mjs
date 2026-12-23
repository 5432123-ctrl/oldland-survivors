// 魂魄附體原型（PLAN-011，哥布林霸王）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-soulc.mjs [--port 位移] [--shots 資料夾] [--only rule|sim|lab] [--runs 職業:難度,…]
// rule：靈體附在主人身上、普攻命中追加靈魂傷害、魂技與共鳴、不產生預警、不暴擊、低耗能模式照打、競技場／世界王／傳奇變身不動作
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
            window.T = () => { const S = G.nf.c; return S ? { x: Math.round(S.x), y: Math.round(S.y), act: S.act ? 1 : 0, n: S.n.slice(), dmg: S.dmg, g: +S.g.toFixed(2) } : null }
            return 1 })()`)
        const NEAR = '[[46, 0], [58, 14], [52, -16], [40, 20]]'
        // 入體儀式（約 2 秒）：鎖定移動、攻擊、衝刺，不會受傷；副本時間照走；結束後恢復
        let a = await ev(`(() => { const g = window.__game, G = g.G, p = G.p; G.weapons = { [G.C.start]: 1 }; for (const [x, y] of ${NEAR}) mob('goblin', x, y); const P = ${NEAR}, put = () => G.enemies.forEach((e, k) => { e.x = p.x + P[k % 4][0]; e.y = p.y + P[k % 4][1]; e.kx = e.ky = 0 })
            g.update(1 / 30); const S = G.nf.c, o = { en0: S.enT, rit0: g.soulRit(), T: g.SOULC.rite.t }, x0 = p.x, t0 = G.t, d0 = G.dmgDealt; G.dmv = [1, 0, 1]; let rs2 = -1
            for (let i = 0; i < 54; i++) { put(); g.update(1 / 30); if (i === 20) { p.dashCd = 0; g.dash(); o.dash = p.dashT > 0; const h = p.hp; g.hurtPlayer(50); o.hurt = h - p.hp } if (rs2 < 0 && S.rs === 2) rs2 = S.enT }
            o.moved = Math.abs(p.x - x0); o.dmg = G.dmgDealt - d0; o.dt = +(G.t - t0).toFixed(2); o.ritMid = g.soulRit(); o.rs2 = +rs2.toFixed(2); o.vis = g.soulcVis()
            for (let i = 0; i < 40; i++) { put(); g.update(1 / 30) } o.ritEnd = g.soulRit(); o.moved2 = Math.abs(p.x - x0); o.dmg2 = G.dmgDealt - d0; o.rs = S.rs; G.dmv = [0, 0, 0]; G.enemies.length = 0; return o })()`)
        ok(a.rit0 && a.ritMid && a.vis && a.T === 2 && a.rs2 > 1 && a.rs2 < 1.3, '入體儀式約 2 秒，融入與震波在中段', a); ok(a.moved === 0 && a.dmg === 0 && a.dash === false && a.hurt === 0, '儀式期間不能移動、攻擊、衝刺，也不會受傷', a); ok(a.dt > 1.75 && a.dt < 1.9, '儀式期間副本時間照走', a.dt); ok(!a.ritEnd && a.rs === 3 && a.moved2 > 30 && a.dmg2 > 0, '儀式結束後恢復移動與攻擊', a)
        a = await ev(`(() => { const g = window.__game, G = g.G; G.weapons = { [G.C.start]: 1 }; for (const [x, y] of ${NEAR}) mob('goblin', x, y); const tg0 = G.telegraphs.length; let tgMax = 0, far = 0, en = 0
            g.update(1 / 30); en = G.nf.c.enT
            const P = ${NEAR}; for (let i = 0; i < 600; i++) { G.enemies.forEach((e, k) => { e.x = G.p.x + P[k % 4][0]; e.y = G.p.y + P[k % 4][1]; e.kx = e.ky = 0 }); g.update(1 / 30); tgMax = Math.max(tgMax, G.telegraphs.length - tg0); far = Math.max(far, Math.hypot(G.nf.c.x - G.p.x, G.nf.c.y - G.p.y)) }
            return { t: T(), en, tgMax, far, ph: G.p.hp, enT: G.nf.c.enT } })()`)
        ok(a.t && a.t.dmg > 0 && a.far === 0, '靈體附在主人身上（不離開）並造成傷害', a); ok(a.t.n[0] > 5 && a.t.n[1] >= 1 && a.t.n[2] >= 1, '20 秒內有靈魂追擊、橫掃、震地', a.t.n); ok(a.tgMax === 0, '任何招式都不產生預警', a.tgMax); ok(a.ph === 1e7, '主人沒有因此受傷')
        await shot('fight')
        // 普攻命中追加：比例＝品質比例（紅 23%）±10%；飛行道具（先出手、後命中）只在命中時追加一次；過期不追加
        a = await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; G.weapons = {}; for (let i = 0; i < 30; i++) g.update(1 / 30); const e = mob('goblin', 300, 0), o = {}
            const hit = () => { const h = e.hp; g.hitEnemy(e, 1000, 0, 0, 0); return [h - e.hp, e.ohD] }
            let r = hit(); o.plain = r[0] - r[1] // 沒有普攻出手：不追加
            g.soulStrike(e, 0); o.now = 0; { const h = e.hp; g.soulStrike(e, 0); } // 同一個時間點剛被打中：立刻追加
            { const h = e.hp; g.hitEnemy(e, 1000, 0, 0, 0); const own = e.ohD; const h2 = e.hp; g.soulStrike(e, 0); o.now = (h2 - e.hp) / own }
            e.smN = 0; g.update(1 / 30); g.soulStrike(e, 0); o.mark = e.smN; r = hit(); o.late = (r[0] - r[1]) / r[1]; r = hit(); o.again = r[0] - r[1]
            g.soulStrike(e, 0); for (let i = 0; i < 60; i++) g.update(1 / 30); r = hit(); o.expired = r[0] - r[1]; o.k = S.pct * g.SOULC.hit; o.src = G.soulSrc; o.sw = S.swT >= 0; return o })()`)
        ok(a.plain === 0 && a.again === 0 && a.expired === 0, '沒有普攻出手、已經追加過、過期：都不追加', a); ok(a.now > a.k * 0.88 && a.now < a.k * 1.12 && a.mark === 1 && a.late > a.k * 0.88 && a.late < a.k * 1.12, '普攻命中追加（品質比例 ±10%）：近戰立刻、飛行道具等命中', a)
        // 魂技傷害：不暴擊、不吃主人的命中效果
        a = await ev(`(() => { const g = window.__game, G = g.G; G.st.crit = 1; G.gfx.bolt = 1; G.buffs.b_exec = 3; const fx0 = G.fx.filter((f) => f.key === 'lightning').length; const e = G.enemies[0]; const out = []
            for (let i = 0; i < 40; i++) { const h = e.hp; G.soulSrc = 1; g.hitEnemy(e, 200, 1, 0, 0, '#fff'); out.push(h - e.hp) }
            const h1 = e.hp; g.hitEnemy(e, 10, 1, 0, 0); const own = h1 - e.hp
            const r = { lo: Math.min(...out), hi: Math.max(...out), base: 200, crit: G.hitCrit, own, src: G.soulSrc }; G.st.crit = 0; G.gfx.bolt = 0; G.buffs.b_exec = 0; return r })()`)
        ok(a.lo >= 179 && a.hi <= 221, '傷害在給定值 ±10% 內（暴擊率 100% 也不暴擊）', a); ok(a.crit === 1 && a.own > 10, '主人自己的攻擊照常暴擊', a); ok(a.src === 0, '來源標記用完即清')
        // 共鳴：真的施放能量技
        a = await ev(`(() => { const g = window.__game, G = g.G; const n0 = G.ovN | 0, r0 = G.nf.c.n[3], d0 = G.nf.c.dmg; G.weapons = { [G.C.start]: 1 }; let seen = 0, gmax = 1, far = 0
            g.whirl(); g.update(1 / 30)
            for (let i = 0; i < 60; i++) { g.update(1 / 30); const S = G.nf.c; if (S.act) seen++; gmax = Math.max(gmax, S.g); far = Math.max(far, Math.hypot(S.x - G.p.x, S.y - G.p.y)) }
            return { ov: (G.ovN | 0) - n0, reso: G.nf.c.n[3] - r0, seen, gmax, far, dmg: G.nf.c.dmg - d0 } })()`)
        ok(a.ov >= 1 && a.reso === a.ov && a.seen > 5 && a.gmax > 1.2 && a.far === 0 && a.dmg > 0, '主人施放能量技 → 靈體放大共鳴一次（不離開主人）', a)
        // 低耗能（不畫圖）照打；其他模式與傳奇變身不動作
        a = await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; G.weapons = { [G.C.start]: 1 }; G.enemies.length = 0; const P = ${NEAR}; for (const [x, y] of P) mob('goblin', x, y)
            const put = () => G.enemies.forEach((e, i) => { e.x = G.p.x + P[i % 4][0]; e.y = G.p.y + P[i % 4][1]; e.kx = e.ky = 0; e.hp = 1e6 }), run = (n) => { S.act = null; S.cdS = 4; S.cdQ = 7; const d0 = S.dmg; for (let i = 0; i < n; i++) { put(); g.update(1 / 30) } return Math.round(S.dmg - d0) }
            run(300); const norm = run(600); g.LOWP.q = true; const low = run(600); g.LOWP.q = false; const o = { norm, low }, e = G.enemies[0]; G.weapons = {}
            const idle = () => { const d0 = S.dmg; for (let i = 0; i < 60; i++) { g.soulcTick(1 / 30); g.soulStrike(e, 0); g.hitEnemy(e, 100, 0, 0, 0) } return S.dmg - d0 }
            for (const k of ['pvp', 'wb']) { G[k] = true; o[k] = idle(); G[k] = undefined }
            G.tf = { t: 9 }; o.tf = idle(); G.tf = null
            g.SOULC.off = true; o.off = idle(); o.vis = g.soulcVis(); g.SOULC.off = false; e.smN = 0; return o })()`)
        ok(a.norm > 0 && a.low > a.norm * 0.6 && a.low < a.norm * 1.6, '低耗能模式（不畫圖）魂魄傷害相近', a); ok(a.pvp === 0 && a.wb === 0 && a.tf === 0 && a.off === 0 && a.vis === false, '競技場、世界王、傳奇變身、關閉開關時不動作', a)
        if (SHOTS) { // 畫面：真的怪群（不是木樁），放大 2 倍截主人附近
            const zoom = async (n) => { await sleep(350); const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 250, y: 90, width: 600, height: 400, scale: 2 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
            await ev(`(() => { const g = window.__game, G = g.G; G.demo = false; G.t = 30; G.p.pl = 20; G.weapons = {}; G.enemies.length = 0; document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.remove())
                window.stepN = (n) => { for (let i = 0; i < n; i++) { g.update(1 / 30); G.gems.length = 0; G.lvlQueue = 0 } return 1 }
                window.pack = (cd) => { G.enemies.length = 0; G.gems.length = 0; for (let i = 0; i < 12; i++) { const a = i * 0.9, e = g.spawnEnemy(i % 5 ? 'goblin' : 'warrior', { at: [G.p.x + 95 + Math.cos(a) * (30 + (i % 4) * 18), G.p.y - 6 + Math.sin(a) * (26 + (i % 3) * 16)] }); e.hp = e.maxHp = 6000; e.freeze = 1e6 } const S = G.nf.c; S.act = null; S.cdS = cd[0]; S.cdQ = cd[1]; G.weapons = { [G.C.start]: 1 } }
                window.untilN = (i, extra) => { const S = G.nf.c, n0 = S.n[i]; for (let k = 0; k < 400; k++) { stepN(1); if (S.n[i] > n0) { stepN(extra); return true } } return false }
                return 1 })()`)
            for (const t of [0.25, 0.6, 0.95, 1.1, 1.2, 1.35, 1.6, 1.85]) { await ev(`(() => { const S = window.__game.G.nf.c; clearInterval(window.__hold); window.__hold = setInterval(() => { S.enT = ${t} }, 3); return 1 })()`); await zoom('rite-' + t) } // 遊戲迴圈照常在跑：把儀式時間釘住再截圖
            await ev(`(clearInterval(window.__hold), stepN(30))`)
            await ev(`stepN(60)`); await zoom('idle')
            for (const [i, extra, n, cd] of [[0, 2, 'strike', [9, 9]], [1, 6, 'sweep', [0, 9]], [2, 8, 'quake', [9, 0]]]) { ok(await ev(`(pack(${JSON.stringify(cd)}), untilN(${i}, ${extra}))`), '畫面：' + n); await zoom(n) }
            await ev(`(() => { const g = window.__game, G = g.G; pack([9, 9]); stepN(20); G.ovT = 0; G.enLock = 0; g.whirl(); stepN(10); return 1 })()`); await zoom('reso-wind')
            await ev(`stepN(7)`); await zoom('reso-hit')
            await ev(`(() => { const g = window.__game, G = g.G; G.enemies.length = 0; G.ovT = 0; stepN(90); G.enemies.length = 0; G.weapons = {}; g.spawnBoss(2); const b = G.boss; b.x = G.p.x + 170; b.y = G.p.y - 20; stepN(110); return G.telegraphs.length })()`); await zoom('vs-lord')
            await ev(`(() => { const g = window.__game, G = g.G; G.enemies.length = 0; G.boss = null; G.telegraphs.length = 0; stepN(60); G.enemies.length = 0; G.p.dir = 4; stepN(5); return 1 })()`); await zoom('idle-up')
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
