// 預計正式開服（src/launch.js）畫面測試：無頭 Chrome＋本機靜態伺服器；後端請求全部在頁面裡攔下，不連任何線上服務。
//   node tools/test-launch.mjs [截圖資料夾]
// 驗證：登入畫面橫幅（開服前有、開服後沒有、內測服沒有）、封測前後的維護畫面、開服後的例行維護不受影響、公告彈窗、封測感謝畫面。
import { launch, evaluate } from './cdp.mjs'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), OUT = process.argv[2] || path.join(os.tmpdir(), 'oldland-launch'), WP = 5397, CP = 9397
fs.mkdirSync(OUT, { recursive: true })
let fails = 0; const ok = (c, m, x) => { if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x))) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), String(WP)], { stdio: 'ignore' })
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ol-launch-')), chrome = await launch({ port: CP, profile: prof })
async function tab(url, { w, h, m = 0, env = 'public', maint = null }) {
    const t = await (await fetch(`http://127.0.0.1:${CP}/json/new?about:blank`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r }); let id = 0; const wait = new Map(), errs = []
    ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id) { const f = wait.get(d.id); wait.delete(d.id); f && f(d.result || d) } else if (d.method === 'Runtime.exceptionThrown') errs.push((d.params.exceptionDetails.exception || {}).description || d.params.exceptionDetails.text) }
    const c = { errs, send: (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) }) }
    await c.send('Page.enable'); await c.send('Runtime.enable')
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        let C; Object.defineProperty(window, 'OL_CONFIG', { get: () => C, set: (v) => { C = Object.assign(v, { env: ${JSON.stringify(env)}, label: '', mqttOn: 'none', mqtt: '' }) } })
        const M = ${JSON.stringify(maint)}, F = window.fetch.bind(window), J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } })
        window.fetch = (u, o) => { const s = String(u && u.url || u); if (!/supabase\\.co/.test(s)) return F(u, o); if (/restart_state/.test(s)) return Promise.resolve(J({ now: Date.now(), gen: 1, min_v: 0, lock: 0, next: null, ops: M ? { mode: 'emergency', emg: false, pause: [], maint: M } : { mode: 'normal', pause: [] } })); return Promise.resolve(J({}, 400)) }
        window.WebSocket = class { constructor() { this.readyState = 3 } close() {} send() {} addEventListener() {} }
    })()` })
    await c.send('Page.navigate', { url })
    c.ev = (x) => evaluate(c, x); c.shot = async (n) => { await c.ev("document.getAnimations().forEach((a) => { try { a.finish() } catch (_) { } })"); fs.writeFileSync(path.join(OUT, n + '.png'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
    c.until = async (x, ms = 25000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) { try { if (await c.ev(x)) return true } catch (_) { } } return false }
    c.end = () => fetch(`http://127.0.0.1:${CP}/json/close/${t.id}`)
    return c
}
const U = (q) => `http://localhost:${WP}/index.html${q ? '?lnow=' + encodeURIComponent(q) : ''}`
const vis = (id) => `(() => { const e = document.getElementById('${id}'); return document.readyState === 'complete' && !!e && e.getClientRects().length > 0 })()`, txt = (id) => `document.getElementById('${id}').innerText`
const inView = (id) => `(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 })()`
const D = '2026-12-31T12:00:00+08:00', SIZES = { pc: { w: 1280, h: 720 }, land: { w: 740, h: 360, m: 1 }, port: { w: 375, h: 812, m: 1 } }
const cases = []
for (const [k, s] of Object.entries(SIZES)) cases.push(async () => {
    const c = await tab(U('2026-12-27T12:00:00+08:00'), s); const up = await c.until(vis('lgLaunch') + " && document.getElementById('lgMain').children.length > 1"); await sleep(1500)
    ok(up && /預計正式開服/.test(await c.ev(txt('lgLaunch'))) && /^倒數 4 天 00:00|^倒數 3 天 23:59/.test(await c.ev(txt('lgLaunchT'))), `登入畫面橫幅與倒數（${k}）`, up && await c.ev(txt('lgLaunch')))
    ok(await c.ev(inView('lgLaunch')), `橫幅完整在畫面內（${k}）`)
    ok(await c.ev(`(() => { const a = document.getElementById('lgLaunch').getBoundingClientRect(); return [...document.querySelectorAll('.lpanel')].every((p) => { const b = p.getBoundingClientRect(); return a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1 }) })()`), `橫幅不蓋住登入面板（${k}）`)
    await c.shot('login-' + k)
    await c.ev("document.getElementById('lgLaunch').click()"); await c.until("!!document.querySelector('.newsft')"); await sleep(300); await c.shot('news-' + k)
    ok(/《奧蘭德：倖存者》12\/31（四）中午 12:00 正式開服/.test(await c.ev("document.querySelector('#infoBody details[open]').innerText")), `點橫幅打開公告，第一則是開服公告（${k}）`)
    await c.ev("document.querySelector('.newsft').click()"); const a = await c.until("!!document.getElementById('ann') && document.querySelector('#ann .ahero img').complete"); await sleep(1800); await c.shot('popup-' + k)
    ok(a && /預計正式開服[\s\S]*2026\/12\/31（四）中午 12:00/.test(await c.ev(txt('ann'))), `彈窗內容（${k}）`)
    ok(!c.errs.length, `沒有程式錯誤（${k}）`, c.errs.slice(0, 2)); 
    await c.ev("document.getElementById('ann').remove()"); c.end()
})
// 封測感謝畫面：直接用 fin.js 的樣式與文字確認有開服時間（完整流程在 Beta 的「預覽倒數演出」）
ok(/OL_LAUNCH\.on \? `<div class="fe7">預計正式開服/.test(fs.readFileSync(path.join(ROOT, 'src', 'fin.js'), 'utf8')), '封測感謝畫面帶出預計正式開服時間')
const mt = (at, eta) => ({ id: 9, since: Date.parse(at), eta: Date.parse(eta), reason: '封測結束', msg: '刪檔封測已圓滿結束，感謝每一位冒險者。' })
for (const [k, s] of Object.entries(SIZES)) cases.push(async () => {
    const c = await tab(U('2026-12-28T10:00:00+08:00'), { ...s, maint: mt('2026-12-27T22:05:00+08:00', D) }); const up = await c.until(vis('rsLaunch')); await sleep(1500)
    const t = up ? await c.ev(txt('rsBlock')) : ''
    ok(/封測已結束/.test(t) && /預計正式開服/.test(t) && /2026\/12\/31（四）中午 12:00/.test(t) && /3 天 0[12]:/.test(t), `封測結束後的維護畫面（${k}）`, t)
    ok(!/進度與戰利品|恢復/.test(t), `不再說進度會保留、不顯示只有時分的恢復時間（${k}）`, t); ok(await c.ev(inView('rsLaunch')), `開服資訊完整在畫面內（${k}）`); ok(await c.ev(inView('rsAdmin')), `管理員登入按得到（${k}）`); await c.shot('maint-' + k); c.end()
})
cases.push(async () => { const c = await tab(U('2026-12-27T15:00:00+08:00'), { ...SIZES.pc, maint: mt('2026-12-27T14:50:00+08:00', '2026-12-27T15:30:00+08:00') }); await c.until(vis('rsLaunch')); await sleep(1200); const t = await c.ev(txt('rsBlock')); ok(/停機維護中/.test(t) && /進度與戰利品/.test(t) && /恢復|即將完成/.test(t) && /預計正式開服/.test(t), '封測中的臨時維護：原本的內容＋開服資訊', t); c.end() })
cases.push(async () => { const c = await tab(U('2026-12-31T12:05:00+08:00'), { ...SIZES.pc, maint: mt('2026-12-27T22:05:00+08:00', D) }); await c.until(vis('rsLaunch')); await sleep(1200); const t = await c.ev(txt('rsBlock')); ok(/開服準備中/.test(t) && !/0 天/.test(t), '過了開服時間、還沒開放：開服準備中', t); await c.shot('maint-late'); c.end() })
cases.push(async () => { const c = await tab(U('2027-01-05T12:00:00+08:00'), { ...SIZES.pc, maint: mt('2027-01-05T11:50:00+08:00', '2027-01-05T13:00:00+08:00') }); await c.until(vis('rsEta')); await sleep(1200); const t = await c.ev(txt('rsBlock')); ok(/停機維護中/.test(t) && !/開服|封測已結束/.test(t), '開服後的例行維護：不出現開服資訊', t); c.end() })
cases.push(async () => { const c = await tab(U('2026-12-31T12:00:05+08:00'), SIZES.pc); await c.until("document.getElementById('lgMain').children.length > 1"); await sleep(1200); ok(!(await c.ev(vis('lgLaunch'))), '開服後登入畫面的橫幅消失'); c.end() })
cases.push(async () => { const c = await tab(U(''), { ...SIZES.pc, env: 'internal' }); await c.until("document.getElementById('lgMain').children.length > 1"); await sleep(1200); ok(!(await c.ev(vis('lgLaunch'))) && !(await c.ev("OL_NEWS.some((n) => n.v === '1.25.12' && n.env !== 'public')")), '內測服不顯示開服橫幅與公告'); c.end() })
try { let i = 0; await Promise.all([0, 1, 2].map(async () => { while (i < cases.length) { const f = cases[i++]; try { await f() } catch (e) { ok(false, '測試中斷：' + e.message) } } })) }
finally { srv.kill(); chrome.kill(); await sleep(500); try { fs.rmSync(prof, { recursive: true, force: true }) } catch (_) { } }
console.log(fails ? `\n✗ ${fails} 項失敗` : '\n✓ 全部通過', OUT); process.exit(fails ? 1 : 0)
