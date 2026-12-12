// OLDLAND Survivors — Service Worker（v1.0.2；全遊戲效能優化 2026-12-12 修正正式版／測試版快取互相干擾）
// 目的：第二次以後開遊戲幾乎不用再下載素材；網路不穩時也能從快取開起來。
//   遊戲頁（index.html）：先問網路（4 秒沒回就用快取），確保改版後一定拿到新版。問網路時略過瀏覽器的 HTTP 快取
//     （GitHub Pages 的頁面快取 10 分鐘），改版後重新整理就拿到新版，不會新舊版混用；只有遊戲頁本身會存成離線備份（gm.html 等其他頁面不經過這裡）
//   正式版與測試版（beta/）各用各的快取（ol- / olb-），互不清除對方的檔案；正式版的 Service Worker 不處理 beta/ 底下的任何請求
//   src/*.js?v=N、assets/v2/（檔名帶內容雜湊）：內容不會變，快取優先、永久保存；改版後由頁面通知清掉沒在用的舊檔
//   其他同網域素材：先給快取，背景更新（stale-while-revalidate）
//   影音（Range 請求）、其他網域（Supabase 等）一律不經過這裡
// 遊戲根目錄：一般是 sw.js 所在的資料夾；測試版（beta/sw.js?root=../）的素材放在上一層，和正式版共用
const ROOT = new URL(new URLSearchParams(self.location.search).get('root') || './', self.registration.scope).pathname
const HOME = new URL(self.registration.scope).pathname.slice(ROOT.length) // 遊戲頁的位置：正式版 ''、測試版 'beta/'
const PRE = HOME ? 'olb-' : 'ol-' // 測試版用自己的快取：同網域的正式版、測試版不會互相把對方的檔案當成舊版清掉
const PAGE = PRE + 'page'       // 遊戲頁
const IMM = PRE + 'imm'         // 不會變的檔案（雜湊檔名、?v= 版本號）
const MISC = PRE + 'misc'       // 其他素材
const KEEP = [PAGE, IMM, MISC]

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => {
    e.waitUntil((async () => {
        for (const k of await caches.keys()) if (k.startsWith(PRE) && !KEEP.includes(k)) await caches.delete(k)
        await self.clients.claim()
    })())
})

const rel = (u) => u.pathname.startsWith(ROOT) ? u.pathname.slice(ROOT.length) : null
const isSrc = (r) => /^(beta\/)?src\//.test(r)
const immutable = (u, r) => r.startsWith('assets/v2/') || (isSrc(r) && u.searchParams.has('v'))
// 快取用的網址：assets/v2 去掉重試用的 ?r=（檔名已經帶雜湊）
const keyOf = (u, r) => r.startsWith('assets/v2/') ? u.origin + u.pathname : u.href

// 遊戲頁：每次都向伺服器確認（cache: 'no-cache'，沒改版時伺服器只回 304，幾乎不花流量）
async function fromNet(req, ms) {
    const ctl = new AbortController(), t = ms ? setTimeout(() => ctl.abort(), ms) : 0
    try { return await fetch(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual', signal: ctl.signal }) } finally { clearTimeout(t) }
}
async function page(req) {
    const c = await caches.open(PAGE)
    try {
        const r = await fromNet(req, 4000)
        if (r.type === 'opaqueredirect') return r // 轉址交給瀏覽器
        if (r.ok) { c.put('index.html', r.clone()).catch(() => { }); return r }
        const old = await c.match('index.html'); return old || r
    } catch (e) {
        const old = await c.match('index.html'); if (old) return old
        return fromNet(req) // 沒有快取：再等網路一次（不設時限）
    }
}
async function imm(req, key) {
    const c = await caches.open(IMM), hit = await c.match(key)
    if (hit) return hit
    const r = await fetch(req)
    if (r.ok && r.status === 200) c.put(key, r.clone()).catch(() => { })
    return r
}
async function swr(req) {
    const c = await caches.open(MISC), hit = await c.match(req)
    const net = fetch(req).then((r) => { if (r.ok && r.status === 200) c.put(req, r.clone()).catch(() => { }); return r })
    if (hit) { net.catch(() => { }); return hit }
    return net
}

self.addEventListener('fetch', (e) => {
    const req = e.request
    if (req.method !== 'GET' || req.headers.has('range') || req.cache === 'no-store') return // no-store：查詢線上最新版本（全服重啟），不經過快取
    const u = new URL(req.url)
    if (u.origin !== location.origin) return
    const r = rel(u); if (r === null) return
    if (!HOME && r.startsWith('beta/')) return // 正式版不碰測試版的頁面與程式（測試版有自己的 Service Worker）
    if (req.destination === 'audio' || req.destination === 'video' || /\.(mp3|mp4|ogg|m4a)$/i.test(u.pathname)) return
    if (/(^|\/)sw\.js$/.test(r)) return
    if (req.mode === 'navigate') { if (r === HOME || r === HOME + 'index.html') e.respondWith(page(req)); return } // 只有遊戲頁走離線備份
    if (immutable(u, r)) { e.respondWith(imm(req, keyOf(u, r))); return }
    e.respondWith(swr(req))
})

// 頁面在載入完成後送來「這一版用到的檔案」：清掉快取裡已經不用的舊版檔案
self.addEventListener('message', (e) => {
    const d = e.data || {}
    if (d.t !== 'prune' || !Array.isArray(d.keep)) return
    e.waitUntil((async () => {
        const keep = new Set(d.keep.map((p) => new URL(p, self.location.origin + ROOT).href)), c = await caches.open(IMM)
        for (const q of await c.keys()) {
            const u = new URL(q.url), r = rel(u); if (r === null) continue
            const k = r.startsWith('assets/v2/') ? u.origin + u.pathname : null
            if (k ? !keep.has(k) : (isSrc(r) && u.searchParams.get('v') !== String(d.v))) await c.delete(q)
        }
    })())
})
