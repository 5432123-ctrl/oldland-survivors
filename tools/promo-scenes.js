// 行銷實機錄影的演出腳本（開發工具，不會被遊戲載入；tools/promo-batch.mjs 在隔離的本機環境載入它）。2026-12-15 XD-006 新增。
// 和 promo-capture.js（二轉演習戰＋圍怪＋能量技）不同，這裡錄的是「一般玩家真的會看到的畫面」：
//   - 戰鬥用真的出征（g.start → 本機 PGlite 後台開場次、擲掉落），不是演習；職業、JOB 等級、裝備照新手到中期的樣子設定（數字取自 tools/sim-battle-page.js 的 GEAR 表）。
//   - 「打到中段」用遊戲自己的 update() 加速跑到那個時間點（同一套自動操作與選卡），不憑空疊技能等級；開錄後才回到即時。
//   - 錄影中的操作由 psAuto 即時控制搖桿（和 sim-battle-page 的機器人同一套走位），升級卡與戰地寶箱停一下再選，讓畫面看得到三選一。
//   - 城鎮、建立角色、新手引導、鐵匠、技能樹、討伐委託都是遊戲本身的畫面與流程；只用 CSS 藏掉聊天與測試用元素（psClean）。
// 需要先 import('/tools/sim-battle-page.js')（走位與選卡）。
(() => {
    const g = window.__game
    const wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const SQL = (q) => fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
    const local = () => /^http:\/\/localhost:/.test((window.OL_CONFIG || {}).supabaseUrl || '')
    const until = async (f, ms = 15000) => { const t = Date.now() + ms; while (Date.now() < t) { if (f()) return true; await wait(100) } return false }
    // 新手到中期的能力（tools/sim-battle-page.js GEAR；那張表是用 src/loot.js 的實際裝備算出的套裝能力）
    const GEAR = () => window.SIM.GEAR
    const JOBK = { knight: ['kp', 'kp_sword'], mage: ['mp', 'mp_orb'], archer: ['ap', 'ap_bow'], swordsman: ['sp', 'sp_blade'] }

    // ── 畫面整理：只藏聊天、測試用元素與玩家個資會出現的地方（遊戲本身的 HUD 照常） ──
    function psClean({ quest = false, chat = false, hint = false } = {}) { // quest／hint：新手引導的任務追蹤與提示卡（只有新手引導題材要顯示）
        let st = document.getElementById('psCss')
        if (!st) { st = document.createElement('style'); st.id = 'psCss'; document.head.appendChild(st) }
        st.textContent = [chat ? '' : '#chat,#chatBox,#bchat,#chatIn,#chatLog', '#advtBar,.advt,#gmHud,#netDbg,#bdDbg,#rsBar,#upBar', quest ? '' : '#qtrack', hint ? '' : '#qhint']
            .filter(Boolean).map((s) => s + '{display:none!important}').join('\n')
        return true
    }

    // ── 戰鬥：真的出征 ─────────────────────────────────────────
    // o：dg 副本 index　df 難度　job 模擬的 JOB 等級（0＝帳號實際）　gear 裝備組（GEAR 的鍵）　pool 帶的技能　pots 藥水
    async function psRun(cls, { dg = 0, df = 0, job = 15, gear = 'green4', pool = null, pots = null } = {}) { // pots：null＝照帳號實際帶的藥水
        const save = g.save
        if (g.gstate !== 'town') g.enterTown(true)
        // 回城 1.5 秒後遊戲會補領「還沒結算的場次」（runRecover → run_claim，等存檔同步完才送出）；那時已經開打的新場次如果還沒有任何掉落紀錄，會被當成斷線場次作廢。
        // 等它做完再出發（2026-12-15 錄影時發現的時序問題，記在待辦清單；這裡只是讓錄影不撞上它）
        await wait(2200); await until(() => !g.ACCT.dirty && !g.ACCT.busy, 12000); await wait(1500)
        save.cls = cls // 本機測試帳號在記憶體裡換職業（同 sim-battle-page simRun；帳號只存在本機記憶體資料庫）
        g.start(dg, df)
        if (!(await until(() => g.gstate === 'play', 20000))) throw new Error('副本沒有開始（' + g.gstate + '）')
        const G = g.Gx, p = G.p
        if (G.dgi !== dg || G.dfi !== df) throw new Error('副本或難度沒有解鎖')
        if (job) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS) J0[k + '_m'] = m; const [pre, main] = JOBK[g.CLASSES[cls].bc || cls] || JOBK.knight; J0[pre + '_vit'] = job >= 30 ? 5 : 3; if (job >= 30) J0[main] = 3; G.jn = J0; G.jobLv0 = job }
        if (pool) G.pool = pool.slice()
        const GR = GEAR()[gear] || {}
        G.gear = { ...GR }
        p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * ((G.jn[(JOBK[cls] || JOBK.knight)[0] + '_vit']) || 0)))
        G.dashCd = G.C.dashCd * (1 - (GR.dash || 0) / 100); g.calcStats()
        if (G.pot && pots) for (const k in G.pot.have) G.pot.have[k] = pots[k] | 0
        // 本機後台的掉落檢查用「實際經過的時間」：加速跑的場次把開場時間往前調（同 simRun；只在本機後台）
        if (local()) { await until(() => !G.run || !G.run.srv || G.run.id, 6000); if (G.run && G.run.id) await SQL(`update public.runs set started_at = now() - interval '2 hours' where id = '${G.run.id}'`) }
        return { cls, t: G.t, hp: p.maxHp, weapons: { ...G.weapons } }
    }
    // 加速前進到戰場時間 secs（遊戲自己的 update，自動走位與選卡）；o.stop(G) 回傳 true 就提早停
    async function psFast(secs, { skill = 'good', mech = 'A', pick = 'sane', stop = null } = {}) {
        const G = g.Gx, p = G.p, S = window.SIM.SKILL[skill], st = { t: 0, a: 0, side: 1, near: 1e9 }, joy = g.joy, dt = 1 / 30
        const now0 = performance.now; let fake = performance.now(); performance.now = () => (fake += 1000) // 跳過選卡的防誤觸延遲
        let n = 0
        try {
            while (!p.dead && !G.won && G.t < secs) {
                if (stop && stop(G)) break
                if (g.gstate === 'levelup') { g.choose(window.SIM.pickCard('', pick)); if (g.gstate === 'levelup') g.setState('play') }
                else if (g.gstate === 'chest') { g.chestPick(0); if (g.gstate === 'chest') g.setState('play') }
                else if (g.gstate !== 'play') break
                st.hold = false; window.SIM.steer(G, S, st, dt, mech)
                joy.on = !st.hold; joy.ox = joy.oy = 0; joy.x = Math.cos(st.a) * 60; joy.y = Math.sin(st.a) * 60
                if ((S.dash && st.near < 46 || st.dash) && p.dashCd <= 0 && p.dashT <= 0) document.querySelector('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
                g.update(dt)
                if (++n % 60 === 0) await tick()
            }
        } finally { performance.now = now0; joy.on = false; joy.x = joy.y = 0 }
        if (G.run && G.run.q) await Promise.race([G.run.q.catch(() => {}), wait(3000)])
        return { t: Math.round(G.t), lvl: p.lvl, hp: Math.round(p.hp), maxHp: Math.round(p.maxHp), weapons: { ...G.weapons }, kills: G.kills, state: g.gstate }
    }
    // 即時自動操作（錄影時）：每一幀照 sim-battle-page 的走位控制搖桿；升級卡、戰地寶箱停 cardMs 毫秒讓畫面看得到，再照一般玩家的選法選
    const AUTO = { on: false, log: [] }
    function psAuto({ skill = 'good', mech = 'A', pick = 'sane', cardMs = 1300, chestMs = 1500, hold = null, dashMs = 0, goChest = false, wheelMs = 1200 } = {}) { // wheelMs：討伐寶箱（小瑪莉）盤面出現後停多久再按「抽取」 // goChest：地上有戰地寶箱就走過去開（玩家看到寶箱會去撿） // dashMs：身邊有怪時大約每隔這麼久閃避一次（玩家會主動用閃現／翻滾／瞬步走位）
        psStop()
        const S = window.SIM.SKILL[skill], st = { t: 0, a: 0, side: 1, near: 1e9 }, joy = g.joy
        AUTO.on = true; AUTO.log = []; AUTO.t0 = performance.now(); AUTO.pu = null
        let last = performance.now(), wantT = 0, seen = '', dashT = performance.now() + 700
        const mark = (k) => AUTO.log.push([+((performance.now() - AUTO.t0) / 1000).toFixed(2), k])
        const loop = () => {
            if (!AUTO.on) return
            const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000); last = now
            const G = g.Gx, s = g.gstate
            if (s === 'levelup' || s === 'chest') {
                joy.on = false
                if (seen !== s) { seen = s; wantT = now + (s === 'chest' ? chestMs : cardMs); mark(s) }
                else if (now >= wantT) { if (s === 'levelup') g.choose(window.SIM.pickCard('', pick)); else g.chestPick(0) }
            } else if (s === 'play' && G && G.p && !G.p.dead) {
                seen = ''
                if (hold && hold(G)) { joy.on = false } else {
                    st.hold = false; window.SIM.steer(G, S, st, dt, mech)
                    const ch = goChest && G.items.find((it) => it.type === 'chest' || it.type === 'bchest')
                    if (ch) st.a = Math.atan2(ch.y - G.p.y, ch.x - G.p.x)
                    joy.on = !st.hold; joy.ox = joy.oy = 0; joy.x = Math.cos(st.a) * 60; joy.y = Math.sin(st.a) * 60
                    const want = (S.dash && st.near < 46) || st.dash || (dashMs && now >= dashT && st.near < 220)
                    if (want && G.p.dashCd <= 0 && G.p.dashT <= 0) { document.querySelector('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); mark('dash'); dashT = now + dashMs * (0.8 + Math.random() * 0.4) }
                }
                const b = G.boss; if (b && b.act && b.act.k !== AUTO.bk) { AUTO.bk = b.act.k; mark('boss:' + b.act.k) } else if (b && !b.act) AUTO.bk = ''
                if (b && b.stun > 0 && !AUTO.bs) { AUTO.bs = 1; mark('boss:stun') } else if (b && !(b.stun > 0)) AUTO.bs = 0
                if (G.ovT > 0 && !AUTO.ult) { AUTO.ult = 1; mark('ult') } else if (!(G.ovT > 0)) AUTO.ult = 0
                const pu = G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0; if (AUTO.pu != null && pu > AUTO.pu) mark('pot'); AUTO.pu = pu
            } else if (s === 'wheel') {
                joy.on = false
                if (seen !== s) { seen = s; wantT = 0; mark('wheel') }
                if (g.WH.drawn && !g.WH.n) { if (!wantT) wantT = now + wheelMs; else if (now >= wantT) { g.whGo(); mark('spin') } }
            } else { joy.on = false; if (seen !== s) { seen = s; mark('state:' + s) } }
            requestAnimationFrame(loop)
        }
        requestAnimationFrame(loop)
        return true
    }
    // 等伺服器把排隊中的掉落擲完（加速跑時排了很多筆；終局王的討伐寶箱盤面排在最後）
    async function psDrain(ms = 30000) { const G = g.Gx; if (G && G.run && G.run.q) await Promise.race([G.run.q.catch(() => {}), wait(ms)]); return true }
    function psStop() { AUTO.on = false; const j = g.joy; j.on = false; j.x = j.y = 0; return AUTO.log }
    // 能量技（必殺技）快集滿：錄影開始後幾秒內會在戰鬥中自然施放（集氣規則不變，只是從快滿的地方開始）
    function psGauge(f = 0.9) { const G = g.Gx; if (G.ovNeed < 1e8) G.ovC = Math.max(G.ovC, G.ovNeed * f); return [Math.round(G.ovC), Math.round(G.ovNeed)] }
    // 放棄這一場（不結算）回城（同 simRun）
    async function psQuit() { psStop(); const G = g.Gx; if (G && g.gstate !== 'town') { G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); try { localStorage.removeItem(g.CK_KEY()) } catch (_) {} } await wait(1200); return g.gstate }

    // ── 城鎮 ─────────────────────────────────────────────────
    // 沿路點走（搖桿），每個點 [x, y]；回傳走完花的秒數
    async function psWalk(path, { tol = 18, maxMs = 20000 } = {}) {
        const j = g.joy, t0 = performance.now()
        for (const [x, y] of path) {
            while (performance.now() - t0 < maxMs) {
                const p = g.T.p, dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy)
                if (d < tol) break
                j.on = true; j.ox = j.oy = 0; j.x = dx / d * 60; j.y = dy / d * 60
                await new Promise((r) => requestAnimationFrame(r))
            }
        }
        j.on = false; j.x = j.y = 0
        return +((performance.now() - t0) / 1000).toFixed(2)
    }
    function psPlace(x, y) { g.T.p.x = x; g.T.p.y = y; return true }
    // 天色：sec＝一輪（1200 秒）中的第幾秒（300 白天、860 夜晚）；null 回到伺服器時間
    function psTod(sec) { g.DN.fix = sec; return true }
    function psKey(k) { const code = k.length === 1 ? 'Key' + k.toUpperCase() : k; window.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, bubbles: true })); setTimeout(() => window.dispatchEvent(new KeyboardEvent('keyup', { key: k, code, bubbles: true })), 60); return true }

    // ── 介面題材用 ─────────────────────────────────────────────
    // 本機測試帳號的雲端存檔（隔離的記憶體資料庫）：先等用戶端的進度上傳完，改伺服器上的存檔，再讓遊戲照正常流程重新同步。
    // 只用來準備「這個階段的玩家身上會有的東西」（裝備、強化石、金幣、JOB 等級）；之後的強化、配點都走遊戲本身的伺服器流程。
    async function psSave(mut) {
        if (!local()) throw new Error('psSave 只能在本機後台使用')
        await until(() => !g.ACCT.dirty && !g.ACCT.busy, 15000)
        const uid = g.ACCT.user.id, r = await SQL(`select data, rev from public.saves where user_id = '${uid}'`)
        const d = typeof r[0].data === 'string' ? JSON.parse(r[0].data) : r[0].data
        mut(d)
        await SQL(`update public.saves set data = '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb, rev = rev + 1 where user_id = '${uid}'`)
        await g.acctSync(); await until(() => g.ACCT.ready, 10000)
        return true
    }
    // 存檔裡放一件裝備（d＝伺服器上的存檔資料）
    function psBagPut(d, k, o = {}) { const i = d.bag.indexOf(null); if (i < 0) return -1; d.uid = (d.uid | 0) + 1; d.bag[i] = { u: d.uid, k, ...o }; return i }
    // 真的點擊（和玩家點畫面一樣經過遊戲自己的事件處理）
    function psClick(sel, root = document) { const el = typeof sel === 'string' ? root.querySelector(sel) : sel; if (!el) return false; el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return true }
    // 鐵匠：每隔 every 毫秒強化一次選取的裝備（要確認的階段先按一下「確認」再按一次）；裝備碎了就換下一件同款。結果記在 PS_AUTO.log（enh:ok／enh:bad）
    const FGL = { on: false }
    function psForge({ k, every = 2300, maxE = 99 } = {}) {
        FGL.on = true; AUTO.log = []; AUTO.t0 = performance.now()
        const mark = (x) => AUTO.log.push([+((performance.now() - AUTO.t0) / 1000).toFixed(2), x])
        const pickNext = () => { const i = g.save.bag.findIndex((o) => o && o.k === k && (o.e | 0) < maxE); if (i < 0) return false; if (g.FG.sel !== 'b' + i) psClick(`#forge [data-f="b${i}"]`); return true }
        const loop = async () => {
            while (FGL.on) {
                if (!g.FG.busy) {
                    if (!pickNext()) break
                    await wait(350)
                    psClick('#forge [data-enh]')
                    if (g.FG.arm) { await wait(450); psClick('#forge [data-enh]') }
                    const t = performance.now(); while (FGL.on && !g.FG.busy && performance.now() - t < 800) await wait(30)
                    while (FGL.on && g.FG.busy) await wait(30)
                    if (g.FG.res) mark(g.FG.res.ok ? 'enh:ok' : 'enh:bad')
                }
                await wait(every)
            }
        }
        loop()
        return true
    }
    function psForgeStop() { FGL.on = false; return AUTO.log }

    Object.assign(window, { psSave, psBagPut, psClick, psForge, psForgeStop, psDrain, psClean, psRun, psFast, psAuto, psStop, psGauge, psQuit, psWalk, psPlace, psTod, psKey, PS_AUTO: AUTO })
})()
