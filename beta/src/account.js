// OLDLAND Survivors — 帳號連線層（Supabase Auth + PostgREST 的最小用戶端，沒有相依套件）
// 只做遊戲需要的事：Google 登入（OAuth + PKCE）、訪客（匿名帳號）與綁定 Google、保存／更新登入狀態、呼叫資料庫函式（RPC）。
// 訪客是一種登入方式，不是另一種玩家：訪客帳號和 Google 帳號走同一套伺服器規則（見 AI自我開發/共通開發準則Skill）。
// 遊戲端只透過 window.OLAccount 使用，之後要換後台只要維持這個介面。
(() => {
'use strict'
const C = window.OL_CONFIG || {}
const URL0 = String(C.supabaseUrl || '').replace(/\/+$/, ''), KEY = String(C.supabaseKey || '')
const enabled = !!(URL0 && KEY)
const SKEY = 'oldland-survivors-auth', PKEY = 'oldland-survivors-pkce', LKEY = 'oldland-survivors-link'
// 暫放的訪客登入（訪客登出、或改用 Google 帳號查看時）：留著 refresh token，之後可以回到同一個訪客帳號，進度不會不見。
// 「以訪客身分遊玩」也會先用這份，同一台裝置不會越建越多訪客帳號。
const GPARK = 'oldland-survivors-guest-park'
// 訪客跨瀏覽器接續（LINE 等 App 內建瀏覽器不能做 Google 登入：把訪客的登入交給外部瀏覽器，在那裡綁定；伺服器端見 schema.sql @handoff）
//   HKEY：這個瀏覽器產生、還沒結束的接續單　HCLAIM：這個瀏覽器領到、還沒換成登入的憑證　MOVED：這裡的訪客已經移到別的瀏覽器
const HKEY = 'oldland-survivors-ho', HWHO = 'oldland-survivors-ho-who', HCLAIM = 'oldland-survivors-ho-claim', MOVED = 'oldland-survivors-moved', GOKEY = 'oldland-survivors-go'
const readJ = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (_) { return null } }
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
const sha = (s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const hoKey = async (code, pin, use) => crypto.subtle.importKey('raw', await sha('key:' + code + ':' + pin), 'AES-GCM', false, [use])
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const readSession = () => { try { const s = JSON.parse(localStorage.getItem(SKEY) || 'null'); return s && s.access_token && s.refresh_token && s.user && s.user.id ? s : null } catch (_) { return null } }
let session = enabled ? readSession() : null
const subs = []
const emit = () => { for (const f of subs) try { f(api.user) } catch (e) { console.warn('account', e) } }

function store(tok) {
    // 只留需要的欄位（不把 Google 的個人資料整包存在瀏覽器）
    session = { access_token: tok.access_token, refresh_token: tok.refresh_token, expires_at: tok.expires_at || Math.floor(Date.now() / 1000) + (tok.expires_in || 3600), user: { id: tok.user.id, email: tok.user.email || '', anon: !!tok.user.is_anonymous } }
    localStorage.setItem(SKEY, JSON.stringify(session))
}
function clear() { session = null; localStorage.removeItem(SKEY) }
// 暫放的訪客可以不只一個（接續別的瀏覽器的角色時，這個瀏覽器原本的訪客也要留著）：最後收起來的排在最後面，「回到訪客進度」先回到它
const readParks = () => { const p = readJ(GPARK); return (Array.isArray(p) ? p : p ? [p] : []).filter((x) => x && x.refresh_token && x.id) }
const writeParks = (l) => { if (l.length) localStorage.setItem(GPARK, JSON.stringify(l)); else localStorage.removeItem(GPARK) }
const readPark = () => { const l = readParks(); return l.length ? l[l.length - 1] : null }
const unpark = (id) => writeParks(readParks().filter((x) => x.id !== id))
function park(meta) { // 把目前的訪客登入收起來（不登出伺服器端，refresh token 仍有效）
    if (!session || !session.user.anon) return
    const l = readParks(), old = l.find((x) => x.id === session.user.id)
    writeParks(l.filter((x) => x.id !== session.user.id).concat([{ ...(old || {}), id: session.user.id, refresh_token: session.refresh_token, at: Date.now(), ...(meta || {}) }]))
}
// 這個瀏覽器產生的接續單還沒結束時，不能更新憑證（新瀏覽器拿到的那一份會跟著失效）；已經移到新瀏覽器，就放掉這裡的登入。
// 回傳 none｜open｜wait｜moved｜dead。連不上伺服器會丟出錯誤（狀態不明時寧可先不動）
async function hoGate() {
    const h = readJ(HKEY); if (!h || !h.id) return 'none'
    let r; try { r = await api.rpc('handoff_state', { p_id: h.id }, { pub: true }) } catch (e) { if (e.status === 404) { localStorage.removeItem(HKEY); return 'none' } throw e }
    if (!r || r.s === 'dead') { localStorage.removeItem(HKEY); return 'dead' }
    if (r.s === 'moved') {
        localStorage.removeItem(HKEY); localStorage.setItem(MOVED, JSON.stringify({ name: h.name || '', at: Date.now(), linked: !!r.linked }))
        const cur = readSession(); if (cur && cur.user.id === h.uid) { clear(); emit() }
        return 'moved'
    }
    return r.s === 'wait' ? 'wait' : 'open'
}

async function authPost(path, body, token) {
    const r = await fetch(URL0 + '/auth/v1/' + path, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body || {}) })
    let j = null; try { j = await r.json() } catch (_) { }
    if (!r.ok) { const e = new Error((j && (j.error_description || j.msg || j.message || j.error)) || 'auth ' + r.status); e.status = r.status; throw e }
    return j
}

