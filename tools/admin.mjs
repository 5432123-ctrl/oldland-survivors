// OLDLAND Survivors — 營運工具（GM／AI 維護用，繞過 RLS，直接讀寫帳號資料）
// 需要專案根目錄的 .env.local（已在 .gitignore，絕對不要提交）：
//   SUPABASE_URL=https://<專案>.supabase.co
//   SUPABASE_SERVICE_KEY=<service_role 或 secret key>
// 用法：node tools/admin.mjs <指令>
//   stats                          玩家數、各角色人數、最近 24 小時上線人數
//   list [關鍵字]                  列出玩家（信箱或角色名稱）
//   role <信箱> <player|tester|gm> 設定角色（第一位 GM 就用這個）
//   grant <信箱> <player|tester|gm> 預先授權：對方還沒登入過，第一次登入時自動成為這個角色
//   ban <信箱> <on|off>            停權／解除
//   save-get <信箱> [檔案]         讀出存檔（不給檔案就印出來）
//   save-put <信箱> <檔案>         覆蓋存檔（先自動備份）
//   q-check                        （唯讀）找出存檔裡還沒開放品質的裝備（目前是金裝）
//   backups <信箱>                 列出備份
//   restore <信箱> <備份編號>      還原備份（目前的存檔會先再備份一次）
// 所有寫入都會記到 audit_log（actor 為空 = 由這個工具執行）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env }
try { for (const l of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '') } } catch (_) { }
const URL0 = (env.SUPABASE_URL || '').replace(/\/+$/, ''), KEY = env.SUPABASE_SERVICE_KEY || ''
if (!URL0 || !KEY) { console.error('缺少 .env.local 的 SUPABASE_URL / SUPABASE_SERVICE_KEY'); process.exit(1) }
const H = { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' }
async function api(method, p, body, extra) {
    const r = await fetch(URL0 + p, { method, headers: { ...H, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) })
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null } catch (_) { j = t }
    if (!r.ok) throw new Error(`${method} ${p.split('?')[0]} → ${r.status} ${typeof j === 'string' ? j : JSON.stringify(j)}`)
    return j
}
const db = (method, p, body, prefer) => api(method, '/rest/v1/' + p, body, prefer ? { Prefer: prefer } : undefined)
async function allUsers() { const out = []; for (let page = 1; ; page++) { const j = await api('GET', `/auth/v1/admin/users?page=${page}&per_page=1000`); const u = j.users || []; out.push(...u); if (u.length < 1000) return out } }
async function byEmail(email) { const u = (await allUsers()).find((x) => (x.email || '').toLowerCase() === String(email).toLowerCase()); if (!u) throw new Error('找不到這個信箱的帳號（對方要先用 Google 登入過遊戲）：' + email); return u }
const log = (action, target, detail) => db('POST', 'audit_log', { action, target, detail })
async function backup(uid, reason) { const [s] = await db('GET', `saves?user_id=eq.${uid}`); if (s) await db('POST', 'save_backups', { user_id: uid, data: s.data, rev: s.rev, reason }); return s }

