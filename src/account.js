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
const readPark = () => { try { const p = JSON.parse(localStorage.getItem(GPARK) || 'null'); return p && p.refresh_token && p.id ? p : null } catch (_) { return null } }
function park(meta) { // 把目前的訪客登入收起來（不登出伺服器端，refresh token 仍有效）
    if (!session || !session.user.anon) return
    localStorage.setItem(GPARK, JSON.stringify({ id: session.user.id, refresh_token: session.refresh_token, at: Date.now(), ...(meta || {}) }))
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

const api = {
    enabled,
    get user() { return session ? session.user : null },
    onChange(f) { subs.push(f) },
    // Google 會擋掉 LINE／Facebook 等 App 內建瀏覽器的登入
    get inApp() { return /\bLine\/|FBAN|FBAV|Instagram|MicroMessenger/i.test(navigator.userAgent) },

    // 頁面載入時呼叫一次。回傳 { signedIn: 這次載入剛完成登入, error }
    async init() {
        if (!enabled) return {}
        const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.slice(1))
        const code = q.get('code'), err = q.get('error_description') || q.get('error') || h.get('error_description') || h.get('error')
        const ecode = q.get('error_code') || h.get('error_code') || ''
        const out = {}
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
                if (session && !session.user.anon) { const p = readPark(); if (p && p.id === session.user.id) localStorage.removeItem(GPARK) } // 綁定的就是暫放的那個訪客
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
    parkGuest(meta) { park(meta) },
    // 回到暫放的訪客帳號（會換一次 token）。成功回傳 true；暫放的登入已經失效就清掉並回傳 false
    async resumeGuest() {
        const p = readPark(); if (!p) return false
        try { store(await authPost('token?grant_type=refresh_token', { refresh_token: p.refresh_token })) }
        catch (e) { if (e.status >= 400 && e.status < 500 && e.status !== 429) { localStorage.removeItem(GPARK); return false } throw e }
        localStorage.removeItem(GPARK); emit(); return true
    },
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
    // 伺服器回 { ok: false, reason: 'restart' | 'rslock' } 時通知遊戲端（立刻重新查詢重啟狀態）
    onRestart: null,
    onOps: null,
    // 呼叫資料庫函式。keepalive：頁面關閉時送出最後一次存檔用。anon：沒登入時也呼叫（只帶 publishable key，例如讀取最速通關紀錄）
    // pub：公開資料，一律不帶登入憑證（不會因為換 token 失敗而查不到，例如重啟狀態）
    async rpc(fn, args, opt) {
        for (let attempt = 0; ; attempt++) {
            const t = (opt && opt.pub) || (!session && opt && opt.anon) ? '' : await token()
            const r = await fetch(URL0 + '/rest/v1/rpc/' + fn, { method: 'POST', keepalive: !!(opt && opt.keepalive), headers: { apikey: KEY, ...(t ? { Authorization: 'Bearer ' + t } : {}), 'Content-Type': 'application/json', ...(api.client ? { 'x-ol-client': api.client } : {}) }, body: JSON.stringify(args || {}) })
            if (r.status === 401 && !attempt) { await refresh(true); continue } // token 被伺服器判定過期：換一次再試
            let j = null; try { j = await r.json() } catch (_) { }
            if (!r.ok) { const e = new Error((j && (j.message || j.error)) || 'rpc ' + r.status); e.status = r.status; e.code = j && j.code; throw e }
            if (j && j.ok === false && (j.reason === 'restart' || j.reason === 'rslock') && api.onRestart) try { api.onRestart(j) } catch (_) { }
            if (j && j.ok === false && j.reason === 'ops' && api.onOps) try { api.onOps(j) } catch (_) { } // 功能暫停／緊急維護：遊戲端提示原因並立刻重新查詢營運狀態
            return j
        }
    }
}
window.OLAccount = api
})()
