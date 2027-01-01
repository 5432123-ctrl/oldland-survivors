// OLDLAND Survivors — 世界 BOSS「血月降臨」（PLAN-006）：用戶端。
// 古龍的生命、階段、部位、出招、鎮龍弩、救援、勝負都由伺服器服務決定（tools/worldboss/），每秒 8 份快照經大廳中繼送給全場；
// 這裡負責：村莊的預告（天色、活動徽章、預告卡、裂隙）、戰場畫面（古龍的骨架動畫、登場與擊殺演出、技能特效）、
// 自己的走位與受擊判定（照預警圈結算，和全遊戲一樣）、把自己的狀態與「對各部位的累計傷害」送給伺服器。
// 戰鬥中不呼叫資料庫：進場一次（wb_join）、結束後領獎一次（wb_claim）。封包格式與簽章在 src/wbdef.js（伺服器共用）。
; (function () {
    'use strict'
    window.OLWBoss = function (E) {
        const DEF = window.OL_WBDEF; if (!DEF) return null
        const { D, ed, macKey, mac, chainStep, packIn, dirAng, gAng, dir8 } = DEF, ST = D.ST, $ = E.$, clamp = E.clamp, TAU = Math.PI * 2, tdec = new TextDecoder()
        const lerp = (a, b, k) => a + (b - a) * k, smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x) }, fr = (x) => x - Math.floor(x), hsh = (i) => fr(Math.sin(i * 127.1 + 3.7) * 43758.5453)
        let BX = D.boss[0], BY = D.boss[1] // 古龍目前的位置（v2：跟著伺服器的快照在戰場上移動；開場與轉階段時在北側崖邊）
        const SC = D.SC, DS = 2.0 // DS：古龍 v2 精靈圖的繪製倍率（256 圖格，畫面上約 590px 寬）
        let ZF = 0.7 // 戰鬥中的鏡頭倍率（拉遠：古龍很大；手機橫向畫面矮，拉遠少一點，自己的角色才不會太小）
        const RIFT = { x: 950, y: 700 } // 村莊廣場（噴水池南側）
        const TIER = ['', '討伐者', '勇者', '英雄'], TITLE = { dmg: '破軍', mech: '鎮龍者', res: '不倒者', last: '最後一擊' }
        const WHY = { banned: '帳號已被停權。', restart: '伺服器已經更新，請重新整理頁面。', ops: '活動維護中，暫時不能進入。', off: '血月降臨目前沒有開放。', need: '要先通關「哥布林之夜・普通」才能參加血月降臨。',
            none: '裂隙已經關閉了。', early: '裂隙還沒有打開。', late: '已經超過這一場的進場時間。', full: '戰場已經滿了。', wait: '裂隙正在成形，請稍等幾秒再進入。', net: '連不上伺服器，請再試一次。', busy: '已經有一場還沒結束的場次。', cv: '古龍已經更新了，請重新整理頁面後再進場。' }

        // ───────────────────────── 美術：古龍的圖層（tools/worldboss/cut-dragon.py 切出來的；座標是 512×512 母圖上的位置） ─────────────────────────
        // v2（2026-12-20）：古龍是 PixelLab 八方向精靈（tools/worldboss/build-drg2.py：每個動作一張圖，列＝下／右下／右／右上／上，左側三個方向水平翻轉；
        //   每幀各自裁切，位置記在 drg2.json）。舊的分層圖只留剪影（預告卡、血月裡的黑影）。場景物件也是 PixelLab（wb_*）
        const PROP = { bz: 'prop_ballista', pil: 'prop_pillar', rock: 'wb_rock', ribs: 'wb_ribs', spire: 'wb_spire', brazier: 'wb_brazier', skull: 'wb_skull', arms: 'wb_arms', banner: 'wb_banner' }
        const ART = { sil: [5, 50] }
        const DACT = ['idle', 'walk', 'claw', 'tail', 'breath', 'roar', 'wing', 'pounce', 'hurt', 'death']
        // v2.1（2026-12-20）：古龍招式的獨立特效（PixelLab VFX，tools/worldboss/build-vfx.py → fx_<名>.png＋fx.json）與音效（PixelLab，assets/audio/wb-*.mp3）
        //   火焰不再畫在古龍的動作圖裡（256 圖格會切掉）：吐息時從「嘴」（drg2.json 的 mouth）另外畫，任何角度、任何長度都完整
        const FXK = ['jet', 'orb', 'boom', 'claw', 'slam', 'scorch', 'meteor', 'charge', 'tail', 'gust', 'dust', 'gfire']
        const SND = ['wb-roar', 'wb-breath', 'wb-boom', 'wb-slam', 'wb-wing', 'wb-claw', 'wb-meteor']
        const IM = {}; let artReq = null, DM = null, FXM = null
        const aV = () => ((document.querySelector('script[src*="wb.js?v="]') || {}).src || '').split('?v=')[1] || ''
        const img = (f, k) => new Promise((ok) => { const im = new Image(); im.onload = () => { IM[k] = im; ok(true) }; im.onerror = () => ok(false); const v = aV(); im.src = 'assets/v2/wb/' + f + '.png' + (v ? '?v=' + v : '') })
        function art() { // 進場前下載（古龍 10 張動作圖約 3 MB＋場景物件）；戰鬥中不再下載任何東西
            if (artReq) return artReq
            const v = aV()
            const meta = DM ? Promise.resolve(true) : fetch('assets/v2/wb/drg2.json' + (v ? '?v=' + v : '')).then((r) => r.json()).then((j) => { DM = j; return true }, () => false)
            const fxm = FXM ? Promise.resolve(true) : fetch('assets/v2/wb/fx.json' + (v ? '?v=' + v : '')).then((r) => r.json()).then((j) => { FXM = j; return true }, () => false)
            if (E.sfxLoad) E.sfxLoad(SND)
            artReq = Promise.all([meta, fxm].concat(FXK.map((k) => img('fx_' + k, 'fx_' + k)), Object.keys(ART).map((k) => img('drg_' + k, k)), Object.keys(PROP).map((k) => img(PROP[k], k)), DACT.map((a) => img('drg2_' + a, 'd_' + a)))).then((a) => { const all = a.every(Boolean); if (!all) artReq = null; return all })
            return artReq
        }

        // ───────────────────────── 村莊：排程、預告、裂隙 ─────────────────────────
        const W = { info: null, skew: 0, at: -1e9, busy: false, said: {}, point: false, joinBusy: false, cardOpen: false, near: false }
        let B = null
        const now = () => Date.now() + W.skew
        const acct = () => E.acct()
        // 聖誕節限定的黑化聖誕老人（src/xmasboss.js）：同一套排程、進場與頻道，場次的 boss 是 'xmas' 時村莊的預告與整個戰場都交給它；沒有那個檔案就完全不影響古龍
        const XM = window.OLXmasBoss ? window.OLXmasBoss(E, { W, now, sched, phase, omen: () => omen(), poll, fmtLeft: (ms) => fmtLeft(ms), closeCard: () => closeCard(), RIFT, WHY }) : null
        const isX = () => !!(XM && XM.is())
        // 目前相關的場次時間：{ t0, gather, intro, late, pre, live（伺服器已經有這一場）, kind }
        function sched() {
            const I = W.info; if (!I || !I.on) return null
            if (I.ev) return { t0: I.ev.t0, gather: I.ev.gather, intro: I.ev.intro, late: I.ev.late, limit: I.ev.limit || 900, pre: I.ev.kind === 'test' ? 600 : I.pre, live: true, kind: I.ev.kind, state: I.ev.state, st: I.ev.st, boss: I.ev.boss || '' }
            if (!I.next) return null
            return { t0: I.next, gather: 300, intro: 25, late: 600, limit: 900, pre: I.pre, live: false, kind: 'weekly', state: '' }
        }
        const NOTICE = 3 * 3600000
        // none 還早（什麼都不顯示）｜far（開場前 3 小時內：徽章顯示「預告」與開放時間）｜pre（預告期間：天色變紅）｜open（裂隙開著，可以進場）｜shut（戰鬥中但不能再加入）
        function phase() {
            const s = sched(); if (!s) return 'none'
            const t = now(), end = s.t0 + (s.gather + s.intro + s.late) * 1000
            if (t < s.t0 - Math.max(NOTICE, s.pre * 1000)) return 'none' // 開場前 3 小時才出現活動徽章（創辦人 2026-12-26：太早出現會被誤會成已經開始；之前是前一天中午）
            if (t < s.t0 - s.pre * 1000) return 'far'
            if (t < s.t0) return 'pre'
            if (t < end && (s.live ? s.state !== 'sched' || t < s.t0 + 90000 : t < s.t0 + 90000)) return 'open'
            if (t < s.t0 + (s.gather + s.intro + (s.limit || 900)) * 1000 && s.live) return 'shut'
            return 'none'
        }
        const omen = () => { const s = sched(), p = phase(); return !s ? 0 : p === 'pre' ? clamp(1 - (s.t0 - now()) / (s.pre * 1000), 0.08, 1) : p === 'open' || p === 'shut' ? 1 : 0 }
        function poll(force) {
            if (W.busy || !acct()) return
            const p = phase(), every = (p === 'open' || p === 'shut' ? 20000 : p === 'pre' ? 30000 : 300000) * (W.jit || (W.jit = 0.85 + Math.random() * 0.3)) // 活動中 20 秒一次（T-W02 前 12 秒），每個人的間隔略有不同，不會同時問
            if (!force && performance.now() - W.at < every) return
            W.busy = true; W.at = performance.now()
            const t0 = Date.now()
            E.rpc('wb_info').then((r) => {
                W.busy = false
                if (!r || !r.ok) { W.info = null; chip(); return }
                if (r.now) W.skew = r.now + (Date.now() - t0) / 2 - Date.now()
                W.info = r; chip(); cardAuto(); if (E.chestSync) E.chestSync()
                if (r.claim && r.claim.length && !B && !W.claimBusy && E.state === 'town') lateClaim(r.claim[0])
            }, (x) => { W.busy = false; if (E.noFn(x)) W.info = null }) // 伺服器還沒有這個功能：當作沒開
        }
        const fmtLeft = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}` }
        const hm = (ms) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` } // 開放時間（玩家裝置的時區）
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
#wbCard .pv{display:inline-block;margin:2px 0 6px;padding:3px 14px;border-radius:12px;border:1px solid #c9a060;background:#0006;color:#ffe2a8;font-weight:bold;font-size:14px;line-height:1.4;letter-spacing:1px}#wbCard .pv:empty{display:none}#wbCard .cd{font:bold 34px/1.1 inherit;color:#fff;font-variant-numeric:tabular-nums;text-shadow:0 0 12px #ff4a3a}#wbCard p{margin:6px 0;font-size:14.5px;line-height:1.6;color:#e2c8b6}
#wbCard .row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:12px}#wbCard button{min-height:46px;min-width:120px;padding:8px 18px;border-radius:8px;border:1px solid #b9483f;background:#4a1014;color:#fff;font:bold 15px inherit;cursor:pointer}
#wbCard button.go{background:linear-gradient(#b0262a,#6a1014);border-color:#ff8a70}#wbCard .x{position:absolute;right:6px;top:6px;min-width:44px;min-height:44px;border:0;background:none;font-size:20px;color:#e2c8b6}
#wbCard .tst{margin-top:10px;padding-top:10px;border-top:1px dashed #6a2a2a;font-size:12.5px;color:#c9a08e}
#wbRes{position:fixed;inset:0;z-index:58;display:flex;align-items:center;justify-content:center;background:#0009}
#wbRes .wbc{width:min(94vw,520px);max-height:92vh;overflow:auto;padding:18px;border-radius:12px;border:1px solid #8a2024;background:linear-gradient(#2a0a0e,#120507);color:#f1dccb;text-align:center}
#wbRes h2{margin:0 0 4px;font-size:28px;letter-spacing:6px}#wbRes h2.win{color:#ffd76a;text-shadow:0 0 16px #ff8a2a}#wbRes h2.fail{color:#b9a9a0}
#wbRes .tier{font:bold 22px inherit;margin:8px 0 2px;color:#fff}#wbRes .tt{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:10px 0;font-size:13.5px}#wbRes .tt div{padding:6px;border-radius:6px;background:#3a1216}#wbRes .tt b{display:block;color:#ffb89a;font-size:12px}
#wbRes .loot{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin:8px 0}#wbRes .loot span{padding:5px 10px;border-radius:6px;background:#1c0c0e;border:1px solid #5a2a2a;font-size:13.5px}
#wbRes .chest{margin:8px 0;padding:8px;border-radius:8px;border:1px solid #c8343a;background:radial-gradient(#5a0a12,#22050a);color:#ffe0c8;font:bold 17px inherit;box-shadow:0 0 16px #ff2a3a55}#wbRes .chest.ex{border-color:#ffd27a;background:radial-gradient(#6a3a0a,#2a1204);box-shadow:0 0 22px #ffb43a88;animation:wbExIn .6s ease-out both}@keyframes wbExIn{0%{transform:scale(.6);opacity:0}60%{transform:scale(1.08)}100%{transform:none;opacity:1}}#wbRes .chest small{display:block;font:12px inherit;opacity:.8;margin-top:2px}
#wbRes .heart{margin:8px 0;padding:8px;border-radius:8px;background:radial-gradient(#6a0a12,#2a0508);color:#ffd0c0;font-weight:bold}#wbRes .note{font-size:12.5px;color:#b9988a;margin-top:6px}
#wbRes button{margin-top:12px;min-height:48px;min-width:200px;border-radius:8px;border:1px solid #ff8a70;background:linear-gradient(#b0262a,#6a1014);color:#fff;font:bold 16px inherit;cursor:pointer}
#wbCamp{position:absolute;pointer-events:auto;left:50%;bottom:calc(150px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:7;min-height:50px;padding:8px 22px;border-radius:9px;border:1px solid #c9b48a;background:#2a2016ee;color:#ffe9c0;font:bold 16px inherit;cursor:pointer}
@media (max-height:420px){#wbCard canvas{width:120px}#wbCard h2{font-size:20px}#wbCard .cd{font-size:26px}#wbCard p{font-size:13px;margin:3px 0}#wbEnter{bottom:calc(70px + env(safe-area-inset-bottom))}}
#wbSoul{position:absolute;pointer-events:auto;left:50%;bottom:calc(58px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:7;padding:5px 14px;border-radius:8px;border:1px solid #6fd6c8;background:#0d1f22e6;color:#d8fff8;font:13px inherit;white-space:nowrap;cursor:pointer}
#wbSoul.no{border-color:#6a6a6a;color:#b8b8b8}
@media (max-height:420px){#wbSoul{bottom:calc(36px + env(safe-area-inset-bottom));font-size:12px;padding:3px 10px}}
#wbClash{position:absolute;inset:0;z-index:8;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent}
#wbClash.on{pointer-events:auto;cursor:pointer}
#wbClash .pn{position:absolute;left:50%;top:150px;transform:translateX(-50%);width:min(78vw,420px);text-align:center;color:#fff;text-shadow:0 1px 3px #000,0 0 4px #000;pointer-events:none}
#wbClash .tug{display:flex;align-items:center;gap:6px}
#wbClash .sd{flex:none;font:bold 13px inherit;letter-spacing:1px}#wbClash .sd.pl{color:#9fe6ff}#wbClash .sd.dr{color:#ff9a5a}
#wbClash .bar{position:relative;flex:1;height:20px;border-radius:10px;border:2px solid #ffe0a0;background:linear-gradient(90deg,#d8400f,#ff8a1a 45%,#7a1006);overflow:hidden;box-shadow:0 0 12px #000c}
#wbClash .bar i{position:absolute;left:0;top:0;bottom:0;width:50%;background:linear-gradient(90deg,#1a5cd0,#6fc8ff 80%,#fff)}
#wbClash .bar u{position:absolute;top:0;bottom:0;left:50%;width:6px;margin-left:-3px;background:#fff;box-shadow:0 0 10px 4px #fff,0 0 20px 8px #ffd27a}
#wbClash.dng .bar{animation:wbDng .35s infinite}
@keyframes wbDng{50%{border-color:#ff3a2a;box-shadow:0 0 18px #ff2a1a}}
#wbClash .row{display:inline-flex;justify-content:center;align-items:baseline;gap:10px;margin-top:4px;padding:1px 12px;border-radius:12px;background:#0009;font:bold 14px inherit}
#wbClash .row .tap{display:inline-block;font-size:17px;letter-spacing:2px;white-space:nowrap}#wbClash.on .row .tap{animation:wbTap .5s infinite}
#wbClash .row .me{color:#9fe6ff;white-space:nowrap}#wbClash .row .tm{color:#ffd0a0;font-variant-numeric:tabular-nums;white-space:nowrap}
@keyframes wbTap{50%{color:#9fe6ff}}
#wbClash.ok .row .tap{color:#bfeeff}#wbClash.bad .row .tap{color:#ff6a5a}
@media (max-width:480px){#wbClash .pn{top:166px}}
@media (max-height:420px){#wbClash .pn{top:138px;width:min(56vw,380px)}#wbClash .bar{height:16px}#wbClash .sd{font-size:12px}#wbClash .row{font-size:12.5px;margin-top:2px}#wbClash .row .tap{font-size:14px}}`
            document.head.appendChild(st)
            const town = $('#town'), hud = $('#hud')
            const c = document.createElement('button'); c.id = 'wbChip'; c.className = 'hidden'; c.onclick = () => card(true); town.appendChild(c)
            const en = document.createElement('button'); en.id = 'wbEnter'; en.className = 'hidden'; en.textContent = '進入血月裂隙'; en.onclick = () => enter(); town.appendChild(en)
            const so = document.createElement('button'); so.id = 'wbSoul'; so.className = 'hidden'; so.onclick = () => { W.noSoul = !W.noSoul; soulBtn(true) }; town.appendChild(so) // 這一場帶的魂魄（按一下切換帶／不帶）
            const cp = document.createElement('button'); cp.id = 'wbCamp'; cp.className = 'hidden'; cp.textContent = '退回營地重生'; cp.onclick = () => { if (B) { B.camp = true; E.show('#wbCamp', false) } }; hud.appendChild(cp)
            // 龍焰對抗的介面：透明的一層蓋住整個畫面（對抗中點哪裡都算；多指輪流點也各算一下），看得到的只有上方一條拉鋸能量條（左邊我方、右邊古龍）
            const cl = document.createElement('div'); cl.id = 'wbClash'; cl.className = 'hidden'
            cl.innerHTML = '<div class="pn"><div class="tug"><span class="sd pl">我方</span><div class="bar"><i></i><u></u></div><span class="sd dr">古龍</span></div><div class="row"><b class="tap"></b><span class="me"></span><span class="tm"></span></div></div>'
            cl.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); clashTap() })
            for (const k of ['touchstart', 'touchmove', 'mousedown', 'contextmenu']) cl.addEventListener(k, (e) => { if (e.cancelable) e.preventDefault(); e.stopPropagation() }, { passive: false })
            hud.appendChild(cl)
        }
        function chip() {
            const el = $('#wbChip'); if (!el) return
            const p = phase(), s = sched(), on = ((!!s && p !== 'none') || tstAny()) && E.state === 'town' // Beta 的測試玩家：沒有場次的日子也看得到徽章（從預告卡排測試場）
            el.classList.toggle('hidden', !on); if (!on) return
            el.classList.toggle('open', p === 'open')
            if (isX()) { const hx = XM.chipHtml(p, s); if (el.innerHTML !== hx) el.innerHTML = hx; return }
            const h = p === 'open' ? '血月裂隙已開啟<b>前往廣場</b>' : p === 'shut' ? '血月降臨<b>討伐進行中</b>' : p === 'none' ? '血月降臨<b>測試場</b>' : `預告・血月降臨<b>${hm(s.t0)} 開放・還有 ${fmtLeft(s.t0 - now())}</b>`
            if (el.innerHTML !== h) el.innerHTML = h
        }
        // 預告卡：預告期間第一次進村莊自動跳一次（每一場一次）；之後點活動徽章再看
        function cardAuto() { const s = sched(), p = phase(); if (!s || (p !== 'pre' && p !== 'open') || E.state !== 'town' || B) return; let k = ''; try { k = localStorage.getItem('ol_wb_card') || '' } catch (e) { } if (k === String(s.t0)) return; try { localStorage.setItem('ol_wb_card', String(s.t0)) } catch (e) { } card(false) }
        const tstAny = () => !!(E.beta && W.info && W.info.on && W.info.tester && !isX())
        function card(manual) {
            const s = sched(); if (!s && !tstAny()) return
            if (isX()) return XM.card(manual)
            closeCard(); art()
            const w = document.createElement('div'); w.id = 'wbCard'
            const I = W.info, tester = I && I.tester
            w.innerHTML = `<div class="wbc"><button class="x" data-a="x" aria-label="關閉">✕</button><canvas width="300" height="230"></canvas><h2>血月降臨</h2><div class="pv"></div><div class="cd"></div><p class="d"></p>
<div class="row"><button class="go hidden" data-a="go">前往裂隙</button><button data-a="x">知道了</button></div>${tester ? '<div class="tst">測試服：<button data-a="t">排一場測試場（45 秒後開裂隙）</button><div class="tm"></div>' + (E.beta && I.chest && I.chest.on ? `<button data-a="c" style="margin-top:8px">🎁 開箱體驗（測試寶箱 ${I.chest.tn | 0} 個）</button>` : '') + '</div>' : ''}</div>`
            document.body.appendChild(w); W.cardOpen = true
            w.addEventListener('click', (e) => { if (e.target === w) return closeCard(); const a = e.target.closest('[data-a]'); if (!a) return
                if (a.dataset.a === 'x') closeCard(); else if (a.dataset.a === 'go') { W.point = true; closeCard() } else if (a.dataset.a === 't') testEv(w); else if (a.dataset.a === 'c') { closeCard(); E.chestOpen() } })
            const cv = w.querySelector('canvas'), c = cv.getContext('2d'); let raf = 0
            const draw = () => {
                if (!w.isConnected) return; raf = requestAnimationFrame(draw)
                const t = performance.now() / 1000, s2 = sched(), p = phase(); c.clearRect(0, 0, 300, 230)
                const g = c.createRadialGradient(150, 96, 10, 150, 96, 120); g.addColorStop(0, '#ffb09a'); g.addColorStop(0.45, '#c8202a'); g.addColorStop(0.62, '#5a0a10'); g.addColorStop(1, 'rgba(40,0,6,0)')
                c.fillStyle = g; c.beginPath(); c.arc(150, 96, 120, 0, TAU); c.fill()
                if (IM.sil) { const k = 0.42 + Math.sin(t * 0.9) * 0.012; c.drawImage(IM.sil, 150 - 256 * k + ART.sil[0] * k, 14 + Math.sin(t * 1.3) * 3 + ART.sil[1] * k * 0.2, IM.sil.width * k, IM.sil.height * k) }
                const cd = w.querySelector('.cd'), d = w.querySelector('.d'); if (!s2) return
                const tx = p === 'open' ? '裂隙已開啟' : p === 'shut' ? '討伐進行中' : fmtLeft(s2.t0 - now()); if (cd.textContent !== tx) cd.textContent = tx
                // 還沒開放：標明是預告與開放時間，也不給「前往裂隙」（創辦人 2026-12-26：會被誤會成已經開始）；開著卡片等到開放，按鈕才出現
                const pv = w.querySelector('.pv'), px = s2.t0 > now() ? `活動預告・尚未開始｜${hm(s2.t0)} 開放` : ''; if (pv.textContent !== px) pv.textContent = px
                w.querySelector('.go').classList.toggle('hidden', p !== 'open')
                const dx = p === 'open' ? '村莊廣場的地面裂開了。走進血月裂隙，和所有冒險者一起討伐血月古龍。' : p === 'shut' ? '這一場已經不能再加入了。' : '現在還不能進入。時間到了，血月裂隙才會在村莊廣場打開，所有冒險者一起討伐血月古龍。' + (I && I.can === false ? '（要先通關「哥布林之夜・普通」）' : '')
                if (d.textContent !== dx) d.textContent = dx
            }
            draw()
        }
        function closeCard() { const w = $('#wbCard'); if (w) w.remove(); W.cardOpen = false }
        function testEv(w) { const m = w.querySelector('.tm'); m.textContent = '排程中…'; E.rpc('wb_test', { p_in: 45, p_gather: 40 }).then((r) => { m.textContent = r && r.ok ? '已排程：45 秒後裂隙打開（伺服器服務要在執行中）。' : WHY[(r && r.reason) || 'net'] || '排程失敗'; poll(true) }, () => { m.textContent = WHY.net }) }
        // 系統預告（每則一次；用伺服器時間差在本機計算，不查伺服器——在副本裡也一樣）
        const MARKS = [[3600, '【預告】血月正在升起——裂隙尚未開啟，一小時後古龍才會降臨月蝕裂谷。'], [1800, '【預告】血月已過中天：裂隙尚未開啟，30 分鐘後才會在村莊廣場打開。'], [600, '【預告】天色轉紅：裂隙尚未開啟，10 分鐘後才會打開。'], [300, '【預告】大地在震動……5 分鐘後血月裂隙才會開啟，請準備回到村莊。'], [0, '血月裂隙已在村莊廣場開啟！走進裂隙，討伐血月古龍。']]
        function marks() {
            const s = sched(); if (!s || B) return
            if (isX()) { if (!XM.B) XM.marks(s); return }
            const t = now()
            for (const [sec, tx] of MARKS) {
                const at = s.t0 - sec * 1000, k = s.t0 + ':' + sec
                if (sec > s.pre || W.said[k] || t < at || t > at + 60000) continue
                W.said[k] = 1
                E.chatLine('sys', '', '🌑 ' + tx)
                { E.banner('🌑 ' + (sec === 0 ? '血月裂隙已開啟' : sec >= 60 ? `預告：血月降臨 ${sec / 60} 分鐘後開放` : '血月降臨')); E.tone(98, 1.2, 'sawtooth', 0.06, -30); E.tone(196, 0.9, 'sine', 0.05, -40, 0.15) }
            }
        }
        setInterval(() => { try { marks(); if (E.state === 'town') chip() } catch (e) { } }, 1000)
        function townTick(dt) {
            poll(false)
            const p = phase(), T = E.town.p
            const near = p === 'open' && Math.hypot(T.x - RIFT.x, (T.y - RIFT.y) * 1.4) < 78
            if (XM) XM.townTick(isX())
            if (near !== W.near) { W.near = near; E.show('#wbEnter', near && !W.joinBusy); soulBtn(near && !W.joinBusy); if (near) W.point = false }
            // 活動期間村莊換 BOSS 音樂（招魂師的介面開著時不搶）
            const want = bgmTown() ? 'boss' : 'menu'
            if (E.gstate === 'town' && E.bgmNow !== want && (E.bgmNow === 'menu' || E.bgmNow === 'boss')) E.playBgm(want, true)
        }
        function bgmTown() { const p = phase(); return p === 'pre' || p === 'open' || p === 'shut' }
        function town() { stop(); W.at = -1e9; chip(); E.show('#wbEnter', false); soulBtn(false); W.near = false }
        // 村莊的畫面：天色、血月、落燼、裂隙（世界座標，接在日夜之後畫）
        function townDraw(L, Tp, vw, vh, t) {
            if (isX()) return XM.townDraw(L, Tp, vw, vh, t)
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
            // 方向箭頭：點了「前往裂隙」之後指向廣場（不自動尋路）；裂隙開著才有
            if (W.point && p === 'open') { const T = E.town.p, dx = RIFT.x - T.x, dy = RIFT.y - T.y, d = Math.hypot(dx, dy); if (d > 150) { const a = Math.atan2(dy, dx), x = T.x + Math.cos(a) * 74, y = T.y - 20 + Math.sin(a) * 60; c.save(); c.translate(x, y); c.rotate(a); c.fillStyle = `rgba(255,90,70,${0.7 + 0.3 * Math.sin(t * 6)})`; c.beginPath(); c.moveTo(18, 0); c.lineTo(-8, -11); c.lineTo(-2, 0); c.lineTo(-8, 11); c.closePath(); c.fill(); c.restore() } }
            c.restore()
        }
        // 進場
        // 進場按鈕下面：這一場帶的魂魄（出征選的那一隻；進場時扣 1 張招魂幡，同一場活動只扣一次）。黑化聖誕老人也一樣（v1.25.7 起）
        function soulBtn(on) {
            const el = $('#wbSoul'); if (!el) return
            const sp = on && E.soulPick ? E.soulPick() : null
            if (!sp) { E.show('#wbSoul', false); return }
            el.textContent = W.noSoul ? `👻 不帶魂魄（點一下帶上 ${sp.name}）` : sp.sc > 0 ? `👻 ${sp.name} 入體・消耗招魂幡 1（點一下不帶）` : `👻 ${sp.name}・沒有招魂幡，不會入體`
            el.classList.toggle('no', !!W.noSoul || !(sp.sc > 0)); E.show('#wbSoul', true)
        }
        function enter() {
            if (isX()) return XM.enter()
            if (W.joinBusy || B || !acct()) return
            W.joinBusy = true; E.show('#wbEnter', false); soulBtn(false); E.banner('踏入血月裂隙…')
            const t0 = Date.now()
            const hg = E.heroG(E.sprOf(E.myCls(), E.mySkin()))
            Promise.all([E.wbJoin ? E.wbJoin(!!W.noSoul) : E.rpc('wb_join'), art(), E.loadSet(E.wbSet()), hg ? E.need([hg]) : true]).then(([r, ok, a1, a2]) => {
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
                mates: new Map(), names: new Map(), near: [], pil: [], bzo: [], obo: [], lodT: 0, ents: [], heart: null, mobs: [], mobT: 6, R: D.R,
                lvInit: false, tip: '', tipT: 0, hudT: 0,
                bx: D.boss[0], by: D.boss[1], bd: 0, ba: 0, baT: 0, bdur: 1, btx: D.boss[0], bty: D.boss[1], bz: 0, tr: null, orbs: [], obs: [], kb: null,
                pose: { z: 0, act: 'idle', f: 0, dir: 0, glow: 0, white: 0, alpha: 1 }, breath: null, mets: [], rings: [], dooms: [], dive: null, roar: null, judge: null, brkFx: [], dust: [],
                cin: null, ended: null, res: null, claimed: false, shown: false, zk: 1, lastT: 0, groundCv: null, heartSlot: -1, beams: null, flash: 0, clash: null, weakEnd: 0,
                vfx: [], gfx: [], wv: null, restEnd: 0, low: 0, ftA: 1 / 60, lowT: 0, stepT: 0, stepL: 0,
                er: 0, erSeen: new Set(), why: 0, imm: [0, 0, 0], immT: -9, revAt: -9, revInv: -9, rs: null, wkFx: -9, frostFx: -9, srvDead: 0, srvLive: 0 // v3：血月侵蝕層數、已經算過的招式、倒地原因、打在免疫處的累計、復活時間、月石共鳴
            }
            G.wbFrost = 1; G.wbEr = 0; G.healSum = 0; G.pot = null; if (E.potHud) E.potHud() // 藥水霜化：整場沒有藥水（古龍施法前藥水列先收起來；中途進場的人一進戰鬥就結冰）
            G.p.x = D.CAMP[0] + (hsh(B.me) - 0.5) * 420; G.p.y = D.CAMP[1] - 30 + hsh(B.me + 7) * 60; G.p.dir = 4
            ground0()
            const c = E.net(); if (c) c.sub('r/' + J.tout + '/#')
            E.show('#raidHud', true); E.show('#raidCards', false); E.show('#raidMenu', false); $('#raidTip').textContent = ''; $('#raidDn').textContent = ''; $('#raidTeam').innerHTML = ''; $('#raidCd').textContent = ''; $('#raidCd').className = ''
            E.setZK(ZF)
            if (J.tf && E.nfBegin) E.nfBegin(J.tf, B.t > 0) // 魂魄入體：伺服器已經登記並扣了招魂幡（戰鬥已經開始才進來的不演儀式）
            E.playBgm('wb'); E.banner('月蝕裂谷・營地')
            if (!J.tf && J.tfw && E.soulWhy) tip('魂魄沒有入體：' + E.soulWhy(J.tfw), 6)
            closeCard(); E.show('#wbChip', false)
        }
        function stop() {
            if (XM) XM.stop()
            if (B) { const c = E.net(); if (c) c.unsub('r/' + B.outT.slice(2, -2) + '/#') }
            if (B) { E.setZK(1); const G = E.G; if (G) G.camO = null }
            B = null; W.next = null
            if ($('#wbCamp')) E.show('#wbCamp', false)
            if ($('#wbClash')) $('#wbClash').className = 'hidden'
            const r = $('#wbRes'); if (r) r.remove()
            const rch = document.querySelector('#raidCards .rch'); if (rch && W.rch) rch.textContent = W.rch
            if ($('#raidHud') && !(E.G && E.G.raid && !E.G.wb)) { E.show('#raidHud', false) }
            if ($('#bossbar')) $('#bossbar').classList.add('hidden')
        }
        // 地面：月蝕裂谷的岩地（進場時畫一次到畫布，戰鬥中只貼圖）。v2：焦土、裂隙熔岩、碎石板、龍爪痕、崖壁的高低差與陰影
        const GW = 1100, GH = 820, GK = D.R / 470 // 畫布的半徑 470 對應戰場半徑
        function ground0() {
            const cv = document.createElement('canvas'); cv.width = GW; cv.height = GH; const c = cv.getContext('2d'), w = GW, h = GH
            c.fillStyle = '#0b0406'; c.fillRect(0, 0, w, h)
            c.save(); c.translate(w / 2, h / 2); c.scale(1, D.YS)
            // 崖壁（北側、高）：戰場外圍往上的岩壁，越往北越亮——戰場是陷下去的裂谷
            for (let i = 0; i < 7; i++) { const r = 470 + 14 * (7 - i); c.fillStyle = `rgb(${26 + i * 5},${10 + i * 2},${12 + i * 2})`; c.beginPath(); c.ellipse(0, -10 - i * 4, r, r, 0, 0, TAU); c.fill() }
            let g = c.createRadialGradient(0, -80, 40, 0, 0, 470); g.addColorStop(0, '#6e3c39'); g.addColorStop(0.55, '#5a2c2c'); g.addColorStop(0.9, '#44201f'); g.addColorStop(1, '#241012')
            c.fillStyle = g; c.beginPath(); c.arc(0, 0, 470, 0, TAU); c.fill(); c.save(); c.clip()
            // 碎石與色斑
            for (let i = 0; i < 900; i++) { const a = hsh(i) * TAU, r = Math.sqrt(hsh(i + 1)) * 465, s = 3 + hsh(i + 2) * 12; c.fillStyle = hsh(i + 4) < 0.5 ? 'rgba(0,0,0,0.16)' : 'rgba(130,70,64,0.08)'; c.fillRect(Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r), Math.ceil(s), Math.ceil(s * 0.7)) }
            // 古老的石板地（中央，被砸碎）
            for (let i = 0; i < 70; i++) { const a = hsh(i + 300) * TAU, r = Math.sqrt(hsh(i + 301)) * 300, x = Math.cos(a) * r, y = Math.sin(a) * r, s = 26 + hsh(i + 302) * 22; c.fillStyle = `rgba(${90 + hsh(i + 303) * 30 | 0},${60 + hsh(i + 304) * 14 | 0},${58},0.35)`; c.fillRect(x, y, s, s * 0.8); c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(x, y + s * 0.8 - 3, s, 3); c.fillStyle = 'rgba(255,200,180,0.06)'; c.fillRect(x, y, s, 2) }
            // 焦黑的燒痕
            for (let i = 0; i < 9; i++) { const a = hsh(i + 120) * TAU, r = 80 + hsh(i + 121) * 330, x = Math.cos(a) * r, y = Math.sin(a) * r, s = 40 + hsh(i + 122) * 60; const gg = c.createRadialGradient(x, y, 4, x, y, s); gg.addColorStop(0, 'rgba(8,2,2,0.55)'); gg.addColorStop(0.7, 'rgba(20,6,6,0.25)'); gg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = gg; c.beginPath(); c.arc(x, y, s, 0, TAU); c.fill() }
            // 細裂紋
            c.strokeStyle = 'rgba(8,0,2,0.55)'; c.lineWidth = 1.5
            for (let i = 0; i < 70; i++) { let a = hsh(i + 40) * TAU, r = 30 + hsh(i + 41) * 420, x = Math.cos(a) * r, y = Math.sin(a) * r; c.beginPath(); c.moveTo(x, y); for (let j = 0; j < 5; j++) { a += (hsh(i * 7 + j) - 0.5) * 1.6; x += Math.cos(a) * 14; y += Math.sin(a) * 14; c.lineTo(x, y) } c.stroke() }
            // 熔岩裂隙：從北側崖邊往南裂開，發著暗紅的光（外層光暈＋內層亮線）
            const lava = (seed, x0, y0, a0, n, wd) => { const pts = [[x0, y0]]; let a = a0, x = x0, y = y0; for (let j = 0; j < n; j++) { a += (hsh(seed * 13 + j) - 0.5) * 0.9; x += Math.cos(a) * 22; y += Math.sin(a) * 22; pts.push([x, y]) }
                for (const [lw, col] of [[wd * 5, 'rgba(255,60,20,0.10)'], [wd * 2.4, 'rgba(255,80,30,0.32)'], [wd, 'rgba(255,190,110,0.85)']]) { c.strokeStyle = col; c.lineWidth = lw; c.lineCap = 'round'; c.lineJoin = 'round'; c.beginPath(); pts.forEach((q, k) => k ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.stroke() } }
            for (let i = 0; i < 7; i++) lava(i + 1, -260 + i * 85 + (hsh(i + 60) - 0.5) * 40, -440, Math.PI / 2 + (hsh(i + 61) - 0.5) * 1.2, 6 + (hsh(i + 62) * 9 | 0), 2 + hsh(i + 63) * 2)
            for (let i = 0; i < 5; i++) { const a = hsh(i + 90) * TAU; lava(i + 20, Math.cos(a) * 440, Math.sin(a) * 440, a + Math.PI + (hsh(i + 91) - 0.5), 3 + (hsh(i + 92) * 4 | 0), 1.5) }
            // 巨大的龍爪痕（古龍來過的痕跡）
            c.strokeStyle = 'rgba(10,2,4,0.6)'; c.lineWidth = 9; c.lineCap = 'round'
            for (const [x, y, a] of [[-150, 120, 0.5], [210, -40, 2.2], [40, 300, -0.3]]) for (let k = -1; k <= 1; k++) { const px = -Math.sin(a) * k * 22, py = Math.cos(a) * k * 22; c.beginPath(); c.moveTo(x + px - Math.cos(a) * 60, y + py - Math.sin(a) * 60); c.quadraticCurveTo(x + px + 6, y + py + 6, x + px + Math.cos(a) * 60, y + py + Math.sin(a) * 60); c.stroke() }
            c.restore()
            // 戰場邊緣：崖壁的厚度（南側看得到岩壁的側面，北側是陰影）
            c.strokeStyle = 'rgba(0,0,0,0.6)'; c.lineWidth = 14; c.beginPath(); c.arc(0, 0, 462, 0, TAU); c.stroke()
            c.strokeStyle = 'rgba(255,150,110,0.28)'; c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 470, 0.15, Math.PI - 0.15); c.stroke()
            for (let i = 0; i < 60; i++) { const a = i / 60 * TAU + hsh(i + 700) * 0.05, r = 470 + hsh(i + 701) * 16; c.fillStyle = hsh(i + 702) < 0.5 ? '#2a1214' : '#3a1c1c'; c.beginPath(); c.arc(Math.cos(a) * r, Math.sin(a) * r, 8 + hsh(i + 703) * 14, 0, TAU); c.fill() }
            c.restore()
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
            B.S = S; B.lastS = performance.now(); B.st = S.st; if (S.lm > 0) B.limit = S.lm; if (S.wv) B.wv = S.wv
            if (Math.abs(S.t - B.t) > 1.2) B.t = S.t; else B.t += (S.t - B.t) * 0.2
            if (S.ro) for (const r of S.ro) B.names.set(r[0], { n: String(r[1] || '勇者').slice(0, 20), c: E.CLASSES[r[2]] ? r[2] : 'knight', sk: String(r[3] || '').split('#')[0] === 'royal' ? 'royal' : '', dy: Math.min(255, Math.max(0, String(r[3] || '').split('#')[1] | 0)), so: String(r[3] || '').split('#')[2] || '' }) // skin#配色代碼（角色染色，伺服器在 wb_join 帶出）
            const pl = S.pl, tnow = performance.now()
            for (let i = 0; i + 4 < pl.length; i += 5) {
                const s = pl[i], f = pl[i + 3]
                if (s === B.me) { B.meSrv = { dead: !!(f & 32), away: !!(f & 64) }; continue }
                let m = B.mates.get(s)
                if (!m) { m = { k: 7, s, x: pl[i + 1], y: pl[i + 2], tx: 0, ty: 0, dir: 4, moving: false, atk: false, down: false, hp: 100, at: hsh(s) * 3, dt: 0, d2: 0, lod: 2, nm: false, seen: 0, cast: 0 }; B.mates.set(s, m) }
                m.tx = pl[i + 1]; m.ty = pl[i + 2]; m.dir = f & 7; m.moving = !!(f & 8); m.atk = !!(f & 16); m.down = !!(f & 32); m.away = !!(f & 64); m.hp = pl[i + 4]; m.seen = tnow
            }
            if (S.b) { // 古龍：位置（平滑移動）、8 方向、動作。動作換了（或同一個動作重新開始）就從伺服器的進度接著播
                const b = S.b; B.btx = b[0]; B.bty = b[1]; B.bd = b[2] & 7
                if (b[3] !== B.ba || b[4] + 0.3 < B.baT - (B.baLag || 0)) { B.ba = b[3]; B.baT = b[4]; B.bdur = b[5] || 1 }
                else if (Math.abs(b[4] - B.baT) > 0.6) B.baT = b[4]
                B.baLag = 0
            }
            if (S.res && !B.res) { B.res = S.res }
            if (S.res && S.res.rw && !B.beams) { B.beams = S.res.beams || []; B.heartSlot = S.res.heart == null ? -1 : S.res.heart }
        }
        // 送出自己的狀態（每秒 6 次）：[序號, x, y, 方向, 旗標, 生命%, 對各部位的累計傷害, 眷屬累計擊殺, 施放代號, 這次載入的代號]
        function pubMe() {
            const c = E.net(); if (!c || !c.online) return
            const p = E.G.p, fl = (p.moving ? 1 : 0) | (p.atkT > 0 ? 2 : 0) | (p.dead ? 4 : 0) | (document.hidden ? 16 : 0)
            const json = JSON.stringify([Math.floor(now()), Math.round(p.x), Math.round(p.y), p.dir, fl, Math.round(clamp(p.hp / p.maxHp, 0, 1) * 100), B.dc.map(Math.round), B.kc, B.cast, B.ep, 0, B.clash ? [B.clash.id, B.clash.taps] : [0, 0], [B.er, p.dead ? B.why || 3 : 0, Math.round(E.G.healSum || 0), B.imm.map(Math.round)]]) // 藥水那一格固定送 0（藥水霜化：整場沒有藥水）；最後：[血月侵蝕層數, 倒地原因, 治療量, 打在免疫處的累計] // 最後一格：龍焰對抗 [第幾次, 這一次的累計點擊數]（有這一格＝這個頁面支援對抗）
            c.pub(B.inT, packIn(B.K, B.me, json)); B.cast = 0
        }

        // ── 古龍的實體：身體＋部位（讓技能有目標可打；畫面由 draw() 一次畫完）。v2：部位跟著古龍的位置與朝向移動
        //   部位在古龍自己的座標：[往前, 往左, 半徑]（地面距離）。0 身體 1 頭（角）2 左翼 3 右翼 4 心臟（2／3 以「朝下時畫面的左右」命名，和第一版相同）
        const PO = [[0, 0, 118], [150, 0, 78], [-175, 0, 92], [0, 0, 118], [25, 0, 62]] // v3：0 龍身 1 龍首 2 龍尾（3＝胸甲的位置，只給斷裂特效用）4 心臟
        function partAt(i) { const q = PO[i], ga = gAng(dirAng(B.bd)), c = Math.cos(ga), s = Math.sin(ga); return [BX + c * q[0] - s * q[1], BY + (s * q[0] + c * q[1]) * D.YS] }
        function spawnDragon() {
            const G = E.G
            for (let i = 0; i < 3; i++) { const at = partAt(i), e = E.spawnEnemy(i ? 'wbpart' : 'wbdrg', { at }); e.pi = i; e.r = PO[i][2]; e.hp = e.maxHp = 1e9; e.noTouch = true; e.tx = e.x; e.ty = e.y; e.name = D.PN[i]; e.tier = 2; e.scale = 1; B.ents[i] = e }
            const b = B.ents[0]; G.boss = b; $('#bossname').textContent = '血月古龍'; $('#bossbar').classList.remove('hidden')
        }
        function heartEnt(on) {
            const G = E.G
            if (on && !B.heart) { const e = E.spawnEnemy('wbpart', { at: partAt(4) }); e.pi = 4; e.r = PO[4][2]; e.hp = e.maxHp = 1e9; e.noTouch = true; e.tx = e.x; e.ty = e.y; e.name = '心臟'; B.heart = e }
            else if (!on && B.heart) { const i = G.enemies.indexOf(B.heart); if (i >= 0) G.enemies.splice(i, 1); B.heart = null }
        }
        function partsTick() { for (const e of B.ents.concat(B.heart ? [B.heart] : [])) { if (!e) continue; const at = partAt(e.pi); e.tx = at[0]; e.ty = at[1] } }
        function ent(e, dt) { if (e.tx !== undefined) { e.x = e.tx; e.y = e.ty; e.kx = e.ky = 0 } }
        // 走位：戰場邊界、古龍的身體（在地面時）、障礙物（都是圓：推出去，不會卡住）
        function push(p, x, y, r) { const dx = p.x - x, dy = (p.y - y) / D.YS, d = Math.hypot(dx, dy); if (d >= r) return; if (d < 0.01) { p.y = y + r * D.YS; return } p.x = x + dx / d * r; p.y = y + dy / d * r * D.YS }
        function move(p) {
            if (!B) return
            const R0 = B.R - 16, d = Math.hypot(p.x, p.y / D.YS); if (d > R0 && !(B.S && B.S.ph === 3 && B.R < D.R)) { p.x *= R0 / d; p.y *= R0 / d } else if (d > D.R - 16) { p.x *= (D.R - 16) / d; p.y *= (D.R - 16) / d }
            if (B.st === ST.FIGHT && B.pose.z < 60 && !B.ended) push(p, BX, BY, D.BR + 14)
            for (const o of D.OBS) push(p, o[0], o[1], o[2] + 14)
        }
        // 我打中東西：部位的傷害記進累計值（伺服器結算）；眷屬是本機的怪
        function hit(e, dmg, crit, col) {
            const S = B && B.S, G = E.G; if (!S) return
            if (e.wbm) {
                e.hp -= dmg; e.hurt = 0.14; E.addNum(e.x, e.y - 30, crit ? dmg + '!' : dmg, crit ? '#ffd04a' : '#fff', crit); E.sfx('hit', 0.3, 0.07)
                if (e.hp <= 0) { const i = G.enemies.indexOf(e); if (i >= 0) G.enemies.splice(i, 1); G.corpses.push({ k: 2, spr: e.d.spr, dir: e.dir, x: e.x, y: e.y, t: 0, scale: e.scale }); B.kc++; G.kills++ }
                return
            }
            if (S.st !== ST.FIGHT || S.hp <= 0 || S.m === 'w') return // 休息中（古龍在崖邊癒合）：伺服器不採計
            // v3 單一弱點：同一時間只有一處打得到（伺服器快照的 wk[0]；−1＝全身保護）。其他地方＝免疫：不計傷害（範圍技同時打到三處也只算弱點那一份）
            const i = e.pi | 0, w = S.wk ? S.wk[0] : i, at = partAt(i), vy = i === 1 ? 150 : i === 0 || i === 4 ? 120 : 170
            if (w !== i) {
                if (i <= 2) B.imm[i] += dmg
                if (B.t - B.immT >= 0.35) { B.immT = B.t; E.addNum(at[0] + (Math.random() - 0.5) * 40, at[1] - vy * 0.8 - B.pose.z, w < 0 ? '護鱗' : '免疫', '#8fd0ff') }
                return
            }
            let k = 1
            if (S.vu || i === 4) k *= 1.5
            B.dc[i] += dmg
            const shown = Math.max(1, Math.round(dmg * k)); G.dmgDealt += shown
            E.addNum(at[0] + (Math.random() - 0.5) * 50, at[1] - vy * (0.6 + Math.random() * 0.4) - B.pose.z, crit ? shown + '!' : shown, k > 1.4 ? '#ff8a5a' : crit ? '#ffd04a' : col || '#fff', crit || k > 1.4)
            E.sfx('hit', 0.3, 0.07)
        }
        const hold = () => !B || B.st !== ST.FIGHT || !!B.ended
        const waveLeft = () => (B.wv ? Math.min(B.wv[1] + B.wv[2], B.limit) - B.t : B.limit - B.t)
        const clock = () => (B ? (B.st === ST.FIGHT ? E.fmtTime(Math.max(0, B.S && B.S.m === 'w' ? B.restEnd - B.t : waveLeft())) : B.st < ST.FIGHT ? E.fmtTime(Math.max(0, -B.t)) : '') : '')

        // ── 戰力（v2，2026-12-20 創辦人：世界 BOSS 取消技能卡片選擇）：進場時出征配置裡的技能直接全部就緒——
        //   成長次數固定（和第一版整場拿到的張數相同），每次自動取最好的一張，不開選卡畫面；開戰後不再成長，戰鬥從頭到尾連貫。
        const GROW = 19
        const bestOf = (list) => { let b = 0, bv = -1; list.forEach((ch, i) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = i } }); return b }
        const bonusHp = () => { const p = E.G.p; p.maxHp += 3; p.hp = Math.min(p.maxHp, p.hp + 3) }
        function ready() {
            const G = E.G; if (B.lvInit) return; B.lvInit = true
            for (let i = 0; i < GROW && !G.sgMax; i++) { const list = E.rollChoices(); if (!list.length) { G.sgMax = 1; break } G.p.lvl++; if (E.cardApply(list[bestOf(list)])) bonusHp() }
            G.lvlQueue = 0; G.sgMax = 1; G.p.hp = 0; G.p.hp = G.p.maxHp /* 進場補滿：先歸零再設定，不算治療（多人戰鬥的治療量是原本的 40%） */
            tip('出征配置的技能已全部就緒——用你自己的實力討伐古龍', 4)
        }
        function autoAll() { if (B && !B.lvInit) ready() }
        function lvTick() { if (B.S && !B.lvInit) ready() }
        function key() { }

        // ── 事件
        const nameOf = (s) => (s === B.me ? '你' : (B.names.get(s) || {}).n || '勇者')
        function inShape(p, sh, x, y, Rr, o) {
            if (sh === 0) return ed(p.x, p.y, x, y) < Rr
            if (sh === 1) { const sx = p.x - x, sy = (p.y - y) / D.YS; let da = Math.atan2(sy, sx) - o.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(sx, sy) < Rr && Math.abs(da) < o.w }
            const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy), rx = p.x - x, ry = p.y - y, al = (rx * ux + ry * uy) / ul, pe = Math.abs(rx * uy - ry * ux) / ul
            return al > -10 && al < o.len && pe < o.w
        }
        // 獨立特效：fx.json { 名: [寬, 高, 幀數, 欄數, fps, 錨點x, 錨點y, 循環] }。f 是幀（循環的會繞回）；add＝疊加發光
        function fxd(c, k, f, x, y, sx, sy, rot, al, add) {
            const M = FXM && FXM[k], im = IM['fx_' + k]; if (!M || !im) return false
            const n = M[2], i = M[7] ? (((f | 0) % n) + n) % n : clamp(f | 0, 0, n - 1)
            c.save(); c.translate(x, y); if (rot) c.rotate(rot); c.scale(sx, sy == null ? sx : sy); if (al != null) c.globalAlpha = clamp(al, 0, 1); if (add) c.globalCompositeOperation = 'lighter'
            c.drawImage(im, (i % M[3]) * M[0], Math.floor(i / M[3]) * M[1], M[0], M[1], -M[5], -M[6], M[0], M[1]); c.restore(); return true
        }
        const fxLife = (k) => (FXM && FXM[k] ? FXM[k][2] / FXM[k][4] : 0.6)
        // 特效清單：B.vfx 畫在所有東西上面；B.gfx（gr）是地面殘留（焦痕、地火、裂痕），畫在人物底下。o：{ t 負數＝延後開始, life, f0 固定幀, sx, sy, rot, add, lt 光半徑 }
        function vfx(k, x, y, o) { if (!B) return; const gr = o && o.gr, a = gr ? B.gfx : B.vfx; if (a.length >= (gr ? 80 : 110)) a.shift(); a.push(Object.assign({ k, x, y, t: 0, sx: 1, rot: 0, life: fxLife(k) }, o)) }
        // 光：預先畫好一張暖色光暈，疊加貼上（不在每一幀建立漸層）
        let GLW = null
        function glow(c, x, y, r, a, col) {
            if (!GLW) { GLW = {}; for (const [k, rgb] of [['f', '255,140,60'], ['w', '255,236,200'], ['r', '255,40,30']]) { const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d'), gg = g.createRadialGradient(64, 64, 0, 64, 64, 64); gg.addColorStop(0, `rgba(${rgb},1)`); gg.addColorStop(0.35, `rgba(${rgb},0.45)`); gg.addColorStop(1, `rgba(${rgb},0)`); g.fillStyle = gg; g.fillRect(0, 0, 128, 128); GLW[k] = cv } }
            if (a <= 0.01) return; const o = c.globalCompositeOperation, ga = c.globalAlpha; c.globalCompositeOperation = 'lighter'; c.globalAlpha = clamp(a, 0, 1); c.drawImage(GLW[col || 'f'], x - r, y - r, r * 2, r * 2); c.globalAlpha = ga; c.globalCompositeOperation = o
        }
        function fxList(c, a) {
            for (const v of a) {
                if (v.t < 0) continue
                const M = FXM && FXM[v.k], fps = M ? M[4] : 12, f = v.f0 != null ? v.f0 : v.t * fps, al = (v.al == null ? 1 : v.al) * (v.f0 != null || (M && M[7]) ? clamp((v.life - v.t) / Math.min(1.2, v.life * 0.4), 0, 1) * clamp(v.t / 0.15, 0, 1) : 1)
                if (v.lt) glow(c, v.x, v.y - (v.ly || 0), v.lt * (0.85 + 0.15 * Math.sin(v.t * 13 + v.x)), al * (v.la || 0.5) * (v.f0 != null || (M && M[7]) ? 1 : clamp(1 - v.t / v.life, 0, 1)))
                fxd(c, v.k, f, v.x, v.y, v.sx, v.sy, v.rot, al, v.add)
            }
        }
        // 嘴的位置（世界座標）：目前畫的那一列（方向）的嘴，左邊三個方向是翻轉的；和古龍的高度、縮放一致
        function mouth() { const P = B.pose, rw = DROW[P.dir & 7], m = (DM && DM.mouth && DM.mouth[rw[0]]) || [0, -120], k = (1 - clamp(P.z / 2600, 0, 0.14)) * DS; return [BX + m[0] * k * (rw[1] ? -1 : 1), BY - P.z + m[1] * k] }
        const scrA = (g) => Math.atan2(Math.sin(g) * D.YS, Math.cos(g)) // 地面角度 → 畫面角度
        function later(sec, fn) { const my = B; E.G.pending.push({ t: Math.max(0.02, sec), fn: () => { if (B === my) fn() } }) }
        function teleDo(v) {
            const G = E.G, sh = v[3], x = v[4], y = v[5], Rr = v[6], dmg = v[8], o = v[9] || {}, left = v[1] + v[7] - B.t
            if (left < -0.4) return
            const life = Math.max(0.05, left), n = o.n
            const tc = o.le ? 3 : 0 // 即死招式：紫色預警
            if (sh === 2) { const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy); E.tgAdd(x, y, 60, life, tc, { k: 2, a: Math.atan2(uy, ux), w: o.w, len: o.len * ul }) }
            else E.tgAdd(x, y, Rr || 60, life, tc, sh === 1 ? { k: 1, a: o.a, w: o.w } : null)
            if (n === 'doom' && left > 0.6) { B.dooms.push({ x, y, R: Rr, at: B.t + life, t: 0, life: life + 0.6 }); if (B.t - (B.doomT || -9) > 1) { B.doomT = B.t; tip('血月墜殺！紫色的月影會直接讓人倒地——跑出去或翻滾', 2.6); E.tone(196, 0.5, 'sawtooth', 0.09, -120); E.tone(98, 0.8, 'sawtooth', 0.1, -30, 0.2) } }
            if (n === 'dive' && left > 0.8) tip('俯衝！紫色的路線會直接讓人倒地——離開路線或翻滾', 2.4)
            if (n === 'claw' || n === 'claw2') B.imp = { k: 'claw', at: B.t + life, w: life }
            else if (n === 'tail') B.imp = { k: 'tail', at: B.t + life, w: life }
            else if (n === 'pounce') B.imp = { k: 'pounce', at: B.t + life, w: life }
            else if (n === 'orb') B.orbs.push({ fx: o.fx, fy: o.fy, x, y, t: -0.1 * B.orbs.length, life: Math.max(0.3, life) })
            else if (n === 'wing') B.gust = { at: B.t + life, x, y, R: Rr }
            else if (n === 'met') { B.mets.push({ x, y, t: 0, life }); vfx('meteor', x, y, { t: -(life - 8 / 18), sx: 1.7, lt: 120, la: 0.5, ly: 60 }); later(Math.max(0, life - 0.75), () => E.sfx('wb-meteor', 0.55, 0.12)) }
            else if (n === 'dive') B.dive = { x, y, a: o.a, len: o.len, at: v[1] + v[7], t0: v[1] }
            later(life, () => {
                const p = G.p
                if (n === 'met') { vfx('scorch', x, y, { gr: 1, life: 6, sx: 2, al: 0.9 }); vfx('gfire', x, y + 4, { gr: 1, life: 2.2, sx: 1.3, lt: 110, la: 0.45, ly: 30 }); vfx('dust', x, y - 10, { sx: 1.4, al: 0.8 }); E.sfx('wb-boom', 0.35, 0.08); G.shake = Math.max(G.shake, 4) }
                else if (n === 'claw' || n === 'claw2') { const ga = o.a, cx = x + Math.cos(ga) * Rr * 0.55, cy = y + Math.sin(ga) * Rr * 0.55 * D.YS, sa = scrA(ga); B.dust.push({ x: cx, y: cy, t: 0, k: 'claw', a: ga }); vfx('claw', cx, cy - 30, { sx: 2.6, rot: sa - Math.PI / 4, lt: 150, la: 0.35 }); vfx('dust', cx, cy, { gr: 1, sx: 2 }); E.sfx('wb-claw', 0.9, 0.08); E.sfx('heavy-slash', 0.5, 0.1); G.shake = Math.max(G.shake, 10) }
                else if (n === 'tail') { B.dust.push({ x, y, t: 0, k: 'tail', a: o.a, R: Rr }); for (let i = -1; i <= 1; i++) { const ga = o.a + i * 0.55, sa = scrA(ga); vfx('tail', x + Math.cos(ga) * Rr * 0.55, y + Math.sin(ga) * Rr * 0.55 * D.YS - 30, { t: -0.06 * (i + 1), sx: 2.7, rot: sa }) } vfx('dust', x + Math.cos(o.a) * Rr * 0.6, y + Math.sin(o.a) * Rr * 0.6 * D.YS, { gr: 1, sx: 2.4 }); E.sfx('wb-wing', 0.6, 0.08); E.sfx('heavy-slash', 0.8, 0.1); G.shake = Math.max(G.shake, 12) }
                else if (n === 'pounce') { const k = Rr / 100; B.rings.push({ x, y, ri: 0, ro: Rr * 1.6, t: 0, cin: 1 }); vfx('slam', x, y, { sx: Math.min(2.4, k * 1.05), add: 1, al: 0.9, lt: Rr * 1.3, la: 0.5 }); vfx('slam', x, y, { gr: 1, f0: 9, life: 5, sx: k * 0.95, al: 0.85 }); for (let i = 0; i < 5; i++) vfx('dust', x + (hsh(i + x) - 0.5) * Rr * 1.6, y + (hsh(i + 3 + y) - 0.5) * Rr * 0.9, { t: -i * 0.05, sx: 1.8 + hsh(i) }); E.sfx('wb-slam', 1, 0); E.sfx('monster-landing', 0.6, 0); G.shake = Math.max(G.shake, 20) }
                else if (n === 'orb') { vfx('boom', x, y - 26, { sx: 1.7, lt: 170, la: 0.6 }); vfx('scorch', x, y, { gr: 1, life: 5, sx: 2.2 }); vfx('gfire', x, y + 4, { gr: 1, life: 2.4, sx: 1.2, lt: 100, la: 0.4, ly: 30 }); B.rings.push({ x, y, ri: 0, ro: Rr, t: 0, cin: 1 }); E.sfx('wb-boom', 0.7, 0.06); G.shake = Math.max(G.shake, 6) }
                else if (n === 'wing') { B.rings.push({ x, y, ri: 0, ro: Rr * 1.15, t: 0, cin: 1 }); for (let i = 0; i < 10; i++) { const a = i / 10 * TAU; vfx('dust', x + Math.cos(a) * Rr * 0.8, y + Math.sin(a) * Rr * 0.8 * D.YS, { t: -0.02 * i, sx: 1.9 }) } E.sfx('wb-wing', 1, 0); G.shake = Math.max(G.shake, 10) }
                else if (n === 'dive') { vfx('boom', x, y - 30, { sx: 2.2, lt: 220, la: 0.6 }); vfx('slam', x, y, { gr: 1, f0: 9, life: 5, sx: 1.8 }); E.sfx('wb-slam', 1, 0.1); G.shake = Math.max(G.shake, 16) }
                else if (n === 'doom') { vfx('boom', x, y - 40, { sx: 2.4, lt: 260, la: 0.7 }); vfx('slam', x, y, { gr: 1, f0: 9, life: 5, sx: Rr / 95 }); vfx('scorch', x, y, { gr: 1, life: 7, sx: 2.6 }); B.rings.push({ x, y, ri: 0, ro: Rr * 1.3, t: 0, cin: 1 }); E.sfx('wb-boom', 1, 0.05); E.sfx('wb-slam', 0.8, 0.05); G.shake = Math.max(G.shake, 18) }
                if (p.dead || B.ended) return
                if (inShape(p, sh, x, y, Rr, o)) { struck(dmg, 'slam', o.er, o.le ? (n === 'doom' ? '血月墜殺' : '俯衝') : 0, v[0]); if (o.kb && !p.dead) { const dx = p.x - x, dy = (p.y - y) / D.YS, d = Math.hypot(dx, dy) || 1; B.kb = { vx: dx / d * o.kb * 4, vy: dy / d * o.kb * 4 * D.YS, t: 0.25 } } } // 振翅：被吹開
            })
        }
        // ── v3：被招式打中。le＝即死招式（只有翻滾的無敵與剛復活的保護躲得掉）；er＝這一招帶血月侵蝕（同一招只加一層：用事件編號去重）
        function struck(dmg, kind, er, le, id, hard) {
            const p = E.G.p; if (p.dead || B.ended) return false
            if (le) { if (p.dashT > 0 || B.t < B.revInv) { E.addNum(p.x, p.y - 74, '閃過！', '#9fe6ff', true); return false } B.why = 2; E.wbKill(le); return true }
            const h0 = p.hp; E.wbHurt(dmg, kind, hard)
            if (p.dead) { if (!B.why) B.why = 3; return true }
            if (!(p.hp < h0)) return false // 翻滾、護盾、格擋擋下來了：不算中
            if (er) erAdd(id)
            return true
        }
        function erAdd(id) {
            const G = E.G, p = G.p; if (p.dead || B.ended || B.t < B.revInv) return
            if (id != null) { if (B.erSeen.has(id)) return; B.erSeen.add(id) }
            B.er = Math.min(D.ER, B.er + 1); G.wbEr = B.er; B.erFx = B.t
            const hot = B.er >= D.ER - 1
            E.addNum(p.x, p.y - 88, '血月侵蝕 ' + B.er + ' / ' + D.ER, hot ? '#ff3a2a' : '#ff8a70', true); E.tone(110, 0.3, 'sawtooth', 0.09, -40); if (hot) { E.tone(880, 0.12, 'square', 0.06); E.tone(880, 0.12, 'square', 0.06, 0, 0.18); G.shake = Math.max(G.shake, 8) }
            if (B.er === D.ER - 1) tip('血月侵蝕 ' + B.er + ' 層——再被打中一次就會倒地！破解合作機制可以消掉一層', 4)
            if (B.er >= D.ER) { B.why = 1; E.wbKill('血月侵蝕・侵蝕殆盡') }
        }
        function erCut(txt) { const G = E.G, p = G.p; if (!(B.er > 0) || p.dead) return; B.er--; G.wbEr = B.er; E.addNum(p.x, p.y - 88, (txt || '淨化') + '・血月侵蝕 −1', '#9fe6ff', true); E.tone(784, 0.15, 'triangle', 0.07); E.tone(1047, 0.2, 'triangle', 0.06, 0, 0.1) }
        // 藥水霜化術（開場演出裡施放；中途進場、重新整理頁面的人一進戰鬥就套用——不經過演出）
        function frost(show) {
            const G = E.G, p = G.p; if (G.wbFrost === 2) return
            if (E.potFrost) E.potFrost(); else G.wbFrost = 2
            if (!show) { tip('❄ 藥水霜化：這一場討伐無法使用回復藥水（不會消耗）', 5); return }
            B.frostFx = B.t; G.shake = Math.max(G.shake, 26); B.flash = 1
            E.sfx('xb-freeze', 1, 0); E.sfx('wb-roar', 0.7, 0.3); E.tone(2093, 0.12, 'triangle', 0.07); E.tone(1568, 0.16, 'triangle', 0.07, 0, 0.08); E.tone(2637, 0.3, 'triangle', 0.06, -900, 0.16); E.tone(60, 1.1, 'sawtooth', 0.14, -14)
            later(0.5, () => { E.addNum(p.x, p.y - 84, '藥水結冰了！', '#9fe6ff', true); E.banner('❄ 藥水霜化！') })
        }
        function applyEv(v) {
            const G = E.G, p = G.p, k = v[2], age = B.t - v[1]
            if (k === 'tg') teleDo(v)
            else if (k === 'intro') { if (!B.cin) B.cin = { dur: v[3] } }
            else if (k === 'ph') {
                const ph = v[3]; if (age > 3 || ph > 1) return // 第二、三階段的名號在轉階段演出裡（'tr'）
                E.banner(['', '第一階段・降臨', '第二階段・升空', '第三階段・狂月'][ph] || ''); G.shake = Math.max(G.shake, ph > 1 ? 16 : 8); B.flash = Math.max(B.flash, ph > 1 ? 0.6 : 0.3)
                E.tone(70, 1.4, 'sawtooth', 0.13, -28); E.sfx('wb-roar', 0.9, 0.5); E.sfx('monster-landing', 1, 0)

            }
            else if (k === 'br') { // 血焰吐息：[x, y, R, a0, a1, 預警秒, 掃射秒, 傷害, 間隔, 半寬, 旋轉]（地面角度；旋轉＝原地轉一整圈）
                const t0 = v[1] + v[8]; if (B.t > t0 + v[9] + 0.5) return
                const w = v[12] || 0.3, spin = !!v[13]
                B.breath = { x: v[3], y: v[4], R: v[5], a0: v[6], a1: v[7], t0, dur: v[9], dmg: v[10], tick: v[11], next: 0, warn: v[8], w, spin, snd: 0, resT: 0, id: v[0], er: v[14] }
                E.tgAdd(v[3], v[4], v[5], Math.max(0.1, t0 - B.t), 0, { k: 1, a: v[6], w }); E.tone(60, v[8], 'sawtooth', 0.06, 60)
                tip(spin ? (v[8] < 1.2 ? '逆轉！火焰反方向再掃一圈' : '旋轉噴火！看箭頭的方向：跑出範圍、跟在火焰後面，或翻滾穿過去') : '血焰吐息！順著掃射的方向跑，或翻滾穿過去', 2.4); if (spin && v[8] < 1.2) { E.tone(660, 0.12, 'square', 0.07); E.tone(440, 0.2, 'square', 0.07, 0, 0.12) }
            }
            else if (k === 'ring') { // 震地：[x, y, 內徑, 寬, 幾秒後, 傷害]
                const left = v[1] + v[7] - B.t; if (left < -0.3) return
                const x = v[3], y = v[4], ri = v[5], ro = v[5] + v[6], dmg = v[8]
                E.tgAdd(x, y, ro, Math.max(0.05, left), 0, { k: 5, ri })
                later(left, () => { B.rings.push({ x, y, ri, ro, t: 0 }); vfx('slam', x, y, { gr: 1, f0: 9, life: 3.5, sx: Math.min(2.6, ri / 90 + 0.6), al: 0.7 }); for (let i = 0; i < 8; i++) { const a = i / 8 * TAU + 0.3, r = lerp(ri, ro, 0.4 + 0.4 * hsh(i + x)); vfx('dust', x + Math.cos(a) * r, y + Math.sin(a) * r * D.YS, { t: -0.03 * i, sx: 1.8 }) } E.sfx('wb-slam', 0.9, 0.1); G.shake = Math.max(G.shake, 13); if (p.dead || B.ended) return; const d = ed(p.x, p.y, x, y); if (d > ri && d < ro) struck(dmg, 'slam', v[9], 0, 'q' + v[1]) })
            }
            else if (k === 'roar') { // 月蝕咆哮：[預警秒, 傷害, 次數]——全場的衝擊波，抓準時機翻滾可以躲開
                const left = v[1] + v[3] - B.t; if (left < -0.3) return
                B.roar = { at: v[1] + v[3], n: v[5], gap: 0.9, x: BX, y: BY }; E.sfx('wb-roar', 1, 0.5)
                tip('月蝕咆哮！衝擊波碰到你的瞬間翻滾', 2.4)
                for (let i = 0; i < v[5]; i++) later(left + i * 0.9, () => { G.shake = Math.max(G.shake, 13); B.flash = Math.max(B.flash, 0.35); E.tone(55, 0.5, 'sawtooth', 0.16, -20); if (!p.dead && !B.ended) E.wbHurt(v[4], 'env') })
            }
            else if (k === 'tr') { // 轉階段：[階段, 飛回崖邊的秒數, 演出總秒數]——鏡頭拉到崖邊，古龍降落、咆哮，階段名號
                if (age > v[5]) return
                B.tr = { ph: v[3], at: v[1], fly: v[4], dur: v[5], land: false, title: false }; G.p.god = Math.max(G.p.god || 0, Math.max(0.5, v[5] - age))
                B.breath = null; B.imp = null; G.telegraphs.length = 0
                E.tone(220, 1.2, 'sawtooth', 0.07, 300); tip('', 0.1)
            }
            else if (k === 'fly') { if (age > 4) return; tip(`古龍升空・血月護鱗全開（打不到）！到鎮龍弩的圈裡${v[4] > 1 ? '（每座 ' + v[4] + ' 人）' : ''}撐滿 6 秒，把牠拉下來`, 6); E.tone(220, 1.2, 'sawtooth', 0.07, 300) }
            else if (k === 'bzf') { if (age > 2) return; E.tone(660, 0.2, 'triangle', 0.08); E.tone(990, 0.35, 'triangle', 0.07, 0, 0.1); if (B.S && (B.S.bk || 4) > 1) tip('鎮龍弩充滿一座！20 秒內充滿其他幾座', 2.5) }
            else if (k === 'bzx') { if (age > 2) return; tip('鎖鏈鬆脫了——四座鎮龍弩重新充能', 3) }
            else if (k === 'crash') { if (age > 3) return; B.dive = null; tip('', 0.1); E.banner('古龍墜地！護鱗碎裂・集中攻擊龍首'); B.weakEnd = B.t + (v[3] || 12) - age; erCut('墜地'); G.shake = Math.max(G.shake, 22); B.flash = Math.max(B.flash, 0.7); E.sfx('wb-slam', 1, 0); E.sfx('monster-landing', 1, 0); vfx('slam', BX, BY, { sx: 2.4, add: 1, al: 0.85, lt: 420, la: 0.5 }); vfx('slam', BX, BY, { gr: 1, f0: 9, life: 6, sx: 3 }); E.tone(50, 0.9, 'sawtooth', 0.18, -10); for (let i = 0; i < 5; i++) B.dust.push({ x: BX + (hsh(i) - 0.5) * 520, y: BY + 30 + hsh(i + 3) * 60, t: -i * 0.06, k: 'claw' }) }
            else if (k === 'judge') { // 血月審判：[預警秒, 傷害]——只有月石柱的影子裡安全
                const left = v[1] + v[3] - B.t; if (left < -0.3) return
                B.judge = { at: v[1] + v[3], warn: v[3] }; tip('血月審判！只有月石柱前的藍圈裡安全', 4)
                for (const q of D.PIL) E.tgAdd(q[0], q[1] + 50, D.PILR, Math.max(0.1, left), 1)
                later(left, () => { G.shake = Math.max(G.shake, 20); B.flash = 1; E.tone(40, 1.2, 'sawtooth', 0.2, -10); if (p.dead || B.ended) return; if (!D.PIL.some((q) => ed(p.x, p.y, q[0], q[1] + 50) < D.PILR)) struck(v[4], 'env', v[5], 0, v[0]) })
            }
            else if (k === 'shrink') { if (B.R !== v[3]) { const sh = v[3] < B.R; B.R = v[3]; if (age < 3 && sh) { E.banner('戰場邊緣崩落！'); G.shake = Math.max(G.shake, 14) } } }
            else if (k === 'wv') { // 這一次討伐時間到：古龍退回崖邊、吸收血月之力癒合（生命與部位全部恢復），休息後下一次討伐
                B.restEnd = v[1] + v[4]; if (age > v[4]) return
                B.breath = null; B.imp = null; B.mets.length = 0; B.judge = null; B.roar = null; B.dive = null; B.gust = null; G.telegraphs.length = 0
                E.banner('古龍退回崖邊——血月之力正在治癒牠的傷口'); tip(`第 ${v[3]} 次討伐即將開始：古龍的生命與部位會全部恢復。重整隊伍，倒地的人會站起來`, 6)
                G.shake = Math.max(G.shake, 10); B.flash = Math.max(B.flash, 0.4); E.sfx('wb-roar', 0.8, 0); E.tone(110, 1.4, 'sine', 0.1, -40)
            }
            else if (k === 'wvs') { if (age > 4) return; E.banner(`第 ${v[3]} 次討伐・開始`); tip('新加入的勇者也一起！一次討伐 15 分鐘，時間內打倒古龍', 4); G.shake = Math.max(G.shake, 16); B.flash = Math.max(B.flash, 0.5); E.sfx('wb-roar', 1, 0); vfx('slam', BX, BY, { sx: 2.2, add: 1, al: 0.8, lt: 400, la: 0.4 }) }
            else if (k === 'wwarn') { if (age > 3) return; tip('再 60 秒，古龍就會退回崖邊癒合——全力輸出！', 4); E.tone(330, 0.3, 'square', 0.06); E.tone(330, 0.3, 'square', 0.06, 0, 0.4) }
            else if (k === 'heart') { if (age < v[3]) { tip('', 0.1); E.banner('血月之心顯露！集中攻擊胸口'); B.flash = Math.max(B.flash, 0.5) } }
            else if (k === 'vu') { if (age < 2 && !(B.S && B.S.m === 'a')) tip(v[3] === 1 ? '龍首低垂——攻擊頭部！傷害 ×1.5' : '古龍虛弱中！傷害 ×1.5', 2.6) }
            else if (k === 'brk') { if (age > 4) return; const i = v[3], at = partAt(i); E.banner(['', '龍角斷裂！', '龍尾斷裂！', '胸甲碎裂！'][i] + '全員多一個部位寶箱'); G.shake = Math.max(G.shake, 18); B.flash = Math.max(B.flash, 0.55); B.brkFx.push({ i, t: 0, x: at[0], y: at[1] - B.pose.z - (i === 1 ? 160 : 200) }); vfx('boom', at[0], at[1] - B.pose.z - (i === 1 ? 160 : 200), { sx: 2, lt: 200, la: 0.6 }); B.pose.white = 1; E.sfx('wb-boom', 1, 0); E.sfx('monster-landing', 1, 0); E.tone(880, 0.5, 'square', 0.06, -600) }
            else if (k === 'dn') { if (age < 2 && v[3] !== B.me) { const m = B.mates.get(v[3]); if (m && m.d2 < 500 * 500) E.addNum(m.x, m.y - 70, '倒地！', '#ff9a7a', true) } }
            else if (k === 'rev') {
                // v3：[位置, 原因（−3 倒地 30 秒自動復活／−2 討伐之間全員站起來）, x, y, 復活時的生命比例, 保護秒數]——復活只由伺服器決定
                if (v[3] === B.me) {
                    if (age > 8) return
                    const inv = +v[8] || 3
                    p.dead = 0; p.hp = Math.max(1, Math.round(p.maxHp * (v[4] === -2 ? 1 : +v[7] || 0.5))); p.god = Math.max(p.god || 0, inv); B.revInv = B.t + inv; B.revAt = B.t
                    p.x = v[5]; p.y = v[6]; move(p); B.er = 0; G.wbEr = 0; B.why = 0; B.srvDead = 0
                    E.addNum(p.x, p.y - 70, v[4] === -2 ? '血月退潮——你站了起來' : '復活！', '#8fe08a', true); E.tone(660, 0.2, 'sine', 0.08, 300); E.playBgm('wb')
                    if (v[4] !== -2) tip('復活了（生命一半、短暫保護）。藥水霜化還在——小心走位', 3.5)
                }
            }
            else if (k === 'wk') { if (age < 2) { B.wkFx = B.t; E.tone(1175, 0.08, 'triangle', 0.05); E.tone(1568, 0.12, 'triangle', 0.045, 0, 0.07) } } // 弱點轉移：[新的位置, 幾秒後打得到]
            else if (k === 'gate') { if (age < 3) tip(['', '血月護鱗擋下了傷害——先完成一次月石共鳴，才打得進下一個階段', '血月護鱗擋下了傷害——先用鎮龍弩把古龍拉下來一次', '血月護鱗擋下了傷害——先贏一次龍焰對抗'][v[3]] || '', 4) }
            else if (k === 'rs') { // 月石共鳴：[編號, 限時, 每根幾人, 哪幾根柱子, 要站幾秒, 圈的半徑]
                const left = v[4] - age; if (left < 0.3) return
                B.rs = { id: v[3], t1: v[1] + v[4], need: v[5], idx: v[6], sec: v[7], R: v[8] || 115 }
                for (const i of v[6]) E.tgAdd(D.PIL[i][0], D.PIL[i][1] + D.RSY, B.rs.R, left, 2)
                E.banner('月石共鳴！'); tip('', 0.1); { const n5 = v[5], s4 = Math.round(v[4]); later(2.2, () => tip(`古龍全身被護鱗保護——站進亮起的月石柱圈裡${n5 > 1 ? '（每根 ' + n5 + ' 人）' : ''}，${s4} 秒內全部充滿才能擊碎`, 5)) }
                E.tone(392, 0.5, 'triangle', 0.08); E.tone(587, 0.7, 'triangle', 0.07, 0, 0.25); G.shake = Math.max(G.shake, 8)
            }
            else if (k === 'rsf') { if (age < 2) { E.tone(660, 0.2, 'triangle', 0.08); E.tone(990, 0.35, 'triangle', 0.07, 0, 0.1) } }
            else if (k === 'rsr') { // [編號, 成功, 虛弱秒｜失敗的傷害％]
                B.rs = null; if (age > 5) return
                if (v[4]) { B.weakEnd = B.t + v[5] - age; E.banner('護鱗碎裂！集中攻擊龍首'); tip('', 0.1); G.shake = Math.max(G.shake, 22); B.flash = Math.max(B.flash, 0.8); B.pose.white = 1; E.sfx('wb-boom', 1, 0); E.tone(523, 0.4, 'triangle', 0.09); E.tone(784, 0.5, 'triangle', 0.09, 0, 0.1); E.tone(1047, 0.8, 'triangle', 0.09, 0, 0.2); vfx('boom', BX, BY - 120, { sx: 3, lt: 420, la: 0.7 }); B.rings.push({ x: BX, y: BY, ri: 0, ro: 900, t: 0, cin: 1 }); erCut('共鳴') }
                else { E.banner('共鳴失敗・血月衝擊'); tip('', 0.1); later(2.2, () => tip('護鱗還在。下一次月石共鳴很快就來，這次一起站滿', 4)); G.shake = Math.max(G.shake, 20); B.flash = 1; E.sfx('wb-boom', 1, 0); E.tone(40, 1.2, 'sawtooth', 0.2, -10); later(0.25, () => { if (struck(v[5], 'dot', 0, 0, null, true)) erAdd('r' + v[3]) }) }
            }
            else if (k === 'wipe') { if (age < 5) { E.banner('全員倒地——這一次討伐失敗'); G.shake = Math.max(G.shake, 18); E.tone(65, 1.6, 'sawtooth', 0.16, -20) } }
            else if (k === 'fx') { const m = B.mates.get(v[3]); if (m && age < 1.5) m.cast = 1.2 }
            else if (k === 'cl') { if (age > v[4] + v[5] + 1 || (B.clash && B.clash.id >= v[3])) return; clashOpen(v[3], v[4] - age, v[5], v[6], v[7]) } // 滅世龍焰：[編號, 蓄力秒, 對抗秒, 門檻, 人數]
            else if (k === 'clr') { if (age > 6) return; clashRes(v, age) }
            else if (k === 'end') { if (!B.ended) endGo(v[3], v[4]) }
        }


        // ── 第三階段「滅世龍焰」（龍焰對抗，2026-12-24）：古龍蓄力後向全場噴出龍焰，所有站著的人連點畫面（電腦連按空白鍵或滑鼠）累積抵抗。
        //   進度、門檻、每個人被採計的次數都由伺服器決定（每個人每秒採計的次數有上限，所以點得比上限快沒有用，手機和電腦一樣）；這裡只送「這一次對抗的累計點擊數」（接在平常的狀態封包後面，不多送封包）。
        //   B.clash：{ id, t0 對抗開始的時刻, ch 蓄力秒, dur, need, n, taps 我點了幾下, mine 被採計幾下, prog, k 畫面上的進度, on 已經開始, res 結果 }
        const CLF0 = 0.14, TOUCH = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches), CLKEY = { Space: 1, KeyJ: 1, KeyK: 1, KeyF: 1 }
        const clEl = (q) => { const el = $('#wbClash'); return q ? el.querySelector(q) : el }
        const clSet = (q, tx) => { const el = clEl(q); if (el.textContent !== tx) el.textContent = tx }
        function clashOpen(id, charge, dur, need, n) {
            B.clash = { id, t0: B.t + Math.max(0, charge), ch: Math.max(0.1, charge), dur, need: Math.max(1, need), n, taps: 0, mine: 0, prog: 0, k: 0, f: 0.5, on: false, res: null, pulse: 0, sndT: 0, cnt: new Map() }
            clEl().className = ''
            if (charge > 0.5) { E.sfx('wb-roar', 1, 0); E.tone(55, charge, 'sawtooth', 0.09, 140); E.tone(110, charge, 'sine', 0.06, 330, 0.1); }
            tip('', 0.1) // 對抗的說明都在對抗面板上：這段時間不顯示其他提示（同一個位置）
        }
        function clashClose() { if (B) B.clash = null; const el = clEl(); if (el) el.className = 'hidden' }
        const rooted = () => !!(B && B.clash && B.clash.on && !B.clash.res)
        function clashTap() {
            const L = B && B.clash; if (!L || !L.on || L.res || E.G.p.dead || E.state !== 'play') return
            L.taps++; L.pulse = 1
            E.tone(380 + 520 * L.k, 0.045, 'square', 0.03)
            const b = clEl('.tap'); if (b.animate) b.animate([{ transform: 'scale(1.16)' }, { transform: 'scale(1)' }], 110)
        }
        function tapKey(e) { const L = B && B.clash; if (!L || !L.on || L.res || !CLKEY[e.code]) return false; if (!e.repeat) clashTap(); return true }
        function clashTick(dt) {
            const G = E.G, p = G.p, S = B.S
            if (B.ended || B.st !== ST.FIGHT) { if (B.clash) clashClose(); return }
            if (S && S.cl && (!B.clash || B.clash.id < S.cl[0])) clashOpen(S.cl[0], S.cl[1] ? 0 : S.cl[2], S.cl[1] ? Math.max(1, S.cl[2]) : 8, S.cl[4], S.cl[5]) // 事件沒收到（剛進場、剛重新連線）：照快照接上
            const L = B.clash; if (!L) return
            if (B.tipT > 0) { B.tipT = 0; $('#raidTip').textContent = '' }
            if (S && S.cl && S.cl[0] === L.id && !L.res) {
                L.prog = S.cl[3]; L.need = Math.max(1, S.cl[4]); L.n = S.cl[5]; L.seen = B.t
                if (S.cp && S.q !== L.q) { L.q = S.q; for (let i = 0; i + 1 < S.cp.length; i += 2) { const s = S.cp[i], v = S.cp[i + 1]; if (s === B.me) L.mine = v; else if (v > (L.cnt.get(s) || 0)) { const m = B.mates.get(s); if (m) m.clp = 1 } L.cnt.set(s, v) } }
            }
            L.k += ((L.res ? (L.res.ok ? 1 : L.k) : clamp(L.prog / L.need, 0, 1)) - L.k) * Math.min(1, dt * 9)
            if (L.pulse > 0) L.pulse = Math.max(0, L.pulse - dt * 6)
            for (const m of B.near) if (m.clp > 0) m.clp = Math.max(0, m.clp - dt * 5)
            if (!L.res && !L.on && B.t >= L.t0) { L.on = true; G.shake = Math.max(G.shake, 22); B.flash = Math.max(B.flash, 0.8); E.sfx('wb-boom', 0.8, 0); E.tone(40, 1, 'sawtooth', 0.18, -6) }
            if (!L.res && !L.on) G.shake = Math.max(G.shake, 2 + 5 * clamp(1 - (L.t0 - B.t) / L.ch, 0, 1))
            if (L.on && !L.res) {
                if (!p.dead) p.god = Math.max(p.god || 0, 0.4) // 對抗中只有龍焰：其他傷害都不算（結果出來才結算）
                G.shake = Math.max(G.shake, 3 + 3 * (1 - L.k))
                L.sndT -= dt; if (L.sndT <= 0) { L.sndT = 2.3; E.sfx('wb-breath', 0.85, 0) }
                if (B.t > L.t0 + L.dur + 3 && B.t - (L.seen || 0) > 2) return clashClose() // 結果沒收到：收掉介面（伺服器的結果以快照為準）
            }
            if (L.res && B.t > L.res.at + (L.res.ok ? 3.4 : 3)) return clashClose()
            // 介面
            const el = clEl(), act = L.on && !L.res, left = act ? Math.max(0, L.t0 + L.dur - B.t) : Math.max(0, L.t0 - B.t)
            const cls = (act && !p.dead ? 'on' : '') + (L.res ? (L.res.ok ? ' ok' : ' bad') : ''); if (el.className.replace(' dng', '') !== cls) el.className = cls
            // 拉鋸能量條：蓄力時古龍把交界從中間壓向我方（一開始就是快輸的樣子），大家連點把交界推回去，推到底＝抵抗達標（勝負仍然是伺服器的進度／門檻）
            const tf = L.res ? (L.res.ok ? 1 : 0) : act ? lerp(CLF0, 1, clamp(L.prog / L.need, 0, 1)) : lerp(0.5, CLF0, smooth(1 - left / L.ch))
            L.f += (tf - L.f) * Math.min(1, dt * (L.res ? 5 : 9))
            const fd = clamp(L.f + (act ? L.pulse * 0.014 + Math.sin(B.t * 41) * 0.005 : 0), 0, 1), w = (fd * 100).toFixed(1) + '%'
            clEl('.bar i').style.width = w; const u = clEl('.bar u'); u.style.left = w; u.style.opacity = fd > 0.006 && fd < 0.994 ? 1 : 0
            el.classList.toggle('dng', act && !p.dead && L.f < 0.45)
            clSet('.tap', L.res ? (L.res.ok ? '眾志破焰！龍首弱點 ' + L.res.n + ' 秒' : '龍焰吞沒戰場') : act ? (p.dead ? '你倒地了・戰友正在抵抗' : TOUCH ? '連點畫面！' : '連按空白鍵／滑鼠！') : '滅世龍焰・準備' + (TOUCH ? '連點' : '連按'))
            clSet('.me', (act || L.res) && L.mine ? '你 ×' + L.mine : ''); clSet('.tm', act ? left.toFixed(1) + ' 秒' : L.res ? '' : String(Math.ceil(left)))
        }
        function clashRes(v, age) { // [編號, 成功, 反噬傷害｜灼燒％, 虛弱秒｜灼燒次數, 抵抗最多的三個人, 進度, 門檻]
            const G = E.G, p = G.p
            let L = B.clash; if (!L || L.id !== v[3]) { if (age > 2) return; clashOpen(v[3], 0, 1, v[9], 0); L = B.clash; L.on = true }
            if (L.res) return
            L.res = { ok: !!v[4], at: B.t, v: v[5], n: v[6] }; L.prog = v[8]; L.need = Math.max(1, v[9])
            const top = (v[7] || []).map((q) => nameOf(q[0]) + ' ×' + q[1]).join('　'); if (top) E.chatLine('sys', '', '🔥 滅世龍焰' + (v[4] ? '抵抗成功' : '抵抗失敗') + '・抵抗最多：' + top) // 名單放聊天欄，不佔畫面
            const M = mouth()
            if (v[4]) { // 眾志破焰：光束把龍焰壓回古龍身上、爆炸、古龍虛弱
                B.weakEnd = B.t + v[6]; if (!p.dead) p.god = Math.max(p.god || 0, 1); erCut('破焰')
                G.shake = Math.max(G.shake, 28); B.flash = 1; B.pose.white = 1
                E.sfx('wb-boom', 1, 0); E.sfx('wb-slam', 1, 0); E.sfx('wb-roar', 0.7, 0.3); E.tone(523, 0.5, 'triangle', 0.09); E.tone(784, 0.6, 'triangle', 0.09, 0, 0.1); E.tone(1047, 0.9, 'triangle', 0.09, 0, 0.2); E.tone(50, 1.2, 'sawtooth', 0.16, -8)
                vfx('boom', M[0], M[1], { sx: 3.2, lt: 460, la: 0.8 }); vfx('slam', BX, BY, { sx: 2.6, add: 1, al: 0.9, lt: 520, la: 0.5 }); vfx('slam', BX, BY, { gr: 1, f0: 9, life: 7, sx: 3.2 })
                for (let i = 0; i < 7; i++) vfx('boom', BX + (hsh(i + L.id) - 0.5) * 420, BY - 60 - hsh(i + 5) * 300, { t: -0.12 - i * 0.11, sx: 1.6 + hsh(i + 9), lt: 200, la: 0.5 })
                B.rings.push({ x: BX, y: BY, ri: 0, ro: 1400, t: 0, cin: 1 }); later(0.25, () => B.rings.push({ x: BX, y: BY, ri: 0, ro: 1400, t: 0, cin: 1 }))
                E.addNum(BX, BY - 300, '反噬 ' + (+v[5] || 0).toLocaleString(), '#9fe6ff', true)
            } else { // 龍焰吞沒戰場：所有站著的人被灼燒（分幾下，翻滾與無敵都擋不住）
                const n = Math.max(1, v[6] | 0), each = v[5] / n
                G.shake = Math.max(G.shake, 26); B.flash = 1; E.sfx('wb-boom', 1, 0); E.sfx('wb-breath', 1, 0); E.tone(38, 1.6, 'sawtooth', 0.2, -6)
                for (let i = 0; i < n; i++) later(0.2 + i * 0.34, () => { if (!p.dead && !B.ended) { E.wbHurt(each, 'dot', true); if (p.dead && !B.why) B.why = 3; if (i === n - 1) erAdd('c' + L.id) } })
                for (let i = 0; i < 9; i++) { const a = hsh(i + L.id * 3) * TAU, r = 30 + hsh(i + 2) * 190, gx = p.x + Math.cos(a) * r, gy = p.y + Math.sin(a) * r * D.YS; vfx('gfire', gx, gy, { gr: 1, t: -i * 0.07, life: 2.6 + hsh(i) * 1.2, sx: 1.2 + hsh(i + 4) * 0.8, lt: 100, la: 0.4, ly: 30 }); vfx('scorch', gx, gy, { gr: 1, life: 8, sx: 2 + hsh(i + 6) }) }
                vfx('boom', p.x, p.y - 30, { sx: 2.2, lt: 260, la: 0.6 })
            }
        }
        // 地面層（角色底下）：以古龍為中心的火海，邊緣是所有人撐住的屏障——抵抗進度越高，屏障把火海壓得越小
        const clR = (L) => (L.res ? (L.res.ok ? lerp(clR0(L.k0 == null ? (L.k0 = L.k) : L.k0), 0, smooth((B.t - L.res.at) / 0.35)) : lerp(clR0(L.k0 == null ? (L.k0 = L.k) : L.k0), 1500, smooth((B.t - L.res.at) / 0.5))) : clR0(L.k))
        const clR0 = (k) => lerp(560, 190, k)
        function clashGround(c, t) {
            const L = B.clash; if (!L) return
            if (!L.on && !L.res) { // 蓄力：全場的預警圈往外擴，地面變暗
                const u = clamp(1 - (L.t0 - B.t) / L.ch, 0, 1)
                c.save(); c.translate(BX, BY); c.scale(1, D.YS)
                c.fillStyle = `rgba(255,60,20,${0.06 + 0.14 * u})`; c.beginPath(); c.arc(0, 0, 560 * (0.3 + 0.7 * u), 0, TAU); c.fill()
                c.strokeStyle = `rgba(255,150,70,${0.5 + 0.4 * u})`; c.lineWidth = 7; c.setLineDash([26, 16]); c.lineDashOffset = -t * 90; c.beginPath(); c.arc(0, 0, 560 * (0.3 + 0.7 * u), 0, TAU); c.stroke(); c.setLineDash([]); c.restore()
                return
            }
            const R = clR(L); if (R < 4) return
            const fade = L.res ? clamp(1 - (B.t - L.res.at) / (L.res.ok ? 0.4 : 1.8), 0, 1) : 1
            c.save(); c.translate(BX, BY); c.scale(1, D.YS); c.globalCompositeOperation = 'lighter'
            const g = c.createRadialGradient(0, 0, 30, 0, 0, R); g.addColorStop(0, `rgba(255,235,170,${0.6 * fade})`); g.addColorStop(0.45, `rgba(255,120,40,${0.46 * fade})`); g.addColorStop(0.9, `rgba(225,36,20,${0.42 * fade})`); g.addColorStop(1, 'rgba(120,0,0,0)')
            c.fillStyle = g; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.fill()
            const n = B.low ? 22 : 44
            for (let i = 0; i < n; i++) { const w = fr(t * (0.9 + hsh(i) * 0.8) + hsh(i + 3)), a = hsh(i + 7) * TAU + t * 0.25, r = w * R, s = 8 + 20 * w; c.fillStyle = `rgba(255,${220 - 170 * w | 0},${110 - 100 * w | 0},${0.75 * (1 - w * 0.6) * fade})`; c.fillRect(Math.cos(a) * r - s / 2, Math.sin(a) * r - s / 2, s, s) }
            if (!L.res || L.res.ok) { // 屏障：藍白色的光環（和火的顏色分開，一眼看得出「我們撐住的地方」）；有人點就亮一下
                const pl = L.pulse, w = 9 + 7 * pl + 2 * Math.sin(t * 14)
                c.strokeStyle = `rgba(90,180,255,${0.35 * fade})`; c.lineWidth = w * 3; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.stroke()
                c.strokeStyle = `rgba(215,245,255,${(0.8 + 0.2 * pl) * fade})`; c.lineWidth = w; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.stroke()
                c.strokeStyle = `rgba(160,225,255,${0.7 * fade})`; c.lineWidth = 4; c.setLineDash([30, 22]); c.lineDashOffset = t * 120; c.beginPath(); c.arc(0, 0, R + 16, 0, TAU); c.stroke(); c.setLineDash([])
            }
            c.restore()
        }
        // 上層：古龍口中往四面八方噴的火柱、每個人的護盾與射向屏障的光、蓄力時聚向龍口的火星、成功時的光束、失敗時的火海
        function clashDraw(c, L0, T0, vw, vh, t) {
            const L = B.clash; if (!L) return
            const p = E.G.p, M = mouth()
            if (!L.on && !L.res) { // 蓄力
                const u = clamp(1 - (L.t0 - B.t) / L.ch, 0, 1)
                c.fillStyle = `rgba(10,0,2,${0.42 * u})`; c.fillRect(L0, T0, vw, vh)
                c.globalCompositeOperation = 'lighter'
                for (let i = 0; i < (B.low ? 22 : 46); i++) { const w = fr(t * (0.7 + hsh(i) * 0.5) + hsh(i + 2)), a = hsh(i + 5) * TAU, r = 620 * (1 - w) * (1 - 0.3 * u); c.fillStyle = `rgba(255,${90 + 130 * w | 0},${40 + 60 * w | 0},${0.9 * w})`; c.fillRect(M[0] + Math.cos(a) * r, M[1] + Math.sin(a) * r * 0.7, 5 + 5 * w, 5 + 5 * w) }
                c.globalCompositeOperation = 'source-over'
                glow(c, M[0], M[1], 110 + 260 * u, 0.4 + 0.5 * u); glow(c, M[0], M[1], 40 + 70 * u, 0.6 + 0.4 * u, 'w')
                c.imageSmoothingEnabled = false; fxd(c, 'charge', u * 11.99, M[0], M[1], 1.8 + 2.4 * u, null, 0, 1, true); c.imageSmoothingEnabled = true
                return
            }
            const R = clR(L), el = L.res ? B.t - L.res.at : 0
            if (!L.res) { // 火柱：從龍口往八個方向噴到屏障（慢慢轉），整個畫面染上火光
                const N = B.low ? 5 : 8
                c.imageSmoothingEnabled = false
                for (let i = 0; i < N; i++) { const a = i / N * TAU + t * 0.35, ex = BX + Math.cos(a) * R, ey = BY + Math.sin(a) * R * D.YS, dx = ex - M[0], dy = ey - M[1], len = Math.hypot(dx, dy); if (len < 60) continue; fxd(c, 'jet', t * 14 + i * 3, M[0], M[1], len / 158, 1.3 + 1.1 * (len / 500), Math.atan2(dy, dx), 0.92) }
                c.imageSmoothingEnabled = true
                glow(c, M[0], M[1], 230, 0.9); glow(c, M[0], M[1], 80, 1, 'w')
                c.fillStyle = `rgba(255,70,20,${0.1 + 0.1 * (1 - L.k) + 0.03 * Math.sin(t * 17)})`; c.globalCompositeOperation = 'lighter'; c.fillRect(L0, T0, vw, vh); c.globalCompositeOperation = 'source-over'
            }
            // 每個人：護盾與光束（最近的幾位；自己一定畫）
            const who = [[p.x, p.y, L.pulse, p.dead]]; let cnt = 0
            for (const m of B.near) { if (cnt >= (B.low ? 6 : 18)) break; if (m.lod >= 3 || m.down || m.away) continue; who.push([m.x, m.y, m.clp || 0, false]); cnt++ }
            if (!L.res || (L.res.ok && el < 0.9)) {
                c.globalCompositeOperation = 'lighter'; c.lineCap = 'round'
                for (const q of who) { if (q[3]) continue
                    const x = q[0], y = q[1] - 34, pl = q[2]
                    let tx, ty
                    if (L.res) { tx = BX; ty = BY - B.pose.z - 150 } else { const dx = x - BX, dy = (q[1] - BY) / D.YS, d = Math.hypot(dx, dy) || 1; tx = BX + dx / d * R; ty = BY + dy / d * R * D.YS - 10 }
                    const al = L.res ? clamp(1 - el / 0.9, 0, 1) : 0.22 + 0.6 * pl, wd = L.res ? 9 * (1 - el / 0.9) + 2 : 2 + 5 * pl
                    c.strokeStyle = `rgba(120,200,255,${al * 0.5})`; c.lineWidth = wd * 2.6; c.beginPath(); c.moveTo(x, y); c.lineTo(tx, ty); c.stroke()
                    c.strokeStyle = `rgba(235,250,255,${al})`; c.lineWidth = wd; c.beginPath(); c.moveTo(x, y); c.lineTo(tx, ty); c.stroke()
                    if (!L.res) { glow(c, x, y + 8, 50 + 16 * pl, 0.3 + 0.45 * pl, 'w'); c.strokeStyle = `rgba(170,228,255,${0.55 + 0.45 * pl})`; c.lineWidth = 3; c.beginPath(); c.ellipse(x, y + 12, 34 + 6 * pl, 44 + 6 * pl, 0, Math.PI, TAU); c.stroke(); c.beginPath(); c.ellipse(x, y + 12, 34 + 6 * pl, 12, 0, 0, Math.PI); c.stroke() }
                }
                c.globalCompositeOperation = 'source-over'
            }
            if (L.res && L.res.ok) { glow(c, BX, BY - B.pose.z - 150, 300 + 500 * clamp(el / 0.5, 0, 1), 0.9 * clamp(1 - el / 1.1, 0, 1), 'w') }
            if (L.res && !L.res.ok && el < 1.9) { // 火海吞沒畫面
                const a = clamp(1 - el / 1.9, 0, 1)
                c.globalCompositeOperation = 'lighter'; c.fillStyle = `rgba(255,80,20,${0.5 * a})`; c.fillRect(L0, T0, vw, vh)
                for (let i = 0; i < (B.low ? 30 : 70); i++) { const w = fr(t * (0.8 + hsh(i)) + hsh(i + 1)), x = L0 + hsh(i + 2) * vw, y = T0 + vh * (1 - w) + 20; const s = 8 + 22 * hsh(i + 3); c.fillStyle = `rgba(255,${200 - 150 * w | 0},${90 - 80 * w | 0},${0.8 * a * (1 - w)})`; c.fillRect(x, y, s, s * 1.6) }
                c.globalCompositeOperation = 'source-over'
            }
        }

        // ── 每一幀
        function tick(dt) {
            if (!B) return
            const G = E.G, p = G.p, nowT = performance.now()
            const real = clamp((nowT - (B.lastT || nowT)) / 1000, 0, 1.5) || dt; B.lastT = nowT; dt = real
            B.t += dt
            B.pubT += dt; if (B.pubT >= 1 / D.IN_HZ) { B.pubT = 0; pubMe() }
            if (B.S && !B.ended && nowT - B.lastS > 2000 && nowT - (B.wkT || -1e9) > 5000) { B.wkT = nowT; const c = E.net(); if (c && c.wake) c.wake(1500, 1500) } // 收不到戰況：測一次連線，死掉就馬上換新的（規則同團本，見 raid.js 的 srvTick）
            for (const m of B.mates.values()) { const k = Math.min(1, dt * 10); m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k; m.at += dt; m.dt = m.down ? m.dt + dt : 0; if (m.cast > 0) m.cast -= dt; if (m.sk && E.soulMateTick) E.soulMateTick(m, dt) }
            const S = B.S
            if (S) {
                for (const v of S.ev) if (v[0] > B.evMax) { B.evMax = v[0]; try { applyEv(v) } catch (e) { console.warn('wb ev', e) } }
                if (S.st === ST.FIGHT && !B.ents.length) spawnDragon()
                if (B.ents.length) { const b = B.ents[0]; b.maxHp = S.mx; b.hp = Math.max(1, S.hp) }
                heartEnt(S.st === ST.FIGHT && S.ht > 0)
            }
            // v3 倒地：等伺服器的自動復活（30 秒）。倒地與復活以伺服器為準——
            //   伺服器說我還倒著（重新整理頁面、本機的任何復活效果）→ 躺回去；伺服器一直不認這次倒地（剛好卡在討伐之間）→ 站起來
            if (p.dead && !B.ended && B.st === ST.FIGHT) { if (!B.why) B.why = 3; B.dnT += dt } else B.dnT = 0
            if (S && S.st === ST.FIGHT && !B.ended && B.meSrv) {
                if (B.meSrv.dead && !p.dead && B.t - B.revAt > 3) { if ((B.srvDead += dt) > 1.2) { p.hp = 0; p.dead = 0.0001; p.god = 0; B.srvDead = 0; B.dnT = Math.max(B.dnT, 0.01) } } else B.srvDead = 0
                if (!B.meSrv.dead && p.dead && B.dnT > 2) { if ((B.srvLive += dt) > 4) { p.dead = 0; p.hp = Math.round(p.maxHp * 0.5); p.god = Math.max(p.god || 0, 2); B.revAt = B.t; B.er = 0; G.wbEr = 0; B.why = 0; B.srvLive = 0 } } else B.srvLive = 0
            }
            if (S && S.st === ST.FIGHT && !B.cin && G.wbFrost !== 2) frost(false)
            if (S && !S.rs && B.rs && B.t > B.rs.t1 + 1) B.rs = null
            if (B.er >= D.ER - 1 && !p.dead && !B.ended && (B.erBt = (B.erBt || 0) - dt) <= 0) { B.erBt = 1.1; E.tone(82, 0.16, 'sine', 0.12); E.tone(82, 0.14, 'sine', 0.09, 0, 0.2) } // 侵蝕快滿：心跳聲
            // 第三階段：站在崩落的邊緣外持續受傷
            if (S && S.st === ST.FIGHT && B.R < D.R && !p.dead && !B.ended && Math.hypot(p.x, p.y / D.YS) > B.R) { B.edgeT = (B.edgeT || 0) + dt; if (B.edgeT >= 0.5) { B.edgeT = 0; E.wbHurt(5, 'dot') } }
            // 吐息掃射中的判定
            const br = B.breath
            if (br) { const u = (B.t - br.t0) / br.dur; if (u > 1.05) B.breath = null; else if (u >= 0 && !p.dead && !B.ended) { br.next -= dt; if (br.next <= 0) { br.next = br.tick; const a = lerp(br.a0, br.a1, clamp(u, 0, 1)); if (inShape(p, 1, br.x, br.y, br.R, { a, w: br.w })) struck(br.dmg, 'slam', br.er, 0, br.id) } } }
            // 能量技：告訴其他人（只送一個代號）
            if (G.ovT > 0 && !B.ovWas) B.cast = 1; B.ovWas = G.ovT > 0
            if (B.kb) { p.x += B.kb.vx * dt; p.y += B.kb.vy * dt; B.kb.t -= dt; if (B.kb.t <= 0) B.kb = null; move(p) } // 被振翅吹開
            mobTick(dt); lvTick(dt); clashTick(dt); poseTick(dt); partsTick(); trTick(dt); cinTick(dt); endTick(dt); camTick(dt)
            for (const a of [B.mets, B.rings, B.brkFx, B.dust, B.orbs, B.dooms]) for (let i = a.length - 1; i >= 0; i--) { a[i].t += dt; if (a[i].t > (a[i].life || 0) + 1.2) a.splice(i, 1) }
            for (const a of [B.vfx, B.gfx]) for (let i = a.length - 1; i >= 0; i--) { a[i].t += dt; if (a[i].t > a[i].life) a.splice(i, 1) }
            // 效能：畫面持續變慢（平均低於約 38 fps 三秒）→ 先簡化其他玩家（人影、名字、施放光圈），古龍的特效與演出不降級；恢復順暢 8 秒後還原
            B.ftA += (real - B.ftA) * 0.05
            if (E.lowFx && E.lowFx()) { if (!B.low) { B.low = 1; B.lodT = 0 } B.lowT = 0 } // 效能模式「低」：一開始就簡化其他玩家（王的招式與預警不變）
            else if (!B.low && B.ftA > 1 / 38) { B.lowT += dt; if (B.lowT > 3) { B.low = 1; B.lowT = 0; B.lodT = 0 } } else if (B.low && B.ftA < 1 / 52) { B.lowT += dt; if (B.lowT > 8) { B.low = 0; B.lowT = 0; B.lodT = 0 } } else B.lowT = 0
            if (B.flash > 0) B.flash = Math.max(0, B.flash - dt * 1.6)
            if (B.tipT > 0) { B.tipT -= dt; if (B.tipT <= 0) $('#raidTip').textContent = '' }
            B.hudT += dt; if (B.hudT > 0.25) { B.hudT = 0; hud() }
            B.lodT -= dt; if (B.lodT <= 0) { B.lodT = 0.3; lod() }
        }
        // 轉階段的演出：鏡頭拉到北側崖邊 → 古龍降落（震動、塵煙）→ 咆哮、衝擊波、階段名號 → 鏡頭回到自己
        const TRT = { 2: ['第二階段・升空', '古龍振翅而起——鎮龍弩是把牠拉下來的唯一機會'], 3: ['第三階段・狂月', '血月吞沒天空，戰場邊緣開始崩落'] }
        function trTick(dt) {
            const T = B.tr; if (!T) return
            const G = E.G, p = G.p, el = B.t - T.at
            if (el > T.dur + 0.2 || B.ended) { B.tr = null; G.camO = null; E.setZK(ZF); return }
            const w = el < 0.7 ? smooth(el / 0.7) : el > T.dur - 0.9 ? 1 - smooth((el - T.dur + 0.9) / 0.9) : 1
            G.camO = { x: lerp(p.x, D.boss[0], w), y: lerp(p.y, D.boss[1] - 150, w) }; E.setZK(lerp(ZF, 0.58, w))
            if (!T.land && el >= T.fly) { T.land = true; G.shake = Math.max(G.shake, 20); B.flash = Math.max(B.flash, 0.45); E.sfx('wb-slam', 1, 0); vfx('slam', D.boss[0], D.boss[1], { sx: 2.4, add: 1, al: 0.8, lt: 380, la: 0.4 }); E.tone(45, 1.2, 'sawtooth', 0.18, -8); for (let i = 0; i < 8; i++) B.dust.push({ x: D.boss[0] + (hsh(i) - 0.5) * 560, y: D.boss[1] + 10 + hsh(i + 3) * 100, t: -i * 0.05, k: 'puff' }) }
            if (!T.title && el >= T.fly + 0.6) { T.title = true; T.titleAt = B.t; G.shake = Math.max(G.shake, 24); B.flash = Math.max(B.flash, T.ph === 3 ? 1 : 0.7); B.rings.push({ x: D.boss[0], y: D.boss[1], ri: 0, ro: 1500, t: 0, cin: 1 }); E.tone(31, 2.4, 'sine', 0.18, 0, 0.05); E.sfx('wb-roar', 1, 0); E.sfx('monster-landing', 1, 0) }
        }
        function trDraw(c, T0, vh, vw, cx) {
            const T = B.tr; if (!T || !T.title) return
            const el = B.t - T.titleAt, a = el < 0.25 ? el / 0.25 : el > 2.6 ? 1 - (el - 2.6) / 0.5 : 1; if (a <= 0) return
            const tt = TRT[T.ph] || ['', ''], y = T0 + vh * 0.7, fs = Math.round(Math.min(58, vw * 0.07))
            c.save(); c.globalAlpha = clamp(a, 0, 1); c.textAlign = 'center'; c.lineJoin = 'round'
            c.fillStyle = 'rgba(20,0,4,0.55)'; c.fillRect(cx - vw / 2, y - fs * 1.1, vw, fs * 1.9)
            c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 8; c.strokeStyle = '#1a0004'; c.strokeText(tt[0], cx, y); c.fillStyle = T.ph === 3 ? '#ff3a2a' : '#ff7a5a'; c.fillText(tt[0], cx, y)
            c.font = `bold ${Math.round(fs * 0.32)}px ${E.FONT}`; c.lineWidth = 4; c.strokeText(tt[1], cx, y + fs * 0.6); c.fillStyle = '#ffd0c0'; c.fillText(tt[1], cx, y + fs * 0.6); c.restore()
        }
        // 鏡頭：戰鬥中往古龍的方向看——越靠近古龍，畫面越往上帶，才看得到牠的頭與出招（不是只看到腳）
        function camTick(dt) {
            const G = E.G, p = G.p
            if (B.cin || B.ended || B.tr || B.st !== ST.FIGHT) { B.camY = null; B.zkNow = 0; B.zw = null; return }
            // v2：古龍會走動——離古龍越近，畫面越往古龍的上半身帶（看得到牠的頭與出招）；離得遠就以自己為主
            // 想看到的中心＝古龍身體的中間；但自己永遠留在畫面裡（離下緣至少 110px），手機橫向（畫面矮）也一樣
            const dd = ed(p.x, p.y, BX, BY), w = Math.max(smooth(1 - (dd - 250) / 650), B.clash ? 0.85 : 0), // 龍焰對抗：鏡頭帶向古龍（自己仍然留在畫面裡）
                vh = E.H / E.ZOOM, lo = p.y - (vh / 2 - 110 / E.ZOOM), hi = p.y + vh / 2 - 140 / E.ZOOM
            const ty = clamp(lerp(p.y, BY - 230 - B.pose.z, w), Math.min(lo, hi), Math.max(lo, hi)), tx = lerp(p.x, BX, 0.18 * w)
            if (B.camY == null) { B.camY = p.y; B.camX = p.x }
            const k = Math.min(1, dt * 4); B.camY += (ty - B.camY) * k; B.camX += (tx - B.camX) * k
            G.camO = { x: B.camX, y: B.camY }
            // 靠近古龍時鏡頭稍微拉遠（看得到整隻古龍與牠的出招）；變化很慢，不會晃
            B.zw = (B.zw == null ? w : B.zw + (w - B.zw) * Math.min(1, dt * 1.5)); B.cz = (B.cz || 0) + ((B.clash ? clamp((dd - 300) / 500, 0.25, 1) : 0) - (B.cz || 0)) * Math.min(1, dt * 2.5) // 龍焰對抗：離古龍遠的人鏡頭再拉遠一些，看得到火海與屏障
            const zk = ZF * (1 - 0.14 * B.zw - 0.24 * B.cz); if (Math.abs(zk - (B.zkNow || 0)) > 0.004) { B.zkNow = zk; E.setZK(zk) }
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
                const nm = B.names.get(m.s); m.name = nm ? nm.n : ''; m.cls = nm ? nm.c : 'knight'; m.skin = nm ? nm.sk : ''; m.dy = nm ? nm.dy : 0
                if (E.soulMateRoster) E.soulMateRoster(m, i < (B.low ? 5 : 10) && nm ? nm.so : '', B.st < ST.FIGHT) // 魂魄：只處理最近、有顯示名字的那幾位（其他人不載圖、不畫）
                m.lod = i < (B.low ? 12 : 30) ? 0 : 1; m.nm = i < (B.low ? 5 : 10)
                if (m.lod === 0) { const g = E.heroG(E.sprOf(m.cls, m.skin)); if (g) { if (pages.size < 5 || pages.has(g)) { pages.add(g); E.want(g) } else m.lod = 1 } } // 其他職業的圖頁最多載 5 組（記憶體）
            })
            B.near = a
        }

        // ── 古龍的動作（v2）：伺服器決定位置、朝向與動作；這裡把動作換成精靈圖的幀，攻擊的「命中那一幀」對準預警結束的瞬間
        //   列：下／右下／右／右上／上；遊戲的 8 方向 0 下 1 左下 2 左 3 左上 4 上 5 右上 6 右 7 右下 → 左側三個方向用右側翻轉
        const DROW = [[0, 0], [1, 1], [2, 1], [3, 1], [4, 0], [3, 0], [2, 0], [1, 0]]
        function dspr(c, act, dir, f, x, y, s, alpha) {
            const im = IM['d_' + act], F = DM && DM.f[act]; if (!im || !F) return false
            let [row, flip] = DROW[dir & 7]; if (row >= F.length) { row = 0; flip = 0 }
            const R = F[row], q = R[Math.max(0, f | 0) % R.length]
            c.save(); c.translate(x, y); if (flip) c.scale(-1, 1); c.scale(s, s); if (alpha != null && alpha < 1) c.globalAlpha *= Math.max(0, alpha)
            c.drawImage(im, q[0], q[1], q[2], q[3], q[4] - DM.ax, q[5] - DM.ay, q[2], q[3]); c.restore(); return true
        }
        // 攻擊動作：B.imp 由預警事件登記（命中時刻）；畫面在命中前 pre 秒從起手幀播到命中幀 fi，命中後 post 秒播完
        const IMP = { claw: { pre: 0.75, post: 0.55, fi: 4 }, tail: { pre: 0.8, post: 0.6, fi: 3 }, pounce: { pre: 1.4, post: 0.7, fi: 5 } }
        function impFrame(a) { const I = B.imp; if (!I || I.k !== a) return -1; const P = IMP[a], n = 8; if (B.t < I.at) return Math.floor(clamp(1 - (I.at - B.t) / P.pre, 0, 0.999) * P.fi); return B.t - I.at > P.post ? -1 : P.fi + Math.floor(clamp((B.t - I.at) / P.post, 0, 0.999) * (n - P.fi)) }
        function poseTick(dt) {
            const P = B.pose, S = B.S, t = E.G.t, fight = S && S.st === ST.FIGHT, m = fight ? S.m : 'g'
            B.baT += dt
            { const dx = B.btx - B.bx, dy = B.bty - B.by; if (Math.abs(dx) + Math.abs(dy) > 500) { B.bx = B.btx; B.by = B.bty } else { const k = Math.min(1, dt * 7); B.bx += dx * k; B.by += dy * k } }
            BX = B.bx; BY = B.by
            const an = D.ACT[B.ba] || 'idle', u = clamp(B.baT / Math.max(0.1, B.bdur), 0, 1)
            let act = 'idle', f = Math.floor(t * 6) % 8, dir = B.bd, z = 0, alpha = 1
            if (an === 'walk') { act = 'walk'; f = Math.floor(t * 9) % 8; B.stepT -= dt; if (B.stepT <= 0 && fight) { B.stepT = 0.44; B.stepL = 1 - B.stepL; const sd = (B.stepL ? -1 : 1) * 70; vfx('dust', BX + sd, BY + 8, { gr: 1, sx: 1.3, al: 0.75 }); const pp = E.G.p; if (ed(pp.x, pp.y, BX, BY) < 520) { E.G.shake = Math.max(E.G.shake, 2.5); E.sfx('monster-landing', 0.12, 0.3) } } }
            else if (an === 'claw' || an === 'tail' || an === 'pounce') { const ff = impFrame(an); if (ff >= 0) { act = an; f = ff } else if (an === 'pounce') { act = 'pounce'; f = 0 } }
            else if (an === 'breath') { const br = B.breath; let w, h, e; if (br && B.t < br.t0 + br.dur + 0.8) { w = br.warn; h = br.dur; e = B.t - (br.t0 - br.warn); const g = lerp(br.a0, br.a1, clamp((B.t - br.t0) / br.dur, 0, 1)); dir = dir8(scrA(g)) } else { w = B.bdur > 3 ? 2.3 : 1.0; h = B.bdur > 3 ? 2.4 : 0.45; e = B.baT } act = 'breath'; f = e < w ? Math.floor(clamp(e / w, 0, 0.999) * 4) : e < w + h ? 4 + Math.floor((e - w) * 8) % 3 : 7 }
            else if (an === 'roar') { const e = B.baT, d = B.bdur; act = 'roar'; f = e < 0.35 ? Math.floor(e / 0.35 * 2) : e > d - 0.35 ? 6 + Math.min(1, Math.floor((e - d + 0.35) / 0.35 * 2)) : 2 + Math.floor(e * 8) % 4 }
            else if (an === 'wing' || an === 'fly') { act = 'wing'; f = Math.floor(t * (an === 'fly' ? 11 : 9)) % 8 }
            else if (an === 'hurt') { act = 'hurt'; f = B.bdur > 2 ? (B.baT < 0.5 ? Math.floor(B.baT / 0.5 * 4) : 3 - Math.floor(t * 2.5) % 2) : Math.floor(u * 3.99) }
            else if (an === 'dead') { act = 'death'; dir = 0; f = Math.min(7, Math.floor(B.baT / 2.4 * 8)) }
            // 高度：升空／審判／飛回崖邊／撲擊的跳躍
            if (m === 'a') z = 190 + Math.sin(t * 2.2) * 12
            else if (m === 'j') z = 250
            else if (an === 'fly' && (m === 'r' || m === 'w')) z = 210 * Math.sin(u * Math.PI)
            else if (an === 'pounce' && B.imp && B.imp.k === 'pounce') { const J = B.imp, a0 = J.at - J.w * 0.65; if (B.t > a0 && B.t < J.at) z = 130 * Math.sin((B.t - a0) / (J.at - a0) * Math.PI) }
            // 演出覆寫：登場、結束
            if (B.clash && !B.clash.res && fight) { dir = 0; z = 0; if (B.clash.on) { act = 'breath'; f = 4 + Math.floor(t * 8) % 3 } else { act = 'roar'; f = 2 + Math.floor(t * 8) % 4 } } // 滅世龍焰：面向南方蓄力、噴火
            if (B.cin) { const C = B.cin, cu = C.u || 0, hitU = 0.52; dir = 0
                if (cu < hitU) { act = 'wing'; f = Math.floor(t * 12) % 8; const k = (hitU - cu) / 0.05; z = 900 * k * k }
                else { z = 0; const el = (cu - hitU) * C.dur; if (el < 0.6) { act = 'pounce'; f = 5 + Math.floor(el / 0.6 * 2.99) } else if (cu > hitU + 0.2 && cu < hitU + 0.42) { act = 'roar'; f = 2 + Math.floor(t * 8) % 4 } else { act = 'idle' } } }
            if (B.ended && B.ended.res === 'win') { const el = (performance.now() - B.ended.at) / 1000; act = 'death'; dir = 0; f = Math.min(7, Math.floor(el / 2.8 * 8)); z = 0 }
            if (B.ended && B.ended.res === 'fail') { const uu = clamp((performance.now() - B.ended.at) / 3500, 0, 1); act = 'wing'; f = Math.floor(t * 12) % 8; z = 700 * smooth(uu); alpha = 1 - uu }
            let glow = 0; if (S && S.ht > 0) glow = 1 + Math.sin(t * 8) * 0.4; else if (fight && m === 's') glow = 0.9 + Math.sin(t * 10) * 0.5; else if (B.clash && !B.clash.res) glow = 0.7 + Math.sin(t * 14) * 0.3; else if (fight && S.ph === 3) glow = 0.25 + Math.sin(t * 3) * 0.1
            P.z = lerp(P.z, z, m === 'c' ? Math.min(1, dt * 9) : Math.min(1, dt * (B.cin ? 30 : 4))); P.act = act; P.f = f; P.dir = dir; P.alpha = alpha; P.glow = lerp(P.glow || 0, glow, Math.min(1, dt * 5)); B.bz = P.z
            if (P.white > 0) P.white = Math.max(0, P.white - dt * 3)
        }
        // 把古龍畫出來（腳下的位置 x, y；o：{ alpha, add 亮色疊加 }）
        function dragon(c, x, y, s, o) {
            const P = B.pose; o = o || {}
            if (o.sil) { if (IM.sil) { c.save(); c.translate(x, y); c.scale(s, s); c.translate(-256, -440); c.drawImage(IM.sil, ART.sil[0], ART.sil[1]); c.restore() } return }
            dspr(c, o.act || P.act || 'idle', o.dir != null ? o.dir : P.dir | 0, o.f != null ? o.f : P.f | 0, x, y, s * DS / SC, o.alpha != null ? o.alpha : P.alpha)
        }
        function draw() { // 整隻古龍（在 y 排序的位置畫；部位實體本身不畫）
            if (!B) return
            if (B.cin && B.cin.hide) return
            const c = E.ctx, P = B.pose
            // 地上的影子（越高越淡、越小）
            const sh = 1 - clamp(P.z / 600, 0, 0.75); c.fillStyle = `rgba(0,0,0,${0.45 * sh + 0.1})`; c.beginPath(); c.ellipse(BX, BY + 6, 210 * (0.55 + 0.45 * sh), 66 * (0.55 + 0.45 * sh), 0, 0, TAU); c.fill()
            if (B.dive && B.t > B.dive.t0 + 1.2 && B.t < B.dive.at + 1.8) return // 俯衝中：由 top() 畫掠過戰場的古龍
            c.imageSmoothingEnabled = false
            const y = BY - P.z, s = SC * (1 - clamp(P.z / 2600, 0, 0.14))
            const see = B.ended || B.cin ? 1 : E.tgSee(P, BX, y, 150, 300) // 身體擋住預警、玩家又在附近：變半透明
            c.globalAlpha = see; dragon(c, BX, y, s); c.globalAlpha = 1
            if (P.white > 0 || P.glow > 0.05) { c.save(); c.globalCompositeOperation = 'lighter'; c.globalAlpha = Math.min(0.85, P.white * 0.6 + P.glow * 0.3) * see; dragon(c, BX, y, s); c.restore() }
            // 心臟
            const S = B.S
            if (S && S.ht > 0) { const hx = BX, hy = y - 105, r = 30 + Math.sin(E.G.t * 8) * 6; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(hx, hy, 2, hx, hy, r * 2.4); g.addColorStop(0, 'rgba(255,240,220,0.95)'); g.addColorStop(0.3, 'rgba(255,70,50,0.8)'); g.addColorStop(1, 'rgba(255,0,0,0)'); c.fillStyle = g; c.fillRect(hx - r * 3, hy - r * 3, r * 6, r * 6); c.globalCompositeOperation = 'source-over' }
            // 部位的耐久（受過傷才顯示）
            if (!S || S.st !== ST.FIGHT || B.ended) return
            const bar = (x, yy, v, nm) => { if (v <= 0 || v >= 1000) return; const w = 70; c.fillStyle = '#000b'; c.fillRect(x - w / 2, yy, w, 7); c.fillStyle = '#ffb04a'; c.fillRect(x - w / 2 + 1, yy + 1, (w - 2) * v / 1000, 5); c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = '#000c'; c.strokeText(nm, x, yy - 3); c.fillStyle = '#ffe2b0'; c.fillText(nm, x, yy - 3) }
            const hd = partAt(1), tl = partAt(2)
            bar(hd[0], hd[1] - P.z - 250, S.pt[0], '龍角'); bar(tl[0], tl[1] - P.z - 190, S.pt[1], '龍尾'); bar(BX, y - 318, S.pt[2], '胸甲')
            weakDraw(c, S, y)
        }

        // v3：弱點標記（同一時間只有一處）與血月護鱗（全身保護）。手機上也要一眼看得出「現在打哪裡／現在打不到」
        function weakDraw(c, S, y) {
            const W = S.wk; if (!W || P0()) return
            const t = E.G.t, w = W[0], txt = (tx, yy, col, fs) => { c.font = `bold ${fs || 15}px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = 4; c.strokeStyle = '#000d'; c.strokeText(tx, BX, yy); c.fillStyle = col; c.fillText(tx, BX, yy) }
            if (w >= 0) { // 弱點：金色的準星圈套在那一處，剛轉移過來時從大縮到定位
                const at = partAt(w), r = PO[w][2] * (w === 4 ? 1.1 : 0.95), u = clamp((B.t - B.wkFx) / 0.5, 0, 1), k = 1 + (1 - u) * 1.2, pu = 0.5 + 0.5 * Math.sin(t * 7), hot = !!S.vu || w === 4
                const zy = at[1] - B.pose.z - (w === 1 ? 70 : w === 2 ? 40 : 60)
                c.save(); c.translate(at[0], zy); c.globalCompositeOperation = 'lighter'
                c.strokeStyle = hot ? `rgba(255,120,70,${0.75 + 0.25 * pu})` : `rgba(255,214,90,${0.7 + 0.3 * pu})`; c.lineWidth = 4
                c.beginPath(); c.ellipse(0, 0, r * k, r * k * 0.72, 0, 0, TAU); c.stroke()
                c.lineWidth = 2; c.setLineDash([10, 8]); c.lineDashOffset = -t * 40; c.beginPath(); c.ellipse(0, 0, r * k * 0.74, r * k * 0.53, 0, 0, TAU); c.stroke(); c.setLineDash([])
                c.lineWidth = 5; for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + Math.PI / 4, x0 = Math.cos(a) * r * k, y0 = Math.sin(a) * r * k * 0.72; c.beginPath(); c.moveTo(x0, y0); c.lineTo(x0 * 1.22, y0 * 1.22); c.stroke() }
                c.restore()
                const nm = (hot ? '弱點 ×1.5・' : '弱點・') + D.PN[w] + (S.vu && B.weakEnd > B.t ? '　' + Math.ceil(B.weakEnd - B.t) + ' 秒' : '')
                c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = 4; c.strokeStyle = '#000d'; c.strokeText(nm, at[0], zy - r * 0.72 - 10); c.fillStyle = hot ? '#ff8a5a' : '#ffd65a'; c.fillText(nm, at[0], zy - r * 0.72 - 10)
                return
            }
            if (S.m === 'w' || S.m === 'r') return
            // 血月護鱗：整隻古龍罩在流動的鱗光裡
            const cy0 = y - 130, rx = 250, ry = 190, a = 0.5 + 0.25 * Math.sin(t * 3)
            c.save(); c.globalCompositeOperation = 'lighter'
            const g = c.createRadialGradient(BX, cy0, rx * 0.35, BX, cy0, rx); g.addColorStop(0, 'rgba(120,30,40,0)'); g.addColorStop(0.8, `rgba(255,70,90,${0.1 * a})`); g.addColorStop(1, `rgba(150,210,255,${0.32 * a})`)
            c.fillStyle = g; c.beginPath(); c.ellipse(BX, cy0, rx, ry, 0, 0, TAU); c.fill()
            c.strokeStyle = `rgba(170,225,255,${0.55 + 0.3 * a})`; c.lineWidth = 3; c.setLineDash([26, 14]); c.lineDashOffset = t * 60; c.beginPath(); c.ellipse(BX, cy0, rx, ry, 0, 0, TAU); c.stroke()
            c.lineWidth = 1.5; c.setLineDash([8, 10]); c.lineDashOffset = -t * 45; c.beginPath(); c.ellipse(BX, cy0, rx * 0.86, ry * 0.86, 0, 0, TAU); c.stroke(); c.setLineDash([])
            c.restore()
            if (W[2] > 0 && S.m === 'g' && !S.rs) { txt('弱點轉移中…', y - 300, '#ffd65a', 13); return }
            txt('🔒 血月護鱗・全身免疫', y - 306, '#bfe8ff')
            const how = S.rs ? '站滿亮起的月石柱圈，擊碎護鱗' : S.m === 'a' || S.m === 'j' ? '用鎮龍弩把古龍拉下來' : S.m === 'k' ? '贏得龍焰對抗' : ''
            if (how) txt(how, y - 286, '#ffe2b0', 12)
        }
        const P0 = () => !B || B.ended || (B.cin && B.cin.hide)

        // ── 登場演出（伺服器的 intro 秒數內播完；預設約 25 秒）：血月 → 月面上的黑影 → 俯衝砸進戰場 → 塵煙中展翼咆哮 → 名號 → 鏡頭回到自己
        function cinTick(dt) {
            const G = E.G, S = B.S
            if (B.st === ST.GATHER && !B.cin) { G.camO = null; return }
            if (!B.cin) { if (B.st === ST.INTRO) B.cin = { dur: B.intro }; else return }
            const C = B.cin, left = -B.t, u = clamp(1 - left / C.dur, 0, 1) // u：0 → 1
            if (B.st >= ST.FIGHT && left <= 0) { if (!C.done) { C.done = true; G.camO = null; E.setZK(ZF); $('#raidCd').textContent = ''; $('#raidCd').className = ''; E.banner('第一階段・降臨') } B.cin = null; return }
            C.u = u
            const hitU = 0.52 // 落地的時間點
            C.hide = u < hitU - 0.05
            // 鏡頭：拉遠並移向古龍，最後回到自己
            const w = u < 0.08 ? smooth(u / 0.08) : u > 0.88 ? 1 - smooth((u - 0.88) / 0.12) : 1, p = G.p
            G.camO = { x: lerp(p.x, BX, w), y: lerp(p.y, BY - 60, w) }; E.setZK(lerp(ZF, 0.58, w))
            if (!C.hit && u >= hitU) { C.hit = true; G.shake = 26; B.flash = 1; E.sfx('wb-slam', 1, 0); E.sfx('monster-landing', 1, 0); vfx('slam', BX, BY, { sx: 2.4, add: 1, al: 0.9, lt: 500, la: 0.5 }); vfx('slam', BX, BY, { gr: 1, f0: 9, life: 8, sx: 3.4 }); E.tone(45, 1.4, 'sawtooth', 0.2, -8); for (let i = 0; i < 9; i++) B.dust.push({ x: BX + (hsh(i) - 0.5) * 640, y: BY + 10 + hsh(i + 3) * 120, t: -i * 0.05, k: 'claw' }); B.rings.push({ x: BX, y: BY, ri: 0, ro: 700, t: 0, cin: 1 }) }
            if (!C.roar && u >= hitU + 0.2) { C.roar = true; G.shake = 16; E.sfx('wb-roar', 1, 0); E.tone(70, 2, 'sawtooth', 0.1, -30) }
            if (!C.say && u >= 0.8) { C.say = true; G.shake = Math.max(G.shake, 10); E.sfx('wb-roar', 0.9, 0.2); E.tone(90, 0.9, 'sawtooth', 0.12, 40) } // 「愚蠢的人類！吃我藥水霜化術！」
            if (!C.frost && u >= 0.87) { C.frost = true; frost(true) }
            if (u < hitU && u > 0.3) G.shake = Math.max(G.shake, 2 + 4 * (u - 0.3) / (hitU - 0.3))
            const n = Math.ceil(left); if (left <= 3.2 && left > 0) { const el = $('#raidCd'); if (el.textContent !== String(n)) { el.textContent = n; el.className = 'go'; E.tone(523, 0.12, 'square', 0.07) } }
        }
        // 血焰吐息／旋轉噴火：火焰從嘴裡噴出（fx_jet 沿著火焰方向接成一道，越遠越寬），地上是判定範圍的光；掃過的地方留下地火與焦痕。
        //   嘴、古龍的朝向（poseTick 依火焰角度選 8 方向）、火焰、傷害範圍用同一個角度
        function breathDraw(c, br, t) {
            const G = E.G, u = (B.t - br.t0) / br.dur, M = mouth()
            if (u < 0) { // 蓄力：嘴邊聚火，光越來越亮（旋轉噴火的整圈範圍與旋轉方向畫在地面層：groundWarn）
                const k = clamp(1 + u * br.dur / br.warn, 0, 1)
                glow(c, M[0], M[1], 70 + 110 * k, 0.35 + 0.5 * k); glow(c, M[0], M[1], 26 + 20 * k, 0.6 + 0.4 * k, 'w')
                fxd(c, 'charge', k * 11.99, M[0], M[1], 1.2 + 0.9 * k, null, 0, 1, true)
                return
            }
            if (u > 1) return
            if (!br.snd) { br.snd = 1; E.sfx('wb-breath', 1, 0); if (br.spin) later(1.2, () => E.sfx('wb-breath', 0.9, 0)) }
            const a = lerp(br.a0, br.a1, u), ca = Math.cos(a), sa = Math.sin(a), ex = br.x + ca * br.R, ey = br.y + sa * br.R * D.YS
            // 地上：判定範圍（扇形）的熱光
            c.save(); c.translate(br.x, br.y); c.scale(1, D.YS); c.globalCompositeOperation = 'lighter'
            const g = c.createRadialGradient(0, 0, 20, 0, 0, br.R); g.addColorStop(0, 'rgba(255,170,90,0.45)'); g.addColorStop(0.3, 'rgba(255,100,40,0.38)'); g.addColorStop(0.8, 'rgba(210,30,20,0.3)'); g.addColorStop(1, 'rgba(120,0,0,0)')
            c.fillStyle = g; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, br.R, a - br.w, a + br.w); c.closePath(); c.fill()
            for (let i = 0; i < 34; i++) { const w = fr(t * 1.6 + hsh(i)), r = w * br.R, an = a + (hsh(i + 7) - 0.5) * br.w * 1.8, s = 6 + w * 16; c.fillStyle = `rgba(255,${210 - 170 * w | 0},${100 - 90 * w | 0},${0.7 * (1 - w)})`; c.fillRect(Math.cos(an) * r - s / 2, Math.sin(an) * r - s / 2, s, s) }
            c.restore()
            // 火柱：從嘴到判定範圍的盡頭，4 段 fx_jet 接起來（每段越來越寬、幀錯開）
            const dx = ex - M[0], dy = ey - M[1], L = Math.hypot(dx, dy) || 1, rot = Math.atan2(dy, dx), N = 4
            c.imageSmoothingEnabled = false
            for (let i = 0; i < N; i++) {
                const q = i / N * 0.92, x = M[0] + dx * q, y = M[1] + dy * q, wide = Math.max(1.3, (2 * br.R * (q + 0.5 / N) * Math.sin(br.w) * 0.9) / 81)
                fxd(c, 'jet', t * 14 + i * 3, x, y, (L / N) / 150 * 1.45, Math.min(wide, 1.3 + i * 0.75, 3.4), rot, 1)
            }
            glow(c, M[0], M[1], 120, 0.8); glow(c, M[0], M[1], 46, 0.9, 'w')
            for (let i = 1; i <= 3; i++) glow(c, M[0] + dx * i / 3.3, M[1] + dy * i / 3.3, 150 + 60 * i, 0.4)
            c.imageSmoothingEnabled = true
            // 掃過的地方：地火（短）＋焦痕（長）；只是畫面，沒有傷害
            br.resT -= 1 / 60; if (br.resT <= 0) { br.resT = br.spin ? 0.09 : 0.12; const r = br.R * (0.3 + 0.62 * Math.random()), an = a + (Math.random() - 0.5) * br.w, gx = br.x + Math.cos(an) * r, gy = br.y + Math.sin(an) * r * D.YS; vfx('gfire', gx, gy, { gr: 1, life: 2.2 + Math.random(), sx: 1 + Math.random() * 0.7, t: Math.random() * 0.4, lt: 90, la: 0.35, ly: 30 }); if (Math.random() < 0.6) vfx('scorch', gx, gy, { gr: 1, life: 7, sx: 1.8 + Math.random() }) }
            const pp = G.p; if (ed(pp.x, pp.y, br.x, br.y) < br.R + 200) G.shake = Math.max(G.shake, br.spin ? 5 : 3.5)
        }
        // 地面層的預警與站位圈（ground 的最後；在古龍與玩家底下）：旋轉噴火的範圍、鎮龍弩的圈、崩落的邊緣
        function groundWarn(c, t) {
            const S = B.S, br = B.breath
            c.imageSmoothingEnabled = true
            if (br && br.spin) { const u = (B.t - br.t0) / br.dur; if (u < 0) spinWarn(c, br, br.a0, 0.35 + 0.45 * clamp(1 + u * br.dur / br.warn, 0, 1), t); else if (u <= 1) spinWarn(c, br, lerp(br.a0, br.a1, u), 0.3, t) }
            if (S && S.st === ST.FIGHT && S.m === 'a' && S.bz) for (let i = 0; i < 4; i++) { const z = D.BZ[i], v = S.bz[i] / 100
                c.save(); c.translate(z[0], z[1]); c.scale(1, D.YS); c.strokeStyle = v >= 1 ? 'rgba(160,230,255,0.95)' : 'rgba(110,200,255,0.75)'; c.lineWidth = 4; c.setLineDash(v >= 1 ? [] : [14, 10]); c.lineDashOffset = -t * 30; c.beginPath(); c.arc(0, 0, D.BZR, 0, TAU); c.stroke(); c.setLineDash([]); c.fillStyle = `rgba(110,200,255,${0.1 + 0.2 * v})`; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, D.BZR, -Math.PI / 2, -Math.PI / 2 + TAU * v); c.closePath(); c.fill(); c.restore() }
            // 第三階段：崩落的邊緣
            if (B.R < D.R) { c.save(); c.scale(1, D.YS); c.strokeStyle = `rgba(255,70,40,${0.55 + 0.25 * Math.sin(t * 5)})`; c.lineWidth = 6; c.beginPath(); c.arc(0, 0, B.R, 0, TAU); c.stroke(); c.fillStyle = 'rgba(160,10,10,0.2)'; c.beginPath(); c.arc(0, 0, D.R + 80, 0, TAU); c.arc(0, 0, B.R, 0, TAU, true); c.fill(); c.restore() }
            clashGround(c, t)
            c.imageSmoothingEnabled = false
        }
        // 旋轉噴火的地面預警：整圈範圍的虛線圈、旋轉方向的箭頭、火焰接下來 0.6 秒會掃到的地方
        function spinWarn(c, br, a, al, t) {
            const dir = Math.sign(br.a1 - br.a0) || 1, sp = (br.a1 - br.a0) / br.dur
            c.save(); c.translate(br.x, br.y); c.scale(1, D.YS)
            c.strokeStyle = `rgba(255,90,60,${al})`; c.lineWidth = 6; c.setLineDash([22, 14]); c.lineDashOffset = -t * 60 * dir; c.beginPath(); c.arc(0, 0, br.R, 0, TAU); c.stroke(); c.setLineDash([])
            c.fillStyle = `rgba(255,60,30,${al * 0.45})`; c.beginPath(); c.moveTo(0, 0); const b0 = a + dir * br.w, b1 = a + sp * 0.6 + dir * br.w; c.arc(0, 0, br.R, Math.min(b0, b1), Math.max(b0, b1)); c.closePath(); c.fill()
            c.fillStyle = `rgba(255,200,150,${Math.min(1, al * 1.6)})`
            for (let i = 0; i < 6; i++) { const q = a + dir * (0.5 + i * TAU / 6), r = br.R * 0.82; c.save(); c.translate(Math.cos(q) * r, Math.sin(q) * r); c.rotate(q + dir * Math.PI / 2); c.beginPath(); c.moveTo(26, 0); c.lineTo(-14, -18); c.lineTo(-4, 0); c.lineTo(-14, 18); c.closePath(); c.fill(); c.restore() }
            c.restore()
        }
        // 討伐之間的休息：古龍在崖邊吸收血月之力（紅光往牠身上聚集）
        function restDraw(c, t) {
            const k = 0.6 + 0.4 * Math.sin(t * 3), y = BY - B.pose.z - 150
            glow(c, BX, y, 360 + 40 * k, 0.35 * k, 'r'); glow(c, BX, y, 160, 0.35, 'f')
            c.globalCompositeOperation = 'lighter'
            for (let i = 0; i < 40; i++) { const w = fr(t * 0.5 + hsh(i)), a = hsh(i + 3) * TAU, r = 620 * (1 - w); c.fillStyle = `rgba(255,${50 + 80 * hsh(i + 5) | 0},40,${0.8 * w})`; c.fillRect(BX + Math.cos(a) * r, y + Math.sin(a) * r * 0.6, 6, 6) }
            c.globalCompositeOperation = 'source-over'
        }
        // 演出與全場特效：畫在所有東西上面（世界座標）
        function top() {
            if (!B) return
            const c = E.ctx, G = E.G, p = G.p, t = G.t, S = B.S, vw = E.W / E.ZOOM, vh = E.H / E.ZOOM, cx = G.camO ? G.camO.x : p.x, cy = (G.camO ? G.camO.y : p.y) - 20, L = cx - vw / 2, T = cy - vh / 2
            c.imageSmoothingEnabled = true
            // 隕石
            for (const m of B.mets) { const u = clamp(m.t / m.life, 0, 1); if (u >= 1 || IM.fx_meteor) continue; const x = m.x + (1 - u) * 190, y = m.y - (1 - u) * 620; c.globalCompositeOperation = 'lighter'; const g = c.createLinearGradient(x + 60, y - 190, x, y); g.addColorStop(0, 'rgba(255,60,20,0)'); g.addColorStop(1, 'rgba(255,170,80,0.85)'); c.strokeStyle = g; c.lineWidth = 16; c.lineCap = 'round'; c.beginPath(); c.moveTo(x + 58, y - 186); c.lineTo(x, y); c.stroke(); c.fillStyle = '#fff2c8'; c.beginPath(); c.arc(x, y, 13, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,90,30,0.6)'; c.beginPath(); c.arc(x, y, 24, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over' }
            // 震地的衝擊波
            for (const r of B.rings) { const u = clamp(r.t / 0.55, 0, 1); if (u >= 1) continue; c.save(); c.translate(r.x, r.y); c.scale(1, D.YS); c.strokeStyle = `rgba(255,${r.cin ? 200 : 120},${r.cin ? 160 : 60},${0.8 * (1 - u)})`; c.lineWidth = 26 * (1 - u) + 4; c.beginPath(); c.arc(0, 0, lerp(r.ri, r.ro, r.cin ? u : 0.5 + u * 0.5), 0, TAU); c.stroke(); c.restore() }
            // 爪擊／尾掃的塵煙與爪痕
            for (const d of B.dust) { if (d.t < 0) continue; const u = clamp(d.t / 0.9, 0, 1); if (u >= 1) continue; c.fillStyle = `rgba(120,80,70,${0.45 * (1 - u)})`; for (let i = 0; i < 7; i++) { const a = hsh(i + d.x) * TAU, r = (40 + 130 * u) * (0.5 + hsh(i + 2)); c.beginPath(); c.ellipse(d.x + Math.cos(a) * r, d.y + Math.sin(a) * r * 0.5 - u * 30, 26 + 30 * u, 16 + 18 * u, 0, 0, TAU); c.fill() }
                if (d.k === 'claw' && u < 0.6) { const a = d.a == null ? Math.PI / 2 : d.a, px = -Math.sin(a), py = Math.cos(a) * D.YS, fx = Math.cos(a), fy = Math.sin(a) * D.YS; c.strokeStyle = `rgba(255,220,190,${0.9 * (1 - u / 0.6)})`; c.lineWidth = 8; c.lineCap = 'round'; for (let i = -1; i <= 1; i++) { const ox = d.x + px * i * 46, oy = d.y + py * i * 46; c.beginPath(); c.moveTo(ox - fx * 90 - px * 26, oy - fy * 90 - py * 26); c.quadraticCurveTo(ox + px * 8, oy + py * 8, ox + fx * 90 + px * 26, oy + fy * 90 + py * 26); c.stroke() } }
                if (d.k === 'tail' && u < 0.5) { c.save(); c.translate(d.x, d.y); c.scale(1, D.YS); c.strokeStyle = `rgba(255,120,90,${0.8 * (1 - u * 2)})`; c.lineWidth = 60 * (1 - u); c.beginPath(); const a = d.a || 0; c.arc(0, 0, (d.R || 400) * 0.8, a - 1.25 + u * 2.5 - 0.9, a - 1.25 + u * 2.5); c.stroke(); c.restore() } }
            // 血焰彈：從古龍口中拋出、落在預警圈上
            for (const o of B.orbs) { const u = o.t / o.life; if (u < 0 || u >= 1) continue; if (!o.m) o.m = mouth(); const x = lerp(o.m[0], o.x, u), y = lerp(o.m[1], o.y, u) - Math.sin(u * Math.PI) * 260, u2 = Math.min(1, u + 0.04), x2 = lerp(o.m[0], o.x, u2), y2 = lerp(o.m[1], o.y, u2) - Math.sin(u2 * Math.PI) * 260
                if (IM.fx_orb) { glow(c, x, y, 90, 0.55); fxd(c, 'orb', o.t * 12 + o.x, x, y, 1.5, null, Math.atan2(y2 - y, x2 - x), 1); continue }
                c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(x, y, 2, x, y, 46); g.addColorStop(0, 'rgba(255,245,210,0.95)'); g.addColorStop(0.35, 'rgba(255,120,40,0.8)'); g.addColorStop(1, 'rgba(200,20,10,0)'); c.fillStyle = g; c.fillRect(x - 46, y - 46, 92, 92); for (let i = 1; i <= 5; i++) { const uu = Math.max(0, u - i * 0.03), xx = lerp(o.fx, o.x, uu), yy = lerp(o.fy - 180 - B.pose.z, o.y, uu) - Math.sin(uu * Math.PI) * 260; c.fillStyle = `rgba(255,${120 - i * 15},40,${0.4 - i * 0.07})`; c.beginPath(); c.arc(xx, yy, 18 - i * 2, 0, TAU); c.fill() } c.globalCompositeOperation = 'source-over' }
            // 振翅蓄力：古龍腳下的風壓越轉越快
            if (B.gust) { const left = B.gust.at - B.t; if (left < -0.3) B.gust = null; else if (left > 0 && IM.fx_gust) { const R = B.gust.R; for (let i = 0; i < 6; i++) { const a = t * 2.4 + i * TAU / 6; fxd(c, 'gust', t * 12 + i * 2, B.gust.x + Math.cos(a) * R * 0.45, B.gust.y + Math.sin(a) * R * 0.45 * D.YS, 1.3, null, a + Math.PI / 2, 0.45 + 0.4 * (1 - left), true) } } else if (left > 0) { c.save(); c.translate(B.gust.x, B.gust.y); c.scale(1, D.YS); c.strokeStyle = `rgba(220,200,190,${0.35 + 0.3 * (1 - left)})`; c.lineWidth = 5; for (let i = 0; i < 6; i++) { const a = t * 6 + i * TAU / 6, r = B.gust.R * (0.4 + 0.5 * fr(t * 1.5 + i / 6)); c.beginPath(); c.arc(0, 0, r, a, a + 0.7); c.stroke() } c.restore() } }
            // 血焰吐息
            const br = B.breath
            if (br) breathDraw(c, br, t)
            // 月蝕咆哮：從古龍擴散到全場的衝擊波
            if (B.roar) { const R = B.roar; let any = false; for (let i = 0; i < R.n; i++) { const u = (B.t - (R.at + i * R.gap) + 0.5) / 0.6; if (u < 0 || u > 1.2) { if (u < 0) any = true; continue } any = true; c.save(); c.translate(R.x, R.y); c.scale(1, D.YS); c.strokeStyle = `rgba(190,90,255,${0.75 * (1 - u / 1.2)})`; c.lineWidth = 30; c.beginPath(); c.arc(0, 0, u * 1500, 0, TAU); c.stroke(); c.restore() } if (!any) B.roar = null }
            // 俯衝：古龍沿著預警線掠過
            if (B.dive) { const d = B.dive, u = (B.t - d.at + 0.25) / 1.5; if (u > 1.3) B.dive = null; else if (u >= 0 && u <= 1) { const ux = Math.cos(d.a), uy = Math.sin(d.a) * D.YS, x = d.x + ux * d.len * u, y = d.y + uy * d.len * u; c.fillStyle = 'rgba(0,0,0,0.4)'; c.beginPath(); c.ellipse(x, y, 190, 60, 0, 0, TAU); c.fill(); c.globalCompositeOperation = 'lighter'; for (let i = 1; i <= 4; i++) { c.fillStyle = `rgba(255,70,40,${0.1 - i * 0.02})`; c.beginPath(); c.ellipse(x - ux * i * 70, y - uy * i * 70 - 150, 210, 120, 0, 0, TAU); c.fill() } c.globalCompositeOperation = 'source-over'; c.imageSmoothingEnabled = false; dragon(c, x, y - 140, SC * 0.9, { act: 'wing', dir: dir8(Math.atan2(uy, ux)), f: Math.floor(t * 12) % 8, alpha: 1 }); c.imageSmoothingEnabled = true; if (!d.sh) { d.sh = 1; G.shake = Math.max(G.shake, 8) } } }
            // 獨立特效（爪擊、尾掃、撲擊、爆炸、隕石、塵土…）
            if (B.clash) clashDraw(c, L, T, vw, vh, t)
            fxList(c, B.vfx); c.imageSmoothingEnabled = true
            if (S && S.st === ST.FIGHT && S.m === 'w' && !B.ended) restDraw(c, t)
            // 鎮龍弩與鎖鏈、月石柱
            if (S && S.st === ST.FIGHT) {
                c.imageSmoothingEnabled = true
                if (S.m === 'a' && S.bz) for (let i = 0; i < 4; i++) { const z = D.BZ[i], v = S.bz[i] / 100
                    if (v > 0.02) { const P = B.pose, tx = BX, ty = BY - P.z - 180; c.strokeStyle = v >= 1 ? '#e8f6ff' : `rgba(190,220,240,${0.35 + 0.5 * v})`; c.lineWidth = v >= 1 ? 5 : 3; c.setLineDash([9, 6]); c.beginPath(); c.moveTo(z[0], z[1] - 54); c.lineTo(lerp(z[0], tx, v), lerp(z[1] - 54, ty, v)); c.stroke(); c.setLineDash([]) }
                    c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = '#000c'; const tx2 = v >= 1 ? '已充滿' : `鎮龍弩 ${Math.round(v * 100)}%（需 ${S.bn} 人）`; c.strokeText(tx2, z[0], z[1] - 96); c.fillStyle = '#bfe4ff'; c.fillText(tx2, z[0], z[1] - 96) }
                if (S.rs) { // 月石共鳴：每一根的進度與需要的人數；上方倒數
                    const R = (B.rs && B.rs.R) || 115
                    for (const q of S.rs[3]) { const z = D.PIL[q[0]], v = q[1] / 100, zx = z[0], zy = z[1] + D.RSY
                        c.save(); c.translate(zx, zy); c.scale(1, D.YS); c.strokeStyle = v >= 1 ? '#eaffea' : `rgba(150,255,190,${0.5 + 0.3 * Math.sin(t * 6)})`; c.lineWidth = v >= 1 ? 7 : 4; c.beginPath(); c.arc(0, 0, R, 0, TAU); c.stroke()
                        if (v > 0.01 && v < 1) { c.strokeStyle = '#ffffff'; c.lineWidth = 9; c.beginPath(); c.arc(0, 0, R - 9, -Math.PI / 2, -Math.PI / 2 + TAU * v); c.stroke() } c.restore()
                        c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = '#000c'; const tx2 = v >= 1 ? '共鳴完成' : `月石共鳴 ${Math.round(v * 100)}%${S.rs[2] > 1 ? '（需 ' + S.rs[2] + ' 人）' : ''}`; c.strokeText(tx2, zx, zy - 150); c.fillStyle = v >= 1 ? '#eaffea' : '#aef5c4'; c.fillText(tx2, zx, zy - 150) }
                    const tx3 = '站進月石圈！' + Math.ceil(S.rs[1]); c.font = `bold 26px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 5; c.strokeStyle = '#000c'; c.strokeText(tx3, cx, T + vh * 0.41); c.fillStyle = S.rs[1] < 5 ? '#ff8a5a' : '#aef5c4'; c.fillText(tx3, cx, T + vh * 0.41)
                }
                for (const d of B.dooms) { const left = d.at - B.t; if (left < 0) continue; const u = clamp(1 - left / Math.max(0.3, d.life - 0.6), 0, 1), hgt = 900 * (1 - u * u) // 血月墜殺：月影從天上落下來
                    c.save(); c.globalCompositeOperation = 'lighter'; const g2 = c.createRadialGradient(d.x, d.y - hgt, 6, d.x, d.y - hgt, 70 + 50 * u); g2.addColorStop(0, 'rgba(255,220,255,0.95)'); g2.addColorStop(0.4, 'rgba(190,60,255,0.7)'); g2.addColorStop(1, 'rgba(90,0,140,0)'); c.fillStyle = g2; c.fillRect(d.x - 130, d.y - hgt - 130, 260, 260)
                    c.strokeStyle = `rgba(200,90,255,${0.25 + 0.5 * u})`; c.lineWidth = 3; c.beginPath(); c.moveTo(d.x, d.y - hgt); c.lineTo(d.x, d.y); c.stroke(); c.restore()
                    c.font = `bold 14px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = '#000d'; c.strokeText('即死', d.x, d.y - 12); c.fillStyle = '#e9b0ff'; c.fillText('即死', d.x, d.y - 12) }
                if (B.judge) { const left = B.judge.at - B.t; if (left < -1) B.judge = null; else if (left > 0) { c.fillStyle = `rgba(255,0,0,${0.12 + 0.1 * Math.sin(t * 10)})`; c.fillRect(L, T, vw, vh); c.font = `bold 30px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 5; c.strokeStyle = '#000c'; c.strokeText('血月審判 ' + Math.ceil(left), cx, T + vh * 0.24); c.fillStyle = '#ff5a4a'; c.fillText('血月審判 ' + Math.ceil(left), cx, T + vh * 0.24) } }
            }
            // 部位斷裂的碎片
            for (const f of B.brkFx) { const u = clamp(f.t / 1.2, 0, 1); if (u >= 1) continue; c.globalCompositeOperation = 'lighter'; const g = c.createRadialGradient(f.x, f.y, 4, f.x, f.y, 200 * u + 30); g.addColorStop(0, `rgba(255,240,210,${0.9 * (1 - u)})`); g.addColorStop(1, 'rgba(255,90,40,0)'); c.fillStyle = g; c.fillRect(f.x - 240, f.y - 240, 480, 480); c.globalCompositeOperation = 'source-over'; c.fillStyle = f.i === 1 ? '#e6d2a8' : '#7a2a2e'; for (let i = 0; i < 16; i++) { const a = hsh(i + f.i * 9) * TAU, r = 220 * u * (0.4 + hsh(i + 1)); c.fillRect(f.x + Math.cos(a) * r, f.y + Math.sin(a) * r * 0.7 + 320 * u * u, 7, 7) } }
            // 自己的狀態文字
            c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'
            if (p.dead && !B.ended && B.st === ST.FIGHT) { // v3：倒地 30 秒後自動復活（伺服器計時）
                const left = Math.max(0, Math.ceil(((S && S.rv) || 30) - B.dnT)), why = ['', '血月侵蝕疊滿', '被即死招式擊中', '生命歸零'][B.why] || '倒地', tx = S && S.m === 'w' ? '古龍癒合中——馬上站起來' : `${why}・${left} 秒後復活`
                c.font = `bold 15px ${E.FONT}`; c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText(tx, p.x, p.y - 74); c.fillStyle = '#ff9a7a'; c.fillText(tx, p.x, p.y - 74)
                const u = clamp(B.dnT / ((S && S.rv) || 30), 0, 1); c.strokeStyle = '#000a'; c.lineWidth = 7; c.beginPath(); c.arc(p.x, p.y - 104, 14, 0, TAU); c.stroke(); c.strokeStyle = '#8fe08a'; c.lineWidth = 5; c.beginPath(); c.arc(p.x, p.y - 104, 14, -Math.PI / 2, -Math.PI / 2 + TAU * u); c.stroke(); c.font = `bold 13px ${E.FONT}`
            }
            if (B.er >= D.ER - 1 && !p.dead && !B.ended) { const a = 0.35 + 0.3 * Math.sin(t * 9); c.strokeStyle = `rgba(255,30,20,${a})`; c.lineWidth = 22; c.strokeRect(L + 11, T + 11, vw - 22, vh - 22); const tx = `血月侵蝕 ${B.er} / ${D.ER}・再中一次就倒地`; c.font = `bold 14px ${E.FONT}`; c.lineWidth = 4; c.strokeStyle = '#000d'; c.strokeText(tx, p.x, p.y + 34); c.fillStyle = '#ff5a4a'; c.fillText(tx, p.x, p.y + 34); c.font = `bold 13px ${E.FONT}` }
            if (B.t - B.frostFx < 1.6) { // 藥水霜化術：冰霜衝擊波從古龍掃過全場
                const u = clamp((B.t - B.frostFx) / 1.6, 0, 1)
                c.fillStyle = `rgba(200,240,255,${0.55 * (1 - u) * (1 - u)})`; c.fillRect(L, T, vw, vh)
                c.save(); c.translate(BX, BY); c.scale(1, D.YS); c.globalCompositeOperation = 'lighter'
                for (let i = 0; i < 3; i++) { const uu = clamp(u * 1.25 - i * 0.12, 0, 1); if (uu <= 0 || uu >= 1) continue; c.strokeStyle = `rgba(170,235,255,${0.9 * (1 - uu)})`; c.lineWidth = 34 * (1 - uu) + 6; c.beginPath(); c.arc(0, 0, 1700 * uu, 0, TAU); c.stroke() }
                c.strokeStyle = `rgba(235,250,255,${0.8 * (1 - u)})`; c.lineWidth = 3; for (let i = 0; i < 22; i++) { const a = hsh(i * 7 + 1) * TAU, r0 = 1700 * u * (0.55 + 0.4 * hsh(i)), r1 = r0 + 60 + 90 * hsh(i + 3); c.beginPath(); c.moveTo(Math.cos(a) * r0, Math.sin(a) * r0); c.lineTo(Math.cos(a + 0.02) * r1, Math.sin(a + 0.02) * r1); c.stroke() }
                c.restore()
            }
            cinDraw(c, L, T, vw, vh, cx, cy, t)
            trDraw(c, T, vh, vw, cx)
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
            if (u > 0.8 && u < 0.985) { // 藥水霜化術：古龍的台詞（字在抖），施法後換成效果說明
                const a = clamp(u < 0.82 ? (u - 0.8) / 0.02 : u > 0.96 ? 1 - (u - 0.96) / 0.025 : 1, 0, 1), y = T + vh * 0.26, fs = Math.round(Math.min(40, vw * 0.058)), sk = u < 0.87 ? 3 : 0, jx = (hsh(Math.floor(E.G.t * 30)) - 0.5) * sk * 2, jy = (hsh(Math.floor(E.G.t * 30) + 9) - 0.5) * sk * 2
                c.globalAlpha = a; c.textAlign = 'center'; c.lineJoin = 'round'
                c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 7; c.strokeStyle = '#04121c'; c.strokeText('「愚蠢的人類！', cx + jx, y + jy); c.fillStyle = '#ffd0c0'; c.fillText('「愚蠢的人類！', cx + jx, y + jy)
                c.strokeText('吃我藥水霜化術！」', cx + jx, y + fs * 1.25 + jy); c.fillStyle = '#bfefff'; c.fillText('吃我藥水霜化術！」', cx + jx, y + fs * 1.25 + jy)
                if (u >= 0.875) { c.font = `bold ${Math.round(fs * 0.42)}px ${E.FONT}`; c.lineWidth = 4; c.strokeText('❄ 全場的回復藥水都結冰了——這一場討伐無法喝藥水', cx, y + fs * 2.3); c.fillStyle = '#e6f8ff'; c.fillText('❄ 全場的回復藥水都結冰了——這一場討伐無法喝藥水', cx, y + fs * 2.3) }
                c.globalAlpha = 1
            }
            if (u > 0.62 && u < 0.79) { // 名號
                const a = u < 0.66 ? (u - 0.62) / 0.04 : u > 0.75 ? 1 - (u - 0.75) / 0.04 : 1, y = T + vh * 0.74, fs = Math.round(Math.min(64, vw * 0.075))
                c.globalAlpha = clamp(a, 0, 1); c.textAlign = 'center'; c.lineJoin = 'round'
                c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 8; c.strokeStyle = '#1a0004'; c.strokeText('血 月 古 龍', cx, y); c.fillStyle = '#ff5a4a'; c.fillText('血 月 古 龍', cx, y)
                c.font = `bold ${Math.round(fs * 0.3)}px ${E.FONT}`; c.lineWidth = 4; c.strokeText('— 月蝕裂谷的主宰 —', cx, y + fs * 0.55); c.fillStyle = '#ffd0c0'; c.fillText('— 月蝕裂谷的主宰 —', cx, y + fs * 0.55); c.globalAlpha = 1
            }
        }

        // ── 結束：擊殺演出（滿地光柱、血月之心）或古龍離去 → 領獎 → 結算畫面
        function endGo(res, last) {
            W.endAt = Date.now()
            const G = E.G
            B.ended = { res, at: performance.now(), last, beamsAt: 0, heartAt: 0 }
            G.telegraphs.length = 0; B.breath = null; B.mets.length = 0; B.judge = null; B.roar = null; B.dive = null; B.vfx.length = 0; clashClose()
            for (const e of G.enemies.slice()) if (e.wbm) { const i = G.enemies.indexOf(e); G.enemies.splice(i, 1) }
            G.p.god = 99; G.boss = null; $('#bossbar').classList.add('hidden')
            if (res === 'win') { G.shake = 24; B.flash = 1; E.banner('血月古龍・討伐成功'); E.tone(60, 2.4, 'sawtooth', 0.18, -30); E.sfx('monster-landing', 1, 0); G.camO = { x: BX, y: BY - 200 }; E.setZK(0.6) }
            else { E.banner('血月沉落——古龍振翅離去'); E.tone(110, 1.6, 'sine', 0.1, -60) }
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
            // 領獎排隊（T-W02）：伺服器給的間隔 × 自己在得獎名單裡的順序（再加一點隨機），大家錯開幾秒領，不要同一秒一起寫資料庫
            if (B.res && B.res.rw && B.cqD == null) { const g = +B.res.cq || 0, i = (B.res.rows || []).filter((x) => x[1] > 0).findIndex((x) => x[0] === B.me); B.cqD = g > 0 && i > 0 ? Math.round(i * g + Math.random() * g) : 0; if (g > 0 && E.calm) E.calm(B.cqD + 12000) }
            if (!B.claimed && B.res && B.res.rw && el > (X.res === 'win' ? 4 : 2) + B.cqD / 1000) { B.claimed = true; E.wbClaim(B.id).then((r) => { if (B) { B.rw = r && r.ok ? r : { ok: false, reason: (r && r.reason) || 'net' }; if (B.shown && document.querySelector('#wbRes')) { document.querySelector('#wbRes').remove(); result() } if (r && r.ok && r.chest > 0 && !r.dup) { E.banner('🎁 血月古龍狩獵寶箱 ×' + r.chest); E.tone(659, 0.3, 'triangle', 0.08, 0, 0.05); E.tone(988, 0.6, 'triangle', 0.08, 0, 0.2) } if (r && r.ok && r.gear) r.gear.forEach((k, i) => { const it = E.ITEMS[k]; if (it) G.items.push({ type: 'fxbeam', q: clamp(it.q | 0, 0, 5), x: p.x + (i - (r.gear.length - 1) / 2) * 44, y: p.y + 60, t: -i * 0.25 }) }) } }) }
            const wait = X.res === 'win' ? (B.heartSlot >= 0 ? 11 : 9) : 5
            if (!B.shown && ((B.rw && el > wait) || el > 24 + (B.cqD || 0) / 1000)) { B.shown = true; result() }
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
            w.innerHTML = `<div class="wbc"><h2 class="${win ? 'win' : 'fail'}">${win ? '討 伐 成 功' : '古 龍 離 去'}</h2><div>${win ? (R.wave > 1 ? `第 ${R.wave} 次討伐成功・` : '') + '用時 ' + E.fmtTime(R.t || 0) : R.wave > 1 ? `${R.wave} 次討伐都沒能打倒古龍` : (B.limit % 60 ? E.fmtTime(B.limit) : B.limit / 60 + ' 分鐘') + '內沒有擊殺'}　・　參與 ${R.n || 0} 人${(R.brk || []).length ? '　・　斷裂部位 ' + R.brk.length : ''}${R.wipes ? '　・　全滅 ' + R.wipes + ' 次' : ''}</div>
<div class="tier">${tier ? '你的評價：' + TIER[tier] : '這一場沒有達到領獎條件（在場 3 分鐘以上並有貢獻）'}</div>${mine ? `<div class="note">輸出 ${mine[3].toLocaleString()}　倒地 ${mine[4]} 次　合作機制 ${mine[5]} 秒</div>` : ''}
<div class="tt">${tl}</div>${win && B.heartSlot >= 0 ? `<div class="heart">血月之心 → ${esc(nameOf(B.heartSlot))}<small style="display:block;opacity:.7;font-size:11px">得主已記錄；血月之心的道具會在之後的改版發放</small></div>` : ''}
${rw && rw.ex ? exHtml(rw) : ''}${rw && rw.chest > 0 ? `<div class="chest">🎁 血月古龍狩獵寶箱 ×${rw.chest}<small>${rw.test ? '測試寶箱：回到村莊後在血月降臨的卡片裡開啟（只顯示結果）' : rw.cmail ? '背包已滿，寶箱已寄到信箱（不會過期）；回到村莊後開啟' : '已放進背包，回到村莊後開啟'}</small></div>` : win && tier && !rw ? '<div class="note">貢獻達標的冒險者都會得到 1 個血月古龍狩獵寶箱。</div>' : ''}${rw && rw.top ? '<div class="note" style="color:#ffd76a">全場貢獻第一：現場掉落的戰利品歸你。</div>' : ''}
${loot ? `<div class="loot">${loot}</div>` : tier && !rw ? '<div class="note">獎勵稍後可以在村莊領取（連線恢復後自動領取）。</div>' : ''}${rw && rw.test ? '<div class="note">測試場：獎勵只顯示，不會進背包。</div>' : rw && rw.mail ? '<div class="note">背包放不下的戰利品已寄到信箱（保留 48 小時）。</div>' : ''}
<button data-a="x">返回村莊</button></div>`
            document.body.appendChild(w)
            w.querySelector('button').onclick = () => { w.remove(); E.enterTown(true) }
            E.tone(win ? 784 : 220, 0.4, 'triangle', 0.08); if (win) E.tone(1175, 0.6, 'triangle', 0.07, 0, 0.15)
        }
        // 中途離開（或斷線）的人：回村莊後補領
        // 古龍專屬掉落（原有獎勵之外另外抽的那一次）：有抽到才顯示
        function exHtml(rw) {
            const x = rw.ex, I = x.k ? E.ITEMS[x.k] : null, pet = x.t === 'p'
            if (!pet && !I) return ''
            if (!B.exFx) { B.exFx = 1; E.tone(392, 0.5, 'triangle', 0.09); E.tone(784, 0.7, 'triangle', 0.09, 0, 0.18); E.tone(1175, 1.1, 'sine', 0.08, 0, 0.4); try { navigator.vibrate && navigator.vibrate([80, 50, 160]) } catch (_) { } }
            return `<div class="chest ex">🐉 古龍專屬掉落：${pet ? '幼龍「小血月」' : E.esc(I.name)}<small>${pet ? (rw.test ? '測試場：寵物記在測試服' : '新夥伴加入！回到村莊在寵物視窗帶牠出戰') : (x.dup ? '已經有小血月了，換成一個古龍防具箱。' : '') + (rw.test ? '測試場只顯示結果，不進背包' : '已放進背包，回到村莊開啟')}</small></div>`
        }
        function lateClaim(ev) { W.claimBusy = true; E.wbClaim(ev).then((r) => { W.claimBusy = false; if (r && r.ok && !r.dup) { const n = (r.gear || []).length; E.chatLine('sys', '', `🌑 血月降臨的獎勵已領取：${TIER[r.tier] || ''}${n ? '・裝備 ' + n + ' 件' : ''}${r.chest > 0 ? '・🎁 血月古龍狩獵寶箱 ×' + r.chest + (r.cmail ? '（背包滿，已寄到信箱）' : '') : ''}${r.test ? '（測試場：只顯示）' : ''}`); if (r.chest > 0 && E.chestSync) poll(true) } if (W.info) W.info.claim = [] }, () => { W.claimBusy = false }) }

        // ── 地面與場景物件
        // 障礙物（D.OBS，有碰撞：伺服器的古龍和本機的走位都會避開）＋裝飾（沒有碰撞：平的畫在地面、高的跟人物一起排前後）
        //   [圖, 倍率, 圖的腳底往上偏移]；障礙物的碰撞圓和圖的底座一樣大（不會有看得到卻穿得過、或看不到卻擋住的地方）
        const OBSART = { rock: ['rock', 0.78, 14], ribs: ['ribs', 0.9, 12], spire: ['spire', 0.82, 10] }
        const DECO = [['skull', -110, 240, 0.9, 1], ['arms', 250, 200, 0.95, 1], ['arms', -120, -190, 0.85, 1], ['skull', 160, -140, 0.8, 1], ['brazier', -270, 480, 0.9, 0], ['brazier', 270, 480, 0.9, 0], ['banner', -380, 430, 0.85, 0], ['banner', 380, 430, 0.85, 0]]
        function ground(L, T, vw, vh) {
            if (!B) return
            const c = E.ctx, t = E.G.t
            c.imageSmoothingEnabled = true
            if (B.groundCv) c.drawImage(B.groundCv, -GW / 2 * GK, -GH / 2 * GK, GW * GK, GH * GK)
            // 北側的崖：古龍的「家」，越往崖邊越暗
            const hy = D.boss[1], g = c.createLinearGradient(0, hy - 180, 0, hy + 60); g.addColorStop(0, 'rgba(0,0,0,0.8)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(-760, hy - 340, 1520, 400)
            // 熔岩裂隙的脈動（整片疊一層紅光，很便宜）
            c.globalCompositeOperation = 'lighter'
            { const a = 0.05 + 0.035 * Math.sin(t * 1.7) + (B.S && B.S.ph === 3 ? 0.05 : 0); const gg = c.createRadialGradient(0, hy + 120, 20, 0, hy + 120, 560); gg.addColorStop(0, `rgba(255,60,30,${a})`); gg.addColorStop(1, 'rgba(255,30,10,0)'); c.fillStyle = gg; c.fillRect(-600, hy - 440, 1200, 1120) }
            // 營地的火光（火盆）
            for (const d of DECO) if (d[0] === 'brazier') { const x = d[1], y = d[2], gg = c.createRadialGradient(x, y - 20, 4, x, y - 20, 120 + Math.sin(t * 9 + x) * 8); gg.addColorStop(0, 'rgba(255,170,70,0.42)'); gg.addColorStop(1, 'rgba(255,120,30,0)'); c.fillStyle = gg; c.fillRect(x - 130, y - 150, 260, 260) }
            c.globalCompositeOperation = 'source-over'
            c.imageSmoothingEnabled = false
            // 平的裝飾（龍骨、殘兵器）與所有東西的影子
            for (const d of DECO) { const im = IM[d[0]]; if (!im) continue; const w = im.width * d[3], h = im.height * d[3]; if (d[4]) c.drawImage(im, d[1] - w / 2, d[2] - h / 2, w, h); else { c.fillStyle = 'rgba(0,0,0,0.4)'; c.beginPath(); c.ellipse(d[1], d[2], w * 0.42, w * 0.15, 0, 0, TAU); c.fill() } }
            fxList(c, B.gfx)
            for (const o of D.OBS) { const r = o[2]; c.fillStyle = 'rgba(0,0,0,0.42)'; c.beginPath(); c.ellipse(o[0] + r * 0.25, o[1] + 4, r * 1.25, r * D.YS * 1.1, 0, 0, TAU); c.fill() }
            for (const q of D.PIL) { c.fillStyle = 'rgba(0,0,0,0.35)'; c.beginPath(); c.ellipse(q[0], q[1] + 44, 60, 30, 0, 0, TAU); c.fill() }
            groundWarn(c, t)
        }
        function list(dl) {
            if (!B) return
            for (const m of B.near) if (m.lod < 3) dl.push(m)
            if (B.st >= ST.INTRO) { const d = B.drg || (B.drg = { k: 7, drg: 1, x: 0, y: 0 }); d.x = BX; d.y = BY + 1; dl.push(d) }
            for (let i = 0; i < 4; i++) { dl.push(B.pil[i] || (B.pil[i] = { k: 7, pil: i, x: D.PIL[i][0], y: D.PIL[i][1] })); dl.push(B.bzo[i] || (B.bzo[i] = { k: 7, bz: i, x: D.BZ[i][0], y: D.BZ[i][1] })) }
            if (!B.obo.length) { D.OBS.forEach((o) => { if (OBSART[o[3]]) B.obo.push({ k: 7, ob: o[3], x: o[0], y: o[1] }) }); DECO.forEach((d) => { if (!d[4]) B.obo.push({ k: 7, ob: d[0], deco: d[3], x: d[1], y: d[2] }) }) }
            for (const o of B.obo) dl.push(o)
        }
        function souls() { if (!B || !E.soulMateDraw || (B.cin && B.cin.u > 0.1 && B.cin.u < 0.86)) return; for (const m of B.near) if (m.lod === 0 && m.sk) E.soulMateDraw(m) } // 其他玩家的魂魄（地面層）
        function mate(o) {
            const c = E.ctx, t = E.G.t
            if (o.drg) return draw()
            if (o.ob) { const A = OBSART[o.ob], im = IM[A ? A[0] : o.ob]; if (!im) return; const s = A ? A[1] : o.deco, w = im.width * s, h = im.height * s; c.imageSmoothingEnabled = false; c.drawImage(im, o.x - w / 2, o.y - h + (A ? A[2] : 8), w, h)
                if (o.ob === 'brazier') { c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.25 + 0.15 * Math.sin(t * 11 + o.x); c.drawImage(im, o.x - w / 2, o.y - h + 8, w, h * 0.55); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
                if (o.ob === 'spire' || o.ob === 'rock') { c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.12 + 0.1 * Math.sin(t * 2 + o.x); c.drawImage(im, o.x - w / 2, o.y - h + A[2], w, h); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
                return }
            if (o.pil !== undefined && IM.pil) { c.imageSmoothingEnabled = false; const w = IM.pil.width * 1.15, h = IM.pil.height * 1.15; c.drawImage(IM.pil, o.x - w / 2, o.y - h + 26, w, h); if (B.judge) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.35 + 0.25 * Math.sin(t * 8); c.drawImage(IM.pil, o.x - w / 2, o.y - h + 26, w, h); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' } return }
            if (o.bz !== undefined && IM.bz) { c.imageSmoothingEnabled = false; const w = IM.bz.width, h = IM.bz.height; c.drawImage(IM.bz, o.x - w / 2, o.y - h + 16, w, h); return }
            if (o.pil !== undefined) { // 月石柱
                c.fillStyle = '#2a2530'; c.fillRect(o.x - 20, o.y - 120, 40, 124); c.fillStyle = '#4a4458'; c.fillRect(o.x - 20, o.y - 120, 12, 124); c.fillStyle = '#8fb8ff'; c.globalAlpha = 0.5 + 0.3 * Math.sin(t * 2 + o.pil); c.fillRect(o.x - 5, o.y - 100, 10, 26); c.fillRect(o.x - 5, o.y - 62, 10, 12); c.globalAlpha = 1; c.fillStyle = '#1a1620'; c.fillRect(o.x - 26, o.y - 6, 52, 12); return
            }
            if (o.bz !== undefined) { // 鎮龍弩
                c.fillStyle = '#3a2a1c'; c.fillRect(o.x - 26, o.y - 12, 52, 16); c.fillStyle = '#6a4a2c'; c.fillRect(o.x - 6, o.y - 58, 12, 50); c.strokeStyle = '#c9b48a'; c.lineWidth = 5; c.beginPath(); c.arc(o.x, o.y - 52, 34, Math.PI * 1.1, Math.PI * 1.9); c.stroke(); c.strokeStyle = '#e8e0d0'; c.lineWidth = 2; c.beginPath(); c.moveTo(o.x - 32, o.y - 62); c.lineTo(o.x, o.y - 40); c.lineTo(o.x + 32, o.y - 62); c.stroke(); return
            }
            const hidden = B.cin && B.cin.u > 0.1 && B.cin.u < 0.86
            if (o.lod === 1) { // 簡化的身影（不多載圖頁、不畫名字）：mateLite 畫對方自己的職業
                E.mateLite(o)
                if (o.down) { c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('倒地', o.x, o.y - 70); c.fillStyle = '#ff9a7a'; c.fillText('倒地', o.x, o.y - 70) }
                return
            }
            const spr = E.sprOf(o.cls, o.skin); let act, frm
            if (o.down) { act = 'death'; const n = E.nfOf(spr, 'death'); frm = Math.min(n - 1, Math.floor(o.dt / 0.9 * n)) }
            else if (o.atk && !hold()) { act = o.moving && E.nfOf(spr, 'runatk') ? 'runatk' : 'attack'; const n = E.nfOf(spr, act); frm = Math.floor(o.at * n / 0.3) % n }
            else { act = o.moving ? 'walk' : 'idle'; const n = E.nfOf(spr, act); frm = Math.floor(o.at * (o.moving ? 10 * n / 6 : n * 1.25)) % n }
            if (o.cast > 0 && !B.low) { c.globalCompositeOperation = 'lighter'; const col = (E.CLASSES[o.cls] || {}).c || '#fff', r = 30 + (1.2 - o.cast) * 70; c.strokeStyle = col; c.globalAlpha = clamp(o.cast, 0, 1) * 0.8; c.lineWidth = 5; c.beginPath(); c.ellipse(o.x, o.y - 6, r, r * 0.6, 0, 0, TAU); c.stroke(); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
            E.dyeSet(o.skin ? 0 : o.dy); E.drawSpr(spr, act, o.dir, frm, o.x, o.y); E.dyeSet(0)
            if (o.down) { // 倒地：救援進度圈（伺服器的進度）
                c.strokeStyle = '#000a'; c.lineWidth = 6; c.beginPath(); c.arc(o.x, o.y - 66, 12, 0, TAU); c.stroke(); c.strokeStyle = '#8fe08a'; c.lineWidth = 4; c.beginPath(); c.arc(o.x, o.y - 66, 12, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(o.hp / 100, 0, 1)); c.stroke() // v3：圈＝自動復活的倒數（伺服器的進度）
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
                else if (S.st === ST.FIGHT) info = (S.m === 'a' ? `升空中：鎮龍弩 ${S.bz ? S.bz.filter((v) => v >= 100).length : 0} / ${S.bk || 4}` + (S.bw > 0 ? `　剩 ${Math.ceil(S.bw)} 秒` : '') : S.m === 'c' ? '古龍墜地！龍首弱點 ×1.5' : S.m === 'j' ? '血月審判' : S.m === 'k' ? '滅世龍焰・龍焰對抗' : S.m === 's' ? '護鱗碎裂！龍首弱點 ×1.5' : S.m === 'r' ? '古龍回到崖邊……' : S.m === 'w' ? `古龍正在癒合・第 ${B.wv ? B.wv[0] + 1 : 2} 次討伐 ${Math.max(0, Math.ceil(B.restEnd - B.t))} 秒後開始` : ['', '第一階段・降臨', '第二階段・升空', '第三階段・狂月'][S.ph]) + (B.wv && S.m !== 'w' ? `　・　第 ${B.wv[0]} 次討伐` : '') + `　・　${n} 人` + (S.m !== 'w' && waveLeft() < 60 ? '　⚠ 古龍快要退回崖邊了' : '')
                else info = S.st === ST.WIN ? '討伐成功' : '古龍離去'
                if (S.st === ST.FIGHT && S.wk) { const w = S.wk[0]; if (S.rs) info = `月石共鳴・剩 ${Math.ceil(S.rs[1])} 秒`; else if (S.m === 'a') info += '・血月護鱗'; else if (S.m === 'g') info += S.gt ? '・護鱗擋住了：先破解機制' : w >= 0 ? '・弱點：' + D.PN[w] : '・弱點轉移中' }
            }
            if (!c || !c.online) info = '⚠ 連線中斷，正在重新連線…'; else if (S && performance.now() - B.lastS > 4000 && !B.ended) info = '⚠ 戰場訊號中斷，等待恢復…'
            const el = $('#raidInfo'); if (el.textContent !== info) el.textContent = info
            if (S && S.st === ST.FIGHT && G.boss) { const nm = '血月古龍' + (S.ht > 0 ? '・心臟顯露' : S.wk && S.wk[0] < 0 && S.m !== 'w' && S.m !== 'r' ? '・血月護鱗' : ''); if ($('#bossname').textContent !== nm) $('#bossname').textContent = nm }
        }
        function menu() { if (!B) return; if (B.shown) return; if (confirm(B.ended ? '返回村莊？' : '離開血月降臨？\n離開後可以在進場時間內從裂隙回來；已經累積的貢獻會保留。')) E.enterTown(true) }

        // 狀態列（BUFF 左、DEBUFF 右）：藥水霜化與血月侵蝕是兩個獨立的狀態
        if (window.OL_ST) {
            window.OL_ST.add({ key: 'wb_frost', kind: 'debuff', name: '藥水霜化', g: '霜', c: '#9fe6ff', pri: 60, desc: '古龍的藥水霜化術：這一場討伐無法使用回復藥水（自動喝水也不會喝）。倒地、復活、重新連線、淨化都不會解除；離開戰場才恢復，藥水不會被消耗。職業技能的治療、回復、吸血照常。', read: () => !!B && !B.ended && !!E.G && E.G.wbFrost === 2 })
            window.OL_ST.add({ key: 'wb_erode', kind: 'debuff', name: '血月侵蝕', g: '蝕', c: '#ff5a4a', pri: 95, desc: '沒躲開古龍的重招就累積一層，疊滿立刻倒地（不看生命、防禦與治療）；每一層讓受到的治療再少一些。全隊破解合作機制消掉一層，倒地後歸零。打錯弱點不會累積。', read: () => (B && !B.ended && B.er > 0 ? { n: B.er, max: D.ER, warn: B.er >= D.ER - 1 } : 0) })
        }
        dom()
        const api = { W, get B() { return B }, bgmTown, recent: () => Date.now() - (W.endAt || 0) < 900000, sched, phase, omen, poll, pre, setup, town, stop, townTick, townDraw, enter, card, msg, tick, ent, move, hit, hold, under, over, list, mate, souls, top, ground, clock, key, menu, quit: menu, draw, art, rooted, tapKey, dbg: { IM, ART, dragon, take, applyEv, E } }
        // 黑化聖誕老人的戰場：這些掛點在它的場次裡改由 src/xmasboss.js 處理（古龍的場次原樣不動）
        if (XM) { api.xm = XM; for (const k of ['setup', 'msg', 'tick', 'ent', 'move', 'hit', 'hold', 'under', 'over', 'list', 'mate', 'souls', 'top', 'ground', 'clock', 'key', 'menu', 'quit', 'draw']) { const f = api[k]; api[k] = function () { return XM.on(k) ? XM[k].apply(null, arguments) : f.apply(null, arguments) } } }
        return api
    }
})()
