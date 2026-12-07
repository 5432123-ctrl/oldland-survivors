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
    // 裝備組合：tools/power-calc.mjs 用 src/loot.js 實際裝備算出的套裝能力（騎士；法師的數字相近）。atk 是固定攻擊力（v70 起）
    const GEAR = {
        none: {},                                                                                         // 新手：沒有裝備
        white: { atk: 5, hp: 40, def: 2.5, spd: 2, regen: 0.05 },                                         // 一身白裝 +0
        blue5: { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }, // 藍裝 +5
        purple7: { atk: 54, boss: 20, hp: 171, def: 15.6, regen: 0.25, spd: 11, dash: 10, fury: 27, crit: 3, dmg: 14, cdr: 4, magnet: 20 }, // 紫裝 +7
        red10: { atk: 104, area: 10, hp: 241, def: 20.4, regen: 0.3, spd: 11, dash: 10, crit: 3, dmg: 14, fury: 12, cdr: 4, boss: 8, magnet: 20 } // 紅裝 +10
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
        st.a = a; st.near = near; st.pick = near > 110 && gd < 1e9 // 正在去撿東西（統計撿東西時受到的傷害）
        if (Math.random() < 0.02) st.side = -st.side
    }
    // 升級選卡：mag = 'force' 有磁石（拾取範圍）就拿、'avoid' 絕不拿、其他 = 照第一張（等同隨機）
    function pickCard(mag) {
        const cs = g.choices || [], isM = (c) => c && c.kind === 'p' && c.k === 'magnet'
        if (mag === 'force') { const i = cs.findIndex(isM); if (i >= 0) return i }
        if (mag === 'avoid' && isM(cs[0])) { const i = cs.findIndex((c) => !isM(c)); if (i >= 0) return i }
        return 0
    }
    // 固定亂數種子：同一個 seed 的兩場（有磁石／沒磁石）在第一次選卡不同之前完全相同，之後才各自分歧
    const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    async function simRun({ dg = 0, df = 0, gear = 'white', skill = 'avg', pots = true, maxMin = 40, dt = 1 / 30, cls = 'knight', mag = '', seed = 0, potN = null, pace = 15, job = 0 } = {}) {
        const D = g.DUNGEONS[dg], S = SKILL[skill], GR = GEAR[gear], save = g.save, cls0 = save.cls
        save.cls = cls
        // 解鎖難度（只在本機測試帳號）
        save.dg = save.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id, r = (save.dg[k] = save.dg[k] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } // 紀錄的鍵：普通 = id，其他難度 = id@難度（dgRec）
        if (g.state !== 'town') g.enterTown()
        g.start(dg, df)
        for (let i = 0; i < 200 && g.state !== 'play'; i++) await sleep(100) // 等副本素材
        if (g.state !== 'play') throw new Error('副本沒有開始')
        const G = g.G, p = G.p
        if (G.dfi !== df || G.dg.id !== D.id) { G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); throw new Error('副本或難度沒有解鎖') }
        // job：模擬 JOB 等級（0 = 照帳號實際的技能樹）。15 ≈ 各技能精通 3、生命 +12%；30 ≈ 精通 5、生命 +20%、主武器精通 3
        if (job) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; const pre = { knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[cls]; J0[pre + '_vit'] = job >= 30 ? 5 : 3; if (job >= 30) J0[{ knight: 'kp_sword', mage: 'mp_orb', archer: 'ap_bow', swordsman: 'sp_blade' }[cls]] = 3; G.jn = J0; G.jobLv0 = job }
        G.gear = { ...GR }; p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * ((G.jn.kp_vit || 0)))); G.dashCd = G.C.dashCd * (1 - (GR.dash || 0) / 100); g.calcStats(); g.setState('play')
        // 本機模擬後台（tools/pg-mock.mjs）：伺服器用「實際經過的時間」驗證掉落（精英數上限、終局王 590 秒），模擬是加速跑的，
        //   所以把這一場的開始時間往前調，讓伺服器的掉落（裝備、強化石、藥水）照常擲骰。只在本機後台有效
        const SQL = (q) => fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q }) })
        if (/localhost/.test((window.OL_CONFIG || {}).supabaseUrl || '')) { for (let i = 0; i < 60 && G.run && G.run.srv && !G.run.id; i++) await sleep(100); if (G.run && G.run.id) await SQL(`update public.runs set started_at = now() - interval '2 hours' where id = '${G.run.id}'`) }
        if (G.pot) for (const k in G.pot.have) G.pot.have[k] = potN ? potN[k] | 0 : pots ? 1e6 : 0 // potN：只帶這些藥水（有限）；否則無限（只算需要喝多少）
        const have0 = G.pot ? { ...G.pot.have } : {}
        const rnd0 = Math.random; if (seed) Math.random = mulberry(seed)
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000) // 跳過選卡的防誤觸延遲
        const st = { t: 0, a: 0, side: 1, near: 1e9 }, joy = g.joy
        let lvBoss = 0, tBoss = 0, kBoss = 0, xpBoss = 0 // 終局王出現時的戰鬥等級、時間、擊殺數、累積經驗
        const MARK = [3, 6, 9, 12, 15, 20], tl = {} // 各時間點（分）：戰鬥等級／累積經驗／技能強度 pl／傷害倍率 might／擊殺數／金幣／精英／寶箱
        const cumXp = () => { let s = p.xp; for (let l = 1; l < p.lvl; l++) s += g.xpNeed(l); return Math.round(s) }
        let taken = 0, hits = 0, maxHit = 0, maxHitT = 0, lastHp = p.hp, steps = 0, healed = 0, minHp = 1, lowT = 0, pickDmg = 0, slow = 0
        try {
            while (!p.dead && !G.won && G.t < maxMin * 60) {
                if (g.state === 'levelup') { g.choose(pickCard(mag)); if (g.state === 'levelup') g.setState('play') }
                else if (g.state === 'chest') { g.chestPick(0); if (g.state === 'chest') g.setState('play') }
                else if (g.state !== 'play') g.setState('play')
                for (const m of MARK) if (!tl[m] && G.t >= m * 60) tl[m] = [p.lvl, cumXp(), p.pl, +(G.st.might || 0).toFixed(2), G.kills, Math.floor(G.gold), (G.stat && G.stat.el) | 0, (G.stat && G.stat.ch) | 0]
                if (!tBoss && G.boss && G.boss.tier === 2) { tBoss = G.t; lvBoss = p.lvl; kBoss = G.kills; xpBoss = cumXp() }
                steer(G, S, st, dt)
                joy.on = true; joy.ox = joy.oy = 0; joy.x = Math.cos(st.a) * 60; joy.y = Math.sin(st.a) * 60
                if (S.dash && st.near < 46 && p.dashCd <= 0 && p.dashT <= 0) document.querySelector('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
                const used0 = G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0
                const f0 = now0.call(performance); g.update(dt); if (now0.call(performance) - f0 > 16) slow++ // 一幀模擬超過 16ms（桌機上；手機約慢 3～5 倍）
                if (p.hp < lastHp - 0.01) { taken += lastHp - p.hp; hits++; if (lastHp - p.hp > maxHit) { maxHit = lastHp - p.hp; maxHitT = G.t } if (st.pick) pickDmg += lastHp - p.hp } else if (p.hp > lastHp) healed += p.hp - lastHp
                lastHp = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp); if (p.hp < p.maxHp * 0.3) lowT += dt
                if (++steps % 30 === 0) await sleep(pace) // 每一遊戲秒讓出 pace 毫秒：伺服器擲骰（run_drop）的結果才來得及在戰鬥中落地（掉落的藥水要撿得到）
                void used0
            }
        } finally { performance.now = now0; joy.on = false; Math.random = rnd0; save.cls = cls0 }
        if (G.run && G.run.q) await Promise.race([G.run.q.catch(() => { }), sleep(3000)]) // 等最後幾筆伺服器擲骰回來（裝備、強化石）
        const F = G.df, u = G.pot ? { ...G.pot.used } : {}, P = window.OL_LOOT.CFG.pot
        const potGold = Object.keys(u).reduce((s, k) => s + u[k] * P.buy[k], 0), potHp = Object.keys(u).reduce((s, k) => s + u[k] * P.heal[k], 0)
        const gold = Math.floor(G.gold), clear = G.won ? F.clear : 0
        const row = { maxHit: Math.round(maxHit), maxHitT: Math.round(maxHitT), dg: D.id, df: F.name, gear, job, skill, might: +(G.st.might || 0).toFixed(2), pl: p.pl, min: +(G.t / 60).toFixed(1), tBoss: +(tBoss / 60).toFixed(1), lvBoss, kBoss, xpBoss, xpEnd: cumXp(), won: !!G.won, dead: !!p.dead, lvl: p.lvl, kills: G.kills, maxHp: Math.round(p.maxHp), dmg: Math.round(taken), hits, dmgMin: +(taken / (G.t / 60)).toFixed(1),
            r: u.pot_r | 0, o: u.pot_o | 0, w: u.pot_w | 0, potHp, potGold, gold, clear, net: gold + clear - potGold, pct: gold + clear ? +(potGold / (gold + clear) * 100).toFixed(0) : 0, minHp: +minHp.toFixed(2), lowSec: Math.round(lowT) }
        const T = G.stat || {}, pd = T.pd || {}, pp = T.pp || {}
        Object.assign(row, { end: g.state + (G.over ? '/over' : '') + (G.endless ? '/endless' : '') + (G.run && G.run.lordDone ? '/lord' : ''), cls, mag: mag || '-', seed, magLv: (G.passives && G.passives.magnet) | 0, magR: Math.round(G.st.magnet || 0),
            elites: T.el | 0, eKill: T.ek | 0, chests: T.ch | 0, bq: (T.bq || []).join('/'), scD: T.scD | 0, scP: T.scP | 0,
            xpEff: T.xpD ? +(T.xpP / T.xpD * 100).toFixed(0) : 0, goldEff: T.cD ? +(T.cP / T.cD * 100).toFixed(0) : 0, goldDrop: T.cD | 0,
            pDrop: ['pot_r', 'pot_o', 'pot_w'].map((k) => pd[k] | 0).join('/'), pGot: ['pot_r', 'pot_o', 'pot_w'].map((k) => pp[k] | 0).join('/'),
            pLeft: potN && G.pot ? ['pot_r', 'pot_o', 'pot_w'].map((k) => (G.pot.have[k] - G.pot.used[k]) | 0).join('/') : '', pickDmg: Math.round(pickDmg), slowF: slow, // pLeft：帶出去的＋撿到的－喝掉的
            tl, perHr: G.t ? Math.round((gold + clear - potGold) / (G.t / 3600)) : 0, loot: (G.loot || []).length, stones: G.stones | 0 })
        void have0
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
        if (!list.length) for (const dg of [0, 1]) for (const df of [0, 1, 2]) for (const [gear, skill] of [['white', 'poor'], ['white', 'avg'], ['blue5', 'avg'], ['purple7', 'avg'], ['red10', 'avg']]) list.push({ dg, df, gear, skill })
        const out = (window.__sim = window.__sim || [])
        for (const c of list) { try { oldAI(c.old); const r = await simRun(c); r.old = !!c.old; r.pots = c.pots !== false; out.push(r) } catch (e) { out.push({ ...c, err: String(e) }) } window.__simN = out.length; try { localStorage.setItem('__simRows', JSON.stringify(out)) } catch (_) { } } // 每場存一份：分頁當掉也不會整批遺失
        oldAI(false); window.__simDone = true
        return out
    }
    window.simRun = simRun; window.simMatrix = simMatrix; window.simOldAI = oldAI; window.SIM = { GEAR, SKILL }
})()
