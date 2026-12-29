// 效能模式三檔的每幀時間對照（開發工具，遊戲不會載入）。電腦忙的時候，分開跑的絕對時間差很多，不能互相比較；
// 這裡在同一頁、同一場戰鬥裡把各檔交錯分段量（每段先跑幾幀讓快取就緒，順序每輪輪替），用和「高」的比例比較。
//   PB_CDP=埠 PB_PORT=埠 node tools/perf-bench.mjs up       先啟動
//   PB_CDP=埠 node tools/perf-modes.mjs <輸出.json> --web 新版埠[,舊版埠] [--cpu 4] [--rounds 12] [--only 場景,…]
// 兩種時間：送出＝render() 本身（CPU 降速 --cpu 倍）；畫完＝render() 加上讀回一個像素、逼瀏覽器把畫面真的畫出來（無頭瀏覽器走軟體光柵化，大量小圖會比手機 GPU 慢很多，只看相對值，不降速）。
// 另外列出每幀的畫素量（GPU 填色的代理）與繪圖指令數。舊版只量「高」和「流暢」。都是桌機模擬，不等於真機。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect, evaluate } from './cdp.mjs'
const HERE = path.dirname(fileURLToPath(import.meta.url)), arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const WEBS = arg('web', '54561').split(','), CPU = +arg('cpu', 4), ROUNDS = +arg('rounds', 12), ONLY = arg('only', 'k1_300,crypt_300,castle_300,forge_300,mp4_full').split(',')
const page = `window.__modes = async (scene, rounds, old, part) => {
    const g = window.__game, pb = window.pb, LV = old ? [0, 3] : [0, 1, 2], x = document.getElementById('game').getContext('2d'), mp = scene.startsWith('mp')
    await pb.setup(scene); if (mp && !old) g.setPut('ofx', 'auto')
    const U = [], C = {}, one = (flush) => { const a = performance.now(); pb.tick1(); const b = performance.now(); g.render(); if (flush) x.getImageData(0, 0, 1, 1); const c = performance.now(); if (!flush) U.push(b - a); return c - b }
    const T = LV.map(() => []); if (part) { for (let r = 0; r < rounds; r++) for (let k = 0; k < LV.length; k++) { const j = (k + r) % LV.length, o = []; g.qlApply(LV[j]); pb.playing(() => { for (let i = 0; i < 6; i++) one(1); for (let i = 0; i < 10; i++) o.push(one(1)) }); o.sort((p, q) => p - q); T[j].push(o[5]); await new Promise((z) => setTimeout(z, 0)) } pb.teardown(); await new Promise((z) => setTimeout(z, 300)); return { T } }
    for (let r = 0; r < rounds * 2; r++) for (let k = 0; k < LV.length; k++) { const j = (k + r) % LV.length, o = []; g.qlApply(LV[j]); pb.playing(() => { for (let i = 0; i < 15; i++) one(0); for (let i = 0; i < 24; i++) o.push(one(0)) }); o.sort((p, q) => p - q); T[j].push(o[12]); await new Promise((z) => setTimeout(z, 60)) }
    for (const l of LV) { g.qlApply(l); const cv = document.getElementById('game'); const c = pb.calls(30), v = pb.cover(8); C[l] = { canvasMB: +(cv.width * cv.height * 4 / 1048576).toFixed(1), draw: Math.round((c.drawImage || 0)), ops: Math.round(['drawImage', 'fill', 'stroke', 'fillRect', 'fillText', 'strokeText'].reduce((a, k) => a + (c[k] || 0), 0)), px: +(v.screens * cv.width * cv.height / 1e6).toFixed(2) } }
    const m = pb.mem(), dg = g.Gx.dg.id; pb.teardown(); await new Promise((z) => setTimeout(z, 300)); return { dg, T, C, U: U.sort((p, q) => p - q)[U.length >> 1], img: m.imgMB, heap: m.heapMB }
}`
const c = await connect(+(process.env.PB_CDP || 9334)); await c.send('Page.enable')
await c.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 3, mobile: true })
const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1] }, out = {}
for (const web of WEBS) {
    const old = web !== WEBS[0]
    // 每一項都重新開頁：讀回像素之後瀏覽器會把畫布改成軟體模式，留在同一頁會污染下一項的「送出」時間
    const open = async () => {
        await c.send('Emulation.setCPUThrottlingRate', { rate: 1 }); await c.send('Page.navigate', { url: `http://localhost:${web}/index.html?r=${Math.random()}` }); await sleep(500)
        for (let i = 0; i < 300; i++) { if (await evaluate(c, `!!(window.__game && /Enter|進入城鎮/.test((document.getElementById('loading') || {}).textContent || ''))`).catch(() => 0)) break; await sleep(200) }
        await evaluate(c, fs.readFileSync(path.join(HERE, 'perf-bench-page.js'), 'utf8')); await evaluate(c, page)
    }
    for (const s of ONLY) {
        const get = async (cpu, part) => { await open(); await c.send('Emulation.setCPUThrottlingRate', { rate: cpu }); return evaluate(c, `__modes('${s}', ${ROUNDS}, ${old}, ${part})`) }
        const a = await get(CPU, 0), b = await get(1, 1), sum = (q) => ({ ms: q.T.map((t) => +med(t).toFixed(2)), rel: q.T.map((t) => +med(t.map((v, i) => v / q.T[0][i])).toFixed(3)) }), k = old ? 'old' : 'new', sh = (q) => q.ms.join('／') + ' ms（' + q.rel.map((v) => Math.round(v * 100) + '%').join('／') + '）'
        const q = (out[k] ||= {})[s] = { dg: a.dg, submit: sum(a), full: sum(b), upd: +a.U.toFixed(2), C: a.C, imgMB: a.img, heapMB: a.heap }
        console.log((old ? '舊 ' : '新 ') + s + '（' + a.dg + '）　送出 ' + sh(q.submit) + '　畫完 ' + sh(q.full) + '　更新 ' + q.upd + ' ms　' + JSON.stringify(a.C))
    }
}
await c.send('Emulation.setCPUThrottlingRate', { rate: 1 }); fs.writeFileSync(process.argv[2], JSON.stringify(out)); process.exit(0)
