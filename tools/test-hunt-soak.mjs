// 自動狩獵：記憶體與長時間掛機測試（本機、無頭 Chrome；不連任何正式環境）。
//   node tools/test-hunt-soak.mjs --mode leak --runs 20            加速連跑，每場後強制回收並量記憶體；--prof 另外列出「還活著的配置」來源
//   node tools/test-hunt-soak.mjs --mode soak --minutes 60         真實時間掛機（一場約 5～6 分鐘），每場記錄戰鬥、結算、資源與記憶體
//   node tools/test-hunt-soak.mjs --mode reload --quota           戰鬥中重新整理頁面，看回來後的狀態與額度
//   其他：--quota（不開不限時，用每日免費 60 分鐘）、--net（soak 時每隔幾場模擬斷線 20 秒）、--cls knight、--st atk、--nogear（不給測試裝備）
// 做法：tools/pg-mock.mjs（PGlite 跑正式的 schema.sql）＋server.mjs＋tools/cdp.mjs，頁面裡載入 tools/sim-hunt-live.js 跑完整流程。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHROME, connect, evaluate } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }, has = (k) => argv.includes('--' + k)
const MODE = opt('mode', 'leak'), RUNS = +opt('runs', 20), MINUTES = +opt('minutes', 30), PROF = has('prof'), NET = has('net')
const PORTS = { db: +opt('db-port', 54431), web: +opt('web-port', 5391), cdp: +opt('cdp-port', 9391) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = []
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
function node(args, env = {}) { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' }); kids.push(p); return p }
async function waitHttp(url, ms = 20000) { const t = Date.now() + ms; while (Date.now() < t) { try { await fetch(url); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時：' + url) }
const SQL = (q) => fetch(`http://localhost:${PORTS.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
async function until(c, expr, ms = 20000) { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }
const mb = (n) => Math.round(n / 104857.6) / 10

async function boot() {
    node(['tools/pg-mock.mjs', String(PORTS.db)], { MOCK_EMAIL: 'hunt-soak@example.test' }); node(['server.mjs', String(PORTS.web)])
    await waitHttp(`http://localhost:${PORTS.db}/__state`); await waitHttp(`http://localhost:${PORTS.web}/index.html`)
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'olsoak-'))
    kids.push(spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORTS.cdp}`, `--user-data-dir=${profile}`, '--window-size=1280,720', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', '--hide-scrollbars', '--mute-audio', '--no-first-run',
        '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' }))
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORTS.cdp}/json/version`); break } catch (_) { await sleep(250) } }
    const c = await connect(PORTS.cdp)
    const cfg = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${PORTS.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(PORTS.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') }).catch(() => { })
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { }) // 絕不連到外面（正式後端、MQTT、語音）
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => { })
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Network.enable'); await c.send('Performance.enable'); await c.send('HeapProfiler.enable')
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.navigate', { url: `http://localhost:${PORTS.web}/` }); await Promise.race([d, sleep(20000)]); await sleep(1500)
    if ((await evaluate(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${PORTS.db}`) throw new Error('隔離檢查失敗：頁面沒有指向本機後台')
    await evaluate(c, 'window.OLAccount.signInGuest()')
    if (!(await until(c, `window.__game.gstate === 'create'`, 30000))) throw new Error('沒有進到建立角色')
    await evaluate(c, `(async () => { const g = window.__game; g.crPick(${JSON.stringify(opt('cls', 'knight'))}); const i = document.querySelector('#crName'); i.value = '巡路人甲'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return true })()`)
    if (!(await until(c, `window.__game.gstate === 'town'`, 30000))) throw new Error('建立角色後沒有進城')
    await evaluate(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await sleep(4000)
    // 還沒通關過：用戶端不讓開始（伺服器的同一項檢查在 tools/test-hunt.mjs）
    await SQL(`update public.profiles set role = 'tester' where id is not null`); await SQL(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'hunt'`)
    const pre = await evaluate(c, `(async () => { const g = window.__game, H = g.HUNT; await H.sync(true); await H.start(); const on = H.HN.on; const r = await window.OLAccount.rpc('hunt_run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }); return { on, view: !!(H.HN.view && H.HN.view.on), srv: r && r.reason } })()`)
    say('沒通關過就開始：', JSON.stringify(pre), pre.on === false && pre.view && pre.srv === 'hunt_clear' ? '✓ 用戶端與伺服器都擋下' : '✗')
    if (!(pre.on === false && pre.view && pre.srv === 'hunt_clear')) throw new Error('通關限制沒有生效')
    await evaluate(c, `(async () => { await import('/tools/sim-hunt-live.js'); await huntLive.setup({ card: ${!has('quota')} }); return 1 })()`) // --quota：不開不限時，用每日免費額度（驗證額度用完會停）
    return c
}
async function mem(c) {
    await c.send('HeapProfiler.collectGarbage'); await sleep(150); await c.send('HeapProfiler.collectGarbage')
    const h = await c.send('Runtime.getHeapUsage'), m = Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]))
    return { used: mb(h.usedSize), total: mb(h.totalSize), nodes: m.Nodes, lis: m.JSEventListeners, docs: m.Documents }
}
function profTop(prof, n = 30) {
    const agg = new Map(); let total = 0
    const walk = (nd, stack) => {
        const f = nd.callFrame, here = (f.functionName || '(anonymous)') + ' ' + (f.url || '').split('/').pop().split('?')[0] + ':' + (f.lineNumber + 1)
        if (nd.selfSize) { total += nd.selfSize; const k = here + '  ←  ' + stack.slice(-3).reverse().join(' ← '); agg.set(k, (agg.get(k) || 0) + nd.selfSize) }
        for (const ch of nd.children || []) walk(ch, stack.concat(here))
    }
    walk(prof.head, [])
    return { total: mb(total), top: [...agg].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => mb(v) + ' MB  ' + k) }
}
const page = (c, js) => evaluate(c, js)
const oneRun = (c, fast) => page(c, `(async () => { const L = await huntLive.run({ runs: 1, fast: ${fast}, press: false, gear: ${!has('nogear')}, cfg: { st: ${JSON.stringify(opt('st', 'atk'))} } }); const r = L.rows[0] || {}, g = window.__game, s = g.save; return { ...r, errs: L.errs.splice(0), gold: s.gold, pots: (s.bag || []).filter((o) => o && /^pot_/.test(o.k)).map((o) => o.k.slice(4) + (o.n || 1)).join(' '), bag: (s.bag || []).filter(Boolean).length, lv: s.job && s.job[g.myRunCls ? g.myRunCls() : 'knight'] && s.job[g.myRunCls ? g.myRunCls() : 'knight'].lv, used: L.view && L.view.used, hruns: L.view && L.view.runs, end: L.end } })()`)

