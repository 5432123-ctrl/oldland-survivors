// 在線人數（T-ONLINE）端對端測試：PGlite＋server.mjs＋兩個真正的 Chrome（一個在村莊看人數、一個自動狩獵）＋本機 MQTT broker。不連任何正式環境。
//   node tools/test-online.mjs --case throttle [--port 10]   背景每分鐘只醒一次：一直計入、後來才進來的人也算得到、沒有位置封包；停止狩獵後移除（約 5 分鐘）
//   node tools/test-online.mjs --case freeze   [--port 20]   網頁凍結：時間到離線、恢復後自動上線、關頁立刻移除（約 5 分鐘）
//   node tools/test-online.mjs --case idle     [--port 30]   沒有狩獵、只是把分頁切到背景：不送在線訊號，60 秒後離線（規則不變，約 2.5 分鐘）
// 三種情況互不相依，可以同時跑（換 --port）。沒有涵蓋：實體手機、真的 mosquitto。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHROME, connect, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const CASE = opt('case', 'throttle'), O = +opt('port', 0), P = { db: 54671 + O, web: 5621 + O, cdp: 9681 + O, mq: 5971 + O, cdp2: 9781 + O }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (opt('ports', '')) [P.db, P.web, P.cdp, P.cdp2, P.mq] = opt('ports', '').split(',').map(Number) // --ports 資料庫,網頁,除錯1,除錯2,中繼
const kids = [], dirs = []; let bad = 0
const ok = (c, t, x) => { console.log(`[${CASE}] ${c ? '✓' : '✗'} ${t}`, x === undefined ? '' : typeof x === 'string' ? x : JSON.stringify(x)); if (!c) bad++ }
const done = (code) => { for (const k of kids) try { k.kill() } catch (_) { } for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch (_) { } process.exit(code) }
setTimeout(() => { console.log(`[${CASE}] ✗ 逾時`); done(2) }, 12 * 60000)
// ── broker：QoS 0、轉送、遺囑、keepalive 1.5 倍
const socks = new Set(), LOG = [] // LOG：[時間, 大廳代號, 種類 pos／away／beat／leave／conn／cut, 位元組]
const kind = (v) => !v ? 'leave' : /^[[CNLQ]/.test(v) ? 'pos' : v[0] === 'A' ? 'away' : v[0] === 'H' ? 'beat' : '?'
const frame = (a) => { const n = a.length; return Buffer.concat([n < 126 ? Buffer.from([0x82, n]) : Buffer.from([0x82, 126, n >> 8, n & 255]), a]) }
function route(topic, pl) {
    const m = /\/p\/([^/]+)$/.exec(topic); if (m) LOG.push([Date.now(), m[1], kind(pl.toString()), pl.length])
    const tb = Buffer.from(topic), body = Buffer.concat([Buffer.from([tb.length >> 8, tb.length & 255]), tb, pl]), len = []; let n = body.length; do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; len.push(d) } while (n)
    const f = frame(Buffer.concat([Buffer.from([0x30, ...len]), body])); for (const s of socks) if ([...s.subs].some((t) => t === topic || (t.endsWith('/#') && topic.startsWith(t.slice(0, -1))))) s.write(f)
}
http.createServer().on('upgrade', (q, s) => {
    s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: mqtt\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n')
    s.subs = new Set(); let b = Buffer.alloc(0), last = Date.now(), will = null, clean = false, ka = 60, id = ''
    const tm = setInterval(() => { if (will && Date.now() - last > ka * 1500) { LOG.push([Date.now(), id, 'cut', 0]); s.destroy() } }, 500), str = (y, o) => { const n = y.readUInt16BE(o); return [y.subarray(o + 2, o + 2 + n), o + 2 + n] }
    s.on('data', (d) => { b = Buffer.concat([b, d]); for (;;) {
        if (b.length < 2) return; let n = b[1] & 127, o = 2; if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); o = 4 }
        if (b.length < o + 4 + n) return; const m = b.subarray(o, o + 4), p = Buffer.from(b.subarray(o + 4, o + 4 + n)); for (let i = 0; i < n; i++) p[i] ^= m[i % 4]
        const op = b[0] & 15; b = b.subarray(o + 4 + n); if (op === 8) { s.end(); return } if (op !== 2) continue
        last = Date.now(); let i = 1, x; do x = p[i++]; while (x & 128); const ty = p[0] >> 4, y = p.subarray(i)
        if (ty === 1) { ka = y.readUInt16BE(8); const [, o1] = str(y, 10), [wt, o2] = str(y, o1), [wm] = str(y, o2); will = [wt.toString(), Buffer.from(wm)]; id = will[0].split('/').pop(); LOG.push([Date.now(), id, 'conn', ka]); socks.add(s); s.write(frame(Buffer.from([0x20, 2, 0, 0]))) }
        else if (ty === 8 || ty === 10) { let o = 2; while (o < y.length) { let t; [t, o] = str(y, o); if (ty === 8) { s.subs.add(t.toString()); o++ } else s.subs.delete(t.toString()) } if (ty === 8) s.write(frame(Buffer.from([0x90, 3, y[0], y[1], 0]))) }
        else if (ty === 12) s.write(frame(Buffer.from([0xD0, 0]))); else if (ty === 14) clean = true
        else if (ty === 3) { const [t, o] = str(y, 0); route(t.toString(), Buffer.from(y.subarray(o))) }
    } }); s.on('error', () => { }); s.on('close', () => { clearInterval(tm); socks.delete(s); if (will && !clean) route(...will) })
}).listen(P.mq, '127.0.0.1')
const up = async (u) => { for (let i = 0; i < 400; i++) { try { await fetch(u); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時 ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
async function page(port, name, cls, thr) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olon-')); dirs.push(dir)
    kids.push(spawn(CHROME, [`--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, '--window-size=1100,740', '--mute-audio', '--disable-features=CalculateNativeWinOcclusion', ...(thr ? ['--enable-features=IntensiveWakeUpThrottling:grace_period_seconds/10'] : []), '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' }))
    await up(`http://127.0.0.1:${port}/json/version`); const c = await connect(port), ev = (x) => evaluate(c, x), errs = []
    const until = async (x, ms = 40000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(200) } throw new Error(name + ' 等不到：' + x) }
    const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'").replace(/mqtt: '[^']*'/, "mqtt: ''")
    c.on('Fetch.requestPaused', (e) => { const u = new URL(e.request.url), id = { requestId: e.requestId }; (u.hostname !== 'localhost' ? c.send('Fetch.failRequest', { ...id, errorReason: 'BlockedByClient' }) : u.pathname === '/src/config.js' ? c.send('Fetch.fulfillRequest', { ...id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') }) : c.send('Fetch.continueRequest', id)).catch(() => { }) })
    c.on('Runtime.exceptionThrown', (e) => errs.push(String(e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text).slice(0, 200)))
    await c.send('Runtime.enable'); await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super('ws://127.0.0.1:${P.mq}/mqtt', p) } } }` }) // 所有即時連線一律接本機 broker
    const X = { c, ev, until, errs, load: async () => { await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await until(`window.OL_CONFIG && window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1500) } }
    await X.load(); if (await ev('window.OL_CONFIG.supabaseUrl') !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
    await ev('window.OLAccount.signInGuest()'); await until(`window.__game.gstate === 'create'`)
    await ev(`(async () => { const g = window.__game; g.crPick('${cls}'); const i = document.querySelector('#crName'); i.value = '${name}'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`); await until(`window.__game.gstate === 'town'`)
    await ev(`(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    await until('!!window.__game.SK.kid && window.__game.NET.c.online'); X.id = await ev('window.__game.NET.id'); X.port = port
    X.n = () => ev(`(window.__game.townHud(), +(/(\\d+)/.exec(document.querySelector('#townNet').textContent) || [0, 0])[1])`)
    X.hide = async () => { X.tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json(); await sleep(300); if (!await ev('document.hidden')) throw new Error('沒有真的進背景') }
    X.show = async () => { await fetch(`http://127.0.0.1:${port}/json/close/${X.tab.id}`); await c.send('Page.bringToFront') }
    return X
}
try {
    kids.push(spawn(process.execPath, ['tools/pg-mock.mjs', String(P.db)], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, MOCK_EMAIL: 'online@example.test' } }), spawn(process.execPath, ['server.mjs', String(P.web)], { cwd: ROOT, stdio: 'ignore' })); await up(`http://localhost:${P.db}/__state`); await up(`http://localhost:${P.web}/index.html`)
    const V = await page(P.cdp, '看守人', 'mage'), H = await page(P.cdp2, '背景獵人', 'knight', CASE === 'throttle')
    const seen = (k, a) => LOG.filter((x) => x[1] === H.id && x[2] === k && x[0] >= a), until = async (n, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await V.n() === n) return (Date.now() - t) / 1000; await sleep(500) } return -1 }
    const hold = async (n, ms) => { const t = Date.now(), out = []; while (Date.now() - t < ms) { const k = await V.n(); if (k !== n) out.push([Math.round((Date.now() - t) / 1000), k]); await sleep(1000) } return out }
    ok(await until(2, 15000) >= 0, '兩個人都在村莊：在線 2 人')
    if (CASE !== 'idle') {
        await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`); await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select p.id, 'goblin', 0 from public.profiles p on conflict do nothing`)
        await H.ev(`(async () => { const g = window.__game; g.ACCT.firsts = g.ACCT.firsts || new Set(); g.ACCT.firsts.add('goblin@0'); await g.HUNT.sync(true); g.setPut('hunt', { st: 'atk', sp: 1, pot: false, nf: false, runs: 0, min: 0 }); g.HUNT.start(); return 1 })()`); await H.until(`window.__game.state === 'play' && !!window.__game.G.run.id`)
        await H.ev(`(() => { const g = window.__game; setInterval(() => { if (g.G && g.G.p && g.G.run && g.G.run.hunt) { g.G.p.maxHp = 1e6; g.G.p.hp = 1e6 } }, 200); return 1 })()`); await sleep(3000)
        ok(await V.n() === 2, '前景自動狩獵：計入')
    }
    let a = Date.now(); await H.hide()
    if (CASE === 'idle') { const off = await until(1, 80000); ok(off > 50 && off < 70, '沒有狩獵、分頁在背景：60 秒後離線（規則不變）', off + ' 秒'); ok(!seen('beat', a).length, '沒有送在線訊號'); await H.show(); const s = await until(2, 5000); ok(s >= 0, '回到前景：自動恢復', s + ' 秒') }
    if (CASE === 'throttle') {
        const g0 = await H.ev('Math.round(window.__game.HUNT.HN.secs + window.__game.HUNT.HN.runSecs)'), miss = await hold(2, 200000), bt = seen('beat', a), g1 = await H.ev('Math.round(window.__game.HUNT.HN.secs + window.__game.HUNT.HN.runSecs)')
        ok(!miss.length, '背景狩獵 200 秒：每一秒都計入', miss.slice(0, 5)); ok(g1 - g0 > 100, '狩獵有在推進', `${g1 - g0} 秒`)
        ok(bt.length >= 2 && bt.length <= 5 && Math.max(...bt.map((x) => x[3])) <= 32 && !seen('pos', a).length, '在線訊號少而小，沒有位置封包', `${bt.length} 則、每則 ${bt[0] && bt[0][3]} 位元組，第 ${bt.map((x) => Math.round((x[0] - a) / 1000))} 秒`)
        ok(!seen('cut', a).length, '背景連線沒有被 broker 切斷')
        ok(await V.ev(`!window.__game.NET.others.has('${H.id}')`), '村莊的角色照原本規則在 60 秒後移除（和人數分開）')
        await V.load(); await V.ev(`window.OLAccount && document.querySelector('#btnTown, #btnStart, #btnPlay') ? 1 : 0`); await V.ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.offsetParent && /進入遊戲/.test(x.textContent)); if (b) b.click(); return !!b })()`)
        await V.until(`window.__game.gstate === 'town' && window.__game.NET.c && window.__game.NET.c.online`); const s = await until(2, 70000); ok(s >= 0 && s < 20, '後來才進來的人：很快算到背景狩獵的人', s + ' 秒')
        a = Date.now(); await H.ev(`(window.__game.HUNT.stop('user'), 1)`); const off = await until(1, 130000); ok(off > 0, '背景中停止狩獵：不再計入', off + ' 秒'); await sleep(1000); ok(await V.n() === 1 && !seen('beat', a).length, '停止後不再送在線訊號')
    }
    if (CASE === 'freeze') {
        await sleep(32000); ok(seen('beat', a).length >= 1 && await V.n() === 2, '背景狩獵中：計入'); await H.c.send('Page.setWebLifecycleState', { state: 'frozen' }); const off = await until(1, 175000); ok(off > 100 && off <= 152, '長時間凍結：離線', `凍結後 ${off} 秒`)
        await H.c.send('Page.setWebLifecycleState', { state: 'active' }); await H.show(); const s = await until(2, 8000); ok(s >= 0 && s < 5, '恢復執行：自動回到在線', s + ' 秒'); await sleep(12000); ok(await V.n() === 2, '補打期間與之後：仍在線')
        await H.hide(); await sleep(75000); ok(await V.n() === 2, '再次進背景狩獵 75 秒：計入'); const pg = (await (await fetch(`http://127.0.0.1:${H.port}/json/list`)).json()).find((t) => t.url.includes('localhost')); await fetch(`http://127.0.0.1:${H.port}/json/close/${pg.id}`); const cl = await until(1, 70000); ok(cl >= 0 && cl < 5, '關掉網頁：立刻離線', cl + ' 秒')
    }
    ok(!V.errs.length && !H.errs.length, '兩邊都沒有例外', [...V.errs, ...H.errs].slice(0, 4))
    console.log(`[${CASE}] ${bad ? bad + ' 項失敗' : '全部通過'}`)
} catch (e) { console.log(`[${CASE}] ✗ ${e.message}`); bad++ } finally { done(bad ? 1 : 0) }
