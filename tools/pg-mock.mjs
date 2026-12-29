// 本機測試後台（真的 SQL）：用 PGlite（WebAssembly 版 PostgreSQL）在記憶體裡執行 supabase/schema.sql 與 supabase/loot.sql，
// 再模擬 src/account.js 會用到的 Supabase 端點（Auth + RPC）。和 mock-supabase.mjs 的差別是這裡跑的是正式的資料庫函式，
// 所以掉落、結算、存檔檢查、強化的行為和線上一致。資料不落地，重開就清空。
//   npm install            （第一次，安裝 @electric-sql/pglite）
//   node tools/pg-mock.mjs [port=54321]
//   然後把 src/config.js 暫時改成 supabaseUrl: 'http://localhost:54321', supabaseKey: 'mock'（不要提交）
// 「Google 登入」會直接以環境變數 MOCK_EMAIL 的信箱登入（預設 tester@example.com）；GET /__email?email=… 可以在執行中換信箱（測試綁定衝突）。
// 「以訪客身分遊玩」＝匿名帳號（POST /auth/v1/signup）；綁定 Google（/auth/v1/user/identities/authorize）會把同一個帳號加上上面的信箱，
// 信箱已經屬於別的帳號時，和 Supabase 一樣帶 error_code=identity_already_exists 轉回遊戲。
// 設定角色：/__role?email=tester@example.com&role=tester　執行 SQL（測試用）：POST /__sql { "q": "…" }　看資料：/__state
import http from 'node:http'
import fs from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8')
// opts.sql：改用這些 SQL 建資料庫（升級測試用，例如舊版的 schema.sql）；之後可以用 db.exec 再套新版，再呼叫 refresh()
// 環境變數 OL_COV=檔案：把每次 RPC 的函式名稱與結果附加到檔案（量測哪些玩家函式沒有被任何測試實際呼叫過；見 tools/coverage-rpc.mjs）
const cov = process.env.OL_COV ? (fn, r) => fs.appendFileSync(process.env.OL_COV, `${fn}\t${r.status}\t${r.body && r.body.ok === false ? 'no' : 'ok'}\t${String(process.argv[1]).split(/[\\/]/).pop()}\n`) : null
export async function boot(opts = {}) {
    const db = new PGlite()
    await db.exec(`
        create role anon nologin; create role authenticated nologin; create role service_role nologin;
        create schema auth;
        create table auth.users (id uuid primary key default gen_random_uuid(), email text, is_anonymous boolean not null default false, email_confirmed_at timestamptz default now());
        create table auth.refresh_tokens (id bigint generated always as identity primary key, session_id uuid, created_at timestamptz not null default now()); -- 訪客跨瀏覽器接續用：看某個登入工作階段有沒有換過憑證
        create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.sub', true), '')::uuid $$;
        grant usage on schema auth, public to anon, authenticated;
        grant execute on function auth.uid() to anon, authenticated;
    `)
    // 預設：schema.sql＋loot.sql（一般玩家的設定）。opts.beta：再加上 loot-beta.sql（測試玩家／GM 的設定；本機後台與 test-pools 用）
    const beta = opts.beta && fs.existsSync(new URL('../supabase/loot-beta.sql', import.meta.url)) ? [read('../supabase/loot-beta.sql')] : []
    for (const q of opts.sql || [read('../supabase/schema.sql'), read('../supabase/loot.sql'), ...beta]) await db.exec(q)
    const procs = new Map() // 函式名稱 → 是否回傳多筆
    const refresh = async () => { procs.clear(); for (const r of (await db.query(`select proname, proretset from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows) procs.set(r.proname, r.proretset) }
    await refresh()
    // 以某個使用者的身分呼叫 RPC（uid = null 表示未登入）。client = 請求標頭 x-ol-client（'beta.55.3'；不給 = 舊版用戶端）。回傳 { status, body }
    // hdr：其他請求標頭（例如營運接口的 x-ol-ops-key；名稱一律小寫，同 PostgREST）。函式用 set_config('response.status'／'response.headers') 指定的狀態碼與標頭照 PostgREST 回傳（headers）
    const rpc = cov ? async (...a) => { const r = await rpc0(...a); cov(a[1], r); return r } : rpc0
    async function rpc0(uid, fn, args = {}, client, sid, ctx, hdr) { // sid：登入工作階段（JWT 的 session_id）　ctx：請求標頭 x-ol-ctx（patch-keep）
        if (!/^[a-z_0-9]+$/.test(fn) || !procs.has(fn) || fn[0] === '_') return { status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.' + fn } }
        const keys = Object.keys(args).filter((k) => /^[a-z_0-9]+$/.test(k)), call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`
        const sql = procs.get(fn) ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as r from ${call} t` : `select to_jsonb(${call}) as r`
        try {
            const out = await db.transaction(async (tx) => {
                await tx.query(`select set_config('request.jwt.sub', $1, true), set_config('request.headers', $2, true), set_config('request.jwt.claims', $3, true)`, [uid || '', JSON.stringify({ ...(hdr || {}), ...(client ? { 'x-ol-client': client } : {}), ...(ctx ? { 'x-ol-ctx': ctx } : {}) }), uid ? JSON.stringify({ sub: uid, session_id: sid || null }) : ''])
                await tx.exec(`set local role ${uid ? 'authenticated' : 'anon'}`)
                const r = (await tx.query(sql, keys.map((k) => args[k]))).rows[0].r
                const g = (await tx.query(`select current_setting('response.status', true) s, current_setting('response.headers', true) h`)).rows[0]
                return { r, st: Number(g.s) || 200, h: g.h ? Object.assign({}, ...JSON.parse(g.h)) : {} }
            })
            return { status: out.st, body: out.r, headers: out.h }
        } catch (e) {
            const code = e.code || ''
            if (code === '42883') return { status: 404, body: { code: 'PGRST202', message: e.message } }
            return { status: code === '42501' ? 403 : code === '28000' ? 401 : 400, body: { code, message: e.message, ...(e.hint ? { hint: e.hint } : {}), ...(e.detail ? { details: e.detail } : {}) } } // 和 PostgREST 一樣帶 hint／details（例：單一操作權的 'moved'）
        }
    }
    const user = async (email) => {
        const r = await db.query(`select id from auth.users where email = $1`, [email]); if (r.rows[0]) return r.rows[0].id
        return (await db.query(`insert into auth.users (email) values ($1) returning id`, [email])).rows[0].id
    }
    // 匿名帳號（訪客）；link：把匿名帳號綁上 Google 信箱（同一個 id，is_anonymous 變 false）。信箱已被別人用 → 回傳 false
    const anon = async () => (await db.query(`insert into auth.users (email, is_anonymous) values ('', true) returning id`)).rows[0].id
    const link = async (uid, email) => {
        if ((await db.query(`select 1 from auth.users where lower(email) = lower($1) and id <> $2`, [email, uid])).rows.length) return false
        await db.query(`update auth.users set email = $1, is_anonymous = false where id = $2`, [email, uid]); return true
    }
    return { db, rpc, user, refresh, anon, link }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
    const port = Number(process.argv[2] || 54321), TTL = Number(process.env.MOCK_TTL || 3600)
    const MSQL = process.env.MOCK_SQL ? process.env.MOCK_SQL.split('|').map((f) => fs.readFileSync(f, 'utf8')) : undefined // 改用這些 SQL 檔建資料庫（舊版資料庫，見 test-old-page.mjs）
    const { db, rpc, user, anon, link, refresh } = await boot({ sql: MSQL, beta: process.env.MOCK_BETA !== '0' }) // 本機後台預設載入測試設定（MOCK_BETA=0 關掉）
    const codes = new Map(), tokens = new Map(), refreshes = new Map(), emails = new Map()
    const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
    let mockEmail = process.env.MOCK_EMAIL || 'tester@example.com'
    const issue = (uid, sid) => { const a = rid(), r = rid(); if (sid) serial(() => db.query(`insert into auth.refresh_tokens (session_id) values ($1)`, [sid])); else sid = crypto.randomUUID(); tokens.set(a, { uid, sid, exp: Date.now() + TTL * 1000 }); refreshes.set(r, { uid, sid }); const em = emails.get(uid) || ''; return { access_token: a, refresh_token: r, expires_in: TTL, expires_at: Math.floor(Date.now() / 1000) + TTL, user: { id: uid, email: em, is_anonymous: !em, user_metadata: em ? { name: 'x' } : {} } } }
    const bearer = (req) => { const t = tokens.get((req.headers.authorization || '').replace('Bearer ', '')); return t && t.exp >= Date.now() ? t.uid : null }
    let chain = Promise.resolve() // PGlite 一次只能跑一個交易
    const serial = (f) => (chain = chain.then(f, f))
    http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x'), send = (code, body, extra) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json', ...extra }); res.end(body === undefined ? '' : JSON.stringify(body)) }
        if (req.method === 'OPTIONS') return send(204)
        let raw = ''; for await (const c of req) raw += c
        let body = {}; try { body = raw ? JSON.parse(raw) : {} } catch (_) { }
        const p = u.pathname
        try {
            if (p === '/auth/v1/signup') { // 匿名註冊
                if (body.email || body.phone) return send(400, { error_description: 'mock: only anonymous sign-up' })
                const uid = await serial(() => anon()); return send(200, issue(uid))
            }
            if (p === '/auth/v1/user/identities/authorize') { // 綁定：要帶目前（匿名）帳號的 token
                const uid = bearer(req); if (!uid) return send(401, { message: 'JWT expired' })
                const a = new URL('http://localhost:' + port + '/auth/v1/authorize'); a.searchParams.set('redirect_to', u.searchParams.get('redirect_to')); a.searchParams.set('link_uid', uid)
                return u.searchParams.get('skip_http_redirect') === 'true' ? send(200, { url: a.toString() }) : send(302, undefined, { Location: a.toString() })
            }
            if (p === '/__email') { mockEmail = u.searchParams.get('email') || mockEmail; return send(200, { email: mockEmail }) }
            if (p === '/auth/v1/authorize' && u.searchParams.get('link_uid')) {
                const back = new URL(u.searchParams.get('redirect_to')), uid = u.searchParams.get('link_uid'); back.search = ''
                if (!(await serial(() => link(uid, mockEmail)))) {
                    back.searchParams.set('error', 'server_error'); back.searchParams.set('error_code', 'identity_already_exists'); back.searchParams.set('error_description', 'Identity is already linked to another user')
                    return send(302, undefined, { Location: back.toString() })
                }
                emails.set(uid, mockEmail); const code = rid(); codes.set(code, uid); back.searchParams.set('code', code)
                return send(302, undefined, { Location: back.toString() })
            }
            if (p === '/auth/v1/authorize') {
                const back = new URL(u.searchParams.get('redirect_to')), email = mockEmail
                const uid = await serial(() => user(email)); emails.set(uid, email)
                const code = rid(); codes.set(code, uid); back.search = ''; back.searchParams.set('code', code)
                return send(302, undefined, { Location: back.toString() })
            }
            if (p === '/auth/v1/token') {
                const g = u.searchParams.get('grant_type')
                if (g === 'pkce') { const uid = codes.get(body.auth_code); codes.delete(body.auth_code); if (!uid || !body.code_verifier) return send(400, { error_description: 'invalid flow state' }); return send(200, issue(uid)) }
                if (g === 'refresh_token') { const o = refreshes.get(body.refresh_token); refreshes.delete(body.refresh_token); if (!o) return send(400, { error_description: 'Invalid Refresh Token' }); return send(200, issue(o.uid, o.sid)) } // 同一個工作階段換新憑證（舊的立刻失效，比 Supabase 嚴格）
                return send(400, { error_description: 'unsupported grant' })
            }
            if (p === '/auth/v1/logout') return send(204)
            if (p.startsWith('/rest/v1/rpc/')) {
                const auth = req.headers.authorization || '', t = tokens.get(auth.replace('Bearer ', ''))
                if (auth && auth !== 'Bearer mock' && (!t || t.exp < Date.now())) return send(401, { message: 'JWT expired' })
                const ops = req.headers['x-ol-ops-key'] !== undefined ? { 'x-ol-ops-key': req.headers['x-ol-ops-key'] } : req.headers['x-ol-raid-key'] !== undefined ? { 'x-ol-raid-key': req.headers['x-ol-raid-key'] } : req.headers['x-ol-wb-key'] !== undefined ? { 'x-ol-wb-key': req.headers['x-ol-wb-key'] } : req.headers['x-ol-pvp-key'] !== undefined ? { 'x-ol-pvp-key': req.headers['x-ol-pvp-key'] } : undefined // 營運接口／世界 BOSS 服務／競技場驗證服務的專用金鑰
                const r = await serial(() => rpc(t ? t.uid : null, p.slice(13), body, req.headers['x-ol-client'], t && t.sid, req.headers['x-ol-ctx'], ops))
                return send(r.status, r.body, r.headers)
            }
            if (p === '/__role') { // 等同在 SQL Editor 手動設定角色
                const email = u.searchParams.get('email'), role = u.searchParams.get('role') || 'gm'
                const uid = await serial(() => user(email)); emails.set(uid, email)
                await serial(() => db.query(`insert into public.profiles (id, role) values ($1, $2) on conflict (id) do update set role = excluded.role`, [uid, role]))
                return send(200, { ok: true, id: uid, role })
            }
            if (p === '/__exec') { for (const f of body.files) await serial(() => db.exec(fs.readFileSync(f, 'utf8'))); await serial(refresh); return send(200, { ok: true }) } // 執行整個 SQL 檔（中途升級）
            if (p === '/__sql') return send(200, (await serial(() => db.query(body.q || u.searchParams.get('q')))).rows)
            if (p === '/__state') return send(200, await serial(async () => ({
                users: (await db.query(`select * from auth.users`)).rows, profiles: (await db.query(`select * from public.profiles`)).rows,
                saves: (await db.query(`select user_id, rev, data from public.saves`)).rows, runs: (await db.query(`select * from public.runs order by started_at`)).rows,
                audit: (await db.query(`select * from public.audit_log order by 1 desc limit 50`)).rows
            })))
            send(404, { message: 'not found' })
        } catch (e) { send(500, { message: String(e && e.message || e) }) }
    }).listen(port, () => console.log('pg mock supabase: http://localhost:' + port))
}
