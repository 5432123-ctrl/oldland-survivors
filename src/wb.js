// OLDLAND Survivors — 世界 BOSS「血月降臨」（PLAN-006）：用戶端。
// 古龍的生命、階段、部位、出招、鎮龍弩、救援、勝負都由伺服器服務決定（tools/worldboss/），每秒 8 份快照經大廳中繼送給全場；
// 這裡負責：村莊的預告（天色、活動徽章、預告卡、裂隙）、戰場畫面（古龍的骨架動畫、登場與擊殺演出、技能特效）、
// 自己的走位與受擊判定（照預警圈結算，和全遊戲一樣）、把自己的狀態與「對各部位的累計傷害」送給伺服器。
// 戰鬥中不呼叫資料庫：進場一次（wb_join）、結束後領獎一次（wb_claim）。封包格式與簽章在 src/wbdef.js（伺服器共用）。
; (function () {
    'use strict'
    window.OLWBoss = function (E) {
        const DEF = window.OL_WBDEF; if (!DEF) return null
        const { D, ed, macKey, mac, chainStep, packIn } = DEF, ST = D.ST, $ = E.$, clamp = E.clamp, TAU = Math.PI * 2, tdec = new TextDecoder()
        const lerp = (a, b, k) => a + (b - a) * k, smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x) }, fr = (x) => x - Math.floor(x), hsh = (i) => fr(Math.sin(i * 127.1 + 3.7) * 43758.5453)
        const BX = D.boss[0], BY = D.boss[1], SC = D.SC
        let ZF = 0.7 // 戰鬥中的鏡頭倍率（拉遠：古龍很大；手機橫向畫面矮，拉遠少一點，自己的角色才不會太小）
        const RIFT = { x: 950, y: 700 } // 村莊廣場（噴水池南側）
        const TIER = ['', '討伐者', '勇者', '英雄'], TITLE = { dmg: '破軍', mech: '鎮龍者', res: '不倒者', last: '最後一擊' }
        const WHY = { banned: '帳號已被停權。', restart: '伺服器已經更新，請重新整理頁面。', ops: '活動維護中，暫時不能進入。', off: '血月降臨目前沒有開放。', need: '要先通關「哥布林之夜・普通」才能參加血月降臨。',
            none: '裂隙已經關閉了。', early: '裂隙還沒有打開。', late: '已經超過進場時間（開戰 10 分鐘後不能再加入）。', full: '戰場已經滿了。', wait: '裂隙正在成形，請稍等幾秒再進入。', net: '連不上伺服器，請再試一次。', busy: '已經有一場還沒結束的場次。' }

        // ───────────────────────── 美術：古龍的圖層（tools/worldboss/cut-dragon.py 切出來的；座標是 512×512 母圖上的位置） ─────────────────────────
        const PROP = { bz: 'prop_ballista', pil: 'prop_pillar' } // 鎮龍弩、月石柱（PixelLab）
        const ART = { body: [130, 146], wl: [5, 50], wr: [320, 50], tail: [180, 95], head: [188, 248], wl_b: [5, 50], wr_b: [320, 50], head_b: [188, 248], glow: [166, 152], glow_h: [188, 248], sil: [5, 50] }
        const IM = {}; let artReq = null
        function art() { // 進場前下載（11 張，共約 150 KB）；戰鬥中不再下載任何東西
            if (artReq) return artReq
            const v = ((document.querySelector('script[src*="wb.js?v="]') || {}).src || '').split('?v=')[1] || ''
            artReq = Promise.all(Object.keys(ART).map((k) => ['drg_' + k, k]).concat(Object.keys(PROP).map((k) => [PROP[k], k])).map(([f, k]) => new Promise((ok) => { const im = new Image(); im.onload = () => { IM[k] = im; ok(true) }; im.onerror = () => ok(false); im.src = 'assets/v2/wb/' + f + '.png' + (v ? '?v=' + v : '') }))).then((a) => { const all = a.every(Boolean); if (!all) artReq = null; return all })
            return artReq
        }

        // ───────────────────────── 村莊：排程、預告、裂隙 ─────────────────────────
        const W = { info: null, skew: 0, at: -1e9, busy: false, said: {}, point: false, joinBusy: false, cardOpen: false, near: false }
        let B = null
        const now = () => Date.now() + W.skew
        const acct = () => E.acct()
        // 目前相關的場次時間：{ t0, gather, intro, late, pre, live（伺服器已經有這一場）, kind }
        function sched() {
            const I = W.info; if (!I || !I.on) return null
            if (I.ev) return { t0: I.ev.t0, gather: I.ev.gather, intro: I.ev.intro, late: I.ev.late, pre: I.ev.kind === 'test' ? 600 : I.pre, live: true, kind: I.ev.kind, state: I.ev.state, st: I.ev.st }
            if (!I.next) return null
            return { t0: I.next, gather: 300, intro: 25, late: 600, pre: I.pre, live: false, kind: 'weekly', state: '' }
        }
        // none 還早｜far（24 小時內：徽章顯示倒數）｜pre（預告期間：天色變紅）｜open（裂隙開著，可以進場）｜shut（戰鬥中但不能再加入）
        function phase() {
            const s = sched(); if (!s) return 'none'
            const t = now(), end = s.t0 + (s.gather + s.intro + s.late) * 1000
            if (t < s.t0 - 115200000) return 'none' // 前一天中午（開場前 32 小時）起，活動徽章顯示倒數
            if (t < s.t0 - s.pre * 1000) return 'far'
            if (t < s.t0) return 'pre'
            if (t < end && (s.live ? s.state !== 'sched' || t < s.t0 + 90000 : t < s.t0 + 90000)) return 'open'
            if (t < s.t0 + (s.gather + s.intro + 900) * 1000 && s.live) return 'shut'
            return 'none'
        }
        const omen = () => { const s = sched(), p = phase(); return !s ? 0 : p === 'pre' ? clamp(1 - (s.t0 - now()) / (s.pre * 1000), 0.08, 1) : p === 'open' || p === 'shut' ? 1 : 0 }
        function poll(force) {
            if (W.busy || !acct()) return
            const p = phase(), every = p === 'open' || p === 'shut' ? 12000 : p === 'pre' ? 30000 : 300000
            if (!force && performance.now() - W.at < every) return
            W.busy = true; W.at = performance.now()
            const t0 = Date.now()
            E.rpc('wb_info').then((r) => {
                W.busy = false
                if (!r || !r.ok) { W.info = null; chip(); return }
                if (r.now) W.skew = r.now + (Date.now() - t0) / 2 - Date.now()
                W.info = r; chip(); cardAuto()
                if (r.claim && r.claim.length && !B && !W.claimBusy && E.state === 'town') lateClaim(r.claim[0])
            }, (x) => { W.busy = false; if (E.noFn(x)) W.info = null }) // 伺服器還沒有這個功能：當作沒開
        }
        const fmtLeft = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}` }
        function dom() {
            if ($('#wbChip')) return
            const st = document.createElement('style')
            st.textContent = `#wbChip{position:absolute;pointer-events:auto;left:50%;top:calc(64px + env(safe-area-inset-top));transform:translateX(-50%);z-index:6;padding:7px 16px;min-height:38px;border-radius:19px;border:1px solid #a3262a;background:linear-gradient(#3a0b10e8,#1a0508e8);color:#ffd9c8;font:bold 14px/1.2 inherit;letter-spacing:1px;box-shadow:0 0 14px #c8202a66;cursor:pointer;white-space:nowrap}
