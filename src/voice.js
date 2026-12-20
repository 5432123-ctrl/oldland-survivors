// OLDLAND Survivors — 遊戲內語音「冒險者酒館」（2026-12-13 Beta）
// 語音走自架的 LiveKit（wss://voice.oldland.tw）；進房憑證、人數、檢舉、禁言都由伺服器（supabase/schema.sql 的 @voice 段落）決定。
//   * 這個檔案只有介面與連線控制（約 30 KB）；LiveKit SDK（src/livekit-client.umd.js，壓縮後約 170 KB）在玩家第一次按「加入語音」時才下載。
//   * 和遊戲本體解耦：語音出任何問題（SDK 下載失敗、伺服器沒回應、麥克風被拒）都只影響語音自己，不擋登入、進城與戰鬥。
//   * 打開語音面板不會暫停遊戲；收起面板、進入戰鬥、轉職（職業公會／展示廳）都不會斷線（城鎮以外的畫面右上角留一個小控制列：麥克風、人數、離開）。
//     語音的生命週期和角色、職業、場景分開（2026-12-16）：只有回到標題畫面、登出、換帳號、玩家自己按離開才會離開語音。
//   * 手機鎖屏、切到其他 App 回來（2026-12-16）：自己管理語音的音訊環境（AudioContext），回到前景時檢查並恢復收聽；
//     瀏覽器不讓自動恢復時，顯示「🔈 點此開聲音」並在玩家下一次點擊時恢復。恢復聲音不會碰麥克風（關著的麥克風不會被打開）。
//   * 麥克風健康檢查：玩家開著的麥克風被系統停掉或中斷（iOS 來電、鎖屏、其他 App 搶麥克風）時，回到前景自動重新取得；玩家關掉的麥克風不會被打開。
//   * 網路請求：人數只在城鎮裡、分頁在前景時查詢（每 30 秒；有人進出時另外提示一次）；戰鬥中不發出任何語音相關的請求
//     （連線中斷時等回到城鎮或玩家自己點「重新連線」才重新要憑證）。語音本身的串流就是這個功能。
//   * 不錄音、不保存任何語音內容；麥克風預設關閉，關閉時麥克風真的釋放（手機的錄音指示燈會熄滅）。
//   * 每位玩家的音量、靜音存在這台裝置（localStorage，依帳號分開）；語音總音量和遊戲的音樂、音效分開。
//   * 封鎖名單（2026-12-14 起）和文字聊天共用，由遊戲本體保管（host.blk，存在帳號的設定裡、跟著帳號同步）；
//     以前存在這台裝置的語音封鎖（pref.bl）在登入後自動併進共用名單。
// 遊戲本體（src/game.js）用 OL_VOICE.attach(host) 接上：host = { rpc, st, user, pub, sdk, touch, blk: { has(vid), set(vid, name, on), ready() } }
(function () {
    'use strict'
    const ROOM = 'tavern', COMBAT = { play: 1, pause: 1, levelup: 1, chest: 1, wheel: 1, over: 1 }
    const WHY = {
        off: '語音目前還沒開放。', banned: '帳號目前無法使用語音。', noname: '先替角色取好名字才能加入語音。', room: '這個語音房間不存在。',
        nokey: '語音伺服器正在準備中，請稍後再試。', ops: '語音暫停中，請稍後再試。', slow: '操作太頻繁了，請稍等幾秒再試。', many: '這一小時加入太多次了，請稍後再試。', full: '酒館客滿了（{max} 人），請稍後再試。',
    }
    const REASONS = [['abuse', '辱罵'], ['harass', '騷擾'], ['spam', '洗頻'], ['noise', '噪音'], ['other', '其他']]
    const V = {
        h: null, uid: null, mode: '', open: false, st: null, stAt: 0, stBusy: false, stNext: 0, rqT: 0, hintAt: 0, hintT: 0,
        lk: null, room: null, phase: 'idle', want: false, mic: false, micBusy: false, deaf: false, micDeaf: false, me: null,
        speak: new Set(), needAudio: false, poor: false, retry: 0, retryAt: 0, msg: '', msgWarn: false, msgT: 0,
        ac: null, acBad: false, acTry: 0, healAt: 0, micWant: false, micMuteAt: 0, micFixAt: 0, micFixN: 0,
        pref: { vol: 100, u: {}, bl: [] }, sel: '', rep: null, repBusy: false, drawQ: 0,
    }
    const COARSE = () => !!(window.matchMedia && matchMedia('(pointer: coarse)').matches)
    const $e = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e }
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
    const live = () => V.phase === 'live' || V.phase === 'reconnecting'
    const joined = () => V.phase !== 'idle'
    const roomCfg = () => (V.st && V.st.ok && V.st.rooms && V.st.rooms.find((r) => r.k === ROOM)) || null
    const isGm = (p) => { try { return JSON.parse(p.metadata || '{}').g === 1 } catch (_) { return false } }

    // ── 個人設定（這台裝置、這個帳號）：總音量、每位玩家的音量／靜音、封鎖名單
    const prefKey = () => 'oldland-voice-' + (V.uid || 'x')
    function prefLoad() {
        let p = null; try { p = JSON.parse(localStorage.getItem(prefKey()) || 'null') } catch (_) { }
        V.pref = { vol: p && Number.isFinite(+p.vol) ? Math.max(0, Math.min(100, Math.round(+p.vol))) : 100, u: p && p.u && typeof p.u === 'object' ? p.u : {}, bl: p && Array.isArray(p.bl) ? p.bl.filter((x) => typeof x === 'string').slice(0, 200) : [] }
    }
    function prefSave() {
        const ks = Object.keys(V.pref.u); if (ks.length > 200) for (const k of ks.slice(0, ks.length - 200)) delete V.pref.u[k]
        try { localStorage.setItem(prefKey(), JSON.stringify(V.pref)) } catch (_) { }
    }
    const uPref = (id) => { const a = V.pref.u[id]; return { vol: Array.isArray(a) && Number.isFinite(+a[0]) ? Math.max(0, Math.min(200, +a[0])) : 100, mute: !!(Array.isArray(a) && a[1]) } }
    const blocked = (id) => V.pref.bl.includes(id) || !!(V.h && V.h.blk && V.h.blk.has(id))
    const pName = (id) => { const p = V.room && V.room.remoteParticipants.get(id); return (p && p.name) || '' }
    // 舊的本機語音封鎖併進共用名單（帳號存檔讀好之後一次）
    function blkMigrate() {
        if (!V.pref.bl.length || !V.h || !V.h.blk || !V.h.blk.ready()) return
        for (const id of V.pref.bl) V.h.blk.set(id, pName(id) || '勇者', true)
        V.pref.bl = []; prefSave()
    }
    const silenced = (id) => blocked(id) || uPref(id).mute

    // ── 介面元素（第一次 attach 時建立；之後只改文字與 class）
    const UI = {}
    function build() {
        UI.dock = $e('div', 'hidden'); UI.dock.id = 'vcd'
        UI.dock.innerHTML = '<div class="vcbar"><button type="button" class="vcpill" data-a="open" aria-label="語音聊天（冒險者酒館）"><i class="vcic">🎙</i><span class="vcn"></span></button>'
            + '<button type="button" class="vcmic" data-a="mic" aria-label="麥克風"><i>🎙</i></button>'
            + '<button type="button" class="vcroom" data-a="open" aria-label="打開語音面板"><span class="vct"></span><span class="vcn"></span></button>'
            + '<button type="button" class="vcbye" data-a="leave" title="離開語音" aria-label="離開語音">⏏</button></div>'
            + '<div class="vcspk"></div><div class="vcmsg hidden"></div>'
        UI.panel = $e('div', 'win hidden'); UI.panel.id = 'vcp'; UI.panel.setAttribute('role', 'dialog'); UI.panel.setAttribute('aria-label', '語音聊天')
        UI.audio = $e('div'); UI.audio.id = 'vca'; UI.audio.hidden = true
        document.body.append(UI.dock, UI.panel, UI.audio)
        // 拖曳音量時不重畫面板（重畫會中斷拖曳）；放開後補畫
        UI.panel.addEventListener('pointerdown', (e) => { if (e.target.type === 'range') V.drag = true })
        window.addEventListener('pointerup', () => { if (V.drag) { V.drag = false; if (V.dirty) { V.dirty = false; draw() } } }, true)
        for (const root of [UI.dock, UI.panel]) {
            root.addEventListener('click', onClick)
            root.addEventListener('input', onInput)
            root.addEventListener('change', (e) => { if (e.target.type === 'range') { prefSave(); e.target.blur() } }) // 拖完就放開焦點：WASD、空白鍵回到遊戲
            root.addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT' && e.target.type !== 'range') e.stopPropagation(); if (e.code === 'Escape') { e.stopPropagation(); close() } })
        }
        // 面板開著時按 Esc 先收起面板（不切換暫停、不關其他視窗）
        window.addEventListener('keydown', (e) => { if (V.open && e.code === 'Escape' && !e.repeat) { e.stopImmediatePropagation(); e.preventDefault(); close() } }, true)
    }
    function onClick(e) {
        const b = e.target.closest('[data-a]'); if (!b) return
        const a = b.dataset.a, id = b.dataset.id || ''
        if (b.tagName === 'BUTTON') b.blur() // 按鈕不留焦點：戰鬥中按空白鍵（翻滾）不會又按到語音的按鈕
        if (a === 'open') { if (V.phase === 'dropped' && V.mode !== 'town') { join(); return } if (V.needAudio) { unlockAudio(); if (V.mode !== 'town') return } toggle() }
        else if (a === 'close') close()
        else if (a === 'join') join()
        else if (a === 'leave') leave('manual')
        else if (a === 'mic') { if (V.needAudio) unlockAudio(); setMic(!V.mic) }
        else if (a === 'deaf') setDeaf(!V.deaf)
        else if (a === 'audio') unlockAudio()
        else if (a === 'sel') { V.sel = V.sel === id ? '' : id; V.rep = null; draw() }
        else if (a === 'mute') { const u = uPref(id); V.pref.u[id] = [u.vol, u.mute ? 0 : 1]; prefSave(); applySub(id); draw() }
        else if (a === 'block') { const on = !blocked(id); V.pref.bl = V.pref.bl.filter((x) => x !== id); if (V.h.blk) V.h.blk.set(id, pName(id), on); else if (on) V.pref.bl.push(id); prefSave(); applySub(id); draw() }
        else if (a === 'report') { V.rep = { id, why: '' }; draw() }
        else if (a === 'why') { if (V.rep) { V.rep.why = b.dataset.v; draw() } }
        else if (a === 'rsend') report()
        else if (a === 'rcancel') { V.rep = null; draw() }
    }
    function onInput(e) {
        const r = e.target; if (r.type !== 'range') return
        const v = +r.value; r.style.setProperty('--p', (v / +r.max * 100) + '%')
        const o = r.parentElement.querySelector('.vcv'); if (o) o.textContent = v + '%'
        if (r.dataset.k === 'vol') { V.pref.vol = v; applyVolAll() } else if (r.dataset.id) { const u = uPref(r.dataset.id); V.pref.u[r.dataset.id] = [v, u.mute ? 1 : 0]; applyVol(r.dataset.id) }
    }

    // ── 畫面：城鎮裡沒加入時是一顆「🎙 酒館 N」按鈕；加入後（城鎮、戰鬥、觀戰）是麥克風／人數／離開的小控制列
    function place() {
        const d = UI.dock; if (!d) return
        const avail = !!roomCfg() || joined()
        const show = V.h && V.uid && ((V.mode === 'town' && avail) || ((V.mode === 'cb' || V.mode === 'wt' || V.mode === 'ui') && joined()))
        d.classList.toggle('hidden', !show)
        d.classList.toggle('town', V.mode === 'town'); d.classList.toggle('cb', V.mode === 'cb'); d.classList.toggle('wt', V.mode === 'wt'); d.classList.toggle('ui', V.mode === 'ui')
        d.classList.toggle('on', joined())
        if (!show && V.open) close()
        dockDraw()
    }
    function count() {
        if (live() && V.room) return V.room.remoteParticipants.size + 1
        const r = roomCfg(); return r ? r.n : 0
    }
    function dockDraw() {
        const d = UI.dock; if (!d || d.classList.contains('hidden')) return
        const n = count(), r = roomCfg(), max = r ? r.max : 20
        d.querySelector('.vcpill .vcn').textContent = '酒館 ' + n
        d.querySelector('.vcpill').classList.toggle('zero', n === 0)
        d.querySelector('.vcpill').title = `冒險者酒館（語音聊天）：${n}／${max} 人`
        const mic = d.querySelector('.vcmic'), t = d.querySelector('.vct'), rn = d.querySelector('.vcroom .vcn')
        mic.classList.toggle('off', !V.mic); mic.classList.toggle('talk', V.mic && V.room && V.speak.has(V.room.localParticipant.identity))
        mic.disabled = !live() || V.micBusy; mic.title = V.mic ? '關閉麥克風（V）' : '打開麥克風（V）'
        d.classList.toggle('busy', V.phase === 'connecting' || V.phase === 'loading' || V.phase === 'reconnecting')
        d.classList.toggle('drop', V.phase === 'dropped')
        t.textContent = V.phase === 'loading' || V.phase === 'connecting' ? '連線中…' : V.phase === 'reconnecting' ? '重新連線…' : V.phase === 'dropped' ? (V.mode === 'town' ? '語音中斷' : '點此重連') : V.needAudio ? '🔈 點此開聲音' : V.deaf ? '🎧 收聽關閉' : '酒館'
        rn.textContent = live() ? String(n) : ''
        d.querySelector('.vcroom').classList.toggle('poor', V.poor)
        // 誰在說話（最多 3 個名字；被我靜音或封鎖的人不顯示）
        const sp = d.querySelector('.vcspk'), names = []
        if (live() && V.room && !V.deaf) for (const p of V.room.remoteParticipants.values()) if (V.speak.has(p.identity) && !silenced(p.identity)) names.push(p.name || '勇者')
        const html = names.slice(0, 3).map((x) => `<span>🔊 ${esc(x)}</span>`).join('') + (names.length > 3 ? `<span>＋${names.length - 3}</span>` : '')
        if (sp.innerHTML !== html) sp.innerHTML = html
    }
    function note(text, warn, ms) {
        V.msg = text; V.msgWarn = !!warn; clearTimeout(V.msgT)
        const m = UI.dock && UI.dock.querySelector('.vcmsg')
        if (m) { m.textContent = text; m.classList.toggle('warn', !!warn); m.classList.toggle('hidden', !text || !!V.open) }
        if (text) V.msgT = setTimeout(() => { V.msg = ''; if (m) m.classList.add('hidden'); if (V.open) draw() }, ms || 5000)
        if (V.open) draw()
    }
    function toggle() { if (V.open) close(); else openPanel() }
    function openPanel() {
        if (!UI.panel) return
        V.open = true; V.sel = ''; V.rep = null; UI.panel.className = 'win vc-' + (V.mode || 'town')
        UI.dock.querySelector('.vcmsg').classList.add('hidden')
        draw(); if (!joined() && V.mode === 'town') poll(true)
    }
    function close() { if (!V.open) return; V.open = false; UI.panel.classList.add('hidden'); V.rep = null }
    // 面板內容（事件觸發時重畫；同一個畫格只畫一次）
    function draw() { dockDraw(); if (!V.open || V.drawQ) return; V.drawQ = requestAnimationFrame(() => { V.drawQ = 0; drawNow() }) }
    function drawNow() {
        if (V.drag) { V.dirty = true; return }
        const r = roomCfg(), n = count(), max = r ? r.max : 20, ban = V.st && V.st.ban
        const keepScroll = UI.panel.querySelector('.vclist'), sc = keepScroll ? keepScroll.scrollTop : 0
        const ri = UI.panel.querySelector('.vcrep input'), rv = ri ? ri.value : '', rf = ri && document.activeElement === ri
        let h = `<div class="wtitle">🎙 冒險者酒館<b class="vccnt">${n}／${max}</b><button type="button" class="wx" data-a="close" title="收起（不會離開語音）" aria-label="收起">▾</button></div>`
        if (V.msg) h += `<div class="vcnote${V.msgWarn ? ' warn' : ''}">${esc(V.msg)}</div>`
        if (!live()) {
            const ps = r ? r.ps || [] : []
            h += '<div class="vclist">' + (ps.length ? ps.map((p) => `<div class="vcrow"><span class="vcdot"></span><b>${esc(p[0])}</b>${p[1] ? '<em class="vcgm">GM</em>' : ''}<i class="vcm${p[2] ? '' : ' off'}">🎙</i></div>`).join('') : '<div class="vcempty">酒館裡還沒有人。先進去坐坐，等夥伴上線吧！</div>') + '</div>'
            const busy = V.phase === 'loading' || V.phase === 'connecting'
            if (ban) h += `<div class="vcnote warn">你目前被禁止使用語音${ban === -1 ? '' : `，${new Date(ban).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 解除`}。</div>`
            else if (V.mode !== 'town' && V.phase === 'dropped') h += '<button type="button" class="btn vcgo" data-a="join">重新連線</button>'
            else if (V.mode !== 'town') h += '<div class="vchint">回到城鎮就能加入語音。</div>'
            else h += `<button type="button" class="btn vcgo" data-a="join"${busy || (n >= max && V.phase !== 'dropped') ? ' disabled' : ''}>${busy ? '連線中…' : V.phase === 'dropped' ? '重新連線' : n >= max ? '客滿' : '加入語音'}</button>`
            if (V.phase === 'dropped') h += '<button type="button" class="btn vcsub" data-a="leave">不連了</button>'
            h += '<div class="vcpriv">🔒 語音不錄音、不保存。加入時麥克風是關閉的，要說話再打開。請友善交談，遇到騷擾可以在名單裡檢舉。</div>'
        } else {
            const me = V.room.localParticipant, rows = [me, ...[...V.room.remoteParticipants.values()].sort((a, b) => (a.name || '').localeCompare(b.name || ''))]
            h += '<div class="vclist">' + rows.map((p) => rowHtml(p, p === me)).join('') + '</div>'
            if (V.needAudio) h += '<button type="button" class="btn vcgo" data-a="audio">🔈 點這裡開啟語音聲音</button>'
            h += `<div class="vcctl"><button type="button" class="vcbig${V.mic ? '' : ' off'}" data-a="mic"${V.micBusy ? ' disabled' : ''}><i>🎙</i>${V.mic ? '麥克風開' : '麥克風關'}</button>`
                + `<button type="button" class="vcbig${V.deaf ? ' off' : ''}" data-a="deaf"><i>🎧</i>${V.deaf ? '收聽關' : '收聽開'}</button></div>`
                + `<label class="vcvol"><span>🔊 語音音量</span><input type="range" min="0" max="100" step="5" value="${V.pref.vol}" data-k="vol" style="--p:${V.pref.vol}%" aria-label="語音音量"><span class="vcv">${V.pref.vol}%</span></label>`
                + '<button type="button" class="btn vcsub" data-a="leave">離開語音</button>'
                + `<div class="vcpriv">🔒 不錄音、不保存。語音音量和遊戲音樂、音效分開調整${COARSE() ? '' : '；V 鍵可以開關麥克風'}。</div>`
        }
        UI.panel.innerHTML = h; UI.panel.classList.toggle('vc-live', live())
        const l = UI.panel.querySelector('.vclist'); if (l && sc) l.scrollTop = sc
        const ri2 = UI.panel.querySelector('.vcrep input'); if (ri2) { ri2.value = rv; if (rf) ri2.focus() }
    }
    // 誰在說話：只換名單上的光圈與控制列，不重畫整個面板（說話的狀態每秒會變好幾次）
    function drawSpeak() {
        dockDraw(); if (!V.open || !V.room) return
        for (const row of UI.panel.querySelectorAll('.vcrow[data-id]')) row.classList.toggle('talk', V.speak.has(row.dataset.id) && !silenced(row.dataset.id))
    }
    function rowHtml(p, mine) {
        const id = p.identity, nm = esc(p.name || '勇者'), u = uPref(id), bl = blocked(id), sp = V.speak.has(id) && !silenced(id), mic = p.isMicrophoneEnabled
        let h = `<div class="vcrow${sp ? ' talk' : ''}${bl ? ' bl' : ''}${mine ? ' me' : ''}${V.sel === id ? ' sel' : ''}" data-id="${esc(id)}"${mine ? '' : ' data-a="sel"'}><span class="vcdot"></span><b>${nm}${mine ? '（你）' : ''}</b>${isGm(p) ? '<em class="vcgm">GM</em>' : ''}`
            + (bl ? '<em class="vcbl">已封鎖</em>' : u.mute ? '<em class="vcbl">已靜音</em>' : !mine && u.vol !== 100 ? `<em class="vcpct">${u.vol}%</em>` : '')
            + `<i class="vcm${mic ? '' : ' off'}">🎙</i></div>`
        if (!mine && V.sel === id) {
            if (V.rep && V.rep.id === id) {
                h += `<div class="vcrep"><div class="vchint">檢舉 ${nm}：選一個原因（沒有錄音，管理員會依檢舉與其他回報判斷）</div><div class="vcwhy">${REASONS.map(([k, t]) => `<button type="button" class="${V.rep.why === k ? 'on' : ''}" data-a="why" data-v="${k}">${t}</button>`).join('')}</div>`
                    + `<input class="field" maxlength="200" placeholder="補充說明（選填）" aria-label="補充說明"><div class="vcwhy"><button type="button" data-a="rsend"${V.rep.why && !V.repBusy ? '' : ' disabled'}>送出檢舉</button><button type="button" data-a="rcancel">取消</button></div></div>`
            } else {
                h += `<div class="vcopt"><label class="vcvol"><span>音量</span><input type="range" min="0" max="200" step="10" value="${u.vol}" data-id="${esc(id)}" style="--p:${u.vol / 2}%" aria-label="${nm} 的音量"><span class="vcv">${u.vol}%</span></label>`
                    + `<div class="vcwhy"><button type="button" data-a="mute" data-id="${esc(id)}">${u.mute ? '取消靜音' : '靜音'}</button><button type="button" data-a="block" data-id="${esc(id)}">${bl ? '解除封鎖' : '封鎖'}</button><button type="button" data-a="report" data-id="${esc(id)}">檢舉</button></div></div>`
            }
        }
        return h
    }

    // ── 人數（伺服器快取；只在城鎮、前景、還沒加入時查詢）
    async function poll(fresh, follow) {
        if (!V.h || !V.uid || V.stBusy || V.mode !== 'town' || document.hidden || live()) return
        V.stBusy = true
        try {
            const r = await V.h.rpc('voice_status', { p_fresh: !!fresh }, { quiet: true })
            V.st = r && typeof r === 'object' ? r : null; V.stAt = Date.now()
            V.stNext = V.st && V.st.ok ? (V.open ? 10000 : 60000) : V.st && V.st.reason === 'ops' ? 120000 : 300000 // 沒開放：5 分鐘後再看（GM 可能剛開放）；營運暫停：2 分鐘
            const rc = roomCfg(); clearTimeout(V.rqT)
            if (rc && rc.rq && !follow) V.rqT = setTimeout(() => poll(false, true), 1500) // 伺服器剛向 LiveKit 查詢：1.5 秒後拿一次結果（只追一次；語音伺服器異常時不會連續查）
        } catch (_) { V.stAt = Date.now(); V.stNext = 60000 }
        V.stBusy = false; place(); draw()
    }
    // 別人進出酒館（大廳 MQTT 的提示，只是「去問伺服器」）：1～3 秒後查一次，8 秒內最多一次
    function hint() {
        if (V.mode !== 'town' || live() || !roomCfg() || document.hidden) return
        const now = Date.now(); if (now - V.hintAt < 8000) return
        V.hintAt = now; clearTimeout(V.hintT); V.hintT = setTimeout(() => poll(true), 1000 + Math.random() * 2000)
    }

    // ── 連線
    let sdkP = null
    const sdk = () => window.LivekitClient ? Promise.resolve(window.LivekitClient) : sdkP || (sdkP = new Promise((res, rej) => {
        const s = document.createElement('script'); s.src = V.h.sdk; s.async = true
        s.onload = () => (window.LivekitClient ? res(window.LivekitClient) : (sdkP = null, rej(new Error('empty'))))
        s.onerror = () => { sdkP = null; s.remove(); rej(new Error('load')) }
        document.head.appendChild(s)
    }))
    function setPhase(p) { V.phase = p; if (p === 'idle' && !V.room) acFree(); place(); draw() }
    async function join() {
        if (!V.h || !V.uid) { note('請先登入。', true); return }
        if (V.phase === 'loading' || V.phase === 'connecting' || live()) return
        if (V.mode !== 'town' && V.phase !== 'dropped') return
        const auto = V.phase === 'dropped' && V.retry > 0 // 斷線後的自動重連（不是玩家自己按的）：連上後恢復原本開著的麥克風
        if (!auto) V.micWant = false
        V.want = true; V.retryAt = 0; note('')
        setPhase('loading')
        // 語音自己的音訊環境，在玩家按下「加入語音」的這一下建立並啟動（iOS 只允許在點擊裡開始播放）；鎖屏後由 heal() 恢復
        acFree(); V.ac = newCtx(); V.acBad = false; V.acTry = 0; if (V.ac) { try { V.ac.resume().catch(() => { }) } catch (_) { } }
        let LK
        try { LK = await sdk() } catch (_) { return fail('語音元件下載失敗，請檢查網路後再試一次。') }
        if (!V.want) return setPhase('idle')
        V.lk = LK; try { LK.setLogLevel(LK.LogLevel.warn) } catch (_) { }
        setPhase('connecting')
        let t
        try { t = await V.h.rpc('voice_token', { p_room: ROOM }) } catch (_) { return fail('連不上伺服器，請稍後再試。') }
        if (!V.want || V.h.user() !== V.uid) return setPhase('idle')
        if (!t || !t.ok) { const w = t && t.reason; if (w === 'vban') V.st = Object.assign({}, V.st, { ban: t.until }); return fail(w === 'vban' ? '你目前被禁止使用語音。' : (WHY[w] || '暫時無法加入語音。').replace('{max}', t && t.max || 20), true) }
        if (!V.ac) V.ac = newCtx() // （LiveKit 自己只會恢復 suspended 的音訊環境；iOS 鎖屏後是 interrupted，所以由這裡管理）
        const room = new LK.Room({
            adaptiveStream: false, dynacast: false, webAudioMix: V.ac ? { audioContext: V.ac } : true, disconnectOnPageLeave: true, stopLocalTrackOnUnpublish: true,
            audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            publishDefaults: { audioPreset: LK.AudioPresets.speech, dtx: true, red: true, stopMicTrackOnMute: true },
        })
        V.room = room; V.me = { vid: t.vid, name: t.name }; V.speak.clear(); V.mic = false; V.micBusy = false; V.poor = false
        wire(room, LK)
        try { await room.connect(t.url, t.token, { autoSubscribe: false, maxRetries: 2 }) } catch (e) {
            if (V.room === room) { V.room = null; try { room.disconnect() } catch (_) { } }
            return fail(V.want ? '連不上語音伺服器（可能是網路封鎖了語音連線），請稍後再試。' : '', !V.want)
        }
        if (V.room !== room) return
        if (!V.want || V.h.user() !== V.uid) { leave('cancel'); return }
        V.retry = 0; setPhase('live')
        for (const p of room.remoteParticipants.values()) applySub(p.identity)
        V.needAudio = !room.canPlaybackAudio; heal(false)
        if (V.deaf) applySubsAll()
        V.h.pub() // 通知城鎮裡的其他人「酒館人數變了」（他們會向伺服器再查一次）
        const back = auto && V.micWant && !V.deaf
        if (back) setMic(true)
        note(!auto && V.mode === 'town' ? '已加入冒險者酒館。麥克風目前關閉，按 🎙 開始說話。' : back ? '語音已重新連線（麥克風維持開啟）。' : '語音已重新連線。', false, 6000)
    }
    // 加入失敗：玩家自己按的 → 回到未加入並說明；斷線後的自動重連失敗 → 照退避時間再試（最多 3 次）
    function fail(text, final) {
        if (V.want && !final && V.retry > 0 && backoff()) V.phase = 'dropped'
        else { V.phase = 'idle'; V.want = false; V.retry = 0 }
        if (!V.room) acFree()
        if (text) note(text, true, 7000)
        place(); draw()
    }
    function backoff() { if (V.retry >= 3) return false; V.retry++; V.retryAt = Date.now() + [3000, 10000, 30000][V.retry - 1]; return true }
    function wire(room, LK) {
        const E = LK.RoomEvent, mine = () => V.room === room
        room.on(E.ParticipantConnected, (p) => { if (mine()) { applySub(p.identity); draw() } })
            .on(E.ParticipantDisconnected, (p) => { if (mine()) { V.speak.delete(p.identity); if (V.sel === p.identity) { V.sel = ''; V.rep = null } draw() } })
            .on(E.TrackPublished, (pub, p) => { if (mine()) { applySub(p.identity); draw() } })
            .on(E.TrackUnpublished, () => { if (mine()) draw() })
            .on(E.TrackMuted, () => { if (mine()) draw() })
            .on(E.TrackUnmuted, () => { if (mine()) draw() })
            .on(E.LocalTrackPublished, () => { if (mine()) draw() })
            .on(E.LocalTrackUnpublished, () => { if (mine()) draw() })
            .on(E.ParticipantNameChanged, () => { if (mine()) draw() })
            .on(E.TrackSubscribed, (track, pub, p) => {
                if (!mine() || track.kind !== 'audio') return
                // 同一條音軌只留一個播放元素（重新連線、重新訂閱時不會疊出第二個聲音）
                const el = (track.attachedElements || []).find((e) => e.parentNode === UI.audio) || track.attach()
                el.dataset.id = p.identity; el.dataset.sid = pub.trackSid || ''
                for (const o of [...UI.audio.children]) if (o !== el && o.dataset.sid && o.dataset.sid === el.dataset.sid) { try { o.srcObject = null } catch (_) { } o.remove() }
                if (el.parentNode !== UI.audio) UI.audio.appendChild(el)
                applyVol(p.identity)
            })
            .on(E.TrackUnsubscribed, (track) => { for (const el of track.detach()) el.remove() })
            .on(E.ActiveSpeakersChanged, (sp) => { if (!mine()) return; V.speak = new Set(sp.map((p) => p.identity)); drawSpeak() })
            .on(E.AudioPlaybackStatusChanged, () => { if (!mine()) return; V.needAudio = !room.canPlaybackAudio; draw() }) // 不能自動播放：等玩家下一次點擊（heal(true)）
            .on(E.ConnectionQualityChanged, (q, p) => { if (mine() && p === room.localParticipant) { V.poor = q === LK.ConnectionQuality.Poor || q === LK.ConnectionQuality.Lost; dockDraw() } })
            .on(E.Reconnecting, () => { if (mine()) setPhase('reconnecting') })
            .on(E.SignalReconnecting, () => { if (mine() && V.phase === 'live') setPhase('reconnecting') })
            .on(E.Reconnected, () => { if (mine()) { setPhase('live'); heal(false) } }) // 網路恢復：順便確認聲音還在播
            .on(E.MediaDevicesError, (e) => { if (mine()) micErr(e) })
            .on(E.Disconnected, (reason) => { if (mine() && V.phase !== 'connecting') dropped(reason, LK) }) // 連線途中失敗交給 join() 的 catch（玩家自己按的不自動重試）
    }
    // 連線結束：自己離開 → 不重連；被擠掉（另一個視窗加入）／被 GM 移出／房間被關閉 → 不重連並說明；其他（網路中斷）→ 城鎮裡自動重試，戰鬥中等玩家
    function dropped(reason, LK) {
        const R = LK.DisconnectReason || {}
        cleanup()
        if (reason === R.CLIENT_INITIATED || !V.want) { V.want = false; setPhase('idle'); return }
        let msg = ''
        if (reason === R.DUPLICATE_IDENTITY) msg = '你在另一個視窗或裝置加入了語音，這裡已經離開。'
        else if (reason === R.PARTICIPANT_REMOVED) msg = '你已被移出語音房間。'
        else if (reason === R.ROOM_DELETED || reason === R.ROOM_CLOSED) msg = '語音房間已由管理員關閉。'
        if (msg) { V.want = false; setPhase('idle'); note(msg, true, 9000); V.h.pub(); return }
        V.retry = 0
        if (!backoff()) { V.want = false; V.phase = 'idle'; note('語音連線中斷了。網路穩定後再按「加入語音」。', true, 9000) }
        else V.phase = 'dropped', note(V.mode === 'town' ? '語音連線中斷，正在重新連線…' : '語音連線中斷。點右上角的「點此重連」，或回到城鎮會自動重新連線。', true, 8000)
        place(); draw()
    }
    function cleanup() {
        const r = V.room; V.room = null
        if (r) { try { r.removeAllListeners() } catch (_) { } }
        for (const el of [...UI.audio.children]) { try { el.srcObject = null } catch (_) { } el.remove() }
        V.speak.clear(); V.mic = false; V.micBusy = false; V.needAudio = false; V.poor = false; V.sel = ''; V.rep = null; V.micMuteAt = 0; V.micFixN = 0
        const a = V.ac; V.ac = null // 斷線完成後才關掉這一場的音訊環境（不能用 acFree：那時可能已經重新加入、換了新的）
        const shut = () => { if (a) { a.onstatechange = null; try { a.close().catch(() => { }) } catch (_) { } } }
        if (r) { try { Promise.resolve(r.disconnect()).finally(shut) } catch (_) { shut() } } else shut()
    }
    function leave(why) {
        const was = V.phase === 'live' || V.phase === 'reconnecting'
        V.want = false; V.retry = 0; cleanup()
        V.phase = 'idle'; V.deaf = false; V.micDeaf = false; V.micWant = false
        if (why === 'manual') note(was ? '已離開冒險者酒館。' : '')
        if (was && V.h) V.h.pub()
        V.stAt = Date.now(); V.stNext = 1500; V.stFresh = true; place(); draw() // 1.5 秒後再查人數（LiveKit 那邊需要一點時間更新）
    }
    // ── 麥克風、收聽、音量
    async function setMic(on, auto) {
        if (!V.room || !live() || V.micBusy) return
        if (!auto) V.micWant = on // 玩家自己的選擇（斷線重連、健康檢查只會照這個恢復，不會替玩家打開）
        if (on && V.deaf) setDeaf(false, true)
        if (on && !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { note('這個瀏覽器不能使用麥克風（需要 https 或較新的瀏覽器）。', true, 8000); return }
        V.micBusy = true; V.mic = on; if (V.msg && !V.msgWarn) note(''); draw()
        try { await V.room.localParticipant.setMicrophoneEnabled(on) } catch (e) { V.mic = false; micErr(e) }
        V.micBusy = false; if (V.room) V.mic = V.room.localParticipant.isMicrophoneEnabled; draw()
    }
    function micErr(e) {
        const n = (e && (e.name || (e.error && e.error.name))) || ''
        V.mic = false
        note(n === 'NotAllowedError' || n === 'SecurityError' ? '麥克風權限被拒絕了：請在瀏覽器網址列旁的權限設定允許麥克風，再按一次 🎙。'
            : n === 'NotFoundError' || n === 'OverconstrainedError' ? '找不到麥克風，請確認裝置有麥克風。'
                : n === 'NotReadableError' ? '麥克風被其他 App 佔用中，請關閉其他使用麥克風的程式後再試。' : '麥克風開啟失敗，請再試一次。', true, 9000)
        draw()
    }
    function setDeaf(on, keepMic) {
        if (!V.room) { V.deaf = false; return }
        V.deaf = on
        if (on) { V.micDeaf = V.mic; if (V.mic) setMic(false) } // 關閉收聽時麥克風一起關（回來時恢復原本的狀態）
        else if (V.micDeaf && !keepMic) { V.micDeaf = false; setMic(true) }
        applySubsAll(); draw()
    }
    // 收聽：關閉收聽、被我靜音或封鎖的人不訂閱（不下載他的聲音，省流量）
    function applySub(id) {
        const p = V.room && V.room.remoteParticipants.get(id); if (!p) return
        const want = !V.deaf && !silenced(id)
        for (const pub of p.audioTrackPublications.values()) if (pub.isSubscribed !== want) pub.setSubscribed(want)
        applyVol(id)
    }
    function applySubsAll() { if (V.room) for (const id of V.room.remoteParticipants.keys()) applySub(id) }
    function applyVol(id) {
        const p = V.room && V.room.remoteParticipants.get(id); if (!p) return
        let v = (V.pref.vol / 100) * (uPref(id).vol / 100); if (!(v >= 0)) v = 1
        try { p.setVolume(Math.min(2, v)) } catch (_) { try { p.setVolume(Math.min(1, v)) } catch (_) { } }
    }
    function applyVolAll() { if (V.room) for (const id of V.room.remoteParticipants.keys()) applyVol(id) }
    // 瀏覽器要求「使用者點過」才能播放聲音：在下一次點擊（任何地方）時開啟
    function unlockAudio() { heal(true) }
    for (const t of ['pointerup', 'keydown', 'touchend']) document.addEventListener(t, () => { if (V.room && live() && (V.needAudio || (V.ac && V.ac.state !== 'running'))) heal(true) }, { capture: true, passive: true })

    // ── 收聽恢復（手機鎖屏、切到其他 App、來電、網路中斷之後）
    //    iOS Safari 鎖屏後音訊環境是 interrupted（不是 suspended），LiveKit 的 startAudio 只會 resume suspended，所以一直沒有聲音；
    //    Android Chrome 沒有 LiveKit 的回前景處理，被暫停的音訊環境也不會自己恢復。這裡統一處理：
    //      1. 回到前景（visibilitychange／pageshow／focus）、音訊環境狀態改變、網路重連、每 0.4 秒的狀態檢查：音訊環境不是 running 就 resume；
    //      2. 瀏覽器不讓自動恢復：顯示「🔈 點此開聲音」，玩家下一次點擊（任何地方）時在點擊裡恢復；
    //      3. 點擊裡 resume 還是沒用（部分 iOS 版本中斷後會卡住）：下一次點擊換一個新的音訊環境，LiveKit 會把遠端聲音搬過去。
    //    只處理「聽」：不呼叫任何麥克風函式，關著的麥克風不會被打開。同一條音軌只有一個播放元素（TrackSubscribed 去重），不會疊音。
    function newCtx() { try { const C = window.AudioContext || window.webkitAudioContext; return C ? new C({ latencyHint: 'interactive' }) : null } catch (_) { return null } }
    function acFree() { const a = V.ac; V.ac = null; if (a) { a.onstatechange = null; try { a.close().catch(() => { }) } catch (_) { } } }
    let healT = 0
    function heal(gesture) {
        const r = V.room; if (!r || !live() || document.hidden) return
        V.healAt = Date.now()
        let ac = V.ac
        if (ac && !ac.onstatechange) ac.onstatechange = () => { if (V.ac === ac && ac.state !== 'running' && !document.hidden) setTimeout(() => heal(false), 300) }
        if (ac && ac.state !== 'running') {
            if (gesture && V.acBad) { // 上一次在點擊裡恢復失敗：換新的音訊環境（必須在點擊裡建立，iOS 才允許它開始播放）
                const nac = newCtx()
                if (nac && r.options && typeof r.options.webAudioMix === 'object') { r.options.webAudioMix.audioContext = nac; V.ac = nac; V.acBad = false; try { ac.onstatechange = null; ac.close().catch(() => { }) } catch (_) { } ac = nac }
            }
            try { ac.resume().catch(() => { }) } catch (_) { }
        }
        for (const el of UI.audio.querySelectorAll('audio')) if (el.paused) { try { el.play().catch(() => { }) } catch (_) { } } // Chrome：遠端聲音要經過播放中的 <audio> 才會流進音訊環境
        try { r.startAudio().catch(() => { }) } catch (_) { } // 換新音訊環境時把遠端聲音搬過去，並更新「能不能播放」
        if (gesture) V.acTry++
        const tried = gesture
        clearTimeout(healT); healT = setTimeout(() => {
            if (V.room !== r) return
            const ok = !V.ac || V.ac.state === 'running'
            if (ok) { V.acBad = false; V.acTry = 0; V.needAudio = !r.canPlaybackAudio; if (V.needAudio && tried) V.acBad = true }
            else { V.needAudio = true; if (tried) V.acBad = true } // 要等玩家點一下；點了還是不行，下一次點擊換新的音訊環境
            draw()
        }, 800)
    }
    // ── 麥克風健康檢查：只照顧玩家自己打開的麥克風（V.mic），音軌被系統停掉（ended）、LiveKit 恢復失敗而靜音、
    //    或被中斷（muted）超過 1.5 秒時重新取得麥克風；最多連續 3 次，失敗就關掉並請玩家再按一次。玩家關掉的麥克風不會被打開。
    async function micHeal() {
        const r = V.room; if (!r || V.phase !== 'live' || !V.mic || V.micBusy || document.hidden || !V.lk) return
        const lp = r.localParticipant, pub = lp.getTrackPublication && lp.getTrackPublication(V.lk.Track.Source.Microphone), t = pub && pub.track, mt = t && t.mediaStreamTrack
        const now = Date.now()
        if (mt && mt.readyState === 'live' && mt.muted) { if (!V.micMuteAt) V.micMuteAt = now } else V.micMuteAt = 0
        const bad = !lp.isMicrophoneEnabled || !t || !mt || mt.readyState === 'ended' || (V.micMuteAt && now - V.micMuteAt > 1500)
        if (!bad) { V.micFixN = 0; return }
        if (now - V.micFixAt < 4000) return
        if (V.micFixN >= 3) { V.micFixN = 0; V.micWant = false; await setMic(false, true); note('麥克風被系統中斷了，請再按一次 🎙 重新開啟。', true, 9000); return }
        V.micFixAt = now; V.micFixN++; V.micBusy = true; draw()
        try {
            if (t && mt && lp.isMicrophoneEnabled && typeof t.restartTrack === 'function') await t.restartTrack()
            else { await lp.setMicrophoneEnabled(false); if (V.room === r && V.mic) await lp.setMicrophoneEnabled(true) }
            V.micMuteAt = 0
        } catch (e) { }
        V.micBusy = false; draw()
    }

    // ── 檢舉
    async function report() {
        if (!V.rep || !V.rep.why || V.repBusy) return
        const inp = UI.panel.querySelector('.vcrep input'), note0 = inp ? inp.value.trim().slice(0, 200) : ''
        V.repBusy = true; draw()
        let r = null; try { r = await V.h.rpc('voice_report', { p_vid: V.rep.id, p_reason: V.rep.why, p_note: note0 }) } catch (_) { }
        V.repBusy = false
        const m = r && r.ok ? '檢舉已送出，謝謝你。管理員會盡快處理；如果不想再聽到對方，也可以封鎖他。' : r && r.reason === 'dup' ? '你今天已經檢舉過這位玩家了。' : r && r.reason === 'many' ? '今天的檢舉次數已達上限。' : r && r.reason === 'gone' ? '找不到這位玩家（可能已經離開很久了）。' : '檢舉沒有送出，請稍後再試。'
        V.rep = null; note(m, !(r && r.ok), 8000)
    }

    // ── 遊戲狀態：城鎮／戰鬥／觀戰／其他（每 0.4 秒看一次，只在改變時動畫面）
    function tick() {
        if (!V.h) return
        const u = V.h.user()
        if (u !== V.uid) { if (joined()) leave('account'); V.uid = u; V.st = null; V.stAt = 0; V.stNext = 0; prefLoad(); place() }
        blkMigrate()
        // 城鎮＝town、戰鬥＝cb、觀戰＝wt、標題畫面＝''；其他畫面（職業公會、展示廳、轉職儀式）＝ui：語音照常、只留小控制列。
        // 只有標題畫面（登出、回主選單）會離開語音——轉職、換場景都不會斷線（2026-12-16 修正：以前進職業公會就離開語音，回來要重新加入、麥克風變回關閉）
        const s = V.h.st(), m = s === 'town' ? 'town' : s === 'watch' ? 'wt' : COMBAT[s] ? 'cb' : s === 'menu' || !u ? '' : 'ui'
        if (m !== V.mode) {
            const prev = V.mode; V.mode = m
            if (V.open) close()
            if (!m && joined()) leave('menu') // 回到標題畫面、登出：離開語音
            if (m === 'town' && prev) V.stAt = 0
            place()
        }
        if (live() && !document.hidden) {
            if (V.ac && V.ac.state !== 'running' && !V.needAudio && Date.now() - V.healAt > 3000) heal(false) // 聲音被暫停了（背景回來、其他 App、來電）：自動恢復
            if (V.mic) micHeal()
        }
        if (UI.dock) UI.dock.classList.toggle('chat', m === 'town' && !!document.querySelector('#chat.open'))
        if (m === 'town' && V.uid && !document.hidden) {
            if (V.phase === 'dropped' && V.want && Date.now() >= V.retryAt) join()
            else if (!live() && V.phase === 'idle' && Date.now() - V.stAt >= (V.stNext || 0)) { poll(!!V.stFresh); V.stFresh = false }
        }
    }
    window.OL_VOICE = {
        attach(host) {
            if (V.h) return
            V.h = host; build(); setInterval(tick, 400); tick()
            document.addEventListener('visibilitychange', () => { if (!document.hidden && V.mode === 'town' && !live() && Date.now() - V.stAt > 10000) V.stAt = 0; if (!document.hidden) { heal(false); setTimeout(micHeal, 600) } })
            window.addEventListener('pageshow', () => heal(false)); window.addEventListener('focus', () => heal(false))
        },
        hint,
        blkSync: () => { if (!V.h || !UI.dock) return; applySubsAll(); draw() }, // 共用封鎖名單在別處（聊天、設定）改了：重新套用訂閱
        leave: (why) => { if (joined()) leave(why || 'menu') },
        // V 鍵：已加入語音時開關麥克風；回傳 true = 已處理
        key() { if (!live()) return false; if (V.needAudio) unlockAudio(); setMic(!V.mic); return true },
        get state() { return { phase: V.phase, mode: V.mode, mic: V.mic, micWant: V.micWant, deaf: V.deaf, n: count(), open: V.open, st: V.st, need: V.needAudio, ac: V.ac ? V.ac.state : '', acBad: V.acBad, els: UI.audio ? UI.audio.children.length : 0 } }, // 本機測試用
    }
})()
