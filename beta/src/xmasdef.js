// 聖誕節限定世界 BOSS「黑化聖誕老人——煤心・尼古拉斯」：伺服器模擬（tools/worldboss/xmas-sim.mjs）與用戶端（src/xmasboss.js）共用的資料。
// 瀏覽器：window.OL_XMASDEF；Node：globalThis.OL_XMASDEF（用 new Function 載入，和 src/wbdef.js 一樣；要先載入 wbdef.js）。
// 封包簽章、金鑰鏈、頻道、YS（畫面壓扁比例）、場次狀態 ST、收發頻率都沿用 OL_WBDEF；這裡只放「永夜雪原」自己的東西：
//   戰場幾何、鐘的位置、車道、棋盤、動作代號，以及「一個事件會打到哪裡」（shapes／inShape）——
//   預警畫在哪、玩家有沒有被打到、測試裡的假人有沒有被打到，全部用同一份定義，三邊不會各算各的。
; (function (root) {
    'use strict'
    const W = root.OL_WBDEF; if (!W) return
    const D = W.D, YS = D.YS
    const X = {
        R: 760,                       // 戰場半徑（橢圓，中心在原點；和血月古龍的戰場一樣大，但場景完全不同）
        HOME: [0, -60],               // 舞台中央：登場砸落、每次轉階段、施放「永夜煤暴」都回到這裡
        CAMP: [0, 440],               // 營火（進場點、退回營地的重生點）
        BR: 64,                       // 尼古拉斯身體的碰撞半徑（地面距離）
        BB: 540,                      // 他能走到的範圍（離中心的地面距離）
        SC: 1.35,                     // 繪製倍率（原圖約 190px 高 → 畫面上約 255px，四個玩家高）
        // 動作（快照裡的代號）。朝向用全遊戲同一套 8 方向：0 下 1 左下 2 左 3 左上 4 上 5 右上 6 右 7 右下
        ACT: ['idle', 'walk', 'slam', 'sweep', 'throw', 'cast', 'stun', 'leap', 'dead'],
        // 平安夜的四座鐘：[x, y]。站進 BELLR 的圈裡敲鐘；敲響後 SAFER 以內是擋得住煤暴的聖光
        BELL: [[-500, -190], [500, -190], [-440, 270], [440, 270]], BELLR: 112, SAFER: 255,
        // 有碰撞的障礙物 [x, y, 半徑（地面距離）, 種類]：都是圓的、彼此和邊緣留 70 以上的通道；招式不會被擋（沒有安全死角）
        OBS: [[-500, -190, 30, 'bell'], [500, -190, 30, 'bell'], [-440, 270, 30, 'bell'], [440, 270, 30, 'bell'],
            [-235, -370, 30, 'tree'], [250, -385, 30, 'tree'], [-650, 40, 46, 'pile'], [655, 50, 50, 'mach'], [0, -445, 44, 'gate']],
        // 雪橇衝鋒的車道：橫向七條，畫面 y 的中心；每條的判定半高 LANEH（畫面像素），相鄰兩條之間留一條窄縫的寬容
        LANE: [-456, -304, -152, 0, 152, 304, 456], LANEH: 70,
        // 煤炭雨的棋盤：N×N 格、每格地面邊長 CW（正好蓋滿整個戰場）
        CW: 190, CN: 8,
        TIER: ['', '點燈人', '守夜人', '平安夜英雄']
    }
    // 一個事件會在哪些地方、什麼時候造成傷害。回傳 [{ k, x, y, …, at（事件發出後幾秒）, dmg, kb, n }]
    //   k：c 圓（r）｜f 扇形（r, a 地面角度, w 半寬弧度）｜d 環（ri～r）｜r 對齊座標軸的矩形（中心 x,y；hw 地面半寬、hh 地面半高）
    //      ｜q 棋盤（par）｜s 永夜煤暴（mask＝敲響的鐘；鐘的聖光以外全場）
    function shapes(v) {
        const k = v[2], out = []
        if (k === 'tg') {
            const sh = v[3], o = v[9] || {}, base = { x: v[4], y: v[5], r: v[6], at: v[7], dmg: v[8], kb: o.kb || 0, n: o.n || '' }
            if (sh === 0) out.push(Object.assign(base, { k: 'c' }))
            else if (sh === 1) out.push(Object.assign(base, { k: 'f', a: o.a, w: o.w }))
            else if (sh === 5) out.push(Object.assign(base, { k: 'd', ri: o.ri || 0 }))
        } else if (k === 'gift') { // [引信秒數, 傷害, 種類 0 圓 1 十字 2 十字＋圓, 大小, [[x, y], …], 十字臂的半寬]
            const fuse = v[3], dmg = v[4], kind = v[5], size = v[6], aw = v[8] || 52
            for (const q of v[7] || []) {
                if (kind === 0 || kind === 2) out.push({ k: 'c', x: q[0], y: q[1], r: kind === 2 ? 150 : size, at: fuse, dmg, n: 'gift' })
                if (kind >= 1) { out.push({ k: 'r', x: q[0], y: q[1], hw: size, hh: aw, at: fuse, dmg, n: 'giftx' }); out.push({ k: 'r', x: q[0], y: q[1], hw: aw, hh: size, at: fuse, dmg, n: 'giftx' }) }
            }
        } else if (k === 'lane') { // [預警秒數, 傷害, 第一波車道（位元）, 方向（位元：1＝由右往左）, 第二波間隔（0＝沒有）, 第二波車道]
            const hh = X.LANEH / YS
            for (let w = 0; w < 2; w++) { const m = w ? v[8] | 0 : v[5] | 0; if (w && !(v[7] > 0)) break; for (let i = 0; i < X.LANE.length; i++) if (m >> i & 1) out.push({ k: 'r', x: 0, y: X.LANE[i], hw: X.R + 120, hh, at: v[3] + (w ? v[7] : 0), dmg: v[4], n: 'lane', i, dir: (v[6] >> i & 1) ? -1 : 1, wave: w }) }
        } else if (k === 'chk') { // [預警秒數, 傷害, 先落下的那一半（0／1）, 第二波間隔（0＝沒有）]
            out.push({ k: 'q', par: v[5] & 1, at: v[3], dmg: v[4], n: 'chk', wave: 0 })
            if (v[6] > 0) out.push({ k: 'q', par: (v[5] & 1) ^ 1, at: v[3] + v[6], dmg: v[4], n: 'chk', wave: 1 })
        } else if (k === 'stormx') { // [成功 1／0, 敲響的鐘（位元）, 暈眩秒數, 傷害]
            if (!v[3]) out.push({ k: 's', mask: v[4] | 0, at: 0, dmg: v[6], n: 'storm' })
        }
        return out
    }
    function inShape(x, y, s) {
        if (s.k === 'c') return W.ed(x, y, s.x, s.y) < s.r
        if (s.k === 'd') { const d = W.ed(x, y, s.x, s.y); return d > s.ri && d < s.r }
        if (s.k === 'f') { const sx = x - s.x, sy = (y - s.y) / YS; let da = Math.atan2(sy, sx) - s.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(sx, sy) < s.r && Math.abs(da) < s.w }
        if (s.k === 'r') return Math.abs(x - s.x) < s.hw && Math.abs((y - s.y) / YS) < s.hh
        if (s.k === 'q') { const h = X.CN / 2, i = Math.floor(x / X.CW + h), j = Math.floor(y / YS / X.CW + h); return ((i + j) & 1) === s.par }
        if (s.k === 's') { for (let i = 0; i < 4; i++) if ((s.mask >> i & 1) && W.ed(x, y, X.BELL[i][0], X.BELL[i][1]) < X.SAFER) return false; return true }
        return false
    }
    root.OL_XMASDEF = { X, shapes, inShape }
})(typeof window !== 'undefined' ? window : globalThis)