#wbChip.open{animation:wbPulse 1.6s infinite;border-color:#ff5a4a;color:#fff}#wbChip b{color:#ff8a70;margin-left:6px;font-variant-numeric:tabular-nums}
@keyframes wbPulse{50%{box-shadow:0 0 26px #ff3a3acc}}
#wbEnter{position:absolute;pointer-events:auto;left:50%;bottom:calc(96px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:7;min-width:220px;min-height:52px;padding:10px 26px;border-radius:10px;border:2px solid #ff6a5a;background:linear-gradient(#7a1418,#3a070b);color:#fff;font:bold 18px inherit;letter-spacing:2px;box-shadow:0 0 22px #ff2a2a88;cursor:pointer}
#wbCard{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#000a}
#wbCard .wbc{position:relative;width:min(92vw,430px);max-height:92vh;overflow:auto;padding:18px 18px 16px;border:1px solid #8a2024;border-radius:12px;background:radial-gradient(circle at 50% 22%,#5a0d12,#16060a 72%);color:#f1dccb;text-align:center;box-shadow:0 0 50px #c8101888}
#wbCard canvas{display:block;margin:0 auto 4px;width:min(60vw,240px);height:auto}#wbCard h2{margin:2px 0 4px;font-size:26px;letter-spacing:6px;color:#ffd0c0;text-shadow:0 0 14px #ff2a2a}
#wbCard .cd{font:bold 34px/1.1 inherit;color:#fff;font-variant-numeric:tabular-nums;text-shadow:0 0 12px #ff4a3a}#wbCard p{margin:6px 0;font-size:14.5px;line-height:1.6;color:#e2c8b6}
#wbCard .row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:12px}#wbCard button{min-height:46px;min-width:120px;padding:8px 18px;border-radius:8px;border:1px solid #b9483f;background:#4a1014;color:#fff;font:bold 15px inherit;cursor:pointer}
#wbCard button.go{background:linear-gradient(#b0262a,#6a1014);border-color:#ff8a70}#wbCard .x{position:absolute;right:6px;top:6px;min-width:44px;min-height:44px;border:0;background:none;font-size:20px;color:#e2c8b6}
#wbCard .tst{margin-top:10px;padding-top:10px;border-top:1px dashed #6a2a2a;font-size:12.5px;color:#c9a08e}
#wbRes{position:fixed;inset:0;z-index:58;display:flex;align-items:center;justify-content:center;background:#0009}
#wbRes .wbc{width:min(94vw,520px);max-height:92vh;overflow:auto;padding:18px;border-radius:12px;border:1px solid #8a2024;background:linear-gradient(#2a0a0e,#120507);color:#f1dccb;text-align:center}
#wbRes h2{margin:0 0 4px;font-size:28px;letter-spacing:6px}#wbRes h2.win{color:#ffd76a;text-shadow:0 0 16px #ff8a2a}#wbRes h2.fail{color:#b9a9a0}
#wbRes .tier{font:bold 22px inherit;margin:8px 0 2px;color:#fff}#wbRes .tt{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:10px 0;font-size:13.5px}#wbRes .tt div{padding:6px;border-radius:6px;background:#3a1216}#wbRes .tt b{display:block;color:#ffb89a;font-size:12px}
#wbRes .loot{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin:8px 0}#wbRes .loot span{padding:5px 10px;border-radius:6px;background:#1c0c0e;border:1px solid #5a2a2a;font-size:13.5px}
#wbRes .heart{margin:8px 0;padding:8px;border-radius:8px;background:radial-gradient(#6a0a12,#2a0508);color:#ffd0c0;font-weight:bold}#wbRes .note{font-size:12.5px;color:#b9988a;margin-top:6px}
#wbRes button{margin-top:12px;min-height:48px;min-width:200px;border-radius:8px;border:1px solid #ff8a70;background:linear-gradient(#b0262a,#6a1014);color:#fff;font:bold 16px inherit;cursor:pointer}
#wbCamp{position:absolute;pointer-events:auto;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:7;min-height:50px;padding:8px 22px;border-radius:9px;border:1px solid #c9b48a;background:#2a2016ee;color:#ffe9c0;font:bold 16px inherit;cursor:pointer}
@media (max-height:420px){#wbCard canvas{width:120px}#wbCard h2{font-size:20px}#wbCard .cd{font-size:26px}#wbCard p{font-size:13px;margin:3px 0}#wbEnter{bottom:calc(70px + env(safe-area-inset-bottom))}}`
            document.head.appendChild(st)
            const town = $('#town'), hud = $('#hud')
            const c = document.createElement('button'); c.id = 'wbChip'; c.className = 'hidden'; c.onclick = () => card(true); town.appendChild(c)
            const en = document.createElement('button'); en.id = 'wbEnter'; en.className = 'hidden'; en.textContent = '進入血月裂隙'; en.onclick = () => enter(); town.appendChild(en)
            const cp = document.createElement('button'); cp.id = 'wbCamp'; cp.className = 'hidden'; cp.textContent = '退回營地重生'; cp.onclick = () => { if (B) { B.camp = true; E.show('#wbCamp', false) } }; hud.appendChild(cp)
        }
        function chip() {
            const el = $('#wbChip'); if (!el) return
            const p = phase(), s = sched(), on = !!s && p !== 'none' && E.state === 'town'
            el.classList.toggle('hidden', !on); if (!on) return
            el.classList.toggle('open', p === 'open')
            const h = p === 'open' ? '血月裂隙已開啟<b>前往廣場</b>' : p === 'shut' ? '血月降臨<b>討伐進行中</b>' : `血月降臨<b>${fmtLeft(s.t0 - now())}</b>`
            if (el.innerHTML !== h) el.innerHTML = h
        }
        // 預告卡：預告期間第一次進村莊自動跳一次（每一場一次）；之後點活動徽章再看
        function cardAuto() { const s = sched(), p = phase(); if (!s || (p !== 'pre' && p !== 'open') || E.state !== 'town' || B) return; let k = ''; try { k = localStorage.getItem('ol_wb_card') || '' } catch (e) { } if (k === String(s.t0)) return; try { localStorage.setItem('ol_wb_card', String(s.t0)) } catch (e) { } card(false) }
        function card(manual) {
            const s = sched(); if (!s) return
            closeCard(); art()
            const w = document.createElement('div'); w.id = 'wbCard'
            const I = W.info, tester = I && I.tester
            w.innerHTML = `<div class="wbc"><button class="x" data-a="x" aria-label="關閉">✕</button><canvas width="300" height="230"></canvas><h2>血月降臨</h2><div class="cd"></div><p class="d"></p>
<div class="row"><button class="go" data-a="go">前往裂隙</button><button data-a="x">知道了</button></div>${tester ? '<div class="tst">測試服：<button data-a="t">排一場測試場（45 秒後開裂隙）</button><div class="tm"></div></div>' : ''}</div>`
            document.body.appendChild(w); W.cardOpen = true
            w.addEventListener('click', (e) => { if (e.target === w) return closeCard(); const a = e.target.closest('[data-a]'); if (!a) return
                if (a.dataset.a === 'x') closeCard(); else if (a.dataset.a === 'go') { W.point = true; closeCard() } else if (a.dataset.a === 't') testEv(w) })
            const cv = w.querySelector('canvas'), c = cv.getContext('2d'); let raf = 0
            const draw = () => {
                if (!w.isConnected) return; raf = requestAnimationFrame(draw)
                const t = performance.now() / 1000, s2 = sched(), p = phase(); c.clearRect(0, 0, 300, 230)
                const g = c.createRadialGradient(150, 96, 10, 150, 96, 120); g.addColorStop(0, '#ffb09a'); g.addColorStop(0.45, '#c8202a'); g.addColorStop(0.62, '#5a0a10'); g.addColorStop(1, 'rgba(40,0,6,0)')
                c.fillStyle = g; c.beginPath(); c.arc(150, 96, 120, 0, TAU); c.fill()
                if (IM.sil) { const k = 0.42 + Math.sin(t * 0.9) * 0.012; c.drawImage(IM.sil, 150 - 256 * k + ART.sil[0] * k, 14 + Math.sin(t * 1.3) * 3 + ART.sil[1] * k * 0.2, IM.sil.width * k, IM.sil.height * k) }
                const cd = w.querySelector('.cd'), d = w.querySelector('.d'); if (!s2) return
                const tx = p === 'open' ? '裂隙已開啟' : p === 'shut' ? '討伐進行中' : fmtLeft(s2.t0 - now()); if (cd.textContent !== tx) cd.textContent = tx
                const dx = p === 'open' ? '村莊廣場的地面裂開了。走進血月裂隙，和所有冒險者一起討伐血月古龍。' : p === 'shut' ? '這一場已經不能再加入了。' : '血月升起時，古龍會降臨在月蝕裂谷。裂隙會在村莊廣場打開——所有冒險者一起討伐。' + (I && I.can === false ? '（要先通關「哥布林之夜・普通」）' : '')
                if (d.textContent !== dx) d.textContent = dx
            }
            draw()
        }
        function closeCard() { const w = $('#wbCard'); if (w) w.remove(); W.cardOpen = false }
        function testEv(w) { const m = w.querySelector('.tm'); m.textContent = '排程中…'; E.rpc('wb_test', { p_in: 45, p_gather: 40 }).then((r) => { m.textContent = r && r.ok ? '已排程：45 秒後裂隙打開（伺服器服務要在執行中）。' : WHY[(r && r.reason) || 'net'] || '排程失敗'; poll(true) }, () => { m.textContent = WHY.net }) }
        // 系統預告（每則一次；用伺服器時間差在本機計算，不查伺服器——在副本裡也一樣）
        const MARKS = [[3600, '血月正在升起——一小時後，古龍將降臨月蝕裂谷。'], [1800, '血月已過中天：30 分鐘後血月裂隙將在村莊廣場開啟。'], [600, '天色轉紅：10 分鐘後血月裂隙開啟。'], [300, '大地在震動……5 分鐘後血月裂隙開啟，請準備回到村莊。'], [0, '血月裂隙已在村莊廣場開啟！走進裂隙，討伐血月古龍。']]
        function marks() {
            const s = sched(); if (!s || B) return
            const t = now()
            for (const [sec, tx] of MARKS) {
                const at = s.t0 - sec * 1000, k = s.t0 + ':' + sec
                if (sec > s.pre || W.said[k] || t < at || t > at + 60000) continue
                W.said[k] = 1
                E.chatLine('sys', '', '🌑 ' + tx)
                if (E.state === 'town' || sec <= 300) { E.banner('🌑 ' + (sec === 0 ? '血月裂隙已開啟' : sec >= 60 ? `血月降臨・${sec / 60} 分鐘後` : '血月降臨')); E.tone(98, 1.2, 'sawtooth', 0.06, -30); E.tone(196, 0.9, 'sine', 0.05, -40, 0.15) }
            }
        }
        setInterval(() => { try { marks(); if (E.state === 'town') chip() } catch (e) { } }, 1000)
        function townTick(dt) {
            poll(false)
            const p = phase(), T = E.town.p
            const near = p === 'open' && Math.hypot(T.x - RIFT.x, (T.y - RIFT.y) * 1.4) < 78
            if (near !== W.near) { W.near = near; E.show('#wbEnter', near && !W.joinBusy); if (near) W.point = false }
        }
        function town() { stop(); W.at = -1e9; chip(); E.show('#wbEnter', false); W.near = false }
        // 村莊的畫面：天色、血月、落燼、裂隙（世界座標，接在日夜之後畫）
        function townDraw(L, Tp, vw, vh, t) {
            const k = omen(), c = E.ctx; if (k <= 0) return
            c.save()
            c.globalCompositeOperation = 'multiply'; c.fillStyle = `rgb(${255 - 30 * k | 0},${255 - 105 * k | 0},${255 - 105 * k | 0})`; c.fillRect(L, Tp, vw, vh)
            c.globalCompositeOperation = 'source-over'
            // 血月：掛在畫面右上（跟著畫面，不跟著地圖），越接近越紅、越大
            const mx = L + vw - 110, my = Tp + 96, mr = 46 + 22 * k
            let g = c.createRadialGradient(mx, my, mr * 0.2, mx, my, mr * 2.6); g.addColorStop(0, `rgba(255,${150 - 90 * k | 0},${130 - 90 * k | 0},${0.35 + 0.3 * k})`); g.addColorStop(1, 'rgba(120,0,10,0)')
            c.fillStyle = g; c.fillRect(mx - mr * 3, my - mr * 3, mr * 6, mr * 6)
            c.fillStyle = `rgb(${255 - 40 * k | 0},${225 - 170 * k | 0},${200 - 165 * k | 0})`; c.beginPath(); c.arc(mx, my, mr, 0, TAU); c.fill()
            c.fillStyle = `rgba(40,0,8,${0.75 * k})`; c.beginPath(); c.arc(mx - mr * (1.7 - 1.25 * k), my - mr * 0.1, mr * 0.98, 0, TAU); c.save(); c.beginPath(); c.arc(mx, my, mr, 0, TAU); c.clip(); c.beginPath(); c.arc(mx - mr * (1.7 - 1.25 * k), my - mr * 0.1, mr * 0.98, 0, TAU); c.fill(); c.restore()
            if (k > 0.55 && IM.sil) { const s = 0.1 + 0.06 * k, fx = mx - 256 * s + Math.sin(t * 0.25) * mr * 0.9, fy = my - 250 * s + Math.cos(t * 0.31) * 8; c.globalAlpha = (k - 0.55) * 2; c.drawImage(IM.sil, fx + ART.sil[0] * s, fy + ART.sil[1] * s, IM.sil.width * s, IM.sil.height * s); c.globalAlpha = 1 } else if (k > 0.4) art()
            // 落燼：低亮度、不閃爍
            c.globalCompositeOperation = 'lighter'
            for (let i = 0; i < 26; i++) { const u = fr(t * (0.035 + hsh(i) * 0.03) + hsh(i + 9)), x = L + fr(hsh(i + 3) + t * 0.006) * vw, y = Tp + u * (vh + 40) - 20; c.fillStyle = `rgba(255,${90 + 60 * hsh(i) | 0},50,${0.28 * k * Math.sin(u * Math.PI)})`; c.fillRect(x + Math.sin(t + i) * 8, y, 3, 3) }
            c.globalCompositeOperation = 'source-over'
            // 裂隙
            const p = phase(), s = sched()
            const rk = p === 'open' ? 1 : p === 'pre' && s ? clamp(1 - (s.t0 - now()) / 300000, 0, 1) * 0.6 : 0
            if (rk > 0) {
                const x = RIFT.x, y = RIFT.y
                c.save(); c.translate(x, y); c.scale(1, 0.5)
                c.strokeStyle = `rgba(20,0,4,${0.85 * rk})`; c.lineWidth = 5; c.lineCap = 'round'
                for (let i = 0; i < 9; i++) { const a = i * 0.7 + 0.3, r0 = 20, r1 = (64 + 50 * hsh(i)) * rk; c.beginPath(); c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); c.lineTo(Math.cos(a + 0.18) * r1 * 0.6, Math.sin(a + 0.18) * r1 * 0.6); c.lineTo(Math.cos(a - 0.08) * r1, Math.sin(a - 0.08) * r1); c.stroke() }
                if (p === 'open') {
                    g = c.createRadialGradient(0, 0, 4, 0, 0, 74); g.addColorStop(0, 'rgba(0,0,0,0.95)'); g.addColorStop(0.55, 'rgba(90,0,14,0.85)'); g.addColorStop(0.8, `rgba(255,60,40,${0.5 + 0.2 * Math.sin(t * 3)})`); g.addColorStop(1, 'rgba(255,40,30,0)')
                    c.fillStyle = g; c.beginPath(); c.arc(0, 0, 78, 0, TAU); c.fill()
                    c.strokeStyle = 'rgba(255,120,90,0.8)'; c.lineWidth = 3; c.setLineDash([16, 12]); c.lineDashOffset = t * 40; c.beginPath(); c.arc(0, 0, 60, 0, TAU); c.stroke(); c.setLineDash([])
                }
                c.restore()
                if (p === 'open') {
                    c.globalCompositeOperation = 'lighter'
                    for (let i = 0; i < 18; i++) { const u = fr(t * 0.45 + hsh(i)), a = hsh(i + 5) * TAU, r = 52 * hsh(i + 2); c.fillStyle = `rgba(255,${70 + 80 * hsh(i) | 0},40,${0.7 * (1 - u)})`; c.fillRect(x + Math.cos(a) * r, y + Math.sin(a) * r * 0.5 - u * 120, 3, 5) }
                    c.globalCompositeOperation = 'source-over'
                    c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('血月裂隙', x, y - 64); c.fillStyle = '#ffb09a'; c.fillText('血月裂隙', x, y - 64)
                }
            }
            // 方向箭頭：點了「前往裂隙」之後指向廣場（不自動尋路）
            if (W.point && (p === 'open' || p === 'pre')) { const T = E.town.p, dx = RIFT.x - T.x, dy = RIFT.y - T.y, d = Math.hypot(dx, dy); if (d > 150) { const a = Math.atan2(dy, dx), x = T.x + Math.cos(a) * 74, y = T.y - 20 + Math.sin(a) * 60; c.save(); c.translate(x, y); c.rotate(a); c.fillStyle = `rgba(255,90,70,${0.7 + 0.3 * Math.sin(t * 6)})`; c.beginPath(); c.moveTo(18, 0); c.lineTo(-8, -11); c.lineTo(-2, 0); c.lineTo(-8, 11); c.closePath(); c.fill(); c.restore() } }
            c.restore()
        }
        // 進場
        function enter() {
            if (W.joinBusy || B || !acct()) return
            W.joinBusy = true; E.show('#wbEnter', false); E.banner('踏入血月裂隙…')
            const t0 = Date.now()
            const hg = E.heroG(E.sprOf(E.myCls(), E.mySkin()))
            Promise.all([E.rpc('wb_join'), art(), E.loadSet('goblin'), hg ? E.need([hg]) : true]).then(([r, ok, a1, a2]) => {
                ok = ok && a1 && a2
                W.joinBusy = false
                if (!r || !r.ok) { E.banner(WHY[(r && r.reason) || 'net'] || WHY.net); poll(true); W.near = false; return }
                if (!ok) { E.banner('素材沒有下載完成，請確認連線後再進入一次'); W.near = false; return }
                if (r.now) W.skew = r.now + (Date.now() - t0) / 2 - Date.now()
                W.next = r
                if (!E.wbGo()) { W.next = null; E.banner('現在無法進入，請再試一次'); W.near = false }
            }, () => { W.joinBusy = false; W.near = false; E.banner(WHY.net) })
        }
        const pre = () => !!W.next

        // ───────────────────────── 戰場 ─────────────────────────
        function setup() {
            const G = E.G, J = W.next; W.next = null; dom()
            G.raid = true; G.wb = true; G.pk = 0; G.gk = null; ZF = E.H < 520 ? 0.84 : 0.7
            G.dg = Object.assign({}, G.dg, { name: '血月降臨・月蝕裂谷', ground: 'wb-none', props: [], floor: null, raid: true })
            G.df = Object.assign({}, G.df, { bg: '#0b0406', decal: null })
            B = {
                id: J.id, me: J.slot | 0, K: macKey(J.key), inT: 'r/' + J.tin + '/p', outT: 'r/' + J.tout + '/s', anchor: J.anchor, kq: 0, key: J.anchor, buf: new Map(), bad: 0, late: 0,
                t0: J.t0, gather: J.gather, intro: J.intro, limit: 900, S: null, lastS: 0, t: -(J.gather + J.intro) + (now() - J.t0) / 1000, st: ST.GATHER, evMax: 0,
                sq: 0, ep: (Math.random() * 1e9) | 0, dc: [0, 0, 0, 0, 0], kc: 0, cast: 0, pubT: 0, camp: false, dnT: 0,
                mates: new Map(), names: new Map(), near: [], pil: [], bzo: [], lodT: 0, ents: [], heart: null, mobs: [], mobT: 6, R: D.R,
                lvPh: 0, lvInit: false, lvTot: 0, lvDone: 0, cards: null, cardT: 0, tip: '', tipT: 0, hudT: 0,
                pose: { z: 0, x: 0, dy: 0, head: 0, hrot: 0, wing: 0, wsx: 1, tail: 0, glow: 0.5, sq: 1, white: 0, droop: 0, alpha: 1 }, anim: null, breath: null, mets: [], rings: [], dive: null, roar: null, judge: null, brkFx: [], dust: [],
                cin: null, ended: null, res: null, claimed: false, shown: false, zk: 1, lastT: 0, groundCv: null, heartSlot: -1, beams: null, flash: 0
            }
            G.p.x = D.CAMP[0] + (hsh(B.me) - 0.5) * 420; G.p.y = D.CAMP[1] - 30 + hsh(B.me + 7) * 60; G.p.dir = 4
            ground0()
            const c = E.net(); if (c) c.sub('r/' + J.tout + '/#')
            E.show('#raidHud', true); E.show('#raidCards', false); E.show('#raidMenu', false); $('#raidTip').textContent = ''; $('#raidDn').textContent = ''; $('#raidTeam').innerHTML = ''; $('#raidCd').textContent = ''; $('#raidCd').className = ''
            E.setZK(ZF)
            E.playBgm('boss'); E.banner('月蝕裂谷・營地')
            closeCard(); E.show('#wbChip', false)
        }
        function stop() {
            if (B) { const c = E.net(); if (c) c.unsub('r/' + B.outT.slice(2, -2) + '/#') }
            if (B) { E.setZK(1); const G = E.G; if (G) G.camO = null }
            B = null; W.next = null
            if ($('#wbCamp')) E.show('#wbCamp', false)
            const r = $('#wbRes'); if (r) r.remove()
            const rch = document.querySelector('#raidCards .rch'); if (rch && W.rch) rch.textContent = W.rch
            if ($('#raidHud') && !(E.G && E.G.raid && !E.G.wb)) { E.show('#raidHud', false) }
            if ($('#bossbar')) $('#bossbar').classList.add('hidden')
        }
        // 地面：月蝕裂谷的岩地（進場時畫一次到小畫布，戰鬥中只貼圖）
        function ground0() {
            const cv = document.createElement('canvas'); cv.width = 880; cv.height = 640; const c = cv.getContext('2d'), w = 880, h = 640
            c.fillStyle = '#0b0406'; c.fillRect(0, 0, w, h)
            c.save(); c.translate(w / 2, h / 2); c.scale(1, D.YS)
            let g = c.createRadialGradient(0, -60, 40, 0, 0, 420); g.addColorStop(0, '#6a3a38'); g.addColorStop(0.6, '#55292b'); g.addColorStop(0.93, '#43201f'); g.addColorStop(1, '#1a0a0c')
            c.fillStyle = g; c.beginPath(); c.arc(0, 0, 420, 0, TAU); c.fill(); c.clip()
            for (let i = 0; i < 520; i++) { const a = hsh(i) * TAU, r = Math.sqrt(hsh(i + 1)) * 415, s = 3 + hsh(i + 2) * 12; c.fillStyle = hsh(i + 4) < 0.5 ? 'rgba(0,0,0,0.16)' : 'rgba(120,60,60,0.07)'; c.fillRect(Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r), Math.ceil(s), Math.ceil(s * 0.7)) }
            c.strokeStyle = 'rgba(8,0,2,0.55)'; c.lineWidth = 1.5
            for (let i = 0; i < 46; i++) { let a = hsh(i + 40) * TAU, r = 30 + hsh(i + 41) * 360, x = Math.cos(a) * r, y = Math.sin(a) * r; c.beginPath(); c.moveTo(x, y); for (let j = 0; j < 5; j++) { a += (hsh(i * 7 + j) - 0.5) * 1.6; x += Math.cos(a) * 14; y += Math.sin(a) * 14; c.lineTo(x, y) } c.stroke() }
            c.strokeStyle = 'rgba(255,60,40,0.16)'; c.lineWidth = 1
            for (let i = 0; i < 16; i++) { let a = -Math.PI / 2 + (hsh(i + 80) - 0.5) * 2.4, x = 0, y = -250, n = 6 + (hsh(i + 81) * 8 | 0); c.beginPath(); c.moveTo(x, y); for (let j = 0; j < n; j++) { a += (hsh(i * 9 + j + 3) - 0.5) * 1.1; x += Math.cos(a + Math.PI) * 16 * (hsh(j + i) < 0.5 ? 1 : -1) * 0.4 + Math.cos(a) * -2; y += 18; c.lineTo(x + (hsh(i + j) - 0.5) * 30, y) } c.stroke() }
            c.restore()
            c.save(); c.translate(w / 2, h / 2); c.scale(1, D.YS); c.strokeStyle = 'rgba(255,150,110,0.35)'; c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 418, 0, TAU); c.stroke(); c.strokeStyle = 'rgba(0,0,0,0.5)'; c.lineWidth = 8; c.beginPath(); c.arc(0, 0, 410, 0, TAU); c.stroke(); c.restore()
            B.groundCv = cv
        }
        const tip = (t, sec) => { B.tip = t; B.tipT = sec || 3; const el = $('#raidTip'); el.textContent = t; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }

        // ── 收快照：金鑰鏈驗章（規則見 src/wbdef.js）。回傳 true＝這則是世界 BOSS 的頻道（不再交給團本）
        function msg(sub, bytes) {
            if (!B) return false
            if (sub !== B.outT) return sub.startsWith(B.outT.slice(0, -1))
            if (bytes.length > 32768 || bytes.length < 60) return true
            const s = tdec.decode(bytes), m = s.slice(0, 16), prev = s.slice(16, 48), json = s.slice(48), qm = /^\{"q":(\d+)/.exec(json)
            if (!qm || !/^[0-9a-f]{32}$/.test(prev)) { B.bad++; return true }
            const q = +qm[1]
            if (q <= B.kq) { B.late++; return true } // 這一份的金鑰已經公開過：之後才到的一律不收
            if (q - 1 > B.kq) { // 新公開的金鑰要接得回已經確認的鏈（第一份接回 wb_join 給的錨點）
                let k = prev; const n = q - 1 - B.kq; if (n > 14000) { B.bad++; return true }
                for (let i = 0; i < n; i++) k = chainStep(k)
                if (k !== B.key) { B.bad++; return true }
                B.kq = q - 1; B.key = prev
            }
            const old = B.buf.get(q - 1)
            if (old) { B.buf.delete(q - 1); if (mac(macKey(prev), old.json) === old.m) { let a = null; try { a = JSON.parse(old.json) } catch (e) { } if (a) take(a) } else B.bad++ }
            for (const k of B.buf.keys()) if (k < q - 1) B.buf.delete(k)
            B.buf.set(q, { m, json })
            return true
        }
        function take(S) {
            if (B.S && S.q <= B.S.q) return
            B.S = S; B.lastS = performance.now(); B.st = S.st; if (S.lm > 0) B.limit = S.lm
            if (Math.abs(S.t - B.t) > 1.2) B.t = S.t; else B.t += (S.t - B.t) * 0.2
            if (S.ro) for (const r of S.ro) B.names.set(r[0], { n: String(r[1] || '勇者').slice(0, 20), c: E.CLASSES[r[2]] ? r[2] : 'knight', sk: r[3] === 'royal' ? 'royal' : '' })
            const pl = S.pl, tnow = performance.now()
            for (let i = 0; i + 4 < pl.length; i += 5) {
                const s = pl[i], f = pl[i + 3]
                if (s === B.me) { B.meSrv = { dead: !!(f & 32), away: !!(f & 64) }; continue }
                let m = B.mates.get(s)
                if (!m) { m = { k: 7, s, x: pl[i + 1], y: pl[i + 2], tx: 0, ty: 0, dir: 4, moving: false, atk: false, down: false, hp: 100, at: hsh(s) * 3, dt: 0, d2: 0, lod: 2, nm: false, seen: 0, cast: 0 }; B.mates.set(s, m) }
                m.tx = pl[i + 1]; m.ty = pl[i + 2]; m.dir = f & 7; m.moving = !!(f & 8); m.atk = !!(f & 16); m.down = !!(f & 32); m.away = !!(f & 64); m.hp = pl[i + 4]; m.seen = tnow
            }
            if (S.res && !B.res) { B.res = S.res }
            if (S.res && S.res.rw && !B.beams) { B.beams = S.res.beams || []; B.heartSlot = S.res.heart == null ? -1 : S.res.heart }
        }
        // 送出自己的狀態（每秒 6 次）：[序號, x, y, 方向, 旗標, 生命%, 對各部位的累計傷害, 眷屬累計擊殺, 施放代號, 這次載入的代號]
        function pubMe() {
            const c = E.net(); if (!c || !c.online) return
            const p = E.G.p, fl = (p.moving ? 1 : 0) | (p.atkT > 0 ? 2 : 0) | (p.dead ? 4 : 0) | (B.cards ? 8 : 0) | (document.hidden ? 16 : 0) | (B.camp ? 32 : 0)
            const json = JSON.stringify([Math.floor(now()), Math.round(p.x), Math.round(p.y), p.dir, fl, Math.round(clamp(p.hp / p.maxHp, 0, 1) * 100), B.dc.map(Math.round), B.kc, B.cast, B.ep])
            c.pub(B.inT, packIn(B.K, B.me, json)); B.cast = 0
        }

        // ── 古龍的實體：身體＋部位（讓技能有目標可打；畫面由 draw() 一次畫完）
        function spawnDragon() {
            const G = E.G
            for (let i = 0; i < 4; i++) { const P = D.PARTS[i], e = E.spawnEnemy(i ? 'wbpart' : 'wbdrg', { at: [BX + P[0], BY + P[1]] }); e.pi = i; e.r = P[2]; e.hp = e.maxHp = 1e9; e.noTouch = true; e.tx = e.x; e.ty = e.y; e.name = D.PN[i]; e.tier = 2; e.scale = 1; B.ents[i] = e }
            const b = B.ents[0]; G.boss = b; $('#bossname').textContent = '血月古龍'; $('#bossbar').classList.remove('hidden')
        }
        function heartEnt(on) {
            const G = E.G
            if (on && !B.heart) { const P = D.PARTS[4], e = E.spawnEnemy('wbpart', { at: [BX + P[0], BY + P[1]] }); e.pi = 4; e.r = P[2]; e.hp = e.maxHp = 1e9; e.noTouch = true; e.tx = e.x; e.ty = e.y; e.name = '心臟'; B.heart = e }
            else if (!on && B.heart) { const i = G.enemies.indexOf(B.heart); if (i >= 0) G.enemies.splice(i, 1); B.heart = null }
        }
        function ent(e, dt) { if (e.tx !== undefined) { e.x = e.tx; e.y = e.ty; e.kx = e.ky = 0 } }
        function move(p) {
            if (!B) return
            const R0 = B.R - 16, d = Math.hypot(p.x, p.y / D.YS); if (d > R0 && !(B.S && B.S.ph === 3 && B.R < D.R)) { p.x *= R0 / d; p.y *= R0 / d } else if (d > D.R - 16) { p.x *= (D.R - 16) / d; p.y *= (D.R - 16) / d }
            if (B.st === ST.FIGHT) { const dx = p.x - BX, dy = (p.y - (BY - 40)) / D.YS, dd = Math.hypot(dx, dy); if (dd < 120 && B.pose.z < 60) { p.x = BX + dx / dd * 120; p.y = BY - 40 + dy / dd * 120 * D.YS } } // 古龍的身體擋路
        }
        // 我打中東西：部位的傷害記進累計值（伺服器結算）；眷屬是本機的怪
        function hit(e, dmg, crit, col) {
            const S = B && B.S, G = E.G; if (!S) return
            if (e.wbm) {
                e.hp -= dmg; e.hurt = 0.14; E.addNum(e.x, e.y - 30, crit ? dmg + '!' : dmg, crit ? '#ffd04a' : '#fff', crit); E.sfx('hit', 0.3, 0.07)
                if (e.hp <= 0) { const i = G.enemies.indexOf(e); if (i >= 0) G.enemies.splice(i, 1); G.corpses.push({ k: 2, spr: e.d.spr, dir: e.dir, x: e.x, y: e.y, t: 0, scale: e.scale }); B.kc++; G.kills++ }
                return
            }
            if (S.st !== ST.FIGHT || S.hp <= 0) return
            let i = e.pi | 0; if (i >= 1 && i <= 3 && S.pt[i - 1] <= 0) i = 0
            let k = 1; const air = S.m === 'a' && D.MELEE[G.cls] && !(B.dive && B.t > B.dive.at && B.t < B.dive.at + 1.6)
            if (air) k *= 0.25
            if (S.vu && (S.vu[0] === -1 || S.vu[0] === i)) k *= 1.5
            if (i === 4) k *= 1.5
            B.dc[i] += dmg
            const shown = Math.max(1, Math.round(dmg * k)); G.dmgDealt += shown
            const P = D.PARTS[i], vy = i === 0 ? 200 : i === 1 ? 150 : i === 4 ? 150 : 260
            E.addNum(BX + P[0] * 0.8 + (Math.random() - 0.5) * 60, BY - vy * (0.6 + Math.random() * 0.4) - B.pose.z, air ? shown + '（搆不到）' : crit ? shown + '!' : shown, k > 1.4 ? '#ff8a5a' : crit ? '#ffd04a' : col || '#fff', crit || k > 1.4)
            E.sfx('hit', 0.3, 0.07); B.pose.white = Math.max(B.pose.white, 0.25)
        }
        const hold = () => !B || B.st !== ST.FIGHT || !!B.ended || !!B.cards
        const clock = () => (B ? (B.st === ST.FIGHT ? E.fmtTime(Math.max(0, B.limit - B.t)) : B.st < ST.FIGHT ? E.fmtTime(Math.max(0, -B.t)) : '') : '')

        // ── 選卡（沿用團本的卡片介面）：開場 9 張、進第二、三階段各 5 張；沒選的 20 秒後自動選
        const PICKS = [9, 0, 5, 5]
        const bestOf = (list) => { let b = 0, bv = -1; list.forEach((ch, i) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = i } }); return b }
        const bonusHp = () => { const p = E.G.p; p.maxHp += 3; p.hp = Math.min(p.maxHp, p.hp + 3) }
        function grant(n) { const G = E.G; if (n <= 0) return; G.p.lvl += n; if (!G.sgMax) { if (!G.lvlQueue && !B.cards) { B.lvTot = 0; B.lvDone = 0 } G.lvlQueue += n; B.lvTot += n } }
        function autoAll() {
            const G = E.G
            if (B.cards) { const ch = B.cards[bestOf(B.cards)]; B.cards = null; E.show('#raidCards', false); if (E.cardApply(ch)) bonusHp() }
            for (let i = 0; i < 60 && G.lvlQueue > 0 && !G.sgMax; i++) { const list = E.rollChoices(); if (!list.length) { G.sgMax = 1; break } G.lvlQueue--; if (E.cardApply(list[bestOf(list)])) bonusHp() }
            if (G.sgMax) G.lvlQueue = 0
        }
        function lvTick(dt) {
            const G = E.G, S = B.S; if (!S) return
            const ph = S.st < ST.FIGHT ? 0 : S.ph
            if (!B.lvInit) { B.lvInit = true; B.lvPh = Math.max(1, ph); let n = PICKS[0]; for (let i = 2; i <= ph; i++) n += PICKS[i]; grant(n) }
            else if (ph > B.lvPh) { if (!B.lvWait) B.lvWait = B.t + 7; if (B.t >= B.lvWait) { B.lvWait = 0; for (let i = B.lvPh + 1; i <= ph; i++) grant(PICKS[i] || 0); B.lvPh = ph } } // 換階段：先讓古龍的轉場演出（升空、咆哮）播完 7 秒才出卡，選卡畫面不蓋住演出
            if (B.ended || G.p.dead) { if (B.cards || G.lvlQueue > 0) autoAll(); return }
            if (!B.cards && G.lvlQueue > 0 && !G.sgMax) {
                const list = E.rollChoices()
                if (!list.length) { G.lvlQueue = 0; G.sgMax = 1 }
                else {
                    G.lvlQueue--; B.cards = list; B.cardT0 = 0; if (!B.lvDone) B.cardT = 0
                    const row = $('#raidCardRow'); row.innerHTML = ''
                    list.forEach((ch, i) => { const el = E.cardEl(ch, i); el.onclick = () => key(i); row.appendChild(el) })
                    $('#raidCardTtl').textContent = ph === 0 ? '營地備戰・選擇強化' : ph === 2 ? '第二階段・選擇強化' : ph === 3 ? '第三階段・選擇強化' : '選擇強化'
                    const rch = document.querySelector('#raidCards .rch'); if (rch) { if (!W.rch) W.rch = rch.textContent; rch.textContent = ph === 0 ? '點選或按 1 / 2 / 3　・　時間到會自動選擇剩下的強化' : '點選或按 1 / 2 / 3　・　選卡時不會受傷、也不會攻擊（戰鬥沒有暫停）；時間到會自動選擇' }
                    E.show('#raidCards', true); E.tone(659, 0.08, 'triangle', 0.05); E.tone(988, 0.12, 'triangle', 0.05, 0, 0.07)
                }
            }
            if (B.cards) {
                B.cardT += dt; B.cardT0 += dt
                if (ph > 0) G.p.god = Math.max(G.p.god || 0, 0.4) // 戰鬥中選卡：這段時間不會受傷（也不會攻擊，見 hold）
                const pre = -B.t - B.intro - 1, all = ph === 0 ? Math.max(8, Math.min(40, pre)) : 20, left = ph === 0 ? Math.max(0, pre) : Math.max(0, 20 - B.cardT) // 開戰前：古龍登場演出開始前就選完（演出不能被選卡畫面蓋住）
                $('#raidCardBar').firstChild.style.width = clamp(left / Math.max(1, all) * 100, 0, 100) + '%'
                const sub = `第 ${Math.min(B.lvTot, B.lvDone + 1)} / ${B.lvTot} 張` + (ph === 0 ? `　・　${Math.ceil(left)} 秒後古龍降臨` : `　・　${Math.ceil(left)} 秒後自動選擇`), se = $('#raidCardSub'); if (se.textContent !== sub) se.textContent = sub
                if (left <= 0) autoAll()
            }
        }
        function key(i) {
            if (!B || !B.cards || !B.cards[i] || B.cardT0 < 0.3) return
            const ch = B.cards[i]; B.cards = null; B.lvDone++; E.show('#raidCards', false)
            if (E.cardApply(ch)) { bonusHp(); E.tone(880, 0.12, 'sine', 0.07, 400); if (ch.q >= 3) E.tone(1320, 0.3, 'triangle', 0.06, 0, 0.08) }
        }

        // ── 事件
        const nameOf = (s) => (s === B.me ? '你' : (B.names.get(s) || {}).n || '勇者')
        function inShape(p, sh, x, y, Rr, o) {
            if (sh === 0) return ed(p.x, p.y, x, y) < Rr
            if (sh === 1) { const sx = p.x - x, sy = (p.y - y) / D.YS; let da = Math.atan2(sy, sx) - o.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(sx, sy) < Rr && Math.abs(da) < o.w }
            const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy), rx = p.x - x, ry = p.y - y, al = (rx * ux + ry * uy) / ul, pe = Math.abs(rx * uy - ry * ux) / ul
            return al > -10 && al < o.len && pe < o.w
        }
        function later(sec, fn) { const my = B; E.G.pending.push({ t: Math.max(0.02, sec), fn: () => { if (B === my) fn() } }) }
        function teleDo(v) {
            const G = E.G, sh = v[3], x = v[4], y = v[5], Rr = v[6], dmg = v[8], o = v[9] || {}, left = v[1] + v[7] - B.t
            if (left < -0.4) return
            const life = Math.max(0.05, left), n = o.n
            if (sh === 2) { const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy); E.tgAdd(x, y, 60, life, 0, { k: 2, a: Math.atan2(uy, ux), w: o.w, len: o.len * ul }) }
            else E.tgAdd(x, y, Rr || 60, life, 0, sh === 1 ? { k: 1, a: o.a, w: o.w } : null)
            if (n === 'claw') B.anim = { k: 'claw', t: 0, dur: life + 0.5, side: o.side ? 1 : -1, hitAt: life }
            else if (n === 'tail') B.anim = { k: 'tail', t: 0, dur: life + 0.7, hitAt: life }
            else if (n === 'met') B.mets.push({ x, y, t: 0, life })
            else if (n === 'dive') B.dive = { x, y, a: o.a, len: o.len, at: v[1] + v[7], t0: v[1] }
            later(life, () => {
                const p = G.p
                if (n === 'met') { E.sprFx && G.fx.push({ type: 'quake', x, y, R: Rr, t: 0, life: 0.4, nc: 1 }); E.sfx('monster-landing', 0.3, 0.1); G.shake = Math.max(G.shake, 3) }
                else if (n === 'claw') { G.fx.push({ type: 'quake', x, y, R: Rr, t: 0, life: 0.45, nc: 1 }); B.dust.push({ x, y, t: 0, k: 'claw' }); E.sfx('heavy-slash', 0.8, 0.1); G.shake = Math.max(G.shake, 10) }
                else if (n === 'tail') { B.dust.push({ x, y: y + 60, t: 0, k: 'tail' }); E.sfx('heavy-slash', 0.9, 0.1); G.shake = Math.max(G.shake, 12) }
                else if (n === 'dive') { E.sfx('monster-landing', 0.9, 0.1); G.shake = Math.max(G.shake, 14) }
                if (p.dead || B.ended) return
                if (inShape(p, sh, x, y, Rr, o)) E.hurtPlayer(dmg, 'slam')
            })
        }
        function applyEv(v) {
            const G = E.G, p = G.p, k = v[2], age = B.t - v[1]
            if (k === 'tg') teleDo(v)
            else if (k === 'intro') { if (!B.cin) B.cin = { dur: v[3] } }
            else if (k === 'ph') {
                const ph = v[3]; if (age > 3) return
                E.banner(['', '第一階段・降臨', '第二階段・升空', '第三階段・狂月'][ph] || ''); G.shake = Math.max(G.shake, ph > 1 ? 16 : 8); B.flash = Math.max(B.flash, ph > 1 ? 0.6 : 0.3)
                E.tone(70, 1.4, 'sawtooth', 0.13, -28); E.tone(140, 0.9, 'square', 0.05, -60, 0.1); E.sfx('monster-landing', 1, 0)
                if (ph > 1) { G.p.god = Math.max(G.p.god || 0, 1.5); B.anim = { k: 'roar', t: 0, dur: 2.2 } }
            }
            else if (k === 'br') { // 血焰吐息：[x, y, R, a0, a1, 預警秒, 掃射秒, 傷害, 間隔]
                const t0 = v[1] + v[8]; if (B.t > t0 + v[9] + 0.5) return
                B.breath = { x: v[3], y: v[4], R: v[5], a0: v[6], a1: v[7], t0, dur: v[9], dmg: v[10], tick: v[11], next: 0, warn: v[8] }
                B.anim = { k: 'breath', t: 0, dur: v[8] + v[9] + 0.6 }
                E.tgAdd(v[3], v[4], v[5], Math.max(0.1, t0 - B.t), 0, { k: 1, a: v[6], w: 0.3 }); E.tone(60, v[8], 'sawtooth', 0.08, 60)
                tip('血焰吐息！順著掃射的方向跑，或翻滾穿過去', 2.6)
            }
            else if (k === 'ring') { // 震地：[x, y, 內徑, 寬, 幾秒後, 傷害]
                const left = v[1] + v[7] - B.t; if (left < -0.3) return
                const x = v[3], y = v[4], ri = v[5], ro = v[5] + v[6], dmg = v[8]
                E.tgAdd(x, y, ro, Math.max(0.05, left), 0, { k: 5, ri })
                if (!B.anim || B.anim.k !== 'quake') B.anim = { k: 'quake', t: 0, dur: 3.4 }
                later(left, () => { B.rings.push({ x, y, ri, ro, t: 0 }); E.sfx('monster-landing', 0.8, 0.1); G.shake = Math.max(G.shake, 11); if (p.dead || B.ended) return; const d = ed(p.x, p.y, x, y); if (d > ri && d < ro) E.hurtPlayer(dmg, 'slam') })
            }
            else if (k === 'roar') { // 月蝕咆哮：[預警秒, 傷害, 次數]——全場的衝擊波，抓準時機翻滾可以躲開
                const left = v[1] + v[3] - B.t; if (left < -0.3) return
                B.roar = { at: v[1] + v[3], n: v[5], gap: 0.9 }; B.anim = { k: 'roar', t: 0, dur: v[3] + v[5] * 0.9 + 0.4 }
                tip('月蝕咆哮！衝擊波碰到你的瞬間翻滾', 2.4)
                for (let i = 0; i < v[5]; i++) later(left + i * 0.9, () => { G.shake = Math.max(G.shake, 13); B.flash = Math.max(B.flash, 0.35); E.tone(55, 0.5, 'sawtooth', 0.16, -20); if (!p.dead && !B.ended) E.hurtPlayer(v[4], 'env') })
            }
            else if (k === 'fly') { if (age > 4) return; tip(`古龍升空！到鎮龍弩的圈裡${v[4] > 1 ? '（每座 ' + v[4] + ' 人）' : ''}撐滿 6 秒，把牠拉下來`, 6); B.anim = { k: 'roar', t: 0, dur: 1.4 }; E.tone(220, 1.2, 'sawtooth', 0.07, 300) }
            else if (k === 'bzf') { if (age > 2) return; E.tone(660, 0.2, 'triangle', 0.08); E.tone(990, 0.35, 'triangle', 0.07, 0, 0.1); if (B.S && (B.S.bk || 4) > 1) tip('鎮龍弩充滿一座！20 秒內充滿其他幾座', 2.5) }
            else if (k === 'bzx') { if (age > 2) return; tip('鎖鏈鬆脫了——四座鎮龍弩重新充能', 3) }
            else if (k === 'crash') { if (age > 3) return; B.dive = null; tip('', 0.1); E.banner('古龍墜地！全力輸出'); G.shake = Math.max(G.shake, 22); B.flash = Math.max(B.flash, 0.7); E.sfx('monster-landing', 1, 0); E.tone(50, 0.9, 'sawtooth', 0.18, -10); for (let i = 0; i < 5; i++) B.dust.push({ x: BX + (hsh(i) - 0.5) * 520, y: BY + 30 + hsh(i + 3) * 60, t: -i * 0.06, k: 'claw' }) }
            else if (k === 'judge') { // 血月審判：[預警秒, 傷害]——只有月石柱的影子裡安全
                const left = v[1] + v[3] - B.t; if (left < -0.3) return
                B.judge = { at: v[1] + v[3], warn: v[3] }; tip('血月審判！只有月石柱前的藍圈裡安全', 4)
                for (const q of D.PIL) E.tgAdd(q[0], q[1] + 50, D.PILR, Math.max(0.1, left), 1)
                later(left, () => { G.shake = Math.max(G.shake, 20); B.flash = 1; E.tone(40, 1.2, 'sawtooth', 0.2, -10); if (p.dead || B.ended) return; if (!D.PIL.some((q) => ed(p.x, p.y, q[0], q[1] + 50) < D.PILR)) E.hurtPlayer(v[4], 'env') })
            }
            else if (k === 'shrink') { if (B.R !== v[3]) { B.R = v[3]; if (age < 3) { E.banner('戰場邊緣崩落！'); G.shake = Math.max(G.shake, 14) } } }
            else if (k === 'heart') { if (age < v[3]) { tip('', 0.1); E.banner('血月之心顯露！集中攻擊胸口'); B.flash = Math.max(B.flash, 0.5) } }
            else if (k === 'vu') { if (age < 2 && !(B.S && B.S.m === 'a')) tip(v[3] === 1 ? '龍首低垂——攻擊頭部！傷害 ×1.5' : '古龍虛弱中！傷害 ×1.5', 2.6) }
            else if (k === 'brk') { if (age > 4) return; const i = v[3], P = D.PARTS[i]; E.banner(['', '龍角斷裂！', '左翼折斷！', '右翼折斷！'][i] + '全員多一個部位寶箱'); G.shake = Math.max(G.shake, 18); B.flash = Math.max(B.flash, 0.55); B.brkFx.push({ i, t: 0, x: BX + P[0], y: BY - (i === 1 ? 150 : 260) }); E.sfx('monster-landing', 1, 0); E.tone(880, 0.5, 'square', 0.06, -600) }
            else if (k === 'dn') { if (age < 2 && v[3] !== B.me) { const m = B.mates.get(v[3]); if (m && m.d2 < 500 * 500) E.addNum(m.x, m.y - 70, '倒地！', '#ff9a7a', true) } }
            else if (k === 'rev') {
                if (v[3] === B.me) {
                    if (age > 6) return
                    p.dead = 0; p.hp = Math.max(p.hp, Math.round(p.maxHp * 0.3)); p.god = Math.max(p.god || 0, 2.5); B.camp = false; E.show('#wbCamp', false)
                    if (v[5]) { p.x = D.CAMP[0] + (Math.random() - 0.5) * 200; p.y = D.CAMP[1]; E.banner('在營地重生') } else { E.addNum(p.x, p.y - 70, nameOf(v[4]) + ' 救起了你', '#8fe08a', true); E.tone(660, 0.2, 'sine', 0.08, 300) }
                    E.playBgm('boss')
                } else if (v[4] === B.me && age < 3) { E.addNum(p.x, p.y - 80, '救起 ' + nameOf(v[3]), '#8fe08a', true); E.tone(784, 0.18, 'triangle', 0.08) }
            }
            else if (k === 'fx') { const m = B.mates.get(v[3]); if (m && age < 1.5) m.cast = 1.2 }
            else if (k === 'end') { if (!B.ended) endGo(v[3], v[4]) }
        }

        // ── 每一幀
        // 這一場喝掉的藥水：領獎時回報給伺服器一次扣（和單人副本一樣）。記在這台裝置上，斷線、關掉頁面後回來補領也帶得到
        const POTK = 'ol_wb_pot'
        function potKeep() { if (!B) return; const u = E.potUsed(), s = u ? JSON.stringify({ ev: B.id, u }) : ''; if (s && s !== B.potS) { B.potS = s; try { localStorage.setItem(POTK, s) } catch (e) { } } }
        function pots(ev) { if (B && B.id === ev) { potKeep(); const u = E.potUsed(); if (u) return u } try { const o = JSON.parse(localStorage.getItem(POTK) || 'null'); return o && o.ev === ev && o.u && typeof o.u === 'object' ? o.u : null } catch (e) { return null } }
        function potsDone(ev) { try { const o = JSON.parse(localStorage.getItem(POTK) || 'null'); if (o && o.ev === ev) localStorage.removeItem(POTK) } catch (e) { } }
        function tick(dt) {
            if (!B) return
            const G = E.G, p = G.p, nowT = performance.now()
            if ((B.potT = (B.potT || 0) + dt) > 5) { B.potT = 0; potKeep() }
            const real = clamp((nowT - (B.lastT || nowT)) / 1000, 0, 1.5) || dt; B.lastT = nowT; dt = real
            B.t += dt
            B.pubT += dt; if (B.pubT >= 1 / D.IN_HZ) { B.pubT = 0; pubMe() }
            for (const m of B.mates.values()) { const k = Math.min(1, dt * 10); m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k; m.at += dt; m.dt = m.down ? m.dt + dt : 0; if (m.cast > 0) m.cast -= dt }
            const S = B.S
            if (S) {
                for (const v of S.ev) if (v[0] > B.evMax) { B.evMax = v[0]; try { applyEv(v) } catch (e) { console.warn('wb ev', e) } }
                if (S.st === ST.FIGHT && !B.ents.length) spawnDragon()
                if (B.ents.length) { const b = B.ents[0]; b.maxHp = S.mx; b.hp = Math.max(1, S.hp) }
                heartEnt(S.st === ST.FIGHT && S.ht > 0)
                if (S.st === ST.FIGHT && B.meSrv && B.meSrv.dead && !p.dead && !B.revSync && B.t < 3) { /* 開戰時伺服器記得我是倒地：不處理（重新進場不會帶著倒地狀態） */ }
            }
            // 自己倒地：12 秒沒人救可以退回營地
            if (p.dead && !B.ended && B.st === ST.FIGHT) { B.dnT += dt; if (B.dnT > 12 && !B.camp && $('#wbCamp').classList.contains('hidden')) E.show('#wbCamp', true) } else { B.dnT = 0; if (!$('#wbCamp').classList.contains('hidden')) E.show('#wbCamp', false) }
            // 第三階段：站在崩落的邊緣外持續受傷
            if (S && S.st === ST.FIGHT && B.R < D.R && !p.dead && !B.ended && Math.hypot(p.x, p.y / D.YS) > B.R) { B.edgeT = (B.edgeT || 0) + dt; if (B.edgeT >= 0.5) { B.edgeT = 0; E.hurtPlayer(22, 'dot') } }
            // 吐息掃射中的判定
            const br = B.breath
            if (br) { const u = (B.t - br.t0) / br.dur; if (u > 1.05) B.breath = null; else if (u >= 0 && !p.dead && !B.ended) { br.next -= dt; if (br.next <= 0) { br.next = br.tick; const a = lerp(br.a0, br.a1, clamp(u, 0, 1)); if (inShape(p, 1, br.x, br.y, br.R, { a, w: 0.3 })) E.hurtPlayer(br.dmg, 'slam') } } }
            // 能量技：告訴其他人（只送一個代號）
            if (G.ovT > 0 && !B.ovWas) B.cast = 1; B.ovWas = G.ovT > 0
            mobTick(dt); lvTick(dt); poseTick(dt); cinTick(dt); endTick(dt); camTick(dt)
            for (const a of [B.mets, B.rings, B.brkFx, B.dust]) for (let i = a.length - 1; i >= 0; i--) { a[i].t += dt; if (a[i].t > (a[i].life || 0) + 1.2) a.splice(i, 1) }
            if (B.flash > 0) B.flash = Math.max(0, B.flash - dt * 1.6)
            if (B.tipT > 0) { B.tipT -= dt; if (B.tipT <= 0) $('#raidTip').textContent = '' }
            B.hudT += dt; if (B.hudT > 0.25) { B.hudT = 0; hud() }
            B.lodT -= dt; if (B.lodT <= 0) { B.lodT = 0.3; lod() }
        }
        // 鏡頭：戰鬥中往古龍的方向看——越靠近古龍，畫面越往上帶，才看得到牠的頭與出招（不是只看到腳）
        function camTick(dt) {
            const G = E.G, p = G.p
            if (B.cin || B.ended || B.st !== ST.FIGHT) { B.camY = null; return }
            const w = smooth(1 - (p.y - (BY + 120)) / 620), air = 1, ty = lerp(p.y, (p.y + BY - 230) / 2, w * air), tx = lerp(p.x, BX, 0.12 * w)
            if (B.camY == null) { B.camY = p.y; B.camX = p.x }
            const k = Math.min(1, dt * 4); B.camY += (ty - B.camY) * k; B.camX += (tx - B.camX) * k
            G.camO = { x: B.camX, y: B.camY }
        }
        // 眷屬（本機的怪，不同步）：戰鬥中每隔幾秒從邊緣爬進來幾隻，清掉算「守護」貢獻
        function mobTick(dt) {
            const G = E.G, S = B.S; if (!S || S.st !== ST.FIGHT || B.ended) return
            B.mobT -= dt; if (B.mobT > 0) return
            B.mobT = S.ph === 3 ? 5 : 7
            let n = 0; for (const e of G.enemies) if (e.wbm) n++
            for (let i = 0; i < 2 && n < 5; i++, n++) { const a = Math.random() * TAU, r = B.R - 30, e = E.spawnEnemy('wbmob', { at: [Math.cos(a) * r, Math.sin(a) * r * D.YS] }); e.wbm = 1; e.hp = e.maxHp = 150 + 60 * S.ph; e.dmg = 10 + 4 * S.ph }
        }
        // 畫面降級：最近的 30 人完整畫、其中最近的 10 人顯示名字；其他人畫成簡化的身影（不是不畫）。倒地的人永遠標出來
        function lod() {
            const p = E.G.p, a = [], tnow = performance.now()
            for (const m of B.mates.values()) { if (tnow - m.seen > 8000) { m.lod = 3; continue } m.d2 = (m.x - p.x) ** 2 + ((m.y - p.y) / D.YS) ** 2; a.push(m) }
            a.sort((x, y) => x.d2 - y.d2)
            const pages = new Set()
            a.forEach((m, i) => {
                const nm = B.names.get(m.s); m.name = nm ? nm.n : ''; m.cls = nm ? nm.c : 'knight'; m.skin = nm ? nm.sk : ''
                m.lod = i < 30 ? 0 : 1; m.nm = i < 10
                if (m.lod === 0) { const g = E.heroG(E.sprOf(m.cls, m.skin)); if (g) { if (pages.size < 5 || pages.has(g)) { pages.add(g); E.want(g) } else m.lod = 1 } } // 其他職業的圖頁最多載 5 組（記憶體）
            })
            B.near = a
        }

        // ── 古龍的姿勢（骨架動畫的參數，全部由時間與狀態算出來）
        function poseTick(dt) {
            const P = B.pose, S = B.S, t = E.G.t, m = S && S.st === ST.FIGHT ? S.m : 'g', k = Math.min(1, dt * 5)
            let z = 0, x = 0, dy = Math.sin(t * 1.7) * 2, head = Math.sin(t * 2) * 2, hrot = Math.sin(t * 0.8) * 0.03, wing = Math.sin(t * 1.6) * 0.06, tail = Math.sin(t * 1.1) * 0.12, glow = 0.55 + Math.sin(t * 2.2) * 0.2, droop = 0, sq = 1 + Math.sin(t * 1.7) * 0.01
            if (m === 'a') { z = 190 + Math.sin(t * 2.2) * 12; x = Math.sin(t * 0.5) * 130; wing = Math.sin(t * 7) * 0.34; tail = Math.sin(t * 2) * 0.25; glow = 0.9 }
            else if (m === 'j') { z = 250; wing = Math.sin(t * 5) * 0.2 + 0.25; glow = 1.5; head = -14 }
            else if (m === 'c') { droop = 0.42; head = 34 + Math.sin(t * 9) * 1.5; hrot = Math.sin(t * 3) * 0.05; wing = 0; tail = 0.05; glow = 0.3; sq = 0.94 }
            const A = B.anim
            if (A) {
                A.t += dt; const u = A.t / A.dur
                if (u >= 1) B.anim = null
                else if (A.k === 'claw') { const w = clamp(A.t / A.hitAt, 0, 1), h = A.t > A.hitAt ? 1 - clamp((A.t - A.hitAt) / 0.5, 0, 1) : 0; dy -= 22 * smooth(w) * (1 - h) - 26 * h; x += A.side * 30 * smooth(w); head += 10 * h; wing += 0.16 * smooth(w) }
                else if (A.k === 'tail') { const w = (A.t - A.hitAt + 0.25) / 0.6; tail = A.t < A.hitAt - 0.25 ? -0.5 * smooth(A.t / Math.max(0.1, A.hitAt - 0.25)) : lerp(-0.5, 1.5, smooth(w)) * (1 - smooth((w - 1) * 2)); dy += 8 }
                else if (A.k === 'breath') { const br = B.breath; head = 24; glow = 1.4; if (br) { const uu = clamp((B.t - br.t0) / br.dur, 0, 1); hrot = (lerp(br.a0, br.a1, uu) - Math.PI / 2) * -0.45; x += Math.cos(lerp(br.a0, br.a1, uu)) * 26 } }
                else if (A.k === 'quake') { const w = A.t < 1.1 ? smooth(A.t / 1.1) : 1 - smooth((A.t - 1.1) / 0.25); dy -= 46 * clamp(w, 0, 1); wing += 0.3 * clamp(w, 0, 1); if (A.t > 1.3) dy += 10 * Math.max(0, 1 - (A.t - 1.3) * 2) }
                else if (A.k === 'roar') { head = -22; hrot = Math.sin(t * 30) * 0.03; wing = 0.32; glow = 1.5; x += Math.sin(t * 40) * 2 }
            }
            if (S && S.ht > 0) glow = 1.4 + Math.sin(t * 8) * 0.4
            if (B.ended && B.ended.res === 'win') { const u = clamp((performance.now() - B.ended.at) / 4200, 0, 1); z = 0; droop = 0.6 * smooth(u); head = 46 * smooth(u) + (u < 0.5 ? Math.sin(t * 34) * 5 * (1 - u * 2) : 0); glow = 1.6 * (1 - u); sq = 1 - 0.14 * smooth(u); wing = (1 - u) * Math.sin(t * 20) * 0.12; x = u < 0.5 ? Math.sin(t * 44) * 6 * (1 - u * 2) : 0; tail = 0.3 * u }
            if (B.ended && B.ended.res === 'fail') { const u = clamp((performance.now() - B.ended.at) / 3500, 0, 1); z = 700 * smooth(u); wing = Math.sin(t * 7) * 0.34; glow = 1 }
            P.z = lerp(P.z, z, m === 'c' ? Math.min(1, dt * 9) : Math.min(1, dt * 1.6)); P.x = lerp(P.x, x, k); P.dy = lerp(P.dy, dy, Math.min(1, dt * 12)); P.head = lerp(P.head, head, Math.min(1, dt * 8)); P.hrot = lerp(P.hrot, hrot, Math.min(1, dt * 8))
            P.wing = lerp(P.wing, wing, Math.min(1, dt * 14)); P.tail = lerp(P.tail, tail, Math.min(1, dt * 14)); P.glow = lerp(P.glow, glow, k); P.droop = lerp(P.droop, droop, Math.min(1, dt * 6)); P.sq = lerp(P.sq, sq, k)
            if (P.white > 0) P.white = Math.max(0, P.white - dt * 3)
        }
        // 把古龍畫出來。c：畫布；x, y：腳的位置；s：倍率；o：{ wsx 翼展開程度, alpha, sil 剪影 }
        function dragon(c, x, y, s, o) {
            const P = B.pose, S = B.S, pt = S ? S.pt : [1000, 1000, 1000], sil = o && o.sil
            const wsx = o && o.wsx != null ? o.wsx : 1, lay = (k, px, py, rot, sx, sy) => { const im = IM[k], a = ART[k]; if (!im) return; c.save(); c.translate(px, py); if (rot) c.rotate(rot); if (sx !== 1 || sy !== 1) c.scale(sx, sy); c.drawImage(im, a[0] - px, a[1] - py); c.restore() }
            c.save(); c.translate(x, y); c.scale(s, s * P.sq); c.translate(-256, -440)
            if (o && o.alpha != null) c.globalAlpha = o.alpha
            if (sil) { if (IM.sil) c.drawImage(IM.sil, ART.sil[0], ART.sil[1]); c.restore(); return }
            const wl = pt[1] > 0 ? 'wl' : 'wl_b', wr = pt[2] > 0 ? 'wr' : 'wr_b', hd = pt[0] > 0 ? 'head' : 'head_b'
            const dl = P.droop + (pt[1] > 0 ? 0 : 0.18), dr = P.droop + (pt[2] > 0 ? 0 : 0.18)
            lay(wl, 172, 226, -P.wing - dl, wsx, 1); lay(wr, 340, 226, P.wing + dr, wsx, 1)
            lay('tail', 300, 160, P.tail, 1, 1)
            lay('body', 256, 300, 0, 1, 1)
            c.save(); c.translate(0, P.head); lay(hd, 256, 285, P.hrot, 1, 1); c.restore()
            // 發光紋路（呼吸）
            const gl = clamp(P.glow, 0, 2)
            if (gl > 0.05) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(1, gl) * (o && o.alpha != null ? o.alpha : 1); lay('glow', 256, 300, 0, 1, 1); c.save(); c.translate(0, P.head); lay('glow_h', 256, 285, P.hrot, 1, 1); c.restore(); if (gl > 1) { c.globalAlpha = (gl - 1); lay('glow', 256, 300, 0, 1, 1) } c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1 }
            // 心臟
            if (S && S.ht > 0) { const hx = 256, hy = 318, r = 26 + Math.sin(E.G.t * 8) * 5; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(hx, hy, 2, hx, hy, r * 2.4); g.addColorStop(0, 'rgba(255,240,220,0.95)'); g.addColorStop(0.3, 'rgba(255,70,50,0.8)'); g.addColorStop(1, 'rgba(255,0,0,0)'); c.fillStyle = g; c.fillRect(hx - r * 3, hy - r * 3, r * 6, r * 6); c.globalCompositeOperation = 'source-over' }
            c.restore()
        }
        function draw() { // 整隻古龍（在 y 排序的位置畫；部位實體本身不畫）
            if (!B) return
            if (B.cin && B.cin.hide) return
            const c = E.ctx, P = B.pose, G = E.G
            // 地上的影子
            const sh = 1 - clamp(P.z / 500, 0, 0.7); c.fillStyle = `rgba(0,0,0,${0.42 * sh + 0.12})`; c.beginPath(); c.ellipse(BX + P.x, BY + 8, 250 * (0.6 + 0.4 * sh), 74 * (0.6 + 0.4 * sh), 0, 0, TAU); c.fill()
            if (B.dive && B.t > B.dive.t0 + 1.2 && B.t < B.dive.at + 1.8) return // 俯衝中：由 top() 畫掠過戰場的古龍
            c.imageSmoothingEnabled = false
            dragon(c, BX + P.x, BY - P.z + P.dy, SC * (1 - clamp(P.z / 2600, 0, 0.14)), { wsx: B.cin ? B.cin.wsx : 1, alpha: B.ended && B.ended.res === 'fail' ? 1 - clamp((performance.now() - B.ended.at) / 3500, 0, 1) : 1 })
            if (P.white > 0) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = P.white * 0.5; dragon(c, BX + P.x, BY - P.z + P.dy, SC * (1 - clamp(P.z / 2600, 0, 0.14)), { wsx: 1 }); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
            // 部位的耐久（受過傷才顯示）
            const S = B.S; if (!S || S.st !== ST.FIGHT || B.ended) return
            const bar = (x, y, v, nm) => { if (v <= 0 || v >= 1000) return; const w = 70; c.fillStyle = '#000b'; c.fillRect(x - w / 2, y, w, 7); c.fillStyle = '#ffb04a'; c.fillRect(x - w / 2 + 1, y + 1, (w - 2) * v / 1000, 5); c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = '#000c'; c.strokeText(nm, x, y - 3); c.fillStyle = '#ffe2b0'; c.fillText(nm, x, y - 3) }
            const by = BY - P.z + P.dy
            bar(BX + P.x, by - 150 * SC + P.head, S.pt[0], '龍角'); bar(BX + P.x - 190 * SC, by - 300 * SC, S.pt[1], '左翼'); bar(BX + P.x + 190 * SC, by - 300 * SC, S.pt[2], '右翼')
            if (S.vu) { c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = '#000c'; const tx = S.vu[0] === 1 ? '頭部破綻 ×1.5' : '虛弱 ×1.5'; if (S.m !== 'a') c.strokeText(tx, BX + P.x, by - 60); c.fillStyle = '#ff8a5a'; if (S.m !== 'a') c.fillText(tx, BX + P.x, by - 60) }
        }

        // ── 登場演出（伺服器的 intro 秒數內播完；預設約 25 秒）：血月 → 月面上的黑影 → 俯衝砸進戰場 → 塵煙中展翼咆哮 → 名號 → 鏡頭回到自己
        function cinTick(dt) {
            const G = E.G, S = B.S
            if (B.st === ST.GATHER && !B.cin) { G.camO = null; return }
            if (!B.cin) { if (B.st === ST.INTRO) B.cin = { dur: B.intro }; else return }
            const C = B.cin, left = -B.t, u = clamp(1 - left / C.dur, 0, 1) // u：0 → 1
            if (B.st >= ST.FIGHT && left <= 0) { if (!C.done) { C.done = true; G.camO = null; E.setZK(ZF); $('#raidCd').textContent = ''; $('#raidCd').className = ''; E.banner('第一階段・降臨') } B.cin = null; return }
            C.u = u
            const hitU = 0.52 // 落地的時間點
            C.hide = u < hitU - 0.02
            C.wsx = u < hitU ? 0.25 : lerp(0.25, 1, smooth((u - hitU - 0.1) / 0.16))
            // 鏡頭：拉遠並移向古龍，最後回到自己
            const w = u < 0.08 ? smooth(u / 0.08) : u > 0.88 ? 1 - smooth((u - 0.88) / 0.12) : 1, p = G.p
            G.camO = { x: lerp(p.x, BX, w), y: lerp(p.y, BY - 60, w) }; E.setZK(lerp(ZF, 0.58, w))
            if (!C.hit && u >= hitU) { C.hit = true; G.shake = 26; B.flash = 1; E.sfx('monster-landing', 1, 0); E.tone(45, 1.4, 'sawtooth', 0.2, -8); for (let i = 0; i < 9; i++) B.dust.push({ x: BX + (hsh(i) - 0.5) * 640, y: BY + 10 + hsh(i + 3) * 120, t: -i * 0.05, k: 'claw' }); B.rings.push({ x: BX, y: BY, ri: 0, ro: 700, t: 0, cin: 1 }) }
            if (!C.roar && u >= hitU + 0.2) { C.roar = true; B.anim = { k: 'roar', t: 0, dur: C.dur * 0.2 }; G.shake = 16; E.tone(70, 2, 'sawtooth', 0.16, -30); E.tone(140, 1.6, 'square', 0.06, -60, 0.1) }
            if (u < hitU && u > 0.3) G.shake = Math.max(G.shake, 2 + 4 * (u - 0.3) / (hitU - 0.3))
            const n = Math.ceil(left); if (left <= 3.2 && left > 0) { const el = $('#raidCd'); if (el.textContent !== String(n)) { el.textContent = n; el.className = 'go'; E.tone(523, 0.12, 'square', 0.07) } }
        }
        // 演出與全場特效：畫在所有東西上面（世界座標）
        function top() {
            if (!B) return
            const c = E.ctx, G = E.G, p = G.p, t = G.t, S = B.S, vw = E.W / E.ZOOM, vh = E.H / E.ZOOM, cx = G.camO ? G.camO.x : p.x, cy = (G.camO ? G.camO.y : p.y) - 20, L = cx - vw / 2, T = cy - vh / 2
            c.imageSmoothingEnabled = true
            // 隕石
            for (const m of B.mets) { const u = clamp(m.t / m.life, 0, 1); if (u >= 1) continue; const x = m.x + (1 - u) * 190, y = m.y - (1 - u) * 620; c.globalCompositeOperation = 'lighter'; const g = c.createLinearGradient(x + 60, y - 190, x, y); g.addColorStop(0, 'rgba(255,60,20,0)'); g.addColorStop(1, 'rgba(255,170,80,0.85)'); c.strokeStyle = g; c.lineWidth = 16; c.lineCap = 'round'; c.beginPath(); c.moveTo(x + 58, y - 186); c.lineTo(x, y); c.stroke(); c.fillStyle = '#fff2c8'; c.beginPath(); c.arc(x, y, 13, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,90,30,0.6)'; c.beginPath(); c.arc(x, y, 24, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over' }
            // 震地的衝擊波
            for (const r of B.rings) { const u = clamp(r.t / 0.55, 0, 1); if (u >= 1) continue; c.save(); c.translate(r.x, r.y); c.scale(1, D.YS); c.strokeStyle = `rgba(255,${r.cin ? 200 : 120},${r.cin ? 160 : 60},${0.8 * (1 - u)})`; c.lineWidth = 26 * (1 - u) + 4; c.beginPath(); c.arc(0, 0, lerp(r.ri, r.ro, r.cin ? u : 0.5 + u * 0.5), 0, TAU); c.stroke(); c.restore() }
            // 爪擊／尾掃的塵煙與爪痕
            for (const d of B.dust) { if (d.t < 0) continue; const u = clamp(d.t / 0.9, 0, 1); if (u >= 1) continue; c.fillStyle = `rgba(120,80,70,${0.45 * (1 - u)})`; for (let i = 0; i < 7; i++) { const a = hsh(i + d.x) * TAU, r = (40 + 130 * u) * (0.5 + hsh(i + 2)); c.beginPath(); c.ellipse(d.x + Math.cos(a) * r, d.y + Math.sin(a) * r * 0.5 - u * 30, 26 + 30 * u, 16 + 18 * u, 0, 0, TAU); c.fill() }
                if (d.k === 'claw' && u < 0.6) { c.strokeStyle = `rgba(255,220,190,${0.9 * (1 - u / 0.6)})`; c.lineWidth = 7; c.lineCap = 'round'; for (let i = -1; i <= 1; i++) { c.beginPath(); c.moveTo(d.x + i * 44 - 30, d.y - 70); c.quadraticCurveTo(d.x + i * 44 + 10, d.y - 10, d.x + i * 44 + 34, d.y + 54); c.stroke() } }
                if (d.k === 'tail' && u < 0.5) { c.save(); c.translate(BX, BY - 20); c.scale(1, D.YS); c.strokeStyle = `rgba(255,120,90,${0.8 * (1 - u * 2)})`; c.lineWidth = 60 * (1 - u); c.beginPath(); c.arc(0, 0, 330, Math.PI / 2 - 1.3 + u * 2.6 - 0.9, Math.PI / 2 - 1.3 + u * 2.6); c.stroke(); c.restore() } }
            // 血焰吐息
            const br = B.breath
            if (br) { const u = (B.t - br.t0) / br.dur; if (u >= 0 && u <= 1) { const a = lerp(br.a0, br.a1, u); c.save(); c.translate(br.x, br.y); c.scale(1, D.YS); c.globalCompositeOperation = 'lighter'
                const g = c.createRadialGradient(0, 0, 20, 0, 0, br.R); g.addColorStop(0, 'rgba(255,240,200,0.75)'); g.addColorStop(0.25, 'rgba(255,120,50,0.55)'); g.addColorStop(0.7, 'rgba(200,20,20,0.35)'); g.addColorStop(1, 'rgba(120,0,0,0)')
                c.fillStyle = g; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, br.R, a - 0.3, a + 0.3); c.closePath(); c.fill()
                for (let i = 0; i < 46; i++) { const w = fr(t * 1.5 + hsh(i)), r = w * br.R, an = a + (hsh(i + 7) - 0.5) * 0.56, s = 12 + w * 52; c.fillStyle = `rgba(255,${200 - 170 * w | 0},${90 - 80 * w | 0},${0.55 * (1 - w)})`; c.beginPath(); c.arc(Math.cos(an) * r, Math.sin(an) * r, s, 0, TAU); c.fill() }
                c.restore(); c.globalCompositeOperation = 'source-over' }
                else if (u < 0) { const hx = BX + B.pose.x, hy = BY - 150 * SC + B.pose.head + 60; c.globalCompositeOperation = 'lighter'; const r = 30 + 40 * clamp(1 + u * br.dur / br.warn, 0, 1); const g = c.createRadialGradient(hx, hy, 2, hx, hy, r); g.addColorStop(0, 'rgba(255,240,200,0.9)'); g.addColorStop(1, 'rgba(255,60,20,0)'); c.fillStyle = g; c.fillRect(hx - r, hy - r, r * 2, r * 2); c.globalCompositeOperation = 'source-over' } }
            // 月蝕咆哮：從古龍擴散到全場的衝擊波
            if (B.roar) { const R = B.roar; let any = false; for (let i = 0; i < R.n; i++) { const u = (B.t - (R.at + i * R.gap) + 0.5) / 0.6; if (u < 0 || u > 1.2) { if (u < 0) any = true; continue } any = true; c.save(); c.translate(BX, BY); c.scale(1, D.YS); c.strokeStyle = `rgba(190,90,255,${0.75 * (1 - u / 1.2)})`; c.lineWidth = 30; c.beginPath(); c.arc(0, 0, u * 1500, 0, TAU); c.stroke(); c.restore() } if (!any) B.roar = null }
            // 俯衝：古龍沿著預警線掠過
            if (B.dive) { const d = B.dive, u = (B.t - d.at + 0.25) / 1.5; if (u > 1.3) B.dive = null; else if (u >= 0 && u <= 1) { const ux = Math.cos(d.a), uy = Math.sin(d.a) * D.YS, x = d.x + ux * d.len * u, y = d.y + uy * d.len * u; c.fillStyle = 'rgba(0,0,0,0.4)'; c.beginPath(); c.ellipse(x, y, 190, 60, 0, 0, TAU); c.fill(); c.globalCompositeOperation = 'lighter'; for (let i = 1; i <= 4; i++) { c.fillStyle = `rgba(255,70,40,${0.1 - i * 0.02})`; c.beginPath(); c.ellipse(x - ux * i * 70, y - uy * i * 70 - 150, 210, 120, 0, 0, TAU); c.fill() } c.globalCompositeOperation = 'source-over'; c.imageSmoothingEnabled = false; dragon(c, x, y - 40, SC * 0.9, { wsx: 1 }); c.imageSmoothingEnabled = true; if (!d.sh) { d.sh = 1; G.shake = Math.max(G.shake, 8) } } }
            // 鎮龍弩與鎖鏈、月石柱
            if (S && S.st === ST.FIGHT) {
                c.imageSmoothingEnabled = true
                if (S.m === 'a' && S.bz) for (let i = 0; i < 4; i++) { const z = D.BZ[i], v = S.bz[i] / 100
                    c.save(); c.translate(z[0], z[1]); c.scale(1, D.YS); c.strokeStyle = v >= 1 ? 'rgba(160,230,255,0.95)' : 'rgba(110,200,255,0.75)'; c.lineWidth = 4; c.setLineDash(v >= 1 ? [] : [14, 10]); c.lineDashOffset = -t * 30; c.beginPath(); c.arc(0, 0, D.BZR, 0, TAU); c.stroke(); c.setLineDash([]); c.fillStyle = `rgba(110,200,255,${0.1 + 0.2 * v})`; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, D.BZR, -Math.PI / 2, -Math.PI / 2 + TAU * v); c.closePath(); c.fill(); c.restore()
                    if (v > 0.02) { const P = B.pose, tx = BX + P.x, ty = BY - P.z - 180; c.strokeStyle = v >= 1 ? '#e8f6ff' : `rgba(190,220,240,${0.35 + 0.5 * v})`; c.lineWidth = v >= 1 ? 5 : 3; c.setLineDash([9, 6]); c.beginPath(); c.moveTo(z[0], z[1] - 54); c.lineTo(lerp(z[0], tx, v), lerp(z[1] - 54, ty, v)); c.stroke(); c.setLineDash([]) }
                    c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = '#000c'; const tx2 = v >= 1 ? '已充滿' : `鎮龍弩 ${Math.round(v * 100)}%（需 ${S.bn} 人）`; c.strokeText(tx2, z[0], z[1] - 96); c.fillStyle = '#bfe4ff'; c.fillText(tx2, z[0], z[1] - 96) }
                if (B.judge) { const left = B.judge.at - B.t; if (left < -1) B.judge = null; else if (left > 0) { c.fillStyle = `rgba(255,0,0,${0.12 + 0.1 * Math.sin(t * 10)})`; c.fillRect(L, T, vw, vh); c.font = `bold 30px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 5; c.strokeStyle = '#000c'; c.strokeText('血月審判 ' + Math.ceil(left), cx, T + vh * 0.24); c.fillStyle = '#ff5a4a'; c.fillText('血月審判 ' + Math.ceil(left), cx, T + vh * 0.24) } }
            }
            // 部位斷裂的碎片
            for (const f of B.brkFx) { const u = clamp(f.t / 1.2, 0, 1); if (u >= 1) continue; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(f.x, f.y, 4, f.x, f.y, 200 * u + 30); g.addColorStop(0, `rgba(255,240,210,${0.9 * (1 - u)})`); g.addColorStop(1, 'rgba(255,90,40,0)'); c.fillStyle = g; c.fillRect(f.x - 240, f.y - 240, 480, 480); c.globalCompositeOperation = 'source-over'; c.fillStyle = f.i === 1 ? '#e6d2a8' : '#7a2a2e'; for (let i = 0; i < 16; i++) { const a = hsh(i + f.i * 9) * TAU, r = 220 * u * (0.4 + hsh(i + 1)); c.fillRect(f.x + Math.cos(a) * r, f.y + Math.sin(a) * r * 0.7 + 320 * u * u, 7, 7) } }
            // 自己的狀態文字
            c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'
            if (p.dead && !B.ended) { const tx = B.camp ? '正在退回營地…' : '倒地：任何人靠近 3 秒就能救起你'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText(tx, p.x, p.y - 70); c.fillStyle = '#ff9a7a'; c.fillText(tx, p.x, p.y - 70) }
            // 第三階段：崩落的邊緣
            if (B.R < D.R) { c.save(); c.scale(1, D.YS); c.strokeStyle = `rgba(255,70,40,${0.55 + 0.25 * Math.sin(t * 5)})`; c.lineWidth = 6; c.beginPath(); c.arc(0, 0, B.R, 0, TAU); c.stroke(); c.fillStyle = 'rgba(160,10,10,0.2)'; c.beginPath(); c.arc(0, 0, D.R + 80, 0, TAU); c.arc(0, 0, B.R, 0, TAU, true); c.fill(); c.restore() }
            cinDraw(c, L, T, vw, vh, cx, cy, t)
            endDraw(c, L, T, vw, vh, cx, cy, t)
            if (B.flash > 0) { c.fillStyle = `rgba(255,${200 - 120 * B.flash | 0},${170 - 130 * B.flash | 0},${Math.min(0.85, B.flash)})`; c.fillRect(L, T, vw, vh) }
            c.imageSmoothingEnabled = false
        }
        function cinDraw(c, L, T, vw, vh, cx, cy, t) {
            const C = B.cin
            // 集結與登場時的血月（戰鬥中留在天邊，小一點）
            const u = C ? C.u || 0 : B.st === ST.GATHER ? 0 : -1
            if (u < 0) return
            const mk = C ? clamp(u / 0.3, 0, 1) : 0, mx = cx, my = T + vh * lerp(0.2, 0.3, mk), mr = lerp(46, vh * 0.3, smooth(mk)), ma = C && u > 0.5 ? 1 - smooth((u - 0.5) / 0.06) : 1
            c.fillStyle = `rgba(20,0,4,${C ? 0.55 * clamp(u / 0.15, 0, 1) * (u > 0.6 ? 1 - smooth((u - 0.6) / 0.3) : 1) : 0})`; c.fillRect(L, T, vw, vh)
            if (ma <= 0) { if (C) cinName(c, T, vh, vw, cx, u); return }
            c.globalAlpha = ma
            let g = c.createRadialGradient(mx, my, mr * 0.3, mx, my, mr * 2.4); g.addColorStop(0, 'rgba(255,70,50,0.55)'); g.addColorStop(1, 'rgba(120,0,10,0)'); c.fillStyle = g; c.fillRect(mx - mr * 2.6, my - mr * 2.6, mr * 5.2, mr * 5.2)
            g = c.createRadialGradient(mx - mr * 0.3, my - mr * 0.3, mr * 0.1, mx, my, mr); g.addColorStop(0, '#ff8a70'); g.addColorStop(0.7, '#c01820'); g.addColorStop(1, '#5a0008'); c.fillStyle = g; c.beginPath(); c.arc(mx, my, mr, 0, TAU); c.fill(); c.globalAlpha = 1
            if (!C) return
            if (u > 0.2 && u < 0.52) { // 月面上的黑影越來越大，最後俯衝下來
                const w = (u - 0.2) / 0.32, s = lerp(0.12, 0.5, w * w) * (vh / 600), fx = mx + Math.sin(w * 5) * mr * 0.5 * (1 - w), fy = lerp(my, my + vh * 0.1, w * w)
                c.save(); c.translate(fx, fy); c.scale(s, s); c.translate(-256, -260); if (IM.sil) c.drawImage(IM.sil, ART.sil[0], ART.sil[1]); c.restore()
                c.strokeStyle = `rgba(40,0,6,${w})`; c.lineWidth = 3; for (let i = 0; i < 7; i++) { const a = hsh(i) * TAU; c.beginPath(); c.moveTo(mx + Math.cos(a) * mr * 0.2, my + Math.sin(a) * mr * 0.2); c.lineTo(mx + Math.cos(a + 0.3) * mr * (0.5 + 0.5 * w), my + Math.sin(a + 0.3) * mr * (0.5 + 0.5 * w)); c.stroke() }
            }
            if (u > 0.44 && u < 0.52) { const w = (u - 0.44) / 0.08; c.fillStyle = `rgba(0,0,0,${0.5 * w})`; c.beginPath(); c.ellipse(BX, BY + 10, 300 * w, 90 * w, 0, 0, TAU); c.fill() } // 落點的影子
            cinName(c, T, vh, vw, cx, u)
        }
        function cinName(c, T, vh, vw, cx, u) {
            if (u > 0.7 && u < 0.9) { // 名號
                const a = u < 0.74 ? (u - 0.7) / 0.04 : u > 0.86 ? 1 - (u - 0.86) / 0.04 : 1, y = T + vh * 0.74, fs = Math.round(Math.min(64, vw * 0.075))
                c.globalAlpha = clamp(a, 0, 1); c.textAlign = 'center'; c.lineJoin = 'round'
                c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 8; c.strokeStyle = '#1a0004'; c.strokeText('血 月 古 龍', cx, y); c.fillStyle = '#ff5a4a'; c.fillText('血 月 古 龍', cx, y)
                c.font = `bold ${Math.round(fs * 0.3)}px ${E.FONT}`; c.lineWidth = 4; c.strokeText('— 月蝕裂谷的主宰 —', cx, y + fs * 0.55); c.fillStyle = '#ffd0c0'; c.fillText('— 月蝕裂谷的主宰 —', cx, y + fs * 0.55); c.globalAlpha = 1
            }
        }

        // ── 結束：擊殺演出（滿地光柱、血月之心）或古龍離去 → 領獎 → 結算畫面
        function endGo(res, last) {
            const G = E.G
            B.ended = { res, at: performance.now(), last, beamsAt: 0, heartAt: 0 }
            G.telegraphs.length = 0; B.breath = null; B.mets.length = 0; B.judge = null; B.roar = null; B.dive = null
            for (const e of G.enemies.slice()) if (e.wbm) { const i = G.enemies.indexOf(e); G.enemies.splice(i, 1) }
            G.p.god = 99; autoAll(); E.show('#raidCards', false); G.boss = null; $('#bossbar').classList.add('hidden')
            if (res === 'win') { G.shake = 24; B.flash = 1; E.banner('血月古龍・討伐成功'); E.tone(60, 2.4, 'sawtooth', 0.18, -30); E.sfx('monster-landing', 1, 0); G.camO = { x: BX, y: BY - 200 }; E.setZK(0.6) }
            else { E.banner('時間到——古龍振翅離去'); E.tone(110, 1.6, 'sine', 0.1, -60) }
        }
        function endTick(dt) {
            const X = B.ended; if (!X) return
            const G = E.G, el = (performance.now() - X.at) / 1000, p = G.p
            if (X.res === 'win') {
                if (el > 1 && el < 4.2 && Math.random() < dt * 9) { const x = BX + (Math.random() - 0.5) * 420, y = BY - 60 - Math.random() * 300; B.brkFx.push({ i: 0, t: 0.5, x, y }); G.shake = Math.max(G.shake, 6) }
                // 滿地光柱：伺服器擲好之後（紫色以上的全場看得到）
                if (!X.beamsAt && B.beams && el > 3.6) { X.beamsAt = el; E.tone(880, 0.5, 'triangle', 0.08); E.tone(1320, 0.7, 'triangle', 0.07, 0, 0.12)
                    B.beams.forEach((b, i) => { const m = b[0] === B.me ? p : B.mates.get(b[0]); if (m) G.items.push({ type: 'fxbeam', q: clamp(b[1] | 0, 0, 5), x: m.x + (hsh(i) - 0.5) * 30, y: m.y + 26, t: -i * 0.07 }) }) }
                if (!X.heartAt && B.beams && el > 6 && B.heartSlot >= 0) { X.heartAt = el; const m = B.heartSlot === B.me ? p : B.mates.get(B.heartSlot); X.hx = m ? m.x : 0; X.hy = m ? m.y : 0; G.camO = { x: X.hx, y: X.hy - 60 }; E.setZK(ZF); G.shake = 12; B.flash = 0.6; E.banner('血月之心 → ' + (B.heartSlot === B.me ? '你！' : nameOf(B.heartSlot))); E.tone(196, 2, 'sine', 0.12, 200); E.tone(392, 1.6, 'triangle', 0.08, 300, 0.2) }
                if (X.heartAt && el > X.heartAt + 3.4) G.camO = null
            } else if (el > 3) G.camO = null
            // 領獎（戰鬥結束後才呼叫，一次）
            if (!B.claimed && B.res && B.res.rw && el > (X.res === 'win' ? 4 : 2)) { B.claimed = true; E.wbClaim(B.id).then((r) => { if (B) { B.rw = r && r.ok ? r : { ok: false, reason: (r && r.reason) || 'net' }; if (r && r.ok && r.gear) r.gear.forEach((k, i) => { const it = E.ITEMS[k]; if (it) G.items.push({ type: 'fxbeam', q: clamp(it.q | 0, 0, 5), x: p.x + (i - (r.gear.length - 1) / 2) * 44, y: p.y + 60, t: -i * 0.25 }) }) } }) }
            const wait = X.res === 'win' ? (B.heartSlot >= 0 ? 11 : 9) : 5
            if (!B.shown && ((B.rw && el > wait) || el > 24)) { B.shown = true; result() }
        }
        function endDraw(c, L, T, vw, vh, cx, cy, t) {
            const X = B.ended; if (!X || X.res !== 'win') return
            const el = (performance.now() - X.at) / 1000
            c.globalCompositeOperation = 'lighter'
            if (el < 5) for (let i = 0; i < 9; i++) { const a = -Math.PI / 2 + (i - 4) * 0.33 + Math.sin(t + i) * 0.05, len = 900 * clamp(el / 2, 0, 1), al = 0.22 * clamp(1 - (el - 3) / 2, 0, 1); const g = c.createLinearGradient(BX, BY - 200, BX + Math.cos(a) * len, BY - 200 + Math.sin(a) * len); g.addColorStop(0, `rgba(255,220,190,${al * 2})`); g.addColorStop(1, 'rgba(255,60,40,0)'); c.strokeStyle = g; c.lineWidth = 34; c.beginPath(); c.moveTo(BX, BY - 200); c.lineTo(BX + Math.cos(a) * len, BY - 200 + Math.sin(a) * len); c.stroke() }
            if (X.heartAt) { // 血月之心的光柱：暗紅帶黑，比紅色更高
                const u = clamp((el - X.heartAt) / 0.5, 0, 1), x = X.hx, y = X.hy, h = 640 * u
                c.globalCompositeOperation = 'source-over'; c.fillStyle = `rgba(20,0,4,${0.55 * u})`; c.fillRect(x - 26, y - h, 52, h)
                c.globalCompositeOperation = 'lighter'; const g = c.createLinearGradient(x, y, x, y - h); g.addColorStop(0, 'rgba(255,60,50,0.95)'); g.addColorStop(0.5, 'rgba(200,10,30,0.7)'); g.addColorStop(1, 'rgba(120,0,20,0)'); c.fillStyle = g; c.fillRect(x - 16, y - h, 32, h); c.fillStyle = 'rgba(255,230,220,0.8)'; c.fillRect(x - 4, y - h, 8, h)
                for (let i = 0; i < 22; i++) { const w = fr(t * 0.7 + hsh(i)); c.fillStyle = `rgba(255,${60 + 100 * hsh(i) | 0},60,${1 - w})`; c.fillRect(x + (hsh(i + 4) - 0.5) * 90, y - w * h, 4, 9) }
                c.save(); c.translate(x, y); c.scale(1, D.YS); c.strokeStyle = `rgba(255,80,60,${0.8 * u})`; c.lineWidth = 5; c.beginPath(); c.arc(0, 0, 70 + Math.sin(t * 5) * 6, 0, TAU); c.stroke(); c.restore()
            }
            c.globalCompositeOperation = 'source-over'
        }
        function result() {
            const G = E.G, R = B.res || {}, rw = B.rw && B.rw.ok ? B.rw : null, mine = (R.rows || []).find((r) => r[0] === B.me), win = B.ended.res === 'win'
            const esc = E.esc, itn = (k) => { const it = E.ITEMS[k]; return it ? `<span style="color:${(E.RARITY[it.q | 0] || [])[1] || '#fff'}">${esc(it.name || k)}</span>` : `<span>${esc(k)}</span>` }
            const tt = R.titles || {}, tl = ['dmg', 'mech', 'res', 'last'].map((k) => `<div><b>${TITLE[k]}</b>${tt[k] >= 0 ? esc(nameOf(tt[k])) : '—'}</div>`).join('')
            const tier = rw ? rw.tier : mine ? mine[1] : 0
            let loot = ''
            if (rw) { loot = (rw.gear || []).map(itn).join('') + (rw.bag || []).map((b) => { const it = E.ITEMS[b[0]]; return `<span>${esc(it ? it.name || b[0] : b[0])} ×${b[1]}</span>` }).join('') }
            const w = document.createElement('div'); w.id = 'wbRes'
            w.innerHTML = `<div class="wbc"><h2 class="${win ? 'win' : 'fail'}">${win ? '討 伐 成 功' : '古 龍 離 去'}</h2><div>${win ? '用時 ' + E.fmtTime(R.t || 0) : (B.limit % 60 ? E.fmtTime(B.limit) : B.limit / 60 + ' 分鐘') + '內沒有擊殺'}　・　參與 ${R.n || 0} 人${(R.brk || []).length ? '　・　斷裂部位 ' + R.brk.length : ''}</div>
<div class="tier">${tier ? '你的評價：' + TIER[tier] : '這一場沒有達到領獎條件（在場 3 分鐘以上並有貢獻）'}</div>${mine ? `<div class="note">輸出 ${mine[3].toLocaleString()}　救援 ${mine[4]}　鎮龍弩 ${mine[5]} 秒</div>` : ''}
<div class="tt">${tl}</div>${win && B.heartSlot >= 0 ? `<div class="heart">血月之心 → ${esc(nameOf(B.heartSlot))}</div>` : ''}
${loot ? `<div class="loot">${loot}</div>` : tier && !rw ? '<div class="note">獎勵稍後可以在村莊領取（連線恢復後自動領取）。</div>' : ''}${rw && rw.test ? '<div class="note">測試場：獎勵只顯示，不會進背包。</div>' : rw && rw.mail ? '<div class="note">背包放不下的戰利品已寄到信箱（保留 48 小時）。</div>' : ''}
<button data-a="x">返回村莊</button></div>`
            document.body.appendChild(w)
            w.querySelector('button').onclick = () => { w.remove(); E.enterTown(true) }
            E.tone(win ? 784 : 220, 0.4, 'triangle', 0.08); if (win) E.tone(1175, 0.6, 'triangle', 0.07, 0, 0.15)
        }
        // 中途離開（或斷線）的人：回村莊後補領
        function lateClaim(ev) { W.claimBusy = true; E.wbClaim(ev).then((r) => { W.claimBusy = false; if (r && r.ok && !r.dup) { const n = (r.gear || []).length; E.chatLine('sys', '', `🌑 血月降臨的獎勵已領取：${TIER[r.tier] || ''}${n ? '・裝備 ' + n + ' 件' : ''}${r.test ? '（測試場：只顯示）' : ''}`) } if (W.info) W.info.claim = [] }, () => { W.claimBusy = false }) }

        // ── 地面與場景物件
        function ground(L, T, vw, vh) {
            if (!B) return
            const c = E.ctx, t = E.G.t
            c.imageSmoothingEnabled = true
            if (B.groundCv) { const k = D.R / 420; c.drawImage(B.groundCv, -440 * k, -320 * k, 880 * k, 640 * k) }
            // 北側的崖：古龍站的地方
            const g = c.createLinearGradient(0, BY - 140, 0, BY + 40); g.addColorStop(0, 'rgba(0,0,0,0.85)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(-700, BY - 300, 1400, 340)
            // 月石柱
            for (const q of D.PIL) { c.fillStyle = 'rgba(0,0,0,0.35)'; c.beginPath(); c.ellipse(q[0], q[1] + 44, 60, 30, 0, 0, TAU); c.fill() }
            // 營地（南側）的火光
            c.globalCompositeOperation = 'lighter'
            for (const x of [-150, 150]) { const gg = c.createRadialGradient(x, D.CAMP[1] + 40, 4, x, D.CAMP[1] + 40, 90 + Math.sin(t * 9 + x) * 6); gg.addColorStop(0, 'rgba(255,170,70,0.4)'); gg.addColorStop(1, 'rgba(255,120,30,0)'); c.fillStyle = gg; c.fillRect(x - 100, D.CAMP[1] - 60, 200, 200) }
            c.globalCompositeOperation = 'source-over'
            c.imageSmoothingEnabled = false
        }
        function list(dl) {
            if (!B) return
            for (const m of B.near) if (m.lod < 3) dl.push(m)
            if (B.st >= ST.INTRO) dl.push(B.drg || (B.drg = { k: 7, drg: 1, x: BX, y: BY - 70 }))
            for (let i = 0; i < 4; i++) { dl.push(B.pil[i] || (B.pil[i] = { k: 7, pil: i, x: D.PIL[i][0], y: D.PIL[i][1] })) ; dl.push(B.bzo[i] || (B.bzo[i] = { k: 7, bz: i, x: D.BZ[i][0], y: D.BZ[i][1] })) }
        }
        function mate(o) {
            const c = E.ctx, t = E.G.t
            if (o.drg) return draw()
            if (o.pil !== undefined && IM.pil) { c.imageSmoothingEnabled = false; const w = IM.pil.width * 1.15, h = IM.pil.height * 1.15; c.drawImage(IM.pil, o.x - w / 2, o.y - h + 26, w, h); if (B.judge) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.35 + 0.25 * Math.sin(t * 8); c.drawImage(IM.pil, o.x - w / 2, o.y - h + 26, w, h); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' } return }
            if (o.bz !== undefined && IM.bz) { c.imageSmoothingEnabled = false; const w = IM.bz.width, h = IM.bz.height; c.drawImage(IM.bz, o.x - w / 2, o.y - h + 16, w, h); return }
            if (o.pil !== undefined) { // 月石柱
                c.fillStyle = '#2a2530'; c.fillRect(o.x - 20, o.y - 120, 40, 124); c.fillStyle = '#4a4458'; c.fillRect(o.x - 20, o.y - 120, 12, 124); c.fillStyle = '#8fb8ff'; c.globalAlpha = 0.5 + 0.3 * Math.sin(t * 2 + o.pil); c.fillRect(o.x - 5, o.y - 100, 10, 26); c.fillRect(o.x - 5, o.y - 62, 10, 12); c.globalAlpha = 1; c.fillStyle = '#1a1620'; c.fillRect(o.x - 26, o.y - 6, 52, 12); return
            }
            if (o.bz !== undefined) { // 鎮龍弩
                c.fillStyle = '#3a2a1c'; c.fillRect(o.x - 26, o.y - 12, 52, 16); c.fillStyle = '#6a4a2c'; c.fillRect(o.x - 6, o.y - 58, 12, 50); c.strokeStyle = '#c9b48a'; c.lineWidth = 5; c.beginPath(); c.arc(o.x, o.y - 52, 34, Math.PI * 1.1, Math.PI * 1.9); c.stroke(); c.strokeStyle = '#e8e0d0'; c.lineWidth = 2; c.beginPath(); c.moveTo(o.x - 32, o.y - 62); c.lineTo(o.x, o.y - 40); c.lineTo(o.x + 32, o.y - 62); c.stroke(); return
            }
            const hidden = B.cin && B.cin.u > 0.1 && B.cin.u < 0.86
            if (o.lod === 1) { // 簡化的身影：一個帶職業顏色的小人影（不載圖頁、不畫名字）
                const sp = E.sprOf(E.myCls(), E.mySkin()), act = o.down ? 'death' : o.moving ? 'walk' : 'idle', n = E.nfOf(sp, act)
                c.globalAlpha = 0.5; E.drawSpr(sp, act, o.dir, o.down ? Math.min(n - 1, Math.floor(o.dt / 0.9 * n)) : Math.floor(o.at * (o.moving ? 10 * n / 6 : n * 1.25)) % n, o.x, o.y); c.globalAlpha = 1
                if (o.down) { c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('倒地', o.x, o.y - 70); c.fillStyle = '#ff9a7a'; c.fillText('倒地', o.x, o.y - 70) }
                return
            }
            const spr = E.sprOf(o.cls, o.skin); let act, frm
            if (o.down) { act = 'death'; const n = E.nfOf(spr, 'death'); frm = Math.min(n - 1, Math.floor(o.dt / 0.9 * n)) }
            else if (o.atk && !hold()) { act = o.moving && E.nfOf(spr, 'runatk') ? 'runatk' : 'attack'; const n = E.nfOf(spr, act); frm = Math.floor(o.at * n / 0.3) % n }
            else { act = o.moving ? 'walk' : 'idle'; const n = E.nfOf(spr, act); frm = Math.floor(o.at * (o.moving ? 10 * n / 6 : n * 1.25)) % n }
            if (o.cast > 0) { c.globalCompositeOperation = 'lighter'; const col = (E.CLASSES[o.cls] || {}).c || '#fff', r = 30 + (1.2 - o.cast) * 70; c.strokeStyle = col; c.globalAlpha = clamp(o.cast, 0, 1) * 0.8; c.lineWidth = 5; c.beginPath(); c.ellipse(o.x, o.y - 6, r, r * 0.6, 0, 0, TAU); c.stroke(); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
            E.drawSpr(spr, act, o.dir, frm, o.x, o.y)
            if (o.down) { // 倒地：救援進度圈（伺服器的進度）
                c.strokeStyle = '#000a'; c.lineWidth = 6; c.beginPath(); c.arc(o.x, o.y - 66, 12, 0, TAU); c.stroke(); c.strokeStyle = '#8fe08a'; c.lineWidth = 4; c.beginPath(); c.arc(o.x, o.y - 66, 12, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(o.hp / 100, 0, 1)); c.stroke()
                c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('靠近救援', o.x, o.y - 84); c.fillStyle = '#ff9a7a'; c.fillText('靠近救援', o.x, o.y - 84)
            } else if (o.nm && !hidden) {
                const w = 40, y = o.y - 74
                c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
                c.strokeText(o.name, o.x, y - 4); c.fillStyle = '#bfe4ff'; c.fillText(o.name, o.x, y - 4)
                c.fillStyle = '#000a'; c.fillRect(o.x - w / 2, y, w, 5); c.fillStyle = o.hp > 35 ? '#6fd66a' : '#ff5a3a'; c.fillRect(o.x - w / 2 + 1, y + 1, (w - 2) * o.hp / 100, 3)
            }
        }
        const under = () => { }, over = () => { }
        function hud() {
            const S = B.S, G = E.G; let info = '正在連接戰場…'
            const c = E.net()
            if (S) {
                const n = S.pl.length / 5
                if (S.st === ST.GATHER) info = `營地集結・${n} 人　${Math.max(0, Math.ceil(-B.t - B.intro))} 秒後古龍降臨`
                else if (S.st === ST.INTRO) info = '血月降臨……'
                else if (S.st === ST.FIGHT) info = (S.m === 'a' ? `升空中：鎮龍弩 ${S.bz ? S.bz.filter((v) => v >= 100).length : 0} / ${S.bk || 4}` + (S.bw > 0 ? `　剩 ${Math.ceil(S.bw)} 秒` : '') : S.m === 'c' ? '古龍墜地！虛弱 ×1.5' : S.m === 'j' ? '血月審判' : ['', '第一階段・降臨', '第二階段・升空', '第三階段・狂月'][S.ph]) + `　・　${n} 人` + (B.limit - B.t < 60 ? '　⚠ 時間快到了' : '')
                else info = S.st === ST.WIN ? '討伐成功' : '古龍離去'
            }
            if (!c || !c.online) info = '⚠ 連線中斷，正在重新連線…'; else if (S && performance.now() - B.lastS > 4000 && !B.ended) info = '⚠ 戰場訊號中斷，等待恢復…'
            const el = $('#raidInfo'); if (el.textContent !== info) el.textContent = info
            if (S && S.st === ST.FIGHT && G.boss) { const nm = '血月古龍' + (S.ht > 0 ? '・心臟顯露' : ''); if ($('#bossname').textContent !== nm) $('#bossname').textContent = nm }
        }
        function menu() { if (!B) return; if (B.shown) return; if (confirm(B.ended ? '返回村莊？' : '離開血月降臨？\n離開後可以在進場時間內從裂隙回來；已經累積的貢獻會保留。')) E.enterTown(true) }

        dom()
        return { W, get B() { return B }, pots, potsDone, sched, phase, omen, poll, pre, setup, town, stop, townTick, townDraw, enter, card, msg, tick, ent, move, hit, hold, under, over, list, mate, top, ground, clock, key, menu, quit: menu, draw, art, dbg: { IM, ART, dragon, take, applyEv, E } }
    }
})()