let c
try {
    c = await boot(); say('準備完成：', MODE, MODE === 'leak' ? RUNS + ' 場' : MINUTES + ' 分鐘')
    if (MODE === 'reload') { // 戰鬥中重新整理（當機、誤關分頁）：回來後上一場要被補結算或作廢、自動狩獵不會自己重開、額度照實際經過時間計
        await page(c, `(async () => { const g = window.__game; g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', runs: 0, min: 0, pot: false, nf: false }); g.HUNT.start(); return 1 })()`)
        if (!(await until(c, `window.__game.state === 'play' && !!window.__game.G.run.id`, 30000))) throw new Error('沒有開場')
        await sleep(45000)
        const before = await page(c, `(() => { const g = window.__game; return { t: Math.round(g.G.t), kills: g.G.kills, on: g.HUNT.HN.on } })()`)
        const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
        await until(c, `window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(1000)
        await page(c, `(async () => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); return 1 })()`); await until(c, `window.__game.gstate === 'town'`, 20000); await sleep(8000)
        const after = await page(c, `(() => { const g = window.__game, H = g.HUNT.HN; return { state: g.state, on: H.on, view: H.view && { used: H.view.used_s, left: H.view.left_s }, notes: [...document.querySelectorAll('#clog div, #chatLog div')].slice(-3).map((e) => e.textContent.slice(0, 50)) } })()`)
        const db = (await SQL(`select (select count(*) from public.runs) runs, (select count(*) from public.runs where settled_at is null) open, (select coalesce(sum(used_s), 0) from public.hunt_day) used, (select count(*) from public.hunt_runs where secs is null) unreported`).catch((e) => [{ err: String(e) }]))[0]
        say('重新整理前', JSON.stringify(before)); say('重新整理後', JSON.stringify(after)); say('資料庫', JSON.stringify(db))
        say(after.state === 'town' && after.on === false ? '✓ 回到城鎮、自動狩獵沒有自己重開' : '✗ 狀態不對')
        throw { done: true }
    }
    const rows = [], t0 = Date.now(); let profOn = false
    say('開始前', JSON.stringify(await mem(c)))
    for (let i = 0; MODE === 'leak' ? i < RUNS : Date.now() - t0 < MINUTES * 60000; i++) {
        if (PROF && i === 2 && !profOn) { await c.send('HeapProfiler.startSampling', { samplingInterval: 8192 }); profOn = true }
        let netT = null
        if (NET && MODE === 'soak' && i % 3 === 1) netT = setTimeout(async () => { say('　模擬斷線 20 秒'); await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }); await sleep(20000); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); say('　網路恢復') }, i % 2 ? 60000 : 315000) // 輪流在戰鬥中段／接近結算時斷線
        const r = await oneRun(c, MODE === 'leak'); if (netT) clearTimeout(netT)
        const m = await mem(c), db = (await SQL(`select (select count(*) from public.runs) runs, (select count(*) from public.runs where settled_at is null) open, (select count(*) from public.hunt_runs) hruns, (select coalesce(sum(used_s), 0) from public.hunt_day) used`))[0]
        const row = { i: i + 1, res: r.r || (r.won ? '通關' : r.dead ? '倒下' : '未完'), t: r.t, wall: r.wall, ...m, gold: r.gold, bag: r.bag, pots: r.pots, lv: r.lv, used_s: r.used, on: r.on, why: r.why, db, errs: r.errs }; rows.push(row)
        say(JSON.stringify(row))
        if (!r.on) { say('自動狩獵停止：', r.why, JSON.stringify(r.end)); break }
    }
    if (profOn) { await c.send('HeapProfiler.collectGarbage'); const p = profTop((await c.send('HeapProfiler.getSamplingProfile')).profile); say('還活著的配置（取樣）合計', p.total, 'MB'); for (const l of p.top) console.log('  ' + l) }
    const ok = rows.filter((r) => r.used), a = ok[Math.min(2, ok.length - 1)], b = ok[ok.length - 1]
    if (a && b && b.i > a.i) say(`記憶體：第 ${a.i} 場後 ${a.used} MB → 第 ${b.i} 場後 ${b.used} MB，每場 ${Math.round((b.used - a.used) / (b.i - a.i) * 100) / 100} MB；畫面元素 ${a.nodes} → ${b.nodes}；事件監聽 ${a.lis} → ${b.lis}`)
    say('錯誤：', rows.reduce((n, r) => n + (r.errs || []).length, 0), '；通關', rows.filter((r) => r.res === '通關').length, '／', rows.length, '；耗時', Math.round((Date.now() - t0) / 60000), '分鐘')
} catch (e) { if (!(e && e.done)) { console.error('失敗：', e.stack || e); process.exitCode = 1 } } finally {
    try { c && c.close() } catch (_) { }
    for (const k of kids) try { k.kill() } catch (_) { }
}
