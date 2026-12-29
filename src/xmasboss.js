// OLDLAND Survivors — 聖誕節限定世界 BOSS「黑化聖誕老人——煤心・尼古拉斯」：用戶端（戰場「平安夜・永夜雪原」）。
// 架構和血月古龍相同（伺服器模擬 tools/worldboss/xmas-sim.mjs 每秒 8 份簽章快照；這裡只送自己的狀態與累計傷害），
// 由 src/wb.js 依場次的 boss 欄位分流到這裡：村莊的預告與入口換成聖誕主題，進場後整個戰場（場景、BOSS、招式、演出、結算）都是這個檔案。
// 招式的形狀定義在 src/xmasdef.js（伺服器、測試、這裡共用同一份）。素材在 assets/v2/xb/（進場前才下載）。
// 戰鬥中不呼叫資料庫：進場一次（wb_join）；獎勵由伺服器在結算時直接發（聖誕寵物箱與聖誕點數，不需要領取）。
; (function () {
    'use strict'
    window.OLXmasBoss = function (E, K) {
        const DEF = window.OL_WBDEF, XD = window.OL_XMASDEF; if (!DEF || !XD) return null
        const { D, ed, macKey, mac, chainStep, packIn, dir8 } = DEF, { X, shapes, inShape } = XD, ST = D.ST, YS = D.YS, $ = E.$, clamp = E.clamp, TAU = Math.PI * 2, tdec = new TextDecoder()
        const lerp = (a, b, k) => a + (b - a) * k, smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x) }, fr = (x) => x - Math.floor(x), hsh = (i) => fr(Math.sin(i * 127.1 + 3.7) * 43758.5453)
        const W = K.W, now = K.now, RIFT = K.RIFT; K.omen = K.omen || (() => 0)
        const NAME = '煤心・尼古拉斯', PHN = ['', '第一階段・壞孩子名單', '第二階段・平安夜的鐘聲', '第三階段・永夜煤心'], TITLE = { dmg: '破煤者', mech: '敲鐘人', res: '拆禮物的人', last: '最後一擊' }
        const PTS = { win: [0, 150, 250, 350], fail: [0, 50, 80, 120] } // 聖誕點數（和資料庫的結算相同；只用來顯示）
        const WHY = Object.assign({}, K.WHY, { off: '永夜雪原目前沒有開放。', none: '入口已經關閉了。', early: '入口還沒有打開。', wait: '入口正在成形，請稍等幾秒再進入。', cv: '活動已經更新了，請重新整理頁面後再進場。' })
        let ZF = 0.76, B = null, BX = X.HOME[0], BY = X.HOME[1]

        // ───────────────────────── 美術與聲音（進場前才下載） ─────────────────────────
        const ACTS = ['idle', 'walk', 'slam', 'sweep', 'throw', 'cast', 'stun'], OBJ = ['bell', 'gate', 'gift', 'ice', 'lamp', 'mach', 'pile', 'santa', 'sleigh', 'tree']
        const FXK = ['boom', 'slam', 'scorch', 'meteor', 'gfire'] // 通用的爆炸、塵土、焦痕沿用世界 BOSS 的特效圖
        const SND = ['xb-bell', 'xb-sleigh', 'xb-laugh', 'xb-gift', 'xb-freeze', 'xb-thaw', 'xb-chain', 'xb-slam', 'xb-storm', 'xb-purify']
        const IM = {}; let artReq = null, XM = null, FXM = null
        const aV = () => ((document.querySelector('script[src*="xmasboss.js?v="]') || {}).src || '').split('?v=')[1] || ''
        const img = (dir, f, k) => new Promise((ok) => { const im = new Image(); im.onload = () => { IM[k] = im; ok(true) }; im.onerror = () => ok(false); const v = aV(); im.src = 'assets/v2/' + dir + '/' + f + '.png' + (v ? '?v=' + v : '') })
        function art() {
            if (artReq) return artReq
            const v = aV(), q = v ? '?v=' + v : ''
            const m1 = XM ? Promise.resolve(true) : fetch('assets/v2/xb/xb.json' + q).then((r) => r.json()).then((j) => { XM = j; return true }, () => false)
            const m2 = FXM ? Promise.resolve(true) : fetch('assets/v2/wb/fx.json' + q).then((r) => r.json()).then((j) => { FXM = j; return true }, () => false)
            if (E.sfxLoad) E.sfxLoad(SND)
            artReq = Promise.all([m1, m2].concat(ACTS.map((a) => img('xb', 'xb_' + a, 'a_' + a)), OBJ.map((o) => img('xb', 'ob_' + o, o)), FXK.map((k) => img('wb', 'fx_' + k, 'fx_' + k)))).then((a) => { const all = a.every(Boolean); if (!all) artReq = null; return all })
            return artReq
        }

        // ───────────────────────── 村莊：預告、入口 ─────────────────────────
        const is = () => { const s = K.sched(); return !!(s && s.boss === 'xmas') }
        function chipHtml(p, s) { return p === 'open' ? '🎄 黑化聖誕老人來襲<b>前往廣場</b>' : p === 'shut' ? '🎄 黑化聖誕老人<b>討伐進行中</b>' : `🎄 黑化聖誕老人<b>${K.fmtLeft(s.t0 - now())}</b>` }
        function card() {
            const s = K.sched(); if (!s) return
            K.closeCard(); art()
            const w = document.createElement('div'); w.id = 'wbCard'
            w.innerHTML = `<div class="wbc" style="border-color:#3d5a8a;background:radial-gradient(circle at 50% 22%,#22385c,#070b14 72%);box-shadow:0 0 50px #5a8adc66"><button class="x" data-a="x" aria-label="關閉">✕</button><canvas width="300" height="230"></canvas><h2 style="color:#ffe9c8;text-shadow:0 0 14px #ff5a2a;letter-spacing:4px">黑化聖誕老人</h2><div class="cd" style="text-shadow:0 0 12px #6aa8ff"></div><p class="d" style="color:#cfdcf0"></p>
<div class="row"><button class="go" data-a="go">前往入口</button><button data-a="x">知道了</button></div></div>`
            document.body.appendChild(w); W.cardOpen = true
            w.addEventListener('click', (e) => { if (e.target === w) return K.closeCard(); const a = e.target.closest('[data-a]'); if (!a) return; if (a.dataset.a === 'go') W.point = true; K.closeCard() })
            const cv = w.querySelector('canvas'), c = cv.getContext('2d')
            const draw = () => {
                if (!w.isConnected) return; requestAnimationFrame(draw)
                const t = performance.now() / 1000, s2 = K.sched(), p = K.phase(); c.clearRect(0, 0, 300, 230)
                const g = c.createRadialGradient(150, 110, 10, 150, 110, 120); g.addColorStop(0, 'rgba(255,150,70,0.55)'); g.addColorStop(0.5, 'rgba(60,90,150,0.35)'); g.addColorStop(1, 'rgba(10,20,40,0)'); c.fillStyle = g; c.fillRect(0, 0, 300, 230)
                c.imageSmoothingEnabled = false
                if (!spr(c, 'idle', 0, Math.floor(t * 6) % 8, 150, 212, 1)) { c.font = '90px serif'; c.textAlign = 'center'; c.fillText('🎅', 150, 150) }
                for (let i = 0; i < 26; i++) { const u = fr(t * (0.12 + hsh(i) * 0.1) + hsh(i + 9)); c.fillStyle = i % 3 ? 'rgba(10,10,16,0.8)' : 'rgba(235,240,255,0.8)'; c.fillRect(fr(hsh(i + 3) + Math.sin(t * 0.4 + i) * 0.03) * 300, u * 240 - 6, 3, 3) }
                const cd = w.querySelector('.cd'), d = w.querySelector('.d'); if (!s2) return
                const tx = p === 'open' ? '入口已開啟' : p === 'shut' ? '討伐進行中' : K.fmtLeft(s2.t0 - now()); if (cd.textContent !== tx) cd.textContent = tx
                const I = W.info, dx = p === 'open' ? '村莊廣場的雪變黑了。走進永夜雪原，和所有冒險者一起敲響平安夜的鐘，淨化被煤心吞沒的聖誕老人。' : p === 'shut' ? '這一場已經不能再加入了。' : '全服的心意點亮了聖誕樹，也驚動了被煤心吞沒的聖誕老人。他會乘著黑雪橇降臨永夜雪原——入口會在村莊廣場打開，所有冒險者一起討伐。' + (I && I.can === false ? '（要先通關「哥布林之夜・普通」）' : '')
                if (d.textContent !== dx) d.textContent = dx
            }
            draw()
        }
        const MARKS = [[600, '永夜正在逼近——10 分鐘後，黑化聖誕老人將降臨永夜雪原。'], [300, '雪變黑了……5 分鐘後，永夜雪原的入口將在村莊廣場開啟。'], [0, '永夜雪原的入口已在村莊廣場開啟！走進去，和所有冒險者一起淨化黑化聖誕老人。']]
        function marks(s) {
            const t = now()
            for (const [sec, tx] of MARKS) {
                const at = s.t0 - sec * 1000, k = 'x' + s.t0 + ':' + sec
                if (sec > s.pre || W.said[k] || t < at || t > at + 60000) continue
                W.said[k] = 1
                E.chatLine('sys', '', '🎄 ' + tx)
                E.banner('🎄 ' + (sec === 0 ? '永夜雪原的入口已開啟' : `黑化聖誕老人・${sec / 60} 分鐘後`)); E.tone(1175, 0.5, 'triangle', 0.05); E.tone(98, 1.4, 'sawtooth', 0.06, -30, 0.2)
            }
        }
        const RY0 = RIFT.y // 入口往南挪一點：大聖誕樹（噴泉的位置）的互動範圍之外，兩個按鈕才不會疊在一起
        function townTick(on) { RIFT.y = on ? RY0 + 80 : RY0; const el = $('#wbEnter'); if (!el) return; const tx = on ? '進入永夜雪原' : '進入血月裂隙'; if (el.textContent !== tx) { el.textContent = tx; el.style.background = on ? 'linear-gradient(#27477a,#0c1830)' : ''; el.style.borderColor = on ? '#9cc4ff' : ''; el.style.boxShadow = on ? '0 0 22px #5a9cff88' : '' } }
        // 村莊的畫面：永夜（天色變冷變暗）、黑雪、廣場上的入口（被煤灰染黑的雪地漩渦）
        function townDraw(L, Tp, vw, vh, t) {
            const k = K.omen(), c = E.ctx; if (k <= 0) return
            c.save()
            c.globalCompositeOperation = 'multiply'; c.fillStyle = `rgb(${255 - 105 * k | 0},${255 - 80 * k | 0},${255 - 30 * k | 0})`; c.fillRect(L, Tp, vw, vh)
            c.globalCompositeOperation = 'source-over'
            for (let i = 0; i < 34; i++) { const u = fr(t * (0.05 + hsh(i) * 0.04) + hsh(i + 9)), x = L + fr(hsh(i + 3) + t * 0.01 + Math.sin(t * 0.5 + i) * 0.01) * vw, y = Tp + u * (vh + 40) - 20; c.fillStyle = i % 4 ? `rgba(8,8,14,${0.75 * k})` : `rgba(255,140,60,${0.5 * k})`; c.fillRect(x, y, i % 4 ? 4 : 3, i % 4 ? 4 : 3) }
            const p = K.phase(), s = K.sched()
            const rk = p === 'open' ? 1 : p === 'pre' && s ? clamp(1 - (s.t0 - now()) / 300000, 0, 1) * 0.6 : 0
            if (rk > 0) {
                const x = RIFT.x, y = RIFT.y
                c.save(); c.translate(x, y); c.scale(1, 0.5)
                let g = c.createRadialGradient(0, 0, 6, 0, 0, 96 * rk + 10); g.addColorStop(0, `rgba(4,4,8,${0.95 * rk})`); g.addColorStop(0.6, `rgba(14,16,26,${0.8 * rk})`); g.addColorStop(1, 'rgba(10,12,20,0)'); c.fillStyle = g; c.beginPath(); c.arc(0, 0, 110, 0, TAU); c.fill()
                if (p === 'open') {
                    c.strokeStyle = 'rgba(150,200,255,0.85)'; c.lineWidth = 3; c.setLineDash([14, 10]); c.lineDashOffset = -t * 36; c.beginPath(); c.arc(0, 0, 64, 0, TAU); c.stroke(); c.setLineDash([])
                    c.strokeStyle = `rgba(255,150,70,${0.5 + 0.25 * Math.sin(t * 3)})`; c.lineWidth = 2; for (let i = 0; i < 3; i++) { c.beginPath(); c.arc(0, 0, 22 + i * 13, t * (1.5 - i * 0.3) + i * 2, t * (1.5 - i * 0.3) + i * 2 + 2.2); c.stroke() }
                }
                c.restore()
                if (p === 'open') {
                    for (let i = 0; i < 20; i++) { const u = fr(t * 0.5 + hsh(i)), a = hsh(i + 5) * TAU + t * 0.8, r = 56 * (1 - u * 0.6); c.fillStyle = i % 3 ? `rgba(10,10,16,${0.9 * (1 - u)})` : `rgba(210,230,255,${0.9 * (1 - u)})`; c.fillRect(x + Math.cos(a) * r, y + Math.sin(a) * r * 0.5 - u * 110, 4, 4) }
                    c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('永夜雪原', x, y - 66); c.fillStyle = '#cfe4ff'; c.fillText('永夜雪原', x, y - 66)
                }
            }
            if (W.point && (p === 'open' || p === 'pre')) { const T = E.town.p, dx = RIFT.x - T.x, dy = RIFT.y - T.y, d = Math.hypot(dx, dy); if (d > 150) { const a = Math.atan2(dy, dx), x = T.x + Math.cos(a) * 74, y = T.y - 20 + Math.sin(a) * 60; c.save(); c.translate(x, y); c.rotate(a); c.fillStyle = `rgba(150,200,255,${0.7 + 0.3 * Math.sin(t * 6)})`; c.beginPath(); c.moveTo(18, 0); c.lineTo(-8, -11); c.lineTo(-2, 0); c.lineTo(-8, 11); c.closePath(); c.fill(); c.restore() } }
            c.restore()
        }
        function enter() {
            if (W.joinBusy || B || !E.acct()) return
            W.joinBusy = true; E.show('#wbEnter', false); E.show('#wbSoul', false); E.banner('踏入永夜雪原…')
            const t0 = Date.now(), hg = E.heroG(E.sprOf(E.myCls(), E.mySkin()))
            Promise.all([E.wbJoin ? E.wbJoin(!!W.noSoul) : E.rpc('wb_join'), art(), E.loadSet(E.wbSet()), hg ? E.need([hg]) : true]).then(([r, ok, a1, a2]) => { // 戰場借用第一個副本當底（wbGo → startGame(0, 0)），它的素材包沒載好時 startGame 會直接返回——和古龍一樣先載好
                ok = ok && a1 && a2; W.joinBusy = false
                if (!r || !r.ok) { E.banner(WHY[(r && r.reason) || 'net'] || WHY.net); K.poll(true); W.near = false; return }
                if (!ok) { E.banner('素材沒有下載完成，請確認連線後再進入一次'); W.near = false; return }
                if (r.now) W.skew = r.now + (Date.now() - t0) / 2 - Date.now()
                r.xm = 1; W.next = r
                if (!E.wbGo()) { W.next = null; E.banner('現在無法進入，請再試一次'); W.near = false }
            }, () => { W.joinBusy = false; W.near = false; E.banner(WHY.net) })
        }

        // ───────────────────────── 戰場 ─────────────────────────
        const on = (k) => (k === 'setup' ? !!(W.next && W.next.xm) : !!B)
        function setup() {
            const G = E.G, J = W.next; W.next = null; css()
            G.raid = true; G.wb = true; G.pk = 0; G.gk = null; ZF = E.H < 520 ? 0.86 : 0.76
            G.dg = Object.assign({}, G.dg, { name: '平安夜・永夜雪原', ground: 'wb-none', props: [], floor: null, raid: true })
            G.df = Object.assign({}, G.df, { bg: '#04060c', decal: null })
            B = {
                id: J.id, me: J.slot | 0, K: macKey(J.key), inT: 'r/' + J.tin + '/p', outT: 'r/' + J.tout + '/s', kq: 0, key: J.anchor, buf: new Map(), bad: 0, late: 0,
                t0: J.t0, gather: J.gather, intro: J.intro, limit: 900, S: null, lastS: 0, t: -(J.gather + J.intro) + (now() - J.t0) / 1000, st: ST.GATHER, evMax: 0,
                sq: 0, ep: (Math.random() * 1e9) | 0, dc: [0, 0, 0, 0, 0], kc: 0, cast: 0, pubT: 0, camp: false, dnT: 0,
                mates: new Map(), names: new Map(), near: [], obo: [], lodT: 0, ent: null, lvInit: false, tipT: 0, hudT: 0,
                bx: X.HOME[0], by: X.HOME[1], bd: 0, ba: 0, baT: 0, bdur: 1, btx: X.HOME[0], bty: X.HOME[1],
                pose: { z: 0, act: 'idle', f: 0, dir: 0, alpha: 1, white: 0 }, imp: null, gifts: [], sleds: [], rings: [], vfx: [], gfx: [], marks: null, wrap: null, storm: null, fz: null, rung: [0, 0, 0, 0], bellT: [0, 0, 0, 0],
                tr: null, cin: null, ended: null, res: null, shown: false, lastT: 0, groundCv: null, flash: 0, gold: 0, low: 0, ftA: 1 / 60, lowT: 0, kb: null, wreck: false, q: []
            }
            BX = B.bx; BY = B.by
            G.p.x = X.CAMP[0] + (hsh(B.me) - 0.5) * 420; G.p.y = X.CAMP[1] - 30 + hsh(B.me + 7) * 60; G.p.dir = 4
            ground0()
            const c = E.net(); if (c) c.sub('r/' + J.tout + '/#')
            E.show('#raidHud', true); E.show('#raidCards', false); E.show('#raidMenu', false); $('#raidTip').textContent = ''; $('#raidDn').textContent = ''; $('#raidTeam').innerHTML = ''; $('#raidCd').textContent = ''; $('#raidCd').className = ''
            E.setZK(ZF)
            if (J.tf && E.nfBegin) E.nfBegin(J.tf, B.t > 0) // 魂魄入體：和古龍同一套（伺服器已經登記並扣了招魂幡；戰鬥已經開始才進來的不演儀式）
            E.playBgm('xb'); E.banner('永夜雪原・營火')
            if (!J.tf && J.tfw && E.soulWhy) tip('魂魄沒有入體：' + E.soulWhy(J.tfw), 6)
            K.closeCard(); E.show('#wbChip', false)
        }
        function stop() {
            if (!B) return
            const c = E.net(); if (c) c.unsub('r/' + B.outT.slice(2, -2) + '/#')
            E.setZK(1); const G = E.G; if (G) G.camO = null
            const rt = $('#raidTip'); if (rt) { rt.style.top = ''; rt.style.fontSize = ''; rt.style.width = '' }
            B = null
            const r = $('#xbRes'); if (r) r.remove()
        }
        let cssOk = false
        function css() {
            if (cssOk) return; cssOk = true
            const st = document.createElement('style')
            st.textContent = `#xbRes{position:fixed;inset:0;z-index:58;display:flex;align-items:center;justify-content:center;background:#000a}
#xbRes .wbc{width:min(94vw,500px);max-height:92vh;overflow:auto;padding:18px;border-radius:12px;border:1px solid #4a6a9a;background:linear-gradient(#14233c,#070b14);color:#e6eefc;text-align:center}
#xbRes h2{margin:0 0 4px;font-size:28px;letter-spacing:6px}#xbRes h2.win{color:#ffe08a;text-shadow:0 0 16px #ffb04a}#xbRes h2.fail{color:#9fb0c8}
#xbRes .tier{font:bold 22px inherit;margin:8px 0 2px;color:#fff}#xbRes .tt{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:10px 0;font-size:13.5px}#xbRes .tt div{padding:6px;border-radius:6px;background:#1a2c4a}#xbRes .tt b{display:block;color:#9cc4ff;font-size:12px}
#xbRes .gift{margin:10px 0;padding:10px;border-radius:8px;border:1px solid #d9a441;background:radial-gradient(#5a3a10,#1c1206);color:#ffe9b8;font:bold 18px inherit;box-shadow:0 0 16px #ffb04a55}#xbRes .gift small{display:block;font:12.5px inherit;opacity:.85;margin-top:3px}
#xbRes .note{font-size:12.5px;color:#9fb0c8;margin-top:6px}
#xbRes button{margin-top:12px;min-height:48px;min-width:200px;border-radius:8px;border:1px solid #9cc4ff;background:linear-gradient(#2f5a9a,#17305a);color:#fff;font:bold 16px inherit;cursor:pointer}
@media (max-height:420px){#xbRes .wbc{padding:10px}#xbRes h2{font-size:21px}#xbRes .tier{font-size:17px;margin:4px 0}#xbRes .tt{margin:5px 0;gap:4px;grid-template-columns:repeat(4,1fr)}#xbRes .gift{margin:5px 0;padding:6px;font-size:15px}#xbRes button{margin-top:6px;min-height:44px}}`
            document.head.appendChild(st)
            const cp = $('#wbCamp'); if (cp) cp.addEventListener('click', () => { if (B) { B.camp = true; E.show('#wbCamp', false) } })
        }
        // 地面：永夜的雪原（進場時畫一次）。中央是崩壞的禮物工坊前的石砌廣場，北邊是工坊大門，輸送帶的軌道從大門延伸出來
        const GW = 1100, GH = 820, GK = X.R / 470
        function ground0() {
            const cv = document.createElement('canvas'); cv.width = GW; cv.height = GH; const c = cv.getContext('2d')
            c.fillStyle = '#04060c'; c.fillRect(0, 0, GW, GH)
            c.save(); c.translate(GW / 2, GH / 2); c.scale(1, YS)
            for (let i = 0; i < 6; i++) { const r = 470 + 13 * (6 - i); c.fillStyle = `rgb(${14 + i * 5},${20 + i * 7},${36 + i * 10})`; c.beginPath(); c.arc(0, -6 - i * 3, r, 0, TAU); c.fill() } // 外圍的雪堤
            let g = c.createRadialGradient(0, -40, 40, 0, 0, 470); g.addColorStop(0, '#8fa3c4'); g.addColorStop(0.5, '#7389ad'); g.addColorStop(0.88, '#4f6288'); g.addColorStop(1, '#2c3a5a')
            c.fillStyle = g; c.beginPath(); c.arc(0, 0, 470, 0, TAU); c.fill(); c.save(); c.clip()
            for (let i = 0; i < 1100; i++) { const a = hsh(i) * TAU, r = Math.sqrt(hsh(i + 1)) * 465, s = 3 + hsh(i + 2) * 11; c.fillStyle = hsh(i + 4) < 0.45 ? 'rgba(20,30,60,0.10)' : 'rgba(235,242,255,0.10)'; c.fillRect(Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r), Math.ceil(s), Math.ceil(s * 0.6)) }
            // 結冰的地面（淺藍、有反光）
            for (let i = 0; i < 9; i++) { const a = hsh(i + 200) * TAU, r = 120 + hsh(i + 201) * 300, x = Math.cos(a) * r, y = Math.sin(a) * r, s = 34 + hsh(i + 202) * 46; const gg = c.createRadialGradient(x, y, 4, x, y, s); gg.addColorStop(0, 'rgba(190,225,250,0.35)'); gg.addColorStop(0.8, 'rgba(150,200,240,0.16)'); gg.addColorStop(1, 'rgba(150,200,240,0)'); c.fillStyle = gg; c.beginPath(); c.ellipse(x, y, s * 1.4, s, hsh(i) * 3, 0, TAU); c.fill(); c.strokeStyle = 'rgba(240,250,255,0.25)'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x - s * 0.6, y - s * 0.2); c.lineTo(x + s * 0.2, y + s * 0.1); c.stroke() }
            // 輸送帶的軌道：從北邊的工坊大門到中央廣場
            c.fillStyle = 'rgba(30,26,30,0.75)'; c.fillRect(-34, -470, 68, 330); c.fillStyle = 'rgba(70,60,56,0.8)'; c.fillRect(-34, -470, 6, 330); c.fillRect(28, -470, 6, 330)
            for (let i = 0; i < 16; i++) { c.fillStyle = 'rgba(10,8,10,0.6)'; c.fillRect(-28, -466 + i * 21, 56, 4) }
            // 中央的石砌廣場：一圈一圈的石板，中間是被煤灰燒黑的雪花紋
            const hy = X.HOME[1] / YS / GK
            for (let ring = 0; ring < 4; ring++) { const r0 = 40 + ring * 34, n = 8 + ring * 5; for (let i = 0; i < n; i++) { const a0 = i / n * TAU + ring * 0.2, a1 = a0 + TAU / n - 0.035; c.fillStyle = `rgba(${84 + hsh(i + ring * 31) * 24 | 0},${92 + hsh(i + ring * 17) * 22 | 0},${112 + hsh(i + ring * 7) * 22 | 0},0.9)`; c.beginPath(); c.arc(0, hy, r0 + 31, a0, a1); c.arc(0, hy, r0, a1, a0, true); c.closePath(); c.fill() } }
            c.fillStyle = 'rgba(96,104,124,0.95)'; c.beginPath(); c.arc(0, hy, 38, 0, TAU); c.fill()
            c.strokeStyle = 'rgba(14,12,16,0.8)'; c.lineWidth = 5; c.lineCap = 'round'
            for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; c.beginPath(); c.moveTo(0, hy); c.lineTo(Math.cos(a) * 150, hy + Math.sin(a) * 150); c.stroke(); for (const q of [0.45, 0.72]) for (const sd of [-1, 1]) { c.beginPath(); c.moveTo(Math.cos(a) * 150 * q, hy + Math.sin(a) * 150 * q); c.lineTo(Math.cos(a) * 150 * q + Math.cos(a + sd * 0.9) * 30, hy + Math.sin(a) * 150 * q + Math.sin(a + sd * 0.9) * 30); c.stroke() } }
            // 煤灰與焦痕（黑雪橇來過的痕跡）、兩道雪橇的滑痕
            for (let i = 0; i < 14; i++) { const a = hsh(i + 120) * TAU, r = 60 + hsh(i + 121) * 380, x = Math.cos(a) * r, y = Math.sin(a) * r, s = 26 + hsh(i + 122) * 50; const gg = c.createRadialGradient(x, y, 3, x, y, s); gg.addColorStop(0, 'rgba(8,8,12,0.5)'); gg.addColorStop(0.7, 'rgba(14,14,22,0.22)'); gg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = gg; c.beginPath(); c.arc(x, y, s, 0, TAU); c.fill() }
            c.strokeStyle = 'rgba(30,40,70,0.35)'; c.lineWidth = 5; for (const o of [-9, 9]) { c.beginPath(); c.moveTo(-460, 240 + o); c.bezierCurveTo(-200, 300 + o, 60, 200 + o, 120, hy + 60 + o); c.stroke() }
            // 腳印
            c.fillStyle = 'rgba(40,54,90,0.3)'; for (let i = 0; i < 60; i++) { const a = hsh(i + 400) * TAU, r = 200 + hsh(i + 401) * 250; c.beginPath(); c.ellipse(Math.cos(a) * r, Math.sin(a) * r, 5, 3, a, 0, TAU); c.fill() }
            c.restore()
            c.strokeStyle = 'rgba(0,0,0,0.5)'; c.lineWidth = 12; c.beginPath(); c.arc(0, 0, 463, 0, TAU); c.stroke()
            c.strokeStyle = 'rgba(220,235,255,0.35)'; c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 470, 0.15, Math.PI - 0.15); c.stroke()
            for (let i = 0; i < 64; i++) { const a = i / 64 * TAU + hsh(i + 700) * 0.05, r = 472 + hsh(i + 701) * 14; c.fillStyle = hsh(i + 702) < 0.5 ? '#aebcd6' : '#7f92b6'; c.beginPath(); c.arc(Math.cos(a) * r, Math.sin(a) * r, 9 + hsh(i + 703) * 13, 0, TAU); c.fill() } // 邊緣的雪堆
            c.restore()
            B.groundCv = cv
        }
        const tip = (t, sec) => { B.tipT = sec || 3; const el = $('#raidTip'); const lo = innerHeight < 420; el.style.top = lo ? '42%' : '36%'; el.style.fontSize = lo ? '15px' : ''; el.style.width = 'max-content'; el.textContent = t; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }

        // ── 收快照：金鑰鏈驗章（規則見 src/wbdef.js，和血月古龍完全相同）
        function msg(sub, bytes) {
            if (!B) return false
            if (sub !== B.outT) return sub.startsWith(B.outT.slice(0, -1))
            if (bytes.length > 32768 || bytes.length < 60) return true
            const s = tdec.decode(bytes), m = s.slice(0, 16), prev = s.slice(16, 48), json = s.slice(48), qm = /^\{"q":(\d+)/.exec(json)
            if (!qm || !/^[0-9a-f]{32}$/.test(prev)) { B.bad++; return true }
            const q = +qm[1]
            if (q <= B.kq) { B.late++; return true }
            if (q - 1 > B.kq) {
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
            if (S.ro) for (const r of S.ro) B.names.set(r[0], { n: String(r[1] || '勇者').slice(0, 20), c: E.CLASSES[r[2]] ? r[2] : 'knight', sk: String(r[3] || '').split('#')[0] === 'royal' ? 'royal' : '', dy: Math.min(255, Math.max(0, String(r[3] || '').split('#')[1] | 0)), so: String(r[3] || '').split('#')[2] || '' }) // skin#配色代碼（角色染色，伺服器在 wb_join 帶出）
            const pl = S.pl, tnow = performance.now()
            for (let i = 0; i + 4 < pl.length; i += 5) {
                const s = pl[i], f = pl[i + 3]
                if (s === B.me) { B.meSrv = { dead: !!(f & 32), away: !!(f & 64), fz: !!(f & 128), v: pl[i + 4] }; continue }
                let m = B.mates.get(s)
                if (!m) { m = { k: 7, s, x: pl[i + 1], y: pl[i + 2], tx: 0, ty: 0, dir: 4, moving: false, atk: false, down: false, hp: 100, at: hsh(s) * 3, dt: 0, d2: 0, lod: 2, nm: false, seen: 0, cast: 0 }; B.mates.set(s, m) }
                m.tx = pl[i + 1]; m.ty = pl[i + 2]; m.dir = f & 7; m.moving = !!(f & 8); m.atk = !!(f & 16); m.down = !!(f & 32); m.away = !!(f & 64); m.fz = !!(f & 128); m.hp = pl[i + 4]; m.seen = tnow
            }
            if (S.b) {
                const b = S.b; B.btx = b[0]; B.bty = b[1]; B.bd = b[2] & 7
                if (b[3] !== B.ba || b[4] + 0.3 < B.baT) { B.ba = b[3]; B.baT = b[4]; B.bdur = b[5] || 1 } else if (Math.abs(b[4] - B.baT) > 0.6) B.baT = b[4]
            }
            if (S.res && !B.res) B.res = S.res
            if (S.res && S.res.rw && B.res) B.res.rw = 1
        }
        function pubMe() {
            const c = E.net(); if (!c || !c.online) return
            const p = E.G.p, fl = (p.moving && !B.fz ? 1 : 0) | (p.atkT > 0 && !B.fz ? 2 : 0) | (p.dead ? 4 : 0) | (document.hidden ? 16 : 0) | (B.camp ? 32 : 0)
            const json = JSON.stringify([Math.floor(now()), Math.round(p.x), Math.round(p.y), p.dir, fl, Math.round(clamp(p.hp / p.maxHp, 0, 1) * 100), B.dc.map(Math.round), B.kc, B.cast, B.ep, E.potUsed() || 0])
            c.pub(B.inT, packIn(B.K, B.me, json)); B.cast = 0
        }
        function spawn() {
            const G = E.G, e = E.spawnEnemy('wbdrg', { at: [BX, BY] }); e.pi = 0; e.r = X.BR + 8; e.hp = e.maxHp = 1e9; e.noTouch = true; e.tx = e.x; e.ty = e.y; e.name = NAME; e.tier = 2; e.scale = 1; B.ent = e
            G.boss = e; $('#bossname').textContent = NAME; $('#bossbar').classList.remove('hidden')
        }
        function ent(e) { if (e.tx !== undefined) { e.x = e.tx; e.y = e.ty; e.kx = e.ky = 0 } }
        function push(p, x, y, r) { const dx = p.x - x, dy = (p.y - y) / YS, d = Math.hypot(dx, dy); if (d >= r) return; if (d < 0.01) { p.y = y + r * YS; return } p.x = x + dx / d * r; p.y = y + dy / d * r * YS }
        function move(p) {
            if (!B) return
            if (B.fz) { p.x = B.fz.x; p.y = B.fz.y; return } // 被包成冰封禮物：動不了
            const R0 = X.R - 16, d = Math.hypot(p.x, p.y / YS); if (d > R0) { p.x *= R0 / d; p.y *= R0 / d }
            if (B.st === ST.FIGHT && B.pose.z < 40 && !B.ended) push(p, BX, BY, X.BR + 10)
            for (const o of X.OBS) push(p, o[0], o[1], o[2] + 14)
        }
        function hit(e, dmg, crit, col) {
            const S = B && B.S, G = E.G; if (!S || S.st !== ST.FIGHT || S.hp <= 0 || B.fz) return
            B.dc[0] += dmg
            const k = S.vu ? 2 : 1, shown = Math.max(1, Math.round(dmg * k)); G.dmgDealt += shown
            E.addNum(BX + (Math.random() - 0.5) * 60, BY - 90 - Math.random() * 90 - B.pose.z, crit ? shown + '!' : shown, k > 1 ? '#ffe08a' : crit ? '#ffd04a' : col || '#fff', crit || k > 1)
            E.sfx('hit', 0.3, 0.07)
        }
        const hold = () => !B || B.st !== ST.FIGHT || !!B.ended
        const clock = () => (B ? (B.st === ST.FIGHT ? E.fmtTime(Math.max(0, B.limit - B.t)) : B.st < ST.FIGHT ? E.fmtTime(Math.max(0, -B.t)) : '') : '')
        // 戰力：和血月古龍一樣，出征配置的技能進場時全部就緒（不選卡），戰鬥中不再成長
        const GROW = 19
        function ready() {
            const G = E.G; if (B.lvInit) return; B.lvInit = true
            for (let i = 0; i < GROW && !G.sgMax; i++) { const list = E.rollChoices(); if (!list.length) { G.sgMax = 1; break } G.p.lvl++; let b = 0, bv = -1; list.forEach((ch, j) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = j } }); if (E.cardApply(list[b])) { G.p.maxHp += 3; G.p.hp = Math.min(G.p.maxHp, G.p.hp + 3) } }
            G.lvlQueue = 0; G.sgMax = 1; G.p.hp = 0; G.p.hp = G.p.maxHp /* 進場補滿：先歸零再設定，不算治療（多人戰鬥的治療量是原本的 40%） */
            tip('出征配置的技能已全部就緒——聽到鐘聲的提示，就去敲響平安夜的鐘', 5)
        }
        function key() { }

        // ── 特效
        function fxd(c, k, f, x, y, sx, sy, rot, al, add) {
            const M = FXM && FXM[k], im = IM['fx_' + k]; if (!M || !im) return false
            const n = M[2], i = M[7] ? (((f | 0) % n) + n) % n : clamp(f | 0, 0, n - 1)
            c.save(); c.translate(x, y); if (rot) c.rotate(rot); c.scale(sx, sy == null ? sx : sy); if (al != null) c.globalAlpha = clamp(al, 0, 1); if (add) c.globalCompositeOperation = 'lighter'
            c.drawImage(im, (i % M[3]) * M[0], Math.floor(i / M[3]) * M[1], M[0], M[1], -M[5], -M[6], M[0], M[1]); c.restore(); return true
        }
        const fxLife = (k) => (FXM && FXM[k] ? FXM[k][2] / FXM[k][4] : 0.6)
        function vfx(k, x, y, o) { if (!B) return; const gr = o && o.gr, a = gr ? B.gfx : B.vfx; if (a.length >= (gr ? 70 : 110)) a.shift(); a.push(Object.assign({ k, x, y, t: 0, sx: 1, rot: 0, life: fxLife(k) }, o)) }
        let GLW = null
        function glow(c, x, y, r, a, col) {
            if (!GLW) { GLW = {}; for (const [k, rgb] of [['f', '255,140,60'], ['w', '255,244,214'], ['b', '120,190,255'], ['g', '255,214,110']]) { const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d'), gg = g.createRadialGradient(64, 64, 0, 64, 64, 64); gg.addColorStop(0, `rgba(${rgb},1)`); gg.addColorStop(0.35, `rgba(${rgb},0.45)`); gg.addColorStop(1, `rgba(${rgb},0)`); g.fillStyle = gg; g.fillRect(0, 0, 128, 128); GLW[k] = cv } }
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
        // 延後執行：照戰場時間（跟著伺服器快照校正），不照畫面的 dt——幀率很低的裝置判定時刻也不會越拖越晚
        function later(sec, fn) { B.q.push({ at: B.t + Math.max(0.02, sec), fn }) }
        const nameOf = (s) => (s === B.me ? '你' : (B.names.get(s) || {}).n || '勇者')
        const posOf = (s) => (s === B.me ? E.G.p : B.mates.get(s))
        // 判定：事件的每個形狀（src/xmasdef.js）在它的時刻檢查一次；同一個時刻的形狀只會讓人受傷一次
        function judge(v, fx) {
            const G = E.G, byT = new Map()
            for (const s of shapes(v)) { const left = v[1] + s.at - B.t; if (left < -0.4) continue; const k = Math.round(s.at * 100); if (!byT.has(k)) byT.set(k, { left, L: [] }); byT.get(k).L.push(s) }
            for (const g of byT.values()) later(g.left, () => {
                if (fx) fx(g.L)
                const p = G.p; if (p.dead || B.ended) return
                const s = g.L.find((q) => inShape(p.x, p.y, q)); if (!s) return
                E.wbHurt(s.dmg, s.k === 's' || s.k === 'q' ? 'env' : 'slam')
                if (s.kb && !p.dead) { const dx = p.x - s.x, dy = (p.y - s.y) / YS, d = Math.hypot(dx, dy) || 1; B.kb = { vx: dx / d * s.kb * 4, vy: dy / d * s.kb * 4 * YS, t: 0.25 } }
            })
        }
        function teleDo(v) {
            const G = E.G, sh = v[3], x = v[4], y = v[5], Rr = v[6], o = v[9] || {}, left = v[1] + v[7] - B.t, n = o.n
            if (left < -0.4) return
            const life = Math.max(0.05, left)
            E.tgAdd(x, y, Rr || 60, life, 0, sh === 1 ? { k: 1, a: o.a, w: o.w } : sh === 5 ? { k: 5, ri: o.ri || 0 } : null)
            if (n === 'slam') B.imp = { k: 'slam', at: B.t + life, flip: 0 }
            else if (n === 'slam2') later(Math.max(0, life - 0.7), () => { B.imp = { k: 'slam', at: B.t + Math.min(0.7, life), flip: 1 } })
            else if (n === 'sweep') B.imp = { k: 'sweep', at: B.t + life }
            else if (n === 'leap') B.imp = { k: 'leap', at: B.t + life, w: life }
            else if (n === 'coal') vfx('meteor', x, y, { t: -(life - 8 / 18), sx: 1.5, lt: 110, la: 0.5, ly: 60 })
            judge(v, () => {
                if (n === 'slam' || n === 'slam2') { const cx = x + Math.cos(o.a) * Rr * 0.55, cy = y + Math.sin(o.a) * Rr * 0.55 * YS; vfx('slam', cx, cy, { sx: 1.7, add: 1, al: 0.9, lt: 240, la: 0.5 }); vfx('scorch', cx, cy, { gr: 1, life: 5, sx: 2.6 }); for (let i = 0; i < 4; i++) puff(cx + (hsh(i + x) - 0.5) * 220, cy + (hsh(i + y) - 0.5) * 110, 1.6, i * 0.04); coalBits(cx, cy, 14); E.sfx('xb-slam', 0.9, 0.08); G.shake = Math.max(G.shake, 12) }
                else if (n === 'sweep') { B.rings.push({ x, y, ri: 40, ro: Rr, t: 0, col: '255,200,120' }); for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; puff(x + Math.cos(a) * Rr * 0.8, y + Math.sin(a) * Rr * 0.8 * YS, 1.7, 0.02 * i) } E.sfx('xb-chain', 0.9, 0.06); G.shake = Math.max(G.shake, 10) }
                else if (n === 'sweep2') { B.rings.push({ x, y, ri: o.ri, ro: Rr, t: 0, col: '255,220,150' }); E.sfx('xb-bell', 0.35, 0.3); G.shake = Math.max(G.shake, 7) }
                else if (n === 'leap') { B.rings.push({ x, y, ri: 0, ro: Rr * 1.5, t: 0, col: '255,200,160' }); vfx('slam', x, y, { sx: 2, add: 1, al: 0.9, lt: 300, la: 0.5 }); vfx('slam', x, y, { gr: 1, f0: 9, life: 5, sx: 1.9, al: 0.85 }); coalBits(x, y, 18); E.sfx('xb-slam', 1, 0); E.sfx('monster-landing', 0.6, 0); G.shake = Math.max(G.shake, 18) }
                else if (n === 'coal') { vfx('scorch', x, y, { gr: 1, life: 6, sx: 2.1, al: 0.9 }); vfx('gfire', x, y + 4, { gr: 1, life: 2, sx: 1.2, lt: 100, la: 0.4, ly: 30 }); puff(x, y - 10, 1.4, 0); E.sfx('wb-boom', 0.3, 0.1); G.shake = Math.max(G.shake, 4) }
            })
        }
        // 雪地上的衝擊：揚起的雪霧（白色，不是沙塵）
        function puff(x, y, s, delay) { if (!B.puffs) B.puffs = []; if (B.puffs.length < 60) B.puffs.push({ x, y, s: s || 1, t: -(delay || 0), sd: Math.random() * 99 }) }
        function coalBits(x, y, n) { if (!B.bits) B.bits = []; for (let i = 0; i < n && B.bits.length < 90; i++) { const a = Math.random() * TAU, sp = 120 + Math.random() * 260; B.bits.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * YS, z: 4, vz: 180 + Math.random() * 260, t: 0, hot: Math.random() < 0.4 }) } }
        function applyEv(v) {
            const G = E.G, p = G.p, k = v[2], age = B.t - v[1]
            if (k === 'tg') teleDo(v)
            else if (k === 'intro') { if (!B.cin) B.cin = { dur: v[3] } }
            else if (k === 'ph') { if (age > 3 || v[3] > 1) return; E.banner(PHN[1]); tip('他的名單上寫滿了名字——看清楚地上的預警，別站在紅色裡', 4) }
            else if (k === 'gift') { // 禮物轟炸：[引信, 傷害, 種類, 大小, 落點, 臂寬, 丟出的位置]
                const fuse = v[3], left = v[1] + fuse - B.t; if (left < -0.3) return
                const kind = v[5], size = v[6], aw = v[8] || 52, life = Math.max(0.05, left)
                for (const q of v[7] || []) {
                    B.gifts.push({ k: 7, gf: 1, x: q[0], y: q[1], fx: v[9] == null ? BX : v[9], fy: v[10] == null ? BY : v[10], t0: v[1], at: v[1] + fuse })
                    if (kind === 0 || kind === 2) E.tgAdd(q[0], q[1], kind === 2 ? 150 : size, life, 0)
                    if (kind >= 1) { E.tgAdd(q[0] - size, q[1], 60, life, 0, { k: 2, a: 0, w: aw * YS, len: size * 2 }); E.tgAdd(q[0], q[1] - size * YS, 60, life, 0, { k: 2, a: Math.PI / 2, w: aw, len: size * 2 * YS }) }
                }
                if (age < 1.5) tip(kind === 0 ? '禮物轟炸！離開紅圈' : kind === 1 ? '十字禮物！站到禮物的斜角' : '十字禮物會爆兩種——離開圓圈，站到斜角', 2.6)
                judge(v, () => { for (const q of v[7] || []) { vfx('boom', q[0], q[1] - 24, { sx: kind ? 1.9 : 1.6, lt: 170, la: 0.6 }); vfx('scorch', q[0], q[1], { gr: 1, life: 5, sx: 2 }); if (kind >= 1) for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let i = 1; i <= 3; i++) vfx('boom', q[0] + d[0] * size * i / 3.2, q[1] + d[1] * size * i / 3.2 * YS - 16, { t: -0.05 * i, sx: 1.1, lt: 90, la: 0.4 }) } E.sfx('xb-gift', 0.9, 0.06); E.sfx('wb-boom', 0.4, 0.1); G.shake = Math.max(G.shake, 9) })
            }
            else if (k === 'lane') { // 雪橇衝鋒：[預警, 傷害, 第一波車道, 方向, 第二波間隔, 第二波車道]
                const warn = v[3], left = v[1] + warn - B.t; if (left + (v[7] || 0) < -0.3) return
                const tg = (m, life) => { for (let i = 0; i < X.LANE.length; i++) if (m >> i & 1) E.tgAdd(-X.R - 120, X.LANE[i], 60, Math.max(0.05, life), 0, { k: 2, a: 0, w: X.LANEH, len: X.R * 2 + 240 }) }
                if (left > -0.2) tg(v[5], left)
                if (v[7] > 0) later(Math.max(0, left), () => tg(v[8], v[7]))
                if (age < 1.5) { tip(v[7] > 0 ? '雪橇衝鋒兩波！先站進沒亮的車道，雪橇一過馬上換到剛被掃過的那一條' : '雪橇衝鋒！站進沒亮的車道', 3.2); E.sfx('xb-laugh', 0.5, 0) }
                judge(v, (L) => { for (const s of L) B.sleds.push({ y: s.y, dir: s.dir, t: -0.28 + (s.i % 3) * 0.02 }); E.sfx('xb-sleigh', 1, 0.05); G.shake = Math.max(G.shake, 10) })
            }
            else if (k === 'chk') { // 煤炭雨：[預警, 傷害, 先落下的那一半, 第二波間隔]
                const warn = v[3], left = v[1] + warn - B.t; if (left + (v[6] || 0) < -0.3) return
                const tg = (par, life) => E.tgAdd(0, 0, 60, Math.max(0.05, life), 0, { k: 6, cw: X.CW, n: X.CN, par })
                if (left > -0.2) tg(v[5] & 1, left)
                if (v[6] > 0) later(Math.max(0, left), () => tg((v[5] & 1) ^ 1, v[6]))
                if (age < 1.5) tip('煤炭雨！站在沒亮的格子，第一波落完立刻換格', 3)
                const rain = (par, at) => { const h = X.CN / 2; for (let i = 0; i < X.CN; i++) for (let j = 0; j < X.CN; j++) { if (((i + j) & 1) !== par) continue; const x = (i - h + 0.5) * X.CW, y = (j - h + 0.5) * X.CW * YS; if (Math.hypot(x, y / YS) > X.R + 40 || Math.abs(x - p.x) > 900 || Math.abs(y - p.y) > 560) continue; vfx('meteor', x, y, { t: -(Math.max(0, at) - 8 / 18) - hsh(i * 9 + j) * 0.08, sx: 1.25, lt: 90, la: 0.35, ly: 50 }) } }
                rain(v[5] & 1, left); if (v[6] > 0) rain((v[5] & 1) ^ 1, left + v[6])
                judge(v, () => { E.sfx('wb-boom', 0.6, 0.08); G.shake = Math.max(G.shake, 8); B.flash = Math.max(B.flash, 0.15) })
            }
            else if (k === 'mark') { if (age > v[3]) return; B.marks = { at: v[1] + v[3], sec: v[3], s: v[4] || [] }; if (B.marks.s.includes(B.me)) { tip('你在壞孩子名單上！帶著煤印離開人群，煤塊會砸在你停下的地方', 3); E.tone(196, 0.5, 'sawtooth', 0.07, -30) } }
            else if (k === 'wrap') { if (age > v[3]) return; B.wrap = { at: v[1] + v[3], sec: v[3], R: v[4], s: v[5] || [] }; if (B.wrap.s.includes(B.me)) { tip('緞帶纏上你了！遠離隊友——圈裡的人都會被包成冰封禮物', 3); E.tone(880, 0.3, 'triangle', 0.06, -200) } else if (age < 1.5) tip('禮物包裝！離開緞帶圈；有人被冰封就靠近 2 秒把他拆出來', 3) }
            else if (k === 'fz') { if (age > 8) return; if ((v[3] || []).includes(B.me) && !B.fz && !p.dead) { B.fz = { x: p.x, y: p.y, at: B.t }; E.sfx('xb-freeze', 0.9, 0); tip('你被包成冰封禮物了——等隊友靠近拆開', 3) } else if (age < 1.5) E.sfx('xb-freeze', 0.4, 0.1) }
            else if (k === 'thaw') {
                if (age > 4) return
                if (v[3] === B.me) { B.fz = null; E.sfx('xb-thaw', 0.9, 0); for (let i = 0; i < 6; i++) puff(p.x + (Math.random() - 0.5) * 60, p.y - 20 - Math.random() * 40, 0.9, 0); if (v[4] >= 0) E.addNum(p.x, p.y - 70, nameOf(v[4]) + ' 把你拆出來了', '#9fe0ff', true); else if (v[5] > 0) { E.addNum(p.x, p.y - 70, '掙脫！', '#9fe0ff', true); if (!p.dead) E.wbHurt(v[5], 'dot') } }
                else { const m = B.mates.get(v[3]); if (m && m.d2 < 500 * 500) E.sfx('xb-thaw', 0.4, 0.1); if (v[4] === B.me) { E.addNum(p.x, p.y - 80, '拆出 ' + nameOf(v[3]), '#9fe0ff', true); E.tone(784, 0.18, 'triangle', 0.08) } }
            }
            else if (k === 'storm') { // 永夜煤暴：[詠唱秒數, 傷害, 每座鐘要幾人, 要敲響幾座]
                if (age > v[3]) return
                B.storm = { t0: v[1], at: v[1] + v[3], dmg: v[4], need: v[5], k: v[6] }; B.rung = [0, 0, 0, 0]; G.telegraphs.length = 0; B.marks = null; B.wrap = null
                E.banner('永夜煤暴——敲響平安夜的鐘！'); tip(`到鐘旁的金圈站滿 3 秒${v[5] > 1 ? '（每座 ' + v[5] + ' 人）' : ''}，敲響${v[6] < 4 ? ' ' + v[6] + ' 座鐘' : '四座鐘'}`, 6); later(Math.max(1, v[3] - 5.5), () => { if (B.storm && B.rung.some((x) => x) && !B.rung.every((x) => x)) tip('來不及了就躲進已經響的鐘的聖光', 4) })
                E.sfx('xb-storm', 0.8, 0); E.sfx('xb-laugh', 0.8, 0); G.shake = Math.max(G.shake, 10)
            }
            else if (k === 'bell') { if (age > 3) return; const q = X.BELL[v[3]]; B.rung[v[3]] = 1; B.bellT[v[3]] = B.t; B.rings.push({ x: q[0], y: q[1], ri: 0, ro: X.SAFER, t: 0, col: '255,224,130', slow: 1 }); E.sfx('xb-bell', 0.9, 0.04); B.gold = Math.max(B.gold, 0.25) }
            else if (k === 'stormx') {
                if (age > 3) return
                const ok = v[3], mask = v[4] | 0; B.storm = null
                if (ok) { E.banner('鐘聲齊鳴！煤暴被震散了'); B.gold = 1; G.shake = Math.max(G.shake, 14); E.sfx('xb-bell', 1, 0); later(0.25, () => E.sfx('xb-bell', 0.8, 0.2)); for (let i = 0; i < 4; i++) if (mask >> i & 1) B.rings.push({ x: X.BELL[i][0], y: X.BELL[i][1], ri: 0, ro: 1300, t: 0, col: '255,230,150', slow: 1 }); tip('尼古拉斯被鐘聲震暈——全力輸出！傷害 ×2', 4) }
                else {
                    E.banner('煤暴落下——煤心狂怒'); B.flash = Math.max(B.flash, 0.8); G.shake = Math.max(G.shake, 22); E.sfx('wb-boom', 1, 0); E.sfx('xb-slam', 0.8, 0)
                    for (let i = 0; i < 14; i++) { const a = hsh(i + B.t) * TAU, r = 80 + hsh(i + 3) * 420; vfx('boom', p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * YS - 20, { t: -i * 0.03, sx: 1.5, lt: 120, la: 0.4 }) }
                    B.safeT = { mask, t: B.t }
                    if (!p.dead && !B.ended && inShape(p.x, p.y, { k: 's', mask })) E.wbHurt(v[6], 'env')
                    tip(mask ? '只有響了的鐘撐得住聖光。下一次，把鐘都敲響' : '沒有一座鐘響起。下一次煤暴，到鐘旁的金圈裡站滿 3 秒', 5)
                }
            }
            else if (k === 'enr') { if (age < 3) E.sfx('xb-laugh', 0.9, 0) }
            else if (k === 'tr') { // 轉階段：[階段, 回到中央的秒數, 演出總秒數]
                if (age > v[5]) return
                B.tr = { ph: v[3], at: v[1], fly: v[4], dur: v[5], land: false, title: false }; G.p.god = Math.max(G.p.god || 0, Math.max(0.5, Math.min(4.6, v[5]) - age))
                B.imp = null; G.telegraphs.length = 0; B.marks = null; B.wrap = null; tip('', 0.1)
            }
            else if (k === 'dn') { if (age < 2 && v[3] !== B.me) { const m = B.mates.get(v[3]); if (m && m.d2 < 500 * 500) E.addNum(m.x, m.y - 70, '倒地！', '#ff9a7a', true) } }
            else if (k === 'rev') {
                if (v[3] === B.me) {
                    if (age > 6) return
                    p.dead = 0; p.hp = Math.max(p.hp, Math.round(p.maxHp * 0.3)); p.god = Math.max(p.god || 0, 2.5); B.camp = false; E.show('#wbCamp', false)
                    if (v[5]) { p.x = X.CAMP[0] + (Math.random() - 0.5) * 200; p.y = X.CAMP[1]; E.banner('在營火旁重生') } else { E.addNum(p.x, p.y - 70, nameOf(v[4]) + ' 救起了你', '#8fe08a', true); E.tone(660, 0.2, 'sine', 0.08, 300) }
                    E.playBgm('xb')
                } else if (v[4] === B.me && age < 3) { E.addNum(p.x, p.y - 80, '救起 ' + nameOf(v[3]), '#8fe08a', true); E.tone(784, 0.18, 'triangle', 0.08) }
            }
            else if (k === 'fx') { const m = B.mates.get(v[3]); if (m && age < 1.5) m.cast = 1.2 }
            else if (k === 'end') { if (!B.ended) endGo(v[3], v[4]) }
        }

        // ── 每一幀
        function tick(dt) {
            if (!B) return
            const G = E.G, p = G.p, nowT = performance.now()
            const real = clamp((nowT - (B.lastT || nowT)) / 1000, 0, 1.5) || dt; B.lastT = nowT; dt = real
            B.t += dt
            for (let i = 0; i < B.q.length; i++) if (B.q[i].at <= B.t) { const f = B.q[i].fn; B.q.splice(i--, 1); try { f() } catch (e) { console.warn('xb q', e) } if (!B) return }
            B.pubT += dt; if (B.pubT >= 1 / D.IN_HZ) { B.pubT = 0; pubMe() }
            for (const m of B.mates.values()) { const k = Math.min(1, dt * 10); m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k; m.at += dt; m.dt = m.down ? m.dt + dt : 0; if (m.cast > 0) m.cast -= dt; if (m.sk && E.soulMateTick) E.soulMateTick(m, dt) }
            const S = B.S
            if (S) {
                if (!B.lvInit) ready()
                for (const v of S.ev) if (v[0] > B.evMax) { B.evMax = v[0]; try { applyEv(v) } catch (e) { console.warn('xb ev', e) } }
                if (S.st === ST.FIGHT && !B.ent) spawn()
                if (S.st >= ST.FIGHT && !B.cin) B.wreck = true
                if (B.ent) { B.ent.maxHp = S.mx; B.ent.hp = Math.max(1, S.hp); B.ent.tx = BX; B.ent.ty = BY }
                if (S.m === 's' && !B.storm && S.bw > 0) B.storm = { t0: B.t - 1, at: B.t + S.bw, need: S.bn, k: S.bk } // 煤暴進行到一半才進場
                if (S.m === 's' && S.bl) for (let i = 0; i < 4; i++) if (S.bl[i] >= 100) B.rung[i] = 1
                if (S.m !== 's' && B.storm && B.t > B.storm.at + 1.5) B.storm = null
                // 冰封：以伺服器為準（事件掉了也接得回來）
                if (B.meSrv && S.st === ST.FIGHT) { if (B.meSrv.fz && !B.fz && !p.dead) B.fz = { x: p.x, y: p.y, at: B.t }; else if (!B.meSrv.fz && B.fz && B.t - B.fz.at > 1.5) B.fz = null }
            }
            if (B.fz) { if (p.dead || B.ended) B.fz = null; else { p.x = B.fz.x; p.y = B.fz.y } }
            if (p.dead && !B.ended && B.st === ST.FIGHT) { B.dnT += dt; if (B.dnT > 12 && !B.camp && $('#wbCamp').classList.contains('hidden')) E.show('#wbCamp', true) } else { B.dnT = 0; if ($('#wbCamp') && !$('#wbCamp').classList.contains('hidden')) E.show('#wbCamp', false) }
            if (G.ovT > 0 && !B.ovWas) B.cast = 1; B.ovWas = G.ovT > 0
            if (B.kb) { p.x += B.kb.vx * dt; p.y += B.kb.vy * dt; B.kb.t -= dt; if (B.kb.t <= 0) B.kb = null; move(p) }
            poseTick(dt); trTick(dt); cinTick(dt); endTick(dt); camTick(dt)
            for (const a of [B.rings, B.sleds]) for (let i = a.length - 1; i >= 0; i--) { a[i].t += dt; if (a[i].t > 1.6) a.splice(i, 1) }
            for (let i = B.gifts.length - 1; i >= 0; i--) if (B.t > B.gifts[i].at) B.gifts.splice(i, 1)
            if (B.puffs) for (let i = B.puffs.length - 1; i >= 0; i--) { B.puffs[i].t += dt; if (B.puffs[i].t > 0.8) B.puffs.splice(i, 1) }
            if (B.bits) for (let i = B.bits.length - 1; i >= 0; i--) { const b = B.bits[i]; b.t += dt; b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; b.vz -= 900 * dt; if (b.z < 0) { b.z = 0; b.vz *= -0.3; b.vx *= 0.5; b.vy *= 0.5 } if (b.t > 1.4) B.bits.splice(i, 1) }
            for (const a of [B.vfx, B.gfx]) for (let i = a.length - 1; i >= 0; i--) { a[i].t += dt; if (a[i].t > a[i].life) a.splice(i, 1) }
            if (B.marks && B.t > B.marks.at + 0.2) B.marks = null
            if (B.wrap && B.t > B.wrap.at + 0.2) B.wrap = null
            // 效能：畫面持續變慢 → 先簡化其他玩家（和血月古龍同一套門檻），BOSS 的特效與演出不降級
            B.ftA += (real - B.ftA) * 0.05
            if (E.lowFx && E.lowFx()) { if (!B.low) { B.low = 1; B.lodT = 0 } B.lowT = 0 } // 效能模式「低」：一開始就簡化其他玩家（王的招式與預警不變）
            else if (!B.low && B.ftA > 1 / 38) { B.lowT += dt; if (B.lowT > 3) { B.low = 1; B.lowT = 0; B.lodT = 0 } } else if (B.low && B.ftA < 1 / 52) { B.lowT += dt; if (B.lowT > 8) { B.low = 0; B.lowT = 0; B.lodT = 0 } } else B.lowT = 0
            if (B.flash > 0) B.flash = Math.max(0, B.flash - dt * 1.6)
            if (B.gold > 0) B.gold = Math.max(0, B.gold - dt * 0.9)
            if (B.tipT > 0) { B.tipT -= dt; if (B.tipT <= 0) $('#raidTip').textContent = '' }
            B.hudT += dt; if (B.hudT > 0.25) { B.hudT = 0; hud() }
            B.lodT -= dt; if (B.lodT <= 0) { B.lodT = 0.3; lod() }
        }
        const TRT = { 2: ['第二階段・平安夜的鐘聲', '煤袋裂開了——他要讓永夜降臨。四座鐘是唯一的希望'], 3: ['第三階段・永夜煤心', '煤心完全吞沒了他：煤炭雨、兩波雪橇，一切都更快'] }
        function trTick(dt) {
            const T = B.tr; if (!T) return
            const G = E.G, p = G.p, el = B.t - T.at, show = Math.min(T.dur, 4.6)
            if (el > T.dur + 0.2 || B.ended) { B.tr = null; if (!B.ended) { G.camO = null; E.setZK(ZF) } return }
            if (el < show) { const w = el < 0.6 ? smooth(el / 0.6) : el > show - 0.8 ? 1 - smooth((el - show + 0.8) / 0.8) : 1; G.camO = { x: lerp(p.x, X.HOME[0], w), y: lerp(p.y, X.HOME[1] - 90, w) }; E.setZK(lerp(ZF, 0.66, w)) } else if (G.camO && !T.back) { T.back = true; G.camO = null; E.setZK(ZF) }
            if (!T.land && el >= T.fly) { T.land = true; G.shake = Math.max(G.shake, 18); B.flash = Math.max(B.flash, 0.4); E.sfx('xb-slam', 1, 0); vfx('slam', X.HOME[0], X.HOME[1], { sx: 2.2, add: 1, al: 0.8, lt: 360, la: 0.4 }); coalBits(X.HOME[0], X.HOME[1], 24) }
            if (!T.title && el >= T.fly + 0.5) { T.title = true; T.titleAt = B.t; G.shake = Math.max(G.shake, 20); B.flash = Math.max(B.flash, T.ph === 3 ? 0.9 : 0.6); B.rings.push({ x: X.HOME[0], y: X.HOME[1], ri: 0, ro: 1500, t: 0, col: T.ph === 3 ? '255,90,50' : '255,200,140', slow: 1 }); E.sfx('xb-laugh', 1, 0); if (T.ph === 2) later(0.9, () => E.sfx('xb-bell', 0.7, 0)) }
        }
        function camTick(dt) {
            const G = E.G, p = G.p
            if (B.cin || B.ended || (B.tr && G.camO && !B.tr.back) || B.st !== ST.FIGHT) { B.camY = null; B.zkNow = 0; B.zw = null; return }
            const dd = ed(p.x, p.y, BX, BY), w = smooth(1 - (dd - 220) / 560), vh = E.H / E.ZOOM, lo = p.y - (vh / 2 - 110 / E.ZOOM), hi = p.y + vh / 2 - 140 / E.ZOOM
            const ty = clamp(lerp(p.y, BY - 110 - B.pose.z, w * 0.8), Math.min(lo, hi), Math.max(lo, hi)), tx = lerp(p.x, BX, 0.16 * w)
            if (B.camY == null) { B.camY = p.y; B.camX = p.x }
            const k = Math.min(1, dt * 4); B.camY += (ty - B.camY) * k; B.camX += (tx - B.camX) * k
            G.camO = { x: B.camX, y: B.camY }
            B.zw = (B.zw == null ? w : B.zw + (w - B.zw) * Math.min(1, dt * 1.5)); const zk = ZF * (1 - 0.08 * B.zw); if (Math.abs(zk - (B.zkNow || 0)) > 0.004) { B.zkNow = zk; E.setZK(zk) }
        }
        function lod() {
            const p = E.G.p, a = [], tnow = performance.now()
            for (const m of B.mates.values()) { if (tnow - m.seen > 8000) { m.lod = 3; continue } m.d2 = (m.x - p.x) ** 2 + ((m.y - p.y) / YS) ** 2; a.push(m) }
            a.sort((x, y) => x.d2 - y.d2)
            const pages = new Set()
            a.forEach((m, i) => {
                const nm = B.names.get(m.s); m.name = nm ? nm.n : ''; m.cls = nm ? nm.c : 'knight'; m.skin = nm ? nm.sk : ''; m.dy = nm ? nm.dy : 0
                if (E.soulMateRoster) E.soulMateRoster(m, i < (B.low ? 5 : 10) && nm ? nm.so : '', B.st < ST.FIGHT) // 魂魄：只處理最近、有顯示名字的那幾位（和古龍相同）
                m.lod = i < (B.low ? 12 : 30) ? 0 : 1; m.nm = i < (B.low ? 5 : 10)
                if (m.lod === 0) { const g = E.heroG(E.sprOf(m.cls, m.skin)); if (g) { if (pages.size < 5 || pages.has(g)) { pages.add(g); E.want(g) } else m.lod = 1 } }
            })
            B.near = a
        }

        // ── 尼古拉斯的動作：伺服器決定位置、朝向與動作；攻擊的「命中那一幀」對準預警結束的瞬間
        //   圖的列：下／左下／左／左上／上；遊戲的 8 方向 0 下 1 左下 2 左 3 左上 4 上 5 右上 6 右 7 右下 → 右側三個方向用左側翻轉
        const ROW = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [3, 1], [2, 1], [1, 1]]
        function spr(c, act, dir, f, x, y, s, alpha) {
            const im = IM['a_' + act], M = XM && XM.act[act]; if (!im || !M) return false
            const [row, flip] = ROW[dir & 7], i = ((f | 0) % M[2] + M[2]) % M[2]
            c.save(); c.translate(x, y); if (flip) c.scale(-1, 1); c.scale(s, s); if (alpha != null && alpha < 1) c.globalAlpha *= Math.max(0, alpha)
            c.drawImage(im, i * M[0], row * M[1], M[0], M[1], -M[3], -M[4], M[0], M[1]); c.restore(); return true
        }
        const IMP = { slam: { pre: 0.8, post: 0.5, fi: 3 }, sweep: { pre: 0.9, post: 0.6, fi: 4 }, leap: { pre: 1.2, post: 0.6, fi: 3 } }
        function impFrame() { const I = B.imp; if (!I) return -1; const P = IMP[I.k], n = 8; if (B.t < I.at) return Math.floor(clamp(1 - (I.at - B.t) / P.pre, 0, 0.999) * P.fi); if (B.t - I.at > P.post) { B.imp = null; return -1 } return P.fi + Math.floor(clamp((B.t - I.at) / P.post, 0, 0.999) * (n - P.fi)) }
        function poseTick(dt) {
            const P = B.pose, S = B.S, t = E.G.t
            B.baT += dt
            { const dx = B.btx - B.bx, dy = B.bty - B.by; if (Math.abs(dx) + Math.abs(dy) > 700) { B.bx = B.btx; B.by = B.bty } else { const k = Math.min(1, dt * 7); B.bx += dx * k; B.by += dy * k } }
            BX = B.bx; BY = B.by
            const an = X.ACT[B.ba] || 'idle', u = clamp(B.baT / Math.max(0.1, B.bdur), 0, 1)
            let act = 'idle', f = Math.floor(t * 6) % 8, dir = B.bd, z = 0, alpha = 1
            const ff = impFrame()
            if (ff >= 0) { const I = B.imp; act = I.k === 'sweep' ? 'sweep' : 'slam'; f = ff; if (I.flip) dir = (dir + 4) & 7; if (I.k === 'leap') { const a0 = I.at - I.w * 0.6; if (B.t > a0 && B.t < I.at) z = 150 * Math.sin((B.t - a0) / (I.at - a0) * Math.PI) } }
            else if (an === 'walk') { act = 'walk'; f = Math.floor(t * 9) % 8 }
            else if (an === 'throw') { act = 'throw'; f = Math.min(8, Math.floor(u * 9)) }
            else if (an === 'cast') { act = 'cast'; f = B.baT < 0.25 ? 1 : B.baT > B.bdur - 0.25 ? 6 : 2 + Math.floor(t * 7) % 4 }
            else if (an === 'stun' || an === 'dead') { act = 'stun'; f = Math.floor(t * 5) % 8 }
            else if (an === 'leap') { act = 'slam'; f = u < 0.85 ? Math.min(2, Math.floor(u * 4)) : 3 + Math.floor((u - 0.85) / 0.15 * 3); z = 170 * Math.sin(u * Math.PI) }
            if (B.cin) { const C = B.cin, cu = C.u || 0, el = (cu - HITU) * C.dur; dir = 0; z = 0; if (el < 0.7) { act = 'slam'; f = 3 + Math.min(4, Math.floor(Math.max(0, el) / 0.7 * 5)) } else if (el > 1.6 && el < 5) { act = 'cast'; f = 2 + Math.floor(t * 7) % 4 } else { act = 'idle'; f = Math.floor(t * 6) % 8 } }
            if (B.ended) { const el = (performance.now() - B.ended.at) / 1000; z = 0; dir = 0; if (B.ended.res === 'win') { act = 'stun'; f = Math.floor(t * 4) % 8; alpha = 1 - smooth((el - 3.2) / 1.2) } else { act = 'cast'; f = 2 + Math.floor(t * 7) % 4; alpha = 1 - smooth((el - 2) / 1.5) } }
            P.z = lerp(P.z, z, Math.min(1, dt * 14)); P.act = act; P.f = f; P.dir = dir; P.alpha = alpha
            if (P.white > 0) P.white = Math.max(0, P.white - dt * 3)
        }
        function draw() { // 整個尼古拉斯（在 y 排序的位置畫）
            if (!B || (B.cin && B.cin.hide)) return
            const c = E.ctx, P = B.pose, S = B.S, t = E.G.t, stun = S && S.vu && S.st === ST.FIGHT && !B.ended, enr = S && S.en > 0 && !B.ended
            const sh = 1 - clamp(P.z / 400, 0, 0.7); c.fillStyle = `rgba(0,0,0,${(0.4 * sh + 0.08) * P.alpha})`; c.beginPath(); c.ellipse(BX, BY + 4, 92 * (0.55 + 0.45 * sh), 30 * (0.55 + 0.45 * sh), 0, 0, TAU); c.fill()
            const win = B.ended && B.ended.res === 'win', el = win ? (performance.now() - B.ended.at) / 1000 : 0
            if (enr) glow(c, BX, BY - 110, 190 + 16 * Math.sin(t * 9), 0.4, 'f')
            if (stun) glow(c, BX, BY - 110, 170, 0.3, 'g')
            c.imageSmoothingEnabled = false
            const y = BY - P.z, sy = stun || (win && el < 4.4) ? 0.93 + 0.012 * Math.sin(t * 6) : 1 // 跪下去一點
            c.save(); c.translate(BX, y); c.scale(1, sy); c.translate(-BX, -y)
            const see = B.ended || B.cin ? 1 : E.tgSee(P, BX, y, 85, 235) // 身體擋住預警、玩家又在附近：變半透明
            spr(c, P.act, P.dir, P.f, BX, y, X.SC, P.alpha * see)
            if (P.white > 0 || enr || (win && el < 4.4)) { c.globalCompositeOperation = 'lighter'; spr(c, P.act, P.dir, P.f, BX, y, X.SC, Math.min(0.85, P.white * 0.6 + (enr ? 0.22 + 0.1 * Math.sin(t * 10) : 0) + (win ? clamp(el / 3.2, 0, 1) * 0.8 : 0)) * P.alpha * see); c.globalCompositeOperation = 'source-over' }
            c.restore()
            // 淨化之後：原本的聖誕老人
            if (win && el > 3.2 && IM.santa) { const a = smooth((el - 3.2) / 1.2), w = IM.santa.width * 1.25, h = IM.santa.height * 1.25; glow(c, BX, BY - 100, 230, 0.45 * a, 'g'); c.globalAlpha = a; c.drawImage(IM.santa, BX - w / 2, BY - h + 6 + Math.sin(t * 2) * 2, w, h); c.globalAlpha = 1 }
            if (stun) { c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = '#000c'; c.strokeText('被鐘聲震暈 ×2', BX, y - 270); c.fillStyle = '#ffe08a'; c.fillText('被鐘聲震暈 ×2', BX, y - 270); for (let i = 0; i < 3; i++) { const a = t * 3 + i * TAU / 3; c.fillStyle = '#ffe9a0'; c.fillRect(BX + Math.cos(a) * 46 - 3, y - 246 + Math.sin(a) * 12 - 3, 7, 7) } }
        }

        // ── 登場演出（伺服器的 intro 秒數內播完）：永夜降臨 → 黑雪橇劃過夜空 → 砸進中央廣場 → 塵煙裡的邪笑 → 名號 → 鏡頭回到自己
        const HITU = 0.5
        function cinTick() {
            const G = E.G
            if (B.st === ST.GATHER && !B.cin) { G.camO = null; return }
            if (!B.cin) { if (B.st === ST.INTRO) B.cin = { dur: B.intro }; else return }
            const C = B.cin, left = -B.t, u = clamp(1 - left / C.dur, 0, 1)
            if (B.st >= ST.FIGHT && left <= 0) { if (!C.done) { C.done = true; G.camO = null; E.setZK(ZF); $('#raidCd').textContent = ''; $('#raidCd').className = '' } B.cin = null; B.wreck = true; return }
            C.u = u; C.hide = u < HITU
            const w = u < 0.08 ? smooth(u / 0.08) : u > 0.88 ? 1 - smooth((u - 0.88) / 0.12) : 1, p = G.p
            G.camO = { x: lerp(p.x, X.HOME[0], w), y: lerp(p.y, X.HOME[1] - 70, w) }; E.setZK(lerp(ZF, 0.64, w))
            if (!C.bells && u >= 0.14) { C.bells = true; E.sfx('xb-sleigh', 0.8, 0) }
            if (!C.dive && u >= HITU - 0.07) { C.dive = true; E.sfx('xb-sleigh', 1, 0) }
            if (!C.hit && u >= HITU) { C.hit = true; B.wreck = true; G.shake = 26; B.flash = 1; E.sfx('xb-slam', 1, 0); E.sfx('wb-boom', 0.9, 0); E.sfx('monster-landing', 1, 0); vfx('slam', BX, BY, { sx: 2.4, add: 1, al: 0.9, lt: 480, la: 0.5 }); vfx('slam', BX, BY, { gr: 1, f0: 9, life: 9, sx: 3 }); vfx('boom', BX + 90, BY - 30, { sx: 2.4, lt: 260, la: 0.6 }); coalBits(BX, BY, 40); for (let i = 0; i < 9; i++) puff(BX + (hsh(i) - 0.5) * 520, BY + (hsh(i + 3) - 0.5) * 160, 2.2, i * 0.05); B.rings.push({ x: BX, y: BY, ri: 0, ro: 800, t: 0, col: '255,210,160', slow: 1 }) }
            if (!C.laugh && u >= HITU + 1.6 / C.dur) { C.laugh = true; G.shake = 10; E.sfx('xb-laugh', 1, 0) }
            const n = Math.ceil(left); if (left <= 3.2 && left > 0) { const el = $('#raidCd'); if (el.textContent !== String(n)) { el.textContent = n; el.className = 'go'; E.tone(523, 0.12, 'square', 0.07) } }
        }
        function sled(c, x, y, s, dir, al) { const im = IM.sleigh; if (!im) return; c.save(); c.translate(x, y); c.scale(dir < 0 ? -s : s, s); if (al != null) c.globalAlpha = al; c.drawImage(im, -im.width / 2, -im.height + 10); c.restore() }
        function cinDraw(c, L, T, vw, vh, cx) {
            const C = B.cin; if (!C) return
            const u = C.u || 0
            c.fillStyle = `rgba(2,4,10,${0.5 * clamp(u / 0.12, 0, 1) * (u > 0.6 ? 1 - smooth((u - 0.6) / 0.3) : 1)})`; c.fillRect(L, T, vw, vh)
            c.imageSmoothingEnabled = false
            if (u > 0.14 && u < HITU - 0.07) { // 黑雪橇劃過夜空：遠遠的、由左到右再折回來，越來越近
                const w = (u - 0.14) / (HITU - 0.21), pass = w < 0.5 ? 0 : 1, q = pass ? (w - 0.5) * 2 : w * 2, s = pass ? 0.9 : 0.5, dir = pass ? -1 : 1
                const x = cx + dir * lerp(-vw * 0.65, vw * 0.65, q), y = T + vh * (pass ? 0.3 : 0.2) + Math.sin(q * Math.PI) * -30
                for (let i = 1; i <= 5; i++) { c.fillStyle = `rgba(255,${130 - i * 14},50,${0.5 - i * 0.08})`; c.fillRect(x - dir * (70 + i * 26) * s, y - 40 * s + Math.sin(i + u * 40) * 6, 7, 7) }
                sled(c, x, y, s, dir)
            } else if (u >= HITU - 0.07 && u < HITU) { const w = (u - HITU + 0.07) / 0.07, x = lerp(cx + vw * 0.55, BX + 60, w * w), y = lerp(T + vh * 0.12, BY, w * w); sled(c, x, y, lerp(0.9, 1.5, w), -1); c.fillStyle = `rgba(0,0,0,${0.45 * w})`; c.beginPath(); c.ellipse(BX, BY + 8, 170 * w, 52 * w, 0, 0, TAU); c.fill() }
            if (u > 0.68 && u < 0.9) {
                const a = u < 0.72 ? (u - 0.68) / 0.04 : u > 0.86 ? 1 - (u - 0.86) / 0.04 : 1, y = T + vh * 0.74, fs = Math.round(Math.min(60, vw * 0.07))
                c.globalAlpha = clamp(a, 0, 1); c.textAlign = 'center'; c.lineJoin = 'round'; c.fillStyle = 'rgba(2,6,14,0.55)'; c.fillRect(L, y - fs * 1.1, vw, fs * 1.9)
                c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 8; c.strokeStyle = '#05080f'; c.strokeText('煤 心 ・ 尼 古 拉 斯', cx, y); c.fillStyle = '#ff7a3a'; c.fillText('煤 心 ・ 尼 古 拉 斯', cx, y)
                c.font = `bold ${Math.round(fs * 0.32)}px ${E.FONT}`; c.lineWidth = 4; c.strokeText('— 被永夜吞沒的聖誕老人 —', cx, y + fs * 0.6); c.fillStyle = '#cfe4ff'; c.fillText('— 被永夜吞沒的聖誕老人 —', cx, y + fs * 0.6); c.globalAlpha = 1
            }
        }
        function trDraw(c, L, T0, vw, vh, cx) {
            const T = B.tr; if (!T || !T.title) return
            const el = B.t - T.titleAt, a = el < 0.25 ? el / 0.25 : el > 2.6 ? 1 - (el - 2.6) / 0.5 : 1; if (a <= 0) return
            const tt = TRT[T.ph] || ['', ''], y = T0 + vh * 0.72, fs = Math.round(Math.min(54, vw * 0.062))
            c.save(); c.globalAlpha = clamp(a, 0, 1); c.textAlign = 'center'; c.lineJoin = 'round'
            c.fillStyle = 'rgba(2,6,14,0.6)'; c.fillRect(L, y - fs * 1.1, vw, fs * 1.95)
            c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 8; c.strokeStyle = '#05080f'; c.strokeText(tt[0], cx, y); c.fillStyle = T.ph === 3 ? '#ff5a2a' : '#ffd98a'; c.fillText(tt[0], cx, y)
            c.font = `bold ${Math.round(Math.max(12, fs * 0.32))}px ${E.FONT}`; c.lineWidth = 4; c.strokeText(tt[1], cx, y + fs * 0.62); c.fillStyle = '#cfe4ff'; c.fillText(tt[1], cx, y + fs * 0.62); c.restore()
        }

        // ── 結束：淨化（煤灰散去、鐘聲、白雪與禮物從天而降、變回原本的聖誕老人、留下寵物箱）或他乘著黑雪橇離去 → 結算
        function endGo(res, last) {
            W.endAt = Date.now()
            const G = E.G
            B.ended = { res, at: performance.now(), last }
            G.telegraphs.length = 0; B.vfx.length = 0; B.gifts.length = 0; B.sleds.length = 0; B.storm = null; B.marks = null; B.wrap = null; B.fz = null; B.imp = null; B.tr = null
            G.p.god = 99; G.boss = null; $('#bossbar').classList.add('hidden')
            if (res === 'win') { G.shake = 18; B.gold = 1; E.banner('煤心碎裂——'); E.sfx('xb-purify', 1, 0); E.sfx('xb-bell', 0.9, 0); G.camO = { x: BX, y: BY - 110 }; E.setZK(0.7) }
            else { E.banner('永夜未散——尼古拉斯乘著黑雪橇離去'); E.sfx('xb-laugh', 1, 0); E.sfx('xb-sleigh', 0.8, 0) }
        }
        function endTick() {
            const Z = B.ended; if (!Z) return
            const G = E.G, el = (performance.now() - Z.at) / 1000
            if (Z.res === 'win') {
                if (!Z.pure && el > 3.2) { Z.pure = true; B.gold = 1; G.shake = 10; E.banner('聖誕老人回來了'); E.sfx('xb-bell', 1, 0); for (let i = 0; i < 4; i++) B.rings.push({ x: X.BELL[i][0], y: X.BELL[i][1], ri: 0, ro: 900, t: -i * 0.15, col: '255,230,150', slow: 1 }); B.rings.push({ x: BX, y: BY, ri: 0, ro: 1200, t: 0, col: '255,244,200', slow: 1 }) }
                if (!Z.box && el > 6) { Z.box = true; E.tone(659, 0.3, 'triangle', 0.08, 0, 0.05); E.tone(988, 0.6, 'triangle', 0.08, 0, 0.2) }
            } else { if (el > 1.2) B.wreck = false; if (el > 3.5 && G.camO) G.camO = null } // 失敗：他修好雪橇飛走，場中央的殘骸跟著消失
            const wait = Z.res === 'win' ? 9.5 : 5
            if (!B.shown && ((B.res && el > wait) || el > 22)) { B.shown = true; result() }
        }
        function endDraw(c, L, T, vw, vh, cx, cy, t) {
            const Z = B.ended; if (!Z) return
            const el = (performance.now() - Z.at) / 1000
            if (Z.res === 'fail') { if (el < 4 && el > 1.2) { const w = (el - 1.2) / 2.8; c.imageSmoothingEnabled = false; sled(c, lerp(BX, cx + vw * 0.7, w * w), lerp(BY - 40, T - 60, w), 1.2, 1, 1) } return }
            // 煤灰從他身上散去（往上飄的黑點變成金色的光點）
            for (let i = 0; i < 46; i++) { const u = fr(t * 0.45 + hsh(i)), a = hsh(i + 5) * TAU, r = 30 + 70 * hsh(i + 2) + u * 60, x = BX + Math.cos(a) * r, y = BY - 60 - u * 300 - hsh(i + 8) * 80, k = clamp(el / 3.2, 0, 1); c.fillStyle = hsh(i + 11) > k ? `rgba(12,12,18,${0.85 * (1 - u)})` : `rgba(255,${220 + 30 * hsh(i) | 0},150,${0.9 * (1 - u)})`; c.fillRect(x, y, 5, 5) }
            c.globalCompositeOperation = 'lighter'
            if (el < 7) for (let i = 0; i < 9; i++) { const a = -Math.PI / 2 + (i - 4) * 0.33 + Math.sin(t + i) * 0.05, len = 900 * clamp(el / 2.4, 0, 1), al = 0.2 * clamp(1 - (el - 5) / 2, 0, 1), g = c.createLinearGradient(BX, BY - 120, BX + Math.cos(a) * len, BY - 120 + Math.sin(a) * len); g.addColorStop(0, `rgba(255,244,200,${al * 2})`); g.addColorStop(1, 'rgba(255,200,90,0)'); c.strokeStyle = g; c.lineWidth = 30; c.beginPath(); c.moveTo(BX, BY - 120); c.lineTo(BX + Math.cos(a) * len, BY - 120 + Math.sin(a) * len); c.stroke() }
            c.globalCompositeOperation = 'source-over'
            // 禮物從天而降（彩色的小盒子，落地後留在雪地上）
            if (el > 3.4) for (let i = 0; i < 26; i++) { const t0 = 3.4 + hsh(i + 40) * 3.5, u = clamp((el - t0) / 1.1, 0, 1); if (el < t0) continue; const a = hsh(i + 41) * TAU, r = 90 + hsh(i + 42) * 430, x = BX + Math.cos(a) * r, gy = BY + 40 + Math.sin(a) * r * YS, y = gy - (1 - u * u) * 620 - (u >= 1 ? Math.max(0, 10 - (el - t0 - 1.1) * 40) : 0), col = ['#e2463c', '#3f9a54', '#3f78d0', '#e0b23c', '#c450a8'][i % 5], s = 13 + (i % 3) * 3
                if (u >= 1) { c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(x, gy + 2, s, s * 0.35, 0, 0, TAU); c.fill() }
                c.fillStyle = col; c.fillRect(x - s, y - s * 1.5, s * 2, s * 1.5); c.fillStyle = 'rgba(255,255,255,0.9)'; c.fillRect(x - 2, y - s * 1.5, 4, s * 1.5); c.fillRect(x - s, y - s * 0.9, s * 2, 3); c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(x - s, y - 3, s * 2, 3) }
            // 聖誕寵物箱：留在聖誕老人腳邊
            if (el > 6) { const a = smooth((el - 6) / 0.6), x = BX + 96, y = BY + 34 - (1 - a) * 30, s = 22; glow(c, x, y - 18, 80 + 8 * Math.sin(t * 4), 0.5 * a, 'g'); c.globalAlpha = a; c.fillStyle = 'rgba(0,0,0,0.35)'; c.beginPath(); c.ellipse(x, y + 2, s * 1.1, s * 0.4, 0, 0, TAU); c.fill(); c.fillStyle = '#c8322c'; c.fillRect(x - s, y - s * 1.5, s * 2, s * 1.5); c.fillStyle = '#e8483c'; c.fillRect(x - s - 3, y - s * 1.5 - 8, s * 2 + 6, 10); c.fillStyle = '#ffd866'; c.fillRect(x - 4, y - s * 1.5 - 8, 8, s * 1.5 + 8); c.fillRect(x - s, y - s * 0.85, s * 2, 5); c.beginPath(); c.ellipse(x - 8, y - s * 1.5 - 13, 9, 6, -0.5, 0, TAU); c.ellipse(x + 8, y - s * 1.5 - 13, 9, 6, 0.5, 0, TAU); c.fill(); c.globalAlpha = 1
                c.font = `bold 14px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.globalAlpha = a; c.strokeText('聖誕寵物箱', x, y - s * 1.5 - 26); c.fillStyle = '#ffe9b8'; c.fillText('聖誕寵物箱', x, y - s * 1.5 - 26); c.globalAlpha = 1 }
        }
        function result() {
            const R = B.res || {}, mine = (R.rows || []).find((r) => r[0] === B.me), win = B.ended.res === 'win', esc = E.esc
            const tt = R.titles || {}, tl = ['dmg', 'mech', 'res', 'last'].map((k) => `<div><b>${TITLE[k]}</b>${tt[k] >= 0 ? esc(nameOf(tt[k])) : '—'}</div>`).join('')
            const tier = mine ? mine[1] : 0, pts = (win ? PTS.win : PTS.fail)[tier] || 0
            const w = document.createElement('div'); w.id = 'xbRes'
            w.innerHTML = `<div class="wbc"><h2 class="${win ? 'win' : 'fail'}">${win ? '淨 化 成 功' : '永 夜 未 散'}</h2><div>${win ? '用時 ' + E.fmtTime(R.t || 0) : (B.limit % 60 ? E.fmtTime(B.limit) : B.limit / 60 + ' 分鐘') + '內沒有打倒他'}　・　參與 ${R.n || 0} 人${R.storm ? '　・　鐘聲齊鳴 ' + R.storm[1] + ' / ' + R.storm[0] : ''}</div>
<div class="tier">${tier ? '你的評價：' + X.TIER[tier] : R.rows ? '這一場沒有達到獎勵條件（要在戰場上待得夠久，並且有輸出、敲鐘或救援）' : '結算中…'}</div>${mine ? `<div class="note">輸出 ${mine[3].toLocaleString()}　救援與拆禮物 ${mine[4]}　敲響鐘 ${mine[6] | 0} 次</div>` : ''}
<div class="tt">${tl}</div>
${tier ? `<div class="gift">${win ? '🎁 聖誕寵物箱 ×1　' : ''}❄ 聖誕點數 +${pts}<small>${win ? '已經送到你手上——回村莊找聖誕老人，打開寵物箱' : '已經送到你手上——回村莊找聖誕老人兌換'}</small></div>` : win ? '<div class="note">貢獻達標的冒險者都會得到 1 個聖誕寵物箱與聖誕點數。</div>' : ''}
<button data-a="x">返回村莊</button></div>`
            document.body.appendChild(w)
            w.querySelector('button').onclick = () => { w.remove(); E.enterTown(true) }
            E.tone(win ? 784 : 220, 0.4, 'triangle', 0.08); if (win) E.tone(1175, 0.6, 'triangle', 0.07, 0, 0.15)
        }

        // ── 畫在所有東西上面（世界座標）：衝擊波、雪橇、煤暴、冰封、演出、雪
        function top() {
            if (!B) return
            const c = E.ctx, G = E.G, p = G.p, t = G.t, S = B.S, vw = E.W / E.ZOOM, vh = E.H / E.ZOOM, cx = G.camO ? G.camO.x : p.x, cy = (G.camO ? G.camO.y : p.y) - 20, L = cx - vw / 2, T = cy - vh / 2
            c.imageSmoothingEnabled = true
            for (const r of B.rings) { if (r.t < 0) continue; const dur = r.slow ? 1.1 : 0.55, u = clamp(r.t / dur, 0, 1); if (u >= 1) continue; c.save(); c.translate(r.x, r.y); c.scale(1, YS); c.strokeStyle = `rgba(${r.col || '255,200,160'},${0.8 * (1 - u)})`; c.lineWidth = 22 * (1 - u) + 4; c.beginPath(); c.arc(0, 0, lerp(r.ri, r.ro, u), 0, TAU); c.stroke(); c.restore() }
            if (B.puffs) for (const q of B.puffs) { if (q.t < 0) continue; const u = q.t / 0.8; for (let i = 0; i < 4; i++) { const a = hsh(i + q.sd) * TAU, r = (10 + 34 * u) * q.s * (0.5 + hsh(i + 2 + q.sd)); c.fillStyle = `rgba(232,240,255,${0.42 * (1 - u)})`; c.beginPath(); c.ellipse(q.x + Math.cos(a) * r, q.y + Math.sin(a) * r * 0.5 - u * 22 * q.s, (12 + 16 * u) * q.s, (8 + 9 * u) * q.s, 0, 0, TAU); c.fill() } }
            if (B.bits) for (const b of B.bits) { c.fillStyle = b.hot ? `rgba(255,${150 - b.t * 80 | 0},50,${1 - b.t / 1.4})` : `rgba(16,14,18,${1 - b.t / 1.4})`; c.fillRect(b.x - 3, b.y - b.z - 3, 7, 7) }
            // 雪橇衝鋒：黑雪橇沿著車道橫掃過去，拖著煤灰與火星
            c.imageSmoothingEnabled = false
            for (const s of B.sleds) { const u = (s.t + 0.28) / 0.56; if (u < 0 || u > 1) continue; const x = s.dir * lerp(-X.R - 260, X.R + 260, u); c.globalCompositeOperation = 'lighter'; for (let i = 1; i <= 6; i++) { c.fillStyle = `rgba(255,${150 - i * 16},50,${0.45 - i * 0.06})`; c.fillRect(x - s.dir * (120 + i * 60), s.y - 46 + Math.sin(i * 2 + t * 30) * 12, 60, 10) } c.globalCompositeOperation = 'source-over'; c.fillStyle = 'rgba(8,8,12,0.4)'; c.fillRect(Math.min(x, x - s.dir * 520), s.y - 6, 520, 12); sled(c, x, s.y + 20, 1.15, s.dir) }
            c.imageSmoothingEnabled = true
            fxList(c, B.vfx); c.imageSmoothingEnabled = true
            // 壞孩子名單：被點名的人頭上的煤印
            if (B.marks) { const left = B.marks.at - B.t; for (const s of B.marks.s) { const m = posOf(s); if (!m || (s !== B.me && m.lod === 3)) continue; const y = m.y - 96 + Math.sin(t * 6) * 3; c.fillStyle = 'rgba(10,8,10,0.9)'; c.beginPath(); c.arc(m.x, y, 13, 0, TAU); c.fill(); c.strokeStyle = '#ff6a2a'; c.lineWidth = 3; c.beginPath(); c.arc(m.x, y, 13, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(left / B.marks.sec, 0, 1)); c.stroke(); c.font = `bold 15px ${E.FONT}`; c.textAlign = 'center'; c.fillStyle = '#ff8a4a'; c.fillText('✖', m.x, y + 5) } }
            // 自己被冰封
            if (B.fz && IM.ice) { const im = IM.ice, w = im.width * 0.82, h = im.height * 0.82; c.imageSmoothingEnabled = false; c.globalAlpha = 0.9; c.drawImage(im, p.x - w / 2, p.y - h + 14, w, h); c.globalAlpha = 1; c.imageSmoothingEnabled = true; const v = B.meSrv && B.meSrv.fz ? B.meSrv.v : 0; ringBar(c, p.x, p.y - 104, v / 100, '#9fe0ff'); label(c, '冰封：等隊友靠近拆開', p.x, p.y - 122, '#9fe0ff') }
            if (p.dead && !B.ended) label(c, B.camp ? '正在退回營火…' : '倒地：任何人靠近 3 秒就能救起你', p.x, p.y - 70, '#ff9a7a')
            // 永夜煤暴：天色壓下來、黑雪往他身上捲，畫面上方是倒數；鐘的進度畫在地面（ground）
            const st = B.storm
            if (st && !B.ended) {
                const left = st.at - B.t, k = clamp((B.t - st.t0) / 1.2, 0, 1) * clamp(left + 0.6, 0, 1)
                c.fillStyle = `rgba(2,3,8,${0.34 * k})`; c.fillRect(L, T, vw, vh)
                for (let i = 0; i < 46; i++) { const w = fr(t * 0.55 + hsh(i)), a = hsh(i + 3) * TAU + w * 2.4, r = 640 * (1 - w); c.fillStyle = i % 5 ? `rgba(6,6,10,${0.9 * w * k})` : `rgba(255,120,50,${0.9 * w * k})`; c.fillRect(BX + Math.cos(a) * r, BY - 150 + Math.sin(a) * r * 0.6, 6, 6) }
                glow(c, BX, BY - 190, 120 + 60 * (1 - clamp(left / 15, 0, 1)), 0.6 * k, 'f')
                if (left > 0) { const n = B.rung.reduce((a, v) => a + (v ? 1 : 0), 0), fs = Math.round(Math.min(30, vw * 0.045)), y = T + vh * 0.8; c.textAlign = 'center'; c.lineJoin = 'round'; c.font = `bold ${fs}px ${E.FONT}`; c.lineWidth = 5; c.strokeStyle = '#000c'; const tx = `永夜煤暴 ${Math.ceil(left)}　🔔 ${n} / ${st.k}`; c.strokeText(tx, cx, y); c.fillStyle = left < 5 ? '#ff6a3a' : '#ffe08a'; c.fillText(tx, cx, y) }
                // 離自己最近、還沒響的鐘：畫面邊緣的指引箭頭（鐘不在畫面裡的時候）
                let bi = -1, bd = 1e9; for (let i = 0; i < 4; i++) if (!B.rung[i]) { const d = ed(p.x, p.y, X.BELL[i][0], X.BELL[i][1]); if (d < bd) { bd = d; bi = i } }
                if (bi >= 0 && bd > 260 && !p.dead) { const q = X.BELL[bi], a = Math.atan2(q[1] - p.y, q[0] - p.x), x = p.x + Math.cos(a) * 90, y = p.y - 24 + Math.sin(a) * 70; c.save(); c.translate(x, y); c.rotate(a); c.fillStyle = `rgba(255,220,120,${0.75 + 0.25 * Math.sin(t * 7)})`; c.beginPath(); c.moveTo(20, 0); c.lineTo(-9, -12); c.lineTo(-3, 0); c.lineTo(-9, 12); c.closePath(); c.fill(); c.restore() }
            }
            if (S && S.st === ST.FIGHT && S.ph === 3 && !B.ended) { c.fillStyle = `rgba(60,6,0,${0.1 + 0.03 * Math.sin(t * 2)})`; c.fillRect(L, T, vw, vh) }
            // 雪：平常是白雪；第二階段起混進黑雪；淨化之後全部變回白雪
            { const pure = B.ended && B.ended.res === 'win' && (performance.now() - B.ended.at) > 3200, dark = pure ? 0 : S && S.ph >= 2 ? (S.ph === 3 ? 0.75 : 0.45) : 0.12, n = B.low ? 26 : 54
                for (let i = 0; i < n; i++) { const u = fr(t * (0.09 + hsh(i) * 0.07) + hsh(i + 9)), x = L + fr(hsh(i + 3) + Math.sin(t * 0.3 + i) * 0.02 + t * 0.012) * vw, y = T + u * (vh + 30) - 15, s = 3 + (i % 3); c.fillStyle = hsh(i + 20) < dark ? 'rgba(8,8,12,0.75)' : `rgba(240,246,255,${pure ? 0.95 : 0.7})`; c.fillRect(x, y, s, s) } }
            cinDraw(c, L, T, vw, vh, cx)
            trDraw(c, L, T, vw, vh, cx)
            endDraw(c, L, T, vw, vh, cx, cy, t)
            if (B.gold > 0) { c.fillStyle = `rgba(255,236,170,${Math.min(0.7, B.gold * 0.7)})`; c.fillRect(L, T, vw, vh) }
            if (B.flash > 0) { c.fillStyle = `rgba(255,${190 - 110 * B.flash | 0},${150 - 120 * B.flash | 0},${Math.min(0.8, B.flash)})`; c.fillRect(L, T, vw, vh) }
            c.imageSmoothingEnabled = false
        }
        function label(c, tx, x, y, col) { c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText(tx, x, y); c.fillStyle = col; c.fillText(tx, x, y) }
        function ringBar(c, x, y, v, col) { c.strokeStyle = '#000a'; c.lineWidth = 6; c.beginPath(); c.arc(x, y, 12, 0, TAU); c.stroke(); c.strokeStyle = col; c.lineWidth = 4; c.beginPath(); c.arc(x, y, 12, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(v, 0, 1)); c.stroke() }

        // ── 地面與場景物件
        //   [圖, 倍率, 圖的腳底往上偏移]；有碰撞的（X.OBS）底座和碰撞圓一樣大
        const OBSART = { bell: ['bell', 1.05, 10], tree: ['tree', 1, 12], pile: ['pile', 0.95, 30], mach: ['mach', 1, 34], gate: ['gate', 1.5, 42] }
        const DECO = [['lamp', -300, 470, 0.9], ['lamp', 300, 470, 0.9], ['lamp', -640, -250, 0.85], ['lamp', 640, -250, 0.85], ['tree', -590, 330, 0.8], ['tree', 600, 320, 0.85], ['pile', 330, -330, 0.6], ['pile', -360, 60, 0.5]]
        function ground(L, T, vw, vh) {
            if (!B) return
            const c = E.ctx, t = E.G.t, S = B.S
            c.imageSmoothingEnabled = true
            if (B.groundCv) c.drawImage(B.groundCv, -GW / 2 * GK, -GH / 2 * GK, GW * GK, GH * GK)
            // 工坊大門裡的爐火、營火的光
            c.globalCompositeOperation = 'lighter'
            { const a = 0.16 + 0.05 * Math.sin(t * 2.3) + (S && S.ph === 3 ? 0.08 : 0), g = c.createRadialGradient(0, -420, 10, 0, -420, 330); g.addColorStop(0, `rgba(255,140,50,${a})`); g.addColorStop(1, 'rgba(255,90,20,0)'); c.fillStyle = g; c.fillRect(-340, -560, 680, 480) }
            { const x = X.CAMP[0], y = X.CAMP[1] + 40, g = c.createRadialGradient(x, y - 10, 4, x, y - 10, 150 + Math.sin(t * 9) * 8); g.addColorStop(0, 'rgba(255,180,80,0.4)'); g.addColorStop(1, 'rgba(255,120,30,0)'); c.fillStyle = g; c.fillRect(x - 160, y - 170, 320, 320) }
            for (const d of DECO) if (d[0] === 'lamp') glow(c, d[1] + 12, d[2] - 120, 90, 0.22 + 0.05 * Math.sin(t * 3 + d[1]), 'b')
            c.globalCompositeOperation = 'source-over'
            fxList(c, B.gfx); c.imageSmoothingEnabled = true
            for (const o of X.OBS) { const r = o[2]; c.fillStyle = 'rgba(10,16,34,0.4)'; c.beginPath(); c.ellipse(o[0] + r * 0.25, o[1] + 4, r * 1.3, r * YS * 1.1, 0, 0, TAU); c.fill() }
            for (const d of DECO) { c.fillStyle = 'rgba(10,16,34,0.35)'; c.beginPath(); c.ellipse(d[1] + 6, d[2] + 2, 30 * d[3], 11 * d[3], 0, 0, TAU); c.fill() }
            // 平安夜的鐘：煤暴時的金圈與進度（圈裡的人數／需要的人數），敲響之後是擋得住煤暴的聖光
            const st = B.storm
            for (let i = 0; i < 4; i++) {
                const q = X.BELL[i], rung = B.rung[i] && (st || (B.safeT && B.t - B.safeT.t < 1.2 && (B.safeT.mask >> i & 1)))
                if (rung) { c.save(); c.translate(q[0], q[1]); c.scale(1, YS); const g = c.createRadialGradient(0, 0, 20, 0, 0, X.SAFER); g.addColorStop(0, 'rgba(255,236,170,0.34)'); g.addColorStop(0.8, 'rgba(160,210,255,0.2)'); g.addColorStop(1, 'rgba(160,210,255,0.05)'); c.fillStyle = g; c.beginPath(); c.arc(0, 0, X.SAFER, 0, TAU); c.fill(); c.strokeStyle = 'rgba(190,225,255,0.95)'; c.lineWidth = 4; c.beginPath(); c.arc(0, 0, X.SAFER, 0, TAU); c.stroke(); c.restore() }
                else if (st && S) { const v = S.bl ? S.bl[i] / 100 : 0, n = S.bc ? S.bc[i] : 0
                    c.save(); c.translate(q[0], q[1]); c.scale(1, YS); c.strokeStyle = `rgba(255,214,110,${0.8 + 0.2 * Math.sin(t * 6)})`; c.lineWidth = 5; c.setLineDash([16, 10]); c.lineDashOffset = -t * 34; c.beginPath(); c.arc(0, 0, X.BELLR, 0, TAU); c.stroke(); c.setLineDash([]); c.fillStyle = `rgba(255,214,110,${0.14 + 0.22 * v})`; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, X.BELLR, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0.001, v)); c.closePath(); c.fill(); c.fillStyle = 'rgba(255,214,110,0.10)'; c.beginPath(); c.arc(0, 0, X.BELLR, 0, TAU); c.fill(); c.restore()
                    B.bellTx = B.bellTx || []; B.bellTx[i] = `🔔 ${n} / ${st.need} 人${v > 0.02 ? '　' + Math.round(v * 100) + '%' : ''}` }
            }
            // 禮物包裝：跟著人收緊的緞帶圈；壞孩子名單：腳下的煤印圈
            if (B.wrap) { const W2 = B.wrap, u = clamp(1 - (W2.at - B.t) / W2.sec, 0, 1); for (const s of W2.s) { const m = posOf(s); if (!m) continue; c.save(); c.translate(m.x, m.y); c.scale(1, YS); c.fillStyle = 'rgba(255,90,170,0.16)'; c.beginPath(); c.arc(0, 0, W2.R, 0, TAU); c.fill(); c.strokeStyle = 'rgba(255,120,190,0.95)'; c.lineWidth = 4; c.beginPath(); c.arc(0, 0, W2.R, 0, TAU); c.stroke(); c.strokeStyle = 'rgba(255,220,240,0.9)'; c.lineWidth = 5; c.setLineDash([18, 12]); c.lineDashOffset = t * 70; c.beginPath(); c.arc(0, 0, lerp(W2.R * 2.3, W2.R, u), 0, TAU); c.stroke(); c.setLineDash([]); c.restore() } }
            if (B.marks) for (const s of B.marks.s) { const m = posOf(s); if (!m) continue; c.save(); c.translate(m.x, m.y); c.scale(1, YS); c.strokeStyle = `rgba(255,110,50,${0.6 + 0.3 * Math.sin(t * 9)})`; c.lineWidth = 3; c.setLineDash([10, 8]); c.beginPath(); c.arc(0, 0, 135, 0, TAU); c.stroke(); c.setLineDash([]); c.restore() }
        }
        function souls() { if (!B || !E.soulMateDraw || (B.cin && B.cin.u > 0.1 && B.cin.u < 0.86)) return; for (const m of B.near) if (m.lod === 0 && m.sk) E.soulMateDraw(m) } // 其他玩家的魂魄（地面層）
        function list(dl) {
            if (!B) return
            for (const m of B.near) if (m.lod < 3) dl.push(m)
            if (B.st >= ST.INTRO) { const d = B.drg || (B.drg = { k: 7, drg: 1, x: 0, y: 0 }); d.x = BX; d.y = BY + 1; dl.push(d) }
            if (!B.obo.length) { X.OBS.forEach((o, i) => { if (OBSART[o[3]]) B.obo.push({ k: 7, ob: o[3], bi: o[3] === 'bell' ? i : -1, x: o[0], y: o[1] }) }); DECO.forEach((d) => B.obo.push({ k: 7, ob: d[0], deco: d[3], x: d[1], y: d[2] })); B.obo.push({ k: 7, fire: 1, x: X.CAMP[0], y: X.CAMP[1] + 40 }); B.obo.push({ k: 7, wreck: 1, x: X.HOME[0] + 190, y: X.HOME[1] - 96 }) }
            for (const o of B.obo) dl.push(o)
            for (const g of B.gifts) dl.push(g)
        }
        function mate(o) {
            const c = E.ctx, t = E.G.t
            if (o.drg) return draw()
            if (o.gf) { // 禮物炸彈：從他手上拋出來，落地後引信越燒越快
                const im = IM.gift; if (!im) return; const u = clamp((B.t - o.t0) / 0.7, 0, 1), x = lerp(o.fx, o.x, u), y = lerp(o.fy - 120, o.y, u) - Math.sin(u * Math.PI) * 210, left = o.at - B.t, k = clamp(1 - left / 3, 0, 1), pulse = 1 + 0.1 * Math.sin(t * (8 + 26 * k)) * (u >= 1 ? 1 : 0), w = im.width * 0.8 * pulse, h = im.height * 0.8 * pulse
                c.imageSmoothingEnabled = false; if (u >= 1) glow(c, x, y - 26, 46 + 30 * k, 0.3 + 0.5 * k, 'f'); c.drawImage(im, x - w / 2, y - h + 8, w, h); return }
            if (o.fire) { const x = o.x, y = o.y; c.fillStyle = '#2a2018'; c.fillRect(x - 22, y - 6, 44, 9); c.fillStyle = '#4a3420'; c.fillRect(x - 18, y - 10, 36, 6); for (let i = 0; i < 5; i++) { const u = fr(t * 1.4 + i * 0.2), h = 30 * (1 - u); c.fillStyle = `rgba(255,${200 - 120 * u | 0},${70 - 60 * u | 0},${1 - u})`; c.fillRect(x - 12 + i * 5 + Math.sin(t * 7 + i) * 2, y - 12 - u * 34, 6, 6 + h * 0.3) } return }
            if (o.wreck) { if (!B.wreck || !IM.sleigh) return; const im = IM.sleigh; c.save(); c.translate(o.x, o.y); c.rotate(-0.16); c.imageSmoothingEnabled = false; c.drawImage(im, -im.width / 2, -im.height + 22); c.restore(); glow(c, o.x - 60, o.y - 50, 60, 0.25 + 0.1 * Math.sin(t * 8), 'f'); return }
            if (o.ob) {
                const A = o.deco ? null : OBSART[o.ob], im = IM[o.ob]; if (!im) return; const s = A ? A[1] : o.deco, w = im.width * s, h = im.height * s, oy = A ? A[2] : 8; c.imageSmoothingEnabled = false
                if (o.bi >= 0) { // 鐘：敲響的瞬間搖一下、發金光；煤暴中顯示圈裡的人數
                    const dt2 = B.t - B.bellT[o.bi], sw = dt2 < 2 ? Math.sin(dt2 * 14) * 0.12 * (1 - dt2 / 2) : 0
                    if (B.rung[o.bi] && (B.storm || dt2 < 3)) glow(c, o.x, o.y - 70, 120, 0.5, 'g')
                    c.save(); c.translate(o.x, o.y - h + oy); c.rotate(sw); c.drawImage(im, -w / 2, 0, w, h); c.restore()
                    if (B.storm && !B.rung[o.bi] && B.bellTx && B.bellTx[o.bi]) label(c, B.bellTx[o.bi], o.x, o.y - h - 2, '#ffe08a'); else if (B.storm && B.rung[o.bi]) label(c, '已敲響・聖光裡安全', o.x, o.y - h - 2, '#cfe8ff')
                    return
                }
                c.drawImage(im, o.x - w / 2, o.y - h + oy, w, h)
                if (o.ob === 'gate') { c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.14 + 0.08 * Math.sin(t * 3); c.drawImage(im, o.x - w / 2, o.y - h + oy, w, h); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
                return
            }
            const hidden = B.cin && B.cin.u > 0.1 && B.cin.u < 0.86
            if (o.lod === 1) { // 簡化的身影（不多載圖頁、不畫名字；mateLite 畫對方自己的職業）；倒地、被冰封的人照樣標出來
                E.mateLite(o)
                if (o.down) label(c, '倒地', o.x, o.y - 70, '#ff9a7a'); else if (o.fz) iceOn(c, o, true)
                return
            }
            const sp = E.sprOf(o.cls, o.skin); let act, frm
            if (o.down) { act = 'death'; const n = E.nfOf(sp, 'death'); frm = Math.min(n - 1, Math.floor(o.dt / 0.9 * n)) }
            else if (o.fz) { act = 'idle'; frm = 0 }
            else if (o.atk && !hold()) { act = o.moving && E.nfOf(sp, 'runatk') ? 'runatk' : 'attack'; const n = E.nfOf(sp, act); frm = Math.floor(o.at * n / 0.3) % n }
            else { act = o.moving ? 'walk' : 'idle'; const n = E.nfOf(sp, act); frm = Math.floor(o.at * (o.moving ? 10 * n / 6 : n * 1.25)) % n }
            if (o.cast > 0 && !B.low) { c.globalCompositeOperation = 'lighter'; const col = (E.CLASSES[o.cls] || {}).c || '#fff', r = 30 + (1.2 - o.cast) * 70; c.strokeStyle = col; c.globalAlpha = clamp(o.cast, 0, 1) * 0.8; c.lineWidth = 5; c.beginPath(); c.ellipse(o.x, o.y - 6, r, r * 0.6, 0, 0, TAU); c.stroke(); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over' }
            E.dyeSet(o.skin ? 0 : o.dy); E.drawSpr(sp, act, o.dir, frm, o.x, o.y); E.dyeSet(0)
            if (o.down) { ringBar(c, o.x, o.y - 66, o.hp / 100, '#8fe08a'); label(c, '靠近救援', o.x, o.y - 84, '#ff9a7a') }
            else if (o.fz) iceOn(c, o, false)
            else if (o.nm && !hidden) {
                const w = 40, y = o.y - 74
                c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
                c.strokeText(o.name, o.x, y - 4); c.fillStyle = '#bfe4ff'; c.fillText(o.name, o.x, y - 4)
                c.fillStyle = '#000a'; c.fillRect(o.x - w / 2, y, w, 5); c.fillStyle = o.hp > 35 ? '#6fd66a' : '#ff5a3a'; c.fillRect(o.x - w / 2 + 1, y + 1, (w - 2) * o.hp / 100, 3)
            }
        }
        function iceOn(c, o, far) { const im = IM.ice; if (im) { const w = im.width * 0.82, h = im.height * 0.82; c.imageSmoothingEnabled = false; c.globalAlpha = 0.92; c.drawImage(im, o.x - w / 2, o.y - h + 14, w, h); c.globalAlpha = 1 } ringBar(c, o.x, o.y - 104, o.hp / 100, '#9fe0ff'); label(c, far ? '冰封' : '靠近拆開', o.x, o.y - 122, '#9fe0ff') }
        const under = () => { }, over = () => { }
        function hud() {
            const S = B.S, G = E.G; let info = '正在連接戰場…'
            const c = E.net()
            if (S) {
                const n = S.pl.length / 5
                if (S.st === ST.GATHER) info = `營火集結・${n} 人　${Math.max(0, Math.ceil(-B.t - B.intro))} 秒後黑雪橇抵達`
                else if (S.st === ST.INTRO) info = '永夜降臨……'
                else if (S.st === ST.FIGHT) info = (S.m === 's' ? `永夜煤暴：鐘 ${S.bl ? S.bl.filter((v) => v >= 100).length : 0} / ${S.bk || 4}` + (S.bw > 0 ? `　剩 ${Math.ceil(S.bw)} 秒` : '') : S.m === 'c' ? '被鐘聲震暈！傷害 ×2' : S.m === 'r' ? '他回到廣場中央……' : PHN[S.ph] + (S.en > 0 ? '・煤心狂怒' : '')) + `　・　${n} 人` + (S.sn != null && S.m === 'g' ? `　⚠ ${Math.ceil(S.sn)} 秒後永夜煤暴` : '') + (B.limit - B.t < 60 ? '　⚠ 永夜就要吞沒一切了' : '')
                else info = S.st === ST.WIN ? '淨化成功' : '永夜未散'
            }
            if (!c || !c.online) info = '⚠ 連線中斷，正在重新連線…'; else if (S && performance.now() - B.lastS > 4000 && !B.ended) info = '⚠ 戰場訊號中斷，等待恢復…'
            const el = $('#raidInfo'); if (el.textContent !== info) el.textContent = info
            if (S && S.st === ST.FIGHT && G.boss) { const nm = NAME + (S.vu ? '・震暈' : S.en > 0 ? '・狂怒' : ''); if ($('#bossname').textContent !== nm) $('#bossname').textContent = nm }
        }
        function menu() { if (!B || B.shown) return; if (confirm(B.ended ? '返回村莊？' : '離開永夜雪原？\n離開後可以在進場時間內從入口回來；已經累積的貢獻會保留。')) E.enterTown(true) }

        return { is, on, chipHtml, card, marks, townTick, townDraw, enter, art, setup, stop, msg, tick, ent, move, hit, hold, under, over, list, mate, souls, top, ground, clock, key, menu, quit: menu, draw, get B() { return B }, dbg: { IM, take, applyEv, spr } }
    }
})()
