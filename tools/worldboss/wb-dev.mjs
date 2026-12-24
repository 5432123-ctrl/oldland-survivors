// 世界 BOSS 的本機整合環境（只給開發用，不會部署）：一個指令把「測試後台（PGlite，真的 SQL）＋本機中繼＋世界 BOSS 服務＋遊戲網頁」串起來。
//   node tools/worldboss/wb-dev.mjs [--web 5391] [--pg 54551] [--mq 18893] [--perhp 189200]
//   開 http://localhost:5391/beta/ → 「Google 登入」（本機後台直接登入 tester@example.com）→ 建角色 → 進村莊
//   GET /__wb/go?in=20&gather=40&bots=49&dps=290[&wave=120&rest=30]   （wave／rest：討伐與休息秒數，快速演練輪次）把登入的帳號設成測試玩家、排一場測試場，裂隙打開後放 N 個機器人進場
//     &hp12=600000（12 人基準生命，調小可以很快進第三階段）&v2={"clash":{"first":4,"cd":30}}（覆寫 v2 的數值）&tap=0（機器人每秒點幾下；0＝看龍焰對抗失敗）&die=0（機器人不會隨機倒地）
//   GET /__wb/sql?q=…   查本機資料庫　GET /__wb/log   看服務與機器人的輸出
// 遊戲的 src/config.js 在這裡被換成本機版（指向本機後台，並把大廳中繼的連線改到本機中繼），倉庫裡的檔案不動。
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] }
const WEB = +arg('web', 5391), PG = +arg('pg', 54551), MQ = +arg('mq', 18893), PERHP = arg('perhp', '')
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

sp(['tools/pg-mock.mjs', String(PG)], 'pg'); sp(['tools/raid-lag/broker.mjs', String(MQ)], 'mq')
for (let i = 0; i < 200; i++) { try { await sql('select 1'); await fetch(`http://127.0.0.1:${MQ}/stats`); break } catch (e) { await sleep(300) } }
const KEY = 'olw_' + crypto.randomBytes(32).toString('base64url')
await sql(`insert into public.wb_keys (label, hash, env) values ('dev', decode('${crypto.createHash('sha256').update(KEY).digest('hex')}', 'hex'), 'beta')`)
await sql(`update public.game_config set v = v - 'need' where k = 'wb'`) // 本機：不檢查通關條件
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'wbdev-'))
const svcUp = () => sp(['tools/worldboss/wb-server.mjs', '--mqtt', `ws://127.0.0.1:${MQ}`, '--base', 'oldland-survivors/v1/dev', '--db', `http://127.0.0.1:${PG}`, '--anon', 'mock', '--env', 'beta', '--state', STATE, ...(PERHP ? ['--perhp', PERHP] : [])], 'svc', { WB_KEY: KEY })
let SVC = svcUp()

