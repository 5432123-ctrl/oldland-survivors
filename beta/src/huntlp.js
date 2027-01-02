// 自動狩獵低耗能模式與背景續打（2026-12-22，T-K03）。戰鬥規則、藥水、掉寶、結算、額度全部是原本的同一套；這支只決定「誰來推進時間」和「要不要畫」。
//   一、推進：平常由畫面節拍（requestAnimationFrame）推進戰鬥；分頁在背景時瀏覽器完全不給畫面節拍，所以改由一般計時器醒來時，照「實際經過的時間」把戰鬥補算上去。
//       瀏覽器把背景計時器降到每秒 1 次、之後每分鐘 1 次都照它的規則（不播靜音音訊、不用任何方式保持喚醒），醒來一次補算那一段。
//       戰鬥時間永遠不超過這一場從開始到現在的真實時間（伺服器也用真實時間檢查掉落與結算）。
//       兩次醒來相隔超過 FRZ 秒＝系統把整個網頁凍結了（手機鎖屏、切 App、電腦睡眠、瀏覽器休眠分頁）。回來時最多補打 CAP 秒（T-K04，2026-12-25：180 → 600，夠把那一場打完），
//       其餘等於暫停：不補打、不扣今日時間，畫面寫明幾點到幾點、補打多少、少打多少。凍結只補「當時那一場」，不會連開好幾場。
//       補打切成 24 毫秒一小段，段與段之間讓出執行緒；畫面在前景時最多補 FG_MS 毫秒（慢手機打不完的部分照樣記成少打），不會卡住。
//   二、低耗能畫面：純黑＋標誌＋數字。畫面迴圈、音訊、傷害數字、屍體、HUD 全部停下，遊戲介面整個不排版，畫布縮到 1×1（game.js 的 lowPower）。
//       進入：背景滿 1 分鐘／5 分鐘沒有操作／按「低耗能」。離開：按「返回遊戲畫面」（只換回畫面，這一場照打）。
window.OL_HUNTLP_MK = (E) => {
    'use strict'
    const H = E.H, HN = H.HN
    // STEP：狩獵的步長和正常畫面一樣（P1-01 手動與自動相同戰鬥規則；以前 1/30 會少受 3～8% 的傷害）。STEP_F：凍結後一次補打很長一段時間才用的粗步長，手機切回來不必多等一倍
    const STEP = 1 / 60, STEP_F = 1 / 30, CAP = 600, FRZ = 180, FG_MS = 10000, BG_MS = 60000, IDLE_MS = 300000, SLOW = 5 // SLOW：兩次醒來相隔超過這麼多秒＝瀏覽器已經大幅降速，場與場之間不再靠計時器等待
    const PICK = 0.8 // 選一張卡花的時間（秒）：平常 AI 看牌 0.65 秒＋輪詢，背景補算時照樣從可用時間扣掉
    const L = { on: false, why: '', last: 0, slow: false, run: false, tm: 0, debt: 0, hid: document.hidden ? performance.now() : 0, act: performance.now(), vis: performance.now(), lastW: 0, wt: performance.now(), cu: null, out: false, el: null, txt: {}, stat: { ticks: 0, sim: 0, ms: 0, lost: 0, maxGap: 0 } }
    const now = () => performance.now()
    let PIP = null // 浮動狩獵視窗（src/huntpip.js，T-FLOAT 原型）：沒載到＝沒有這個按鈕
    const active = () => HN.on && HN.ai && (L.on || document.hidden)
    const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r() }; c.port2.postMessage(0) }) // 讓出執行緒：按鈕、網路回應不會被一大段補算卡住

    // ───────── 推進 ─────────
    function kick(ms) { if (!L.run && !L.tm) { if (!L.last) { L.last = now(); L.lastW = Date.now() } L.tm = setTimeout(loop, ms) } }
    function halt() { clearTimeout(L.tm); L.tm = 0; L.last = 0; L.debt = 0; L.slow = false; L.cu = null; L.out = false }
    async function loop() {
        L.tm = 0
        if (!active()) return halt()
        const t = now(), tw = Date.now(), d = Math.max(0, (t - L.last) / 1000), wall = Math.max(d, (tw - L.lastW) / 1000); L.last = t; L.lastW = tw
        // wall：有些系統睡眠時 performance.now 不走，只用來寫明與記錄暫停多久；補打只看 d（單調時鐘，改系統時間不會多打）
        L.slow = document.hidden && d > SLOW
        L.stat.ticks++; if (d > L.stat.maxGap) L.stat.maxGap = d
        const F = wall > FRZ ? frozen(d, wall, tw) : null
        L.run = true; E.quiet(true)
        try { await burst(Math.min(d, CAP), F); if (F) thaw(F); if (document.hidden) await flow() } catch (e) { console.warn('huntlp', e); E.loopErr(e) } finally { L.run = false; L.cu = null; L.wt = now(); E.quiet(false) }
        if (L.out) { L.out = false; if (!document.hidden) leave() }
        L.stat.ms += now() - t
        if (!document.hidden && L.on) { E.specTick(Math.min(1, d)); paint() }
        if (active()) kick(document.hidden ? 1000 : E.spec() ? 200 : 500); else halt()
    }
    // 一次凍結：先記進這一場的統計（補打到一半可能就結算了，結算資料要帶得到），補打完再算少打多少
    function frozen(d, wall, tw) {
        const z = HN.hz, inB = H.battle() && !E.G.over && (E.state === 'play' || E.state === 'levelup' || E.state === 'chest')
        if (inB && z) { z.n++; z.g += wall; z.m = Math.max(z.m, wall); z.w += wall - d } else HN.hzO += wall
        const F = { from: tw - wall * 1000, to: tw, gap: wall, did: 0, pk: 0, lost: wall, z: inB ? z : null }; if (inB) L.cu = { all: Math.min(d, CAP), left: Math.min(d, CAP) }
        return F
    }
    function thaw(F) { F.lost = Math.max(0, F.gap - F.did - F.pk); HN.frz = F; HN.frzN++; HN.lost += F.lost; L.stat.lost += F.lost }
    async function burst(d, F) {
        let b = d + L.debt, n = 0, t0 = now(), pt = t0; const w0 = t0; L.debt = 0
        while (b > 0 && active()) {
            if (F && !document.hidden && now() - Math.max(w0, L.vis) > FG_MS) break // 前景補打太久：停在這裡，剩下的記成少打
            const s = E.state
            if (s === 'play') {
                if (!H.battle()) break
                const G = E.G, room = (now() - HN.runAt) / 1000 - G.t // 不變量：戰鬥時間 ≤ 這一場的真實經過時間
                const st = F ? STEP_F : STEP; if (room < st / 2) break
                const dt = Math.min(st, b, room)
                E.update(dt); E.ck(dt); b -= dt; L.stat.sim += dt; if (F) { F.did += dt; if (F.z) F.z.c += dt; if (L.cu) L.cu.left = b }
                if (++n % 4 === 0 && now() - t0 > 24) { if (F && now() - pt > 250) { paint(); pt = now() } await breathe(); t0 = now() }
                const R = G.run; if (R && R.wait > 0 && b > 0.5) { await Promise.race([R.q, E.wait(4000)]); t0 = now() } // 掉落還沒回來：先等它，藥水與裝備才會落在正確的時間
            } else if (s === 'levelup') { b -= PICK; if (F) F.pk += PICK; E.choose(H.pickCard(E.choices), true); if (E.state === 'levelup') break }
            else if (s === 'chest') { b -= PICK; if (F) F.pk += PICK; E.chestPick(H.pickBuff(E.choices), true); if (E.state === 'chest') break }
            else break
        }
        if (b < 0) L.debt = b
    }
    // 戰鬥以外的流程（只在背景）：瀏覽器大幅降速後，結算→回城→下一場改成「上一步完成就接著做」，不再一步等一分鐘
    async function flow() {
        for (let k = 0; k < 60 && active() && document.hidden; k++) {
            E.beat()
            const s = E.state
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
        if (PIP) PIP.prepare() // 先把小視窗的影片備好：按下按鈕的那一刻才能直接開（系統只接受點擊當下的要求）
        kick(100)
    }
    function leave() {
        if (!L.on) return
        if (PIP && PIP.on()) PIP.close()
        if (L.run && L.cu && !document.hidden) { L.out = true; paint(); return } // 還在補打：補完（最多 FG_MS）自動返回，不會因為按太快少打
        L.on = false; L.act = now(); L.el.classList.add('hidden'); E.lowPower(false); E.quiet(false); halt(); H.hud(); if (!HN.on && HN.end && HN.end.shown !== 2) H.endShow() // 只換回畫面：場次、額度、AI 狀態都沒有動過
        if (active()) kick(1000)
    }
    // 每秒看一次：該不該進入、推進有沒有在跑、畫面上的數字
    function watch() {
        const t = now(), gap = t - L.wt; L.wt = t
        if (document.hidden) E.beat() // 背景狩獵中：順便讓大廳知道還在線上（自己限制頻率）；剛停止狩獵：送一次暫離
        if (gap > FRZ * 1000 && !L.on && !document.hidden && HN.on && HN.ai && !L.run && H.battle()) { L.last = t - gap; L.lastW = Date.now() - gap; enter('bg') } // 遊戲畫面開著時電腦睡眠：沒有切換分頁的事件，醒來照樣補打並寫明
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
        if (document.hidden) { L.hid = t; if (HN.on && HN.ai && !L.run) { L.last = t; L.lastW = Date.now(); kick(1000) } }
        else {
            L.wt = t // 這段暫停由下面的補打處理，不要再被 watch 當成另一次睡眠
            const long = L.hid && t - L.hid >= BG_MS; L.hid = 0; L.act = L.vis = t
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
#lowp .sub{min-height:20px;white-space:pre-line;text-align:center;color:#a59d88;margin-top:-8px;max-width:380px}
#lowp dl{margin:0;display:grid;grid-template-columns:auto auto;gap:6px 26px;font-variant-numeric:tabular-nums}
#lowp dt{color:#857f70}#lowp dd{margin:0;text-align:right;color:#c2b896}
#lowp dd small{color:#857f70;font-size:12px}
#lowp dd.pt{display:flex;flex-direction:column}
#lowp dd.low{color:#d08a6a}
#lowp button{font:inherit;font-size:15px;color:#c2b896;background:#000;border:1px solid #4a4334;border-radius:6px;padding:10px 26px;min-height:44px;cursor:pointer}
#lowp button:hover,#lowp button:focus-visible{border-color:#8a7a50;outline:none}
#lowp .flw{display:flex;flex-direction:column;align-items:center;gap:6px;max-width:380px;text-align:center}
#lowp .flw.hidden{display:none}
#lowp .flw video{width:143px;height:60px;border:1px solid #4a4334;border-radius:6px;background:#000;pointer-events:none}
#lowp .flw button{font-size:14px;padding:8px 20px;color:#9fc0d8;border-color:#3a4a58}
#lowp .flw button.hidden{display:none}
#lowp .flw small{color:#857f70;font-size:12px;min-height:16px}
#lowp .flw details{font-size:12px;color:#6f8a6f}#lowp .flw details.hidden{display:none}#lowp .flw summary{cursor:pointer;padding:4px 10px}
#lowp .flw pre{margin:0;font:11px/1.5 ui-monospace,Consolas,monospace;color:#6f8a6f;white-space:pre-wrap;text-align:left}
@media (max-height:700px){#lowp .flw video{position:absolute;width:2px;height:2px;opacity:.01;border:0}}
@media (max-height:480px){#lowp .flw{flex-direction:row;flex-wrap:wrap;justify-content:center;gap:4px 10px;max-width:none}#lowp .flw button{padding:6px 16px}}
@media (max-height:260px),(max-width:260px){#lowp{gap:6px;padding:6px;justify-content:center}#lowp img.lg,#lowp dl,#lowp .sub,#lowp .flw{display:none!important}#lowp .st{font-size:16px}#lowp button{padding:4px 12px;min-height:32px;font-size:13px}}
@media (max-height:480px){#lowp{gap:8px;font-size:13px}#lowp img.lg{width:150px}#lowp dl{grid-template-columns:auto auto auto auto;gap:4px 18px}#lowp .st{font-size:16px}#lowp button{padding:6px 22px}}
`
    const ROWS = [['time', '累計狩獵時間'], ['runs', '完成場次'], ['gold', '獲得金幣'], ['pot', '藥水剩餘'], ['bag', '背包'], ['dead', '死亡次數']]
    function mount() {
        if (L.el) return
        const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st)
        const el = document.createElement('div'); el.id = 'lowp'; el.className = 'hidden'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', '自動狩獵低耗能模式')
        el.innerHTML = '<img class="lg" src="assets/ui/logo-hunt.e8e4337f.webp" alt="OLDLAND 奧蘭德" width="520" height="298"><div class="st"><i></i><span data-f="st"></span></div><div class="sub" data-f="sub"></div><dl>'
            + ROWS.map(([k, t]) => `<dt>${t}</dt><dd data-f="${k}"${k === 'pot' ? ' class="pt"' : ''}></dd>`).join('') + '</dl><button type="button">返回遊戲畫面</button><div class="flw hidden"><button type="button" data-a="float">縮成浮動視窗</button><small data-f="fl"></small><details class="hidden"><summary>驗收紀錄</summary><pre data-f="flr"></pre></details></div>'
        el.querySelector('button').addEventListener('click', leave)
        el.querySelector('[data-a="float"]').addEventListener('click', () => { if (!PIP) return; if (PIP.on()) PIP.close(); else PIP.open() })
        for (const t of ['pointerdown', 'pointerup', 'wheel']) el.addEventListener(t, (e) => e.stopPropagation(), { passive: true })
        document.body.appendChild(el); L.el = el
    }
    const hms = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), p = (n) => String(n).padStart(2, '0'); return (h ? h + ':' + p(Math.floor(s / 60) % 60) : p(Math.floor(s / 60))) + ':' + p(s % 60) }
    const OK_END = { user: 1, runs: 1, time: 1 } // 照玩家的設定結束，不算中斷
    // 最近一次被系統暫停：幾點到幾點、為什麼、補打與少打多少、有沒有扣時間
    const hm = (ms) => { const x = new Date(ms); return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0') }
    function frzText() {
        const F = HN.frz; if (!F) return ''
        const mob = /^(ios|android)/.test(E.dev), miss = F.lost >= 5
        return `${hm(F.from)}～${hm(F.to)} ${mob ? '被手機系統暫停（鎖屏或切換 App）' : '網頁被系統暫停（電腦睡眠或分頁休眠）'}\n`
            + (miss ? `已補打 ${hms(F.did)}，少打 ${hms(F.lost)}` : '暫停的時間已全部補打') + (HN.frzN > 1 ? `；本次共暫停 ${HN.frzN} 次` : '')
            + (miss ? '\n' + (HN.free ? '少打的時間不扣今日免費時間' : HN.view && HN.view.unl ? '' : '月卡不限時；月卡到期時間照常計算') : '').trimEnd()
    }
    // 目前的狀態：[文字, 樣式, 說明]
    function status() {
        const s = E.state
        if (!HN.on) { const e = HN.end, w = (e && e.why) || ''; return [OK_END[w] ? '自動狩獵已結束' : '自動狩獵已中斷', OK_END[w] ? 'end' : 'off', (H.WHY[w] || '已停止') + (HN.frz ? '\n' + frzText() : '')] }
        const lost = frzText()
        if (L.cu) return ['正在補打', '', `網頁剛才被系統暫停，正在補上這一場 ${Math.min(99, Math.floor((1 - L.cu.left / L.cu.all) * 100))}%`]
        if (E.netBad()) return ['連線異常', 'net', s === 'play' ? '戰鬥繼續進行，恢復連線後結算' : '正在等待連線恢復']
        if (s === 'revive') return ['角色倒下了', 'off', '返回遊戲畫面可選擇復活，逾時就結算']
        if (s === 'pause') return ['戰鬥已暫停', 'net', '返回遊戲畫面後繼續']
        if (s === 'over') return ['自動狩獵中', '', '正在結算這一場']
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
        const bt = L.el.querySelector('button'), bl = L.out ? '補打完就返回…' : '返回遊戲畫面'; if (bt.textContent !== bl) bt.textContent = bl
        const used = E.bagN - E.bagFree(); put('bag', `${used} / ${E.bagN}`); L.el.querySelector('[data-f="bag"]').classList.toggle('low', E.bagFree() <= 3)
        put('dead', `${HN.deaths} 次`)
        if (PIP) { // 浮動視窗：能開才有按鈕；不能開的手機寫一行原因；開過之後寫這一次有沒有被系統暫停
            const w = L.el.querySelector('.flw'), fb = w.querySelector('button'), can = !!PIP.MODE && ((HN.on && HN.ai) || PIP.on()), msg = PIP.note() || PIP.why() || (can ? '切到其他 App 之前先按這裡，狩獵會在小視窗裡繼續' : '')
            w.classList.toggle('hidden', !can && !msg); fb.classList.toggle('hidden', !can)
            const fl = PIP.on() ? '收回浮動視窗' : '縮成浮動視窗'; if (fb.textContent !== fl) fb.textContent = fl
            put('fl', msg); const rp = E.dbg ? PIP.rep() : ''; put('flr', rp); w.querySelector('details').classList.toggle('hidden', !rp)
        }
    }
    return { L, setPip: (x) => { PIP = x }, frzText, enter, leave, on: () => L.on, active, paint, status, _loop: loop, _watch: watch }
}