const [cmd, a, b] = process.argv.slice(2)
const CMD = {
    async stats() {
        const p = await db('GET', 'profiles?select=role,banned,last_seen'), day = Date.now() - 864e5
        const n = (f) => p.filter(f).length
        console.log({ players: p.length, gm: n((x) => x.role === 'gm'), tester: n((x) => x.role === 'tester'), banned: n((x) => x.banned), active24h: n((x) => Date.parse(x.last_seen) > day) })
    },
    async list() {
        const users = await allUsers(), p = await db('GET', 'profiles?select=*'), s = await db('GET', 'saves?select=user_id,rev,updated_at,name:data->>name,gold:data->>gold,wins:data->>wins')
        const q = (a || '').toLowerCase()
        const rows = p.map((x) => { const u = users.find((y) => y.id === x.id) || {}, v = s.find((y) => y.user_id === x.id) || {}; return { email: u.email, name: v.name, role: x.role, banned: x.banned, gold: v.gold, wins: v.wins, rev: v.rev, last_seen: x.last_seen } })
            .filter((r) => !q || String(r.email).toLowerCase().includes(q) || String(r.name || '').toLowerCase().includes(q))
        console.table(rows)
    },
    async role() {
        if (!['player', 'tester', 'gm'].includes(b)) throw new Error('角色只能是 player / tester / gm')
        const u = await byEmail(a)
        const r = await db('POST', 'profiles?on_conflict=id', { id: u.id, role: b }, 'resolution=merge-duplicates,return=representation')
        await log('set_role', u.id, { to: b }); console.log('OK', a, '→', r[0].role)
    },
    async grant() {
        if (!['player', 'tester', 'gm'].includes(b)) throw new Error('角色只能是 player / tester / gm')
        await db('POST', 'role_grants?on_conflict=email', { email: String(a).toLowerCase(), role: b }, 'resolution=merge-duplicates')
        await log('grant_role', null, { email: String(a).toLowerCase(), to: b }); console.log('OK', a, '第一次登入時會成為', b)
    },
    async ban() {
        const u = await byEmail(a), on = b === 'on'
        await db('PATCH', `profiles?id=eq.${u.id}`, { banned: on }); await log('set_banned', u.id, { banned: on }); console.log('OK', a, on ? '已停權' : '已解除停權')
    },
    async 'save-get'() {
        const u = await byEmail(a), [s] = await db('GET', `saves?user_id=eq.${u.id}`); if (!s) throw new Error('這個帳號還沒有存檔')
        if (b) { fs.writeFileSync(b, JSON.stringify(s.data, null, 2)); console.log('已寫入', b, '（rev', s.rev + '）') } else console.log(JSON.stringify(s.data, null, 2))
    },
    async 'save-put'() {
        const u = await byEmail(a), data = JSON.parse(fs.readFileSync(b, 'utf8'))
        if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.gold !== 'number') throw new Error('檔案不是有效的存檔')
        const old = await backup(u.id, 'admin')
        await db('POST', 'saves?on_conflict=user_id', { user_id: u.id, data, rev: (old ? old.rev : 0) + 1, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates')
        await log('save_put', u.id, { rev: (old ? old.rev : 0) + 1 }); console.log('OK 已覆蓋存檔（對方線上的話，下一次存檔會自動同步成這一份）')
    },
    // 唯讀：找出存檔裡目前還沒開放品質的裝備（src/loot.js 的 CFG.qmax 以上，例如金裝），列出在哪個帳號、哪一格
    async 'q-check'() {
        globalThis.window = globalThis; await import('../src/loot.js'); const L = globalThis.OL_LOOT, qmax = L.CFG.qmax
        const users = await allUsers(), saves = await db('GET', 'saves?select=user_id,data'), rows = []
        const walk = (v, p, uid) => { if (!v || typeof v !== 'object') return; if (typeof v.k === 'string' && L.GEAR[v.k] && L.GEAR[v.k].q > qmax) rows.push({ email: (users.find((u) => u.id === uid) || {}).email, name: '', where: p, item: L.GEAR[v.k].name, k: v.k }); for (const [k, x] of Object.entries(v)) if (k !== 'k') walk(x, p ? p + '.' + k : k, uid) }
        for (const s of saves) { const n = rows.length; walk(s.data, '', s.user_id); for (let i = n; i < rows.length; i++) rows[i].name = s.data && s.data.name }
        console.log(`開放到品質 ${qmax}；檢查 ${saves.length} 份存檔，找到 ${rows.length} 件超出的裝備`); if (rows.length) console.table(rows)
    },
    async backups() { const u = await byEmail(a); console.table(await db('GET', `save_backups?user_id=eq.${u.id}&select=id,rev,reason,created_at,gold:data->>gold,name:data->>name&order=created_at.desc`)) },
    async restore() {
        const u = await byEmail(a), [bk] = await db('GET', `save_backups?id=eq.${Number(b)}&user_id=eq.${u.id}`); if (!bk) throw new Error('找不到這份備份')
        const old = await backup(u.id, 'before-restore')
        await db('POST', 'saves?on_conflict=user_id', { user_id: u.id, data: bk.data, rev: (old ? old.rev : 0) + 1, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates')
        await log('restore', u.id, { backup: bk.id }); console.log('OK 已還原備份', bk.id)
    }
}
if (!CMD[cmd]) { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(4, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(cmd ? 1 : 0) }
CMD[cmd]().catch((e) => { console.error(e.message); process.exit(1) })
