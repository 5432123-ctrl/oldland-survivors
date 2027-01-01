// 聖誕節活動（T-X01，2026-12-22 Beta）：村莊聖誕化、聖誕樹、聖誕老人（捐贈／兌換／寵物）、戰鬥中的聖誕裝飾掉落演出、寵物跟隨。
// 規則與數字都在伺服器（supabase/schema.sql 的 @xmas 段落）；這支只負責畫面與操作：
//   一、活動狀態：xmas_info（只在城鎮：進城、每 60 秒、操作後）。on:false（開關關掉或時間到）→ 立刻回到原本的村莊，不必重新部署。
//   二、聖誕素材是獨立的一套（assets/props/xmas-*、town/ground-xmas.jpg…），活動開著才下載；載完之前、活動關閉之後都畫原本的素材。
//       原本的物件位置、碰撞、動線完全不動：game.js 只在「要畫哪張圖」的地方問 XMAS.im(鍵)。
//   三、聖誕樹取代中央水池的圖（位置、碰撞、擺攤保護範圍沿用水池）：5 個階段、燈串與星星的光用程式畫、長大時有演出。
//   四、戰鬥中的聖誕裝飾：和伺服器同一個固定雜湊（場次編號＋第幾隻），所以不必連線就能即時顯示；實際入帳以結算的 sum.xo 為準。
//       戰鬥中不發任何請求。
//   五、寵物：只增加拾取範圍（數值來自伺服器的 pets.def）；寵物是永久的，活動結束後照樣跟隨。
//       別人的寵物（T-PETSHOW，2026-12-25）：村莊位置封包的 a[32] = 寵物編號＋伺服器憑證（只有帶著寵物的人多這一欄，不另外發封包）；在村莊分批核對（pet_show_ok，唯讀），通過才畫。
//       跟隨、面向、跳動全部由看的人自己的畫面從主人的位置算出來，不同步。團本、世界 BOSS 的隊友與觀戰的對象用名字查同一份結果，戰鬥中不發請求。
//       封測限定寵物（旺財、黑喵，2026-12-30）：從封測限定寵物禮包二選一得到（畫面在 src/cbtrw.js），有待機與奔跑動畫；拾取範圍以外和其他寵物完全相同。
//       畫質「流暢」（節能）：別人的寵物完全不處理（不核對、不計算、不畫、不為它載圖），自己的照常顯示；別人看不看得到自己的寵物由對方的畫質決定。
// game.js 呼叫 OL_XMAS(E) 把需要的東西交過來（和 OL_HUNT_MK、OL_WBCHEST 相同的做法）。
window.OL_XMAS = (E) => {
    'use strict'
    const $ = (s) => document.querySelector(s), TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v))
    const c = E.ctx
    const fmt = (v) => Math.max(0, Math.floor(+v || 0)).toLocaleString('en-US')
    const hs = (i, s) => { const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return v - Math.floor(v) }
    // 和伺服器 _xmas_h 同一個算法：32 位元整數混合
    const xh = (seed, i) => { let h = (seed + i * 40503) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; h = Math.imul(h ^ (h >>> 16), 73244475) >>> 0; return (h ^ (h >>> 16)) >>> 0 }

    // ───────────────────────── 素材 ─────────────────────────
    // 左邊＝game.js 的圖片鍵（原本的素材），右邊＝聖誕版。聖誕版和原圖同尺寸、同位置，所以錨點、碰撞、煙囪、窗戶燈光都不用改
    const SWAP = {
        townGround: 'town/ground-xmas.jpg', hall: 'props/xmas-hall.png', shop: 'props/xmas-shop.png', house1: 'props/xmas-house1.png', house2: 'props/xmas-house2.png', house3: 'props/xmas-house3.png',
        windmill: 'props/xmas-windmill.png', stall: 'props/xmas-stall.png', well: 'props/xmas-well.png', board: 'props/xmas-board.png', shrine: 'props/xmas-shrine.png', arch: 'props/xmas-arch.png',
        pine: 'props/xmas-pine.png', oak1: 'props/xmas-oak1.png', oak2: 'props/xmas-oak2.png', pinegrove: 'props/xmas-pinegrove.png', grove1: 'props/xmas-grove1.png', grove2: 'props/xmas-grove2.png', blossom: 'props/xmas-blossom.png',
        // 活動專用：聖誕樹 5 階段、裝飾小物、戰鬥中掉出來的聖誕裝飾
        xt1: 'props/xmas-tree-1.png', xt2: 'props/xmas-tree-2.png', xt3: 'props/xmas-tree-3.png', xt4: 'props/xmas-tree-4.png', xt5: 'props/xmas-tree-5.png',
        xd_snowman: 'props/xmas-snowman.png', xd_gifts: 'props/xmas-gifts.png', xd_cane: 'props/xmas-cane.png', xd_sleigh: 'props/xmas-sleigh.png', xd_wreath: 'props/xmas-wreath.png',
        xi_orn: 'items/xmas-orn.png'
    }
    const NPC_IMG = 'npc/santa.png', PET_IMG = 'items/xmas-pets.png'
    const ICO = { orn: 'items/xmas-orn.png', pts: 'items/xmas-pts.png', petbox: 'items/xmas-petbox.png', red: 'items/xmas-redbox.png', pick: 'items/xmas-pickbox.png' }
    // 聖誕樹各階段：圖的大小、腳底（底座中心）、樹尖、樹葉底部的 y 與半寬（燈串的範圍）、顯示倍率、燈的數量
    const TREE = [
        { w: 160, h: 176, ax: 79, ay: 137, tx: 79, ty: 22, by: 118, hw: 24, s: 1, n: 0 },
        { w: 224, h: 256, ax: 111, ay: 210, tx: 111, ty: 18, by: 196, hw: 62, s: 1, n: 8 },
        { w: 272, h: 320, ax: 136, ay: 276, tx: 136, ty: 12, by: 262, hw: 78, s: 1, n: 14 },
        { w: 352, h: 400, ax: 176, ay: 328, tx: 176, ty: 62, by: 296, hw: 98, s: 0.84, n: 20 },
        { w: 352, h: 400, ax: 176, ay: 328, tx: 176, ty: 64, by: 296, hw: 98, s: 0.92, n: 28, star: [176, 44] }
    ]
    const LIGHTS = ['255,214,110', '255,96,84', '120,214,255', '150,255,160']
    // 裝飾小物（沒有碰撞；放在固定設施旁邊，不擋路、不擋 NPC）：[圖, x, y, 寬, 高, 腳底 x, 腳底 y]
    const DECOR = [
        ['xd_sleigh', 1236, 604, 128, 112, 64, 92], ['xd_snowman', 842, 652, 96, 96, 47, 84], ['xd_gifts', 214, 318, 96, 96, 48, 80],
        ['xd_cane', 322, 1226, 80, 96, 40, 86], ['xd_cane', 528, 1226, 80, 96, 40, 86], ['xd_snowman', 1392, 938, 96, 96, 47, 84],
        ['xd_wreath', 602, 322, 72, 96, 36, 88], ['xd_wreath', 1398, 306, 72, 96, 36, 88], ['xd_gifts', 1612, 596, 96, 96, 48, 80], ['xd_cane', 1002, 446, 80, 96, 40, 86],
        ['xd_wreath', 298, 688, 72, 96, 36, 88], ['xd_snowman', 706, 1010, 96, 96, 47, 84]
    ].map(([img, x, y, w, h, ax, ay]) => ({ k: 3, img, t: { w, h, ax, ay, r: 0 }, x, y }))
    const PETS = {
        xp_ginger: { i: 0, s: 0.7, name: '薑餅小兵', say: '剛出爐的小衛兵，一步一步跟著你。' }, xp_snow: { i: 1, name: '雪糰', say: '怎麼滾都不會融化的小雪人。' },
        xp_deer: { i: 2, name: '紅鼻小馴鹿', say: '鼻子會發亮，替你找到遠處的戰利品。' }, xp_star: { i: 3, name: '聖夜星靈', fly: 1, say: '聖誕樹頂的星光化成的小精靈。' },
        cp_dog: { an: 1, cbt: 1, img: 'items/pet-dog.png', name: '旺財', say: '看家的小黑狗，認定你就跟到底。' }, cp_cat: { an: 1, cbt: 1, img: 'items/pet-cat.png', name: '黑喵', say: '脖子上的金鈴鐺一響，就是牠來了。' },
        wp_drake: { an: 1, fly: 1, cbt: 1, wb: 1, img: 'items/pet-drake.png', name: '小血月', say: '血月古龍留下的幼龍。還不會噴火，只會拍著翅膀跟在你後面。' }
    }
    // wb：血月古龍討伐成功時的專屬掉落（2027-01；和 cbt 一樣沒有的人不顯示）。fly＋an：一直拍翅膀飄在半空（素材只有一組拍翅動作，待機與移動共用；tools/pet_sheet_fly.py）
    // s：在世界裡的大小（薑餅小兵 2026-12-25 創辦人指定縮小 30%；視窗裡的圖示不變）
    // an：有待機與奔跑動畫的寵物（封測限定寵物，2026-12-30）：圖集各自一張，每格 64×48、8 欄（幀）× 16 列（待機 8 方向＋奔跑 8 方向，tools/pet_sheet.py）。cbt：只能從封測限定寵物禮包得到，沒有的人不顯示
    // 順序＝位置封包裡的編號（從 1 開始）：只能往後加，不能調換。舊版頁面不認得後面的編號，會當成沒帶寵物
    const PET_ORDER = ['xp_ginger', 'xp_snow', 'xp_deer', 'xp_star', 'cp_dog', 'cp_cat', 'wp_drake']
    for (const k of PET_ORDER) PETS[k].k = k
    const QN = ['白', '綠', '藍', '紫', '紅']
    const qc = (q) => (E.RARITY[q | 0] || E.RARITY[0])[1]

    const X = {
        info: null, at: 0, q: null, off: 0, ld: 0, stage: 0, grow: null, treeO: null, pets: null, petIm: null, petBusy: '', petT: 0, petNw: '', pet: null, petO: null,
        w: null, tab: 'give', qty: 0, sel: '', pick: '', all: false, arm: '', busy: false, msg: '', rev: null, hudG: null, sfx: false, bcT: 0
    }
    const petObj = () => ({ k: 3, img: 'xpet', t: { src: 'xpet', sx: 0, sw: 48, sh: 48, w: 44, h: 44, ax: 22, ay: 41, r: 0 }, x: 0, y: 0 })
    X.petO = petObj()
    const PV = { ok: new Map(), busy: false, t: 0, back: 0, off: false, n: 0, draws: 0 } // 別人的寵物：核對結果（鍵＝名稱・寵物・憑證）
    const PSEP = '\u0001'
    const XI = {}
    const srvNow = () => Date.now() + X.off
    const active = () => { const I = X.info; return !!(I && I.on && !(I.t2 && srvNow() > +I.t2)) }
    const ready = () => X.ld === 2 && active()
    const phase = () => (active() ? (X.info.ph | 0) : 0)

    function load() {
        if (X.ld) return
        X.ld = 1
        const keys = Object.keys(SWAP)
        Promise.resolve(E.webpReady).then(() => Promise.all([...keys.map((k) => E.fetchImg(E.aurl(SWAP[k])).then((im) => { XI[k] = im })), E.fetchImg(E.aurl(NPC_IMG)).then((im) => { E.IMG.npcSanta = im })]))
            .then(() => { if (X.ld === 1) X.ld = 2 }, () => { X.ld = 0 }) // 沒載到：下次讀活動狀態時再試；這段時間畫原本的村莊
        if (!X.sfx && E.sfxLoad) { X.sfx = true; try { E.sfxLoad(['xmas-jingle', 'xmas-grow']) } catch (_) { } }
    }
    // 活動結束：放掉聖誕素材（解碼後約 12 MB），回到原本的村莊
    function unload() {
        for (const k in XI) { try { E.imgFree(XI[k]) } catch (_) { } delete XI[k] }
        if (E.IMG.npcSanta) { try { E.imgFree(E.IMG.npcSanta) } catch (_) { } delete E.IMG.npcSanta }
        X.ld = 0; X.stage = 0; X.grow = null; X.treeO = null
    }
    // 寵物的圖：要畫的時候才下載（聖誕寵物四隻共用一張；封測限定寵物各自一張）。還沒載好回傳 null
    const PIM = {}, PAN = {} // PIM：檔案 → { im, ld, at }；PAN：有動畫的寵物代碼 → 圖（給 game.js 的城鎮繪製用）
    function petPic(D) {
        const f = D.img || PET_IMG, q = PIM[f] || (PIM[f] = { im: null, ld: 0, at: 0 })
        if (!q.im && !q.ld && performance.now() >= q.at) {
            q.ld = 1; q.at = performance.now() + 10000 // 沒載到：10 秒後才再試
            Promise.resolve(E.webpReady).then(() => E.fetchImg(E.aurl(f))).then((im) => { q.im = im; q.ld = 0; if (D.an) PAN[D.k] = im; else X.petIm = im }, () => { q.ld = 0 })
        }
        return q.im
    }
    const petLoad = () => { const u = petUse(); if (u) petPic(PETS[u]) }
    const petUse = () => { const P = X.pets, u = P && P.use; return u && PETS[u] && P.own && P.own[u] ? u : '' }
    // 「現在該畫哪張圖」：活動開著而且聖誕素材載好了才換；其他時候回傳 null（game.js 就用原本的圖）
    const im = (k) => (k === 'xpet' ? X.petIm : PAN[k] ? PAN[k] : X.ld === 2 && XI[k] && active() ? XI[k] : null)

    // ───────────────────────── 活動狀態 ─────────────────────────
    function apply(r) {
        const was = active()
        X.info = r && r.ok ? r : { on: false }; X.at = Date.now()
        if (r && r.now) X.off = +r.now - Date.now()
        if (r && r.pets) X.pets = r.pets
        if (active()) {
            load()
            const s = clamp(X.info.tree ? X.info.tree.stage | 0 : 1, 1, 5)
            if (!X.stage || s < X.stage) X.stage = s; else if (s > X.stage && !X.grow) growTo(s)
        } else if (was || X.ld) unload()
        petLoad(); bgmSync()
        if (X.w) { if (active() || X.tab === 'pet') render(); else close() }
        petEntry()
    }
    function poll(force) {
        if (X.q || !E.acct() || E.state !== 'town') return X.q
        if (!force && Date.now() - X.at < 60000) return null
        const t0 = performance.now() // 讀取途中剛好換了寵物：這份回應的寵物是舊的，不採用
        X.q = E.rpc('xmas_info', {}).then((r) => { X.q = null; if (r && r.pets && (X.petBusy || t0 < X.petT)) delete r.pets; apply(r) }, (e) => { X.q = null; X.at = Date.now() - 40000; if (E.noFn && E.noFn(e)) { X.at = Date.now() + 3600000; apply(null) } }) // 伺服器還沒有這個功能：一小時內不再問
        return X.q
    }
    function town() { X.at = Math.min(X.at, Date.now() - 55000); X.pet = null; poll(false); hudHide() }
    function bgmSync() {
        if (E.state !== 'town') return
        const want = E.townBgm(), now = E.bgmNow
        if (now !== want && (now === 'menu' || now === 'xmas')) E.playBgm(want, true)
    }
    function townTick(dt) {
        poll(false); bgmSync()
        if (X.info && X.info.on && X.info.t2 && srvNow() > +X.info.t2) apply({ ok: true, on: false, pets: X.pets, box: boxN(), odup: X.info.odup }) // 時間到：不等下一次輪詢
        if (X.bcT && Date.now() > X.bcT) { X.bcT = 0; poll(true) }
    }
    // 全服廣播：聖誕樹長大了／黑化聖誕老人被討伐 → 在城鎮的人各自延後幾秒重讀一次（內容以伺服器為準）
    function onBc() { if (E.state === 'town') X.bcT = Date.now() + 600 + Math.random() * 2500 }
    function growTo(s) {
        X.grow = { from: X.stage, to: s, t0: performance.now() / 1000, len: 2.6, done: false }
        if (E.state === 'town') { try { E.sfx('xmas-grow', 1, 0) } catch (_) { } E.tone(784, 0.5, 'triangle', 0.07); E.tone(1175, 0.7, 'triangle', 0.06, 0, 0.18); E.tone(1568, 0.9, 'sine', 0.05, 0, 0.36); E.gearToast(s >= 5 ? '🎄 聖誕樹完成了！' : '🎄 聖誕樹長大了！') }
    }

    // ───────────────────────── 村莊 ─────────────────────────
    // 聖誕樹：畫在水池的位置（game.js 畫水池之前先問這裡；回傳 true＝已經畫了聖誕樹）
    function tree(o, p) {
        if (!ready()) return false
        const now = performance.now() / 1000, g = X.grow
        let st = X.stage || 1, sc = 1, jx = 0
        if (g) {
            const u = (now - g.t0) / g.len
            if (u >= 1) { X.grow = null; X.stage = st = g.to }
            else if (u < 0.35) { st = g.from; jx = Math.sin(now * 70) * 2.2 * (u / 0.35) }
            else { st = X.stage = g.to; const k = clamp((u - 0.35) / 0.3, 0, 1), b = 1 - k; sc = 0.72 + 0.28 * (1 - b * b * b) + Math.sin(k * Math.PI) * 0.1 }
        }
        const S = TREE[st - 1], pic = XI['xt' + st], s = S.s * sc
        if (!pic) return false
        if (p.y < o.y && p.y > o.y - S.ay * 0.7 && Math.abs(p.x - o.x) < S.hw * 0.8) c.globalAlpha = 0.5 // 玩家走到樹後面：樹變半透明
        c.imageSmoothingEnabled = true
        c.drawImage(pic, o.x + jx - S.ax * s, o.y - S.ay * s, S.w * s, S.h * s)
        c.imageSmoothingEnabled = false; c.globalAlpha = 1
        X.treeO = o; X.treeS = st; X.treeK = s
        return true
    }
    // 接在日夜之後畫（世界座標）：燈串、星星、長大的光；最後是整個畫面的飄雪
    function townFx(L, Tp, vw, vh, t) {
        if (!ready()) { X.treeO = null; return }
        const o = X.treeO, lite = E.QL.lvl >= 2, night = E.DN && E.DN.on ? E.DN.n || 0 : 0
        if (o && o.x > L - 220 && o.x < L + vw + 220 && o.y > Tp - 60 && o.y < Tp + vh + 420) {
            const S = TREE[X.treeS - 1], s = X.treeK, ox = o.x - S.ax * s, oy = o.y - S.ay * s
            c.save(); c.globalCompositeOperation = 'lighter'
            // 夜晚：整棵樹的暖光（柔和，不刺眼）
            if (night > 0.05 && S.n) E.scnGlow(o.x, oy + (S.ty + S.by) / 2 * s, S.hw * 1.9 * s, (S.by - S.ty) * 0.75 * s, '255,200,120', 0.16 * night)
            // 燈串：位置由編號算出（不存狀態），各自慢慢明滅
            const n = lite ? Math.ceil(S.n / 2) : S.n
            for (let i = 0; i < n; i++) {
                const v = 0.16 + 0.8 * hs(i, X.treeS * 3 + 1), x = ox + (S.tx + (hs(i, X.treeS * 7 + 2) * 2 - 1) * S.hw * v * 0.86) * s, y = oy + (S.ty + (S.by - S.ty) * v) * s
                const a = 0.35 + 0.65 * Math.abs(Math.sin(t * (1.1 + hs(i, 5) * 1.6) + i * 1.9)), col = LIGHTS[i % 4]
                E.scnGlow(x, y, 9, 9, col, a * (0.42 + night * 0.4))
                c.globalAlpha = 0.45 + a * 0.55; c.fillStyle = `rgb(${col})`; c.fillRect(Math.round(x) - 1.5, Math.round(y) - 1.5, 3, 3); c.fillStyle = '#fff'; c.fillRect(Math.round(x) - 0.5, Math.round(y) - 1, 1, 1)
            }
            c.globalAlpha = 1
            if (S.star) { // 樹頂的星星：柔和的光暈＋四道慢慢轉的星芒
                const x = ox + S.star[0] * s, y = oy + S.star[1] * s, a = 0.55 + 0.2 * Math.sin(t * 2.1)
                E.scnGlow(x, y, 34, 34, '255,226,140', a * (0.5 + night * 0.4))
                c.strokeStyle = `rgba(255,240,190,${0.5 * a})`; c.lineWidth = 1.5
                for (let i = 0; i < 4; i++) { const an = t * 0.35 + i * Math.PI / 4, r = i % 2 ? 15 : 24; c.beginPath(); c.moveTo(x - Math.cos(an) * r, y - Math.sin(an) * r); c.lineTo(x + Math.cos(an) * r, y + Math.sin(an) * r); c.stroke() }
            }
            // 長大的演出：光從底座升起、擴散的光環、往上飄的光點
            const g = X.grow
            if (g) {
                const u = clamp((performance.now() / 1000 - g.t0) / g.len, 0, 1), T5 = TREE[g.to - 1], H5 = (T5.by - T5.ty) * T5.s, k = u < 0.35 ? u / 0.35 : 1 - (u - 0.35) / 0.65
                E.scnGlow(o.x, o.y - H5 * 0.5, T5.hw * 2.6, H5 * 0.9, '255,236,170', 0.75 * k)
                for (let i = 0; i < 3; i++) { const r = ((u * 1.6 + i * 0.22) % 1) * 190; c.strokeStyle = `rgba(255,236,170,${(1 - r / 190) * (1 - u * 0.7)})`; c.lineWidth = 4; c.beginPath(); c.ellipse(o.x, o.y - 6, r, r * 0.42, 0, 0, TAU); c.stroke() }
                c.fillStyle = '#fff3c8'
                for (let i = 0, m = lite ? 14 : 30; i < m; i++) { const ph = (u * 1.4 + hs(i, 9)) % 1; c.globalAlpha = (1 - ph) * Math.min(1, u * 6) * (1 - u * u); c.fillRect(Math.round(o.x + (hs(i, 4) * 2 - 1) * T5.hw * 1.3), Math.round(o.y - ph * H5 * 1.25), 3, 3) }
                c.globalAlpha = 1
            }
            c.restore()
        }
        X.treeO = null
        if (!(E.clearSky && E.clearSky())) snow(L, Tp, t, lite) // 跨年活動的那十分鐘是晴朗的夜空：飄雪先停
    }
    // 飄雪：螢幕座標、只由時間決定（不存粒子狀態），和第四章的做法相同；精簡特效時減量
    function snow(L, Tp, t, lite) {
        const W = E.W, H = E.H, n = Math.round(clamp(W * H / 9000, 26, 86) * (lite ? 0.45 : 1)), wind = Math.sin(t * 0.07) * 26 + 10
        c.save(); c.setTransform(E.DPR, 0, 0, E.DPR, 0, 0); c.fillStyle = '#f6f9ff'
        const px = L * E.ZOOM, py = Tp * E.ZOOM
        for (let i = 0; i < n; i++) {
            const d = hs(i, 6), sp = 22 + d * 46, s = 1.5 + d * 2.3
            const y = (((hs(i, 7) * (H + 40) + t * sp - py * (0.3 + d * 0.5)) % (H + 40)) + H + 40) % (H + 40) - 20
            const x = (((hs(i, 8) * (W + 60) + t * wind * (0.4 + d * 0.5) - px * (0.3 + d * 0.5) + Math.sin(t * 1.1 + i) * 9) % (W + 60)) + W + 60) % (W + 60) - 30
            c.globalAlpha = 0.5 + d * 0.42; c.fillRect(Math.round(x), Math.round(y), s, s)
        }
        c.restore()
    }
    // 城鎮的 y 排序清單：裝飾小物、自己的寵物
    function townList(list, L, Tp, vw, vh) {
        if (ready()) for (const o of DECOR) { if (o.x < L - 80 || o.x > L + vw + 80 || o.y < Tp - 20 || o.y > Tp + vh + 110) continue; list.push(o) }
        const u = petUse(), now = performance.now() / 1000; PV.draws = 0
        if (u && petPic(PETS[u])) { const p = E.town.p; list.push(petTown(X.pet || (X.pet = petNew(now)), X.petO, PETS[u], p, now, E.hid && E.hid() ? 0.5 : 0)) } // GM 隱身中：寵物跟著半透明
        if (petHide()) return
        for (const o of E.others.values()) {
            if (o.st || o.far || o.name === undefined || !o.ptK || o.x < L - 100 || o.x > L + vw + 100 || o.y < Tp - 20 || o.y > Tp + vh + 90) continue // 畫面外：不計算、不畫
            const k = petOk(o); if (!k) { o.ptG = null; continue }
            if (!petPic(PETS[k])) continue
            const g = o.ptG || (o.ptG = { P: petNew(now), O: petObj() })
            list.push(petTown(g.P, g.O, PETS[k], o, now, o.afk ? 0.5 : 0)); PV.draws++
        }
    }
    const petNew = (now) => ({ x: null, y: 0, sd: 1, dir: 0, lt: now, hop: 0, run: false, fr: 0 })
    // 有動畫的寵物：這一刻的圖格（列＝動作與方向、欄＝幀）與腳下影子的半寬（側面的身體比較長）
    const anX = (P) => (Math.floor(P.fr) % 8) * 64, anY = (P) => ((P.run ? 8 : 0) + P.dir) * 48, anSh = (P) => (P.dir % 4 ? 14 : 9)
    const anUp = (D, now) => (D.fly ? 13 + Math.sin(now * 2.6) * 2.5 : 0) // 會飛的：飄在半空、上下浮動（影子留在地上、比較小）
    function petTown(P, o, D, p, now, al) { // p：主人（自己或別人）；al：主人暫離時跟著半透明
        const lift = petStep(P, p.x, p.y, p.dir, now, 38, 6, D), t = o.t, s = D.s || 1
        if (D.an) { // 和聖誕寵物同樣的縮放（44／48）；腳底在圖格第 44 列
            const z = 44 / 48 * s; t.src = D.k; t.sx = anX(P); t.sy = anY(P); t.sw = 64; t.w = 64 * z; t.h = 48 * z; t.ax = 32 * z; t.ay = 42.5 * z + anUp(D, now); t.al = al; o.x = P.x; o.y = P.y
            c.fillStyle = 'rgba(0,0,0,0.24)'; c.beginPath(); c.ellipse(P.x, P.y, anSh(P) * s * (D.fly ? 0.75 : 1), 4.5 * s * (D.fly ? 0.75 : 1), 0, 0, TAU); c.fill()
            return o
        }
        t.src = 'xpet'; t.sy = 0; t.sw = 48; t.sx = (D.i * 8 + P.dir) * 48; t.w = t.h = 44 * s; t.ax = 22 * s; t.ay = 41 * s + lift; t.al = al; o.x = P.x; o.y = P.y
        c.fillStyle = 'rgba(0,0,0,0.24)'; c.beginPath(); c.ellipse(P.x, P.y, (10 - Math.min(4, lift * 0.2)) * s, 4 * s, 0, 0, TAU); c.fill()
        return o
    }

    // ───────────────────────── 別人的寵物（T-PETSHOW） ─────────────────────────
    const petHide = () => { // 畫質「流暢」：別人的寵物整個不處理。每一幀問一次，所以切換設定立即生效
        if (E.q() !== 'fast') { PV.off = false; return false }
        if (!PV.off) { PV.off = true; for (const o of E.others.values()) o.ptG = null }
        return true
    }
    // 自己的位置封包：a[32] = 寵物編號（PET_ORDER，從 1 開始）＋16 碼憑證。沒帶寵物就不加；前面不足的欄位補「沒有」（舊版用戶端不讀這一欄）
    //   t＝封包從 a[20] 開始的後半段
    const PKZ = [0, '', 0, '', 0, '', '', 0, 0, '', '', '']
    function pkt(t) {
        const u = petUse(), k = u && X.pets.tok; if (!k) return t
        return [...t, ...PKZ.slice(t.length), (PET_ORDER.indexOf(u) + 1) + k]
    }
    function seen(o, v) { // 收到別人的位置：記下他宣稱的寵物（還沒核對）。沒有這一欄＝收起來了，馬上消失
        const m = typeof v === 'string' && o.name !== undefined ? /^([1-9])([0-9a-f]{16})$/.exec(v) : null, k = m ? PET_ORDER[m[1] - 1] : ''
        const key = k ? o.name + PSEP + k + PSEP + m[2] : ''
        if (o.ptK !== key) { o.ptK = key; o.ptC = k || '' }
    }
    const petOk = (o) => (o.ptK && PV.ok.get(o.ptK) === true ? o.ptC : '')
    // 核對：只在村莊與觀戰（戰鬥中不發請求），把還沒核對過的人一次送出（最多 40 筆），同一個人只問一次。
    //   不限畫面內的人：一起打團本、世界 BOSS 的隊友要在出發前就核對好。
    async function petFlush() {
        const now = performance.now(); if (PV.busy || now - PV.t < 1500 || now < PV.back || !E.acct() || petHide()) return
        PV.t = now
        const q = new Set(); for (const o of E.others.values()) if (o.ptK && !PV.ok.has(o.ptK) && q.size < 40) q.add(o.ptK)
        if (!q.size) return
        const list = [...q]; PV.busy = true; PV.n++
        let r = null; try { r = await E.rpc('pet_show_ok', { p_q: list.map((k) => k.split(PSEP)) }) } catch (e) { PV.back = performance.now() + (E.noFn && E.noFn(e) ? 1e12 : 30000) }
        PV.busy = false; if (!Array.isArray(r)) return
        if (PV.ok.size > 400) PV.ok.clear()
        list.forEach((k, i) => PV.ok.set(k, r[i] === true))
    }
    // 戰場上別人的寵物：m＝團本／世界 BOSS 的隊友，或觀戰的對象。用名字（憑證綁定的就是名字）查大廳核對過的結果，每 2 秒查一次
    function petBattle(m, name, down) {
        if (petHide() || !name) { m.ptB = null; return }
        const now = E.G.t, g = m.ptB || (m.ptB = { n: '', k: '', at: -1, P: petNew(now) }), rt = performance.now()
        if (g.n !== name || rt > g.at) {
            g.n = name; g.at = rt + 2000; g.k = ''
            for (const o of E.others.values()) if (o.name === name) { g.k = petOk(o); if (g.k) break }
        }
        if (!g.k || down) return
        if (!petPic(PETS[g.k])) return
        PV.draws++; petField(g.P, PETS[g.k], m, now)
    }
    const mate = (m) => { if (m.cls && m.name && !m.lod) petBattle(m, m.name, m.down) } // 世界 BOSS 的簡化身影（lod 1）不畫寵物
    function petField(P, D, p, now) {
        const lift = petStep(P, p.x, p.y, p.dir | 0, now, 30, 8, D), z = D.s || 1, s = 0.9 * z
        if (D.an) {
            c.fillStyle = 'rgba(0,0,0,0.26)'; c.beginPath(); c.ellipse(P.x, P.y, anSh(P) * z * (D.fly ? 0.75 : 1), 4.5 * z * (D.fly ? 0.75 : 1), 0, 0, TAU); c.fill()
            c.drawImage(petPic(D), anX(P), anY(P), 64, 48, Math.round(P.x - 32 * s), Math.round(P.y - 42.5 * s - anUp(D, now)), 64 * s, 48 * s); return
        }
        c.fillStyle = 'rgba(0,0,0,0.26)'; c.beginPath(); c.ellipse(P.x, P.y, (10 - Math.min(4, lift * 0.2)) * z, 4 * z, 0, 0, TAU); c.fill()
        c.drawImage(X.petIm, (D.i * 8 + P.dir) * 48, 0, 48, 48, Math.round(P.x - 24 * s), Math.round(P.y - 45 * s - lift), 48 * s, 48 * s)
    }
    // 寵物的跟隨（城鎮與戰場共用）：待在主人面向的斜後方、慢一拍跟上；移動時一跳一跳（有動畫的寵物改成奔跑、停下播待機）。回傳離地高度
    function petStep(P, px, py, dir, now, ox, oy, D) {
        if (dir >= 1 && dir <= 3) P.sd = 1; else if (dir >= 5) P.sd = -1
        const tx = px + P.sd * ox, ty = py + oy, dt = clamp(now - P.lt, 0, 0.1); P.lt = now
        if (P.x == null || Math.abs(P.x - tx) > 260 || Math.abs(P.y - ty) > 260) { P.x = tx; P.y = ty }
        const dx = tx - P.x, dy = ty - P.y, d = Math.sqrt(dx * dx + dy * dy), k = 1 - Math.exp(-dt * 5.5)
        P.x += dx * k; P.y += dy * k
        const mv = d > (P.run ? 3.5 : 5) // 有動畫的寵物：跑起來之後要更靠近才停，速度忽快忽慢時不會一直切換動作
        if (mv) { P.dir = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 14) % 8; P.hop += dt * 9 } else { P.dir = dir | 0; P.hop = 0 }
        if (D.an) { // 奔跑的步伐跟著實際移動的距離走（一輪 8 幀約 84 px），腳不會打滑；太慢、太快時限制在每秒 7～20 幀
            if (D.fly) { P.run = mv; P.fr = (P.fr + dt * (mv ? 13 : 9)) % 8; return 0 } // 會飛的：一直拍翅膀，移動時拍快一點（不換動作、不重頭播）
            if (P.run !== mv) { P.run = mv; P.fr = 0 }
            P.fr = (P.fr + (mv ? clamp(d * k / 10.5, dt * 7, dt * 20) : dt * 6)) % 8
            return 0
        }
        return D.fly ? 14 + Math.sin(now * 2.6) * 3 : mv ? Math.abs(Math.sin(P.hop)) * 7 : Math.max(0, Math.sin(now * 2.4)) * 1.5
    }
    // 樹旁的進度牌、聖誕老人頭上的提示（螢幕座標）
    function townText(sx, sy) {
        if (!ready()) return
        const I = X.info, T = I.tree; if (!T) return
        const x = sx(950), y = sy(592 + 12) // 貼在樹的石座前緣（玩家走不進去的地方，不擋路）
        if (x < -120 || x > E.W + 120 || y < -40 || y > E.H + 40) return
        const st = Array.isArray(T.st) ? T.st : [0], sg = clamp(T.stage | 0, 1, st.length), done = !!T.done || sg >= st.length
        const a = +st[sg - 1] || 0, b = done ? +T.goal || a : +st[sg] || a, k = done ? 1 : clamp((T.total - a) / Math.max(1, b - a), 0, 1)
        const w = 148, h = 30, near = E.town.near && E.town.near.id === 'xtree'
        c.fillStyle = near ? 'rgba(90,24,16,0.94)' : 'rgba(20,17,13,0.84)'; E.rrect(x - w / 2, y - h / 2, w, h, 6); c.fill(); c.strokeStyle = '#d9b45a'; c.lineWidth = 1.5; c.stroke()
        c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'
        const bt = I.boss && I.boss.at ? +I.boss.at - srvNow() : null
        if (done) {
            c.fillStyle = '#ffe2a0'
            c.fillText(bt == null ? '🎄 聖誕樹完成！' : bt > 0 ? '☠ 黑化聖誕老人 ' + cd(bt) : '☠ 黑化聖誕老人來襲！', x, y + 4)
        } else {
            for (let i = 0; i < st.length; i++) { c.fillStyle = i < sg ? '#ffd766' : '#5a4a36'; c.beginPath(); c.arc(x - w / 2 + 14 + i * 9, y - 6, 3, 0, TAU); c.fill() } // 階段：亮了幾顆
            c.textAlign = 'right'; c.fillStyle = '#ffe2a0'; c.fillText(`${fmt(T.total)} / ${fmt(b)}`, x + w / 2 - 9, y - 2)
            c.fillStyle = '#2b2118'; c.fillRect(x - w / 2 + 9, y + 4, w - 18, 6)
            c.fillStyle = '#e0483c'; c.fillRect(x - w / 2 + 9, y + 4, Math.round((w - 18) * k), 6); c.fillStyle = '#ffd766'; c.fillRect(x - w / 2 + 9 + Math.round((w - 18) * k) - 1, y + 3, 2, 8)
        }
        // 手上有聖誕裝飾或寵物箱：聖誕老人頭上亮一個禮物
        const N = E.santa
        if (N && E.town.near !== N && ((I.ph === 1 && I.orn > 0) || I.box > 0) && E.advMark) E.advMark(sx(N.x), sy(N.y - E.npcTop(N)) - 60, E.town.p.at, '🎁')
    }
    const cd = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60; return d ? `${d} 天 ${h} 時` : h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}` }

    // ───────────────────────── 戰鬥：寵物的拾取範圍、聖誕裝飾掉落演出 ─────────────────────────
    const mag = () => { const u = petUse(), d = u && X.pets.def && X.pets.def[u]; return d ? clamp(+d.mag || 0, 0, 300) / 100 : 0 }
    // 擊殺一隻怪（game.js 的 killEnemy 呼叫）：照伺服器同一個算法判定這一隻掉不掉；只做演出，入帳以結算為準
    function kill(e) {
        const G = E.G, I = X.info
        if (!G || G.ghost || G.demo || !I || !I.on || I.ph !== 1 || !I.drop || e.sum) return
        const R = G.run; if (!R || !R.srv || R.void) return // 團本、世界 BOSS、演習、測試場沒有場次編號：不掉
        const B = G.xm || (G.xm = { mob: 0, elite: 0, n: 0, got: 0, fx: [], seed: -1 }), D = I.drop
        let n = 0, idx = 0, rate = 0
        if (e.d.boss) n = (e.tier === 2 ? D.lord : D.king) | 0
        else if (e.elite) { idx = 1000000 + ++B.elite; rate = D.elite | 0 }
        else { idx = ++B.mob; rate = D.mob | 0 }
        if (idx) {
            if (B.seed < 0 && R.id) B.seed = parseInt(String(R.id).replace(/-/g, '').slice(0, 8), 16)
            if (B.seed >= 0 && xh(B.seed, idx) % 100000 < rate) n = 1
        }
        for (; n > 0 && B.n < (D.cap | 0 || 40); n--) { B.n++; B.fx.push({ x: e.x, y: e.y, t0: G.t, a: Math.random() * TAU, d: 26 + Math.random() * 22 }) }
    }
    // 跟著自己的角色畫（game.js 的 drawPlayer 呼叫）：寵物、掉出來飛向玩家的聖誕裝飾
    function battle(p) {
        const G = E.G; if (!G || G.demo) return
        if (G.ghost) return petBattle(G, E.watch(), p.dead)
        if (X.hudG !== G) { X.hudG = G; hudHide(); X.pet = null }
        const u = petUse()
        if (u && !p.dead && petPic(PETS[u])) {
            petField(X.pet || (X.pet = petNew(G.t)), PETS[u], p, G.t)
        }
        const B = G.xm; if (!B || !B.fx.length) return
        const pic = XI.xi_orn
        for (let i = B.fx.length - 1; i >= 0; i--) {
            const f = B.fx[i], t = G.t - f.t0
            if (t >= 1.05) { B.fx.splice(i, 1); B.got++; hud(B.got); E.tone(1568, 0.09, 'triangle', 0.05); E.tone(2093, 0.14, 'triangle', 0.04, 0, 0.06); continue }
            let x, y, lift
            const lx = f.x + Math.cos(f.a) * f.d, ly = f.y + Math.sin(f.a) * f.d * 0.6
            if (t < 0.55) { const k = t / 0.55; x = f.x + (lx - f.x) * k; y = f.y + (ly - f.y) * k; lift = Math.sin(k * Math.PI) * 34 + 6 } // 彈出來、落地
            else { const k = (t - 0.55) / 0.5, e2 = k * k; x = lx + (p.x - lx) * e2; y = ly + (p.y - 24 - ly) * e2; lift = 6 * (1 - k) } // 飛向玩家
            c.save(); c.globalCompositeOperation = 'lighter'; E.scnGlow(x, y - lift, 16, 16, '255,90,80', 0.5); c.restore()
            if (pic) c.drawImage(pic, Math.round(x - 11), Math.round(y - lift - 11), 22, 22)
            else { c.fillStyle = '#e0362c'; c.beginPath(); c.arc(x, y - lift, 6, 0, TAU); c.fill() }
        }
    }
    function hud(n) {
        let el = $('#xmHud')
        if (!el) { const h = $('#hud'); if (!h) return; css(); el = document.createElement('div'); el.id = 'xmHud'; el.innerHTML = `<i style="background-image:url(${E.aurl(ICO.orn)})"></i><b></b>`; h.appendChild(el) }
        el.querySelector('b').textContent = '×' + n; el.classList.remove('hidden', 'pop'); void el.offsetWidth; el.classList.add('pop')
    }
    function hudHide() { const el = $('#xmHud'); if (el) el.classList.add('hidden') }
    // 結算畫面的一列（sum.xo＝伺服器這一場入帳的聖誕裝飾）
    const sumHtml = (s) => (s && s.xo > 0 ? settled(s) || `<div class="xmsum"><span><i style="background-image:url(${E.aurl(ICO.orn)})"></i>聖誕裝飾</span><b>+${s.xo | 0}</b></div>` : '')
    function settled(s) { css(); hudHide(); if (!s._xm && X.info && X.info.on) { s._xm = 1; X.info.orn = (X.info.orn | 0) + (s.xo | 0); X.at = 0 } return '' } // 先把手上的數量加上去（回城後會再向伺服器讀一次）

    // ───────────────────────── 聖誕老人的視窗 ─────────────────────────
    const WHY = { banned: '帳號無法使用。', restart: '伺服器即將維護，請稍後再來。', ops: '這個功能暫停中（營運維護）。', off: '聖誕活動目前沒有開放。', none: '手上沒有聖誕裝飾——去狩獵怪物收集吧！', bad: '兌換失敗，請再試一次。', limit: '這項已經兌換過了。', pts: '聖誕點數不夠。', stale: '資料同步中，請再試一次。', full: '背包空間不夠：先整理背包再來兌換。', net: '連線不穩，這次沒有完成，請再試一次。', old: '伺服器正在更新，請稍後再試。' }
    function css() {
        if ($('#xmCss')) return
        const st = document.createElement('style'); st.id = 'xmCss'
        st.textContent = `#xmHud{position:absolute;left:50%;top:74px;transform:translateX(-50%);display:flex;align-items:center;gap:4px;padding:2px 10px 2px 4px;border-radius:14px;background:#14110dcc;border:1px solid #d9b45a88;color:#ffe2a0;font-family:inherit;font-weight:bold;font-size:15px;line-height:1;pointer-events:none;z-index:2}
