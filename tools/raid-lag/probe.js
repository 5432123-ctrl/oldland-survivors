// 團本延遲盤查的頁面內探針（只給 tools/raid-lag/rig.mjs 用，用 Page.addScriptToEvaluateOnNewDocument 在遊戲載入前注入；遊戲程式本身不改）。
// 佔位：__INST__（實例代號）、__BPORT__（本機中繼埠）。不改變遊戲的任何邏輯：只包住 WebSocket／requestAnimationFrame／fetch，量時間。
(() => {
    const INST = '__INST__', BPORT = __BPORT__
    const P = (window.__probe = { inst: INST, on: false, fr: [], cost: [], lag: [], long: [], rx: [], tx: [], st: [], fetch: [], heap: [], cnt: {}, ms: {}, ws: { open: 0 }, buf: [] })
    const E = () => performance.timeOrigin + performance.now() // 跨實例可比較的絕對時間（毫秒）
    P.E = E
    const dec = new TextDecoder()
    // ── MQTT 封包分類（只拆主題，不解析內容）
    function topicOf(data) {
        const u = data instanceof ArrayBuffer ? new Uint8Array(data) : data
        if ((u[0] >> 4) !== 3) return null
        let i = 1, b; do { b = u[i++] } while (b & 128 && i < 5)
        const tl = (u[i] << 8) | u[i + 1]; return { t: dec.decode(u.subarray(i + 2, i + 2 + tl)), off: i + 2 + tl, u }
    }
    function kindOf(t) { const i = t.indexOf('/v1/'), s = i >= 0 ? t.slice(i + 4) : t, j = s.indexOf('/'), r = j >= 0 ? s.slice(j + 1) : s; return r.startsWith('r/') ? (r.endsWith('/s') ? 'raid_s' : r.endsWith('/p') ? 'raid_p' : 'raid_x') : r.startsWith('p/') ? 'town_p' : r.split('/')[0] }
    const WS0 = window.WebSocket
    window.WebSocket = function (url, proto) {
        const s = BPORT ? new WS0('ws://127.0.0.1:' + BPORT + '/mqtt?inst=' + INST, proto) : new WS0(url, proto) // BPORT 0＝直接連遊戲原本的中繼（真實的公共 broker）
        P.ws.open++
        let h = null
        const rxRec = (ev, a, b) => { // 記錄一則收到的封包（只在量測期間）
            if (!P.on || !(ev.data instanceof ArrayBuffer)) return
            const tp = topicOf(ev.data); if (!tp) return
            const k = kindOf(tp.t); P.cnt['rx_' + k] = (P.cnt['rx_' + k] || 0) + 1; P.ms['rx_' + k] = (P.ms['rx_' + k] || 0) + (b - a)
            if (k !== 'raid_s' && k !== 'raid_p') return
            let key = ''
            if (k === 'raid_s') { const m = /"q":(\d+)/.exec(dec.decode(tp.u.subarray(tp.off + 16, tp.off + 56))); key = m ? m[1] : '' }
            else { const m = /^\[(\d+),.*,(\d+)\]$/.exec(dec.decode(tp.u.subarray(tp.off + 16))); key = m ? m[1] + ':' + m[2] : '' }
            P.rx.push([k === 'raid_s' ? 1 : 0, key, +(E() - (b - a)).toFixed(1), +(b - a).toFixed(3), ev.data.byteLength])
        }
        Object.defineProperty(s, 'onmessage', {
            set(f) {
                if (h) s.removeEventListener('message', h)
                h = f ? function (ev) { const a = performance.now(); try { f.call(s, ev) } finally { rxRec(ev, a, performance.now()) } } : null
                if (h) s.addEventListener('message', h)
            }, get() { return h }, configurable: true
        })
        const send0 = s.send.bind(s)
        s.send = (d) => {
            if (P.on && d instanceof Uint8Array) { const tp = topicOf(d); if (tp) { const k = kindOf(tp.t); P.cnt['tx_' + k] = (P.cnt['tx_' + k] || 0) + 1; P.cnt['txB_' + k] = (P.cnt['txB_' + k] || 0) + d.length
                if (k === 'raid_s' || k === 'raid_p') { let key = ''; if (k === 'raid_s') { const m = /"q":(\d+)/.exec(dec.decode(d.subarray(tp.off + 16, tp.off + 56))); key = m ? m[1] : '' } else { const full = dec.decode(d.subarray(tp.off + 16)), m = /^\[(\d+),.*,(\d+)\]$/.exec(full); key = m ? m[1] + ':' + m[2] : '' } P.tx.push([k === 'raid_s' ? 1 : 0, key, +E().toFixed(1), d.length, s.bufferedAmount]) } } }
            return send0(d)
        }
        return s
    }
    window.WebSocket.prototype = WS0.prototype; for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = WS0[k]
    // ── 畫面：每次 requestAnimationFrame 的間隔與回呼本身的 JS 時間
    const raf0 = window.requestAnimationFrame.bind(window); let last = 0
    window.requestAnimationFrame = (cb) => raf0((ts) => { const a = performance.now(); if (P.on) { if (last) P.fr.push(+(a - last).toFixed(2)); last = a } else last = 0; try { cb(ts) } finally { if (P.on) P.cost.push(+(performance.now() - a).toFixed(2)) } })
    // ── 主執行緒延遲：每 8 ms 排一次計時，實際落後多少（掉幀、長工作都會在這裡出現）
    let lt = performance.now(); setInterval(() => { const n = performance.now(); if (P.on) P.lag.push(+(n - lt - 8).toFixed(1)); lt = n }, 8)
    try { new PerformanceObserver((l) => { if (P.on) for (const e of l.getEntries()) P.long.push([+(performance.timeOrigin + e.startTime).toFixed(0), +e.duration.toFixed(0)]) }).observe({ type: 'longtask', buffered: false }) } catch (_) { }
    // ── 後台請求（Supabase RPC）
    const f0 = window.fetch.bind(window)
    window.fetch = (u, o) => { const a = performance.now(), p = String(typeof u === 'string' ? u : u.url).replace(/^https?:\/\/[^/]+/, '').split('?')[0]; return f0(u, o).finally(() => { if (P.on) P.fetch.push([+E().toFixed(0), p, +(performance.now() - a).toFixed(0)]) }) }
    // ── 戰況取樣（10 Hz）：這個實例看到的王、隊友、自己的狀態（和別的實例用絕對時間對齊）
    setInterval(() => {
        if (!P.on) return
        const g = window.__game, R = g && g.RAID, B = R && R.B; if (!B || !B.S) return
        const S = B.S, G = g.Gx, p = G && G.p, o = { dc: Math.round(B.dc), ack: S.pl && S.pl[B.me] ? Math.round(S.pl[B.me].dc) : -1, t: +E().toFixed(1), h: B.host ? 1 : 0, q: S.q, ep: S.ep, sx: S.x, sy: S.y, hp: S.hp, me: B.me, ph: S.ph, st: +S.t.toFixed(2), bt: +B.t.toFixed(2), fx: G.fx.length, en: G.enemies.length }
        if (B.boss0) { o.bx = +B.boss0.x.toFixed(1); o.by = +B.boss0.y.toFixed(1) }
        if (p) { o.px = Math.round(p.x); o.py = Math.round(p.y) }
        o.m = {}; for (const s in B.mates) { const m = B.mates[s]; o.m[s] = [Math.round(m.x), Math.round(m.y), Math.round(m.tx), Math.round(m.ty), m.seen ? Math.round(performance.now() - m.seen) : -1] }
        P.st.push(o)
    }, 100)
    setInterval(() => { if (P.on && performance.memory) P.heap.push([+E().toFixed(0), performance.memory.usedJSHeapSize]) }, 1000)
    P.reset = () => { for (const k of ['fr', 'cost', 'lag', 'long', 'rx', 'tx', 'st', 'fetch', 'heap']) P[k].length = 0; P.cnt = {}; P.ms = {}; last = 0; P.on = true }
    P.stop = () => { P.on = false }
})()
