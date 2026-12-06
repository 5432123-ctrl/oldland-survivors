// 戰鬥／藥水經濟模擬（開發工具，不會被遊戲載入）。
// 在本機測試環境（node server.mjs ＋ tools/pg-mock.mjs，src/config.js 暫時指向本機後台）登入後，於瀏覽器主控台執行：
//   await import('/tools/sim-battle-page.js'); const rows = await simMatrix(); console.table(rows)
// 做法：用遊戲自己的 window.__game（start／update／choose／chestPick）加速跑完整場副本，由簡單的機器人操作走位；
//   藥水設成無限（只算「需要喝多少」），統計受傷量、藥水消耗、帶回金幣與通關率。
// 機器人不是真人：走位比熟練玩家差、不會刻意繞圈集怪，結果只能當「相對比較與數量級」的參考，
//   正式判斷仍要看 GM 面板「經濟」頁的實際玩家數據（pot_use／pot_gold／gold_in:pickup）。
(() => {
    const g = window.__game
    // 讓出執行緒／等待：用 MessageChannel，不用 setTimeout（分頁在背景時 setTimeout 會被瀏覽器節流到每秒甚至每分鐘一次）
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const sleep = async (ms) => { const t = Date.now() + ms; while (Date.now() < t) await tick() }
    // 裝備組合（騎士）：對照 src/loot.js 的裝備能力大致加總
    const GEAR = {
        none: {},                                        // 新手：沒有裝備
        white: { atk: 13, hp: 59, def: 2 },              // 一身白裝
        mid: { atk: 30, hp: 105, def: 5, regen: 0.15 },  // 綠／藍裝為主
        high: { atk: 62, hp: 210, def: 10, regen: 0.4, spd: 6 } // 紫／橙裝＋強化
    }
    // 操作水準：see 注意多遠內的敵人、plan 幾秒重新判斷一次方向、noise 方向誤差（弧度）、dash 會不會翻滾、shot 會不會閃投射物
    const SKILL = {
        good: { see: 280, plan: 0.05, noise: 0.05, dash: true, shot: 1, lunge: 3 },
        avg: { see: 190, plan: 0.3, noise: 0.45, dash: true, shot: 0.4, lunge: 1.5 },
        poor: { see: 140, plan: 0.55, noise: 0.8, dash: false, shot: 0, lunge: 1 }
    }
    function steer(G, S, st, dt) {
        const p = G.p
        if ((st.t -= dt) > 0) return
        st.t = S.plan
        let ax = 0, ay = 0, near = 1e9
        for (const e of G.enemies) {
            const dx = p.x - e.x, dy = p.y - e.y, d2 = dx * dx + dy * dy
            if (d2 > S.see * S.see) continue
            const d = Math.sqrt(d2) || 1, w = (e.elite || e.d.boss ? 3 : 1) * (e.lg ? S.lunge : 1) / (d2 / 8000 + 0.04)
            ax += (dx / d) * w; ay += (dy / d) * w; if (d < near) near = d
            if (e.lg === 1 && S.lunge > 1 && d < 170) { ax += -e.lgY * w * 1.5 * st.side; ay += e.lgX * w * 1.5 * st.side } // 看到蓄力：往側邊閃
        }
        if (S.shot) for (const s of G.eshots) {
            const dx = p.x - s.x, dy = p.y - 22 - s.y, d = Math.hypot(dx, dy) || 1; if (d > 200) continue
            const sv = Math.hypot(s.vx, s.vy) || 1, c = (dx * s.vx + dy * s.vy) / (d * sv); if (c < 0.85) continue
            ax += (-s.vy / sv) * 60 * S.shot * st.side; ay += (s.vx / sv) * 60 * S.shot * st.side
        }
        for (const t of G.telegraphs) { const dx = p.x - t.x, dy = p.y - t.y, d = Math.hypot(dx, dy) || 1; if (d < t.R + 30) { ax += (dx / d) * 400; ay += (dy / d) * 400 } }
        // 沒有威脅時去撿經驗寶石與金幣
        let gx = 0, gy = 0, gd = 1e9
        if (near > 110) {
            for (const q of G.gems) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < gd) { gd = d; gx = q.x - p.x; gy = q.y - p.y } }
            for (const q of G.items) { const d = Math.hypot(q.x - p.x, q.y - p.y) * 0.6; if (d < gd) { gd = d; gx = q.x - p.x; gy = q.y - p.y } }
        }
        const al = Math.hypot(ax, ay)
        let a
        if (al > 6) { a = Math.atan2(ay, ax) + st.side * 0.5; if (gd < 1e9) { const ga = Math.atan2(gy, gx), k = Math.min(0.5, 30 / al); a = Math.atan2(Math.sin(a) * (1 - k) + Math.sin(ga) * k, Math.cos(a) * (1 - k) + Math.cos(ga) * k) } }
        else if (gd < 1e9) a = Math.atan2(gy, gx)
        else a = st.a + 0.15
        a += (Math.random() * 2 - 1) * S.noise
        st.a = a; st.near = near
        if (Math.random() < 0.02) st.side = -st.side
    }
    async function simRun({ dg = 0, df = 0, gear = 'white', skill = 'avg', pots = true, maxMin = 40, dt = 1 / 30 } = {}) {
        const D = g.DUNGEONS[dg], S = SKILL[skill], GR = GEAR[gear], save = g.save
        // 解鎖難度（只在本機測試帳號）
        save.dg = save.dg || {}; for (const d of g.DUNGEONS) { save.dg[d.id] = save.dg[d.id] || {}; for (let j = 0; j < 3; j++) { const r = (save.dg[d.id][j] = save.dg[d.id][j] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } }
        if (g.state !== 'town') g.enterTown()
        g.start(dg, df)
        for (let i = 0; i < 200 && g.state !== 'play'; i++) await sleep(100) // 等副本素材
        if (g.state !== 'play') throw new Error('副本沒有開始')
        const G = g.G, p = G.p
        if (G.dfi !== df || G.dg.id !== D.id) { G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); throw new Error('副本或難度沒有解鎖') }
        G.gear = { ...GR }; p.maxHp = p.hp = Math.round(120 + (GR.hp || 0)); g.setState('play')
        if (G.pot) for (const k in G.pot.have) G.pot.have[k] = pots ? 1e6 : 0
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000) // 跳過選卡的防誤觸延遲
        const st = { t: 0, a: 0, side: 1, near: 1e9 }, joy = g.joy
        let taken = 0, hits = 0, lastHp = p.hp, steps = 0, healed = 0, minHp = 1, lowT = 0
        try {
            while (!p.dead && !G.won && G.t < maxMin * 60) {
                if (g.state === 'levelup') { g.choose(0); if (g.state === 'levelup') g.setState('play') }
                else if (g.state === 'chest') { g.chestPick(0); if (g.state === 'chest') g.setState('play') }
                else if (g.state !== 'play') g.setState('play')
                steer(G, S, st, dt)
                joy.on = true; joy.ox = joy.oy = 0; joy.x = Math.cos(st.a) * 60; joy.y = Math.sin(st.a) * 60
                if (S.dash && st.near < 46 && p.dashCd <= 0 && p.dashT <= 0) document.querySelector('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
                const used0 = G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0
                g.update(dt)
                if (p.hp < lastHp - 0.01) { taken += lastHp - p.hp; hits++ } else if (p.hp > lastHp) healed += p.hp - lastHp
                lastHp = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp); if (p.hp < p.maxHp * 0.3) lowT += dt
                if (++steps % 20000 === 0) await tick()
                void used0
            }
        } finally { performance.now = now0; joy.on = false }
        const F = G.df, u = G.pot ? { ...G.pot.used } : {}, P = window.OL_LOOT.CFG.pot
        const potGold = Object.keys(u).reduce((s, k) => s + u[k] * P.buy[k], 0), potHp = Object.keys(u).reduce((s, k) => s + u[k] * P.heal[k], 0)
        const gold = Math.floor(G.gold), clear = G.won ? F.clear : 0
        const row = { dg: D.id, df: F.name, gear, skill, min: +(G.t / 60).toFixed(1), won: !!G.won, dead: !!p.dead, lvl: p.lvl, kills: G.kills, maxHp: Math.round(p.maxHp), dmg: Math.round(taken), hits, dmgMin: +(taken / (G.t / 60)).toFixed(1),
            r: u.pot_r | 0, o: u.pot_o | 0, w: u.pot_w | 0, potHp, potGold, gold, clear, net: gold + clear - potGold, pct: gold + clear ? +(potGold / (gold + clear) * 100).toFixed(0) : 0, minHp: +minHp.toFixed(2), lowSec: Math.round(lowT) }
        // 放棄這一場（不結算）：回城鎮
        G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); try { localStorage.removeItem(g.CK_KEY()) } catch (_) { }
        await sleep(300)
        return row
    }
    // old = true：把怪物攻擊行為暫時調回調整前（沒有撲擊、包抄、預判；弓手舊的射程與間隔），用來比較調整前後的受傷量
    const NEW = { L: { ...g.LUNGE }, R: { ...g.RANGED } }
    function oldAI(old) {
        Object.assign(g.LUNGE, NEW.L); Object.assign(g.RANGED, NEW.R)
        if (old) { Object.assign(g.LUNGE, { reach: -999, reachFast: -999, eliteReach: 0, catchUp: 1, flank: 0, lead: 0 }); Object.assign(g.RANGED, { range: 300, cd: 2.4, cdElite: 1.1, arrow: 240, soul: 200, lead: 0 }) }
    }
    async function simMatrix(list) {
        list = list || []
        if (!list.length) for (const dg of [0, 1]) for (const df of [0, 1, 2]) for (const [gear, skill] of [['white', 'poor'], ['white', 'avg'], ['mid', 'avg'], ['mid', 'good'], ['high', 'avg'], ['high', 'good']]) list.push({ dg, df, gear, skill })
        const out = (window.__sim = window.__sim || [])
        for (const c of list) { try { oldAI(c.old); const r = await simRun(c); r.old = !!c.old; r.pots = c.pots !== false; out.push(r) } catch (e) { out.push({ ...c, err: String(e) }) } window.__simN = out.length }
        oldAI(false); window.__simDone = true
        return out
    }
    window.simRun = simRun; window.simMatrix = simMatrix; window.simOldAI = oldAI; window.SIM = { GEAR, SKILL }
})()
