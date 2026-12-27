// 封測自動關服（T-CLOSE）的真流程畫面測試：兩個真正的遊戲頁＋PGlite（正式的 SQL），只連 localhost。
//   node tools/test-cbt-close-ui.mjs [--shots 資料夾]
// 甲：訪客，在村莊；中途重新整理、並把本機時鐘撥慢 2 小時。乙：訪客，在副本戰鬥中。伺服器時間到 → 兩個人都進維護畫面，重新整理、再開也進不去。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : '', O = 90
let kA = () => { }, kB = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SQL = (q) => fetch(`http://localhost:${54371 + O}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const tmp = path.join(os.tmpdir(), 'ol-close-launch.js') // 今天測試時還沒到 12/27 22:00：只把封測結束時間提前，其餘是正式的 launch.js
fs.writeFileSync(tmp, fs.readFileSync(path.join(ROOT, 'src/launch.js'), 'utf8').replace("Date.parse('2026-12-27T22:00:00+08:00')", "Date.parse('2026-12-20T22:00:00+08:00')"))
const conf = (s) => s.replace("env: 'internal'", "env: 'public'").replace(/mqttOn: '[^']*'/, "mqttOn: 'none'")
const vis = (id) => `(() => { const e = document.getElementById('${id}'); return !!e && e.getClientRects().length > 0 })()`, txt = (id) => `document.getElementById('${id}').innerText`
try {
    const A = await boot({ port: O, limit: 260000, name: '關服甲', files: { 'launch.js': tmp }, conf }); kA = A.kill
    const B = await boot({ port: O + 1, share: O, limit: 220000, name: '關服乙', cls: 'mage', files: { 'launch.js': tmp }, conf }); kB = B.kill
    const a = (x) => evaluate(A.c, x), b = (x) => evaluate(B.c, x)
    const shot = async (P, n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
    const vp = (P, w, h) => P.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 800 })
    const poll = `(() => { window.dispatchEvent(new Event('online')); return 1 })()`
    for (const e of [a, b]) await e(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); window.__err = []; addEventListener('error', (e) => __err.push(e.message)); return 1 })()`)
    const r = await SQL(`select public._cbt_close_set('prod', now() + interval '62 seconds', now() + interval '4 days', true, 'CLOSE CBT', 50) r`); const at = Date.parse((r.rows || r)[0].r.at); ok(at > Date.now(), '排定 62 秒後關服，前 50 秒公布倒數')
    await b(`(() => { window.__game.start(0, 0); return 1 })()`); await B.until(`window.__game.gstate === 'play'`)
    await a(poll); await b(poll); await sleep(2500); ok(!await a(vis('rsBar')) && !await a(vis('rsCard')), '還沒到公布時間：畫面上沒有倒數')
    await A.until(vis('rsCard'), 40000); const lag = Date.now() - (at - 50000); ok(lag < 6000, `到公布時間自動出現倒數（晚 ${(lag / 1000).toFixed(1)} 秒，不用重新整理）`)
    const t = await a(txt('rsCard')); ok(/刪檔封測即將結束/.test(t) && /還沒綁定 Google/.test(t) && /距離封測結束還有/.test(t) && /2026\/12\/31（四）中午 12:00 正式開服/.test(t) && !/恢復/.test(t), '倒數公告：封測即將結束、提醒訪客綁定、預計正式開服', t)
    ok(await a(vis('rsBind')), '訪客看得到「綁定 Google 帳號」按鈕'); await vp(A, 1280, 720); await sleep(400); await shot(A, '1-countdown-pc'); await vp(A, 740, 360); await sleep(400); await shot(A, '2-countdown-land')
    ok(await a(`(() => { const r = document.getElementById('rsOk').getBoundingClientRect(), b = document.querySelector('#rsCard .box'); return r.bottom <= innerHeight + 1 || b.scrollHeight > b.clientHeight })()`), '手機橫向：按鈕看得到或可以捲動'); await vp(A, 375, 812); await sleep(400); await shot(A, '3-countdown-port'); await vp(A, 1280, 720)
    await a(`document.getElementById('rsOk').click()`); ok(await a(vis('rsBar')) && /封測結束倒數/.test(await a(txt('rsBar'))), '關掉公告後，倒數條一直留著', await a(txt('rsBar')))
    await b(poll); await B.until(vis('rsBar'), 40000); ok(true, '戰鬥中的玩家也看得到倒數條'); await sleep(300); await shot(B, '4-countdown-battle')
    // 重新整理＋把本機時鐘撥慢 2 小時：倒數照伺服器時間
    await A.c.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const D = Date, N = D.now; D.now = () => N() - 7200000; const F = function (...a) { return new.target ? (a.length ? new D(...a) : new D(D.now())) : new D(D.now()).toString() }; F.prototype = D.prototype; F.now = D.now; F.parse = D.parse; F.UTC = D.UTC; window.Date = F })()` })
    await a('window.__old = 1'); await A.c.send('Page.reload', {}); await A.until(`!window.__old && ${vis('rsBar')} && /^\\d/.test(document.getElementById('rsBarT').textContent)`, 30000)
    const left = await a(`(() => { const [m, s] = document.getElementById('rsBarT').textContent.split(':').map(Number); return m * 60 + s })()`), real = (at - Date.now()) / 1000; ok(Math.abs(left - real) < 3, `重新整理並把時鐘撥慢 2 小時：倒數仍是伺服器時間（畫面 ${left}、實際 ${real.toFixed(0)}）`)
    // 歸零
    while (Date.now() < at + 500) await sleep(200)
    await A.until(`${vis('rsBlock')} && /封測已結束/.test(${txt('rsBlock')})`, 45000); const ta = (Date.now() - at) / 1000; await B.until(`${vis('rsBlock')} && /封測已結束/.test(${txt('rsBlock')})`, 60000); const tb = (Date.now() - at) / 1000
    ok(true, `時間到：村莊的玩家 ${ta.toFixed(0)} 秒、戰鬥中的玩家 ${tb.toFixed(0)} 秒內進入維護畫面`); await sleep(1200)
    for (const [e, n] of [[a, '甲（時鐘慢 2 小時）'], [b, '乙']]) { const x = await e(txt('rsBlock')); ok(/預計正式開服/.test(x) && /2026\/12\/31（四）中午 12:00/.test(x) && /感謝/.test(x) && !/恢復|進度與戰利品/.test(x), `維護畫面：封測已結束、預計正式開服與倒數（${n}）`, x) }
    ok(await a(`document.getElementById('rsLaunchT').textContent`) .then((x) => { const m = /(\d+) 天 (\d+):(\d+)/.exec(x), w = (Date.parse('2026-12-31T12:00:00+08:00') - Date.now()) / 3600000; return !!m && Math.abs(+m[1] * 24 + +m[2] + +m[3] / 60 - w) < 0.05 }), '開服倒數也用伺服器時間校正')
    await shot(A, '5-closed-pc'); await vp(A, 740, 360); await sleep(400); await shot(A, '6-closed-land'); ok(await a(`(() => { const r = [...document.querySelectorAll('#rsBlock .box > *')].map((e) => e.getBoundingClientRect()).filter((x) => x.height); return r.every((x, i) => !i || x.top >= r[i - 1].bottom - 1) })()`), '手機橫向的維護畫面：文字沒有疊在一起'); await vp(A, 375, 812); await sleep(400); await shot(A, '7-closed-port')
    await B.c.send('Page.reload', {}); await B.until(`${vis('rsBlock')} && /封測已結束/.test(${txt('rsBlock')})`, 30000); ok(await b('window.__game.gstate') === 'menu', '再重新整理：還是維護畫面')
    const g = await b(`(async () => { document.getElementById('rsBlock').remove(); const q = async (f, a) => { try { return await window.OLAccount.rpc(f, a || {}) } catch (e) { return { err: e.message } } }; return [await q('run_start', { p_dungeon: 'goblin', p_diff: 0, p_cls: 'mage' }), await q('hunt_start', {})] })()`)
    ok(g.every((x) => x.err || x.ok === false), '把維護畫面硬拿掉，伺服器還是不讓遊玩', g)
    const S = await SQL(`select (select count(*) from public.runs where settled_at is null) open, (select count(*) from public.saves) saves`); const s = (S.rows || S)[0]; ok(+s.saves === 2, '關服後存檔都在', s); console.log('  · 還沒結算的場次', +s.open)
} catch (e) { console.error(e); bad++ } finally { kA(); kB() }
console.log(bad ? `${bad} 項失敗` : '全部通過'); process.exit(bad ? 1 : 0)
