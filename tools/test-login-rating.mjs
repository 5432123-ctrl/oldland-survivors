// 登入畫面：輔15級分級標示、條款連結、首次年齡提醒。無頭 Chrome＋本機靜態伺服器，後端請求全部在頁面裡攔下（不是真的登入）。
//   node tools/test-login-rating.mjs [截圖資料夾]
import { launch, evaluate } from './cdp.mjs'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), OUT = process.argv[2] || path.join(os.tmpdir(), 'oldland-rating'), WP = 5411, CP = 9411
fs.mkdirSync(OUT, { recursive: true })
let fails = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) fails++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : ' ' + JSON.stringify(x))) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), String(WP)], { stdio: 'ignore' })
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'ol-rating-')), chrome = await launch({ port: CP, profile: prof })
async function tab({ w, h, m = 0, seen = true, q = '', launchOn = true }) {
    const t = await (await fetch(`http://127.0.0.1:${CP}/json/new?about:blank`, { method: 'PUT' })).json(), ws = new WebSocket(t.webSocketDebuggerUrl)
    await new Promise((r) => { ws.onopen = r }); let id = 0; const wait = new Map(), errs = []
    ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id) { const f = wait.get(d.id); wait.delete(d.id); f && f(d.result || d) } else if (d.method === 'Runtime.exceptionThrown') errs.push((d.params.exceptionDetails.exception || {}).description || d.params.exceptionDetails.text) }
    const c = { errs, send: (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) }) }
    await c.send('Page.enable'); await c.send('Runtime.enable')
    await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
        ${seen ? "try { localStorage.setItem('ol_age15_seen', '1') } catch (_) { }" : "try { if (!sessionStorage.getItem('__c')) { sessionStorage.setItem('__c', '1'); localStorage.removeItem('ol_age15_seen') } } catch (_) { }"}
        let C; Object.defineProperty(window, 'OL_CONFIG', { get: () => C, set: (v) => { C = Object.assign(v, { env: 'public', label: '', mqttOn: 'none', mqtt: '' }) } })
        const F = window.fetch.bind(window), J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } })
        window.__sb = []; window.fetch = (u, o) => { const s = String(u && u.url || u); if (!/supabase\\.co/.test(s)) return F(u, o); __sb.push(s); if (/restart_state/.test(s)) return Promise.resolve(J({ now: Date.now(), gen: 1, min_v: 0, lock: 0, next: null, ops: null })); return Promise.resolve(J([])) }
        window.WebSocket = class { constructor() { this.readyState = 3 } close() {} send() {} addEventListener() {} }
    })()` })
    c.url = `http://localhost:${WP}/index.html?lnow=${encodeURIComponent(launchOn ? '2026-12-30T12:00:00+08:00' : '2026-12-31T13:00:00+08:00')}${q}`
    await c.send('Page.navigate', { url: c.url })
    c.ev = (x) => evaluate(c, x); c.shot = async (k) => fs.writeFileSync(path.join(OUT, k + '.png'), Buffer.from((await c.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    c.until = async (x, ms = 25000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) { try { if (await c.ev(x)) return true } catch (_) { } } return false }
    c.ready = () => c.until(`document.readyState === 'complete' && document.getElementById('lgMain') && document.getElementById('lgMain').children.length > 1 && document.querySelector('#lgRating img').complete`)
    c.end = () => fetch(`http://127.0.0.1:${CP}/json/close/${t.id}`)
    return c
}
// 直式可以捲動：每個元素先捲進畫面再量
const PROBE = `(() => {
    const R = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height } }, hit = (e) => { e.scrollIntoView({ block: 'center' }); const r = R(e), x = document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2); return !!x && (x === e || e.contains(x)) }
    const st = document.querySelector('.lstage'), $ = (q) => document.querySelector(q), seen = (e) => !!e && e.getClientRects().length > 0
    const port = getComputedStyle($('#lgRating')).position === 'relative', boxes = ['.lp1', '.lp2', '#lgRating', '#lgLaunch'].map($).filter(seen)
    st.scrollTop = 0; const top0 = Math.min(...boxes.map((e) => R(e).t))
    const over = []; for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) { const a = R(boxes[i]), b = R(boxes[j]); if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) over.push([boxes[i].className || boxes[i].id, boxes[j].className || boxes[j].id]) }
    const im = R($('#lgRating img')), rt = R($('#lgRating')), foot = R($('#lgFoot')), lp2 = R($('.lp2'))
    st.scrollTop = 1e5; const last = R($('#lgRating')); st.scrollTop = 0
    const links = [...document.querySelectorAll('#lgTerms a')], btns = [...document.querySelectorAll('#lgMain .btn')].filter(seen)
    const o = { port, over, top0, img: [im.w, im.h, $('#lgRating img').naturalWidth], inX: rt.l >= -1 && rt.r <= innerWidth + 1, inY: port ? last.b <= innerHeight + 1 : rt.t >= 0 && rt.b <= innerHeight + 1,
        foot: foot.t >= lp2.t - 1 && foot.b <= lp2.b + 1, footBox: [foot.h, lp2.h], links: links.map((a) => [a.textContent, a.href, a.target, hit(a)]), guard: [...document.querySelectorAll('.lgGuard, .lgGuard2')].filter(seen).length, btns: btns.map((b) => [b.textContent, hit(b)]), small: Math.min(...[...document.querySelectorAll('#lgTerms a, #lgRating p')].map((e) => parseFloat(getComputedStyle(e).fontSize))) }
    st.scrollTop = 0; return o })()`
const SIZES = { pc1920: { w: 1920, h: 1080 }, pc1366: { w: 1366, h: 768 }, pc1280: { w: 1280, h: 720 }, win1100: { w: 1100, h: 700 }, pad1024: { w: 1024, h: 768, m: 1 }, land932: { w: 932, h: 430, m: 1 }, land844: { w: 844, h: 390, m: 1 }, land667: { w: 667, h: 375, m: 1 }, port430: { w: 430, h: 932, m: 1 }, port390: { w: 390, h: 844, m: 1 }, port360: { w: 360, h: 640, m: 1 }, port320: { w: 320, h: 568, m: 1 }, pad768: { w: 768, h: 1024, m: 1 } }
const check = (o, k) => {
    ok(o.img[0] >= 59.5 && o.img[1] >= 59.5 && o.img[2] === 240, `標識 60px 以上、圖有載入（${k}）`, o.img)
    ok(o.inX && o.inY && o.top0 >= -1, `標示完整看得到（${k}）`, [o.inX, o.inY, o.top0]); ok(!o.over.length, `面板、標示、橫幅互不重疊（${k}）`, o.over)
    ok(o.foot, `「尚未登入」框的內容沒有超出（${k}）`, o.footBox); ok(o.links.length === 3 && o.links.every((x) => /^https:\/\/oldland\.tw\/(terms|rules|privacy)\.html$/.test(x[1]) && x[2] === '_blank' && x[3]), `三個條款連結都點得到（${k}）`, o.links)
    ok(o.guard === 1, `法定代理人說明剛好一處（${k}）`, o.guard); ok(o.btns.length > 0 && o.btns.every((x) => x[1]), `登入按鈕都點得到（${k}）`, o.btns); ok(o.small >= 10.5, `字級不小於 10.5px（${k}）`, o.small)
}
const cases = []
for (const [k, s] of Object.entries(SIZES)) for (const on of [true, false]) cases.push(async () => {
    const c = await tab({ ...s, launchOn: on }), kk = k + (on ? '' : '-開服後'); if (!await c.ready()) return ok(false, '載入 ' + kk, c.errs)
    await sleep(700); check(await c.ev(PROBE), kk); await c.shot(kk.replace('開服後', 'open')); ok(!c.errs.length, `沒有程式錯誤（${kk}）`, c.errs.slice(0, 2)); await c.end()
})
for (const k of ['pc1366', 'land667', 'port320']) cases.push(async () => {
    const c = await tab({ ...SIZES[k], seen: false }); await c.ready(); const vis = `(() => { const e = document.getElementById('ageNote'); return e.getClientRects().length > 0 })()`
    ok(await c.until(vis, 8000), `第一次開啟：出現年齡提醒（${k}）`); await c.shot('age-' + k)
    ok(await c.ev(`(() => { const r = document.getElementById('ageNoteOk').getBoundingClientRect(), b = document.querySelector('.agBox').getBoundingClientRect(); return r.bottom <= innerHeight && b.top >= 0 && b.bottom <= innerHeight + 1 && document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2).id === 'ageNoteOk' })()`), `提醒完整、按鈕點得到（${k}）`)
    await c.ev(`(window.__k = 0, addEventListener('keydown', () => { __k++ }), 1)`); await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', code: 'KeyX' }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX' })
    ok(await c.ev('__k') === 0, `提醒開著時按鍵不傳給遊戲（${k}）`); const sb = await c.ev('__sb.length'); await c.ev(`(document.getElementById('ageNoteOk').click(), 1)`); await sleep(300)
    ok(!await c.ev(vis) && await c.ev(`localStorage.getItem('ol_age15_seen')`) === '1' && await c.ev('__sb.length') === sb, `按「我知道了」關閉，只記在本機、沒有送出資料（${k}）`)
    await c.send('Page.reload'); await sleep(300); await c.ready(); await sleep(500); ok(!await c.ev(vis), `重新開啟不再出現（${k}）`); await c.ev(`localStorage.removeItem('ol_age15_seen')`); await c.end()
})
for (const f of cases) await f()
// 已登入：帳號狀態較長的那句也放得下，條款連結還在
for (const k of ['pc1920', 'pc1280', 'land667', 'port360']) { const c = await tab(SIZES[k]); await c.ready(); await sleep(500)
    await c.ev(`(() => { document.querySelector('#lgFoot').classList.add('in'); document.querySelector('#lgWho').textContent = '👤 訪客帳號'; const s = document.querySelector('#lgState'); s.className = 'warn'; s.textContent = '⚠ 還沒綁定 Google：無痕視窗關閉、清除瀏覽器資料或換手機，就找不回這個角色' })()`)
    const o = await c.ev(PROBE); ok(o.foot && o.links.every((x) => x[3]) && !o.over.length, `已登入、有綁定提醒時：框內放得下、連結點得到（${k}）`, [o.footBox, o.links, o.over]); await c.shot('in-' + k); await c.end() }
// 離線（Service Worker）：第二次開啟後斷網，標識仍在
{ const c = await tab({ ...SIZES.port390, q: '&sw=1' }); await c.ready(); await c.until('navigator.serviceWorker && navigator.serviceWorker.controller', 15000); await c.send('Page.reload'); await sleep(500); await c.ready(); await c.until(`caches.open('ol-misc').then((x) => x.match(new URL('assets/ui/app/tw-rating-15.2bdc07ac.png', location.href))).then((x) => !!x)`, 15000); await sleep(1500)
  srv.kill(); await sleep(500); await c.send('Page.reload'); await sleep(1500); const up = await c.until(`document.querySelector('#lgRating img') && document.querySelector('#lgRating img').naturalWidth === 240`, 15000)
  ok(up, '斷網後開啟：標識圖仍在（模擬，非實機 PWA）'); await c.shot('offline'); await c.end() }
console.log(`${n - fails}/${n} 通過　${OUT}`); try { srv.kill() } catch (_) { } await chrome.close?.(); process.exit(fails ? 1 : 0)
