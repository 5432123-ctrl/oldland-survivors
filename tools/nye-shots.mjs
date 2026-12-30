// 跨年活動（T-NYE）的畫面擷取：本機 PGlite＋無頭 Chrome，把「午夜」設在幾秒後，在指定的時刻截圖。只連本機。
//   node tools/nye-shots.mjs <輸出資料夾> [寬 高] [touch] [時刻,時刻,…]      時刻＝距離午夜的秒數（負的＝倒數中）
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const [out = 'nye-shots', w = '1280', h = '720', touch = '', list = '-58,-9,-5,-2,0.4,3,9,22,35,52,61,84,96,108,118.2,119.6,150,310,330'] = process.argv.slice(2)
const PO = +(process.env.NYE_PORT || 0)
fs.mkdirSync(out, { recursive: true })
const P = await boot({ ports: { db: 54681 + PO, web: 5681 + PO, cdp: 9681 + PO }, w: +w, h: +h, touch: touch === 'touch', limit: 900000, wait: 60000 })
const e = (x) => evaluate(P.c, x)
try {
    await e(`(() => { const g = window.__game; g.T.p.x = 950; g.T.p.y = 742; window.__err = []; addEventListener('error', (x) => __err.push(x.message)); return 1 })()`)
    const times = list.split(',').map(Number), lead = Math.max(12, -times[0] + 6)
    await e(`(() => { const N = window.__game.NYE.N; N.test = Date.now() + N.skew + ${lead * 1000}; return 1 })()`)
    for (const t of times) {
        for (;;) { const d = await e('window.__game.NYE.rel()'); if (d >= t) break; await sleep(Math.min(400, Math.max(30, (t - d) * 1000 - 40))) }
        const d = await e('window.__game.NYE.rel()'), nm = (t < 0 ? 'm' : 'p') + String(Math.abs(t)).padStart(5, '0')
        fs.writeFileSync(path.join(out, nm + '.jpg'), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 })).data, 'base64'))
        const st = await e(`(() => { const g = window.__game, M = g.NYE, F = M.F; let n = 0, inv = 0; if (F.life) for (let i = 0; i < F.cap; i++) if (F.life[i] > 0) { n++; if (F.x[i] > F.L && F.x[i] < F.L + innerWidth / (g.ZOOM || 1) && F.y[i] > F.T && F.y[i] < F.T + innerHeight / (g.ZOOM || 1)) inv++ } return JSON.stringify({ d: +M.rel().toFixed(2), n, inv, zoom: (g.ZOOM || 1), lit: +M.lit().toFixed(2), cap: F.cap, q: F.q, slow: F.slow, dn: +g.DN.n.toFixed(2), ui: (document.querySelector('#nyeUi') || {}).innerText || '', dead: M.N.dead, err: __err }) })()`)
        console.log(nm, d.toFixed(2), st)
    }
} finally { P.kill() }
process.exit(0)
