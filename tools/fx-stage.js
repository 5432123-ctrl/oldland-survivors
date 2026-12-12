// 特效觀察台（開發工具，不會被遊戲載入）：在真的戰鬥畫面裡擺好幾隻不動、打不死的怪，指定技能與等級，
// 前進固定的遊戲時間後「定格」（畫面照常繪製、時間不前進），方便截圖檢查每一招的特效、方向、圖層與大小。
// 本機測試環境登入測試玩家、開好二轉試玩後，於主控台：
//   await import('/tools/sim-battle-page.js'); await import('/tools/fx-stage.js')
//   await fxBattle('bloodarcher', 70, 1)          // 開一場演習（試玩 Lv70、困難）
//   fxStage({ n: 8, R: 220 }); fxGive({ bbow: 10, bsac: 10 }); fxCast('bsac'); fxStep(0.4)   // 擺怪、給技能、只放這一招、前進 0.4 秒後定格
//   fxUlt(); fxStep(0.5)                           // 能量技
//   fxStep(…) 再前進；fxPlay() 解除定格（回到即時）
(() => {
    const g = window.__game
    const freeze = () => g.setState('freeze') // 不是任何既有狀態：主迴圈只繪製、不更新
    async function fxBattle(cls, lv = 70, df = 1, dg = 0) {
        if (g.gstate !== 'town') g.enterTown(true)
        g.advtStart(cls, lv); g.start(dg, df)
        for (let i = 0; i < 100 && g.gstate !== 'play'; i++) await new Promise((r) => setTimeout(r, 50))
        return g.gstate
    }
    // 擺怪：n 隻圍成一圈（R），或 line 排成一列；type 預設副本的第三種怪
    function fxStage({ n = 8, R = 200, line = false, type = null, elite = false } = {}) {
        const G = g.Gx, p = G.p
        G.enemies.length = 0; G.fx.length = 0; if (G.shots) G.shots.length = 0; G.pending.length = 0; if (G.nums) G.nums.length = 0; if (G.corpses) G.corpses.length = 0
        p.inv = 0; p.god = 0; p.hp = p.maxHp
        const mob = type || G.dg.mobs[Math.min(2, G.dg.mobs.length - 1)]
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2, at = line ? [p.x + 160 + i * 48, p.y + (i % 2 ? -24 : 24)] : [p.x + Math.cos(a) * R, p.y + Math.sin(a) * R * 0.8]
            g.spawnEnemy(mob, { at }); const e = G.enemies[G.enemies.length - 1]; e.spd = 0; e.hp = e.maxHp = 1e7; e.dmg = 0
            if (elite && i === 0) { e.elite = true; e.scale = 1.5 }
        }
        return G.enemies.length
    }
    function fxGive(w) { const G = g.Gx; for (const [k, v] of Object.entries(w)) { G.weapons[k] = v; G.cd[k] = 99 } g.calcStats(); return Object.entries(G.weapons).map(([k, v]) => k + v).join(' ') }
    function fxCast(...ks) { const G = g.Gx; for (const k in G.cd) G.cd[k] = 99; for (const k of ks) G.cd[k] = 0 }
    function fxUlt() { const G = g.Gx, K = g.ADV_KIT[G.cls]; G.ovT = 0; G.fury = 1; G.ovC = G.ovNeed; if (K) K.ult() } // 直接施放二轉的能量技／鬥氣技
    // 前進 secs 秒（怪不動、不死；玩家滿血），然後定格。回傳場上的特效種類與數量
    function fxStep(secs = 0.3) {
        if (g.gstate === 'freeze') g.setState('play')
        const G = g.Gx
        for (let f = 0; f < Math.round(secs * 30); f++) { G.p.hp = G.p.maxHp; for (const e of G.enemies) { e.spd = 0; if (e.hp < 1e6) e.hp = 1e7 } g.update(1 / 30); if (g.gstate !== 'play') break }
        freeze()
        return G.fx.map((f) => (f.type === 'spr' ? f.key : f.type)).reduce((a, k) => ((a[k] = (a[k] || 0) + 1), a), {})
    }
    function fxPlay() { if (g.gstate === 'freeze') g.setState('play') }
    Object.assign(window, { fxBattle, fxStage, fxGive, fxCast, fxUlt, fxStep, fxPlay })
})()
