// 村莊小瑪莉（P0-20C，正式開服優化）。結果全部由伺服器決定（supabase/schema.sql 的 vw_spin），這支只負責機台、演出與把新的存檔換上來。
//   開放與獎池：進村莊問一次 vw_state（5 分鐘內不重複問）；沒開放時機台不出現，所有掛鉤都不動作。戰鬥中不連線。
//   盤面：外圈 16 格，每種獎項至少一格（最多 16 種，伺服器會擋），各占幾格只是擺設，真正的機率寫在「機率」頁（直接讀伺服器的獎池）。燈停在伺服器給的獎項上，不做假的「差一格」。
//   一次 10 下是同一個請求；沒收到回應時保留請求代號，再按一次會拿到原本的結果，不會多扣一次。
'use strict'
window.OL_VWHEEL = (E) => {
    const V = { info: null, at: 0, q: null, ld: 0, im: null, obj: null, busy: false, pend: null, w: null, ring: [], pos: 0, run: null, odds: false, fast: false, last: null }
    try { V.fast = localStorage.getItem('ol_vw_fast') === '1' } catch (_) { }
    const M = { x: 1300, y: 660, w: 115, h: 134, ax: 57.5, ay: 115, r: 44 } // 機台：圖 144×168 以 0.8 倍畫；腳底＝石座中心
    V.obj = { k: 3, img: 'vwheel', t: { w: M.w, h: M.h, ax: M.ax, ay: M.ay, r: M.r }, x: M.x, y: M.y }
    const WHY = { net: '連線不穩，再按一次會接續同一次的結果。', ops: '目前暫停開放。', off: '目前沒有開放。', stale: '進度正在同步，請再按一次。', gold: '金幣不夠。', restart: '遊戲已更新，請重新整理頁面。', banned: '這個帳號目前無法使用。', bad: '次數不正確。' }
    const fmt = (n) => (+n || 0).toLocaleString('en-US'), el = (s) => document.querySelector(s), QN = ['白', '綠', '藍', '紫', '紅', '金']
    const newKey = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12))
    const on = () => !!(V.info && V.info.on), ready = () => on() && V.ld === 2

    // ── 開放狀態與村莊裡的機台
    function load() {
        if (V.ld) return; V.ld = 1
        Promise.resolve(E.webpReady).then(() => E.fetchImg(E.aurl('props/town-vwheel-144x168.png'))).then((im) => { V.im = im; E.IMG.vwheel = im; V.ld = 2 }, () => { V.ld = 0 })
    }
    async function state() {
        try { V.info = await E.rpc('vw_state', {}); V.at = Date.now() } catch (e) { V.at = Date.now() + (E.noFn(e) ? 3600e3 : -240e3); if (E.noFn(e)) V.info = null } // 伺服器還沒有這個函式：一小時內不再問；連線失敗：一分鐘後再問
        if (on()) load(); else if (V.w) close()
        return V.info
    }
    function town() { if (E.acct() && !V.q && Date.now() - V.at > 300e3) V.q = state().finally(() => { V.q = null }) }
    function townList(list, L, Tp, vw, vh) { if (ready() && !(M.x < L - 90 || M.x > L + vw + 90 || M.y < Tp - 20 || M.y > Tp + vh + 140)) list.push(V.obj) }
    const collide = (p, push) => { if (ready()) push(p, M.x, M.y, M.r) }
    function townFx(t) { if (!ready()) return; const a = 0.34 + 0.05 * Math.sin(t * 2.1); E.scnGlow(M.x - 43, M.y - 58, 24, 24, '255,190,90', a); E.scnGlow(M.x + 45, M.y - 58, 24, 24, '255,190,90', a); E.scnGlow(M.x, M.y - 52, 52, 44, '255,200,120', 0.16); // 兩側燈籠、輪盤正面的燈光（夜裡也看得清楚）
        E.scnGlow(M.x, M.y - 105, 13, 13, '110,200,255', 0.16 + 0.08 * Math.sin(t * 1.4)) }

    // ── 轉
    async function flush() { for (let i = 0; i < 40 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) } return !E.ACCT.dirty }
    // 轉 n 下。沒收到回應時保留請求代號：下一次按下去先問同一個代號，伺服器會回原本的結果，不會多扣一次
    async function spin(n) {
        if (V.busy) return { ok: false, reason: 'busy' }
        V.busy = true; let r = null
        if (V.pend) n = V.pend.n // 上一次還不知道結果：先問那一次
        const p = V.pend || (V.pend = { n, key: newKey() })
        try {
            for (let a = 0; a < 2; a++) {
                r = await flush() ? await E.rpc('vw_spin', { p_n: n, p_rev: E.ACCT.rev, p_key: p.key }) : { ok: false, reason: 'net', keep: true }
                if (!r || r.reason !== 'stale') break
                E.ACCT.dirty = true
            }
        } catch (e) { r = { ok: false, reason: E.noFn(e) ? 'off' : 'net', keep: !E.noFn(e) } } finally { V.busy = false }
        if (!r) r = { ok: false, reason: 'net', keep: true }
        if (!r.keep) V.pend = null
        if (r.ok && r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta(); E.refreshMenu(); try { E.renderGear() } catch (_) { } if (r.mail && E.mailPoll) E.mailPoll(true) }
        else if (r.reason === 'stale' && E.cloudTouch) { E.cloudTouch(); E.cloudPush() }
        return r
    }

    // ── 畫面
    const SIDE = 5, N = 16, cell = (i) => { const s = SIDE - 1; return i <= s ? [i, 0] : i <= 2 * s ? [s, i - s] : i <= 3 * s ? [3 * s - i, s] : [0, 4 * s - i] } // 從左上角順時針
    // 每種獎項至少一格，剩下的依機率大小輪流分；同一種獎項盡量分散
    function ringOf(pool) {
        const c = pool.map(() => 1), ord = pool.map((p, i) => i).sort((a, b) => pool[b].p - pool[a].p); let left = N - pool.length
        for (let k = 0; left > 0; k++) { const i = ord[k % Math.min(4, ord.length)]; if (k >= 4 * 3 || c[i] < 4) { c[i]++; left-- } }
        const out = Array(N).fill(-1), gs = pool.map((_, i) => i).sort((a, b) => c[b] - c[a]); let at = 0
        for (const g of gs) for (let k = 0; k < c[g]; k++) { let q = Math.round(at + k * N / c[g]) % N; while (out[q] >= 0) q = (q + 1) % N; out[q] = g; if (k === c[g] - 1) at += 3 }
        return out
    }
    const DIA = () => `<img class="dg" src="${E.aurl('items/dia.png')}" alt="鑽石">`, ico = (k) => `<i class="ico" style="${E.icoPos(E.ITEMS[k])}"></i>`
    const nm = (k) => (k === 'dia' ? '鑽石' : k === 'gold' ? '金幣' : k === 'none' ? '沒中' : (E.ITEMS[k] || { name: k }).name), qOf = (k) => (E.ITEMS[k] || {}).q | 0
    const pct = (p) => +(+p * 100).toFixed(4) + '%'
    const pName = (p) => (p.k === 'gear' ? QN[p.q] + '裝' : p.k === 'none' ? '沒中' : fmt(p.n) + (p.k === 'dia' ? ' 鑽石' : p.k === 'gold' ? ' 金幣' : ' ' + nm(p.k)))
    const purse = (n) => (n >= 20000 ? 'purse2' : 'purse') // 大筆金幣用另一個錢袋
    const pIcon = (p) => (p.k === 'dia' ? DIA() : p.k === 'gold' ? ico(purse(p.n)) : p.k === 'gear' ? `<i class="ico" style="${E.icoPos({ icon: 10 })}"></i>` : p.k === 'none' ? '' : ico(p.k))
    const lab = (p) => (p.k === 'gear' ? QN[p.q] + '裝' : p.k === 'none' ? '—' : p.k === 'dia' || p.k === 'gold' ? fmt(p.n) : '×' + fmt(p.n))
    const cls = (p) => (p.k === 'gear' ? ' q' + p.q : p.k === 'dia' ? (p.n >= 1000 ? ' j3' : p.n >= 200 ? ' j2' : ' j1') : p.k === 'gold' && p.n >= 20000 ? (p.n >= 100000 ? ' j3' : ' g2') : p.k !== 'gold' && p.n >= 10 ? ' s2' : '')
    const isMat = (k) => k !== 'dia' && k !== 'gold' && k !== 'none' && !!(E.ITEMS[k] || {}).stack // 可以堆疊的材料（一般強化石）；裝備不能堆疊
    const big = (x) => (x[1] === 'dia' ? x[2] >= 200 : x[1] === 'gold' ? x[2] >= 20000 : isMat(x[1]) ? x[2] >= 10 : qOf(x[1]) >= 3) // 值得停下來看的：200 鑽以上、20,000 金幣以上、強化石 ×10、紫裝以上
    const val = (x) => (big(x) ? 1e4 : 0) + (x[1] === 'dia' ? x[2] : x[1] === 'gold' ? x[2] / 2500 : isMat(x[1]) ? x[2] * 2 : [1, 10, 150, 600, 2000, 9000][qOf(x[1])]) // 十連最後停在哪一個：只影響演出順序
    const gears = (r) => r.res.filter((x) => x[1] !== 'dia' && x[1] !== 'gold' && x[1] !== 'none' && !isMat(x[1])) // 裝備
    const mats = (r) => Object.entries(r.items || {}).filter(([k]) => isMat(k)).map(([k, n]) => nm(k) + ' +' + fmt(n)) // 材料合計
    function css() {
        if (el('#vwCss')) return
        const s = document.createElement('style'); s.id = 'vwCss'; s.textContent = `
#vwW { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center; background: #000a; padding: 8px; }
#vwW .vw { width: min(470px, 100%); max-height: 100%; box-sizing: border-box; overflow: hidden auto; display: flex; flex-direction: column; align-items: center; gap: 9px; }
#vwW .wtitle { align-self: stretch; flex: none; height: 28px; font-size: 18px; } #vwW .wx { width: 44px; height: 38px; right: -8px; top: -9px; font-size: 17px; }
#vwW .vg { --s: min(16.6vw, 74px); display: grid; grid-template-columns: repeat(5, var(--s)); grid-template-rows: repeat(5, var(--s)); gap: 5px; padding: 9px; border: 3px solid #8a6a34; border-radius: 10px; background: radial-gradient(circle at 50% 40%, #4a3418, #1a130b 78%); box-shadow: 0 0 0 2px #14100b, inset 0 0 30px #000; }
#vwW .vc { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; border: 2px solid #5a4a2a; border-radius: 6px; background: linear-gradient(#2f2618, #17120c); box-shadow: inset 0 0 8px #000; color: #d9caa4; font-size: 13px; font-weight: bold; text-shadow: 0 1px 2px #000; }
#vwW .vc .dg { width: 26px; height: 26px; image-rendering: pixelated; } #vwW .vc span { line-height: 1.1; }
#vwW .vc.j1 { border-color: #3f6f8e; } #vwW .vc.j2 { border-color: #5fb4e8; color: #a8e2ff; } #vwW .vc.j3 { border-color: #ffd766; color: #ffe07a; background: radial-gradient(#6a4a12, #22170a); font-size: 14px; }
#vwW .vc.q2 { border-color: #4a7ac0; color: #8fbcff; } #vwW .vc.q3 { border-color: #8a5cc0; color: #cf9bff; } #vwW .vc.q4 { border-color: #c0483c; color: #ff8a7a; background: radial-gradient(#4a1712, #1c0c09); }
#vwW .vc.g2 { border-color: #b8923f; color: #ffe07a; } #vwW .vc.s2 { border-color: #6fae7a; color: #b6f0bf; }
#vwW .vc.on { border-color: #fff3cf; background: radial-gradient(circle, #fff1b8, #ffb84a 60%, #7a3a10); color: #3a1c00; text-shadow: none; box-shadow: 0 0 16px #ffd766; z-index: 1; }
#vwW .vc.win { animation: vwwin .45s ease-in-out infinite alternate; } @keyframes vwwin { to { box-shadow: 0 0 26px #fff3cf, 0 0 44px #ffb84a; transform: scale(1.07); } }
#vwW .vm { grid-area: 2 / 2 / 5 / 5; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 6px; border: 1px solid #5a4a2a; border-radius: 8px; background: #0c0a08d0; text-align: center; overflow: hidden; }
#vwW .vm > .mc { width: 104px; image-rendering: pixelated; } #vwW .vm .r1 .dg { width: 52px; height: 52px; image-rendering: pixelated; } #vwW .vm .r1 .ico { width: 64px; height: 64px; } #vwW .vm b { font-size: 21px; color: #ffe07a; line-height: 1.25; } #vwW .vm small { font-size: 13px; color: #cdbb93; }
#vwW .vm .r10 { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; width: 100%; } #vwW .vm .r10 span { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 44px; border: 1.5px solid #4c3f27; border-radius: 5px; background: #17120c; font-size: 12px; font-weight: bold; color: #b9a784; } #vwW .vm .r10 .dg { width: 20px; height: 20px; image-rendering: pixelated; } #vwW .vm .r10 .ico { zoom: .7; }
#vwW .vm .r10 .d { border-color: #3f6f8e; color: #a8e2ff; } #vwW .vm .r10 .b { border-color: #ffd766; box-shadow: 0 0 10px #ffb43a88; color: #ffe07a; } #vwW .vm .q2 { color: #8fbcff; } #vwW .vm .q3 { color: #cf9bff; } #vwW .vm .q4 { color: #ff8a7a; }
#vwW .vs { display: flex; flex-direction: column; align-items: center; gap: 7px; align-self: stretch; } #vwW .vh { display: flex; justify-content: center; gap: 18px; font-size: 16px; color: #ffe2a0; font-weight: bold; } #vwW .vh .dg { width: 18px; height: 18px; vertical-align: -3px; image-rendering: pixelated; }
#vwW .vb { display: flex; justify-content: center; gap: 10px; align-self: stretch; } #vwW .vb .btn { flex: 1; max-width: 210px; min-height: 54px; min-width: 0; font-size: 17px; line-height: 1.25; } #vwW .vb small { display: block; font-size: 13px; color: #ffe07a; } #vwW .vb .btn:disabled small { color: inherit; }
#vwW .ve { min-height: 18px; font-size: 13px; color: #ff9d86; text-align: center; } #vwW .vt { display: flex; gap: 10px; } #vwW .vt .btn { min-width: 96px; min-height: 44px; font-size: 14px; padding: 4px 12px; } #vwW .vt .btn.y { border-color: #ffd766; color: #ffe07a; }
#vwW .vo { width: 100%; font-size: 14px; color: #e9d7ac; } #vwW .vo div { display: flex; justify-content: space-between; padding: 2.5px 4px; border-bottom: 1px solid #5c482844; } #vwW .vo p { margin: 6px 4px 0; font-size: 12.5px; color: #b9a784; line-height: 1.45; text-align: left; }
#vwW .vm b i { font-style: normal; white-space: nowrap; } #vwW .vo p.top { margin: 0 4px 4px; text-align: center; }
#vwW .vm.od { justify-content: flex-start; overflow-y: auto; touch-action: pan-y; }
@media (max-height: 640px) and (min-width: 560px) { #vwW .vw { width: min(720px, 100%); display: grid; grid-template-columns: auto 1fr; align-items: center; column-gap: 16px; } #vwW .wtitle { grid-column: 1 / -1; } #vwW .vg { --s: min(calc((100vh - 152px) / 5), 74px); } #vwW .vc { font-size: 12px; } #vwW .vc .ico { zoom: .8; } #vwW .vb { flex-direction: column; align-items: center; } #vwW .vb .btn { width: 100%; flex: none; } #vwW .vm > .mc { width: 84px; } #vwW .vm .r10 span { min-height: 38px; } #vwW .vm b { font-size: 18px; } }
@media (prefers-reduced-motion: reduce) { #vwW .vc.win { animation: none; } }`
        document.head.appendChild(s)
    }
    const beta = () => V.info && V.info.env === 'beta', bal = () => (beta() ? { g: +V.info.tg || 0, d: +V.info.tdia || 0 } : { g: E.save.gold || 0, d: E.save.dia || 0 })
    function mid() {
        const p = V.info.pool, m = el('#vwW .vm'); if (!m) return
        m.classList.toggle('od', V.odds)
        if (V.odds) { m.innerHTML = `<div class="vo"><p class="top">共 ${p.length} 種，上下滑動看全部</p>${p.map((x) => `<div><span class="${cls(x).trim()}">${E.esc(pName(x))}</span><span>${pct(x.p)}</span></div>`).join('')}<p>每一次各自獨立，沒有保底。裝備是第一～第四章一般副本會掉的裝備，不分職業。裝備與強化石都可以交易。背包放不下會寄到信箱，請在 48 小時內領取。</p></div>`; return }
        const r = V.last
        if (!r) { m.innerHTML = `<img class="mc" src="${E.aurl('props/town-vwheel-144x168.png')}" alt=""><small>金幣換好運</small>`; return }
        const one = (x) => (x[1] === 'dia' ? DIA() : x[1] === 'none' ? '' : ico(x[1] === 'gold' ? purse(x[2]) : x[1]))
        if (r.res.length === 1) { const x = r.res[0], q = qOf(x[1]); m.innerHTML = `<div class="r1">${one(x)}</div><b class="${q >= 2 && x[1] !== 'gold' ? 'q' + q : ''}">${E.esc(nm(x[1]))}${x[2] > 1 ? ' ×' + fmt(x[2]) : ''}</b>${r.mail ? '<small>背包滿了，已寄到信箱</small>' : ''}`; return }
        const g = gears(r).length
        m.innerHTML = `<div class="r10">${r.res.map((x) => { const q = qOf(x[1]); return `<span class="${x[1] === 'dia' ? 'd' : x[1] === 'gold' || isMat(x[1]) ? '' : 'q' + q}${big(x) ? ' b' : ''}" title="${E.esc(nm(x[1]))}">${one(x)}${x[1] === 'gold' && x[2] >= 10000 ? x[2] / 10000 + '萬' : x[1] === 'dia' || x[1] === 'gold' ? fmt(x[2]) : isMat(x[1]) ? '×' + fmt(x[2]) : QN[q] + '裝'}</span>` }).join('')}</div><b>${[r.dia ? '鑽石 +' + fmt(r.dia) : '', g ? '裝備 ' + g + ' 件' : '', ...mats(r), r.gold ? '金幣 +' + fmt(r.gold) : ''].filter(Boolean).map((t) => `<i>${E.esc(t)}</i>`).join('　')}</b>${r.mail ? '<small>背包滿了，部分獎品已寄到信箱</small>' : ''}`
    }
    function side(hold) {
        const b = hold || bal(), n = V.run || V.busy, h = el('#vwW .vh'); if (!h) return
        h.innerHTML = `<span>◉ ${fmt(b.g)}</span><span>${DIA()} ${fmt(b.d)}</span>`
        for (const x of document.querySelectorAll('#vwW [data-n]')) x.disabled = !!n || b.g < V.info.cost * +x.dataset.n && !V.pend
        const f = el('#vwW [data-a=fast]'), o = el('#vwW [data-a=odds]'); f.classList.toggle('y', V.fast); f.textContent = V.fast ? '快速：開' : '快速：關'; o.classList.toggle('y', V.odds); o.textContent = V.odds ? '返回' : '機率'
    }
    const say = (t) => { const e = el('#vwW .ve'); if (e) e.textContent = t || '' }
    const light = (win) => { for (const c of document.querySelectorAll('#vwW .vc')) { const y = +c.dataset.i === V.pos; c.classList.toggle('on', y); c.classList.toggle('win', y && !!win) } }
    function render() {
        const w = V.w.firstChild, I = V.info; V.ring = ringOf(I.pool)
        w.innerHTML = `<div class="wtitle"><span>小瑪莉${beta() ? '（測試錢包）' : ''}</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div><div class="vg">${V.ring.map((g, i) => { const p = I.pool[g], c = cell(i); return `<div class="vc${cls(p)}" data-i="${i}" style="grid-column:${c[0] + 1};grid-row:${c[1] + 1}">${pIcon(p)}<span>${lab(p)}</span></div>` }).join('')}<div class="vm"></div></div>
<div class="vs"><div class="vh"></div><div class="vb">${I.ns.map((n) => `<button class="btn" data-n="${n}">轉 ${n} 次<small>◉ ${fmt(I.cost * n)}</small></button>`).join('')}</div><div class="ve"></div><div class="vt"><button class="btn" data-a="fast"></button><button class="btn" data-a="odds"></button></div></div>`
        mid(); side(); light()
    }
    const wait = (ms) => new Promise((ok) => { const R = V.run; if (!R || R.skip) return ok(); R.t = setTimeout(ok, ms); R.go = () => { clearTimeout(R.t); ok() } })
    async function runTo(g, laps, quick) { // 燈走到獎項 g 的其中一格（隨機挑一格，只是擺設）
        const at = V.ring.map((x, i) => (x === g ? i : -1)).filter((i) => i >= 0), t = at[(Math.random() * at.length) | 0], n = laps * N + ((t - V.pos) % N + N) % N
        for (let k = n; k > 0; k--) { if (!V.w || !V.run || V.run.skip) break; V.pos = (V.pos + 1) % N; light(); E.tone(820 + (V.pos % 5) * 60, 0.03, 'square', 0.022); await wait(quick ? 16 : k > 12 ? 42 : 42 + (12 - k) ** 2 * 2.2) }
        V.pos = t; light(true)
    }
    function chime(r) { const hi = r.res.some(big); E.tone(523, 0.14, 'triangle', 0.08); E.tone(784, 0.2, 'triangle', 0.08, 0, 0.1); if (r.dia || Object.keys(r.items || {}).length) E.tone(1047, hi ? 0.2 : 0.35, 'triangle', 0.08, 0, 0.2); if (hi) { E.tone(1319, 0.2, 'triangle', 0.09, 0, 0.35); E.tone(1568, 0.8, 'triangle', 0.09, 0, 0.5) } }
    async function go(n) {
        if (V.run || V.busy || !V.w) return
        const hold = bal(); V.odds = false; V.last = null; V.run = { skip: false }; hold.g -= V.info.cost * (V.pend ? V.pend.n : n); say(''); mid(); side(hold)
        const m = el('#vwW .vm'); m.innerHTML = '<small>點一下可以跳過</small>'
        // 等伺服器回覆的時候燈先繞圈；結果到了才決定停在哪裡
        let done = false; const idle = (async () => { while (!done && V.w) { V.pos = (V.pos + 1) % N; light(); await new Promise((ok) => setTimeout(ok, 55)) } })()
        const r = await spin(n); done = true; await idle
        if (r.ok && r.tg != null) { V.info.tg = r.tg; V.info.tdia = r.tdia }
        if (!V.w) { V.run = null; if (r.ok) E.gearToast(`小瑪莉：${[r.dia ? '鑽石 +' + fmt(r.dia) : '', ...gears(r).map((x) => nm(x[1])), ...mats(r), r.gold ? '金幣 +' + fmt(r.gold) : ''].filter(Boolean).join('、')}`); if (r.ok && r.bc) E.bcSend(r.bc); return }
        if (!r.ok) { V.run = null; mid(); side(); say(WHY[r.reason] || WHY.net); E.tone(180, 0.2, 'square', 0.05); if (r.reason === 'off') state(); return }
        if (V.fast && !r.res.some(big)) { V.pos = V.ring.indexOf(r.res[r.res.length - 1][0]); light(true) }
        else if (r.res.length === 1) await runTo(r.res[0][0], 1)
        else { // 十連：前面的快速停過去，最好的留到最後看
            const best = r.res.reduce((a, x) => (val(x) > val(a) ? x : a), r.res[0])
            for (const x of r.res) { if (x === best || V.run.skip || !V.w) continue; await runTo(x[0], 0, true); await wait(70) }
            await runTo(best[0], V.run.skip ? 0 : 1)
        }
        V.run = null; if (r.bc) E.bcSend(r.bc); if (!V.w) return
        V.last = r; mid(); side(); chime(r)
    }
    const key = (e) => { if (e.code === 'Escape') { e.stopPropagation(); e.preventDefault(); close() } else if ((e.code === 'Space' || e.code === 'Enter') && V.run) { e.stopPropagation(); e.preventDefault(); skip() } }
    function skip() { const R = V.run; if (!R || V.busy) return; R.skip = true; if (R.go) R.go() }
    function close() { if (!V.w) return; if (V.run) { V.run.skip = true; if (V.run.go) V.run.go() } V.w.remove(); V.w = null; window.removeEventListener('keydown', key, true) }
    async function open() {
        if (V.w) return close()
        if (!on()) { E.gearToast('小瑪莉目前沒有開放。', true); return false }
        css(); E.hideTip(); if (E.joyStop) E.joyStop(); V.last = null; V.odds = false
        const w = document.createElement('div'); w.id = 'vwW'; w.innerHTML = '<div class="win vw"></div>'; V.w = w; document.body.appendChild(w)
        w.addEventListener('click', (e) => {
            const b = e.target.closest('[data-a],[data-n]')
            if (V.run && !(b && b.dataset.a === 'x')) return skip()
            if (e.target === w) return close(); if (!b || b.disabled) return
            if (b.dataset.n) go(+b.dataset.n); else if (b.dataset.a === 'x') close()
            else if (b.dataset.a === 'odds') { V.odds = !V.odds; mid(); side() } else { V.fast = !V.fast; try { localStorage.setItem('ol_vw_fast', V.fast ? '1' : '0') } catch (_) { } side() }
        })
        window.addEventListener('keydown', key, true); render(); E.tone(392, 0.16, 'triangle', 0.06); E.tone(523, 0.2, 'triangle', 0.06, 0, 0.12)
        if (Date.now() - V.at > 60e3) { await state(); if (V.w && !V.run) render() } // 開著很久才打開：重新確認獎池與價格
        return true
    }
    return { V, M, state, town, townList, collide, townFx, ready, spin, open, close, skip, ringOf, isOpen: () => !!V.w, act: () => `🎡 小瑪莉：◉ ${fmt(V.info ? V.info.cost : 0)} 轉一次` }
}