// 換新的 access token。多個分頁同時換會讓 refresh token 互相作廢，所以用 Web Locks 排隊，進鎖之後先看別的分頁是不是已經換好了。
async function refresh(force) {
    const run = async () => {
        const cur = readSession()
        if (!cur) { clear(); emit(); throw Object.assign(new Error('signed out'), { status: 401 }) }
        if (!force && cur.expires_at - Date.now() / 1000 > 90) { session = cur; return }
        if (localStorage.getItem(HKEY)) { // 接續進行中：見 hoGate
            const g = await hoGate()
            if (g === 'moved') throw Object.assign(new Error('signed out'), { status: 401 })
            if (g === 'open' || g === 'wait') throw Object.assign(new Error('handoff pending'), { status: 0 })
        }
        try { store(await authPost('token?grant_type=refresh_token', { refresh_token: cur.refresh_token })) }
        catch (e) { if (e.status >= 400 && e.status < 500 && e.status !== 429) { clear(); emit() } throw e } // refresh token 失效 = 被登出；網路問題則保留登入狀態
    }
    return navigator.locks ? navigator.locks.request('oldland-survivors-auth', run) : run()
}
async function token() {
    if (!session) throw Object.assign(new Error('signed out'), { status: 401 })
    if (session.expires_at - Date.now() / 1000 < 90) await refresh()
    return session.access_token
}

