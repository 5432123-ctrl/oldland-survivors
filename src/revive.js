// 死亡復活（2026-12-22 Beta；第三、四章 BOSS 改版的配套）：單人副本倒下後的 10 秒復活倒數。
// 規則、價格、次數與資格都在伺服器（supabase/schema.sql 的 @revive：run_revive 扣款與次數、revive_info 這一站的規則與錢包）。這支只負責：
//   一、城鎮讀一次規則（revive_info，最多每 5 分鐘一次；戰鬥中不讀）。
//   二、倒下時判斷能不能復活：有伺服器場次的單人出征（團本、世界 BOSS、演習、二轉試玩、新手的命危場次都不算）、終局王還沒倒下、這一站開放、
//       這個副本開放、次數還沒用完（用完＝直接走原本的倒下結算）。能的話 game.js 停在 'revive' 狀態（戰鬥暫停、畫面照畫），這裡顯示倒數。
//   三、按下復活 → run_revive（同一時間只有一個請求；網路失敗就在倒數內自動重送同一個 p_n——伺服器對同一次復活只扣一次）。
//       成功 → game.js 的 rvApply：生命全滿、立即施放職業怒技、3 秒無敵；BOSS 的血量與戰鬥進度不動。
//   四、放棄、逾時 → 原本的倒下結算（gameOver），完全照舊。
// 錢包：Beta 站（伺服器判定 cur = tdia）只用 Beta 測試錢包的測試鑽石，正式站用存檔的鑽石（cur = dia）。
// 自動狩獵：hunt.js 只在 'play' 狀態操作，所以 AI 永遠不會按復活；倒數結束照原本的倒下流程（真人在旁邊可以自己按）。
// 戰鬥中唯一的請求是玩家自己按下的這一次付費復活（正式站另外先送出還沒上傳的存檔，同結算的做法）。
window.OL_REVIVE_MK = (E) => {
    'use strict'
    const SECS = 10, ARM = 600, GRACE = 12000 // 倒數秒數；畫面出現後多久才能按（毫秒，防止還在操作的手指誤觸）；倒數結束時請求還沒回來，最多再等多久
    const C = 2 * Math.PI * 54 // 倒數圈的周長（SVG r = 54）
    const RV = { info: null, at: 0, q: null, run: null, n: 0, open: false, g: null, t0: 0, end: 0, busy: false, msg: '', beat: -1, tm: 0, el: null }
    const $ = (s) => (RV.el ? RV.el.querySelector(s) : null)
    const fmt = (v) => Math.max(0, Math.floor(+v || 0)).toLocaleString('en-US')
    const I = () => RV.info || { on: false }
    const cur = () => (I().cur === 'tdia' ? 'tdia' : 'dia')
    const price = (k) => { const c = I().cost; return Array.isArray(c) ? +c[k - 1] || 0 : 0 }
    const bal = () => { if (cur() === 'tdia') { const w = E.tw(); return w ? +w.dia || 0 : +I().bal || 0 } return +E.save.dia || 0 }
    const ultName = () => { try { return E.ultName() || '必殺技' } catch (_) { return '必殺技' } }
    const hunting = () => { try { return !!E.hunting() } catch (_) { return false } }

    // ── 一、規則（城鎮）
    function town() {
        if (!E.OLA || !E.srv() || RV.q) return
        if (RV.info && Date.now() - RV.at < 300000) return
        RV.q = E.OLA.rpc('revive_info', {}).then((r) => { RV.info = r && r.ok && r.on ? r : { on: false }; RV.at = Date.now() })
            .catch((e) => { if (E.noFn(e)) { RV.info = { on: false }; RV.at = Date.now() } }) // 伺服器還沒有這組函式＝不開放；其他錯誤下次進城再問
            .finally(() => { RV.q = null })
    }

    // ── 二、倒下時：能不能復活
    function can() {
        const G = E.G, F = I()
        if (!F.on || !G || G.raid || G.ghost || G.demo || G.won || G.quit || G.over || G.endT > 0) return false
        const R = G.run
        if (!R || !R.srv || !R.id || R.void || R.locked || R.rs || R.ng) return false // R.ng：新手第一次普通通關的「命危・死騎降臨」場次，本來就有保命機制
        if (Array.isArray(F.dg) && !F.dg.includes(R.dg)) return false
        if (RV.run !== R.id) { RV.run = R.id; RV.n = 0 } // 新的一場：次數重新計算（以伺服器回覆為準）
        return RV.n < (F.max | 0) && price(RV.n + 1) > 0
    }
    // game.js 在倒下 1.6 秒後呼叫：回傳 true＝進入復活倒數（不要結算）；false＝照原本的 gameOver
    function offer() {
        let ok = false
        try { ok = can() } catch (e) { console.warn('revive', e) }
        if (!ok) return false
        mount(); if (!RV.el) return false
        E.enter()
        Object.assign(RV, { open: true, g: E.G, t0: performance.now(), busy: false, msg: '', beat: -1 })
        RV.end = RV.t0 + SECS * 1000
        RV.el.classList.remove('hidden'); RV.el.classList.remove('hot')
        paint(); clearInterval(RV.tm); RV.tm = setInterval(tick, 100)
        E.tone(196, 0.5, 'sine', 0.09, -60); E.tone(147, 0.7, 'triangle', 0.06, -40, 0.15)
        return true
    }
    function close() { RV.open = false; RV.busy = false; clearInterval(RV.tm); RV.tm = 0; if (RV.el) RV.el.classList.add('hidden') }
    function tick() {
        if (!RV.open) return
        if (E.state !== 'revive' || E.G !== RV.g) return close() // 其他流程已經結束了這一場（全服重啟、換裝置登入、回到登入畫面）
        const now = performance.now(), left = (RV.end - now) / 1000
        if (left <= 0) {
            if (RV.busy && now < RV.end + GRACE) return paint() // 已經送出復活：等伺服器的結果
            return quit()
        }
        const s = Math.ceil(left)
        if (s !== RV.beat) { RV.beat = s; const hot = s <= 3; RV.el.classList.toggle('hot', hot); E.tone(hot ? 92 : 70, 0.12, 'sine', hot ? 0.13 : 0.09); E.tone(hot ? 80 : 60, 0.1, 'sine', hot ? 0.1 : 0.07, 0, 0.15) } // 心跳：最後 3 秒加快變紅
        paint()
    }
    function quit() { if (!RV.open || RV.busy) return; close(); E.over() } // 放棄或逾時：原本的倒下結算
    function giveUp() { if (RV.open && !RV.busy) { E.tone(300, 0.12, 'triangle', 0.05, -120); quit() } }

    // ── 三、按下復活
    async function press() {
        if (!RV.open || RV.busy || performance.now() - RV.t0 < ARM) return
        const k = RV.n + 1, cost = price(k)
        if (!(cost > 0) || bal() < cost) return
        const G = RV.g, run = G.run.id
        RV.busy = true; RV.msg = ''; paint(); E.tone(880, 0.08, 'triangle', 0.06)
        let r
        for (;;) {
            r = await send(run, k)
            if (!(r && r.net)) break
            if (!RV.open || E.G !== G || performance.now() > RV.end + GRACE) break
            RV.msg = '連線不穩，正在重新送出…（不會重複扣款）'; paint(); await E.wait(900)
        }
        const live = RV.open && E.G === G && E.state === 'revive'
        RV.busy = false
        if (r && r.ok) {
            sync(r)
            if (live) { RV.n = Math.max(RV.n, r.rv | 0, k); close(); E.apply(); return }
            E.note(`⚠ 死亡復活的扣款（${cur() === 'tdia' ? 'Beta 測試鑽石' : '鑽石'} ${fmt(r.cost)}）在這一場結束後才完成，沒有復活成功。請截圖回報 GM 核對補償。`)
            return // 扣了款（包含 dup：前一次送出的請求已經扣款、回應遺失）卻沒能復活：聊天提示＋audit_log 讓 GM 核對
        }
        if (!live) return
        if (r && (r.reason === 'seq' || r.reason === 'limit') && r.rv != null) RV.n = Math.max(RV.n, r.rv | 0)
        if (r && r.reason === 'dia' && r.bal != null && RV.info) { RV.info.bal = +r.bal || 0; if (cur() === 'tdia') E.twSet(+r.bal || 0) }
        RV.msg = r && r.reason === 'dia' ? '' : why(r); paint() // 鑽石不足：按鈕與餘額那一列已經寫了還差多少
        if (RV.open && !(RV.n < (I().max | 0))) { RV.msg = why({ reason: 'limit' }) ; paint() }
        if (performance.now() >= RV.end) quit() // 倒數已經結束：照原本的倒下結算
    }
    // 送出一次（正式站：先把還沒上傳的存檔送出，帶目前的存檔版本；存檔版本對不上就同步後再送，同結算）。回傳伺服器的結果，或 { net: true }（可以重送）
    async function send(run, k) {
        try {
            if (cur() !== 'dia') return (await E.OLA.rpc('run_revive', { p_run: run, p_n: k, p_rev: null })) || { net: true }
            const A = E.ACCT
            for (let t = 0; t < 3; t++) {
                for (let i = 0; i < 25 && (A.dirty || A.busy); i++) { if (!A.busy && (!i || !A.fails)) E.cloudPush(); else if (!A.busy) break; await E.wait(200) }
                if (A.dirty) return { net: true }
                const r = await E.OLA.rpc('run_revive', { p_run: run, p_n: k, p_rev: A.rev })
                if (r && r.reason === 'stale') { A.dirty = true; await E.wait(300); continue } // 雲端的存檔比手上新：先同步再送（同 settleSrv）
                return r || { net: true }
            }
            return { ok: false, reason: 'stale' }
        } catch (e) {
            if (e && e.moved) return { ok: false, reason: 'moved' }
            if (E.noFn(e)) return { ok: false, reason: 'off' }
            return e && (e.net || !e.status || e.status >= 500) ? { net: true } : { ok: false, reason: 'err' }
        }
    }
    // 伺服器回傳的錢包與存檔
    function sync(r) {
        if (r.data && r.rev != null) E.useSrv(r) // 正式站：扣過鑽石的新存檔（重送的 dup 也帶著目前的存檔）
        if (r.bal != null) { if (RV.info) RV.info.bal = +r.bal || 0; if (r.cur === 'tdia') E.twSet(+r.bal || 0) }
    }
    const WHY = { dia: '鑽石不足', limit: '這一場的復活次數已經用完', off: '目前沒有開放死亡復活', norun: '這一場已經不能復活了', won: '終局王已經倒下，照通關結算',
        env: '這一場不能在這個站復活', dungeon: '這個副本沒有開放死亡復活', seq: '復活次數和伺服器不一致，已重新整理，請再按一次', stale: '存檔正在同步，請再按一次',
        ops: '伺服器維護中，暫時不能復活', restart: '伺服器即將重啟，暫時不能復活', banned: '帳號目前無法使用這個功能', moved: '帳號已在其他裝置登入',
        net: '連不上伺服器，請確認網路後再按一次', err: '復活失敗，請再按一次' }
    const why = (r) => WHY[(r && r.reason) || 'net'] || '復活失敗（' + String(r.reason).slice(0, 20) + '）'

    // ── 介面
    function mount() {
        if (RV.el || !document.body) return
        const el = document.createElement('div'); el.id = 'rvwrap'; el.className = 'hidden'
        el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'rvT')
        el.innerHTML = `<div class="rvbox">
<h2 id="rvT">你倒下了</h2>
<div class="rvring"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="rb" cx="60" cy="60" r="54"/><circle class="rf" cx="60" cy="60" r="54" style="stroke-dasharray:${C.toFixed(1)}"/></svg><b id="rvSec">${SECS}</b></div>
<ul class="rvperk"><li><i>❤</i>生命全滿</li><li><i>✦</i><span id="rvUlt"></span></li><li><i>🛡</i>3 秒無敵</li></ul>
<div class="rvkeep">BOSS 的血量與這一場的進度都會保留</div>
<button id="rvGo" class="btn big" type="button"><b>復活</b><span class="rvc" id="rvCost"></span></button>
<div class="rvbal" id="rvBal"></div>
<div class="rvmsg" id="rvMsg" aria-live="polite"></div>
<div class="rvhunt hidden" id="rvHunt">🤖 自動狩獵不會替你花鑽石復活，倒數結束照常結算</div>
<button id="rvNo" class="btn" type="button">放棄・結算這一場</button>
</div>`
        document.body.appendChild(el); RV.el = el
        $('#rvGo').addEventListener('click', () => { press() })
        $('#rvNo').addEventListener('click', giveUp)
        el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault() }) // 不讓戰鬥聊天的輸入欄失去焦點、不觸發畫面上的其他手勢
    }
    function paint() {
        if (!RV.el || !RV.open) return
        const now = performance.now(), left = Math.max(0, (RV.end - now) / 1000), k = RV.n + 1, max = I().max | 0, cost = price(k), b = bal(), tw = cur() === 'tdia'
        $('#rvSec').textContent = left > 0 ? String(Math.ceil(left)) : '…'
        $('.rvring .rf').style.strokeDashoffset = (C * (1 - left / SECS)).toFixed(1)
        $('#rvUlt').textContent = '立即施放「' + ultName() + '」'
        $('#rvCost').innerHTML = E.DIA_IMG + ' ' + fmt(cost)
        const poor = b < cost, armed = now - RV.t0 >= ARM
        const go = $('#rvGo')
        go.disabled = RV.busy || poor || !armed || !(k <= max)
        go.classList.toggle('busy', RV.busy)
        go.querySelector('b').textContent = RV.busy ? '復活中…' : poor ? '鑽石不足' : '復活'
        $('#rvBal').innerHTML = `第 ${k} 次・本場最多 ${max} 次　<span class="rvw"><i>${tw ? 'Beta 測試錢包' : '持有'}</i> ${E.DIA_IMG} ${fmt(b)}</span>` + (poor && !RV.busy ? `<em>（還差 ${fmt(cost - b)}）</em>` : '')
        $('#rvMsg').textContent = RV.busy && left <= 0 ? '正在向伺服器確認…' : RV.msg
        $('#rvNo').disabled = RV.busy
        $('#rvHunt').classList.toggle('hidden', !hunting())
    }
    // 結算／暫停畫面的一列：這一場用了幾次（伺服器確認過的次數）
    function stat() {
        const G = E.G
        return G && G.run && G.run.id && RV.run === G.run.id && RV.n > 0 ? `<div class="rvst"><span>死亡復活</span><b>使用 ${RV.n} 次</b></div>` : ''
    }
    return { town, offer, stat, close, get open() { return RV.open }, get n() { return RV.run && E.G && E.G.run && RV.run === E.G.run.id ? RV.n : 0 }, _rv: RV, _press: press }
}
