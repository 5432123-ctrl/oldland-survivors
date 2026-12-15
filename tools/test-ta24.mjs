// T-A24 回歸測試：回城後的補領（run_claim）不可以結束剛開的新場次。
// 在隔離環境（PGlite 記憶體資料庫＋本機伺服器＋無頭瀏覽器）用真的用戶端跑：
//   node tools/test-ta24.mjs            → 測 beta/src/game.js（修正版）
//   node tools/test-ta24.mjs --orig     → 測 src/game.js（目前正式版），預期重現問題
// 只連 localhost；帳號都是本機記憶體資料庫裡的訪客，結束就消失。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const ORIG = argv.includes('--orig')
const ONLY = opt('only', '')
const PORTS = { db: +opt('db-port', 54369), web: +opt('web-port', 5319), cdp: +opt('cdp-port', 9379) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = []
function node(args, env = {}) { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let log = ''; p.stdout.on('data', (d) => { log += d }); p.stderr.on('data', (d) => { log += d }); p.log = () => log; kids.push(p); return p }
async function waitHttp(url, ms = 15000) { const t = Date.now() + ms; while (Date.now() < t) { try { await fetch(url); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時：' + url) }
const SQL = (q) => fetch(`http://localhost:${PORTS.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'"

async function boot() {
    node(['tools/pg-mock.mjs', String(PORTS.db)], { MOCK_EMAIL: 'ta24-test@example.test' })
    node(['server.mjs', String(PORTS.web)])
    await waitHttp(`http://localhost:${PORTS.db}/__state`); await waitHttp(`http://localhost:${PORTS.web}/index.html`)
    await SQL(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'olta24-'))
    kids.push(await launch({ port: PORTS.cdp, profile, w: 960, h: 540 }))
    const c = await connect(PORTS.cdp)
    const cfg = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${PORTS.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    const game = fs.readFileSync(path.join(ROOT, ORIG ? 'src' : 'beta/src', 'game.js'))
    const js = (body) => ({ responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(body).toString('base64') })
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(PORTS.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, ...js(cfg) }).catch(() => {})
        if (u.port === String(PORTS.web) && u.pathname === '/src/game.js') return c.send('Fetch.fulfillRequest', { requestId: e.requestId, ...js(game) }).catch(() => {})
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => {})
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {})
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    return c
}
async function nav(c, url) { const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.navigate', { url }); await Promise.race([d, sleep(20000)]); await sleep(1500) }
async function until(c, expr, ms = 15000) { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }

let nameN = 0
async function account(c) {
    await evaluate(c, '(() => { localStorage.clear(); sessionStorage.clear(); return 1 })()').catch(() => {})
    await nav(c, `http://localhost:${PORTS.web}/`)
    if ((await evaluate(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${PORTS.db}`) throw new Error('隔離檢查失敗')
    const fixed = await evaluate(c, `fetch('/src/game.js').then((r) => r.text()).then((t) => t.includes('claimGate'))`)
    if (fixed === ORIG) throw new Error('載到的 game.js 不是要測的版本')
    await evaluate(c, 'window.OLAccount.signInGuest()')
    if (!(await until(c, `window.__game.gstate === 'create'`, 20000))) throw new Error('沒有進到建立角色')
    await evaluate(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '巡路人' + String.fromCharCode(0x4e00 + ${nameN++}); i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return true })()`)
    if (!(await until(c, `window.__game.gstate === 'town'`, 20000))) throw new Error('建立角色後沒有進城：' + (await evaluate(c, "window.__game.gstate + ' ' + (document.querySelector('#crMsg, .crErr, #crErr') || {}).textContent")))
    await evaluate(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    await sleep(4000) // 讓進城時的補領與存檔先跑完
    // 網路延遲注入：所有 /rest/v1/rpc 依名稱延遲；記錄 run_* 與存檔的請求
    await evaluate(c, `(() => { if (window.__ta) return 1; const f0 = window.fetch, T = window.__ta = { d: {}, log: [], t0: performance.now() }
        window.fetch = async (u, o) => { const m = typeof u === 'string' && u.match(/\\/rpc\\/([a-z_0-9]+)/), fn = m && m[1]; if (!fn) return f0(u, o)
            const ms = (T.d[fn] ?? 0) + (T.d.all ?? 0), s = performance.now() - T.t0; if (ms) await new Promise((r) => setTimeout(r, ms))
            const r = await f0(u, o); if (/^(run_|tf_run|save|acct|cloud)/.test(fn)) { const j = await r.clone().json().catch(() => null); T.log.push({ fn, s: Math.round(s), e: Math.round(performance.now() - T.t0), ok: j && j.ok, reason: j && (j.reason || (j.ok ? undefined : String(j.message || j.code || JSON.stringify(j)).slice(0, 160))), n: j && j.n }) } return r }
        return 1 })()`)
    return await evaluate(c, 'window.__game.ACCT.user.id')
}
const runs = (uid) => SQL(`select id, dungeon, diff, started_at, settled_at, outcome, sup, elites, loot from public.runs where user_id = ${lit(uid)} order by started_at`)
const keyCount = async (uid, k) => { const r = await SQL(`select (length(data::text) - length(replace(data::text, ${lit('"' + k + '"')}, ''))) / ${k.length + 2} n from public.saves where user_id = ${lit(uid)}`); const m = await SQL(`select count(*)::int n from public.mails where user_id = ${lit(uid)} and items::text like ${lit('%"' + k + '"%')}`).catch(() => [{ n: 0 }]); return (r[0] ? +r[0].n : 0) + (m[0] ? +m[0].n : 0) }

// 一個情境：舊場次（none／empty＝開場就斷線／loot＝有掉落紀錄沒結算）→ 存檔未同步 → 回城 → departAt 秒後出征
async function trial(c, name, { lat = 0, save = 0, claim = 0, departAt = 1.8, old = 'none' } = {}) {
    const uid = await account(c)
    const item = await evaluate(c, `(() => { const I = window.__game.ITEMS; return Object.keys(I).find((k) => I[k].q === 1 && I[k].slot) })()`)
    if (old !== 'none') await SQL(`insert into public.runs (user_id, dungeon, diff, cls, started_at, elites, loot, stones) values (${lit(uid)}, 'goblin', 0, 'knight', now() - interval '2 minutes', ${old === 'loot' ? 1 : 0}, ${old === 'loot' ? lit(JSON.stringify([[item, 1, 0]])) : "'[]'"}, ${old === 'loot' ? 2 : 0})`)
    const before = await keyCount(uid, item)
    await evaluate(c, `(() => { const T = window.__ta; T.log.length = 0; T.t0 = performance.now(); T.d = { all: ${lat}, save_put: ${save}, save: ${save}, run_claim: ${claim} }; return 1 })()`)
    // 剛打完一場回城的狀態：存檔有變更還沒上傳；進城 1.5 秒後遊戲自己做補領
    await evaluate(c, `(() => { const g = window.__game; g.ACCT.dirty = true; g.enterTown(true); return 1 })()`)
    await sleep(departAt * 1000)
    await evaluate(c, `(() => { window.__game.start(0, 0); return 1 })()`)
    if (!(await until(c, `window.__game.gstate === 'play'`, 20000))) throw new Error('沒有出征')
    // 等送出中的補領與開場都回來（最慢：存檔等待 10 秒＋各種延遲）
    await until(c, `(() => { const g = window.__game; return !!(g.Gx && g.Gx.run && (g.Gx.run.id || g.Gx.run.locked)) })()`, 30000)
    await sleep(Math.max(3000, claim + lat * 3 + 1500))
    const rid = await evaluate(c, 'window.__game.Gx.run.id')
    const rs = await runs(uid)
    const now = rs.find((r) => r.id === rid), prev = rs.filter((r) => r.id !== rid)
    const log = await evaluate(c, 'window.__ta.log')
    // 回城再補領一次（模擬下一次回城）：舊場次只能入帳一次
    await evaluate(c, `(() => { const T = window.__ta; T.d = {}; window.__game.enterTown(true); return 1 })()`)
    await sleep(6000)
    const rs2 = await runs(uid), after = await keyCount(uid, item)
    const r = {
        name, uid: uid.slice(0, 8), opts: { lat, save, claim, departAt, old },
        newRun: now ? { alive: !now.settled_at, outcome: now.outcome, sup: !!now.sup } : null,
        oldRuns: prev.map((r) => ({ settled: !!r.settled_at, outcome: r.outcome })),
        oldAfterReturn: rs2.filter((r) => r.id !== rid).map((r) => ({ settled: !!r.settled_at, outcome: r.outcome })),
        itemDelta: after - before,
        seq: log.filter((x) => /run_start|run_claim|tf_run/.test(x.fn)).map((x) => `${x.fn}@${x.s}-${x.e}${x.n != null ? ' n=' + x.n : ''}${x.reason ? ' ' + x.reason : ''}`),
    }
    // 判定
    const fail = []
    if (!now) fail.push('新場次沒有開成')
    else if (now.settled_at) fail.push('新場次在戰鬥中被結束（' + now.outcome + '）')
    if (old === 'loot') { if (r.itemDelta !== 1) fail.push('舊場次的戰利品入帳 ' + r.itemDelta + ' 次（應為 1）'); if (!rs2.filter((x) => x.id !== rid).every((x) => x.settled_at)) fail.push('回城後舊場次仍未補領') }
    if (old === 'empty' && !rs2.filter((x) => x.id !== rid).every((x) => x.settled_at)) fail.push('回城後空場次仍未關閉')
    r.pass = fail.length === 0; r.fail = fail
    return r
}

// 完整一場：正常出征（等補領做完）→ 打到終局王 → 討伐寶箱 → 正常結算；檢查掉落、寶箱、結算各一次
async function fullRun(c) {
    const uid = await account(c)
    await evaluate(c, `(async () => { await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); return true })()`)
    await evaluate(c, `psRun('knight', { dg: 0, df: 0, job: 30, gear: 'red10' }).then(() => 1)`)
    const t0 = Date.now()
    await evaluate(c, `psFast(330, { skill: 'good', stop: (G) => G.won })`)
    await evaluate(c, `(async () => { const g = window.__game; psAuto({ mech: 'A', goChest: true, wheelMs: 600 }); for (let i = 0; i < 160 && !(g.Gx.won && g.Gx.run && g.Gx.run.wheel != null); i++) await new Promise((r) => setTimeout(r, 250)); await new Promise((r) => setTimeout(r, 9000)); psStop(); return 1 })()`)
    const st = await evaluate(c, `(() => { const g = window.__game, G = g.Gx, R = G.run; return { won: !!G.won, t: Math.round(G.t), id: R && R.id, wheel: R && R.wheel, prize: R && R.prize, loot: G.loot.length, state: g.gstate, log: window.__ta.log.filter((x) => /run_/.test(x.fn)).map((x) => x.fn + ':' + (x.ok ? 'ok' : x.reason)) } })()`)
    // 正常結束：按「結束」走勝利結算（run_settle），再回城（補領不可以重複發）
    const endSt = await evaluate(c, `(async () => { const g = window.__game, G = g.Gx, a = [g.gstate, !!G.wheelDone, !!G.over]; for (let i = 0; i < 40 && g.gstate !== 'over'; i++) { if (g.gstate === 'play') g.endRun(); else if (g.gstate === 'wheel' && G.wheelDone) { const b = document.querySelector('#whBtn'); if (b && !b.disabled) b.click() } await new Promise((r) => setTimeout(r, 500)) } return a.concat([g.gstate, !!G.wheelDone]).join('/') })()`)
    console.log('  end', endSt)
    await sleep(8000)
    await evaluate(c, `(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await sleep(5000)
    const rs = await runs(uid)
    const one = rs.find((r) => r.id === st.id)
    await evaluate(c, `(() => { window.__game.enterTown(true); return 1 })()`); await sleep(5000)
    const claims = (await evaluate(c, 'window.__ta.log')).filter((x) => x.fn === 'run_claim').map((x) => x.n)
    const drops = st.log.filter((x) => x.startsWith('run_drop'))
    const fail = []
    if (!one) fail.push('找不到這一場')
    else { if (!one.settled_at) fail.push('沒有結算'); if (one.outcome !== 'win') fail.push('不是正常勝利結算（' + one.outcome + '）') }
    const settles = (await evaluate(c, 'window.__ta.log')).filter((x) => x.fn === 'run_settle')
    if (settles.filter((x) => x.ok).length !== 1) fail.push('正常結算次數 ' + settles.filter((x) => x.ok).length)
    if (!drops.length || drops.some((x) => !x.endsWith(':ok'))) fail.push('掉落請求有失敗：' + drops.join(','))
    if (st.wheel == null) fail.push('討伐寶箱沒有結果')
    if (claims.some((n) => n > 0)) fail.push('正常結算後補領又發了獎勵：' + claims.join(','))
    return { name: 'full-run', uid: uid.slice(0, 8), secs: Math.round((Date.now() - t0) / 1000), run: one && { outcome: one.outcome, settled: !!one.settled_at, elites: one.elites, loot: (one.loot || []).length }, st: { won: st.won, t: st.t, wheel: st.wheel, prize: st.prize, drops: drops.length }, claims, pass: !fail.length, fail }
}

const CASES = [
    ['quick-depart', { departAt: 1.6 }],
    ['latency-600ms', { lat: 600, departAt: 1.8 }],
    ['save-delay-4s', { save: 4000, departAt: 2.5 }],
    ['save-delay-old-loot', { save: 4000, departAt: 2.5, old: 'loot' }],
    ['claim-inflight-old-loot', { claim: 3000, departAt: 2.2, old: 'loot' }],
    ['old-empty-run', { departAt: 2.0, old: 'empty' }],
    ['no-depart-old-loot', { departAt: 9, old: 'loot' }],
    ['slow-all', { lat: 1200, save: 2500, claim: 1500, departAt: 3.0, old: 'loot' }],
]

const out = { build: ORIG ? 'src (prod)' : 'beta (fix)', at: new Date().toISOString(), results: [] }
try {
    const c = await boot()
    for (const [n, o] of CASES) { if (ONLY && !n.includes(ONLY)) continue; try { const r = await trial(c, n, o); out.results.push(r); console.log((r.pass ? 'PASS ' : 'FAIL ') + n, JSON.stringify(r)) } catch (e) { out.results.push({ name: n, pass: false, fail: [String(e.message || e)] }); console.log('ERR  ' + n, e.message) } }
    if (!ONLY || 'full-run'.includes(ONLY)) { try { const r = await fullRun(c); out.results.push(r); console.log((r.pass ? 'PASS ' : 'FAIL ') + 'full-run', JSON.stringify(r)) } catch (e) { out.results.push({ name: 'full-run', pass: false, fail: [String(e.message || e)] }); console.log('ERR  full-run', e.message) } }
} finally {
    for (const k of kids) try { k.kill() } catch (_) { }
}
const f = opt('out', ''); if (f) fs.writeFileSync(f, JSON.stringify(out, null, 2))
console.log(`${out.build}: ${out.results.filter((r) => r.pass).length}/${out.results.length} pass`)
process.exit(0)
