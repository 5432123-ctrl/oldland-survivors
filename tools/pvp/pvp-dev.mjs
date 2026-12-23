// 競技場的本機整合環境（只給開發用，不會部署）：測試後台（PGlite，真的 SQL）＋本機中繼＋競技場驗證服務＋遊戲網頁。
//   node tools/pvp/pvp-dev.mjs [--web 5395] [--pg 54561] [--mq 18895]
//   開 http://localhost:5395/beta/ →「Google 登入」（本機後台直接登入 tester@example.com）→ 建角色 → 進村莊
//   GET /__pvp/seed?n=30[&me=5&cls=asura]   把登入的帳號設成測試玩家，放 n 個各職業・各裝備階層的對手進排行榜；me＝把自己的裝備與技能換成第幾階（cls＝職業）
//   GET /__pvp/sql?q=…   查本機資料庫　GET /__pvp/log   看服務的輸出　GET /__pvp/week   把本週當成已經結束（演練每週結算）
// 遊戲的 src/config.js 在這裡被換成本機版（指向本機後台與本機中繼），倉庫裡的檔案不動。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { TIERS, buildFor } from '../sim-pvp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] }
const WEB = +arg('web', 5395), PG = +arg('pg', 54561), MQ = +arg('mq', 18895)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), LOG = []
const log = (...a) => { const s = a.join(' '); LOG.push(new Date().toISOString().slice(11, 19) + ' ' + s); if (LOG.length > 400) LOG.shift(); console.log(s) }
const kids = []
function sp(args, name, env) {
    const c = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...(env || {}) } }); kids.push(c)
    const out = (b) => { for (const l of String(b).split('\n')) if (l.trim()) log(`[${name}] ${l.trim()}`) }
    c.stdout.on('data', out); c.stderr.on('data', out); c.on('exit', (code) => log(`[${name}] exit ${code}`)); return c
}
const stop = () => { for (const c of kids) try { c.kill() } catch (e) { } }
process.on('exit', stop); process.on('SIGINT', () => { stop(); process.exit(0) }); process.on('SIGTERM', () => { stop(); process.exit(0) })
const sql = async (q) => { const r = await fetch(`http://127.0.0.1:${PG}/__sql`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) }); const t = await r.text(); let o; try { o = JSON.parse(t) } catch (e) { throw new Error(t) } if (!Array.isArray(o)) throw new Error(o.message || t); return o }
const lit = (o) => "'" + JSON.stringify(o).replace(/'/g, "''") + "'::jsonb"

sp(['tools/pg-mock.mjs', String(PG)], 'pg'); sp(['tools/raid-lag/broker.mjs', String(MQ)], 'mq')
for (let i = 0; i < 300; i++) { try { await sql('select 1'); await fetch(`http://127.0.0.1:${MQ}/stats`); break } catch (e) { await sleep(300) } }
const KEY = 'olp_' + crypto.randomBytes(32).toString('base64url')
await sql(`insert into public.pvp_keys (label, hash, env) values ('dev', decode('${crypto.createHash('sha256').update(KEY).digest('hex')}', 'hex'), 'beta')`)
sp(['tools/pvp/pvp-server.mjs', '--db', `http://127.0.0.1:${PG}`, '--anon', 'mock', '--idle', '1500', '--busy', '400'], 'svc', { PVP_KEY: KEY })

const saveOf = (cls, T, i) => { const b = buildFor(cls, T, i), eq = {}, job = {}; let u = 1; for (const s in b.eq) eq[s] = { k: b.eq[s][0], e: b.eq[s][1], u: 'd' + (u++) }; for (const k in b.job) job[k] = { lv: b.job[k].lv, xp: 0, n: b.job[k].n, load: b.job[k].load, rs: 0 }; return { cls, eq, job } }
const NAMES = ['赤焰', '霜月', '雷鳴', '夜鴉', '白虎', '青嵐', '鐵心', '流星', '孤狼', '紫電', '蒼穹', '烈陽', '玄武', '銀翼', '鬼刃', '風語', '星塵', '龍吟', '寒梅', '破曉']
async function seed(q) {
    await fetch(`http://127.0.0.1:${PG}/__role?email=tester@example.com&role=tester`).catch(() => { })
    const u = await sql(`select u.id from auth.users u where u.email = 'tester@example.com'`); if (!u.length) return { ok: false, why: '先在遊戲裡登入（Google 登入）並建立角色' }
    const n = Math.min(300, Math.max(1, +q.get('n') || 30)), P = globalThis.OL_PVP
    await sql(`update public.game_config set v = jsonb_set(v, '{on,beta}', '"tester"') where k in ('pvp', 'titles')`)
    const base = (await sql(`select coalesce(max(rk), 0) as m from public.pvp_ladder where env = 'beta'`))[0].m | 0
    for (let i = 0; i < n; i++) {
        const cls = P.CLSK[(i * 7 + 3) % 13], adv = P.bcOf(cls) !== cls, t = Math.max(adv ? 3 : 1, Math.min(adv ? 6 : 3, 6 - Math.floor(i / Math.max(1, n / 6))))
        const id = (await sql(`insert into auth.users (email, is_anonymous) values ('', true) returning id`))[0].id, name = NAMES[i % NAMES.length] + (i >= NAMES.length ? Math.floor(i / NAMES.length) + 1 : '') + '・' + String(base + i + 1)
        await sql(`insert into public.profiles (id, name, role) values ('${id}', '${name}', 'tester') on conflict (id) do update set name = excluded.name, role = 'tester'`)
        await sql(`insert into public.saves (user_id, data) values ('${id}', ${lit({ ep: 1, gold: 0, dia: 0, bag: [], box: [], wh: [], uid: 100, ...saveOf(cls, TIERS[t - 1], i) })}) on conflict (user_id) do nothing`)
        await sql(`insert into public.pvp_ladder (env, user_id, rk, best) values ('beta', '${id}', ${base + i + 1}, ${base + i + 1})`)
    }
    if (q.get('me')) { const T = TIERS[Math.min(6, Math.max(1, +q.get('me'))) - 1], cls = P.CLS[q.get('cls')] ? q.get('cls') : 'knight'; await sql(`update public.saves set data = data || ${lit(saveOf(cls, T, 0))} where user_id = '${u[0].id}'`) }
    log('[dev] seeded', n); return { ok: true, n, note: '已經在排行榜上的自己不會被移動；還沒加入的話，打開競技場就會排在最後一名。重新整理遊戲以讀取新的存檔。' }
}
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' }
const CFG = `window.OL_CONFIG = { supabaseUrl: 'http://localhost:${PG}', supabaseKey: 'mock', accountsPublic: true, epoch: 2, env: 'internal', lobby: 'town1', label: '本機', beta: true, mqtt: '', mqttOn: '' }
;(function () { const WS = window.WebSocket; window.WebSocket = function (u, p) { if (/emqx|hivemq|mqtt\\.oldland/.test(u)) u = 'ws://localhost:${MQ}/mqtt?inst=web'; return p ? new WS(u, p) : new WS(u) }; window.WebSocket.prototype = WS.prototype; for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = WS[k] })()`
http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname)
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    try {
        if (p === '/__pvp/seed') return json(await seed(u.searchParams))
        if (p === '/__pvp/sql') return json(await sql(u.searchParams.get('q')))
        if (p === '/__pvp/week') { await sql(`delete from public.pvp_weeks where env = 'beta' and wk >= public._raid_wk() - 7`); const r = await sql(`select public._pvp_week_settle('beta', public._raid_wk()) as r`); return json(r) }
        if (p === '/__pvp/log') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(LOG.slice(-(+u.searchParams.get('n') || 60)).join('\n')) }
    } catch (e) { return json({ ok: false, why: e.message }) }
    if (p.endsWith('/')) p += 'index.html'
    const beta = p.startsWith('/beta/'); if (beta) p = p.slice(5)
    if (p === '/src/config.js') { res.writeHead(200, { 'Content-Type': T['.js'], 'Cache-Control': 'no-store' }); return res.end(CFG) }
    const file = path.join(ROOT, p)
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('404') }
    const h = { 'Content-Type': T[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }
    if (beta && p === '/index.html') { res.writeHead(200, h); return res.end(fs.readFileSync(file, 'utf8').replace('<head>', '<head><base href="../">')) }
    const st = fs.statSync(file)
    if (req.headers.range) { const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range), a = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : st.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${e}/${st.size}`, 'Content-Length': e - a + 1, 'Accept-Ranges': 'bytes' }); return fs.createReadStream(file, { start: a, end: e }).pipe(res) }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(file).pipe(res)
}).listen(WEB, '127.0.0.1', () => log('ready: http://localhost:' + WEB + '/beta/'))
