// 預計正式開服（T-LAUNCH，2026-12-27）：登入畫面、封測結束後的維護畫面、封測感謝畫面上的開服時間與倒數。只有畫面：不連線、不讀寫存檔、不會自己開放伺服器。
//   只在公開測試服（config env:'public'）與 Beta 顯示；內測服沒有刪檔、也不是這次開服的伺服器。
//   對外一律寫「預計正式開服」（創辦人 2026-12-27）。改時間：改 AT 與 DAY，並同步 src/news.js、updates/launch/、官網 js/config.js 的 LAUNCH。
//   三個時段：開服前＝倒數；過了 AT 而伺服器還在維護＝「開服準備中」；過了 AT 而伺服器已開放＝登入畫面的標示自動消失。
//   封測結束（CBT_END）之後的那一次維護，維護畫面改成「封測已結束」：GM 填的恢復時間只顯示時分，跨日會誤導，所以改顯示開服日期。
;(() => {
    'use strict'
    const AT = Date.parse('2026-12-31T12:00:00+08:00'), CBT_END = Date.parse('2026-12-27T22:00:00+08:00')
    const DAY = '2026/12/31（四）中午 12:00', DAY_S = '12/31（四）12:00'
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname)
    const fake = local ? Date.parse(new URLSearchParams(location.search).get('lnow') || '') : NaN // 本機測試：?lnow=2026-12-28T10:00:00+08:00
    let skew = isNaN(fake) ? 0 : fake - Date.now(); const now = () => Date.now() + skew
    const on = (window.OL_CONFIG || {}).env === 'public' || /\/beta\/(index\.html)?$/.test(location.pathname) || !isNaN(fake)
    const pad = (n) => String(n).padStart(2, '0')
    const left = () => { const s = Math.max(0, Math.ceil((AT - now()) / 1000)); return `${Math.floor(s / 86400)} 天 ${pad(Math.floor(s % 86400 / 3600))}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}` }
    const set = (el, t) => { if (el && el.textContent !== t) el.textContent = t }
    const $ = (id) => document.getElementById(id)
    // 封測結束後、開服前開始的維護（since＝這次維護開始的時間）；開服之後的例行維護不算
    const closed = (since) => on && (since >= CBT_END || now() >= CBT_END) && !(since >= AT) // since 是伺服器給的時間：玩家的時鐘不準也判斷得對
    let block = false // 維護畫面要不要放開服資訊（game.js 的 maintTick 每 0.5 秒告知）
    function tick() {
        const soon = now() < AT
        const lg = $('lgLaunch'); if (lg) { lg.classList.toggle('hidden', !on || !soon); if (on && soon) set($('lgLaunchT'), '倒數 ' + left()) }
        const rs = $('rsLaunch'); if (rs) { rs.classList.toggle('hidden', !block); if (block) { set($('rsLaunchD'), DAY); set($('rsLaunchT'), soon ? left() : '開服準備中') } }
    }
    window.OL_LAUNCH = {
        on, DAY, DAY_S, closed,
        sync(ms) { if (isNaN(fake) && isFinite(ms)) skew = ms }, // 用伺服器時間校正倒數（game.js 的 rsPoll）
        maint(show, since) { const b = !!show && on && !(since >= AT); if (b !== block) { block = b; tick() } },
        title: '封測已結束',
        note: '感謝你陪奧蘭德走過封測。帳號會保留，正式開服後用同一個 Google 帳號登入即可。\n開服時間如有調整，會在官網 oldland.tw 公告。'
    }
    if (on) { tick(); setInterval(tick, 1000) }
})()
