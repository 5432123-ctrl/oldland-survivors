// 被包圍的生存測試（開發工具，不會被遊戲載入）：站著不動，身邊一直維持一大圈終盤強度的哥布林與哥布林戰士（每 4 秒再加一隻精英戰士），沒有藥水，量固定秒數內受到的傷害。
// 用來比較近戰職業「被圍住時撐不撐得住」（武士二轉的設計目標之一）。和 sim-adv-mage.js 一樣只當相對比較的參考：真人會走位、翻滾。
// 本機測試環境（node server.mjs 5273 ＋ node tools/pg-mock.mjs 54332，src/config.js 暫時指向本機後台，不要提交）登入測試玩家後，於主控台：
//   await import('/tools/sim-battle-page.js'); await import('/tools/sim-surround.js')
//   console.table([await surround({ cls: 'kensei' }), await surround({ cls: 'swordsman' })])
// cls：二轉職業開試玩 Lv lv（自動配點）；一轉職業用「JOB 30」的模擬配點（各技能精通 5、生命 +20%，同 simRun 的 job: 30）
(() => {
    const g = window.__game
    const tk = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    async function surround({ cls = 'kensei', lv = 70, gear = 'purple7', df = 2, cards = 20, secs = 30, ring = 36, R = 150, pick = 'sane', seed = 7, hpX = 2.5, dmgX = 1.3, types = ['goblin', 'goblin', 'goblin', 'warrior'] } = {}) {
        if (g.gstate !== 'town') g.enterTown(true)
        const adv = !!g.ADV_KIT[cls]
        if (adv) g.advtStart(cls, lv); else { g.advtEnd(); g.save.cls = cls }
        const rnd0 = Math.random; let s = seed >>> 0; Math.random = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
        const now0 = performance.now
        try {
            g.start(0, df); for (let i = 0; i < 200 && g.gstate !== 'play'; i++) await new Promise((r) => setTimeout(r, 50))
            const G = g.Gx, p = G.p, GR = window.SIM.GEAR[gear]
            G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.ckId = null
            if (!adv) { const J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = 5; const pre = { knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[cls]; J0[pre + '_vit'] = 5; J0[{ knight: 'kp_sword', mage: 'mp_orb', archer: 'ap_bow', swordsman: 'sp_blade' }[cls]] = 3; G.jn = J0; G.jobLv0 = 30 }
            G.gear = { ...GR }; p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * ((G.jn.kp_vit || 0))) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); g.calcStats()
            let fake = 1e9; performance.now = () => (fake += 1e5)
            for (let i = 0; i < cards; i++) { G.lvlQueue = 1; if (g.gstate === 'levelup') g.setState('play'); g.openLevelUp(); if (g.gstate !== 'levelup') break; g.choose(window.SIM.pickCard('', pick)); if (g.gstate === 'levelup') g.setState('play') }
            G.lvlQueue = 0; if (g.gstate !== 'play') g.setState('play'); g.calcStats(); G.pot = null
            for (let i = 0; i < 600 && !G.enemies.length; i++) g.update(1 / 30)
            const type = () => types[Math.floor(Math.random() * types.length)], t0 = G.t, hp0 = p.maxHp
            G.enemies.length = 0; p.hp = p.maxHp; G.eliteT = 1e9
            let taken = 0, last = p.hp, minHp = 1, dead = 0, eT = 0, k0 = G.kills, ox = p.x, oy = p.y
            const tough = (e) => { e.hp *= hpX; e.maxHp = e.hp; e.dmg *= dmgX; return e } // 終盤的強度：哥布林地獄五分鐘左右（生命 ×2.5、傷害 ×1.3；types＝圍住你的怪，精英固定是哥布林戰士）
            const fill = () => { let near = 0; for (const e of G.enemies) if (e.hp > 0 && Math.hypot(e.x - p.x, e.y - p.y) < R * 1.6) near++; for (let i = near; i < ring; i++) { const a = Math.random() * Math.PI * 2, d = R * (0.8 + Math.random() * 0.5); tough(g.spawnEnemy(type(), { at: [p.x + Math.cos(a) * d, p.y + Math.sin(a) * d * 0.8] })) } }
            for (let f = 0; f < secs * 30; f++) {
                G.lvlQueue = 0
                if (g.gstate === 'chest') { g.chestPick(0); if (g.gstate === 'chest') g.setState('play') }
                if (g.gstate === 'levelup') { g.choose(0); if (g.gstate === 'levelup') g.setState('play') }
                if (g.gstate !== 'play' && !p.dead) g.setState('play')
                if (f % 10 === 0) fill()
                if ((eT += 1 / 30) >= 4) { eT = 0; const a = Math.random() * Math.PI * 2; tough(g.spawnEnemy('warrior', { elite: true, at: [p.x + Math.cos(a) * R, p.y + Math.sin(a) * R * 0.8] })) }
                p.x = ox; p.y = oy // 站著不動（不翻滾、不走位；技能照常自動施放）
                g.update(1 / 30)
                if (p.hp < last) taken += last - p.hp
                last = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp)
                if (p.dead || p.hp <= 0) { dead = +(G.t - t0).toFixed(1); break }
                if (f % 150 === 0) await tk()
            }
            const out = { cls, lv: adv ? lv : 'JOB30', gear, df, secs, maxHp: hp0, taken: Math.round(taken), perSec: Math.round(taken / Math.max(1, dead || secs)), pctPerSec: +(taken / Math.max(1, dead || secs) / hp0 * 100).toFixed(1), minHp: +minHp.toFixed(2), dead, kills: G.kills - k0, fx: G.fx.length, en: G.enemies.length }
            G.over = true; g.setState('over'); g.enterTown(true)
            return out
        } finally { Math.random = rnd0; performance.now = now0; if (adv) g.advtEnd() }
    }
    window.surround = surround
})()
