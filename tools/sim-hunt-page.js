// 自動狩獵 AI 的加速模擬（開發工具，不會被遊戲載入）。
// 在本機測試環境（靜態伺服器＋tools/pg-mock.mjs）登入進城後，於瀏覽器主控台執行：
//   await import('/tools/sim-hunt-page.js'); console.table(await huntMatrix())
// 做法：用遊戲自己的更新迴圈（window.__game.update）加速跑完整場副本，移動與翻滾完全交給正式的 AI（src/hunt.js 的 steer／pickCard／pickBuff，
//   經過 game.js 的 readMove 與 update 掛接點——和玩家實際開自動狩獵走的是同一條路）。演習場次：不開伺服器場次、不擲掉落、不扣額度。
// 量的是 AI 的品質：通關、受傷來源、預警閃避率、卡住、原地發呆、來回抖動、最長沒有輸出的時間。
(() => {
    const g = window.__game, H = g.HUNT
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const sleep = async (ms) => { const t = Date.now() + ms; while (Date.now() < t) await tick() }
    const GEAR = {
        none: {}, wood: { atk: 4 }, white: { atk: 5, hp: 40, def: 2.5, spd: 2, regen: 0.05 },
        green4: { atk: 15, hp: 80, def: 6, spd: 5, regen: 0.1, crit: 3, magnet: 10 },
        blue5: { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 },
        purple7: { atk: 54, boss: 20, hp: 171, def: 15.6, regen: 0.25, spd: 11, dash: 10, fury: 27, crit: 3, dmg: 14, cdr: 4, magnet: 20 },
        red10: { atk: 104, area: 10, hp: 241, def: 20.4, regen: 0.3, spd: 11, dash: 10, crit: 3, dmg: 14, fury: 12, cdr: 4, boss: 8, magnet: 20 } // 同 sim-battle-page.js（第四章地獄的自動狩獵驗證用）
    }
    async function huntSim({ cls = 'knight', st = 'bal', dg = 0, df = 0, gear = 'white', job = 15, maxMin = 9, pots = 0, dt = 1 / 30, bd = null, ai = true } = {}) {
        const save = g.save, cls0 = save.cls, GR = GEAR[gear] || {}
        save.cls = cls
        save.dg = save.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id, r = (save.dg[k] = save.dg[k] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) }
        if (g.state !== 'town') g.enterTown()
        if (bd != null) g.BD.next = { ai: bd > 0, v2: bd >= 2, full: bd === 3, temper: '', at: Date.now(), t0: 0, t1: 0 }
        g.start(dg, df)
        for (let i = 0; i < 300 && g.state !== 'play'; i++) await sleep(100)
        if (g.state !== 'play') throw new Error('副本沒有開始')
        const G = g.G, p = G.p
        const bc = g.CLASSES[G.cls].base || G.cls
        if (job) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; const pre = { knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[bc]; J0[pre + '_vit'] = job >= 30 ? 5 : 3; G.jn = J0; G.jobLv0 = job }
        G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi, hunt: 1 }; G.ckId = null
        G.gear = { ...GR }
        p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * (G.jn.kp_vit || 0)) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); G.dashCd = G.C.dashCd * (1 - (GR.dash || 0) / 100); g.calcStats(); g.setState('play')
        if (G.pot) for (const k in G.pot.have) G.pot.have[k] = pots
        // 交給正式的 AI
        const HN = H.HN; Object.assign(HN, { on: ai, ai, run: null, runSecs: 0, t0: Date.now() }); H._drive(st)
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000)
        const A = H.AI
        let taken = 0, hits = 0, lastHp = p.hp, minHp = 1, steps = 0, idle = 0, flips = 0, lastA = null, stuckN = 0, stuckPrev = 0, lastDmg = 0, noOut = 0, noOutMax = 0, thr = 0, inside = 0, dashN = 0, lastCd = 0, tBoss = 0, seen = false, lowT = 0
        const fired = new WeakSet()
        try {
            while (!p.dead && !G.won && G.t < maxMin * 60) {
                if (g.state === 'levelup') { g.choose(H.pickCard(g.choices)); if (g.state === 'levelup') g.setState('play') }
                else if (g.state === 'chest') { g.chestPick(H.pickBuff(g.choices)); if (g.state === 'chest') g.setState('play') }
                else if (g.state !== 'play') g.setState('play')
                if (!tBoss && G.boss && G.boss.tier === 2) tBoss = G.t
                // 預警：快爆發（最後一幀）時玩家在不在裡面
                for (const t of G.telegraphs) { if (t.c || t.k === 3 || fired.has(t) || t.life - t.t > dt * 1.5) continue; fired.add(t); const far = (t.k === 2 ? t.len : t.R) + 140; if (Math.hypot(p.x - t.x, p.y - t.y) > far) continue; thr++; const dx = p.x - t.x, dy = p.y - t.y; let inn; if (t.k === 2) { const ca = Math.cos(t.a), sa = Math.sin(t.a), u = dx * ca + dy * sa, v = -dx * sa + dy * ca; inn = u >= 0 && u <= t.len && Math.abs(v) <= t.w } else { const de = Math.hypot(dx, dy / 0.7); if (t.k === 1) { let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); inn = de < t.R && Math.abs(da) < t.w } else if (t.k === 5) inn = de >= (t.ri || 0) && de < t.R; else inn = de < t.R } if (inn && !(p.dashT > 0)) inside++ }
                g.update(dt)
                if (G.enemies.length) seen = true
                if (ai) {
                    if (A.li === 16 && !A.hold) idle += dt
                    const a = A.li < 16 ? (A.li / 16) * Math.PI * 2 : null
                    if (a != null && lastA != null) { let d = Math.abs(a - lastA); if (d > Math.PI) d = Math.PI * 2 - d; if (d > 2.2) flips++ }
                    if (a != null) lastA = a
                    if (A.stuck > 0 && stuckPrev <= 0) stuckN++; stuckPrev = A.stuck
                }
                if (p.dashCd > lastCd + 0.5) dashN++; lastCd = p.dashCd
                if (G.dmgDealt > lastDmg) { lastDmg = G.dmgDealt; noOut = 0 } else if (seen && !G.won) { noOut += dt; if (noOut > noOutMax) noOutMax = noOut }
                if (p.hp < lastHp - 0.01) { taken += lastHp - p.hp; hits++ }
                lastHp = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp); if (p.hp < p.maxHp * 0.3) lowT += dt
                if (++steps % 60 === 0) await tick()
            }
        } finally { performance.now = now0; save.cls = cls0; Object.assign(HN, { on: false, ai: false, run: null }) }
        const T = G.stat || {}, u = G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0
        const row = { cls, st: ai ? st : 'manual-none', dg: G.dg.id, df, gear, won: !!G.won, dead: !!p.dead, min: +(G.t / 60).toFixed(1), tBoss: +(tBoss / 60).toFixed(1), lvl: p.lvl, kills: G.kills, dealt: Math.round(G.dmgDealt), maxHp: Math.round(p.maxHp),
            taken: Math.round(taken), hits, takenMin: +(taken / Math.max(1, G.t / 60)).toFixed(0), minHp: +minHp.toFixed(2), lowSec: Math.round(lowT), pots: u,
            slamN: T.slamN | 0, slamD: T.slamD | 0, envN: T.envN | 0, dotD: T.dotD | 0, touchD: T.touchD | 0, shotD: T.shotD | 0, byK: ['slam', 'touch', 'shot', 'env', 'dot'].map((k) => (T['K' + k] | 0)).join('/'), byL: ['slam', 'touch', 'shot', 'env', 'dot'].map((k) => (T['L' + k] | 0)).join('/'), tgThr: thr, tgIn: inside, dodge: thr ? +(1 - inside / thr).toFixed(2) : 1,
            dashN, idlePct: +(idle / Math.max(1, G.t) * 100).toFixed(1), flipMin: +(flips / Math.max(1, G.t / 60)).toFixed(1), stuckN, noOutMax: +noOutMax.toFixed(1), xpEff: T.xpD ? +(T.xpP / T.xpD * 100).toFixed(0) : 0, goldEff: T.cD ? +(T.cP / T.cD * 100).toFixed(0) : 0, chests: T.ch | 0 }
        G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); try { localStorage.removeItem(g.CK_KEY()) } catch (_) { }
        await sleep(200)
        return row
    }
    async function huntMatrix(list) {
        list = list || ['knight', 'mage', 'archer', 'swordsman'].flatMap((cls) => ['atk', 'bal', 'eva'].map((st) => ({ cls, st })))
        const rows = []; for (const o of list) { try { rows.push(await huntSim(o)) } catch (e) { rows.push({ cls: o.cls, st: o.st, err: String(e.message || e) }) } }
        return rows
    }
    window.huntSim = huntSim; window.huntMatrix = huntMatrix
})()
