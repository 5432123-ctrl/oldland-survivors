// 村莊衝刺：兩個真的遊戲用戶端經過中繼互看（先 node tools/raid-lag/rig.mjs up）。A 按真的鍵盤，量 B 看到的動作與位置、A 送出的頻率。
//   node tools/raid-lag/dash-e2e.mjs [--shots 資料夾]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, connect, evaluate } from '../cdp.mjs'
const WEB = 5280, BR = 18883, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), i0 = process.argv.indexOf('--shots'), SHOTS = i0 > 0 ? process.argv[i0 + 1] : ''
const probe = fs.readFileSync(new URL('./probe.js', import.meta.url), 'utf8'), kids = []; let bad = 0
const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t, v ? '' : JSON.stringify(x)); if (!v) bad++ }
const until = async (c, x, ms = 40000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, x).catch(() => 0)) return; await sleep(200) } throw new Error('等不到 ' + x) }
async function player(n, cls, name) {
    const port = 9460 + n; kids.push(await launch({ port, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'oldash-')), w: 1100, h: 700 })); const c = await connect(port)
    await c.send('Page.enable'); await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }); await c.send('Page.addScriptToEvaluateOnNewDocument', { source: probe.replaceAll('__INST__', 'D' + n).replaceAll('__BPORT__', String(BR)) })
    await c.send('Page.navigate', { url: `http://localhost:${WEB}/index.html` }); await until(c, `window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1500)
    await evaluate(c, 'window.OLAccount.signInGuest()'); await until(c, `__game.gstate === 'create'`)
    await evaluate(c, `(async () => { __game.crPick('${cls}'); const i = document.querySelector('#crName'); i.value = '${name}'; i.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 1500)); [...document.querySelectorAll('#create button')].find((b) => b.offsetWidth && b.textContent.includes('啟程')).click() })()`)
    await until(c, `__game.gstate === 'town' && __game.NET.c && __game.NET.c.online`); await sleep(2500); await evaluate(c, `(__game.Q.dlg = false, 1)`); return c
}
const key = (c, type, code) => c.send('Input.dispatchKeyEvent', { type, code, key: code === 'Space' ? ' ' : code.slice(3).toLowerCase(), windowsVirtualKeyCode: code === 'Space' ? 32 : code.charCodeAt(3) })
try {
    const [A, M, B] = await Promise.all([player(1, 'knight', '衝刺騎士'), player(2, 'mage', '閃現法師'), player(3, 'knight', '旁觀勇者')])
    await evaluate(B, `(() => { __game.T.p.x = 950; __game.T.p.y = 900; return 1 })()`)
    for (const [c, nm, cls] of [[A, '衝刺騎士', 'k'], [M, '閃現法師', 'm']]) {
        await until(B, `[...__game.NET.others.values()].some((o) => o.name === '${nm}')`)
        await evaluate(c, `(() => { const g = __game; g.T.p.x = 720; g.T.p.y = 1010; const N = g.NET.c, p0 = N.pub; if (!N.__w) { N.__w = 1; N.pub = (s, m) => { if (s[0] === 'p') window.__tx.push([performance.now(), JSON.parse(m)[3]]); return p0(s, m) } } window.__tx = []; return 1 })()`); await sleep(1200)
        const walk = async (dash) => { await evaluate(c, `(__game.T.p.x = 720, __game.T.p.y = 1010, __tx.length = 0, 1)`); const t = Date.now(); let d = 1, n = 0; while (Date.now() - t < 9000) { const k = d ? 'KeyD' : 'KeyA'; d ^= 1; await key(c, 'keyDown', k); for (let i = 0; i < 6; i++) { if (dash) { await key(c, 'keyDown', 'Space'); await key(c, 'keyUp', 'Space') } await sleep(250) } await key(c, 'keyUp', k) } return evaluate(c, `(() => { let e = 0, p = 0; for (const [, s] of __tx) { if (s === 2 && p !== 2) e++; p = s } return { pps: +(__tx.length / ((__tx[__tx.length - 1][0] - __tx[0][0]) / 1000)).toFixed(2), dashes: e } })()`) }
        const w = await walk(false)
        await evaluate(B, `(() => { const o = [...__game.NET.others.values()].find((o) => o.name === '${nm}'); window.__r = { roll: 0, n: 0, bl: 0, gap: 0 }; let d0 = 0, b0 = 0, x0 = o.x; clearInterval(window.__iv); window.__iv = setInterval(() => { if (o.dashT > d0 + 0.1) __r.n++; if (o.blT > b0 + 0.1) __r.bl++; d0 = Math.max(0, o.dashT || 0); b0 = Math.max(0, o.blT || 0); __r.gap = Math.max(__r.gap, Math.hypot(o.tx - o.x, o.ty - o.y)) }, 15); return 1 })()`)
        const d = await walk(true); await sleep(1000); const r = await evaluate(B, 'window.__r'); const end = await Promise.all([evaluate(c, '[Math.round(__game.T.p.x), Math.round(__game.T.p.y)]'), evaluate(B, `(() => { const o = [...__game.NET.others.values()].find((o) => o.name === '${nm}'); return [Math.round(o.x), Math.round(o.y)] })()`)])
        ok(d.pps <= w.pps * 1.05, `${nm}：走路 ${w.pps} 則/秒 → 連按空白鍵 ${d.pps}`, { w, d }); ok(d.dashes >= 3 && r.n === d.dashes && (cls === 'm' ? r.bl === d.dashes : !r.bl), `旁觀者看到 ${r.n}/${d.dashes} 次衝刺${cls === 'm' ? '（含傳送光）' : ''}，畫面最多落後 ${Math.round(r.gap)} px`, { d, r }); ok(Math.hypot(end[0][0] - end[1][0], end[0][1] - end[1][1]) <= 5, '停下後兩邊位置一致', end)
    }
    if (SHOTS) { await evaluate(A, `(__game.T.p.x = 900, __game.T.p.y = 960, 1)`); await sleep(700); await key(A, 'keyDown', 'KeyD'); await sleep(120); await key(A, 'keyDown', 'Space'); await sleep(230); const s = await B.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(SHOTS, 'e2e-observer.jpg'), Buffer.from(s.data, 'base64')) }
} catch (e) { console.error('✗', e.message); bad++ } finally { for (const k of kids) try { k.kill() } catch (_) { } }
console.log(bad ? `✗ ${bad} 項失敗` : '✓ 全部通過'); process.exit(bad ? 1 : 0)
