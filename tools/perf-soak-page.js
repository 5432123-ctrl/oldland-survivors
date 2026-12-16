// 長時間遊玩耐久測試的頁面端（開發工具，遊戲不會載入）：由 tools/perf-soak.mjs 注入。
// 一個循環＝城鎮走動 → 出征（真實的 requestAnimationFrame 主迴圈、即時速度）→ 機器人走位與選卡 → 撤退結算 → 結算畫面 → 按「返回城鎮」。
// 機器人沿用 tools/sim-battle-page.js 的走位（SIM.steer）；生命低於 35% 時補到 80%（代替喝藥水，讓每一場都打到設定的時間）。
// 未登入（本機演習）：不開伺服器場次、不掉寶、不存檔、不連大廳；量的是用戶端本身的資源累積。
(() => {
    const g = window.__game, S = window.__soak
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
    const st = { t: 0, a: 0, side: 1, near: 1e9 }
    let bot = null, raf0 = window.requestAnimationFrame
    function botOn(kind) {
        bot = kind; let last = performance.now()
        const f = (now) => {
            if (!bot) return
            const dt = Math.min(0.05, (now - last) / 1000); last = now
            const s = g.state, G = g.Gx, j = g.joy
            try {
                if (bot === 'battle' && G && G.p) {
                    if (s === 'levelup') g.choose(0)
                    else if (s === 'chest') g.chestPick(0)
                    if (G.p.hp < G.p.maxHp * 0.35) G.p.hp = G.p.maxHp * 0.8
                    window.SIM.steer(G, window.SIM.SKILL.avg, st, dt, '')
                    j.on = true; j.ox = j.oy = 0; j.x = Math.cos(st.a) * 60; j.y = Math.sin(st.a) * 60
                } else if (bot === 'town' && s === 'town') {
                    st.a += (Math.random() - 0.5) * 0.3; j.on = true; j.ox = j.oy = 0; j.x = Math.cos(st.a) * 50; j.y = Math.sin(st.a) * 50
                    const p = g.T && g.T.p; if (p && (p.x < 300 || p.x > 1500 || p.y < 400 || p.y > 1250)) st.a = Math.atan2(800 - p.y, 900 - p.x)
                }
            } catch (e) { S.botErr = String(e) }
            raf0.call(window, f)
        }
        raf0.call(window, f)
    }
    function botOff() { bot = null; g.joy.on = false }
    async function waitState(want, ms) { const t = Date.now() + ms; while (Date.now() < t) { if (want.includes(g.state)) return true; await sleep(100) } return false }
    // 一個完整循環
    async function cycle({ dg = 0, df = 2, cls = 'knight', runSec = 180, overSec = 6, townSec = 20 } = {}) {
        const r = { dg, df, cls, t0: Date.now() }
        if (g.state !== 'town') { g.enterTown(true); await sleep(500) }
        botOn('town'); await sleep(townSec * 1000); botOff()
        const C = g.CLASSES[cls]
        if (C && C.base) g.advtStart(cls, 70); else { g.advtEnd && g.advtEnd(); g.save.cls = cls }
        g.start(dg, df)
        if (!(await waitState(['play'], 60000))) { r.err = 'no play: ' + g.state; return r }
        r.load = Date.now() - r.t0 - townSec * 1000
        botOn('battle')
        const t1 = Date.now() + runSec * 1000
        while (Date.now() < t1) { await sleep(500); if (g.state === 'over') break }
        botOff()
        const G = g.Gx; r.gt = G ? Math.round(G.t) : 0; r.kills = G ? G.kills : 0; r.lvl = G && G.p ? G.p.lvl : 0
        if (g.state !== 'over') { if (G) G.quit = true; try { g.gameOver() } catch (e) { r.overErr = String(e) } }
        await waitState(['over'], 5000); await sleep(overSec * 1000)
        const b = document.getElementById('btnMenu'); if (b && !b.disabled) b.click(); else { r.menuBtn = b ? 'disabled' : 'missing'; g.enterTown(true) }
        await waitState(['town'], 10000); r.end = g.state; r.ms = Date.now() - r.t0
        return r
    }
    // 目前狀態的快照（輕量，每 20 秒一次）
    function sample() {
        const G = g.Gx, PG = g.PG || {}, IMG = g.IMG || {}, seen = new Set()
        let ipx = 0, pages = 0
        const add = (im) => { if (!im || seen.has(im)) return; seen.add(im); ipx += (im.naturalWidth || im.width || 0) * (im.naturalHeight || im.height || 0) }
        for (const k in IMG) add(IMG[k]); for (const k in PG) for (const im of PG[k] || []) { add(im); pages++ }
        let cn = 0, cpx = 0; const big = {}
        for (const w of S.cv) { const c = w.deref(); if (!c) { S.cv.delete(w); continue } if (!c.width || !c.height) continue; cn++; cpx += c.width * c.height; if (c.width * c.height >= 250000) { const k = c.width + 'x' + c.height; big[k] = (big[k] || 0) + 1 } }
        let au = 0; for (const w of S.au) { if (!w.deref()) S.au.delete(w); else au++ }
        const gaps = S.gaps.splice(0), sorted = gaps.slice().sort((a, b) => a - b), q = (p) => (sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))].toFixed(1) : 0)
        const lt = S.lt.splice(0)
        const len = (k) => (G && G[k] ? G[k].length : 0)
        const ls = {}; for (const [k, v] of S.ls) if (v > 0) ls[k] = v
        const raf = S.raf, rafCb = Object.fromEntries(S.rafCb); S.raf = 0; S.rafCb.clear()
        const N = g.NET || {}, SP = g.SPEC || {}
        return {
            state: g.state, frames: gaps.length, fps: gaps.length ? +(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length)).toFixed(1) : 0, gp50: q(0.5), gp95: q(0.95), gp99: q(0.99), g33: gaps.filter((x) => x > 33.4).length, g50: gaps.filter((x) => x > 50).length,
            lt: lt.length, ltMs: lt.reduce((a, b) => a + b, 0), raf, rafCb,
            en: len('enemies'), fx: len('fx'), sh: len('shots'), es: len('eshots'), gm: len('gems'), it: len('items'), nu: len('nums'), co: len('corpses'), tg: len('telegraphs'),
            imgMB: +(ipx * 4 / 1048576).toFixed(1), pages, pgKeys: Object.keys(PG).length, imgKeys: Object.keys(IMG).length,
            cvN: cn, cvMade: S.cvMade || 0, cvMB: +(cpx * 4 / 1048576).toFixed(1), cvBig: big, au, an: { ...S.an }, actx: S.ctx, ws: S.ws, wsOpen: S.wsOpen,
            iv: S.iv.size, ivList: [...S.iv.values()], to: S.toLive(), toSet: S.toSet, lsAdd: S.lsAdd, lsDel: S.lsDel, ls,
            others: N.others ? N.others.size : 0, specV: SP.viewers ? SP.viewers.size : 0, specFx: SP.fx ? SP.fx.length : 0, specNums: SP.nums ? SP.nums.length : 0,
            dom: document.getElementsByTagName('*').length, chat: (document.getElementById('chatLog') || { children: [] }).children.length, botErr: S.botErr || ''
        }
    }
    window.soak = { cycle, sample, botOn, botOff }
})()
