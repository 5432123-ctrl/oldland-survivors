// 封測獎勵的領取畫面（P0-18，正式開服優化）。
// 發放完全由伺服器決定：建立角色時自動發（claim_name），之後才綁定 Google 或限定寵物日後設定好的，進城時補發（cbtrw_sync）。這裡只負責把收到什麼告訴玩家。
//   * 進城問一次；問到結果之後，同一個帳號在這次載入不再問。戰鬥中不發任何請求。
//   * 沒有開放、沒有資格、已經看過＝什麼都不顯示，也不提示。
//   * 新手引導、改版專題或任何視窗開著時不跳出，等玩家空下來；沒看到就離開的話，下次進城再顯示。
//   * 按「知道了」、關閉或「查看寵物」都算看過（cbtrw_seen）；沒送成功的話下次進遊戲會再看到一次，不影響獎勵。
// game.js 呼叫 OL_CBTRW(E) 把需要的東西交過來（和 OL_FIN 相同的做法）；沒載到這支＝所有掛鉤都不動作。
window.OL_CBTRW = (E) => {
    'use strict'
    const DEMO = 'ol_cbtrw_demo' // Beta 站的示範畫面：每台裝置自動跳一次
    const R = { uid: '', q: false, list: [], demo: false, w: null, t: 0 }

    function town() {
        const uid = E.uid(); if (!uid) return
        if (R.uid !== uid) { R.uid = uid; R.list = []; R.done = false }
        if (R.done) return wait()
        if (R.q) return
        R.q = true
        E.rpc('cbtrw_sync', {}).then((r) => {
            R.q = false; if (E.uid() !== uid || !r || !r.ok) return // 維護中等暫時的原因：下次進城再問
            R.done = true; R.demo = !!r.demo; R.list = r.on && Array.isArray(r.list) ? r.list : []
            if (R.demo) try { if (localStorage.getItem(DEMO)) R.list = [] } catch (_) { }
            wait()
        }, (e) => { R.q = false; if (E.noFn && E.noFn(e)) R.done = true }) // 伺服器還沒有這個功能：這次載入不再問
    }
    // 等玩家空下來才跳出（只在村莊等；離開村莊就停，下次進城再等）
    function wait() {
        if (!R.list.length || R.t || R.w) return
        R.t = setTimeout(() => {
            R.t = 0
            if (E.state !== 'town') return
            if (E.quiet() && E.ready() && art()) open(); else wait()
        }, 1500)
    }
    // 圖先載好才跳出（弱網路時不會看到空白的格子）；最多等 8 秒，載不到也照樣顯示名稱與數量
    function art() {
        if (!R.art) {
            const S = sum(), us = S.pets.concat(S.pet || []).map((k) => E.pet(k).sp).concat(S.boxes ? E.box() : []).map((x) => (/url\((['"]?)(.*?)\1\)/.exec(x || '') || [])[2]).filter(Boolean)
            const A = R.art = { n: 0, t: Date.now() }, all = [...new Set(us)]; A.need = all.length
            for (const u of all) { const im = new Image(); im.onload = im.onerror = () => { A.n++ }; im.src = u }
        }
        return R.art.n >= R.art.need || Date.now() - R.art.t > 8000
    }
    function css() {
        if (document.querySelector('#crwCss')) return
        const st = document.createElement('style'); st.id = 'crwCss'
        st.textContent = `#cbtrw{position:fixed;inset:0;z-index:61;display:flex;align-items:center;justify-content:center;background:#04070ccc}
#cbtrw .cw{position:relative;width:min(94vw,510px);max-height:96vh;display:flex;flex-direction:column;text-align:center;overflow:hidden}
#cbtrw .bd{flex:1;min-height:0;overflow:auto;padding:2px 4px}
#cbtrw .ld{margin:4px 0 8px;font-size:15px;color:#ffe2a0}
#cbtrw .its{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
#cbtrw .it{position:relative;width:104px;min-height:126px;padding:8px 4px 6px;display:flex;flex-direction:column;align-items:center;gap:4px;border:2px solid var(--q,#d9b45a);border-radius:7px;background:radial-gradient(circle at 50% 36%,#3a2c18,#17120d 72%);animation:crwIn .4s ease-out both}
#cbtrw .it .ar{width:64px;height:64px;display:flex;align-items:center;justify-content:center}
#cbtrw .it .sp{width:48px;height:48px;background:0 0/3200% 100% no-repeat;image-rendering:pixelated;transform:scale(1.3)}#cbtrw .it .bx{width:56px;height:56px;background:center/100% 100% no-repeat;image-rendering:pixelated}
#cbtrw .it .qm{font-size:34px;font-weight:bold;color:var(--q);opacity:.75}
#cbtrw .it b{font-size:13.5px;line-height:1.2;color:var(--q,#ffe2a0)}#cbtrw .it span{font-size:12.5px;line-height:1.2;color:#cfc3a4}
#cbtrw .it.wt{border-style:dashed;background:#17120d}
#cbtrw .nt{margin:8px 0 2px;font-size:13.5px;line-height:1.5;color:#cfc3a4}
#cbtrw .bt{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:8px}#cbtrw .bt .btn{min-width:130px;min-height:46px;font-size:16px}
#cbtrw .dm{font-size:12.5px;color:#9fd0ff}
@keyframes crwIn{0%{opacity:0;transform:translateY(10px) scale(.86)}100%{opacity:1;transform:none}}
@media (max-height:420px){#cbtrw .it{min-height:104px;padding-top:4px;gap:2px}#cbtrw .it .ar{height:52px}#cbtrw .ld,#cbtrw .nt{margin:3px 0}#cbtrw .bt{margin-top:4px}#cbtrw .bt .btn{min-height:44px}}`
        document.head.appendChild(st)
    }
    // 幾次通知併成一個畫面：聖誕寵物、寵物箱加總、封測限定寵物（已送達或準備中）
    function sum() {
        const o = { pets: [], boxes: 0, pet: '', wait: false }
        for (const x of R.list) {
            for (const k of Array.isArray(x.pets) ? x.pets : []) if (!o.pets.includes(k)) o.pets.push(k)
            o.boxes += x.boxes | 0; if (x.pet) o.pet = x.pet; if (x.wait) o.wait = true
        }
        if (o.pet) o.wait = false
        return o
    }
    function open() {
        const S = sum(); if (R.w || !(S.pets.length || S.boxes || S.pet || S.wait)) return
        css(); E.hideTip(); E.joyStop(); if (E.refresh) E.refresh()
        const petIt = (k, tag) => { const p = E.pet(k); return `<div class="it" style="--q:${p.c}"><div class="ar">${p.sp ? `<i class="sp" style="${p.sp}"></i>` : '<i class="qm">✦</i>'}</div><b>${E.esc(p.name || '封測限定寵物')}</b><span>${tag}</span></div>` }
        const its = (S.pet ? petIt(S.pet, '封測限定') : '') + S.pets.map((k) => petIt(k, '聖誕寵物')).join('')
            + (S.boxes ? `<div class="it"><div class="ar"><i class="bx" style="${E.box()}"></i></div><b>聖誕寵物箱</b><span>×${S.boxes}</span></div>` : '')
            + (S.wait ? `<div class="it wt" style="--q:${E.blue()}"><div class="ar"><i class="qm">？</i></div><b>封測限定寵物</b><span>準備中</span></div>` : '')
        const got = !!(S.pet || S.pets.length || S.boxes)
        const w = document.createElement('div'); w.id = 'cbtrw'; R.w = w
        w.innerHTML = `<div class="win cw"><div class="wtitle"><span>封測獎勵</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div><div class="bd"><p class="ld">謝謝你陪奧蘭德走過封測！</p><div class="its">${its}</div>`
            + `<p class="nt">${got ? '已經送到，在「裝備」視窗的「寵物」裡。' : ''}${got && S.wait ? '<br>' : ''}${S.wait ? '封測限定寵物完成後會自動送給你。' : ''}</p>${R.demo ? '<p class="dm">Beta 示範：沒有實際發放</p>' : ''}</div>`
            + `<div class="bt">${got && !R.demo ? '<button class="btn" data-a="pet">查看寵物</button>' : ''}<button class="btn" data-a="x">知道了</button></div></div>`
        document.body.appendChild(w)
        w.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; close(); if (b.dataset.a === 'pet') E.openPets() }) // 點到視窗外面不關：這個畫面只出現一次，避免誤觸
        E.tone(523, 0.14, 'triangle', 0.07); E.tone(784, 0.18, 'triangle', 0.07, 0, 0.12); E.tone(1047, 0.4, 'triangle', 0.07, 0, 0.24)
    }
    function close() {
        if (!R.w) return
        R.w.remove(); R.w = null; R.art = null
        const ids = R.list.map((x) => x.id).filter((v) => v > 0); R.list = []
        if (R.demo) { try { localStorage.setItem(DEMO, '1') } catch (_) { } return }
        if (ids.length) E.rpc('cbtrw_seen', { p_ids: ids }).catch(() => { })
    }
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && R.w) { e.stopPropagation(); close() } }, true)
    return { town, open, close, isOpen: () => !!R.w, R }
}
