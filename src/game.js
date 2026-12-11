// OLDLAND Survivors — 奧蘭德：倖存者
// Vanilla JS + Canvas 2D, no build step. Art / audio come from the OLDLAND project (see ASSETS.md).
(() => {
'use strict'

// ───────────────────────── helpers ─────────────────────────
const $ = (s) => document.querySelector(s)
const TAU = Math.PI * 2
const rnd = (a, b) => a + Math.random() * (b - a)
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const pick = (a) => a[(Math.random() * a.length) | 0]
const angDiff = (a, b) => { let d = (a - b) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d }
const fmtTime = (t) => `${String((t / 60) | 0).padStart(2, '0')}:${String((t % 60) | 0).padStart(2, '0')}`
function hash(x, y, s) { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041); n = Math.imul(n ^ (n >>> 13), 1274126177); n ^= n >>> 16; return (n >>> 0) / 4294967296 }

const cv = $('#game'), ctx = cv.getContext('2d')
let W = 0, H = 0, ZOOM = 1, DPR = 1
// 畫質（v1.0.2，設定視窗的「畫質」：save.set.q = auto 自動 | high 高畫質 | fast 流暢）
//   lvl 0：畫面解析度最高 2 倍（和以前一樣）　1：1.5 倍　2：1.25 倍＋精簡非必要特效　3：1 倍＋精簡非必要特效
//   自動：戰鬥中每 2 秒看一次實際的幀時間，連續太慢就降一級，順暢一段時間再升回去（剛降過的等級要等更久才會再試）
const QL = { lvl: 0, lite: false, mode: '', acc: 0, n: 0, bad: 0, good: 0, fps: 0, block: [0, 0, 0, 0], wait: [0, 30000, 30000, 30000], chk: 0 }
const QL_DPR = [2, 1.5, 1.25, 1]
function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, QL_DPR[QL.lvl])
    W = window.innerWidth; H = window.innerHeight
    cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR)
    ZOOM = Math.min(H / 620, W / 540)
}
window.addEventListener('resize', resize); resize()

// ───────────────────────── save ─────────────────────────
// 登入前的暫存（只有音效、畫面設定，沒有遊戲進度）。舊版本機訪客的存檔（oldland-survivors-v1）從 v1.0.6 起不再讀取、不再支援。
const SAVE_KEY = 'oldland-survivors-local'
// 資料世代（封測換版重置）：存檔上的 ep 和目前世代不同 = 重置前的舊資料，不讀取、不上傳、不能轉移成新角色。
// 訪客看 src/config.js 的 epoch；帳號看伺服器（account_bootstrap 回傳的 epoch，save_put 也會拒收舊世代的存檔）。
const EPOCH = Math.max(1, ((window.OL_CONFIG || {}).epoch | 0) || 1)
const epOf = (d) => (d && typeof d.ep === 'number' ? d.ep : 1) // 舊版存檔沒有 ep：算第 1 世代
const SEASON = { wiped: false } // 這次開頁是否封存了舊世代的本機存檔（進城時提示一次）
// 把舊世代的本機存檔移到 <key>-ep<世代> 封存（遊戲不再讀取），原位置清空
function epArchive(key, d) { try { const k = key + '-ep' + epOf(d); if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify(d)) } catch (_) { } localStorage.removeItem(key); SEASON.wiped = true }
// 登入前 save 是 SAVE_KEY 的暫存；登入帳號後 save 換成帳號的存檔（本機快取在 ACCT_KEY(uid)，正本在雲端，見檔案後段的 account 區段）。
// save 這個物件本身不會換，切換時是把內容整個換掉，所以其他程式碼照舊直接讀寫 save、改完呼叫 persist()。
const saveDef = () => ({ ep: EPOCH, gold: 0, best: 0, wins: 0, mute: false, meta: {}, name: '', cls: 'knight', dg: {}, dgSel: 0, dfSel: 0, news: '', bag: [], eq: {}, box: [], wh: [], uid: 0, gift: {}, bagNew: false, job: {}, q: null })
// 任務系統（新手冒險引導，src/quest.js）的掛點：game.js 只在少數時機呼叫 Q.emit／Q.talk／Q.draw…，quest.js 載入後換成真正的實作。
// quest.js 沒載到（或任務系統沒開放）時這些都是空函式，遊戲照常運作。dlg：任務對白開著（城鎮暫停移動與互動）
const Q = { dlg: false, emit() { }, talk() { return false }, hold() { return false }, act() { return '' }, draw() { }, key() { }, setHtml() { return '' }, setBind() { } }
const readJSON = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v && typeof v === 'object' ? v : null } catch (_) { return null } }
const ACCT_KEY = (uid) => 'oldland-survivors-acct-' + uid
const OLA = window.OLAccount && window.OLAccount.enabled ? window.OLAccount : null
// 用戶端工作階段識別（patch-keep，2026-12-12）：dev 這個瀏覽器、tab 這個分頁（重新整理不變）、sid 這次載入。
// 每個請求帶在 x-ol-ctx 標頭，伺服器只在存檔異常時記下來（追查多分頁、多裝置、舊快取）；不含任何個人資料
const CTX = (() => {
    const r = () => (Math.random().toString(36).slice(2) + '00000000').slice(0, 8), ok = (v) => /^[0-9a-z]{1,16}$/.test(v || '')
    let dev = '', tab = ''
    try { dev = localStorage.getItem('oldland-dev'); if (!ok(dev)) { dev = r(); localStorage.setItem('oldland-dev', dev) } } catch (_) { dev = 'x' }
    try { tab = sessionStorage.getItem('oldland-tab'); if (!ok(tab)) { tab = r(); sessionStorage.setItem('oldland-tab', tab) } } catch (_) { tab = 'x' }
    return { dev, tab, sid: r(), w: '' } // w：畫面上這份存檔是哪一次載入寫進本機的（見 saveW）
})()
if (window.OLAccount) window.OLAccount.ctx = CTX.dev + '.' + CTX.tab + '.' + CTX.sid
// 本機的帳號存檔是誰寫的（-w）：和 -meta 的 w 不同 = 存檔與版本標記出自不同分頁（例：舊分頁後來又寫了一次存檔）。
// 這時本機存檔的內容和版本號對不上：不當成「還沒上傳的進度」，版本號當成未知（0），同步時一律改用雲端的存檔
const saveW = (k) => { try { return localStorage.getItem(k + '-w') || '' } catch (_) { return '' } }
const putSave = () => { localStorage.setItem(saveKey, JSON.stringify(save)); localStorage.setItem(saveKey + '-w', CTX.sid); CTX.w = CTX.sid }
// 測試模式是「這台瀏覽器」的設定，不跟著存檔走
const TESTER_KEY = 'oldland-survivors-tester'
let devTester = localStorage.getItem(TESTER_KEY) === '1'
let saveKey = SAVE_KEY
// 已登入而且這台裝置有帳號的快取：一開頁就直接用帳號存檔，不要先閃一下訪客的資料
{ const u = OLA && OLA.user, c = u && readJSON(ACCT_KEY(u.id)); if (c && epOf(c) >= EPOCH) saveKey = ACCT_KEY(u.id) }
const save = Object.assign(saveDef(), (() => { const d = readJSON(saveKey) || {}; return saveKey === SAVE_KEY ? { mute: d.mute, set: d.set, news: d.news } : d })())
let cloudTouch = null
// 帳號狀態。user：登入的帳號　role：player / tester / gm（伺服器給的）　rev：手上的雲端存檔版本　dirty：有還沒上傳的變更　ready：已和伺服器對過
const ACCT = { user: null, name: null, claiming: false, role: 'player', banned: false, rev: 0, firsts: null, dirty: false, ready: false, syncing: false, busy: false, again: false, seq: 0, fails: 0, err: '', timer: null }
// 郵件（v1.0.1）：list 信箱內容（null = 還沒載入）　sel 選中的信　view 直式手機顯示列表或內文　cnt 紅點用的數量　told 這次進城提示過了
// BUG 回報（v1.1.1，信箱的第二個分頁；程式在「BUG 回報」區段）
const BUG = { list: null, view: 'list', sel: 0, busy: false, err: '', title: '', body: '', shots: [], unseen: 0, last: null, img: {} }
const MAIL = { list: null, sel: 0, view: 'list', busy: false, err: '', cnt: { unread: 0, unclaimed: 0 }, polled: 0, told: false }
{ const u = OLA && OLA.user; if (u && saveKey !== SAVE_KEY) { const m = readJSON(saveKey + '-meta') || {}; const mine = !!m.w && m.w === saveW(saveKey); if (mine) CTX.w = m.w; Object.assign(ACCT, { user: u, rev: mine ? m.rev | 0 : 0, dirty: !!m.dirty && mine, role: m.role || 'player', name: m.name || null }) } else if (u) ACCT.user = u }
const persist = () => { putSave(); if (cloudTouch) cloudTouch() }

// ───────────────────────── assets ─────────────────────────
// v1.0.2：動畫圖集（角色、怪物、騎士技能、特效）改用 tools/pack_assets.py 裁切重排後的圖頁（src/atlas.js 記錄每一格的位置），
// 其他圖片與音樂改用 assets/v2/ 底下的壓縮版（WebP／128kbps）。不支援 WebP 的瀏覽器自動改用 PNG／原檔。
// 素材分組按需下載：開頁只載城鎮用的小圖＋自己職業的圖集，戰鬥素材在城鎮時背景預載、出征前一定載完；下載失敗會自動重試。
const IMG = {}
const ATL = window.OL_ATLAS || {}, PAGES = window.OL_PAGES || {}, FILES = window.OL_FILES || {}
const PG = {} // 圖頁組 → [圖頁]（整組都載完才放進來）
let WEBP = true
const webpReady = new Promise((res) => { const i = new Image(); i.onload = () => { WEBP = i.width === 1; res() }; i.onerror = () => { WEBP = false; res() }; i.src = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==' })
// 原始素材路徑 → 實際下載的網址（有轉換版就用轉換版）
const aurl = (rel) => { const base = rel.split('?')[0], v = FILES[base]; return v && (WEBP || !/\.webp$/.test(v)) ? 'assets/v2/' + v : 'assets/' + rel }
const IMAGES = {
    tfc: 'items/tfcards.png?v=2', grass: 'ground/grass-1.png', demoGround: 'ground/hall-1.png', loot: 'items/loot2.png?v=1', bchest: 'items/bchest.png?v=1', stone: 'items/stone.png', coin: 'items/coin.png', scroll: 'items/scroll.png', chest: 'items/chest.png',
    npcHunt: 'npc/barok.png', npcSmith: 'npc/glen.png', npcGuild: 'npc/rayne.png', npcItem: 'npc/lina.png', npcWen: 'npc/wen.png', npcShop: 'npc/banlo.png', npcDepot: 'npc/tiger.png',
    oak1: 'props/oldland-central-oak-168x168.png', oak2: 'props/oldland-central-oak-185x185.png', pine: 'props/oldland-central-pine-224x224.png',
    pinegrove: 'props/oldland-central-pinegrove-224x224.png', grove1: 'props/oldland-central-mixedgrove-224x224.png', grove2: 'props/oldland-central-mixedgrove-281x281.png',
    blossom: 'props/oldland-central-blossomoak-224x224.png', rocks: 'props/oldland-central-rockcluster-336x336.png',
    townGround: 'town/ground.jpg', arch: 'props/oldland-central-arch-235x235.png', board: 'props/oldland-central-board-154x154.png', mirror: 'props/oldland-central-mirror-144x176.png',
    shrine: 'props/oldland-soul-shrine-216x216.png', fountain: 'props/oldland-central-fountain-236x236-nofade.png', hall: 'props/oldland-central-hall-274x274.png',
    house1: 'props/oldland-central-house-187x187-m.png', house2: 'props/oldland-central-house-210x210-m.png', house3: 'props/oldland-central-house-210x210.png',
    shop: 'props/oldland-central-shop-210x210-m.png', stall: 'props/oldland-central-stall-156x156.png', well: 'props/oldland-central-well-140x140.png',
    pstall: 'props/player-stall2-6x112x108.png', // 玩家擺攤：所有攤位共用這一張，6 種條紋布棚橫排（第二版）
    lamps: 'props/oldland-town-lamps-160x144.png', // 村莊路燈（日夜循環，Beta）：鐵製＋木柱吊燈兩款
    windmill: 'props/oldland-central-windmill-body-274x274.png', // v1.4.2：扇葉拿掉、改由程式轉動（原圖 oldland-central-windmill-274x274.png 留給正式版）
    gear: 'items/gear.png?v=3',
    // 亡骨墓穴（進那個副本或觀戰時才下載）
    cryptGround: 'ground/crypt-2.png', cp_sarc: 'props/crypt-sarcophagus-224x192.png', cp_angel: 'props/crypt-angel-176x240.png', cp_pillar: 'props/crypt-pillar-160x224.png',
    cp_coffin: 'props/crypt-coffin-208x160.png', cp_cross: 'props/crypt-crosses-192x176.png', cp_tomb: 'props/crypt-tombstone-128x160.png', cp_bones: 'props/crypt-bonepile-160x128.png',
    cp_brazier: 'props/crypt-brazier-128x176.png', cp_candles: 'props/crypt-candles-112x112.png', cp_urns: 'props/crypt-urns-144x128.png',
    // 多人團本（Beta）：討伐團長葛蕾塔（城鎮 NPC，開頁就載）；戰場的地面與柵欄、圖騰、火盆進團本前才下載
    npcRaid: 'npc/greta.png', raidGround: 'ground/raid-1.png', rp_pal: 'props/raid-palisade-192x160.png', rp_totem: 'props/raid-totem-128x176.png', rp_brazier: 'props/raid-brazier-112x128.png'
}
// 法師／騎士特效（PixelLab VFX，來源見 ASSETS.md）：[幀寬, 幀高, 每列幀數, 總幀數, 錨點 x, 錨點 y]
const FXD = {
    orb: [44, 44, 3, 8, 22, 22], explosion: [72, 79, 4, 10, 36, 36], lightning: [82, 128, 3, 8, 41, 110], shield: [92, 60, 4, 16, 46, 46],
    portal: [89, 112, 4, 12, 44, 56], sigil: [120, 89, 4, 12, 60, 66], circle: [126, 126, 4, 12, 63, 63], heal: [74, 95, 4, 12, 37, 80],
    crystal: [66, 46, 6, 31, 34, 38], chain: [248, 40, 6, 32, 4, 26], laser: [294, 80, 6, 32, 40, 40], poison: [121, 66, 6, 31, 66, 61],
    shock: [152, 120, 6, 31, 71, 66], blast: [214, 202, 6, 32, 105, 160], hole: [208, 199, 6, 31, 104, 99], holy: [205, 202, 6, 30, 102, 186],
    bubble: [89, 89, 3, 8, 44, 44], islash: [138, 98, 3, 8, 69, 44],
    potr: [41, 42, 3, 5, 20, 23], poto: [41, 42, 3, 5, 20, 23], potw: [41, 42, 3, 5, 20, 23], // 治癒藥水的喝水特效（紅／橙／白，使用者提供：5 格、10 fps；遊戲裡放大 2 倍）
    // 亡骨巫妖王（PixelLab VFX Creator）：魂彈、骨刺、亡者裂隙、死亡新星、魂火環
    lsoul: [73, 33, 3, 8, 56, 16], lspike: [103, 65, 5, 18, 51, 47], lrise: [74, 93, 5, 22, 37, 76], lnova: [202, 126, 4, 10, 101, 63], lfire: [68, 50, 3, 8, 34, 35]
}
// 素材組：core = 開頁就要的小圖（城鎮、道具、地圖物件）；set:<副本> = 出征那個副本前一定要載完的東西；其餘名字 = 圖頁組（OL_PAGES）
const CRYPT_IMG = Object.keys(IMAGES).filter((k) => k === 'cryptGround' || k.startsWith('cp_'))
const RAID_IMG = Object.keys(IMAGES).filter((k) => k === 'raidGround' || k.startsWith('rp_'))
const DSETS = {
    goblin: { img: [], pg: ['fx', ...Object.keys(PAGES).filter((g) => g.startsWith('goblin'))] },
    raid: { img: RAID_IMG, pg: ['fx', ...Object.keys(PAGES).filter((g) => g.startsWith('goblin'))] }, // 多人團本：哥布林王討伐戰（怪物沿用哥布林之夜的圖頁）
    crypt: { img: CRYPT_IMG, pg: ['fx', 'crypt_skel', 'crypt_ghoul', 'crypt_necro', 'crypt_guard', 'crypt_lich', 'crypt_lich2'] } // 墓穴怪物每隻一組圖頁：當作變身或 NPC 使用時只載入那一隻
}
const LD = { p: new Map(), done: 0, total: 0, busy: 0, fails: 0, note: '' } // p：網址 → 下載中的 Promise
const wait = (ms) => new Promise((f) => setTimeout(f, ms))
const waitOnline = () => navigator.onLine === false ? new Promise((f) => { const on = () => { window.removeEventListener('online', on); f() }; window.addEventListener('online', on); setTimeout(on, 15000) }) : Promise.resolve()
// 下載一張圖：逾時就放棄重來，失敗自動重試（間隔漸長，離線時等連線恢復）。成功後順便在背景解碼（不等它），第一次畫的時候比較不會卡
function tryImg(url, ms) {
    return new Promise((res, rej) => {
        const i = new Image(); let over = false
        const end = (ok) => { if (over) return; over = true; clearTimeout(t); i.onload = i.onerror = null; if (ok) { if (i.decode) i.decode().catch(() => { }); res(i) } else { i.src = ''; rej(new Error('img')) } }
        const t = setTimeout(() => end(false), ms)
        i.onload = () => end(true); i.onerror = () => end(false); i.src = url
    })
}
function fetchImg(url) {
    let pr = LD.p.get(url); if (pr) return pr
    pr = (async () => {
        for (let a = 0; ; a++) {
            try { return await tryImg(a ? url + (url.includes('?') ? '&' : '?') + 'r=' + a : url, a < 2 ? 30000 : 60000) }
            catch (e) { if (a >= 4) throw e; LD.fails++; LD.note = '網路不穩，正在重試…'; ldTell(); await waitOnline(); await wait([800, 2000, 4000, 8000][a]) }
        }
    })()
    pr.catch(() => LD.p.delete(url)) // 最後還是失敗：下次需要時重新下載
    LD.p.set(url, pr); return pr
}
// 頁面上的小圖示（<img>）載入失敗：自動重試（間隔漸長），不用重開遊戲。
// 遊戲程式比 HTML 的圖示晚載入，開頁時已經失敗的也補一次（imgHeal）
function imgRetry(i) {
    const n = +i.dataset.rt || 0, src = i.getAttribute('src') || ''; if (n >= 6 || !src || src.startsWith('data:') || src.startsWith('blob:')) return
    const base = src.replace(/[?&]r=\d+$/, ''); i.dataset.rt = n + 1
    setTimeout(() => waitOnline().then(() => { if (i.getAttribute('src') === src) i.src = base + (base.includes('?') ? '&' : '?') + 'r=' + (n + 1) }), [800, 2000, 4000, 8000, 15000, 30000][n])
}
document.addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement && e.target.isConnected) imgRetry(e.target) }, true)
const imgHeal = () => { for (const i of document.images) if (i.complete && !i.naturalWidth && i.getAttribute('src')) imgRetry(i) }
imgHeal()
// CSS 裡的介面圖（視窗框、格子、血條…）載入失敗時瀏覽器不會再試：開頁後把這些圖確實下載好（會重試），
// 再重新套用一次樣式表（圖已經在快取裡，畫面不會閃）
async function cssHeal() {
    const sheet = [...document.styleSheets].find((x) => x.href && /style\.css/.test(x.href)); if (!sheet) return
    let rules; try { rules = sheet.cssRules } catch (_) { return }
    const urls = new Set()
    for (const r of rules) if (!/image-set/.test(r.cssText || '')) for (const m of (r.cssText || '').matchAll(/url\("?([^")]+)"?\)/g)) if (!/^data:/.test(m[1])) urls.add(new URL(m[1], sheet.href).href)
    const ok = await Promise.all([...urls].map((u) => fetchImg(u).then(() => true, () => false)))
    if (!ok.every(Boolean)) return
    const old = sheet.ownerNode, link = old.cloneNode(); link.href = old.getAttribute('href').replace(/&r=\d+/, '') + '&r=1'
    link.onload = () => old.remove(); link.onerror = () => link.remove(); old.after(link)
}
// 把素材組展開成要下載的檔案：{ url, put(圖) }
function ldItems(name) {
    const out = [], img = (k) => { if (!IMG[k] && IMAGES[k]) out.push({ url: aurl(IMAGES[k]), put: (im) => { IMG[k] = im } }) }
    const pg = (g) => {
        if (PG[g] || !PAGES[g]) return
        const list = PAGES[g], got = new Array(list.length)
        list.forEach((p, i) => out.push({ url: 'assets/v2/' + (WEBP ? p[0] : p[1]), put: (im) => { got[i] = im; if (got.filter(Boolean).length === list.length) PG[g] = got } }))
    }
    if (name === 'core') { for (const k in IMAGES) if (k !== 'demoGround' && !CRYPT_IMG.includes(k) && !RAID_IMG.includes(k)) img(k) }
    else if (name.startsWith('img:')) img(name.slice(4))
    else if (name.startsWith('set:')) { const S = DSETS[name.slice(4)]; if (S) { S.img.forEach(img); S.pg.forEach(pg) } }
    else pg(name)
    return out
}
// 下載一批素材組。全部成功 → true；重試幾次後仍有失敗 → false（已下載的保留，下次只補缺的）
async function need(names, quiet) {
    await webpReady
    const items = [].concat(...names.map(ldItems)), seen = new Set(), list = items.filter((x) => !seen.has(x.url) && seen.add(x.url))
    if (!list.length) return true
    if (!quiet) { LD.total += list.length; LD.busy++; ldTell() }
    const r = await Promise.all(list.map((x) => fetchImg(x.url).then((im) => { x.put(im); return true }, () => false).finally(() => { if (!quiet) { LD.done++; ldTell() } })))
    if (!quiet && !--LD.busy) { LD.done = LD.total = 0; LD.note = '' }
    ldTell(); return r.every(Boolean)
}
// 載入進度（登入大廳、出征前的提示）
let ldTellT = 0
function ldTell() { const now = performance.now(); if (now - ldTellT < 150) return; ldTellT = now; if (typeof lgStatus === 'function' && state === 'menu') lgStatus(); if (startGame.wait) banner(ldText('正在前往' + (startGame.wait.name || '副本'))) }
const ldText = (t) => t + (LD.total ? `（${Math.min(LD.done, LD.total)} / ${LD.total}）` : '…') + (LD.note ? '・' + LD.note : '')
// 畫圖時發現圖頁還沒下載：背景載入（不擋畫面，載完下一幀就會出現）
const wanted = new Set()
function want(g) { if (wanted.has(g) || PG[g]) return; wanted.add(g); need([g], true).then((ok) => { wanted.delete(g); if (!ok) setTimeout(() => wanted.delete(g), 10000) }) }
const atlOk = (k) => { const a = ATL[k]; return !!(a && PG[a.g]) }
// 釋放素材組（換副本、出征時用不到的其他職業）：拿掉參照，瀏覽器就能回收解碼後的記憶體
function drop(names) {
    for (const name of names) {
        const kill = (url) => LD.p.delete(url)
        if (name.startsWith('set:')) { const S = DSETS[name.slice(4)]; if (!S) continue; for (const k of S.img) { if (IMG[k]) kill(IMG[k].src); delete IMG[k] } for (const g of S.pg) if (g !== 'fx' && !g.startsWith('goblin')) drop([g]); setDone[name.slice(4)] = false; delete setLoad[name.slice(4)]; continue }
        if (PG[name]) { for (const im of PG[name]) kill(im.src); delete PG[name] }
    }
}
const setLoad = {}, setDone = {}
// 副本素材（D.set）：出征、觀戰、討伐委託的怪物頭像都會用到
function loadSet(id) {
    if (!id || !DSETS[id]) return Promise.resolve(true)
    if (setDone[id]) return Promise.resolve(true)
    return setLoad[id] || (setLoad[id] = need(['set:' + id]).then((ok) => { delete setLoad[id]; if (ok) setDone[id] = true; return ok }))
}
// 從圖集畫一格到 c：idx = 原圖的第幾格（列 × 每列格數 + 欄），(dx, dy) = 原本圖格左上角的位置，s = 縮放（所有難度共用原始怪物圖）
function blit(c, k, idx, dx, dy, s = 1) {
    const a = ATL[k]; if (!a) return false
    const f = a.f, j = idx * 7, p = f[j]; if (p === undefined || p < 0) return true
    const pages = PG[a.g], im = pages && pages[p]
    if (!im) { want(a.g); return false }
    const w = f[j + 3], h = f[j + 4]
    c.drawImage(im, f[j + 1], f[j + 2], w, h, dx + f[j + 5] * s, dy + f[j + 6] * s, w * s, h * s)
    return true
}
// 某一格完整大小的畫布（頭像、橫幅用）
function cellCanvas(k, idx) {
    const a = ATL[k]; if (!a || !atlOk(k)) return null
    const c = document.createElement('canvas'); c.width = a.cw; c.height = a.ch; blit(c.getContext('2d'), k, idx, 0, 0, 1, true); return c
}
// 介面上的小角色圖：圖集還沒下載就等下載完再畫
function picDraw(cv, k, idx, dx, dy, s = 1) {
    const a = ATL[k]; if (!a) return
    const go = () => { const c = cv.getContext('2d'); c.imageSmoothingEnabled = false; c.clearRect(0, 0, cv.width, cv.height); blit(c, k, idx, dx, dy, s) }
    if (atlOk(k)) go(); else need([a.g], true).then((ok) => { if (ok && cv.isConnected) go() })
}
const heroG = (spr) => { const a = ATL[spr] || ATL[spr + '_idle']; return a ? a.g : null } // 拆成多張的造型（split）以站立那一張為準
const sprOk = (spr) => atlOk(SPR[spr] && SPR[spr].split ? spr + '_idle' : spr)
// 在目前的座標系畫出特效的第 fr 幀，錨點落在 (0,0)
function fxFrame(key, fr) {
    const d = FXD[key]
    blit(ctx, 'fx_' + key, clamp(fr | 0, 0, d[3] - 1), -d[4], -d[5])
}
function drawFx(key, fr, x, y, sx = 1, sy = sx, rot = 0) { ctx.save(); ctx.translate(x, y); if (rot) ctx.rotate(rot); ctx.scale(sx, sy); fxFrame(key, fr); ctx.restore() }

// Sheet layout (OLDLAND art spec): row = action * 8 + direction, frames left to right.
const CRYPT_NF = { idle: 8, walk: 8, attack: 8, hurt: 4, death: 8 }
// 玩家職業（v1.4.5，使用者提供的 PixelLab 素材，tools/pixellab_sheet.py 排版：每幀以圖格中心置中，ax = 圖格中心、ay = 中心 + 28 → 腳尖落在錨點下方約 4 px）
// 每個職業都有 runatk = 跑步攻擊（移動中出手，和站立攻擊是不同的素材）；roll = 翻滾／閃現／瞬步
const HERO_NF = { idle: 8, walk: 8, attack: 9, hurt: 9, death: 9, roll: 9, runatk: 9 }
const HERO2 = { ranger: { cell: 144, ax: 72, ay: 100, s: 1, nf: { idle: 8, walk: 8, attack: 8, hurt: 9, death: 9, roll: 10, runatk: 9 } }, blader: { cell: 128, ax: 64, ay: 94, s: 1, nf: HERO_NF } } // 武士的腳比其他職業低約 2 px：ay = 中心 + 30
const ROYAL_SPR = { cell: 96, ax: 48, ay: 80, s: 1, nf: { idle: 8, walk: 8, attack: 8, hurt: 8, death: 8, roll: 8 } }
const SPR = {
    knight: { cell: 192, ax: 96, ay: 124, s: 1, nf: { idle: 8, walk: 8, attack: 9, hurt: 9, death: 8, roll: 8, runatk: 9 } }, slime: { cell: 96, ax: 48, ay: 84, s: 1 }, rabbit: { cell: 96, ax: 48, ay: 84, s: 1 },
    goblin: { cell: 96, ax: 47, ay: 78, s: 1 }, archer: { cell: 96, ax: 46, ay: 75, s: 1 }, warrior: { cell: 96, ax: 46, ay: 75, s: 1.25 },
    king: { cell: 192, ax: 96, ay: 150, s: 1.5 },
    mage: { cell: 136, ax: 68, ay: 96, s: 1, nf: HERO_NF }, // roll = 閃現
    // 弓手（素材包 弓手.zip）／武士（素材包 武士.zip，v1.4.5 新造型）
    ranger: HERO2.ranger, blader: HERO2.blader,
    // 王族：GM 專屬的騎士造型（素材包 王族.zip + PixelLab PixMiniMax）
    royal: ROYAL_SPR,
    // 死亡騎士：變身造型（素材包 死亡騎士.zip，使用者提供；按需載入，不在開場預載）。128px 圖格、每幀置中；腳底約在中心下方 30 px
    dknight: { cell: 128, ax: 64, ay: 90, s: 1.5, nf: { idle: 8, walk: 8, attack: 9, hurt: 9, death: 9, roll: 6, runatk: 9 } }, // s 1.5：不算頭上的火焰與武器，原圖從腳底到頭骨頂約 49px（騎士、弓手約 65px），放大後約 73px，比一般職業高一成多；只放大繪製，腳底基準線、血條與碰撞判定不變
    // 亡骨墓穴（各幀以圖格中心置中；ay = 腳底）。巫妖王圖太大，依動作拆成 5 張（split：圖名 lich_<動作>，列 = 方向）
    cskel: { cell: 124, ax: 62, ay: 104, s: 0.75, nf: CRYPT_NF }, cghoul: { cell: 126, ax: 63, ay: 106, s: 0.72, nf: CRYPT_NF },
    cnecro: { cell: 132, ax: 66, ay: 110, s: 0.75, nf: CRYPT_NF }, cguard: { cell: 132, ax: 66, ay: 110, s: 0.95, nf: CRYPT_NF },
    lich: { cell: 228, ax: 114, ay: 205, s: 1.05, nf: CRYPT_NF, split: true }
}
const ROW = { idle: 0, walk: 8, attack: 16, hurt: 24, death: 32, roll: 40, runatk: 48 }
const NF = { idle: 4, walk: 6, attack: 6, hurt: 2, death: 6, roll: 6 }
// directions: down, down-left, left, up-left, up, up-right, right, down-right
const nfOf = (key, act) => (SPR[key].nf || NF)[act]
const dirOf = (vx, vy) => (Math.round(Math.atan2(vy, vx) / (Math.PI / 4)) + 14) % 8
function drawSpr(key, act, dir, frame, x, y, scale = 1) {
    const d = SPR[key]; if (!d) return
    const k = d.split ? key + '_' + act : key, a = ATL[k], s = d.s * scale; if (!a) return
    blit(ctx, k, ((d.split ? 0 : ROW[act]) + dir) * a.cols + frame, x - d.ax * s, y - d.ay * s, s)
}
// 角色圖集某個動作的第幾格（idx）
const sprIdx = (key, act, dir, frame) => { const d = SPR[key], k = d.split ? key + '_' + act : key; return ((d.split ? 0 : ROW[act]) + dir) * ATL[k].cols + frame }

// 騎士技能動畫（素材包/特效/騎士：角色連同特效一起畫好的整套動畫）：圖格寬高、每列幀數、腳底錨點、播放秒數、rows = 8 方向各一列（否則整張依序排）
const KSK = {
    fire: { img: 'kfire', w: 212, h: 194, n: 9, ax: 106, ay: 128, dur: 0.72, rows: 8 },
    giant: { img: 'kgiant', w: 232, h: 212, n: 8, ax: 116, ay: 134, dur: 0.64, rows: 8 },
    gold: { img: 'kgold', w: 112, h: 112, n: 9, ax: 56, ay: 80, dur: 0.72, rows: 8 },
    spin: { img: 'kspin', w: 148, h: 128, n: 7, ax: 74, ay: 94 }
}
const KSKK = ['fire', 'giant', 'gold']
const SPIN_DUR = 5 // 迴旋斬持續秒數

// ───────────────────────── audio ─────────────────────────
let ac = null, master = null
const sfxBuf = {}, sfxLast = {}
const SFX = ['hit', 'sword-fight', 'hurt-man', 'death-man', 'monster-death', 'monster-landing', 'heavy-slash', 'roll']
const BGM = { menu: 'lonely-wandering', battle: 'start-fight', boss: 'scent-danger', soul: 'soul-bgm' } // soul：招魂師介面的情境音樂（打開招魂師才載入）
const bgmEl = {}; let bgmNow = null
// v1.13.1 音訊：遊戲音訊全關（靜音，或音樂與音效音量都是 0）時，不建立、不恢復音訊環境，背景音樂不播，不去搶手機的播放權（不打斷玩家自己的音樂）。
//   Beta 曾把 navigator.audioSession 設成 ambient（和其他 App 的音樂混播），但 ambient 會跟著 iPhone 的靜音開關：靜音模式下遊戲音樂與音效全部消失、
//   手動開啟也沒有聲音。遊戲本身的音訊優先，所以不再設定 audioSession（維持瀏覽器預設，和 v1.13.0 相同）；與其他 App 混播暫時不提供。
const audOff = () => !!save.mute || (setOf().sfx <= 0 && setOf().bgm <= 0)
function initAudio() {
    if (ac || audOff()) return
    try {
        ac = new (window.AudioContext || window.webkitAudioContext)()
        master = ac.createGain(); master.gain.value = sfxVol(); master.connect(ac.destination)
        for (const k in bgmEl) bgmWire(k) // 先建好的背景音樂（音訊環境還沒建立前開始播的）也接進來
        for (const n of SFX) fetch(`assets/audio/${n}.mp3`).then((r) => r.arrayBuffer()).then((b) => ac.decodeAudioData(b)).then((buf) => { sfxBuf[n] = buf }).catch(() => {})
    } catch (e) { ac = null }
}
function sfx(name, vol = 1, gap = 0.06, rate = 1) {
    if (!ac || !sfxBuf[name]) return
    const now = ac.currentTime; if (now - (sfxLast[name] || 0) < gap) return; sfxLast[name] = now
    const s = ac.createBufferSource(); s.buffer = sfxBuf[name]; s.playbackRate.value = rate * rnd(0.94, 1.06)
    const g = ac.createGain(); g.gain.value = vol; s.connect(g); g.connect(master); s.start()
}
function tone(freq, dur, type = 'sine', vol = 0.15, slide = 0, delay = 0) {
    if (!ac) return
    const t = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain()
    o.type = type; o.frequency.setValueAtTime(freq, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur)
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur)
    o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02)
}
let gemPitch = 0, gemT = 0
function gemSound() { if (!ac) return; if (ac.currentTime - gemT > 0.6) gemPitch = 0; if (ac.currentTime - gemT < 0.03) return; gemT = ac.currentTime; tone(700 + gemPitch * 40, 0.07, 'triangle', 0.07); gemPitch = Math.min(gemPitch + 1, 14) }
let bgmWant = null // 素材還在下載：音樂等載完再開始（弱網路時不和畫面素材搶頻寬）
// 背景音樂：每一首只有一個 <audio>（串流播放，不整首解碼進記憶體）。fade = 交叉淡入淡出（招魂師介面用）：舊的淡出後暫停（保留播放位置），
// 新的從原本的位置淡入；不帶 fade 的切換（出征、首領、結算）照舊立刻換歌、從頭播。BGF.m[首] = 目前的淡入倍率，BGF.d = 結果音效時暫時壓低的倍率
const BGF = { m: {}, d: 1, dT: 0, t: 0, rel: 0 }
// v1.11.1 手機音量修正：iOS Safari 的 <audio>.volume 是唯讀的（永遠 1），所以背景音樂的音量拖桿、靜音在 iPhone／iPad 上完全沒作用。
// 改成每一首 <audio> 接進 Web Audio（MediaElementSource → 增益節點），音量一律由增益節點控制；不支援時退回 el.volume。
// el.muted 另外跟著「音量是否為 0」：iOS 上 muted 有效，就算 Web Audio 接不上，靜音也一定生效。
const bgmNode = {}
function bgmWire(k) {
    const el = bgmEl[k]; if (!ac || !el || bgmNode[k] !== undefined) return
    try { const s = ac.createMediaElementSource(el), g = ac.createGain(); s.connect(g); g.connect(ac.destination); bgmNode[k] = g; el.volume = 1 } catch (e) { bgmNode[k] = null }
}
function bgmApply() {
    for (const k in bgmEl) {
        const el = bgmEl[k], v = clamp(bgmVol(k) * (BGF.m[k] == null ? 1 : BGF.m[k]) * (k === bgmNow ? BGF.d : 1), 0, 1), n = bgmNode[k]
        if (n) n.gain.value = v; else el.volume = v
        const m = v <= 0.0001; if (el.muted !== m) el.muted = m
    }
}
// 手機瀏覽器的音訊限制：觸控的 pointerdown 不算「使用者手勢」（只有 touchend／click／keydown 算），在那裡建立的 AudioContext 會一直停在 suspended，
// 遊戲音效完全沒聲音；切到背景再回來（iOS 會變成 interrupted）、來電之後也一樣。每次真正的使用者手勢都檢查一次：音訊環境沒在跑就恢復、該播的音樂被暫停了就接著播。
const AUD = { hid: false }
function audioWake() {
    if (document.hidden || audOff()) return
    initAudio()
    if (ac && ac.state !== 'running' && ac.state !== 'closed') ac.resume().catch(() => { })
    const el = bgmNow && bgmEl[bgmNow]; if (el && el.paused) el.play().catch(() => { })
}
for (const t of ['touchend', 'pointerup', 'click', 'keydown']) document.addEventListener(t, audioWake, { capture: true, passive: true })
// 切到背景：觸控裝置（手機、平板）把音樂暫停、音訊環境暫停（Android 不會在背景繼續播、iOS 回來時不會卡在 interrupted）；回到前景立刻接著播（失敗的話，下一次觸控時再接）。
// 桌機照舊（切分頁時音樂繼續播）。音量、靜音都存在設定裡，沒有被改動，回來時照原本的設定。
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        if (!('ontouchstart' in window)) return
        AUD.hid = true; if (ac && ac.state === 'running') ac.suspend().catch(() => { })
        for (const k in bgmEl) if (!bgmEl[k].paused) bgmEl[k].pause()
    } else if (AUD.hid || (ac && ac.state !== 'running')) { AUD.hid = false; audioWake() }
})
function bgmFadeTick() {
    const now = performance.now(), dt = Math.min(0.2, (now - (BGF.lt || now)) / 1000); BGF.lt = now; let busy = false
    for (const k in bgmEl) {
        const want = k === bgmNow ? 1 : 0, m = BGF.m[k] == null ? want : BGF.m[k], n = want > m ? Math.min(1, m + dt / 0.9) : Math.max(0, m - dt / 0.7)
        BGF.m[k] = n; if (n !== want) busy = true
        if (!want && n <= 0 && !bgmEl[k].paused) bgmEl[k].pause() // 淡出完成：暫停（播放位置保留，回來時接著播）
    }
    if (BGF.dT && now > BGF.dT) { BGF.d = Math.min(1, BGF.d + dt / 1.2); if (BGF.d >= 1) BGF.dT = 0; else busy = true } else if (BGF.dT) busy = true
    bgmApply(); if (!busy) { clearInterval(BGF.t); BGF.t = 0; BGF.lt = 0 }
}
function bgmFadeGo() { if (!BGF.t) { BGF.lt = performance.now(); BGF.t = setInterval(bgmFadeTick, 50) } }
// 招魂與融合的結果音效：背景音樂短暫壓低（不中斷），sec 秒後慢慢回到原本的音量
function bgmDuck(sec) { if (!bgmNow) return; BGF.d = 0.35; BGF.dT = performance.now() + sec * 1000; bgmApply(); bgmFadeGo() }
// 情境音樂用完後：淡出、暫停 90 秒都沒再用到就釋放（清掉來源，瀏覽器丟掉解碼緩衝；再打開時從快取讀，不重新下載）
function bgmRelease(k) {
    clearTimeout(BGF.rel); BGF.rel = setTimeout(() => { const el = bgmEl[k]; if (!el || bgmNow === k) return; el.pause(); el.removeAttribute('src'); el.load(); if (bgmNode[k]) bgmNode[k].disconnect(); delete bgmNode[k]; delete bgmEl[k]; delete BGF.m[k] }, 90000)
}
function playBgm(key, fade) {
    if (!loaded && key) { bgmWant = key; return }
    if (bgmNow === key) return
    const prev = bgmNow; bgmNow = key; BGF.d = 1; BGF.dT = 0
    for (const k in bgmEl) if (BGF.m[k] == null) BGF.m[k] = k === prev ? 1 : 0 // 還沒淡入淡出過的音樂：從目前的音量開始淡
    if (!fade) { for (const k in bgmEl) { if (k !== key) bgmEl[k].pause(); BGF.m[k] = k === key ? 1 : 0 } }
    if (prev === 'soul') bgmRelease('soul')
    if (!key) { bgmApply(); return }
    let el = bgmEl[key]
    if (!el) { el = bgmEl[key] = new Audio(aurl(`audio/${BGM[key]}.mp3`)); el.loop = true; el.preload = 'auto'; el.setAttribute('playsinline', ''); bgmWire(key); if (fade) BGF.m[key] = 0 }
    if (!fade) el.currentTime = 0; else if (BGF.m[key] == null) BGF.m[key] = 0
    bgmApply(); if (!document.hidden && !audOff()) el.play().catch(() => {})
    if (fade) bgmFadeGo()
}
// 招魂師介面開著 → 招魂音樂；關掉（任何方式：✕、Esc、離開村莊…）→ 淡回村莊音樂。每 15 幀檢查一次，快速開關也只是在同兩個 <audio> 之間淡入淡出
function soulBgmSync() {
    const want = state === 'town' && tfOpen()
    if (want && bgmNow === 'menu') playBgm('soul', true)
    else if (!want && bgmNow === 'soul') { if (state === 'town' || state === 'menu') playBgm('menu', true); else playBgm(null) }
}
// 治癒藥水（設定在 src/loot.js 的 CFG.pot）：POTK = 治癒量由高到低；自動喝水的預設門檻（生命低於幾 % 時喝）
const POT = window.OL_LOOT.CFG.pot, POTK = POT.list.slice().sort((a, b) => POT.heal[b] - POT.heal[a])
const POT_DEF = { pot_r: 80, pot_o: 50, pot_w: 25 }, POT_FX = { pot_r: ['potr', '#ff8a7a', 620], pot_o: ['poto', '#ffc060', 700], pot_w: ['potw', '#f2f8ff', 790] } // [喝水特效圖, 數字顏色, 音高]
// save.set.pot = { pot_r: [啟用 0/1, 門檻 %], … }
function potSet(s) {
    const o = {}
    for (const k of POT.list) { const a = s && typeof s === 'object' && Array.isArray(s[k]) ? s[k] : []; o[k] = [a.length && !a[0] ? 0 : 1, Number.isFinite(+a[1]) && a[1] !== null && a.length > 1 ? clamp(Math.round(+a[1] / 5) * 5, 5, 95) : POT_DEF[k] || 50] }
    return o
}
// 玩家設定（v1.0.1）：save.set = { bgm: 背景音樂 0–100, sfx: 遊戲音效 0–100, dm: 顯示戰鬥彈幕, pot: 自動喝水 }。存在存檔裡，跟著帳號同步
function setOf() {
    const s = save.set && typeof save.set === 'object' ? save.set : {}, v = (x) => (Number.isFinite(+x) && x !== null && x !== '' ? clamp(Math.round(+x), 0, 100) : 100)
    return { bgm: v(s.bgm), sfx: v(s.sfx), dm: s.dm !== false, q: s.q === 'high' || s.q === 'fast' ? s.q : 'auto', fps: !!s.fps, pot: potSet(s.pot), spec: s.spec !== false, cheer: s.cheer !== false, qf: [0, 1, 2, 3].map((i) => (Array.isArray(s.qf) && s.qf[i] ? 1 : 0)) } // qf：魂魄融合各品質（白綠藍紫）的快速融合，預設都不勾
}
const sfxVol = () => (save.mute ? 0 : 0.6 * setOf().sfx / 100)
const bgmVol = (k) => (save.mute ? 0 : (k === 'menu' || k === 'soul' ? 0.35 : 0.3) * setOf().bgm / 100) // 招魂音樂和村莊音樂的平均響度相同（-16 dB）
function applyVol() {
    if (master) master.gain.value = sfxVol(); bgmApply()
    const off = audOff(); if (off === AUD.off) return; const was = AUD.off; AUD.off = off
    if (off) { if (ac && ac.state === 'running') ac.suspend().catch(() => { }); for (const k in bgmEl) if (!bgmEl[k].paused) bgmEl[k].pause() } // 全關：放開音訊（音樂暫停、音訊環境暫停）
    else if (was !== false) audioWake() // 從全關（或還沒記錄過狀態）打開（靜音鍵、音量拖桿都是使用者手勢）：建立／恢復音訊、接著播目前的音樂
}
function setMute(m) {
    save.mute = m; persist(); const lm = $('#lgMute'); if (lm) lm.classList.toggle('off', m)
    applyVol()
    $('#btnMute').classList.toggle('off', m); $('#btnTownMute').classList.toggle('off', m)
}

// ───────────────────────── content: weapons & passives ─────────────────────────
const MAXW = 10, SLOTS = 5 // v1.11.0：每招技能最高 Lv10；升級卡只有職業技能（共通被動卡已移除）
// 職業：各有自己的武器池、起始武器、閃避方式與專屬機制
const CLASSES = {
    knight: { name: '騎士', spr: 'knight', hp: 120, start: 'sword', dash: '翻滾', dashCd: 2.2, c: '#9cd0ff',
        tag: '近戰・割草', lines: ['生命 120，以聖堂之劍近身斬擊；鋼鐵意志：受到的傷害 -15%', '翻滾：無敵閃避，冷卻 2.2 秒', '鬥氣：擊殺、斬中敵人與受傷都會累積，滿了就施放「迴旋斬」', '迴旋斬：5 秒內持續旋轉攻擊並把怪物吸到身邊，可自由移動，碰觸傷害 -60%', '技能：烈火斬、超巨斬、冰凍斬、金身強化、保護罩'] },
    mage: { name: '法師', spr: 'mage', hp: 80, start: 'orb', dash: '閃現', dashCd: 2.6, c: '#c79bff',
        tag: '遠程・爆發', lines: ['生命 80，以奧術飛彈遠距離轟炸', '閃現：瞬間傳送，落點引發奧術爆裂', '魔力護盾：每 12 秒抵擋一次傷害；奧術屏障：受到的傷害 -10%', '魔力過載：擊殺累積魔力，滿溢後 7 秒內冷卻 -40%、落雷不斷', '奧術精通：JOB 每 1 級，傷害 +1%（永久）', '法術：飛彈、連鎖閃電、烈焰爆破、冰刺、毒霧、光束、黑洞'] },
    // test: true = 測試中的職業（見 classOn）；wear：沒有自己的職業限定裝備時，可以穿戴哪個職業的（弓、輕甲等專屬裝備之後再加）
    archer: { name: '弓手', spr: 'ranger', hp: 100, start: 'bow', dash: '翻滾', dashCd: 1.8, c: '#9be36a', test: true, wear: 'mage',
        tag: '遠程・機動', lines: ['生命 100，以獵風長弓遠距離射出貫穿箭；輕裝閃避：受到的傷害 -10%', '翻滾：無敵閃避，冷卻 1.8 秒；翻滾後 2 秒內長弓射速 +50%', '專注：所有箭術的命中與擊殺都會累積；專注越高暴擊率越高（最多 +12%），滿了就施放「箭雨風暴」', '箭雨風暴：5 秒內連續速射，三分之一的箭鎖定王與精英；期間暴擊率 +20%，移動速度 +15%', '狩獵精通：JOB 每 1 級，傷害 +0.6%、攻擊速度 +0.4%（永久）', '技能：多重箭、箭雨、爆裂箭、貫穿狙擊、寒霜箭、旋風箭'] },
    swordsman: { name: '武士', spr: 'blader', hp: 110, start: 'blade', dash: '瞬步', dashCd: 1.9, c: '#ff8a6a', test: true, wear: 'knight',
        tag: '近戰・連擊', lines: ['生命 110，以疾風劍高速連斬，天生暴擊率 10%；心眼：受到的傷害 -10%', '瞬步：無敵突進並斬擊路徑上的敵人，冷卻 1.9 秒；瞬步後（或收刀 1.5 秒後）的第一刀是「拔刀」，傷害 +80%', '劍意：刀術命中、見切反擊與擊殺都會累積；劍意越高出手越快（最多 +15%），滿了就施放「千刃亂舞」', '千刃亂舞：3.5 秒內化為殘影連斬，一半的刀鎖定王與精英，最後以十字斬收招；期間碰觸傷害 -60%、移動速度 +15%', '破綻：對虛弱或暈眩中的敵人傷害 +25%', '武道精通：JOB 每 1 級，傷害 +0.5%、攻擊速度 +0.5%（永久）', '技能：月牙劍氣、瞬影突刺、居合斬、見切、劍舞、斷空斬'] }
}
const clsOf = (k) => CLASSES[k] ? k : 'knight'
// 職業在網路封包（城鎮、觀戰）裡的編號。只能往後加，不能改順序
const CLSK = ['knight', 'mage', 'archer', 'swordsman']
const clsAt = (i) => CLSK[i | 0] || 'knight'
const WEAPONS = {
    orb: { cls: 'mage', name: '奧術飛彈', g: '彈', c: '#7fb4ff', desc: ['射出追蹤敵人、命中後爆裂的奧術彈'] },
    chain: { cls: 'mage', name: '連鎖閃電', g: '電', c: '#bfe4ff', desc: ['閃電在 4 個敵人之間跳躍'] },
    meteor: { cls: 'mage', name: '烈焰爆破', g: '爆', c: '#ff9a4a', desc: ['在敵人腳下展開魔法陣，片刻後引爆'] },
    ice: { cls: 'mage', name: '冰晶地刺', g: '冰', c: '#a8e4ff', desc: ['朝敵人竄出一排冰刺，傷害並緩速'] },
    poison: { cls: 'mage', name: '劇毒瘴氣', g: '毒', c: '#9be36a', desc: ['在敵群中留下持續傷害的毒霧'] },
    laser: { cls: 'mage', name: '毀滅光束', g: '光', c: '#8fe9ff', desc: ['貫穿直線上所有敵人的光束'] },
    hole: { cls: 'mage', name: '虛空黑洞', g: '洞', c: '#c79bff', desc: ['召喚黑洞，吸入並撕裂敵人'] },
    sword: { cls: 'knight', name: '聖堂之劍', g: '劍', c: '#9cd0ff', desc: ['向最近的敵人揮出弧形斬擊'] },
    flame: { cls: 'knight', name: '烈火斬', g: '炎', c: '#ff9a4a', desc: ['重劍砸地，烈焰環灼燒四周並點燃敵人'] },
    giant: { cls: 'knight', name: '超巨斬', g: '巨', c: '#ffd766', desc: ['巨劍劈出一道直線斬擊，貫穿路徑上所有敵人'] },
    kice: { cls: 'knight', name: '冰凍斬', g: '冰', c: '#a8e4ff', desc: ['揮出寒冰劍氣，傷害並緩速前方敵人'] },
    gold: { cls: 'knight', name: '金身強化', g: '金', c: '#ffe27a', desc: ['每 20 秒化為金身 8 秒，傷害 +30%'] },
    // job: true = 隨職業技能樹一起推出的技能；技能樹系統還沒對該玩家開放時（見 jobOn）不會出現在升級選項裡
    judge: { cls: 'knight', job: true, name: '聖光審判', g: '聖', c: '#fff0a8', desc: ['召喚聖光轟擊視野內生命最高的敵人，造成範圍傷害'] },
    guard: { cls: 'knight', name: '保護罩', g: '盾', c: '#8fd0ff', desc: ['每 12 秒展開保護罩 5 秒，受到的傷害 -30%'] },
    // 弓手
    bow: { cls: 'archer', name: '獵風長弓', g: '弓', c: '#9be36a', desc: ['向最近的敵人射出貫穿 2 個敵人的箭'] },
    multi: { cls: 'archer', name: '多重箭', g: '散', c: '#c8f08a', desc: ['朝前方扇形齊射 5 支箭'] },
    rain: { cls: 'archer', name: '箭雨', g: '雨', c: '#8fd0ff', desc: ['在怪群最密集的地方降下箭雨，持續傷害範圍內的敵人'] },
    bomb: { cls: 'archer', name: '爆裂箭', g: '爆', c: '#ff9a4a', desc: ['朝王與精英（沒有時為最近的敵人）射出命中後爆炸的火藥箭，會越過擋路的小怪'] },
    snipe: { cls: 'archer', name: '貫穿狙擊', g: '狙', c: '#ffe27a', desc: ['瞄準王與精英（沒有時為生命最高的敵人），蓄力後射出貫穿直線上所有敵人的重箭'] },
    frost: { cls: 'archer', name: '寒霜箭', g: '霜', c: '#a8e4ff', desc: ['朝怪群密集處射出寒霜箭，命中後爆開冰霧，傷害並緩速周圍敵人'] },
    gale: { cls: 'archer', name: '旋風箭', g: '旋', c: '#b8ffd8', desc: ['震退身邊的敵人，並朝怪群射出緩慢前進的旋風，持續切割並捲入路徑上的敵人；旋風碰到王與精英會停留，並造成 1.5 倍傷害'] },
    // 武士
    blade: { cls: 'swordsman', name: '疾風劍', g: '刃', c: '#ff8a6a', desc: ['向最近的敵人快速斬出兩刀；收刀 1.5 秒後或瞬步之後的第一刀是「拔刀」，傷害 +80%'] },
    wave: { cls: 'swordsman', name: '月牙劍氣', g: '月', c: '#ffd0c0', desc: ['揮出一道貫穿敵人的月牙劍氣'] },
    thrust: { cls: 'swordsman', name: '瞬影突刺', g: '刺', c: '#e0c8ff', desc: ['分出殘影向前突刺，貫穿直線上的敵人'] },
    iai: { cls: 'swordsman', name: '居合斬', g: '閃', c: '#fff0d0', desc: ['收刀蓄力，瞬間斬出一道大範圍的居合斬'] },
    parry: { cls: 'swordsman', name: '見切', g: '見', c: '#8fe9ff', desc: ['每 10 秒進入見切架式：擋下下一次王的重擊、環境攻擊或重傷害（一擊超過最大生命 15%），反擊周圍敵人並斬向附近的王與精英；見切成功大量累積劍意'] },
    dance: { cls: 'swordsman', name: '劍舞', g: '舞', c: '#ffb0c8', desc: ['召喚 2 把靈劍環繞自身 6 秒，高速切割碰到的敵人'] },
    sever: { cls: 'swordsman', name: '斷空斬', g: '斷', c: '#ff6a5a', desc: ['在王與精英（沒有時為生命最高的敵人）身上斬出十字斷空斬，重創範圍內的敵人'] }
}
// ───────────────────────── 技能隨機成長（v1.11.0） ─────────────────────────
// 升級卡片只有職業技能：每張卡＝「哪一招 × 哪一種成長 × 品質」。同一招技能每場升到 Lv10 的結果都不一樣。
//   品質 0 白（普通）1 綠（優良）2 紫（稀有）3 紅（史詩）4 金（傳奇）：決定成長幅度；紅卡可能是技能的「質變」，金卡可能是「傳奇變異」。
//   成長線 [屬性, 名稱, 五種品質的數值（0 = 這個品質不會出現）, 累計上限, 顯示格式, 說明]
//     屬性：d 傷害%　c 冷卻%　a 範圍%　n 數量　j 跳躍／貫穿　t 持續　s 異常狀態　e 對精英與王%　p／m／h 技能專屬
//   機率與數值是可以持續調整的平衡參數（不是永久規則）；新增職業或技能時，一定要在這裡補上它的成長池。
const SGQ = [['普通', '#e9dfc6', '微幅'], ['優良', '#8fe08a', '小幅'], ['稀有', '#c98aff', '大幅'], ['史詩', '#ff6a5a', '巨大'], ['傳奇', '#ffcf4a', '極致']]
const SG_W = [48, 29, 16, 6, 1] // 每一張卡的品質權重（％）
const SG_SIG = 0.65, SG_GX = 0.6 // 抽到紅／金時，這張卡是質變／傳奇變異的機率（該技能還沒有的時候）
const SG_AREA = 2.2 // 範圍倍率上限（技能成長 × 全域範圍相乘之後）
const SG_CD = 0.14 // 任何技能兩次施放之間的最短間隔（秒）
const SG_PL = 1.5 // 每一級技能讓大招、閃現、BUFF 觸發的強度基數 +1.5（Lv10 × 5 招 = 76；舊版 Lv6 × 5 招 = 61）
const SG_DW = 1.3 // 抽成長方向時，「傷害」這一條的權重（其他方向都是 1）：傷害是所有流派都用得到的底，稍微常見一點
// 戰場歷練：每選一張成長卡，角色的基本能力也跟著成長（補回被移除的生命／回復／移動類共通被動卡的一部分；選卡畫面與成長面板都有寫）
const SG_HP = 2, SG_REGEN = 0.03, SG_SPD = 0.5, SG_DMG = 0 // v1.11.0 第二版：生命 4→2、回復 0.05→0.03（滿 49 張約 +98 生命、+1.5／秒，和舊版生命／回復卡滿級相當，不再兩者兼得還蓋過裝備）； 每張卡：最大生命 +4（並回復 4）、每秒回復 +0.05、移動速度 +0.5%。SG_DMG：技能傷害 %／張（v1.11.0 第二版起為 0：和逐招的傷害成長補的是同一個缺口，見經濟設計 Skill）
const sgVet = () => { let n = -1; for (const k in G.weapons) n += G.weapons[k] | 0; return Math.max(0, n) } // 這一場已經成長了幾次
const SG_MAG = 1.45 // 拾取範圍的基礎倍率（補回被移除的磁石卡的一部分）
const SG_PUBLIC = true // v1.11.0 技能隨機成長：2026-12-09 正式發布（false = Beta 站的每一場出征都是演習：不開伺服器場次、不掉寶、不結算）
const sgDrill = () => !SG_PUBLIC && BETA
const _D = [15, 22, 32, 45, 64], _C = [5, 7, 10, 14, 19], _A = [8, 12, 17, 24, 33], _T = [10, 15, 22, 32, 45], _E = [12, 18, 26, 38, 55], _N = [0, 0, 1, 1, 2]
const sgD = ['d', '傷害', _D, 300, 'p'], sgE = ['e', '對精英與王的傷害', _E, 150, 'p']
const sgC = (nm = '冷卻', cap = 50) => ['c', nm, _C, cap, 'c'], sgA = (nm = '範圍', cap = 60) => ['a', nm, _A, cap, 'p'], sgT = (nm = '持續時間', cap = 100) => ['t', nm, _T, cap, 'p'], sgN = (nm, cap = 2, v = _N) => ['n', nm, v, cap, 'n']
const SG = {
    // 騎士
    sword: { l: [sgD, sgC('出手間隔'), sgA('斬擊範圍'), ['n', '回身斬', [0, 0, 1, 1, 1], 1, 'x', '每次揮劍後，向背後追加一斬']], sig: ['旋風斬擊', '斬擊化為 360° 橫掃；已有回身斬時，改為追加第二圈（50% 傷害）'], gx: ['聖劍光波', '每第 3 次揮劍，沿斬擊方向追加一道貫穿的劍氣（70% 傷害）'] },
    flame: { l: [sgD, sgC(), sgA('烈焰範圍'), ['s', '燃燒傷害', [1, 2, 3, 4, 6], 12, 'b'], ['t', '燃燒時間', [0, 1, 1, 2, 3], 4, 's']], sig: ['焦土', '原地留下 4 秒火海，持續灼燒踏入的敵人'], gx: ['煉獄擴散', '烈焰環向外再爆開一圈（範圍 ×1.6，70% 傷害並點燃）'] },
    giant: { l: [sgD, sgC(), sgA('斬擊長寬'), sgE], sig: ['裂地', '沿斬擊線接連引爆三次地裂（每次 50% 傷害）'], gx: ['十字天崩', '同時向左右兩側各劈出一斬（60% 傷害）'] },
    kice: { l: [sgD, sgC(), sgA('劍氣範圍'), ['s', '凍結時間', [0, 0.3, 0.5, 0.7, 1], 2, 's']], sig: ['冰封雙斬', '同時斬向背後；凍結中的敵人受到你的所有傷害 +25%'], gx: ['霜環', '寒冰劍氣化為 360° 冰環'] },
    gold: { l: [['p', '金身傷害加成', [6, 9, 13, 18, 25], 50, 'p'], ['t', '金身持續', [0.6, 0.9, 1.3, 1.8, 2.5], 5, 's'], sgC('冷卻', 40), ['m', '金身移動速度', [0, 4, 6, 8, 12], 20, 'p']], sig: ['戰神降臨', '啟動時金光震退敵人；金身期間每次擊殺回復 0.5 生命'], gx: ['神威', '金身期間暴擊率 +15%'] },
    judge: { l: [sgD, sgC(), sgA('聖光範圍'), sgN('聖光')], sig: ['神罰', '聖光命中的敵人暈眩 1 秒；1 秒後原地再落下一道 50% 傷害的餘暉'], gx: ['天譴', '第一道聖光落下後，向四周擴散 4 道小聖光（40% 傷害）'] },
    guard: { l: [['p', '減傷', [3, 4, 6, 8, 11], 30, 'p'], ['t', '保護罩持續', [0.5, 0.7, 1, 1.4, 2], 3, 's'], sgC('冷卻', 40), ['h', '展開時回復生命', [1, 1.5, 2, 3, 4], 6, 'p']], sig: ['聖盾反震', '保護罩結束時爆出衝擊波，並回復 8% 生命'], gx: ['聖域展開', '保護罩展開時震開周圍敵人並凍結 1.5 秒'] },
    // 法師
    orb: { l: [sgD, sgC('施法間隔'), sgA('爆裂範圍'), sgN('奧術彈', 3)], sig: ['奧術連爆', '飛彈爆裂後，原地再爆裂一次（50% 傷害）'], gx: ['奧術洪流', '每第 4 次施放，額外向四周齊射 8 顆奧術彈（70% 傷害）'] },
    chain: { l: [sgD, sgC(), ['j', '跳躍次數', [1, 1, 2, 3, 4], 8, 'n'], ['s', '麻痺時間', [0, 0.2, 0.3, 0.45, 0.6], 0.9, 's']], sig: ['分岔閃電', '從第一個目標分出第二道閃電（跳躍數減半，70% 傷害）'], gx: ['雷暴', '連鎖結束 0.5 秒後，所有被擊中的敵人再被電擊一次（40% 傷害）'] },
    meteor: { l: [sgD, sgC(), sgA('爆破範圍'), sgN('魔法陣', 3), ['s', '爆破點燃', [0, 2, 3, 4, 6], 10, 'b']], sig: ['隕星', '每次施放的第一個魔法陣變成巨型（範圍 +50%、傷害 +60%）'], gx: ['連環隕落', '爆破擊殺敵人時，在另一個敵人腳下追加魔法陣（每次施放最多 2 個）'] },
    ice: { l: [sgD, sgC(), sgA('冰刺範圍'), ['n', '冰刺數量', [1, 1, 2, 2, 3], 5, 'n'], ['s', '凍結時間', [0, 0.25, 0.4, 0.6, 0.8], 1.6, 's']], sig: ['雙向冰棘', '同時向背後竄出一排冰刺'], gx: ['冰河爆裂', '每排冰刺的盡頭爆出冰環，凍結 1.2 秒並造成 150% 傷害'] },
    poison: { l: [sgD, sgC(), sgA('毒霧範圍'), sgT('毒霧持續'), sgN('毒霧')], sig: ['蝕骨毒霧', '毒霧緩速敵人，且傷害隨存在時間增強（每秒 +15%，最多 +60%）'], gx: ['活體瘴氣', '毒霧會緩慢追著附近的敵人移動'] },
    laser: { l: [sgD, sgC(), sgA('光束長寬'), sgE], sig: ['雙向光束', '同時向背後發射'], gx: ['稜鏡折射', '同時向左右兩側折射出兩道光束（60% 傷害）'] },
    hole: { l: [sgD, sgC(), sgA('黑洞範圍'), sgT('黑洞持續', 80)], sig: ['坍縮爆炸', '黑洞消散時大爆炸'], gx: ['雙星', '同時召喚第二個較小的黑洞（範圍 70%）'] },
    // 弓手
    bow: { l: [sgD, sgC('射擊間隔'), sgN('箭', 3), ['j', '貫穿', [1, 1, 2, 2, 3], 5, 'n']], sig: ['追風連射', '每第 3 次射擊，立刻再追加一輪齊射'], gx: ['破魔箭', '每支箭命中第一個敵人時爆裂，造成 60% 範圍傷害'] },
    multi: { l: [sgD, sgC(), ['n', '箭矢數量', [1, 1, 2, 2, 3], 4, 'n'], ['j', '貫穿', [0, 1, 1, 2, 2], 3, 'n']], sig: ['彈幕', '連續齊射兩輪'], gx: ['迴旋箭矢', '箭飛到盡頭後折返，回程造成 50% 傷害'] },
    rain: { l: [sgD, sgC(), sgA('箭雨範圍'), sgT('箭雨持續'), sgN('箭雨')], sig: ['釘刺', '箭雨中的敵人緩速，結束時再落下一波重箭（400% 傷害）'], gx: ['天罰重箭', '箭雨期間每秒落下一支重箭，轟擊範圍內生命最高的敵人（300% 傷害）'] },
    bomb: { l: [sgD, sgC(), sgA('爆炸範圍'), ['s', '爆炸點燃', [0, 2, 3, 4, 6], 10, 'b'], sgE], sig: ['連環爆破', '爆炸後分裂出 4 支小型爆裂箭'], gx: ['雙發', '一次射出兩支爆裂箭，第二支飛向另一個目標'] },
    snipe: { l: [sgD, sgC(), sgA('射程與箭寬'), sgE], sig: ['破甲', '命中的敵人 4 秒內受到的所有傷害 +15%；對精英與王傷害 +30%'], gx: ['連珠', '狙擊擊殺瞄準的目標時，立刻再狙擊下一個（每次施放最多追加 2 箭）'] },
    frost: { l: [sgD, sgC(), sgA('冰霧範圍'), ['s', '凍結時間', [0, 0.3, 0.5, 0.7, 1], 1.8, 's', '無法凍結的王改為受到 +30% 傷害']], sig: ['冰封領域', '命中處留下 4 秒寒霜地帶，持續緩速並傷害'], gx: ['碎冰', '冰霧爆開 0.6 秒後再碎裂一次（80% 傷害）'] },
    gale: { l: [sgD, sgC(), sgA('旋風範圍'), sgT('旋風持續', 80)], sig: ['風暴眼', '旋風消散時爆開，擊退並重創周圍敵人'], gx: ['雷雲', '旋風行進時每 0.6 秒引下一道落雷'] },
    // 武士
    blade: { l: [sgD, sgC('出手間隔'), sgA('斬擊範圍'), ['n', '三連斬', [0, 0, 1, 1, 1], 1, 'x', '每次出手追加第三刀（130% 傷害）']], sig: ['劍壓', '每一刀向前放出一道貫穿的劍壓（50% 傷害）'], gx: ['拔刀・極', '每第 4 次出手必定是「拔刀」（傷害 +80%）'] },
    wave: { l: [sgD, sgC(), sgA('劍氣大小與射程'), sgN('劍氣')], sig: ['背月', '同時向背後揮出一道劍氣'], gx: ['月華', '劍氣消散時爆開，造成 100% 範圍傷害'] },
    thrust: { l: [sgD, sgC(), sgA('突刺距離與寬度'), sgE], sig: ['影襲', '殘影在終點旋斬一圈，再沿原路折返突刺一次'], gx: ['千影', '同時向左右兩側各分出一道殘影突刺（60% 傷害）'] },
    iai: { l: [sgD, sgC(), sgA('居合範圍'), sgE], sig: ['無明', '命中的敵人 1.2 秒後被延遲的斬擊再次撕裂（60% 傷害）'], gx: ['心眼一閃', '居合斬必定暴擊'] },
    parry: { l: [['d', '反擊傷害', _D, 150, 'p'], sgC('冷卻', 40), sgA('反擊範圍'), ['s', '反擊凍結', [0, 0.4, 0.6, 0.8, 1.2], 1.5, 's'], sgE], sig: ['明鏡止水', '見切成功後 4 秒內傷害 +30%，並回復 6% 生命'], gx: ['後之先', '見切成功時，其他技能的冷卻立刻縮短 2 秒'] },
    dance: { l: [sgD, ['t', '劍舞持續', [0.6, 0.9, 1.3, 1.8, 2.5], 4, 's'], sgA('環繞範圍', 50), sgN('靈劍', 3), sgC('冷卻', 40)], sig: ['飛劍', '劍舞結束時，靈劍射向四周的敵人'], gx: ['雙環劍陣', '外圈再展開一環同樣數量的靈劍'] },
    sever: { l: [sgD, sgC(), sgA('斷空範圍'), sgE], sig: ['次元裂隙', '斷空斬留下裂隙 2 秒，持續撕裂範圍內的敵人'], gx: ['斷界', '斬殺生命低於 25% 的一般敵人；對生命低於 25% 的精英與王傷害 +50%'] }
}
// 各招「傷害」成長線的幅度倍率（× _D，上限也跟著乘）。舊版各招從 Lv1 到滿級的成長幅度差很多（聖堂之劍約 2.4 倍、箭雨約 11 倍），
//   這裡逐招用木樁實測校準（v1.11.0 第二版）：30～40 張卡時，隨機選卡 ≈ 舊版同卡數的 0.75～1 倍、合理選卡 ≈ 1～1.3 倍（單體）；不再另乘戰場歷練。調整單一技能的強度時改這張表
const SG_DCAP = 90 // 傷害成長線的上限＝90% × 該招倍率（v1.11.0 第二版由 120 降低；大約是隨機成長平均值的 1.2 倍）：只選傷害很快就會封頂，之後得往範圍、冷卻、段數與質變發展
const SG_X = {
    sword: 0.9, flame: 1.3, giant: 0.8, kice: 1.8, judge: 2,
    orb: 1.8, chain: 1.8, meteor: 2.1, ice: 0.7, poison: 2.1, laser: 0.7, hole: 2.1,
    bow: 2.1, multi: 1.8, rain: 2.2, bomb: 0.9, snipe: 0.7, frost: 1.9, gale: 1,
    blade: 1.8, wave: 2.6, thrust: 1.6, iai: 0.75, dance: 3, sever: 1.15
}
for (const k in SG_X) { const S = SG[k], i = S ? S.l.findIndex((L) => L[0] === 'd') : -1; if (i >= 0) S.l[i] = ['d', '傷害', _D.map((v) => Math.round(v * SG_X[k])), Math.round(SG_DCAP * SG_X[k]), 'p'] }
const sgNum = (v) => String(+(+v).toFixed(2))
// 一條成長的文字：「傷害 +30%」「冷卻 -10%」「奧術彈 +1」「凍結時間 +0.5 秒」
const sgFmt = (L, v) => (L[4] === 'x' ? L[1] : L[1] + (L[4] === 'c' ? ' -' : ' +') + sgNum(v) + (L[4] === 'p' || L[4] === 'c' ? '%' : L[4] === 's' ? ' 秒' : L[4] === 'b' ? '／秒' : ''))
// 這一場每招技能累積的成長：G.gw[技能] = { 屬性: 累計值, sig, gx, log: [[成長線, 品質, 數值]] }
const GW0 = Object.freeze({ d: 0, c: 0, a: 0, n: 0, j: 0, t: 0, s: 0, e: 0, p: 0, m: 0, h: 0, sig: 0, gx: 0, log: Object.freeze([]) })
const gwOf = (k) => (G && G.gw && G.gw[k]) || GW0
const gD = (g) => (1 + g.d / 100) * (G.sgV || 1) // 傷害倍率＝這招自己的傷害成長 × 戰場歷練（每張成長卡 +SG_DMG%）
const gC = (g) => 1 - g.c / 100 // 冷卻倍率
const gE = (g) => 1 + g.e / 100 // 對精英與王
const gAr = (g) => Math.min(SG_AREA, G.st.area * (1 + g.a / 100)) // 範圍倍率（含全域範圍；有上限）
const sgPickQ = () => { let r = Math.random() * 100; for (let q = 0; q < 5; q++) if ((r -= SG_W[q]) < 0) return q; return 0 }
// 這個品質抽得到的成長線（已達上限的不會再出現）
function sgLines(k, q, g) {
    const out = []
    SG[k].l.forEach((L, i) => { const v = L[2][q]; if (!v) return; const left = L[3] - g[L[0]]; if (left <= 1e-6) return; out.push({ li: i, v: +Math.min(v, left).toFixed(2) }) })
    return out
}
// 產生一張卡。taken：這一手已經出現過的「技能:成長」；loose：允許同一條成長、不同品質
function sgCard(k, lv, taken, loose) {
    const g = gwOf(k)
    for (let i = 0; i < 10; i++) {
        const q = sgPickQ(); let c = null
        if (q === 3 && !g.sig && Math.random() < SG_SIG) c = { li: 'sig', v: 0 }
        else if (q === 4 && !g.gx && Math.random() < SG_GX) c = { li: 'gx', v: 0 }
        else {
            const ls = sgLines(k, q, g); if (!ls.length) continue
            let tot = 0; for (const x of ls) tot += SG[k].l[x.li][0] === 'd' ? SG_DW : 1
            let r = Math.random() * tot; c = ls[ls.length - 1]
            for (const x of ls) { if ((r -= SG[k].l[x.li][0] === 'd' ? SG_DW : 1) < 0) { c = x; break } }
        }
        const key = k + ':' + c.li + (loose ? ':' + q : '')
        if (taken.has(key)) continue
        taken.add(k + ':' + c.li); taken.add(k + ':' + c.li + ':' + q)
        return { kind: 'w', k, lv, q, li: c.li, v: c.v }
    }
    return null
}
// 套用一張卡（選卡當下、觀戰端重播都用這個）
function sgApply(ch) {
    const S = SG[ch.k]; if (!S) return
    const g = G.gw[ch.k] || (G.gw[ch.k] = { ...GW0, log: [] })
    if (ch.li === 'sig') g.sig = 1
    else if (ch.li === 'gx') { g.gx = 1; if (S.l[0][0] === 'd') g.d += 20 }
    else { const L = S.l[ch.li]; if (!L) return; g[L[0]] = +Math.min(L[3], g[L[0]] + ch.v).toFixed(2) }
    g.log.push([ch.li, ch.q, ch.v])
}
// v1.11.0 營運觀察（2026-12-09）：這一場的選卡與戰力摘要，只在本機累積，結算時跟著 run_settle 一次送出（p_sg）。
//   戰鬥中不送任何請求；只是分析用的用戶端回報，伺服器不拿它發放任何資產（掉落、金幣、經驗照舊只看伺服器自己的紀錄）。
//   of／pk：五種品質「出現／被選」的卡數；od／pd：成長方向（d c a n j t s e p m h sig gx new）出現／被選的次數
const sgoKey = (ch) => (!ch.lv ? 'new' : typeof ch.li === 'number' ? ((SG[ch.k] && SG[ch.k].l[ch.li]) || ['?'])[0] : String(ch.li))
function sgoNew() {
    const eq = {}, aw = G.aw
    for (const [s] of GEAR_SLOTS) { const o = save.eq[s], I = o && ITEMS[o.k]; if (I && canWear(I, G.cls)) eq[s] = [I.q | 0, effE(o) | 0] }
    return { v: 1, n: 0, of: [0, 0, 0, 0, 0], pk: [0, 0, 0, 0, 0], od: {}, pd: {}, eq, atk: Math.round(G.gear.atk || 0), hp0: Math.round(G.p.maxHp), aw: aw ? Math.round((aw.ba || 0) + (aw.dmg || 0)) : 0, job: G.jobLv0 | 0, nf: G.nf ? G.nf.k : '', pool: (G.pool || []).slice(0, 8) }
}
function sgoOffer(list) { const o = G.sgo; if (!o) return; for (const ch of list) { o.of[ch.q | 0]++; const k = sgoKey(ch); o.od[k] = (o.od[k] | 0) + 1 } }
function sgoPick(ch) { const o = G.sgo; if (!o) return; o.n++; o.pk[ch.q | 0]++; const k = sgoKey(ch); o.pd[k] = (o.pd[k] | 0) + 1 }
// v1.12.0 營運觀察：霸王（AI）這一場做了什麼 [個性, 格擋, 格擋被打破, 被繞背, 格擋撐完（之後反擊）, 後躍, 啃肉, 啃肉被打斷, 啃肉吃完, 暴怒, 撞上障礙物, 說了幾句, 新版（1）]
const sgoGk = (m) => { if (!m) return null; const n = m.n || {}
    // 巫妖王：[個性, 魂盾, 被打破, 反噬炸到玩家, 玩家退開, 瞬移, 汲取, 汲取被反制, 汲取成功, 失態, 獨白, 說了幾句, 2, 佈局連招, 陷阱命中]
    if (m.lk) return ['lk:' + m.tk, n.ward | 0, n.wbrk | 0, n.wnova | 0, n.wsafe | 0, n.blink | 0, n.sip | 0, n.sback | 0, n.sfed | 0, n.rattle | 0, n.mono | 0, n.say | 0, 2, n.combo | 0, n.trapHit | 0]; return [m.tk, n.guard | 0, n.gbrk | 0, n.flank | 0, n.gok | 0, n.leap | 0, n.eat | 0, n.choke | 0, n.fed | 0, n.fury | 0, m.crashN | 0, n.say | 0, m.v2 ? 1 : 0] }
// 結算時送出的摘要（約 1～2 KB）：技能最終等級與累積成長、寶箱 BUFF、變身、首領戰
function sgoOut() {
    const o = G.sgo; if (!o) return null
    const w = {}; for (const k in G.weapons) { const g = gwOf(k), r = [G.weapons[k] | 0]; for (const a of ['d', 'c', 'a', 'n', 'j', 't', 's', 'e', 'p', 'm', 'h']) r.push(+(+g[a] || 0).toFixed(2)); r.push(g.sig ? 1 : 0, g.gx ? 1 : 0); w[k] = r }
    const bf = {}; for (const k in G.buffs) if (G.buffs[k] > 0) bf[k] = G.buffs[k]
    return { v: 1, b: BUILD, sg: SG_PUBLIC ? 1 : 0, cls: G.cls, job: o.job, eq: o.eq, atk: o.atk, hp0: o.hp0, aw: o.aw, nf: G.nf ? G.nf.k : o.nf, pool: o.pool, w, n: o.n, of: o.of, pk: o.pk, od: o.od, pd: o.pd, bf,
        lv: G.p.lvl | 0, t: Math.floor(G.t), kills: G.kills | 0, dmg: Math.round(G.dmgDealt), hp: Math.round(G.p.maxHp), tf: G.tfN | 0, b0: o.b0 || null, b1: o.b1 || null, rev: G.revUsed ? 1 : 0,
        pc: G.pk || 0, gk: sgoGk(o.m), sl: G.stat ? [G.stat.slamN | 0, G.stat.slamD | 0] : null } // v1.12.0：pc 時間軸倍率（1.2＝5:00 終局王；0＝6:00）、gk 霸王的行為次數、sl 被王的招式打中的次數與傷害
}
// 卡片文字：{ title 成長名稱, val 這次的數值, sub 補充（累計／說明） }
function sgText(ch) {
    const S = SG[ch.k], g = gwOf(ch.k)
    if (ch.li === 'sig' || ch.li === 'gx') { const M = S[ch.li]; return { title: (ch.li === 'gx' ? '傳奇變異・' : '技能質變・') + M[0], val: M[1], sub: ch.li === 'gx' && S.l[0][0] === 'd' ? '並使傷害 +20%' : '', mut: 1 } }
    const L = S.l[ch.li]; if (!L) return { title: '', val: '', sub: '' }
    if (L[4] === 'x') return { title: '技能變化・' + L[1], val: L[5] || '', sub: '', mut: 1 }
    const tot = +Math.min(L[3], g[L[0]] + ch.v).toFixed(2)
    const cap = sgCap(ch) // 受上限影響：大字寫卡片原本的提升，下面再列實際生效與溢出
    return { title: SGQ[ch.q][2] + L[1] + '強化', val: cap && cap.raw ? L[1] + ' ' + cap.raw : sgFmt(L, ch.v), sub: (g[L[0]] ? '累計 ' + sgFmt(L, tot).slice(L[1].length + 1) : '') + (L[5] ? (g[L[0]] ? '　' : '') + L[5] : ''), cap }
}
// v1.13.1 成長上限的資訊（只改顯示，不改數值）：這張卡的原始提升、實際生效、超過上限沒有計入的部分。沒有受上限影響時回傳 null。
//   上限有兩種：每條成長線的累計上限（L[3]；抽卡時卡上的數值就已經截到剩下的空間），
//   以及範圍的總倍率上限（SG_AREA：技能的範圍成長 × 全域範圍，相乘之後最多 2.2 倍）。
//   v1.13.1 第二版再加上技能本身的上限：數量／跳躍的硬上限（SG_HC）、冷卻的最低間隔（sgCdFloor），
//   以及「只有部分效果受限」的情況（part：例如聖劍光波的長度已達上限，但斬擊範圍照常增加）。
// 技能程式裡寫死的數量上限 [最多, 基本值, 加成的職業節點, 說明]。目前技能樹分歧最多 3 級，成長線的累計上限都比它低，實際碰不到；數值調整後會自動顯示
const SG_HC = { chain: { j: [16, 4, 'chain_a', '每道閃電最多跳 16 次'] }, ice: { n: [14, 5, 'ice_b', '每次最多 14 根冰刺'] }, multi: { n: [12, 5, 'multi_a', '每輪最多 12 支箭'] } }
// 冷卻的最低間隔：金身、保護罩、劍舞的冷卻不會短於「持續時間＋固定間隔」（和技能程式裡的 Math.max 相同）。回傳 [不含冷卻成長的冷卻, 最低間隔, 說明]
function sgCdFloor(k, g, stcd) {
    if (k === 'gold') return [20 * stcd, 8 + g.t + 0.6 * J('gold_m') + 4, '金身結束後至少間隔 4 秒']
    if (k === 'guard') return [12 * stcd * (1 - 0.04 * J('guard_m')), 5 + g.t + 2, '保護罩結束後至少間隔 2 秒']
    if (k === 'dance') return [14 * stcd, 6 + g.t + 0.8 * J('dance_a') + 0.5, '劍舞結束後至少間隔 0.5 秒']
    return null
}
// 範圍變大之後，某個子效果已達自己的上限（其他部分照常增加）：回傳說明或空字串。ar = 這招的範圍倍率
const sgAreaPart = (k, g, ar) => (k === 'sword' && g.gx && 280 * ar > 520 ? '聖劍光波的長度已達上限，斬擊範圍照常增加' : '')
// 自己這場戰鬥的屬性（觀戰時 G 是對方的畫面、G.st 是狀態代碼，不顯示上限資訊）
const capSt = () => (G && G.st && typeof G.st === 'object' && G.st.area > 0 ? G.st : null)
function sgCap(ch) {
    if (!capSt()) return null
    const S = SG[ch.k], L = S && S.l[ch.li]; if (!L || L[4] === 'x') return null
    const g = gwOf(ch.k), raw = +(L[2][ch.q] || ch.v), line = Math.max(0, Math.min(ch.v, L[3] - g[L[0]]))
    let eff = line, why = line < raw - 1e-6 ? `已達${L[1]}成長上限` : ''
    if (L[0] === 'a' && G && G.st && G.st.area > 0) { // 範圍：再看總倍率上限（以選卡當下的全域範圍計算）
        const room = Math.max(0, (SG_AREA / G.st.area - 1) * 100 - g.a)
        if (room < eff - 1e-6) { eff = room; why = '已達範圍倍率上限' }
    }
    const hc = SG_HC[ch.k] && SG_HC[ch.k][L[0]]
    if (hc) { const room = Math.max(0, hc[0] - hc[1] - J(hc[2]) - g[L[0]]); if (room < eff - 1e-6) { eff = room; why = '已達技能上限：' + hc[3] } }
    if (L[0] === 'c' && G && G.st) { const fl = sgCdFloor(ch.k, g, G.st.cd); if (fl && fl[0] > 0) { const room = Math.max(0, (1 - fl[1] / fl[0]) * 100 - g.c); if (room < eff - 1e-6) { eff = room; why = '冷卻已達最低間隔：' + fl[2] } } }
    eff = +eff.toFixed(2)
    if (eff >= raw - 1e-6) { // 全部生效：再看有沒有子效果已達上限
        const pt = L[0] === 'a' && G && G.st ? sgAreaPart(ch.k, g, Math.min(SG_AREA, G.st.area * (1 + (g.a + eff) / 100))) : ''
        return pt ? { part: 1, why: pt } : null
    }
    const f = (v) => sgFmt(L, v).slice(L[1].length + 1), over = +(raw - eff).toFixed(2)
    return { raw: f(raw), eff: f(eff), over: f(over).replace(/^[+-]/, ''), none: eff <= 1e-6, why }
}
// v1.13.1 第二版：BUFF 卡受上限影響的說明（只改顯示）。巨人之握：各技能的範圍上限；迅捷禱言：有最低間隔的技能；鷹眼：暴擊率超過 100% 的部分。
//   回傳 { head, rows: [[技能或屬性, 實際生效, 是否還有效果]], why }；沒有受影響時回傳 null
function bfCap(ch) {
    const st = capSt(); if (!st || !G.weapons) return null
    const rows = [], own = Object.keys(G.weapons).filter((k) => G.weapons[k] > 0 && WEAPONS[k]), pct = (v) => sgNum(+v.toFixed(1)) + '%'
    if (ch.k === 'b_area') {
        const A = st.area
        for (const k of own) {
            const g = gwOf(k); let f = 1, note = ''
            if (SG[k] && SG[k].l.some((L) => L[0] === 'a')) { const m = 1 + g.a / 100; f = (Math.min(SG_AREA, (A + 0.1) * m) - Math.min(SG_AREA, A * m)) / (0.1 * m); note = sgAreaPart(k, g, Math.min(SG_AREA, (A + 0.1) * m)) }
            else if (k === 'multi') f = (Math.min(1.6, A + 0.1) - Math.min(1.6, A)) / 0.1 // 多重箭：箭的大小與射程最多 1.6 倍
            else if (k === 'bow' && A + 0.1 > 1.6) note = '箭的粗細已達上限，貫穿照常增加'
            if (f < 1 - 1e-6) rows.push([WEAPONS[k].name, f <= 1e-6 ? '不生效' : '+' + pct(10 * f), f > 1e-6])
            else if (note) rows.push([WEAPONS[k].name, note, true])
        }
        return rows.length ? { head: '部分技能已達範圍上限', rows, why: '原始提升：攻擊範圍 +10%；沒有列出的技能與其他範圍效果照常生效' } : null
    }
    if (ch.k === 'b_haste') {
        for (const k of own) {
            const fl = sgCdFloor(k, gwOf(k), st.cd); if (!fl) continue
            const u = fl[0] * (1 - gwOf(k).c / 100), a0 = Math.max(fl[1], u), a1 = Math.max(fl[1], u * 0.93), f = u > 0 ? (a0 - a1) / (u * 0.07) : 1
            if (f < 1 - 1e-6) rows.push([WEAPONS[k].name, f <= 1e-6 ? '不生效' : '-' + pct(7 * f), f > 1e-6])
        }
        return rows.length ? { head: '部分技能的冷卻已達最低間隔', rows, why: '原始提升：技能冷卻 -7%；這些技能結束後要間隔固定秒數才能再施放，沒有列出的技能照常生效' } : null
    }
    if (ch.k === 'b_crit') {
        const cr = st.crit; if (cr + 0.06 <= 1 + 1e-9) return null
        const e = Math.max(0, 1 - cr) * 100
        return { head: '暴擊率最多 100%', rows: [['暴擊率', e <= 1e-6 ? '不生效' : '+' + pct(e), e > 1e-6]], why: '原始提升：暴擊率 +6%；暴擊傷害 +15% 照常生效' }
    }
    return null
}
// 一招技能目前的成長摘要（暫停畫面、結算、技能圖示的提示）：[[文字, 品質顏色用的最高品質]]
function sgSummary(k) {
    const S = SG[k], g = gwOf(k), out = []
    if (!S) return out
    S.l.forEach((L) => { const v = g[L[0]]; if (v) out.push(L[4] === 'x' ? L[1] : sgFmt(L, v)) })
    if (g.sig) out.push('【' + S.sig[0] + '】'); if (g.gx) out.push('【' + S.gx[0] + '】')
    return out
}
// 職業公會的滿級示範：一組固定、具代表性的 Lv10 成長（含質變，不含傳奇變異）
function sgDemo(k) {
    const S = SG[k], g = { ...GW0, log: [] }
    if (S) { S.l.forEach((L) => { g[L[0]] = +Math.min(L[3], (L[2][2] || L[2][3] || L[2][4]) * (L[4] === 'n' || L[4] === 'x' ? 1 : 2)).toFixed(2) }); g.sig = 1 }
    return g
}
const META = {
    might: { name: '王國軍備', desc: '傷害 +5%', max: 5 }, hp: { name: '堅韌體魄', desc: '最大生命 +10', max: 5 },
    speed: { name: '行軍訓練', desc: '移動速度 +3%', max: 5 }, xp: { name: '學者教誨', desc: '經驗值 +6%', max: 5 }, greed: { name: '商會契約', desc: '金幣 +15%', max: 5 }
}
const metaLv = (k) => save.meta[k] || 0
const metaCost = (k) => 40 * (metaLv(k) + 1)

// ───────────────────────── content: items & equipment（道具與裝備） ─────────────────────────
// 裝備欄位（順序 = 裝備視窗的排列：前五個在左排、後五個在右排）。戒指有兩格，道具的 slot 寫 'ring' 即可。
const GEAR_SLOTS = [['head', '頭部'], ['body', '衣服'], ['belt', '腰帶'], ['legs', '褲子'], ['foot', '腳部'], ['neck', '項鍊'], ['weapon', '武器'], ['hand', '手部'], ['ring1', '戒指'], ['ring2', '戒指']]
const SLOT_NAME = { head: '頭部', body: '衣服', belt: '腰帶', legs: '褲子', foot: '腳部', neck: '項鍊', weapon: '武器', hand: '手部', ring: '戒指' }
const SLOT_GHOST = { head: 0, hand: 1, foot: 2, legs: 3, belt: 4, body: 5, ring1: 7, ring2: 8, neck: 9, weapon: 10 } // 空欄位顯示的剪影（gear.png 的圖格）
// 裝備能力：[名稱, 顯示格式]。實際套用在 calcStats／newGame。
const pct = (v) => '+' + v + '%'
const GSTAT = {
    hp: ['最大生命', (v) => '+' + v], atk: ['攻擊力', (v) => '+' + v], def: ['防禦', (v) => '+' + v], dmg: ['傷害', pct], dr: ['傷害減免', pct], spd: ['移動速度', pct], cdr: ['技能冷卻', (v) => '-' + v + '%'],
    aspd: ['攻擊速度', pct], area: ['攻擊範圍', pct], regen: ['生命回復', (v) => '+' + v + '／秒'], magnet: ['拾取範圍', pct], crit: ['暴擊率', pct],
    // 副本裝備的固定附加能力
    critd: ['暴擊傷害', pct], boss: ['對精英與王的傷害', pct], burn: ['對燃燒中敵人的傷害', pct], chill: ['對凍結／緩速敵人的傷害', pct],
    gold: ['金幣獲得', pct], xp: ['經驗值', pct], dash: ['閃避冷卻', (v) => '-' + v + '%'], fury: ['鬥氣／魔力累積', pct],
    lifek: ['擊殺回復', (v) => '+' + v + ' 生命'], thorn: ['反傷', (v) => v + '（被碰觸時反彈）']
}
// sk_<技能>：指定技能的傷害加成（搭配出征技能配置）
const gstat = (k) => GSTAT[k] || (k.startsWith('sk_') && WEAPONS[k.slice(3)] ? [`【${WEAPONS[k.slice(3)].name}】傷害`, pct] : null)
// 品質：白（初心者／一般道具）→ 綠 → 藍 → 紫 → 紅 → 金
const RARITY = [['白色', '#e9dfc6'], ['綠色', '#8fe08a'], ['藍色', '#7fb4ff'], ['紫色', '#c98aff'], ['紅色', '#ff6a5a'], ['金色', '#ffcf4a']]
// 裝備的特殊能力（紅色、金色裝備才有；不受強化影響）。效果寫在戰鬥程式裡，用 GX('<id>') 判斷。
const GFX = {
    king: ['霸王之怒', '擊敗精英或王之後 10 秒內，傷害 +30%、移動速度 +10%'],
    rage: ['血月狂性', '生命低於 50% 時，傷害 +20%'],
    stomp: ['震地', '翻滾／閃現結束時震開周圍的敵人並造成傷害'],
    bolt: ['風暴印記', '攻擊命中時有 8% 機率召喚落雷（每 0.4 秒最多一次）'],
    corpse: ['亡骸爆裂', '擊殺敵人時有 12% 機率引爆屍體，傷害周圍敵人'],
    bone: ['冥魂骨矛', '每 4 秒向最近的敵人射出一支貫穿的骨矛'],
    nova: ['墓穴寒氣', '受傷時釋放冰環，凍結周圍敵人 1.5 秒（冷卻 8 秒）'],
    soul: ['噬魂', '每擊殺 40 隻敵人，本場傷害 +1%（最高 +25%）'],
    curse: ['腐朽之觸', '攻擊命中時有 10% 機率使敵人腐朽 4 秒：受到的傷害 +15%'],
    undying: ['君王不死', '每場一次：受到致命傷時免於死亡，回復 35% 生命並無敵 2 秒'],
    sshield: ['守眠之魂', '每 25 秒獲得一層魂盾，抵擋一次傷害']
}
// 道具表。icon：assets/items/gear.png 的第幾格（32px）。
//   裝備：slot 欄位、cls 職業限定（不寫 = 通用）、st 能力、q 稀有度（預設 0）
//   消耗品：use 用途（box 開出 give 清單／gold 換成 v 金幣）、stack 可堆疊數量
// 之後的副本掉寶：在這裡加道具，用 giveItem(key) 發給玩家即可；道具實體 { u, k, n, e } 的 e 是強化等級（每級能力 +10%，預留）。
const ITEMS = {
    nb_box: { name: '初心者補給箱', icon: 12, use: 'box', q: 1, desc: '討伐官巴洛克發給每位勇者的補給。打開可獲得一袋金幣。',
        give: [['purse', 1]] },
    purse: { name: '金幣袋', icon: 14, use: 'gold', v: 200, stack: 99, desc: '沉甸甸的小錢袋。使用後獲得 200 金幣。' },
    rename: { name: '更名卷軸', icon: 15, use: 'rename', q: 2, stack: 99, price: 300, desc: '王國書記官簽發的更名文書。使用後可以更改角色名稱（新名稱同樣要符合命名規則），使用後消失。可在莉娜的道具商店購買。' },
    // 測試用裝備（只有測試玩家能從鐵匠的「測試補給」領取），用來試強化系統；st 是基礎能力（會隨強化成長），ex 是固定附加能力（不受強化影響）
    t_blade: { name: '試煉之劍', icon: 10, slot: 'weapon', q: 2, test: true, st: { atk: 40 }, ex: { crit: 5 }, desc: '鐵匠葛倫打來試火候的長劍。測試用裝備。' },
    t_guard: { name: '試煉護手', icon: 1, slot: 'hand', q: 2, test: true, st: { hp: 40, def: 2 }, ex: { spd: 3 }, desc: '鐵匠葛倫打來試火候的護手。測試用裝備。' },
    stone: { name: '強化石', icon: 16, use: 'mat', q: 1, stack: 99, desc: '蘊含魔力的礦石。帶到鐵匠葛倫那裡，連同金幣一起用來強化裝備。商店買不到，只能從副本裡的精英、通關獎勵與討伐寶箱取得。' }
}
// ── 副本裝備與掉落（測試中，GEAR_PUBLIC 打開前只有測試模式看得到）：資料在 src/loot.js，這裡併進 ITEMS
// 開放時：菁英與王直接掉落裝備、戰鬥寶箱改成花當局金幣開箱（三選一 BUFF）、終局王掉落討伐寶箱（轉盤）、擊敗終局王 60 秒後結算。
// 帳號玩家的掉落、轉盤與結算由伺服器擲骰（supabase/schema.sql 的 run_start／run_drop／run_settle），訪客在本機擲骰。
const LOOT = window.OL_LOOT, LCFG = LOOT.CFG
Object.assign(ITEMS, LOOT.GEAR, LOOT.MISC)
const GEAR_PUBLIC = true
const gearOn = () => GEAR_PUBLIC || isTester()
const BAG_N = LCFG.bag, GEAR_N = 17, BOX_N = LCFG.box
// 裝備賣給商人的價格（0 = 不能賣）。v1.0.3 開放的玩家用班洛的收購價（loot 的 shop.sell）
// 這一版新增的裝備在 Beta 測試期間是測試資產（伺服器測試設定的賣價 0）：不能賣給商人、不能擺攤、碎裂不產生破碎精華。
// v1.13.0 正式發布後 false（新裝備是一般裝備）；下次裝備池擴充的 Beta 期間改回 true，並在 src/loot.js 的 CFG.gn 加 test: true
const GN_TEST = false
const gnTest = (k) => GN_TEST && !!LOOT.GEAR_NEW && LOOT.GEAR_NEW.includes(k)
const sellBase = (k) => (!gnTest(k) && ITEMS[k] && ITEMS[k].slot && LCFG.items[k] && LCFG.items[k].sell) || 0 // 存檔檢查用的價值（公開前是舊價）
const sellOf = (k) => { const b = sellBase(k); return b && v103On() && LCFG.shop && LCFG.shop.sell && LCFG.shop.sell[k] || b }
// 王族造型：GM 專屬，只套在騎士上（轉成其他職業時照常顯示該職業）。skin 由網路封包帶給別人，沒有對應圖就退回職業原圖
const isGM = () => !!ACCT.user && ACCT.role === 'gm'
const mySkin = () => isGM() && save.skin === 'royal' && clsOf(save.cls) === 'knight' ? 'royal' : ''
const sprOf = (cls, skin) => skin === 'royal' && cls === 'knight' ? 'royal' : CLASSES[cls].spr
const mySpr = () => sprOf(clsOf(save.cls), mySkin())
// 很早期版本的「紅色藥水」背包消耗品（道具代號 potion，和現在的治癒藥水 pot_r／pot_o／pot_w 無關）：舊存檔裡還有的話每瓶換成 20 金幣
const POTION_GOLD = 20
const potN = (a) => (Array.isArray(a) ? a : []).reduce((n, o) => n + (o && typeof o === 'object' && o.k === 'potion' ? Math.max(1, o.n | 0) : 0), 0)
// 存檔整理：背包固定 BAG_N 格（null = 空格），裝備欄位齊全；不認得的道具（例如回到舊版本）直接丟掉
const okInst = (o) => (o && typeof o === 'object' && ITEMS[o.k] && !qLocked(o.k) ? o : null)
// 還沒開放的品質（LOOT.CFG.qmax 以上，目前是金裝）：存檔裡有的話換成賣給商人的價格（和伺服器的 _qlock 一樣）
const qLocked = (k) => !!(LCFG.items[k] && ITEMS[k] && ITEMS[k].slot && LCFG.items[k].q > LCFG.qmax)
const qlN = () => [...(Array.isArray(save.bag) ? save.bag : []), ...Object.values(save.eq && typeof save.eq === 'object' ? save.eq : {}), ...(Array.isArray(save.box) ? save.box : []), ...(Array.isArray(save.wh) ? save.wh : [])]
    .reduce((g, o) => g + (o && typeof o === 'object' && qLocked(o.k) ? LCFG.items[o.k].sell || 0 : 0), 0)
// wear：還沒有專屬防具的職業，借穿另一個職業的（v1.1.1 起只限武器以外：弓手不能拿法杖、武士不能拿騎士劍）。伺服器 _wear_ok 同一套規則
const canWear = (I, cls) => !I.cls || I.cls === cls || (I.slot !== 'weapon' && I.cls === (CLASSES[cls] || {}).wear)
function fixGear() {
    const pn = potN(save.bag) + potN(save.box); if (pn) save.gold = (save.gold || 0) + pn * POTION_GOLD
    const qg = qlN(); if (qg) save.gold = (save.gold || 0) + qg
    const b = Array.isArray(save.bag) ? save.bag.map(okInst) : []; while (b.length < BAG_N) b.push(null)
    const over = b.slice(BAG_N).filter(Boolean) // 背包多出來的（不該發生）：搬到暫存箱，不丟掉（patch-keep）
    save.bag = b.slice(0, BAG_N)
    const e = save.eq && typeof save.eq === 'object' ? save.eq : {}; save.eq = {}
    for (const [s] of GEAR_SLOTS) { const o = okInst(e[s]); if (o && (ITEMS[o.k].slot === s || (ITEMS[o.k].slot === 'ring' && s.startsWith('ring')))) save.eq[s] = o; else { save.eq[s] = null; if (o) over.push(o) } } // 放錯欄位的裝備也搬到暫存箱
    if (!save.gift || typeof save.gift !== 'object') save.gift = {}
    save.box = (Array.isArray(save.box) ? save.box.map(okInst).filter(Boolean) : []).concat(over).slice(0, BOX_N) // 暫存箱：背包放不下的戰利品（還是放不下的，帳號玩家由伺服器保留，下次同步會回來）
    save.wh = (Array.isArray(save.wh) ? save.wh.map(okInst).filter(Boolean) : []).slice(0, LCFG.wh || 96) // 倉庫（v1.0.3）：緊密排列；帳號玩家的以伺服器為準（只能由 wh_move 存取）
    save.uid |= 0
    eqLegal()
}
fixGear()
const fmtSt = (v) => +(+v).toFixed(2)
// 道具實體的能力：b = 基礎能力（ENH_BASE 裡的攻擊、防禦、生命，會隨強化成長，以原始數值為基準加法累計），x = 固定附加能力（ex，以及 st 裡不屬於基礎能力的項目；不受強化影響）
function itemParts(o, real) {
    const I = ITEMS[o.k], ee = real ? o.e || 0 : effE(o), f = 1 + (ee ? enhPct(I, ee) / 100 : 0), b = {}, x = {}
    for (const k in I.st || {}) { if (ENH_BASE.includes(k)) b[k] = fmtSt(I.st[k] * f); else x[k] = fmtSt(I.st[k]) }
    for (const k in I.ex || {}) x[k] = fmtSt((x[k] || 0) + I.ex[k])
    return { b, x }
}
function itemSt(o) { const { b, x } = itemParts(o), r = { ...b }; for (const k in x) r[k] = fmtSt((r[k] || 0) + x[k]); return r }
// 目前穿戴的裝備提供的總能力（職業不符的裝備不計）。回傳 { st, fx }
function gearTotal(cls = clsOf(save.cls)) {
    const st = {}, fx = {}, add = (o) => { for (const k in o) st[k] = fmtSt((st[k] || 0) + o[k]) }
    for (const [s] of GEAR_SLOTS) { const o = save.eq[s]; if (!o || !canWear(ITEMS[o.k], cls)) continue; add(itemSt(o)); const I = ITEMS[o.k]; if (I.fx) fx[I.fx] = 1 }
    { const tb = tfBonus(), ta = {}; if (tb.hp) ta.hp = tb.hp; if (tb.atk) ta.atk = tb.atk; if (tb.def) ta.def = tb.def; if (tb.crit) ta.crit = tb.crit * 100; if (tb.spd) ta.spd = tb.spd * 100; add(ta) } // 變身收藏的永久能力（攻擊速度在 calcStats）
    return { st, fx }
}
// 暫存箱 → 背包：背包有空位時自動領取（進城、整理、賣出之後都會呼叫）
function boxClaim() {
    let n = 0
    while (save.box.length) { const o = save.box[0], I = ITEMS[o.k]; if (I.stack ? bagRoom(o.k) < (o.n || 1) : bagFree() < 1) break; save.box.shift(); if (I.stack) giveItem(o.k, o.n || 1); else save.bag[save.bag.indexOf(null)] = o; n++ }
    if (n) { save.bagNew = true; persist() }
    return n
}
// 把一件戰利品放進存檔（訪客／本機結算用）：先放背包，放不下進暫存箱，暫存箱也滿了回傳 false
function lootStore(k, n = 1) {
    const I = ITEMS[k]; if (!I) return true
    if (I.stack ? bagRoom(k) >= n : bagFree() >= n) return giveItem(k, n)
    if (save.box.length >= BOX_N) return false
    if (I.stack) save.box.push({ u: ++save.uid, k, n }); else for (let i = 0; i < n; i++) save.box.push({ u: ++save.uid, k })
    return true
}
const bagFree = () => save.bag.filter((o) => !o).length
const bagCount = (k) => save.bag.reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)
// 發道具給玩家（副本掉寶、獎勵都走這裡）。放不下回傳 false。
function giveItem(k, n = 1) {
    const I = ITEMS[k]; if (!I) return false
    if (I.stack) { // 先補滿現有的堆疊，多的再開新格（每格最多 I.stack 個）
        while (n > 0) {
            const o = save.bag.find((x) => x && x.k === k && (x.n || 1) < I.stack)
            if (o) { const a = Math.min(n, I.stack - (o.n || 1)); o.n = (o.n || 1) + a; n -= a; continue }
            const i = save.bag.indexOf(null); if (i < 0) return false
            const a = Math.min(n, I.stack); save.bag[i] = { u: ++save.uid, k, n: a }; n -= a
        }
        return true
    }
    for (let j = 0; j < n; j++) {
        const i = save.bag.indexOf(null); if (i < 0) return false
        save.bag[i] = { u: ++save.uid, k }
    }
    return true
}
// 背包還放得下幾個 k（堆疊道具：現有堆疊的空位＋空格；一般道具：空格數）
function bagRoom(k) { const I = ITEMS[k]; if (!I.stack) return bagFree(); return save.bag.reduce((a, o) => a + (!o ? I.stack : o.k === k ? I.stack - (o.n || 1) : 0), 0) }
function takeItem(k, n = 1) {
    for (let i = 0; i < save.bag.length && n > 0; i++) { const o = save.bag[i]; if (!o || o.k !== k) continue; const c = Math.min(n, o.n || 1); n -= c; if ((o.n || 1) - c <= 0) save.bag[i] = null; else o.n -= c }
    return n <= 0
}
// ── 裝備強化（取代王國強化；測試中，ENH_PUBLIC 打開前只有測試模式看得到）
// 規則（使用者訂的固定數值，伺服器 supabase/schema.sql 的 enhance_item 用同一份表，改的時候兩邊一起改）：
//   安定值：武器 +6、防具（武器以外）+5；超過安定值後強化失敗，裝備消失，金幣與強化石不退。上限 +15。
//   成功率與消耗只看強化等級與武器／防具，不看稀有度。能力增幅以原始基礎能力為基準逐級加法累計（不複利），只作用在基礎能力。
//   能強化的裝備要同時登記在伺服器的 enh_items 表。
const ENH_PUBLIC = true
const enhOn = () => ENH_PUBLIC || isTester()
const ENH_MAX = 15
const ENH_BASE = ['atk', 'def', 'hp'] // 會隨強化成長的基礎能力
//                  強化到 +1 … +15
const ENH_RATE_W = [100, 100, 100, 100, 100, 100, 70, 60, 50, 40, 30, 20, 10, 5, 1] // 武器成功率（%）
const ENH_RATE_A = [100, 100, 100, 100, 100, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1] // 防具成功率（%）
const ENH_STONE = [1, 1, 2, 2, 3, 3, 5, 5, 10, 10, 20, 20, 40, 40, 80] // 強化石
const ENH_GOLD = [50, 100, 150, 200, 250, 300, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 10000] // 金幣
const ENH_INC_W = [3, 3, 4, 5, 5, 5, 10, 10, 10, 15, 15, 15, 15, 15, 20] // 武器每級增幅（%）：+3 110%、+6 125%、+7 135%、+8 145%、+9 155%、+10 170%、+12 200%、+15 250%
const ENH_INC_A = [4, 4, 4, 4, 4, 8, 8, 10, 10, 14, 15, 15, 15, 15, 20] // 防具每級增幅（%）：+5 120%、+7 136%、+10 170%、+15 250%
const STONE_CLEAR = [2, 3, 5], STONE_FIRST = 3 // 通關獲得的強化石（依難度）＋首次通關加碼
const STONE_ELITE = [0.25, 0.35, 0.45], STONE_BOSS = [1, 2, 3] // 精英掉 1 顆的機率、每隻王掉幾顆（依難度）
const enhWeapon = (I) => I.slot === 'weapon'
const enhSafe = (I) => (enhWeapon(I) ? 6 : 5)
const enhOK = (I) => !!I.slot && I.set !== 'novice' && !I.noEnh
const enhRate = (I, e) => (enhWeapon(I) ? ENH_RATE_W : ENH_RATE_A)[e] // 從 +e 強化到 +(e+1)
const enhInc = (I, e) => (enhWeapon(I) ? ENH_INC_W : ENH_INC_A)[e] // 從 +e 強化到 +(e+1) 增加的幅度
const enhPct = (I, e) => { let s = 0; for (let i = 0; i < Math.min(e | 0, ENH_MAX); i++) s += enhInc(I, i); return s } // +e 的累積增幅
const enhCost = (o) => ({ gold: ENH_GOLD[o.e || 0], stone: ENH_STONE[o.e || 0] })
// ── 高階強化覺醒（v1.10.0，Beta）：+10 第一次覺醒、+12 第二次覺醒、+15 傳奇覺醒；+11、+13、+14 是同一層能力的成長
//   建立在原本的強化增幅之上：不改成功率、安定值、材料、強化增幅與上限。和裝備能力一樣只在出征時由用戶端計算，存檔與伺服器都不動，
//   所以已經強化到 +10 以上的裝備自然適用（強化等級本來就只能由伺服器提高）。
//   品質係數 AW_Q：同一階的覺醒能力 × 品質係數（白 0.6 … 紅 1.15），高品質高強化仍有優勢；傳奇效果的傷害另外隨攻擊力（品質與強化）成長。
//   多件疊加：每一種能力都有覺醒總和上限 AW_CAP；防具的傳奇（+15）同一組只觸發一個效果，多件只縮短冷卻或增加層數。
//   額外攻擊（共鳴追擊、傳奇效果）只由普攻出手觸發，不由命中觸發，所以不會互相連鎖；傳奇效果每秒最多一次。
const AW_PUBLIC = true // v1.10.0 正式公開（2026-12-09）；改回 false 並執行 release-1100-rollback.sql 可以關閉
const awOn = () => AW_PUBLIC || (BETA && isTester())
const AW_Q = [0.6, 0.75, 0.9, 1, 1.15, 1.25] // 白、綠、藍、紫、紅、金
const AW_T1 = { 10: 1, 11: 1.25, 12: 1.4, 13: 1.6, 14: 1.8, 15: 2 } // 第一次覺醒能力隨強化等級的成長
const AW_T2 = { 12: 1, 13: 1.25, 14: 1.5, 15: 1.8 } // 第二次覺醒能力
const awLv = (e) => (e >= 15 ? 3 : e >= 12 ? 2 : e >= 10 ? 1 : 0)
const AW_NEXT = (e) => (e < 10 ? 10 : e < 12 ? 12 : e < 15 ? 15 : 0) // 下一個覺醒門檻
// 武器（依職業）：n1 第一次覺醒、n2 第二次覺醒、lg 傳奇（每 lgN 次普攻觸發一次，每秒最多一次）
const AW_W = {
    knight: { n1: '聖劍共鳴', n2: '聖騎戰意', lg: '聖裁劍氣', lgN: 5, ld: '每揮出 5 次聖堂之劍，向前方斬出三道貫穿的巨大聖光劍氣', base: '聖堂之劍' },
    mage: { n1: '奧術共鳴', n2: '魔導增幅', lg: '星辰共鳴', lgN: 4, ld: '每施放 4 次奧術飛彈，周身迸出 6 顆追蹤敵人的星辰魔彈，命中時爆裂', base: '奧術飛彈' },
    archer: { n1: '獵弓共鳴', n2: '鷹眼戰意', lg: '幻影箭矢', lgN: 4, ld: '每射出 4 次，額外射出 5 支貫穿所有敵人的幻影箭矢', base: '獵弓射擊' },
    swordsman: { n1: '刀意共鳴', n2: '武道戰意', lg: '劍意共鳴', lgN: 4, ld: '每揮出 4 次連斬，以劍意斬出一圈大範圍的迴斬', base: '居合連斬' }
}
// 武器的覺醒數值（品質係數之前）：as 普攻速度 %、ba 普攻傷害 %、critd 暴擊傷害 %、fury 必殺技（鬥氣／魔力）累積 %、echo 共鳴追擊機率 %
const AW_WV = {
    as: { 10: 8, 11: 10, 12: 11, 13: 13, 14: 15, 15: 18 }, ba: { 10: 15, 11: 20, 12: 22, 13: 26, 14: 30, 15: 35 },
    critd: { 12: 20, 13: 25, 14: 30, 15: 40 }, fury: { 12: 15, 13: 18, 14: 22, 15: 25 }, echo: { 12: 12, 13: 14, 14: 16, 15: 18 }
}
// 防具與飾品（依部位類型）：[第一次覺醒 [能力, 數值], 第二次覺醒 [能力, 數值]]；+11 以上依 AW_T1／AW_T2 成長
const AW_A = {
    head: [['hpP', 3], ['slam', 4]], body: [['hpP', 4], ['dr', 2]], legs: [['hpP', 3], ['touch', 5]], foot: [['spd', 3], ['dash', 6]],
    belt: [['regen', 0.25], ['lifek', 0.15]], hand: [['crit', 2], ['critd', 8]], neck: [['dmg', 2.5], ['cdr', 3]], ring: [['dmg', 1.5], ['boss', 5]]
}
// 覺醒能力的總和上限（全身加總；武器與防具共用）
const AW_CAP = { as: 25, ba: 40, critd: 80, fury: 30, echo: 22, hpP: 30, slam: 18, touch: 18, dr: 8, spd: 12, dash: 20, regen: 1.5, lifek: 0.6, crit: 8, dmg: 15, cdr: 10, boss: 20 }
const AW_ST = { // [名稱, 格式]
    as: ['普攻速度', '+%'], ba: ['普攻傷害', '+%'], critd: ['暴擊傷害', '+%'], fury: ['必殺技累積', '+%'], echo: ['共鳴追擊機率', '%'],
    hpP: ['最大生命', '+%'], slam: ['首領重擊與環境傷害', '-%'], touch: ['碰撞傷害', '-%'], dr: ['傷害減免', '+%'], spd: ['移動速度', '+%'], dash: ['閃避冷卻', '-%'],
    regen: ['生命回復', '+/s'], lifek: ['擊殺回復', '+'], crit: ['暴擊率', '+%'], dmg: ['傷害', '+%'], cdr: ['技能冷卻', '-%'], boss: ['對精英與王的傷害', '+%']
}
const awFmt = (k, v) => { const f = AW_ST[k], n = fmtSt(+v.toFixed(2)); return f[0] + ' ' + (f[1] === '/s' ? '+' + n + '／秒' : f[1] === '+' ? '+' + n : f[1] === '%' ? n + '%' : f[1].replace('%', '') + n + '%') }
// 防具的傳奇覺醒（+15）：同一組只觸發一個效果
const AW_LG = {
    guard: { n: '不滅壁壘', sl: ['head', 'body', 'legs', 'foot'], d: (q, m) => `生命將要低於 35% 時展開壁壘：5 秒內受到的傷害 -${Math.round(35 * Math.min(q, 1.15))}%，並立即回復 12% 最大生命（冷卻 ${m} 秒）` },
    star: { n: '星輝共鳴', sl: ['neck', 'ring'], d: (q, m) => `戰鬥中每 8 秒凝聚一層星輝（最多 ${m} 層），每層傷害 +${fmtSt(+(3.5 * q).toFixed(1))}%；受到首領重擊或環境傷害時失去一層` },
    brk: { n: '破甲之握', sl: ['hand'], d: (q) => `命中精英或王時使其破甲 6 秒：受到的傷害 +${fmtSt(+(10 * q).toFixed(1))}%` },
    well: { n: '生命泉湧', sl: ['belt'], d: (q) => `生命低於 50% 時，每秒額外回復 ${fmtSt(+(1.2 * q).toFixed(2))} 生命，生命回復也加倍` }
}
const awGroup = (s) => { for (const g in AW_LG) if (AW_LG[g].sl.includes(s)) return g; return '' }
const awSlot = (s) => (s.startsWith('ring') ? 'ring' : s)
// Beta 試穿：測試帳號可以把身上「可以強化的裝備」暫時當成 +10／+12／+15（伺服器 awk_test_set 記錄；存檔完全不動）。試穿中的出征是演練場次（不計任何獎勵）
const AWT = { e: 0, test: false, code: 0, tok: '', on: false, busy: false, t: 0, sig: '' }
const awTrial = () => !!(BETA && AWT.test && AWT.e > 0 && isTester())
const effE = (o) => (awTrial() && ITEMS[o.k] && enhOK(ITEMS[o.k]) && Object.values(save.eq).includes(o) ? AWT.e : o.e || 0) // 只有身上穿著的裝備（背包、倉庫、攤位的照實際等級）
// 一件裝備的覺醒能力（不含上限）：[[能力, 數值], …]、傳奇名稱
function awItem(o, cls, eOver) {
    const I = ITEMS[o.k], e = eOver ?? effE(o), out = []; if (!I || !I.slot || !enhOK(I) || e < 10) return { out, lg: '' }
    const q = AW_Q[I.q || 0]
    if (I.slot === 'weapon') {
        for (const k in AW_WV) { const v = AW_WV[k][e]; if (v) out.push([k, v * q]) }
        return { out, lg: e >= 15 && AW_W[I.cls || cls] ? AW_W[I.cls || cls].lg : '' }
    }
    const t = AW_A[I.slot]; if (!t) return { out, lg: '' }
    out.push([t[0][0], t[0][1] * AW_T1[e] * q]); if (e >= 12) out.push([t[1][0], t[1][1] * AW_T2[e] * q])
    const g = I.slot === 'ring' ? 'star' : awGroup(I.slot)
    return { out, lg: e >= 15 && g ? AW_LG[g].n : '' }
}
// 目前穿戴的裝備的覺醒總和（套用上限）。disp：村莊與戰場的光效 { lv: 10／12／15, q }
function awCalc(cls = clsOf(save.cls)) {
    const A = { lg: '', lgQ: 0, guard: 0, guardQ: 0, star: 0, starQ: 0, brk: 0, well: 0, disp: null, raw: {} }
    for (const k in AW_CAP) A[k] = 0
    for (const [s] of GEAR_SLOTS) {
        const o = save.eq[s]; if (!o) continue
        const I = ITEMS[o.k]; if (!I || !canWear(I, cls) || !enhOK(I)) continue
        const e = effE(o); if (e < 10) continue
        const q = AW_Q[I.q || 0], b = e >= 15 ? 15 : e >= 12 ? 12 : 10
        if (!A.disp || b > A.disp.lv || (b === A.disp.lv && (I.q || 0) > A.disp.q)) A.disp = { lv: b, q: I.q || 0 }
        for (const [k, v] of awItem(o, cls, e).out) A[k] += v
        if (s === 'weapon') A.wq = q
        if (e < 15) continue
        if (s === 'weapon') { if (AW_W[I.cls || cls]) { A.lg = I.cls || cls; A.lgQ = q } continue }
        const g = awGroup(awSlot(s))
        if (g === 'guard') { A.guard++; A.guardQ = Math.max(A.guardQ, q) } else if (g === 'star') { A.star++; A.starQ = Math.max(A.starQ, q) } else if (g === 'brk') A.brk = 0.1 * q; else if (g === 'well') A.well = 1.2 * q
    }
    for (const k in AW_CAP) { A.raw[k] = A[k]; A[k] = Math.min(AW_CAP[k], A[k]) }
    A.guardCd = A.guard ? Math.max(55, 75 - 7 * (A.guard - 1)) : 0; A.guardDR = Math.min(0.4, 0.35 * A.guardQ)
    A.starMax = A.star ? Math.min(4, 1 + A.star) : 0; A.starP = 0.035 * A.starQ
    return A
}
const awAny = (A) => !!A && (A.disp || A.lg)
const AW0 = Object.fromEntries(Object.keys(AW_CAP).map((k) => [k, 0]))
const awBa = () => (G && G.aw ? 1 + G.aw.ba / 100 : 1) // 普攻傷害（覺醒）
// 王國強化退費：裝備強化開放的存檔，把買過的王國強化金幣全數退回（一次），之後不再有王國強化加成
function metaRefund() {
    if (!enhOn() || !save.meta) return 0
    let g = 0; for (const k in save.meta) { const lv = save.meta[k] | 0; g += (40 * lv * (lv + 1)) / 2 }
    save.meta = {}; if (!g) return 0
    save.gold += g; persist(); return g
}

// ───────────────────────── content: enemies ─────────────────────────
const ET = {
    slime: { spr: 'slime', hp: 8, dmg: 5, spd: 42, xp: 1, r: 13 },
    rabbit: { spr: 'rabbit', hp: 6, dmg: 4, spd: 98, xp: 1, r: 12, fast: 1 },
    goblin: { spr: 'goblin', hp: 22, dmg: 6, spd: 58, xp: 3, r: 13 },
    archer: { spr: 'archer', hp: 16, dmg: 6, spd: 54, xp: 3, r: 13, ranged: true },
    warrior: { spr: 'warrior', hp: 95, dmg: 14, spd: 48, xp: 10, r: 17 },
    king: { spr: 'king', hp: 2600, dmg: 22, spd: 74, xp: 150, r: 34, boss: true },
    // 多人團本（src/raid.js）：位置、血量與行動由主控端同步，不走一般的怪物 AI；不掉經驗與戰利品
    rking: { spr: 'king', hp: 1, dmg: 20, spd: 0, xp: 0, r: 34, boss: true, raid: 1 }, rgob: { spr: 'goblin', hp: 1, dmg: 12, spd: 0, xp: 0, r: 13, raid: 1 }, rwar: { spr: 'warrior', hp: 1, dmg: 20, spd: 0, xp: 0, r: 17, raid: 1 },
    // 亡骨墓穴（觀戰封包的怪物種類只有 4 bits：最多 16 種，新增時注意）
    skel: { spr: 'cskel', hp: 12, dmg: 6, spd: 50, xp: 1, r: 13 },
    ghoul: { spr: 'cghoul', hp: 10, dmg: 6, spd: 104, xp: 2, r: 13, fast: 1 },
    necro: { spr: 'cnecro', hp: 22, dmg: 7, spd: 50, xp: 3, r: 13, ranged: true, shot: 'soul' },
    cguard: { spr: 'cguard', hp: 120, dmg: 15, spd: 44, xp: 10, r: 18 },
    warden: { spr: 'cguard', hp: 3000, dmg: 24, spd: 70, xp: 150, r: 34, boss: true, sc: 1.9, minion: ['skel', 'cguard'] },
    lich: { spr: 'lich', hp: 18000, dmg: 26, spd: 46, xp: 300, r: 36, boss: true, ai: 'lich' },
    phyl: { spr: '', hp: 1200, dmg: 0, spd: 0, xp: 8, r: 24, still: true }
}
// 副本節奏（v1.1.1 Beta 2026-12-07）：終局王從 10:00 提前到 6:00（LORD_T）。終局王出現前的怪潮、事件、怪物成長都照舊版的順序壓縮成 0.6 倍時間；
//   每秒的出怪量和舊版同一階段相同（不是加倍出怪），所以一場的怪物總數、精英數與掉落跟著變少，每小時的產量才不會因為場次變多而暴增。
//   終局王出現後怪潮不再變大（舊版會一直加速，拖越久撿越多），只維持最後的速度；戰場怪物的血量與攻擊照舊版的時間軸繼續成長（ph）。
//   伺服器的出怪模型（src/loot.js 的 ef／ew／ewg／es／ee／kt／lt）必須和這裡一致：tools/test-pools.mjs 會比對。
const LORD_T = 360, KING_T = 180, PACE_K = LORD_T / 600, ELITE_T0 = 54
// 新節奏（v1.12.0 起哥布林之夜的正式規則，G.pk；有 LCFG.dg[副本].p2 的副本才套用，見 pace2）：終局王前的整條時間軸（怪潮、事件、怪物成長、夜色）再壓縮成 1/k——k 1.2 ＝ 2:30 小王、5:00 終局王。
//   每秒的出怪量和原本同一階段相同（畫面上的怪不會變密），所以終局王前的怪物總數變成 1/k；戰場經驗 ×xp、隨機精英機率 ×elite 把「每場的等級與精英數」補回原本的水準。
//   終局王登場後時間照常走。沒有 G.pk 的場次（其他副本、Beta 的原版／AI 版王戰演習）vt(t) = t，一切照舊。
//   伺服器用同一組數字驗證掉落（src/loot.js 的 dg.<副本>.p2：kt／lt／es／ee／ef／ew＝原時間 ÷ k、ep＝原機率 × elite；tools/test-pools.mjs 比對）。
const PACE2 = { k: 1.2, xp: 1.2, elite: 1.2 }
const P2_PUBLIC = true // v1.12.0 發布開關：false＝正式場次（含 Beta 的一般出征）照舊走 6:00 與原版 BOSS，新節奏與新版 BOSS 只在 Beta 演習；
//   true＝有 p2 規則的副本正式啟用。改成 true 之前伺服器必須先套用 supabase/release-1120.sql（p2.cv 要改成發布當下的快取版本，重新產生 SQL）
const pace2 = (D) => P2_PUBLIC && !!(D && LCFG.dg[D.id] && LCFG.dg[D.id].p2)
const paceK = (D) => (pace2(D) ? PACE2.k : 1) // 討伐委託顯示王的登場時間用
const vt = (t) => { const k = G && G.pk; if (!k) return t; const L = LORD_T / k; return t <= L ? t * k : LORD_T + (t - L) }
const ph = (t) => { t = vt(t); return t <= LORD_T ? t / PACE_K : 600 + (t - LORD_T) } // 換算成舊版時間軸（怪物血量／攻擊成長、夜色、隕火傷害）
function waveAt(t) {
    if (t < 36) return { rate: 2.0, mix: [['slime', 1]] }
    if (t < 72) return { rate: 3.0, mix: [['slime', 3], ['rabbit', 2]] }
    if (t < 108) return { rate: 3.4, mix: [['slime', 2], ['rabbit', 2], ['goblin', 3]] }
    if (t < 162) return { rate: 4.6, mix: [['goblin', 4], ['archer', 1], ['rabbit', 2]] }
    if (t < 216) return { rate: 5.4, mix: [['goblin', 4], ['archer', 2], ['warrior', 1], ['slime', 2]] }
    if (t < 288) return { rate: 6.5, mix: [['goblin', 3], ['archer', 2], ['warrior', 2], ['rabbit', 3]] }
    if (t < 330) return { rate: 7.5, mix: [['goblin', 3], ['archer', 2], ['warrior', 3], ['rabbit', 2]] }
    return { rate: 8.5, mix: [['goblin', 3], ['archer', 2], ['warrior', 3], ['rabbit', 2]] }
}
// ───────────────────────── content: difficulty（難度） ─────────────────────────
// 每個難度是一份完整的「主題」：怪物名稱、重新上色（tint）、地圖氛圍，加上數值倍率與專屬機制。
//   n 怪物數量　hp 血量　dmg 攻擊　spd 移動速度　aspd 攻擊速度（弓手射擊間隔、王的重擊蓄力、碰撞傷害的間隔都會縮短）（經驗值不隨難度提高）　gear 裝備掉落率倍率（品質範圍在 src/loot.js 的 qd）　sup 吸收之卷掉落率倍率　cdrop 金幣掉率　cv 一般怪掉的金幣每枚價值（均勻隨機整數 [最小, 最大]，平均 5／10／20 = 普通的 1／2／4 倍；不再乘 coin）
//   coin 精英／王噴出的金幣與戰地寶箱的金幣倍率（這兩種沒有改）
//   基準：hp／dmg 以同副本普通為 1 倍的最終倍率（困難 2／1.6、地獄 4／2.5），不是在別的倍率上再乘
//   elite 一般怪變成精英的機率　rain / rainN 每幾秒落下幾顆隕火　boss 王的重擊冷卻倍率　after 重擊後的餘震數　twin 終局雙王
//   clear / first 通關獎勵／首次通關獎勵（金幣）
//   tint.ground / prop：[合成模式, 顏色, 透明度] 依序疊在原圖上（見 useTheme）　bg 地面底色　sky 夜色 rgb　sky0 起始夜色濃度　amb 飄散粒子　decal 地面裝飾
const MOBK = ['slime', 'rabbit', 'goblin', 'archer', 'warrior', 'king']
const GOBLIN_DIFFS = [
    { id: 'normal', name: '普通', theme: '邊境之夜', c: '#9be08a', n: 1, hp: 1, dmg: 1, spd: 1, aspd: 1, gear: 1, cdrop: 1, coin: 1, cv: [2, 8], elite: 0, ech: 1, rain: 0, rainN: 0, boss: 1, after: 0, twin: false, sup: 1, clear: 100, first: 300,
        intro: '守住奧蘭德', lore: '哥布林王的大軍越過了奧蘭德的邊境。撐過這個長夜，討伐終焉・哥布林霸王。', feats: ['霸王的招式都會先在地上畫出範圍：圓形跳躍、扇形橫掃、直線衝鋒', '蠻王衝鋒：引牠撞上樹木或岩石，牠會暈眩 3 秒、受到的傷害提高'],
        names: { slime: '史萊姆', rabbit: '疤兔', goblin: '哥布林', archer: '哥布林弓手', warrior: '哥布林戰士', king: '哥布林王', lord: '終焉・哥布林霸王' },
        bg: '#2c5a12', sky: '14,10,60', sky0: 0, tint: null },
    { id: 'hard', name: '困難', theme: '血月之夜', c: '#ff7a5a', n: 1.5, hp: 2, dmg: 1.6, spd: 1.12, aspd: 1.2, gear: 1.4, cdrop: 1.4, coin: 2, cv: [4, 16], elite: 0.0019, ech: 0.4, rain: 24, rainN: 2, boss: 0.8, after: 0, twin: false, sup: 0.75, clear: 200, first: 600,
        old: { n: 1.25, hp: 1.5, dmg: 1.35, elite: 0.004, sup: 1, feats: ['精英怪會混在怪群中出現，擊敗必掉寶箱', '血月隕火：不時砸在你腳邊，看到紅圈就走位', '王的重擊冷卻更短'] }, // 公開前一般玩家用的舊數值（DIFF_PUBLIC）
        intro: '血月升起', lore: '血月升上邊境的夜空，草原枯成一片暗紅。沐浴月光的哥布林陷入狂暴——數量更多、更耐打，下手也更重。',
        feats: ['精英怪會混在怪群中出現，擊敗有機會掉落戰地寶箱與治癒藥水', '血月隕火：不時砸在你腳邊，看到紅圈就走位', '王的重擊冷卻更短'],
        names: { slime: '血沼史萊姆', rabbit: '狂牙疤兔', goblin: '血月哥布林', archer: '血月獵手', warrior: '血月狂戰士', king: '血月哥布林王', lord: '終焉・血月霸王' },
        bg: '#3a1410', sky: '90,6,14', sky0: 0.16, amb: { c: '255,90,50', n: 30 }, decal: 'blood',
        tint: { ground: [['color', '#5a2018', 0.9], ['multiply', '#7c6662', 1]], prop: [['color', '#4a1812', 0.85], ['multiply', '#8a7470', 1]] } },
    { id: 'hell', name: '地獄', theme: '煉獄深淵', c: '#c98aff', n: 2, hp: 4, dmg: 2.5, spd: 1.25, aspd: 1.4, gear: 1.8, cdrop: 1.8, coin: 3, cv: [8, 32], elite: 0.0028, ech: 0.4, rain: 13, rainN: 4, boss: 0.65, after: 4, twin: true, sup: 0.7, clear: 400, first: 1200,
        old: { n: 1.5, hp: 2.2, dmg: 1.8, elite: 0.007, sup: 1, feats: ['精英怪大量出現，擊敗必掉寶箱', '冥炎隕落：成片砸下，逼你不停走位', '王的重擊會引發四道餘震', '終局：魔王與霸王同時降臨'] },
        intro: '墜入煉獄', lore: '大地裂開，冥炎自深淵湧出，邊境化為焦土。被冥炎吞噬的哥布林早已不是活物——這是只留給最強勇者的委託。',
        feats: ['精英怪更常出現，擊敗有機會掉落戰地寶箱與治癒藥水', '冥炎隕落：成片砸下，逼你不停走位', '王的重擊會引發四道餘震', '終局：魔王與霸王同時降臨'],
        names: { slime: '冥炎史萊姆', rabbit: '燼焰魔兔', goblin: '深淵哥布林', archer: '深淵咒弓手', warrior: '深淵劊子手', king: '深淵魔王', lord: '終焉・深淵霸王' },
        bg: '#120a1c', sky: '34,0,60', sky0: 0.22, amb: { c: '200,110,255', n: 46 }, decal: 'rift',
        tint: { ground: [['color', '#3a2458', 0.92], ['multiply', '#6a6080', 1]], prop: [['color', '#2a1840', 0.9], ['multiply', '#7a7090', 1]] } }
]
const nm = (k) => G.df.names[k]
const N = (n) => Math.round(n * G.df.n)
const EVENTS = [
    { t: 36, fn: () => { banner(nm('slime') + '潮來襲'); ring('slime', N(26), 420) } },
    { t: 90, fn: () => { banner('精英' + nm('warrior') + '出現'); spawnEnemy('warrior', { elite: true, ev: true }) } },
    { t: 125, fn: () => { banner(nm('rabbit') + '狂奔'); stampede('rabbit', N(34)) } },
    { t: 180, fn: () => { banner(nm('king') + ' 降臨'); spawnBoss(1) } },
    { t: 235, fn: () => { banner(nm('goblin') + '包圍網'); ring('goblin', N(34), 440) } },
    { t: 270, fn: () => { banner('精英部隊'); spawnEnemy('warrior', { elite: true, ev: true }); spawnEnemy('archer', { elite: true, ev: true }); spawnEnemy('goblin', { elite: true, ev: true }) } },
    { t: 325, fn: () => { banner('最後的浪潮'); ring('goblin', N(30), 440); stampede('rabbit', N(40)) } },
    { t: 360, fn: () => { banner(nm('lord')); if (G.df.twin) spawnBoss(1); spawnBoss(2) } }
]

// ───────────────────────── content: 亡骨墓穴 ─────────────────────────
function cryptWave(t) {
    if (t < 36) return { rate: 2.2, mix: [['skel', 1]] }
    if (t < 72) return { rate: 3.0, mix: [['skel', 3], ['ghoul', 2]] }
    if (t < 108) return { rate: 3.6, mix: [['skel', 3], ['ghoul', 2], ['necro', 1]] }
    if (t < 162) return { rate: 4.6, mix: [['skel', 4], ['necro', 2], ['ghoul', 2]] }
    if (t < 216) return { rate: 5.4, mix: [['skel', 4], ['necro', 2], ['cguard', 1], ['ghoul', 2]] }
    if (t < 288) return { rate: 6.4, mix: [['skel', 3], ['necro', 2], ['cguard', 2], ['ghoul', 3]] }
    if (t < 330) return { rate: 7.4, mix: [['skel', 3], ['necro', 2], ['cguard', 3], ['ghoul', 2]] }
    return { rate: 8.4, mix: [['skel', 3], ['necro', 2], ['cguard', 3], ['ghoul', 2]] }
}
const CRYPT_EVENTS = [
    { t: 36, fn: () => { banner(nm('skel') + '甦醒'); ring('skel', N(26), 420) } },
    { t: 90, fn: () => { banner('精英' + nm('cguard') + '出現'); spawnEnemy('cguard', { elite: true, ev: true }) } },
    { t: 125, fn: () => { banner(nm('ghoul') + '狂奔'); stampede('ghoul', N(32)) } },
    { t: 180, fn: () => { banner(nm('king') + ' 甦醒'); spawnBoss(1) } },
    { t: 235, fn: () => { banner(nm('necro') + '的包圍'); ring('necro', N(14), 460); ring('skel', N(24), 420) } },
    { t: 270, fn: () => { banner('精英部隊'); spawnEnemy('cguard', { elite: true, ev: true }); spawnEnemy('necro', { elite: true, ev: true }); spawnEnemy('ghoul', { elite: true, ev: true }) } },
    { t: 325, fn: () => { banner('最後的亡者'); ring('skel', N(30), 440); stampede('ghoul', N(36)) } },
    { t: 360, fn: () => { banner(nm('lord') + ' 降臨'); if (G.df.twin) spawnBoss(1); spawnBoss(2) } }
]
const CRYPT_DIFFS = [
    { id: 'crypt', name: '普通', theme: '亡骨長眠', c: '#8fe8c4', n: 1, hp: 1, dmg: 1, spd: 1, aspd: 1, gear: 1, cdrop: 1, coin: 1, cv: [2, 8], elite: 0, ech: 1, rain: 0, rainN: 0, boss: 1, after: 0, twin: false, sup: 1, clear: 150, first: 450,
        intro: '踏入亡骨墓穴', lore: '霸王倒下之後，邊境墓地的封印鬆動了。亡骨巫妖王在墓穴深處喚醒死者——在牠完成儀式前終結牠。',
        feats: ['亡骨巫妖王會依血量分成三個階段，招式逐漸增加', '紅圈 = 會受傷的範圍；藍圈 = 安全區；綠霧 = 凋零（緩速＋持續傷害）',
            '魂匣儀式：巫妖王無敵時，擊碎周圍三座魂匣就能打斷儀式，牠會虛弱 5 秒、受到的傷害提高', '死亡漩渦：盡快走出紫色漩渦；被吸住時用翻滾／閃現脫離，別留在中心'],
        names: { skel: '骷髏兵', ghoul: '食屍鬼', necro: '亡靈術士', cguard: '墓穴守衛', warden: '墓穴守衛長', lich: '亡骨巫妖王', phyl: '魂匣', king: '墓穴守衛長', lord: '亡骨巫妖王' },
        bg: '#17161c', sky: '6,26,24', sky0: 0.16, amb: { c: '120,255,190', n: 24 }, tint: null },
    // 困難／地獄：地面與地圖物件疊色、夜色與地面裝飾不同（怪物所有難度共用原始圖）；環境威脅是亡魂爆發（CRYPT_ENV）
    { id: 'crypt_hard', name: '困難', theme: '冥火之夜', c: '#ff7a5a', n: 1.5, hp: 2, dmg: 1.6, spd: 1.12, aspd: 1.2, gear: 1.4, cdrop: 1.4, coin: 2, cv: [4, 16], elite: 0.0019, ech: 0.4, rain: 24, rainN: 2, boss: 0.8, after: 0, twin: false, sup: 0.75, clear: 300, first: 900,
        intro: '冥火燃起', lore: '墓穴深處燃起幽冷的冥火，死靈的詛咒爬滿石地，亡者在火光中變得更加兇暴——數量更多、更耐打，下手也更重。',
        feats: ['精英怪會混在亡者中出現，擊敗有機會掉落戰地寶箱與治癒藥水', '亡魂爆發：地上浮現亡靈法陣，紅色填滿時亡魂從地底衝出，看到就走開或翻滾', '守衛長的重擊冷卻更短'],
        names: { skel: '冥火骷髏兵', ghoul: '嗜血食屍鬼', necro: '冥火術士', cguard: '冥火守衛', warden: '冥火守衛長', lich: '冥火巫妖王', phyl: '魂匣', king: '冥火守衛長', lord: '冥火巫妖王' },
        bg: '#16141f', sky: '24,16,70', sky0: 0.2, amb: { c: '160,170,255', n: 30 }, decal: 'vrune',
        tint: { ground: [['color', '#2c2a58', 0.4], ['multiply', '#a2a0bc', 1]], prop: [['color', '#2a2852', 0.28], ['multiply', '#b0aec8', 1]] } },
    { id: 'crypt_hell', name: '地獄', theme: '永夜冥府', c: '#c98aff', n: 2, hp: 4, dmg: 2.5, spd: 1.25, aspd: 1.4, gear: 1.8, cdrop: 1.8, coin: 3, cv: [8, 32], elite: 0.0028, ech: 0.4, rain: 13, rainN: 4, boss: 0.65, after: 4, twin: true, sup: 0.7, clear: 600, first: 1800,
        intro: '墜入冥府', lore: '巫妖王的儀式撕開了冥府的大門，墓穴沉入永夜。從門後爬出的亡者不知疲倦——這是只留給最強勇者的委託。',
        feats: ['精英怪更常出現，擊敗有機會掉落戰地寶箱與治癒藥水', '血咒法陣：亡魂爆發一次出現四座，會包圍你，從縫隙走出去或翻滾', '守衛長的重擊會引發四道餘震', '終局：守衛長與巫妖王同時降臨'],
        names: { skel: '永夜骷髏兵', ghoul: '永夜食屍鬼', necro: '永夜死靈師', cguard: '永夜守衛', warden: '永夜守衛長', lich: '永夜巫妖王', phyl: '魂匣', king: '永夜守衛長', lord: '永夜巫妖王' },
        bg: '#1a0c12', sky: '60,0,18', sky0: 0.24, amb: { c: '255,70,80', n: 46 }, decal: 'brune',
        tint: { ground: [['color', '#3a0c1e', 0.42], ['multiply', '#8a7078', 1]], prop: [['color', '#360a18', 0.3], ['multiply', '#a08890', 1]] } }
]
// 亡骨墓穴的環境威脅「亡魂爆發」：地上浮現亡靈法陣（預警），填滿時亡魂從地底衝出（地圖環境傷害 'env'，不吃一般受擊保護）。
// 頻率與數量沿用第一章隕火的 rain／rainN（困難 24 秒 2 座、地獄 13 秒 4 座），傷害公式也一樣；差別在形狀：
//   困難：第一座在你接下來的位置（預判 lead 秒），第二座在附近　地獄：第一座在腳下，其餘三座圍成一圈（留有縫隙），依序爆發
const CRYPT_ENV = { R: 84, warn: 1.4, step: 0.2, lead: 0.3, ring: 190 }
// 地圖物件：w×h 原尺寸，base = 腳底在圖高的比例，r = 碰撞半徑
const CRYPT_PROPS = [
    { img: 'cp_sarc', w: 224, h: 192, base: 0.86, r: 58 }, { img: 'cp_angel', w: 176, h: 240, base: 0.93, r: 30 }, { img: 'cp_pillar', w: 160, h: 224, base: 0.91, r: 32 },
    { img: 'cp_coffin', w: 208, h: 160, base: 0.84, r: 50 }, { img: 'cp_cross', w: 192, h: 176, base: 0.8, r: 44 }, { img: 'cp_tomb', w: 128, h: 160, base: 0.94, r: 28 },
    { img: 'cp_bones', w: 160, h: 128, base: 0.78, r: 36 }, { img: 'cp_brazier', w: 128, h: 176, base: 0.87, r: 20 }, { img: 'cp_candles', w: 112, h: 112, base: 0.92, r: 16 },
    { img: 'cp_urns', w: 144, h: 128, base: 0.8, r: 32 }, { img: 'cp_tomb', w: 128, h: 160, base: 0.94, r: 28 }, { img: 'cp_cross', w: 192, h: 176, base: 0.8, r: 44 }
]

// ───────────────────────── content: dungeons（副本） ─────────────────────────
// 闖關順序 = 陣列順序。need：必須先通關（普通難度）的副本 id；open：false = 內容尚未開放（只預留位置）。
// diffs：難度表，依序解鎖（通關前一個難度才能挑戰下一個）。每個難度各自記錄三枚討伐印記
//（[0] 擊敗第一隻王、[1] 通關、[2] 以 50% 以上生命通關）、最佳時間與通關次數。
const DUNGEONS = [
    // mobs：委託單上的怪物頭像（ET key）　king / lord：第一隻王與終局王　elites：無盡模式的精銳　set：進場前要下載的素材組（DSETS）
    { id: 'goblin', name: '哥布林之夜', chap: '第一章・邊境', open: true, wave: waveAt, events: EVENTS, diffs: GOBLIN_DIFFS,
        set: 'goblin', mobs: MOBK, ground: 'grass', props: null, king: 'king', lord: 'king', elites: ['warrior', 'goblin', 'archer'] },
    { id: 'crypt', name: '亡骨墓穴', chap: '第二章・地底', open: true, need: 'goblin', wave: cryptWave, events: CRYPT_EVENTS, diffs: CRYPT_DIFFS,
        mobs: ['skel', 'ghoul', 'necro', 'cguard', 'warden', 'lich'], ground: 'cryptGround', props: CRYPT_PROPS, king: 'warden', lord: 'lich', elites: ['cguard', 'necro', 'ghoul'], set: 'crypt',
        lore: '霸王倒下之後，邊境墓地的封印鬆動了。討伐隊仍在偵查入口——這張委託尚未開放。' }
]
// ── 測試中的內容（test: true）：只有開通過測試的瀏覽器能進入，其他玩家看到的是「即將開放」。
// 開通：網址加上 ?tester=<測試碼> 開一次（記在這台瀏覽器的存檔）；關閉：?tester=off。
// 原始碼裡只放測試碼的 SHA-256，看原始碼也得不到測試碼。使用者測完說可以，才把 open 改成 true、拿掉 test 並發公告。
const TESTER_HASH = '0638e129baac792742d7f5f0fa3c7c4c6fbac2bf94b6a1157229249a475d563e'
const isTestDg = (D) => !!(D && D.test)
// 測試資格：這台瀏覽器開通過測試碼，或登入的帳號是測試玩家／GM
let RAID = null // 多人團本（src/raid.js）：檔案最後才建立；在那之前所有掛點都當作沒有這個功能
const BETA = /\/beta\/(index\.html)?$/.test(location.pathname) // v1.0.2 測試版（只有測試玩家／GM 能進城）
const BUILD = '1.14.2'
const isTester = () => devTester || (!!ACCT.user && (ACCT.role === 'tester' || ACCT.role === 'gm'))
function applyTester() { for (const D of DUNGEONS) if (D.test) D.open = isTester() }
applyTester()
// v1.0.1（郵件系統、公告視窗的 ✕ 關閉鈕）測試中：公開前只有測試玩家／GM 看得到。使用者確認後把 V101_PUBLIC 改成 true，並把 news.js「待公開」的 v1.0.1 公告放回去。
const V101_PUBLIC = true
const v101On = () => V101_PUBLIC || isTester()
// v1.0.3（倉庫管理員 酷酷虎、裝備商人 班洛）：2026-12-06 正式公開，所有玩家都看得到這兩個 NPC。
const V103_PUBLIC = true
const v103On = () => V103_PUBLIC || isTester()
;(async () => {
    const q = new URLSearchParams(location.search).get('tester'); if (q === null) return
    let ok = false
    if (q === 'off') devTester = false
    else try { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(q)); ok = [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') === TESTER_HASH; if (ok) devTester = true } catch (e) { console.warn('tester', e) }
    if (devTester) localStorage.setItem(TESTER_KEY, '1'); else localStorage.removeItem(TESTER_KEY)
    applyTester(); setTimeout(acctUI, 0)
    history.replaceState(null, '', location.pathname) // 測試碼不要留在網址列
    const t = document.createElement('div'); t.textContent = q === 'off' ? '已關閉測試模式' : ok ? '🧪 已開通測試模式：可以進入測試中的副本' : '測試碼不正確'
    t.style.cssText = 'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:99;padding:8px 16px;border-radius:8px;background:#000c;color:#ffe9a8;font:bold 14px sans-serif;pointer-events:none'
    document.body.appendChild(t); setTimeout(() => t.remove(), 4000)
})()
// 難度調整（怪物更多更強、補給變少）測試中：一般玩家仍用各難度的 old 數值。使用者確認後把 DIFF_PUBLIC 改成 true（之後可以把 old 刪掉）
const DIFF_PUBLIC = true
const diffNew = () => DIFF_PUBLIC || isTester()
const oldDiffs = new WeakMap()
function diffsOf(D) {
    const a = D.diffs || GOBLIN_DIFFS; if (diffNew()) return D.diffs ? a : a.slice(0, 1)
    if (!oldDiffs.has(a)) oldDiffs.set(a, a.map((f) => (f.old ? { ...f, ...f.old } : f)))
    const o = oldDiffs.get(a); return D.diffs ? o : o.slice(0, 1)
}
const dfOf = (D, v) => clamp(v | 0, 0, diffsOf(D).length - 1)
const marksOf = (F) => ['擊敗' + F.names.king, '討伐' + F.names.lord, '以 50% 以上的生命通關']
// 存檔：普通難度沿用舊的 key（副本 id），其他難度是 id@難度編號
const dgRec = (id, df = 0) => { const k = df ? id + '@' + df : id; return save.dg[k] || (save.dg[k] = { m: [0, 0, 0], best: 0, clear: 0 }) }
// 伺服器的解鎖檢查（掉落設定 lock = true；GM 不受限）：帳號由伺服器結算時，解鎖看伺服器記錄的通關（account_bootstrap 的 firsts），不看本機紀錄
const srvLock = () => !!LCFG.lock && !!ACCT.firsts && ACCT.role !== 'gm' && lootSrv()
const cleared = (id, df) => srvLock() ? ACCT.firsts.has(id + '@' + df) : dgRec(id, df).clear > 0
const dgUnlocked = (i) => { const D = DUNGEONS[i]; return !!D && (!D.need || (D.test && isTester()) || cleared(D.need, 0)) } // 測試帳號不用先通關前一章（測試中的副本）
const dgCan = (i) => dgUnlocked(i) && DUNGEONS[i].open
const dfUnlocked = (i, df) => dgUnlocked(i) && (df <= 0 || cleared(DUNGEONS[i].id, df - 1))
// 玩家通關過的最高難度（0 = 還沒通關，1 普通，2 困難，3 地獄）：顯示在勇者榜上
const topDf = () => { let t = 0; GOBLIN_DIFFS.forEach((_, j) => { if (dgRec('goblin', j).clear > 0) t = j + 1 }); return t }

// ───────────────────────── job system（JOB 等級・技能樹・出征技能配置） ─────────────────────────
// 每個職業各自有 JOB 等級、經驗與技能點（save.job[職業]），討伐副本取得 JOB 經驗（jobGain），升級拿技能點，到技能樹（openJob）配點。
// 一轉職業統一「六招主動技能」（JT[職業].skills；不含基礎攻擊 CLASSES[*].start 與能量必殺技）。前三招一開始就會，後三招要 JOB 等級＋1 點技能點學習。
// 每招的分支：學習 → 精通（5 級）→ 分歧 A／B（各 3 級，只能擇一）→ 奧義（3 點；需要精通滿級＋其中一條分歧滿級）。另有職業被動三層（第三層二選一）。
// 滿級共 55 點、整棵樹要 88 點：點不滿，同職業會因配點與攜帶的技能走出不同流派。
// 出征配置：從學會的技能裡挑最多 LOAD_N 招帶進副本；副本內照舊是升級三選一，只是技能選項來自帶去的這幾招。
// 效果的實作散在戰鬥程式裡，一律用 J('<節點 id>') 讀「這場戰鬥」的節點等級（G.jn，出征時由 jobBuild 定下來）。
// 二轉（尚未開放）：CLASSES[二轉].base = 一轉職業，JT[二轉] 只寫新增的技能與節點。jobLine() 會沿著 base 往回找，
//   jobBuild() 把整條轉職路線的節點等級疊在一起、技能池也含一轉攜帶的技能——也就是二轉直接繼承一轉的培養成果；
//   不同職業體系／不同二轉分支各自讀自己的 save.job[職業]，互不相通。一轉 JOB 滿 50 級即取得二轉資格（jobAdv）。
// 公開前只有測試玩家看得到（jobOn）；使用者確認後把 JOB_PUBLIC 改成 true，並把 news.js「待公開」的公告放回去。
const JOB_PUBLIC = true
const jobOn = () => JOB_PUBLIC || isTester()
const JOB_MAX = LCFG.job.max, LOAD_N = 4
const JOB_SK_LV = [1, 1, 1, 3, 6, 10] // 六招技能各自的學習等級（前三招是起始技能）
// ── JOB 經驗（第 2 版，2026-12-05 定案）：只靠擊殺與通關。參數集中在 src/loot.js 的 CFG.job（伺服器結算也讀同一份），調整成長速度只改那裡。
//   帳號玩家（伺服器結算的場次）：經驗由 run_settle 依伺服器記錄的精英／王／終局王與裁切過的一般怪擊殺數計算，通關獎勵也由伺服器判定；
//   勇者手記由 use_jobbook 處理；save_put 不接受用戶端改 JOB 等級／經驗，技能點花費超過等級可得的點數就全部退回。訪客在本機照同一份算。
const JOB_XP = LCFG.job
const JOB_XV = JOB_XP.xv // 存檔裡 JOB 經驗的版本：舊版（1）的「這一級的進度」換算成同樣的百分比
const jobNeed = (l) => { const [a, b, c] = JOB_XP.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 } // 升到下一級需要的 JOB 經驗（1→50 共約 16.6 萬）
const jobNeedV1 = (l) => Math.floor(50 + 25 * (l - 1) + 0.6 * (l - 1) ** 2) // 第 1 版的曲線（只用來換算舊存檔）
const jobSpAt = (lv) => lv + Math.floor(lv / 10) // 累計技能點：每級 1 點（1 級就有 1 點），每 10 級多 1 點
// br[技能] = { m: 精通說明, a / b: [圖示字, 名稱, 說明], x: [奧義名稱, 說明] }；說明裡的 {數字} 會乘上節點等級
// pas = [id, 圖示字, 名稱, 最高等級, 每級點數, 層（0／1／2）, 說明, 互斥的節點]
const JT = {
    knight: {
        skills: ['flame', 'kice', 'guard', 'giant', 'gold', 'judge'],
        br: {
            flame: { m: '烈火斬傷害 +{6}%', a: ['焚', '焚身', '燃燒傷害 +{25}%；燃燒中的敵人受到你的所有傷害 +{3}%'], b: ['爆', '爆炎', '烈火斬冷卻 -{7}%、範圍 +{8}%'], x: ['煉獄劍', '施放烈火斬後 3 秒內，聖堂之劍的每一斬都會點燃敵人'] },
            kice: { m: '冰凍斬傷害 +{6}%', a: ['寒', '極寒', '冰凍斬額外凍結敵人 {0.3} 秒'], b: ['碎', '碎冰', '你對緩速或凍結中的敵人造成的所有傷害 +{4}%'], x: ['冰爆', '被凍結的敵人死亡時碎裂，對周圍敵人造成範圍傷害'] },
            guard: { m: '保護罩冷卻 -{4}%', a: ['棘', '荊棘護盾', '保護罩期間受到攻擊時反震周圍敵人，造成 {8} ＋角色等級的傷害'], b: ['癒', '癒合護盾', '保護罩期間每秒回復 {0.5} 生命'], x: ['不屈', '每場戰鬥一次：受到致命傷害時保住性命，回復 30% 生命並立刻展開保護罩（這場戰鬥要已取得保護罩）'] },
            giant: { m: '超巨斬傷害 +{6}%', a: ['決', '處決', '超巨斬對精英與王的傷害 +{15}%'], b: ['掃', '橫掃千軍', '斬擊寬度 +{15}%；一次命中 5 個以上敵人時，冷卻縮短 {10}%'], x: ['回天二連', '超巨斬之後朝反方向追加一斬，造成 60% 傷害'] },
            gold: { m: '金身持續時間 +{0.6} 秒', a: ['狂', '狂戰', '金身期間所有技能冷卻 -{6}%'], b: ['壁', '黃金壁壘', '金身期間受到的傷害 -{8}%'], x: ['鬥神', '金身期間鬥氣累積速度加倍，更快施放迴旋斬'] },
            judge: { m: '聖光審判傷害 +{6}%', a: ['裁', '制裁', '聖光對生命高於 50% 的敵人傷害 +{12}%'], b: ['恩', '聖恩', '聖光每命中一個敵人回復 {0.5} 生命（每道聖光最多回復 {3}）'], x: ['連審', '聖光擊殺敵人時，這次的冷卻立即縮短 50%'] }
        },
        pas: [
            ['kp_vit', '體', '鋼鐵體魄', 5, 1, 0, '最大生命 +{4}%'], ['kp_fury', '怒', '戰意', 5, 1, 0, '鬥氣累積速度 +{6}%'],
            ['kp_sword', '劍', '劍術精通', 3, 1, 1, '聖堂之劍傷害 +{8}%'], ['kp_roll', '滾', '戰鬥翻滾', 3, 1, 1, '翻滾冷卻 -{8}%'],
            ['kp_storm', '嵐', '劍刃風暴', 1, 3, 2, '迴旋斬持續時間 +2 秒，吸怪範圍 +20%', 'kp_iron'], ['kp_iron', '鋼', '鋼鐵旋風', 1, 3, 2, '迴旋斬期間碰觸傷害減免提高到 80%，收招橫掃的傷害加倍', 'kp_storm']
        ]
    },
    mage: {
        skills: ['chain', 'ice', 'meteor', 'poison', 'laser', 'hole'],
        br: {
            chain: { m: '連鎖閃電傷害 +{6}%', a: ['躍', '超導', '閃電跳躍次數 +{1}'], b: ['束', '集束', '閃電對第一個目標的傷害 +{20}%'], x: ['雷殛', '閃電的最後一個目標引來一道落雷，造成範圍傷害'] },
            ice: { m: '冰晶地刺傷害 +{6}%', a: ['牢', '冰牢', '冰刺額外凍結敵人 {0.25} 秒'], b: ['河', '冰河', '冰刺 +{1} 根，命中範圍 +{8}%'], x: ['十字冰棘', '冰刺同時向左右兩側竄出'] },
            meteor: { m: '烈焰爆破傷害 +{6}%', a: ['連', '連環引爆', '烈焰爆破冷卻 -{7}%'], b: ['巨', '巨焰', '爆破範圍 +{10}%'], x: ['餘燼', '爆破後原地留下 3 秒火海，持續點燃敵人'] },
            poison: { m: '劇毒瘴氣傷害 +{6}%', a: ['烈', '烈性毒素', '毒霧傷害 +{20}%'], b: ['疫', '瘟疫', '毒霧持續時間 +{15}%、範圍 +{8}%'], x: ['腐蝕', '毒霧中的敵人受到你的所有傷害 +15%'] },
            laser: { m: '毀滅光束傷害 +{6}%', a: ['聚', '聚焦', '光束對精英與王的傷害 +{15}%'], b: ['稜', '稜鏡', '光束寬度 +{20}%、長度 +{5}%'], x: ['灼熱射線', '被光束命中的敵人燃燒 3 秒'] },
            hole: { m: '虛空黑洞傷害 +{6}%', a: ['引', '引力', '黑洞吸力 +{30}%、範圍 +{8}%'], b: ['湮', '湮滅', '黑洞每次撕裂的傷害 +{25}%'], x: ['奇點', '黑洞消散時必定大爆炸；已取得質變「坍縮爆炸」時爆炸傷害加倍'] }
        },
        pas: [
            ['mp_cd', '湧', '魔力湧動', 5, 1, 0, '所有技能冷卻 -{2}%'], ['mp_shield', '盾', '護盾精通', 5, 1, 0, '魔力護盾的恢復時間 -{0.8} 秒'],
            ['mp_orb', '彈', '飛彈精通', 3, 1, 1, '奧術飛彈傷害 +{8}%'], ['mp_blink', '閃', '相位閃現', 3, 1, 1, '閃現冷卻 -{8}%，落點爆裂傷害 +{25}%'],
            ['mp_over', '恆', '恆久過載', 1, 3, 2, '魔力過載持續時間 +3 秒', 'mp_surge'], ['mp_surge', '洪', '魔力洪流', 1, 3, 2, '魔力過載所需擊殺數 -25%，過載落雷傷害 +50%', 'mp_over']
        ]
    },
    archer: {
        skills: ['multi', 'rain', 'bomb', 'snipe', 'frost', 'gale'],
        br: {
            multi: { m: '多重箭傷害 +{6}%', a: ['密', '密集箭幕', '多重箭 +{1} 支箭'], b: ['穿', '穿雲', '多重箭多貫穿 {1} 個敵人'], x: ['回馬箭', '齊射的同時，朝背後射出一半數量的箭'] },
            rain: { m: '箭雨傷害 +{6}%', a: ['驟', '驟雨', '箭雨傷害 +{15}%'], b: ['幕', '天幕', '箭雨範圍 +{8}%、持續時間 +{12}%'], x: ['追獵', '箭雨會追著範圍附近的敵人緩慢移動'] },
            bomb: { m: '爆裂箭傷害 +{6}%', a: ['藥', '烈性火藥', '爆炸範圍 +{10}%'], b: ['燃', '燃燒彈', '爆炸附帶 {2} 點燃燒傷害（持續 3 秒）'], x: ['誘爆', '被爆裂箭炸死的敵人會再爆炸一次，造成 50% 傷害（每次最多 4 個）'] },
            snipe: { m: '貫穿狙擊傷害 +{6}%', a: ['弱', '弱點狙擊', '貫穿狙擊對精英與王的傷害 +{15}%'], b: ['速', '速射', '貫穿狙擊冷卻 -{7}%'], x: ['穿心', '貫穿狙擊對瞄準的目標造成雙倍傷害'] },
            frost: { m: '寒霜箭傷害 +{6}%', a: ['凜', '凜冬', '寒霜箭額外凍結敵人 {0.3} 秒'], b: ['裂', '冰裂', '你對緩速或凍結中的敵人造成的所有傷害 +{4}%'], x: ['雙生寒霜', '寒霜箭一次射出兩支，飛向不同的敵人'] },
            gale: { m: '旋風箭傷害 +{6}%', a: ['刃', '風刃', '旋風傷害 +{15}%'], b: ['渦', '氣旋', '旋風的範圍與吸力 +{10}%'], x: ['雙旋', '同時朝背後射出第二道旋風'] }
        },
        pas: [
            ['ap_eye', '眼', '鷹眼', 5, 1, 0, '暴擊率 +{2}%'], ['ap_focus', '專', '凝神', 5, 1, 0, '專注累積速度 +{6}%'],
            ['ap_bow', '弓', '弓術精通', 3, 1, 1, '獵風長弓傷害 +{8}%'], ['ap_roll', '躍', '輕身', 3, 1, 1, '翻滾冷卻 -{8}%'],
            ['ap_storm', '暴', '暴風驟雨', 1, 3, 2, '箭雨風暴持續時間 +2 秒', 'ap_dead'], ['ap_dead', '殺', '百步穿楊', 1, 3, 2, '箭雨風暴的每支箭傷害 +40%，並貫穿所有敵人', 'ap_storm']
        ]
    },
    swordsman: {
        skills: ['wave', 'thrust', 'iai', 'parry', 'dance', 'sever'],
        br: {
            wave: { m: '月牙劍氣傷害 +{6}%', a: ['裂', '裂空', '劍氣飛行距離 +{15}%、寬度 +{8}%'], b: ['連', '連月', '月牙劍氣冷卻 -{7}%'], x: ['迴月', '劍氣飛到盡頭後折返，回程造成 50% 傷害'] },
            thrust: { m: '瞬影突刺傷害 +{6}%', a: ['綻', '破綻', '突刺對精英與王的傷害 +{15}%'], b: ['影', '影步', '突刺寬度 +{15}%、冷卻 -{5}%'], x: ['斷筋', '突刺命中的敵人緩速 3 秒，期間受到你的所有傷害 +15%'] },
            iai: { m: '居合斬傷害 +{6}%', a: ['鞘', '鞘走', '居合斬冷卻 -{7}%'], b: ['鐵', '斬鐵', '居合斬對生命高於 50% 的敵人傷害 +{12}%'], x: ['二之太刀', '居合斬擊殺敵人時，立刻原地再斬一次（每次施放限一次）'] },
            parry: { m: '見切冷卻 -{4}%', a: ['返', '燕返', '見切反擊傷害 +{20}%'], b: ['息', '調息', '見切成功時回復 {2}% 生命'], x: ['二重見切', '見切架式可以擋下兩次傷害'] },
            dance: { m: '劍舞傷害 +{6}%', a: ['綿', '綿延', '劍舞持續時間 +{0.8} 秒'], b: ['域', '劍域', '靈劍環繞範圍 +{8}%、傷害 +{8}%'], x: ['劍陣', '劍舞期間，疾風劍冷卻 -25%'] },
            sever: { m: '斷空斬傷害 +{6}%', a: ['決', '處決', '斷空斬對精英與王的傷害 +{15}%'], b: ['廣', '斬域', '斷空斬範圍 +{10}%'], x: ['雙斷', '斷空斬同時落在另一個隨機敵人身上（70% 傷害）'] }
        },
        pas: [
            ['sp_edge', '鋒', '鋒銳', 5, 1, 0, '暴擊傷害 +{6}%'], ['sp_will', '意', '劍心', 5, 1, 0, '劍意累積速度 +{6}%'],
            ['sp_blade', '劍', '疾風劍精通', 3, 1, 1, '疾風劍傷害 +{8}%'], ['sp_step', '步', '瞬步精通', 3, 1, 1, '瞬步冷卻 -{8}%，瞬步斬擊傷害 +{25}%'],
            ['sp_thousand', '千', '千刃', 1, 3, 2, '千刃亂舞持續時間 +1.5 秒', 'sp_final'], ['sp_final', '終', '終之太刀', 1, 3, 2, '千刃亂舞收招的十字斬傷害加倍、範圍 +30%', 'sp_thousand']
        ]
    }
}
// 展開成節點表 NODES[職業][id]。kind：sk 學習技能／m 精通／a、b 分歧／x 奧義／p 職業被動
// req：前置節點 [[id, 等級]]　any：其中一個達成即可　lv：需要的 JOB 等級　pts：需要先在職業被動投入的點數　ex：互斥的節點
const JOB_P_LV = [1, 15, 30], JOB_P_PTS = [0, 5, 10]
const NODES = {}
for (const cls in JT) {
    const Tr = JT[cls], N = NODES[cls] = {}
    Tr.skills.forEach((k, i) => {
        const Wd = WEAPONS[k], B = Tr.br[k], c = Wd.c
        N[k] = { id: k, col: k, kind: 'sk', g: Wd.g, c, name: Wd.name, max: 1, cost: i < 3 ? 0 : 1, lv: JOB_SK_LV[i], ds: Wd.desc[0], req: [] }
        N[k + '_m'] = { id: k + '_m', col: k, kind: 'm', g: '精', c, name: Wd.name + '精通', max: 5, cost: 1, lv: 1, ds: B.m, req: [[k, 1]] }
        for (const s of ['a', 'b']) N[k + '_' + s] = { id: k + '_' + s, col: k, kind: s, g: B[s][0], c, name: B[s][1], max: 3, cost: 1, lv: 10, ds: B[s][2], req: [[k + '_m', 2]], ex: k + '_' + (s === 'a' ? 'b' : 'a') }
        N[k + '_x'] = { id: k + '_x', col: k, kind: 'x', g: '奧', c, name: B.x[0], max: 1, cost: 3, lv: 25, ds: B.x[1], req: [[k + '_m', 5]], any: [[k + '_a', 3], [k + '_b', 3]] }
    })
    for (const [id, g, name, max, cost, tier, ds, ex] of Tr.pas) N[id] = { id, col: 'pas', kind: 'p', tier, g, c: CLASSES[cls].c, name, max, cost, lv: JOB_P_LV[tier], pts: JOB_P_PTS[tier], ds, req: [], ex }
}
const nodeDs = (N, r) => N.ds.replace(/\{([\d.]+)\}/g, (_, v) => fmtSt(v * r))
// 轉職路線：[一轉, 二轉, …]（目前只有一轉）
const jobLine = (cls) => { const a = []; for (let k = cls; k && CLASSES[k]; k = CLASSES[k].base) a.unshift(k); return a }
// 取得（並整理）某職業的 JOB 紀錄：{ lv 等級, xp 這一級累積的經驗, n { 節點: 等級 }, load [帶去副本的技能], rs 洗點次數 }
function jobRec(cls) {
    if (!save.job || typeof save.job !== 'object' || Array.isArray(save.job)) save.job = {}
    let r = save.job[cls]
    if (!r || typeof r !== 'object') r = save.job[cls] = { lv: 1, xp: 0, n: {}, load: null, rs: 0, xv: JOB_XV }
    const Tr = JT[cls], N = NODES[cls]
    r.lv = clamp(r.lv | 0, 1, JOB_MAX); r.xp = r.lv >= JOB_MAX ? 0 : Math.max(0, +r.xp || 0); r.rs |= 0
    if (r.xv !== JOB_XV) { r.xp = Math.min(jobNeed(r.lv) - 1, Math.floor(r.xp / jobNeedV1(r.lv) * jobNeed(r.lv))) || 0; if (r.lv >= JOB_MAX) r.xp = 0; r.xv = JOB_XV } // 舊存檔：等級不變、這一級的進度保留同樣比例
    if (!r.n || typeof r.n !== 'object') r.n = {}
    for (const id in r.n) { if (!N[id] || !(r.n[id] > 0)) delete r.n[id]; else r.n[id] = Math.min(r.n[id] | 0, N[id].max) }
    if (jobSpent(cls, r) > jobSpAt(r.lv)) r.n = {} // 點數對不上（資料異常或節點改版）：全部退回
    for (const k of Tr.skills.slice(0, 3)) r.n[k] = 1
    if (!Array.isArray(r.load)) r.load = Tr.skills.filter((k) => r.n[k]).slice(0, LOAD_N)
    r.load = r.load.filter((k, i, a) => r.n[k] && Tr.skills.includes(k) && a.indexOf(k) === i).slice(0, LOAD_N)
    return r
}
function jobSpent(cls, r) { let s = 0; for (const id in r.n) s += r.n[id] * NODES[cls][id].cost; return s }
const jobFree = (cls) => { const r = jobRec(cls); return jobSpAt(r.lv) - jobSpent(cls, r) }
function jobPas(cls, r) { let s = 0; for (const id in r.n) if (NODES[cls][id].kind === 'p') s += r.n[id] * NODES[cls][id].cost; return s }
const jobAdv = (cls) => jobRec(cls).lv >= JOB_MAX // 二轉資格
// 這個節點現在不能學的原因（'' = 可以學）
function jobWhy(cls, id) {
    const r = jobRec(cls), N = NODES[cls], d = N[id], nm = (q) => '「' + N[q].name + '」'
    if ((r.n[id] || 0) >= d.max) return '已學滿'
    if (d.ex && r.n[d.ex]) return `已選擇${nm(d.ex)}（兩者只能擇一，洗點後可重選）`
    if (r.lv < d.lv) return `需要 JOB Lv ${d.lv}`
    for (const [q, n] of d.req) if ((r.n[q] || 0) < n) return N[q].kind === 'sk' ? `需要先學會${nm(q)}` : `需要${nm(q)}達到 ${n} 級`
    if (d.any && !d.any.some(([q, n]) => (r.n[q] || 0) >= n)) return '需要' + d.any.map(([q]) => nm(q)).join('或') + '學滿'
    if (d.pts && jobPas(cls, r) < d.pts) return `需要先在職業被動投入 ${d.pts} 點（目前 ${jobPas(cls, r)} 點）`
    if (jobSpAt(r.lv) - jobSpent(cls, r) < d.cost) return `技能點不足（需要 ${d.cost} 點）`
    return ''
}
function jobLearn(cls, id) {
    if (jobWhy(cls, id)) return false
    const r = jobRec(cls); r.n[id] = (r.n[id] || 0) + 1
    if (NODES[cls][id].kind === 'sk' && r.load.length < LOAD_N) r.load.push(id) // 新學會的技能，有空位就直接帶上
    persist(); return true
}
// 洗點：退回全部技能點。每個職業第一次免費，之後收金幣（等級越高越貴）
const jobResetCost = (cls) => { const r = jobRec(cls); return r.rs ? 100 + r.lv * 20 : 0 }
function jobReset(cls) {
    const r = jobRec(cls), cost = jobResetCost(cls)
    if (save.gold < cost || jobSpent(cls, r) <= 0) return false
    save.gold -= cost; r.rs++; r.n = {}; const old = r.load; r.load = null; jobRec(cls)
    r.load = old.filter((k) => r.n[k]); jobRec(cls) // 還會的技能維持原本的配置
    persist(); return true
}
function jobToggleLoad(cls, k) {
    const r = jobRec(cls), i = r.load.indexOf(k)
    if (i >= 0) r.load.splice(i, 1); else { if (!r.n[k] || r.load.length >= LOAD_N) return false; r.load.push(k) }
    persist(); return true
}
// 出征時定下這場戰鬥的節點等級與技能池（沿轉職路線疊加：二轉繼承一轉）
function jobBuild(cls) {
    const n = {}, pool = []
    for (const k of jobLine(cls)) { if (!JT[k]) continue; const r = jobRec(k); for (const id in r.n) n[id] = r.n[id]; for (const s of r.load) if (!pool.includes(s)) pool.push(s) }
    return { n, pool }
}
function jobAddXp(cls, v) {
    const r = jobRec(cls), lv0 = r.lv
    if (r.lv < JOB_MAX) { r.xp += v; while (r.lv < JOB_MAX && r.xp >= jobNeed(r.lv)) { r.xp -= jobNeed(r.lv); r.lv++ } if (r.lv >= JOB_MAX) r.xp = 0 }
    return { lv0, lv1: r.lv, sp: jobSpAt(r.lv) - jobSpAt(lv0) }
}
// 這場戰鬥的節點等級（沒開放、觀戰中都是 0）與精通倍率
const J = (id) => (G && G.jn && G.jn[id]) || 0
const jm = (k) => (1 + 0.06 * J(k + '_m')) * (1 + ((G.gear && G.gear['sk_' + k]) || 0) / 100) // 技能精通 × 裝備的指定技能加成（sk_<技能>）

// ───────────────────────── difficulty theme（難度主題：重新上色） ─────────────────────────
// 難度的視覺差異只靠場地：地面／地圖物件不另外準備圖，直接用 canvas 合成運算把原圖疊色（color / multiply / screen 在手機瀏覽器也都支援、由 GPU 處理），
// 最後用原圖的透明度裁回來。出征時算一次，一次只留一個主題在記憶體。怪物所有難度共用原始圖（v1.3.0 起不再依難度換色：記憶體成本高、價值低）。
let THEME = null, themeKey = '', atmosKey = ''
function tintCanvas(src, sx, sy, w, h, ops, dw = w, dh = h) {
    const c = document.createElement('canvas'); c.width = dw; c.height = dh
    const x = c.getContext('2d'); x.drawImage(src, sx, sy, w, h, 0, 0, dw, dh)
    for (const [op, col, a] of ops) { x.globalCompositeOperation = op; x.globalAlpha = a == null ? 1 : a; x.fillStyle = col; x.fillRect(0, 0, dw, dh) }
    x.globalAlpha = 1; x.globalCompositeOperation = 'destination-in'; x.drawImage(src, sx, sy, w, h, 0, 0, dw, dh)
    return c
}
// 釋放疊色後的畫布（iOS Safari 的畫布記憶體有總量上限，寬高設成 0 才會馬上還回去）
function themeFree() {
    if (THEME) for (const k in THEME) { const c = THEME[k]; if (c && c.getContext) c.width = c.height = 0 }
    THEME = null; themeKey = ''
}
function useTheme(F, D = G && G.dg) {
    const key = F && F.tint ? F.id : ''
    if (key === themeKey) return
    themeFree(); themeKey = key
    if (!key) return
    const t = {}, all = (im, ops) => tintCanvas(im, 0, 0, im.width, im.height, ops), gk = (D && D.ground) || 'grass'
    try {
        if (IMG[gk]) t[gk] = all(IMG[gk], F.tint.ground)
        for (const p of (D && D.props) || PROP_TYPES) if (IMG[p.img] && !t[p.img]) t[p.img] = all(IMG[p.img], F.tint.prop)
    } catch (e) { console.warn('theme', e) }
    THEME = t
}
const img = (k) => (THEME && THEME[k]) || IMG[k]
// 畫面四周的暈影顏色（CSS），只在戰鬥／觀戰時套用
function setAtmos(F) { const k = F && F.tint ? F.id : ''; if (k !== atmosKey) { atmosKey = k; $('#dusk').className = k } }
// 地面裝飾：每個區塊固定幾處（血泊／冥炎裂隙），位置由區塊座標決定，所以觀戰端看到的也一樣
const decalCache = new Map()
function chunkDecals(cx, cy) {
    const key = cx + ',' + cy; let a = decalCache.get(key); if (a) return a
    a = []
    const n = 1 + ((hash(cx, cy, 41) * 3) | 0)
    for (let i = 0; i < n; i++) {
        const s = 0.7 + hash(cx, cy, 70 + i) * 0.9, pts = []
        let ang = hash(cx, cy, 80 + i) * TAU, px = 0, py = 0
        for (let j = 0; j < 8; j++) { pts.push([px, py]); ang += (hash(cx * 7 + j, cy, 90 + i) - 0.5) * 1.6; px += Math.cos(ang) * 24 * s; py += Math.sin(ang) * 24 * s * 0.6 }
        a.push({ x: (cx + hash(cx, cy, 50 + i)) * CHUNK, y: (cy + hash(cx, cy, 60 + i)) * CHUNK, s, pts, ph: hash(cx, cy, 99 + i) * TAU })
    }
    if (decalCache.size > 400) decalCache.clear()
    decalCache.set(key, a); return a
}
function drawDecals(kind, L, T, vw, vh, t) {
    const c0x = Math.floor((L - 240) / CHUNK), c1x = Math.floor((L + vw + 240) / CHUNK), c0y = Math.floor((T - 160) / CHUNK), c1y = Math.floor((T + vh + 160) / CHUNK)
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'
    for (let a = c0x; a <= c1x; a++) for (let b = c0y; b <= c1y; b++) for (const d of chunkDecals(a, b)) {
        if (kind === 'vrune' || kind === 'brune') { // 墓穴：刻在石地上的詛咒法陣（困難冷紫、地獄血紅＋血漬），微弱地明滅；只是裝飾，沒有判定
            const hell = kind === 'brune', R = 30 * d.s + 14, gl = 0.5 + Math.sin(t * 1.3 + d.ph) * 0.3
            ctx.save(); ctx.translate(d.x, d.y); ctx.scale(1, 0.55)
            if (hell) { ctx.fillStyle = 'rgba(60,2,8,0.45)'; for (let j = 0; j < 3; j++) { const q = d.pts[j * 3]; ctx.beginPath(); ctx.ellipse(q[0] * 0.7, q[1], (26 - j * 6) * d.s, (20 - j * 4) * d.s, 0, 0, TAU); ctx.fill() } }
            // 刻意不用五芒星、不用亮紅：避免和亡魂爆發的預警（紅色＋五芒星）搞混
            ctx.strokeStyle = hell ? `rgba(120,30,70,${0.2 + gl * 0.14})` : `rgba(140,125,230,${0.14 + gl * 0.12})`; ctx.lineWidth = 2
            ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke()
            ctx.lineWidth = 3; for (let i = 0; i < 6; i++) { const a = d.ph + (i / 6) * TAU; ctx.beginPath(); ctx.moveTo(Math.cos(a) * R * 0.55, Math.sin(a) * R * 0.55); ctx.lineTo(Math.cos(a) * R * 0.82, Math.sin(a) * R * 0.82); ctx.stroke() } // 放射狀的符文刻痕
            ctx.restore()
        } else if (kind === 'blood') {
            ctx.fillStyle = 'rgba(70,4,8,0.42)'
            for (let j = 0; j < 4; j++) { const q = d.pts[j * 2]; ctx.beginPath(); ctx.ellipse(d.x + q[0] * 0.8, d.y + q[1] * 0.8, (34 - j * 5) * d.s, (15 - j * 2) * d.s, 0, 0, TAU); ctx.fill() }
            ctx.fillStyle = `rgba(200,20,24,${0.16 + Math.sin(t * 1.6 + d.ph) * 0.06})`; ctx.beginPath(); ctx.ellipse(d.x, d.y, 20 * d.s, 8 * d.s, 0, 0, TAU); ctx.fill()
        } else {
            const path = () => { ctx.beginPath(); ctx.moveTo(d.x, d.y); for (const q of d.pts) ctx.lineTo(d.x + q[0], d.y + q[1]) }
            const glow = 0.5 + Math.sin(t * 2.2 + d.ph) * 0.3
            path(); ctx.strokeStyle = 'rgba(6,0,14,0.75)'; ctx.lineWidth = 11 * d.s; ctx.stroke()
            ctx.globalCompositeOperation = 'lighter'
            ctx.strokeStyle = `rgba(170,60,255,${glow * 0.55})`; ctx.lineWidth = 6 * d.s; ctx.stroke()
            ctx.strokeStyle = `rgba(255,200,255,${glow})`; ctx.lineWidth = 1.6 * d.s; ctx.stroke()
            ctx.globalCompositeOperation = 'source-over'
        }
    }
}
// 飄散的火星／冥炎（螢幕座標，位置只由時間決定，不存狀態）
function drawAmbient(A, t, px) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalCompositeOperation = 'lighter'
    for (let i = 0, n = QL.lite ? A.n >> 1 : A.n; i < n; i++) {
        const sp = 16 + hash(i, 1, 7) * 34, y = H + 10 - ((t * sp + hash(i, 2, 7) * (H + 20)) % (H + 20))
        const x = (((hash(i, 3, 7) * W - px * 0.4 + Math.sin(t * 0.8 + i * 1.7) * 16) % W) + W) % W, sz = 1.5 + hash(i, 4, 7) * 2.5
        ctx.fillStyle = `rgba(${A.c},${0.22 + Math.abs(Math.sin(t * 1.8 + i)) * 0.4})`; ctx.fillRect(x, y, sz, sz * 1.6)
    }
    ctx.globalCompositeOperation = 'source-over'
}
// 舊存檔：已經討伐過霸王的玩家，直接視為通關第一章
if (save.wins > 0 && !save.dg.goblin) { const r = dgRec('goblin'); r.m = [1, 1, 0]; r.clear = save.wins; r.best = save.best }
const starStr = (m) => m.map((v) => (v ? '★' : '☆')).join('')

// ───────────────────────── props (trees / rocks) ─────────────────────────
const PROP_TYPES = [
    { img: 'oak1', w: 168, base: 0.86, r: 16 }, { img: 'oak2', w: 185, base: 0.86, r: 16 }, { img: 'pine', w: 224, base: 0.86, r: 16 },
    { img: 'pinegrove', w: 224, base: 0.84, r: 34 }, { img: 'grove1', w: 224, base: 0.84, r: 34 }, { img: 'grove2', w: 281, base: 0.84, r: 44 },
    { img: 'blossom', w: 224, base: 0.86, r: 18 }, { img: 'rocks', w: 336, base: 0.72, r: 70 }, { img: 'oak1', w: 168, base: 0.86, r: 16 }, { img: 'pine', w: 224, base: 0.86, r: 16 }
]
const CHUNK = 560, chunkCache = new Map()
let chunkSet = null // 目前快取的是哪個副本的物件表；換副本（或觀戰別人）時整個重算
function chunkProps(cx, cy) {
    const types = (G && G.dg && G.dg.props) || PROP_TYPES
    if (types !== chunkSet) { chunkSet = types; chunkCache.clear() }
    const key = cx + ',' + cy; let a = chunkCache.get(key); if (a) return a
    a = []
    const n = !types.length ? 0 : hash(cx, cy, 1) < 0.45 ? 1 : hash(cx, cy, 1) < 0.6 ? 2 : 0
    for (let i = 0; i < n; i++) {
        const t = types[(hash(cx, cy, 10 + i) * types.length) | 0]
        const x = (cx + 0.15 + hash(cx, cy, 20 + i) * 0.7) * CHUNK, y = (cy + 0.15 + hash(cx, cy, 30 + i) * 0.7) * CHUNK
        if (Math.hypot(x, y) < 300) continue
        a.push({ k: 3, t, x, y })
    }
    if (chunkCache.size > 400) chunkCache.clear()
    chunkCache.set(key, a); return a
}

// v1.1.1 掉落物不卡在障礙物裡：玩家被樹、岩石、棺木等擋在橢圓（和移動碰撞同一個公式：y 方向 ×1.6、半徑 r + 10）外面，
// 掉在橢圓裡的東西撿不到。掉落的那一刻檢查附近 3×3 區塊的物件（每塊最多 2 個），在裡面就沿著中心往外推到邊緣外一點。
// 只在怪物死亡、掉寶時算一次（不是每幀），不改機率、數量，也不靠加大拾取範圍。推出去之後若又落進相鄰的物件，再推一次（最多 3 次）。
const DROP_PAD = 16 // 推到碰撞邊緣外多少（玩家站在邊緣時，撿取半徑一定碰得到）
function dropFree(o) {
    if (!o || !isFinite(o.x) || !isFinite(o.y)) return o
    for (let it = 0; it < 3; it++) {
        let moved = false
        const cx = Math.floor(o.x / CHUNK), cy = Math.floor(o.y / CHUNK)
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of chunkProps(cx + a, cy + b)) {
            const dx = o.x - q.x, dy = (o.y - q.y) * 1.6, d = Math.hypot(dx, dy), min = q.t.r + 10 + DROP_PAD
            if (d >= min) continue
            const ux = d > 0.01 ? dx / d : 0, uy = d > 0.01 ? dy / d : 1 // 剛好在中心：往下（畫面前方）推
            o.x = q.x + ux * min; o.y = q.y + (uy * min) / 1.6; moved = true
        }
        if (!moved) break
    }
    return o
}
const dropAdd = (o) => G.items.push(dropFree(o))
// v1.13.0 掉落光束：地上的裝備依「實際抽到的品質」畫光柱（白 → 金：越高越高、越亮、粒子越多、落地閃光越明顯）。
//   只看 G.items 裡 type 'gear'（金幣、經驗寶石、藥水、捲軸、強化石、寶箱都不畫）；撿起、吸收、結算時道具離開 G.items，光束跟著消失。
//   畫在預警圈之前，BOSS 預警、怪物、角色永遠蓋在光束上面；角色站在光柱上時光柱變淡。粒子是用時間算出來的（沒有粒子物件），
//   同時最多畫 BEAM_MAX 道（品質高的優先），精簡特效（流暢模式或自動降到精簡）只畫光柱和地面光圈、粒子減半。
//   觀戰：主播送出地上裝備的位置與品質（沿用原本的畫面資料，不多送請求）；舊版觀戰端不認得就不畫。
//   type 'fxbeam'＝Beta 預覽用的假光束：不是道具，碰不到、吸不走、不進背包，20 秒後自己消失。
const BEAM = [ // [光柱高度, 寬度, 亮度, 粒子數, 落地閃光半徑]
    [36, 3, 0.5, 0, 0], [56, 4, 0.65, 3, 20], [76, 5, 0.78, 5, 28], [98, 6, 0.88, 7, 38], [128, 7, 1, 10, 52], [160, 8, 1, 14, 66]]
const BEAM_MAX = 14
function drawBeams(L, T, vw, vh) {
    const lite = QL.lite || setOf().q === 'fast', p = G.p, list = []
    for (const it of G.items) {
        if (it.type !== 'gear' && it.type !== 'fxbeam') continue
        if (!(it.t >= 0)) continue // 還沒落地（Beta 預覽依序出現時 t < 0）：不畫。落地閃光的半徑由 t 算，t < 0 會變成負數，canvas 的 ellipse 會丟 IndexSizeError
        if (it.x < L - 40 || it.x > L + vw + 40 || it.y < T - 20 || it.y > T + vh + 180) continue
        const q = it.q != null ? it.q : ITEMS[it.k] ? ITEMS[it.k].q || 0 : 0; list.push([it, clamp(q | 0, 0, 5)])
    }
    if (!list.length) return
    if (list.length > BEAM_MAX) list.sort((a, b) => b[1] - a[1]).length = BEAM_MAX
    const many = list.length > 6 ? 0.7 : 1 // 一次掉很多件：每一道淡一點，疊在一起不會變成一片白
    ctx.save(); ctx.imageSmoothingEnabled = false
    for (const [it, q] of list) {
        const B = BEAM[q], col = RARITY[q][1], t = it.t, x = Math.round(it.x), y = Math.round(it.y)
        const near = Math.abs(p.x - x) < 26 && p.y > y - 10 && p.y < y + B[0] * 0.6 ? 0.45 : 1 // 角色站在光柱前：光柱讓開
        const grow = Math.min(1, t / 0.25), a = B[2] * many * near * (0.85 + 0.15 * Math.sin(t * 3 + x)), h = B[0] * (0.4 + 0.6 * grow)
        // 地面光圈（像素階梯：三層實心橢圓）
        for (let i = 0; i < 3; i++) { ctx.globalAlpha = a * (0.4 - i * 0.11); ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(x, y + 3, 10 + q * 2 + i * 5, 4 + q * 0.6 + i * 2, 0, 0, TAU); ctx.fill() }
        // 光柱：外層半透明、內芯亮線；上端分段變淡（像素感，不用漸層）
        const w = B[1], seg = 6
        for (let i = 0; i < seg; i++) {
            const f = 1 - i / seg, y0 = y - (h * (i + 1)) / seg, sh = h / seg + 1
            ctx.globalAlpha = a * 0.2 * f; ctx.fillStyle = col; ctx.fillRect(x - w * 2, Math.round(y0), w * 4, Math.ceil(sh)) // 外層光暈
            ctx.globalAlpha = a * 0.6 * f; ctx.fillRect(x - w, Math.round(y0), w * 2, Math.ceil(sh))
            ctx.globalAlpha = a * f; ctx.fillStyle = q >= 4 ? '#fff4e0' : '#ffffff'; ctx.fillRect(x - 1, Math.round(y0), 2, Math.ceil(sh))
        }
        // 上升的像素火花（時間決定位置，不存粒子）
        const np = lite ? B[3] >> 1 : B[3]
        for (let i = 0; i < np; i++) {
            const ph = (t * (0.45 + q * 0.06) + i / np + (x % 7) * 0.13) % 1, sx = x + Math.round(Math.sin(i * 2.3 + t * 2) * (w + 4)), sy = y - ph * h * 1.05
            ctx.globalAlpha = a * Math.sin(ph * Math.PI); ctx.fillStyle = i % 3 ? col : '#ffffff'; ctx.fillRect(sx, Math.round(sy), q >= 4 ? 3 : 2, q >= 4 ? 3 : 2)
        }
        // 落地閃光：0.45 秒的光環＋十字閃（紅、金另外有一圈往外擴的符文環）
        if (t < 0.45 && B[4]) {
            const k = t / 0.45, r = Math.max(0, B[4] * (0.3 + k * 0.9))
            ctx.globalAlpha = (1 - k) * 0.9 * many; ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(x, y + 2, r, r * 0.38, 0, 0, TAU); ctx.stroke()
            ctx.globalAlpha = (1 - k) * 0.8 * many; ctx.fillStyle = '#ffffff'; const L2 = 6 + q * 4 * (1 - k); ctx.fillRect(x - L2, y - 14, L2 * 2, 2); ctx.fillRect(x - 1, y - 14 - L2, 2, L2 * 2)
        }
        if (q >= 4 && t < 0.9 && !lite) { const k = t / 0.9, r = Math.max(0, 30 + k * 70); ctx.globalAlpha = (1 - k) * 0.55 * many; ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.ellipse(x, y + 2, r, r * 0.38, t * 2, 0, TAU); ctx.stroke(); ctx.setLineDash([]) }
    }
    ctx.restore(); ctx.globalAlpha = 1
}
// 稀有掉落音效（紅、金）：合成音（走音效音量與靜音，master 增益）。同一時間掉很多件只響一次
let rareT = 0
function rareSfx(q) {
    if (!ac || q < 4 || ac.currentTime - rareT < 0.8) return; rareT = ac.currentTime
    const base = q >= 5 ? 659 : 523
    tone(base * 0.5, 0.5, 'sine', 0.09, -60); tone(base, 0.22, 'triangle', 0.08); tone(base * 1.26, 0.24, 'triangle', 0.07, 0, 0.09); tone(base * 1.5, 0.4, 'triangle', 0.07, 0, 0.18)
    if (q >= 5) tone(base * 2, 0.6, 'sine', 0.06, 0, 0.3)
}
// Beta 預覽（只在 Beta、只有測試玩家）：在角色前面放一排白 → 金的假光束。不是道具：不會撿到、不進背包、不寄信、不經過伺服器
const beamPreviewOk = () => BETA && isTester() && !!G && !G.demo && !G.p.dead
function beamPreview() {
    if (!beamPreviewOk()) return
    for (let i = G.items.length - 1; i >= 0; i--) if (G.items[i].type === 'fxbeam') G.items.splice(i, 1)
    for (let q = 0; q <= 5; q++) G.items.push({ type: 'fxbeam', q, x: G.p.x + (q - 2.5) * 46, y: G.p.y + 70, t: -q * 0.35 })
    setTimeout(() => rareSfx(4), 1400); setTimeout(() => rareSfx(5), 1760)
    acctNote('🧪 掉落光束預覽：白、綠、藍、紫、紅、金（假光束，不是裝備，20 秒後消失）', 5000)
}

// ───────────────────────── game state ─────────────────────────
let G = null, state = 'menu', loaded = false
const keys = {}
const joy = { on: false, touch: false, id: -1, ox: 0, oy: 0, x: 0, y: 0 }

function newGame(dgi = 0, dfi = 0) {
    BUG.last = { dgi, dfi, at: Date.now() } // BUG 回報自動附上「最近的副本」
    const cls = clsOf(save.cls), C = CLASSES[cls], gt = gearTotal(cls), gear = gt.st
    const jb = jobOn() ? jobBuild(cls) : null, jn = jb ? jb.n : {} // 技能樹：這場戰鬥的節點等級與帶來的技能
    const aw = awOn() ? awCalc(cls) : null // v1.10.0 高階強化覺醒（出征當下穿戴的裝備）
    const hp = Math.round((C.hp + metaLv('hp') * 10 + (gear.hp || 0)) * (1 + 0.04 * (jn.kp_vit || 0)) * (1 + (aw ? aw.hpP : 0) / 100))
    if (!dgCan(dgi)) dgi = 0
    dfi = dfOf(DUNGEONS[dgi], dfi); while (dfi > 0 && !dfUnlocked(dgi, dfi)) dfi--
    G = {
        dgi, dg: DUNGEONS[dgi], dfi, df: diffsOf(DUNGEONS[dgi])[dfi], hazT: 12, mk: [0, 0, 0], eid: 0,
        cls, C, gear, gfx: gt.fx, gearOn: gearOn(), buffs: {}, chestN: 0, loot: [], dmgX: 1, bx: { bolt: 2, orbA: 0, orbT: 0, trail: 0, mag: 20, stop: 30, ward: 10, ss: 12, bone: 2, gbolt: -9, thorn: -9, nova: -99 },
        cls, C, spr: sprOf(cls, mySkin()), gear, jn, pool: jb && jb.pool, enh: enhOn(), stones: 0, ovT: 0, ovC: 0, ovNeed: OV_X * (cls === 'mage' ? (jn.mp_surge ? 30 : 40) : 30), ovN: 0, ovBolt: 0, spinA: 0, fury: 0,
        dashCd: C.dashCd * (1 - 0.08 * (jn.mp_blink || jn.kp_roll || jn.ap_roll || jn.sp_step || 0)) * (1 - (gear.dash || 0) / 100) * (1 - (aw ? aw.dash : 0) / 100), aw: awAny(aw) ? aw : null, awD: aw && aw.disp, spinDur: SPIN_DUR + (jn.kp_storm ? 2 : 0), ovDur: 7 + (jn.mp_over ? 3 : 0),
        t: 0, kills: 0, jkc: { mob: 0, elite: 0, king: 0, lord: 0 }, stat: { el: 0, ek: 0, ch: 0, bq: [0, 0, 0], scD: 0, scP: 0, xpD: 0, xpP: 0, cD: 0, cP: 0, pd: {}, pp: {} }, gold: 0, evIdx: 0, spawnAcc: 0, won: false, endless: false, eliteT: 660,
        p: { x: 0, y: 0, hp, maxHp: hp, dir: 0, fa: Math.PI / 2, moving: false, inv: 0, god: 0, binv: 0, einv: 0, at: 0, atkT: 0, atkDir: 0, dashT: 0, dashCd: 0, dvx: 0, dvy: 1, dead: 0, lvl: 1, pl: 1, xp: 0, regenAcc: 0, shield: cls === 'mage', shCd: 0, sk: '', skT: 0, skDir: 0, gold: 0, bub: 0 },
        weapons: { [C.start]: 1 }, gw: {}, cd: { [C.start]: 0.4 }, st: {},
        enemies: [], corpses: [], gems: [], items: [], shots: [], eshots: [], fx: [], nums: [], telegraphs: [], pending: [], boss: null, fields: [], tether: null,
        shake: 0, lvlQueue: 0, dmgDealt: 0
    }
    // 觀戰串流：有人在看的時候，把新產生的特效記下來（沒人看時只多一個判斷）
    G.fx.push = function (f) { if (SPEC.on && SPEC.fx.length < 80) SPEC.fx.push(f); return Array.prototype.push.call(this, f) }
    if (jb) G.jobLv0 = jobRec(cls).lv
    G.sgo = sgoNew()
    G.ckId = ckNew(); CK.acc = 0
    calcStats(); updateSlots(); $('#btnDash').textContent = C.dash
    useTheme(G.df); setAtmos(G.df)
    show('#endbar', false); $('#overLoot').innerHTML = ''
    if (RAID && RAID.pre()) { G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, raid: true, dg: G.dg.id, df: G.dfi }; G.ckId = null } // 多人團本：不開單人場次（次數、掉落、結算都走 raid_*）
    else if (G.gearOn) { const bd = bdTake(), tr = !bd && awTrial(); if (bd || tr || sgDrill()) { G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: tr, sg: !tr && !bd, bd: !!bd, dg: G.dg.id, df: G.dfi }; G.ckId = null; if (bd) G.bd = bd } else runBegin() } // Beta 試穿：演練場次（不開伺服器場次、不擲掉落、不結算）
    potInit()
    // v1.12.0：這一場的時間軸與霸王。正式場次：有新節奏規則的副本（哥布林之夜）＝ 5:00 終局王＋新版霸王（自主戰鬥 AI）。
    //   Beta 演習：原版／AI 版照舊走 6:00 的時間軸，新版／完整副本和正式場次相同。G.gk＝霸王要不要用 AI（v2：含格擋、後躍、啃肉；temper：指定個性，空白＝隨機）
    { const B = G.bd; G.pk = B ? (B.v2 ? PACE2.k : 0) : pace2(G.dg) ? PACE2.k : 0; G.gk = B ? (B.ai ? { v2: !!B.v2, temper: B.temper } : null) : G.pk ? { v2: true, temper: '' } : null }
    if (G.bd && G.bd.full) { G.pending.push({ t: 0.2, fn: () => banner('🧪 完整副本演習・' + fmtTime(LORD_T / G.pk) + ' 終局王') }) }
    else if (G.bd) bdSetup()
    if (G.run && G.run.raid) RAID.setup()
}
// ── BOSS 演習（Beta 站、測試玩家）：直接從終局王開打，原版與 AI 版可以反覆對照。
//   演習場次（run.void）：不開伺服器場次、不擲掉落、不結算——沒有戰利品、金幣、JOB 經驗、通關紀錄，也不會送出營運觀察資料。
//   戰場成長用自動選卡模擬到終局王登場時的大約等級（每次隨機，所以每場的技能組合都不同），再加 4 個隨機的戰地寶箱 BUFF。
const BD = { next: null, temper: '', dbg: true, lv: [31, 37, 41] }
const BD_NAME = ['原版', 'AI 版', '新版'] // 0 原版（固定流程）　1 AI 版（自主進攻）　2 新版（AI＋自主生存：格擋反擊、後躍、啃肉）
const bdVer = (b) => (b.v2 ? 2 : b.ai ? 1 : 0)
const bdOn = () => BETA && isTester()
const BD_DG = { goblin: 1, crypt: 1 } // 有 BOSS 演習的副本
const bdTake = () => { const b = BD.next; BD.next = null; return b && bdOn() && BD_DG[G.dg.id] && b.dg === G.dgi && Date.now() - b.at < 180000 ? b : null } // 180 秒：第一次進副本要先下載素材，慢網路也來得及（按一般的「出征」會清掉 BD.next，不會誤用）
// v：0 原版　1 AI 版　2 新版霸王（都是直接從終局王開打）　3 完整副本（新節奏：5:00 終局王＋新版霸王，從進場打起）
function bossDrill(v, dfi, dgi) {
    if (!bdOn() || !gearOn()) return
    v = v === true ? 1 : v | 0; dgi = dgi | 0
    if (!BD_DG[DUNGEONS[dgi].id]) return
    if (DUNGEONS[dgi].id !== 'goblin' && v === 1) v = 2 // 巫妖王沒有「只有進攻 AI」的中間版本
    BD.next = { ai: v > 0, v2: v >= 2, full: v === 3, temper: BD.temper, at: Date.now(), t0: 0, t1: 0, dg: dgi }
    startGame(dgi, dfi | 0)
}
function bdSetup() {
    const p = G.p, D = G.dg, lv = BD.lv[Math.min(G.dfi, 2)]
    // 新版霸王：新節奏的時間軸（04:55 開場、05:00 終局王；G.pk 在 newGame 已經設好）。原版與 AI 版照舊是 05:55 開場、06:00 終局王
    G.t = LORD_T / (G.pk || 1) - 5; G.evIdx = D.events.findIndex((x) => x.t >= LORD_T); if (G.evIdx < 0) G.evIdx = D.events.length
    for (let i = 1; i < lv; i++) {
        const cs = rollChoices(); if (!cs.length) break
        let b = 0, bv = -1; for (let j = 0; j < cs.length; j++) { const v = (cs[j].q | 0) + Math.random() * 2.5; if (v > bv) { bv = v; b = j } }
        const ch = cs[b]; G.weapons[ch.k] = Math.min(MAXW, ch.lv + 1); if (!ch.lv) G.cd[ch.k] = 0.2; sgApply(ch); p.maxHp += SG_HP
    }
    p.lvl = lv; G.lvlQueue = 0
    for (let i = 0; i < 4; i++) { const bs = rollBuffs(), ch = bs[(Math.random() * bs.length) | 0]; if (ch && ch.kind === 'b') { G.buffs[ch.k] = ch.lv + 1; if (ch.k === 'b_hp') p.maxHp += 25 } }
    calcStats(); updateSlots(); p.hp = p.maxHp
    G.pending.push({ t: 0.2, fn: () => banner('🧪 BOSS 演習・' + BD_NAME[bdVer(G.bd)] + G.df.names.lord) })
}
// 演習時血條下面的一行說明（測試用：AI 的個性、情緒與這一步的理由）。只有演習才建立這個元素
function bdDbg(txt) {
    let el = $('#bdDbg'); if (!el) { if (!txt) return; el = document.createElement('div'); el.id = 'bdDbg'; el.style.cssText = 'margin-top:3px;font-size:11px;line-height:1.3;color:#e8dcb8;text-shadow:0 1px 2px #000,0 0 3px #000;pointer-events:none'; $('#bossbar').appendChild(el) }
    if (el.textContent !== txt) el.textContent = txt
}
function calcStats() {
    const s = G.st, g = G.gear || {} // g：出征時穿戴的裝備能力（見 gearTotal）
    const B = G.buffs || {} // 戰地寶箱的 BUFF（只在當局有效）
    const A = G.aw || AW0 // 高階強化覺醒（沒有 = 全部 0）
    const nfF = !G.tf && G.nf ? G.nf.F : null // 入體魂魄的爆擊與技能冷卻（傳奇變身期間不算；攻速、傷害、移動、減傷在各自的掛點用 afOf）
    // 傷害＝技能倍率（各技能原本的數字）×（攻擊力 ÷ ATK_REF）× 永久增益 × 戰場增益 × 暴擊與條件加成
    //   攻擊力＝職業基礎 CLS_ATK＋武器與手套的固定攻擊力（含強化）。永久增益與戰場增益分開相乘：BUFF 疊得再多，裝備之間的差距比例都不變
    s.atk = CLS_ATK + (g.atk || 0)
    const jmx = JOB_MASTERY[G.cls], jl = G.jobLv0 || 0 // 職業精通：隨 JOB 等級自動成長（不佔技能點）
    s.perm = 1 + ((g.dmg || 0) + A.dmg) / 100 + metaLv('might') * 0.05 + (jmx ? jmx[0] * jl : 0) // 永久：飾品的傷害 %、職業精通的傷害（法師奧術精通每級 +1%、弓手狩獵精通 +0.6%、武士武道精通 +0.5%）
    s.aspd = 1 + (jmx ? jmx[1] * jl : 0) + (G.ghost ? 0 : tfBonus().aspd) + (g.aspd || 0) / 100 // 攻擊速度（弓手每級 +0.4%、武士 +0.5%）：只加快普攻與必殺技的出手頻率，和技能冷卻（s.cd）是不同的屬性
    s.battle = 1 + (B.b_might || 0) * 0.12 // 戰場：戰神祝福（v1.11.0 起沒有共通被動卡；技能自己的傷害成長在各技能裡乘）
    s.might = (s.atk / ATK_REF) * s.perm * s.battle
    let wl = 0; for (const k in G.weapons) wl += G.weapons[k] | 0
    G.sgV = 1 + SG_DMG / 100 * Math.max(0, wl - 1) // 戰場歷練的技能傷害
    G.p.pl = 1 + SG_PL * wl // 技能強度：大招、迴旋斬、閃現、BUFF 觸發的成長只看「實際選了幾級技能」，不再隨經驗自動成長
    s.cd = Math.pow(0.93, B.b_haste || 0) * (1 - (g.cdr || 0) / 100) * (1 - A.cdr / 100) * (nfF ? 1 - nfF.cdr : 1)
    s.area = 1 + (g.area || 0) / 100 + (B.b_area || 0) * 0.1
    s.speed = 150 * (1 + SG_SPD / 100 * Math.max(0, wl - 1) + metaLv('speed') * 0.03 + ((g.spd || 0) + A.spd) / 100 + (B.b_speed || 0) * 0.08)
    s.magnet = 62 * (SG_MAG + (g.magnet || 0) / 100)
    s.regen = (g.regen || 0) + A.regen + SG_REGEN * Math.max(0, wl - 1)
    // 混合防禦：固定防禦（防具與強化為主，戰場卡片與 BUFF 合計最多 +7）先扣，百分比減傷（職業、裝備特殊能力，上限 50%）先乘；
    //   每一擊至少保留 15%（見 hurtPlayer），不會完全免傷
    s.armor = (g.def || 0) + (B.b_def || 0)
    s.dr = Math.min(0.5, ((g.dr || 0) + A.dr) / 100 + (CLS_DR[G.cls] || 0))
    s.crit = ((g.crit || 0) + A.crit) / 100 + (B.b_crit || 0) * 0.06 + (G.cls === 'swordsman' ? 0.1 : 0) + 0.02 * J('ap_eye') + (nfF ? nfF.crit : 0) // 武士天生暴擊 10%；弓手的鷹眼
    s.critd = 1.5 + ((g.critd || 0) + A.critd) / 100 + (B.b_crit || 0) * 0.15 + 0.06 * J('sp_edge')
    s.xp = (1 + metaLv('xp') * 0.06) * (1 + (g.xp || 0) / 100 + (B.b_xp || 0) * 0.12)
    s.greed = (1 + metaLv('greed') * 0.15) * (1 + (g.gold || 0) / 100) // 戰地寶箱不再有「貪婪之手」：單場隨機能力不直接改變永久金幣產出（裝備的金幣 % 是永久養成，照舊）
    s.boss = 1 + ((g.boss || 0) + A.boss) / 100 + (B.b_giant || 0) * 0.2 // 對精英與王
    s.burn = 1 + (g.burn || 0) / 100; s.chill = 1 + (g.chill || 0) / 100 // 對燃燒中／凍結・緩速的敵人
    s.thorn = g.thorn || 0; s.lifek = (g.lifek || 0) + A.lifek + (B.b_leech || 0) * 0.15; s.fury = 1 + ((g.fury || 0) + A.fury) / 100
}
// 單場戰鬥的升級需求（2026-12-07 第二次調整，Beta）：一條平滑的二次曲線 need(Lv) = 5 + 0.55×(Lv−1)²。
//   戰場成長要跟上 6 分鐘的副本節奏（機器人、符合門檻的騎士）：3 分鐘小王時 普通約 Lv19、困難約 Lv22、地獄約 Lv23～24；
//   6 分鐘終局王登場時 普通約 Lv30～32、困難約 Lv36～38、地獄約 Lv39～44，技能組合已大致成形；之後每級需求逐漸變多（Lv40 約 840、Lv50 約 1300），
//   王戰期間持續打怪每分鐘仍能升 1～3 級——裝備不足的玩家可以靠延長戰鬥累積技能與 BUFF 逆轉。沒有等級上限、不看裝備給經驗加成。
//   累積經驗：Lv20 約 1.2 千、Lv30 約 4.4 千、Lv40 約 1.06 萬、Lv50 約 2.1 萬（第一次 Beta 是 Lv30 9.4 千、Lv40 1.8 萬；v1.1.0 是 Lv30 1.6 萬、Lv40 4.2 萬）。
const xpNeed = (l) => Math.floor(5 + 0.55 * (l - 1) * (l - 1))
const CLS_ATK = 18, ATK_REF = 18 // 職業基礎攻擊力、傷害基準（沒有武器時傷害倍率 1.0）
const CLS_DR = { knight: 0.15, mage: 0.1, archer: 0.1, swordsman: 0.1 } // 職業天生的百分比減傷（騎士最耐打；法師靠奧術屏障補足低生命）
// 職業精通：[每 JOB 等級的永久傷害, 每 JOB 等級的攻擊速度, 名稱]。出征時依當下的 JOB 等級（G.jobLv0）計算，既有角色直接生效
const JOB_MASTERY = { mage: [0.01, 0, '奧術精通'], archer: [0.006, 0.004, '狩獵精通'], swordsman: [0.005, 0.005, '武道精通'] }
const masteryTxt = (cls, lv) => { const m = JOB_MASTERY[cls]; return m ? `傷害 +${fmtSt(+(m[0] * lv * 100).toFixed(1))}%` + (m[1] ? `、攻擊速度 +${fmtSt(+(m[1] * lv * 100).toFixed(1))}%` : '') : '' }

// ───────────────────────── spawning ─────────────────────────
function ringPos(dist) { const a = rnd(0, TAU); return [G.p.x + Math.cos(a) * dist, G.p.y + Math.sin(a) * dist * 0.75] }
const viewR = () => Math.hypot(W, H) / ZOOM / 2 + 60
function spawnEnemy(type, o = {}) {
    const d = ET[type], [x, y] = o.at || ringPos(viewR()), F = G.df
    const T0 = ph(G.t), tm = d.boss ? 1 : 1 + (T0 / 60) * 0.3
    const e = {
        k: 1, id: (G.eid = (G.eid + 1) & 65535), type, d, x, y, vx: 0, vy: 0, kx: 0, ky: 0, hp: d.hp * tm * F.hp, r: d.r, dmg: d.dmg * (1 + T0 / 600 * 0.5) * F.dmg, spd: d.spd * rnd(0.9, 1.1) * F.spd, xp: d.xp,
        dir: 0, at: rnd(0, 1), hurt: 0, slow: 0, freeze: 0, burn: 0, burnD: 0, burnAcc: 0, scale: d.sc || 1, elite: false, shootT: rnd(1, 2.5), atk: 0, fixed: null, lg: 0, lgT: 0, lgCd: rnd(0.8, 3.2), side: Math.random() < 0.5 ? -1 : 1
    }
    if (o.elite) { e.elite = true; e.ev = !!o.ev; if (G.stat) G.stat.el++; e.hp *= 9; e.scale = 1.45; e.r *= 1.4; e.xp *= 12; e.dmg *= 1.4 }
    if (o.vel) e.fixed = { vx: o.vel[0], vy: o.vel[1], life: 9 }
    e.maxHp = e.hp
    G.enemies.push(e); return e
}
function ring(type, n, dist) { for (let i = 0; i < n; i++) { const a = (i / n) * TAU; spawnEnemy(type, { at: [G.p.x + Math.cos(a) * dist, G.p.y + Math.sin(a) * dist * 0.8] }) } }
function stampede(type, n) {
    const a = rnd(0, TAU), R = viewR(), cx = Math.cos(a), cy = Math.sin(a)
    for (let i = 0; i < n; i++) {
        const off = rnd(-260, 260), back = rnd(0, 220)
        spawnEnemy(type, { at: [G.p.x - cx * (R + back) - cy * off, G.p.y - cy * (R + back) + cx * off], vel: [cx * 170, cy * 170] })
    }
}
function spawnBoss(tier) {
    const D = G.dg, type = (tier === 2 ? D.lord : D.king) || 'king', e = spawnEnemy(type)
    e.tier = tier; e.state = 'chase'; e.slamCd = 3; e.stT = 0; e.summoned = false
    if (tier === 2 && G.sgo && !G.sgo.b0) { let wl = 0; for (const k in G.weapons) wl += G.weapons[k] | 0; G.sgo.b0 = [Math.floor(G.t), Math.round(G.dmgDealt), G.p.lvl, wl] } // 營運觀察：終局王登場的時間、累積傷害、戰場等級、技能總級數
    if (e.d.ai === 'lich') { lichInit(e); if (G.gk) { lkInit(e); if (G.sgo) G.sgo.m = e.m } }
    else if (tier === 2) { e.hp = e.maxHp = LORD_HP * G.df.hp; e.scale = 1.3; e.r *= 1.3; e.dmg *= 1.4; if (type === 'king') { lordInit(e); if (G.gk) { gkInit(e); if (G.sgo) G.sgo.m = e.m } } }
    e.name = e.base = nm(tier === 2 ? 'lord' : 'king')
    if (tier === 2 && G.bd) { G.bd.t0 = G.t; G.bd.lv0 = G.p.lvl; G.bd.k0 = G.kills; let wl = 0; for (const k in G.weapons) wl += G.weapons[k] | 0; G.bd.wl0 = wl }
    bdDbg(tier === 2 && G.bd && BD.dbg ? (G.bd.ai ? '🧪 ' + BD_NAME[bdVer(G.bd)] + '・觀察中' : '🧪 原版（固定的招式流程）') : '') // 不是演習：清掉上一場演習留下的說明
    G.boss = e
    $('#bossname').textContent = e.name; $('#bossbar').classList.remove('hidden')
    playBgm('boss'); sfx('monster-landing', 1)
}
// 預警圈 → 時間到爆炸（只傷玩家）。預警圈與爆炸特效都走既有的觀戰事件，觀眾端看得到
//   o.c 圈的顏色（0 紅：會受傷　1 藍：安全區　2 綠：凋零）　o.spr 爆炸改用的特效（FXD key）、o.ss 特效大小　o.quiet 不震不響（成排的骨刺用）
//   o：形狀（k 1 扇形：a 方向、w 半角　k 2 直線：a 方向、len 長度、w 半寬　k 3 漩渦：len 中心爆發半徑、pt 開始牽引的時間）；不給就是圓
function tgAdd(x, y, R, life, c = 0, o = null) { const tg = { x, y, R, t: 0, life, c }; if (o) Object.assign(tg, o); G.telegraphs.push(tg); Q.emit('telegraph', tg); if (SPEC.on && SPEC.tg.length < 80) SPEC.tg.push(tg); return tg }
function hazard(x, y, R, life, dmg, o = {}) {
    tgAdd(x, y, R, life, o.c || 0, o.tg || null)
    G.pending.push({ t: life, fn: () => {
        if (o.spr) sprFx(o.spr, x, y, o.sl || 0.6, { s: o.ss || 1 }); else if (o.fxo) G.fx.push(Object.assign({ x, y, R, t: 0 }, o.fxo)); else G.fx.push({ type: 'quake', x, y, R, t: 0, life: 0.4 })
        if (o.ghost) tone(520, 0.35, 'sine', o.quiet ? 0.025 : 0.05, -380)
        if (!o.quiet) { sfx('monster-landing', 0.45, 0.12); G.shake = Math.max(G.shake, 5) }
        const p = G.p; if (!p.dead && Math.hypot(p.x - x, (p.y - y) / 0.7) < R) hurtPlayer(dmg, o.kind || 'slam')
    } })
}
function director(dt) {
    // 巫妖王在場時怪潮變稀：招式的預警圈與魂匣才看得清楚，手機也比較不吃力
    const calm = G.boss && G.boss.d.ai ? 0.35 : 1
    const D = G.dg, F = G.df, VT = vt(G.t), w = D.wave(VT), cap = Math.min(520, Math.min(380, 60 + ph(G.t) * 0.8) * F.n) * (calm < 1 ? 0.4 : 1)
    G.spawnAcc += w.rate * F.n * dt * calm
    while (G.spawnAcc >= 1) {
        G.spawnAcc -= 1
        if (G.enemies.length >= cap) continue
        let tot = 0; for (const m of w.mix) tot += m[1]
        let r = Math.random() * tot, type = w.mix[0][0]
        for (const m of w.mix) { if ((r -= m[1]) < 0) { type = m[0]; break } }
        spawnEnemy(type, F.elite && VT > ELITE_T0 && VT < LORD_T && Math.random() < F.elite * (G.pk ? PACE2.elite : 1) ? { elite: true } : undefined) // 隨機精英只在 0:54～6:00（終局王戰打多久都不會多出精英；伺服器 _elite_cap 用同一個區間 dg.es～dg.ee）
    }
    // 高難度：隕火不時砸在玩家附近（第一顆一定瞄準腳下），逼玩家走位
    if (F.rain && G.t > 45 && (G.hazT -= dt) <= 0) {
        // 王正在出有預警的招（紅色範圍、衝鋒路徑、死亡漩渦）時先不落：環境不和王的招式疊成躲不掉的組合，1.2 秒後再試
        if (G.vortex || G.telegraphs.some((t) => !t.env && !t.c && t.t < t.life)) G.hazT = 1.2
        else {
            G.hazT = F.rain * rnd(0.8, 1.2)
            const dmg = (10 + ph(G.t) / 60) * F.dmg, p = G.p
            if (D.id === 'crypt') { // 亡魂爆發
                const E = CRYPT_ENV, hell = F.after > 0, x0 = p.x + (hell ? 0 : (p.mvx || 0) * E.lead), y0 = p.y + (hell ? 0 : (p.mvy || 0) * E.lead), a0 = rnd(0, TAU)
                for (let i = 0; i < F.rainN; i++) {
                    let x = x0, y = y0
                    if (i && hell) { const a = a0 + (i / (F.rainN - 1)) * TAU; x = p.x + Math.cos(a) * E.ring; y = p.y + Math.sin(a) * E.ring * 0.7 }
                    else if (i) { const a = rnd(0, TAU), d = rnd(110, 220); x = p.x + Math.cos(a) * d; y = p.y + Math.sin(a) * d * 0.8 }
                    hazard(x, y, E.R, E.warn + i * E.step, dmg, { kind: 'env', tg: { k: 4, env: 1 }, fxo: { type: 'soulb', life: 0.8, g: hell ? 1 : 0, seed: (G.t * 7 + i) | 0 }, quiet: i > 0, ghost: 1 })
                }
            } else for (let i = 0; i < F.rainN; i++) { const a = rnd(0, TAU), d = i ? rnd(70, 250) : rnd(0, 30); hazard(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d * 0.8, 76, 1.15 + i * 0.14, dmg, { kind: 'env', tg: { env: 1 } }) }
        }
    }
    while (G.evIdx < D.events.length && VT >= D.events[G.evIdx].t) D.events[G.evIdx++].fn()
    if (G.endless && G.t >= G.eliteT) { G.eliteT += 45; banner('精銳來襲'); spawnEnemy(pick(D.elites || ['warrior']), { elite: true }); if (G.eliteT % 180 < 45) spawnBoss(2) }
}

// ───────────────────────── combat ─────────────────────────
function addNum(x, y, txt, c = '#fff', big = false) {
    if (G.nums.length > 90) G.nums.shift(); G.nums.push({ x: x + rnd(-8, 8), y, txt, c, t: 0, big })
    if (SPEC.on && SPEC.nums.length < 60) SPEC.nums.push([Math.round(x), Math.round(y), txt, Math.max(0, NUMC.indexOf(c)), big ? 1 : 0])
}
function hitEnemy(e, dmg, kx = 0, ky = 0, kb = 120, col = '') {
    if (e.hp <= 0) return
    const p = G.p
    if (e.shield) { if ((e.immT = (e.immT || 0) - 1) <= 0) { e.immT = 8; addNum(e.x, e.y - 60, '免疫', '#8fd0ff') } return } // 巫妖王儀式中：無敵
    if (e.vuln > 0) dmg *= 1.5 // 破綻：受到的傷害提高
    if (p.gold > 0) dmg *= 1 + G.goldB // 金身強化
    if (G.iceBrk && e.freeze > 0) dmg *= 1.25 // 冰封雙斬：凍結中的敵人更脆
    const jn = G.jn // 技能樹的易傷類節點
    if (jn.flame_a && e.burn > 0) dmg *= 1 + 0.03 * jn.flame_a
    if (jn.kice_b && (e.freeze > 0 || e.slow > 0)) dmg *= 1 + 0.04 * jn.kice_b
    if (jn.frost_b && (e.freeze > 0 || e.slow > 0)) dmg *= 1 + 0.04 * jn.frost_b // 冰裂（弓手）
    if (G.zenT > 0) dmg *= 1.3 // 明鏡止水（武士・見切滿級）
    if (G.cls === 'swordsman' && (e.vuln > 0 || e.stun > 0)) dmg *= 1.25 // 破綻（武士）：虛弱／暈眩中的敵人
    if (e.corr > 0) dmg *= 1.15 // 腐蝕（劇毒瘴氣奧義／腐朽之觸）
    const st = G.st // 裝備與 BUFF 的條件傷害
    if (e.elite || e.d.boss) { dmg *= st.boss; if (G.aw && G.aw.brk) { if (e.awB > G.t) dmg *= 1 + G.aw.brk; e.awB = G.t + 6 } } // 破甲之握（+15 手部）
    if (e.burn > 0) dmg *= st.burn
    if (e.freeze > 0 || e.slow > 0) dmg *= st.chill
    dmg *= G.dmgX
    const cr = st.crit + (G.focC || 0) + (p.gold > 0 ? G.goldCrit || 0 : 0), crit = G.sureCrit || (cr > 0 && Math.random() < cr) // 暴擊：傷害 ×1.5（裝備的暴擊傷害再往上加）；focC：弓手專注帶來的暴擊率
    dmg = Math.max(1, Math.round(dmg * st.might * rnd(0.9, 1.1) * (crit ? st.critd : 1)))
    if (G.raid) { RAID.hit(e, dmg, crit, col); return } // 多人團本：傷害交給主控端結算
    if (e.m) { if (e.gd) dmg = gkGuardHit(e, dmg); else if (e.bar) dmg = lkWardHit(e, dmg); e.m.dmT += dmg } // 霸王（新版）：格擋中正面的傷害降低；m.dmT＝牠感覺到的累積傷害
    e.hp -= dmg; e.hurt = 0.14; G.dmgDealt += dmg
    if (G.buffs.b_exec && e.hp > 0 && !e.d.boss && !e.elite && !e.d.still && e.hp < e.maxHp * (0.08 + 0.04 * G.buffs.b_exec)) { e.hp = 0; addNum(e.x, e.y - 44 * e.scale, '處決', '#e0e0e0') } // 處決
    if (G.gfx.bolt || G.gfx.curse) gearProc(e)
    if (e.ph === 1 && !e.ritual && e.hp < e.maxHp * 0.6) e.hp = e.maxHp * 0.6 - 1 // 巫妖王：只有 60% 的魂匣儀式一定會出現（打碎魂匣才有虛弱的輸出時機）；之後的階段不鎖血，火力夠就能直接跨過
    addNum(e.x, e.y - 30 * e.scale, crit ? dmg + '!' : dmg, crit ? '#ffd04a' : col || (dmg >= 40 ? '#ffd04a' : '#fff'), crit || dmg >= 40)
    if (!e.d.boss && !e.d.still && kb) { const l = Math.hypot(kx, ky) || 1, f = e.elite ? 0.3 : 1; e.kx += (kx / l) * kb * f; e.ky += (ky / l) * kb * f }
    sfx('hit', 0.35, 0.07)
    if (e.hp <= 0) killEnemy(e)
}
function killEnemy(e) {
    G.kills++
    if (G.jkc && !e.sum) G.jkc[e.d.boss ? (e.tier === 2 ? 'lord' : 'king') : e.elite ? 'elite' : 'mob']++ // JOB 經驗用：依種類記擊殺數（國王號令叫來的部下 sum 不算：不能靠拖王刷永久資源）
    if (SPEC.on && SPEC.dead.length < 120) SPEC.dead.push(e)
    gearKill(e)
    if (G.cls === 'mage') { if (G.ovT <= 0 && (G.ovC += G.st.fury) >= G.ovNeed) { G.ovC = 0; G.pending.push({ t: 0, fn: overload }) } }
    else { addFury(1); addGauge(1); const p = G.p; if (G.goldHeal && p.gold > 0 && !p.dead) p.hp = Math.min(p.maxHp, p.hp + 0.5) } // 金身（滿級）期間擊殺回復生命
    if (e.d.spr) G.corpses.push({ k: 2, spr: e.d.spr, dir: e.dir, x: e.x, y: e.y, t: 0, scale: e.scale, L: e.d.ai ? 2.2 : 0.9 })
    if (e.type === 'phyl') phylBroken(e)
    if (G.jn.kice_x && e.freeze > 0 && (G.shN | 0) < 6) { // 冰爆：凍結中的敵人死亡時碎裂（同時最多 6 個，避免連鎖爆炸拖慢畫面）
        const x = e.x, y = e.y; G.shN = (G.shN | 0) + 1
        G.pending.push({ t: 0.08, fn: () => { G.shN--; sprFx('crystal', x, y + 6, 0.7, { s: 1.9, f1: 30 }); G.fx.push({ type: 'ring', x, y: y - 8, R: 78 * G.st.area, t: 0, life: 0.3, s: 1, g: 2 }); aoe(x, y, 78 * G.st.area, 14 + G.p.pl * 1.5, 120); tone(1700, 0.12, 'triangle', 0.04, -1000) } })
    }
    const v = Math.round(e.xp)
    G.gems.push(dropFree({ x: e.x, y: e.y, v, pull: false, s: 0 })); const S = G.stat; if (S) S.xpD += v // S：本場統計（菁英、寶箱、卷軸、拾取效率），結算畫面與測試工具用
    if (G.gems.length > 450) { const g = G.gems.shift(); G.gems[(Math.random() * G.gems.length) | 0].v += g.v }
    const r = Math.random(), F = G.df, ps = 0.0002 * (F.sup ?? 1) // 吸收之卷：稀有道具，每場約 1 張（高難度怪多，sup 把每隻的機率調低，整場產量和普通差不多）。戰場上不掉立即補血道具，回復靠治癒藥水
    if (e.d.boss || e.elite) {
        const lordWin = G.gearOn && e.d.boss && e.tier === 2 && !G.won && !G.bd // 終局王：掉討伐寶箱（轉盤），不掉一般寶箱
        if (S && e.elite) S.ek++
        if (!lordWin && (e.d.boss || e.ev || Math.random() < (F.ech ?? 1))) { dropAdd({ type: 'chest', x: e.x, y: e.y, t: 0 }); if (S) S.ch++ } // 戰地寶箱（只在這場有效的 BUFF，不是資產，伺服器不經手）：王與固定事件的精英（1:30、4:30 精英部隊，ev）必掉；混在怪群的隨機精英依難度的機率（ech）掉
        for (let i = 0; i < (e.d.boss ? 10 : 3); i++) dropAdd({ type: 'coin', x: e.x + rnd(-50, 50), y: e.y + rnd(-40, 40), t: 0, v: 5 * F.coin })
        if (S) S.cD += (e.d.boss ? 10 : 3) * 5 * F.coin
        if (G.gearOn) lootDrop(e) // 裝備與強化石：伺服器（帳號）或本機（訪客）擲骰
        else if (G.enh) { const d = Math.min(G.dfi, 2), n = e.d.boss ? STONE_BOSS[d] : Math.random() < STONE_ELITE[d] ? 1 : 0; for (let i = 0; i < n; i++) dropAdd({ type: 'stone', x: e.x + rnd(-36, 36), y: e.y + rnd(-30, 30), t: 0 }) } // 強化石
    } else if (e.sum) { /* 國王號令的部下：只給戰場經驗，不掉金幣與卷軸 */ }
    else if (r < ps) { dropAdd({ type: 'scroll', x: e.x, y: e.y, t: 0 }); if (S) S.scD++ }
    else if (r < ps + 0.042 * F.cdrop) { const cv = F.cv || [1, 1], cv1 = cv[0] + ((Math.random() * (cv[1] - cv[0] + 1)) | 0); dropAdd({ type: 'coin', x: e.x, y: e.y, t: 0, v: cv1, n: 1 }); if (S) S.cD += cv1 } // 每枚價值隨機（掉落數量與頻率不變）
    if (e.d.boss) {
        sfx('monster-death', 1, 0); G.shake = 14
        if (e.d.ai === 'lich') lichDeath(e)
        if (e.lord) for (const t of G.telegraphs) if (t.own === e.id) t.life = t.t
        if (e.m) gkSay(e, e.m, 'dead', 3)
        if (G.bd && e.tier === 2) { G.bd.t1 = G.t; G.bd.m = e.m; G.pending.push({ t: 2.4, fn: () => { if (!G.over) voidOver(true) } }) } // BOSS 演習：霸王倒下就結束（沒有討伐寶箱）
        if (e.tier === 2 && G.sgo && G.sgo.b0 && !G.sgo.b1) G.sgo.b1 = [Math.floor(G.t), Math.round(G.dmgDealt)]
        if (G.gearOn && e.tier === 2 && !G.won && !G.bd) { G.won = true; winStart(e) } // 清場、討伐寶箱、60 秒後結算
        G.boss = null; $('#bossbar').classList.add('hidden')
        for (const o of G.enemies) if (o.d.boss && o !== e && o.hp > 0) { G.boss = o; $('#bossbar').classList.remove('hidden') }
        if (!G.boss) playBgm('battle')
        if (e.tier === 1) G.mk[0] = 1
        if (e.tier === 2 && !G.won) { G.won = true; G.pending.push({ t: 2.2, fn: victory }) }
    } else if (e.elite) sfx('monster-death', 0.6, 0.3)
}
// kind：'touch' 怪物碰觸、'shot' 箭矢、'slam' 王的重擊／隕火（迴旋斬只減免碰觸傷害）
// 傷害分類（kind）：各自有自己的受擊保護，互不抵銷
//   'touch' 碰撞／'shot' 一般彈幕／''：一般傷害，受一般受擊保護 p.inv（難度 0.6／0.5／0.43 秒）擋下，命中後重新計時
//   'slam'：BOSS 有預警、獨立判定的高威脅技能，不看 p.inv；BOSS 重擊之間另有 p.binv（DMG_GUARD.boss 秒）
//   'env'：地圖環境紅圈（隕火、墓頂崩落、亡魂爆發），不看 p.inv／p.binv；環境之間另有 p.einv（同一波重疊的圈不連中）
//   'dot'：持續傷害（凋零瘴氣），用自己的間隔，不看也不觸發任何受擊保護
//   真正的無敵 p.god（護盾、見切、聖盾／魂盾、復活、關閉選卡視窗）與翻滾／閃現／瞬步 p.dashT 擋下所有種類
const DMG_GUARD = { boss: 0.6, env: 0.3 }
function hurtPlayer(dmg, kind = '') {
    const p = G.p
    if (p.god > 0 || p.dashT > 0 || p.dead || G.endT > 0) return
    if (kind === 'slam' ? p.binv > 0 : kind === 'env' ? p.einv > 0 : kind === 'dot' ? false : p.inv > 0) return
    if (gearBlock(p)) return // 聖盾（BUFF）／魂盾（裝備）
    if (G.parryN > 0 && G.weapons.parry && parryOK(dmg, kind)) { parryCounter(); return } // 見切（武士）：擋下有威脅的攻擊並反擊
    if (p.shield) { // 魔力護盾：擋下這一擊並震開周圍敵人
        p.shield = false; p.shCd = 12 - 0.8 * J('mp_shield'); p.god = 0.9; G.shake = Math.max(G.shake, 4)
        sprFx('shock', p.x, p.y - 28, 0.5, { s: 1.1, f1: 12 }); addNum(p.x, p.y - 60, '護盾', '#8fd0ff', true)
        aoe(p.x, p.y, 110, 8 + G.p.pl, 320); tone(1500, 0.25, 'triangle', 0.09, -1100); tone(300, 0.2, 'sine', 0.08, 300)
        return
    }
    if (G.demo) return // 選角畫面的示範：不會受傷
    Q.emit('hurt')
    if (kind === 'touch' && G.cls === 'swordsman' && G.ovT > 0) dmg *= 0.4 // 千刃亂舞：碰觸傷害 -60%
    if (kind === 'touch' && G.cls === 'knight' && G.ovT > 0) dmg *= G.jn.kp_iron ? 0.2 : 0.4 // 迴旋斬：碰觸傷害 -60%（鋼鐵旋風：-80%）
    if (p.bub > 0) dmg *= 1 - G.bubDR // 保護罩：所有傷害按比例減免
    if (p.gold > 0 && G.jn.gold_b) dmg *= 1 - 0.08 * G.jn.gold_b // 黃金壁壘
    if (G.tf || G.nf) dmg *= 1 - afOf(G).F.dr // 變身
    if (G.aw) dmg = awHurt(dmg, kind) // 高階強化覺醒
    const raw = dmg * (1 - (G.st.dr || 0)); dmg = Math.max(1, Math.round(Math.max(raw * 0.15, raw - G.st.armor))) // 混合防禦（見 calcStats）
    if (G.aw && G.aw.guard) dmg = awWall(p, dmg)
    if (p.bub > 0 && G.jn.guard_a) { // 荊棘護盾：反震
        G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 100, t: 0, life: 0.3, s: 1, g: 2 }); aoe(p.x, p.y, 100 * G.st.area, 8 * G.jn.guard_a + p.pl, 220)
    }
    if (dmg >= p.hp && G.jn.guard_x && G.weapons.guard && !G.undying) { // 不屈：每場一次，擋下致命傷
        G.undying = 1; p.hp = Math.max(p.hp, Math.round(p.maxHp * 0.3)); p.bub = Math.max(p.bub, 5); p.god = 1.5; G.shake = Math.max(G.shake, 10)
        banner('不屈'); addNum(p.x, p.y - 60, '不屈', '#ffd04a', true); sprFx('holy', p.x, p.y, 1.0, { s: 0.9, fol: 1 }); aoe(p.x, p.y, 150 * G.st.area, 20 + p.pl * 2, 340)
        tone(300, 0.4, 'sine', 0.1, 600); tone(880, 0.5, 'triangle', 0.08, 440, 0.1)
        return
    }
    gearHurt(p, kind)
    if (dmg >= p.hp && gearCheat(p)) return // 君王不死（裝備）／不死鳥之羽（BUFF）
    if (dmg >= p.hp && (lgGo(true) || awTry())) return // GM 指定的「下一次絕境」優先； 絕境覺醒：其他保命手段都用完、這一擊真的會倒下時才輪到它
    p.hp -= dmg
    if (G.stat && (kind === 'slam' || kind === 'env' || kind === 'dot')) { const S = G.stat; S[kind + 'N'] = (S[kind + 'N'] | 0) + 1; S[kind + 'D'] = (S[kind + 'D'] | 0) + dmg } // 開發統計（模擬用；不上傳）
    if (kind === 'slam') { p.binv = DMG_GUARD.boss; p.inv = Math.max(p.inv, 0.6 / G.df.aspd) } // 重擊後短暫不吃小怪的碰撞（大傷害可以蓋過小傷害，反過來不行）
    else if (kind === 'env') p.einv = DMG_GUARD.env
    else if (kind !== 'dot') p.inv = 0.6 / G.df.aspd
    G.shake = Math.max(G.shake, kind === 'dot' ? 2 : 6); if (kind !== 'dot') { addFury(3); addGauge(2) }
    addNum(p.x, p.y - 60, '-' + dmg, '#ff5a5a', true)
    sfx('hurt-man', 0.6, 0.1)
    const f = $('#hitflash'); f.style.transition = 'none'; f.style.opacity = 1; requestAnimationFrame(() => { f.style.transition = 'opacity .35s'; f.style.opacity = 0 })
    if (p.hp <= 0) { p.hp = 0; p.dead = 0.0001; sfx('death-man', 0.9, 0); if (!G.raid) playBgm(null) } // 團本：倒地等待隊友救援，音樂不停
}
// 見切只應對有威脅的攻擊：王的重擊、環境攻擊，或扣掉防禦後仍超過最大生命 15% 的一擊。持續傷害與小傷害不消耗架式（照常受傷）
function parryOK(dmg, kind) {
    if (kind === 'dot') return false
    if (kind === 'slam' || kind === 'env') return true
    const raw = dmg * (1 - (G.st.dr || 0))
    return Math.max(raw * 0.15, raw - G.st.armor) >= G.p.maxHp * 0.15
}
function nearestEnemy(x, y, maxD = 1e9, skip = null) {
    let best = null, bd = maxD * maxD
    for (const e of G.enemies) { if (e.hp <= 0 || (skip && skip.has(e))) continue; const d = (e.x - x) ** 2 + (e.y - y) ** 2; if (d < bd) { bd = d; best = e } }
    return best
}

// ── 法師
function sprFx(key, x, y, life, o) { const f = Object.assign({ type: 'spr', key, x, y, t: 0, life, s: 1, f0: 0, f1: FXD[key][3] - 1 }, o); G.fx.push(f); return f }
function aoe(x, y, R, dmg, kb = 80, fn = null) {
    for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - x, dy = e.y - y
        if (dx * dx + dy * dy < (R + e.r) ** 2) { if (fn) fn(e); hitEnemy(e, dmg, dx, dy, kb) }
    }
}
const inView = () => { const p = G.p; return G.enemies.filter((e) => e.hp > 0 && Math.abs(e.x - p.x) < 440 && Math.abs(e.y - p.y) < 300) }
function overload() {
    const p = G.p; if (p.dead) return
    G.ovN++; G.ovNeed = Math.round(OV_X * Math.min(200, 40 + G.ovN * 25) * (J('mp_surge') ? 0.75 : 1)); G.ovT = G.ovDur; G.ovBolt = 0.3
    banner('魔力過載'); G.shake = Math.max(G.shake, 8)
    sprFx('holy', p.x, p.y, 1.3, { s: 1.25, fol: 1 })
    aoe(p.x, p.y, 190 * G.st.area, 40 + p.pl * 3, 300)
    tone(220, 0.5, 'sawtooth', 0.08, 660); tone(880, 0.6, 'sine', 0.09, 880, 0.1)
}
function updateMage(dt) {
    const p = G.p
    if (!p.shield) { p.shCd -= dt; if (p.shCd <= 0) { p.shield = true; tone(660, 0.18, 'sine', 0.06, 500) } }
    if (G.ovT > 0) {
        G.ovT -= dt; G.ovBolt -= dt
        if (G.ovBolt <= 0) {
            G.ovBolt = 0.4
            const pool = inView()
            if (pool.length) {
                const t = pick(pool), x = t.x, y = t.y
                sprFx('lightning', x, y, 0.4, { s: 1.5 }); aoe(x, y, 56 * G.st.area, (16 + p.pl * 1.5) * (J('mp_surge') ? 1.5 : 1), 60)
                tone(900, 0.07, 'square', 0.03, -700)
            }
        }
    }
}
function mageWeapons(dt) {
    const p = G.p, Wp = G.weapons, cd = G.cd, st = G.st, cdm = st.cd * (G.ovT > 0 ? 0.6 : 1) * (1 - 0.02 * J('mp_cd'))
    const cast = (ang) => { p.atkT = 0.3; p.atkDir = dirOf(Math.cos(ang), Math.sin(ang)) }
    // 奧術飛彈
    let lv = Wp.orb, g = gwOf('orb')
    if (lv && cd.orb <= 0) {
        cd.orb = 0.95 * gC(g) * cdm
        const n = 1 + g.n, dmg = 10 * gD(g) * (1 + 0.08 * J('mp_orb')) * awBa(), R = 42 * gAr(g), x2 = g.sig
        const used = new Set(); let t0 = null, a0 = p.fa
        for (let i = 0; i < n; i++) {
            const tgt = nearestEnemy(p.x, p.y, 520, used); let a
            if (tgt) { used.add(tgt); a = Math.atan2(tgt.y - 14 - (p.y - 30), tgt.x - p.x) + (i ? rnd(-0.25, 0.25) : 0) } else a = p.fa + (i - (n - 1) / 2) * 0.3
            if (!i && tgt) { cast(a); t0 = tgt; a0 = a }
            G.shots.push({ type: 'orb', x: p.x, y: p.y - 30, vx: Math.cos(a) * 430, vy: Math.sin(a) * 430, r: 10, dmg, R, pierce: 0, life: 1.4, hit: new Set(), t: 0, tgt, x2 })
        }
        if (g.gx && (G.orbN = (G.orbN | 0) + 1) % 4 === 0) for (let i = 0; i < 8; i++) { const a = p.fa + (i / 8) * TAU; G.shots.push({ type: 'orb', x: p.x, y: p.y - 30, vx: Math.cos(a) * 380, vy: Math.sin(a) * 380, r: 10, dmg: dmg * 0.7, R, pierce: 0, life: 0.9, hit: new Set(), t: 0, tgt: null, x2 }) } // 奧術洪流
        tone(520, 0.12, 'sine', 0.05, 380); awBasic(t0, a0)
    }
    // 連鎖閃電
    lv = Wp.chain; g = gwOf('chain')
    if (lv && cd.chain <= 0) {
        const first = nearestEnemy(p.x, p.y, 360)
        if (!first) cd.chain = 0.3
        else {
            cd.chain = 2.1 * gC(g) * cdm
            const jumps = Math.min(16, 4 + g.j + J('chain_a')), dmg = 15 * gD(g) * jm('chain'), par = g.s
            const used = new Set(); let lx = 0, ly = 0
            // 一道閃電：從 from 出發，在最多 n 個敵人之間跳躍（k：傷害倍率）
            const bolt = (cur, n, k, from) => {
                const pts = [from]
                for (let j = 0; j < n && cur; j++) {
                    const x = cur.x, y = cur.y
                    used.add(cur); pts.push([x, y - 16 * cur.scale]); if (k === 1) { lx = x; ly = y }
                    if (par && !cur.d.boss) cur.freeze = Math.max(cur.freeze, par)
                    sprFx('shock', x, y - 16 * cur.scale, 0.3, { s: 0.55, f1: 8 })
                    hitEnemy(cur, (j || k < 1 ? dmg : dmg * (1 + 0.2 * J('chain_b'))) * k, 0, 0, 0)
                    cur = nearestEnemy(x, y, 210, used)
                }
                G.fx.push({ type: 'chain', pts, t: 0, life: 0.3 })
            }
            const fx0 = first.x, fy0 = first.y - 16 * first.scale
            bolt(first, jumps, 1, [p.x, p.y - 34])
            if (g.sig) { const c2 = nearestEnemy(fx0, fy0, 240, used); if (c2) bolt(c2, Math.ceil(jumps / 2), 0.7, [fx0, fy0]) } // 分岔閃電
            if (J('chain_x')) G.pending.push({ t: 0.12, fn: () => { sprFx('lightning', lx, ly, 0.4, { s: 1.6 }); aoe(lx, ly, 62 * st.area, dmg * 0.8, 60); tone(900, 0.07, 'square', 0.03, -700) } }) // 雷殛
            if (g.gx) { const list = [...used]; G.pending.push({ t: 0.5, fn: () => { let n = 0; for (const e of list) { if (e.hp <= 0) continue; if (n++ < 10) sprFx('shock', e.x, e.y - 16 * e.scale, 0.3, { s: 0.7, f1: 8 }); hitEnemy(e, dmg * 0.4, 0, 0, 0) } if (n) tone(1100, 0.08, 'square', 0.03, -800) } }) } // 雷暴
            tone(1100, 0.1, 'square', 0.04, -800); tone(180, 0.18, 'sawtooth', 0.05, -60)
        }
    }
    // 烈焰爆破
    lv = Wp.meteor
    if (lv && cd.meteor <= 0) {
        const pool = inView()
        if (!pool.length) cd.meteor = 0.3
        else {
            g = gwOf('meteor')
            cd.meteor = 3.3 * gC(g) * cdm * (1 - 0.07 * J('meteor_a'))
            const n = 1 + g.n, dmg = 30 * gD(g) * jm('meteor'), R0 = 80 * gAr(g) * (1 + 0.1 * J('meteor_b')), emb = J('meteor_x'), bd = g.s, eb = 4 + lv * 0.6
            let extra = g.gx ? 2 : 0
            // 一個魔法陣：片刻後引爆（big：隕星——巨型魔法陣）
            const drop = (x, y, t, big) => {
                const R = R0 * (big ? 1.5 : 1), d = dmg * (big ? 1.6 : 1)
                sprFx('sigil', x, y, 0.7, { s: R / 58, loop: 12, g: 1 })
                G.pending.push({ t, fn: () => {
                    const k0 = G.kills
                    sprFx('blast', x, y, 1.5, { s: R / 72, f1: 27 }); aoe(x, y, R, d, 150, bd ? (e) => ignite(e, bd, 3) : null); G.shake = Math.max(G.shake, big ? 6 : 4); tone(90, 0.35, 'sawtooth', 0.1, -50); sfx('monster-landing', 0.35, 0.15)
                    if (emb) G.fx.push({ type: 'fire', x, y, R: R * 0.8, t: 0, life: 3, dmg: eb, burnD: eb, tick: 0.5 }) // 餘燼：留下火海
                    if (extra > 0 && G.kills > k0 && !p.dead) { const pl = inView(); if (pl.length) { extra--; const t2 = pick(pl); drop(t2.x, t2.y, 0.55, false) } } // 連環隕落
                } })
            }
            for (let i = 0; i < n; i++) { const t = pick(pool); drop(t.x + rnd(-12, 12), t.y + rnd(-8, 8), 0.65 + i * 0.12, !i && !!g.sig) }
        }
    }
    // 冰晶地刺
    lv = Wp.ice; g = gwOf('ice')
    if (lv && cd.ice <= 0) {
        cd.ice = 2.6 * gC(g) * cdm
        const tgt = nearestEnemy(p.x, p.y, 380), ang = tgt ? Math.atan2(tgt.y - p.y, tgt.x - p.x) : p.fa
        const ar = gAr(g), n = Math.min(14, 5 + g.n + J('ice_b')), dmg = 12 * gD(g) * jm('ice'), frz = g.s + 0.25 * J('ice_a'), ox = p.x, oy = p.y, hr = 34 * ar * (1 + 0.08 * J('ice_b')), gx = g.gx
        const line = (a) => {
            const seen = new Set(), ca = Math.cos(a), sa = Math.sin(a)
            for (let i = 0; i < n; i++) {
                const x = ox + ca * (44 + i * 40), y = oy + sa * (44 + i * 40) * 0.85
                G.pending.push({ t: i * 0.045, fn: () => {
                    sprFx('crystal', x, y + 6, 1.1, { s: 1.5 * Math.sqrt(ar), f1: 30 })
                    for (const e of G.enemies) {
                        if (e.hp <= 0 || seen.has(e)) continue
                        const dx = e.x - x, dy = e.y - y
                        if (dx * dx + dy * dy < (hr + e.r) ** 2) { seen.add(e); e.slow = Math.max(e.slow, 2.5); if (frz && !e.d.boss) e.freeze = Math.max(e.freeze, frz); hitEnemy(e, dmg, ca, sa, 70) }
                    }
                } })
            }
            if (gx) { // 冰河爆裂：盡頭的冰環
                const ex = ox + ca * (44 + n * 40), ey = oy + sa * (44 + n * 40) * 0.85, R = 92 * ar
                G.pending.push({ t: n * 0.045 + 0.06, fn: () => {
                    for (let i = 0; i < 3; i++) sprFx('crystal', ex + Math.cos(i * 2.1) * R * 0.4, ey + 6 + Math.sin(i * 2.1) * R * 0.28, 0.9, { s: 1.7, f1: 30 })
                    G.fx.push({ type: 'ring', x: ex, y: ey - 4, R, t: 0, life: 0.32, s: 1, g: 2 })
                    aoe(ex, ey, R, dmg * 1.5, 120, (e) => { e.slow = Math.max(e.slow, 2.5); if (!e.d.boss) e.freeze = Math.max(e.freeze, 1.2) })
                } })
            }
        }
        line(ang); if (g.sig) line(ang + Math.PI)
        if (J('ice_x')) { line(ang + Math.PI / 2); line(ang - Math.PI / 2) } // 十字冰棘
        tone(1600, 0.25, 'triangle', 0.05, -900)
    }
    // 劇毒瘴氣
    lv = Wp.poison
    if (lv && cd.poison <= 0) {
        const pool = inView()
        if (!pool.length) cd.poison = 0.3
        else {
            g = gwOf('poison')
            cd.poison = 4.6 * gC(g) * cdm
            const pb = J('poison_b'), n = 1 + g.n, dmg = 4 * gD(g) * jm('poison') * (1 + 0.2 * J('poison_a')), R = 72 * gAr(g) * (1 + 0.08 * pb)
            const chase = g.gx ? (f, dt) => { const e = nearestEnemy(f.x, f.y, f.R * 2.4); if (e) { const dx = e.x - f.x, dy = e.y - f.y, d = Math.hypot(dx, dy) || 1, v = Math.min(d, 42 * dt); f.x += (dx / d) * v; f.y += (dy / d) * v } } : null // 活體瘴氣
            for (let i = 0; i < n; i++) { const t = pick(pool); G.fx.push({ type: 'cloud', x: t.x, y: t.y, R, dmg, slow: !!g.sig, ramp: !!g.sig, corr: !!J('poison_x'), t: 0, life: 3.9 * (1 + g.t / 100) * (1 + 0.15 * pb), tick: 0.3, up: chase }) }
            tone(160, 0.5, 'sine', 0.06, 60)
        }
    }
    // 毀滅光束
    lv = Wp.laser
    if (lv && cd.laser <= 0) {
        const tgt = nearestEnemy(p.x, p.y, 460)
        if (!tgt) cd.laser = 0.3
        else {
            g = gwOf('laser')
            cd.laser = 3.6 * gC(g) * cdm
            const lb = J('laser_b'), la = (1 + 0.15 * J('laser_a')) * gE(g), lx = J('laser_x'), ar = gAr(g), ib = 5 + lv * 0.6
            const dmg = 26 * gD(g) * jm('laser'), len = Math.min(900, 320 * ar * (1 + 0.05 * lb)), wid = 20 * ar * (1 + 0.2 * lb)
            const x0 = p.x, y0 = p.y - 30, ang = Math.atan2(tgt.y - 14 - y0, tgt.x - x0)
            const fire = (a, k = 1) => {
                const ca = Math.cos(a), sa = Math.sin(a)
                G.fx.push({ type: 'laser', x: x0, y: y0, a, len, wid: k < 1 ? wid * 0.7 : wid, t: 0, life: 0.55 })
                for (const e of G.enemies) {
                    if (e.hp <= 0) continue
                    const dx = e.x - x0, dy = e.y - 14 * e.scale - y0, al = dx * ca + dy * sa
                    if (al > -e.r && al < len + e.r && Math.abs(dy * ca - dx * sa) < wid + e.r) { if (lx) ignite(e, ib, 3); hitEnemy(e, (e.elite || e.d.boss ? dmg * la : dmg) * k, ca, sa, 130) }
                }
            }
            fire(ang); if (g.sig) fire(ang + Math.PI)
            if (g.gx) { fire(ang + 0.42, 0.6); fire(ang - 0.42, 0.6) } // 稜鏡折射
            cast(ang); G.shake = Math.max(G.shake, 3); tone(1300, 0.35, 'sawtooth', 0.06, -900); tone(2200, 0.2, 'sine', 0.04, -600)
        }
    }
    // 虛空黑洞
    lv = Wp.hole
    if (lv && cd.hole <= 0) {
        const pool = inView()
        if (!pool.length) cd.hole = 0.3
        else {
            g = gwOf('hole')
            cd.hole = 9 * gC(g) * cdm
            const ha = J('hole_a'), hx = J('hole_x')
            const R = 125 * gAr(g) * (1 + 0.08 * ha), dmg = 6 * gD(g) * jm('hole') * (1 + 0.25 * J('hole_b')), dur = 2.4 * (1 + g.t / 100)
            const mk = (t, k) => G.fx.push({ type: 'hole', x: t.x, y: t.y, R: R * k, dmg, dur, t: 0, life: dur + 1, tick: 0.3, burst: g.sig || hx ? (g.sig && hx ? 2 : 1) : 0, pull: 1 + 0.3 * ha, done: false })
            mk(pick(pool), 1); if (g.gx) mk(pick(pool), 0.7) // 雙星
            tone(70, 1.2, 'sine', 0.12, 40)
        }
    }
}
// ── 騎士
const spark = (e) => G.fx.push({ type: 'puff', x: e.x, y: e.y - 16 * e.scale, t: 0, life: 0.16, c: '#dff2ff' })
const ignite = (e, d, t) => { e.burn = Math.max(e.burn, t); e.burnD = Math.max(e.burnD, d) }
// 鬥氣：擊殺 +1、聖堂之劍每次斬中 +1、受傷 +3；集滿自動施放迴旋斬（迴旋期間不累積）
// OV_X：迴旋斬與魔力過載的觸發門檻倍率（兩職業共用）
const OV_X = 3
function addFury(n) {
    if (G.cls !== 'knight' || G.ovT > 0 || G.fury || G.p.dead) return
    G.ovC += n * (1 + 0.06 * J('kp_fury')) * (G.p.gold > 0 && J('gold_x') ? 2 : 1) * G.st.fury // 戰意／鬥神／裝備
    if (G.ovC >= G.ovNeed) { G.ovC = G.ovNeed; G.fury = 1; G.pending.push({ t: 0, fn: whirl }) }
}
// 迴旋斬：SPIN_DUR 秒內持續旋轉攻擊、把怪物吸到身邊（範圍跟著角色走），可自由移動；碰觸傷害 -60%（見 hurtPlayer）
function whirl() {
    const p = G.p; G.fury = 0; G.ovC = 0; if (p.dead) return
    G.ovN++; G.ovNeed = OV_X * Math.min(120, 30 + G.ovN * 12); G.ovT = G.spinDur; G.ovBolt = 0.3; G.spinA = 0
    G.spinR = 125 * G.st.area; G.spinPR = 300 * G.st.area * (J('kp_storm') ? 1.2 : 1); p.skT = 0
    banner('迴旋斬'); G.shake = Math.max(G.shake, 8)
    G.fx.push({ type: 'ring', x: p.x, y: p.y, R: G.spinPR, t: 0, life: 0.5, s: -1, g: 0, fol: 1 })
    sfx('heavy-slash', 0.9, 0); tone(140, 0.5, 'sawtooth', 0.08, 300)
}
function slash(ang, k = 1) {
    const p = G.p, g = gwOf('sword'), R = 102 * gAr(g), arc = g.sig ? TAU : 2.5, dmg = 16 * gD(g) * k * (1 + 0.08 * J('kp_sword')) * awBa(), hell = G.flameT > 0
    G.fx.push({ type: 'slash', x: p.x, y: p.y - 22, a: ang, R, arc, t: 0, life: 0.22 })
    let n = 0
    for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - p.x, dy = e.y - 14 - (p.y - 22), d = Math.hypot(dx, dy)
        if (d > R + e.r) continue
        if (arc < TAU && d > 26 && Math.abs(angDiff(Math.atan2(dy, dx), ang)) > arc / 2) continue
        if (hell) ignite(e, G.flameBd, 3) // 煉獄劍
        hitEnemy(e, dmg, dx, dy, 190); if (n++ < 5) spark(e)
    }
    if (n) { addFury(1); if (n >= 3) G.shake = Math.max(G.shake, 2.5) }
}
function updateKnight(dt) {
    const p = G.p, st = G.st
    if (p.gold > 0) p.gold -= dt
    if (G.flameT > 0) G.flameT -= dt
    if (p.bub > 0) {
        p.bub -= dt
        if (G.jn.guard_b && p.hp < p.maxHp) p.hp = Math.min(p.maxHp, p.hp + 0.5 * G.jn.guard_b * dt) // 癒合護盾
        if (p.bub <= 0 && gwOf('guard').sig) { // 聖盾反震
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 170 * st.area, t: 0, life: 0.4, s: 1, g: 2 }); sprFx('shock', p.x, p.y - 28, 0.45, { s: 1.3, f1: 12 })
            aoe(p.x, p.y, 170 * st.area, 30 + p.pl * 2, 340)
            const h = Math.round(p.maxHp * 0.08); p.hp = Math.min(p.maxHp, p.hp + h); addNum(p.x, p.y - 60, '+' + h, '#6aff8a', true)
            G.shake = Math.max(G.shake, 5); tone(300, 0.25, 'sine', 0.09, 500)
        }
    }
    if (G.ovT > 0) {
        const R = G.spinR, PR = G.spinPR, dmg = 7 + p.pl * 0.7 + (G.weapons.sword || 1) * 0.9
        G.ovT -= dt; G.ovBolt -= dt; G.spinA += dt * 13
        // 吸怪：範圍內的怪物被拉向角色（精英較慢、王不受影響）
        for (const e of G.enemies) {
            if (e.hp <= 0 || e.d.boss) continue
            const dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy)
            if (d < PR + e.r && d > 44) { const v = Math.min(d - 44, (e.elite ? 80 : 210) * dt); e.x += (dx / d) * v; e.y += (dy / d) * v; e.fixed = null }
        }
        if (G.ovBolt <= 0) { G.ovBolt = 0.22; aoe(p.x, p.y - 8, R, dmg, 0); sfx('sword-fight', 0.3, 0.1, 1.5); G.shake = Math.max(G.shake, 2) }
        if (G.ovT <= 0) { // 收招：一記大範圍橫掃把怪群震開
            G.ovT = 0
            G.fx.push({ type: 'slash', x: p.x, y: p.y - 22, a: 0, R: R * 1.5, arc: TAU, t: 0, life: 0.3 })
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R: R * 1.6, t: 0, life: 0.4, s: 1, g: 0 })
            aoe(p.x, p.y - 8, R * 1.5, dmg * (J('kp_iron') ? 8 : 4), 360); G.shake = Math.max(G.shake, 9); sfx('heavy-slash', 1, 0)
        }
    }
}
function knightWeapons() {
    const p = G.p, Wp = G.weapons, cd = G.cd, st = G.st
    const cdm = st.cd * (p.gold > 0 ? 1 - 0.06 * J('gold_a') : 1) // 狂戰：金身期間冷卻更短
    // 播放技能動畫（迴旋斬期間不打斷旋轉）
    const anim = (key, ang) => { if (G.ovT > 0) return; p.sk = key; p.skT = KSK[key].dur; p.skDir = dirOf(Math.cos(ang), Math.sin(ang)) }
    // 聖堂之劍
    let lv = Wp.sword, g = gwOf('sword')
    if (lv && cd.sword <= 0) {
        cd.sword = 1.0 * gC(g) * cdm
        const tgt = nearestEnemy(p.x, p.y, 150)
        const ang = tgt ? Math.atan2(tgt.y - p.y, tgt.x - p.x) : p.fa
        p.atkT = 0.3; p.atkDir = dirOf(Math.cos(ang), Math.sin(ang))
        slash(ang); sfx('sword-fight', 0.5, 0); awBasic(tgt, ang)
        if (g.n) { const k2 = g.sig ? 0.5 : 1; G.pending.push({ t: 0.16, fn: () => { if (p.dead) return; slash(ang + Math.PI, k2); sfx('sword-fight', 0.35, 0) } }) } // 回身斬（旋風斬擊時是第二圈）
        if (g.gx && (G.swN = (G.swN | 0) + 1) % 3 === 0) { // 聖劍光波
            const d = 16 * gD(g) * 0.7 * (1 + 0.08 * J('kp_sword')) * awBa(), ar = gAr(g)
            G.pending.push({ t: 0.1, fn: () => {
                if (p.dead) return
                const len = Math.min(520, 280 * ar), wid = 30 * ar, ca = Math.cos(ang), sa = Math.sin(ang)
                G.fx.push({ type: 'gslash', x: p.x, y: p.y - 8, a: ang, len, wid, t: 0, life: 0.35 })
                for (const e of lineHits(p.x, p.y - 8, ang, len, wid)) hitEnemy(e, d, ca, sa, 120)
            } })
        }
    }
    // 烈火斬：重劍砸地，烈焰環＋點燃
    lv = Wp.flame; g = gwOf('flame')
    if (lv && cd.flame <= 0) {
        const fb = J('flame_b'), R = 105 * gAr(g) * (1 + 0.08 * fb), sea = g.sig, gx = g.gx
        if (!nearestEnemy(p.x, p.y, R + 30)) cd.flame = 0.3
        else {
            cd.flame = 3.8 * gC(g) * cdm * (1 - 0.07 * fb)
            const dmg = 20 * gD(g) * jm('flame'), bd = (4 + g.s) * (1 + 0.25 * J('flame_a')), bt = 3 + g.t
            anim('fire', p.fa)
            G.pending.push({ t: 0.2, fn: () => {
                if (p.dead) return
                if (J('flame_x')) { G.flameT = 3; G.flameBd = bd } // 煉獄劍：接下來 3 秒普攻附帶點燃
                G.fx.push({ type: 'fire', x: p.x, y: p.y, R, t: 0, life: sea ? 4 : 0.7, dmg: sea ? bd : 0, burnD: bd, tick: 0.5 })
                aoe(p.x, p.y, R, dmg, 140, (e) => ignite(e, bd, bt))
                if (gx) { const x = p.x, y = p.y; G.pending.push({ t: 0.38, fn: () => { G.fx.push({ type: 'fire', x, y, R: R * 1.6, t: 0, life: 0.6, dmg: 0, burnD: bd, tick: 0.5 }); aoe(x, y, R * 1.6, dmg * 0.7, 110, (e) => ignite(e, bd, bt)); G.shake = Math.max(G.shake, 4); tone(90, 0.3, 'sawtooth', 0.07, -40) } }) } // 煉獄擴散
                G.shake = Math.max(G.shake, 5); sfx('heavy-slash', 0.7, 0); tone(110, 0.4, 'sawtooth', 0.09, -50)
            } })
        }
    }
    // 超巨斬：直線貫穿
    lv = Wp.giant; g = gwOf('giant')
    if (lv && cd.giant <= 0) {
        const tgt = nearestEnemy(p.x, p.y, 280)
        if (!tgt) cd.giant = 0.3
        else {
            cd.giant = 5.2 * gC(g) * cdm
            const gb = J('giant_b'), ar = gAr(g), len = Math.min(900, 300 * ar), wid = 46 * ar * (1 + 0.15 * gb), dmg = 45 * gD(g) * jm('giant'), rift = g.sig
            const ang = Math.atan2(tgt.y - p.y, tgt.x - p.x), tough = gE(g) * (1 + 0.15 * J('giant_a'))
            // k：傷害倍率（1 = 本體；回天二連的追加斬是 0.6，而且不再觸發裂地）
            const strike = (a, k) => {
                if (p.dead) return
                const ca = Math.cos(a), sa = Math.sin(a), x0 = p.x, y0 = p.y - 8; let hits = 0
                G.fx.push({ type: 'gslash', x: x0, y: y0, a, len, wid, t: 0, life: 0.5 })
                for (const e of G.enemies) {
                    if (e.hp <= 0) continue
                    const dx = e.x - x0, dy = e.y - y0, al = dx * ca + dy * sa
                    if (al > -20 - e.r && al < len + e.r && Math.abs(dy * ca - dx * sa) < wid + e.r) { hits++; hitEnemy(e, dmg * k * (e.elite || e.d.boss ? tough : 1), ca, sa, 240) }
                }
                G.shake = Math.max(G.shake, 8 * k); sfx('heavy-slash', k, 0); sfx('monster-landing', 0.5 * k, 0.1)
                if (k < 1) return
                if (gb && hits >= 5) cd.giant *= 1 - 0.1 * gb // 橫掃千軍
                if (rift) for (let i = 0; i < 3; i++) { // 裂地：沿線三連爆
                    const d = len * (0.3 + i * 0.3), x = x0 + ca * d, y = y0 + sa * d
                    G.pending.push({ t: 0.12 + i * 0.13, fn: () => { sprFx('blast', x, y + 10, 1.1, { s: 0.95, f1: 27 }); aoe(x, y, 78 * ar, dmg * 0.5, 120); G.shake = Math.max(G.shake, 5); tone(90, 0.3, 'sawtooth', 0.08, -40) } })
                }
            }
            anim('giant', ang)
            G.pending.push({ t: 0.3, fn: () => strike(ang, 1) })
            if (J('giant_x')) G.pending.push({ t: 0.72, fn: () => strike(ang + Math.PI, 0.6) }) // 回天二連
            if (g.gx) G.pending.push({ t: 0.5, fn: () => { strike(ang + Math.PI / 2, 0.6); strike(ang - Math.PI / 2, 0.6) } }) // 十字天崩
        }
    }
    // 冰凍斬：寒冰劍氣，緩速＋凍結
    lv = Wp.kice; g = gwOf('kice')
    G.iceBrk = !!(lv && g.sig)
    if (lv && cd.kice <= 0) {
        const R = 136 * gAr(g), tgt = nearestEnemy(p.x, p.y, R + 20), full = g.gx
        if (!tgt) cd.kice = 0.3
        else {
            cd.kice = 3 * gC(g) * cdm
            const dmg = 16 * gD(g) * jm('kice'), frz = g.s + 0.3 * J('kice_a'), ang = Math.atan2(tgt.y - p.y, tgt.x - p.x)
            const cut = (a) => {
                sprFx('islash', p.x + Math.cos(a) * R * 0.42, p.y - 20 + Math.sin(a) * R * 0.42, 0.5, { s: R / 78, a })
                for (const e of G.enemies) {
                    if (e.hp <= 0) continue
                    const dx = e.x - p.x, dy = e.y - 14 - (p.y - 20), d = Math.hypot(dx, dy)
                    if (d > R + e.r || (!full && d > 26 && Math.abs(angDiff(Math.atan2(dy, dx), a)) > 1.25)) continue
                    e.slow = Math.max(e.slow, 2.5); if (frz && !e.d.boss) e.freeze = Math.max(e.freeze, frz)
                    hitEnemy(e, dmg, dx, dy, 90)
                }
            }
            cut(ang)
            if (full) { sprFx('islash', p.x + Math.cos(ang + Math.PI) * R * 0.42, p.y - 20 + Math.sin(ang + Math.PI) * R * 0.42, 0.5, { s: R / 78, a: ang + Math.PI }); G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R, t: 0, life: 0.3, s: 1, g: 2 }) } // 霜環：一圈都砍到了（背後只補畫面）
            else if (g.sig) cut(ang + Math.PI)
            p.atkT = 0.3; p.atkDir = dirOf(Math.cos(ang), Math.sin(ang))
            tone(1500, 0.25, 'triangle', 0.06, -900); sfx('sword-fight', 0.4, 0.05, 0.8)
        }
    }
    // 金身強化：一段時間內傷害提高
    lv = Wp.gold; g = gwOf('gold')
    if (lv) { G.goldB = 0.3 + g.p / 100; G.goldSpd = g.m / 100; G.goldHeal = !!g.sig; G.goldCrit = g.gx ? 0.15 : 0 }
    if (lv && cd.gold <= 0) {
        if (!nearestEnemy(p.x, p.y, 320)) cd.gold = 0.5
        else {
            p.gold = 8 + g.t + 0.6 * J('gold_m'); cd.gold = Math.max(p.gold + 4, 20 * gC(g) * st.cd) // 金身不會無縫銜接：結束後至少間隔 4 秒
            anim('gold', p.fa); addNum(p.x, p.y - 72, '金身', '#ffd04a', true)
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 6, R: 120, t: 0, life: 0.45, s: 1, g: 1, fol: 1 })
            if (g.sig) { sprFx('holy', p.x, p.y, 1.0, { s: 0.9, fol: 1 }); aoe(p.x, p.y, 150 * st.area, 30 + p.pl * 2, 320); G.shake = Math.max(G.shake, 6) }
            tone(440, 0.3, 'triangle', 0.08, 440); tone(880, 0.4, 'sine', 0.07, 440, 0.12)
        }
    }
    // 保護罩：一段時間內按比例減傷（結束後才開始算下一次，至少間隔 2 秒）
    lv = Wp.guard; g = gwOf('guard')
    if (lv) G.bubDR = Math.min(0.6, 0.3 + g.p / 100)
    if (lv && cd.guard <= 0) {
        const dur = 5 + g.t
        cd.guard = Math.max(dur + 2, 12 * gC(g) * cdm * (1 - 0.04 * J('guard_m'))); p.bub = dur
        if (g.h && p.hp < p.maxHp) { const h = Math.max(1, Math.round(p.maxHp * g.h / 100)); p.hp = Math.min(p.maxHp, p.hp + h); addNum(p.x, p.y - 60, '+' + h, '#6aff8a') }
        if (g.gx) { G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 150 * st.area, t: 0, life: 0.4, s: 1, g: 2 }); aoe(p.x, p.y, 150 * st.area, 20 + p.pl * 1.5, 300, (e) => { if (!e.d.boss) e.freeze = Math.max(e.freeze, 1.5) }) } // 聖域展開
        G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 70, t: 0, life: 0.35, s: 1, g: 2, fol: 1 }); tone(700, 0.2, 'sine', 0.07, 500)
    }
    // 聖光審判：聖光轟擊視野內生命最高的敵人（第二道落在隨機敵人身上）
    lv = Wp.judge
    if (lv && cd.judge <= 0) {
        const pool = inView()
        if (!pool.length) cd.judge = 0.3
        else {
            g = gwOf('judge')
            cd.judge = 5.5 * gC(g) * cdm
            const dmg = 34 * gD(g) * jm('judge'), R = 70 * gAr(g), ja = 1 + 0.12 * J('judge_a'), jh = J('judge_b'), jx = J('judge_x'), stun = g.sig, spread = g.gx
            let top = pool[0], cut = false; for (const e of pool) if (e.hp > top.hp) top = e
            const bolt = (x, y, k, R0 = R) => {
                if (p.dead) return
                const R = R0
                sprFx('holy', x, y + 8, 0.9, { s: R / 82 }); G.fx.push({ type: 'ring', x, y: y - 6, R, t: 0, life: 0.3, s: 1, g: 1 })
                let hit = 0; const k0 = G.kills
                for (const e of G.enemies) {
                    if (e.hp <= 0) continue
                    const dx = e.x - x, dy = e.y - y
                    if (dx * dx + dy * dy >= (R + e.r) ** 2) continue
                    hit++; if (stun && !e.d.boss) e.freeze = Math.max(e.freeze, 1) // 神罰：暈眩
                    hitEnemy(e, dmg * k * (e.hp > e.maxHp * 0.5 ? ja : 1), dx, dy, 70)
                }
                if (jh && hit) { const h = Math.min(hit * 0.5 * jh, 3 * jh); p.hp = Math.min(p.maxHp, p.hp + h) } // 聖恩
                if (jx && !cut && G.kills > k0) { cut = true; cd.judge *= 0.5 } // 連審
                G.shake = Math.max(G.shake, 4 * k); tone(1200, 0.3, 'sine', 0.06 * k, -700); tone(220, 0.25, 'triangle', 0.07 * k, 200)
            }
            for (let i = 0; i < 1 + g.n; i++) {
                const t = i ? pick(pool) : top, x = t.x, y = t.y
                G.fx.push({ type: 'ring', x, y: y - 6, R, t: 0, life: 0.3, s: -1, g: 1 })
                G.pending.push({ t: 0.28 + i * 0.18, fn: () => bolt(x, y, 1) })
                if (stun) G.pending.push({ t: 1.28 + i * 0.18, fn: () => bolt(x, y, 0.5) }) // 餘暉
                if (spread && !i) G.pending.push({ t: 0.5, fn: () => { for (let j = 0; j < 4; j++) { const a = j * (TAU / 4) + 0.6; bolt(x + Math.cos(a) * R * 1.25, y + Math.sin(a) * R * 0.95, 0.4, R * 0.7) } } }) // 天譴
            }
            p.atkT = 0.3; p.atkDir = dirOf(top.x - p.x, top.y - p.y)
        }
    }
}
// ── 弓手／武士共用：能量條（專注／劍意）集滿自動施放必殺技（沿用 G.ovC／G.ovNeed／G.ovT，和鬥氣、魔力過載同一套）
const ULT = { archer: ['ap_focus', () => arrowStorm()], swordsman: ['sp_will', () => bladeStorm()] }
function addGauge(n) {
    const u = ULT[G.cls]; if (!u || G.ovT > 0 || G.fury || G.p.dead) return
    G.ovC += n * (1 + 0.06 * J(u[0])) * G.st.fury
    if (G.ovC >= G.ovNeed) { G.ovC = G.ovNeed; G.fury = 1; G.pending.push({ t: 0, fn: u[1] }) }
}
const aimAt = (p, t) => Math.atan2(t.y - 14 - (p.y - 30), t.x - p.x)
const faceAtk = (p, ang) => { p.atkT = 0.3; p.atkDir = dirOf(Math.cos(ang), Math.sin(ang)) }
// 直線判定：從 (x0, y0) 沿 a 方向、長 len、半寬 wid；回傳命中的敵人（由近到遠）
function lineHits(x0, y0, a, len, wid) {
    const ca = Math.cos(a), sa = Math.sin(a), out = []
    for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - x0, dy = e.y - 14 * e.scale - y0, al = dx * ca + dy * sa
        if (al > -e.r && al < len + e.r && Math.abs(dy * ca - dx * sa) < wid + e.r) out.push([al, e])
    }
    return out.sort((q, r) => q[0] - r[0]).map((q) => q[1])
}
const topHp = (pool) => { let t = pool[0]; for (const e of pool) if (e.hp > t.hp) t = e; return t }
// 一次施放能累積的能量上限：多段、貫穿、一次打中一大群都不會無限累積（回傳的函式每命中一次呼叫一次）
const gcap = (per, cap) => { let left = cap; return (n = 1) => { const a = Math.min(left, per * n); if (a > 0) { left -= a; addGauge(a) } } }
// 高價值目標：(x, y) 周圍 R 內的 魂匣 > 王 > 精英（同級取生命最高）；儀式中無敵的王不算。沒有就回傳 null
function prey(x, y, R) {
    let b = null, bs = 0
    for (const e of G.enemies) {
        if (e.hp <= 0 || e.shield) continue
        const rk = e.type === 'phyl' ? 3 : e.d.boss ? 2 : e.elite ? 1 : 0
        if (!rk || (e.x - x) ** 2 + (e.y - y) ** 2 > R * R) continue
        const sc = rk * 1e9 + e.hp; if (sc > bs) { bs = sc; b = e }
    }
    return b
}
// 怪群最密集的地方：從 pool 取樣（最多約 20 隻），回傳 R 內同伴最多的那一隻（王與精英算 3 隻）
function cluster(pool, R) {
    let b = pool[0], bn = -1; const step = Math.max(1, Math.floor(pool.length / 20)), R2 = R * R
    for (let i = 0; i < pool.length; i += step) { const c = pool[i]; let n = 0; for (const e of pool) if ((e.x - c.x) ** 2 + (e.y - c.y) ** 2 < R2) n += e.elite || e.d.boss ? 3 : 1; if (n > bn) { bn = n; b = c } }
    return b
}
// 近戰用：實際砍得到的最近敵人（把敵人的體型算進去，體型大的王不會因為中心點較遠而被當成砍不到）
function nearestIn(x, y, R) {
    let best = null, bd = 1e9
    for (const e of G.enemies) { if (e.hp <= 0) continue; const d = Math.hypot(e.x - x, e.y - y) - e.r; if (d < R && d < bd) { bd = d; best = e } }
    return best
}

// ── 弓手
// 箭：G.shots 的一種。pierce 還能再貫穿幾個敵人；on(e) 命中時呼叫；boom(s) 命中或飛到盡頭時引爆（不走一般的命中傷害）
function arrow(x, y, a, sp, o) {
    const s = Object.assign({ type: 'arrow', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, r: 9, dmg: 1, pierce: 0, life: 1.0, hit: new Set(), t: 0 }, o)
    G.shots.push(s); return s
}
const twang = (v = 1) => { tone(260, 0.07, 'triangle', 0.05 * v, 240); tone(2000, 0.05, 'sine', 0.018 * v, -1200) }
// 箭雨風暴：一段時間內朝視野內的敵人連續速射（移動速度 +15%，見 updatePlayer），收招時向四周齊射
function arrowStorm() {
    const p = G.p; G.fury = 0; G.ovC = 0; if (p.dead) return
    G.ovN++; G.ovNeed = OV_X * Math.min(120, 30 + G.ovN * 12); G.ovT = G.ovMax = 5 + (J('ap_storm') ? 2 : 0); G.ovBolt = 0
    banner('箭雨風暴'); G.shake = Math.max(G.shake, 7)
    G.fx.push({ type: 'ring', x: p.x, y: p.y - 6, R: 150, t: 0, life: 0.5, s: 1, g: 3, fol: 1 })
    tone(500, 0.4, 'triangle', 0.08, 700); tone(1000, 0.5, 'sine', 0.05, 600, 0.08)
}
function updateArcher(dt) {
    const p = G.p
    if (G.quickT > 0) G.quickT -= dt
    G.focC = G.ovT > 0 ? 0.2 : 0.12 * Math.min(1, G.ovC / G.ovNeed) // 專注：能量越滿暴擊率越高；箭雨風暴期間 +20%
    if (G.ovT > 0) {
        const dead = J('ap_dead'), dmg = (8 + p.pl * 0.7 + (G.weapons.bow || 1) * 0.84) * (dead ? 1.4 : 1)
        G.ovT -= dt; G.ovBolt -= dt
        while (G.ovBolt <= 0) {
            G.ovBolt += 0.085 / G.st.aspd
            // 三分之一的箭鎖定王與精英（only：越過擋路的小怪），其餘照舊射向視野內的隨機敵人
            const pool = inView(), pr = prey(p.x, p.y, 520), hunt = pr && Math.random() < 0.34, t = hunt ? pr : pool.length ? pick(pool) : null, a = t ? aimAt(p, t) + rnd(-0.05, 0.05) : p.fa + rnd(-0.5, 0.5)
            arrow(p.x + rnd(-8, 8), p.y - 30 + rnd(-6, 6), a, 700, { dmg, pierce: dead ? 99 : 2, life: 0.8, storm: 1, only: hunt ? pr : null })
            if (t) { p.atkDir = dirOf(Math.cos(a), Math.sin(a)); if (p.atkT <= 0.05) p.atkT = 0.3 }
            twang(0.5)
        }
        if (G.ovT <= 0) { // 收招：環形齊射
            G.ovT = 0
            for (let i = 0; i < 20; i++) arrow(p.x, p.y - 30, (i / 20) * TAU, 560, { dmg: dmg * 2.5, pierce: 99, life: 0.6, storm: 1 })
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 6, R: 210, t: 0, life: 0.4, s: 1, g: 3 }); G.shake = Math.max(G.shake, 7); twang(1.6)
        }
    }
}
function archerWeapons() {
    const p = G.p, Wp = G.weapons, cd = G.cd, st = G.st, cdm = st.cd
    const x0 = () => p.x, y0 = () => p.y - 30
    // 獵風長弓
    let lv = Wp.bow, g = gwOf('bow')
    if (lv && cd.bow <= 0) {
        const tgt = nearestEnemy(p.x, p.y, 540)
        if (!tgt || G.ovT > 0) cd.bow = 0.2 // 箭雨風暴期間由必殺技接手射擊
        else {
            cd.bow = 0.8 * gC(g) * cdm * (G.quickT > 0 ? 0.667 : 1) / st.aspd
            const n = 1 + g.n, dmg = 11 * gD(g) * (1 + 0.08 * J('ap_bow')) * awBa(), a0 = aimAt(p, tgt), burst = g.gx
            // 攻擊範圍（古老法典、巨人之握、裝備）對箭的意義：箭更粗、飛得更遠，每 +25% 多貫穿 1 個敵人
            const ar = Math.min(1.6, st.area), px = Math.floor((st.area - 1) / 0.25 + 1e-6)
            const volley = (a) => { for (let i = 0; i < n; i++) { let b1 = !burst; arrow(x0(), y0(), a + (i - (n - 1) / 2) * 0.11, 640, { dmg, r: 9 * ar, life: Math.min(1.5, st.area), pierce: 1 + g.j + px, on: (e) => {
                addGauge(e.elite || e.d.boss ? 0.5 : 0.34) // 射中王或精英：專注多累積一半
                if (!b1) { b1 = true; sprFx('explosion', e.x, e.y - 12, 0.35, { s: 1.6 }); aoe(e.x, e.y, 52 * st.area, dmg * 0.6, 60) } // 破魔箭：第一個命中的敵人處爆裂
            } }) } }
            volley(a0)
            if (g.sig && (G.bowN = (G.bowN | 0) + 1) % 3 === 0) G.pending.push({ t: 0.13, fn: () => { if (p.dead) return; volley(tgt.hp > 0 ? aimAt(p, tgt) : a0); twang(0.8) } }) // 追風連射
            faceAtk(p, a0); twang(); awBasic(tgt, a0)
        }
    }
    // 多重箭：扇形齊射
    lv = Wp.multi
    if (lv && cd.multi <= 0) {
        const tgt = nearestEnemy(p.x, p.y, 400)
        if (!tgt) cd.multi = 0.3
        else {
            g = gwOf('multi')
            cd.multi = 3.2 * gC(g) * cdm
            const n = Math.min(12, 5 + g.n + J('multi_a')), dmg = 9 * gD(g) * jm('multi'), pierce = g.j + J('multi_b'), a0 = aimAt(p, tgt), back = J('multi_x'), ret = g.gx
            const ar = Math.min(1.6, st.area), gh = gcap(0.12, 1.5), life = 0.72 * Math.min(1.5, st.area)
            // 迴旋箭矢：飛到盡頭（或貫穿用完）後折返，回程 50% 傷害
            const one = (x, y, a, k) => { const s = arrow(x, y, a, 580, { dmg: dmg * k, pierce, r: 9 * ar, life, on: () => gh() }); if (ret && k === 1) s.boom = (q) => one(q.x, q.y, a + Math.PI, 0.5), s.keep = true }
            const volley = (a, m) => { for (let i = 0; i < m; i++) one(x0(), y0(), a + (i - (m - 1) / 2) * 0.13, 1) }
            const fire = () => { if (p.dead) return; volley(a0, n); if (back) volley(a0 + Math.PI, Math.ceil(n / 2)); twang(1.3); faceAtk(p, a0) }
            fire(); if (g.sig) G.pending.push({ t: 0.24, fn: fire }) // 彈幕
        }
    }
    // 箭雨：一塊區域持續落箭
    lv = Wp.rain
    if (lv && cd.rain <= 0) {
        const pool = inView()
        if (!pool.length) cd.rain = 0.3
        else {
            g = gwOf('rain')
            cd.rain = 5 * gC(g) * cdm
            const rb = J('rain_b'), n = 1 + g.n, dmg = 6 * gD(g) * jm('rain') * (1 + 0.15 * J('rain_a')), gh = gcap(0.1, 2)
            const R = 90 * gAr(g) * (1 + 0.08 * rb), life = 2.8 * (1 + g.t / 100) * (1 + 0.12 * rb), chase = J('rain_x'), pin = g.sig, heavy = g.gx
            for (let i = 0; i < n; i++) {
                // 第一片落在怪群最密集的地方；第二片優先落在王與精英身上（沒有就隨機）
                const t = i ? prey(p.x, p.y, 480) || pick(pool) : cluster(pool, R)
                G.fx.push({ type: 'rain', x: t.x, y: t.y, R, t: 0, life, seed: (rnd(0, 99) | 0), tick: 0.2, hv: 0.8, done: false, up: (f, dt) => {
                    if (heavy && (f.hv -= dt) <= 0 && f.t < f.life - 0.2) { // 天罰重箭：轟擊範圍內生命最高的敵人
                        f.hv = 1; let top = null
                        for (const e of G.enemies) { if (e.hp <= 0) continue; const dx = e.x - f.x, dy = e.y - f.y; if (dx * dx + dy * dy < (f.R + e.r) ** 2 && (!top || e.hp > top.hp)) top = e }
                        if (top) { G.fx.push({ type: 'ring', x: top.x, y: top.y - 4, R: 36, t: 0, life: 0.25, s: 1, g: 2 }); hitEnemy(top, dmg * 3, 0, 1, 60); gh(); tone(300, 0.12, 'triangle', 0.05, -150) }
                    }
                    if (chase) { const e = nearestEnemy(f.x, f.y, R * 2.4); if (e) { const dx = e.x - f.x, dy = e.y - f.y, d = Math.hypot(dx, dy) || 1, v = Math.min(d, 48 * dt); f.x += (dx / d) * v; f.y += (dy / d) * v } }
                    f.tick -= dt
                    if (f.tick <= 0 && f.t < f.life - 0.2) { f.tick = 0.4; aoe(f.x, f.y, f.R, dmg, 0, (e) => { gh(); if (pin) e.slow = Math.max(e.slow, 1) }); tone(1500, 0.04, 'triangle', 0.012, -700) }
                    if (pin && !f.done && f.t >= f.life - 0.18) { f.done = true; aoe(f.x, f.y, f.R, dmg * 4, 130); G.fx.push({ type: 'ring', x: f.x, y: f.y - 4, R: f.R, t: 0, life: 0.3, s: 1, g: 2 }); G.shake = Math.max(G.shake, 4) }
                } })
            }
            faceAtk(p, Math.atan2(pool[0].y - p.y, pool[0].x - p.x)); twang(0.8); tone(700, 0.4, 'sine', 0.04, -300, 0.05)
        }
    }
    // 爆裂箭：命中後爆炸
    lv = Wp.bomb
    if (lv && cd.bomb <= 0) {
        const pr = prey(p.x, p.y, 440), tgt = pr || nearestEnemy(p.x, p.y, 440) // 優先王與精英（only：越過擋路的小怪，home：輕微追蹤）
        if (!tgt) cd.bomb = 0.3
        else {
            g = gwOf('bomb')
            cd.bomb = 3.4 * gC(g) * cdm
            const dmg = 24 * gD(g) * jm('bomb'), R = 72 * gAr(g) * (1 + 0.1 * J('bomb_a')), bd = g.s + 2 * J('bomb_b'), chainX = J('bomb_x'), a0 = aimAt(p, tgt), tough = gE(g), split = !!g.sig
            // k 傷害倍率（1 = 本體）　split 是否分裂
            const gh = gcap(0.3, 1.5)
            const boom = (x, y, k, R2, split) => {
                if (p.dead) return
                sprFx('explosion', x, y - 8, 0.45, { s: R2 / 30 }); G.fx.push({ type: 'ring', x, y: y - 4, R: R2, t: 0, life: 0.28, s: 1, g: 1 })
                const dead = []
                for (const e of [...G.enemies]) {
                    if (e.hp <= 0) continue
                    const dx = e.x - x, dy = e.y - y
                    if (dx * dx + dy * dy >= (R2 + e.r) ** 2) continue
                    if (bd) ignite(e, bd, 3)
                    hitEnemy(e, dmg * k * (e.elite || e.d.boss ? tough : 1), dx, dy, 150); gh()
                    if (chainX && k === 1 && e.hp <= 0 && dead.length < 4) dead.push([e.x, e.y])
                }
                G.shake = Math.max(G.shake, 5 * k); tone(100, 0.3, 'sawtooth', 0.09 * k, -50); if (k === 1) sfx('monster-landing', 0.3, 0.12)
                dead.forEach(([ex, ey], i) => G.pending.push({ t: 0.12 + i * 0.05, fn: () => boom(ex, ey, 0.5, R2 * 0.75, false) })) // 誘爆
                if (split) for (let i = 0; i < 4; i++) arrow(x, y - 14, a0 + Math.PI / 4 + (i / 4) * TAU, 330, { type: 'farrow', life: 0.26, r: 8, boom: (s) => boom(s.x, s.y + 14, 0.45, R2 * 0.62, false) })
            }
            arrow(x0(), y0(), a0, 520, { type: 'farrow', r: 10, life: 0.95, only: pr, home: pr ? 520 : 0, boom: (s) => boom(s.x, s.y + 14, 1, R, split) })
            if (g.gx) { const t2 = nearestEnemy(p.x, p.y, 440, new Set([tgt])); arrow(x0(), y0(), t2 ? aimAt(p, t2) : a0 + 0.35, 520, { type: 'farrow', r: 10, life: 0.95, boom: (s) => boom(s.x, s.y + 14, 1, R, split) }) } // 雙發
            faceAtk(p, a0); twang(1.2)
        }
    }
    // 貫穿狙擊：蓄力後的直線重箭
    lv = Wp.snipe
    if (lv && cd.snipe <= 0) {
        const pool = inView()
        if (!pool.length) cd.snipe = 0.3
        else {
            g = gwOf('snipe')
            cd.snipe = 5 * gC(g) * cdm * (1 - 0.07 * J('snipe_b'))
            const ar = gAr(g), dmg = 42 * gD(g) * jm('snipe'), len = Math.min(1000, 450 * ar), wid = 15 * ar, brk = g.sig
            const tough = (brk ? 1.3 : 1) * gE(g) * (1 + 0.15 * J('snipe_a')), heart = J('snipe_x'), gh = gcap(0.5, 2)
            let more = g.gx ? 2 : 0
            // 瞄準 tgt、蓄力 ch 秒後射出（連珠：擊殺瞄準的目標就再狙擊下一個，每次施放最多追加 2 箭）
            const shot = (tgt, ch) => {
                let a = aimAt(p, tgt)
                G.fx.push({ type: 'aim', x: p.x, y: p.y - 30, a, len, t: 0, life: ch, up: (f) => { f.x = p.x; f.y = p.y - 30; if (tgt.hp > 0) f.a = a = aimAt(p, tgt) } })
                tone(600, ch, 'sine', 0.04, 900)
                G.pending.push({ t: ch, fn: () => {
                    if (p.dead) return
                    const ca = Math.cos(a), sa = Math.sin(a), alive = tgt.hp > 0
                    G.fx.push({ type: 'snipe', x: p.x, y: p.y - 30, a, len, wid, t: 0, life: 0.35 })
                    lineHits(p.x, p.y - 30, a, len, wid).forEach((e) => {
                        if (brk) e.corr = Math.max(e.corr || 0, 4) // 破甲
                        hitEnemy(e, dmg * (e.elite || e.d.boss ? tough : 1) * (heart && e === tgt ? 2 : 1), ca, sa, 220); gh()
                    })
                    faceAtk(p, a); G.shake = Math.max(G.shake, 6); twang(2); sfx('heavy-slash', 0.5, 0, 1.6)
                    if (more > 0 && alive && tgt.hp <= 0) { const pl = inView(); if (pl.length) { more--; shot(prey(p.x, p.y, 520) || topHp(pl), 0.25) } }
                } })
            }
            shot(prey(p.x, p.y, 520) || topHp(pool), 0.45)
        }
    }
    // 寒霜箭：命中後爆開冰霧
    lv = Wp.frost
    if (lv && cd.frost <= 0) {
        const near = G.enemies.filter((e) => e.hp > 0 && (e.x - p.x) ** 2 + (e.y - p.y) ** 2 < 440 * 440), tgt = near.length ? cluster(near, 100) : null // 控場：射向怪群密集處
        if (!tgt) cd.frost = 0.3
        else {
            g = gwOf('frost')
            cd.frost = 3.6 * gC(g) * cdm
            const dmg = 14 * gD(g) * jm('frost'), R = 80 * gAr(g), frz = g.s + 0.3 * J('frost_a'), zone = g.sig, shatter = g.gx, gh = gcap(0.25, 1.5)
            const burst = (x, y, k = 1) => {
                if (p.dead) return
                if (shatter && k === 1) G.pending.push({ t: 0.6, fn: () => burst(x, y, 0.8) }) // 碎冰
                for (let i = 0; i < 3; i++) sprFx('crystal', x + Math.cos(i * 2.1) * R * 0.4, y + 6 + Math.sin(i * 2.1) * R * 0.28, 0.8, { s: 1.5, f1: 30 })
                G.fx.push({ type: 'ring', x, y: y - 4, R, t: 0, life: 0.32, s: 1, g: 2 })
                for (const e of G.enemies) { // 緩速＋凍結；凍不住的王改為多受 30% 傷害（不改變王的控制免疫）
                    if (e.hp <= 0) continue
                    const dx = e.x - x, dy = e.y - y
                    if (dx * dx + dy * dy >= (R + e.r) ** 2) continue
                    e.slow = Math.max(e.slow, 2.5); if (frz && !e.d.boss) e.freeze = Math.max(e.freeze, frz)
                    gh(); hitEnemy(e, dmg * k * (frz && e.d.boss ? 1.3 : 1), dx, dy, 60)
                }
                if (zone && k === 1) G.fx.push({ type: 'frostz', x, y, R, t: 0, life: 4, tick: 0.5, up: (f, dt) => { f.tick -= dt; if (f.tick <= 0 && f.t < f.life - 0.3) { f.tick = 0.5; aoe(f.x, f.y, f.R, dmg * 0.25, 0, (e) => { e.slow = Math.max(e.slow, 1) }) } } })
                tone(1700, 0.2, 'triangle', 0.05, -1000)
            }
            const a0 = aimAt(p, tgt), shoot = (a) => arrow(x0(), y0(), a, 540, { type: 'iarrow', r: 10, life: 0.9, boom: (s) => burst(s.x, s.y + 14) })
            shoot(a0)
            if (J('frost_x')) { const t2 = nearestEnemy(p.x, p.y, 440, new Set([tgt])); shoot(t2 ? aimAt(p, t2) : a0 + 0.4) } // 雙生寒霜
            faceAtk(p, a0); twang(1.1)
        }
    }
    // 旋風箭：緩慢前進的旋風
    lv = Wp.gale
    if (lv && cd.gale <= 0) {
        const near = G.enemies.filter((e) => e.hp > 0 && (e.x - p.x) ** 2 + (e.y - p.y) ** 2 < 420 * 420), tgt = near.length ? cluster(near, 120) : null // 射向怪群密集處
        if (!tgt) cd.gale = 0.3
        else {
            g = gwOf('gale')
            cd.gale = 6.5 * gC(g) * cdm
            const gb = J('gale_b'), dmg = 7 * gD(g) * jm('gale') * (1 + 0.15 * J('gale_a')), R = 50 * gAr(g) * (1 + 0.1 * gb), life = 2.2 * (1 + g.t / 100), gh = gcap(0.08, 2), eye = g.sig, storm = g.gx
            // 脫困：施放時震退身邊的敵人
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 6, R: 84 * st.area, t: 0, life: 0.25, s: 1, g: 3 }); aoe(p.x, p.y, 84 * st.area, dmg, 280)
            const a0 = Math.atan2(tgt.y - p.y, tgt.x - p.x)
            const mk = (a) => G.shots.push({ type: 'gale', x: p.x, y: p.y - 6, vx: Math.cos(a) * 140, vy: Math.sin(a) * 140, r: Math.min(255, R), dmg, pierce: 0, life, hit: new Set(), t: 0, nohit: true, tick: 0, lt: 0.6,
                up: (s, dt) => {
                    let hold = false
                    if (storm && (s.lt -= dt) <= 0) { s.lt = 0.6; sprFx('lightning', s.x, s.y, 0.4, { s: 1.4 }); aoe(s.x, s.y, R * 1.2, dmg * 2.5, 40); tone(900, 0.07, 'square', 0.03, -700) } // 雷雲
                    for (const e of G.enemies) { // 捲入
                        if (e.hp <= 0) continue
                        const dx = s.x - e.x, dy = s.y - e.y, d = Math.hypot(dx, dy)
                        if ((e.d.boss || e.elite) && d < R + e.r) hold = true
                        if (e.d.boss || e.d.still) continue
                        if (d < R * 1.6 + e.r && d > 8) { const v = (e.elite ? 40 : 120) * (1 + 0.1 * gb) * dt; e.x += (dx / d) * v; e.y += (dy / d) * v }
                    }
                    // 捲不動的王與精英：旋風停留在牠們身上（速度降到 15%），並造成 1.5 倍傷害
                    if (hold && !s.held) { s.held = 1; s.vx *= 0.15; s.vy *= 0.15 } else if (!hold && s.held) { s.held = 0; s.vx /= 0.15; s.vy /= 0.15 }
                    s.tick -= dt
                    if (s.tick <= 0) {
                        s.tick = 0.25
                        for (const e of G.enemies) { if (e.hp <= 0) continue; const dx = e.x - s.x, dy = e.y - s.y; if (dx * dx + dy * dy < (R + e.r) ** 2) { gh(); hitEnemy(e, dmg * (e.d.boss || e.elite ? 1.5 : 1), dx, dy, 0) } }
                    }
                },
                boom: eye ? (s) => { G.fx.push({ type: 'ring', x: s.x, y: s.y, R: R * 1.8, t: 0, life: 0.35, s: 1, g: 3 }); aoe(s.x, s.y, R * 1.8, dmg * 6, 330); G.shake = Math.max(G.shake, 6); tone(160, 0.3, 'sawtooth', 0.07, 200) } : null })
            mk(a0); if (J('gale_x')) mk(a0 + Math.PI)
            faceAtk(p, a0); twang(0.9); tone(300, 0.6, 'sine', 0.05, 300)
        }
    }
}

// ── 武士
// 一刀：以角色為中心的扇形斬擊（細長的紅白劍光）。回傳命中數
function cut(ang, R, dmg, g = 0, arc = 2.1) {
    const p = G.p; let n = 0, duel = 0
    G.fx.push({ type: 'cut', x: p.x, y: p.y - 22, a: ang, R, arc, g, t: 0, life: 0.17 })
    for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - p.x, dy = e.y - 14 - (p.y - 22), d = Math.hypot(dx, dy)
        if (d > R + e.r || (d > 26 && Math.abs(angDiff(Math.atan2(dy, dx), ang)) > arc / 2)) continue
        hitEnemy(e, dmg, dx, dy, 80); if (n++ < 4) spark(e); if (e.elite || e.d.boss) duel = 0.4
    }
    if (n) addGauge(Math.min(2, n * 0.4) + duel) // 對決：砍中王或精英時多累積一份劍意（單挑王的時候劍意不會斷）
    return n
}
// 千刃亂舞：化為殘影在周圍敵人之間連斬（碰觸傷害 -60%，見 hurtPlayer），最後以十字斬收招
function bladeStorm() {
    const p = G.p; G.fury = 0; G.ovC = 0; if (p.dead) return
    G.ovN++; G.ovNeed = OV_X * Math.min(120, 30 + G.ovN * 12); G.ovT = G.ovMax = 3.5 + (J('sp_thousand') ? 1.5 : 0); G.ovBolt = 0.15
    banner('千刃亂舞'); G.shake = Math.max(G.shake, 8)
    G.fx.push({ type: 'ring', x: p.x, y: p.y - 6, R: 260, t: 0, life: 0.45, s: -1, g: 4, fol: 1 })
    sfx('heavy-slash', 0.8, 0, 1.4); tone(900, 0.3, 'sawtooth', 0.05, -600)
}
function updateSwordsman(dt) {
    const p = G.p, st = G.st
    if (G.zenT > 0) G.zenT -= dt
    if (G.stepT > 0) G.stepT -= dt
    G.focA = G.ovT > 0 ? 0 : 0.15 * Math.min(1, G.ovC / G.ovNeed) // 劍意：能量越滿，疾風劍出手越快（最多 +15%）
    if (G.danceT > 0) { // 劍舞：環繞的靈劍
        G.danceT -= dt; G.danceA += dt * 4.4; G.danceTick -= dt
        const n = G.danceN, R = G.danceR
        if (G.danceTick <= 0) {
            G.danceTick = 0.24 / st.aspd
            for (let i = 0; i < n; i++) { const a = G.danceA + (i / n) * TAU; aoe(p.x + Math.cos(a) * R, p.y - 6 + Math.sin(a) * R * 0.72, 40 * st.area, G.danceD, 40, () => { if (G.danceG) G.danceG() }) }
            if (G.danceX) for (let i = 0; i < n; i++) { const a = -G.danceA * 0.8 + (i / n) * TAU, R2 = R * 1.7; aoe(p.x + Math.cos(a) * R2, p.y - 6 + Math.sin(a) * R2 * 0.72, 40 * st.area, G.danceD, 40, () => { if (G.danceG) G.danceG() }) } // 雙環劍陣：外圈（反向旋轉）
        }
        if (G.danceT <= 0 && gwOf('dance').sig) { // 飛劍
            const used = new Set()
            for (let i = 0; i < n; i++) {
                const a = G.danceA + (i / n) * TAU, x = p.x + Math.cos(a) * R, y = p.y - 26 + Math.sin(a) * R * 0.72, t = nearestEnemy(x, y, 420, used)
                if (t) used.add(t)
                const b = t ? Math.atan2(t.y - 14 - y, t.x - x) : a
                G.shots.push({ type: 'sblade', x, y, vx: Math.cos(b) * 620, vy: Math.sin(b) * 620, r: 11, dmg: G.danceD * 4, pierce: 3, life: 0.8, hit: new Set(), t: 0 })
            }
            sfx('sword-fight', 0.5, 0, 1.3)
        }
    }
    if (G.ovT > 0) {
        const fin = J('sp_final'), dmg = 6 + p.pl * 0.6 + (G.weapons.blade || 1) * 0.72
        G.ovT -= dt; G.ovBolt -= dt
        while (G.ovBolt <= 0 && G.ovT > 0) {
            G.ovBolt += 0.07 / st.aspd
            const pool = G.enemies.filter((e) => e.hp > 0 && Math.abs(e.x - p.x) < 280 && Math.abs(e.y - p.y) < 210)
            if (!pool.length) break
            const pr = prey(p.x, p.y, 300), t = pr && pool.includes(pr) && Math.random() < 0.5 ? pr : pick(pool), a = rnd(0, TAU) // 一半的刀鎖定王與精英
            G.fx.push({ type: 'cut', x: t.x, y: t.y - 16 * t.scale, a, R: 54, arc: 2.6, g: (Math.random() * 2) | 0, t: 0, life: 0.16 })
            G.fx.push({ type: 'ghost', x: t.x - Math.cos(a) * 26, y: t.y - Math.sin(a) * 14, g: dirOf(Math.cos(a), Math.sin(a)), t: 0, life: 0.2 })
            hitEnemy(t, dmg, Math.cos(a), Math.sin(a), 30); sfx('sword-fight', 0.22, 0.05, 1.7)
        }
        if (G.ovBolt <= 0) G.ovBolt = 0.07
        if (G.ovT <= 0) { // 收招：十字斬
            G.ovT = 0
            const R = 170 * st.area * (fin ? 1.3 : 1)
            G.fx.push({ type: 'xslash', x: p.x, y: p.y - 20, R, t: 0, life: 0.42 }); G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R: R * 1.05, t: 0, life: 0.4, s: 1, g: 4 })
            aoe(p.x, p.y - 8, R, dmg * (fin ? 12 : 6), 360); G.shake = Math.max(G.shake, 10); sfx('heavy-slash', 1, 0)
        }
    }
}
// 見切：擋下這一擊並反擊（由 hurtPlayer 呼叫）
function parryCounter() {
    const p = G.p, g = gwOf('parry'), st = G.st
    const R = 115 * gAr(g), dmg = (30 + p.pl * 1.5) * gD(g) * (1 + 0.2 * J('parry_a')) * (1 + ((G.gear && G.gear.sk_parry) || 0) / 100)
    G.parryN--; p.god = Math.max(p.god, 0.8); if (G.parryN <= 0) G.cd.parry = G.parryCd
    G.fx.push({ type: 'iai', x: p.x, y: p.y - 20, R, a: rnd(-0.4, 0.4), t: 0, life: 0.3 }); G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R, t: 0, life: 0.3, s: 1, g: 0 })
    for (let i = 0; i < 3; i++) G.fx.push({ type: 'puff', x: p.x + rnd(-14, 14), y: p.y - 30 + rnd(-10, 10), t: 0, life: 0.2, c: i ? '#fff4c8' : '#dff2ff' }) // 刀刃碰撞的火花
    const hi = gE(g), frz = g.s, struck = new Set() // 成長：凍結一般敵人、對王與精英的反擊傷害
    for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - p.x, dy = e.y - p.y
        if (dx * dx + dy * dy >= (R + e.r) ** 2) continue
        if (frz && !e.d.boss) e.freeze = Math.max(e.freeze, frz)
        struck.add(e); hitEnemy(e, dmg * (e.d.boss || e.elite ? hi : 1), dx, dy, 260)
    }
    const far = prey(p.x, p.y, 340) // 反擊斬向附近的王與精英（保持距離的王也砍得到）
    if (far && !struck.has(far)) {
        const a = Math.atan2(far.y - p.y, far.x - p.x), ca = Math.cos(a), sa = Math.sin(a)
        G.fx.push({ type: 'dline', x: p.x, y: p.y, a, len: Math.hypot(far.x - p.x, far.y - p.y), wid: 26, g: dirOf(ca, sa), t: 0, life: 0.3 })
        hitEnemy(far, dmg * hi, ca, sa, 0)
    }
    G.pending.push({ t: 0, fn: () => addGauge(G.ovNeed * 0.12) }) // 見切成功：累積劍意（千刃亂舞期間不累積）
    addNum(p.x, p.y - 62, '見切', '#8fd0ff', true); G.shake = Math.max(G.shake, 6)
    tone(2600, 0.07, 'square', 0.05, -500); tone(3600, 0.05, 'sine', 0.04, -900, 0.03) // 清脆的金屬碰撞聲
    let heal = 0.02 * J('parry_b'); if (g.sig) { heal += 0.06; G.zenT = 4 } // 明鏡止水
    if (g.gx) for (const k in G.cd) if (k !== 'parry' && G.cd[k] > 0) G.cd[k] = Math.max(0, G.cd[k] - 2) // 後之先
    if (heal) { const h = Math.round(p.maxHp * heal); p.hp = Math.min(p.maxHp, p.hp + h); addNum(p.x, p.y - 80, '+' + h, '#6aff8a') }
    faceAtk(p, p.fa); sfx('sword-fight', 0.8, 0, 0.8); tone(1800, 0.12, 'triangle', 0.07, -900)
}
function swordsmanWeapons() {
    const p = G.p, Wp = G.weapons, cd = G.cd, st = G.st, cdm = st.cd
    // 疾風劍：快速連斬
    let lv = Wp.blade, g = gwOf('blade')
    if (lv && cd.blade <= 0) {
        const R = 104 * gAr(g), tgt = nearestIn(p.x, p.y, R - 6)
        if (G.ovT > 0) cd.blade = 0.2 // 千刃亂舞期間由必殺技接手
        else if (!tgt) cd.blade = 0.06 // 砍不到任何敵人：不空揮，收刀等目標（收刀 1.5 秒後的第一刀是拔刀）
        else {
            cd.blade = 0.85 * gC(g) * cdm * (G.danceT > 0 && J('dance_x') ? 0.75 : 1) / (st.aspd * (1 + (G.focA || 0)))
            const ang = Math.atan2(tgt.y - p.y, tgt.x - p.x), n = 2 + g.n, press = g.sig
            const dmg = 8 * gD(g) * (1 + 0.08 * J('sp_blade')) * awBa()
            const draw = G.stepT > 0 || G.t - (G.cutAt ?? -9) > 1.5 || (g.gx && (G.blN = (G.blN | 0) + 1) % 4 === 0) // 拔刀：瞬步後、或收刀 1.5 秒後的第一刀傷害 +80%（拔刀・極：每第 4 次出手必定拔刀）
            G.stepT = 0; G.cutAt = G.t + (n - 1) * 0.11
            faceAtk(p, ang)
            if (draw) { G.fx.push({ type: 'iai', x: p.x, y: p.y - 20, R: R * 0.9, a: ang, t: 0, life: 0.22 }); tone(2400, 0.1, 'sine', 0.04, -1500) }
            for (let i = 0; i < n; i++) G.pending.push({ t: i * 0.11, fn: () => {
                if (p.dead) return
                const a = ang + (i === 2 ? 0 : i ? 0.4 : -0.4)
                cut(a, i === 2 ? R * 1.15 : R, (i === 2 ? dmg * 1.3 : dmg) * (draw && !i ? 1.8 : 1), i & 1, i === 2 ? 1.3 : 2.1); sfx('sword-fight', 0.32, 0, 1.25 + i * 0.12)
                if (press) G.shots.push({ type: 'wave', x: p.x, y: p.y - 24, vx: Math.cos(a) * 420, vy: Math.sin(a) * 420, r: 17 * Math.min(1.6, st.area), dmg: dmg * 0.5, pierce: 999, life: 0.42, hit: new Set(), t: 0 }) // 劍壓
            } })
            awBasic(tgt, ang, R)
        }
    }
    // 月牙劍氣：貫穿的飛行劍氣
    lv = Wp.wave
    if (lv && cd.wave <= 0) {
        const tgt = nearestEnemy(p.x, p.y, 380)
        if (!tgt) cd.wave = 0.3
        else {
            const g = gwOf('wave'), ar = gAr(g), moon = g.gx
            cd.wave = 2.6 * gC(g) * cdm * (1 - 0.07 * J('wave_b'))
            const wa = J('wave_a'), dmg = 16 * gD(g) * jm('wave'), r = Math.min(80, 23 * ar * (1 + 0.08 * wa)), life = 0.85 * (1 + g.a / 200) * (1 + 0.15 * wa), ret = J('wave_x')
            const a0 = Math.atan2(tgt.y - 14 - (p.y - 24), tgt.x - p.x)
            const gh = gcap(0.25, 2.5)
            const mk = (x, y, a, k) => G.shots.push({ type: 'wave', x, y, vx: Math.cos(a) * 400, vy: Math.sin(a) * 400, r, dmg: dmg * k, pierce: 999, life, hit: new Set(), t: 0, on: () => gh(),
                boom: (ret || moon) && k === 1 ? (s) => {
                    if (moon) { G.fx.push({ type: 'cut', x: s.x, y: s.y, a: 0, R: r * 2.6, arc: TAU, g: 1, t: 0, life: 0.2 }); aoe(s.x, s.y + 14, r * 2.6, dmg, 100) } // 月華：消散時爆開
                    if (ret) mk(s.x, s.y, a + Math.PI, 0.5)
                } : null, keep: true })
            const dirs = g.n >= 2 ? [a0 - 0.32, a0, a0 + 0.32] : g.n ? [a0 - 0.18, a0 + 0.18] : [a0]; if (g.sig) dirs.push(a0 + Math.PI) // 背月
            for (const a of dirs) mk(p.x, p.y - 24, a, 1)
            faceAtk(p, a0); sfx('sword-fight', 0.45, 0, 0.9); tone(1300, 0.18, 'triangle', 0.04, -800)
        }
    }
    // 瞬影突刺：殘影沿直線突刺
    lv = Wp.thrust
    if (lv && cd.thrust <= 0) {
        const tgt = prey(p.x, p.y, 280) || nearestEnemy(p.x, p.y, 260) // 優先刺向王與精英（直線貫穿，路上的敵人一樣會中）
        if (!tgt) cd.thrust = 0.3
        else {
            const tb = J('thrust_b'), g = gwOf('thrust'), ar = gAr(g)
            cd.thrust = 3.6 * gC(g) * cdm * (1 - 0.05 * tb)
            const len = Math.min(700, 230 * ar), wid = 24 * ar * (1 + 0.15 * tb), dmg = 22 * gD(g) * jm('thrust'), tough = gE(g) * (1 + 0.15 * J('thrust_a')), sin = J('thrust_x')
            const a0 = Math.atan2(tgt.y - p.y, tgt.x - p.x), gh = gcap(0.25, 2)
            const stab = (x, y, a, k) => {
                if (p.dead) return
                const ca = Math.cos(a), sa = Math.sin(a)
                G.fx.push({ type: 'dline', x, y, a, len, wid, g: dirOf(ca, sa), t: 0, life: 0.34 })
                for (const e of lineHits(x, y - 22, a, len, wid)) { if (sin) { e.slow = Math.max(e.slow, 3); e.corr = Math.max(e.corr || 0, 3) } hitEnemy(e, dmg * k * (e.elite || e.d.boss ? tough : 1), ca, sa, 160); gh() }
                G.shake = Math.max(G.shake, 4 * k); sfx('sword-fight', 0.5 * k, 0, 1.5); tone(2000, 0.1, 'sine', 0.03, -1200)
            }
            const sx = p.x, sy = p.y
            stab(sx, sy, a0, 1); faceAtk(p, a0)
            if (g.gx) G.pending.push({ t: 0.1, fn: () => { stab(sx, sy, a0 + 0.5, 0.6); stab(sx, sy, a0 - 0.5, 0.6) } }) // 千影
            if (g.sig) { // 影襲：終點旋斬＋折返
                const ex = sx + Math.cos(a0) * len, ey = sy + Math.sin(a0) * len
                G.pending.push({ t: 0.2, fn: () => { if (p.dead) return; G.fx.push({ type: 'cut', x: ex, y: ey - 22, a: 0, R: 84 * ar, arc: TAU, g: 1, t: 0, life: 0.2 }); aoe(ex, ey, 84 * ar, dmg * 0.6, 120) } })
                G.pending.push({ t: 0.38, fn: () => stab(ex, ey, a0 + Math.PI, 0.7) })
            }
        }
    }
    // 居合斬：蓄力後的大範圍一閃
    lv = Wp.iai; g = gwOf('iai')
    if (lv && cd.iai <= 0) {
        const R = 140 * gAr(g), g2 = g
        if (!nearestEnemy(p.x, p.y, R + 10)) cd.iai = 0.3
        else {
            cd.iai = 4.6 * gC(g) * cdm * (1 - 0.07 * J('iai_a'))
            const dmg = 34 * gD(g) * jm('iai'), ch = 0.45, ib = 1 + 0.12 * J('iai_b'), two = J('iai_x'), tough = gE(g), sure = g.gx, echo = g.sig
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R, t: 0, life: ch, s: -1, g: 1, fol: 1 }); tone(400, ch, 'sine', 0.05, 1200)
            const flash = (again) => {
                if (p.dead) return
                const k0 = G.kills, hit = []
                G.fx.push({ type: 'iai', x: p.x, y: p.y - 20, R, a: rnd(-0.5, 0.5), t: 0, life: 0.32 })
                for (const e of [...G.enemies]) {
                    if (e.hp <= 0) continue
                    const dx = e.x - p.x, dy = e.y - p.y
                    if (dx * dx + dy * dy >= (R + e.r) ** 2) continue
                    G.sureCrit = sure; hitEnemy(e, dmg * (e.hp > e.maxHp * 0.5 ? ib : 1) * (e.elite || e.d.boss ? tough : 1), dx, dy, 120); G.sureCrit = 0; if (e.hp > 0) hit.push(e) // 心眼一閃：必定暴擊
                }
                addGauge(Math.min(3, hit.length * 0.3)); faceAtk(p, p.fa); G.shake = Math.max(G.shake, 7); sfx('heavy-slash', 0.8, 0, 1.3); tone(2400, 0.15, 'sine', 0.05, -1600)
                if (echo) G.pending.push({ t: 1.2, fn: () => { // 無明：延遲的第二次斬擊
                    let n = 0
                    for (const e of hit) { if (e.hp <= 0 || n >= 30) continue; n++; G.fx.push({ type: 'cut', x: e.x, y: e.y - 16 * e.scale, a: rnd(0, TAU), R: 46, arc: 2.6, g: 1, t: 0, life: 0.16 }); hitEnemy(e, dmg * 0.6, 0, 0, 0) }
                    if (n) sfx('sword-fight', 0.4, 0, 1.6)
                } })
                if (two && !again && G.kills > k0) G.pending.push({ t: 0.22, fn: () => flash(true) }) // 二之太刀
            }
            G.pending.push({ t: ch, fn: () => flash(false) })
        }
    }
    // 見切：擋下下一次傷害並反擊（實際的反擊在 hurtPlayer → parryCounter）
    lv = Wp.parry
    if (lv) {
        G.parryCd = 10 * gC(gwOf('parry')) * cdm * (1 - 0.04 * J('parry_m'))
        if (!(G.parryN > 0) && cd.parry <= 0) {
            G.parryN = 1 + (J('parry_x') ? 1 : 0); cd.parry = 0
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 60, t: 0, life: 0.35, s: -1, g: 0, fol: 1 }); tone(1200, 0.15, 'sine', 0.05, 500)
        }
        if (G.parryN > 0) cd.parry = 0 // 架式還在：不開始算冷卻
    }
    // 劍舞：環繞的靈劍
    lv = Wp.dance
    if (lv && cd.dance <= 0) {
        if (!nearestEnemy(p.x, p.y, 300)) cd.dance = 0.5
        else {
            g = gwOf('dance')
            const db = J('dance_b'), dur = 6 + g.t + 0.8 * J('dance_a')
            cd.dance = Math.max(dur + 0.5, 14 * gC(g) * cdm) // 冷卻縮減可以一路壓到「幾乎不中斷」（舊版至少間隔 2 秒，冷卻縮減在後期沒有效果）
            G.danceG = gcap(0.06, 2.5)
            G.danceT = dur; G.danceN = 2 + g.n; G.danceR = 80 * gAr(g) * (1 + 0.08 * db); G.danceA = G.danceA || 0; G.danceTick = 0; G.danceX = g.gx
            G.danceD = 7 * gD(g) * jm('dance') * (1 + 0.08 * db)
            G.fx.push({ type: 'ring', x: p.x, y: p.y - 8, R: G.danceR, t: 0, life: 0.4, s: 1, g: 4, fol: 1 }); tone(880, 0.25, 'triangle', 0.06, 400)
        }
    }
    // 斷空斬：十字斬落在生命最高的敵人身上
    lv = Wp.sever
    if (lv && cd.sever <= 0) {
        const pool = inView()
        if (!pool.length) cd.sever = 0.3
        else {
            g = gwOf('sever')
            cd.sever = 6 * gC(g) * cdm
            const R = 90 * gAr(g) * (1 + 0.1 * J('sever_b')), dmg = 40 * gD(g) * jm('sever'), tough = gE(g) * (1 + 0.15 * J('sever_a')), gh = gcap(0.6, 1.8), rift = g.sig, exe = g.gx
            const strike = (x, y, k) => {
                G.fx.push({ type: 'xslash', x, y: y - 16, R, t: 0, life: 0.42 })
                G.pending.push({ t: 0.12, fn: () => {
                    if (p.dead) return
                    for (const e of [...G.enemies]) { if (e.hp <= 0) continue; const dx = e.x - x, dy = e.y - y; if (dx * dx + dy * dy < (R + e.r) ** 2) {
                        const big = e.elite || e.d.boss, low = exe && e.hp < e.maxHp * 0.25
                        hitEnemy(e, dmg * k * (big ? tough * (low ? 1.5 : 1) : 1), dx, dy, 110); gh()
                        if (low && !big && !e.d.still && !e.shield && e.hp > 0) { e.hp = 0; addNum(e.x, e.y - 44 * e.scale, '斷界', '#ff6a5a'); killEnemy(e) } // 斷界：斬殺
                    } }
                    G.shake = Math.max(G.shake, 7 * k); sfx('heavy-slash', 0.9 * k, 0, 1.15)
                    if (rift) G.fx.push({ type: 'rift', x, y, R: R * 0.8, t: 0, life: 2, tick: 0.3, up: (f, dt) => { f.tick -= dt; if (f.tick <= 0 && f.t < f.life - 0.2) { f.tick = 0.4; aoe(f.x, f.y, f.R, dmg * 0.15 * k, 0) } } })
                } })
            }
            const top = prey(p.x, p.y, 480) || topHp(pool); strike(top.x, top.y, 1)
            if (J('sever_x') && pool.length > 1) { const o = pick(pool.filter((e) => e !== top)); G.pending.push({ t: 0.16, fn: () => strike(o.x, o.y, 0.7) }) }
            faceAtk(p, Math.atan2(top.y - p.y, top.x - p.x))
        }
    }
}
const SG_C0 = {}
function updateWeapons(dt) {
    const Wp = G.weapons, cd = G.cd, tf = afOf(G), st0 = G.C.start
    const as = G.aw ? 1 + G.aw.as / 100 : 1 // 高階強化覺醒：普攻（起始武器）出手頻率
    if (!tf) { for (const k in Wp) if (cd[k] !== undefined) cd[k] -= dt * (k === st0 ? as : 1) }
    else { const m0 = tfMul(tf.F.aspd * as), m1 = tfMul(tf.F.haste); for (const k in Wp) if (cd[k] !== undefined) cd[k] -= dt * (TF_HOLD[k] ? 1 : k === st0 ? m0 : m1) } // 變身：攻擊速度＝冷卻走得比較快（各職業的技能程式不必知道變身）
    const c0 = cd[st0]
    for (const k in Wp) SG_C0[k] = cd[k]
    if (G.cls === 'mage') { updateMage(dt); mageWeapons(dt) }
    else if (G.cls === 'archer') { updateArcher(dt); archerWeapons() }
    else if (G.cls === 'swordsman') { updateSwordsman(dt); swordsmanWeapons() }
    else { updateKnight(dt); knightWeapons() }
    for (const k in Wp) if (cd[k] > SG_C0[k] + 1e-6 && cd[k] < SG_CD) cd[k] = SG_CD // 這一幀出手了：成長疊得再高，兩次施放之間至少隔 SG_CD 秒
    if (tf && cd[st0] > c0 + 1e-6) cd[st0] = Math.max(cd[st0], TF_MIN_IV * tfMul(tf.F.aspd * as)) // 這一幀普攻出手了：下一次至少隔 TF_MIN_IV 秒（真實戰鬥時間）
}
function updateShots(dt) {
    const p = G.p
    for (let i = G.shots.length - 1; i >= 0; i--) {
        const s = G.shots[i]; s.t += dt; s.life -= dt
        if (s.type === 'orb' && s.tgt && s.tgt.hp > 0) { // 輕微追蹤
            const dx = s.tgt.x - s.x, dy = s.tgt.y - 14 * s.tgt.scale - s.y, d = Math.hypot(dx, dy) || 1, k = Math.min(1, dt * 7)
            s.vx += ((dx / d) * 430 - s.vx) * k; s.vy += ((dy / d) * 430 - s.vy) * k
        }
        if (s.home && s.only && s.only.hp > 0) { // 鎖定箭的輕微追蹤（爆裂箭）
            const dx = s.only.x - s.x, dy = s.only.y - 14 * s.only.scale - s.y, d = Math.hypot(dx, dy) || 1, k = Math.min(1, dt * 6)
            s.vx += ((dx / d) * s.home - s.vx) * k; s.vy += ((dy / d) * s.home - s.vy) * k
        }
        s.x += s.vx * dt; s.y += s.vy * dt
        if (s.up) s.up(s, dt)
        if (!s.nohit) for (const e of G.enemies) {
            if (e.hp <= 0 || s.hit.has(e) || (s.only && s.only !== e && s.only.hp > 0)) continue // only：鎖定高價值目標的箭會越過其他敵人（目標倒下後恢復一般判定）
            const dx = e.x - s.x, dy = e.y - 14 * e.scale - s.y
            if (dx * dx + dy * dy < (e.r + s.r) ** 2) {
                if (s.boom && !s.keep) { s.life = 0; break } // 命中即引爆（爆裂箭、寒霜箭）
                if (s.type === 'orb') {
                    sprFx('explosion', s.x, s.y, 0.45, { s: s.R / 30 }); aoe(s.x, s.y + 14, s.R, s.dmg, 110); tone(200, 0.12, 'triangle', 0.04, -100); s.life = 0
                    if (s.x2) { const x = s.x, y = s.y, R = s.R, d = s.dmg * 0.5; G.pending.push({ t: 0.16, fn: () => { sprFx('explosion', x, y, 0.4, { s: R / 26 }); aoe(x, y + 14, R * 1.15, d, 60) } }) } // 奧術連爆
                    break
                }
                s.hit.add(e); hitEnemy(e, s.dmg, s.vx, s.vy, 110); if (s.on) s.on(e)
                if (--s.pierce < 0) { s.life = 0; s.spent = 1; break }
            }
        }
        if (s.life <= 0) { G.shots.splice(i, 1); if (s.boom && !s.spent) s.boom(s) } // boom：命中或飛到盡頭時觸發
    }
    for (let i = G.eshots.length - 1; i >= 0; i--) {
        const s = G.eshots[i]; s.life -= dt; s.x += s.vx * dt; s.y += s.vy * dt
        const dx = p.x - s.x, dy = p.y - 22 - s.y, hr = s.hr || 16
        if (dx * dx + dy * dy < hr * hr && !p.dead) { if (p.dashT <= 0) { hurtPlayer(s.dmg, 'shot'); s.life = 0 } }
        if (s.life <= 0) G.eshots.splice(i, 1)
    }
}

// ───────────────────────── enemies ─────────────────────────
const grid = new Map()
// 怪物的攻擊行為（調整戰鬥壓力時改這裡的數值，不用動 AI 流程）
// 遠程：range 開始射擊的距離、cd 射擊間隔（秒，再除以難度的攻擊速度）、arrow／soul 投射物速度、lead 預判玩家走向的比例（0 = 只瞄現在的位置）
const RANGED = { range: 340, cd: 2.0, cdElite: 1.0, arrow: 270, soul: 225, lead: 0.4 }
// 近戰撲擊：進入 reach 距離後先停下蓄力（wind 秒，播攻擊動作），再朝「蓄力開始時鎖定的方向」衝出去；玩家側移或翻滾就躲得開。
//   fast = 快速近戰怪（刀疤兔、食屍鬼）：撲得更遠更快，追擊時會預判玩家的走向並從兩側包抄。
//   同時撲擊的一般怪最多 3 + 難度 隻（MEL.max），避免一整群同時撲上來變成躲不掉的傷害；精英不佔名額、冷卻更短、撲得更遠。
//   落單在畫面外的近戰怪會加速（catchUp）趕上來。
const LUNGE = { reach: 78, reachFast: 122, wind: 0.36, windFast: 0.28, v: 300, vFast: 370, cd: 3.4, cdFast: 2.5, eliteCd: 0.6, eliteReach: 26, catchUp: 1.3, flank: 0.38, lead: 0.45 }
const MEL = { vx: 0, vy: 0, far: 0, n: 0, max: 3 }
function meleeAI(e, dt, d, dx, dy, mv) {
    const p = G.p, fast = e.d.fast
    if (e.lg) {
        e.lgT -= dt; if (e.atk > 0) e.atk -= dt * e.lgA
        if (e.slow > 0 && e.lg === 1) { e.lg = 0; e.atk = 0 } // 被緩速打斷蓄力
        else if (e.lg === 1) { MEL.vx = MEL.vy = 0; if (e.lgT <= 0) { e.lg = 2; e.lgT = e.lgD } return }
        else { MEL.vx = e.lgX * e.lgV; MEL.vy = e.lgY * e.lgV; if (e.lgT <= 0) { e.lg = 0; e.atk = 0 } return }
    }
    if (e.lgCd > 0) e.lgCd -= dt * (e.fren > 0 ? 2 : 1)
    const reach = (fast ? LUNGE.reachFast : LUNGE.reach) + e.r + (e.elite ? LUNGE.eliteReach : 0)
    if (e.lgCd <= 0 && d < reach && d > e.r + 18 && e.slow <= 0 && !p.dead && (e.elite || MEL.n < MEL.max)) {
        const wind = (fast ? LUNGE.windFast : LUNGE.wind) / G.df.aspd, v = (fast ? LUNGE.vFast : LUNGE.v) * (e.elite ? 1.12 : 1)
        const tx = dx + (p.mvx || 0) * wind * (fast ? LUNGE.lead : 0), ty = dy + (p.mvy || 0) * wind * (fast ? LUNGE.lead : 0), td = Math.hypot(tx, ty) || 1
        e.lg = 1; e.lgT = wind; e.lgX = tx / td; e.lgY = ty / td; e.lgV = v; e.lgD = (reach + 12) / v
        e.lgCd = (fast ? LUNGE.cdFast : LUNGE.cd) * rnd(0.85, 1.25) * (e.elite ? LUNGE.eliteCd : 1) / G.df.aspd
        e.atk = 0.4; e.lgA = 0.4 / (wind + e.lgD); e.dir = dirOf(tx, ty)
        if (!e.elite) MEL.n++
        MEL.vx = MEL.vy = 0; return
    }
    if (d > MEL.far) mv *= LUNGE.catchUp
    if (fast && d > 110) { // 攔截＋包抄：瞄準玩家前方，並各自偏向一側繞過去
        const k = Math.min(d / 300, 0.6) * LUNGE.lead, tx = dx + (p.mvx || 0) * k, ty = dy + (p.mvy || 0) * k, a = Math.atan2(ty, tx) + e.side * LUNGE.flank * Math.min(1, (d - 110) / 160)
        MEL.vx = Math.cos(a) * mv; MEL.vy = Math.sin(a) * mv; return
    }
    MEL.vx = (dx / d) * mv; MEL.vy = (dy / d) * mv
}
function updateEnemies(dt) {
    const p = G.p, far = viewR() + 420
    MEL.far = viewR() * 0.8; MEL.n = 0; MEL.max = 3 + G.dfi
    for (const e of G.enemies) if (e.lg && !e.elite) MEL.n++
    grid.clear()
    if (G.fields.length) fieldsTick(dt)
    for (let i = G.enemies.length - 1; i >= 0; i--) {
        const e = G.enemies[i]
        if (e.hp <= 0) { G.enemies.splice(i, 1); continue }
        e.at += dt; if (e.hurt > 0) e.hurt -= dt; if (e.slow > 0) e.slow -= dt
        if (e.corr > 0) e.corr -= dt
        if (e.burn > 0) { // 燃燒：每 0.5 秒跳一次傷害
            e.burn -= dt; e.burnAcc += dt
            if (e.burnAcc >= 0.5) { e.burnAcc -= 0.5; hitEnemy(e, e.burnD, 0, 0, 0, '#ff9a4a'); if (e.hp <= 0) { G.enemies.splice(i, 1); continue } }
        }
        let dx = p.x - e.x, dy = p.y - e.y; const d = Math.hypot(dx, dy) || 1
        if (d > far && !e.d.boss && !e.d.still && !e.d.raid) { if (e.fixed) { e.hp = 0; G.enemies.splice(i, 1); continue } const [nx, ny] = ringPos(viewR()); e.x = nx; e.y = ny; continue }
        let mv = e.spd * (e.slow > 0 ? 0.45 : 1); if (e.fren > 0) { e.fren -= dt; mv *= 1.3 } // 國王號令：附近的部下短時間加速
        let vx = (dx / d) * mv, vy = (dy / d) * mv
        if (e.freeze > 0) { e.freeze -= dt; vx = vy = 0 }
        else if (e.fixed) { vx = e.fixed.vx; vy = e.fixed.vy; e.fixed.life -= dt; if (e.fixed.life <= 0) e.fixed = null }
        else if (e.d.raid) { vx = vy = 0; RAID.ent(e, dt) } // 多人團本：位置由主控端同步
        else if (e.d.ai === 'lich') [vx, vy] = lichAI(e, dt, d, vx, vy)
        else if (e.lord) [vx, vy] = lordAI(e, dt, d, dx, dy, vx, vy)
        else if (e.d.boss) [vx, vy] = bossAI(e, dt, d, vx, vy)
        else if (e.d.ranged) {
            e.shootT -= dt; if (e.atk > 0) e.atk -= dt
            if (d < RANGED.range) {
                if (d > 150) { vx *= 0.15; vy *= 0.15 } else { vx *= -0.6; vy *= -0.6 }
                if (e.shootT <= 0 && !p.dead) {
                    e.shootT = (e.elite ? RANGED.cdElite : RANGED.cd) / G.df.aspd; e.atk = 0.4
                    const sv = e.d.shot === 'soul' ? RANGED.soul : RANGED.arrow, ld = Math.min(d / sv, 1.2) * RANGED.lead // 稍微預判玩家的走向（只預判一部分：改變方向或翻滾就躲得開）
                    const a = Math.atan2(p.y + (p.mvy || 0) * ld - 22 - (e.y - 20), p.x + (p.mvx || 0) * ld - e.x)
                    if (e.d.shot === 'soul') G.eshots.push({ type: 'soul', x: e.x, y: e.y - 26, vx: Math.cos(a) * sv, vy: Math.sin(a) * sv, a, dmg: e.dmg * 1.3, life: 2.8, r: 6, hr: 15 })
                    else G.eshots.push({ x: e.x, y: e.y - 20, vx: Math.cos(a) * sv, vy: Math.sin(a) * sv, a, dmg: e.dmg * 1.3, life: 2.6 })
                }
            }
        }
        else if (!e.d.still && e.dmg > 0) { meleeAI(e, dt, d, dx, dy, mv); vx = MEL.vx; vy = MEL.vy }
        e.kx *= Math.pow(0.002, dt); e.ky *= Math.pow(0.002, dt)
        e.x += (vx + e.kx) * dt; e.y += (vy + e.ky) * dt
        if (e.freeze <= 0 && (e.d.ranged ? true : (vx || vy))) e.dir = e.d.ranged && d < RANGED.range ? dirOf(dx, dy) : dirOf(vx, vy)
        // contact
        if (!p.dead && d < e.r + 13 && e.state !== 'wind' && e.dmg > 0 && !(e.stun > 0) && !e.noTouch) hurtPlayer(e.dmg, 'touch') // 虛弱中的王不會碰傷玩家；霸王衝鋒的傷害另外判定、收招時可以貼身反擊
        const key = ((e.x / 36) | 0) * 100003 + ((e.y / 36) | 0)
        const cell = grid.get(key); if (cell) cell.push(e); else grid.set(key, [e])
    }
    // separation (same-cell pairs: cheap and good enough for a horde)
    for (const cell of grid.values()) {
        const n = cell.length; if (n < 2) continue
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
            const a = cell[i], b = cell[j]; let dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 0.01, min = (a.r + b.r) * 0.9
            if (d < min) { const push = (min - d) * 0.5 / d; dx *= push; dy *= push; if (!a.d.boss && !a.d.still) { a.x -= dx; a.y -= dy } if (!b.d.boss && !b.d.still) { b.x += dx; b.y += dy } }
        }
    }
}
function bossAI(e, dt, d, vx, vy) {
    const p = G.p
    e.slamCd -= dt
    if (!e.summoned && e.hp < e.maxHp * 0.5) {
        e.summoned = true; banner('王的怒吼'); sfx('monster-landing', 1, 0); G.shake = 10
        const n = N(e.tier === 2 ? 22 : 14), mt = (e.d.minion || ['goblin', 'warrior'])[e.tier === 2 ? 1 : 0]
        for (let i = 0; i < n; i++) { const a = (i / n) * TAU; spawnEnemy(mt, { at: [e.x + Math.cos(a) * 150, e.y + Math.sin(a) * 120] }) }
    }
    if (e.state === 'chase') {
        if (e.slamCd <= 0 && d < 230) {
            e.state = 'wind'; e.stT = 0; e.windLen = (e.summoned ? 0.8 : 1.05) / Math.sqrt(G.df.aspd)
            const R = (e.tier === 2 ? 190 : 150)
            // slam lands where the player is heading: forces a dodge
            e.tx = e.x + (p.x - e.x) * 0.75; e.ty = e.y + (p.y - e.y) * 0.75
            e.tg = { x: e.tx, y: e.ty, R, t: 0, life: e.windLen }; G.telegraphs.push(e.tg); if (SPEC.on && SPEC.tg.length < 80) SPEC.tg.push(e.tg)
            e.dir = dirOf(p.x - e.x, p.y - e.y)
        }
        return [vx, vy]
    }
    if (e.state === 'wind') {
        e.stT += dt
        // leap toward the target point
        e.x += (e.tx - e.x) * Math.min(1, dt * 2.2); e.y += (e.ty - e.y) * Math.min(1, dt * 2.2)
        if (e.stT >= e.windLen) {
            e.state = 'recover'; e.stT = 0; e.slamCd = (e.summoned ? 3.2 : 5) * G.df.boss
            sfx('heavy-slash', 1, 0); sfx('monster-landing', 0.9, 0); G.shake = 12
            G.fx.push({ type: 'quake', x: e.tg.x, y: e.tg.y, R: e.tg.R, t: 0, life: 0.4 })
            if (Math.hypot(p.x - e.tg.x, (p.y - e.tg.y) / 0.7) < e.tg.R) hurtPlayer(e.dmg * 1.6, 'slam')
            // 地獄：重擊後向四周擴散的餘震
            for (let i = 0, n = G.df.after, a0 = rnd(0, TAU); i < n; i++) { const a = a0 + (i / n) * TAU; hazard(e.tg.x + Math.cos(a) * e.tg.R * 1.4, e.tg.y + Math.sin(a) * e.tg.R, e.tg.R * 0.6, 0.75 + i * 0.1, e.dmg) }
        }
        return [0, 0]
    }
    e.stT += dt; if (e.stT > 0.5) e.state = 'chase'
    return [0, 0]
}

// ───────────────────────── 終焉・哥布林霸王（哥布林之夜終局王） ─────────────────────────
// 力量型的王：每一招都是「蓄力（地上先畫出範圍）→ 判定（照畫出來的範圍）→ 收招（站著不動，可以反擊）」，沒有鎖血、沒有無敵，火力夠可以直接跨過階段。
//   100–70%　毀滅跳躍（圓形落點）、王者橫掃（扇形，蓄力到一半鎖定方向，繞到側面或背後就躲開）
//   70–30%　 國王號令（怒吼叫來部下，附近的怪短時間加速）、蠻王衝鋒（直線；引牠撞上樹或岩石 → 暈眩 3 秒、受到的傷害 +50%）
//   <30%　　 國王之怒：移動、蓄力、冷卻都變快（不回血、不無敵）
// 數值都在 LORD：dmg = 王的攻擊力倍率（傷害照一般的防禦公式結算）、cd 冷卻（再乘難度的 boss）、wind 蓄力秒數（再除以 √aspd）、rec 收招秒數。
const LORD_HP = 12000 // 基礎血量（× 難度 1／2／4）
const LORD = {
    jump: { cd: 6.5, wind: 1.15, R: 175, dmg: 1.75, rec: 1.1, reach: 340, leap: 300, lead: 0.35 },
    sweep: { cd: 4.5, wind: 0.9, lock: 0.45, R: 205, arc: 0.96, dmg: 0.95, rec: 0.9, reach: 150 },
    charge: { cd: 11, cdMin: 9, wind: 0.95, v: 620, len: 580, wid: 52, dmg: 1.35, rec: 0.9, near: 150, far: 540, stun: 3 },
    roar: { cd: 24, wind: 0.8, n: 10, n2: 6, R: 520, fren: 7, cap: 260 },
    roarHp: 0.7, rageHp: 0.3, gcd: 1.5, rageSpd: 1.25, rageK: 0.8, rageCd: 0.7
}
function lordInit(e) {
    e.lord = true; e.cds = { jump: 2.5, sweep: 1.5, charge: 4, roar: 0 }; e.gcd = 1.5; e.act = null
    e.stun = 0; e.vuln = 0; e.rage = false; e.roared = 0; e.z = 0; e.noTouch = false
}
function lordTg(e, tg) { tg.own = e.id; return tg }
function lordEnd(e, rec) { const a = e.act; a.st = 2; a.t = 0; a.rec = rec * (e.m && e.m.furyT > 0 ? GK.furyRec : 1); e.state = 'recover'; e.stT = 0; e.noTouch = true }
function lordAI(e, dt, d, dx, dy, vx, vy) {
    const p = G.p, L = LORD, hpK = e.hp / e.maxHp, F = G.df, m = e.m // m：自主戰鬥（gk*，Beta 演習的 AI 版才有）；沒有 m 的霸王完全照原本的固定流程
    if (m) gkSense(e, m, dt, d, dx, dy)
    if (e.vuln > 0) e.vuln -= dt
    if (e.stun > 0) { // 撞上障礙物：暈眩＋虛弱，不移動、不攻擊
        e.stun -= dt; e.hurt = Math.max(e.hurt, 0.15); e.noTouch = true
        if (e.stun <= 0) { e.vuln = 0; e.gcd = 0.8; e.noTouch = false; lichName(e, e.rage ? '狂暴' : ''); if (m) gkWake(e, m) }
        return [0, 0]
    }
    for (const k in e.cds) e.cds[k] -= dt
    e.gcd -= dt
    const fu = !!m && m.furyT > 0, tk = (e.rage ? L.rageK : 1) * (fu ? GK.furyWind : 1) / Math.sqrt(F.aspd), ck = (e.rage ? L.rageCd : 1) * F.boss
    const a = e.act
    if (a) {
        a.t += dt
        if (a.st === 2) { e.stT = a.t; if (a.t >= a.rec) { e.act = null; e.state = 'chase'; e.noTouch = false; e.gcd = L.gcd * (e.rage ? L.rageCd : 1) * Math.sqrt(F.boss) * (m ? gkGcd(m) : 1) } return [0, 0] }
        if (a.k === 'jump') {
            e.stT = a.t
            const k = clamp((a.t - a.wind * 0.3) / (a.wind * 0.7), 0, 1), s = k * k * (3 - 2 * k) // 前 30% 蹲下蓄力，之後躍起，落點就是地上的紅圈
            e.x = a.x0 + (a.tx - a.x0) * s; e.y = a.y0 + (a.ty - a.y0) * s; e.z = Math.sin(Math.PI * k) * 120
            if (a.t >= a.wind) {
                e.x = a.tx; e.y = a.ty; e.z = 0
                sfx('heavy-slash', 1, 0); sfx('monster-landing', 1, 0); G.shake = 15
                G.fx.push({ type: 'gquake', x: a.tx, y: a.ty, R: L.jump.R, t: 0, life: 0.6, seed: e.id + (G.t | 0) })
                G.fx.push({ type: 'ring', x: a.tx, y: a.ty, R: L.jump.R * 1.5, t: 0, life: 0.45, s: 1, g: 4 })
                { const inR = !p.dead && Math.hypot(p.x - a.tx, (p.y - a.ty) / 0.7) < L.jump.R; if (m) gkOut(e, m, 'jump', inR); if (inR) hurtPlayer(e.dmg * L.jump.dmg, 'slam') }
                for (let i = 0, n = F.after, a0 = rnd(0, TAU); i < n; i++) { const an = a0 + (i / n) * TAU; hazard(a.tx + Math.cos(an) * L.jump.R * 1.4, a.ty + Math.sin(an) * L.jump.R, L.jump.R * 0.6, 0.75 + i * 0.1, e.dmg) } // 地獄：餘震
                lordEnd(e, L.jump.rec)
            }
            return [0, 0]
        }
        if (a.k === 'sweep') {
            e.stT = a.t
            if (!a.locked) { // 蓄力前段跟著玩家轉，到一半鎖定方向（之後繞到側面或背後就打不到）
                a.ang = Math.atan2(dy / 0.7, dx); a.tg.a = a.ang; e.dir = dirOf(dx, dy)
                if (a.t >= a.wind * L.sweep.lock) { a.locked = true; if (SPEC.on && SPEC.tg.length < 80) SPEC.tg.push(Object.assign({}, a.tg, { life: a.wind - a.t })) }
            }
            if (a.t >= a.wind) {
                sfx('heavy-slash', 1, 0, 0.8); G.shake = Math.max(G.shake, 9)
                G.fx.push({ type: 'gsweep', x: e.x, y: e.y, R: L.sweep.R, a: a.ang, arc: L.sweep.arc, t: 0, life: 0.32 })
                const sx = p.x - e.x, sy = (p.y - e.y) / 0.7; let da = Math.atan2(sy, sx) - a.ang; da = Math.atan2(Math.sin(da), Math.cos(da))
                const inS = !p.dead && Math.hypot(sx, sy) < L.sweep.R && Math.abs(da) < L.sweep.arc
                if (m) gkOut(e, m, 'sweep', inS)
                if (inS) hurtPlayer(e.dmg * L.sweep.dmg, 'slam')
                else if (m && gkTurn(e, m, sx, sy, tk)) return [0, 0] // 回身斬：看到玩家繞到側面／背後才接（自己的扇形預警）
                lordEnd(e, L.sweep.rec)
            }
            return [0, 0]
        }
        if (a.k === 'charge') {
            if (a.st === 0) { // 蓄力：方向在起手時就鎖定，地上畫出整條路徑
                e.stT = a.t
                if (a.t >= a.wind) { a.st = 1; a.dist = 0; a.hit = false; a.puff = 0; e.state = 'chase'; e.noTouch = true; a.skip = lordProps(e, 0); sfx('monster-landing', 0.8, 0, 1.3) }
                return [0, 0]
            }
            // 衝鋒中
            const C = L.charge; a.dist += C.v * dt; e.at += dt * 1.5
            if ((a.puff -= dt) <= 0) { a.puff = 0.07; G.fx.push({ type: 'puff', x: e.x - a.ux * 20 + rnd(-10, 10), y: e.y + rnd(-4, 6), c: 'rgba(196,176,140,0.55)', t: 0, life: 0.45 }) }
            const rx = p.x - e.x, ry = p.y - e.y, al = rx * a.ux + ry * a.uy, pe = Math.abs(rx * a.uy - ry * a.ux)
            if (!a.hit && !p.dead && pe < C.wid && al > -30 && al < 44 && p.dashT <= 0 && !(p.god > 0) && !(p.binv > 0)) { a.hit = true; hurtPlayer(e.dmg * C.dmg, 'slam') } // 無敵或剛吃過重擊時不算用掉：衝過去之前恢復就會被撞到
            const hitO = a.dist > 30 ? lordProps(e, 1, a.skip) : null
            if (hitO) { lordCrash(e, hitO, a); return [0, 0] }
            if (a.dist >= C.len) { if (m) gkOut(e, m, 'charge', a.hit); lordEnd(e, C.rec); return [0, 0] }
            return [a.ux * C.v, a.uy * C.v]
        }
        if (m && gkAct(e, m, a, dt)) return [0, 0] // 回身斬、擲石
        // roar／rage：站著怒吼
        e.stT = a.t
        if (a.t >= a.wind) { if (a.k === 'roar') lordRoar(e); lordEnd(e, 0.5) }
        return [0, 0]
    }
    e.noTouch = false; e.z = 0
    if (!e.rage && hpK < L.rageHp) { // 國王之怒：只是一聲怒吼的時間，沒有無敵
        e.rage = true; e.spd *= L.rageSpd; e.act = { k: 'rage', t: 0, st: 0, wind: 0.6 }; e.state = 'wind'; e.stT = 0; e.windLen = 0.6
        lichName(e, '狂暴'); if (m) { gkTag(e, m); gkSay(e, m, 'rage', 3) } banner('國王之怒：霸王陷入狂暴！'); G.shake = 12; sfx('monster-landing', 1, 0, 0.7); tone(90, 0.7, 'sawtooth', 0.1, 160)
        for (let i = 0; i < 2; i++) G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 150 + i * 90, t: 0, life: 0.5 + i * 0.2, s: 1, g: 4 })
        return [0, 0]
    }
    if (m && gkIdle(e, m)) return [0, 0] // 喘息、得意：站著不動的破綻
    if (e.gcd <= 0 && !p.dead) {
        const ph2 = hpK < L.roarHp
        let k = ''
        if (m) k = gkChoose(e, m, d, dx, dy, ph2)
        else if (ph2 && e.cds.roar <= 0) k = 'roar'
        else if (ph2 && e.cds.charge <= 0 && d > L.charge.near && d < L.charge.far) k = 'charge'
        else if (e.cds.sweep <= 0 && d < L.sweep.reach) k = 'sweep'
        else if (e.cds.jump <= 0 && d < L.jump.reach) k = 'jump'
        if (k === 'rock') { gkRock(e, m, tk, d, dx, dy); return [0, 0] }
        if (k === 'leap' || k === 'eat') { gkDef(e, m, k, tk, d, dx, dy); return [0, 0] }
        if (k) {
            const S = L[k], wind = S.wind * tk, A = (e.act = { k, t: 0, st: 0, wind })
            e.state = 'wind'; e.stT = 0; e.windLen = wind; e.dir = dirOf(dx, dy)
            e.cds[k] = k === 'charge' ? Math.max(S.cdMin, S.cd * ck) : k === 'roar' ? S.cd : S.cd * ck
            if (k === 'jump') {
                const ld = m ? m.lead : S.lead, lx = dx + (m ? m.vx : p.mvx || 0) * ld, ly = dy + (m ? m.vy : p.mvy || 0) * ld, ll = Math.hypot(lx, ly) || 1, r = Math.min(ll, S.leap); A.x0 = e.x; A.y0 = e.y; A.tx = e.x + (lx / ll) * r; A.ty = e.y + (ly / ll) * r // 落點稍微預判玩家的走向
                lordTg(e, tgAdd(A.tx, A.ty, S.R, wind, 0))
                G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 90, s: -1, g: 4, t: 0, life: wind * 0.3 }); tone(160, wind * 0.3, 'sawtooth', 0.05, 240)
            } else if (k === 'sweep') {
                A.ang = Math.atan2(dy / 0.7, dx); A.locked = false
                A.tg = lordTg(e, { x: e.x, y: e.y, R: S.R, t: 0, life: wind, c: 0, k: 1, a: A.ang, w: S.arc }); G.telegraphs.push(A.tg) // 鎖定方向後才送給觀眾（見上）
                tone(220, wind, 'sawtooth', 0.04, 330)
            } else if (k === 'charge') {
                A.ux = dx / d; A.uy = dy / d
                lordTg(e, tgAdd(e.x, e.y, 60, wind + 0.35, 0, { k: 2, a: Math.atan2(A.uy, A.ux), w: S.wid, len: S.len }))
                banner('蠻王衝鋒！'); tone(120, wind, 'square', 0.05, 380)
            } else {
                banner('國王號令'); G.shake = Math.max(G.shake, 8); sfx('monster-landing', 0.9, 0, 0.8); tone(140, wind, 'sawtooth', 0.07, 60)
                for (let i = 0; i < 3; i++) G.pending.push({ t: i * 0.22, fn: () => { if (e.hp > 0) G.fx.push({ type: 'ring', x: e.x, y: e.y - 20, R: 260, t: 0, life: 0.55, s: 1, g: 4 }) } })
            }
            return [0, 0]
        }
    }
    return m ? gkMove(e, m, dt, d, dx, dy, vx, vy) : [vx, vy]
}
// 王附近的地圖障礙物（和玩家的移動碰撞同一個橢圓公式）。mode 0：回傳目前重疊的（衝鋒起跑時已經踩在裡面的不算撞擊）；mode 1：回傳第一個撞到的
function lordProps(e, mode, skip) {
    const cx = Math.floor(e.x / CHUNK), cy = Math.floor(e.y / CHUNK), out = mode ? null : new Set()
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of chunkProps(cx + a, cy + b)) {
        const d = Math.hypot(e.x - o.x, (e.y - o.y) * 1.6)
        if (d < o.t.r + 28) { if (!mode) out.add(o.x + ',' + o.y); else if (!skip || !skip.has(o.x + ',' + o.y)) return o }
    }
    return out
}
function lordCrash(e, o, a) {
    const C = LORD.charge
    e.x -= a.ux * 16; e.y -= a.uy * 16 // 退回障礙物外面一點，不會卡在裡面
    e.act = null; e.state = 'chase'; e.stun = e.vuln = C.stun; e.noTouch = true; e.z = 0; e.gcd = 0.8
    for (const t of G.telegraphs) if (t.own === e.id) t.life = t.t
    const x = (e.x + o.x) / 2, y = (e.y + o.y) / 2
    G.fx.push({ type: 'gcrash', x, y: y - 20, R: 90, a: Math.atan2(a.uy, a.ux), t: 0, life: 0.6, seed: e.id + (G.t | 0) })
    sprFx('shock', x, y - 30, 0.5, { s: 1.5, f1: 12 }); G.shake = 18
    sfx('monster-landing', 1, 0, 0.75); sfx('heavy-slash', 0.9, 0, 0.6); tone(90, 0.5, 'sawtooth', 0.12, -40)
    lichName(e, '虛弱'); if (e.m) gkCrash(e, e.m); banner('霸王撞上障礙物！暈眩 3 秒，全力輸出'); addNum(e.x, e.y - 110, '暈眩', '#ffd04a', true)
}
// 國王號令：叫來部下（有上限、不給永久資源），附近的怪短時間加速、更常撲擊
function lordRoar(e) {
    const R = LORD.roar, n = G.enemies.length < R.cap ? N(e.roared ? R.n2 : R.n) : 0
    e.roared++
    for (let i = 0; i < n; i++) {
        const an = (i / n) * TAU + 0.3, x = e.x + Math.cos(an) * 160, y = e.y + Math.sin(an) * 125
        const m = spawnEnemy(i % 3 === 2 ? 'warrior' : 'goblin', { at: [x, y] }); m.sum = true
        G.fx.push({ type: 'puff', x, y: y - 10, c: 'rgba(200,180,140,0.6)', t: 0, life: 0.5 })
    }
    for (const o of G.enemies) if (!o.d.boss && !o.d.still && o.hp > 0 && Math.hypot(o.x - e.x, o.y - e.y) < R.R) o.fren = R.fren
    G.fx.push({ type: 'ring', x: e.x, y: e.y, R: R.R, t: 0, life: 0.7, s: 1, g: 4 })
}

// ───────────────────────── 哥布林霸王・自主戰鬥（BOSS AI 實驗，Beta 演習限定） ─────────────────────────
// 做法：「感知 → 情緒 → 評分選招」疊在原本的狀態機（lordAI）上，不是另一套引擎。原本的招式、預警、判定、血量與傷害都不變；
//   e.m（mind）只在 Beta 演習的 AI 版才建立，沒有 e.m 的霸王一行都不會跑到這裡。
// 感知（gkSense，每秒 4 次＝牠的反應速度；只讀「已經發生、畫面上看得到」的事）：
//   玩家的走向（位置取樣）、繞圈（繞著牠轉的角速度）、距離、翻滾、喝藥水、殘血、自己短時間掉了多少血。不讀搖桿、冷卻或任何還沒發生的操作。
// 情緒：怒氣 fury（招式落空、被放風箏會累積；打中玩家會消氣）→ 滿了「暴怒」：出手更快更密、不看路就衝鋒、收招更久，結束後喘息（破綻）
//       警戒 wary（撞過障礙物之後）→ 衝鋒前先看路線上有沒有障礙物（視力依個性只看得到一部分距離），被擋住就橫移找路線或改用別招
//       得意（打中之後，依個性）→ 站著嘲笑＝自己送的破綻
// 決策（gkChoose）：每個可用的招式算分＝距離適合度 × 個性偏好 × 這一場的命中記憶（常被躲掉的招少用、打得中的多用）× 重複懲罰＋一點隨機，取最高。
//   毀滅跳躍的落點有三種預判量（腳下／稍微預判／大幅截前），哪一種打得中就多用哪一種。
// 新招（都是「起手 → 預警 → 照畫出來的範圍判定 → 收招」，預警一旦畫出來就不會取消）：
//   回身斬 turn：橫掃被繞到側面／背後躲掉時，可能立刻轉身補一刀（自己的扇形預警；收招比橫掃久）
//   擲石 rock：玩家一直保持遠距離時，朝牠看到的走向丟石頭（圓形預警）
// 個性（每場隨機，或演習時指定）：暴躁 hot／狡猾 sly／傲慢 proud，只改上面的參數。
// 對話（gkSay）：每一句都由上面的感知、情緒或決策觸發（GK_SAY 的鍵就是觸發原因），有全域間隔、同類冷卻、不連續重複同一句。
// 成本：每幀只有幾個計時器遞減；感知每秒 4 次、決策約每 1～2 秒一次，都是常數時間；看路線只在「警戒中而且要衝鋒」時掃 2～6 個地圖區塊。
//   記憶是固定大小的一個物件（不隨戰鬥時間成長）；沒有任何網路請求。
const GK = {
    see: 0.25, burst: 0.07, // 感知間隔（秒）；2 秒內掉血超過這個比例算「被爆發」
    turn: { wind: 0.7, R: 185, arc: 0.85, dmg: 0.8, rec: 1.3 },
    rock: { cd: 7, wind: 0.85, fly: 0.6, R: 92, dmg: 1, rec: 0.7, min: 300, max: 640, lead: 0.6 },
    furyWind: 0.88, furyGcd: 0.6, furyRec: 1.3, furySpd: 1.12, pant: 1.5, calm: 8, // 暴怒：蓄力 ×0.88、出手間隔 ×0.6、收招 ×1.3、移動 ×1.12；結束後喘息 1.5 秒，8 秒內不會再暴怒
    press: 7, pressSpd: 1.15, lane: 2.5, laneCd: 9, gloat: 1.5, gloatCd: 16,
    leads: [0, 0.35, 0.8],
    // ── 新版（m.v2）：自主生存。都有冷卻與次數上限、都能被反制，沒有鎖血與無敵 ──
    hp2: [1.25, 1.5, 1.7], // 生命倍率（普通／困難／地獄；再乘難度原本的倍率）。新節奏早 60 秒出王，王戰多出來的時間以「整場總時間和現在差不多」為準；
    //   普通是新手與裝備不足的玩家在打，加得少；困難／地獄是有裝備的玩家在打（原版最容易被秒殺），加得多。不看玩家的裝備或輸出動態調整
    // 格擋：架起巨斧 up 秒後生效，維持 hold 秒；方向在架起時鎖定。正面（±arc）受到的傷害 ×(1−cut)。
    //   兩種破法：正面硬打，累積到 pool（最大生命的比例）→ 架勢被打破；或繞到側面／背後打到 back → 破防。破防＝暈眩＋虛弱 brk 秒（傷害 ×1.5）。
    //   方向會慢慢跟著玩家轉（turn）。撐完沒被打破 → 反擊斬（自己的扇形預警）。pain：每秒掉血超過最大生命的這個比例才會想擋；被硬打破過就越來越少擋（mem.guard）
    guard: { cd: 15, up: 0.35, hold: 2.4, arc: 1.25, cut: 0.65, pool: 0.07, back: 0.01, brk: 2, brkF: 1.1, turn: 0.55, pain: 0.01, near: 430 }, // turn：格擋中每秒能轉向的弧度（很慢：貼近才繞得過去，站遠的繞不到背後） // brk：被繞背破防（暈眩＋虛弱）的秒數　brkF：被正面硬打破只是踉蹌這麼久（不虛弱）——靠走位繞背的獎勵比靠蠻力大
    counter: { wind: 0.62, R: 215, arc: 1.0, dmg: 1.15, rec: 1.25 },
    // 後躍：被貼身 near 秒而且正在挨打 → 往後跳開 dist（不造成傷害），落地後馬上接擲石或衝鋒
    leap: { cd: 18, wind: 0.4, fly: 0.45, dist: 280, near: 2.5, pain: 0.008 },
    // 啃肉：生命低於 hp 才會想吃，一場最多 n 次。掏肉 wind 秒＋進食 dur 秒，每秒回復最大生命的 rate；
    //   從掏肉開始累積打掉 cut（最大生命的比例）→ 嗆到：暈眩＋虛弱 stun 秒，沒吃到的不回
    eat: { cd: 22, n: 2, hp: 0.62, wind: 0.7, dur: 3.2, rate: 0.02, cut: 0.014, stun: 1.8 },
    // fg 每次落空累積的怒氣　furyDur 暴怒秒數　wary 撞一次之後警戒幾秒　eye 看得到衝鋒路線的幾成　gloat 打中後得意的機率　turn 回身斬的意願　pf 招式偏好
    T: {
        hot: { name: '暴躁', fg: 0.42, furyDur: 9, wary: 14, eye: 0.6, gloat: 0.15, turn: 0.55, guard: 0.3, pf: { charge: 1.25, jump: 1, sweep: 1, rock: 0.8, leap: 0.5, eat: 0.7 } },
        sly: { name: '狡猾', fg: 0.26, furyDur: 7, wary: 38, eye: 1, gloat: 0.1, turn: 0.7, guard: 0.7, pf: { charge: 0.9, jump: 1, sweep: 1, rock: 1.3, leap: 1.3, eat: 1.3 } },
        proud: { name: '傲慢', fg: 0.34, furyDur: 8, wary: 24, eye: 0.8, gloat: 0.45, turn: 0.45, guard: 0.55, pride: 0.6, pf: { charge: 1, jump: 1.25, sweep: 1.1, rock: 0.9, leap: 0.6, eat: 1 } } // pride：生命高於這個比例時不屑格擋
    }
}
// 情境對話：鍵＝觸發原因（感知／情緒／決策）。觀戰只送「第幾個鍵、第幾句」，所以鍵與句子只能加在最後面
const GK_SAY = {
    intro_hot: ['誰准你踏進本王的地盤！', '吵死了！本王正想找個東西砸！'],
    intro_sly: ['哼…讓本王看看你有什麼把戲。', '一個人來？有意思，本王慢慢陪你玩。'],
    intro_proud: ['跪下，蟲子。本王賞你一個痛快。', '又一個送死的。報上名來——算了，不必。'],
    pot: ['在旁邊偷補，補爽了沒？', '喝！再喝！本王看你有幾瓶！', '藥水救不了你，給本王過來！'], // 看到玩家短時間連喝藥水 → 逼近
    orbit: ['繞、繞、繞！你是蒼蠅嗎？', '再繞啊，本王截你的路。', '轉圈圈？本王看穿你要往哪跑了。'], // 玩家持續繞圈 → 截路、落點預判走向
    far: ['躲那麼遠，怕了？', '站住！別跑！', '只敢遠遠地丟？接本王一塊石頭！'], // 玩家一直保持遠距離 → 擲石／衝鋒，越來越不耐煩
    lane: ['又想騙本王撞樹？休想。', '那後面有東西…本王看見了。', '同一招還想用第二次？'], // 警戒中發現衝鋒路線上有障礙物 → 橫移找路線
    crash: ['嗚…！哪來的…樹…', '頭…本王的頭…', '可…可惡……'], // 撞上障礙物
    wake: ['那棵樹…本王記住了。', '打夠了沒？換本王了！', '很好…本王不會再上當。'], // 暈眩結束 → 警戒
    burst: ['痛…！你這傢伙，有兩下子。', '敢傷本王！？', '這點傷…只會讓本王更火大！'], // 短時間被打掉大量生命 → 馬上還手
    miss: ['別躲！', '滑溜的小蟲！', '站好讓本王打！'], // 招式連續落空
    roll: ['滾來滾去…滾完了嗎？', '你只會滾？本王等你滾完。'], // 玩家用翻滾穿過攻擊
    adapt: ['這招對你沒用？那換一招。', '哼，學乖了。本王也是。'], // 同一招一直被躲掉 → 少用那一招
    behind: ['背後？本王早就看見了。', '想繞背？'], // 回身斬：玩家繞到側面／背後
    rollread: ['滾完了？接著！', '就等你這一滾！'], // 回身斬：玩家剛翻滾完
    fury: ['夠了！！本王要把你踩成泥！', '吼啊啊啊！不准再躲！', '氣死本王了！！'], // 怒氣滿 → 暴怒（不看路就衝）
    reck: ['管它什麼樹！！', '擋路的通通撞碎！'], // 暴怒中明知道有障礙物還是衝
    pant: ['呼…呼…', '可惡…喘、喘一下…'], // 暴怒結束 → 喘息（破綻）
    hit: ['哈！就這點能耐？', '痛嗎？這才剛開始。', '打中了。再來。'], // 打中玩家
    gloat: ['哈哈哈哈！跪下！', '看到沒？這就是王！'], // 得意（站著嘲笑＝破綻）
    blood: ['快不行了吧？本王聞到血味了。', '腿在抖了，蟲子。'], // 看到玩家殘血 → 逼近
    rage: ['本王…還沒輸！！'], // 國王之怒（生命 30%）
    kill: ['下一個。', '就這樣？無聊。'],
    dead: ['不…可能…本王…'],
    throw: ['接好了！', '看你往哪跑！'], // 擲石
    // ── 新版：自主生存 ──
    guard: ['來啊，砍得動嗎？', '本王的斧頭不只會砍人。', '就這點力氣？'], // 被打痛了 → 架斧格擋
    gult: ['大招？本王接著！', '又是那一招…本王看過了！'], // 看到玩家開大招 → 格擋
    gbrk: ['什…什麼蠻力！', '嗚！本王的架勢…！'], // 格擋被正面打破
    flank: ['卑鄙！從背後…！', '你、你繞過來了！？'], // 格擋時被繞到側面／背後
    gwake: ['……算你狠。', '本王記住這一下了！'], // 破防結束
    counter: ['擋完了——還你！', '換本王了！'], // 格擋撐完 → 反擊斬
    nog: ['擋不住你…那就不擋了！', '哼，盾牌是弱者用的。'], // 一直被打破 → 不再格擋
    leap: ['離本王遠一點！', '黏人的蟲子，滾開！'], // 被貼身猛打 → 後躍拉開
    eat: ['打累了…先吃塊肉。', '等等，本王補一口。'], // 啃肉回血
    eatpot: ['你喝你的藥，本王吃本王的肉！', '只准你補？本王也會！'], // 啃肉（這一場看過玩家喝藥水）
    choke: ['咳、咳咳…！', '本…本王的肉！'], // 啃肉被打斷
    fed: ['嗝——舒服多了。', '吃飽了。繼續。'], // 吃完
    nomeat: ['肉…沒了。只剩你了，蟲子。'] // 最後一塊吃完／被打掉
}
const GK_SAYK = Object.keys(GK_SAY)
const GK_WHY = { sweep: '橫掃', jump: '跳躍', charge: '衝鋒', rock: '擲石', roar: '號令', leap: '後躍拉開', eat: '啃肉回血' }
function gkInit(e) {
    const tk = GK.T[G.gk.temper] ? G.gk.temper : pick(Object.keys(GK.T)), p = G.p
    e.cds.rock = 5
    const v2 = !!G.gk.v2
    if (v2) { e.hp = e.maxHp = e.maxHp * GK.hp2[Math.min(G.dfi, 2)]; e.cds.guard = 4; e.cds.leap = 6; e.cds.eat = 0; e.gd = null }
    const m = (e.m = {
        v2, dmT: 0, dm0: 0, pain: 0, nearT: 0, meat: v2 ? GK.eat.n : 0, stunK: '', ult: false, quick: 0,
        T: GK.T[tk], tk, sT: 0, px: p.x, py: p.y, vx: 0, vy: 0, orb: 0, ang: 0, far: 300, orbT: 0, farT: 0,
        fury: 0, furyT: 0, calm: 0, wary: 0, crashN: 0, miss: 0, rolls: 0, press: 0, blood: 0, pant: 0, gloat: 0, gloatCd: 8,
        laneT: 0, laneS: 1, laneC: 0, laneCd: 0, laneGo: 0,
        mem: { jump: 1, sweep: 1, charge: 1, rock: 1, turn: 1, guard: 1, leap: 1, eat: 1 }, lw: [1, 1.2, 1], li: 1, lead: GK.leads[1], last: '', rep: 0,
        hp0: e.hp, hpT: 0, pot0: -1, potN: 0, potT: 0, rollT: -9, dashing: false, sayAt: -9, sayK: {}, sayI: {}, why: '觀察中', n: { say: 0, pick: 0 }
    })
    G.pending.push({ t: 2.8, fn: () => { if (e.hp > 0) gkSay(e, m, 'intro_' + tk, 3) } }) // 等登場橫幅收掉再開口
}
const gkPots = () => { let n = 0; if (G.pot) for (const k in G.pot.used) n += G.pot.used[k] | 0; return n }
// 說一句話。pri：0 閒聊（要 9 秒沒說話）　1 一般（6 秒）　2 重要（2 秒）　3 一定說。同一類 20 秒內不重複，同一句不連說兩次
function gkSay(e, m, k, pri) {
    const L = (m.SAY || GK_SAY)[k]; if (!L || e.hp <= 0 && k !== 'dead') return false
    if (pri < 3 && (G.t - m.sayAt < [9, 6, 2][pri] * (m.n.say > 16 ? 1.7 : 1) || m.sayK[k] > G.t)) return false // 打久了（說過 16 句以後）話變少，長時間的王戰不會一直重複
    let i = (Math.random() * L.length) | 0; if (L.length > 1 && i === m.sayI[k]) i = (i + 1) % L.length
    m.sayI[k] = i; m.sayK[k] = G.t + (m.n.say > 16 ? 45 : 20); m.sayAt = G.t; m.n.say++
    G.say = { s: L[i], until: performance.now() + 2400 + L[i].length * 70, x: e.x, y: e.y }
    if (SPEC.on) SPEC.say = m.SAY ? [LK_SAYK.indexOf(k), i, 1] : [GK_SAYK.indexOf(k), i] // 第三格 1＝巫妖王的台詞表
    return true
}
// 頭銜上的情緒標記（血條上的名字；觀戰端也看得到）
function gkTag(e, m) { const a = e.act; lichName(e, [e.rage ? '狂暴' : '', e.gd ? '格擋' : a && a.k === 'eat' ? '進食' : m.furyT > 0 ? '暴怒' : m.wary > 0 ? '警戒' : ''].filter(Boolean).join('・')) }
function gkSense(e, m, dt, d, dx, dy) {
    const p = G.p
    if (m.press > 0) m.press -= dt
    if (m.wary > 0 && (m.wary -= dt) <= 0) gkTag(e, m)
    if (m.furyT > 0 && (m.furyT -= dt) <= 0) { m.pant = 1; m.calm = GK.calm; gkTag(e, m) }
    if (!m.dashing && p.dashT > 0) { m.dashing = true; m.rollT = G.t } else if (m.dashing && p.dashT <= 0) m.dashing = false // 看到翻滾
    if ((m.sT -= dt) > 0) return
    const s = GK.see; m.sT = s
    m.vx += ((p.x - m.px) / s - m.vx) * 0.5; m.vy += ((p.y - m.py) / s - m.vy) * 0.5; m.px = p.x; m.py = p.y // 牠看到的走向（最近約半秒的平均）
    const ang = Math.atan2(dy, dx); let da = ang - m.ang; da = Math.atan2(Math.sin(da), Math.cos(da)); m.ang = ang
    m.orb += (da / s - m.orb) * 0.3; m.far += (d - m.far) * 0.25
    m.orbT = Math.abs(m.orb) > 0.55 && d < 460 ? m.orbT + s : Math.max(0, m.orbT - s * 2) // 持續繞圈幾秒了
    m.farT = m.far > 400 ? m.farT + s : Math.max(0, m.farT - s * 2) // 持續保持遠距離幾秒了
    m.gloatCd -= s; m.calm -= s; m.laneCd -= s
    if (BD.dbg && G.bd) bdDbg('🧪 ' + m.T.name + '｜怒氣 ' + Math.round(Math.min(1, m.fury) * 100) + '%' + (m.furyT > 0 ? '｜暴怒 ' + Math.ceil(m.furyT) + ' 秒' : '') + (m.wary > 0 ? '｜警戒 ' + Math.ceil(m.wary) + ' 秒' : '') + (m.press > 0 ? '｜逼近中' : '') + '｜' + m.why)
    if (p.dead) { if (!m.won) { m.won = 1; gkSay(e, m, 'kill', 3) } return }
    const stun = e.stun > 0
    // 喝藥水：8 秒內看到 2 次 → 逼近
    const pu = gkPots(); if (m.pot0 < 0) m.pot0 = pu
    if (pu > m.pot0) { m.potN += pu - m.pot0; m.pot0 = pu; m.potT = 8 }
    if (m.potT > 0 && (m.potT -= s) <= 0) m.potN = 0
    if (m.potN >= 2 && !stun) { m.potN = 0; m.press = GK.press; m.why = '看到你連喝藥水 → 逼近'; gkSay(e, m, 'pot', 2) }
    // 殘血 → 逼近
    if (p.hp < p.maxHp * 0.3) { if (!m.blood && !stun) { m.blood = 1; m.press = Math.max(m.press, GK.press); m.why = '看到你殘血 → 逼近'; gkSay(e, m, 'blood', 1) } } else if (p.hp > p.maxHp * 0.6) m.blood = 0
    // 自己被爆發（暈眩中挨打不算：那是玩家應得的窗口）→ 馬上還手、更火大
    if ((m.hpT += s) >= 2) { const lost = (m.hp0 - e.hp) / e.maxHp; m.hp0 = e.hp; m.hpT = 0; if (lost > GK.burst && !stun) { e.gcd = Math.min(e.gcd, 0.25); m.fury += 0.2; m.why = '被爆發 → 馬上還手'; gkSay(e, m, 'burst', 1) } }
    if (m.v2) { // 痛覺：最近每秒掉了最大生命的幾成（暈眩中挨打不算：那是玩家應得的窗口）
        const dd = stun ? 0 : (m.dmT - m.dm0) / e.maxHp / s; m.dm0 = m.dmT; m.pain += (dd - m.pain) * 0.3
        m.nearT = d < 150 ? m.nearT + s : Math.max(0, m.nearT - s * 2)
    }
    if (stun) return
    if (m.v2) gkGuardSee(e, m, d, dx, dy)
    if (m.orbT > 4) gkSay(e, m, 'orbit', 0)
    if (m.farT > 4) { m.fury += 0.03; gkSay(e, m, 'far', 0) } // 被放風箏：越來越不耐煩
    m.fury = clamp(m.fury - 0.008, 0, 1.2)
    if (m.fury >= 1 && m.furyT <= 0 && m.calm <= 0 && !m.pant) { // 暴怒
        m.fury = 0; m.furyT = m.T.furyDur; m.laneT = 0; e.cds.charge = Math.min(e.cds.charge, 1.2)
        m.n.fury = (m.n.fury | 0) + 1; gkTag(e, m); gkSay(e, m, 'fury', 3); m.why = '怒氣滿了 → 暴怒（不看路）'
        G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 170, t: 0, life: 0.5, s: 1, g: 4 }); G.shake = Math.max(G.shake, 8); tone(110, 0.5, 'sawtooth', 0.09, 120)
    }
}
// 一招的結果。inR：判定的瞬間玩家在不在範圍裡（衝鋒＝有沒有真的撞到）
function gkOut(e, m, k, inR) {
    const p = G.p, got = inR && !(p.dashT > 0) && !(p.god > 0)
    m.mem[k] = m.mem[k] * 0.65 + (got ? 1.45 : 0.6) * 0.35
    if (k === 'jump') m.lw[m.li] = got ? Math.min(2.6, m.lw[m.li] + 0.5) : Math.max(0.35, m.lw[m.li] * 0.7)
    if (got) { m.miss = 0; m.fury = Math.max(0, m.fury - 0.3); if (m.gloatCd <= 0 && Math.random() < m.T.gloat) m.gloat = 1; else gkSay(e, m, 'hit', 0) }
    else { m.miss++; m.fury += m.T.fg * (e.rage ? 1.3 : 1); if (inR) m.rolls++; if (m.miss >= 2) gkSay(e, m, inR ? 'roll' : m.mem[k] < 0.75 ? 'adapt' : 'miss', 1) }
}
function gkCrash(e, m) { m.stunK = ''; e.gd = null; m.crashN++; m.laneT = 0; m.furyT = 0; m.pant = 0; m.fury = 0; gkSay(e, m, 'crash', 3); m.why = '撞上障礙物' }
function gkWake(e, m) {
    m.dm0 = m.dmT; m.pain = 0
    if (m.stunK) { const k = m.stunK; m.stunK = ''; m.hp0 = e.hp; m.hpT = 0; m.fury += 0.25; gkTag(e, m); gkSay(e, m, k === 'choke' && !m.meat ? 'nomeat' : 'gwake', 2); m.why = '破防結束 → 還手'; return } // 格擋被破／嗆到：不是撞障礙物，不進入警戒
    m.wary = Math.min(60, m.T.wary * (1 + 0.25 * (m.crashN - 1))); m.hp0 = e.hp; m.hpT = 0; gkTag(e, m); gkSay(e, m, 'wake', 2); m.why = '記住障礙物了 → 警戒' }
const gkGcd = (m) => { if (m.quick) { m.quick = 0; return 0.12 } return rnd(0.7, 1.3) * (m.furyT > 0 ? GK.furyGcd : 1) * (m.press > 0 ? 0.75 : 1) }
// 衝鋒路線上（牠看得到的距離內）第一個會撞到的障礙物
function gkLane(e, ux, uy, len) {
    const x1 = e.x + ux * len, y1 = e.y + uy * len
    const ax = Math.floor((Math.min(e.x, x1) - 90) / CHUNK), bx = Math.floor((Math.max(e.x, x1) + 90) / CHUNK), ay = Math.floor((Math.min(e.y, y1) - 90) / CHUNK), by = Math.floor((Math.max(e.y, y1) + 90) / CHUNK)
    for (let cx = ax; cx <= bx; cx++) for (let cy = ay; cy <= by; cy++) for (const o of chunkProps(cx, cy)) {
        const rx = o.x - e.x, ry = o.y - e.y, al = rx * ux + ry * uy; if (al < 30 || al > len) continue
        if (Math.hypot(ux * al - rx, (uy * al - ry) * 1.6) < o.t.r + 30) return o
    }
    return null
}
// 喘息、得意：站著不動的破綻（沿用收招的狀態，結束後照常接下一招）
function gkIdle(e, m) {
    if (!m.pant && !m.gloat) return false
    const pant = !!m.pant; m.pant = m.gloat = 0
    e.act = { k: pant ? 'pant' : 'gloat', st: 2, t: 0, rec: pant ? GK.pant : GK.gloat }; e.state = 'recover'; e.stT = 0; e.noTouch = true
    if (pant) { m.why = '暴怒結束 → 喘息（破綻）'; gkSay(e, m, 'pant', 3) } else { m.gloatCd = GK.gloatCd; m.why = '打中了 → 得意（破綻）'; gkSay(e, m, 'gloat', 3) }
    return true
}
function gkChoose(e, m, d, dx, dy, ph2) {
    const L = LORD, c = e.cds, fu = m.furyT > 0, pf = m.T.pf, pr = m.press > 0 ? 0.35 : 0
    if (ph2 && c.roar <= 0) { m.last = 'roar'; m.why = '號令部下'; return 'roar' }
    if (m.laneT > 0 && d > L.sweep.reach) return '' // 正在橫移找衝鋒路線
    let best = '', bs = 0
    const tryK = (k, v) => { v = v * (pf[k] || 1) * m.mem[k] * (m.last === k ? (m.rep > 1 ? 0.3 : 0.6) : 1) + Math.random() * 0.35; if (v > bs) { bs = v; best = k } }
    if (c.sweep <= 0 && d < L.sweep.reach) tryK('sweep', 1 + (d < 100 ? 0.3 : 0) + pr)
    if (c.jump <= 0 && d < L.jump.reach) tryK('jump', (d > 130 ? 1 : 0.7) + pr + (m.orbT > 2 ? 0.15 : 0))
    if ((ph2 || fu) && c.charge <= 0 && d > (fu ? 80 : L.charge.near) && d < L.charge.far) { // 暴怒：不管階段、貼身也照衝
        const blk = m.wary > 0 || fu ? gkLane(e, dx / d, dy / d, L.charge.len * m.T.eye) : null
        if (blk && fu) gkSay(e, m, 'reck', 1) // 暴怒：看到了也照衝
        if (blk && !fu) { // 警戒：不衝，橫移到沒有障礙物的路線（最多 2.5 秒；找不到就改用別招）
            if (m.laneCd <= 0) { const sd = (blk.x - e.x) * -dy + (blk.y - e.y) * dx; m.laneT = GK.lane; m.laneC = 0; m.laneS = sd > 0 ? -1 : 1; m.laneCd = GK.laneCd; m.why = '路線上有障礙物 → 換位置'; gkSay(e, m, 'lane', 2) }
        } else tryK('charge', (m.far > 380 ? 1.35 : 1.1) * (fu ? 1.6 : 1) + (m.laneGo ? 1 : 0))
    }
    if (c.rock <= 0 && d > GK.rock.min && d < GK.rock.max) tryK('rock', (d > 420 ? 1.2 : 0.9) + (m.farT > 3 ? 0.4 : 0))
    if (m.v2 && !fu) { // 自主生存：被貼身猛打 → 後躍；受傷而且有空檔（玩家離得遠更敢吃）→ 啃肉
        if (c.leap <= 0 && m.nearT > GK.leap.near && m.pain > GK.leap.pain) tryK('leap', 1.15 + Math.min(0.5, m.pain * 25))
        if (m.meat > 0 && c.eat <= 0 && e.hp < e.maxHp * GK.eat.hp) tryK('eat', (d > 300 ? 1.45 : d > 170 ? 0.95 : 0.55) + (e.hp < e.maxHp * 0.35 ? 0.25 : 0))
    }
    if (!best) return ''
    m.rep = best === m.last ? m.rep + 1 : 1; m.last = best; m.laneT = 0; m.laneGo = 0; m.n.pick++
    if (best === 'jump') { // 落點的預判量：打得中的那一種比較常用
        const w = m.lw; let r = Math.random() * (w[0] + w[1] + w[2]); m.li = r < w[0] ? 0 : r < w[0] + w[1] ? 1 : 2; m.lead = GK.leads[m.li]
    }
    m.why = (fu ? '暴怒・' : pr ? '逼近・' : m.farT > 3 ? '你一直拉遠・' : m.orbT > 2 ? '你在繞圈・' : '') + GK_WHY[best] + (best === 'jump' ? ['（瞄腳下）', '（預判走向）', '（截你前面）'][m.li] : '')
    return best
}
// 沒有出招時怎麼走：橫移找衝鋒路線／截路（走向玩家的前方而不是腳下）／一般追擊
function gkMove(e, m, dt, d, dx, dy, vx, vy) {
    const sp = Math.hypot(vx, vy), k = (m.furyT > 0 ? GK.furySpd : 1) * (m.press > 0 ? GK.pressSpd : 1)
    if (m.laneT > 0 && sp > 0) {
        m.laneT -= dt
        if ((m.laneC -= dt) <= 0) { m.laneC = GK.see; if (!gkLane(e, dx / d, dy / d, LORD.charge.len * m.T.eye)) { m.laneT = 0; m.laneGo = 1; e.gcd = Math.min(e.gcd, 0.15) } }
        const s = m.laneS * sp * 1.15 / d
        return [-dy * s + vx * 0.15, dx * s + vy * 0.15]
    }
    if (m.orbT > 2 && d > 120 && d < 460) { const lx = dx + m.vx * 0.7, ly = dy + m.vy * 0.7, l = Math.hypot(lx, ly) || 1; return [(lx / l) * sp * k, (ly / l) * sp * k] }
    return [vx * k, vy * k]
}
// 回身斬：橫掃落空、玩家就在身邊（側面／背後）時，依個性與這一場的命中記憶決定要不要補一刀
function gkTurn(e, m, sx, sy, tk) {
    const T = GK.turn, p = G.p, late = G.t - m.rollT < 1.2
    if (p.dead || Math.hypot(sx, sy) > T.R * 0.85) return false
    if (Math.random() > m.T.turn * m.mem.turn * (m.furyT > 0 ? 1.4 : 1) * (late ? 1.3 : 1) * 0.8) return false
    gkSwing(e, T, T.wind * tk, Math.atan2(sy, sx)); m.last = 'turn'; m.why = late ? '你剛翻滾完 → 回身斬' : '你繞到側面 → 回身斬'; gkSay(e, m, late ? 'rollread' : 'behind', 1)
    return true
}
// 一記有扇形預警的揮砍（回身斬、格擋後的反擊斬共用；T：R 半徑、arc 半角、dmg、rec）
function gkSwing(e, T, wind, ang) {
    const p = G.p
    e.act = { k: 'turn', t: 0, st: 0, wind, ang, T }; e.state = 'wind'; e.stT = 0; e.windLen = wind; e.dir = dirOf(p.x - e.x, p.y - e.y)
    lordTg(e, tgAdd(e.x, e.y, T.R, wind, 0, { k: 1, a: ang, w: T.arc }))
    tone(260, wind, 'sawtooth', 0.04, 300)
}
// ── 新版：格擋 ──
// 牠「看到」的理由：正在被打痛（pain），或看到玩家開大招（G.ovT 從沒有變成有）。只在沒有出招、沒有收招的空檔才會架起來——不會取消已經畫出來的預警，也不會吃掉收招的破綻
function gkGuardSee(e, m, d, dx, dy) {
    const Gd = GK.guard, ult = G.ovT > 0, ultNow = ult && !m.ult; m.ult = ult
    if (e.act || e.cds.guard > 0 || d > Gd.near || m.furyT > 0 || m.laneT > 0) return
    if (!(ultNow || m.pain > Gd.pain)) return
    const T = m.T, will = T.guard * m.mem.guard * (ultNow ? 1.5 : 1) * (T.pride && e.hp > e.maxHp * T.pride ? 0.3 : 1)
    if (m.mem.guard < 0.4 && !m.nog) { m.nog = 1; gkSay(e, m, 'nog', 2); m.why = '格擋一直被打破 → 不擋了' }
    if (Math.random() > will) { e.cds.guard = 2.5; return } // 這次決定不擋
    e.cds.guard = Gd.cd * G.df.boss
    e.act = { k: 'guard', t: 0, st: 0, ang: Math.atan2(dy / 0.7, dx), up: 0 }; e.state = 'wind'; e.stT = 0; e.windLen = 3; e.dir = dirOf(dx, dy)
    m.n.guard = (m.n.guard | 0) + 1; m.last = 'guard'; m.why = ultNow ? '看到你開大招 → 格擋' : '被打痛了 → 格擋'; gkSay(e, m, ultNow ? 'gult' : 'guard', 2)
    tone(300, 0.25, 'square', 0.05, -120)
}
function gkGuardHit(e, dmg) {
    const g = e.gd, p = G.p, Gd = GK.guard
    let da = Math.atan2((p.y - e.y) / 0.7, p.x - e.x) - g.a; da = Math.atan2(Math.sin(da), Math.cos(da))
    if (Math.abs(da) >= Gd.arc) { g.back -= dmg; if (g.back <= 0) g.brk = 2; return dmg } // 側面／背後：照常受傷
    g.pool -= dmg; if (g.pool <= 0) g.brk = 1
    if (G.t - g.nt > 0.5) { g.nt = G.t; addNum(e.x, e.y - 76 * e.scale, '格擋', '#b8c8e0'); tone(900, 0.05, 'square', 0.025, -300) }
    return Math.max(1, Math.round(dmg * (1 - Gd.cut)))
}
function gkGuardEnd(e, m, brk) {
    const Gd = GK.guard; e.gd = null
    if (brk) { // 被打破：暈眩＋虛弱（和撞障礙物同一種破綻）
        e.act = null; e.state = 'chase'; e.stun = brk === 1 ? Gd.brkF : Gd.brk; e.vuln = brk === 1 ? 0 : Gd.brk; e.noTouch = true; e.gcd = 0.8; m.stunK = 'guard'
        m.mem.guard *= brk === 1 ? 0.55 : 0.85; m.n[brk === 1 ? 'gbrk' : 'flank'] = (m.n[brk === 1 ? 'gbrk' : 'flank'] | 0) + 1
        lichName(e, brk === 1 ? '踉蹌' : '破防'); banner(brk === 1 ? '霸王的架勢被打破！' : '繞到背後——霸王破防！全力輸出'); addNum(e.x, e.y - 110, brk === 1 ? '踉蹌' : '破防', '#ffd04a', true)
        sprFx('shock', e.x, e.y - 50, 0.4, { s: 1.3, f1: 12 }); G.shake = Math.max(G.shake, 12); sfx('heavy-slash', 0.9, 0, 0.6); tone(120, 0.4, 'sawtooth', 0.1, -60)
        gkSay(e, m, brk === 1 ? 'gbrk' : 'flank', 3); m.why = brk === 1 ? '架勢被正面打破' : '被繞到背後'
        return
    }
    m.mem.guard = Math.min(1.4, m.mem.guard * 0.7 + 0.42); m.n.gok = (m.n.gok | 0) + 1; gkTag(e, m)
    const p = G.p, C = GK.counter, sx = p.x - e.x, sy = (p.y - e.y) / 0.7
    if (!p.dead && Math.hypot(sx, sy) < C.R * 1.05) { gkSwing(e, C, C.wind * (e.rage ? LORD.rageK : 1) / Math.sqrt(G.df.aspd), Math.atan2(sy, sx)); m.last = 'turn'; m.why = '擋完了 → 反擊斬'; gkSay(e, m, 'counter', 2) }
    else { e.cds.rock = Math.min(e.cds.rock, 0.3); m.quick = 1; lordEnd(e, 0.3); m.why = '擋完了 → 追擊' }
}
// 後躍／啃肉（由 gkChoose 選出來）
function gkDef(e, m, k, tk, d, dx, dy) {
    const p = G.p
    if (k === 'leap') {
        const L = GK.leap, ux = -dx / d, uy = -dy / d
        e.cds.leap = L.cd * G.df.boss; m.n.leap = (m.n.leap | 0) + 1
        e.act = { k: 'leap', t: 0, st: 0, wind: L.wind, x0: e.x, y0: e.y, tx: e.x + ux * L.dist, ty: e.y + uy * L.dist * 0.8 }; e.state = 'wind'; e.stT = 0; e.windLen = L.wind + L.fly; e.dir = dirOf(dx, dy)
        tone(200, L.wind, 'square', 0.04, 260); gkSay(e, m, 'leap', 1)
        return
    }
    const E = GK.eat
    e.cds.eat = E.cd; m.meat--; m.n.eat = (m.n.eat | 0) + 1
    e.act = { k: 'eat', t: 0, st: 0, wind: E.wind, dm0: m.dmT, nt: 0, healed: 0 }; e.state = 'wind'; e.stT = 0; e.windLen = 6; e.dir = dirOf(dx, dy)
    gkTag(e, m); banner('霸王掏出烤肉——打斷牠！'); tone(260, 0.3, 'triangle', 0.06, 120)
    gkSay(e, m, gkPots() > 0 ? 'eatpot' : 'eat', 3)
}
function gkRock(e, m, tk, d, dx, dy) {
    const R = GK.rock, p = G.p, wind = R.wind * tk, ld = (wind + R.fly) * R.lead * (m.orbT > 2 || m.mem.rock < 0.8 ? 1 : 0.5)
    const tx = p.x + m.vx * ld, ty = p.y + m.vy * ld
    e.act = { k: 'rock', t: 0, st: 0, wind, tx, ty, done: false }; e.state = 'wind'; e.stT = 0; e.windLen = wind; e.dir = dirOf(dx, dy); e.cds.rock = R.cd * G.df.boss
    lordTg(e, tgAdd(tx, ty, R.R, wind + R.fly, 0))
    tone(180, wind, 'square', 0.04, 200); gkSay(e, m, 'throw', 0)
}
function gkAct(e, m, a, dt) {
    const p = G.p
    if (a.k === 'guard') {
        const Gd = GK.guard; e.stT = Math.min(a.t, 0.9)
        if (!a.up && a.t >= Gd.up) { a.up = 1; e.gd = { a: a.ang, pool: e.maxHp * Gd.pool, back: e.maxHp * Gd.back, max: e.maxHp * Gd.pool, nt: 0, brk: 0 }; gkTag(e, m) }
        if (e.gd && !e.gd.brk) { const p = G.p; let da = Math.atan2((p.y - e.y) / 0.7, p.x - e.x) - e.gd.a; da = Math.atan2(Math.sin(da), Math.cos(da)); e.gd.a += clamp(da, -Gd.turn * dt, Gd.turn * dt) } // 慢慢轉向玩家
        if (e.gd && e.gd.brk) gkGuardEnd(e, m, e.gd.brk)
        else if (a.t >= Gd.up + Gd.hold) gkGuardEnd(e, m, 0)
        return true
    }
    if (a.k === 'leap') {
        const L = GK.leap; e.stT = a.t
        const k = clamp((a.t - a.wind) / L.fly, 0, 1), s = k * (2 - k)
        e.x = a.x0 + (a.tx - a.x0) * s; e.y = a.y0 + (a.ty - a.y0) * s; e.z = Math.sin(Math.PI * k) * 70; e.noTouch = true
        if (k >= 1) { e.z = 0; G.fx.push({ type: 'puff', x: e.x, y: e.y, c: 'rgba(196,176,140,0.6)', t: 0, life: 0.45 }); sfx('monster-landing', 0.5, 0.1); e.cds.rock = Math.min(e.cds.rock, 0.2); m.laneGo = 1; m.quick = 1; m.nearT = 0; lordEnd(e, 0.25); m.why = '拉開了 → 馬上反擊' }
        return true
    }
    if (a.k === 'eat') {
        const E = GK.eat; e.stT = Math.min(a.t, 1.2)
        if (m.dmT - a.dm0 >= e.maxHp * E.cut) { // 被打斷：嗆到
            e.act = null; e.state = 'chase'; e.stun = e.vuln = E.stun; e.noTouch = true; e.gcd = 0.8; m.stunK = 'choke'; m.mem.eat *= 0.55; m.n.choke = (m.n.choke | 0) + 1
            lichName(e, '嗆到'); banner('打斷了！霸王嗆到了'); addNum(e.x, e.y - 110, '嗆到', '#ffd04a', true); G.shake = Math.max(G.shake, 9); tone(140, 0.35, 'sawtooth', 0.09, -50)
            gkSay(e, m, 'choke', 3); m.why = '啃肉被打斷'
            return true
        }
        if (a.t >= a.wind) {
            const h = Math.min(e.maxHp - e.hp, e.maxHp * E.rate * dt); e.hp += h; a.healed += h
            if ((a.nt -= dt) <= 0) { a.nt = 0.5; addNum(e.x, e.y - 90 * e.scale, '+' + Math.round(e.maxHp * E.rate * 0.5), '#7dffb0') }
            if (a.t >= a.wind + E.dur) { m.mem.eat = Math.min(1.4, m.mem.eat + 0.2); m.n.fed = (m.n.fed | 0) + 1; m.hp0 = e.hp; lordEnd(e, 0.4); gkTag(e, m); gkSay(e, m, m.meat ? 'fed' : 'nomeat', 2); m.why = '吃完了' }
        }
        return true
    }
    if (a.k === 'turn') {
        const T = a.T || GK.turn; e.stT = a.t
        if (a.t >= a.wind) {
            sfx('heavy-slash', 0.9, 0, 0.9); G.shake = Math.max(G.shake, 8)
            G.fx.push({ type: 'gsweep', x: e.x, y: e.y, R: T.R, a: a.ang, arc: T.arc, t: 0, life: 0.3 })
            const sx = p.x - e.x, sy = (p.y - e.y) / 0.7; let da = Math.atan2(sy, sx) - a.ang; da = Math.atan2(Math.sin(da), Math.cos(da))
            const inR = !p.dead && Math.hypot(sx, sy) < T.R && Math.abs(da) < T.arc
            gkOut(e, m, 'turn', inR); if (inR) hurtPlayer(e.dmg * T.dmg, 'slam')
            lordEnd(e, T.rec)
        }
        return true
    }
    if (a.k === 'rock') {
        const R = GK.rock; e.stT = a.t
        if (a.t >= a.wind) {
            const x = a.tx, y = a.ty, ox = x - e.x, oy = y - (e.y - 70)
            G.fx.push({ type: 'grock', x, y, a: Math.atan2(oy, ox), len: Math.hypot(ox, oy), t: 0, life: R.fly }); sfx('heavy-slash', 0.6, 0, 1.4)
            G.pending.push({ t: R.fly, fn: () => {
                if (e.hp <= 0) return
                G.fx.push({ type: 'quake', x, y, R: R.R, t: 0, life: 0.4 }); sfx('monster-landing', 0.6, 0.1); G.shake = Math.max(G.shake, 7)
                const inR = !p.dead && Math.hypot(p.x - x, (p.y - y) / 0.7) < R.R
                gkOut(e, m, 'rock', inR); if (inR) hurtPlayer(e.dmg * R.dmg, 'slam')
            } })
            lordEnd(e, R.rec)
        }
        return true
    }
    return false
}

// ───────────────────────── 亡骨巫妖王（亡骨墓穴終局王） ─────────────────────────
// 三個階段（依血量）。每一招都是「起手 → 預警 → 判定」：起手時巫妖王停下舉杖、收縮光環或地上的圈先出現，
// 判定一律照著畫出來的範圍（紅 = 受傷、藍 = 安全、綠 = 凋零），所以看得懂就躲得掉。
//   第一階段 100–60%：冥魂彈幕（扇形慢速魂彈）、骨刺突襲（1 列）、亡者召喚
//   60%　魂匣儀式：無敵 14 秒，周圍升起 3 座魂匣。全擊碎 → 儀式中斷、破綻 5 秒（受傷 ×1.5、不行動）；
//        失敗 → 死亡新星（最後 4 秒有大紅圈，跑出去也能躲）
//   死亡漩渦（三個階段都會用，代表招式）：玩家腳下出現紫色漩渦 → 1.3 秒後開始牽引 3 秒（越靠近中心越強，光靠反方向走只能減緩）→ 中心爆發。
//        提前走到外圈就能離開；被吸住時翻滾／閃現會暫時不受牽引（VORTEX）。牽引期間巫妖王站著引導，逃出來的人可以放心輸出
//   第二階段 60–25%：彈幕 7 發、骨刺 3 列、凋零瘴氣（緩速＋持續傷害）
//   25%　末日審判：3.6 秒後紅圈內全中，只有藍色光圈安全（只有 60% 的儀式會鎖血；這裡火力夠可以直接打穿）
//   第三階段 <25%：節奏加快，彈幕交替成雙層環形、骨刺 5 列
// 招式之間至少隔 gcd 秒（第三階段較短），同一招不連放；玩家貼身太久牠會瞬移拉開距離。
const LICH = {
    volley: { cd: [5.5, 4.6, 3.8], wind: 0.75 },
    spikes: { cd: [7, 6, 5], wind: 0.6 },
    raise: { cd: [16, 15, 13], wind: 0.9 },
    wither: { cd: [0, 11, 9], wind: 0.7 },
    vortex: { cd: [18, 15, 13], wind: 1.3 }
}
const LICH_ORDER = ['vortex', 'raise', 'wither', 'spikes', 'volley']
const LICH_RITUAL = 14, LICH_DOOM = 3.6, NOVA_R = 400, NOVA_WARN = 3.5
// 有預警、躲得掉的招式傷害（巫妖王攻擊力的倍率，照一般的防禦公式結算）：骨刺、死亡新星（儀式失敗）、末日審判
const LICH_DMG = { spikes: 1.3, nova: 2.6, doom: 2.6 }
// 死亡漩渦：R 範圍、core 中心爆發半徑、pull 牽引秒數、牽引速度 = base ×（邊緣 v0 → 中心 v1）（base 是玩家的標準移動速度，不隨玩家的裝備變動 → 移動速度養成仍然有用）、
//   lead 落點預判玩家走向的秒數（最多 leadMax）、dmg 爆發傷害倍率、res 翻滾／閃現結束後還有幾秒的牽引抵抗（resK = 這段時間的牽引倍率）
const VORTEX = { R: 200, core: 100, pull: 3, base: 150, v0: 0.6, v1: 1.5, dmg: 2.25, res: 0.6, resK: 0.25, lead: 0.8, leadMax: 150 }
function lichInit(e) {
    e.ph = 1; e.cds = { volley: 2.5, spikes: 4.5, raise: 9, wither: 3, vortex: 6 }; e.gcd = 2; e.cast = null; e.last = ''
    e.near = 0; e.blinkCd = 6; e.shield = false; e.vuln = 0; e.stun = 0; e.ritual = null; e.doom = null
    sprFx('lrise', e.x, e.y, 1.5, { s: 2.2 }); G.shake = 10
}
function lichName(e, tag) {
    e.name = e.base + (tag ? '・' + tag : '')
    if (G.boss === e) $('#bossname').textContent = e.name
}
const PH_TAG = ['', '', '第二階段', '第三階段'], LICH_WEAK = 5
function soulBolt(e, a, sp, dmgK = 0.7) {
    const x = e.x + Math.cos(a) * 34, y = e.y - 96 + Math.sin(a) * 20
    G.eshots.push({ type: 'soul', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, a, dmg: e.dmg * dmgK, life: 4.5, r: 10, hr: 19 })
}
function lichAI(e, dt, d, vx, vy) {
    const p = G.p
    const m = e.m
    if (e.vuln > 0) { e.vuln -= dt; if (e.vuln <= 0) lichName(e, PH_TAG[e.ph]) }
    if (m) lkSense(e, m, dt, d)
    if (e.ritual) return ritualTick(e, dt)
    if (e.doom) return doomTick(e, dt)
    if (e.ph === 1 && e.hp < e.maxHp * 0.6) { lichRitual(e); return [0, 0] }
    if (e.stun > 0) { e.stun -= dt; e.hurt = Math.max(e.hurt, 0.15); e.state = 'chase'; e.near = 0; if (m && e.stun <= 0) lkWake(e, m); return [0, 0] } // 虛弱：不移動、不瞬移、不施法（末日審判也等虛弱結束才會開始）
    if (e.ph === 2 && e.hp < e.maxHp * 0.25) { lichDoom(e); return [0, 0] }
    for (const k in e.cds) e.cds[k] -= dt
    e.gcd -= dt; e.blinkCd -= dt
    if (e.cast) {
        const c = e.cast; c.t += dt; e.stT = c.t
        if (!c.done && c.t >= c.wind) { c.done = true; LICH_FIRE[c.k](e, c); e.state = 'recover'; e.stT = 0 }
        if (m && c.done && (c.k === 'ward' || c.k === 'sip')) lkChannel(e, m, c, dt)
        if (e.cast === c && c.done && c.t >= c.wind + (c.hold || 0.5)) { e.cast = null; e.state = 'chase' }
        return [0, 0]
    }
    // 貼身太久 → 瞬移拉開距離（牠是施法者）
    if (!m) e.near = d < 130 ? e.near + dt : Math.max(0, e.near - dt)
    if (m ? lkBlinkWant(e, m, d) : e.near > 2.4 && e.blinkCd <= 0) { lichBlink(e); return [0, 0] }
    if (m && lkIdle(e, m)) return [0, 0]
    if (e.gcd <= 0 && !p.dead && d < 620) {
        let k = null
        if (m) k = lkChoose(e, m, d)
        else for (const s of LICH_ORDER) if (LICH[s].cd[e.ph - 1] && e.cds[s] <= 0 && s !== e.last) { k = s; break }
        if (k) { lichCast(e, k); return [0, 0] }
    }
    // 保持施法距離：太遠靠近、太近後退、中間繞著玩家走
    if (d > 300) return [vx, vy]
    if (d < 140) return [-vx * 0.7, -vy * 0.7]
    const s = e.id % 2 ? 1 : -1; return [-vy * 0.55 * s, vx * 0.55 * s]
}
function lichCast(e, k) {
    const p = G.p, P = e.ph, m = e.m, rt = m && m.rattleT > 0, S = LICH[k] || LK[k], wind = S.wind * (P === 3 ? 0.85 : 1) * (rt ? LK.rattle.wind : 1)
    e.cast = { k, t: 0, wind, done: false }; e.state = 'wind'; e.stT = 0; e.windLen = wind
    e.cds[k] = S.cd[P - 1]; e.gcd = wind + (P === 3 ? 1.0 : 1.4) * (rt ? LK.rattle.gcd : m && m.plan ? 0.4 : 1); e.last = k
    if (m) lkCastNote(e, m, k)
    e.dir = dirOf(p.x - e.x, p.y - e.y)
    LICH_START[k](e, e.cast)
}
// 起手：預警在這裡就出現（骨刺、召喚、瘴氣的圈），判定在 LICH_FIRE 或預警圈到時
const LICH_START = {
    volley: (e, c) => { G.fx.push({ type: 'ring', x: e.x, y: e.y - 4, R: 95, s: -1, g: 2, t: 0, life: c.wind }); tone(300, c.wind, 'sawtooth', 0.04, 500) },
    ward: (e, c) => { G.fx.push({ type: 'ring', x: e.x, y: e.y - 4, R: 130, s: -1, g: 1, t: 0, life: c.wind }); tone(700, c.wind, 'sine', 0.05, 300) },
    sip: (e, c) => { tone(240, c.wind, 'triangle', 0.05, 200) },
    spikes: (e, c) => {
        const p = G.p, m = e.m, cage = !!(m && m.cage), [tx, ty] = m && !cage ? lkAim(m, 0.55, 110) : [p.x, p.y]
        const L = cage ? 8 : [1, 3, 5][e.ph - 1], a0 = Math.atan2((ty - e.y) / 0.8, tx - e.x)
        for (let l = 0; l < L; l++) {
            const a = cage ? a0 + (l / 8) * TAU + 0.39 : a0 + (l - (L - 1) / 2) * 0.42 // 骨牢（新版，玩家貼身時）：以自己為中心放射 8 列短骨刺，正對玩家的方向留有縫隙
            for (let j = 0; j < (cage ? 4 : 8); j++) {
                const r = 70 + j * 56
                hazard(e.x + Math.cos(a) * r, e.y + Math.sin(a) * r * 0.8, 34, c.wind + 0.45 + j * 0.075, e.dmg * LICH_DMG.spikes, { spr: 'lspike', ss: 0.78, sl: 0.9, quiet: j > 0 })
            }
        }
        sfx('heavy-slash', 0.5, 0, 0.7)
    },
    raise: (e, c) => {
        const p = G.p, m = e.m, n = [4, 5, 6][e.ph - 1], cut = !!(m && m.cut && Math.hypot(m.vx, m.vy) > 60), a0 = cut ? Math.atan2(m.vy, m.vx) - 1.1 : rnd(0, TAU)
        for (let i = 0; i < n; i++) {
            const a = cut ? a0 + (i / (n - 1)) * 2.2 : a0 + (i / n) * TAU, r = rnd(150, 230), // 截退路（新版，玩家一直拉遠時）：亡者從玩家前進的方向爬出來，而不是圍一圈
                x = p.x + Math.cos(a) * r, y = p.y + Math.sin(a) * r * 0.75
            sprFx('lrise', x, y, 1.5)
            G.pending.push({ t: 1.05, fn: () => { if (G.boss) spawnEnemy(e.ph >= 2 && i % 2 ? 'ghoul' : 'skel', { at: [x, y] }) } })
        }
        tone(180, 0.9, 'sawtooth', 0.05, -80)
    },
    wither: (e, c) => {
        const p = G.p, life = c.wind + 0.55, spots = [e.m ? lkWitherAt(e.m) : [p.x, p.y]]
        if (e.ph === 3) { const a = rnd(0, TAU); spots.push([p.x + Math.cos(a) * 170, p.y + Math.sin(a) * 120]) }
        for (const [x, y] of spots) {
            tgAdd(x, y, 85, life, 2)
            G.pending.push({ t: life, fn: () => { G.fx.push({ type: 'cloud', x, y, R: 85, t: 0, life: 4.5 }); tgAdd(x, y, 85, 4.5, 2); G.fields.push({ x, y, R: 85, life: 4.5, tick: 0, dmg: e.dmg * 0.28 }) } })
        }
        tone(140, 0.7, 'triangle', 0.06, 120)
    },
    vortex: (e, c) => {
        const p = G.p, V = VORTEX, ld = Math.hypot(p.mvx || 0, p.mvy || 0) * V.lead, lk = ld > V.leadMax ? V.leadMax / ld : 1 // 落點預判玩家的走向：一直往同一個方向走的人會走進中心，要看到漩渦改變方向才出得去
        const x = p.x + (p.mvx || 0) * V.lead * lk, y = p.y + (p.mvy || 0) * V.lead * lk, life = c.wind + V.pull
        G.vortex = { e, x, y, t: 0, wind: c.wind, life, dmg: e.dmg * V.dmg }
        tgAdd(x, y, V.R, life, 3, { k: 3, len: V.core, pt: c.wind })
        c.hold = V.pull + 0.3; e.gcd = life + 0.9; e.cds.wither = Math.max(e.cds.wither, 5) // 牽引期間巫妖王站著引導，不再放別的招（不疊成躲不掉的組合）
        banner('死亡漩渦：離開漩渦！被吸住就翻滾／閃現'); tone(90, life, 'sawtooth', 0.05, 160); tone(900, c.wind, 'square', 0.025, -600)
    }
}
const LICH_FIRE = {
    volley: (e) => {
        const p = G.p, P = e.ph, [tx, ty] = e.m ? lkAim(e.m, Math.min(1.4, Math.hypot(p.x - e.x, p.y - e.y) / 178), 170) : [p.x, p.y], a0 = Math.atan2(ty - 22 - (e.y - 96), tx - e.x)
        if (P === 3 && (e.vc = (e.vc || 0) + 1) % 2 === 0) { // 雙層環形：兩圈錯開半格，從縫隙鑽過去
            for (let w = 0; w < 2; w++) G.pending.push({ t: w * 0.45, fn: () => { if (e.hp > 0) for (let i = 0; i < 14; i++) soulBolt(e, a0 + ((i + w * 0.5) / 14) * TAU, 140) } })
        } else {
            const n = [5, 7, 9][P - 1], spread = [0.9, 1.2, 1.45][P - 1], sp = [165, 178, 190][P - 1]
            for (let i = 0; i < n; i++) soulBolt(e, a0 + (i / (n - 1) - 0.5) * spread, sp)
        }
        tone(520, 0.25, 'triangle', 0.07, -300)
    },
    spikes: () => {},
    raise: () => {},
    wither: () => {},
    vortex: () => {},
    ward: (e, c) => lkWardUp(e, e.m, c),
    sip: (e, c) => lkSipUp(e, e.m, c)
}
// 死亡漩渦：牽引在 updatePlayer（速度疊加），這裡管時間與中心爆發
function vortexTick(dt) {
    const V = G.vortex, p = G.p; V.t += dt
    if (V.e.hp <= 0 || p.dead) { vortexEnd(); return }
    if (V.t < V.life) return
    G.vortex = null
    sprFx('lnova', V.x, V.y, 0.7, { s: 1.5, f1: 7 }); G.fx.push({ type: 'ring', x: V.x, y: V.y, R: VORTEX.core * 1.5, t: 0, life: 0.4, s: 1, g: 5 })
    G.shake = Math.max(G.shake, 14); sfx('monster-landing', 1, 0, 0.8); tone(60, 0.7, 'sawtooth', 0.13, 120)
    if (Math.hypot(p.x - V.x, (p.y - V.y) / 0.7) < VORTEX.core) hurtPlayer(V.dmg, 'slam')
}
function vortexEnd() { G.vortex = null; for (const t of G.telegraphs) if (t.k === 3) t.life = t.t }
function fieldsTick(dt) {
    const p = G.p
    for (let i = G.fields.length - 1; i >= 0; i--) {
        const f = G.fields[i]; f.life -= dt; f.tick -= dt
        if (!p.dead && Math.hypot(p.x - f.x, (p.y - f.y) / 0.7) < f.R) { p.slowT = 0.35; if (f.tick <= 0) { f.tick = 0.5; hurtPlayer(f.dmg, 'dot') } }
        if (f.life <= 0) G.fields.splice(i, 1)
    }
}
function lichBlink(e) {
    const p = G.p, m = e.m, a = m ? lkBlinkTo(e, m) : Math.atan2(e.y - p.y, e.x - p.x) + rnd(-0.9, 0.9)
    if (m) lkTrap(e, m)
    sprFx('portal', e.x, e.y - 60, 0.5, { s: 1.4, loop: 14, fade: 1 })
    e.x = p.x + Math.cos(a) * 230; e.y = p.y + Math.sin(a) * 170
    sprFx('portal', e.x, e.y - 60, 0.6, { s: 1.4, loop: 14, fade: 1 })
    e.near = 0; e.blinkCd = m ? rnd(LK.blinkCd[0], LK.blinkCd[1]) : 10; e.gcd = Math.max(e.gcd, 0.6); tone(1400, 0.2, 'sine', 0.06, -900)
}
// ── 魂匣儀式（60%）
function lichRitual(e) {
    const p = G.p
    if (e.m) { lkClear(e); gkSay(e, e.m, 'ritual', 3) }
    e.ph = 2; e.ritual = { t: 0, n: 3, warned: false, bolt: 2.5 }; e.shield = true; e.cast = null; e.state = 'wind'; e.stT = 0; e.windLen = LICH_RITUAL
    if (G.vortex) vortexEnd()
    lichName(e, '魂匣儀式'); banner('魂匣儀式：擊碎三座魂匣！'); G.shake = 10; sfx('monster-landing', 1, 0)
    const a0 = Math.atan2(p.y - e.y, p.x - e.x) + Math.PI / 3
    for (let i = 0; i < 3; i++) {
        const a = a0 + (i / 3) * TAU, x = e.x + Math.cos(a) * 230, y = e.y + Math.sin(a) * 175
        sprFx('lrise', x, y, 1.5, { s: 1.4 })
        const ph = spawnEnemy('phyl', { at: [x, y] }); ph.hp = ph.maxHp = e.maxHp * 0.05 // 約 900 × 難度：一般火力 2–4 秒打碎一座
    }
}
function ritualTick(e, dt) {
    const r = e.ritual, p = G.p
    r.t += dt; e.stT = r.t
    if ((r.bolt -= dt) <= 0 && !p.dead) { r.bolt = 2.4; const a0 = Math.atan2(p.y - 22 - (e.y - 96), p.x - e.x); for (let i = -1; i <= 1; i++) soulBolt(e, a0 + i * 0.35, 150, 0.6) }
    if (!r.warned && r.t >= LICH_RITUAL - NOVA_WARN) { r.warned = true; tgAdd(e.x, e.y, NOVA_R, NOVA_WARN, 0); banner('死亡新星即將爆發！擊碎魂匣或遠離紅圈') }
    if (r.t >= LICH_RITUAL) {
        sprFx('lnova', e.x, e.y, 0.7, { s: 4, f1: 7 }); G.shake = 14; sfx('monster-landing', 1, 0); tone(70, 0.8, 'sawtooth', 0.12, 120)
        if (!p.dead && Math.hypot(p.x - e.x, (p.y - e.y) / 0.7) < NOVA_R) hurtPlayer(e.dmg * LICH_DMG.nova, 'slam')
        for (const o of G.enemies) if (o.type === 'phyl' && o.hp > 0) { o.hp = 0; sprFx('lnova', o.x, o.y, 0.5, { s: 0.5, f1: 7 }) }
        ritualEnd(e, false)
    }
    return [0, 0]
}
function phylBroken(ph) {
    sprFx('lnova', ph.x, ph.y, 0.55, { s: 0.6, f1: 7 }); tone(1100, 0.3, 'triangle', 0.08, -700)
    const e = G.enemies.find((o) => o.d.ai === 'lich' && o.ritual && o.hp > 0); if (!e) return
    if (--e.ritual.n > 0) { banner(`魂匣碎裂（剩 ${e.ritual.n} 座）`); return }
    for (const t of G.telegraphs) if (t.R === NOVA_R) t.life = t.t // 收掉新星的紅圈
    ritualEnd(e, true)
}
function ritualEnd(e, ok) {
    e.ritual = null; e.shield = false; e.state = 'chase'; e.gcd = ok ? 0 : 1.5
    for (const k in e.cds) e.cds[k] = Math.max(e.cds[k], 1.5)
    if (ok) { // 打碎三座魂匣：無敵立刻解除，虛弱 5 秒（不移動、不瞬移、不施法，受到的傷害 +50%）
        e.stun = e.vuln = LICH_WEAK; e.near = 0; e.blinkCd = Math.max(e.blinkCd, LICH_WEAK + 2); G.eshots.length = 0
        if (e.m) { e.m.calm -= 0.6; e.m.wakeK = 'ritbrk' }
        lichName(e, '虛弱'); banner('儀式中斷！巫妖王虛弱 5 秒，全力輸出'); addNum(e.x, e.y - 150, '儀式中斷', '#ffd04a', true)
        sprFx('shock', e.x, e.y - 60, 0.5, { s: 1.6, f1: 12 }); G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 170, t: 0, life: 0.5, s: 1, g: 1 }); G.shake = Math.max(G.shake, 10); tone(1300, 0.35, 'triangle', 0.09, -900)
    } else { // 沒打碎：吃完死亡新星，牠還會立刻喚起一批亡者
        if (e.m) gkSay(e, e.m, 'ritok', 3)
        lichName(e, PH_TAG[2]); banner(PH_TAG[2]); LICH_START.raise(e, { wind: 0.9 }); e.cds.raise = LICH.raise.cd[1]
    }
}
// ── 末日審判（25%）
function lichDoom(e) {
    const p = G.p
    if (e.m) { lkClear(e); gkSay(e, e.m, 'doom', 3) }
    e.ph = 3; e.cast = null; e.state = 'wind'; e.stT = 0; e.windLen = LICH_DOOM
    if (G.vortex) vortexEnd()
    const safe = [], a0 = rnd(0, TAU)
    for (let i = 0; i < 3; i++) { const a = a0 + i * 2.1, r = rnd(120, 190), z = { x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r * 0.75, R: 64 }; safe.push(z); tgAdd(z.x, z.y, z.R, LICH_DOOM, 1) }
    e.doom = { t: 0, x: p.x, y: p.y, safe }
    tgAdd(p.x, p.y, NOVA_R, LICH_DOOM, 0)
    lichName(e, '末日審判'); banner('末日審判：躲進藍色光圈！'); G.shake = 8; sfx('monster-landing', 1, 0); tone(110, LICH_DOOM, 'sawtooth', 0.05, 220)
}
function doomTick(e, dt) {
    const z = e.doom, p = G.p
    z.t += dt; e.stT = z.t
    if (z.t >= LICH_DOOM) {
        sprFx('lnova', z.x, z.y, 0.75, { s: 4, f1: 7 }); G.shake = 16; sfx('monster-landing', 1, 0); tone(60, 0.9, 'sawtooth', 0.14, 100)
        const inSafe = z.safe.some((s) => Math.hypot(p.x - s.x, (p.y - s.y) / 0.7) < s.R)
        if (!p.dead && !inSafe && Math.hypot(p.x - z.x, (p.y - z.y) / 0.7) < NOVA_R) hurtPlayer(e.dmg * LICH_DMG.doom, 'slam')
        else if (e.m && !p.dead) G.pending.push({ t: 1.2, fn: () => gkSay(e, e.m, 'doomok', 2) })
        e.doom = null; e.state = 'chase'; e.gcd = 1.6; lichName(e, PH_TAG[3]); banner('第三階段：巫妖王陷入狂怒')
        for (const k in e.cds) e.cds[k] = Math.min(e.cds[k], 3)
    }
    return [0, 0]
}
function lichDeath(e) {
    if (e.m) lkClear(e)
    if (G.vortex && G.vortex.e === e) vortexEnd()
    for (const o of G.enemies) if (o.type === 'phyl' && o.hp > 0) { o.hp = 0; sprFx('lnova', o.x, o.y, 0.5, { s: 0.5, f1: 7 }) }
    G.fields.length = 0
    sprFx('lnova', e.x, e.y, 0.75, { s: 2.6, f1: 7 })
}

// ── 新版巫妖王（v1.12.0，G.gk）：冷靜的佈局者——和霸王相反，牠不靠力量壓人，而是觀察、預判、佈置戰場，讓你自己走進陷阱。
//   感知（每秒 4 次，只看得到的東西）：玩家的走向與距離習慣（貼身／拉遠／站樁）、喝藥水、殘血、自己掉血的速度、場上還有幾隻亡者、上一招有沒有打中。
//   決策（評分選招，取代固定順序）：招式的權重 × 個性偏好 × 這招最近的命中記憶；另外決定「怎麼放」——
//       靈魂彈幕／骨刺瞄準走向（打中才繼續用，被躲掉就改回瞄腳下）、玩家貼身 → 骨牢（以自己為中心的放射骨刺）、玩家站樁 → 瘴氣放腳下、
//       玩家一直拉遠 → 亡者從前進方向爬出來截退路、佈局連招：先把瘴氣放在你上次逃出漩渦的方向，再放死亡漩渦（其他方向仍然出得去）。
//   情緒：冷靜值。計畫被破壞（儀式被打斷、魂盾被打破、汲取被反制、被爆發）會下降，歸零 → 「失態」：出手變急但不再預判、不佈局、不防禦（玩家的獎勵時間），之後重新冷靜。
//       得手後有機率停下來「獨白」（反派的破綻）。
//   自主生存（都不是鎖血或無敵，都有反制）：
//       魂盾 ward：被打痛時張開，4.5 秒內所有方向的傷害 -70%，結束時把吸收的力量以新星還給周圍（全程紅圈預警）。魂盾只吸收最大生命 5% 的傷害：打破 → 巫妖王踉蹌；或是收手退出紅圈。
//       靈魂汲取 sip：生命低於 70% 時連結最多 3 隻亡者，2.6 秒後吞掉還活著的回血（每隻 1.7%）。把被連結的亡者全部殺掉 → 反噬：虛弱（受傷 ×1.5）。整場最多 3 次；沒有亡者就得先召喚。
//       陷阱瞬移：被貼身猛打時提早瞬移，落點挑離你遠、而且隔著瘴氣的一側，原地留下一個靈爆陷阱（0.9 秒預警）。
//   魂匣儀式、末日審判、三個階段照舊（那是這個副本的招牌機制）。預警一旦出現就不取消、不改方向。
const LK = {
    see: 0.25, burst: 0.07, hp2: [1, 1.15, 1.3], minMax: 12,
    T: { // combo 佈局連招的意願　blink 被貼身幾秒就瞬移　ward／sip 防禦與汲取的意願　calm 冷靜值恢復速度　mono 得手後獨白的機率　pf 招式偏好
        cold: { name: '冷酷', combo: 1.35, blink: 2.0, ward: 1, sip: 1, calm: 1.2, mono: 0.2, pf: { vortex: 1.2, wither: 1.2 } },
        cruel: { name: '嗜虐', combo: 1, blink: 2.6, ward: 0.8, sip: 1.3, calm: 1, mono: 0.4, pf: { volley: 1.25, raise: 1.15 } },
        wary: { name: '多疑', combo: 0.8, blink: 1.4, ward: 1.35, sip: 1, calm: 0.85, mono: 0.1, pf: { spikes: 1.25, raise: 1.1 } }
    },
    ward: { cd: [22, 22, 19], wind: 0.5, dur: 4.5, cut: 0.7, pool: 0.05, R: 230, dmg: 1.8, brk: 1.6, pain: 0.008 },
    sip: { cd: [20, 20, 18], wind: 0.6, dur: 2.6, n: 3, hp: 0.7, heal: 0.017, R: 560, back: 2.4, max: 3 },
    trap: { R: 105, t: 0.9, dmg: 1.4, cd: 8 },
    rattle: { dur: 7, wind: 0.85, gcd: 0.6, cool: 16 }, mono: { t: 1.7, cd: 28 }, blinkCd: [11, 15]
}
const LK_SAY = { // 只能往後加（觀戰端用「第幾類、第幾句」還原）
    intro_cold: ['又一個活人。你的骨頭，我會好好利用。', '安靜。儀式不容打擾。'],
    intro_cruel: ['歡迎。讓我聽聽你能哀嚎多久。', '別急著死，我想慢慢來。'],
    intro_wary: ['……你身上有霸王的血味。我不會大意。', '站在那裡別動。我得先弄清楚你是什麼。'],
    lead: ['你的腳步很好預測。', '往那邊走？我早就算到了。'],
    adapt: ['原來如此，你習慣這樣躲。', '記下了。同樣的把戲只有效一次。'],
    miss: ['……有點本事。', '算漏了一步。無妨。'],
    hit: ['意料之中。', '一切照計畫進行。'],
    combo: ['往哪裡逃，我都替你算好了。', '退路？我已經封上了。'],
    cage: ['靠得太近了，凡人。', '想貼身？那就把腿留下。'],
    still: ['站著不動？那就爛在那裡吧。', '很好，別動。瘴氣會替我收拾你。'],
    kite: ['跑吧。亡者不會累，你會。', '你退的每一步，前面都有東西在等。'],
    pot: ['喝吧。只是延長痛苦而已。', '藥水？墓穴裡躺著的每個人都喝過。'],
    blood: ['你的靈魂開始鬆動了。', '再一下就好。別掙扎。'],
    burst: ['……這份力量，值得收藏。', '放肆。'],
    trap: ['你打的是我留下的影子。', '腳下，看仔細。'],
    ward: ['你的力量，我收下了。', '儘管打——等一下一起還給你。'],
    wbrk: ['什麼——魂盾竟然……！', '不可能，這層結界……'],
    wnova: ['還給你。', '這是你自己的力量，好好品嚐。'],
    wsafe: ['懂得收手？比我想的聰明。', '……沒上當。'],
    sip: ['亡者啊，把生命還給主人。', '你們的命本來就是我的。'],
    sback: ['你——竟敢殺我的祭品！', '反噬……該死……'],
    sfed: ['好多了。我們重新開始。', '亡者用之不竭。你呢？'],
    sneed: ['先替我準備幾具祭品。', '起來，還沒輪到你們休息。'],
    rattle: ['不……這不在計算之內！', '夠了！通通給我消失！'],
    compose: ['……失態了。重新計算。', '冷靜。牠只是個凡人。'],
    mono: ['你知道我研究死亡多少年了嗎？', '等你倒下，我會讓你站在最前排。', '有趣的樣本。該從哪裡開始解剖？'],
    ritual: ['魂匣啊，回應我。', '儀式開始。你只是觀眾。'],
    ritbrk: ['我的魂匣！你這——', '三百年的心血……你會付出代價。'],
    ritok: ['太遲了。感受死亡吧。'],
    doom: ['審判已下。找不到光的人，就此長眠。'],
    doomok: ['躲過了？……運氣不會有第二次。'],
    wake: ['……夠了。輪到我了。'],
    kill: ['睡吧。醒來之後，你就是我的了。', '又多一具聽話的骨頭。'],
    dead: ['不……我明明……算盡了一切……', '魂匣……還有一座……藏在……']
}
const LK_SAYK = Object.keys(LK_SAY)
const LK_WHY = { volley: '靈魂彈幕', spikes: '骨刺', raise: '喚起亡者', wither: '凋零瘴氣', vortex: '死亡漩渦', ward: '魂盾', sip: '靈魂汲取' }
function lkInit(e) {
    const tk = LK.T[G.gk.temper] ? G.gk.temper : pick(Object.keys(LK.T)), p = G.p
    e.hp = e.maxHp = e.maxHp * LK.hp2[Math.min(G.dfi, 2)]
    e.cds.ward = 7; e.cds.sip = 0; e.bar = null
    const m = (e.m = {
        lk: 1, v2: true, SAY: LK_SAY, T: LK.T[tk], tk, dmT: 0, dm0: 0, pain: 0, sT: 0, px: p.x, py: p.y, vx: 0, vy: 0, far: 300, nearT: 0, farT: 0, stillT: 0,
        calm: 1, rattleT: 0, cool: 0, hp0: e.hp, hpT: 0, php: p.hp, hurtAt: -9, pend: null, lead: 1, cage: 0, cut: 0, wAim: '', plan: '', comboOn: 0, exitA: null,
        mem: { volley: 1, spikes: 1, wither: 1, vortex: 1, raise: 1, ward: 1, sip: 1, trap: 1 }, pot0: -1, potN: 0, potT: 0, potP: 0, blood: 0, reap: 0, hits: 0, miss: 0,
        sips: 0, tough: 0, trapCd: 0, mono: 0, monoCd: 10, wakeK: '', wardTip: 0, sayAt: -9, sayK: {}, sayI: {}, why: '觀察中', n: { say: 0, pick: 0 }
    })
    G.pending.push({ t: 2.8, fn: () => { if (e.hp > 0) gkSay(e, m, 'intro_' + tk, 3) } })
}
const lkTag = (e, m) => lichName(e, [PH_TAG[e.ph], m.rattleT > 0 ? '失態' : e.bar ? '魂盾' : e.cast && e.cast.k === 'sip' ? '汲取' : ''].filter(Boolean).join('・'))
const lkMinions = (e, R) => { let n = 0; for (const o of G.enemies) if (o.hp > 0 && !o.d.boss && !o.d.still && (!R || Math.hypot(o.x - e.x, o.y - e.y) < R)) n++; return n }
// 預判的落點：玩家目前位置 + 牠看到的走向 × t 秒（最多 max）；這一種瞄法最近沒打中（m.lead 低）或失態時就瞄腳下
function lkAim(m, t, max) {
    const p = G.p; if (m.rattleT > 0 || m.lead < 0.6) return [p.x, p.y]
    let ox = m.vx * t, oy = m.vy * t; const l = Math.hypot(ox, oy); if (l > max) { ox *= max / l; oy *= max / l }
    return [p.x + ox, p.y + oy]
}
// 瘴氣放哪裡：佈局連招 → 你上次逃出漩渦的方向（沒有紀錄就用現在的走向）；站樁 → 腳下；否則放在走向的前方
function lkWitherAt(m) {
    const p = G.p
    if (m.wAim === 'exit') { const a = m.exitA != null ? m.exitA : Math.hypot(m.vx, m.vy) > 40 ? Math.atan2(m.vy, m.vx) : rnd(0, TAU); return [p.x + Math.cos(a) * 205, p.y + Math.sin(a) * 150] }
    if (m.stillT > 1.2) return [p.x, p.y]
    return lkAim(m, 0.9, 150)
}
function lkSense(e, m, dt, d) {
    const p = G.p
    if (m.rattleT > 0 && (m.rattleT -= dt) <= 0) { m.calm = 1; m.cool = LK.rattle.cool; lkTag(e, m); gkSay(e, m, 'compose', 2); m.why = '重新冷靜下來' }
    if ((m.sT -= dt) > 0) return
    const s = LK.see; m.sT = s
    m.vx += ((p.x - m.px) / s - m.vx) * 0.5; m.vy += ((p.y - m.py) / s - m.vy) * 0.5; m.px = p.x; m.py = p.y
    const sp = Math.hypot(m.vx, m.vy); m.far += (d - m.far) * 0.25
    m.nearT = d < 150 ? m.nearT + s : Math.max(0, m.nearT - s * 2); m.farT = m.far > 380 ? m.farT + s : Math.max(0, m.farT - s * 2); m.stillT = sp < 28 ? m.stillT + s : 0
    m.cool -= s; m.monoCd -= s; m.trapCd -= s; if (m.potP > 0) m.potP -= s; if (m.reap > 0) m.reap -= s
    if (p.hp < m.php - 1) m.hurtAt = G.t; m.php = p.hp
    if (BD.dbg && G.bd) bdDbg('🧪 ' + m.T.name + '｜冷靜 ' + Math.round(clamp(m.calm, 0, 1) * 100) + '%' + (m.rattleT > 0 ? '｜失態 ' + Math.ceil(m.rattleT) + ' 秒' : '') + (m.plan ? '｜佈局中' : '') + '｜' + m.why)
    if (p.dead) { if (!m.won) { m.won = 1; gkSay(e, m, 'kill', 3) } return }
    // 上一招的結果：出手後的時間窗內玩家有沒有掉血 → 這招（與這種瞄法）的記憶
    const q = m.pend
    if (q && (m.hurtAt > q.t0 || G.t > q.t1)) {
        const got = m.hurtAt > q.t0; m.pend = null
        m.mem[q.k] = m.mem[q.k] * 0.65 + (got ? 1.45 : 0.6) * 0.35
        if (q.lead) m.lead = clamp(m.lead * 0.6 + (got ? 1.5 : 0.35) * 0.4, 0.3, 1.6)
        if (got) { m.hits++; m.miss = 0; if (q.k === 'trap') m.n.trapHit = (m.n.trapHit | 0) + 1; if (m.monoCd <= 0 && m.hits >= 3 && m.rattleT <= 0 && Math.random() < m.T.mono) m.mono = 1; else gkSay(e, m, q.combo ? 'combo' : q.lead ? 'lead' : 'hit', 0) }
        else { m.hits = 0; m.miss++; if (m.miss >= 3) { m.miss = 0; m.calm -= 0.08; gkSay(e, m, m.mem[q.k] < 0.75 ? 'adapt' : 'miss', 1) } }
    }
    // 漩渦：記住你從哪個方向逃出去（下次佈局先封那一側）
    const V = G.vortex
    if (V && V.e === e && !V.lkOut && Math.hypot(p.x - V.x, (p.y - V.y) / 0.7) > VORTEX.R) { V.lkOut = 1; m.exitA = Math.atan2(p.y - V.y, p.x - V.x) }
    const stun = e.stun > 0 || !!e.ritual || !!e.doom
    // 喝藥水、殘血 → 改變招式偏好（不是加傷害）
    const pu = gkPots(); if (m.pot0 < 0) m.pot0 = pu
    if (pu > m.pot0) { m.potN += pu - m.pot0; m.pot0 = pu; m.potT = 8 }
    if (m.potT > 0 && (m.potT -= s) <= 0) m.potN = 0
    if (m.potN >= 2 && !stun) { m.potN = 0; m.potP = 7; m.why = '看到你連喝藥水 → 用瘴氣逼你離開'; gkSay(e, m, 'pot', 2) }
    if (p.hp < p.maxHp * 0.3) { if (!m.blood && !stun) { m.blood = 1; m.reap = 7; m.why = '看到你殘血 → 改用彈幕收割'; gkSay(e, m, 'blood', 1) } } else if (p.hp > p.maxHp * 0.6) m.blood = 0
    // 痛覺與被爆發（虛弱、儀式中挨打不算：那是玩家應得的窗口）
    const dd = stun ? 0 : (m.dmT - m.dm0) / e.maxHp / s; m.dm0 = m.dmT; m.pain += (dd - m.pain) * 0.3
    if ((m.hpT += s) >= 2) { const lost = (m.hp0 - e.hp) / e.maxHp; m.hp0 = e.hp; m.hpT = 0; if (lost > LK.burst && !stun) { m.calm -= 0.15; m.why = '被爆發 → 想拉開或張盾'; gkSay(e, m, 'burst', 1) } }
    if (stun) return
    if (m.farT > 5) gkSay(e, m, 'kite', 0)
    m.calm = Math.min(1, m.calm + 0.003 * m.T.calm)
    if (m.calm <= 0 && m.rattleT <= 0) { // 失態
        if (m.cool > 0) m.calm = 0.25
        else { m.rattleT = LK.rattle.dur; m.plan = ''; m.n.rattle = (m.n.rattle | 0) + 1; lkTag(e, m); gkSay(e, m, 'rattle', 3); m.why = '計畫被打亂 → 失態（不預判、不防禦）'; G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 170, t: 0, life: 0.5, s: 1, g: 5 }); tone(160, 0.5, 'sawtooth', 0.08, 300) }
    }
}
function lkWake(e, m) {
    m.dm0 = m.dmT; m.pain = 0; m.hp0 = e.hp; m.hpT = 0; lkTag(e, m)
    const k = m.wakeK || 'wake'; m.wakeK = ''; gkSay(e, m, k, 2); m.why = '恢復行動'
}
// 獨白：得手之後站著說話的破綻
function lkIdle(e, m) {
    if (!m.mono) return false
    m.mono = 0; m.monoCd = LK.mono.cd; m.hits = 0; m.n.mono = (m.n.mono | 0) + 1
    e.cast = { k: 'mono', t: 0, wind: 0, done: true, hold: LK.mono.t }; e.state = 'recover'; e.stT = 0; e.gcd = LK.mono.t + 0.3
    gkSay(e, m, 'mono', 3); m.why = '得手了 → 獨白（破綻）'
    return true
}
function lkChoose(e, m, d) {
    const P = e.ph, c = e.cds, T = m.T, rt = m.rattleT > 0, pf = T.pf, hpk = e.hp / e.maxHp
    const can = (k) => LICH[k].cd[P - 1] && c[k] <= 0
    if (m.plan) { const k = m.plan; m.plan = ''; if (can(k)) { m.why = '佈局完成 → ' + LK_WHY[k]; m.comboOn = 1; m.cage = 0; m.cut = 0; m.wAim = ''; return k } } // 佈局連招的第二招
    let best = '', bs = 0
    const tryK = (k, v) => { v = v * (pf[k] || 1) * m.mem[k] * (e.last === k ? 0.35 : 1) + Math.random() * 0.3; if (v > bs) { bs = v; best = k } }
    const mn = lkMinions(e, 0)
    if (can('vortex')) tryK('vortex', 1.2 + (m.farT > 3 ? 0.2 : 0))
    if (can('raise') && mn < LK.minMax) tryK('raise', (mn < 3 ? 1.15 : 0.7) + (m.farT > 3 ? 0.3 : 0) + (hpk < LK.sip.hp && m.sips < LK.sip.max && mn < 2 && !rt ? 0.5 : 0))
    if (can('wither')) tryK('wither', 0.95 + (m.stillT > 1.2 ? 0.5 : 0) + (m.potP > 0 ? 0.45 : 0))
    if (can('spikes')) tryK('spikes', d < 190 ? 1.35 : 0.95)
    if (can('volley')) tryK('volley', 0.85 + (d > 320 ? 0.3 : 0) + (m.reap > 0 ? 0.5 : 0))
    if (!rt) { // 自主生存：失態時顧不上
        if (c.ward <= 0 && d < 300 && m.pain > LK.ward.pain) tryK('ward', (1.1 + Math.min(0.6, m.pain * 28)) * T.ward)
        if (c.sip <= 0 && hpk < LK.sip.hp && m.sips < LK.sip.max && lkMinions(e, LK.sip.R) >= 2) tryK('sip', ((mn >= 3 ? 1.3 : 0.95) + (hpk < 0.35 ? 0.3 : 0)) * T.sip)
    }
    if (!best) return ''
    m.n.pick++; m.cage = 0; m.cut = 0; m.wAim = ''; m.comboOn = 0
    let why = LK_WHY[best]
    if (best === 'spikes' && d < 190 && !rt) { m.cage = 1; why = '你貼得太近 → 骨牢'; gkSay(e, m, 'cage', 1) }
    else if (best === 'raise') { if (m.farT > 3 && !rt) { m.cut = 1; why = '你一直拉遠 → 亡者截退路' } else if (hpk < LK.sip.hp && mn < 2 && m.sips < LK.sip.max && !rt) { why = '想汲取但沒有亡者 → 先召喚'; gkSay(e, m, 'sneed', 1) } }
    else if (best === 'wither' && m.stillT > 1.2) { why = '你站著不動 → 瘴氣放腳下'; gkSay(e, m, 'still', 1) }
    else if (best === 'vortex' && !rt && P >= 2 && c.wither <= 2 && e.last !== 'wither' && Math.random() < 0.55 * T.combo) { // 佈局：先封一側，再放漩渦
        m.plan = 'vortex'; m.wAim = 'exit'; best = 'wither'; m.n.combo = (m.n.combo | 0) + 1; why = '佈局：先用瘴氣封住你' + (m.exitA != null ? '上次逃跑的方向' : '前進的方向') + '，再放漩渦'
    }
    else if ((best === 'volley' || best === 'spikes') && !rt && m.lead >= 0.6 && Math.hypot(m.vx, m.vy) > 60) why += '（預判走向）'
    else if (rt) why = '失態・' + why
    m.why = why
    return best
}
// 出手時記下「要觀察結果的時間窗」
function lkCastNote(e, m, k) {
    if (k === 'ward' || k === 'sip') return
    const w = e.cast.wind, t1 = k === 'vortex' ? w + VORTEX.pull + 0.3 : k === 'wither' ? w + 3 : k === 'raise' ? 0 : w + 2.2
    const lead = (k === 'volley' || (k === 'spikes' && !m.cage)) && m.rattleT <= 0 && m.lead >= 0.6 && Math.hypot(m.vx, m.vy) > 60
    if (t1) m.pend = { k, t0: G.t + w * 0.8, t1: G.t + t1, lead, combo: k === 'vortex' && !!m.comboOn }
}
// 瞬移：被貼身幾秒（看個性）、或被貼身猛打；失態時反應變慢
function lkBlinkWant(e, m, d) {
    e.near = m.nearT
    if (e.blinkCd > 0 || e.bar) return false
    return m.nearT > m.T.blink * (m.rattleT > 0 ? 1.6 : 1) || (m.rattleT <= 0 && m.nearT > 0.8 && m.pain > 0.012)
}
// 落點：在玩家周圍挑離自己現在位置遠、背對玩家走向、而且和玩家之間隔著瘴氣的一側
function lkBlinkTo(e, m) {
    const p = G.p, back = Math.atan2(e.y - p.y, e.x - p.x); let ba = back + rnd(-0.9, 0.9), bv = -1e9
    m.n.blink = (m.n.blink | 0) + 1; m.nearT = 0
    if (m.rattleT > 0) return ba
    for (let i = 0; i < 6; i++) {
        const a = back + (i / 6) * TAU + rnd(-0.3, 0.3), x = p.x + Math.cos(a) * 230, y = p.y + Math.sin(a) * 170
        let v = Math.hypot(x - e.x, y - e.y) * 0.004 - (m.vx * Math.cos(a) + m.vy * Math.sin(a)) * 0.004 + Math.random() * 0.4
        for (const f of G.fields) { const u = clamp(((f.x - p.x) * (x - p.x) + (f.y - p.y) * (y - p.y)) / ((x - p.x) ** 2 + (y - p.y) ** 2), 0, 1); if (Math.hypot(p.x + (x - p.x) * u - f.x, p.y + (y - p.y) * u - f.y) < f.R) v += 0.7 }
        if (v > bv) { bv = v; ba = a }
    }
    return ba
}
// 原地留下靈爆陷阱（0.9 秒預警的圓形範圍）
function lkTrap(e, m) {
    const Tr = LK.trap; if (m.rattleT > 0 || m.trapCd > 0) return
    m.trapCd = Tr.cd; hazard(e.x, e.y, Tr.R, Tr.t, e.dmg * Tr.dmg, { spr: 'lnova', ss: 0.5 })
    m.pend = { k: 'trap', t0: G.t + Tr.t * 0.8, t1: G.t + Tr.t + 0.4, lead: false, combo: false }
    m.why = '被貼身 → 瞬移並留下陷阱'; gkSay(e, m, 'trap', 1)
}
// ── 魂盾
function lkWardUp(e, m, c) {
    const W = LK.ward
    e.bar = { pool: e.maxHp * W.pool, max: e.maxHp * W.pool, brk: 0, nt: 0 }; c.hold = W.dur; e.gcd = W.dur + 1
    tgAdd(e.x, e.y, W.R, W.dur, 0, { lk: 1 })
    m.n.ward = (m.n.ward | 0) + 1; lkTag(e, m); gkSay(e, m, 'ward', 2); m.why = '被打痛了 → 魂盾（吸收後反噬）'
    if (!m.wardTip) { m.wardTip = 1; banner('魂盾：打破它，或在爆發前離開紅圈') }
    G.fx.push({ type: 'ring', x: e.x, y: e.y, R: 150, t: 0, life: 0.4, s: 1, g: 1 }); tone(520, 0.3, 'sine', 0.07, 400)
}
function lkWardHit(e, dmg) {
    const b = e.bar, W = LK.ward; if (b.brk) return dmg
    b.pool -= dmg
    if ((b.nt -= 1) <= 0) { b.nt = 6; addNum(e.x, e.y - 120, '魂盾', '#b8a0ff') }
    if (b.pool <= 0) { b.brk = 1; return dmg } // 打破的這一下照原本的傷害
    return dmg * (1 - W.cut)
}
function lkWardEnd(e, m, brk) {
    const W = LK.ward, p = G.p; e.bar = null
    for (const t of G.telegraphs) if (t.lk) t.life = t.t
    e.cds.ward = W.cd[e.ph - 1]
    if (brk) { // 被打破：踉蹌（不追加易傷），冷靜值下降
        e.cast = null; e.state = 'chase'; e.stun = W.brk; e.gcd = 0.6; m.calm -= 0.4; m.mem.ward *= 0.6; m.n.wbrk = (m.n.wbrk | 0) + 1; m.wakeK = ''
        addNum(e.x, e.y - 150, '魂盾破碎', '#ffd04a', true); sprFx('shock', e.x, e.y - 60, 0.5, { s: 1.5, f1: 12 }); G.shake = Math.max(G.shake, 8); tone(1200, 0.3, 'triangle', 0.09, -800)
        gkSay(e, m, 'wbrk', 3); m.why = '魂盾被打破 → 踉蹌'
    } else { // 撐完：把吸收的力量還給周圍
        sprFx('lnova', e.x, e.y, 0.7, { s: 2.3, f1: 7 }); G.shake = Math.max(G.shake, 12); sfx('monster-landing', 1, 0, 0.8); tone(70, 0.6, 'sawtooth', 0.11, 120)
        const inR = !p.dead && Math.hypot(p.x - e.x, (p.y - e.y) / 0.7) < W.R, got = inR && !(p.dashT > 0) && !(p.god > 0)
        if (inR) hurtPlayer(e.dmg * W.dmg, 'slam')
        m.mem.ward = Math.min(1.4, m.mem.ward * 0.7 + (got ? 0.5 : 0.33)); m.n[got ? 'wnova' : 'wsafe'] = (m.n[got ? 'wnova' : 'wsafe'] | 0) + 1
        gkSay(e, m, got ? 'wnova' : 'wsafe', 2); m.why = got ? '魂盾撐完 → 反噬命中' : '魂盾撐完 → 你退開了'
    }
    lkTag(e, m)
}
// ── 靈魂汲取
function lkSipUp(e, m, c) {
    const S = LK.sip, list = []
    for (const o of G.enemies) if (o.hp > 0 && !o.d.boss && !o.d.still && !o.elite && Math.hypot(o.x - e.x, o.y - e.y) < S.R) list.push(o)
    list.sort((a, b) => (m.tough ? b.maxHp - a.maxHp : 0) || Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y)) // 上次被反制過 → 改挑比較耐打的亡者
    c.links = list.slice(0, S.n); c.n0 = c.links.length; c.hold = S.dur; e.gcd = S.dur + 1; m.sips++; e.cds.sip = S.cd[e.ph - 1]
    if (!c.n0) { c.hold = 0.2; return }
    m.n.sip = (m.n.sip | 0) + 1; lkTag(e, m); gkSay(e, m, 'sip', 2); m.why = '生命降低 → 汲取 ' + c.n0 + ' 隻亡者'
    banner('靈魂汲取：擊殺被連結的亡者！'); tone(200, S.dur, 'sine', 0.05, 500)
}
function lkChannel(e, m, c, dt) {
    if (c.k === 'ward') { const b = e.bar; if (!b) return; if (b.brk) lkWardEnd(e, m, 1); else if (c.t >= c.wind + LK.ward.dur - 0.02) lkWardEnd(e, m, 0); return }
    if (!c.links || !c.n0 || c.end) return
    const S = LK.sip; let alive = 0; for (const o of c.links) if (o.hp > 0) alive++
    if (!alive) { // 祭品全被殺掉 → 反噬：虛弱
        c.end = 1; e.cast = null; e.state = 'chase'; e.stun = e.vuln = S.back; e.gcd = 0.6; m.calm -= 0.5; m.mem.sip *= 0.55; m.tough = 1; m.n.sback = (m.n.sback | 0) + 1; m.wakeK = ''
        lichName(e, '反噬'); banner('汲取被打斷！巫妖王遭到反噬'); addNum(e.x, e.y - 150, '反噬', '#ffd04a', true); sprFx('shock', e.x, e.y - 60, 0.5, { s: 1.6, f1: 12 }); G.shake = Math.max(G.shake, 9); tone(1300, 0.35, 'triangle', 0.09, -900)
        gkSay(e, m, 'sback', 3); m.why = '祭品被殺光 → 反噬（虛弱）'; return
    }
    if (c.t >= c.wind + S.dur - 0.02) { // 吞掉還活著的
        c.end = 1; const h = Math.min(e.maxHp - e.hp, e.maxHp * S.heal * alive); e.hp += h; m.hp0 = e.hp
        for (const o of c.links) if (o.hp > 0) { sprFx('lnova', o.x, o.y, 0.45, { s: 0.45, f1: 7 }); o.hp = 0; killEnemy(o) }
        if (h > 1) addNum(e.x, e.y - 150, '+' + Math.round(h), '#8fe8a0', true)
        m.mem.sip = Math.min(1.4, m.mem.sip + 0.15); m.n.sfed = (m.n.sfed | 0) + 1; lkTag(e, m); gkSay(e, m, 'sfed', 2); m.why = '汲取成功（' + alive + '／' + c.n0 + '）'
    }
}
// 儀式、審判、死亡：收掉魂盾與連結
function lkClear(e) {
    if (e.bar) { e.bar = null; for (const t of G.telegraphs) if (t.lk) t.life = t.t }
    if (e.m) e.m.plan = ''
}
// 魂盾：半透明的結界＋腳下一圈剩餘量（越接近被打破越紅）
function lkDrawWard(o, k) {
    k = clamp(k, 0, 1)
    ctx.globalAlpha = 0.35 + 0.25 * k + Math.sin(G.t * 7) * 0.06; drawFx('bubble', (G.t * 10) % 8, o.x, o.y - 95, 2.7); ctx.globalAlpha = 1
    ctx.save(); ctx.translate(o.x, o.y - 6); ctx.scale(1, 0.45)
    ctx.strokeStyle = 'rgba(8,10,20,0.7)'; ctx.lineWidth = 11; ctx.beginPath(); ctx.arc(0, 0, 86, 0, TAU); ctx.stroke()
    ctx.strokeStyle = 'rgb(' + Math.round(150 + 105 * (1 - k)) + ',' + Math.round(150 * k + 60) + ',' + Math.round(235 * k + 20) + ')'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(0, 0, 86, -Math.PI / 2, -Math.PI / 2 + TAU * k); ctx.stroke()
    ctx.restore()
}
// 靈魂汲取：巫妖王和被連結的亡者之間的魂線；亡者腳下有記號
function lkDrawSip(o, c) {
    const u = clamp((c.t - c.wind) / LK.sip.dur, 0, 1)
    ctx.lineCap = 'round'
    for (const l of c.links) {
        if (!(l.hp > 0)) continue
        ctx.strokeStyle = 'rgba(8,20,12,0.6)'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(o.x, o.y - 96); ctx.lineTo(l.x, l.y - 22); ctx.stroke()
        ctx.strokeStyle = 'rgba(140,255,170,' + (0.55 + 0.35 * Math.sin(G.t * 14)) + ')'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(o.x, o.y - 96); ctx.lineTo(l.x, l.y - 22); ctx.stroke()
        const bx = l.x + (o.x - l.x) * u, by = l.y - 22 + (o.y - 96 - (l.y - 22)) * u; ctx.fillStyle = '#eaffef'; ctx.beginPath(); ctx.arc(bx, by, 5, 0, TAU); ctx.fill()
        ctx.strokeStyle = 'rgba(255,220,90,0.9)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(l.x, l.y, 26, 11, 0, 0, TAU); ctx.stroke()
    }
    ctx.lineCap = 'butt'
}

// ───────────────────────── player & pickups ─────────────────────────
// 鍵盤 + 虛擬搖桿 → 移動向量（長度 0..1）。戰鬥與城鎮共用。
function readMove() {
    if (G && G.demo) return G.dmv // 選角畫面的示範：角色由 crTick 操控
    let mx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0), my = (keys.KeyS || keys.ArrowDown ? 1 : 0) - (keys.KeyW || keys.ArrowUp ? 1 : 0)
    if (joy.on) { const jx = joy.x - joy.ox, jy = joy.y - joy.oy, jl = Math.hypot(jx, jy); if (jl > 8) { const m = Math.min(1, jl / 46); mx = (jx / jl) * m; my = (jy / jl) * m } }
    let l = Math.hypot(mx, my); if (l > 1) { mx /= l; my /= l; l = 1 }
    return [mx, my, l]
}
function updatePlayer(dt) {
    const p = G.p
    if (p.dead) { p.dead += dt; if (p.dead > 1.6 && state === 'play' && !G.raid) gameOver(); return } // 團本：倒地後等隊友救援，不會直接結束
    const [mx, my, l] = readMove()
    p.moving = l > 0.05
    if (p.moving) { p.fa = Math.atan2(my, mx); p.dir = dirOf(mx, my) }
    p.at += dt; if (p.inv > 0) p.inv -= dt; if (p.god > 0) p.god -= dt; if (p.binv > 0) p.binv -= dt; if (p.einv > 0) p.einv -= dt; if (p.atkT > 0) p.atkT -= dt * (G.tf || G.nf ? afOf(G).F.anim : 1); if (p.dashCd > 0) p.dashCd -= dt; if (p.skT > 0) p.skT -= dt
    if (p.slowT > 0) p.slowT -= dt
    const sp = G.st.speed * (G.tf || G.nf ? afOf(G).F.spd : 1) * (G.ovT > 0 ? 1.15 : 1) * (p.gold > 0 && G.goldSpd ? 1 + G.goldSpd : 1) * (p.slowT > 0 ? 0.6 : 1)
    let vx = mx * sp, vy = my * sp
    if (p.dashT > 0) { p.dashT -= dt; if (G.cls !== 'mage') { vx = p.dvx * 430; vy = p.dvy * 430 } }
    if (p.pullRes > 0) p.pullRes -= dt
    if (G.vortex) vortexTick(dt) // 巫妖王的死亡漩渦：把玩家往中心拉（越靠近中心越強；翻滾／閃現期間與之後的短時間幾乎不受牽引）
    if (G.vortex && G.vortex.t >= G.vortex.wind && p.dashT <= 0) {
        const V = G.vortex, dx = V.x - p.x, dy = V.y - p.y, d = Math.hypot(dx, dy), de = Math.hypot(dx, dy / 0.7)
        if (de < VORTEX.R && d > 8) { const v = VORTEX.base * (VORTEX.v0 + (VORTEX.v1 - VORTEX.v0) * (1 - de / VORTEX.R)) * (p.pullRes > 0 ? VORTEX.resK : 1); vx += (dx / d) * v; vy += (dy / d) * v; p.pulled = 0.15 }
    }
    if (p.pulled > 0) p.pulled -= dt
    p.mvx = vx; p.mvy = vy // 這一幀的移動速度：快速近戰怪攔截、弓手預判用
    p.x += vx * dt; p.y += vy * dt
    // tree / rock collision
    const cx = Math.floor(p.x / CHUNK), cy = Math.floor(p.y / CHUNK)
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const o of chunkProps(cx + a, cy + b)) {
        const dx = p.x - o.x, dy = (p.y - o.y) * 1.6, d = Math.hypot(dx, dy) || 0.01, min = o.t.r + 10
        if (d < min) { p.x += (dx / d) * (min - d); p.y += (dy / d) * (min - d) / 1.6 }
    }
    if (G.raid) RAID.move(p)
    if (G.st.regen && p.hp < p.maxHp) p.hp = Math.min(p.maxHp, p.hp + G.st.regen * dt)
    $('#btnDash').classList.toggle('cd', p.dashCd > 0)
}
function dash() {
    const p = G && G.p; if ((state !== 'play' && !(G && G.demo)) || !p || p.dead || p.dashCd > 0) return
    p.dashT = 0.3; p.dashCd = G.dashCd; p.dvx = Math.cos(p.fa); p.dvy = Math.sin(p.fa); p.dir = dirOf(p.dvx, p.dvy)
    if (G.vortex) { p.pullRes = 0.3 + VORTEX.res; if (p.pulled > 0) { addNum(p.x, p.y - 60, '掙脫', '#8fd0ff', true); tone(1200, 0.12, 'square', 0.05, 600) } }
    gearDash(p)
    if (G.cls === 'archer') G.quickT = 2 // 翻滾後長弓射速提高
    if (G.cls === 'swordsman') { // 瞬步：斬擊突進路徑上的敵人
        const a = p.fa, x = p.x, y = p.y, dmg = (12 + p.pl * 2) * (1 + 0.25 * J('sp_step')), gh = gcap(0.5, 1.5)
        G.stepT = 1.2 // 瞬步後的第一刀是拔刀（見 swordsmanWeapons）
        G.fx.push({ type: 'dline', x, y, a, len: 150, wid: 30, g: p.dir, s: 1, t: 0, life: 0.3 }); G.fx.push({ type: 'ghost', x, y, g: p.dir, t: 0, life: 0.28 }) // 起步處留下殘影
        G.pending.push({ t: 0.08, fn: () => { for (const e of lineHits(x, y - 22, a, 170, 34)) { hitEnemy(e, dmg, Math.cos(a), Math.sin(a), 120); gh() } } })
        sfx('sword-fight', 0.5, 0, 1.4); return
    }
    if (G.cls === 'mage') { // 閃現：瞬間傳送，落點爆裂
        sprFx('portal', p.x, p.y - 34, 0.5, { s: 0.75, loop: 14, fade: 1 })
        p.x += p.dvx * 175; p.y += p.dvy * 175
        G.pending.push({ t: 0.13, fn: () => { aoe(p.x, p.y, 78 * G.st.area, (14 + p.pl * 2) * (1 + 0.25 * J('mp_blink')), 240) } })
        tone(1400, 0.18, 'sine', 0.07, -900); tone(500, 0.2, 'triangle', 0.05, 700, 0.05)
        return
    }
    sfx('roll', 0.6, 0)
}
function gainXp(v) {
    const p = G.p, a = v * G.st.xp * (G.pk && G.t < LORD_T / G.pk ? PACE2.xp : 1); p.xp += a
    while (p.xp >= xpNeed(p.lvl)) { p.xp -= xpNeed(p.lvl); p.lvl++; if (!G.sgMax) G.lvlQueue++ }
}
// 討伐完成（終局王倒下）後自動吸到身上的東西：可以帶回城鎮的戰利品（卷軸這類當場用的不算）
const VAC = { coin: 1, gear: 1, stone: 1, potion: 1 }
function updatePickups(dt) {
    const p = G.p, mr = G.st.magnet
    for (let i = G.gems.length - 1; i >= 0; i--) {
        const g = G.gems[i], dx = p.x - g.x, dy = p.y - 14 - g.y, d = Math.hypot(dx, dy) || 1
        if (!g.pull && d < mr) g.pull = true
        if (g.pull) {
            g.s = Math.min(g.s + dt * 1400, 760); g.x += (dx / d) * g.s * dt; g.y += (dy / d) * g.s * dt
            if (d < 18) { G.gems.splice(i, 1); gainXp(g.v); gemSound(); if (G.stat) G.stat.xpP += g.v }
        }
    }
    for (let i = G.items.length - 1; i >= 0; i--) {
        const it = G.items[i]; it.t += dt
        if (it.type === 'fxbeam') { if (it.t > 20) G.items.splice(i, 1); continue } // Beta 預覽的假光束：碰不到、吸不走
        if (it.hold) continue // 團本噴寶演出中：全部落地之前不吸、不撿
        const dx = p.x - it.x, dy = p.y - 14 - it.y, d = Math.hypot(dx, dy) || 1
        if (it.pull && it.type === 'chest' && d < 30) it.pull = false // 吸收之卷吸過來的寶箱：到身邊就停（碰到就打開；選了「不開」的不會一直黏著）
        if ((G.vac && VAC[it.type]) || it.pull) { it.vs = Math.min((it.vs || 160) + dt * 1300, 980); it.x += (dx / d) * Math.min(it.vs * dt, d); it.y += (dy / d) * Math.min(it.vs * dt, d) } // 討伐完成：全場戰利品自動吸過來
        else if (((it.type === 'coin' || it.type === 'potion') && d < mr) || (it.type === 'gear' && d < mr * 1.8)) { it.x += (dx / d) * 420 * dt; it.y += (dy / d) * 420 * dt }
        if (it.wait && d > 80) it.wait = false // 選了「不開」的寶箱：走開再回來才會再問
        if (G.gearOn && (it.type === 'chest' || it.type === 'bchest')) { // 碰到時打開：戰地寶箱三選一 BUFF、討伐寶箱開獎勵盤面
            if (d < 30 && !p.dead && !it.wait && it.t > 0.5 && state === 'play') { if (it.type === 'chest') openChest(it); else openWheel(false) }
            continue
        }
        if (d < 26 && !p.dead) {
            G.items.splice(i, 1)
            if (G.stat) { if (it.type === 'coin') G.stat.cP += it.v; else if (it.type === 'scroll') G.stat.scP++ }
            if (it.type === 'coin') { const v = Math.ceil(it.v * G.st.greed); G.gold += v; if (it.n) addNum(p.x, p.y - 50, '+' + v, '#ffd04a'); tone(1250, 0.09, 'square', 0.04); tone(1660, 0.12, 'square', 0.04, 0, 0.06) }
            else if (it.type === 'scroll') { for (const g of G.gems) g.pull = true; for (const o of G.items) if (o.type !== 'bchest') o.pull = true; banner('吸收之卷'); tone(400, 0.5, 'sine', 0.08, 900) }
            else if (it.type === 'gear') { const I = ITEMS[it.k], q = I.q || 0; addNum(p.x, p.y - 64, I.name + (it.n > 1 ? ' ×' + it.n : ''), RARITY[q][1], true); tone(880 + q * 110, 0.1, 'triangle', 0.07); tone(1320 + q * 160, 0.16, 'triangle', 0.06, 0, 0.07); if (q >= 4) tone(1760 + q * 100, 0.4, 'sine', 0.07, 0, 0.16) }
            else if (it.type === 'potion') potPick(it)
            else if (it.type === 'stone') { if (!G.gearOn) G.stones++; addNum(p.x, p.y - 60, '強化石 +1', '#a8e4ff', true); tone(1500, 0.08, 'triangle', 0.06); tone(2000, 0.14, 'triangle', 0.05, 0, 0.06) }
            else if (it.type === 'chest') { G.gold += Math.ceil(25 * G.df.coin * G.st.greed); p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.2); openLevelUp(true) }
        }
    }
}

// ───────────────────────── 副本掉落・戰地寶箱・討伐寶箱（gearOn，測試中） ─────────────────────────
// G.gearOn 打開的戰鬥：
//   1. 菁英與王擊殺時呼叫 lootDrop：帳號玩家由伺服器擲骰（run_drop），訪客在本機照同一份表（src/loot.js）擲骰。
//      擲到的東西當場就記進 G.loot（伺服器那邊記在 runs 表），地上的裝備只是演出——沒撿到的結算時一樣帶回去。
//   2. 戰地寶箱免費：碰到就打開，三選一 BUFF（只在當局有效）。
//   3. 終局王倒下：清場、掉落討伐寶箱（每場重新產生的獎勵盤面），60 秒後自動結算。盤面與結果在王倒下的當下就決定並記錄，動畫只是演出。
const GX = (id) => !!(G && G.gfx && G.gfx[id])
const BF = (id) => (G && G.buffs && G.buffs[id]) || 0
const qCol = (k) => RARITY[(ITEMS[k] && ITEMS[k].q) || 0][1]
// 戰地寶箱的 BUFF。r：0 普通 1 稀有 2 史詩　max：最多幾層　ds：說明（字串，或 (層數) => 字串：效果隨層數改變的寫出該層的實際數字）
const buffDs = (k, n) => { const d = BUFFS[k].ds; return typeof d === 'function' ? d(Math.max(1, n | 0)) : d }
const BUFFS = {
    b_might: { name: '戰神祝福', g: '戰', c: '#ff8a7a', r: 0, max: 5, ds: '所有傷害 +12%' },
    b_haste: { name: '迅捷禱言', g: '迅', c: '#c8a8ff', r: 0, max: 5, ds: '技能冷卻 -7%' },
    b_area: { name: '巨人之握', g: '巨', c: '#8fd0ff', r: 0, max: 5, ds: '攻擊範圍 +10%' },
    b_hp: { name: '生命湧泉', g: '泉', c: '#ff7a9a', r: 0, max: 5, ds: '最大生命 +25，並回復 40% 生命' },
    b_def: { name: '鐵皮藥劑', g: '鐵', c: '#c0c8d8', r: 0, max: 4, ds: '防禦 +1' },
    b_speed: { name: '風行', g: '風', c: '#a8ffb0', r: 0, max: 4, ds: '移動速度 +8%' },
    b_crit: { name: '鷹眼', g: '鷹', c: '#ffd04a', r: 0, max: 5, ds: '暴擊率 +6%、暴擊傷害 +15%' },
    b_xp: { name: '啟蒙', g: '悟', c: '#9be36a', r: 0, max: 4, ds: '經驗值 +12%' },
    b_giant: { name: '屠王者', g: '屠', c: '#ff9a4a', r: 1, max: 3, ds: '對精英與王的傷害 +20%' },
    b_bolt: { name: '雷霆印記', g: '雷', c: '#bfe4ff', r: 1, max: 3, ds: '每 3.5 秒召喚落雷轟擊隨機敵人（每層多一道）' },
    b_orbit: { name: '守護靈', g: '靈', c: '#8fe8c4', r: 1, max: 3, ds: '一顆靈體環繞身邊，撞擊並擊退敵人（每層多一顆）' },
    b_thorn: { name: '荊棘外殼', g: '棘', c: '#7dffb0', r: 1, max: 3, ds: '被敵人碰觸時，反震周圍敵人並造成傷害' },
    b_leech: { name: '嗜血', g: '血', c: '#ff5a6a', r: 1, max: 3, ds: '每擊殺一隻敵人回復 0.15 生命' },
    b_nova: { name: '冰霜閃避', g: '霜', c: '#a8e4ff', r: 1, max: 3, ds: '翻滾／閃現時凍結周圍的敵人（每層凍更久）' },
    b_trail: { name: '烈焰足跡', g: '焰', c: '#ff9a4a', r: 1, max: 3, ds: '移動時留下灼燒敵人的火焰' },
    b_exec: { name: '處決', g: '斬', c: '#e0e0e0', r: 1, max: 3, ds: '命中生命過低的一般敵人時直接斬殺（每層門檻更高）' },
    b_bomb: { name: '連環屍爆', g: '爆', c: '#ffb86a', r: 1, max: 3, ds: (n) => `敵人死亡時有 ${8 * n}% 機率爆炸，傷害周圍敵人（每層 +8%）` },
    b_magnet: { name: '貪吃磁石', g: '磁', c: '#ffb86a', r: 1, max: 2, ds: '每隔一段時間自動吸取全場的經驗寶石' },
    b_revive: { name: '不死鳥之羽', g: '羽', c: '#ffcf4a', r: 2, max: 1, ds: '死亡時復活一次：回復 50% 生命並震開敵人' },
    b_berserk: { name: '背水一戰', g: '背', c: '#ff5a5a', r: 2, max: 2, ds: (n) => `生命越低傷害越高，瀕死時最高 +${40 * n}%（每層 +40%）` },
    b_stop: { name: '時之沙', g: '時', c: '#c79bff', r: 2, max: 2, ds: '每隔一段時間凍結畫面上所有敵人 2.5 秒' },
    b_ward: { name: '聖盾', g: '聖', c: '#fff0a8', r: 2, max: 2, ds: '定時獲得一層聖盾，抵擋一次傷害' }
}
const BUFF_W = [100, 46, 15], BUFF_R = ['普通', '稀有', '史詩'], BUFF_RC = ['#cfc4a8', '#7fb4ff', '#c98aff']
function rollBuffs() {
    const c = []
    for (const k in BUFFS) { const b = BUFFS[k], lv = BF(k); if (lv >= b.max || (k === 'b_revive' && G.revUsed)) continue; c.push({ kind: 'b', k, lv, w: BUFF_W[b.r] * (lv ? 1.25 : 1) }) }
    const out = []
    while (out.length < 3 && c.length) { let tot = 0; for (const x of c) tot += x.w; let r = Math.random() * tot, idx = 0; for (let i = 0; i < c.length; i++) if ((r -= c[i].w) < 0) { idx = i; break } out.push(c.splice(idx, 1)[0]) }
    if (!out.length) out.push({ kind: 'heal' }) // 全部抽完：只剩補給（「王國賞金」已移除：戰場選項不給金幣）
    return out
}
// 戰地寶箱：免費。碰到就打開，三選一 BUFF（只在這場有效）
let chestIt = null
function openChest(it) {
    if (state !== 'play' || chestIt) return
    state = 'chest'; chestIt = it
    const i = G.items.indexOf(it); if (i >= 0) G.items.splice(i, 1)
    choices = rollBuffs(); it.cards = true; G.chestN++
    $('#chestTitle').textContent = '戰地寶箱・選擇一項祝福'
    const el = $('#chestBody'); el.innerHTML = '<div id="chestCards" class="cards3"></div><div class="hint">點選或按 1 / 2 / 3　（BUFF 只在這場戰鬥有效）</div>'
    choices.forEach((ch, j) => { const card = cardEl(ch, j); card.onclick = () => chestPick(j); el.firstChild.appendChild(card) })
    show('#chest', true); chooseLock = performance.now() + 350; Q.emit('chest')
    tone(523, 0.12, 'triangle', 0.1); tone(659, 0.12, 'triangle', 0.1, 0, 0.09); tone(784, 0.12, 'triangle', 0.1, 0, 0.18); tone(1047, 0.3, 'triangle', 0.1, 0, 0.27)
}
function chestAct() { } // 舊版（花金幣開箱）的按鈕，已不使用
function chestPick(i) {
    if (state !== 'chest' || !chestIt || !chestIt.cards || !choices[i] || performance.now() < chooseLock) return
    const ch = choices[i], p = G.p
    if (SPEC.on) SPEC.pick = [ch.kind, ch.k || '', ch.lv || 0]
    if (ch.kind === 'b') {
        G.buffs[ch.k] = ch.lv + 1; if (G.stat) G.stat.bq[BUFFS[ch.k].r]++
        if (ch.k === 'b_hp') { p.maxHp += 25; p.hp = Math.min(p.maxHp, p.hp + 25 + p.maxHp * 0.4) }
    } else if (ch.kind === 'heal') p.hp = Math.min(p.maxHp, p.hp + 40)
    calcStats(); updateSlots()
    chestIt = null; show('#chest', false); state = 'play'; p.god = Math.max(p.god, 0.6)
    tone(880, 0.15, 'sine', 0.08, 400)
}

// 每一幀：BUFF 與裝備特殊能力的計時效果，以及當下的傷害倍率 G.dmgX
function buffTick(dt) {
    const p = G.p, B = G.buffs, X = G.bx, lvl = p.pl, area = G.st.area, hpR = p.hp / p.maxHp
    let x = 1
    if (G.gfx.rage && hpR < 0.5) x *= 1.2
    if (G.kingT > 0) { G.kingT -= dt; x *= 1.3 }
    if (G.soulN) x *= 1 + Math.min(25, Math.floor(G.soulN / 40)) / 100
    if (B.b_berserk) x *= 1 + 0.4 * B.b_berserk * clamp(1 - hpR, 0, 1)
    if (G.tf || G.nf) x *= afOf(G).F.dmg // 變身
    if (G.aw) x *= awTick(dt, hpR) // 高階強化覺醒：星輝共鳴、生命泉湧
    G.dmgX = x
    if (B.b_bolt && (X.bolt -= dt) <= 0) {
        const pool = inView(); X.bolt = pool.length ? 3.5 : 0.4
        for (let i = 0; i < B.b_bolt && pool.length; i++) { const t = pick(pool); sprFx('lightning', t.x, t.y, 0.4, { s: 1.5 }); aoe(t.x, t.y, 58 * area, 22 + lvl * 2.5, 60) }
        if (pool.length) tone(900, 0.07, 'square', 0.03, -700)
    }
    if (B.b_orbit) {
        X.orbA += dt * 3.2
        if ((X.orbT -= dt) <= 0) { X.orbT = 0.22; for (let i = 0; i < B.b_orbit; i++) { const a = X.orbA + (i / B.b_orbit) * TAU; aoe(p.x + Math.cos(a) * 82 * area, p.y - 14 + Math.sin(a) * 60 * area, 24, 9 + lvl * 1.3, 110) } }
    }
    if (B.b_trail && p.moving && (X.trail -= dt) <= 0) { X.trail = 0.42; G.fx.push({ type: 'fire', x: p.x, y: p.y, R: 40, t: 0, life: 2.2, dmg: (3 + lvl * 0.5) * B.b_trail, burnD: 2 + B.b_trail, tick: 0.25 }) }
    if (B.b_magnet && (X.mag -= dt) <= 0) { X.mag = 28 - 7 * B.b_magnet; for (const g of G.gems) g.pull = true; tone(400, 0.4, 'sine', 0.06, 900) }
    if (B.b_stop && (X.stop -= dt) <= 0) {
        X.stop = 50 - 10 * B.b_stop
        for (const e of inView()) if (!e.d.boss) e.freeze = Math.max(e.freeze, 2.5)
        G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 420, t: 0, life: 0.5, s: 1, g: 2 }); banner('時之沙'); tone(1800, 0.5, 'sine', 0.07, -1500)
    }
    if (B.b_ward && !G.ward && (X.ward -= dt) <= 0) { G.ward = 1; X.ward = 24 - 6 * B.b_ward; tone(660, 0.18, 'sine', 0.06, 500) }
    if (G.gfx.sshield && !G.sward && (X.ss -= dt) <= 0) { G.sward = 1; X.ss = 25; tone(520, 0.18, 'sine', 0.05, 400) }
    if (G.gfx.bone && (X.bone -= dt) <= 0) {
        const t = nearestEnemy(p.x, p.y, 460)
        if (!t) X.bone = 0.3
        else { X.bone = 4; const a = Math.atan2(t.y - 14 - (p.y - 30), t.x - p.x); G.shots.push({ type: 'bone', x: p.x, y: p.y - 30, vx: Math.cos(a) * 520, vy: Math.sin(a) * 520, a, r: 12, dmg: 26 + lvl * 3, pierce: 99, life: 1.1, hit: new Set(), t: 0 }); tone(300, 0.15, 'sawtooth', 0.05, 500) }
    }
}
// 命中時的裝備特效（落雷、腐朽）。延到下一幀才結算，避免在 aoe 的迴圈裡再開一個 aoe
function gearProc(e) {
    if (G.inProc) return
    if (G.gfx.curse && Math.random() < 0.1) e.corr = Math.max(e.corr || 0, 4)
    if (G.gfx.bolt && G.t - G.bx.gbolt > 0.4 && Math.random() < 0.08) {
        G.bx.gbolt = G.t; const x = e.x, y = e.y
        G.pending.push({ t: 0, fn: () => { G.inProc = 1; sprFx('lightning', x, y, 0.4, { s: 1.5 }); aoe(x, y, 60 * G.st.area, 18 + G.p.pl * 2, 60); G.inProc = 0; tone(900, 0.07, 'square', 0.03, -700) } })
    }
}
// 擊殺時：吸血、噬魂、霸王之怒、屍爆
function gearKill(e) {
    const p = G.p
    if (G.st.lifek && !p.dead) p.hp = Math.min(p.maxHp, p.hp + G.st.lifek)
    if (G.gfx.soul) G.soulN = (G.soulN | 0) + 1
    if ((e.elite || e.d.boss) && G.gfx.king) { G.kingT = 10; addNum(p.x, p.y - 76, '霸王之怒', '#ffd04a', true) }
    const ch = BF('b_bomb') * 0.08 + (G.gfx.corpse ? 0.12 : 0)
    if (ch && (G.bombN | 0) < 5 && Math.random() < ch) {
        const x = e.x, y = e.y; G.bombN = (G.bombN | 0) + 1
        G.pending.push({ t: 0.1, fn: () => { G.bombN--; sprFx('explosion', x, y - 8, 0.45, { s: 2.2 }); aoe(x, y, 72 * G.st.area, 16 + G.p.pl * 2.5, 150); tone(160, 0.14, 'triangle', 0.05, -80) } })
    }
}
// 擋下這一擊的護盾類效果（回傳 true = 這次不受傷）
function gearBlock(p) {
    if (!G.ward && !G.sward) return false
    const holy = !!G.ward; if (holy) G.ward = 0; else G.sward = 0
    p.god = 0.8; G.shake = Math.max(G.shake, 4); addNum(p.x, p.y - 60, holy ? '聖盾' : '魂盾', holy ? '#fff0a8' : '#8fe8c4', true)
    G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 90, t: 0, life: 0.3, s: 1, g: 2 }); tone(1500, 0.25, 'triangle', 0.08, -1100)
    return true
}
// 受傷時：荊棘反震、墓穴寒氣
function gearHurt(p, kind) {
    const th = G.st.thorn * 4 + BF('b_thorn') * (16 + p.pl * 2)
    if (th && kind === 'touch' && G.t - G.bx.thorn > 0.3) { G.bx.thorn = G.t; G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 92, t: 0, life: 0.25, s: 1, g: 2 }); aoe(p.x, p.y, 92 * G.st.area, th, 240) }
    if (G.gfx.nova && G.t - G.bx.nova > 8) {
        G.bx.nova = G.t; const R = 150 * G.st.area
        G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R, t: 0, life: 0.4, s: 1, g: 2 }); sprFx('crystal', p.x, p.y + 6, 0.6, { s: 2.2, f1: 30 })
        for (const e of G.enemies) if (e.hp > 0 && !e.d.boss && Math.hypot(e.x - p.x, e.y - p.y) < R + e.r) e.freeze = Math.max(e.freeze, 1.5)
        tone(1700, 0.2, 'triangle', 0.05, -1000)
    }
}
// 致命傷：君王不死（裝備，每場一次）→ 不死鳥之羽（BUFF，用掉就沒了）。回傳 true = 活下來了
function gearCheat(p) {
    const burst = (txt) => {
        p.god = 2; G.shake = Math.max(G.shake, 10); banner(txt); addNum(p.x, p.y - 60, txt, '#ffd04a', true)
        sprFx('holy', p.x, p.y, 1.0, { s: 0.9, fol: 1 }); aoe(p.x, p.y, 170 * G.st.area, 24 + p.pl * 2, 380)
        tone(300, 0.4, 'sine', 0.1, 600); tone(880, 0.5, 'triangle', 0.08, 440, 0.1)
    }
    if (G.gfx.undying && !G.gUndy) { G.gUndy = 1; p.hp = Math.max(1, Math.round(p.maxHp * 0.35)); burst('君王不死'); return true }
    if (BF('b_revive')) { G.buffs.b_revive = 0; G.revUsed = 1; p.hp = Math.round(p.maxHp * 0.5); burst('不死鳥之羽'); updateSlots(); return true }
    return false
}
// ── 高階強化覺醒的戰鬥效果（v1.10.0）。只由普攻出手（awBasic）、受傷（awHurt／awWall）與每幀（buffTick）觸發
//   共鳴追擊與傳奇效果的命中不會再觸發任何裝備特效（G.inProc），也不會再觸發共鳴或傳奇：額外攻擊不會產生額外攻擊
function awBasic(tgt, ang, R) {
    if (G.awD && !G.demo) awAtkFx(tgt, ang) // 出手瞬間的武器光爆發（純視覺）
    const A = G.aw, p = G.p; if (!A || p.dead || G.demo) return
    if (A.echo && tgt && tgt.hp > 0 && G.t - (G.awEchoT ?? -9) >= 0.5 && Math.random() < A.echo / 100) { G.awEchoT = G.t; const x = tgt.x, y = tgt.y; G.pending.push({ t: 0.12, fn: () => awEcho(x, y) }) }
    if (A.lg && (G.awN = (G.awN | 0) + 1) >= AW_W[A.lg].lgN && G.t - (G.awLgT ?? -9) >= 1) { G.awN = 0; G.awLgT = G.t; G.pending.push({ t: 0.06, fn: () => awLegend(ang, R) }) }
}
// 共鳴追擊（+12 武器）：普攻打中的位置再迸出一圈共鳴衝擊
function awEcho(x, y) {
    if (!G || !G.aw || G.p.dead) return
    const R = 72 * G.st.area; G.awEchoC = (G.awEchoC | 0) + 1
    G.fx.push({ type: 'ring', x, y: y - 10, R, t: 0, life: 0.32, s: 1, g: 1 })
    G.inProc = 1; aoe(x, y, R, (12 + G.p.pl * 1.2) * (G.aw.wq || 1), 90); G.inProc = 0
    tone(1250, 0.1, 'triangle', 0.035, -500)
}
// 傳奇覺醒（+15 武器）：各職業的傳奇效果。傷害 = 技能倍率 × 攻擊力（走一般的傷害公式），× 武器品質係數
function awLegend(ang, R0) {
    const A = G.aw, p = G.p; if (!A || !A.lg || p.dead) return
    const q = A.lgQ || 1, pl = p.pl, st = G.st; G.awLgC = (G.awLgC | 0) + 1
    if (A.lg === 'knight') { // 聖裁劍氣：三道貫穿的金色巨大劍氣
        const dmg = (26 + pl * 2.2) * q, r = 40 * st.area
        for (const a of [ang - 0.32, ang, ang + 0.32]) G.shots.push({ type: 'wave', x: p.x, y: p.y - 24, vx: Math.cos(a) * 470, vy: Math.sin(a) * 470, r, dmg, pierce: 999, life: 0.95, hit: new Set(), t: 0, keep: true, c: 1 })
        G.fx.push({ type: 'slash', x: p.x, y: p.y - 22, a: ang, R: 150 * st.area, arc: 2.2, t: 0, life: 0.25 })
        sfx('heavy-slash', 0.5, 0); G.shake = Math.max(G.shake, 3)
    } else if (A.lg === 'mage') { // 星辰共鳴：6 顆追蹤魔彈（各自找不同的目標），命中時爆裂
        const used = new Set(), dmg = (16 + pl * 1.6) * q
        for (let i = 0; i < 6; i++) { const a = ang + (i / 6) * TAU, tgt = nearestEnemy(p.x, p.y, 560, used); if (tgt) used.add(tgt); G.shots.push({ type: 'orb', x: p.x, y: p.y - 30, vx: Math.cos(a) * 430, vy: Math.sin(a) * 430, r: 12, dmg, R: 60 * st.area, pierce: 0, life: 1.6, hit: new Set(), t: 0, tgt, aw: 1 }) }
        G.fx.push({ type: 'ring', x: p.x, y: p.y - 20, R: 96, t: 0, life: 0.42, s: 1, g: 5 }); tone(880, 0.25, 'sine', 0.05, 600)
    } else if (A.lg === 'archer') { // 幻影箭矢：5 支貫穿所有敵人的幻影箭
        const dmg = (18 + pl * 1.8) * q, ar = Math.min(1.6, st.area)
        for (let i = 0; i < 5; i++) arrow(p.x, p.y - 30, ang + (i - 2) * 0.09, 760, { dmg, r: 12 * ar, life: 1.2, pierce: 999, ph: 1 })
        twang(1.3); tone(1600, 0.2, 'sine', 0.04, -900)
    } else if (A.lg === 'swordsman') { // 劍意共鳴：一圈大範圍迴斬
        const R = (R0 || 140) * 1.5, dmg = (30 + pl * 3) * q
        G.fx.push({ type: 'iai', x: p.x, y: p.y - 20, R, a: ang, t: 0, life: 0.26 })
        G.inProc = 1; cut(ang, R, dmg, 1, TAU); G.inProc = 0
        sfx('heavy-slash', 0.45, 0); tone(2200, 0.14, 'sine', 0.04, -1400)
    }
    if (!G.awLgShown) { G.awLgShown = 1; addNum(p.x, p.y - 74, AW_W[A.lg].lg, '#ffd766', true) } // 第一次觸發時顯示名稱（之後不再洗畫面）
}
// 受到傷害（混合防禦之前）：首領重擊／環境、碰撞的減免，不滅壁壘期間的減傷；首領重擊或環境傷害會打散一層星輝
function awHurt(dmg, kind) {
    const A = G.aw
    if (kind === 'slam' || kind === 'env') { dmg *= 1 - A.slam / 100; if (G.awStar > 0) G.awStar-- }
    else if (kind === 'touch') dmg *= 1 - A.touch / 100
    if (G.awWallT > G.t) dmg *= 1 - A.guardDR
    return dmg
}
// 不滅壁壘（+15 護甲組）：這一擊會讓生命低於 35% 時展開（先回復 12%，這一擊也減傷）
function awWall(p, dmg) {
    const A = G.aw
    if (G.awWallT > G.t || G.t < (G.awWallCd || 0) || p.hp - dmg >= p.maxHp * 0.35) return dmg
    G.awWallT = G.t + 5; G.awWallCd = G.t + A.guardCd
    p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.12)
    addNum(p.x, p.y - 64, '不滅壁壘', '#9fe0ff', true); G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 110, t: 0, life: 0.45, s: 1, g: 2 }); tone(500, 0.3, 'sine', 0.06, 300)
    return Math.max(1, Math.round(dmg * (1 - A.guardDR)))
}
// 每幀（buffTick）：星輝共鳴的層數、生命泉湧。回傳星輝帶來的傷害倍率
function awTick(dt, hpR) {
    const A = G.aw, p = G.p; let x = 1
    if (A.star) {
        G.awStar = G.awStar | 0
        if (G.awStar >= A.starMax) G.awStarT = 0; else if ((G.awStarT = (G.awStarT || 0) + dt) >= 8) { G.awStarT = 0; G.awStar++ }
        x = 1 + G.awStar * A.starP
    }
    if (A.well && hpR < 0.5 && !p.dead) p.hp = Math.min(p.maxHp, p.hp + dt * (A.well + G.st.regen))
    return x
}
function gearDash(p) {
    const n = BF('b_nova')
    if (n) {
        const R = 125 * G.st.area; G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R, t: 0, life: 0.3, s: 1, g: 2 })
        for (const e of G.enemies) if (e.hp > 0 && !e.d.boss && Math.hypot(e.x - p.x, e.y - p.y) < R + e.r) e.freeze = Math.max(e.freeze, 0.8 + 0.4 * n)
        tone(1700, 0.12, 'triangle', 0.04, -1000)
    }
    if (G.gfx.stomp) G.pending.push({ t: G.cls === 'mage' ? 0.14 : 0.3, fn: () => { if (p.dead) return; G.fx.push({ type: 'quake', x: p.x, y: p.y, R: 105 * G.st.area, t: 0, life: 0.4 }); aoe(p.x, p.y, 105 * G.st.area, 18 + p.pl * 2.2, 340); G.shake = Math.max(G.shake, 5); sfx('monster-landing', 0.4, 0.1) } })
}

// ───────────────────────── 變身（共用機制；第一個變身：死亡騎士・絕境覺醒） ─────────────────────────
// 變身 = 換一組角色動畫素材＋套一組能力 BUFF，時間到就還原。角色實體、職業、裝備、JOB、技能、戰場成長（卡片、寶箱 BUFF、等級）全部照舊，
// 不重新建立角色，也不為每種變身另外寫戰鬥：能力只透過下面幾個共用掛點生效——
//   攻擊速度 updateWeapons（技能冷卻的流逝速度）、攻擊動畫 updatePlayer（p.atkT）、傷害 buffTick（G.dmgX）、移速 calcStats、減傷 hurtPlayer、外觀 drawPlayer。
// 新增一種變身：在 FORMS 加一筆資料＋準備好它的角色圖集（SPR／ATL，和玩家職業同一種格式：8 方向 × 待機、跑步、站立攻擊、跑步攻擊、翻滾、受傷、死亡）。
//   FORMK 是網路封包（大廳、觀戰）裡的編號：只能往後加，不能改順序。
//   spr = 變身後的角色圖集（SPR 的鍵）；alt = 玩家本來就是這個圖集時改用哪一個（只有暫時素材需要）；tmp = 目前用的是暫時測試素材。
//   secs 持續秒數（戰鬥時間）　aspd 普攻（起始武器）出手頻率倍率　haste 其他攻擊技能冷卻流逝倍率　anim 攻擊動畫播放倍率
//   dmg 傷害倍率（乘在「當下倍率」G.dmgX）　spd 移動速度倍率　dr 受到的傷害減免　heal 變身瞬間至少回復到最大生命的幾成　c [主色, 輔色]
// 變身不改金幣倍率、掉落率、JOB 經驗與任何永久資產；副本結束（G 重新建立）就完全消失。
// 死亡騎士的美術由使用者提供（素材包 死亡騎士.zip → 圖集 dknight）。之後的變身若還沒有正式素材，可以用 alt（玩家本身就是 spr 那個職業時改用的造型）與 tmp: true 暫代。
const FORMS = {
    dk: { name: '死亡騎士', spr: 'dknight', secs: 90, aspd: 2.5, haste: 1.5, anim: 1.8, dmg: 1.6, spd: 1.2, dr: 0.4, heal: 0.6, c: ['#ff7a2a', '#ffc24a'] } // c：氣流與光點、廣播裡名稱的顏色（死亡騎士的橘紅餘燼）
}
const FORMK = ['dk']
const TF_HOLD = { guard: 1, gold: 1, parry: 1 } // 防禦／自我強化型技能的冷卻不加速（避免保護罩、金身、見切串成長時間減傷）
const TF_MAX = 4, TF_MIN_IV = 0.1 // 安全上限：任何變身的冷卻倍率最多 4 倍；普攻兩次出手至少間隔 0.1 秒（攻擊物件、碰撞判定與特效的數量因此有上限）
const tfSpr = (F, cls) => (CLASSES[cls] && CLASSES[cls].spr === F.spr && F.alt ? F.alt : F.spr)
const tfMul = (v) => clamp(+v || 1, 1, TF_MAX)
// 變身素材按需載入：只有確定會用到（這場有覺醒資格、GM 測試、觀看變身中的玩家）才下載與解碼，結束後釋放
function tfLoad(spr) { const g = heroG(spr); if (g && !PG[g]) need([g], true) }
function tfFree(spr) { const g = heroG(spr); if (g && G && g !== heroG(G.spr || G.C.spr) && !(state === 'town')) drop([g]) }
function tfStart(k, why, secs) {
    const F = FORMS[k], p = G.p; if (!F || G.tf || p.dead || G.ghost || G.demo) return false
    const spr = tfSpr(F, G.cls), dur = secs > 0 ? secs : F.secs; tfLoad(spr) // secs：GM 傳奇事件指定的持續時間（伺服器限制 30～180 秒）
    G.tf = { k, F, t: dur, dur, spr, why, warn: false }; G.tfUsed = 1; G.tfN = (G.tfN | 0) + 1; nfHp(false) // 入體魂魄的生命加成先拿掉（能力只算一個；靈體在傳奇變身期間隱藏）
    p.hp = Math.max(p.hp, Math.round(p.maxHp * F.heal)); p.god = Math.max(p.god, 2.5); p.slowT = 0
    for (const w in G.cd) if (!TF_HOLD[w]) G.cd[w] = Math.min(G.cd[w], 0.15) // 攻擊技能立刻就緒
    calcStats()
    // 演出：沿用既有特效（死亡新星、衝擊環），加上全畫面閃光、震動與低音；不新增素材
    G.eshots.length = 0; G.shake = Math.max(G.shake, 16)
    sprFx('lnova', p.x, p.y - 10, 0.7, { s: 2.2 }); sprFx('shock', p.x, p.y - 28, 0.5, { s: 1.6, f1: 12 })
    G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 260, t: 0, life: 0.45, s: 1, g: 2 }); G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 420, t: 0, life: 0.7, s: 1, g: 2 })
    aoe(p.x, p.y, 240 * G.st.area, 40 + p.pl * 3, 520)
    addNum(p.x, p.y - 76, F.name, '#ffd04a', true); banner(why === 'test' ? '【GM 測試】' + F.name : (why === 'legend' ? '傳奇降臨・' : '絕境覺醒・') + F.name)
    tone(55, 1.1, 'sawtooth', 0.16, 30); tone(110, 0.9, 'square', 0.07, -50, 0.05); tone(220, 0.5, 'triangle', 0.1, 660, 0.25); tone(880, 0.7, 'sine', 0.08, 880, 0.55); sfx('heavy-slash', 0.9, 0, 0.7)
    const fl = $('#tfflash'); if (fl) { fl.style.transition = 'none'; fl.style.opacity = 1; requestAnimationFrame(() => { fl.style.transition = 'opacity .9s'; fl.style.opacity = 0 }) }
    NET.acc = 9; tfHud(); return true
}
function tfEnd(quiet) {
    const tf = G && G.tf; if (!tf) return
    G.tf = null; nfHp(true) // 回到原本的職業外觀與入體的魂魄（不重複扣招魂幡）
    if (!G.ghost) { calcStats(); NET.acc = 9 }
    if (!quiet) { const p = G.p; G.fx.push({ type: 'ring', x: p.x, y: p.y - 10, R: 120, t: 0, life: 0.4, s: 1, g: 2 }); if (!G.ghost) { addNum(p.x, p.y - 76, '變身結束', '#cfc4a8', true); tone(440, 0.5, 'sine', 0.07, -300) } }
    tfFree(tf.spr); tfHud()
}
function tfTick(dt) {
    const tf = G.tf; if (!tf) return
    tf.t -= dt
    if (!tf.warn && tf.t <= 10) { tf.warn = true; banner(tf.F.name + '的力量即將消散'); tone(330, 0.3, 'triangle', 0.06, -80) }
    if (tf.t <= 0) tfEnd()
}
// HUD：變身名稱與剩餘時間（自己與觀戰共用）。只有文字變了才動 DOM
const TFH = { txt: '' }
function tfHud() {
    const tf = G && G.tf, el = $('#tfbar'); if (!el) return
    const txt = tf ? tf.F.name + '　' + fmtTime(Math.max(0, Math.ceil(tf.t))) : ''
    if (txt !== TFH.txt) { TFH.txt = txt; el.classList.toggle('hidden', !tf); $('#banner').classList.toggle('tfon', !!tf); if (tf) { $('#tfname').textContent = '⚡ ' + txt; el.classList.toggle('low', tf.t <= 10) } }
    if (tf) $('#tffill').style.width = clamp((tf.t / tf.dur) * 100, 0, 100) + '%'
}
// 氣流與光點：無狀態（由時間算出位置），不建立物件；精簡特效時減量
function tfAura(p, tf) {
    const t = G.t, c = tf.F.c, n = QL.lite ? 3 : 7, z = tf.z || Math.max(1, ((SPR[tf.spr] || {}).s || 1) / 1.12) // z：光環跟著變身造型的繪製倍率放大
    ctx.save(); ctx.globalCompositeOperation = 'lighter'
    ctx.fillStyle = c[0]; ctx.globalAlpha = 0.22 + 0.08 * Math.sin(t * 7); ctx.beginPath(); ctx.ellipse(p.x, p.y - 2, 40 * z, 15 * z, 0, 0, TAU); ctx.fill()
    for (let i = 0; i < n; i++) {
        const k = (t * 0.9 + i / n) % 1, a = i * 2.4 + t * 1.3
        ctx.globalAlpha = (1 - k) * 0.7; ctx.fillStyle = i & 1 ? c[1] : c[0]
        ctx.fillRect(Math.round(p.x + Math.cos(a) * (26 - 10 * k) * z) - 1, Math.round(p.y - 4 - k * 78 * z) - 2, 3, 5)
    }
    ctx.restore()
}

// ───────────────────────── 招魂・魂魄入體・魂魄融合・魂魄收藏（2026-12-09，Beta；原「一般變身」重製） ─────────────────────────
// 魂魄 = 怪物的靈體。出征前選一個已收服的魂魄「入體」、消耗 1 張招魂幡，效果持續整場副本（G.nf）。
//   * 魂魄不替換玩家外觀：玩家保留職業的外觀、武器與全部動作；魂魄以半透明靈體飄在身邊（soulFollow），只是畫面效果——
//     沒有實體、碰撞、生命、仇恨、AI、攻擊與擊殺判定；能力直接套在玩家身上（afOf 的共用掛點：攻速、傷害、移動、減傷、生命、爆擊、冷卻）。
//   * 真正改變外觀的只有傳奇變身（死亡騎士，G.tf）：觸發時隱藏靈體、能力只算傳奇的（afOf = G.tf || G.nf），結束後靈體與能力回來，不重複扣招魂幡。
//   * 帳：永久收服（tf_unlocks）、重複魂魄庫（soul_bank）、招魂、融合、招魂幡全部由伺服器結算（schema.sql「招魂」）；這裡只顯示、選擇與套用能力。設定在 LOOT.CFG.tf。
//     魂魄不是背包道具：tc_<魂魄> 只剩戰利品清單的顯示用途，不會進背包、倉庫、信箱或攤位。
//   * 素材：一張待機小圖集 items/souls.png（320×880；打開招魂師、帶魂魄出征或觀看帶魂魄的玩家時才載入）。不為了魂魄載入整隻怪物的走路／攻擊／受擊／死亡圖頁。
// 新增魂魄：loot.js 的 TFQ／TFN／TFD（＋副本 tc 來源）、這裡的 FORMS（鍵加到 FORMK 最後）與 SOUL_ROW，重跑 tools/gen-soul-art.py。
// gh：靈體畫出來的高度（px；玩家約 62）。能力數值和 v121 的一般變身相同（這次沒有調整）。
const NFORM = (name, gh, o) => Object.assign({ name, gh, perm: true, secs: 0, haste: 1, dmg: 1, spd: 1, dr: 0, heal: 0, hp: 1, crit: 0, cdr: 0 }, o, { anim: Math.min(o.aspd, 1.25) })
Object.assign(FORMS, {
    slime: NFORM('史萊姆', 40, { aspd: 1.06, hp: 1.08 }),
    rabbit: NFORM('疤兔', 44, { aspd: 1.06, spd: 1.05 }),
    skel: NFORM('骷髏兵', 58, { aspd: 1.06, dr: 0.03 }),
    goblin: NFORM('哥布林', 50, { aspd: 1.09, dmg: 1.04 }),
    archer: NFORM('哥布林弓手', 52, { aspd: 1.09, crit: 0.03 }),
    ghoul: NFORM('食屍鬼', 58, { aspd: 1.09, hp: 1.12 }),
    warrior: NFORM('哥布林戰士', 58, { aspd: 1.12, dmg: 1.07 }),
    necro: NFORM('亡靈術士', 62, { aspd: 1.12, cdr: 0.05 }),
    cguard: NFORM('墓穴守衛', 64, { aspd: 1.12, dr: 0.06 }),
    gking: NFORM('哥布林王', 74, { aspd: 1.16, dmg: 1.08, hp: 1.1 }),
    warden: NFORM('墓穴守衛長', 72, { aspd: 1.16, dr: 0.08, hp: 1.12 }),
    glord: NFORM('哥布林霸王', 82, { aspd: 1.2, dmg: 1.12, crit: 0.05 }),
    lich: NFORM('亡骨巫妖王', 84, { aspd: 1.2, dmg: 1.1, cdr: 0.08 })
})
FORMK.push('slime', 'rabbit', 'skel', 'goblin', 'archer', 'ghoul', 'warrior', 'necro', 'cguard', 'gking', 'warden', 'glord', 'lich')
const afOf = (g) => g.tf || g.nf // 目前生效的能力：傳奇變身優先，沒有才是入體的魂魄
const TFC = (LOOT.CFG && LOOT.CFG.tf) || null
// 待機小圖集 items/souls.png：80px 圖格、每列 4 幀（左下方向，朝右時水平翻轉）。列序與高度由 tools/gen-soul-art.py 產生
const SOUL_ROW = { slime: 0, rabbit: 1, skel: 2, goblin: 3, archer: 4, ghoul: 5, warrior: 6, necro: 7, cguard: 8, gking: 9, warden: 8, glord: 9, lich: 10 }
const SOUL_H = [39, 47, 76, 52, 56, 76, 61, 76, 76, 75, 76]
const SOUL_QC = ['#dfe6ee', '#6ee07a', '#5aa8ff', '#c070ff', '#ff5038'] // 各品質的魂火
const SOUL = { img: null, ok: false, altar: null, aok: false, sfx: false, glow: [] }
// 村莊的長時間跟隨光（v1.9.0，只調綠色）：#6ee07a 用 lighter 疊在草地上會變成刺眼的螢光綠（綠色的亮度佔比最高，夜裡再乘上夜間加亮就幾乎頂滿）。
//   村莊裡綠色魂魄改用較暗、飽和度較低的魂火色 c 與向外慢慢淡出的柔和光暈（soft），並壓低光暈 ga、呼吸起伏 br、發亮層 bl、魂火粒子 pa、夜間加亮 nb、白天底色 day。
//   白天與夜晚都還看得出是綠色（色相不變，只降亮度與飽和度）；戰場、祭壇、其他品質一律不變。
const SOUL_TOWN = { 1: { c: '#64c072', pc: '#8cd496', ga: 0.85, br: 0.05, bl: 0.3, pa: 0.95, nb: 0.12, day: 0.26 } }
const soulQ = (k) => (TFC && TFC.forms[k] ? TFC.forms[k].q : 0)
function soulLoad() { if (SOUL.img) return; const im = SOUL.img = new Image(); im.onload = () => { SOUL.ok = true }; im.onerror = () => { SOUL.img = null }; im.src = aurl('items/souls.png?v=1') }
function altarLoad() { soulLoad(); if (SOUL.altar) return; const im = SOUL.altar = new Image(); im.onload = () => { SOUL.aok = true }; im.onerror = () => { SOUL.altar = null }; im.src = aurl('ui/altar.png?v=1') }
function soulSfxLoad() { if (SOUL.sfx || !ac) return; SOUL.sfx = true; for (let i = 0; i < 5; i++) fetch(`assets/audio/soul-${i}.mp3`).then((r) => r.arrayBuffer()).then((b) => ac.decodeAudioData(b)).then((buf) => { sfxBuf['soul-' + i] = buf }).catch(() => {}) }
// 魂火光暈：每種品質一張 48×48 的放射漸層，建立一次、縮放著畫（不在每幀建立漸層）
function soulGlow(c, q, x, y, rx, ry, a, op, tn) {
    const gk = tn ? 's' + q : q
    let g = SOUL.glow[gk]
    if (!g) {
        g = SOUL.glow[gk] = document.createElement('canvas'); g.width = g.height = 48; const x2 = g.getContext('2d'), gr = x2.createRadialGradient(24, 24, 0, 24, 24, 24)
        if (tn) { gr.addColorStop(0, tn.c + 'cc'); gr.addColorStop(0.28, tn.c + '80'); gr.addColorStop(0.6, tn.c + '2e'); gr.addColorStop(1, tn.c + '00') } // 柔和版：中心不頂滿、往外平順淡出
        else { gr.addColorStop(0, SOUL_QC[q]); gr.addColorStop(0.45, SOUL_QC[q] + '66'); gr.addColorStop(1, SOUL_QC[q] + '00') }
        x2.fillStyle = gr; x2.fillRect(0, 0, 48, 48)
    }
    const o = c.globalAlpha, m = c.globalCompositeOperation, s = c.imageSmoothingEnabled; c.globalAlpha = a; c.globalCompositeOperation = op || 'lighter'; c.imageSmoothingEnabled = true
    c.drawImage(g, x - rx, y - ry, rx * 2, ry * 2); c.globalAlpha = o; c.globalCompositeOperation = m; c.imageSmoothingEnabled = s
}
// 畫一幀魂魄：腳底中心在 (x, y)。fade：下半身往下漸漸變淡（靈體沒有腳）
const SOUL_BAND = [[0, 52, 1], [52, 9, 0.62], [61, 9, 0.34], [70, 10, 0.14]]
function soulBlit(c, k, fr, x, y, z, a, flip, fade) {
    const r = SOUL_ROW[k]; if (!SOUL.ok || r == null) return
    const sx = (fr & 3) * 80, w = 80 * z, o = c.globalAlpha
    c.save(); c.translate(Math.round(x), Math.round(y - 78 * z)); if (flip) c.scale(-1, 1)
    if (!fade) { c.globalAlpha = a; c.drawImage(SOUL.img, sx, r * 80, 80, 80, -w / 2, 0, w, w) }
    else for (const [by, bh, ba] of SOUL_BAND) { c.globalAlpha = a * ba; c.drawImage(SOUL.img, sx, r * 80 + by, 80, bh, -w / 2, by * z, w, bh * z) }
    c.restore(); c.globalAlpha = o
}
// 靈體：魂火光暈＋半透明的待機圖＋往上飄的魂火。位置與粒子都由時間算出（無狀態），不建立任何物件；lite（精簡特效）時不畫光暈、粒子減量
// md：0 全部（戰場、祭壇）；1 只畫本體（村莊：跟著 y 排序）；2 只畫自發光（村莊：畫在夜色之後，不被天色壓暗）。gs：光暈放大倍率
function soulFig(c, k, x, y, t, s, a, flip, lite, md, gs, tn) {
    const F = FORMS[k], q = soulQ(k), h = F.gh * s, z = h / SOUL_H[SOUL_ROW[k]], fy = y + Math.sin(t * 2.1) * 3 * s, G2 = gs || 1
    if (md === 1) { soulBlit(c, k, Math.floor(t * 5), x, fy, z, a, flip, true); return }
    // tn：村莊的柔和設定（SOUL_TOWN，目前只有綠色）；沒有 tn 時和 v1.8.0 完全相同
    if (!lite) soulGlow(c, q, x, fy - h * 0.5, h * 0.7 * G2, h * 0.8 * G2, tn ? a * tn.ga * (1 - tn.br + tn.br * Math.sin(t * 5)) : Math.min(1, a * (0.85 + 0.15 * Math.sin(t * 5))), undefined, tn)
    else if (md === 2) soulGlow(c, q, x, fy - h * 0.45, h * 0.5 * G2, h * 0.55 * G2, a * 0.7 * (tn ? tn.ga : 1), undefined, tn) // 精簡：只留一層小光暈（一次貼圖），品質顏色仍看得出來
    if (!md) soulBlit(c, k, Math.floor(t * 5), x, fy, z, a, flip, true)
    if (!lite || md === 2) { const m0 = c.globalCompositeOperation; c.globalCompositeOperation = 'lighter'; soulBlit(c, k, Math.floor(t * 5), x, fy, z, a * (tn ? tn.bl : 0.4), flip, true); c.globalCompositeOperation = m0 } // 再疊一層發亮：在草地、石地上都看得出是靈體
    const n = lite ? 2 : 3 + q, o = c.globalAlpha, m = c.globalCompositeOperation; c.globalCompositeOperation = 'lighter'; c.fillStyle = tn ? tn.pc : SOUL_QC[q]
    for (let i = 0; i < n; i++) {
        const u = (t * 0.7 + i / n) % 1, ang = i * 2.4 + t * 1.1
        c.globalAlpha = Math.min(1, a * (1 - u) * (tn ? tn.pa : 1.3)); c.fillRect(Math.round(x + Math.cos(ang) * h * 0.34 * (1 - u * 0.4)) - 1, Math.round(fy - h * 0.08 - u * h * 1.05) - 1, 2, q > 2 ? 4 : 3)
    }
    c.globalAlpha = o; c.globalCompositeOperation = m
}
// 戰場上的附身靈體：飄在玩家面向的斜後方，慢一拍跟上（畫的時候才算，沒有獨立的更新迴圈）。傳奇變身期間與倒下後不畫
function soulFollow(p, nf) {
    if (!SOUL.ok) return soulLoad()
    if (p.dir >= 1 && p.dir <= 3) nf.sd = 1; else if (p.dir >= 5) nf.sd = -1; else if (!nf.sd) nf.sd = 1 // 面向左：靈體在右後方；面向右：左後方；正上正下：留在原本那一側
    const tx = p.x + nf.sd * 28, ty = p.y - 16, dt = clamp(G.t - (nf.lt == null ? G.t : nf.lt), 0, 0.1); nf.lt = G.t
    if (nf.x == null || Math.abs(nf.x - tx) > 220 || Math.abs(nf.y - ty) > 220) { nf.x = tx; nf.y = ty }
    const k = 1 - Math.exp(-dt * 7); nf.x += (tx - nf.x) * k; nf.y += (ty - nf.y) * k
    soulFig(ctx, nf.k, nf.x, nf.y, G.t + 1.7, 1, QL.lite ? 0.6 : 0.7, nf.sd < 0, QL.lite)
}
// ── 村莊魂魄展示：選擇的出征魂魄在村莊裡也跟在身邊（純視覺：不消耗招魂幡、不加能力）。
//    連線只多送「魂魄編號＋伺服器發的展示憑證」兩個欄位（a[20]、a[21]），跟隨與飄浮由每個人的畫面自己算；別人的憑證批次交給 soul_show_ok 核對，
//    只核對畫面內看得到的人、結果快取起來（同一組名稱＋魂魄＋憑證只問一次）。流暢模式完全不處理別人的魂魄（不核對、不計算、不畫、不載入圖）。
const VS = { ok: new Map(), q: new Map(), busy: false, t: 0, back: 0, n: 0, draws: 0 }
const mySoul = () => { const k = tfPickGet(); return TFS.on && k && TFS.un.has(k) && SOUL_ROW[k] != null ? k : '' }
function soulSeen(o, f, tok) { // 收到別人的位置：記下他宣稱的魂魄（還沒核對）
    const key = f && tok ? o.name + '|' + f + '|' + tok : ''
    if (o.soK !== key) { o.soK = key; o.soF = f; o.soV = key ? VS.ok.get(key) : false }
}
function soulOk(o) { // 畫面內的人：核對過 → 魂魄；還沒核對 → 排進下一批
    if (!o.soK) return ''
    if (o.soV === undefined) { const v = VS.ok.get(o.soK); if (v !== undefined) o.soV = v; else { if (VS.q.size < 40) VS.q.set(o.soK, o); return '' } }
    return o.soV ? o.soF : ''
}
async function soulShowFlush() {
    const now = performance.now(); if (VS.busy || !VS.q.size || now - VS.t < 1500 || now < VS.back || !OLA || !TFC) return
    const list = [...VS.q.keys()].slice(0, 40); VS.q.clear(); VS.busy = true; VS.t = now; VS.n++
    let r = null; try { r = await OLA.rpc('soul_show_ok', { p_q: list.map((k) => k.split('|')) }) } catch (e) { if (noFn(e)) VS.back = Infinity; else VS.back = performance.now() + 30000 }
    VS.busy = false; if (!Array.isArray(r)) return
    if (VS.ok.size > 400) VS.ok.clear()
    list.forEach((k, i) => VS.ok.set(k, r[i] === true))
    for (const o of NET.others.values()) if (o.soK && o.soV === undefined && VS.ok.has(o.soK)) o.soV = VS.ok.get(o.soK)
}
// 村莊的跟隨（和戰場同一套：飄在面向的斜後方、慢一拍跟上）。狀態存在玩家自己的物件上（o.soG），玩家離開就跟著消失，不另建實體
function townSoulPos(o, f, now) {
    const g = o.soG || (o.soG = { k: 8, f: '', x: null, y: 0, sd: 1, lt: now, own: o === T.p, o })
    g.f = f; if (o.dir >= 1 && o.dir <= 3) g.sd = 1; else if (o.dir >= 5) g.sd = -1
    const tx = o.x + g.sd * 38, ty = o.y - 20, dt = clamp((now - g.lt) / 1000, 0, 0.1); g.lt = now
    if (g.x == null || Math.abs(g.x - tx) > 220 || Math.abs(g.y - ty) > 220) { g.x = tx; g.y = ty }
    const k = 1 - Math.exp(-dt * 7); g.x += (tx - g.x) * k; g.y += (ty - g.y) * k
    return g
}
// 加進村莊的排序清單（依 y 排序，靈體在主人的後方，不擋住角色）。lv：0 完整、1 精簡（沒有光暈、粒子減量）
function townSouls(list, L, Tp, vw, vh) {
    const now = performance.now(), mode = setOf().q, mine = mySoul(); VS.draws = 0
    if (mine) { if (!SOUL.ok) soulLoad(); else { const g = townSoulPos(T.p, mine, now); g.lv = mode === 'fast' || QL.lite ? 1 : 0; list.push(g) } } else if (T.p.soG) T.p.soG = null
    if (mode === 'fast' || !TFC) { if (!VS.off) { VS.off = true; VS.q.clear(); for (const o of NET.others.values()) o.soG = null } return } // 流暢模式：別人的魂魄完全不處理（切過來時丟掉已經建立的跟隨狀態）
    VS.off = false
    const vis = []
    for (const o of NET.others.values()) {
        if (o.st || o.name === undefined || !o.soK || o.x < L - 60 || o.x > L + vw + 60 || o.y < Tp - 20 || o.y > Tp + vh + 90) continue // 畫面外：不核對、不計算
        const f = soulOk(o); if (!f) { o.soG = null; continue }
        vis.push(o)
    }
    soulShowFlush()
    if (!vis.length) return
    if (!SOUL.ok) return soulLoad()
    const full = mode === 'high' ? 12 : QL.lite ? 0 : 4, p = T.p // 高畫質：最近的 12 位完整特效；自動：最近的 4 位，其他精簡
    if (vis.length > full) vis.sort((a, b) => Math.abs(a.x - p.x) + Math.abs(a.y - p.y) - Math.abs(b.x - p.x) - Math.abs(b.y - p.y))
    vis.forEach((o, i) => { const g = townSoulPos(o, o.soF, now); g.lv = i < full ? 0 : 1; list.push(g) })
}
// 村莊的靈體分兩段畫：本體跟著 y 排序（前後遮擋正確），自發光（光暈、發亮層、魂火）在天色之後另外畫，夜色只壓暗地面與建築、不壓暗魂魄本身的光。
// 光暈以戰場的大小為準（村莊本體縮成 0.78，光暈放回 1 倍）；白天在亮草地上 lighter 疊不出顏色，所以本體底下再墊一層淡淡的品質底色
const VSE = []
function townSoulDraw(g) {
    const t0 = performance.now() / 1000 + (g.own ? 0 : (g.o.at || 0)), lite = g.lv > 0, t = lite && !g.own ? Math.floor(t0 * 8) / 8 : t0
    g.tt = t; g.a = g.own ? 0.75 : 0.65
    const q = soulQ(g.f), hh = FORMS[g.f].gh * 0.78, fy = g.y + Math.sin(t * 2.1) * 3 * 0.78
    const tn = SOUL_TOWN[q]
    if (DN.day > 0.05) soulGlow(ctx, q, g.x, fy - hh * 0.5, hh * 0.62, hh * 0.72, (tn ? tn.day * (lite ? 0.75 : 1) : lite ? 0.22 : 0.3) * DN.day, 'source-over', tn)
    soulFig(ctx, g.f, g.x, g.y, t, 0.78, g.a, g.sd < 0, lite, 1); VSE.push(g); VS.draws++
}
function townSoulEmit() {
    for (const g of VSE) { // 夜裡稍微再亮一點：環境暗、魂魄更顯眼（綠色只加一點點，見 SOUL_TOWN）
        const tn = SOUL_TOWN[soulQ(g.f)], b = 1 + (tn ? tn.nb : 0.25) * DN.n
        soulFig(ctx, g.f, g.x, g.y, g.tt, 0.78, Math.min(1, g.a * b), g.sd < 0, g.lv > 0, 2, 1 / 0.78, tn)
    }
    VSE.length = 0
}
const TFS = { key: null, on: false, off: false, got: false, kit: false, un: new Set(), bank: {}, tdia: 0, tw: null, vt: {}, busy: false, pre: null, tab: 'sum', sel: '', fq: 0, fuse: {}, last: null, odds: false, pvT: 0 }
const TF_WHY = { off: '招魂系統目前沒有開放。', bad: '這個操作無法完成，請重新整理後再試。', noitem: '魂魄庫裡沒有足夠的重複魂魄。', gold: '金幣不夠。', dia: '鑽石不夠。', full: '背包放不下了，請先整理背包。',
    top: '紅色魂魄已經是目前最高的品質，不能再融合。', tflock: '這個魂魄還沒有收服。', noscroll: '沒有招魂幡了，可以向招魂師莫迪恩購買。', stale: '存檔正在同步，請再試一次。', net: '網路不穩，請再試一次。', offline: '網路不穩，進度還沒同步完成，請稍後再試。',
    cooldown: '測試補給每小時可以領一次。', role: '只有測試帳號可以領取。', prod: '測試補給只在 Beta 站發放。', restart: '伺服器即將重啟，請稍後再試。', ops: '這項功能暫時維護中。', banned: '這個帳號目前無法使用這項功能。',
    locked: '這個難度還沒有解鎖。', dungeon: '這個副本目前無法出征。', rslock: '伺服器即將重啟，已暫停出征。', pend: '上一次的儀式還沒有收到伺服器的回應。重新打開招魂師會自動查詢結果，不會重複扣除。' }
let tfPk = null // 選擇的出征魂魄（也是村莊展示的魂魄）：讀一次就快取，村莊每一幀都會用到
const tfPickGet = () => { if (tfPk == null) { try { tfPk = localStorage.getItem('ol_tf_pick') || '' } catch (_) { tfPk = '' } } return tfPk }
const tfPickSet = (k) => { tfPk = k || ''; try { localStorage.setItem('ol_tf_pick', tfPk) } catch (_) { } if (tfPk && TFS.on && !TFS.vt[tfPk]) tfSync(true) } // 新收服的魂魄還沒有展示憑證：向伺服器再讀一次
const tfHas = (k) => TFS.on && TFS.un.has(k) && !!FORMS[k] && !!FORMS[k].perm
// Beta 站的招魂一律用 Beta 測試錢包（伺服器回傳 tw = { dia, gold, sc }；正式站 tw = null，照常用存檔的金幣、鑽石與背包裡的招魂幡）
const tfScrolls = () => (TFS.tw ? +TFS.tw.sc || 0 : TFC ? bagCount(TFC.scroll) : 0)
const tfGold = () => (TFS.tw ? +TFS.tw.gold || 0 : save.gold | 0), tfDia = () => (TFS.tw ? +TFS.tw.dia || 0 : save.dia | 0)
const bankN = (f) => Math.max(0, TFS.bank[f] | 0) // 重複持有（可融合）的數量
const tfWant = (D) => { const k = tfPickGet(); return TFC && k && tfHas(k) && tfScrolls() > 0 && lootSrv() && !isTestDg(D) ? k : '' }
const tfPct = (v) => +(v * 100).toFixed(1)
const soulP = (v) => +(+v).toFixed(4) + '%' // 機率（已經是百分比的數字）：最多 4 位小數
const tfLines = (F) => { const a = [`攻擊速度 +${tfPct(F.aspd - 1)}%`]; if (F.dmg > 1) a.push(`傷害 +${tfPct(F.dmg - 1)}%`); if (F.spd > 1) a.push(`移動速度 +${tfPct(F.spd - 1)}%`); if (F.dr) a.push(`受到的傷害 -${tfPct(F.dr)}%`); if (F.hp > 1) a.push(`最大生命 +${tfPct(F.hp - 1)}%`); if (F.crit) a.push(`爆擊率 +${tfPct(F.crit)}%`); if (F.cdr) a.push(`技能冷卻 -${tfPct(F.cdr)}%`); return a }
const TF_BN = { hp: ['最大生命', 0], atk: ['攻擊力', 0], def: ['防禦', 0], aspd: ['攻擊速度', 1], spd: ['移動速度', 1], crit: ['爆擊率', 1] }
const tfBText = (b) => Object.keys(TF_BN).filter((k) => b[k]).map((k) => `${TF_BN[k][0]} +${TF_BN[k][1] ? tfPct(b[k]) + '%' : b[k]}`).join('、')
// 魂魄收藏的永久能力：由已收服的魂魄算出（每組只算一次），總量不超過設定的上限。不必魂魄入體就生效，傳奇變身期間也照常
function tfBonus() {
    const b = { hp: 0, atk: 0, def: 0, aspd: 0, spd: 0, crit: 0 }; if (!TFC || !TFS.on) return b
    for (const id in TFC.sets) { const S = TFC.sets[id]; if (S.f.every((f) => TFS.un.has(f))) for (const k in S.b) b[k] += S.b[k] }
    for (const k in b) if (TFC.cap[k] != null) b[k] = Math.min(b[k], TFC.cap[k])
    return b
}
const soulApply = (r) => { if (r && Array.isArray(r.un)) TFS.un = new Set(r.un); if (r && r.bank && typeof r.bank === 'object') TFS.bank = r.bank; if (r && typeof r.tdia === 'number') TFS.tdia = r.tdia; if (r && 'tw' in r) TFS.tw = r.tw || null }
// 進城時向伺服器讀一次（開關、已收服的魂魄、魂魄庫）；之後只在招魂師視窗裡的操作後更新。伺服器沒有這組函式（還沒更新）就整個關閉
function tfSync(force) {
    if (!TFC || TFS.off || (TFS.got && !force) || !OLA || !forgeAcct()) return Promise.resolve()
    TFS.got = true
    return OLA.rpc('tf_state').then((r) => { TFS.on = !!(r && r.ok && r.on); TFS.kit = !!(r && r.kit); TFS.un = new Set((r && r.un) || []); TFS.bank = (r && r.bank) || {}; TFS.tdia = +(r && r.tdia) || 0; TFS.tw = (r && r.tw) || null; TFS.vt = (r && r.vt && typeof r.vt === 'object' ? r.vt : {}); NET.acc = 9; if (expOpen()) renderExp(); if (state === 'town') renderGear() })
        .catch((e) => { if (noFn(e)) TFS.off = true; else TFS.got = false })
}
// 會改到存檔的請求：先把待上傳的進度送出，帶目前的存檔版本；成功就換上伺服器回傳的存檔
async function tfCall(fn, args) {
    try {
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
        if (ACCT.dirty) return { ok: false, reason: 'offline' }
        const r = await OLA.rpc(fn, Object.assign({}, args, { p_rev: ACCT.rev }))
        if (r && r.ok && r.data) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); refreshMenu() }
        if (r && r.ok && 'tw' in r) TFS.tw = r.tw || null
        return r || { ok: false, reason: 'net' }
    } catch (e) { console.warn(fn, e); return { ok: false, reason: noFn(e) ? 'off' : 'net' } }
}
const tfNewKey = () => ((window.crypto && crypto.randomUUID && crypto.randomUUID()) || 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).slice(0, 48)
// 招魂與融合：每一次操作帶一個識別碼。伺服器記下這個識別碼的結果——同一個識別碼再送一次（斷線重送）只會拿回同一個結果，不會再扣款、再抽一次。
// 沒有收到回應時識別碼留在這台裝置（ol_soul_op）；下次打開招魂師用 soul_op 向伺服器「查」這一次有沒有完成（只查不抽）。
const soulPend = () => { try { const o = JSON.parse(localStorage.getItem('ol_soul_op') || 'null'); return o && o.key && ACCT.user && o.uid === ACCT.user.id ? o : null } catch (_) { return null } }
const soulPendSet = (o) => { try { if (o) localStorage.setItem('ol_soul_op', JSON.stringify(o)); else localStorage.removeItem('ol_soul_op') } catch (_) { } }
async function soulCall(fn, args) {
    if (soulPend()) { const ok = await soulRecover(); if (ok !== false) return { ok: false, reason: ok ? 'shown' : 'pend' } } // 上一次的結果還沒確認：先查，不開始新的一次
    const key = tfNewKey(); soulPendSet({ key, fn, uid: ACCT.user && ACCT.user.id, at: Date.now() })
    let r = null
    for (let a = 0; a < 3; a++) {
        r = await tfCall(fn, Object.assign({ p_key: key }, args))
        if (r.ok || !['net', 'offline'].includes(r.reason)) { soulPendSet(null); soulApply(r); if (r.reason === 'stale') cloudPush(); return r } // 伺服器明確回覆（成功或拒絕）：這個識別碼結束
        await fgWait(900)
    }
    if (r && r.reason === 'offline') soulPendSet(null) // 請求根本沒有送出去
    return r
}
// 查回上一次沒有收到回應的招魂／融合。回傳 true = 伺服器已完成（結果顯示出來）、false = 伺服器沒有執行過（可以重新開始）、null = 還是連不上
async function soulRecover() {
    const o = soulPend(); if (!o) return false
    let r = null
    try { r = await OLA.rpc('soul_op', { p_key: o.key }) } catch (e) { return noFn(e) ? (soulPendSet(null), false) : null }
    if (!r) return null
    soulPendSet(null)
    if (!r.ok) return false
    if (r.data && r.rev != null) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); refreshMenu() }
    soulApply(r)
    if (r.kind === 'f') { TFS.tab = 'fuse'; TFS.last = { got: r.got, up: !!r.up, isNew: !!r.new, back: true }; ALT.res = FORMS[r.got] ? [{ f: r.got, new: !!r.new }] : []; ALT.up = !!r.up }
    else { TFS.tab = 'sum'; ALT.res = (r.res || []).filter((x) => x && FORMS[x.f]) }
    TFS.busy = false
    if (!ALT.res.length) ALT.ph = 'idle'
    else { ALT.kind = r.kind; ALT.mats = null; ALT.back = true; ALT.pick = 0; ALT.ph = 'done'; ALT.tier = soulTier(ALT.res); ALT.q = soulTop(ALT.res); ALT.t0 = performance.now() / 1000 - 9 }
    gearToast('已向伺服器查回上一次儀式的結果（沒有重複扣除）。'); if (tfOpen()) tfRender()
    return true
}
// 帶魂魄出征：伺服器在同一個交易裡開場並扣 1 張招魂幡。同一次出征用同一個識別碼重送，伺服器只會開一場、只扣一張
async function tfEnter(D, dfi, k) {
    // 上一次同樣的出征沒有收到回應（可能伺服器其實已經開場扣了招魂幡）：2 分鐘內沿用同一個識別碼，伺服器會回傳同一場
    const id = D.id + '|' + dfi + '|' + k, old = TFS.key && TFS.key.id === id && Date.now() - TFS.key.at < 120000 ? TFS.key.key : ''
    const key = old || tfNewKey()
    TFS.key = { id, key, at: Date.now() }
    let r = null
    for (let a = 0; a < 3; a++) {
        r = await tfCall('tf_run_start', { p_dungeon: D.id, p_diff: dfi, p_cls: clsOf(save.cls), p_form: k, p_key: key })
        if (r.ok || !['net', 'offline', 'stale'].includes(r.reason)) { TFS.key = null; return r }
        if (r.reason === 'stale') ACCT.dirty = true // 雲端比手上新：用手上的版本號送一次存檔，伺服器回傳雲端進度（衝突）後再試。不能直接採用伺服器的版本號——那會把手上的舊內容當成最新的送上去（patch-keep）
        await fgWait(900)
    }
    return r
}
// 這一場開始：魂魄入體（runBegin 呼叫，伺服器已經開好場）
function nfBegin(k) {
    const F = FORMS[k]; if (!F || !F.perm || !G || G.ghost) return
    G.nf = { k, F, hpx: Math.round(G.p.maxHp * (F.hp - 1)), hpOn: false }
    nfHp(true); G.p.hp = G.p.maxHp; calcStats(); soulLoad()
}
// 魂魄的最大生命加成：傳奇變身期間拿掉、結束後加回來（不補血）
function nfHp(on) {
    const nf = G && G.nf, p = G && G.p; if (!nf || G.ghost || !nf.hpx || nf.hpOn === on) return
    nf.hpOn = on; p.maxHp += on ? nf.hpx : -nf.hpx; p.hp = Math.min(p.hp, p.maxHp)
}
// ── 招魂師的視窗（招魂／魂魄／融合／收藏／招魂幡）：沿用共用的說明視窗（#info）
const tfOpen = () => !$('#info').classList.contains('hidden') && !!$('#infoBody .tfw')
const tfIco = (I, cls) => `<span class="slot q${I.q || 0}${cls || ''}"><i class="ico" style="${icoPos(I)}"></i></span>`
const soulIco = (f, cls) => tfIco(ITEMS['tc_' + f], cls)
const DFN3 = ['普通', '困難', '地獄']
// 這個魂魄的取得方式：只有招魂與融合（怪物不掉落魂魄；特殊營運活動由 GM 另外發放）
function tfSrc(k) {
    const q = soulQ(k), a = []
    if ((TFC.sum.n.p[q] || 0) > 0) a.push('普通招魂'); if ((TFC.sum.h.p[q] || 0) > 0) a.push('高級招魂')
    a.push('魂魄融合')
    return a.join('、')
}
function openTf(tab) {
    if (!TFC || !TFS.on) return gearToast(TF_WHY.off, true)
    if (tab) TFS.tab = tab
    initAudio(); soulSfxLoad(); altarLoad()
    if (ALT.ph === 'done' && !ALT.keep) ALT.ph = 'idle'
    openInfo('招魂師・莫迪恩', (b) => tfRender(b)); tfSync(true).then(() => { if (tfOpen()) tfRender(); if (soulPend() && !TFS.busy) soulRecover() })
}
function tfPvStop() { clearInterval(TFS.pvT); TFS.pvT = 0 }
// 魂魄預覽：直接畫小圖集的待機靈體（不載入怪物圖頁）
function tfPvGo() {
    tfPvStop(); const cv = $('#infoBody .tfpv canvas'); if (!cv) return
    const c = cv.getContext('2d'); soulLoad()
    const draw = () => {
        if (!cv.isConnected) return tfPvStop()
        const k = TFS.sel; c.setTransform(1, 0, 0, 1, 0, 0); c.imageSmoothingEnabled = false; c.clearRect(0, 0, cv.width, cv.height)
        if (!SOUL.ok) { c.fillStyle = '#cfc4a8'; c.font = '12px sans-serif'; c.textAlign = 'center'; c.fillText('載入中…', cv.width / 2, cv.height / 2); return }
        soulFig(c, k, cv.width / 2, cv.height - 16, performance.now() / 1000, 1.25, TFS.un.has(k) ? 0.9 : 0.35, false, false)
    }
    draw(); TFS.pvT = setInterval(draw, 80)
}
// 公開的機率表：招魂（各品質與每一種魂魄）與融合
function soulOddsHtml() {
    const S = TFC.sum, keys = Object.keys(TFC.forms), cnt = [0, 1, 2, 3, 4].map((q) => keys.filter((f) => TFC.forms[f].q === q).length)
    const names = (q) => keys.filter((f) => TFC.forms[f].q === q).map((f) => FORMS[f].name).join('、')
    let h = '<div class="sgodds"><b>招魂機率</b><table><tr><th>品質</th><th>普通招魂</th><th>高級招魂</th><th>魂魄（同品質機率均分）</th></tr>'
    for (let q = 0; q < 5; q++) {
        const a = S.n.p[q] || 0, b = S.h.p[q] || 0
        h += `<tr><td style="color:${RARITY[q][1]}">${RARITY[q][0]}</td><td>${a ? soulP(a) + `<small>每種 ${soulP(a / cnt[q])}</small>` : '—'}</td><td>${b ? soulP(b) + `<small>每種 ${soulP(b / cnt[q])}</small>` : '—'}</td><td class="l">${names(q)}</td></tr>`
    }
    h += '</table><small>十連招魂＝連續 10 次高級招魂，每一次的機率都相同、各自獨立，沒有保底。死亡騎士不在任何招魂池裡。</small>'
    h += `<b>魂魄融合</b><table><tr><th>材料（${TFC.fuse.n} 個同品質）</th><th>晉升機率</th><th>沒有晉升</th><th>費用</th></tr>`
    TFC.fuse.up.forEach((u, q) => { h += `<tr><td style="color:${RARITY[q][1]}">${RARITY[q][0]}</td><td style="color:${RARITY[q + 1][1]}">${RARITY[q + 1][0]} ${soulP(u * 100)}</td><td>${RARITY[q][0]} ${soulP((1 - u) * 100)}</td><td>◉ ${TFC.fuse.fee[q].toLocaleString()}</td></tr>` })
    h += '</table><small>結果是該品質裡隨機一種魂魄（機率均分）。紅色魂魄不能再融合。</small><small>魂魄只能由普通招魂、高級招魂與魂魄融合取得；副本裡的怪物、首領與寶箱都不會掉落魂魄。</small></div>'
    return h
}
// ── 招魂祭壇：一張祭壇圖（ui/altar.png）＋程式畫的魂火、符文、光柱與震動。動畫只是把伺服器已經決定的結果演出來：
//    等待伺服器時一律是中性的蒼白魂火（不預告、不暗示），結果回來才依「實際取得的最高品質」換色與分級；可以隨時略過。
const ALT = { cv: null, raf: 0, ph: 'idle', t0: 0, tier: 0, q: 0, res: null, kind: 'n', pick: 0, skip: false, last: 0, back: false, keep: false, mats: null, up: false, pre: 0, snd: true, S: 1, ox: 0, oy: 0, tS: 1, tx: 0, ty: 0, fit: 0, snap: true, stg: false }
const ALT_DUR = [1.1, 1.8, 2.9, 4.2] // 白綠／藍／紫／紅 的演出秒數
const ALT_PRE = 1.6 // 融合：四個材料魂魄向中央聚合的秒數（聚合時一律中性色，之後才接上結果品質的演出）
const ALT_R = [140, 77], ALT_B = [140, 177] // 圓環（魂魄現身的位置）與魂盆的中心
const ALT_SH = [100, 108, 120, 132] // 祭壇上魂魄的最大顯示高度（場景座標；場景高 284）
const soulTop = (res) => (res || []).reduce((m, x) => Math.max(m, soulQ(x.f)), 0)
const soulTier = (res) => Math.max(0, soulTop(res) - 1)
// 畫布：只有一張，掛在目前的 .sgalt 裡（視窗裡的祭壇與全畫面演出共用）。底圖還是那張 256×256 的祭壇，放大只是把場景座標乘上倍率；
// 畫布的實際像素有上限（一般 160 萬、精簡特效 90 萬），裝置像素比最多算到 2，所以全畫面演出不會因為高解析度螢幕而吃掉大量記憶體。
function altarFit(now) {
    const cv = ALT.cv; if (now - ALT.fit < 200) return; ALT.fit = now
    const host = cv.parentNode, r = host.getBoundingClientRect(), w = Math.max(8, r.width), h = Math.max(8, r.height), lite = QL.lite
    const d = Math.min(lite ? 1 : 2, window.devicePixelRatio || 1, Math.sqrt((lite ? 9e5 : 1.6e6) / (w * h))), bw = Math.round(w * d), bh = Math.round(h * d)
    if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; ALT.snap = true }
    let aw = bw, ah = bh; const pn = ALT.ph === 'done' && host.parentNode.querySelector('.sgres') // 結果面板蓋住的地方不算：祭壇移到剩下的空間正中央
    if (pn) { const p = pn.getBoundingClientRect(); if (p.width < w * 0.7) aw = Math.max(bw * 0.3, (p.left - r.left) * d); else ah = Math.max(bh * 0.3, (p.top - r.top) * d) }
    const S = Math.min(aw / 280, ah / 284); ALT.tS = S; ALT.tx = (aw - 280 * S) / 2; ALT.ty = (ah - 284 * S) / 2 + 18 * S
}
function altarDraw(c, t) {
    if (ALT.snap) { ALT.S = ALT.tS; ALT.ox = ALT.tx; ALT.oy = ALT.ty; ALT.snap = false } else { ALT.S += (ALT.tS - ALT.S) * 0.16; ALT.ox += (ALT.tx - ALT.ox) * 0.16; ALT.oy += (ALT.ty - ALT.oy) * 0.16 }
    const cv = ALT.cv, S = ALT.S, lite = QL.lite, fz = ALT.kind === 'f', tier = ALT.tier
    let ph = ALT.ph, e = t - ALT.t0, gk = -1
    if (ph === 'reveal' && ALT.pre) { if (e < ALT.pre) { gk = e / ALT.pre; ph = 'charge'; e += 1.2 } else e -= ALT.pre } // 融合：先聚合，再接結果的演出
    const lit = ph === 'reveal' || ph === 'done', q = lit ? ALT.q : 0, col = lit ? SOUL_QC[q] : '#cfd8e6'
    const dark = lit && tier === 3 && ph === 'reveal' && e < 0.7 // 紅：先暗下來
    const k = ph === 'reveal' ? clamp(e / ALT_DUR[tier], 0, 1) : 1
    const pw = ph === 'idle' ? 0.22 : ph === 'charge' ? 0.3 + 0.4 * clamp(e / 1.2, 0, 1) : ph === 'reveal' ? (dark ? 0.1 : 0.7 + 0.3 * Math.sin(Math.min(1, k * 2) * Math.PI / 2)) : 0.55 + 0.15 * tier
    const X0 = -ALT.ox / S, Y0 = -ALT.oy / S, XW = cv.width / S, YH = cv.height / S // 整張畫布在場景座標裡的範圍
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.imageSmoothingEnabled = false
    c.fillStyle = '#07060b'; c.fillRect(0, 0, cv.width, cv.height)
    c.setTransform(S, 0, 0, S, ALT.ox, ALT.oy)
    soulGlow(c, lit ? q : 0, 140, 150, Math.max(170, XW * 0.42), 170, lit ? 0.16 + 0.1 * tier : 0.08) // 石室裡的微光
    const sh = ph === 'reveal' && tier >= 2 && !dark ? (tier === 3 ? 5 : 3) * Math.max(0, 1 - (e - (tier === 3 ? 0.7 : 0.5)) / (tier === 3 ? 2 : 1.3)) : 0
    c.translate(Math.sin(t * 61) * sh, Math.cos(t * 53) * sh)
    if (SOUL.aok) c.drawImage(SOUL.altar, 12, 5)
    c.globalCompositeOperation = 'lighter'
    // 石室裡飄浮的塵光（只在演出模式，精簡特效不畫）
    if (ALT.ph !== 'idle' && !lite) { c.fillStyle = col; for (let i = 0; i < 18; i++) { const u = (t * (0.03 + (i % 4) * 0.012) + i * 0.173) % 1; c.globalAlpha = 0.3 * Math.sin(u * Math.PI); c.fillRect(X0 + ((i * 0.618) % 1) * XW + Math.sin(t * 0.7 + i) * 6, Y0 + YH * (1 - u), 1.5, 1.5) } }
    // 符文：圓環外圈 12 個、前板 5 個。亮幾個由階段與品質決定（藍：依序亮起；紫：全亮；紅：全亮並燃燒）
    const nR = ph === 'idle' ? 0 : ph === 'charge' ? 12 : tier === 0 ? 4 : tier === 1 ? Math.floor(clamp(e / 0.8, 0, 1) * 12) : 12
    c.fillStyle = col
    for (let i = 0; i < 12; i++) {
        const on = ph === 'charge' ? true : i < nR || (lit && ph === 'done' && (tier >= 1 || i < 4)), a = Math.PI * (1.08 + (i / 11) * 0.84), rx = ALT_R[0] + Math.cos(a) * 43, ry = ALT_R[1] + Math.sin(a) * 43
        c.globalAlpha = on ? (ph === 'charge' ? 0.25 + 0.2 * Math.sin(t * 6 + i) + (gk > 0 ? 0.4 * gk : 0) : 0.75 + 0.25 * Math.sin(t * 9 + i * 1.7)) : 0.06 + 0.05 * Math.sin(t * 1.3 + i)
        c.fillRect(Math.round(rx) - 1, Math.round(ry) - 2, 3, 5); if (on && tier >= 2 && lit) soulGlow(c, q, rx, ry, 9, 9, 0.5)
    }
    if (lit && tier >= 2) for (let i = 0; i < 5; i++) { c.globalAlpha = 0.6 + 0.4 * Math.sin(t * 8 + i * 2); c.fillRect(104 + i * 17, 205 + (i & 1) * 3, 4, 6); soulGlow(c, q, 106 + i * 17, 208, 8, 8, 0.4) }
    if (lit && tier === 3 && !dark) { soulGlow(c, 4, 76, 64, 16, 16, 0.9); soulGlow(c, 4, 198, 64, 16, 16, 0.9); c.globalAlpha = 1; c.fillStyle = '#ffd0a0'; c.fillRect(72, 62, 3, 3); c.fillRect(78, 62, 3, 3); c.fillRect(194, 62, 3, 3); c.fillRect(200, 62, 3, 3); c.fillStyle = col } // 骷髏的眼窩燃起
    // 魂盆的火：幾層壓扁的光暈，高度跟著強度
    const fh = 16 + pw * (ph === 'reveal' && tier >= 2 ? 120 : 46), qi = lit ? q : 0
    for (let i = 0; i < 4; i++) { const w = 30 - i * 5 + Math.sin(t * 11 + i * 2) * 3, hh = fh * (0.45 + i * 0.2) * (0.9 + 0.1 * Math.sin(t * 13 + i)); soulGlow(c, qi, ALT_B[0] + Math.sin(t * 7 + i) * 2, ALT_B[1] - hh * 0.42, w, hh * 0.6, 0.35 + pw * 0.4) }
    // 往上飄的火星（無狀態）
    const nS = Math.ceil((ph === 'idle' ? 5 : ph === 'charge' ? 12 : 10 + tier * 8) * (lite ? 0.5 : 1))
    c.fillStyle = col
    for (let i = 0; i < nS; i++) {
        const u = (t * (0.35 + (i % 5) * 0.07) + i * 0.137) % 1, sp = ph === 'charge' ? 1 - u * 0.75 : 1 + u * (0.4 + tier * 0.5), x = ALT_B[0] + Math.sin(i * 2.4 + t * (ph === 'charge' ? 3 : 0.8)) * 26 * sp, y = ALT_B[1] - 6 - u * (ph === 'charge' ? 96 : 110 + tier * 30)
        c.globalAlpha = (1 - u) * (0.5 + pw * 0.5); c.fillRect(Math.round(x), Math.round(y), 2, 2 + (i & 1))
    }
    if (ph === 'charge') soulGlow(c, 0, ALT_R[0], ALT_R[1], 20 + 8 * Math.sin(t * 5), 20 + 8 * Math.sin(t * 5), 0.35 + 0.25 * clamp(e / 1.2, 0, 1)) // 圓環裡凝聚中的魂光（中性色）
    // 融合：四個材料魂魄繞著祭壇飄浮（等伺服器），結果回來後越轉越快、縮向圓環中央。不論結果如何，這一段都一模一樣
    if (fz && ph === 'charge' && ALT.mats && ALT.mats.length) {
        const g = gk < 0 ? 0 : gk * gk, n = ALT.mats.length, ap = gk < 0 ? clamp((t - ALT.t0) / 0.5, 0, 1) : 1, spin = gk < 0 ? t * 0.5 : ALT.t0 * 0.5 + (t - ALT.t0) * (0.5 + 5 * gk)
        for (let i = 0; i < n; i++) {
            const f = ALT.mats[i], ang = spin + i * TAU / n, R = 1 - g, x = ALT_R[0] + Math.cos(ang) * 98 * R, y = ALT_R[1] + 34 * R + Math.sin(ang) * 30 * R, hh = Math.min(FORMS[f].gh * 0.95, 58) * (1 - g * 0.7)
            c.globalCompositeOperation = 'source-over'; soulFig(c, f, x, y + hh * 0.5, t + i * 0.7, hh / FORMS[f].gh, ap * 0.9, Math.cos(ang) > 0, lite); c.globalCompositeOperation = 'lighter'
            if (gk >= 0) soulGlow(c, 0, x, y, 8 + 16 * g, 8 + 16 * g, 0.6 * g)
        }
        if (gk > 0.55) { const z = (gk - 0.55) / 0.45; soulGlow(c, 0, ALT_R[0], ALT_R[1] + 4, 24 + 100 * z, 24 + 100 * z, z) }
    }
    if (lit && !dark) {
        const at = [0.3, 0.75, 1.25, 1.6][tier], a = ph === 'done' ? 1 : clamp((e - at) / 0.5, 0, 1) // 魂魄現身的時刻
        const top = Y0 - 2
        if (tier >= 2) { c.globalAlpha = (ph === 'done' ? 0.3 : 0.75 * Math.sin(clamp(k * 1.2, 0, 1) * Math.PI)) * (0.8 + 0.2 * Math.sin(t * 17)); c.fillStyle = col; c.fillRect(ALT_B[0] - (tier === 3 ? 26 : 16), top, tier === 3 ? 52 : 32, ALT_B[1] - top); soulGlow(c, q, ALT_B[0], 90, tier === 3 ? 90 : 60, 130, 0.5 * (ph === 'done' ? 0.5 : 1)) } // 光柱
        if (tier >= 1) { // 光芒：從圓環放射、慢慢旋轉
            const n = lite ? 8 : tier === 1 ? 8 : tier === 2 ? 12 : 16, L = (tier === 1 ? 90 : tier === 2 ? 150 : Math.max(240, XW * 0.6)) * (ph === 'done' ? 0.8 : clamp((e - at + 0.15) / 0.35, 0, 1)), ra = (ph === 'done' ? (tier === 3 ? 0.3 : 0.14) : 0.5 * (1 - 0.6 * k))
            c.fillStyle = col
            for (let i = 0; i < n; i++) { const ang = (i / n) * TAU + t * (tier === 3 ? 0.5 : 0.25), w = 0.05 + (i & 1) * 0.03; c.globalAlpha = ra; c.beginPath(); c.moveTo(ALT_R[0], ALT_R[1]); c.lineTo(ALT_R[0] + Math.cos(ang - w) * L, ALT_R[1] + Math.sin(ang - w) * L); c.lineTo(ALT_R[0] + Math.cos(ang + w) * L, ALT_R[1] + Math.sin(ang + w) * L); c.fill() }
        }
        const pk = ALT.res && ALT.res[ALT.pick] ? ALT.res[ALT.pick].f : null, hh = pk ? Math.min(FORMS[pk].gh * 1.9, ALT_SH[tier]) : 60
        soulGlow(c, q, ALT_R[0], ALT_R[1] + 56 - hh * 0.5, hh * 0.62 + tier * 6, hh * 0.66 + tier * 6, 0.55 * a)
        if (pk && a > 0) { c.globalCompositeOperation = 'source-over'; soulFig(c, pk, ALT_R[0], ALT_R[1] + 56 - (1 - a) * 46, t, (hh / FORMS[pk].gh) * (0.6 + 0.4 * a), a * 0.97, false, lite); c.globalCompositeOperation = 'lighter' }
        if (ph === 'reveal') { const f0 = e - at + 0.1; if (f0 > 0 && f0 < 0.45) { c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = (1 - f0 / 0.45) * (0.25 + tier * 0.2); c.fillStyle = tier ? col : '#ffffff'; c.fillRect(0, 0, cv.width, cv.height) } } // 現身瞬間的閃光
    }
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = 'source-over'
    if (dark) { c.globalAlpha = 0.72 * Math.sin(clamp(e / 0.7, 0, 1) * Math.PI * 0.5); c.fillStyle = '#000'; c.fillRect(0, 0, cv.width, cv.height) }
    if (lit && tier === 3 && !dark) { c.globalAlpha = 0.16 + 0.06 * Math.sin(t * 6); c.strokeStyle = SOUL_QC[4]; c.lineWidth = 6 * S; c.strokeRect(3 * S, 3 * S, cv.width - 6 * S, cv.height - 6 * S) }
    c.globalAlpha = 1
}
// 結果品質的音效（每次演出只播一次；略過時也播）
function altarSnd() { ALT.snd = true; const n = 'soul-' + (ALT.tier + 1); bgmDuck(1 + ALT.tier * 0.6); sfx(n, 0.9, 0); if (!sfxBuf[n]) { tone(440 + ALT.tier * 110, 0.3, 'triangle', 0.07, 300); if (ALT.tier >= 2) tone(110, 0.9, 'sawtooth', 0.08, 60) } }
function altarTick() {
    const cv = ALT.cv; if (!cv || !cv.isConnected || !tfOpen()) { ALT.raf = 0; if (cv) { cv.width = cv.height = 0; cv.remove(); ALT.cv = null } return } // 視窗關了、換到別的分頁：停止並釋放畫布
    ALT.raf = requestAnimationFrame(altarTick)
    const now = performance.now(), still = ALT.ph === 'idle' || ALT.ph === 'done'; if (now - ALT.last < (still ? 60 : QL.lite ? 30 : 0)) return; ALT.last = now // 待機與結果畫面每秒約 16 格；精簡特效演出每秒約 30 格
    const t = now / 1000
    if (ALT.ph === 'reveal') {
        if (!ALT.snd && (ALT.skip || t - ALT.t0 >= ALT.pre)) altarSnd()
        if (ALT.skip || t - ALT.t0 >= ALT.pre + ALT_DUR[ALT.tier]) { ALT.ph = 'done'; ALT.skip = false; ALT.t0 = t; tfRender() }
    }
    altarFit(now); altarDraw(cv.getContext('2d'), t)
}
function altarMount() {
    const host = $('#infoBody .sgalt'); if (!host) return
    const stg = ALT.ph !== 'idle'; if (!ALT.cv) ALT.cv = document.createElement('canvas')
    if (!(stg && ALT.stg && ALT.ph === 'done')) ALT.snap = true // 只有「演出 → 結果」這一步讓祭壇平滑移開，其餘直接就定位
    ALT.stg = stg; host.appendChild(ALT.cv); ALT.fit = 0; if (!ALT.raf) ALT.raf = requestAnimationFrame(altarTick)
}
// 結果演出開始（伺服器的結果已經在 res 裡）。kind：n／h 招魂、f 融合
function altarReveal(res, kind, up, quick) {
    ALT.res = res; ALT.kind = kind; ALT.up = !!up; ALT.back = false; ALT.q = soulTop(res); ALT.tier = soulTier(res); ALT.pick = Math.max(0, res.findIndex((x) => soulQ(x.f) === ALT.q))
    ALT.pre = kind === 'f' && !ALT.skip && !quick ? ALT_PRE : 0; ALT.snd = false // quick：快速融合晉升時不再演材料聚合，直接演晉升後的品質
    ALT.t0 = performance.now() / 1000; ALT.ph = ALT.skip ? 'done' : 'reveal'; ALT.skip = false
    if (ALT.ph === 'done') altarSnd(); else if (ALT.pre) { tone(180, ALT_PRE, 'sine', 0.06, 720); tone(90, ALT_PRE, 'triangle', 0.05, 360) }
    tfRender()
}
// 演出模式的畫面：只有祭壇、儀式狀態與「略過」；演出結束後才出現完整結果
function tfStageHtml() {
    const ph = ALT.ph, res = ALT.res || [], fz = ALT.kind === 'f'
    let h = `<div class="tfw sgst ${ph}${ph === 'charge' ? '' : ' t' + ALT.tier}"><div class="sgalt"></div>`
    if (ph !== 'done' || !res.length) return h + `<div class="sgstat">${ph === 'charge' ? (fz ? '融合儀式進行中……四個魂魄正在祭壇上盤旋。' : '儀式進行中……魂魄正在回應召喚。') : fz ? '魂魄融合……' : ''}</div><button class="fbtn sgskip" data-tfa="skip">略過 ▶▶</button></div>`
    const cur = res[clamp(ALT.pick, 0, res.length - 1)], F = FORMS[cur.f], q = soulQ(cur.f), nn = res.filter((x) => x.new).length, q0 = Math.max(0, q - (ALT.up ? 1 : 0))
    h += `<div class="sgres t${ALT.tier}">${ALT.tier === 3 ? '<div class="sglegend">傳說魂魄降臨</div>' : ''}<div class="sghead">${ALT.back ? '上一次儀式的結果' : fz ? '魂魄融合的結果' : ALT.kind === 'h' ? (res.length > 1 ? '十連招魂的結果' : '高級招魂的結果') : '普通招魂的結果'}${res.length > 1 ? `<small>新收服 ${nn}・重複 ${res.length - nn}</small>` : ''}</div>`
    if (fz) h += ALT.up ? `<div class="sgup up">✦ 品質晉升！<span style="color:${RARITY[q0][1]}">${RARITY[q0][0]}</span> → <span style="color:${RARITY[q][1]}">${RARITY[q][0]}</span></div>` : `<div class="sgup">品質沒有晉升（仍然是<span style="color:${RARITY[q][1]}">${RARITY[q][0]}</span>）</div>`
    if (res.length > 1) h += `<div class="sggrid n${res.length}">` + res.map((x, i) => `<button class="tfc sgc q${soulQ(x.f)}${i === ALT.pick ? ' on' : ''}" data-sgi="${i}" style="--d:${i}">${soulIco(x.f)}${x.new ? '<b class="nw">NEW</b>' : '<em>重複</em>'}</button>`).join('') + '</div>'
    h += `<div class="sgdet"><b style="color:${RARITY[q][1]}">${fgEsc(F.name)}</b><small style="color:${RARITY[q][1]}">${RARITY[q][0]}魂魄</small><span class="sgnew${cur.new ? ' nw' : ''}">${cur.new ? '✦ 新收服（已記入圖鑑與收藏）' : '重複（已存入魂魄庫，可用來融合）'}</span><div class="tfab">${tfLines(F).map((l) => `<span>${l}</span>`).join('')}</div></div>`
    return h + `<div class="tfbtn"><button class="btn" data-tfa="again">${fz ? '返回融合' : '返回祭壇'}</button></div></div></div>`
}
async function soulSummon(kind, n) {
    if (TFS.busy || ALT.ph !== 'idle') return
    const S = TFC.sum[kind], cost = n === 10 ? S.n10 : S.cost, have = S.cur === 'dia' ? tfDia() : tfGold(), test = !!TFS.tw // Beta：只用測試錢包（伺服器的規則相同）
    if (have < cost) return gearToast(TF_WHY[S.cur === 'dia' ? 'dia' : 'gold'], true)
    if (S.cur === 'dia' && !confirm(`${n === 10 ? '十連招魂' : '高級招魂'}：消耗 ${cost.toLocaleString()} ${test ? '測試鑽石' : '鑽石'}。確定要舉行儀式嗎？`)) return
    TFS.busy = true; ALT.kind = kind; ALT.mats = null; ALT.ph = 'charge'; ALT.t0 = performance.now() / 1000; ALT.skip = false; ALT.res = null; sfx('soul-0', 0.8, 0); tfRender()
    const t0 = performance.now(), r = await soulCall('soul_summon', { p_kind: kind, p_n: n })
    const res = r && r.ok ? (r.res || []).filter((x) => x && FORMS[x.f]) : null
    if (res && res.length && !ALT.skip) await fgWait(Math.max(0, 1100 - (performance.now() - t0))) // 儀式至少進行一小段時間（可以略過）
    TFS.busy = false
    if (res && res.length) { if (r.bc) bcSend(r.bc); return altarReveal(res, kind) }
    if (r && r.reason === 'shown') return // 查回了上一次的結果（已經顯示在祭壇上），這一次沒有開始
    ALT.ph = 'idle'; gearToast(TF_WHY[(r && r.reason) || 'net'] || TF_WHY.net, true); if (tfOpen()) tfRender()
}
function tfRender(body) {
    body = body || $('#infoBody'); if (!body || !TFC) return
    const keys = Object.keys(TFC.forms), sc = tfScrolls(), pick = tfPickGet(), cb = tfBonus(), busyA = TFS.busy || ALT.ph === 'charge' || ALT.ph === 'reveal'
    if (!TFS.sel || !TFC.forms[TFS.sel]) TFS.sel = keys[0]
    if (!['sum', 'souls', 'fuse', 'sets', 'shop'].includes(TFS.tab)) TFS.tab = 'sum'
    if (ALT.ph !== 'idle') { body.innerHTML = tfStageHtml(); tfPvStop(); altarMount(); body.firstChild.addEventListener('click', tfClick); return } // 儀式進行中與結果：接近全畫面的祭壇演出
    let h = '<div class="tfw"><div class="tftabs">' + [['sum', '招魂'], ['souls', '魂魄'], ['fuse', '融合'], ['sets', '收藏'], ['shop', '招魂幡']].map(([k, n]) => `<button class="fbtn${TFS.tab === k ? ' on' : ''}" data-tft="${k}"${busyA ? ' disabled' : ''}>${n}</button>`).join('')
        + `<span class="tfmy">${TFS.tw ? `<span class="tdia" title="Beta 站的招魂、融合與招魂幡只用測試錢包，不會動到存檔裡的金幣、鑽石與背包">Beta 測試錢包　◉ ${tfGold().toLocaleString()}　◆ ${tfDia().toLocaleString()}</span>` : `◉ ${(save.gold | 0).toLocaleString()}<span class="bdia"><i></i>${(save.dia | 0).toLocaleString()}</span>`}　招魂幡 ×${sc}　已收服 ${keys.filter((k) => TFS.un.has(k)).length} / ${keys.length}</span></div>`
    if (TFS.tab === 'sum') {
        const S = TFC.sum
        h += '<div class="sgw"><div class="sgalt"></div><div class="sgside">'
        {
            const dis = busyA ? ' disabled' : ''
            h += `<div class="sgopt"><div><b>普通招魂</b><small>以金幣呼喚遊蕩的魂魄。<span style="color:${RARITY[0][1]}">白</span>・<span style="color:${RARITY[1][1]}">綠</span>・<span style="color:${RARITY[2][1]}">藍</span></small></div><button class="btn" data-sg="n1"${dis}>招魂<small>◉ ${S.n.cost.toLocaleString()}</small></button></div>`
                + `<div class="sgopt hi"><div><b>高級招魂</b><small>以鑽石為祭，深淵裡的強大魂魄也會回應。<span style="color:${RARITY[0][1]}">白</span>～<span style="color:${RARITY[4][1]}">紅</span></small></div><button class="btn" data-sg="h1"${dis}>招魂<small><span class="bdia"><i></i></span>${S.h.cost.toLocaleString()}</small></button><button class="btn" data-sg="h10"${dis}>十連招魂<small><span class="bdia"><i></i></span>${S.h.n10.toLocaleString()}</small></button></div>`
                + `<div class="sgnote">招來的魂魄：第一次取得會自動永久收服；已經收服過的存進魂魄庫，可以拿來融合。魂魄只能由招魂與融合取得，副本裡的怪物不會掉落魂魄。</div>`
                + `<div class="tfbtn"><button class="fbtn" data-tfa="odds">📜 ${TFS.odds ? '收起機率' : '機率公開'}</button></div>`
        }
        h += '</div></div>' + (TFS.odds ? soulOddsHtml() : '')
    } else if (TFS.tab === 'souls') {
        const k = TFS.sel, F = FORMS[k], I = ITEMS['tc_' + k], q = RARITY[I.q], has = TFS.un.has(k), n = bankN(k)
        h += '<div class="tfbook"><div class="tfgrid">' + keys.map((f) => { const m = bankN(f); return `<button class="tfc${f === k ? ' on' : ''}${TFS.un.has(f) ? '' : ' lock'}" data-tff="${f}">${soulIco(f)}${TFS.un.has(f) ? '<b>✔</b>' : ''}${m ? `<em>×${m}</em>` : ''}${pick === f && TFS.un.has(f) ? '<u>入體</u>' : ''}</button>` }).join('') + '</div>'
        h += `<div class="tfdet"><div class="tfpv"><canvas width="150" height="130"></canvas></div><div class="tfinfo"><b style="color:${q[1]}">${fgEsc(F.name)}</b><small style="color:${q[1]}">${q[0]}魂魄・${has ? '已收服' : '未收服'}</small>`
            + `<div class="tfab">${tfLines(F).map((l) => `<span>${l}</span>`).join('')}</div><div class="tfsrc"><span>取得方式</span>${tfSrc(k)}</div><div class="tfsrc"><span>重複持有</span>${n} 個${n ? '（可融合）' : ''}</div><div class="tfbtn">`
            + (has ? `<button class="btn" data-tfa="pick">${pick === k ? '✔ 出征時入體（點此取消）' : '設為出征魂魄'}</button>` : '<button class="btn" disabled>尚未收服</button>') + '</div></div></div></div>'
        h += '<div class="fnote">第一次取得的魂魄自動永久收服，所有職業共用，不會因為轉職、陣亡或融合而消失；再次取得的存進魂魄庫（標 ×N），只用來融合。魂魄不占背包與倉庫。出征時選擇魂魄入體會消耗 1 張招魂幡：魂魄化為靈體跟在身邊，能力直接加在你身上，職業外觀、技能與裝備都照常。</div>'
    } else if (TFS.tab === 'fuse') {
        const N = TFC.fuse.n, q = clamp(TFS.fq | 0, 0, TFC.fuse.up.length - 1), own = keys.filter((f) => TFC.forms[f].q === q && bankN(f) > 0), sel = TFS.fuse, tot = Object.values(sel).reduce((a, b) => a + b, 0), up = TFC.fuse.up[q], fee = TFC.fuse.fee[q]
        h += '<div class="tffq">' + TFC.fuse.up.map((_, i) => `<button class="fbtn${i === q ? ' on' : ''}" data-tfq="${i}" style="color:${RARITY[i][1]}">${RARITY[i][0]}</button>`).join('') + '</div>'
        h += `<div class="tfodds">${N} 個 <b style="color:${RARITY[q][1]}">${RARITY[q][0]}</b> 魂魄 → 隨機 1 個：<b style="color:${RARITY[q + 1][1]}">${RARITY[q + 1][0]} ${soulP(up * 100)}</b>・<b style="color:${RARITY[q][1]}">${RARITY[q][0]} ${soulP((1 - up) * 100)}</b>　費用 ◉ ${fee.toLocaleString()}</div>`
        h += '<div class="tfgrid">' + (own.length ? own.map((f) => { const m = bankN(f), s = sel[f] || 0; return `<button class="tfc${s ? ' on' : ''}" data-tfp="${f}">${soulIco(f)}<em>×${m}</em>${s ? `<u>放入 ${s}</u>` : ''}</button>` }).join('') : `<span class="fnone">魂魄庫裡沒有重複的${RARITY[q][0]}魂魄</span>`) + '</div>'
        const qf = setOf().qf, quick = !!qf[q]
        h += `<div class="tfqf"><span>快速融合</span>${TFC.fuse.up.map((_, i) => `<label style="color:${RARITY[i][1]}"><input type="checkbox" data-tfqf="${i}"${qf[i] ? ' checked' : ''}>${RARITY[i][0]}</label>`).join('')}<small>勾選的品質融合時不播放祭壇演出、直接在這裡顯示結果；晉升時仍會播放晉升演出。</small></div>`
        h += `<div class="tfbtn"><span>已放入 ${tot} / ${N}</span><button class="fbtn" data-tfa="auto">自動放入</button><button class="fbtn" data-tfa="clr">清空</button><button class="btn" data-tfa="fuse"${tot === N && tfGold() >= fee && !TFS.busy ? '' : ' disabled'}>${TFS.busy && TFS.qk ? '融合中…' : quick ? '⚡ 快速融合' : '在祭壇上融合'}</button></div>`
        if (TFS.last && ITEMS['tc_' + TFS.last.got]) { const J = ITEMS['tc_' + TFS.last.got]; h += `<div class="tfres${TFS.last.up ? ' up' : ''}${TFS.last.fx ? ' fx' : ''}">${tfIco(J)}<span>${TFS.last.back ? '（上一次的結果）' : ''}${TFS.last.up ? '✦ 品質晉升！' : ''}得到 <b style="color:${RARITY[J.q][1]}">${fgEsc(FORMS[TFS.last.got].name)}</b>（${RARITY[J.q][0]}）・${TFS.last.isNew ? '<b class="nw">新收服！</b>' : '重複，已存入魂魄庫'}</span></div>`; TFS.last.fx = false }
        h += '<div class="fnote">材料只會用魂魄庫裡「重複持有」的魂魄，已經永久收服的那一個不會被消耗。結果是同品質或高一階的隨機一個魂魄（第一次得到就自動收服）。紅色魂魄不能再融合。</div>'
    } else if (TFS.tab === 'sets') {
        h += `<div class="tfsum"><b>目前累積的永久能力</b>${tfBText(cb) || '還沒有完成任何收藏'}</div><div class="tfsets">`
        for (const id in TFC.sets) { const S = TFC.sets[id], done = S.f.every((f) => TFS.un.has(f)); h += `<div class="tfset${done ? ' ok' : ''}"><div class="tt"><b>${fgEsc(S.name)}</b><em>${done ? '✔ 已完成' : S.f.filter((f) => TFS.un.has(f)).length + ' / ' + S.f.length}</em></div><div class="ff">${S.f.map((f) => `<span class="${TFS.un.has(f) ? '' : 'lock'}" title="${fgEsc(FORMS[f].name)}">${soulIco(f)}</span>`).join('')}</div><div class="bb">${tfBText(S.b)}</div></div>` }
        h += '</div><div class="fnote">收藏以「已收服的魂魄」計算，完成後的能力永久有效、所有職業共用，不需要魂魄入體。同一個魂魄可以同時算進多個組合；每個組合只計算一次。</div>'
    } else {
        const pr = TFC.price
        h += `<div class="tfshop">${tfIco(ITEMS[TFC.scroll])}<div><b>招魂幡</b><small>出征前選擇魂魄入體時消耗 1 張，效果持續整場副本。沒有選擇魂魄就不會消耗。</small><em>每張 ◉ ${pr}　持有 ${sc} 張</em>${TFS.tw ? '<small>Beta：用測試金幣購買，招魂幡存在 Beta 測試錢包，不進背包。</small>' : ''}</div></div><div class="tfbtn">`
            + [1, 5, 10].map((n) => `<button class="btn" data-tfb="${n}"${tfGold() >= pr * n && !TFS.busy ? '' : ' disabled'}>買 ${n} 張　◉ ${pr * n}</button>`).join('') + '</div>'
        if (TFS.kit) h += `<div class="tfkit"><button class="fbtn" data-tfa="kit"${TFS.busy ? ' disabled' : ''}>🧪 領取 Beta 測試補給</button><small>測試用：各種魂魄數個，測試錢包補到 ◉ 200,000、◆ 3,000、招魂幡 20 張（不進存檔與背包），每小時一次（只在 Beta 站，只有測試帳號）</small></div>`
    }
    h += '</div>'; body.innerHTML = h
    tfPvStop(); if (TFS.tab === 'souls') tfPvGo()
    if (TFS.tab === 'sum') altarMount()
    body.firstChild.addEventListener('click', tfClick)
}
async function tfClick(e) {
    const q = (s) => e.target.closest(s); let el; initAudio(); soulSfxLoad()
    if ((el = q('[data-tft]'))) { if (el.disabled) return; TFS.tab = el.dataset.tft; TFS.last = null; if (ALT.ph === 'done') ALT.ph = 'idle'; tone(760, 0.05, 'triangle', 0.04); return tfRender() }
    if ((el = q('[data-tff]'))) { TFS.sel = el.dataset.tff; tone(820, 0.05, 'sine', 0.04); return tfRender() }
    if ((el = q('[data-tfq]'))) { TFS.fq = +el.dataset.tfq; TFS.fuse = {}; TFS.last = null; return tfRender() }
    if ((el = q('[data-tfqf]'))) { const v = setOf().qf.slice(); v[+el.dataset.tfqf | 0] = el.checked ? 1 : 0; setPut('qf', v); persist(); tone(760, 0.05, 'triangle', 0.04); return tfRender() } // 存在帳號設定裡（各品質獨立）
    if ((el = q('[data-sgi]'))) { ALT.pick = +el.dataset.sgi | 0; tone(820, 0.05, 'sine', 0.04); return tfRender() }
    if ((el = q('[data-sg]'))) { if (el.disabled) return; const v = el.dataset.sg; return soulSummon(v[0], +v.slice(1)) }
    if ((el = q('[data-tfp]'))) {
        const f = el.dataset.tfp, tot = Object.values(TFS.fuse).reduce((a, b) => a + b, 0), have = bankN(f), cur = TFS.fuse[f] || 0
        if (tot >= TFC.fuse.n || cur >= have) delete TFS.fuse[f]; else TFS.fuse[f] = cur + 1
        tone(700, 0.04, 'triangle', 0.04); return tfRender()
    }
    if ((el = q('[data-tfb]'))) { if (TFS.busy) return; TFS.busy = true; const r = await tfCall('tf_buy', { p_n: +el.dataset.tfb }); TFS.busy = false; if (r.ok) coinSfx(); else gearToast(TF_WHY[r.reason] || TF_WHY.net, true); return tfOpen() && tfRender() }
    if (!(el = q('[data-tfa]')) || el.disabled) return
    const a = el.dataset.tfa
    if (a === 'skip') { ALT.skip = true; el.disabled = true } // 略過只跳過演出；結果是伺服器已經決定（或正在決定）的那一個
    else if (a === 'again') { ALT.ph = 'idle'; ALT.back = false; if (ALT.kind === 'f') TFS.tab = 'fuse'; tone(760, 0.05, 'triangle', 0.04); tfRender() }
    else if (a === 'odds') { TFS.odds = !TFS.odds; tfRender() }
    else if (a === 'pick') { tfPickSet(tfPickGet() === TFS.sel ? '' : TFS.sel); tone(880, 0.08, 'triangle', 0.05); tfRender() }
    else if (a === 'clr') { TFS.fuse = {}; tfRender() }
    else if (a === 'auto') { // 從持有最多的開始放
        const q0 = clamp(TFS.fq | 0, 0, TFC.fuse.up.length - 1), list = Object.keys(TFC.forms).filter((f) => TFC.forms[f].q === q0).map((f) => [f, bankN(f)]).filter((x) => x[1] > 0).sort((x, y) => y[1] - x[1])
        let left = TFC.fuse.n; TFS.fuse = {}
        for (const [f, n] of list) { if (left <= 0) break; const t = Math.min(left, n); TFS.fuse[f] = t; left -= t }
        tfRender()
    }
    else if (a === 'fuse') {
        if (TFS.busy || ALT.ph !== 'idle') return
        const mats = []; for (const f in TFS.fuse) for (let i = 0; i < TFS.fuse[f]; i++) mats.push(f)
        if (setOf().qf[clamp(TFS.fq | 0, 0, 3)]) { // 快速融合：同一個伺服器結算（soulCall：識別碼、重送防護、請求中不能再按），只是不演材料聚合與祭壇等待
            TFS.busy = true; TFS.qk = true; TFS.last = null; tone(520, 0.12, 'triangle', 0.05, 260); tfRender()
            const r = await soulCall('soul_fuse', { p_souls: Object.assign({}, TFS.fuse) })
            TFS.busy = false; TFS.qk = false
            if (r.ok && FORMS[r.got]) {
                const res = [{ f: r.got, new: !!r.new }]; TFS.last = { got: r.got, up: !!r.up, isNew: !!r.new, fx: true }; if (r.bc) bcSend(r.bc)
                for (const f in TFS.fuse) if (bankN(f) < TFS.fuse[f]) { TFS.fuse = {}; break }
                if (r.up) { ALT.skip = false; ALT.mats = null; return altarReveal(res, 'f', true, true) } // 晉升：保留晉升後品質的全畫面演出（可略過）
                const t = soulTier(res); bgmDuck(1 + t * 0.6); sfx('soul-' + (t + 1), 0.9, 0); if (r.new) tone(990, 0.18, 'triangle', 0.05, 220)
                return tfOpen() && tfRender()
            }
            if (r.reason === 'shown') return
            gearToast(TF_WHY[r.reason] || TF_WHY.net, true); return tfOpen() && tfRender()
        }
        TFS.busy = true; ALT.kind = 'f'; ALT.mats = mats; ALT.ph = 'charge'; ALT.t0 = performance.now() / 1000; ALT.skip = false; ALT.res = null; altarLoad(); sfx('soul-0', 0.8, 0); tfRender()
        const t0 = performance.now(), r = await soulCall('soul_fuse', { p_souls: Object.assign({}, TFS.fuse) })
        if (r.ok && FORMS[r.got]) {
            if (!ALT.skip) await fgWait(Math.max(0, 1300 - (performance.now() - t0))) // 材料魂魄至少在祭壇上盤旋一小段時間（可以略過）
            TFS.busy = false; TFS.last = { got: r.got, up: !!r.up, isNew: !!r.new }; if (r.bc) bcSend(r.bc)
            for (const f in TFS.fuse) if (bankN(f) < TFS.fuse[f]) { TFS.fuse = {}; break }
            return altarReveal([{ f: r.got, new: !!r.new }], 'f', r.up) // 伺服器已經決定結果：聚合的演出不論結果都一樣，之後才依實際品質演出
        }
        TFS.busy = false
        if (r.reason === 'shown') return // 查回了上一次的結果（已經顯示在祭壇上）
        ALT.ph = 'idle'; gearToast(TF_WHY[r.reason] || TF_WHY.net, true)
        if (tfOpen()) tfRender()
    }
    else if (a === 'kit') { if (TFS.busy) return; TFS.busy = true; const r = await tfCall('tf_kit', {}); TFS.busy = false; soulApply(r); gearToast(r.ok ? '測試補給已送達：魂魄在魂魄庫；測試金幣、測試鑽石與招魂幡在 Beta 測試錢包（不進存檔與背包）。' : TF_WHY[r.reason] || TF_WHY.net, !r.ok); if (tfOpen()) tfRender() }
}
// ── 絕境覺醒：副本中真正要倒下的那一擊，極低機率化身傳奇變身。
//    資格由伺服器在出征時決定（awaken_roll：機率、每個帳號的擲骰間隔、個人冷卻、每日全服上限都在伺服器），玩家在戰場上做什麼都不會提高機率：
//    關掉自動喝藥、壓低生命、反覆進出副本、重新登入都只是讓「這一場本來就有資格」時比較容易用掉它。
//    觸發的當下向伺服器登記一次（awaken_claim，不等回覆、不擋戰鬥），全服廣播由伺服器寫入；用戶端自己發不出廣播。
//    伺服器無法確認「真的瀕死」（戰鬥在用戶端執行）：它只保證資格、次數、時間下限與廣播的真實性。
const AW = { off: false, noroll: false, live: new Map(), liveT: -1e9, busy: false } // noroll：這一站沒開自然覺醒（只停擲骰）；off：伺服器沒有這組函式
function awRoll(R) {
    if (AW.off || AW.noroll || !R.id || !R.srv || isTestDg(G.dg)) return
    OLA.rpc('awaken_roll', { p_run: R.id }).then((r) => {
        if (!r || !r.ok) { if (r && (r.reason === 'off' || r.reason === 'role')) AW.noroll = true; return } // 沒開放：這次開頁不再問
        const a = r.aw; if (!a || !FORMS[a.f] || G.run !== R) return
        R.aw = { form: a.f, min: clamp(a.min | 0, 0, 600) }; tfLoad(tfSpr(FORMS[a.f], G.cls)) // 這一場有資格：素材先在背景載好，觸發時不卡頓
    }).catch((e) => { if (noFn(e)) AW.off = true })
}
function awTry() {
    const R = G.run, a = R && R.aw
    if (!a || G.tfUsed || G.tf || G.demo || G.ghost || G.over || G.endT > 0 || R.void || G.t < a.min) return false
    R.aw = null
    if (!tfStart(a.form, 'fate')) return false
    const t = Math.floor(G.t), go = (n) => OLA.rpc('awaken_claim', { p_run: R.id, p_t: t }).then((r) => { if (r && r.ok && r.bc) bcSend(r.bc) }).catch((e) => { if (n && !noFn(e)) setTimeout(() => go(n - 1), 4000) })
    go(2)
    return true
}
// ── GM 傳奇事件：營運活動。GM 指定一位正在副本裡的玩家（任何帳號）突然獲得傳奇變身：now = 立刻；fate = 這一場下一次真的要倒下時。
//    玩家什麼都不用按。這一場完全照常（掉落、金幣、JOB 經驗、寶箱、通關與紀錄都照原本的規則結算），一場最多一次、秒數由伺服器決定。
//    送達不輪詢：GM 指定（或取消）後在大廳中繼發一個只有場次前 8 碼的提示（主題 b、開頭 L），對上的玩家才向伺服器讀一次（legend_take）；
//    沒收到提示的由下一次 run_drop 的回傳順便帶 lg 記號。提示誰都能發，但事件只以伺服器為準：偽造的提示只會讀到「沒有事件」。
const LGE = { off: false, busy: false, t: -1e9, again: 0 }
function lgHint(pre) { const R = G && G.run; if (R && R.id && typeof pre === 'string' && pre.length === 8 && R.id.slice(0, 8) === pre) lgTake() }
function lgPing(run) {
    if (typeof run !== 'string' || !window.OLNet) return
    const m = 'L' + run.slice(0, 8); if (NET.c && NET.c.pub('b', m)) return
    // 大廳連線不在（或剛好斷線）：開一條只發這一則就關掉的連線（和全服重啟的通知同一種做法）
    const c = window.OLNet.create({ base: 'oldland-survivors/v1/' + (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? 'dev' : 'town1'), id: 'g' + NET.id, subs: ['rs'], onMsg() { }, onStatus: (s) => { if (s === 'online') { c.pub('b', m); setTimeout(() => c.close(), 1000) } } })
    setTimeout(() => c.close(), 12000)
}
function lgTake() {
    const R = G && G.run; if (LGE.off || !R || !R.id || !R.srv || R.void || G.demo || G.over || !OLA) return
    const now = performance.now()
    if (LGE.busy || now - LGE.t < 3000) { if (!LGE.again) LGE.again = setTimeout(() => { LGE.again = 0; lgTake() }, 3200); return } // 連續的提示（或有人亂發）：3 秒內最多問一次，最後補問一次
    LGE.busy = true; LGE.t = now
    OLA.rpc('legend_take', { p_run: R.id }).then((r) => {
        if (!G || G.run !== R || !r || !r.ok) return
        const e = r.ev
        if (!e || !FORMS[e.f]) { R.lg = null; return } // 沒有（或被取消了）
        R.lg = { form: e.f, secs: clamp(e.secs | 0, 30, 180), mode: e.mode === 'fate' ? 'fate' : 'now' }; tfLoad(tfSpr(FORMS[e.f], G.cls))
    }).catch((e) => { if (noFn(e)) LGE.off = true }).finally(() => { LGE.busy = false })
}
// 變身並向伺服器登記一次（不等回覆、不擋戰鬥）。now 模式由每幀檢查呼叫（素材載好、人還活著就變），fate 模式由致命一擊呼叫
function lgGo(fate) {
    const R = G.run, a = R && R.lg
    if (!a || (a.mode === 'fate') !== !!fate || G.tfUsed || G.tf || G.demo || G.ghost || G.over || G.endT > 0 || R.void || G.p.dead) return false
    if (!tfStart(a.form, fate ? 'fate' : 'legend', a.secs)) return false
    R.lg = null
    const t = Math.floor(G.t), go = (n) => OLA.rpc('legend_fire', { p_run: R.id, p_t: t }).then((r) => { if (r && r.ok && r.bc) bcSend(r.bc) }).catch((e) => { if (n && !noFn(e)) setTimeout(() => go(n - 1), 4000) })
    go(2)
    return true
}
// GM 測試（只在 Beta 站、只有 GM）：直接體驗變身。伺服器把這一場標成測試場次——清掉已記錄的戰利品，之後不擲掉落、不結算金幣與 JOB 經驗。
const TFT = { busy: false }
const tfTestOk = () => BETA && isGM() && !!G && !G.ghost && !G.demo && !!G.run && G.run.srv && !!G.run.id && !G.tf && !G.p.dead && !G.won
async function tfTest() {
    if (TFT.busy || !tfTestOk()) return
    if (!G.run.void && !confirm('GM 測試：這一場會改成測試場次——已經掉落的戰利品作廢，之後不計戰利品、金幣、JOB 經驗、通關與紀錄。確定嗎？')) return
    TFT.busy = true; const R = G.run, g = G
    let r = null; try { await R.q; r = await OLA.rpc('awaken_test', { p_run: R.id }) } catch (e) { console.warn('awaken_test', e) }
    TFT.busy = false
    if (G !== g || G.run !== R) return
    if (!r || !r.ok) { acctNote('GM 測試無法使用：' + ((r && r.reason) || '伺服器沒有回應') + '（只在 Beta 站、GM 帳號、進行中的場次可用）', 7000); return }
    R.void = true; R.aw = null; G.loot = []; G.stones = 0; G.ckId = null; ckClear()
    for (let i = G.items.length - 1; i >= 0; i--) if (G.items[i].type === 'gear' || G.items[i].type === 'stone' || G.items[i].type === 'bchest') G.items.splice(i, 1)
    if (state === 'pause') togglePause()
    tfStart(FORMS[r.f] ? r.f : 'dk', 'test'); if (r.bc) bcSend(r.bc)
}
// 測試場次的結束畫面：不結算、不記錄、不回報
function voidOver(won) {
    if (G.raid) return RAID.quit() // 多人團本：放棄這一場（結算走 raid_end）
    state = 'over'; G.over = true; ckClear()
    show('#pause', false); show('#chest', false); show('#levelup', false); show('#endbar', false)
    $('#overTitle').textContent = G.run && G.run.bd ? (won ? '演習：討伐成功' : '演習結束') : G.run && G.run.trial ? '試穿演練結束' : G.run && G.run.sg ? (won ? '演習通關' : '演習結束') : 'GM 測試場次結束'
    $('#overStats').innerHTML = `<div><span>副本</span><b>${G.dg.name}・${G.df.name}</b></div><div><span>時間</span><b>${fmtTime(G.t)}</b></div><div><span>擊殺</span><b>${G.kills}</b></div><div><span>總傷害</span><b>${G.dmgDealt.toLocaleString()}</b></div><div><span>等級</span><b>${G.p.lvl}</b></div><div><span>變身次數</span><b>${G.tfN | 0}</b></div>` + (G.bd ? bdStats() : '') + sgPanel()
    $('#overLoot').innerHTML = '<div class="hint">' + (G.run && G.run.bd ? (G.bd.full ? '🧪 完整副本演習（新節奏＋新版 BOSS）' : '🧪 BOSS 演習（' + BD_NAME[bdVer(G.bd)] + '）') : G.run && G.run.trial ? `🧪 高強化試穿 +${AWT.e} 的演練場次` : G.run && G.run.sg ? '🧪 v1.11.0 技能隨機成長 Beta 演習' : '這是 GM 的變身測試場次') + '：不計戰利品、金幣、JOB 經驗、通關與任何紀錄。' + (won ? '' : '') + '</div>'
        + (won && G.run && G.run.board && WH.got.length ? '<div class="hint">討伐寶箱演習結果（未發放）：' + WH.got.map(([k, n]) => { const I = ITEMS[k]; return I ? `<span style="color:${RARITY[I.q || 0][1]}">${fgEsc(I.name)}${n > 1 ? ' ×' + n : ''}</span>` : '' }).filter(Boolean).join('、') + '</div>' : '')
    if (G.bd) $('#overLoot').innerHTML += '<div class="hint" style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap"><span style="align-self:center">再打一次：</span>' + (G.bd.full ? '<button class="btn" data-bd="3">完整副本</button>' : '') + '<button class="btn" data-bd="2">新版王戰</button>' + (G.dg.id === 'goblin' ? '<button class="btn" data-bd="1">AI 版</button>' : '') + '<button class="btn" data-bd="0">原版</button></div>'
    G.gold = 0; show('#btnEndless', false); show('#over', true); playBgm('menu')
}
function bdStats() {
    const b = G.bd, S = G.stat || {}, m = b.m || (G.boss && G.boss.m), sec = b.t0 ? Math.max(0, (b.t1 || G.t) - b.t0) : 0
    const n = (m && m.n) || {}
    return (b.full ? `<div><span>終局王登場</span><b>${b.t0 ? fmtTime(b.t0) + '・Lv ' + b.lv0 + '・技能 ' + b.wl0 + '／' + MAXW * SLOTS + ' 級' : '（未登場）'}</b></div><div><span>精英／戰地寶箱</span><b>${S.ek | 0}／${G.chestN | 0}</b></div><div><span>撿到的金幣（不發放）</span><b>${Math.floor(G.gold)}</b></div>` : '')
        + (m && m.v2 && !m.lk ? `<div><span>格擋：打破／繞背／撐完</span><b>${n.gbrk | 0}／${n.flank | 0}／${n.gok | 0}</b></div><div><span>啃肉：打斷／吃完</span><b>${n.choke | 0}／${n.fed | 0}</b></div><div><span>後躍</span><b>${n.leap | 0} 次</b></div>` : '')
        + `<div><span>王戰時間</span><b>${sec.toFixed(1)} 秒${b.t1 ? '' : '（未擊敗）'}</b></div><div><span>被王的招式打中</span><b>${S.slamN | 0} 次・${S.slamD | 0} 傷害</b></div><div><span>喝掉的藥水</span><b>${gkPots()} 瓶</b></div>`
        + (m && m.lk ? `<div><span>巫妖王的個性</span><b>${m.T.name}</b></div><div><span>魂盾：打破／被反噬／退開</span><b>${n.wbrk | 0}／${n.wnova | 0}／${n.wsafe | 0}</b></div><div><span>靈魂汲取：反制／被吸成功</span><b>${n.sback | 0}／${n.sfed | 0}</b></div><div><span>瞬移／佈局連招／失態／獨白</span><b>${n.blink | 0}／${n.combo | 0}／${n.rattle | 0}／${n.mono | 0}</b></div><div><span>巫妖王說話</span><b>${n.say | 0} 句</b></div>` : '')
        + (m && !m.lk ? `<div><span>霸王的個性</span><b>${m.T.name}</b></div><div><span>撞上障礙物／暴怒</span><b>${m.crashN} 次／${m.n.fury | 0} 次</b></div><div><span>霸王說話</span><b>${m.n.say} 句</b></div>` : '')
}
$('#overLoot').addEventListener('click', (e) => { const el = e.target.closest('[data-bd]'); if (el && G && G.run && G.run.bd && state === 'over') bossDrill(+el.dataset.bd, G.dfi, G.dgi) })
// 千里魔鏡的傳奇變身標記只認伺服器的紀錄：平常由全服廣播帶進來（bcShow），沒看到廣播的人在打開魔鏡、而且名單裡有人自稱變身中時才查一次
function awLive() {
    const now = performance.now(); if (AW.busy || AW.off || now - AW.liveT < 8000 || !OLA || !ACCT.user) return
    AW.busy = true; AW.liveT = now
    OLA.rpc('awaken_live', {}).then((r) => { if (r && Array.isArray(r.rows)) { for (const x of r.rows) if (x && typeof x.r === 'string' && FORMS[x.f]) AW.live.set(x.r, { f: x.f, until: now + clamp(+x.left || 0, 0, 900) * 1000 }) } }).catch((e) => { if (noFn(e)) AW.off = true }).finally(() => { AW.busy = false })
}
const awOf = (o) => { const a = o && o.tf && o.rid && AW.live.get(o.rid); return a && a.f === o.tf && performance.now() < a.until ? FORMS[a.f] : null }

// ── 掉落
// RUN：這場戰鬥的掉落紀錄。srv = 由伺服器擲骰（帳號）；id = 伺服器的 run 編號；q = 依序送出的請求；wheel = 轉盤停在第幾格（終局王倒下時決定）
let LOOT_LOCAL = false // 伺服器還沒有 run_* 函式（schema 還沒更新）時改成本機結算
const lootSrv = () => !!OLA && forgeAcct() && ACCT.ready && !ACCT.banned && !LOOT_LOCAL
const noFn = (e) => !!e && (e.status === 404 || e.code === 'PGRST202' || e.code === '42883')
function runBegin() {
    const R = (G.run = { srv: lootSrv(), id: null, sk: '', q: Promise.resolve(), wheel: null, dg: G.dg.id, df: G.dfi })
    const pre = TFS.pre; TFS.pre = null // 帶變身出征：伺服器已經開好這一場並扣了卷軸（startGame → tfEnter）
    if (pre && R.srv && pre.dg === R.dg && pre.df === R.df && pre.run) { R.id = pre.run; R.sk = typeof pre.sk === 'string' && /^[0-9a-f]{64}$/.test(pre.sk) ? pre.sk : ''; R.tf = pre.k; nfBegin(pre.k); awRoll(R) }
    SPEC.viewers.clear(); SPEC.cheers = 0; SPEC.cs.length = 0; SPK.clear() // 新的一場：觀眾要重新取得這一場的觀戰資格
    if (R.srv) R.q = runEnsure(R)
}
function runEnsure(R) {
    if (R.id || !R.srv) return Promise.resolve()
    return OLA.rpc('run_start', { p_dungeon: R.dg, p_diff: R.df, p_cls: G.cls }).then((r) => { if (r && r.ok) { R.id = r.run; R.sk = typeof r.sk === 'string' && /^[0-9a-f]{64}$/.test(r.sk) ? r.sk : ''; if (G && G.run === R) awRoll(R) } else if (r && r.reason === 'locked' && !R.locked) { R.locked = true; acctNote('伺服器還沒有你通關前一個難度（或前一章）的紀錄：這場不會有戰利品，請先通關解鎖', 8000) } else if (r && (r.reason === 'rslock' || r.reason === 'restart') && !R.locked) { R.locked = R.rs = true; acctNote('📢 伺服器即將重啟，已暫停出征：這場不會有戰利品，請等重啟完成後再出發。', 8000) } }).catch((e) => { if (noFn(e)) { LOOT_LOCAL = true; R.srv = false } else console.warn('run_start', e) })
}
function lootDrop(e) {
    const R = G.run; if (!R || R.void) return // void：GM 的變身測試場次，不擲掉落
    const src = e.d.boss ? (e.tier === 2 ? 'lord' : 'king') : e.type, x = e.x, y = e.y, first = src === 'lord' && !R.lordDone
    if (first) R.lordDone = true
    const land = (r) => {
        if (G.run !== R || !r) return
        for (const k of r.items || []) if (ITEMS[k]) { G.loot.push([k, 1]); if (!G.over) { dropAdd({ type: 'gear', k, x: x + rnd(-40, 40), y: y + rnd(-30, 30), t: 0 }); rareSfx(ITEMS[k].q || 0) } }
        const n = r.stones | 0; G.stones += n
        if (!G.over) for (let i = 0; i < n; i++) dropAdd({ type: 'stone', x: x + rnd(-36, 36), y: y + rnd(-30, 30), t: 0 })
        if (r.pot) potDrop(r.pot, x, y)

        if (r.bc) bcSend(r.bc) // 藍色以上：世界廣播
        boardSet(R, r)
    }
    const local = () => { const r = LOOT.rollDrop(R.dg, R.df, src, Math.random, G.cls); if (first) { r.board = LOOT.makeBoard(R.dg, R.df, G.cls); r.wheel = LOOT.rollBoard(r.board) } land(r) }
    if (!R.srv) return local()
    R.q = R.q.then(() => runEnsure(R)).then(() => (R.srv ? (R.id ? OLA.rpc('run_drop', potArg({ p_run: R.id, p_src: src })) : null) : (local(), null)))
        .then((r) => { if (r && r.ok) { land(r); if (r.lg && !R.lg) lgTake() } }).catch((err) => { if (noFn(err)) { LOOT_LOCAL = true; R.srv = false; local() } else console.warn('run_drop', err) })
}
// 討伐寶箱的盤面與結果（伺服器在終局王倒下時產生並擲好；訪客在本機）。盤面一到，開著的寶箱視窗就畫出來
function boardSet(R, r) {
    if (!r || r.wheel == null || R.wheel != null || !Array.isArray(r.board) || !r.board[r.wheel | 0]) return
    R.board = r.board; R.wheel = r.wheel | 0; const c = R.board[R.wheel]; R.prize = [c[0], c[1]]
    if (WH.on && !WH.drawn && G.run === R) whDraw()
}
// 終局王倒下：清場、掉落討伐寶箱、開始 60 秒倒數
const END_SECS = 60
function winStart(e) {
    G.endT = END_SECS; G.eshots.length = 0; G.telegraphs.length = 0; G.tether = null; G.vortex = null; G.fields.length = 0
    for (const o of G.enemies) if (o !== e && o.hp > 0) { o.hp = 0; if (o.d.spr) G.corpses.push({ k: 2, spr: o.d.spr, dir: o.dir, x: o.x, y: o.y, t: 0, scale: o.scale, L: 0.9 }) }
    dropAdd({ type: 'bchest', x: e.x, y: e.y + 10, t: 0 })
    G.mk[1] = 1; if (G.p.hp >= G.p.maxHp * 0.5) G.mk[2] = 1
    G.pending.push({ t: 0.9, fn: () => { G.vac = true } }) // 討伐完成：地上還沒撿的金幣、裝備、強化石全部自動吸過來（之後才掉的也一樣）
    G.clearT = Math.max(1, Math.floor(G.t))
    G.pending.push({ t: 1.6, fn: () => banner('討伐成功！打開討伐寶箱') })
    show('#endbar', true)
}
function endTick(dt) {
    if (!(G.endT > 0)) return
    G.endT -= dt
    const s = Math.max(0, Math.ceil(G.endT)); if (s !== G.endS) { G.endS = s; $('#endTxt').textContent = `副本將在 ${s} 秒後結束` }
    if (G.endT <= 0) endRun()
}
function endRun() {
    if (!G.won || G.over || state !== 'play') return
    G.endT = 0; show('#endbar', false)
    if (!G.wheelDone) return openWheel(true)
    victory()
}
// ── 討伐寶箱：小瑪莉式的外圈跑燈。每場的盤面都不一樣（R.board，終局王倒下時由伺服器產生），獎勵也早就決定好了（R.wheel），這裡只負責演出。
// 每一格下方標示這一格的實際機率，中間列出這個盤面各品質／道具的合計機率。
// 第 1 次免費；第 2 次花金幣（LCFG.respin 次、價格 = 副本的 spin[難度]，伺服器 run_respin 扣款並擲骰），同一個盤面、同樣的機率、各次獨立。
// 第 2 次可以用金幣或鑽石、第 3 次只能用鑽石（v1.0.1，LCFG.dia；伺服器 run_respin 扣款並擲骰）。每次的獎勵都會累積，結算時一起發放。
// WH.k = 目前是第幾次轉動；WH.got = 這一場轉到的獎勵
const WH = { on: false, pos: 0, timer: 0, auto: false, stop: -1, left: 0, done: false, k: 1, tok: 0, got: [] }
const diaOn = () => !!LCFG.dia && (LCFG.dia.on === 'all' || (LCFG.dia.on === 'tester' && isTester()))
const spinMax = () => (G && G.run && G.run.void ? 0 : diaOn() ?Math.max(LCFG.dia.n | 0, LCFG.respin | 0) : LCFG.respin | 0) // 付費轉動的上限（第 1 次免費不算）
// 第 i 次付費轉動（0 = 第 2 次）的價格；0 = 這種付款方式不能用
function spinCost(pay, i) {
    const c = LCFG.dg[G.dg.id]; if (!c) return 0
    if (i == null) i = G.run.spins | 0
    if (pay === 'dia') return diaOn() && c.spind && c.spind[i] ? LOOT.at(c.spind[i], G.dfi) | 0 : 0
    return i < (LCFG.respin | 0) && c.spin ? LOOT.at(c.spin, G.dfi) | 0 : 0
}
const spinLeft = () => Math.max(0, spinMax() - (G.run.spins | 0)) // 還能付費轉動幾次
const canSpin = () => spinLeft() > 0 && (spinCost('gold') > 0 || spinCost('dia') > 0)
const WH_WHY = { gold: '金幣不足。', dia: '鑽石不足。', stale: '存檔正在同步，請再按一次。', limit: '這一場已經不能再轉了。', noboard: '找不到這一場的盤面，請稍後再試。', norun: '這一場已經結算了。', off: '目前不開放這種轉動方式。', banned: '帳號已被停權。', net: '連線中斷，沒有扣款，請再試一次。' }
const WH_N = LOOT.BOARD_N, WH_SIDE = 6
const DIA_IMG = '<img class="dic" src="assets/items/dia.png" alt="鑽石">'
function whCellPos(i) { const s = WH_SIDE - 1; return i <= s ? [i, 0] : i <= 2 * s ? [s, i - s] : i <= 3 * s ? [3 * s - i, s] : [0, 4 * s - i] } // 從左上角順時針
const whPct = (p) => +(+p).toFixed(+p >= 10 ? 1 : 2) + '%'
function openWheel(auto) {
    if (state !== 'play' || G.wheelDone || WH.on) return
    const R = G.run
    state = 'wheel'; Object.assign(WH, { on: true, pos: 0, auto: !!auto, stop: -1, left: -1, done: false, wait: 0, n: 0, drawn: false, k: 1, got: [] })
    const i0 = G.items.findIndex((it) => it.type === 'bchest'); if (i0 >= 0) G.items.splice(i0, 1)
    $('#wheelGrid').innerHTML = `<div class="wmid"><img src="assets/items/bchest.png" alt=""><div class="wt">討伐寶箱</div><div class="wb">${G.df.names.lord}</div><div id="whRes" class="wres">正在產生這一場的獎勵盤面…</div><button id="whBtn" class="btn big" disabled>開啟</button></div>`
    show('#wheel', true)
    tone(392, 0.2, 'triangle', 0.09); tone(523, 0.2, 'triangle', 0.09, 0, 0.15); tone(659, 0.3, 'triangle', 0.09, 0, 0.3)
    // 演習場次（Beta 演習、試穿、GM 測試）不擲掉落，終局王倒下時沒有盤面：在本機產生一份只供演出的盤面與結果，不發放任何東西（voidOver 不結算 G.loot）
    if (!R.board && R.void) { const b = LOOT.makeBoard(R.dg, R.df, G.cls), w = LOOT.rollBoard(b); if (b && b[w]) { R.board = b; R.wheel = w; R.prize = [b[w][0], b[w][1]] } }
    if (R.board) whDraw()
    // 伺服器還沒回覆盤面（連線慢或中斷）：再問一次（伺服器對同一場的終局王只會擲一次，盤面也不會變）
    else if (R.srv) R.q = R.q.then(() => runEnsure(R)).then(() => (R.id ? OLA.rpc('run_drop', potArg({ p_run: R.id, p_src: 'lord' })) : null)).then((r) => { if (r && r.ok) boardSet(R, r) }).catch((e) => console.warn('wheel', e))
    if (auto) WH.n = 1, whStep() // 時間到自動開：盤面到了就直接轉
}
function whDraw() {
    const R = G.run, cells = R.board; if (!WH.on || !cells) return
    WH.drawn = true
    const S = LOOT.boardSum(cells)
    let h = ''
    cells.forEach((c, i) => {
        const [cx, cy] = whCellPos(i), I = ITEMS[c[0]]
        h += `<div class="wc q${I.q || 0}" data-i="${i}" style="grid-column:${cx + 1};grid-row:${cy + 1}" title="${fgEsc(I.name)}${c[1] > 1 ? ' ×' + c[1] : ''}　取得機率 ${whPct(c[2])}"><i class="ico" style="${icoPos(I)}"></i>${c[1] > 1 ? `<b>×${c[1]}</b>` : ''}<em>${whPct(c[2])}</em></div>`
    })
    const sum = S.gear.map((p, q) => (p > 0 ? `<span style="color:${RARITY[q][1]}">${RARITY[q][0].slice(0, 1)}裝 ${whPct(p)}</span>` : '')).filter(Boolean)
    const mis = Object.entries(S.misc).map(([k, p]) => { const [id, n] = k.split('×'); return `<span>${fgEsc(ITEMS[id].name)}${n ? '×' + n : ''} ${whPct(p)}</span>` })
    h += `<div class="wmid"><img src="assets/items/bchest.png" alt=""><div class="wt">討伐寶箱</div><div class="wb">${G.df.names.lord}・${R.void ? '演習盤面（不發放）' : '這一場的盤面'}</div>`
        + `<div class="wodds">${sum.join('')}${mis.join('')}</div>`
        + `<div id="whRes" class="wres">每格下方是每次轉動的取得機率</div><div id="whGot" class="wgot"></div>`
        + `<div class="wbtns"><button id="whBtn" class="btn big">${WH.n ? '轉動中…' : '免費開啟'}</button><button id="whEnd" class="btn big wend hidden">${R.void ? '前往結算' : '領取並結算'}</button></div>`
        + `<div id="whPays" class="wbtns wpays hidden"></div>`
        + `<small id="whNote" class="wfree">${whNote()}</small></div>`
    $('#wheelGrid').innerHTML = h
    const b = $('#whBtn'); b.onclick = whGo; if (WH.n) b.disabled = true
    $('#whEnd').onclick = whEnd
    whLight()
}
// 轉動規則與狀態（盤面下方）：價格、剩餘次數、持有的金幣與鑽石
function whNote() {
    if (G.run && G.run.void) return '演習盤面：在本機產生，只示範免費開啟一次<br>轉到的獎勵不會發放，也不能花金幣或鑽石再轉'
    const max = spinMax() + 1, c2 = spinCost('gold', 0), d2 = spinCost('dia', 0), d3 = spinCost('dia', 1)
    const rule = '第 1 次免費' + (c2 || d2 ? `・第 2 次 ${[c2 ? '◉ ' + c2.toLocaleString() : '', d2 ? DIA_IMG + ' ' + d2 : ''].filter(Boolean).join(' 或 ')}` : '') + (d3 ? `・第 3 次 ${DIA_IMG} ${d3}` : '')
    const left = max - (WH.k - (WH.k === 1 && !WH.n && !WH.done ? 1 : 0))
    return `${rule}<br>同一盤面、機率不變、各次獨立・剩餘 <b>${left}</b> / ${max} 次・持有 ◉ ${(save.gold | 0).toLocaleString()}${diaOn() ? `　${DIA_IMG} ${(save.dia | 0).toLocaleString()}` : ''}`
}
function whLight() { for (const el of document.querySelectorAll('#wheelGrid .wc')) el.classList.toggle('on', +el.dataset.i === WH.pos) }
function whGo() {
    if (!WH.on || WH.n || !G.run.board) return
    const b = $('#whBtn'); b.textContent = '轉動中…'; b.disabled = true; $('#whRes').textContent = '　'
    WH.n = 1; const nt = $('#whNote'); if (nt) nt.innerHTML = whNote(); whStep()
}
function whStep() {
    if (!WH.on) return
    const R = G.run
    if (!WH.drawn) { // 盤面還沒到（自動開啟時）：等一下
        if ((WH.wait += 1) > 260) return whClose(true) // 等不到伺服器（約 15 秒）：先收起來，獎勵在結算時由伺服器補發
        WH.timer = setTimeout(whStep, 60); return
    }
    const tgt = WH.k > 1 ? R.wheelP : R.wheel
    if (WH.stop < 0 && tgt != null && WH.n > 14) { WH.stop = tgt; WH.left = WH_N * 2 + (((WH.stop - WH.pos) % WH_N) + WH_N) % WH_N }
    if (WH.left === 0) return whStopAt()
    WH.pos = (WH.pos + 1) % WH_N; WH.n++; if (WH.left > 0) WH.left--
    whLight(); tone(820 + (WH.pos % 5) * 60, 0.03, 'square', 0.035)
    const d = WH.left < 0 ? 55 : WH.left > 14 ? 55 : 55 + (14 - WH.left) ** 2 * 2.4
    WH.timer = setTimeout(whStep, d)
}
function whStopAt() {
    const R = G.run, c = R.board[WH.stop], I = ITEMS[c[0]], q = I.q || 0
    WH.done = true; G.wheelDone = true
    if (WH.k === 1) { if (!G.prizeIn) { G.prizeIn = 1; G.loot.push([c[0], c[1], 1]) } } // 討伐寶箱獎勵（伺服器那邊在王倒下時就記好了）
    else G.loot.push([c[0], c[1], 2]) // 付費轉動的獎勵（伺服器在 run_respin 時記好了）
    WH.got.push([c[0], c[1]]); const md = document.querySelector('#wheelGrid .wmid'); if (md) md.classList.add('spun')
    for (const e of document.querySelectorAll('#wheelGrid .wc.win')) e.classList.remove('win')
    const el = document.querySelector(`#wheelGrid .wc[data-i="${WH.stop}"]`); if (el) el.classList.add('win')
    $('#whRes').innerHTML = `第 ${WH.k} 次・獲得 <b style="color:${RARITY[q][1]}">${I.name}${c[1] > 1 ? ' ×' + c[1] : ''}</b> <small>（機率 ${whPct(c[2])}）</small>`
    whGotHtml()
    const b = $('#whBtn'); b.disabled = false; b.textContent = canSpin() ? '收下，回到戰場' : '收下'; b.onclick = () => whClose(false)
    show('#whEnd', true)
    whPayBtn()
    const hi = q >= 3
    tone(523, 0.14, 'triangle', 0.1); tone(659, 0.14, 'triangle', 0.1, 0, 0.1); tone(784, 0.14, 'triangle', 0.1, 0, 0.2); tone(1047, hi ? 0.2 : 0.5, 'triangle', 0.1, 0, 0.3)
    if (hi) { tone(1319, 0.2, 'triangle', 0.1, 0, 0.45); tone(1568, 0.7, 'triangle', 0.1, 0, 0.6); sfx('monster-landing', 0.5, 0) }
    if (WH.auto) { const tok = ++WH.tok; setTimeout(() => { if (WH.on && WH.done && WH.tok === tok) whClose(false) }, canSpin() ? 12000 : 2600) } // 時間到自動開：可以再轉時多留一點時間
}
// 這一場轉盤累積的獎勵
function whGotHtml() {
    const el = $('#whGot'); if (!el) return
    el.innerHTML = WH.got.length > 1 ? '累積獎勵　' + WH.got.map(([k, n]) => { const I = ITEMS[k]; return `<span style="color:${RARITY[I.q || 0][1]}">${fgEsc(I.name)}${n > 1 ? '×' + n : ''}</span>` }).join('、') : ''
}
// 「再轉一次」按鈕：還有次數才顯示；第 2 次有金幣與鑽石兩顆，第 3 次只有鑽石。持有不夠時停用
function whPayBtn(busy) {
    const box = $('#whPays'); if (!box) return
    const n = $('#whNote'); if (n) n.innerHTML = whNote()
    const ok = canSpin(); box.classList.toggle('hidden', !ok); if (!ok) { box.innerHTML = ''; return }
    const i = G.run.spins | 0, k = i + 2, g = spinCost('gold', i), dm = spinCost('dia', i)
    let h = ''
    if (g) h += `<button class="btn big wpay" data-pay="gold"${busy || (save.gold | 0) < g ? ' disabled' : ''}><span>${busy === 'gold' ? '扣款中…' : `再轉・◉ ${g.toLocaleString()}`}</span><small>持有 ◉ ${(save.gold | 0).toLocaleString()}</small></button>`
    if (dm) h += `<button class="btn big wpay wdia" data-pay="dia"${busy || (save.dia | 0) < dm ? ' disabled' : ''}><span>${busy === 'dia' ? '扣款中…' : `再轉・${DIA_IMG} ${dm}`}</span><small>持有 ${DIA_IMG} ${(save.dia | 0).toLocaleString()}</small></button>`
    box.innerHTML = `<div class="wpk">第 ${k} 次轉動${g && dm ? '（金幣或鑽石）' : dm ? '（只能用鑽石）' : ''}</div>` + h
    for (const el of box.querySelectorAll('[data-pay]')) el.onclick = () => whPay(el.dataset.pay)
}
async function whPay(pay) {
    const R = G.run
    if (!WH.on || !WH.done || !canSpin() || WH.paying || R.void) return // 演習場次不能付費再轉（不扣真實金幣或鑽石）
    const c = spinCost(pay); if (!c || (save[pay] | 0) < c) return
    WH.paying = true; WH.tok++; whPayBtn(pay); $('#whBtn').disabled = true; $('#whEnd').disabled = true
    let r, err = ''
    if (R.srv) {
        try {
            if (!R.id || !ACCT.ready) r = { ok: false, reason: 'net' }
            else {
                for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) } // 先把待上傳的進度送出
                r = ACCT.dirty ? { ok: false, reason: 'stale' } : await OLA.rpc('run_respin', { p_run: R.id, p_rev: ACCT.rev, p_pay: pay })
            }
        } catch (x) { console.warn('respin', x); r = { ok: false, reason: noFn(x) ? 'off' : 'net' } }
        if (r && r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); R.wheelP = r.wheel | 0; if (r.spins) R.spins = (r.spins | 0) - 1 }
        else { err = WH_WHY[r && r.reason] || WH_WHY.net; if (r && r.reason === 'stale') cloudPush(); if (r && r.reason === 'limit') R.spins = spinMax() }
    } else { save[pay] = (save[pay] | 0) - c; persist(); R.wheelP = LOOT.rollBoard(R.board) } // 訪客：本機扣款、本機擲骰
    WH.paying = false
    if (!WH.on) return
    $('#whEnd').disabled = false
    if (err) { $('#whRes').innerHTML = `<span class="wbad">${err}</span>`; $('#whBtn').disabled = false; whPayBtn(); return }
    R.spins = (R.spins | 0) + 1
    tone(988, 0.08, 'square', 0.05); tone(1319, 0.12, 'square', 0.05, 0, 0.07)
    Object.assign(WH, { k: WH.k + 1, stop: -1, left: -1, done: false, n: 1 })
    const b = $('#whBtn'); b.textContent = '轉動中…'; b.disabled = true; show('#whEnd', false); $('#whPays').classList.add('hidden'); $('#whRes').textContent = '　'
    const n = $('#whNote'); if (n) n.innerHTML = whNote()
    whStep()
}
// 領取並結算：收下這場轉到的所有獎勵，直接結算（結算畫面可以返回城鎮）
function whEnd() {
    if (!WH.on || !WH.done || WH.paying) return
    whClose(false); if (state === 'play' && !G.over) endRun()
}
function whClose(lost) {
    if (!WH.on) return
    clearTimeout(WH.timer); WH.on = false; show('#wheel', false); state = 'play'
    if (lost) { G.wheelDone = true; G.wheelLate = true }
    if (WH.auto || G.endT <= 0) victory()
}

// ── 結算
// 戰利品清單（結算畫面）：[k, n, 是否轉盤獎勵]
function lootHtml(list, note) {
    if (!list.length && !note) return ''
    const sorted = list.slice().sort((a, b) => (b[2] | 0) - (a[2] | 0) || (ITEMS[b[0]].q || 0) - (ITEMS[a[0]].q || 0))
    return `<div class="lootbox"><div class="lt">戰利品${note ? `<small>${note}</small>` : ''}</div><div class="lg">` + sorted.map(([k, n, w]) => { const I = ITEMS[k]; return `<div class="li q${I.q || 0}${w ? ' wh' : ''}" title="${I.name}"><i class="ico" style="${icoPos(I)}"></i>${n > 1 ? `<b>×${n}</b>` : ''}<span style="color:${RARITY[I.q || 0][1]}">${w ? '🎁 ' : ''}${I.name}</span></div>` }).join('') + '</div></div>'
}
// v1.4.6：背包放不下、寄到信箱的戰利品（結算畫面）
function lootMailHtml(items) {
    MAIL.told = false // 回城後再提醒一次信箱
    const m = new Map(); for (const it of items) if (ITEMS[it.k]) m.set(it.k, (m.get(it.k) || 0) + (it.n | 0 || 1))
    return `<div class="lootmail"><b>📮 背包空間不足，部分戰利品已寄至信箱，請於 48 小時內領取。</b><small>逾期未領取的附件將會消失。</small><div class="lmi">`
        + [...m].map(([k, n]) => { const I = ITEMS[k]; return `<span style="color:${RARITY[I.q || 0][1]}">${I.name}${n > 1 ? ' ×' + n : ''}</span>` }).join('') + '</div></div>'
}
const SETTLE = { busy: false }
const PEND_KEY = () => ACCT_KEY(ACCT.user.id) + '-runs'
// 這場的結算資料（伺服器只相信它自己記的掉落；時間、金幣會再檢查一次合理範圍）
function settleArgs(won) { const a = { p_run: G.run.id, p_t: Math.floor(G.t), p_gold: Math.max(0, Math.floor(G.gold)), p_kills: G.kills | 0, p_won: !!won, p_hp50: !!G.mk[2], p_king: !!G.mk[0], p_first: !!G.firstClear, p_end: won ? 'win' : RS.firing ? 'restart' : G.quit ? 'retreat' : 'dead' }; try { const o = sgoOut(); if (o) a.p_sg = o } catch (_) { } return potArg(a) } // p_end：結束方式（2026-12-08 起記錄，營運統計用；不影響結算內容） // p_pots：這場喝掉的治癒藥水（伺服器從背包扣除，最多扣到背包實際有的數量）
// 本機結算（訪客，或伺服器還沒有 run_* 函式）：把戰利品放進背包／暫存箱，放不下的折成金幣
function settleLocal() {
    let sold = 0, boxed = 0
    potTakeLocal(potUsed(), potGot())
    if (G.run && G.run.prize && !G.prizeIn) { G.prizeIn = 1; G.loot.push([G.run.prize[0], G.run.prize[1], 1]) } // 沒來得及開的討伐寶箱：獎勵照給
    const put = (k, n) => { const f0 = bagFree(), b0 = save.box.length; if (!lootStore(k, n)) sold += (LCFG.items[k] && LCFG.items[k].sell | 0) * n + (ITEMS[k].use === 'gold' ? ITEMS[k].v * n : 0); else if (save.box.length > b0) boxed += save.box.length - b0 }
    for (const [k, n] of G.loot) put(k, n)
    if (G.stones) put('stone', G.stones)
    G.lootDone = G.loot.concat(G.stones ? [['stone', G.stones]] : []); G.stones = 0; G.loot = []
    save.gold += sold; if (G.lootDone.length) save.bagNew = true
    return { sold, boxed }
}
async function settleSrv(won, args) {
    for (let k = 0; k < 4; k++) {
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) } // 先把待上傳的進度送出
        if (ACCT.dirty) throw new Error('offline')
        let r
        try { r = await OLA.rpc('run_settle', { ...args, p_rev: ACCT.rev }) } catch (e) { if (!args.p_sg || !noFn(e)) throw e; delete args.p_sg; r = await OLA.rpc('run_settle', { ...args, p_rev: ACCT.rev }) } // 伺服器還不認得 p_sg（營運觀察摘要）：不帶摘要照常結算
        if (r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); if (r.sum && r.sum.bc) bcSend(r.sum.bc); return r }
        if (r.reason === 'done') return r
        if (r.reason !== 'stale') throw Object.assign(new Error(r.reason || 'rejected'), { reason: r.reason })
        ACCT.dirty = true; await fgWait(300) // 雲端比手上新（例如在別的分頁、裝置買賣過）：用手上的版本號送存檔 → 伺服器回傳雲端進度 → 再結算。不能直接採用伺服器的版本號（會把舊背包當成最新的送上去，patch-keep）
    }
    throw new Error('stale')
}
// 結算畫面的獎勵區塊。帳號：等伺服器回覆（期間不能離開）；連不上就排進佇列，下次連線自動補結算
function settle(won) {
    const R = G.run, el = $('#overLoot'); G.over = true; show('#endbar', false)
    if (!R) { el.innerHTML = ''; return }
    const btns = (on) => { $('#btnRetry').disabled = !on; $('#btnMenu').disabled = !on }
    if (!R.srv) {
        const r = settleLocal(); persist()
        el.innerHTML = lootHtml(G.lootDone, (r.boxed ? `背包已滿：${r.boxed} 件放進暫存箱` : '') + (r.sold ? `　放不下的已折成 ◉ ${r.sold}` : ''))
        return
    }
    const known = G.loot.slice(); G.loot = []
    el.innerHTML = lootHtml(known, '☁ 結算中…'); btns(false); SETTLE.busy = true
    const args = settleArgs(won), g = G, ckid = G.ckId
    R.q.then(() => runEnsure(R)).then(() => { if (!R.id) throw R.locked ? Object.assign(new Error('locked'), { reason: 'locked' }) : new Error('offline'); args.p_run = R.id; return settleSrv(won, args) }).then((r) => {
        ckClear(ckid)
        if (won && r.ok && ACCT.firsts) ACCT.firsts.add(R.dg + '@' + R.df) // 伺服器記下了這次通關：下一個難度立刻解鎖
        if (G !== g) return
        const s = r.sum || {}, list = (s.items || []).map((x) => [x[0], x[1] | 0, x[2] | 0]).filter((x) => ITEMS[x[0]])
        g.lootDone = list; jobShow(g, s.job, !!r.ok && !('job' in s)) // 舊版伺服器（結算沒有 job 欄位）：JOB 經驗照舊在本機計算
        el.innerHTML = lootHtml(list, (s.boxed ? `背包已滿：${s.boxed} 件放進暫存箱` : '') + (s.sold ? `　放不下的已折成 ◉ ${s.sold}` : ''))
            + (s.mail && Array.isArray(s.mail.items) && s.mail.items.length ? lootMailHtml(s.mail.items) : '')
            + `<div class="stats"><div><span>帶回的金幣</span><b>◉ +${(s.gold | 0) + (s.clear | 0) + (s.first | 0)}${s.clear ? `（通關 ${s.clear}${s.first ? '・首次 ' + s.first : ''}）` : ''}${s.cut ? '（超出合理範圍的部分未計入）' : ''}</b></div>${s.stones ? `<div><span>強化石</span><b>+${s.stones}</b></div>` : ''}</div>`
        refreshMenu(); Q.emit('settled', s)
    }).catch((e) => {
        console.warn('settle', e)
        if (G !== g) return
        if (noFn(e)) { LOOT_LOCAL = true; R.srv = false; jobGain(); jobShow(g, null); g.loot = known; save.gold += args.p_gold; const r2 = settleLocal(); persist(); el.innerHTML = lootHtml(g.lootDone, r2.sold ? `放不下的已折成 ◉ ${r2.sold}` : ''); return }
        if (R.id && !e.reason) { const q = readJSON(PEND_KEY()) || {}; q.list = (Array.isArray(q.list) ? q.list : []).concat([args]).slice(-8); localStorage.setItem(PEND_KEY(), JSON.stringify(q)) }
        if (e.reason || R.id) ckClear(ckid) // 已排進補結算佇列（或被伺服器拒絕）：檢查點不用再留
        g.jobSet = true; const jb = document.querySelector('#overStats .jobbox'); if (jb && jobOn()) jb.innerHTML = e.reason ? '' : '<div class="jobrow"><span>JOB 經驗</span><b>連線後自動發放</b></div>'
        el.innerHTML = lootHtml(known, e.reason === 'locked' ? (R.rs ? '伺服器重啟前已暫停出征：這場沒有戰利品' : '這個難度在伺服器上還沒解鎖：這場沒有戰利品') : e.reason ? '結算被伺服器拒絕（' + e.reason + '）' : '目前連不上伺服器：戰利品與金幣已保留，連線後會自動發放')
    }).finally(() => { SETTLE.busy = false; if (G === g) btns(true) })
}
// 伺服器結算回來的 JOB 經驗（sum.job = { cls, xp, lv0, lv1 }）顯示在結算畫面
function jobShow(g, j, old) {
    g.jobSet = true; if (old && G === g) { g.jobLocal = true; jobGain() } else if (j && j.cls === g.cls) g.jobXp = j.xp | 0
    const jb = document.querySelector('#overStats .jobbox'); if (jb && G === g) jb.innerHTML = jobRows()
}
// ───────────────────────── 戰鬥檢查點（v1.0.2） ─────────────────────────
// 戰鬥中每 4 秒（以及切到背景、關閉頁面時）把這場的收益記在這台裝置：存活時間、金幣、擊殺、是否已討伐終局王，
// 訪客（本機結算）另外記下已經掉落的戰利品與強化石。閃退、被系統關掉或當機後，下次進城自動補結算：
//   帳號：用伺服器的 run_settle 補結算（伺服器只相信自己記錄的掉落，金幣依實際經過時間設上限；同一場只能結算一次，重送會回 done，不會重複領取）
//   訪客：在本機補發，存檔記下 ckDone = 這場的編號，同一場不會補發第二次
// 另一個分頁還在打同一場（BroadcastChannel 問得到）就不補結算。
const CK_KEY = () => 'oldland-survivors-ck|' + saveKey
const CK = { acc: 0 }
const ckBC = (() => { try { return new BroadcastChannel('oldland-survivors-ck') } catch (_) { return null } })()
if (ckBC) ckBC.onmessage = (e) => { const d = e.data || {}; if (d.q && G && !G.ghost && !G.demo && !G.over && G.ckId === d.q) ckBC.postMessage({ a: d.q }) }
const ckNew = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
function ckSave(force) {
    if (!G || G.ghost || G.demo || !G.ckId || (!force && (G.over || !BATTLE_ST[state]))) return
    const R = G.run || {}, loc = !R.srv
    const ck = { v: 1, id: G.ckId, at: Date.now(), dg: G.dg.id, df: G.dfi, cls: G.cls, t: Math.floor(G.t), gold: Math.max(0, Math.floor(G.gold)), kills: G.kills | 0, jkc: G.jkc, mk: G.mk,
        won: !!G.won && !G.ckSeg, first: !!G.won && !G.ckSeg && !dgRec(G.dg.id, G.dfi).clear, gearOn: !!G.gearOn, enh: !!G.enh, srv: !!R.srv, run: R.id || null,
        loot: loc ? G.loot.slice() : [], prize: loc && R.prize && !G.prizeIn ? R.prize : null, stones: loc ? G.stones | 0 : 0, jobXp: G.jobXp | 0, pots: potUsed(), pgot: potGot() }
    try { localStorage.setItem(CK_KEY(), JSON.stringify(ck)) } catch (_) { }
}
// 結算開始：先記下最後一份檢查點；本機結算的場次同時在存檔標記「已入帳」，結算途中任何一次存檔都帶著這個標記，
// 之後不會再照檢查點補發一次（帳號場次由伺服器保證同一場只結算一次）
function ckEnd() { ckSave(true); if (G && G.ckId && !G.ghost && !G.demo && !(G.run && G.run.srv)) save.ckDone = G.ckId }
function ckTick(dt) { if ((CK.acc += dt) >= 4) { CK.acc = 0; ckSave() } }
function ckClear(id) { try { const c = readJSON(CK_KEY()); if (c && (!id || c.id === id)) localStorage.removeItem(CK_KEY()) } catch (_) { } }
// 有沒有別的分頁正在打這一場
function ckAlive(id) {
    if (!ckBC) return Promise.resolve(false)
    return new Promise((res) => { const h = (e) => { if (e.data && e.data.a === id) { ckBC.removeEventListener('message', h); res(true) } }; ckBC.addEventListener('message', h); ckBC.postMessage({ q: id }); setTimeout(() => { ckBC.removeEventListener('message', h); res(false) }, 500) })
}
function ckRecords(ck) {
    const rec = dgRec(ck.dg, ck.df); rec.best = Math.max(rec.best, ck.t); (ck.mk || []).forEach((v, i) => { if (v) rec.m[i] = 1 })
    save.best = Math.max(save.best, ck.t)
}
// 訪客：照正常結算的規則補發（金幣、戰利品、強化石、JOB 經驗；已討伐終局王的話含通關獎勵）
function ckApplyLocal(ck) {
    ckRecords(ck); potTakeLocal(ck.pots, ck.pgot)
    let gold = ck.gold, stones = ck.stones | 0, sold = 0, n = 0
    const items = (ck.loot || []).slice(); if (ck.prize) items.push([ck.prize[0], ck.prize[1], 1])
    const D = DUNGEONS.find((d) => d.id === ck.dg), F = D && diffsOf(D)[ck.df]
    if (ck.won && F) {
        const rec = dgRec(ck.dg, ck.df), first = !rec.clear, LDg = ck.gearOn && LCFG.dg[ck.dg]
        rec.clear++; rec.m[1] = 1; save.wins++; gold += F.clear + (first ? F.first : 0)
        stones += LDg ? LOOT.at(LDg.sc, ck.df) + (first ? LDg.sf : 0) : ck.enh ? STONE_CLEAR[Math.min(ck.df, STONE_CLEAR.length - 1)] + (first ? STONE_FIRST : 0) : 0
    }
    const put = (k, c) => { if (!ITEMS[k]) return; n += c; if (!lootStore(k, c)) sold += (LCFG.items[k] && LCFG.items[k].sell | 0) * c + (ITEMS[k].use === 'gold' ? ITEMS[k].v * c : 0) }
    for (const [k, c] of items) put(k, c | 0 || 1)
    if (stones) { if (ck.gearOn) put('stone', stones); else if (ck.enh) { const a = Math.min(stones, bagRoom('stone')); if (a) giveItem('stone', a); n += a } }
    if (jobOn() && JT[ck.cls] && ck.jkc) {
        const c = ck.jkc, K = JOB_XP.kill, d = clamp(ck.df | 0, 0, JOB_XP.df.length - 1), dc = clamp(ck.df | 0, 0, JOB_XP.clear.length - 1)
        const tot = Math.floor(((Math.min(c.mob, JOB_XP.cap[d]) * K.mob + c.elite * K.elite + c.king * K.king + c.lord * K.lord) * JOB_XP.df[d] + (ck.won ? JOB_XP.clear[dc] : 0)) * JOB_XP.rate * jobJm(ck.dg))
        const v = tot - (ck.jobXp | 0); if (v > 0) jobAddXp(ck.cls, v)
    }
    save.gold += gold + sold; if (n) save.bagNew = true
    save.ckDone = ck.id; persist()
    return { gold: gold + sold, n }
}
async function ckRecover(srvOk) {
    const k = CK_KEY(), ck = readJSON(k); if (!ck || ck.v !== 1) return
    if ((G && G.ckId === ck.id && !G.over) || await ckAlive(ck.id)) return
    if ((!ck.srv && save.ckDone === ck.id) || (ck.srv && !ck.run)) { localStorage.removeItem(k); return } // 已經補過／伺服器上根本沒有這一場（出征時就離線）
    if (!ck.srv) {
        const r = ckApplyLocal(ck); localStorage.removeItem(k)
        if (r.gold || r.n) acctNote(`🛡 上一場中斷的戰鬥已補結算：◉ +${r.gold.toLocaleString()}${r.n ? `、戰利品 ${r.n} 件` : ''}`, 8000); refreshMenu(); if (state === 'town') renderGear()
        return
    }
    if (!srvOk) return // 帳號還沒和伺服器同步好：下次再補
    ckRecords(ck); persist()
    try {
        const r = await settleSrv(ck.won, { p_run: ck.run, p_t: ck.t, p_gold: ck.gold, p_kills: ck.kills, p_won: ck.won, p_hp50: !!(ck.mk && ck.mk[2]), p_king: !!(ck.mk && ck.mk[0]), p_first: !!ck.first, ...(ck.pots ? { p_pots: ck.pots } : {}), ...(ck.pgot ? { p_pgot: ck.pgot } : {}) })
        localStorage.removeItem(k)
        if (r.ok) { const s2 = r.sum || {}, gg = (s2.gold | 0) + (s2.clear | 0) + (s2.first | 0), ni = (s2.items || []).length; if (gg || ni) acctNote(`🛡 上一場中斷的戰鬥已補結算：◉ +${gg.toLocaleString()}${ni ? `、戰利品 ${ni} 件` : ''}`, 8000); refreshMenu(); if (state === 'town') renderGear() }
    } catch (e) { if (e.reason) localStorage.removeItem(k); else throw e } // 伺服器拒絕（停權等）就放棄；連不上下次再試
}
// 補結算：上次沒送出的結算，以及伺服器上還沒領的戰利品（例如王倒下後直接關掉網頁）
async function runRecover() {
    if (SETTLE.busy || (state !== 'town' && state !== 'menu')) return
    if (!lootSrv()) { SETTLE.busy = true; try { await ckRecover(false) } catch (e) { console.warn('ck recover', e) } finally { SETTLE.busy = false } return }
    SETTLE.busy = true
    try {
        await ckRecover(true)
        const q = readJSON(PEND_KEY()), list = (q && Array.isArray(q.list) && q.list) || []
        let got = 0, mailed = 0
        for (const a of list) { try { const r = await settleSrv(a.p_won, a); if (r.ok) { got += ((r.sum || {}).items || []).length + 1; if (r.sum && r.sum.mail) mailed++ } } catch (e) { if (!e.reason && e.message !== 'stale') throw e } }
        localStorage.removeItem(PEND_KEY())
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
        if (!ACCT.dirty) { const r = await OLA.rpc('run_claim', { p_rev: ACCT.rev }); if (r && r.ok && r.n) { ACCT.rev = r.rev; useSave(saveKey, r.data); putMeta(); got += r.n; mailed += r.mailed | 0 } }
        if (got) { acctNote(mailed ? '🎁 上一場戰鬥的戰利品已發放；背包放不下的已寄至信箱，請於 48 小時內領取。' : '🎁 上一場戰鬥的戰利品已發放到背包。', 9000); refreshMenu(); if (state === 'town') { renderGear(); if (mailed) mailPoll(true) } }
    } catch (e) { if (noFn(e)) LOOT_LOCAL = true; else console.warn('run recover', e) }
    finally { SETTLE.busy = false }
}

// ───────────────────────── level-up ─────────────────────────
function rollChoices() {
    // v1.11.0 技能隨機成長：三張卡都是「技能 × 成長方向 × 品質」。同一招可以出現在不只一張卡上，但成長方向（或品質）一定不同；滿級的技能不會出現
    const c = [], nw = Object.keys(G.weapons).length
    for (const k in WEAPONS) {
        const lv = G.weapons[k] || 0; if (WEAPONS[k].cls !== G.cls || !SG[k] || lv >= MAXW || (!lv && nw >= SLOTS)) continue
        if (G.pool ? !lv && !G.pool.includes(k) : WEAPONS[k].job) continue // 技能樹：只會抽到出征時帶來的技能
        c.push({ k, lv, w: lv ? 1 : (nw < 3 ? 2 : 1.2), n: 0 }) }
    const out = [], taken = new Set()
    for (let pass = 0; pass < 2 && out.length < 3 && c.length; pass++) {
        for (let t = 0; t < 24 && out.length < 3; t++) {
            let tot = 0; for (const x of c) tot += x.w * (x.n ? Math.pow(0.35, x.n) : 1)
            let r = Math.random() * tot, x = c[c.length - 1]
            for (const y of c) { if ((r -= y.w * (y.n ? Math.pow(0.35, y.n) : 1)) < 0) { x = y; break } }
            const card = sgCard(x.k, x.lv, taken, pass === 1); if (card) { out.push(card); x.n++ }
        }
    }
    return out // 空的 = 所有攜帶的技能都滿級：不再出現升級卡（沒有補給、治療、金幣或其他替代卡）
}
let choices = []
// 升級卡片（自己選的時候、觀戰時顯示對方的選項，共用同一個樣子）
function cardInfo(ch) {
    if (ch.kind === 'w') { const d = WEAPONS[ch.k]; return { name: d.name, g: d.g, c: d.c, tag: ch.lv ? `Lv ${ch.lv} → ${ch.lv + 1}` : '新技能', ds: d.desc[0], cls: '' } }
    if (ch.kind === 'heal') return { name: '烤雞大餐', g: '食', c: '#ffb0a0', tag: '補給', ds: '回復 40 生命', cls: '' } // 只有戰地寶箱在 22 種 BUFF 全部拿滿時才會出現（寶箱照舊；升級卡沒有補給卡）
    const d = BUFFS[ch.k]; return { name: d.name, g: d.g, c: d.c, tag: `${BUFF_R[d.r]} BUFF` + (d.max > 1 ? `　${ch.lv ? `第 ${ch.lv} → ${ch.lv + 1} 層` : `最多 ${d.max} 層`}` : ''), ds: buffDs(ch.k, ch.lv + 1), cls: ' buff r' + d.r }
}
// 受上限影響的卡：原始提升／實際生效／溢出未計入（完全沒有效果時只寫一句）
const sgCapHtml = (c) => !c ? '' : c.rows ? `<div class="gcap rows"><b>${c.head}</b>${c.rows.map(([n, v, ok]) => `<span>${n}<i class="${ok ? 'ok' : 'no'}">${v}</i></span>`).join('')}<small>（${c.why}）</small></div>`
    : c.part ? `<div class="gcap part"><b>部分效果已達上限</b><small>（${c.why}）</small></div>` : c.none ? `<div class="gcap"><b>已達上限，本次提升不生效</b><small>（${c.why}）</small></div>`
    : `<div class="gcap"><span>原始提升<i>${c.raw}</i></span><span>實際生效<i class="ok">${c.eff}</i></span><span>溢出未計入<i class="no">${c.over}</i></span><small>（${c.why}）</small></div>`
function cardEl(ch, i) {
    const d = cardInfo(ch), card = document.createElement('div'); card.className = 'card'
    if (ch.kind === 'w' && SGQ[ch.q]) { // 技能成長卡：品質、等級變化、這次成長的名稱與明確數值、質變／變異說明
        const t = sgText(ch), nl = ch.lv + 1
        card.className = 'card sg q' + ch.q + (t.mut ? ' mut' : '')
        card.innerHTML = `<div class="ql">${SGQ[ch.q][0]}</div><div class="chip" style="color:${d.c}">${d.g}</div><div class="txt"><div class="nm">${d.name}</div><div class="tag${ch.lv ? '' : ' new'}">${ch.lv ? `Lv ${ch.lv} → <b>${nl}</b>${nl >= MAXW ? '（滿級）' : ''}` : '新技能　Lv 1'}</div>`
            + `<div class="gt">${t.title}</div><div class="gv">${t.val}</div>${t.sub ? `<div class="gs">${t.sub}</div>` : ''}${sgCapHtml(t.cap)}${ch.lv ? '' : `<div class="ds">${d.ds}</div>`}</div><div class="key">${i + 1}</div>`
        return card
    }
    card.innerHTML = `<div class="chip${d.cls}" style="color:${d.c}">${d.g}</div><div class="txt"><div class="nm">${d.name}</div><div class="tag${ch.lv ? '' : ' new'}">${d.tag}</div><div class="ds">${d.ds}</div>${ch.kind === 'b' ? sgCapHtml(bfCap(ch)) : ''}</div><div class="key">${i + 1}</div>`
    return card
}
function openLevelUp(chest = false) {
    const list = rollChoices()
    if (!list.length) { G.lvlQueue = 0; G.sgMax = 1; return } // 沒有任何技能可以成長：不開畫面，等級照常累積
    state = 'levelup'; choices = list; G.luChest = chest; sgoOffer(list)
    const top = Math.max(...list.map((c) => c.q | 0))
    $('#luTitle').textContent = chest ? '寶箱！' : `升級！ Lv ${G.p.lvl}`
    const el = $('#cards'); el.innerHTML = ''
    choices.forEach((ch, i) => { const card = cardEl(ch, i); card.onclick = () => choose(i); el.appendChild(card) })
    $('#levelup').classList.remove('hidden'); Q.emit('levelup')
    tone(523, 0.12, 'triangle', 0.1); tone(659, 0.12, 'triangle', 0.1, 0, 0.09); tone(784, 0.12, 'triangle', 0.1, 0, 0.18); tone(1047, 0.3, 'triangle', 0.1, 0, 0.27)
    if (top >= 3) { tone(top >= 4 ? 1568 : 1319, 0.5, 'sine', 0.09, 0, 0.3); tone(top >= 4 ? 2093 : 1760, 0.6, 'triangle', 0.06, 0, 0.42); if (top >= 4) tone(2637, 0.7, 'sine', 0.05, 0, 0.54) } // 史詩／傳奇現身：多一段短促的高音（不延長等待）
}
let chooseLock = 0
// 套用一張成長卡（選卡畫面與團本的不暫停選卡共用）
function cardApply(ch) {
    const p = G.p
    if (!ch || ch.kind !== 'w' || !SG[ch.k]) return false
    if (SPEC.on) SPEC.pick = ['w', ch.k, ch.lv, ch.q, ch.li, ch.v]
    G.weapons[ch.k] = Math.min(MAXW, ch.lv + 1); if (!ch.lv) G.cd[ch.k] = 0.2
    sgoPick(ch); sgApply(ch); p.maxHp += SG_HP; p.hp = Math.min(p.maxHp, p.hp + SG_HP)
    calcStats(); updateSlots(); return true
}
function choose(i) {
    if (state !== 'levelup' || !choices[i] || performance.now() < chooseLock) return
    const ch = choices[i], p = G.p
    if (!cardApply(ch)) return
    $('#levelup').classList.add('hidden'); state = 'play'; p.god = Math.max(p.god, 0.6)
    tone(880, 0.15, 'sine', 0.08, 400); if (ch.q >= 3) tone(1320, 0.35, 'triangle', 0.07, 0, 0.08)
}
// 這一場的技能成長面板（暫停、結算、演習結束都用這一個）：每招的等級、每張卡的品質、累積的成長
function sgPanel() {
    const vn = sgVet()
    let h = '<div class="sgp"><div class="sgh">技能成長</div>'
    for (const k in G.weapons) {
        const d = WEAPONS[k]; if (!d) continue
        const lv = G.weapons[k], g = gwOf(k), sm = sgSummary(k)
        h += `<div class="sgr"><div class="chip" style="color:${d.c}">${d.g}<i>${lv}</i></div><div class="sgt"><div class="sgn">${d.name}<em>Lv ${lv}${lv >= MAXW ? '・滿級' : ''}</em><span class="sgd">${g.log.map((x) => `<u class="q${x[1] | 0}${x[0] === 'sig' || x[0] === 'gx' ? ' m' : ''}"></u>`).join('')}</span></div><div class="sgs">${sm.length ? sm.map((s) => (s[0] === '【' ? `<b>${s}</b>` : s)).join('、') : '尚未成長'}</div></div></div>`
    }
    if (vn) h += `<div class="sgv">戰場歷練（已成長 ${vn} 次）：最大生命 +${vn * SG_HP}、生命回復 +${sgNum(vn * SG_REGEN)}／秒、移動速度 +${sgNum(vn * SG_SPD)}%${SG_DMG ? `、技能傷害 +${sgNum(vn * SG_DMG)}%` : ''}</div>`
    return h + '</div>'
}
// 技能樹提示用：這招技能在副本裡可能抽到的成長方向
const sgBrief = (k) => { const S = SG[k]; return S ? S.l.map((L) => L[1]).join('、') + `；史詩質變「${S.sig[0]}」、傳奇變異「${S.gx[0]}」` : '' }
function updateSlots() {
    let h = ''
    for (const k in G.weapons) { const g = gwOf(k); h += `<div class="chip${G.weapons[k] >= MAXW ? ' mx' : ''}${g.gx ? ' gx' : g.sig ? ' sig' : ''}" style="color:${WEAPONS[k].c}">${WEAPONS[k].g}<i>${G.weapons[k]}</i></div>` }
    for (const k in G.buffs) if (G.buffs[k] > 0) h += `<div class="chip buff" style="color:${BUFFS[k].c}" title="${BUFFS[k].name}：${buffDs(k, G.buffs[k])}">${BUFFS[k].g}${BUFFS[k].max > 1 ? `<i>${G.buffs[k]}</i>` : ''}</div>`
    $('#slots').innerHTML = h
}

// ───────────────────────── town lobby（中央村大廳） ─────────────────────────
// 地面是 OLDLAND 中央村的環形小徑圖（1448×1086，放大 1.25 倍）；建築是 OLDLAND 的 central props。
const TW = 1810, TH = 1357
// 千里魔鏡（v1.4.1）：告示板左側的出征情報／觀戰物件。v1.4.6 等比縮成 0.575 倍，可見高度（原圖 148 px → 85 px）和勇者榜告示板（85 px）切齊：
// 兩者的上緣與底部（石座前緣／石腳）落在同一條線上；鏡面發光、夜間照明、互動範圍跟著 MIRROR_S 一起縮
const MIRROR_X = 900, MIRROR_Y = 432, MIRROR_S = 0.575
// w：圖寬（正方形），ax/ay：圖上的落地點（取自 OLDLAND props-central），r：阻擋半徑（0 = 可穿過），fade：玩家走到後面時半透明
const TPROP = {
    fountain: { w: 236, ax: 118, ay: 129, r: 96 }, hall: { w: 274, ax: 137, ay: 174, r: 92, fade: 1 },
    // 招魂祭壇（v1.8.0，取代原本的教堂）：圓形石造台座，腳底點取台座中心，阻擋範圍和台座外牆一致
    shrine: { w: 216, ax: 108, ay: 127, r: 84, fade: 1 },
    windmill: { w: 274, ax: 137, ay: 205, r: 56, fade: 1 }, shop: { w: 210, ax: 105, ay: 138, r: 72, fade: 1 }, house1: { w: 187, ax: 93.5, ay: 127, r: 62, fade: 1 },
    house2: { w: 210, ax: 105, ay: 142, r: 70, fade: 1 }, house3: { w: 210, ax: 105, ay: 142, r: 70, fade: 1 }, stall: { w: 156, ax: 78, ay: 97, r: 46, fade: 1 },
    well: { w: 140, ax: 70, ay: 98, r: 30 }, board: { w: 154, ax: 77, ay: 105, r: 20 }, mirror: { w: 144 * MIRROR_S, h: 176 * MIRROR_S, ax: 72 * MIRROR_S, ay: 152 * MIRROR_S, r: 16 }, arch: { w: 235, ax: 117.5, ay: 150, r: 0 },
    oak1: { w: 168, ax: 84, ay: 144, r: 16, fade: 1 }, oak2: { w: 186, ax: 93, ay: 159, r: 16, fade: 1 }, pine: { w: 224, ax: 112, ay: 214, r: 16, fade: 1 },
    pinegrove: { w: 224, ax: 112, ay: 204, r: 34, fade: 1 }, grove1: { w: 224, ax: 112, ay: 198, r: 34, fade: 1 }, grove2: { w: 281, ax: 140.5, ay: 249, r: 44, fade: 1 },
    blossom: { w: 224, ax: 112, ay: 198, r: 18, fade: 1 },
    // 路燈（日夜循環，Beta）：兩款放在同一張 160×144 的圖（左 80 = 鐵製、右 80 = 木柱吊燈），以 0.8 倍畫；fx/fy 是燈罩中心離腳底的位移，gw/gh 是燈罩玻璃的半寬高
    lampI: { src: 'lamps', sx: 0, sw: 80, sh: 144, w: 64, h: 115.2, ax: 31.2, ay: 104, r: 10, lamp: 0, fx: 0, fy: -80.8, gw: 3, gh: 5 },
    lampW: { src: 'lamps', sx: 80, sw: 80, sh: 144, w: 64, h: 115.2, ax: 29.6, ay: 100.8, r: 10, lamp: 1, fx: 16, fy: -59.2, gw: 3, gh: 4 }
}
const TOWN_OBJ = [
    ['fountain', 950, 592], ['hall', 262, 190], ['shop', 1690, 215], ['board', 1060, 415], ['mirror', MIRROR_X, MIRROR_Y], ['arch', 425, 1215],
    ['shrine', 170, 890], ['windmill', 1590, 540], ['stall', 560, 480], ['well', 1300, 900],
    ['house3', 700, 175], ['house1', 1240, 175],
    ['pine', 480, 110], ['grove1', 930, 120], ['pinegrove', 1460, 130], ['pinegrove', 70, 420], ['oak1', 60, 700], ['grove1', 80, 1200], ['pine', 240, 1310],
    ['pinegrove', 620, 1330], ['oak2', 910, 1300], ['grove2', 1230, 1330], ['pine', 1560, 1330], ['grove1', 1740, 1250], ['blossom', 1750, 1040],
    ['pine', 1770, 700], ['oak1', 1770, 420], ['blossom', 1260, 520], ['blossom', 470, 400], ['oak2', 1060, 1240], ['blossom', 640, 960]
    // 擺攤第二版之後（Beta）：拿掉南邊三棟沒有功能的裝飾房屋（1050,1080／1440,1110／810,1205）與旁邊的一盞路燈，
    // 疏開廣場東側（1380,560）、南草地（900,980）的樹，西草地中央的橡樹（380,620）移到南緣（1060,1240），留出可以擺攤、逛街的草地
].map(([img, x, y]) => ({ k: 3, img, t: TPROP[img], x, y }))
// 路燈（日夜循環）：廣場上方兩盞鐵製路燈，往外的村道路口各一盞木柱吊燈；數量少、照得遠（使用者回饋：路燈太多）
const TOWN_LAMPS = [
    ['lampI', 832, 522], ['lampI', 1068, 522],
    ['lampW', 548, 300], ['lampW', 1450, 280], ['lampW', 250, 660], ['lampW', 1440, 820], ['lampW', 330, 1150]
]
TOWN_LAMPS.forEach(([img, x, y], li) => TOWN_OBJ.push({ k: 3, img, t: TPROP[img], x, y, li }))
const ARCH_POSTS = [[425 - 82, 1215], [425 + 82, 1215]]
// 互動點：走近後按 E／空白鍵／畫面上的按鈕
// 城鎮 NPC（素材：素材包/NPC，8 方向站姿橫排成一張 512×64）。走近會轉身面向玩家並打招呼。
const NPCS = [
    { id: 'hunt', img: 'npcHunt', name: '巴洛克', title: '副本討伐官', x: 1108, y: 706, hi: '有新的討伐委託。敢接嗎，勇者？', act: '⚔ 巴洛克：副本出征', fn: () => openExpedition() },
    { id: 'smith', img: 'npcSmith', name: '葛倫', title: '強化鐵匠', x: 1632, y: 308,
        get hi() { return enhOn() ? '帶裝備和強化石來，我替你再淬一次火！' : '帶金幣來，我替王國的軍備再淬一次火！' },
        get act() { return enhOn() ? '⚒ 葛倫：裝備強化' : '⚒ 葛倫：王國強化' },
        fn: () => { if (enhOn()) return openForge(); renderShop(); refreshMenu(); show('#shop', true) } },
    // 多人團本（Beta）：風車旁的討伐團長。功能開放的玩家才看得到（開關在伺服器 game_config 'raid'）
    { id: 'raid', img: 'npcRaid', name: '葛蕾塔', title: '討伐團長', x: 1500, y: 668, on: () => !!RAID && RAID.show(), lines: () => RAID_SAY, act: '☠ 葛蕾塔：團隊討伐', fn: () => RAID.open() },
    { id: 'guild', img: 'npcGuild', name: '雷恩', title: '公會會長', x: 306, y: 300, hi: '想換一條路走？公會隨時為你敞開。', act: '✦ 雷恩：職業切換', fn: () => openGuild() },
    // 招魂師：招魂祭壇、魂魄、融合、收藏與招魂幡。沿用亡靈術士的怪物圖集（只載入那一隻），功能開放的玩家才看得到
    // v1.8.0：搬到村莊西側的招魂祭壇（原教堂的位置），站在台階右前方
    { id: 'tf', spr: 'cnecro', name: '莫迪恩', title: '招魂師', x: 238, y: 962, s: 0.72, on: () => TFS.on, hi: '聽見了嗎？祭壇那頭，有魂魄在回應你的呼喚……', act: '☯ 莫迪恩：招魂祭壇', fn: () => openTf() },
    { id: 'item', img: 'npcItem', name: '莉娜', title: '道具商人', x: 632, y: 516, hi: '歡迎光臨～啊，貨還在路上啦！', act: '✉ 莉娜：道具商店', fn: () => openStore() },
    // v1.0.3：有待機動畫的 NPC（圖由 tools/npc_sheet.py 排版：列 = 8 方向、欄 = nf 幀；fw／fh 圖格、ax／ay 腳底、s 顯示倍率）。
    // on：這個 NPC 現在看不看得到（測試中的只有測試玩家看得到）；lines：靠近時隨機說一句（say 是這次挑到的）
    { id: 'gshop', img: 'npcShop', name: '班洛', title: '裝備商人', x: 1236, y: 318, fw: 84, fh: 97, ax: 42, ay: 89, nf: 8, s: 0.75, on: () => v103On(), lines: () => GSHOP_SAY.hi, act: '⚖ 班洛：裝備商店', fn: () => openGShop() },
    { id: 'depot', img: 'npcDepot', name: '酷酷虎', title: '倉庫管理員', x: 792, y: 706, // 和巴洛克（1108, 706）以出生點 x = 950 左右對稱
      fw: 72, fh: 79, ax: 36, ay: 75, nf: 8, s: 0.904, on: () => v103On(), lines: () => DEPOT_SAY.hi, act: '▣ 酷酷虎：倉庫', fn: () => openDepot() }
].map((n) => Object.assign(n, { k: 5, r: 72, dir: 0, say: '' }))
const npcOn = (n) => !n.on || n.on()
const npcTop = (n) => (n.spr ? n.s * 98 : n.fw ? n.s * n.ay - 3 : NPC_S * 60) // 頭頂離腳底多高（名字牌的位置）
// 趣味 NPC「強悍哥 文老爸」（測試中，只有測試玩家看得到）：在中央廣場南側的草地上閒晃，停下來時隨機喊一句。沒有互動功能。
// 圖：npc/wen.png，96px 一格；列 = 8 方向（同 dirOf），欄 0–7 站姿、8–15 走路
const WEN_PUBLIC = true
const wenOn = () => WEN_PUBLIC || isTester()
const WEN_LINES = ['文老爸就是這麼強悍NO！', '各位觀眾～來迎聖臨！', '你當我塑膠做的喔？']
const WEN_BOX = [600, 640, 1450, 1000] // 閒晃範圍（x0, y0, x1, y1）：廣場南邊的空地
const WEN = { k: 6, img: 'npcWen', name: '文老爸', title: '強悍哥', x: 860, y: 820, dir: 0, at: 0, walk: false, tx: 0, ty: 0, wait: 1.5, say: '', sayT: 0 }
// 這一點離建築、樹、其他 NPC、互動點夠不夠遠（同玩家碰撞的橢圓距離，多留一點空間）
function wenClear(x, y) {
    const far = (ox, oy, r) => Math.hypot(x - ox, (y - oy) * 1.6) > r
    for (const o of TOWN_OBJ) if (o.t.r && !far(o.x, o.y, o.t.r + 40)) return false
    for (const n of NPCS) if (!far(n.x, n.y, 110)) return false
    return far(1060, 432, 110) && far(425, 1232, 140)
}
function wenPick() {
    for (let i = 0; i < 24; i++) {
        const tx = rnd(WEN_BOX[0], WEN_BOX[2]), ty = rnd(WEN_BOX[1], WEN_BOX[3]), d = Math.hypot(tx - WEN.x, ty - WEN.y)
        if (d < 80 || d > 420) continue
        let ok = true
        for (let s = 1; s <= 10 && ok; s++) ok = wenClear(WEN.x + (tx - WEN.x) * s / 10, WEN.y + (ty - WEN.y) * s / 10)
        if (ok) { WEN.tx = tx; WEN.ty = ty; WEN.walk = true; return }
    }
    WEN.wait = 1 // 這次沒找到路：原地再站一下
}
function updateWen(dt) {
    const w = WEN; w.at += dt; if (w.sayT > 0) w.sayT -= dt
    if (w.walk) {
        const dx = w.tx - w.x, dy = w.ty - w.y, d = Math.hypot(dx, dy), st = 62 * dt
        if (d <= st) {
            w.x = w.tx; w.y = w.ty; w.walk = false; w.at = 0; w.wait = rnd(2.5, 5.5)
            if (Math.random() < 0.6) { w.say = WEN_LINES[(Math.random() * WEN_LINES.length) | 0]; w.sayT = 3.2 }
        } else { w.x += dx / d * st; w.y += dy / d * st; w.dir = dirOf(dx, dy) }
    } else if ((w.wait -= dt) <= 0 && w.sayT <= 0) { wenPick(); w.at = 0 }
}
const POI = [
    { id: 'gate', x: 425, y: 1232, r: 90, lx: 425, ly: 1042, tag: '⚔ 出征之門', act: '⚔ 出征之門：選擇副本', fn: () => openExpedition() },
    { id: 'board', x: 1060, y: 432, r: 70, lx: 1060, ly: 318, tag: '勇者榜', act: '🏆 勇者榜：JOB 排行', fn: () => openBoard() },
    { id: 'mirror', x: MIRROR_X, y: MIRROR_Y + 4, r: 62, lx: MIRROR_X, ly: MIRROR_Y - 100, tag: '千里魔鏡', act: '👁 千里魔鏡：出征情報・觀戰', fn: () => openMirror() },
    ...NPCS
]
const T = { p: { x: 950, y: 750, dir: 0, fa: Math.PI / 2, moving: false, at: 0, say: '', sayT: 0 }, near: null, hudAcc: 0, greeted: false }
const RAID_SAY = ['一個人砍不倒的王，就找夥伴一起砍。', '哥布林王的首級，懸賞還掛著呢。', '湊齊人手再來找我，討伐團不收獨行俠。', '別只顧著揮劍——聽隊友的，看地上的記號。']
const townBusy = () => Q.dlg || (RAID && RAID.busy()) || !$('#depot').classList.contains('hidden') || !$('#gshop').classList.contains('hidden') || !$('#shop').classList.contains('hidden') || !$('#info').classList.contains('hidden') || !$('#job').classList.contains('hidden') || !$('#exped').classList.contains('hidden') || !$('#forge').classList.contains('hidden') || !$('#mail').classList.contains('hidden') || !$('#stall').classList.contains('hidden')
const cleanText = (s, n) => Array.from(String(s == null ? '' : s)).filter((ch) => { const c = ch.codePointAt(0); return c >= 32 && c !== 127 && c !== 8232 && c !== 8233 }).join('').trim().slice(0, n)

// ── 連線：玩家狀態 p/<id> = [x, y, dir, moving, st, name, best, wins, t, cls, sv, dg]（st 0 城鎮／1 戰鬥中；sv 1 = 支援觀戰串流；dg 副本編號）；
//    （之後追加：df 目前難度、top 通關過的最高難度）
//    聊天 c = { i, n, m }；戰報 c = { i, n, e:'run', t, w, d, f }（f = 難度）；觀戰：w/<對象 id> = 觀眾 id（每 2 秒一次），s/<id> = 戰鬥畫面快照（二進位，見 spectate 區段）
const NET = { c: null, id: Math.random().toString(36).slice(2, 10), others: new Map(), acc: 0, last: '', since: 0, flood: new Map() }
function netStart() {
    if (NET.c || !window.OLNet) return
    NET.since = performance.now(); NET.last = ''
    // 本機開發（localhost）用獨立的頻道，測試不會出現在正式服的城鎮裡
    const town = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? 'dev' : 'town1'
    NET.c = window.OLNet.create({ base: 'oldland-survivors/v1/' + town, id: NET.id, subs: ['p/#', 'c', 'rs', 'b', 'k', 'w/' + NET.id], onMsg: netMsg, onStatus: (s) => { if (s === 'online') { NET.since = performance.now(); NET.last = ''; NET.acc = 9 } townHud() } })
}
function netStop() { if (NET.c) { NET.c.close(); NET.c = null } NET.others.clear(); townHud() }
function netMsg(sub, bytes) {
    if (sub === 'k') { stallHint(); return } // 擺攤：有攤位開張／成交／收攤（只是提示，內容以伺服器為準）
    if (sub.startsWith('r/')) { if (RAID) RAID.msg(sub, bytes); return } // 多人團本的房間頻道
    if (sub === 'rs') { rsPoll(); return } // GM 排定／取消了全服重啟：向伺服器再查一次（內容以伺服器為準）
    if (sub.startsWith('s/')) { if (state === 'watch' && sub.slice(2) === WATCH.id) specRecv(bytes); return }
    const txt = tdec.decode(bytes)
    if (sub === 'b') { if (txt.length <= 16) { if (txt[0] === 'L') lgHint(txt.slice(1)); else bcHint(txt) } return } // 世界廣播的提示（只有編號）
    if (sub.startsWith('w/')) { if (sub.slice(2) === NET.id && txt) specIn(txt).catch(() => { }); return } // 觀眾的報到／互動彈幕（要驗證簽名）
    if (sub.startsWith('p/')) {
        const id = sub.slice(2); if (id === NET.id || id.length > 16) return
        if (!txt) { NET.others.delete(id); return }
        let a; try { a = JSON.parse(txt) } catch (_) { return }
        if (!Array.isArray(a) || !isFinite(a[0]) || !isFinite(a[1])) return
        let o = NET.others.get(id)
        const x = clamp(+a[0], 0, TW), y = clamp(+a[1], 0, TH)
        if (!o) {
            if (NET.others.size >= 80) return
            o = { k: 4, id, x, y, at: Math.random() * 3, say: '', sayT: 0 }; NET.others.set(id, o)
        }
        const wasHere = o.name !== undefined
        o.tx = x; o.ty = y; o.dir = (a[2] | 0) & 7; o.moving = !!a[3]; o.st = a[4] ? 1 : 0
        o.name = cleanText(a[5], 20) || '勇者'; o.t = Math.max(0, +a[8] | 0); o.jl = clamp(a[16] | 0, 0, 99); o.vw = clamp(a[17] | 0, 0, 99); o.rid = typeof a[18] === 'string' && /^[0-9a-f-]{36}$/.test(a[18]) ? a[18] : ''; o.cls = CLSK[a[9]] ? a[9] | 0 : 0; o.sv = a[10] === 1 && !!o.rid; o.dg = DUNGEONS[a[11] | 0] ? a[11] | 0 : 0; o.df = dfOf(DUNGEONS[o.dg], a[12]); o.top = clamp(a[13] | 0, 0, 3); o.skin = a[15] === 'royal' ? 'royal' : ''; o.tf = FORMK[(a[19] | 0) - 1] || ''; o.seen = performance.now()
        { const sf = FORMK[(a[20] | 0) - 1]; soulSeen(o, sf && SOUL_ROW[sf] != null && o.st === 0 ? sf : '', typeof a[21] === 'string' && /^[0-9a-f]{16}$/.test(a[21]) ? a[21] : '') }
        { const c = a[22] | 0; awSeen(o, o.st === 0 && /^1[025][0-5]$/.test(String(c)) ? c : 0, typeof a[23] === 'string' && /^[0-9a-f]{16}$/.test(a[23]) ? a[23] : '') }
        fgxSeen(o, a[24], !wasHere) // a[24]：鐵匠鋪強化的頭頂特效代碼
        if (!wasHere && performance.now() - NET.since > 4000 && o.st === 0) chatLine('sys', '', `${o.name} 來到了中央村`)
    } else if (sub === 'c') {
        let m; try { m = JSON.parse(txt) } catch (_) { return }
        if (!m || typeof m !== 'object' || m.i === NET.id) return
        // 每位玩家 10 秒內最多 5 則，擋洗頻
        const now = performance.now(), id = String(m.i).slice(0, 16), f = (NET.flood.get(id) || []).filter((t) => now - t < 10000)
        if (f.length >= 5) return; f.push(now); NET.flood.set(id, f); if (NET.flood.size > 300) NET.flood.clear()
        const name = cleanText(m.n, 20) || '勇者'
        if (m.e === 'run') { const t = fmtTime(Math.max(0, +m.t | 0)), D = DUNGEONS[m.d | 0] || DUNGEONS[0], f = dfOf(D, m.f), dn = D.name + (f ? '・' + diffsOf(D)[f].name : ''); chatLine('sys', '', m.w ? `🏆 ${name} 通關了〈${dn}〉！（${t}）` : `⚔ ${name} 在〈${dn}〉撐了 ${t}`); return }
        const text = cleanText(m.m, 60); if (!text) return
        chatLine('', name, text)
        if (dmHere()) dmPush(name, text, false)
        const o = NET.others.get(id); if (o) { o.say = text; o.sayT = 5.5 }
    }
}
function netTick(dt) {
    if (!NET.c) return
    const now = performance.now()
    for (const [id, o] of NET.others) if (now - o.seen > 9000) NET.others.delete(id)
    if (!NET.c.online || (state !== 'town' && state !== 'create' && state !== 'watch' && state !== 'play' && state !== 'levelup' && state !== 'pause' && state !== 'over' && state !== 'chest' && state !== 'wheel')) return
    NET.acc += dt
    const inTown = state === 'town' || state === 'watch' || state === 'create', p = T.p // 觀戰的人仍算在城鎮裡
    const rid = inTown ? '' : specRid(), jc = clsOf(inTown || !G ? save.cls : G.cls)
    // v1.4.1：舊勇者榜的最佳時間／討伐數（a[6]、a[7]）不再送（固定 0）；a[10] = 允許觀戰且可以觀看；a[16] JOB 等級、a[17] 觀戰人數、a[18] 場次（觀戰用）
    const msg = JSON.stringify([Math.round(p.x), Math.round(p.y), p.dir, p.moving ? 1 : 0, inTown ? 0 : 1, save.name, 0, 0, inTown || !G ? 0 : Math.floor(G.t), Math.max(0, CLSK.indexOf(jc)), rid ? 1 : 0, inTown || !G || isTestDg(G.dg) ? 0 : G.dgi, inTown || !G || isTestDg(G.dg) ? 0 : G.dfi, topDf(), '', mySkin(), jobOn() ? jobRec(jc).lv : 0, rid ? SPEC.viewers.size : 0, rid, !inTown && G && G.tf && rid ? FORMK.indexOf(G.tf.k) + 1 : 0, ...fgxPkt(awPkt(inTown))]) // a[22]、a[23]：高強化光效的代碼與展示憑證（沒有魂魄時 a[20]、a[21] 補 0 與空字串）；a[20]、a[21]：村莊展示的魂魄與展示憑證（舊版用戶端不讀）；a[19]：變身中（魔鏡的標記另外向伺服器核對） // 測試中的副本不對外顯示
    // 有變化時約 8 次／秒，靜止時每 2.5 秒一次心跳
    if ((msg !== NET.last && inTown && NET.acc >= 0.12) || NET.acc >= 2.5) { NET.acc = 0; NET.last = msg; NET.c.pub('p/' + NET.id, msg) }
}
function awPkt(inTown) {
    const sv = inTown && mySoul() && TFS.vt[mySoul()] ? [FORMK.indexOf(mySoul()) + 1, TFS.vt[mySoul()]] : null, aw = inTown && AWT.on && AWT.code && AWT.tok ? [AWT.code, AWT.tok] : null
    return aw ? [...(sv || [0, '']), ...aw] : sv || []
}
function netRunReport(won) { if (NET.c && !isTestDg(G.dg)) NET.c.pub('c', JSON.stringify({ i: NET.id, n: save.name, e: 'run', t: Math.floor(G.t), w: won ? 1 : 0, d: G.dgi, f: G.dfi })) }
window.addEventListener('pagehide', () => { if (NET.c) { NET.c.close(); NET.c = null } })

// ── 聊天
function chatLine(cls, name, text) {
    const log = $('#chatLog'), d = document.createElement('div')
    if (cls) d.className = cls
    if (name) { const b = document.createElement('b'); b.textContent = name; d.appendChild(b) }
    d.appendChild(document.createTextNode(text)); log.appendChild(d); chatAge(d)
    while (log.children.length > 40) log.firstChild.remove()
    log.scrollTop = log.scrollHeight
    if (!$('#bchat').classList.contains('hidden')) bcLogAdd(d) // 戰鬥／觀戰聊天開著（不用 BC：chatLine 可能在 BC 宣告之前就被呼叫）
}
// 聊天紀錄的淡出（v1.13.1）：訊息顯示 14 秒後加上 .old 淡出、之後一直保持隱藏（打開聊天欄才看得到全部）。
//   以前靠 CSS 動畫（chatfade）淡出：城鎮介面重新顯示（觀戰、職業預覽、回城）或聊天欄收起時動畫會從頭重播，
//   已經淡掉的系統訊息就整批重新跳出來（例：點完聊天欄再去開勇者榜）。改成狀態類別後不會重播。
function chatAge(d) { setTimeout(() => d.classList.add('old'), 14000) }
// 戰鬥／觀戰聊天的訊息列（v1.11.1）：世界聊天室同一份紀錄的副本（最近 12 則），不另外收訊息、不另外連線
function bcLogAdd(d) { const l = $('#bcLog'), stick = l.scrollTop + l.clientHeight >= l.scrollHeight - 4; l.appendChild(d.cloneNode(true)); while (l.children.length > 12) l.firstChild.remove(); if (stick) l.scrollTop = l.scrollHeight }
function bcLogFill() { const l = $('#bcLog'); l.innerHTML = ''; for (const d of [...$('#chatLog').children].slice(-6)) l.appendChild(d.cloneNode(true)); l.scrollTop = l.scrollHeight }
let chatT = 0
function sendChat(inp) {
    inp = inp || $('#chatIn'); const text = cleanText(inp.value, 60); if (!text) return false
    const now = performance.now(); if (now - chatT < 700) return false; chatT = now
    inp.value = ''
    chatLine('me', save.name, text); T.p.say = text; T.p.sayT = 5.5
    const sent = !!NET.c && NET.c.pub('c', JSON.stringify({ i: NET.id, n: save.name, m: text }))
    if (!sent) chatLine('warn', '', '（目前離線，其他人看不到這則訊息）')
    if (dmHere()) dmPush(save.name, sent ? text : text + '（離線，未送出）', true)
    return true
}

// ── 世界廣播（v1.4.1）：藍色以上裝備掉落（含小瑪莉）、挑戰 +8 以上強化（成功與失敗）。
//    內容只來自伺服器（world_bc，由掉落／結算／強化的伺服器函式在同一筆交易裡寫入）；中繼頻道 b 只傳「有新廣播，編號 N」的提示，
//    收到提示才向伺服器讀（bc_list，最多每 2 秒一次、合併多個提示）。假的提示讀不到內容，之後 30 秒不理會提示。
//    顯示：畫面上方的廣播列（每則約 4 秒、依序播放、最多排 6 則）＋聊天室的系統訊息；不進戰鬥彈幕。
const WB = { last: 0, want: 0, busy: false, t: -1e9, mute: 0, timer: 0, q: [], on: false, el: null }
function bcHint(id) {
    id = Math.floor(+id); if (!(id > 0) || id <= WB.last || (WB.last && id > WB.last + 500) || performance.now() < WB.mute) return
    WB.want = Math.max(WB.want, id); bcFetch()
}
// 自己的掉落／強化回傳了廣播編號：通知其他人（只送編號）
function bcSend(id) { id = Math.floor(+id); if (!(id > 0)) return; if (NET.c) NET.c.pub('b', String(id)); bcHint(id) }
function bcFetch() {
    if (WB.busy || WB.want <= WB.last || !OLA || !ACCT.user) return
    const wait = WB.t + 2000 - performance.now()
    if (wait > 0) { clearTimeout(WB.timer); WB.timer = setTimeout(bcFetch, wait + Math.random() * 300); return }
    WB.busy = true; WB.t = performance.now()
    const want = WB.want
    OLA.rpc('bc_list', { p_after: WB.last || want - 1 }).then((r) => {
        if (!r || !Array.isArray(r.rows)) throw new Error('bc')
        for (const x of r.rows) if (x && x.id > WB.last) { WB.last = x.id; try { bcShow(x) } catch (e) { console.warn('bc', e) } }
        if ((+r.max || 0) < want) WB.mute = performance.now() + 30000
        WB.last = Math.max(WB.last, Math.min(+r.max || 0, want))
    }).catch(() => { WB.want = WB.last }) // 讀不到就算了（廣播只是顯示用），不重試
        .finally(() => { WB.busy = false; if (WB.want > WB.last) bcFetch() })
}
const BC_SRC = { mob: '擊敗精英怪', king: '擊敗首領', lord: '擊敗終局王', wheel: '從討伐寶箱（小瑪莉）' }
// 一則廣播 → [圖示, 類別, 片段…]（片段：字串，或 [道具名, 顏色]）
function bcParts(x) {
    const d = x.d || {}
    if (x.kind === 'aw') { // 傳奇變身。m = now：受到召喚（立即）；其他（fate 或自然覺醒）：生死絕境。事件來源（GM 指定或自然覺醒）不寫在廣播裡，只在伺服器紀錄
        const F = FORMS[d.f]; if (!F) return null
        const D0 = DUNGEONS.find((g) => g.id === d.dg), who = [cleanText(d.n, 20) || '勇者', '#fff'], at = D0 ? `〈${D0.name}〉` : '遠方'
        return d.m === 'now' ? ['⚡', 'aw', '勇者', who, '於', at, '受到神秘力量的召喚，化身為', [F.name, F.c[0]], '！'] : ['⚡', 'aw', '勇者', who, '於', at, '的生死絕境中，覺醒了', [F.name, F.c[0]], '的力量！']
    }
    const I = ITEMS[d.k]; if (!I) return null
    const q = clamp(d.q | 0, 0, RARITY.length - 1), it = [I.name, RARITY[q][1]], name = cleanText(d.n, 20) || '勇者'
    if (x.kind === 'tf' && q >= 4) return ['☠', 'aw', '傳說降臨！', [name, '#fff'], d.src === 'fuse' ? ' 在魂魄融合中喚醒了 ' : d.src === 'sum' ? ' 在招魂祭壇招來了 ' : ' 於討伐中奪得了 ', it, '！'] // 紅色魂魄：全服傳說廣播
    if (x.kind === 'tf' && d.src === 'fuse') return ['✦', 'drop', name, ' 在招魂師的儀式中融合出了 ', it, '！']
    if (x.kind === 'tf' && d.src === 'sum') return ['✦', 'drop', name, ' 在招魂祭壇招來了 ', it, '！']
    if (x.kind === 'enh') {
        const to = clamp(d.to | 0, 1, 99)
        if (d.ok && to >= 10 && awOn() && I.slot && enhOK(I)) { // 高階強化覺醒：+10／+12／+15 各自的廣播樣式（舊版與尚未開放的站照原本的樣式）
            const W = I.slot === 'weapon' ? AW_W[I.cls] : null, g = I.slot === 'weapon' ? '' : awGroup(awSlot(I.slot))
            if (to >= 15) return ['🌟', 'awk3', '傳奇覺醒！', [name, '#fff'], ' 將 ', it, ' 強化至 +15，覺醒了傳奇之力', W ? '「' + W.lg + '」' : g ? '「' + AW_LG[g].n + '」': '', '！']
            if (to === 12) return ['✦', 'awk2', '二次覺醒！', name, ' 的 ', it, ' 強化至 +12，力量再度共鳴！']
            if (to === 10) return ['✧', 'awk1', '共鳴覺醒！', name, ' 的 ', it, ' 強化至 +10，覺醒了隱藏的力量！']
        }
        if (d.ok) return ['⚒', 'ok', name, ' 將 ', it, ` 強化至 +${to}，成功了！`]
        return ['💥', 'fail', name, ' 挑戰 ', it, ` +${to} 失敗`, d.gone ? '，裝備化為碎片……' : '……']
    }
    const D = DUNGEONS.find((g) => g.id === d.dg), dn = D ? D.name + (d.df ? '・' + (diffsOf(D)[dfOf(D, d.df)] || {}).name : '') : ''
    return ['📢', 'drop', name, dn ? ` 在〈${dn}〉` : ' ', BC_SRC[d.src] || '', '獲得了 ', it, '！']
}
function bcNodes(parts, box) {
    for (const s of parts.slice(2)) {
        if (Array.isArray(s)) { const b = document.createElement('b'); b.className = 'it'; b.style.color = s[1]; b.textContent = '【' + s[0] + '】'; box.appendChild(b) }
        else box.appendChild(document.createTextNode(s))
    }
    return box
}
function bcShow(x) {
    const parts = bcParts(x); if (!parts) return
    if (x.kind === 'aw' && x.d && typeof x.d.r === 'string') { AW.live.set(x.d.r, { f: x.d.f, until: performance.now() + (clamp(x.d.s | 0, 0, 600) + 45) * 1000 }); if (AW.live.size > 60) AW.live.delete(AW.live.keys().next().value); if (MIR.on) MIR.acc = 0 }
    // 聊天室：系統公告（城鎮看得到完整紀錄）
    const log = $('#chatLog'), d = document.createElement('div'); d.className = 'bc ' + parts[1]
    d.appendChild(document.createTextNode(parts[0] + ' ')); bcNodes(parts, d)
    if (x.kind === 'aw') { const b = document.createElement('button'); b.type = 'button'; b.className = 'bcgo'; b.textContent = '👁 到千里魔鏡見證'; b.onclick = () => { if (state === 'town' && !townBusy()) openMirror(); else chatLine('sys', '', '回到中央村，就能從千里魔鏡觀看這場戰鬥。') }; d.appendChild(b) }
    log.appendChild(d); chatAge(d)
    while (log.children.length > 40) log.firstChild.remove()
    log.scrollTop = log.scrollHeight
    // 畫面上方的廣播列（城鎮、戰鬥、觀戰、結算畫面；登入畫面只記進聊天紀錄）
    if (!(state === 'town' || state === 'watch' || state === 'over' || BATTLE_ST[state])) return
    if (WB.q.length >= 6) WB.q.shift()
    WB.q.push(parts); if (!WB.on) bcNext()
}
function bcNext() {
    const el = $('#wbc'), parts = WB.q.shift()
    if (!parts) { WB.on = false; el.className = 'hidden'; el.innerHTML = ''; return }
    WB.on = true; el.innerHTML = ''; el.className = 'show ' + parts[1]
    // 位置：城鎮貼在上方按鈕列下面；戰鬥中放在 HUD（與王的血條）下面，不蓋住王的警示（畫面中央）
    const ref = state === 'town' ? $('#townTop') : !$('#bossbar').classList.contains('hidden') ? $('#bossbar') : $('#hudrow')
    const rb = ref && ref.getBoundingClientRect(); el.style.top = Math.round(rb && rb.bottom > 0 ? rb.bottom + 6 : 48) + 'px'
    const i = document.createElement('i'); i.textContent = parts[0]; el.appendChild(i); bcNodes(parts, el)
    setTimeout(() => { el.classList.remove('show'); setTimeout(bcNext, 350) }, parts[1] === 'aw' || parts[1] === 'awk3' ? 6500 : parts[1] === 'awk2' ? 5000 : 4000)
}

// ── 勇者榜（v1.4.1）：JOB 排行榜。伺服器每小時算一次共用的快照（job_rank_get），開榜時才讀；切換分榜不再連線。
const RK = { tab: 'all', d: null, t: -1e9, busy: false, err: '' }
const RK_TABS = [['all', '全職業'], ...CLSK.map((k) => [k, CLASSES[k].name])]
function openBoard() {
    openInfo('勇者榜', () => { })
    rkRender()
    if (!RK.busy && (!RK.d || performance.now() - RK.t > 60000)) rkFetch()
}
function rkFetch() {
    if (!OLA || !ACCT.user) { RK.err = '登入後才能查看勇者榜。'; return rkRender() }
    RK.busy = true; RK.err = ''
    OLA.rpc('job_rank_get', {}).then((r) => { if (r && r.top) { RK.d = r; RK.t = performance.now() } else RK.err = '勇者榜暫時無法讀取，請稍後再試。' })
        .catch(() => { RK.err = '連線不穩，勇者榜暫時無法讀取。' })
        .finally(() => { RK.busy = false; rkRender() })
}
function rkRender() {
    if ($('#info').classList.contains('hidden') || $('#infoTitle').textContent !== '勇者榜') return
    const body = $('#infoBody'), d = RK.d, tab = RK.tab, esc = fgEsc
    let h = '<div class="rktabs">' + RK_TABS.map(([k, n]) => `<button class="fbtn${k === tab ? ' on' : ''}" data-rk="${k}">${n}</button>`).join('') + '</div>'
    if (!d) h += `<div class="hint">${RK.err || '讀取中…'}</div>`
    else {
        const list = (d.top && d.top[tab]) || []
        h += '<div class="rklist">'
        if (!list.length) h += '<div class="hint">還沒有勇者登上這個榜單。</div>'
        for (const x of list) {
            const C = CLASSES[x.c] || {}
            h += `<div class="rkrow${x.r <= 3 ? ' top' + x.r : ''}"><span class="rkn">${x.r <= 3 ? ['🥇', '🥈', '🥉'][x.r - 1] : x.r}</span><span class="rknm">${esc(cleanText(x.n, 20) || '勇者')}</span><span class="rkc" style="color:${C.c || '#e9dfc6'}">${esc(C.name || '')}</span><b>JOB Lv ${x.lv | 0}</b></div>`
        }
        h += '</div>'
        const me = d.me && d.me[tab]
        h += '<div class="rkme"><span>我的名次</span>' + (d.ex ? '<em>GM／測試帳號不列入排名</em>'
            : me ? `<b>第 ${me.r} 名</b><span style="color:${(CLASSES[me.c] || {}).c || '#e9dfc6'}">${esc((CLASSES[me.c] || {}).name || '')}</span><b>JOB Lv ${me.lv | 0}</b>`
            : `<em>尚未上榜${tab === 'all' ? '' : `（還沒有投入${esc(CLASSES[tab].name)}的 JOB 經驗）`}</em>`) + '</div>'
        const at = d.at ? new Date(+d.at) : null
        h += `<div class="hint rkfoot">依 JOB 等級排序，同等級時累積 JOB 經驗較多者在前，等級與經驗都相同時先達到的勇者在前；全職業榜每位勇者只以自己最高的職業參與。<br>每小時更新一次${at ? `・最後更新 ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : ''}${me && !d.ex ? '・升級後要等下次更新才會反映' : ''}</div>`
    }
    body.innerHTML = h
    for (const b of body.querySelectorAll('[data-rk]')) b.onclick = () => { RK.tab = b.dataset.rk; rkRender() }
}

// ── 千里魔鏡（v1.4.1）：出征情報・觀戰。名單來自大廳的玩家狀態（低頻心跳，不另外連線）；經過時間在本機依心跳推算。
const MIR = { on: false, acc: 0 }
function openMirror() {
    MIR.on = true; MIR.acc = performance.now()
    openInfo('千里魔鏡', () => { }); mirRender(); Q.emit('open:mirror')
}
function mirList() {
    const now = performance.now(), out = []
    for (const o of NET.others.values()) if (o.name !== undefined && o.st && o.sv && o.rid) out.push({ o, t: o.t + Math.min(3, (now - o.seen) / 1000) })
    for (const x of out) x.aw = awOf(x.o)
    if (out.some((x) => x.o.tf && !x.aw)) awLive() // 有人自稱變身中、手上沒有伺服器的紀錄：查一次（8 秒內不重複）
    return out.sort((a, b) => (b.aw ? 1 : 0) - (a.aw ? 1 : 0) || b.t - a.t) // 傳奇變身中的勇者在最前面；其餘越早出征的排越前面（只是出發順序，不是排名）
}
function mirRender() {
    if (!MIR.on || $('#info').classList.contains('hidden') || !$('#infoTitle').textContent.startsWith('千里魔鏡')) { MIR.on = false; return }
    const body = $('#infoBody'), sc = $('#info .box').scrollTop, list = mirList(), esc = fgEsc
    let h = '<div class="hint mirlore">法師公會留在中央村的古老魔鏡。注視鏡面，就能看見正在遠方奮戰的勇者身影。</div>'
    if (!NET.c || !NET.c.online) h += '<div class="mirnone">魔鏡的光芒黯淡……（目前離線，連線後才看得到出征中的勇者）</div>'
    else if (!list.length) h += '<div class="mirnone">鏡面一片平靜……此刻沒有勇者在外征戰。<br><small>出征的勇者會出現在這裡（對方關閉「允許其他玩家觀戰」時不會顯示）。</small></div>'
    for (const { o, t, aw } of list) {
        const C = CLASSES[CLSK[o.cls]] || {}, D = DUNGEONS[o.dg | 0], F = diffsOf(D)[o.df | 0]
        h += `<div class="mirrow${aw ? ' legend' : ''}">${aw ? `<div class="mirtf">⚡ 傳奇變身・${esc(aw.name)}</div>` : ''}<div class="mirl"><b class="mirn">${esc(o.name)}</b><span style="color:${C.c || '#e9dfc6'}">${esc(C.name || '')}</span>${o.jl ? `<span class="mirj">JOB Lv ${o.jl}</span>` : ''}</div>`
            + `<div class="mirl s"><span>${esc(D.name)}${diffsOf(D).length > 1 ? `・<em style="color:${F.c || '#fff'}">${esc(F.name)}</em>` : ''}</span><span>⏱ ${fmtTime(t)}</span><span class="mirv">👁 ${o.vw | 0}</span></div>`
            + `<button class="btn watch" data-w="${esc(o.id)}">👁 觀戰</button></div>`
    }
    body.innerHTML = h; $('#info .box').scrollTop = sc
    for (const b of body.querySelectorAll('[data-w]')) b.onpointerdown = (e) => { e.preventDefault(); const o = NET.others.get(b.dataset.w); if (o) specJoin(o, b) }
}
function mirTick() { const now = performance.now(); if (MIR.on && now - MIR.acc > 1000) { MIR.acc = now; mirRender() } } // 用真實時間：掉幀時也是每秒更新
// 觀戰前向伺服器確認資格、拿觀眾金鑰（場次結束、對方關閉觀戰時拒絕）
const SJ_WHY = { end: '這場戰鬥已經結束了。', off: '對方目前不開放觀戰。', self: '不能觀看自己的戰鬥。', banned: '帳號已被停權。' }
async function specJoin(o, btn) {
    if (WATCH.joining) return
    if (!OLA || !ACCT.user) return acctNote('登入後才能觀戰。', 4000)
    WATCH.joining = true; if (btn) { btn.disabled = true; btn.textContent = '連線中…' }
    let r = null
    try { r = await OLA.rpc('spec_join', { p_run: o.rid }) } catch (e) { console.warn('spec_join', e) }
    WATCH.joining = false
    if (!r || !r.ok) { chatLine('warn', '', SJ_WHY[r && r.reason] || '目前無法觀戰，請稍後再試。'); if (btn) { btn.disabled = false; btn.textContent = '👁 觀戰' } return }
    let key = null
    try { key = await hmacKey(r.k) } catch (e) { console.warn('spec key', e) }
    if (!key) { chatLine('warn', '', '這個瀏覽器不支援觀戰互動。'); return }
    MIR.on = false
    watchStart(o, { u: String(r.u), n: String(r.n), key, rid: o.rid })
}

// ── 觀戰身分驗證（v1.4.1）：觀眾的報到與互動彈幕都用伺服器發的觀眾金鑰簽名（HMAC-SHA256）。
//    被觀看的玩家用 run_start 拿到的場次密鑰自己算出同一把金鑰來驗證：冒用別人的名字、沒有觀戰資格的訊息一律丟掉。
const hexBytes = (h) => new Uint8Array(String(h).match(/../g).map((x) => parseInt(x, 16)))
const bytesHex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('')
const hmacKey = (hex) => crypto.subtle.importKey('raw', hexBytes(hex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
const hmacHex = async (key, msg) => bytesHex(await crypto.subtle.sign('HMAC', key, tenc.encode(msg)))
const sha256Hex = async (s) => bytesHex(await crypto.subtle.digest('SHA-256', tenc.encode(s)))
const SPK = new Map() // 被觀看端：觀眾 → 金鑰（同一場）
async function specVKey(sk, u, n) {
    const id = u + '|' + n; let k = SPK.get(id)
    if (!k) { if (SPK.size > 40) SPK.clear(); k = hmacKey(await sha256Hex(sk + '|' + id)); SPK.set(id, k) }
    return k
}
// 觀眾送來的報到（w）或互動彈幕（c）：{ u 帳號, n 名稱, t 序號, c 種類, i 句子, m 簽名 }
async function specIn(txt) {
    const R = G && !G.ghost && G.run, sk = R && R.sk; if (!sk || !setOf().spec || txt.length > 400) return
    let m; try { m = JSON.parse(txt) } catch (_) { return }
    if (!m || typeof m.u !== 'string' || m.u.length !== 36 || typeof m.n !== 'string' || m.n.length > 20 || !(m.t > 0) || typeof m.m !== 'string' || m.m.length !== 64) return
    const cheer = m.c === 1 || m.c === 2, pool = cheer && CHEER[m.c], i = m.i | 0
    if (cheer && !(i >= 0 && i < pool.length)) return
    const vw = SPEC.viewers.get(m.u)
    if (vw && m.t <= vw.t) return // 舊訊息重送
    if (!vw && SPEC.viewers.size >= 30) return
    let okSig = false
    try { okSig = await crypto.subtle.verify('HMAC', await specVKey(sk, m.u, m.n), hexBytes(m.m), tenc.encode((cheer ? `c|${m.c}|${i}|` : 'w|') + m.t)) } catch (_) { }
    if (!okSig || !G || G.run !== R) return
    const now = performance.now(), v = SPEC.viewers.get(m.u) || { at: 0, t: 0, n: m.n, ct: -1e9 }
    if (m.t <= v.t) return
    if (!SPEC.viewers.has(m.u)) SPEC.ptAt = 0 // 新觀眾：下一個快照就補送藥水數量
    v.at = now; v.t = m.t; v.n = m.n; SPEC.viewers.set(m.u, v)
    if (!cheer) return
    // 互動彈幕：每位觀眾 5 秒一則（伺服器端也就是這裡再擋一次）、這一場最多 300 則
    if (now - v.ct < 4500 || SPEC.cheers >= 300) return
    v.ct = now; SPEC.cheers++
    if (!setOf().cheer) return
    cheerShow(m.c, m.n, i, false)
    if (SPEC.cs.length < 6) SPEC.cs.push([m.c, i, m.n, m.t % 1e6])
}
// 觀眾端：報到（每 2 秒）與發送互動彈幕
let specT = 0
const specSeq = () => (specT = Math.max(specT + 1, Date.now()))
async function specPing(c, i) {
    const W = WATCH; if (!W.key || !NET.c) return 0
    const t = specSeq(), cheer = c === 1 || c === 2
    const m = await hmacHex(W.key, (cheer ? `c|${c}|${i}|` : 'w|') + t)
    if (state !== 'watch' || W.key === null) return 0
    return NET.c.pub('w/' + W.id, JSON.stringify(cheer ? { u: W.u, n: W.n, t, c, i, m } : { u: W.u, n: W.n, t, m })) ? t : 0
}
// ── 觀戰互動彈幕的句子（台灣玩家的口吻；吐槽是朋友間的玩笑，不人身攻擊）
const CHEER = [null,
    ['這波太神啦！', '這走位有料！', '高手就是不一樣！', '王要哭了！', '漂亮的一擊！', '這操作我給滿分！', '勇者威武！', '穩穩穩，教科書等級！', '輸出爆表啦！', '這手速是人類嗎？', '帥到我截圖了！', '奧蘭德之光！', '這波可以上精華！', '怪物：我不玩了啦！'],
    ['這走位母湯喔！', '紅圈是拿來躲的啦！', '藥水商人笑了！', '差點就回城了！', '王都看不下去了！', '這波我看不懂！', '醒醒啊勇者！', '是不是手滑了？', '血條在哭了啦！', '翻滾鍵是裝飾嗎？', '莉娜：藥水補貨中～', '剛剛那下我替你痛', '先喝水再說啦！', '這是在散步嗎？']]
const CHEER_ICO = [null, '👍', '👎']
function cheerShow(c, name, i, me) {
    if (!setOf().cheer || !CHEER[c] || !CHEER[c][i]) return
    const box = $('#danmu'); if (!box || box.querySelectorAll('.cheer').length >= 6) return // 畫面上最多 6 則，多的直接略過
    dmPush(name, CHEER[c][i], me, CHEER_ICO[c] + ' ', 'cheer ' + (c === 1 ? 'up' : 'dn'))
}
const WCD = 5000 // 讚賞／吐槽共用冷卻
async function cheerSend(c) {
    const W = WATCH, now = performance.now()
    if (state !== 'watch' || !W.key || now - W.cd < WCD || W.nc) return
    W.cd = now; cheerBtns()
    const i = (Math.random() * CHEER[c].length) | 0
    const t = await specPing(c, i)
    if (t) { W.mine.push(W.n + '|' + (t % 1e6)); if (W.mine.length > 20) W.mine.shift(); cheerShow(c, W.n, i, true) }
    else chatLine('warn', '', '（連線不穩，這則沒有送出）')
}
function cheerBtns() {
    const W = WATCH, left = Math.max(0, WCD - (performance.now() - W.cd)), off = !W.key || W.nc
    for (const b of document.querySelectorAll('#watchBar [data-cheer]')) {
        b.disabled = off || left > 0
        b.querySelector('small').textContent = W.nc ? '對方關閉了互動' : left > 0 ? Math.ceil(left / 1000) + ' 秒' : ''
    }
}

// ── 戰鬥彈幕（v1.0.1）：副本戰鬥中（以及觀戰時），全服聊天的訊息以橫向彈幕從右往左飄過。
//    聊天訊息一樣記進城鎮的聊天紀錄，回到城鎮就看得到；設定裡可以關掉彈幕（不影響聊天本身）。
const BATTLE_ST = { play: 1, levelup: 1, pause: 1, chest: 1, wheel: 1 }
const dmHere = () => v101On() && setOf().dm && (state === 'watch' || (!!G && !!BATTLE_ST[state]))
const DM = { lanes: [], n: 0 }
// pre／cls：觀戰互動彈幕（v1.4.1）用的圖示與樣式
function dmPush(name, text, me, pre, cls) {
    const box = $('#danmu'); if (!box || box.childElementCount > 40) return
    const el = document.createElement('div'); el.className = 'dm' + (me ? ' me' : '') + (cls ? ' ' + cls : '')
    if (pre) el.appendChild(document.createTextNode(pre))
    const b = document.createElement('b'); b.textContent = name; el.appendChild(b); el.appendChild(document.createTextNode(text))
    box.appendChild(el)
    const W = window.innerWidth, H = window.innerHeight, w = el.offsetWidth, lh = el.offsetHeight + 6
    const top = Math.max(W < 720 ? 156 : 110, H * 0.17), nl = clamp(Math.floor((H * 0.42) / lh), 3, 8), now = performance.now(), sp = clamp(W / 7, 90, 190) // 每秒幾 px：約 7～9 秒飄過畫面
    let li = -1, best = Infinity
    for (let i = 0; i < nl; i++) { const f = DM.lanes[i] || 0; if (f <= now) { li = i; break } if (f < best) { best = f; li = i } }
    DM.lanes[li] = now + ((w + 40) / sp) * 1000
    el.style.top = top + li * lh + 'px'
    const dur = ((W + w) / sp) * 1000
    const a = el.animate([{ transform: `translateX(${W}px)` }, { transform: `translateX(${-w - 10}px)` }], { duration: dur, easing: 'linear' })
    a.onfinish = () => el.remove(); a.oncancel = () => el.remove()
}
function dmClear() { const box = $('#danmu'); if (box) box.innerHTML = ''; DM.lanes.length = 0 }
function dmApply() { if (!dmHere()) dmClear() }

// ── 戰鬥中聊天：打開輸入框時暫停戰鬥（和暫停選單一樣，遊戲時間、倒數、怪物全部停住，不影響排行榜與獎勵），送出或關閉後恢復
const BC = { on: false, paused: false }
const bchatOk = () => v101On() && (state === 'watch' || (!!G && !!BATTLE_ST[state] && !G.over))
function openBattleChat() {
    if (BC.on || !bchatOk()) return
    BC.on = true; BC.paused = false
    if (state === 'play' && !(G && G.raid)) { state = 'pause'; BC.paused = true; for (const k in keys) keys[k] = false; joyStop() }
    $('#bchat .bctag').textContent = BC.paused ? '⏸ 聊天中・戰鬥暫停' : state === 'watch' ? '💬 世界聊天（觀戰繼續）' : '💬 聊天'
    // 觀戰中（v1.11.1）：聊天列放在觀戰列上方、按鈕是「收起」（觀戰不會暫停，也沒有「回到戰鬥」）
    const w = state === 'watch'; $('#bchat').classList.toggle('w', w); $('#bchatX').textContent = w ? '收起' : '回到戰鬥'; $('#bchatX').title = w ? '收起聊天（繼續觀戰）' : '關閉聊天並恢復戰鬥'
    if (w) watchBarH()
    show('#bchat', true); bcLogFill(); const i = $('#bchatIn'); i.value = ''; setTimeout(() => i.focus(), 30)
}
function closeBattleChat() {
    if (!BC.on) return
    BC.on = false; show('#bchat', false); const i = $('#bchatIn'); i.blur()
    if (BC.paused && state === 'pause' && $('#pause').classList.contains('hidden') && !setOpen()) state = 'play'
    BC.paused = false
}
// 送出只送訊息：清空輸入欄、聊天介面和暫停都留著，可以接著打下一句。只有按「回到戰鬥」才關閉聊天、恢復戰鬥（v1.1.1 實測回饋）
function bchatSend() { const i = $('#bchatIn'); if (i.value.trim()) sendChat(i); if (BC.on && document.activeElement !== i) i.focus() }

// ── 設定（v1.0.1）：背景音樂、遊戲音效音量（0～100%，拖曳時即時生效）、是否顯示戰鬥彈幕。自動保存在存檔（訪客本機、帳號雲端）
const SETW = { paused: false }
const setOpen = () => !$('#settings').classList.contains('hidden')
function v101Hud() {
    const on = v101On()
    show('#btnTownSet', on); $('#townTop').classList.toggle('v101', on)
    show('#btnSet', on); show('#btnChat', on && state !== 'watch')
}
// 離開戰鬥／觀戰：收起戰鬥聊天與彈幕（設定視窗也一併關閉）
function v101Leave() { BC.on = false; BC.paused = false; show('#bchat', false); dmClear(); SETW.paused = false; show('#settings', false) }
function openSet() {
    if (!v101On() || setOpen()) return
    SETW.paused = false
    if (state === 'play' && !(G && G.raid)) { state = 'pause'; SETW.paused = true; for (const k in keys) keys[k] = false; joyStop() }
    renderSet(); show('#settings', true)
}
function closeSet() {
    if (!setOpen()) return
    show('#settings', false); persist()
    if (SETW.paused && state === 'pause' && $('#pause').classList.contains('hidden') && !BC.on) state = 'play'
    SETW.paused = false
}
function setPut(k, v) {
    const c = setOf(); c[k] = v; save.set = c; applyVol(); if (k === 'dm') dmApply(); if (k === 'q') qlReset(); if (k === 'fps') perfHud()
    if (k === 'spec' && !v) { SPEC.viewers.clear(); SPEC.on = false; NET.acc = 9 } // 關閉允許觀戰：立刻停止送快照、通知大廳（觀眾那邊會結束觀戰）
    if (k === 'cheer' && !v) for (const e of document.querySelectorAll('#danmu .cheer')) e.remove()
}
function renderSet() {
    const c = setOf(), body = $('#setBody')
    const sl = (k, name) => `<label class="setrow"><span class="sl">${name}</span><span class="sv" data-v="${k}">${c[k]}%</span><input type="range" min="0" max="100" step="1" value="${c[k]}" data-k="${k}" style="--p:${c[k]}%" aria-label="${name}"></label>`
    body.innerHTML = sl('bgm', '🎵 背景音樂音量') + sl('sfx', '🔊 遊戲音效音量')
        + `<label class="setchk"><input type="checkbox" data-k="dm"${c.dm ? ' checked' : ''}><span>顯示戰鬥彈幕<small>戰鬥中其他玩家的聊天訊息會從畫面上飄過；關閉後一樣可以聊天，回到城鎮也看得到完整的聊天紀錄</small></span></label>`
        + `<label class="setchk"><input type="checkbox" data-k="spec"${c.spec ? ' checked' : ''}><span>允許其他玩家觀戰<small>出征時，其他勇者可以從城鎮的千里魔鏡觀看你的戰鬥；關閉後不會出現在出征情報裡，正在看的人也會立刻結束觀戰</small></span></label>`
        + `<label class="setchk"><input type="checkbox" data-k="cheer"${c.cheer ? ' checked' : ''}><span>顯示觀戰互動彈幕<small>觀眾的讚賞 👍 與吐槽 👎 會在你的戰鬥畫面上飄過；關閉後仍可被觀戰，只是不收這些彈幕（觀戰時也不顯示別人的）</small></span></label>`
        + `<div class="setrow setq"><span class="sl">🖥 畫質</span><div class="seg">${[['auto', '自動'], ['high', '高畫質'], ['fast', '流暢']].map(([k, n]) => `<button type="button" class="${c.q === k ? 'on' : ''}" data-q="${k}">${n}</button>`).join('')}</div></div>`
        + `<div class="sethint qhint">${{ auto: '依手機的實際效能自動調整畫面解析度；怪物很多、畫面不順時會先降低解析度，必要時精簡非必要的特效。', high: '永遠使用最高解析度與完整特效（較耗電，較舊的手機在怪物很多時可能會卡頓）。', fast: '降低畫面解析度並精簡非必要的特效（環境粒子、箭雨數量、同時顯示的傷害數字），換取更穩定的流暢度。怪物、攻擊範圍與預警圈不受影響。' }[c.q]}</div>`
        + potSetHtml(c)
        + `<label class="setchk"><input type="checkbox" data-k="fps"${c.fps ? ' checked' : ''}><span>顯示效能資訊<small>在畫面左下角顯示每秒幀數（FPS）與目前的畫質等級</small></span></label>`
        + `<div class="sethint">${save.mute ? '目前是靜音狀態（♪ 按鈕或 M 鍵切換）・' : ''}設定會自動保存${ACCT.user ? '，並跟著帳號同步' : '在這台裝置'}</div>`
        + (acctGuest() ? `<div class="setrow setbind"><span class="sl">👤 訪客帳號</span><span class="sethint">進度保存在伺服器，和 Google 玩家完全相同。綁定 Google 後換手機、清除瀏覽器資料也找得回來${state === 'town' ? '' : '（回到城鎮後可以綁定）'}。</span>${state === 'town' ? '<button class="btn google" data-bind><b>G</b>綁定 Google</button>' : ''}</div>` : '')
        + Q.setHtml()
        + '<button class="btn" data-close>完成</button>'
    potSetBind(body); Q.setBind(body)
    for (const r of body.querySelectorAll('input[type=range][data-k]')) {
        r.oninput = () => { const v = +r.value; r.style.setProperty('--p', v + '%'); body.querySelector(`[data-v="${r.dataset.k}"]`).textContent = v + '%'; setPut(r.dataset.k, v) }
        r.onchange = () => { persist(); if (r.dataset.k === 'sfx') { initAudio(); tone(880, 0.09, 'triangle', 0.12); tone(1320, 0.12, 'triangle', 0.1, 0, 0.07) } }
    }
    for (const k of ['dm', 'spec', 'cheer']) body.querySelector(`[data-k=${k}]`).onchange = (e) => { setPut(k, e.target.checked); persist() }
    body.querySelector('[data-k=fps]').onchange = (e) => { setPut('fps', e.target.checked); persist() }
    for (const b of body.querySelectorAll('[data-q]')) b.onclick = () => { setPut('q', b.dataset.q); persist(); renderSet() }
    body.querySelector('[data-close]').onclick = closeSet
    const bd = body.querySelector('[data-bind]'); if (bd) bd.onclick = () => acctLink(bd)
}

function townHud() {
    const el = $('#townNet'), on = NET.c && NET.c.online
    let n = 1; for (const o of NET.others.values()) if (o.name !== undefined) n++
    el.textContent = on ? `● 在線 ${n} 人` : (NET.c ? '○ 連線中…（可先單人遊玩）' : '○ 離線')
    el.classList.toggle('off', !on)
}
function openInfo(title, build) {
    $('#infoTitle').textContent = title; const body = $('#infoBody'); body.innerHTML = ''; body.classList.remove('hobox'); build(body); show('#btnInfoX', v101On()); show('#info', true)
}
// 怪物頭像：從圖集切出正面站姿（所有難度共用原始圖）
function mobThumb(k, F) {
    const sk = (ET[k] && ET[k].spr) || k, d = SPR[sk], im = d && cellCanvas(d.split ? sk + '_idle' : sk, 0); if (!im) return document.createElement('canvas')
    // 縮成 64×64。u：角色在圖格裡的大小（以 96px 圖格、s = 1 為準）
    const u = (d.cell / 96) * (d.split || d.s < 1 ? 0.8 : 1), sx = d.ax - 32 * u, sy = d.ay - 54 * u, w = 64 * u
    const c = document.createElement('canvas'); c.width = c.height = 64
    c.getContext('2d').drawImage(im, sx, sy, w, w, 0, 0, 64, 64)
    return c
}
function openExpedition() { openExp() } // v1.4.6：舊版清單式討伐委託（openExpOld，會列出怪物倍率）已移除
// ───────────────────────── expedition window（討伐委託：新版） ─────────────────────────
// 和背包／裝備／技能同一套美術（win 外框、slot 格子）。不捲動：上方的章節列切換副本（一頁 EXP_PG 章，◀ ▶ 換頁，←／→ 也可以），
// 中間是該副本 BOSS 的橫幅（地圖地面＋第一隻王與終局王的立繪，依難度換色），下面是難度、最速通關紀錄、掉落物與出征。
const EXP_PG = 5
const EX = { dgi: 0, drop: '' }
const expOpen = () => !$('#exped').classList.contains('hidden')
// 副本戰利品（討伐委託）：只列強化石與這個副本・難度實際拿得到的裝備；金幣、補給、寶箱等戰鬥中的物件不列（它們的掉落不受這裡影響）
// 強化石在這個副本・難度的來源（顯示用）
function stoneSrc(D, dfi) {
    const F = diffsOf(D)[dfi], L = gearOn() && LCFG.dg[D.id], at = LOOT.at, d = Math.min(dfi, 2)
    const se = L ? at(L.se, dfi) : STONE_ELITE[d], sb = L ? at(L.sb, dfi) : STONE_BOSS[d], sc = L ? at(L.sc, dfi) : STONE_CLEAR[d], sf = L ? L.sf : STONE_FIRST
    return [`精英 ${Math.round(se * 100)}% 掉 1 顆`, ...(sb ? [`${F.names.king} ${sb} 顆`, `${F.names.lord} ${sb} 顆`] : []), `通關 ${sc} 顆（首次通關再 +${sf}）`] // v18 起王不掉強化石（sb 0）就不列
}
// 這個副本・難度會掉的裝備（依品質排序）與每件的掉落來源和機率（打倒一次拿到的機率；討伐寶箱 = 轉盤停在這一格的機率）
const pctS = (p) => { const v = p * 100; return +v.toFixed(v >= 1 ? 1 : v >= 0.1 ? 2 : v >= 0.01 ? 3 : 4) + '%' } // 金裝這種萬分之一等級的機率也要看得出來
// 回傳 [裝備, 來源說明（一行一個來源）, 來源代號集合 e=精英 k=王 l=終局王 w=討伐寶箱]；精英逐一列出是哪一種、各自的機率（方便查「想要的裝備去打誰」）
const GSRC = [['', '全部'], ['e', '精英'], ['k', '王'], ['l', '終局王'], ['w', '討伐寶箱']]
function dgGear(D, dfi) {
    const L = LCFG.dg[D.id]; if (!L) return []
    const F = diffsOf(D)[dfi], out = []
    for (const k of L.all) {
        if (!ITEMS[k]) continue
        const o = LOOT.gearOdds(D.id, dfi, k, clsOf(save.cls)); if (!o.length) continue
        const el = o.filter(([s]) => s.startsWith('elite:')), src = [], tag = new Set()
        if (el.length) { tag.add('e'); src.push('精英　' + el.map(([s, p]) => F.names[s.slice(6)] + ' ' + pctS(p)).join('・')) }
        for (const [s, p] of o) {
            if (s === 'king') { tag.add('k'); src.push(`王〈${F.names.king}〉 ${pctS(p)}`) }
            else if (s === 'lord') { tag.add('l'); src.push(`終局王〈${F.names.lord}〉 ${pctS(p)}`) }
            else if (s === 'wheel') { tag.add('w'); src.push(`討伐寶箱 ${pctS(p)}（平均每次）`) }
        }
        out.push([k, src, tag])
    }
    return out.sort((a, b) => (ITEMS[a[0]].q - ITEMS[b[0]].q) || (ITEMS[a[0]].li - ITEMS[b[0]].li))
}
// 各來源在這個難度的品質範圍（例：白～綠）
const qSpan = (dfi, src) => { const r = LOOT.qRange(dfi, src), c = (q) => `<b style="color:${RARITY[q][1]};margin:0">${RARITY[q][0].slice(0, 1)}</b>`; return r[0] == null ? '－' : r[0] === r[1] ? c(r[0]) : c(r[0]) + '～' + c(r[1]) }
const GSRC_INFO = { e: '每隻精英擲一次，掉基礎裝備（白裝只掉你的職業穿得上的）與強化石', k: '第一隻王，掉較稀有的裝備與王專屬裝備（★）', l: '副本最後的王，掉這個副本最高價值的裝備', w: '打倒終局王後轉一次，裝備格只有王與終局王的裝備' }
// 通關秒數回報（submit_clear）：寫進伺服器的 clear_records；資產監控用它檢查異常快速通關，v1.4.6 起討伐委託的競速紀錄也讀它（dg_fast_get，只採計合法紀錄）
function submitClear(D, dfi, secs) {
    if (!OLA || !ACCT.user || !ACCT.ready || ACCT.banned) return
    FAST.t = -1e9 // 下次打開討伐委託時重新讀競速紀錄
    OLA.rpc('submit_clear', { p_dungeon: D.id, p_diff: dfi, p_secs: secs, p_cls: G.cls }).catch((e) => console.warn('submit clear', e))
}
// BOSS 立繪：圖集第一格（待機・正面），難度有換色時和戰鬥中一樣只換膚色
const bossArtCache = new Map()
function bossArt(k, F) {
    const sk = (ET[k] && ET[k].spr) || k, d = SPR[sk], ak = d && (d.split ? sk + '_idle' : sk); if (!ak || !atlOk(ak)) return null
    const key = k; if (bossArtCache.has(key)) return bossArtCache.get(key)
    const im = cellCanvas(ak, 0)
    const c = (() => { const c = document.createElement('canvas'); c.width = c.height = d.cell; c.getContext('2d').drawImage(im, 0, 0, d.cell, d.cell, 0, 0, d.cell, d.cell); return c })()
    // 實際有畫到的範圍（圖格四周是透明的）：橫幅依這個範圍縮放、腳底對齊
    const px = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (px[(y * c.width + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
    const o = { c, d, bb: x1 > x0 ? [x0, y0, x1 + 1, y1 + 1] : [0, 0, c.width, c.height] }; bossArtCache.set(key, o); return o
}
function drawBanner(cv, D, F, shut) {
    const c = cv.getContext('2d'), w = cv.width, h = cv.height, bg = IMG[D.ground]
    c.imageSmoothingEnabled = false; c.fillStyle = '#0c0b10'; c.fillRect(0, 0, w, h)
    if (bg) { const s = Math.max(w / bg.width, h / bg.height) * 1.6, bw = w / s, bh = h / s; c.drawImage(bg, (bg.width - bw) / 2, (bg.height - bh) / 2, bw, bh, 0, 0, w, h) }
    if (F.tint) for (const [op, col, a] of F.tint.ground) { c.globalCompositeOperation = op; c.globalAlpha = a; c.fillStyle = col; c.fillRect(0, 0, w, h) }
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
    let g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#000000e0'); g.addColorStop(0.42, '#00000070'); g.addColorStop(1, '#00000020'); c.fillStyle = g; c.fillRect(0, 0, w, h)
    g = c.createLinearGradient(0, h * 0.55, 0, h); g.addColorStop(0, '#0000'); g.addColorStop(1, '#000a'); c.fillStyle = g; c.fillRect(0, 0, w, h)
    g = c.createRadialGradient(w * 0.7, h * 0.72, 10, w * 0.7, h * 0.72, h * 0.95); g.addColorStop(0, F.c + '55'); g.addColorStop(1, '#0000'); c.fillStyle = g; c.fillRect(0, 0, w, h)
    // 第一隻王在左後方（小），終局王在右前方（大）；兩隻是同一張圖時只畫終局王
    const list = D.king === D.lord ? [[D.lord, 0.72, 1]] : [[D.king, 0.56, 0.78], [D.lord, 0.79, 1]]
    for (const [k, fx, sz] of list) {
        const A = bossArt(k, F); if (!A) continue
        const { c: im, bb } = A, bw = bb[2] - bb[0], bh = bb[3] - bb[1], sc = Math.min((h * 0.84 * sz) / bh, (w * 0.4 * sz) / bw), x = w * fx, y = h * (sz < 1 ? 0.88 : 0.97)
        c.fillStyle = '#0009'; c.beginPath(); c.ellipse(x, y - 2, bw * sc * 0.42, 7 * sc, 0, 0, TAU); c.fill()
        if (shut) { c.filter = 'brightness(0)'; c.globalAlpha = 0.85 }
        c.drawImage(im, bb[0], bb[1], bw, bh, x - (bw * sc) / 2, y - bh * sc, bw * sc, bh * sc)
        c.filter = 'none'; c.globalAlpha = 1
    }
}
function openExp(dgi) {
    if (state !== 'town') return
    EX.dgi = clamp(dgi == null ? save.dgSel | 0 : dgi, 0, DUNGEONS.length - 1); EX.drop = ''
    initAudio(); hideTip(); show('#exped', true); fastLoad(); renderExp(); layoutExp(); Q.emit('open:exp')
}
// 副本競速紀錄（v1.4.6）：伺服器的 dg_fast_get（既有的合法通關紀錄，見 supabase/schema.sql）。打開討伐委託時才讀，5 分鐘內重開沿用；
// 讀不到（離線、伺服器還沒更新）就顯示「暫時無法讀取」，不影響出征。戰鬥中不會讀。
const FAST = { d: null, t: -1e9, busy: false, err: false }
function fastLoad() {
    if (FAST.busy || performance.now() - FAST.t < 300000 || !OLA || !ACCT.user) { if (!OLA || !ACCT.user) FAST.err = true; return }
    FAST.busy = true
    OLA.rpc('dg_fast_get', {}).then((r) => { if (r && r.top) { FAST.d = r; FAST.err = false; FAST.t = performance.now() } else FAST.err = true })
        .catch(() => { FAST.err = true; FAST.t = performance.now() - 240000 }) // 失敗：1 分鐘後再試
        .finally(() => { FAST.busy = false; if (expOpen()) renderExp() })
}
function closeExp() { show('#exped', false); show('#tip', false) }
function layoutExp() {
    if (!expOpen()) return
    const w = $('#expWin'), port = W < 600 && H > W
    w.classList.toggle('port', port); w.classList.toggle('flat', !port && H < 560); w.style.zoom = 1
    const z = clamp(Math.min((W - 8) / w.offsetWidth, (H - 10) / w.offsetHeight), 0.5, 1.3)
    w.style.zoom = z.toFixed(3)
}
window.addEventListener('resize', layoutExp)
function expPick(i) {
    if (i < 0 || i >= DUNGEONS.length || i === EX.dgi) return
    EX.dgi = i; EX.drop = ''; save.dgSel = i; persist(); tone(620 + i * 40, 0.07, 'triangle', 0.05); renderExp()
}
function renderExp() {
    const i = EX.dgi, D = DUNGEONS[i], diffs = diffsOf(D), dfi = D.open ? dfOf(D, save.dfSel) : 0, F = diffs[dfi]
    const rec = dgRec(D.id, dfi), unl = dgUnlocked(i), dfUnl = dfUnlocked(i, dfi), can = unl && D.open && dfUnl, shut = !D.open
    if (D.set && !setDone[D.set] && D.open) loadSet(D.set).then(() => { if (expOpen() && EX.dgi === i) renderExp() })
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
    // 章節列
    const pg = Math.floor(i / EXP_PG), np = Math.ceil(DUNGEONS.length / EXP_PG)
    let h = `<div class="xchap"><button class="xnav" data-nav="-1"${i > 0 ? '' : ' disabled'}>◀</button><div class="xslots">`
    for (let j = pg * EXP_PG; j < Math.min(DUNGEONS.length, (pg + 1) * EXP_PG); j++) {
        const Dj = DUNGEONS[j], ok = dgUnlocked(j) && Dj.open, done = dgRec(Dj.id).clear > 0
        h += `<button class="xs${j === i ? ' on' : ''}${ok ? '' : ' lock'}" data-dg="${j}" title="${esc(Dj.chap + '　' + Dj.name)}"><span><canvas width="64" height="64" data-th="${j}"></canvas>${ok ? '' : '<i>' + (dgUnlocked(j) ? '？' : '🔒') + '</i>'}${done ? '<b>✔</b>' : ''}</span><u>${esc(Dj.chap.split('・')[0])}</u></button>`
    }
    h += `</div><button class="xnav" data-nav="1"${i < DUNGEONS.length - 1 ? '' : ' disabled'}>▶</button></div>`
    if (np > 1) h += `<div class="xpg">${pg + 1} / ${np}</div>`
    // 橫幅
    const N = D.open ? F.names : {}, st = (D.test && D.open ? '🧪 測試中・' : '') + (rec.clear ? '已通關' : can ? '可出征' : unl && !D.open ? '即將開放' : '未解鎖')
    h += `<div class="xban" style="--dc:${D.open ? F.c : '#8a6a2a'}"><canvas width="512" height="176"></canvas><div class="xbt"><small>${esc(D.chap)}</small><b>${esc(D.name)}</b>`
        + (D.open ? `<em>${esc(F.name + '・' + F.theme)}</em>` : '') + `</div><span class="xst${rec.clear ? ' ok' : ''}">${st}</span>`
        + `<div class="xboss">${D.open ? (D.king === D.lord ? '' : `<span>${fmtTime(KING_T / paceK(D))}　${esc(N.king)}</span>`) + `<span>${D.king === D.lord ? fmtTime(KING_T / paceK(D)) + ' ' + esc(N.king) + '・' + fmtTime(LORD_T / paceK(D)) + ' ' : fmtTime(LORD_T / paceK(D)) + '　'}${esc(N.lord)}</span>` : '<span>？？？</span>'}</div></div>`
    // 背景介紹（這個難度的故事）
    if (D.open && F.lore) h += `<div class="xlore">${esc(F.lore)}</div>`
    // 難度（v1.4.6）：每個難度一張大按鈕，直接看得到裝備品質、首次通關與鎖定狀態；不再顯示怪物倍率等內部數值
    if (D.open && diffs.length > 1) {
        h += '<div class="xdf">'
        diffs.forEach((f, j) => {
            const ok = dfUnlocked(i, j), qr = LOOT.qRange(j), dn = dgRec(D.id, j).clear
            h += `<button class="xd${j === dfi ? ' on' : ''}${ok ? '' : ' lock'}" data-df="${j}" style="--c:${f.c}"><b>${ok ? '' : '🔒 '}${esc(f.name)}</b>`
                + (gearOn() && qr[0] != null ? `<small>裝備 ${qSpan(j, '')}</small>` : '') + `<i>${dn ? '✔ 已通關' : ok ? '未通關' : '未解鎖'}</i></button>`
        })
        h += '</div>'
    }
    // 競速紀錄（v1.4.6）：這個副本・難度的全服最快與自己的最快（各副本・難度獨立）；首次通關獎勵
    if (D.open) {
        const fk = D.id + '@' + dfi, top = FAST.d && FAST.d.top && FAST.d.top[fk], p2 = pace2(D), mine = (p2 ? rec.f2 : rec.fast) || (FAST.d && FAST.d.me && FAST.d.me[fk]) || 0, old = p2 && rec.fast ? `<small style="opacity:.6;margin-left:6px" title="v1.12.0 以前（06:00 終局王）的個人紀錄，保留作為紀念">舊制 ${fmtTime(rec.fast)}</small>` : ''
        h += '<div class="xrun">'
            + `<div class="xr top"><span>🏆 全服最速</span>${top ? `<em>${fmtTime(top.s)}</em><b style="color:${(CLASSES[top.c] || {}).c || '#e3d6b4'}">${esc(top.n)}</b>` : `<em class="no">--:--</em><b class="no">${FAST.err ? '暫時無法讀取' : FAST.d ? '尚無人通關' : '讀取中…'}</b>`}</div>`
            + `<div class="xr"><span>我的最速</span><em>${mine ? fmtTime(mine) : '--:--'}${old}</em><b class="no">通關 ${rec.clear} 次</b></div>`
            + `<div class="xr${rec.clear ? ' ok' : ''}"><span>首次通關</span>${rec.clear ? '<em class="ok">✔ 已達成</em>' : `<em>◉ +${F.first}</em>`}<b class="no">通關獎勵 ◉ ${F.clear}</b></div></div>`
        h += '<div class="xinfo">'
        // 副本戰利品：強化石＋這個難度拿得到的裝備（品質由低到高）。滑鼠移上去看詳細（expTip），觸控點一下在下方顯示
        // 來源切換（全部／精英／王／終局王／討伐寶箱）：只列出那個來源會掉的裝備；★ = 王專屬（精英不會掉）
        const sc = gearOn() ? EX.src || '' : '', gall = gearOn() ? dgGear(D, dfi) : [], gl = sc ? gall.filter((g) => g[2].has(sc)) : gall, stOn = enhOn() && (sc === '' || sc === 'e' || sc === 'k' || sc === 'l')
        h += '<div class="xdrop"><div class="jl-t"><b>副本戰利品</b></div>'
        if (gall.length) h += '<div class="xsrc">' + GSRC.map(([c, n]) => `<button class="fbtn${sc === c ? ' on' : ''}" data-src="${c}">${n}</button>`).join('') + '</div>'
        h += '<div class="xgear">'
        if (stOn) h += `<button class="q1${EX.drop === 'stone' ? ' sel' : ''}" data-drop="stone" data-tip="stone"><i class="ico" style="${icoPos(16)}"></i></button>`
        h += gl.map(([k]) => `<button class="q${ITEMS[k].q}${EX.drop === 'i:' + k ? ' sel' : ''}${LOOT.bossOnly(D.id, k) ? ' bo' : ''}" data-drop="i:${k}" data-tip="${k}"><i class="ico" style="${icoPos(ITEMS[k])}"></i></button>`).join('')
        if (!gall.length) h += '<span class="xnone">裝備掉落即將開放</span>'
        else if (!gl.length) h += '<span class="xnone">這個難度沒有</span>'
        const gi = EX.drop.startsWith('i:') && gall.find(([k]) => 'i:' + k === EX.drop)
        if (gi) { const I = ITEMS[gi[0]], st = itemParts({ k: gi[0] }); h += `</div><div class="xdd"><b style="color:${RARITY[I.q][1]}">${esc(I.name)}</b>${LOOT.bossOnly(D.id, gi[0]) ? '<em class="xbo">★王專屬</em>' : ''}${SLOT_NAME[I.slot]}${I.cls ? '・' + CLASSES[I.cls].name : ''}　${esc(stLines(st.b).concat(stLines(st.x)).join('、'))}${I.fx ? '　✦' + esc(GFX[I.fx][0] + '：' + GFX[I.fx][1]) : ''}${gi[1].map((x) => '<br>' + esc(x)).join('')}</div></div></div>` }
        else if (EX.drop === 'stone' && stOn) h += `</div><div class="xdd"><b>強化石</b>${esc(stoneSrc(D, dfi).join('、'))}</div></div></div>`
        else if (sc) h += `</div><div class="xdd"><b>${GSRC.find((x) => x[0] === sc)[1]}${sc === 'k' ? '〈' + esc(F.names.king) + '〉' : sc === 'l' ? '〈' + esc(F.names.lord) + '〉' : ''}</b>品質 ${qSpan(dfi, sc === 'e' ? 'elite' : sc === 'k' ? 'king' : 'lord')}<br>${GSRC_INFO[sc]}</div></div></div>`
        else h += `</div><div class="xdd">` + (gall.length ? `<b>裝備品質</b>精英 ${qSpan(dfi, 'elite')}・王 ${qSpan(dfi, 'king')}・終局王 ${qSpan(dfi, 'lord')}<br><small>點上方來源或裝備看掉落</small>` : '') + '</div></div></div>'
    } else h += `<div class="xinfo soon">${esc(D.lore || '副本籌備中，敬請期待')}</div>`
    // BOSS 演習（Beta、測試玩家）：直接從終局王開打，AI 版與原版對照；個性可以指定；「判斷」＝血條下顯示 AI 的情緒與這一步的理由
    const bdB = (v, t, tip) => `<button class="btn" data-bd="${v}" style="padding:1px 6px;font-size:12px;white-space:nowrap;width:auto;min-width:0;flex:0 0 auto" title="${tip}">${t}</button>`
    const bdGob = D.id === 'goblin', bdTs = bdGob ? [['', '個性'], ['hot', '暴躁'], ['sly', '狡猾'], ['proud', '傲慢']] : [['', '個性'], ['cold', '冷酷'], ['cruel', '嗜虐'], ['wary', '多疑']]
    const bdH = bdOn() && BD_DG[D.id] && can ? `<div class="bdx" style="display:flex;align-items:center;justify-content:flex-end;gap:4px;margin:-2px 0 2px;font-size:11px;color:#a99f88;white-space:nowrap" title="Beta 演習（${esc(F.name)}）：不計戰利品、金幣、JOB 經驗、通關與任何紀錄。">🧪演習<span title="目前載入的版本（快取編號）。不是最新的編號＝瀏覽器還在用舊版，請重新整理">v${CLIENT_V}</span>`
        + bdB(3, '完整副本', '完整副本演習（新節奏）：從進場打起，2:30 小王、5:00 終局王（新版 BOSS）。戰場經驗與精英機率依新節奏調整。') + '<span>｜王戰</span>'
        + bdB(2, '新版', '直接從終局王開打（戰場等級 Lv ' + BD.lv[Math.min(dfi, 2)] + '，技能自動隨機成長）。' + (bdGob ? '新版霸王：AI＋自主生存（格擋反擊、後躍、啃肉回血），生命較高' : '新版巫妖王：自主佈局（預判、骨牢、截退路、瘴氣＋漩渦連招）＋自主生存（魂盾反噬、靈魂汲取、陷阱瞬移）')) + (bdGob ? bdB(1, 'AI', 'AI 版：自主進攻，生命與原版相同') : '') + bdB(0, '原版', '原版：固定的招式流程')
        + `<select data-bdt title="BOSS 的個性（原版以外）" style="font-size:11px;max-width:60px">${bdTs.map(([k, n]) => `<option value="${k}"${BD.temper === k ? ' selected' : ''}>${n}</option>`).join('')}</select><label title="在血條下顯示 AI 的情緒與這一步的理由"><input type="checkbox" data-bdd${BD.dbg ? ' checked' : ''}>判斷</label></div>` : ''
    // 出征技能（技能樹開放時）
    if (jobOn()) {
        const cls = clsOf(save.cls), r = jobRec(cls)
        h += `<div class="xjob"><span class="t"><b style="color:${CLASSES[cls].c}">${CLASSES[cls].name}</b> JOB ${r.lv}</span><span class="ch">`
        for (const k of [CLASSES[cls].start, ...r.load]) h += `<i style="color:${WEAPONS[k].c}" title="${WEAPONS[k].name}">${WEAPONS[k].g}</i>`
        h += '</span><button class="btn" data-job="1">調整技能</button></div>' + bdH
    }
    else if (bdH) h += bdH
    // 條件與出征
    let req = ''
    if (!unl && D.need) req = `解鎖條件：通關〈${esc(DUNGEONS.find((x) => x.id === D.need).name)}〉`
    else if (D.open && !dfUnl) req = `解鎖條件：以「${esc(diffs[dfi - 1].name)}」難度通關〈${esc(D.name)}〉` + (srvLock() && dgRec(D.id, dfi - 1).clear > 0 ? '<br><small>帳號的通關以伺服器紀錄為準：請用這個帳號再通關一次</small>' : '')
    if (TFS.on && can && !isTestDg(D)) { // 魂魄入體：選一個已收服的魂魄，出征時消耗 1 張招魂幡
        const un = Object.keys(TFC.forms).filter((k) => TFS.un.has(k)), pk = tfPickGet(), cur = un.includes(pk) ? pk : '', sc = tfScrolls()
        h += '<div class="xtf"><span class="t">魂魄</span>' + (un.length ? `<button class="tfc${cur ? '' : ' on'}" data-tf="" title="不帶魂魄"><i class="no">✕</i></button>` + un.map((k) => `<button class="tfc${cur === k ? ' on' : ''}" data-tf="${k}" title="${esc(FORMS[k].name)}">${tfIco(ITEMS['tc_' + k])}</button>`).join('') : '<small>還沒有收服任何魂魄。到招魂師莫迪恩的祭壇招魂。</small>')
            + (un.length ? `<small class="${cur && !sc ? 'no' : ''}">${cur ? `<b>${esc(FORMS[cur].name)}</b>：${tfLines(FORMS[cur]).join('、')}<br>${sc ? `出征時消耗 1 張招魂幡（持有 ${sc} 張）` : '沒有招魂幡，這次不會魂魄入體（可向招魂師莫迪恩購買）'}` : '不帶魂魄出征（不消耗招魂幡）'}</small>` : '') + '</div>'
    }
    h += `<div class="xgo">${req ? `<div class="xreq">${req}</div>` : ''}<button class="btn big" data-go="1"${can ? '' : ' disabled'}>${can ? `⚔ 出征${diffs.length > 1 ? '・' + esc(F.name) : ''}` : unl && !D.open ? '即將開放' : '🔒 尚未解鎖'}</button></div>`
    show('#tip', false); $('#expBody').innerHTML = h
    drawBanner($('#expBody .xban canvas'), D, F, shut)
    for (const cv of document.querySelectorAll('#expBody [data-th]')) { const Dj = DUNGEONS[+cv.dataset.th], t = Dj.open ? mobThumb(Dj.lord, diffsOf(Dj)[0]) : null; const c = cv.getContext('2d'); if (t) { c.imageSmoothingEnabled = false; c.drawImage(t, 0, 0) } }
}
{
    const box = $('#exped')
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if ((el = q('[data-nav]'))) expPick(EX.dgi + +el.dataset.nav)
        else if ((el = q('[data-dg]'))) expPick(+el.dataset.dg)
        else if ((el = q('[data-df]'))) { const j = +el.dataset.df; if (j !== save.dfSel) { save.dfSel = j; persist(); tone(700 + j * 120, 0.08, 'triangle', 0.06); renderExp() } }
        else if ((el = q('[data-src]'))) { EX.src = el.dataset.src; EX.drop = ''; tone(820, 0.05, 'sine', 0.04); renderExp() }
        else if ((el = q('[data-drop]'))) { EX.drop = EX.drop === el.dataset.drop ? '' : el.dataset.drop; tone(880, 0.05, 'sine', 0.04); renderExp() }
        else if (q('[data-job]')) openJob()
        else if ((el = q('[data-tf]'))) { tfPickSet(el.dataset.tf); tone(820, 0.05, 'sine', 0.04); renderExp() }
        else if ((el = q('[data-bd]'))) bossDrill(+el.dataset.bd, dfOf(DUNGEONS[EX.dgi], save.dfSel), EX.dgi)
        else if ((el = q('[data-go]')) && !el.disabled) { BD.next = null; const D = DUNGEONS[EX.dgi]; save.dgSel = EX.dgi; persist(); startGame(EX.dgi, D.open ? dfOf(D, save.dfSel) : 0) }
        else if (e.target === box) closeExp()
    })
    box.addEventListener('change', (e) => { const t = e.target; if (t.matches('[data-bdt]')) BD.temper = t.value; else if (t.matches('[data-bdd]')) BD.dbg = t.checked })
    // 滑鼠移到戰利品圖示上：顯示能力與掉落來源（觸控裝置改用點一下，在下方顯示）
    box.addEventListener('pointerover', (e) => { const el = e.target.closest('[data-tip]'); if (el && e.pointerType === 'mouse') expTip(el.dataset.tip, el) })
    box.addEventListener('pointerout', (e) => { if (e.target.closest('[data-tip]') && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-tip]') === e.target.closest('[data-tip]'))) show('#tip', false) })
    $('#btnExpClose').onclick = closeExp
}
// 討伐委託的戰利品說明（和背包的說明框同一個 #tip）：基礎能力、固定附加能力、特殊能力、這個難度的掉落來源與機率
function expTip(k, el) {
    const D = DUNGEONS[EX.dgi], dfi = D.open ? dfOf(D, save.dfSel) : 0, tip = $('#tip'), I = ITEMS[k]; if (!I) return
    if (tip.parentElement !== document.body) document.body.appendChild(tip) // #town 自成一層、蓋不過委託視窗：說明框搬到最外層
    const q = RARITY[I.q || 0]
    let h = `<div class="tn" style="color:${q[1]}">${I.name}</div>`
    if (k === 'stone') h += `<div class="tt">強化材料・<span style="color:${q[1]}">${q[0]}</span></div><div class="td">${I.desc}</div><div class="tsrc"><b>掉落來源</b>${stoneSrc(D, dfi).map((s) => `<div>${s}</div>`).join('')}</div>`
    else {
        const g = dgGear(D, dfi).find(([x]) => x === k), { b, x } = itemParts({ k })
        h += `<div class="tt">${SLOT_NAME[I.slot]}・${I.cls ? CLASSES[I.cls].name + '專用' : '全職業'}・<span style="color:${q[1]}">${q[0]}</span></div>`
        h += stLines(b).map((l) => `<div class="ts">${l}<small>（基礎）</small></div>`).join('') + stLines(x).map((l) => `<div class="ts fix">${l}<small>（附加・不受強化影響）</small></div>`).join('')
        if (I.fx && GFX[I.fx]) h += `<div class="tfx"><b>✦ ${GFX[I.fx][0]}</b>${GFX[I.fx][1]}<small>（特殊能力・不受強化影響）</small></div>`
        h += `<div class="tsrc"><b>掉落來源（${diffsOf(D)[dfi].name}・每次擊敗）${LOOT.bossOnly(D.id, k) ? '<span class="xbo">★王專屬</span>' : ''}</b>${g ? g[1].map((s) => `<div>${s.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])}</div>`).join('') : '<div>這個難度不會掉落</div>'}</div>`
    }
    tip.innerHTML = h; tip.classList.remove('pin'); show('#tip', true)
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight
    let x = r.right + 8, y = r.top
    if (x + tw > W - 4) x = r.left - tw - 8
    if (x < 4) { x = clamp(r.left + r.width / 2 - tw / 2, 4, W - tw - 4); y = r.bottom + 6; if (y + th > H - 4) y = r.top - th - 6 }
    tip.style.left = Math.round(x) + 'px'; tip.style.top = Math.round(clamp(y, 4, Math.max(4, H - th - 4))) + 'px'
}
// 遊戲公告：內容在 src/news.js（window.OL_NEWS，最新的放最前面）。有沒看過的新版本時，按鈕上會有紅點。
const NEWS = Array.isArray(window.OL_NEWS) ? window.OL_NEWS : []
const newsUnread = () => !!NEWS[0] && save.news !== NEWS[0].v
function newsDot() { $('#btnNews').classList.toggle('unread', newsUnread()); $('#lgNews').classList.toggle('unread', newsUnread()) }
function openNews() {
    if ((state !== 'town' && state !== 'menu') || townBusy()) return
    initAudio(); tone(880, 0.1, 'sine', 0.06, 300)
    const unread = newsUnread()
    openInfo('遊戲公告', (body) => {
        const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; par.appendChild(e); return e }
        if (!NEWS.length) add(body, 'div', 'hint', '目前沒有公告')
        NEWS.forEach((n, i) => {
            const d = add(body, 'details', 'news'); d.open = i === 0
            const sm = add(d, 'summary', '')
            add(sm, 'span', 'ver', 'v' + n.v); add(sm, 'span', 'nm', n.title); if (i === 0 && unread) add(sm, 'span', 'tagnew', 'NEW'); add(sm, 'span', 'dt', n.date)
            const ul = add(d, 'ul', ''); for (const it of n.items || []) { if (String(it).startsWith('## ')) add(ul, 'li', 'sec', it.slice(3)); else add(ul, 'li', '', it) }
        })
        add(body, 'div', 'hint', '點版本標題可以展開／收合')
    })
    $('#info .box').scrollTop = 0
    if (unread) { save.news = NEWS[0].v; persist() }
    newsDot()
}
function openStore() {
    openInfo('道具商店', (body) => {
        const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; par.appendChild(e); return e }
        const sell = newLogin() // 更名卷軸屬於帳號系統：公開前只有新登入大廳（測試）的瀏覽器看得到
        add(body, 'p', 'quote', sell ? '莉娜：「歡迎光臨～治癒藥水到貨囉！出征前記得帶上幾瓶，戰場上可沒有地方補給。其他的貨等商隊的路通了再來看看吧！」' : '莉娜：「歡迎光臨～啊，抱歉抱歉！商隊被哥布林堵在邊境，貨還沒到呢。等路通了再來光顧我吧！」')
        for (const k in ITEMS) { // 有標價的道具
            const I = ITEMS[k]; if (!I.price || !sell) continue
            const row = add(body, 'div', 'sitem'), ic = add(row, 'i', 'ico'); ic.style.cssText = icoPos(I)
            const t = add(row, 'div', 'txt', I.name); add(t, 'small', '', `${I.desc.split('。')[0]}。持有 ${bagCount(k)}`)
            const b = add(row, 'button', 'btn', '◉ ' + I.price); b.disabled = save.gold < I.price
            b.onclick = () => {
                if (save.gold < I.price) return
                if (!giveItem(k)) { gearToast('背包已滿，無法購買。', true); return }
                save.gold -= I.price; save.bagNew = true; persist(); initAudio(); tone(1250, 0.09, 'square', 0.05); tone(1660, 0.15, 'square', 0.05, 0, 0.07)
                gearToast(`購買【${I.name}】，已放進背包。`); refreshMenu(); renderGear(); openStore()
            }
        }
        potStore(body, add)
        for (const [n, d] of [['磁力卷軸', '開場吸收四周的經驗寶石'], ['旅人護符', '來自商隊的稀有護身符']]) {
            const row = add(body, 'div', 'sitem soon'); const t = add(row, 'div', 'txt', n); add(t, 'small', '', d); add(row, 'span', 'pips', '尚未到貨')
        }
        add(body, 'div', 'hint', '治癒藥水放在背包裡帶出征，戰鬥中依「設定 → 自動喝水」自動使用；沒喝完的全部留著。')
    })
}
// 職業公會（v1.4.6）：直接開共用的職業預覽（職業展示廳的 guild 模式）——四個職業共用同一個預覽舞台，用職業按鈕切換，不用往下捲；
// 預覽別的職業不會轉職，轉職要在預覽舞台下方按兩次確認（見 crForm）
function openGuild() { initAudio(); tone(760, 0.06, 'triangle', 0.05); crOpen('guild') }
// ───────────────────────── job window（職業技能樹／出征配置） ─────────────────────────
// 資料與規則在前面的 job system 區段；這裡只管畫面。點節點看說明，點兩下（或按說明列的按鈕）學習；已學會的技能可以切換「帶去出征」。
const JW = { cls: 'knight', sel: '', lastId: '', lastT: 0, rs: 0 }
const jobOpen = () => !$('#job').classList.contains('hidden')
// 城鎮右側的「技能」按鈕：有沒用完的技能點時亮紅點。技能樹開放後，「裝備」按鈕改用素材包的 equip 圖示，原本的獅首圖示（素材包的 skill）還給技能按鈕。
function jobHud() {
    const on = jobOn(); show('#btnSkill', on); $('#btnEquip img').src = on ? 'assets/ui/btn-gear.png' : 'assets/ui/btn-equip.png'
    if (on) $('#btnSkill').classList.toggle('unread', jobFree(clsOf(save.cls)) > 0)
}
function openJob(cls) {
    if (!jobOn() || (state !== 'town' && state !== 'menu')) return
    JW.cls = clsOf(save.cls); JW.sel = ''; JW.rs = 0 // 只看目前職業的技能樹（換職業到公會雷恩那裡轉職）
    initAudio(); tone(760, 0.07, 'triangle', 0.05); hideTip(); show('#job', true); renderJob(); layoutJob(); $('#jobBody').scrollTop = 0; Q.emit('open:job')
}
// 視窗大小：和背包／裝備一樣依螢幕縮放；直式手機改成三欄的窄版
function layoutJob() {
    if (!jobOpen()) return
    const w = $('#jobWin'), port = W < 600 && H > W
    w.classList.toggle('port', port); w.classList.toggle('flat', !port && H < 520); w.style.zoom = 1; w.style.setProperty('--z', 1)
    const z = clamp((W - 8) / w.offsetWidth, 0.55, H < 520 ? 1 : H > 860 && W > 1100 ? 1.3 : 1.15)
    w.style.zoom = z.toFixed(3); w.style.setProperty('--z', z.toFixed(3))
}
window.addEventListener('resize', layoutJob)
function closeJob() {
    show('#job', false); jobHud(); if (expOpen()) renderExp()
    if (!$('#info').classList.contains('hidden')) { const t = $('#infoTitle').textContent; if (t === '討伐委託') openExpedition(); } // 回到原本的面板時更新內容
    if (JW.guild) { JW.guild = false; if (state === 'town') openGuild() } // 從職業公會打開的技能樹：關掉後回到公會
}
function jobNodeHtml(cls, id) {
    const r = jobRec(cls), d = NODES[cls][id], n = r.n[id] || 0, why = n >= d.max ? '' : jobWhy(cls, id)
    const st = n >= d.max ? 'max' : d.ex && r.n[d.ex] ? 'ex' : !why ? 'can' : n ? 'on' : 'lock'
    return `<button class="jn k-${d.kind} st-${st}${JW.sel === id ? ' sel' : ''}${d.kind === 'sk' && r.load.includes(id) ? ' carry' : ''}" data-id="${id}" style="--c:${d.c}"><span>${d.g}</span>`
        + (d.kind === 'sk' ? (n ? '' : '<i>🔒</i>') : `<i>${n}/${d.max}</i>`) + `<u>${d.name}</u></button>`
}
function renderJob() {
    const cls = JW.cls, Tr = JT[cls], r = jobRec(cls), C = CLASSES[cls], free = jobSpAt(r.lv) - jobSpent(cls, r)
    let h = `<div class="jsum"><div class="jlv"><b style="color:${C.c}">${C.name}　JOB Lv ${r.lv}</b><small>/ ${JOB_MAX}</small></div>`
        + `<div class="jxp"><span class="jbar"><i style="width:${r.lv >= JOB_MAX ? 100 : (r.xp / jobNeed(r.lv)) * 100}%"></i></span><small>${r.lv >= JOB_MAX ? '已達一轉上限' : `經驗 ${Math.floor(r.xp)} / ${jobNeed(r.lv)}　打倒怪物與成功通關可獲得 JOB 經驗`}</small></div>`
        + `<div class="jsp${free > 0 ? ' has' : ''}"><b>${free}</b><small>可用技能點</small></div></div>`
    if (JOB_MASTERY[cls]) h += `<div class="jadv ok">✦ ${JOB_MASTERY[cls][2]}（隨 JOB 等級自動成長，不需要技能點）：目前 ${masteryTxt(cls, r.lv)}　JOB ${JOB_MAX} 時 ${masteryTxt(cls, JOB_MAX)}</div>`
    h += `<div class="jadv${r.lv >= JOB_MAX ? ' ok' : ''}">${r.lv >= JOB_MAX ? '✦ 已取得二轉資格——二轉職業籌備中，屆時可直接繼承這棵技能樹的培養成果' : `JOB Lv ${JOB_MAX} 可取得二轉資格；二轉會繼承${C.name}的技能與配點`}</div>`
    // 出征配置
    h += `<div class="jload"><div class="jl-t"><b>出征技能</b><small>${r.load.length} / ${LOAD_N}　副本內升級三選一時，只會出現帶去的技能</small></div><div class="jl-s">`
    h += `<div class="jslot base" style="--c:${WEAPONS[C.start].c}" title="基礎攻擊"><span>${WEAPONS[C.start].g}</span><u>${WEAPONS[C.start].name}</u></div>`
    for (let i = 0; i < LOAD_N; i++) { const k = r.load[i]; h += k ? `<button class="jslot" data-un="${k}" style="--c:${WEAPONS[k].c}" title="點一下取消攜帶"><span>${WEAPONS[k].g}</span><u>${WEAPONS[k].name}</u></button>` : '<div class="jslot empty"><span>＋</span><u>空位</u></div>' }
    h += '</div></div>'
    // 六招技能的分支
    h += '<div class="jtree">'
    for (const k of Tr.skills) h += `<div class="jcol">${jobNodeHtml(cls, k)}${jobNodeHtml(cls, k + '_m')}<div class="jpair">${jobNodeHtml(cls, k + '_a')}${jobNodeHtml(cls, k + '_b')}</div>${jobNodeHtml(cls, k + '_x')}</div>`
    h += '</div>'
    // 職業被動
    const pp = jobPas(cls, r)
    h += `<div class="jpas"><div class="jl-t"><b>職業被動</b><small>已投入 ${pp} 點</small></div><div class="jp-g">`
    for (let t = 0; t < 3; t++) {
        const ok = r.lv >= JOB_P_LV[t] && pp >= JOB_P_PTS[t]
        h += `<div class="jtier${ok ? '' : ' lock'}${t === 2 ? ' pick' : ''}"><small>${['第一層', `第二層・JOB Lv ${JOB_P_LV[1]}・投入 ${JOB_P_PTS[1]} 點`, `第三層・JOB Lv ${JOB_P_LV[2]}・投入 ${JOB_P_PTS[2]} 點・二選一`][t]}</small><div>`
        for (const [id, , , , , tier] of Tr.pas) if (tier === t) h += jobNodeHtml(cls, id)
        h += '</div></div>'
    }
    h += '</div></div>'
    $('#jobBody').innerHTML = h
    renderJobTip()
}
function renderJobTip() {
    const cls = JW.cls, r = jobRec(cls), el = $('#jobTip'), id = JW.sel, d = id && NODES[cls][id]
    const spent = jobSpent(cls, r), cost = jobResetCost(cls)
    const reset = `<button class="btn jreset" data-reset="1"${spent > 0 && save.gold >= cost ? '' : ' disabled'}>${JW.rs ? '再按一次確認洗點' : '洗點' + (cost ? ' ◉ ' + cost : '（首次免費）')}</button>`
    if (!d) { el.innerHTML = `<div class="jt-h"><b>點選節點查看說明</b>${reset}</div><div class="jt-d">點兩下節點可以直接學習。每招技能：精通 → 分歧（二選一）→ 奧義；技能點有限，點不滿整棵樹——挑出你的流派。洗點會退回這個職業的全部技能點。</div>`; return }
    const n = r.n[id] || 0, why = n >= d.max ? '' : jobWhy(cls, id), kind = { sk: '主動技能', m: '精通', a: '分歧', b: '分歧', x: '奧義', p: '職業被動' }[d.kind]
    let h = `<div class="jt-h"><b style="color:${d.c}">${d.name}</b><small>${kind}${d.kind === 'sk' ? '' : `・${n} / ${d.max} 級`}・${d.cost ? `每級 ${d.cost} 點` : '起始技能'}</small>${reset}</div><div class="jt-d">`
    if (d.kind === 'sk') {
        h += `<div>${d.ds}</div><div class="jt-n">副本內最高 ${MAXW} 級，每次升級隨機成長：${sgBrief(id)}</div>`
    } else if (d.max > 1) {
        if (n) h += `<div><i>目前</i>${nodeDs(d, n)}</div>`
        if (n < d.max) h += `<div class="jt-n"><i>下一級</i>${nodeDs(d, n + 1)}</div>`
    } else h += `<div>${nodeDs(d, 1)}</div>`
    if (d.ex) h += `<div class="jt-x">與「${NODES[cls][d.ex].name}」只能擇一</div>`
    if (why && n < d.max) h += `<div class="jt-w">${why}</div>`
    h += '</div><div class="jt-b">'
    if (n < d.max) h += `<button class="btn big" data-learn="${id}"${why ? ' disabled' : ''}>${d.kind === 'sk' ? '學習技能' : n ? '升級' : '學習'}${d.cost ? `（${d.cost} 點）` : ''}</button>`
    else if (d.kind !== 'sk') h += '<span class="jt-max">已學滿</span>'
    if (d.kind === 'sk' && n) { const on = r.load.includes(id); h += `<button class="btn${on ? '' : ' big'}" data-load="${id}"${!on && r.load.length >= LOAD_N ? ' disabled' : ''}>${on ? '取消攜帶' : r.load.length >= LOAD_N ? `出征技能已滿（${LOAD_N} 招）` : '帶去出征'}</button>` }
    el.innerHTML = h + '</div>'
}
{
    const box = $('#job'), again = () => { const sc = $('#jobBody').scrollTop; renderJob(); $('#jobBody').scrollTop = sc }
    const learn = (id) => {
        if (!jobLearn(JW.cls, id)) { tone(200, 0.12, 'square', 0.04); return }
        const d = NODES[JW.cls][id]; tone(d.kind === 'x' ? 523 : 660, 0.1, 'triangle', 0.08); tone(d.kind === 'x' ? 1047 : 990, 0.22, 'triangle', 0.08, 0, 0.09); again()
        const el = box.querySelector(`.jn[data-id="${id}"]`); if (el) el.classList.add('pop')
    }
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if (!q('[data-reset]') && JW.rs) { JW.rs = 0; renderJobTip() }
        if ((el = q('.jn'))) {
            const id = el.dataset.id, now = performance.now()
            if (JW.lastId === id && now - JW.lastT < 420) { JW.lastId = ''; return learn(id) }
            JW.lastId = id; JW.lastT = now; JW.sel = id; tone(880, 0.05, 'sine', 0.04)
            for (const x of box.querySelectorAll('.jn.sel')) x.classList.remove('sel'); el.classList.add('sel'); renderJobTip()
        }
        else if ((el = q('[data-learn]'))) learn(el.dataset.learn)
        else if ((el = q('[data-load]')) || (el = q('[data-un]'))) { if (jobToggleLoad(JW.cls, el.dataset.load || el.dataset.un)) { tone(620, 0.08, 'triangle', 0.07); again() } }
        else if ((el = q('[data-reset]'))) {
            if (!JW.rs) { JW.rs = 1; renderJobTip(); return }
            JW.rs = 0; if (jobReset(JW.cls)) { tone(420, 0.2, 'triangle', 0.08, -200); refreshMenu(); gearToast(`已洗點：${CLASSES[JW.cls].name}的技能點全部退回。`) } again()
        }
        else if (e.target === box) closeJob() // 點視窗外面關閉
    })
    $('#btnJobClose').onclick = closeJob
    $('#btnSkill').onclick = () => (jobOpen() ? closeJob() : !townBusy() && openJob())
}
// ───────────────────────── bag & equipment windows（道具背包／角色裝備） ─────────────────────────
// 兩個視窗各自開關、不擋住城鎮操作（開著也能走動聊天）。格子的 key：'b<編號>' = 背包格、'e<欄位>' = 裝備欄。
// 操作：點一下選取並顯示說明（附「裝備／使用／卸下」按鈕，手機用），點兩下直接裝備／使用／卸下；滑鼠移過去只顯示說明。
const GW = { bag: false, eq: false, sel: '', lastK: '', lastT: 0, pop: '' }
const instAt = (key) => (key[0] === 'b' ? save.bag[+key.slice(1)] : key[0] === 'w' ? save.wh[+key.slice(1)] : save.eq[key.slice(1)]) || null // 'w<編號>' = 倉庫格（v1.0.3）
const instName = (o) => (o.e ? '+' + o.e + ' ' : '') + ITEMS[o.k].name
// 道具圖示的 CSS：傳道具定義（ITEMS[k]）或 gear.png 的圖格編號。副本裝備（li）在 assets/items/loot.png（10 欄）
const LOOT_ROWS = 14 // v1.13.0：loot2.png 10 欄 × 14 列（0–97 和舊的 loot.png 相同，98–138 是新裝備；舊版用戶端繼續用 loot.png）
const lootUrl = () => aurl('items/loot2.png?v=1') // 戰利品圖示（和戰鬥中用的同一張，不重複下載）
const icoPos = (i) => (i && typeof i === 'object' ? (i.ti != null ? `background-image:url(${aurl('items/tfcards.png?v=2')});background-size:700% 200%;background-position:${((i.ti % 7) / 6) * 100}% ${Math.floor(i.ti / 7) * 100}%` : i.li != null ? `background-image:url(${lootUrl()});background-size:1000% ${LOOT_ROWS * 100}%;background-position:${((i.li % 10) / 9) * 100}% ${(Math.floor(i.li / 10) / (LOOT_ROWS - 1)) * 100}%` : icoPos(i.icon)) : `background-position:${(i / (GEAR_N - 1)) * 100}% 0`)
const stLines = (st) => Object.keys(st).filter(gstat).map((k) => gstat(k)[0] + ' ' + gstat(k)[1](st[k]))
function gearToast(txt, warn) { const t = $('#gtoast'), inf = $('#info'); (crOpenNow() ? $('#create') : inf && !inf.classList.contains('hidden') ? inf : $('#town')).appendChild(t); t.textContent = txt; // 公會等視窗開著時，提示要蓋在視窗上面
    t.className = warn ? 'warn' : ''; void t.offsetWidth; t.classList.add('show'); chatLine(warn ? 'warn' : 'sys', '', txt) }
function slotHtml(key, o, ghost) {
    const bad = o && ITEMS[o.k].cls && ITEMS[o.k].cls !== clsOf(save.cls)
    return `<button class="slot${bad ? ' bad' : ''}${GW.sel === key ? ' sel' : ''}${o && GW.pop === o.u ? ' pop' : ''}${o && ITEMS[o.k].slot && ITEMS[o.k].q ? ' q' + ITEMS[o.k].q : ''}" data-k="${key}">`
        + (o ? `<i class="ico" style="${icoPos(ITEMS[o.k])}"></i>${o.n > 1 ? `<b>${o.n}</b>` : ''}${o.e ? `<em class="en">+${o.e}</em>` : ''}` : ghost != null ? `<i class="ico ghost" style="${icoPos(ghost)}"></i>` : '') + '</button>'
}
// 角色數值（職業基礎＋王國強化＋裝備）；綠字是裝備提供的部分
// ── 高階強化覺醒：介面（裝備說明、角色能力欄、鐵匠預覽）與伺服器狀態（展示憑證、Beta 試穿）
// 一件裝備的覺醒說明：三個門檻都列出來（還沒到的顯示到達門檻時的數值），讓 +6 的裝備也看得到 +10、+12、+15 會帶來什麼
function awTipHtml(o, cls, real) {
    const I = ITEMS[o.k]; if (!awOn() || !I || !I.slot || !enhOK(I)) return ''
    const e = real ? o.e || 0 : effE(o), wc = I.cls || cls, W = AW_W[wc], q = AW_Q[I.q || 0]
    const tier = (lv, nm, lines) => `<div class="awr${e >= lv ? ' on' : ''}"><b>+${lv} ${nm}<em>${e >= lv ? '✔ 已覺醒' : '🔒 未解鎖'}</em></b>${lines}</div>`
    const vals = (at, keys) => awItem(o, cls, Math.max(at, e >= at ? e : at)).out.filter(([k]) => keys.includes(k)).map(([k, v]) => awFmt(k, v)).join('、')
    let h = `<div class="taw"><div class="awh">✦ 高階強化覺醒${awTrial() && !real ? '<small>（🧪 試穿 +' + AWT.e + '）</small>' : ''}</div>`
    if (I.slot === 'weapon' && W) {
        h += tier(10, '第一次覺醒・' + W.n1, `<span>${vals(10, ['as', 'ba'])}（${W.base}）</span>`)
        h += tier(12, '第二次覺醒・' + W.n2, `<span>${vals(12, ['critd', 'fury', 'echo'])}：普攻命中時有機率追加一次共鳴衝擊</span>`)
        h += tier(15, '傳奇覺醒・' + W.lg, `<span>${W.ld}（傷害隨攻擊力成長 ×${fmtSt(q)}）</span>`)
    } else {
        const t = AW_A[I.slot], g = I.slot === 'ring' ? 'star' : awGroup(I.slot); if (!t) return ''
        h += tier(10, '第一次覺醒', `<span>${vals(10, [t[0][0]])}</span>`) + tier(12, '第二次覺醒', `<span>${vals(12, [t[1][0]])}</span>`)
        if (g) { const L = AW_LG[g]; h += tier(15, '傳奇覺醒・' + L.n, `<span>${L.d(q, g === 'guard' ? 75 : g === 'star' ? 2 : 0)}${L.sl.length > 1 ? '（同一組多件 +15 不重複觸發，改成強化效果）' : ''}</span>`) }
    }
    const nx = AW_NEXT(e)
    h += `<small>${nx ? `下一個覺醒：+${nx}（目前 +${e}）。` : '已達傳奇覺醒。'}+11、+13、+14 會讓已覺醒的能力繼續成長；品質越高，覺醒能力越強（${RARITY[I.q || 0][0]} ×${fmtSt(q)}）。</small></div>`
    return h
}
// 角色能力欄：目前身上的覺醒總和（套用上限之後）與傳奇效果；Beta 測試帳號另外有試穿按鈕
function awPanelHtml(cls) {
    if (!awOn()) return ''
    const A = awCalc(cls), ks = Object.keys(AW_CAP).filter((k) => A[k] > 0)
    let h = '<div class="eqaw"><div class="awh">✦ 高階強化覺醒</div>'
    if (!ks.length && !A.lg && !A.guard && !A.star && !A.brk && !A.well) h += '<small>裝備強化到 +10、+12、+15 時覺醒額外能力（點裝備可以看到每一階的內容）。</small>'
    else {
        h += '<div class="awl">' + ks.map((k) => `<span${A.raw[k] > AW_CAP[k] + 1e-9 ? ' class="cap" title="已達覺醒上限"' : ''}>${awFmt(k, A[k])}</span>`).join('') + '</div>'
        const lg = []
        if (A.lg) lg.push(`【${AW_W[A.lg].lg}】${AW_W[A.lg].ld}`)
        if (A.guard) lg.push(`【${AW_LG.guard.n}】${AW_LG.guard.d(A.guardQ, A.guardCd)}`)
        if (A.star) lg.push(`【${AW_LG.star.n}】${AW_LG.star.d(A.starQ, A.starMax)}`)
        if (A.brk) lg.push(`【${AW_LG.brk.n}】${AW_LG.brk.d(A.brk / 0.1)}`)
        if (A.well) lg.push(`【${AW_LG.well.n}】${AW_LG.well.d(A.well / 1.2)}`)
        if (lg.length) h += lg.map((x) => `<div class="awlg">${x}</div>`).join('')
    }
    if (BETA && AWT.test) {
        h += `<div class="awt">🧪 試穿（Beta 測試）：${[0, 10, 12, 15].map((v) => `<button class="xnav${AWT.e === v ? ' on' : ''}" data-awt="${v}"${AWT.busy ? ' disabled' : ''}>${v ? '+' + v : '關閉'}</button>`).join('')}`
            + `<small>身上可以強化的裝備暫時當成這個強化等級（存檔不變）。試穿中出征是演練場次：不計戰利品、金幣、JOB 經驗與通關。</small></div>`
    }
    return h + '</div>'
}
// 伺服器狀態：進城、換裝存檔之後讀一次（展示憑證）；Beta 測試帳號的試穿等級
function awSync() {
    if (!(AW_PUBLIC || BETA) || !OLA || !forgeAcct() || !ACCT.ready || AWT.busy) return
    AWT.busy = true
    OLA.rpc('awk_state').then((r) => awApply(r)).catch(() => {}).finally(() => { AWT.busy = false })
}
function awApply(r) {
    if (!r || !r.ok) return
    AWT.on = !!r.on; AWT.code = r.on ? r.code | 0 : 0; AWT.tok = r.on && typeof r.tok === 'string' ? r.tok : ''; AWT.test = !!r.test; AWT.e = AWT.test ? r.t | 0 : 0
    if (state === 'town') { if (GW.eq) renderGear(); NET.acc = 9 }
}
async function awTrialSet(lv) {
    if (!BETA || !AWT.test || AWT.busy) return
    AWT.busy = true; renderGear()
    let r = null; try { r = await OLA.rpc('awk_test_set', { p_lv: lv }) } catch (_) { r = null }
    AWT.busy = false
    if (!r || !r.ok) { gearToast('試穿設定失敗，請稍後再試。', true); return renderGear() }
    awApply(r); gearToast(lv ? `🧪 試穿 +${lv}：身上可以強化的裝備暫時當成 +${lv}。出征會是演練場次（不計任何獎勵）。` : '🧪 已關閉試穿。'); renderGear()
}
// 換裝之後：等存檔送到伺服器再重新領展示憑證（展示的是伺服器看到的裝備）
function awTownTick() { if (AWT.dirty && !ACCT.dirty && performance.now() - AWT.dirty > 1500) { AWT.dirty = 0; awSync() } }
function charStatsHtml(cls) {
    const C = CLASSES[cls], { st: g } = gearTotal(cls), v = (k) => g[k] || 0
    const row = (n, t, gv) => `<div><span>${n}</span><b>${t}${gv ? `<em>(${gv})</em>` : ''}</b></div>`
    let h = row('最大生命', Math.round(C.hp + metaLv('hp') * 10 + v('hp')), v('hp') ? '+' + v('hp') : '')
        + row('攻擊力', fmtSt(CLS_ATK + v('atk')), v('atk') ? '+' + v('atk') : '')
        + row('傷害', '+' + fmtSt(metaLv('might') * 5 + v('dmg') + (cls === 'mage' && jobOn() ? jobRec(cls).lv : 0)) + '%', v('dmg') ? '+' + v('dmg') + '%' : '')
        + row('防禦', fmtSt(v('def'))) + row('傷害減免', fmtSt(Math.min(50, (CLS_DR[cls] || 0) * 100 + v('dr'))) + '%', v('dr') ? '+' + v('dr') + '%' : '')
        + row('移動速度', '+' + fmtSt(metaLv('speed') * 3 + v('spd')) + '%', v('spd') ? '+' + v('spd') + '%' : '')
        + row('技能冷卻', '-' + v('cdr') + '%') + row('攻擊範圍', '+' + v('area') + '%')
        + row('生命回復', v('regen') + '／秒') + row('拾取範圍', '+' + v('magnet') + '%') + row('暴擊率', v('crit') + '%')
    return h + awPanelHtml(cls)
}
function renderGear() {
    const cls = clsOf(save.cls)
    show('#bagWin', GW.bag); show('#equipWin', GW.eq)
    $('#btnBag').classList.toggle('on', GW.bag); $('#btnEquip').classList.toggle('on', GW.eq); $('#btnBag').classList.toggle('unread', !!save.bagNew && !GW.bag)
    if (GW.bag) {
        $('#bagGrid').innerHTML = save.bag.map((o, i) => slotHtml('b' + i, o)).join('')
        $('#bagGold').innerHTML = '◉ ' + (save.gold | 0).toLocaleString() + (save.dia > 0 ? `<span class="bdia" title="鑽石"><i></i>${(save.dia | 0).toLocaleString()}</span>` : ''); $('#bagCount').textContent = (BAG_N - bagFree()) + ' / ' + BAG_N
        const bx = $('#bagBox'); bx.textContent = save.box.length ? `📦 暫存箱 ${save.box.length} 件：背包有空位時自動領取（先賣掉或整理背包）` : ''; show('#bagBox', save.box.length > 0)
    }
    if (GW.eq) {
        const col = (a) => a.map(([s]) => slotHtml('e' + s, save.eq[s], SLOT_GHOST[s])).join('')
        $('#eqL').innerHTML = col(GEAR_SLOTS.slice(0, 5)); $('#eqR').innerHTML = col(GEAR_SLOTS.slice(5))
        $('#eqName').textContent = save.name; const c = $('#eqCls'); c.textContent = CLASSES[cls].name; c.style.color = CLASSES[cls].c
        $('#eqStats').innerHTML = charStatsHtml(cls)
        for (const b of document.querySelectorAll('#eqStats [data-awt]')) b.onclick = () => awTrialSet(+b.dataset.awt)
    }
    GW.pop = ''
    layoutGear()
}
// 視窗大小：依螢幕縮放（桌機放大、手機縮到塞得下）；直式手機改成上下排
function layoutGear() {
    const wrap = $('#gearWrap'); if (!GW.bag && !GW.eq) return
    const port = W < 640 && H > W
    wrap.classList.toggle('port', port); wrap.classList.toggle('flat', !port && H < 520); wrap.style.zoom = 1
    const w = wrap.offsetWidth || 1, h = wrap.offsetHeight || 1
    wrap.style.zoom = clamp(Math.min((W - (port ? 10 : 78)) / w, (H - (port ? 52 : H < 520 ? 48 : 64)) / h), 0.5, 1.35).toFixed(3)
}
window.addEventListener('resize', () => { if (state === 'town') { hideTip(); layoutGear() } })
function toggleGear(which, on) {
    if (state !== 'town') return
    GW[which] = on == null ? !GW[which] : on
    if (which === 'bag' && GW.bag && save.bagNew) { save.bagNew = false; persist() }
    if (GW[which]) Q.emit('open:' + which)
    initAudio(); tone(GW[which] ? 760 : 520, 0.07, 'triangle', 0.05)
    hideTip(); renderGear()
}
function hideTip() { GW.sel = ''; show('#tip', false); $('#tip').classList.remove('pin'); for (const e of document.querySelectorAll('.slot.sel')) e.classList.remove('sel') }
// ctx：'depot' = 倉庫視窗（按鈕是存入／取出，不顯示賣出）
function showTip(key, el, pin, ctx) {
    const o = instAt(key), tip = $('#tip'), cls = clsOf(save.cls)
    let h = ''
    if (!o) { if (key[0] !== 'e') return hideTip(); h = `<div class="tn">${SLOT_NAME[key.slice(1).replace(/\d/, '')]}</div><div class="td">尚未裝備。到道具背包點兩下裝備即可穿上。</div>` }
    else {
        const I = ITEMS[o.k], q = RARITY[I.q || 0], worn = key[0] === 'e'
        h = `<div class="tn" style="color:${q[1]}">${instName(o)}${o.n > 1 ? ' ×' + o.n : ''}</div>`
            + `<div class="tt">${I.slot ? SLOT_NAME[I.slot] + '・' + (I.cls ? CLASSES[I.cls].name + '專用' : '全職業') : '消耗品'}・<span style="color:${q[1]}">${q[0]}</span></div>`
        if (!canWear(I, cls)) h += `<div class="tbad">目前職業（${CLASSES[cls].name}）無法使用${worn ? '，能力不會生效' : ''}</div>`
        if (I.st || I.ex) { const { b, x } = itemParts(o); h += stLines(b).map((l) => `<div class="ts">${l}</div>`).join('') + stLines(x).map((l) => `<div class="ts fix">${l}${enhOK(I) ? '<small>（附加・不受強化影響）</small>' : ''}</div>`).join('') }
        if (I.fx && GFX[I.fx]) h += `<div class="tfx"><b>✦ ${GFX[I.fx][0]}</b>${GFX[I.fx][1]}<small>（特殊能力・不受強化影響）</small></div>`
        h += `<div class="td">${I.desc}</div>`
        if (effE(o)) h += `<div class="ts enh">強化 +${effE(o)}：基礎能力 +${enhPct(I, effE(o))}%${effE(o) !== (o.e || 0) ? '<small>（🧪 試穿；實際 +' + (o.e || 0) + '）</small>' : ''}</div>`
        h += awTipHtml(o, cls)
        const act = ctx === 'depot' ? (key[0] === 'w' ? '取出到背包' : '存入倉庫') : worn ? '卸下' : I.slot ? (canWear(I, cls) ? '裝備' : '') : I.use === 'mat' || I.use === 'potion' || I.use === 'tfscroll' ? '' : I.use === 'tfcard' ? (TFS.un.has(I.tc) ? '' : '使用・解鎖變身') : '使用'
        // v1.4.6：背包不再直接賣出；裝備只能到裝備商人班洛那裡賣（這裡只顯示收購價供參考）
        const sp = !ctx && !worn && gearOn() ? sellOf(o.k) : 0, spH = sp ? `<div class="th">班洛收購價 ◉ ${sp.toLocaleString()}</div>` : gnTest(o.k) ? '<div class="th">🧪 Beta 測試裝備：測試期間不能賣給商人、不能擺攤，碎裂不產生破碎精華</div>' : ''
        if (ctx === 'depot') h += pin ? `<div class="tbtn"><button class="btn" data-wh="${key}">${act}</button></div>` : `<div class="th">點兩下${act}</div>`
        else if (pin && act) h += `<div class="tbtn"><button class="btn" data-act="${key}">${act}</button></div>` + spH
        else if (act) h += `<div class="th">點兩下${act}${sp ? `　班洛收購價 ◉ ${sp.toLocaleString()}` : ''}</div>`
        else h += spH
    }
    tip.innerHTML = h; tip.classList.toggle('pin', !!pin); show('#tip', true)
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight
    let x = r.left - tw - 8, y = r.top
    if (x < 4) x = r.right + 8
    if (x + tw > W - 4) { x = clamp(r.left + r.width / 2 - tw / 2, 4, W - tw - 4); y = r.bottom + 6; if (y + th > H - 4) y = r.top - th - 6 }
    tip.style.left = Math.round(x) + 'px'; tip.style.top = Math.round(clamp(y, 4, Math.max(4, H - th - 4))) + 'px'
}
// 裝備／卸下／使用
function gearAct(key) {
    const o = instAt(key); if (!o) return
    AWT.dirty = performance.now() // 換裝：存檔送出後重新領高強化展示憑證
    const I = ITEMS[o.k], cls = clsOf(save.cls)
    if (key[0] === 'e') { // 卸下
        const i = save.bag.indexOf(null); if (i < 0) return gearToast('背包已滿，無法卸下裝備。', true)
        save.bag[i] = o; save.eq[key.slice(1)] = null; tone(420, 0.09, 'triangle', 0.07, -120)
    } else if (I.slot) { // 裝備（原本穿著的換回背包同一格）
        if (!canWear(I, cls)) return gearToast(`【${I.name}】是${CLASSES[I.cls].name}專用裝備，${CLASSES[cls].name}無法穿戴。`, true)
        const s = I.slot !== 'ring' ? I.slot : !save.eq.ring1 ? 'ring1' : !save.eq.ring2 ? 'ring2' : 'ring1'
        save.bag[+key.slice(1)] = save.eq[s] || null; save.eq[s] = o
        tone(620, 0.08, 'triangle', 0.08); tone(930, 0.14, 'triangle', 0.07, 0, 0.07)
    } else if (I.use === 'box') {
        if (bagFree() + 1 < I.give.length) return gearToast(`背包空間不足，需要 ${I.give.length} 格空位。`, true)
        save.bag[+key.slice(1)] = null; for (const [k, n] of I.give) giveItem(k, n)
        GW.eq = true
        tone(523, 0.12, 'triangle', 0.09); tone(659, 0.12, 'triangle', 0.09, 0, 0.1); tone(784, 0.25, 'triangle', 0.09, 0, 0.2)
        gearToast(`打開【${I.name}】：獲得${I.give.map(([k, n]) => ITEMS[k].name + ' ×' + n).join('、')}。`)
    } else if (I.use === 'gold') {
        save.gold += I.v; if ((o.n || 1) > 1) o.n--; else save.bag[+key.slice(1)] = null
        refreshMenu(); tone(1250, 0.09, 'square', 0.05); tone(1660, 0.15, 'square', 0.05, 0, 0.07); gearToast(`獲得 ◉ ${I.v} 金幣。`)
    } else if (I.use === 'mat') return gearToast(o.k === 'shard' ? '破碎精華要帶到鐵匠葛倫那裡，和強化石、金幣一起合成祝福強化石。' : o.k === 'bstone' ? '祝福強化石要帶到鐵匠葛倫那裡，在強化時切換成「祝福強化」使用。' : '強化石要帶到鐵匠葛倫那裡，連同金幣一起用來強化裝備。')
    else if (I.use === 'potion') return gearToast('治癒藥水會在戰鬥中自動使用：放在背包裡帶出征，到「設定 → 自動喝水」調整每種藥水的使用時機。')
    else if (I.use === 'jobxp') {
        if (!jobOn()) return gearToast('職業技能樹尚未開放，先留著吧。', true)
        const r = jobRec(cls); if (r.lv >= JOB_MAX) return gearToast(`${CLASSES[cls].name}的 JOB 等級已滿。換個職業再用吧。`, true)
        if (forgeAcct()) { hideTip(); useJobBook(cls); return } // 帳號：由伺服器扣手記、加經驗（use_jobbook）
        bookLocal(cls, key)
    }
    else if (I.use === 'tfscroll') return gearToast('招魂幡會在出征時自動使用：在討伐委託選好魂魄再出征，就會消耗 1 張。')
    else if (I.use === 'rename') { hideTip(); openRename(); return }
    else if (I.use === 'jobreset') { hideTip(); openJobReset(); return }
    GW.pop = o.u; persist(); hideTip(); renderGear(); NET.acc = Math.max(NET.acc, 0)
    Q.emit(key[0] === 'e' ? 'unequip' : I.slot ? 'equip' : 'use:' + I.use)
}
// 本機使用勇者手記（訪客；或伺服器還沒有 use_jobbook 時）
function bookLocal(cls, key) {
    const o = instAt(key); if (!o || o.k !== 'jobbook') return
    const l0 = jobRec(cls).lv, bx = Math.floor(JOB_XP.book * JOB_XP.rate); jobAddXp(cls, bx); if ((o.n || 1) > 1) o.n--; else save.bag[+key.slice(1)] = null
    bookDone(cls, bx, l0); GW.pop = o.u; persist(); renderGear()
}
// 讀完勇者手記的效果與提示（本機與伺服器共用）
function bookDone(cls, bx, l0) {
    tone(659, 0.12, 'triangle', 0.08); tone(988, 0.2, 'triangle', 0.07, 0, 0.1); jobHud()
    gearToast(`讀完【${ITEMS.jobbook.name}】：${CLASSES[cls].name} JOB 經驗 +${bx}` + (jobRec(cls).lv > l0 ? `，升到 Lv ${jobRec(cls).lv}！` : '。'))
}
const BOOK_WHY = { banned: '帳號已被停權。', stale: '存檔正在同步，請再試一次。', noitem: '背包裡找不到勇者手記（可能在其他裝置用掉了）。', max: '這個職業的 JOB 等級已滿。', cls: '這個職業沒有 JOB 等級。', net: '連不上伺服器，手記沒有用掉，請再試一次。' }
const BOOK = { busy: false }
// 帳號玩家使用勇者手記：先把待上傳的進度送出，再請伺服器扣一本並加經驗
async function useJobBook(cls) {
    if (BOOK.busy) return
    if (!ACCT.ready) return gearToast(FG_WHY.offline, true)
    BOOK.busy = true
    const l0 = jobRec(cls).lv
    let r
    try {
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
        r = ACCT.dirty ? { ok: false, reason: 'stale' } : await OLA.rpc('use_jobbook', { p_cls: cls, p_rev: ACCT.rev })
    } catch (x) { console.warn('use_jobbook', x); r = { ok: false, reason: noFn(x) ? 'old' : 'net' } }
    BOOK.busy = false
    if (r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); renderGear(); bookDone(cls, r.xp | 0, l0); return }
    if (r.reason === 'old') { const i = save.bag.findIndex((x) => x && x.k === 'jobbook'); if (i >= 0) bookLocal(cls, 'b' + i); return } // 伺服器還沒更新（沒有 use_jobbook）：照舊在本機使用
    if (r.reason === 'stale') cloudPush()
    gearToast(BOOK_WHY[r.reason] || BOOK_WHY.net, true)
}
// v1.4.0 回溯沙漏：全職業 JOB 重置。確認視窗的數字一律來自伺服器（jobreset_preview），按下確認時把同一份預覽的存檔版本與返還數量送給 use_jobreset，
//   伺服器在同一個交易裡扣沙漏、發手記、重置 JOB；資料在確認期間變了（版本或返還數量不同）就重新取得預覽，請玩家再確認一次。
const RESET_WHY = {
    banned: '帳號已被停權。', restart: '遊戲已更新，請重新整理頁面後再使用。', off: '這個道具目前無法使用。', old: '這個道具目前無法使用。', nosave: '找不到雲端存檔，請重新登入後再試。',
    noitem: '背包裡找不到回溯沙漏（可能在其他裝置用掉了）。', nojob: '所有職業都還沒有累積任何 JOB 經驗，沙漏沒有用掉。',
    room: '背包與暫存箱放不下返還的勇者手記，請先整理背包。沙漏沒有用掉。', busy: '還有一場戰鬥正在進行或等待結算，結算完成後再使用。', net: '連不上伺服器，沙漏沒有用掉，請再試一次。'
}
const JR = { busy: false }
async function jrPreview() {
    for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) } // 先把待上傳的進度送出，預覽才是最新的
    if (ACCT.dirty) return { ok: false, reason: 'net' }
    try { return await OLA.rpc('jobreset_preview', {}) } catch (x) { console.warn('jobreset_preview', x); return { ok: false, reason: noFn(x) ? 'old' : 'net' } }
}
async function openJobReset(note) {
    if (state !== 'town') return gearToast('回溯沙漏只能在城鎮使用。', true)
    if (!forgeAcct() || !ACCT.ready) return gearToast('帳號還沒連上伺服器，連上後再使用。', true)
    if (JR.busy) return
    JR.busy = true; const pv = await jrPreview(); JR.busy = false
    if (!pv.ok) return gearToast(RESET_WHY[pv.reason] || RESET_WHY.net, true)
    if (state !== 'town') return
    openInfo('回溯沙漏', (body) => {
        const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
        const fmt = (n) => (+n || 0).toLocaleString(), ord = ['knight', 'mage', 'archer', 'swordsman'], ks = Object.keys(pv.cls || {}).sort((a, b) => ord.indexOf(a) - ord.indexOf(b))
        const box = add(body, 'div', 'jrbox')
        if (note) add(box, 'div', 'jrwarn', note)
        const hd = add(box, 'div', 'jrhead'); add(hd, 'span', 'jrico').style.cssText = icoPos(ITEMS.jobreset)
        add(hd, 'div', 'jrintro', '倒轉沙漏後，所有職業的 JOB 都會回到 Lv 1，一路累積的 JOB 經驗化為勇者手記。之後可以把手記用在任何想培養的職業上。')
        const tb = add(box, 'table', 'jrtab'), tr0 = add(add(tb, 'thead'), 'tr'); for (const t of ['職業', '目前 JOB', '累積經驗']) add(tr0, 'th', '', t)
        const tbd = add(tb, 'tbody')
        for (const k of ks) { const r = pv.cls[k], tr = add(tbd, 'tr'); add(tr, 'td', '', CLASSES[k] ? CLASSES[k].name : k); add(tr, 'td', '', 'Lv ' + r.lv); add(tr, 'td', '', fmt(r.cum)) }
        const tf = add(add(tb, 'tfoot'), 'tr'); add(tf, 'td', '', '合計'); add(tf, 'td', '', ''); add(tf, 'td', '', fmt(pv.total))
        const got = add(box, 'div', 'jrgot'); got.innerHTML = `返還 <span class="jrbk" style="${icoPos(ITEMS.jobbook)}"></span> 勇者手記 <b>${fmt(pv.books)}</b> 本`
        add(box, 'div', 'jrrule', `計算方式：四個職業的累積經驗先加總，再除以每本手記的 ${fmt(pv.book)} 經驗，四捨五入一次（${fmt(pv.total)} ÷ ${fmt(pv.book)} ≈ ${(pv.total / pv.book).toFixed(2)} → ${fmt(pv.books)} 本）。`)
        const ul = add(box, 'ul', 'jrlist')
        for (const t of ['騎士、法師、弓手、武士全部回到 JOB Lv 1，累積經驗歸零。', '技能樹的配點與攜帶技能全部重置，只保留 Lv 1 的三招基礎技能；技能點依 JOB 1 重新計算。',
            '依 JOB 等級成長的能力（奧術、狩獵、武道精通等）立即回到 JOB 1 的數值。',
            '裝備、強化、金幣、鑽石、藥水、強化石、背包與倉庫的道具、原本持有的勇者手記、信件與通關紀錄都不受影響。',
            '使用後消耗 1 個回溯沙漏，重置無法復原。']) add(ul, 'li', '', t)
        if (pv.total > 0 && pv.books === 0) add(box, 'div', 'jrwarn', `⚠ 累積經驗不到 ${fmt(Math.ceil(pv.book / 2))}，這次不會返還任何勇者手記，但所有職業仍會重置為 JOB 1。`)
        const why = pv.total <= 0 ? RESET_WHY.nojob : pv.have < 1 ? RESET_WHY.noitem : pv.busy ? RESET_WHY.busy : !pv.room ? RESET_WHY.room : ''
        if (why) add(box, 'div', 'jrwarn', why)
        const tip = add(box, 'div', 'lgTip bad')
        const bar = add(box, 'div', 'jrbtns'), no = add(bar, 'button', 'btn', '取消'), ok = add(bar, 'button', 'btn big jrgo', '確認重置')
        ok.disabled = !!why; no.onclick = () => show('#info', false)
        ok.onclick = async () => {
            if (JR.busy || ok.disabled) return
            JR.busy = true; ok.disabled = true; ok.textContent = '回溯中…'; tip.textContent = ''
            let r
            try { r = await OLA.rpc('use_jobreset', { p_rev: pv.rev, p_books: pv.books }) } catch (x) { console.warn('use_jobreset', x); r = { ok: false, reason: noFn(x) ? 'old' : 'net' } }
            JR.busy = false
            if (r.ok) {
                ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); show('#info', false); renderGear(); jobHud(); refreshMenu(); NET.acc = Math.max(NET.acc, 0)
                jrFx(r.books | 0); gearToast(`時光回溯完成：所有職業回到 JOB 1，獲得勇者手記 ×${fmt(r.books)}` + (r.boxed ? `（背包放不下的 ${r.boxed} 格放進了暫存箱）` : '') + '。')
                return
            }
            if (r.reason === 'stale' || r.reason === 'changed') { show('#info', false); openJobReset('⚠ 你的資料在確認期間有變動，以下是最新的返還數量，請重新確認。'); return }
            ok.textContent = '確認重置'; ok.disabled = r.reason === 'noitem' || r.reason === 'nojob'
            tip.textContent = RESET_WHY[r.reason] || RESET_WHY.net
        }
    })
}
// 使用時的效果：沙漏在畫面中央翻轉、紫色光環擴散，手記從沙漏飛散
function jrFx(books) {
    const fx = document.createElement('div'); fx.className = 'jrfx'
    fx.innerHTML = `<div class="jrglow"></div><span class="jrhg" style="${icoPos(ITEMS.jobreset)}"></span>` + Array.from({ length: Math.min(8, Math.max(2, books)) }, (_, i) => `<span class="jrfly" style="${icoPos(ITEMS.jobbook)};--a:${i * 45 + 20}deg;--d:${(i * 0.06).toFixed(2)}s"></span>`).join('') + `<div class="jrtxt">時光回溯<small>勇者手記 ×${books.toLocaleString()}</small></div>`
    $('#town').appendChild(fx); setTimeout(() => fx.remove(), 2600)
    tone(392, 0.5, 'sine', 0.06, 400); tone(587, 0.4, 'triangle', 0.05, -200, 0.25); tone(784, 0.6, 'triangle', 0.05, 0, 0.55); tone(1175, 0.5, 'sine', 0.04, 0, 0.75)
}
// v1.1.1 堆疊合併：同一種可堆疊的道具（ITEMS[k].stack）合併成最少的格數，每格最多 stack 個（超過上限的拆成多格）；
// 總數不變，沿用原本實體的編號 u（由前往後），多出來的格子清掉。裝備、不可堆疊的道具原樣保留。伺服器 wh_move('tidy') 是同一套規則
function stackMerge(list) {
    const tot = {}, us = {}, out = []
    for (const o of list) { if (!o) continue; const I = ITEMS[o.k]; if (!I || !I.stack) continue; tot[o.k] = (tot[o.k] || 0) + instN(o); (us[o.k] = us[o.k] || []).push(o.u) }
    for (const o of list) {
        if (!o) continue; const I = ITEMS[o.k]
        if (!I || !I.stack) { out.push(o); continue }
        if (!(o.k in tot)) continue // 這種已經合併過了
        let n = tot[o.k]; delete tot[o.k]; const u = us[o.k].sort((a, b) => a - b)
        for (let i = 0; n > 0; i++) { const a = Math.min(n, I.stack); out.push({ ...o, u: i < u.length ? u[i] : ++save.uid, n: a }); n -= a }
    }
    return out
}
function sortBag() {
    const ord = (o) => { const I = ITEMS[o.k], s = GEAR_SLOTS.findIndex(([k]) => k.startsWith(I.slot || '~')); return (I.slot ? s : 50) * 1000 + (I.li != null ? 100 + I.li : I.ti != null ? 300 + I.ti : I.icon) }
    const a = stackMerge(save.bag).sort((x, y) => ord(x) - ord(y) || x.u - y.u); while (a.length < BAG_N) a.push(null)
    save.bag = a; boxClaim(); persist(); hideTip(); renderGear(); tone(700, 0.06, 'triangle', 0.05)
}
// 轉職：新職業穿不上的裝備，自動換成背包裡同欄位、新職業穿得上的裝備；沒有就收回背包。
// v1.1.1：先在副本上演練，背包空間不夠把全部不合法的裝備收回時，什麼都不動並回傳還缺幾格（不轉職、不留下不合法的裝備、不讓裝備消失）
function classGear(cls) {
    const bag = save.bag.slice(), eq = { ...save.eq }; let need = 0
    for (const [s] of GEAR_SLOTS) {
        const o = eq[s]; if (!o || canWear(ITEMS[o.k], cls)) continue
        const j = bag.findIndex((x) => x && ITEMS[x.k].slot === ITEMS[o.k].slot && canWear(ITEMS[x.k], cls))
        if (j >= 0) { eq[s] = bag[j]; bag[j] = o } else { const f = bag.indexOf(null); if (f >= 0) { bag[f] = o; eq[s] = null } else need++ }
    }
    if (need) return need
    save.bag = bag; save.eq = eq; return 0
}
// 轉職（所有轉職入口都走這裡）：成功回傳 true；背包放不下要卸下的裝備時不轉職，提示玩家先整理背包
function setClass(k) {
    if (k === save.cls) return true
    const need = classGear(k)
    if (need) { gearToast(`背包空間不足：轉職為${CLASSES[k].name}需要卸下 ${need} 件無法穿戴的裝備，請先空出 ${need} 格背包。`, true); return false }
    save.cls = k; return true
}
// 讀檔時的保險：身上有目前職業穿不上的裝備（舊版留下的、或別的裝置改了職業）就收回背包，背包滿了放暫存箱（不會消失）
function eqLegal() {
    const cls = clsOf(save.cls); let n = 0
    for (const [s] of GEAR_SLOTS) {
        const o = save.eq[s]; if (!o || canWear(ITEMS[o.k], cls)) continue
        const f = save.bag.indexOf(null)
        if (f >= 0) save.bag[f] = o; else if (save.box.length < BOX_N) save.box.push(o); else continue
        save.eq[s] = null; n++
    }
    return n
}
// 初心者補給箱：每個存檔領一次（既有玩家進城時也會收到）
function giftCheck() {
    if (save.gift.novice || !giveItem('nb_box')) return
    const pg = (POT && POT.gift) | 0; if (pg) giveItem('pot_r', pg) // 初心者禮包附送紅色治癒藥水（伺服器只在第一次領的那次存檔放行）
    save.gift.novice = 1; save.bagNew = true; persist()
    setTimeout(() => chatLine('sys', '', '🎁 巴洛克送來一個【初心者補給箱】' + (pg ? `和 ${pg} 瓶【紅色治癒藥水】` : '') + '！按右上角的「背包」（I）打開道具背包，點兩下補給箱領取金幣袋。'), 0)
}
{
    const wrap = $('#gearWrap'), slotOf = (e) => e.target.closest && e.target.closest('.slot')
    wrap.addEventListener('click', (e) => {
        const c = e.target.closest('[data-close]'); if (c) return toggleGear(c.dataset.close, false)
        const el = slotOf(e); if (!el) return
        el.blur(); initAudio()
        const key = el.dataset.k, now = performance.now()
        if (GW.lastK === key && now - GW.lastT < 420 && instAt(key)) { GW.lastK = ''; return gearAct(key) }
        GW.lastK = key; GW.lastT = now
        for (const x of wrap.querySelectorAll('.slot.sel')) x.classList.remove('sel')
        GW.sel = key; el.classList.add('sel'); showTip(key, el, true)
    })
    wrap.addEventListener('pointerover', (e) => { const el = slotOf(e); if (!el || e.pointerType !== 'mouse' || el.dataset.k === GW.sel) return; hideTip(); showTip(el.dataset.k, el, false) })
    wrap.addEventListener('pointerout', (e) => { if (slotOf(e) && e.pointerType === 'mouse' && !GW.sel) show('#tip', false) })
    $('#tip').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); const w2 = e.target.closest('[data-wh]'); if (b) gearAct(b.dataset.act); else if (w2) depotMove(w2.dataset.wh) })
    document.addEventListener('pointerdown', (e) => { if (GW.sel && !e.target.closest('.slot, #tip')) hideTip() })
    $('#btnBag').onclick = () => toggleGear('bag'); $('#btnEquip').onclick = () => toggleGear('eq'); $('#btnSort').onclick = sortBag
}
// 裝備視窗中間的角色（目前職業的待機動畫）
function heroPreview() {
    const c = $('#eqHero').getContext('2d'), spr = mySpr(), d = SPR[spr], n = nfOf(spr, 'idle')
    c.clearRect(0, 0, 112, 112); if (!atlOk(spr)) { want(heroG(spr)); return }
    c.imageSmoothingEnabled = false
    const fr = Math.floor(T.p.at * n * 1.25) % n
    blit(c, spr, fr, 56 - d.ax * d.s, 84 - d.ay * d.s, d.s)
}
// 戰鬥 HUD 的 HP 條：每一幀核對，數值有變才動 DOM（受傷、回血、最大生命改變都即時反映；觀戰時顯示對方的）
// ───────────────────────── 治癒藥水（自動喝水） ─────────────────────────
// 藥水是伺服器管理的道具：在莉娜的道具商店用金幣買（shop_buy），放在背包裡帶出征。戰鬥中沒有手動按鈕，
// 依「設定 → 自動喝水」的門檻自動喝（共用冷卻 POT.cd 秒，一次一瓶，治癒量高的優先；不打斷任何動作，也沒有無敵）。
// 戰鬥中不送任何請求：喝掉的數量記在 G.pot.used，跟著結算（run_settle 的 p_pots）、戰鬥檢查點與原本就會送的掉落請求（run_drop）回報，
// 伺服器在結算時從背包扣除（最多扣到背包實際有的數量）；死亡、撤退、通關都一樣，沒喝的全部留著。
function potInit() {
    G.pot = null; PH.key = ''
    if (!G.gearOn || G.ghost || G.demo) { potHud(); return }
    const have = {}, used = {}, got = {}; for (const k of POT.list) { have[k] = bagCount(k); used[k] = 0; got[k] = 0 }
    G.pot = { have, used, got, cd: 0, set: setOf().pot } // got：這場從精英身上撿到的（已加進 have）
    potHud()
}
function potUsed() { const P = G && G.pot; if (!P) return null; let o = null; for (const k of POT.list) if (P.used[k] > 0) (o = o || {})[k] = P.used[k]; return o }
function potGot() { const P = G && G.pot; if (!P || !P.got) return null; let o = null; for (const k of POT.list) if (P.got[k] > 0) (o = o || {})[k] = P.got[k]; return o }
// 掉落請求順便回報：用掉的（p_pots）與撿到的（p_pgot）。伺服器只承認它自己擲出來的數量以內
const potArg = (a) => { const u = potUsed(), g2 = potGot(); if (u) a.p_pots = u; if (g2) a.p_pgot = g2; return a }
// 本機結算（伺服器沒有 run_* 函式時的備援）：撿到的先抵用掉的，多的放進背包、不夠的從背包扣
function potTakeLocal(u, got) { for (const k of POT.list) { const n = ((u && u[k]) | 0) - ((got && got[k]) | 0); if (n > 0) takeItem(k, Math.min(n, bagCount(k))); else if (n < 0) lootStore(k, -n) } }
// 菁英掉落的藥水（伺服器擲骰的結果，或本機備援）：掉在地上，撿到才算
function potDrop(pt, x, y) { if (!G.pot || G.over || !Array.isArray(pt) || !ITEMS[pt[0]] || !(pt[1] > 0)) return; dropAdd({ type: 'potion', k: pt[0], n: pt[1] | 0, x: x + rnd(-30, 30), y: y + rnd(-24, 24), t: 0 }); if (G.stat) G.stat.pd[pt[0]] = (G.stat.pd[pt[0]] | 0) + (pt[1] | 0) }
function potPick(it) {
    const P = G.pot, k = it.k; if (!P || !ITEMS[k] || !(P.have[k] >= 0)) return
    const n = it.n | 0; P.have[k] += n; P.got[k] += n; if (G.stat) G.stat.pp[k] = (G.stat.pp[k] | 0) + n
    addNum(G.p.x, G.p.y - 60, ITEMS[k].name.slice(0, 2) + '藥水 +' + n, POT_FX[k][1], true); tone(POT_FX[k][2] * 1.5, 0.08, 'triangle', 0.05); tone(POT_FX[k][2] * 2, 0.12, 'triangle', 0.04, 0, 0.06)
    potHud()
}
function potTick(dt) {
    const P = G.pot, p = G.p
    if (P.cd > 0) { P.cd -= dt; if (P.cd <= 0) potHud(); else return }
    if (p.dead || G.won || G.over || p.hp >= p.maxHp) return
    const pct = (p.hp / p.maxHp) * 100
    for (const k of POTK) {
        const s = P.set[k]; if (!s[0] || pct > s[1] || P.have[k] - P.used[k] <= 0) continue
        const h = POT.heal[k], fx = POT_FX[k]
        P.used[k]++; P.cd = POT.cd; p.hp = Math.min(p.maxHp, p.hp + h)
        addNum(p.x, p.y - 62, '+' + h, fx[1])
        sprFx(fx[0], p.x, p.y - 26, 0.5, { fol: 1, oy: -26, s: 2 }); tone(fx[2], 0.11, 'sine', 0.035, 180)
        potHud(); return
    }
}
// HUD：三種藥水的剩餘數量與冷卻。只在數量、冷卻狀態改變時動到畫面
const PH = { key: '' }
function potHud() {
    const el = $('#potbox'), P = G && G.pot; if (!el) return
    if (!P) { if (PH.key !== 'off') { PH.key = 'off'; el.classList.add('hidden') } return }
    const key = POT.list.map((k) => P.have[k] - P.used[k]).join(',') + (P.cd > 0 ? 'c' : '') + POT.list.map((k) => P.set[k][0]).join('')
    if (key === PH.key) return
    PH.key = key
    el.innerHTML = POT.list.map((k) => { const n = P.have[k] - P.used[k]; return `<span class="pc${n > 0 ? '' : ' out'}${P.set[k][0] ? '' : ' off'}" title="${ITEMS[k].name}"><i class="ico" style="${icoPos(ITEMS[k])}"></i><b>${n > 999 ? '999+' : n}</b></span>` }).join('')
    el.classList.remove('hidden'); el.classList.toggle('cd', P.cd > 0)
    if (P.cd > 0) { el.style.setProperty('--cd', P.cd.toFixed(2) + 's'); el.classList.remove('run'); void el.offsetWidth; el.classList.add('run') }
}
// 結算畫面：這場喝掉的藥水與折合的金幣
function potStat() {
    const u = potUsed(), gt = potGot(); if (!u && !gt) return ''
    const row = (o, lb) => { if (!o) return ''; let g = 0; const t = POT.list.filter((k) => o[k]).map((k) => { g += o[k] * POT.buy[k]; return ITEMS[k].name.slice(0, 2) + ' ×' + o[k] }).join('、'); return `<div><span>${lb}</span><b>${t}（約 ◉ ${g.toLocaleString()}）</b></div>` }
    return row(u, '消耗藥水') + row(gt, '撿到藥水')
}
// 設定視窗的「自動喝水」區塊
function potSetHtml(c) {
    if (!gearOn()) return ''
    const P = G && G.pot && BATTLE_ST[state] ? G.pot : null
    return '<div class="potset"><div class="pt">🧪 自動喝水<small>生命低於設定的比例時自動喝藥水（1 秒一瓶）。同時符合時先喝治癒量高的，喝完再換下一種。</small></div>'
        + POTK.map((k) => { const s = c.pot[k], I = ITEMS[k], n = P ? P.have[k] - P.used[k] : bagCount(k)
            return `<div class="prow${s[0] ? '' : ' off'}" data-pot="${k}"><label class="pon"><input type="checkbox"${s[0] ? ' checked' : ''} aria-label="啟用${I.name}"><i class="ico" style="${icoPos(I)}"></i><span>${I.name}<small>回復 ${POT.heal[k]}・持有 ${n}</small></span></label><span class="sv">${s[1]}%</span><input type="range" min="5" max="95" step="5" value="${s[1]}" style="--p:${s[1]}%" aria-label="${I.name}的生命門檻"></div>` }).join('')
        + '</div>'
}
function potSetBind(body) {
    for (const row of body.querySelectorAll('[data-pot]')) {
        const k = row.dataset.pot, ck = row.querySelector('input[type=checkbox]'), rg = row.querySelector('input[type=range]')
        const put = () => { const c = setOf().pot; c[k] = [ck.checked ? 1 : 0, +rg.value]; setPut('pot', c); if (G && G.pot) { G.pot.set = setOf().pot; potHud() } }
        ck.onchange = () => { row.classList.toggle('off', !ck.checked); put(); persist() }
        rg.oninput = () => { rg.style.setProperty('--p', rg.value + '%'); row.querySelector('.sv').textContent = rg.value + '%'; put() }
        rg.onchange = () => persist()
    }
}
// 莉娜的道具商店：治癒藥水（可一次買多瓶；v1.4.6 加 +100，上限仍是 POT.max）。購買由伺服器結算（shop_buy）
const POT_BUY = { busy: false, n: {} }
function potStore(body, add) {
    if (!gearOn()) return
    for (const k of POT.list) {
        const I = ITEMS[k], price = POT.buy[k], row = add(body, 'div', 'sitem pbuy'), ic = add(row, 'i', 'ico'); ic.style.cssText = icoPos(I)
        const t = add(row, 'div', 'txt', I.name); add(t, 'small', '', `回復 ${POT.heal[k]} 生命・單價 ◉ ${price}・持有 ${bagCount(k)}`)
        const qty = add(row, 'div', 'qty'), cur = () => clamp(POT_BUY.n[k] | 0 || 10, 1, POT.max)
        const b = document.createElement('button'); b.className = 'btn'
        const sync = () => { const n = cur(); num.textContent = '×' + n; b.textContent = '◉ ' + (n * price).toLocaleString(); b.disabled = POT_BUY.busy || save.gold < n * price }
        for (const d of [-10, -1]) { const m = add(qty, 'button', 'qb', String(d)); m.onclick = () => { POT_BUY.n[k] = clamp(cur() + d, 1, POT.max); sync() } }
        const num = add(qty, 'span', 'qn')
        for (const d of [1, 10, 100]) { const m = add(qty, 'button', 'qb' + (d === 100 ? ' q100' : ''), '+' + d); m.onclick = () => { POT_BUY.n[k] = clamp(cur() + d, 1, POT.max); sync() } }
        row.appendChild(b); sync()
        b.onclick = async () => {
            const n = cur(); if (POT_BUY.busy || save.gold < n * price) return
            POT_BUY.busy = true; b.disabled = true; initAudio()
            const r = forgeAcct() ? await townRpc('shop_buy', { p_k: k, p_n: n }) : potBuyLocal(k, n)
            POT_BUY.busy = false
            if (r.ok) { coinSfx(); save.bagNew = true; gearToast(`購買【${I.name}】×${n}，花費 ◉ ${(r.price | 0).toLocaleString()}，已放進背包。`) } else gearToast(TOWN_WHY[r.reason] || '購買失敗，請再試一次。', true)
            refreshMenu(); renderGear(); if (!$('#info').classList.contains('hidden') && $('#infoTitle').textContent === '道具商店') openStore()
        }
    }
}
function potBuyLocal(k, n) { // 沒有連上帳號伺服器時的備援（本機開發）：和伺服器同一套規則
    const price = POT.buy[k] * n; if (save.gold < price) return { ok: false, reason: 'gold' }
    if (bagRoom(k) < n) return { ok: false, reason: 'full' }
    giveItem(k, n); save.gold -= price; persist(); return { ok: true, price, n }
}
const HPH = { txt: '', w: -1, low: null }
function hpHud() {
    const p = G.p, mx = Math.max(1, Math.round(p.maxHp)), hp = clamp(Math.ceil(p.hp - 1e-6), 0, mx), txt = hp + ' / ' + mx, w = Math.round(clamp(p.hp / p.maxHp, 0, 1) * 1000)
    if (txt !== HPH.txt) { HPH.txt = txt; $('#hptext').textContent = 'HP ' + txt }
    if (w !== HPH.w) { HPH.w = w; $('#hpfill').style.width = (w * 0.0916).toFixed(2) + '%' }
    const low = w < 300 && w > 0; if (low !== HPH.low) { HPH.low = low; $('#hpbar').classList.toggle('low', low) }
}

function interact() { if (state === 'town' && T.near && !townBusy()) { initAudio(); tone(880, 0.1, 'sine', 0.06, 300); if (!Q.talk(T.near)) T.near.fn() } }
function enterTown(fromBattle) {
    if (!loaded || acctBlocked()) return
    if (!fromBattle && newLogin() && lgPhase() !== 'ready') return
    if (BETA && !isTester()) { acctNote('這是 v' + BUILD + ' 測試版，只開放測試玩家。請用測試帳號登入，或回到正式版遊玩。', 8000); return }
    initAudio()
    if (!save.name) { save.name = '勇者' + String(1000 + ((Math.random() * 9000) | 0)); persist() }
    const p = T.p
    if (fromBattle) { p.x = 425 + rnd(-50, 50); p.y = 1160 + rnd(-15, 15); p.dir = 4; p.fa = -Math.PI / 2 }
    else { p.x = 950 + rnd(-90, 90); p.y = 745 + rnd(-10, 25); p.dir = 0; p.fa = Math.PI / 2 }
    p.moving = false; joyStop(); T.near = null; show('#btnAct', false)
    state = 'town'; setAtmos(null); themeFree() // 換色後的怪物圖只在戰鬥中用：回城就放掉
    hideTitle(); show('#over', false); show('#pause', false); show('#hud', false); show('#levelup', false); show('#shop', false); show('#info', false); show('#job', false); show('#exped', false); show('#forge', false); show('#mail', false); show('#depot', false); show('#gshop', false); show('#stall', false); stallPlaceEnd(); STALL.mode = ''; show('#town', true)
    const rf = metaRefund(); boxClaim()
    tfSync(); tfPvStop(); awSync()
    if (RAID) RAID.town()
    playBgm('menu'); netStart(); townHud(); gmHud(); if (!Q.hold()) giftCheck(); hideTip(); renderGear(); jobHud(); mailHud(); mailPoll(true); stallHud(); stallPoll(true); v101Leave(); v101Hud(); setTimeout(runRecover, 1500)
    if (rf) { refreshMenu(); setTimeout(() => gearToast(`王國強化已改為「裝備強化」：先前強化花費的 ◉ ${rf} 金幣已全數退還。到鐵匠葛倫那裡強化你的裝備吧！`), 0) }
    if (fromBattle && jobOn() && G && !G.ghost && G.jobLv0 && jobRec(G.cls).lv > G.jobLv0) { const r = jobRec(G.cls), l0 = G.jobLv0; G.jobLv0 = r.lv; setTimeout(() => chatLine('sys', '', `✦ ${CLASSES[G.cls].name} JOB 等級提升：Lv ${l0} → Lv ${r.lv}！獲得技能點，點右上角的「技能」（K）到技能樹配點。`), 0) }
    if (!T.greeted && newsUnread()) setTimeout(() => chatLine('sys', '', `📜 遊戲已更新到 v${NEWS[0].v}「${NEWS[0].title}」——點右上角的「公告」看看有什麼新內容。`), 0)
    if (SEASON.wiped && !SEASON.told) { SEASON.told = true; setTimeout(() => chatLine('sys', '', '📜 封測新版：所有角色資料已重新開始。這台裝置上的舊進度已封存，無法轉移到新角色。'), 0) }
    if (fromBattle) setTimeout(bindTip, 2500) // 訪客：溫和提醒綁定 Google（最多每 7 天一次）
    if (!T.greeted) { T.greeted = true; chatLine('sys', '', `歡迎來到奧蘭德中央村。找水池旁的討伐官巴洛克接委託出征；告示板的勇者榜是 JOB 排行榜，旁邊的千里魔鏡可以觀看正在出征的勇者。${hasTouch ? '點下方輸入框' : '按 Enter '}可以聊天。`) }
    Q.emit('town', fromBattle)
}
function updateTown(dt) {
    const p = T.p; p.at += dt; if (p.sayT > 0) p.sayT -= dt
    let mx = 0, my = 0, l = 0
    if (!townBusy()) [mx, my, l] = readMove()
    p.moving = l > 0.05
    if (p.moving) { p.fa = Math.atan2(my, mx); p.dir = dirOf(mx, my); p.x += mx * 178 * dt; p.y += my * 178 * dt }
    const push = (ox, oy, r) => { const dx = p.x - ox, dy = (p.y - oy) * 1.6, d = Math.hypot(dx, dy) || 0.01, min = r + 10; if (d < min) { p.x += (dx / d) * (min - d); p.y += (dy / d) * (min - d) / 1.6 } }
    for (const o of TOWN_OBJ) if (o.t.r) push(o.x, o.y, o.t.r)
    for (const a of ARCH_POSTS) push(a[0], a[1], 10)
    if (wenOn()) { updateWen(dt); push(WEN.x, WEN.y, 6) }
    for (const n of NPCS) { if (!npcOn(n)) continue; push(n.x, n.y, 6); n.dir = Math.hypot(p.x - n.x, p.y - n.y) < 210 ? dirOf(p.x - n.x, p.y - n.y) : 0 }
    awTownTick()
    const sNear = stallTick(p, push) // 擺攤：攤位的碰撞、選位預覽；回傳走近的攤位
    p.x = clamp(p.x, 24, TW - 24); p.y = clamp(p.y, 70, TH - 16)
    for (const o of NET.others.values()) {
        o.at += dt; if (o.sayT > 0) o.sayT -= dt
        const dx = o.tx - o.x, dy = o.ty - o.y, d2 = dx * dx + dy * dy
        if (d2 > 160000) { o.x = o.tx; o.y = o.ty } else { const k = Math.min(1, dt * 9); o.x += dx * k; o.y += dy * k }
        o.walk = o.moving || d2 > 16
    }
    let near = null, bd = 1e9
    for (const q of POI) { if (!npcOn(q)) continue; const d = Math.hypot(p.x - q.x, p.y - q.y); if (d < q.r && d < bd) { bd = d; near = q } }
    if (STALL.place) near = null; else if (sNear && (!near || near.k !== 5)) near = sNear // NPC 優先；選位中不觸發其他互動
    if (near !== T.near) { T.near = near; if (near && near.lines) sayPick(near, near.lines()); const b = $('#btnAct'); if (near) b.textContent = Q.act(near) || near.act; show('#btnAct', !!near) }
    T.hudAcc += dt; if (T.hudAcc > 0.5) { T.hudAcc = 0; townHud() }
    if (GW.eq) heroPreview()
    mirTick(dt) // 千里魔鏡開著的時候每秒更新出征名單（只用大廳的狀態，不另外連線）
}
const NPC_S = 1.12 // NPC 圖是 64px，站姿約 60px 高；放大一點和 96px 圖格的玩家角色等高
// 所有城鎮 NPC 的頭頂都在腳底上方約 66px，和玩家（騎士 67、法師 60）一樣高：64px 的 NPC 59×1.12；班洛 88×0.75；酷酷虎 73×0.904；文老爸 69×WEN_S
const WEN_S = 0.957
const FONT = '"Noto Serif TC", "Microsoft JhengHei", "PingFang TC", sans-serif'
function tagText(txt, x, y, color, size = 13) {
    ctx.font = `bold ${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(txt, x, y); ctx.fillStyle = color; ctx.fillText(txt, x, y)
}
function rrect(x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h) }
function bubble(txt, x, y) {
    ctx.font = `13px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
    const lines = []; let cur = ''
    for (const ch of txt) { if (ctx.measureText(cur + ch).width > 170 && cur && !'…，。！？、～）」'.includes(ch)) { lines.push(cur); cur = ch } else cur += ch }
    if (cur) lines.push(cur)
    let w = 0; for (const s of lines) w = Math.max(w, ctx.measureText(s).width)
    const bw = w + 16, bh = lines.length * 17 + 8, bx = clamp(x - bw / 2, 4, W - bw - 4), by = Math.max(4, y - bh)
    ctx.fillStyle = 'rgba(255,250,235,0.94)'; rrect(bx, by, bw, bh, 7); ctx.fill()
    ctx.strokeStyle = 'rgba(60,40,10,0.7)'; ctx.lineWidth = 1.5; ctx.stroke()
    ctx.fillStyle = '#2a1c0a'; lines.forEach((s, i) => ctx.fillText(s, bx + bw / 2, by + 17 + i * 17))
}
function drawJoy() {
    if (!joy.on) return
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(joy.ox, joy.oy, 46, 0, TAU); ctx.stroke()
    let jx = joy.x - joy.ox, jy = joy.y - joy.oy; const jl = Math.hypot(jx, jy); if (jl > 46) { jx *= 46 / jl; jy *= 46 / jl }
    ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.beginPath(); ctx.arc(joy.ox + jx, joy.oy + jy, 20, 0, TAU); ctx.fill()
}
// 千里魔鏡的鏡面微光：有勇者在出征（可以觀看）時亮一些
function mirrorGlow(o) {
    let n = 0; for (const q of NET.others.values()) if (q.st && q.sv) n++
    const t = performance.now() / 1000, a = (n ? 0.32 : 0.14) + Math.sin(t * (n ? 2.6 : 1.4)) * (n ? 0.12 : 0.05), cx = o.x, cy = o.y - 102 * MIRROR_S, S = MIRROR_S
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = Math.max(0, a)
    const g = ctx.createRadialGradient(cx, cy, 2 * S, cx, cy, 34 * S); g.addColorStop(0, 'rgba(170,225,255,0.9)'); g.addColorStop(1, 'rgba(90,160,255,0)')
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(cx, cy, 26 * S, 36 * S, 0, 0, TAU); ctx.fill(); ctx.restore()
}
// 噴水池的水流（純裝飾、只在用戶端）：保留原圖，只在圖上的水柱、水盆畫程式化的流動。
// 低成本原則：沒有新圖、沒有額外畫布；物件池在載入時一次建好（不會因進出副本累積）；
// 狀態每秒只更新 15 次（像素風的低幀動畫），畫面外、副本中、背景分頁（rAF 停止）都不更新也不畫。
// 座標是噴水池原圖（236×236）上的像素位置，取自圖上的藍色水柱。
const FTN = {
    on: true, hz: 15, acc: 0, last: 0, t: 0, ticks: 0,
    // 水柱（原圖座標）：起點、控制點、終點；up = 上層（噴口 → 上盆），下層 = 上盆邊緣 → 下方水池
    jets: [[112, 40, 103, 44, 103, 63], [117, 40, 119, 50, 119, 70], [117, 40, 127, 44, 128, 63],
        [90, 75, 87, 84, 90, 100], [99, 80, 98, 90, 101, 99], [127, 81, 130, 90, 128, 100], [137, 75, 141, 84, 139, 100]],
    land: [[103, 64, 0], [119, 70, 0], [128, 64, 0], [90, 101, 1], [101, 100, 1], [128, 101, 1], [139, 100, 1]], // 水花落點（1 = 下方大水池，會起漣漪）
    drops: Array.from({ length: 28 }, () => ({ x: 0, y: 0, vx: 0, vy: 0, fy: 0, a: 0 })), // 水滴／水花（固定 28 顆）
    rings: Array.from({ length: 6 }, () => ({ x: 0, y: 0, r: 0, a: 0 })), // 漣漪
    glint: Array.from({ length: 4 }, (_, i) => ({ x: 0, y: 0, w: 0, ph: i * 1.7 })), // 水面反光
    dash: [2, 4], none: []
}
for (const g of FTN.glint) ftnGlint(g)
function ftnSpawn(x, y, vx, vy, fy) {
    for (const d of FTN.drops) if (d.a <= 0) { d.x = x; d.y = y; d.vx = vx; d.vy = vy; d.fy = fy; d.a = 1; return }
}
function ftnGlint(g) { const a = Math.random() * TAU, r = Math.sqrt(Math.random()) * 0.82; g.x = 115 + Math.cos(a) * 40 * r; g.y = 107 + Math.sin(a) * 8 * r; g.w = 2 + (Math.random() * 4 | 0) }
function ftnStep(h) {
    const F = FTN, lite = QL.lvl >= 2; F.t += h; F.ticks++
    // 噴口頂端：持續往上冒、往兩側落進上盆的小水滴
    if (Math.random() < (lite ? 0.45 : 0.9)) ftnSpawn(114 + rnd(-1, 2), 38, rnd(-16, 16), rnd(-34, -18), 62)
    // 落點的水花：小小地往上濺，落回水面就消失
    for (const L of F.land) if (Math.random() < (lite ? 0.12 : 0.26)) ftnSpawn(L[0] + rnd(-2, 2), L[1] - 1, rnd(-10, 10), rnd(-26, -12), L[1])
    // 下方水池的漣漪：在落點附近輪流擴散
    if (Math.random() < 0.3) for (const r of F.rings) if (r.a <= 0) { const L = F.land[3 + (Math.random() * 4 | 0)]; r.x = L[0] + rnd(-2, 2); r.y = L[1] + 3; r.r = 1.5; r.a = 1; break }
    for (const d of F.drops) {
        if (d.a <= 0) continue
        d.vy += 150 * h; d.x += d.vx * h; d.y += d.vy * h
        if (d.vy > 0 && d.y >= d.fy) d.a = 0
    }
    for (const r of F.rings) if (r.a > 0) { r.r += 9 * h; r.a -= 0.75 * h }
    for (const g of F.glint) { g.ph += h * 1.6; if (g.ph > TAU) { g.ph -= TAU; ftnGlint(g) } }
}
// 畫在噴水池原圖的上面（y 排序裡緊接在噴水池之後，前後遮擋和原圖一致）
function fountainFx(o) {
    const F = FTN; if (!F.on) return
    const now = performance.now() / 1000, gap = now - F.last; F.last = now
    if (gap > 0.5) F.acc = 0; else F.acc += gap // 剛回到畫面（副本回來、背景回來、走回廣場）：不補算錯過的時間
    let n = 0, h = 1 / F.hz; while (F.acc >= h && n < 2) { F.acc -= h; n++; ftnStep(h) }
    if (F.acc > h) F.acc = 0
    const ox = o.x - o.t.ax, oy = o.y - o.t.ay, t = F.ticks
    ctx.save(); ctx.translate(ox, oy)
    // 水柱：沿著原圖的水柱畫往下流動的亮紋（虛線位移 = 水往下流）
    ctx.lineCap = 'round'; ctx.setLineDash(F.dash); ctx.strokeStyle = '#eefbff'; ctx.lineWidth = 1.3
    for (let i = 0; i < F.jets.length; i++) {
        const j = F.jets[i]; ctx.lineDashOffset = -(t * (i < 3 ? 0.9 : 1.2) + i * 2.3); ctx.globalAlpha = i < 3 ? 0.55 : 0.7
        ctx.beginPath(); ctx.moveTo(j[0], j[1]); ctx.quadraticCurveTo(j[2], j[3], j[4], j[5]); ctx.stroke()
    }
    ctx.setLineDash(F.none)
    // 漣漪：壓扁的橢圓，越擴越淡
    ctx.strokeStyle = '#d9f4ff'; ctx.lineWidth = 0.9
    for (const r of F.rings) {
        if (r.a <= 0) continue
        ctx.globalAlpha = r.a * 0.6; ctx.beginPath(); ctx.ellipse(r.x, r.y, r.r, r.r * 0.32, 0, 0, TAU); ctx.stroke()
    }
    // 水面反光：短短的亮線緩慢明滅
    ctx.fillStyle = '#ffffff'
    for (const g of F.glint) { const a = Math.sin(g.ph * 0.5); if (a <= 0.05) continue; ctx.globalAlpha = a * 0.55; ctx.fillRect(Math.round(g.x), Math.round(g.y), g.w, 1) }
    // 水滴與水花：整數像素的小方塊
    ctx.fillStyle = '#f4fdff'; ctx.globalAlpha = 0.9
    for (const d of F.drops) if (d.a > 0) ctx.fillRect(Math.round(d.x), Math.round(d.y), 1.5, 1.5)
    ctx.restore()
}
// ── 場景生命感（城鎮與副本的環境小動畫）：同噴水池的低資源原則，而且多半是「無狀態」的——
//    位置只由時間與編號算出來（不建立物件、沒有物件池），只在那個物件真的被畫出來時才算，所以畫面外、別的場景、背景分頁都是零成本。
//    時間每秒只前進 15 格（像素風的低幀動畫）；城鎮用真實時間，副本用戰鬥時間（暫停時一起停）。
const SCN = {
    on: true, hz: 15, grad: {}, night: 0,
    sway: new Set(['oak1', 'oak2', 'pine', 'pinegrove', 'grove1', 'grove2', 'blossom']), // 會隨風輕擺的樹（岩石、建築不動）
    // 煙囪（原圖座標：煙囪口中心 x、頂端 y）
    smoke: { house1: [[72, 15]], house2: [[81, 16]], house3: [[128, 16]], shop: [[142, 29]], hall: [[112, 53], [195, 61]] },
    // 風車：新的原圖（拿掉扇葉的風車本體＋左上角一片扇葉的樣板，見 tools/windmill_body.py）
    mill: { hx: 129, hy: 104, sail: [2, 2, 26, 64], body: [56, 40, 222, 250], gap: 26 },
    // 城鎮的蝴蝶：在花叢、花樹附近繞
    fly: [[470, 440, '#fff3d6'], [1262, 540, '#ffd75a'], [640, 975, '#f7b0cf'], [1752, 1060, '#fff3d6'], [612, 470, '#ffd75a'], [1070, 1150, '#f7b0cf'], [300, 1000, '#fff3d6']],
    // 墓穴：火盆的火焰中心、骷髏燭台的燭芯（原圖座標）
    brazier: [64, 62], wicks: [[36, 9], [44, 11], [54, 7], [65, 14], [72, 8], [81, 13], [86, 25], [27, 21], [53, 23], [38, 29], [74, 30], [62, 38]]
}
const scnNow = () => Math.floor(performance.now() / 1000 * SCN.hz) / SCN.hz
const scnQ = (t) => Math.floor(t * SCN.hz) / SCN.hz
// 柔光：每種顏色只建立一次半徑 1 的放射漸層（最多 3～4 種），用縮放畫成各種大小，不在每幀建立漸層
function scnGlow(x, y, rx, ry, c, a) {
    let g = SCN.grad[c]
    if (!g) { g = SCN.grad[c] = ctx.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(${c},0.9)`); g.addColorStop(0.45, `rgba(${c},0.35)`); g.addColorStop(1, `rgba(${c},0)`) }
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.translate(x, y); ctx.scale(rx, ry)
    ctx.globalAlpha = a; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill()
    ctx.restore()
}
// 樹：以樹根為軸，用斜切（skew）讓樹冠左右輕擺 1～2px；和原本一樣只畫一次 drawImage
function scnTree(im, x, y, ax, ay, w, h, t) {
    const k = Math.sin(t * 1.25 + x * 0.013 + y * 0.007) * 0.0075 + Math.sin(t * 2.9 + x * 0.05) * 0.0025
    ctx.save(); ctx.translate(x, y); ctx.transform(1, 0, k, 1, 0, 0); ctx.drawImage(im, -ax, -ay, w, h); ctx.restore()
}
// 煙囪的炊煙：每根 6 團，往上飄、往右偏、漸大漸淡
function scnSmoke(list, ox, oy, t) {
    ctx.fillStyle = '#e9e4da'
    for (let c = 0; c < list.length; c++) {
        const cx = ox + list[c][0], cy = oy + list[c][1]
        for (let i = 0; i < 6; i++) {
            const ph = (t * 0.16 + i / 6 + c * 0.37 + ox * 0.001) % 1, s = 4 + ph * 8
            ctx.globalAlpha = 0.62 * (1 - ph) * Math.min(1, ph * 8)
            ctx.fillRect(Math.round(cx + ph * 14 + Math.sin(t * 1.3 + i * 2.1) * 1.5 - s / 2), Math.round(cy - 2 - ph * 40 - s / 2), s, s)
        }
    }
    ctx.globalAlpha = 1
}
// 風車：本體＋4 片扇葉繞軸心慢慢轉（扇葉是同一張圖左上角的樣板，轉 4 次畫）
function scnMill(im, o, t) {
    const M = SCN.mill, ox = o.x - o.t.ax, oy = o.y - o.t.ay, b = M.body, s = M.sail
    ctx.drawImage(im, b[0], b[1], b[2] - b[0], b[3] - b[1], ox + b[0], oy + b[1], b[2] - b[0], b[3] - b[1])
    ctx.save(); ctx.translate(ox + M.hx, oy + M.hy); ctx.scale(0.94, 0.86) // 微微側向、略為壓扁，和原圖的透視一致
    const a0 = t * 0.55
    for (let i = 0; i < 4; i++) {
        ctx.save(); ctx.rotate(a0 + i * Math.PI / 2)
        ctx.fillStyle = '#5a3418'; ctx.fillRect(-1.5, -M.gap - s[3] + 4, 3, s[3] + M.gap - 4) // 木桿
        ctx.drawImage(im, s[0], s[1], s[2], s[3], -s[2] / 2, -M.gap - s[3], s[2], s[3])
        ctx.restore()
    }
    ctx.fillStyle = '#6a3a1c'; ctx.beginPath(); ctx.arc(0, 0, 5.5, 0, TAU); ctx.fill() // 軸心
    ctx.fillStyle = '#c9805a'; ctx.beginPath(); ctx.arc(-1, -1, 2.6, 0, TAU); ctx.fill()
    ctx.restore()
}
// 蝴蝶：繞著花叢飛，2 幀拍翅（城鎮，畫在所有物件之上）
function scnFlies(L, Tp, vw, vh, t) {
    const n = Math.ceil((QL.lvl >= 2 ? 4 : SCN.fly.length) * (DN.on ? DN.day : 1)) // 黃昏起一隻一隻飛走，清晨再回來
    for (let i = 0; i < n; i++) {
        const f = SCN.fly[i], x = f[0] + Math.sin(t * 0.31 + i * 1.9) * 46 + Math.sin(t * 1.07 + i) * 12, y = f[1] - 26 + Math.cos(t * 0.23 + i * 1.3) * 22 + Math.sin(t * 2.3 + i) * 5
        if (x < L - 10 || x > L + vw + 10 || y < Tp - 10 || y > Tp + vh + 10) continue
        const up = ((t * SCN.hz + i) | 0) % 2, w = up ? 1.5 : 3.5
        ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.fillRect(Math.round(x) - 1, Math.round(y) + 26, 2, 1) // 地上的小影子
        ctx.fillStyle = f[2]; ctx.fillRect(Math.round(x - w), Math.round(y) - (up ? 1 : 0), w * 2 + 1, up ? 3 : 2)
        ctx.fillStyle = '#3a2a1a'; ctx.fillRect(Math.round(x), Math.round(y) - 1, 1, 3)
    }
}
// 副本的地圖物件動畫（畫完物件原圖之後呼叫；o.t 是物件種類）
function scnProp(o, F, t) {
    const ty = o.t.img, h = o.t.h || o.t.w, ox = o.x - o.t.w / 2, oy = o.y - h * o.t.base, lite = QL.lvl >= 2
    if (ty === 'cp_brazier') { // 冥火火盆：火光明滅＋往上飄的火星
        const c = (F.amb && F.amb.c) || '120,255,190', fl = 0.75 + Math.sin(t * 7.3 + o.x) * 0.15 + Math.sin(t * 13.1) * 0.1
        scnGlow(ox + SCN.brazier[0], oy + SCN.brazier[1], 62 * fl, 54 * fl, c, 0.55 * fl)
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = `rgb(${c})`
        for (let i = 0, n = lite ? 3 : 6; i < n; i++) {
            const ph = (t * 0.7 + i / n + o.y * 0.003) % 1
            ctx.globalAlpha = 0.95 * (1 - ph * ph); ctx.fillRect(Math.round(ox + 64 + (hash(i, 5, 3) - 0.5) * 30 + Math.sin(t * 3 + i * 2) * 3 * ph), Math.round(oy + 34 - ph * 52), 2, 2)
        }
        ctx.restore()
    } else if (ty === 'cp_candles') { // 骷髏燭台：每根蠟燭各自閃爍
        const c = (F.amb && F.amb.c) || '120,255,190'
        scnGlow(ox + 56, oy + 22, 46, 32, c, 0.4 + Math.sin(t * 5.1 + o.x) * 0.08)
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = '#f2ffd8'
        for (let i = 0; i < SCN.wicks.length; i++) {
            const w = SCN.wicks[i], a = 0.45 + 0.55 * Math.abs(Math.sin(t * (6 + (i % 4)) + i * 1.7))
            ctx.globalAlpha = a; ctx.fillRect(ox + w[0] - 1, oy + w[1] - 2, 2, 3)
        }
        ctx.restore()
    } else if (!F.tint && SCN.night > 0 && G.dg && G.dg.id === 'goblin' && SCN.sway.has(ty)) { // 邊境之夜（普通）的螢火蟲：天黑之後在樹冠周圍飄
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = '#d8ff8a'
        for (let i = 0, n = lite ? 1 : 3; i < n; i++) {
            const s = hash(o.x | 0, o.y | 0, 40 + i), b = Math.sin(t * (1.6 + s) + s * 9)
            if (b < 0.1) continue
            ctx.globalAlpha = b * 0.9 * SCN.night
            ctx.fillRect(Math.round(o.x + Math.sin(t * 0.5 + s * 7) * o.t.w * 0.38), Math.round(o.y - h * 0.32 + Math.cos(t * 0.37 + s * 5) * h * 0.22), 2, 2)
        }
        ctx.restore()
    }
}
// ── 村莊日夜循環（Beta）：所有玩家共用同一個時間基準（伺服器時間 = 本機時間 + 重啟查詢順便量到的 RS.skew），在用戶端算出現在的天色，
//    不發任何額外請求、不同步光影。一輪 20 分鐘：白天 9 分、黃昏 2 分、夜晚 7 分、清晨 2 分，各階段之間連續漸變。
//    做法（低成本）：
//    - 天色：一張很小的光照圖（畫面的 1/4 解析度，全場只有一張）先塗上天色，再把燈火、窗戶、人物附近「挖亮」，最後以 multiply 一次蓋上整個畫面；白天不畫。
//    - 燈火、窗戶：疊加（lighter）的小光暈＋1～2 px 的火芯，共用 scnGlow 的漸層快取，不為每盞燈建立快取。
//    - 雲影：一張 256×96 的程式產生雲影樣板（兩種形狀），每朵雲縮放畫一次；位置只由共用時間算出（每個人看到同一片雲）。
//    - 全部只在 renderTown 裡畫：離開村莊（副本、觀戰）就完全不運算。
const DN = {
    on: true, cyc: 1200, sk: null, last: 0, t: 0, n: 0, day: 1, mul: [255, 255, 255], fix: null, fast: 1, lm: null, lx: null, cloud: null, grad: {},
    // 天色關鍵影格：[一輪中的秒數, 夜色 0～1, multiply 顏色 r, g, b]（0 = 白天開始；540 黃昏開始；660 入夜；1080 清晨開始）
    key: [[0, 0, 255, 255, 255], [540, 0, 255, 255, 255], [575, 0.12, 255, 228, 186], [610, 0.35, 236, 170, 140], [638, 0.7, 138, 116, 164], [660, 1, 74, 88, 148],
        [870, 1, 64, 78, 138], [1080, 1, 74, 88, 148], [1112, 0.72, 120, 120, 172], [1150, 0.38, 222, 178, 186], [1182, 0.1, 255, 230, 214], [1200, 0, 255, 255, 255]],
    phase: [[0, '白天'], [540, '黃昏'], [660, '夜晚'], [1080, '清晨']],
    // 路燈：[x, y, 0 = 鐵製（廣場）／1 = 木柱吊燈（村道）]
    lamps: [],
    // 窗戶（原圖座標）：[中心 x, 中心 y, 半寬, 半高]；house2 是 house3 的左右鏡像
    win: {
        house1: [[130, 80, 3, 5], [45, 116, 2, 5], [71, 122, 3, 5], [105, 130, 3, 4], [153, 115, 2, 5]],
        house3: [[64, 87, 3, 5], [37, 131, 2, 4], [89, 143, 3, 4], [130, 137, 2, 6], [158, 130, 2, 5]],
        shop: [[75, 79, 2, 3], [147, 92, 2, 3], [143, 132, 7, 6], [97, 140, 2, 4]],
        hall: [[76, 109, 3, 3], [174, 118, 3, 3], [70, 147, 3, 3], [90, 147, 3, 3], [140, 148, 3, 3], [170, 158, 3, 3], [72, 177, 3, 4], [163, 182, 4, 4], [200, 148, 2, 4], [202, 180, 2, 4]]
    },
    hallLamp: [[81, 180], [146, 186]] // 公會大廳門口的兩盞壁燈
}
DN.win.house2 = DN.win.house3.map(([x, y, a, b]) => [210 - x, y, a, b])
{ // 測試用（只在 Beta）：?tod=day|dusk|night|dawn|秒數 固定時段；?tod=fast 讓一輪變成 2 分鐘。畫面右下角會出現可以點的切換鈕
    const q = /[?&]tod=([\w.]+)/.exec(location.search)
    if (q && (BETA || location.hostname === 'localhost')) { const v = q[1], m = { day: 300, dusk: 600, night: 860, dawn: 1130 }; if (v === 'fast') DN.fast = 10; else DN.fix = m[v] !== undefined ? m[v] : (+v || 0) % 1200; DN.test = true }
}
const dnSmooth = (a) => a * a * (3 - 2 * a)
// 現在是一輪中的第幾秒（伺服器時間；時鐘校正用平滑的方式套上，避免剛開頁量到時差時天色突然跳）
function dnClock() {
    const now = performance.now(), dt = DN.last ? Math.min(1, (now - DN.last) / 1000) : 1; DN.last = now
    const sk = typeof RS !== 'undefined' ? RS.skew : 0
    if (DN.sk === null) DN.sk = sk; else { const d = sk - DN.sk; DN.sk += Math.abs(d) < 30000 * dt ? d : Math.sign(d) * 30000 * dt }
    if (DN.fix !== null) return DN.fix
    return (((Date.now() + DN.sk) / 1000 * DN.fast) % DN.cyc + DN.cyc) % DN.cyc
}
function dnUpdate() {
    const t = DN.t = dnClock(), K = DN.key
    let i = 0; while (i < K.length - 2 && K[i + 1][0] <= t) i++
    const a = K[i], b = K[i + 1], f = dnSmooth(Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0]))))
    DN.n = a[1] + (b[1] - a[1]) * f
    for (let c = 0; c < 3; c++) DN.mul[c] = Math.round(a[c + 2] + (b[c + 2] - a[c + 2]) * f)
    DN.day = 1 - Math.min(1, DN.n / 0.45) // 白天感（蝴蝶、雲影、鳥影跟著它淡出）
}
// 每盞燈／每扇窗各自的點燈時間：天色暗到 th 才慢慢亮起（像有人一盞一盞點燈），天亮時反過來
const dnLit = (th) => Math.min(1, Math.max(0, (DN.n - th) / 0.14))
// 雲影樣板：程式產生，兩種形狀（左右各 128×96），只在第一次用到時建立一次
function dnCloudTex() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 96
    const g = c.getContext('2d')
    for (let s = 0; s < 2; s++) {
        for (let i = 0; i < 9; i++) {
            const x = s * 128 + 64 + (hash(i, s, 71) - 0.5) * 70, y = 48 + (hash(i, s, 72) - 0.5) * 34, r = 18 + hash(i, s, 73) * 22
            const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(18,30,52,0.55)'); gr.addColorStop(0.6, 'rgba(18,30,52,0.32)'); gr.addColorStop(1, 'rgba(18,30,52,0)')
            g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill()
        }
    }
    return c
}
// 雲影（白天）：畫進光照圖（g，1/4 解析度），和天色一起用一次 multiply 蓋上畫面；位置只由共用時間算出，雲往東南慢慢飄，每朵大小也緩慢變化。回傳畫了幾朵
function dnClouds(g, L, Tp, vw, vh, T) {
    const a = DN.day * 0.5; if (a <= 0.02) return 0 // 雲影要淡、要稀疏（使用者回饋）：濃度約原本的 6 成、全村同時 4 朵
    const tex = DN.cloud || (DN.cloud = dnCloudTex()), n = QL.lvl >= 2 ? 3 : 4, span = TW + 1400
    let cnt = 0; g.imageSmoothingEnabled = true
    for (let i = 0; i < n; i++) {
        const s = hash(i, 3, 90), sp = 9 + s * 6, w = (300 + hash(i, 4, 90) * 260) * (1 + Math.sin(T * 0.013 + i * 2.3) * 0.12), h = w * (0.52 + hash(i, 5, 90) * 0.18)
        const x = ((T * sp + i * span / n + s * 400) % span) - 700, y = -120 + (i + 0.5) / n * (TH + 240) + (x + 700) * 0.18 - 160 + Math.sin(T * 0.02 + i) * 30
        if (x + w / 2 < L || x - w / 2 > L + vw || y + h / 2 < Tp || y - h / 2 > Tp + vh) continue
        g.globalAlpha = a * (0.6 + hash(i, 6, 90) * 0.4); cnt++
        const k = i & 1
        if (i & 2) { g.save(); g.translate(x, y); g.scale(-1, 1); g.drawImage(tex, k * 128, 0, 128, 96, -w / 2, -h / 2, w, h); g.restore() }
        else g.drawImage(tex, k * 128, 0, 128, 96, x - w / 2, y - h / 2, w, h)
    }
    return cnt
}
// 鳥影（白天）：每 70 秒一群 5 隻斜斜飛過村莊上空（地上看到的是小小的影子），畫在主畫面
function dnBirds(L, Tp, vw, vh, T) {
    const a = DN.day * 0.85; if (a <= 0.02) return
    const P = 70, k = Math.floor(T / P), ph = (T - k * P) / 28
    if (ph < 1) {
        const ang = hash(k, 1, 91) * TAU, dx = Math.cos(ang), dy = Math.sin(ang) * 0.6, cx = TW / 2 + (hash(k, 2, 91) - 0.5) * 600, cy = TH / 2 + (hash(k, 3, 91) - 0.5) * 400
        const R = 1300, bx = cx + dx * R * (ph * 2 - 1), by = cy + dy * R * (ph * 2 - 1)
        ctx.save(); ctx.globalAlpha = a * 0.5; ctx.fillStyle = '#122236'
        for (let j = 0; j < 5; j++) {
            const side = j === 0 ? 0 : (j & 1 ? 1 : -1) * Math.ceil(j / 2), x = bx - dx * Math.abs(side) * 22 - dy * side * 20, y = by - dy * Math.abs(side) * 22 + dx * side * 20
            if (x < L - 20 || x > L + vw + 20 || y < Tp - 20 || y > Tp + vh + 20) continue
            const up = ((T * 6 + j * 1.7) | 0) % 2
            ctx.fillRect(Math.round(x) - (up ? 3 : 5), Math.round(y), up ? 6 : 10, 2); ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, 2, 4)
        }
        ctx.restore()
    }
}
// 光照圖上的一個光（世界座標，c = 'r,g,b'，a = 強度）：每種顏色只建立一次漸層，縮放使用
function dnLight(g, x, y, r, c, a) {
    let gr = DN.grad[c]
    if (!gr) { gr = DN.grad[c] = g.createRadialGradient(0, 0, 0, 0, 0, 1); gr.addColorStop(0, `rgba(${c},1)`); gr.addColorStop(0.5, `rgba(${c},0.55)`); gr.addColorStop(1, `rgba(${c},0)`) }
    g.save(); g.translate(x, y); g.scale(r, r * 0.72); g.globalAlpha = a; g.fillStyle = gr; g.beginPath(); g.arc(0, 0, 1, 0, TAU); g.fill(); g.restore()
}
// 招魂祭壇的冥火（v1.8.0）：四個火盆的冷色火焰、石碑骷髏的眼睛、台座上的法陣與幾顆飄浮的魂火。
// 靜態石造建築是一張圖，會動的部分全部用程式畫（無狀態：只由時間與編號算出），只有祭壇在畫面內時才畫；畫在夜色之後，所以夜裡是自發光。
// 白天只有微弱的火光；黃昏起隨天色（dnLit）慢慢變亮，清晨反過來。光照圖只加 1 個大範圍＋4 個火盆的光，魂火粒子不當光源
const SHRINE = {
    o: null,
    fire: [[-44, -55], [44, -55], [-44, 1], [44, 1]], // 火焰中心（相對腳底點，世界座標）
    eye: [0, -83], ring: [0, -12, 70, 40]
}
function shrineFx(o, st) {
    const l = DN.on ? dnLit(0.22) : 0, lite = QL.lvl >= 2, base = 0.16 + 0.84 * l
    for (let i = 0; i < 4; i++) {
        const [fx, fy] = SHRINE.fire[i], x = o.x + fx, y = o.y + fy, fl = 0.86 + Math.sin(st * 8.3 + i * 1.9) * 0.08 + Math.sin(st * 19.1 + i * 3) * 0.06
        scnGlow(x, y - 2, 15 * fl, 20 * fl, '96,236,214', 0.5 * base * fl)
        if (l > 0.05) scnGlow(x, y + 4, 34, 24, '70,150,190', 0.3 * l)
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = '#9ff7e6'
        for (let j = 0, m = lite ? 1 : 3; j < m; j++) { // 往上飄的火星
            const u = (st * 0.9 + j / m + i * 0.37) % 1
            ctx.globalAlpha = base * (1 - u) * 0.9; ctx.fillRect(Math.round(x + Math.sin(st * 3 + j * 2.2 + i) * 3), Math.round(y - 6 - u * 22), 1, 2)
        }
        ctx.restore()
    }
    const ex = o.x + SHRINE.eye[0], ey = o.y + SHRINE.eye[1]
    scnGlow(ex, ey, 9, 5, '120,255,226', (0.25 + 0.55 * l) * (0.85 + Math.sin(st * 2.3) * 0.15))
    if (l <= 0.05) return
    const [rx, ry, rw, rh] = SHRINE.ring // 台座上的法陣：夜裡淡淡亮起、緩慢呼吸
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.22 * l * (0.75 + Math.sin(st * 1.4) * 0.25); ctx.strokeStyle = '#6fe0d0'; ctx.lineWidth = 1.5
    ctx.beginPath(); ctx.ellipse(o.x + rx, o.y + ry, rw, rh, 0, 0, TAU); ctx.stroke(); ctx.beginPath(); ctx.ellipse(o.x + rx, o.y + ry, rw * 0.55, rh * 0.55, 0, 0, TAU); ctx.stroke()
    ctx.restore()
    for (let i = 0, m = lite ? 2 : 5; i < m; i++) { // 繞著祭壇飄浮的魂火（不是光源）
        const s = hash(i, 7, 93), a = st * (0.35 + s * 0.25) + i * 1.3, x = o.x + Math.cos(a) * (50 + s * 30), y = o.y - 30 + Math.sin(a) * (22 + s * 12) - Math.sin(st * 1.7 + i) * 10
        scnGlow(x, y, 6, 6, i & 1 ? '150,140,255' : '110,240,220', 0.55 * l * (0.7 + 0.3 * Math.sin(st * 3 + i)))
    }
}
// 天色＋燈光：畫完所有物件之後呼叫（還在世界座標的 transform 裡）
function dnNight(L, Tp, vw, vh, list, st) {
    const n = DN.n, lite = QL.lvl >= 2
    const [mr, mg, mb] = DN.mul
    const T = (Date.now() + DN.sk) / 1000, dark = mr < 253 || mg < 253 || mb < 253
    if (dark || DN.day > 0.02) { // 白天沒有雲影在畫面裡時不蓋
    // 1) 光照圖：1/4 解析度，塗天色、畫雲影，再把光源附近挖亮（lighter 疊加），最後 multiply 一次蓋上整個畫面
    const q = lite ? 6 : 4, lw = Math.ceil(W / q), lh = Math.ceil(H / q)
    let c = DN.lm
    if (!c) { c = DN.lm = document.createElement('canvas'); DN.lx = c.getContext('2d'); DN.grad = {} }
    if (c.width !== lw || c.height !== lh) { c.width = lw; c.height = lh; DN.grad = {} }
    const g = DN.lx, s = ZOOM / q
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1
    g.fillStyle = `rgb(${mr},${mg},${mb})`; g.fillRect(0, 0, lw, lh)
    g.setTransform(s, 0, 0, s, -L * s, -Tp * s)
    const nc = dnClouds(g, L, Tp, vw, vh, T)
    if (dark) {
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1
    const lv = Math.min(1, n * 1.4), lampC = '210,150,72', winC = '170,118,60', softC = '96,92,80'
    for (const o of list) {
        if (o.k === 3) {
            const t = o.t
            if (t.lamp !== undefined) { const l = dnLit(0.3 + hash(o.li, 1, 77) * 0.22); if (l > 0) { const fl = 0.95 + Math.sin(st * 9.3 + o.li * 2.1) * 0.05; const cx = o.x + t.fx * 0.6, cy = o.y - 10; dnLight(g, cx, cy, 210 * fl, lampC, 0.5 * l); dnLight(g, cx, cy, 120 * fl, lampC, 0.6 * l); dnLight(g, cx, cy, 55, lampC, 0.55 * l); dnLight(g, o.x + t.fx, o.y + t.fy, 50, lampC, 0.8 * l) } } // 光圈照得遠、越靠近燈越亮（三層疊加）
            else if (DN.win[o.img]) { const W0 = DN.win[o.img], ox = o.x - t.ax, oy = o.y - t.ay; for (let j = 0; j < W0.length; j += 2) dnLight(g, ox + W0[j][0], oy + W0[j][1] + 14, 46, winC, 0.55 * dnLit(0.3)) }
            else if (o.img === 'shrine') { const l = dnLit(0.22); if (l > 0) { dnLight(g, o.x, o.y - 20, 150, '60,104,150', 0.5 * l); for (const f of SHRINE.fire) dnLight(g, o.x + f[0], o.y + f[1] + 10, 64, '70,176,184', 0.55 * l) } } // 冥火：冷色、範圍只在祭壇附近
            else if (o.img === 'fountain') dnLight(g, o.x, o.y - 40, 120, softC, 0.35 * lv) // 噴水池的水面反光，讓廣場中心不會太暗
            else if (o.img === 'mirror') dnLight(g, o.x, o.y - 70 * MIRROR_S, 90 * MIRROR_S, '120,130,190', 0.6 * lv)
        } else if (o.k !== 8) dnLight(g, o.x, o.y - 26, o.k === 0 ? 90 : 70, softC, (o.k === 0 ? 0.85 : 0.6) * lv) // 人物附近保持看得清楚
    }
    const gate = POI[0]; dnLight(g, gate.x, gate.y - 12, 120, '200,120,60', 0.8 * lv) // 出征拱門的傳送光
    }
    // 2) 蓋上畫面
    if (dark || nc) {
    ctx.save(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalCompositeOperation = 'multiply'; ctx.imageSmoothingEnabled = true
    ctx.drawImage(c, 0, 0, lw * q, lh * q)
    ctx.restore()
    }
    }
    dnBirds(L, Tp, vw, vh, T)
    // 3) 燈火與窗戶的疊加光（畫在夜色之上，所以夜裡看得到亮著的燈罩與窗格）
    if (n > 0.2) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter'
        for (const o of list) {
            if (o.k !== 3) continue
            const t = o.t
            if (t.lamp !== undefined) {
                const i = o.li, l = dnLit(0.3 + hash(i, 1, 77) * 0.22); if (l <= 0) continue
                const fx = o.x + t.fx, fy = o.y + t.fy, fl = 0.9 + Math.sin(st * 9.3 + i * 2.1) * 0.06 + Math.sin(st * 23.7 + i) * 0.04
                scnGlow(fx, fy, 44 * fl, 38 * fl, '255,196,110', 0.55 * l * fl)
                ctx.globalAlpha = l * fl; ctx.fillStyle = '#ffe9b0'; ctx.fillRect(Math.round(fx - t.gw), Math.round(fy - t.gh), t.gw * 2, t.gh * 2)
                ctx.globalAlpha = l; ctx.fillStyle = '#fff8e0'; ctx.fillRect(Math.round(fx) - 1, Math.round(fy - 1 + Math.sin(st * 11 + i) * 0.6), 2, 3)
                if (!lite && l > 0.5) { // 繞著燈飛的小飛蛾
                    ctx.fillStyle = '#f6e2c0'
                    for (let j = 0; j < 2; j++) { const ph = st * (2.1 + j * 0.7) + i * 3 + j * 2.6; ctx.globalAlpha = 0.8 * l; ctx.fillRect(Math.round(fx + Math.cos(ph) * (9 + j * 4)), Math.round(fy + Math.sin(ph * 1.3) * (7 + j * 3)), 1, 1) }
                }
                continue
            }
            const W0 = DN.win[o.img]; if (!W0) continue
            const ox = o.x - t.ax, oy = o.y - t.ay, warm = '255,186,96'
            for (let j = 0; j < W0.length; j++) {
                const w = W0[j], s = hash(o.x | 0, j, 78)
                let l = dnLit(0.25 + s * 0.3)
                if (s > 0.6 && DN.t > 900 + s * 150 && DN.t < 1080) l *= 0.15 // 深夜有些人家熄燈睡了
                if (l <= 0.02) continue
                const fl = 0.92 + Math.sin(st * (3 + s * 4) + j) * 0.05
                ctx.globalAlpha = 0.42 * l * fl; ctx.fillStyle = `rgb(${warm})`; ctx.fillRect(ox + w[0] - w[2], oy + w[1] - w[3], w[2] * 2, w[3] * 2)
                scnGlow(ox + w[0], oy + w[1], w[2] * 3.2 + 5, w[3] * 2.2 + 5, warm, 0.32 * l * fl)
            }
            if (o.img === 'hall') for (let j = 0; j < 2; j++) {
                const l = dnLit(0.28 + j * 0.08), w = DN.hallLamp[j]; if (l <= 0) continue
                scnGlow(ox + w[0], oy + w[1], 22, 20, '255,196,110', 0.55 * l * (0.92 + Math.sin(st * 8 + j * 3) * 0.06))
            }
        }
        // 樹叢裡的螢火蟲
        if (n > 0.55) {
            ctx.fillStyle = '#d8ff8a'
            for (const o of list) {
                if (o.k !== 3 || !SCN.sway.has(o.img)) continue
                const h = o.t.h || o.t.w
                for (let i = 0, m = lite ? 1 : 3; i < m; i++) {
                    const s = hash(o.x | 0, o.y | 0, 40 + i), b = Math.sin(st * (1.6 + s) + s * 9); if (b < 0.1) continue
                    ctx.globalAlpha = b * 0.9 * Math.min(1, (n - 0.55) / 0.3)
                    ctx.fillRect(Math.round(o.x + Math.sin(st * 0.5 + s * 7) * o.t.w * 0.4), Math.round(o.y - h * 0.25 + Math.cos(st * 0.37 + s * 5) * h * 0.3), 2, 2)
                }
            }
        }
        ctx.restore()
    }
}
// 測試用的時段切換鈕（只有 Beta 網址帶 ?tod= 時才出現）
function dnTestUI() {
    let b = $('#dnTest')
    if (!b) {
        b = document.createElement('button'); b.id = 'dnTest'
        b.style.cssText = 'position:fixed;left:8px;top:64px;z-index:50;padding:6px 10px;border-radius:6px;border:1px solid #d9b45a;background:rgba(20,17,13,.85);color:#ffe2a0;font:bold 13px sans-serif;cursor:pointer'
        const seq = [['白天', 300, 1], ['黃昏', 590, 1], ['夜晚', 860, 1], ['清晨', 1120, 1], ['快轉×10', null, 10], ['真實時間', null, 1]]
        b.onclick = () => { DN.ti = ((DN.ti ?? -1) + 1) % seq.length; const s = seq[DN.ti]; DN.fix = s[1]; DN.fast = s[2] }
        document.body.appendChild(b)
    }
    if (state !== 'town') { b.style.display = 'none'; return }
    b.style.display = ''
    let p = DN.phase[0][1]; for (const [s, nm] of DN.phase) if (DN.t >= s) p = nm
    const m = Math.floor(DN.t / 60), s = Math.floor(DN.t % 60), txt = `🕒 ${p} ${m}:${String(s).padStart(2, '0')}${DN.fast > 1 ? ' ×' + DN.fast : DN.fix !== null ? ' 固定' : ''}（點一下切換）`
    if (b.textContent !== txt) b.textContent = txt
}
function renderTown() {
    const p = T.p, z = ZOOM * DPR, vw = W / ZOOM, vh = H / ZOOM
    const camX = vw >= TW ? TW / 2 : clamp(p.x, vw / 2, TW - vw / 2), camY = vh >= TH ? TH / 2 : clamp(p.y - 30, vh / 2, TH - vh / 2), L = camX - vw / 2, Tp = camY - vh / 2
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#3f7d1c'; ctx.fillRect(0, 0, cv.width, cv.height)
    ctx.setTransform(z, 0, 0, z, Math.round(-L * z), Math.round(-Tp * z))
    ctx.imageSmoothingEnabled = true
    const gi = IMG.grass
    if (gi && (L < 0 || Tp < 0 || L + vw > TW || Tp + vh > TH)) { const S = gi.width; for (let gx = Math.floor(L / S) * S; gx < L + vw; gx += S) for (let gy = Math.floor(Tp / S) * S; gy < Tp + vh; gy += S) ctx.drawImage(gi, gx, gy, S + 0.5, S + 0.5) }
    if (IMG.townGround) ctx.drawImage(IMG.townGround, 0, 0, TW, TH)
    // 出征拱門下的傳送光
    const gate = POI[0], pulse = 0.5 + Math.sin(p.at * 3) * 0.5
    ctx.save(); ctx.translate(gate.x, gate.y - 12); ctx.scale(1, 0.5)
    const gg = ctx.createRadialGradient(0, 0, 4, 0, 0, 78); gg.addColorStop(0, `rgba(255,200,110,${0.5 + pulse * 0.2})`); gg.addColorStop(0.6, `rgba(255,110,50,${0.22 + pulse * 0.1})`); gg.addColorStop(1, 'rgba(255,80,30,0)')
    ctx.fillStyle = gg; ctx.beginPath(); ctx.arc(0, 0, 78, 0, TAU); ctx.fill()
    ctx.strokeStyle = `rgba(255,220,150,${0.5 + pulse * 0.3})`; ctx.lineWidth = 3; ctx.setLineDash([12, 9]); ctx.lineDashOffset = -p.at * 26; ctx.beginPath(); ctx.arc(0, 0, 62, 0, TAU); ctx.stroke(); ctx.setLineDash([])
    ctx.restore()
    // y-sorted
    drawList.length = 0
    for (const o of TOWN_OBJ) { if (o.x < L - 160 || o.x > L + vw + 160 || o.y < Tp - 120 || o.y > Tp + vh + 280) continue; drawList.push(o) }
    for (const n of NPCS) if (npcOn(n)) drawList.push(n)
    if (wenOn()) drawList.push(WEN)
    T.cl = L; T.ct = Tp
    if (STALL.on) for (const o of STALL.rows) { if (o.x < L - 56 || o.x > L + vw + 56 || o.y < Tp - 20 || o.y > Tp + vh + 110) continue; drawList.push(o) } // 擺攤：只畫看得到的
    for (const o of NET.others.values()) { if (o.st || o.name === undefined || o.x < L - 60 || o.x > L + vw + 60 || o.y < Tp - 20 || o.y > Tp + vh + 90) continue; drawList.push(o) }
    p.k = 0; drawList.push(p)
    townSouls(drawList, L, Tp, vw, vh)
    const awFast = setOf().q === 'fast'; if (!awFast) awShowFlush()
    AWV.nt = 0 // 這一幀已經染色的別人（超過上限的人只畫貼著武器的光，不做像素染色）
    drawList.sort((a, b) => a.y - b.y)
    const st = scnNow()
    ctx.fillStyle = 'rgba(0,0,0,0.28)'
    for (const o of drawList) if (o.k !== 3 && o.k !== 7 && o.k !== 8) { ctx.beginPath(); ctx.ellipse(o.x, o.y, 15, 6, 0, 0, TAU); ctx.fill() }
    if (STALL.place) stallGhost()
    for (const o of drawList) {
        if (o.k === 3) {
            const t = o.t, im = IMG[t.src || o.img]; if (!im) continue
            if (t.fade && p.y < o.y && p.y > o.y - t.ay * 0.8 && Math.abs(p.x - o.x) < t.w * 0.36) ctx.globalAlpha = 0.45
            ctx.imageSmoothingEnabled = true
            if (t.sx !== undefined) ctx.drawImage(im, t.sx, 0, t.sw, t.sh, o.x - t.ax, o.y - t.ay, t.w, t.h)
            else if (o.img === 'windmill') scnMill(im, o, SCN.on ? st : 0) // 風車圖本身沒有扇葉（扇葉樣板在圖的左上角），一定要用 scnMill 畫
            else if (!SCN.on) ctx.drawImage(im, o.x - t.ax, o.y - t.ay, t.w, t.h || t.w)
            else if (SCN.sway.has(o.img)) scnTree(im, o.x, o.y, t.ax, t.ay, t.w, t.h || t.w, st)
            else ctx.drawImage(im, o.x - t.ax, o.y - t.ay, t.w, t.h || t.w)
            ctx.imageSmoothingEnabled = false; ctx.globalAlpha = 1
            if (o.img === 'mirror') mirrorGlow(o)
            else if (o.img === 'shrine') SHRINE.o = o
            else if (o.img === 'fountain') fountainFx(o)
            else if (SCN.on && SCN.smoke[o.img]) scnSmoke(SCN.smoke[o.img], o.x - t.ax, o.y - t.ay, st)
        } else if (o.k === 5) {
            const im = IMG[o.img]
            if (o.spr) { const d = SPR[o.spr]; if (sprOk(o.spr)) blit(ctx, o.spr, sprIdx(o.spr, 'idle', o.dir, Math.floor(p.at * 7) % nfOf(o.spr, 'idle')), Math.round(o.x - d.ax * o.s), Math.round(o.y - d.ay * o.s), o.s); else tfLoad(o.spr) }
            else if (im && o.fw) ctx.drawImage(im, (Math.floor(p.at * 7) % o.nf) * o.fw, o.dir * o.fh, o.fw, o.fh, Math.round(o.x - o.s * o.ax), Math.round(o.y - o.s * o.ay), o.s * o.fw, o.s * o.fh)
            else if (im) ctx.drawImage(im, o.dir * 64, 0, 64, 64, Math.round(o.x - NPC_S * 32), Math.round(o.y - NPC_S * 60), NPC_S * 64, NPC_S * 64)
        } else if (o.k === 7) stallDraw(o)
        else if (o.k === 8) townSoulDraw(o)
        else if (o.k === 6) {
            const im = IMG[o.img], fr = Math.floor(o.at * (o.walk ? 10 : 6)) % 8
            if (im) ctx.drawImage(im, (o.walk ? 8 + fr : fr) * 96, o.dir * 96, 96, 96, Math.round(o.x - 48 * WEN_S), Math.round(o.y - 82 * WEN_S), 96 * WEN_S, 96 * WEN_S)
        } else {
            const walk = o.k === 0 ? o.moving : o.walk
            const hs = o.k === 0 ? mySpr() : sprOf(clsAt(o.cls), o.skin)
            drawHero(hs, walk, o.dir, o.at, o.x, o.y)
            awTownDraw(o, awFast, hs, walk)
        }
    }
    if (DN.on) dnUpdate()
    if (SCN.on && DN.day > 0) scnFlies(L, Tp, vw, vh, st)
    if (DN.on) dnNight(L, Tp, vw, vh, drawList, st)
    if (SHRINE.o) { shrineFx(SHRINE.o, st); SHRINE.o = null }
    if (VSE.length) townSoulEmit()
    if (AWE.length) awEmit()
    if (FGX.fx.size || FGX.pt.length) fgxDraw()
    if (DN.test) dnTestUI()
    // 螢幕座標的文字：互動點標籤、名字、對話泡泡
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0)
    const sx = (x) => (x - L) * ZOOM, sy = (y) => (y - Tp) * ZOOM
    for (const q of POI) {
        if (q.k === 5) continue
        const x = sx(q.lx), y = sy(q.ly) + Math.sin(p.at * 2.4 + q.x) * 3
        if (x < -80 || x > W + 80 || y < -20 || y > H + 20) continue
        ctx.font = `bold 14px ${FONT}`; const w = ctx.measureText(q.tag).width + 20
        ctx.fillStyle = T.near === q ? 'rgba(90,40,12,0.92)' : 'rgba(20,17,13,0.82)'; rrect(x - w / 2, y - 17, w, 24, 5); ctx.fill()
        ctx.strokeStyle = '#d9b45a'; ctx.lineWidth = 1.5; ctx.stroke()
        ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = '#ffe2a0'; ctx.fillText(q.tag, x, y)
    }
    if (STALL.on) stallTags(drawList, sx, sy)
    for (const o of drawList) if (o.k !== 3 && o.k !== 5 && o.k !== 6 && o.k !== 7 && o.k !== 8) tagText(o.k === 0 ? save.name : o.name, sx(o.x), sy(o.y - 70) , o.k === 0 ? '#9bd8ff' : '#fff', 13)
    if (STALL.on) stallTags(drawList, sx, sy, true)
    // NPC：頭上兩行——職業稱號（小牌子）＋名字
    for (const n of wenOn() ? [...NPCS, WEN] : NPCS) {
        if (!npcOn(n)) continue
        const x = sx(n.x), y = sy(n.y - (n.k === 6 ? 69 : npcTop(n))) - 6
        if (x < -90 || x > W + 90 || y < -10 || y > H + 60) continue
        tagText(n.name, x, y, '#ffe2a0', 14)
        ctx.font = `bold 11px ${FONT}`; const w = ctx.measureText(n.title).width + 14
        ctx.fillStyle = T.near === n ? 'rgba(122,36,20,0.95)' : 'rgba(20,17,13,0.85)'; rrect(x - w / 2, y - 34, w, 17, 4); ctx.fill()
        ctx.strokeStyle = '#d9b45a'; ctx.lineWidth = 1; ctx.stroke()
        ctx.fillStyle = '#f3d48a'; ctx.fillText(n.title, x, y - 21.5)
        if (T.near === n && !townBusy()) bubble(n.lines ? n.say : n.hi, x, y - 40)
    }
    for (const o of drawList) if (o.k !== 3 && o.sayT > 0) { ctx.globalAlpha = Math.min(1, o.sayT * 2); bubble(o.say, sx(o.x), o.k === 6 ? sy(o.y - 69) - 46 : sy(o.y - 70) - 18); ctx.globalAlpha = 1 }
    Q.draw(sx, sy)
    drawJoy()
}

// ───────────────────────── flow / UI ─────────────────────────
let bannerT = null, bannerEnd = 0
function banner(txt) { const b = $('#banner'); b.textContent = txt; b.classList.add('show'); bannerEnd = performance.now() + 2600; clearTimeout(bannerT); bannerT = setTimeout(() => b.classList.remove('show'), 2600) }
const show = (id, on) => $(id).classList.toggle('hidden', !on)
function refreshMenu() {
    $('#best').textContent = '最佳紀錄 ' + (save.best ? fmtTime(save.best) : '--:--') + (save.wins ? `　討伐 ×${save.wins}` : '')
    $('#bank').textContent = '◉ ' + save.gold; $('#bank2').textContent = '◉ ' + save.gold
}
function startGame(dgi, dfi) {
    if (!loaded) return
    if (rsLocked()) return rsDeny() // 全服重啟前的最後一段時間不開新副本
    if (RAID && !startGame.raid) RAID.solo() // 單人出征：離開等待中的討伐隊
    if (typeof dgi !== 'number') { const live = G && !G.ghost; dgi = live ? G.dgi : save.dgSel | 0; dfi = live ? G.dfi : save.dfSel | 0 } // 「再戰一場」：同副本同難度
    const D = DUNGEONS[dgi], hg = heroG(sprOf(clsOf(save.cls), mySkin()))
    // 魂魄入體：出征前選好的魂魄（有招魂幡才算）。pre = 伺服器已經開好場、扣了招魂幡，等著進場
    const pre = D && TFS.pre && TFS.pre.dg === D.id && Date.now() - TFS.pre.at < 60000 ? TFS.pre : (TFS.pre = null)
    const nfk = BD.next || startGame.raid ? '' : pre ? pre.k : D && dgCan(dgi) && (state === 'town' || state === 'over') ? tfWant(D) : '', ng = null // 魂魄只用待機小圖集，不必先載怪物圖頁
    if (D && ((D.set && !setDone[D.set]) || (hg && !PG[hg]) || (ng && !PG[ng] && !startGame.ngTried))) { // 副本素材還沒下載完：先載完再出征（顯示進度，避免重複點）；網路斷掉會自動重試，最後還是失敗就不進場
        if (startGame.wait || startGame.raid) return // 團本：素材由 raid.js 先載好，這裡不排隊重進（否則會變成單人出征）
        startGame.wait = D; banner(ldText('正在前往' + D.name))
        Promise.all([loadSet(D.set), hg ? need([hg]) : true, ng ? need([ng]) : true]).then(([a, b]) => {
            startGame.wait = false; startGame.ngTried = true // 變身的圖頁沒載到不擋出征（進場後會在背景補載）
            if (a && b) { if (state === 'town' || state === 'over' || state === 'menu') startGame(dgi, dfi) }
            else banner('網路不穩，副本素材沒有下載完成。請確認連線後再出征一次')
        })
        return
    }
    startGame.ngTried = false
    if (nfk && !pre) { // 先向伺服器開場並扣 1 張卷軸（同一個交易）；失敗就不進場、也不會扣卷軸
        if (TFS.busy) return
        let rdf = dfOf(D, dfi | 0); while (rdf > 0 && !dfUnlocked(dgi, rdf)) rdf--
        TFS.busy = true; banner('魂魄入體：' + FORMS[nfk].name + '…')
        tfEnter(D, rdf, nfk).then((r) => {
            TFS.busy = false
            if (r && r.ok && r.run) { TFS.pre = { k: nfk, dg: D.id, df: rdf, run: r.run, sk: r.sk, at: Date.now() }; if (state === 'town' || state === 'over') startGame(dgi, dfi) }
            else { const why = (r && r.reason) || 'net'; banner(TF_WHY[why] || TF_WHY.net); acctNote((TF_WHY[why] || TF_WHY.net) + '　這次沒有出征，也沒有消耗招魂幡。', 6000); if (why === 'off' || why === 'tflock') tfSync(true); if (expOpen()) renderExp() }
        })
        return
    }
    // 用不到的素材先放掉：別的副本、別的職業（城鎮裡看到別人時會再背景下載）
    const ngP = ng && PG[ng]
    for (const id in DSETS) if (id !== D.set && id !== 'goblin' && !(startGame.raid && id === 'raid')) drop(['set:' + id])
    if (ngP && !PG[ng]) PG[ng] = ngP // 這一場的變身圖頁留著
    for (const g in PG) if (g.startsWith('hero_') && g !== hg) drop([g])
    initAudio(); newGame(dgi, dfi | 0); state = 'play'
    hideTitle(); show('#over', false); show('#pause', false); show('#town', false); show('#info', false); show('#exped', false); show('#forge', false); show('#depot', false); show('#gshop', false); show('#job', false); show('#shop', false); show('#hud', true); show('#bossbar', false); v101Leave(); v101Hud()
    joyStop(); NET.acc = 9 // 馬上告訴大廳「我出征了」
    SPEC.viewers.clear(); SPEC.on = false
    if (G.raid) return // 多人團本：音樂與提示由 raid.js 處理
    playBgm('battle'); banner(G.df.intro); rsEnterNote(); Q.emit('run:start')
}
// 多人團本進場（raid.js 呼叫）：不經過單人出征的流程（不開單人場次、不帶魂魄、不計單人紀錄）
function raidGo() { startGame.raid = true; try { startGame(0, 0) } finally { startGame.raid = false } return !!(G && G.raid) }
function toMenu() { if (RAID) RAID.stop(); v101Leave(); show('#depot', false); show('#gshop', false); if (state === 'create') { show('#create', false); G = null; resize() } state = 'menu'; setAtmos(null); netStop(); joyStop(); acctUI(); show('#town', false); show('#shop', false); show('#info', false); show('#job', false); show('#exped', false); show('#forge', false); show('#over', false); show('#pause', false); show('#hud', false); show('#levelup', false); refreshMenu(); playBgm('menu') }
function statsHtml() {
    const rec = dgRec(G.dg.id, G.dfi), mk = G.mk.map((v, i) => v || rec.m[i])
    // 結算／暫停共用（設計依據：產品與介面設計 Skill〈五〉資訊層級）：副本與印記一列 → 四格重點數字 → 其餘才是明細列
    return `<div class="rsh"><b>${G.dg.name}</b><i style="color:${G.df.c}">${G.df.name}・${G.df.theme}</i><em title="討伐印記">${starStr(mk)}</em></div>`
        + `<div class="rst"><div><b>${fmtTime(G.t)}</b><span>時間</span></div><div><b>${G.kills.toLocaleString()}</b><span>擊殺</span></div><div><b>${G.dmgDealt.toLocaleString()}</b><span>總傷害</span></div><div><b>Lv ${G.p.lvl}</b><span>等級</span></div></div>`
        + (G.gold ? `<div class="pg"><span>撿到的金幣</span><b>◉ ${G.gold.toLocaleString()}</b></div>` : '')
        + potStat()
        + (G.enh && !G.gearOn && !G.ghost && (G.stGot || G.stones || G.stLost) ? `<div><span>強化石</span><b>+${(G.stGot | 0) + (G.stones | 0)}${G.stLost ? `（背包已滿，${G.stLost} 顆沒帶回來）` : ''}</b></div>` : '') + `<div class="jobbox">${jobRows()}</div>` + sgPanel()
}
// JOB 經驗結算（設定在 JOB_XP）：擊殺經驗（一般怪最多算 cap 隻，乘難度倍率）＋成功通關的獎勵，再乘全域倍率。
// 倒下或撤退時已經打倒的怪照算，只是沒有通關獎勵。同一場可能結算多次（通關後續玩再倒下），所以只補發和上次的差額。
const jobKillXp = () => {
    const c = G.jkc, K = JOB_XP.kill, d = clamp(G.dfi | 0, 0, JOB_XP.df.length - 1)
    return (Math.min(c.mob, JOB_XP.cap[d]) * K.mob + c.elite * K.elite + c.king * K.king + c.lord * K.lord) * JOB_XP.df[d]
}
const jobJm = (id) => (LCFG.dg && LCFG.dg[id] && LCFG.dg[id].jm) || 1 // 章節 JOB 倍率（伺服器 _job_run 同樣乘 dg.jm）
const jobSrv = () => !!(G && G.gearOn && G.run && G.run.srv && !G.jobLocal) // 這場的 JOB 經驗由伺服器結算（run_settle 回傳 sum.job）
function jobGain() {
    if (!jobOn() || !G || G.ghost || !G.jn || !G.jkc || jobSrv()) return
    const d = clamp(G.dfi | 0, 0, JOB_XP.clear.length - 1)
    const tot = Math.floor((jobKillXp() + (G.won ? JOB_XP.clear[d] : 0)) * JOB_XP.rate * jobJm(G.dg && G.dg.id))
    const v = tot - (G.jobXp || 0); if (v <= 0) return
    G.jobXp = tot; jobAddXp(G.cls, v); persist()
}
function jobRows() {
    if (jobOn() && jobSrv() && !G.jobXp) return G.jobSet ? '' : '<div class="jobrow"><span>JOB 經驗</span><b>☁ 結算中…</b></div>'
    if (!G.jobXp || !jobOn()) return ''
    const r = jobRec(G.cls), up = r.lv > G.jobLv0, sp = jobSpAt(r.lv) - jobSpAt(G.jobLv0)
    const mx = r.lv >= JOB_MAX, pc = mx ? 100 : clamp(Math.floor(r.xp) / Math.max(1, jobNeed(r.lv)) * 100, 0, 100)
    return `<div class="jobrow${up ? ' up' : ''}"><span>${G.C.name} JOB <b>${up ? `Lv ${G.jobLv0} → Lv ${r.lv}` : 'Lv ' + r.lv}</b>${mx ? '（MAX）' : ''}${up ? `<em>技能點 +${sp}</em>` : ''}</span><b>+${G.jobXp.toLocaleString()} 經驗</b></div>`
        + `<div class="jobbar" title="${mx ? 'MAX' : Math.floor(r.xp) + ' / ' + jobNeed(r.lv)}"><i style="width:${pc.toFixed(1)}%"></i></div>`
        + (up && r.lv >= JOB_MAX ? '<div class="jobrow"><span>二轉資格</span><b>已取得</b></div>' : '')
}
// 把這場撿到的強化石放進背包（放不下的記在 stLost）
function bankStones() {
    if (!G.enh || G.ghost || !G.stones) return
    const n = Math.min(G.stones, bagRoom('stone')); if (n) { giveItem('stone', n); save.bagNew = true }
    G.stLost = (G.stLost | 0) + G.stones - n; G.stGot = (G.stGot | 0) + n; G.stones = 0; persist()
}
function bankRun() {
    const rec = dgRec(G.dg.id, G.dfi); rec.best = Math.max(rec.best, Math.floor(G.t)); G.mk.forEach((v, i) => { if (v) rec.m[i] = 1 })
    if (!(G.run && G.run.srv)) save.gold += G.gold // 帳號（伺服器結算）：金幣由 run_settle 發放
    save.best = Math.max(save.best, Math.floor(G.t))
    const id = G.ckId, srv = !!(G.run && G.run.srv); if (id && !G.ghost && !G.demo) { if (!srv) save.ckDone = id; G.ckId = ckNew(); G.ckSeg = 1 } // 這一段已經入帳；無盡模式接著打算新的一段（不含通關獎勵）
    persist(); G.banked = (G.banked || 0) + G.gold; G.gold = 0
    if (id && !srv) ckClear(id) // 帳號（伺服器結算）的檢查點等伺服器回覆後才清掉
}
function gameOver() {
    if (G.run && G.run.void) return voidOver(false)
    ckEnd()
    state = 'over'
    $('#overTitle').textContent = G.quit ? '撤退' : G.won ? '光榮戰死' : '你倒下了'; $('#over').classList.toggle('lose', true)
    show('#pause', false); show('#chest', false); show('#levelup', false)
    jobGain(); if (!G.gearOn) bankStones(); $('#overStats').innerHTML = statsHtml(); netRunReport(false); if (G.gearOn && !G.ghost) settle(false); bankRun()
    show('#btnEndless', false); show('#over', true); playBgm('menu'); Q.emit('run:end', false)
}
function victory() {
    if (state !== 'play' && state !== 'levelup') return
    if (G.run && G.run.void) return voidOver(true)
    ckEnd()
    show('#levelup', false)
    state = 'over'; save.wins++
    // 副本通關：記錄印記；首次通關另有獎勵，並解鎖下一張委託
    const F = G.df, rec = dgRec(G.dg.id, G.dfi), first = !rec.clear, next = DUNGEONS[G.dgi + 1], nf = diffsOf(G.dg)[G.dfi + 1]
    rec.clear++; G.mk[1] = 1; if (!G.gearOn && G.p.hp >= G.p.maxHp * 0.5) G.mk[2] = 1 // 掉落系統：印記在終局王倒下的當下判定（winStart）
    const ct = G.clearT || Math.max(1, Math.floor(G.t)), fk = G.pk ? 'f2' : 'fast', fast = !rec[fk] || ct < rec[fk]; if (fast) rec[fk] = ct // 最速通關（出征到討伐終局王的秒數）。v1.12.0：新節奏（5:00 終局王）的紀錄另外記在 f2，舊制（6:00）的 fast 保留不動
    if (!G.ghost) submitClear(G.dg, G.dfi, ct)
    const srv = !!(G.run && G.run.srv), LD = G.gearOn && LCFG.dg[G.dg.id] // srv：通關金幣與強化石由伺服器發放（結果顯示在戰利品區）
    G.firstClear = first
    if (!srv) G.gold += F.clear + (first ? F.first : 0)
    jobGain()
    // 強化石（裝備強化開放時）：通關獎勵依難度＋首次通關加碼，和這場撿到的一起放進背包
    const sn = srv ? 0 : LD ? LOOT.at(LD.sc, G.dfi) + (first ? LD.sf : 0) : G.enh && !G.ghost ? STONE_CLEAR[Math.min(G.dfi, STONE_CLEAR.length - 1)] + (first ? STONE_FIRST : 0) : 0
    G.stones += sn; if (!G.gearOn) bankStones()
    $('#overTitle').textContent = '黎明到來・勝利！'; $('#over').classList.toggle('lose', false)
    $('#overStats').innerHTML = statsHtml() + (fast || fmtTime(ct) !== fmtTime(G.t) ? `<div><span>通關時間</span><b>${fmtTime(ct)}${fast ? '（個人最速）' : ''}</b></div>` : '') + (srv ? '' : `<div><span>通關獎勵</span><b>◉ +${F.clear}${sn ? '・強化石 +' + sn : ''}</b></div>`)
        + (first ? (srv ? '' : `<div><span>首次通關獎勵</span><b>◉ +${F.first}</b></div>`)
        + (nf ? `<div><span>解鎖新難度</span><b style="color:${nf.c}">${nf.name}・${nf.theme}</b></div>` : '')
        + (!G.dfi && next && next.need === G.dg.id ? `<div><span>新的委託</span><b>${next.name}${next.open ? '' : '（即將開放）'}</b></div>` : '') : '')
    netRunReport(true); if (G.gearOn && !G.ghost) settle(true); bankRun()
    show('#btnEndless', !G.gearOn); show('#over', true); Q.emit('run:end', true) // 掉落系統：擊敗終局王 60 秒後結算，沒有無盡模式
    tone(523, 0.2, 'triangle', 0.12); tone(659, 0.2, 'triangle', 0.12, 0, 0.18); tone(784, 0.2, 'triangle', 0.12, 0, 0.36); tone(1047, 0.6, 'triangle', 0.12, 0, 0.54)
}
function togglePause() {
    if (setOpen()) return closeSet()
    if (BC.on) closeBattleChat()
    if (G && G.raid && state === 'play') return RAID.menu() // 團本不能暫停：只開選單
    if (state === 'play') { state = 'pause'; $('#pauseStats').innerHTML = statsHtml(); show('#btnTfTest', tfTestOk()); show('#btnBeamPv', beamPreviewOk()); show('#pause', true) }
    else if (state === 'pause') { state = 'play'; show('#pause', false) }
}
function renderShop() {
    const el = $('#shoplist'); el.innerHTML = ''
    for (const k in META) {
        const m = META[k], lv = metaLv(k), maxed = lv >= m.max, cost = metaCost(k)
        const row = document.createElement('div'); row.className = 'sitem'
        row.innerHTML = `<div class="txt">${m.name}<small>${m.desc}／級</small><span class="pips">${'◆'.repeat(lv)}${'◇'.repeat(m.max - lv)}</span></div>`
        const b = document.createElement('button'); b.className = 'btn'; b.textContent = maxed ? '已滿' : '◉ ' + cost; b.disabled = maxed || save.gold < cost
        b.onclick = () => { if (save.gold < cost) return; save.gold -= cost; save.meta[k] = lv + 1; persist(); initAudio(); tone(1250, 0.09, 'square', 0.05); tone(1660, 0.15, 'square', 0.05, 0, 0.07); renderShop(); refreshMenu() }
        row.appendChild(b); el.appendChild(row)
    }
}
// ── 裝備強化視窗（鐵匠葛倫）：左邊選裝備（身上的＋背包裡的），右邊是這次強化的風險與收益；「強化規則」可以查 +1～+15 的完整表
// 帳號玩家的強化由伺服器擲骰（enhance_item），用戶端只播動畫、套用伺服器回傳的存檔；訪客的存檔本來就在自己的瀏覽器裡，在本機擲骰。
const FG = { sel: '', pg: 0, arm: false, res: null, busy: false, lost: null, rules: false, awp: false, mode: 'n', tab: 'enh', src: 'mine', cn: 1 }
const FG_PG = 18 // 每頁幾件裝備（6 × 3）
const forgeOpen = () => !$('#forge').classList.contains('hidden')
// v1.9.0 破碎精華・祝福強化石：BL = 伺服器的 bless_state（real：自己的裝備可以用、test：Beta 測試工坊、cfg：精華表與合成配方、tw：測試錢包）。
//   FG.src = 'mine' 自己的裝備（存檔）｜'test' 🧪 測試工坊（只用測試錢包裡的測試裝備與測試材料，存檔完全不動）；FG.mode = 'n' 一般｜'b' 祝福；FG.tab = 'enh' 強化｜'craft' 合成
let BL = { real: false, test: false }
const fgTest = () => FG.src === 'test' && BL.test && BL.tw
const fgBless = () => (fgTest() ? true : FG.src === 'mine' && BL.real) // 這個來源能不能用精華與祝福強化
const forgeList = () => fgTest() ? BL.tw.tg.map((o) => 't' + o.u) : [...GEAR_SLOTS.filter(([s]) => save.eq[s]).map(([s]) => 'e' + s), ...save.bag.map((o, i) => (o && ITEMS[o.k].slot ? 'b' + i : '')).filter(Boolean)]
const fgAt = (key) => (key && key[0] === 't' ? (BL.tw && BL.tw.tg.find((o) => 't' + o.u === key)) || null : instAt(key || 'x'))
// 持有量：自己的（背包）或測試錢包
const fgHave = (k) => (fgTest() ? ({ stone: BL.tw.st, shard: BL.tw.sh, bstone: BL.tw.bs, gold: BL.tw.gold })[k] || 0 : k === 'gold' ? save.gold : bagCount(k))
const fgShards = (I, e) => { const c = BL.cfg && BL.cfg.sh; return c ? (c.base[I.q || 0] || 0) * (c.lv[Math.min(e, 14)] || 0) : 0 }
async function blLoad() {
    if (!forgeAcct() || !ACCT.ready) { BL = { real: false, test: false }; return }
    try { const r = await OLA.rpc('bless_state', {}); BL = r && r.ok ? r : { real: false, test: false } } catch (_) { BL = { real: false, test: false } }
    if (!BL.test && FG.src === 'test') FG.src = 'mine'
    if (!fgBless()) { FG.mode = 'n'; FG.tab = 'enh' }
}
const forgeAcct = () => !!ACCT.user && saveKey !== SAVE_KEY // 這份存檔在雲端：強化要問伺服器
const FG_WHY = { frozen: '這件裝備正由營運團隊處理中，暫時不能強化。', banned: '帳號已被停權。', stale: '存檔正在同步，請稍後再試一次。', noitem: '找不到這件裝備（可能在其他裝置被移動過），請重新選擇。', cannot: '這件裝備不能強化。', max: '已經強化到最高了。', gold: '金幣不足。', stone: '強化石不足。', net: '連不上伺服器，這次沒有強化（沒有扣任何東西）。', offline: '帳號還沒連上伺服器，連上後再強化。',
    bstone: '祝福強化石不足。', shard: '破碎精華不足。', safe: '安定值內一定成功，不需要祝福強化石。', room: '背包放不下這次可能留下的破碎精華，先空出位置再強化（這次沒有扣任何東西）。', off: '這項功能目前沒有開放。', bad: '操作有誤，請再試一次。', ops: '伺服器維護中，暫時不能使用。', restart: '伺服器已經更新，請重新整理頁面。' }
function openForge() {
    if (state !== 'town') return
    FG.mode = 'n'; FG.tab = 'enh' // 每次打開都從一般強化開始（不主動推銷祝福強化）
    fgPick()
    Object.assign(FG, { arm: false, res: null, lost: null, rules: false, awp: false })
    initAudio(); hideTip(); show('#forge', true); renderForge(); layoutForge()
    blLoad().then(() => { if (forgeOpen() && !FG.busy) { fgPick(); renderForge() } })
}
function fgPick() {
    const L = forgeList(); if (!fgAt(FG.sel)) FG.sel = L.find((k) => enhOK(ITEMS[fgAt(k).k])) || L[0] || ''
    FG.pg = Math.max(0, Math.floor(L.indexOf(FG.sel) / FG_PG))
}
function closeForge() { if (!FG.busy) { show('#forge', false); Q.emit('close:forge') } }
function layoutForge() {
    if (!forgeOpen()) return
    const w = $('#forgeWin'), port = W < 600 && H > W
    w.classList.toggle('port', port); w.classList.toggle('flat', !port && H < 560); w.style.zoom = 1; w.style.setProperty('--z', 0.01) // 先量自然大小（--z 很小 = 不限高）。flat：手機橫向改成三欄（裝備｜數值｜費用與按鈕），不是把直式版面縮小
    const z = clamp(Math.min((W - 8) / w.offsetWidth, (H - 10) / w.offsetHeight), 0.62, 1.3)
    // v1.11.1：縮到下限還放不下（很矮的手機橫放）時，視窗高度限制在畫面內、內容在視窗裡捲動——標題列的 ✕ 永遠在畫面上
    w.style.zoom = z.toFixed(3); w.style.setProperty('--z', z.toFixed(3))
}
window.addEventListener('resize', layoutForge)
const fgEsc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
const fgNum = (v) => fmtSt(v).toLocaleString()
// +0～+15 的強化軌：安定值內是金色、超過是紅色；已達成的點亮，下一階閃爍
function fgTrack(I, e) {
    const s = enhSafe(I); let h = '<div class="ftrack">'
    for (let i = 1; i <= ENH_MAX; i++) h += `<i class="${i <= s ? 'sf' : 'rk'}${i <= e ? ' on' : ''}${i === e + 1 ? ' nx' : ''}${i === s ? ' edge' : ''}">${i === s || i === ENH_MAX || i === e + 1 ? i : ''}</i>`
    return h + '</div>'
}
// 物品頭（選取的裝備；剛碎掉的裝備用灰階＋裂痕顯示）
function fgHead(o, lost) {
    const I = ITEMS[o.k], q = RARITY[I.q || 0]
    return `<div class="fhd${lost ? ' lost' : ''}"><div class="fslot">${slotHtml('fhd', o).replace(' data-k="fhd"', '')}<span class="fx"></span></div><div><b style="color:${lost ? '#8a8169' : q[1]}">${fgEsc(instName(o))}</b>`
        + `<small>${SLOT_NAME[I.slot]}・${q[0]}${lost ? '・已碎裂消失' : FG.sel[0] === 'e' ? '・裝備中' : FG.sel[0] === 't' ? '・🧪 測試裝備' : ''}</small></div></div>`
}
function renderForge() {
    const TS = fgTest(), BLS = fgBless()
    let top = ''
    if (BLS || BL.test) {
        top = '<div class="ftabs">'
        if (BLS) top += `<button class="ftab${FG.tab === 'enh' ? ' on' : ''}" data-ftab="enh">⚒ 強化</button><button class="ftab${FG.tab === 'craft' ? ' on' : ''}" data-ftab="craft"><i class="ico" style="${icoPos(ITEMS.bstone)}"></i>合成祝福強化石</button>`
        if (BL.test) top += `<span class="fsrc"><button class="ftab${FG.src === 'mine' ? ' on' : ''}" data-fsrc="mine">我的裝備</button><button class="ftab tst${TS ? ' on' : ''}" data-fsrc="test">🧪 測試工坊</button></span>`
        top += '</div>' + (TS ? '<div class="ftnote">🧪 測試工坊：這裡的裝備、強化石、破碎精華、祝福強化石與金幣都是 Beta 測試資產，和你的存檔完全分開，不會進入背包、倉庫、信件或攤位。</div>' : '')
    }
    if (BLS && FG.tab === 'craft') { $('#forgeBody').innerHTML = top + fgCraftHtml() + fgHoldHtml(); layoutForge(); return }
    const L = forgeList(), np = Math.max(1, Math.ceil(L.length / FG_PG)); FG.pg = clamp(FG.pg, 0, np - 1)
    const o = fgAt(FG.sel), I = o && ITEMS[o.k], e = o ? o.e || 0 : 0
    const risk = !!(o && enhOK(I) && e < ENH_MAX && enhRate(I, e) < 100), bm = BLS && FG.mode === 'b' && risk
    const say = FG.busy ? '（葛倫掄起鐵鎚，火花四濺……）' : FG.res ? (FG.res.ok ? '好火候！這傢伙更硬了。' : FG.res.kept ? '……沒成。祝福符文護住了它，裝備還是好好的。' : '……可惜了。超過安定值就是這樣，火候一過頭什麼都留不住。')
        : bm ? '祝福過的石頭不會讓這一錘更容易成功，只是失手時，裝備還留得住。' : risk ? '這一錘已經超過安定值了。成了，威力大增；砸了，什麼都不剩。你想清楚。' : '安定值以內，我保證不會失手。'
    let split = false
    let h = top + `<p class="fq">葛倫：「${say}」</p><div class="fmain"><div class="fl"><div class="jl-t"><b>${TS ? '🧪 測試裝備' : '選擇裝備'}</b><small>${L.length} 件</small><button class="fbtn" data-rules="1">📜 強化規則</button></div><div class="fgrid">`
    for (const key of L.slice(FG.pg * FG_PG, (FG.pg + 1) * FG_PG)) h += slotHtml(key, fgAt(key)).replace('class="slot', `class="slot${FG.sel === key ? ' fsel' : ''}${key[0] === 'e' ? ' worn' : ''}${enhOK(ITEMS[fgAt(key).k]) ? '' : ' noenh'}`).replace('data-k=', 'data-f=')
    for (let j = L.slice(FG.pg * FG_PG).length; j < FG_PG; j++) h += '<div class="slot empty"></div>'
    h += '</div>' + (np > 1 ? `<div class="fpg"><button class="xnav" data-fpg="-1"${FG.pg ? '' : ' disabled'}>◀</button><span>${FG.pg + 1} / ${np}</span><button class="xnav" data-fpg="1"${FG.pg < np - 1 ? '' : ' disabled'}>▶</button></div>` : '')
    h += `<div class="fnote"><i class="wm">E</i> 身上穿著的裝備　<i class="nm">暗</i> 不能強化</div></div>`
    h += `<div class="fr${bm ? ' bless' : risk ? ' risk' : o && enhOK(I) && e < ENH_MAX ? ' safe' : ''}">`
    if (!o) h += FG.lost ? fgHead(FG.lost, true) + `<div class="fmax bad">裝備已經碎裂消失了</div>` : `<div class="fnone">${L.length ? '從左邊選一件裝備' : TS ? '測試工坊裡沒有測試裝備，按下方的「測試工坊補給」領取' : '你身上和背包裡都沒有裝備'}</div>`
    else {
        h += '<div class="frA">' + fgHead(o)
        if (!enhOK(I)) h += `<div class="fmax no">這件裝備不能強化</div>`
        else {
            const s = enhSafe(I)
            h += `<div class="flv"><span>目前 <b>+${e}</b></span><span>安定值 <b>+${s}</b></span><span>${e < ENH_MAX ? `下一階 <b class="n">+${e + 1}</b>` : '<b class="n">已達上限</b>'}</span><em class="${risk ? 'rk' : 'sf'}">${e >= ENH_MAX ? '' : risk ? '⚠ 超過安定值' : '✔ 安定值內'}</em></div>` + fgTrack(I, e)
            const { b, x } = itemParts(o, true)
            if (e >= ENH_MAX) h += `<div class="fmax">已經強化到最高的 +${ENH_MAX}（基礎能力 +${enhPct(I, e)}%）</div>`
            else {
                const rate = enhRate(I, e), c = enhCost(o), nb = itemParts({ ...o, e: e + 1 }, true).b, p0 = enhPct(I, e), p1 = enhPct(I, e + 1)
                if (BLS) h += `<div class="fmode"><button class="${FG.mode === 'n' || !risk ? 'on' : ''}" data-fmode="n">一般強化</button><button class="b${bm ? ' on' : ''}" data-fmode="b"${risk ? '' : ' disabled'}><i class="ico" style="${icoPos(ITEMS.bstone)}"></i>祝福強化</button>${risk ? '' : '<small>安定值內一定成功，不需要祝福強化石</small>'}</div>`
                h += `<div class="frate"><div class="rl"><span>成功機率</span><b class="ok">${rate}%</b>${rate < 100 ? (bm ? `<span>失敗（裝備保留）</span><b class="kp">${100 - rate}%</b>` : `<span>裝備消失</span><b class="bad">${100 - rate}%</b>`) : ''}</div><div class="rbar"><i style="width:${rate}%"></i></div></div>`
                h += `<div class="fst"><div class="fh"><span>基礎能力</span><span>目前</span><span>強化後</span><span>增加</span></div>`
                for (const k in b) h += `<div><span>${GSTAT[k][0]}</span><b>${fgNum(b[k])}</b><em>${fgNum(nb[k])}</em><s>+${fgNum(nb[k] - b[k])}</s></div>`
                h += `<div class="fpct">基礎能力增幅 +${p0}% ➜ <b>+${p1}%</b></div>`
                if (Object.keys(x).length) h += '<div class="fx2">' + stLines(x).map((l) => `<span>${l}</span>`).join('') + '<small>附加能力・不受強化影響</small></div>'
                h += '</div>'
                const mat = bm ? 'bstone' : 'stone', haveG = fgHave('gold'), haveS = fgHave(mat), okG = haveG >= c.gold, okS = haveS >= c.stone, sh = BLS && risk ? fgShards(I, e) : 0
                h += '</div><div class="frB">'; split = true
                h += `<div class="fcost"><span class="${okG ? '' : 'no'}">◉ ${c.gold.toLocaleString()}<small>（持有 ${haveG.toLocaleString()}）</small></span><span class="${okS ? '' : 'no'}${bm ? ' bs' : ''}"><i class="ico" style="${icoPos(ITEMS[mat])}"></i>${ITEMS[mat].name} × ${c.stone}<small>（持有 ${haveS.toLocaleString()}）</small></span></div>`
                h += bm ? `<div class="fwarn kp">失敗時：【${fgEsc(instName(o))}】不會碎裂，等級維持 +${e}；但祝福強化石 ×${c.stone} 與 ◉ ${c.gold.toLocaleString()} 照樣消耗，不退還、不產生破碎精華。</div>`
                    : risk ? `<div class="fwarn">失敗時【${fgEsc(instName(o))}】<b>碎裂消失</b>，金幣與強化石不退還。${sh ? `<br>碎裂時留下 <i class="ico sm" style="${icoPos(ITEMS.shard)}"></i>破碎精華 ×${sh}（遠低於裝備與強化的價值）。` : ''}</div>` : '<div class="fwarn safe">安定值內：這一階一定成功，不會失敗。</div>'
                h += `<button class="btn big${FG.arm ? ' arm' : ''}${bm ? ' bless' : ''}" data-enh="1"${okG && okS && !FG.busy ? '' : ' disabled'}>${FG.busy ? '⚒ 鍛造中…' : !okG ? '金幣不足' : !okS ? ITEMS[mat].name + '不足' : FG.arm ? `⚠ 再按一次確認（${100 - rate}% 會消失）` : bm ? `✦ 祝福強化到 +${e + 1}` : `⚒ 強化到 +${e + 1}`}</button>`
            }
        }
    }
    if (o && !split) h += '</div><div class="frB">'
    if (FG.res) h += `<div class="fres ${FG.res.ok ? 'ok' : FG.res.kept ? 'kp' : 'bad'}">${fgEsc(FG.res.txt)}</div>`
    // 高階強化覺醒（v1.11.1 重新設計）：主畫面只放一列「覺醒能力」入口（+10／+12／+15 哪幾階已覺醒、下一個門檻），
    // 點了才在獨立面板列出每一階的完整能力——長篇說明不再把視窗撐高、把強化按鈕與關閉按鈕擠出手機畫面
    const awH = o && enhOK(I) ? awTipHtml(o, clsOf(save.cls), true) : ''
    if (awH) h += fgAwEntry(e)
    if (o) h += '</div>'
    h += '</div></div>' + fgHoldHtml()
    if (FG.rules) h += fgRules(o && enhOK(I) ? I : null, e)
    else if (FG.awp && awH) h += `<div class="frules fawp"><div class="frt"><b>✦ 覺醒能力・<span style="color:${RARITY[I.q || 0][1]}">${fgEsc(instName(o))}</span></b><button class="wx" data-awp="0" title="關閉">✕</button></div><div class="fawb">${awH}</div><button class="btn" data-awp="0">返回強化</button></div>`
    $('#forgeBody').innerHTML = h; layoutForge()
}
// 覺醒能力入口（一列）：三個門檻的點亮狀態＋目前進度
function fgAwEntry(e) {
    const n = [10, 12, 15].filter((l) => e >= l).length, nx = AW_NEXT(e)
    return `<button type="button" class="fawe" data-awp="1"><b>✦ 覺醒能力</b><span class="pips">${[10, 12, 15].map((l) => `<i class="${e >= l ? 'on' : ''}">+${l}</i>`).join('')}</span>`
        + `<small>${n ? `已覺醒 ${n}／3` : '尚未覺醒'}${nx ? `・下一個 +${nx}` : '・已達傳奇覺醒'}</small><em>查看 ▸</em></button>`
}
// 下方的持有列：強化石（開放時加上破碎精華與祝福強化石）＋測試補給
function fgHoldHtml() {
    const TS = fgTest(), BLS = fgBless(), it = (k) => `<span class="fh1"><i class="ico" style="${icoPos(ITEMS[k])}"></i>${ITEMS[k].name} <b>${fgHave(k).toLocaleString()}</b></span>`
    return `<div class="fbuy">${BLS ? `<div class="t fhold">${it('stone')}${it('shard')}${it('bstone')}${TS ? `<span class="fh1">◉ 測試金幣 <b>${fgHave('gold').toLocaleString()}</b></span>` : ''}</div>`
        : `<div class="t fhold">${it('stone')}</div>`}`
        + (TS ? `<button class="btn tkit" data-bkit="1"${BL.kit === false ? ' disabled' : ''} title="Beta 測試帳號・每小時一次">🧪 測試工坊補給</button>` : isTester() && BETA ? '<button class="btn tkit" data-kit="1" title="只有 Beta 的測試玩家看得到（20 小時一次）">🧪 測試補給</button>' : '') + '</div>'
}
// 合成祝福強化石（強化石＋破碎精華＋金幣，100% 成功）
function fgCraftHtml() {
    const R = BL.cfg.craft, mx = Math.max(0, Math.min(R.max, Math.floor(fgHave('stone') / R.st), Math.floor(fgHave('shard') / R.sh), Math.floor(fgHave('gold') / R.g)))
    const n = (FG.cn = clamp(FG.cn | 0 || 1, 1, R.max))
    const row = (k, nm, per) => { const need = per * n, have = fgHave(k)
        return `<div class="fcr${have >= need ? '' : ' no'}">${k === 'gold' ? '<i class="gd">◉</i>' : `<i class="ico" style="${icoPos(ITEMS[k])}"></i>`}<span>${nm}</span><em>每顆 ${per.toLocaleString()}</em><b>需要 ${need.toLocaleString()}</b><small>持有 ${have.toLocaleString()}</small></div>` }
    let h = `<p class="fq">葛倫：「把碎掉的精華和強化石一起回爐，刻上祝福符文。這一步不會失手——但它也不會讓下一錘更容易成功，只是失手時保得住裝備。」</p><div class="fcraft">`
    h += `<div class="fcr-hd"><i class="ico big" style="${icoPos(ITEMS.bstone)}"></i><div><b>祝福強化石</b><small>合成 100% 成功・祝福強化失敗時裝備不碎裂、不降級（材料照扣）・成功率與一般強化相同</small></div></div>`
    h += row('stone', '強化石', R.st) + row('shard', '破碎精華', R.sh) + row('gold', fgTest() ? '測試金幣' : '金幣', R.g)
    h += `<div class="fcn"><span>合成數量</span><button class="xnav" data-cn="-10">−10</button><button class="xnav" data-cn="-1">−1</button><b>${n}</b><button class="xnav" data-cn="1">+1</button><button class="xnav" data-cn="10">+10</button><button class="fbtn" data-cn="max"${mx ? '' : ' disabled'}>最多 ${mx}</button></div>`
    h += `<button class="btn big bless" data-craft="1"${n <= mx && !FG.busy ? '' : ' disabled'}>${FG.busy ? '⚒ 淬鍊中…' : n <= mx ? `✦ 合成 ${n} 顆祝福強化石` : '材料不足'}</button>`
    if (FG.res) h += `<div class="fres ${FG.res.ok ? 'ok' : 'bad'}">${fgEsc(FG.res.txt)}</div>`
    return h + '<div class="fsafe">破碎精華只會在一般強化失敗、裝備碎裂時留下（品質越高、碎裂前等級越高越多）。也可以在玩家攤位買賣。</div></div>'
}
async function doCraft() {
    if (FG.busy || !fgBless()) return
    const R = BL.cfg.craft, n = FG.cn
    if (fgHave('stone') < R.st * n || fgHave('shard') < R.sh * n || fgHave('gold') < R.g * n) return
    FG.busy = true; FG.res = null; renderForge()
    let r
    try {
        if (fgTest()) r = await OLA.rpc('bless_t_craft', { p_n: n, p_rev: BL.tw.rev })
        else {
            for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
            r = ACCT.dirty ? { ok: false, reason: 'stale' } : await OLA.rpc('bless_craft', { p_n: n, p_rev: ACCT.rev })
        }
    } catch (x) { console.warn('bless_craft', x); r = { ok: false, reason: 'net' } }
    await fgWait(450); FG.busy = false
    if (r.tw) BL.tw = r.tw
    if (r.ok) {
        if (r.data) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta() }
        FG.res = { ok: 1, txt: `合成完成：祝福強化石 ×${n}${fgTest() ? '（測試）' : ''}` }; FG.cn = 1
        tone(660, 0.1, 'triangle', 0.06); tone(990, 0.16, 'triangle', 0.06, 0, 0.1); tone(1320, 0.3, 'sine', 0.05, 0, 0.2)
    } else { FG.res = { ok: 0, txt: FG_WHY[r.reason] || FG_WHY.net }; if (r.reason === 'stale' && !fgTest()) cloudPush() }
    chatLine(r.ok ? 'sys' : 'warn', '', FG.res.txt); refreshMenu(); renderGear(); renderForge()
}
async function blKit() {
    if (!fgTest() || FG.busy) return
    let r; try { r = await OLA.rpc('bless_kit', {}) } catch (_) { r = { ok: false, reason: 'net' } }
    if (!r.ok) return gearToast(({ cooldown: '測試工坊補給每小時只能領一次。', prod: '測試工坊只在 Beta 測試站開放。', off: '測試工坊目前沒有開放。' })[r.reason] || '連不上伺服器，請稍後再試。', true)
    BL.tw = r.tw; BL.kit = false; fgPick(); renderForge(); tone(784, 0.2, 'triangle', 0.08)
    gearToast('🧪 測試工坊補給：測試強化石、破碎精華、祝福強化石、測試金幣與各品質測試裝備已放進測試工坊（不會進入你的背包）。')
}
// +1～+15 完整規則表（選取的裝備那一類的下一階會標出來）
function fgRules(I, e) {
    const W = { slot: 'weapon' }, A = { slot: 'hand' }, nx = I ? e : -1, wk = I && enhWeapon(I)
    let h = `<div class="frules"><div class="frt"><b>強化規則表</b><button class="wx" data-rules="0">✕</button></div><table><thead><tr><th>強化目標</th><th>武器成功率</th><th>防具成功率</th><th>強化石</th><th>金幣</th><th>武器增幅<small>（累積）</small></th><th>防具增幅<small>（累積）</small></th></tr></thead><tbody>`
    for (let i = 0; i < ENH_MAX; i++) {
        const rw = ENH_RATE_W[i], ra = ENH_RATE_A[i]
        h += `<tr class="${i === nx ? 'cur' : ''}"><td>+${i + 1}</td><td class="${rw < 100 ? 'rk' : 'sf'}${i === nx && wk ? ' me' : ''}">${rw}%</td><td class="${ra < 100 ? 'rk' : 'sf'}${i === nx && I && !wk ? ' me' : ''}">${ra}%</td><td>${ENH_STONE[i]}</td><td>${ENH_GOLD[i].toLocaleString()}</td>`
            + `<td>+${ENH_INC_W[i]}%<small>（${enhPct(W, i + 1)}%）</small></td><td>+${ENH_INC_A[i]}%<small>（${enhPct(A, i + 1)}%）</small></td></tr>`
    }
    h += `</tbody></table><div class="frn"><span class="sf">■</span> 安定值內：一定成功　<span class="rk">■</span> 超過安定值：失敗時裝備消失，金幣與強化石不退還<br>增幅只作用在基礎能力（攻擊、防禦、生命），以原始數值為基準逐級加法累計；固定附加能力與特殊能力不受強化影響。成功率與消耗不因裝備品質而不同。<br>強化石在商店買不到：副本裡的精英、王會掉落，通關另有獎勵（難度越高越多）。</div>`
    if (fgBless() && BL.cfg) { // v1.9.0：祝福強化與破碎精華
        const S = BL.cfg.sh, R = BL.cfg.craft, lv = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
        h += `<div class="frt sub"><b>祝福強化與破碎精華</b></div><div class="frn">祝福強化：成功率、需要的數量與金幣都和一般強化相同，改用祝福強化石；失敗時裝備不碎裂、不降級，但祝福強化石與金幣照樣消耗。安定值內不能使用。<br>`
            + `祝福強化石：在這裡用 強化石 ×${R.st}＋破碎精華 ×${R.sh}＋◉ ${R.g} 合成 1 顆（100% 成功）。破碎精華只在一般強化失敗、裝備碎裂時留下：</div>`
            + `<table class="fsh"><thead><tr><th>碎裂前</th>${lv.map((i) => `<th>+${i}</th>`).join('')}</tr></thead><tbody>`
            + [0, 1, 2, 3, 4].map((q) => `<tr><td style="color:${RARITY[q][1]}">${RARITY[q][0]}</td>${lv.map((i) => `<td>${S.base[q] * S.lv[i]}</td>`).join('')}</tr>`).join('') + '</tbody></table>'
    }
    return h + '</div>'
}
const fgWait = (ms) => new Promise((f) => setTimeout(f, ms))
// ── 鐵匠鋪強化的頭頂特效與音效（v1.13.1）：強化中＝像素鐵鎚敲打鐵砧＋火星；成功＝金色光芒＋向外飛散的光點；失敗＝暗紅火星＋短暫黑煙（碎裂時多幾片金屬碎屑）。
//    只在伺服器回傳結果之後才播成功／失敗（敲打動畫在等結果時播）。不改機率、數值與強化規則。
//    其他玩家：村莊的位置封包多帶一個代碼 a[24] = 序號×10＋種類（1 敲打、2 成功、3 失敗碎裂、4 祝福失敗保留），約 3 秒後撤掉；舊版用戶端不讀。
//    別人的成功／失敗要先經伺服器核對（enh_fx_ok：查強化函式在同一筆交易寫下的 bless_log／audit_log）才播；敲打動畫不代表任何結果，收到就播。
//    測試工坊（測試錢包）與沒有帳號時的結果只在自己的畫面上顯示，不對外送結果。別人的聲音依距離衰減、跟著自己的音效音量，並限制頻率。
const FGY = 122, FGS = 1.4 // 特效中心在腳底上方 122（名字牌上面）、像素放大 1.4 倍
const FGX = { seq: 0, code: 0, until: 0, fx: new Map(), pt: [], hm: null, nz: null, rs: [] }
function fgxHammer() { // 三張像素鐵鎚（舉起／半舉／敲下）：先用 1 倍大小畫旋轉的鐵鎚，再把半透明的邊緣二值化，放大時保持像素風
    if (FGX.hm) return FGX.hm
    FGX.hm = [-0.25, 0.65, 1.42].map((a) => { // 握柄末端在鐵砧左邊，順時針往右下敲到燒紅的鐵塊上
        const c = document.createElement('canvas'); c.width = c.height = 26; const x = c.getContext('2d')
        x.translate(7, 17); x.rotate(a)
        x.fillStyle = '#5a3418'; x.fillRect(-1, -10, 2, 11); x.fillStyle = '#a8693a'; x.fillRect(-1, -10, 1, 11) // 握柄
        x.fillStyle = '#4d525a'; x.fillRect(-4, -13, 8, 5); x.fillStyle = '#8d939c'; x.fillRect(-4, -13, 8, 3); x.fillStyle = '#d6dbe2'; x.fillRect(-4, -13, 8, 1) // 鎚頭
        const d = x.getImageData(0, 0, 26, 26); for (let i = 3; i < d.data.length; i += 4) d.data[i] = d.data[i] > 110 ? 255 : 0; x.putImageData(d, 0, 0)
        return c
    })
    return FGX.hm
}
// 粒子：s = 方塊大小（像素風，不畫圓）、g = 重力、gr = 變大速度（煙）
function fgxPt(x, y, vx, vy, life, c, s, g = 0, gr = 0, add = true) { if (FGX.pt.length < 160) FGX.pt.push({ x: FGX.bx + x * FGS, y: FGX.by + y * FGS, vx: vx * FGS, vy: vy * FGS, t: 0, life, c, s: s * FGS, g: g * FGS, gr: gr * FGS, add }) }
function fgxBurst(o, k) {
    FGX.bx = o.x; FGX.by = o.y - FGY; const x = 0, y = 0 // 粒子座標以特效中心為原點（fgxPt 換回世界座標並放大）
    if (k === 1) { for (let i = 0; i < 5; i++) fgxPt(x + 3, y + 2, rnd(-70, 70), rnd(-110, -30), rnd(0.25, 0.45), Math.random() < 0.5 ? '#ffd76a' : '#ff9a3a', rnd(2, 3), 320); if (Math.random() < 0.6) fgxPt(x + 3, y + 2, rnd(-50, 50), rnd(-80, -40), 0.5, '#9aa0a8', 2, 360, 0, false); return }
    if (k === 2) {
        for (let i = 0; i < 18; i++) { const a = (i / 18) * TAU, v = rnd(70, 120); fgxPt(x, y, Math.cos(a) * v, Math.sin(a) * v * 0.8, rnd(0.6, 0.9), i % 3 ? '#ffd75a' : '#fffbe0', rnd(2.5, 4), 40) }
        for (let i = 0; i < 10; i++) fgxPt(x + rnd(-10, 10), y + rnd(-6, 6), rnd(-25, 25), rnd(-120, -60), rnd(0.7, 1.1), '#ffe9a0', 2, 0)
        return
    }
    for (let i = 0; i < (k === 3 ? 16 : 10); i++) fgxPt(x, y, rnd(-110, 110), rnd(-120, -20), rnd(0.4, 0.75), Math.random() < 0.5 ? '#d8341f' : '#8e1a0c', rnd(2.5, 4), 300)
    for (let i = 0; i < (k === 3 ? 6 : 4); i++) fgxPt(x + rnd(-8, 8), y + rnd(-4, 4), rnd(-14, 14), rnd(-40, -22), rnd(0.9, 1.3), i % 2 ? '#3a3536' : '#57504f', rnd(4, 6), -10, 9, false)
    if (k === 3) for (let i = 0; i < 4; i++) fgxPt(x, y, rnd(-70, 70), rnd(-90, -40), 0.8, i % 2 ? '#8d939c' : '#d6dbe2', 2.5, 380, 0, false) // 碎裂：金屬碎片
}
// 開始一個頭頂特效（自己或別人）。種類 1 = 敲打（一直到結果出來，最多 2.6 秒），2–4 = 結果
function fgxStart(o, k) { FGX.fx.set(o, { k, t0: performance.now() / 1000, hit: -1 }); if (k > 1) fgxBurst(o, k) }
// 自己：k = 1 開始敲打、2–4 結果、0 = 中斷（連線錯誤等，沒有結果）。pub = false：結果只在自己的畫面上（測試工坊、沒有帳號）
function fgxLocal(k, pub = true) {
    const p = T.p; if (!k) { FGX.fx.delete(p); FGX.code = 0; return }
    if (k === 1) FGX.seq = FGX.seq % 99 + 1
    if (k === 1 || pub) { FGX.code = FGX.seq * 10 + k; FGX.until = performance.now() + (k === 1 ? 2600 : 3000) } else FGX.code = 0
    fgxStart(p, k); fgxSnd(k, 1)
}
const fgxPkt = (a) => (FGX.code && performance.now() < FGX.until ? [a[0] || 0, a[1] || '', a[2] || 0, a[3] || '', FGX.code] : a)
// 別人的代碼：換了才播；同一人 0.3 秒內只播一次；剛出現在村裡的人不補播
function fgxSeen(o, c, fresh) {
    c = c | 0; const k = c % 10; if (!(c > 0 && c < 1000 && k >= 1 && k <= 4)) { o.fg = 0; return }
    if (c === o.fg) return; const was = o.fg; o.fg = c; if (was === undefined || fresh || o.st) return
    const now = performance.now(); if (now - (o.fgT || 0) < 300) return; o.fgT = now
    if (k === 1) fgxShow(o, 1); else fgvAdd(o, k) // 結果：伺服器核對過才播
}
// 核對別人的強化結果：收到後等 0.25 秒合併成一次請求（最多 20 筆，兩次請求至少間隔 0.8 秒）；沒通過的只收起敲打動畫
const FGV = { q: [], busy: false, t: 0, back: 0, tm: 0 }
function fgvAdd(o, k) { if (FGV.q.length < 20) FGV.q.push({ o, k, name: o.name }); if (!FGV.tm) FGV.tm = setTimeout(fgvFlush, 250) }
async function fgvFlush() {
    FGV.tm = 0; const now = performance.now(); if (FGV.busy || !FGV.q.length) return
    const drop = (l) => { for (const x of l) if ((FGX.fx.get(x.o) || {}).k === 1) FGX.fx.delete(x.o) }
    if (now < FGV.back || !OLA || !ACCT.user) { drop(FGV.q.splice(0)); return }
    if (now - FGV.t < 800) { FGV.tm = setTimeout(fgvFlush, 800 - (now - FGV.t)); return }
    const list = FGV.q.splice(0, 20); FGV.busy = true; FGV.t = now
    let r = null; try { r = await OLA.rpc('enh_fx_ok', { p_q: list.map((x) => [x.name, x.k]) }) } catch (e) { FGV.back = performance.now() + (noFn(e) ? 1e12 : 30000) }
    FGV.busy = false
    list.forEach((x, i) => { if (Array.isArray(r) && r[i] === true) fgxShow(x.o, x.k); else drop([x]) })
    if (FGV.q.length && !FGV.tm) FGV.tm = setTimeout(fgvFlush, 800)
}
// 播別人的特效與聲音（人還在村裡才播）
function fgxShow(o, k) {
    if (!NET.others.has(o.id) || o.st) return
    fgxStart(o, k)
    const now = performance.now()
    if (state !== 'town' || !T.p) return
    const d = Math.hypot(o.x - T.p.x, o.y - T.p.y), v = d < 220 ? 1 : 1 - (d - 220) / 380; if (!(v > 0.05)) return // 距離：220 以內原音量，600 以外聽不到
    FGX.rs = FGX.rs.filter((t) => now - t < 5000); if (FGX.rs.length >= 6 || now - (FGX.rs[FGX.rs.length - 1] || 0) < 250) return // 別人的強化聲：5 秒內最多 6 次、間隔至少 0.25 秒
    FGX.rs.push(now); fgxSnd(k, v * 0.7)
}
// 程序合成的金屬聲（跟著遊戲音效音量）
function fgxOut(vol) { const g = ac.createGain(); g.gain.value = vol; g.connect(master); return g }
function fgxOsc(out, f, dur, type, vol, slide, dl) {
    const t = ac.currentTime + dl, o = ac.createOscillator(), g = ac.createGain()
    o.type = type; o.frequency.setValueAtTime(f, t); if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, f + slide), t + dur)
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0008, t + dur)
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.03)
}
function fgxNoise(out, dur, ftype, fq, vol, dl) {
    if (!FGX.nz || FGX.nz.sampleRate !== ac.sampleRate) { const b = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.5), ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; FGX.nz = b }
    const t = ac.currentTime + dl, s = ac.createBufferSource(), fl = ac.createBiquadFilter(), g = ac.createGain()
    s.buffer = FGX.nz; fl.type = ftype; fl.frequency.value = fq; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur)
    s.connect(fl); fl.connect(g); g.connect(out); s.start(t); s.stop(t + dur + 0.03)
}
function fgxClang(out, p, vol, dl) { // 鎚子打在鐵上：不成倍數的泛音（金屬感）＋一下短促的撞擊噪音
    const b = 560 * p; [[1, 0.5, 0.5], [2.76, 0.3, 0.32], [5.4, 0.16, 0.2], [8.93, 0.08, 0.12]].forEach(([m, a, d]) => fgxOsc(out, b * m * rnd(0.99, 1.01), d, 'sine', a * vol, 0, dl))
    fgxNoise(out, 0.05, 'bandpass', 3200, 0.5 * vol, dl)
}
function fgxSnd(k, v) {
    if (!ac || ac.state !== 'running' || !master || sfxVol() <= 0) return
    const out = fgxOut(v)
    if (k === 1) { for (let i = 0; i < 3; i++) fgxClang(out, rnd(0.96, 1.06), 0.22, i * 0.3); return }
    if (k === 2) { // 成功：清脆的上行鐘聲＋閃亮的高音
        fgxClang(out, 1.25, 0.16, 0); [1046, 1318, 1568, 2093].forEach((f, i) => fgxOsc(out, f, 0.5 + i * 0.12, 'triangle', 0.09, 0, 0.05 + i * 0.07))
        fgxOsc(out, 3136, 0.25, 'sine', 0.05, 0, 0.33); fgxOsc(out, 4186, 0.3, 'sine', 0.035, 0, 0.4); return
    }
    // 失敗：低沉、走音的金屬聲往下掉＋嘶嘶的煙（碎裂再多一聲崩裂）
    fgxClang(out, 0.52, 0.22, 0); fgxOsc(out, 240, 0.5, 'sawtooth', 0.06, -150, 0.04); fgxOsc(out, 233, 0.5, 'square', 0.03, -140, 0.04)
    fgxNoise(out, 0.45, 'lowpass', 900, 0.14, 0.08)
    if (k === 3) { fgxNoise(out, 0.12, 'highpass', 2500, 0.22, 0.12); fgxClang(out, 0.8, 0.1, 0.16) }
}
// 畫在村莊的世界座標上（天色之後，夜裡也看得清楚）
function fgxDraw() {
    const now = performance.now() / 1000, dt = Math.min(0.05, now - (FGX.lt || now)); FGX.lt = now
    for (const [o, e] of FGX.fx) {
        const t = now - e.t0
        if ((o !== T.p && (!NET.others.has(o.id) || o.st)) || t > (e.k === 1 ? 2.6 : 1.3)) { FGX.fx.delete(o); continue }
        const x = 0, y = 0; ctx.save(); ctx.translate(Math.round(o.x), Math.round(o.y - FGY)); ctx.scale(FGS, FGS)
        if (e.k === 1) { // 小鐵砧＋燒紅的鐵塊＋上下敲的鐵鎚（每 0.3 秒一下）
            const n = Math.floor(t / 0.3), ph = (t % 0.3) / 0.3
            if (n !== e.hit && n < 9) { e.hit = n; fgxBurst(o, 1) }
            ctx.fillStyle = '#2b2a2e'; ctx.fillRect(x - 6, y + 4, 18, 3); ctx.fillRect(x - 2, y + 7, 10, 3); ctx.fillRect(x - 4, y + 10, 14, 3)
            ctx.fillStyle = '#55545b'; ctx.fillRect(x - 6, y + 4, 18, 1)
            ctx.fillStyle = ph < 0.2 ? '#ffe9a0' : '#ff8a2a'; ctx.fillRect(x, y + 1, 8, 3); ctx.fillStyle = '#ffd76a'; ctx.fillRect(x + 1, y + 1, 6, 1)
            const H = fgxHammer(), fr = ph < 0.16 ? 2 : ph < 0.34 || ph > 0.86 ? 1 : 0
            ctx.imageSmoothingEnabled = false; ctx.drawImage(H[fr], x - 32, y - 30, 52, 52)
            if (ph < 0.16) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 1 - ph / 0.16; ctx.fillStyle = '#ffb45a'; ctx.fillRect(x - 2, y - 2, 12, 2); ctx.fillRect(x + 3, y - 5, 2, 2); ctx.restore() }
            ctx.restore()
        } else {
            const a = Math.max(0, 1 - t / 1.3), ok = e.k === 2
            ctx.save(); ctx.globalCompositeOperation = ok ? 'lighter' : 'source-over'
            const r = ok ? 26 + t * 40 : 22, g = ctx.createRadialGradient(x, y, 2, x, y, r)
            g.addColorStop(0, ok ? `rgba(255,236,150,${0.75 * a})` : `rgba(150,22,12,${0.7 * a})`); g.addColorStop(1, ok ? 'rgba(255,190,60,0)' : 'rgba(60,8,6,0)')
            ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2)
            if (ok) { // 向外擴散的像素光環＋光柱
                const R = 10 + t * 70; ctx.fillStyle = `rgba(255,230,140,${a})`
                for (let i = 0; i < 16; i++) { const q = (i / 16) * TAU; ctx.fillRect(Math.round(x + Math.cos(q) * R) - 1, Math.round(y + Math.sin(q) * R * 0.7) - 1, 3, 3) }
                ctx.fillStyle = `rgba(255,240,180,${0.35 * a})`; ctx.fillRect(x - 3, y - 40 * a - 10, 6, 40 * a + 50)
            }
            ctx.restore(); ctx.restore()
        }
    }
    for (let i = FGX.pt.length - 1; i >= 0; i--) {
        const q = FGX.pt[i]; q.t += dt; if (q.t >= q.life) { FGX.pt.splice(i, 1); continue }
        q.vy += q.g * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.s += q.gr * dt
        ctx.globalCompositeOperation = q.add ? 'lighter' : 'source-over'; ctx.globalAlpha = Math.min(1, 2 * (1 - q.t / q.life)) * (q.add ? 1 : 0.8)
        ctx.fillStyle = q.c; ctx.fillRect(Math.round(q.x - q.s / 2), Math.round(q.y - q.s / 2), Math.round(q.s), Math.round(q.s))
    }
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1
}
async function doEnhance() {
    if (FG.busy) return
    const key = FG.sel, o = fgAt(key); if (!o || !enhOK(ITEMS[o.k])) return
    const I = ITEMS[o.k], e = o.e || 0; if (e >= ENH_MAX) return
    const c = enhCost(o), rate = enhRate(I, e), TS = fgTest(), bm = fgBless() && FG.mode === 'b' && rate < 100, mode = bm ? 'b' : 'n'
    if (fgHave('gold') < c.gold || fgHave(bm ? 'bstone' : 'stone') < c.stone) return
    if (rate < 100 && !bm && !FG.arm) { FG.arm = true; tone(300, 0.08, 'square', 0.04); return renderForge() }
    if (forgeAcct() && !ACCT.ready) { FG.arm = false; FG.res = { ok: 0, txt: FG_WHY.offline }; return renderForge() }
    const nm = instName(o), lost = { ...o }, t0 = performance.now()
    FG.arm = false; FG.busy = true; FG.res = null; FG.lost = null; renderForge()
    const hd = $('#forgeBody .fhd'); if (hd) hd.classList.add('forging')
    fgxLocal(1) // 頭頂：鐵鎚敲打＋鏗鏘聲（結果出來之前）
    let win = false, err = '', bcid = 0, sh = 0
    const pubFx = !TS && forgeAcct() // 別人看得到的結果只限伺服器記錄的正式強化（測試工坊、沒有帳號的結果只在自己的畫面上）
    if (TS) { // 🧪 測試工坊：只動測試錢包
        let r
        try { r = await OLA.rpc('bless_t_enh', { p_u: o.u, p_rev: BL.tw.rev, p_mode: mode }) } catch (x) { console.warn('bless_t_enh', x); r = { ok: false, reason: 'net' } }
        if (r.tw) BL.tw = r.tw
        if (r.ok) { win = !!r.success; sh = r.sh | 0 } else err = FG_WHY[r.reason] || FG_WHY.net
    } else if (forgeAcct()) {
        let r
        try {
            for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) } // 先把待上傳的進度送出
            r = ACCT.dirty ? { ok: false, reason: 'stale' } : BL.real ? await OLA.rpc('enhance_bless', { p_uid: o.u, p_rev: ACCT.rev, p_mode: mode }) : await OLA.rpc('enhance_item', { p_uid: o.u, p_rev: ACCT.rev })
        } catch (x) { console.warn('enhance', x); r = { ok: false, reason: 'net' } }
        if (r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); win = !!r.success; bcid = r.bc | 0; sh = r.sh | 0 }
        else { err = FG_WHY[r.reason] || FG_WHY.net; if (r.reason === 'stale') cloudPush() }
    } else {
        save.gold -= c.gold; takeItem('stone', c.stone)
        win = rate >= 100 || Math.random() * 100 < rate
        const it = instAt(key)
        if (win) it.e = e + 1; else if (key[0] === 'e') save.eq[key.slice(1)] = null; else save.bag[+key.slice(1)] = null
        persist()
    }
    await fgWait(Math.max(0, 950 - (performance.now() - t0)))
    FG.busy = false
    if (bcid) setTimeout(() => bcSend(bcid), 400) // +8 以上：結果揭曉之後才廣播
    if (err) { fgxLocal(0); FG.res = { ok: 0, txt: err }; refreshMenu(); renderGear(); renderForge(); return }
    if (win) {
        FG.res = { ok: 1, txt: `${bm ? '祝福' : ''}強化成功！【${nm}】→【${instName(fgAt(key))}】${TS ? '（測試）' : ''}` }; Q.emit('enh')
        fgxLocal(2, pubFx)
    } else if (bm) {
        FG.res = { ok: 0, kept: 1, txt: `祝福強化失敗……【${nm}】完好無缺，仍是 +${e}（祝福強化石與金幣已消耗）。` }
        fgxLocal(4, pubFx)
    } else {
        FG.res = { ok: 0, txt: `強化失敗……【${nm}】在火光中碎裂消失了。${sh ? `留下破碎精華 ×${sh}。` : ''}` }; FG.sel = ''; FG.lost = lost
        fgxLocal(3, pubFx)
    }
    chatLine(win ? 'sys' : 'warn', '', FG.res.txt)
    refreshMenu(); renderGear(); renderForge(); NET.acc = Math.max(NET.acc, 0)
    const hd2 = $('#forgeBody .fhd'); if (hd2) hd2.classList.add(win ? 'fx-ok' : bm ? 'fx-kp' : 'fx-bad')
    const r2 = $('#forgeBody .fres'); if (r2) r2.classList.add('pop')
}
// 測試補給（只有測試玩家）：試煉之劍、試煉護手、強化石、金幣，用來體驗強化系統
function testKit() {
    if (!isTester()) return
    if (bagFree() < 4) return gearToast('背包空間不足，需要 4 格空位。', true)
    if (lootSrv()) { // 帳號：由伺服器發放（存檔檢查不允許用戶端自己變出道具）
        (async () => {
            try {
                for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
                const r = await OLA.rpc('tester_supply', { p_rev: ACCT.rev })
                if (!r.ok) return gearToast(({ stale: '存檔同步中，請再按一次。', prod: '測試補給只在 Beta 測試站發放。', cooldown: '測試補給 20 小時只能領一次。', ops: '伺服器維護中，暫時不能領取。' })[r.reason] || '只有測試玩家可以領取。', true)
                ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); refreshMenu(); renderGear(); renderForge(); tone(784, 0.2, 'triangle', 0.08)
                gearToast('🧪 測試補給：試煉之劍、試煉護手、強化石 ×300、◉ 50000 已放進背包。')
            } catch (e) { if (noFn(e)) { LOOT_LOCAL = true; testKit() } else gearToast('連不上伺服器，請稍後再試。', true) }
        })(); return
    }
    giveItem('t_blade'); giveItem('t_guard'); giveItem('stone', 300); save.gold += 50000
    save.bagNew = true; persist(); refreshMenu(); renderGear(); renderForge(); tone(784, 0.2, 'triangle', 0.08)
    gearToast('🧪 測試補給：試煉之劍、試煉護手、強化石 ×300、◉ 50000 已放進背包。')
}
{
    const box = $('#forge')
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if ((el = q('[data-rules]'))) { FG.rules = el.dataset.rules === '1'; tone(700, 0.05, 'triangle', 0.04); renderForge() }
        else if ((el = q('[data-awp]'))) { FG.awp = el.dataset.awp === '1'; tone(700, 0.05, 'triangle', 0.04); renderForge(); if (FG.awp) { const b = $('#forgeBody .fawb'); if (b) b.scrollTop = 0 } }
        else if ((FG.rules || FG.awp) && q('.frules')) return
        else if (FG.busy) return
        else if ((el = q('[data-f]'))) { if (FG.sel !== el.dataset.f) { FG.sel = el.dataset.f; FG.awp = false; FG.arm = false; FG.res = null; FG.lost = null; tone(760, 0.05, 'triangle', 0.04); renderForge() } }
        else if ((el = q('[data-fpg]'))) { FG.pg += +el.dataset.fpg; renderForge() }
        else if ((el = q('[data-ftab]'))) { FG.tab = el.dataset.ftab; FG.res = null; FG.arm = false; tone(700, 0.05, 'triangle', 0.04); renderForge() }
        else if ((el = q('[data-fsrc]'))) { if (FG.src !== el.dataset.fsrc) { FG.src = el.dataset.fsrc; FG.sel = ''; FG.res = null; FG.lost = null; FG.arm = false; FG.mode = 'n'; fgPick(); tone(700, 0.05, 'triangle', 0.04); renderForge() } }
        else if ((el = q('[data-fmode]')) && !el.disabled) { FG.mode = el.dataset.fmode; FG.arm = false; FG.res = null; tone(820, 0.05, 'triangle', 0.04); renderForge() }
        else if ((el = q('[data-cn]')) && !el.disabled) { const R = BL.cfg.craft; FG.cn = el.dataset.cn === 'max' ? Math.max(1, Math.min(R.max, Math.floor(fgHave('stone') / R.st), Math.floor(fgHave('shard') / R.sh), Math.floor(fgHave('gold') / R.g))) : FG.cn + +el.dataset.cn; FG.res = null; renderForge() }
        else if ((el = q('[data-craft]')) && !el.disabled) doCraft()
        else if ((el = q('[data-enh]')) && !el.disabled) doEnhance()
        else if (q('[data-bkit]')) blKit()
        else if (q('[data-kit]')) testKit()
        else if (e.target === box) closeForge()
    })
    $('#btnForgeClose').onclick = closeForge
}
// ───────────────────────── 倉庫・裝備商店（v1.0.3） ─────────────────────────
// 城鎮的兩個 NPC：倉庫管理員 酷酷虎（openDepot）與裝備商人 班洛（openGShop）。
// 帳號玩家：存取、買賣、金幣異動全部由伺服器執行（supabase/schema.sql 的 wh_move／shop_buy／shop_sell），用戶端只送「要搬哪幾件／買哪一件／賣哪幾件」，
//   再套用伺服器回傳的存檔——所以改用戶端變不出道具，重送同一個請求也不會重複交易。訪客的存檔本來就在自己的瀏覽器裡，照同一份規則在本機處理。
// 倉庫是存檔裡的 save.wh（緊密排列的陣列，最多 DEPOT_N 件／疊），整個帳號共用：四個職業用的是同一份存檔，換職業看到的是同一個倉庫。
// 價格在 src/loot.js 的 CFG.shop.buy（買）與 CFG.items[k].sell（賣）；伺服器用的是同一份（loot.sql）。
// 對白：每次靠近、開視窗、存入、取出、購買、賣出都從符合人物性格的句子裡隨機挑一句，顯示在視窗最上面那一行（和鐵匠葛倫一樣），不擋操作。
const DEPOT_N = LCFG.wh || 96, DEPOT_PG = 48
const SHOP_BUY = (LCFG.shop && LCFG.shop.buy) || {}
const TOWN_WHY = { full: '背包放不下這麼多，先整理背包或少買一些。', frozen: '這件裝備正由營運團隊處理中，暫時不能販售。', banned: '帳號已被停權。', off: '這項服務還沒有開放。', old: '伺服器還在更新，這項服務暫時不能使用，請稍後再試。', bad: '操作有誤，請再試一次。', stale: '存檔正在同步，請再試一次。',
    net: '連不上伺服器，這次沒有成功（沒有扣任何東西）。', offline: '帳號還沒連上伺服器，連上後再試。', noitem: '找不到這件道具（可能在其他裝置被移動過）。', gold: '金幣不足。' }
const TOWNQ = { busy: false }
// 不重複上一句的隨機挑選
const sayPick = (o, list) => { let s = pick(list); if (list.length > 1) while (s === o.say) s = pick(list); o.say = s; return s }
// 帳號玩家：先把待上傳的進度送出，再請伺服器執行。成功時直接換成伺服器回傳的存檔。
async function townRpc(fn, args) {
    if (!OLA || !ACCT.ready) return { ok: false, reason: 'offline' }
    if (ACCT.banned) return { ok: false, reason: 'banned' }
    try {
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
        if (ACCT.dirty || ACCT.busy) return { ok: false, reason: 'stale' }
        const r = await OLA.rpc(fn, { ...args, p_rev: ACCT.rev })
        if (r && r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); return r }
        if (r && r.reason === 'stale') { cloudTouch(); cloudPush() } // 雲端有更新的版本（例如另一台裝置）：送一次存檔，伺服器會回傳最新進度
        return r || { ok: false, reason: 'net' }
    } catch (x) { console.warn(fn, x); return { ok: false, reason: noFn(x) ? 'old' : 'net' } }
}
const instN = (o) => (ITEMS[o.k].stack ? Math.max(1, o.n | 0) : 1)
// ── 本機版（訪客）：和伺服器的 wh_move／shop_buy／shop_sell 同一套規則
function whLocal(dir, uids) {
    if (dir === 'tidy') { save.wh = stackMerge(save.wh); persist(); return { ok: true, moved: 0 } }
    let moved = 0, full = false
    for (const u of uids) {
        const from = dir === 'in' ? save.bag : save.wh, i = from.findIndex((o) => o && o.u === u); if (i < 0) continue
        const o = from[i], I = ITEMS[o.k]; let n = instN(o); const n0 = n
        if (dir === 'in') {
            if (I.stack) for (const w of save.wh) { if (n <= 0) break; if (w.k !== o.k || instN(w) >= I.stack) continue; const a = Math.min(n, I.stack - instN(w)); w.n = instN(w) + a; n -= a }
            if (n > 0 && save.wh.length < DEPOT_N) { save.wh.push(I.stack ? { ...o, n } : o); n = 0 }
        } else {
            if (I.stack) for (const w of save.bag) { if (n <= 0) break; if (!w || w.k !== o.k || instN(w) >= I.stack) continue; const a = Math.min(n, I.stack - instN(w)); w.n = instN(w) + a; n -= a }
            if (n > 0) { const j = save.bag.indexOf(null); if (j >= 0) { save.bag[j] = I.stack ? { ...o, n } : o; n = 0 } }
        }
        if (n > 0) full = true
        if (n === n0) continue
        if (n > 0) o.n = n; else if (dir === 'in') save.bag[i] = null; else save.wh.splice(i, 1)
        moved++
    }
    if (!moved) return { ok: false, reason: full ? 'full' : 'noitem' }
    persist(); return { ok: true, moved, full }
}
function buyLocal(k) {
    const price = SHOP_BUY[k]; if (!price || !ITEMS[k]) return { ok: false, reason: 'noitem' }
    if (save.gold < price) return { ok: false, reason: 'gold' }
    const i = save.bag.indexOf(null); if (i < 0) return { ok: false, reason: 'full' }
    save.bag[i] = { u: ++save.uid, k }; save.gold -= price; persist()
    return { ok: true, u: save.uid, price }
}
function sellLocal(uids) {
    let n = 0, gold = 0
    for (const u of uids) { const i = save.bag.findIndex((o) => o && o.u === u); if (i < 0) continue; const sp = sellOf(save.bag[i].k); if (!sp) continue; save.bag[i] = null; gold += sp; n++ }
    if (!n) return { ok: false, reason: 'noitem' }
    save.gold += gold; persist(); return { ok: true, n, gold }
}
const whDo = (dir, uids) => (forgeAcct() ? townRpc('wh_move', { p_dir: dir, p_uids: uids }) : Promise.resolve(whLocal(dir, uids)))
const buyDo = (k) => (forgeAcct() ? townRpc('shop_buy', { p_k: k }) : Promise.resolve(buyLocal(k)))
const sellDo = (uids) => (forgeAcct() ? townRpc('shop_sell', { p_uids: uids }) : Promise.resolve(sellLocal(uids)))
const coinSfx = () => { tone(1250, 0.09, 'square', 0.05); tone(1660, 0.15, 'square', 0.05, 0, 0.07) }

// ── 倉庫管理員 酷酷虎：看似可靠，卻總讓人有點不放心
const DEPOT_SAY = {
    hi: ['放心，我從不偷客人的東西……至少沒被抓到過。', '東西交給我，比放在你身上安全。大概。', '要存還是要取？少了不關我的事——開玩笑的。', '倉庫很大，我的記性……也還行。', '四個職業的家當都能放我這。別擔心，我分得出來。應該。'],
    open: ['放心，我從不偷客人的東西……至少沒被抓到過。', '來啦？你的東西都在。我剛剛才數過……上禮拜。', '慢慢看。帳本在這，字是醜了點，數量是對的。', '存還是取？我的爪子很乾淨，你看。'],
    empty: ['倉庫空空的。不是我拿走的，是你本來就沒存。', '什麼都沒有？對，本來就什麼都沒有。別那樣看我。'],
    in: ['收到了。我會好好保管……這個值多少錢來著？', '好，放最裡面那格。應該不會忘記是哪一格。', '存好了。別那樣看我，我爪子很乾淨。', '放心放心，帳本我有寫。大部分都有寫。', '嗯，好東西。我是說——我會顧好它。', '收下了。丟不掉的，這裡只有我進得來……所以更該放心，對吧？'],
    out: ['你確定當初存的是這個？', '一件都沒少吧？那就好……那就好。', '喏，完好如初。那道刮痕本來就有的。', '拿去。我一直幫你顧著，連碰都沒碰——很少碰。', '這麼快就要拿走？我才剛跟它混熟。', '點清楚再走。出了這個門，少了我可不認。'],
    whFull: ['滿了滿了，再塞我就得把自己的菸草搬出去了。', '放不下了。先拿走幾件吧——我可以幫你挑，免費。'],
    bagFull: ['你背包塞不下了。東西先留我這，我不會趁機挑的。', '背包滿成這樣還想拿？先清一清吧，我等你。我哪也不去。'],
    busy: ['（酷酷虎叼著菸斗，慢條斯理地翻著帳本……）'],
    tidy: ['整理好了，同樣的東西都疊在一起。數量？一個都沒少，我發誓。', '排得整整齊齊。你看，我也是有優點的。'],
    err: ['等等，帳本還沒寫完……再試一次。', '咦？剛剛那筆不算。不是我的問題，真的。']
}
const DP = { pg: 0, say: '', lastK: '', lastT: 0 }
const depotOpen = () => !$('#depot').classList.contains('hidden')
function openDepot() {
    if (state !== 'town' || !v103On()) return
    DP.pg = 0; sayPick(DP, save.wh.length ? DEPOT_SAY.open : DEPOT_SAY.empty)
    initAudio(); hideTip(); show('#depot', true); renderDepot(); Q.emit('open:depot')
}
function closeDepot() { if (TOWNQ.busy) return; hideTip(); show('#depot', false); renderGear() }
function layoutTownWin(id, portW) {
    const w = $(id), port = W < portW && H > W
    w.classList.toggle('port', port); w.style.zoom = 1
    w.style.zoom = clamp(Math.min((W - 8) / w.offsetWidth, (H - 10) / w.offsetHeight), 0.5, 1.3).toFixed(3)
}
function renderDepot() {
    if (!depotOpen()) return
    const np = Math.ceil(DEPOT_N / DEPOT_PG); DP.pg = clamp(DP.pg, 0, np - 1)
    const used = save.wh.length, bagUsed = BAG_N - bagFree()
    let h = `<p class="fq">酷酷虎：「${fgEsc(TOWNQ.busy ? DEPOT_SAY.busy[0] : DP.say)}」</p><div class="dmain"><div class="dcol"><div class="jl-t"><b>倉庫</b><small class="${used >= DEPOT_N ? 'no' : ''}">${used} / ${DEPOT_N}・全職業共用</small><span class="dtabs">`
    for (let i = 0; i < np; i++) h += `<button class="fbtn${DP.pg === i ? ' on' : ''}" data-wpg="${i}">第 ${i + 1} 頁</button>`
    h += '<button class="fbtn" data-wsort="1">整理</button></span></div><div class="dgrid">'
    for (let i = DP.pg * DEPOT_PG; i < (DP.pg + 1) * DEPOT_PG; i++) h += i < DEPOT_N ? slotHtml('w' + i, save.wh[i] || null).replace(' bad', '') : '<div class="slot empty"></div>'
    h += `</div></div><div class="dcol"><div class="jl-t"><b>背包</b><small class="${bagUsed >= BAG_N ? 'no' : ''}">${bagUsed} / ${BAG_N}</small><span class="dtabs"><button class="fbtn" data-dsort="1">整理</button></span></div><div class="dgrid">`
    h += save.bag.map((o, i) => slotHtml('b' + i, o)).join('')
    h += `</div></div></div><div class="dfoot"><span class="dgold">◉ ${(save.gold | 0).toLocaleString()}</span><span>點一下看說明，<b>點兩下</b>直接存入／取出。穿在身上的裝備要先卸下才能存。${forgeAcct() ? '' : '<br>訪客的倉庫只存在這台裝置；登入帳號後倉庫會跟著帳號走。'}</span></div>`
    $('#depotBody').innerHTML = h; $('#depotWin').classList.toggle('busy', TOWNQ.busy); layoutTownWin('#depotWin', 640)
}
// 整理倉庫（v1.1.1）：伺服器合併同種可堆疊道具並排序（wh_move 'tidy'）；道具總數不變
async function depotTidy() {
    if (TOWNQ.busy || !depotOpen() || !save.wh.length) return
    hideTip(); TOWNQ.busy = true; renderDepot()
    const r = await whDo('tidy', [0])
    TOWNQ.busy = false
    if (r.ok) { DP.pg = 0; tone(700, 0.06, 'triangle', 0.05); sayPick(DP, DEPOT_SAY.tidy) }
    else { sayPick(DP, DEPOT_SAY.err); tone(240, 0.12, 'square', 0.05, -60); gearToast(TOWN_WHY[r.reason] || TOWN_WHY.net, true) }
    renderDepot()
}
// 存入（背包格 'b…'）或取出（倉庫格 'w…'）
async function depotMove(key) {
    const o = instAt(key); if (!o || TOWNQ.busy || !depotOpen()) return
    const dir = key[0] === 'w' ? 'out' : 'in', nm = instName(o) + (instN(o) > 1 ? ' ×' + instN(o) : '')
    hideTip(); TOWNQ.busy = true; renderDepot()
    const r = await whDo(dir, [o.u])
    TOWNQ.busy = false
    if (r.ok) {
        sayPick(DP, r.full ? (dir === 'in' ? DEPOT_SAY.whFull : DEPOT_SAY.bagFull) : DEPOT_SAY[dir])
        tone(dir === 'in' ? 520 : 700, 0.07, 'triangle', 0.07); tone(dir === 'in' ? 390 : 930, 0.12, 'triangle', 0.06, 0, 0.06)
        const to = dir === 'in' ? save.wh.findIndex((x) => x.u === o.u) : -1; if (to >= 0) DP.pg = Math.floor(to / DEPOT_PG)
        GW.pop = o.u
        chatLine('sys', '', dir === 'in' ? `【${nm}】已存入倉庫${r.full ? '（倉庫放不下的部分留在背包）' : ''}。` : `從倉庫取出【${nm}】${r.full ? '（背包放不下的部分留在倉庫）' : ''}。`)
    } else {
        sayPick(DP, r.reason === 'full' ? (dir === 'in' ? DEPOT_SAY.whFull : DEPOT_SAY.bagFull) : DEPOT_SAY.err)
        tone(240, 0.12, 'square', 0.05, -60)
        gearToast(r.reason === 'full' ? (dir === 'in' ? '倉庫已滿，無法存入。' : '背包已滿，無法取出。') : TOWN_WHY[r.reason] || TOWN_WHY.net, true)
    }
    renderDepot(); GW.pop = ''
}
{
    const box = $('#depot'), slotOf = (e) => e.target.closest && e.target.closest('.slot[data-k]')
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if (TOWNQ.busy) return
        if ((el = q('[data-wpg]'))) { DP.pg = +el.dataset.wpg; hideTip(); tone(700, 0.05, 'triangle', 0.04); return renderDepot() }
        if (q('[data-dsort]')) { sortBag(); return renderDepot() }
        if (q('[data-wsort]')) { depotTidy(); return }
        if ((el = slotOf(e))) {
            el.blur(); const key = el.dataset.k, now = performance.now()
            if (!instAt(key)) return hideTip()
            if (DP.lastK === key && now - DP.lastT < 420) { DP.lastK = ''; return depotMove(key) }
            DP.lastK = key; DP.lastT = now
            for (const x of box.querySelectorAll('.slot.sel')) x.classList.remove('sel')
            GW.sel = key; el.classList.add('sel'); showTip(key, el, true, 'depot'); return
        }
        if (e.target === box) closeDepot()
    })
    box.addEventListener('pointerover', (e) => { const el = slotOf(e); if (!el || e.pointerType !== 'mouse' || el.dataset.k === GW.sel || TOWNQ.busy || !instAt(el.dataset.k)) return; hideTip(); showTip(el.dataset.k, el, false, 'depot') })
    box.addEventListener('pointerout', (e) => { if (slotOf(e) && e.pointerType === 'mouse' && !GW.sel) show('#tip', false) })
    $('#btnDepotClose').onclick = closeDepot
    window.addEventListener('resize', () => { if (depotOpen()) { hideTip(); layoutTownWin('#depotWin', 640) } })
}

// ── 裝備商人 班洛：精明、油嘴滑舌的生意人
const GSHOP_SAY = {
    hi: ['你可以不買，不過下次受傷可別怪裝備太差。', '放心，我做生意最公道了……對老客人來說。', '這件護甲很適合你，真的，我一眼就看出來你很需要。', '哎呀貴客！我剛好留了幾件好貨——每個客人來我都這麼說。', '看看不用錢。摸一下……目前也還不用。'],
    open: ['你可以不買，不過下次受傷可別怪裝備太差。', '放心，我做生意最公道了……對老客人來說。', '今天全場不二價。昨天也是，明天也是。', '歡迎歡迎！買的賣的我都歡迎，只逛不買的……也歡迎啦。'],
    look: ['這件護甲很適合你，真的，我一眼就看出來你很需要。', '好眼光！這件只剩最後一件——倉庫裡還有幾箱就是了。', '這件嘛，上一位客人穿著它活著回來了。大概。', '喜歡就帶走，猶豫的時間都夠哥布林砍你兩刀了。', '童叟無欺，貨真價實。價錢？價錢反映的是我的誠意。'],
    lookOther: ['這件你現在的職業用不上。不過買回去擺著看也行，我不介意。', '替別的職業先準備？有遠見！我最欣賞有遠見又有金幣的客人。'],
    buy: ['成交！穿上它，哥布林看了都得先猶豫三秒。', '好眼光！這件我本來打算自己留著的——每一件都是。', '銀貨兩訖，概不退換。祝你活著回來再光顧。', '金幣收到，手感真好……我是說，裝備手感真好。', '明智的選擇。命只有一條，金幣再賺就有。'],
    noGold: ['金幣不夠？沒關係，夢想是免費的。', '賒帳？上一個跟我賒帳的客人，還在亡骨墓穴裡沒回來。', '差一點點而已。去副本繞一圈，我在這等你——裝備也等你。'],
    bagFull: ['你背包都滿成這樣了，不如先賣我幾件？我吃點虧收下。', '背包滿了我也塞不進去。切到「販售」，我幫你清一清。'],
    sellOpen: ['有東西要賣？拿出來瞧瞧。我出價最有誠意了——跟我自己比的話。', '什麼都收，價錢好談。當然，是我說了算的那種好談。', '不要的裝備別丟，丟了多可惜。賣給我，我替你可惜。'],
    pick: ['喔？這件……嗯……普通、普通。我勉強收。', '讓我看看……嘖，有刮痕。算了，交個朋友。', '這種貨色我倉庫裡堆到天花板了。不過看在你的面子上。', '行，我收。別跟別人說我出這麼高的價。'],
    pickGood: ['這、這件你真的要賣？……咳，我是說，也就普通貨色，快決定吧。', '等等，讓我再看一眼——沒事沒事，不值什麼錢，我幫你處理掉。', '嘖嘖，這件賣相不太好啊。（他的眼睛在發光）'],
    sell: ['成交！這價錢我可是虧本在收……大概吧。', '金幣拿好。下次有好貨記得先拿來給我，別人出價沒我有誠意。', '好說好說。這些我轉手……我是說，我會好好珍惜。', '跟你做生意真愉快。對我來說特別愉快。'],
    sellNone: ['這個我不收。我是商人，不是回收場。', '這東西連我都賣不掉，你自己留著當紀念吧。'],
    busy: ['（班洛飛快地撥著算盤，嘴角越翹越高……）'],
    err: ['哎呀，算盤卡住了。再來一次，這次不算你錢。', '等等等等，帳對不上……不是我動的手腳，再試一次。']
}
const GS = { tab: 'buy', cls: '', sel: '', pick: [], last: 0, arm: false, say: '' }
const gshopOpen = () => !$('#gshop').classList.contains('hidden')
const shopList = (cls) => Object.keys(SHOP_BUY).filter((k) => ITEMS[k] && (!ITEMS[k].cls || ITEMS[k].cls === cls)).sort((a, b) => (ITEMS[a].cls ? 0 : 1) - (ITEMS[b].cls ? 0 : 1) || ITEMS[a].li - ITEMS[b].li)
const wearNames = (I) => (I.cls ? Object.keys(CLASSES).filter((c) => canWear(I, c)).map((c) => CLASSES[c].name).join('、') : '全職業')
function openGShop() {
    if (state !== 'town' || !v103On()) return
    Object.assign(GS, { tab: 'buy', cls: clsOf(save.cls), pick: [], last: 0, arm: false })
    GS.sel = shopList(GS.cls)[0] || ''; sayPick(GS, GSHOP_SAY.open)
    initAudio(); hideTip(); show('#gshop', true); renderGShop()
}
function closeGShop() { if (TOWNQ.busy) return; show('#gshop', false); renderGear() }
// 和身上同欄位的裝備比較（基礎能力）：[能力, 這件, 身上, 差]
function gsCompare(o) {
    const I = ITEMS[o.k], slot = I.slot === 'ring' ? 'ring1' : I.slot, cur = save.eq[slot], a = itemSt(o), b = cur ? itemSt(cur) : {}, rows = []
    for (const k of Object.keys({ ...a, ...b })) { if (!gstat(k)) continue; rows.push([k, a[k] || 0, b[k] || 0, fmtSt((a[k] || 0) - (b[k] || 0))]) }
    return { cur, rows }
}
function gsDetail(o, priceHtml) {
    const I = ITEMS[o.k], q = RARITY[I.q || 0], cls = clsOf(save.cls), { b, x } = itemParts(o), { cur, rows } = gsCompare(o)
    let h = `<div class="gprev"><div class="gbig q${I.q || 0}"><i class="ico" style="${icoPos(I)}"></i>${o.e ? `<em class="en">+${o.e}</em>` : ''}</div><div><b style="color:${q[1]}">${fgEsc(instName(o))}</b><small>${SLOT_NAME[I.slot]}・<span style="color:${q[1]}">${q[0]}</span></small><small>適用職業：<span class="${canWear(I, cls) ? 'ok' : 'no'}">${wearNames(I)}</span></small></div></div>`
    h += '<div class="gst">' + stLines(b).map((l) => `<span>${l}</span>`).join('') + stLines(x).map((l) => `<span class="fix">${l}</span>`).join('') + (I.fx && GFX[I.fx] ? `<span class="fix">✦ ${GFX[I.fx][0]}</span>` : '') + '</div>'
    if (!canWear(I, cls)) h += `<div class="gcmp no">目前職業（${CLASSES[cls].name}）無法穿戴</div>`
    else if (!o.shop) h += ''
    else if (!cur) h += `<div class="gcmp ok">這個欄位目前沒有裝備，穿上就是全部賺到</div>`
    else h += `<div class="gcmp"><small>和身上的【${fgEsc(instName(cur))}】比較</small>` + rows.map(([k, , , d]) => `<span class="${d > 0 ? 'ok' : d < 0 ? 'no' : ''}">${gstat(k)[0]} ${d > 0 ? '▲' : d < 0 ? '▼' : '＝'} ${Math.abs(d) || ''}</span>`).join('') + '</div>'
    h += `<div class="gdesc">${fgEsc(I.desc)}</div>` + priceHtml
    return h
}
function renderGShop() {
    if (!gshopOpen()) return
    const buy = GS.tab === 'buy', cls = clsOf(save.cls)
    let h = `<p class="fq">班洛：「${fgEsc(TOWNQ.busy ? GSHOP_SAY.busy[0] : GS.say)}」</p><div class="gtabs"><button class="gtab${buy ? ' on' : ''}" data-gtab="buy">購買裝備</button><button class="gtab${buy ? '' : ' on'}" data-gtab="sell">販售裝備</button><span class="dgold">◉ ${(save.gold | 0).toLocaleString()}</span></div><div class="fmain">`
    if (buy) {
        const L = shopList(GS.cls); if (!L.includes(GS.sel)) GS.sel = L[0] || ''
        h += '<div class="fl"><div class="jl-t"><b>職業</b><span class="dtabs">' + Object.keys(CLASSES).map((c) => `<button class="fbtn${GS.cls === c ? ' on' : ''}" data-gcls="${c}">${CLASSES[c].name}${c === cls ? '<i>●</i>' : ''}</button>`).join('') + '</span></div><div class="ggrid">'
        for (const k of L) h += `<button class="gcell${GS.sel === k ? ' on' : ''}${save.gold < SHOP_BUY[k] ? ' poor' : ''}" data-gbuy="${k}"><span class="slot"><i class="ico" style="${icoPos(ITEMS[k])}"></i></span><em>◉ ${SHOP_BUY[k]}</em></button>`
        h += `</div><div class="fnote">武器依職業不同；防具（頭、衣、手、褲、鞋、腰帶）全職業通用。<br>班洛只賣白色基礎裝備——綠色以上的裝備要到副本向精英、王與討伐寶箱討。</div></div><div class="fr">`
        const k = GS.sel
        if (!k) h += '<div class="fnone">今天沒有貨</div>'
        else {
            const price = SHOP_BUY[k], okG = save.gold >= price, okB = bagFree() > 0
            h += gsDetail({ k, shop: 1 }, `<div class="fcost"><span class="${okG ? '' : 'no'}">售價 ◉ ${price.toLocaleString()}<small>（持有 ${(save.gold | 0).toLocaleString()}）</small></span><span class="gback">賣回 ◉ ${sellOf(k)}</span></div>`
                + `<button class="btn big" data-gdo="buy"${okG && okB && !TOWNQ.busy ? '' : ' disabled'}>${TOWNQ.busy ? '交易中…' : !okG ? '金幣不足' : !okB ? '背包已滿' : '購買　◉ ' + price.toLocaleString()}</button>`)
        }
        h += '</div>'
    } else {
        GS.pick = GS.pick.filter((u) => save.bag.some((o) => o && o.u === u && sellOf(o.k)))
        const P = GS.pick.map((u) => save.bag.find((o) => o && o.u === u)), total = P.reduce((a, o) => a + sellOf(o.k), 0), risky = P.filter((o) => (ITEMS[o.k].q || 0) >= 3 || o.e)
        const cnt = [0, 1, 2].map((q) => save.bag.filter((o) => o && sellOf(o.k) && !o.e && (ITEMS[o.k].q || 0) === q).length) // 快速選取不含強化過的
        h += `<div class="fl wide"><div class="jl-t"><b>背包</b><small>點選要賣的裝備（可複選）</small></div><div class="dgrid">`
        h += save.bag.map((o, i) => slotHtml('b' + i, o).replace('class="slot', `class="slot${o && !sellOf(o.k) ? ' noenh' : ''}${o && GS.pick.includes(o.u) ? ' pick' : ''}`).replace(' bad', '').replace('data-k=', 'data-gs=')).join('')
        h += '</div><div class="gquick"><span>快速選取</span>' + [0, 1, 2].map((q) => `<button class="fbtn" data-gq="${q}"${cnt[q] ? '' : ' disabled'} style="color:${RARITY[q][1]}">全部${RARITY[q][0]}（${cnt[q]}）</button>`).join('') + `<button class="fbtn" data-gq="x"${P.length ? '' : ' disabled'}>清除</button></div><div class="fnote">變暗的道具班洛不收。穿在身上、放在倉庫的裝備不會出現在這裡。</div></div><div class="fr${risky.length ? ' risk' : ''}">`
        const lo = save.bag.find((o) => o && o.u === GS.last && GS.pick.includes(o.u)) || P[P.length - 1]
        if (!P.length) h += `<div class="fnone">從左邊點選要賣的裝備<br><small>收購價：白 ◉${LOOT.SELL2[0]}（皮製 ◉${LOOT.SELL2_LEATHER}）　綠 ◉${LOOT.SELL2[1].toLocaleString()}　藍 ◉${LOOT.SELL2[2].toLocaleString()}<br>紫 ◉${LOOT.SELL2[3].toLocaleString()}　紅 ◉${LOOT.SELL2[4].toLocaleString()}<br>強化不影響收購價</small></div>`
        else {
            h += gsDetail(lo, `<div class="fcost"><span>這件收購價 ◉ ${sellOf(lo.k).toLocaleString()}</span></div>`)
            h += `<div class="gsum"><span>已選 <b>${P.length}</b> 件</span><span>合計 <b>◉ ${total.toLocaleString()}</b></span></div>`
            if (risky.length) h += `<div class="fwarn">其中 ${risky.length} 件是紫色以上或強化過的裝備（${risky.slice(0, 3).map((o) => fgEsc(instName(o))).join('、')}${risky.length > 3 ? '…' : ''}）。賣出後無法復原。</div>`
            h += `<button class="btn big${GS.arm ? ' arm' : ''}" data-gdo="sell"${TOWNQ.busy ? ' disabled' : ''}>${TOWNQ.busy ? '交易中…' : GS.arm ? '⚠ 再按一次確認賣出' : `賣出 ${P.length} 件　◉ ${total.toLocaleString()}`}</button>`
        }
        h += '</div>'
    }
    h += '</div>'
    $('#gshopBody').innerHTML = h; $('#gshopWin').classList.toggle('busy', TOWNQ.busy); layoutTownWin('#gshopWin', 620)
}
async function gshopBuy() {
    const k = GS.sel, I = ITEMS[k]; if (!I || TOWNQ.busy || !SHOP_BUY[k]) return
    if (save.gold < SHOP_BUY[k]) { sayPick(GS, GSHOP_SAY.noGold); return renderGShop() }
    if (bagFree() < 1) { sayPick(GS, GSHOP_SAY.bagFull); return renderGShop() }
    TOWNQ.busy = true; renderGShop()
    const r = await buyDo(k)
    TOWNQ.busy = false
    if (r.ok) {
        sayPick(GS, GSHOP_SAY.buy); coinSfx(); refreshMenu()
        gearToast(`購買【${I.name}】，花費 ◉ ${(r.price | 0).toLocaleString()}，已放進背包。`)
    } else {
        sayPick(GS, r.reason === 'gold' ? GSHOP_SAY.noGold : r.reason === 'full' ? GSHOP_SAY.bagFull : GSHOP_SAY.err); tone(240, 0.12, 'square', 0.05, -60)
        gearToast(r.reason === 'full' ? '背包已滿，無法購買。' : r.reason === 'noitem' ? '班洛沒有賣這件裝備。' : TOWN_WHY[r.reason] || TOWN_WHY.net, true)
    }
    renderGShop(); renderGear()
}
async function gshopSell() {
    const P = GS.pick.map((u) => save.bag.find((o) => o && o.u === u)).filter(Boolean); if (!P.length || TOWNQ.busy) return
    if (P.some((o) => (ITEMS[o.k].q || 0) >= 3 || o.e) && !GS.arm) { GS.arm = true; tone(300, 0.08, 'square', 0.04); return renderGShop() }
    GS.arm = false; TOWNQ.busy = true; renderGShop()
    const r = await sellDo(P.map((o) => o.u))
    TOWNQ.busy = false
    if (r.ok) {
        GS.pick = []; boxClaim(); sayPick(GS, GSHOP_SAY.sell); coinSfx(); refreshMenu()
        gearToast(`賣出 ${r.n} 件裝備，獲得 ◉ ${(r.gold | 0).toLocaleString()}。`)
    } else {
        sayPick(GS, r.reason === 'noitem' ? GSHOP_SAY.sellNone : GSHOP_SAY.err); tone(240, 0.12, 'square', 0.05, -60)
        gearToast(r.reason === 'noitem' ? '這些道具班洛不收。' : TOWN_WHY[r.reason] || TOWN_WHY.net, true)
    }
    renderGShop(); renderGear()
}
{
    const box = $('#gshop')
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if (TOWNQ.busy) return
        if ((el = q('[data-gtab]'))) { if (GS.tab !== el.dataset.gtab) { GS.tab = el.dataset.gtab; GS.arm = false; sayPick(GS, GS.tab === 'buy' ? GSHOP_SAY.open : GSHOP_SAY.sellOpen); tone(700, 0.05, 'triangle', 0.04); renderGShop() } }
        else if ((el = q('[data-gcls]'))) { GS.cls = el.dataset.gcls; GS.sel = shopList(GS.cls)[0] || ''; sayPick(GS, GS.cls === clsOf(save.cls) ? GSHOP_SAY.look : GSHOP_SAY.lookOther); tone(700, 0.05, 'triangle', 0.04); renderGShop() }
        else if ((el = q('[data-gbuy]'))) { if (GS.sel !== el.dataset.gbuy) { GS.sel = el.dataset.gbuy; sayPick(GS, canWear(ITEMS[GS.sel], clsOf(save.cls)) ? GSHOP_SAY.look : GSHOP_SAY.lookOther); tone(760, 0.05, 'triangle', 0.04); renderGShop() } }
        else if ((el = q('[data-gs]'))) {
            const o = instAt(el.dataset.gs); if (!o) return
            if (!sellOf(o.k)) { sayPick(GS, GSHOP_SAY.sellNone); tone(240, 0.08, 'square', 0.04, -40); return renderGShop() }
            const i = GS.pick.indexOf(o.u); GS.arm = false
            if (i >= 0) GS.pick.splice(i, 1); else { GS.pick.push(o.u); GS.last = o.u; sayPick(GS, (ITEMS[o.k].q || 0) >= 3 || o.e ? GSHOP_SAY.pickGood : GSHOP_SAY.pick) }
            tone(i >= 0 ? 520 : 760, 0.05, 'triangle', 0.04); renderGShop()
        }
        else if ((el = q('[data-gq]')) && !el.disabled) {
            GS.arm = false
            if (el.dataset.gq === 'x') GS.pick = []
            else { const qq = +el.dataset.gq; for (const o of save.bag) if (o && sellOf(o.k) && (ITEMS[o.k].q || 0) === qq && !o.e && !GS.pick.includes(o.u)) { GS.pick.push(o.u); GS.last = o.u } sayPick(GS, GSHOP_SAY.pick) }
            tone(700, 0.05, 'triangle', 0.04); renderGShop()
        }
        else if ((el = q('[data-gdo]')) && !el.disabled) { if (el.dataset.gdo === 'buy') gshopBuy(); else gshopSell() }
        else if (e.target === box) closeGShop()
    })
    $('#btnGShopClose').onclick = closeGShop
    window.addEventListener('resize', () => { if (gshopOpen()) layoutTownWin('#gshopWin', 620) })
}
// ───────────────────────── 玩家擺攤（v1.5.0 正式開放） ─────────────────────────
// 攤位是「靜態代理攤位」：有交易功能的城鎮物件，不是玩家角色。所有攤位共用一張圖（assets/props/player-stall2-6x112x108.png，6 種條紋布棚橫排），
// 用來源矩形挑顏色，不為個別攤位另外產生圖或 Canvas。扣款、保管、成交、返還全部由伺服器結算（stall_*）。
// 省資源的作法：進城只拿基本資料（stall_list：位置、店名、顏色）；商品在點開攤位時才讀（stall_view）；每分鐘輪詢一次、只在城鎮且分頁在前景時；
// 有人開張／成交／收攤時用大廳的 k 頻道丟一個提示（沒有內容），其他人延後 1–4 秒各自重抓一次。出征、觀戰、標題畫面完全不查詢也不繪製。
const STALL_PUBLIC = true // v1.5.0 正式開放：正式站所有玩家（訪客與 Google 登入相同）；Beta 站仍只給測試玩家（伺服器的 game_config 'stall' 依站別決定，用戶端只是不顯示）
const STALL_S = 1, STALL_CW = 112, STALL_CH = 108, STALL_AY = 92, STALL_R = 40 // 顯示倍率、圖格、腳底（圖格內 y）、碰撞半徑
const STALL = { on: false, cfg: null, rows: [], map: new Map(), mine: null, polled: 0, skew: 0, loading: false, hint: 0, dx: 0, dy: 0,
    mode: '', v: null, vid: 0, sel: 0, arm: 0, busy: false, say: '', pin: 0, tap: 0,
    pick: [], name: '', tint: 0, last: 0, place: false, why: 'x', gx: 0, gy: 0 }
// 第二版布棚：參考道具商人莉娜的橘白條紋攤，六種低彩度的條紋布（木頭顏色都一樣）。STALL_TINT 是布棚的主色（選色按鈕用），STALL_CREAM 是條紋的淺色
const STALL_TINT = ['#ce6e34', '#a04634', '#80583c', '#546a44', '#586a7e', '#aa8042'], STALL_TINT_N = ['橘白', '磚紅米白', '暖棕米白', '暗綠米白', '灰藍米白', '黃褐亞麻'], STALL_CREAM = ['#e8dabc', '#e8dabc', '#e8dabc', '#e8dabc', '#e8dabc', '#dccca8']
const STALL_WHY = { off: '擺攤還沒有開放。', have: '你已經有一個營業中的攤位了。', name: '店名長度不對。', name_bad: '這個店名不能使用，換一個吧。', near: '離別的攤位太近了，換一塊空地。', spot: '這裡不能擺攤，換一塊空地。',
    price: '價格不對，請重新確認。', cannot: '這件道具不能擺攤販售。', frozen: '有一件裝備正由營運團隊處理中，暫時不能上架。', gone: '這個攤位已經不在了。', closed: '這個攤位已經收攤了。', sold: '慢了一步，這件商品剛剛被買走了。',
    own: '不能購買自己攤位上的商品。', full: '背包已滿，沒有購買（金幣沒有扣）。先整理背包再來。', gold: '金幣不足。', restart: '伺服器即將重啟，暫時不能交易。', none: '你目前沒有營業中的攤位。',
    ops: '市場暫停中，請稍後再來。', staff: '營運與測試帳號不能在正式站的玩家市場開攤或購買。' }
const stallOn = () => (BETA ? isTester() : STALL_PUBLIC) && !!OLA && ACCT.ready && !ACCT.banned
const stallOpen = () => !$('#stall').classList.contains('hidden')
const stallNow = () => Date.now() + STALL.skew
const stallLeft = (exp) => { const s = Math.max(0, exp - stallNow() / 1000); return s >= 3600 ? `${Math.floor(s / 3600)} 小時 ${Math.floor((s % 3600) / 60)} 分` : s >= 60 ? `${Math.floor(s / 60)} 分鐘` : '不到 1 分鐘' }
const stallCard = () => false // 魂魄不是道具，不能擺攤（2026-12-09 招魂系統）
// v1.9.0：破碎精華、祝福強化石可以整包上架（玩家資產開放時）：一筆 = { u: 選的那一疊, k, n: 數量, price: 整包售價 }，伺服器從背包前面的堆疊開始扣
const stallStk = (o) => !!o && (o.k === 'shard' || o.k === 'bstone') && BL.real
const stallCan = (o) => stallCard(o) || stallStk(o) || (!!o && !!ITEMS[o.k] && !gnTest(o.k) && !!ITEMS[o.k].slot && !ITEMS[o.k].stack && (ITEMS[o.k].q || 0) <= (LCFG.qmax == null ? 5 : LCFG.qmax))
const stallHud = () => { const b = $('#btnStall'); b.classList.toggle('hidden', !STALL.on); b.classList.toggle('on', !!STALL.mine); b.lastElementChild.textContent = STALL.mine ? '我的攤' : '擺攤' }
function stallSet(rows) {
    const old = STALL.map, m = new Map(), list = []
    for (const a of rows) {
        let o = old.get(a[0])
        if (!o || o.name !== a[4] || o.mine !== !!a[5]) o = { k: 7, id: a[0], r: 80, tw: 0 }
        o.x = a[1]; o.y = a[2]; o.tint = a[3]; o.name = a[4]; o.mine = !!a[5]; o.exp = a[6]; o.n = a[7]
        o.label = (o.mine ? '★ ' : '') + o.name; o.act = o.mine ? '🏪 我的攤位：查看銷售' : '🛒 逛攤位：' + o.name; o.fn = () => openStall(o.id)
        m.set(o.id, o); list.push(o)
    }
    STALL.map = m; STALL.rows = list; STALL.mine = list.find((o) => o.mine) || null
    if (T.near && T.near.k === 7 && m.get(T.near.id) !== T.near) { T.near = null; show('#btnAct', false) }
}
async function stallPoll(force) {
    if (state !== 'town' || !stallOn()) return
    const t = performance.now(); if (STALL.loading || (!force && t - STALL.polled < 55000)) return
    STALL.polled = t; STALL.loading = true
    try {
        const r = await OLA.rpc('stall_list', { p_cfg: !STALL.cfg })
        if (r && r.cfg) STALL.cfg = r.cfg
        STALL.on = !!(r && r.on && STALL.cfg); if (r && r.now) STALL.skew = r.now - Date.now()
        stallSet(STALL.on ? r.rows || [] : [])
    } catch (e) { if (!noFn(e)) console.warn('stall list', e) }
    STALL.loading = false; stallHud()
    if (STALL.place) STALL.why = 'x'
}
setInterval(() => { if (state === 'town' && !document.hidden) stallPoll() }, 60000)
// 大廳提示：有攤位變動。延後一點再抓（很多人同時在村裡時錯開），而且 20 秒內最多抓一次
function stallHint() { if (!STALL.on || STALL.hint || state !== 'town') return; STALL.hint = setTimeout(() => { STALL.hint = 0; if (performance.now() - STALL.polled > 20000) stallPoll(true); else STALL.polled = Math.min(STALL.polled, performance.now() - 40000) }, 1000 + Math.random() * 3000) }
const stallTell = () => { if (NET.c) NET.c.pub('k', '1') }
// @stall-rule-begin（tools/stall-spot.mjs 會取出這一段，在測試裡和伺服器的 _stall_spot 逐點比對）
// 位置規則（和伺服器的 _stall_spot 同一套）：null = 可以；area 超出範圍／blocked 出生點、出征之門／view 攤位的底部占地 fp 碰到固定設施的保護範圍
// （建築本體與門口、樹幹、燈座、NPC 的互動空間、勇者榜與千里魔鏡的正面…；布棚、樹冠之間的自然遮擋不算）／road 底部占地踩到村道或廣場
// fp：攤位的底部占地（geo 3 起）；舊設定沒有 fp 時用整個外觀 sv
function stallRule(x, y, c) {
    const a = c.area
    if (a && (x < a[0] || y < a[1] || x > a[2] || y > a[3])) return 'area'
    for (const n of c.no || []) if (Math.hypot(x - n[0], (y - n[1]) * 1.6) < n[2]) return 'blocked'
    const v = c.fp || c.sv || [52, 114, 52, 14]
    for (const b of c.box || []) if (x - v[0] < b[2] && x + v[2] > b[0] && y - v[1] < b[3] && y + v[3] > b[1]) return 'view'
    for (const n of c.ell || []) { const ex = (x - n[0]) / n[2], ey = (y - n[1]) / n[3]; if (ex * ex + ey * ey < 1) return 'road' }
    const pts = c.road_pts || [[0, 0]], g = c.rg
    if (g && g.b) {
        if (!g.bits) { g.bits = new Uint8Array(g.b.length >> 1); for (let i = 0; i < g.bits.length; i++) g.bits[i] = parseInt(g.b.substr(i * 2, 2), 16) }
        for (const q of pts) { const cx = Math.floor((x + q[0]) / g.c), cy = Math.floor((y + q[1]) / g.c); if (cx >= 0 && cy >= 0 && cx < g.w && cy < g.h) { const i = cy * g.w + cx; if ((g.bits[i >> 3] >> (i & 7)) & 1) return 'road' } }
    }
    const w = c.road_w || 66
    for (const q of pts) { const px = x + q[0], py = y + q[1]
        for (const ln of c.road || []) for (let i = 0; i + 1 < ln.length; i++) {
            const ax = ln[i][0], ay = ln[i][1], bx = ln[i + 1][0], by = ln[i + 1][1], l2 = (bx - ax) ** 2 + (by - ay) ** 2, t = l2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / l2)) : 0
            if (Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) < w) return 'road'
        } }
    return null
}
// @stall-rule-end
// 這個位置能不能擺攤（位置規則＋攤位之間左右 gx、上下 gy 的間距；伺服器會再驗一次）：'' = 可以
function stallSpot(x, y) {
    const c = STALL.cfg, why = stallRule(x, y, c); if (why) return why
    const gx = c.gx || 176, gy = c.gy || 156
    for (const o of STALL.rows) if (Math.abs(o.x - x) < gx && Math.abs(o.y - y) < gy) return 'near'
    return ''
}
const STALL_SPOT = { '': '✔ 這塊空地可以擺攤', area: '✘ 這裡超出可以擺攤的範圍', blocked: '✘ 不能擋住出生點與出征之門', view: '✘ 太靠近建築、門口、村民或設施了', road: '✘ 攤位不能壓到村道與廣場', near: '✘ 離別的攤位太近了' }
// 每幀（只在城鎮）：碰撞、選位預覽。回傳走近的攤位（給互動提示用）
function stallTick(p, push) {
    if (!STALL.on) return null
    let near = null, bd = 1e9, keep = null
    for (const o of STALL.rows) {
        const dx = p.x - o.x; if (dx > 130 || dx < -130) continue
        const dy = p.y - o.y; if (dy > 130 || dy < -130) continue
        push(o.x, o.y, STALL_R)
        const d = Math.hypot(p.x - o.x, p.y - o.y); if (d < o.r && d < bd) { bd = d; near = o }
        if (o.id === STALL.pin && d < o.r + 40) keep = o
    }
    // 選取不會因為小幅移動就跳到別的攤位：已經選定（點過或走近）的攤位，在離開它的範圍之前都保持選取。
    // 從遠處點選的攤位（STALL.tap）在 8 秒內保持標示，走到它旁邊就直接選中；這段時間不自動改選路過的其他攤位
    if (keep) near = keep
    else if (!STALL.place && STALL.tap && performance.now() < STALL.tap && STALL.map.has(STALL.pin)) return null
    STALL.tap = 0; STALL.pin = near ? near.id : 0
    if (STALL.place) {
        if (townBusy()) { stallPlaceEnd(); return null }
        const gx = Math.round(p.x), gy = Math.round(p.y) + 58
        if (gx !== STALL.gx || gy !== STALL.gy || STALL.why === 'x') {
            STALL.gx = gx; STALL.gy = gy; const why = stallSpot(gx, gy)
            if (why !== STALL.why) { STALL.why = why; stallBar() }
        }
        return null
    }
    return near
}
function stallBar() {
    const ok = STALL.why === '', c = STALL.cfg
    $('#stallBarTxt').textContent = STALL.busy ? '正在向市集登記…' : STALL_SPOT[STALL.why] || '走到想擺攤的空地'
    $('#stallBarTxt').className = ok ? 'ok' : 'no'
    const b = $('#btnStallHere'); b.disabled = !ok || STALL.busy; b.textContent = `在這裡開張（租金 ◉ ${(c.rent | 0).toLocaleString()}）`
    $('#btnStallBack').disabled = STALL.busy
}
function stallPlaceEnd(back) { STALL.place = false; show('#stallBar', false); if (back) { STALL.mode = 'setup'; show('#stall', true); renderStall() } }
// 畫一個攤位（世界座標；renderTown 的 y 排序清單裡呼叫）
function stallDraw(o, alpha) {
    const im = IMG.pstall; if (!im) return
    ctx.imageSmoothingEnabled = true; if (alpha) ctx.globalAlpha = alpha
    ctx.drawImage(im, o.tint * STALL_CW, 0, STALL_CW, STALL_CH, Math.round(o.x - STALL_CW / 2 * STALL_S), Math.round(o.y - STALL_AY * STALL_S), STALL_CW * STALL_S, STALL_CH * STALL_S)
    ctx.imageSmoothingEnabled = false; if (alpha) ctx.globalAlpha = 1
}
// 選位預覽（只在選位時出現）：腳下的攤位範圍（左右 gx、上下 gy 的一半；別的攤位不能進來，玩家可以走過）＋半透明的攤位
function stallGhost() {
    const ok = STALL.why === '', c = STALL.cfg, hw = (c.gx || 176) / 2, hh = (c.gy || 156) / 2
    ctx.fillStyle = ok ? 'rgba(120,230,120,0.2)' : 'rgba(255,90,70,0.24)'; ctx.strokeStyle = ok ? 'rgba(170,255,160,0.85)' : 'rgba(255,130,110,0.85)'; ctx.lineWidth = 2
    ctx.setLineDash([8, 6]); rrect(STALL.gx - hw, STALL.gy - hh * 0.4 - 10, hw * 2, hh * 0.8, 10); ctx.fill(); ctx.stroke(); ctx.setLineDash([])
    stallDraw({ x: STALL.gx, y: STALL.gy, tint: STALL.tint }, ok ? 0.8 : 0.45)
}
// 店名牌（螢幕座標，在所有攤位之後才畫，不會被後面攤位的布棚蓋住）：和 NPC 的稱號牌同一種樣式（深色底、金色細框、統一高度）。
// 寬度有上限（太長的店名用「…」收尾）；文字寬度只在店名或縮放改變時量一次，之後每幀不再計算。選取中的攤位：底色轉為暖紅、框線變亮（不閃爍、不發光）
const STALL_TAG_H = 19
function stallTags(list, sx, sy, top) {
    ctx.font = `bold 12px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
    const max = Math.max(84, Math.min(160, ((STALL.cfg && STALL.cfg.gx) || 176) * ZOOM - 12))
    for (const o of list) {
        if (o.k !== 7) continue
        const hot = T.near === o || (STALL.tap > 0 && STALL.pin === o.id); if (hot !== !!top) continue // 選取中的店名牌最後才畫（在玩家名字之上）
        if (!o.tw || o.tz !== max) {
            let s = o.label; o.tz = max
            if (ctx.measureText(s).width + 14 > max) { const a = Array.from(s); while (a.length > 2 && ctx.measureText(a.join('') + '…').width + 14 > max) a.pop(); s = a.join('') + '…' }
            o.tl = s; o.tw = Math.ceil(ctx.measureText(s).width) + 14
        }
        const x = sx(o.x), y = sy(o.y - STALL_AY * STALL_S) - 8, w = o.tw
        ctx.fillStyle = hot ? 'rgba(122,36,20,0.95)' : 'rgba(20,17,13,0.85)'; rrect(x - w / 2, y - STALL_TAG_H, w, STALL_TAG_H, 4); ctx.fill()
        ctx.strokeStyle = hot ? '#ffe2a0' : '#d9b45a'; ctx.lineWidth = hot ? 1.5 : 1; ctx.stroke()
        ctx.fillStyle = o.mine ? '#ffe07a' : '#f3d48a'; ctx.fillText(o.tl, x, y - 5)
    }
}
// 直接點／按攤位：要走到攤位旁邊才打得開
cv.addEventListener('pointerdown', (e) => { STALL.dx = e.clientX; STALL.dy = e.clientY }, true)
cv.addEventListener('click', (e) => {
    if (state !== 'town' || !STALL.on || STALL.place || townBusy() || Math.hypot(e.clientX - STALL.dx, e.clientY - STALL.dy) > 12) return
    const r = cv.getBoundingClientRect(), wx = T.cl + (e.clientX - r.left) / ZOOM, wy = T.ct + (e.clientY - r.top) / ZOOM, p = T.p
    // 點擊範圍＝攤位的整個外觀（含布棚）＋上方的店名牌；重疊時選前面（y 大）的
    let hit = null; const v = (STALL.cfg && STALL.cfg.sv) || [52, 112, 52, 14], top = (STALL_TAG_H + 10) / ZOOM
    for (const o of STALL.rows) if (wx > o.x - v[0] && wx < o.x + v[2] && wy > o.y - v[1] - top && wy < o.y + v[3] + 4 && (!hit || o.y > hit.y)) hit = o
    if (!hit) return
    initAudio(); tone(880, 0.1, 'sine', 0.06, 300)
    if (Math.hypot(p.x - hit.x, p.y - hit.y) > hit.r + 30) { STALL.pin = hit.id; STALL.tap = performance.now() + 8000; gearToast(hit.mine ? '走到自己的攤位旁邊，才能查看銷售與收攤。' : `走近「${hit.name}」才能看攤位上的商品。`, true); return }
    STALL.pin = hit.id; STALL.tap = 0; openStall(hit.id)
})

// ── 視窗：逛攤位／我的攤位／擺攤準備 ──
function closeStall() { if (STALL.busy) return; show('#stall', false); STALL.mode = ''; STALL.arm = 0; hideTip(); renderGear() }
async function stallLoad(id) {
    try {
        const r = await OLA.rpc('stall_view', { p_id: id })
        if (STALL.vid !== id || STALL.mode !== 'view') return
        if (!r || !r.ok) { show('#stall', false); STALL.mode = ''; gearToast(STALL_WHY[(r && r.reason) || ''] || TOWN_WHY.net, true); stallPoll(true); return }
        STALL.skew = r.now - Date.now(); STALL.v = r
        const on = r.items.filter((it) => it.st === 'on'); if (!on.some((it) => it.id === STALL.sel)) STALL.sel = on.length ? on[0].id : r.items.length ? r.items[0].id : 0
        renderStall()
    } catch (e) { console.warn('stall view', e); if (STALL.vid === id && STALL.mode === 'view' && !STALL.v) { show('#stall', false); STALL.mode = ''; gearToast(noFn(e) ? TOWN_WHY.old : TOWN_WHY.net, true) } }
}
function openStall(id) {
    if (state !== 'town' || !STALL.on || STALL.busy) return
    Object.assign(STALL, { mode: 'view', v: null, vid: id, sel: 0, arm: 0 })
    hideTip(); show('#stall', true); renderStall(); stallLoad(id); Q.emit('open:stall')
}
function openStallSetup() {
    if (state !== 'town' || !STALL.on || STALL.busy || STALL.place) return
    initAudio(); tone(880, 0.1, 'sine', 0.06, 300)
    if (STALL.mine) return openStall(STALL.mine.id)
    STALL.mode = 'setup'; STALL.arm = 0
    if (forgeAcct() && LCFG.bless) blLoad().then(() => { if (STALL.mode === 'setup') renderStall() }) // 破碎精華、祝福強化石能不能整包上架
    if (!STALL.name) STALL.name = Array.from((save.name || '勇者') + '的攤位').slice(0, STALL.cfg.name_max || 12).join('')
    hideTip(); show('#stall', true); renderStall()
}
const stallPicks = () => { const seen = {}; return (STALL.pick = STALL.pick.filter((x) => { const o = save.bag.find((b) => b && b.u === x.u && stallCan(b)); if (!o) return false; if (x.k) x.k = o.k; seen[x.u] = (seen[x.u] | 0) + 1; return seen[x.u] <= (stallCard(o) ? o.n || 1 : 1) })) }
const stallStkOk = () => { const t = {}; for (const x of STALL.pick) if (x.k) { if (!(x.n >= 1)) return false; t[x.k] = (t[x.k] | 0) + x.n }; return Object.keys(t).every((k) => t[k] <= bagCount(k)) }
const stallPriceOk = (v) => Number.isInteger(v) && v >= (STALL.cfg.pmin || 1) && v <= (STALL.cfg.pmax || 99999999)
function stallSetupSum() {
    const c = STALL.cfg, P = STALL.pick, name = cleanText(STALL.name, 40), nl = Array.from(name).length
    const total = P.reduce((a, x) => a + (stallPriceOk(x.price) ? x.price : 0), 0), fee = P.reduce((a, x) => a + (stallPriceOk(x.price) ? Math.floor(x.price * c.fee / 100) : 0), 0)
    const why = !P.length ? '先從背包選要賣的裝備' : nl < (c.name_min || 2) || nl > (c.name_max || 12) ? `店名要 ${c.name_min || 2}–${c.name_max || 12} 個字` : P.some((x) => !stallPriceOk(x.price)) ? '每件商品都要訂價' : !stallStkOk() ? '上架數量超過背包裡的數量' : (save.gold | 0) < c.rent ? `金幣不足（租金 ◉ ${c.rent.toLocaleString()}）` : ''
    return { total, fee, why }
}
function stallSumHtml() {
    const c = STALL.cfg, s = stallSetupSum()
    return `<div class="gsum"><span>全部賣出可得</span><span><b>◉ ${(s.total - s.fee).toLocaleString()}</b></span></div><div class="fnote">售價合計 ◉ ${s.total.toLocaleString()}，成交時扣 ${c.fee}% 手續費（◉ ${s.fee.toLocaleString()}）。<br>開張租金 ◉ ${c.rent.toLocaleString()}（持有 ◉ ${(save.gold | 0).toLocaleString()}），營業 ${c.hours} 小時，租金不退還。</div>`
        + `<button class="btn big" data-sdo="place"${s.why ? ' disabled' : ''}>${s.why || '下一步：選擇擺攤位置'}</button>`
}
function renderStall() {
    if (!stallOpen()) return
    const c = STALL.cfg; let h = '', title = '攤位'
    if (STALL.mode === 'setup') {
        title = '擺攤準備'; const P = stallPicks(), max = c.max || 8
        h += `<p class="fq">市集登記簿：「攤位開張後會留在原地營業 ${c.hours} 小時——你可以離開、出征或下線，買到的人付的金幣會用信件寄給你。」</p><div class="fmain">`
        h += `<div class="fl wide"><div class="jl-t"><b>背包</b><small>點選要上架的裝備（最多 ${max} 件）</small></div><div class="dgrid">`
        h += save.bag.map((o, i) => slotHtml('b' + i, o).replace('class="slot', `class="slot${o && !stallCan(o) ? ' noenh' : ''}${o && P.some((x) => x.u === o.u) ? ' pick' : ''}`).replace(' bad', '').replace('data-k=', 'data-sb=')).join('')
        h += `</div><div class="fnote">只有裝備能擺攤（強化過的也可以）${BL.real ? '；破碎精華與祝福強化石可以整包上架（自己訂數量與整包售價）' : ''}；強化石、藥水、卷軸等道具不能上架。<br>上架的裝備會交給市集保管，不在背包也不在倉庫；沒賣掉的會在收攤時寄回信箱。</div></div><div class="fr">`
        h += `<div class="srow"><span>店名</span><input id="stallName" class="field" maxlength="${c.name_max || 12}" value="${fgEsc(STALL.name)}" placeholder="${c.name_min || 2}–${c.name_max || 12} 個字" autocomplete="off" spellcheck="false"></div>`
        h += '<div class="srow"><span>布棚</span><span class="stints">' + STALL_TINT.slice(0, c.tints || 6).map((col, i) => `<button class="stint${STALL.tint === i ? ' on' : ''}" data-stint="${i}" style="background:repeating-linear-gradient(115deg,${col} 0 5px,${STALL_CREAM[i]} 5px 10px)" title="${STALL_TINT_N[i]}布棚"></button>`).join('') + '</span></div>'
        h += `<div class="jl-t"><b>商品</b><small class="${P.length >= max ? 'no' : ''}">${P.length} / ${max}</small></div><div class="slist">`
        if (!P.length) h += '<div class="fnone">從左邊的背包選裝備</div>'
        for (const [xi, x] of P.entries()) {
            const o = save.bag.find((b) => b && b.u === x.u), I = ITEMS[o.k], q = RARITY[I.q || 0]
            h += `<div class="sitem"><span class="slot q${I.q || 0}"><i class="ico" style="${icoPos(I)}"></i>${o.e ? `<em class="en">+${o.e}</em>` : ''}</span><b style="color:${q[1]}">${fgEsc(instName(o))}</b>${x.k ? `<label>×<input class="field sqty" data-sn="${xi}" inputmode="numeric" maxlength="4" value="${x.n || ''}" placeholder="數量" autocomplete="off"></label>` : ''}<label>◉<input class="field sprice" data-sp="${xi}" inputmode="numeric" maxlength="8" value="${x.price || ''}" placeholder="${x.k ? '整包售價' : '售價'}" autocomplete="off"></label><button class="fbtn" data-sx="${xi}" title="取消上架">✕</button></div>`
        }
        h += `</div><div id="stallSum">${stallSumHtml()}</div></div></div>`
    } else {
        const v = STALL.v
        if (!v) h += '<div class="fnone" style="min-height:220px">正在看攤位上的商品…</div>'
        else if (v.mine) {
            title = `我的攤位「${v.name}」`
            const on = v.items.filter((it) => it.st === 'on'), sold = v.items.filter((it) => it.st === 'sold'), net = sold.reduce((a, it) => a + (+it.net || 0), 0)
            const me = STALL.map.get(v.id), near = me && Math.hypot(T.p.x - me.x, T.p.y - me.y) < me.r + 30
            h += `<p class="fq">營業中・剩餘 <b class="sleft">${stallLeft(v.exp)}</b>　｜　販售中 ${on.length} 件・已賣出 ${sold.length} 件・已入帳 <b class="sgold">◉ ${net.toLocaleString()}</b></p><div class="fmain"><div class="fl"><div class="jl-t"><b>商品</b><small>成交所得已寄到信箱</small></div><div class="slist tall">`
            for (const it of v.items) {
                const I = ITEMS[it.k]; if (!I) continue
                const q = RARITY[I.q || 0]
                h += `<button class="sitem${STALL.sel === it.id ? ' on' : ''}${it.st === 'on' ? '' : ' done'}" data-sv="${it.id}"><span class="slot q${I.q || 0}"><i class="ico" style="${icoPos(I)}"></i>${it.e ? `<em class="en">+${it.e}</em>` : ''}</span><b style="color:${q[1]}">${fgEsc(instName(it))}${(it.n || 1) > 1 ? ' ×' + it.n : ''}</b><em>${it.st === 'on' ? '◉ ' + (+it.price).toLocaleString() : it.st === 'sold' ? '已賣出' : '已返還'}</em></button>`
            }
            h += '</div></div><div class="fr">'
            const it = v.items.find((x) => x.id === STALL.sel && ITEMS[x.k])
            if (it) h += gsDetail({ k: it.k, e: it.e }, `<div class="fcost"><span>售價 ◉ ${(+it.price).toLocaleString()}</span><span class="gback">${it.st === 'sold' ? `已賣出・實收 ◉ ${(+it.net).toLocaleString()}` : it.st === 'on' ? `賣出實收 ◉ ${(+it.price - Math.floor(+it.price * v.fee / 100)).toLocaleString()}` : '已返還'}</span></div>`)
            else h += '<div class="fnone">攤位上沒有商品</div>'
            h += `<div class="fnote">手續費 ${v.fee}%，成交時從售價扣除；沒賣掉的商品會在收攤或到期時用信件寄回，沒有領取期限。</div>`
            h += `<button class="btn big${STALL.arm === -1 ? ' arm' : ''}" data-sdo="close"${STALL.busy || !near ? ' disabled' : ''}>${STALL.busy ? '收攤中…' : !near ? '走到攤位旁邊才能收攤' : STALL.arm === -1 ? `⚠ 再按一次確認收攤${on.length ? `（寄回 ${on.length} 件）` : ''}` : '收攤'}</button></div></div>`
        } else {
            title = `「${v.name}」`
            const on = v.items.filter((it) => it.st === 'on' && ITEMS[it.k])
            h += `<p class="fq">攤主：<b>${fgEsc(v.owner || '旅人')}</b>　｜　營業剩餘 ${stallLeft(v.exp)}</p><div class="gtabs"><span class="stab">販售中 ${on.length} 件</span><span class="dgold">◉ ${(save.gold | 0).toLocaleString()}</span></div><div class="fmain"><div class="fl"><div class="ggrid">`
            for (const it of on) h += `<button class="gcell${STALL.sel === it.id ? ' on' : ''}${save.gold < it.price ? ' poor' : ''}" data-sv="${it.id}"><span class="slot q${ITEMS[it.k].q || 0}"><i class="ico" style="${icoPos(ITEMS[it.k])}"></i>${it.e ? `<em class="en">+${it.e}</em>` : ''}${(it.n || 1) > 1 ? `<b>${it.n}</b>` : ''}</span><em>◉ ${(+it.price).toLocaleString()}</em></button>`
            h += `</div><div class="fnote">攤位上的商品由市集保管，買下後直接放進你的背包。<br>價格是攤主自己訂的，買之前看清楚品質、強化等級與能力。</div></div><div class="fr">`
            const it = on.find((x) => x.id === STALL.sel)
            if (!it) h += '<div class="fnone">這個攤位的商品都賣完了</div>'
            else {
                // 一次買到幾個（可堆疊的道具）與剩餘數量：只有攤位設定了才顯示
                const nn = it.n || 1, I = ITEMS[it.k], okG = save.gold >= it.price, okB = bagFree() > 0 || (!!I.stack && save.bag.some((o) => o && o.k === it.k && (o.n || 1) + nn <= I.stack)), nm = fgEsc(instName(it)) + (nn > 1 ? ` ×${nn}` : '')
                // 裝備用裝備的詳細資料（能力、比較）；道具只顯示圖示、名稱與說明
                h += (I.slot ? gsDetail({ k: it.k, e: it.e, shop: 1 }, '') : `<div class="gprev"><div class="gbig q${I.q || 0}"><i class="ico" style="${icoPos(I)}"></i></div><div><b style="color:${RARITY[I.q || 0][1]}">${fgEsc(I.name)}</b><small>道具・可堆疊（每格最多 ${I.stack}）</small></div></div><div class="gdesc">${fgEsc(I.desc || '')}</div>`) + (`<div class="fcost"><span class="${okG ? '' : 'no'}">售價 ◉ ${(+it.price).toLocaleString()}${nn > 1 ? `（${nn} 個）` : ''}<small>（持有 ${(save.gold | 0).toLocaleString()}）</small></span>${it.qty != null ? `<span class="gback">剩 ${it.qty} 份</span>` : ''}</div>`)
                if (STALL.arm === it.id && okG && okB) h += `<div class="sconf"><div>確定用 <b>◉ ${(+it.price).toLocaleString()}</b> 買下<br><b style="color:${RARITY[ITEMS[it.k].q || 0][1]}">【${nm}】</b>？</div><div class="sbtns"><button class="btn big" data-sdo="buy"${STALL.busy ? ' disabled' : ''}>${STALL.busy ? '交易中…' : '確認購買'}</button><button class="btn" data-sdo="no"${STALL.busy ? ' disabled' : ''}>取消</button></div></div>`
                else h += `<button class="btn big" data-sdo="arm"${okG && okB && !STALL.busy ? '' : ' disabled'}>${!okG ? '金幣不足' : !okB ? '背包已滿' : '購買　◉ ' + (+it.price).toLocaleString()}</button>`
            }
            h += '</div></div>'
        }
    }
    $('#stallTitle').textContent = title; $('#stallBody').innerHTML = h; $('#stallWin').classList.toggle('busy', STALL.busy); layoutTownWin('#stallWin', 700)
}
async function stallBuy() {
    const v = STALL.v, it = v && v.items.find((x) => x.id === STALL.sel && x.st === 'on'); if (!it || STALL.busy || TOWNQ.busy) return
    STALL.busy = TOWNQ.busy = true; renderStall()
    const r = await townRpc('stall_buy', { p_item: it.id, p_price: it.price })
    STALL.busy = TOWNQ.busy = false; STALL.arm = 0
    if (r.ok) {
        coinSfx(); refreshMenu(); if (r.left > 0) it.qty = r.left; else { it.st = 'sold'; STALL.sel = 0 }
        gearToast(`買下【${instName({ k: r.k, e: r.e })}】${(r.n || 1) > 1 ? ` ×${r.n}` : ''}，花費 ◉ ${(+r.price).toLocaleString()}，已放進背包。`)
        stallTell(); stallPoll(true)
    } else {
        tone(240, 0.12, 'square', 0.05, -60)
        gearToast(r.reason === 'price' ? '攤主剛改過這件商品，請重新確認。' : STALL_WHY[r.reason] || TOWN_WHY[r.reason] || TOWN_WHY.net, true)
        if (r.reason === 'closed' || r.reason === 'gone') { show('#stall', false); STALL.mode = ''; stallPoll(true); renderGear(); return }
    }
    renderStall(); renderGear(); if (STALL.mode === 'view') stallLoad(v.id)
}
async function stallShut() {
    if (STALL.busy || !STALL.v || !STALL.v.mine) return
    STALL.busy = true; renderStall(); let r
    try { r = await OLA.rpc('stall_close') } catch (e) { console.warn('stall close', e); r = { ok: false, reason: 'net' } }
    STALL.busy = false; STALL.arm = 0
    if (r && r.ok) {
        tone(420, 0.1, 'triangle', 0.06, -120); show('#stall', false); STALL.mode = ''
        gearToast(r.n ? `已經收攤，沒賣掉的 ${r.n} 件商品寄到信箱了（沒有領取期限）。` : '已經收攤。')
        stallTell(); stallPoll(true); mailPoll(true); renderGear()
    } else { gearToast(STALL_WHY[(r && r.reason) || ''] || TOWN_WHY[(r && r.reason) || 'net'] || TOWN_WHY.net, true); if (r && r.reason === 'none') { show('#stall', false); STALL.mode = ''; stallPoll(true) } else renderStall() }
}
async function stallPlaceGo() {
    if (STALL.busy || TOWNQ.busy || !STALL.place || STALL.why !== '') return
    const P = stallPicks(); if (!P.length) return stallPlaceEnd(true)
    STALL.busy = TOWNQ.busy = true; stallBar()
    const r = await townRpc('stall_open', { p_name: cleanText(STALL.name, 40), p_x: STALL.gx, p_y: STALL.gy, p_tint: STALL.tint, p_items: P.map((x) => (x.k ? { k: x.k, n: x.n, price: x.price } : { u: x.u, price: x.price })) })
    STALL.busy = TOWNQ.busy = false
    if (r.ok) {
        STALL.pick = []; stallPlaceEnd(); coinSfx(); refreshMenu(); renderGear()
        gearToast(`攤位開張了！營業 ${STALL.cfg.hours} 小時，成交所得會用信件寄給你。`)
        chatLine('sys', '', `🏪 你的攤位「${cleanText(STALL.name, 40)}」開張了。離開、出征或下線都會繼續營業；走到攤位旁邊可以查看銷售或收攤。`)
        stallTell(); await stallPoll(true)
    } else {
        tone(240, 0.12, 'square', 0.05, -60)
        gearToast(r.reason === 'spot' ? (STALL_SPOT[r.why] || STALL_WHY.spot).replace('✘ ', '') : STALL_WHY[r.reason] || TOWN_WHY[r.reason] || TOWN_WHY.net, true)
        if (r.reason === 'near' || r.reason === 'have') stallPoll(true)
        if (['name', 'name_bad', 'price', 'cannot', 'frozen', 'noitem', 'gold', 'have'].includes(r.reason)) stallPlaceEnd(r.reason !== 'have'); else { STALL.why = 'x'; stallBar() }
    }
}
{
    const box = $('#stall')
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if (STALL.busy) return
        if ((el = q('[data-sb]'))) {
            const o = instAt(el.dataset.sb); if (!o) return
            if (!stallCan(o)) { tone(240, 0.08, 'square', 0.04, -40); return gearToast(BL.real ? '這件道具不能擺攤販售（裝備、破碎精華與祝福強化石可以）。' : '這件道具不能擺攤販售（只有裝備可以）。', true) }
            const cn = stallCard(o) ? STALL.pick.filter((x) => x.u === o.u).length : 0, more = cn > 0 && cn < (o.n || 1) && STALL.pick.length < (STALL.cfg.max || 8) // 同一疊變身卡：再點一次多放一張，放滿了再點就全部取消
            const i = more ? -1 : STALL.pick.findIndex((x) => x.u === o.u)
            if (i >= 0) STALL.pick = STALL.pick.filter((x) => x.u !== o.u)
            else if (STALL.pick.length >= (STALL.cfg.max || 8)) { tone(240, 0.08, 'square', 0.04, -40); return gearToast(`一個攤位最多放 ${STALL.cfg.max || 8} 件商品。`, true) }
            else STALL.pick.push(stallStk(o) ? { u: o.u, k: o.k, n: Math.min(o.n || 1, bagCount(o.k)), price: 0 } : { u: o.u, price: 0 })
            tone(i >= 0 ? 520 : 760, 0.05, 'triangle', 0.04); renderStall()
            if (i < 0 && !hasTouch) { const inp = box.querySelector(`[data-sp="${STALL.pick.length - 1}"]`); if (inp) inp.focus() }
        }
        else if ((el = q('[data-sx]'))) { STALL.pick.splice(+el.dataset.sx, 1); tone(520, 0.05, 'triangle', 0.04); renderStall() }
        else if ((el = q('[data-stint]'))) { STALL.tint = +el.dataset.stint; tone(700, 0.05, 'triangle', 0.04); for (const b of box.querySelectorAll('.stint')) b.classList.toggle('on', b === el) }
        else if ((el = q('[data-sv]'))) { if (STALL.sel !== +el.dataset.sv) { STALL.sel = +el.dataset.sv; STALL.arm = 0; tone(760, 0.05, 'triangle', 0.04); renderStall() } }
        else if ((el = q('[data-sdo]')) && !el.disabled) {
            const a = el.dataset.sdo
            if (a === 'arm') { STALL.arm = STALL.sel; tone(700, 0.06, 'triangle', 0.05); renderStall() }
            else if (a === 'no') { STALL.arm = 0; renderStall() }
            else if (a === 'buy') stallBuy()
            else if (a === 'close') { if (STALL.arm === -1) stallShut(); else { STALL.arm = -1; tone(300, 0.08, 'square', 0.04); renderStall() } }
            else if (a === 'place') {
                if (stallSetupSum().why) return
                show('#stall', false); STALL.mode = ''; STALL.place = true; STALL.why = 'x'; show('#stallBar', true); stallBar()
                gearToast('走到想擺攤的空地——攤位會擺在你的正前方。綠色表示可以開張。')
            }
        }
        else if (e.target === box) closeStall()
    })
    box.addEventListener('input', (e) => {
        const el = e.target
        if (el.id === 'stallName') STALL.name = el.value
        else if (el.dataset.sp) { const v = el.value.replace(/[^\d]/g, '').slice(0, 8); if (v !== el.value) el.value = v; const x = STALL.pick[+el.dataset.sp]; if (x) x.price = v ? +v : 0 }
        else if (el.dataset.sn) { const v = el.value.replace(/[^\d]/g, '').slice(0, 4); if (v !== el.value) el.value = v; const x = STALL.pick[+el.dataset.sn]; if (x) x.n = v ? +v : 0 }
        else return
        const s = $('#stallSum'); if (s) s.innerHTML = stallSumHtml()
    })
    box.addEventListener('keydown', (e) => { if (e.target.tagName === 'INPUT') { e.stopPropagation(); if (e.code === 'Enter' || e.code === 'NumpadEnter') e.target.blur(); else if (e.code === 'Escape') { e.target.blur(); closeStall() } } })
    box.addEventListener('keyup', (e) => { if (e.target.tagName === 'INPUT') e.stopPropagation() })
    $('#btnStallClose').onclick = closeStall
    $('#btnStall').onclick = openStallSetup
    $('#btnStallHere').onclick = stallPlaceGo
    $('#btnStallBack').onclick = () => { if (!STALL.busy) stallPlaceEnd(true) }
    window.addEventListener('resize', () => { if (stallOpen()) layoutTownWin('#stallWin', 700) })
}
// 使用更名卷軸改名。帳號：先把待上傳的進度送出，再由伺服器扣卷軸＋改名（確保名稱唯一、卷軸真的存在）；訪客：本機直接改。
function openRename() {
    if (!bagCount('rename')) return
    const acct = !!ACCT.user, gm = acct && ACCT.role === 'gm', chk = gm ? OLNames.checkGM : OLNames.check
    if (acct && !ACCT.ready) return gearToast('帳號還沒連上伺服器，連上後再使用。', true)
    openInfo('更名卷軸', (body) => {
        const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
        add(body, 'div', 'hint', `目前名稱：${save.name}`)
        const inp = add(body, 'input', 'field'); inp.maxLength = gm ? 20 : 14; inp.placeholder = '輸入新的角色名稱'; inp.autocomplete = 'off'; inp.spellcheck = false
        const tip = add(body, 'div', 'lgTip')
        add(body, 'div', 'lgRules', (gm ? 'GM 帳號不受命名規則限制（最多 20 字）' : '2–7 個中文字或 4–14 個英數字，不可使用符號、空白、不雅字詞與保留字') + (acct ? '，名稱全服唯一。' : '。') + '改名會消耗 1 張更名卷軸。')
        const ok = add(body, 'button', 'btn big', '確定改名')
        let busy = false
        const upd = (msg) => {
            const c = chk(inp.value), same = c.ok && c.name === save.name
            tip.textContent = msg || (!inp.value ? '' : same ? NAME_WHY.same : c.ok ? '✓ 這個名稱可以使用' : c.msg)
            tip.className = 'lgTip' + (msg || (inp.value && (!c.ok || same)) ? ' bad' : c.ok ? ' ok' : '')
            ok.disabled = busy || !c.ok || same
        }
        inp.oninput = () => upd()
        inp.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter' && !ok.disabled) ok.onclick() }
        ok.onclick = async () => {
            const c = chk(inp.value); if (!c.ok || c.name === save.name) return upd()
            const old = save.name
            if (!acct) { if (!takeItem('rename', 1)) return upd(NAME_WHY.noitem); save.name = c.name; persist() }
            else {
                busy = true; ok.textContent = '改名中…'; upd()
                let r
                try {
                    for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await new Promise((f) => setTimeout(f, 200)) }
                    r = ACCT.dirty ? { ok: false, reason: 'stale' } : await OLA.rpc('rename_with_item', { p_name: c.name, p_rev: ACCT.rev })
                } catch (e) { console.warn('rename', e); r = { ok: false, reason: 'net' } }
                busy = false; ok.textContent = '確定改名'
                if (!r.ok) { upd(r.reason === 'taken' ? `「${c.name}」已經有人使用了，請換一個` : NAME_WHY[r.reason] || NAME_WHY.net); if (r.reason === 'stale') cloudPush(); return }
                takeItem('rename', 1); save.name = r.name; ACCT.name = r.name; ACCT.rev = r.rev; persist(); putMeta()
            }
            show('#info', false); $('#nameIn').value = save.name
            tone(523, 0.12, 'triangle', 0.09); tone(784, 0.25, 'triangle', 0.09, 0, 0.12)
            gearToast(`角色名稱已從「${old}」改為「${save.name}」。`); renderGear(); NET.acc = Math.max(NET.acc, 0)
        }
        upd(); setTimeout(() => inp.focus(), 50)
    })
}
// 舊標題畫面（帳號系統公開前，一般玩家看到的）：名字直接從輸入框拿
function oldStart() { save.name = cleanText($('#nameIn').value, 12) || save.name || '勇者' + String(1000 + ((Math.random() * 9000) | 0)); $('#nameIn').value = save.name; persist(); enterTown(false) }
$('#btnStart').onclick = oldStart
$('#btnRetry').onclick = () => (G && G.run && G.run.bd ? bossDrill(G.bd.full ? 3 : bdVer(G.bd), G.dfi, G.dgi) : startGame())
// GM 觀戰時的傳奇事件入口：和營運管理的「傳奇事件」分頁走同一個伺服器函式（立即觸發、死亡騎士 90 秒、發廣播）；要改設定或取消到分頁裡操作
$('#btnWatchLg').onclick = () => {
    const run = WATCH.rid, name = WATCH.name; if (!isGM() || !run || state !== 'watch') return
    if (!confirm(`對「${name}」立即觸發傳奇事件：${FORMS.dk.name} ${FORMS.dk.secs} 秒，發送全服廣播。\n這一場的掉落與結算照常。確定嗎？\n（要調整秒數、改成「下次絕境」或取消，請到 營運管理 → 事件 → 傳奇事件）`)) return
    OLA.rpc('gm_legend_set', { p_run: run, p_form: 'dk', p_secs: FORMS.dk.secs, p_mode: 'now', p_bc: true }).then((r) => {
        if (r && r.ok) { lgPing(run); acctNote(`已對「${name}」觸發傳奇事件`, 5000) }
        else acctNote('沒有觸發：' + ({ off: '這一站尚未開放 GM 傳奇事件', norun: '這一場已經結束', old: '這位玩家的遊戲還沒更新到支援傳奇事件的版本', dup: '這一場已經有一個傳奇事件（一場最多一次）', used: '這位玩家這一場已經覺醒過', banned: '這個帳號停權中' }[r && r.reason] || '伺服器沒有回應'), 7000)
    }).catch((e) => acctNote(noFn(e) ? '伺服器還沒有這項功能' : '沒有觸發：網路或權限問題', 6000))
}
$('#btnWatchExit').onclick = () => { if (performance.now() - WATCH.t0 > 500) watchStop('') }
for (const b of document.querySelectorAll('#watchBar [data-cheer]')) b.onclick = () => cheerSend(+b.dataset.cheer)
$('#btnMenu').onclick = () => enterTown(true)
$('#btnTfTest').onclick = () => tfTest()
$('#btnBeamPv').onclick = () => { togglePause(); beamPreview() }
$('#btnQuit').onclick = () => { if (G.run && G.run.void) { G.quit = true; voidOver(false); return } if (G.gearOn && !G.ghost) { G.quit = true; gameOver(); return } jobGain(); bankRun(); enterTown(true) } // 掉落系統：撤退也要結算（已經掉的戰利品照樣帶回）
$('#btnEndNow').onclick = () => endRun()
$('#btnTownExit').onclick = toMenu
$('#btnTownMute').onclick = () => setMute(!save.mute)
$('#btnNews').onclick = openNews
$('#btnTownGM').onclick = () => openGM() // 營運管理：只有 GM 看得到（gmHud）；畫面程式在 GM 第一次打開時才下載
newsDot()
$('#btnAct').onclick = interact
$('#btnSend').onclick = () => { sendChat(); $('#chatIn').blur() }
$('#btnInfoClose').onclick = () => { MIR.on = false; show('#info', false) }
$('#btnInfoX').onclick = () => { MIR.on = false; show('#info', false) } // 右上角固定的 ✕：捲到哪裡都能直接關閉
$('#chatIn').addEventListener('focus', () => $('#chat').classList.add('open'))
$('#chatIn').addEventListener('blur', () => { $('#chat').classList.remove('open'); const l = $('#chatLog'); l.scrollTop = l.scrollHeight })
$('#nameIn').value = save.name
if ('ontouchstart' in window) $('#chatIn').placeholder = '點此聊天（公開頻道）'
$('#btnTownMute').classList.toggle('off', save.mute)
// 手機鍵盤彈出時，把聊天列頂到鍵盤上方
if (window.visualViewport) {
    const vv = window.visualViewport, kb = () => { const k = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)); document.documentElement.style.setProperty('--kb', k + 'px'); document.documentElement.classList.toggle('kbo', k > 80) }
    vv.addEventListener('resize', kb); vv.addEventListener('scroll', kb)
}
$('#btnResume').onclick = togglePause
$('#btnPause').onclick = togglePause
$('#btnSet').onclick = () => { if (setOpen()) closeSet(); else openSet() }
$('#btnTownSet').onclick = () => openSet()
$('#btnSetClose').onclick = closeSet
$('#settings').addEventListener('pointerdown', (e) => { if (e.target.id === 'settings') closeSet() })
$('#btnChat').onclick = () => { if (BC.on) $('#bchatIn').focus(); else openBattleChat() } // 聊天開著時再按：回到輸入欄（不恢復戰鬥）
$('#btnWChat').onclick = () => { if (BC.on) closeBattleChat(); else openBattleChat() } // 觀戰列的聊天按鈕（v1.11.1）：開／收聊天，觀戰不中斷
$('#btnWChat').addEventListener('pointerdown', (e) => { if (BC.on) e.preventDefault() }) // 聊天開著時按：不讓輸入框先失焦（手機鍵盤不會先收起再跳動）
$('#bchatSend').onclick = bchatSend
$('#bchatX').onclick = closeBattleChat
// v1.1.1 戰鬥聊天的操作：
//   手機鍵盤的「送出」：Android 的輸入法（Gboard 等）按鍵時 keyCode 一律是 229，keydown 判斷不了 Enter，改由表單送出事件處理
//   （只有一個輸入框的表單，按 Enter／送出就會觸發；選字中的 Enter 不會觸發）。電腦上的 Enter 在 keydown 已經處理並擋掉預設動作，不會送兩次。
//   點按鈕時不讓輸入框失去焦點（不然手機鍵盤會先收起、畫面跳動）。
//   收起鍵盤、輸入框失去焦點、選字、點聊天介面其他地方都不會恢復戰鬥：只有「回到戰鬥」按鈕會（v1.1.1 實測回饋）。
$('#bchatForm').addEventListener('submit', (e) => { e.preventDefault(); bchatSend() })
for (const id of ['#bchatSend', '#bchatX']) $(id).addEventListener('pointerdown', (e) => e.preventDefault())
$('#btnMute').onclick = () => setMute(!save.mute)
$('#btnShopClose').onclick = () => show('#shop', false)
$('#btnEndless').onclick = () => { G.endless = true; state = 'play'; show('#over', false); playBgm('battle'); banner('無盡模式') }
$('#btnDash').addEventListener('pointerdown', (e) => { e.preventDefault(); dash() })
$('#btnMute').classList.toggle('off', save.mute)

window.addEventListener('keydown', (e) => {
    // 在輸入框打字時：不要觸發遊戲按鍵（WASD、M、P…）；注音／倉頡選字中的 Enter 也不算送出
    if (e.target && e.target.tagName === 'INPUT') {
        if (e.code === 'Enter' || e.code === 'NumpadEnter') {
            if (e.isComposing || e.keyCode === 229) return
            e.preventDefault()
            if (e.target.id === 'chatIn') { sendChat(); e.target.blur() } else if (e.target.id === 'bchatIn') bchatSend(); else if (e.target.id === 'lgName') { if (LG.submit) LG.submit() } else if (e.target.id === 'crName') { if (CR.submit) CR.submit() } else if (e.target.id === 'nameIn') oldStart()
        } else if (e.code === 'Escape') e.target.blur() // 戰鬥聊天的輸入框也只是收起輸入，不會恢復戰鬥
        return
    }
    if (Q.dlg) { Q.key(e); return }
    if (state === 'create') { if (e.code === 'Escape') crBack(); else if (e.code === 'KeyM') setMute(!save.mute); return }
    if (setOpen()) { if (e.code === 'Escape' || e.code === 'KeyO') closeSet(); else if (e.code === 'KeyM') setMute(!save.mute); return } // 設定視窗開著：只處理關閉與靜音
    if (e.code === 'KeyO' && !e.repeat && v101On() && (state === 'town' ? !townBusy() : state === 'watch' || (!!G && !!BATTLE_ST[state]))) { openSet(); return }
    if ((e.code === 'Enter' || e.code === 'NumpadEnter') && BC.on) { e.preventDefault(); $('#bchatIn').focus(); return } // 聊天開著但輸入欄收起了：Enter 回到輸入欄
    if ((e.code === 'Enter' || e.code === 'NumpadEnter') && !e.repeat && (state === 'play' || state === 'watch' || (state === 'pause' && !$('#pause').classList.contains('hidden'))) && bchatOk()) { e.preventDefault(); openBattleChat(); return }
    keys[e.code] = true
    if (e.code === 'Space' || e.code === 'ShiftLeft') { e.preventDefault(); dash() }
    if (BC.on && (e.code === 'Escape' || e.code === 'KeyP')) return // 戰鬥聊天開著：Esc／P 不關聊天、不切換暫停（只有「回到戰鬥」會）
    if (e.code === 'Escape' || e.code === 'KeyP') togglePause()
    if (state === 'watch' && (e.code === 'Escape' || e.code === 'KeyE')) { watchStop(''); return }
    if (e.code === 'KeyM') setMute(!save.mute)
    if (state === 'levelup' && /^(Digit|Numpad)[123]$/.test(e.code)) choose(+e.code.slice(-1) - 1)
    if (state === 'play' && G && G.raid && !e.repeat && /^(Digit|Numpad)[123]$/.test(e.code)) RAID.key(+e.code.slice(-1) - 1)
    if (state === 'chest' && !e.repeat) { const n = /^(Digit|Numpad)[123]$/.test(e.code) ? +e.code.slice(-1) : 0; if (n && chestIt) chestPick(n - 1) }
    if (state === 'wheel' && !e.repeat && (e.code === 'Enter' || e.code === 'Space')) { const b = $('#whBtn'); if (b && !b.disabled) b.click() }
    if (e.code === 'Enter' && state === 'menu' && townBusy() === false) { if (newLogin()) lgEnter(); else oldStart() }
    else if (state === 'town' && !e.repeat) {
        if (e.code === 'Escape' && STALL.place) { if (!STALL.busy) stallPlaceEnd(true) }
        else if (e.code === 'Escape') { if (!townBusy() && (GW.bag || GW.eq)) { GW.bag = GW.eq = false; hideTip(); renderGear() } if (jobOpen()) closeJob(); else if (RAID && RAID.isOpen()) RAID.close(); else if (expOpen()) closeExp(); else if (forgeOpen()) closeForge(); else if (depotOpen()) closeDepot(); else if (gshopOpen()) closeGShop(); else if (stallOpen()) closeStall(); else if (mailOpen()) closeMail(); else { show('#shop', false); show('#info', false) } }
        else if (townBusy()) { if (jobOpen()) { if (e.code === 'KeyK') closeJob() } else if (mailOpen()) { if (e.code === 'KeyL') closeMail() } else if (expOpen()) { if (e.code === 'ArrowLeft' || e.code === 'KeyA') expPick(EX.dgi - 1); else if (e.code === 'ArrowRight' || e.code === 'KeyD') expPick(EX.dgi + 1) } else if (e.code === 'Enter') { show('#shop', false); show('#info', false) } }
        else if (e.code === 'KeyK' && jobOn()) openJob()
        else if (e.code === 'Enter' || e.code === 'NumpadEnter') { e.preventDefault(); $('#chatIn').focus() }
        else if (e.code === 'KeyE' || e.code === 'Space') interact()
        else if (e.code === 'KeyN') openNews()
        else if (e.code === 'KeyL' && mailOn()) openMail()
        else if (e.code === 'KeyI' || e.code === 'KeyB') toggleGear('bag')
        else if (e.code === 'KeyC') toggleGear('eq')
    }
    if (e.code.startsWith('Arrow')) e.preventDefault()
})
window.addEventListener('keyup', (e) => { keys[e.code] = false })

// ── 虛擬搖桿
// 舊版只靠 canvas 上的 pointerup / pointercancel 來放開搖桿。手機上長按不放時，系統手勢（通知列、返回手勢、
// 截圖、長按選單、來電…）可能把那根手指的「放開」事件吃掉，搖桿就永遠停在 on，而且因為「已有搖桿時忽略新觸控」，
// 之後怎麼點都救不回來——角色會朝最後的方向一直走。
// 現在觸控一律以 Touch 事件的 e.touches（瀏覽器回報「此刻還在螢幕上的手指」）為準：每次任何觸控事件都核對一次，
// 搖桿那根手指不在名單上就立刻放開；滑鼠／觸控筆則走 pointer 事件並補上 window 層級與 lostpointercapture 的保險。
let touchMode = false
const hasTouch = 'ontouchstart' in window
const joyOK = () => state === 'play' || (state === 'town' && !townBusy())
function joyStart(id, x, y, touch) { joy.on = true; joy.touch = touch; joy.id = id; joy.ox = joy.x = x; joy.oy = joy.y = y }
function joyStop() { joy.on = false; joy.id = -1 }
const touchSync = (e) => {
    if (!joy.on || !joy.touch) return
    let t = null; for (const x of e.touches) if (x.identifier === joy.id) t = x
    if (t) { joy.x = t.clientX; joy.y = t.clientY } else joyStop()
}
for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) window.addEventListener(t, touchSync, { capture: true, passive: true })
cv.addEventListener('touchstart', (e) => {
    touchMode = true
    const ae = document.activeElement; if (ae && ae.tagName === 'INPUT') ae.blur()
    if (!joyOK() || joy.on) return // 第二根手指不搶走搖桿（過期的搖桿已在上面的 touchSync 被清掉）
    const t = e.changedTouches[0]; joyStart(t.identifier, t.clientX, t.clientY, true)
}, { passive: true })
cv.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && hasTouch) return // 觸控交給上面的 Touch 事件
    touchMode = e.pointerType !== 'mouse'
    const ae = document.activeElement; if (ae && ae.tagName === 'INPUT') ae.blur()
    if (!joyOK() || (joy.on && joy.touch)) return
    joyStart(e.pointerId, e.clientX, e.clientY, false) // 滑鼠只有一個指標：若上一次的放開事件遺失，這裡直接重新開始
    try { cv.setPointerCapture(e.pointerId) } catch (_) { }
})
window.addEventListener('pointermove', (e) => {
    if (!joy.on || joy.touch || e.pointerId !== joy.id) return
    if (e.pointerType === 'mouse' && e.buttons === 0) return joyStop() // 按鍵其實已放開
    joy.x = e.clientX; joy.y = e.clientY
})
const joyEnd = (e) => { if (joy.on && !joy.touch && e.pointerId === joy.id) joyStop() }
window.addEventListener('pointerup', joyEnd); window.addEventListener('pointercancel', joyEnd); cv.addEventListener('lostpointercapture', joyEnd)
// 手機瀏覽器在滑動、網址列伸縮、系統手勢時常會送出 window blur，但頁面其實還在前景；
// 觸控操作時只在頁面真的被隱藏（切到別的分頁／App）才自動暫停，鍵鼠操作維持失焦即暫停。
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; if (touchMode) return; joyStop(); if (state === 'play' && !(G && G.raid)) togglePause() })
document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (state === 'watch') { WATCH.last = performance.now(); WATCH.ping = 0 } return } for (const k in keys) keys[k] = false; joyStop(); ckSave(); if (state === 'play') togglePause() })
window.addEventListener('pagehide', () => { joyStop(); ckSave() })
window.addEventListener('keydown', () => { touchMode = false }, true)
// 擋掉會打斷遊戲的瀏覽器手勢：下拉重新整理、邊緣滑動、雙指縮放（iOS 會進分頁總覽）、雙擊放大
const stopGesture = (e) => { if (e.cancelable && !e.target.closest('.box, .panel, button, input, #chatLog, .win, #tip, #create')) e.preventDefault() }
for (const t of ['touchstart', 'touchmove', 'touchend']) document.addEventListener(t, stopGesture, { passive: false })
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(t, (e) => e.preventDefault(), { passive: false })
document.addEventListener('dblclick', (e) => e.preventDefault())
document.addEventListener('pointerdown', () => { initAudio(); if ((state === 'menu' || state === 'town') && bgmNow !== 'menu' && bgmNow !== 'soul') playBgm('menu') }, { once: false })
document.addEventListener('contextmenu', (e) => e.preventDefault())

// ───────────────────────── update ─────────────────────────
let hudAcc = 0
function update(dt) {
    G.t += dt
    updatePlayer(dt)
    if (G.raid) RAID.tick(dt)
    if (G.pot) potTick(dt)
    if (!G.p.dead) { if (!(G.endT > 0) && !G.demo && !G.raid) director(dt); if (G.tf) tfTick(dt); else if (G.run && G.run.lg) lgGo(false); if (!(G.raid && RAID.hold())) updateWeapons(dt); if (G.gearOn) buffTick(dt) } // 團本：開場選卡、階段轉換、倒數與勝利演出時不自動攻擊
    endTick(dt)
    updateEnemies(dt); updateShots(dt); updatePickups(dt)
    for (let i = G.pending.length - 1; i >= 0; i--) { const q = G.pending[i]; q.t -= dt; if (q.t <= 0) { G.pending.splice(i, 1); q.fn() } }
    for (let i = G.fx.length - 1; i >= 0; i--) {
        const f = G.fx[i]; f.t += dt
        if (f.up) f.up(f, dt) // 弓手／武士的持續型特效：自帶更新函式
        if (f.mir) { /* 團本裡隊友的技能特效：只畫，不結算傷害 */ }
        else if (f.type === 'fire') { // 烈火斬的火海：持續點燃踏進來的敵人
            if (f.dmg) { f.tick -= dt; if (f.tick <= 0 && f.t < f.life - 0.3) { f.tick = 0.5; aoe(f.x, f.y, f.R, f.dmg, 0, (e) => ignite(e, f.burnD, 2)) } }
        }
        else if (f.type === 'cloud') {
            f.tick -= dt
            if (f.tick <= 0 && f.t < f.life * 0.82) { f.tick = 0.5; aoe(f.x, f.y, f.R, f.ramp ? f.dmg * (1 + Math.min(0.6, 0.15 * f.t)) : f.dmg, 0, f.slow || f.corr ? (e) => { if (f.slow) e.slow = Math.max(e.slow, 1); if (f.corr) e.corr = 1.2 } : null) }
        } else if (f.type === 'hole') {
            if (f.t < f.dur) {
                for (const e of G.enemies) {
                    if (e.hp <= 0 || e.d.boss) continue
                    const dx = f.x - e.x, dy = f.y - e.y, d = Math.hypot(dx, dy)
                    if (d < f.R + e.r && d > 10) { const v = (e.elite ? 50 : 150) * (f.pull || 1) * dt; e.x += (dx / d) * v; e.y += (dy / d) * v }
                }
                f.tick -= dt; if (f.tick <= 0) { f.tick = 0.4; aoe(f.x, f.y, f.R * 0.8, f.dmg, 0) }
            } else if (!f.done) {
                f.done = true
                if (f.burst) { aoe(f.x, f.y, f.R, f.dmg * 6 * f.burst, 260); G.shake = Math.max(G.shake, 7); tone(60, 0.5, 'sawtooth', 0.12, 200) }
            }
        } else if (f.fol) { f.x = G.p.x; f.y = G.p.y + (f.oy || 0) }
        if (f.t >= f.life) G.fx.splice(i, 1)
    }
    for (let i = G.corpses.length - 1; i >= 0; i--) { const c = G.corpses[i]; c.t += dt; if (c.t > (c.L || 0.9)) G.corpses.splice(i, 1) }
    for (let i = G.nums.length - 1; i >= 0; i--) { const n = G.nums[i]; n.t += dt; if (n.t > 0.7) G.nums.splice(i, 1) }
    for (let i = G.telegraphs.length - 1; i >= 0; i--) { const t = G.telegraphs[i]; t.t += dt; if (t.t >= t.life) G.telegraphs.splice(i, 1) }
    if (G.shake > 0) G.shake = Math.max(0, G.shake - dt * 30)
    if (G.raid) { /* 團本：選卡不暫停戰鬥（RAID.tick 處理） */ }
    else if (G.lvlQueue > 0 && state === 'play' && !G.p.dead) { G.lvlQueue--; chooseLock = performance.now() + 350; openLevelUp(false) }
    hudAcc += dt
    if (hudAcc > 0.1) { hudAcc = 0; hudDraw((G.p.xp / xpNeed(G.p.lvl)) * 100); { const wn = SPEC.on ? SPEC.viewers.size : 0; if (wn !== hudWn) { hudWn = wn; $('#watchers').innerHTML = wn ? `👁 ${wn}<span class="wtx">人觀戰中</span>` : '' } } }
}
let hudWn = -1 // 觀戰人數：只有變了才改 DOM
function hudDraw(xpPct) {
    $('#xpfill').style.width = clamp(xpPct, 0, 100) + '%'
    $('#lvl').textContent = 'Lv ' + G.p.lvl; $('#timer').textContent = G.raid ? RAID.clock() : fmtTime(G.t)
    $('#kills').textContent = '☠ ' + G.kills; $('#gold').textContent = '◉ ' + G.gold
    $('#lootc').textContent = G.loot && G.loot.length ? '⚔ ' + G.loot.length : ''
    if (G.boss) $('#bossfill').style.width = clamp((G.boss.hp / G.boss.maxHp) * 100, 0, 100) + '%'
    if (G.tf || TFH.txt) tfHud()
}

// ───────────────────────── spectate（勇者榜即時觀戰） ─────────────────────────
// 沒有伺服器，所以由「被觀看的玩家」自己把畫面狀態發到 s/<id>，觀眾訂閱後在本機重畫。
// 為了不拖慢戰鬥中的玩家：
//   1. 沒人看就完全不送——觀眾每 2 秒往 w/<id> 報到一次，6 秒沒報到就停。
//   2. 每秒只送 5 次快照（暫停／升級畫面時 1 次；狀態切換的當下另外立刻補送一次），而且只送鏡頭附近的東西；觀眾端自己內插出流暢的移動。
//   3. 怪物／寶石／子彈用二進位（每隻怪 9 bytes），一個快照通常 1–3 KB；打包只是一次線性掃描。
// 快照格式：[u16 檔頭長度][檔頭 JSON][怪物 ×9B：id u16, dx i16, dy i16, b1, b2, hp][寶石 ×5B：dx, dy, 等級][子彈 ×10B：種類, dx, dy, vx, vy, r]
//   b1 = 種類低 3 位 | 方向(3)<<3 | 精英<<6 | 受擊<<7　　b2 = 動作(2：1 蓄力 2 收招 3 射擊) | 緩速<<2 | 霸王<<3 | 死亡<<4 | 凍結<<5 | 燃燒<<6 | 種類第 4 位<<7
// 特效、傷害數字、王的預警圈是「事件」：產生的當下記下來，跟著下一個快照送出，觀眾端從頭播放。
// v1.4.1 觀戰效能原則：正在遊玩的玩家優先。
//   4. 觀眾必須是伺服器發過觀戰資格的帳號（報到要簽名，見 specIn）；同一個帳號只算一次。觀眾斷線、關掉分頁、切到背景（不再報到）6 秒後就不算。
//   5. 網路塞住（瀏覽器裡還沒送出的資料超過 16 KB）就丟掉這次的快照、等下一次，不排隊、不補送；觀眾端靠內插撐過去。
//   6. 一份快照只發一次到中繼頻道，由中繼分送給所有觀眾：觀眾多寡不影響遊玩者的打包次數與上傳量。
// stat：效能統計（測試與「顯示效能資訊」用）：n 送出幾個、b 位元組、ms 打包總毫秒、mx 最大一次、drop 因網路塞住丟掉幾個
const SPEC = { viewers: new Map(), on: false, acc: 0, st: -1, pick: null, fx: [], nums: [], dead: [], tg: [], cs: [], cheers: 0, buf: new Uint8Array(32768), stat: { n: 0, b: 0, ms: 0, mx: 0, drop: 0, bmx: 0 } }
const SPEC_BUF = 16384
// 這一場可以被觀看嗎：有伺服器場次與觀戰密鑰、玩家允許觀戰、不是測試中的副本
const specRid = () => (G && !G.ghost && G.run && G.run.id && G.run.sk && setOf().spec && !isTestDg(G.dg) ? G.run.id : '')
const WATCH = { id: '', name: '', cls: 0, t0: 0, last: 0, iv: 0.2, k: 0, ping: 0, lbl: '', u: '', n: '', key: null, rid: '', cd: -1e9, nc: false, mine: [], joining: false }
const ETK = Object.keys(ET), SHOTK = ['ember', 'orb', 'blade', 'eshot', 'soul', 'arrow', 'farrow', 'iarrow', 'wave', 'gale', 'sblade'], ITEMK = ['coin', 'potion', 'scroll', 'chest', 'gear'] /* 'potion'：精英掉落的治癒藥水（舊版的立即補血道具已停用，沿用同一個編號） */, GEMV = [1, 5, 20]
const NUMC = ['#fff', '#ffd04a', '#ff5a5a', '#8fd0ff', '#6aff8a', '#ff9a4a']
const FX_TYPES = ['spr', 'slash', 'bolt', 'puff', 'frost', 'quake', 'cloud', 'hole', 'laser', 'chain', 'fire', 'gslash', 'ring', 'tether', 'rain', 'aim', 'snipe', 'cut', 'xslash', 'iai', 'dline', 'ghost', 'frostz', 'rift', 'gquake', 'gsweep', 'gcrash', 'soulb', 'grock']
const FX_NUM = ['x', 'y', 'life', 's', 'f0', 'f1', 'loop', 'g', 'fol', 'fade', 'a', 'R', 'arc', 'len', 'wid', 'dur', 'seed']
const FX_DROP = { hit: 1, tick: 1, dmg: 1, done: 1, burst: 1, slow: 1, freeze: 1, burnD: 1, corr: 1, pull: 1 }
const tenc = new TextEncoder(), tdec = new TextDecoder()
const specJson = (k, v) => (FX_DROP[k] ? undefined : k === 't' ? 0 : typeof v === 'number' ? Math.round(v * 100) / 100 : v)
const i16 = (v) => clamp(Math.round(v), -32768, 32767)

// ── 傳送端（戰鬥中的玩家）
function specTick(dt) {
    const live = !!specRid() && NET.c && NET.c.online && (state === 'play' || state === 'levelup' || state === 'pause' || state === 'over' || state === 'chest' || state === 'wheel')
    if (!live) { SPEC.on = false; if (SPEC.viewers.size && !(G && G.run && setOf().spec)) SPEC.viewers.clear(); return }
    const now = performance.now()
    for (const [id, v] of SPEC.viewers) if (now - v.at > 6000) SPEC.viewers.delete(id)
    const on = SPEC.viewers.size > 0
    if (on !== SPEC.on) { SPEC.on = on; SPEC.ptAt = 0; SPEC.fx.length = SPEC.nums.length = SPEC.dead.length = SPEC.tg.length = 0; SPEC.acc = 9; SPEC.st = -1; SPEC.pick = null }
    if (!on) return
    // 狀態一變（開始選升級／選完／暫停／倒下）就立刻補送一個快照，不等下一個週期：
    // 否則觀眾要晚最多 1 秒才知道對方停下來了，期間畫面會自己亂跑再被拉回來（看起來就是卡頓）
    const stc = specSt()
    SPEC.acc += dt
    if (stc === SPEC.st && SPEC.acc < (stc === 0 ? 0.2 : 1)) return
    SPEC.acc = 0; SPEC.st = stc
    if (NET.c.buffered > SPEC_BUF) { SPEC.stat.drop++; SPEC.fx.length = SPEC.nums.length = SPEC.dead.length = SPEC.tg.length = 0; return } // 網路塞住：丟掉這次（過期的特效事件也一起丟），等下一次
    const t0 = performance.now()
    try { specSend(stc) } catch (e) { console.warn('spec send', e) }
    const ms = performance.now() - t0, S = SPEC.stat; S.ms += ms; if (ms > S.mx) S.mx = ms
}
const specSt = () => (state === 'play' ? 0 : state === 'levelup' ? 1 : state === 'pause' || state === 'chest' || state === 'wheel' ? 2 : (G.won && !G.p.dead ? 4 : 3))
// 王的狀態：[名稱, 生命千分比, 護盾｜破綻｜狂暴]；新版霸王格擋中多送 [方向×100, 架勢剩餘千分比]，啃肉中再多送打斷進度千分比（沒有就不佔位元組）
function specBoss(b) {
    const o = [b.name, Math.round((b.hp / b.maxHp) * 1000), (b.shield ? 1 : 0) | (b.vuln > 0 ? 2 : 0) | (b.rage ? 4 : 0)], a = b.act
    const eat = b.m && a && a.k === 'eat' ? Math.round(clamp((b.m.dmT - a.dm0) / (b.maxHp * GK.eat.cut), 0, 1) * 1000) + 1 : 0
    if (b.bar) o.push([0, Math.round(clamp(b.bar.pool / b.bar.max, 0, 1) * 1000)]) // 巫妖王的魂盾：只送剩餘量
    else if (b.gd || eat) o.push(b.gd ? [Math.round(b.gd.a * 100), Math.round(clamp(b.gd.pool / b.gd.max, 0, 1) * 1000)] : 0)
    if (eat) o.push(eat)
    return o
}
function specSend(stc) {
    const p = G.p, px = Math.round(p.x), py = Math.round(p.y), RX = 820, RY = 540
    const es = [], gs = [], ss = [], items = []
    for (const e of G.enemies) { if (e.hp > 0 && Math.abs(e.x - px) < RX && Math.abs(e.y - py) < RY) { es.push(e); if (es.length >= 240) break } }
    const dead = SPEC.dead.splice(0, 120)
    for (const g of G.gems) { if (Math.abs(g.x - px) < RX && Math.abs(g.y - py) < RY) { gs.push(g); if (gs.length >= 200) break } }
    for (const s of G.shots) { if (ss.length < 60 && s.type !== 'bone') ss.push(s) }
    for (const s of G.eshots) { if (ss.length < 80) ss.push(s) }
    for (const it of G.items) { const dx = it.x - px, dy = it.y - py; if (Math.abs(dx) < RX && Math.abs(dy) < RY && items.length < 40) { const ti = ITEMK.indexOf(it.type); if (ti >= 0) items.push(ti === 4 ? [4, Math.round(dx), Math.round(dy), (ITEMS[it.k] && ITEMS[it.k].q) | 0] : [ti, Math.round(dx), Math.round(dy)]) } } // v1.13.0：裝備多送品質（觀戰端畫光束）；舊版觀戰端不認得編號 4 就略過
    const head = {
        v: 1, st: stc, gt: G.t, x: px, y: py, c: Math.max(0, CLSK.indexOf(G.cls)), dg: G.dgi, df: G.dfi, k: G.kills, g: G.gold,
        p: [p.dir, (p.moving ? 1 : 0) | (p.dead ? 2 : 0) | (p.gold > 0 ? 4 : 0) | (p.bub > 0 ? 8 : 0) | (p.shield ? 16 : 0) | (p.inv > 0 || p.god > 0 ? 32 : 0), Math.ceil(p.hp), p.maxHp, p.lvl, (p.xp / xpNeed(p.lvl)) * 100, clamp(p.dashCd / G.dashCd, 0, 1) * 100,
            p.atkDir, Math.max(0, p.atkT), Math.max(0, p.dashT), Math.max(0, G.ovT), (G.ovC / G.ovNeed) * 100, KSKK.indexOf(p.sk), Math.max(0, p.skT), p.skDir],
        w: G.weapons,
        b: G.boss ? specBoss(G.boss) : 0, sh: G.shake,
        it: items, fx: SPEC.fx.splice(0, 40), nm: SPEC.nums.splice(0, 40), tg: SPEC.tg.splice(0, 48), n: [es.length + dead.length, gs.length, ss.length]
    }
    // 互動彈幕（v1.4.1）：已驗證的讚賞／吐槽跟著下一個快照轉給其他觀眾（不另外觸發快照）；nc = 這位玩家關閉了互動彈幕
    if (SPEC.cs.length) head.cs = SPEC.cs.splice(0, 6)
    if (SPEC.say) { head.bs = SPEC.say; SPEC.say = null } // 霸王的對話：只送「第幾類、第幾句」（約 12 位元組，說話的那一次才送）
    if (!setOf().cheer) head.nc = 1
    if (G.pk) head.pc = G.pk // 這一場的時間軸倍率（v1.12.0；觀戰端的夜色跟著同一條時間軸）
    if (G.awD && AWT.on && AWT.code && AWT.tok && performance.now() - (SPEC.awAt || 0) > 1000) { SPEC.awAt = performance.now(); head.aw = [AWT.code, AWT.tok] } // 高強化光效（v1.10.0）：只送階級＋品質的代碼與村莊同一張展示憑證（約每秒一次，約 30 位元組）；光效、粒子、武器位置都由觀戰端自己算
    // 治癒藥水（v1.11.1）：[各種藥水剩餘數量（POT.list 的順序）…, 自動喝水啟用的位元]。只在數量或啟用狀態改變時送，另外每 3 秒補送一次給剛加入的觀眾（約 20 位元組）
    if (G.pot) {
        const P = G.pot, a = POT.list.map((k) => Math.max(0, P.have[k] - P.used[k])), key = a.join(',') + '|' + POT.list.reduce((b, k, i) => b | (P.set[k][0] ? 1 << i : 0), 0), now = performance.now()
        if (key !== SPEC.ptK || now - (SPEC.ptAt || 0) > 3000) { SPEC.ptK = key; SPEC.ptAt = now; head.pt = [...a, POT.list.reduce((b, k, i) => b | (P.set[k][0] ? 1 << i : 0), 0)] }
    }
    if (G.tf) head.tf = [FORMK.indexOf(G.tf.k), Math.ceil(G.tf.t)]; else if (G.nf) head.tf = [FORMK.indexOf(G.nf.k), 0] // 入體的魂魄：只有種類。 變身中：種類、剩餘秒數（沒有變身時不佔任何位元組）
    // 升級畫面：把三張選項也送過去，觀眾看得到對方正在選什麼；選完後送一次選了哪張
    if (stc === 1) head.lu = [G.luChest ? 1 : 0, choices.map((c) => [c.kind, c.k || '', c.lv || 0, c.q | 0, c.li, c.v || 0])]
    if (SPEC.pick) { head.pk = SPEC.pick; SPEC.pick = null }
    const hb = tenc.encode(JSON.stringify(head, specJson)), total = 2 + hb.length + (es.length + dead.length) * 9 + gs.length * 5 + ss.length * 10
    if (total > SPEC.buf.length) return
    const u8 = SPEC.buf, dv = new DataView(u8.buffer); let o = 2 + hb.length
    dv.setUint16(0, hb.length); u8.set(hb, 2)
    const putE = (e, isDead) => {
        dv.setUint16(o, e.id); dv.setInt16(o + 2, i16(e.x - px)); dv.setInt16(o + 4, i16(e.y - py))
        const ti = ETK.indexOf(e.type)
        u8[o + 6] = (ti & 7) | (e.dir << 3) | (e.elite ? 64 : 0) | (e.hurt > 0 ? 128 : 0)
        u8[o + 7] = (e.state === 'wind' ? 1 : e.state === 'recover' ? 2 : e.atk > 0 ? 3 : 0) | (e.slow > 0 ? 4 : 0) | (e.tier === 2 ? 8 : 0) | (isDead ? 16 : 0) | (e.freeze > 0 ? 32 : 0) | (e.burn > 0 ? 64 : 0) | (ti & 8 ? 128 : 0)
        u8[o + 8] = clamp(Math.round((e.hp / e.maxHp) * 255), 0, 255); o += 9
    }
    for (const e of es) putE(e, false)
    for (const e of dead) putE(e, true)
    for (const g of gs) { dv.setInt16(o, i16(g.x - px)); dv.setInt16(o + 2, i16(g.y - py)); u8[o + 4] = g.v >= 20 ? 2 : g.v >= 5 ? 1 : 0; o += 5 }
    for (const s of ss) {
        u8[o] = s.type ? SHOTK.indexOf(s.type) : 3; dv.setInt16(o + 1, i16(s.x - px)); dv.setInt16(o + 3, i16(s.y - py)); dv.setInt16(o + 5, i16(s.vx)); dv.setInt16(o + 7, i16(s.vy)); u8[o + 9] = clamp(Math.round(s.r || 0), 0, 255); o += 10
    }
    if (NET.c.pub('s/' + NET.id, u8.subarray(0, o))) { const S = SPEC.stat; S.n++; S.b += o; if (o > S.bmx) S.bmx = o }
}

// ── 觀看端
function ghostNew(cls) {
    return {
        ghost: true, got: false, st: 0, cls, C: CLASSES[cls], jn: {}, dgi: 0, dg: DUNGEONS[0], t: 0, kills: 0, gold: 0, ovT: 0, ovC: 0, ovNeed: 100, xpPct: 0, wkey: '', seq: 0, emap: new Map(), spinA: 0, sgt: 0, lukey: '', dfi: 0, df: DUNGEONS[0].diffs[0],
        p: { k: 0, x: 0, y: 0, sx: 0, sy: 0, tx: 0, ty: 0, hp: 1, maxHp: 1, dir: 0, moving: false, inv: 0, at: 0, atkT: 0, atkDir: 0, dashT: 0, dashCd: 0, dead: 0, lvl: 1, shield: false, sk: '', skT: 0, skDir: 0, gold: 0, bub: 0 },
        weapons: {}, gw: {}, enemies: [], corpses: [], gems: [], items: [], shots: [], eshots: [], fx: [], nums: [], telegraphs: [], boss: null, shake: 0
    }
}
// auth：spec_join 拿到的觀眾身分 { u 帳號, n 名稱, key 觀眾金鑰, rid 場次 }
function watchStart(o, auth) {
    if (state !== 'town' || !o || !o.id) return
    if (!NET.c || !NET.c.online) { chatLine('warn', '', '（目前離線，無法觀戰）'); return }
    initAudio()
    Object.assign(WATCH, { id: o.id, name: o.name, cls: o.cls | 0, t0: performance.now(), last: 0, iv: 0.2, k: 0, ping: 0, lbl: '', u: '', n: '', key: null, rid: '', cd: -1e9, nc: false, mine: [], awo: null }, auth || {})
    cheerBtns()
    G = ghostNew(clsAt(o.cls)); G.spr = sprOf(G.cls, o.skin)
    NET.c.sub('s/' + o.id)
    state = 'watch'; MIR.on = false; joyStop()
    show('#info', false); show('#shop', false); show('#forge', false); show('#depot', false); show('#gshop', false); show('#town', false); show('#bossbar', false); show('#hud', true); show('#watchBar', true); $('#hud').classList.add('watch'); v101Leave(); v101Hud()
    $('#slots').innerHTML = ''; $('#watchers').textContent = ''; $('#lootc').textContent = ''; $('#btnDash').textContent = G.C.dash
    potHud(); hpHud(); tfHud() // v1.11.1：觀戰 HUD 一律從被觀戰者的狀態重畫（藥水欄原本會留著觀看者自己上一場的數字）
    show('#watchLu', false); useTheme(G.df); setAtmos(G.df)
    show('#btnWatchLg', isGM()); show('#btnWChat', v101On())
    playBgm('battle'); watchLabel()
}
// 觀戰列的實際高度（窄螢幕會換行）：生命／藥水列與觀戰聊天都放在它上方。只有變了才寫 CSS 變數
function watchBarH() { const h = $('#watchBar').offsetHeight + 20; if (h > 20 && h !== WATCH.wbh) { WATCH.wbh = h; document.documentElement.style.setProperty('--wbh', h + 'px') } }
function watchStop(msg) {
    if (state !== 'watch') return
    if (NET.c) NET.c.unsub('s/' + WATCH.id)
    if (G && G.tf) tfEnd(true)
    WATCH.id = ''; WATCH.key = null; G = null; state = 'town'; T.near = null; tfHud(); potHud()
    $('#hud').classList.remove('watch'); show('#hud', false); show('#watchBar', false); show('#watchLu', false); setAtmos(null); show('#bossbar', false); show('#btnAct', false); show('#town', true)
    $('#banner').classList.remove('show')
    playBgm('menu'); townHud(); v101Leave(); v101Hud()
    if (msg) chatLine('sys', '', msg)
}
function watchLabel() {
    const g = G, stale = g.got && performance.now() - WATCH.last > 3000
    const s = !g.got ? '連線中…' : stale ? '訊號不穩…' : ['', '選擇升級中', '暫停中', '已倒下', '討伐成功！'][g.st] || ''
    const txt = `👁 觀戰中：${WATCH.name}【${g.C.name}${g.tf ? '・⚡' + g.tf.F.name : ''}】・${g.dg.name}${g.dfi ? '・' + g.df.name : ''}` + (s ? `　${s}` : '')
    setAtmos(g.df)
    if (txt !== WATCH.lbl) { WATCH.lbl = txt; $('#watchInfo').textContent = txt }
}
// 網路來的資料一律當成不可信：只取白名單欄位、確認是有限數字，畫的時候才不會出錯
const PUFF_C = ['#fff4c8', '#dff2ff', 'rgba(196,176,140,0.55)', 'rgba(200,180,140,0.6)', '#3a2c50']
function fxSafe(r) {
    if (!r || typeof r !== 'object' || !FX_TYPES.includes(r.type)) return null
    const f = { type: r.type, t: 0 }
    for (const k of FX_NUM) if (r[k] !== undefined) { const v = +r[k]; if (!isFinite(v)) return null; f[k] = v }
    if (!(f.life > 0) || f.life > 12 || !isFinite(f.x + f.y)) return null
    if (f.type === 'spr') { if (!FXD[r.key]) return null; f.key = r.key; if (f.s === undefined) f.s = 1; if (f.f0 === undefined) f.f0 = 0; if (f.f1 === undefined) f.f1 = FXD[r.key][3] - 1 }
    else if (f.type === 'puff') f.c = PUFF_C.includes(r.c) ? r.c : '#ffb04a' // 只收遊戲裡固定使用的顏色（刀刃火花、塵土、暗煙），其他一律橘色
    else if (f.type === 'chain') {
        if (!Array.isArray(r.pts)) return null
        f.pts = r.pts.slice(0, 16).filter((q) => Array.isArray(q) && isFinite(+q[0] + +q[1])).map((q) => [+q[0], +q[1]]); if (f.pts.length < 2) return null
    }
    return f
}
function specRecv(u8) {
    if (u8.length < 4) return
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), hl = dv.getUint16(0)
    if (2 + hl > u8.length) return
    const h = JSON.parse(tdec.decode(u8.subarray(2, 2 + hl)))
    if (!h || h.v !== 1 || !Array.isArray(h.p) || !Array.isArray(h.n) || !isFinite(+h.x + +h.y + +h.gt)) return
    const num = (v, d = 0) => (isFinite(+v) ? +v : d), now = performance.now(), cls = clsAt(h.c)
    if (G.cls !== cls || h.gt < G.t - 3) { G = ghostNew(cls); const wo = NET.others.get(WATCH.id); G.spr = sprOf(cls, wo && wo.skin); potHud() } // 對方重新開了一場（藥水欄等新的數量送到才顯示）
    const g = G, p = g.p, first = !g.got, hx = +h.x, hy = +h.y
    g.got = true; g.st = h.st | 0; g.t = +h.gt; g.dgi = DUNGEONS[h.dg | 0] ? h.dg | 0 : 0; g.dg = DUNGEONS[g.dgi]
    g.pk = +h.pc > 1 && +h.pc <= 2 ? +h.pc : 0
    g.dfi = dfOf(g.dg, h.df); g.df = diffsOf(g.dg)[g.dfi]; useTheme(g.df); if (g.dg.set) loadSet(g.dg.set)
    // 內插長度用對方「遊戲時間」的間隔，不用實際收到的間隔：升級／暫停的停頓不算在內，
    // 恢復戰鬥後的第一個快照才不會被拉成慢動作（舊版用收到的間隔，停 1 秒就慢 3 倍再瞬間追上）
    const dgt = +h.gt - g.sgt; g.sgt = +h.gt
    WATCH.iv = g.st !== 0 ? 0.12 : first || !(dgt > 0) ? 0.2 : clamp(dgt, 0.1, 0.4); WATCH.last = now; WATCH.k = 0
    watchOverlay(h)
    // 互動彈幕（v1.4.1）：被觀看的玩家驗證過、轉過來的讚賞／吐槽（自己送的已經顯示過）
    const nc = !!h.nc; if (nc !== WATCH.nc) { WATCH.nc = nc; cheerBtns() }
    // 被觀戰者的治癒藥水（v1.11.1）：只顯示對方送來的數量；舊版用戶端不送 → 藥水欄維持隱藏，絕不拿觀看者自己的背包代替。純顯示，沒有任何操作
    if (Array.isArray(h.pt) && h.pt.length === POT.list.length + 1) {
        const have = {}, used = {}, set = {}, m = h.pt[POT.list.length] | 0
        POT.list.forEach((k, i) => { have[k] = clamp(h.pt[i] | 0, 0, 99999); used[k] = 0; set[k] = [(m >> i) & 1, 0] })
        g.pot = { have, used, set, cd: 0, ghost: true }; potHud()
    }
    if (Array.isArray(h.aw) && /^1[025][0-5]$/.test(String(h.aw[0] | 0)) && typeof h.aw[1] === 'string' && /^[0-9a-f]{16}$/.test(h.aw[1])) awSeen(WATCH.awo || (WATCH.awo = { name: WATCH.name }), h.aw[0] | 0, h.aw[1]) // 高強化光效：和村莊一樣向伺服器核對展示憑證（結果快取，每人只核對一次）
    { const c = WATCH.awo && setOf().q !== 'fast' ? awOkOf(WATCH.awo) : 0; g.awD = c ? { lv: Math.floor(c / 10), q: c % 10 } : null } // 流暢模式只畫自己，觀戰畫面不畫
    if (Array.isArray(h.bs)) { const Ls = h.bs[2] === 1 ? LK_SAY[LK_SAYK[h.bs[0] | 0]] : GK_SAY[GK_SAYK[h.bs[0] | 0]], s = Ls && Ls[h.bs[1] | 0]; if (typeof s === 'string') g.say = { s, until: performance.now() + 2400 + s.length * 70, x: g.p.x, y: g.p.y - 200 } }
    if (Array.isArray(h.cs)) for (const q of h.cs.slice(0, 6)) {
        if (!Array.isArray(q) || (q[0] !== 1 && q[0] !== 2) || !CHEER[q[0]][q[1] | 0]) continue
        const nm = cleanText(q[2], 20); if (!nm || WATCH.mine.includes(nm + '|' + (q[3] | 0))) continue
        cheerShow(q[0], nm, q[1] | 0, false)
    }
    // 玩家
    const far = (ax, ay, bx, by, d) => (ax - bx) ** 2 + (ay - by) ** 2 > d * d
    if (first || far(p.x, p.y, hx, hy, 320)) { p.x = hx; p.y = hy }
    p.sx = p.x; p.sy = p.y; p.tx = hx; p.ty = hy
    const a = h.p, fl = a[1] | 0
    p.dir = (a[0] | 0) & 7; p.moving = !!(fl & 1); p.shield = !!(fl & 16); p.gold = fl & 4 ? 1 : 0; p.bub = fl & 8 ? 9 : 0; if (fl & 32) p.inv = Math.max(p.inv, 0.3); else p.inv = 0
    if (fl & 2) { if (!p.dead) p.dead = 0.0001 } else p.dead = 0
    p.maxHp = Math.max(1, num(a[3], 1)); p.hp = clamp(num(a[2]), 0, p.maxHp); p.lvl = Math.max(1, a[4] | 0); g.xpPct = num(a[5])
    p.dashCd = clamp(num(a[6]), 0, 100) / 100 * g.C.dashCd; const at0 = p.atkT; p.atkDir = (a[7] | 0) & 7; p.atkT = clamp(num(a[8]), 0, 0.3); if (g.awD && !p.dead && p.atkT > at0 + 0.05) awAtkFx(null, ((p.atkDir + 2) % 8) * Math.PI / 4); // 新的一次出手：觀戰端自己放武器光爆發（命中火花省略）
    p.dashT = clamp(num(a[9]), 0, 0.3)
    g.ovT = clamp(num(a[10]), 0, 7); g.ovC = clamp(num(a[11]), 0, 100)
    const ski = KSKK[a[12] | 0], skT = clamp(num(a[13]), 0, 1)
    if (a[12] >= 0 && ski && skT > 0) { if (p.sk !== ski || skT > p.skT + 0.2) { p.sk = ski; p.skT = skT } p.skDir = (a[14] | 0) & 7 } else p.skT = 0
    { // 變身：外觀、名稱與剩餘時間（素材在這時才背景下載；結束後釋放）
        const fk = Array.isArray(h.tf) ? FORMK[h.tf[0] | 0] : ''
        if (fk && FORMS[fk].perm) { if (g.tf) tfEnd(); if (!g.nf || g.nf.k !== fk) { g.nf = { k: fk, F: FORMS[fk] }; soulLoad() } } // 入體的魂魄：觀戰端同樣畫職業本身＋身邊的靈體
        else if (fk) { if (!g.tf || g.tf.k !== fk) { const F = FORMS[fk]; g.tf = { k: fk, F, spr: tfSpr(F, g.cls), t: 0, dur: F.secs, warn: true }; tfLoad(g.tf.spr); if (!first) banner(`${WATCH.name} 化身為 ${F.name}！`) } g.tf.t = clamp(num(h.tf[1]), 0, 900); if (g.tf.t > g.tf.dur) g.tf.dur = g.tf.t }
        else if (g.tf) tfEnd()
    }
    g.kills = Math.max(0, h.k | 0); g.gold = Math.max(0, h.g | 0); g.shake = Math.max(g.shake, clamp(num(h.sh), 0, 14))
    const wkey = JSON.stringify(h.w)
    if (wkey !== g.wkey && wkey.length < 600) {
        g.wkey = wkey; g.weapons = {}
        for (const k in h.w || {}) if (WEAPONS[k]) g.weapons[k] = clamp(h.w[k] | 0, 1, MAXW)
        updateSlots()
    }
    if (Array.isArray(h.b)) { const nm = cleanText(h.b[0], 20); if (!g.boss || g.boss.name !== nm) { $('#bossname').textContent = nm; show('#bossbar', true); playBgm('boss') } g.boss = { name: nm, hp: clamp(num(h.b[1]), 0, 1000), maxHp: 1000, sh: !!(h.b[2] & 1), vu: !!(h.b[2] & 2), rg: !!(h.b[2] & 4),
        gd: Array.isArray(h.b[3]) ? { a: clamp(num(h.b[3][0]), -700, 700) / 100, pool: clamp(num(h.b[3][1]), 0, 1000), max: 1000 } : null, eat: h.b[4] > 0 ? clamp((num(h.b[4]) - 1) / 1000, 0, 1) : -1 } }
    else if (g.boss) { g.boss = null; show('#bossbar', false); playBgm('battle') }
    // 怪物：以 id 對應上一個快照，位置交給 updateWatch 內插
    const ne = Math.min(h.n[0] | 0, 400), ng = Math.min(h.n[1] | 0, 300), ns = Math.min(h.n[2] | 0, 120); let o = 2 + hl
    if (o + ne * 9 + ng * 5 + ns * 10 > u8.length) return
    const seq = ++g.seq
    for (let i = 0; i < ne; i++, o += 9) {
        const id = dv.getUint16(o), x = hx + dv.getInt16(o + 2), y = hy + dv.getInt16(o + 4), b1 = u8[o + 6], b2 = u8[o + 7], type = ETK[(b1 & 7) | (b2 & 128 ? 8 : 0)]
        if (!type) continue
        const d = ET[type], elite = !!(b1 & 64), scale = (d.sc || 1) * (elite ? 1.45 : b2 & 8 && !d.ai ? 1.3 : 1)
        let e = g.emap.get(id)
        if (b2 & 16) { // 這隻剛被打倒：留下屍體動畫
            g.emap.delete(id); if (g.corpses.length < 150 && d.spr) g.corpses.push({ k: 2, spr: d.spr, dir: (b1 >> 3) & 7, x: e ? e.x : x, y: e ? e.y : y, t: 0, scale, L: d.ai ? 2.2 : 0.9 })
            continue
        }
        if (!e || e.type !== type) { e = { k: 1, id, type, d, x, y, at: Math.random(), hurt: 0, slow: 0, freeze: 0, atk: 0, stT: 0, windLen: 1, state: undefined, maxHp: 255 }; g.emap.set(id, e) }
        else if (far(e.x, e.y, x, y, 240)) { e.x = x; e.y = y }
        e.sx = e.x; e.sy = e.y; e.tx = x; e.ty = y; e.seq = seq
        e.dir = (b1 >> 3) & 7; e.elite = elite; e.scale = scale; e.r = d.r * (elite ? 1.4 : 1) * (b2 & 8 && !d.ai ? 1.3 : 1); e.hp = u8[o + 8]
        if (b1 & 128) e.hurt = 0.14
        const sc = b2 & 3, ns2 = sc === 1 ? 'wind' : sc === 2 ? 'recover' : undefined
        if (ns2 !== e.state) { e.state = ns2; e.stT = 0 }
        if (sc === 3 && e.atk <= 0) e.atk = 0.4
        e.slow = b2 & 4 ? 0.4 : 0; e.freeze = b2 & 32 ? 0.4 : 0; e.burn = b2 & 64 ? 0.4 : 0
    }
    for (const [id, e] of g.emap) if (e.seq !== seq) g.emap.delete(id)
    g.enemies = [...g.emap.values()]
    g.gems.length = 0
    for (let i = 0; i < ng; i++, o += 5) g.gems.push({ x: hx + dv.getInt16(o), y: hy + dv.getInt16(o + 2), v: GEMV[u8[o + 4]] || 1 })
    g.shots.length = 0; g.eshots.length = 0
    for (let i = 0; i < ns; i++, o += 10) {
        const ty = SHOTK[u8[o]], x = hx + dv.getInt16(o + 1), y = hy + dv.getInt16(o + 3), vx = dv.getInt16(o + 5), vy = dv.getInt16(o + 7)
        if (ty === 'eshot' || ty === 'soul') g.eshots.push({ type: ty === 'soul' ? 'soul' : undefined, x, y, vx, vy, a: Math.atan2(vy, vx), r: u8[o + 9] }); else if (ty) g.shots.push({ type: ty, x, y, vx, vy, r: u8[o + 9] || 9, t: g.t })
    }
    g.items.length = 0
    if (Array.isArray(h.it)) for (const q of h.it.slice(0, 40)) { const ty = Array.isArray(q) && ITEMK[q[0]]; if (ty && isFinite(+q[1] + +q[2])) g.items.push(ty === 'gear' ? { type: 'gear', q: clamp(q[3] | 0, 0, 5), x: hx + +q[1], y: hy + +q[2], t: g.t + 1 + Math.abs(+q[1]) * 0.013 } : { type: ty, x: hx + +q[1], y: hy + +q[2], t: g.t + (+q[1]) * 0.013 }) }
    // 事件：特效、傷害數字、預警圈
    if (Array.isArray(h.fx)) for (const r of h.fx.slice(0, 40)) { const f = fxSafe(r); if (f && g.fx.length < 160) g.fx.push(f) }
    if (Array.isArray(h.nm)) for (const q of h.nm.slice(0, 40)) { if (Array.isArray(q) && isFinite(+q[0] + +q[1])) { if (g.nums.length > 90) g.nums.shift(); g.nums.push({ x: +q[0] + rnd(-8, 8), y: +q[1], txt: cleanText(q[2], 6), c: NUMC[q[3] | 0] || '#fff', t: 0, big: !!q[4] }) } }
    if (Array.isArray(h.tg)) for (const q of h.tg.slice(0, 48)) { if (q && isFinite(+q.x + +q.y + +q.R + +q.life) && +q.life > 0 && +q.life < 5 && g.telegraphs.length < 120) { const tg = { x: +q.x, y: +q.y, R: clamp(+q.R, 10, 400), t: 0, life: +q.life, c: clamp(q.c | 0, 0, 3) }; if (q.k >= 1 && q.k <= 4 && isFinite(+(q.a || 0) + +(q.w || 0) + +(q.len || 0) + +(q.pt || 0))) { tg.k = q.k | 0; tg.a = +q.a || 0; tg.w = clamp(+q.w || 0, 0, 200); tg.len = clamp(+q.len || 0, 0, 700); tg.pt = clamp(+q.pt || 0, 0, 5) } g.telegraphs.push(tg) } }
}
function updateWatch(dt) {
    const now = performance.now()
    if (now - WATCH.ping >= 2000) { WATCH.ping = now; specPing().catch(() => { }) } // 真實時間每 2 秒報到一次（觀眾掉幀也不會被當成離開）
    if ((WATCH.cbt = (WATCH.cbt || 0) + dt) > 0.25) { WATCH.cbt = 0; cheerBtns(); watchBarH() }
    const o = NET.others.get(WATCH.id), g = G, p = g.p
    if (!o) return watchStop(`${WATCH.name} 已離線，觀戰結束。`)
    if (!o.st && now - WATCH.t0 > 3000) return watchStop(`${WATCH.name} 已返回城鎮，觀戰結束。`)
    if (now - WATCH.t0 > 3000 && (!o.sv || (WATCH.rid && o.rid !== WATCH.rid))) return watchStop(o.rid && o.rid !== WATCH.rid ? `${WATCH.name} 的這場戰鬥已經結束。` : `${WATCH.name} 關閉了觀戰，觀戰結束。`)
    if (now - (WATCH.last || WATCH.t0) > 12000) return watchStop(`收不到 ${WATCH.name} 的戰鬥畫面，觀戰結束。`)
    watchLabel()
    if (WATCH.awo && setOf().q !== 'fast') awShowFlush()
    if (!g.got) return
    // 位置內插與震動衰減一律照跑：對方停下來時，畫面會順順地滑到他停住的那一格再靜止
    const k = Math.min(1, (WATCH.k += dt / WATCH.iv))
    p.x = p.sx + (p.tx - p.sx) * k; p.y = p.sy + (p.ty - p.sy) * k
    for (const e of g.enemies) { e.x = e.sx + (e.tx - e.sx) * k; e.y = e.sy + (e.ty - e.sy) * k }
    if (g.shake > 0) g.shake = Math.max(0, g.shake - dt * 30)
    hudAcc += dt; if (hudAcc > 0.1) { hudAcc = 0; hudDraw(g.xpPct) }
    if (g.st === 1 || g.st === 2) return // 對方停在升級／暫停畫面：時間、動畫、子彈跟著靜止
    // 下一個快照遲到（網路抖動）：先把時間和子彈停住，不要自己往前衝、等快照到了再被拉回來
    const late = now - WATCH.last > (WATCH.iv + 0.35) * 1000
    p.at += dt; if (p.inv > 0) p.inv -= dt; if (p.atkT > 0) p.atkT -= dt * (g.tf || g.nf ? afOf(g).F.anim : 1); if (p.dashT > 0) p.dashT -= dt; if (p.skT > 0) p.skT -= dt; if (p.dead) p.dead += dt
    if (g.tf && g.st === 0 && !late && g.tf.t > 0) g.tf.t -= dt
    if (g.st === 0 && !late) g.t += dt
    if (g.ovT > 0) g.ovT -= dt
    if (g.ovT > 0) g.spinA += dt * 13
    for (const e of g.enemies) { e.at += dt; e.stT += dt; if (e.hurt > 0) e.hurt -= dt; if (e.atk > 0) e.atk -= dt }
    if (!late) {
        for (const s of g.shots) { s.x += s.vx * dt; s.y += s.vy * dt; s.t += dt }
        for (const s of g.eshots) { s.x += s.vx * dt; s.y += s.vy * dt }
    }
    for (const it of g.items) it.t += dt
    for (let i = g.fx.length - 1; i >= 0; i--) { const f = g.fx[i]; f.t += dt; if (f.fol) { f.x = p.x; f.y = p.y + (f.oy || 0) } if (f.t >= f.life) g.fx.splice(i, 1) }
    for (let i = g.corpses.length - 1; i >= 0; i--) { const c = g.corpses[i]; c.t += dt; if (c.t > (c.L || 0.9)) g.corpses.splice(i, 1) }
    for (let i = g.nums.length - 1; i >= 0; i--) { const n = g.nums[i]; n.t += dt; if (n.t > 0.7) g.nums.splice(i, 1) }
    for (let i = g.telegraphs.length - 1; i >= 0; i--) { const t = g.telegraphs[i]; t.t += dt; if (t.t >= t.life) g.telegraphs.splice(i, 1) }
}
// 對方在選升級／暫停時：蓋一層說明＋對方的三張選項（純顯示、不擋操作），觀眾一看就知道不是當機
// 觀戰串流裡的一張成長卡 [種類, 技能, 等級, 品質, 成長線, 數值]：不認得的（舊版用戶端的被動卡、補給卡）一律略過
function sgWire(q) {
    if (!Array.isArray(q) || q[0] !== 'w' || !SG[q[1]]) return null
    const S = SG[q[1]], li = q[4] === 'sig' || q[4] === 'gx' ? q[4] : q[4] | 0, qq = clamp(q[3] | 0, 0, 4)
    if (typeof li === 'number' && (!S.l[li] || q[4] == null)) return null
    return { kind: 'w', k: q[1], lv: clamp(q[2] | 0, 0, MAXW - 1), q: qq, li, v: typeof li === 'number' ? clamp(+q[5] || 0, 0, S.l[li][2][4]) : 0 }
}
function watchOverlay(h) {
    const g = G, st = g.st
    let key = ''
    if (st === 1) {
        const lu = Array.isArray(h.lu) && Array.isArray(h.lu[1]) ? h.lu : [0, []]
        const list = lu[1].slice(0, 3).map((q) => sgWire(q) || (Array.isArray(q) && q[0] === 'heal' ? { kind: 'heal' } : null)).filter(Boolean) // 寶箱沒有 BUFF 可給時的補血選項照舊顯示
        key = 'lu' + (lu[0] ? 1 : 0) + g.p.lvl + JSON.stringify(list)
        if (key !== g.lukey) {
            $('#wluTitle').textContent = lu[0] ? `${WATCH.name} 打開了寶箱` : `${WATCH.name} 升級了！Lv ${g.p.lvl}`
            const el = $('#wluCards'); el.innerHTML = ''; list.forEach((c, i) => el.appendChild(cardEl(c, i)))
            $('#wluHint').textContent = '正在選擇強化…選好之後戰鬥會立刻繼續'
        }
    } else if (st === 2) {
        key = 'pause'
        if (key !== g.lukey) { $('#wluTitle').textContent = `${WATCH.name} 暫停中`; $('#wluCards').innerHTML = ''; $('#wluHint').textContent = '對方回到戰鬥後會自動繼續' }
    }
    if (key !== g.lukey) { g.lukey = key; show('#watchLu', !!key) }
    if (Array.isArray(h.pk)) {
        const c = sgWire(h.pk)
        if (c) { sgApply(c); const t = sgText(c); banner(`${WEAPONS[c.k].name} Lv ${c.lv + 1}：${t.mut ? t.title : t.val}`) } // 觀戰端也累積對方的成長（只用來顯示）
    }
}

// ───────────────────────── render ─────────────────────────
// v1.0.2 渲染優化：大量重複的小圖形（影子、燃燒火焰、緩速光圈、經驗寶石、傷害數字、發光的飛劍）先畫成小畫布（stamp），
// 每一幀只用 drawImage 貼上去，不再每隻怪各自描路徑、算陰影模糊、排字。外觀和原本一致（stamp 用 4 倍解析度畫，縮放時平滑取樣）。
const STQ = 4
function stamp(w, h, draw) { const c = document.createElement('canvas'); c.width = Math.ceil(w * STQ); c.height = Math.ceil(h * STQ); const x = c.getContext('2d'); x.scale(STQ, STQ); draw(x); return c }
const ovalStamp = (col) => stamp(32, 32, (x) => { x.fillStyle = col; x.beginPath(); x.ellipse(16, 16, 16, 16, 0, 0, TAU); x.fill() })
const ST = {
    shadow: ovalStamp('rgba(0,0,0,0.28)'), burnA: ovalStamp('rgba(255,110,20,0.55)'), burnB: ovalStamp('rgba(255,220,90,0.5)'), slow: ovalStamp('rgba(140,210,255,0.45)'),
    gem: [[4.5, '#5ac8ff'], [6, '#5aff8a'], [7, '#ff5a6a']].map(([sz, col]) => stamp(sz * 2 + 2, sz * 2.6 + 2, (x) => {
        x.translate(sz + 1, sz * 1.3 + 1); x.fillStyle = col; x.beginPath(); x.moveTo(0, -sz * 1.3); x.lineTo(sz, 0); x.lineTo(0, sz * 1.3); x.lineTo(-sz, 0); x.closePath(); x.fill()
        x.fillStyle = 'rgba(255,255,255,0.75)'; x.beginPath(); x.moveTo(0, -sz * 1.3); x.lineTo(sz * 0.5, -sz * 0.2); x.lineTo(-sz * 0.4, -sz * 0.2); x.closePath(); x.fill()
    })),
    // 劍舞的靈劍／飛劍、骨刺（原本用 shadowBlur，手機上非常慢）：連同光暈一起先畫好。錨點在 (36, 24)
    blade: stamp(72, 48, (x) => { x.translate(36, 24); x.shadowColor = '#ff7a8a'; x.shadowBlur = 12 * STQ; x.fillStyle = '#ffe8ee'; x.beginPath(); x.moveTo(24, 0); x.lineTo(4, -4.5); x.lineTo(-10, -2.5); x.lineTo(-10, 2.5); x.lineTo(4, 4.5); x.closePath(); x.fill(); x.shadowBlur = 0; x.fillStyle = '#c0304a'; x.fillRect(-18, -2, 8, 4); x.fillRect(-11, -6, 2.5, 12) }),
    sblade: stamp(72, 48, (x) => { x.translate(36, 24); x.shadowColor = '#ff7a8a'; x.shadowBlur = 12 * STQ; x.fillStyle = '#ffe8ee'; x.beginPath(); x.moveTo(24, 0); x.lineTo(4, -4.5); x.lineTo(-12, -2.5); x.lineTo(-12, 2.5); x.lineTo(4, 4.5); x.closePath(); x.fill() }),
    bone: stamp(72, 48, (x) => { x.translate(36, 24); x.shadowColor = '#7dffd0'; x.shadowBlur = 10 * STQ; x.fillStyle = '#eafff6'; x.beginPath(); x.moveTo(22, 0); x.lineTo(4, -4); x.lineTo(-20, -2); x.lineTo(-20, 2); x.lineTo(4, 4); x.closePath(); x.fill() })
}
// 畫好的 stamp 轉成 ImageBitmap（不可變的點陣圖）：不論畫布在 GPU 或軟體模式，貼圖都一樣快
if (window.createImageBitmap) for (const k in ST) {
    const v = ST[k], one = (c, set) => createImageBitmap(c).then(set).catch(() => { })
    if (Array.isArray(v)) v.forEach((c, i) => one(c, (b) => { v[i] = b })); else one(v, (b) => { ST[k] = b })
}
// 以中心點 (cx, cy)、半徑 rx／ry 貼上橢圓 stamp
const oval = (im, cx, cy, rx, ry) => ctx.drawImage(im, cx - rx, cy - ry, rx * 2, ry * 2)
const glowAt = (im, x, y, a) => { ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.drawImage(im, -36, -24, 72, 48); ctx.restore() }
// 傷害數字：同樣的字、顏色、大小只排一次字（Georgia 粗體＋黑色描邊），之後貼圖。最多快取 300 種
const numCache = new Map()
function numStamp(txt, c, big) {
    const key = txt + '|' + c + '|' + (big ? 1 : 0); let o = numCache.get(key)
    if (o) { numCache.delete(key); numCache.set(key, o); return o }
    const s = big ? 17 : 12, R = 3, m = numCtx; m.font = `bold ${s * R}px Georgia, serif`
    const w = Math.ceil(m.measureText(txt).width / R) + 6, h = Math.ceil(s * 1.45) + 4
    const cv2 = document.createElement('canvas'); cv2.width = w * R; cv2.height = h * R
    const x = cv2.getContext('2d'); x.scale(R, R); x.font = `bold ${s}px Georgia, serif`; x.textAlign = 'center'; x.lineJoin = 'round'
    const by = Math.round(s * 1.1) + 2; x.lineWidth = 3; x.strokeStyle = '#000'; x.strokeText(txt, w / 2, by); x.fillStyle = c; x.fillText(txt, w / 2, by)
    o = { c: cv2, w, h, by }; numCache.set(key, o)
    if (numCache.size > 300) numCache.delete(numCache.keys().next().value)
    return o
}
const numCtx = document.createElement('canvas').getContext('2d')
let arrowGrad = null // 箭矢尾巴的漸層（在箭矢自己的座標系裡，每種箭只建一次）
const drawList = []
const TG_COL = ['255,60,30', '90,190,255', '120,230,110', '190,110,255'] // 紅：會受傷　藍：安全區　綠：凋零　紫：死亡漩渦
const ITEM_SZ = { coin: 24, scroll: 40, chest: 52, stone: 30, gear: 34, bchest: 72 }
function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = G ? G.df.bg : '#2c5a12'; ctx.fillRect(0, 0, cv.width, cv.height)
    if (!G) return
    hpHud()
    const F = G.df
    const p = G.p, z = ZOOM * DPR
    const sk = state === 'play' || state === 'create' || (state === 'watch' && G.st !== 1 && G.st !== 2) ? G.shake : 0 // 升級／暫停畫面不要繼續抖
    const sx = sk ? rnd(-sk, sk) : 0, sy = sk ? rnd(-sk, sk) : 0
    const camX = (G.demo ? G.cox : p.x) + sx, camY = (G.demo ? G.coy : p.y) - 20 + sy, // 選角畫面：鏡頭固定在場中央（偏移到面板之間的空位）
          vw = W / ZOOM, vh = H / ZOOM, L = camX - vw / 2, T = camY - vh / 2
    ctx.setTransform(z, 0, 0, z, Math.round(-L * z), Math.round(-T * z))
    // ground
    ctx.imageSmoothingEnabled = true
    const gi = img(G.dg.ground || 'grass')
    if (gi) { const S = gi.width * (G.dg.gs || 1); for (let gx = Math.floor(L / S) * S; gx < L + vw; gx += S) for (let gy = Math.floor(T / S) * S; gy < T + vh; gy += S) ctx.drawImage(gi, gx, gy, S + 0.5, S + 0.5) }
    if (F.decal) drawDecals(F.decal, L, T, vw, vh, G.t)
    ctx.imageSmoothingEnabled = false

    // ground-level effects
    if (G.cls === 'knight' && G.ovT > 0) { // 迴旋斬：吸怪範圍的旋風
        const R = G.spinR || 125, PR = G.spinPR || 300, a = Math.min(1, G.ovT * 2), t = G.t
        ctx.save(); ctx.translate(p.x, p.y - 4); ctx.scale(1, 0.7)
        const g = ctx.createRadialGradient(0, 0, R * 0.3, 0, 0, PR); g.addColorStop(0, `rgba(90,190,255,${0.22 * a})`); g.addColorStop(0.45, `rgba(70,150,255,${0.1 * a})`); g.addColorStop(1, 'rgba(60,140,255,0)')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, PR, 0, TAU); ctx.fill()
        ctx.lineCap = 'round'; ctx.lineWidth = 2.5
        for (let i = 0; i < 16; i++) { // 往內捲的氣流
            const ph = (t * 0.9 + i / 16) % 1, r = PR * (1 - ph * 0.82), an = i * 2.4 + t * 2.2 + ph * 2.6
            ctx.strokeStyle = `rgba(170,228,255,${a * 0.55 * Math.sin(ph * Math.PI)})`; ctx.beginPath(); ctx.arc(0, 0, r, an, an + 0.55); ctx.stroke()
        }
        ctx.strokeStyle = `rgba(140,215,255,${a * 0.4})`; ctx.lineWidth = 2; ctx.setLineDash([14, 10]); ctx.lineDashOffset = t * 60; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke(); ctx.setLineDash([])
        ctx.lineCap = 'butt'; ctx.restore()
    }
    if (p.gold > 0 && !p.dead) { // 金身：腳下的金光
        const R = 44 + Math.sin(G.t * 6) * 4
        ctx.save(); ctx.translate(p.x, p.y - 2); ctx.scale(1, 0.6)
        const g = ctx.createRadialGradient(0, 0, 4, 0, 0, R); g.addColorStop(0, 'rgba(255,225,120,0.5)'); g.addColorStop(0.7, 'rgba(255,190,60,0.22)'); g.addColorStop(1, 'rgba(255,170,40,0)')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill(); ctx.restore()
    }
    if (G.raid) RAID.ground(L, T, vw, vh)
    drawBeams(L, T, vw, vh) // v1.13.0 掉落光束（在預警圈、怪物、角色底下）
    // 預警圈：紅 = 會受傷（內圈長滿就爆）、藍 = 安全區（閃爍＋倒數環）、綠 = 凋零瘴氣
    for (const t of G.telegraphs) {
        const k = t.t / t.life, c = TG_COL[t.c | 0]
        if (t.k) { drawTgShape(t, k, c); continue } // 扇形（橫掃）、直線（衝鋒）、漩渦
        ctx.save(); ctx.translate(t.x, t.y); ctx.scale(1, 0.7)
        if (t.c === 1) {
            const pl = 0.5 + 0.5 * Math.sin(G.t * 10)
            ctx.fillStyle = `rgba(${c},${0.22 + pl * 0.16})`; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.fill()
            ctx.strokeStyle = `rgba(${c},0.95)`; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.stroke()
            ctx.strokeStyle = 'rgba(235,250,255,0.95)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, t.R + 7, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - k)); ctx.stroke()
        } else {
            ctx.fillStyle = `rgba(${c},0.16)`; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.fill()
            ctx.fillStyle = `rgba(${c},0.32)`; ctx.beginPath(); ctx.arc(0, 0, t.R * (t.c === 2 && t.life > 3 ? 1 : k), 0, TAU); ctx.fill()
            ctx.strokeStyle = `rgba(${c},0.9)`; ctx.lineWidth = t.R > 200 ? 5 : 3; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.stroke()
        }
        ctx.restore()
    }
    for (const f of G.fx) {
        const k = f.t / f.life
        if (f.type === 'fire') { // 烈火斬：實際範圍的火圈／火海
            const a = Math.min(1, f.t * 6) * Math.min(1, (f.life - f.t) * 2.5), gt = G.t, n = Math.round(f.R / 8)
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.7); ctx.globalAlpha = a
            const g = ctx.createRadialGradient(0, 0, f.R * 0.15, 0, 0, f.R); g.addColorStop(0, 'rgba(255,120,30,0.12)'); g.addColorStop(0.75, 'rgba(255,90,20,0.36)'); g.addColorStop(1, 'rgba(255,60,0,0)')
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, f.R, 0, TAU); ctx.fill()
            ctx.strokeStyle = 'rgba(255,200,90,0.7)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.94, 0, TAU); ctx.stroke(); ctx.restore()
            ctx.globalCompositeOperation = 'lighter'
            for (let i = 0; i < n; i++) { // 邊緣的火舌
                const an = (i / n) * TAU, fx = f.x + Math.cos(an) * f.R * 0.9, fy = f.y + Math.sin(an) * f.R * 0.63
                const hh = (11 + hash(i, 3, 5) * 13) * (0.7 + 0.3 * Math.sin(gt * 9 + i * 2.1))
                ctx.fillStyle = `rgba(255,${130 + (i % 3) * 40},40,${0.6 * a})`
                ctx.beginPath(); ctx.moveTo(fx - 5, fy); ctx.quadraticCurveTo(fx - 2, fy - hh * 0.5, fx + Math.sin(gt * 7 + i) * 3, fy - hh); ctx.quadraticCurveTo(fx + 3, fy - hh * 0.5, fx + 5, fy); ctx.fill()
            }
            ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1
        } else if (f.type === 'gslash') { // 超巨斬：地面的裂痕
            const reach = f.len * Math.min(1, k * 3.2), sd = f.len | 0
            ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.a); ctx.globalAlpha = 1 - k * k; ctx.lineJoin = 'round'
            ctx.beginPath(); ctx.moveTo(20, 0)
            for (let i = 1; i <= 9; i++) ctx.lineTo(20 + (reach - 20) * i / 9, i < 9 ? (hash(i, 9, sd) - 0.5) * f.wid * 0.6 : 0)
            ctx.strokeStyle = 'rgba(20,12,4,0.8)'; ctx.lineWidth = 8; ctx.stroke(); ctx.strokeStyle = 'rgba(255,215,90,0.9)'; ctx.lineWidth = 2.5; ctx.stroke(); ctx.restore()
        } else if (f.type === 'quake') {
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.7); ctx.globalAlpha = 1 - k
            ctx.fillStyle = 'rgba(255,120,60,0.5)'; ctx.beginPath(); ctx.arc(0, 0, f.R, 0, TAU); ctx.fill()
            ctx.strokeStyle = '#fff2c0'; ctx.lineWidth = 8 * (1 - k); ctx.beginPath(); ctx.arc(0, 0, f.R * (0.6 + k * 0.5), 0, TAU); ctx.stroke(); ctx.restore()
        } else if (f.type === 'grock') { // 霸王擲石：從手上拋向落點（地上的影子＋石頭）
            const ox = f.x - Math.cos(f.a) * f.len, oy = f.y - Math.sin(f.a) * f.len, x = ox + (f.x - ox) * k, y = oy + (f.y - oy) * k, hh = Math.sin(Math.PI * k) * 110
            ctx.fillStyle = 'rgba(0,0,0,0.3)'; ctx.beginPath(); ctx.ellipse(x, y + (1 - k) * 70, 14, 6, 0, 0, TAU); ctx.fill()
            ctx.fillStyle = '#7a6a58'; ctx.strokeStyle = '#1c140c'; ctx.lineWidth = 2; ctx.beginPath()
            for (let i = 0; i < 7; i++) { const an = (i / 7) * TAU + k * 9, r = 12 + (i % 2) * 4; ctx.lineTo(x + Math.cos(an) * r, y - hh + Math.sin(an) * r) }
            ctx.closePath(); ctx.fill(); ctx.stroke()
        } else if (f.type === 'gquake' || f.type === 'gsweep' || f.type === 'gcrash') drawLordFx(f, k) // 霸王：落地裂痕、橫掃刀光、撞擊碎石
        else if (f.type === 'soulb') drawSoulBurst(f, k) // 亡魂爆發
        else if (f.type === 'rain' || f.type === 'frostz' || f.type === 'rift') { // 箭雨的落點／寒霜地帶／次元裂隙：地面上的範圍
            const a = Math.min(1, f.t * 5) * Math.min(1, (f.life - f.t) * 3), c = f.type === 'rain' ? '170,215,255' : f.type === 'frostz' ? '150,225,255' : '255,70,70'
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.7); ctx.globalAlpha = a
            const g = ctx.createRadialGradient(0, 0, f.R * 0.1, 0, 0, f.R); g.addColorStop(0, `rgba(${c},${f.type === 'rain' ? 0.06 : 0.3})`); g.addColorStop(0.8, `rgba(${c},${f.type === 'rain' ? 0.12 : 0.2})`); g.addColorStop(1, `rgba(${c},0)`)
            ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, f.R, 0, TAU); ctx.fill()
            ctx.strokeStyle = `rgba(${c},0.6)`; ctx.lineWidth = 2; ctx.setLineDash([10, 8]); ctx.lineDashOffset = -f.t * 40; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.96, 0, TAU); ctx.stroke(); ctx.setLineDash([])
            if (f.type === 'rift') { // 裂隙：閃爍的十字裂痕
                ctx.globalAlpha = a * (0.6 + 0.4 * Math.sin(f.t * 30)); ctx.strokeStyle = '#ffd0c8'; ctx.lineWidth = 3
                for (const an of [0.7, -0.7]) { ctx.beginPath(); ctx.moveTo(-Math.cos(an) * f.R * 0.9, -Math.sin(an) * f.R * 0.9); ctx.lineTo(Math.cos(an) * f.R * 0.9, Math.sin(an) * f.R * 0.9); ctx.stroke() }
            }
            ctx.restore(); ctx.globalAlpha = 1
        }
    }
    if (G.cls === 'mage' && G.ovT > 0) { ctx.globalAlpha = Math.min(1, G.ovT) * 0.85; drawFx('circle', G.t * 12 % 12, p.x, p.y - 2, 1.15, 0.62); ctx.globalAlpha = 1 }
    for (const f of G.fx) if (f.type === 'spr' && f.g) drawSprFx(f)
    // shadows
    ctx.imageSmoothingEnabled = true
    for (const e of G.enemies) { if (e.x < L - 60 || e.x > L + vw + 60 || e.y < T - 60 || e.y > T + vh + 120) continue; oval(ST.shadow, e.x, e.y, e.r * 1.05, e.r * 0.45) }
    oval(ST.shadow, p.x, p.y, 15, 6)
    // gems & items
    for (const g of G.gems) {
        if (g.x < L - 10 || g.x > L + vw + 10 || g.y < T - 10 || g.y > T + vh + 10) continue
        const s = g.v >= 20 ? 7 : g.v >= 5 ? 6 : 4.5, gi = ST.gem[g.v >= 20 ? 2 : g.v >= 5 ? 1 : 0]
        ctx.drawImage(gi, g.x - s - 1, g.y - s * 1.3 - 1, s * 2 + 2, s * 2.6 + 2)
    }
    ctx.imageSmoothingEnabled = true // 掉落物是高解析素材縮小，平滑取樣比較乾淨
    for (const it of G.items) {
        const bob = Math.sin(it.t * 4) * 3
        if (it.x < L - 40 || it.x > L + vw + 40 || it.y < T - 40 || it.y > T + vh + 60) continue
        const im = IMG[it.type], sz = ITEM_SZ[it.type] || 26
        if (it.type === 'fxbeam') continue // Beta 預覽：只有光束
        if (it.type === 'gear') { // 掉落的裝備：圖示（光束在 drawBeams）。觀戰端只有品質（it.q）：畫品質色的寶石
            const I = ITEMS[it.k] || { q: it.q || 0 }, col = RARITY[I.q || 0][1], gy = it.y - 14 + bob
            ctx.imageSmoothingEnabled = false
            if (IMG.tfc && I.ti != null) ctx.drawImage(IMG.tfc, (I.ti % 7) * 32, Math.floor(I.ti / 7) * 32, 32, 32, it.x - 17, gy - 17, 34, 34)
            else if (IMG.loot && I.li != null) ctx.drawImage(IMG.loot, (I.li % 10) * 32, Math.floor(I.li / 10) * 32, 32, 32, it.x - 17, gy - 17, 34, 34)
            else { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(it.x, gy, 8, 0, TAU); ctx.fill() }
            continue
        }
        if (it.type === 'potion') { // 菁英掉落的治癒藥水：藥水顏色的小光暈＋背包圖示（觀戰時沒有種類，畫紅色）
            const I = ITEMS[it.k] || ITEMS.pot_r, col = (POT_FX[it.k] || POT_FX.pot_r)[1], gy = it.y - 12 + bob
            ctx.fillStyle = col + '44'; ctx.beginPath(); ctx.ellipse(it.x, it.y + 3, 13 + Math.sin(it.t * 5) * 2, 5, 0, 0, TAU); ctx.fill()
            ctx.imageSmoothingEnabled = false
            if (IMG.loot && I.li != null) ctx.drawImage(IMG.loot, (I.li % 10) * 32, Math.floor(I.li / 10) * 32, 32, 32, it.x - 14, gy - 14, 28, 28)
            else { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(it.x, gy, 7, 0, TAU); ctx.fill() }
            if (it.n > 1) { ctx.font = `bold 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineWidth = 3; ctx.strokeStyle = '#000a'; ctx.strokeText('×' + it.n, it.x + 13, gy + 13); ctx.fillStyle = '#fff'; ctx.fillText('×' + it.n, it.x + 13, gy + 13) }
            ctx.imageSmoothingEnabled = true
            continue
        }
        if (it.type === 'bchest') { // 討伐寶箱：金色光環
            const pu = 0.5 + Math.sin(it.t * 4) * 0.5, rg = ctx.createRadialGradient(it.x, it.y - 16, 6, it.x, it.y - 16, 70)
            rg.addColorStop(0, `rgba(255,210,90,${0.55 + pu * 0.2})`); rg.addColorStop(1, 'rgba(255,170,40,0)'); ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(it.x, it.y - 16, 70, 0, TAU); ctx.fill()
            ctx.imageSmoothingEnabled = false
            if (im) ctx.drawImage(im, it.x - sz / 2, it.y + 10 - sz + bob * 0.5, sz, sz); else if (IMG.chest) ctx.drawImage(IMG.chest, it.x - 30, it.y - 50, 60, 60)
            continue
        }
        if (it.type === 'chest') { ctx.fillStyle = 'rgba(255,220,100,' + (0.25 + Math.sin(it.t * 6) * 0.1) + ')'; ctx.beginPath(); ctx.arc(it.x, it.y - 12 + bob, 32, 0, TAU); ctx.fill() }
        else { ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.beginPath(); ctx.ellipse(it.x, it.y + 4, sz * 0.3, sz * 0.12, 0, 0, TAU); ctx.fill() }
        ctx.imageSmoothingEnabled = it.type !== 'stone' // 強化石是 32px 像素圖，不平滑
        if (im) ctx.drawImage(im, it.x - sz / 2, it.y + 6 - sz + bob, sz, sz)
        else { ctx.fillStyle = '#ffd766'; ctx.beginPath(); ctx.arc(it.x, it.y - 8 + bob, 6, 0, TAU); ctx.fill() }
    }
    ctx.imageSmoothingEnabled = false

    // y-sorted entities
    drawList.length = 0
    for (const e of G.enemies) { if (e.x < L - 150 || e.x > L + vw + 150 || e.y < T - 60 || e.y > T + vh + 260) continue; drawList.push(e) }
    for (const c of G.corpses) drawList.push(c)
    const c0x = Math.floor((L - 200) / CHUNK), c1x = Math.floor((L + vw + 200) / CHUNK), c0y = Math.floor((T - 100) / CHUNK), c1y = Math.floor((T + vh + 320) / CHUNK)
    for (let a = c0x; a <= c1x; a++) for (let b = c0y; b <= c1y; b++) for (const o of chunkProps(a, b)) drawList.push(o)
    p.k = 0; drawList.push(p)
    if (G.raid) RAID.list(drawList) // 團本：隊友與戰場物件
    drawList.sort((a, b) => a.y - b.y)
    const sct = scnQ(G.t || 0) // 場景動畫用戰鬥時間：暫停、升級選卡時一起停
    SCN.night = Math.min(1, Math.max(0, (Math.min(0.42, F.sky0 + (ph(G.t) / 600) * (0.42 - F.sky0)) - 0.1) / 0.2)) // 夜色（同下面的 dusk）：螢火蟲跟著天色變暗才出現
    for (const o of drawList) {
        if (o.k === 1) {
            const d = o.d
            if (!d.spr) { drawPhyl(o); continue }
            const na = SPR[d.spr].nf ? SPR[d.spr].nf.attack : 6, nw = nfOf(d.spr, 'walk'), half = na >> 1 // 8 幀的攻擊：前半蓄力、後半出手
            let act = 'walk', fr = Math.floor(o.at * (d.spr === 'rabbit' ? 12 : 8) * nw / 6) % nw
            if (o.hurt > 0) { act = 'hurt'; fr = 1 }
            else if (o.idle) { act = 'idle'; const ni = nfOf(d.spr, 'idle'); fr = Math.floor(o.at * ni * 1.25) % ni } // 團本開場：王原地待機
            else if (o.state === 'wind') { act = 'attack'; fr = Math.min(half - 1, Math.floor((o.stT / o.windLen) * half)) }
            else if (o.state === 'recover') { act = 'attack'; fr = Math.min(na - 1, half + Math.floor(o.stT / (0.5 / (na - half)))) }
            else if (o.atk > 0) { act = 'attack'; fr = Math.min(na - 1, Math.floor((1 - o.atk / 0.4) * na)) }
            else if (o.freeze > 0) { act = 'idle'; fr = 0 }
            if (d.raid) RAID.under(o); else if (d.ai) lichUnder(o); else if (d.boss) lordUnder(o)
            if (o.fren > 0) { ctx.fillStyle = 'rgba(255,70,40,0.3)'; ctx.beginPath(); ctx.ellipse(o.x, o.y, o.r * 1.35, o.r * 0.6, 0, 0, TAU); ctx.fill() } // 國王號令：被激勵的部下
            if (o.elite) { ctx.fillStyle = 'rgba(255,60,40,0.35)'; ctx.beginPath(); ctx.ellipse(o.x, o.y, o.r * 1.6, o.r * 0.7, 0, 0, TAU); ctx.fill() }
            drawSpr(d.spr, act, o.dir, fr, o.x, o.y - (o.z || 0), o.scale)
            if (d.raid) RAID.over(o); else if (d.ai) lichOver(o); else if (d.boss) lordOver(o)
            if (o.burn > 0 || o.slow > 0 || o.freeze > 0) ctx.imageSmoothingEnabled = true
            if (o.burn > 0) { // 燃燒中
                const fl = Math.sin(o.at * 22) * 2, hh = (22 + fl) * o.scale
                ctx.globalCompositeOperation = 'lighter'
                oval(ST.burnA, o.x, o.y - hh * 0.6, o.r * 0.75, hh * 0.7); if (!QL.lite) oval(ST.burnB, o.x + fl, o.y - hh * 0.45, o.r * 0.4, hh * 0.42) // 流暢模式只畫外焰
                ctx.globalCompositeOperation = 'source-over'
            }
            if (o.slow > 0 || o.freeze > 0) oval(ST.slow, o.x, o.y - 2, o.r, o.r * 0.4)
            ctx.imageSmoothingEnabled = false
            if (o.elite && o.hp < o.maxHp) { const w = 44; ctx.fillStyle = '#000a'; ctx.fillRect(o.x - w / 2, o.y + 6, w, 5); ctx.fillStyle = '#ff5a3a'; ctx.fillRect(o.x - w / 2 + 1, o.y + 7, (w - 2) * (o.hp / o.maxHp), 3) }
            if (o.elite) { // 精英怪頭上的名字
                const ty = o.y - (SPR[d.spr].ay - 22) * SPR[d.spr].s * o.scale
                ctx.font = `bold 11px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'
                ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText('精英・' + F.names[o.type], o.x, ty); ctx.fillStyle = '#ffb38a'; ctx.fillText('精英・' + F.names[o.type], o.x, ty)
            }
        } else if (o.k === 2) {
            const nd = nfOf(o.spr, 'death'), L = o.L || 0.9
            ctx.globalAlpha = o.t > L - 0.3 ? (L - o.t) / 0.3 : 1
            drawSpr(o.spr, 'death', o.dir, Math.min(nd - 1, Math.floor(o.t / ((L - 0.4) / nd))), o.x, o.y, o.scale); ctx.globalAlpha = 1
        } else if (o.k === 3) {
            const im = img(o.t.img); if (!im) continue
            const h = o.t.h || o.t.w, behind = p.y < o.y && p.y > o.y - h * 0.7 && Math.abs(p.x - o.x) < o.t.w * 0.35
            if (behind) ctx.globalAlpha = 0.45
            ctx.imageSmoothingEnabled = !o.t.h
            if (SCN.on && SCN.sway.has(o.t.img)) scnTree(im, o.x, o.y, o.t.w / 2, h * o.t.base, o.t.w, h, sct); else ctx.drawImage(im, o.x - o.t.w / 2, o.y - h * o.t.base, o.t.w, h)
            ctx.imageSmoothingEnabled = false; ctx.globalAlpha = 1
            if (SCN.on) scnProp(o, F, sct)
        } else if (o.k === 7) RAID.mate(o)
        else drawPlayer(p)
    }
    if (G.raid) RAID.top()

    // projectiles & air effects
    ctx.globalCompositeOperation = 'lighter'
    if (G.cls === 'knight' && G.ovT > 0) { // 迴旋斬：繞著角色轉的劍氣
        const R = G.spinR || 125, a = Math.min(1, G.ovT * 2.5)
        ctx.save(); ctx.translate(p.x, p.y - 22); ctx.scale(1, 0.62)
        for (let i = 0; i < 2; i++) {
            const a0 = G.spinA + i * Math.PI
            for (let j = 0; j < 5; j++) { ctx.globalAlpha = a * (0.16 + j * 0.14); ctx.strokeStyle = '#4aa8ff'; ctx.lineWidth = R * 0.3; ctx.beginPath(); ctx.arc(0, 0, R * 0.8, a0 - 1.6 + j * 0.32, a0 - 1.28 + j * 0.32 + 0.02); ctx.stroke() }
            ctx.globalAlpha = a; ctx.strokeStyle = '#e8f6ff'; ctx.lineWidth = R * 0.07; ctx.beginPath(); ctx.arc(0, 0, R * 0.94, a0 - 1.1, a0); ctx.stroke()
        }
        ctx.restore(); ctx.globalAlpha = 1
    }
    if (p.gold > 0 && !p.dead) { // 金身：往上飄的光點
        for (let i = 0; i < 7; i++) {
            const ph = (G.t * 0.9 + i / 7) % 1
            ctx.fillStyle = `rgba(255,225,130,${0.8 * (1 - ph)})`; ctx.fillRect(p.x + Math.sin(i * 2.3) * 22 + Math.sin(G.t * 3 + i) * 3, p.y - 6 - ph * 62, 2.5, 4)
        }
    }
    for (const f of G.fx) {
        const k = f.t / f.life
        if (f.type === 'slash') {
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.85); ctx.globalAlpha = 1 - k
            const sweep = f.arc >= TAU ? TAU : f.arc, a0 = f.a - sweep / 2, a1 = a0 + sweep * Math.min(1, k * 2.2 + 0.35)
            ctx.strokeStyle = '#4aa8ff'; ctx.lineWidth = f.R * 0.42; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.74, a0, a1); ctx.stroke()
            ctx.strokeStyle = '#e8f6ff'; ctx.lineWidth = f.R * 0.1; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.92, a0, a1); ctx.stroke(); ctx.restore()
        } else if (f.type === 'gslash') { // 超巨斬：沿直線衝出去的金色劍氣
            const d = f.len * Math.min(1, k * 2.6), w = f.wid
            ctx.save(); ctx.translate(f.x, f.y - 14); ctx.rotate(f.a)
            ctx.globalAlpha = (1 - k) * 0.5; ctx.fillStyle = '#ffd766'; ctx.fillRect(10, -w * (1 - k), d, w * 2 * (1 - k))
            ctx.globalAlpha = 1 - k; ctx.fillStyle = '#fff3c0'
            ctx.beginPath(); ctx.moveTo(d - w * 0.9, -w * 1.3); ctx.quadraticCurveTo(d + w * 0.95, 0, d - w * 0.9, w * 1.3); ctx.quadraticCurveTo(d + w * 0.2, 0, d - w * 0.9, -w * 1.3); ctx.fill()
            ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'ring') { // 擴散（s > 0）或收縮（s < 0）的光環
            const r = f.s < 0 ? f.R * (1 - k * 0.85) : f.R * (0.25 + 0.75 * k), col = ['120,220,255', '255,215,100', '170,205,255', '170,240,130', '255,120,100', '200,130,255'][f.g | 0] || '255,255,255'
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.72); ctx.globalAlpha = 1 - k
            ctx.strokeStyle = `rgba(${col},0.9)`; ctx.lineWidth = 10 * (1 - k) + 2; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.stroke()
            ctx.fillStyle = `rgba(${col},0.12)`; ctx.fill(); ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'puff') { ctx.globalAlpha = 1 - k; ctx.fillStyle = f.c; ctx.beginPath(); ctx.arc(f.x, f.y, 8 + k * 18, 0, TAU); ctx.fill(); ctx.globalAlpha = 1 }
        else if (f.type === 'cut') { // 武士的斬擊：細長的月牙劍光（g 0 緋紅／1 銀白）
            const full = f.arc >= TAU, h = (full ? TAU : f.arc) / 2, a1 = -h + (full ? TAU : f.arc) * Math.min(1, k * 2.4 + 0.3), c = f.g ? ['#9fc0ff', '#f0f6ff'] : ['#ff5a4a', '#fff0e8']
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.85); ctx.rotate(f.a); ctx.globalAlpha = (1 - k) * 0.9; ctx.lineCap = 'round'
            ctx.strokeStyle = c[0]; ctx.lineWidth = f.R * 0.2 * (1 - k * 0.6); ctx.beginPath(); ctx.arc(0, 0, f.R * 0.8, -h, a1); ctx.stroke()
            ctx.strokeStyle = c[1]; ctx.lineWidth = Math.max(1.5, f.R * 0.05); ctx.beginPath(); ctx.arc(0, 0, f.R * 0.93, -h, a1); ctx.stroke()
            ctx.lineCap = 'butt'; ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'xslash' || f.type === 'iai') { // 十字斬／居合的一閃：兩端收尖的劍光
            const cr = f.type === 'xslash', angs = cr ? [0.72, -0.72] : [f.a || 0]
            ctx.save(); ctx.translate(f.x, f.y); ctx.scale(1, 0.8)
            angs.forEach((an, i) => {
                const kk = clamp((k - i * 0.16) / (1 - i * 0.16), 0, 1); if (k < i * 0.16) return
                const L = f.R * 1.15 * Math.min(1, kk * 5), w = f.R * (cr ? 0.14 : 0.1) * (1 - kk)
                ctx.save(); ctx.rotate(an); ctx.globalAlpha = 1 - kk * kk
                ctx.fillStyle = cr ? '#ff5a4a' : '#8fd0ff'; ctx.beginPath(); ctx.moveTo(-L, 0); ctx.lineTo(0, -w * 2.2); ctx.lineTo(L, 0); ctx.lineTo(0, w * 2.2); ctx.closePath(); ctx.fill()
                ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.moveTo(-L, 0); ctx.lineTo(0, -w); ctx.lineTo(L, 0); ctx.lineTo(0, w); ctx.closePath(); ctx.fill(); ctx.restore()
            })
            if (!cr) { ctx.globalAlpha = (1 - k) * 0.8; ctx.strokeStyle = '#dff2ff'; ctx.lineWidth = 3 * (1 - k) + 1; ctx.beginPath(); ctx.arc(0, 0, f.R * (0.9 + k * 0.12), 0, TAU); ctx.stroke() }
            ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'snipe') { // 貫穿狙擊：一道金白色的箭痕
            const w = f.wid * (1 - k)
            ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.a)
            const lg = ctx.createLinearGradient(0, 0, f.len, 0); lg.addColorStop(0, 'rgba(255,226,122,0)'); lg.addColorStop(0.15, 'rgba(255,226,122,0.8)'); lg.addColorStop(1, 'rgba(255,255,255,0.9)')
            ctx.globalAlpha = 1 - k; ctx.fillStyle = lg; ctx.fillRect(0, -w, f.len, w * 2)
            ctx.fillStyle = '#ffffff'; ctx.fillRect(f.len * 0.1, -w * 0.3, f.len * 0.9, w * 0.6)
            ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'dline') { // 突刺／瞬步：沿路徑的殘光
            const d = f.len * Math.min(1, k * 4), w = f.wid * (1 - k)
            ctx.save(); ctx.translate(f.x, f.y - 22); ctx.rotate(f.a); ctx.globalAlpha = 1 - k
            const lg = ctx.createLinearGradient(0, 0, d, 0); lg.addColorStop(0, 'rgba(200,170,255,0)'); lg.addColorStop(1, 'rgba(235,225,255,0.85)')
            ctx.fillStyle = lg; ctx.beginPath(); ctx.moveTo(0, -w * 0.5); ctx.lineTo(d, 0); ctx.lineTo(0, w * 0.5); ctx.closePath(); ctx.fill()
            ctx.fillStyle = '#fff'; ctx.fillRect(d * 0.3, -1, d * 0.7, 2); ctx.restore(); ctx.globalAlpha = 1
        }
    }
    if (G.awD && G.awX && G.awX.length) awAtkDraw(G.p) // 高階強化覺醒：出手瞬間的刀光／劍氣（畫在一般特效之上）
    ctx.globalCompositeOperation = 'source-over'
    // 弓手／武士：不用加亮混色的特效
    for (const f of G.fx) {
        const k = f.t / f.life
        if (f.type === 'rain') { // 箭雨：一支支落下的箭（位置由 seed 決定，觀戰端畫出來的也一樣）
            const n = Math.round(f.R / (QL.lite ? 9 : 4.5)), a = Math.min(1, f.t * 5) * Math.min(1, (f.life - f.t) * 3), sd = f.seed | 0
            ctx.lineCap = 'round'
            for (let i = 0; i < n; i++) {
                const q = f.t * 2.6 + hash(i, sd, 7), ph = q % 1, cyc = q | 0, rr = Math.sqrt(hash(i, cyc, 3 + sd)) * f.R, an = hash(i, cyc, 5 + sd) * TAU
                const gx = f.x + Math.cos(an) * rr, gy = f.y + Math.sin(an) * rr * 0.7
                if (ph < 0.75) {
                    const h = (0.75 - ph) / 0.75 * 250, x = gx + h * 0.16, y = gy - h
                    ctx.globalAlpha = a * Math.min(1, ph * 6); ctx.strokeStyle = '#3a2410'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(x + 4, y - 24); ctx.lineTo(x, y); ctx.stroke()
                    ctx.strokeStyle = '#eef4ff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x + 4, y - 24); ctx.lineTo(x, y); ctx.stroke()
                } else {
                    const k2 = (ph - 0.75) / 0.25
                    ctx.globalAlpha = a * (1 - k2); ctx.strokeStyle = '#d8c08a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(gx + 2.5, gy - 15); ctx.lineTo(gx, gy); ctx.stroke()
                    ctx.strokeStyle = 'rgba(220,235,255,0.9)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.ellipse(gx, gy, 3 + k2 * 9, (3 + k2 * 9) * 0.5, 0, 0, TAU); ctx.stroke()
                }
            }
            ctx.lineCap = 'butt'; ctx.globalAlpha = 1
        } else if (f.type === 'aim') { // 貫穿狙擊蓄力：瞄準線
            ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.a); ctx.globalAlpha = 0.25 + k * 0.6
            ctx.strokeStyle = '#ffe27a'; ctx.lineWidth = 1.5 + k * 1.5; ctx.setLineDash([12, 7]); ctx.lineDashOffset = -f.t * 120; ctx.beginPath(); ctx.moveTo(18, 0); ctx.lineTo(f.len, 0); ctx.stroke(); ctx.setLineDash([])
            ctx.restore(); ctx.globalAlpha = 1
        } else if (f.type === 'ghost' || (f.type === 'dline' && !f.s)) { // 武士的殘影（g = 朝向）
            const spr = G.C.spr === 'blader' ? 'blader' : G.C.spr, nfr = nfOf(spr, 'attack')
            if (f.type === 'ghost') { ctx.globalAlpha = (1 - k) * 0.6; drawSpr(spr, 'attack', (f.g | 0) & 7, Math.min(nfr - 1, 2 + ((k * 4) | 0)), f.x, f.y) }
            else for (let i = 1; i <= 4; i++) { const u = i / 4; if (k * 4 < u * 0.9) continue; ctx.globalAlpha = (1 - k) * (0.25 + u * 0.4); drawSpr(spr, 'attack', (f.g | 0) & 7, Math.min(nfr - 1, 1 + i), f.x + Math.cos(f.a) * f.len * u, f.y + Math.sin(f.a) * f.len * u) }
            ctx.globalAlpha = 1
        }
    }
    if (G.danceT > 0 && !p.dead) { // 劍舞：環繞角色的靈劍
        const n = G.danceN, a = Math.min(1, G.danceT * 2)
        for (let i = 0; i < n; i++) {
            const an = G.danceA + (i / n) * TAU, x = p.x + Math.cos(an) * G.danceR, y = p.y - 26 + Math.sin(an) * G.danceR * 0.72
            ctx.globalAlpha = a; ctx.imageSmoothingEnabled = true; glowAt(ST.blade, x, y, an + Math.PI / 2)
            if (G.danceX) { const a2 = -G.danceA * 0.8 + (i / n) * TAU, R2 = G.danceR * 1.7; glowAt(ST.blade, p.x + Math.cos(a2) * R2, p.y - 26 + Math.sin(a2) * R2 * 0.72, a2 - Math.PI / 2) }
        }
        ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = false
    }
    for (const f of G.fx) {
        const k = f.t / f.life
        if (f.type === 'spr') { if (!f.g) drawSprFx(f) }
        else if (f.type === 'cloud') { ctx.globalAlpha = 0.88; drawFx('poison', k * 31, f.x, f.y + f.R * 0.3, f.R / 50); ctx.globalAlpha = 1 }
        else if (f.type === 'hole') drawFx('hole', f.t < f.dur ? (f.t < 0.5 ? f.t * 10 : 5 + ((f.t - 0.5) * 10) % 12) : 17 + (f.t - f.dur) * 14, f.x, f.y - 10, f.R / 96)
        else if (f.type === 'tether') { // 冥魂鎖鏈：巫妖王的杖頭 → 玩家胸口
            const ax = f.x, ay = f.y - 96, bx = p.x, by = p.y - 24, dd = Math.hypot(bx - ax, by - ay)
            ctx.globalAlpha = Math.min(1, (f.life - f.t) * 8); drawFx('chain', 5 + ((G.t * 14) | 0) % 13, ax, ay, dd / 226, 1.3, Math.atan2(by - ay, bx - ax)); ctx.globalAlpha = 1
        }
        else if (f.type === 'laser') drawFx('laser', 8 + k * 19, f.x, f.y, f.len / 248, clamp(f.wid / 13, 1, 2.6), f.a - 0.055)
        else if (f.type === 'chain') {
            for (let i = 1; i < f.pts.length; i++) {
                const a = f.pts[i - 1], b = f.pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1])
                drawFx('chain', 5 + ((k * 12 + i * 3) | 0) % 13, a[0], a[1], d / 226, 1.2, Math.atan2(b[1] - a[1], b[0] - a[0]))
            }
        }
    }
    for (const s of G.shots) {
        if (s.type === 'orb') drawFx('orb', s.t * 14 % 8, s.x, s.y, s.aw ? 1.25 : 0.95)
        else if (s.type === 'arrow' || s.type === 'farrow' || s.type === 'iarrow') { // 弓手的箭：一般／爆裂／寒霜
            const c = s.ph ? ['196,170,255', '#f4efff'] : s.type === 'farrow' ? ['255,154,74', '#ffe0a0'] : s.type === 'iarrow' ? ['143,224,255', '#e8fbff'] : ['216,192,138', '#f6f2e2'], big = s.type !== 'arrow' || !!s.ph
            ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(Math.atan2(s.vy, s.vx))
            if (!arrowGrad) arrowGrad = {}; let lg = arrowGrad[c[0]]
            if (!lg) { lg = arrowGrad[c[0]] = ctx.createLinearGradient(-52, 0, 0, 0); lg.addColorStop(0, `rgba(${c[0]},0)`); lg.addColorStop(1, `rgba(${c[0]},0.75)`) }
            ctx.strokeStyle = lg; ctx.lineWidth = big ? 5 : 2.5; ctx.beginPath(); ctx.moveTo(-52, 0); ctx.lineTo(0, 0); ctx.stroke()
            ctx.strokeStyle = '#3a2410'; ctx.lineWidth = 3.5; ctx.beginPath(); ctx.moveTo(-15, 0); ctx.lineTo(9, 0); ctx.stroke()
            ctx.strokeStyle = c[1]; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.moveTo(-15, 0); ctx.lineTo(9, 0); ctx.stroke()
            ctx.fillStyle = c[1]; ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(7, -4.5); ctx.lineTo(7, 4.5); ctx.closePath(); ctx.fill()
            if (big) { ctx.fillStyle = `rgba(${c[0]},0.55)`; ctx.beginPath(); ctx.arc(11, 0, 7 + Math.sin(G.t * 30) * 1.5, 0, TAU); ctx.fill() }
            ctx.restore()
        } else if (s.type === 'wave') { // 月牙劍氣
            const r = s.r || 24
            ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(Math.atan2(s.vy, s.vx)); ctx.globalCompositeOperation = 'lighter'
            ctx.fillStyle = s.c ? 'rgba(255,205,90,0.75)' : 'rgba(255,90,74,0.75)'; ctx.beginPath(); ctx.arc(-r * 0.5, 0, r * 1.25, -1.15, 1.15); ctx.quadraticCurveTo(r * 0.15, 0, -r * 0.5 + Math.cos(-1.15) * r * 1.25, Math.sin(-1.15) * r * 1.25); ctx.fill()
            ctx.fillStyle = '#fff4ee'; ctx.beginPath(); ctx.arc(-r * 0.5, 0, r * 1.22, -0.95, 0.95); ctx.quadraticCurveTo(r * 0.5, 0, -r * 0.5 + Math.cos(-0.95) * r * 1.22, Math.sin(-0.95) * r * 1.22); ctx.fill()
            ctx.restore()
        } else if (s.type === 'gale') { // 旋風箭：一圈圈往上疊的氣流
            const r = s.r || 50, t = G.t
            ctx.save(); ctx.lineCap = 'round'
            ctx.fillStyle = 'rgba(170,240,200,0.14)'; ctx.beginPath(); ctx.ellipse(s.x, s.y, r, r * 0.6, 0, 0, TAU); ctx.fill()
            for (let i = 0; i < 7; i++) {
                const u = i / 6, rx = r * (0.28 + u * 0.62), cy = s.y - u * r * 1.5, cx = s.x + Math.sin(t * 7 + i * 1.3) * r * 0.1, a0 = t * (9 - u * 3) + i * 1.9
                ctx.strokeStyle = `rgba(200,255,225,${0.75 - u * 0.4})`; ctx.lineWidth = 3.2 - u * 1.4
                ctx.beginPath(); ctx.ellipse(cx, cy, rx, rx * 0.36, 0, a0, a0 + 2.6); ctx.stroke()
                ctx.beginPath(); ctx.ellipse(cx, cy, rx, rx * 0.36, 0, a0 + Math.PI, a0 + Math.PI + 1.9); ctx.stroke()
            }
            ctx.restore()
        } else if (s.type === 'sblade') { ctx.imageSmoothingEnabled = true; glowAt(ST.sblade, s.x, s.y, Math.atan2(s.vy, s.vx)); ctx.imageSmoothingEnabled = false } // 劍舞的飛劍
        else if (s.type === 'bone') { ctx.imageSmoothingEnabled = true; glowAt(ST.bone, s.x, s.y, s.a); ctx.imageSmoothingEnabled = false }
    }
    for (const s of G.eshots) {
        if (s.type === 'soul') { drawFx('lsoul', (G.t * 12) % 8, s.x, s.y, (s.r || 10) / 10, (s.r || 10) / 10, s.a); continue }
        ctx.save(); ctx.translate(s.x, s.y); ctx.rotate(s.a)
        ctx.strokeStyle = '#3a2410'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(8, 0); ctx.stroke()
        ctx.strokeStyle = '#d8b07a'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(8, 0); ctx.stroke()
        ctx.fillStyle = '#ff5a4a'; ctx.beginPath(); ctx.moveTo(13, 0); ctx.lineTo(5, -4.5); ctx.lineTo(5, 4.5); ctx.closePath(); ctx.fill(); ctx.restore()
    }
    // damage numbers
    ctx.imageSmoothingEnabled = true
    const nums = G.nums, n0 = QL.lite && nums.length > 40 ? nums.length - 40 : 0 // 流暢模式：同時最多畫最新的 40 個
    for (let i = n0; i < nums.length; i++) {
        const n = nums[i], k = n.t / 0.7, s = n.big ? 17 : 12, z2 = (s + (k < 0.12 ? (0.12 - k) * 50 : 0)) / s, o = numStamp(String(n.txt), n.c, n.big)
        ctx.globalAlpha = k > 0.6 ? 1 - (k - 0.6) / 0.4 : 1
        const y = n.y - k * 26; ctx.drawImage(o.c, n.x - (o.w / 2) * z2, y - o.by * z2, o.w * z2, o.h * z2)
    }
    ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = false
    // dusk: the night deepens as the run goes on
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const night = Math.min(0.42, F.sky0 + (ph(G.t) / 600) * (0.42 - F.sky0))
    if (night > 0.01) { ctx.fillStyle = `rgba(${F.sky},${night})`; ctx.fillRect(0, 0, cv.width, cv.height) }
    // 預警的輪廓與「填滿進度」疊在怪物與夜色上面：怪群再密、夜色再深都看得到危險範圍、方向與爆發時機
    if (G.telegraphs.length) { ctx.setTransform(z, 0, 0, z, Math.round(-L * z), Math.round(-T * z)); drawTgEdges(); ctx.setTransform(1, 0, 0, 1, 0, 0) }
    if (F.amb) drawAmbient(F.amb, G.t, p.x)
    if (G.say) { // 霸王的戰術對話：沿用城鎮的對話泡泡；夾在畫面內，避開上方的血條與下方的操作區
        const q = G.say, left = q.until - performance.now()
        if (left <= 0) G.say = null
        else { ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.imageSmoothingEnabled = true; ctx.globalAlpha = Math.min(1, left / 300); if (q.by === undefined) q.by = $('#banner').getBoundingClientRect().bottom + 50; bubble(q.s, clamp((q.x - L) * z / DPR, 96, W - 96), clamp((q.y - T) * z / DPR, performance.now() < bannerEnd ? Math.max(150, q.by) : 150, H - 150)); ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = false; ctx.setTransform(1, 0, 0, 1, 0, 0) }
    }
    if (state === 'play') drawJoy()
}
// 巫妖王的狀態：儀式中的無敵（腳下魂火環＋護罩）、破綻（金色閃框）。觀戰端從快照的王旗標讀
const lichSh = (o) => (G.ghost ? !!(G.boss && G.boss.sh) : !!o.shield)
const lichVu = (o) => (G.ghost ? !!(G.boss && G.boss.vu) : o.vuln > 0)
function lichUnder(o) {
    if (lichSh(o)) { ctx.globalAlpha = 0.9; drawFx('lfire', (G.t * 12) % 8, o.x, o.y + 6, 2.6, 2.2); ctx.globalAlpha = 1 }
}
function lichOver(o) {
    if (G.ghost) { const b = G.boss; if (b && b.gd) lkDrawWard(o, b.gd.pool / b.gd.max) } else if (o.bar) lkDrawWard(o, o.bar.pool / o.bar.max)
    if (!G.ghost && o.cast && o.cast.k === 'sip' && o.cast.links) lkDrawSip(o, o.cast)
    if (G.say) { G.say.x = o.x; G.say.y = o.y - (lichVu(o) ? 262 : 236) }
    if (lichSh(o)) { ctx.globalAlpha = 0.42 + Math.sin(G.t * 5) * 0.1; drawFx('bubble', (G.t * 10) % 8, o.x, o.y - 95, 2.5); ctx.globalAlpha = 1 }
    if (lichVu(o)) {
        if (!QL.lite) { ctx.globalCompositeOperation = 'lighter'; for (let i = 0; i < 6; i++) { const u = (G.t * 0.7 + i / 6) % 1; ctx.fillStyle = `rgba(190,120,255,${0.5 * (1 - u)})`; ctx.beginPath(); ctx.arc(o.x + Math.sin(i * 2.3 + G.t * 2) * 30, o.y - 40 - u * 130, 5 - u * 3, 0, TAU); ctx.fill() } ctx.globalCompositeOperation = 'source-over' } // 魂火從身上散逸
        drawWeak(o, 205, G.ghost ? -1 : o.vuln / LICH_WEAK, 54)
    }
}
// 虛弱（兩隻終局王共用）：頭上的「虛弱 ×1.5」＋剩餘時間條＋繞圈的暈眩星、腳下閃爍的金框。k = 剩餘比例（觀戰端沒有時間 → -1 不畫時間條）
function drawWeak(o, h, k, rx) {
    const y = o.y - h + Math.sin(G.t * 6) * 3
    ctx.strokeStyle = `rgba(255,210,80,${0.5 + 0.4 * Math.sin(G.t * 12)})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(o.x, o.y, rx, rx * 0.4, 0, 0, TAU); ctx.stroke()
    for (let i = 0; i < 3; i++) { // 暈眩星
        const a = G.t * 5 + i * 2.094, sx = o.x + Math.cos(a) * 30, sy = y + 34 + Math.sin(a) * 10, r = 7
        ctx.fillStyle = '#ffe36a'; ctx.strokeStyle = '#3a2400'; ctx.lineWidth = 1.5; ctx.beginPath()
        for (let j = 0; j < 8; j++) { const an = (j / 8) * TAU + G.t * 3, rr = j % 2 ? r * 0.42 : r; ctx.lineTo(sx + Math.cos(an) * rr, sy + Math.sin(an) * rr) }
        ctx.closePath(); ctx.fill(); ctx.stroke()
    }
    ctx.font = `bold 15px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = '#000'
    ctx.strokeText('虛弱 ×1.5', o.x, y); ctx.fillStyle = '#ffd04a'; ctx.fillText('虛弱 ×1.5', o.x, y)
    if (k >= 0) { const w = 72; ctx.fillStyle = '#000b'; ctx.fillRect(o.x - w / 2 - 1, y + 5, w + 2, 6); ctx.fillStyle = '#ffd04a'; ctx.fillRect(o.x - w / 2, y + 6, w * clamp(k, 0, 1), 4) }
}
// 終焉・哥布林霸王的狀態：國王之怒（腳下紅色氣息＋上升的火星）、撞上障礙物後的虛弱。觀戰端從快照的王旗標讀（只套在霸王那一隻）
const lordIs = (o) => (G.ghost ? !o.d.minion && o.scale > 1.2 && !o.elite : !!o.lord)
const lordRg = (o) => lordIs(o) && (G.ghost ? !!(G.boss && G.boss.rg) : !!o.rage)
const lordVu = (o) => lordIs(o) && (G.ghost ? !!(G.boss && G.boss.vu) : o.vuln > 0)
function lordUnder(o) {
    if (!lordRg(o)) return
    const R = o.r * (2.9 + 0.3 * Math.sin(G.t * 7))
    ctx.save(); ctx.translate(o.x, o.y); ctx.scale(1, 0.5)
    const g = ctx.createRadialGradient(0, 0, 6, 0, 0, R); g.addColorStop(0, 'rgba(255,50,10,0.8)'); g.addColorStop(0.6, 'rgba(235,20,0,0.45)'); g.addColorStop(1, 'rgba(200,0,0,0)')
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill()
    ctx.strokeStyle = `rgba(255,120,60,${0.55 + 0.35 * Math.sin(G.t * 9)})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, R * 0.62, 0, TAU); ctx.stroke(); ctx.restore()
}
function lordOver(o) {
    if (lordRg(o) && !QL.lite) { // 狂暴：身上竄起的火星
        ctx.globalCompositeOperation = 'lighter'
        for (let i = 0; i < 14; i++) { const u = (G.t * 0.9 + i / 14) % 1, x = o.x + Math.sin(i * 1.9 + G.t * 1.5) * o.r * 1.3, y = o.y - (o.z || 0) - 6 - u * 180; ctx.fillStyle = `rgba(255,${80 + i * 9},20,${0.95 * (1 - u)})`; ctx.fillRect(x - 3, y - 4, 7 - u * 4, 10 - u * 6) }
        ctx.globalCompositeOperation = 'source-over'
    }
    if (lordVu(o)) drawWeak(o, 185, G.ghost ? -1 : o.vuln / LORD.charge.stun, 62)
    if (G.ghost) { const b = lordIs(o) && G.boss; if (b && b.gd) gkDrawGuard(o, b.gd); if (b && b.eat >= 0) gkDrawEat(o, b.eat) } // 觀戰：格擋的方向與剩餘量、啃肉的打斷進度由快照帶來（specBoss）
    else { if (o.gd) gkDrawGuard(o, o.gd); if (o.act && o.act.k === 'eat' && o.m) gkDrawEat(o, clamp((o.m.dmT - o.act.dm0) / (o.maxHp * GK.eat.cut), 0, 1)) }
    if (G.say && lordIs(o)) { G.say.x = o.x; G.say.y = o.y - (o.z || 0) - (lordVu(o) ? 236 : 200) } // 對話泡泡跟著霸王的頭頂（畫在最上層，見 render）
}
// 新版霸王・格擋：身前一道弧形的架勢（和判定同一個方向、同一個半角，在 y 壓扁 0.7 的空間裡）；越接近被打破，裂痕越多、顏色越紅
function gkDrawGuard(o, g) {
    const A = GK.guard.arc, k = clamp(g.pool / g.max, 0, 1), R = o.r * 2.3
    ctx.save(); ctx.translate(o.x, o.y - 8); ctx.scale(1, 0.7)
    ctx.lineCap = 'butt'
    ctx.strokeStyle = 'rgba(8,10,20,0.7)'; ctx.lineWidth = 13; ctx.beginPath(); ctx.arc(0, 0, R, g.a - A, g.a + A); ctx.stroke()
    ctx.strokeStyle = `rgb(${Math.round(150 + 105 * (1 - k))},${Math.round(190 * k + 60)},${Math.round(235 * k + 20)})`; ctx.lineWidth = 8; ctx.beginPath(); ctx.arc(0, 0, R, g.a - A, g.a + A); ctx.stroke()
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, R + 3, g.a - A, g.a + A); ctx.stroke()
    ctx.fillStyle = 'rgba(150,190,240,0.10)'; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, g.a - A, g.a + A); ctx.closePath(); ctx.fill()
    ctx.strokeStyle = 'rgba(8,10,20,0.85)'; ctx.lineWidth = 3
    for (let i = 0, n = Math.round((1 - k) * 6); i < n; i++) { const an = g.a - A + (hash(i, 7, o.id) * 0.8 + 0.1) * 2 * A; ctx.beginPath(); ctx.moveTo(Math.cos(an) * (R - 6), Math.sin(an) * (R - 6)); ctx.lineTo(Math.cos(an + 0.05) * (R + 7), Math.sin(an + 0.05) * (R + 7)); ctx.stroke() }
    ctx.restore()
}
// 新版霸王・啃肉：頭上的烤肉＋「打斷」進度條（打滿就嗆到）
function gkDrawEat(o, k) {
    const x = Math.round(o.x), y = Math.round(o.y - 214 + Math.sin(G.t * 9) * 3)
    ctx.fillStyle = '#1c140c'; ctx.fillRect(x - 13, y - 11, 22, 20); ctx.fillRect(x + 7, y + 5, 12, 8)
    ctx.fillStyle = '#b8683a'; ctx.fillRect(x - 11, y - 9, 18, 16); ctx.fillStyle = '#e09a5a'; ctx.fillRect(x - 9, y - 7, 8, 6)
    ctx.fillStyle = '#f4ead8'; ctx.fillRect(x + 7, y + 7, 10, 4)
    ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(x - 33, y + 18, 66, 9)
    ctx.fillStyle = '#ffd04a'; ctx.fillRect(x - 31, y + 20, Math.round(62 * k), 5)
}
// 有形狀的預警（和實際判定同一組數字）：k 1 扇形（a 方向、w 半角；和判定一樣在 y 壓扁 0.7 的空間裡）、k 2 直線路徑（a 方向、len 長度、w 半寬）、k 3 死亡漩渦
// 亡靈法陣（亡魂爆發的預警）：底下是一般的紅色受傷範圍（由內往外填滿，滿了就爆），上面疊轉動的法陣線條。
// 困難是冷紫色的符文、地獄是血紅色；外圈一律加一道亮邊＋暗邊，在偏紅的地獄地面上也分得出來
function drawSigil(t, k) {
    const hell = !!(G.df && G.df.after > 0), R = t.R, rot = G.t * (hell ? 0.9 : 0.6), ln = hell ? '255,96,90' : '196,170,255', end = t.life - t.t < 0.22
    ctx.scale(1, 0.7)
    ctx.fillStyle = hell ? 'rgba(40,0,8,0.32)' : 'rgba(12,6,36,0.3)'; ctx.beginPath(); ctx.arc(0, 0, R + 6, 0, TAU); ctx.fill()
    ctx.fillStyle = 'rgba(255,40,50,0.2)'; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill()
    ctx.fillStyle = `rgba(255,50,60,${end ? 0.55 : 0.34})`; ctx.beginPath(); ctx.arc(0, 0, R * k, 0, TAU); ctx.fill()
    ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.beginPath(); ctx.arc(0, 0, R + 3, 0, TAU); ctx.stroke()
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,90,90,0.95)'; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.stroke()
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(255,235,240,0.85)'; ctx.beginPath(); ctx.arc(0, 0, R - 3, 0, TAU); ctx.stroke()
    ctx.strokeStyle = `rgba(${ln},${0.55 + 0.35 * k})`; ctx.lineWidth = 2
    ctx.beginPath(); ctx.arc(0, 0, R * 0.72, 0, TAU); ctx.stroke()
    ctx.beginPath(); for (let i = 0; i <= 5; i++) { const a = rot + (i * 2 / 5) * TAU, x = Math.cos(a) * R * 0.72, y = Math.sin(a) * R * 0.72; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y) } ctx.stroke() // 五芒星
    ctx.lineWidth = 3; for (let i = 0; i < 10; i++) { const a = -rot * 1.4 + (i / 10) * TAU; ctx.beginPath(); ctx.arc(0, 0, R * 0.86, a, a + 0.22); ctx.stroke() } // 外圈的符文刻痕
    if (end) { ctx.fillStyle = 'rgba(255,240,240,0.35)'; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill() } // 爆發前一瞬間閃白
}
// 亡魂爆發：法陣中央往上竄的魂火柱＋往外散的亡魂（困難冷紫、地獄血紅）
function drawSoulBurst(f, k) {
    const hell = f.g === 1, sd = f.seed | 0, c1 = hell ? '255,70,60' : '150,140,255', c2 = hell ? '255,200,160' : '220,240,255'
    ctx.save(); ctx.translate(f.x, f.y); ctx.globalCompositeOperation = 'lighter'
    const a = 1 - k
    ctx.save(); ctx.scale(1, 0.7); ctx.fillStyle = `rgba(${c1},${0.4 * a})`; ctx.beginPath(); ctx.arc(0, 0, f.R * (0.6 + k * 0.5), 0, TAU); ctx.fill()
    ctx.strokeStyle = `rgba(${c2},${0.8 * a})`; ctx.lineWidth = 8 * a + 1; ctx.beginPath(); ctx.arc(0, 0, f.R * (0.4 + k * 0.8), 0, TAU); ctx.stroke(); ctx.restore()
    const n = QL.lite ? 5 : 9
    for (let i = 0; i < n; i++) { // 竄起的魂火：每條沿著固定的方向往上飄、越飄越淡
        const ox = (hash(i, 1, sd) - 0.5) * f.R * 1.2, oy = (hash(i, 2, sd) - 0.5) * f.R * 0.6, up = (40 + hash(i, 3, sd) * 90) * Math.min(1, k * 2.2), w = 7 + hash(i, 4, sd) * 7
        ctx.fillStyle = `rgba(${c1},${0.75 * a})`; ctx.beginPath(); ctx.ellipse(ox, oy - up, w * (1 - k * 0.5), w * 2.2, 0, 0, TAU); ctx.fill()
        ctx.fillStyle = `rgba(${c2},${0.85 * a})`; ctx.beginPath(); ctx.ellipse(ox, oy - up - w * 0.4, w * 0.4, w * 1.1, 0, 0, TAU); ctx.fill()
        if (i < 3) { ctx.fillStyle = `rgba(0,0,0,${0.5 * a})`; ctx.fillRect(ox - w * 0.35, oy - up - w * 0.6, w * 0.25, w * 0.3); ctx.fillRect(ox + w * 0.1, oy - up - w * 0.6, w * 0.25, w * 0.3) } // 三個亡魂的眼窩
    }
    ctx.restore()
}
// 繪製層級：地圖 → 預警填色（drawTgShape／預警圈，畫在怪物底下）→ 玩家與怪物 → 預警輪廓（這裡）→ 介面。
// 只畫線不畫填色（不蓋住怪物）：外緣一道暗邊＋亮邊、目前填滿到哪裡的進度線，爆發前 0.22 秒整圈閃白。每個預警幾筆線，成本很低。
function drawTgEdges() {
    if (!G.telegraphs.length) return
    ctx.save(); ctx.lineJoin = 'round'
    for (const t of G.telegraphs) {
        const k = clamp(t.t / t.life, 0, 1), c = TG_COL[t.c | 0], end = t.life - t.t < 0.22, al = end ? 1 : 0.85
        const edge = (path, w) => { path(); ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = w + 3; ctx.stroke(); ctx.strokeStyle = end ? 'rgba(255,245,240,1)' : `rgba(${c},${al})`; ctx.lineWidth = w; ctx.stroke() }
        const prog = (path) => { path(); ctx.strokeStyle = `rgba(255,236,220,${0.45 + 0.4 * k})`; ctx.lineWidth = 2.5; ctx.stroke() }
        ctx.save(); ctx.translate(t.x, t.y)
        if (t.k === 2) { // 直線衝鋒：外框＋往前推進的線
            ctx.rotate(t.a); const L = Math.min(1, k * 1.35) * t.len
            edge(() => { ctx.beginPath(); ctx.rect(0, -t.w, t.len, t.w * 2) }, 3.5)
            if (L > 4) prog(() => { ctx.beginPath(); ctx.moveTo(L, -t.w); ctx.lineTo(L, t.w) })
        } else {
            ctx.scale(1, 0.7)
            if (t.k === 1) { // 扇形橫掃
                const wedge = (r) => () => { ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r, t.a - t.w, t.a + t.w); ctx.closePath() }
                edge(wedge(t.R), 2.5); if (k > 0.05) prog(() => { ctx.beginPath(); ctx.arc(0, 0, t.R * k, t.a - t.w, t.a + t.w) })
            } else if (t.k === 3) { // 死亡漩渦：外圈＋中心爆發範圍
                const core = t.len || 100, kb = t.t >= (t.pt || 0) ? (t.t - t.pt) / Math.max(0.1, t.life - t.pt) : 0
                edge(() => { ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU) }, 4); edge(() => { ctx.beginPath(); ctx.arc(0, 0, core, 0, TAU) }, 3.5)
                if (kb > 0.05) prog(() => { ctx.beginPath(); ctx.arc(0, 0, core * kb, 0, TAU) })
            } else { // 圓形：隕火、亡靈法陣、跳躍落點、骨刺、新星、安全區（藍）、凋零（綠）
                edge(() => { ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU) }, t.R > 200 ? 4.5 : 3.5)
                if (t.c !== 1 && !(t.c === 2 && t.life > 3) && k > 0.05) prog(() => { ctx.beginPath(); ctx.arc(0, 0, t.R * k, 0, TAU) })
            }
        }
        ctx.restore()
    }
    ctx.restore()
}
function drawTgShape(t, k, c) {
    ctx.save(); ctx.translate(t.x, t.y)
    if (t.k === 4) drawSigil(t, k)
    else if (t.k === 1) {
        ctx.scale(1, 0.7)
        const wedge = (r) => { ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, r, t.a - t.w, t.a + t.w); ctx.closePath() }
        ctx.fillStyle = `rgba(${c},0.16)`; wedge(t.R); ctx.fill(); ctx.fillStyle = `rgba(${c},0.32)`; wedge(t.R * k); ctx.fill()
        ctx.strokeStyle = `rgba(${c},0.9)`; ctx.lineWidth = 3; wedge(t.R); ctx.stroke()
    } else if (t.k === 2) {
        ctx.rotate(t.a)
        ctx.fillStyle = `rgba(${c},0.15)`; ctx.fillRect(0, -t.w, t.len, t.w * 2); ctx.fillStyle = `rgba(${c},0.3)`; ctx.fillRect(0, -t.w, t.len * Math.min(1, k * 1.35), t.w * 2)
        ctx.strokeStyle = `rgba(${c},0.9)`; ctx.lineWidth = 3; ctx.strokeRect(0, -t.w, t.len, t.w * 2)
        ctx.strokeStyle = `rgba(255,230,200,0.6)`; ctx.lineWidth = 4; ctx.lineJoin = 'miter'
        for (let x = 50 + ((G.t * 220) % 90); x < t.len - 20; x += 90) { ctx.beginPath(); ctx.moveTo(x - 16, -t.w * 0.55); ctx.lineTo(x, 0); ctx.lineTo(x - 16, t.w * 0.55); ctx.stroke() } // 往前跑的箭頭：衝鋒方向
    } else {
        const pulling = t.t >= (t.pt || 0), rot = -G.t * (pulling ? 3.2 : 1.4), core = t.len || 100, kb = pulling ? (t.t - t.pt) / Math.max(0.1, t.life - t.pt) : 0
        ctx.scale(1, 0.7)
        const g = ctx.createRadialGradient(0, 0, core * 0.3, 0, 0, t.R); g.addColorStop(0, 'rgba(30,0,50,0.62)'); g.addColorStop(0.6, 'rgba(90,30,150,0.3)'); g.addColorStop(1, 'rgba(150,80,255,0.1)')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.fill()
        ctx.strokeStyle = `rgba(${c},${pulling ? 0.95 : 0.5 + 0.4 * Math.sin(G.t * 16)})`; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, t.R, 0, TAU); ctx.stroke()
        if (!pulling) { ctx.strokeStyle = 'rgba(235,215,255,0.9)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, t.R * (1 - 0.5 * t.t / t.pt), 0, TAU); ctx.stroke() } // 收縮的光環：牽引倒數
        ctx.lineCap = 'round'
        for (let i = 0; i < 4; i++) { // 往中心捲的螺旋臂：一眼看得出被拉往哪裡
            ctx.strokeStyle = `rgba(215,160,255,${pulling ? 0.85 : 0.45})`; ctx.lineWidth = 5; ctx.beginPath()
            for (let j = 0; j <= 14; j++) { const u = j / 14, r = t.R * (1 - u * 0.78), an = rot + i * (TAU / 4) + u * 2.6; if (j) ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r); else ctx.moveTo(Math.cos(an) * r, Math.sin(an) * r) }
            ctx.stroke()
        }
        if (pulling && !QL.lite) for (let i = 0; i < 12; i++) { const u = (G.t * 0.8 + i / 12) % 1, r = t.R * (1 - u * 0.85), an = i * 2.4 + u * 2.6 - G.t; ctx.fillStyle = `rgba(240,210,255,${0.85 * (1 - u * 0.5)})`; ctx.beginPath(); ctx.arc(Math.cos(an) * r, Math.sin(an) * r, 3.5 - u * 2, 0, TAU); ctx.fill() }
        // 中心的爆發範圍：紅色，牽引期間由內往外長滿（長滿就爆）
        ctx.fillStyle = 'rgba(255,50,80,0.2)'; ctx.beginPath(); ctx.arc(0, 0, core, 0, TAU); ctx.fill()
        ctx.fillStyle = 'rgba(255,50,80,0.36)'; ctx.beginPath(); ctx.arc(0, 0, core * kb, 0, TAU); ctx.fill()
        ctx.strokeStyle = 'rgba(255,90,110,0.95)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(0, 0, core, 0, TAU); ctx.stroke()
        const eye = core * (0.42 + 0.06 * Math.sin(G.t * 9)), ge = ctx.createRadialGradient(0, 0, 2, 0, 0, eye) // 漩渦的中心：黑色的眼
        ge.addColorStop(0, 'rgba(0,0,0,0.95)'); ge.addColorStop(0.7, 'rgba(20,0,36,0.85)'); ge.addColorStop(1, 'rgba(120,40,200,0)')
        ctx.fillStyle = ge; ctx.beginPath(); ctx.arc(0, 0, eye, 0, TAU); ctx.fill()
    }
    ctx.restore()
}
function drawLordFx(f, k) {
    const sd = f.seed | 0
    ctx.save(); ctx.translate(f.x, f.y)
    if (f.type === 'gquake') { // 毀滅跳躍落地：放射狀的地裂＋往外推的塵土環
        ctx.scale(1, 0.7); ctx.globalAlpha = 1 - k * k; ctx.lineJoin = 'round'; ctx.lineCap = 'round'
        ctx.fillStyle = 'rgba(255,140,60,0.35)'; ctx.beginPath(); ctx.arc(0, 0, f.R, 0, TAU); ctx.fill()
        for (let i = 0; i < 9; i++) {
            const a0 = (i / 9) * TAU + hash(i, 3, sd) * 0.5, reach = f.R * (0.75 + hash(i, 5, sd) * 0.4) * Math.min(1, k * 4 + 0.25)
            ctx.beginPath(); ctx.moveTo(Math.cos(a0) * 14, Math.sin(a0) * 14)
            for (let j = 1; j <= 5; j++) { const r = 14 + (reach - 14) * j / 5, an = a0 + (hash(i, j, sd) - 0.5) * 0.3; ctx.lineTo(Math.cos(an) * r, Math.sin(an) * r) }
            ctx.strokeStyle = 'rgba(24,14,6,0.85)'; ctx.lineWidth = 7; ctx.stroke(); ctx.strokeStyle = 'rgba(255,190,90,0.9)'; ctx.lineWidth = 2; ctx.stroke()
        }
        ctx.strokeStyle = 'rgba(214,190,150,0.8)'; ctx.lineWidth = 14 * (1 - k) + 2; ctx.beginPath(); ctx.arc(0, 0, f.R * (0.5 + k * 0.75), 0, TAU); ctx.stroke()
    } else if (f.type === 'gsweep') { // 王者橫掃：沿著扇形掃過去的刀光
        ctx.scale(1, 0.7); ctx.globalAlpha = 1 - k
        const a1 = f.a - f.arc + f.arc * 2 * Math.min(1, k * 2.6 + 0.2)
        ctx.fillStyle = 'rgba(255,170,90,0.35)'; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, f.R, f.a - f.arc, a1); ctx.closePath(); ctx.fill()
        ctx.strokeStyle = 'rgba(255,244,214,0.95)'; ctx.lineWidth = 16 * (1 - k) + 3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.9, f.a - f.arc, a1); ctx.stroke()
        ctx.strokeStyle = 'rgba(255,150,70,0.7)'; ctx.lineWidth = 8 * (1 - k) + 2; ctx.beginPath(); ctx.arc(0, 0, f.R * 0.62, f.a - f.arc, a1); ctx.stroke()
    } else { // 撞上障礙物：往回彈的碎石＋撞擊的星芒
        ctx.globalAlpha = 1 - k * k
        for (let i = 0; i < 12; i++) {
            const an = f.a + Math.PI + (hash(i, 1, sd) - 0.5) * 2.6, v = 60 + hash(i, 2, sd) * 110, x = Math.cos(an) * v * k, y = Math.sin(an) * v * k * 0.6 - Math.sin(Math.PI * Math.min(1, k * 1.3)) * (26 + hash(i, 4, sd) * 34), z = 4 + hash(i, 6, sd) * 6
            ctx.fillStyle = i % 3 ? '#6a5a48' : '#a08c70'; ctx.fillRect(x - z / 2, y - z / 2, z, z); ctx.strokeStyle = '#1c140c'; ctx.lineWidth = 1; ctx.strokeRect(x - z / 2, y - z / 2, z, z)
        }
        if (k < 0.45) { ctx.globalAlpha = 1 - k / 0.45; ctx.strokeStyle = '#fff6d8'; ctx.lineWidth = 5; ctx.lineCap = 'round'; for (let i = 0; i < 8; i++) { const an = (i / 8) * TAU + 0.2, r0 = 12 + k * 40, r1 = 34 + k * 120; ctx.beginPath(); ctx.moveTo(Math.cos(an) * r0, Math.sin(an) * r0 * 0.8); ctx.lineTo(Math.cos(an) * r1, Math.sin(an) * r1 * 0.8); ctx.stroke() } }
    }
    ctx.restore(); ctx.globalAlpha = 1
}
// 魂匣：骨灰罐＋魂火，頭上血條（不是精靈圖，觀戰端也用同一個畫法）
function drawPhyl(o) {
    const im = IMG.cp_urns, b = Math.sin(G.t * 3 + o.id) * 2
    ctx.globalAlpha = 0.95; drawFx('lfire', (G.t * 12 + o.id) % 8, o.x, o.y + 4, 1.25, 1.05); ctx.globalAlpha = 1
    if (im) { ctx.imageSmoothingEnabled = false; ctx.drawImage(im, o.x - 43, o.y - 70 + b, 86, 77) }
    if (o.hurt > 0) { ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = 'rgba(160,255,200,0.35)'; ctx.beginPath(); ctx.ellipse(o.x, o.y - 32, 34, 34, 0, 0, TAU); ctx.fill(); ctx.globalCompositeOperation = 'source-over' }
    const w = 54; ctx.fillStyle = '#000b'; ctx.fillRect(o.x - w / 2 - 1, o.y - 92, w + 2, 7); ctx.fillStyle = '#5affb0'; ctx.fillRect(o.x - w / 2, o.y - 91, w * clamp(o.hp / o.maxHp, 0, 1), 5)
    ctx.font = `bold 11px ${FONT}`; ctx.textAlign = 'center'; ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.strokeText(G.df.names.phyl || '魂匣', o.x, o.y - 97); ctx.fillStyle = '#b8ffd8'; ctx.fillText(G.df.names.phyl || '魂匣', o.x, o.y - 97)
}
function drawSprFx(f) {
    const k = f.t / f.life
    if (f.fade) ctx.globalAlpha = k > 0.6 ? (1 - k) / 0.4 : 1
    drawFx(f.key, f.loop ? (f.t * f.loop) % FXD[f.key][3] : f.f0 + k * (f.f1 - f.f0 + 1), f.x, f.y, f.s, f.s, f.a || 0)
    ctx.globalAlpha = 1
}
// 城鎮與戰鬥共用：依職業畫出待機／行走
function drawHero(spr, walk, dir, at, x, y) {
    const act = walk ? 'walk' : 'idle', n = nfOf(spr, act), fr = Math.floor(at * (walk ? 10 * n / 6 : n * 1.25)) % n
    drawSpr(spr, act, dir, fr, x, y)
}
// 畫玩家的一格圖；金身期間先在暫存畫布疊一層金色再畫（gold = 金色濃度，0 = 原色）
const TMP = document.createElement('canvas'); TMP.width = TMP.height = 256
const tctx = TMP.getContext('2d')
function heroBlit(im, sx, sy, w, h, dx, dy, gold, s = 1) {
    if (!im) return
    const dw = w * s, dh = h * s // s：造型的繪製倍率（v1.11.1：死亡騎士 1.5 倍；暫存畫布仍用原尺寸染色，貼上時才放大）
    if (!gold) { ctx.drawImage(im, sx, sy, w, h, dx, dy, dw, dh); return }
    tctx.globalCompositeOperation = 'source-over'; tctx.clearRect(0, 0, w, h); tctx.drawImage(im, sx, sy, w, h, 0, 0, w, h)
    tctx.globalCompositeOperation = 'color'; tctx.fillStyle = '#ffbe2e'; tctx.globalAlpha = 0.9; tctx.fillRect(0, 0, w, h); tctx.globalAlpha = 1 // 換成金色、保留明暗
    tctx.globalCompositeOperation = 'destination-in'; tctx.drawImage(im, sx, sy, w, h, 0, 0, w, h)
    ctx.drawImage(TMP, 0, 0, w, h, dx, dy, dw, dh)
    const a = ctx.globalAlpha; ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = a * gold * 0.6; ctx.drawImage(TMP, 0, 0, w, h, dx, dy, dw, dh); ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = a
}
// 同 heroBlit，但來源是圖集的一格（idx），(dx, dy) = 原本圖格的左上角
function heroCell(k, idx, dx, dy, gold, s = 1) {
    if (!gold) { blit(ctx, k, idx, dx, dy, s); return } // 金身：騎士本身 s = 1；v1.11.1 起變身成死亡騎士（s = 1.5）時也照倍率畫，不再縮小、偏到左上
    const a = ATL[k]; if (!a) return
    const f = a.f, j = idx * 7, p = f[j]; if (p === undefined || p < 0) return
    const im = PG[a.g] && PG[a.g][p]; if (!im) { want(a.g); return }
    heroBlit(im, f[j + 1], f[j + 2], f[j + 3], f[j + 4], dx + f[j + 5] * s, dy + f[j + 6] * s, gold, s)
}
// 附著在角色身上的特效（保護罩、聖盾／魂盾、見切刀光、魔力護盾）的大小與高度倍率：跟著目前畫出來的造型走（和 tfAura 的 z 同一個算法）。
// 一般職業 = 1；死亡騎士（繪製 1.5 倍，連頭上火焰約高 85 px，騎士約 62 px）≈ 1.34。變身素材還沒載好、畫的仍是原職業時也是 1
const bodyZ = () => { const tf = G && G.tf; if (!tf || !atlOk(tf.spr)) return 1; return Math.max(1, ((SPR[tf.spr] || {}).s || 1) / 1.12) }
// 守護靈（BUFF）與聖盾／魂盾的顯示
function drawBuffFx(p) {
    if (!G.buffs || p.dead) return
    const n = G.buffs.b_orbit | 0, ar = G.st.area || 1
    for (let i = 0; i < n; i++) {
        const a = G.bx.orbA + (i / n) * TAU, x = p.x + Math.cos(a) * 82 * ar, y = p.y - 14 + Math.sin(a) * 60 * ar
        const g = ctx.createRadialGradient(x, y, 1, x, y, 15); g.addColorStop(0, '#eafff6'); g.addColorStop(0.4, '#8fe8c4cc'); g.addColorStop(1, '#8fe8c400')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 15, 0, TAU); ctx.fill()
    }
    if (G.ward || G.sward) { const z = bodyZ(); ctx.strokeStyle = G.ward ? `rgba(255,240,168,${0.5 + Math.sin(G.t * 5) * 0.2})` : `rgba(143,232,196,${0.5 + Math.sin(G.t * 5) * 0.2})`; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.ellipse(p.x, p.y - 28 * z, 30 * z, 38 * z, 0, 0, TAU); ctx.stroke() }
    if (G.kingT > 0) { ctx.fillStyle = `rgba(255,150,40,${0.16 + Math.sin(G.t * 9) * 0.06})`; ctx.beginPath(); ctx.ellipse(p.x, p.y - 4, 34, 13, 0, 0, TAU); ctx.fill() }
}
// 能量條的顏色：[累積中, 必殺技施放中]
const OV_COL = { knight: ['#ff9a4a', '#8fe9ff'], mage: ['#b46aff', '#ffe27a'], archer: ['#9be36a', '#f0ffc0'], swordsman: ['#ff6a5a', '#ffe6dc'] }
// ── 高階強化覺醒的外觀（v1.10.0 Beta 第二版）：光效附著在武器本體上，以 overlay 疊在角色圖之上（加法疊色），不修改角色美術
//   AWK_WP：四職業圖集逐格的武器位置（握柄 x,y → 尖端 x,y，圖格內座標，十六進位），由本機量測工具從角色圖逐格量出後寫死；
//   騎士／弓手：待機、行走、受傷；武士：同上（以刀身的顏色找直線）；法師：待機、行走、受傷、施法、翻滾、跑步施法（以法杖寶珠為準）。
//   沒有量到的格子用同一列最近的格子代替；攻擊、翻滾、技能動畫、變身、其他造型沒有資料 → 武器光淡出，改由攻擊瞬間的刀光／殘影表現。
//   階段：+10 武器微光與刃上低頻流光、攻擊短拖尾；+12 更亮、刃上符文流動、拖尾更明顯、命中小火花；+15 神兵：各職業的能量（騎士金光／法師秘雷／弓手雷芒／武士冥焰）、
//   大型斬擊殘影或劍氣、持續逸散粒子。平時只保留附著光與低頻流動，出手時才爆發。腳下光環與身體光暈已移除。
//   村莊：低干擾（亮度約六成、粒子很少）；別人：簡化版（只有武器光與核心線、不流動、不發粒子）；流暢模式：只畫自己。
const AW_COL = ['225,232,240', '150,230,150', '130,185,255', '200,150,255', '255,140,110', '255,215,120']
const AW_EL = { knight: '255,214,110', mage: '186,140,255', archer: '140,225,255', swordsman: '235,70,120' } // +15 神兵的職業能量色
const AWK_WP = {
    knight: '16b47823b16b47823b16b47823b16b46823a16b46823a16b46823a16b46823a16b47823b25549473d15449463d15349453d15249443d15249443d15349453d15449463d15549473d26359864616359864616359864616258854516258844416258844416258854516359864625b5e824b15b5e824b15b5e824b15b5d824a15b5c824915b5c824915b5d824a15b5d824a26a503a4916a503a4916a4f3a4816a4e3a4716a4e3a4716a4e3a4716a4f3a4816a503a49266563e4b166563e4b166563e4b166553e4a166543e49166543e49166553e4a166553e4a26957394616957394616957394616a563a4516b563b4416b563b4416a563a451695739462674a783d1684a793d1694a7a3d16a4a7b3d16a4a7b3d1694a7a3d1684a793d1674a783d26b46823a16b44823816c44833816c45833916c46833a16c44833816b44823816b4482382504a423e15147433b15247443b15149433d14f4a413e14d473f3b14c483e3c14d4a3f3e25e587f4215d567e4015c567d4015d587e4215e587f4215f56804015e567f4015f5880422565e7d4b1585e7d4815a5b7d4115c5a7c3c15c5c7c3e15a5d7c431585c7d461555c7c4a26c4d3c4616c4b3c4416a4b3a4416a4e3a471684d38461694b394416a4b3a4416b4e3b4726b56434b16a56434916953434216853453d16854443f16956444316a54434716c54444a26e57404127055423f16f57414116e57404126e55403f16d573f4126c4b7d3e16b487c3b16a487b3b16b4a7c3d16d4b7e3e16f48803b17049813c16f4b803e~22.6b47823b16b47823b168477f3b167477e3b168477f3b16b47823b16b47823b16b47823b16b47823b15549473d15749493d15c4a503c15e49503d15848493d3534a453e15549473d1635986461655988461685a8b471695a8c471695a8c471665a894716159844616259854616359864615b5e824b15b5e824b15d5d834815f5d834515f5d834515d5d834815a5e814b15b5e824b15b5e824b16a503a4916a503a4916a503a4916a503a491684f38481674e374716950394916a503a4916a503a49166563e4b166563e4b165553d48163553c46163553c46165553d48167563f4b166563e4b166563e4b16957394616757374616458344716358334716358334716658364716b573b4616a573a461695739461674a783d1654a763d15f4a6f3c15e4a6f3d16449763d3694b7a3e1674a783d',
    ranger: '1263b34561263b34561263a34551263a34551263934541263934541263a34551263a34553263c34551263c34551263c34551263b34541263b34541263b34541263b34541263c34553283b35531283a35521283a35521293936511293936511293936511283a35521283a35523283b34551283b34551283b34551283a34541283934531283934531283a34541283b3455d673b5a541673b5a541673b5a541673a5a53167395a52167395a521673a5a531673b5a543673b57521673a57511673a57511663956501663956501663956501673a57511673a57513673b5a511673b5a511673b5a511673a5a501673a5a501673a5a501673a5a501673b5a5132b2d385512d293652933313b55a32293848a332c2d48132292c45132272c43132292c451332c2d481342a2e46134282e441342b2e47d66315f4c165325e4d163315c4c161305a4b16032594d162335b4e164315d4c1662f5f4a3643c53521653e54541683c5752168375b50169375d502683b58521663a555036831604916832604a166305e481652d5d451642f5c47164315c49166305e481682f6047~2b.263b34561263b34566293632531263b34562263c34556283834521263c34551263c34552283b355352c35384e12a3837501293936511283b35532283b345522c39385312c38385212c38385212c38385212b3937531293a35541283b3455c673b5a542633956521633856511633856511633856511643957521663a59531673b5a542673b575256335544d16538554f1663956501673b57522673b5a51664375a4e1673b5a511673b5a51',
    blader: '12c541b6412c541b6412c541b6412c531b6312c531b6312c531b6312c541b6412c541b64248562d63148562d63148562d63148552d62147552c62147542c61147542c61147552c6223d56225f13d56225f13d56225f13e55235e13e55235e13e55235e13e55235e13d56225f23052185b13052185b13052185b13152195b132521a5b132521a5b13152195b13052185b25254615d15254615d15254615d15253615c15252615b15252615b15253615c15254615d25254665b15254665b15254665b15154655b15054645b15054645b15154655b15254665b241565c5f141565c5f141565c5f140555b5e140555b5e140555b5e140555b5e141565c5f23756516313756516313756516313755516213855526213854526113854526113855526223c52505413550455812b45335512c422c5412a4c2f5d1314e3d5d13b4a4e501404b554a23f4e204e1474c2d5514a4c345814a4d375714a4e2d5813b4f1f4c13d4d1d413325022581324d1e5612d49194f12844164412a461a3e12a4a184c12f4b1b521314e1f54227431a36129441e2d2283d202b12c491c3612f491c41137491e4512f4a1a3f2534e62571524c62591544c62571514c615465847633415941602d1583e5c26156425e2b15349633614c4a634214f4a61441504a644024d505d5814d4f61551524a664d15744694415744673c1554a684a1504b645214e4d60552404e5f4e1354a52541344c4b5a1324746571354e525814a4f604c14b4b62401484c623e~22.2c541b64220502565120502364122502365123551f6612c541b6412c541b6412c541b64148562d6315252416815452486615256496615552446815651436814b583565148562d63148562d6313d56225f13d56225f14a512c4e14c4e304e14b512e4e140532c5014653285813e55235e13d56225f13052185b1334f1a48134501b49134501b4912c501b4b131501a4e130501a5313151185713052185b15254615d1524664461524864481524a654a1524a654a1524e645115151655815254615d15254615d15254665b14e4f654714b4e644814b50644914b51644a14e4f654e14f52655215153665715254665b141565c5f141565c5f13e51534e13c50504d13651514d13652525213a555757140555b5e141565c5f137565163129513f6712d5536651244a396712d553665129513f67134544666137565163137565163',
    mage: '12f5c2b3912f5c2b3912f5c2b391305c2c391305c2c391305c2c391305c2c3912f5c2b392305c2a391305c2a391305c2b381315c2b391325c2c391315c2b391315c2b391305c2a392395c34381395c34381395c34381395c34381395c34381395c34381395c34381395c3438234572e36134572e36134572e36134572e36134572e36134572e36134572e36134572e36255505a33155505a33155505a33155505a3315451593415451593415451593415451593424f5c593614f5c593614f5c593614f5c593614f5c593614f5c593614f5c593614f5c593624d5c533814d5c533814d5c533814d5c533814d5c533814d5c533814d5c533814d5c53382565c5d391565c5d391565c5c381555c5c391545c5b391555c5c391555c5c391565c5d39232572e3413455303213a56373313f593c3613f5a3c3713b573734135543131132532e3022e5a283712c58263512d57273412f5929361315a2b37132582d34133572e33132582c35234592f341345a2f35134582f34133562e32133582e34132592d34134582f34134572f33233522c31135562f351385832361395933371375b313a1365430321324e2c2d1324d2c2c2504b552e1524b572e1544d59301554e5a311554e5a311534a582d15147562a14f48542b250575b3114e5b583514b5d563614a5e553714c60563a14d595732151535b2d151525c2c2525958341525a5835152585834153565932153585934154595a341525858341525758332585a5f3715a586135159576034157595e361555a5c37154585a34153575933154585b3522f5c2b3912c59283612a57263412a5626336305c2a3982f5d29391395c3438934572e36139573235631542b33132542c33155505a3344f43542645d57623a14f5c593614a5c5535652595c33151595b3314d5c53389565c5d398575d5e3912f5c2b3913e5b3a3813e5b3b3813e5b3a3713e5b3a3713e5b3a381385b35381335c2f3812f5c2b391305c2b391305c2b3913b59353613a59353613a59353613a5935361385a32371335b2e381305c2b391395c34381395c34381395c34381395c34381365d31391355e303a1355e303a1375d32391395c3438134572e36134572e361355f2f3e238563235136563035134572e36134572e36134572e36155505a33155505a3314e4f533214b4f503214a4d4f3014a4d4f3014c4e5131155505a33155505a3314f5c59361425a4c3413d5b473413f5b493513f5b4a3413f5b4a351465b503514f5c5a3614f5c593614d5c533824a5b50371485a4e361485a4e361485a4e3614a5b503714c5c523814d5c53381565c5d391565c5d391495950351485a4e36148594f36148594e3614b5952361525b59381565c5d39~21.2f5c2b3912f5c2b3912f5c2b3912f5c2b3952f5c2b391305c2a391305c2a395305c2a391305c2a391305c2a391395c34381395c34381395c34386395c3438134572e36234572e36134572e36655505a33155505a33755515a3414f5c593624f5c593614f5c593664d5c533814d5c533814d5c533864d5c53381565c5d391565c5d395565c5d391565c5d391565c5d39132572e341345330305275c2338132562e33132572e3412e5a2837135572f3472e5a2837134592f3422560203b52963243f134592f34133522c31136542f331385732365354f2e2e133522d311504b552e64c4c512f24f4a542d150575b3114d59583314b5c553654e54592e150575b311525958341545a5a351636769426585d5e391585a5f371515758347585a5f37',
}
const AWK_SRC = { knight: '1c72ded8+9e3a103a', ranger: 'e30f6c10', blader: 'e1b86386', mage: '13a3e5ed' } // 產生 AWK_WP 時的素材版本（圖頁 PNG 的雜湊，由 tools/weapon-anchor.mjs --write 寫入）；不一致 = 角色圖換過，不畫武器光
const AWK_W = {}
const AWK_ROWS = { knight: [0, 1, 3], ranger: [0, 1, 3], blader: [0, 1, 3], mage: [0, 1, 2, 3, 5, 6] } // 有量測資料的動作列（ROW / 8）
function awkW(key) { // 解碼並補洞：每格 4 個 Int16（沒有 = -1）
    if (AWK_W[key] !== undefined) return AWK_W[key]
    const s = AWK_WP[key], a = ATL[key]; if (!s || !a) return (AWK_W[key] = null)
    if (AWK_SRC[key] && PAGES[a.g] && PAGES[a.g].map(p => p[1].split('.').slice(-2, -1)[0]).join('+') !== AWK_SRC[key]) return (AWK_W[key] = null) // 素材換過、定位資料沒重新產生：寧可不畫，也不要畫歪
    const n = a.cols * 56, w = new Int16Array(n * 4).fill(-1); let i = 0, idx = -1
    while (i < s.length) {
        let d; if (s[i] === '~') { const j = s.indexOf('.', i); d = parseInt(s.slice(i + 1, j), 36); i = j + 1 } else d = parseInt(s[i++], 36)
        idx += d; for (let k = 0; k < 4; k++, i += 2) if (idx < n) w[idx * 4 + k] = parseInt(s.slice(i, i + 2), 16)
    }
    const has = (j) => w[j * 4] >= 0
    for (const r8 of AWK_ROWS[key]) for (let dir = 0; dir < 8; dir++) {
        const row = r8 * 8 + dir, b = row * a.cols, nf = a.cols, src = []
        for (let f = 0; f < nf; f++) if (has(b + f)) src.push(f)
        if (!src.length && r8 !== 2 && r8 < 5 && has(dir * a.cols)) src.push(-1) // 整列沒量到：用待機第一格
        if (!src.length) continue
        for (let f = 0; f < nf; f++) {
            if (has(b + f)) continue
            let best = src[0], bd = 99; for (const g of src) { const dd = g < 0 ? 50 : Math.min(Math.abs(g - f), nf - Math.abs(g - f)); if (dd < bd) { bd = dd; best = g } }
            const from = best < 0 ? dir * a.cols : b + best; for (let k = 0; k < 4; k++) w[(b + f) * 4 + k] = w[from * 4 + k]
        }
    }
    return (AWK_W[key] = w)
}
const AWE = [] // 村莊夜裡要補畫的武器光（天色之後）
// 武器本體發光：把這一格角色圖畫到暫存畫布，只留下武器線段附近（膠囊形）的像素，整片染成光色，再用加法疊回角色身上（握柄 15% 以內不染，避免染到手）
function awTint(key, idx, ox, oy, s, sg, c, al, k) {
    const a = ATL[key]; if (!a || al <= 0.01) return
    const f = a.f, j = idx * 7, p = f[j]; if (p === undefined || p < 0) return
    const im = PG[a.g] && PG[a.g][p]; if (!im) return
    const L = Math.hypot(sg[2] - sg[0], sg[3] - sg[1]) || 1, ux = (sg[2] - sg[0]) / L, uy = (sg[3] - sg[1]) / L
    tctx.save(); tctx.globalCompositeOperation = 'source-over'; tctx.globalAlpha = 1; tctx.clearRect(0, 0, a.cw, a.ch)
    tctx.drawImage(im, f[j + 1], f[j + 2], f[j + 3], f[j + 4], f[j + 5], f[j + 6], f[j + 3], f[j + 4])
    tctx.globalCompositeOperation = 'destination-in'; tctx.lineCap = 'round'; tctx.strokeStyle = '#fff'; tctx.lineWidth = k >= 3 ? 7 : 6
    tctx.beginPath(); tctx.moveTo(sg[0] + ux * L * 0.15, sg[1] + uy * L * 0.15); tctx.lineTo(sg[2] + ux * 2, sg[3] + uy * 2); tctx.stroke()
    tctx.globalCompositeOperation = 'source-atop'; tctx.fillStyle = 'rgb(' + c + ')'; tctx.fillRect(0, 0, a.cw, a.ch); tctx.restore()
    const ga = ctx.globalAlpha; ctx.globalAlpha = ga * Math.min(1, al); ctx.drawImage(TMP, 0, 0, a.cw, a.ch, ox, oy, a.cw * s, a.ch * s); ctx.globalAlpha = ga
}
const awTier = (lv) => lv >= 15 ? 3 : lv >= 12 ? 2 : 1
// 畫武器光。st：這個角色的狀態（淡入淡出、粒子），key／idx：圖集與格子（沒有資料就給 null），ox,oy：圖格左上角，s：縮放
// mode：0 = 自己（戰鬥）、1 = 自己（村莊）、2 = 別人（村莊，簡化）
function awWpn(st, key, idx, ox, oy, s, lv, q, cls, t, mode) {
    const w = key ? awkW(key) : null, j = idx * 4, k = awTier(lv)
    const now = t, dt = Math.min(0.1, Math.max(0, now - (st.awT || now))); st.awT = now
    const cur = !!(w && idx >= 0 && w[j] >= 0)
    if (cur) { st.awS = [w[j], w[j + 1], w[j + 2], w[j + 3]]; st.awF = Math.min(1, (st.awF || 0) + dt * 6) }
    else st.awF = Math.max(0, (st.awF || 0) - dt * 7)
    const f = st.awF || 0, sg = st.awS; if (!sg || f <= 0.01) { if (st.awP) st.awP.length = 0; return }
    const hx = ox + sg[0] * s, hy = oy + sg[1] * s, tx = ox + sg[2] * s, ty = oy + sg[3] * s, L = Math.hypot(tx - hx, ty - hy) || 1, ux = (tx - hx) / L, uy = (ty - hy) / L
    const c = k >= 3 ? AW_EL[cls] || AW_COL[q] || AW_COL[0] : AW_COL[q] || AW_COL[0], A = f * (mode === 1 ? 0.62 : mode === 2 ? 0.5 : 1) * (k === 1 ? 0.6 : k === 2 ? 0.85 : 1)
    const sx = hx + ux * L * 0.12, sy = hy + uy * L * 0.12, ex = tx + ux * 1.5, ey = ty + uy * 1.5
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'
    const line = (x0, y0, x1, y1, lw, col) => { ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke() }
    const br = k >= 3 ? 0.9 + 0.1 * Math.sin(t * 3.1) : 1 // +15 的光有很慢的脈動
    if (cur && (mode !== 2 || AWV.nt++ < AW_TINT_MAX)) awTint(key, idx, ox, oy, s, sg, c, f * (mode === 1 ? 0.62 : mode === 2 ? 0.5 : 1) * (k === 1 ? 0.4 : k === 2 ? 0.65 : 0.92) * br, k) // 武器本體發光：只把武器的像素染上光色疊上去
    if (k >= 3) line(sx, sy, ex, ey, 16 * s, `rgba(${c},${0.1 * A * br})`) // +15：再外一圈淡光，遠看就是一把發光的神兵
    line(sx, sy, ex, ey, (k === 1 ? 5 : k === 2 ? 8 : 11) * s, `rgba(${c},${(k === 1 ? 0.16 : 0.22) * A * br})`) // 外層光暈：貼著武器
    line(sx, sy, ex, ey, (k === 1 ? 2.6 : k === 2 ? 3.6 : 5) * s, `rgba(${c},${(k === 1 ? 0.3 : 0.42) * A * br})`)
    line(hx + ux * L * 0.3, hy + uy * L * 0.3, tx, ty, (k >= 3 ? 1.5 : 1.1) * s, `rgba(255,255,255,${(k === 1 ? 0.25 : k === 2 ? 0.42 : 0.55) * A})`) // 刃上的亮線
    if (mode !== 2) {
        // 低頻流光：一小段亮光沿武器從握柄流向尖端（+10 每 2.6 秒一次、+12 每 1.8 秒、+15 每 1.3 秒）
        const per = k === 1 ? 2.6 : k === 2 ? 1.8 : 1.3, u = ((t + (st.awO || 0)) % per) / per * 1.7 - 0.25
        if (u > 0 && u < 1.05) {
            const u0 = Math.max(0.1, u - 0.18), u1 = Math.min(1, u + 0.06), aa = Math.sin(Math.min(1, u) * Math.PI) * A
            line(hx + ux * L * u0, hy + uy * L * u0, hx + ux * L * u1, hy + uy * L * u1, (k >= 3 ? 3.2 : 2.4) * s, `rgba(255,255,255,${0.5 * aa})`)
            line(hx + ux * L * u0, hy + uy * L * u0, hx + ux * L * u1, hy + uy * L * u1, (k >= 3 ? 7 : 5) * s, `rgba(${c},${0.3 * aa})`)
        }
        if (k >= 2) { // 符文：三個小菱形沿刃緩緩流動
            const nx = -uy, ny = ux; ctx.fillStyle = `rgba(${c},${0.75 * A})`
            for (let i = 0; i < 3; i++) {
                const v = 0.25 + ((i / 3 + t * 0.18) % 1) * 0.72, sd = (i & 1 ? 1 : -1) * 2.2 * s, px = hx + ux * L * v + nx * sd, py = hy + uy * L * v + ny * sd, r = 1.5 * s * (0.7 + 0.3 * Math.sin(t * 2 + i * 2))
                ctx.beginPath(); ctx.moveTo(px, py - r * 1.4); ctx.lineTo(px + r, py); ctx.lineTo(px, py + r * 1.4); ctx.lineTo(px - r, py); ctx.fill()
            }
        }
    }
    // 尖端的星芒（+12 小、+15 大）
    if (k >= 2) {
        const r = (k >= 3 ? 5.5 : 3) * s * (0.8 + 0.2 * Math.sin(t * 2.3)), a2 = (k >= 3 ? 0.7 : 0.45) * A
        line(tx - r, ty, tx + r, ty, 1.2 * s, `rgba(255,255,255,${a2})`); line(tx, ty - r, tx, ty + r, 1.2 * s, `rgba(255,255,255,${a2})`)
        ctx.fillStyle = `rgba(${c},${0.35 * A})`; ctx.beginPath(); ctx.arc(tx, ty, r * 0.7, 0, TAU); ctx.fill()
    }
    // +15 神兵：職業能量與逸散粒子（別人不畫）
    if (k >= 3 && mode !== 2) {
        if (cls === 'swordsman') { // 冥焰：刃上竄起的小火舌
            ctx.fillStyle = `rgba(${c},${0.42 * A})`
            for (let i = 0; i < 4; i++) {
                const v = 0.3 + ((i * 0.23 + t * 0.9) % 1) * 0.7, px = hx + ux * L * v, py = hy + uy * L * v, h = (4 + 3 * Math.sin(t * 9 + i * 1.7)) * s
                ctx.beginPath(); ctx.moveTo(px - 1.6 * s, py); ctx.quadraticCurveTo(px + Math.sin(t * 7 + i) * 2 * s, py - h * 0.6, px + Math.sin(t * 5 + i) * 1.5 * s, py - h); ctx.quadraticCurveTo(px + 0.5 * s, py - h * 0.4, px + 1.6 * s, py); ctx.fill()
            }
        } else if (cls === 'mage' || cls === 'archer') { // 秘雷／雷芒：每 0.45 秒一道沿武器的細電弧，亮 0.12 秒
            const ph = (t + (st.awO || 0)) % 0.45
            if (ph < 0.12) {
                const nx = -uy, ny = ux, sd = Math.floor((t + (st.awO || 0)) / 0.45) * 7.3; ctx.strokeStyle = `rgba(255,255,255,${0.7 * A})`; ctx.lineWidth = 1 * s; ctx.beginPath()
                for (let i = 0; i <= 6; i++) { const v = 0.1 + i / 6 * 0.95, o = i === 0 || i === 6 ? 0 : Math.sin(sd + i * 2.7) * 3.5 * s; const px = hx + ux * L * v + nx * o, py = hy + uy * L * v + ny * o; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py) }
                ctx.stroke()
            }
        } else { // 金光：刃上閃爍的光點
            ctx.fillStyle = `rgba(255,248,220,${0.8 * A})`
            for (let i = 0; i < 3; i++) { const ph = (t * 1.6 + i * 0.37) % 1; if (ph > 0.35) continue; const v = 0.3 + ((i * 0.31 + Math.floor(t * 1.6 + i * 0.37) * 0.17) % 1) * 0.7, r = (1 - ph / 0.35) * 1.8 * s; ctx.fillRect(hx + ux * L * v - r, hy + uy * L * v - r, r * 2, r * 2) }
        }
        // 逸散粒子：從武器上隨機一點飄出、往上散開（自己戰鬥每秒約 14 顆、村莊約 4 顆；最多 16 顆）
        const P = st.awP || (st.awP = []), rate = mode === 1 ? 4 : QL.lite ? 7 : 14
        st.awE = (st.awE || 0) + dt * rate
        while (st.awE >= 1) { st.awE -= 1; if (P.length >= 16) break; const v = 0.2 + Math.random() * 0.8, side = Math.random() < 0.5 ? -1 : 1; P.push({ x: hx + ux * L * v, y: hy + uy * L * v, vx: -uy * side * (6 + Math.random() * 10), vy: -14 - Math.random() * 14 + ux * side * 4, t: 0, life: 0.6 + Math.random() * 0.5 }) }
        for (let i = P.length - 1; i >= 0; i--) {
            const o = P[i]; o.t += dt; if (o.t >= o.life) { P.splice(i, 1); continue }
            o.x += o.vx * dt; o.y += o.vy * dt; const a = (1 - o.t / o.life) * A, r = 1.4 * s
            ctx.fillStyle = `rgba(${c},${0.8 * a})`; ctx.fillRect(o.x - r, o.y - r, r * 2, r * 2)
        }
    } else if (st.awP) st.awP.length = 0
    ctx.restore()
    if (mode === 1 || mode === 2) AWE.push({ hx, hy, tx, ty, lv, q, cls, f: A })
}
function awEmit() { // 村莊夜裡：天色之後再補一層武器光（加法疊色），武器光不被夜色壓暗
    if (DN.n > 0.05) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'
        for (const e of AWE) {
            const k = awTier(e.lv), c = k >= 3 ? AW_EL[e.cls] || AW_COL[e.q] : AW_COL[e.q] || AW_COL[0]
            ctx.strokeStyle = `rgba(${c},${0.22 * e.f * DN.n})`; ctx.lineWidth = k >= 3 ? 7 : 5; ctx.beginPath(); ctx.moveTo(e.hx, e.hy); ctx.lineTo(e.tx, e.ty); ctx.stroke()
        }
        ctx.restore()
    }
    AWE.length = 0
}
// 攻擊瞬間的爆發（只有自己、只在戰鬥）：+10 短拖尾；+12 較明顯的拖尾 ＋ 命中小火花；+15 大型斬擊殘影／劍氣（近戰）、法杖光爆（法師）、雷芒箭痕（弓手）
//   純視覺、不影響判定；最多同時 24 個，精簡特效時減半
function awAtkFx(tgt, ang) {
    const D = G.awD, p = G.p; if (!D || p.dead) return
    const k = awTier(D.lv), X = G.awX || (G.awX = []), cap = QL.lite ? 12 : 24
    if (X.length >= cap) X.splice(0, X.length - cap + 3)
    X.push({ k, a: ang, t0: G.t, life: k === 1 ? 0.16 : k === 2 ? 0.22 : 0.34, c: k >= 3 ? AW_EL[G.cls] || AW_COL[D.q] : AW_COL[D.q] || AW_COL[0], cls: G.cls })
    if (k >= 2 && tgt && tgt.hp !== undefined) X.push({ spark: 1, x: tgt.x, y: tgt.y - 14, k, t0: G.t + 0.04, life: 0.24, c: X[X.length - 1].c, sd: Math.random() * 9 })
}
function awAtkDraw(p) {
    const X = G.awX; if (!X || !X.length) return
    ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'
    for (let i = X.length - 1; i >= 0; i--) {
        const e = X[i], age = G.t - e.t0; if (age < 0) continue; if (age >= e.life) { X.splice(i, 1); continue }
        const u = age / e.life, fade = 1 - u
        if (e.spark) { // 命中火花：5～7 道短光芒向外射
            const n = e.k >= 3 ? 7 : 5; ctx.strokeStyle = `rgba(${e.c},${0.85 * fade})`; ctx.lineWidth = 1.4; ctx.beginPath()
            for (let j = 0; j < n; j++) { const a = e.sd + j / n * TAU, r0 = 3 + u * 10, r1 = r0 + 5 * fade + 2; ctx.moveTo(e.x + Math.cos(a) * r0, e.y + Math.sin(a) * r0); ctx.lineTo(e.x + Math.cos(a) * r1, e.y + Math.sin(a) * r1) }
            ctx.stroke(); continue
        }
        const cx = p.x, cy = p.y - 24, a = e.a, k = e.k
        if (e.cls === 'mage') { // 法杖光爆：寶珠位置附近的光環
            const R = (k === 1 ? 14 : k === 2 ? 22 : 36) * (0.4 + u), ox = cx + Math.cos(a) * 14, oy = cy - 18 + Math.sin(a) * 8
            ctx.strokeStyle = `rgba(${e.c},${0.75 * fade})`; ctx.lineWidth = k >= 3 ? 4 : k === 2 ? 3 : 2; ctx.beginPath(); ctx.arc(ox, oy, R, 0, TAU); ctx.stroke()
            if (k >= 3) { ctx.strokeStyle = `rgba(255,255,255,${0.7 * fade})`; ctx.lineWidth = 1.2; ctx.beginPath(); for (let j = 0; j < 6; j++) { const b = a + j / 6 * TAU + u; ctx.moveTo(ox + Math.cos(b) * R * 0.5, oy + Math.sin(b) * R * 0.5); ctx.lineTo(ox + Math.cos(b) * R * 1.25, oy + Math.sin(b) * R * 1.25) } ctx.stroke() }
            continue
        }
        if (e.cls === 'archer') { // 雷芒箭痕：沿出手方向的一道光痕（+15 兩道並行）
            const len = (k === 1 ? 50 : k === 2 ? 84 : 140) * (0.5 + u * 0.8), x0 = cx + Math.cos(a) * 10, y0 = cy + Math.sin(a) * 10
            const lw = k === 1 ? 2.5 : k === 2 ? 4 : 5
            for (const o of k >= 3 ? [-3, 3] : [0]) { const nx = -Math.sin(a) * o, ny = Math.cos(a) * o; ctx.strokeStyle = `rgba(${e.c},${0.75 * fade})`; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x0 + nx, y0 + ny); ctx.lineTo(x0 + nx + Math.cos(a) * len, y0 + ny + Math.sin(a) * len); ctx.stroke() }
            ctx.strokeStyle = `rgba(255,255,255,${0.6 * fade})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + Math.cos(a) * len, y0 + Math.sin(a) * len); ctx.stroke()
            continue
        }
        // 近戰（騎士、武士）：刀光弧。+10 窄短；+12 較寬；+15 大弧 ＋ 兩層殘影 ＋ 向外飛的劍氣
        const R = k === 1 ? 58 : k === 2 ? 66 : 78, half = (k === 1 ? 0.55 : k === 2 ? 0.85 : 1.25) * (0.6 + u * 0.4), sweep = a - half + u * half * 2
        const arc = (r, lw, al, a0, a1) => { ctx.strokeStyle = al; ctx.lineWidth = lw; ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke() }
        arc(R, k === 1 ? 4 : k === 2 ? 6 : 9, `rgba(${e.c},${(k === 1 ? 0.5 : 0.7) * fade})`, a - half, sweep)
        arc(R, k >= 3 ? 2.2 : 1.6, `rgba(255,255,255,${0.85 * fade})`, Math.max(a - half, sweep - 0.6), sweep)
        if (k >= 3) {
            arc(R - 12, 5, `rgba(${e.c},${0.4 * fade})`, a - half * 0.9, sweep - 0.12)
            arc(R + 11, 4, `rgba(${e.c},${0.3 * fade})`, a - half * 0.8, sweep - 0.24)
            const d = 40 + u * 150, qx = cx + Math.cos(a) * d, qy = cy + Math.sin(a) * d // 劍氣：一道向外飛的新月
            ctx.strokeStyle = `rgba(${e.c},${0.6 * fade})`; ctx.lineWidth = 7; ctx.beginPath(); ctx.arc(qx - Math.cos(a) * 20, qy - Math.sin(a) * 20, 28, a - 0.95, a + 0.95); ctx.stroke()
            ctx.strokeStyle = `rgba(255,255,255,${0.6 * fade})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(qx - Math.cos(a) * 20, qy - Math.sin(a) * 20, 28, a - 0.75, a + 0.75); ctx.stroke()
        }
    }
    ctx.restore()
}
// 村莊：自己的光效用本機計算（換裝立即反映）；別人的光效要通過伺服器的展示憑證核對（和魂魄同一套：只核對畫面內的人、結果快取）
const AWV = { ok: new Map(), q: new Map(), busy: false, t: 0, back: 0, own: null, ownT: 0, nt: 0 }
const AW_TINT_MAX = 12 // 村莊同一畫面最多幾個別人做武器像素染色（最貴的一步）；其餘的人仍有武器光暈與亮線
function awMine() { // 自己目前的光效（每 0.5 秒重算一次）
    const now = performance.now(); if (now - AWV.ownT > 500) { AWV.ownT = now; AWV.own = awOn() ? awCalc(clsOf(save.cls)).disp : null }
    return AWV.own
}
function awSeen(o, code, tok) {
    const key = code && tok ? o.name + '|' + code + '|' + tok : ''
    if (o.awK !== key) { o.awK = key; o.awC = code; o.awV = key ? AWV.ok.get(key) : false }
}
function awOkOf(o) {
    if (!o.awK) return 0
    if (o.awV === undefined) { const v = AWV.ok.get(o.awK); if (v !== undefined) o.awV = v; else { if (AWV.q.size < 40) AWV.q.set(o.awK, o); return 0 } }
    return o.awV ? o.awC : 0
}
async function awShowFlush() {
    const now = performance.now(); if (AWV.busy || !AWV.q.size || now - AWV.t < 1500 || now < AWV.back || !OLA) return
    const list = [...AWV.q.keys()].slice(0, 40); AWV.q.clear(); AWV.busy = true; AWV.t = now
    let r = null; try { r = await OLA.rpc('awk_show_ok', { p_q: list.map((k) => k.split('|')) }) } catch (e) { AWV.back = performance.now() + (noFn(e) ? 1e12 : 30000) }
    AWV.busy = false; if (!Array.isArray(r)) return
    if (AWV.ok.size > 400) AWV.ok.clear()
    list.forEach((k, i) => AWV.ok.set(k, r[i] === true))
    for (const o of NET.others.values()) if (o.awK && o.awV === undefined && AWV.ok.has(o.awK)) o.awV = AWV.ok.get(o.awK)
}
// 村莊每一幀：角色畫完之後疊上武器光（o 是玩家自己或別人；spr／walk 和 drawHero 用的一樣）
function awTownDraw(o, fast, spr, walk) {
    let d = null
    if (o.k === 0) d = awMine()
    else if (!fast) { const c = awOkOf(o); if (c) d = { lv: Math.floor(c / 10), q: c % 10 } }
    if (!d) { o.awF = 0; return }
    const sd = SPR[spr]; if (!sd) return
    const act = walk ? 'walk' : 'idle', n = nfOf(spr, act), fr = Math.floor(o.at * (walk ? 10 * n / 6 : n * 1.25)) % n, ok = AWK_WP[spr] && !sd.split && ATL[spr]
    if (o.awO === undefined) o.awO = Math.random() * 3 // 每個人的流光節奏錯開
    awWpn(o, ok ? spr : null, ok ? sprIdx(spr, act, o.dir, fr) : -1, o.x - sd.ax * sd.s, o.y - sd.ay * sd.s, sd.s, d.lv, d.q, o.k === 0 ? clsOf(save.cls) : clsAt(o.cls), performance.now() / 1000, o.k === 0 ? 1 : 2)
}
function drawPlayer(p) {
    drawBuffFx(p)
    const tf = G.tf && !p.dead ? G.tf : null; if (tf) tfAura(p, tf); else if (G.nf && !G.tf && !p.dead) soulFollow(p, G.nf) // 入體的魂魄：半透明靈體飄在身邊（畫在角色後面）；傳奇變身期間隱藏
    // 變身中（素材載好之後）換成變身的角色圖集；騎士專用的整套技能動畫只配騎士本來的圖集，其他造型（王族、變身）改播一般攻擊動作
    const spr = G.tf && atlOk(G.tf.spr) ? G.tf.spr : G.spr || G.C.spr, kn = G.cls === 'knight', rk = kn && spr !== 'knight', seq = (act, k) => { const n = nfOf(spr, act); return Math.min(n - 1, Math.floor(k * n)) }
    const gold = kn && p.gold > 0 && !p.dead ? 0.42 + Math.sin(G.t * 9) * 0.1 : 0
    let act = '', dir = p.dir, fr = 0, ks = null, kc = 0, kr = 0
    if (p.dead) { act = 'death'; fr = seq(act, p.dead / 0.9) }
    else if (rk && G.ovT > 0) { act = 'attack'; dir = Math.floor(G.t * 16) & 7; fr = Math.floor(G.t * 20) % nfOf(spr, act) } // 王族造型沒有騎士的技能圖：迴旋斬改成邊轉邊揮劍
    else if (kn && G.ovT > 0) { // 迴旋斬：起手 7 幀 → 旋轉循環（第 7–28 幀）→ 收招 5 幀
        const el = (G.spinDur || SPIN_DUR) - G.ovT, i = el < 0.3 ? Math.floor(el / 0.3 * 7) : G.ovT < 0.25 ? 30 + Math.min(4, Math.floor((0.25 - G.ovT) / 0.25 * 5)) : 7 + Math.floor((el - 0.3) * 22) % 22
        ks = KSK.spin; kc = clamp(i, 0, 34) % 7; kr = (clamp(i, 0, 34) / 7) | 0
    }
    else if (p.dashT > 0) { act = 'roll'; fr = seq(act, 1 - p.dashT / 0.3) }
    else if (rk && p.skT > 0 && KSK[p.sk] && KSK[p.sk].dur) { act = 'attack'; dir = p.skDir & 7; fr = seq(act, 1 - p.skT / KSK[p.sk].dur) }
    else if (kn && p.skT > 0 && KSK[p.sk] && KSK[p.sk].dur) { ks = KSK[p.sk]; kc = clamp(Math.floor((1 - p.skT / ks.dur) * ks.n), 0, ks.n - 1); kr = p.skDir & 7 }
    else if (p.atkT > 0) { act = p.moving && nfOf(spr, 'runatk') ? 'runatk' : 'attack'; dir = p.atkDir; fr = seq(act, 1 - p.atkT / 0.3) } // 移動中出手播跑步攻擊、靜止播站立攻擊（觀戰端也用 p.moving）；中途停步或起跑換成另一組的同一進度
    const ivT = Math.max(p.inv, p.god || 0); if (ivT > 0 && !p.dead && !p.shield && Math.floor(ivT * 20) % 2) ctx.globalAlpha = 0.45
    if (tf && tf.t <= 10 && Math.floor(tf.t * 6) % 2) ctx.globalAlpha = Math.min(ctx.globalAlpha, 0.7) // 最後 10 秒：變身外觀開始閃動
    if (G.cls === 'swordsman' && G.ovT > 0 && !p.dead) ctx.globalAlpha = 0.35 + 0.3 * Math.abs(Math.sin(G.t * 40)) // 千刃亂舞：本體化為殘影
    if (ks) { heroCell(ks.img, kr * ATL[ks.img].cols + kc, p.x - ks.ax, p.y - ks.ay, gold) }
    else {
        if (!act) { act = p.moving ? 'walk' : 'idle'; const n = nfOf(spr, act); fr = Math.floor(p.at * (p.moving ? 10 * n / 6 : n * 1.25)) % n }
        const d = SPR[spr], sc = d.s; heroCell(d.split ? spr + '_' + act : spr, sprIdx(spr, act, dir, fr), p.x - d.ax * sc, p.y - d.ay * sc, gold, sc) // d.s：職業之間的人物比例（目前四職業都是 1）
        if (G.awD && !p.dead) awWpn(p, AWK_WP[spr] && !d.split ? spr : null, act === 'idle' || act === 'walk' || act === 'hurt' || (spr === 'mage' && act !== 'death') ? sprIdx(spr, act, dir, fr) : -1, p.x - d.ax * sc, p.y - d.ay * sc, sc, G.awD.lv, G.awD.q, G.cls, G.t, 0) // 高階強化覺醒：附著在武器上的光
    }
    if (G.awD && !p.dead && ks) awWpn(p, null, -1, 0, 0, 1, G.awD.lv, G.awD.q, G.cls, G.t, 0) // 技能動畫：武器光淡出
    ctx.globalAlpha = 1
    const bz = bodyZ() // v1.11.1：變身後（死亡騎士）附著特效跟著造型放大、往上移，包住整個角色
    if (p.bub > 0 && !p.dead) { ctx.globalAlpha = p.bub < 1 ? 0.3 + 0.55 * Math.abs(Math.sin(G.t * 14)) : 0.9; drawFx('bubble', G.t * 10 % 8, p.x, p.y - 30 * bz, 1.2 * bz); ctx.globalAlpha = 1 }
    if (G.parryN > 0 && !p.dead) { // 見切架式：身邊的一圈刀光
        ctx.strokeStyle = `rgba(143,233,255,${0.55 + Math.sin(G.t * 6) * 0.25})`; ctx.lineWidth = 2
        for (let i = 0; i < G.parryN; i++) { ctx.beginPath(); ctx.ellipse(p.x, p.y - 26 * bz, (26 + i * 6) * bz, (34 + i * 6) * bz, 0, G.t * 3 + i * 2, G.t * 3 + i * 2 + 2.2); ctx.stroke() }
    }
    if (p.shield && !p.dead) { ctx.globalAlpha = 0.7; drawFx('shield', G.t * 12 % 16, p.x, p.y - 6 * bz, 1.45 * bz); ctx.globalAlpha = 1 }
    if (!p.dead) {
        const w = 46, x = p.x - w / 2, y = p.y + 9
        ctx.fillStyle = '#000b'; ctx.fillRect(x - 1, y - 1, w + 2, 7)
        ctx.fillStyle = '#5a0f0f'; ctx.fillRect(x, y, w, 5)
        ctx.fillStyle = p.hp / p.maxHp > 0.3 ? '#e03a2e' : '#ff7a3a'; ctx.fillRect(x, y, w * (p.hp / p.maxHp), 5)
        ctx.fillStyle = '#000b'; ctx.fillRect(x - 1, y + 7, w + 2, 4)
        ctx.fillStyle = p.dashCd > 0 ? '#6a7a8a' : '#8fd0ff'; ctx.fillRect(x, y + 8, w * (1 - clamp(p.dashCd / G.C.dashCd, 0, 1)), 2)
        // 魔力過載（法師）／鬥氣（騎士）量表
        const mg = G.cls === 'mage', oc = OV_COL[G.cls] || OV_COL.knight
        ctx.fillStyle = '#000b'; ctx.fillRect(x - 1, y + 11, w + 2, 4)
        ctx.fillStyle = oc[G.ovT > 0 ? 1 : 0]; ctx.fillRect(x, y + 12, w * clamp(G.ovT > 0 ? G.ovT / (ULT[G.cls] ? G.ovMax || 5 : mg ? G.ovDur || 7 : G.spinDur || SPIN_DUR) : G.ovC / G.ovNeed, 0, 1), 2)
    }
}

// ───────────────────────── account（帳號／雲端存檔） ─────────────────────────
// 登入後存檔的正本在雲端（supabase/schema.sql），這台裝置只留快取；每次 persist() 之後幾秒內自動上傳。
// rev 是樂觀鎖：上傳時帶著手上的版本，別的裝置先寫過就會衝突，這時以雲端為準（同一個帳號請不要兩台裝置同時玩）。
const hasProgress = (s) => !!(s && (s.gold > 0 || s.wins > 0 || s.best > 0 || (s.meta && Object.keys(s.meta).length) || (s.dg && Object.keys(s.dg).length) || (s.gift && s.gift.novice) || (Array.isArray(s.bag) && s.bag.some(Boolean))))
const saveSum = (s) => `${cleanText(s.name, 20) || '未命名'}　◉ ${s.gold | 0}　討伐 ×${s.wins | 0}　最佳 ${s.best ? fmtTime(s.best) : '--:--'}`
const ROLE_NAME = { player: '一般玩家', tester: '測試玩家', gm: 'GM' }
const maskMail = (m) => String(m || '').replace(/^(.{2})[^@]*(@.*)$/, '$1***$2')
const putMeta = () => { if (ACCT.user) localStorage.setItem(ACCT_KEY(ACCT.user.id) + '-meta', JSON.stringify({ rev: ACCT.rev, dirty: ACCT.dirty, role: ACCT.role, name: ACCT.name, w: CTX.w || CTX.sid })) } // w：這份標記對應的本機存檔是哪一次載入寫的（見 saveW）
function acctNote(text, ms) {
    // 同一句提示還在畫面上（例如連點兩下「進入遊戲」）：延長那一則，不再疊第二則
    const old = [...document.querySelectorAll('.acctnote')].find((x) => x.textContent === text)
    if (old) { clearTimeout(old._t); old._t = setTimeout(() => old.remove(), ms || 6000); return }
    const t = document.createElement('div'); t.className = 'acctnote'; t.textContent = text
    document.body.appendChild(t); t._t = setTimeout(() => t.remove(), ms || 6000)
    if (state === 'town') chatLine('sys', '', text)
}
// 把 save 的內容整個換成另一份存檔（登入前的暫存 ↔ 帳號、或雲端有更新的版本）
function useSave(key, data) {
    saveKey = key
    for (const k in save) delete save[k]
    Object.assign(save, saveDef(), data || {}); delete save.tester; delete save.migrated
    fixGear(); putSave()
    $('#nameIn').value = save.name; refreshMenu(); applyTester(); newsDot()
    applyVol(); dmApply()
    $('#btnTownMute').classList.toggle('off', save.mute); $('#btnMute').classList.toggle('off', save.mute)
    if (state === 'town') { hideTip(); renderGear(); jobHud(); show('#job', false); show('#exped', false); NET.acc = 9; if (depotOpen()) renderDepot(); if (gshopOpen()) renderGShop() }
}
cloudTouch = () => {
    if (!ACCT.user || saveKey === SAVE_KEY) return
    ACCT.dirty = true; ACCT.seq++; putMeta()
    if (ACCT.ready) { clearTimeout(ACCT.timer); ACCT.timer = setTimeout(cloudPush, 2500) }
    acctUI()
}
async function cloudPush(keepalive) { // keepalive：true = 關頁前的最後一次；字串 = 送出的時機（記在 x-ol-ctx，追查用）
    clearTimeout(ACCT.timer)
    if (!ACCT.ready || !ACCT.dirty || ACCT.banned || !ACCT.user) return
    if (ACCT.busy) { ACCT.again = true; return }
    ACCT.busy = true; ACCT.again = false
    const seq = ACCT.seq, uid = ACCT.user.id
    try {
        const r = await OLA.rpc('save_put', { p_data: save, p_rev: ACCT.rev }, { keepalive: keepalive === true, src: keepalive === true ? 'unload' : typeof keepalive === 'string' ? keepalive : 'auto', seq })
        if (!ACCT.user || ACCT.user.id !== uid) return
        ACCT.err = ''; ACCT.fails = 0
        if (r.ok && r.fixed) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); acctNote('☁ 存檔和伺服器的紀錄不一致，已同步成伺服器上的進度。') }
        else if (r.conflict && r.keep) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); acctNote('☁ 存檔和伺服器的紀錄不一致，已同步成伺服器上的進度。') } // 裝備守恆：少了的裝備放不回去（背包、暫存箱都滿），整份改用雲端 // 伺服器的存檔檢查修正了內容（裝備／金幣只能由伺服器發放）
        else if (r.ok) { ACCT.rev = r.rev; if (ACCT.seq === seq) ACCT.dirty = false }
        else if (r.conflict) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); acctNote('☁ 這個帳號在其他裝置有較新的進度，已同步成最新的進度。') }
        else if (r.banned) { ACCT.banned = true; ACCT.dirty = false }
        else if (r.epoch) { // 伺服器已經換到新的世代（資料重置）：這份是舊資料，不上傳，重新同步
            ACCT.dirty = false; epArchive(ACCT_KEY(uid), save); acctNote('☁ 封測資料已重置，正在載入新版角色…', 6000); setTimeout(() => acctSync(false), 300)
        }
        putMeta()
    } catch (e) { console.warn('cloud save', e); ACCT.err = '離線'; ACCT.fails++ }
    finally {
        ACCT.busy = false
        if (ACCT.user && ACCT.dirty && ACCT.ready) ACCT.timer = setTimeout(cloudPush, ACCT.err ? Math.min(60000, 4000 * 2 ** Math.min(ACCT.fails, 4)) : ACCT.again ? 300 : 2500)
        acctUI()
    }
}
// 登入後（或開頁時已登入）向伺服器要角色與雲端存檔，決定這台裝置要用哪一份。fresh：這次載入剛完成登入。
async function acctSync(fresh) {
    const u = OLA && OLA.user; if (!u || ACCT.syncing) return
    const key = ACCT_KEY(u.id)
    if (ACCT.user && ACCT.user.id === u.id) ACCT.user = u // 同一個帳號但登入資料更新了（剛綁定 Google：不再是訪客）
    if (!ACCT.user || ACCT.user.id !== u.id || saveKey === SAVE_KEY) { const m0 = readJSON(key + '-meta') || {}; const mine = !!m0.w && m0.w === saveW(key); if (mine && saveKey === key) CTX.w = m0.w; Object.assign(ACCT, { user: u, firsts: null, rev: mine ? m0.rev | 0 : 0, dirty: !!m0.dirty && mine, role: m0.role || 'player', name: m0.name || null, banned: false }) }
    ACCT.ready = false; ACCT.syncing = true; ACCT.err = ''; clearTimeout(ACCT.timer); acctUI()
    try {
        const r = await OLA.rpc('account_bootstrap')
        if (!OLA.user || OLA.user.id !== u.id) return
        ACCT.role = r.role || 'player'; ACCT.banned = !!r.banned; ACCT.name = r.name || null; ACCT.ep = (r.epoch | 0) || 1; ACCT.strict = !!r.strict; ACCT.firsts = Array.isArray(r.firsts) ? new Set(r.firsts) : null
        // 等伺服器回應的期間玩家可能又存了檔，所以這裡才讀本機的狀態
        let cache = readJSON(key)
        // 舊世代（重置前）的帳號快取：封存不用
        if (cache && epOf(cache) !== ACCT.ep) { epArchive(key, cache); cache = null; ACCT.dirty = false; ACCT.rev = 0 }
        const stale = epOf(save) !== ACCT.ep // 畫面上的存檔是舊世代的（重置時分頁沒關）
        const m = { rev: ACCT.rev, dirty: ACCT.dirty && !!cache }
        if (!r.data) { // 雲端還沒有存檔：開新角色（非嚴格模式時，這個帳號在這台裝置還沒上傳的快取一併帶上）
            const carry = ACCT.strict ? null : cache && hasProgress(cache) ? cache : null
            useSave(key, Object.assign({}, carry || { mute: save.mute, news: save.news, set: save.set }, { ep: ACCT.ep }))
            const p = await OLA.rpc('save_put', { p_data: save, p_rev: 0 })
            if (p.banned) ACCT.banned = true
            else if (!p.ok) { useSave(key, p.data); ACCT.rev = p.rev } // 剛好另一台裝置先建了存檔
            else { ACCT.rev = p.rev; if (p.data) useSave(key, p.data) }
            ACCT.dirty = false
        } else if (cache && m.dirty && (m.rev | 0) === r.rev) { // 這台裝置有還沒上傳的進度，而且雲端沒被別人動過：繼續用本機的並補上傳
            if (saveKey !== key) useSave(key, cache)
            ACCT.rev = r.rev; ACCT.dirty = true
        } else {
            if (cache && m.dirty) acctNote('☁ 這個帳號在其他裝置有較新的進度，已同步成最新的進度。')
            if (saveKey !== key || m.dirty || stale || (m.rev | 0) !== r.rev) useSave(key, r.data)
            ACCT.rev = r.rev; ACCT.dirty = false
        }
        ACCT.ready = true
        if (ACCT.name && save.name !== ACCT.name) { save.name = ACCT.name; putSave(); ACCT.dirty = true }
        putMeta(); applyTester()
        if (ACCT.dirty) ACCT.timer = setTimeout(() => cloudPush('sync'), 500)
        // 還沒有帳號角色名稱：原本的名字合規就自動沿用，否則進入「建立角色」
        if (!ACCT.name && !ACCT.banned && OLNames.check(save.name).ok) { ACCT.claiming = true; setTimeout(autoClaim, 0) }
    } catch (e) {
        console.warn('account sync', e)
        if (OLA.user) { ACCT.err = '連不上帳號伺服器'; ACCT.timer = setTimeout(() => acctSync(false), 20000) } // 有快取就先玩，連上後補同步
    } finally { ACCT.syncing = false; acctUI(); v101Hud(); if (state === 'town') { mailHud(); mailPoll(true) } }
}
// ── 訪客帳號（v1.0.6）：Supabase 匿名帳號，和 Google 玩家同一套伺服器規則。以下只處理「帳號管理」：綁定 Google、提醒、登出警告、綁定衝突。
// 不可以拿 acctGuest() 去改變任何遊戲規則或權益（AI自我開發/共通開發準則Skill）。
const acctGuest = () => !!(ACCT.user && ACCT.user.anon)
const BINDTIP_KEY = 'oldland-survivors-bindtip'
// 綁定 Google：先把進度存到伺服器，再轉到 Google。回來後 OLA.init() 回報 linked／linkConflict
async function acctLink(b) {
    if (!OLA || !acctGuest()) return
    if (OLA.inApp && !HO_ON) { acctNote('Google 不允許在 LINE／Facebook 等 App 內建的瀏覽器登入。請點右上角選單，改用 Chrome 或 Safari 開啟這個頁面再綁定（訪客進度在同一個瀏覽器才找得到）。', 10000); return }
    if (state !== 'town' && state !== 'menu') { acctNote('請回到城鎮或登入畫面再綁定。'); return }
    if (b) b.disabled = true
    if (ACCT.dirty && ACCT.ready) { await cloudPush(); for (let i = 0; i < 40 && ACCT.busy; i++) await new Promise((r) => setTimeout(r, 100)) }
    if (ACCT.dirty) { if (b) b.disabled = false; acctNote('進度還沒存到伺服器（連線不穩），請稍後再綁定。'); return }
    if (OLA.inApp) { if (b) b.disabled = false; hoOpen(); return } // App 內建瀏覽器不能做 Google 登入：把角色接到手機的瀏覽器再綁定
    localStorage.setItem(BINDTIP_KEY, String(Date.now()))
    OLA.linkGoogle().catch((e) => { if (b) b.disabled = false; acctNote('無法前往綁定：' + e.message) })
}
// ── 訪客跨瀏覽器接續（Beta 驗收中）：LINE 等 App 的內建瀏覽器不能做 Google 登入，所以把訪客的登入交給手機的瀏覽器，在那裡綁定。
// 帳號是同一個，不搬資料。安全設計見 supabase/schema.sql @handoff 與 src/account.js（hoStart／hoClaim）。
// 介面只告訴玩家四件事：為什麼要換瀏覽器、怎麼換、進度會保留、成功了沒；不出現技術名詞。
const HO_ON = true // v1.14.2 起正式站也開放（2026-12-11 使用者授權，真人 LINE 實機驗收通過）
const HO_UI = 'oldland-survivors-ho-ui'
const HO = { timer: 0, claimed: false }
const hoUrl = (code) => location.origin + location.pathname + (code ? '?go=' + code : '')
const hoEl = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
const hoCopy = async (text) => { try { await navigator.clipboard.writeText(text); return true } catch (_) { try { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok } catch (_) { return false } } }
const hoUiGet = () => { try { const o = JSON.parse(sessionStorage.getItem(HO_UI) || 'null'); return o && o.code && o.pin && o.until > Date.now() ? o : null } catch (_) { return null } }
const hoUiSet = (o) => { try { if (o) sessionStorage.setItem(HO_UI, JSON.stringify(o)); else sessionStorage.removeItem(HO_UI) } catch (_) { } }
// 原本的瀏覽器（LINE）：顯示驗證碼與「用瀏覽器開啟」。keep：重新整理後沿用還有效的那一張
async function hoOpen(keep) {
    if (!OLA || !HO_ON) return
    let cur = keep ? hoUiGet() : null
    if (!cur) {
        if (!acctGuest()) return
        let r; try { r = await OLA.hoStart({ name: ACCT.name || save.name || '' }) } catch (e) { r = { ok: false, reason: 'net' } }
        if (!r.ok) {
            if (r.reason === 'moved') return // 已經移到瀏覽器（登入畫面會顯示說明）
            acctNote(r.reason === 'wait' ? '瀏覽器那邊正在接續，請先完成那邊的步驟。' : r.reason === 'busy' ? '嘗試太多次了，請一小時後再試。' : r.reason === 'old' ? '這個瀏覽器太舊，無法使用這個功能。' : '連線不穩，請再試一次。', 7000); return
        }
        cur = { code: r.code, pin: r.pin, until: Date.now() + r.ttl * 1000 }; hoUiSet(cur)
    }
    clearInterval(HO.timer); if (setOpen()) closeSet()
    openInfo('綁定 Google', (body) => {
        body.classList.add('hobox')
        hoEl(body, 'div', 'hint hotxt', 'Google 不開放在 LINE 這類 App 裡登入。換到手機的瀏覽器就能綁定，角色與進度完整保留。')
        const pb = hoEl(body, 'div', 'hopin'); hoEl(pb, 'small', '', '驗證碼'); const pd = hoEl(pb, 'b'); for (const ch of cur.pin) hoEl(pd, 'i', '', ch); hoEl(pb, 'small', '', '等一下在瀏覽器輸入')
        const go = hoEl(body, 'button', 'btn big', '用瀏覽器開啟'), cp = hoEl(body, 'button', 'btn', '複製連結')
        const st = hoEl(body, 'div', 'hint host')
        hoEl(body, 'div', 'hint hosafe', '連結與驗證碼只給自己用，不要傳給別人。')
        const url = hoUrl(cur.code)
        const copy = async () => { st.textContent = (await hoCopy(url)) ? '已複製。打開 Safari 或 Chrome，貼到網址列再前往。' : '複製失敗：請點右上角選單，選「以預設瀏覽器開啟」。' }
        go.onclick = () => { if (!OLA.openOutside(url)) copy() }
        cp.onclick = copy
        let busy = false
        const tick = async () => {
            if (!pb.isConnected || $('#info').classList.contains('hidden')) { // 視窗關掉了：還沒被接走就取消
                clearInterval(HO.timer); body.classList.remove('hobox'); document.removeEventListener('visibilitychange', tick); hoUiSet(null)
                try { await OLA.hoCancel() } catch (_) { } return
            }
            const left = Math.max(0, Math.ceil((cur.until - Date.now()) / 1000))
            if (!st.dataset.msg) st.textContent = left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 內有效・只能使用一次` : ''
            if (busy || document.hidden) return
            busy = true
            try {
                const g = await OLA.hoCheck()
                if (g === 'moved') { clearInterval(HO.timer); hoUiSet(null); body.classList.remove('hobox') } // → 登入失效 → acctDrop → hoMovedInfo
                else if (g === 'wait') { st.dataset.msg = '1'; st.textContent = '瀏覽器正在接續…'; go.disabled = cp.disabled = true }
                else if (g === 'dead' || g === 'none') {
                    clearInterval(HO.timer); hoUiSet(null); body.classList.remove('hobox'); go.remove(); cp.remove(); pb.remove(); st.dataset.msg = '1'; st.textContent = '這次沒有完成，角色仍在這裡，沒有任何改變。'
                    const again = hoEl(body, 'button', 'btn big', '再試一次'); again.onclick = () => hoOpen()
                }
            } catch (_) { } finally { busy = false }
        }
        HO.timer = setInterval(tick, 2500); document.addEventListener('visibilitychange', tick); setTimeout(tick, 60) // 第一次要等視窗真的顯示出來（openInfo 先建內容才顯示）
    })
}
// 原本的瀏覽器：角色已經移到手機的瀏覽器
function hoMovedInfo() {
    const m = OLA && OLA.moved; if (!m) return
    openInfo(m.linked ? '已綁定 Google' : '角色已移到瀏覽器', (body) => {
        hoEl(body, 'div', 'hint hotxt', (m.name ? '「' + cleanText(m.name, 14) + '」' : '你的角色') + (m.linked ? '已經綁定 Google，進度都在。' : '現在在手機的瀏覽器裡，進度都在。') + '之後請用 Safari 或 Chrome 開啟遊戲。')
        hoOutsideBtns(body)
    })
}
function hoOutsideBtns(body) {
    const url = hoUrl('')
    if (OLA.inApp) { const go = hoEl(body, 'button', 'btn big', '用瀏覽器開啟'); go.onclick = () => { if (!OLA.openOutside(url)) cp.click() } }
    const st = hoEl(body, 'div', 'hint host')
    const cp = hoEl(body, 'button', 'btn', '複製遊戲連結'); cp.onclick = async () => { st.textContent = (await hoCopy(url)) ? '已複製。打開 Safari 或 Chrome，貼到網址列再前往。' : '請點右上角選單，選「以預設瀏覽器開啟」。' }
}
// App 內建瀏覽器按了「使用 Google 帳號登入」
function hoOutsideInfo() {
    openInfo('用瀏覽器開啟', (body) => { hoEl(body, 'div', 'hint hotxt', 'Google 不開放在 LINE 這類 App 裡登入。用手機的瀏覽器開啟遊戲，就能用 Google 登入。'); hoOutsideBtns(body) })
}
// 新的瀏覽器：打開了接續連結 → 輸入驗證碼
function hoClaimUI(code) {
    if (!OLA || !HO_ON) return
    if (OLA.inApp) { // 連結還是在 App 裡被打開：這裡不能綁定
        if (hoUiGet() && OLA.hoPending) { hoOpen(true); return }
        OLA.dropGo(); openInfo('請用瀏覽器開啟', (body) => {
            hoEl(body, 'div', 'hint hotxt', '這個連結要在手機的瀏覽器（Safari／Chrome）開啟。請回到原本的畫面，再按一次「綁定 Google」。')
        }); return
    }
    openInfo('接續你的角色', (body) => {
        hoEl(body, 'div', 'hint hotxt', '輸入原本（LINE）畫面上的 4 位數驗證碼。')
        const inp = hoEl(body, 'input', 'field hoin'); inp.inputMode = 'numeric'; inp.maxLength = 4; inp.autocomplete = 'off'; inp.placeholder = '• • • •'; inp.setAttribute('enterkeyhint', 'done')
        const tip = hoEl(body, 'div', 'lgTip')
        const cur = ACCT.user && ACCT.ready ? { anon: acctGuest(), name: ACCT.name || save.name || '' } : null, pk = !cur && OLA.parked
        if (cur) hoEl(body, 'div', 'hint howarn', cur.anon
            ? `這個瀏覽器已經有訪客角色${cur.name ? '「' + cleanText(cur.name, 14) + '」' : ''}。接續後它會被收起來，不會刪除；之後可以在登入畫面按「回到訪客進度」切回去。`
            : `這個瀏覽器目前登入的是 Google 角色${cur.name ? '「' + cleanText(cur.name, 14) + '」' : ''}。接續後會換成 LINE 的角色；原本的角色不受影響，之後用 Google 登入就能回來。`)
        else if (pk) hoEl(body, 'div', 'hint howarn', `這個瀏覽器收著一個訪客角色${pk.name ? '「' + cleanText(pk.name, 14) + '」' : ''}，接續後它還在，不會被取代。`)
        const ok = hoEl(body, 'button', 'btn big', '接續角色'); ok.disabled = true
        inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); ok.disabled = inp.value.length !== 4; tip.textContent = ''; tip.className = 'lgTip' }
        inp.onkeydown = (e) => { if (e.key === 'Enter' && !ok.disabled) ok.click() }
        const fail = (msg, dead) => { tip.textContent = msg; tip.className = 'lgTip bad'; ok.disabled = !!dead || inp.value.length !== 4; if (dead) { inp.disabled = true; OLA.dropGo() } }
        ok.onclick = async () => {
            ok.disabled = true; tip.className = 'lgTip'; tip.textContent = '接續中…'
            if (ACCT.user && acctGuest()) { // 這個瀏覽器原本的訪客：先把進度存好、收起來
                if (ACCT.dirty && ACCT.ready) { await cloudPush(); for (let i = 0; i < 40 && ACCT.busy; i++) await new Promise((r) => setTimeout(r, 100)) }
                if (ACCT.dirty) { fail('這個瀏覽器的角色還有進度沒存到伺服器（連線不穩），請稍後再試。'); return }
                OLA.parkGuest({ name: ACCT.name || save.name || '' })
            }
            let r; try { r = await OLA.hoClaim(code, inp.value) } catch (e) { r = { ok: false, reason: 'net' } }
            if (r.ok) { HO.claimed = true; show('#info', false); hoAfterClaim(); return }
            if (r.reason === 'pin') fail(`驗證碼不對，還可以試 ${r.left} 次。`)
            else if (r.reason === 'gone' || r.reason === 'late' || r.reason === 'old') fail('這個連結已經失效（過期或已經用過）。請回到 LINE，再按一次「綁定 Google」。原本的角色沒有任何改變。', true)
            else fail('連線不穩，請再試一次。')
        }
        if (!('ontouchstart' in window)) setTimeout(() => inp.focus(), 50)
    })
}
// 新的瀏覽器：角色接過來了 → 等同步完成，請玩家綁定 Google
function hoAfterClaim() {
    let n = 0; const t = setInterval(() => {
        if (++n > 100) { clearInterval(t); return }
        if (!(ACCT.user && ACCT.ready && state === 'menu' && !ACCT.syncing)) return
        clearInterval(t); if (!acctGuest()) return
        openInfo('角色已接續', (body) => {
            const d = hoEl(body, 'div', 'sitem acctpick'); d.innerHTML = '<div class="txt"></div>'; const tx = d.firstChild; tx.textContent = '✅ ' + (ACCT.name || save.name || '你的角色'); const sm = document.createElement('small'); sm.textContent = saveSum(save); tx.appendChild(sm)
            hoEl(body, 'div', 'hint hotxt', '最後一步：綁定 Google。之後換手機、換瀏覽器，用 Google 登入就能繼續玩。')
            const g = hoEl(body, 'button', 'btn big google'); g.innerHTML = '<b>G</b>綁定 Google'; g.onclick = () => acctLink(g)
            hoEl(body, 'div', 'hint hosafe', '還沒綁定之前，角色只存在這個瀏覽器裡。')
        })
    }, 300)
}
// 溫和的綁定提醒：有進度之後，進城時最多每 7 天跳一次小提示（不擋畫面）
function bindTip() {
    if (!acctGuest() || !ACCT.ready || !hasProgress(save) || !((save.wins | 0) > 0)) return
    const last = +localStorage.getItem(BINDTIP_KEY) || 0; if (Date.now() - last < 7 * 864e5) return
    localStorage.setItem(BINDTIP_KEY, String(Date.now()))
    acctNote('💾 你目前使用訪客帳號，進度保存在伺服器。到「設定」綁定 Google，換手機或清除瀏覽器資料也找得回來。', 9000)
}
// 綁定時這個 Google 帳號已經有自己的遊戲帳號：兩份不合併，讓玩家選
function linkConflict() {
    openInfo('這個 Google 帳號已經有角色', (body) => {
        const add = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; body.appendChild(e); return e }
        add('div', 'hint', '你選的 Google 帳號已經有 OLDLAND 的角色，兩份進度不能合併。訪客帳號的進度沒有任何改變。')
        const d = add('div', 'sitem acctpick'); d.innerHTML = '<div class="txt"></div>'; const t = d.firstChild; t.textContent = '👤 目前的訪客進度'
        const sm = document.createElement('small'); sm.textContent = saveSum(save); t.appendChild(sm)
        const k = document.createElement('button'); k.className = 'btn'; k.textContent = '繼續使用'; k.onclick = () => show('#info', false); d.appendChild(k)
        add('div', 'hint', '想保留訪客進度：改用另一個還沒玩過 OLDLAND 的 Google 帳號綁定。')
        const g = add('button', 'btn', '改用那個 Google 帳號的角色'); g.onclick = () => {
            if (!confirm('改用那個 Google 帳號登入？\n\n訪客帳號會保留在這台裝置，之後可以在登入畫面按「回到訪客進度」切回來；兩份進度都不會被刪除。\n但訪客帳號仍然沒有綁定：清除瀏覽器資料或換裝置就找不回來。')) return
            show('#info', false); acctSwitchGoogle()
        }
    })
}
async function acctSwitchGoogle() {
    if (!OLA) return
    if (OLA.inApp) { acctNote('Google 不允許在 LINE／Facebook 等 App 內建的瀏覽器登入。請點右上角選單，改用 Chrome 或 Safari 開啟這個頁面。', 9000); return }
    if (acctGuest()) {
        if (ACCT.dirty && ACCT.ready) { await cloudPush(); for (let i = 0; i < 40 && ACCT.busy; i++) await new Promise((r) => setTimeout(r, 100)) }
        OLA.parkGuest({ name: ACCT.name || save.name || '' })
    }
    OLA.signIn().catch((e) => acctNote('無法前往登入：' + e.message))
}
// 以訪客身分開始（伺服器匿名帳號；這台裝置有暫放的訪客就回到那個帳號）
async function lgGuest(b) {
    if (!OLA) { acctNote('連不上帳號伺服器，請稍後再試。', 8000); return }
    if (b) b.disabled = true
    LG.boot = true; acctUI()
    try { await OLA.signInGuest() } // → onChange → acctSync
    catch (e) {
        console.warn('guest', e)
        acctNote(e.status === 429 ? '目前從這個網路建立訪客帳號的次數太多，請稍後再試，或使用 Google 帳號登入。' : '連不上伺服器，請確認網路後再試一次。', 9000)
    } finally { LG.boot = false; acctUI() }
}
function acctDrop() { // 登出／登入失效：回到登入畫面
    clearTimeout(ACCT.timer)
    Object.assign(ACCT, { user: null, name: null, claiming: false, role: 'player', banned: false, rev: 0, dirty: false, ready: false, syncing: false, busy: false, err: '' })
    LG.boot = false; LG.draft = null; LG.msg = ''
    if (state === 'watch') watchStop('')
    const mv = HO_ON && OLA && OLA.moved // 角色剛移到手機的瀏覽器（訪客跨瀏覽器接續）：不是登入失效
    if (state !== 'menu') { toMenu(); if (!mv) acctNote('帳號已登出，已返回登入畫面。') }
    else if (!ACCT.leaving && !mv) acctNote('登入已失效，請重新登入。')
    ACCT.leaving = false; show('#info', false)
    if (mv && Date.now() - mv.at < 15000) setTimeout(hoMovedInfo, 250)
    useSave(SAVE_KEY, readJSON(SAVE_KEY)); acctUI()
}
async function acctSignOut() {
    if (state !== 'menu' || !ACCT.user) return
    const uid = ACCT.user.id
    if (ACCT.dirty && ACCT.ready) { $('#lgState').textContent = '正在保存進度…'; await cloudPush(); for (let i = 0; i < 40 && ACCT.busy; i++) await new Promise((r) => setTimeout(r, 100)); if (ACCT.dirty) await cloudPush() }
    if (ACCT.dirty && !confirm('還有進度沒同步到雲端（目前連不上伺服器）。\n現在登出的話，這些進度會留在這台裝置，下次在這裡登入時再補上傳。\n確定要登出嗎？')) { acctUI(); return }
    if (acctGuest() && !confirm('你目前使用訪客帳號（還沒有綁定 Google）。\n\n登出後可以在這台裝置的登入畫面按「回到訪客進度」回來；但如果清除瀏覽器資料或換裝置，就再也找不回這個角色。\n\n建議先到「設定」綁定 Google。確定要登出嗎？')) { acctUI(); return }
    const synced = !ACCT.dirty
    ACCT.leaving = true
    await OLA.signOut({ name: ACCT.name || save.name || '' }) // → onChange → acctDrop（訪客：帳號收起來，不作廢）
    if (synced) { localStorage.removeItem(ACCT_KEY(uid)); localStorage.removeItem(ACCT_KEY(uid) + '-meta'); localStorage.removeItem(ACCT_KEY(uid) + '-w') } // 共用電腦上不留別人的存檔
}
// ───────────────────────── 登入大廳（新版標題畫面） ─────────────────────────
// 帳號測試入口：網址加 ?login 開一次，這台瀏覽器就會改用新的登入大廳（?login=off 關閉）。
// 不需要測試碼：登入本身不給任何權限，Google 登入在測試期間也只有測試名單上的帳號能用。
// 公開前（accountsPublic: false）只有測試模式／?login 的瀏覽器看得到新畫面，其他人仍是舊標題畫面。
const ACCT_PREVIEW_KEY = 'oldland-survivors-acct-preview'
let acctPreview = localStorage.getItem(ACCT_PREVIEW_KEY) === '1'
{
    const q = new URLSearchParams(location.search)
    if (q.has('login')) {
        acctPreview = q.get('login') !== 'off'
        if (acctPreview) localStorage.setItem(ACCT_PREVIEW_KEY, '1'); else localStorage.removeItem(ACCT_PREVIEW_KEY)
        q.delete('login'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''))
    }
}
// phase：choose 選擇登入方式／sync 連線中／error 連不上／banned 停權／create 建立角色／ready 角色卡
const LG = { phase: '', boot: !!(OLA && OLA.user), cls: null, draft: null, msg: '', submit: null, hero: null }
const newLogin = () => !!(window.OL_CONFIG || {}).accountsPublic || devTester || acctPreview || !!ACCT.user || LG.boot
const NAME_WHY = {
    empty: '請輸入角色名稱', space: '名稱不能有空白', charset: '只能使用中文、英文字母與數字', short: '名稱太短：至少 2 個中文字或 4 個英數字',
    long: '名稱太長：最多 7 個中文字或 14 個英數字', digits: '名稱不能只有數字', gm: '名稱不能以 GM 開頭或結尾', reserved: '名稱包含系統保留字',
    bad: '名稱包含不雅或不當的字詞', taken: '這個名稱已經有人使用了，請換一個', named: '這個帳號已經有角色名稱，改名請聯絡 GM', banned: '此帳號已被停權', net: '連不上伺服器，請稍後再試', same: '新名稱和現在的名稱一樣', noitem: '背包裡沒有【更名卷軸】',
    stale: '進度還在同步，請稍等幾秒再試一次', unnamed: '請先建立角色名稱'
}
// ───────────────────────── character creation / class showcase（選角畫面・職業展示廳） ─────────────────────────
// 新玩家第一次進遊戲的建立角色畫面，同時也是職業展示廳：背景就是真正的戰鬥引擎（G.demo = true），
// 點技能列上的招式，角色就在訓練場上實際施放——傷害、範圍、特效都和出征時一樣，不是另外做的動畫。
//   ‧ mode 'create'：輸入角色名稱＋選初始職業（lgPhase() === 'create' 時由登入大廳開啟）
//   ‧ mode 'switch'：既有角色看職業介紹、轉職（登入大廳的角色卡、城鎮的職業公會開啟）
// 公開前只有測試玩家看得到（createOn）；一般玩家仍是登入大廳裡的舊版建立角色面板。
// 弓手／武士是測試中的職業（CLASSES[k].test）：公開前一般玩家在建立角色、職業公會都看不到（classOn）。
// 使用者確認後：把 CREATE_PUBLIC、CLASS_PUBLIC 改成 true，並把 news.js「待公開」的公告放回去。
const CREATE_PUBLIC = true, CLASS_PUBLIC = true
const createOn = () => CREATE_PUBLIC || isTester()
const classOn = (k) => !!CLASSES[k] && (!CLASSES[k].test || CLASS_PUBLIC || isTester())
// 職業介紹：en 英文職稱、role 定位、desc 一段話、st 五項能力（1–5：攻擊、生存、射程、機動、範圍）、diff 上手難度（1–3）、
// pts 三個特色、ult 必殺技（g 圖示字、能量條名稱 gauge）、dash 閃避說明
const CINFO = {
    knight: { en: 'KNIGHT', role: '前線坦克', desc: '身披重甲的聖堂騎士。站在怪群正中央，用大範圍的劍技一次清掉一整圈敵人，再靠金身與保護罩硬吃傷害。', st: [3, 5, 2, 2, 4], diff: 1,
        pts: [['最硬的身板', '生命最高，還有保護罩減傷與金身強化，容錯空間最大'], ['近身大範圍', '斬擊、烈焰、冰封都是繞著自己展開，怪越多打得越痛快'], ['越戰越勇', '擊殺、命中、受傷都會累積鬥氣，適合第一次玩的勇者']],
        ult: { name: '迴旋斬', g: '旋', gauge: '鬥氣', txt: '鬥氣集滿後自動施放：5 秒內持續旋轉斬擊，並把四周的敵人吸到身邊；期間可以自由移動，碰觸傷害 -60%。' },
        dash: '無敵翻滾，穿過怪群脫離包圍。冷卻 2.2 秒。' },
    mage: { en: 'MAGE', role: '遠程法術砲台', desc: '頭戴紫金法帽、手持星晶法杖的奧術師。身體脆弱，但每一道法術都是成片的轟炸；用閃現與護盾保住自己，再把整個畫面炸乾淨。', st: [5, 2, 4, 3, 5], diff: 2,
        pts: [['最強的清場火力', '閃電連鎖、火焰爆破、黑洞，範圍與傷害都是四職之冠'], ['元素控場', '冰刺緩速與凍結、毒霧封路，讓敵人走不到你面前'], ['越升級越強', '每升 1 級傷害 +1.5%，魔力護盾每 12 秒擋下一次傷害']],
        ult: { name: '魔力過載', g: '溢', gauge: '魔力', txt: '擊殺累積魔力，滿溢後自動爆發：震開周圍敵人，7 秒內所有法術冷卻 -40%，並不斷召喚落雷。' },
        dash: '瞬間傳送一段距離，落點引發奧術爆裂。冷卻 2.6 秒。' },
    archer: { en: 'ARCHER', role: '遠程機動射手', desc: '來自邊境森林的遊俠。永遠和敵人保持距離，用貫穿箭把一整排怪物串起來，再把最重的那一箭留給王；翻滾冷卻最短，邊跑邊射就是她的節奏。', st: [4, 2, 5, 5, 3], diff: 2,
        pts: [['獵殺強敵', '狙擊、爆裂箭與箭雨風暴會自動鎖定王與精英，不會被擋路的小怪吸走'], ['風箏專家', '翻滾冷卻只要 1.8 秒，翻滾後 2 秒內射速 +50%'], ['專注與精通', '專注越高暴擊率越高；JOB 每 1 級傷害 +0.6%、攻擊速度 +0.4%']],
        ult: { name: '箭雨風暴', g: '嵐', gauge: '專注', txt: '所有箭術的命中與擊殺都會累積專注（專注越高暴擊率越高，最多 +12%），集滿後自動施放：5 秒內連續速射，三分之一的箭鎖定王與精英；期間暴擊率 +20%，移動速度 +15%。' },
        dash: '無敵翻滾，冷卻只要 1.8 秒；翻滾後 2 秒內長弓射速 +50%。' },
    swordsman: { en: 'SAMURAI', role: '近戰高速連擊', desc: '束起高馬尾、圍著赤紅圍巾的獨行浪人。出手最快、暴擊最高，以瞬步在怪群裡穿梭，拔刀、見切、連斬一氣呵成——以攻代守，刀光越密，他越危險。', st: [5, 3, 1, 5, 3], diff: 3,
        pts: [['出手最快', '疾風劍一次兩刀，天生暴擊率 10%；瞬步後的第一刀是傷害 +80% 的「拔刀」'], ['見切反擊', '「見切」專門架開王的重擊與重傷害，立刻反擊並大量累積劍意，不會被小怪耗掉'], ['抓住破綻', '對虛弱或暈眩中的敵人傷害 +25%；JOB 每 1 級傷害與攻擊速度各 +0.5%']],
        ult: { name: '千刃亂舞', g: '亂', gauge: '劍意', txt: '刀術命中、見切反擊與擊殺都會累積劍意（劍意越高出手越快，最多 +15%），集滿後自動施放：3.5 秒內化為殘影連斬，一半的刀鎖定王與精英，最後以十字斬收招；期間碰觸傷害 -60%、移動速度 +15%。' },
        dash: '無敵突進，並斬擊路徑上的所有敵人；瞬步後的第一刀是「拔刀」。冷卻 1.9 秒。' }
}
const CR_STAT = ['攻擊', '生存', '射程', '機動', '範圍']
// 展示場地：沒有怪潮、沒有地圖物件、不掉東西；怪物由 crTick 依目前示範的招式放進來
const DEMO_DG = { id: 'demo', name: '展示廳', ground: 'demoGround', gs: 0.5, props: [], test: true, wave: () => ({ rate: 0, mix: [['slime', 1]] }), events: [] }
const DEMO_DF = Object.assign({}, GOBLIN_DIFFS[0], { id: 'demo', bg: '#0b0a10', feats: [], tint: null, decal: null, sup: 0, cdrop: 0, elite: 0, rain: 0 })
// 自己不造成傷害的技能：示範時搭配起始武器，才看得出效果
const CR_COMBO = { guard: 1, gold: 1, parry: 1 }
// 單體／直線重擊：多放幾隻血厚的敵人
const CR_HEAVY = { giant: 1, judge: 1, snipe: 1, iai: 1, sever: 1, laser: 1, thrust: 1 }
const CR = { mode: '', guild: false, arm: '', back: 'menu', cls: 'knight', slots: [], slot: 0, max: false, auto: true, autoT: 0, spT: 0, spA: 0, ultT: 0, dashT: 0, homeT: 0, msg: '', busy: false, pics: [], narrow: false }
const crOpenNow = () => state === 'create'

function demoGame(cls) {
    const C = CLASSES[cls]
    G = {
        demo: true, dgi: 0, dg: DEMO_DG, dfi: 0, df: DEMO_DF, hazT: 1e9, mk: [0, 0, 0], eid: 0, cox: 0, coy: 0, dmv: [0, 0, 0],
        cls, C, gear: {}, gfx: {}, gearOn: false, buffs: {}, chestN: 0, loot: [], dmgX: 1, bx: { bolt: 2, orbA: 0, orbT: 0, trail: 0, mag: 20, stop: 30, ward: 10, ss: 12, bone: 2, gbolt: -9, thorn: -9, nova: -99 },
        jn: {}, pool: null, enh: false, stones: 0, ovT: 0, ovC: 0, ovNeed: 1e9, ovN: 0, ovBolt: 0, spinA: 0, fury: 0,
        dashCd: C.dashCd, spinDur: SPIN_DUR, ovDur: 7,
        t: 0, kills: 0, gold: 0, evIdx: 0, spawnAcc: 0, won: false, endless: false, eliteT: 1e9,
        p: { x: 0, y: 0, hp: 9999, maxHp: 9999, dir: 0, fa: Math.PI / 2, moving: false, inv: 0, god: 0, binv: 0, einv: 0, at: 0, atkT: 0, atkDir: 0, dashT: 0, dashCd: 0, dvx: 0, dvy: 1, dead: 0, lvl: 1, pl: 1, xp: 0, regenAcc: 0, shield: cls === 'mage', shCd: 0, sk: '', skT: 0, skDir: 0, gold: 0, bub: 0 },
        weapons: {}, gw: {}, cd: {}, st: {},
        enemies: [], corpses: [], gems: [], items: [], shots: [], eshots: [], fx: [], nums: [], telegraphs: [], pending: [], boss: null, fields: [], tether: null,
        shake: 0, lvlQueue: 0, dmgDealt: 0
    }
    calcStats()
}
// 技能列：基礎攻擊、六招技能、必殺技、閃避
function crSlots(cls) {
    const C = CLASSES[cls], I = CINFO[cls], out = [{ k: C.start, kind: '基礎攻擊' }]
    for (const s of JT[cls].skills) out.push({ k: s, kind: '技能' })
    out.push({ ult: 1, kind: '必殺技', name: I.ult.name, g: I.ult.g, c: '#ffd04a', txt: I.ult.txt })
    out.push({ dash: 1, kind: '閃避', name: C.dash, g: C.dash[0], c: '#8fd0ff', txt: I.dash })
    for (const s of out) if (s.k) { const w = WEAPONS[s.k]; s.name = w.name; s.g = w.g; s.c = w.c }
    return out
}
// 依畫面上留給戰鬥的空間（#crStage）決定鏡頭縮放與偏移：角色站在那塊空間的正中央
function crFit() {
    if (!crOpenNow()) return
    const el = $('#create'), narrow = W < 860 || W / H < 1.25
    if (narrow !== CR.narrow || !el.dataset.fit) { CR.narrow = narrow; el.dataset.fit = '1'; el.classList.toggle('nar', narrow) }
    const r = $('#crStage').getBoundingClientRect(), fw = Math.max(120, r.width), fh = Math.max(110, r.height)
    ZOOM = clamp(Math.min(fh / 400, fw / 520), 0.5, 2.4)
    if (G && G.demo) { G.cox = (W / 2 - (r.left + fw / 2)) / ZOOM; G.coy = (H / 2 - (r.top + fh / 2)) / ZOOM }
}
window.addEventListener('resize', () => { if (crOpenNow()) crFit() })

function crOpen(mode) {
    if (!loaded || crOpenNow()) return
    CR.guild = mode === 'guild'; CR.arm = ''; if (CR.guild) mode = 'switch' // 職業公會＝轉職模式＋公會的標題與 JOB 資訊
    CR.mode = mode; CR.back = state === 'town' ? 'town' : 'menu'
    const want = mode === 'create' ? LG.cls || save.cls : save.cls
    CR.cls = classOn(want) ? want : 'knight'; CR.auto = true; CR.max = false; CR.msg = ''; CR.busy = false
    hideTitle(); hideTip(); joyStop(); for (const k in keys) keys[k] = false
    show('#town', false); show('#info', false); show('#hud', false); show('#btnAct', false)
    state = 'create'; setAtmos(null); useTheme(DEMO_DF); need(['img:demoGround', 'set:goblin'], true)
    show('#create', true); crBuild(); crPick(CR.cls, true)
}
// 預覽素材（v1.4.6）：同一時間只留「自己目前的職業」與「正在預覽的職業」的角色圖頁；切換預覽、關閉時用既有的 drop 釋放其他職業的圖頁
// （和出征時釋放其他職業同一套）。職業按鈕上的小頭像畫一次就存成 96×96 的小圖（CR_THUMB，每張約 36 KB），之後不必為了頭像留整張圖集。
const CR_THUMB = {}
function crKeep() {
    const keep = new Set([heroG(mySpr()), crOpenNow() && CR.cls ? heroG(CLASSES[CR.cls].spr) : null])
    for (const k in CLASSES) { const g = heroG(CLASSES[k].spr); if (g && !keep.has(g) && PG[g] && (!crOpenNow() || CR_THUMB[k])) drop([g]) }
}
function crClose() {
    if (!crOpenNow()) return
    show('#create', false); G = null; CR.pics = []; CR.arm = ''; resize(); state = '' // 先離開展示廳，crKeep 才會把正在預覽的職業也釋放
    crKeep()
    if (CR.back === 'town') { state = 'town'; show('#town', true); townHud(); renderGear(); jobHud(); NET.acc = 9 }
    else { state = 'menu'; LG.phase = ''; acctUI() }
}
function crBack() { if (CR.busy) return; tone(520, 0.08, 'triangle', 0.05); crClose() }

function crBuild() {
    const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
    $('#crTitle').textContent = CR.mode === 'create' ? '建立角色' : CR.guild ? '職業公會' : '職業展示廳'
    $('#crSub').textContent = CR.mode === 'create' ? '為你的勇者命名，並選擇踏上旅途的第一個職業' : CR.guild ? '雷恩：「選擇你的道路吧，勇者。各職業的 JOB 等級與技能點各自累積，隨時可以回來轉職。」' : '點選職業與招式，看看每一條道路的戰鬥方式'
    const list = $('#crList'); list.innerHTML = ''; CR.pics = []
    for (const k in CLASSES) {
        if (!classOn(k)) continue
        const C = CLASSES[k], b = add(list, 'button', 'crCard'); b.type = 'button'; b.dataset.k = k; b.style.setProperty('--c', C.c)
        const cv = add(b, 'canvas'); cv.width = cv.height = 96; CR.pics.push([cv, k]); if (CR_THUMB[k]) cv.getContext('2d').drawImage(CR_THUMB[k], 0, 0)
        const t = add(b, 'span', 'tx'); add(t, 'b', '', C.name); add(t, 'small', '', C.tag)
        if (CR.mode === 'switch' && jobOn()) add(t, 'i', '', 'JOB Lv ' + jobRec(k).lv)
        if (CR.mode === 'switch' && k === clsOf(save.cls)) add(b, 'em', '', '目前')
        b.onclick = () => { if (k !== CR.cls) { initAudio(); crPick(k) } }
    }
    crForm()
}
// 下方的表單：建立角色（名稱輸入）或轉職
function crForm() {
    const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
    const el = $('#crForm'), C = CLASSES[CR.cls]; el.innerHTML = ''
    if (CR.mode === 'create') {
        const acct = !!ACCT.user, gm = acct && ACCT.role === 'gm', chk = gm ? OLNames.checkGM : OLNames.check
        const row = add(el, 'div', 'crRow')
        const inp = add(row, 'input', 'field'); inp.id = 'crName'; inp.maxLength = gm ? 20 : 14; inp.placeholder = '輸入角色名稱'
        inp.autocomplete = 'off'; inp.spellcheck = false; inp.setAttribute('enterkeyhint', 'done')
        inp.value = LG.draft != null ? LG.draft : save.name || ''
        const ok = add(row, 'button', 'btn big', `以${C.name}啟程`); ok.id = 'crGo'; ok.style.setProperty('--c', C.c)
        const tip = add(el, 'div', 'crTip')
        add(el, 'div', 'crRules', (gm ? 'GM 帳號不受命名規則限制（最多 20 字），名稱仍需全服唯一。' : '名稱：2–7 個中文字或 4–14 個英數字' + (acct ? '，全服唯一' : '') + '。') + '初始職業不是永久的——進入城鎮後隨時可以到職業公會轉職。')
        const upd = () => {
            const v = inp.value, c = chk(v)
            tip.textContent = CR.msg || (!v ? '先為你的勇者取個名字' : c.ok ? '✓ 這個名稱可以使用' + (acct ? '（是否重複會在建立時確認）' : '') : c.msg)
            tip.className = 'crTip' + (CR.msg || (v && !c.ok) ? ' bad' : c.ok ? ' ok' : '')
            ok.disabled = !c.ok || CR.busy; ok.textContent = CR.busy ? '建立中…' : `以${CLASSES[CR.cls].name}啟程`
        }
        inp.oninput = () => { CR.msg = ''; LG.draft = inp.value; upd() }
        CR.submit = async () => {
            const c = chk(inp.value); if (!c.ok || CR.busy) { upd(); return }
            const k = CR.cls; initAudio()
            if (acct) {
                CR.busy = true; upd(); LG.draft = inp.value
                const r = await claimName(c.name); CR.busy = false
                if (!r.ok) { CR.msg = NAME_WHY[r.reason] || NAME_WHY.net; if (crOpenNow()) upd(); return }
            } else save.name = c.name
            if (!setClass(k)) return
            persist(); LG.draft = null; LG.cls = null; LG.msg = ''
            tone(660, 0.12, 'triangle', 0.08); tone(990, 0.3, 'triangle', 0.08, 0, 0.1)
            crClose(); lgEnter()
        }
        ok.onclick = () => CR.submit()
        CR.upd = upd; upd()
    } else {
        const cur = clsOf(save.cls), same = cur === CR.cls && !mySkin(), arm = !same && CR.arm === CR.cls
        // 預覽中職業的 JOB 等級（各職業分開累積）；目前職業可以直接打開技能樹
        if (jobOn() && JT[CR.cls]) {
            const r = jobRec(CR.cls), jr = add(el, 'div', 'crJob'), fr = jobFree(CR.cls)
            add(jr, 'b', '', `${C.name}　JOB Lv ${r.lv}` + (r.lv >= JOB_MAX ? '・MAX' : '')).style.color = C.c
            const bar = add(jr, 'span', 'jbar'); add(bar, 'i', '').style.width = (r.lv >= JOB_MAX ? 100 : (r.xp / jobNeed(r.lv)) * 100) + '%'
            if (fr > 0) add(jr, 'em', '', `可用技能點 ${fr}`)
            if (CR.cls === cur && CR.back === 'town') { const tb = add(jr, 'button', 'btn', '技能樹'); tb.type = 'button'; tb.onclick = () => { const g = CR.guild; crClose(); openJob(); JW.guild = g } }
        }
        const row = add(el, 'div', 'crRow')
        const who = add(row, 'div', 'crWho'); add(who, 'b', '', save.name || '勇者'); add(who, 'span', '', '目前職業：' + (mySkin() ? '王族（騎士）' : CLASSES[cur].name))
        // 轉職要明確確認：第一次按只是「準備轉職」，再按一次才真的轉；切換預覽或 6 秒沒按就取消
        const ok = add(row, 'button', 'btn big' + (arm ? ' arm' : ''), same ? '目前職業' : arm ? `確認轉職為${C.name}` : `轉職為${C.name}`); ok.disabled = same; ok.style.setProperty('--c', C.c)
        ok.onclick = () => {
            const k = CR.cls; initAudio()
            if (CR.arm !== k) { CR.arm = k; tone(520, 0.08, 'triangle', 0.05); crForm(); clearTimeout(CR.armT); CR.armT = setTimeout(() => { if (CR.arm === k) { CR.arm = ''; if (crOpenNow() && CR.mode === 'switch') crForm() } }, 6000); return }
            CR.arm = ''; clearTimeout(CR.armT)
            if (!setClass(k)) return crForm()
            save.skin = ''; persist(); NET.acc = 9; renderGear(); jobHud()
            tone(660, 0.12, 'triangle', 0.08); tone(990, 0.25, 'triangle', 0.08, 0, 0.1)
            if (CR.back === 'town') chatLine('sys', '', `你轉職為【${CLASSES[k].name}】。`)
            crBuild(); crMark(); crKeep()
        }
        if (arm) {
            const cx = add(row, 'button', 'btn crNo', '取消'); cx.type = 'button'
            cx.onclick = () => { CR.arm = ''; clearTimeout(CR.armT); tone(440, 0.06, 'triangle', 0.04); crForm() }
        }
        if (isGM() && CR.guild) { // GM 專屬造型：王族（能力與騎士相同，只換外觀）
            const gb = add(row, 'button', 'btn crNo', mySkin() ? '王族中' : '王族造型'); gb.type = 'button'; gb.disabled = !!mySkin()
            gb.onclick = () => { if (!setClass('knight')) return; save.skin = 'royal'; persist(); NET.acc = 9; renderGear(); jobHud(); chatLine('sys', '', '你換上了【王族】造型。'); crBuild(); crMark(); crKeep() }
        }
        add(el, 'div', 'crRules' + (arm ? ' warn' : ''), arm ? `預覽不會改變職業。確定要轉職為${C.name}嗎？再按一次「確認轉職」。` : '點上方的職業只是預覽，不會轉職。轉職不需要任何費用，各職業的 JOB 等級與技能點分開累積，隨時可以換回來。')
        CR.submit = null; CR.upd = null
    }
}
function crMark() {
    for (const b of $('#crList').children) b.classList.toggle('on', b.dataset.k === CR.cls)
    const bar = $('#crSkills'); for (let i = 0; i < bar.children.length; i++) bar.children[i].classList.toggle('on', i === CR.slot)
}
function crPick(k, first) {
    const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
    const C = CLASSES[k], I = CINFO[k]
    CR.cls = k; CR.slots = crSlots(k); CR.auto = true; CR.arm = ''; clearTimeout(CR.armT)
    crKeep() // 上一個預覽的職業圖頁用不到了就釋放
    if (CR.mode === 'create') LG.cls = k
    $('#create').style.setProperty('--c', C.c)
    // 右側：職業介紹
    const el = $('#crInfo'); el.innerHTML = ''
    const hd = add(el, 'div', 'crHead'); add(hd, 'small', '', I.en); add(hd, 'h2', '', C.name); add(hd, 'span', 'crTag', I.role)
    add(el, 'p', 'crDesc', I.desc)
    const st = add(el, 'div', 'crStats')
    I.st.forEach((v, i) => { const r = add(st, 'div', 'crSt'); add(r, 'span', '', CR_STAT[i]); const bar = add(r, 'u', ''); for (let j = 0; j < 5; j++) add(bar, 'i', j < v ? 'on' : '') })
    const df = add(st, 'div', 'crSt diff'); add(df, 'span', '', '上手難度'); add(df, 'em', '', '★'.repeat(I.diff) + '☆'.repeat(3 - I.diff) + '　' + ['容易上手', '需要走位', '考驗操作'][I.diff - 1])
    const more = add(el, 'div', 'crMore')
    add(more, 'h4', '', '職業特色')
    const ul = add(more, 'ul', 'crPts'); for (const [a, b] of I.pts) { const li = add(ul, 'li', ''); add(li, 'b', '', a); add(li, 'span', '', b) }
    if (CR.guild && C.lines) { add(more, 'h4', '', '職業能力'); const ul2 = add(more, 'ul', 'crLines'); for (const l of C.lines) add(ul2, 'li', '', jobOn() && JT[k] && /^(技能|法術)：/.test(l) ? '六招技能：' + JT[k].skills.map((s) => WEAPONS[s].name).join('、') : l) }
    add(more, 'div', 'crMeta', `生命 ${C.hp}　｜　閃避「${C.dash}」冷卻 ${C.dashCd} 秒　｜　${I.ult.gauge}集滿施放「${I.ult.name}」`)
    const tg = add(el, 'button', 'crFold', '職業特色 ▾'); tg.type = 'button'; tg.onclick = () => { const on = el.classList.toggle('open'); tg.textContent = on ? '收起 ▴' : '職業特色 ▾'; requestAnimationFrame(crFit) }
    el.classList.remove('open'); el.scrollTop = 0
    // 技能列
    const bar = $('#crSkills'); bar.innerHTML = ''
    CR.slots.forEach((s, i) => {
        const b = add(bar, 'button', 'crSk' + (s.ult ? ' ult' : s.dash ? ' dash' : '')); b.type = 'button'; b.style.setProperty('--k', s.c); b.title = s.name
        add(b, 'i', '', s.g); add(b, 'small', '', s.kind); add(b, 'b', '', s.name)
        b.onclick = () => { initAudio(); CR.auto = false; crPlay(i); tone(700, 0.05, 'triangle', 0.04) }
    })
    if (CR.mode === 'create' && CR.upd && $('#crName')) { CR.upd(); $('#crGo').style.setProperty('--c', C.c) } else crForm()
    crPlay(0)
    if (!first) { tone(440, 0.1, 'triangle', 0.06); tone(660, 0.22, 'triangle', 0.06, 0, 0.08) }
    G.fx.push({ type: 'ring', x: 0, y: -10, R: 150, t: 0, life: 0.5, s: 1, g: 2 })
    const fl = $('#crFlash'); fl.style.transition = 'none'; fl.style.opacity = 0.55; requestAnimationFrame(() => { fl.style.transition = 'opacity .5s'; fl.style.opacity = 0 })
}
// 開始示範第 i 招：重開一場乾淨的展示戰鬥，只帶這一招
function crPlay(i) {
    const cls = CR.cls, C = CLASSES[cls], S = CR.slots[i], lv = CR.max ? MAXW : 1
    CR.slot = i; CR.autoT = 0; CR.spT = 0.15; CR.spA = rnd(0, TAU); CR.ultT = 1.1; CR.dashT = 1.2; CR.homeT = 0
    demoGame(cls)
    if (S.k) { G.weapons[S.k] = lv; G.cd[S.k] = 0.7; if (CR.max) G.gw[S.k] = sgDemo(S.k); if (CR_COMBO[S.k]) { G.weapons[C.start] = 1; G.cd[C.start] = 0.5 } }
    else { G.weapons[C.start] = lv; G.cd[C.start] = 0.5; if (CR.max) G.gw[C.start] = sgDemo(C.start) }
    // 說明列
    const cap = $('#crCap'); cap.innerHTML = ''
    const add = (par, tag, cls2, txt) => { const e = document.createElement(tag); if (cls2) e.className = cls2; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
    const hd = add(cap, 'div', 'hd'); add(hd, 'em', '', S.kind); add(hd, 'b', '', S.name).style.color = S.c
    const lvb = add(hd, 'button', 'crLv' + (CR.max ? ' on' : ''), CR.max ? `滿級 Lv.${MAXW}` : '初學 Lv.1'); lvb.type = 'button'; lvb.title = '切換示範的技能等級'
    lvb.onclick = () => { initAudio(); CR.max = !CR.max; CR.auto = false; crPlay(CR.slot); tone(CR.max ? 880 : 600, 0.06, 'triangle', 0.05) }
    const d = S.k ? WEAPONS[S.k].desc : null
    add(cap, 'p', '', d ? d[0] + '。' + (CR.max ? '滿級示範（每場成長都不同）：' + sgSummary(S.k).join('、') + '。' : '') + (CR_COMBO[S.k] ? '（搭配基礎攻擊示範）' : '') : S.txt)
    const pr = add(cap, 'div', 'crProg'); add(pr, 'i', ''); CR.prog = pr.firstChild
    crMark(); crFit()
}
// 把怪物放進場：一次一小群，從畫面外圍走進來（近戰職業放近一點，才不用等牠們走過來）
function crSpawn(dt) {
    const S = CR.slots[CR.slot], melee = G.cls === 'knight' || G.cls === 'swordsman'
    const cap = S.ult ? 26 : CR.max ? 18 : 12
    let alive = 0; for (const e of G.enemies) if (e.hp > 0) alive++
    CR.spT -= dt
    if (CR.spT > 0 || alive >= cap) return
    CR.spT = S.ult ? 0.55 : alive < 4 ? 0.5 : 1.3
    const a = (CR.spA += 1.9 + rnd(-0.5, 0.5)), dist = melee && !S.dash ? rnd(150, 210) : rnd(250, 300), n = S.ult ? 5 : 4
    const heavy = S.k && CR_HEAVY[S.k]
    for (let i = 0; i < n; i++) {
        const r = Math.random(), type = (heavy ? r < 0.3 : r < 0.08) ? 'warrior' : r < 0.6 ? 'goblin' : 'slime'
        const x = Math.cos(a) * dist + rnd(-46, 46), y = Math.sin(a) * dist * 0.66 + rnd(-34, 34)
        spawnEnemy(type, { at: [x, y] })
        G.fx.push({ type: 'puff', x, y: y - 14, t: 0, life: 0.3, c: '#3a2c50' })
    }
}
function crTick(dt, now) {
    if (!G || !G.demo) return
    const p = G.p, S = CR.slots[CR.slot]
    crSpawn(dt)
    // 必殺技：一輪結束後隔一下再放
    if (S.ult) {
        if (G.ovT <= 0 && !G.fury && (CR.ultT -= dt) <= 0) { CR.ultT = 2.2; G.ovN = 0; (G.cls === 'knight' ? whirl : G.cls === 'mage' ? overload : ULT[G.cls][1])() }
    } else G.ovC = 0
    G.ovNeed = 1e9
    // 閃避：武士／法師往敵人衝，騎士／弓手往外翻；然後走回場中央
    if (CR.homeT > 0) CR.homeT -= dt
    if (S.dash && p.dashT <= 0 && (CR.dashT -= dt) <= 0) {
        const e = nearestEnemy(p.x, p.y, 400), toward = G.cls === 'swordsman' || G.cls === 'mage'
        let a = e ? Math.atan2(e.y - p.y, e.x - p.x) + (toward ? 0 : Math.PI + rnd(-0.6, 0.6)) : rnd(0, TAU)
        if (Math.hypot(p.x, p.y) > 60) a = Math.atan2(-p.y, -p.x) // 離場中央太遠就往回閃
        p.fa = a; p.dir = dirOf(Math.cos(a), Math.sin(a)); p.dashCd = 0; dash()
        CR.dashT = 2.3; CR.homeT = 0.9
    }
    const d = Math.hypot(p.x, p.y)
    G.dmv = p.dashT <= 0 && CR.homeT <= 0 && d > 8 ? [-p.x / d, -p.y / d, 1] : [0, 0, 0]
    G.lvlQueue = 0; G.gems.length = 0; G.items.length = 0
    update(dt)
    G.lvlQueue = 0
    // 怪物停在角色身邊圍成一圈（遠程職業遠一點），不會疊在角色身上把人蓋住——展示用，出征時不會這樣。「見切」要被打到才會發動，所以不擋
    const keep = G.cls === 'mage' || G.cls === 'archer' ? 84 : S.k === 'parry' ? 0 : 46
    if (keep) for (const e of G.enemies) {
        if (e.hp <= 0) continue
        const dx = e.x - p.x, dy = (e.y - p.y) / 0.7, d2 = Math.hypot(dx, dy) || 1
        if (d2 < keep) { e.x = p.x + dx / d2 * keep; e.y = p.y + dy / d2 * keep * 0.7 }
    }
    // 自動輪播（玩家自己點過招式就停）
    if (CR.auto) { CR.autoT += dt; const L = S.ult ? 11 : 7.5; if (CR.prog) CR.prog.style.width = Math.min(100, CR.autoT / L * 100) + '%'; if (CR.autoT >= L) crPlay((CR.slot + 1) % CR.slots.length) }
    else if (CR.prog && CR.prog.style.width !== '0%') CR.prog.style.width = '0%'
    // 職業卡上的頭像：選中的那個會動
    // 沒選中的職業用快取的小頭像（CR_THUMB），不用為了頭像留住整張圖集；快取第一次建好後就釋放那張圖集（crKeep）
    for (const [cv, k] of CR.pics) {
        const spr = CLASSES[k].spr, sd = SPR[spr], c = cv.getContext('2d'), on = k === CR.cls
        if (!on && CR_THUMB[k]) { if (cv._on !== false || cv._f !== -1) { cv._on = false; cv._f = -1; c.clearRect(0, 0, 96, 96); c.drawImage(CR_THUMB[k], 0, 0) } continue }
        if (!atlOk(spr)) { want(heroG(spr)); continue }
        const n = nfOf(spr, 'idle'), fr = on ? Math.floor(now / 1000 * n * 1.25) % n : 0
        if (!CR_THUMB[k]) { const t = document.createElement('canvas'); t.width = t.height = 96; const tc = t.getContext('2d'); tc.imageSmoothingEnabled = false; blit(tc, spr, 0, 48 - sd.ax, 74 - sd.ay); CR_THUMB[k] = t; if (!on) { crKeep(); cv._f = null; continue } }
        if (cv._f === fr && cv._on === on) continue
        cv._f = fr; cv._on = on
        c.clearRect(0, 0, 96, 96); c.imageSmoothingEnabled = false
        blit(c, spr, fr, 48 - sd.ax * sd.s, 74 - sd.ay * sd.s, sd.s)
    }
}
$('#crBack').onclick = crBack

const acctBlocked = () => !!ACCT.user && (saveKey === SAVE_KEY || ACCT.banned)
function lgPhase() {
    if (ACCT.user || LG.boot) {
        if (LG.boot || ACCT.syncing || ACCT.claiming) return 'sync'
        if (ACCT.banned) return 'banned'
        if (!ACCT.ready) return ACCT.name && saveKey !== SAVE_KEY ? 'ready' : 'error' // 離線但這台有快取：先玩，連上再同步
        return ACCT.name ? 'ready' : 'create'
    }
    return 'choose' // 訪客也是伺服器帳號（v1.0.6 起沒有本機訪客模式）
}
// 帳號設定角色名稱（伺服器檢查規則與唯一性）
async function claimName(name) {
    const uid = ACCT.user && ACCT.user.id; if (!uid) return { ok: false, reason: 'net' }
    ACCT.claiming = true; acctUI()
    try {
        const r = await OLA.rpc('claim_name', { p_name: name })
        if (ACCT.user && ACCT.user.id === uid && r.ok) { ACCT.name = r.name; if (save.name !== r.name) { save.name = r.name; persist() } putMeta() }
        return r
    } catch (e) { console.warn('claim name', e); return { ok: false, reason: 'net' } }
    finally { ACCT.claiming = false; acctUI() }
}
// 既有玩家第一次登入：沿用原本的名字（合規又沒被用走就直接設定，不用多一步）
async function autoClaim() {
    const n = save.name, r = await claimName(n)
    if (!r.ok) { LG.draft = n; LG.msg = r.reason === 'taken' ? `「${n}」已經有人使用了，請換一個名稱` : NAME_WHY[r.reason] || NAME_WHY.net; LG.phase = ''; acctUI() }
}
function lgEnter() {
    if (!loaded || lgPhase() !== 'ready' || acctBlocked()) return
    if (!save.name) { save.name = '勇者' + String(1000 + ((Math.random() * 9000) | 0)); persist() }
    initAudio(); tone(880, 0.1, 'sine', 0.06, 300)
    enterTown(false)
}
function lgGoogle() {
    if (!OLA) return
    if (OLA.inApp && HO_ON) { hoOutsideInfo(); return }
    if (OLA.inApp) { acctNote('Google 不允許在 LINE／Facebook 等 App 內建的瀏覽器登入。請點右上角選單，改用 Chrome 或 Safari 開啟這個頁面。', 9000); return }
    const b = $('#lgGoogle'); if (b) b.disabled = true
    OLA.signIn().catch((e) => { if (b) b.disabled = false; acctNote('無法前往登入：' + e.message) })
}
function lgClsPic(cv, k) {
    const C = CLASSES[k], a = ATL[C.spr], ps = SPR[C.spr].s; if (!a) return
    picDraw(cv, C.spr, 0, (cv.width - a.cw * ps) / 2, (cv.height - a.ch * ps) / 2, ps)
}
function lgBuild(ph) {
    const el = $('#lgMain'); el.innerHTML = ''; LG.hero = null; LG.submit = null
    if (ph !== 'create' && ph !== 'sync') LG.crAuto = false
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''
    const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; par.appendChild(e); return e }
    const btn = (par, cls, txt, fn) => { const b = add(par, 'button', 'btn' + (cls ? ' ' + cls : ''), txt); b.onclick = () => { initAudio(); tone(760, 0.06, 'triangle', 0.05); fn() }; return b }
    if (ph === 'choose') {
        add(el, 'h2', 'lgTitle', '登入')
        add(el, 'p', 'lgSub', '選擇進入奧蘭德的方式')
        const mv = HO_ON && OLA && OLA.moved
        if (mv) { const m = btn(el, 'homoved', '', hoMovedInfo); m.textContent = '📱 ' + (mv.name ? '「' + cleanText(mv.name, 14) + '」' : '你的角色') + '已移到手機的瀏覽器 ›' }
        if (OLA) { const g = btn(el, 'big google', '', lgGoogle); g.id = 'lgGoogle'; g.innerHTML = '<b>G</b>使用 Google 帳號登入' }
        const pk = OLA && OLA.parked
        const gb = btn(el, OLA ? '' : 'big', pk ? '回到訪客進度' + (pk.name ? '（' + cleanText(pk.name, 14) + '）' : '') : '以訪客身分遊玩', () => lgGuest(gb))
        add(el, 'p', 'lgNote', OLA ? '兩種方式的角色與進度都保存在伺服器，遊戲內容完全相同。訪客不用註冊，之後可以隨時綁定 Google；綁定後換手機或電腦也能接著玩。' : '目前只開放訪客遊玩，進度保存在這台裝置。')
    } else if (ph === 'sync') {
        add(el, 'h2', 'lgTitle', '連線中')
        add(el, 'div', 'lgSpin')
        add(el, 'p', 'lgSub', ACCT.claiming ? '正在建立角色…' : '正在同步你的帳號與角色資料…')
    } else if (ph === 'error') {
        add(el, 'h2', 'lgTitle', '無法連線')
        add(el, 'p', 'lgSub', (ACCT.err || '連不上帳號伺服器') + '，請確認網路後再試一次。')
        btn(el, 'big', '重新連線', () => { clearTimeout(ACCT.timer); acctSync(false) })
        btn(el, '', '登出', acctSignOut)
    } else if (ph === 'banned') {
        add(el, 'h2', 'lgTitle', '帳號已停權')
        add(el, 'p', 'lgSub', '這個帳號目前無法進入遊戲。如有疑問，請聯絡營運團隊。')
        btn(el, '', '登出', acctSignOut)
    } else if (ph === 'create') {
        if (createOn()) { // 新版：全螢幕的選角畫面（見 crOpen）。第一次進到這個階段時自動開啟；按返回會回到這張面板
            add(el, 'h2', 'lgTitle', '建立角色')
            add(el, 'p', 'lgSub', '為你的勇者命名，選擇踏上旅途的第一個職業')
            const go = btn(el, 'big', loaded ? '開始建立角色' : '載入中…', () => crOpen('create')); go.disabled = !loaded
            if (ACCT.user) btn(el, '', '登出', acctSignOut)
            if (loaded && !LG.crAuto && state === 'menu') { LG.crAuto = true; setTimeout(() => { if (state === 'menu' && lgPhase() === 'create' && createOn()) crOpen('create') }, 0) }
            return
        }
        const acct = !!ACCT.user, gm = acct && ACCT.role === 'gm', chk = gm ? OLNames.checkGM : OLNames.check
        add(el, 'h2', 'lgTitle', '建立角色')
        const inp = add(el, 'input', 'field'); inp.id = 'lgName'; inp.maxLength = gm ? 20 : 14; inp.placeholder = '輸入角色名稱'
        inp.autocomplete = 'off'; inp.spellcheck = false; inp.setAttribute('enterkeyhint', 'done')
        inp.value = LG.draft != null ? LG.draft : save.name || ''
        const tip = add(el, 'div', 'lgTip')
        add(el, 'div', 'lgRules', (gm ? 'GM 帳號不受命名規則限制（最多 20 字），名稱仍需全服唯一。' : '2–7 個中文字或 4–14 個英數字，不可使用符號、空白、不雅字詞與保留字' + (acct ? '，名稱全服唯一。' : '。')) + '建立後要改名需使用【更名卷軸】。')
        let cls = LG.cls || save.cls; if (!classOn(cls)) cls = 'knight'
        {
            const row = add(el, 'div', 'lgCls')
            for (const k in CLASSES) {
                if (!classOn(k)) continue
                const C = CLASSES[k], b = add(row, 'button', k === cls ? 'on' : ''); b.type = 'button'; b.style.setProperty('--c', C.c)
                const cv = add(b, 'canvas'); cv.width = cv.height = 112; lgClsPic(cv, k)
                const t = add(b, 'span'); add(t, 'b', '', C.name); add(t, 'small', '', C.tag)
                b.onclick = () => { cls = LG.cls = k; for (const x of row.children) x.classList.toggle('on', x === b); tone(660, 0.06, 'triangle', 0.05) }
            }
        }
        const ok = btn(el, 'big', '建立角色', () => LG.submit())
        const upd = () => {
            const v = inp.value, c = chk(v)
            tip.textContent = LG.msg || (!v ? '' : c.ok ? '✓ 這個名稱可以使用' + (acct ? '（是否重複會在建立時確認）' : '') : c.msg)
            tip.className = 'lgTip' + (LG.msg || (v && !c.ok) ? ' bad' : c.ok ? ' ok' : '')
            ok.disabled = !c.ok
        }
        inp.oninput = () => { LG.msg = ''; LG.draft = inp.value; upd() }
        LG.submit = async () => {
            const c = chk(inp.value); if (!c.ok) { upd(); return }
            const k = cls
            if (acct) {
                LG.draft = inp.value; const r = await claimName(c.name)
                if (!r.ok) { LG.msg = NAME_WHY[r.reason] || NAME_WHY.net; LG.phase = ''; acctUI(); return }
            } else save.name = c.name
            if (!setClass(k)) return
            persist(); LG.draft = null; LG.cls = null; LG.msg = ''
            tone(990, 0.2, 'triangle', 0.07); acctUI()
        }
        upd()
        if (acct) btn(el, '', '登出', acctSignOut)
        if (!('ontouchstart' in window)) setTimeout(() => inp.focus(), 50)
    } else if (ph === 'ready') {
        const C = CLASSES[clsOf(save.cls)], card = add(el, 'div', 'lgCard')
        const cv = add(card, 'canvas'); cv.width = cv.height = 112; LG.hero = cv
        add(card, 'div', 'nm', save.name)
        const cl = add(card, 'div', 'cl', mySkin() ? '王族' : C.name); cl.style.color = mySkin() ? '#ffd76a' : C.c
        add(card, 'div', 'tag', acctGuest() ? '👤 訪客帳號・進度保存在伺服器' : '☁ 帳號角色・進度保存在雲端')
        const go = btn(el, 'big', loaded ? '進入遊戲' : '載入中…', lgEnter); go.id = 'lgGo'; go.disabled = !loaded
        if (createOn()) btn(el, '', '✦ 職業展示廳', () => crOpen('switch'))
        const row = add(el, 'div', 'lgRow')
        if (ACCT.user) {
            if (ACCT.ready && ACCT.role === 'gm') btn(row, '', '營運管理', () => openGM())
            if (acctGuest() && ACCT.ready) { const g = btn(row, 'google', '', () => acctLink(g)); g.innerHTML = '<b>G</b>綁定 Google' }
            const pk = OLA.parked; if (!acctGuest() && pk && pk.id !== ACCT.user.id) btn(row, '', '回到訪客進度', async () => { // 綁定衝突後改用 Google 帳號查看：可以切回訪客
                if (!confirm('切換回訪客帳號' + (pk.name ? '「' + pk.name + '」' : '') + '？\n目前這個 Google 帳號的進度會保留，之後用 Google 登入就能回來。')) return
                await acctSignOut(); try { if (!(await OLA.resumeGuest())) acctNote('這個訪客帳號的登入已經失效，無法切回。') } catch (e) { acctNote('連不上伺服器，請稍後再試。') }
            })
            btn(row, '', '登出', acctSignOut)
        }
    }
}
// 角色卡上的待機動畫（登入大廳開著時由主迴圈呼叫）
function lgDrawHero(now) {
    const cv = LG.hero; if (!cv) return
    const spr = mySpr(), d = SPR[spr], c = cv.getContext('2d')
    c.clearRect(0, 0, 112, 112); if (!atlOk(spr)) { want(heroG(spr)); return }
    c.imageSmoothingEnabled = false
    const n = nfOf(spr, 'idle'), fr = Math.floor(now / 1000 * n * 1.25) % n
    blit(c, spr, fr, 56 - d.ax * d.s, 84 - d.ay * d.s, d.s)
}
function lgStatus() {
    const u = ACCT.user, who = $('#lgWho'), st = $('#lgState')
    who.textContent = u ? (u.anon ? '👤 訪客帳號' : '☁ ' + maskMail(u.email)) : '尚未登入'
    if (u && ACCT.ready && ACCT.role !== 'player') { const r = document.createElement('span'); r.className = 'role'; r.textContent = ROLE_NAME[ACCT.role]; who.appendChild(r) }
    let t = '', cls = ''
    if (u) {
        t = ACCT.banned ? '此帳號已被停權' : LG.boot || ACCT.syncing ? '同步中…' : !ACCT.ready ? (ACCT.err || '尚未同步') + (saveKey === SAVE_KEY ? '' : '・進度先存在這台裝置') : ACCT.dirty ? (ACCT.err ? '離線，連上後自動保存' : '保存中…') : '進度已保存到雲端'
        cls = ACCT.banned || (!ACCT.ready && !ACCT.syncing && !LG.boot) ? 'bad' : ACCT.ready && !ACCT.dirty ? 'ok' : ''
    } else t = OLA ? '可使用 Google 帳號或訪客身分進入' : '連不上帳號伺服器'
    if (!loaded) t += ldText('・正在載入遊戲資源')
    st.textContent = t; st.className = cls
    const go = $('#lgGo'); if (go) { go.disabled = !loaded; go.textContent = loaded ? '進入遊戲' : '載入中…' }
    $('#lgMute').classList.toggle('off', !!save.mute)
    $('#lgNews').classList.toggle('unread', newsUnread())
}
// 依登入狀態切換標題畫面（新登入大廳／舊標題）並更新內容。存檔、同步、登入狀態一有變化就會被呼叫，所以只有階段改變時才重建面板（不會洗掉輸入中的名字）。
function acctUI() {
    const nl = newLogin()
    if (state === 'menu') {
        show('#menu', !nl); show('#login', nl)
        const v = $('#loginVid'); if (nl && v.paused) v.play().catch(() => { }); else if (!nl && !v.paused) v.pause()
    }
    if (!nl) return
    const ph = lgPhase()
    if (state === 'create' && CR.mode === 'create' && ph !== 'create' && ph !== 'sync' && !CR.busy) crClose() // 建立角色途中登出／帳號狀態變了
    if (ph !== LG.phase) { LG.phase = ph; lgBuild(ph) }
    lgStatus()
}
function hideTitle() { show('#menu', false); show('#login', false); const v = $('#loginVid'); if (!v.paused) v.pause() }
// GM 管理面板：玩家（查玩家、設定角色、改名、停權）、寄送郵件、發送紀錄。權限由伺服器檢查，這裡只是介面。
// GMS：面板開著期間的狀態（切換分頁、確認畫面時不會弄丟寫到一半的信）
const GMX_SRC = ((document.currentScript && document.currentScript.src) || 'src/game.js').replace(/game.js/, 'gm-assets.js') // 和 game.js 同一個目錄、同一個 ?v=
const GMS = { ax: {}, tab: 'home', q: '', to: null, all: false, sender: '', title: '', body: '', items: [], pick: 'gold', num: 1000, confirm: null, log: null, logEnd: false, sending: false,
    rs: null, rsErr: '', rsTimer: 0, rsConfirm: null, rsVer: {}, rsF: { ch: 'beta', min: 10, lock: 5, reason: '', msg: '', needV: true } } // rs*：全服重啟分頁
const mailEsc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
// 附件：{ k, n }。k = 道具代碼，或 'gold' 金幣、'dia' 鑽石
const MAIL_CUR = { gold: { name: '金幣', img: 'assets/items/coin.png', c: '#ffd766' }, dia: { name: '鑽石', img: 'assets/items/dia.png', c: '#a8e4ff' } }
const mailItName = (k) => (MAIL_CUR[k] ? MAIL_CUR[k].name : ITEMS[k] ? ITEMS[k].name : k)
const mailItCol = (k) => (MAIL_CUR[k] ? MAIL_CUR[k].c : ITEMS[k] ? RARITY[ITEMS[k].q || 0][1] : '#e9dfc6')
const mailNum = (n) => (n >= 100000 ? +(n / 10000).toFixed(n >= 1000000 ? 0 : 1) + '萬' : String(n))
const mailIco = (k) => (MAIL_CUR[k] ? `<i class="ico cur" style="background-image:url(${MAIL_CUR[k].img})"></i>` : ITEMS[k] ? `<i class="ico" style="${icoPos(ITEMS[k])}"></i>` : '<i class="ico"></i>')
const mailSlot = (it, i, attr = 'mt') => `<button class="slot${ITEMS[it.k] && ITEMS[it.k].slot && ITEMS[it.k].q ? ' q' + ITEMS[it.k].q : ''}" data-${attr}="${i}" title="${mailEsc(mailItName(it.k))} ×${it.n}">${mailIco(it.k)}${it.n > 1 || MAIL_CUR[it.k] ? `<b>${mailNum(it.n)}</b>` : ''}</button>`
const mailItTxt = (items) => (items || []).map((it) => (it.k === 'gold' ? '◉ ' + it.n.toLocaleString() : mailItName(it.k) + (it.n > 1 || MAIL_CUR[it.k] ? ' ×' + it.n.toLocaleString() : ''))).join('、')
const mailTime = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) }
const mailDay = (t) => { const d = new Date(t); if (isNaN(d)) return ''; const now = new Date(); return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) : `${d.getMonth() + 1}/${d.getDate()}` }
// v1.4.6 戰利品寄存信：寄出後 48 小時內領取（伺服器時間 = 本機時間 + RS.skew）；逾期的附件由伺服器清除
const mailLeft = (m) => (m && m.exp ? new Date(m.exp) - (Date.now() + RS.skew) : Infinity)
const mailLive = (m) => !m.expired_at && mailLeft(m) > 0
const mailLeftTxt = (ms) => { const h = Math.floor(ms / 3600e3), mi = Math.floor((ms % 3600e3) / 60e3); return h ? `${h} 小時 ${mi} 分` : `${Math.max(1, mi)} 分鐘` }
const mailCan = (m) => !m.claimed && m.items.length > 0 && mailLive(m) // 有附件可以領
// 附件說明（和背包的說明框同一個 #tip）
function mailTip(it, el) {
    const tip = $('#tip'); if (tip.parentElement !== document.body) document.body.appendChild(tip)
    let h
    if (MAIL_CUR[it.k]) h = `<div class="tn" style="color:${MAIL_CUR[it.k].c}">${MAIL_CUR[it.k].name} ×${it.n.toLocaleString()}</div><div class="td">${it.k === 'gold' ? '領取後直接加進身上的金幣。' : '珍貴的寶石。領取後加進身上的鑽石，之後開放的功能會用到。'}</div>`
    else {
        const I = ITEMS[it.k]; if (!I) return
        const q = RARITY[I.q || 0]
        h = `<div class="tn" style="color:${q[1]}">${I.name}${it.n > 1 ? ' ×' + it.n : ''}</div><div class="tt">${I.slot ? SLOT_NAME[I.slot] + '・' + (I.cls ? CLASSES[I.cls].name + '專用' : '全職業') : '道具'}・<span style="color:${q[1]}">${q[0]}</span></div>`
        if (I.st || I.ex) { const { b, x } = itemParts({ k: it.k }); h += stLines(b).map((l) => `<div class="ts">${l}</div>`).join('') + stLines(x).map((l) => `<div class="ts fix">${l}</div>`).join('') }
        if (I.fx && GFX[I.fx]) h += `<div class="tfx"><b>✦ ${GFX[I.fx][0]}</b>${GFX[I.fx][1]}</div>`
        h += `<div class="td">${I.desc}</div>`
    }
    tip.innerHTML = h; tip.classList.remove('pin'); show('#tip', true)
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight
    let x = r.left + r.width / 2 - tw / 2, y = r.top - th - 6
    if (y < 4) y = r.bottom + 6
    tip.style.left = Math.round(clamp(x, 4, W - tw - 4)) + 'px'; tip.style.top = Math.round(clamp(y, 4, Math.max(4, H - th - 4))) + 'px'
}

// ───────────────────────── 郵件（玩家） ─────────────────────────
// 只有登入帳號才有信箱（信件與附件存在伺服器）。紅點 = 有未讀的信或還沒領的附件。
const mailOn = () => v101On() && !!OLA && !!ACCT.user && ACCT.ready && !ACCT.banned && saveKey !== SAVE_KEY
const mailOpen = () => !$('#mail').classList.contains('hidden')
function mailHud() {
    show('#btnMail', mailOn())
    $('#btnMail').classList.toggle('unread', mailOn() && MAIL.cnt.unread + MAIL.cnt.unclaimed + BUG.unseen > 0)
}
// 向伺服器要紅點數量（進城時、每分鐘、領取／刪除之後）。force：不管上次問過多久
async function mailPoll(force) {
    if (!mailOn() || (!force && performance.now() - MAIL.polled < 50000)) return mailHud()
    MAIL.polled = performance.now()
    try {
        const c = await OLA.rpc('mail_count'); MAIL.cnt = { unread: c.unread | 0, unclaimed: c.unclaimed | 0 }
        if (force) BUG.unseen = (await OLA.rpc('bug_unseen').catch(() => 0)) | 0 // BUG 回報的新回覆：只在進城、領取後這類「強制」更新時問一次，不加進每分鐘的輪詢
        if (state === 'town' && !MAIL.told && MAIL.cnt.unread + MAIL.cnt.unclaimed > 0) { MAIL.told = true; chatLine('sys', '', `📮 你有${MAIL.cnt.unread ? ` ${MAIL.cnt.unread} 封未讀郵件` : ''}${MAIL.cnt.unread && MAIL.cnt.unclaimed ? '、' : ''}${MAIL.cnt.unclaimed ? ` ${MAIL.cnt.unclaimed} 封郵件的附件還沒領取` : ''}——點右邊的「郵件」（L）查看。`) }
    } catch (e) { if (!noFn(e)) console.warn('mail count', e) }
    mailHud()
}
setInterval(() => { if (state === 'town' && !document.hidden) mailPoll() }, 60000)
const mailCount = () => { const L = MAIL.list || []; MAIL.cnt = { unread: L.filter((m) => !m.read).length, unclaimed: L.filter(mailCan).length }; mailHud() }
async function mailLoad() {
    MAIL.err = ''
    try { MAIL.list = (await OLA.rpc('mail_list')).map((m) => ({ ...m, items: Array.isArray(m.items) ? m.items : [] })); mailCount() }
    catch (e) { MAIL.err = noFn(e) ? '郵件系統還沒開放。' : '連不上伺服器，請稍後再試。'; if (!MAIL.list) MAIL.list = [] }
    if (MAIL.sel && !MAIL.list.some((m) => m.id === MAIL.sel)) { MAIL.sel = 0; MAIL.view = 'list' }
    renderMail()
}
function openMail() {
    if (state !== 'town' || townBusy() || !mailOn()) return
    MAIL.view = 'list'; MAIL.sel = 0; MAIL.tab = 'mail'
    initAudio(); tone(880, 0.08, 'triangle', 0.05); hideTip(); show('#mail', true); renderMail(); layoutMail(); mailLoad(); Q.emit('open:mail')
}
function closeMail() { if (MAIL.busy) return; show('#mail', false); show('#tip', false) }
function layoutMail() {
    if (!mailOpen()) return
    const w = $('#mailWin'), port = W < 620 && H > W
    w.classList.toggle('port', port); w.style.zoom = 1
    w.style.zoom = clamp(Math.min((W - 8) / w.offsetWidth, (H - 10) / w.offsetHeight), 0.5, 1.3).toFixed(3)
}
window.addEventListener('resize', () => { if (mailOpen()) { const p = $('#mailWin').classList.contains('port'); layoutMail(); if (p !== $('#mailWin').classList.contains('port')) renderMail() } })
// 信箱上方的分頁：郵件／BUG 回報（v1.1.1）
const mailTabs = () => `<div class="mtabs"><button class="mtab${MAIL.tab !== 'bug' ? ' on' : ''}" data-mtab="mail">📮 郵件</button><button class="mtab${MAIL.tab === 'bug' ? ' on' : ''}${BUG.unseen ? ' new' : ''}" data-mtab="bug">🐞 BUG 回報</button></div>`
function renderMail() {
    if (!mailOpen()) return
    if (MAIL.tab === 'bug') return bugRender()
    const L = MAIL.list, w = $('#mailWin'), port = w.classList.contains('port'), m = L && L.find((x) => x.id === MAIL.sel)
    // 左：信件列表
    let lh = '<div class="mleft"><div class="ml">'
    if (!L) lh += '<div class="mnone">載入中…</div>'
    else if (MAIL.err && !L.length) lh += `<div class="mnone">${MAIL.err}</div>`
    else if (!L.length) lh += '<div class="mnone">信箱是空的<small>營運的通知、補償與活動獎勵會寄到這裡</small></div>'
    else for (const x of L) {
        const att = x.items.length > 0, lost = x.kind === 'loot' && !mailLive(x) && !x.claimed, can = mailCan(x), lf = mailLeft(x)
        lh += `<button class="mrow${x.id === MAIL.sel ? ' on' : ''}${x.read ? '' : ' new'}${can ? ' att' : ''}${lost ? ' lost' : ''}" data-m="${x.id}">`
            + `<i class="menv${x.read ? ' rd' : ''}"></i><span class="mt"><b>${mailEsc(x.title)}</b><small>${mailEsc(x.sender)}・${mailDay(x.at)}${can && lf < Infinity ? `<em class="mexp${lf < 6 * 3600e3 ? ' hot' : ''}">⏳ ${lf >= 3600e3 ? Math.floor(lf / 3600e3) + ' 小時' : Math.max(1, Math.floor(lf / 60e3)) + ' 分'}</em>` : ''}</small></span>`
            + (lost ? '<span class="mclip got">已失效</span>' : att ? `<span class="mclip${x.claimed ? ' got' : ''}">${x.claimed ? '已領' : mailIco(x.items[0].k)}</span>` : '') + '</button>'
    }
    lh += '</div>'
    const nAtt = L ? L.filter(mailCan).length : 0, nDel = L ? L.filter((x) => x.read && (x.claimed || !x.items.length)).length : 0
    lh += `<div class="mfoot"><span>${L ? `共 ${L.length} 封` : ''}</span><button class="btn" data-all${nAtt && !MAIL.busy ? '' : ' disabled'}>全部領取${nAtt ? `（${nAtt}）` : ''}</button><button class="btn" data-clean${nDel && !MAIL.busy ? '' : ' disabled'}>刪除已讀</button></div>`
    if (ACCT.role === 'gm') lh += '<div class="mgm"><button class="btn" data-gm>✉ GM 寄信／發送紀錄</button></div>'
    lh += '</div>'
    // 右：內文
    let rh = '<div class="md">'
    if (!m) rh += `<div class="mnone">${L && L.length ? '選擇一封信來閱讀' : ''}</div>`
    else {
        if (port) rh += '<button class="mback" data-back>‹ 返回列表</button>'
        rh += `<div class="mhd"><b>${mailEsc(m.title)}</b></div>`
        const live = mailLive(m), lf = mailLeft(m), lost = (m.lost && m.lost.length ? m.lost : !live && !m.claimed ? m.items : [])
        rh += `<div class="mmeta"><span>寄件人</span><b>${mailEsc(m.sender)}</b><span>收件人</span><b>${mailEsc(save.name || m.to || '')}</b><span>寄送時間</span><b>${mailTime(m.at)}</b>`
            + (m.exp ? `<span>領取期限</span><b class="${m.claimed ? '' : live ? (lf < 6 * 3600e3 ? 'mexp hot' : 'mexp') : 'mexp dead'}">${mailTime(m.exp)}${m.claimed ? '' : live ? `（剩 ${mailLeftTxt(lf)}）` : '（已逾期）'}</b>` : '') + '</div>'
        rh += `<div class="mtext">${m.body ? mailEsc(m.body).replace(/\{\{item:([\w-]+):(\d+)\}\}/g, (_, k, e) => (ITEMS[k] ? mailEsc(instName({ k, e: +e })) : '裝備')) : '<i>（沒有內文）</i>'}</div>`
        if (m.items.length && live) rh += `<div class="matt"><div class="mat-t">附件<small>${m.claimed ? `已於 ${mailTime(m.claimed_at)} 領取` : '點一下看說明'}</small></div><div class="mslots${m.claimed ? ' got' : ''}">${m.items.map((it, i) => mailSlot(it, i)).join('')}</div></div>`
        else if (lost.length) rh += `<div class="matt lost"><div class="mat-t">附件<small>已於 ${mailTime(m.exp || m.expired_at)} 逾期，由驛站清除</small></div><div class="mslots got">${lost.map((it, i) => mailSlot(it, i, 'ml')).join('')}</div></div>`
        rh += '<div class="mbtns">'
        if (mailCan(m)) rh += `<button class="btn big" data-claim${MAIL.busy ? ' disabled' : ''}>${MAIL.busy ? '領取中…' : '領取附件'}</button>`
        const keep = mailCan(m)
        rh += `<button class="btn" data-del${MAIL.busy || keep ? ' disabled' : ''} title="${keep ? '附件領取之後才能刪除' : '刪除這封信'}">刪除</button></div>`
        if (mailCan(m)) rh += m.kind === 'loot' ? '<div class="mhint warn">背包放不下時，放得下的先領，其餘附件繼續留在信裡（期限不變）。<b>逾期未領取的附件將會消失。</b></div>'
            : m.kind === 'stall' ? '<div class="mhint">這是你在市集的資產，沒有領取期限。背包放不下時，放得下的先領，其餘繼續留在信裡。</div>'
            : '<div class="mhint">背包空間不夠時不會領取，附件會一直保留在信裡；整理背包後再領即可。</div>'
    }
    rh += '</div>'
    $('#mailBody').innerHTML = mailTabs() + `<div class="mmain${port ? (MAIL.view === 'read' && m ? ' read' : ' list') : ''}">${lh}${rh}</div>`
    const on = $('#mailBody .mrow.on'); if (on && !port) on.scrollIntoView({ block: 'nearest' })
    layoutMail()
}
function mailPick(id) {
    const m = MAIL.list && MAIL.list.find((x) => x.id === id); if (!m) return
    MAIL.sel = id; MAIL.view = 'read'; show('#tip', false); tone(760, 0.05, 'triangle', 0.04)
    if (!m.read) { m.read = true; mailCount(); OLA.rpc('mail_read', { p_id: id }).catch((e) => console.warn('mail read', e)) }
    renderMail()
}
const MAIL_WHY = { banned: '帳號已被停權。', nosave: '請先建立角色再領取。', none: '這封信的附件已經領過了。', stale: '存檔正在同步，請稍後再試一次。' }
// 領取：先把還沒上傳的進度送出去（伺服器要拿最新的存檔來放附件），再請伺服器放進背包
async function mailClaim(ids) {
    if (MAIL.busy || !ids.length) return
    MAIL.busy = true; show('#tip', false); renderMail()
    try {
        let r
        for (let tries = 0; tries < 2; tries++) {
            for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
            r = await OLA.rpc('mail_claim', { p_ids: ids, p_rev: ACCT.rev })
            if (r.ok || r.reason !== 'stale') break
            await acctSync(false) // 雲端的存檔比手上的新（例如在別的裝置玩過）：先同步再試一次
        }
        if (r.ok) {
            ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta(); refreshMenu(); renderGear(); renderForge()
            const got = new Map(r.got.map((g) => [g.id, g])), now = new Date().toISOString()
            for (const m of MAIL.list || []) {
                const g = got.get(m.id); if (!g) continue
                m.read = true
                if (Array.isArray(g.left) && g.left.length) m.items = g.left // 寄存信：放不下的附件留在信裡
                else { m.claimed = true; m.claimed_at = now; if (Array.isArray(g.left)) m.items = g.items }
            }
            mailCount()
            tone(523, 0.12, 'triangle', 0.09); tone(659, 0.12, 'triangle', 0.09, 0, 0.1); tone(988, 0.25, 'triangle', 0.09, 0, 0.2)
            gearToast('📮 領取成功：' + mailItTxt(r.got.flatMap((g) => g.items)) + (r.got.some((g) => g.items.some((it) => !MAIL_CUR[it.k])) ? '（已放進背包）' : ''))
            if (r.need > 0) setTimeout(() => gearToast(`背包空間不足：還需要 ${r.need} 格空位，放不下的附件仍保留在信裡，整理背包後再領取。`, true), 2700)
        } else if (r.reason === 'room') { tone(220, 0.2, 'sawtooth', 0.05); gearToast(`背包空間不足：還需要 ${r.need} 格空位。整理背包、存進倉庫或賣給商人後再領取，附件仍保留在信裡。`, true) }
        else { gearToast(MAIL_WHY[r.reason] || '領取失敗，請稍後再試。', true); if (r.reason === 'none') mailLoad() }
    } catch (e) { console.warn('mail claim', e); gearToast(noFn(e) ? '郵件系統還沒開放。' : '連不上伺服器，這次沒有領取（附件仍保留在信裡）。', true) }
    finally { MAIL.busy = false; renderMail(); mailPoll(true) }
}
async function mailDelete(ids, ask) {
    if (MAIL.busy || !ids.length || (ask && !confirm(ask))) return
    MAIL.busy = true; renderMail()
    try {
        const r = await OLA.rpc('mail_delete', { p_ids: ids })
        tone(420, 0.08, 'triangle', 0.05, -120)
        if (r.n) gearToast(`已刪除 ${r.n} 封郵件。`)
        if (r.kept) gearToast(`${r.kept} 封郵件的附件還沒領取，沒有刪除。`, true)
        if (ids.includes(MAIL.sel)) { MAIL.sel = 0; MAIL.view = 'list' }
    } catch (e) { console.warn('mail delete', e); gearToast('連不上伺服器，請稍後再試。', true) }
    finally { MAIL.busy = false; await mailLoad() }
}
{
    const box = $('#mail')
    const tipOf = (el) => { const m = MAIL.list && MAIL.list.find((x) => x.id === MAIL.sel); if (!m) return; const it = el.dataset.ml != null ? (m.lost && m.lost.length ? m.lost : m.items)[+el.dataset.ml] : m.items[+el.dataset.mt]; if (it) mailTip(it, el) }
    box.addEventListener('click', (e) => {
        const q = (sel) => e.target.closest(sel); let el
        initAudio()
        if ((el = q('[data-mtab]'))) { MAIL.tab = el.dataset.mtab; show('#tip', false); tone(700, 0.05, 'triangle', 0.04); if (MAIL.tab === 'bug') { BUG.view = BUG.view || 'list'; bugLoad() } renderMail(); return }
        if (MAIL.tab === 'bug') { bugClick(e, q); return }
        if ((el = q('[data-m]'))) mailPick(+el.dataset.m)
        else if ((el = q('[data-mt],[data-ml]'))) tipOf(el)
        else if (q('[data-back]')) { MAIL.view = 'list'; show('#tip', false); renderMail() }
        else if (q('[data-claim]')) mailClaim([MAIL.sel])
        else if (q('[data-all]')) mailClaim((MAIL.list || []).filter(mailCan).map((x) => x.id))
        else if (q('[data-del]')) mailDelete([MAIL.sel], '刪除這封信？刪除後無法復原。')
        else if (q('[data-clean]')) { const ids = (MAIL.list || []).filter((x) => x.read && (x.claimed || !x.items.length)).map((x) => x.id); mailDelete(ids, `刪除 ${ids.length} 封已讀的信？（附件還沒領的信不會被刪除）刪除後無法復原。`) }
        else if (q('[data-gm]')) { closeMail(); openGM('mail') }
        else if (e.target === box) closeMail()
        else show('#tip', false)
    })
    box.addEventListener('pointerover', (e) => { const el = e.target.closest('[data-mt],[data-ml]'); if (el && e.pointerType === 'mouse') tipOf(el) })
    box.addEventListener('pointerout', (e) => { if (e.target.closest('[data-mt],[data-ml]') && e.pointerType === 'mouse') show('#tip', false) })
    $('#btnMailClose').onclick = closeMail
    // 在回報表單裡打字時不要觸發遊戲按鍵（WASD、L 關信箱…）
    box.addEventListener('keydown', (e) => { if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) e.stopPropagation() })
    box.addEventListener('input', (e) => { if (e.target.id === 'bugT') BUG.title = e.target.value; else if (e.target.id === 'bugB') BUG.body = e.target.value })
    box.addEventListener('change', (e) => { if (e.target.id === 'bugF') { bugAddShots([...e.target.files]); e.target.value = '' } })
    $('#btnMail').onclick = () => (mailOpen() ? closeMail() : openMail())
}

// ───────────────────────── BUG 回報（v1.1.1） ─────────────────────────
// 信箱裡的第二個分頁。玩家填標題、說明、（選填）最多 2 張截圖送給營運；可以看到自己送過的回報、處理狀態與 GM 的回覆。
// 伺服器：bug_submit／bug_mine／bug_shot／bug_unseen（supabase/schema.sql 最後一段）。截圖先在這裡縮小壓縮（最長邊 1280px、WebP，不支援就 JPEG，每張 ≤ 280 KB）。
// 自動附帶：版本、職業、場景（城鎮＋最近的副本）、裝置類型（手機／電腦、系統、瀏覽器、畫面大小）。不收集其他個人資訊。
const BUG_ST = { open: ['待處理', '#e8c878'], ack: ['已確認', '#7fb4ff'], fixed: ['已修正', '#8fe08a'], dup: ['重複回報', '#a99f88'], invalid: ['無效回報', '#8a8169'] }
const BUG_WHY = { banned: '帳號已被停權。', title: '標題需要 2～40 個字。', body: '問題說明需要 5～1000 個字。', shot: '截圖格式不正確或檔案太大，請換一張再試。',
    many: '24 小時內最多送出 3 筆回報，請明天再來，或把問題補充在之前的回報裡。', open: '你還有 5 筆回報正在等待處理，處理之後才能再送出新的回報。', dup: '7 天內已經送出過相同標題的回報。' }
const BUG_HINT = '發現遊戲問題嗎？歡迎提供詳細說明及截圖。經確認的有效 BUG 回報，將依問題的重要程度給予獎勵。'
function bugInfo() {
    const ua = navigator.userAgent, ipad = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1, mob = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || ipad
    const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) || ipad ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '其他'
    const br = / Line\//.test(ua) ? 'LINE' : /FBAN|FBAV|Instagram/.test(ua) ? 'App 內建' : /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung' : /CriOS|Chrome\//.test(ua) ? 'Chrome' : /FxiOS|Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '其他'
    const L = BUG.last, d = L && DUNGEONS[L.dgi], df = d && d.diffs && d.diffs[L.dfi]
    const ago = L ? Math.max(1, Math.round((Date.now() - L.at) / 60000)) : 0
    return {
        v: `${BUILD}${BETA ? ' Beta' : ''}（v${CLIENT_V}）`,
        cls: CLASSES[clsOf(save.cls)].name + (jobOn() ? ` JOB ${jobRec(clsOf(save.cls)).lv}` : ''),
        scene: (state === 'town' ? '城鎮' : state) + (d ? `；最近的副本：${d.name}${df ? '・' + df.name : ''}（${ago} 分鐘前）` : ''),
        dev: `${mob ? '手機／平板' : '電腦'}・${os}・${br}・${innerWidth}×${innerHeight}`
    }
}
async function bugLoad() {
    BUG.err = ''
    try { BUG.list = await OLA.rpc('bug_mine'); BUG.unseen = 0; mailHud() }
    catch (e) { BUG.err = noFn(e) ? 'BUG 回報功能還沒開放。' : '連不上伺服器，請稍後再試。'; if (!BUG.list) BUG.list = [] }
    renderMail()
}
const bugEsc = (t) => mailEsc(t)
// 壓縮一張圖：最長邊 1280px 起，WebP（不支援就 JPEG）品質 0.8 起，超過 280 KB 就降品質、再縮小
async function bugShrink(file) {
    if (!file || !/^image\//.test(file.type)) throw new Error('type')
    if (file.size > 25e6) throw new Error('big')
    const img = await new Promise((res, rej) => { const u = URL.createObjectURL(file), im = new Image(); im.onload = () => { URL.revokeObjectURL(u); res(im) }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('decode')) }; im.src = u })
    let max = 1280, q = 0.8
    for (let t = 0; t < 8; t++) {
        const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight, 1)), w = Math.max(1, Math.round(img.naturalWidth * sc)), h = Math.max(1, Math.round(img.naturalHeight * sc))
        const c = document.createElement('canvas'); c.width = w; c.height = h; const cx = c.getContext('2d'); cx.fillStyle = '#000'; cx.fillRect(0, 0, w, h); cx.drawImage(img, 0, 0, w, h)
        let b = await new Promise((r) => c.toBlob(r, 'image/webp', q))
        if (!b || b.type !== 'image/webp') b = await new Promise((r) => c.toBlob(r, 'image/jpeg', q))
        if (b && b.size <= 280 * 1024) {
            const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(b) })
            return { mime: b.type, data, bytes: b.size, url: URL.createObjectURL(b), w, h }
        }
        if (q > 0.5) q -= 0.15; else max = Math.round(max * 0.75)
    }
    throw new Error('big')
}
async function bugAddShots(files) {
    if (BUG.busy) return
    const room = 2 - BUG.shots.length
    if (room <= 0) return gearToast('最多附加 2 張截圖。', true)
    if (files.length > room) gearToast(`最多附加 2 張截圖，只加入前 ${room} 張。`, true)
    BUG.busy = 'img'; renderMail()
    for (const f of files.slice(0, room)) {
        try { BUG.shots.push(await bugShrink(f)) } catch (e) { gearToast(e.message === 'type' ? '只能附加圖片檔。' : '這張圖片無法讀取或太大，請換一張。', true) }
    }
    BUG.busy = false; renderMail()
}
async function bugSubmit() {
    if (BUG.busy) return
    const t = BUG.title.trim().replace(/\s+/g, ' '), b = BUG.body.trim()
    if (t.length < 2 || t.length > 40) return gearToast(BUG_WHY.title, true)
    if (b.length < 5) return gearToast(BUG_WHY.body, true)
    BUG.busy = 'send'; renderMail()
    try {
        const r = await OLA.rpc('bug_submit', { p_title: t, p_body: b, p_info: bugInfo(), p_shots: BUG.shots.map((x) => ({ mime: x.mime, data: x.data })) })
        if (r.ok) {
            for (const x of BUG.shots) URL.revokeObjectURL(x.url)
            BUG.title = ''; BUG.body = ''; BUG.shots = []; BUG.view = 'read'; BUG.sel = r.id
            tone(660, 0.1, 'triangle', 0.07); tone(990, 0.2, 'triangle', 0.07, 0, 0.1); gearToast('🐞 回報已送出，謝謝你！處理結果會顯示在這裡。')
            BUG.busy = false; await bugLoad(); return
        }
        gearToast(BUG_WHY[r.reason] || '送出失敗，請稍後再試。', true)
    } catch (e) { console.warn('bug submit', e); gearToast(noFn(e) ? 'BUG 回報功能還沒開放。' : '連不上伺服器，這次沒有送出（內容還在，稍後再按一次送出）。', true) }
    BUG.busy = false; renderMail()
}
// 看自己回報的截圖（按需下載，只拿一次）
async function bugShotLoad(id, i) {
    const key = id + ':' + i; if (BUG.img[key]) return
    BUG.img[key] = 'load'
    try { const r = await OLA.rpc('bug_shot', { p_id: id, p_idx: i }); BUG.img[key] = r && r.data ? `data:${r.mime};base64,${r.data}` : 'err' } catch (e) { BUG.img[key] = 'err' }
    renderMail()
}
function bugRender() {
    const w = $('#mailWin'), port = w.classList.contains('port'), L = BUG.list, m = BUG.view === 'read' && L && L.find((x) => x.id === BUG.sel)
    let lh = '<div class="mleft"><div class="ml">'
    if (!L) lh += '<div class="mnone">載入中…</div>'
    else if (BUG.err && !L.length) lh += `<div class="mnone">${BUG.err}</div>`
    else if (!L.length) lh += '<div class="mnone">還沒有送出過回報<small>遇到問題時，按下面的「回報問題」告訴我們</small></div>'
    else for (const x of L) {
        const st = BUG_ST[x.state] || BUG_ST.open
        lh += `<button class="mrow${m && x.id === m.id ? ' on' : ''}${x.new ? ' new' : ''}" data-bug="${x.id}"><span class="bst" style="color:${st[1]}">${st[0]}</span>`
            + `<span class="mt"><b>${bugEsc(x.title)}</b><small>#${x.id}・${mailDay(x.at)}${x.reply ? '・有回覆' : ''}</small></span></button>`
    }
    lh += `</div><div class="mfoot"><span>${L ? `共 ${L.length} 筆` : ''}</span><button class="btn" data-bnew${BUG.busy ? ' disabled' : ''}>＋ 回報問題</button></div></div>`
    let rh = '<div class="md">'
    if (port) rh += '<button class="mback" data-bback>‹ 返回列表</button>'
    if (BUG.view === 'new') {
        const inf = bugInfo()
        rh += `<div class="bhint">${BUG_HINT}</div>`
        rh += `<label class="bl">標題<small>2～40 字</small></label><input id="bugT" class="field" maxlength="40" placeholder="例如：轉職後武器不見了" value="${bugEsc(BUG.title)}" autocomplete="off" enterkeyhint="next">`
        rh += `<label class="bl">問題說明<small>發生了什麼、在哪裡、做了什麼之後發生、能不能重現</small></label><textarea id="bugB" class="field" maxlength="1000" rows="5" placeholder="請盡量描述詳細，例如：在亡骨墓穴困難，打倒王之後裝備掉在棺材裡撿不到。">${bugEsc(BUG.body)}</textarea>`
        rh += '<label class="bl">截圖<small>選填，最多 2 張，送出前會自動壓縮</small></label><div class="bshots">'
        BUG.shots.forEach((x, i) => { rh += `<span class="bshot"><img src="${x.url}" alt=""><button class="bx" data-bdel="${i}" title="移除">✕</button><small>${Math.round(x.bytes / 1024)} KB</small></span>` })
        if (BUG.shots.length < 2) rh += `<label class="bshot add${BUG.busy ? ' dis' : ''}">${BUG.busy === 'img' ? '處理中…' : '＋ 加入截圖'}<input id="bugF" type="file" accept="image/*" multiple hidden${BUG.busy ? ' disabled' : ''}></label>`
        rh += `</div><div class="binfo">會自動附上：版本 ${bugEsc(inf.v)}・${bugEsc(inf.cls)}・${bugEsc(inf.scene)}・${bugEsc(inf.dev)}。不會收集其他個人資訊。</div>`
        rh += `<div class="mbtns"><button class="btn big" data-bsend${BUG.busy ? ' disabled' : ''}>${BUG.busy === 'send' ? '送出中…' : '送出回報'}</button></div>`
    } else if (m) {
        const st = BUG_ST[m.state] || BUG_ST.open
        rh += `<div class="mhd"><b>${bugEsc(m.title)}</b></div>`
        rh += `<div class="mmeta"><span>編號</span><b>#${m.id}</b><span>狀態</span><b style="color:${st[1]}">${st[0]}</b><span>回報時間</span><b>${mailTime(m.at)}</b></div>`
        rh += `<div class="mtext">${bugEsc(m.body)}`
        if (m.shots) {
            rh += '<div class="bshots">'
            for (let i = 0; i < m.shots; i++) { const u = BUG.img[m.id + ':' + i]; if (!u) bugShotLoad(m.id, i); rh += u && u.startsWith('data:') ? `<button type="button" class="bshot" data-bimg="${m.id}:${i}" title="點一下看大圖"><img src="${u}" alt=""></button>` : `<span class="bshot">${u === 'err' ? '讀取失敗' : '載入中…'}</span>` }
            rh += '</div>'
        }
        const inf = m.info || {}
        rh += `<div class="binfo">${['v', 'cls', 'scene', 'dev'].filter((k) => inf[k]).map((k) => bugEsc(inf[k])).join('・')}</div></div>`
        if (m.reply) rh += `<div class="breply"><div class="mat-t">GM 回覆<small>${mailTime(m.replied_at)}</small></div><div>${bugEsc(m.reply)}</div></div>`
        else rh += '<div class="mhint">營運團隊確認後會在這裡回覆；有效的回報會依重要程度用郵件寄送獎勵。</div>'
    } else rh += `<div class="mnone">${BUG_HINT}<small>按左下角的「回報問題」開始填寫</small></div>`
    rh += '</div>'
    $('#mailBody').innerHTML = mailTabs() + `<div class="mmain bug${port ? (BUG.view !== 'list' ? ' read' : ' list') : ''}">${lh}${rh}</div>`
    layoutMail()
}
// ── 圖片預覽（v1.1.1：BUG 回報截圖，玩家與 GM 共用）──
// 原本縮圖是 <a href="data:…" target="_blank">：瀏覽器禁止在新分頁開 data: 網址（點了沒反應），手機與安裝版也開不了新分頁。
// 改成遊戲內的預覽層：顯示伺服器存的完整圖片（縮圖只是同一張圖縮小顯示），保持比例；滾輪／雙指縮放、拖曳平移、點兩下切換、＋／－按鈕、✕ 或 Esc 關閉。
// 圖片仍是透過 bug_shot（本人或 GM 才拿得到）讀進來的 data:，不建立任何公開網址。
const IV = { el: null, img: null, s: 1, x: 0, y: 0, fit: 1, pts: new Map(), pinch: null, moved: 0, lastTap: 0 }
function ivApply() { const I = IV; I.img.style.transform = `translate(-50%, -50%) translate(${I.x}px, ${I.y}px) scale(${I.s})`; I.el.querySelector('.ivPct').textContent = Math.round(I.s * 100) + '%' }
function ivZoom(ns, px = 0, py = 0) { // px, py：相對畫面中心，以這一點為中心縮放
    const I = IV, lo = Math.min(I.fit, 1) * 0.5, hi = Math.max(I.fit * 6, 4); ns = Math.max(lo, Math.min(hi, ns))
    I.x = px - (px - I.x) * (ns / I.s); I.y = py - (py - I.y) * (ns / I.s); I.s = ns; if (ns <= I.fit + 1e-6) { I.x = 0; I.y = 0 } ivApply()
}
function ivFit() { const I = IV, st = I.el.querySelector('.ivStage').getBoundingClientRect(), w = I.img.naturalWidth || 1, h = I.img.naturalHeight || 1; I.fit = Math.min(st.width / w, st.height / h, 2); I.s = I.fit; I.x = I.y = 0; ivApply() }
function ivClose() { if (!IV.el || IV.el.classList.contains('hidden')) return; IV.el.classList.add('hidden'); IV.img.removeAttribute('src'); IV.pts.clear() }
function imgView(src, title) {
    if (!IV.el) {
        const el = document.createElement('div'); el.id = 'imgView'; el.className = 'hidden'
        el.innerHTML = '<div class="ivBar"><span class="ivT"></span><button type="button" class="btn" data-iv="out" title="縮小">－</button><span class="ivPct"></span><button type="button" class="btn" data-iv="in" title="放大">＋</button><button type="button" class="btn" data-iv="fit" title="符合畫面">符合畫面</button><button type="button" class="btn ivX" data-iv="x" title="關閉 (Esc)">✕ 關閉</button></div><div class="ivStage"><img alt="" draggable="false"></div><div class="ivHint">滾輪或雙指縮放・拖曳移動・點兩下放大／還原</div>'
        document.body.appendChild(el); IV.el = el; IV.img = el.querySelector('img')
        const stage = el.querySelector('.ivStage'), rel = (e) => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2] }
        el.addEventListener('click', (e) => { const b = e.target.closest('[data-iv]'); if (!b) return; const k = b.dataset.iv; if (k === 'x') ivClose(); else if (k === 'fit') ivFit(); else ivZoom(IV.s * (k === 'in' ? 1.4 : 1 / 1.4)) })
        stage.addEventListener('wheel', (e) => { e.preventDefault(); const [px, py] = rel(e); ivZoom(IV.s * Math.exp(-e.deltaY * 0.0015), px, py) }, { passive: false })
        stage.addEventListener('pointerdown', (e) => { stage.setPointerCapture(e.pointerId); IV.pts.set(e.pointerId, [e.clientX, e.clientY]); IV.moved = 0; if (IV.pts.size === 2) { const [a, b] = [...IV.pts.values()]; IV.pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: IV.s } } })
        stage.addEventListener('pointermove', (e) => {
            const p = IV.pts.get(e.pointerId); if (!p) return
            if (IV.pts.size >= 2 && IV.pinch) { IV.pts.set(e.pointerId, [e.clientX, e.clientY]); const [a, b] = [...IV.pts.values()], r = stage.getBoundingClientRect(); IV.moved += 10; ivZoom(IV.pinch.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / (IV.pinch.d || 1), (a[0] + b[0]) / 2 - r.left - r.width / 2, (a[1] + b[1]) / 2 - r.top - r.height / 2); return }
            const dx = e.clientX - p[0], dy = e.clientY - p[1]; IV.pts.set(e.pointerId, [e.clientX, e.clientY]); IV.moved += Math.abs(dx) + Math.abs(dy); IV.x += dx; IV.y += dy; ivApply()
        })
        const up = (e) => {
            if (!IV.pts.delete(e.pointerId)) return; if (IV.pts.size < 2) IV.pinch = null
            if (IV.pts.size || IV.moved > 8) return
            const now = performance.now(); if (now - IV.lastTap < 320) { IV.lastTap = 0; const [px, py] = rel(e); if (IV.s > IV.fit * 1.05) ivFit(); else ivZoom(Math.max(1, IV.fit * 2.5), px, py) } else IV.lastTap = now
        }
        stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up)
        // 預覽開著時：Esc 關閉、＋／－ 縮放，其他按鍵不傳給遊戲
        window.addEventListener('keydown', (e) => { if (IV.el.classList.contains('hidden')) return; e.stopImmediatePropagation(); if (e.code === 'Escape') { e.preventDefault(); ivClose() } else if (e.key === '+' || e.key === '=') ivZoom(IV.s * 1.4); else if (e.key === '-') ivZoom(IV.s / 1.4) }, true)
        window.addEventListener('resize', () => { if (!IV.el.classList.contains('hidden')) ivFit() })
    }
    IV.el.querySelector('.ivT').textContent = title || ''
    IV.el.classList.remove('hidden'); IV.img.onload = ivFit; IV.img.src = src; if (IV.img.complete && IV.img.naturalWidth) ivFit()
}
window.OL_imgView = imgView // GM 管理（src/gm-assets.js）也用同一個預覽
function bugClick(e, q) {
    let el
    if ((el = q('[data-bug]'))) { BUG.sel = +el.dataset.bug; BUG.view = 'read'; tone(760, 0.05, 'triangle', 0.04); renderMail() }
    else if (q('[data-bnew]')) { BUG.view = 'new'; renderMail(); setTimeout(() => { const t = $('#bugT'); if (t && !touchMode) t.focus() }, 30) }
    else if (q('[data-bback]')) { BUG.view = 'list'; renderMail() }
    else if ((el = q('[data-bimg]'))) { const u = BUG.img[el.dataset.bimg]; if (u && u.startsWith('data:')) imgView(u, '截圖') }
    else if ((el = q('[data-bdel]'))) { const x = BUG.shots.splice(+el.dataset.bdel, 1)[0]; if (x) URL.revokeObjectURL(x.url); renderMail() }
    else if (q('[data-bsend]')) bugSubmit()
    else if (e.target === $('#mail')) closeMail()
}

// ───────────────────────── GM 管理 ─────────────────────────
// 附件下拉選單：貨幣、道具、裝備（依品質；還沒開放的品質不列）、測試用裝備
function gmItemOptions() {
    let h = '<optgroup label="貨幣"><option value="gold">◉ 金幣</option><option value="dia">◆ 鑽石</option></optgroup><optgroup label="道具">'
    for (const k in ITEMS) { const I = ITEMS[k]; if (!I.slot && !I.test) h += `<option value="${k}">${I.name}</option>` }
    h += '</optgroup>'
    for (let q = 0; q <= LCFG.qmax; q++) {
        const ks = Object.keys(ITEMS).filter((k) => ITEMS[k].slot && !ITEMS[k].test && (ITEMS[k].q || 0) === q && !qLocked(k)); if (!ks.length) continue
        h += `<optgroup label="裝備・${RARITY[q][0]}">` + ks.map((k) => `<option value="${k}">${ITEMS[k].name}（${SLOT_NAME[ITEMS[k].slot]}${ITEMS[k].cls ? '・' + CLASSES[ITEMS[k].cls].name : ''}）</option>`).join('') + '</optgroup>'
    }
    if (BETA) h += '<optgroup label="測試用裝備（只在 Beta）">' + Object.keys(ITEMS).filter((k) => ITEMS[k].test).map((k) => `<option value="${k}">${ITEMS[k].name}</option>`).join('') + '</optgroup>'
    return h
}
const gmMax = (k) => (k === 'gold' ? 100000000 : k === 'dia' ? 1000000 : ITEMS[k] && (ITEMS[k].stack || LCFG.stack[k]) ? 9999 : 20)
const gmHud = () => show('#btnTownGM', !!(ACCT.ready && ACCT.role === 'gm' && v101On()))
function openGM(tab) {
    if (!ACCT.ready || ACCT.role !== 'gm') return
    if (tab) GMS.tab = tab
    if (GMS.tab !== 'players' && !v101On()) GMS.tab = 'players'
    GMS.confirm = null; GMS.rsConfirm = null; if (GMS.tab === 'restart') GMS.rs = null
    openInfo('營運管理', (body) => gmBuild(body))
    $('#info .box').scrollTop = 0
}
function gmBuild(body) {
    body = body || $('#infoBody'); body.innerHTML = ''
    const add = (par, tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt) e.textContent = txt; par.appendChild(e); return e }
    const stop = (el) => { el.onkeydown = (e) => e.stopPropagation(); return el } // 在輸入框打字時不要觸發遊戲按鍵（Enter 關視窗、WASD…）
    if (v101On()) return gmoShow(body, add, stop)
    gmPlayers(body, add, stop)
}
// 角色與停權（遊戲內分頁）：查玩家、設定角色、改名、停權
function gmPlayers(body, add, stop) {
    if (GMS.ax.plq) { GMS.q = GMS.ax.plq; GMS.ax.plq = null }
    const day = (t) => (t ? new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
    {
        const row = add(body, 'div', 'gmbar'), q = stop(add(row, 'input', 'field')); q.placeholder = '搜尋名稱或信箱'; q.maxLength = 60; q.value = GMS.q
        const go = add(row, 'button', 'btn', '搜尋'), list = add(body, 'div', 'gmlist')
        const load = async () => {
            GMS.q = q.value.trim(); list.textContent = '載入中…'
            let rows; try { rows = await OLA.rpc('gm_list_players', { p_search: GMS.q, p_limit: 50, p_offset: 0 }) } catch (e) { list.textContent = '載入失敗：' + e.message; return }
            list.textContent = ''; if (!rows.length) add(list, 'div', 'hint', '找不到玩家')
            for (const r of rows) {
                const me = r.id === ACCT.user.id, d = add(list, 'div', 'gmrow' + (r.banned ? ' ban' : ''))
                const t = add(d, 'div', 'txt'); add(t, 'b', '', (r.name || '（尚未建立角色）') + (me ? '（你）' : '')); add(t, 'span', '', r.email || '訪客（未綁定 Google）')
                add(t, 'small', '', `◉ ${r.gold == null ? 0 : r.gold}　討伐 ×${r.wins || 0}　最後上線 ${day(r.last_seen)}　存檔 ${day(r.updated_at)}`)
                const sel = add(d, 'select', 'field'); for (const k in ROLE_NAME) { const o = add(sel, 'option', '', ROLE_NAME[k]); o.value = k }
                sel.value = r.role; sel.disabled = me
                sel.onchange = async () => { if (!confirm(`把「${r.name || r.email || '這個帳號'}」從${ROLE_NAME[r.role]}改成${ROLE_NAME[sel.value]}？
${sel.value === 'gm' ? 'GM 可以使用營運管理的所有功能。' : sel.value === 'tester' ? '測試玩家可以進入測試中的內容；在正式站不能使用玩家市場。' : ''}`)) { sel.value = r.role; return } try { await OLA.rpc('gm_set_role', { p_user: r.id, p_role: sel.value }); r.role = sel.value; acctNote(`已將 ${r.name || r.email} 設為${ROLE_NAME[r.role]}（對方重新整理後生效）`, 4000) } catch (e) { sel.value = r.role; acctNote('設定失敗：' + e.message) } }
                if (v101On()) { const mb = add(d, 'button', 'btn', '寄信'); mb.onclick = () => { GMS.to = { id: r.id, name: r.name || '（尚未建立角色）', email: r.email || '' }; GMS.all = false; GMS.tab = 'mail'; gmBuild(); $('#info .box').scrollTop = 0 } }
                if (v101On()) { const pf = add(d, 'button', 'btn', '檔案'); pf.onclick = () => { GMS.ax.pu = { id: r.id, name: r.name || '（尚未建立角色）' }; GMS.tab = 'profile'; gmBuild(); $('#info .box').scrollTop = 0 } }
                if (v101On()) { const ab = add(d, 'button', 'btn', '資產'); ab.onclick = () => { GMS.ax.user = { id: r.id, name: r.name || '（尚未建立角色）' }; GMS.tab = 'assets'; gmBuild(); $('#info .box').scrollTop = 0 } }
                const rn = add(d, 'button', 'btn', '改名')
                rn.onclick = async () => {
                    const v = prompt(`把「${r.name || r.email}」改成：`, r.name || ''); if (v == null) return
                    const c = OLNames.check(v); if (!c.ok) { acctNote(c.msg); return }
                    try { const x = await OLA.rpc('gm_rename', { p_user: r.id, p_name: c.name }); if (!x.ok) { acctNote(NAME_WHY[x.reason] || '改名失敗'); return } acctNote(`已改名為「${x.name}」`, 4000); load() } catch (e) { acctNote('改名失敗：' + e.message) }
                }
                const b = add(d, 'button', 'btn', r.banned ? '解除停權' : '停權'); b.disabled = me
                b.onclick = async () => { if (!r.banned && !confirm(`確定停權 ${r.name || r.email}？\n停權後對方無法進入遊戲，進度會保留。`)) return; try { await OLA.rpc('gm_set_banned', { p_user: r.id, p_banned: !r.banned }); load() } catch (e) { acctNote('設定失敗：' + e.message) } }
            }
        }
        go.onclick = load; q.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') load() }
        add(body, 'div', 'hint', '測試玩家可以進入測試中的內容；GM 另外可以使用這個面板。')
        load()
    }
}
// 資產／異常／回收／經濟（v1.0.5）：畫面程式在 src/gm-assets.js，GM 第一次點開這幾個分頁時才下載——一般玩家不會載入，也不會多發請求
const GMX_TABS = { assets: 1, flags: 1, recall: 1, econ: 1, bugs: 1, stalls: 1 }
let gmxP = null
const gmxLoad = () => gmxP || (gmxP = new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = GMX_SRC
    sc.onload = () => (window.OL_GMX ? res(window.OL_GMX) : rej(new Error('empty'))); sc.onerror = () => { gmxP = null; sc.remove(); rej(new Error('load')) }
    document.head.appendChild(sc)
}))
const GMO_SRC = GMX_SRC.replace(/gm-assets.js/, 'gm-ops.js')
let gmoP = null
const gmoLoad = () => gmoP || (gmoP = new Promise((res, rej) => {
    const sc = document.createElement('script'); sc.src = GMO_SRC
    sc.onload = () => (window.OL_GMO ? res(window.OL_GMO) : rej(new Error('empty'))); sc.onerror = () => { gmoP = null; sc.remove(); rej(new Error('load')) }
    document.head.appendChild(sc)
}))
function gmoShow(body, add, stop) {
    const tab = GMS.tab, hold = add(body, 'div', 'hint', '載入中…')
    Promise.all([gmoLoad(), GMX_TABS[tab] ? gmxLoad() : null]).then(([M]) => {
        if (!hold.isConnected || GMS.tab !== tab) return
        hold.remove()
        M.shell(body, { tab, host: 'game', legacy: { players: (b) => gmPlayers(b, add, stop), mail: (b) => gmCompose(b, add, stop), log: (b) => gmLog(b, add), restart: (b) => gmRestart(b, add, stop) }, add, stop, rpc: OLA.rpc, note: acctNote, st: GMS.ax, items: ITEMS, rarity: RARITY, roles: ROLE_NAME, me: ACCT.user.id, lgPing, classes: Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, c.name])), tf: TFC, forms: FORMK.filter((k) => !FORMS[k].perm).map((k) => [k, FORMS[k].name]),
            // GM 供應攤：GM 目前在村裡的位置（腳底換算成攤位腳底，和玩家選位相同）、客戶端的位置預檢、布棚名稱
            stall: { pos: () => (state === 'town' && T.p ? [Math.round(T.p.x), Math.round(T.p.y) + 58] : null), spot: (x, y) => (STALL.cfg ? STALL_SPOT[stallSpot(x, y)] || '' : '（進城並打開擺攤後才能預檢位置）'), tints: STALL_TINT_N, stack: (k) => ITEMS[k] && ITEMS[k].stack },
            dungeons: DUNGEONS.map((d) => ({ id: d.id, name: d.name, diffs: (d.diffs || []).map((x) => x.name) })),
            go: (t, top) => { const bx = $('#info .box'), y = bx.scrollTop, ch = GMS.tab !== t; GMS.tab = t; gmBuild(); bx.scrollTop = ch || top ? 0 : y },
            mail: (to, title, body) => { GMS.to = to; GMS.all = false; GMS.title = title; GMS.body = body; GMS.tab = 'mail'; GMS.confirm = null; gmBuild(); $('#info .box').scrollTop = 0 } }) // BUG 回報 → 寄信（獎勵用一般郵件附件）
    }).catch(() => { if (hold.isConnected) hold.textContent = '載入失敗，請檢查網路後再點一次分頁。' })
}
// 寄送郵件：收件對象 → 寄件人、標題、內容 → 附件 → 預覽確認 → 發送
function gmCompose(body, add, stop) {
    const wrap = add(body, 'div', 'gmmail')
    if (GMS.confirm) return gmConfirm(wrap, add)
    add(wrap, 'div', 'gml', '收件對象')
    const seg = add(wrap, 'div', 'gmseg')
    for (const [all, t] of [[false, '指定玩家'], [true, '全體玩家']]) { const b = add(seg, 'button', 'gmtab' + (GMS.all === all ? ' on' : ''), t); b.onclick = () => { GMS.all = all; gmBuild() } }
    if (GMS.all) add(wrap, 'div', 'gmnote warn', '寄給目前所有帳號（包含離線玩家；寄出之後才註冊的帳號不會收到）。' + (V101_PUBLIC ? '' : '郵件功能公開前，一般玩家要等公開後才看得到信。'))
    else if (GMS.to) {
        const c = add(wrap, 'div', 'gmto'); add(c, 'b', '', GMS.to.name); add(c, 'span', '', GMS.to.email)
        const x = add(c, 'button', 'btn', '更換'); x.onclick = () => { GMS.to = null; gmBuild() }
    } else {
        const row = add(wrap, 'div', 'gmbar'), q = stop(add(row, 'input', 'field')); q.placeholder = '搜尋收件人（名稱或信箱）'; q.maxLength = 60
        const go = add(row, 'button', 'btn', '搜尋'), res = add(wrap, 'div', 'gmpick')
        const find = async () => {
            res.textContent = '搜尋中…'
            let rows; try { rows = await OLA.rpc('gm_list_players', { p_search: q.value.trim(), p_limit: 8, p_offset: 0 }) } catch (e) { res.textContent = '搜尋失敗：' + e.message; return }
            res.textContent = ''; if (!rows.length) add(res, 'div', 'hint', '找不到玩家')
            for (const r of rows) { const b = add(res, 'button', 'gmpk'); add(b, 'b', '', r.name || '（尚未建立角色）'); add(b, 'span', '', r.email || '訪客'); b.onclick = () => { GMS.to = { id: r.id, name: r.name || '（尚未建立角色）', email: r.email || '' }; gmBuild() } }
        }
        go.onclick = find; q.onkeydown = (e) => { e.stopPropagation(); if (e.code === 'Enter') find() }
    }
    const fld = (label, el, max, key) => {
        const l = add(wrap, 'div', 'gml', label), cnt = add(l, 'small', ''); wrap.appendChild(el); stop(el)
        el.maxLength = max; el.value = GMS[key]; const upd = () => { GMS[key] = el.value; cnt.textContent = `${Array.from(el.value).length} / ${max}` }; el.oninput = upd; upd()
        return el
    }
    const snd = fld('寄件人', document.createElement('input'), 20, 'sender'); snd.className = 'field'; snd.placeholder = '奧蘭德營運團隊（空白 = 預設）'
    const ttl = fld('標題', document.createElement('input'), 40, 'title'); ttl.className = 'field'; ttl.placeholder = '例如：維修補償、活動獎勵'
    const ta = fld('內容', document.createElement('textarea'), 1000, 'body'); ta.className = 'field'; ta.rows = 5; ta.placeholder = '信件內容（可以換行）'
    const al = add(wrap, 'div', 'gml', '附件'); add(al, 'small', '', `${GMS.items.length} / 10`)
    const ar = add(wrap, 'div', 'gmadd')
    const sel = add(ar, 'select', 'field'); sel.innerHTML = gmItemOptions(); sel.value = GMS.pick
    const num = stop(add(ar, 'input', 'field')); num.type = 'number'; num.min = 1; num.inputMode = 'numeric'; num.value = GMS.num
    const ab = add(ar, 'button', 'btn', '加入')
    const hint = add(wrap, 'div', 'gmnote')
    const upd = () => { GMS.pick = sel.value; num.max = gmMax(sel.value); hint.textContent = `一次最多 ${gmMax(sel.value).toLocaleString()}${MAIL_CUR[sel.value] ? '' : ITEMS[sel.value] && ITEMS[sel.value].slot ? ' 件（每件佔一格背包）' : ' 個'}` }
    sel.onchange = () => { upd(); if (!MAIL_CUR[sel.value]) { num.value = 1; GMS.num = 1 } }; num.oninput = () => { GMS.num = num.value }; upd()
    ab.onclick = () => {
        const k = sel.value, n = Math.floor(+num.value)
        if (!(n >= 1)) return acctNote('數量至少 1')
        const cur = GMS.items.find((x) => x.k === k), tot = (cur ? cur.n : 0) + n
        if (tot > gmMax(k)) return acctNote(`${mailItName(k)} 一封信最多 ${gmMax(k).toLocaleString()}`)
        if (!cur && GMS.items.length >= 10) return acctNote('附件最多 10 種')
        if (cur) cur.n = tot; else GMS.items.push({ k, n })
        tone(760, 0.05, 'triangle', 0.04); gmBuild()
    }
    const list = add(wrap, 'div', 'gmatt')
    if (!GMS.items.length) add(list, 'div', 'hint', '沒有附件（純通知信）')
    GMS.items.forEach((it, i) => {
        const r = add(list, 'div', 'gmit'); r.innerHTML = mailSlot(it, i, 'x') + `<span style="color:${mailItCol(it.k)}">${mailEsc(mailItName(it.k))}</span><b>×${it.n.toLocaleString()}</b>`
        const x = add(r, 'button', 'btn', '移除'); x.onclick = () => { GMS.items.splice(i, 1); gmBuild() }
    })
    const go = add(wrap, 'button', 'btn big', '預覽並確認'); go.disabled = GMS.sending
    go.onclick = async () => {
        if (!GMS.all && !GMS.to) return acctNote('請先選擇收件人')
        if (!GMS.title.trim()) return acctNote('請輸入標題')
        go.disabled = true
        try { const sc = await OLA.rpc('gm_mail_scope', { p_target: GMS.all ? 'all' : 'one', p_user: GMS.all ? null : GMS.to.id }); GMS.confirm = { n: sc.n, name: sc.name, email: sc.email, ok: false }; gmBuild(); $('#info .box').scrollTop = 0 }
        catch (e) { go.disabled = false; acctNote(noFn(e) ? '伺服器還沒有郵件功能（資料庫尚未更新）' : '查詢收件範圍失敗：' + e.message) }
    }
}
function gmConfirm(wrap, add) {
    const C = GMS.confirm
    add(wrap, 'div', 'gmchk-t', '請確認寄送內容')
    const box = add(wrap, 'div', 'gmchk' + (GMS.all ? ' all' : ''))
    const line = (k, v, cls) => { const r = add(box, 'div', 'gmkv' + (cls ? ' ' + cls : '')); add(r, 'span', '', k); const b = add(r, 'b', ''); b.textContent = v; return b }
    line('收件範圍', GMS.all ? `全體玩家：目前 ${C.n.toLocaleString()} 個帳號（含離線玩家）` : `指定玩家：${C.name || '（尚未建立角色）'}${C.email ? '（' + C.email + '）' : ''}`, GMS.all ? 'hot' : '')
    line('寄件人', GMS.sender.trim() || '奧蘭德營運團隊')
    line('標題', GMS.title.trim())
    const bd = add(box, 'div', 'gmbody'); bd.textContent = GMS.body.trim() || '（沒有內文）'
    const at = add(box, 'div', 'gmkv'); add(at, 'span', '', '附件')
    const ab = add(at, 'div', 'gmatt2'); if (!GMS.items.length) add(ab, 'b', '', '無')
    for (const [i, it] of GMS.items.entries()) { const r = add(ab, 'div', 'gmit'); r.innerHTML = mailSlot(it, i, 'x') + `<span style="color:${mailItCol(it.k)}">${mailEsc(mailItName(it.k))}</span><b>×${it.n.toLocaleString()}</b>` }
    if (GMS.all && GMS.items.length) add(box, 'div', 'gmnote warn', `每位玩家各得一份；全體合計 ${GMS.items.map((it) => mailItName(it.k) + ' ×' + (it.n * C.n).toLocaleString()).join('、')}`)
    add(box, 'div', 'gmnote', '寄出後無法收回或修改；玩家領取後道具直接進背包。')
    const ck = add(wrap, 'label', 'gmck'), cb = add(ck, 'input', ''); cb.type = 'checkbox'; cb.checked = C.ok; add(ck, 'span', '', GMS.all ? `我已確認：寄給全體 ${C.n.toLocaleString()} 個帳號，附件內容正確` : '我已確認收件人與附件內容正確')
    const row = add(wrap, 'div', 'gmbtns'), back = add(row, 'button', 'btn', '返回修改'), send = add(row, 'button', 'btn big', GMS.all ? '確認群發' : '確認發送')
    send.disabled = !C.ok || GMS.sending; cb.onchange = () => { C.ok = cb.checked; send.disabled = !C.ok || GMS.sending }
    back.onclick = () => { GMS.confirm = null; gmBuild() }
    send.onclick = async () => {
        if (GMS.sending || !C.ok) return
        GMS.sending = true; send.disabled = true; send.textContent = '發送中…'
        try {
            const r = await OLA.rpc('gm_mail_send', { p_target: GMS.all ? 'all' : 'one', p_user: GMS.all ? null : GMS.to.id, p_sender: GMS.sender.trim(), p_title: GMS.title.trim(), p_body: GMS.body.trim(), p_items: GMS.items })
            acctNote(`📮 已寄出「${GMS.title.trim()}」給 ${r.n.toLocaleString()} 位玩家`, 5000); tone(988, 0.2, 'triangle', 0.07)
            Object.assign(GMS, { confirm: null, title: '', body: '', items: [], tab: 'log', log: null })
            if (state === 'town') mailPoll(true)
        } catch (e) { acctNote('寄送失敗：' + e.message, 8000) }
        finally { GMS.sending = false; gmBuild(); $('#info .box').scrollTop = 0 }
    }
}
// 發送紀錄：每一批的收件範圍、人數、已讀／已領取
function gmLog(body, add) {
    const list = add(body, 'div', 'gmlog')
    const render = () => {
        list.textContent = ''
        if (!GMS.log) { add(list, 'div', 'hint', '載入中…'); return }
        if (!GMS.log.length) add(list, 'div', 'hint', '還沒有寄過信')
        for (const b of GMS.log) {
            const d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
            add(sm, 'span', 'dt', mailTime(b.at)); add(sm, 'b', '', b.title)
            add(sm, 'span', 'to' + (b.target === 'all' ? ' all' : ''), b.target === 'all' ? `全體 ${b.n} 人` : (b.target_name || '玩家'))
            const st = add(d, 'div', 'gmst'); st.textContent = `寄件人 ${b.sender}・由 ${b.gm} 寄出・已讀 ${b.read} / ${b.n}・已領取 ${b.items.length ? b.claimed + ' / ' + b.n : '（沒有附件）'}`
            if (b.items.length) { const a = add(d, 'div', 'gmatt2'); for (const [i, it] of b.items.entries()) { const r = add(a, 'div', 'gmit'); r.innerHTML = mailSlot(it, i, 'x') + `<span style="color:${mailItCol(it.k)}">${mailEsc(mailItName(it.k))}</span><b>×${it.n.toLocaleString()}</b>` } }
            const bd = add(d, 'div', 'gmbody'); bd.textContent = b.body || '（沒有內文）'
        }
        if (GMS.log.length && !GMS.logEnd) { const more = add(list, 'button', 'btn', '載入更多'); more.onclick = () => load(GMS.log.length) }
    }
    const load = async (off) => {
        try { const r = await OLA.rpc('gm_mail_log', { p_limit: 30, p_offset: off }); GMS.log = (off ? GMS.log : []).concat(r); GMS.logEnd = r.length < 30 }
        catch (e) { GMS.log = GMS.log || []; acctNote(noFn(e) ? '伺服器還沒有郵件功能（資料庫尚未更新）' : '載入失敗：' + e.message) }
        if (list.isConnected) render()
    }
    render(); load(0)
}
if (OLA) {
    OLA.onChange((u) => { // 登出、登入失效，或在另一個分頁登入／登出
        if (!u) { if (ACCT.user) acctDrop() }
        else if (!ACCT.user || ACCT.user.id !== u.id) { if (ACCT.user) acctDrop(); if (state !== 'menu') toMenu(); acctSync(false) }
    })
    // 離開頁面前把還沒上傳的進度送出去；回到頁面時看看別的裝置有沒有更新
    const flush = () => { if (ACCT.dirty && ACCT.ready) cloudPush(true) }
    // 訪客跨瀏覽器接續：這裡產生的接續單還沒結束時，定時確認角色是不是已經移到瀏覽器（只在登入畫面與城鎮；平常沒有接續單就不會發出請求）
    setInterval(() => { if (HO_ON && OLA.hoPending && !document.hidden && (state === 'menu' || state === 'town')) OLA.hoCheck().catch(() => { }) }, 15000)
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else if (ACCT.user && !ACCT.dirty && !ACCT.busy && (state === 'menu' || state === 'town') && performance.now() - (ACCT.pulled || 0) > 30000) { ACCT.pulled = performance.now(); acctSync(false) } })
    window.addEventListener('pagehide', flush)
    OLA.init().then((r) => {
        LG.boot = false
        if (r.error) acctNote('登入沒有完成：' + r.error, 8000)
        if (r.linked) acctNote('✅ 已綁定 Google 帳號。角色與進度都在，之後換手機或電腦用 Google 登入就能繼續玩。', 9000)
        if (r.linkConflict) setTimeout(linkConflict, 300)
        if (HO_ON) { // 訪客跨瀏覽器接續
            if (r.hoResume && r.hoResume.ok) { HO.claimed = true; hoAfterClaim() }
            else if (r.go && hoUiGet() && hoUiGet().code === r.go && OLA.hoPending) { OLA.dropGo(); setTimeout(() => hoOpen(true), 600) } // 連結在產生它的同一個瀏覽器裡被打開（App 沒有換到外部瀏覽器）：回到驗證碼畫面
            else if (r.go && !r.signedIn) setTimeout(() => hoClaimUI(r.go), 600)
            else if ((r.ho === 'open' || r.ho === 'wait') && hoUiGet()) setTimeout(() => hoOpen(true), 600)
        }
        if (OLA.user) acctSync(!!r.signedIn); else { if (ACCT.user) acctDrop(); acctUI() }
    })
}
$('#lgNews').onclick = openNews
$('#lgMute').onclick = () => { initAudio(); setMute(!save.mute); acctUI() }
$('#lgVer').textContent = BETA ? 'v' + BUILD + ' 測試版' : NEWS.length ? 'v' + NEWS[0].v : ''
acctUI()

// ───────────────────────── 全服重啟（GM 排定；狀態由伺服器管理） ─────────────────────────
// GM 在「GM 管理 → 全服重啟」排定幾分鐘後重啟（supabase/schema.sql「全服重啟」）。狀態只存在伺服器：
//   用戶端開頁、每 45 秒（最後 5 分鐘每 15 秒）、回到前景、恢復連線時呼叫 restart_state；GM 排定／取消時另外透過大廳連線送一個「去問伺服器」的訊號
//   （只是提醒大家立刻再查一次，內容一律以伺服器為準；沒收到的人最慢 45 秒後也會查到）。倒數用伺服器時間校正，不受這台裝置的時鐘影響。
//   頻道：正式站 'prod'、測試站（/beta/）'beta'，互不影響。
// 倒數期間：上方一直顯示倒數條（不擋操作）；公告視窗可以關（戰鬥中縮成小卡片、不暫停），點倒數條可以再看；剩 lock 秒（預設 12 分鐘）起暫停出征。
// 歸零（rsFire）：停止操作 → 戰鬥中的場次照「撤退」結算（已打倒終局王的照通關結算），走原本的結算／檢查點／補結算機制（同一場伺服器只結算一次）
//   → 把還沒上傳的存檔送出 → 清掉遊戲頁的快取並用新的網址重新載入（繞過 Service Worker 與 CDN 的舊快取）→ 回到登入畫面（登入狀態保留在這台裝置）。
// 重新載入後版本仍然低於伺服器要求（rsOutdated）：擋住操作，等新版上線後自動再載入一次。伺服器同時會擋掉舊版的出征、交易與強化（_rs_stale）。
const CLIENT_V = (() => { const s = document.querySelector('script[src*="game.js?v="]'); return s ? parseInt(new URL(s.src).searchParams.get('v'), 10) || 0 : 0 })()
const RS_KEY = 'oldland-survivors-rs'
const RS_MARKS = [1800, 900, 600, 300, 180, 60, 30, 10] // 倒數提醒（秒）
const RS = { ch: BETA ? 'beta' : 'prod', gen: null, minV: 0, lock: 300, next: null, skew: 0, busy: false, again: false, last: 0, fails: 0, timer: 0, firing: false, wait: false, pass: false, off: false, marks: {}, full: 0, miniT: 0, sec: -1 }
if (/[?&]rs=/.test(location.search)) history.replaceState(null, '', location.pathname) // 重啟後重新載入用的網址參數不用留著
const rsOn = () => !!OLA && !RS.off
const rsLeft = () => (RS.next ? (RS.next.at - Date.now() - RS.skew) / 1000 : Infinity)
const rsLocked = () => rsOn() && !!RS.next && rsLeft() <= RS.lock // 停止副本入場：重啟前 RS.lock 秒起（GM 每次排定時設定，0 = 不提前限制；和伺服器 _rs_lock 同一個值）
const rsInBattle = () => !!G && !G.demo && (!!BATTLE_ST[state] || state === 'watch')
const rsFmt = (s) => { s = Math.max(0, Math.ceil(s)); const h = (s / 3600) | 0, m = ((s % 3600) / 60) | 0; return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') }
const rsSpan = (t) => (t >= 60 ? Math.round(t / 60) + ' 分鐘' : t + ' 秒')
const rsClock = (ms) => new Date(ms).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })
const rsNext = (x) => (x && typeof x.at === 'number' ? { id: x.id, at: x.at, reason: cleanText(x.reason, 80), msg: String(x.msg || '').slice(0, 500).trim() } : null)
const rsAsk = () => OLA.rpc('restart_state', { p_ch: RS.ch }, { pub: true })
async function rsPoll() {
    clearTimeout(RS.timer)
    if (!rsOn() || RS.firing) return
    if (RS.busy) { RS.again = true; return }
    const gap = 3000 - (performance.now() - RS.last) // 最快 3 秒查一次（大廳訊號任何人都能送，不能讓它變成洗請求的工具）
    if (RS.last && gap > 0) { RS.timer = setTimeout(rsPoll, gap); return }
    RS.busy = true; RS.again = false; RS.last = performance.now()
    let r = null
    try { const t0 = Date.now(); r = await rsAsk(); if (r && typeof r.now === 'number') RS.skew = r.now - (t0 + Date.now()) / 2; RS.fails = 0 }
    catch (e) { if (noFn(e)) { RS.off = true; RS.next = null } else RS.fails++ } // 伺服器還沒有這個功能（資料庫尚未更新）：先不啟用，之後再問
    RS.busy = false
    if (RS.firing) return
    if (r && typeof r.gen === 'number') { RS.off = false; rsApply(r) } else rsTick()
    if (!RS.firing) RS.timer = setTimeout(() => { RS.off = false; rsPoll() }, RS.off ? 600000 : RS.again ? 300 : RS.fails ? Math.min(60000, 5000 * RS.fails) : rsLeft() < 330 || OPS.mode === 'emergency' ? 15000 : 45000)
}
// 營運狀態（伺服器強制執行：全服緊急維護、局部功能暫停）。這裡只負責讓玩家知道發生什麼事；被擋的操作伺服器會回 reason 'ops'
const OPS = { mode: 'normal', pause: [], msg: '' }
const OPS_FEAT = { dungeon: '出征', market: '玩家市場', enhance: '強化', mail: '信件領取', shop: '商店' }
const opsWhy = () => OPS.mode === 'emergency' ? '伺服器緊急維護中，暫時無法進行遊戲操作。' : (OPS.pause.length ? '暫停中：' + OPS.pause.map((p) => OPS_FEAT[p] || (String(p).startsWith('dg:') ? '部分副本入場' : p)).join('、') + '。' : '這項功能暫停中。') + (OPS.msg ? OPS.msg : '請稍後再試。')
function opsApply(o) {
    if (!o || typeof o !== 'object') return
    const was = OPS.mode
    OPS.mode = o.mode === 'emergency' ? 'emergency' : 'normal'; OPS.pause = Array.isArray(o.pause) ? o.pause.map(String) : []; OPS.msg = String(o.msg || '').slice(0, 300).trim()
    if (OPS.mode === 'emergency' && !RS.firing && !RS.wait && !RS.pass) { rsBlock('伺服器緊急維護中', OPS.msg || '營運團隊正在處理問題，暫時無法進行遊戲操作。', '你的進度保存在伺服器。維護結束後這個畫面會自動關閉。'); show('#rsReload', false); show('#rsGM', ACCT.role === 'gm') }
    else if (OPS.mode !== 'emergency' && was === 'emergency') { if (!RS.firing && !RS.wait) show('#rsBlock', false); RS.pass = false; acctNote('✅ 緊急維護已結束，可以繼續遊戲。', 6000) }
}
function rsApply(r) {
    opsApply(r.ops)
    const lk = r.next && typeof r.next.lock === 'number' ? r.next.lock : r.lock; RS.lock = typeof lk === 'number' && lk >= 0 ? lk : 720; RS.minV = r.min_v | 0 // 停止入場秒數：這次重啟的設定（0 也是有效值）
    if (RS.gen === null) { // 這次開頁第一次問到：記下開頁時的世代，之後每個請求都帶著（伺服器用它分辨重啟後有沒有重新載入）
        RS.gen = r.gen; OLA.client = `${RS.ch}.${CLIENT_V}.${RS.gen}`
        let back = false; try { back = !!sessionStorage.getItem(RS_KEY) } catch (_) { }
        if (RS.minV > CLIENT_V) rsOutdated()
        else if (back) { try { sessionStorage.removeItem(RS_KEY); sessionStorage.removeItem(RS_KEY + '-n') } catch (_) { } setTimeout(() => acctNote('✅ 伺服器重啟完成，已載入最新版本。', 7000), 800) }
    } else if (r.gen > RS.gen) return rsFire(true) // 重啟已經執行了（這台裝置剛從背景／休眠／斷線回來）
    else if (RS.wait && RS.minV <= CLIENT_V) rsUnwait()
    const old = RS.next, n = rsNext(r.next)
    RS.next = n
    if (n && (!old || old.id !== n.id)) rsAnnounce(!!old)
    else if (n && old) n.told = old.told
    else if (!n && old) rsCancelled()
    RS.sec = -1; rsTick()
}
// 新的重啟公告（changed：原本的倒數被改時間）
function rsAnnounce(changed) {
    const n = RS.next; RS.full = 0
    const txt = `📢 伺服器將在 ${rsSpan(Math.max(1, Math.round(rsLeft())))}後重啟${changed ? '（時間已更新）' : ''}：${n.reason}`
    if (state === 'town') chatLine('warn', '', txt)
    if (rsInBattle() && state !== 'watch') banner('伺服器重啟公告')
    tone(660, 0.18, 'triangle', 0.07); tone(880, 0.25, 'triangle', 0.07, 0, 0.2)
    rsCard(true)
}
function rsCard(auto) {
    const n = RS.next; if (!n || RS.firing || !loaded) return
    const mini = rsInBattle(), c = $('#rsCard')
    $('#rsReason').textContent = n.reason; $('#rsMsg').textContent = n.msg
    $('#rsAt').textContent = `預定 ${rsClock(n.at - RS.skew)} 重啟`
    const at = rsClock(n.at - RS.skew), lockAt = rsClock(n.at - RS.skew - RS.lock * 1000)
    $('#rsTips').innerHTML = [RS.lock <= 0 ? '倒數期間仍可進入副本，請留意剩餘時間' : rsLeft() <= RS.lock ? `已停止進入副本（重啟前 ${rsSpan(RS.lock)}起），重啟完成後就能再出發` : `${lockAt} 起停止進入副本（重啟前 ${rsSpan(RS.lock)}）；在那之前仍可出征`, `已在副本中的勇者，請在 ${at} 前完成討伐；倒數結束時自動結算，已取得的戰利品與經驗都會保留，還沒討伐終局王就沒有通關獎勵`, '倒數結束後遊戲會自動存檔並重新載入最新版本，不用自己登出', '重啟完成後回到登入畫面，帳號維持登入狀態'].map((t) => `<li>${t}</li>`).join('')
    c.classList.toggle('mini', mini); show('#rsCard', true); RS.sec = -1; n.told = true
    if (!mini) RS.full = n.id
    clearTimeout(RS.miniT); if (mini) RS.miniT = setTimeout(() => { if (c.classList.contains('mini')) show('#rsCard', false) }, auto ? 9000 : 15000)
    rsTick()
}
function rsCardHide() { clearTimeout(RS.miniT); show('#rsCard', false) }
function rsCancelled() {
    rsBarShow(false); rsCardHide()
    const txt = '✅ 伺服器重啟已取消，可以照常遊玩。'
    if (rsInBattle() && state !== 'watch') { banner('重啟已取消'); chatLine('sys', '', txt) } else acctNote(txt, 6000)
}
function rsRemind(t) {
    const txt = `伺服器將在 ${rsSpan(t)}後重啟`
    if (rsInBattle() && state !== 'watch') banner(t <= 60 ? `${txt}・戰利品會自動結算` : txt)
    else acctNote(`📢 ${txt}${t <= 60 ? '，屆時會自動存檔並重新載入。' : rsLocked() ? '（已停止進入副本）' : '，目前仍可進入副本。'}`, 5000)
    tone(660, 0.15, 'triangle', 0.06)
}
function rsDeny() { acctNote(`📢 伺服器將在 ${rsFmt(rsLeft())} 後維護重啟${RS.next && RS.next.reason ? `（${RS.next.reason}）` : ''}，已停止進入副本。重啟完成後就能再出發。`, 6000) }
// 倒數期間仍可進入副本：出征時提醒一次剩餘時間（不擋，玩家自己決定）
function rsEnterNote() { if (!rsOn() || !RS.next || rsLocked()) return; const t = rsLeft(); if (!(t > 0)) return; const txt = `距離伺服器維護剩餘 ${t >= 60 ? Math.floor(t / 60) + ' 分鐘' : Math.ceil(t) + ' 秒'}，請留意副本挑戰時間`; chatLine('warn', '', '📢 ' + txt + '。'); setTimeout(() => { if (state === 'play') banner(txt) }, 2700) }
// 每 0.5 秒：更新倒數、到點提醒、歸零
function rsTick() {
    if (!rsOn() || RS.firing) return
    const n = RS.next, bar = $('#rsBar')
    if (!n) { if (!bar.classList.contains('hidden')) rsBarShow(false); return }
    const left = rsLeft()
    if (left <= 0) return rsFire(false)
    const battle = rsInBattle(), town = state === 'town' && !townBusy() // 城鎮：放在上方按鈕列底下；開著視窗時移到最上面，不蓋住視窗標題
    if (bar.classList.contains('battle') !== battle) { bar.classList.toggle('battle', battle); document.body.classList.toggle('rsbattle', battle) }
    if (bar.classList.contains('town') !== town) { bar.classList.toggle('town', town); document.body.classList.toggle('rstown', town) }
    const boss = battle && !$('#bossbar').classList.contains('hidden'); if (bar.classList.contains('boss') !== boss) bar.classList.toggle('boss', boss)
    if (loaded && RS.full !== n.id && !battle && (state === 'menu' || state === 'town' || state === 'over') && $('#rsCard').classList.contains('hidden')) rsCard(true) // 還沒看過完整公告（剛開頁，或戰鬥中只看到小卡片）：補看一次
    const s = Math.ceil(left); if (s === RS.sec) return; RS.sec = s
    const txt = rsFmt(left); $('#rsBarT').textContent = txt; $('#rsCardT').textContent = txt
    bar.classList.toggle('lock', left <= RS.lock); bar.querySelector('span').textContent = left <= RS.lock && !battle ? '停止入場・伺服器重啟' : '伺服器重啟'; bar.classList.toggle('hot', left <= 60); $('#rsCard').classList.toggle('hot', left <= 60); rsBarShow(true)
    const M = RS.marks[n.id] || (RS.marks[n.id] = { init: false })
    if (!M.init) { M.init = true; for (const t of RS_MARKS) if (left <= t + 5) M[t] = 1; if (left <= RS.lock + 5) M.lock = 1 } // 剛收到公告：已經過的門檻不補播（公告本身就是提醒）
    let hit = 0; for (const t of RS_MARKS) if (left <= t && !M[t]) { M[t] = 1; hit = t }
    if (hit) rsRemind(hit)
    if (left <= RS.lock && !M.lock) { M.lock = 1; if (!battle) acctNote(`⚔ 距離伺服器重啟不到 ${rsSpan(RS.lock)}，已停止進入副本。`, 6000) }
}
function rsBarShow(on) { show('#rsBar', on); document.body.classList.toggle('rsbar', on) } // body.rsbar：其他提示訊息往下讓位（style.css）
function rsBlock(title, step, note) { $('#rsBlockT').textContent = title; $('#rsStep').textContent = step; $('#rsNote').textContent = note || ''; show('#rsBlock', true) }
// 歸零。known = 伺服器已經確認重啟執行過了（不用再確認）
async function rsFire(known) {
    if (RS.firing || !rsOn()) return
    RS.firing = true; clearTimeout(RS.timer)
    const held = state === 'play' && !(G && G.raid); if (held) state = 'pause' // 向伺服器確認的這一兩秒先停住戰鬥
    for (const k in keys) keys[k] = false; joyStop()
    rsCardHide(); rsBarShow(false); show('#rsReload', false); show('#rsGM', false)
    rsBlock('伺服器重啟中', '正在確認伺服器狀態…')
    // 以伺服器為準：最後一刻被取消或改時間就不重啟；連不上伺服器則照這台裝置的倒數處理
    let back = null
    for (let i = 0; i < 6 && !known; i++) {
        let r = null
        try { const t0 = Date.now(); r = await Promise.race([rsAsk(), wait(5000).then(() => null)]); if (r && typeof r.now === 'number') RS.skew = r.now - (t0 + Date.now()) / 2 } catch (_) { }
        if (!r || typeof r.gen !== 'number' || r.gen > RS.gen) break
        const n = rsNext(r.next); if (!n) { back = r; break }
        const left = (n.at - Date.now() - RS.skew) / 1000; if (n.id !== (RS.next && RS.next.id) || left > 3) { back = r; break }
        await wait(Math.max(300, left * 1000 + 300))
    }
    if (back) { // 不重啟了：恢復原狀
        RS.firing = false; show('#rsBlock', false)
        if (held && state === 'pause' && $('#pause').classList.contains('hidden') && !BC.on && !setOpen()) state = 'play'
        rsApply(back); RS.timer = setTimeout(rsPoll, 15000); return
    }
    try {
        v101Leave(); hideTip()
        if (state === 'watch') watchStop('')
        if (G && !G.ghost && !G.demo && BATTLE_ST[state] && !G.over) {
            $('#rsStep').textContent = '正在結算這場戰鬥…'; $('#rsNote').textContent = '已取得的戰利品與經驗都會保留'
            show('#levelup', false); show('#chest', false); show('#pause', false)
            if (WH.on) { clearTimeout(WH.timer); WH.on = false; show('#wheel', false) }
            ckSave(true); state = 'play'
            if (G.won) victory(); else { G.quit = true; gameOver() } // 已經打倒終局王：通關獎勵是達成的，照通關結算；否則照撤退結算（沒有通關獎勵）
        }
        for (let i = 0; i < 80 && SETTLE.busy; i++) await wait(250) // 等結算回覆；等不到也沒關係：檢查點與補結算佇列會在重新載入後補上
        $('#rsStep').textContent = '正在保存資料…'; $('#rsNote').textContent = ''
        for (let i = 0; i < 40 && ACCT.user && ACCT.ready && !ACCT.banned && (ACCT.dirty || ACCT.busy || TOWNQ.busy); i++) { if (ACCT.dirty && !ACCT.busy) cloudPush(); await wait(250) }
    } catch (e) { errLog(e, 'restart') }
    $('#rsStep').textContent = '正在載入最新版本…'; $('#rsNote').textContent = ACCT.user && ACCT.dirty ? '有部分進度還沒同步到雲端（目前連不上伺服器），已保存在這台裝置，重新載入後會自動補上傳。' : ''
    await rsReload(false)
}
// 重新載入最新版本：清掉 Service Worker 快取的遊戲頁、請它檢查更新，再用帶參數的新網址載入（不會拿到瀏覽器或 CDN 快取的舊頁面）。
// hard：連 Service Worker 一起註銷（上一次重新載入後仍是舊版時用）
async function rsReload(hard) {
    try { sessionStorage.setItem(RS_KEY, String(Date.now())) } catch (_) { }
    try {
        await Promise.race([(async () => {
            if (window.caches) { const c = await caches.open('ol-page'); await c.delete(new URL('index.html', location.origin + location.pathname.replace(/[^/]*$/, '')).href) }
            if (SW_ON) { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await (hard ? reg.unregister() : reg.update()) }
        })(), wait(4000)])
    } catch (e) { console.warn('rs reload', e) }
    location.replace(location.pathname + '?rs=' + Date.now().toString(36))
}
// 線上目前部署的版本（index.html 裡 game.js 的 ?v=）。不經過任何快取
async function rsDeployed(ch) {
    try { const r = await fetch((ch === 'beta' ? 'beta/' : '') + 'index.html?rs=' + Date.now().toString(36), { cache: 'no-store' }); if (!r.ok) return 0; const m = (await r.text()).match(/game\.js\?v=(\d+)/); return m ? +m[1] : 0 } catch (_) { return 0 }
}
// 這一頁的版本比伺服器要求的舊（重啟後拿到的還是舊快取，或新版還在發布）：擋住操作，等到新版上線就自動重新載入
async function rsOutdated() {
    if (RS.wait) return
    RS.wait = true; RS.pass = false
    let tried = 0; try { tried = +sessionStorage.getItem(RS_KEY + '-n') || 0 } catch (_) { }
    $('#rsReload').onclick = () => rsReload(true)
    $('#rsGM').onclick = () => { RS.pass = true; show('#rsBlock', false); if (state === 'menu' || state === 'town') openGM(OPS.mode === 'emergency' ? 'ops' : 'restart') }
    for (let i = 0; RS.wait; i++) {
        if (!RS.pass) { if (!i) rsBlock('遊戲已更新', '正在取得最新版本…'); show('#rsReload', i > 0); show('#rsGM', ACCT.role === 'gm') }
        const v = await rsDeployed(RS.ch)
        if (!RS.wait) return
        if (v >= RS.minV && tried < 3) { try { sessionStorage.setItem(RS_KEY + '-n', String(tried + 1)) } catch (_) { } return rsReload(tried > 0) }
        $('#rsStep').textContent = v >= RS.minV ? '這台裝置還在使用舊版的快取' : '新版本正在發布中…'
        $('#rsNote').textContent = v >= RS.minV ? '請按「重新整理」；如果還是一樣，請關閉分頁後重新開啟遊戲。' : `伺服器要求版本 ${RS.minV}，目前線上是 ${v || '?'}（這一頁是 ${CLIENT_V}）。發布完成後會自動重新載入，請稍候。`
        await wait(15000)
    }
}
function rsUnwait() { RS.wait = false; show('#rsBlock', false) }
// GM 排定／取消之後：透過大廳連線請所有人立刻向伺服器再查一次（不在城鎮時臨時連一下）
function rsPing() {
    try {
        if (NET.c && NET.c.online) { NET.c.pub('rs', '1'); return }
        if (!window.OLNet) return
        const c = window.OLNet.create({ base: 'oldland-survivors/v1/town1', id: 'g' + NET.id, subs: ['rs'], onMsg() { }, onStatus: (s) => { if (s === 'online') { c.pub('rs', '1'); setTimeout(() => c.close(), 1000) } } })
        setTimeout(() => c.close(), 12000)
    } catch (e) { console.warn('rs ping', e) }
}
function rsInit() {
    if (!OLA) return
    OLA.onRestart = () => { RS.last = 0; rsPoll() }
    OLA.onOps = () => { RS.last = 0; rsPoll(); setTimeout(() => acctNote('⛔ ' + opsWhy(), 6000), 60) } // 晚一點顯示：蓋過各功能自己的失敗訊息
    $('#rsBar').onclick = () => { if ($('#rsCard').classList.contains('hidden')) rsCard(false); else rsCardHide() }
    $('#rsOk').onclick = rsCardHide; $('#rsX').onclick = rsCardHide
    $('#rsCard').addEventListener('pointerdown', (e) => { if (e.target === e.currentTarget) rsCardHide() })
    // 遮罩或公告視窗開著的時候，按鍵不要傳到遊戲
    window.addEventListener('keydown', (e) => {
        if (!$('#rsBlock').classList.contains('hidden')) { e.stopImmediatePropagation(); return }
        const c = $('#rsCard'); if (c.classList.contains('hidden') || c.classList.contains('mini')) return
        e.stopImmediatePropagation(); if (e.code === 'Escape' || e.code === 'Enter' || e.code === 'NumpadEnter' || e.code === 'Space') { e.preventDefault(); rsCardHide() }
    }, true)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { rsTick(); rsPoll() } })
    window.addEventListener('pageshow', (e) => { if (e.persisted) rsPoll() })
    window.addEventListener('online', () => rsPoll())
    setInterval(rsTick, 500)
    rsPoll()
}

// ── GM：全服重啟分頁（排定、倒數、取消、紀錄）
const RS_CH = { beta: 'Beta 測試服', prod: '正式服' }
async function gmRsLoad() {
    try { const r = await OLA.rpc('gm_restart_list'); r.skew = r.now - Date.now(); GMS.rs = r; GMS.rsErr = '' }
    catch (e) { GMS.rs = null; GMS.rsErr = noFn(e) ? '伺服器還沒有全服重啟功能（資料庫尚未更新）' : '載入失敗：' + e.message }
    if (GMS.tab === 'restart' && !$('#info').classList.contains('hidden') && $('#infoBody .gmtabs')) gmBuild()
}
function gmRestart(body, add, stop) {
    const wrap = add(body, 'div', 'gmmail'), F = GMS.rsF, L = GMS.rs
    clearInterval(GMS.rsTimer)
    if (!L) { add(wrap, 'div', GMS.rsErr ? 'gmnote warn' : 'hint', GMS.rsErr || '載入中…'); if (GMS.rsErr) { const b = add(wrap, 'button', 'btn', '重試'); b.onclick = () => { GMS.rsErr = ''; gmBuild() } } else gmRsLoad(); return }
    if (GMS.rsConfirm) return gmRsConfirm(wrap, add)
    const left = (r) => (r.at - Date.now() - L.skew) / 1000, waits = L.rows.filter((r) => r.st === 'wait' && left(r) > 0)
    const day = (t) => new Date(t - L.skew).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    // 目前的倒數
    add(wrap, 'div', 'gml', '目前的重啟倒數')
    if (!waits.length) add(wrap, 'div', 'gmnote', '目前沒有排定的重啟。')
    const cds = []
    for (const r of waits) {
        const c = add(wrap, 'div', 'rsnow'), hd = add(c, 'div', 'hd'); add(hd, 'span', '', RS_CH[r.ch]); add(hd, 'b', '', r.reason)
        const cd = add(c, 'div', 'cd'); cds.push([cd, r])
        if (r.msg) { const m = add(c, 'div', 'gmbody'); m.textContent = r.msg }
        add(c, 'div', 'gmnote', `由 ${r.by} 在 ${day(r.set)} 排定${r.min_v ? `・重啟後要求版本 ${r.min_v}` : '・不限版本'}`)
        const x = add(c, 'button', 'btn', '取消這次重啟')
        x.onclick = async () => {
            if (!confirm(`確定取消「${RS_CH[r.ch]}」的重啟倒數嗎？\n所有玩家會收到「重啟已取消」的通知。`)) return
            x.disabled = true
            try { const k = await OLA.rpc('gm_restart_cancel', { p_id: r.id }); acctNote(k.ok ? `已取消 ${RS_CH[r.ch]} 的重啟` : '這次重啟已經執行或已被取消', 5000) } catch (e) { acctNote('取消失敗：' + e.message, 6000) }
            rsPing(); RS.last = 0; rsPoll(); GMS.rs = null; gmBuild()
        }
    }
    const tick = () => {
        if (!wrap.isConnected) return clearInterval(GMS.rsTimer)
        for (const [el, r] of cds) { const s = left(r); if (s <= 0) { clearInterval(GMS.rsTimer); GMS.rs = null; setTimeout(() => { if (wrap.isConnected) gmBuild() }, 1500); return } const lk = r.lock ?? L.lock; el.innerHTML = `${rsFmt(s)}<small>預定 ${day(r.at)} 重啟・${s <= lk ? '已停止副本入場' : lk > 0 ? `重啟前 ${rsSpan(lk)}停止入場（${rsFmt(s - lk)} 後）` : '不提前停止入場'}</small>` }
    }
    tick(); if (cds.length) GMS.rsTimer = setInterval(tick, 500)
    // 排定新的重啟
    add(wrap, 'div', 'gml', '排定重啟・範圍')
    const seg = add(wrap, 'div', 'gmseg')
    if (!L.prod && F.ch !== 'beta') F.ch = 'beta'
    for (const [k, t] of [['prod', '正式服'], ['beta', 'Beta 測試服'], ['all', '正式服與 Beta 同時重啟']]) { const b = add(seg, 'button', 'gmtab' + (F.ch === k ? ' on' : ''), t); b.disabled = k !== 'beta' && !L.prod; b.onclick = () => { F.ch = k; gmBuild() } }
    const chs = F.ch === 'all' ? ['beta', 'prod'] : [F.ch]
    if (!L.prod) add(wrap, 'div', 'gmnote', '伺服器尚未開放正式服的重啟（game_config restart.prod）：目前只能重啟 Beta 測試服。')
    if (waits.some((r) => chs.includes(r.ch))) add(wrap, 'div', 'gmnote warn', '這個範圍已經有排定的重啟：送出後會取代原本的倒數。')
    add(wrap, 'div', 'gml', '幾分鐘後重啟')
    const row = add(wrap, 'div', 'rschips')
    const num = stop(add(row, 'input', 'field')); num.type = 'number'; num.min = 1; num.max = 1440; num.inputMode = 'numeric'; num.value = F.min; add(row, 'span', '', '分鐘')
    add(wrap, 'div', 'gml', '重啟前幾分鐘停止副本入場').insertAdjacentHTML('beforeend', '<small>0 = 倒數期間不提前限制・不能比重啟倒數長</small>')
    const row2 = add(wrap, 'div', 'rschips'), note = add(wrap, 'div', 'gmnote')
    const num2 = stop(add(row2, 'input', 'field')); num2.type = 'number'; num2.min = 0; num2.max = 1440; num2.inputMode = 'numeric'; num2.value = F.lock; add(row2, 'span', '', '分鐘')
    const tell = () => {
        const m = F.min | 0, k = F.lock, okm = m >= 1 && m <= 1440, okk = Number.isInteger(k) && k >= 0 && k <= m
        note.className = 'gmnote' + (!okm || !okk || k >= m || (k === 0 && F.needV) ? ' warn' : '')
        note.textContent = !okm ? '重啟倒數請輸入 1～1440 分鐘。' : !okk ? `停止入場請輸入 0～${m} 分鐘（不能比重啟倒數長）。` : `預定 ${rsClock(Date.now() + m * 60000)} 重啟。`
            + (k >= m ? '公告一發出就停止進入副本。' : k > 0 ? `${rsClock(Date.now() + (m - k) * 60000)} 起停止進入副本（前 ${m - k} 分鐘仍可出征）。` : '倒數期間不提前停止入場。')
            + '正在戰鬥的玩家會在歸零時自動結算（保留戰利品與經驗，沒打倒終局王就沒有通關獎勵）。'
            + (k === 0 && F.needV ? '　⚠ 這次要求新版本：如果伺服器規則、掉落表或資料庫設定和舊版不相容，請設定停止入場並在鎖定期間套用伺服器變更。' : '')
        for (const b of row.querySelectorAll('.gmtab')) b.classList.toggle('on', +b.dataset.m === m)
        for (const b of row2.querySelectorAll('.gmtab')) b.classList.toggle('on', +b.dataset.m === k)
    }
    for (const m of [1, 5, 10, 15, 30, 60]) { const b = add(row, 'button', 'gmtab', String(m)); b.dataset.m = m; b.onclick = () => { F.min = m; num.value = m; tell() } }
    for (const k of [0, 1, 5, 10, 15]) { const b = add(row2, 'button', 'gmtab', String(k)); b.dataset.m = k; b.onclick = () => { F.lock = k; num2.value = k; tell() } }
    num.oninput = () => { F.min = Math.floor(+num.value) || 0; tell() }
    num2.oninput = () => { F.lock = num2.value === '' ? NaN : Math.floor(+num2.value); tell() }; tell()
    add(wrap, 'div', 'gml', '重啟原因').insertAdjacentHTML('beforeend', '<small>玩家看得到・最多 80 字</small>')
    const rs = stop(add(wrap, 'input', 'field')); rs.maxLength = 80; rs.placeholder = '例如：v1.0.4 版本更新'; rs.value = F.reason; rs.oninput = () => { F.reason = rs.value }
    const pre = add(wrap, 'div', 'rschips'); for (const t of ['版本更新', '例行維護', '緊急修正']) { const b = add(pre, 'button', 'gmtab', t); b.onclick = () => { F.reason = t; rs.value = t } }
    add(wrap, 'div', 'gml', '公告內容').insertAdjacentHTML('beforeend', '<small>選填・最多 500 字</small>')
    const ms = stop(add(wrap, 'textarea', 'field')); ms.maxLength = 500; ms.rows = 4; ms.placeholder = '給玩家的說明，例如更新內容、預計多久完成。'; ms.value = F.msg; ms.oninput = () => { F.msg = ms.value }
    const ck = add(wrap, 'label', 'gmck'), cb = add(ck, 'input', ''); cb.type = 'checkbox'; cb.checked = F.needV; add(ck, 'span', '', '重啟後要求玩家使用線上最新版本'); cb.onchange = () => { F.needV = cb.checked; tell() }
    const vn = add(wrap, 'div', 'gmnote', '正在讀取線上版本…')
    const vshow = () => { vn.textContent = chs.map((c) => `${RS_CH[c]}目前線上版本 ${GMS.rsVer[c] || '讀取中…'}`).join('、') + '。勾選後，沒有載入到這個版本的用戶端不能出征、交易與強化（請先完成部署，再排定重啟）。' }
    vshow(); for (const c of chs) rsDeployed(c).then((v) => { GMS.rsVer[c] = v || 0; if (vn.isConnected) vshow() })
    const go = add(wrap, 'button', 'btn big', '預覽並確認')
    go.onclick = async () => {
        const m = F.min | 0; if (!(m >= 1 && m <= 1440)) return acctNote('重啟倒數請輸入 1～1440 分鐘')
        if (!(Number.isInteger(F.lock) && F.lock >= 0 && F.lock <= m)) return acctNote(`停止入場請輸入 0～${m} 分鐘（不能比重啟倒數長）`)
        if (!F.reason.trim()) return acctNote('請輸入重啟原因')
        go.disabled = true
        const ver = {}; for (const c of chs) ver[c] = F.needV ? (GMS.rsVer[c] = await rsDeployed(c)) : 0
        if (F.needV && chs.some((c) => !ver[c])) { go.disabled = false; return acctNote('讀不到線上版本，請稍後再試（或取消勾選版本要求）', 6000) }
        GMS.rsConfirm = { chs, ver, ok: false }; gmBuild(); $('#info .box').scrollTop = 0
    }
    // 紀錄
    add(wrap, 'div', 'gml', '操作紀錄')
    const ST = { wait: '等待中', done: '已執行', cancel: '已取消' }, list = add(wrap, 'div', 'gmlog')
    if (!L.rows.length) add(list, 'div', 'hint', '還沒有排定過重啟')
    for (const r of L.rows) {
        const st = r.st === 'wait' && left(r) <= 0 ? 'done' : r.st, d = add(list, 'details', 'gmlg'), sm = add(d, 'summary', '')
        add(sm, 'span', 'dt', day(r.at)); add(sm, 'b', '', r.reason); add(sm, 'span', 'to' + (r.ch === 'prod' ? ' all' : ''), RS_CH[r.ch]); add(sm, 'span', 'st ' + st, ST[st])
        add(d, 'div', 'gmst', `由 ${r.by} 在 ${day(r.set)} 排定・預定 ${day(r.at)} 重啟・${r.lock != null ? (r.lock > 0 ? `重啟前 ${rsSpan(r.lock)}停止入場` : '不提前停止入場') + '・' : ''}${r.min_v ? '要求版本 ' + r.min_v : '不限版本'}` + (r.st === 'cancel' ? `・${day(r.cat)} ${r.why === 'replaced' ? '被新的排程取代' : '由 ' + (r.cby || 'GM') + ' 取消'}` : ''))
        const bd = add(d, 'div', 'gmbody'); bd.textContent = r.msg || '（沒有公告內容）'
    }
}
function gmRsConfirm(wrap, add) {
    const C = GMS.rsConfirm, F = GMS.rsF, m = F.min | 0, k = F.lock
    add(wrap, 'div', 'gmchk-t', '請確認重啟內容')
    const box = add(wrap, 'div', 'gmchk all')
    const line = (k, v, cls) => { const r = add(box, 'div', 'gmkv' + (cls ? ' ' + cls : '')); add(r, 'span', '', k); const b = add(r, 'b', ''); b.textContent = v }
    line('重啟範圍', C.chs.map((c) => RS_CH[c]).join('＋') + '的所有在線玩家', 'hot')
    line('倒數時間', `${m} 分鐘（預定 ${rsClock(Date.now() + m * 60000)} 重啟）`)
    line('停止副本入場', k >= m ? '立即（公告一發出就停止）' : k > 0 ? `重啟前 ${k} 分鐘（${rsClock(Date.now() + (m - k) * 60000)} 起）` : '不提前停止（倒數期間仍可出征）', k >= m ? 'hot' : '')
    line('重啟原因', F.reason.trim())
    line('版本要求', F.needV ? C.chs.map((c) => `${RS_CH[c]} ${C.ver[c]}`).join('、') : '不限版本')
    const bd = add(box, 'div', 'gmbody'); bd.textContent = F.msg.trim() || '（沒有公告內容）'
    add(box, 'div', 'gmnote warn', (k >= m ? '送出後立刻停止進入副本；' : k > 0 ? `重啟前 ${k} 分鐘起停止進入副本；` : '倒數期間不限制進入副本；') + '歸零時所有玩家停止操作、自動存檔並重新載入，戰鬥中的場次中斷結算（保留戰利品與經驗，不發未達成的通關獎勵）。')
    add(box, 'div', 'gmnote', '倒數由伺服器管理，送出後可以關閉這個頁面；歸零前隨時可以回來取消。')
    const ck = add(wrap, 'label', 'gmck'), cb = add(ck, 'input', ''); cb.type = 'checkbox'; cb.checked = C.ok; add(ck, 'span', '', `我已確認：${m} 分鐘後重啟 ${C.chs.map((c) => RS_CH[c]).join(' 與 ')}，重啟前 ${k} 分鐘停止入場`)
    const row = add(wrap, 'div', 'gmbtns'), back = add(row, 'button', 'btn', '返回修改'), send = add(row, 'button', 'btn big', '確認排定')
    send.disabled = !C.ok; cb.onchange = () => { C.ok = cb.checked; send.disabled = !C.ok || GMS.sending }
    back.onclick = () => { GMS.rsConfirm = null; gmBuild() }
    send.onclick = async () => {
        if (GMS.sending || !C.ok) return
        GMS.sending = true; send.disabled = true; send.textContent = '送出中…'
        const WHY = { bad: '內容不符合規則（倒數 1～1440 分鐘、停止入場 0～倒數分鐘、原因 80 字內、公告 500 字內）', prod_off: '正式服的重啟尚未開放' }
        let done = 0
        try {
            for (const c of C.chs) {
                const r = await OLA.rpc('gm_restart_set', { p_ch: c, p_minutes: m, p_reason: F.reason.trim(), p_msg: F.msg.trim(), p_min_v: C.ver[c] | 0, p_lock: k })
                if (r.ok) done++; else acctNote(`${RS_CH[c]}排定失敗：${WHY[r.reason] || r.reason}`, 8000)
            }
            if (done) { acctNote(`📢 已排定 ${m} 分鐘後重啟、${k ? `重啟前 ${k} 分鐘停止入場` : '不提前停止入場'}（${C.chs.map((c) => RS_CH[c]).join('、')}）`, 6000); tone(988, 0.2, 'triangle', 0.07); Object.assign(F, { reason: '', msg: '' }) }
        } catch (e) { acctNote('排定失敗：' + (noFn(e) ? '伺服器還沒有全服重啟功能（資料庫尚未更新）' : e.message), 8000) }
        finally { GMS.sending = false; GMS.rsConfirm = null; GMS.rs = null; rsPing(); RS.last = 0; rsPoll(); gmBuild(); $('#info .box').scrollTop = 0 }
    }
}

// ───────────────────────── 畫質自動調整 ─────────────────────────
function qlApply(lvl) { if (lvl === QL.lvl && QL.mode) return; QL.lvl = lvl; QL.lite = lvl >= 2; resize(); if (G && state !== 'town') { ctx.setTransform(1, 0, 0, 1, 0, 0) } }
function qlReset() { const m = setOf().q; QL.mode = m; QL.acc = QL.n = QL.bad = QL.good = 0; QL.lvl = -1; qlApply(m === 'fast' ? 2 : 0) }
function qlTick(ms) {
    if (ms > 250) return // 切出去、卡住一下：不算
    QL.acc += ms; QL.n++
    if (QL.acc < 2000) return
    const avg = QL.acc / QL.n, now = performance.now(); QL.fps = Math.round(1000 / avg); QL.acc = QL.n = 0
    if (QL.mode !== 'auto') return
    if (avg > 21) { QL.bad++; QL.good = 0 } else if (avg < 17.6) { QL.good++; QL.bad = 0 } else { QL.bad = 0; QL.good = 0 }
    if (QL.bad >= 2 && QL.lvl < 3) { QL.block[QL.lvl] = now + QL.wait[QL.lvl]; QL.wait[QL.lvl] = Math.min(600000, QL.wait[QL.lvl] * 2); qlApply(QL.lvl + 1); QL.bad = 0 }
    else if (QL.good >= 5 && QL.lvl > 0 && now > QL.block[QL.lvl - 1]) { qlApply(QL.lvl - 1); QL.good = 0 }
}
const QL_NAME = ['原生解析度', '解析度 1.5x', '解析度 1.25x・精簡特效', '解析度 1x・精簡特效']
function perfHud() {
    const el = $('#perf'), on = setOf().fps && (state === 'play' || state === 'watch' || state === 'town')
    el.classList.toggle('hidden', !on); if (on) el.textContent = `${QL.fps || '--'} FPS・${QL_NAME[QL.lvl]}${QL.mode === 'auto' ? '（自動）' : ''}`
}
// ───────────────────────── 錯誤保護 ─────────────────────────
// 主迴圈任何一幀出錯都不會讓畫面停住（下一幀照常排程）；記下最近的錯誤（測試用：localStorage oldland-survivors-err）。
// 戰鬥中短時間內一直出錯 → 結束這場戰鬥並照常結算，已經拿到的戰利品不會不見。
const ERR = { list: [], t: 0, n: 0 }
function errLog(e, where) {
    console.error(where, e)
    try { const l = JSON.parse(localStorage.getItem('oldland-survivors-err') || '[]'); l.push([new Date().toISOString(), where, String((e && e.stack) || e).slice(0, 600), state]); localStorage.setItem('oldland-survivors-err', JSON.stringify(l.slice(-12))) } catch (_) { }
}
window.addEventListener('error', (e) => errLog(e.error || e.message, 'window'))
window.addEventListener('unhandledrejection', (e) => errLog(e.reason, 'promise'))
function loopErr(e) {
    errLog(e, 'frame'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'
    const now = performance.now(); if (now - ERR.t > 3000) { ERR.t = now; ERR.n = 0 }
    if (++ERR.n >= 8 && G && !G.ghost && !G.demo && BATTLE_ST[state] && !G.over) {
        ERR.n = 0
        try { ckSave(); G.quit = true; gameOver(); chatLine('warn', '', '（戰鬥畫面發生錯誤，這場戰鬥已提前結算，已取得的戰利品照常發放）') } catch (e2) { errLog(e2, 'rescue') }
    }
}
// ───────────────────────── main loop ─────────────────────────
let last = performance.now()
function frame(now) {
    requestAnimationFrame(frame) // 先排下一幀：這一幀就算出錯，畫面也不會凍住
    const raw = now - last, dt = Math.min(0.05, raw / 1000); last = now
    try {
        if (++QL.chk >= 30) { QL.chk = 0; if (setOf().q !== QL.mode) qlReset(); perfHud() }
        if ((QL.chk & 15) === 0) soulBgmSync()
        if ((state === 'play' || state === 'watch') && !document.hidden) qlTick(raw)
        if (state === 'play') { update(dt); ckTick(dt) }
        else if (state === 'create') crTick(dt, now)
        else if (state === 'town') updateTown(dt)
        else if (state === 'watch') { try { updateWatch(dt) } catch (e) { console.warn('watch', e); watchStop('觀戰畫面發生錯誤，已返回城鎮。') } }
        { const nd = Math.min(1, raw / 1000); netTick(nd); specTick(nd) } // 連線用真實經過時間：手機掉幀（dt 被夾在 0.05）時心跳與快照節奏才不會變慢
        if (DN.test && state !== 'town') dnTestUI() // 測試鈕：離開村莊就收起來
        if (state === 'town') renderTown()
        else if (state === 'menu' && LG.hero) lgDrawHero(now)
        else if (state === 'watch') { try { render() } catch (e) { console.warn('watch render', e); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; watchStop('觀戰畫面發生錯誤，已返回城鎮。') } }
        else if (state !== 'menu') render()
    } catch (e) { loopErr(e) }
}
// 開頁：先載城鎮用的小圖＋自己職業的圖集（失敗就一直重試），之後在背景預載最近選的副本
async function bootLoad() {
    for (;;) { if (await need(['core', heroG(mySpr())].filter(Boolean))) break; LD.note = '網路不穩，正在重新下載…'; ldTell(); await wait(3000) }
    loaded = true
    { const v = $('#loginVid'), big = Math.max(screen.width, screen.height) * (devicePixelRatio || 1) > 2400; v.src = big ? 'assets/ui/login-bg.mp4' : aurl('ui/login-bg-720.mp4'); v.preload = 'auto' } // 登入背景影片：等遊戲素材載完才下載；一般螢幕用 720p
    $('#loading').textContent = '按 Enter 或點擊「進入城鎮」'; refreshMenu(); LG.phase = ''; acctUI() // 重建面板：職業頭像要等圖片載完
    if (bgmWant) { const k = bgmWant; bgmWant = null; bgmNow = null; playBgm(k) }
    const D = DUNGEONS[save.dgSel | 0]; setTimeout(() => { loadSet((D && D.open && D.set) || 'goblin') }, 300)
    swPrune(); cssHeal(); imgHeal()
}
// Service Worker（sw.js）：素材快取在手機上，第二次開遊戲幾乎不用下載；網路不穩時也能從快取開起來。
// 本機開發（localhost）預設不啟用，網址加 ?sw=1 才啟用。
// 測試版（網址 …/beta/，頁面用 <base href="../"> 共用正式版的素材）：Service Worker 只管 beta/ 底下的頁面，不影響正式版
const SW_ON = 'serviceWorker' in navigator && (location.protocol === 'https:' || /[?&]sw=1/.test(location.search)) && !/[?&]sw=0/.test(location.search)
if (SW_ON) (BETA ? navigator.serviceWorker.register('beta/sw.js?root=../', { scope: 'beta/' }) : navigator.serviceWorker.register('sw.js')).catch((e) => console.warn('sw', e))
// 告訴 Service Worker 這一版用到哪些檔案，把舊版留在手機裡的檔案清掉
function swPrune() {
    if (!SW_ON) return
    navigator.serviceWorker.ready.then((r) => {
        const keep = Object.values(FILES).map((f) => 'assets/v2/' + f)
        for (const g in PAGES) for (const p of PAGES[g]) keep.push('assets/v2/' + p[0], 'assets/v2/' + p[1])
        const v = (document.querySelector('script[src*="game.js?v="]') || {}).src
        r.active && r.active.postMessage({ t: 'prune', keep, v: v ? new URL(v).searchParams.get('v') : '' })
    }).catch(() => { })
}
bootLoad()
refreshMenu()
rsInit()
requestAnimationFrame(frame)

// debug / test hooks
// ── 多人團本（src/raid.js）：組隊、匹配、同步戰鬥都在那個檔案；這裡只把它需要的引擎功能交過去
async function raidEndRpc(args) { // 結算：先把待上傳的進度送出；正式站的結果會帶回新的存檔（裝備、鑽石）
    if (!OLA || !ACCT.ready) return { ok: false, reason: 'offline' }
    try {
        for (let i = 0; i < 50 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy) cloudPush(); await fgWait(200) }
        const r = await OLA.rpc('raid_end', { ...args, p_rev: ACCT.rev })
        if (r && r.ok && r.data && typeof r.rev === 'number') { ACCT.rev = r.rev; ACCT.dirty = false; useSave(saveKey, r.data); putMeta() }
        else if (r && r.reason === 'stale') { cloudTouch(); cloudPush() }
        return r || { ok: false, reason: 'net' }
    } catch (x) { console.warn('raid_end', x); return { ok: false, reason: noFn(x) ? 'old' : 'net' } }
}
if (window.OLRaid) RAID = window.OLRaid({
    $, clamp, rnd, hash, fmtTime, dirOf, nfOf, drawSpr, sprOf, heroG, want, img, show, banner, tone, sfx, playBgm, addNum, sprFx, tgAdd, hurtPlayer, spawnEnemy, dropAdd, rareSfx, calcStats, updateSlots,
    rollChoices, cardEl, cardApply, loadSet, need, raidGo, icoPos,
    sprTo: (c, key, act, dir, frame, x, y, scale = 1) => { const d = SPR[key]; if (!d) return false; const k = d.split ? key + '_' + act : key, a = ATL[k], s = d.s * scale; if (!a) return false; return blit(c, k, ((d.split ? 0 : ROW[act]) + dir) * a.cols + frame, x - d.ax * s, y - d.ay * s, s) }, // 團本入口：把角色／BOSS 畫到別的畫布
    dgName: (id, df) => { const D = DUNGEONS.find((x) => x.id === id); return (D ? D.name : id) + '・' + (DFN3[df] || '') }, enterTown, chatLine, initAudio, hideTip, joyStop, bcSend, noFn, isTester, BETA, FONT, CLSK, CLASSES, ITEMS, RARITY, FXD, ctx, esc: fgEsc, endRpc: raidEndRpc,
    rpc: (fn, args) => (OLA ? OLA.rpc(fn, args || {}) : Promise.reject(new Error('offline'))),
    acct: () => !!OLA && !!ACCT.user && ACCT.ready && !ACCT.banned && forgeAcct(), net: () => NET.c, myCls: () => clsOf(save.cls), mySkin, myName: () => save.name,
    get G() { return G }, get state() { return state }, set state(v) { state = v }, get W() { return W }, get H() { return H }, get ZOOM() { return ZOOM }, get town() { return T }
})
window.__game = { get RAID() { return RAID }, BD, bossDrill, PACE2, vt, GK, GK_SAY, gkSay, gkLane, get ac() { return ac }, audMaster: () => master, bgmEl, bgmNode, setMute, audioWake, potHud, ITEMS, AWT, AWV, awCalc, awOn, awTrialSet, awSync, awItem, awTipHtml, awPanelHtml, effE, gearTotal, get Gx() { return G }, TFS, ALT, SOUL, VS, NET, BGF, get bgmNow() { return bgmNow }, get gstate() { return state }, soulBgmSync, mySoul, soulSeen, setPut, tfSync, tfCall, openTf, tfRender, tfBonus, tfScrolls, tfPickSet, tfPickGet, soulSummon, soulCall, soulRecover, soulPend, soulPendSet, altarReveal, tfStart, tfEnd, nfBegin, FORMS, startGame, get PG() { return PG }, LGE, lgTake, lgGo, lgPing, lgHint, Q, save, tgAdd, openChest, STALL, stallSet, stallSpot, openGM, stallPoll, stallTick, updateTown, T, TOWN_OBJ, NPCS, POI, DN, dnUpdate, dnNight, FTN, fountainFx, ftnStep, renderTown, SCN, scnProp, scnTree, scnSmoke, scnMill, scnFlies, scnGlow, calcStats, xpNeed, rollChoices, choose, get choices() { return choices }, SG, SGQ, SG_W, WEAPONS, sgCard, sgApply, sgText, sgSummary, sgPanel, gwOf, openLevelUp, MAXW, sgCap, bfCap, cardEl, sgWire, watchOverlay, sgDemo, togglePause, dropFree, chunkProps, CHUNK, RS, rsPoll, rsFire, rsTick, rsCard, get CLIENT_V() { return CLIENT_V }, openDepot, openGShop, renderDepot, renderGShop, depotMove, gshopBuy, gshopSell, DP, GS, NPCS, TOWNQ, v103On, townRpc, render, spawnEnemy, spawnBoss, hurtPlayer, hitEnemy, dash, LORD, VORTEX, LICH_DMG, useTheme, themeFree, CRYPT_ENV, DMG_GUARD, hazard, specTick, setState: (v) => { state = v }, IMG, PG, LD, need, drop, get THEME() { return THEME }, openGuild, CR, crOpen, crClose, crPlay, crPick, crTick, step: (n, dt = 1 / 60) => { for (let i = 0; i < n; i++) update(dt) }, CINFO, classOn, createOn, get G() { return G }, get choices() { return choices }, get state() { return state }, ACCT, acctSync, cloudPush, get saveKey() { return saveKey }, save, ITEMS, giveItem, takeItem, gearTotal, gearAct, toggleGear, renderGear, persist, GW, GOBLIN_DIFFS, useTheme, get THEME() { return THEME }, mobThumb,openNews, update, get G() { return G }, get state() { return state }, start: startGame, T, NET, SPEC, WATCH, DUNGEONS, NPCS, WEN, watchStart, watchStop, specRecv, victory, openBoard, openExpedition, WB, bcShow, bcHint, bcSend, RK, rkRender, openMirror, MIR, mirRender, specIn, specPing, CHEER, cheerSend, cheerShow, specRid, hmacKey, hmacHex, sha256Hex, specJoin, openForge, FG, doEnhance, FGX, FGV, fgvFlush, fgxStart, fgxSeen, fgxSnd, fgxLocal, fgxShow, setPut, save, WEAPONS, whirl, CLASSES, joy, enterTown, set zoom(v) { ZOOM = v }, step: (s) => { for (let i = 0; i < s * 30; i++) if (state === 'play') update(1 / 30) }, choose,
    JT, NODES, jobOn, jobRec, jobWhy, jobLearn, jobReset, jobBuild, jobAddXp, jobGain, jobFree, jobToggleLoad, openJob, closeJob, rollChoices, gameOver, openExp, renderExp, openForge, renderForge, FG, MAIL, GMS, openMail, closeMail, mailPoll, openGM, get bgmEl() { return bgmEl }, get master() { return master }, setOf, openSet, closeSet, dmPush, BC, openBattleChat, closeBattleChat, WH, whPay, openWheel, metaRefund, enhCost, bagRoom, BUFFS, chestAct, chestPick, openWheel, whGo, endRun, lootStore, boxClaim, runRecover, killEnemy, ckSave, ckRecover, CK_KEY, LUNGE, RANGED, potTick, potHud, openStore, get WH() { return WH }, get LOOT_LOCAL() { return LOOT_LOCAL }, get PG() { return PG }, get CR() { return CR }, FORMS, tfStart, tfEnd, tfTest, tfTestOk, tfMul, awTry, awRoll, AW, mirList, togglePause, specSend, ATL, PAGES, QL, qlApply }
// 任務系統（src/quest.js，排在這支前面載入）：把它需要的東西交過去，它會把 Q 的空函式換成真正的實作
if (window.OL_QUEST) try { window.OL_QUEST({ Q, $, BETA, forgeAcct, save, persist, NPCS, hasTouch, clsOf, ITEMS, canWear, giftCheck, openExpedition, openForge, MAIL, bagFree, chatLine, townRpc, rawRpc: OLA ? (fn, a) => OLA.rpc(fn, a) : null, gearToast, tone, refreshMenu, renderGear, GW, IMG, keys, joyStop, T, show, hideTip, closeSet, npcTop, ctx, FONT, townBusy, tagText, get state() { return state }, get G() { return G }, get W() { return W }, get H() { return H } }) } catch (x) { console.warn('quest', x) }
})()
