// 魂魄附體原型（PLAN-011，哥布林霸王）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-soulc.mjs [--port 位移] [--shots 資料夾] [--only rule|all|hunt|sim|lab|maps|watch|raid] [--runs 職業:難度,…]
// rule：靈體附在主人身上、普攻命中追加靈魂傷害、魂技與共鳴、不產生預警、不暴擊、低耗能模式照打、競技場／世界王／傳奇變身不動作
// sim ：用 tools/sim-battle-page.js 的機器人跑完整場（演習場次，不擲掉落），量魂魄占主人輸出的比例（整場／終局王戰）
// 沒涵蓋：真人手感、手機實機、觀戰端的畫面
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 140), SHOTS = opt('shots', ''), ONLY = opt('only', ''), on = (k) => !ONLY || ONLY.split(',').includes(k), SOUL = opt('soul', 'glord'), RUNS = opt('runs', 'knight:1,knight:2')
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
            const put = () => G.enemies.forEach((e, i) => { e.x = G.p.x + P[i % 4][0]; e.y = G.p.y + P[i % 4][1]; e.kx = e.ky = 0; e.hp = 1e6 }), run = (n) => { S.act = null; S.cd = [4, 7]; const d0 = S.dmg; for (let i = 0; i < n; i++) { put(); g.update(1 / 30) } return Math.round(S.dmg - d0) }
            run(300); const norm = run(600); g.LOWP.q = true; const low = run(600); g.LOWP.q = false; const o = { norm, low }, e = G.enemies[0]; G.weapons = {}
            const idle = () => { const d0 = S.dmg; for (let i = 0; i < 60; i++) { g.soulcTick(1 / 30); g.soulStrike(e, 0); g.hitEnemy(e, 100, 0, 0, 0) } return S.dmg - d0 }
            for (const k of ['pvp']) { G[k] = true; o[k] = idle(); G[k] = undefined }
            G.tf = { t: 9 }; o.tf = idle(); G.tf = null
            g.SOULC.off = true; o.off = idle(); o.vis = g.soulcVis(); g.SOULC.off = false; e.smN = 0; return o })()`)
        ok(a.norm > 0 && a.low > a.norm * 0.6 && a.low < a.norm * 1.6, '低耗能模式（不畫圖）魂魄傷害相近', a); ok(a.pvp === 0 && a.tf === 0 && a.off === 0 && a.vis === false, '競技場（獨立的戰鬥核心）、傳奇變身、關閉開關時不動作', a)
        if (SHOTS) { // 畫面：真的怪群（不是木樁），放大 2 倍截主人附近
            const zoom = async (n) => { await sleep(350); const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 250, y: 90, width: 600, height: 400, scale: 2 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
            await ev(`(() => { const g = window.__game, G = g.G; G.demo = false; G.t = 30; G.p.pl = 20; G.weapons = {}; G.enemies.length = 0; document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.remove())
                window.stepN = (n) => { for (let i = 0; i < n; i++) { g.update(1 / 30); G.gems.length = 0; G.lvlQueue = 0 } return 1 }
                window.pack = (cd) => { G.enemies.length = 0; G.gems.length = 0; for (let i = 0; i < 12; i++) { const a = i * 0.9, e = g.spawnEnemy(i % 5 ? 'goblin' : 'warrior', { at: [G.p.x + 95 + Math.cos(a) * (30 + (i % 4) * 18), G.p.y - 6 + Math.sin(a) * (26 + (i % 3) * 16)] }); e.hp = e.maxHp = 6000; e.freeze = 1e6 } const S = G.nf.c; S.act = null; S.cd = cd.slice(); G.weapons = { [G.C.start]: 1 } }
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
    if (ONLY.split(',').includes('maps')) { // 各章節地圖上的靈體外觀（只截圖，給人看；--shots 必填）：每張地圖 × 每隻魂魄的待機與攻擊
        const n = +opt('maps', 0) || await ev(`window.__game.DUNGEONS.length`), keys = opt('soul', '') ? opt('soul', '').split(',') : await ev(`Object.keys(window.__game.SOULK)`)
        for (let d = 0; d < n; d++) {
            await ev(`(() => { const g = window.__game, save = g.save; save.dg = save.dg || {}; for (const D of g.DUNGEONS) { const r = (save.dg[D.id] = save.dg[D.id] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(D.id + '@0') } if (g.state !== 'town') g.enterTown(); if ('${opt('cls', '')}') g.advtStart('${opt('cls', '')}', 70); g.start(${d}, 0); return 1 })()`); await until(`window.__game.gstate === 'play'`, 60000); console.log('  地圖 ' + d + '＝' + await ev(`window.__game.G.dg.id`))
            await ev(`(() => { const g = window.__game, G = g.G; G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.demo = true; G.dmv = [0, 0, 0]; G.enemies.length = 0; G.p.maxHp = G.p.hp = 1e7; g.setState('play'); document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.remove()); return 1 })()`)
            for (const k of keys) {
                await ev(`(() => { const g = window.__game, G = g.G; G.nf = null; G.enemies.length = 0; G.telegraphs.length = 0; G.fx.length = 0; G.weapons = {}; G.t = 0.1; g.nfBegin('${k}'); return 1 })()`)
                await until(`window.__game.sprOk(window.__game.SOULK['${k}'].spr)`, 20000)
                await ev(`(() => { const g = window.__game, G = g.G; for (let i = 0; i < 3; i++) g.update(1 / 30); const S = G.nf.c; S.enT = 5; S.rs = 3; S.cd = [99, 99]; G.p.dir = ${(d * 3 + keys.indexOf(k)) % 8}; for (let i = 0; i < 20; i++) g.update(1 / 30); G.demo = false; return 1 })()`)
                await sleep(250); const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 400, y: 120, width: 300, height: 300, scale: 1 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'map' + d + '-' + k + '.png'), Buffer.from(r.data, 'base64'))
                if (opt('cls', '')) { // 怒招演出和靈體的前後（--cls 二轉職業）：放能量技，截 3 張
                    await ev(`(() => { const g = window.__game, G = g.G; for (let i = 0; i < 6; i++) { const e = g.spawnEnemy('goblin', { at: [G.p.x + 120 + i * 20, G.p.y + (i % 3 - 1) * 40] }); e.hp = e.maxHp = 1e7; e.freeze = 1e6 } document.querySelectorAll('.banner,#banner').forEach((e) => { e.style.visibility = 'hidden' }); G.ovC = G.ovNeed; G.fury = 1; G.pending.push({ t: 0, fn: g.ADV_KIT['${opt('cls', '')}'].ult }); return 1 })()`)
                    for (let j = 0; j < 3; j++) { await ev(`(() => { const g = window.__game, G = g.G; G.demo = true; for (let i = 0; i < ${j ? 40 : 30}; i++) g.update(1 / 30); G.demo = false; return G.ovT })()`); await sleep(250); const r2 = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 300, y: 40, width: 500, height: 420, scale: 1 } }); fs.writeFileSync(path.join(SHOTS, 'ult' + d + '-' + k + '-' + j + '.png'), Buffer.from(r2.data, 'base64')) }
                    await ev(`(() => { const g = window.__game, G = g.G; G.ovT = 0; G.ovC = 0; G.demo = true; for (let i = 0; i < 60; i++) g.update(1 / 30); return 1 })()`)
                }
                await ev(`window.__game.G.demo = true`)
            }
            ok((await ev('__errs')).length === 0, '地圖 ' + d + '：沒有程式錯誤', await ev('__errs'))
            await ev(`(() => { const g = window.__game, G = g.G; G.nf = null; G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); return 1 })()`); await sleep(600)
        }
    }
    if (ONLY.split(',').includes('raid')) { // 團本：真正的 raid.js 進場流程（raid_soul 的回覆用替身）——主人端有能力與靈魂傷害、封包帶魂魄；再用錄下的封包當隊友重播，隊友端看得到入體與附體
        const low = await ev(`(() => { const g = window.__game; return Object.keys(g.FORMS).find((k) => g.FORMS[k].perm && g.soulQ(k) < 3 && !g.soulcCfg(k)) || '' })()`)
        for (const k of (opt('soul', '') || 'glord,fhunt').split(',').concat(low ? [low] : [])) {
            const hi = k !== low
            await ev(`(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 30000)
            // 主人端
            await ev(`(() => { const g = window.__game, RA = g.RAID; window.__rec = []; window.__rpc = []
                g.TFS.on = true; g.TFS.un.add('${k}'); g.TFS.tw = { sc: 3, dia: 0, gold: 0 }; g.save.set = Object.assign(g.save.set || {}, { soul: '${k}' })
                if (!window.OLAccount.__rpc0) window.OLAccount.__rpc0 = window.OLAccount.rpc; window.OLAccount.rpc = (fn, a) => (fn === 'raid_soul' ? (__rpc.push(a), Promise.resolve({ ok: true, tf: a.p_form, tw: { sc: 2, dia: 0, gold: 0 } })) : window.OLAccount.__rpc0(fn, a))
                g.NET.c = { online: true, buffered: 0, pub: (t, u8) => { if (/^r\\/.*\\/p$/.test(t)) __rec.push([performance.now(), t, u8]); return true }, sub() { }, unsub() { }, close() { } }
                window.__rm = (me) => ({ id: '00000000-0000-4000-8000-000000000001', key: 'ab'.repeat(32), boss: 'gobking', me, el: 0, mem: [{ s: 0, n: '甲', c: 'knight', me: me === 0 }, { s: 1, n: '乙', c: 'knight', me: me === 1 }] })
                RA.R.at = performance.now(); RA.dbg.enter(__rm(0)); return 1 })()`)
            await until(`window.__game.gstate === 'play' && window.__game.G.raid`, 60000)
            await ev(`(() => { const g = window.__game, RA = g.RAID; window.__h = { rit: 0, vis: 0, hp0: g.G.p.maxHp, nfk: g.G.nf && g.G.nf.k }
                window.__vi = setInterval(() => { const G = g.G, B = RA.B, p = G.p; if (!B) return; p.hp = p.maxHp; if (B.cards) RA.key(0); if (g.soulRit()) __h.rit++; if (g.soulcVis()) __h.vis++
                    if (G.nf && G.nf.c && G.nf.c.enT > 9 && !window.__ov) { window.__ov = 1; G.ovC = G.ovNeed; G.fury = 1; G.pending.push({ t: 0, fn: g.whirl }) }
                    const e = B.boss0; if (e && B.S && B.S.ph > 0) { const d = Math.hypot(e.x - p.x, e.y - p.y); G.dmv = d > 60 ? [(e.x - p.x) / d, (e.y - p.y) / d, 1] : [0, 0, 0]; G.demo = false } }, 100); return 1 })()`)
            await sleep(hi ? 30000 : 9000)
            if (SHOTS) await shot('raid-host-' + k)
            const h = await ev(`(() => { const g = window.__game, G = g.G, B = g.RAID.B, S = G.nf && G.nf.c, last = __rec.length ? JSON.parse(__rec[__rec.length - 1][2].slice(16)) : null
                const o = Object.assign({ rpc: __rpc, n: __rec.length, a15: last && last[15], raid: !!G.raid, nf: G.nf && G.nf.k, sn: S && S.n, sdmg: S && Math.round(S.dmg), dc: B && Math.round(B.dc), ph: B && B.S && B.S.ph, ov: __rec.some((r) => { const a = JSON.parse(r[2].slice(16)); return a[15] && a[15][2] === 1 }), hpx: G.nf && G.nf.hpx }, __h)
                clearInterval(__vi); window.__ov = 0; G.dmv = null; G.over = true; g.setState('over'); g.enterTown(true); return o })()`)
            ok(h.raid && h.nf === k && h.rpc.length === 1 && h.rpc[0].p_form === k && h.nfk === k, k + '：進團本時向伺服器登記一次（raid_soul），魂魄入體', h)
            ok(h.n > 30 && Array.isArray(h.a15) && (hi ? h.a15[1] === 200 : h.a15[1] === -1), k + '：位置封包帶魂魄（' + (hi ? '附體' : '不附體：飄在身邊') + '）', h.a15)
            if (hi) { ok(h.rit > 5 && h.vis > 50, k + '：團本開場有入體儀式，之後靈體附體', h); ok(h.ph > 0 && h.sn && h.sn[0] > 3 && h.sdmg > 0 && h.dc > h.sdmg, k + '：靈魂追擊的傷害記進團本的累計傷害（主控端結算）', h); ok(h.sn[3] > 0 && h.ov, k + '：能量技觸發共鳴，封包帶能量技狀態', h) }
            await sleep(600)
            // 隊友端：自己不帶魂魄，重播剛才錄下的封包
            await ev(`(() => { const g = window.__game, RA = g.RAID; g.save.set.soul = ''; window.__rpc = []; g.NET.c = { online: true, buffered: 0, pub: () => true, sub() { }, unsub() { }, close() { } }; RA.R.at = performance.now(); RA.dbg.enter(__rm(1)); return 1 })()`)
            await until(`window.__game.gstate === 'play' && window.__game.G.raid`, 60000)
            await ev(`(() => { const g = window.__game, RA = g.RAID, te = new TextEncoder(), t0 = __rec[0][0], w0 = performance.now(); window.__wi = 0; window.__w = { own: g.G.nf ? 1 : 0, sk: '', rit: 0, vis: 0, sw: 0, act: 0, gm: 1, fxsc: 0, fol: 0, err: '' }
                window.__vi = setInterval(() => { try { const G = g.G, B = RA.B, W = window.__w; if (!B) return; G.p.hp = G.p.maxHp; if (B.cards) RA.key(0)
                    while (__wi < __rec.length && __rec[__wi][0] - t0 <= performance.now() - w0) { const r = __rec[__wi++]; RA.msg(r[1], te.encode(r[2])) }
                    const m = B.mates[0], S = m.sc; W.sk = m.sk || ''; if (S) { if (S.enT < g.SOULC.rite.t) W.rit++; else W.vis++; if (S.sw > 0) W.sw++; if (S.act) W.act++; W.gm = Math.max(W.gm, S.g) } if (m.snf && m.snf.x != null) W.fol++
                    for (const f of G.fx) if (f.mir && f.sc) W.fxsc++ } catch (e) { window.__w.err = String(e && e.stack || e) } }, 16); return 1 })()`)
            for (const [t, n] of hi ? [[1300, 'rite'], [900, 'merge'], [9000, 'fight']] : [[3000, 'follow']]) { await sleep(t); if (SHOTS) await shot('raid-mate-' + k + '-' + n) }
            await sleep(hi ? 17000 : 4000)
            const w = await ev(`(() => { const g = window.__game, G = g.G; clearInterval(__vi); const o = Object.assign({ fed: __wi, seen: !!g.RAID.B.mates[0].seen }, __w); G.over = true; g.setState('over'); g.enterTown(true); g.NET.c = null; window.OLAccount.rpc = window.OLAccount.__rpc0; return o })()`)
            ok(!w.err && w.seen && w.sk === k && w.own === 0, k + '：隊友端認得這位隊員帶的魂魄（自己不帶）', w)
            if (hi) { ok(w.rit > 30 && w.vis > 200, k + '：隊友端看得到入體儀式與附體的靈體', w); ok(w.sw > 5 && w.act > 5 && w.gm > 1.2, k + '：隊友的靈體跟著普攻揮擊、能量技時共鳴放大', w); ok(w.fxsc > 0, k + '：隊友的魂技／共鳴特效是魂魄配色', w) }
            else ok(w.fol > 30 && w.vis === 0, k + '：不附體的魂魄飄在隊友身邊', w)
            await sleep(500)
        }
        ok((await ev('__errs')).length === 0, '團本：沒有程式錯誤', await ev('__errs'))
    }
    if (ONLY.split(',').includes('wb')) { // 世界 BOSS：真正的 wb.js 進場流程（wb_join_soul 的回覆、戰場快照用替身）——自己入體有能力、傷害記進部位累計；名單帶魂魄的其他玩家看得到入體與附體
        const low = await ev(`(() => { const g = window.__game; return Object.keys(g.FORMS).find((k) => g.FORMS[k].perm && g.soulQ(k) < 3 && !g.soulcCfg(k)) || '' })()`)
        for (const [k, late] of [[opt('soul', '') || 'glord', 0], ['fhunt', 1]]) {
            await ev(`(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 30000)
            await ev(`(() => { const g = window.__game, WB = g.WBOSS, E = WB.dbg.E; window.__rpc = []; window.__pub = 0
                g.TFS.on = true; g.TFS.un.add('${k}'); g.TFS.tw = { sc: 3, dia: 0, gold: 0 }; g.save.set = Object.assign(g.save.set || {}, { soul: '${k}' })
                if (!window.OLAccount.__rpc0) window.OLAccount.__rpc0 = window.OLAccount.rpc
                const G0 = 4, I0 = 1
                window.OLAccount.rpc = (fn, a) => (fn === 'wb_join_soul' || fn === 'wb_join' ? (__rpc.push([fn, a]), Promise.resolve({ ok: true, id: '00000000-0000-4000-8000-0000000000aa', slot: 0, key: 'ab'.repeat(32), tin: 'aa'.repeat(16), tout: 'bb'.repeat(16), anchor: 'cc'.repeat(16), hz: 8,
                    t0: Date.now() - ${late ? 60000 : 0}, now: Date.now(), gather: G0, intro: I0, kind: 'test', tf: fn === 'wb_join_soul' ? a.p_form : undefined, tfw: null, tw: { sc: 2, dia: 0, gold: 0 } })) : window.OLAccount.__rpc0(fn, a))
                g.NET.c = { online: true, buffered: 0, pub: () => { __pub++; return true }, sub() { }, unsub() { }, close() { } }
                Object.defineProperty(E, 'acct', { value: () => true, configurable: true, writable: true }); WB.W.noSoul = false; WB.W.joinBusy = false; WB.enter(); return 1 })()`)
            await until(`window.__game.gstate === 'play' && window.__game.G.wb`, 90000)
            // 戰場快照替身：古龍在場中央、其他玩家 1（紅魂）、2（紫魂）、3（不附體的魂魄）、4（沒帶）站在自己旁邊；名單 skin＝skin#配色#魂魄
            await ev(`(() => { const g = window.__game, WB = g.WBOSS, G = g.G, B = WB.B; window.__h = { rit: 0, vis: 0, err: '', m: {} }; let q = 0
                const ro = [[0, '我', 'knight', '', 50, 0], [1, '甲', 'mage', '##glord', 50, 0], [2, '乙', 'archer', '#3#fhunt', 50, 0], [3, '丙', 'knight', '##${low}', 50, 0], [4, '丁', 'swordsman', '', 50, 0]]
                window.__vi = setInterval(() => { try { const p = G.p, H = window.__h; if (!WB.B) return; p.hp = p.maxHp; const t = WB.B.t, st = t < -1 ? 1 : t < 0 ? 2 : 3
                    const pl = [0, Math.round(p.x), Math.round(p.y), 4, 100]; for (let i = 1; i <= 4; i++) pl.push(i, Math.round(p.x + (i - 2.5) * 90), Math.round(p.y + 70), 4 | (st === 3 ? 16 : 0), 100)
                    WB.dbg.take({ q: ++q, st, t, hp: 9e6, mx: 1e7, ph: 1, m: 'g', mt: 0, pt: [1000, 1000, 1000], pl, ev: [], b: [0, -200, 4, 0, 0, 1, -1], lm: 900, wv: [1, 0, 900], ro: q % 8 === 1 ? ro : undefined })
                    if (g.soulRit()) H.rit++; if (g.soulcVis()) H.vis++
                    for (const m of WB.B.mates.values()) { const o = H.m[m.s] || (H.m[m.s] = { sk: '', rit: 0, vis: 0, fol: 0 }); o.sk = m.sk || ''; if (m.sc) { if (m.sc.enT < g.SOULC.rite.t) o.rit++; else o.vis++ } if (m.snf && m.snf.x != null) o.fol++ }
                    if (st === 3) { const e = WB.B.ents && WB.B.ents[0]; if (e) { const d = Math.hypot(e.x - p.x, e.y - p.y); if (d > OL_WBDEF.D.BR + 60) { p.x = e.x; p.y = e.y + (OL_WBDEF.D.BR + 30) * OL_WBDEF.D.YS } H.d = Math.round(d); G.demo = false } }
                } catch (e) { window.__h.err = String(e && e.stack || e) } }, 100); return 1 })()`)
            if (!late) { await sleep(1300); if (SHOTS) await shot('wb-rite-' + k) }
            await sleep(late ? 6000 : 26000)
            if (SHOTS) await shot('wb-fight-' + k)
            const h = await ev(`(() => { const g = window.__game, G = g.G, B = g.WBOSS.B, S = G.nf && G.nf.c
                const o = Object.assign({ rpc: __rpc, pub: __pub, wb: !!G.wb, nf: G.nf && G.nf.k, sn: S && S.n, sdmg: S && Math.round(S.dmg), dc: B && B.dc.map(Math.round), st: B && B.st, t: B && +B.t.toFixed(1) }, __h)
                o.dbg = { px: Math.round(G.p.x), py: Math.round(G.p.y), en: G.enemies.map((e) => [e.name || e.d.spr, Math.round(e.x), Math.round(e.y), e.wbm ? 1 : 0]).slice(0, 8), dealt: G.dmgDealt, hold: g.WBOSS.hold() }; clearInterval(__vi); G.dmv = null; g.WBOSS.stop(); G.over = true; g.setState('over'); g.enterTown(true); g.NET.c = null; window.OLAccount.rpc = window.OLAccount.__rpc0; return o })()`)
            const dcSum = (h.dc || []).reduce((a, b) => a + b, 0)
            ok(!h.err && h.wb && h.nf === k && h.rpc.length === 1 && h.rpc[0][0] === 'wb_join_soul' && h.rpc[0][1].p_form === k, k + '：進世界 BOSS 時一次呼叫（wb_join_soul）進場＋登記魂魄，魂魄入體', h)
            if (!late) ok(h.rit > 5 && h.vis > 50, k + '：營地集結時演入體儀式，之後靈體附體', h); else ok(h.rit === 0 && h.vis > 20, k + '：戰鬥已經開始才進場：不演儀式、直接附體', h)
            if (!late) {
                ok(h.sn && h.sn[0] > 3 && h.sdmg > 0 && dcSum > h.sdmg, k + '：靈魂追擊的傷害記進對古龍部位的累計傷害（戰場服務結算）', { sn: h.sn, sdmg: h.sdmg, dc: h.dc, d: h.d, st: h.st, t: h.t, dbg: h.dbg })
                ok(h.m[1] && h.m[1].sk === 'glord' && h.m[1].rit > 5 && h.m[1].vis > 50, '其他玩家（紅魂）：看得到入體儀式與附體的靈體', h.m[1])
                ok(h.m[2] && h.m[2].sk === 'fhunt' && h.m[2].vis > 50, '其他玩家（紫魂，名單帶染色代碼）：看得到附體的靈體', h.m[2])
                if (low) ok(h.m[3] && h.m[3].sk === low && h.m[3].fol > 20 && h.m[3].vis === 0, '其他玩家（不附體的魂魄）：飄在身邊', h.m[3])
                ok(h.m[4] && h.m[4].sk === '' && h.m[4].vis === 0, '沒帶魂魄的玩家：沒有靈體', h.m[4])
            } else ok(Object.values(h.m).every((o) => o.rit === 0) && h.m[1] && h.m[1].vis > 20, '戰鬥中才看到的其他玩家：不重演儀式', h.m)
            await sleep(600)
        }
        // 黑化聖誕老人（v1.25.7 起）：和古龍同一套——進場登記魂魄、入體、追擊記進累計傷害、看得到其他玩家的魂魄
        for (const late of [0, 1]) {
            const k = late ? 'fhunt' : opt('soul', '') || 'glord'
            await ev(`(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 30000)
            await ev(`(() => { const g = window.__game, WB = g.WBOSS, E = WB.dbg.E, G0 = 4, I0 = 1; window.__rpc = []; window.__pub = 0
                g.TFS.on = true; g.TFS.un.add('${k}'); g.TFS.tw = { sc: 3, dia: 0, gold: 0 }; g.save.set = Object.assign(g.save.set || {}, { soul: '${k}' })
                if (!window.OLAccount.__rpc0) window.OLAccount.__rpc0 = window.OLAccount.rpc
                window.OLAccount.rpc = (fn, a) => (fn === 'wb_join_soul' || fn === 'wb_join' ? (__rpc.push([fn, a]), Promise.resolve({ ok: true, id: '00000000-0000-4000-8000-0000000000ab', slot: 0, key: 'ab'.repeat(32), tin: 'aa'.repeat(16), tout: 'bb'.repeat(16), anchor: 'cc'.repeat(16), hz: 8,
                    t0: Date.now() - ${late ? 60000 : 0}, now: Date.now(), gather: G0, intro: I0, kind: 'test', tf: fn === 'wb_join_soul' ? a.p_form : undefined, tfw: null, tw: { sc: 2, dia: 0, gold: 0 } })) : window.OLAccount.__rpc0(fn, a))
                g.NET.c = { online: true, buffered: 0, pub: () => { __pub++; return true }, sub() { }, unsub() { }, close() { } }
                Object.defineProperty(E, 'acct', { value: () => true, configurable: true, writable: true }); WB.W.noSoul = false; WB.W.joinBusy = false; WB.xm.enter(); return 1 })()`)
            await until(`window.__game.gstate === 'play' && window.__game.G.wb && window.__game.WBOSS.xm.B`, 90000)
            await ev(`(() => { const g = window.__game, XM = g.WBOSS.xm, G = g.G; window.__h = { rit: 0, vis: 0, err: '', m: {} }; let q = 0
                const ro = [[0, '我', 'knight', '', 50, 0], [1, '甲', 'mage', '##glord', 50, 0], [2, '乙', 'archer', '#3#fhunt', 50, 0], [4, '丁', 'swordsman', '', 50, 0]]
                window.__vi = setInterval(() => { try { const p = G.p, H = window.__h, B = XM.B; if (!B) return; p.hp = p.maxHp; const t = B.t, st = t < -1 ? 1 : t < 0 ? 2 : 3
                    const pl = [0, Math.round(p.x), Math.round(p.y), 4, 100]; for (const i of [1, 2, 4]) pl.push(i, Math.round(p.x + (i - 2.5) * 90), Math.round(p.y + 70), 4 | (st === 3 ? 16 : 0), 100)
                    XM.dbg.take({ q: ++q, st, t, hp: 9e6, mx: 1e7, ph: 1, m: 'g', mt: 0, bl: [0, 0, 0, 0], bn: 1, bk: 4, pl, ev: [], b: [0, 0, 4, 0, 0, 1, -1], lm: 900, ro: q % 8 === 1 ? ro : undefined })
                    if (g.soulRit()) H.rit++; if (g.soulcVis()) H.vis++
                    for (const m of B.mates.values()) { const o = H.m[m.s] || (H.m[m.s] = { sk: '', rit: 0, vis: 0 }); o.sk = m.sk || ''; if (m.sc) { if (m.sc.enT < g.SOULC.rite.t) o.rit++; else o.vis++ } }
                    if (st === 3) { p.x = B.bx; p.y = B.by + 100; G.demo = false }
                } catch (e) { window.__h.err = String(e && e.stack || e) } }, 100); return 1 })()`)
            if (!late) { await sleep(1300); if (SHOTS) await shot('xb-rite-' + k) }
            await sleep(late ? 6000 : 22000); if (SHOTS) await shot('xb-fight-' + k)
            const h = await ev(`(() => { const g = window.__game, G = g.G, B = g.WBOSS.xm.B, S = G.nf && G.nf.c
                const o = Object.assign({ rpc: __rpc, wb: !!G.wb, nf: G.nf && G.nf.k, sn: S && S.n, sdmg: S && Math.round(S.dmg), dc: B && B.dc.map(Math.round) }, __h); clearInterval(__vi); G.dmv = null; g.WBOSS.stop(); G.over = true; g.setState('over'); g.enterTown(true); g.NET.c = null; window.OLAccount.rpc = window.OLAccount.__rpc0; return o })()`)
            const dc = (h.dc || []).reduce((a, b) => a + b, 0)
            ok(!h.err && h.wb && h.nf === k && h.rpc.length === 1 && h.rpc[0][0] === 'wb_join_soul' && h.rpc[0][1].p_form === k, '黑化聖誕老人 ' + k + '：進場一次呼叫（wb_join_soul），魂魄入體', h)
            if (!late) {
                ok(h.rit > 5 && h.vis > 50, '黑化聖誕老人：集結時演入體儀式，之後附體', h); ok(h.sn && h.sn[0] > 3 && h.sdmg > 0 && dc > h.sdmg, '黑化聖誕老人：靈魂傷害記進累計傷害（戰場服務結算）', h)
                ok(h.m[1] && h.m[1].sk === 'glord' && h.m[1].vis > 50 && h.m[2] && h.m[2].sk === 'fhunt' && h.m[2].vis > 50 && h.m[4] && !h.m[4].sk, '黑化聖誕老人：看得到其他玩家的附體；沒帶的人沒有', h.m)
            } else ok(h.rit === 0 && h.vis > 20, '黑化聖誕老人：戰鬥中才進場不演儀式、直接附體', h)
            await sleep(600)
        }
        // 不帶魂魄：走原本的 wb_join
        await ev(`(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 30000)
        const n0 = await ev(`(async () => { const g = window.__game, WB = g.WBOSS; window.__rpc = []; window.OLAccount.__rpc0 = window.OLAccount.__rpc0 || window.OLAccount.rpc
            window.OLAccount.rpc = (fn, a) => (/^wb_join/.test(fn) ? (__rpc.push([fn, a]), Promise.resolve({ ok: false, reason: 'none' })) : window.OLAccount.__rpc0(fn, a))
            WB.W.noSoul = true; WB.W.joinBusy = false; WB.enter(); await new Promise((r) => setTimeout(r, 4000)); WB.W.noSoul = false; window.OLAccount.rpc = window.OLAccount.__rpc0; return __rpc })()`)
        ok(n0.length === 1 && n0[0][0] === 'wb_join_soul' && n0[0][1].p_form === null, '選「不帶」：不送魂魄（伺服器不扣招魂幡）', n0)
        ok((await ev('__errs')).length === 0, '世界 BOSS：沒有程式錯誤', await ev('__errs'))
        await ev(`(() => { const g = window.__game; if (g.save.set) g.save.set.soul = ''; g.TFS.tw = null; return 1 })()`) // 收掉這一段的替身：出征魂魄是用戶端假裝擁有的，留著的話下一段的單人出征會向伺服器要求入體而被拒絕（正確行為），卡在村莊
    }
    if (ONLY.split(',').includes('pvp')) { // 競技場：戰鬥核心（開場資料帶 sc）跑一場，用回放播放——雙方的靈體都看得到（入體儀式、附體、普攻揮擊、能量技共鳴），追擊是魂魄配色的數字
        await ev(`(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 30000)
        const r = await ev(`(() => { const g = window.__game, P = window.OL_PVP, mk = (n, c, soul) => ({ n, c, eq: {}, job: {}, sk: '', dy: 0, rk: 5, soul, un: [soul] })
            const init = { v: 1, tmax: 60, bal: {}, a: mk('甲', 'knight', 'glord'), d: mk('乙', 'swordsman', 'fhunt'), sc: { r: { 3: 0.15, 4: 0.23 }, reso: 2, resoT: 4 } }
            const o = P.run(init, 20261224, null, { aiA: true }); let hits = 0; for (const t of o.rep.ev) for (const e of t[1]) if (e[0] === P.EV.HIT && e[3] === 8) hits++
            g.PVP._play(o.rep, { id: '', data: null, meta: { an: '甲', dn: '乙', at: '' }, local: true })
            window.__pv = { rit: [0, 0], vis: [0, 0], sw: [0, 0], gm: [1, 1], num: 0, err: '' }
            window.__vi = setInterval(() => { try { const V = g.PVP._view(), H = window.__pv; if (!V) return; V.f.forEach((f, i) => { const S = f.sm && f.sm.sc; if (!S) return; if (S.enT < g.SOULC.rite.t) H.rit[i]++; else H.vis[i]++; if (S.sw > 0) H.sw[i]++; H.gm[i] = Math.max(H.gm[i], S.g) })
                for (const n of V.nums) if (n.col === '#ff9a86' || n.col === '#cfa8ff') H.num++ } catch (e) { window.__pv.err = String(e && e.stack || e) } }, 50)
            return { so: [o.rep.a.so, o.rep.d.so], hits, t: o.rep.res.t } })()`)
        ok(r.so[0] === 'glord' && r.so[1] === 'fhunt' && r.hits > 5, '競技場核心：雙方魂魄附體並追擊，回放帶魂魄種類', r)
        await sleep(1300); if (SHOTS) await shot('pvp-rite'); await sleep(5000); if (SHOTS) await shot('pvp-fight'); await sleep(9000); if (SHOTS) await shot('pvp-fight2')
        const w = await ev(`(() => { const g = window.__game; clearInterval(__vi); const o = Object.assign({ fx: Object.assign({}, g.PVP._fxErrs()) }, __pv); const x = document.querySelector('#arBar [data-out]'); if (x) x.click(); g.PVP.close(); return o })()`)
        ok(!w.err && Object.keys(w.fx || {}).length === 0, '競技場畫面：沒有繪製錯誤', w)
        ok(w.rit[0] === 0 && w.vis[0] > 50 && w.vis[1] > 50, '競技場回放：雙方的靈體直接附體（回放沒有開場倒數，不演儀式）', w)
        ok(w.sw[0] > 3 && w.sw[1] > 3 && w.num > 0, '競技場畫面：靈體跟著普攻揮擊，追擊的傷害數字是魂魄配色', w)
        ok((await ev('__errs')).length === 0, '競技場：沒有程式錯誤', await ev('__errs'))
    }
    if (ONLY.split(',').includes('watch')) { // 觀戰端：錄下主人端送出的快照（真的 specSend），回到村莊後餵給觀戰端重播——入體儀式、附體靈體、同步揮擊、共鳴都要看得到
        for (const k of (opt('soul', '') || 'glord,fhunt').split(',')) {
            await ev(`(() => { const g = window.__game; if (g.state !== 'town') g.enterTown(); g.start(0, 0); return 1 })()`); await until(`window.__game.gstate === 'play'`, 60000)
            await ev(`(() => { const g = window.__game, G = g.G; window.__rec = []; g.save.set = Object.assign(g.save.set || {}, { spec: true })
                g.NET.c = { online: true, buffered: 0, pub: (t, u8) => { if (t[0] === 's') __rec.push([performance.now(), u8.slice()]); return true }, sub() { }, unsub() { }, close() { } }
                G.run = { srv: false, id: 'w1', sk: 'x', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.enemies.length = 0; G.p.maxHp = G.p.hp = 1e7; G.t = 0.1
                for (let i = 0; i < 4; i++) { const e = g.spawnEnemy('goblin', { at: [G.p.x + 70 + i * 26, G.p.y + (i % 2) * 30] }); e.hp = e.maxHp = 1e7; e.freeze = 1e6 }
                g.nfBegin('${k}'); window.__vi = setInterval(() => { g.SPEC.viewers.set('t', { at: performance.now(), t: 0, n: 't' }); if (G.nf && G.nf.c && G.nf.c.enT > 5 && !window.__ov) { window.__ov = 1; G.ovC = G.ovNeed; G.fury = 1; G.pending.push({ t: 0, fn: g.whirl }) } }, 200); return g.setOf().spec })()`)
            await sleep(9500)
            const h = await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c, o = { n: __rec.length, sw: S.n[0], reso: S.n[3], cls: g.CLSK ? 0 : 0 }; clearInterval(__vi); window.__ov = 0; g.SPEC.viewers.clear(); G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); return o })()`)
            ok(h.n > 20 && h.sw > 0 && h.reso > 0, k + '：主人端有送出快照（' + h.n + ' 個），期間有靈魂追擊與共鳴', h)
            await sleep(500)
            await ev(`(() => { const g = window.__game, o = { id: 'hh', name: '測試主人', cls: 0, st: 1, sv: 1, x: 0, y: 0 }; g.NET.others.set('hh', o); g.watchStart(o); const t0 = __rec[0][0], w0 = performance.now(); window.__wi = 0; window.__w = { rit: 0, vis: 0, sw: 0, act: 0, gm: 1, fxsc: 0, num: 0, err: '' }
                window.__vi = setInterval(() => { try { const G = g.G, W = window.__w; while (__wi < __rec.length && __rec[__wi][0] - t0 <= performance.now() - w0) g.specRecv(__rec[__wi++][1]); o.st = 1; const S = G.nf && G.nf.c; if (S) { if (S.enT < g.SOULC.rite.t) W.rit++; if (g.soulcVis()) W.vis++; if (S.sw > 0) W.sw++; if (S.act) W.act++; W.gm = Math.max(W.gm, S.g) } for (const f of G.fx) if (f.sc) W.fxsc++; for (const n of G.nums) if (n.c === g.SOULC.num) W.num++ } catch (e) { window.__w.err = String(e) } }, 16); return 1 })()`)
            for (const [t, n] of [[1200, 'rite'], [1700, 'merge'], [2200, 'idle'], [3300, 'atk']]) { await sleep(t - (n === 'rite' ? 0 : n === 'merge' ? 1200 : n === 'idle' ? 1700 : 2200)); if (SHOTS) { const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 300, y: 40, width: 500, height: 420, scale: 1 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'watch-' + k + '-' + n + '.png'), Buffer.from(r.data, 'base64')) } }
            await sleep(6500)
            const w = await ev(`(() => { const g = window.__game; clearInterval(__vi); const o = Object.assign({ state: g.gstate, fed: __wi }, __w); g.watchStop(''); g.NET.others.delete('hh'); g.NET.c = null; return o })()`)
            ok(w.state === 'watch' && !w.err && w.rit > 30 && w.vis > 100, k + '：觀戰端看得到入體儀式與附體的靈體', w)
            ok(w.sw > 5 && w.act > 5 && w.gm > 1.2, k + '：觀戰端的靈體跟著普攻揮擊、能量技時共鳴放大', w)
            ok(w.fxsc > 0 && w.num > 0, k + '：魂技特效是魂魄配色、靈魂傷害數字是靈魂色', w)
            await sleep(400)
        }
        ok((await ev('__errs')).length === 0, '觀戰：沒有程式錯誤', await ev('__errs'))
    }
    if (on('all')) { // 所有會附體的魂魄（紫、紅）：圖格、儀式、追擊比例、兩招魂技、共鳴、不產生預警、說明文字和設定一致；白綠藍不附體
        console.log('全部魂魄')
        const keys = await ev(`Object.keys(window.__game.SOULK)`), qs = await ev(`Object.keys(window.__game.FORMS).map((k) => [k, window.__game.soulQ(k), !!window.__game.soulcCfg(k)])`)
        ok(qs.every(([k, q, c]) => c === (q >= 3)) && keys.length === qs.filter((x) => x[1] >= 3).length, '紫、紅魂魄全部有附體設定；白、綠、藍沒有', qs.filter(([k, q, c]) => c !== (q >= 3)))
        await ev(`(() => { const g = window.__game; g.start(0, 0); return 1 })()`); await until(`window.__game.gstate === 'play'`, 40000)
        await ev(`(() => { const g = window.__game, G = g.G; G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.demo = true; G.dmv = [0, 0, 0]; G.enemies.length = 0; G.p.maxHp = G.p.hp = 1e7; g.setState('play')
            window.mob = (type, dx, dy, o) => { const e = g.spawnEnemy(type, Object.assign({ at: [G.p.x + dx, G.p.y + dy] }, o)); e.hp = e.maxHp = 1e7; e.freeze = 1e6; return e }; return 1 })()`)
        const zoom = async (n) => { if (!SHOTS) return; await sleep(300); const r = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: 250, y: 60, width: 600, height: 430, scale: 1.5 } }); fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
        for (const k of keys) {
            await ev(`(() => { const g = window.__game, G = g.G; G.nf = null; G.enemies.length = 0; G.telegraphs.length = 0; G.fx.length = 0; G.weapons = {}; G.t = 0.1; g.nfBegin('${k}'); return 1 })()`)
            await until(`window.__game.sprOk(window.__game.SOULK['${k}'].spr)`, 20000)
            const a = await ev(`(() => { const g = window.__game, G = g.G, p = G.p, C = g.SOULK['${k}'], q = g.soulQ('${k}'), o = { q }
                { let miss = 0; for (const act of ['idle', 'attack']) { const n = g.nfOf(C.spr, act), sp = C.spr; for (let d = 0; d < 8; d++) for (let f = 0; f < n; f++) { const key = g.ATL[sp] ? sp : sp + '_' + act, A = g.ATL[key], i = g.sprIdx(sp, act, d, f) * 7; if (!A || !(A.f[i + 3] > 0 && A.f[i + 4] > 0)) miss++ } } o.miss = miss }
                const P = [[60, 0], [96, 12], [80, -14], [112, 4]]; for (const [x, y] of P) mob('goblin', x, y, { elite: true }); const put = () => G.enemies.forEach((e, i) => { e.x = p.x + P[i % 4][0]; e.y = p.y + P[i % 4][1]; e.kx = e.ky = 0; e.hp = 1e7 })
                G.weapons = { [G.C.start]: 1 }; const tg0 = G.telegraphs.length; let tg = 0; const d0 = G.dmgDealt
                g.update(1 / 30); const S = G.nf.c; if (!S) return Object.assign(o, { noS: 1 }); o.rit0 = g.soulRit(); const en0 = S.enT - 1 / 30; let n = 0; while (g.soulRit() && n < 200) { put(); g.update(1 / 30); n++ } o.ritT = +(n / 30 + en0).toFixed(2); o.ritDmg = G.dmgDealt - d0; o.vis = g.soulcVis(); o.pct = S.pct
                const e = G.enemies[0]; G.weapons = {}; S.cd = [99, 99]; S.dB = 1000; S.tB = -9; for (let i = 0; i < 3; i++) g.soulcTick(1 / 30) // 主人輸出固定成每秒 1000，好算魂技傷害
                { const s0 = S.dmg; g.hitEnemy(e, 1000, 0, 0, 0); const od = e.ohD; g.soulStrike(e, 0); o.strike = +((S.dmg - s0) / od).toFixed(3); g.soulcTick(1 / 30); S.dB = 1000; S.tB = -9; g.soulcTick(1 / 30) }
                o.mv = []; for (let i = 0; i < 2; i++) { put(); S.cd = [99, 99]; S.cd[i] = 0; const s0 = S.dmg, n0 = S.n[1 + i], h0 = e.hp; g.soulStrike(e, 0); const s1 = S.dmg; for (let j = 0; j < 12; j++) { g.soulcTick(1 / 30); put(); g.update(1 / 30); tg = Math.max(tg, G.telegraphs.length - tg0) } o.mv.push({ n: S.n[1 + i] - n0, hit: +(((S.dmg - s1) / (C.moves[i].kind === 'multi' ? Math.min(4, C.moves[i].n) : 4)) / (1000 * g.SOULC.sigQ[q] * C.moves[i].s)).toFixed(2), per: Math.round(h0 - e.hp) }) }
                put(); S.cd = [99, 99]; S.dB = 1000; { const s0 = S.dmg, r0 = S.n[3]; G.ovN = (G.ovN | 0) + 1; let gm = 1; for (let j = 0; j < 40; j++) { S.dB = 1000; g.soulcTick(1 / 30); g.update(1 / 30); gm = Math.max(gm, S.g); tg = Math.max(tg, G.telegraphs.length - tg0) } o.reso = { n: S.n[3] - r0, hit: +(((S.dmg - s0) / 4) / (1000 * g.SOULC.sigQ[q] * C.reso.s)).toFixed(2), gm: +gm.toFixed(2) } }
                o.tg = tg; const I = g.soulcInfo('${k}'), H = g.soulcInfoHtml('${k}'); o.info = +I.hit === +(g.SOULC.pct[q] * g.SOULC.hit * 100).toFixed(2) && I.moves.every((m, i) => m.name === C.moves[i].name && m.cd === C.moves[i].cd && H.includes(m.name) && H.includes('冷卻 ' + m.cd + ' 秒')) && H.includes(C.reso.name) && H.includes(I.hit + '%'); o.hitTxt = I.hit
                return o })()`)
            const near = (v) => v > 0.85 && v < 1.15, exp = a.q >= 4 ? 0.23 : 0.15
            ok(a.miss === 0 && a.vis && a.rit0 && a.ritT > 1.85 && a.ritT < 2.1 && a.ritDmg === 0, k + '：八方向待機／攻擊圖格齊全、入體儀式 2 秒、期間不攻擊', a)
            ok(a.pct === exp && Math.abs(a.strike - exp * 1.5) < exp * 1.5 * 0.12, k + '：靈魂追擊＝該次傷害 × ' + (exp * 150).toFixed(1) + '%（' + (a.q >= 4 ? '紅' : '紫') + '）', a.strike)
            ok(a.mv && a.mv.every((m) => m.n === 1 && near(m.hit)) && a.reso.n === 1 && near(a.reso.hit) && a.reso.gm > 1.2 && a.tg === 0, k + '：兩招魂技與共鳴都出手、傷害符合設定、沒有敵方預警', { mv: a.mv, reso: a.reso, tg: a.tg })
            ok(a.info, k + '：說明文字和設定一致（追擊 ' + a.hitTxt + '%）')
            if (SHOTS) {
                await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; G.demo = false; G.enemies.length = 0; G.fx.length = 0; document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.remove()); for (let i = 0; i < 10; i++) { const a = i * 0.9, e = g.spawnEnemy('goblin', { at: [G.p.x + 105 + Math.cos(a) * (30 + (i % 4) * 18), G.p.y - 6 + Math.sin(a) * (26 + (i % 3) * 16)] }); e.hp = e.maxHp = 1e7; e.freeze = 1e6 } G.p.dir = 0; S.cd = [99, 99]; clearInterval(window.__hold); window.__hold = setInterval(() => { S.enT = 1.25 }, 3); return 1 })()`); await zoom(k + '-0rite')
                await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; clearInterval(window.__hold); S.enT = 5; S.rs = 3; for (let i = 0; i < 20; i++) g.update(1 / 30); return 1 })()`); await zoom(k + '-1idle')
                for (let i = 0; i < 2; i++) { await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c, e = G.enemies[0]; S.cd = [99, 99]; S.cd[${i}] = 0; S.dB = 3000; g.soulStrike(e, 0); for (let j = 0; j < 7; j++) g.update(1 / 30); return 1 })()`); await zoom(k + '-' + (2 + i) + 'move') ; await ev(`(() => { const g = window.__game; for (let j = 0; j < 30; j++) g.update(1 / 30); return 1 })()`) }
                await ev(`(() => { const g = window.__game, G = g.G, S = G.nf.c; S.cd = [99, 99]; G.ovN = (G.ovN | 0) + 1; for (let j = 0; j < 17; j++) g.update(1 / 30); return 1 })()`); await zoom(k + '-4reso')
                await ev(`(() => { const g = window.__game, G = g.G; G.demo = true; for (let j = 0; j < 40; j++) g.update(1 / 30); return 1 })()`)
            }
        }
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
        await ev(`(() => { const g = window.__game, G = g.G; G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); return 1 })()`); await sleep(500)
    }
    if (on('hunt')) { // 自動狩獵的 AI 帶附體魂魄：儀式期間 AI 等待（不移動、不攻擊），結束後照常狩獵、魂魄有輸出；副本時間與生怪照走
        console.log('自動狩獵')
        for (const k of SOUL.split(',')) {
            await ev(`(() => { const g = window.__game; g.start(0, 0); return 1 })()`); await until(`window.__game.gstate === 'play'`, 40000)
            await ev(`(() => { const g = window.__game, G = g.G, H = g.HUNT.HN; G.run = { srv: false, id: 'soul-hunt', sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi, hunt: 1 }; H.on = true; H.ai = true; H.run = 'soul-hunt'; G.p.maxHp = G.p.hp = 1e7; G.t = 0.05; g.nfBegin('${k}'); return 1 })()`)
            await until(`window.__game.sprOk(window.__game.SOULK['${k}'].spr)`, 20000)
            const a = await ev(`(() => { const g = window.__game, G = g.G, p = G.p, H = g.HUNT, o = { drive: H.driving() }; const st = (n) => { for (let i = 0; i < n; i++) { g.update(1 / 30); G.lvlQueue = 0 } }
                st(1); const S = G.nf.c; if (!S) return { noS: 1 }; const x0 = p.x, y0 = p.y, d0 = G.dmgDealt, t0 = G.t, en0 = S.enT; let n = 0; while (g.soulRit() && n < 200) { st(1); n++ }
                o.rit = +(n / 30 + en0).toFixed(2); o.moved = Math.round(Math.hypot(p.x - x0, p.y - y0)); o.dmg = Math.round(G.dmgDealt - d0); o.dt = +(G.t - t0).toFixed(2); o.spawned = G.enemies.length
                { let dn = 0; for (let i = 0; i < 30 * 75; i++) { st(1); if (g.gstate !== 'play') g.setState('play'); if (H.driving()) dn++ } o.drive2 = dn > 30 * 60 } o.moved2 = Math.round(Math.hypot(p.x - x0, p.y - y0)); o.kills = G.kills; o.soul = Math.round(S.dmg); o.pct = +(S.dmg / Math.max(1, G.dmgDealt - S.dmg) * 100).toFixed(1); o.n = S.n.join('/'); o.t = Math.round(G.t); o.dead = !!p.dead
                H.HN.on = false; H.HN.ai = false; H.HN.run = null; return o })()`)
            ok(a.drive && a.rit > 1.85 && a.rit < 2.1 && a.moved === 0 && a.dmg === 0 && a.dt > 1.5 && a.dt <= a.rit + 0.05, k + '：儀式期間自動狩獵等待（不移動、不攻擊），副本時間照走', a)
            ok(a.drive2 && a.moved2 > 0 && a.kills > 20 && a.soul > 0 && +a.n.split('/')[0] > 0 && !a.dead, k + '：儀式後照常狩獵，魂魄有輸出（擊殺 ' + a.kills + '、魂魄占 ' + a.pct + '%、次數 ' + a.n + '）', a)
            await ev(`(() => { const g = window.__game, G = g.G; G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); return 1 })()`); await sleep(500)
        }
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
    }
    if (on('sim')) {
        console.log('輸出占比（機器人，演習場次）')
        for (const r of RUNS.split(',')) {
            const [cls, df, dg = '0', gear = 'purple7'] = r.split(':')
            const row = await ev(`simRun({ dg: ${dg}, df: ${df}, cls: '${cls}', gear: '${gear}', skill: 'good', drill: true, pace: 0, soul: '${SOUL}', seed: 7, job: 30 })`)
            console.log('  ' + JSON.stringify({ cls, dg: row.dg, df: row.df, gear, won: row.won, min: row.min, lv: row.lvl, bossSec: row.bossSec, n: row.soulN, soulPct: row.soulPct, clearPct: row.clearPct, lordPct: row.lordPct, lordAll: row.lordAll }))
        }
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
    }
    if (on('lab')) { // 木樁王（tools/sim-ult.js 的 boss 情境：二轉 Lv70、紫裝 +7、20 張卡、能量技自然累積）：魂魄占主人輸出的比例
        console.log('木樁王輸出占比（K=' + await ev('window.__game.SOULC.K') + '）')
        await ev(`import('/tools/sim-ult.js').then(() => 1)`)
        const L = opt('cls', await ev(`Object.keys(window.__game.ADV_KIT).join(',')`)).split(','), out = []
        for (const soul of SOUL.split(',')) for (const cls of L) { const r = await ev(`ulab({ cls: '${cls}', scen: 'boss', mode: 'nat', secs: 45, soul: '${soul}', gear: '${opt('gear', 'purple7')}' })`); out.push(r.soulPct); ok(r.soulPct > 0 && +String(r.soulN).split('/')[0] > 0, soul + ' × ' + cls + ' ' + JSON.stringify({ dps: r.dps, soulDps: r.soulDps, soulPct: r.soulPct, casts: r.casts, n: r.soulN })) }
        console.log('  平均 ' + (out.reduce((a, b) => a + b, 0) / out.length).toFixed(1) + '%，最低 ' + Math.min(...out) + '%，最高 ' + Math.max(...out) + '%')
        ok((await ev('__errs')).length === 0, '沒有程式錯誤', await ev('__errs'))
    }
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `失敗 ${bad} 項` : '全部通過'); process.exit(bad ? 1 : 0)
