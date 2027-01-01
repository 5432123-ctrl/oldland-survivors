// 古龍武器箱／防具箱（2027-01，血月古龍專屬掉落）：開箱視窗。
// 規則都在伺服器（supabase/schema.sql 的 @wbx 段落）：'wb'.ex.box＝兩種箱子各自的內容；開箱 wbx_open(p_rev, p_rid, p_box, p_pick)。
//   武器箱：四把武器自己選一把（選了不能換）；防具箱：五個部位機率相同，伺服器隨機。同一個 rid 重送只會得到同一個結果；背包放不下＝不開、箱子留著。
// game.js 呼叫 OL_WBX(E) 把需要的東西交過來（和 OL_WBCHEST 相同的做法）。
window.OL_WBX = (E) => {
    'use strict'
    const $ = (s) => document.querySelector(s)
    const WHY = { off: '古龍寶箱目前還不能開啟。', ops: '這個功能暫停中（營運維護）。', restart: '伺服器即將維護，請稍後再開。', banned: '帳號無法使用。', battle: '回到村莊才能開啟（血月降臨進行中）。', stale: '資料同步中，請再試一次。', noitem: '背包裡沒有這種箱子。', full: '背包空間不夠：先空出 1 格再開。', bad: '請先選一把武器。', net: '連線不穩，請再試一次（不會重複開啟）。' }
    const S = { w: null, box: '', pick: '', busy: false, rid: '', res: null }
    const rid = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return 'x' + Array.from(a, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 22) }
    const pool = () => { const x = E.ex(); return (x && x.box && x.box[S.box]) || [] }
    const who = (I) => (I.cls ? Object.keys(E.CLASSES).filter((c) => c === I.cls || E.CLASSES[c].base === I.cls).map((c) => E.CLASSES[c].name).join('・') : '所有職業')
    function css() {
        if ($('#wbxoCss')) return
        const st = document.createElement('style'); st.id = 'wbxoCss'
        st.textContent = `#wbxo{position:fixed;inset:0;z-index:62;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at 50% 40%,#3a1206dd,#050102f2 70%)}
#wbxo .bx{position:relative;width:min(96vw,520px);max-height:96vh;overflow:auto;padding:12px 12px 14px;text-align:center;color:#f1dccb}
#wbxo h2{margin:2px 0 4px;font-size:22px;letter-spacing:4px;color:#ffe0b0;text-shadow:0 0 14px #ff7a2a}
#wbxo .bi{width:96px;height:96px;margin:2px auto;background-size:contain;background-repeat:no-repeat;image-rendering:pixelated;animation:wbxoF 2.4s ease-in-out infinite}
#wbxo.open .bi{animation:wbxoS .5s linear 2}
@keyframes wbxoF{50%{transform:translateY(-5px)}}@keyframes wbxoS{25%{transform:translate(-4px,1px) rotate(-3deg)}75%{transform:translate(4px,-1px) rotate(3deg)}}
#wbxo .sub{font-size:13px;color:#c9a08e;margin:2px 0 8px}#wbxo .msg{min-height:20px;font-size:14px;color:#ffb89a;margin:6px 0}
#wbxo .gl{display:grid;grid-template-columns:1fr 1fr;gap:8px}#wbxo .gl.a{grid-template-columns:repeat(5,1fr)}
#wbxo .c{display:flex;flex-direction:column;align-items:center;gap:3px;padding:8px 6px;min-height:64px;border-radius:9px;border:2px solid #5a2a2a;background:#1c0c0e;color:#f1dccb;font:inherit;cursor:pointer}
#wbxo .gl.a .c{cursor:default;padding:6px 2px;font-size:11px}#wbxo .c b{font-size:15px;color:#ff8a8a}#wbxo .c small{font-size:11.5px;color:#c9a08e;line-height:1.35}#wbxo .c em{font-style:normal;font-size:11.5px;color:#9fe0a0}#wbxo .c em.no{color:#b08a7a}
#wbxo .c.sel{border-color:#ffd27a;background:#3a2208;box-shadow:0 0 14px #ffb43a88}
#wbxo .row{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:10px}#wbxo button.b{min-height:50px;min-width:130px;padding:8px 18px;border-radius:9px;border:1px solid #b9783f;background:#3a1c0c;color:#fff;font:bold 16px inherit;cursor:pointer}
#wbxo button.go{background:linear-gradient(#c0702a,#6a3010);border-color:#ffc080;box-shadow:0 0 16px #ff9a3a66}#wbxo button:disabled{opacity:.45;cursor:default}
#wbxo .x{position:absolute;right:0;top:0;min-width:46px;min-height:46px;border:0;background:none;font-size:22px;color:#e2c8b6;cursor:pointer}
#wbxo .got{margin:8px auto;padding:10px 14px;display:inline-flex;align-items:center;gap:10px;border-radius:10px;border:2px solid #ff5a5a;background:#2a0c0e;font:bold 18px inherit;color:#ff8a8a;animation:wbxoIn .5s ease-out both;box-shadow:0 0 26px #ff3a3a88}
@keyframes wbxoIn{0%{opacity:0;transform:scale(.5)}60%{transform:scale(1.1)}100%{opacity:1;transform:none}}#wbxo .n{font-size:13px;color:#e2c8b6;margin-top:6px}
@media (max-height:520px){#wbxo .bi{width:56px;height:56px}#wbxo h2{font-size:18px}#wbxo .bx{width:min(96vw,760px)}#wbxo .gl{grid-template-columns:repeat(4,1fr)}#wbxo button.b{min-height:44px}}`
        document.head.appendChild(st)
    }
    const card = (k, pickable) => {
        const I = E.ITEMS[k]; if (!I) return ''
        const st = pickable ? E.stLines(k).slice(0, 3).join('・').replace(/<[^>]+>/g, '') : ''
        return `<${pickable ? 'button' : 'div'} class="c${S.pick === k ? ' sel' : ''}" data-k="${k}">${E.ico(I)}<b>${E.esc(I.name)}</b>${pickable ? `<small>${E.esc(who(I))}<br>${E.esc(st)}</small><em class="${E.canWear(k) ? '' : 'no'}">${E.canWear(k) ? '目前職業可以使用' : '目前職業不能使用'}</em>` : ''}</${pickable ? 'button' : 'div'}>`
    }
    function render() {
        if (!S.w) return
        const I = E.ITEMS[S.box], wpn = S.box === 'wbwbox', n = E.bagCount(S.box), P = pool(), r = S.res
        let h = `<div class="bx"><button class="x" data-a="x" aria-label="關閉">✕</button><h2>${E.esc(I.name)}</h2><div class="bi" style="background-image:url(${E.aurl(I.img)})"></div>`
        if (r) { const G = E.ITEMS[r.k]; h += `<div class="got">${E.ico(G)}<span>${E.esc(G.name)}</span></div><div class="sub">${r.dup ? '這一箱之前已經開過了（結果如上）。' : '已放進背包。古龍專屬裝備不能強化，穿在身上就有套裝效果。'}</div>` }
        else h += `<div class="sub">${wpn ? '選一把血月古龍專屬武器（選了就不能更換）' : '隨機得到下面其中一件（機率相同）'}</div><div class="gl${wpn ? '' : ' a'}">${P.map((k) => card(k, wpn)).join('')}</div>`
        h += `<div class="msg"></div><div class="row"><button class="b go" data-a="go"${S.busy || n <= 0 || (wpn && !r && !S.pick) ? ' disabled' : ''}>${r ? (n > 0 ? '再開一個' : '已經開完了') : wpn ? (S.pick ? '開啟・拿這一把' : '先選一把武器') : '開啟'}</button><button class="b" data-a="x">關閉</button></div><div class="n">持有：${n} 個</div></div>`
        S.w.innerHTML = h
    }
    const msg = (t) => { const m = S.w && S.w.querySelector('.msg'); if (m) m.textContent = t || '' }
    async function open(box) {
        if (!E.acct()) return E.toast('要登入帳號才能開啟。', true)
        if (E.state !== 'town') return E.toast('回到村莊才能開啟古龍寶箱。', true)
        if (!E.ex()) await E.info()
        const x = E.ex()
        if (!x || !x.on || !E.ITEMS[box]) return E.toast(WHY.off, true)
        close(); css(); E.hideTip()
        S.box = box; S.pick = ''; S.res = null; S.busy = false
        if (!pool().length || pool().some((k) => !E.ITEMS[k])) return E.toast(WHY.off, true)
        const w = document.createElement('div'); w.id = 'wbxo'; S.w = w; document.body.appendChild(w)
        w.addEventListener('click', (e) => {
            if (e.target === w) return close()
            const a = e.target.closest('[data-a]'), c = e.target.closest('button.c')
            if (c && !S.busy && !S.res) { S.pick = c.dataset.k; E.tone(660, 0.06, 'square', 0.04); render(); return }
            if (!a) return
            if (a.dataset.a === 'x') close(); else if (a.dataset.a === 'go') { if (S.res) { S.res = null; S.pick = ''; render() } else go() }
        })
        render()
    }
    function close() { if (S.w) S.w.remove(); S.w = null; if (E.renderBag) try { E.renderBag() } catch (_) { } }
    async function go() {
        if (S.busy || !S.w) return
        const wpn = S.box === 'wbwbox'
        if (E.bagCount(S.box) <= 0) return msg(WHY.noitem)
        if (wpn && !S.pick) return msg(WHY.bad)
        if (E.bagFree() < 1) return msg(WHY.full)
        S.busy = true; render(); S.w.classList.add('open'); E.tone(110, 1, 'sawtooth', 0.04, 60)
        const id = S.rid || (S.rid = rid()), t0 = performance.now()
        let r = null
        try {
            for (let i = 0; i < 25 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) }
            if (E.ACCT.dirty) r = { ok: false, reason: 'stale' }
            else for (let k = 0; k < 3; k++) { // 網路錯誤：用同一個 rid 重送（伺服器只會開一次）
                try { r = await E.rpc('wbx_open', { p_rev: E.ACCT.rev, p_rid: id, p_box: S.box, p_pick: wpn ? S.pick : null }); break } catch (x) { r = { ok: false, reason: 'net' }; await E.fgWait(600 * (k + 1) + Math.random() * 400) }
            }
        } catch (x) { r = { ok: false, reason: 'net' } }
        await E.fgWait(Math.max(0, 1000 - (performance.now() - t0))) // 搖晃至少一秒
        S.busy = false; if (!S.w) return
        S.w.classList.remove('open')
        if (r && r.ok) {
            S.rid = ''
            if (r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta() }
            S.res = r; render()
            E.tone(523, 0.18, 'triangle', 0.08); E.tone(784, 0.3, 'triangle', 0.08, 0, 0.1); E.tone(1047, 0.6, 'triangle', 0.08, 0, 0.22); E.tone(196, 1.6, 'sine', 0.12, 120); E.tone(1319, 1.2, 'triangle', 0.07, 0, 0.5)
            try { navigator.vibrate && navigator.vibrate([60, 40, 120]) } catch (_) { }
            if (r.bc && E.bcSend && !r.dup) E.bcSend(r.bc)
            if (E.refreshMenu) E.refreshMenu()
        } else {
            if (r && r.reason !== 'net') S.rid = ''
            if (r && r.reason === 'stale' && typeof r.rev === 'number') { E.cloudTouch(); E.cloudPush() }
            render(); msg(WHY[(r && r.reason) || 'net'] || WHY.net); E.tone(180, 0.2, 'square', 0.05)
        }
    }
    return { open, close, get busy() { return S.busy } }
}
