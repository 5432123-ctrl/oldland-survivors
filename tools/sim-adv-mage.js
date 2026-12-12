// 法師二轉（魔導士／咒術師／聖靈使）的戰鬥模擬（開發工具，不會被遊戲載入）。
// 本機測試環境（node server.mjs 5273 ＋ node tools/pg-mock.mjs 54332，src/config.js 暫時指向本機後台，不要提交）登入測試玩家後，於主控台：
//   await import('/tools/sim-battle-page.js'); await import('/tools/sim-adv-mage.js')
//   const r = await advSim({ cls: 'cleric', lv: 70, df: 2, gear: 'purple7' }); console.table([r])
// 用二轉試玩（演習）跑：不開伺服器場次、不掉寶、不結算、不給 JOB 經驗。機器人走位比真人差，只當相對比較的參考。
// 除了 simRun 的欄位，另外記錄：魔力技施放次數（ult）、第一次施放的時間（ult1）、場上特效／投射物／敵人的最高數量、例外（errs）。
(() => {
    const g = window.__game
    // build：'auto'（試玩的推薦配點）、或 { 節點: 等級 }（會先清空再照順序學，學不起的略過）；load：攜帶的四招
    async function advSim({ cls = 'archmage', lv = 70, dg = 0, df = 0, gear = 'purple7', skill = 'avg', maxMin = 14, pick = 'sane', bd = null, build = 'auto', load = null, seed = 0, mech = '' } = {}) {
        if (!window.simRun) throw new Error('先載入 /tools/sim-battle-page.js')
        g.advtStart(cls, lv)
        const r = g.jobRec(cls)
        if (build !== 'auto') { r.n = {}; for (const [id, n] of Object.entries(build)) for (let i = 0; i < n; i++) if (!g.jobWhy || !g.jobWhy(cls, id)) r.n[id] = (r.n[id] || 0) + 1 }
        if (load) r.load = load.slice()
        const K = g.ADV_KIT[cls], u0 = K.ult, errs = []
        let ults = 0, ult1 = 0, pk = { fx: 0, shots: 0, en: 0, pend: 0 }
        K.ult = function () { ults++; if (!ult1) ult1 = Math.round(g.Gx.t); return u0.apply(this, arguments) }
        const oe = (e) => { if (errs.length < 8) errs.push(String((e.error && e.error.stack) || e.message || e).slice(0, 300)) }
        window.addEventListener('error', oe)
        const peak = setInterval(() => { const G = g.Gx; if (!G || G.demo) return; pk.fx = Math.max(pk.fx, G.fx.length); pk.shots = Math.max(pk.shots, G.shots.length); pk.en = Math.max(pk.en, G.enemies.length); pk.pend = Math.max(pk.pend, G.pending.length) }, 50)
        const up0 = g.update; let maxMs = 0
        try {
            const row = await window.simRun({ cls, dg, df, gear, skill, maxMin, pick, bd, seed, mech, pace: 4 })
            return Object.assign({ cls, lv, build: build === 'auto' ? 'auto' : 'custom', load: (r.load || []).join('/'), ult: ults, ult1, dps: row.min ? Math.round(row.dealt / (row.min * 60)) : 0, pkFx: pk.fx, pkShots: pk.shots, pkEn: pk.en, pkPend: pk.pend, errs: errs.join(' | ') }, row)
        } finally { K.ult = u0; clearInterval(peak); window.removeEventListener('error', oe); g.advtEnd(); void up0; void maxMs }
    }
    window.advSim = advSim
    // 純單體 BOSS 戰（木樁）：沒有小怪可殺（每一幀清掉新刷出的怪，不算擊殺）、木樁不攻擊（沒有受傷的能量）——最不利於累積能量的情況。
    //   和 sim-dummy-page.js 不同：遊戲時間照常前進（二轉的計時、預算、持續效果都靠 G.t）。cards = 先用 sane 策略長幾張卡（模擬王戰時的戰場成長）
    //   cls 是一轉職業（mage／knight…）時不開試玩，用帳號的技能樹。回傳每秒傷害、魔力技／鬥氣技次數與第一次的秒數
    // src：true 時依 G.src 把傷害分到各來源（沒標來源的記在 '?'），回傳 by（百分比）
    async function advDummy({ cls = 'archmage', lv = 70, gear = 'purple7', cards = 30, secs = 120, pick = 'sane', df = 0, hurt = 0, pool = null, noUlt = false, src = false } = {}) {
        const tk = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
        if (g.gstate !== 'town') g.enterTown(true)
        const adv = !!g.ADV_KIT[cls]
        if (adv) g.advtStart(cls, lv); else { g.advtEnd(); g.save.cls = cls }
        const K = adv ? g.ADV_KIT[cls] : null, u0 = K && K.ult; let ults = 0, ult1 = 0, t0 = 0
        if (K) K.ult = function () { ults++; if (!ult1) ult1 = +(g.Gx.t - t0).toFixed(1); return u0.apply(this, arguments) }
        try {
            g.start(0, df); for (let i = 0; i < 200 && g.gstate !== 'play'; i++) await new Promise((r) => setTimeout(r, 50))
            const G = g.Gx, p = G.p, GR = window.SIM.GEAR[gear]
            G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.ckId = null
            if (pool) G.pool = pool.slice() // pool：只帶這幾招（量單招的貢獻）
            G.gear = { ...GR }; p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); g.calcStats()
            const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1e5) // 跳過選卡的防誤觸延遲
            try { for (let i = 0; i < cards; i++) { G.lvlQueue = 1; if (g.gstate === 'levelup') g.setState('play'); g.openLevelUp(); if (g.gstate !== 'levelup') break; g.choose(window.SIM.pickCard('', pick)); if (g.gstate === 'levelup') g.setState('play') } } finally { performance.now = now0 }
            G.lvlQueue = 0; if (g.gstate !== 'play') g.setState('play'); g.calcStats()
            for (let i = 0; i < 600 && !G.enemies.length; i++) g.update(1 / 30)
            const tpl = G.enemies[0]
            const dum = { ...tpl, id: 61000, d: { ...tpl.d, still: 1, dmg: 0, spd: 0, ranged: false, fast: 0, boss: false }, hp: 1e9, maxHp: 1e9, dmg: 0, spd: 0, elite: true, scale: 1.45, r: tpl.r * 1.4, hurt: 0, slow: 0, freeze: 0, burn: 0, hx: 0, hy: -95 }
            const by = {}
            if (src) { let hp = dum.hp; Object.defineProperty(dum, 'hp', { get: () => hp, set: (v) => { if (v < hp) { const k = G.src || (G.ovT > 0 ? '?ult' : '?'); by[k] = (by[k] || 0) + (hp - v) } hp = v }, configurable: true, enumerable: true }) }
            G.enemies.length = 0; G.enemies.push(dum); G.ovC = 0; G.ovT = 0; G.fury = 0; ults = 0; ult1 = 0; t0 = G.t
            let dealt = 0, k0 = G.kills, hurtAcc = 0
            for (let f = 0; f < secs * 30; f++) {
                p.hp = p.maxHp; G.lvlQueue = 0; G.eliteT = 1e9; if (noUlt) G.ovC = 0
                if (g.gstate === 'chest') { g.chestPick(0); if (g.gstate === 'chest') g.setState('play') }
                if (g.gstate === 'levelup') { g.choose(0); if (g.gstate === 'levelup') g.setState('play') }
                if (g.gstate !== 'play') g.setState('play')
                for (let i = G.enemies.length - 1; i >= 0; i--) if (G.enemies[i] !== dum && !G.enemies[i].ally) G.enemies.splice(i, 1)
                G.boss = null; dum.x = p.x + dum.hx; dum.y = p.y + dum.hy; dum.kx = dum.ky = 0
                if (dum.hp < 1e8) { dealt += 1e9 - dum.hp; dum.hp = 1e9 }
                if (G.enemies.indexOf(dum) < 0) G.enemies.push(dum)
                if (hurt && (hurtAcc += 1 / 30) >= hurt) { hurtAcc = 0; g.hurtPlayer(p.maxHp * 0.06, 0, 0) } // hurt：每 hurt 秒被王打一下（6% 最大生命）
                g.update(1 / 30)
                if (f % 150 === 0) await tk()
            }
            dealt += 1e9 - Math.max(0, dum.hp)
            const out = { cls, lv: adv ? lv : (g.jobRec(cls) || {}).lv, gear, cards, secs, hurt, dps: Math.round(dealt / secs), ult: ults, ult1, kills: G.kills - k0, might: +(G.st.might || 0).toFixed(2), pkFx: G.fx.length, pend: G.pending.length, souls: G.souls | 0, csh: Math.round(G.csh || 0), build: Object.keys(G.weapons).map((k) => k + G.weapons[k]).join(' ') }
            if (!adv) out.ovN = G.ovN | 0
            if (src) { const tot = Object.values(by).reduce((a, b) => a + b, 0) || 1; out.by = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + Math.round(v / tot * 100) + '%').join(', ') }
            G.pot = null; G.over = true; g.setState('over'); g.enterTown(true)
            return out
        } finally { if (K) K.ult = u0; if (adv) g.advtEnd() }
    }
    window.advDummy = advDummy
})()
