// 血月降臨的預告（本機 Chrome；不連正式環境）：開場前 3 小時才出現、標明是預告、開放前沒有「前往裂隙」
//   先開 node tools/worldboss/wb-dev.mjs --web 5491 --pg 54651 --mq 18993，再跑 node tools/test-wb-notice.mjs [--web 5491] [--shots <資料夾>]
// 做法：把 wb_info 的回應換成指定的「距離開場幾秒」，看徽章、預告卡、聊天與橫幅。
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { launch, connect, evaluate } from './cdp.mjs'
const opt = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] }
const WEB = opt('web', '5491'), SHOTS = opt('shots', ''), PORT = 9741, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0; const ok = (c, t, x) => { console.log(`${c ? '✓' : '✗'} ${t}`, x === undefined ? '' : JSON.stringify(x)); if (!c) bad++ }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbn-')), ch = await launch({ port: PORT, profile: dir, w: 1100, h: 720 }), c = await connect(PORT), ev = (x) => evaluate(c, x)
const until = async (x, ms = 15000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return; await sleep(200) } throw new Error('等不到：' + x) }
const errs = []
try {
    await c.send('Runtime.enable'); await c.send('Page.enable'); c.on('Runtime.exceptionThrown', (e) => errs.push(String((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text).slice(0, 200)))
    const vp = (w, h, m) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
    await vp(1100, 720)
    // window.__t0：這一場的開場時間；wb_info 一律回「每週場、還沒建立場次、一般玩家」
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__t0 = 0; { const f = window.fetch; window.fetch = async (u, o) => { if (window.__t0 && String(u.url || u).includes('/rpc/wb_info')) return new Response(JSON.stringify({ ok: true, on: true, now: Date.now(), next: window.__t0, pre: 3600, cap: 50, can: true, ev: null, claim: [], tester: false }), { headers: { 'Content-Type': 'application/json' } }); return f(u, o) } }` })
    await c.send('Page.navigate', { url: `http://localhost:${WEB}/` }); await until(`window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1500)
    await ev('window.OLAccount.signInGuest()'); await until(`window.__game.gstate === 'create'`)
    await ev(`(async () => { const g = window.__game; g.crPick('mage'); const i = document.querySelector('#crName'); i.value = '預告${Date.now() % 10000}'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    await ev(`(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    await until(`window.__game.gstate === 'town' && !!document.querySelector('#wbChip')`)
    const at = async (sec) => { await ev(`(() => { const w = document.querySelector('#wbCard'); if (w) w.remove(); window.__t0 = Date.now() + ${sec} * 1000; window.__game.WBOSS.town(); return 1 })()`); await sleep(2600) }
    const see = () => ev(`(() => { const h = (s) => { const e = document.querySelector(s); return !e || !e.offsetParent ? null : e.textContent }, r = document.querySelector('#wbChip').getBoundingClientRect(), n = new Date(window.__t0); return { chip: h('#wbChip'), w: [Math.round(r.left), Math.round(r.right)], pv: h('#wbCard .pv'), cd: h('#wbCard .cd'), go: h('#wbCard .go'), d: h('#wbCard .d'), hm: n.getHours() + ':' + String(n.getMinutes()).padStart(2, '0') } })()`)
    const shot = async (n) => { if (!SHOTS) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const open = async () => { await ev(`(document.querySelector('#wbChip').click(), 1)`); await sleep(500) }
    let s
    for (const [n, sec] of [['28 小時', 100800], ['3 小時又 1 分', 10860]]) { await at(sec); s = await see(); ok(s.chip === null && s.pv === null, `開場前 ${n}：什麼都不顯示`, s.chip) }
    await at(10740); s = await see(); ok(s.chip && s.chip.startsWith('預告・血月降臨') && s.chip.includes(s.hm + ' 開放・還有 2:58:'), '開場前 2 小時 59 分：徽章寫明預告與開放時間', s.chip)
    ok(s.pv === null, '開場前 1 小時以上：不自動跳預告卡'); await open(); s = await see(); ok(s.pv === `活動預告・尚未開始｜${s.hm} 開放` && s.go === null && s.d.includes('還不能進入'), '點開預告卡：標明尚未開始、沒有「前往裂隙」', s); await shot('desktop-3h')
    await vp(375, 812, 1); await sleep(600); s = await see(); ok(s.w[0] >= 0 && s.w[1] <= 375, '手機直向：徽章沒有超出畫面', s.w); await shot('phone-card'); await ev(`(document.querySelector('#wbCard').remove(), 1)`); await sleep(300); await shot('phone-chip')
    await vp(740, 360, 1); await open(); await shot('land-card'); await vp(1100, 720)
    await at(1801); s = await see(); ok(s.pv && s.go === null, '開場前 30 分：自動跳出的卡也標明預告、沒有「前往裂隙」', s)
    const chat = await ev(`document.body.innerText.includes('【預告】血月已過中天') || [...document.querySelectorAll('*')].some((e) => !e.children.length && e.textContent.includes('【預告】血月已過中天'))`); ok(chat, '30 分鐘的聊天訊息有【預告】'); await shot('desktop-30m')
    await at(6); await open(); s = await see(); ok(s.pv && s.go === null, '開場前幾秒：仍是預告', s); await sleep(5500); s = await see(); ok(s.pv === null && s.cd === '裂隙已開啟' && s.go === '前往裂隙' && s.chip.includes('前往廣場'), '開放的那一刻：預告標示消失，「前往裂隙」才出現', s); await shot('desktop-open')
    ok(!errs.length, '沒有程式錯誤', errs)
} catch (e) { console.log('✗', e.stack); bad++ } finally { try { await c.send('Browser.close') } catch (_) { } ch.kill(); await sleep(800); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch (_) { } }
console.log(bad ? `失敗 ${bad}` : '全部通過'); process.exit(bad ? 1 : 0)
