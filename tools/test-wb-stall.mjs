// 世界 BOSS 戰鬥中連線卡死（T-RAIDNET）：本機 Chrome＋真正的頁面、中繼與世界 BOSS 服務，量多久恢復收到戰況。不連正式環境
//   先開 node tools/worldboss/wb-dev.mjs --web 5491 --pg 54651 --mq 18993，再跑 node tools/test-wb-stall.mjs [--web 5491]
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { launch, connect, evaluate } from './cdp.mjs'
const opt = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] }
const WEB = opt('web', '5491'), PORT = +opt('cdp', 9743), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0; const ok = (c, t, x) => { console.log(`${c ? '✓' : '✗'} ${t}`, x === undefined ? '' : JSON.stringify(x)); if (!c) bad++ }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wbst-')), ch = await launch({ port: PORT, profile: dir, w: 1100, h: 720 }), c = await connect(PORT), ev = (x) => evaluate(c, x)
const until = async (x, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return Date.now(); await sleep(50) } throw new Error('等不到：' + x) }
try {
    await c.send('Runtime.enable'); await c.send('Page.enable')
    // __dead()：現有的連線從此收不到、送不出；關閉要 10 秒後才通知（模擬網路卡死時的瀏覽器）
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const O = window.WebSocket, L = window.__ws = []; window.WebSocket = class extends O { constructor(...a) { super(...a); L.push(this) } }; window.__dead = () => { for (const s of L) if (s.readyState === 1) { const oc = s.onclose; s.onmessage = null; s.onclose = null; s.send = () => {}; s.close = () => setTimeout(() => oc && oc(), 10000) } } }` })
    await c.send('Page.navigate', { url: `http://localhost:${WEB}/beta/` }); await until(`window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1000)
    await ev('window.OLAccount.signIn(), 1').catch(() => { }); await until(`window.__game && window.__game.gstate === 'create'`)
    await ev(`(async () => { const g = window.__game; g.crPick('mage'); const i = document.querySelector('#crName'); i.value = '斷線${Date.now() % 10000}'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    await ev(`(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    await sleep(1500); await fetch(`http://127.0.0.1:${opt('pg', '54651')}/__role?email=tester@example.com&role=tester`) // Beta 頁只讓測試員進場
    await c.send('Page.navigate', { url: `http://localhost:${WEB}/beta/` }); await sleep(2000)
    await until(`(() => { const g = window.__game.gstate; if (g === 'menu' && !(window.__mt > Date.now() - 2000)) { window.__mt = Date.now(); dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })) } return g === 'town' })()`)
    console.log('排場次', await (await fetch(`http://localhost:${WEB}/__wb/go?in=20&gather=10&bots=0`)).text())
    await until(`(() => { const w = window.__game.WBOSS; if (!w.B) { if (!(window.__et > Date.now() - 3000)) { window.__et = Date.now(); w.poll(true); if (w.W.ev || w.W.info || 1) w.enter() } return false } return !!w.B.S })()`, 60000)
    const g = `window.__game.WBOSS.B`; await sleep(2500)
    ok(await ev(`performance.now() - ${g}.lastS < 1000`), '進場並持續收到戰況'); const n0 = await ev('window.__ws.length')
    await ev('window.__dead()'); const t0 = Date.now(); await sleep(1500)
    const back = await until(`performance.now() - ${g}.lastS < 300`, 90000) - t0
    ok(back < 6500 && await ev('window.__ws.length') === n0 + 1, '連線卡死：約 5 秒內恢復收到戰況，只重連一次', { 秒: +(back / 1000).toFixed(1), 重連: await ev('window.__ws.length') - n0 })
    await sleep(6000); ok(await ev('window.__ws.length') === n0 + 1 && await ev(`performance.now() - ${g}.lastS < 1000`), '恢復後穩定，沒有再重連')
} catch (e) { ok(false, String(e.stack || e), await ev(`(window.__game ? window.__game.gstate : '') + ' | ' + document.body.innerText.slice(0, 400)`).catch(() => '')) }
console.log(bad ? '失敗 ' + bad : '全部通過'); try { ch.kill() } catch (_) { } process.exit(bad ? 1 : 0)
