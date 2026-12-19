// ── 戰友（內部開發版本 v1.21.0，2026-12-14；正式公告版本 v1.18.0「冒險同行」）
//    雙向的戰友關係：送出邀請 → 對方接受才成立；任一方可以解除。關係與待處理的邀請存在伺服器（friends／friend_reqs），跨裝置都在。
//    * 資料只來自伺服器：friend_list／friend_req／friend_act（不採信用戶端自己說的名字、職業）。正式站與 Beta 各一份（env 欄位），互不相通。
//    * 在線狀態不輪詢資料庫：戰友在線時本來就在大廳頻道送位置封包，名字與身分來自伺服器登記的聊天金鑰（chat_who，登記的大廳代號要對得上，冒充不了別人的名字）。
//      封包的 a[4]：0 城鎮／1 出征／2 團本（v1.21.0 起；舊版用戶端只送 0／1）。離線時顯示伺服器記錄的最後上線時間。
//    * 提示頻道 f/<語音代號>：有人對你送邀請、接受、解除時發一個沒有內容的提示（'f'），收到的人再向伺服器重抓一次（至少間隔 15 秒，戰鬥中不抓，回城再抓）；
//      邀請戰友加入團本時發 'r'，對方的團本視窗馬上查一次邀請（不用等 20 秒的例行查詢）。提示任何人都能送，所以只是「去問伺服器」，內容一律以伺服器為準。
//    * 封鎖名單與聊天、語音共用：封鎖戰友會一併解除戰友關係、拒絕／收回邀請；被封鎖的人不能邀請你（伺服器檢查）。
//    * 沒有獎勵、親密度、私訊；不影響戰鬥數值與經濟。
window.OLFriend = function (E) {
    const $ = E.$
    const VID = /^v[0-9a-f]{15}$/
    const F = { on: null, d: null, t: -1e9, busy: false, open: false, msg: '', warn: false, dirty: false, hintT: 0, rT: 0, timer: 0, offUntil: 0, subC: null, subT: '', seenInc: null, seenFr: null, conf: '', confT: 0, outs: false, hot: new Map(), said: new Map(), lastOn: new Map(), html: '' }
    const WHY = {
        gone: '找不到這位勇者。', self: '不能邀請自己。', blocked: '你封鎖了這位勇者：解除封鎖後才能邀請。', nope: '無法邀請這位勇者。',
        wait: '對方最近才拒絕或解除過，過一陣子再試。', full: '你的戰友已經滿了，先解除一些再邀請。', tfull: '對方的戰友已經滿了。',
        outfull: '送出中的邀請太多了：等對方回覆，或先收回一些。', many: '今天送出的邀請太多了，明天再試。', off: '戰友功能還在測試中。',
        banned: '帳號目前無法使用戰友功能。', noname: '先替角色取好名字。', bad: '操作失敗，請再試一次。', net: '連線不穩，請稍後再試。'
    }
    const ok = () => F.on === true && E.acct() && who()
    // 換帳號（登出再用另一個帳號進來）：上一個帳號的名單、提示頻道都不留
    function who() {
        const u = E.uid(); if (u === F.uid) return true
        Object.assign(F, { uid: u, on: null, d: null, t: -1e9, dirty: false, offUntil: 0, seenInc: null, seenFr: null, conf: '', html: '' }); F.hot.clear(); F.said.clear(); F.lastOn.clear()
        if (F.subC && F.subT) F.subC.unsub(F.subT); F.subT = ''; F.subC = null; if (F.open) close(); hud()
        return false
    }
    const list = () => (F.d && Array.isArray(F.d.fr) ? F.d.fr : [])
    const inc = () => (F.d && Array.isArray(F.d.inc) ? F.d.inc.filter((x) => !E.blocked(x[0])) : [])
    const outs = () => (F.d && Array.isArray(F.d.out) ? F.d.out : [])
    const low = (n) => String(n || '').toLowerCase()

    // ── 伺服器
    async function fetch(force) {
        who()
        if (F.busy || !E.acct() || E.battle() || (!force && Date.now() < F.offUntil)) return
        F.busy = true
        let r = null, e0 = null
        try { r = await E.rpc('friend_list', {}) } catch (e) { e0 = e }
        F.busy = false; F.t = performance.now()
        if (E.uid() !== F.uid) return // 查詢途中換了帳號
        if (r && r.ok) { F.on = true; F.dirty = false; take(r) }
        else if (r && (r.reason === 'off' || r.reason === 'banned' || r.reason === 'noname')) { F.on = false; F.d = null; F.offUntil = Date.now() + (r.reason === 'noname' ? 60000 : 3600000); if (F.open) close() }
        else if (e0 && E.noFn(e0)) { F.on = false; F.offUntil = Date.now() + 3600000 }
        hud(); render()
    }
    // 新資料：和上一份比，有新的邀請、剛成為戰友的人就在聊天欄說一聲（第一次載入不說）
    function take(r) {
        const first = !F.seenInc
        F.d = { fr: Array.isArray(r.fr) ? r.fr : [], inc: Array.isArray(r.inc) ? r.inc : [], out: Array.isArray(r.out) ? r.out : [], max: r.max | 0 || 50, me: typeof r.me === 'string' ? r.me : '' }
        const iv = new Set(inc().map((x) => x[0])), fv = new Set(list().map((x) => x[0]))
        if (!first) {
            for (const x of inc()) if (!F.seenInc.has(x[0])) E.chatLine('sys', '', `🤝 ${E.clean(x[1]) || '勇者'} 想成為你的戰友（點「戰友」回覆）`)
            for (const x of list()) if (!F.seenFr.has(x[0])) E.chatLine('sys', '', `🤝 你和 ${E.clean(x[1]) || '勇者'} 成為戰友了`)
        }
        F.seenInc = iv; F.seenFr = fv
        sub()
    }
    // 自己的提示頻道：拿到自己的語音代號後訂閱；大廳連線換了（重新進城）就重訂
    // 自己的語音代號：名單有就用名單的；第一次登入時名單可能比聊天金鑰登記（chat_key 會建立代號）早一步抓到、還沒有代號，就用登記拿到的（同一個代號）
    const myVid = () => (F.d && VID.test(F.d.me || '') ? F.d.me : (E.vid && E.vid()) || '')
    function sub() {
        const c = E.net(), me = F.d && myVid()
        if (!c || !me || !VID.test(me)) return
        const t = 'f/' + me
        if (F.subC === c && F.subT === t) return
        if (F.subC === c && F.subT) c.unsub(F.subT)
        c.sub(t); F.subC = c; F.subT = t
    }
    function hint(vid, k) { const c = E.net(); if (c && c.online && VID.test(vid || '')) c.pub('f/' + vid, k) }
    // 收到提示（game.js 的 netMsg 轉過來）
    function msg(t, txt) {
        if (!F.d || t !== 'f/' + myVid()) return
        const now = performance.now()
        if (txt === 'r') { if (now - F.rT > 5000) { F.rT = now; const R = E.raid(); if (R && R.poke) R.poke() } return }
        if (txt !== 'f') return
        if (E.battle() || E.state !== 'town') { F.dirty = true; return }
        const wait = 15000 - (now - F.t)
        if (wait <= 0) return fetch()
        if (!F.timer) F.timer = setTimeout(() => { F.timer = 0; if (E.state === 'town' && !E.battle()) fetch(); else F.dirty = true }, wait)
    }
    async function req(name, then) {
        name = E.clean(name); if (!name || !E.acct()) return null
        let r = null
        try { r = await E.rpc('friend_req', { p_name: name }) } catch (e) { r = { ok: false, reason: E.noFn(e) ? 'off' : 'net' } }
        if (r && r.ok) {
            hint(r.v, 'f')
            if (r.st !== 'friend') say(`已向 ${E.clean(r.n) || name} 送出戰友邀請`, false) // 直接成為戰友（對方也邀請過你）：由重抓名單時的「成為戰友了」說一次就好
            await fetch(true)
            if (r.st === 'friend' && F.open) say(`🤝 你和 ${E.clean(r.n) || name} 成為戰友了`, false)
        } else say(WHY[(r && r.reason) || 'net'] || WHY.bad, true)
        if (then) then(r)
        return r
    }
    async function act(vid, op) {
        if (!VID.test(vid || '') || !E.acct()) return null
        let r = null
        try { r = await E.rpc('friend_act', { p_vid: vid, p_op: op }) } catch (e) { r = { ok: false, reason: 'net' } }
        if (r && r.ok) { F.t = performance.now(); F.on = true; if (op !== 'cancel') hint(vid, 'f'); take(r) }
        else say(WHY[(r && r.reason) || 'net'] || WHY.bad, true)
        hud(); render(); return r
    }
    function say(t, warn) { F.msg = t; F.warn = !!warn; if (F.open) foot(); else E.chatLine(warn ? 'warn' : 'sys', '', warn ? `（${t}）` : t) }

    // ── 在線狀態：大廳頻道裡已核對身分的人（名字來自伺服器登記），依語音代號對到戰友
    function where() {
        const m = new Map(), now = Date.now()
        for (const o of E.others().values()) if (o.name !== undefined && VID.test(o.vid || '')) { m.set(o.vid, o); if (F.seenFr && F.seenFr.has(o.vid)) F.lastOn.set(o.vid, now) }
        return m
    } // lastOn：這次開遊戲時最後一次看到戰友在線（比伺服器記錄的最後上線時間新，剛下線的人顯示「剛剛」）
    const stOf = (o) => (!o ? 3 : o.st === 0 ? 0 : o.rd ? 2 : 1) // 0 城鎮／1 出征／2 團本／3 離線
    function stText(o, seen) {
        const s = stOf(o)
        if (o && o.afk) return '💤 暫離' + (s === 2 ? '・團本' : s === 1 ? '・出征' : '') // 背景或斷線寬限中（最多 60 秒，之後才算離線）
        if (o && o.ah) return '🤖 自動狩獵中' // 只顯示狀態，不透露是否持有月卡、剩餘時間或期限
        if (s === 0) return '城鎮'
        if (s === 2) return '☠ 團本中'
        if (s === 1) return '⚔ 出征・' + E.dgName(o.dg)
        return '離線' + (seen > 0 ? '・' + ago(seen) : '')
    }
    function ago(ms) {
        const m = Math.max(0, (Date.now() - ms) / 60000)
        return m < 5 ? '剛剛' : m < 60 ? `${Math.floor(m)} 分鐘前` : m < 1440 ? `${Math.floor(m / 60)} 小時前` : m < 43200 ? `${Math.floor(m / 1440)} 天前` : '很久以前'
    }
    // 城鎮裡出現的戰友：聊天欄說一聲（同一位 10 分鐘內只說一次；登入時已經在線的不說）。回傳 true = 已經說過了（game.js 就不另說「來到中央村」）
    function seen(o, fresh) {
        if (!ok() || !o.vid || !F.seenFr || !F.seenFr.has(o.vid)) return false
        const now = performance.now(), t = F.said.get(o.vid) || -1e9; F.said.set(o.vid, now)
        if (!fresh || now - t < 600000) return now - t < 600000
        E.chatLine('sys', '', `🤝 戰友 ${o.name} ${stOf(o) === 0 ? '上線了' : stOf(o) === 2 ? '上線了（團本中）' : '上線了（出征中）'}`)
        return true
    }
    // 某位勇者和我的關係（用名字比對；勇者資訊、團本結算、名字選單用）：fr 戰友／out 已送出／in 等我回覆／'' 都不是；null = 功能沒開
    function rel(name) {
        if (!ok() || !F.d) return null
        const n = low(E.clean(name)); if (!n) return null
        if (list().some((x) => low(x[1]) === n)) return 'fr'
        if (inc().some((x) => low(x[1]) === n)) return 'in'
        if (outs().some((x) => low(x[1]) === n)) return 'out'
        return ''
    }
    const vidOf = (name, arr) => { const n = low(E.clean(name)); const x = arr.find((y) => low(y[1]) === n); return x ? x[0] : '' }
    // 加戰友（各入口共用）：對方已經邀請我 → 直接接受
    async function add(name, then) {
        const r0 = rel(name)
        if (r0 === 'in') { const r = await act(vidOf(name, inc()), 'yes'); if (then) then(r); return r } // 成功時 take() 會在聊天欄說「成為戰友了」
        return req(name, then)
    }
    // 在城鎮、沒有出征的在線戰友（團本等待室的邀請按鈕用）
    function onlineTown() {
        if (!ok()) return []
        const w = where(), out = []
        for (const x of list()) { const o = w.get(x[0]); if (o && stOf(o) === 0 && !o.afk) out.push({ v: x[0], n: E.clean(o.name) || E.clean(x[1]) || '勇者' }) }
        return out
    }
    // 自己正在隊伍等待室（可以邀請人）
    const roomOpen = () => { const R = E.raid(), rm = R && R.R && R.R.st && R.R.st.room; return rm && rm.state === 'open' && !rm.auto ? rm : null }
    async function raidInvite(v, n) {
        const R = E.raid(); if (!R || !R.invite) return
        const r = await R.invite(n)
        if (r && r.ok) { F.hot.set(v, performance.now()); hint(v, 'r'); if (F.open) { say(`已邀請 ${n} 加入討伐隊（3 分鐘內有效）`, false); render() } }
        else if (F.open) say((R.why && R.why(r)) || WHY.net, true)
    }
    const invited = (v) => performance.now() - (F.hot.get(v) || -1e9) < 180000

    // ── 視窗
    function dom() {
        if ($('#friend')) return
        const w = document.createElement('div'); w.id = 'friend'; w.className = 'hidden'
        w.innerHTML = '<div id="frWin" class="win"><div class="wtitle"><span>戰友</span><button class="wx" data-a="x" title="關閉 (F／Esc)" aria-label="關閉">✕</button></div><div id="frList"></div>'
            + '<div id="frFoot"><div class="fradd"><input id="frIn" class="field" maxlength="20" placeholder="輸入勇者名稱" autocomplete="off" spellcheck="false"><button class="btn" data-a="add">邀請戰友</button></div><div id="frMsg"></div></div></div>'
        document.body.appendChild(w)
        w.addEventListener('pointerdown', (e) => { if (e.target === w) close() })
        w.addEventListener('click', (e) => { const el = e.target.closest('[data-a]'); if (el && !el.disabled) click(el.dataset.a, el) })
        w.addEventListener('keydown', (e) => { if ((e.code === 'Enter' || e.code === 'NumpadEnter') && e.target.id === 'frIn') click('add'); if (e.code === 'Escape') close(); e.stopPropagation() })
    }
    function open() {
        if (!ok() || E.state !== 'town') return
        dom(); E.initAudio(); E.tone(700, 0.07, 'triangle', 0.05); E.hideTip(); E.joyStop()
        F.open = true; F.msg = ''; F.conf = ''; F.html = ''; E.show('#friend', true); render(); foot()
        if (performance.now() - F.t > 30000 || F.dirty) fetch()
    }
    function close() { if (!F.open) return; F.open = false; E.show('#friend', false); const i = $('#frIn'); if (i) i.blur() }
    function toggle() { if (F.open) close(); else open() }
    async function click(a, el) {
        if (a === 'x') { E.tone(520, 0.07, 'triangle', 0.05); return close() }
        const v = el && el.dataset.v, n = el && el.dataset.n
        if (a === 'peek') { if (n) { E.peek(n) } return }
        if (a === 'outs') { F.outs = !F.outs; F.html = ''; return render() }
        if (a === 'del') { F.conf = v; F.confT = performance.now(); F.html = ''; return render() }
        if (a === 'raid') { el.disabled = true; return raidInvite(v, n) }
        if (a === 'dm') { close(); return E.dm(v, n) }
        E.tone(700, 0.05, 'triangle', 0.04)
        if (a === 'add') {
            const i = $('#frIn'), nm = E.clean(i && i.value); if (!nm) return
            const b = el || $('#frFoot [data-a="add"]'); if (b) b.disabled = true
            await add(nm, (r) => { if (r && r.ok && i) i.value = '' })
            if (b) b.disabled = false; return
        }
        if (el) el.disabled = true
        if (a === 'yes' || a === 'no' || a === 'cancel') await act(v, a)
        else if (a === 'del2') { F.conf = ''; const nm = n; const r = await act(v, 'del'); if (r && r.ok) say(`已和 ${nm} 解除戰友關係`, false) }
    }
    function foot() { const m = $('#frMsg'); if (!m) return; m.textContent = F.msg; m.className = F.warn ? 'warn' : '' }
    const clsTag = (k, lv) => { const C = E.CLASSES[k] || E.CLASSES.knight; return `<span class="frc" style="color:${C.c}">${C.name}<b>Lv ${lv | 0}</b></span>` }
    function render() {
        if (!F.open) return
        if (F.conf && performance.now() - F.confT > 4000) F.conf = ''
        const w = where(), rm = roomOpen(), inRoom = rm ? new Set(rm.mem.map((m) => low(m.n))) : null
        let h = ''
        if (!F.d) h = `<div class="frnone">${F.busy || F.on === null ? '正在向伺服器查詢…' : WHY.net}</div>`
        else {
            const fr = list(), ic = inc(), on = fr.filter((x) => w.has(x[0])).length
            h += `<div class="frhd"><span>戰友 <b>${fr.length}</b> / ${F.d.max}</span><span class="frol"><i class="frd s0"></i>在線 ${on}</span></div>`
            if (ic.length) {
                h += '<div class="frsec inc"><div class="frh">🤝 戰友邀請</div>'
                for (const x of ic) h += `<div class="frr"><span class="frn" data-a="peek" data-n="${E.esc(x[1])}">${E.esc(E.clean(x[1]) || '勇者')}</span>${clsTag(x[2], x[3])}<span class="frb"><button class="btn" data-a="yes" data-v="${x[0]}">接受</button><button class="btn dim" data-a="no" data-v="${x[0]}">拒絕</button></span></div>`
                h += '</div>'
            }
            if (!fr.length) h += '<div class="frnone">還沒有戰友。點城鎮裡的勇者、聊天室的名字，或在下面輸入名字，就能邀請他成為戰友。</div>'
            else {
                const rows = fr.map((x) => { const o = w.get(x[0]); return { x, o, s: stOf(o) } }).sort((a, b) => a.s - b.s || (b.x[4] | 0) - (a.x[4] | 0))
                h += '<div class="frsec list">'
                for (const { x, o, s } of rows) {
                    const name = o ? E.clean(o.name) || x[1] : x[1], k = o ? E.CLSK[o.cls] || x[2] : x[2], lv = o && o.jl ? o.jl : x[3]
                    let b = ''
                    if (rm && s === 0 && !inRoom.has(low(name))) b += invited(x[0]) ? '<button class="btn dim" disabled>已邀請</button>' : `<button class="btn rv" data-a="raid" data-v="${x[0]}" data-n="${E.esc(name)}" title="邀請加入討伐隊">☠ 邀請</button>`
                    if (o && s !== 3 && E.dm) b += `<button class="btn" data-a="dm" data-v="${x[0]}" data-n="${E.esc(name)}" title="私訊" aria-label="私訊 ${E.esc(name)}">✉</button>`
                    b += F.conf === x[0] ? `<button class="btn red" data-a="del2" data-v="${x[0]}" data-n="${E.esc(name)}">解除？</button>` : `<button class="btn x" data-a="del" data-v="${x[0]}" title="解除戰友" aria-label="解除戰友">✕</button>`
                    h += `<div class="frr${s === 3 ? ' off' : ''}"><i class="frd s${s}"></i><span class="frn" data-a="peek" data-n="${E.esc(name)}">${E.esc(E.clean(name) || '勇者')}</span>${clsTag(k, lv)}<span class="frs">${E.esc(stText(o, Math.max(+x[4] || 0, F.lastOn.get(x[0]) || 0)))}</span><span class="frb">${b}</span></div>`
                }
                h += '</div>'
            }
            const ot = outs()
            if (ot.length) {
                h += `<button class="frtog" data-a="outs">已送出的邀請（${ot.length}）${F.outs ? '▴' : '▾'}</button>`
                if (F.outs) { h += '<div class="frsec out">'; for (const x of ot) h += `<div class="frr"><span class="frn" data-a="peek" data-n="${E.esc(x[1])}">${E.esc(E.clean(x[1]) || '勇者')}</span><span class="frs">等待回覆</span><span class="frb"><button class="btn dim" data-a="cancel" data-v="${x[0]}">收回</button></span></div>`; h += '</div>' }
            }
        }
        if (h === F.html) return
        F.html = h; const el = $('#frList'), top = el.scrollTop; el.innerHTML = h; el.scrollTop = top
        layout()
    }
    function layout() {
        const w = $('#frWin'); if (!w) return
        w.classList.toggle('port', E.W < 520)
    }
    function hud() {
        const b = $('#btnFriend'); if (!b) return
        const on = ok()
        b.classList.toggle('hidden', !on); b.classList.toggle('unread', on && inc().length > 0)
    }
    // ── 外部掛點
    // 回到城鎮：第一次、提示沒處理的、或 5 分鐘沒更新過才向伺服器抓（平常不輪詢）
    function town() {
        if (!E.acct()) { hud(); return }
        if (F.on === null || F.dirty || performance.now() - F.t > 300000) fetch()
        else { sub(); hud() }
    }
    // 封鎖了某人：一併解除戰友、拒絕他的邀請、收回送給他的邀請
    function blocked(vid) {
        if (!ok() || !VID.test(vid || '')) return
        const op = list().some((x) => x[0] === vid) ? 'del' : (F.d.inc || []).some((x) => x[0] === vid) ? 'no' : outs().some((x) => x[0] === vid) ? 'cancel' : ''
        if (op) act(vid, op)
    }
    // 每秒一次（城鎮）：視窗開著時更新在線狀態；大廳連線換了重訂提示頻道
    setInterval(() => {
        if (F.d) { sub(); if (E.state === 'town' || E.state === 'watch') where() }
        if (E.state === 'town' && F.on === null && !F.busy && E.acct() && performance.now() - F.t > 30000) fetch() // 進城時帳號還沒準備好：準備好之後補抓第一次
        if (F.open) { if (E.state !== 'town') close(); else render() }
    }, 1500)
    window.addEventListener('resize', () => { if (F.open) layout() })
    // 團本結算、勇者資訊上的「加戰友」按鈕（data-fradd = 名字）：一個委派處理全部
    document.addEventListener('click', (e) => {
        const b = e.target.closest('[data-fradd]'); if (!b || b.disabled) return
        e.stopPropagation(); b.disabled = true; E.tone(700, 0.05, 'triangle', 0.04)
        const n = b.dataset.fradd
        add(n, (r) => { if (r && r.ok) { b.textContent = rel(n) === 'fr' ? '✓ 戰友' : '已邀請'; b.classList.add('done') } else { b.textContent = '無法邀請'; b.title = WHY[(r && r.reason) || 'net'] || WHY.bad; b.classList.add('done') } }) // 失敗：按鈕上直接說（結算畫面看不到聊天欄），原因另外寫在聊天欄
    })
    // 給其他介面用的按鈕（null = 不顯示）
    function btnHtml(name, cls) {
        const r = rel(name); if (r === null || !E.clean(name) || low(E.clean(name)) === low(E.myName())) return ''
        const c = cls || 'btn frbtn'
        if (r === 'fr') return `<span class="${c} done">✓ 戰友</span>`
        if (r === 'out') return `<button type="button" class="${c} done" disabled>已邀請戰友</button>`
        return `<button type="button" class="${c}" data-fradd="${E.esc(E.clean(name))}">${r === 'in' ? '🤝 接受戰友' : '🤝 加為戰友'}</button>`
    }
    return { F, open, close, toggle, isOpen: () => F.open, town, fetch, msg, seen, rel, add, btnHtml, onlineTown, invited, raidInvite, blocked, hud, on: ok }
}
