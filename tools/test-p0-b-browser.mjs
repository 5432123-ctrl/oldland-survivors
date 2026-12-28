// P0-14／P0-16 瀏覽器實測：真的用戶端頁面（無頭 Chrome）＋本機 PGlite 後台：node tools/test-p0-b-browser.mjs
//   登入 → 加點 → 洗點 → 用金幣袋 → 開補給箱 → 整理背包 → 打一場到通關（含喝藥水）→ 重新整理頁面，每一步用戶端存檔都和伺服器相同、沒有任何存檔修正
//   ＋ 過期分頁（另一台裝置先動過）、伺服器還不認得的道具不會被丟掉。埠 54414～54416
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { launch, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'), P = { db: 54414, web: 54415, a: 54416 }, SHOT = process.env.SHOT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), kids = []
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 900)) } }
const node = (a, env = {}) => { const p = spawn(process.execPath, a, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' }); kids.push(p); return p }
const waitHttp = async (u) => { for (let i = 0; i < 200; i++) { try { await fetch(u); return } catch (_) { await sleep(300) } } throw new Error('timeout ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'").replace(/mqtt:\s*'[^']*'/, "mqtt: ''")
async function attach() {
    const t = (await (await fetch(`http://127.0.0.1:${P.a}/json/list`)).json()).find((x) => x.type === 'page'), ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), c = { errs: [], reqs: [], ws: [], want: [], send: (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) }) }
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); return d.error ? j(new Error(d.error.message)) : r(d.result) }
        if (d.method === 'Runtime.exceptionThrown') c.errs.push(((d.params.exceptionDetails.exception || {}).description || d.params.exceptionDetails.text || '').slice(0, 300))
        if (d.method === 'Network.webSocketCreated') c.ws.push(d.params.url)
        if (d.method === 'Runtime.consoleAPICalled' && d.params.args[0] && d.params.args[0].value === 'ws-want') c.want.push(d.params.args[1].value)
        if (d.method !== 'Fetch.requestPaused') return
        const e = d.params, u = new URL(e.request.url), s = (m2, p) => c.send(m2, { requestId: e.requestId, ...p }).catch(() => { })
        if (u.port === String(P.db) && e.request.method === 'POST' && /\/rpc\//.test(u.pathname)) c.reqs.push(u.pathname.split('/').pop())
        if (u.port === String(P.web) && /\/src\/config\.js$/.test(u.pathname)) return s('Fetch.fulfillRequest', { responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') })
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return s('Fetch.failRequest', { errorReason: 'BlockedByClient' })
        s('Fetch.continueRequest', {})
    }
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable')
    // Fetch 攔截管不到 WebSocket：非本機的一律改連不通的本機埠（mqtt 設成空字串也會退回公共中繼，所以一定要在這裡擋）；頁面想連去哪裡記在主控台（A.want），瀏覽器實際開的連線記在 A.ws
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { console.debug('ws-want', String(u)); super(/^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)[:/]/.test(u) ? u : 'ws://127.0.0.1:9/', p) } } }` })
    return c
}
const until = async (c, x, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, x).catch(() => false)) return true; await sleep(250) } return false }
const FP = `(d) => JSON.stringify({ g: d.gold | 0, dia: d.dia | 0, bag: (d.bag || []).map((o) => o ? [o.k, o.n || 1, o.u || 0, o.e || 0] : 0), eq: Object.entries(d.eq || {}).filter((x) => x[1]).map(([s, o]) => [s, o.k, o.u || 0, o.e || 0]).sort(), box: (d.box || []).map((o) => [o.k, o.n || 1, o.u || 0]) })`
let A, uid
const sv = async () => (await SQL(`select rev, data from public.saves where user_id = '${uid}'`))[0], cnt = (d, k) => [...d.bag, ...(d.box || [])].reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
const idle = () => until(A, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 30000)
const same = async (m) => {
    await idle(); const s = await sv(), l = await evaluate(A, `(() => { const g = window.__game, f = ${FP}; return { rev: g.ACCT.rev, fp: f(g.save) } })()`), f = new Function('return ' + FP)()(s.data)
    ok(l.rev === s.rev && l.fp === f, m + '：用戶端和伺服器的存檔相同', { l, s: f }); return s.data
}
const flags = async () => (await SQL(`select (select coalesce(jsonb_object_agg(kind, n), '{}'::jsonb) from (select kind, sum(n)::int n from public.asset_flags where user_id = '${uid}' group by kind) q) fl, (select count(*)::int from public.save_anoms where user_id = '${uid}') an, (select count(*)::int from public.audit_log where target = '${uid}' and action = 'save_fix') fx`))[0]
const give = async (sql) => { await idle(); await SQL(`update public.saves set data = ${sql}, rev = rev + 1 where user_id = '${uid}'`); await evaluate(A, `(window.__game.ACCT.dirty = false, window.__game.acctSync(false).then(() => 1))`); await sleep(1200); await idle() }
const click = (sel) => evaluate(A, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true })()`)
const shot = async (n) => { if (SHOT) fs.writeFileSync(path.join(SHOT, n + '.png'), Buffer.from((await A.send('Page.captureScreenshot')).data, 'base64')) }
const kill = setTimeout(() => { console.log('✗ 逾時'); for (const k of kids) try { k.kill() } catch (_) { } process.exit(1) }, 560000)
try {
    node(['tools/pg-mock.mjs', String(P.db)], { MOCK_EMAIL: 'p0b@example.test' }); node(['server.mjs', String(P.web)]); await waitHttp(`http://localhost:${P.db}/__state`); await waitHttp(`http://localhost:${P.web}/index.html`)
    await SQL(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    kids.push(await launch({ port: P.a, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olp0b-')), w: 1100, h: 640 })); A = await attach()
    await A.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await until(A, 'document.readyState === "complete" && window.OL_CONFIG && window.OLAccount && window.__game')
    if ((await evaluate(A, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
    await evaluate(A, '(window.OLAccount.signIn(), 1)').catch(() => 0); await sleep(4000)
    if (!(await until(A, `window.OLAccount && window.OLAccount.user && window.__game && window.__game.ACCT.ready && window.__game.gstate === 'create'`, 60000))) throw new Error('登入失敗')
    await evaluate(A, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '資產測試'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    await until(A, `window.__game.gstate === 'town'`); uid = await evaluate(A, 'window.__game.ACCT.user.id')
    await evaluate(A, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); g.persist(); return 1 })()`); await idle()
    await give(`data || jsonb_build_object('gold', 5000, 'uid', 400, 'job', jsonb_build_object('knight', '{"lv":20,"xp":0,"n":{},"load":null,"rs":1,"xv":2}'::jsonb), 'bag', jsonb_build_array('{"u":301,"k":"purse","n":2}'::jsonb, '{"u":302,"k":"nb_box"}'::jsonb, '{"u":303,"k":"pot_r","n":40}'::jsonb, '{"u":304,"k":"stone","n":9}'::jsonb, '{"u":305,"k":"zz_future","n":3}'::jsonb) || (select jsonb_agg(null::jsonb) from generate_series(1, 43)))`)
    let d = await same('拿到測試道具後')
    ok(await evaluate(A, `window.__game.save.bag.some((o) => o && o.k === 'zz_future' && o.n === 3)`), '這個版本不認得的道具：留在背包裡，沒有被丟掉')

    // ── 加點 → 洗點（照玩家的操作：技能樹 → 洗點 → 再按一次確認）
    const n = await evaluate(A, `(async () => { const g = window.__game; let n = 0; for (let k = 0; k < 6; k++) for (const id in g.NODES.knight) if (g.NODES.knight[id].cost && g.jobLearn('knight', id)) n++; return n })()`); await same(`學了 ${n} 級技能後`)
    ok(n > 0 && await evaluate(A, `window.__game.jobReset('knight') === false`), '帳號不能在本機洗點')
    await evaluate(A, `(window.__game.openJob({ tab: 'knight' }), 1)`); await sleep(400); await shot('job1')
    ok(await click('#job [data-reset]') && await click('#job [data-reset]'), '按下洗點、確認'); await until(A, `window.__game.save.job.knight.rs === 2`, 15000); d = await same('洗點後')
    ok(d.gold === 4500 && d.job.knight.rs === 2 && !Object.keys(d.job.knight.n).some((k) => ['sp'].includes(k)) && await evaluate(A, `window.__game.jobFree('knight') > 0 && !document.querySelector('#job').classList.contains('hidden')`), '洗點：收 100＋20×20＝500 金幣、點數退回、視窗留在原地', { gold: d.gold, j: d.job.knight })
    await shot('job2'); await evaluate(A, `(window.__game.closeJob(), 1)`)

    // ── 金幣袋（連點三下只送一次）→ 補給箱
    const act = (k) => `(() => { const g = window.__game, i = g.save.bag.findIndex((o) => o && o.k === '${k}'); if (i < 0) return false; (g.gearAct || window.__gearAct)('b' + i); return true })()`
    const c0 = A.reqs.length; for (let i = 0; i < 3; i++) await evaluate(A, act('purse')); await until(A, `window.__game.save.gold === 4700`, 15000); await sleep(600); d = await same('使用金幣袋後')
    ok(d.gold === 4700 && cnt(d, 'purse') === 1 && A.reqs.slice(c0).filter((x) => x === 'item_use').length === 1, '金幣袋：+200、少一個；連點不會重送', { g: d.gold, r: A.reqs.slice(c0) })
    await evaluate(A, act('nb_box')); await until(A, `!window.__game.save.bag.some((o) => o && o.k === 'nb_box')`, 15000); d = await same('開補給箱後'); ok(cnt(d, 'purse') === 2 && cnt(d, 'nb_box') === 0, '補給箱：打開後得到金幣袋', d.bag.filter(Boolean))
    // ── 搬動
    await evaluate(A, `(() => { const g = window.__game, b = g.save.bag, i = b.findIndex((o) => o && o.k === 'stone'); b[40] = b[i]; b[i] = null; b[41] = { u: ++g.save.uid, k: 'stone', n: 4 }; b[40].n -= 4; g.persist(); return 1 })()`); d = await same('搬動、拆開堆疊後'); ok(d.bag[40].n === 5 && d.bag[41].n === 4, '搬動與拆開照用戶端的位置保存')
    let f = await flags(); ok(!f.an && !f.fx && !f.fl.save_fix, '到這裡沒有任何存檔修正或異常', f)

    // ── 打一場到通關（喝 3 瓶），戰鬥中不送存檔以外的新請求
    const g0 = d.gold, p0 = cnt(d, 'pot_r'); await evaluate(A, `(() => { const o = window.OLAccount, f = o.rpc; o.rpc = async function (n, ...a) { const r = await f.call(o, n, ...a); if (n === 'run_settle' && r.ok) window.__sum = r.sum; return r }; window.__game.startGame(0, 0); return 1 })()`); await until(A, `window.__game.gstate === 'play' && window.__game.G.run && window.__game.G.run.id`)
    const c1 = A.reqs.length
    const r = await evaluate(A, `(async () => { const g = window.__game, G = g.G, tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
        G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; G.p.maxHp = G.p.hp = 380; g.calcStats(); G.pot.used.pot_r = 3
        await fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q: "update public.runs set started_at = now() - interval '420 seconds' where id = '" + G.run.id + "'" }) })
        const pn = performance.now, lock = (f) => { performance.now = () => pn.call(performance) + 1e6; try { f() } finally { performance.now = pn } }; let n = 0; const t0 = Date.now()
        while (g.G === G && !G.over && g.state !== 'over' && Date.now() - t0 < 300000) {
            if (g.state === 'levelup') lock(() => g.choose(g.HUNT.pickCard(g.choices))); else if (g.state === 'chest') lock(() => g.chestPick(g.HUNT.pickBuff(g.choices)))
            else if (g.state === 'wheel') { const W = g.WH; if (W.drawn && !W.n && !W.done) g.whGo(); else if (W.done && !W.paying) { const b = document.querySelector('#whBtn'); if (b && !b.disabled) b.click() } await new Promise((r) => setTimeout(r, 250)); continue }
            else if (g.state === 'pause') { await new Promise((r) => setTimeout(r, 250)); continue } else g.update(1 / 30)
            G.p.hp = Math.max(G.p.hp, G.p.maxHp * 0.6); if (++n % 60 === 0) await tick() }
        return { id: G.run.id, won: !!G.won, used: { ...G.pot.used }, got: { ...(G.pot.got || {}) }, gold: G.gold, t: Math.round(G.t) } })()`)
    const during = [...new Set(A.reqs.slice(c1))]
    await until(A, `!document.querySelector('#btnMenu').disabled`, 60000); await sleep(800); d = await same('通關結算後'); await shot('over')
    const row = (await SQL(`select outcome, extract(epoch from lord_at - started_at)::int ls from public.runs where id = '${r.id}'`))[0], ct = await evaluate(A, `(document.querySelector('#overStats .ctime') || {}).textContent || ''`), cr = (await SQL(`select secs from public.clear_records where user_id = '${uid}'`))[0], sm = await evaluate(A, 'window.__sum') || {}
    ok(r.won && row.outcome === 'win' && d.gold === g0 + sm.gold + (sm.clear | 0) + (sm.first | 0) + (sm.sold | 0), '打到通關：金幣＝原本＋這場的收入', { r, row, g: d.gold, g0 })
    ok(cnt(d, 'pot_r') + (sm.pots && sm.pots.pot_r || 0) - ((sm.pkeep && sm.pkeep.pot_r) || 0) === p0 && sm.pots && sm.pots.pot_r > 0, `喝掉的藥水由結算扣除（${p0} → ${cnt(d, 'pot_r')}）`, sm)
    ok(cr && Math.abs(cr.secs - row.ls) <= 1 && cr.secs === sm.cs && ct.startsWith(`${String(Math.floor(cr.secs / 60)).padStart(2, '0')}:${String(cr.secs % 60).padStart(2, '0')}`), `結算畫面的通關時間＝伺服器紀錄（${ct}）`, { cr, row: row.ls, ct })
    ok(!during.some((x) => ['item_use', 'job_reset', 'submit_clear'].includes(x)), '戰鬥中沒有新增的請求（' + during.join('、') + '）')
    f = await flags(); ok(!f.an && !f.fx && !f.fl.save_fix && !f.fl.gold_cap && !f.fl.pot_short, '整場沒有存檔修正、金幣裁減或藥水不足的異常', f)

    // ── 回城、重新整理頁面
    await evaluate(A, `(window.__game.enterTown(true), 1)`); await until(A, `window.__game.gstate === 'town'`); await sleep(1500); await same('回城後'); const before = await sv()
    await A.send('Page.reload'); await sleep(2500); await until(A, 'window.__game && window.__game.ACCT && window.__game.ACCT.ready', 60000); await sleep(1500); d = await same('重新整理後')
    ok(new Function('return ' + FP)()(d) === new Function('return ' + FP)()(before.data) && cnt(d, 'zz_future') === 3, '重新整理後資產完全沒變')

    // ── 過期分頁：別的裝置先用掉金幣袋，這一頁再用同一個
    await SQL(`select set_config('request.jwt.sub', '${uid}', false)`); await SQL(`update public.saves set data = jsonb_set(jsonb_set(data, '{gold}', to_jsonb((data ->> 'gold')::int + 200)), '{bag,0}', 'null'::jsonb), rev = rev + 1 where user_id = '${uid}'`)
    const s1 = await sv(); await evaluate(A, `(() => { const g = window.__game, i = g.save.bag.findIndex((o) => o && o.k === 'purse'); if (i >= 0) g.gearAct('b' + i); return 1 })()`); await sleep(3000); d = await same('過期的分頁使用道具後'); ok(d.gold === s1.data.gold && cnt(d, 'purse') === cnt(s1.data, 'purse'), '過期的分頁：沒有生效、換成伺服器的進度', { g: d.gold, s: s1.data.gold })
    f = await flags(); ok(!f.an && !f.fx, '最後：仍然沒有任何存檔修正', f)
    ok(A.want.length > 0 && A.ws.length >= A.want.length && A.ws.every((x) => /^ws:\/\/127\.0\.0\.1:9\//.test(x)), `隔離：頁面想開 ${A.want.length} 次對外的 WebSocket，全部被擋在本機（沒有連到任何中繼）`, { want: [...new Set(A.want)], ws: [...new Set(A.ws)] })
    ok(!A.errs.length, '整個過程頁面沒有程式錯誤', A.errs.slice(0, 5))
} catch (e) { fail++; console.log('✗ 例外', String(e.stack || e).slice(0, 900)) } finally { clearTimeout(kill); if (A) await Promise.race([A.send('Browser.close').catch(() => { }), sleep(3000)]); await sleep(500); for (const k of kids) try { k.kill() } catch (_) { } }
console.log(`\n${fail ? '✗' : '✓'} ${pass} 通過、${fail} 失敗`); process.exit(fail ? 1 : 0)
