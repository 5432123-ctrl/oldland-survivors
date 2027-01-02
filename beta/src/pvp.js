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
.artt{display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid #8a6a2a;border-radius:6px;margin-bottom:5px;background:#14110d99}.artt.dead{opacity:.55}.artt.use{border-color:#ffd766;background:#2e2212aa;box-shadow:0 0 8px #ffd76633}
.artt .nm{font-size:15px;font-weight:bold;min-width:96px;text-shadow:0 1px 2px #000}.artt .mid{flex:1;font-size:11.5px;color:#cfc4a6;line-height:1.5}.artt .on{color:#8fe08a}
.fbtn.arbig{min-width:72px;min-height:44px;font-size:14px;font-weight:bold}.artt .fbtn.arbig.on{color:#ffe9b0}.fbtn.arbig:disabled{opacity:.6;cursor:default}
.artop2{display:flex;gap:10px;align-items:stretch;margin-bottom:8px}.arpv{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:8px;border-radius:6px;background:radial-gradient(ellipse at 50% 60%,#d9b45a2e,#0e0c0a 75%);min-height:64px}.arpv.hid .arpl{opacity:.45}.arpv b{font-size:14px;color:#9bd8ff;text-shadow:0 1px 2px #000}.arno{font-size:12px;color:#8f8672}
.arpl{padding:1px 10px;border:1px solid var(--c);border-radius:9px;background:#100c08d9;color:var(--c);font-size:13px;font-weight:bold;white-space:nowrap}
.arsw{flex:0 1 230px;min-height:52px;display:flex;align-items:center;gap:10px;padding:6px 10px;border:1px solid #8a6a2a;border-radius:6px;background:#14110d;color:#ffe2a0;font:inherit;font-size:14px;font-weight:bold;text-align:left;cursor:pointer}.arsw span{flex:1;min-width:0}.arsw small{display:block;font-size:11.5px;font-weight:normal;color:#cfc4a6;line-height:1.35}.arsw:disabled{opacity:.6;cursor:default}
.arsw i{flex:none;position:relative;width:44px;height:24px;border-radius:12px;background:#3a3428;border:1px solid #6a5636;transition:background .15s}.arsw i::after{content:"";position:absolute;left:2px;top:2px;width:18px;height:18px;border-radius:50%;background:#a99f88;transition:left .15s}.arsw.on i{background:#3f7a35;border-color:#8fe08a}.arsw.on i::after{left:22px;background:#fff}
.port .artt{flex-wrap:wrap;gap:2px 8px}.port .artt .nm{flex:0 0 100%}.port .artop2{flex-direction:column}.port .arsw{flex:none}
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
        const u = E.uid(); if (T.uid !== u) { T.uid = u; T.at = 0; T.on = undefined; T.code = T.tok = ''; T.hid = false; A.tl = null; entry() } // 換了帳號：上一個帳號的稱號不留
        if (!T.at || performance.now() - T.at > 600000) titleSync()
    }

    // ───────────────────────── 稱號：收藏、佩戴、展示 ─────────────────────────
    async function titleSync() {
        T.at = performance.now()
        const u = E.uid(), r = await rpc('title_list'); if (u !== E.uid()) return
        A.tlErr = !r || !r.ok; if (A.tlErr) return
        T.on = !!r.on; T.defs = r.defs || {}; A.tl = r; A.tlAt = performance.now()
        const c = r.on && r.wear && T.defs[r.wear] ? r.wear : ''
        const hid = r.show === false // 伺服器記住的「不對外顯示」：不送憑證，別人看不到；自己仍看得到（淡化）
        if (c !== T.code || hid !== T.hid || (c && !hid && !T.tok)) { T.code = c; T.hid = hid; T.tok = ''; if (c && !hid) { const k = await rpc('title_tok'); if (k && k.ok && k.c === c && /^[0-9a-f]{16}$/.test(k.tok || '')) T.tok = k.tok } E.netDirty() }
        entry()
    }
    // 稱號的入口：裝備視窗裡的按鈕，直接寫出目前使用的稱號（和競技場開不開放無關）。確定沒開放、也沒有王者稱號時才不顯示
    function entry() {
        const b = $('#eqTitle'); if (!b) return
        const k = E.kings()[0], d = T.on && T.code && T.defs[T.code], u = d ? { n: d.n, c: d.c } : k ? { n: k.n, c: k.c } : null
        b.classList.toggle('hidden', !acct() || (T.on === false && !k))
        const h = `<i style="--c:${u ? esc(u.c || '#ffe2a0') : '#a99f88'}">◆</i><span><small>${T.hid && u ? '稱號・隱藏中' : '稱號'}</small><b style="--c:${u ? esc(u.c || '#ffe2a0') : '#a99f88'}">${u ? esc(u.n) : '未使用'}</b></span>`
        if (b._h !== h) { b._h = h; b.innerHTML = h }
    }
    const TZ = [0, '', 0, '', 0, '', '', 0, 0, '']
    const pkt = (t) => (T.on && T.code && T.tok && !T.hid ? [...t, ...TZ.slice(t.length), T.code, T.tok] : t) // 村莊位置封包的 a[30]、a[31]：佩戴的稱號與展示憑證。t＝封包從 a[20] 開始的後半段（2026-12-25 修正：以前當成整包算，稱號落在錯的欄位、別人看不到）
    const SEP = '\u0001'
    function seen(o, a) { // 別人的稱號：累積起來分批請伺服器核對，通過才顯示
        const code = typeof a[30] === 'string' && /^[a-z0-9_]{1,24}$/.test(a[30]) ? a[30] : '', tok = typeof a[31] === 'string' && /^[0-9a-f]{16}$/.test(a[31]) ? a[31] : ''
        const ok = code && tok && o.name !== undefined
        o.tlC = ok ? code : ''; o.tlK = ok ? o.name + SEP + code + SEP + tok : ''; ttlOf(o)
    }
    // 他現在該不該顯示稱號：每次要畫的時候看核對結果（名片只在內容改變時才送，不能等下一張名片才更新）。回傳稱號代碼或 ''
    function ttlOf(o) {
        o.ttl = ''; if (!o.tlK || !T.defs[o.tlC]) return ''
        const v = T.seen.get(o.tlK)
        if (v === 1) return (o.ttl = o.tlC)
        if (v < 0 ? performance.now() + v > 60000 : v === undefined && T.seen.size < 400) { T.seen.set(o.tlK, 0); T.q.add(o.tlK) } // 核對不過的 1 分鐘後再問一次（對方可能剛好在切換稱號或對外顯示）
        return ''
    }
    async function seenTick() {
        if (T.busy || !T.q.size || !acct() || performance.now() < T.back) return
        T.busy = true
        const list = [...T.q].slice(0, 40); for (const k of list) T.q.delete(k)
        const r = await E.rpc('title_show_ok', { p_q: list.map((k) => k.split(SEP)) }).catch(() => null)
        if (Array.isArray(r)) list.forEach((k, i) => T.seen.set(k, r[i] === true ? 1 : -performance.now())); else { T.back = performance.now() + 30000; for (const k of list) T.seen.delete(k) }
        T.busy = false
    }
    // 名字上方的稱號牌（村莊；x、y＝螢幕座標，名字基線上方）。o.k === 0＝自己
    function titleDraw(o, x, y) {
        const code = o.k === 0 ? (T.on ? T.code : '') : ttlOf(o), d = code && T.defs[code]; if (!d) return false
        const c = E.ctx, name = String(d.n || '').slice(0, 12), col = /^#[0-9a-fA-F]{6}$/.test(d.c || '') ? d.c : '#ffe2a0'
        if (d.sk && E.ttPlate && E.ttPlate(c, d.sk, name, x, y, o.k === 0 && T.hid ? 0.5 : 1, performance.now() / 1000)) return true // 有專屬造型的稱號（晨曦城重建的六種）
        c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'
        const w = c.measureText(name).width + 22, t = performance.now() / 1000, dim = o.k === 0 && T.hid ? 0.5 : 1 // 沒有對外顯示：自己看到的淡一半
        c.globalAlpha = dim; c.fillStyle = 'rgba(16,12,8,0.82)'; E.rrect(x - w / 2, y - 13, w, 17, 8); c.fill()
        c.strokeStyle = col; c.globalAlpha = dim * (0.75 + 0.2 * Math.sin(t * 2.4)); c.lineWidth = 1.2; c.stroke(); c.globalAlpha = dim
        c.fillStyle = col; c.fillText('◆', x - w / 2 + 8, y); c.fillText('◆', x + w / 2 - 8, y)
        c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.8)'; c.lineJoin = 'round'; c.strokeText(name, x, y); c.fillText(name, x, y); c.globalAlpha = 1
        return true
    }

    // ───────────────────────── 視窗 ─────────────────────────
    const isOpen = () => !!A.w
    function close() { if (A.w) A.w.remove(); A.w = null }
    function mount(tab, solo) { // solo＝只有稱號收藏的獨立視窗
        close(); css(); E.hideTip(); E.joyStop()
        A.tab = tab; A.solo = !!solo; A.msg = ''; A.pick = ''
        const w = document.createElement('div'); w.id = 'arena'; A.w = w
        w.innerHTML = '<div class="win aw"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick)
        w.addEventListener('change', onFile)
        render()
        try { E.tone(523, 0.12, 'triangle', 0.05); E.tone(784, 0.18, 'triangle', 0.05, 0, 0.1) } catch (_) { }
    }
    // 稱號收藏的獨立視窗：競技場關閉後仍然可以查看、使用、取下（P0-20B）。入口在裝備視窗（#eqTitle）
    function openTitles() {
        if (!acct()) return E.gearToast('要登入帳號才能查看稱號。', true)
        if (A.scene) return
        mount('title', true); titleSync().then(render)
    }
    async function open(tab) {
        if (!acct()) return E.gearToast('要登入帳號才能進入競技場。', true)
        if (A.scene) return
        mount(tab || 'fight', false)
        const r = await poll(true); if (!A.w || A.solo) return
        if (r && r.ok && r.open) recover(r.open)
        render(); loadTab()
    }
    // 上一場沒打完（重新整理、當機、關掉分頁）：把它結掉——角色從中斷的地方站著不動到戰鬥結束，結果由伺服器計算
    async function recover(o) {
        say('上一場挑戰中斷了：已交給伺服器結算。')
        await rpc('pvp_submit', { p_id: o.id, p_inp: 'A', p_claim: null })
        setTimeout(() => { if (A.w) poll(true).then(render) }, 4000)
    }
    addEventListener('resize', () => { const win = A.w && A.w.querySelector('.aw'); if (win && E.layout) { win.classList.toggle('port', E.W < 560); E.layout(win) } }) // 轉手機方向、改視窗大小：重新縮放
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
        let h = A.solo ? `<div class="wtitle">稱號收藏<button class="wx" data-x="1" aria-label="關閉">✕</button></div><div class="arbody">${titleHtml()}` : `<div class="wtitle">競技場<button class="wx" data-x="1">✕</button></div><div class="artabs">${TABS.map(([k, n]) => `<button class="fbtn${A.tab === k ? ' on' : ''}" data-tab="${k}">${n}</button>`).join('')}</div><div class="arbody">`
        if (A.solo) { /* 內容已經放好 */ } else if (!st) h += '<p class="arnote">讀取中…</p>'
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
        let h = `<div class="arme"><div class="rk">#${me.rk}<small>目前名次</small></div><div class="inf">最高名次 <b>#${me.best}</b>　登頂 <b>${me.champ | 0}</b> 次<br>挑戰 <b>${me.w | 0}</b> 勝 <b>${me.l | 0}</b> 敗　防守 <b>${me.dw | 0}</b> 勝 <b>${me.dl | 0}</b> 敗</div><div class="arleft"><b class="${me.left ? '' : 'no'}">${me.left} / ${me.day}</b>今日挑戰${E.beta ? '<button class="fbtn" data-trs="1" style="display:block;margin:4px auto 0;font-size:11px;padding:2px 8px">重置次數（測試用）</button>' : ''}</div></div>`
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
        const r = A.tl; if (!r) return A.tlErr ? '<p class="arnote">稱號資料沒有讀到。</p><div class="arpg"><button class="fbtn arbig" data-tre="1">再試一次</button></div>' : '<p class="arnote">讀取中…</p>'
        const kings = E.kings(), own = (r.on ? r.own || [] : []).filter((o) => T.defs[o.c]).sort((a, b) => b.live - a.live), use = r.on && r.wear && T.defs[r.wear], off = A.tbusy ? ' disabled' : '', hid = r.show === false
        if (!own.length && !kings.length && !hid) return r.on ? `<p class="arnote">還沒有稱號。${show() ? '<br>競技場每週排名前 100 名可以獲得限時稱號。' : ''}</p>` : '<p class="arnote">稱號系統目前沒有開放。</p>'
        const plate = (n, c) => `<span class="arpl" style="--c:${/^#[0-9a-fA-F]{6}$/.test(c || '') ? c : '#ffe2a0'}">◆ ${esc(n)} ◆</span>`, k0 = kings[0]
        // 目前的樣子＋對外顯示開關
        let h = `<div class="artop2"><div class="arpv${hid ? ' hid' : ''}">${use ? plate(use.n, use.c) : ''}${k0 ? plate(k0.n, k0.c) : ''}${use || k0 ? '' : '<span class="arno">沒有使用稱號</span>'}<b>${esc(E.charName())}</b></div>`
            + `<button type="button" class="arsw${hid ? '' : ' on'}" role="switch" aria-checked="${!hid}" data-show="${hid ? 1 : 0}"${off}><span>對外顯示<small>${A.tbusy === 'show' ? '切換中…' : hid ? '已關閉：只有你自己看得到' : '已開啟：其他勇者看得到'}</small></span><i></i></button></div>`
        for (const k of kings) h += `<div class="artt${k.now ? ' use' : ''}"><span class="nm" style="color:${esc(k.c)}">${k.ic} ${esc(k.n)}</span><span class="mid">王者稱號・勇者榜第一名期間自動顯示<br>${k.now ? '<span class="on">使用中</span>' : '以小徽記顯示在旁邊'}${E.kingMe() ? '' : '・你在設定裡關閉了自己畫面上的王者稱號'}</span></div>`
        for (const o of own) {
            const d = T.defs[o.c], worn = r.wear === o.c, exp = o.exp ? (o.live ? '剩餘 ' + left(o.exp) : '已到期') : '永久'
            h += `<div class="artt${worn ? ' use' : ''}${o.live ? '' : ' dead'}"><span class="nm" style="color:${esc(d.c || '#ffe2a0')}">${esc(d.n)}</span><span class="mid">${esc(o.src || d.src || '')}・取得 ${o.n | 0} 次<br>${worn ? '<span class="on">使用中</span>・' : ''}${exp}</span>${o.live ? `<button class="fbtn arbig${worn ? '' : ' on'}" data-wear="${worn ? '' : esc(o.c)}"${off}>${A.tbusy === o.c ? '切換中…' : worn ? '取下' : '使用'}</button>` : ''}</div>`
        }
        h += '<p class="arnote">稱號不分職業、全帳號共用，沒有能力加成；同一時間使用一個。<br>限時稱號到期後會留在收藏裡，再次取得就重新計時。</p>'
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
        if (d.trs) { rpc('pvp_test_reset', {}).then(async (r) => { if (r && r.ok) { await poll(true); render(); say('今天的挑戰次數已重置（只有測試環境有這個按鈕）。') } else say(r && r.reason === 'env' ? '只有測試環境可以重置次數。' : why(r)) }); return } // Beta 專用：伺服器只在測試環境接受
        if (d.bo !== undefined) return loadBoard(+d.bo)
        if (d.more) return loadList(A.sub, true)
        if (d.play) return fetchReplay(d.play, false)
        if (d.dl) return fetchReplay(d.dl, true)
        if (d.wear !== undefined) return wear(d.wear)
        if (d.show !== undefined) return showSet(d.show === '1')
        if (d.tre) { A.tlErr = false; render(); return void titleSync().then(render) }
    }
    // 使用／取下稱號、切換對外顯示：等伺服器回覆之前按鈕停用，不重複送出；失敗時重讀一次，畫面以伺服器為準
    const TWHY = { off: '稱號系統目前沒有開放。', ops: '這個功能暫停中（營運維護）。', none: '收藏裡沒有這個稱號。', exp: '這個稱號已經到期。' }
    async function titleDo(busy, fn, args, done) {
        if (A.tbusy) return
        A.tbusy = busy; A.msg = ''; render()
        const r = await rpc(fn, args), ok = !!r && r.ok
        await titleSync(); A.tbusy = ''
        A.msg = ok ? done : (r && TWHY[r.reason]) || why(r); A.msgOk = ok; render()
        E.tone(ok ? 880 : 240, 0.1, 'triangle', 0.05)
    }
    const wear = (code) => titleDo(code || (A.tl && A.tl.wear) || 'off', 'title_wear', { p_code: code || null }, code ? '已使用「' + ((T.defs[code] || {}).n || '稱號') + '」。' : '已取下稱號。')
    const showSet = (on) => titleDo('show', 'title_show_set', { p_on: on }, on ? '其他勇者看得到你的稱號了。' : '稱號已不對外顯示，只有你自己看得到。')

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
    // ───── 技能特效：沿用副本的特效物件、特效圖、繪製與音效（E.fx＝src/game.js 的 PVPFX）─────
    //   SKIN[招式]：每個戰鬥事件（起手 cast、命中 hit、爆開 boom、投射物 shot／end、地面範圍 zone、增益 buff、能量技 ult、打中對手 struck）放哪些副本特效；
    //   CLSFX[職業]：副本裡依角色狀態畫的部分（迴旋斬的旋風、金身、劍舞…）。範圍一律用競技場自己的數字（c.R、c.w、c.ha），所以看到的範圍＝實際判定。
    //   這裡只有畫面與聲音：戰鬥結果完全由 src/pvpcore.js 決定，回放也走同一條路（事件 → 特效）。
    if (E.fx && !E.glow) E.glow = E.fx.glow
    const KSKMAP = { flame: 'fire', giant: 'giant', gold: 'gold' } // 競技場招式 → 騎士施法動作圖（副本的 KSK）
    const EL_MK = ['#ff8a3a', '#8fe4ff', '#ffe27a'] // 元素印記：火／冰／雷（和副本同色）
    const PY = 28 // 投射物離地的高度（胸口）
    const F = E.fx || null, ctx = E.ctx, hash = E.hash, SKIN = {}, CLSFX = {}
    let STG = null // 正在產生特效的舞台
    const rnd = (a, b) => a + Math.random() * (b - a)
    const push = (o) => { if (!STG) return o; if (o.t === undefined) o.t = 0; o.mir = 1; STG.fx.push(o); return o }
    const after = (sec, fn) => { if (STG) STG.pending.push({ t: sec, fn }) }
    const on = (f, k) => { let r = 0; for (const b of f.buffs) if (b.k === k && b.end - f.V.t > r) r = b.end - f.V.t; return r }
    const twang = (v = 1) => { F.tone(260, 0.07, 'triangle', 0.05 * v, 240); F.tone(2000, 0.05, 'sine', 0.018 * v, -1200) }
    function skin(V, k, hook, c, x) { const d = SKIN[k]; if (!F || !V.S || !d || !d[hook]) return false; c.k = k; c.t = V.S.t; STG = V.S; F.use(V.S, () => d[hook](c, x)); return true }
    const clsfx = (V, f, hook) => { const d = CLSFX[f.cls], b = CLSFX[P.bcOf(f.cls)]; if (!F || !V.S || f.dead) return; STG = V.S; if (b && b !== d && b[hook]) F.use(V.S, () => b[hook](f, V.S.t)); if (d && d[hook]) F.use(V.S, () => d[hook](f, V.S.t)) } // 二轉沿用一轉的狀態特效（金身、劍舞…）
    // ── 各職業的技能特效對應（照副本的施放程式逐招對出來） ──
    // ── 騎士（PVE：slash／knightWeapons／whirl／updateKnight）
    SKIN.sword = {
        hit(c) {
            push({ type: 'slash', x: c.x, y: c.y - 22, a: c.a, R: c.R, arc: c.ha * 2, t: 0, life: 0.22 })
            F.sfx('sword-fight', 0.5, 0)
        },
        struck(c) { push({ type: 'puff', x: c.foe.x, y: c.foe.y - 26, t: 0, life: 0.16, c: '#dff2ff' }) }
    }
    SKIN.flame = {
        boom(c) {
            push({ type: 'fire', x: c.x, y: c.y, R: c.R, t: 0, life: 0.7, dmg: 0, burnD: 0, tick: 0.5 })
            F.sfx('heavy-slash', 0.7, 0); F.tone(110, 0.4, 'sawtooth', 0.09, -50)
        }
    }
    SKIN.giant = {
        hit(c) {
            push({ type: 'gslash', x: c.x, y: c.y - 8, a: c.a, len: c.R, wid: c.w, t: 0, life: 0.5 })
            F.sfx('heavy-slash', 1, 0); F.sfx('monster-landing', 0.5, 0.1)
        }
    }
    SKIN.kice = {
        hit(c) {
            // PVE 的劍氣半角 1.25；PVP 較窄，圖片的寬度照比例收窄
            const s = c.R / 78
            F.spr('islash', c.x + c.ux * c.R * 0.42, c.y - 20 + c.uy * c.R * 0.42, 0.5, { s, sy: s * Math.min(1, c.ha / 1.25), a: c.a })
            F.tone(1500, 0.25, 'triangle', 0.06, -900); F.sfx('sword-fight', 0.4, 0.05, 0.8)
        }
    }
    SKIN.gold = {
        buff(c) {
            push({ type: 'ring', x: c.me.x, y: c.me.y - 6, R: 120, t: 0, life: 0.45, s: 1, g: 1, at: c.me, oy: -6 })
            F.tone(440, 0.3, 'triangle', 0.08, 440); F.tone(880, 0.4, 'sine', 0.07, 440, 0.12)
        }
    }
    SKIN.guard = {
        buff(c) {
            push({ type: 'ring', x: c.me.x, y: c.me.y - 10, R: 70, t: 0, life: 0.35, s: 1, g: 2, at: c.me, oy: -10 })
            F.tone(700, 0.2, 'sine', 0.07, 500)
        }
    }
    SKIN.judge = {
        cast(c) { push({ type: 'ring', x: c.x, y: c.y - 6, R: c.R, t: 0, life: Math.max(0.3, c.wind), s: -1, g: 1 }) }, // 落點向內收的金環
        boom(c) {
            F.spr('holy', c.x, c.y + 8, 0.9, { s: c.R / 82 }); push({ type: 'ring', x: c.x, y: c.y - 6, R: c.R, t: 0, life: 0.3, s: 1, g: 1 })
            F.tone(1200, 0.3, 'sine', 0.06, -700); F.tone(220, 0.25, 'triangle', 0.07, 200)
        }
    }
    // 迴旋斬：旋風與劍氣是狀態畫的（CLSFX.knight），這裡只有開場、每跳的音效與收招
    SKIN.whirl = {
        ult(c) {
            push({ type: 'ring', x: c.me.x, y: c.me.y, R: CLSFX.knight.R * 1.2, t: 0, life: 0.5, s: 1, g: 0, at: c.me })
            F.sfx('heavy-slash', 0.9, 0); F.tone(140, 0.5, 'sawtooth', 0.08, 300)
        },
        buff(c) {
            const me = c.me, n = Math.floor((c.dur || 5) / 0.22)
            for (let i = 1; i < n; i++) after(i * 0.22, () => { if (on(me, 'whirl') > 0 && !me.dead) F.sfx('sword-fight', 0.3, 0.1, 1.5) })
        },
        boom(c) { // 收招的大範圍橫掃（PVE：斬擊 R×1.5 = 命中範圍，光環再大一點）
            push({ type: 'slash', x: c.x, y: c.y - 22, a: 0, R: c.R, arc: TAU, t: 0, life: 0.3 })
            push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R, t: 0, life: 0.4, s: 1, g: 0 })
            F.sfx('heavy-slash', 1, 0)
        }
    }
    // 狀態畫的特效：迴旋斬的旋風＋劍氣、金身的金光＋光點、保護罩（照 PVE render()／drawPlayer 的畫法）
    CLSFX.knight = {
        R: 128, // 迴旋斬的範圍 = pvpcore SK.whirl.aura[2]
        under(f, t) {
            if (f.dead) return
            const ov = on(f, 'whirl')
            if (ov > 0) { // 迴旋斬：斬擊範圍的旋風
                const R = CLSFX.knight.R, PR = R * 1.15, a = Math.min(1, ov * 2)
                ctx.save(); ctx.translate(f.x, f.y) // 競技場：正圓＝實際判定
                const g = ctx.createRadialGradient(0, 0, R * 0.3, 0, 0, PR); g.addColorStop(0, `rgba(90,190,255,${0.22 * a})`); g.addColorStop(0.45, `rgba(70,150,255,${0.1 * a})`); g.addColorStop(1, 'rgba(60,140,255,0)')
                ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, PR, 0, TAU); ctx.fill()
                ctx.lineCap = 'round'; ctx.lineWidth = 2.5
                for (let i = 0; i < 16; i++) {
                    const ph = (t * 0.9 + i / 16) % 1, r = R * (0.45 + 0.6 * ((i * 0.618) % 1)), an = i * 2.4 + t * 4.4
                    ctx.strokeStyle = `rgba(170,228,255,${a * 0.55 * Math.sin(ph * Math.PI)})`; ctx.beginPath(); ctx.arc(0, 0, r, an, an + 0.55); ctx.stroke()
                }
                ctx.strokeStyle = `rgba(140,215,255,${a * 0.4})`; ctx.lineWidth = 2; ctx.setLineDash([14, 10]); ctx.lineDashOffset = t * 60; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke(); ctx.setLineDash([])
                ctx.lineCap = 'butt'; ctx.restore()
            }
            if (on(f, 'gold') > 0) { // 金身：腳下的金光
                const R = 44 + Math.sin(t * 6) * 4
                ctx.save(); ctx.translate(f.x, f.y - 2); ctx.scale(1, 0.6)
                const g = ctx.createRadialGradient(0, 0, 4, 0, 0, R); g.addColorStop(0, 'rgba(255,225,120,0.5)'); g.addColorStop(0.7, 'rgba(255,190,60,0.22)'); g.addColorStop(1, 'rgba(255,170,40,0)')
                ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill(); ctx.restore()
            }
        },
        over(f, t) {
            if (f.dead) return
            const ov = on(f, 'whirl'), bub = on(f, 'guard')
            if (bub > 0) { // 保護罩：最後 1 秒閃爍
                ctx.save(); ctx.globalAlpha = bub < 1 ? 0.3 + 0.55 * Math.abs(Math.sin(t * 14)) : 0.9
                F.draw('bubble', t * 10 % 8, f.x, f.y - 30, 1.2); ctx.restore()
            }
            if (ov > 0) { // 迴旋斬：繞著角色轉的劍氣
                const R = CLSFX.knight.R, a = Math.min(1, ov * 2.5), sa = t * 13
                ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.translate(f.x, f.y - 22)
                for (let i = 0; i < 2; i++) {
                    const a0 = sa + i * Math.PI
                    for (let j = 0; j < 5; j++) { ctx.globalAlpha = a * (0.16 + j * 0.14); ctx.strokeStyle = '#4aa8ff'; ctx.lineWidth = R * 0.3; ctx.beginPath(); ctx.arc(0, 0, R * 0.8, a0 - 1.6 + j * 0.32, a0 - 1.28 + j * 0.32 + 0.02); ctx.stroke() }
                    ctx.globalAlpha = a; ctx.strokeStyle = '#e8f6ff'; ctx.lineWidth = R * 0.07; ctx.beginPath(); ctx.arc(0, 0, R * 0.94, a0 - 1.1, a0); ctx.stroke()
                }
                ctx.restore()
            }
            if (on(f, 'gold') > 0) { // 金身：往上飄的光點
                ctx.save(); ctx.globalCompositeOperation = 'lighter'
                for (let i = 0; i < 7; i++) {
                    const ph = (t * 0.9 + i / 7) % 1
                    ctx.fillStyle = `rgba(255,225,130,${0.8 * (1 - ph)})`; ctx.fillRect(f.x + Math.sin(i * 2.3) * 22 + Math.sin(t * 3 + i) * 3, f.y - 6 - ph * 62, 2.5, 4)
                }
                ctx.restore()
            }
        }
    }

    // ── 聖騎士（PVE：palSlash／palSmite／holyWave／aegisOn／aegisBurst／lanceDrop／divine）
    SKIN.pblade = {
        hit(c) {
            F.spr('p_slash', c.x, c.y - 22, 0.3, { s: c.R / 124, a: c.a })
            if (c.strong) { // 第三擊「聖裁」：轟在斬擊範圍裡的地面（PVP 的判定仍是扇形，所以聖裁縮在扇形裡面）
                const R = c.R * 0.45
                F.spr('p_smite', c.x + c.ux * c.R * 0.55, c.y + c.uy * c.R * 0.55, 0.55, { s: F.S('p_smite', R) * 1.25 })
                F.sfx('heavy-slash', 0.45, 0, 1.25); F.tone(990, 0.16, 'triangle', 0.05, -300); F.tone(330, 0.2, 'sine', 0.05, -120)
            } else F.sfx('sword-fight', 0.5, 0, 1.12)
        },
        struck(c) { F.spr('p_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.55 }) }
    }
    SKIN.hsword = {
        shot(c, s) {
            s.fly('p_wave', { s: 0.95 * s.r / 36, loop: 14 }) // PVE：圖 0.95 倍 ↔ 判定半徑 36
            F.sfx('heavy-slash', 0.5, 0, 1.3); F.tone(1320, 0.22, 'triangle', 0.05, 500)
        },
        struck(c) {
            F.spr('p_hit', c.foe.x, c.foe.y - 26, 0.4, { s: 0.8 })
            F.spr('p_mark', c.foe.x, c.foe.y - 50, 4, { loop: 8, at: c.foe, oy: -50 }) // 聖印（PVP：受傷加成 4 秒）
        }
    }
    SKIN.aegis = {
        buff(c) {
            const me = c.me
            F.spr('p_aegis', me.x, me.y - 30, c.dur, { s: 0.92, loop: 8, at: me, oy: -30, fade: 2, al: 0.42 })
            F.spr('p_feather', me.x, me.y - 34, 0.9, { s: 0.9, at: me, oy: -34 })
            F.tone(660, 0.3, 'sine', 0.08, 330); F.tone(990, 0.4, 'triangle', 0.06, 0, 0.1)
        },
        boom(c) { // 聖盾結束的聖光爆發
            F.spr('p_bash', c.x, c.y - 6, 0.6, { s: F.S('p_bash', c.R) * 1.05 }); push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R, t: 0, life: 0.35, s: 1, g: 1 })
            F.sfx('monster-landing', 0.5, 0, 1.3); F.tone(520, 0.3, 'triangle', 0.08, 500); F.tone(1040, 0.35, 'sine', 0.05, -300, 0.05)
        }
    }
    SKIN.sanct = {
        zone(c) {
            F.spr('p_sigil', c.x, c.y + 4, c.dur, { s: F.S('p_sigil', c.R) * 1.06, loop: 10, g: 1, fade: 2, R: c.R })
            F.spr('p_feather', c.x, c.y - 30, 0.9, { s: 1.1 })
            F.tone(523, 0.5, 'sine', 0.07, 0); F.tone(784, 0.5, 'sine', 0.06, 0, 0.08); F.tone(1047, 0.6, 'triangle', 0.04, 0, 0.16)
        }
    }
    SKIN.lance = {
        cast(c) {
            F.tone(880, 0.25, 'triangle', 0.05, 700)
            // PVE：光槍出現後 0.34 秒落地；對齊 PVP 的起手時間
            const x = c.x, y = c.y, s = c.R / 64
            after(Math.max(0, c.wind - 0.34), () => F.spr('p_lance', x, y + 6, 0.85, { s }))
        },
        boom(c) {
            push({ type: 'ring', x: c.x, y: c.y - 4, R: c.R, t: 0, life: 0.3, s: 1, g: 1 })
            F.sfx('monster-landing', 0.6, 0, 1.5); F.tone(1400, 0.3, 'sine', 0.06, -900)
        }
    }
    CLSFX.paladin = { R: 170, under: CLSFX.knight.under, over: CLSFX.knight.over } // R：神聖領域的範圍 = SK.divine.aura[2]；金身、保護罩和騎士共用
    SKIN.divine = {
        ult(c) {
            F.spr('p_feather', c.me.x, c.me.y - 30, 1.2, { s: 1.8, at: c.me, oy: -30 })
            F.sfx('heavy-slash', 0.7, 0, 0.7); for (const [q, d] of [[523, 0], [659, 0.07], [784, 0.14], [1047, 0.22]]) F.tone(q, 0.9, 'sine', 0.07, 0, d)
        },
        buff(c) {
            const me = c.me, R = CLSFX.paladin.R
            F.spr('p_domain', me.x, me.y + 6, c.dur + 0.3, { s: F.S('p_domain', R) * 1.04, loop: 10, g: 1, at: me, oy: 6, fade: 2, al: 0.8, R })
        },
        cast(c) { // 收招「天罰之劍」：PVE 巨劍出現後 0.5 秒落地
            if (!c.sub) return
            const x = c.x, y = c.y, s = 1.15 * c.R / 210
            F.tone(196, 0.5, 'sawtooth', 0.05, 500)
            after(Math.max(0, c.wind - 0.5), () => F.spr('p_sword', x, y + 8, 1.5, { s }))
        },
        boom(c) {
            F.spr('p_bash', c.x, c.y - 4, 0.7, { s: F.S('p_bash', c.R) * 1.1 }); push({ type: 'ring', x: c.x, y: c.y - 6, R: c.R, t: 0, life: 0.45, s: 1, g: 1 })
            F.sfx('heavy-slash', 1, 0, 0.6); F.sfx('monster-landing', 0.9, 0); F.tone(110, 0.7, 'sawtooth', 0.1, -60); F.tone(1568, 0.6, 'sine', 0.06, -800)
        }
    }

    // ── 闇騎士（PVE：dkSlash／dkCut／abyss／dkSoul／fiendOn／bloodmoon）
    SKIN.dblade = {
        hit(c) {
            if (c.strong) { F.spr('d_burst', c.x, c.y - 22, 0.5, { s: c.R / 188, a: c.a }); F.sfx('heavy-slash', 0.6, 0, 0.95) } // 血爆斬
            else { F.spr('d_cleave', c.x, c.y - 22, 0.32, { s: c.R / 138, a: c.a }); F.sfx('sword-fight', 0.5, 0, 0.85) }
        },
        struck(c) { F.spr('d_blood', c.foe.x, c.foe.y - 26, 0.35, { s: c.strong ? 0.9 : 0.6 }) }
    }
    SKIN.rend = {
        hit(c) {
            F.spr('d_rend', c.x, c.y - 22, 0.42, { s: c.R / 138, a: c.a })
            F.sfx('heavy-slash', 0.8, 0, 0.82); F.tone(170, 0.25, 'sawtooth', 0.07, -80)
        },
        struck(c) {
            F.spr('d_blood', c.foe.x, c.foe.y - 26, 0.4, { s: 0.85 })
            F.spr('d_bleed', c.foe.x + 8, c.foe.y - 20, 4, { loop: 8, at: c.foe, ox: 8, oy: -20 }) // 流血 4 秒
        }
    }
    SKIN.grasp = {
        zone(c) {
            F.spr('d_rune', c.x, c.y, c.dur + 0.5, { s: F.S('d_rune', c.R) * 1.1, loop: 10, g: 1, fade: 1 })
            F.spr('d_grasp', c.x, c.y, c.dur + 0.45, { s: F.S('d_grasp', c.R) * 1.15 }) // 最後 0.45 秒就是巨爪的重擊
            F.tone(90, 0.9, 'sine', 0.09, -40); F.tone(300, 0.5, 'sawtooth', 0.03, -200)
        },
        boom(c) { F.tone(70, 0.4, 'sawtooth', 0.09, 120); F.sfx('monster-landing', 0.5, 0, 0.7) }
    }
    SKIN.reap = {
        boom(c) {
            F.spr('d_reap', c.me.x, c.me.y - 12, 0.45, { s: F.S('d_reap', c.R) * 1.08, at: c.me, oy: -12 })
            F.sfx('heavy-slash', 0.7, 0, 1.1); F.tone(240, 0.3, 'triangle', 0.06, -150)
        }
    }
    SKIN.doom = {
        aura(me, dur) { F.spr('d_aura', me.x, me.y + 4, dur, { s: 1, loop: 12, g: 1, at: me, oy: 4, fade: 2, al: 0.85 }) }, // 魔人化的氣焰
        cast(c) { // PVE：法陣 1.2 秒、魔劍出現後 0.45 秒貫穿；對齊 PVP 的起手時間
            const x = c.x, y = c.y, s = c.R / 86
            F.spr('d_rune', x, y, c.wind + 0.75, { s: F.S('d_rune', c.R) * 1.2, loop: 12, g: 1, fade: 1 })
            after(Math.max(0, c.wind - 0.45), () => F.spr('d_doom', x, y + 6, 1.15, { s }))
            F.tone(80, 0.5, 'sawtooth', 0.08, 60)
        },
        boom(c) { F.sfx('monster-landing', 0.8, 0, 0.75); F.sfx('heavy-slash', 0.8, 0, 0.7); F.tone(60, 0.6, 'sawtooth', 0.1, 90) },
        buff(c) { SKIN.doom.aura(c.me, c.dur) }
    }
    CLSFX.darkknight = { under: CLSFX.knight.under, over: CLSFX.knight.over } // 金身、保護罩和騎士共用
    SKIN.bloodmoon = {
        ult(c) { F.sfx('heavy-slash', 0.8, 0, 0.6); F.tone(55, 1.2, 'sawtooth', 0.1, 30); F.tone(220, 0.9, 'sine', 0.06, -110, 0.1); F.tone(330, 0.7, 'triangle', 0.04, -160, 0.2) },
        buff(c) {
            const me = c.me
            F.spr('d_rune', me.x, me.y + 4, c.dur + 0.3, { s: 1.5, loop: 12, g: 1, at: me, oy: 4, fade: 2 })
            F.spr('d_moon', me.x, me.y - 30, c.dur + 0.4, { s: 0.8, hold: 1.1, g: 1, at: me, oy: -30, fade: 2, al: 0.9 }) // 血月在身後升起
            SKIN.doom.aura(me, c.dur)
        },
        boom(c) { // 血月崩落
            F.spr('d_nova', c.x, c.y - 6, 0.85, { s: F.S('d_nova', c.R) * 1.06 }); push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R, t: 0, life: 0.45, s: 1, g: 0 })
            F.sfx('heavy-slash', 1, 0, 0.55); F.sfx('monster-landing', 1, 0, 0.6); F.tone(45, 0.9, 'sawtooth', 0.12, 40); F.tone(880, 0.5, 'sawtooth', 0.04, -700)
        }
    }
    {
        // 法師系（法師／魔導士／咒術師／聖靈使）的 PVP 外觀：沿用 PVE 的特效物件、圖片與音效
        const mgMap = new WeakMap()
        const mgSt = (f) => { let s = mgMap.get(f); if (!s) { s = { ao: [], cb: [], pe: [], el: 0, finT: -9 }; mgMap.set(f, s) } return s }
        const mgPut = (q, v) => { q.push(v); if (q.length > 8) q.shift() }
        const AR_EL = ['f', 'i', 'l'], AR_ORB = { f: 'a_orbf', i: 'a_orbi', l: 'a_orbl' }
        const chest = (f) => [f.x, f.y - 26]

        // ───────── 法師 ─────────
        // 奧術飛彈：PVE 的 orb 彈體 → 命中爆裂
        SKIN.orb = {
            cast(c) { if (!c.sub) F.tone(520, 0.12, 'sine', 0.05, 380) },
            shot(c, s) { s.arrow('orb') },
            struck(c) { F.spr('explosion', c.foe.x, c.foe.y - 26, 0.45, { s: 0.9 }); F.tone(200, 0.12, 'triangle', 0.04, -100) } // PVP 沒有爆裂範圍：縮成單體大小
        }
        // 連鎖閃電：胸口 → 目標的閃電鏈＋電擊
        SKIN.chain = {
            hit(c) { F.tone(1100, 0.1, 'square', 0.04, -800); F.tone(180, 0.18, 'sawtooth', 0.05, -60) },
            struck(c) {
                const b = chest(c.foe)
                F.spr('shock', b[0], b[1], 0.3, { s: 0.55, f1: 8 })
                push({ type: 'chain', pts: [[c.me.x, c.me.y - 34], b], t: 0, life: 0.3 })
            }
        }
        // 烈焰爆破：魔法陣 → 引爆
        SKIN.meteor = {
            cast(c) { F.spr('sigil', c.x, c.y, c.wind + 0.05, { s: c.R / 58, loop: 12, g: 1 }) },
            boom(c) { F.spr('blast', c.x, c.y, 1.5, { s: c.R / 72, f1: 27 }); F.tone(90, 0.35, 'sawtooth', 0.1, -50); F.sfx('monster-landing', 0.35, 0.15) }
        }
        // 冰晶地刺：沿直線依序竄出的冰刺（間距 40，長度＝判定長度）
        SKIN.ice = {
            hit(c) {
                const n = Math.max(1, Math.min(6, Math.floor((c.R - 44) / 40) + 1)), ox = c.x, oy = c.y, s = 1.5 * c.w / 34
                for (let i = 0; i < n; i++) { const x = ox + c.ux * (44 + i * 40), y = oy + c.uy * (44 + i * 40); after(i * 0.045, () => F.spr('crystal', x, y + 6, 1.1, { s, f1: 30 })) }
                F.tone(1600, 0.25, 'triangle', 0.05, -900)
            }
        }
        // 劇毒瘴氣：毒霧（PVE 的 cloud）
        SKIN.poison = {
            zone(c) { push({ type: 'cloud', x: c.x, y: c.y, R: c.R, dmg: 0, t: 0, life: c.dur, tick: 9 }); F.tone(160, 0.5, 'sine', 0.06, 60) }
        }
        // 毀滅光束
        SKIN.laser = {
            hit(c) {
                push({ type: 'laser', x: c.x, y: c.y - 30, a: c.a, len: c.R, wid: c.w, t: 0, life: 0.55 })
                F.tone(1300, 0.35, 'sawtooth', 0.06, -900); F.tone(2200, 0.2, 'sine', 0.04, -600)
            }
        }
        // 虛空黑洞（PVE 的 hole；done＝不做 PVE 的吸怪與爆發）
        SKIN.hole = {
            zone(c) { push({ type: 'hole', x: c.x, y: c.y, R: c.R, dmg: 0, dur: c.dur, t: 0, life: c.dur + 1, tick: 9, burst: 0, pull: 0, done: true }); F.tone(70, 1.2, 'sine', 0.12, 40) }
        }
        // 魔力過載：聖光開場 → 不斷落雷（腳下法陣在 CLSFX.mage）
        SKIN.overload = {
            ult(c) { F.spr('holy', c.me.x, c.me.y, 1.3, { s: 1.25, at: c.me }); F.tone(220, 0.5, 'sawtooth', 0.08, 660); F.tone(880, 0.6, 'sine', 0.09, 880, 0.1) },
            boom(c) { F.spr('lightning', c.x, c.y, 0.4, { s: 1.5 * c.R / 56 }); F.tone(900, 0.07, 'square', 0.03, -700) }
        }
        CLSFX.mage = {
            under(f, t) {
                const ov = on(f, 'overload'); if (!(ov > 0)) return
                ctx.save(); ctx.globalAlpha = Math.min(1, ov) * 0.85; F.draw('circle', t * 12 % 12, f.x, f.y - 2, 1.15, 0.62); ctx.restore()
            }
        }

        // ───────── 魔導士 ─────────
        // 元素法球：火 → 冰 → 雷輪流（命中：蒸氣／碎冰／電漿）
        SKIN.aorb = {
            shot(c, s) {
                const q = AR_EL[c.n % 3]; mgPut(mgSt(c.me).ao, q)
                s.fly(AR_ORB[q], { s: 1, loop: 14 }); F.tone(560 + (c.n % 3) * 140, 0.1, 'sine', 0.04, 300)
            },
            struck(c) {
                const q = mgSt(c.me).ao[0] || 'f', x = c.foe.x, y = c.foe.y
                if (q === 'l') { F.spr('a_plasma', x, y - 26, 0.35, { s: 0.42 }); F.tone(1300, 0.08, 'square', 0.03, -700); return }
                const key = q === 'f' ? 'a_steam' : 'a_shatter'
                F.spr(key, x, y - 14, 0.4, { s: F.S(key, 28) * 1.1 }) // PVP 沒有爆裂範圍：縮成單體大小
                F.tone(q === 'f' ? 300 : 1600, 0.1, q === 'f' ? 'sawtooth' : 'triangle', 0.035, q === 'f' ? -120 : -900)
            },
            end(c) { mgSt(c.me).ao.shift() }
        }
        // 炎爆龍捲：火焰龍捲 → 結束時爆炸
        SKIN.atorn = {
            cast(c) { if (!c.sub) { F.tone(160, 0.6, 'sawtooth', 0.06, 200); F.sfx('heavy-slash', 0.25, 0, 0.6) } },
            zone(c) { F.spr('a_torn', c.x, c.y + 4, c.dur, { s: F.S('a_torn', c.R) * 0.95, loop: 12, fade: 2 }) },
            boom(c) { F.spr('a_steam', c.x, c.y - 18, 0.6, { s: F.S('a_steam', c.R) * 1.2 }); F.tone(90, 0.35, 'sawtooth', 0.08, -40); F.sfx('monster-landing', 0.3, 0.1) }
        }
        // 絕對零度：頭上蓄力的冰球 → 極寒爆發
        SKIN.azero = {
            cast(c) { F.spr('a_orbi', c.me.x, c.me.y - 34, Math.max(0.1, c.wind), { s: 1.5, loop: 20, at: c.me, oy: -34 }); F.tone(600, Math.max(0.1, c.wind), 'sine', 0.05, 900) },
            boom(c) {
                F.spr('a_zero', c.x, c.y, 0.85, { s: F.S('a_zero', c.R) * 1.08 }); push({ type: 'ring', x: c.x, y: c.y - 4, R: c.R, t: 0, life: 0.4, s: 1, g: 1 })
                F.tone(1900, 0.5, 'triangle', 0.06, -1500); F.tone(120, 0.5, 'sine', 0.07, -40); F.sfx('monster-landing', 0.25, 0.1, 1.6)
            }
        }
        // 雷霆結界：地面結界；每次打中對手時落雷
        SKIN.athun = {
            cast(c) { if (!c.sub) F.tone(220, 0.4, 'square', 0.04, 440) },
            zone(c) { F.spr('a_thun', c.x, c.y, c.dur, { s: F.S('a_thun', c.R) * 1.04, loop: 10, g: 1, fade: 2, al: 0.9 }) },
            struck(c) { F.spr('a_bolt', c.foe.x, c.foe.y + 2, 0.45, { s: 0.9 }); F.tone(900 + Math.random() * 300, 0.08, 'square', 0.03, -700) }
        }
        // 元素隕星：詠唱法陣 → 隕星落下 → 衝擊
        SKIN.astar = {
            cast(c) {
                const x = c.x, y = c.y, R = c.R
                F.spr('a_rit', x, y, c.wind + 0.25, { s: F.S('a_rit', R) * 1.05, loop: 10, g: 1, fade: 2, al: 0.85 }); F.tone(330, Math.max(0.1, c.wind), 'sine', 0.05, 330)
                after(Math.max(0, c.wind - 0.42), () => F.spr('a_star', x, y, 0.95, { s: F.S('a_star', R) * 0.95 }))
            },
            boom(c) {
                push({ type: 'ring', x: c.x, y: c.y - 6, R: c.R, t: 0, life: 0.45, s: 1, g: 1 })
                F.sfx('monster-landing', 0.9, 0, 0.7); F.tone(55, 0.8, 'sawtooth', 0.12, 30); F.tone(1700, 0.4, 'triangle', 0.05, -1200)
            }
        }
        // 元素天災：身上的元素光環；火隕／冰爆／落雷輪流降下；終焉三重奏
        SKIN.cataclysm = {
            ult(c) {
                F.spr('a_plasma', c.me.x, c.me.y - 20, 0.6, { s: F.S('a_plasma', 60) })
                F.sfx('heavy-slash', 0.6, 0, 0.7); for (const [f, d] of [[392, 0], [523, 0.08], [659, 0.16], [784, 0.26]]) F.tone(f, 0.9, 'triangle', 0.06, 0, d); F.tone(80, 0.9, 'sawtooth', 0.08, 120)
            },
            buff(c) { F.spr('a_aura', c.me.x, c.me.y - 28, c.dur + 0.3, { s: 1.35, loop: 12, at: c.me, oy: -28, fade: 2, al: 0.9 }) },
            cast(c) {
                if (!c.sub || c.type !== 'blast') return
                const st = mgSt(c.me), x = c.x, y = c.y, R = c.R, fin = c.wind > 0.62
                if (fin) { st.pe.push({ t: c.t + c.wind, fin: 1 }); F.spr('a_rit', x, y, c.wind + 0.2, { s: F.S('a_rit', R), loop: 22, g: 1, fade: 1 }); F.tone(300, 0.6, 'sine', 0.05, 600); return }
                const q = AR_EL[++st.el % 3]; st.pe.push({ t: c.t + c.wind, q })
                if (q === 'f') { after(Math.max(0, c.wind - 0.3), () => F.spr('a_star', x, y, 0.7, { s: F.S('a_star', R) * 0.9 })); F.tone(200, 0.3, 'sawtooth', 0.03, -100, Math.max(0, c.wind - 0.05)) }
            },
            boom(c) {
                const st = mgSt(c.me); let bi = -1, bd = 0.3
                for (let i = 0; i < st.pe.length; i++) { const d = Math.abs(st.pe[i].t - c.t); if (d < bd) { bd = d; bi = i } }
                const e = bi >= 0 ? st.pe.splice(bi, 1)[0] : { q: 'l' }
                st.pe = st.pe.filter((o) => o.t > c.t - 1)
                if (e.fin) {
                    F.spr('a_final', c.x, c.y, 1.2, { s: F.S('a_final', c.R) * 1.05 }); push({ type: 'ring', x: c.x, y: c.y - 6, R: c.R, t: 0, life: 0.5, s: 1, g: 1 })
                    F.sfx('monster-landing', 1, 0, 0.55); F.sfx('heavy-slash', 1, 0, 0.5); F.tone(45, 1, 'sawtooth', 0.13, 30); F.tone(1568, 0.7, 'sine', 0.06, -900)
                } else if (e.q === 'l') { F.spr('a_bolt', c.x, c.y + 2, 0.45, { s: 1 }); F.tone(1000, 0.08, 'square', 0.03, -700) }
                else if (e.q === 'i') { F.spr('a_shatter', c.x, c.y - 12, 0.55, { s: F.S('a_shatter', c.R) * 1.2 }); F.tone(1700, 0.12, 'triangle', 0.03, -1000) }
            }
        }

        // ───────── 咒術師 ─────────
        // 蝕魂咒彈：咒彈；每第 3 發是怨靈彈
        SKIN.wbolt = {
            shot(c, s) { const ghost = c.n % 3 === 0; s.fly(ghost ? 'w_soul' : 'w_bolt', { s: ghost ? 1.1 : 1, loop: 14 }); F.tone(ghost ? 300 : 420, 0.12, 'sine', 0.04, ghost ? -120 : 200) },
            struck(c) { F.spr('w_hit', c.foe.x, c.foe.y - 26, 0.35, { s: 0.55 }) }
        }
        // 疫咒蔓延：疫霧（PVE 是一次爆開＋感染；PVP 是持續範圍，同一張圖循環播放）
        SKIN.wplague = {
            zone(c) { F.spr('w_plague', c.x, c.y, c.dur, { s: F.S('w_plague', c.R) * 1.1, loop: 10, fade: 2, al: 0.85 }); F.tone(150, 0.5, 'sine', 0.06, 50); F.sfx('monster-landing', 0.2, 0.1, 1.4) }
        }
        // 怨靈召喚：兩隻怨靈跟在身邊，不斷撲向對手（PVP：魂彈）
        SKIN.wsoul = {
            buff(c) {
                const p = c.me
                F.spr('w_plague', p.x, p.y, 0.7, { s: 0.8 }); F.tone(220, 0.6, 'sawtooth', 0.04, -100); F.tone(660, 0.4, 'sine', 0.03, 300, 0.1)
                F.spr('w_wraith', p.x - 40, p.y - 40, c.dur, { s: 1, loop: 10, fade: 2, al: 0.92, at: p, ox: -40, oy: -40 })
                F.spr('w_wraith', p.x + 34, p.y - 52, c.dur, { s: 1, loop: 10, fade: 2, al: 0.92, at: p, ox: 34, oy: -52 })
            },
            shot(c, s) { s.fly('w_soul', { s: 1, loop: 12 }) },
            struck(c) { F.spr('w_hit', c.foe.x, c.foe.y - 26, 0.35, { s: 0.65 }) }
        }
        // 死亡印記：烙在對手頭上的印記（持續時間＝PVP 的易傷 6 秒；PVP 沒有引爆）
        SKIN.wmark = {
            hit(c) { F.tone(110, 0.5, 'sawtooth', 0.05, 60); F.tone(880, 0.3, 'sine', 0.04, -400) },
            struck(c) { F.spr('w_mark', c.foe.x, c.foe.y - 60, 6.2, { s: 0.75, loop: 10, fade: 2, at: c.foe, oy: -60 }) }
        }
        // 黑魔儀式：腳下的黑魔法陣
        SKIN.writual = {
            zone(c) { F.spr('w_ritual', c.x, c.y + 4, c.dur, { s: F.S('w_ritual', c.R) * 1.05, loop: 10, g: 1, fade: 2, al: 0.9 }); F.tone(98, 0.8, 'sawtooth', 0.05, 30); F.tone(392, 0.6, 'sine', 0.04, -100, 0.1) }
        }
        // 冥府之門：身後的門；怨靈不斷湧出；萬魂收割
        SKIN.hellgate = {
            ult(c) {
                F.spr('w_boom', c.me.x, c.me.y - 20, 0.7, { s: 0.6 })
                F.sfx('heavy-slash', 0.5, 0, 0.6); F.tone(55, 1.2, 'sawtooth', 0.1, 30); for (const [f, d] of [[220, 0], [207, 0.15], [196, 0.3], [185, 0.45]]) F.tone(f, 0.7, 'triangle', 0.05, 0, d)
            },
            buff(c) { F.spr('w_gate', c.me.x, c.me.y + 6, c.dur + 0.3, { s: 1, loop: 10, at: c.me, oy: 6, g: 1, fade: 2, al: 0.95 }) },
            cast(c) {
                if (!c.sub || c.type !== 'zap') return
                const p = c.foe; after(Math.max(0, c.wind - 0.25), () => F.spr('w_reap', p.x, p.y, 1.1, { s: F.S('w_reap', 90), at: p })) // 萬魂收割（PVP 是全場鎖定：沿用 PVE 的大小）
            },
            shot(c, s) { s.fly('w_soul', { s: 1.1, loop: 14 }) },
            hit(c) {
                if (!c.sub || c.type !== 'zap') return
                mgSt(c.me).finT = c.t
                F.sfx('monster-landing', 1, 0, 0.5); F.sfx('heavy-slash', 1, 0, 0.45); F.tone(40, 1.1, 'sawtooth', 0.13, 30); F.tone(1200, 0.7, 'sine', 0.05, -1000)
            },
            struck(c) { const fin = Math.abs(c.t - mgSt(c.me).finT) < 0.1; F.spr('w_hit', c.foe.x, c.foe.y - 26, 0.35, { s: fin ? 1.2 : 0.6 }) }
        }

        // ───────── 聖靈使 ─────────
        // 聖靈光矢：光矢；每第 4 發是癒光彈（較大，命中爆開）
        SKIN.cbolt = {
            shot(c, s) {
                const heal = c.n % 4 === 0; mgPut(mgSt(c.me).cb, heal)
                s.fly('c_bolt', { s: heal ? 1.5 : 1, loop: 14 }); F.tone(heal ? 990 : 1320, 0.1, 'sine', 0.04, heal ? 400 : -300)
            },
            struck(c) {
                const x = c.foe.x, y = c.foe.y
                if (!mgSt(c.me).cb[0]) { F.spr('c_hit', x, y - 26, 0.3, { s: 0.6 }); return }
                F.spr('c_burst', x, y - 10, 0.65, { s: F.S('c_burst', 34) * 1.08 }); F.tone(1320, 0.25, 'sine', 0.05, 300); F.tone(1760, 0.2, 'triangle', 0.03, 0, 0.06) // PVP 沒有爆開範圍：縮成單體大小
            },
            end(c) { mgSt(c.me).cb.shift() }
        }
        // 守護聖靈：聖靈跟在肩旁，射出聖光、每 2 秒回復
        SKIN.cspirit = {
            buff(c) {
                const p = c.me
                F.spr('c_heal', p.x, p.y, 0.8, { s: 1, at: p }); F.tone(1568, 0.4, 'sine', 0.05, 200); F.tone(2093, 0.3, 'triangle', 0.03, 0, 0.1)
                F.spr('c_spirit', p.x + 34, p.y - 64, c.dur, { s: 1, loop: 10, fade: 2, at: p, ox: 34, oy: -64 })
                for (let i = 1; i * 2 < c.dur; i++) after(i * 2, () => { if (!p.dead) F.spr('c_heal', p.x, p.y, 0.7, { s: 0.8, at: p }) })
            },
            shot(c, s) { s.fly('c_bolt', { s: 0.7, loop: 14 }) },
            struck(c) { F.spr('c_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.5 }) }
        }
        // 祝福聖歌：祝福光環跟著自己（PVP 只是自身強化，沒有傷害範圍：光環縮成貼身大小）
        SKIN.chymn = {
            buff(c) {
                const p = c.me
                F.spr('c_hymn', p.x, p.y + 4, c.dur, { s: F.S('c_hymn', 60) * 1.05, loop: 10, g: 1, at: p, oy: 4, fade: 2, al: 0.85 })
                F.spr('c_buff', p.x, p.y, 1, { s: 1, at: p })
                for (const [f, d] of [[523, 0], [659, 0.1], [784, 0.2]]) F.tone(f, 0.6, 'sine', 0.05, 0, d)
            }
        }
        // 聖光新星
        SKIN.cnova = {
            boom(c) { F.spr('c_nova', c.x, c.y, 0.7, { s: F.S('c_nova', c.R) * 1.05 }); F.tone(1047, 0.35, 'sine', 0.06, 200); F.tone(523, 0.4, 'triangle', 0.05, 0) }
        }
        // 聖蓮綻放：地面的聖蓮（PVP 沒有結束時的盛放）
        SKIN.clotus = {
            cast(c) { if (!c.sub) { F.tone(784, 0.6, 'sine', 0.05, 0); F.tone(1175, 0.5, 'sine', 0.03, 0, 0.12) } },
            zone(c) { F.spr('c_lotus', c.x, c.y, c.dur, { s: F.S('c_lotus', c.R) * 1.05, loop: 8, g: 1, fade: 2, al: 0.9 }) }
        }
        // 聖靈降臨：光翼與貼身光環；光束不斷落下；天啟之光
        SKIN.advent = {
            ult(c) { F.sfx('heavy-slash', 0.4, 0, 0.9); for (const [f, d] of [[523, 0], [659, 0.1], [784, 0.2], [1047, 0.32], [1319, 0.46]]) F.tone(f, 1, 'sine', 0.06, 0, d) },
            buff(c) {
                const p = c.me
                F.spr('c_wings', p.x, p.y - 34, c.dur + 0.3, { s: 1.1, loop: 10, at: p, oy: -34, g: 1, fade: 2, al: 0.9 })
                F.spr('c_hymn', p.x, p.y + 4, Math.min(6, c.dur + 0.3), { s: F.S('c_hymn', 60) * 1.05, loop: 14, g: 1, at: p, oy: 4, fade: 2, al: 0.7 })
            },
            cast(c) {
                if (!c.sub) return
                const x = c.x, y = c.y, R = c.R
                if (c.type === 'blast') after(Math.max(0, c.wind - 0.22), () => F.spr('c_angel', x, y + 2, 0.6, { s: 0.6 * R / 60 })) // 光束：落下 0.22 秒後命中
                else if (c.type === 'ring') { F.spr('c_angel', x, y + 2, c.wind + 0.3, { s: 1.2, at: c.me, oy: 2 }); F.tone(523, 0.5, 'sine', 0.05, 520) }
            },
            boom(c) {
                if (c.type === 'ring') {
                    F.spr('c_judg', c.x, c.y, 0.65, { s: F.S('c_judg', c.R) * 1.08 })
                    F.sfx('monster-landing', 0.8, 0, 0.6); F.sfx('heavy-slash', 0.8, 0, 0.6); F.tone(60, 0.9, 'sawtooth', 0.08, 60); for (const [f, d] of [[1047, 0], [1319, 0.06], [1568, 0.12], [2093, 0.2]]) F.tone(f, 0.9, 'sine', 0.05, 0, d)
                } else F.tone(1568 + Math.random() * 400, 0.12, 'sine', 0.025, -500)
            }
        }
    }
    // 弓手／神射手／血弓使：PVP 沿用 PVE 的技能表現（對照 scratchpad/fx-archer.md）
    // AX：只給畫面用的暫存（殘影的位置、天弓開始的時間），以 side 為鍵；不影響戰鬥
    const AX = {}
    const acMz = (f, a) => [f.x + Math.cos(a) * 16, f.y - 32 + Math.sin(a) * 8] // 出箭點（同 PVE acMz）

    // ───────── 弓手 ─────────
    // 獵風長弓：一般的箭
    SKIN.bow = {
        cast(c) { twang() },
        shot(c, s) { s.arrow('arrow') }
    }
    // 多重箭：扇形齊射
    SKIN.multi = {
        cast(c) { twang(1.3) },
        shot(c, s) { s.arrow('arrow') }
    }
    // 箭雨：地面範圍＋一支支落下的箭（PVE 的 rain 特效）
    SKIN.rain = {
        cast(c) { twang(0.8); F.tone(700, 0.4, 'sine', 0.04, -300, 0.05) },
        zone(c) {
            push({ type: 'rain', x: c.x, y: c.y, R: c.R, t: 0, life: c.dur, seed: Math.abs((c.x * 7 + c.y * 13) | 0) % 99 })
            for (let i = 0; 0.2 + i * 0.4 < c.dur - 0.2 && i < 10; i++) after(0.2 + i * 0.4, () => F.tone(1500, 0.04, 'triangle', 0.012, -700))
        }
    }
    // 爆裂箭：火藥箭 → 爆炸＋金色光環
    SKIN.bomb = {
        cast(c) { twang(1.2) },
        shot(c, s) { s.arrow('farrow', { r: 10 }) },
        boom(c) {
            F.spr('explosion', c.x, c.y - 8, 0.45, { s: c.R / 30 }); push({ type: 'ring', x: c.x, y: c.y - 4, R: c.R, t: 0, life: 0.28, s: 1, g: 1 })
            F.tone(100, 0.3, 'sawtooth', 0.09, -50); F.sfx('monster-landing', 0.3, 0.12)
        }
    }
    // 貫穿狙擊：蓄力的瞄準線 → 金白色箭痕
    SKIN.snipe = {
        cast(c) {
            push({ type: 'aim', x: c.me.x, y: c.me.y - 30, at: c.me, oy: -30, a: c.a, len: c.R, t: 0, life: Math.max(0.05, c.wind) })
            F.tone(600, Math.max(0.05, c.wind), 'sine', 0.04, 900)
        },
        hit(c) {
            push({ type: 'snipe', x: c.x, y: c.y - 30, a: c.a, len: c.R, wid: c.w, t: 0, life: 0.35 })
            twang(2); F.sfx('heavy-slash', 0.5, 0, 1.6)
        }
    }
    // 寒霜箭：冰箭 → 命中處的冰晶（PVP 沒有範圍爆開：冰晶只包住命中點）
    SKIN.frost = {
        cast(c) { twang(1.1) },
        shot(c, s) { s.arrow('iarrow', { r: 10 }) },
        end(c) {
            const R = 30, y = c.y + 26
            for (let i = 0; i < 3; i++) F.spr('crystal', c.x + Math.cos(i * 2.1) * R * 0.4, y + 6 + Math.sin(i * 2.1) * R * 0.28, 0.8, { s: 1.5, f1: 30 })
            push({ type: 'ring', x: c.x, y: y - 4, R, t: 0, life: 0.32, s: 1, g: 2 })
            F.tone(1700, 0.2, 'triangle', 0.05, -1000)
        }
    }
    // 旋風箭：緩慢前進的旋風（PVE 的 gale 投射物，大小＝實際判定半徑）
    SKIN.gale = {
        cast(c) { twang(0.9); F.tone(300, 0.6, 'sine', 0.05, 300) },
        shot(c, s) { s.arrow('gale', { r: s.r }) }
    }
    // 箭雨風暴：開場的綠色光環＋連續速射
    SKIN.arrowStorm = {
        ult(c) {
            push({ type: 'ring', x: c.me.x, y: c.me.y - 6, at: c.me, oy: -6, R: 150, t: 0, life: 0.5, s: 1, g: 3 })
            F.tone(500, 0.4, 'triangle', 0.08, 700); F.tone(1000, 0.5, 'sine', 0.05, 600, 0.08)
        },
        cast(c) { if (c.sub) twang(0.5) },
        shot(c, s) { s.arrow('arrow') }
    }

    // ───────── 神射手 ─────────
    // 鷹眼速射：光箭；每第 6 發是穿心箭（槍口閃光＋大箭）
    SKIN.sbow = {
        cast(c) {
            twang(c.strong ? 1.3 : 0.55)
            if (c.strong) { const [x0, y0] = acMz(c.me, c.a); F.spr('s_shot', x0, y0, 0.25, { s: 1, a: c.a }) }
        },
        shot(c, s) {
            const heart = c.strong === undefined ? c.n % 6 === 0 : c.strong
            s.fly(heart ? 's_pierce' : 's_arrow', { s: 1, loop: 14 })
        },
        struck(c) { F.spr(c.crit ? 's_crit' : 's_hit', c.foe.x, c.foe.y - 26, c.crit ? 0.45 : 0.3, { s: 0.75 }) }
    }
    // 跳彈射擊：光彈
    SKIN.sric = {
        cast(c) {
            const [x0, y0] = acMz(c.me, c.a); F.spr('s_shot', x0, y0, 0.2, { s: 0.8, a: c.a })
            twang(0.9); F.tone(1600, 0.08, 'square', 0.02, -500)
        },
        shot(c, s) { s.fly('s_ric', { s: 1.5, loop: 18 }) },
        struck(c) { F.spr(c.crit ? 's_crit' : 's_hit', c.foe.x, c.foe.y - 26, 0.3, { s: c.crit ? 0.6 : 0.8 }); F.tone(1800, 0.05, 'triangle', 0.025, -600) }
    }
    // 追獵鷹羽：從身後灑出、轉向追蹤的鷹羽
    SKIN.sseek = {
        cast(c) { F.tone(1200, 0.25, 'triangle', 0.04, 600); F.tone(2400, 0.15, 'sine', 0.02, -800, 0.05) },
        shot(c, s) { s.fly('s_feather', { s: 1, loop: 14 }) }
    }
    // 殘影連射：身旁兩個殘影（光柱是特效；半透明分身由 CLSFX 畫）。PVP 的箭從本體射出，所以殘影跟著本體移動
    SKIN.sphantom = {
        buff(c) {
            const f = c.me, fa = Math.atan2(f.uy, f.ux), ps = []
            for (let i = 0; i < 2; i++) {
                const a = fa + Math.PI / 2 + i * Math.PI, ox = Math.cos(a) * 56, oy = Math.sin(a) * 36
                ps.push([ox, oy])
                F.spr('s_hit', f.x + ox, f.y + oy - 30, 0.3, { s: 1.4 })
                F.spr('s_phantom', f.x + ox, f.y + oy, c.dur, { s: 1, loop: 10, fade: 2, al: 0.9, at: f, ox, oy })
            }
            AX['ph' + f.side] = { t0: c.t, dur: c.dur, ps, shot: -9 }
            after(c.dur, () => { for (const [ox, oy] of ps) F.spr('s_hit', f.x + ox, f.y + oy - 30, 0.35, { s: 1.6 }) })
            F.tone(900, 0.3, 'sine', 0.05, 900); F.tone(1800, 0.2, 'triangle', 0.03, -400, 0.1)
        },
        cast(c) { if (c.sub) twang(0.55) },
        shot(c, s) { const q = AX['ph' + c.me.side]; if (q) q.shot = c.t; s.fly('s_arrow', { s: 1, loop: 14 }) },
        struck(c) { F.spr(c.crit ? 's_crit' : 's_hit', c.foe.x, c.foe.y - 26, 0.3, { s: c.crit ? 0.45 : 0.75 }) }
    }
    // 致命狙殺：鎖定準星 → 槍口閃光＋穿心箭 → 暴擊火花
    SKIN.sdead = {
        cast(c) {
            const w = Math.max(0.05, c.wind)
            F.spr('s_lock', c.foe.x, c.foe.y - 26, w + 0.2, { s: 0.75, hold: w, f1: 11, at: c.foe, oy: -26 })
            F.tone(500, w, 'sine', 0.04, 1100)
        },
        hit(c) {
            const [x0, y0] = acMz(c.me, c.a), sp = 1700
            F.spr('s_shot', x0, y0, 0.22, { s: 1.1, a: c.a })
            F.spr('s_pierce', x0, y0, c.R / sp, { s: 1.2, loop: 20, a: c.a, vx: Math.cos(c.a) * sp, vy: Math.sin(c.a) * sp })
            twang(1.6)
        },
        struck(c) { F.spr('s_crit', c.foe.x, c.foe.y - 26, 0.5, { s: 0.9 }) }
    }
    // 天弓・流星：身後的天弓（CLSFX：要跟著朝向翻轉）＋腳下光環；流星落下；收招「流星貫日」
    SKIN.starfall = {
        ult(c) {
            F.sfx('heavy-slash', 0.5, 0, 1.4); for (const [f, d] of [[784, 0], [988, 0.07], [1175, 0.14], [1568, 0.24]]) F.tone(f, 0.8, 'triangle', 0.05, 0, d); F.tone(2400, 0.6, 'sine', 0.03, -1200, 0.2)
        },
        buff(c) {
            AX['bow' + c.me.side] = { t0: c.t, dur: c.dur }
            F.spr('s_aura', c.me.x, c.me.y, c.dur + 0.3, { s: 1.1, loop: 12, at: c.me, g: 1, fade: 2 })
        },
        cast(c) {
            if (!c.sub) return
            if (c.type === 'blast') { // 一顆流星：落地前 0.3 秒出現在落點上空（PVE 的流星圖只給 vy：不會移動）
                const x = c.x, y = c.y, fall = 0.3
                after(Math.max(0, c.wind - fall), () => F.spr('s_meteor', x, y - 260, fall, { s: 1, loop: 18, vy: 260 / fall }))
            } else if (c.type === 'beam') { // 流星貫日：光束在命中前 0.28 秒射出
                const a = c.a, R = c.R, w = c.w, me = c.me
                F.tone(400, 0.5, 'sine', 0.06, 1600)
                after(Math.max(0, c.wind - 0.28), () => { const [x0, y0] = acMz(me, a); F.spr('s_final', x0, y0, 1.0, { s: R / (420 - 34), sy: 1.25 * w / 46, a, al: 0.95 }) })
            }
        },
        hit(c) {
            if (!c.sub || c.type !== 'beam') return
            const [x0, y0] = acMz(c.me, c.a), ca = Math.cos(c.a), sa = Math.sin(c.a), len = c.R, r = 70 * c.w / 46
            for (let i = 1; i <= 5; i++) { const x = x0 + ca * len * i / 5.5, y = y0 + 32 + sa * len * i / 5.5; after(i * 0.06, () => F.spr('s_star', x, y, 0.5, { s: F.S('s_star', r) })) }
            F.sfx('heavy-slash', 1, 0, 1.6); F.tone(60, 0.8, 'sawtooth', 0.1, 40); F.tone(2093, 0.8, 'sine', 0.05, -1400)
        },
        boom(c) {
            F.spr('s_star', c.x, c.y, 0.5, { s: F.S('s_star', c.R) * 1.1 })
            F.tone(1600, 0.08, 'triangle', 0.025, -1000)
        }
    }
    CLSFX.sharpshooter = {
        under(f, t) {
            if (f.dead) return
            // 天弓：浮現（前 0.45 秒播第 1–4 幀）之後循環，跟著朝向左右翻轉；畫在角色後面
            const B = AX['bow' + f.side], rem = on(f, 'starfall')
            if (B && rem > 0 && t >= B.t0) {
                const el = t - B.t0, d = f.dir & 7, L = d >= 1 && d <= 3 ? 1 : d >= 5 ? 0 : B.L || 0; B.L = L
                const fr = el < 0.45 ? Math.min(1, el / 0.45) * 3.99 : (el * 10) % 12
                ctx.save(); ctx.globalAlpha = 0.92 * Math.min(1, rem / 0.3)
                F.draw('s_bow', fr, f.x, f.y - 64, 0.8, L ? -0.8 : 0.8, L ? Math.PI : 0)
                ctx.restore()
            }
            // 殘影：自己的角色圖，半透明＋加亮各畫一次（同 PVE drawSsPh）；殘影連射射出箭的瞬間播攻擊動作
            const q = AX['ph' + f.side], pr = on(f, 'sphantom')
            if (q && pr > 0 && t >= q.t0) {
                const spr = E.sprOf(f.cls, f.skin), at = 0.3 - (t - q.shot), act = at > 0 ? 'attack' : 'idle', n = E.nfOf(spr, act); if (!n) return
                const fade = Math.min(1, (t - q.t0) * 5, pr * 3), fr = act === 'attack' ? Math.min(n - 1, Math.floor((1 - at / 0.3) * n)) : Math.floor(t * 8) % n
                ctx.save()
                for (const [ox, oy] of q.ps) {
                    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 0.42 * fade; E.drawSpr(spr, act, f.dir & 7, fr, f.x + ox, f.y + oy)
                    ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.22 * fade; E.drawSpr(spr, act, f.dir & 7, fr, f.x + ox, f.y + oy)
                }
                ctx.restore()
            }
        }
    }

    // ───────── 血弓使 ─────────
    // 血棘箭：血箭＋拖尾；每第 4 發是血噬箭（粗拖尾、滴血）
    SKIN.bbow = {
        cast(c) { twang(c.strong ? 1.2 : 0.7); if (c.strong) F.tone(160, 0.2, 'sawtooth', 0.05, -80) },
        shot(c, s) {
            const big = c.strong === undefined ? c.n % 4 === 0 : c.strong
            if (big) s.fly('b_big', { s: 1.15, loop: 14, tr: 2 }); else s.fly('b_arrow', { s: 1, loop: 14, tr: 1 })
        },
        struck(c) { F.spr('b_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.7 }) }
    }
    // 萬棘歸心：從對手身上拔出血棘 → 血槍甩回來 → 吸回體內
    SKIN.brecall = {
        hit(c) { F.sfx('heavy-slash', 0.3, 0, 1.8); F.tone(180, 0.35, 'sawtooth', 0.05, 260); F.tone(900, 0.2, 'triangle', 0.03, -500, 0.1) },
        struck(c) {
            const me = c.me, ex = c.foe.x, ey = c.foe.y - 26
            F.spr('b_rip', ex, ey, 0.45, { s: 0.75 })
            for (let i = 0; i < 3; i++) after(i * 0.012, () => {
                const x = ex + rnd(-6, 6), y = ey + rnd(-6, 6), a = Math.atan2(me.y - 30 - y, me.x - x), d = Math.hypot(me.x - x, me.y - 30 - y), sp = 1000
                F.spr('b_lance', x, y, Math.max(0.08, d / sp), { s: rnd(0.85, 1.1), loop: 14, a, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp })
            })
            after(0.32, () => {
                if (me.dead) return
                F.spr('b_absorb', me.x, me.y - 30, 0.6, { s: 0.6 + 0.35 * 0.8, at: me, oy: -30 })
                F.tone(90, 0.35, 'sine', 0.09, -40); F.tone(320, 0.25, 'triangle', 0.03, -200, 0.05)
            })
        }
    }
    // 血祭連射：付出生命（血柱）＋腳下血陣 → 連射追蹤的血箭
    SKIN.bsac = {
        cast(c) {
            if (c.sub) return
            F.spr('b_sigil', c.me.x, c.me.y, 0.9, { s: 0.9, g: 1, at: c.me, fade: 1 })
            F.spr('b_pay', c.me.x, c.me.y, 0.8, { s: 0.75 + 0.24, at: c.me, g: 1 }); F.tone(62, 0.3, 'sawtooth', 0.06, -20)
            F.tone(110, 0.5, 'sawtooth', 0.06, 120); F.tone(440, 0.3, 'triangle', 0.03, -200, 0.1)
        },
        shot(c, s) { s.fly('b_arrow', { s: 1, loop: 14, tr: 1 }); if (c.n % 3 === 1) twang(0.35) },
        struck(c) { F.spr('b_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.7 }) }
    }
    // 血縛之鏈：血鉤飛向對手 → 鉤住＋血之鎖鏈（4 秒：和 PVP 的持續傷害同長）
    SKIN.bchain = {
        cast(c) {
            const [x0, y0] = acMz(c.me, c.a), dx = c.foe.x - x0, dy = c.foe.y - 26 - y0, d = Math.hypot(dx, dy) || 1, a = Math.atan2(dy, dx), w = Math.max(0.08, c.wind), sp = d / w
            F.spr('b_big', x0, y0, w, { s: 0.8, loop: 16, a, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp })
            twang(1.3)
        },
        struck(c) {
            const me = c.me, foe = c.foe, dur = 4
            F.spr('b_hook', foe.x, foe.y - 26, 0.5, { s: 0.9 })
            push({ type: 'btether', x: me.x, y: me.y - 30, at: me, oy: -30, to: foe, a: Math.atan2(foe.y - 26 - (me.y - 30), foe.x - me.x), len: Math.hypot(foe.x - me.x, foe.y - 26 - (me.y - 30)), t: 0, life: dur, g: 0 })
            for (let i = 1; i <= 7; i++) after(i * 0.5, () => { if (!foe.dead && !me.dead) F.spr('b_hit', foe.x, foe.y - 26, 0.3, { s: 0.6 }) })
            F.tone(140, 0.4, 'sawtooth', 0.05, 80); F.tone(600, 0.2, 'triangle', 0.03, -300)
        }
    }
    // 緋紅彗星：付出生命＋蓄力 → 血之彗星貫穿直線
    SKIN.bcomet = {
        cast(c) {
            const w = Math.max(0.05, c.wind)
            F.spr('b_charge', c.me.x, c.me.y - 30, w + 0.1, { s: 0.75, at: c.me, oy: -30 })
            F.spr('b_pay', c.me.x, c.me.y, 0.8, { s: 0.75 + 0.4, at: c.me, g: 1 })
            F.tone(70, w, 'sawtooth', 0.06, 200); F.tone(62, 0.3, 'sawtooth', 0.06, -20)
        },
        hit(c) {
            const [x0, y0] = acMz(c.me, c.a), ca = Math.cos(c.a), sa = Math.sin(c.a), sp = 1500
            F.spr('b_comet', x0, y0, c.R / sp, { s: Math.max(1, c.w / 34), loop: 14, a: c.a, fy: ca < 0 ? 1 : 0, vx: ca * sp, vy: sa * sp })
            F.sfx('heavy-slash', 0.7, 0, 0.8); F.tone(90, 0.6, 'sawtooth', 0.09, 60)
        },
        struck(c) { F.spr('b_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 1.1 }) }
    }
    // 血獄天穹：血月、血柱、天穹、荊棘血環；血雨不斷落下；收招「萬棘血葬」
    SKIN.crimson = {
        ult(c) {
            const me = c.me
            F.spr('b_absorb', me.x, me.y - 30, 0.6, { s: 0.6 + 0.35 * 1.5, at: me, oy: -30 })
            F.tone(90, 0.35, 'sine', 0.09, -40); F.tone(320, 0.25, 'triangle', 0.03, -200, 0.05)
            for (const d of [0, 0.24, 0.9, 1.14]) F.tone(46, 0.16, 'sine', 0.16, -8, d) // 心跳
            F.sfx('heavy-slash', 0.6, 0, 0.6); F.tone(55, 1.2, 'sawtooth', 0.1, 40); for (const [f, d] of [[220, 0], [207, 0.12], [185, 0.24]]) F.tone(f, 0.9, 'sawtooth', 0.04, -30, d)
        },
        buff(c) {
            const me = c.me, L = c.dur + 0.3
            F.spr('b_moon', me.x, me.y - 225, L, { s: 0.9, at: me, oy: -225, fade: 2, loop: 8, ls: 5, ld: 0.6 })
            F.spr('b_pillar', me.x, me.y, L, { s: 1, loop: 12, at: me, fade: 2, g: 1, al: 0.9 })
            F.spr('b_sky', me.x, me.y - 150, L, { s: 0.95, at: me, oy: -150, fade: 2, al: 0.9 })
            F.spr('b_aura', me.x, me.y, L, { s: 1.1, loop: 12, at: me, fade: 2, g: 1 })
        },
        cast(c) {
            if (!c.sub) return
            if (c.type === 'blast') { // 一滴血雨：落地前 0.25 秒出現（PVE 只給 vy：不會移動），另加一滴只有畫面的血雨
                const x = c.x, y = c.y, fall = 0.25, me = c.me
                after(Math.max(0, c.wind - fall), () => F.spr('b_rain', x, y - 220, fall, { s: 1, loop: 18, vy: 220 / fall }))
                const x2 = me.x + rnd(-430, 430), y2 = me.y + rnd(-250, 270)
                F.spr('b_rain', x2, y2 - 220, fall, { s: 0.75, loop: 18, vy: 220 / fall, al: 0.8 })
                after(fall, () => F.spr('b_splash', x2, y2, 0.45, { s: 0.75, al: 0.85 }))
            } else F.tone(110, 0.5, 'sawtooth', 0.06, -60) // 萬棘血葬的起手
        },
        boom(c) { F.spr('b_splash', c.x, c.y, 0.5, { s: c.R / 34 }) },
        hit(c) { // 萬棘血葬：對手身上的血棘引爆 → 血槍飛回 → 吸回體內
            if (!c.sub || c.type !== 'zap') return
            const me = c.me, foe = c.foe, x = foe.x, y = foe.y - 30
            F.spr('b_final', foe.x, foe.y, 0.8, { s: 0.75 })
            after(0.08, () => { const a = Math.atan2(me.y - 30 - y, me.x - x), d = Math.hypot(me.x - x, me.y - 30 - y), sp = 1000; F.spr('b_lance', x, y, Math.max(0.08, d / sp), { s: 1, loop: 14, a, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp }) })
            after(0.4, () => { if (!me.dead) F.spr('b_absorb', me.x, me.y - 30, 0.6, { s: 0.6 + 0.35 * 1.6, at: me, oy: -30 }) })
            F.sfx('monster-landing', 1, 0, 0.5); F.tone(40, 1, 'sawtooth', 0.13, 30)
        },
        struck(c) { F.spr('b_hit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.8 }) }
    }
    // 武士／劍豪／修羅：沿用 PVE 的特效（game.js swordsmanWeapons／ks*／as*）
    const SW_N = {} // 每位鬥士每招的出手次數（左右交錯、連段音高）
    const swN = (c, k) => { const id = c.me.side + ':' + (k || c.k); return (SW_N[id] = (SW_N[id] | 0) + 1) - 1 }
    const swSet = (c, k, v) => { SW_N[c.me.side + ':' + k] = v }
    const SW_GH = {} // 劍豪空蟬的殘像 { side: { x, y, dir, t0, end } }
    const swSpr = (c) => E.sprOf(c.me.cls, c.me.skin)
    const swRes = (f) => f.res ?? (f.cls === 'kensei' ? f.eye : f.intent) ?? 0 // 心眼／殺氣

    // ── 武士
    SKIN.blade = { // 疾風劍：細長的月牙劍光（緋紅／銀白交錯）
        hit(c) {
            const i = swN(c) & 1
            push({ type: 'cut', x: c.x, y: c.y - 22, a: c.a, R: c.R, arc: c.ha * 2, g: i, t: 0, life: 0.17 })
            F.sfx('sword-fight', 0.32, 0, 1.25 + i * 0.12)
        },
        struck(c) { push({ type: 'puff', x: c.foe.x, y: c.foe.y - 26, t: 0, life: 0.16, c: '#dff2ff' }) }
    }
    SKIN.wave = { // 月牙劍氣
        shot(c, s) { s.arrow('wave', { r: s.r }); F.sfx('sword-fight', 0.45, 0, 0.9); F.tone(1300, 0.18, 'triangle', 0.04, -800) }
    }
    SKIN.thrust = { // 瞬影突刺：沿路徑的殘光與殘影
        hit(c) {
            push({ type: 'dline', x: c.x, y: c.y, a: c.a, len: c.R, wid: c.w * 2, g: c.me.dir, spr: swSpr(c), t: 0, life: 0.34 })
            F.sfx('sword-fight', 0.5, 0, 1.5); F.tone(2000, 0.1, 'sine', 0.03, -1200)
        }
    }
    SKIN.iai = { // 居合斬：收縮的光環蓄力 → 一閃
        cast(c) {
            if (c.wind > 0) { push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R, t: 0, life: c.wind, s: -1, g: 1, at: c.me, oy: -8 }); F.tone(400, c.wind, 'sine', 0.05, 1200) }
        },
        hit(c) {
            push({ type: 'iai', x: c.x, y: c.y - 20, R: c.R, a: c.a + Math.PI / 2, t: 0, life: 0.32, clip: { x: c.x, y: c.y - 20, a: c.a, ha: c.ha + 0.1, R: c.R * 1.3 } }) // 圖是整圈：裁成實際的扇形
            push({ type: 'cut', x: c.x, y: c.y - 22, a: c.a, R: c.R, arc: c.ha * 2, g: 1, t: 0, life: 0.2 }) // 實際命中的扇形
            F.sfx('heavy-slash', 0.8, 0, 1.3); F.tone(2400, 0.15, 'sine', 0.05, -1600)
        }
    }
    SKIN.parry = { // 見切：架式（CLSFX 畫身邊的刀光）→ 反擊
        buff(c) { push({ type: 'ring', x: c.me.x, y: c.me.y - 10, R: 60, t: 0, life: 0.35, s: -1, g: 0, at: c.me, oy: -10 }); F.tone(1200, 0.15, 'sine', 0.05, 500) },
        hit(c) {
            if (!c.sub) return
            push({ type: 'iai', x: c.x, y: c.y - 20, R: c.R, a: rnd(-0.4, 0.4), t: 0, life: 0.3 }); push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R, t: 0, life: 0.3, s: 1, g: 0 })
            for (let i = 0; i < 3; i++) push({ type: 'puff', x: c.x + rnd(-14, 14), y: c.y - 30 + rnd(-10, 10), t: 0, life: 0.2, c: i ? '#fff4c8' : '#dff2ff' })
            F.tone(2600, 0.07, 'square', 0.05, -500); F.tone(3600, 0.05, 'sine', 0.04, -900, 0.03)
            F.sfx('sword-fight', 0.8, 0, 0.8); F.tone(1800, 0.12, 'triangle', 0.07, -900)
        }
    }
    SKIN.dance = { // 劍舞：環繞的靈劍由 CLSFX 畫
        buff(c) { push({ type: 'ring', x: c.me.x, y: c.me.y - 8, R: 80, t: 0, life: 0.4, s: 1, g: 4, at: c.me, oy: -8 }); F.tone(880, 0.25, 'triangle', 0.06, 400) }
    }
    SKIN.sever = { // 斷空斬：十字斬（傷害前 0.12 秒出現）
        cast(c) { after(Math.max(0, c.wind - 0.12), () => push({ type: 'xslash', x: c.me.x, y: c.me.y - 16, R: c.R, t: 0, life: 0.42, at: c.me, oy: -16 })) },
        boom(c) { F.sfx('heavy-slash', 0.9, 0, 1.15) }
    }
    SKIN.bladeStorm = { // 千刃亂舞：收縮光環 → 殘影連斬 → 十字斬收招
        ult(c) {
            push({ type: 'ring', x: c.me.x, y: c.me.y - 6, R: 260, t: 0, life: 0.45, s: -1, g: 4, at: c.me, oy: -6 })
            F.sfx('heavy-slash', 0.8, 0, 1.4); F.tone(900, 0.3, 'sawtooth', 0.05, -600)
        },
        struck(c) {
            if (!(on(c.me, 'bladeStorm') > 0)) return
            const a = rnd(0, TAU), t = c.foe
            push({ type: 'cut', x: t.x, y: t.y - 26, a, R: 54, arc: 2.6, g: (Math.random() * 2) | 0, t: 0, life: 0.16 })
            push({ type: 'ghost', x: t.x - Math.cos(a) * 26, y: t.y - Math.sin(a) * 14, g: c.me.dir, spr: swSpr(c), t: 0, life: 0.2 })
            F.sfx('sword-fight', 0.22, 0.05, 1.7)
        },
        boom(c) {
            if (!c.sub) return
            push({ type: 'xslash', x: c.x, y: c.y - 20, R: c.R, t: 0, life: 0.42 }); push({ type: 'ring', x: c.x, y: c.y - 8, R: c.R * 1.05, t: 0, life: 0.4, s: 1, g: 4 })
            F.sfx('heavy-slash', 1, 0)
        }
    }

    // ── 劍豪
    const ksHit = (c) => { const cr = c.crit ? 1 : 0; F.spr(cr ? 'k_crit' : 'k_hit', c.foe.x + rnd(-6, 6), c.foe.y - 26, cr ? 0.32 : 0.24, { s: cr ? 0.6 : 0.85, nc: 1 }) }
    SKIN.kblade = { // 流光三連：左右交錯的刀光，第三段斬出劍閃
        hit(c) {
            const st = swN(c) % 3
            F.spr('k_cut', c.x, c.y - 22, 0.22, { s: c.R / F.R('k_cut'), sy: c.R / F.R('k_cut'), a: c.a, fy: st === 1 ? 1 : 0 })
            F.sfx('sword-fight', 0.3, 0, 1.3 + st * 0.14)
        },
        shot(c, s) { s.fly('k_wave', { s: s.r / 18, loop: 14 }) },
        struck: ksHit
    }
    SKIN.kflow = { // 流水之構：腳下的架式領域＋反斬
        buff(c) {
            const R = c.R || 112
            F.spr('k_flow', c.me.x, c.me.y, c.dur + 0.25, { s: F.S('k_flow', R), loop: 12, at: c.me, g: 1, fade: 2, al: 0.9 })
            F.tone(700, 0.3, 'sine', 0.05, 500); F.tone(1400, 0.25, 'triangle', 0.025, -300, 0.05)
        },
        struck(c) {
            const m = c.me, a = Math.atan2(c.foe.y - 26 - (m.y - 22), c.foe.x - m.x), R = 112
            F.spr('k_cut', m.x, m.y - 22, 0.18, { s: R / F.R('k_cut'), sy: R / F.R('k_cut'), a, fy: Math.random() < 0.5 ? 1 : 0 })
            F.sfx('sword-fight', 0.25, 0.05, 1.6); ksHit(c)
        }
    }
    SKIN.kswallow = { // 燕返：燕形劍氣（去程與折返都是同一隻）
        shot(c, s) { s.fly('k_swallow', { s: s.r / 20, loop: 14 }); F.sfx('sword-fight', 0.5, 0, 1.6); F.tone(1800, 0.15, 'triangle', 0.04, 900) }
    }
    SKIN.kghost = { // 空蟬：殘像（CLSFX 畫）→ 爆斬
        cast(c) {
            F.spr('k_ghost', c.x, c.y, 0.5, { s: 1 })
            SW_GH[c.me.side] = { x: c.x, y: c.y, dir: c.me.dir, t0: c.t, end: c.t + c.wind }
            F.tone(600, 0.25, 'sine', 0.05, -200); F.tone(2400, 0.1, 'triangle', 0.03, 800, 0.05)
        },
        boom(c) {
            F.spr('k_ring', c.x, c.y - 6, 0.4, { s: F.S('k_ring', c.R) })
            F.sfx('heavy-slash', 0.8, 0, 1.35); F.tone(2200, 0.12, 'sine', 0.04, -1400)
        },
        struck(c) { if (c.crit) F.spr('k_crit', c.foe.x, c.foe.y - 26, 0.3, { s: 0.6, nc: 1 }) }
    }
    SKIN.kiron = { // 斬鐵：鎖定印記 → 一道斬線
        cast(c) {
            if (c.wind > 0) { F.spr('k_mark', c.foe.x, c.foe.y - 26, c.wind + 0.15, { s: 1, hold: c.wind, at: c.foe, oy: -26 }); F.tone(500, c.wind, 'sine', 0.04, 1200) }
        },
        hit(c) {
            F.spr('k_line', c.x + c.ux * c.R / 2, c.y - 22 + c.uy * c.R / 2, 0.45, { s: F.S('k_line', c.R / 2), sy: Math.max(1, c.w / 15), a: c.a, pr: 1 })
            F.sfx('heavy-slash', 0.9, 0, 1.5); F.tone(2600, 0.18, 'sine', 0.05, -1800); F.tone(90, 0.3, 'sawtooth', 0.06, 40)
        },
        struck(c) { F.spr('k_crit', c.foe.x, c.foe.y - 26, 0.35, { s: 0.7, nc: 1 }) }
    }
    SKIN.mushin = { // 無想劍域：劍域＋劍氣 → 「一閃」
        ult(c) {
            F.spr('k_burst', c.me.x, c.me.y, 0.5, { s: F.S('k_burst', 150), g: 1, pr: 1 })
            F.sfx('heavy-slash', 0.6, 0, 1.6); F.tone(523, 0.7, 'sine', 0.05, 0); F.tone(1046, 0.6, 'triangle', 0.04, 0, 0.08); F.tone(1568, 0.5, 'sine', 0.03, -200, 0.16)
        },
        buff(c) {
            F.spr('k_domain', c.me.x, c.me.y, c.dur + 0.3, { s: F.S('k_domain', 150), loop: 12, at: c.me, g: 1, fade: 2, al: 0.9, pr: 1 }) // 150＝斬落彈幕的範圍（clr）
            F.spr('k_aura', c.me.x, c.me.y, c.dur + 0.3, { s: 1, loop: 10, at: c.me, g: 1, fade: 2, pr: 1 })
        },
        cast(c) {
            if (!c.sub) return
            F.spr('k_txt_issen', c.x, c.y - 98, c.wind + 0.7, { s: 1, g: 1, pr: 1 }) // 寫出 → 一亮 → 停留 → 被斬開
            F.tone(220, 0.4, 'sine', 0.05, 600); F.tone(3200, 0.35, 'sine', 0.02, -2200, 0.1)
        },
        hit(c) {
            if (!c.sub) return
            F.spr('k_issen', c.x + c.ux * c.R / 2, c.y - 40 + c.uy * c.R / 2, 0.55, { s: F.S('k_issen', c.R / 2), sy: Math.max(1.2, c.w / 20), a: c.a, pr: 1 })
            F.sfx('heavy-slash', 1, 0, 1.25); F.tone(60, 0.7, 'sawtooth', 0.1, 30); F.tone(2093, 0.7, 'sine', 0.05, -1500)
        },
        struck(c) { F.spr('k_crit', c.foe.x, c.foe.y - 26, 0.35, { s: 0.7, nc: 1 }) }
    }

    // ── 修羅
    const asHit = (c, life, s) => { const cr = c.crit ? 1 : 0; F.spr(cr ? 'r_crit' : 'r_hit', c.foe.x + rnd(-6, 6), c.foe.y - 26, life || (cr ? 0.32 : 0.24), { s: s || (cr ? 0.6 : 0.85), nc: 1 }) }
    SKIN.rblade = { // 修羅亂斬：寬幅刀光左右交錯，每第 4 次是旋斬；無間修羅期間追加幻影斬
        hit(c) {
            const n = swN(c), k = c.R / F.R('r_cut')
            if (c.strong) { F.spr('r_spin', c.x, c.y - 16, 0.32, { s: F.S('r_spin', c.R), clip: { x: c.x, y: c.y - 16, a: c.a, ha: c.ha + 0.1, R: c.R * 1.3 } }); F.sfx('heavy-slash', 0.55, 0, 1.25) }
            else { F.spr('r_cut', c.x, c.y - 22, 0.22, { s: k, sy: k, a: c.a, fy: n & 1 }); F.sfx('sword-fight', 0.34, 0, 1.0 + (n % 2) * 0.12) }
            if (on(c.me, 'mugen') > 0) for (let i = 0; i < 2; i++) after(0.06 + i * 0.07, () => { if (!c.me.dead) F.spr('r_cut', c.me.x, c.me.y - 22, 0.22, { s: k, sy: k, a: c.a + rnd(-0.3, 0.3), fy: Math.random() < 0.5 ? 1 : 0, al: 0.7 }) })
        },
        struck(c) { asHit(c) }
    }
    SKIN.rroar = { // 破陣：怒吼震波
        boom(c) {
            F.spr('r_roar', c.x, c.y, 0.55, { s: F.S('r_roar', c.R), g: 1, pr: 1 })
            F.sfx('heavy-slash', 0.7, 0, 0.8); F.tone(80, 0.45, 'sawtooth', 0.1, -30); F.tone(160, 0.3, 'square', 0.04, -80)
        }
    }
    SKIN.rsix = { // 六道斬：五刀赤色斬擊＋第六刀十字斬
        cast(c) { if (!c.sub) swSet(c, 'rsix', 0) },
        hit(c) {
            const i = swN(c), k = c.R / F.R('r_six')
            if (i % 6 < 5) { F.spr('r_six', c.x, c.y - 22, 0.22, { s: k, sy: k, a: c.a + ((i & 1) ? 0.25 : -0.25), fy: i & 1 }); F.sfx('sword-fight', 0.35, 0, 1.1 + (i % 6) * 0.08) }
            else {
                F.spr('r_cross', c.x + c.ux * c.R * 0.55, c.y - 18 + c.uy * c.R * 0.55, 0.45, { s: F.S('r_cross', c.R * 0.6), pr: 1 })
                F.sfx('heavy-slash', 0.85, 0, 1.0); F.tone(70, 0.3, 'sawtooth', 0.07, 30)
            }
        },
        struck(c) { asHit(c) }
    }
    SKIN.rfield = { // 修羅場：腳下的血色領域，赤色斬擊落在場中的敵人身上
        zone(c) {
            F.spr('r_field', c.x, c.y, c.dur + 0.25, { s: F.S('r_field', c.R), loop: 12, g: 1, fade: 2, al: 0.9 })
            F.spr('r_crack', c.x, c.y, 0.6, { s: F.S('r_crack', c.R * 0.9), g: 1 }); F.tone(55, 0.6, 'sawtooth', 0.08, 20); F.sfx('heavy-slash', 0.5, 0, 0.7)
        },
        struck(c) { F.spr('r_six', c.foe.x, c.foe.y - 18, 0.22, { s: 0.7, a: rnd(0, TAU), nc: 1 }) }
    }
    SKIN.rdemon = { // 鬼神一刀：頭上的殺氣蓄力 → 巨刃劈下＋地裂
        cast(c) {
            if (c.wind > 0) { F.spr('r_kill', c.x, c.y - 40, c.wind, { s: 1.2, at: c.me, oy: -40 }); F.tone(90, c.wind, 'sawtooth', 0.06, 160) }
        },
        hit(c) {
            const x = c.x + c.ux * c.R * 0.6, y = c.y + c.uy * c.R * 0.6, R = c.R * 0.5
            F.spr('r_cleave', x, y, 0.55, { s: F.S('r_cleave', R) * 1.1, pr: 1 }); F.spr('r_crack', x, y, 0.7, { s: F.S('r_crack', R), g: 1 })
            F.sfx('heavy-slash', 1, 0, 0.7); F.tone(50, 0.6, 'sawtooth', 0.12, 20); F.tone(600, 0.15, 'square', 0.04, -400)
        },
        struck(c) { asHit(c, 0.3, 1) }
    }
    const AS_TXT = [['r_txt_0', -96, -116], ['r_txt_1', -33, -140], ['r_txt_2', 33, -140], ['r_txt_3', 96, -116]]
    SKIN.mugen = { // 無間修羅：「無・間・修・羅」→ 法相坐鎮 → 「滅」
        ult(c) {
            const m = c.me, x = m.x, y = m.y, T = 0.13 * 3 + 0.55
            AS_TXT.forEach(([k, dx, dy], i) => after(i * 0.13, () => {
                if (i % 2 === 0) F.spr('r_ink', x + dx, y + dy, 0.5, { s: 0.9, g: 1, nc: 1 })
                F.spr(k, x + dx, y + dy, T - i * 0.13, { s: 1, g: 1, pr: 1, f0: 0, f1: 5, hold: 0.42 }) // 寫出 → 停留
                F.tone(70 + i * 12, 0.3, 'sawtooth', 0.09, -20); F.tone(140 + i * 24, 0.15, 'square', 0.03, -60)
            }))
            after(T, () => { AS_TXT.forEach(([k, dx, dy]) => F.spr(k, x + dx, y + dy, 0.5, { s: 1, g: 1, pr: 1, f0: 6, f1: 11 })); F.sfx('heavy-slash', 0.8, 0, 0.9) }) // 四字碎裂
            F.spr('r_avup', x, y, 0.83, { s: 1.1, at: m, g: 1, al: 0.9, pr: 1 }) // 法相降臨
            F.tone(48, 0.9, 'sawtooth', 0.07, 30); F.tone(96, 0.7, 'square', 0.025, -40, 0.15)
        },
        buff(c) {
            const m = c.me, d = c.dur
            F.spr('r_aura', m.x, m.y, d + 0.3, { s: 1.1, loop: 10, at: m, g: 1, fade: 2, nc: 1 })
            after(0.81, () => { if (!m.dead) F.spr('r_avatar', m.x, m.y, Math.max(0.3, d - 0.81 + 0.05), { s: 1.1, loop: 8, at: m, g: 1, fade: 2, al: 0.85, pr: 1 }) }) // 持續的法相
        },
        cast(c) {
            if (!c.sub) return
            const m = c.me, B = Math.max(0.2, c.wind), MY = 100
            F.spr('r_avend', m.x, m.y, B * 1.23 / 0.85, { s: 1.1, at: m, g: 1, al: 0.9, pr: 1 }) // 法相怒目蓄勢 → 與「滅」的裂開同步砸下
            F.spr('r_txt_mie', m.x, m.y - MY, B, { s: 1, at: m, oy: -MY, g: 1, pr: 1, f0: 0, f1: 7, hold: B })
            F.spr('r_ink', m.x, m.y - MY, 0.6, { s: 1.6, at: m, oy: -MY, g: 1 })
            F.tone(40, B, 'sawtooth', 0.06, 50); F.tone(300, B, 'sine', 0.03, 900)
        },
        boom(c) {
            if (!c.sub) return
            F.spr('r_txt_mie', c.x, c.y - 100, 0.6, { s: 1, g: 1, pr: 1, f0: 8, f1: 13 })
            F.spr('r_slam', c.x, c.y, 0.6, { s: 1.2, g: 1, pr: 1 }); F.spr('r_burst', c.x, c.y, 0.7, { s: F.S('r_burst', c.R), g: 1, pr: 1 })
            F.sfx('heavy-slash', 1, 0, 0.6); F.tone(35, 0.9, 'sawtooth', 0.13, 15); F.tone(1200, 0.4, 'square', 0.03, -900)
        }
    }

    // ── 由狀態畫出來的部分（PVE 不是特效物件）
    const swParry = (f, t) => { // 見切架式：身邊的一圈刀光
        const n = on(f, 'parry') > 0 ? 1 : 0; if (!n || f.dead) return
        ctx.save(); ctx.strokeStyle = `rgba(143,233,255,${0.55 + Math.sin(t * 6) * 0.25})`; ctx.lineWidth = 2
        for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.ellipse(f.x, f.y - 26, 26 + i * 6, 34 + i * 6, 0, t * 3 + i * 2, t * 3 + i * 2 + 2.2); ctx.stroke() }
        ctx.restore()
    }
    const swDance = (f, t) => { // 劍舞：環繞角色的靈劍（2 把，半徑 80）
        const left = on(f, 'dance'); if (!(left > 0) || f.dead) return
        const n = 2, R = 80, A = t * 4.4
        ctx.save(); ctx.globalAlpha = Math.min(1, left * 2); ctx.imageSmoothingEnabled = true
        for (let i = 0; i < n; i++) { const an = A + (i / n) * TAU; E.glow('blade', f.x + Math.cos(an) * R, f.y - 26 + Math.sin(an) * R * 0.72, an + Math.PI / 2) }
        ctx.restore(); ctx.imageSmoothingEnabled = false
    }
    const swOver = (f, t) => { swParry(f, t); swDance(f, t) }
    CLSFX.swordsman = {
        alpha(f, t) { return on(f, 'bladeStorm') > 0 && !f.dead ? 0.35 + 0.3 * Math.abs(Math.sin(t * 40)) : 1 }, // 千刃亂舞：本體化為殘影（畫角色前套用的透明度）
        over: swOver
    }
    CLSFX.kensei = {
        under(f, t) { // 空蟬：半透明的本體殘像
            const q = SW_GH[f.side]; if (!q || f.dead || t < q.t0 || t >= q.end) return
            const spr = E.sprOf(f.cls, f.skin), fade = Math.min(1, (t - q.t0) * 6, (q.end - t) * 4), n = E.nfOf(spr, 'idle'), fr = Math.floor(t * 8) % n
            ctx.save()
            ctx.globalAlpha = 0.45 * fade; E.drawSpr(spr, 'idle', q.dir & 7, fr, q.x, q.y)
            ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.25 * fade * (0.7 + 0.3 * Math.sin(t * 9)); E.drawSpr(spr, 'idle', q.dir & 7, fr, q.x, q.y)
            ctx.restore()
        },
        over(f, t) {
            swOver(f, t)
            const n = swRes(f) | 0; if (!n || f.dead) return // 心眼
            for (let i = 0; i < n; i++) F.draw('k_eye', (t * 10 + i * 2) % 6, f.x + (i - (n - 1) / 2) * 13, f.y - 84 + Math.sin(t * 3 + i) * 1.5, 1)
        }
    }
    CLSFX.asura = {
        under(f, t) { // 殺氣的地面光（越高越濃）、餘燼、修羅相
            if (f.dead) return
            const k = Math.min(1, swRes(f) / 100)
            if (k > 0.02) {
                const a = Math.min(0.75, 0.1 + k * 0.5) * (0.8 + 0.2 * Math.sin(t * 7)), r = 30 + k * 20
                const g = ctx.createRadialGradient(f.x, f.y, 2, f.x, f.y, r); g.addColorStop(0, `rgba(255,60,40,${a})`); g.addColorStop(0.55, `rgba(150,10,20,${a * 0.65})`); g.addColorStop(1, 'rgba(40,0,6,0)')
                ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.42); ctx.translate(-f.x, -f.y); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, TAU); ctx.fill(); ctx.restore()
            }
            if (k >= 0.3) { const n = k >= 1 ? 4 : k >= 0.6 ? 3 : 2; for (let i = 0; i < n; i++) { const a = t * 1.6 + (i / n) * TAU; F.draw('r_wisp', (t * 10 + i * 2) % 6, f.x + Math.cos(a) * 22, f.y - 6 + Math.sin(a) * 8, 0.9) } }
            if (k >= 1 && !(on(f, 'mugen') > 0)) { ctx.save(); ctx.globalAlpha = 0.7; F.draw('r_aura', (t * 10) % 10, f.x, f.y, 0.95); ctx.restore() }
        },
        over: swOver
    }
    // ── 技能特效對應結束 ──
    function mkView(head, noRite) {
        const B = head.bal, V = { B, f: [], proj: new Map(), zones: new Map(), tele: [], fx: [], nums: [], t: 0, shake: 0, cam: { x: 0, y: 0, z: 1 }, flash: 0, ult: null, last: 0, floor: null, S: F ? F.mk() : null, pend: [] }
        for (const s of [head.a, head.d]) V.f.push({ name: s.n, cls: s.c, skin: s.sk || '', dy: s.dy || 0, lv: s.lv, rk: s.rk, maxHp: s.hp, hp: s.hp, hpLag: s.hp, en: 0, x: 0, y: 0, ux: 1, uy: 0, dir: 0, moving: false, dash: false, atk: false, dead: false, ult: false, slow: false, sh: false, at: Math.random() * 3, atkT: 0, hurtT: 0, deadT: 0, buffs: [], ghost: [], side: V.f.length, V, msh: false, mshAt: 0, elN: 0, el: [0, 0, 0], sk: '', skT: 0, skD: 1, skDir: 0 })
        V.f[0].x = -B.start || -215; V.f[1].x = B.start || 215
        if (F && F.soulSet) { F.soulNew(); [head.a, head.d].forEach((s, i) => { const f = V.f[i]; f.sm = { x: f.x, y: f.y, dir: 0, moving: false, atk: false, down: false }; if (typeof s.so === 'string' && /^[a-z0-9_]{1,16}$/.test(s.so)) { f.so = s.so; F.soulSet(f.sm, s.so, !noRite) } }) } // 魂魄附體：開場資料帶 sc 的場次才有 so
        for (const f of V.f) f.msh = P.bcOf(f.cls) === 'mage' // 法師系開場就帶魔力護盾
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
                if (!quiet) {
                    const sk = P.SK[e[2]], c = { me: f, foe: V.f[1 - e[1]], type: e[3], x: e[4], y: e[5], ux: o.ux, uy: o.uy, a: Math.atan2(o.uy, o.ux), R: e[8], w: e[10], ha: e[10] / 100, wind: e[9] / HZ, strong: !!e[11], sub: !!(sk && sk.t !== e[3]) }
                    skin(V, e[2], 'cast', c)
                    if (!c.sub && F && KSKMAP[e[2]]) { f.sk = KSKMAP[e[2]]; f.skD = Math.max(F.kskDur(f.sk), c.wind + 0.3); f.skT = f.skD; f.skDir = E.dirOf(o.ux, o.uy) } // 騎士的整套施法動作
                    if (sk && sk.self && !c.sub) { f.buffs.push({ k: e[2], end: V.t + sk.self.dur, col: o.col }); skin(V, e[2], 'buff', { me: f, foe: c.foe, dur: sk.self.dur }) } // 施放時附帶的自身強化（魔人化）：戰鬥核心沒有另外發事件
                    if (o.type === 'ring' || o.type === 'blast') { V.pend.push({ side: e[1], k: e[2], type: o.type, sub: c.sub, x: e[4], y: e[5] }); if (V.pend.length > 24) V.pend.shift() }
                    else if ((o.type === 'arc' || o.type === 'beam' || o.type === 'zap') && V.S && SKIN[e[2]] && SKIN[e[2]].hit) { // 出手的瞬間（連段每一下都放一次，方向和戰鬥核心一樣重新對準對手）
                        const src = c.sub ? null : sk, n = src && src.bn && o.type === 'arc' ? src.bn[0] : 1, iv = src && src.bn ? src.bn[1] : 0
                        for (let i = 0; i < n; i++) V.S.pending.push({ t: c.wind + i * iv, fn: () => { if (f.dead) return; const h = Object.assign({}, c, { x: f.x, y: f.y, i }); if (i && o.type === 'arc') { const dx = c.foe.x - f.x, dy = c.foe.y - f.y, d = Math.hypot(dx, dy) || 1; h.ux = dx / d; h.uy = dy / d; h.a = Math.atan2(dy, dx) } h.k = e[2]; h.t = V.S.t; STG = V.S; SKIN[e[2]].hit(h) } })
                    }
                }
                if (!quiet && e[9] >= 12 && o.type !== 'buff') { const nm = E.skName(e[2]); if (nm && performance.now() - (f.sayT || 0) > 600) { f.sayT = performance.now(); f.say = nm; f.sayAt = V.t } }
            } else if (k === EV.HIT) {
                const f = V.f[e[1]], crit = e[3] & 1, dot = e[3] & 2
                if (e[3] & 8) { if (!quiet && e[2] > 0) { const a = V.f[1 - e[1]], col = (F && F.soulCol && a.so && F.soulCol(a.so)) || '#cfa8ff'; num(V, f.x + 14, f.y - 16, String(e[2]), col, false); fx(V, { type: 'spark', x: f.x, y: f.y - 34, col, dur: 0.2, big: false }) } continue } // 靈魂追擊：魂魄配色的傷害數字（不另外播受擊）
                f.hurtT = 0.18
                if (!dot && e[4] === 'aorb') { const a = V.f[1 - e[1]]; a.elN = (a.elN + 1) % 3; f.el[a.elN === 1 ? 0 : a.elN === 2 ? 1 : 2] = V.t + (a.elN === 1 ? 2 : a.elN === 2 ? 1 : 0.8) } // 魔導士的元素輪替（和戰鬥核心同一個順序）：火＝灼燒 2 秒、冰＝緩速 1 秒、雷
                if (quiet) continue
                if (e[2] > 0) num(V, f.x, f.y, String(e[2]), crit ? '#ffe14a' : dot ? '#d8a0ff' : e[1] === 0 ? '#ff8a7a' : '#ffffff', crit)
                if (!dot) { if (!skin(V, e[4], 'struck', { me: V.f[1 - e[1]], foe: f, crit: !!crit, dmg: e[2] })) fx(V, { type: 'spark', x: f.x, y: f.y - 30, col: colOf(V, 1 - e[1], e[4]), dur: 0.22, big: crit }); if (crit) V.shake = Math.max(V.shake, 5) }
                if (!dot && F) { F.sfx('hit', 0.35, 0.07); if (e[1] === 0 && e[2] > 0) F.sfx('hurt-man', 0.5, 0.45) } // 和副本一樣的命中音效；自己被打中另有受擊聲
            } else if (k === EV.HEAL) { const f = V.f[e[1]]; if (!quiet) { num(V, f.x, f.y, '+' + e[2], '#8fe08a'); fx(V, { type: 'heal', x: f.x, y: f.y, dur: 0.5, side: e[1] }) } }
            else if (k === EV.PNEW) {
                const p = { id: e[1], side: e[2], k: e[3], x: e[4], y: e[5], vx: e[6], vy: e[7], r: e[8], col: colOf(V, e[2], e[3]), tr: [], px: e[4], py: e[5], vis: null, gen: false }, f = V.f[e[2]]
                V.proj.set(e[1], p); f.shotN = f.shotN || {}; const n = (f.shotN[e[3]] = (f.shotN[e[3]] | 0) + 1)
                if (!quiet) { // 投射物的外觀：副本的箭／法球／劍氣（G.shots）或飛行的特效圖；位置每一格跟著真正的投射物
                    const a = Math.atan2(e[7], e[6])
                    const sh = { x: e[4], y: e[5], vx: e[6], vy: e[7], a, r: e[8],
                        arrow(type, ex) { if (p.vis || !V.S) return; p.vis = Object.assign({ type, x: p.x, y: p.y - PY, vx: p.vx, vy: p.vy, r: p.r, t: 0, life: 99, hit: new Set(), nohit: 1, mir: 1 }, ex); V.S.shots.push(p.vis) },
                        fly(key, o) { if (p.vis) return; p.vis = F.spr(key, p.x, p.y - PY, 99, Object.assign({ s: 1, loop: 14, a, vx: p.vx, vy: p.vy }, o)); if (p.vis) p.vis.mir = 1 } }
                    if (!skin(V, e[3], 'shot', { me: f, foe: V.f[1 - e[2]], n }, sh) || !p.vis) p.gen = true
                }
            }
            else if (k === EV.PEND) { const p = V.proj.get(e[1]); if (p) { V.proj.delete(e[1]); if (p.vis) { if (p.vis.type === 'spr') p.vis.life = p.vis.t; else p.vis.gone = 1 } if (!quiet && !skin(V, p.k, 'end', { me: V.f[p.side], foe: V.f[1 - p.side], x: e[2], y: e[3] - PY }) && p.gen) fx(V, { type: 'spark', x: e[2], y: e[3], col: p.col, dur: 0.16 }) } }
            else if (k === EV.ZNEW) { V.zones.set(e[1], { side: e[2], k: e[3], x: e[4], y: e[5], R: e[6], t0: V.t, dur: e[7] / HZ, col: colOf(V, e[2], e[3]) }); if (!quiet) skin(V, e[3], 'zone', { me: V.f[e[2]], foe: V.f[1 - e[2]], x: e[4], y: e[5], R: e[6], dur: e[7] / HZ }) }
            else if (k === EV.ZEND) V.zones.delete(e[1])
            else if (k === EV.BUFF) { const f = V.f[e[1]]; f.buffs.push({ k: e[2], end: V.t + e[3] / HZ, col: colOf(V, e[1], e[2]) }); if (!quiet) { const nm = E.skName(e[2]); if (nm) { f.say = nm; f.sayAt = V.t } if (!skin(V, e[2], 'buff', { me: f, foe: V.f[1 - e[1]], dur: e[3] / HZ })) snd(440, 0.14, 'triangle', 0.04, 240) } }
            else if (k === EV.DODGE) { if (!quiet) { fx(V, { type: 'dodge', x: e[2], y: e[3], ux: e[4] / 1000, uy: e[5] / 1000, blink: e[6], dur: 0.3, side: e[1] }); if (e[6] || !F) snd(e[6] ? 1200 : 760, 0.09, 'sine', 0.045, e[6] ? -500 : 420); else F.sfx('roll', 0.5, 0.1) } }
            else if (k === EV.ULT) { if (!quiet) { V.ult = { side: e[1], name: E.skName(e[2]) || '', t: 0 }; V.flash = 0.35; V.shake = 9; if (!skin(V, e[2], 'ult', { me: V.f[e[1]], foe: V.f[1 - e[1]] })) { snd(110, 0.5, 'sawtooth', 0.07, 180); snd(660, 0.4, 'triangle', 0.06, 440, 0.08); snd(990, 0.5, 'sine', 0.05, 200, 0.2) } } }
            else if (k === EV.KO) { const f = V.f[e[1]]; f.dead = true; f.deadT = 0; if (!quiet) { V.shake = 12; V.flash = 0.5; V.slowmo = 1.1; snd(90, 0.7, 'sawtooth', 0.09, -50); snd(60, 0.9, 'square', 0.07, -20, 0.05); if (F) F.sfx('death-man', 0.9, 0) } }
            else if (k === EV.MISS) { if (!quiet) num(V, V.f[e[1]].x, V.f[e[1]].y, '閃避', '#9fe4ff') }
            else if (k === EV.POS) { const f = V.f[e[1]]; f.pp = { t: V.tk || 0, x: e[2], y: e[3] } }
            else if (k === EV.BLOCK && e[2] === 6) { const f = V.f[e[1]]; f.pdEnd = V.t + 3; if (!quiet) { num(V, f.x, f.y, BLK[6], '#7df9ff', true); fx(V, { type: 'heal', x: f.x, y: f.y, dur: 0.45, side: e[1] }); V.flash = Math.max(V.flash || 0, 0.12); snd(1320, 0.1, 'triangle', 0.06, 600); snd(1760, 0.16, 'sine', 0.05, 300, 0.07) } }
            else if (k === EV.BLOCK && e[2] === 3) { const f = V.f[e[1]]; f.msh = false; f.mshAt = V.t + 12; if (!quiet) { num(V, f.x, f.y, BLK[3] || '格擋', '#ffe2a0', true); snd(880, 0.08, 'square', 0.05, -200); if (F) { STG = V.S; F.use(V.S, () => push({ type: 'ring', x: f.x, y: f.y - 26, R: 46, life: 0.3, s: 1, g: 2 })) } } } // 法師的魔力護盾擋下一擊：12 秒後恢復
            else if (k === EV.BLOCK) { if (!quiet) { num(V, V.f[e[1]].x, V.f[e[1]].y, BLK[e[2]] || '格擋', '#ffe2a0', true); snd(880, 0.08, 'square', 0.05, -200) } }
            else if (k === EV.BOOM) { if (!quiet) {
                let pi = -1; for (let i = 0; i < V.pend.length; i++) if (V.pend[i].side === e[1] && V.pend[i].k === e[2]) { pi = i; break } // 這次爆開是哪一次施放（起手時記下來的）
                const pd = pi >= 0 ? V.pend.splice(pi, 1)[0] : null
                if (!skin(V, e[2], 'boom', { me: V.f[e[1]], foe: V.f[1 - e[1]], x: e[3], y: e[4], R: e[5], type: pd ? pd.type : 'ex', sub: pd ? pd.sub : false })) fx(V, { type: 'boom', x: e[3], y: e[4], R: e[5], col: colOf(V, e[1], e[2]), dur: 0.38 }); if (e[5] >= 80) { V.shake = Math.max(V.shake, 4); const now = performance.now(); if (now - sndT > 40) { sndT = now; snd(120, 0.22, 'sawtooth', 0.05, -70) } } } }
        }
    }
    function pose(f, x, y, ux, uy, fl, hp, en, res) { // res：職業資源（劍豪的心眼、修羅的殺氣、身上的血棘＋咒印）
        f.res = res | 0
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
            if (f.sm && f.sm.sk && V.S) { const m = f.sm; m.x = f.x; m.y = f.y; m.dir = f.dir & 7; m.moving = f.moving; m.atk = f.atkT > 0; m.down = f.dead; m.sov = !!f.ult; F.soulTick(V.S, m, dt) } // 靈體跟著主人：普攻時揮擊、能量技期間共鳴放大
        }
        for (let i = V.tele.length - 1; i >= 0; i--) { const o = V.tele[i]; o.t += dt; if (o.t >= o.dur + 0.2) V.tele.splice(i, 1) }
        for (let i = V.fx.length - 1; i >= 0; i--) { const o = V.fx[i]; o.t += dt; if (o.t >= o.dur) V.fx.splice(i, 1) }
        for (let i = V.nums.length - 1; i >= 0; i--) { const o = V.nums[i]; o.t += dt; if (o.t >= 0.9) V.nums.splice(i, 1) }
        for (const p of V.proj.values()) { p.tr.push(p.x, p.y); if (p.tr.length > 10) p.tr.splice(0, 2) }
        for (const f of V.f) { if (f.skT > 0) f.skT -= dt; if (!f.msh && f.mshAt && V.t >= f.mshAt && P.bcOf(f.cls) === 'mage') f.msh = true }
        if (F && V.S) {
            STG = V.S; F.step(V.S, dt)
            for (const p of V.proj.values()) { // 投射物的外觀跟著真正的位置與方向（追蹤彈會轉彎）
                const o = p.vis; if (!o) continue
                const dx = p.x - p.px, dy = p.y - p.py; if (dt > 0 && dx * dx + dy * dy > 0.04) { p.vx = dx / dt; p.vy = dy / dt } p.px = p.x; p.py = p.y
                o.x = p.x; o.y = p.y - PY
                if (o.type === 'spr') { o.a = Math.atan2(p.vy, p.vx); if (o.fy !== undefined) o.fy = p.vx < 0 ? 1 : 0; } o.vx = p.vx; o.vy = p.vy
            }
        }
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
        if (f.ult && !(SKIN[P.CLS[f.cls].ult] && F)) { const t = V.t; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(f.x, f.y - 10, 4, f.x, f.y - 10, 62 + Math.sin(t * 10) * 5); g.addColorStop(0, COL[f.cls] + 'aa'); g.addColorStop(1, COL[f.cls] + '00'); c.fillStyle = g; c.beginPath(); c.ellipse(f.x, f.y - 6, 64, 40, 0, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over' }
        for (const b of f.buffs) { if (F && SKIN[b.k]) continue; const k = (V.t * 1.4) % 1; c.strokeStyle = b.col; c.globalAlpha = 0.6 * (1 - k); c.lineWidth = 2.5; c.beginPath(); c.ellipse(f.x, f.y, 22 + k * 22, 9 + k * 9, 0, 0, TAU); c.stroke(); c.globalAlpha = 1 }
        clsfx(V, f, 'under')
        E.dyeSet(f.skin ? 0 : f.dy)
        for (const g of f.ghost) { c.globalAlpha = 0.32 * (1 - g.t / 0.22); E.drawSpr(spr, 'walk', g.dir, 0, g.x, g.y) }
        const cf = F && !f.dead && (CLSFX[f.cls] && CLSFX[f.cls].alpha ? CLSFX[f.cls] : CLSFX[P.bcOf(f.cls)] && CLSFX[P.bcOf(f.cls)].alpha && f.cls === P.bcOf(f.cls) ? CLSFX[P.bcOf(f.cls)] : null) // 千刃亂舞：身影忽隱忽現
        c.globalAlpha = (f.dash ? 0.6 : 1) * (cf ? cf.alpha(f, V.S.t) : 1)
        // 騎士：金身整個人染金；迴旋斬、烈火斬、超巨斬、金身強化用副本那套整身施法動作（只有騎士本來的造型有這套圖）
        const kn = F && spr === 'knight' && !f.dead, gold = kn && on(f, 'gold') > 0 ? 0.42 + Math.sin(V.S.t * 9) * 0.1 : 0
        let ksk = false
        if (kn && !f.dash) {
            if (on(f, 'whirl') > 0) { const i = 7 + Math.floor(V.S.t * 22) % 22; ksk = F.ksk('spin', i % 7, (i / 7) | 0, f.x, f.y, gold) }
            else if (f.skT > 0 && f.sk) { const n = F.kskN(f.sk); ksk = F.ksk(f.sk, Math.max(0, Math.min(n - 1, Math.floor((1 - f.skT / f.skD) * n))), f.skDir & 7, f.x, f.y, gold) }
        }
        if (ksk) { /* 已畫 */ } else if (gold) F.hero(spr, act, f.dir, fr, f.x, f.y, gold); else
        E.drawSpr(spr, act, f.dir, fr, f.x, f.y)
        if (f.hurtT > 0 && !f.dead) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(0.75, f.hurtT * 5); E.drawSpr(spr, act, f.dir, fr, f.x, f.y); c.globalCompositeOperation = 'source-over' }
        c.globalAlpha = 1; E.dyeSet(0)
        clsfx(V, f, 'over')
        if (F && !f.dead && f.res > 0 && V.f[1 - i].cls === 'bloodarcher' && F.has('b_thorns')) F.use(V.S, () => F.draw('b_thorns', Math.min(f.res, 5) - 1, f.x, f.y - 30, 0.85)) // 身上的血棘（對手是血弓使）：圖的格數＝血棘層數
        if (F && !f.dead) { // 有判斷價值的狀態（和副本同一套圖示）：魔力護盾、咒印層數、元素印記
            const foe = V.f[1 - i], t = V.S.t
            if (f.msh && F.has('shield')) F.use(V.S, () => { ctx.globalAlpha = 0.42; F.draw('shield', t * 12 % 16, f.x, f.y - 6, 1.45) }) // 魔力護盾還在：下一次受擊會被擋掉一部分
            if (foe.cls === 'warlock' && f.res > 0) { F.use(V.S, () => F.draw('w_hex', (t * 10) % 8, f.x + 30, f.y - 58, 0.8)); c.fillStyle = '#c8a8ff'; for (let j = 0; j < Math.min(5, f.res); j++) c.fillRect(f.x + 19 + j * 5, f.y - 46, 3, 3) }
            let n = 0; for (let j = 0; j < 3; j++) if (f.el[j] > V.t) { const x = f.x - 34 - n++ * 8, y = f.y - 54; c.fillStyle = '#000a'; c.fillRect(x - 3, y - 4, 6, 8); c.fillStyle = EL_MK[j]; c.beginPath(); c.moveTo(x, y - 4); c.lineTo(x + 3, y); c.lineTo(x, y + 4); c.lineTo(x - 3, y); c.fill() }
        }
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
    // 起手預警：畫的就是戰鬥核心實際判定的形狀（地面上的正圓／扇形／直線，不壓扁），所以看到的範圍＝會被打到的範圍。
    //   出手之後的畫面交給副本的技能特效（SKIN）；沒有對應特效的招式才用這裡的通用閃光
    function drawTele(V, o) {
        const c = E.ctx, f = V.f[o.side], k = Math.min(1, o.t / o.dur), hit = o.t >= o.dur, a2 = hit ? Math.max(0, 1 - (o.t - o.dur) / 0.2) : 0
        const ox = o.type === 'blast' ? o.x : f.x, oy = o.type === 'blast' ? o.y : f.y
        if (hit && F && SKIN[o.k]) { // 有副本特效的招式：出手瞬間只描一道細線，標出實際打得到的範圍（特效圖本身的形狀不一定和判定一樣）
            if (a2 <= 0 || o.type === 'zap') return
            c.save(); c.translate(o.type === 'blast' ? o.x : o.hx === undefined ? f.x : o.hx, o.type === 'blast' ? o.y : o.hy === undefined ? f.y : o.hy); c.globalAlpha = 0.7 * a2; c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.beginPath()
            if (o.type === 'arc') { const ang = Math.atan2(o.uy, o.ux), ha = Math.min(Math.PI, o.w / 100); if (ha < Math.PI) c.moveTo(0, 0); c.arc(0, 0, o.R, ang - ha, ang + ha); if (ha < Math.PI) c.closePath() }
            else if (o.type === 'beam') { c.rotate(Math.atan2(o.uy, o.ux)); c.rect(0, -o.w, o.R, o.w * 2) }
            else c.arc(0, 0, o.R, 0, TAU)
            c.stroke(); c.restore(); return
        }
        c.save(); c.translate(ox, oy)
        if (o.type === 'arc') {
            const ang = Math.atan2(o.uy, o.ux), ha = Math.min(Math.PI, o.w / 100)
            if (!hit && o.dur > 0.16) { c.fillStyle = o.col; c.globalAlpha = 0.08 + 0.14 * k; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, o.R, ang - ha, ang + ha); c.closePath(); c.fill(); c.globalAlpha = 0.55; c.strokeStyle = o.col; c.lineWidth = 1.5; c.stroke() }
            if (hit) { c.globalCompositeOperation = 'lighter'; c.strokeStyle = o.col; c.globalAlpha = a2; c.lineWidth = (o.strong ? 20 : 13) * a2 + 2; c.beginPath(); c.arc(0, 0, o.R * (0.72 + 0.2 * (1 - a2)), ang - ha * (1.1 - a2), ang + ha); c.stroke() }
        } else if (o.type === 'ring' || o.type === 'blast') {
            if (!hit) { c.fillStyle = o.col; c.globalAlpha = 0.08 + 0.1 * k; c.beginPath(); c.arc(0, 0, o.R, 0, TAU); c.fill(); c.globalAlpha = 0.75; c.strokeStyle = o.col; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, o.R, 0, TAU); c.stroke(); c.globalAlpha = 0.35; c.beginPath(); c.arc(0, 0, o.R * k, 0, TAU); c.fill() }
            else if (o.type === 'ring') { c.globalCompositeOperation = 'lighter'; c.strokeStyle = o.col; c.globalAlpha = a2; c.lineWidth = 12 * a2 + 2; c.beginPath(); c.arc(0, 0, o.R * (1 - 0.3 * a2), 0, TAU); c.stroke() }
        } else if (o.type === 'beam') {
            const ang = Math.atan2(o.uy, o.ux); c.rotate(ang)
            if (!hit) { c.fillStyle = o.col; c.globalAlpha = 0.08 + 0.16 * k; c.fillRect(0, -o.w, o.R, o.w * 2); c.globalAlpha = 0.6; c.strokeStyle = o.col; c.lineWidth = 1.5; c.strokeRect(0, -o.w, o.R, o.w * 2); c.fillRect(0, -1, o.R * k, 2) }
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
            c.save(); c.translate(zn.x, zn.y); if (F && SKIN[zn.k] && SKIN[zn.k].zone) { c.globalAlpha = 0.5; c.strokeStyle = zn.col; c.lineWidth = 1.5; c.setLineDash([8, 6]); c.beginPath(); c.arc(0, 0, zn.R, 0, TAU); c.stroke(); c.setLineDash([]); c.restore(); continue } // 有副本特效的範圍：只留實際判定範圍的細線
            c.fillStyle = zn.col; c.globalAlpha = 0.16 + 0.08 * pu; c.beginPath(); c.arc(0, 0, zn.R, 0, TAU); c.fill()
            c.globalAlpha = 0.8; c.strokeStyle = zn.col; c.lineWidth = 2.5; c.beginPath(); c.arc(0, 0, zn.R, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0, 1 - k)); c.stroke()
            c.globalAlpha = 0.35; c.lineWidth = 1.5; c.beginPath(); c.arc(0, 0, zn.R * ((t * 0.7) % 1), 0, TAU); c.stroke(); c.restore()
        }
        for (const o of V.tele) drawTele(V, o)
        if (F && V.S) { STG = V.S; F.ground(V.S) } // 副本特效的地面層（火圈、法陣、領域…）
        for (const o of V.fx) if (o.type === 'boom') { const k = o.t / o.dur; c.save(); c.translate(o.x, o.y); c.globalCompositeOperation = 'lighter'; c.fillStyle = o.col; c.globalAlpha = 0.55 * (1 - k); c.beginPath(); c.arc(0, 0, o.R * (0.5 + 0.5 * k), 0, TAU); c.fill(); c.strokeStyle = '#fff'; c.lineWidth = 4 * (1 - k) + 1; c.globalAlpha = 1 - k; c.beginPath(); c.arc(0, 0, o.R * (0.3 + 0.7 * k), 0, TAU); c.stroke(); c.restore() }
        if (F && F.soulDraw && V.S) for (const f of V.f) if (f.sm && f.sm.sk) F.soulDraw(V.S, f.sm) // 魂魄的靈體：地面層（角色、石柱、招式演出都在它上面）
        // 依 y 排序：石柱與角色
        const dl = B.pillars.map((p) => ({ y: p[1], p })); V.f.forEach((f, i) => dl.push({ y: f.y, f, i })); dl.sort((a, b) => a.y - b.y)
        for (const o of dl) { if (o.p) pillar(c, o.p, t); else drawFighter(V, o.f, o.i) }
        if (F && V.S) { STG = V.S; F.air(V.S) } // 副本特效的空中層（刀光、法術、箭與劍氣）
        c.globalCompositeOperation = 'lighter'
        for (const p of V.proj.values()) { // 沒有對應副本外觀的投射物：光球＋拖尾
            if (!p.gen) continue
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
        A.scene = null; document.body.classList.remove('arena-on'); if (F) try { F.free() } catch (_) { }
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
        sim.f.forEach((f, i) => pose(V.f[i], f.x, f.y, f.ux, f.uy, (f.moving ? 1 : 0) | (f.dashT > 0 ? 2 : 0) | (f.atkT > 0 ? 4 : 0) | (f.dead ? 8 : 0) | (f.ultT > 0 ? 16 : 0) | (f.slowT > 0 ? 32 : 0) | (f.sh > 0 ? 64 : 0), Math.max(0, f.hp), f.en, f.cls === 'kensei' ? f.eye : f.cls === 'asura' ? Math.round(f.intent) : f.thorn + f.hex))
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
        const S = { mode: 'replay', rep, src, local: !!src.local, V: mkView(rep, true), t: 0, ei: 0, playing: true, last: performance.now(), end: Math.min(rep.res.t, (rep.fr.length - 1) * rep.every) }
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
    function restart(S) { S.V = mkView(S.rep, true); S.t = 0; S.ei = 0; S.playing = true; S.done = false }
    function replayTick(S, dt) {
        const V = S.V, rep = S.rep
        if (S.playing && S.t < S.end) {
            const t1 = Math.min(S.end, S.t + dt * HZ * (S.speed || 1))
            while (S.ei < rep.ev.length && rep.ev[S.ei][0] <= t1) { V.t = rep.ev[S.ei][0] / HZ; V.tk = rep.ev[S.ei][0]; feed(V, rep.ev[S.ei][1], false); S.ei++ }
            S.t = t1
            const fi = Math.min(rep.fr.length - 2, Math.floor(S.t / rep.every)), k = Math.min(1, S.t / rep.every - fi), r0 = rep.fr[fi], r1 = rep.fr[fi + 1]
            for (let i = 0; i < 2; i++) {
                const o = i * 8, L = (j) => r0[o + j] + (r1[o + j] - r0[o + j]) * k, f = V.f[i]
                let x = L(0), y = L(1)
                if (f.pp && S.t - f.pp.t < 1 && S.t >= f.pp.t) { x = f.pp.x; y = f.pp.y } // 閃現／衝刺的那幾格：用逐格記下的精確位置
                pose(f, x, y, r1[o + 2] / 100, r1[o + 3] / 100, k < 0.5 ? r0[o + 4] : r1[o + 4], L(5), L(6), r1[o + 7])
            }
            const m1 = new Map(); for (let j = 16; j + 2 < r1.length; j += 3) m1.set(r1[j], j)
            for (let j = 16; j + 2 < r0.length; j += 3) { const p = V.proj.get(r0[j]); if (!p) continue; const q = m1.get(r0[j]); if (q !== undefined) { p.x = r0[j + 1] + (r1[q + 1] - r0[j + 1]) * k; p.y = r0[j + 2] + (r1[q + 2] - r0[j + 2]) * k } else { p.x += p.vx * dt; p.y += p.vy * dt } }
            for (const p of V.proj.values()) if (!p.fr) { p.fr = 1 } // 兩張畫面之間才出現的投射物：照出生時的速度前進
            if (S.t >= S.end && !S.done) { S.done = true; S.playing = false; const b = $('#arBar [data-pp]'); if (b) b.textContent = '▶'; V.ult = { side: rep.res.w ? 0 : 1, name: (rep.res.w ? rep.a.n : rep.d.n) + ' 獲勝', t: 0 } }
            V.t = S.t / HZ
        }
        viewTick(V, S.playing ? dt * (S.speed || 1) : 0); V.t = S.t / HZ
        const u = $('#arBar u'), sp = $('#arBar span'); if (u) u.style.width = (S.t / S.end * 100).toFixed(1) + '%'; if (sp) { const s = Math.floor(S.t / HZ); sp.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') }
    }
    function key(e) { // 戰鬥或回放進行中的鍵盤：空白鍵＝閃避；Esc＝離開回放
        const S = A.scene; if (!S) return
        if (e.code === 'Space' || e.code === 'ShiftLeft') { e.preventDefault(); dodge() }
        if (e.code === 'Escape' && S.mode === 'replay') { sceneOff(); open('log') }
        if (e.code === 'Escape' && S.mode === 'live' && S.phase === 'end') { const b = $('#arEnd [data-back]'); if (b) b.click() }
    }
    return { show, open, openTitles, entry, hid: () => !!T.hid, close, isOpen, busy: () => isOpen() || live(), live, tick, draw, dodge, key, town, poll, pkt, seen, seenTick, titleDraw, titleSync, _fxErrs: () => (F ? F.errs : null), _play: playReplay, _view: () => (A.scene && A.scene.V) || null, _inflate: inflateRaw, _unpack: unpack, get st() { return A.st }, get scene() { return A.scene }, get T() { return T } }
}
