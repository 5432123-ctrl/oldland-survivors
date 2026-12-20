// 單一操作權（T-A32～T-A35）的完整用戶端驗收：真實 MQTT 強制下線通知、通知失敗時的伺服器保底、自動狩獵中被取代、
// 被取代後不再存檔／不會自己搶回、上一版用戶端（沒有單一操作權的程式）能不能繞過、開啟時舊版用戶端被要求更新。
//   node tools/test-seat-live.mjs [--old <上一版的工作目錄>] [--ref 57d2ec2]
// 後台：本機 PGlite（tools/pg-mock.mjs，只在記憶體）。三個獨立的無頭 Chrome：A、B＝新版（這個工作目錄），O＝上一版（--old，或從 --ref 建一個暫時的 git worktree）。
// 大廳 MQTT：遊戲本來的公共中繼（src/net.js 的 BROKERS；設定的自架入口換成空白），頻道是本機開發用的 oldland-survivors/v1/dev，
//   提示頻道 f/<語音代號> 的代號每次測試都是新的，不會碰到任何玩家。HTTP 一律只連 localhost（正式後端、語音都擋掉）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execSync } from 'node:child_process'
import { launch, evaluate } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const P = { db: 54695, web: 5695, old: 5696, a: 9695, b: 9696, o: 9697 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = []
let pass = 0, fail = 0, OLD = arg('--old', ''), tmpWt = ''
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) } }
const node = (args, cwd, env = {}) => { const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', () => { }); p.stderr.on('data', () => { }); kids.push(p); return p }
const waitHttp = async (u) => { for (let i = 0; i < 80; i++) { try { await fetch(u); return } catch (_) { await sleep(250) } } throw new Error('timeout ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const mkCfg = (dir) => fs.readFileSync(path.join(dir, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    .replace(/mqtt:\s*'[^']*'/, "mqtt: ''") // 不連自架入口（要真的登入憑證）：改走遊戲本來的公共中繼
const js = (body) => ({ responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(body).toString('base64') })
async function attach(port, web, cfg) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const t = list.find((x) => x.type === 'page')
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) } else if (d.method && on.has(d.method)) on.get(d.method)(d.params) }
    const c = { web, send: (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) }), on: (m, f) => on.set(m, f) }
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, ...js(cfg) }).catch(() => { })
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { })
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => { })
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Network.enable')
    return c
}
const nav = async (c, url) => { await c.send('Page.navigate', { url }); await sleep(4000) }
const until = async (c, expr, ms = 20000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }
const ST = (c) => evaluate(c, `(() => { const g = window.__game, S = g.SEAT || {}; return { st: g.gstate, on: S.on, mine: S.mine, kicked: S.kicked, gen: S.gen, hn: S.hn | 0, net: !!(g.NET.c && g.NET.c.online), vid: g.SK && g.SK.vid, hunt: !!(g.HUNT && g.HUNT.HN && g.HUNT.HN.on), info: document.querySelector('#info:not(.hidden) #infoTitle') ? document.querySelector('#infoTitle').textContent : '', tab: window.OLAccount.ctx.split('.')[1] } })()`)
const seat = async (uid) => (await SQL(`select gen, tab from public.play_seats where user_id = '${uid}'`))[0] || {}
const sv = async (uid) => (await SQL(`select rev, (data->>'gold')::int gold from public.saves where user_id = '${uid}'`))[0]
const enter = (c) => evaluate(c, `window.__game.lgEnter().then(() => 1)`)
const lobby = (c) => until(c, `!!(window.__game.NET.c && window.__game.NET.c.online && window.__game.SK.vid)`, 40000)
// 記錄這個頁面送出的每一個 RPC（名稱、時間、有沒有被拒）
const hook = (c) => evaluate(c, `(() => { const A = window.OLAccount; if (A.__h) return 1; A.__h = 1; window.__rl = []; const o = A.rpc.bind(A)
    A.rpc = (fn, a, opt) => { const e = { fn, t: Date.now() }; window.__rl.push(e); return o(fn, a, opt).then((r) => r, (x) => { e.err = x && x.moved ? 'moved' : String(x && x.message || x).slice(0, 40); throw x }) }; return 1 })()`)
