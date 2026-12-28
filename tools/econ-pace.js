// 副本節奏 × 經濟的期望值計算（開發工具，不會被遊戲載入）。在本機遊戲頁的主控台執行：
//   await import('/tools/econ-pace.js'); econPace(beforeRows, afterRows, { before: { cfg }, after: { cfg } })
// 掉寶一律用真實掉落表（window.OL_LOOT.CFG 或傳進來的設定）乘上「每場判定次數」算期望值，不用少量模擬的隨機結果；
// 每場的判定次數（精英、王、終局王、通關率、時間、拾取金幣、藥水花費）取自 tools/sim-battle-page.js 的模擬列（同副本×難度×裝備的平均）。
// 每小時 = 每場 × 每小時場數；每小時場數 = 60 ÷（真人一場時間 ＋ 整備時間），失敗的場次只算到王前的產出。
(() => {
    const L = window.OL_LOOT
    const avg = (a, f) => (a.length ? a.reduce((s, r) => s + f(r), 0) / a.length : 0)
    // 討伐寶箱（小瑪莉）一次轉動的期望：各品質裝備機率、道具期望數量。2026-12-28 取消：新設定沒有盤面，期望是 0；傳入取消前的設定時照算
    function spinEV(cfg, dg, d) {
        if (!cfg.dg[dg].board) return { q: [0, 0, 0, 0, 0, 0], it: {} }
        const B = L.at(cfg.dg[dg].board, d), q = [0, 0, 0, 0, 0, 0]; let gp = 0, cells = 0
        for (const [qq, mn, mx, pct] of B.g) { if (qq > cfg.qmax) continue; const n = (mn + mx) / 2; q[qq] += n * pct; gp += n * pct; cells += n }
        const left = 100 - gp, nm = 20 - cells, it = {}
        // 道具格：每種先放一格，其餘依權重；機率依權重分配剩下的 left%
        const per = B.m.map((m) => 1 + Math.max(0, nm - B.m.length) * m[2] / B.m.reduce((s, x) => s + x[2], 0)), tw = B.m.reduce((s, m, i) => s + m[2] * per[i], 0)
        B.m.forEach((m, i) => { it[m[0]] = (it[m[0]] || 0) + (left / 100) * (m[2] * per[i] / tw) * m[1] })
        return { q: q.map((x) => x / 100), it }
    }
    // 一場的期望產出（won = 這場有沒有打倒終局王）
    function perRun(cfg, dgId, d, r, o) {
        const D = cfg.dg[dgId], pe = L.at(D.pe || cfg.pe, d), pk = L.at(D.pk || cfg.pk, d), pl = L.at(D.pl || cfg.pl, d)
        const Lr = r.won ? 1 : 0, E = r.elites, K = (r.min * 60 >= o.kt ? 1 : 0) + (d === 2 && Lr ? 1 : 0) // 一般王：活到 kt 秒就算打倒（模擬列沒有記錄），地獄終局多一隻
        const src = { elite: pe.map((p) => (E * p) / 100), king: pk.map((p) => (K * p) / 100), lord: pl.map((p) => (Lr * p) / 100), spin: [0, 0, 0, 0, 0, 0] }
        const sp = spinEV(cfg, dgId, d), paid = D.board ? o.paidSpins : 0, spins = D.board ? Lr * (1 + paid) : 0
        src.spin = sp.q.map((p) => p * spins)
        const gear = [0, 1, 2, 3, 4, 5].map((q) => src.elite[q] + src.king[q] + src.lord[q] + src.spin[q])
        const stones = (Lr ? L.at(D.sc, d) : 0) + E * L.at(D.se, d) + (K + Lr) * L.at(D.sb, d) + spins * (sp.it.stone || 0)
        const purse = spins * ((sp.it.purse || 0) * cfg.val.purse + (sp.it.purse2 || 0) * cfg.val.purse2)
        const books = spins * (sp.it.jobbook || 0)
        const clearG = Lr ? L.at(D.clear, d) : 0
        const spinGold = paid ? Lr * paid * o.goldShare * L.at(D.spin, d) : 0, spinDia = paid ? Lr * paid * (1 - o.goldShare) * L.at(L.at(D.spind, 0), d) : 0
        const P = cfg.pot, potDrop = E * P.drop.reduce((s, [k, p, n]) => s + p * n * P.buy[k], 0) // 精英掉的藥水（等值金幣）
        const potCost = r.potGold * o.potHuman
        const J = cfg.job, mobs = Math.min(r.kills, L.at(J.cap, d), r.min * 60 * L.at(J.mps, d))
        const job = ((mobs * J.kill.mob + E * J.kill.elite + K * J.kill.king + Lr * J.kill.lord) * L.at(J.df, d) + (Lr ? L.at(J.clear, d) : 0)) * J.rate + books * J.book
        const sell = gear.reduce((s, n, q) => s + n * L.SELL2[q], 0)
        return { gear, src, stones, gold: r.gold, clearG, purse, spinGold, spinDia, spins, potCost, potDrop, job, sell, net: r.gold + clearG + purse - potCost - spinGold }
    }
    // 一組（副本×難度×裝備）的每場與每小時：rows = 同條件的模擬列
    function block(cfg, dgId, d, rows, o) {
        const win = avg(rows, (r) => (r.won ? 1 : 0))
        const fail = rows.filter((r) => !r.won), ok = rows.filter((r) => r.won)
        const botMin = avg(ok.length ? ok : rows, (r) => r.min)
        const humanMin = botMin * o.human, failMin = humanMin * 0.7
        const runMin = win * humanMin + (1 - win) * failMin + o.prep
        const rph = 60 / runMin
        const ev = rows.map((r) => perRun(cfg, dgId, d, r, o))
        const m = (f) => avg(ev, f)
        const per = { gear: [0, 1, 2, 3, 4, 5].map((q) => m((e) => e.gear[q])), stones: m((e) => e.stones), gold: m((e) => e.gold), clearG: m((e) => e.clearG), purse: m((e) => e.purse),
            spinGold: m((e) => e.spinGold), spinDia: m((e) => e.spinDia), spins: m((e) => e.spins), potCost: m((e) => e.potCost), potDrop: m((e) => e.potDrop), job: m((e) => e.job), sell: m((e) => e.sell), net: m((e) => e.net),
            src: Object.fromEntries(['elite', 'king', 'lord', 'spin'].map((k) => [k, [0, 1, 2, 3, 4, 5].map((q) => m((e) => e.src[k][q]))])) }
        const hr = (x) => x * rph
        return { win, botMin, humanMin, rph, lvl: avg(ok.length ? ok : rows, (r) => r.lvl), lvBoss: avg(rows, (r) => r.lvBoss), elites: avg(rows, (r) => r.elites), chests: avg(rows, (r) => r.chests), scrolls: avg(rows, (r) => r.scD),
            per, hr: { gear: per.gear.map(hr), stones: hr(per.stones), net: hr(per.net), job: hr(per.job), spins: hr(per.spins), potCost: hr(per.potCost), gold: hr(per.gold + per.clearG + per.purse), sell: hr(per.sell), spinGold: hr(per.spinGold), spinDia: hr(per.spinDia), chests: hr(avg(rows, (r) => r.chests)), elites: hr(avg(rows, (r) => r.elites)), scrolls: hr(avg(rows, (r) => r.scD)), potDrop: hr(per.potDrop),
                src: Object.fromEntries(Object.entries(per.src).map(([k, v]) => [k, v.map(hr)])) } }
    }
    function econPace(before, after, o = {}) {
        const opt = { prep: 1.5, human: 1, potHuman: 0.5, paidSpins: 0.16, goldShare: 0.5, ...o.opt }
        const out = []
        for (const dgId of ['goblin', 'crypt']) for (const d of [0, 1, 2]) for (const tag of ['under', 'match', 'over']) {
            const f = (rows) => rows.filter((r) => r.dg === dgId && ['普通', '困難', '地獄'][d] === r.df && r.tag === tag && !r.err && (r.cls || 'knight') === (o.cls || 'knight'))
            const b = f(before), a = f(after); if (!b.length || !a.length) continue
            out.push({ dg: dgId, d, tag, gear: a[0].gear, B: block((o.before || {}).cfg || L.CFG, dgId, d, b, { ...opt, kt: 300, ...(o.before || {}) }), A: block((o.after || {}).cfg || L.CFG, dgId, d, a, { ...opt, kt: 180, ...(o.after || {}) }) })
        }
        return out
    }
    window.econPace = econPace; window.econSpinEV = spinEV
})()
