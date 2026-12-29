// 每週活躍度（P0-11，正式開服優化）。伺服器沒開放時不顯示任何入口。
// 點數全部由伺服器在既有的結算裡累計（supabase/schema.sql 的 _act）；這支只做三件事：
//   一、進村莊時問一次 act_sync（順手完成今天的簽到、更新紅點）；停在村莊跨過台灣時間 00:00 也會補問一次（隨機錯開，不會大家同時問）。戰鬥中不連線。
//   二、面板：本週點數、階段獎勵、任務進度、剩餘時間。
//   三、領取 act_claim：一次領完所有達成的階段；帶存檔版本，重送或兩台裝置同時按都只會發一次。
// 簽到選「進村莊自動完成」：一天一次、沒有選擇可做的動作不值得多一個按鈕，也不會有人因為忘記按而少拿；只用一則提示告訴玩家。
'use strict'
window.OL_ACT = (E) => {
    const A = { v: null, at: 0, day: '', off: 0, due: 0, acc: 0, busy: false, w: null, claim: false, msg: '', msgOk: false, pop: [], timer: 0 }
    const ICON = { sign: 'ui/btn-act.png', raid: 'ui/btn-friend.png', run: 'ui/chap-goblin.png', hard: 'ui/chap-crypt.png', map: 'ui/chap-forge.png', enh: 'items/stone.png', soul: 'ui/altar.png', wb: 'items/wbchest.png', pvp: 'ui/btn-equip2.png', sword: 'ui/btn-equip2.png', chest: 'items/bchest.png' }
    const WHY = { net: '連線不穩，請稍後再試。', ops: '活躍獎勵暫停領取中，請稍後再試。', off: '每週活躍目前沒有開放。', stale: '進度正在同步，請再按一次。', restart: '遊戲已更新，請重新整理頁面。', banned: '這個帳號目前無法領取。' }
    const fmt = (n) => (+n || 0).toLocaleString('en-US'), tw = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10), now = () => Date.now() + A.off
    const on = () => !!(A.v && A.v.on), open1 = () => A.v.gate !== false, ready = () => (on() && open1() ? A.v.tiers.filter((t) => t[2] === 1) : []) // gate：伺服器說這週還沒有主動參與的任務得分＝階段獎勵先不能領
    const el = (s) => document.querySelector(s)

    function css() {
        if (el('#actCss')) return
        const s = document.createElement('style'); s.id = 'actCss'; s.textContent = `
#actW { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; background: #000a; padding: 8px; }
#actW .aw { width: min(600px, 100%); max-height: 100%; display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; }
#actW .wtitle { flex: none; height: 28px; font-size: 18px; } #actW .wx { width: 44px; height: 38px; right: -8px; top: -9px; font-size: 17px; }
#actW .atop { flex: none; display: flex; align-items: flex-end; justify-content: space-between; gap: 10px; margin: 6px 4px 0; }
#actW .apt { font-size: 14px; color: #e9d7ac; } #actW .apt b { font-size: 38px; line-height: 1; color: #ffe07a; text-shadow: 0 2px 0 #5a3200, 0 0 14px #ffb43a66; margin-right: 5px; }
#actW .atm { font-size: 13px; color: #cdbb93; text-align: right; } #actW .atm b { color: #ffe2a0; }
#actW .abar { flex: none; position: relative; height: 98px; margin: 0 30px 2px 12px; }
#actW .abar .tr { position: absolute; left: 0; right: 0; top: 66px; height: 14px; border: 2px solid #14100b; border-radius: 8px; background: #2a2118; box-shadow: inset 0 2px 3px #000a, 0 0 0 1px #8a6a34; overflow: hidden; }
#actW .abar .tr i { display: block; height: 100%; background: linear-gradient(#ffe88a, #f4a92a 55%, #c9741a); box-shadow: 0 0 10px #ffb43a; transition: width .7s cubic-bezier(.2,.8,.3,1); }
#actW .an { position: absolute; top: 4px; width: 64px; margin-left: -32px; display: flex; flex-direction: column; align-items: center; color: #b9a784; font-size: 13px; font-weight: bold; text-shadow: 0 1px 2px #000; }
#actW .an .g { position: relative; width: 38px; height: 38px; border-radius: 50%; border: 2px solid #6b5636; background: radial-gradient(#3b2f22, #1c1610); display: flex; align-items: center; justify-content: center; }
#actW .an .g img { width: 26px; height: 26px; image-rendering: pixelated; filter: grayscale(.75) brightness(.75); } #actW .an .n { margin-top: 1px; font-size: 13px; } #actW .an .p { position: absolute; top: 80px; font-size: 12px; color: #cdbb93; }
#actW .an.ok { color: #ffe07a; } #actW .an.ok .g { border-color: #ffd766; background: radial-gradient(#7a5518, #2c1d0b); box-shadow: 0 0 14px #ffc64a; animation: actp 1.1s infinite alternate; } #actW .an.ok .g img, #actW .an.got .g img { filter: none; }
#actW .an.got { color: #9ad08a; } #actW .an.got .g { border-color: #5f9a4e; } #actW .an.got .g::after { content: '✓'; position: absolute; right: -6px; bottom: -5px; width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 50%; background: #3f8f36; color: #fff; font-size: 12px; }
#actW .an.pop .g { animation: actpop .6s; } @keyframes actp { to { box-shadow: 0 0 22px #ffe08a; transform: scale(1.06); } } @keyframes actpop { 30% { transform: scale(1.5) rotate(-8deg); } }
#actW .ago { flex: none; display: flex; flex-direction: column; align-items: center; gap: 3px; margin: 4px 0 8px; } #actW .ago .btn { min-width: 210px; min-height: 46px; font-size: 17px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; } #actW .ago .btn img { width: 22px; height: 22px; image-rendering: pixelated; }
#actW .ago .btn.go:not(:disabled) { color: #3a1c00; font-weight: bold; text-shadow: 0 1px 0 #fff6; border-color: #fff0b0; background: linear-gradient(#ffe88a, #f2ab34 60%, #d9851f); box-shadow: 0 0 16px #ffb43a88; }
#actW .amsg { min-height: 18px; font-size: 13px; color: #ff9d86; } #actW .amsg.ok { color: #a8e08e; }
#actW .als { flex: 0 1 auto; min-height: 60px; overflow-y: auto; -webkit-overflow-scrolling: touch; touch-action: pan-y; display: flex; flex-direction: column; gap: 6px; padding: 0 2px; }
#actW .at { display: grid; grid-template-columns: 44px 1fr auto; align-items: center; gap: 10px; padding: 7px 12px 7px 8px; border: 1px solid #7a5f35; border-radius: 6px; background: linear-gradient(#33281ce6, #211a12e6); }
#actW .at > img { width: 40px; height: 40px; object-fit: contain; image-rendering: pixelated; } #actW .at .t { font-size: 15px; font-weight: bold; color: #ffeec4; } #actW .at .s { margin-top: 1px; font-size: 13px; color: #cdbb93; line-height: 1.3; } #actW .at .pr { height: 8px; margin-top: 6px; border-radius: 5px; background: #120e0a; box-shadow: 0 0 0 1px #5c4828; overflow: hidden; } #actW .at .pr i { display: block; height: 100%; background: linear-gradient(#b7e07a, #5fa138); }
#actW .at .q { text-align: right; font-size: 13px; color: #cdbb93; white-space: nowrap; } #actW .at .q b { display: block; font-size: 17px; color: #ffe07a; } #actW .at.full { opacity: .72; } #actW .at.full .q b { color: #9ad08a; }
#actW .dots { display: flex; gap: 5px; margin-top: 6px; } #actW .dots i { width: 14px; height: 14px; border-radius: 3px; background: #120e0a; box-shadow: 0 0 0 1px #5c4828; } #actW .dots i.y { background: linear-gradient(#ffe88a, #e8982a); box-shadow: 0 0 0 1px #ffd766; }
#actW .ft { flex: none; margin-top: 7px; text-align: center; font-size: 12.5px; color: #b9a784; }
@media (max-height: 460px) { #actW .aw { width: min(760px, 100%); display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: auto auto auto 1fr auto; column-gap: 14px; } #actW .wtitle { grid-column: 1 / -1; } #actW .atop { grid-area: 2 / 1; } #actW .abar { grid-area: 3 / 1; } #actW .ago { grid-area: 4 / 1; } #actW .als { grid-area: 2 / 2 / 5 / 3; } #actW .ft { grid-column: 1 / -1; margin-top: 3px; } #actW .an { width: 48px; margin-left: -24px; } }
@media (max-width: 430px) { #actW .abar { margin: 0 24px 2px 4px; } #actW .an { width: 52px; margin-left: -26px; } }
@media (prefers-reduced-motion: reduce) { #actW .an .g { animation: none !important; } }`
        document.head.appendChild(s)
    }
    const left = () => { const s = Math.max(0, Math.floor((Date.parse(A.v.end) - now()) / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return d ? `${d} 天 ${h} 小時` : h ? `${h} 小時 ${m} 分` : `${m} 分鐘` }
    function hud() { const b = el('#btnWeek'); if (!b) return; b.classList.toggle('hidden', !on()); b.classList.toggle('unread', ready().length > 0) }

    function taskHtml(t) {
        const full = t.p >= t.cap, steps = Math.ceil(t.cap / t.pt), day = t.k === 'sign' && steps <= 7
        const bar = day ? `<div class="dots">${Array.from({ length: steps }, (_, i) => `<i class="${i < t.p / t.pt ? 'y' : ''}"></i>`).join('')}</div>`
            : `<div class="pr"><i style="width:${Math.min(100, Math.round(t.need * steps > 1 ? t.n / (t.need * steps) * 100 : t.p / t.cap * 100))}%"></i></div>`
        const sub = full ? '本週完成' : day ? '每天 +' + t.pt : t.need > 1 ? `${t.n % t.need}／${t.need}・+${t.pt}` : steps > 1 ? '每次 +' + t.pt : '每週一次'
        const D = t.tgt && E.dgName(t.tgt.dg, t.tgt.df), s = D ? `親自通關「${D[0]}」${t.tgt.df ? D[1] + '以上' : ''}` : t.s // 指定挑戰：這一週指定你打哪一個副本（伺服器依解鎖進度決定）
        return `<div class="at${full ? ' full' : ''}" data-k="${E.esc(t.k)}"><img src="${E.aurl(t.tgt ? 'ui/chap-' + t.tgt.dg + '.png' : ICON[t.i] || ICON.sign)}" alt=""><div><div class="t">${E.esc(t.t)}</div>${s ? `<div class="s">${E.esc(s)}</div>` : ''}${bar}</div><div class="q"><b>${t.p}／${t.cap}</b>${sub}</div></div>`
    }
    function render() {
        if (!A.w) return
        const v = A.v, win = A.w.firstChild, sc = win.querySelector('.als') ? win.querySelector('.als').scrollTop : 0, max = v.tiers[v.tiers.length - 1][0], due = ready(), sum = due.reduce((a, t) => a + t[1], 0), nx = v.tiers.find((t) => t[2] === 0)
        const pw = Math.min(100, v.pts / max * 100), old = win.querySelector('.tr i'), from = old ? old.style.width : '0%'
        const dia = `<img src="${E.aurl('items/dia.png')}" alt="鑽石">`
        win.innerHTML = `<div class="wtitle"><span>每週活躍</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div>
<div class="atop"><div class="apt"><b>${v.pts}</b>本週活躍度</div><div class="atm">剩餘 <b class="alt">${left()}</b></div></div>
<div class="abar"><div class="tr"><i style="width:${from}"></i></div>${v.tiers.map((t) => `<div class="an${t[2] === 1 ? ' ok' : t[2] === 2 ? ' got' : ''}${A.pop.includes(t[0]) ? ' pop' : ''}" style="left:${t[0] / max * 100}%"><span class="g">${dia}</span><span class="n">${fmt(t[1])}</span><span class="p">${t[0]}</span></div>`).join('')}</div>
<div class="ago"><button class="btn${due.length ? ' go' : ''}" data-a="get"${due.length && !A.claim && !v.pause ? '' : ' disabled'}>${A.claim ? '領取中…' : due.length ? `領取 ${dia} ${fmt(sum)}` : !open1() && v.pts >= v.tiers[0][0] ? '完成任一項戰鬥任務就能領取' : nx ? `再 ${nx[0] - v.pts} 點可領下一份` : '本週獎勵全部領完了'}</button><div class="amsg${A.msgOk ? ' ok' : ''}">${E.esc(A.msg || (v.pause ? WHY.ops : ''))}</div></div>
<div class="als">${v.tasks.map(taskHtml).join('')}</div><div class="ft">每週一 00:00 重新開始，沒領的獎勵會寄到你的信箱</div>`
        win.querySelector('.als').scrollTop = sc; A.pop = []
        requestAnimationFrame(() => { const i = win.querySelector('.tr i'); if (i) i.style.width = pw + '%' })
    }
    function close() { if (!A.w) return; A.w.remove(); A.w = null; clearInterval(A.timer); window.removeEventListener('keydown', key, true) }
    const key = (e) => { if (e.code === 'Escape') { e.stopPropagation(); e.preventDefault(); close() } }
    async function open() {
        if (A.w) return close()
        if (!on()) return
        css(); E.hideTip(); if (E.joyStop) E.joyStop(); A.msg = ''
        const w = document.createElement('div'); w.id = 'actW'; w.innerHTML = '<div class="win aw"></div>'; A.w = w; document.body.appendChild(w)
        w.addEventListener('click', (e) => { if (e.target === w) return close(); const b = e.target.closest('[data-a]'); if (!b) return; if (b.dataset.a === 'x') close(); else if (b.dataset.a === 'get') claim() })
        window.addEventListener('keydown', key, true); render(); E.tone(660, 0.08, 'triangle', 0.05)
        A.timer = setInterval(() => { const t = A.w && A.w.querySelector('.alt'); if (t) t.textContent = left() }, 20000)
        if (Date.now() - A.at > 4000) { await sync(true); if (A.w) { if (on()) render(); else close() } }
    }

    // 進村莊／跨日／打開面板：更新狀態（伺服器順手完成今天的簽到）
    async function sync(quiet) {
        if (A.busy || !E.acct()) return
        A.busy = true; A.due = 0
        try {
            const r = await E.rpc('act_sync', {})
            if (!r || !r.ok) throw new Error((r && r.reason) || 'net')
            A.at = Date.now(); if (r.now) A.off = Date.parse(r.now) - Date.now(); A.day = tw(now()); A.v = r; if (!A.claim) A.msg = ''
            if (r.on && r.sg > 0) setTimeout(() => { if (E.state === 'town' || E.state === 'menu') { E.gearToast(`📅 今天的簽到完成，活躍度 +${r.sg}`); E.tone(784, 0.1, 'triangle', 0.05); E.tone(1175, 0.16, 'triangle', 0.05, 0, 0.09) } }, quiet ? 0 : 1500)
            if (r.on && r.last && r.last.n > 0) { const k = 'ol_act_last'; let seen = ''; try { seen = localStorage.getItem(k) } catch (_) { } if (seen !== r.env + r.last.wk) { try { localStorage.setItem(k, r.env + r.last.wk) } catch (_) { } setTimeout(() => E.gearToast(`上週沒領的活躍獎勵 ${fmt(r.last.n)} 鑽石，已經幫你${r.env === 'beta' ? '存進測試錢包' : '寄到信箱'}`), 4500) } }
        } catch (e) {
            if (E.noFn(e)) { A.v = null; A.at = Date.now(); A.day = tw(now()) } // 資料庫還沒有這個功能：當作沒開放
            else A.due = Date.now() + 60000 + Math.random() * 60000 // 之後再問；畫面沿用上一次的內容
        } finally { A.busy = false }
        hud(); if (A.w && !A.claim) { if (on()) render(); else close() }
    }
    // 先把還沒上傳的進度送出，伺服器才會用同一個存檔版本結算；回傳是否已經同步好
    async function flush() { for (let i = 0; i < 40 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) } return !E.ACCT.dirty }
    async function claim() {
        if (A.claim || !ready().length) return
        A.claim = true; A.msg = ''; render(); let r = null
        try {
            for (let a = 0; a < 2; a++) {
                r = await flush() ? await E.rpc('act_claim', { p_rev: E.ACCT.rev }) : { ok: false, reason: 'net' }
                if (!r || r.reason !== 'stale') break
                E.ACCT.dirty = true // 雲端版本比手上的新：先同步再試一次
            }
        } catch (e) { r = { ok: false, reason: 'net' } }
        A.claim = false
        if (r && r.ok) {
            if (r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta(); E.refreshMenu(); try { E.renderGear() } catch (_) { } }
            if (r.v) A.v = { ...A.v, ...r.v }
            A.pop = r.t || []; A.msgOk = true; A.msg = r.n ? `獲得 ${fmt(r.n)} 鑽石${r.tdia != null ? '（測試錢包）' : ''}` : '這些獎勵已經領過了。'
            if (r.n) { E.gearToast(`獲得每週活躍獎勵：${fmt(r.n)} 鑽石`); E.tone(784, 0.12, 'triangle', 0.07); E.tone(1047, 0.16, 'triangle', 0.07, 0, 0.1); E.tone(1568, 0.4, 'triangle', 0.06, 0, 0.22) }
        } else { A.msgOk = false; A.msg = WHY[r && r.reason] || WHY.net; E.tone(180, 0.2, 'square', 0.05); if (r && r.reason === 'stale' && E.cloudTouch) { E.cloudTouch(); E.cloudPush() } if (r && r.reason === 'off') sync(true) }
        hud(); render()
    }
    function town() { hud(); if (!E.acct()) return; if (Date.now() - A.at > 60000 || A.day !== tw(now())) sync() }
    function tick(dt) { // 村莊裡每秒看一次時鐘，不連線
        A.acc += dt; if (A.acc < 1) return; A.acc = 0
        if (A.due) { if (Date.now() >= A.due) sync() } else if (A.at && A.day !== tw(now())) A.due = Date.now() + 2000 + Math.random() * 40000
    }
    const b = el('#btnWeek'); if (b) b.onclick = open
    return { A, town, tick, open, close, sync, claim, isOpen: () => !!A.w }
}
