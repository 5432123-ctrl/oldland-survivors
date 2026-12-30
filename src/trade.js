// ── 即時交易與贈送（正式開服優化 P0-12，2026-12-28）
//    在村莊點選別的勇者 → 勇者資訊 →「交易」；對方接受後雙方各自放入裝備、強化石類道具與鑽石，鎖定內容 → 最終確認，兩邊都確認的那一刻由伺服器同時交換。
//    * 資料只來自伺服器：trade_state／trade_ask／trade_answer／trade_set／trade_ok／trade_cancel。放入內容只是「打算給什麼」，東西在成交前都還在自己的背包。
//    * 任何一方改內容，雙方的確認都會取消；確認時帶自己看到的版本，伺服器對不上就不成立。
//    * 贈送＝其中一方什麼都不放；對方仍然要確認收下。鑽石收手續費，純物品免費（算法和擺攤共用 E.feeSplit）。
//    * 通知：沿用自己的提示頻道 f/<代號>，送一個字元 't'（沒有內容），收到就向伺服器查一次；交易進行中每 2 秒查一次（提示沒收到也會更新，同時回報「我還在」）；確認提示收得到之後放慢成 5 秒。
//      沒有交易時不輪詢；戰鬥中完全不查。開著交易視窗不能出征，伺服器也會在任一方出征時取消交易。
//    * 伺服器沒開放（trade_state 回 on: false）時不顯示任何入口。
'use strict'
window.OLTrade = function (E) {
    const $ = E.$, D0 = () => ({ dia: 0, items: [], stk: {} })
    const T = { on: null, cfg: null, t: null, d: D0(), open: false, sel: '', busy: 0, sending: false, pushT: 0, pollT: 0, last: -1e9, offUntil: 0, hold: 0, left: 0, leftAt: 0, warn: '', uid: '', subC: null, html: '', arm: 0, pushOk: 0, ops: false, down: 0, defer: false, rv: 0 }
    const WHY = {
        off: '交易還沒有開放。', staff: '營運與測試帳號不能在正式站和玩家交易。', ops: '交易暫停中，請稍後再來。', restart: '伺服器即將重啟，暫時不能交易。', banned: '帳號已被停權。', noname: '先替角色取好名字。',
        gone: '目前無法和這位勇者交易。', self: '不能和自己交易。', blocked: '你封鎖了這位勇者：解除封鎖後才能交易。', nope: '對方目前不接受交易。', busy: '你正在和別人交易。', tbusy: '對方正在和別人交易，等一下再試。', wait: '對方剛拒絕過，過一陣子再試。', slow: '邀請送得太頻繁，請稍等一分鐘。',
        closed: '這筆交易已經結束了。', noitem: '有東西已經不在背包裡了。', cannot: '這件道具不能交易。', bound: '綁定的裝備不能交易。', mbound: '數量包含綁定的強化材料，請減少數量。', locked: '這件裝備已上鎖，先解鎖才能交易。', frozen: '這件裝備正由營運團隊處理中，暫時不能交易。',
        changed: '裝備的強化等級變了，請重新確認內容。', dia: '鑽石不足。', dmin: '放入的鑽石太少。', many: '放入的裝備太多了。', bad: '操作有誤，請再試一次。', full: '背包放不下，先整理背包再交易。', empty: '雙方都還沒放任何東西。', lock: '要雙方都鎖定內容才能最終確認。',
        moved: '對方換了裝置，請雙方重新確認。', nosave: '讀不到存檔，請稍後再試。', stale: '存檔正在同步，請再按一次。', net: '連線不穩，請再試一次（東西都還在）。', offline: '帳號還沒連上伺服器。', old: '伺服器還在更新，請稍後再試。'
    }
    // 對方那一邊的問題換個說法
    const YWHY = { full: '對方的背包放不下，請對方整理背包後再確認。', dia: '對方的鑽石不夠了，請重新確認內容。', noitem: '對方放的東西已經不在背包裡，請重新確認內容。', changed: '對方的裝備強化等級變了，請重新確認內容。', locked: '對方把裝備上鎖了，請重新確認內容。', bound: '對方的裝備不能交易。', frozen: '對方有一件裝備正由營運團隊處理中，不能交易。' }
    const END = { late: '沒有回應，邀請已取消。', idle: '太久沒有動作，交易已取消。', gone: '有一方離線或離開，交易已取消。', battle: '有一方出征了，交易已取消。', off: '交易已取消。', no: '婉拒了交易邀請。' }
    const n0 = (x) => (+x || 0).toLocaleString(), dia = (x) => `<b class="c-dia">◆ ${n0(x)}</b>`
    const me = () => E.vid(), live = () => !!T.t && (T.t.st === 'ask' || T.t.st === 'open')
    const same = (a, b) => (a.dia | 0) === (b.dia | 0) && a.items.join() === b.items.join() && stkKey(a.stk) === stkKey(b.stk)
    const stkKey = (s) => Object.keys(s || {}).filter((k) => s[k] > 0).sort().map((k) => k + s[k]).join()
    const mineOf = (t) => ({ dia: +t.mine.dia || 0, items: t.mine.items.map((i) => i.u), stk: { ...t.mine.stk } })
    const none = (o) => !(+o.dia > 0) && !o.items.length && !stkKey(o.stk)

    // ── 連線：提示與輪詢
    function sub() { const c = E.net(), v = me(); if (c && v && T.on && T.subC !== c) { c.sub('f/' + v); T.subC = c } }
    function hint(t) { const c = E.net(); if (c && c.online && t && t.v) c.pub('f/' + t.v, 't') }
    function msg() { // 收到提示（任何人都能送，所以只是「去問伺服器」；至少間隔 0.4 秒，沒有交易時 2 秒）
        if (!T.on || E.battle() || E.state !== 'town') return
        if (live()) T.pushOk = T.t.id
        const gap = Math.max(0, T.last + (T.t ? 400 : 2000) - performance.now()); clearTimeout(T.pollT); T.pollT = setTimeout(poll, gap)
    }
    function next(ms) { clearTimeout(T.pollT); if (live()) T.pollT = setTimeout(poll, ms) }
    async function poll() {
        clearTimeout(T.pollT)
        if (!E.acct() || E.battle() || T.busy) { next(1000); return }
        T.last = performance.now(); const id = T.t && T.t.id, uid = E.uid(), q = T.seq
        let r = null; try { r = await E.sync('trade_state', { p_id: id || null }, { rev: true }) } catch (_) { }
        if (E.uid() !== uid || (T.t ? T.t.id : null) !== (id || null)) { next(1000); return } // 查詢途中換了帳號或換了一筆
        if (T.seq !== q) { next(400); return } // 查詢途中自己按了什麼：這份可能是按之前的舊狀態，丟掉重查，畫面不會退回去
        if (r && r.ok) { gate(r); if (r.t || id) take(r.t) }
        else if (r && r.reason === 'old') { T.on = false; T.offUntil = Date.now() + 3600000 }
        next(T.t && T.pushOk === T.t.id ? 5000 : 2000)
    }
    function gate(r) { if ('on' in r) { T.on = !!r.on; if (!T.on) T.offUntil = Date.now() + 1800000 } if (r.cfg) T.cfg = r.cfg; if ('ops' in r) T.ops = !!r.ops; sub() }
    // 進城：讀一次開放狀態與自己進行中的交易（重新整理、換裝置都接得回來）
    function town() {
        if (!E.acct()) return
        if (T.uid !== E.uid()) { reset(); T.uid = E.uid(); T.on = null; T.offUntil = 0; T.subC = null }
        if (T.on === false && Date.now() < T.offUntil) return
        poll()
    }
    function leave() { if (live()) { call('trade_cancel', { p_id: T.t.id }); reset() } } // 離開城鎮：交易取消（東西都還在自己的背包）
    function reset() { clearTimeout(T.pollT); clearTimeout(T.pushT); Object.assign(T, { t: null, d: D0(), sel: '', warn: '', hold: 0, arm: 0 }); if (T.open) hide(); ask() }
    async function call(fn, args, o) {
        T.busy++; T.seq = (T.seq || 0) + 1
        let r; try { r = await E.sync(fn, args, o || {}) } catch (_) { r = { ok: false, reason: 'net' } }
        T.busy--; T.last = performance.now()
        if (r && r.cfg) T.cfg = r.cfg
        if (r && r.t) { hint(r.t) }
        return r || { ok: false, reason: 'net' }
    }
    // 伺服器的最新狀態
    function take(t) {
        const o = T.t; if (!t) { if (o) reset(); return }
        if (o && o.id === t.id && o.st === 'done') return
        T.t = t; T.left = t.left; T.leftAt = performance.now()
        if (t.st === 'open') {
            const fresh = !o || o.id !== t.id || o.st !== 'open'
            if (fresh) { const b = E.bless(); if (b) b.then(() => render()) // 精華與祝福石能不能放（讀一次）
                T.d = mineOf(t); T.sel = ''; T.warn = ''; show(); E.tone(880, 0.1, 'triangle', 0.06); E.tone(1175, 0.14, 'triangle', 0.06, 0, 0.1); if (none(t.mine)) E.chatLine('sys', '', `⚖ 開始和 ${E.clean(t.n)} 交易。`) }
            else {
                if (JSON.stringify(o.your) !== JSON.stringify(t.your)) { T.warn = o.mk ? '對方改了內容，請重新看一次。' : ''; T.hold = performance.now() + 1200; E.tone(620, 0.07, 'triangle', 0.05) }
                else if ((o.mk && !t.mk) || (o.yk && !t.yk)) { T.warn = T.warn || '確認已取消，內容可以再修改。'; }
                if (!(o.mk && o.yk) && t.mk && t.yk) { T.hold = performance.now() + 1200; T.warn = ''; E.tone(990, 0.09, 'triangle', 0.05) } // 剛進入最終確認：按鈕晚一點才能按，避免連點直接成交
                if (!T.pushT && !T.sending) T.d = mineOf(t)
            }
        } else if (t.st === 'done') {
            T.d = D0(); clearTimeout(T.pushT); T.pushT = 0; show(); E.coin(); E.refresh()
            const g = t.res.got, s = t.res.gave
            E.chatLine('sys', '', none(g) ? `🎁 你送給 ${E.clean(t.n)}：${plain(s)}。` : none(s) ? `🎁 收到 ${E.clean(t.n)} 的贈送：${plain(g, 1)}。` : `⚖ 和 ${E.clean(t.n)} 交易完成：給出 ${plain(s)}，得到 ${plain(g, 1)}。`)
        } else if (t.st !== 'ask') {
            const w = t.why, byMe = (w === 'a') === t.ask && (w === 'a' || w === 'b')
            const mine = t.ask // 這筆是我提出的
            reset()
            if (t.st === 'no') { if (mine) E.toast(`${E.clean(t.n)} ${END.no}`, true) }
            else if (!byMe && (mine || o)) E.toast(w === 'a' || w === 'b' ? `${E.clean(t.n)} 取消了交易。` : w === 'late' ? (mine ? `${E.clean(t.n)} ${END.late}` : '交易邀請已逾時。') : END[w] || END.off, true)
            return
        } else if (!o || o.id !== t.id) { if (!t.ask) { E.initAudio(); E.tone(784, 0.1, 'triangle', 0.07); E.tone(1047, 0.16, 'triangle', 0.07, 0, 0.12) } }
        ask(); render()
    }
    const plain = (o, got) => { const a = o.items.map((i) => `【${E.instName(i)}】`); for (const k in o.stk) if (o.stk[k] > 0 && E.ITEMS[k]) a.push(`${E.ITEMS[k].name} ×${n0(o.stk[k])}`); if (+o.dia > 0) a.push(`◆ ${n0(got ? o.net : o.pay)}`); return a.join('、') || '沒有東西' }

    // ── 邀請
    async function invite(name) {
        if (T.busy) return
        if (live()) { if (T.t.st === 'open') return show(); E.toast(WHY.busy, true); return }
        if (!E.near(name)) return E.toast('走近一點，才能提出交易。', true)
        const r = await call('trade_ask', { p_name: name })
        if (r.ok) { take(r.t); next(2000) } else { E.tone(240, 0.12, 'square', 0.05, -60); E.toast(WHY[r.reason] || WHY.net, true) }
    }
    async function answer(yes) {
        const t = T.t; if (!t || t.st !== 'ask' || t.ask || T.busy) return
        if (yes && E.busy()) return E.toast('先關閉目前的視窗，再接受交易。', true)
        const r = await call('trade_answer', { p_id: t.id, p_yes: yes })
        if (r.ok && yes) { take(r.t); next(1500) } else { reset(); if (!r.ok) E.toast(WHY[r.reason] || WHY.net, true) }
    }
    async function cancel() { const t = T.t; if (!t) return hide(); if (!live()) return reset(); const r = await call('trade_cancel', { p_id: t.id }); if (r.t && r.t.st === 'done') take(r.t); else { reset(); E.toast('交易取消，東西都還在你的背包。') } }

    // ── 內容：改了之後 0.45 秒沒有再改就送出整份；版本對不上（對方剛好也改了）就用最新版本再送一次
    function edit() { if (!T.t || T.t.st !== 'open') return; T.warn = ''; clearTimeout(T.pushT); T.pushT = setTimeout(push, 450); render() }
    async function push() {
        T.pushT = 0; if (T.sending || !T.t || T.t.st !== 'open') return
        T.sending = true
        for (let i = 0; i < 4 && T.t && T.t.st === 'open' && !same(T.d, mineOf(T.t)); i++) {
            const d = JSON.parse(JSON.stringify(T.d)), r = await call('trade_set', { p_id: T.t.id, p_ver: T.t.ver, p_dia: d.dia, p_items: d.items, p_stk: d.stk }, { flush: true })
            if (!T.t) break
            if (r.ok) { take(r.t); if (same(d, T.d)) break; continue }
            if (r.reason === 'ver' && r.t) { take(r.t); continue }
            if (r.reason === 'closed') { take(r.t); break }
            T.d = mineOf(T.t); T.warn = WHY[r.reason] || WHY.net; E.tone(240, 0.12, 'square', 0.05, -60); break
        }
        T.sending = false; if (T.t && T.t.st === 'open' && !same(T.d, mineOf(T.t)) && !T.pushT) T.pushT = setTimeout(push, 300)
        render()
    }
    async function confirm(step) {
        const t = T.t; if (!t || t.st !== 'open' || T.busy || T.pushT || T.sending || (step === 2 && performance.now() < T.hold)) return
        T.arm = 0; const p = call('trade_ok', { p_id: t.id, p_ver: T.rv, p_step: step }, { rev: true, flush: step === 2 }); render()
        const r = await p; if (!T.t || T.t.id !== t.id) return
        if (r.t) take(r.t)
        if (r.ok) E.tone(step ? 880 : 420, 0.08, 'triangle', 0.05)
        else if (T.t) { T.warn = r.reason === 'ver' ? '對方改了內容，請重新看一次。' : (r.who === 'you' && YWHY[r.reason]) || WHY[r.reason] || WHY.net; E.tone(240, 0.12, 'square', 0.05, -60) }
        render(); next(1500)
    }

    // ── 視窗
    function show() { if (T.open) return render(); T.open = true; E.hideTip(); E.joyStop(); E.show('#trade', true); render() }
    function hide() { T.open = false; T.html = ''; E.show('#trade', false); E.hideTip() }
    function close() { if (!T.t || T.t.st === 'done') { reset(); return } if (T.arm === 1) { T.arm = 0; cancel() } else { T.arm = 1; T.warn = '再按一次 ✕ 就取消這筆交易。'; render(); setTimeout(() => { if (T.arm === 1) { T.arm = 0; T.warn = ''; render() } }, 4000) } }
    const leftS = () => Math.max(0, Math.ceil(T.left - (performance.now() - T.leftAt) / 1000))
    // 邀請的小視窗：不擋操作
    function ask() {
        const el = $('#trAsk'), t = T.t, on = !!t && t.st === 'ask' && E.state === 'town'; E.show('#trAsk', on); if (!on) { $('#trAsk')._h = ''; return }
        const h = t.ask ? `<span>等待 <b>${E.esc(E.clean(t.n))}</b> 回應交易邀請…<i></i></span><span class="trb"><button type="button" class="btn dim" data-tr="cancel">取消</button></span>`
            : `<span>⚖ <b>${E.esc(E.clean(t.n))}</b> 想和你交易<i></i></span><span class="trb"><button type="button" class="btn" data-tr="yes">接受</button><button type="button" class="btn dim" data-tr="no">婉拒</button></span>`
        if (el._h !== h) { el._h = h; el.innerHTML = h }
        el.querySelector('i').textContent = leftS() // 倒數只換數字：按鈕不重建，按下去才不會落空
    }
    const slot = (i, key, n) => { const I = E.ITEMS[i.k] || {}; return `<button type="button" class="slot q${I.q || 0}${T.sel === key ? ' sel' : ''}" data-ti="${key}"><i class="ico" style="${E.icoPos(I)}"></i>${n > 1 ? `<b>${n0(n)}</b>` : ''}${i.e ? `<em class="en">+${i.e}</em>` : ''}</button>` }
    function box(o, side, edit) {
        const c = T.cfg, s = E.feeSplit(+o.dia || 0, c), ks = Object.keys(o.stk).filter((k) => o.stk[k] > 0 && E.ITEMS[k])
        let h = `<div class="trg">${o.items.map((i, x) => slot(i, side + x)).join('')}${ks.map((k) => slot({ k }, side + k, o.stk[k])).join('')}`
        const n = o.items.length + ks.length; for (let i = n; i < Math.max(8, Math.ceil(n / 4) * 4); i++) h += '<div class="slot empty"></div>'
        h += '</div>'
        if (edit) h += `<label class="trd c-dia">◆<input class="field" id="trDia" inputmode="numeric" maxlength="7" value="${o.dia || ''}" placeholder="鑽石" autocomplete="off"><small>持有 ${n0(E.save.dia)}</small></label>`
        else h += `<div class="trd">${+o.dia > 0 ? dia(o.dia) : '<small>沒有鑽石</small>'}</div>`
        h += `<div class="trfee">${+o.dia > 0 ? (side === 'y' ? `你實收 ◆ ${n0(s.net)}（手續費 ${n0(s.fee)}）` : c.fee_by === 'buyer' ? `你共付 ◆ ${n0(s.pay)}（含手續費 ${n0(s.fee)}）` : `對方實收 ◆ ${n0(s.net)}（手續費 ${n0(s.fee)}）`) : ''}</div>`
        return h
    }
    const mineView = () => ({ dia: T.d.dia, stk: T.d.stk, items: T.d.items.map((u) => E.save.bag.find((o) => o && o.u === u)).filter(Boolean) })
    // 點了一格：顯示能力與說明
    function detail(mine, your) {
        const s = T.sel; if (!s) return ''
        const o = s[0] === 'y' ? your : mine, r = s.slice(1), it = /^\d+$/.test(r) ? o.items[+r] : { k: r }
        const I = it && E.ITEMS[it.k]; if (!I) return ''
        return `<div class="trdet"><button type="button" class="trx" data-tr="unsel" aria-label="關閉說明">✕</button>${I.slot ? E.detail(it) : `<b>${E.esc(I.name)}</b><div class="gdesc">${E.esc(I.desc || '')}</div>`}</div>`
    }
    function render() {
        if (!T.open || !T.t) return
        if (T.down && T.html && performance.now() - T.down < 800) { T.defer = true; return } // 手指或滑鼠正按著：放開之後才換畫面，不會讓這一下落空
        const t = T.t, y = E.esc(E.clean(t.n)); let h = ''
        if (t.st === 'done') {
            const g = t.res.got, s = t.res.gave, gift = none(g) || none(s)
            h = `<div class="trdone"><div class="trok">${none(s) ? '收到贈送' : gift ? '贈送完成' : '交易完成'}</div><div class="trcols"><div class="trc"><div class="trh">你得到</div>${none(g) ? '<div class="trnone">—</div>' : `<div class="trg">${g.items.map((i, x) => slot(i, 'g' + x)).join('')}${Object.keys(g.stk).map((k) => slot({ k }, 'g' + k, g.stk[k])).join('')}</div>${+g.dia > 0 ? `<div class="trd">${dia(g.net)}</div>` : ''}`}</div>`
                + `<div class="trc"><div class="trh">${y} 得到</div>${none(s) ? '<div class="trnone">—</div>' : `<div class="trg">${s.items.map((i, x) => slot(i, 's' + x)).join('')}${Object.keys(s.stk).map((k) => slot({ k }, 's' + k, s.stk[k])).join('')}</div>${+s.dia > 0 ? `<div class="trd">${dia(s.net)}</div>` : ''}`}</div></div><button type="button" class="btn big" data-tr="end">完成</button></div>`
        } else {
            const mine = mineView(), your = t.your, both = t.mk && t.yk, dirty = !!T.pushT || T.sending, ed = !t.mk, P = T.d.items, c = T.cfg
            const st = (k, d) => (d ? '更新中…' : k === 2 ? '✔ 已最終確認' : k ? '🔒 已鎖定' : '選擇中')
            h = `<div class="trcols"><div class="trc me${t.mk ? ' ok' : ''}"><div class="trh">你給出<em>${st(t.mk, dirty)}</em></div>${box(mine, 'm', ed)}</div><div class="trc${t.yk ? ' ok' : ''}${performance.now() < T.hold && T.warn ? ' chg' : ''}"><div class="trh">${y} 給出<em>${st(t.yk)}</em></div>${box(your, 'y')}</div></div>`
            h += `<div class="trside">${detail(mine, your)}`
            if (ed) {
                const ks = (c.stk || []).filter((k) => E.stkCan(k, c.stk) && (E.matFree(k) > 0 || T.d.stk[k]))
                if (ks.length) h += `<div class="trstk">${ks.map((k) => `<label><i class="ico" style="${E.icoPos(E.ITEMS[k])}" title="${E.ITEMS[k].name}"></i><span>${E.ITEMS[k].name}</span><input class="field" data-tk="${k}" inputmode="numeric" maxlength="5" value="${T.d.stk[k] || ''}" placeholder="0" autocomplete="off"><small>/ ${n0(E.matFree(k))}</small></label>`).join('')}</div>`
                h += `${E.bagTabs('trade', (o) => P.includes(o.u))}<div class="trbag dgrid">${E.bagCells('trade', (o, i) => E.slot('b' + i, o).replace('class="slot', `class="slot${o && !E.can(o) && !(E.stkCan(o.k, c.stk) && E.matFree(o.k) > 0) ? ' noenh' : ''}${o && P.includes(o.u) ? ' pick' : ''}`).replace(' bad', '').replace('data-k=', 'data-tb='))}</div>`
            } else if (both) {
                const yn = none(your), mn = none(mine)
                h += `<div class="trrev${yn ? ' gift' : ''}"><div>你給出　${rev(mine, 'm')}</div><div>你得到　${rev(your, 'y')}</div>${yn ? `<p>⚠ ${y} 沒有放任何東西。這是<b>贈送</b>，送出後拿不回來。</p>` : mn ? '<p>這是對方的贈送，確認後就會收下。</p>' : '<p>確認後立刻交換，不能反悔。</p>'}</div>`
            }
            h += '</div>'
            const wait = T.busy || dirty, hold = performance.now() < T.hold, emp = none(mine) && none(your)
            h += `<div class="trft"><div class="trmsg${T.warn ? ' warn' : ''}">${T.ops ? WHY.ops : T.warn || (t.seen > 12 ? `${y} 的連線不穩，等待中…` : both ? (t.mk === 2 ? `等待 ${y} 最終確認…` : t.yk === 2 ? `${y} 已經最終確認，等你決定。` : '雙方都鎖定了，再看一次內容。') : t.mk ? `等待 ${y} 鎖定內容…` : t.yk ? `${y} 已經鎖定，換你確認內容。` : '點背包裡的裝備放入；改了內容，雙方都要重新確認。')}</div><div class="trb">`
            if (t.mk) h += `<button type="button" class="btn dim" data-tr="edit"${wait ? ' disabled' : ''}>改內容</button>`
            if (!t.mk) h += `<button type="button" class="btn big" data-tr="lock"${wait || emp || T.ops ? ' disabled' : ''}>${emp ? '先放入要給的東西' : none(mine) ? '收下對方的東西' : '鎖定內容'}</button>`
            else if (t.mk === 1) h += `<button type="button" class="btn big${none(your) ? ' red' : ''}" data-tr="final"${!both || wait || hold || T.ops ? ' disabled' : ''}>${!both ? '等對方鎖定' : none(your) ? '確認贈送' : none(mine) ? '確認收下' : '確認交換'}</button>`
            else h += '<button type="button" class="btn big" disabled>等待對方…</button>'
            h += '</div></div>'
            if (hold) setTimeout(render, Math.max(50, T.hold - performance.now() + 20))
        }
        T.rv = t.ver // 畫面上這份內容的版本：確認時帶它，看到的不是最新內容就不成立
        if (h === T.html) return
        // 正在輸入時不要把輸入框換掉（保留游標）
        const a = document.activeElement, fid = a && $('#tradeWin').contains(a) && a.tagName === 'INPUT' ? (a.id ? '#' + a.id : `[data-tk="${a.dataset.tk}"]`) : '', val = fid ? a.value : '', pos = fid ? a.selectionStart : 0
        T.html = h; $('#tradeTitle').textContent = t.st === 'done' ? '交易' : `和「${E.clean(t.n)}」交易`; $('#tradeBody').innerHTML = h
        if (fid) { const el = $('#tradeBody').querySelector(fid); if (el) { el.value = val; el.focus({ preventScroll: true }); try { el.setSelectionRange(pos, pos) } catch (_) { } } }
        E.layout('#tradeWin', 760)
    }
    const rev = (o, side) => { const a = o.items.map((i) => `<b style="color:${E.RARITY[(E.ITEMS[i.k] || {}).q || 0][1]}">${E.esc(E.instName(i))}</b>`); for (const k in o.stk) if (o.stk[k] > 0) a.push(`<b>${E.ITEMS[k].name} ×${n0(o.stk[k])}</b>`); if (+o.dia > 0) { const s = E.feeSplit(+o.dia, T.cfg); a.push(dia(side === 'y' ? s.net : s.pay)) } return a.join('、') || '<b class="no">沒有東西</b>' }

    // ── 操作
    $('#trade').addEventListener('pointerdown', () => { T.down = performance.now() })
    for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, () => { if (T.down) setTimeout(() => { T.down = 0; if (T.defer) { T.defer = false; render() } }, 0) })
    $('#trade').addEventListener('click', (e) => {
        const q = (s) => e.target.closest(s); let el; E.initAudio()
        if (q('#btnTradeClose')) return close()
        if ((el = q('[data-tr]'))) { if (el.disabled) return; const a = el.dataset.tr; if (a === 'lock') confirm(1); else if (a === 'final') confirm(2); else if (a === 'edit') confirm(0); else if (a === 'end') reset(); else if (a === 'unsel') { T.sel = ''; render() } return }
        if ((el = q('[data-bpg]'))) { E.bagTurn(el); return render() } // 背包分頁
        if ((el = q('[data-tb]'))) {
            const o = E.save.bag[+el.dataset.tb.slice(1)]; if (!o || !T.t || T.t.mk) return
            if (E.stkCan(o.k, T.cfg.stk)) { if (!E.matFree(o.k)) { E.tone(240, 0.08, 'square', 0.04, -40); return E.toast(`持有的【${E.instName(o)}】都是綁定的，不能交易。`, true) } const inp = $('#tradeBody').querySelector(`[data-tk="${o.k}"]`); if (inp) inp.focus(); return }
            if (!E.can(o)) { E.tone(240, 0.08, 'square', 0.04, -40); return E.toast(o.lk ? WHY.locked : o.nb ? WHY.bound : WHY.cannot, true) }
            const i = T.d.items.indexOf(o.u)
            if (i >= 0) T.d.items.splice(i, 1); else if (T.d.items.length >= (T.cfg.max || 12)) { return E.toast(`一次最多放 ${T.cfg.max || 12} 件裝備。`, true) } else T.d.items.push(o.u)
            E.tone(i >= 0 ? 520 : 760, 0.05, 'triangle', 0.04); T.sel = i >= 0 ? '' : 'm' + (T.d.items.length - 1); return edit()
        }
        if ((el = q('[data-ti]'))) { const k = el.dataset.ti; if (k[0] === 'g' || k[0] === 's') return; T.sel = T.sel === k ? '' : k; E.tone(660, 0.05, 'triangle', 0.04); render() }
    })
    $('#trade').addEventListener('input', (e) => {
        const el = e.target, v = el.value.replace(/[^\d]/g, ''); if (v !== el.value) el.value = v
        if (el.id === 'trDia') { const n = Math.min(+v || 0, Math.floor(+E.save.dia || 0)); T.d.dia = n; if (+v !== n && v) el.value = n || '' }
        else if (el.dataset.tk) { const k = el.dataset.tk, n = Math.min(+v || 0, E.matFree(k)); if (n) T.d.stk[k] = n; else delete T.d.stk[k]; if (+v !== n && v) el.value = n || '' } else return
        edit()
    })
    for (const ev of ['keydown', 'keyup']) $('#trade').addEventListener(ev, (e) => { if (e.target.tagName === 'INPUT') { e.stopPropagation(); if (ev === 'keydown' && (e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Escape')) e.target.blur() } })
    $('#trAsk').addEventListener('click', (e) => { const b = e.target.closest('[data-tr]'); if (!b) return; E.initAudio(); const a = b.dataset.tr; if (a === 'yes') answer(true); else if (a === 'no') answer(false); else cancel() })
    document.addEventListener('click', (e) => { const b = e.target.closest('[data-trask]'); if (!b || b.disabled) return; e.stopPropagation(); E.tone(700, 0.05, 'triangle', 0.04); const n = b.dataset.trask; E.closeView(); invite(n) })
    setInterval(() => { if (T.on && E.state === 'town') sub(); if (T.t && E.state !== 'town') { if (T.t.st === 'done') reset(); else leave() } else if (T.t && T.t.st === 'ask') ask(); if (T.on === null && E.state === 'town' && E.acct() && Date.now() > T.offUntil && !T.busy && performance.now() - T.last > 30000) town() }, 1000)
    window.addEventListener('resize', () => { if (T.open) E.layout('#tradeWin', 760) })
    // 勇者資訊上的按鈕（沒開放、對方不在村裡 → 空字串）
    const btnHtml = (n, cls) => (T.on && E.acct() && E.here(n) && E.clean(n) !== E.myName() ? `<button type="button" class="${cls}" data-trask="${E.esc(E.clean(n))}">⚖ 交易・贈送</button>` : '')
    return { T, town, leave, msg, close, btnHtml, invite, poll, isOpen: () => T.open }
}
