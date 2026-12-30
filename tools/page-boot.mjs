// 測試共用：PGlite 記憶體資料庫＋本機伺服器＋無頭瀏覽器，建立一個本機訪客並進城。只連 localhost，外部連線全部擋掉。
//   const { c, until, kill } = await boot({ port: 位移, files: { 'game.js': 要換成的檔案 } })　　（ports: { db, web, cdp } 可以直接指定埠）
//   環境變數 OL_WEB、OL_CDP：不改測試程式就換掉網頁與除錯埠（資料庫埠仍是 54371＋位移）
//   ports：{ db, web, cdp } 直接指定埠（平行開發線各用自己的範圍）；mq：本機中繼的埠，給了就把大廳連線接到那裡，沒給就擋掉（頁面的 WebSocket 不受 Fetch 攔截，以前會真的去連線上的中繼）
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate } from './cdp.mjs'
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SLOW = Math.max(1, +process.env.BOOT_SLOW || 1) // 電腦很忙時把等待與時限放大（例如 BOOT_SLOW=4），不影響檢查內容
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const envPorts = () => { const a = (process.env.OL_PORTS || '').split(',').map(Number); return a.length === 3 && a.every((n) => n > 1023) ? { db: a[0], web: a[1], cdp: a[2] } : null } // OL_PORTS=資料庫,網頁,瀏覽器：現有的測試不必改參數也能換埠
export async function boot({ port: O = 0, files = {}, cls = 'knight', limit = 100000, touch = false, share = null, name = '巡路人甲', conf = (s) => s, ports = envPorts(), mq = 0, w = 1100, h = 700, wait = 25000, before = null, stay = false, signIn = 'window.OLAccount.signInGuest()' } = {}) { // ports：直接指定 { db, web, cdp }；before：開頁面之前的準備（收到後台的埠）；wait：每次等待的上限（毫秒）；signIn：登入的方式（預設訪客）；share：和另一個 boot 的位移共用資料庫與伺服器（第二位玩家）
    const D = share == null ? O : share, E = process.env, P = ports || { db: 54371 + D, web: +E.OL_WEB || 5321 + D, cdp: E.OL_CDP ? +E.OL_CDP + O - D : 9381 + O }, kids = []
    process.on('exit', () => kill()) // 測試中途結束也不留下瀏覽器與伺服器
    const kill = () => { clearTimeout(guard); for (const k of kids) try { k.kill() } catch (_) {} }
    const guard = setTimeout(() => { console.error('逾時'); kill(); process.exit(2) }, limit * SLOW)
    const node = (a) => kids.push(spawn(process.execPath, a, { cwd: ROOT, stdio: 'ignore' }))
    const up = async (u) => { for (let i = 0; i < 400; i++) { try { await fetch(u); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時 ' + u) }
    try {
        if (share == null) { node(['tools/pg-mock.mjs', String(P.db)]); node(['server.mjs', String(P.web)]) }
        await up(`http://localhost:${P.db}/__state`); await up(`http://localhost:${P.web}/index.html`); if (before) await before(P.db)
        for (let i = 0; i < 300 && !(await new Promise((r) => { const t = net.createServer(); t.once('error', () => r(false)); t.listen(P.cdp, '127.0.0.1', () => t.close(() => r(true))) })); i++) await sleep(200) // 上一輪的瀏覽器還沒完全關掉：等它放開除錯埠，不然新的會改聽別的位址、連不到
        kids.push(await launch({ port: P.cdp, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olarmor-')), w, h }))
        const c = await connect(P.cdp)
        const cfg = conf(fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8')).replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
        const js = (b) => ({ responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(b).toString('base64') })
        c.on('Fetch.requestPaused', (e) => {
            const u = new URL(e.request.url), id = { requestId: e.requestId }
            const q = /\/src\/config\.js$/.test(u.pathname) ? c.send('Fetch.fulfillRequest', { ...id, ...js(cfg) }) : files[path.basename(u.pathname)] && u.pathname.startsWith('/src/') ? c.send('Fetch.fulfillRequest', { ...id, ...js(fs.readFileSync(files[path.basename(u.pathname)])) })
                : u.hostname !== 'localhost' ? c.send('Fetch.failRequest', { ...id, errorReason: 'BlockedByClient' }) : c.send('Fetch.continueRequest', id)
            q.catch(() => {})
        })
        await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
        await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super(${mq ? `'ws://127.0.0.1:${mq}/mqtt'` : `/^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)[:/]/.test(u) ? u : 'ws://127.0.0.1:9/'`}, p) } } }` })
        if (touch) await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: true }) // w／h 只是視窗大小，扣掉外框後不是手機尺寸：觸控模式用模擬的，畫面剛好是 w×h
        if (touch) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) // 要在載入前打開：遊戲載入時就決定是不是觸控裝置
        const until = async (x, ms = wait) => { const t = Date.now() + ms * SLOW; while (Date.now() < t) { if (await evaluate(c, x).catch(() => false)) return; await sleep(250) } throw new Error('等不到：' + x + '　目前 ' + await evaluate(c, 'window.__game && window.__game.gstate').catch(() => '?')) }
        await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await until(`window.OL_CONFIG && window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1500)
        if (await evaluate(c, 'window.OL_CONFIG.supabaseUrl') !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
        if (stay) return { c, until, kill } // 停在登入畫面，登入由測試自己來
        await evaluate(c, signIn); await until(`window.__game.gstate === 'create'`)
        await evaluate(c, `(async () => { const g = window.__game; g.crPick('${cls}'); const i = document.querySelector('#crName'); i.value = '${name}'; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 1500)); const b = document.querySelector('#crGo, #crOk, #crStart'); if (b) b.click(); return 1 })()`)
        await until(`window.__game.gstate === 'town'`); await sleep(2500)
        return { c, until, kill }
    } catch (e) { kill(); throw e }
}
