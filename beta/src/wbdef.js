// 世界 BOSS「血月降臨」：伺服器服務（tools/worldboss/）與用戶端（src/wb.js）共用的資料與封包簽章。
// 瀏覽器：window.OL_WBDEF；Node：globalThis.OL_WBDEF（用 new Function 載入，和 src/net.js 一樣）。這裡只放「兩邊必須一致」的東西：
//   場地幾何、部位位置、封包欄位、簽章演算法。數值（血量、傷害、時間）由伺服器服務決定並跟著快照／事件送下來，用戶端不自己算結果。
; (function (root) {
    'use strict'
    const tenc = new TextEncoder()
    // ── 同步 SHA-256／HMAC（和 src/raid.js 同一份演算法；不用 WebCrypto：它是非同步的，會打亂封包順序）
    const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
        0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]), W = new Uint32Array(64)
    function sha256(m) { // Uint8Array → Uint8Array(32)
        const l = m.length, n = ((l + 9 + 63) >> 6) << 6, b = new Uint8Array(n), dv = new DataView(b.buffer)
        b.set(m); b[l] = 0x80; dv.setUint32(n - 4, l * 8); dv.setUint32(n - 8, Math.floor(l / 0x20000000))
        let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a, h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
        for (let o = 0; o < n; o += 64) {
            for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4)
            for (let i = 16; i < 64; i++) {
                const x = W[i - 15], y = W[i - 2]
                W[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 16]
            }
            let a = h0, bb = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
            for (let i = 0; i < 64; i++) {
                const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0
                const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0
                h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0
            }
            h0 = (h0 + a) | 0; h1 = (h1 + bb) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
        }
        const r = new Uint8Array(32), rv = new DataView(r.buffer);[h0, h1, h2, h3, h4, h5, h6, h7].forEach((x, i) => rv.setUint32(i * 4, x))
        return r
    }
    const hex = (u, n) => { let s = ''; for (let i = 0; i < n; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s }
    const unhex = (s) => { const u = new Uint8Array(s.length >> 1); for (let i = 0; i < u.length; i++) u[i] = parseInt(s.substr(i * 2, 2), 16); return u }
    function macKey(key) {
        let k = tenc.encode(String(key)); if (k.length > 64) k = sha256(k)
        const ip = new Uint8Array(64).fill(0x36), op = new Uint8Array(64).fill(0x5c)
        for (let i = 0; i < k.length; i++) { ip[i] ^= k[i]; op[i] ^= k[i] }
        return { ip, op }
    }
    function mac(Kp, str) { // 16 碼十六進位（64 位元）
        const m = tenc.encode(str), a = new Uint8Array(64 + m.length); a.set(Kp.ip); a.set(m, 64)
        const o = new Uint8Array(96); o.set(Kp.op); o.set(sha256(a), 64)
        return hex(sha256(o), 8)
    }
    // ── 快照的金鑰鏈：伺服器先產生一條單向雜湊鏈 K[N] → … → K[1] → K[0]（K[i] = H(K[i+1])），K[0]（錨點）透過 wb_join 由資料庫交給玩家。
    //   第 q 份快照用 K[q] 簽章，同時公開 K[q−1]。用戶端收到第 q 份時還不知道 K[q]，先存著；等第 q+1 份公開 K[q]、
    //   而且 H(K[q]) 接得回已經確認的鏈，才驗章並採用第 q 份。別人要偽造第 q 份必須先知道 K[q]，但它公開時第 q 份早就送到了——
    //   「在公開之後才到的第 q 份」一律不收。所以中繼不必有主題權限，也不必重啟或修改 mosquitto；代價是王的狀態晚一拍（約 0.12 秒）。
    const KL = 16 // 鏈上每把金鑰 16 位元組
    const chainStep = (hexKey) => hex(sha256(unhex(hexKey)), KL)
    function chainMake(seedHex, n) { const a = new Array(n + 1); a[n] = hex(sha256(unhex(seedHex)), KL); for (let i = n - 1; i >= 0; i--) a[i] = chainStep(a[i + 1]); return a }
    // 每位玩家的輸入金鑰：伺服器服務和資料庫（wb_join）用同一條式子各自算出來，不必互相傳送。
    const playerKey = (secret, slot, uid) => hex(sha256(tenc.encode('oldland-wb-key|' + secret + '|' + slot + '|' + uid)), 16)
    // 封包：輸入＝簽章(16)＋位置代號(2)＋JSON；快照＝簽章(16)＋上一把金鑰(32)＋JSON
    const packIn = (Kp, slot, json) => { const h = (slot < 16 ? '0' : '') + slot.toString(16); return mac(Kp, h + json) + h + json }
    const packOut = (keyHex, prevHex, json) => mac(macKey(keyHex), json) + prevHex + json
    const topicOf = (secret, dir) => hex(sha256(tenc.encode('oldland-wb-topic|' + dir + '|' + secret)), 16)

    // ── 場地（世界座標；畫面是壓扁的橢圓：地面距離的 y 要除以 YS）
    const D = {
        YS: 0.7,
        R: 760, R3: 560,             // 戰場半徑（橢圓，中心在原點）；第三階段邊緣崩落後
        boss: [0, -470],             // 古龍的「家」：北側崖邊。開場與每次轉階段，古龍回到這裡演出；其他時間在戰場中央自由走動（位置、朝向跟著快照送）
        BR: 125,                     // 古龍身體的碰撞半徑（地面距離；在半空時沒有碰撞）
        BB: 470, BB3: 360,           // 古龍能走到的範圍（離中心的地面距離；第三階段邊緣崩落後縮小）
        // 古龍的動作（快照裡的代號）。朝向用全遊戲同一套 8 方向：0 下 1 左下 2 左 3 左上 4 上 5 右上 6 右 7 右下
        ACT: ['idle', 'walk', 'claw', 'tail', 'breath', 'roar', 'wing', 'pounce', 'hurt', 'fly', 'dead'],
        // 有碰撞的障礙物 [x, y, 半徑（地面距離）, 種類]：都是圓的、彼此和邊緣至少留 70 以上的通道，不會卡人；招式不會被擋（沒有安全死角）
        OBS: [[-300, 60, 30, 'pil'], [300, 60, 30, 'pil'], [-170, 330, 30, 'pil'], [170, 330, 30, 'pil'], [-400, -270, 62, 'rock'], [400, -260, 70, 'ribs'], [-610, -30, 44, 'spire'], [612, -20, 44, 'spire']],
        SC: 1.25,                    // 古龍的繪製倍率（母圖 512，腳在 (256, 440)）
        // 部位：相對古龍腳下的命中圓 [dx, dy, r]（地面座標）。索引就是封包裡的目標代號
        // v3（2027-01）：頭、身、尾三處，同一時間只有一處是弱點（其他免疫）。實際的命中圓跟著古龍的朝向算（wb.js 的 PO）。3 不再使用（舊版的右翼）
        PN: ['龍身', '龍首', '龍尾', '', '心臟'], BN: ['', '龍角', '龍尾', '胸甲'], // 弱點名稱；可以打斷的部位（快照 pt 的順序：龍角、龍尾、胸甲）
        ER: 5,                       // 血月侵蝕：疊到這個層數立刻倒地
        RSY: 0,                      // 月石共鳴的圈：以月石柱為中心
        BZ: [[-560, -150], [560, -150], [-480, 300], [480, 300]], BZR: 105, // 鎮龍弩與充能圈半徑
        PIL: [[-300, 60], [300, 60], [-170, 330], [170, 330]], PILR: 95,   // 月石柱：血月審判時只有柱子的影子（柱子南側的圈）裡安全
        CAMP: [0, 440],              // 營地（進場點、退回營地的重生點）
        MELEE: { knight: 1, paladin: 1, darkknight: 1, swordsman: 1, kensei: 1, asura: 1 }, // 近戰職業：古龍在半空時搆不到，只有俯衝與墜地時打得到
        ST: { IDLE: 0, GATHER: 1, INTRO: 2, FIGHT: 3, WIN: 4, FAIL: 5 },
        HZ: 8,                       // 快照每秒幾份
        IN_HZ: 6                     // 玩家每秒送幾次自己的狀態
    }
    const ed = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) / D.YS)
    // 畫面上的角度（y 向下）→ 8 方向代號；地面上的角度（招式範圍用）。兩邊都用同一個朝向，畫面、動畫與判定才一致
    const dir8 = (a) => (Math.round(a / (Math.PI / 4)) + 14) % 8
    const dirAng = (d) => [Math.PI / 2, Math.PI * 3 / 4, Math.PI, -Math.PI * 3 / 4, -Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4][d & 7]
    const gAng = (a) => Math.atan2(Math.sin(a) / D.YS, Math.cos(a))
    root.OL_WBDEF = { D, ed, dir8, dirAng, gAng, sha256, hex, unhex, macKey, mac, chainStep, chainMake, topicOf, playerKey, packIn, packOut, KL }
})(typeof window !== 'undefined' ? window : globalThis)
