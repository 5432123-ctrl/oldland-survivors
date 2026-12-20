// 單一操作權開啟時的戰鬥結算回歸測試（v1.19.3 事故：結算被拒成「找不到函式」→ 用戶端改本機結算 →「存檔和伺服器的紀錄不一致」、
// 戰利品要重新登入才拿到、自動狩獵不能帶魂魄）。真實的用戶端頁面（無頭 Chrome）＋本機 PGlite 後台（tools/pg-mock.mjs），單一操作權開啟。
//   node tools/test-seat-settle.mjs [--root <要測的工作目錄>] [--prod-off]
//   --prod-off：正式站暫停單一操作權（seat.on.prod = off，Beta 照開）＝ 2026-12-20 暫停期間的正式站；本機頁面是正式站頻道
// 每一場之後檢查：伺服器自己結算了這一場（不是之後補領／作廢）、沒有改成本機結算、沒有存檔修正／裝備守恆異常、
// 用戶端的存檔與伺服器完全一致（金幣、背包、身上、暫存箱、版本號）＝戰利品立刻在背包，不必重新整理。
// 情境：手動出征 ×2（連續）、自動狩獵 ×3（連續）、自動狩獵帶魂魄 ×2（每場扣 1 張招魂幡、戰鬥中魂魄入體）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { launch, evaluate } from './cdp.mjs'

