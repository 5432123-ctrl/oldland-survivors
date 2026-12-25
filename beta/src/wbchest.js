// 血月古龍狩獵寶箱（T-W03，2026-12-21）：開箱視窗與開箱演出。
// 規則與數字都在伺服器（supabase/schema.sql 的 @wbc 段落）：game_config 'wb'.chest 的 pq（各品質機率）、bag（附帶的材料）。
//   這裡顯示的機率直接取自伺服器（wb_info.chest），不寫死在用戶端。
// 開箱：wb_chest_open(p_rev, p_rid)。同一個 rid 重送只會得到同一個結果（斷線重試安全）；放不下＝整箱不開、寶箱留在背包。
// 寶箱是背包道具（背包點「開啟」），開出來的東西進背包——正式站，以及 Beta 上用 GM 信件寄來的寶箱都一樣。
// Beta 的背包沒有寶箱時，才開 Beta 世界 BOSS 測試場給的測試帳本（wb_tchest，只顯示結果、不寫存檔）。
// game.js 呼叫 OL_WBCHEST(E) 把需要的東西交過來（和 OL_HUNT_MK 相同的做法）。
window.OL_WBCHEST = (E) => {
    'use strict'
    const $ = (s) => document.querySelector(s), TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v))
    const QN = ['白', '綠', '藍', '紫', '紅', '金']
    const WHY = { off: '血月古龍狩獵寶箱目前還不能開啟。', ops: '這個功能暫停中（營運維護）。', restart: '伺服器即將維護，請稍後再開。', banned: '帳號無法使用。', battle: '回到村莊才能開啟寶箱（血月降臨進行中）。', stale: '資料同步中，請再試一次。', noitem: '背包裡沒有血月古龍狩獵寶箱。', full: '背包空間不夠：先整理背包，寶箱還在。', bad: '開啟失敗，請再試一次。', net: '連線不穩，寶箱沒有被開啟，請再試一次。' }
    const S = { inbag: true, busy: false, rid: '', im: null, imo: null, w: null, raf: 0, a: null }
    const img = (u) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = E.aurl(u) })
    const view = () => E.chest() || null
    const testMode = () => !S.inbag // 每次打開視窗時決定（背包有寶箱＝正式流程）
    const left = () => (testMode() ? ((view() || {}).tn | 0) : E.bagCount('wbchest'))
    const pct = (v) => (Math.round(+v * 100) / 100).toString() + '%'
    // 機率說明（背包道具的說明也用這一行）：白 0%・綠 10%・藍 37.5%・紫 45%・紅 7.5%
    function oddsTxt(c) {
        c = c || view(); if (!c || !Array.isArray(c.pq)) return ''
        return c.pq.map((v, q) => (q <= 4 || +v > 0 ? `${QN[q]} ${pct(v)}` : '')).filter(Boolean).join('・')
    }
    function bagTxt(c) {
        c = c || view(); if (!c || !Array.isArray(c.bag)) return ''
        const out = []
        for (const g of c.bag) for (const e of (g && g[1]) || []) { const it = E.ITEMS[e[0]]; if (it) out.push(`${it.name} ${e[2] === e[3] ? '×' + e[2] : e[2] + '～' + e[3]}`) }
        return out.join('、')
    }
    // 背包道具的說明跟著伺服器的設定（每次拿到 wb_info 就更新一次）
    const BASE = '討伐血月古龍的戰利品，回到村莊才能開啟。'
    function sync() {
        const it = E.ITEMS.wbchest; if (!it) return
        const o = oddsTxt(), b = bagTxt()
        it.desc = BASE + (o ? `必定獲得 1 件裝備：${o}。` : '') + (b ? `另附${b}。` : '') + '不能交易、出售或丟棄。'
    }
    const rid = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return 'c' + Array.from(a, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 22) }

    // ───────── 視窗
    function css() {
        if ($('#wbxCss')) return
        const st = document.createElement('style'); st.id = 'wbxCss'
        st.textContent = `#wbx{position:fixed;inset:0;z-index:62;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 40%,#3a060cdd,#050102f2 70%)}
#wbx .bx{position:relative;width:min(94vw,440px);max-height:96vh;overflow:auto;padding:12px 14px 14px;text-align:center;color:#f1dccb}
#wbx canvas{display:block;margin:0 auto;width:min(84vw,340px);height:auto;touch-action:manipulation}
#wbx h2{margin:2px 0 2px;font-size:22px;letter-spacing:4px;color:#ffd0c0;text-shadow:0 0 14px #ff2a2a}
#wbx .od{display:flex;flex-wrap:wrap;gap:5px;justify-content:center;margin:6px 0 2px}#wbx .od span{padding:3px 8px;border-radius:12px;background:#1c0a0c;border:1px solid #4a2024;font:bold 13px inherit;font-variant-numeric:tabular-nums}
#wbx .sub{font-size:12.5px;color:#c9a08e;margin:2px 0 6px}#wbx .msg{min-height:20px;font-size:14px;color:#ffb89a;margin:4px 0}
#wbx .rw{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;align-items:center;margin:6px 0;min-height:10px}#wbx .rw .it{display:flex;align-items:center;gap:6px;padding:4px 10px 4px 4px;border-radius:8px;background:#1c0c0e;border:1px solid #5a2a2a;font:bold 14px inherit;animation:wbxIn .45s ease-out both}
#wbx .rw .it.big{padding:6px 14px 6px 6px;font-size:16px;border-width:2px}#wbx .rw .it .slot{transform:scale(.9)}
@keyframes wbxIn{0%{opacity:0;transform:translateY(14px) scale(.8)}100%{opacity:1;transform:none}}
#wbx .row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:8px}#wbx button{min-height:50px;min-width:130px;padding:8px 18px;border-radius:9px;border:1px solid #b9483f;background:#3a0c10;color:#fff;font:bold 16px inherit;cursor:pointer}
#wbx button.go{background:linear-gradient(#c02a2e,#6a1014);border-color:#ff9a80;box-shadow:0 0 16px #ff3a3a66}#wbx button:disabled{opacity:.45;cursor:default}
#wbx .x{position:absolute;right:0;top:0;min-width:46px;min-height:46px;border:0;background:none;font-size:22px;color:#e2c8b6}
#wbx .n{font-size:13px;color:#e2c8b6}#wbx .tst{margin-top:8px;font-size:12px;color:#c9a08e}
@media (max-height:520px){#wbx .bx{width:min(96vw,780px);display:grid;grid-template-columns:auto 1fr;column-gap:14px;align-items:center;padding:6px 10px}#wbx canvas{grid-column:1;grid-row:1/span 9;width:auto;height:min(78vh,300px)}#wbx .bx>*:not(canvas){grid-column:2}#wbx h2{font-size:19px}#wbx .rw{margin:2px 0}#wbx .row{margin-top:4px}#wbx button{min-height:44px}#wbx .x{grid-column:auto;right:0;top:0}}`
        document.head.appendChild(st)
    }
    async function open() {
        if (!E.acct()) return E.toast('要登入帳號才能開啟寶箱。', true)
        if (E.state !== 'town') return E.toast('回到村莊才能開啟血月古龍狩獵寶箱。', true)
        if (!view()) await E.info(true)
        const c = view()
        if (!c || !c.on) return E.toast(WHY.off, true)
        sync(); close(); css(); E.hideTip()
        S.inbag = !E.beta || E.bagCount('wbchest') > 0
        if (!S.im) [S.im, S.imo] = await Promise.all([img('items/wbchest.png?v=1'), img('items/wbchest_open.png?v=1')])
        const w = document.createElement('div'); w.id = 'wbx'; S.w = w
        w.innerHTML = `<div class="bx"><button class="x" data-a="x" aria-label="關閉">✕</button><h2>血月古龍狩獵寶箱</h2>
<div class="od">${(c.pq || []).map((v, q) => (q <= 4 || +v > 0 ? `<span style="color:${(E.RARITY[q] || [])[1]}">${QN[q]} ${pct(v)}</span>` : '')).join('')}</div>
<div class="sub">必定 1 件裝備${bagTxt(c) ? '・另附 ' + E.esc(bagTxt(c)) : ''}</div>
<canvas width="340" height="300"></canvas><div class="rw"></div><div class="msg"></div>
<div class="row"><button class="go" data-a="go">開啟</button><button data-a="x">關閉</button></div><div class="n"></div>${testMode() && E.tester() ? '<div class="tst">測試服：測試寶箱只顯示結果，不會進背包。<button data-a="t" style="min-height:40px;min-width:0;font-size:13px;margin-left:6px">領 5 個測試寶箱</button></div>' : ''}</div>`
        document.body.appendChild(w)
        w.addEventListener('click', (e) => { if (e.target === w) return close(); const a = e.target.closest('[data-a]'); if (!a) return; if (a.dataset.a === 'x') close(); else if (a.dataset.a === 'go') go(); else if (a.dataset.a === 't') testGive() })
        S.a = { ph: 0, t0: performance.now(), q: -1, burst: 0, parts: [], res: null }
        hud(); loop()
    }
    function close() { if (S.w) S.w.remove(); S.w = null; cancelAnimationFrame(S.raf); if (E.renderBag) try { E.renderBag() } catch (_) { } }
    function hud() {
        if (!S.w) return
        const n = left(), b = S.w.querySelector('[data-a="go"]')
        S.w.querySelector('.n').textContent = `${testMode() ? '測試寶箱' : '持有'}：${n} 個`
        b.disabled = S.busy || n <= 0; b.textContent = S.a && S.a.ph >= 3 ? (n > 0 ? '再開一個' : '已經開完了') : '開啟'
    }
    async function testGive() {
        const r = await E.rpc('wb_chest_test', { p_n: 5 }).catch(() => null)
        if (r && r.ok) { const c = view(); if (c) c.tn = r.tn; msg(`已領取 ${r.n} 個測試寶箱`) } else msg('測試寶箱最多同時 20 個（先開完）。')
        hud()
    }
    const msg = (t) => { const m = S.w && S.w.querySelector('.msg'); if (m) m.textContent = t || '' }

    // ───────── 開箱：先上傳本機進度（正式站要比對存檔版本），同一個 rid 斷線重試；演出和請求同時進行
    async function go() {
        if (S.busy || !S.w) return
        if (left() <= 0) return msg(WHY.noitem)
        if (!testMode() && E.bagFree() < 1) return msg(WHY.full)
        S.busy = true; msg(''); S.w.querySelector('.rw').innerHTML = ''
        S.a = { ph: 1, t0: performance.now(), q: -1, burst: 0, parts: [], res: null }; hud()
        E.tone(110, 1.1, 'sawtooth', 0.04, 60)
        const id = S.rid || (S.rid = rid())
        let r = null
        try {
            for (let i = 0; i < 25 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) }
            if (E.ACCT.dirty && !testMode()) r = { ok: false, reason: 'stale' }
            else for (let k = 0; k < 3; k++) { // 網路錯誤：用同一個 rid 重送（伺服器只會開一次）
                try { r = await E.rpc('wb_chest_open', { p_rev: E.ACCT.rev, p_rid: id }); break } catch (x) { r = { ok: false, reason: 'net' }; await E.fgWait(600 * (k + 1) + Math.random() * 400) }
            }
        } catch (x) { r = { ok: false, reason: 'net' } }
        if (r && r.ok) {
            S.rid = '' // 這一箱已經結算；下一箱用新的 rid
            if (r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta() }
            const c = view(); if (c && r.test) c.tn = r.left | 0
            S.a.res = r; S.a.q = r.q | 0
        } else {
            if (r && r.reason !== 'net') S.rid = '' // 明確被拒絕（沒有開）：下一次用新的 rid；網路錯誤保留 rid，下次重試同一箱
            if (r && r.reason === 'stale' && typeof r.rev === 'number' && !testMode()) { E.cloudTouch(); E.cloudPush() }
            S.a = { ph: 0, t0: performance.now(), q: -1, burst: 0, parts: [], res: null }
            msg(WHY[(r && r.reason) || 'net'] || WHY.net); E.tone(180, 0.2, 'square', 0.05)
        }
        S.busy = false; hud()
    }
    // 開出來之後：品質光柱、道具浮出、音效（紅色另外加震動與金環）
    function reveal(r) {
        const rw = S.w && S.w.querySelector('.rw'); if (!rw) return
        let h = ''
        for (const k of r.gear || []) { const I = E.ITEMS[k]; if (I) h += `<div class="it big" style="border-color:${(E.RARITY[I.q | 0] || [])[1]}">${E.ico(I)}<span style="color:${(E.RARITY[I.q | 0] || [])[1]}">${E.esc(I.name)}</span></div>` }
        ;(r.bag || []).forEach((b, i) => { const I = E.ITEMS[b[0]]; if (I) h += `<div class="it" style="animation-delay:${0.25 + i * 0.15}s">${E.ico(I)}<span>${E.esc(I.name)} ×${b[1]}</span></div>` })
        rw.innerHTML = h
        if (r.bc && E.bcSend) E.bcSend(r.bc) // 紫色以上：揭曉之後才發世界廣播
        msg(r.dup ? '這一箱之前已經開過了（結果如上）。' : '')
        const q = r.q | 0
        E.tone(523, 0.18, 'triangle', 0.08); E.tone(784, 0.3, 'triangle', 0.08, 0, 0.1)
        if (q >= 3) { E.tone(1047, 0.6, 'triangle', 0.08, 0, 0.22); E.tone(1568, 0.8, 'sine', 0.05, 0, 0.36) }
        if (q >= 4) { E.tone(196, 1.6, 'sine', 0.12, 120); E.tone(1319, 1.2, 'triangle', 0.07, 0, 0.5); try { navigator.vibrate && navigator.vibrate([60, 40, 120]) } catch (_) { } }
        if (E.refreshMenu) E.refreshMenu()
    }

    // ───────── 演出（canvas 340×300）
    // ph 0 等待：寶箱輕輕起伏、血月光暈；ph 1 蓄力：越來越劇烈的搖晃、箱縫透出紅光（至少 1.1 秒，等伺服器回應）；
    // ph 2 爆開：白閃、換成打開的寶箱、品質色光柱與粒子；ph 3 結果停留（光柱慢慢收、粒子持續飄）
    function loop() {
        cancelAnimationFrame(S.raf)
        const cv = S.w && S.w.querySelector('canvas'); if (!cv) return
        const c = cv.getContext('2d'), W = 340, H = 300, cx = W / 2, cy = 190
        const step = () => {
            if (!S.w || !cv.isConnected) return
            S.raf = requestAnimationFrame(step)
            const A = S.a, now = performance.now(), t = now / 1000, el = (now - A.t0) / 1000, k60 = Math.min(4, (now - (S.last || now)) / 16.7) || 1; S.last = now // 用經過的時間計算（掉幀時演出長度不變）
            if (A.ph === 1 && A.res && el > 1.1) { A.ph = 2; A.t0 = now; A.bAt = now; burst(A); reveal(A.res) }
            if (A.ph === 2 && el > 0.9) { A.ph = 3; hud() }
            c.clearRect(0, 0, W, H)
            const qc = A.q >= 0 ? (E.RARITY[A.q] || E.RARITY[0])[1] : '#ff3a3a'
            // 血月
            const mg = c.createRadialGradient(cx, 84, 6, cx, 84, 120); mg.addColorStop(0, 'rgba(255,150,130,0.55)'); mg.addColorStop(0.35, 'rgba(200,20,40,0.35)'); mg.addColorStop(1, 'rgba(60,0,10,0)')
            c.fillStyle = mg; c.beginPath(); c.arc(cx, 84, 120, 0, TAU); c.fill()
            // 光柱（品質色；紅色更高更寬）
            if (A.ph >= 2) {
                const u = A.ph === 2 ? clamp(el / 0.35, 0, 1) : 1, fade = A.ph === 3 ? 0.55 + 0.15 * Math.sin(t * 3) : 1, wd = (A.q >= 4 ? 70 : A.q >= 3 ? 54 : 40) * u
                c.globalCompositeOperation = 'lighter'
                const g = c.createLinearGradient(0, cy, 0, 0); g.addColorStop(0, hexA(qc, 0.9 * fade)); g.addColorStop(0.6, hexA(qc, 0.35 * fade)); g.addColorStop(1, hexA(qc, 0))
                c.fillStyle = g; c.fillRect(cx - wd / 2, 0, wd, cy); c.fillStyle = `rgba(255,255,255,${0.5 * fade})`; c.fillRect(cx - wd / 10, 0, wd / 5, cy)
                if (A.q >= 4) for (let i = 0; i < 3; i++) { const rr = ((t * 60 + i * 50) % 150) + 20; c.strokeStyle = `rgba(255,210,120,${1 - rr / 170})`; c.lineWidth = 3; c.beginPath(); c.ellipse(cx, cy + 8, rr, rr * 0.35, 0, 0, TAU); c.stroke() }
                c.globalCompositeOperation = 'source-over'
            }
            // 寶箱
            const im = A.ph >= 2 ? S.imo || S.im : S.im, k = 3.2 // 64px 原圖放大 3.2 倍（像素保持銳利）
            let sx = 0, sy = Math.sin(t * 2) * 3, rot = 0
            if (A.ph === 1) { const p = clamp(el / 1.1, 0, 1), m = 1 + p * 5; sx = (Math.random() - 0.5) * m * 2; sy = (Math.random() - 0.5) * m; rot = (Math.random() - 0.5) * 0.06 * p }
            c.fillStyle = 'rgba(0,0,0,0.45)'; c.beginPath(); c.ellipse(cx, cy + 34, 80, 16, 0, 0, TAU); c.fill()
            // 箱子的紅光（等待時呼吸、蓄力時越來越亮）
            const gl = A.ph === 0 ? 0.25 + 0.12 * Math.sin(t * 2.4) : A.ph === 1 ? 0.3 + clamp(el / 1.1, 0, 1) * 0.7 : 0.5
            c.globalCompositeOperation = 'lighter'; const hg = c.createRadialGradient(cx, cy, 10, cx, cy, 130); hg.addColorStop(0, hexA(A.ph >= 2 ? qc : '#ff2a3a', gl)); hg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = hg; c.fillRect(cx - 140, cy - 140, 280, 280); c.globalCompositeOperation = 'source-over'
            if (im) { c.save(); c.imageSmoothingEnabled = false; c.translate(cx + sx, cy + sy); c.rotate(rot); c.drawImage(im, -32 * k, -40 * k, 64 * k, 64 * k); c.restore() }
            else { c.fillStyle = '#5a0a12'; c.fillRect(cx - 70, cy - 50, 140, 90) }
            // 蓄力：箱縫射出的光
            if (A.ph === 1) { const p = clamp(el / 1.1, 0, 1); c.globalCompositeOperation = 'lighter'; for (let i = 0; i < 7; i++) { const a = -Math.PI / 2 + (i - 3) * 0.28 + Math.sin(t * 7 + i) * 0.05, L = 40 + p * 110; c.strokeStyle = `rgba(255,${120 + i * 15},100,${0.25 + p * 0.5})`; c.lineWidth = 3 + p * 3; c.beginPath(); c.moveTo(cx, cy - 34); c.lineTo(cx + Math.cos(a) * L, cy - 34 + Math.sin(a) * L); c.stroke() } c.globalCompositeOperation = 'source-over' }
            // 粒子
            c.globalCompositeOperation = 'lighter'
            for (let i = A.parts.length - 1; i >= 0; i--) { const p = A.parts[i]; p.t += k60 / 60; p.x += p.vx * k60; p.y += p.vy * k60; p.vy += 0.05 * k60; p.vx *= Math.pow(0.985, k60); if (p.t > p.l) { A.parts.splice(i, 1); continue } c.fillStyle = hexA(p.c, 1 - p.t / p.l); c.fillRect(p.x, p.y, p.s, p.s) }
            if (A.ph === 3 && A.parts.length < 40 && Math.random() < 0.5) A.parts.push({ x: cx + (Math.random() - 0.5) * 60, y: cy - 20, vx: (Math.random() - 0.5) * 0.4, vy: -0.6 - Math.random() * 1.2, t: 0, l: 1.6, s: 3, c: qc })
            if (A.ph === 0 && Math.random() < 0.2) A.parts.push({ x: cx + (Math.random() - 0.5) * 120, y: cy + 20, vx: 0, vy: -0.4 - Math.random() * 0.5, t: 0, l: 2, s: 2, c: '#ff5a4a' })
            c.globalCompositeOperation = 'source-over'
            // 爆開的白閃
            const fl = A.bAt ? 1 - (now - A.bAt) / 320 : 0; if (fl > 0) { c.fillStyle = `rgba(255,240,230,${fl})`; c.fillRect(0, 0, W, H) }
        }
        step()
    }
    function burst(A) {
        const cx = 170, cy = 160, qc = (E.RARITY[A.q] || E.RARITY[0])[1], n = A.q >= 4 ? 110 : A.q >= 3 ? 80 : 50
        for (let i = 0; i < n; i++) { const a = Math.random() * TAU, v = 1.5 + Math.random() * (A.q >= 4 ? 6 : 4.5); A.parts.push({ x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2.5, t: 0, l: 0.8 + Math.random() * 0.9, s: 2 + (Math.random() * 3 | 0), c: i % 3 ? qc : '#fff2e0' }) }
        if (A.q >= 4 && E.shake) E.shake(10)
    }
    function hexA(h, a) { a = clamp(a, 0, 1); if (h[0] !== '#') return h; const n = parseInt(h.slice(1, 7), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})` }
    return { open, close, sync, oddsTxt, get busy() { return S.busy } }
}
