// 封測獎勵的領取畫面（P0-18，正式開服優化）。
// 發放完全由伺服器決定：建立角色時自動發（claim_name），之後才綁定 Google 的，進城時補發（cbtrw_sync）。這裡負責把收到什麼告訴玩家，以及打開「封測限定寵物禮包」選一隻。
//   * 進城問一次；問到結果之後，同一個帳號在這次載入不再問。戰鬥中不發任何請求。
//   * 沒有開放、沒有資格、已經看過＝什麼都不顯示，也不提示。
//   * 新手引導、改版專題或任何視窗開著時不跳出，等玩家空下來；沒看到就離開的話，下次進城再顯示。
//   * 按「知道了」、關閉或「查看寵物」都算看過（cbtrw_seen）；沒送成功的話下次進遊戲會再看到一次，不影響獎勵。
// 封測限定寵物禮包（旺財、黑喵二選一，2026-12-30）：預覽 → 選一隻 → 再確認一次 → 伺服器成立（cbtpet_pick）才播領取演出。
//   * 選擇由伺服器鎖定，一份只能選一次；重送同一隻會得到同樣的結果。斷線時先查伺服器真正的狀態（xmas_info 的 pets.pack），查不到就說還不確定，不顯示成功。
//   * 沒有期限：關掉之後，從「裝備」視窗的「寵物」（src/xmas.js）隨時可以再打開。
// game.js 呼叫 OL_CBTRW(E) 把需要的東西交過來（和 OL_FIN 相同的做法）；沒載到這支＝所有掛鉤都不動作。
window.OL_CBTRW = (E) => {
    'use strict'
    const R = { uid: '', q: false, list: [], w: null, t: 0 }

    function town() {
        const uid = E.uid(); if (!uid) return
        if (R.uid !== uid) { R.uid = uid; R.list = []; R.done = false }
        if (R.done) return wait()
        if (R.q) return
        R.q = true
        E.rpc('cbtrw_sync', {}).then((r) => {
            R.q = false; if (E.uid() !== uid || !r || !r.ok) return // 維護中等暫時的原因：下次進城再問
            R.done = true; R.list = r.on && Array.isArray(r.list) ? r.list : []
            const q = E.pack(); if (r.pack && (!q || (q.k || '') !== (r.pack.k || ''))) { E.setPack(r.pack); reread(uid, r.pack, 2) } // 剛剛才發的、或手上的資料舊了：以這次的為準，「寵物」入口馬上更新
            wait()
        }, (e) => { R.q = false; if (E.noFn && E.noFn(e)) R.done = true }) // 伺服器還沒有這個功能：這次載入不再問
    }
    // 第一次發放時，同時送出的寵物查詢可能是發放之前的內容，晚一步回來會蓋掉禮包：讀完再看一次，沒有就補讀（不必等 60 秒後的定時更新）
    function reread(uid, pk, n) { Promise.resolve(E.refresh()).then(() => { if (n > 0 && E.uid() === uid && !E.pack()) { E.setPack(pk); reread(uid, pk, n - 1) } }) }
    // 等玩家空下來才跳出（只在村莊等；離開村莊就停，下次進城再等）
    function wait() {
        if (!R.list.length || R.t || R.w) return
        R.t = setTimeout(() => {
            R.t = 0
            if (E.state !== 'town') return
            if (E.quiet() && E.ready() && !P.w && (E.pack() || !R.list.some((x) => x.pack)) && art()) open(); else wait() // 禮包的內容讀到了才跳出，「打開禮包」才一定打得開
        }, 1500)
    }
    // 圖先載好才跳出（弱網路時不會看到空白的格子）；最多等 8 秒，載不到也照樣顯示名稱與數量
    function art() {
        if (!R.art) {
            const S = sum(), us = S.pets.map((k) => E.pet(k).sp).concat(S.boxes ? E.box() : [], S.pack ? [E.packIco()].concat(((E.pack() || {}).ks || []).map((k) => E.art(k, false, 0))) : []).map((x) => (/url\((['"]?)(.*?)\1\)/.exec(x || '') || [])[2]).filter(Boolean)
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
#cbtrw .it.pk{width:216px;padding:8px 8px 10px;background:radial-gradient(circle at 50% 40%,#7a6a42,#2a2010 74%)}#cbtrw .it.pk .ar{width:96px;height:84px}#cbtrw .it.pk .bx{width:96px;height:96px;margin-top:-4px}#cbtrw .it.pk b{font-size:15.5px}#cbtrw .bt .go{color:#fff3cc;border-color:#ffd766;box-shadow:0 0 10px #ffd76655}
#cbtpk{position:fixed;inset:0;z-index:62;display:flex;align-items:center;justify-content:center;background:#04070ccc}
#cbtpk .pw{position:relative;width:min(96vw,600px);max-height:97vh;display:flex;flex-direction:column;text-align:center;overflow:hidden}#cbtpk .ld{margin:2px 0 8px;font-size:15px;color:#ffe2a0}
#cbtpk .cs{flex:1;min-height:0;overflow:auto;display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:3px}
#cbtpk .c{position:relative;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0;padding:0 6px 10px;border:2px solid #6a5636;border-radius:8px;background:#17120d;color:#e9dfc6;font:inherit;cursor:pointer;overflow:hidden}
#cbtpk .st{align-self:stretch;position:relative;height:176px;margin:0 -6px 4px;display:flex;align-items:flex-end;justify-content:center;background:radial-gradient(ellipse at 50% 84%,#b9a56a 0,#7c7446 34%,#4a4c34 66%,#2c2e26 100%)}
#cbtpk .st::after{content:'';position:absolute;left:50%;bottom:19px;width:104px;height:20px;margin-left:-52px;border-radius:50%;background:#0005}
#cbtpk .sp{position:relative;z-index:1;flex:none;width:192px;height:144px;margin-bottom:14px;background-repeat:no-repeat;image-rendering:pixelated}
#cbtpk .c b{font-size:19px;color:var(--q)}#cbtpk .c .ql{font-size:13px;color:var(--q)}#cbtpk .c .mg{font-size:14.5px;color:#cfe8ff}#cbtpk .c .sy{font-size:13px;line-height:1.4;color:#bfae8a}
#cbtpk .c.on{border-color:#ffd766;background:#2e2212;box-shadow:0 0 0 1px #ffd766,0 0 16px #ffd76666}#cbtpk .c .tk{position:absolute;z-index:2;right:6px;top:6px;padding:2px 9px;border-radius:10px;background:#ffd766;color:#2a1c0a;font-size:13px;font-weight:bold;opacity:0}#cbtpk .c.on .tk{opacity:1}
#cbtpk .nt span,#cbtpk .ov p span,#cbtrw .nt span{display:inline-block}#cbtpk .nt{margin:8px 0 0;font-size:13.5px;line-height:1.45;color:#cfc3a4}#cbtpk .er{min-height:20px;font-size:14px;line-height:1.4;color:#ffb89a}
#cbtpk .bt{display:flex;gap:10px;justify-content:center;margin-top:8px}#cbtpk .bt .btn{flex:0 1 200px;min-width:0;min-height:48px;padding:4px 8px;font-size:16px}#cbtpk .bt .sub{flex-basis:130px}
#cbtpk .ov{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;background:radial-gradient(circle at 50% 40%,#8a7c4c 0,#3c3622 42%,#120e0a 82%);overflow:hidden}#cbtpk .ov .bt{align-self:stretch;position:relative}
#cbtpk .ov b{position:relative;font-size:21px;color:#fff;text-shadow:0 1px 3px #000}#cbtpk .ov b i{font-style:normal;color:var(--q)}#cbtpk .ov p{position:relative;margin:0;font-size:14.5px;line-height:1.5;color:#f0e6cc;text-shadow:0 1px 2px #000}#cbtpk .ov p em{font-style:normal;color:#ffd766;font-weight:bold}
#cbtpk .ray{position:absolute;left:50%;top:36%;width:640px;height:640px;margin:-320px;border-radius:50%;opacity:.5;background:conic-gradient(transparent 0 8%,var(--q) 10% 14%,transparent 16% 30%,#ffe2a0 33% 36%,transparent 38% 55%,var(--q) 58% 62%,transparent 64% 80%,#ffe2a0 83% 86%,transparent 88%);-webkit-mask:radial-gradient(circle,#000 10%,transparent 68%);mask:radial-gradient(circle,#000 10%,transparent 68%);animation:cpSpin 9s linear infinite}
#cbtpk .fl{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;animation:cpFl .5s ease-out}#cbtpk .done .sp{animation-name:petAw,cpRun!important;animation-duration:1.33s,.9s!important;animation-timing-function:steps(8),ease-out!important;animation-iteration-count:infinite,1!important}
@keyframes cpSpin{to{transform:rotate(360deg)}}@keyframes cpFl{0%{opacity:.9}100%{opacity:0}}@keyframes cpRun{0%{transform:scale(.4);filter:brightness(2.4)}60%{transform:scale(1.12)}100%{transform:none;filter:none}}
@keyframes crwIn{0%{opacity:0;transform:translateY(10px) scale(.86)}100%{opacity:1;transform:none}}
@media (max-height:420px){#cbtrw .it{min-height:104px;padding-top:4px;gap:2px}#cbtrw .it .ar{height:52px}#cbtrw .ld,#cbtrw .nt{margin:3px 0}#cbtrw .bt{margin-top:4px}#cbtrw .bt .btn{min-height:44px}#cbtrw .it.pk{padding:2px 8px 6px}#cbtrw .it.pk .ar{height:70px}#cbtrw .it.pk .bx{width:80px;height:80px}}
@media (pointer:coarse){#cbtrw .wx,#cbtpk .wx{width:40px;height:34px;right:-6px;top:-6px;font-size:16px}}
@media (max-width:430px){#cbtpk .st{height:150px}#cbtpk .sp{width:160px;height:120px;margin-bottom:14px}#cbtpk .c b{font-size:18px}#cbtpk .cs{gap:8px}}
@media (max-height:480px){#cbtpk .pw{width:min(97vw,720px);padding-top:6px;padding-bottom:6px}#cbtpk .ld{margin:0 0 4px;font-size:14px}#cbtpk .c{display:grid;grid-template-columns:150px 1fr;column-gap:10px;align-content:center;justify-items:start;text-align:left;padding:0 8px 0 0}#cbtpk .st{grid-row:1/7;align-self:stretch;height:auto;min-height:134px;margin:0;width:150px}#cbtpk .st::after{bottom:15px;width:80px;margin-left:-40px}#cbtpk .sp{width:128px;height:96px;margin-bottom:12px}#cbtpk .c::before,#cbtpk .c .sy::after{content:''}#cbtpk .nt{margin-top:4px;font-size:13px}#cbtpk .er{min-height:0}#cbtpk .bt{margin-top:5px}#cbtpk .bt .btn{min-height:44px}#cbtpk .ov{gap:3px}#cbtpk .ov .sp{margin-bottom:0}}`
        document.head.appendChild(st)
    }
    // 幾次通知併成一個畫面：聖誕寵物、寵物箱加總、封測限定寵物禮包（還沒選，或內容準備中）
    function sum() {
        const o = { pets: [], boxes: 0, pack: false, wait: false }
        for (const x of R.list) {
            for (const k of Array.isArray(x.pets) ? x.pets : []) if (!o.pets.includes(k)) o.pets.push(k)
            o.boxes += x.boxes | 0; if (x.pack) o.pack = true; if (x.wait) o.wait = true
        }
        const q = E.pack(); if (q || o.pack) o.wait = false
        if (o.pack && q && q.k) o.pack = false // 已經從寵物視窗選好了
        return o
    }
    function open() {
        const S = sum(); if (R.w) return
        if (!(S.pets.length || S.boxes || S.pack || S.wait)) return seen()
        css(); E.hideTip(); E.joyStop(); if (E.refresh) E.refresh()
        const petIt = (k, tag) => { const p = E.pet(k); return `<div class="it" style="--q:${p.c}"><div class="ar">${p.sp ? `<i class="sp" style="${p.sp}"></i>` : '<i class="qm">✦</i>'}</div><b>${E.esc(p.name || '聖誕寵物')}</b><span>${tag}</span></div>` }
        const its = (S.pack ? `<div class="it pk" style="--q:#ffd766"><div class="ar"><i class="bx" style="${E.packIco()}"></i></div><b>封測限定寵物禮包</b><span>兩隻寵物，選一隻帶走</span></div>` : '') + S.pets.map((k) => petIt(k, '聖誕寵物')).join('')
            + (S.boxes ? `<div class="it"><div class="ar"><i class="bx" style="${E.box()}"></i></div><b>聖誕寵物箱</b><span>×${S.boxes}</span></div>` : '')
            + (S.wait ? `<div class="it wt" style="--q:${E.blue()}"><div class="ar"><i class="qm">？</i></div><b>封測限定寵物</b><span>準備中</span></div>` : '')
        const got = !!(S.pets.length || S.boxes)
        const w = document.createElement('div'); w.id = 'cbtrw'; R.w = w
        w.innerHTML = `<div class="win cw"><div class="wtitle"><span>封測獎勵</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div><div class="bd"><p class="ld">謝謝你陪奧蘭德走過封測！</p><div class="its">${its}</div>`
            + `<p class="nt">${got ? '聖誕寵物已經送到。' + (S.pack ? '<br>' : '') : ''}${S.pack ? '<span>禮包沒有期限，</span><span>之後也能從「裝備」的「寵物」打開。</span>' : got ? '在「裝備」視窗的「寵物」裡。' : ''}${S.wait ? (got ? '<br>' : '') + '封測限定寵物準備好後會自動送給你。' : ''}</p></div>`
            + `<div class="bt">${S.pack ? '<button class="btn go" data-a="pack">打開禮包</button>' : got ? '<button class="btn" data-a="pet">查看寵物</button>' : ''}<button class="btn" data-a="x">${S.pack ? '之後再打開' : '知道了'}</button></div></div>`
        document.body.appendChild(w)
        w.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b) return; close(); if (b.dataset.a === 'pet') E.openPets(); if (b.dataset.a === 'pack') openPack() }) // 點到視窗外面不關：這個畫面只出現一次，避免誤觸
        E.tone(523, 0.14, 'triangle', 0.07); E.tone(784, 0.18, 'triangle', 0.07, 0, 0.12); E.tone(1047, 0.4, 'triangle', 0.07, 0, 0.24)
    }
    function close() {
        if (!R.w) return
        R.w.remove(); R.w = null; seen()
    }
    function seen() {
        const ids = R.list.map((x) => x.id).filter((v) => v > 0); R.list = []; R.art = null
        if (ids.length) E.rpc('cbtrw_seen', { p_ids: ids }).catch(() => { })
    }

    // ───────────────────────── 封測限定寵物禮包 ─────────────────────────
    // st：pick 選擇｜ask 再確認｜send 送出中｜unsure 斷線、還查不到結果｜done 領到了
    const P = { w: null, st: 'pick', k: '', msg: '', ks: [], ub: false }
    const DIR = 7 // 預覽的方向：右下（四隻腳的動物從這個角度最看得清楚）
    const FAIL = { ops: '這個功能暫停中（營運維護），禮包會留著，請稍後再選。', restart: '伺服器即將維護，禮包會留著，請稍後再選。', banned: '帳號無法使用。', none: '沒有可以打開的禮包。', bad: '這隻寵物目前不能選，請稍後再試。', old: '伺服器正在更新，請稍後再試。' }
    const QN = ['白色', '綠色', '藍色', '紫色', '紅色'], nm = (k) => E.esc(E.pet(k).name)
    function openPack() {
        const q = E.pack(); if (P.w) return
        if (!q || q.k || !Array.isArray(q.ks) || q.ks.length !== 2 || q.ks.some((k) => !E.pet(k).name)) return E.gearToast('沒有可以打開的禮包。', true)
        if (E.state !== 'town') return E.gearToast('回到村莊再打開禮包。', true)
        css(); E.hideTip(); E.joyStop()
        Object.assign(P, { st: 'pick', k: '', msg: '', ks: q.ks.slice(), ub: false })
        const w = document.createElement('div'); w.id = 'cbtpk'; P.w = w; w.innerHTML = '<div class="win pw"></div>'; document.body.appendChild(w)
        w.addEventListener('click', onPack); draw(); E.tone(660, 0.1, 'triangle', 0.05); E.tone(988, 0.16, 'triangle', 0.05, 0, 0.08)
    }
    const shut = () => { if (P.w && P.st !== 'send') { P.w.remove(); P.w = null } }
    function draw() {
        if (!P.w) return
        const o = P.ks.find((k) => k !== P.k), d = P.ks.map((k) => E.def(k)), q = P.k ? E.pet(P.k).c : '#ffd766', win = P.w.firstChild
        const card = (k, i) => `<button class="c${P.k === k ? ' on' : ''}" data-k="${k}" aria-pressed="${P.k === k}" style="--q:${E.pet(k).c}"><span class="tk">✓ 選這隻</span><span class="st"><i class="sp" style="${E.art(k, P.k === k, DIR)}"></i></span><b>${nm(k)}</b><span class="ql">${QN[d[i].q | 0]}寵物・封測限定</span><span class="mg">拾取範圍 +${d[i].mag | 0}%</span></button>`
        let ov = ''
        if (P.st === 'ask' || P.st === 'send') ov = `<div class="ov" style="--q:${q}"><i class="sp" style="${E.art(P.k, false, DIR)}"></i><b>帶<i>${nm(P.k)}</i>走嗎？</b><p><em>只能選一次。</em>領取後不能更換，也不能再選${nm(o)}。</p><div class="er">${E.esc(P.msg)}</div><div class="bt"><button class="btn sub" data-a="back"${P.st === 'send' ? ' disabled' : ''}>再想想</button><button class="btn" data-a="sure"${P.st === 'send' ? ' disabled' : ''}>${P.st === 'send' ? '領取中…' : '確定領取'}</button></div></div>`
        else if (P.st === 'unsure') ov = `<div class="ov" style="--q:${q}"><b>連線中斷</b><p>還不確定${nm(P.k)}有沒有領到。<br>恢復連線後按「重新確認」，會顯示真正的結果。</p><div class="er">${E.esc(P.msg)}</div><div class="bt"><button class="btn sub" data-a="x">關閉</button><button class="btn" data-a="chk"${P.ub ? ' disabled' : ''}>${P.ub ? '確認中…' : '重新確認'}</button></div></div>`
        else if (P.st === 'done') ov = `<div class="ov done" style="--q:${q}"><div class="ray"></div><i class="sp" style="${E.art(P.k, false, DIR)}"></i><b><i>${nm(P.k)}</i>成為你的夥伴了！</b><p>拾取範圍 +${E.def(P.k).mag | 0}%。<span>在「裝備」的「寵物」裡可以隨時切換。</span></p><div class="er">${E.esc(P.msg)}</div><div class="bt"><button class="btn sub" data-a="x">收下</button><button class="btn" data-a="use"${P.ub ? ' disabled' : ''}>${P.ub ? '出戰中…' : '讓牠出戰'}</button></div><div class="fl"></div></div>`
        const same = d[0].q === d[1].q && d[0].mag === d[1].mag
        win.innerHTML = `<div class="wtitle"><span>封測限定寵物禮包</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div><p class="ld">兩隻寵物，選一隻帶走</p><div class="cs">${P.ks.map(card).join('')}</div>`
            + `<p class="nt">${same ? '<span>兩隻的能力一樣，挑你喜歡的就好。</span>' : ''}<span>只能選一次，選定後不能更換。</span></p><div class="bt"><button class="btn sub" data-a="x">之後再選</button><button class="btn" data-a="ask"${P.k ? '' : ' disabled'}>${P.k ? '選擇' + nm(P.k) : '先點一隻'}</button></div>${ov}`
    }
    function onPack(e) {
        const el = e.target.closest('[data-a],[data-k]'); if (!el || el.disabled || P.st === 'send') return
        const a = el.dataset.a, k = el.dataset.k
        if (a === 'x') return shut()
        if (k && P.st === 'pick') { if (P.k !== k) { P.k = k; draw(); E.tone(k === P.ks[0] ? 587 : 698, 0.1, 'triangle', 0.05) } return }
        if (a === 'ask' && P.k) { P.st = 'ask'; P.msg = ''; return draw() }
        if (a === 'back') { P.st = 'pick'; P.msg = ''; return draw() }
        if (a === 'sure') return send()
        if (a === 'chk') return check()
        if (a === 'use') return use()
    }
    // 最多等 15 秒；逾時與斷線一樣，去問伺服器真正的狀態
    const ask = (fn, args) => Promise.race([E.rpc(fn, args), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000))])
    async function send() {
        if (P.st !== 'ask') return
        P.st = 'send'; P.msg = ''; draw(); let r = null, x = null
        try { r = await ask('cbtpet_pick', { p_k: P.k }) } catch (err) { x = err }
        if (gone()) return
        if (r && r.ok) return got(r.pets)
        if (r && r.reason === 'picked') return other(r.pets, r.k)
        if (r && r.reason) { P.st = 'ask'; P.msg = FAIL[r.reason] || '這次沒有領到，請再試一次。'; E.tone(200, 0.2, 'square', 0.05); if (r.reason === 'none') E.refresh(); return draw() }
        if (x && E.noFn && E.noFn(x)) { P.st = 'ask'; P.msg = FAIL.old; return draw() }
        await check(true)
    }
    // 斷線之後查真正的結果：領到了就照常演出；確定還沒選就讓玩家再按一次；查不到就說還不確定
    async function check(first) {
        P.ub = true; if (!first) draw(); let r = null
        try { r = await ask('xmas_info', {}) } catch (_) { }
        P.ub = false; if (gone()) return
        const q = r && r.ok && r.pets && r.pets.pack
        if (!q) { P.st = 'unsure'; P.msg = first ? '' : '還是連不上，請稍後再試。'; return draw() }
        if (q.k === P.k) return got(r.pets)
        if (q.k) return other(r.pets, q.k)
        E.setPets(r.pets); P.st = 'ask'; P.msg = '連線不穩，剛才沒有領到，請再按一次。'; draw()
    }
    const gone = () => { if (P.w && E.state === 'town') return false; if (P.w) P.w.remove(); P.w = null; P.st = 'pick'; return true } // 被登出或離開村莊：關掉，下次進城以伺服器的資料為準
    function got(pets) {
        E.setPets(pets); P.st = 'done'; P.msg = ''; draw()
        E.tone(523, 0.18, 'triangle', 0.08); E.tone(784, 0.3, 'triangle', 0.08, 0, 0.1); E.tone(1047, 0.6, 'triangle', 0.08, 0, 0.22); E.tone(1568, 0.8, 'sine', 0.05, 0, 0.36)
    }
    function other(pets, k) { E.setPets(pets); P.st = 'pick'; shut(); E.gearToast(`這份禮包已經選了${E.pet(k).name}。`, true) }
    async function use() {
        if (P.ub) return
        const k = P.k; P.ub = true; P.msg = ''; draw()
        const o = await E.use(k); P.ub = false; if (!P.w || P.st !== 'done') return
        if (!o) { P.msg = '沒有成功出戰，請再按一次；也可以到「寵物」裡切換。'; return draw() }
        shut(); E.gearToast(E.pet(k).name + '出戰了！')
    }
    // Beta 驗收：清掉禮包之後，立刻重新領一份
    function again() { R.done = false; R.list = []; town() }
    addEventListener('keydown', (e) => { if (e.key !== 'Escape' || !(R.w || P.w)) return; e.stopImmediatePropagation(); if (!P.w) close(); else if (P.st === 'ask') { P.st = 'pick'; draw() } else shut() }, true)
    return { town, open, close, openPack, again, isOpen: () => !!R.w || !!P.w, R, P }
}
