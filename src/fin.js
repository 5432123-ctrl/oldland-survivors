// 奧蘭德・冒險的起點（封測收尾，T-FIN，2026-12-26 Beta）：村莊的冒險紀念碑、個人封測冒險紀錄（紀念卡）。
// 數字全部來自伺服器（supabase/schema.sql 的 @fin 段落，cbt_record）；這支只負責畫面：
//   一、活動狀態：fin_info（只在城鎮：進城、每 5 分鐘）。on:false → 紀念碑不出現，所有掛鉤都不動作。
//   二、紀念碑：出生點南邊草地上的一座石碑（靜態場景物件：一張圖、y 排序、有碰撞、走近出現互動鈕），不進同步頻道。
//   三、紀念卡：一張 1080×1440 的畫布，視窗裡看到的就是下載的那一張（所見即所得，截圖或下載都一樣）。
//       只在打開視窗時畫一次；關閉就放掉畫布。伺服器同一個帳號每分鐘最多重算一次，這裡 60 秒內重開不再發請求。
//   四、保存：轉成 PNG——手機優先用系統分享（可以直接存到相簿或傳到社群），不支援就下載；另外可以點卡片放大、長按儲存。
// game.js 呼叫 OL_FIN(E) 把需要的東西交過來（和 OL_XMAS 相同的做法）。戰鬥中不發任何請求。
window.OL_FIN = (E) => {
    'use strict'
    const $ = (s) => document.querySelector(s), TAU = Math.PI * 2
    const fmt = (v) => Math.max(0, Math.floor(+v || 0)).toLocaleString('en-US')
    const STELE = { x: 950, y: 866, w: 98, h: 126, ax: 49, ay: 116, r: 30 } // 腳底（底座中心）在世界裡的位置；圖 112×144 以 0.875 倍畫
    const F = { info: null, at: 0, q: null, off: 0, im: null, ld: 0, obj: null, w: null, tab: 'rec', rec: null, recAt: 0, final: false, why: '', busy: false, cv: null, url: '', seen: false, msg: '' }
    F.obj = { k: 3, img: 'finStele', t: { w: STELE.w, h: STELE.h, ax: STELE.ax, ay: STELE.ay, r: STELE.r }, x: STELE.x, y: STELE.y }
    const srvNow = () => Date.now() + F.off
    const active = () => !!(F.info && F.info.on)
    const ready = () => active() && F.ld === 2

    function load() {
        if (F.ld) return
        F.ld = 1
        Promise.resolve(E.webpReady).then(() => E.fetchImg(E.aurl('props/fin-stele.png?v=1'))).then((im) => { F.im = im; E.IMG.finStele = im; F.ld = 2 }, () => { F.ld = 0 })
    }
    function apply(r) {
        F.info = r && r.ok ? r : { on: false }; F.at = Date.now()
        if (r && r.now) F.off = +r.now - Date.now()
        if (active()) load()
        else if (F.w) close()
    }
    function poll(force) {
        if (F.q) return F.q
        if (!E.acct()) return null
        if (!force && Date.now() - F.at < 300000) return null
        F.q = E.rpc('fin_info', {}).then((r) => { F.q = null; apply(r) }, (e) => { F.q = null; F.at = Date.now() - 240000; if (E.noFn && E.noFn(e)) { F.at = Date.now() + 3600000; apply(null) } }) // 伺服器還沒有這個函式：一小時內不再問
        return F.q
    }
    const town = () => { poll(!F.info) }
    function townTick() { if (E.state === 'town' && !document.hidden) poll(false) }
    function townList(list, L, Tp, vw, vh) { const o = F.obj; if (ready() && !(o.x < L - 80 || o.x > L + vw + 80 || o.y < Tp - 20 || o.y > Tp + vh + 140)) list.push(o) }
    const collide = (p, push) => { if (ready()) push(p, STELE.x, STELE.y, STELE.r) }
    // 石碑上的金色銘文：柔和的呼吸光（常駐效果要耐看，不閃爍）；沒看過自己的紀錄之前，碑頂多一個提示
    function townFx(t) {
        if (!ready()) return
        E.scnGlow(STELE.x, STELE.y - 72, 20, '255,214,120', 0.2 + 0.1 * Math.sin(t * 1.3))
    }
    function townMark(sx, sy, at) { if (ready() && !F.seen && E.town.near !== POI && E.advMark) E.advMark(sx(STELE.x), sy(STELE.y - STELE.ay) - 8, at, '✦') }
    let POI = null

    // ───────────────────────── 紀錄 ─────────────────────────
    const WHY = { off: '冒險紀念碑還沒有開放。', none: '還沒有留下任何冒險紀錄——先去打一場吧。', banned: '這個帳號目前無法使用。', net: '連不上伺服器，請稍後再試。', old: '請先更新到最新版本。' }
    async function recLoad(force) {
        if (F.busy) return
        if (!force && F.rec && Date.now() - F.recAt < 60000) return
        F.busy = true; F.why = ''; render()
        let r = null
        try { r = await E.rpc('cbt_record', {}) } catch (e) { r = { ok: false, reason: E.noFn && E.noFn(e) ? 'old' : 'net' } }
        F.busy = false
        if (r && r.ok && r.rec) { F.rec = r.rec; F.recAt = Date.now(); F.final = !!r.final; F.stamp = +r.at || srvNow(); F.seen = true; try { localStorage.setItem('ol-fin-seen', '1') } catch (_) { } }
        else { F.why = WHY[(r && r.reason) || 'net'] || WHY.net; if (!F.rec) F.rec = null }
        cardFree(); render()
    }
    try { F.seen = localStorage.getItem('ol-fin-seen') === '1' } catch (_) { }

    // 這位冒險者的印記：只由上面的真實數字決定（給紀念卡一句屬於自己的話），不是遊戲裡的稱號
    function mark(R) {
        const sec = (R.play.secs | 0) + (R.hunt.secs | 0), red = (R.gear['4'] | 0) + (R.gear['5'] | 0)
        if ((R.wb.top | 0) > 0) return '血月下的先鋒'
        if (R.xb.rk && R.xb.rk <= 3) return '聖夜的討伐英雄'
        if (R.enh && R.enh[0] >= 13) return '神兵的鍛造者'
        if ((R.raid.wins | 0) >= 10) return '團隊的支柱'
        if (red >= 3) return '紅光眷顧之人'
        if ((R.souls || []).length >= 20) return '魂魄的收藏家'
        if ((R.play.kills | 0) >= 200000) return '萬魔的終結者'
        if ((R.hunt.secs | 0) >= 36000 && (R.hunt.secs | 0) > (R.play.secs | 0)) return '不眠的狩獵者'
        if (R.top && R.top[2] >= 2) return '覺醒的二轉勇者'
        if (sec >= 36000) return '踏遍奧蘭德的旅人'
        return '啟程的冒險者'
    }
    const hm = (s) => { s = Math.max(0, Math.floor(+s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${fmt(h)} 小時 ${m} 分` : `${m} 分鐘` }
    const big = (n) => { n = Math.max(0, +n || 0); return n >= 1e8 ? (n / 1e8).toFixed(n >= 1e9 ? 1 : 2).replace(/\.?0+$/, '') + ' 億' : n >= 1e4 ? (n / 1e4).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, '') + ' 萬' : fmt(n) }
    const clsName = (k) => (E.CLASSES[k] ? E.CLASSES[k].name : k)
    const dstr = (ms) => { const d = new Date(+ms + 8 * 3600000); const z = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}/${z(d.getUTCMonth() + 1)}/${z(d.getUTCDate())} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}` } // 台灣時間

    // 八格統計：[標題, 主要數字, 補充]。沒有的資料（0 場、沒強化過）照實顯示成「—」，不補數字
    function tiles(R) {
        const sec = (R.play.secs | 0) + (R.hunt.secs | 0), q = (k) => R.gear[k] | 0, wbN = (R.wb.n | 0) + (R.xb.n | 0), wbD = (+R.wb.dmg || 0) + (+R.xb.dmg || 0)
        const rare = q('3') + q('4') + q('5'), it = R.enh && E.ITEMS[R.enh[1]]
        return [
            ['冒險時間', sec ? hm(sec) : '—', sec ? `戰鬥 ${hm(R.play.secs)}・自動狩獵 ${hm(R.hunt.secs)}` : ''],
            ['出征場次', R.play.runs | 0 ? fmt(R.play.runs) + ' 場' : '—', R.play.runs | 0 ? `討伐成功 ${fmt(R.play.wins)} 場` : ''],
            ['擊殺怪物', R.play.kills | 0 ? fmt(R.play.kills) : '—', (R.hunt.runs | 0) ? `自動狩獵 ${fmt(R.hunt.runs)} 場` : ''],
            ['最高職業等級', R.top ? `Lv ${R.top[1]}` : '—', R.top ? clsName(R.top[0]) + (R.job[R.top[0]] && R.job[R.top[0]][1] ? '・滿級' : '') : ''],
            ['最高強化', R.enh ? `+${R.enh[0]}` : '—', it ? it.name : ''],
            ['稀有裝備', rare ? fmt(rare) + ' 件' : '—', rare ? [q('3') ? `紫 ${q('3')}` : '', q('4') ? `紅 ${q('4')}` : '', q('5') ? `金 ${q('5')}` : ''].filter(Boolean).join('・') : ''],
            ['團本通關', R.raid.wins | 0 ? fmt(R.raid.wins) + ' 次' : '—', R.raid.n | 0 ? `參戰 ${fmt(R.raid.n)} 場` : ''],
            ['世界 BOSS', wbN ? fmt(wbN) + ' 場' : '—', wbN ? `累計輸出 ${big(wbD)}` + (R.wb.top | 0 ? `・最高貢獻 ${R.wb.top} 次` : R.xb.rk ? `・聖誕榜第 ${R.xb.rk} 名` : '') : '']
        ]
    }

    // ───────────────────────── 紀念卡（畫布） ─────────────────────────
    const CW = 1080, CH = 1440
    const hs = (i, s) => { const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v) }
    function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r); c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h); c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r); c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath() }
    const fit = (c, t, w, px, wt) => { let s = px; do { c.font = `${wt || 'bold'} ${s}px ${E.FONT}`; if (c.measureText(t).width <= w) break; s -= 2 } while (s > 16); return s }
    function cardFree() { if (F.cv) { F.cv.width = F.cv.height = 1; F.cv = null } if (F.url) { try { URL.revokeObjectURL(F.url) } catch (_) { } F.url = '' } }
    function cardDraw() {
        const R = F.rec; if (!R) return null
        const cv = F.cv || (F.cv = document.createElement('canvas')); cv.width = CW; cv.height = CH
        const c = cv.getContext('2d'); c.imageSmoothingEnabled = false
        // 夜空：深藍到暮紫，下緣是遠山與村莊的燈火（全部用程式畫，不載新圖）
        let g = c.createLinearGradient(0, 0, 0, CH); g.addColorStop(0, '#070b1c'); g.addColorStop(0.5, '#141433'); g.addColorStop(0.82, '#2a1a3a'); g.addColorStop(1, '#3a2030'); c.fillStyle = g; c.fillRect(0, 0, CW, CH)
        g = c.createRadialGradient(CW / 2, 330, 40, CW / 2, 330, 620); g.addColorStop(0, 'rgba(255,206,120,0.20)'); g.addColorStop(1, 'rgba(255,206,120,0)'); c.fillStyle = g; c.fillRect(0, 0, CW, 900)
        for (let i = 0; i < 150; i++) { const x = hs(i, 1) * CW, y = hs(i, 2) * 980, s = hs(i, 3) < 0.12 ? 4 : 2; c.fillStyle = `rgba(255,${230 + ((hs(i, 4) * 25) | 0)},${190 + ((hs(i, 5) * 60) | 0)},${0.18 + hs(i, 6) * 0.5})`; c.fillRect(x | 0, y | 0, s, s) }
        c.fillStyle = 'rgba(8,8,22,0.55)'; c.beginPath(); c.moveTo(0, CH); c.lineTo(0, 1290)
        for (let x = 0; x <= CW; x += 60) c.lineTo(x, 1290 - 40 * Math.abs(Math.sin(x * 0.011)) - 26 * hs(x, 7))
        c.lineTo(CW, CH); c.closePath(); c.fill()
        // 邊框：雙層金線＋四角
        c.strokeStyle = '#d9b45a'; c.lineWidth = 4; c.strokeRect(26, 26, CW - 52, CH - 52)
        c.strokeStyle = 'rgba(217,180,90,0.45)'; c.lineWidth = 2; c.strokeRect(40, 40, CW - 80, CH - 80)
        c.fillStyle = '#d9b45a'; for (const [x, y] of [[26, 26], [CW - 26, 26], [26, CH - 26], [CW - 26, CH - 26]]) { c.save(); c.translate(x, y); c.rotate(Math.PI / 4); c.fillRect(-11, -11, 22, 22); c.restore() }
        c.textAlign = 'center'; c.textBaseline = 'alphabetic'
        // 標題
        c.fillStyle = 'rgba(233,223,198,0.7)'; c.font = `bold 26px ${E.FONT}`; c.fillText('O L D L A N D   S U R V I V O R S', CW / 2, 104)
        g = c.createLinearGradient(0, 124, 0, 204); g.addColorStop(0, '#fff3c4'); g.addColorStop(0.55, '#ffcf6a'); g.addColorStop(1, '#c98a2e')
        c.font = `bold 78px ${E.FONT}`; c.lineJoin = 'round'; c.lineWidth = 10; c.strokeStyle = 'rgba(0,0,0,0.55)'; c.strokeText('奧蘭德・冒險的起點', CW / 2, 196); c.fillStyle = g; c.fillText('奧蘭德・冒險的起點', CW / 2, 196)
        c.fillStyle = '#e9dfc6'; c.font = `bold 34px ${E.FONT}`; c.fillText('—  刪檔封測 冒險紀錄  —', CW / 2, 254)
        // 角色：光圈＋站姿
        const hx = 214, hy = 470
        g = c.createRadialGradient(hx, hy - 60, 10, hx, hy - 60, 160); g.addColorStop(0, 'rgba(255,220,150,0.5)'); g.addColorStop(1, 'rgba(255,220,150,0)'); c.fillStyle = g; c.beginPath(); c.arc(hx, hy - 60, 160, 0, TAU); c.fill()
        c.fillStyle = 'rgba(0,0,0,0.4)'; c.beginPath(); c.ellipse(hx, hy + 4, 70, 20, 0, 0, TAU); c.fill()
        const heroOk = E.heroTo(c, F.final && !E.save ? R.cls : '', hx, hy, 2.6)
        // 名字、職業、印記
        const C = E.CLASSES[R.cls] || {}, nx = 392
        c.textAlign = 'left'
        fit(c, R.name || '無名的勇者', 620, 76); c.lineWidth = 8; c.strokeStyle = 'rgba(0,0,0,0.6)'; c.strokeText(R.name || '無名的勇者', nx, 372); c.fillStyle = '#ffffff'; c.fillText(R.name || '無名的勇者', nx, 372)
        c.font = `bold 40px ${E.FONT}`; c.fillStyle = C.c || '#9cd0ff'; const cn = clsName(R.cls) + (R.job[R.cls] ? `　JOB Lv ${R.job[R.cls][0]}` : ''); c.fillText(cn, nx, 432)
        const mk = '「' + mark(R) + '」'; c.font = `bold 38px ${E.FONT}`; c.fillStyle = '#ffd98a'; c.fillText(mk, nx - 14, 492)
        c.font = `bold 30px ${E.FONT}`; c.fillStyle = 'rgba(233,223,198,0.85)'; c.fillText(`第 ${String(R.no | 0).padStart(4, '0')} 位冒險者　・　踏上旅途 ${R.days | 0} 天`, nx, 540)
        // 八格統計
        const T = tiles(R), gx = 60, gy = 578, tw = 472, th = 130, gap = 14
        T.forEach((t, i) => {
            const x = gx + (i % 2) * (tw + gap), y = gy + ((i / 2) | 0) * (th + gap)
            rr(c, x, y, tw, th, 14); c.fillStyle = 'rgba(10,10,24,0.62)'; c.fill(); c.strokeStyle = 'rgba(217,180,90,0.5)'; c.lineWidth = 2; c.stroke()
            c.fillStyle = '#d9b45a'; c.fillRect(x, y + 20, 6, th - 40)
            c.textAlign = 'left'; c.font = `bold 32px ${E.FONT}`; c.fillStyle = '#cdbb8e'; c.fillText(t[0], x + 26, y + 40)
            fit(c, t[1], tw - 52, 54); c.fillStyle = t[1] === '—' ? 'rgba(233,223,198,0.4)' : '#fff3d0'; c.fillText(t[1], x + 26, y + 92)
            if (t[2]) { fit(c, t[2], tw - 52, 26); c.fillStyle = 'rgba(233,223,198,0.72)'; c.fillText(t[2], x + 26, y + 120) }
        })
        // 收藏：魂魄（依品質的小光點）、寵物、稱號
        const sy0 = gy + 4 * (th + gap), souls = R.souls || [], pets = R.pets || []
        rr(c, gx, sy0, CW - gx * 2, 104, 14); c.fillStyle = 'rgba(10,10,24,0.62)'; c.fill(); c.strokeStyle = 'rgba(217,180,90,0.5)'; c.lineWidth = 2; c.stroke()
        const cell = (i, lab, val, sub) => { const x = gx + 26 + i * 322; c.textAlign = 'left'; c.font = `bold 30px ${E.FONT}`; c.fillStyle = '#cdbb8e'; c.fillText(lab, x, sy0 + 40); c.font = `bold 42px ${E.FONT}`; c.fillStyle = val === '—' ? 'rgba(233,223,198,0.4)' : '#fff3d0'; c.fillText(val, x, sy0 + 86); if (sub) { const w = c.measureText(val).width; sub(x + w + 16, sy0 + 72) } }
        cell(0, '魂魄收藏', souls.length ? souls.length + ' 種' : '—', (x, y) => { const n = [0, 0, 0, 0, 0]; for (const s of souls) n[Math.min(4, E.tfq(s))]++; let k = 0; for (let q = 4; q >= 0; q--) for (let j = 0; j < n[q] && k < 9; j++, k++) { c.fillStyle = E.RARITY[q][1]; c.beginPath(); c.arc(x + k * 16, y, 6, 0, TAU); c.fill() } })
        cell(1, '聖誕寵物', pets.length ? pets.length + ' 隻' : '—')
        cell(2, '稱號', R.titles | 0 ? (R.titles | 0) + ' 個' : '—')
        // 結語
        c.textAlign = 'center'; c.font = `bold 38px ${E.FONT}`; c.fillStyle = '#ffe2a0'; c.fillText('感謝你，成為奧蘭德最初的冒險者。', CW / 2, 1318)
        c.font = `bold 24px ${E.FONT}`; c.fillStyle = 'rgba(233,223,198,0.7)'; c.fillText(`${F.final ? '最終紀錄' : '紀錄時間'} ${dstr(F.stamp || srvNow())}　・　play.oldland.tw`, CW / 2, 1372)
        cv._hero = heroOk
        return cv
    }

    // ───────────────────────── 視窗 ─────────────────────────
    function css() {
        if ($('#finCss')) return
        const st = document.createElement('style'); st.id = 'finCss'
        st.textContent = `#fin{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#04070ccc}
#fin .fw{display:flex;flex-direction:column;max-width:calc(100vw - 12px);max-height:calc(100vh - 12px);max-height:calc(100dvh - 12px);box-sizing:border-box}
#fin .fbody{display:flex;flex-direction:column;align-items:center;gap:8px;min-height:0;flex:1}
#fin .fcard{flex:none;border-radius:6px;line-height:0}
#fin .fcard canvas{display:block;height:min(640px,calc(100vh - 196px));height:min(640px,calc(100dvh - 196px));width:auto;aspect-ratio:3/4;image-rendering:auto;cursor:zoom-in;border-radius:6px}
#fin .fbar{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;flex:none}
#fin .fbar button{min-width:132px;min-height:44px;padding:6px 16px;border:1px solid var(--gold2,#d9b45a);border-radius:5px;background:#2a1a0e;color:#ffe2a0;font:inherit;font-weight:bold;font-size:15px;cursor:pointer}
#fin .fbar button.main{background:linear-gradient(#8a2a1a,#5a160e);border-color:#ffcf6a;color:#fff3d0}
#fin .fbar button:disabled{opacity:.5;cursor:default}
#fin .fnote{font-size:12px;color:#cdbb8e;text-align:center;flex:none;max-width:480px}
#fin .fmsg{min-height:18px;font-size:13px;color:#ffb0a0;text-align:center;flex:none}#fin .fmsg.ok{color:#a8e6a0}
#fin .fwait{display:flex;align-items:center;justify-content:center;width:min(480px,86vw);height:min(420px,60vh);color:#cdbb8e;font-size:15px;text-align:center;padding:0 18px;box-sizing:border-box}
#fin .wx2{display:none}
#finZoom{position:fixed;inset:0;z-index:70;background:#000e;overflow:auto;-webkit-overflow-scrolling:touch;text-align:center}
#finZoom img{display:block;margin:0 auto;width:min(100%,1080px);height:auto}
#finZoom .zx{position:fixed;right:10px;top:10px;width:44px;height:44px;border:1px solid #d9b45a;border-radius:6px;background:#14110d;color:#ffe2a0;font-size:18px;cursor:pointer}
#finZoom .zt{position:fixed;left:0;right:0;bottom:10px;color:#ffe2a0;font-size:13px;text-shadow:0 1px 3px #000;pointer-events:none}
@media (max-height:520px) and (orientation:landscape){#fin .fbody{flex-direction:row;align-items:stretch}#fin .fcard canvas{height:calc(100vh - 84px);height:calc(100dvh - 84px);width:auto}#fin .fside{display:flex;flex-direction:column;justify-content:center;gap:8px;max-width:260px}#fin .fbar{flex-direction:column}#fin .fbar button{width:100%}}
@media (max-width:520px){#fin .fcard canvas{height:auto;width:min(calc(100vw - 52px),calc((100dvh - 200px) * .75))}#fin .fbar button{min-width:120px}}`
        document.head.appendChild(st)
    }
    async function open(tab) {
        if (!E.acct()) return E.gearToast('要登入帳號才能查看冒險紀錄。', true)
        if (!F.info || Date.now() - F.at > 60000) { const q = poll(true); if (q) await q }
        if (!active()) return E.gearToast(WHY.off, true)
        close(); css(); E.hideTip(); if (E.joyStop) E.joyStop()
        F.tab = tab || 'rec'; F.msg = ''
        const w = document.createElement('div'); w.id = 'fin'; F.w = w
        w.innerHTML = '<div class="win fw"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick)
        render(); recLoad(false)
        try { E.tone(660, 0.12, 'sine', 0.05); setTimeout(() => E.tone(990, 0.2, 'sine', 0.04), 110) } catch (_) { }
    }
    function close() { zoomClose(); if (F.w) F.w.remove(); F.w = null; cardFree() }
    const isOpen = () => !!F.w
    const say = (t, ok) => { F.msg = t || ''; F.msgOk = !!ok; const m = F.w && F.w.querySelector('.fmsg'); if (m) { m.textContent = F.msg; m.classList.toggle('ok', !!ok) } }

    function render() {
        if (!F.w) return
        const box = F.w.querySelector('.fw')
        let h = `<div class="wtitle"><span>冒險紀念碑</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div>`
        if (F.rec) {
            h += `<div class="fbody"><div class="fcard" data-a="zoom" title="點一下放大"></div><div class="fside"><div class="fbar"><button class="main" data-a="save">保存紀念圖</button>${navigator.share ? '<button data-a="share">分享</button>' : ''}</div>`
                + `<div class="fnote">${F.final ? '點卡片可以放大。這是封測結束時保存的最終紀錄。' : '點卡片可以放大。封測結束時（12/27 22:00）會保存最終紀錄，之後仍然看得到。'}</div><div class="fmsg${F.msgOk ? ' ok' : ''}">${E.esc(F.msg)}</div></div></div>`
        } else h += `<div class="fwait">${F.busy ? '正在翻閱你的冒險紀錄……' : E.esc(F.why || WHY.net)}</div>`
        box.innerHTML = h
        if (F.rec) {
            const draw = () => { if (!F.w) return; const cv = cardDraw(), host = F.w.querySelector('.fcard'); if (cv && host && cv.parentNode !== host) { host.textContent = ''; host.appendChild(cv) } return cv }
            const cv = draw()
            // 字型或角色圖還沒載好：載好之後重畫一次（只重畫，不重新向伺服器讀）
            if (document.fonts && document.fonts.load) document.fonts.load(`bold 40px ${E.FONT}`, '奧蘭德冒險').then(draw, () => { })
            if (cv && !cv._hero) { let n = 0; const t = setInterval(() => { if (!F.w || ++n > 20) return clearInterval(t); const v = draw(); if (v && v._hero) clearInterval(t) }, 400) }
        }
    }
    const blob = () => new Promise((res) => { const cv = F.cv || cardDraw(); if (!cv) return res(null); try { cv.toBlob((b) => res(b), 'image/png') } catch (_) { res(null) } })
    const fname = () => `oldland-cbt-${(F.rec && F.rec.name ? F.rec.name : 'record').replace(/[\\/:*?"<>|\s]/g, '')}.png`
    async function saveImg() {
        const b = await blob(); if (!b) return say('這個瀏覽器無法輸出圖片，請直接截圖。')
        // 手機：先試系統分享（可以直接存到相簿）；不行就下載；再不行就放大讓玩家長按儲存
        const touch = matchMedia('(pointer: coarse)').matches
        if (touch && navigator.canShare) { try { const f = new File([b], fname(), { type: 'image/png' }); if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: '奧蘭德・冒險的起點' }); return say('已開啟分享。', true) } } catch (e) { if (e && e.name === 'AbortError') return } }
        try {
            const url = URL.createObjectURL(b), a = document.createElement('a'); a.href = url; a.download = fname(); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
            say(touch ? '已送出下載；找不到檔案的話，點卡片放大後長按儲存。' : '紀念圖已下載。', true)
        } catch (_) { zoom() }
    }
    async function shareImg() {
        const b = await blob(); if (!b) return say('這個瀏覽器無法輸出圖片，請直接截圖。')
        try {
            const f = new File([b], fname(), { type: 'image/png' })
            if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: '奧蘭德・冒險的起點', text: '我在奧蘭德留下的封測冒險紀錄 #OLDLAND' })
            else await navigator.share({ title: '奧蘭德・冒險的起點', text: '我在奧蘭德留下的封測冒險紀錄 #OLDLAND', url: 'https://play.oldland.tw/' })
        } catch (e) { if (!e || e.name !== 'AbortError') zoom() }
    }
    async function zoom() {
        const b = await blob(); if (!b || !F.w) return
        zoomClose(); if (F.url) URL.revokeObjectURL(F.url); F.url = URL.createObjectURL(b)
        const z = document.createElement('div'); z.id = 'finZoom'; z.className = 'panel'
        z.innerHTML = `<img alt="封測冒險紀錄" src="${F.url}"><button class="zx" aria-label="關閉">✕</button><div class="zt">長按或按右鍵可以儲存圖片</div>`
        z.addEventListener('click', (e) => { if (e.target.tagName !== 'IMG') zoomClose() })
        document.body.appendChild(z)
    }
    function zoomClose() { const z = $('#finZoom'); if (z) z.remove() }
    function onClick(e) {
        if (e.target === F.w) return close()
        const a = e.target.closest('[data-a]'); if (!a) return
        const k = a.dataset.a
        if (k === 'x') close()
        else if (k === 'save') saveImg()
        else if (k === 'share') shareImg()
        else if (k === 'zoom') zoom()
    }
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && F.w) { e.stopPropagation(); if ($('#finZoom')) zoomClose(); else close() } }, true)

    return {
        F, STELE, active, ready, poll, town, townTick, townList, townFx, townMark, collide, open, close, isOpen, apply, tiles, mark, cardDraw,
        poi: (p) => { POI = p }, act: () => (F.final ? '✦ 冒險紀念碑：封測冒險紀錄' : '✦ 冒險紀念碑：我的冒險紀錄')
    }
}
