// OLDLAND 競技場（非同步 PVP）與稱號收藏 —— 用戶端。戰鬥規則在 src/pvpcore.js（和伺服器的驗證服務共用同一份）。
//   · 競技場管理員（村莊 NPC）的視窗：挑戰、排行榜、戰報（我的挑戰／我的防守／公開戰報）、回放（觀看、下載、匯入）、稱號收藏、每週獎勵。
//   · 戰鬥：玩家只操作移動與閃避，普攻與技能自動施放；對手是另一位玩家的角色，由 AI 操作。戰鬥中不發任何網路請求——
//     開場向伺服器取雙方配置與亂數種子，結束後把「每一格往哪走、有沒有閃避」交給伺服器重演，名次以伺服器重演的結果為準。
//   · 回放：只照紀錄重畫（位置、招式、傷害、生命），不重新計算勝負；匯入的檔案只當資料讀（格式、大小、版本都檢查），不影響任何紀錄。
//   · 稱號：收藏、佩戴、到期；佩戴的稱號附伺服器簽的展示憑證，別人核對過才顯示。
// 掛接方式和 src/xmas.js 相同：window.OL_ARENA(E) 由 src/game.js 在最後建立；沒載到這支＝村莊沒有競技場管理員，其他功能照舊。
window.OL_ARENA = (E) => {
    'use strict'
    const P = window.OL_PVP, $ = E.$, EV = P.EV, HZ = P.HZ, DT = 1 / HZ, TAU = Math.PI * 2
    const A = { st: null, at: 0, busy: false, w: null, tab: 'fight', sub: 'atk', msg: '', board: null, boff: 0, lists: {}, pick: '', scene: null, end: null, tl: null, tlAt: 0 }
    const T = { defs: {}, code: '', tok: '', on: false, at: 0, seen: new Map(), q: new Set(), busy: false, back: 0 } // 稱號
    const esc = E.esc, clsName = (c) => (E.CLASSES[c] && E.CLASSES[c].name) || '勇者', clsCol = (c) => (E.CLASSES[c] && E.CLASSES[c].c) || '#e9dfc6'
    const WHY = { banned: '帳號無法使用。', restart: '伺服器即將維護，請稍後再來。', ops: '競技場暫停中（營運維護）。', off: '競技場目前沒有開放。', staff: '測試帳號與 GM 不參加正式排名，只能觀看。', cv: '遊戲有新版本，請重新整理後再來。', bad: '資料有誤，請再試一次。', join: '正在登記排名，請再試一次。', busy: '上一場挑戰還在結算，請稍等。', key: '請再試一次。', slow: '操作太頻繁，請稍等一下。', left: '今天的挑戰次數用完了，明天再來。', self: '不能挑戰自己。', gone: '對手的名次已經變動，名單已更新。', none: '找不到這一場戰鬥。', exp: '這個稱號已經到期。', net: '連線不穩，請再試一次。' }
    const rpc = (fn, a) => E.rpc(fn, a || {}).catch(() => ({ ok: false, reason: 'net' }))
    const why = (r) => WHY[(r && r.reason) || 'net'] || WHY.net

    // ───────────────────────── 小工具：解壓縮（回放）、時間 ─────────────────────────
    // 回放是 deflate-raw + base64。自己帶一個小的解壓縮（舊版 iOS 沒有 DecompressionStream）；輸出有上限，資料不合法就丟例外。
    function inflateRaw(src, maxOut) {
        let pos = 0, bit = 0, cnt = 0, op = 0, last
        const out = new Uint8Array(maxOut)
        const bits = (n) => { let v = 0; for (let i = 0; i < n; i++) { if (!cnt) { if (pos >= src.length) throw new Error('eof'); bit = src[pos++]; cnt = 8 } v |= (bit & 1) << i; bit >>= 1; cnt-- } return v }
        const mk = (lens) => { const count = new Uint16Array(16), symbol = new Uint16Array(lens.length), offs = new Uint16Array(16); for (let i = 0; i < lens.length; i++) count[lens[i]]++; count[0] = 0; for (let i = 1; i < 15; i++) offs[i + 1] = offs[i] + count[i]; for (let s = 0; s < lens.length; s++) if (lens[s]) symbol[offs[lens[s]]++] = s; return { count, symbol } }
        const dec = (h) => { let code = 0, first = 0, index = 0; for (let len = 1; len <= 15; len++) { code |= bits(1); const c = h.count[len]; if (code - c < first) return h.symbol[index + (code - first)]; index += c; first += c; first <<= 1; code <<= 1 } throw new Error('code') }
        const LB = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LE = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
        const DB = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], DE = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
        do {
            last = bits(1); const type = bits(2)
            if (type === 0) { cnt = 0; if (pos + 4 > src.length) throw new Error('eof'); const len = src[pos] | (src[pos + 1] << 8); pos += 4; if (op + len > maxOut || pos + len > src.length) throw new Error('size'); out.set(src.subarray(pos, pos + len), op); op += len; pos += len; continue }
            let lh, dh
            if (type === 1) { const l = new Uint8Array(288); l.fill(8, 0, 144); l.fill(9, 144, 256); l.fill(7, 256, 280); l.fill(8, 280, 288); lh = mk(l); dh = mk(new Uint8Array(30).fill(5)) }
            else if (type === 2) {
                const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4, ord = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15], cl = new Uint8Array(19)
                if (nl > 286 || nd > 30) throw new Error('hdr')
                for (let i = 0; i < nc; i++) cl[ord[i]] = bits(3)
                const ch = mk(cl), l = new Uint8Array(nl + nd); let i = 0
                while (i < nl + nd) { const s = dec(ch); if (s < 16) l[i++] = s; else { let r, v = 0; if (s === 16) { if (!i) throw new Error('rep'); v = l[i - 1]; r = 3 + bits(2) } else if (s === 17) r = 3 + bits(3); else r = 11 + bits(7); if (i + r > nl + nd) throw new Error('rep'); while (r--) l[i++] = v } }
                lh = mk(l.subarray(0, nl)); dh = mk(l.subarray(nl))
            } else throw new Error('type')
            for (; ;) {
                const s = dec(lh)
                if (s < 256) { if (op >= maxOut) throw new Error('size'); out[op++] = s }
                else if (s === 256) break
                else { const k = s - 257; if (k >= 29) throw new Error('len'); const len = LB[k] + bits(LE[k]), ds = dec(dh); if (ds >= 30) throw new Error('dist'); const dist = DB[ds] + bits(DE[ds]); if (dist > op || op + len > maxOut) throw new Error('dist'); for (let i = 0; i < len; i++) { out[op] = out[op - dist]; op++ } }
            }
        } while (!last)
        return out.subarray(0, op)
    }
    // base64 的回放 → 檢查過的回放物件；任何一步不對就回傳錯誤代碼（字串）
    function unpack(b64) {
        if (typeof b64 !== 'string' || b64.length > 400000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return 'fmt'
        let o
        try { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); o = JSON.parse(new TextDecoder().decode(inflateRaw(u, 3 << 20))) } catch (_) { return 'fmt' }
        const bad = P.checkReplay(o); return bad || o
    }
    const ago = (iso) => { const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000); return s < 90 ? '剛剛' : s < 3600 ? Math.floor(s / 60) + ' 分鐘前' : s < 86400 ? Math.floor(s / 3600) + ' 小時前' : Math.floor(s / 86400) + ' 天前' }
    const left = (iso) => { const s = Math.max(0, (new Date(iso).getTime() - Date.now()) / 1000); return s >= 86400 ? Math.floor(s / 86400) + ' 天 ' + Math.floor(s % 86400 / 3600) + ' 小時' : s >= 3600 ? Math.floor(s / 3600) + ' 小時 ' + Math.floor(s % 3600 / 60) + ' 分' : Math.floor(s / 60) + ' 分' }

    // ───────────────────────── 樣式 ─────────────────────────
    function css() {
        if ($('#arCss')) return
        const st = document.createElement('style'); st.id = 'arCss'
        st.textContent = `#arena{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#05050ccc}
#arena .aw{width:min(600px,97vw);max-height:96vh;display:flex;flex-direction:column;box-sizing:border-box}
.artabs{display:flex;gap:4px;justify-content:center;flex-wrap:wrap;margin:2px 0 6px}.artabs .fbtn{font-size:12.5px;padding:4px 11px}
.arbody{overflow-y:auto;overscroll-behavior:contain;min-height:250px;max-height:min(62vh,470px);padding-right:2px}
.arme{display:flex;align-items:center;gap:10px;padding:6px 10px;border:1px solid #d9b45a66;border-radius:6px;background:#14110d99;margin-bottom:6px}
.arme .rk{font-size:26px;font-weight:bold;color:#ffe2a0;min-width:64px;text-align:center;line-height:1}.arme .rk small{display:block;font-size:10px;color:#a99f88;font-weight:normal;margin-top:3px}
.arme .inf{flex:1;font-size:12px;line-height:1.55;color:#cfc4a6}.arme .inf b{color:#fff3cf}
.arleft{text-align:center;font-size:12px;color:#cfc4a6}.arleft b{display:block;font-size:22px;color:#8fe08a;line-height:1.1}.arleft b.no{color:#ff8a7a}
.arcards{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}.port .arcards{grid-template-columns:repeat(3,1fr)}
.arcard{position:relative;display:flex;flex-direction:column;align-items:center;padding:5px 3px 6px;border:1px solid #8a6a2a;border-radius:6px;background:linear-gradient(#221a12,#14110d);cursor:pointer;font:inherit;color:inherit;min-width:0}
.arcard:hover,.arcard.on{border-color:#ffe2a0;filter:brightness(1.15)}.arcard.on{box-shadow:0 0 0 2px #d9b45a88 inset}
.arcard canvas{width:72px;height:72px;image-rendering:pixelated}.arcard .n{font-size:12px;font-weight:bold;color:#fff;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.arcard .c{font-size:10.5px}.arcard .r{position:absolute;left:4px;top:3px;font-size:11px;font-weight:bold;color:#ffe2a0;text-shadow:0 1px 2px #000}
.argo{display:flex;align-items:center;justify-content:center;gap:10px;margin-top:8px;min-height:36px}.argo .big{font-size:15px;padding:7px 26px;letter-spacing:3px}
.arnote{font-size:11.5px;color:#a99f88;text-align:center;line-height:1.6;margin:6px 0 0}.armsg{min-height:17px;font-size:12px;text-align:center;color:#ff9a8a;margin-top:4px}.armsg.ok{color:#8fe08a}
.artop{display:flex;justify-content:center;gap:14px;margin:8px 0 2px;font-size:11.5px;color:#cfc4a6}.artop b{color:#ffe2a0}
.arrow{display:grid;grid-template-columns:44px 1fr 74px 40px 76px;align-items:center;gap:4px;padding:4px 6px;font-size:12.5px;border-bottom:1px solid #d9b45a22}
.arrow.h{color:#a99f88;font-size:11px;border-bottom:1px solid #d9b45a66}.arrow.me{background:#5a280c88}.arrow .rk{font-weight:bold;color:#ffe2a0;text-align:center}.arrow .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#fff}
.arrow .wl{text-align:right;color:#cfc4a6;font-size:11.5px}.arrow .lv{text-align:center}.arpg{display:flex;justify-content:center;gap:8px;margin-top:6px}
.arsub{display:flex;gap:4px;margin-bottom:5px;align-items:center}.arsub span{flex:1}
.arlog{display:flex;align-items:center;gap:6px;padding:5px 6px;border-bottom:1px solid #d9b45a22;font-size:12.5px}.arlog .res{width:26px;height:26px;line-height:26px;text-align:center;border-radius:50%;font-weight:bold;font-size:13px;flex:none}
.arlog .res.w{background:#2f6b2a;color:#d8ffd0}.arlog .res.l{background:#6b2a2a;color:#ffd6d0}.arlog .res.p{background:#4a4436;color:#e9dfc6}.arlog .mid{flex:1;min-width:0;line-height:1.45}.arlog .mid small{color:#a99f88;font-size:11px}
.arlog .mid b{color:#fff}.arlog .up{color:#8fe08a}.arlog .dn{color:#ff9a8a}
.artt{display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid #8a6a2a;border-radius:6px;margin-bottom:5px;background:#14110d99}.artt.dead{opacity:.55}
.artt .nm{font-size:15px;font-weight:bold;min-width:96px;text-shadow:0 1px 2px #000}.artt .mid{flex:1;font-size:11.5px;color:#cfc4a6;line-height:1.5}.artt .on{color:#8fe08a}
.arrw{display:grid;grid-template-columns:86px 1fr 90px;gap:4px;padding:6px 8px;border-bottom:1px solid #d9b45a22;font-size:13px;align-items:center}.arrw b{color:#ffe2a0}.arrw .d{text-align:right;color:#9fe4ff;font-weight:bold}.arrw.me{background:#5a280c88}
#arEnd{position:fixed;inset:0;z-index:62;display:flex;align-items:center;justify-content:center;background:#05050c99;animation:winpop .25s}
#arEnd .ew{width:min(360px,92vw);text-align:center}#arEnd h2{margin:4px 0 6px;font-size:30px;letter-spacing:8px;text-shadow:0 2px 6px #000}#arEnd h2.w{color:#ffe08a}#arEnd h2.l{color:#b9b3c8}
#arEnd p{margin:3px 0;font-size:13px;color:#cfc4a6}#arEnd .rank{font-size:17px;color:#fff3cf;min-height:24px;margin:8px 0}#arEnd .rank b{color:#8fe08a;font-size:22px}#arEnd .btns{display:flex;gap:8px;justify-content:center;margin-top:10px}#arEnd .fbtn{font-size:13px;padding:6px 14px}
#arBar{position:fixed;left:50%;bottom:calc(10px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:61;display:flex;gap:6px;align-items:center;padding:6px 10px;border-radius:8px;background:#14110de6;border:1px solid #d9b45a88}
#arBar .fbtn{font-size:14px;padding:6px 12px;min-width:40px}#arBar i{display:block;width:min(34vw,220px);height:6px;border-radius:3px;background:#3a3428;overflow:hidden}#arBar i u{display:block;height:100%;background:#d9b45a;width:0}
#arBar span{font-size:11.5px;color:#cfc4a6;font-variant-numeric:tabular-nums}
#arQuit{position:fixed;right:calc(8px + env(safe-area-inset-right,0px));top:calc(52px + env(safe-area-inset-top,0px));z-index:61;opacity:.75}
#arDash{position:fixed;right:22px;bottom:30px;width:84px;height:84px;border-radius:50%;border:3px solid var(--gold);background:#14110d99;color:var(--gold);font:inherit;font-size:17px;font-weight:bold;z-index:61;display:none;touch-action:none;-webkit-user-select:none;user-select:none}
#arDash::before{content:"";position:absolute;inset:-18px;border-radius:50%}#arDash.cd{opacity:.35}
@media (pointer:coarse){#arDash{display:block}}@media (pointer:coarse) and (max-height:500px){#arDash{right:calc(32px + env(safe-area-inset-right,0px));bottom:calc(40px + env(safe-area-inset-bottom,0px));width:90px;height:90px}}
body.arena-on #town,body.arena-on #hud{visibility:hidden!important}
body.arena-on #vcd{transform:translateY(-58px)}`
        document.head.appendChild(st)
    }

    // ───────────────────────── 伺服器狀態 ─────────────────────────
    const acct = () => E.acct()
    const show = () => !!(A.st && A.st.on) // 村莊裡看不看得到競技場管理員
    async function poll(force) {
        if (!acct() || A.busy) return A.st
        if (!force && A.st && performance.now() - A.at < 60000) return A.st
        A.busy = true
        const r = await rpc('pvp_state'); A.busy = false
        if (r && r.ok) { A.st = r; A.at = performance.now() } else if (r && r.reason !== 'net') A.st = { ok: false, on: A.st ? A.st.on : false, reason: r.reason }
        return r
    }
    function town() { // 進村莊：讀一次競技場開放狀態與自己的稱號（不在戰鬥中發請求）
        if (!acct()) return
        if (!A.st || performance.now() - A.at > 60000) poll()
        if (!T.at || performance.now() - T.at > 600000) titleSync()
    }

    // ───────────────────────── 稱號：收藏、佩戴、展示 ─────────────────────────
    async function titleSync() {
        T.at = performance.now()
        const r = await rpc('title_list'); if (!r || !r.ok) return
        T.on = !!r.on; T.defs = r.defs || {}; A.tl = r; A.tlAt = performance.now()
        const c = r.on && r.wear && T.defs[r.wear] ? r.wear : ''
        if (c !== T.code || (c && !T.tok)) { T.code = c; T.tok = ''; if (c) { const k = await rpc('title_tok'); if (k && k.ok && k.c === c && /^[0-9a-f]{16}$/.test(k.tok || '')) T.tok = k.tok } E.netDirty() }
    }
    const TZ = [0, '', 0, '', 0, '', '', 0, 0, '']
    const pkt = (t) => (T.on && T.code && T.tok ? [...t, ...TZ.slice(Math.max(0, t.length - 20)), T.code, T.tok] : t) // 村莊位置封包的 a[30]、a[31]：佩戴的稱號與展示憑證
    const SEP = '\u0001'
    function seen(o, a) { // 別人的稱號：累積起來分批請伺服器核對，通過才顯示
        const code = typeof a[30] === 'string' && /^[a-z0-9_]{1,24}$/.test(a[30]) ? a[30] : '', tok = typeof a[31] === 'string' && /^[0-9a-f]{16}$/.test(a[31]) ? a[31] : ''
        if (!code || !tok || o.name === undefined || !T.defs[code]) { o.ttl = ''; return }
        const k = o.name + SEP + code + SEP + tok, v = T.seen.get(k)
        if (v === 1) { o.ttl = code; return }
        o.ttl = ''
        if (v === undefined && T.seen.size < 400) { T.seen.set(k, 0); T.q.add(k) }
    }
    async function seenTick() {
        if (T.busy || !T.q.size || !acct() || performance.now() < T.back) return
        T.busy = true
        const list = [...T.q].slice(0, 40); for (const k of list) T.q.delete(k)
        const r = await E.rpc('title_show_ok', { p_q: list.map((k) => k.split(SEP)) }).catch(() => null)
        if (Array.isArray(r)) list.forEach((k, i) => T.seen.set(k, r[i] === true ? 1 : 2)); else { T.back = performance.now() + 30000; for (const k of list) T.seen.delete(k) }
        T.busy = false
    }
    // 名字上方的稱號牌（村莊；x、y＝螢幕座標，名字基線上方）。o.k === 0＝自己
    function titleDraw(o, x, y) {
        const code = o.k === 0 ? (T.on ? T.code : '') : o.ttl, d = code && T.defs[code]; if (!d) return false
        const c = E.ctx, name = String(d.n || '').slice(0, 12), col = /^#[0-9a-fA-F]{6}$/.test(d.c || '') ? d.c : '#ffe2a0'
        c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'
        const w = c.measureText(name).width + 22, t = performance.now() / 1000
        c.fillStyle = 'rgba(16,12,8,0.82)'; E.rrect(x - w / 2, y - 13, w, 17, 8); c.fill()
        c.strokeStyle = col; c.globalAlpha = 0.75 + 0.2 * Math.sin(t * 2.4); c.lineWidth = 1.2; c.stroke(); c.globalAlpha = 1
        c.fillStyle = col; c.fillText('◆', x - w / 2 + 8, y); c.fillText('◆', x + w / 2 - 8, y)
        c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.8)'; c.lineJoin = 'round'; c.strokeText(name, x, y); c.fillText(name, x, y)
        return true
    }

    // ───────────────────────── 視窗 ─────────────────────────
    const isOpen = () => !!A.w
    function close() { if (A.w) A.w.remove(); A.w = null }
    async function open(tab) {
        if (!acct()) return E.gearToast('要登入帳號才能進入競技場。', true)
        if (A.scene) return
        close(); css(); E.hideTip(); E.joyStop()
        A.tab = tab || 'fight'; A.msg = ''; A.pick = ''
        const w = document.createElement('div'); w.id = 'arena'; A.w = w
        w.innerHTML = '<div class="win aw"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick)
        w.addEventListener('change', onFile)
        render()
        try { E.tone(523, 0.12, 'triangle', 0.05); E.tone(784, 0.18, 'triangle', 0.05, 0, 0.1) } catch (_) { }
        const r = await poll(true); if (!A.w) return
        if (r && r.ok && r.open) recover(r.open)
        render(); loadTab()
    }
    // 上一場沒打完（重新整理、當機、關掉分頁）：把它結掉——角色從中斷的地方站著不動到戰鬥結束，結果由伺服器計算
    async function recover(o) {
        say('上一場挑戰中斷了：已交給伺服器結算。')
        await rpc('pvp_submit', { p_id: o.id, p_inp: 'A', p_claim: null })
        setTimeout(() => { if (A.w) poll(true).then(render) }, 4000)
    }
    const say = (t, ok) => { A.msg = t || ''; A.msgOk = !!ok; const m = A.w && A.w.querySelector('.armsg'); if (m) { m.textContent = A.msg; m.classList.toggle('ok', !!ok) } }
    function loadTab() {
        if (A.tab === 'board' && !A.board) loadBoard(0)
        if (A.tab === 'log') loadList(A.sub)
        if (A.tab === 'title' && (!A.tl || performance.now() - A.tlAt > 15000)) titleSync().then(render)
    }
    async function loadBoard(off) { const r = await rpc('pvp_board', { p_off: off }); if (r && r.ok) { A.board = r; A.boff = off } else say(why(r)); render() }
    async function loadList(kind, more) {
        const L = A.lists[kind] || (A.lists[kind] = { rows: [], more: false, at: 0, busy: false })
        if (L.busy || (!more && L.rows.length && performance.now() - L.at < 20000)) return
        L.busy = true
        const r = await rpc('pvp_list', more && L.rows.length ? { p_kind: kind, p_before: L.rows[L.rows.length - 1].at } : { p_kind: kind })
        L.busy = false
        if (r && r.ok) { L.rows = more ? L.rows.concat(r.rows || []) : r.rows || []; L.more = !!r.more; L.at = performance.now() } else say(why(r))
        render()
    }
    const TABS = [['fight', '⚔ 挑戰'], ['board', '🏆 排行榜'], ['log', '📜 戰報'], ['title', '◆ 稱號'], ['reward', '💎 每週獎勵']]
    function render() {
        if (!A.w) return
        const win = A.w.querySelector('.aw'), st = A.st
        win.classList.toggle('port', E.W < 560)
        let h = `<div class="wtitle">競技場<button class="wx" data-x="1">✕</button></div><div class="artabs">${TABS.map(([k, n]) => `<button class="fbtn${A.tab === k ? ' on' : ''}" data-tab="${k}">${n}</button>`).join('')}</div><div class="arbody">`
        if (!st) h += '<p class="arnote">讀取中…</p>'
        else if (!st.ok || !st.on) h += `<p class="arnote">${esc(st.ok ? WHY.off : why(st))}</p>`
        else if (A.tab === 'fight') h += fightHtml(st)
        else if (A.tab === 'board') h += boardHtml()
        else if (A.tab === 'log') h += logHtml()
        else if (A.tab === 'title') h += titleHtml()
        else h += rewardHtml(st)
        h += `</div><div class="armsg${A.msgOk ? ' ok' : ''}">${esc(A.msg)}</div>`
        win.innerHTML = h
        thumbs()
        if (E.layout) E.layout(win)
    }
    const card = (x) => `<span class="r">#${x.rk | 0}</span><canvas width="72" height="72" data-th="${esc(x.c)}|${esc(x.sk || '')}|${x.dy | 0}"></canvas><span class="n">${esc(x.n)}</span><span class="c" style="color:${clsCol(x.c)}">${esc(clsName(x.c))}・Lv ${x.lv | 0}</span>`
    function fightHtml(st) {
        const me = st.me
        if (!me) return `<p class="arnote">${st.staff ? WHY.staff : '完成角色建立後就能加入排名。'}</p>`
        const end = st.wk && st.wk.end ? left(st.wk.end) : ''
        let h = `<div class="arme"><div class="rk">#${me.rk}<small>目前名次</small></div><div class="inf">最高名次 <b>#${me.best}</b>　登頂 <b>${me.champ | 0}</b> 次<br>挑戰 <b>${me.w | 0}</b> 勝 <b>${me.l | 0}</b> 敗　防守 <b>${me.dw | 0}</b> 勝 <b>${me.dl | 0}</b> 敗</div><div class="arleft"><b class="${me.left ? '' : 'no'}">${me.left} / ${me.day}</b>今日挑戰</div></div>`
        const tg = st.tg || []
        if (st.staff) h += `<p class="arnote">${WHY.staff}</p>`
        else if (!tg.length) h += `<p class="arnote">${me.rk === 1 ? '你站在奧蘭德的頂點——現在輪到別人來挑戰你。' : '目前沒有可以挑戰的對手。'}</p>`
        else {
            h += `<div class="arcards">${tg.map((x) => `<button class="arcard${A.pick === x.n ? ' on' : ''}" data-pick="${esc(x.n)}">${card(x)}</button>`).join('')}</div>`
            const p = tg.find((x) => x.n === A.pick)
            h += `<div class="argo">${p ? `<button class="fbtn on big" data-go="1"${me.left ? '' : ' disabled'}>挑戰 ${esc(p.n)}</button>` : '<span class="arnote">選一位對手：打贏就和他交換名次，輸了名次不變。</span>'}</div>`
        }
        h += `<p class="arnote">你只需要走位與閃避，攻擊和技能會自動施放。對手是其他玩家的角色，由 AI 操作。<br>對手的大招出手前，地上會先亮出範圍：走出去，或在命中的瞬間閃避——<b style="color:#7df9ff">完美閃避</b>會退還一半的閃避冷卻，並讓你 3 秒內傷害提高。<br>戰鬥最長 ${(st.cfg && st.cfg.tmax) || 60} 秒；時間到比剩餘生命的比例，平手算防守方獲勝。</p>`
        if (st.top && st.top.length) h += `<div class="artop">${st.top.map((x) => `<span>#${x.rk} <b>${esc(x.n)}</b></span>`).join('')}</div>`
        if (end) h += `<p class="arnote">本週結算倒數：${end}</p>`
        return h
    }
    function boardHtml() {
        const b = A.board; if (!b) return '<p class="arnote">讀取中…</p>'
        const myN = E.save.name
        let h = '<div class="arrow h"><span class="rk">名次</span><span>勇者</span><span>職業</span><span class="lv">等級</span><span class="wl">挑戰／防守勝</span></div>'
        for (const x of b.rows || []) h += `<div class="arrow${x.n === myN ? ' me' : ''}"><span class="rk">${x.rk}</span><span class="n">${esc(x.n)}</span><span style="color:${clsCol(x.c)}">${esc(clsName(x.c))}</span><span class="lv">${x.lv | 0}</span><span class="wl">${x.w | 0}／${x.dw | 0}</span></div>`
        if (!(b.rows || []).length) h += '<p class="arnote">還沒有人上榜。</p>'
        h += `<div class="arpg"><button class="fbtn" data-bo="${Math.max(0, A.boff - 50)}"${A.boff ? '' : ' disabled'}>◀ 上一頁</button><span class="arnote" style="margin:0">${A.boff + 1}–${A.boff + (b.rows || []).length}／共 ${b.total | 0} 位</span><button class="fbtn" data-bo="${A.boff + 50}"${A.boff + 50 < (b.total | 0) ? '' : ' disabled'}>下一頁 ▶</button></div>`
        return h
    }
    function logRow(x, kind) {
        const mineAtk = kind === 'atk', mineDef = kind === 'def', pend = x.st !== 'done'
        const won = mineDef ? !x.win : !!x.win, cls = pend ? 'p' : kind === 'pub' ? (x.win ? 'w' : 'l') : won ? 'w' : 'l', txt = pend ? (x.st === 'void' ? '廢' : '…') : kind === 'pub' ? (x.win ? '攻' : '守') : won ? '勝' : '敗'
        const a = `<b>${esc(x.an)}</b> <small style="color:${clsCol(x.ac)}">${esc(clsName(x.ac))} Lv ${x.alv | 0}</small>`, d = `<b>${esc(x.dn)}</b> <small style="color:${clsCol(x.dc)}">${esc(clsName(x.dc))} Lv ${x.dlv | 0}</small>`
        let rk = ''
        if (!pend && x.sw) rk = mineDef ? `<span class="dn">名次 #${x.drk} → #${x.drk1}</span>` : `<span class="up">名次 #${x.ark} → #${x.ark1}</span>`
        else if (!pend) rk = `<small>名次不變（#${mineDef ? x.drk : x.ark}）</small>`
        else rk = `<small>${x.st === 'void' ? '這一場沒有完成驗證，不計勝負' : '伺服器驗證中…'}</small>`
        return `<div class="arlog"><span class="res ${cls}">${txt}</span><span class="mid">${mineAtk ? '挑戰 ' + d : mineDef ? a + ' 來挑戰' : a + ' ⚔ ' + d}<br>${rk} <small>・${x.t ? Math.round(x.t) + ' 秒・' : ''}${ago(x.at)}</small></span>${x.rep && !pend ? `<button class="fbtn" data-play="${x.id}">▶ 回放</button><button class="fbtn" data-dl="${x.id}">⬇</button>` : !pend ? '<small style="color:#77705f">回放已過期</small>' : ''}</div>`
    }
    function logHtml() {
        const L = A.lists[A.sub]
        let h = `<div class="arsub">${[['atk', '我的挑戰'], ['def', '我的防守'], ['pub', '公開戰報']].map(([k, n]) => `<button class="fbtn${A.sub === k ? ' on' : ''}" data-sub="${k}">${n}</button>`).join('')}<span></span><label class="fbtn" style="position:relative;overflow:hidden">📂 匯入回放<input type="file" accept=".olr,.json,application/json" data-imp="1" style="position:absolute;inset:0;opacity:0;cursor:pointer;font-size:0"></label></div>`
        if (!L || (!L.rows.length && L.busy)) return h + '<p class="arnote">讀取中…</p>'
        if (!L.rows.length) h += `<p class="arnote">${A.sub === 'atk' ? '還沒有挑戰紀錄。' : A.sub === 'def' ? '還沒有人來挑戰你。' : '還沒有公開戰報。'}</p>`
        for (const x of L.rows) h += logRow(x, A.sub)
        if (L.more) h += '<div class="arpg"><button class="fbtn" data-more="1">載入更多</button></div>'
        h += '<p class="arnote">回放在伺服器保留 24 小時；下載後可以隨時用「匯入回放」重看。</p>'
        return h
    }
    function titleHtml() {
        const r = A.tl; if (!r) return '<p class="arnote">讀取中…</p>'
        if (!r.on) return '<p class="arnote">稱號系統目前沒有開放。</p>'
        let h = ''
        const king = E.kingTitle ? E.kingTitle() : ''
        if (king) h += `<div class="artt"><span class="nm" style="color:#ffe39a">${esc(king)}</span><span class="mid">王者稱號・勇者榜第一名期間自動顯示在名字上方<br><span class="on">生效中</span></span></div>`
        for (const o of r.own || []) {
            const d = T.defs[o.c]; if (!d) continue
            const worn = r.wear === o.c, exp = o.exp ? (o.live ? '剩餘 ' + left(o.exp) : '已到期') : '永久'
            h += `<div class="artt${o.live ? '' : ' dead'}"><span class="nm" style="color:${esc(d.c || '#ffe2a0')}">${esc(d.n)}</span><span class="mid">${esc(o.src || d.src || '')}・取得 ${o.n | 0} 次<br>${worn ? '<span class="on">佩戴中</span>・' : ''}${exp}</span>${o.live ? `<button class="fbtn${worn ? ' on' : ''}" data-wear="${worn ? '' : esc(o.c)}">${worn ? '取下' : '佩戴'}</button>` : ''}</div>`
        }
        if (!(r.own || []).length && !king) h += '<p class="arnote">還沒有稱號。<br>競技場每週排名前 100 名可以獲得限時稱號。</p>'
        h += '<p class="arnote">稱號不分職業、全帳號共用，一次顯示一個；稱號沒有能力加成。<br>限時稱號到期後會留在收藏裡，再次取得就重新計時。</p>'
        return h
    }
    function rewardHtml(st) {
        const rw = (st.wk && st.wk.rw) || [], me = st.me
        let h = '<div class="arrw" style="color:#a99f88;font-size:11px"><span>名次</span><span>稱號（' + ((st.wk && st.wk.tdays) || 7) + ' 天）</span><span class="d" style="color:#a99f88">鑽石</span></div>'
        for (const r of rw) { const d = T.defs[r[2]] || {}, mine = me && me.rk >= r[0] && me.rk <= r[1]; h += `<div class="arrw${mine ? ' me' : ''}"><b>${r[0] === r[1] ? '第 ' + r[0] + ' 名' : '第 ' + r[0] + '～' + r[1] + ' 名'}</b><span style="color:${esc(d.c || '#ffe2a0')};font-weight:bold">${esc(d.n || r[2])}</span><span class="d">💎 ${(r[3] | 0).toLocaleString()}</span></div>` }
        h += `<p class="arnote">每週日 23:59（台灣時間）依當時的名次結算，獎勵在週一 00:00 用信件發放；名次不重置。${st.wk && st.wk.end ? '<br>距離本週結算：' + left(st.wk.end) : ''}</p>`
        if (me) h += `<p class="arnote">領獎資格：本週至少完成 ${me.minw | 0} 場挑戰（目前 <b style="color:${me.wkn >= me.minw ? '#8fe08a' : '#ff9a8a'}">${me.wkn | 0}</b> 場）。</p>`
        return h
    }
    // 對手卡片上的角色外觀（職業圖還沒下載好就稍後再畫）
    function thumbs() {
        if (!A.w) return
        let wait = false
        for (const cv of A.w.querySelectorAll('canvas[data-th]')) {
            if (cv._ok) continue
            const [c, sk, dy] = cv.dataset.th.split('|'), x = cv.getContext('2d'); x.imageSmoothingEnabled = false; x.clearRect(0, 0, 72, 72)
            if (E.heroTo(x, c, sk, +dy, 36, 66, 1)) cv._ok = true; else wait = true
        }
        if (wait) setTimeout(thumbs, 400)
    }
    function onClick(e) {
        const b = e.target.closest('button,[data-x]'); if (!b || b.disabled) { if (e.target === A.w) close(); return }
        const d = b.dataset
        if (d.x) return close()
        if (d.tab) { A.tab = d.tab; A.msg = ''; render(); loadTab(); return }
        if (d.sub) { A.sub = d.sub; render(); loadList(A.sub); return }
        if (d.pick !== undefined) { A.pick = A.pick === d.pick ? '' : d.pick; render(); return }
        if (d.go) return start()
        if (d.bo !== undefined) return loadBoard(+d.bo)
        if (d.more) return loadList(A.sub, true)
        if (d.play) return fetchReplay(d.play, false)
        if (d.dl) return fetchReplay(d.dl, true)
        if (d.wear !== undefined) return wear(d.wear)
    }
    async function wear(code) {
        const r = await rpc('title_wear', { p_code: code || null })
        if (!r || !r.ok) return say(why(r))
        await titleSync(); say(code ? '已佩戴稱號。' : '已取下稱號。', true); render()
    }

    // ───────────────────────── 回放：取得、下載、匯入 ─────────────────────────
    const RP = { cache: new Map(), busy: false }
    async function fetchReplay(id, dl) {
        if (RP.busy) return
        let c = RP.cache.get(id)
        if (!c) {
            RP.busy = true; say('讀取回放…', true)
            const r = await rpc('pvp_replay', { p_id: id }); RP.busy = false
            if (!r || !r.ok) return say(r && r.reason === 'gone' ? '這一場的回放已經過期。' : why(r))
            c = { data: r.data, meta: r.meta || {} }; if (RP.cache.size > 12) RP.cache.delete(RP.cache.keys().next().value); RP.cache.set(id, c); say('')
        }
        if (dl) return download(id, c)
        const o = unpack(c.data); if (typeof o === 'string') return say(o === 'ver' ? '這份回放是不同版本的戰鬥紀錄，無法播放。' : '回放資料無法讀取。')
        playReplay(o, { id, data: c.data, meta: c.meta })
    }
    function download(id, c) {
        const m = c.meta || {}, name = `OLDLAND競技場_${String(m.an || '').replace(/[^\p{L}\p{N}]/gu, '')}_vs_${String(m.dn || '').replace(/[^\p{L}\p{N}]/gu, '')}_${String(m.at || '').slice(0, 10)}.olr`
        const blob = new Blob([JSON.stringify({ olr: 1, id, at: m.at || null, data: c.data })], { type: 'application/json' })
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000)
        say('已下載回放檔（.olr）。', true)
    }
    // 匯入本機的回放檔：只當資料讀——大小、格式、版本都檢查；不上傳、不影響排名與任何紀錄
    function onFile(e) {
        const inp = e.target; if (!inp.dataset || !inp.dataset.imp) return
        const f = inp.files && inp.files[0]; inp.value = ''; if (!f) return
        if (f.size > 600000) return say('檔案太大，不是競技場的回放檔。')
        const rd = new FileReader()
        rd.onerror = () => say('檔案讀取失敗。')
        rd.onload = () => {
            let j; try { j = JSON.parse(String(rd.result)) } catch (_) { return say('這不是競技場的回放檔。') }
            if (!j || typeof j !== 'object' || j.olr !== 1 || typeof j.data !== 'string') return say('這不是競技場的回放檔。')
            const o = unpack(j.data); if (typeof o === 'string') return say(o === 'ver' ? '這份回放是不同版本的戰鬥紀錄，無法播放。' : '回放檔已損壞或格式不正確。')
            playReplay(o, { id: '', data: j.data, meta: { an: o.a.n, dn: o.d.n, at: typeof j.at === 'string' ? j.at.slice(0, 30) : '' }, local: true })
        }
        rd.readAsText(f)
    }

    // ───────────────────────── 戰場的畫面（即時戰鬥與回放共用）─────────────────────────
    const COL = { knight: '#ffd27a', mage: '#8fd0ff', archer: '#b6f08a', swordsman: '#e8ecff', paladin: '#fff0a0', darkknight: '#d8425a', archmage: '#b890ff', warlock: '#9be06a', cleric: '#fff6c8', sharpshooter: '#9fe8ff', bloodarcher: '#ff5a6a', kensei: '#cfe8ff', asura: '#ff7a3a' }
    const SKC = { flame: '#ff8a3a', meteor: '#ff8a3a', bomb: '#ff9a4a', judge: '#fff0a0', kice: '#9fe4ff', ice: '#9fe4ff', frost: '#9fe4ff', azero: '#9fe4ff', poison: '#9be06a', wplague: '#9be06a', chain: '#fff27a', athun: '#fff27a', hole: '#a070ff', laser: '#ff6ad0', astar: '#ffd0ff', gold: '#ffd24a', whirl: '#ffd27a', doom: '#b03aff', grasp: '#8a3ac0', gale: '#c8ffe0', rain: '#b6f08a', lance: '#fff0a0', sanct: '#fff0a0', clotus: '#ffd0e8', cnova: '#fff6c8' }
    const colOf = (V, side, k) => SKC[k] || COL[V.f[side].cls] || '#fff'
    const BLK = { 1: '格擋！', 2: '看破！', 3: '魔力護盾', 5: '聖佑！', 6: '完美閃避！' }
    function mkView(head) {
        const B = head.bal, V = { B, f: [], proj: new Map(), zones: new Map(), tele: [], fx: [], nums: [], t: 0, shake: 0, cam: { x: 0, y: 0, z: 1 }, flash: 0, ult: null, last: 0, floor: null }
        for (const s of [head.a, head.d]) V.f.push({ name: s.n, cls: s.c, skin: s.sk || '', dy: s.dy || 0, lv: s.lv, rk: s.rk, maxHp: s.hp, hp: s.hp, hpLag: s.hp, en: 0, x: 0, y: 0, ux: 1, uy: 0, dir: 0, moving: false, dash: false, atk: false, dead: false, ult: false, slow: false, sh: false, at: Math.random() * 3, atkT: 0, hurtT: 0, deadT: 0, buffs: [], ghost: [] })
        V.f[0].x = -B.start || -215; V.f[1].x = B.start || 215
        return V
    }
    function floorOf(V) { // 競技場地面（進場時畫一次到離屏畫布）：沙地、石磚環、中央徽記、外圈石牆與觀眾席的暗影
        if (V.floor) return V.floor
        const B = V.B, R = B.R, RY = B.RY, pad = 150, cw = (R + pad) * 2, chh = (R * RY + pad) * 2
        const cv = document.createElement('canvas'); cv.width = cw; cv.height = chh
        const c = cv.getContext('2d'); c.translate(cw / 2, chh / 2)
        let s = 12345; const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff }
        c.fillStyle = '#120e0c'; c.fillRect(-cw / 2, -chh / 2, cw, chh)
        for (let i = 0; i < 4; i++) { c.fillStyle = ['#1c1512', '#241a15', '#2c2019', '#35261c'][i]; c.beginPath(); c.ellipse(0, 0, R + pad - i * 26, (R + pad - i * 26) * RY + 14, 0, 0, TAU); c.fill() } // 觀眾席（階梯狀暗影）
        for (let i = 0; i < 150; i++) { const a = rnd() * TAU, rr = R + 46 + rnd() * 92; c.fillStyle = ['#5a3a2a', '#3a4a6a', '#6a5a2a', '#4a2a4a', '#2a4a3a'][i % 5]; c.globalAlpha = 0.55; c.fillRect(Math.cos(a) * rr - 3, Math.sin(a) * rr * RY - 4, 6, 7) } c.globalAlpha = 1 // 觀眾
        c.fillStyle = '#6b5a48'; c.beginPath(); c.ellipse(0, 0, R + 34, (R + 34) * RY, 0, 0, TAU); c.fill() // 石牆
        c.fillStyle = '#8a7660'; c.beginPath(); c.ellipse(0, -6, R + 30, (R + 30) * RY, 0, 0, TAU); c.fill()
        c.fillStyle = '#4a3d31'; c.beginPath(); c.ellipse(0, 0, R + 14, (R + 14) * RY, 0, 0, TAU); c.fill()
        const g = c.createRadialGradient(0, 0, 40, 0, 0, R); g.addColorStop(0, '#d9bd8a'); g.addColorStop(0.7, '#c9a873'); g.addColorStop(1, '#a8875a')
        c.fillStyle = g; c.beginPath(); c.ellipse(0, 0, R, R * RY, 0, 0, TAU); c.fill()
        c.save(); c.beginPath(); c.ellipse(0, 0, R, R * RY, 0, 0, TAU); c.clip()
        for (let i = 0; i < 900; i++) { c.fillStyle = rnd() < 0.5 ? 'rgba(90,60,30,0.16)' : 'rgba(255,240,200,0.14)'; c.fillRect((rnd() * 2 - 1) * R, (rnd() * 2 - 1) * R * RY, 2 + rnd() * 3, 2) }
        c.strokeStyle = 'rgba(110,80,45,0.5)'; c.lineWidth = 5; c.beginPath(); c.ellipse(0, 0, R * 0.62, R * 0.62 * RY, 0, 0, TAU); c.stroke()
        c.lineWidth = 3; c.beginPath(); c.ellipse(0, 0, R * 0.2, R * 0.2 * RY, 0, 0, TAU); c.stroke()
        c.strokeStyle = 'rgba(110,80,45,0.35)'; c.lineWidth = 2; for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; c.beginPath(); c.moveTo(Math.cos(a) * R * 0.62, Math.sin(a) * R * 0.62 * RY); c.lineTo(Math.cos(a) * R, Math.sin(a) * R * RY); c.stroke() }
        c.fillStyle = 'rgba(140,40,30,0.5)'; c.beginPath(); for (let i = 0; i < 8; i++) { const a = i / 8 * TAU - Math.PI / 2, rr = i % 2 ? R * 0.07 : R * 0.17; c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * RY) } c.closePath(); c.fill() // 中央徽記
        c.restore()
        for (const sgn of [-1, 1]) { c.fillStyle = 'rgba(255,255,255,0.16)'; c.beginPath(); c.ellipse(sgn * (B.start || 215), 0, 26, 26 * RY, 0, 0, TAU); c.fill() } // 開場站位
        V.floor = cv; return cv
    }
    const PH = 44 // 石柱畫多高：矮一點，才不會擋住站在後面的角色
    function pillar(c, p, t) {
        const [x, y, r] = p
        c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(x + 6, y + 4, r * 1.25, r * 0.6, 0, 0, TAU); c.fill()
        const g = c.createLinearGradient(x - r, 0, x + r, 0); g.addColorStop(0, '#6f675c'); g.addColorStop(0.45, '#b9b09f'); g.addColorStop(1, '#5a5348')
        c.fillStyle = '#4d463d'; c.beginPath(); c.ellipse(x, y, r * 1.1, r * 0.55, 0, 0, TAU); c.fill()
        c.fillStyle = g; c.fillRect(x - r * 0.82, y - PH, r * 1.64, PH); c.beginPath(); c.ellipse(x, y, r * 0.82, r * 0.4, 0, 0, Math.PI); c.fill()
        c.fillStyle = '#c9c0ae'; c.beginPath(); c.ellipse(x, y - PH, r * 1.02, r * 0.5, 0, 0, TAU); c.fill()
        c.fillStyle = '#8f8676'; c.beginPath(); c.ellipse(x, y - PH - 4, r * 0.8, r * 0.38, 0, 0, TAU); c.fill()
        const fl = 0.75 + 0.25 * Math.sin(t * 9 + x); c.globalCompositeOperation = 'lighter' // 柱頂的火盆
        const fg = c.createRadialGradient(x, y - PH - 14, 2, x, y - PH - 14, 34 * fl); fg.addColorStop(0, 'rgba(255,220,120,0.9)'); fg.addColorStop(0.4, 'rgba(255,120,40,0.45)'); fg.addColorStop(1, 'rgba(255,80,20,0)')
        c.fillStyle = fg; c.beginPath(); c.arc(x, y - PH - 14, 34 * fl, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over'
    }
    const num = (V, x, y, txt, col, big) => { if (V.nums.length > 40) V.nums.shift(); V.nums.push({ x: x + (Math.random() - 0.5) * 26, y: y - 60, txt, col, t: 0, big: !!big }) }
    const fx = (V, o) => { if (V.fx.length > 90) V.fx.shift(); o.t = 0; V.fx.push(o) }
    let sndT = 0
    const snd = (f, d, type, vol, sl, dl) => { try { E.tone(f, d, type, vol, sl, dl) } catch (_) { } }
    // 事件 → 畫面效果與音效。quiet＝快轉中（不出聲、不產生特效）
    function feed(V, evs, quiet) {
        for (const e of evs) {
            const k = e[0]
            if (k === EV.CAST) {
                const f = V.f[e[1]]; f.atkT = 0.32; f.at2 = 0
                const o = { type: e[3], side: e[1], k: e[2], x: e[4], y: e[5], ux: e[6] / 1000, uy: e[7] / 1000, R: e[8], dur: Math.max(0.05, e[9] / HZ), w: e[10], col: colOf(V, e[1], e[2]), strong: e[11], t: 0 }
                if (!quiet && o.type !== 'buff' && o.type !== 'shot' && o.type !== 'zone') V.tele.push(o)
                if (!quiet && e[9] >= 12 && o.type !== 'buff') { const nm = E.skName(e[2]); if (nm && performance.now() - (f.sayT || 0) > 600) { f.sayT = performance.now(); f.say = nm; f.sayAt = V.t } }
            } else if (k === EV.HIT) {
                const f = V.f[e[1]], crit = e[3] & 1, dot = e[3] & 2
                f.hurtT = 0.18
                if (quiet) continue
                if (e[2] > 0) num(V, f.x, f.y, String(e[2]), crit ? '#ffe14a' : dot ? '#d8a0ff' : e[1] === 0 ? '#ff8a7a' : '#ffffff', crit)
                if (!dot) { fx(V, { type: 'spark', x: f.x, y: f.y - 30, col: colOf(V, 1 - e[1], e[4]), dur: 0.22, big: crit }); if (crit) V.shake = Math.max(V.shake, 5) }
                const now = performance.now(); if (now - sndT > 55 && !dot) { sndT = now; if (crit) { snd(520, 0.1, 'sawtooth', 0.05, -320); snd(140, 0.12, 'square', 0.05, -60) } else snd(200 + Math.random() * 60, 0.06, 'square', 0.035, -90) }
            } else if (k === EV.HEAL) { const f = V.f[e[1]]; if (!quiet) { num(V, f.x, f.y, '+' + e[2], '#8fe08a'); fx(V, { type: 'heal', x: f.x, y: f.y, dur: 0.5, side: e[1] }) } }
            else if (k === EV.PNEW) V.proj.set(e[1], { id: e[1], side: e[2], k: e[3], x: e[4], y: e[5], vx: e[6], vy: e[7], r: e[8], col: colOf(V, e[2], e[3]), tr: [] })
            else if (k === EV.PEND) { const p = V.proj.get(e[1]); if (p) { V.proj.delete(e[1]); if (!quiet) fx(V, { type: 'spark', x: e[2], y: e[3], col: p.col, dur: 0.16 }) } }
            else if (k === EV.ZNEW) V.zones.set(e[1], { side: e[2], k: e[3], x: e[4], y: e[5], R: e[6], t0: V.t, dur: e[7] / HZ, col: colOf(V, e[2], e[3]) })
            else if (k === EV.ZEND) V.zones.delete(e[1])
            else if (k === EV.BUFF) { const f = V.f[e[1]]; f.buffs.push({ k: e[2], end: V.t + e[3] / HZ, col: colOf(V, e[1], e[2]) }); if (!quiet) { const nm = E.skName(e[2]); if (nm) { f.say = nm; f.sayAt = V.t } snd(440, 0.14, 'triangle', 0.04, 240) } }
            else if (k === EV.DODGE) { if (!quiet) { fx(V, { type: 'dodge', x: e[2], y: e[3], ux: e[4] / 1000, uy: e[5] / 1000, blink: e[6], dur: 0.3, side: e[1] }); snd(e[6] ? 1200 : 760, 0.09, 'sine', 0.045, e[6] ? -500 : 420) } }
            else if (k === EV.ULT) { if (!quiet) { V.ult = { side: e[1], name: E.skName(e[2]) || '', t: 0 }; V.flash = 0.35; V.shake = 9; snd(110, 0.5, 'sawtooth', 0.07, 180); snd(660, 0.4, 'triangle', 0.06, 440, 0.08); snd(990, 0.5, 'sine', 0.05, 200, 0.2) } }
            else if (k === EV.KO) { const f = V.f[e[1]]; f.dead = true; f.deadT = 0; if (!quiet) { V.shake = 12; V.flash = 0.5; V.slowmo = 1.1; snd(90, 0.7, 'sawtooth', 0.09, -50); snd(60, 0.9, 'square', 0.07, -20, 0.05) } }
            else if (k === EV.MISS) { if (!quiet) num(V, V.f[e[1]].x, V.f[e[1]].y, '閃避', '#9fe4ff') }
            else if (k === EV.POS) { const f = V.f[e[1]]; f.pp = { t: V.tk || 0, x: e[2], y: e[3] } }
            else if (k === EV.BLOCK && e[2] === 6) { const f = V.f[e[1]]; f.pdEnd = V.t + 3; if (!quiet) { num(V, f.x, f.y, BLK[6], '#7df9ff', true); fx(V, { type: 'heal', x: f.x, y: f.y, dur: 0.45, side: e[1] }); V.flash = Math.max(V.flash || 0, 0.12); snd(1320, 0.1, 'triangle', 0.06, 600); snd(1760, 0.16, 'sine', 0.05, 300, 0.07) } }
            else if (k === EV.BLOCK) { if (!quiet) { num(V, V.f[e[1]].x, V.f[e[1]].y, BLK[e[2]] || '格擋', '#ffe2a0', true); snd(880, 0.08, 'square', 0.05, -200) } }
            else if (k === EV.BOOM) { if (!quiet) { fx(V, { type: 'boom', x: e[3], y: e[4], R: e[5], col: colOf(V, e[1], e[2]), dur: 0.38 }); if (e[5] >= 80) { V.shake = Math.max(V.shake, 4); const now = performance.now(); if (now - sndT > 40) { sndT = now; snd(120, 0.22, 'sawtooth', 0.05, -70) } } } }
        }
    }
    function pose(f, x, y, ux, uy, fl, hp, en) {
        f.x = x; f.y = y; if (ux || uy) { f.ux = ux; f.uy = uy; f.dir = E.dirOf(ux, uy) }
        f.moving = !!(fl & 1); f.dash = !!(fl & 2); f.atk = !!(fl & 4); f.dead = !!(fl & 8); f.ult = !!(fl & 16); f.slow = !!(fl & 32); f.sh = !!(fl & 64); f.hp = hp; f.en = en
    }
    function viewTick(V, dt) {
        V.t += dt
        for (const f of V.f) {
            f.at += dt; if (f.atkT > 0) { f.atkT -= dt; f.at2 = (f.at2 || 0) + dt } if (f.hurtT > 0) f.hurtT -= dt; if (f.dead) f.deadT += dt
            f.hpLag += (f.hp - f.hpLag) * Math.min(1, dt * 3.5); if (f.hpLag < f.hp) f.hpLag = f.hp
            if (f.dash) { f.ghost.push({ x: f.x, y: f.y, dir: f.dir, t: 0 }); if (f.ghost.length > 5) f.ghost.shift() }
            for (let i = f.ghost.length - 1; i >= 0; i--) if ((f.ghost[i].t += dt) > 0.22) f.ghost.splice(i, 1)
            for (let i = f.buffs.length - 1; i >= 0; i--) if (V.t > f.buffs[i].end) f.buffs.splice(i, 1)
        }
        for (let i = V.tele.length - 1; i >= 0; i--) { const o = V.tele[i]; o.t += dt; if (o.t >= o.dur + 0.2) V.tele.splice(i, 1) }
        for (let i = V.fx.length - 1; i >= 0; i--) { const o = V.fx[i]; o.t += dt; if (o.t >= o.dur) V.fx.splice(i, 1) }
        for (let i = V.nums.length - 1; i >= 0; i--) { const o = V.nums[i]; o.t += dt; if (o.t >= 0.9) V.nums.splice(i, 1) }
        for (const p of V.proj.values()) { p.tr.push(p.x, p.y); if (p.tr.length > 10) p.tr.splice(0, 2) }
        if (V.shake > 0) V.shake = Math.max(0, V.shake - dt * 30); if (V.flash > 0) V.flash -= dt; if (V.ult) { V.ult.t += dt; if (V.ult.t > 1.5) V.ult = null }
        // 鏡頭：兩人的中點；拉遠到兩人都在畫面裡
        const a = V.f[0], d = V.f[1], W = E.W, H = E.H, B = V.B
        const zFit = Math.min(W / (Math.abs(a.x - d.x) + 300), (H - 150) / (Math.abs(a.y - d.y) + 250)), zAll = Math.min(W / (B.R * 2 + 80), (H - 90) / (B.R * B.RY * 2 + 130))
        const zt = Math.max(zAll, Math.min(1.25, zFit)), cx0 = (a.x + d.x) / 2, cy0 = (a.y + d.y) / 2 - 28
        const mx = Math.max(0, B.R + 70 - W / 2 / zt), my = Math.max(0, B.R * B.RY + 90 - (H - 60) / 2 / zt)
        const k = Math.min(1, dt * 4); V.cam.z += (zt - V.cam.z) * k; V.cam.x += (Math.max(-mx, Math.min(mx, cx0)) - V.cam.x) * k; V.cam.y += (Math.max(-my, Math.min(my, cy0)) - V.cam.y) * k
    }
    function drawFighter(V, f, i) {
        const c = E.ctx, spr = E.sprOf(f.cls, f.skin)
        let act, fr
        if (f.dead) { act = 'death'; const n = E.nfOf(spr, 'death') || 1; fr = Math.min(n - 1, Math.floor(f.deadT / 0.9 * n)) }
        else if (f.atkT > 0) { act = f.moving && E.nfOf(spr, 'runatk') ? 'runatk' : 'attack'; const n = E.nfOf(spr, act) || 1; fr = Math.min(n - 1, Math.floor((f.at2 || 0) / 0.32 * n)) }
        else { act = f.moving ? 'walk' : 'idle'; const n = E.nfOf(spr, act) || 1; fr = Math.floor(f.at * (f.moving ? 10 * n / 6 : n * 1.25)) % n }
        c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(f.x, f.y + 2, 20, 8, 0, 0, TAU); c.fill()
        c.strokeStyle = i === 0 ? 'rgba(110,200,255,0.75)' : 'rgba(255,110,90,0.75)'; c.lineWidth = 2; c.beginPath(); c.ellipse(f.x, f.y + 2, 24, 10, 0, 0, TAU); c.stroke() // 腳下：藍＝挑戰者、紅＝防守者
        if (f.ult) { const t = V.t; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(f.x, f.y - 10, 4, f.x, f.y - 10, 62 + Math.sin(t * 10) * 5); g.addColorStop(0, COL[f.cls] + 'aa'); g.addColorStop(1, COL[f.cls] + '00'); c.fillStyle = g; c.beginPath(); c.ellipse(f.x, f.y - 6, 64, 40, 0, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over' }
        for (const b of f.buffs) { const k = (V.t * 1.4) % 1; c.strokeStyle = b.col; c.globalAlpha = 0.6 * (1 - k); c.lineWidth = 2.5; c.beginPath(); c.ellipse(f.x, f.y, 22 + k * 22, 9 + k * 9, 0, 0, TAU); c.stroke(); c.globalAlpha = 1 }
        E.dyeSet(f.skin ? 0 : f.dy)
        for (const g of f.ghost) { c.globalAlpha = 0.32 * (1 - g.t / 0.22); E.drawSpr(spr, 'walk', g.dir, 0, g.x, g.y) }
        c.globalAlpha = f.dash ? 0.6 : 1
        E.drawSpr(spr, act, f.dir, fr, f.x, f.y)
        if (f.hurtT > 0 && !f.dead) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(0.75, f.hurtT * 5); E.drawSpr(spr, act, f.dir, fr, f.x, f.y); c.globalCompositeOperation = 'source-over' }
        c.globalAlpha = 1; E.dyeSet(0)
        if (f.slow && !f.dead) { c.fillStyle = 'rgba(140,220,255,0.3)'; c.beginPath(); c.ellipse(f.x, f.y, 26, 11, 0, 0, TAU); c.fill() }
        if (f.pdEnd > V.t && !f.dead) { const k = Math.min(1, (f.pdEnd - V.t) / 0.6); c.globalCompositeOperation = 'lighter'; c.strokeStyle = `rgba(125,249,255,${0.75 * k})`; c.lineWidth = 3; c.beginPath(); c.ellipse(f.x, f.y, 30 + Math.sin(V.t * 14) * 3, 13, 0, 0, TAU); c.stroke(); c.globalCompositeOperation = 'source-over' }
        if (f.sh && !f.dead) { c.strokeStyle = 'rgba(255,240,170,0.8)'; c.lineWidth = 2; c.beginPath(); c.ellipse(f.x, f.y - 30, 30, 40, 0, 0, TAU); c.stroke(); c.fillStyle = 'rgba(255,240,170,0.12)'; c.fill() }
        if (!f.dead) { // 頭上：名字、生命、招式名稱
            const w = 54, y = f.y - 84
            c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
            c.strokeText(f.name, f.x, y - 4); c.fillStyle = i === 0 ? '#bfe4ff' : '#ffc9bf'; c.fillText(f.name, f.x, y - 4)
            c.fillStyle = '#000a'; c.fillRect(f.x - w / 2, y, w, 6); c.fillStyle = '#fff'; c.fillRect(f.x - w / 2 + 1, y + 1, (w - 2) * Math.max(0, f.hpLag / f.maxHp), 4); c.fillStyle = i === 0 ? '#5ad06a' : '#ff5a4a'; c.fillRect(f.x - w / 2 + 1, y + 1, (w - 2) * Math.max(0, f.hp / f.maxHp), 4)
            if (f.say && V.t - f.sayAt < 1.1) { const k = (V.t - f.sayAt) / 1.1; c.globalAlpha = 1 - k * k; c.font = `bold 14px ${E.FONT}`; c.strokeText(f.say, f.x, y - 22 - k * 10); c.fillStyle = COL[f.cls] || '#fff'; c.fillText(f.say, f.x, y - 22 - k * 10); c.globalAlpha = 1 }
        }
    }
    function drawTele(V, o) { // 起手預警（看得到範圍，才有走位與閃避的空間）與出手瞬間的效果
        const c = E.ctx, f = V.f[o.side], k = Math.min(1, o.t / o.dur), hit = o.t >= o.dur, a2 = hit ? Math.max(0, 1 - (o.t - o.dur) / 0.2) : 0
        const ox = o.type === 'blast' ? o.x : f.x, oy = o.type === 'blast' ? o.y : f.y, RY = 0.62
        c.save(); c.translate(ox, oy); c.scale(1, o.type === 'beam' ? 1 : RY)
        if (o.type === 'arc') {
            const ang = Math.atan2(o.uy / RY, o.ux), ha = Math.min(Math.PI, o.w / 100)
            if (!hit && o.dur > 0.16) { c.fillStyle = o.col; c.globalAlpha = 0.1 + 0.16 * k; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, o.R, ang - ha, ang + ha); c.closePath(); c.fill() }
            if (hit) { c.globalCompositeOperation = 'lighter'; c.strokeStyle = o.col; c.globalAlpha = a2; c.lineWidth = (o.strong ? 20 : 13) * a2 + 2; c.beginPath(); c.arc(0, 0, o.R * (0.72 + 0.2 * (1 - a2)), ang - ha * (1.1 - a2), ang + ha); c.stroke(); c.strokeStyle = '#fff'; c.lineWidth = 3; c.globalAlpha = a2 * 0.9; c.beginPath(); c.arc(0, 0, o.R * 0.86, ang - ha * 0.8, ang + ha * 0.8); c.stroke() }
        } else if (o.type === 'ring' || o.type === 'blast') {
            if (!hit) { c.fillStyle = o.col; c.globalAlpha = 0.1 + 0.1 * k; c.beginPath(); c.arc(0, 0, o.R, 0, TAU); c.fill(); c.globalAlpha = 0.75; c.strokeStyle = o.col; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, o.R, 0, TAU); c.stroke(); c.globalAlpha = 0.4; c.beginPath(); c.arc(0, 0, o.R * k, 0, TAU); c.fill() }
            else if (o.type === 'ring') { c.globalCompositeOperation = 'lighter'; c.strokeStyle = o.col; c.globalAlpha = a2; c.lineWidth = 12 * a2 + 2; c.beginPath(); c.arc(0, 0, o.R * (1 - 0.3 * a2), 0, TAU); c.stroke() }
        } else if (o.type === 'beam') {
            const ang = Math.atan2(o.uy, o.ux); c.rotate(ang)
            if (!hit) { c.fillStyle = o.col; c.globalAlpha = 0.08 + 0.18 * k; c.fillRect(0, -o.w, o.R, o.w * 2); c.globalAlpha = 0.7; c.fillRect(0, -1, o.R * k, 2) }
            else { c.globalCompositeOperation = 'lighter'; c.fillStyle = o.col; c.globalAlpha = a2; c.fillRect(0, -o.w * a2, o.R, o.w * 2 * a2); c.fillStyle = '#fff'; c.fillRect(0, -o.w * 0.3 * a2, o.R, o.w * 0.6 * a2) }
        } else if (o.type === 'zap') {
            c.restore(); c.save(); const e = V.f[1 - o.side]
            if (!hit) { c.strokeStyle = o.col; c.globalAlpha = 0.25 + 0.5 * k; c.lineWidth = 1.5; c.setLineDash([6, 6]); c.beginPath(); c.moveTo(f.x, f.y - 30); c.lineTo(e.x, e.y - 30); c.stroke(); c.setLineDash([]) }
            else { c.globalCompositeOperation = 'lighter'; c.strokeStyle = o.col; c.globalAlpha = a2; c.lineWidth = 5; c.beginPath(); c.moveTo(f.x, f.y - 30); const n = 6; for (let i = 1; i < n; i++) c.lineTo(f.x + (e.x - f.x) * i / n + Math.sin(i * 91 + o.t * 60) * 14, f.y - 30 + (e.y - f.y) * i / n + Math.cos(i * 57 + o.t * 70) * 14); c.lineTo(e.x, e.y - 30); c.stroke() }
        }
        c.restore()
    }
    function drawScene(V, hud) {
        const c = E.ctx, W = E.W, H = E.H, DPR = E.DPR, t = V.t, B = V.B
        c.setTransform(DPR, 0, 0, DPR, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'
        c.fillStyle = '#0c0908'; c.fillRect(0, 0, W, H)
        const z = V.cam.z, shx = V.shake ? (Math.random() - 0.5) * V.shake : 0, shy = V.shake ? (Math.random() - 0.5) * V.shake : 0
        c.setTransform(DPR * z, 0, 0, DPR * z, DPR * (W / 2 - V.cam.x * z + shx), DPR * (H / 2 + 20 - V.cam.y * z + shy))
        const fl = floorOf(V); c.drawImage(fl, -fl.width / 2, -fl.height / 2)
        for (const zn of V.zones.values()) { // 地面範圍
            const k = (t - zn.t0) / zn.dur, pu = 0.5 + 0.5 * Math.sin(t * 6)
            c.save(); c.translate(zn.x, zn.y); c.scale(1, 0.62); c.fillStyle = zn.col; c.globalAlpha = 0.16 + 0.08 * pu; c.beginPath(); c.arc(0, 0, zn.R, 0, TAU); c.fill()
            c.globalAlpha = 0.8; c.strokeStyle = zn.col; c.lineWidth = 2.5; c.beginPath(); c.arc(0, 0, zn.R, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0, 1 - k)); c.stroke()
            c.globalAlpha = 0.35; c.lineWidth = 1.5; c.beginPath(); c.arc(0, 0, zn.R * ((t * 0.7) % 1), 0, TAU); c.stroke(); c.restore()
        }
        for (const o of V.tele) drawTele(V, o)
        for (const o of V.fx) if (o.type === 'boom') { const k = o.t / o.dur; c.save(); c.translate(o.x, o.y); c.scale(1, 0.62); c.globalCompositeOperation = 'lighter'; c.fillStyle = o.col; c.globalAlpha = 0.55 * (1 - k); c.beginPath(); c.arc(0, 0, o.R * (0.5 + 0.5 * k), 0, TAU); c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 4 * (1 - k) + 1; c.globalAlpha = 1 - k; c.beginPath(); c.arc(0, 0, o.R * (0.3 + 0.7 * k), 0, TAU); c.stroke(); c.restore() }
        // 依 y 排序：石柱與角色
        const dl = B.pillars.map((p) => ({ y: p[1], p })); V.f.forEach((f, i) => dl.push({ y: f.y, f, i })); dl.sort((a, b) => a.y - b.y)
        for (const o of dl) { if (o.p) pillar(c, o.p, t); else drawFighter(V, o.f, o.i) }
        c.globalCompositeOperation = 'lighter'
        for (const p of V.proj.values()) { // 投射物：光球＋拖尾
            c.strokeStyle = p.col; c.lineCap = 'round'
            for (let i = 0; i + 3 < p.tr.length; i += 2) { c.globalAlpha = 0.5 * (i / p.tr.length); c.lineWidth = p.r * 0.9 * (i / p.tr.length) + 1; c.beginPath(); c.moveTo(p.tr[i], p.tr[i + 1] - 28); c.lineTo(p.tr[i + 2], p.tr[i + 3] - 28); c.stroke() }
            c.globalAlpha = 1; const g = c.createRadialGradient(p.x, p.y - 28, 1, p.x, p.y - 28, p.r * 1.8); g.addColorStop(0, '#fff'); g.addColorStop(0.35, p.col); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y - 28, p.r * 1.8, 0, TAU); c.fill()
        }
        for (const o of V.fx) {
            const k = o.t / o.dur
            if (o.type === 'spark') { c.strokeStyle = o.col; c.globalAlpha = 1 - k; c.lineWidth = o.big ? 3.5 : 2; const n = o.big ? 8 : 5, r0 = 6 + k * (o.big ? 34 : 20); for (let i = 0; i < n; i++) { const a = i / n * TAU + o.x; c.beginPath(); c.moveTo(o.x + Math.cos(a) * r0 * 0.5, o.y + Math.sin(a) * r0 * 0.5); c.lineTo(o.x + Math.cos(a) * r0, o.y + Math.sin(a) * r0); c.stroke() } }
            else if (o.type === 'heal') { const f = V.f[o.side]; c.fillStyle = '#8fe08a'; c.globalAlpha = 0.8 * (1 - k); for (let i = 0; i < 5; i++) c.fillRect(f.x - 20 + i * 10, f.y - 20 - k * 50 - (i % 2) * 12, 3, 9) }
            else if (o.type === 'dodge') { c.strokeStyle = '#fff'; c.globalAlpha = 0.6 * (1 - k); c.lineWidth = 2; for (let i = -1; i <= 1; i++) { c.beginPath(); c.moveTo(o.x - o.uy * i * 10, o.y - 26 + o.ux * i * 10); c.lineTo(o.x - o.uy * i * 10 + o.ux * (60 + 60 * k), o.y - 26 + o.ux * i * 10 + o.uy * (60 + 60 * k)); c.stroke() } }
        }
        c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
        for (const o of V.nums) { const k = o.t / 0.9, s = o.big ? 22 : 15; c.font = `bold ${s * (k < 0.12 ? 1 + (0.12 - k) * 5 : 1)}px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = 3.5; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1; c.strokeText(o.txt, o.x, o.y - k * 42); c.fillStyle = o.col; c.fillText(o.txt, o.x, o.y - k * 42) }
        c.globalAlpha = 1
        c.setTransform(DPR, 0, 0, DPR, 0, 0)
        if (V.flash > 0) { c.fillStyle = `rgba(255,255,255,${Math.min(0.5, V.flash)})`; c.fillRect(0, 0, W, H) }
        if (V.ult) { const k = V.ult.t / 1.5, a = k < 0.15 ? k / 0.15 : k > 0.75 ? (1 - k) / 0.25 : 1, f = V.f[V.ult.side], y = H * 0.3; c.globalAlpha = a * 0.75; c.fillStyle = '#000'; c.fillRect(0, y - 26, W, 52); c.globalAlpha = a; c.font = `bold 30px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 5; c.strokeStyle = '#000'; c.strokeText(V.ult.name, W / 2 + (1 - Math.min(1, k * 6)) * (V.ult.side ? 120 : -120), y + 11); c.fillStyle = COL[f.cls] || '#ffe2a0'; c.fillText(V.ult.name, W / 2 + (1 - Math.min(1, k * 6)) * (V.ult.side ? 120 : -120), y + 11); c.globalAlpha = 1 }
        if (hud) hud(c, W, H)
    }
    // 上方的雙方資訊：名字、職業、生命、能量；中間是剩餘時間
    function drawHud(V, c, W, H, secLeft, tag) {
        const top = 8 + (E.safeTop ? E.safeTop() : 0), bw = Math.min(300, W / 2 - 46), small = W < 520
        V.f.forEach((f, i) => {
            const x0 = i ? W - 10 - bw : 10, dirR = !!i
            c.fillStyle = 'rgba(12,9,6,0.78)'; E.rrect(x0 - 4, top - 4, bw + 8, 46, 6); c.fill(); c.strokeStyle = i ? '#b4483c' : '#3c7ab4'; c.lineWidth = 1.5; c.stroke()
            c.font = `bold ${small ? 12 : 14}px ${E.FONT}`; c.textAlign = dirR ? 'right' : 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = '#fff'
            const tag = small ? clsName(f.cls) : clsName(f.cls) + ' Lv ' + (f.lv | 0) + (f.rk ? '・#' + f.rk : ''); c.font = (small ? 10 : 11) + 'px ' + E.FONT; const tw = c.measureText(tag).width; c.font = 'bold ' + (small ? 12 : 14) + 'px ' + E.FONT
            let nm = f.name; while (nm.length > 2 && c.measureText(nm).width > bw - tw - 8) nm = nm.slice(0, -2) + '…'
            c.fillText(nm, dirR ? x0 + bw : x0, top + 12)
            c.font = `${small ? 10 : 11}px ${E.FONT}`; c.fillStyle = COL[f.cls] || '#e9dfc6'; c.textAlign = dirR ? 'left' : 'right'
            c.fillText(tag, dirR ? x0 : x0 + bw, top + 12)
            const hp = Math.max(0, f.hp / f.maxHp), lag = Math.max(0, f.hpLag / f.maxHp), y = top + 18
            c.fillStyle = '#000c'; c.fillRect(x0, y, bw, 13)
            c.fillStyle = '#fff'; c.fillRect(dirR ? x0 + bw * (1 - lag) : x0, y + 1, bw * lag, 11)
            const g = c.createLinearGradient(0, y, 0, y + 13); g.addColorStop(0, hp > 0.3 ? '#7fe07a' : '#ff8a6a'); g.addColorStop(1, hp > 0.3 ? '#2f8f3a' : '#b0301c'); c.fillStyle = g
            c.fillRect(dirR ? x0 + bw * (1 - hp) : x0, y + 1, bw * hp, 11)
            c.font = `bold 10px ${E.FONT}`; c.textAlign = 'center'; c.fillStyle = '#fff'; c.strokeStyle = '#000'; c.lineWidth = 2.5; const tx = Math.ceil(hp * 100) + '%'; c.strokeText(tx, x0 + bw / 2, y + 10.5); c.fillText(tx, x0 + bw / 2, y + 10.5)
            const en = Math.max(0, Math.min(1, f.en / 100)); c.fillStyle = '#000c'; c.fillRect(x0, y + 15, bw, 5); c.fillStyle = f.ult ? '#fff' : en >= 1 ? '#ffe14a' : '#d9a23a'; c.fillRect(dirR ? x0 + bw * (1 - (f.ult ? 1 : en)) : x0, y + 16, bw * (f.ult ? 1 : en), 3)
        })
        c.fillStyle = 'rgba(12,9,6,0.85)'; E.rrect(W / 2 - 30, top - 4, 60, 46, 6); c.fill(); c.strokeStyle = '#d9b45a'; c.lineWidth = 1.5; c.stroke()
        c.font = `bold 24px ${E.FONT}`; c.textAlign = 'center'; c.fillStyle = secLeft <= 10 ? '#ff8a6a' : '#ffe2a0'; c.fillText(String(Math.max(0, Math.ceil(secLeft))), W / 2, top + 24)
        c.font = `10px ${E.FONT}`; c.fillStyle = '#a99f88'; c.fillText(tag, W / 2, top + 37)
    }
    function drawVs(V, c, W, H, k) { // 開場：雙方登場
        const a = k < 0.12 ? k / 0.12 : k > 0.88 ? (1 - k) / 0.12 : 1
        c.fillStyle = `rgba(6,5,10,${0.78 * a})`; c.fillRect(0, 0, W, H)
        const sl = Math.min(1, k * 5), cy = H / 2, sc = Math.min(2.2, W / 300)
        V.f.forEach((f, i) => {
            const x = W / 2 + (i ? 1 : -1) * (Math.min(W * 0.28, 220) + (1 - sl) * W * 0.5)
            c.globalAlpha = a
            c.save(); c.translate(x, cy + 40); c.scale(sc, sc); const spr = E.sprOf(f.cls, f.skin), n = E.nfOf(spr, 'idle') || 1; E.dyeSet(f.skin ? 0 : f.dy); E.drawSpr(spr, 'idle', i ? 2 : 6, Math.floor(f.at * n * 1.25) % n, 0, 0); E.dyeSet(0); c.restore()
            c.font = `bold ${W < 520 ? 17 : 22}px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = '#000'; c.strokeText(f.name, x, cy + 74); c.fillStyle = i ? '#ffc9bf' : '#bfe4ff'; c.fillText(f.name, x, cy + 74)
            c.font = `13px ${E.FONT}`; c.fillStyle = COL[f.cls] || '#fff'; c.fillText(`${clsName(f.cls)}・Lv ${f.lv | 0}`, x, cy + 94)
            if (f.rk) { c.fillStyle = '#ffe2a0'; c.font = `bold 14px ${E.FONT}`; c.fillText(`第 ${f.rk} 名`, x, cy + 114) }
            c.font = `11px ${E.FONT}`; c.fillStyle = '#a99f88'; c.fillText(i ? '防守方' : '挑戰者', x, cy - 96 * sc / 2.2 - 30)
        })
        const vk = Math.max(0, Math.min(1, (k - 0.2) * 6)); c.globalAlpha = a * vk; c.font = `bold ${46 + (1 - vk) * 60}px ${E.FONT}`; c.fillStyle = '#ffe14a'; c.strokeStyle = '#5a1408'; c.lineWidth = 7; c.strokeText('VS', W / 2, cy + 16); c.fillText('VS', W / 2, cy + 16)
        c.globalAlpha = 1
    }

    // ───────────────────────── 即時戰鬥 ─────────────────────────
    const live = () => !!A.scene
    const keyOf = () => { const b = new Uint8Array(15); crypto.getRandomValues(b); return 'k' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') }
    async function start() {
        const st = A.st, name = A.pick; if (!st || !name || A.starting) return
        A.starting = true; say('準備進入競技場…', true)
        const r = await rpc('pvp_start', { p_name: name, p_key: keyOf() }); A.starting = false
        if (!r || !r.ok) { say(why(r)); if (r && (r.reason === 'gone' || r.reason === 'left' || r.reason === 'busy')) { await poll(true); A.pick = ''; render(); say(why(r)) } return }
        if (!r.init || +r.init.v !== 1) { say(WHY.cv); return }
        close(); begin(r)
    }
    function sceneOn(S) {
        css(); A.scene = S; document.body.classList.add('arena-on'); E.joyStop(); E.hideTip()
        try { E.playBgm(E.bgmKey ? E.bgmKey() : 'boss') } catch (_) { }
    }
    function sceneOff() {
        A.scene = null; document.body.classList.remove('arena-on')
        for (const id of ['#arEnd', '#arBar', '#arQuit', '#arDash']) { const e = $(id); if (e) e.remove() }
        E.joyStop(); try { E.playBgm(E.townBgm()) } catch (_) { }
    }
    function begin(r) {
        const sim = new P.Sim(r.init, +r.seed, {}), rec = new P.Rec(sim, r.init)
        const S = { mode: 'live', id: r.id, sim, rec, V: mkView(rec.head), inp: [], phase: 'intro', pt: 0, acc: 0, last: performance.now(), dodge: false, res: null, tmax: sim.B.tmax, quit: false }
        sceneOn(S)
        const q = document.createElement('button'); q.id = 'arQuit'; q.className = 'fbtn'; q.textContent = '離開戰鬥'; q.onclick = () => { if (S.phase !== 'fight') return; if (!S.qAsk) { S.qAsk = 1; q.textContent = '再按一次：放棄操作'; setTimeout(() => { S.qAsk = 0; if (q.isConnected) q.textContent = '離開戰鬥' }, 2500); return } S.quit = true }
        document.body.appendChild(q)
        const d = document.createElement('button'); d.id = 'arDash'; d.textContent = (E.CLASSES[rec.head.a.c] || {}).dash || '閃避'
        const press = (e) => { if (e.cancelable) e.preventDefault(); dodge() }
        d.addEventListener('touchstart', press, { passive: false }); d.addEventListener('pointerdown', press); document.body.appendChild(d)
        snd(196, 0.3, 'sawtooth', 0.06, 0); snd(294, 0.3, 'sawtooth', 0.06, 0, 0.18); snd(392, 0.5, 'sawtooth', 0.07, 0, 0.36)
    }
    function dodge() { const S = A.scene; if (S && S.mode === 'live' && S.phase === 'fight') S.dodge = true }
    function inputCode(S) {
        const m = E.readMove(); let c = 0
        if (m && m[2] > 0.3) { c = ((Math.round(Math.atan2(m[1], m[0]) / (TAU / 16)) + 16) % 16) + 1 }
        if (S.dodge) { S.dodge = false; c |= 32 }
        return c
    }
    function liveStep(S, code, quiet) {
        S.sim.step(code); S.inp.push(code); S.rec.tick()
        const V = S.V, sim = S.sim
        feed(V, sim.ev, quiet)
        sim.f.forEach((f, i) => pose(V.f[i], f.x, f.y, f.ux, f.uy, (f.moving ? 1 : 0) | (f.dashT > 0 ? 2 : 0) | (f.atkT > 0 ? 4 : 0) | (f.dead ? 8 : 0) | (f.ultT > 0 ? 16 : 0) | (f.slowT > 0 ? 32 : 0) | (f.sh > 0 ? 64 : 0), Math.max(0, f.hp), f.en))
        for (const p of sim.proj) { const v = V.proj.get(p.id); if (v) { v.x = p.x; v.y = p.y } }
        if (sim.done) { S.res = sim.res; S.phase = 'ko'; S.pt = 0 }
    }
    function tick() {
        const S = A.scene; if (!S) return
        const now = performance.now(); let dt = Math.min(0.25, (now - S.last) / 1000); const gap = (now - S.last) / 1000; S.last = now
        if (S.mode === 'replay') return replayTick(S, dt)
        const V = S.V
        if (S.phase === 'intro') { S.pt += dt; viewTick(V, dt); if (S.pt >= 2.6) { S.phase = 'fight'; S.acc = 0; snd(880, 0.25, 'square', 0.06, 0) } return }
        if (S.phase === 'fight') {
            // 離開分頁、畫面凍結太久，或玩家選擇離開：剩下的時間角色站著不動，直接算到結束（伺服器會用同樣的操作重演）
            if (gap > 2.5 || S.quit) { if (S.real === undefined) S.real = S.inp.length; let n = 0; while (!S.sim.done && n++ < 4000) liveStep(S, 0, true); S.lost = gap > 2.5 && !S.quit }
            else { S.acc += dt; let n = 0; while (S.acc >= DT && n++ < 5 && !S.sim.done) { S.acc -= DT; liveStep(S, inputCode(S), false) } if (n >= 5) S.acc = 0 }
            const b = $('#arDash'); if (b) b.classList.toggle('cd', S.sim.f[0].dashCd > 0)
            viewTick(V, dt); return
        }
        if (S.phase === 'ko') { S.pt += dt; viewTick(V, dt * (S.pt < 1 ? 0.35 : 1)); if (S.pt >= 1.9) { S.phase = 'end'; finish(S) } return }
        viewTick(V, dt)
    }
    function draw() {
        const S = A.scene; if (!S) return
        const V = S.V
        if (S.mode === 'replay') { drawScene(V, (c, W, H) => { drawHud(V, c, W, H, V.B.tmax - S.t / HZ, S.local ? '匯入回放' : '回放') }); return }
        drawScene(V, (c, W, H) => {
            drawHud(V, c, W, H, S.tmax - S.sim.t, '剩餘時間')
            if (S.phase === 'intro') drawVs(V, c, W, H, S.pt / 2.6)
            else if (S.phase === 'fight') {
                if (S.sim.t < 1.2) { const k = S.sim.t / 1.2; c.globalAlpha = 1 - k; c.font = `bold ${40 + k * 30}px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 6; c.strokeStyle = '#000'; c.strokeText('開戰！', W / 2, H * 0.4); c.fillStyle = '#ffe14a'; c.fillText('開戰！', W / 2, H * 0.4); c.globalAlpha = 1 }
                if (!E.hasTouch) { const f = S.sim.f[0], k = f.dashCd > 0 ? 1 - f.dashCd / f.dashCdMax : 1, x = W / 2, y = H - 34; c.fillStyle = 'rgba(12,9,6,0.7)'; E.rrect(x - 74, y - 13, 148, 26, 13); c.fill(); c.fillStyle = k >= 1 ? '#d9b45a' : '#5a4a2a'; E.rrect(x - 72, y - 11, 144 * k, 22, 11); c.fill(); c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.fillStyle = k >= 1 ? '#14110d' : '#cfc4a6'; c.fillText('空白鍵　' + ((E.CLASSES[f.cls] || {}).dash || '閃避'), x, y + 4) }
                E.drawJoy()
            } else if (S.phase === 'ko') { const w = S.res && S.res.w, k = Math.min(1, S.pt / 0.5); c.globalAlpha = k; c.font = `bold ${56 - k * 12}px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 7; c.strokeStyle = '#000'; const tx = S.res && S.res.why === 'time' ? '時間到！' : 'K.O.'; c.strokeText(tx, W / 2, H * 0.42); c.fillStyle = w ? '#ffe14a' : '#ff8a6a'; c.fillText(tx, W / 2, H * 0.42); c.globalAlpha = 1 }
        })
    }
    // 戰鬥結束：先顯示本機的結果，同時把操作交給伺服器重演；名次以伺服器的結果為準
    async function finish(S) {
        const res = S.res, w = !!res.w
        const el = document.createElement('div'); el.id = 'arEnd'
        const paint = (o) => {
            const win = o.win === undefined ? w : o.win
            el.innerHTML = `<div class="win ew"><h2 class="${win ? 'w' : 'l'}">${win ? '挑戰成功' : '挑戰失敗'}</h2><p>${res.why === 'time' ? '時間到・比較剩餘生命' : win ? '擊倒對手' : '被對手擊倒'}　${Math.round(res.t / HZ)} 秒</p><p>剩餘生命　我方 ${Math.round(res.ha / 10)}%　對手 ${Math.round(res.hd / 10)}%</p>${S.lost ? '<p style="color:#ff9a8a">畫面中斷太久：中斷後角色沒有再移動。</p>' : ''}<div class="rank">${o.rank || '<small style="color:#a99f88">伺服器驗證中…</small>'}</div><div class="btns">${o.rep ? '<button class="fbtn" data-rep="1">▶ 觀看回放</button>' : ''}<button class="fbtn on" data-back="1">返回競技場</button></div></div>`
        }
        paint({}); document.body.appendChild(el)
        if (w) { [523, 659, 784, 1047].forEach((f, i) => snd(f, 0.28, 'triangle', 0.07, 0, i * 0.13)); snd(1319, 0.6, 'triangle', 0.07, 0, 0.55) } else { [392, 330, 262].forEach((f, i) => snd(f, 0.4, 'sine', 0.06, -30, i * 0.22)) }
        el.addEventListener('click', (e) => {
            const b = e.target.closest('button'); if (!b) return
            if (b.dataset.back) { sceneOff(); A.lists = {}; A.board = null; open('fight') }
            else if (b.dataset.rep) { const id = S.id; sceneOff(); fetchReplay(id, false).then(() => { if (!A.scene) open('log') }) }
        })
        const inp = P.encInp(S.real === undefined ? S.inp : S.inp.slice(0, Math.max(1, S.real))) // 中途離開或畫面中斷：只交實際操作過的部分，剩下的由伺服器當成站著不動
        let sub = null
        for (let i = 0; i < 4 && !(sub && sub.ok); i++) { if (i) await E.wait(1500 * i); sub = await rpc('pvp_submit', { p_id: S.id, p_inp: inp, p_claim: { w: res.w, t: res.t, h: res.h } }); if (sub && !sub.ok && sub.reason !== 'net') break }
        if (!sub || !sub.ok) { paint({ rank: `<small style="color:#ff9a8a">${sub && sub.reason === 'net' ? '連線不穩，結果沒有送出。' : why(sub)}</small>` }); return }
        for (let i = 0; i < 16; i++) {
            await E.wait(i < 4 ? 1300 : 2500)
            if (A.scene !== S) return
            const r = await rpc('pvp_result', { p_id: S.id })
            if (r && r.ok && r.st === 'done') {
                A.at = 0
                paint({ win: !!r.win, rep: !!r.rep, rank: (!!r.win !== w ? '<small style="color:#ff9a8a">伺服器重演的結果和這台裝置不同，以伺服器為準。</small><br>' : '') + (r.sw ? `名次　#${r.ark} → <b>#${r.ark1}</b>` : r.win ? `名次不變（#${r.ark}）<br><small style="color:#a99f88">對手的名次已經變動</small>` : `名次不變（#${r.ark}）`) })
                if (r.sw) { snd(784, 0.2, 'square', 0.05, 0); snd(1175, 0.35, 'square', 0.05, 0, 0.15) }
                return
            }
            if (r && r.ok && r.st === 'void') { paint({ rank: '<small style="color:#ff9a8a">這一場沒有完成驗證，不計勝負。</small>' }); return }
        }
        paint({ rank: '<small style="color:#a99f88">伺服器還在驗證，稍後到「戰報」查看結果。</small>' })
    }

    // ───────────────────────── 回放播放 ─────────────────────────
    function playReplay(rep, src) {
        close()
        const S = { mode: 'replay', rep, src, local: !!src.local, V: mkView(rep), t: 0, ei: 0, playing: true, last: performance.now(), end: Math.min(rep.res.t, (rep.fr.length - 1) * rep.every) }
        sceneOn(S)
        const bar = document.createElement('div'); bar.id = 'arBar'
        bar.innerHTML = '<button class="fbtn" data-pp="1">⏸</button><button class="fbtn" data-re="1">⟲</button><i><u></u></i><span>0:00</span><button class="fbtn" data-dl="1">⬇</button><button class="fbtn" data-out="1">✕</button>'
        bar.addEventListener('click', (e) => {
            const b = e.target.closest('button'); if (!b) return
            if (b.dataset.pp) { if (S.t >= S.end) restart(S); else S.playing = !S.playing; b.textContent = S.playing ? '⏸' : '▶' }
            else if (b.dataset.re) { restart(S); bar.querySelector('[data-pp]').textContent = '⏸' }
            else if (b.dataset.dl) download(src.id || '', { data: src.data, meta: src.meta })
            else if (b.dataset.out) { sceneOff(); open('log') }
        })
        document.body.appendChild(bar)
    }
    function restart(S) { S.V = mkView(S.rep); S.t = 0; S.ei = 0; S.playing = true; S.done = false }
    function replayTick(S, dt) {
        const V = S.V, rep = S.rep
        if (S.playing && S.t < S.end) {
            const t1 = Math.min(S.end, S.t + dt * HZ)
            while (S.ei < rep.ev.length && rep.ev[S.ei][0] <= t1) { V.t = rep.ev[S.ei][0] / HZ; V.tk = rep.ev[S.ei][0]; feed(V, rep.ev[S.ei][1], false); S.ei++ }
            S.t = t1
            const fi = Math.min(rep.fr.length - 2, Math.floor(S.t / rep.every)), k = Math.min(1, S.t / rep.every - fi), r0 = rep.fr[fi], r1 = rep.fr[fi + 1]
            for (let i = 0; i < 2; i++) {
                const o = i * 8, L = (j) => r0[o + j] + (r1[o + j] - r0[o + j]) * k, f = V.f[i]
                let x = L(0), y = L(1)
                if (f.pp && S.t - f.pp.t < 1 && S.t >= f.pp.t) { x = f.pp.x; y = f.pp.y } // 閃現／衝刺的那幾格：用逐格記下的精確位置
                pose(f, x, y, r1[o + 2] / 100, r1[o + 3] / 100, k < 0.5 ? r0[o + 4] : r1[o + 4], L(5), L(6))
            }
            const m1 = new Map(); for (let j = 16; j + 2 < r1.length; j += 3) m1.set(r1[j], j)
            for (let j = 16; j + 2 < r0.length; j += 3) { const p = V.proj.get(r0[j]); if (!p) continue; const q = m1.get(r0[j]); if (q !== undefined) { p.x = r0[j + 1] + (r1[q + 1] - r0[j + 1]) * k; p.y = r0[j + 2] + (r1[q + 2] - r0[j + 2]) * k } else { p.x += p.vx * dt; p.y += p.vy * dt } }
            for (const p of V.proj.values()) if (!p.fr) { p.fr = 1 } // 兩張畫面之間才出現的投射物：照出生時的速度前進
            if (S.t >= S.end && !S.done) { S.done = true; S.playing = false; const b = $('#arBar [data-pp]'); if (b) b.textContent = '▶'; V.ult = { side: rep.res.w ? 0 : 1, name: (rep.res.w ? rep.a.n : rep.d.n) + ' 獲勝', t: 0 } }
            V.t = S.t / HZ
        }
        viewTick(V, S.playing ? dt : 0); V.t = S.t / HZ
        const u = $('#arBar u'), sp = $('#arBar span'); if (u) u.style.width = (S.t / S.end * 100).toFixed(1) + '%'; if (sp) { const s = Math.floor(S.t / HZ); sp.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }
    }
    function key(e) { // 戰鬥或回放進行中的鍵盤：空白鍵＝閃避；Esc＝離開回放
        const S = A.scene; if (!S) return
        if (e.code === 'Space' || e.code === 'ShiftLeft') { e.preventDefault(); dodge() }
        if (e.code === 'Escape' && S.mode === 'replay') { sceneOff(); open('log') }
        if (e.code === 'Escape' && S.mode === 'live' && S.phase === 'end') { const b = $('#arEnd [data-back]'); if (b) b.click() }
    }
    return { show, open, close, isOpen, busy: () => isOpen() || live(), live, tick, draw, dodge, key, town, poll, pkt, seen, seenTick, titleDraw, titleSync, _inflate: inflateRaw, _unpack: unpack, get st() { return A.st }, get scene() { return A.scene }, get T() { return T } }
}