// 玩家來源歸因（營運數據 v1）：網址上的 ref／utm_* 只在「這個瀏覽器還沒有任何 OLDLAND 帳號」時記下（老玩家點了活動連結不算新來源），
// 已經記過就不覆蓋（第一次接觸），7 天內沒建立帳號就作廢。帳號建立後由伺服器 account_ref 決定收不收（只記一次、只接受建立 24 小時內的帳號）。
// 不記完整網址、referrer、裝置資訊；失敗不提示玩家、不影響遊玩。
const RKEY = 'oldland-survivors-ref', RTTL = 7 * 864e5
function refGrab(q) {
    try {
        const r = (q.get('ref') || '').slice(0, 256), u = {}
        for (const k of ['source', 'medium', 'campaign', 'content']) { const v = q.get('utm_' + k); if (v) u[k] = v.slice(0, 256) }
        if (!r && !Object.keys(u).length) return
        if (readSession() || readParks().length || localStorage.getItem(RKEY)) return
        localStorage.setItem(RKEY, JSON.stringify({ r, u, t: Date.now() }))
    } catch (_) { }
}
let refBusy = false
// 錯峰期間可以延後的背景查詢（只讀、晚幾秒沒關係；見 api.calm）
const CALM = new Set(['raid_state', 'raid_rec', 'wb_info', 'friend_list', 'mail_count', 'stall_list', 'hunt_state', 'awk_state', 'tf_state', 'bless_state', 'rank_title_ok', 'rank_get', 'enh_fx_ok', 'soul_show_ok', 'chat_who', 'voice_status', 'bc_list', 'dg_fast_get', 'dye_state', 'dye_show_ok'])
const FLOW = window.OL_FLOW ? window.OL_FLOW.make() : null // src/flow.js（index.html 排在這支前面）；沒有載入就用舊的錯峰（calm）
const api = {
    enabled,
    // 帳號就緒、不在戰鬥時呼叫（遊戲端判斷時機）。伺服器回 true／false 都清掉暫存；網路或伺服器錯誤保留，下次再試
    async refSend() {
        if (!session || refBusy) return
        const o = readJ(RKEY); if (!o) return
        if (!(o.t > Date.now() - RTTL)) { localStorage.removeItem(RKEY); return }
        refBusy = true
        try { const r = await api.rpc('account_ref', { p_ref: String(o.r || ''), p_utm: o.u && typeof o.u === 'object' ? o.u : {} }); if (typeof r === 'boolean') localStorage.removeItem(RKEY) }
        catch (_) { } finally { refBusy = false }
    },
    get user() { return session ? session.user : null },
    token, // 目前的登入憑證（快過期會先換新）；自架 MQTT 連線時用（src/net.js）
    onChange(f) { subs.push(f) },
    // Google 會擋掉 LINE／Facebook 等 App 內建瀏覽器的登入
    get inApp() { return /\bLine\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(navigator.userAgent) },
    // 用手機的瀏覽器（Safari／Chrome）開啟網址。回傳 false＝這個 App 沒有已知的開法（請玩家複製連結）
    openOutside(url) {
        const ua = navigator.userAgent, u = new URL(url)
        if (/\bLine\//i.test(ua)) { u.searchParams.set('openExternalBrowser', '1'); location.href = u.toString(); return true } // LINE 看到這個參數會改用預設瀏覽器開啟
        if (/Android/i.test(ua)) { location.href = 'intent://' + u.host + u.pathname + u.search + '#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end'; return true }
        return false
    },

    // 頁面載入時呼叫一次。回傳 { signedIn: 這次載入剛完成登入, error }
    async init() {
        if (!enabled) return {}
        const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1))
        const code = q.get('code'), err = q.get('error_description') || q.get('error') || h.get('error_description') || h.get('error')
        const ecode = q.get('error_code') || h.get('error_code') || ''
        const out = {}
        refGrab(q)
        // 接續連結（?go=接續碼）：接續碼只用一次，馬上從網址列拿掉；重新整理時從 sessionStorage 取回
        {
            const go = q.get('go'), ob = q.has('openExternalBrowser')
            if (go && /^[A-Za-z0-9_-]{43}$/.test(go)) try { sessionStorage.setItem(GOKEY, go) } catch (_) { }
            if (go || ob) { q.delete('go'); q.delete('openExternalBrowser'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash) }
            let g = null; try { g = sessionStorage.getItem(GOKEY) } catch (_) { }
            if (g) out.go = g
        }
        if (readJ(HKEY)) try { out.ho = await hoGate() } catch (_) { } // 這個瀏覽器有還沒結束的接續單：先確認這裡的登入還能不能用
        if (readJ(HCLAIM)) try { out.hoResume = await api.hoFinish() } catch (_) { } // 上次領到憑證但還沒換成登入（斷線、頁面被關掉）：接著做完
        if (code || err) {
            const ver = localStorage.getItem(PKEY), linking = localStorage.getItem(LKEY) === '1'; localStorage.removeItem(PKEY); localStorage.removeItem(LKEY)
            const keep = new URLSearchParams(location.search); for (const k of ['code', 'error', 'error_code', 'error_description', 'state']) keep.delete(k)
            history.replaceState(null, '', location.pathname + (keep.toString() ? '?' + keep : '')) // 授權碼不要留在網址列（其他參數照留）
            if (err && linking && /identity_already_exists|already.*linked|already.*registered|identity.*exists/i.test(ecode + ' ' + err)) out.linkConflict = true // 這個 Google 帳號已經有自己的遊戲帳號
            else if (err) out.error = linking ? '綁定沒有完成：' + err : err
            else if (!ver) out.error = '登入逾時，請再試一次'
            else try {
                store(await authPost('token?grant_type=pkce', { auth_code: code, code_verifier: ver })); out.signedIn = true
                if (linking) { out.linked = true; try { await refresh(true) } catch (_) { } } // 換一次 token，讓 token 裡的訪客標記更新
                if (session && !session.user.anon) unpark(session.user.id) // 綁定的就是暫放的那個訪客
            } catch (e) { out.error = e.message }
        }
        // 其他分頁登入／登出時跟著更新
        window.addEventListener('storage', (e) => { if (e.key === SKEY) { const was = session && session.user.id; session = readSession(); if ((session && session.user.id) !== was) emit() } })
        if (session && !out.signedIn) try { await token() } catch (_) { }
        return out
    },

    // 轉到 Google 登入，完成後會回到目前這一頁
    async signIn() {
        if (!enabled) return
        if (session && session.user.anon) park() // 訪客改用 Google 帳號登入：訪客帳號先收起來，可以再回來
        const ver = b64u(crypto.getRandomValues(new Uint8Array(48)))
        const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ver)))
        localStorage.setItem(PKEY, ver)
        location.href = URL0 + '/auth/v1/authorize?provider=google&redirect_to=' + encodeURIComponent(location.origin + location.pathname) + '&code_challenge=' + ch + '&code_challenge_method=s256'
    },
    async signOut(meta) {
        // 訪客登出：不通知伺服器作廢登入（那樣就再也回不到這個訪客帳號），只收起來，之後可以「回到訪客進度」
        if (session && session.user.anon) { park(meta); clear(); emit(); return }
        const t = session && session.access_token
        clear(); emit()
        if (t) try { await authPost('logout?scope=local', {}, t) } catch (_) { }
    },

    // ── 訪客（Supabase 匿名帳號）
    // 以訪客身分開始：這台裝置有暫放的訪客就回到那個帳號，沒有才建立新的匿名帳號。失敗會丟出錯誤（status 429 = 建立太頻繁）
    async signInGuest() {
        if (!enabled) throw new Error('沒有帳號伺服器')
        if (await api.resumeGuest()) return
        store(await authPost('signup', { data: {} })); emit()
    },
    // 暫放的訪客：{ id, name, at }（沒有就是 null）
    get parked() { const p = readPark(); return p ? { id: p.id, name: p.name || '', at: p.at } : null },
    get parkedAll() { return readParks().map((p) => ({ id: p.id, name: p.name || '', at: p.at })) },
    parkGuest(meta) { park(meta) },
    // 回到暫放的訪客帳號（會換一次 token）。成功回傳 true；暫放的登入已經失效就清掉並回傳 false
    async resumeGuest() {
        const p = readPark(); if (!p) return false
        try { store(await authPost('token?grant_type=refresh_token', { refresh_token: p.refresh_token })) }
        catch (e) { if (e.status >= 400 && e.status < 500 && e.status !== 429) { unpark(p.id); return false } throw e }
        unpark(p.id); emit(); return true
    },

    // ── 訪客跨瀏覽器接續
    // 原本的瀏覽器（訪客）：產生一張 5 分鐘有效、只能用一次的接續單。回傳 { ok, code（放進連結）, pin（顯示給玩家，在新瀏覽器輸入）, ttl }
    // 登入憑證先用「接續碼＋驗證碼」加密才上傳，伺服器與網址都沒有可以直接使用的憑證。
    async hoStart(meta) {
        if (!enabled || !session || !session.user.anon) return { ok: false, reason: 'guest' }
        if (!(window.crypto && crypto.subtle)) return { ok: false, reason: 'old' }
        const old = readJ(HKEY)
        if (old) { // 上一張還沒結束：先取消（已經被接走的不能取消）
            try { await api.rpc('handoff_cancel', { p_id: old.id }) } catch (_) { }
            const g = await hoGate(); if (g === 'moved' || g === 'wait') return { ok: false, reason: g }
            if (g === 'open') return { ok: false, reason: 'net' }
        }
        await refresh(true) // 換一份新的憑證：接續期間這裡不能再換（見 hoGate），所以要確定夠用
        if (!session || session.expires_at - Date.now() / 1000 < 900) return { ok: false, reason: 'net' }
        const uid = session.user.id, code = b64u(crypto.getRandomValues(new Uint8Array(32))), pin = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0')
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await hoKey(code, pin, 'encrypt'), new TextEncoder().encode(JSON.stringify({ rt: session.refresh_token, uid })))
        const id = hex(await sha('id:' + code))
        localStorage.setItem(HKEY, JSON.stringify({ id, uid, at: Date.now(), ...(meta || {}) })) // 先記下來再送出：回應沒收到時，照伺服器上接續單的狀態處理
        const r = await api.rpc('handoff_new', { p_id: id, p_pin: hex(await sha('pin:' + code + ':' + pin)), p_ct: b64u(iv) + '.' + b64u(ct) })
        if (!r || !r.ok) { localStorage.removeItem(HKEY); return r || { ok: false, reason: 'net' } }
        return { ok: true, code, pin, ttl: r.ttl, id }
    },
    // 原本的瀏覽器：取消（關掉視窗）。回傳之後的狀態（見 hoGate）
    async hoCancel() {
        const h = readJ(HKEY); if (!h) return 'none'
        try { await api.rpc('handoff_cancel', { p_id: h.id }) } catch (_) { }
        return hoGate()
    },
    hoCheck: () => hoGate(),
    get hoPending() { return !!readJ(HKEY) },
    // 這裡的訪客已經移到別的瀏覽器：{ name, at, linked }（沒有就是 null）
    get moved() { return readJ(MOVED) },
    clearMoved() { localStorage.removeItem(MOVED) },
    // 新瀏覽器：用接續碼＋驗證碼領取。回傳 { ok } 或 { ok: false, reason: 'pin'（left 剩幾次）｜'gone'（過期／用過／作廢）｜'late'｜'net' }
    async hoClaim(code, pin) {
        if (!enabled || !(window.crypto && crypto.subtle)) return { ok: false, reason: 'old' }
        let who = localStorage.getItem(HWHO); if (!who) { who = b64u(crypto.getRandomValues(new Uint8Array(24))); localStorage.setItem(HWHO, who) }
        const id = hex(await sha('id:' + code))
        let r; try { r = await api.rpc('handoff_claim', { p_id: id, p_pin: hex(await sha('pin:' + code + ':' + pin)), p_who: hex(await sha('who:' + who)) }, { pub: true }) } catch (_) { return { ok: false, reason: 'net' } }
        if (!r || !r.ok) return r || { ok: false, reason: 'gone' }
        if (!(r.use > 8)) return { ok: false, reason: 'late' }
        let o; try { const [a, b] = String(r.ct).split('.'); o = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(a) }, await hoKey(code, pin, 'decrypt'), unb64u(b)))) } catch (_) { return { ok: false, reason: 'gone' } }
        if (!o || !o.rt) return { ok: false, reason: 'gone' }
        localStorage.setItem(HCLAIM, JSON.stringify({ id, rt: o.rt, uid: o.uid, until: Date.now() + (r.use - 8) * 1000 })) // 期限內沒換成登入就丟掉，絕不逾時使用（逾時後憑證已經還給原本的瀏覽器）
        return api.hoFinish()
    },
    // 新瀏覽器：把領到的憑證換成這裡的登入。這個瀏覽器原本的訪客會收起來（不會被蓋掉），原本的 Google 登入只是登出
    async hoFinish() {
        const c = readJ(HCLAIM); if (!c || !c.rt) return { ok: false, reason: 'none' }
        if (Date.now() > c.until) { localStorage.removeItem(HCLAIM); return { ok: false, reason: 'late' } }
        let tok; try { tok = await authPost('token?grant_type=refresh_token', { refresh_token: c.rt }) }
        catch (e) { if (e.status >= 400 && e.status < 500 && e.status !== 429) { localStorage.removeItem(HCLAIM); return { ok: false, reason: 'gone' } } return { ok: false, reason: 'net' } }
        if (session && session.user.id !== tok.user.id) { if (session.user.anon) park(); else { const t = session.access_token; authPost('logout?scope=local', {}, t).catch(() => { }) } }
        store(tok); localStorage.removeItem(HCLAIM); localStorage.removeItem(MOVED); unpark(tok.user.id)
        const h = readJ(HKEY); if (h && h.uid === tok.user.id) localStorage.removeItem(HKEY)
        try { sessionStorage.removeItem(GOKEY) } catch (_) { }
        emit()
        try { await api.rpc('handoff_ack', { p_id: c.id }) } catch (_) { } // 沒送到也沒關係：伺服器看得出憑證已經被這裡換過
        return { ok: true, uid: tok.user.id }
    },
    dropGo() { try { sessionStorage.removeItem(GOKEY) } catch (_) { } },
    // 訪客綁定 Google：同一個帳號加上 Google 登入方式，進度不變。完成後回到目前這一頁，init() 回傳 { linked } 或 { linkConflict }
    async linkGoogle() {
        if (!enabled || !session || !session.user.anon) return
        const ver = b64u(crypto.getRandomValues(new Uint8Array(48)))
        const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ver)))
        const r = await fetch(URL0 + '/auth/v1/user/identities/authorize?provider=google&skip_http_redirect=true&redirect_to=' + encodeURIComponent(location.origin + location.pathname) + '&code_challenge=' + ch + '&code_challenge_method=s256',
            { headers: { apikey: KEY, Authorization: 'Bearer ' + await token() } })
        let j = null; try { j = await r.json() } catch (_) { }
        if (!r.ok || !j || !j.url) { const e = new Error((j && (j.error_description || j.msg || j.message)) || 'link ' + r.status); e.status = r.status; throw e }
        localStorage.setItem(PKEY, ver); localStorage.setItem(LKEY, '1')
        location.href = j.url
    },

    // 用戶端識別（全服重啟用）：'<頻道>.<版本>.<世代>'，由 game.js 設定，每個請求都帶在 x-ol-client 標頭；伺服器據此擋掉重啟後沒重新載入的舊版
    client: '',
    // 用戶端工作階段（patch-keep）：'<瀏覽器>.<分頁>.<這次載入>'，由 game.js 設定，帶在 x-ol-ctx 標頭；rpc 的 opt.src／opt.seq 會接在後面（存檔的時機與序號）。伺服器只在存檔異常時記下來
    ctx: '',
    // 伺服器回 { ok: false, reason: 'restart' | 'rslock' } 時通知遊戲端（立刻重新查詢重啟狀態）
    onRestart: null,
    onOps: null,
    // 單一操作權（T-A35）：伺服器回例外 'moved'（這個帳號已經在別的裝置／分頁進入遊戲）時通知遊戲端；lastOk = 最後一次請求成功的時間（城鎮閒置時才另外確認操作權）
    onMoved: null,
    lastOk: 0,
    // 呼叫資料庫函式。keepalive：頁面關閉時送出最後一次存檔用。anon：沒登入時也呼叫（只帶 publishable key，例如讀取最速通關紀錄）
    // pub：公開資料，一律不帶登入憑證（不會因為換 token 失敗而查不到，例如重啟狀態）
    // 錯峰（T-W02 事故後）：大量玩家同時做同一件事（世界 BOSS 結算後回村莊）時，伺服器排定每個人的先後；
    //   calm(ms) 之後的這段時間裡，城鎮的背景查詢（下面 CALM 的函式：人數、清單、提示）延到時間到再送，並且每個人隨機錯開。
    //   存檔、領獎、登入、操作權等會影響進度的請求不延後。
    calmUntil: 0,
    calm(ms) { api.calmUntil = Math.max(api.calmUntil, Date.now() + Math.max(0, Math.min(60000, ms | 0))); if (FLOW) FLOW.calm(ms) },
    // 流量管理（T-W04，src/flow.js）：平常不介入；尖峰時背景查詢延後／錯開、資產與進度的請求優先。等級由 restart_state 帶回（flowServer）＋本機觀察
    flow: () => FLOW,
    flowServer(lv) { if (FLOW) FLOW.server(lv) },
    async rpc(fn, args, opt) {
        if (FLOW) return FLOW.run(fn, (tmo) => rpc1(fn, args, opt, tmo), !!(opt && opt.live))
        if (api.calmUntil > Date.now() && CALM.has(fn) && !(opt && opt.live)) await new Promise((ok) => setTimeout(ok, api.calmUntil - Date.now() + Math.random() * 8000))
        return rpc1(fn, args, opt, 0)
    }
}
// 實際送出一個請求（tmo＞0：逾時放棄，只用在尖峰時的背景查詢）。網路錯誤標記 e.net（流量管理用來判斷伺服器是否吃緊）
async function rpc1(fn, args, opt, tmo) {
        for (let attempt = 0; ; attempt++) {
            const t = (opt && opt.pub) || (!session && opt && opt.anon) ? '' : await token()
            let r; const ac = tmo > 0 && typeof AbortController === 'function' ? new AbortController() : null, tm = ac ? setTimeout(() => ac.abort(), tmo) : 0
            try { r = await fetch(URL0 + '/rest/v1/rpc/' + fn, { method: 'POST', ...(ac ? { signal: ac.signal } : {}), keepalive: !!(opt && opt.keepalive), headers: { apikey: KEY, ...(t ? { Authorization: 'Bearer ' + t } : {}), 'Content-Type': 'application/json', ...(api.client ? { 'x-ol-client': api.client } : {}), ...(api.ctx ? { 'x-ol-ctx': api.ctx + (opt && opt.src ? '.' + opt.src + (opt.seq != null ? '.' + (opt.seq | 0) : '') : '') } : {}) }, body: JSON.stringify(args || {}) })
            } catch (x) { if (x && typeof x === 'object') x.net = true; throw x } finally { clearTimeout(tm) }
            if (r.status === 401 && !attempt) { await refresh(true); continue } // token 被伺服器判定過期：換一次再試
            let j = null; try { j = await r.json() } catch (_) { }
            if (!r.ok) {
                const e = new Error((j && (j.message || j.error)) || 'rpc ' + r.status); e.status = r.status; e.code = j && j.code
                if (j && j.hint === 'moved') { e.moved = true; e.gen = +j.details || 0; if (api.onMoved) try { api.onMoved(e, fn) } catch (_) { } } // 這個請求被伺服器拒絕：不是這個帳號目前的操作階段
                throw e
            }
            api.lastOk = Date.now()
            if (j && j.ok === false && (j.reason === 'restart' || j.reason === 'rslock') && api.onRestart) try { api.onRestart(j) } catch (_) { }
            if (j && j.ok === false && j.reason === 'ops' && api.onOps && !(opt && opt.quiet)) try { api.onOps(j) } catch (_) { } // 功能暫停／緊急維護：遊戲端提示原因並立刻重新查詢營運狀態（opt.quiet：背景查詢不提示，例如聊天金鑰、語音人數）
            return j
        }
}
window.OLAccount = api
})()