const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ogg': 'audio/ogg', '.woff2': 'font/woff2' }
const CFG = `window.OL_CONFIG = { supabaseUrl: 'http://localhost:${PG}', supabaseKey: 'mock', accountsPublic: true, epoch: 2, env: 'internal', lobby: 'town1', label: '本機', beta: true, mqtt: '', mqttOn: '' }
;(function () { const WS = window.WebSocket; window.WebSocket = function (u, p) { if (/emqx|hivemq|mqtt\\.oldland/.test(u)) u = 'ws://localhost:${MQ}/mqtt?inst=web'; return p ? new WS(u, p) : new WS(u) }; window.WebSocket.prototype = WS.prototype; for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) window.WebSocket[k] = WS[k] })()`
let botProc = null; const BOT = {} // 機器人帳號（位置 → 帳號），每一場重複使用
async function go(q) {
    const out = {}
    await fetch(`http://127.0.0.1:${PG}/__role?email=tester@example.com&role=tester`).catch(() => { })
    const u = await sql(`select u.id from auth.users u where u.email = 'tester@example.com'`); if (!u.length) return { ok: false, why: '先在遊戲裡登入（Google 登入）並建立角色' }
    const uid = u[0].id, tin = Math.max(20, +q.get('in') || 20), gather = Math.max(10, +q.get('gather') || 40), bots = Math.min(49, Math.max(0, +(q.get('bots') ?? 49))), dps = +q.get('dps') || 290
    await sql(`update public.wb_events set state = 'void' where state in ('sched', 'open', 'run')`)
    const c = (await sql(`select v from public.game_config where k = 'wb'`))[0].v
    if (q.get('boss') === 'xmas') { // 聖誕節限定的黑化聖誕老人：/__wb/go?boss=xmas&in=20&gather=30&bots=24[&intro=25&limit=900&xperhp=…&xbotdps=…]　同伴由服務自己扮演（會敲鐘、解凍），不另外開機器人
        const nb = Math.min(45, Math.max(0, +(q.get('bots') ?? 24))), cfg = { ...(c.sim || {}), gather, intro: +(q.get('intro') || 25), limit: +(q.get('limit') || 900), late: 600, boss: 'xmas', ...(nb ? { bots: nb } : {}), ...(q.get('xperhp') ? { xPerHp: +q.get('xperhp') } : {}), ...(q.get('xbotdps') ? { xBotDps: +q.get('xbotdps') } : {}) }
        const ev = (await sql(`insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + interval '${tin} seconds', '${JSON.stringify(cfg)}'::jsonb, '${uid}') returning id`))[0].id
        if (botProc) { try { botProc.kill() } catch (e) { } botProc = null }
        log('[dev] xmas event', ev, 'in', tin, 'gather', gather, 'bots', nb); return { ok: true, ev, boss: 'xmas' }
    }
    const ev = (await sql(`insert into public.wb_events (env, kind, t0, cfg, by) values ('beta', 'test', now() + interval '${tin} seconds', '${JSON.stringify({ ...(c.sim || {}), ...(c.sim2 || {}), gather, ...(q.get('wave') || q.get('v2') ? { v2: { ...(q.get('wave') ? { wave: +q.get('wave'), rest: +(q.get('rest') || 30) } : {}), ...(q.get('v2') ? JSON.parse(q.get('v2')) : {}) } } : {}), ...(q.get('hp12') ? { testHp12: +q.get('hp12') } : {}), ...(q.get('limit') ? { limit: +q.get('limit') } : {}), ...(q.get('intro') ? { intro: +q.get('intro') } : {}), ...(q.get('perhp') ? { perHp: +q.get('perhp') } : {}) })}'::jsonb, '${uid}') returning id`))[0].id
    out.ev = ev; out.ok = true; log('[dev] event', ev, 'in', tin, 'gather', gather, 'bots', bots)
    if (botProc) { try { botProc.kill() } catch (e) { } botProc = null }
    if (bots > 0) {
        ;(async () => {
            let secret = ''
            for (let i = 0; i < 600 && !secret; i++) { await sleep(500); const r = await sql(`select secret from public.wb_events where id = '${ev}' and state in ('open', 'run')`); if (r.length) secret = r[0].secret }
            if (!secret) { return log('[dev] 場次沒有打開（服務沒有在跑？）') }
            const CLS = ['knight', 'mage', 'archer', 'samurai', 'paladin', 'darkknight', 'archmage', 'warlock', 'sharpshooter', 'kensei'], map = {}
            for (let i = 0; i < bots; i++) {
                const slot = 50 - bots + i, id = BOT[slot] || (BOT[slot] = (await sql(`insert into auth.users (email, is_anonymous) values ('', true) returning id`))[0].id)
                await sql(`insert into public.profiles (id, name) values ('${id}', '勇者${String(slot).padStart(2, '0')}') on conflict (id) do nothing`)
                await sql(`insert into public.wb_joins (ev, user_id, slot, name, cls, skin, sg) values ('${ev}', '${id}', ${slot}, '勇者${String(slot).padStart(2, '0')}', '${CLS[i % CLS.length]}', '', 0)`)
                map[slot] = id
            }
            const f = path.join(os.tmpdir(), 'oldland-wb-dev-bots-' + ev.slice(0, 8) + '.json'); fs.writeFileSync(f, JSON.stringify(map))
            const b = sp(['tools/worldboss/wb-bots.mjs', String(bots), '--mqtt', `ws://127.0.0.1:${MQ}`, '--base', 'oldland-survivors/v1/dev', '--secret', secret, '--dps', String(dps), '--tap', q.get('tap') || '2.3', '--die', q.get('die') || '1', '--from', String(50 - bots), '--uids', f], 'bots')
            botProc = b
        })().catch((e) => { log('[dev] bots', e.message) })
    }
    return out
}
http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname)
    const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
    try {
        if (p === '/__wb/go') return json(await go(u.searchParams))
        if (p === '/__wb/kill') { SVC.kill('SIGKILL'); await sleep(+u.searchParams.get('down') || 6000); SVC = svcUp(); return json({ ok: true }) } // 模擬服務當掉：強制結束、幾秒後重啟（應該接回同一場）
        if (p === '/__wb/sql') return json(await sql(u.searchParams.get('q')))
        if (p === '/__wb/log') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(LOG.slice(-(+u.searchParams.get('n') || 60)).join('\n')) }
    } catch (e) { return json({ ok: false, why: e.message }) }
    if (p.endsWith('/')) p += 'index.html'
    const beta = p.startsWith('/beta/'); if (beta) p = p.slice(5) // /beta/ = 同一份程式（頁面加 <base href="../">，和 tools/beta.mjs 做出來的一樣）
    if (p === '/src/config.js') { res.writeHead(200, { 'Content-Type': T['.js'], 'Cache-Control': 'no-store' }); return res.end(CFG) }
    const file = path.join(ROOT, p)
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('404') }
    const h = { 'Content-Type': T[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }
    if (beta && p === '/index.html') { res.writeHead(200, h); return res.end(fs.readFileSync(file, 'utf8').replace('<head>', '<head><base href="../">')) }
    const st = fs.statSync(file)
    if (req.headers.range) { const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range), a = m[1] ? +m[1] : 0, e = m[2] ? +m[2] : st.size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${a}-${e}/${st.size}`, 'Content-Length': e - a + 1, 'Accept-Ranges': 'bytes' }); return fs.createReadStream(file, { start: a, end: e }).pipe(res) }
    res.writeHead(200, { ...h, 'Content-Length': st.size }); fs.createReadStream(file).pipe(res)
}).listen(WEB, '127.0.0.1', () => log('ready: http://localhost:' + WEB + '/beta/'))