#xmHud i,.xmsum i{display:inline-block;width:22px;height:22px;background:center/100% 100% no-repeat;image-rendering:pixelated;vertical-align:middle}#xmHud.pop{animation:xmPop .3s}.xmsum i{margin-right:4px}.xmsum b{color:#ff9a8a}
@keyframes petAn{to{background-position-x:112.069%}}@keyframes petAw{to{background-position-x:114.2857%}}
@keyframes xmPop{0%{transform:translateX(-50%) scale(1.5);filter:brightness(2)}100%{transform:translateX(-50%) scale(1)}}
#xms{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:#04070ccc}
#xms .xw{width:min(96vw,560px);max-height:96vh;display:flex;flex-direction:column;text-align:center}#xms .xw.solo{min-height:min(350px,96vh)}
#xms .xtop{display:flex;gap:8px;justify-content:center;align-items:center;margin:2px 0 6px}#xms .xc{display:flex;align-items:center;gap:4px;padding:2px 12px 2px 4px;border-radius:14px;background:#14110d;border:1px solid #5a4a36;font-family:inherit;font-weight:bold;font-size:16px;line-height:1;color:#ffe2a0;font-variant-numeric:tabular-nums}
#xms .xi{display:inline-block;width:24px;height:24px;background:center/100% 100% no-repeat;image-rendering:pixelated;flex:none;vertical-align:middle}
#xms .xtabs{display:flex;gap:4px;margin-bottom:6px}#xms .xtabs button{flex:1;min-height:44px;border:1px solid #6a5636;border-radius:5px 5px 0 0;background:#1c1610;color:#c9b88e;font-family:inherit;font-weight:bold;font-size:16px;cursor:pointer;letter-spacing:2px}
#xms .xtabs button.on{background:linear-gradient(#7a2414,#3a0e08);color:#ffe9b0;border-color:#d9b45a}#xms .xtabs button em{font-style:normal;margin-left:4px;padding:0 6px;border-radius:9px;background:#e0483c;color:#fff;font-size:12px}
#xms .xbody{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:2px}
#xms .xmsg{min-height:20px;margin-top:4px;font-size:14px;color:#ffb89a}#xms .xmsg.ok{color:#b6f0a0}
#xms .xg{display:flex;gap:12px;align-items:center;justify-content:center}#xms .xtree{position:relative;flex:none;width:170px;height:190px;border-radius:8px;background:radial-gradient(circle at 50% 70%,#2b3a56,#0c1220 75%);overflow:hidden}
#xms .xtree img{position:absolute;left:50%;bottom:4px;transform:translateX(-50%);max-width:96%;max-height:96%;image-rendering:pixelated}#xms .xtree u{position:absolute;inset:0;background:radial-gradient(circle,#fff 0 1px,transparent 1.5px) 0 0/34px 38px,radial-gradient(circle,#fff 0 1px,transparent 1.5px) 17px 19px/46px 52px;opacity:.5;animation:xmSnow 6s linear infinite}
@keyframes xmSnow{to{background-position:8px 76px,25px 123px}}
#xms .xgr{flex:1;min-width:0;display:flex;flex-direction:column;gap:7px;align-items:stretch}#xms .xpip{display:flex;gap:6px;justify-content:center}#xms .xpip i{width:12px;height:12px;border-radius:50%;background:#3a3024;border:1px solid #6a5636}#xms .xpip i.on{background:#ffd766;box-shadow:0 0 6px #ffd766}
#xms .xbar{position:relative;height:20px;border-radius:10px;background:#1a1410;border:1px solid #6a5636;overflow:hidden}#xms .xbar i{position:absolute;left:0;top:0;bottom:0;background:linear-gradient(#f0584a,#b3261e)}#xms .xbar span{position:relative;font-family:inherit;font-weight:bold;font-size:13px;line-height:20px;color:#fff;text-shadow:0 1px 2px #000}
#xms .xhint{font-size:13px;color:#bfae8a}#xms .xq{display:flex;gap:5px;justify-content:center}#xms .xq button{min-width:52px;min-height:40px;border:1px solid #6a5636;border-radius:5px;background:#1c1610;color:#e9dfc6;font-family:inherit;font-weight:bold;font-size:14px;cursor:pointer}#xms .xq button.on{border-color:#ffd766;color:#ffd766;background:#3a2a12}
#xms .go{min-width:0;min-height:50px;font-size:18px}#xms .go .xi{margin:0 2px}
#xms .xshop{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}#xms .xit{position:relative;display:flex;flex-direction:column;align-items:center;gap:2px;min-height:96px;padding:6px 2px 4px;border:1px solid #5a4a36;border-radius:6px;background:#17120d;color:#e9dfc6;font:inherit;cursor:pointer}
#xms .xit.sel{border-color:#ffd766;background:#2e2212;box-shadow:0 0 8px #ffd76655}#xms .xit.out{opacity:.45}#xms .xit .big{width:44px;height:44px}#xms .xit .nm{font-size:12.5px;line-height:1.15}#xms .xit .pr{display:flex;align-items:center;gap:2px;font-family:inherit;font-weight:bold;font-size:14px;line-height:1;color:#ffe2a0}#xms .xit .pr .xi{width:18px;height:18px}
#xms .xit em{position:absolute;right:3px;top:3px;font-family:inherit;font-weight:normal;font-style:normal;font-size:11px;line-height:1;padding:2px 4px;border-radius:3px;background:#5a1c14;color:#ffd0c0}#xms .xit.out em{background:#333;color:#aaa}
#xms .xdet{margin-top:6px;padding:6px;border:1px solid #5a4a36;border-radius:6px;background:#120e0a;text-align:left}#xms .xdet .hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap}#xms .xdet .hd b{flex:1;font-size:15px}#xms .xdet .hd .go{min-height:46px;padding:4px 16px;font-size:16px}
#xms .xpk{display:grid;grid-template-columns:repeat(auto-fill,minmax(46px,1fr));gap:2px;margin:6px 0;max-height:150px;overflow:auto}#xms .xpk .slot.bad{opacity:.5}
#xms .xfil{display:flex;gap:4px}#xms .xfil button{min-height:36px;padding:2px 10px;border:1px solid #6a5636;border-radius:4px;background:#1c1610;color:#c9b88e;font-family:inherit;font-size:13px;cursor:pointer}#xms .xfil button.on{color:#ffd766;border-color:#ffd766}
#xms .xtip{font-size:13px;line-height:1.45;padding:4px 2px}#xms .xtip .tn{font-weight:bold;font-size:15px}#xms .xtip .tt,#xms .xtip .td{color:#a99f88}#xms .xtip .tbad{color:#ff8a7a}#xms .xtip .tnb{color:#ffd0a0}#xms .xtip small{color:#a99f88}
#xms .xbeta{font-size:12.5px;color:#9fd0ff;margin-top:4px}
#xms .xpets{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}#xms .xpet{display:flex;flex-direction:column;align-items:center;gap:3px;padding:6px 2px;border:2px solid #4a3e2e;border-radius:7px;background:#17120d;color:#e9dfc6;font:inherit;cursor:pointer;min-height:128px}
#xms .xpet .sp{width:48px;height:48px;background:0 0/3200% 100% no-repeat;image-rendering:pixelated;transform:scale(1.25);margin:6px 0 4px}#xms .xpet.no{cursor:default;border-style:dashed;background:#0f0c09;color:#8f8672}#xms .xpet.no .sp{filter:grayscale(1) brightness(.6) opacity(.45)}#xms .xpet.no .nm,#xms .xpet.no .mg{opacity:.55}#xms .xpet .nm{font-family:inherit;font-weight:bold;font-size:13px;line-height:1.1}#xms .xpet .mg{font-size:12.5px;color:#cfe8ff}
#xms .xpet{position:relative}#xms .xpet .st{align-self:stretch;margin:-6px -2px 0;padding:2px 0;border-radius:4px 4px 0 0;font-size:12px;line-height:1.3;background:#2b3b24;color:#b6f0a0}#xms .xpet.no .st{background:#1c1814;color:#8f8672}#xms .xpet.use{background:#2e2212;box-shadow:0 0 0 2px #ffd766,0 0 14px #ffd76655}#xms .xpet.use .st{background:#ffd766;color:#2a1c0a;font-weight:bold}
#xms .xpet .tg{margin-top:auto;min-width:72%;font-size:14px;font-weight:bold;padding:5px 8px;border-radius:4px;border:1px solid #d9b45a;background:linear-gradient(#7a2414,#3a0e08);color:#ffe9b0}#xms .xpet.use .tg{background:#1c160e;color:#cfc4a8;border-color:#8a6a2a}#xms .xpet[disabled]{cursor:default}#xms .xpets.wait .xpet:not(.no){opacity:.7}#xms .xpet .nw{position:absolute;right:4px;top:24px;font-style:normal;font-size:11px;font-weight:bold;padding:0 6px;border-radius:8px;background:#e0483c;color:#fff}
#xms .xpnow{display:flex;align-items:center;gap:12px;margin-bottom:6px;padding:4px 10px;border:1px solid #d9b45a88;border-radius:7px;background:radial-gradient(ellipse at 14% 60%,#d9b45a3d,#14110d 60%);text-align:left}#xms .xpnow .sp{flex:none;width:48px;height:48px;background:0 0/3200% 100% no-repeat;image-rendering:pixelated;transform:scale(1.25)}#xms .xpnow .t{flex:1;min-width:0;line-height:1.3}#xms .xpnow small{display:block;font-size:12px;color:#ffd766}#xms .xpnow b{display:block;font-size:17px}#xms .xpnow .t span{font-size:13px;color:#cfe8ff}#xms .xpnow.off{border-style:dashed;border-color:#6a5636;background:#14110d;min-height:52px}#xms .xpnow.off small,#xms .xpnow.off .t span{color:#a99f88}#xms .xpnow .btn{flex:none;min-width:84px;min-height:44px;padding:4px 14px;font-size:15px}
#xms .xpets.n5{grid-template-columns:repeat(5,1fr)}#xms .xpack{display:flex;align-items:center;gap:10px;width:100%;margin-bottom:6px;padding:6px 10px;border:2px solid #ffd766;border-radius:7px;background:radial-gradient(ellipse at 12% 60%,#6a5a34,#2a2010 60%);color:#e9dfc6;font:inherit;text-align:left;cursor:pointer}#xms .xpack i{flex:none;width:52px;height:52px;background:center/100% 100% no-repeat;image-rendering:pixelated}#xms .xpack span{flex:1;min-width:0;font-size:13px;line-height:1.35}#xms .xpack b{display:block;font-size:15.5px;color:#ffe2a0}#xms .xpack u{flex:none;text-decoration:none;font-size:15px;font-weight:bold;padding:11px 14px;border-radius:4px;border:1px solid #d9b45a;background:linear-gradient(#7a2414,#3a0e08);color:#ffe9b0}
#xms .xpcnt{display:flex;justify-content:space-between;font-size:13px;color:#ffe2a0;margin:0 2px 4px}#xms .xpcnt span{color:#a99f88}#xms .xrev .bts{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}#xms .xrev .bts .btn{min-width:120px;min-height:46px}
#xms .xbox{display:flex;align-items:center;justify-content:center;gap:10px;margin-top:8px;flex-wrap:wrap}#xms .xbox .xi{width:44px;height:44px}#xms .xbox b{font-size:16px}
#xms .xrev{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:radial-gradient(circle,#16223a,#060a12 75%);border-radius:6px;overflow:hidden}
#xms .xrev .bx{width:96px;height:96px;background:center/100% 100% no-repeat;image-rendering:pixelated;animation:xmShake .9s ease-in both}#xms .xrev.done .bx{display:none}
@keyframes xmShake{0%{transform:scale(.9)}20%{transform:rotate(-5deg)}35%{transform:rotate(6deg)}50%{transform:rotate(-8deg) scale(1.06)}65%{transform:rotate(9deg)}80%{transform:rotate(-11deg) scale(1.12)}100%{transform:rotate(0) scale(1.25);filter:brightness(2.4)}}
#xms .xrev .ray{position:absolute;left:50%;top:50%;width:520px;height:520px;margin:-260px;border-radius:50%;opacity:0;background:conic-gradient(from 0deg,transparent 0 8%,var(--q) 10% 14%,transparent 16% 30%,var(--q) 33% 36%,transparent 38% 55%,var(--q) 58% 62%,transparent 64% 80%,var(--q) 83% 86%,transparent 88%);-webkit-mask:radial-gradient(circle,#000 10%,transparent 68%);mask:radial-gradient(circle,#000 10%,transparent 68%)}
#xms .xrev.done .ray{opacity:.55;animation:xmSpin 9s linear infinite}@keyframes xmSpin{to{transform:rotate(360deg)}}
#xms .xrev .res{display:none;position:relative;flex-direction:column;align-items:center;gap:6px;animation:xmIn .5s ease-out both}#xms .xrev.done .res{display:flex}
@keyframes xmIn{0%{opacity:0;transform:scale(.4)}60%{transform:scale(1.15)}100%{opacity:1;transform:none}}
#xms .xrev .res .sp{width:48px;height:48px;background:0 0/3200% 100% no-repeat;image-rendering:pixelated;transform:scale(2.6);margin:44px 0 40px;filter:drop-shadow(0 0 6px var(--q))}#xms .xrev .res .slot{transform:scale(1.7);margin:22px 0;filter:drop-shadow(0 0 8px var(--q))}
#xms .xrev .res b{font-size:20px;color:var(--q);text-shadow:0 0 10px #000}#xms .xrev .res span{font-size:14px;color:#e9dfc6}#xms .xrev .fl{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none}#xms .xrev.done .fl{animation:xmFl .45s ease-out}@keyframes xmFl{0%{opacity:.9}100%{opacity:0}}
#xms .xrev .btn{position:relative;min-width:140px;min-height:46px}
#xms .xrload{padding:40px 0}
#xms .xrev3{display:flex;gap:6px}#xms .xrev3 .ev{flex:1;display:flex;flex-direction:column;gap:3px;padding:6px 2px;border:1px solid #4a3e2e;border-radius:6px;background:#17120d;color:#8f8672;line-height:1.1}#xms .xrev3 .ev b{font-size:14px}#xms .xrev3 .ev span{font-size:12.5px}
#xms .xrev3 .ev.done{border-color:#5d8a4a;color:#b6f0a0;background:#16200f}#xms .xrev3 .ev.run{border-color:#e0483c;color:#ffb0a0;background:#2a100c;animation:xrPulse 1.2s ease-in-out infinite alternate}#xms .xrev3 .ev.soon.next{border-color:#d9b45a;color:#ffe2a0}
@keyframes xrPulse{to{box-shadow:0 0 10px #e0483c88}}
#xms .xrfin{margin:6px 0;font-size:13px;color:#ffd9a0}#xms .xrfin.lock{padding:5px;border:1px solid #d9b45a;border-radius:6px;background:linear-gradient(#3a2a12,#1c1408);color:#ffe9b0;font-weight:bold}
#xms .xrb{margin:0 0 6px;padding:5px;border:1px solid #e0483c;border-radius:6px;background:#2a100c}
#xms .xrw{display:inline-flex;gap:8px;align-items:center;font-weight:bold;font-size:13px;color:#ffe2a0;line-height:1;white-space:nowrap}#xms .xrw span{display:inline-flex;align-items:center;gap:1px}#xms .xrw .xi{width:20px;height:20px}
#xms .xrme{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;margin-bottom:6px;padding:6px 8px;border:1px solid #6fa8dc;border-radius:6px;background:#101a26;color:#cfe8ff;font-size:14px}#xms .xrme b{color:#fff;font-size:16px}
#xms .xrl{--c:34px minmax(0,1fr) repeat(var(--n),58px) 66px;text-align:right;font-variant-numeric:tabular-nums}
#xms .xrh,#xms .xrr{display:grid;grid-template-columns:var(--c);align-items:center;column-gap:2px;padding:0 6px}#xms .xrh{font-size:12px;color:#8f8672;padding-bottom:2px}#xms .xrh :nth-child(2),#xms .xrr .nm{text-align:left}
#xms .xrr{min-height:34px;border-bottom:1px solid #2a221a;font-size:14px;color:#e9dfc6}#xms .xrr .rk{justify-self:center;font-style:normal;font-weight:bold;color:#a99f88}#xms .xrr .nm{display:flex;align-items:baseline;gap:6px;min-width:0;padding-left:4px}#xms .xrr .nm b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#xms .xrr .nm small{flex:none;font-size:11.5px;color:#a99f88}
#xms .xrr .sc{color:#bfae8a;font-size:13px}#xms .xrr .tot{font-weight:bold;color:#ffe2a0}#xms .xrr.me{background:#14283c;box-shadow:inset 3px 0 #6fa8dc}#xms .xrr.none .nm{color:#6f6654}
#xms .xrr.top{min-height:56px;margin-bottom:4px;border:1px solid var(--m);border-radius:7px;background:linear-gradient(90deg,var(--mb),#17120d 70%);row-gap:0;padding-top:4px;padding-bottom:4px}#xms .xrr.top .rk{width:28px;height:28px;border-radius:50%;line-height:28px;text-align:center;font-size:16px;color:#1c1408;background:radial-gradient(circle at 35% 30%,#fff,var(--m) 45%,var(--md));box-shadow:0 0 8px var(--m);grid-row:span 2}
#xms .xrr.top .nm b{font-size:16px;color:var(--m)}#xms .xrr.top .tot{font-size:16px;color:var(--m)}#xms .xrr.top .xrw{grid-column:2/-1;justify-self:start;padding-left:4px}
#xms .xrr.r1{--m:#ffd766;--md:#a8741a;--mb:#4a3610;box-shadow:0 0 12px #ffd76640}#xms .xrr.r2{--m:#dfe6ee;--md:#7d8894;--mb:#2e343c}#xms .xrr.r3{--m:#e2a06a;--md:#8a4f22;--mb:#3c2414}
#xms .xrt{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;padding:4px 8px;border-radius:5px;background:linear-gradient(90deg,#3a0e08,#1c1610);border-left:3px solid #d9b45a;font-size:13px;color:#ffe9b0;text-align:left}
#xms .xtest{margin-top:6px;font-size:12px;color:#8f8672;text-align:left}#xms .xtest summary{cursor:pointer;min-height:30px;line-height:30px}#xms .xtest button{min-height:36px;margin:2px;padding:2px 8px;border:1px solid #4a3e2e;border-radius:4px;background:#17120d;color:#c9b88e;font-family:inherit;font-size:12px;cursor:pointer}
@media (max-width:520px){#xms .xg{flex-direction:column;gap:6px}#xms .xtree{width:150px;height:150px}#xms .xgr{width:100%}#xms .xshop{grid-template-columns:repeat(4,1fr);gap:4px}#xms .xit .nm{font-size:11.5px}#xms .xpets,#xms .xpets.n5{grid-template-columns:repeat(2,1fr)}#xms .xpack{gap:8px;padding:6px}#xms .xpack u{padding:12px 10px;font-size:14px}#xms .xpet{min-height:112px}#xms .xtabs button{font-size:15px;letter-spacing:0}#xms .xrl{--c:28px minmax(0,1fr) repeat(var(--n),44px) 52px}#xms .xrh,#xms .xrr{padding:0 2px}#xms .xrr{font-size:13px}#xms .xrr .sc{font-size:12px}#xms .xrr .nm{flex-direction:column;gap:0;align-items:flex-start}#xms .xrr .nm b{max-width:100%}#xms .xrr.top .nm b,#xms .xrr.top .tot{font-size:14.5px}#xms .xrw{gap:6px;font-size:12.5px}}
@media (max-height:520px){#xms .xw{width:min(98vw,760px);max-height:99vh;padding:6px 10px 4px}#xms .wtitle{display:none}#xms .xtop{position:absolute;right:40px;top:2px;margin:0;gap:4px}#xms .xc{font-size:14px;padding:1px 8px 1px 2px}#xms .xtabs{margin:0 250px 4px 0}#xms .xtabs button{min-height:40px;font-size:15px}#xms .xtree{width:130px;height:150px}#xms .xshop{grid-template-columns:repeat(8,1fr)}#xms .xit{min-height:84px}#xms .xpet{min-height:104px}#xms .xpk{max-height:92px}#xms .wx2{position:absolute;right:-2px;top:-2px}#xms .xmsg{min-height:16px;margin-top:2px;font-size:13px}#xms .xtabs button{letter-spacing:0}#xms .xrtop{display:flex;gap:6px;align-items:stretch}#xms .xrtop .xrev3{flex:1.2}#xms .xrtop .xrfin{flex:1;margin:0;display:flex;align-items:center;justify-content:center}#xms .xrev3 .ev{padding:3px 2px}#xms .xrme{margin:4px 0;padding:3px 8px}#xms .xrb{margin:4px 0 0;padding:2px 6px;gap:8px;flex-wrap:nowrap}#xms .xrb .xi{width:30px;height:30px}#xms .xrb .go{min-height:38px;flex:none}#xms .xrb b{flex:none}#xms .xrb .xhint{flex-basis:auto!important;font-size:12px;text-align:left}#xms .xrr.top{min-height:40px;margin-bottom:3px;padding-top:2px;padding-bottom:2px}#xms .xrr.top .rk{grid-row:1;grid-column:1}#xms .xrr.top .nm{grid-row:1;grid-column:2}#xms .xrr.top .xrw{grid-column:2;grid-row:1;justify-self:end;padding-right:8px}}
#xms .wx2{display:none}@media (max-height:520px){#xms .wx2{display:block}}`
        document.head.appendChild(st)
    }
    // 領獎畫面（src/cbtrw.js）用：寵物的名稱、品質顏色與圖；不認得的寵物回傳空的名稱與圖
    const RIM = 'filter:drop-shadow(0 0 1px #f0e2b4cc) drop-shadow(0 0 3px #c9b06a99)' // 黑色的寵物在深色介面上看不清楚：圖示外圍加一圈淡光
    const petFace = (k) => { const D = PETS[k], d = ((X.pets && X.pets.def) || {})[k] || {}; return { name: D ? D.name : '', c: qc(d.q | 0), sp: D && D.an ? `background-image:url(${E.aurl(D.img)});background-size:1066.6667% 1600%;background-position:1.7241% 46.6667%;${RIM}` : D ? `background-image:url(${E.aurl(PET_IMG)});background-position:${(D.i * 8 / 31) * 100}% 0` : '' } }
    // 會動的樣子：petLive＝和 petFace 同一格、正方形的圖示（待機）；petArt＝完整的圖格（容器比例 4:3），run 奔跑、dir 方向。聖誕寵物沒有動畫，用原本的圖
    const petLive = (k) => petFace(k).sp + (PETS[k] && PETS[k].an ? ';animation:petAn 1.33s steps(8) infinite' : '')
    const petArt = (k, run, dir) => { css(); const D = PETS[k]; return D && D.an ? `background-image:url(${E.aurl(D.img)});background-size:800% 1600%;background-position:0 ${((run ? 8 : 0) + dir) / 15 * 100}%;animation:petAw ${run ? 0.52 : 1.33}s steps(8) infinite` : '' }
    const packFace = () => `background-image:url(${E.aurl('items/pet-pack.png')});${RIM}`
    // 封測限定寵物禮包：{ ks, k }；packOpen＝手上有一份還沒選的
    const pack = () => (X.pets && X.pets.pack) || null
    const packOpen = () => { const q = pack(); return !!q && !q.k && Array.isArray(q.ks) && q.ks.length === 2 && q.ks.every((k) => PETS[k]) }
    const boxFace = () => `background-image:url(${E.aurl(ICO.petbox)})`
    const ico = (k) => `<i class="xi" style="background-image:url(${E.aurl(ICO[k])})"></i>`
    const shopName = (it) => (it.pick ? '自選紫色' + ({ w: '武器', a: '防具', c: '飾品' }[it.pick] || '裝備') : it.box ? '隨機紅色裝備箱' : (E.ITEMS[it.k] ? E.ITEMS[it.k].name : it.k))
    const shopIco = (it) => (it.pick ? `<i class="xi big" style="background-image:url(${E.aurl(ICO.pick)})"></i>` : it.box ? `<i class="xi big" style="background-image:url(${E.aurl(ICO.red)})"></i>` : E.ITEMS[it.k] ? `<span class="slot q${E.ITEMS[it.k].q || 0}"><i class="ico" style="${E.icoPos(E.ITEMS[it.k])}"></i>${it.n > 1 ? `<b>×${it.n}</b>` : ''}</span>` : '')
    const bought = (it) => { const b = X.info.buys || {}; return it.lim > 0 && (b[it.id] | 0) >= it.lim }
    const myCls = () => E.clsOf(E.save.cls)

    // 寵物與還沒開的寵物箱是永久的，活動沒開也照常看得到、開得了（P0-18）
    const boxN = () => (X.info ? X.info.box | 0 : 0)
    const petAny = () => boxN() > 0 || packOpen() || !!(X.pets && Object.keys(X.pets.own || {}).length)
    // 寵物視窗的入口：角色裝備視窗的角色下方，直接寫出目前出戰的寵物。有寵物或寵物箱的人才看得到
    function petEntry() {
        const row = document.querySelector('#eqMore'); if (!row) return
        let b = document.querySelector('#eqPet')
        if (!b) {
            if (!petAny()) return
            css(); b = document.createElement('button'); b.id = 'eqPet'; b.type = 'button'; b.className = 'btn eqb'; b.title = '寵物'
            b.onclick = () => openPets(); row.appendChild(b)
        }
        const n = boxN(), pk = packOpen(), u = petUse(), c = u ? petFace(u).c : '#a99f88', h = `${u ? `<i class="sp" style="${petFace(u).sp}"></i>` : pk ? `<i class="xi" style="${packFace()}"></i>` : ico('petbox')}<span><small>寵物</small><b style="--c:${c}">${u ? PETS[u].name : '未出戰'}</b></span>${pk ? '<em title="還沒打開的封測限定寵物禮包">禮包</em>' : n ? `<em title="還沒打開的寵物箱">${n}</em>` : ''}`
        b.classList.toggle('hidden', !petAny()); if (b._h !== h) { b._h = h; b.innerHTML = h }
    }
    const openPets = () => open('pet', true)
    // solo＝只開寵物視窗（從裝備視窗或領獎畫面進來，和聖誕老人無關）；活動沒開時一律是這種
    async function open(tab, solo) {
        if (!E.acct()) return E.gearToast(solo ? '要登入帳號才能使用寵物。' : '要登入帳號才能參加聖誕活動。', true)
        if (!X.info || Date.now() - X.at > 5000) { const q = poll(true); if (q) await q }
        if (!petAny() && (solo || !active())) return E.gearToast(solo ? '還沒有寵物。' : WHY.off, true)
        X.solo = !!solo || !active()
        close(); css(); E.hideTip(); if (E.joyStop) E.joyStop()
        X.tab = tab || (active() ? (X.info.ph === 1 ? 'give' : 'shop') : 'pet'); X.sel = ''; X.pick = ''; X.arm = ''; X.msg = ''; X.qty = 0; X.rev = null
        const w = document.createElement('div'); w.id = 'xms'; X.w = w
        w.innerHTML = '<div class="win xw"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick)
        if (X.tab === 'rank') rankLoad()
        render()
        if (X.solo) E.tone(880, 0.1, 'triangle', 0.05); else try { E.sfx('xmas-jingle', 0.8, 0) } catch (_) { }
    }
    function close() { if (X.w) X.w.remove(); X.w = null; X.rev = null; X.petNw = '' }
    const isOpen = () => !!X.w
    const say = (t, ok) => { X.msg = t || ''; X.msgOk = !!ok; const m = X.w && X.w.querySelector('.xmsg'); if (m) { m.textContent = X.msg; m.classList.toggle('ok', !!ok) } }

    function render() {
        if (!X.w) return
        if (!active()) X.solo = true
        X.w.querySelector('.xw').classList.toggle('solo', !!X.solo)
        const I = X.info || {}, on = !X.solo, box = boxN()
        if (!on) X.tab = 'pet'; else if (X.tab === 'rank' && !I.rank) X.tab = 'shop'
        let h = `<div class="wtitle"><span>${on ? '聖誕老人' : '寵物'}</span><button class="wx" data-a="x" title="關閉 (Esc)" aria-label="關閉">✕</button></div><button class="wx wx2" data-a="x" aria-label="關閉">✕</button>`
        if (on) h += `<div class="xtop"><span class="xc" title="聖誕裝飾">${ico('orn')}<b>${fmt(I.orn)}</b></span><span class="xc" title="聖誕點數">${ico('pts')}<b>${fmt(I.pts)}</b></span></div>`
            + `<div class="xtabs"><button data-t="give" class="${X.tab === 'give' ? 'on' : ''}">捐贈</button><button data-t="shop" class="${X.tab === 'shop' ? 'on' : ''}">兌換</button><button data-t="pet" class="${X.tab === 'pet' ? 'on' : ''}">寵物${box ? `<em>${box}</em>` : ''}</button>${I.rank ? `<button data-t="rank" class="${X.tab === 'rank' ? 'on' : ''}">排行榜${I.rbox | 0 ? `<em>${I.rbox | 0}</em>` : ''}</button>` : ''}</div>`
        h += `<div class="xbody">${X.tab === 'give' ? giveHtml(I) : X.tab === 'shop' ? shopHtml(I) : X.tab === 'rank' ? rankHtml(I) : petHtml(I)}</div><div class="xmsg${X.msgOk ? ' ok' : ''}">${E.esc(X.msg)}</div>`
        if (on && I.tester) h += `<details class="xtest"${X.tOpen ? ' open' : ''}><summary>測試工具（只有 Beta 測試玩家看得到）</summary><button data-x="orn:500">＋500 裝飾</button><button data-x="pts:2000">＋2000 點數</button><button data-x="box:1">＋1 寵物箱</button>`
            + (I.tree && Array.isArray(I.tree.st) ? I.tree.st.map((v, i) => `<button data-x="tree:${v}">樹→第 ${i + 1} 階</button>`).join('') : '') + `<button data-x="boss:60">60 秒後黑化聖誕老人演練</button><button data-x="reset:0">重置我的活動資料</button>${I.rank ? '<br><button data-x="rankev:0">排行榜：模擬一場結算</button><button data-x="rbox:1">＋1 紅裝寶箱</button><button data-x="rankreset:0">排行榜：重置</button><button data-a="rkdemo">排行榜：30 人示範畫面</button>' : ''}</details>`
        const bd = X.w.querySelector('.xbody'), sc = bd ? bd.scrollTop : 0
        X.w.firstChild.innerHTML = h
        const nb = X.w.querySelector('.xbody'); if (nb) nb.scrollTop = sc
        if (X.rev) revDraw()
    }
    function giveHtml(I) {
        const T = I.tree || {}, st = Array.isArray(T.st) ? T.st : [0], sg = clamp(T.stage | 0, 1, st.length), done = !!T.done || sg >= st.length
        const a = +st[sg - 1] || 0, b = done ? +T.goal || a : +st[sg] || a, k = done ? 1 : clamp((T.total - a) / Math.max(1, b - a), 0, 1)
        const have = I.orn | 0, n = clamp(X.qty || have, 0, have), can = I.ph === 1
        const bt = I.boss && I.boss.at ? +I.boss.at - srvNow() : null
        return `<div class="xg"><div class="xtree"><u></u><img src="${E.aurl(SWAP['xt' + sg])}" alt=""></div><div class="xgr">
<div class="xpip">${st.map((_, i) => `<i class="${i < sg ? 'on' : ''}"></i>`).join('')}</div>
<div class="xbar"><i style="width:${Math.round(k * 100)}%"></i><span>${done ? '聖誕樹完成！' : fmt(T.total) + ' / ' + fmt(b)}</span></div>
<div class="xhint">${done ? (bt == null ? '全服的心意讓聖誕樹亮起來了' : bt > 0 ? '☠ 黑化聖誕老人將在 ' + cd(bt) + ' 後出現' : '☠ 黑化聖誕老人來襲！') : '全服一起捐贈，聖誕樹就會長大'}</div>
${can ? `<div class="xq">${[1, 10, 100].map((v) => `<button data-q="${v}" class="${X.qty === v ? 'on' : ''}"${have < v ? ' disabled' : ''}>${v}</button>`).join('')}<button data-q="0" class="${!X.qty ? 'on' : ''}">全部</button></div>
<button class="btn big go" data-a="give"${n <= 0 || X.busy ? ' disabled' : ''}>捐贈 ${ico('orn')}${fmt(n)} → ${ico('pts')}+${fmt(n)}</button>` : '<div class="xhint">捐贈已經結束，聖誕點數仍然可以兌換。</div>'}
<div class="xhint">已捐贈 ${fmt(I.given)}</div></div></div>`
    }
    function shopHtml(I) {
        const shop = Array.isArray(I.shop) ? I.shop : []
        let h = '<div class="xshop">' + shop.map((it) => { const out = bought(it); return `<button class="xit${X.sel === it.id ? ' sel' : ''}${out ? ' out' : ''}" data-b="${E.esc(it.id)}">${shopIco(it)}<span class="nm">${E.esc(shopName(it))}</span><span class="pr">${ico('pts')}${fmt(it.p)}</span>${it.lim ? `<em>${out ? '已兌換' : '限 ' + it.lim}</em>` : ''}</button>` }).join('') + '</div>'
        const it = shop.find((s) => s.id === X.sel)
        if (it) {
            const out = bought(it), poor = (I.pts | 0) < it.p, need = it.pick && !X.pick
            const lab = out ? '已兌換' : poor ? '點數不夠' : need ? '先選一件' : X.arm === it.id ? '再按一次確認' : '兌換'
            h += `<div class="xdet"><div class="hd"><b>${E.esc(shopName(it))}${it.n > 1 ? ' ×' + it.n : ''}</b><span class="pr" style="display:flex;align-items:center;gap:2px;font-weight:bold;color:#ffe2a0">${ico('pts')}${fmt(it.p)}</span><button class="btn go" data-a="buy"${out || poor || need || X.busy ? ' disabled' : ''}>${lab}</button></div>`
            if (it.pick) {
                const list = ((I.pick || {})[it.pick] || []).filter((k) => E.ITEMS[k]), cls = myCls(), mine = list.filter((k) => E.canWear(E.ITEMS[k], cls)), show = X.all ? list : mine
                h += `<div class="xfil"><button data-f="0" class="${!X.all ? 'on' : ''}">我的職業</button><button data-f="1" class="${X.all ? 'on' : ''}">全部</button><span class="xhint" style="margin-left:auto;align-self:center">限兌換一次・綁定</span></div>`
                    + `<div class="xpk">${show.map((k) => { const G2 = E.ITEMS[k]; return `<button class="slot q${G2.q || 0}${X.pick === k ? ' sel' : ''}${E.canWear(G2, cls) ? '' : ' bad'}" data-p="${k}" title="${E.esc(G2.name)}"><i class="ico" style="${E.icoPos(G2)}"></i></button>` }).join('') || '<span class="xhint">沒有目前職業穿得上的，切到「全部」看看。</span>'}</div>`
                if (X.pick && E.ITEMS[X.pick]) h += `<div class="xtip">${tipOf(X.pick)}</div>`
            } else if (it.box) h += '<div class="xtip">打開後隨機獲得 1 件<b style="color:' + qc(4) + '">紅色裝備</b>（目前職業穿得上的）。限兌換一次・綁定，無法交易。</div>'
            else if (E.ITEMS[it.k]) h += `<div class="xtip"><span class="td">${E.esc(E.ITEMS[it.k].desc || '')}</span></div>`
            if (E.beta) h += '<div class="xbeta">Beta 測試：只顯示內容，不會進背包。</div>'
            h += '</div>'
        }
        return h
    }
    const tipOf = (k) => { try { return E.tip(k) + '<div class="tnb">🔒 聖誕活動・無法交易</div>' } catch (_) { const G2 = E.ITEMS[k]; return `<div class="tn" style="color:${qc(G2.q)}">${E.esc(G2.name)}</div>` } }
    function petHtml(I) {
        const P = X.pets || { own: {}, def: {} }, use = petUse(), box = boxN(), on = active()
        const has = (k) => !!(P.own && P.own[k]), all = PET_ORDER.filter((k) => !PETS[k].cbt || has(k)), mine = all.filter(has), pk = packOpen(), mag = (k) => (((P.def || {})[k] || {}).mag | 0), sp = (k) => `<i class="sp" style="${has(k) ? petLive(k) : petFace(k).sp}"></i>`, wait = X.petBusy
        // 最上面：目前出戰的那一隻與「收回」；下面：已擁有的排前面（固定順序，切換時位置不跳動），沒有的淡化排後面
        let h = pk ? `<button class="xpack" data-a="pack"><i style="${packFace()}"></i><span><b>封測限定寵物禮包</b>${pack().ks.map((k) => PETS[k].name).join('、')}，選一隻帶走</span><u>打開禮包</u></button>` : ''
        h += use ? `<div class="xpnow">${sp(use)}<span class="t"><small>目前出戰</small><b style="color:${petFace(use).c}">${PETS[use].name}</b><span>拾取範圍 +${mag(use)}%</span></span><button class="btn" data-pet="${use}"${wait ? ' disabled' : ''}>${wait === use ? '收回中…' : '收回'}</button></div>`
            : `<div class="xpnow off"><span class="t"><small>目前出戰</small><b>沒有寵物出戰</b><span>${mine.length ? '點下面的寵物，牠就會跟著你' : pk ? '打開禮包，選一隻寵物' : box > 0 ? '打開寵物箱，得到第一隻寵物' : '還沒有寵物'}</span></span></div>`
        h += `<div class="xpcnt"><b>已擁有 ${mine.length}／${all.length}</b><span>一次一隻出戰</span></div>`
        h += `<div class="xpets${wait ? ' wait' : ''}${all.length > 4 ? ' n5' : ''}">` + mine.concat(all.filter((k) => !has(k))).map((k) => {
            const D = PETS[k], d = (P.def || {})[k] || {}, own = has(k), q = d.q | 0
            return `<button class="xpet${own ? '' : ' no'}${use === k ? ' use' : ''}" data-pet="${k}" style="border-color:${own ? qc(q) : '#4a3e2e'}"${own && !wait ? '' : ' disabled'}${own ? ` aria-pressed="${use === k}"` : ''}><span class="st">${use === k ? '★ 出戰中' : own ? '✓ 已擁有' : '尚未獲得'}</span>${own && X.petNw === k ? '<em class="nw">新</em>' : ''}${sp(k)}<span class="nm" style="color:${qc(q)}">${D.name}</span><span class="mg">拾取範圍 +${d.mag | 0}%</span>${own ? `<span class="tg">${wait === k ? '切換中…' : use === k ? '收回' : '出戰'}</span>` : ''}</button>`
        }).join('') + '</div>'
        const tool = E.beta && pack() ? '<div class="xtest" style="text-align:center"><button data-a="packtest">測試（只有 Beta）：重新領一份禮包</button></div>' : ''
        if (!on && !box) return h + '<div class="xhint">寵物是永久的，收回之後隨時可以再出戰。' + (mine.length < all.length ? '<br>還沒有的寵物來自聖誕寵物箱，聖誕活動已經結束。' : '') + '</div>' + tool
        h += `<div class="xbox">${ico('petbox')}<b>聖誕寵物箱 ×${box}</b><button class="btn go" data-a="box"${box <= 0 || X.busy ? ' disabled' : ''}>開啟</button></div><div class="xhint">${!on ? (I.odup === 'new' ? '打開就能得到一隻還沒有的寵物；四隻都有了才會換成聖誕點數（聖誕活動已結束，點數目前沒有用途）。' : '打開就能得到一隻寵物；已經有的會換成聖誕點數（聖誕活動已結束，點數目前沒有用途）。') : box > 0 ? '打開就能得到一隻寵物；已經有的會換成聖誕點數。' : '討伐黑化聖誕老人可以得到聖誕寵物箱。寵物會永久跟著你。'}</div>` + tool
        return h
    }
    // ── 聖誕討伐排行榜（T-XRANK）：三場黑化聖誕老人的累計貢獻。資料都由伺服器算好（xmas_rank），這裡只排版；打開分頁才讀，15 秒內不重讀
    const tw = (ms, time) => { if (!ms) return '時間未定'; const d = new Date(+ms + 288e5), p2 = (v) => String(v).padStart(2, '0'); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}` + (time ? ` ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` : '') } // 台灣時間
    const rkPt = (v) => fmt(Math.round((+v || 0) * 1000))
    const rwHtml = (w) => (!w ? '' : '<span class="xrw">' + (w.rb ? `<span title="紅裝寶箱">${ico('red')}×${w.rb | 0}</span>` : '') + (w.pb ? `<span title="聖誕寵物箱">${ico('petbox')}×${w.pb | 0}</span>` : '') + (w.pts ? `<span title="聖誕點數">${ico('pts')}${fmt(w.pts)}</span>` : '') + '</span>')
    async function rankLoad(force) {
        if (X.rkQ || (!force && X.rk && Date.now() - X.rkAt < 15000)) return
        X.rkQ = true; const r = await call('xmas_rank', {}); X.rkQ = false
        X.rk = r.ok ? r : { on: false, err: WHY[r.reason] || WHY.net }; X.rkAt = Date.now()
        if (r.ok && X.info && typeof r.rbox === 'number') X.info.rbox = r.rbox
        if (X.w && X.tab === 'rank') render()
    }
    function rankDemo() { // 只給 Beta 測試玩家看版面用：30 人、三場都打完、已鎖榜的樣子（假資料，不碰伺服器）
        const R = X.rk || {}, cl = Object.keys(E.CLASSES), rows = []
        for (let i = 1; i <= 30; i++) { const a = 9.5 - i * 0.22, sc = { 1: +(a * 0.9).toFixed(3), 2: i % 7 === 3 ? null : +(a * 1.05).toFixed(3), 3: i % 5 === 4 ? null : +a.toFixed(3) }; if (sc[2] == null) delete sc[2]; if (sc[3] == null) delete sc[3]; rows.push({ r: i, name: i === 12 ? '很長很長的勇者名字測試一二三' : '示範勇者' + String(i).padStart(2, '0'), cls: cl[i % cl.length], n: Object.keys(sc).length, sc, tot: Object.values(sc).reduce((x, y) => x + y, 0) }) }
        rows.sort((a, b) => b.tot - a.tot).forEach((r, i) => { r.r = i + 1 })
        const t = srvNow()
        return { ok: true, on: true, n: 3, top: 30, fin: t - 6e5, demo: true, rw: R.rw || [], me: rows[13], evs: [1, 2, 3].map((i) => ({ i, t0: t - (4 - i) * 864e5, st: 'done', res: 'win' })), rows }
    }
    function rankHtml(I) {
        const R = X.rkDemo ? rankDemo() : X.rk
        if (!R) return '<div class="xhint xrload">讀取排行榜…</div>'
        if (!R.on) return `<div class="xhint xrload">${E.esc(R.err || '排行榜目前沒有開放。')}</div>`
        const n = R.n | 0, evs = R.evs || [], done = evs.filter((e) => e.st === 'done').length, fin = +R.fin || 0, rows = R.rows || [], me = R.me, top = R.top | 0, rb = X.rkDemo ? 0 : I.rbox | 0
        const next = evs.find((e) => e.st === 'soon')
        let h = '<div class="xrtop"><div class="xrev3">' + evs.map((e) => `<div class="ev ${e.st}${e === next ? ' next' : ''}"><b>第 ${e.i} 場</b><span>${e.st === 'done' ? (e.res === 'win' ? '✓ 討伐成功' : '✓ 已結束') : e.st === 'run' ? '⚔ 討伐中' : tw(e.t0, 1)}</span></div>`).join('') + '</div>'
            + `<div class="xrfin${fin ? ' lock' : ''}">${fin ? `🔒 最終排名已結算（${tw(fin, 1)}）・獎勵已發放` : done >= n ? '最終排名結算中…' : `第 ${n} 場結束後立即結算、自動發獎`}</div></div>`
        if (rb > 0) h += `<div class="xbox xrb">${ico('red')}<b>紅裝寶箱 ×${rb}</b><button class="btn go" data-a="rbox"${X.busy ? ' disabled' : ''}>開啟</button><span class="xhint" style="flex-basis:100%">隨機獲得 1 件目前職業穿得上的紅色裝備・綁定。請在活動結束（${tw(R.t2 || I.t2)}）前開啟。</span></div>`
        const rwOf = (r) => (R.rw || []).find((w) => r >= w.a && r <= w.b)
        h += '<div class="xrme">' + (me ? `我的名次 <b>#${me.r | 0}</b><span>累計 <b>${rkPt(me.tot)}</b></span><span>參戰 ${me.n | 0}／${n}</span>${rwOf(me.r) ? rwHtml(rwOf(me.r)) : `<span>前 ${top} 名有排名獎勵</span>`}` : fin ? '這次沒有上榜' : '還沒有上榜：參加黑化聖誕老人討伐、做出有效貢獻就會上榜') + '</div>'
        const row = (r, o, w) => {
            if (!o) return `<div class="xrr top r${r} none"><i class="rk">${r}</i><span class="nm">虛位以待</span>${evs.map(() => '<span class="sc"></span>').join('')}<span class="tot"></span>${rwHtml(w)}</div>`
            const C = E.CLASSES[o.cls]
            return `<div class="xrr${r <= 3 ? ' top r' + r : ''}${me && me.r === r ? ' me' : ''}"><i class="rk">${r}</i><span class="nm"><b>${E.esc(o.name)}</b>${C ? `<small>${C.name}</small>` : ''}</span>${evs.map((e) => `<span class="sc">${o.sc && o.sc[e.i] != null ? rkPt(o.sc[e.i]) : '—'}</span>`).join('')}<span class="tot">${rkPt(o.tot)}</span>${r <= 3 ? rwHtml(w) : ''}</div>`
        }
        h += `<div class="xrl" style="--n:${evs.length}"><div class="xrh"><span>名次</span><span>勇者</span>${evs.map((e) => `<span>第${e.i}場</span>`).join('')}<span>累計貢獻</span></div>`
        for (const w of R.rw || []) {
            if (w.a > top) break
            if (w.a === w.b && w.a <= 3) { h += row(w.a, rows.find((o) => o.r === w.a), w); continue }
            h += `<div class="xrt"><b>第 ${w.a}～${Math.min(w.b, top)} 名</b>${rwHtml(w)}</div>` + rows.filter((o) => o.r >= w.a && o.r <= w.b).map((o) => row(o.r, o, w)).join('')
        }
        return h + '</div>'
    }
    // 紅裝寶箱（排名獎勵）：伺服器直接放一件綁定的紅色裝備進背包；流程和兌換紅色裝備箱一樣（先送出存檔、帶存檔版本）
    async function rboxOpen() {
        const I = X.info; if (X.busy || !I || (I.rbox | 0) <= 0) return
        if (!E.beta && E.bagFree() < 1) return say(WHY.full)
        X.busy = true; revStart('red'); render(); E.tone(110, 0.9, 'sawtooth', 0.04, 60)
        let r = null
        try {
            for (let i = 0; i < 25 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) }
            r = E.ACCT.dirty && !E.beta ? { ok: false, reason: 'stale' } : await call('xmas_rbox_open', { p_rev: E.ACCT.rev })
        } catch (_) { r = { ok: false, reason: 'net' } }
        X.busy = false
        if (r.ok) {
            if (r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta(); E.refreshMenu(); try { E.renderGear() } catch (_) { } }
            I.rbox = r.rbox | 0
            const g = (r.got && r.got[0]) || [], G2 = E.ITEMS[g[0]] || {}
            if (r.bc && E.bcSend) setTimeout(() => E.bcSend(r.bc), 1200)
            revEnd({ k: g[0], n: 1, q: G2.q | 0, test: !!r.test })
        } else {
            revEnd(null); say(r.reason === 'none' ? '沒有紅裝寶箱可以開。' : WHY[r.reason] || WHY.net); E.tone(180, 0.2, 'square', 0.05)
            if (r.reason === 'stale' && typeof r.rev === 'number' && E.cloudTouch) { E.cloudTouch(); E.cloudPush() }
            if (r.reason === 'none' || r.reason === 'off') poll(true)
        }
        render()
    }
    // 揭曉演出（寵物箱、紅色裝備箱、自選裝備）：先搖晃蓄力（同時送出請求），回應到了才開；結果只由伺服器決定
    function revStart(kind) { X.rev = { kind, t0: performance.now(), res: null, done: false }; revDraw() }
    function revDraw() {
        const R = X.rev, win = X.w && X.w.firstChild; if (!R || !win) return
        let el = win.querySelector('.xrev')
        if (!el) { el = document.createElement('div'); el.className = 'xrev'; win.appendChild(el) }
        const r = R.res, q = r ? r.q | 0 : 0
        el.style.setProperty('--q', r ? qc(q) : '#ffd766'); el.classList.toggle('done', !!R.done)
        let res = ''
        if (R.done && r) {
            if (R.kind === 'pet') { const D = PETS[r.k] || { i: 0, name: r.k }; res = `<i class="sp" style="background-image:url(${E.aurl(PET_IMG)});background-position:${(D.i * 8 / 31) * 100}% 0"></i><b>${D.name}</b><span>${QN[q] || ''}色寵物・拾取範圍 +${((X.pets.def || {})[r.k] || {}).mag | 0}%</span>${r.dup ? `<span>已經有這隻了：換成 ${ico('pts')}+${fmt(r.dpts)}</span>` : `<span>${r.now ? '新夥伴加入，已經跟著你出戰了！' : '新夥伴加入！'}</span>`}` }
            else { const G2 = E.ITEMS[r.k] || { name: r.k, q: 0 }; res = `<span class="slot q${G2.q || 0}"><i class="ico" style="${E.icoPos(G2)}"></i></span><b>${E.esc(G2.name)}${r.n > 1 ? ' ×' + r.n : ''}</b><span>${r.test ? 'Beta 測試：只顯示內容，不會進背包' : '已放進背包・聖誕活動綁定'}</span>` }
        }
        el.innerHTML = `<div class="ray"></div><div class="bx" style="background-image:url(${E.aurl(R.kind === 'pet' ? ICO.petbox : R.kind === 'red' ? ICO.red : ICO.pick)})"></div><div class="res">${res}</div><div class="fl"></div>${R.done ? `<div class="bts">${R.kind === 'pet' && r && !r.dup && !r.now ? '<button class="btn" data-a="revuse">讓牠出戰</button>' : ''}<button class="btn" data-a="revx">收下</button></div>` : ''}`
    }
    // 結果回來：至少搖滿 0.9 秒才揭曉
    function revEnd(res) {
        const R = X.rev; if (!R) return
        if (!res) { X.rev = null; const el = X.w && X.w.querySelector('.xrev'); if (el) el.remove(); return }
        R.res = res
        setTimeout(() => {
            if (X.rev !== R || !X.w) return
            R.done = true; revDraw()
            const q = res.q | 0
            E.tone(523, 0.18, 'triangle', 0.08); E.tone(784, 0.3, 'triangle', 0.08, 0, 0.1)
            if (q >= 3) { E.tone(1047, 0.6, 'triangle', 0.08, 0, 0.22); E.tone(1568, 0.8, 'sine', 0.05, 0, 0.36) }
            if (q >= 4) { E.tone(196, 1.4, 'sine', 0.1, 120); E.tone(1319, 1.2, 'triangle', 0.07, 0, 0.5); try { navigator.vibrate && navigator.vibrate([60, 40, 120]) } catch (_) { } }
        }, Math.max(0, 900 - (performance.now() - R.t0)))
    }

    function onClick(e) {
        if (e.target === X.w) return close()
        const el = e.target.closest('[data-a],[data-t],[data-q],[data-b],[data-p],[data-f],[data-pet],[data-x]'); if (!el) return
        const d = el.dataset
        if (X.rev && d.a !== 'revx' && d.a !== 'revuse') return
        if (d.a === 'x') return close()
        if (d.a === 'revx') { X.rev = null; return render() }
        if (d.a === 'revuse') { const k = X.rev && X.rev.res && X.rev.res.k; X.rev = null; render(); if (k && petUse() !== k) petSet(k); return }
        if (d.t) { X.tab = d.t; X.sel = ''; X.pick = ''; X.arm = ''; X.msg = ''; X.rkDemo = false; if (d.t === 'rank') rankLoad(); return render() }
        if (d.q != null) { X.qty = +d.q | 0; return render() }
        if (d.b) { X.sel = X.sel === d.b ? '' : d.b; X.pick = ''; X.arm = ''; X.msg = ''; render(); const dt = X.w.querySelector('.xdet'); if (dt && dt.scrollIntoView) dt.scrollIntoView({ block: 'nearest' }); return }
        if (d.p) { X.pick = d.p; X.arm = ''; return render() }
        if (d.f != null) { X.all = d.f === '1'; X.pick = ''; X.arm = ''; return render() }
        if (d.pet) return petSet(d.pet)
        if (d.x) return test(d.x)
        if (d.a === 'give') return give()
        if (d.a === 'buy') return buy()
        if (d.a === 'box') return boxOpen()
        if (d.a === 'pack') return E.openPack()
        if (d.a === 'packtest') return packTest()
        if (d.a === 'rbox') return rboxOpen()
        if (d.a === 'rkdemo') { X.rkDemo = !X.rkDemo; X.tab = 'rank'; X.tOpen = true; return render() }
    }
    const call = async (fn, args) => { try { return (await E.rpc(fn, args)) || { ok: false, reason: 'net' } } catch (x) { return { ok: false, reason: E.noFn && E.noFn(x) ? 'old' : 'net' } } }
    async function give() {
        const I = X.info; if (X.busy || !I) return
        const n = clamp(X.qty || I.orn | 0, 0, I.orn | 0); if (n <= 0) return say(WHY.none)
        X.busy = true; render()
        const r = await call('xmas_donate', { p_n: n })
        X.busy = false
        if (r.ok) {
            I.orn = r.orn; I.pts = r.pts; I.given = r.given; if (r.tree) I.tree = r.tree
            X.qty = 0; say(`謝謝你的心意！獲得 ${fmt(r.n)} 點聖誕點數`, true)
            try { E.sfx('xmas-jingle', 1, 0) } catch (_) { } E.tone(1047, 0.12, 'triangle', 0.06); E.tone(1568, 0.2, 'triangle', 0.05, 0, 0.08)
            if (r.up) { const s = clamp(r.tree.stage | 0, 1, 5); if (s > X.stage && !X.grow) growTo(s); if (r.bc && E.bcSend) E.bcSend(r.bc); setTimeout(() => { if (X.w && X.tab === 'give') close() }, 500) } // 樹長大了：關掉視窗看演出；廣播編號丟到大廳，其他人才會去讀
            X.at = Date.now() - 50000 // 10 秒後順便重讀一次（黑化聖誕老人的時間等）
        } else { say(WHY[r.reason] || WHY.net); if (r.reason === 'off') poll(true) }
        render()
    }
    async function buy() {
        const I = X.info, it = I && (I.shop || []).find((s) => s.id === X.sel); if (X.busy || !it) return
        if (it.pick && !X.pick) return
        if ((it.lim || it.pick || it.box) && X.arm !== it.id) { X.arm = it.id; E.tone(300, 0.08, 'square', 0.04); return render() } // 限購與裝備：再按一次才送出
        if (!E.beta && E.bagFree() < 1) return say(WHY.full)
        X.busy = true; X.arm = ''; const show = !!(it.pick || it.box)
        if (show) revStart(it.box ? 'red' : 'pick'); render()
        let r = null
        try {
            for (let i = 0; i < 25 && (E.ACCT.dirty || E.ACCT.busy); i++) { if (!E.ACCT.busy && (!i || !E.ACCT.fails)) E.cloudPush(); else if (!E.ACCT.busy) break; await E.fgWait(200) } // 先送出還沒上傳的存檔（伺服器要比對存檔版本）
            r = E.ACCT.dirty && !E.beta ? { ok: false, reason: 'stale' } : await call('xmas_buy', { p_id: it.id, p_pick: it.pick ? X.pick : null, p_rev: E.ACCT.rev })
        } catch (_) { r = { ok: false, reason: 'net' } }
        X.busy = false
        if (r.ok) {
            if (r.data && typeof r.rev === 'number') { E.ACCT.rev = r.rev; E.ACCT.dirty = false; E.useSave(r.data); E.putMeta(); E.refreshMenu(); try { E.renderGear() } catch (_) { } }
            I.pts = r.pts; I.buys = r.buys || I.buys
            const g = (r.got && r.got[0]) || [], G2 = E.ITEMS[g[0]] || {}
            if (r.bc && E.bcSend) setTimeout(() => E.bcSend(r.bc), 1200) // 裝備箱：揭曉之後才發世界廣播
            if (show) revEnd({ k: g[0], n: g[1] | 0, q: G2.q | 0, test: !!r.test })
            else { say(`兌換了 ${G2.name || g[0]} ×${g[1] | 0}` + (r.test ? '（Beta 測試：只顯示內容，不會進背包）' : ''), true); E.tone(880, 0.1, 'triangle', 0.06); E.tone(1320, 0.16, 'triangle', 0.05, 0, 0.07) }
            X.pick = ''
        } else {
            if (show) revEnd(null)
            say(WHY[r.reason] || WHY.net); E.tone(180, 0.2, 'square', 0.05)
            if (r.reason === 'stale' && typeof r.rev === 'number' && E.cloudTouch) { E.cloudTouch(); E.cloudPush() }
            if (r.reason === 'pts' || r.reason === 'limit' || r.reason === 'off') poll(true)
        }
        render()
    }
    async function boxOpen() {
        const I = X.info; if (X.busy || !I || (I.box | 0) <= 0) return
        X.busy = true; revStart('pet'); render(); E.tone(110, 0.9, 'sawtooth', 0.04, 60)
        const r = await call('xmas_box_open', {})
        if (r.ok) {
            I.box = r.box; I.pts = r.pts; if (r.pets) { X.pets = r.pets; X.petT = performance.now() }
            if (!r.dup) { X.petNw = r.k; if (!petUse()) await petSet(r.k, true) }
            petLoad(); petEntry(); X.busy = false
            revEnd({ k: r.k, q: r.q | 0, dup: !!r.dup, dpts: r.dpts | 0, now: petUse() === r.k })
        }
        else { X.busy = false; revEnd(null); say(r.reason === 'none' ? '沒有寵物箱可以開。' : WHY[r.reason] || WHY.net); poll(true) }
        render()
    }
    // 出戰／收回：等伺服器回覆之前所有寵物按鈕停用，不重複送出；失敗時畫面維持原本出戰的那一隻並說明原因
    async function petSet(k, quiet) {
        const P = X.pets; if (X.petBusy || !P || !P.own || !P.own[k]) return
        const to = petUse() === k && !quiet ? null : k
        X.petBusy = k; if (!quiet) { X.msg = ''; render() }
        const r = await call('pet_set', { p_k: to })
        X.petBusy = ''; const ok = !!(r.ok && r.pets); if (X.petNw === k && !quiet) X.petNw = ''
        if (r.ok && r.pets) { X.pets = r.pets; X.petT = performance.now(); X.pet = null; petLoad(); if (!quiet) { say(to ? `${PETS[k].name}出戰了` : `${PETS[k].name}已收回`, true); E.tone(to ? 1175 : 660, 0.12, 'triangle', 0.05) } }
        else if (!quiet) { say(r.reason === 'none' ? '這隻寵物目前不能出戰，資料已重新讀取。' : WHY[r.reason] || WHY.net); E.tone(240, 0.12, 'square', 0.05); if (r.reason === 'none') poll(true) }
        render(); petEntry()
        return ok
    }
    // 給禮包畫面（src/cbtrw.js）用：換上伺服器剛回傳的寵物資料；讓剛選的那隻出戰（回傳有沒有成功）
    function setPets(p) { if (!p) return; X.pets = p; X.petT = performance.now(); petLoad(); petEntry(); render() }
    const setPack = (q) => { if (X.pets) { X.pets.pack = q; petEntry(); render() } }
    const petUseNow = async (k) => petUse() === k || !!(await petSet(k, true))
    async function packTest() { // Beta 驗收：清掉自己的禮包重新領
        if (X.busy) return; X.busy = true
        const r = await call('cbtpet_test', {}); X.busy = false
        if (!r.ok) return say('測試工具失敗：' + (r.reason || ''))
        close(); E.packAgain()
    }
    async function test(x) {
        const [what, n] = x.split(':'); X.tOpen = true
        const r = await call('xmas_test', { p_what: what, p_n: +n | 0 })
        say(r.ok ? '測試工具：' + what + ' 完成' : '測試工具失敗：' + (r.reason || ''), !!r.ok)
        X.at = 0; const q = poll(true); if (q) await q
        if (what === 'boss' && E.wbPoll) E.wbPoll()
        if (/^r(ank|box)/.test(what)) { X.rkDemo = false; await rankLoad(true) }
        render()
    }
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && X.w && !document.querySelector('#cbtpk')) { /* 禮包畫面疊在上面時由它自己處理 */ e.stopPropagation(); if (X.rev) { if (X.rev.done) { X.rev = null; render() } } else close() } }, true)

    return {
        X, PETS, TREE, DECOR, xh, DN: E.DN, T: E.town, dbg: () => { const G = E.G; return { bgm: E.bgmNow, state: E.state, g: G && { t: G.t, kills: G.kills, jkc: G.jkc, xm: G.xm && { mob: G.xm.mob, elite: G.xm.elite, n: G.xm.n, got: G.xm.got, seed: G.xm.seed }, magnet: G.st && G.st.magnet, run: G.run && G.run.id } } }, // DN／T／dbg：本機檢查用（切換日夜、移動位置、目前的音樂）
        active, ready, phase, im, npc: () => active() && !!E.IMG.npcSanta, bgm: () => active(), poll, town, townTick, tree, townFx, townList, townText, onBc, mag, kill, battle, mate, pkt, seen, petFlush, PV, sumHtml, open, openPets, petAny, petFace, petArt, boxFace, packFace, pack, packOpen, setPets, setPack, petUseNow, close, isOpen, growTo,
        treeAct: () => (phase() === 1 ? '🎄 聖誕樹：捐贈聖誕裝飾' : '🎄 聖誕樹'), apply
    }
}
