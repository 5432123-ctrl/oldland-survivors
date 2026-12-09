// 木樁測試（v1.11.0 戰力平衡校準）：先載入 tools/sim-battle-page.js，再在遊戲頁的 console 載入這個檔案。
//   在演習場次裡，用指定的選卡策略把技能長到指定張數（或直接指定舊版的技能等級），然後清掉所有怪物、
//   對站著不動的木樁量每秒傷害。不開伺服器場次、不掉寶、不結算。
//   dummyRun({ cls, pool, gear, job, cards, pick, secs, mode, luck, aw, fix })
//     mode：'single' = 一隻精英木樁（王戰的單體輸出）；'pack' = 12 隻一般木樁圍在身邊（清怪的範圍輸出）
//     pick：rnd／sane／opt／xd／xs（見 sim-battle-page.js 的 smartPick）；luck：卡片品質權重暫時改成 20/25/25/20/10（運氣特別好）
//     aw：高階強化覺醒（紅裝 +15 一身的大約能力）；fix：舊版用 { weapons: {...}, passives: {...} } 直接指定等級
(() => {
    const g = window.__game
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const sleep = async (ms) => { const t = Date.now() + ms; while (Date.now() < t) await tick() }
    const AWX = { as: 18, ba: 30, critd: 50, fury: 15, echo: 10, hpP: 18, slam: 8, touch: 8, dr: 5, spd: 6, dash: 10, regen: 0.8, lifek: 0.3, crit: 5, dmg: 9, cdr: 6, boss: 12 }
    async function begin(cls, pool, gear, job, aw) {
        if (g.state !== 'town') g.enterTown(true)
        g.save.cls = cls; g.start(0, 0); for (let i = 0; i < 200 && g.state !== 'play'; i++) await sleep(50)
        const G = g.G, p = G.p, GR = window.SIM.GEAR[gear]
        G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.ckId = null
        if (job) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; const pre = { knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[cls]; J0[pre + '_vit'] = job >= 30 ? 5 : 3; if (job >= 30) J0[{ knight: 'kp_sword', mage: 'mp_orb', archer: 'ap_bow', swordsman: 'sp_blade' }[cls]] = 3; G.jn = J0; G.jobLv0 = job }
        if (pool) G.pool = pool.slice()
        G.gear = { ...GR }; if (aw) G.aw = { ...AWX }
        p.maxHp = p.hp = Math.round(G.C.hp + (GR.hp || 0)); g.calcStats()
        return G
    }
    function grow(G, cards, pick) {
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000)
        try {
            for (let i = 0; i < cards; i++) {
                G.lvlQueue = 1; if (g.state === 'levelup') g.setState('play'); g.openLevelUp()
                if (g.state !== 'levelup') break
                g.choose(window.SIM.pickCard('', pick)); if (g.state === 'levelup') g.setState('play')
            }
        } finally { performance.now = now0 }
        G.lvlQueue = 0; if (g.state !== 'play') g.setState('play'); g.calcStats()
    }
    window.dummyRun = async ({ cls = 'knight', pool, gear = 'white', job = 0, cards = 49, pick = 'rnd', secs = 30, mode = 'single', luck = false, aw = false, fix = null } = {}) => {
        const W0 = g.SG_W ? g.SG_W.slice() : null
        if (luck && g.SG_W) g.SG_W.splice(0, 5, 20, 25, 25, 20, 10)
        let G
        try {
            G = await begin(cls, pool, gear, job, aw)
            if (fix) { for (const k in fix.weapons || {}) G.weapons[k] = fix.weapons[k]; if (fix.passives) G.passives = { ...fix.passives }; g.calcStats() }
            else if (g.SG) grow(G, cards, pick)
            else { const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000); try { for (let i = 0; i < cards; i++) { G.lvlQueue = 1; if (g.state === 'levelup') g.setState('play'); g.openLevelUp(); if (g.state !== 'levelup') break; g.choose(Math.floor(Math.random() * (g.choices || [1]).length)); if (g.state === 'levelup') g.setState('play') } } finally { performance.now = now0 } G.lvlQueue = 0; g.setState('play'); g.calcStats() }
        } finally { if (W0) g.SG_W.splice(0, 5, ...W0) }
        const p = G.p
        // 等第一隻怪出現，拿它當木樁的樣板
        for (let i = 0; i < 600 && !G.enemies.length; i++) g.update(1 / 30)
        const tpl = G.enemies[0], n = mode === 'pack' ? 12 : 1, dums = []
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2, R = mode === 'pack' ? 70 + (i % 3) * 55 : 95
            const e = { ...tpl, id: 60000 + i, d: { ...tpl.d, still: 1, dmg: 0, spd: 0, ranged: false, fast: 0, boss: false }, hp: 1e9, maxHp: 1e9, dmg: 0, spd: 0, elite: mode !== 'pack', scale: mode !== 'pack' ? 1.45 : 1, r: tpl.r * (mode !== 'pack' ? 1.4 : 1), hurt: 0, slow: 0, freeze: 0, burn: 0, burnD: 0, burnAcc: 0, lg: 0, fixed: null, kx: 0, ky: 0, hx: Math.cos(a) * R, hy: Math.sin(a) * R * 0.75 }
            dums.push(e)
        }
        G.enemies.length = 0; G.enemies.push(...dums)
        const t0 = 30; let dealt = 0
        for (let f = 0; f < secs * 30; f++) {
            G.t = t0; p.hp = p.maxHp; G.lvlQueue = 0
            if (g.state === 'chest') { g.chestPick(0); if (g.state === 'chest') g.setState('play') }
            if (g.state !== 'play') g.setState('play')
            for (let i = G.enemies.length - 1; i >= 0; i--) if (!dums.includes(G.enemies[i])) G.enemies.splice(i, 1)
            for (const e of dums) { e.x = p.x + e.hx; e.y = p.y + e.hy; e.kx = e.ky = 0; if (e.hp <= 0 || e.hp < 1e8) { dealt += 1e9 - e.hp; e.hp = 1e9 } if (G.enemies.indexOf(e) < 0) G.enemies.push(e) }
            g.update(1 / 30)
            if (f % 300 === 0) await tick()
        }
        for (const e of dums) dealt += 1e9 - Math.max(0, e.hp)
        const out = { cls, gear, job, pick, cards, mode, luck, aw, dps: Math.round(dealt / secs), lv: Object.values(G.weapons).reduce((a, b) => a + b, 0), might: +(G.st.might || 0).toFixed(2), sgV: G.sgV || 1, hp: Math.round(p.maxHp), regen: +(G.st.regen || 0).toFixed(2),
            build: G.gw ? Object.keys(G.weapons).map((k) => k + G.weapons[k] + ':' + g.sgSummary(k).join(',')).join(' | ') : Object.keys(G.weapons).map((k) => k + G.weapons[k]).join(' ') }
        G.pot = null; G.over = true; g.setState('over'); g.enterTown(true)
        return out
    }
    // 一次跑多組，結果放在 window.__dm（JS 工具 45 秒逾時：背景跑、再輪詢 window.__dmDone）
    window.dummyMany = async (list) => { window.__dm = []; window.__dmDone = false; for (const c of list) { try { window.__dm.push(await dummyRun(c)) } catch (e) { window.__dm.push({ ...c, err: String(e && e.stack || e).slice(0, 300) }) } } window.__dmDone = true }
})()
