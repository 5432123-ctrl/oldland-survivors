// 浮動狩獵視窗（T-FLOAT 原型，2027-01-02）：把「狩獵中」縮成系統的子母畫面小視窗，玩家可以切到其他 App。
//   做法：一張 382×160 的小畫布只畫狀態文字（每秒一格）→ captureStream → <video> → 系統子母畫面（Picture-in-Picture）。
//       小視窗裡看到的就是真正的狩獵狀態，不是預錄影片；沒有聲音、不播任何音訊、不用任何隱藏的保活手段。
//       戰鬥由誰推進完全沒變：還是低耗能模式的計時器補算（src/huntlp.js）。這支只負責「小視窗」和「量測」。
//   小視窗左邊的圓點每跳一次＝網頁的計時器實際醒來一次：圓點停住不動＝網頁被系統暫停了（不假裝有在打）。
//   量測（真機驗收用）：浮動期間每秒記一次「距離上一次醒來多久」，分成 ≤2 秒／≤10 秒／≤70 秒／≤180 秒／更久 五格，
//       加上期間完成的場數、戰鬥秒數、被系統暫停的次數與少打的秒數。每 10 秒存一份在本機（localStorage），
//       網頁在浮動期間被系統關掉時，下次開啟看得到上一次停在哪裡。只存在本機，不送伺服器、不碰存檔。
//   平台：Android Chrome／電腦 Chrome、Edge 用標準 API；iPhone Safari 用標準 API 或 webkit 的舊寫法；
//       iPhone「加入主畫面」的版本系統不提供子母畫面（WebKit 280627），按鈕不出現、改顯示一行說明。
window.OL_HUNTPIP_MK = (E) => {
    'use strict'
    const H = E.H, HN = H.HN, LP = E.LP, L = LP.L
    const W = 382, HT = 160, KEY = 'ol-float-log', FONT = 'system-ui,-apple-system,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif'
    const P = { on: false, cv: null, cx: null, v: null, tm: 0, s: null, last: null, prev: null, err: '', bl: 0, busy: false }
    const now = () => performance.now()
    const hms = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), p = (n) => String(n).padStart(2, '0'); return (h ? h + ':' + p(Math.floor(s / 60) % 60) : p(Math.floor(s / 60))) + ':' + p(s % 60) }
    const hm = (ms) => { const x = new Date(ms); return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0') }
    // 這台裝置能不能開：'std' 標準 API、'wk' iPhone 舊寫法、'' 不行
    const MODE = (() => {
        try {
            const c = document.createElement('canvas'), v = document.createElement('video')
            if (!c.captureStream) return ''
            if (document.pictureInPictureEnabled && v.requestPictureInPicture) return 'std'
            if (v.webkitSupportsPresentationMode && typeof v.webkitSetPresentationMode === 'function' && v.webkitSupportsPresentationMode('picture-in-picture')) return 'wk'
        } catch (_) { }
        return ''
    })()
    const why = () => MODE ? '' : /^ios\/.*\/pwa$/.test(E.dev) ? '主畫面版不支援浮動視窗，請改用 Safari 開啟遊戲' : /^(ios|android)/.test(E.dev) ? '這個瀏覽器不支援浮動視窗' : ''
    try { const o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.t0) { P.prev = o; if (!o.end) { o.killed = 1; localStorage.setItem(KEY, JSON.stringify(o)) } } } catch (_) { } // 上一次浮動的紀錄；沒有正常結束＝網頁在浮動期間被關掉

    // ───────── 小視窗的畫面 ─────────
    const COL = { '': '#7ee08a', off: '#e08a6a', net: '#e0c060', end: '#b0a890' }
    function draw() {
        const x = P.cx; if (!x) return
        const [t, c, sub] = LP.status(), col = COL[c] || COL['']
        let l2 = ''
        if (HN.on) l2 = `第 ${HN.runs + 1} 場・${hms(HN.secs + HN.runSecs)}`
        else l2 = String(sub || '').split('\n')[0]
        P.bl ^= 1
        x.fillStyle = '#000'; x.fillRect(0, 0, W, HT)
        x.fillStyle = col; x.globalAlpha = HN.on ? (P.bl ? 1 : 0.35) : 1; x.beginPath(); x.arc(40, 62, 11, 0, Math.PI * 2); x.fill(); x.globalAlpha = 1
        x.textBaseline = 'middle'; x.textAlign = 'left'
        x.font = 'bold 46px ' + FONT; x.fillText(t === '自動狩獵中' ? '狩獵中' : t, 66, 64, W - 82)
        x.fillStyle = '#c2b896'; x.font = '25px ' + FONT; x.fillText(l2, 28, 122, W - 48)
    }
    function prepare() {
        if (P.v || !MODE) return !!P.v
        try {
            const cv = document.createElement('canvas'); cv.width = W; cv.height = HT
            P.cv = cv; P.cx = cv.getContext('2d', { alpha: false }); draw()
            const v = document.createElement('video'); v.muted = true; v.defaultMuted = true; v.playsInline = true; v.autoplay = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.className = 'flv'; v.width = W; v.height = HT
            v.srcObject = cv.captureStream() // 不帶幀率＝畫布有畫才送一格（每秒一格）
            v.addEventListener('enterpictureinpicture', begin); v.addEventListener('leavepictureinpicture', end)
            v.addEventListener('webkitpresentationmodechanged', () => { if (v.webkitPresentationMode === 'picture-in-picture') begin(); else end() })
            v.addEventListener('pause', () => { if (P.on) v.play().catch(() => { }) }) // 小視窗上的暫停鈕沒有意義（狩獵不靠這支影片推進）：畫面繼續更新
            P.v = v
            const slot = L.el && L.el.querySelector('.flw'); if (slot) slot.insertBefore(v, slot.firstChild)
            v.play().catch(() => { })
            try { if (navigator.mediaSession) for (const a of ['play', 'pause', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack']) try { navigator.mediaSession.setActionHandler(a, a === 'play' || a === 'pause' ? () => { v.play().catch(() => { }) } : null) } catch (_) { } } catch (_) { }
            return true
        } catch (e) { P.err = String(e && e.message || e); P.v = null; return false }
    }
    // 按鈕按下（一定要在玩家的點擊裡呼叫：系統只允許使用者手勢開啟子母畫面）
    function open() {
        if (P.on || !MODE || !HN.on) return
        if (!prepare()) return fail(P.err || '無法建立小視窗')
        const v = P.v; P.err = ''; draw()
        const again = async () => { try { await v.play(); if (MODE === 'std') await v.requestPictureInPicture(); else v.webkitSetPresentationMode('picture-in-picture') } catch (e) { fail(e) } } // 影片還沒開始播：播起來再試一次（手勢的有效時間內）
        try {
            if (MODE === 'std') v.requestPictureInPicture().catch(again)
            else if (v.readyState >= 1) v.webkitSetPresentationMode('picture-in-picture'); else again()
        } catch (e) { again() }
    }
    function fail(e) { P.err = '這台裝置現在開不了浮動視窗' + (e && e.name ? `（${e.name}）` : ''); console.warn('huntpip', e); LP.paint() }
    function close() {
        if (!P.on || !P.v) return
        try { if (MODE === 'std' && document.pictureInPictureElement) document.exitPictureInPicture().catch(() => { }); else if (P.v.webkitSetPresentationMode) P.v.webkitSetPresentationMode('inline') } catch (_) { }
    }

    // ───────── 量測 ─────────
    const battleSecs = () => HN.secs + HN.runSecs
    function begin() {
        if (P.on) return
        P.on = true; P.err = ''
        const t = now()
        P.s = { t0: Date.now(), end: 0, m0: t, last: t, beats: 0, g: [0, 0, 0, 0, 0], max: 0, hid: 0, runs0: HN.runs, secs0: battleSecs(), frz0: HN.frzN, lost0: HN.lost, runs: 0, secs: 0, frz: 0, lost: 0, dur: 0, dev: E.dev, vis: document.visibilityState, stop: '' }
        clearInterval(P.tm); P.tm = setInterval(beat, 1000)
        if (!L.on) LP.enter('user') // 從遊戲畫面直接浮動：同時進入低耗能（畫面與聲音停下，戰鬥改由計時器推進）
        store(); draw(); LP.paint()
    }
    function tally() {
        const s = P.s, t = now(), gap = (t - s.last) / 1000; s.last = t; s.beats++
        s.g[gap <= 2 ? 0 : gap <= 10 ? 1 : gap <= 70 ? 2 : gap <= 180 ? 3 : 4]++; if (gap > s.max) s.max = gap
        if (document.hidden) s.hid++
        s.dur = (Date.now() - s.t0) / 1000; s.runs = HN.runs - s.runs0; s.secs = battleSecs() - s.secs0; s.frz = HN.frzN - s.frz0; s.lost = HN.lost - s.lost0
        if (!HN.on && !s.stop) s.stop = HN.why || 'stop'
    }
    function beat() {
        if (!P.on || !P.s) return
        tally(); draw()
        if (P.v && P.v.paused) P.v.play().catch(() => { })
        if (P.s.beats % 10 === 0) store()
    }
    function store() { try { localStorage.setItem(KEY, JSON.stringify(P.s)) } catch (_) { } }
    function end() {
        if (!P.on) return
        P.on = false; clearInterval(P.tm); P.tm = 0
        tally(); P.s.end = Date.now(); P.s.hidEnd = document.hidden ? 1 : 0; P.last = P.s; store()
        LP.paint()
    }
    // 一行給玩家看的結果（低耗能畫面）；rep() 是完整的驗收數字
    function note() {
        if (P.err) return P.err
        if (P.on) return '浮動視窗開著：可以切到其他 App'
        const s = P.last; if (!s) return ''
        const head = `浮動視窗 ${hm(s.t0)}～${hm(s.end)}`
        if (s.frz > 0 || s.g[4] > 0) return `${head}：被系統暫停 ${Math.max(s.frz, s.g[4])} 次` + (s.lost >= 5 ? `，少打 ${hms(s.lost)}` : '')
        return `${head}：狩獵沒有中斷`
    }
    function rep(s) {
        s = s || P.s || P.last || P.prev; if (!s) return ''
        const g = s.g || []
        return [`${hm(s.t0)}～${s.end ? hm(s.end) : s.killed ? '（網頁被關閉）' : '進行中'}　${s.dev || ''}`,
            `經過 ${hms(s.dur)}・戰鬥 ${hms(s.secs)}・完成 ${s.runs} 場`,
            `醒來 ${s.beats} 次：≤2秒 ${g[0] | 0}｜≤10秒 ${g[1] | 0}｜≤70秒 ${g[2] | 0}｜≤3分 ${g[3] | 0}｜更久 ${g[4] | 0}`,
            `最長間隔 ${Math.round((s.max || 0) * 10) / 10} 秒・背景 ${s.hid | 0} 次・系統暫停 ${s.frz | 0} 次・少打 ${hms(s.lost)}` + (s.stop ? `・停止：${H.WHY[s.stop] || s.stop}` : '')].join('\n')
    }
    return { P, MODE, why, prepare, open, close, note, rep, on: () => P.on, _begin: begin, _end: end, _beat: beat }
}
