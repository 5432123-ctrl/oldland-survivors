// 登入畫面背景影片的檢查與截圖：本機 PGlite＋無頭 Chrome，停在登入畫面。只連本機。
//   node tools/login-shots.mjs <輸出資料夾> [寬 高] [touch]
// 檢查：影片自動播放、循環、靜音、沒有音軌；位在介面下層（登入按鈕點得到）；影片載入失敗時仍顯示封面圖（不是黑畫面）
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const [out = 'login-shots', w = '1280', h = '720', touch = ''] = process.argv.slice(2), PO = +(process.env.NYE_PORT || 0)
fs.mkdirSync(out, { recursive: true })
let bad = 0, n = 0; const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 500))) }
const P = await boot({ ports: { db: 54661 + PO, web: 5661 + PO, cdp: 9661 + PO }, w: +w, h: +h, touch: touch === 'touch', stay: true, limit: 200000, wait: 60000 })
const e = (x) => evaluate(P.c, x), tag = `${w}x${h}${touch ? '-touch' : ''}`
const shot = async (nm) => fs.writeFileSync(path.join(out, `${tag}-${nm}.jpg`), Buffer.from((await P.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 })).data, 'base64'))
const ST = `(() => { const v = document.querySelector('#loginVid'), r = v.getBoundingClientRect(), cs = getComputedStyle(v); const btns = [...document.querySelectorAll('#login button, #menu button')].filter((b) => b.offsetParent); const top = btns.map((b) => { const q = b.getBoundingClientRect(), el = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return b === el || b.contains(el) }); return { src: (v.currentSrc || '').split('/').pop(), poster: (v.poster || '').split('/').pop(), paused: v.paused, muted: v.muted, loop: v.loop, inline: v.playsInline, t: +v.currentTime.toFixed(2), dur: +(v.duration || 0).toFixed(2), vw: v.videoWidth, vh: v.videoHeight, ready: v.readyState, audio: v.mozHasAudio || (v.webkitAudioDecodedByteCount || 0), box: [Math.round(r.width), Math.round(r.height)], pe: cs.pointerEvents, fit: cs.objectFit, btn: btns.length, btnTop: top.every(Boolean), err: v.error ? v.error.code : 0 } })()`
try {
    for (let i = 0; i < 60 && !(await e(`(() => { const v = document.querySelector('#loginVid'); return v && !v.paused && v.currentTime > 1.2 })()`)); i++) await sleep(250)
    const a = await e(ST); await sleep(1500); const b = await e(ST)
    ok(/^login-bg(-480)?\.[0-9a-f]{8}\.mp4$/.test(a.src) && !a.paused && b.t > a.t, '影片自動播放', { 檔案: a.src, 秒: [a.t, b.t] })
    ok(a.muted && a.loop && a.inline && !a.audio, '靜音、循環、內嵌播放、沒有音軌', { muted: a.muted, loop: a.loop, inline: a.inline, audio: a.audio })
    ok(Math.abs(a.dur - 30.25) < 0.1 && a.vw >= 854, '是新的 30 秒影片', { 長度: a.dur, 尺寸: [a.vw, a.vh] })
    ok(a.pe === 'none' && a.btn > 0 && a.btnTop, '影片在介面下層：畫面上的按鈕都點得到', { 按鈕: a.btn, 物件適應: a.fit, 影片框: a.box })
    await shot('playing')
    // 循環：跳到結尾前，確認會回到開頭繼續播
    await e(`(() => { const v = document.querySelector('#loginVid'); v.currentTime = v.duration - 0.6; return 1 })()`); await sleep(2200); const c = await e(ST)
    ok(!c.paused && c.t < 5, '播到結尾後從頭循環', { 秒: c.t })
    // 載入失敗：換成不存在的檔案，畫面應該還是封面圖
    await e(`(() => { const v = document.querySelector('#loginVid'); v.src = 'assets/v2/ui/no-such-file.mp4'; v.load(); v.play().catch(() => {}); return 1 })()`); await sleep(1500); const d = await e(ST)
    const img = await e(`(async () => { const v = document.querySelector('#loginVid'); const r = await fetch(v.poster); return { ok: r.ok, size: (await r.blob()).size } })()`)
    ok(d.err > 0 && /^login-bg\.[0-9a-f]{8}\.jpg$/.test(d.poster) && img.ok && img.size > 50000, '影片載入失敗：顯示封面圖（影片第一格），不是黑畫面', { 錯誤碼: d.err, 封面: d.poster, 位元組: img.size })
    await shot('fallback')
} finally { P.kill() }
console.log(bad ? `\n${bad} 項沒過（共 ${n} 項）` : `\n全部通過（${n} 項）`); process.exit(bad ? 1 : 0)
