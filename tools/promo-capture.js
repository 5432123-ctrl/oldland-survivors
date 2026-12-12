// 宣傳素材擷取台（開發工具，不會被遊戲載入）：在本機測試環境的真實戰鬥裡擺一群會動、會死的一般怪，
// 讓職業照平常的 AI 出手，再讓能量技在鏡頭前施放——錄到的是遊戲本身的戰鬥與特效，不是另外做的動畫。
// 用法（本機測試環境登入測試玩家、進城後，配合 tools/cdp.mjs 錄影）：
//   await import('/tools/sim-battle-page.js'); await import('/tools/fx-stage.js'); await import('/tools/promo-capture.js')
//   await promoBattle('asura', { dg: 1, zoom: 1.35 })   // 開演習戰（試玩 Lv70，不掉寶、不結算、不寫存檔）
//   promoCrowd({ n: 26 })                               // 在角色周圍放一圈一般怪（正常血量，會衝過來、會被打死）
//   promoUlt(0.4)                                       // 0.4 秒後施放能量技（錄影時當 rec 的 JS 傳入）
// 錄影期間只畫遊戲本身的畫面；測試專用的提示（試玩條、演習標記）在 promoClean() 裡隱藏，玩家的正式畫面沒有這些東西。
(() => {
    const g = window.__game
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    async function promoBattle(cls, { lv = 70, df = 0, dg = 0, zoom = 1.3, skLv = 6 } = {}) {
        await window.fxBattle(cls, lv, df, dg)
        g.zoom = zoom
        const G = g.Gx, A = g.JT[cls]
        G.sgMax = true // 錄影時不跳升級卡（升級卡會暫停戰鬥）
        if (A && skLv) { const w = { [A.adv.basic || g.CLASSES[cls].start]: skLv }; for (const k of A.skills) w[k] = skLv; window.fxGive(w); for (const k in G.cd) G.cd[k] = Math.random() } // 一場打到中段時的技能等級（四招專屬技能＋專屬普攻）
        await wait(2600) // 等開場的「守住奧蘭德」字樣淡掉
        promoClean()
        return g.gstate
    }
    // 一般怪圍一圈（正常數值，會移動、會死）；elite：放一隻精英當焦點（追蹤王與精英的技能才有目標）
    function promoCrowd({ n = 24, R = 300, type = null, elite = true, keep = false } = {}) {
        const G = g.Gx, p = G.p
        if (!keep) G.enemies.length = 0
        p.hp = p.maxHp
        const mobs = G.dg.mobs, pick = (i) => type || mobs[Math.min(mobs.length - 1, i % Math.min(3, mobs.length))]
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + Math.random() * 0.2, r = R * (0.75 + Math.random() * 0.45)
            g.spawnEnemy(pick(i), { at: [p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * 0.85] })
        }
        if (elite) { g.spawnEnemy(mobs[Math.min(2, mobs.length - 1)], { at: [p.x + 190, p.y - 40], elite: true }); const e = G.enemies[G.enemies.length - 1]; if (!e.elite) { e.elite = true; e.scale = (e.scale || 1) * 1.45; e.hp = e.maxHp = e.maxHp * 6 } }
        return G.enemies.length
    }
    function promoUlt(delay = 0.4, waves = [2.4, 4.6], n = 22) { // waves：能量技期間從外圍再湧進來的怪（秒）
        setTimeout(() => window.fxUlt(), delay * 1000)
        for (const t of waves) setTimeout(() => promoCrowd({ n, R: 420, elite: false, keep: true }), (delay + t) * 1000)
        return 'ult in ' + delay
    }
    function promoClean() {
        let st = document.getElementById('promoCss')
        if (!st) { st = document.createElement('style'); st.id = 'promoCss'; document.head.appendChild(st) }
        st.textContent = '#advtBar,.advt,#gmHud,#chat,#netDbg,#qtrack{display:none!important} .jtabs em{visibility:hidden!important}'
        for (const s of document.querySelectorAll('#advNote small')) s.textContent = s.textContent.replace('・預演', '') // 預演（測試玩家）才有的字樣
    }
    Object.assign(window, { promoBattle, promoCrowd, promoUlt, promoClean })
})()
