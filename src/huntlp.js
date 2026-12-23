// 自動狩獵低耗能模式與背景續打（2026-12-22，T-K03）。戰鬥規則、藥水、掉寶、結算、額度全部是原本的同一套；這支只決定「誰來推進時間」和「要不要畫」。
//   一、推進：平常由畫面節拍（requestAnimationFrame）推進戰鬥；分頁在背景時瀏覽器完全不給畫面節拍，所以改由一般計時器醒來時，照「實際經過的時間」把戰鬥補算上去。
//       瀏覽器把背景計時器降到每秒 1 次、之後每分鐘 1 次都照它的規則（不播靜音音訊、不用任何方式保持喚醒），醒來一次補算那一段。
//       戰鬥時間永遠不超過這一場從開始到現在的真實時間（伺服器也用真實時間檢查掉落與結算）。
//       一次最多補 CAP 秒：更久表示系統把整個網頁凍結了（手機鎖屏、切 App），那一段等於暫停，不補打、不扣今日時間，畫面上會寫明。
//   二、低耗能畫面：純黑＋標誌＋數字。畫面迴圈、音訊、傷害數字、屍體、HUD 全部停下，遊戲介面整個不排版，畫布縮到 1×1（game.js 的 lowPower）。
//       進入：背景滿 1 分鐘／5 分鐘沒有操作／按「低耗能」。離開：按「返回遊戲畫面」（只換回畫面，這一場照打）。
window.OL_HUNTLP_MK = (E) => {
    'use strict'
    const H = E.H, HN = H.HN
    const STEP = 1 / 30, CAP = 180, BG_MS = 60000, IDLE_MS = 300000, SLOW = 5 // SLOW：兩次醒來相隔超過這麼多秒＝瀏覽器已經大幅降速，場與場之間不再靠計時器等待
    const PICK = 0.8 // 選一張卡花的時間（秒）：平常 AI 看牌 0.65 秒＋輪詢，背景補算時照樣從可用時間扣掉
    const L = { on: false, why: '', last: 0, slow: false, run: false, tm: 0, debt: 0, hid: document.hidden ? performance.now() : 0, act: performance.now(), el: null, txt: {}, stat: { ticks: 0, sim: 0, ms: 0, lost: 0, maxGap: 0 } }
    const now = () => performance.now()
    const active = () => HN.on && HN.ai && (L.on || document.hidden)
    const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r() }; c.port2.postMessage(0) }) // 讓出執行緒：按鈕、網路回應不會被一大段補算卡住

    // ───────── 推進 ─────────
    function kick(ms) { if (!L.run && !L.tm) { L.last = L.last || now(); L.tm = setTimeout(loop, ms) } }
    function halt() { clearTimeout(L.tm); L.tm = 0; L.last = 0; L.debt = 0; L.slow = false }
    async function loop() {
        L.tm = 0
        if (!active()) return halt()
        const t = now(); let d = Math.max(0, (t - L.last) / 1000); L.last = t
        L.slow = document.hidden && d > SLOW
        L.stat.ticks++; if (d > L.stat.maxGap) L.stat.maxGap = d
        if (d > CAP) { if (E.state === 'play') { HN.lost += d - CAP; L.stat.lost += d - CAP } d = CAP }
        L.run = true; E.quiet(true)
        try { await burst(d); if (document.hidden) await flow() } catch (e) { console.warn('huntlp', e); E.loopErr(e) } finally { L.run = false; E.quiet(false) }
        L.stat.ms += now() - t
        if (!document.hidden && L.on) { E.specTick(Math.min(1, d)); paint() }
        if (active()) kick(document.hidden ? 1000 : E.spec() ? 200 : 500); else halt()
    }
    async function burst(d) {
        let b = d + L.debt, n = 0, t0 = now(); L.debt = 0
        while (b > 0 && active()) {
            const s = E.state
            if (s === 'play') {
                if (!H.battle()) break
                const G = E.G, room = (now() - HN.runAt) / 1000 - G.t // 不變量：戰鬥時間 ≤ 這一場的真實經過時間
                if (room < STEP / 2) break
                const dt = Math.min(STEP, b, room)
                E.update(dt); E.ck(dt); b -= dt; L.stat.sim += dt
                if (++n % 10 === 0 && now() - t0 > 24) { await breathe(); t0 = now() }
                const R = G.run; if (R && R.wait > 0 && b > 0.5) { await Promise.race([R.q, E.wait(4000)]); t0 = now() } // 掉落還沒回來：先等它，藥水與裝備才會落在正確的時間
            } else if (s === 'levelup') { b -= PICK; E.choose(H.pickCard(E.choices), true); if (E.state === 'levelup') break }
            else if (s === 'chest') { b -= PICK; E.chestPick(H.pickBuff(E.choices), true); if (E.state === 'chest') break }
            else break
        }
        if (b < 0) L.debt = b
    }
    // 戰鬥以外的流程（只在背景）：轉盤的演出直接到結果；瀏覽器大幅降速後，結算→回城→下一場改成「上一步完成就接著做」，不再一步等一分鐘
    async function flow() {
        let und = 0
        for (let k = 0; k < 60 && active() && document.hidden; k++) {
            const s = E.state, W = E.WH
            if (s === 'wheel' && H.battle()) {
                if (W.paying) await E.wait(1000)
                else if (!W.drawn) { if (!und) und = now(); if (now() - und > 20000) E.whClose(true); else await E.wait(1000) } // 盤面一直沒到：先結算，獎勵由伺服器在結算時補發（同原本的規則）
                else if (!W.done) { if (!E.whSkip()) await E.wait(1000) }
                else await H.wheelNext()
                continue
            }
            if (!L.slow) return // 每秒還醒得來：照平常的計時器走
            if (s === 'over') { if (HN.next === -1 && !E.overBusy()) { E.overLeave(); continue } }
            else if (s === 'town') { if (HN.next > 0 && !HN.busy && !E.townBusy() && !H.winOpen()) { await H.go(); if (E.state === 'play') return } }
            else return
            await E.wait(1000)
        }
    }

    // ───────── 進入／離開 ─────────
    function enter(why) {
        if (L.on || !HN.on || !HN.ai) return
        L.on = true; L.why = why; mount(); L.txt = {}; E.lowPower(true); L.el.classList.remove('hidden'); paint()
        const b = L.el.querySelector('button'); if (b && !document.hidden) try { b.focus({ preventScroll: true }) } catch (_) { }
        kick(100)
    }
    function leave() {
        if (!L.on) return
        L.on = false; L.act = now(); L.el.classList.add('hidden'); E.lowPower(false); E.quiet(false); halt(); H.hud(); if (!HN.on && HN.end && HN.end.shown !== 2) H.endShow() // 只換回畫面：場次、額度、AI 狀態都沒有動過
        if (active()) kick(1000)
    }
    // 每秒看一次：該不該進入、推進有沒有在跑、畫面上的數字
    function watch() {
        const t = now()
        if (!L.on && HN.on && HN.ai) {
            if (document.hidden) { if (L.hid && t - L.hid >= BG_MS) enter('bg') }
            else if (t - L.act >= IDLE_MS && E.state !== 'pause') enter('idle')
        }
        if (active()) kick(document.hidden ? 1000 : 500)
        if (L.on && !document.hidden) { E.netTick(1); if (!L.run) paint() }
    }
    for (const t of ['pointerdown', 'pointermove', 'touchstart', 'keydown', 'input', 'wheel']) window.addEventListener(t, () => { L.act = now() }, { capture: true, passive: true })
    // 低耗能畫面開著時，按鍵不傳進遊戲（方向鍵會被當成「玩家接手」）；Enter、空白、Esc＝返回
    window.addEventListener('keydown', (e) => { if (!L.on) return; e.stopImmediatePropagation(); if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!e.repeat) leave() } }, true)
    document.addEventListener('visibilitychange', () => {
        const t = now()
        if (document.hidden) { L.hid = t; if (HN.on && HN.ai) { L.last = t; kick(1000) } }
        else {
            const long = L.hid && t - L.hid >= BG_MS; L.hid = 0; L.act = t
            if (long && !L.on && HN.on && HN.ai) enter('bg') // 手機系統凍結了網頁，背景計時器沒機會執行：回來時補進入，讓玩家先看到狀態
            if (L.on) { paint(); if (active() && !L.run) { clearTimeout(L.tm); L.tm = 0; kick(0) } }
        }
    })
    setInterval(watch, 1000)

    // ───────── 畫面 ─────────
    const CSS = `
html.lowp,html.lowp body{background:#000!important}
html.lowp body>*:not(#lowp){display:none!important}
#lowp{position:fixed;inset:0;z-index:99999;background:#000;color:#8f8a7c;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:clamp(10px,2.6vh,22px);padding:calc(12px + env(safe-area-inset-top,0px)) 16px calc(12px + env(safe-area-inset-bottom,0px));box-sizing:border-box;overflow-y:auto;font-size:14px;line-height:1.4;user-select:none;-webkit-user-select:none}
#lowp.hidden{display:none}
#lowp img.lg{width:min(260px,52vw);height:auto;opacity:.8;flex:0 0 auto}
#lowp .st{display:flex;align-items:center;gap:8px;font-size:18px;color:#8fc48f;letter-spacing:1px}
#lowp .st i{width:8px;height:8px;border-radius:50%;background:currentColor}
#lowp .st.off{color:#d08a6a}#lowp .st.net{color:#d0b060}#lowp .st.end{color:#b0a890}
#lowp .sub{min-height:20px;text-align:center;color:#a59d88;margin-top:-8px;max-width:360px}
#lowp dl{margin:0;display:grid;grid-template-columns:auto auto;gap:6px 26px;font-variant-numeric:tabular-nums}
#lowp dt{color:#857f70}#lowp dd{margin:0;text-align:right;color:#c2b896}
#lowp dd small{color:#857f70;font-size:12px}
#lowp dd.pt{display:flex;flex-direction:column}
#lowp dd.low{color:#d08a6a}
#lowp button{font:inherit;font-size:15px;color:#c2b896;background:#000;border:1px solid #4a4334;border-radius:6px;padding:10px 26px;min-height:44px;cursor:pointer}
#lowp button:hover,#lowp button:focus-visible{border-color:#8a7a50;outline:none}
@media (max-height:480px){#lowp{gap:8px;font-size:13px}#lowp img.lg{width:150px}#lowp dl{grid-template-columns:auto auto auto auto;gap:4px 18px}#lowp .st{font-size:16px}#lowp button{padding:6px 22px}}
`
    const ROWS = [['time', '累計狩獵時間'], ['runs', '完成場次'], ['gold', '獲得金幣'], ['pot', '藥水剩餘'], ['bag', '背包'], ['dead', '死亡次數']]
    function mount() {
        if (L.el) return
        const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st)
        const el = document.createElement('div'); el.id = 'lowp'; el.className = 'hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '自動狩獵低耗能模式')
        el.innerHTML = '<img class="lg" src="assets/ui/logo-hunt.e8e4337f.webp" alt="OLDLAND 奧蘭德" width="520" height="298"><div class="st"><i></i><span data-f="st"></span></div><div class="sub" data-f="sub"></div><dl>'
            + ROWS.map(([k, t]) => `<dt>${t}</dt><dd data-f="${k}"${k === 'pot' ? ' class="pt"' : ''}></dd>`).join('') + '</dl><button type="button">返回遊戲畫面</button>'
        el.querySelector('button').addEventListener('click', leave)
        for (const t of ['pointerdown', 'pointerup', 'wheel']) el.addEventListener(t, (e) => e.stopPropagation(), { passive: true })
        document.body.appendChild(el); L.el = el
    }
    const hms = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), p = (n) => String(n).padStart(2, '0'); return (h ? h + ':' + p(Math.floor(s / 60) % 60) : p(Math.floor(s / 60))) + ':' + p(s % 60) }
    const OK_END = { user: 1, runs: 1, time: 1 } // 照玩家的設定結束，不算中斷
    // 目前的狀態：[文字, 樣式, 說明]
    function status() {
        const s = E.state
        if (!HN.on) { const e = HN.end, w = (e && e.why) || ''; return [OK_END[w] ? '自動狩獵已結束' : '自動狩獵已中斷', OK_END[w] ? 'end' : 'off', H.WHY[w] || '已停止'] }
        const lost = HN.lost >= 5 ? `系統在背景暫停了網頁，共 ${hms(HN.lost)} 沒有狩獵` : ''
        if (E.netBad()) return ['連線異常', 'net', s === 'play' ? '戰鬥繼續進行，恢復連線後結算' : '正在等待連線恢復']
        if (s === 'revive') return ['角色倒下了', 'off', '返回遊戲畫面可選擇復活，逾時就結算']
        if (s === 'pause') return ['戰鬥已暫停', 'net', '返回遊戲畫面後繼續']
        if (s === 'over' || s === 'wheel') return ['自動狩獵中', '', '正在結算這一場']
        if (s === 'town') return ['自動狩獵中', '', `準備第 ${HN.runs + 1} 場`]
        return ['自動狩獵中', '', lost]
    }
    function put(k, v, html) { if (L.txt[k] === v) return; L.txt[k] = v; const e = L.el.querySelector(`[data-f="${k}"]`); if (html) e.innerHTML = v; else e.textContent = v } // 沒變就不碰畫面（不重畫）
    function paint() {
        if (!L.on || !L.el || document.hidden) return
        const [t, c, sub] = status(), G = HN.on && H.battle() ? E.G : null, P = G && !G.over && G.pot, live = G && !G.over ? Math.max(0, Math.floor(G.gold)) : 0
        put('st', t); put('sub', sub)
        const st = L.el.querySelector('.st'), cl = 'st' + (c ? ' ' + c : ''); if (st.className !== cl) st.className = cl
        put('time', hms(HN.secs + (HN.on ? HN.runSecs : 0))); put('runs', `${HN.runs} 場` + (HN.runs ? `<small>（通關 ${HN.wins}）</small>` : ''), true)
        put('gold', `◉ ${(HN.gold + live).toLocaleString()}` + (live ? `<small>（本場 ${live.toLocaleString()} 待結算）</small>` : ''), true)
        put('pot', E.POT.list.map((k) => `<span>${E.ITEMS[k].name} ×${Math.max(0, P ? P.have[k] - P.used[k] : E.bagCount(k))}</span>`).join(''), true)
        const used = E.bagN - E.bagFree(); put('bag', `${used} / ${E.bagN}`); L.el.querySelector('[data-f="bag"]').classList.toggle('low', E.bagFree() <= 3)
        put('dead', `${HN.deaths} 次`)
    }
    return { L, enter, leave, on: () => L.on, active, paint, status, _loop: loop, _watch: watch }
}