const rl = (c, since) => evaluate(c, `window.__rl.filter((e) => e.t >= ${since})`)
async function login(c, first) {
    await nav(c, `http://localhost:${c.web}/`)
    if ((await evaluate(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${P.db}` || (await evaluate(c, 'window.OL_CONFIG.mqtt')) !== '') throw new Error('隔離檢查失敗')
    await evaluate(c, 'window.OLAccount.signIn()'); await sleep(5000)
    if (!(await until(c, 'window.OLAccount.user && window.__game && window.__game.ACCT.ready'))) throw new Error('登入失敗')
    if (first) {
        if (!(await until(c, `window.__game.gstate === 'create'`))) throw new Error('沒有到建立角色：' + await evaluate(c, 'window.__game.gstate'))
        await evaluate(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '單一登入乙'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
        await until(c, `window.__game.gstate === 'town'`)
        await evaluate(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    }
    return evaluate(c, 'window.__game.ACCT.user.id')
}

try {
    if (!OLD) { // 上一版用戶端：從 --ref（預設 57d2ec2＝目前三套環境的 v1.19.2 ?v=283）建一個暫時的工作目錄
        tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), 'olseat-old-')); fs.rmSync(tmpWt, { recursive: true, force: true })
        execSync(`git worktree add --detach "${tmpWt}" ${arg('--ref', '57d2ec2')}`, { cwd: ROOT, stdio: 'ignore' }); OLD = tmpWt
    }
    const oldV = +(fs.readFileSync(path.join(OLD, 'index.html'), 'utf8').match(/game\.js\?v=(\d+)/) || [])[1], newV = +(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/game\.js\?v=(\d+)/) || [])[1]
    if (!(oldV < newV) || /seatClaim/.test(fs.readFileSync(path.join(OLD, 'src/game.js'), 'utf8'))) throw new Error(`上一版不對：${OLD}（?v=${oldV}）`)
    console.log(`新版 ?v=${newV}（${ROOT}）、上一版 ?v=${oldV}（${OLD}）`)
    node(['tools/pg-mock.mjs', String(P.db)], ROOT, { MOCK_EMAIL: 'seat-live@example.test' }); node(['server.mjs', String(P.web)], ROOT); node(['server.mjs', String(P.old)], OLD)
    await waitHttp(`http://localhost:${P.db}/__state`); await waitHttp(`http://localhost:${P.web}/index.html`); await waitHttp(`http://localhost:${P.old}/index.html`)
    await SQL(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    await SQL(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = excluded.v`)
    for (const [k, w] of [['a', 960], ['b', 960], ['o', 960]]) kids.push(await launch({ port: P[k], profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olseat-' + k + '-')), w, h: 540 }))
    const cfgNew = mkCfg(ROOT), cfgOld = mkCfg(OLD)
    const A = await attach(P.a, P.web, cfgNew), B = await attach(P.b, P.web, cfgNew), O = await attach(P.o, P.old, cfgOld)

    // ── 1. 真實 MQTT 強制下線通知：A 在城鎮（不做任何事），B 進入遊戲 → A 透過大廳提示被通知、回到登入畫面
    const uid = await login(A, true)
    ok(await lobby(A), 'A 進城、大廳（公共 MQTT 中繼）連上')
    await hook(A)
    await login(B, false); await hook(B)
    const tB = Date.now(); await enter(B); await until(B, `window.__game.gstate === 'town'`)
    ok(await lobby(B), 'B 進入遊戲（取代 A）、大廳連上 → 送出提示')
    const kicked = await until(A, 'window.__game.SEAT.kicked', 30000), dt = Date.now() - tB
    let s = await ST(A), log = await rl(A, tB)
    ok(kicked && s.hn >= 1 && s.st === 'menu' && s.info === '您的帳號已於其他裝置登入', `A 收到 MQTT 提示（${s.hn} 次）→ 向伺服器確認 → 回到登入畫面（B 進入後 ${(dt / 1000).toFixed(1)} 秒）`, { s, dt })
    ok(log.length > 0 && log.every((e) => !e.err) && log.some((e) => e.fn === 'seat_state'), 'A 是被通知的（沒有任何請求先被拒；用 seat_state 確認一次）', log)
    s = await ST(B); ok(s.mine && !s.kicked && s.st === 'town', 'B 自己也收到同一則提示，但世代相同 → 不受影響', s)

    // ── 2. MQTT 通知失敗（中繼連不上）：伺服器保底——A 收不到通知，但任何操作／城鎮閒置確認都會被拒、回到登入畫面
    await enter(A); await until(A, `window.__game.gstate === 'town'`); await lobby(A)
    ok(await until(B, 'window.__game.SEAT.kicked', 30000), 'A 再進入遊戲 → B 同樣經由 MQTT 被通知、回到登入畫面', await ST(B))
    const DEAD = `(() => { const g = window.__game; if (!window.__mk) window.__mk = window.OLNet.create; window.OLNet.create = () => ({ online: false, conn: 0, pub() { }, sub() { }, unsub() { }, close() { }, wake() { } }); if (g.NET.c) g.NET.c.close(); g.NET.c = null; return 1 })()`
    const LIVE = `(() => { const g = window.__game; if (window.__mk) window.OLNet.create = window.__mk; if (g.NET.c && !g.NET.c.online && !g.NET.c.conn && !g.NET.c.base) g.NET.c = null; return 1 })()`
    await evaluate(A, DEAD) // 中繼連不上（之後重連也連不上）
    const hn0 = (await ST(A)).hn
    await enter(B); await until(B, `window.__game.gstate === 'town'`); await lobby(B)
    const t2 = Date.now(), rev0 = (await sv(uid)).rev
    if (!(await until(A, 'window.__game.SEAT.kicked', 15000))) // 15 秒內 A 自己沒有送出任何請求：模擬玩家的下一個操作（存檔）
        await evaluate(A, `window.OLAccount.rpc('save_put', { p_data: window.__game.save, p_rev: window.__game.ACCT.rev }).then(() => 'ok', (e) => e.moved ? 'moved' : String(e.message))`)
    s = await ST(A); log = await rl(A, t2)
    ok(s.kicked && s.st === 'menu' && s.hn === hn0 && !s.net && !log.some((e) => e.fn === 'save_put' && !e.err),
        'MQTT 連不上：A 收不到通知；伺服器保底（城鎮定期確認或下一個請求被拒）→ 回到登入畫面，存檔沒被改', { s, hn0, log: log.map((e) => e.fn + (e.err ? ':' + e.err : '')) })
    await enter(A); await until(A, `window.__game.gstate === 'town'`); await until(B, 'window.__game.SEAT.kicked', 30000) // A 取回（B 的中繼正常，B 被通知）
    await evaluate(B, DEAD); await evaluate(A, LIVE)
    await evaluate(B, `(() => { const g = window.__game; g.SEAT.kicked = false; return 1 })()`) // （B 這時在登入畫面）
    await enter(B); await until(B, `window.__game.gstate === 'town'`)
    await evaluate(B, LIVE)
    await evaluate(A, DEAD); await evaluate(A, `(() => { window.OLAccount.lastOk = 0; window.__game.SEAT.chkT = 0; return 1 })()`) // A 沒有中繼、而且一分鐘沒有任何請求
    const idle = await until(A, 'window.__game.SEAT.kicked', 25000); s = await ST(A); await evaluate(A, LIVE)
    ok(idle && s.st === 'menu', '保底②：A 在城鎮閒置（沒有中繼、不做任何事）→ 定期確認發現被取代、回到登入畫面', s)

    // ── 3. 自動狩獵中被取代：停止狩獵、回到登入畫面；那一場由新的裝置補領，只結算一次
    await enter(A); await until(A, `window.__game.gstate === 'town'`); await lobby(A)
    await evaluate(B, `(() => { window.__game.SEAT.chkT = 0; return window.__game.seatCheck().then(() => 1) })()`); await until(B, 'window.__game.SEAT.kicked', 30000) // B 的大廳在上一段被換成「連不上」：用定期確認
    await evaluate(A, `(async () => { await import('/tools/sim-hunt-live.js'); await huntLive.setup({ card: true }); await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); return 1 })()`)
    await evaluate(A, `(() => { const g = window.__game; window.__vl = 0; window.__rs = 0
        if (window.OL_VOICE) { const o = window.OL_VOICE.leave.bind(window.OL_VOICE); window.OL_VOICE.leave = (...a) => { window.__vl++; return o(...a) } }
        const R = g.RAID; if (R) { const o = R.stop.bind(R); R.stop = (...a) => { window.__rs++; return o(...a) } }
        g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', runs: 0, min: 0, pot: false, nf: false }); g.HUNT.start(); return 1 })()`)
    const hOn = await until(A, `window.__game.gstate === 'play' && !!(window.__game.Gx && window.__game.Gx.run && window.__game.Gx.run.id) && window.__game.HUNT.HN.on`, 40000)
    const hRun = await evaluate(A, 'window.__game.Gx && window.__game.Gx.run && window.__game.Gx.run.id')
    ok(hOn && hRun, 'A 開始自動狩獵（伺服器開場）', { hRun })
    await evaluate(A, `psFast(120, { skill: 'good' }).then(() => 1)`).catch(() => 0)
    const tH = Date.now(); await enter(B); await until(B, `window.__game.gstate === 'town'`)
    await lobby(B); await sleep(3000)
    console.log('  （B 進入：', JSON.stringify(await ST(B)), 'tell', await evaluate(B, 'window.__game.SEAT.tell'), JSON.stringify(await seat(uid)), 'A', JSON.stringify(await ST(A)), '）')
    const hnH = (await ST(A)).hn
    for (let i = 0; i < 50 && !(await evaluate(A, 'window.__game.SEAT.kicked')); i++) { await evaluate(A, `psFast(5, { skill: 'good' }).then(() => 1)`).catch(() => 0); await sleep(800) } // 照常打（大約 45 秒，涵蓋提示的三次重送）
    { const x = await ST(A), lg = await rl(A, tH); console.log(`  （A 被取代的途徑：${x.hn > hnH ? 'MQTT 提示' : lg.some((e) => e.err === 'moved') ? '伺服器拒絕請求（' + lg.find((e) => e.err === 'moved').fn + '）' : '沒有'}；B 進入後 ${((Date.now() - tH) / 1000).toFixed(0)} 秒內）`) }
    s = await ST(A); const sp = await evaluate(A, '({ vl: window.__vl, rs: window.__rs })')
    console.log('  （B 的請求：', JSON.stringify((await rl(B, tH)).map((e) => e.fn + (e.err ? ':' + e.err : ''))), 'dirty', await evaluate(B, 'window.__game.ACCT.dirty'), '）')
    console.log('  （A 的請求：', JSON.stringify((await rl(A, tH)).map((e) => e.fn + (e.err ? ':' + e.err : ''))), 'subs', await evaluate(A, `(() => { const c = window.__game.NET.c; return c ? JSON.stringify([...(c.subs || [])]) : 'none' })()`), '）')
    ok(s.kicked && !s.hunt && s.st === 'menu' && s.info === '您的帳號已於其他裝置登入', 'A 自動狩獵中被取代：狩獵停止、戰鬥結束、回到登入畫面', s)
    ok(sp.vl >= 1 && sp.rs >= 1 && !s.net, 'A：語音離開、團本停止、大廳關閉（回到登入畫面時一併處理）', { ...sp, net: s.net })
    await sleep(6000)
    const hr = (await SQL(`select (select count(*)::int from public.runs where id = '${hRun}' and settled_at is not null) settled, (select count(*)::int from public.hunt_runs where run = '${hRun}') hr`))[0]
    ok(hr.settled === 1, 'A 那一場由 B 進城時補領（只結算一次）', hr)
    // 被取代後：本機的進度不再上傳（伺服器也會拒絕）
    const r1 = await sv(uid), t3 = Date.now()
    await evaluate(A, `(async () => { const g = window.__game; g.save.gold = (g.save.gold | 0) + 7; g.persist(); await g.cloudPush(); return 1 })()`); await sleep(3000)
    const r2 = await sv(uid), puts = (await rl(A, t3)).filter((e) => e.fn === 'save_put')
    ok(r2.rev === r1.rev && puts.length === 0, 'A 被取代後：存檔不再上傳（沒有送出 save_put，雲端版本沒變）', { r1, r2, puts })
    await evaluate(A, `(() => { const g = window.__game; g.save.gold = (g.save.gold | 0) - 7; g.persist(); return 1 })()`) // 收回測試自己加的 7 金幣（不收回的話，A 之後再進入遊戲會上傳這份被改過的存檔，伺服器修正並記 save_fix——那是防作弊正常運作，不是誤判）
    // 被取代後：聊天金鑰、語音憑證、補領、存檔都拿不到（就算被改過的用戶端直接呼叫）；大廳不會自己重連（位置不再同步）
    const vc0 = (await SQL(`select v from public.game_config where k = 'voice'`))[0]
    await SQL(`insert into public.game_config (k, v) values ('voice', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = coalesce(public.game_config.v, '{}'::jsonb) || excluded.v`) // 只在這幾個呼叫期間開語音：A 已被取代，伺服器在發憑證之前就拒絕（不會連到語音伺服器）
    const kTry = await evaluate(A, `(async () => { const O = window.OLAccount, out = {}
        for (const [fn, a] of [['chat_key', { p_pub: 'x'.repeat(44), p_nid: 'zzzzzzzz' }], ['voice_token', { p_room: 'tavern' }], ['run_claim', { p_rev: window.__game.ACCT.rev }], ['save_put', { p_data: window.__game.save, p_rev: window.__game.ACCT.rev }]])
            out[fn] = await O.rpc(fn, a, { quiet: true }).then((r) => 'ok:' + JSON.stringify(r).slice(0, 60), (e) => e.moved ? 'moved' : 'err:' + String(e.message).slice(0, 40)); return out })()`)
    if (vc0) await SQL(`update public.game_config set v = '${JSON.stringify(vc0.v)}'::jsonb where k = 'voice'`); else await SQL(`delete from public.game_config where k = 'voice'`)
    await sleep(8000); const kNet = await evaluate(A, '!!window.__game.NET.c')
    ok(Object.values(kTry).every((v) => v === 'moved') && !kNet, '被取代的 A：聊天金鑰、語音憑證、補領、存檔全部被伺服器拒絕；大廳沒有重連（不再送位置）', { kTry, kNet })
    // 重新整理被取代的頁面：停在登入畫面，不會自己取回
    const sB = await seat(uid)
    await nav(A, `http://localhost:${P.web}/`); await until(A, 'window.__game && window.__game.ACCT.ready'); await sleep(6000)
    s = await ST(A); const sB2 = await seat(uid)
    ok(s.st === 'menu' && !s.mine && sB2.gen === sB.gen && sB2.tab === sB.tab, 'A 重新整理：停在登入畫面，操作權仍在 B（只有按「進入遊戲」才會取回）', { s, sB, sB2 })
    s = await ST(B); ok(s.mine && !s.kicked, 'B 照常遊玩', s)

    // ── 3b. 戰鬥中（暫停，不送任何請求）被取代：只靠 MQTT 提示通知（中繼不保證送達，提示會重送 3 次）
    await hook(A); await enter(A); await until(A, `window.__game.gstate === 'town'`); await lobby(A)
    await evaluate(B, `(() => { window.__game.SEAT.chkT = 0; return window.__game.seatCheck().then(() => 1) })()`); await until(B, 'window.__game.SEAT.kicked', 30000)
    await evaluate(A, `(async () => { await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); await psRun('knight', { dg: 0, df: 0, job: 30 }); return 1 })()`); await until(A, `window.__game.gstate === 'play'`, 20000)
    await evaluate(A, `(() => { window.__game.togglePause(); return window.__game.gstate })()`)
    const tP = Date.now(), hnP = (await ST(A)).hn, stP = (await ST(A)).st
    await enter(B); await until(B, `window.__game.gstate === 'town'`)
    const kP = await until(A, 'window.__game.SEAT.kicked', 50000); s = await ST(A); log = await rl(A, tP)
    ok(kP && s.hn > hnP && log.every((e) => !e.err) && s.st === 'menu', `A 戰鬥暫停中（${stP}、沒有任何請求）：收到 MQTT 提示 → 回到登入畫面（B 進入後 ${((Date.now() - tP) / 1000).toFixed(1)} 秒）`, { s, hnP, log: log.map((e) => e.fn + (e.err ? ':' + e.err : '')) })

    // ── 4. 上一版用戶端（沒有單一操作權的程式）：開啟當下帳號還沒有操作權紀錄 → 舊版進城就取得；之後新版按「進入遊戲」取代，舊版之後的操作一律被拒
    await nav(B, `http://localhost:${P.web}/`); await until(B, 'window.__game && window.__game.ACCT.ready'); await sleep(3000); await hook(B) // B 回到登入畫面（不送改變狀態的請求）
    await SQL(`delete from public.play_seats where user_id = '${uid}'`) // 模擬「剛開啟單一操作權」：這個帳號還沒有任何紀錄
    await login(O, false); await hook(O)
    await evaluate(O, `(() => { const b = document.querySelector('#lgGo'); if (b) b.click(); return 1 })()`)
    await until(O, `window.__game.gstate === 'town'`, 30000); await sleep(4000)
    const oTab = await evaluate(O, `window.OLAccount.ctx.split('.')[1]`), so = await seat(uid)
    ok(so.tab === oTab, '舊版進城：第一個改變狀態的請求就取得操作權（舊版不會呼叫 seat_claim，也繞不過）', { so, oTab })
    await sleep(5000); const so1 = await seat(uid)
    ok(so1.tab === oTab && so1.gen === so.gen, 'B（新版）停在登入畫面：不會自己搶走（只有按「進入遊戲」才取得）', so1)
    await enter(B); await until(B, `window.__game.gstate === 'town'`); const sb = await seat(uid)
    ok(sb.tab === (await ST(B)).tab, 'B 按「進入遊戲」：從舊版取回操作權', sb)
    const rO = await sv(uid), t4 = Date.now()
    const oTry = await evaluate(O, `(async () => { const A = window.OLAccount, g = window.__game, out = []
        for (const [fn, a] of [['save_put', { p_data: Object.assign({}, g.save, { gold: 999999 }), p_rev: g.ACCT.rev }], ['run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'knight' }], ['run_claim', { p_rev: g.ACCT.rev }]])
            out.push(await A.rpc(fn, a).then((r) => fn + ':' + (r && r.ok), (e) => fn + ':' + (e.code || e.status || String(e.message).slice(0, 20)))); return out })()`)
    const rO2 = await sv(uid), so2 = await seat(uid)
    ok(rO2.rev === rO.rev && rO2.gold === rO.gold && so2.gen === sb.gen && so2.tab === sb.tab, '舊版之後的操作（存檔、開場、補領）全部被拒：雲端存檔與操作權都沒變', { oTry, rO, rO2, so2 })
    s = await ST(B); ok(s.mine && !s.kicked, 'B 照常遊玩（舊版搶不回來）', s)
    // ── 5. 開啟時要求的最低版本：舊版在城鎮／登入畫面輪詢時看到 → 自動更新畫面；新版不受影響
    await SQL(`update public.game_config set v = jsonb_set(v, '{minv}', '{"prod":${newV},"beta":${newV}}'::jsonb) where k = 'seat'`)
    await evaluate(O, '(window.__game.rsPoll && window.__game.rsPoll(), 1)'); await evaluate(B, '(window.__game.rsPoll && window.__game.rsPoll(), 1)')
    const upd = await until(O, `!document.querySelector('#rsBlock').classList.contains('hidden')`, 60000)
    const oTxt = await evaluate(O, `document.querySelector('#rsBlock').innerText.replace(/\\s+/g, ' ').slice(0, 80)`)
    ok(upd && /更新/.test(oTxt), `舊版（?v=${oldV}）收到版本要求 ${newV} → 顯示更新畫面「${oTxt}」`, { upd, oTxt })
    ok(await evaluate(B, `document.querySelector('#rsBlock').classList.contains('hidden') && window.__game.gstate === 'town'`), `新版（?v=${newV}）不受影響`)
    // ── 6. 持有操作權的裝置：短暫斷線＋切到背景再回來 → 不會被踢、照常存檔
    const s6 = await seat(uid), b6 = await ST(B)
    await B.send('Network.enable'); await B.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await evaluate(B, `(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('offline')); return 1 })()`)
    await sleep(20000)
    await B.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await evaluate(B, `(() => { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false })); return 1 })()`)
    await sleep(8000); const t6 = Date.now(), rv6 = (await sv(uid)).rev
    await evaluate(B, `(async () => { const g = window.__game; g.setPut('set_test', Date.now()); g.persist(); await g.cloudPush(); return 1 })()`).catch(() => 0); await sleep(3000)
    const a6 = await ST(B), sAfter = await seat(uid), rv7 = (await sv(uid)).rev, net6 = await until(B, '!!(window.__game.NET.c && window.__game.NET.c.online)', 20000)
    ok(b6.mine && a6.mine && !a6.kicked && a6.st === b6.st && sAfter.gen === s6.gen && sAfter.tab === s6.tab && rv7 > rv6 && net6, '持有操作權的 B：斷線 20 秒＋切到背景再回來 → 沒被踢、操作權世代不變、存檔照常上傳、大廳重新連上', { b6, a6, s6, sAfter, rv6, rv7, net6 })

    const fl = await SQL(`select kind, sum(n)::int n, jsonb_agg(detail) d from public.asset_flags where user_id = '${uid}' group by kind`)
    ok(!fl.length, '整個過程沒有任何資產異常標記（換裝置、被取代、補領、重新整理都不算異常；dup_settle、run_sup、save_fix 都沒有）', fl)
} catch (e) { fail++; console.log('✗ 例外', String(e.stack || e).slice(0, 800)) } finally {
    for (const k of kids) try { k.kill() } catch (_) { }
    if (tmpWt) { await sleep(1500); try { execSync(`git worktree remove --force "${tmpWt}"`, { cwd: ROOT, stdio: 'ignore' }) } catch (_) { } }
}
console.log(`\n${fail ? '✗' : '✓'} ${pass} 通過、${fail} 失敗`)
process.exit(fail ? 1 : 0)
