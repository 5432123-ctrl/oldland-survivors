// 團本視窗：有免費次數時不顯示「無獎勵挑戰」；伺服器吃緊（流量等級 2）時視窗裡的按鈕不能長時間鎖住
//   node tools/qa/raid-ui.mjs <int|beta> <帳號> [local]   local＝把本機的 src/raid.js 換進線上網頁（部署前驗證）
import fs from 'node:fs'
import { open, ok, sleep, fails } from './lib.mjs'
const [st, no, loc] = process.argv.slice(2), P = await open(st, +no)
if (loc) {
    await P.c.send('Network.enable'); await P.c.send('Network.setCacheDisabled', { cacheDisabled: true }); await P.c.send('Network.setBypassServiceWorker', { bypass: true })
    await P.c.send('Fetch.enable', { patterns: [{ urlPattern: '*src/raid.js*' }] })
    P.c.on('Fetch.requestPaused', (e) => P.c.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: fs.readFileSync(new URL('../../src/raid.js', import.meta.url)).toString('base64') }))
    await P.go(); ok(await P.ev(`fetch('src/raid.js?x=1').then(() => performance.getEntriesByType('resource').some((e) => /raid\\.js/.test(e.name)))`), '載入本機的 raid.js')
}
await P.ev('(__game.RAID.open(), 1)'); await P.until('__game.RAID.R.known && __game.RAID.R.st && !__game.RAID.R.busy')
const seen = async (w) => P.ev(`(() => { const R = __game.RAID.R; if (${w} !== null) R.st.week = Object.assign({}, R.st.week, ${w}); R.html = ''; return [R.st.week.cost, R.st.week.dia, !!R.pay, !!document.querySelector('#raid .rnorw')] })()`)
let v = await seen('null'); ok(v[0] === 0 && !v[3], '還有免費次數：不顯示無獎勵提示', v)
const lock = async (lv) => { // 每 50 毫秒看一次按鈕能不能按，記下最長鎖住多久（流量等級由 server() 指定，重設計時避免被真的回應蓋掉）
    await P.ev(`(window.__k = setInterval(() => __game.RAID && OLAccount.flow().server(${lv}), 30), window.__m = 0, window.__s = 0, window.__j = setInterval(() => { const b = __game.RAID.R.busy, t = performance.now(); if (b) { __s = __s || t; __m = Math.max(__m, t - __s) } else __s = 0 }, 50), 1)`)
    await sleep(16000); const m = await P.ev('(clearInterval(__k), clearInterval(__j), OLAccount.flow().server(0), Math.round(__m))'); return m
}
const a = await lock(0), b = await lock(1), c = await lock(2); ok(Math.max(a, b, c) < 2500, '視窗按鈕最長鎖住（毫秒）：平時／吃緊／很吃緊', [a, b, c])
ok(!P.errs.length, '沒有程式錯誤', P.errs); await P.ev('(__game.RAID.close(), 1)').catch(() => 0); await P.close(); process.exit(fails() ? 1 : 0)
