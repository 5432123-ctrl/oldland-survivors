// 共用的 BUFF／DEBUFF 狀態列（P1-03，2026-12-29）：單列，左邊增益（圓形・▲）、右邊減益（八角形・▼）。
//   這支只「讀取」戰鬥狀態再畫出來：不寫入 G、不計算傷害、不送網路。沒有載入、讀取出錯、關掉，戰鬥結果都一樣。
//   團本伺服器（tools/raidsrv/engine.mjs）不載入這支；game.js 的掛鉤在沒有它的時候什麼都不做。
//
// ── 其他檔案要顯示一個狀態，只要登記一筆（同一個 key 後登記的取代先登記的）。
//   寫在模組的建立函式裡（那時這支一定載入好了），前面一定要有 if (window.OL_ST)：團本伺服器沒有這支。
//   if (window.OL_ST) OL_ST.add({
//     key: 'wb_burn',            // 不重複的代號
//     kind: 'debuff',            // 'buff' 左邊｜'debuff' 右邊
//     name: '龍焰侵蝕', g: '焰', c: '#ff8a4a',   // 名稱、圖示字、顏色（和技能圖示同一種寫法）；或 img: 圖片路徑
//     desc: '說明一句話',         // 點圖示時看到；不寫死數字。可以是 (G) => 字串
//     pri: 80,                   // 越大越靠外側、越晚被收進「+N」（預設 50）
//     read: (G, E) => ({ t: 剩餘秒數, T: 總秒數, n: 層數, max: 層數上限, warn: 要不要警示 })
//   })
//   read 的回傳：沒有這個狀態＝0／false／null；只有剩餘秒數＝直接回傳數字；沒有時間、只要顯示「有」＝true。
//     T 可以不給：狀態開始（或被延長）那一刻的剩餘秒數就是總秒數。
//     warn 為真＝加上「!」、放大、閃動，而且排到同一側的最前面（給累積型 DEBUFF 快到頂的時候用）。
//   aura: true ＝站在範圍裡才有、每一小段時間刷新一次的狀態：不顯示秒數，離開後多留 0.35 秒避免閃爍。
//   min: 秒 ＝剩餘時間到這麼長才開始顯示（濾掉很短的保護時間）。
(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    const CSS = `
#olst{--s:30px;position:absolute;left:50%;bottom:calc(72px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);width:min(440px,calc(100vw - 16px));height:var(--s);display:flex;justify-content:space-between;gap:12px;pointer-events:none;z-index:2;font-family:"Trebuchet MS","Microsoft JhengHei",sans-serif}
#olst.hidden{display:none}
#hunthud:not(.hidden)~#olst{bottom:calc(114px + env(safe-area-inset-bottom,0px))}
#olst .sd{display:flex;gap:5px;flex:none}#olst .sd.d{flex-direction:row-reverse}
#olst .it{position:relative;width:var(--s);height:var(--s);flex:none}#olst .it.off{display:none}
#olst.tap .it{pointer-events:auto;cursor:pointer}
#olst .fr{position:absolute;inset:0;overflow:hidden;display:flex;align-items:center;justify-content:center;font-size:calc(var(--s)*.5);font-weight:bold;line-height:1;text-shadow:0 1px 2px #000,0 0 3px #000}
#olst .fr img{width:calc(var(--s)*.78);height:calc(var(--s)*.78);object-fit:contain;image-rendering:pixelated}
#olst .b .fr{border-radius:50%;background:#1d2a1c;box-shadow:inset 0 0 0 2px #a5d98a,0 0 3px #000}
#olst .d .fr{clip-path:polygon(29% 0,71% 0,100% 29%,100% 71%,71% 100%,29% 100%,0 71%,0 29%);background:#ff7a5a}
#olst .d .fr::before{content:"";position:absolute;inset:2.5px;clip-path:inherit;background:#3a0f12}
#olst .fr>span{position:relative;z-index:1;display:flex;align-items:center;justify-content:center}
#olst .fr::after{content:"";position:absolute;inset:0;border-radius:inherit;background:conic-gradient(#0000 calc(var(--k,20)*5%),#000000b0 0)}
#olst .mk{position:absolute;left:-3px;top:-3px;width:11px;height:11px;filter:drop-shadow(0 0 1px #000) drop-shadow(0 0 1px #000)}
#olst .mk::before{content:"";position:absolute;inset:1px;background:#a8f08a;clip-path:polygon(50% 0,100% 100%,0 100%)}
#olst .d .mk::before{background:#ff8a70;clip-path:polygon(0 0,100% 0,50% 100%)}
#olst .n,#olst .t{position:absolute;font-weight:bold;font-size:11px;line-height:13px;font-variant-numeric:tabular-nums;white-space:nowrap;text-shadow:0 1px 0 #000,0 -1px 0 #000,1px 0 0 #000,-1px 0 0 #000,0 0 3px #000}
#olst .n{right:-4px;top:-5px;min-width:13px;padding:0 3px;border-radius:7px;background:#000d;color:#ffe07a;text-align:center;text-shadow:none}
#olst .t{left:50%;bottom:-6px;transform:translateX(-50%);color:#fff}
#olst .n:empty,#olst .t:empty{display:none}
#olst .end .fr{animation:olstE .5s linear infinite alternate}#olst .end .t{color:#ffd24a}@keyframes olstE{to{opacity:.45}}
#olst .warn{z-index:1;animation:olstW .4s ease-in-out infinite alternate}@keyframes olstW{from{transform:scale(1.06)}to{transform:scale(1.2)}}
#olst .warn .fr{background:#fff}#olst .d.warn .fr::before,#olst .d .warn .fr::before{background:#b01818}
#olst .warn .mk{width:13px;height:15px;left:-4px;top:-6px;filter:none}#olst .warn .mk::before{content:"!";inset:0;clip-path:none;border-radius:4px;background:#ffe14a;color:#a00;font:bold 13px/15px sans-serif;text-align:center}
#olst .more .fr{border-radius:7px;clip-path:none;background:#14110de6;box-shadow:inset 0 0 0 1.5px #b9a87a;color:#ffe9a8;font-size:calc(var(--s)*.42)}
#olst .more .fr::before,#olst .more .fr::after,#olst .more .mk{display:none}
#olsttip{position:absolute;bottom:calc(100% + 12px);max-width:min(250px,calc(100vw - 24px));width:max-content;padding:6px 10px;border-radius:6px;border:1px solid #a5d98a;background:#14110df2;color:#e9dfc6;font-size:12.5px;line-height:1.45;text-align:left;pointer-events:none}
#olsttip.b{left:0}#olsttip.d{right:0;border-color:#ff7a5a}#olsttip.hidden{display:none}
#olsttip b{display:block;font-size:13.5px;color:#c8f5b0}#olsttip.d b{color:#ffb09a}#olsttip b i{font-style:normal;font-weight:normal;font-size:12px;color:#cfc4a8;margin-left:6px}
#hud.watch #olst{display:none}
@media (pointer:coarse){#olst{--s:27px;left:14px;transform:none;bottom:calc(100px + env(safe-area-inset-bottom,0px));width:min(340px,calc(100vw - 146px))}#hunthud:not(.hidden)~#olst{bottom:calc(100px + env(safe-area-inset-bottom,0px))}}
@media (pointer:coarse) and (max-height:500px){#olst,#hunthud:not(.hidden)~#olst{left:calc(264px + env(safe-area-inset-left,0px));bottom:calc(53px + env(safe-area-inset-bottom,0px));width:min(340px,calc(100vw - 424px - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px)))}}
`
    const DEF = new Map() // 登記順序＝同優先順序時的排列順序
    const S = { on: true, E: null, G: null, el: null, side: null, w: 0, cap: 0, dirty: true, dom: 0, n: 0, last: -1e9, tip: null, down: null, view: { b: [], d: [], hb: [], hd: [] } }
    const GAP = 5, MID = 12, MS = 90, HOLD = 0.35 // 更新間隔（真實毫秒）：遊戲每 0.1 秒呼叫一次；補打時同一瞬間會呼叫很多次，這裡擋掉

    // ── 登記
    function add(d) {
        if (!d || !d.key || typeof d.read !== 'function' || (d.kind !== 'buff' && d.kind !== 'debuff')) { console.warn('OL_ST：登記的資料不完整', d && d.key); return false }
        DEF.set(d.key, { d, buff: d.kind === 'buff', pri: d.pri === undefined ? 50 : +d.pri || 0, i: DEF.has(d.key) ? DEF.get(d.key).i : ++S.n, on: false, bad: 0, t: 0, T: 0, n: 0, max: 0, warn: false, until: -1, timed: false })
        return true
    }
    const remove = (k) => DEF.delete(k)

    // ── 讀取（只讀不寫；一個狀態讀取出錯不影響其他狀態，連續出錯就不再讀它）
    const num = (v) => (Number.isFinite(+v) ? +v : 0)
    function readOne(o, G) {
        let v = null
        if (o.bad < 5) try { v = o.d.read(G, S.E) } catch (e) { if (++o.bad === 1) console.warn('OL_ST', o.d.key, e) }
        const ob = v && typeof v === 'object', timed = !o.d.aura && (ob ? v.t !== undefined && v.t !== null : typeof v === 'number'), t = timed ? num(ob ? v.t : v) : 0
        let act = ob ? (timed ? t > 0 : true) : !!v && (!timed || t > 0)
        if (act && timed && !o.on && o.d.min && t < o.d.min) act = false
        if (act) {
            const n = ob ? num(v.n) : 0
            if (timed) o.T = ob && num(v.T) > 0 ? Math.max(num(v.T), t) : !o.on || t > o.t + 0.15 ? t : o.T
            o.on = true; o.t = t; o.timed = timed; o.n = n; o.max = ob ? num(v.max) : 0; o.warn = !!(ob && v.warn); o.until = G.t + HOLD
        } else if (o.on && !(o.d.aura && G.t < o.until && G.t > o.until - 1)) { o.on = false; o.warn = false; o.t = o.T = 0 }
        return o.on
    }
    const byPri = (a, b) => (b.warn ? 1 : 0) - (a.warn ? 1 : 0) || b.pri - a.pri || a.i - b.i
    // 位置分配：先滿足減益，但增益有東西時至少留一格給它（顯示一個，或顯示「+N」）
    function split(nb, nd, cap) {
        const d = Math.min(nd, Math.max(1, cap - (nb ? 1 : 0))), b = Math.min(nb, Math.max(0, cap - d))
        return [b, d]
    }

    // ── 畫面：格子一次建好重複使用，只改有變的部分
    function mkIt() {
        const el = document.createElement('div'); el.className = 'it off'
        el.innerHTML = '<div class="fr"><span></span></div><i class="mk"></i><u class="n" style="text-decoration:none"></u><s class="t" style="text-decoration:none"></s>'
        const q = (s) => el.querySelector(s); return { el, fr: q('.fr'), ic: q('.fr span'), n: q('.n'), t: q('.t'), key: '', cls: 'it off', k: -1, tx: '', nx: '', o: null, more: 0 }
    }
    function build() {
        const hud = document.getElementById('hud'); if (!hud) return false
        const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st)
        const el = document.createElement('div'); el.id = 'olst'; el.className = 'hidden'; el.setAttribute('aria-label', '狀態')
        el.innerHTML = '<div class="sd b"></div><div class="sd d"></div><div id="olsttip" class="hidden"></div>'
        hud.appendChild(el); S.el = el; S.tipEl = el.lastChild; S.side = { b: { el: el.children[0], it: [] }, d: { el: el.children[1], it: [] } }
        addEventListener('resize', () => { S.dirty = true }); addEventListener('pointerdown', down, { capture: true, passive: true }); addEventListener('pointerup', up, { capture: true, passive: true })
        return true
    }
    function measure() {
        S.dirty = false; const w = S.el.clientWidth, s = S.side.b.el.clientHeight || 30; if (!w) { S.dirty = true; return }
        S.w = w; S.cap = Math.max(2, Math.floor((w - MID + GAP) / (s + GAP)))
    }
    const secs = (t) => (t >= 99.5 ? Math.ceil(t / 60) + 'm' : String(Math.max(1, Math.ceil(t - 0.02))))
    const stk = (n) => (n > 0 ? (n > 999 ? '999' : String(Math.floor(n))) : '')
    function setIt(c, o, more) {
        let cls = 'it', k = 20, tx = '', nx = ''
        const key = more ? '+' : o.d.key
        if (more) cls += ' more'
        else {
            if (o.timed) { k = Math.max(0, Math.min(20, Math.ceil((o.t / (o.T || 1)) * 20))); tx = secs(o.t); if (o.t <= Math.min(3, o.T * 0.5)) cls += ' end' }
            else if (o.max > 0) k = Math.max(0, Math.min(20, Math.ceil((o.n / o.max) * 20))) // 沒有時間的累積型：外圈顯示離上限多遠
            nx = stk(o.n); if (o.warn) cls += ' warn'
        }
        if (c.key !== key || c.more !== more || (o && c.o !== o)) {
            c.key = key; c.more = more; c.o = o; S.dom++
            if (more) { c.ic.textContent = '+' + more; c.ic.style.color = '' }
            else if (o.d.img) { c.ic.textContent = ''; const im = document.createElement('img'); im.alt = ''; im.src = o.d.img; c.ic.appendChild(im) }
            else { c.ic.textContent = o.d.g || String(o.d.name || '?').slice(0, 1); c.ic.style.color = o.d.c || '#fff' }
        }
        if (cls !== c.cls) { c.cls = cls; c.el.className = cls; S.dom++ }
        if (k !== c.k) { c.k = k; c.fr.style.setProperty('--k', k); S.dom++ }
        if (tx !== c.tx) { c.tx = tx; c.t.textContent = tx; S.dom++ }
        if (nx !== c.nx) { c.nx = nx; c.n.textContent = nx; S.dom++ }
    }
    function drawSide(sd, list, room, hid) {
        const over = list.length > room, show = over ? Math.max(0, room - 1) : list.length, tot = over ? show + (room > 0 ? 1 : 0) : show
        while (sd.it.length < tot) { const c = mkIt(); sd.it.push(c); sd.el.appendChild(c.el) }
        for (let i = 0; i < sd.it.length; i++) {
            const c = sd.it[i]
            if (i < show) setIt(c, list[i], 0)
            else if (i < tot) setIt(c, null, list.length - show)
            else if (c.cls !== 'it off') { c.cls = c.el.className = 'it off'; c.key = ''; c.o = null; S.dom++ }
        }
        hid.length = 0; if (over) for (let i = show; i < list.length; i++) hid.push(list[i])
    }
    function hide() { if (S.el && !S.hid) { S.hid = true; S.el.classList.add('hidden'); tipOff() } }
    // game.js 的 hudDraw 每 0.1 秒（遊戲時間）呼叫一次；force：測試用，不管間隔
    function tick(force) {
        const E = S.E, G = E && E.G; if (!E) return
        if (!S.on || !G || G.ghost || G.demo || G.pvp || !G.p || G.p.dead || G.over) { hide(); return } // 觀戰（只有畫面、沒有對方的狀態）、選角示範、競技場、倒地：不顯示
        const now = performance.now(); if (force !== true && now - S.last < MS && now >= S.last) return
        S.last = now
        if (!S.el && !build()) return
        if (S.G !== G) { S.G = G; for (const o of DEF.values()) { o.on = false; o.t = o.T = 0; o.until = -1; o.bad = 0 } } // 新的一場
        const V = S.view; V.b.length = V.d.length = 0
        for (const o of DEF.values()) if (readOne(o, G)) (o.buff ? V.b : V.d).push(o)
        if (!V.b.length && !V.d.length) { hide(); return }
        if (S.hid !== false) { S.hid = false; S.el.classList.remove('hidden'); S.dirty = true }
        if (S.dirty) measure()
        V.b.sort(byPri); V.d.sort(byPri)
        const cap = S.cap || 6, [rb, rd] = split(V.b.length, V.d.length, cap)
        drawSide(S.side.b, V.b, rb, V.hb); drawSide(S.side.d, V.d, rd, V.hd)
        const ai = !!(E.driving && E.driving()); if (ai !== S.ai) { S.ai = ai; S.el.classList.toggle('tap', ai) } // 自動狩獵中點戰場＝接手，所以只有這時圖示自己接住點擊；手動時圖示完全穿透，搖桿照常
        tipDraw(now)
    }

    // ── 點圖示看說明：只看「快速點一下、沒有移動」，不攔截事件，搖桿與翻滾照常收到。第二根手指點戰場是翻滾，不當成點圖示
    const hit = (x, y) => {
        if (!S.el || S.hid) return null
        for (const k of ['b', 'd']) for (const c of S.side[k].it) { if (!c.key) continue; const r = c.el.getBoundingClientRect(); if (x >= r.left - 3 && x <= r.right + 3 && y >= r.top - 6 && y <= r.bottom + 7) return { k, c } }
        return null
    }
    function down(e) {
        S.down = null; if (!e.isPrimary || !S.el || S.hid || !e.target || !(e.target.id === 'game' || S.el.contains(e.target))) return
        const h = hit(e.clientX, e.clientY); if (h) S.down = { h, id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() }
    }
    function up(e) {
        const d = S.down; S.down = null; if (!d || e.pointerId !== d.id || performance.now() - d.at > 400 || Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 12) return
        const key = d.h.c.key; if (!key || (S.tip && S.tip.key === key && S.tip.k === d.h.k)) { tipOff(); return }
        S.tip = { k: d.h.k, key, end: performance.now() + 4000, h: '' }; tipDraw(performance.now())
    }
    function tipOff() { if (S.tip) { S.tip = null; S.tipEl.className = 'hidden' } }
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m])
    const word = (o) => [o.n > 0 ? (o.max > 0 ? `${stk(o.n)} / ${o.max}` : `${stk(o.n)} 層`) : '', o.timed ? `剩 ${secs(o.t)} 秒`.replace('m 秒', ' 分鐘') : ''].filter(Boolean).join('・')
    function tipDraw(now) {
        const T = S.tip; if (!T) return
        const more = T.key === '+', hid = T.k === 'b' ? S.view.hb : S.view.hd, o = more ? null : DEF.get(T.key)
        if (now > T.end || (more ? !hid.length : !o || !o.on)) { tipOff(); return }
        let h
        if (more) h = `<b>${T.k === 'b' ? '▲ 其他增益' : '▼ 其他減益'}</b>` + hid.map((x) => esc(x.d.name) + (word(x) ? `（${word(x)}）` : '')).join('、')
        else { let ds = o.d.desc; if (typeof ds === 'function') try { ds = ds(S.E.G) } catch (_) { ds = '' } h = `<b>${o.buff ? '▲' : '▼'} ${esc(o.d.name)}<i>${word(o)}</i></b>${esc(ds)}` }
        if (h !== T.h) { T.h = h; S.tipEl.innerHTML = h; S.tipEl.className = T.k; S.dom++ }
    }

    // ───────────────────────── 現有的戰鬥狀態 ─────────────────────────
    // 不列在這裡的（畫面上已經有，不重複）：變身（#tfbar）、戰地寶箱的 BUFF 與技能等級（左上角的圖示）、入體魂魄（身邊的靈體）、
    //   魔力護盾／聖盾／魂盾／見切架式／心眼／魂魄（畫在角色身上）、血債（生命條）、聖光護盾（角色腳下的生命條）、提燈與魂火灼傷（魂燈上的進度與秒數）。
    const left = (f) => (G) => (G[f] > G.t ? G[f] - G.t : 0) // 存「到什麼時候」的狀態
    const secsOf = (f) => (G) => (G[f] > 0 ? G[f] : 0) // 存「剩幾秒」的狀態
    const B = (key, name, g, c, pri, desc, read, o) => add({ key, kind: 'buff', name, g, c, pri, desc, read, ...o })
    const D = (key, name, g, c, pri, desc, read, o) => add({ key, kind: 'debuff', name, g, c, pri, desc, read, ...o })
    const AURA = { aura: true }
    // 共用
    B('ult', '能量技', '技', '#ffe27a', 95, () => { const n = S.E.ult && S.E.ult(); return (n ? `「${n}」` : '能量技') + '施放中' }, secsOf('ovT'))
    B('god', '無敵', '無', '#ffffff', 98, '暫時不會受到傷害', (G) => (G.p.god > 0 && G.p.god < 30 ? G.p.god : 0), { min: 1.05 })
    B('king', '霸王之怒', '怒', '#ffb04a', 60, '擊敗精英或王之後，傷害提高', secsOf('kingT'))
    B('forge', '熔爐之火', '爐', '#ffb070', 59, '擊敗精英或王之後，傷害提高（凜冬熔爐套裝）', left('fsT'))
    B('wall', '不滅壁壘', '壁', '#9fe0ff', 88, '受到的傷害大幅降低', left('awWallT'))
    B('star', '星輝共鳴', '星', '#ffe9a8', 40, '層數越多傷害越高；被王的重擊或環境攻擊打中會減少一層', (G) => (G.aw && G.awStar > 0 ? { n: G.awStar, max: G.aw.starMax } : 0))
    B('soulN', '噬魂', '噬', '#9dffc0', 30, '累積擊殺，傷害逐漸提高', (G) => { const n = Math.min(25, Math.floor((G.soulN | 0) / 40)); return n > 0 ? { n, max: 25 } : 0 })
    // 騎士・聖騎士・闇騎士
    B('gold', '金身強化', '金', '#ffe27a', 80, '傷害提高', (G) => (G.p.gold > 0 ? G.p.gold : 0))
    B('bub', '保護罩', '盾', '#8fd0ff', 85, '受到的傷害降低', (G) => (G.p.bub > 0 ? G.p.bub : 0))
    B('flame', '煉獄劍', '炎', '#ff9a4a', 55, '普攻附帶點燃', secsOf('flameT'))
    B('aegis', '神聖壁壘', '壁', '#ffd766', 86, '聖盾吸收傷害，結束或被打破時爆發', secsOf('aegT'))
    B('oath', '不滅誓約', '誓', '#ffd04a', 87, '受到的傷害降低', secsOf('oathT'))
    B('sanct', '祝福聖域', '域', '#fff0a8', 70, '站在聖域裡：持續回復、受到的傷害降低', (G) => G.sancIn > G.t || G.blessT > G.t, AURA)
    B('blade', '血刃', '血', '#ff5a7a', 56, '普攻範圍變大並造成流血', secsOf('bladeT'))
    B('fiend', '魔人化', '魔', '#ff6a9a', 78, '傷害提高，命中時吸取生命', secsOf('fiendT'))
    B('scythe', '死神降臨', '鐮', '#9ad8ff', 57, '靈魂鐮刀環繞身邊', secsOf('scyT'))
    // 法師二轉
    B('icearm', '冰甲', '甲', '#bfe8ff', 84, '受到的傷害降低', left('iceT'))
    B('throne', '冰封王座', '座', '#8fe4ff', 72, '站在冰霜領域裡：受到的傷害降低', (G) => G.throneT > G.t, AURA)
    B('ritual', '黑魔儀式', '儀', '#b07aff', 71, '站在法陣裡：傷害提高', (G) => G.ritIn > G.t, AURA)
    B('hymn', '祝福聖歌', '歌', '#ffd766', 79, '傷害提高並持續回復', left('hymnT'))
    B('hymnA', '聖歌庇佑', '歌', '#ffe9a8', 69, '站在聖靈使的祝福裡：傷害提高', (G) => G.cbT > G.t && !(G.hymnT > G.t), AURA)
    B('grace', '神之恩典', '恩', '#fff6d0', 68, '技能冷卻加快', (G) => G.hasteT > G.t, AURA)
    B('holy', '神佑', '佑', '#fff0a8', 83, '受到的傷害降低', left('hbT'))
    // 弓手與二轉
    B('quick', '疾射', '疾', '#9be36a', 54, '翻滾後射擊加快', (G) => (G.bc === 'archer' && G.quickT > 0 ? G.quickT : 0))
    B('tempo', '節奏', '奏', '#8dffb4', 45, '連續射擊累積，越高射得越快；停手會消退', (G) => (G.ssT >= 1 && !(G.ovT > 0) ? { n: Math.floor(G.ssT + 1e-6), max: 10 } : 0))
    B('frenzy', '血之狂熱', '狂', '#ff4a6a', 58, '射擊加快', left('baFz'))
    B('pact', '血契', '契', '#ff7a8a', 53, '取回的血債增加', left('baPact'))
    // 武士與二轉
    B('dance', '劍舞', '舞', '#ffb0c8', 62, '靈劍環繞身邊', secsOf('danceT'))
    B('zen', '明鏡止水', '鏡', '#8fe9ff', 77, '傷害提高', secsOf('zenT'))
    B('draw', '拔刀', '拔', '#fff0d0', 52, '下一刀是拔刀，傷害提高', secsOf('stepT'))
    B('flow', '流水之構', '構', '#a8e4ff', 76, '斬落進入架式範圍的投射物，碰觸傷害降低', left('ksFlow'))
    B('molt', '蟬蛻', '蟬', '#b8d8ff', 75, '看破攻擊不消耗心眼', left('ksMolt'))
    B('sha', '殺氣', '殺', '#ff6a4a', 65, '越高出手越快；停手會消退', (G) => (G.asK >= 30 ? { n: G.asK, max: 100 } : 0))
    B('karma', '業', '業', '#ff9a6a', 66, '能量技期間累積，結束時一次釋放', (G) => (G.ovT > 0 && G.asKm > 0 ? { n: G.asKm } : 0))
    B('field', '修羅場', '場', '#ff5a3a', 70, '站在修羅場裡：殺氣累積更快、不會消退', (G) => G.asFieldIn > G.t, AURA)
    // 減益
    D('slow', '緩速', '緩', '#c8f08a', 70, '移動變慢。在凋零瘴氣裡還會持續受傷，盡快離開', (G) => G.p.slowT > 0, AURA)
    D('pull', '牽引', '引', '#c79bff', 75, '被死亡漩渦拉向中心，翻滾可以掙脫', (G) => G.p.pulled > 0, AURA)
    D('cold', '寒氣', '寒', '#a8e4ff', 60, '過半會變慢並持續失去生命，滿了會凍傷。靠近火源取暖，或翻滾抖落', (G) => { const C = G.c4; return C && !(C.frT > 0) && C.fr >= 10 ? { n: C.fr, max: 100, warn: C.fr >= 80 } : 0 })
    D('bite', '凍傷', '凍', '#d8f2ff', 90, '移動大幅變慢並快速失去生命', (G) => (G.c4 && G.c4.frT > 0 ? G.c4.frT : 0))
    // 團本（B.S＝戰況；S.t＝戰況時間）
    const RB = (G, E) => { const R = G.raid && !G.wb && E.RAID, b = R && R.B; return b && b.S && !b.S.res ? b : null }
    D('r_bind', '束縛', '縛', '#e8cf9a', 92, '被鎖鏈困住，不能移動。等隊友靠近解開', (G, E) => { const b = RB(G, E), m = b && b.S.m; return m && b.bound && m.k === 'chain' ? { t: m.t1 - b.S.t, T: m.t1 - m.t0 } : 0 })
    D('r_mark', '集合點名', '集', '#8fc8ff', 91, '王鎖定了你。等隊友站進藍圈一起分攤', (G, E) => { const b = RB(G, E), m = b && b.S.m; return m && m.k === 'stk' && m.s === b.me ? { t: m.t1 - b.S.t, T: m.t1 - m.t0 } : 0 })
    for (const [i, g, c, ds] of [[1, '明', '#fff2b0', '時間到之前站進燈光裡'], [2, '暗', '#c79aff', '時間到之前離開所有燈光']]) D('r_scale' + i, '魂秤・' + g, g, c, 91, ds, (G, E) => { const b = RB(G, E), m = b && b.S.m; return m && m.k === 'scale' && m.mk && m.mk[b.me] === i ? { t: m.t1 - b.S.t, T: m.t1 - m.t0 } : 0 })

    window.OL_ST = {
        add, remove, has: (k) => DEF.has(k), keys: () => [...DEF.keys()], attach(E) { S.E = E; return window.OL_ST }, tick, split,
        get on() { return S.on }, set on(v) { S.on = !!v; if (!S.on) hide() }, // 關掉只是不畫（測試與除錯用）
        _s: S, _def: DEF
    }
})()
