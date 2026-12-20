// 單一操作權（T-A32～T-A35）的真實用戶端測試：兩個獨立的無頭 Chrome（＝兩台裝置）＋同一個瀏覽器的另一個分頁，同一個帳號登入本機 PGlite 後台。
//   node tools/test-seat-client.mjs
// 只連 localhost（其他網域一律擋掉，所以沒有大廳 MQTT：「被取代的提示」這條路要靠實機測）；資料只在記憶體。
// 流程：A 建角進城、出征打到有精英掉落 → B 登入按「進入遊戲」→ A 下一次掉落被拒、回到登入畫面並顯示「您的帳號已於其他裝置登入」→
//       A 背景恢復、重新同步都不會搶回 → B 重新整理照常 → A 按「進入遊戲」取回、B 從背景回來時被取代 → 複製分頁換新的分頁識別、取得操作權。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { launch, evaluate } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const P = { db: 54693, web: 5693, a: 9693, b: 9694 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = []
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 400)) } }
const node = (args, env = {}) => { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', () => { }); p.stderr.on('data', () => { }); kids.push(p); return p }
const waitHttp = async (u) => { for (let i = 0; i < 80; i++) { try { await fetch(u); return } catch (_) { await sleep(250) } } throw new Error('timeout ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    .replace(/mqtt:\s*'[^']*'/, "mqtt: ''") // 不連自架的內測服中繼（2026-12-20 發現：之前會拿假的登入憑證去連，被入口拒絕、沒有資料變動）
const js = (body) => ({ responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(body).toString('base64') })
async function attach(port, targetId, fresh) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    let t = fresh ? null : targetId ? list.find((x) => x.id === targetId) : list.find((x) => x.type === 'page')
    if (!t) t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) } else if (d.method && on.has(d.method)) on.get(d.method)(d.params) }
    const c = { tid: t.id, send: (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) }), on: (m, f) => on.set(m, f) }
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(P.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, ...js(cfg) }).catch(() => { })
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { })
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => { })
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    return c
}
const nav = async (c, url) => { await c.send('Page.navigate', { url }); await sleep(4000) }
const until = async (c, expr, ms = 20000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }
const ST = (c) => evaluate(c, `(() => { const g = window.__game, S = g.SEAT; return { st: g.gstate, on: S.on, mine: S.mine, kicked: S.kicked, gen: S.gen, info: document.querySelector('#info:not(.hidden) #infoTitle') ? document.querySelector('#infoTitle').textContent : '', lg: (document.querySelector('#lgState') || {}).textContent || '', net: !!g.NET.c, tab: window.OLAccount.ctx.split('.')[1] } })()`)
const seat = async (uid) => (await SQL(`select gen, tab from public.play_seats where user_id = '${uid}'`))[0] || {}
const goldOf = async (uid) => (await SQL(`select (data->>'gold')::int g, rev from public.saves where user_id = '${uid}'`))[0]
const enter = (c) => evaluate(c, `window.__game.lgEnter().then(() => 1)`)
const resume = (c) => evaluate(c, `(() => { document.dispatchEvent(new Event('visibilitychange')); return 1 })()`)
async function login(c, first) {
    await nav(c, `http://localhost:${P.web}/`)
    if ((await evaluate(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${P.db}` || (await evaluate(c, 'window.OL_CONFIG.mqtt')) !== '') throw new Error('隔離檢查失敗')
    await evaluate(c, 'window.OLAccount.signIn()'); await sleep(5000)
    if (!(await until(c, 'window.OLAccount.user && window.__game && window.__game.ACCT.ready'))) throw new Error('登入失敗')
    if (first) {
        if (!(await until(c, `window.__game.gstate === 'create'`))) throw new Error('沒有到建立角色：' + await evaluate(c, 'window.__game.gstate'))
        await evaluate(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '單一登入甲'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
        await until(c, `window.__game.gstate === 'town'`)
        await evaluate(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    }
    return evaluate(c, 'window.__game.ACCT.user.id')
}

try {
    node(['tools/pg-mock.mjs', String(P.db)], { MOCK_EMAIL: 'seat-client@example.test' }); node(['server.mjs', String(P.web)])
    await waitHttp(`http://localhost:${P.db}/__state`); await waitHttp(`http://localhost:${P.web}/index.html`)
    await SQL(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    await SQL(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
    kids.push(await launch({ port: P.a, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olseat-a-')), w: 960, h: 540 }))
    kids.push(await launch({ port: P.b, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olseat-b-')), w: 960, h: 540 }))
    const A = await attach(P.a)
    const uid = await login(A, true)
    let s = await ST(A)
    ok(s.st === 'town' && s.on && s.mine && s.gen === 1, 'A：建立角色啟程 → 取得操作權（gen 1）', s)

    // A 出征，打到有精英掉落
    await evaluate(A, `(async () => { await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); return 1 })()`)
    await evaluate(A, `psRun('knight', { dg: 0, df: 0, job: 30, gear: 'red10' }).then(() => 1)`)
    await evaluate(A, `psFast(200, { skill: 'good' }).then(() => 1)`)
    const aMid = await evaluate(A, `(() => { const G = window.__game.Gx; return { t: Math.round(G.t), gold: Math.floor(G.gold), run: G.run && G.run.id } })()`)
    const prog0 = (await SQL(`select prog, elites from public.runs where id = '${aMid.run}'`))[0] || {}
    ok(aMid.run && prog0.prog && prog0.prog.g > 0, 'A 戰鬥中：掉落請求順便回報進度（金幣、秒數、擊殺）', { aMid, prog: prog0.prog, elites: prog0.elites })

    // B：另一台裝置登入，停在登入畫面 → 按「進入遊戲」
    const B = await attach(P.b)
    await login(B, false)
    s = await ST(B); ok(s.st === 'menu' && !s.mine, 'B 登入後停在登入畫面：還沒有操作權（A 照常）', s)
    const g0 = await goldOf(uid)
    await enter(B); await until(B, `window.__game.gstate === 'town'`)
    s = await ST(B); ok(s.st === 'town' && s.mine && s.gen === 2, 'B 按「進入遊戲」：直接取得操作權（不詢問），進城', s)
    await sleep(6000) // B 進城 1.5 秒後補領
    const ra = (await SQL(`select settled_at is not null as settled, outcome, prog from public.runs where id = '${aMid.run}'`))[0]
    const g1 = await goldOf(uid)
    ok(ra.settled && g1.g - g0.g >= (ra.prog && ra.prog.g) * 0.9, 'B 進城補領 A 那一場：已回報的金幣與戰利品入帳（依安全中斷規則）', { settled: ra.settled, gold: g1.g - g0.g, prog: ra.prog })

    // A 不知道，繼續打：下一次掉落被拒 → 回到登入畫面
    await evaluate(A, `psFast(300, { skill: 'good' }).then(() => 1)`).catch(() => 0)
    await until(A, `window.__game.SEAT.kicked`, 15000)
    s = await ST(A)
    ok(s.kicked && s.st === 'menu' && !s.net, 'A：戰鬥中下一次請求被伺服器拒絕 → 強制回到登入畫面，大廳連線關閉', s)
    ok(s.info === '您的帳號已於其他裝置登入' && /您的帳號已於其他裝置登入/.test(s.lg), 'A：顯示「您的帳號已於其他裝置登入」（對話框＋登入畫面狀態列）', { info: s.info, lg: s.lg })
    const g2 = await goldOf(uid)
    ok(g2.g === g1.g && g2.rev === g1.rev, 'A 被取代後：沒有再結算或存檔（存檔版本沒變）', { g1, g2 })

    // A 背景恢復、重新同步：不會搶回
    const sb = await seat(uid)
    await resume(A); await evaluate(A, 'window.__game.acctSync(false).then(() => 1)'); await sleep(2500)
    s = await ST(A); const sb2 = await seat(uid)
    ok(s.kicked && s.st === 'menu' && sb2.gen === sb.gen && sb2.tab === sb.tab, 'A 從背景回來、重新同步：仍在登入畫面，操作權留在 B', { s, sb, sb2 })
    s = await ST(B); ok(s.st === 'town' && s.mine && !s.kicked, 'B 照常遊玩', s)

    // B 重新整理：同一個分頁，照常（不被登出）
    await nav(B, `http://localhost:${P.web}/`); await until(B, 'window.__game && window.__game.ACCT.ready')
    await enter(B); await until(B, `window.__game.gstate === 'town'`)
    s = await ST(B); const sb3 = await seat(uid)
    ok(s.st === 'town' && s.mine && s.gen === 2 && sb3.gen === 2, 'B 重新整理後再進入遊戲：同一個操作權（世代不變），A 不受影響', { s, sb3 })

    // A 按「進入遊戲」取回 → B 從背景回來時被取代
    await enter(A); await until(A, `window.__game.gstate === 'town'`)
    s = await ST(A); ok(s.st === 'town' && s.mine && !s.kicked && s.gen === 3, 'A 再按「進入遊戲」：取回操作權（gen 3），大廳重新連線', s)
    await resume(B); await until(B, `window.__game.SEAT.kicked`, 10000)
    s = await ST(B); ok(s.kicked && s.st === 'menu' && s.info === '您的帳號已於其他裝置登入', 'B 從背景回來：發現已被取代 → 回到登入畫面', s)

    // 同一個瀏覽器的複製分頁：sessionStorage 被複製，分頁識別要換成新的
    const tabA = (await ST(A)).tab
    // 「複製分頁」＝新分頁帶著原分頁的 sessionStorage。不用 window.open（新分頁在攔截掛上之前就會載入，可能連到正式設定）：
    //   先開一個已攔截的空白分頁，在同一個網域的空白頁寫入原分頁的 sessionStorage，再載入遊戲
    const A2 = await attach(P.a, null, true)
    await nav(A2, `http://localhost:${P.web}/__blank`)
    await evaluate(A2, `(() => { sessionStorage.setItem('oldland-tab', ${JSON.stringify(tabA)}); return 1 })()`)
    await nav(A2, `http://localhost:${P.web}/`)
    await until(A2, 'window.__game && window.__game.ACCT.ready')
    const ss = await evaluate(A2, `sessionStorage.getItem('oldland-tab')`)
    s = await ST(A2); const sA = await ST(A)
    ok(sA.tab === tabA && sA.st === 'town', '原分頁不受影響（分頁識別沒變、仍在城鎮）', sA)
    ok(s.tab && s.tab !== tabA, '複製出來的分頁：自動換成新的分頁識別（不和原分頁共用操作階段）', { tabA, tab2: s.tab, ss })
    await enter(A2); await until(A2, `window.__game.gstate === 'town'`)
    s = await ST(A2); ok(s.mine && s.gen === 4, '第二個分頁按「進入遊戲」：取得操作權（gen 4）', s)
    await A.send('Page.bringToFront'); await sleep(500); await resume(A); await until(A, `window.__game.SEAT.kicked`, 10000) // 玩家切回原分頁
    s = await ST(A); ok(s.kicked && s.st === 'menu', '切回原分頁：發現已被取代、回到登入畫面', s)
    const fl = await SQL(`select kind, sum(n)::int n from public.asset_flags where user_id = '${uid}' group by kind`)
    ok(!fl.some((f) => /dup_settle|run_sup/.test(f.kind)), '整個過程沒有誤記的資產異常（dup_settle、run_sup）', fl)
} catch (e) { fail++; console.log('✗ 例外', String(e.stack || e).slice(0, 600)) } finally { for (const k of kids) try { k.kill() } catch (_) { } }
console.log(`\n${fail ? '✗' : '✓'} ${pass} 通過、${fail} 失敗`)
process.exit(fail ? 1 : 0)