const HERE = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d }
const ROOT = path.resolve(arg('--root', HERE)), OFF = process.argv.includes('--prod-off'), SOUL = process.argv.includes('--soul') // --soul：只跑帶魂魄的自動狩獵（排查用）
const P = { db: 54795, web: 5795, a: 9795 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = []
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } }
const node = (args, cwd, env = {}) => { const p = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.on('data', () => { }); p.stderr.on('data', () => { }); kids.push(p); return p }
const waitHttp = async (u) => { for (let i = 0; i < 80; i++) { try { await fetch(u); return } catch (_) { await sleep(250) } } throw new Error('timeout ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'").replace(/mqtt:\s*'[^']*'/, "mqtt: ''")
const js = (body) => ({ responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(body).toString('base64') })
async function attach(port, web) {
    const t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page')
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
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    return c
}
const until = async (c, expr, ms = 20000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }
// 存檔的資產指紋：金幣、鑽石、背包／身上／暫存箱每一格（道具、數量、裝備識別碼、強化）
const FP = `(d) => JSON.stringify({ g: d.gold | 0, dia: d.dia | 0, bag: (d.bag || []).map((o) => o ? [o.k, o.n || 1, o.u || 0, o.e || 0] : 0), eq: Object.entries(d.eq || {}).filter((x) => x[1]).map(([s, o]) => [s, o.k, o.u || 0, o.e || 0]).sort(), box: (d.box || []).map((o) => o ? [o.k, o.n || 1, o.u || 0] : 0) })`
async function same(c, uid) {
    const s = (await SQL(`select rev, data from public.saves where user_id = '${uid}'`))[0]
    const loc = await evaluate(c, `(() => { const g = window.__game, f = ${FP}; return { rev: g.ACCT.rev, dirty: g.ACCT.dirty, fp: f(g.save) } })()`)
    const srv = new Function('return ' + FP)()(s.data)
    return { eq: loc.rev === s.rev && loc.fp === srv && !loc.dirty, rev: [loc.rev, s.rev], dirty: loc.dirty, diff: loc.fp === srv ? '' : { loc: loc.fp.slice(0, 300), srv: srv.slice(0, 300) } }
}
const flags = async (uid) => (await SQL(`select (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) from (select kind, sum(n)::int n from public.asset_flags where user_id = '${uid}' group by kind) q) fl, (select count(*)::int from public.save_anoms where user_id = '${uid}') an, (select count(*)::int from public.audit_log where action = 'save_fix' and target = '${uid}') fx`))[0]
const runRow = async (id) => (await SQL(`select id, outcome, settled_at is not null settled, tf, jsonb_array_length(loot)::int nloot, elites, kings, lords from public.runs where id = '${id}'`))[0]
// 推進一場到結束（同 tools/sim-hunt-live.js 的快速模式：伺服器場次的開始時間往前調，結算的時間檢查才會通過）
const FAST = `async (secs) => { const g = window.__game, G = g.G, tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; G.p.maxHp = G.p.hp = 380; g.calcStats()
    for (let k = 0; k < 80 && !G.run.id; k++) await new Promise((r) => setTimeout(r, 100))
    await fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q: "update public.runs set started_at = now() - interval '700 seconds' where id = '" + G.run.id + "'" }) })
    await fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q: "update public.hunt_runs set at = now() - interval '700 seconds' where run = '" + G.run.id + "'" }) })
    const pn = performance.now, lock = (f) => { performance.now = () => pn.call(performance) + 1e6; try { f() } finally { performance.now = pn } }
    let n = 0; const t0 = Date.now()
    while (g.G === G && !G.over && g.state !== 'over' && Date.now() - t0 < 600000) {
        if (g.state === 'levelup') lock(() => g.choose(g.HUNT.pickCard(g.choices)))
        else if (g.state === 'chest') lock(() => g.chestPick(g.HUNT.pickBuff(g.choices)))
        else if (g.state === 'wheel') { const W = g.WH; if (W.drawn && !W.n && !W.done) g.whGo(); else if (W.done && !W.paying) { const b = document.querySelector('#whBtn'); if (b && !b.disabled) b.click() } await new Promise((r) => setTimeout(r, 250)); continue } // 討伐寶箱：轉一次就收下（手動出征沒有自動狩獵幫忙按）
        else if (g.state === 'pause') { await new Promise((r) => setTimeout(r, 250)); continue }
        else g.update(1 / 30)
        if (secs && G.t > secs && !G.over) { G.p.hp = 0 } else if (!secs) { G.p.hp = Math.max(G.p.hp, G.p.maxHp * 0.6) } // secs：打到指定秒數讓這一場陣亡結束（陣亡也要正常結算）；0＝打到通關（自動狩獵陣亡會停止）
        if (++n % 60 === 0) await tick()
    }
    return { id: G.run.id, won: !!G.won, over: !!G.won || !!(G.p && G.p.dead) || !!G.over || !!G.quit, t: Math.round(G.t), tf: G.run.tf || '', nf: G.nf ? G.nf.k : '' } }`

try {
    node(['tools/pg-mock.mjs', String(P.db)], ROOT, { MOCK_EMAIL: 'seat-settle@example.test' }); node(['server.mjs', String(P.web)], ROOT)
    await waitHttp(`http://localhost:${P.db}/__state`); await waitHttp(`http://localhost:${P.web}/index.html`)
    const v = +(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/game\.js\?v=(\d+)/) || [])[1]
    console.log(`用戶端 ?v=${v}（${ROOT}）${OFF ? '　正式站暫停單一操作權' : ''}`)
    await SQL(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    await SQL(`insert into public.game_config (k, v) values ('seat', '${OFF ? '{"on":{"prod":"off","beta":"all"},"minv":{"beta":' + v + '}}' : '{"on":{"prod":"all","beta":"all"},"minv":{"prod":' + v + ',"beta":' + v + '}}'}'::jsonb) on conflict (k) do update set v = excluded.v`)
    kids.push(await launch({ port: P.a, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olsettle-')), w: 960, h: 540 }))
    const A = await attach(P.a, P.web)
    await A.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await sleep(4000)
    if ((await evaluate(A, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
    await evaluate(A, 'window.OLAccount.signIn()'); await sleep(5000)
    if (!(await until(A, 'window.OLAccount.user && window.__game && window.__game.ACCT.ready'))) throw new Error('登入失敗')
    if (!(await until(A, `window.__game.gstate === 'create'`))) throw new Error('沒有到建立角色')
    await evaluate(A, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '結算測試'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    await until(A, `window.__game.gstate === 'town'`)
    await evaluate(A, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); g.persist(); return 1 })()`)
    const uid = await evaluate(A, 'window.__game.ACCT.user.id')
    await until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 15000)
    if (OFF) { await sleep(3000); ok(!(await evaluate(A, 'window.__game.SEAT.on')), '正式站暫停單一操作權：這個頁面 SEAT.on = false') }
    else ok(await until(A, 'window.__game.SEAT.on && window.__game.SEAT.mine', 15000), '單一操作權開啟、這個頁面持有操作權')

    // 一場結束之後：等結算完成，檢查伺服器結算、存檔一致、沒有異常
    const after = async (label, r, extra = {}) => {
        if (!r.over) { ok(false, `${label}：這一場在時間內打完（測試推進不夠快，不是結算問題）`, r); return null }
        await until(A, `!!(window.__game.Gx && window.__game.Gx.over) && !document.querySelector('#btnMenu').disabled`, 60000)
        await until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 15000); await sleep(800)
        const row = await runRow(r.id), sm = await same(A, uid), fl = await flags(uid), ll = await evaluate(A, 'window.__game.LOOT_LOCAL')
        const shown = await evaluate(A, `(document.querySelector('#overLoot') || {}).innerText || ''`)
        ok(row && row.settled && ['win', 'dead', 'retreat'].includes(row.outcome) && !ll, `${label}：伺服器結算了這一場（${row && row.outcome}，戰利品 ${row && row.nloot} 筆）、沒有改成本機結算`, { row, ll, shown: shown.slice(0, 120) })
        ok(sm.eq, `${label}：用戶端存檔＝伺服器存檔（金幣、背包、身上、暫存箱、版本號都一致；戰利品不必重新整理就在背包）`, sm)
        ok(!fl.an && !fl.fx && !Object.keys(fl.fl).some((k) => ['save_fix', 'dup_settle', 'run_sup', 'drop_reject'].includes(k)), `${label}：沒有存檔修正、裝備守恆或重複結算的異常`, fl)
        ok(!/不一致|連不上伺服器|被伺服器拒絕/.test(shown), `${label}：結算畫面沒有錯誤提示`, shown.slice(0, 160))
        for (const [k, c] of Object.entries(extra)) ok(c, `${label}：${k}`)
        return row
    }
    const toTown = async () => { await evaluate(A, `(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return 1 })()`); await until(A, `window.__game.gstate === 'town'`, 20000); await sleep(2500); await until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 15000) }

    const huntOne = async (label, tf) => {
        if (!(await until(A, `window.__game.gstate === 'play' && !!(window.__game.Gx && window.__game.Gx.run && window.__game.Gx.run.id) && window.__game.Gx.run.hunt === 1`, 45000))) { ok(false, `${label}：自動狩獵開場`, await evaluate(A, '({ st: window.__game.gstate, why: window.__game.HUNT.HN.why, on: window.__game.HUNT.HN.on, ll: window.__game.LOOT_LOCAL })')); return null }
        const r = await evaluate(A, `(${FAST})(0)`)
        if (tf || SOUL) console.log('  　招魂條件', JSON.stringify(await evaluate(A, `(() => { const g = window.__game; return { tw: g.TFS.tw, on: g.TFS.on, un: [...g.TFS.un], pick: (g.save.set || {}).soul, ll: g.LOOT_LOCAL, hunt: (g.setOf().hunt || {}).nf, runTf: g.G && g.G.run && g.G.run.tf } })()`)))
        const row = await after(label, r, tf ? { [`魂魄入體（${tf}）、伺服器這一場記了魂魄`]: r.nf === tf && r.tf === tf } : { '伺服器開的就是這一場（自動狩獵場次）': true })
        if (tf) ok(row && row.tf === tf, `${label}：runs.tf = ${tf}`, row)
        return r
    }
    if (!SOUL) {
    // ── 1. 手動出征，連續兩場（第 1 場打到通關、第 2 場陣亡）
    for (let i = 1; i <= 2; i++) {
        await evaluate(A, `(() => { window.__game.startGame(0, 0); return 1 })()`); await until(A, `window.__game.gstate === 'play'`, 20000)
        const r = await evaluate(A, `(${FAST})(${i === 1 ? 0 : 60})`)
        await after(`手動出征第 ${i} 場`, r)
        await toTown()
        const sm = await same(A, uid); ok(sm.eq, `手動出征第 ${i} 場：回城後存檔仍一致（沒有被伺服器改寫）`, sm)
    }

    // ── 2. 自動狩獵，連續三場（不帶魂魄）
    await evaluate(A, `(async () => { await import('/tools/sim-hunt-live.js'); await huntLive.setup({ card: true }); return 1 })()`)
    await evaluate(A, `(() => { const g = window.__game; g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', runs: 0, min: 0, pot: false, nf: false }); g.HUNT.start(); return 1 })()`)
    for (let i = 1; i <= 3; i++) await huntOne(`自動狩獵第 ${i} 場`)
    await evaluate(A, `(() => { window.__game.HUNT.stop('manual'); return 1 })()`); await toTown()
    }

    if (SOUL) await evaluate(A, `(async () => { await import('/tools/sim-hunt-live.js'); await huntLive.setup({ card: true }); return 1 })()`)
    // ── 3. 自動狩獵帶魂魄（招魂）：收服一個魂魄、給 3 張招魂幡，連續兩場，每場扣 1 張、戰鬥中魂魄入體
    const tfc = (await SQL(`select v from public.game_config where k = 'tf'`))[0]
    await SQL(`insert into public.game_config (k, v) values ('tf', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = coalesce(public.game_config.v, '{}'::jsonb) || '{"on":{"prod":"all","beta":"all"}}'::jsonb`)
    const form = await evaluate(A, `Object.keys(window.__game.FORMS).find((k) => window.__game.FORMS[k].perm)`)
    const env = (await SQL(`select public._soul_env() e`))[0].e // 這裡沒有用戶端標頭：只用來看預設；實際寫兩站
    await SQL(`insert into public.tf_unlocks (user_id, form, env) values ('${uid}', '${form}', 'prod'), ('${uid}', '${form}', 'beta') on conflict do nothing`)
    await SQL(`insert into public.soul_tdia (user_id, sc) values ('${uid}', 3) on conflict (user_id) do update set sc = 3`).catch(() => 0)
    const scK = await evaluate(A, `window.__game.TFC ? window.__game.TFC.scroll : (window.OL_LOOT.CFG.tf || {}).scroll`)
    await evaluate(A, `(async () => { const g = window.__game; g.ACCT.dirty = true; await g.cloudPush(); return 1 })()`)
    await SQL(`update public.saves set data = jsonb_set(data, '{bag}', (select jsonb_agg(case when i = (select min(j) from jsonb_array_elements(data -> 'bag') with ordinality e(x, j) where x = 'null'::jsonb) then jsonb_build_object('k', '${scK}', 'n', 3) else x end order by i) from jsonb_array_elements(data -> 'bag') with ordinality e(x, i))), rev = rev + 1 where user_id = '${uid}'`)
    await evaluate(A, `window.__game.acctSync(false).then(() => 1)`); await sleep(2000)
    await evaluate(A, `(async () => { const g = window.__game; await g.tfSync(true); g.tfPickSet('${form}'); return 1 })()`); await sleep(1500)
    await until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 15000)
    const sc0 = await evaluate(A, `({ on: window.__game.TFS.on, has: window.__game.TFS.un.has('${form}'), tw: window.__game.TFS.tw, bag: window.__game.save.bag.filter((o) => o && o.k === '${scK}').reduce((a, o) => a + (o.n || 1), 0) })`)
    ok(sc0.on && sc0.has && ((sc0.tw && sc0.tw.sc >= 2) || sc0.bag >= 2), `招魂開放、已收服 ${form}、有招魂幡`, { sc0, env })
    const scN = async () => { const t = await evaluate(A, `window.__game.TFS.tw`); return t ? +t.sc : (await SQL(`select coalesce((select sum(coalesce((x->>'n')::int, 1)) from jsonb_array_elements(data -> 'bag') x where x->>'k' = '${scK}'), 0)::int n from public.saves where user_id = '${uid}'`))[0].n }
    const before = await scN()
    // 照玩家的操作：在狩獵視窗按「帶魂魄」再按開始（不直接改設定：v1.19.3 前這個按鈕只改記憶體，第一場帶魂魄開場時伺服器回來的存檔會把它蓋掉）
    await evaluate(A, `(() => { const g = window.__game; g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', runs: 0, min: 0, pot: false, nf: false }); g.persist(); g.HUNT.openWin(); return 1 })()`)
    await until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 15000); await sleep(500)
    ok(await evaluate(A, `(() => { const b = document.querySelector('#huntwrap [data-a="nf"]'); if (!b) return false; b.click(); return window.__game.setOf().hunt.nf === true })()`), '狩獵視窗按下「帶魂魄」')
    await evaluate(A, `(() => { document.querySelector('#huntwrap [data-a="go"]').click(); return 1 })()`)
    for (let i = 1; i <= 2; i++) { await huntOne(`自動狩獵帶魂魄第 ${i} 場`, form); ok(await evaluate(A, 'window.__game.setOf().hunt.nf === true'), `自動狩獵帶魂魄第 ${i} 場之後：「帶魂魄」設定還在（沒有被伺服器回來的存檔蓋掉）`) }
    await evaluate(A, `(() => { window.__game.HUNT.stop('manual'); return 1 })()`); await toTown()
    const used = before - await scN()
    ok(used === 2, `兩場各扣 1 張招魂幡（共 ${used} 張；沒有多扣、沒有作廢的場次）`, { before, used })
    const voids = (await SQL(`select count(*)::int n from public.runs where user_id = '${uid}' and outcome in ('void', 'claim')`))[0].n
    ok(voids === 0, '整個過程沒有任何場次被作廢或靠補領結算（每一場都由這個頁面正常結算）', voids)
    if (tfc) await SQL(`update public.game_config set v = '${JSON.stringify(tfc.v)}'::jsonb where k = 'tf'`)

    const fl = await flags(uid), sm = await same(A, uid)
    ok(!fl.an && !fl.fx && sm.eq, '最後：沒有任何存檔修正、裝備守恆異常；用戶端與伺服器存檔一致', { fl, sm })
} catch (e) { fail++; console.log('✗ 例外', String(e.stack || e).slice(0, 800)) } finally {
    for (const k of kids) try { k.kill() } catch (_) { }
}
console.log(`\n${fail ? '✗' : '✓'} ${pass} 通過、${fail} 失敗`)
process.exit(fail ? 1 : 0)
