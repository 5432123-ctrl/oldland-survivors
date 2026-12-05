// 本機測試用的假後台：模擬 src/account.js 會用到的 Supabase 端點（Auth + RPC），資料只放在記憶體。
// 用途：不碰正式資料庫就能測登入、雲端存檔、進度轉移、GM 面板。邏輯對照 supabase/schema.sql，改了那邊這裡要跟著改。
//   node tools/mock-supabase.mjs [port=54321]
//   然後把 src/config.js 暫時改成 supabaseUrl: 'http://localhost:54321', supabaseKey: 'mock'（不要提交）
// 「Google 登入」會直接以環境變數 MOCK_EMAIL 的信箱登入（預設 tester@example.com）。
// 設定角色：開 http://localhost:54321/__role?email=tester@example.com&role=gm　看目前資料：/__state
import http from 'node:http'
import fs from 'node:fs'
import vm from 'node:vm'
// 名稱規則沿用 src/names.js 的字詞清單，回傳碼對照 schema.sql 的 name_problem
const NB = {}; vm.runInNewContext(fs.readFileSync(new URL('../src/names.js', import.meta.url), 'utf8'), { window: NB })
function nameProblem(raw) {
    const s = String(raw ?? '').normalize('NFKC').trim(); if (!s) return 'empty'
    if (/\s/.test(s)) return 'space'
    if (!/^[A-Za-z0-9㐀-䶿一-鿿豈-﫿]+$/.test(s)) return 'charset'
    const w = NB.OLNames.width(s); if (w < 4) return 'short'; if (w > 14) return 'long'
    if (/^\d+$/.test(s)) return 'digits'
    const n = s.toLowerCase(), l = n.replace(/[0134578]/g, (d) => ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' })[d])
    if (/^gm|gm$/.test(n)) return 'gm'
    if (NB.OLNames.RESERVED.some((r) => n.includes(r))) return 'reserved'
    if (NB.OLNames.BAD.some((b) => n.includes(b) || l.includes(b))) return 'bad'
    return null
}
const nameTaken = (n, except) => [...profiles].some(([id, p]) => id !== except && p.name && p.name.toLowerCase() === n.toLowerCase())
const port = Number(process.argv[2] || 54321)
const users = new Map(), codes = new Map(), tokens = new Map(), refreshes = new Map(), profiles = new Map(), saves = new Map(), audit = []
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16))
const TTL = Number(process.env.MOCK_TTL || 3600)
function issue(u) { const a = rid(), r = rid(); tokens.set(a, { uid: u.id, exp: Date.now() + TTL * 1000 }); refreshes.set(r, u.id); return { access_token: a, refresh_token: r, expires_in: TTL, expires_at: Math.floor(Date.now() / 1000) + TTL, user: { id: u.id, email: u.email, user_metadata: { name: 'x' } } } }
const prof = (uid) => { if (!profiles.has(uid)) profiles.set(uid, { role: 'player', banned: false, created_at: new Date().toISOString() }); return profiles.get(uid) }
const isGm = (uid) => { const p = profiles.get(uid); return !!p && p.role === 'gm' && !p.banned }
const RPC = {
    account_bootstrap(uid) { const p = prof(uid); p.last_seen = new Date().toISOString(); const s = saves.get(uid); return { role: p.role, banned: p.banned, name: p.name || null, rev: s ? s.rev : 0, data: s ? s.data : null, updated_at: s ? s.updated_at : null } },
    save_put(uid, { p_data, p_rev, p_force }) {
        const p = profiles.get(uid); if (!p) throw [400, 'no profile']
        if (p.banned) return { ok: false, banned: true }
        if (!p_data || typeof p_data !== 'object' || Array.isArray(p_data) || typeof p_data.gold !== 'number' || p_data.gold < 0 || JSON.stringify(p_data).length > 131072) throw [400, 'bad save']
        const d = { ...p_data }; delete d.tester; delete d.role; delete d.migrated; if (p.name) d.name = p.name
        const s = saves.get(uid)
        if (!s) { saves.set(uid, { data: d, rev: 1, updated_at: new Date().toISOString() }); return { ok: true, rev: 1 } }
        if (s.rev !== p_rev && !p_force) return { ok: false, conflict: true, rev: s.rev, data: s.data }
        s.data = d; s.rev++; s.updated_at = new Date().toISOString(); return { ok: true, rev: s.rev }
    },
    gm_list_players(uid, { p_search = '' }) {
        if (!isGm(uid)) throw [403, 'gm only']
        const q = String(p_search || '').toLowerCase()
        return [...profiles].map(([id, p]) => { const s = saves.get(id), u = users.get(id); return { id, email: u.email, role: p.role, banned: p.banned, name: profiles.get(id).name || (s ? s.data.name : null), gold: s ? s.data.gold : null, wins: s ? s.data.wins : null, best: s ? s.data.best : null, rev: s ? s.rev : null, updated_at: s ? s.updated_at : null, last_seen: p.last_seen, created_at: p.created_at } })
            .filter((r) => !q || r.email.toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q))
    },
    claim_name(uid, { p_name }) {
        const p = profiles.get(uid); if (!p) throw [400, 'no profile']
        if (p.banned) return { ok: false, reason: 'banned' }
        if (p.name) return { ok: false, reason: 'named', name: p.name }
        const n = String(p_name ?? '').normalize('NFKC').trim(), why = nameProblem(n); if (why) return { ok: false, reason: why }
        if (nameTaken(n, uid)) return { ok: false, reason: 'taken' }
        p.name = n; const s = saves.get(uid); if (s) s.data.name = n; audit.push(['claim_name', uid, n]); return { ok: true, name: n }
    },
    gm_rename(uid, { p_user, p_name }) {
        if (!isGm(uid)) throw [403, 'gm only']; const p = profiles.get(p_user); if (!p) throw [400, 'no user']
        const n = String(p_name ?? '').normalize('NFKC').trim(), why = nameProblem(n); if (why) return { ok: false, reason: why }
        if (nameTaken(n, p_user)) return { ok: false, reason: 'taken' }
        p.name = n; const s = saves.get(p_user); if (s) s.data.name = n; audit.push(['rename', uid, p_user, n]); return { ok: true, name: n }
    },
    gm_set_role(uid, { p_user, p_role }) { if (!isGm(uid)) throw [403, 'gm only']; if (p_user === uid) throw [403, 'cannot change your own role']; if (!['player', 'tester', 'gm'].includes(p_role) || !profiles.has(p_user)) throw [400, 'bad role']; profiles.get(p_user).role = p_role; audit.push(['set_role', uid, p_user, p_role]); return { ok: true, role: p_role } },
    gm_set_banned(uid, { p_user, p_banned }) { if (!isGm(uid)) throw [403, 'gm only']; if (p_user === uid) throw [403, 'cannot ban yourself']; profiles.get(p_user).banned = !!p_banned; audit.push(['set_banned', uid, p_user, !!p_banned]); return { ok: true, banned: !!p_banned } }
}
http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), send = (code, body, extra) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json', ...extra }); res.end(body === undefined ? '' : JSON.stringify(body)) }
    if (req.method === 'OPTIONS') return send(204)
    let raw = ''; for await (const c of req) raw += c
    let body = {}; try { body = raw ? JSON.parse(raw) : {} } catch (_) { }
    const p = u.pathname
    if (p === '/auth/v1/authorize') {
        const back = new URL(u.searchParams.get('redirect_to')), email = process.env.MOCK_EMAIL || 'tester@example.com'
        let usr = [...users.values()].find((x) => x.email === email); if (!usr) { usr = { id: uuid(), email }; users.set(usr.id, usr) }
        const code = rid(); codes.set(code, { uid: usr.id, ch: u.searchParams.get('code_challenge') })
        back.search = ''; back.searchParams.set('code', code)
        return send(302, undefined, { Location: back.toString() })
    }
    if (p === '/auth/v1/token') {
        const g = u.searchParams.get('grant_type')
        if (g === 'pkce') { const c = codes.get(body.auth_code); codes.delete(body.auth_code); if (!c || !body.code_verifier) return send(400, { error_description: 'invalid flow state' }); return send(200, issue(users.get(c.uid))) }
        if (g === 'refresh_token') { const uid = refreshes.get(body.refresh_token); refreshes.delete(body.refresh_token); if (!uid) return send(400, { error_description: 'Invalid Refresh Token' }); return send(200, issue(users.get(uid))) }
        return send(400, { error_description: 'unsupported grant' })
    }
    if (p === '/auth/v1/logout') return send(204)
    if (p.startsWith('/rest/v1/rpc/')) {
        const t = tokens.get((req.headers.authorization || '').replace('Bearer ', '')), fn = RPC[p.slice(13)]
        if (!t || t.exp < Date.now()) return send(401, { message: 'JWT expired' })
        if (!fn) return send(404, { message: 'no such function' })
        try { return send(200, fn(t.uid, body)) } catch (e) { return Array.isArray(e) ? send(e[0], { message: e[1] }) : send(500, { message: String(e) }) }
    }
    if (p === '/__role') { const x = [...users.values()].find((x) => x.email === u.searchParams.get('email')); if (!x) return send(404, { message: 'no user' }); prof(x.id).role = u.searchParams.get('role') || 'gm'; return send(200, { ok: true }) } // 等同在 SQL Editor 手動設定第一位 GM
    if (p === '/__name') { const em = u.searchParams.get('email'); let x = [...users.values()].find((x) => x.email === em); if (!x) { x = { id: uuid(), email: em }; users.set(x.id, x) } prof(x.id).name = u.searchParams.get('name'); return send(200, { ok: true }) } // 先佔用名字，測「名稱已被使用」
    if (p === '/__state') return send(200, { users: [...users.values()], profiles: [...profiles], saves: [...saves], audit })
    send(404, { message: 'not found' })
}).listen(port, () => console.log('mock supabase: http://localhost:' + port))
