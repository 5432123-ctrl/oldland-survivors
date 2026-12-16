// 長時間遊玩耐久測試：開頁前就裝上的計數掛勾（開發工具，遊戲不會載入；由 tools/perf-soak.mjs 用 Page.addScriptToEvaluateOnNewDocument 注入）。
// 只計數、不改行為：計時器（setInterval／setTimeout）、requestAnimationFrame 回呼、事件監聽、畫布、圖片、音訊、WebSocket、長任務、幀間隔。
(() => {
    const W = window, S = (W.__soak = { iv: new Map(), to: 0, toSet: 0, raf: 0, rafCb: new Map(), ls: new Map(), lsAdd: 0, lsDel: 0, cv: new Set(), img: 0, au: new Set(), an: {}, ws: 0, wsOpen: 0, lt: [], gaps: [], ctx: 0 })
    const who = () => { const s = (new Error().stack || '').split('\n'); for (let i = 3; i < s.length; i++) if (!/perf-soak|<anonymous>/.test(s[i])) { const m = /at (?:(\S+) )?\(?(?:.*\/)?([^/:]+):(\d+):\d+\)?/.exec(s[i]); return m ? (m[1] || '?') + '@' + m[2] + ':' + m[3] : s[i].trim() } return '?' }
    // 計時器：還活著的 interval（含建立位置）、還沒觸發的 timeout 數
    const sI = W.setInterval, cI = W.clearInterval, sT = W.setTimeout, cT = W.clearTimeout, live = new Set()
    W.setInterval = function (f, ms, ...a) { const id = sI.call(W, f, ms, ...a); S.iv.set(id, who() + ' ' + (ms | 0) + 'ms'); return id }
    W.clearInterval = function (id) { S.iv.delete(id); return cI.call(W, id) }
    W.setTimeout = function (f, ms, ...a) { let id; const g = typeof f === 'function' ? function () { live.delete(id); return f.apply(this, arguments) } : f; id = sT.call(W, g, ms, ...a); live.add(id); S.toSet++; return id }
    W.clearTimeout = function (id) { live.delete(id); return cT.call(W, id) }
    S.toLive = () => live.size
    // requestAnimationFrame：每秒呼叫幾次、由誰排的（重複的遊戲迴圈會讓次數翻倍）
    const rAF = W.requestAnimationFrame
    W.requestAnimationFrame = function (f) { S.raf++; const k = (f && f.name) || 'anon'; S.rafCb.set(k, (S.rafCb.get(k) || 0) + 1); return rAF.call(W, f) }
    // 幀間隔（瀏覽器實際送出畫面的節奏）：用獨立的 rAF 量，不經過上面的計數
    let last = 0; const tick = (t) => { if (last) S.gaps.push(t - last); if (S.gaps.length > 20000) S.gaps.splice(0, 10000); last = t; rAF.call(W, tick) }; rAF.call(W, tick)
    // 事件監聽：依「目標種類:事件」淨增減
    const aE = EventTarget.prototype.addEventListener, rE = EventTarget.prototype.removeEventListener
    const tk = (t, ty) => (t === W ? 'window' : t === document ? 'document' : t && t.nodeName ? t.nodeName.toLowerCase() + (t.id ? '#' + t.id : '') : (t && t.constructor && t.constructor.name) || '?') + ':' + ty
    EventTarget.prototype.addEventListener = function (ty, f, o) { const k = tk(this, ty); S.ls.set(k, (S.ls.get(k) || 0) + 1); S.lsAdd++; return aE.call(this, ty, f, o) }
    EventTarget.prototype.removeEventListener = function (ty, f, o) { const k = tk(this, ty); S.ls.set(k, (S.ls.get(k) || 0) - 1); S.lsDel++; return rE.call(this, ty, f, o) }
    // 畫布、圖片、音訊元素（WeakRef：被回收就不算）
    const ce = Document.prototype.createElement
    Document.prototype.createElement = function (t, o) { const e = ce.call(this, t, o), n = String(t).toLowerCase(); if (n === 'canvas') { S.cv.add(new WeakRef(e)); S.cvMade = (S.cvMade || 0) + 1 } else if (n === 'audio' || n === 'video') S.au.add(new WeakRef(e)); else if (n === 'img') S.img++; return e }
    if (W.OffscreenCanvas) { const OC = OffscreenCanvas; W.OffscreenCanvas = function (w, h) { const c = new OC(w, h); S.cv.add(new WeakRef(c)); return c }; W.OffscreenCanvas.prototype = OC.prototype }
    const IM = W.Image; W.Image = function (w, h) { S.img++; return new IM(w, h) }; W.Image.prototype = IM.prototype
    const AU = W.Audio; W.Audio = function (src) { const a = new AU(src); S.au.add(new WeakRef(a)); return a }; W.Audio.prototype = AU.prototype
    // Web Audio：建立了多少個節點（依種類）、幾個 AudioContext
    const AC = W.AudioContext || W.webkitAudioContext
    if (AC) {
        const P = (W.BaseAudioContext || AC).prototype
        for (const m of ['createBufferSource', 'createGain', 'createOscillator', 'createBiquadFilter', 'createStereoPanner', 'createMediaElementSource', 'createDynamicsCompressor', 'createConvolver', 'createDelay', 'createAnalyser']) if (P[m]) { const o = P[m]; P[m] = function () { S.an[m] = (S.an[m] || 0) + 1; return o.apply(this, arguments) } }
        const C2 = function (o) { S.ctx++; return new AC(o) }; C2.prototype = AC.prototype; W.AudioContext = C2; if (W.webkitAudioContext) W.webkitAudioContext = C2
    }
    // WebSocket（大廳 MQTT、語音）
    const WS = W.WebSocket; W.WebSocket = function (u, p) { const s = p ? new WS(u, p) : new WS(u); S.ws++; s.addEventListener('open', () => S.wsOpen++); s.addEventListener('close', () => S.wsOpen--); return s }; W.WebSocket.prototype = WS.prototype; for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) W.WebSocket[k] = WS[k]
    // 長任務（> 50 ms 的主執行緒工作）
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) { S.lt.push(Math.round(e.duration)); if (S.lt.length > 5000) S.lt.splice(0, 2500) } }).observe({ entryTypes: ['longtask'] }) } catch (_) { }
})()
