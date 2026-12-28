// 多人團本（Beta）：組隊、匹配、同步戰鬥與哥布林王討伐戰。game.js 最後用 window.OLRaid(引擎功能) 建立，掛點都寫著「團本」。
//
// 伺服器（supabase/schema.sql 的 @raid 區段）管理：隊伍房間、匹配、邀請、每週次數、鑽石、結算與掉落（raid_*）。
// 戰鬥同步走大廳中繼（src/net.js）的房間頻道 r/<頻道代號>/…（v1.18.3：代號＝金鑰的雜湊，金鑰只有開戰時的隊員拿得到）：
//   每個封包前面帶 16 碼簽章（HMAC-SHA256(金鑰, 種類|內容) 的前 64 位元），收到時驗證，對不上的直接丟掉。
//   公開中繼看得到頻道代號、看不到金鑰，所以外人無法偽造或竄改戰況；隊員的封包另外帶遞增序號，重播舊封包無效。
//   s  主控端每秒約 8 次廣播整份戰況 S（BOSS、階段、機制、小怪、各隊員的倒地／救援進度、最近 3 秒的事件）
//   p  每位隊員每秒約 8 次送自己的狀態 [位置, 方向, 旗標, 生命%, 等級, 對 BOSS 的累計傷害, 對各小怪的累計傷害, 職業, 造型]
// 主控端＝戰況 S.h 指定的那位隊員（第一位是最先進場的人）；主控端斷線約 3 秒後，其他人依位置順序接手，從最後一份 S 繼續打。
// 每個人的角色由自己的裝置主控（移動、受傷、倒地），對怪物的傷害用「累計值」回報——封包掉了也不會少算或重複算。
// S 是純資料（可以直接 JSON），所以接手的人不用重建任何東西。
window.OLRaid = function (E) {
    'use strict'
    const $ = E.$, clamp = E.clamp, rnd = E.rnd, TAU = Math.PI * 2, esc = E.esc
    const ed = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) / 0.7) // 地面上的距離（畫面是壓扁的橢圓）
    const smooth = (k) => k * k * (3 - 2 * k)
    const tdec = new TextDecoder(), tenc = new TextEncoder()

    // ── 封包簽章（v1.18.3）：同步的 SHA-256／HMAC（不用 WebCrypto：它是非同步的，會打亂封包順序）。每秒只處理幾十個小封包，手機也只要不到 1 毫秒
    const SHA_K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
        0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]), SHA_W = new Uint32Array(64)
    function sha256(m) { // m: Uint8Array → Uint8Array(32)
        const l = m.length, n = ((l + 9 + 63) >> 6) << 6, b = new Uint8Array(n), dv = new DataView(b.buffer)
        b.set(m); b[l] = 0x80; dv.setUint32(n - 4, l * 8); dv.setUint32(n - 8, Math.floor(l / 0x20000000))
        let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a, h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19
        const W = SHA_W
        for (let o = 0; o < n; o += 64) {
            for (let i = 0; i < 16; i++) W[i] = dv.getUint32(o + i * 4)
            for (let i = 16; i < 64; i++) {
                const x = W[i - 15], y = W[i - 2]
                W[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 16]
            }
            let a = h0, bb = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
            for (let i = 0; i < 64; i++) {
                const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + SHA_K[i] + W[i]) | 0
                const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0
                h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0
            }
            h0 = (h0 + a) | 0; h1 = (h1 + bb) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0
        }
        const r = new Uint8Array(32), rv = new DataView(r.buffer);[h0, h1, h2, h3, h4, h5, h6, h7].forEach((x, i) => rv.setUint32(i * 4, x))
        return r
    }
    const hex = (u, n) => { let s = ''; for (let i = 0; i < n; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s }
    function macKey(key) { // 金鑰 → HMAC 的內外兩組墊塊（每場算一次）
        let k = tenc.encode(String(key)); if (k.length > 64) k = sha256(k)
        const ip = new Uint8Array(64).fill(0x36), op = new Uint8Array(64).fill(0x5c)
        for (let i = 0; i < k.length; i++) { ip[i] ^= k[i]; op[i] ^= k[i] }
        return { ip, op }
    }
    function mac(K, str) { // 16 碼十六進位
        const m = tenc.encode(str), a = new Uint8Array(64 + m.length); a.set(K.ip); a.set(m, 64)
        const o = new Uint8Array(96); o.set(K.op); o.set(sha256(a), 64)
        return hex(sha256(o), 8)
    }
    const topicOf = (key) => hex(sha256(tenc.encode('oldland-raid-topic|' + key)), 16) // 頻道代號：看得到代號也推不回金鑰
    function sealPub(c, k, body) { c.pub('r/' + B.tk + '/' + k, mac(B.mk, k + '|' + body) + body) }

    // ── BOSS 資料。新的團本 BOSS：在這裡加一筆（伺服器 game_config 'raid'.boss 要有同名的設定），戰鬥流程寫在 sim* 裡依 B.D 取數值
    const BOSSES = {
        gobking: {
            name: '哥布林王', title: '王座討伐戰', tag: '2–4 人・限時 8 分鐘・三階段', chap: '第一章',
            lore: '邊境的哥布林王帶著牠的王座回來了。一個人砍不倒牠——牠會越打越巨大，只有彼此配合的隊伍能在時限內取下首級。',
            tips: ['藍圈「集合分攤」：全隊站進藍圈一起承擔', '鎖鏈「束縛」：靠近被鎖住的隊友替他解開', '紫圈「分散」：彼此拉開距離', '符文石：每人各站一塊，同時站滿才能打斷王的咆哮', '全隊共用 8 次倒地額度，用完就失敗；時限一到王會進入最終狂暴，全場秒殺'],
            R: 640, R3: 500, sc: [1, 1, 1.45, 2], phHp: [0, 0.78, 0.42],
            hp: [0, 86000, 172000, 258000, 344000], // 依開戰人數：每多一人多一份生命（選卡改成三批後總張數變少，生命同步下修約 12%）
            nAtk: [1, 1, 1, 0.9, 0.82], nMech: [1, 1, 1, 0.94, 0.88], // 依場上人數：王的出手與合作機制更頻繁（人多時每個人被點名的機會才不會變少）
            grace: 140, picks: [9, 0, 7, 6], safeOpen: 27, safeMax: 25, safeMin: 3.4, pzCap: 50, // 選卡：開場 9 張（最多 40 秒）、進入第二／三階段各 7／6 張（各最多 25 秒）；全員選完就提早繼續。安全時間（含開場整段選卡）不算進討伐時限，上限＝結算緩衝 − 40 秒（grace 140 → 100 秒）；grace 要和伺服器 raid 設定的 boss.gobking.grace 相同（伺服器不回傳這個值）
            spd: [0, 80, 90, 98], atkCd: [0, 3.3, 2.8, 2.4], dmg: [0, 40, 54, 70], touch: [0, 18, 26, 34],
            addHp: [520, 1900], addSpd: [68, 54],
            phName: ['集結', '第一階段・哥布林王', '第二階段・巨獸化', '第三階段・滅世巨王'],
            names: ['哥布林王', '哥布林王', '暴怒的哥布林王', '滅世・哥布林巨王'],
            mech: [[], ['stk'], ['chain', 'spread', 'stk'], ['rune', 'spread', 'chain', 'stk']], mechCd: [0, 20, 16, 14],
            core: ['', 'stk', 'chain', 'rune'], coreName: ['', '集合分攤', '解開鎖鏈', '符文石打斷咆哮'], gate3: 0.04, // 每個階段至少完成一次核心合作機制，王的生命才能低於門檻（第三階段：剩 4%）
            deaths: 8, revive: 0.3, // 全隊共用的倒地額度（第 8 次倒地＝討伐失敗）；所有起身方式都回到最大生命的 30%
            ot: { warn: 3, gap: 4.5, max: 14 } // 時限到：最終狂暴。全場紅色預警 warn 秒後秒殺，每 gap 秒一次；最多 max 秒（或全員倒下 2.5 秒）就結束——不能再擊殺王
        },
        // 第二章團本「永夜聖所・巫妖王」（2026-12-24 Beta）。核心機制＝魂燈：全隊輪流提一盞燈，燈光照到巫妖王才打得痛。
        // 不放大體型（sc 全程 1）；階段的壓力來自型態轉換（巫妖之軀 → 離魂的冥魂 → 永夜死神）、永夜（黑暗）、魂秤、冥河漲潮與四盞魂燈。
        // kit：這隻王的戰鬥流程走 LK（本檔後段「第二章團本」），共用的集結、選卡、階段轉換、倒地救援、最終狂暴與結算照舊。
        lichlord: {
            kit: 'lich', name: '巫妖王', title: '永夜聖所', tag: '2–4 人・限時 9 分鐘・三型態', chap: '第二章', set: 'raid2', ground: 'raid2Ground', spr: 'lich', hh: 192, hw: 187, // hh／hw：入口宣傳圖用（巫妖王站立圖的高與寬 × 圖的縮放 1.05） loot: 'c_', lootName: '亡骨墓穴', bgm: 'boss',
            lore: '亡骨墓穴最深處的聖所裡，巫妖王把自己的靈魂鎖進永夜。凡人的刀劍碰不到幽體——只有那盞被牠奪走的魂燈，能把牠照回現世。',
            tips: ['撿起魂燈：燈光照到巫妖王才能造成完整傷害；提燈的人會被魂火灼燒，燈會落地，換隊友接手', '每個型態都是不死之身：每破解一次機制，才能再削去一段生命', '噬魂：遊魂飄向巫妖王——用燈光淨化，或用身體擋下（會受傷）', '魂秤（第二型態）：「明」站進燈光、「暗」離開燈光，全員站對才能擊落冥魂；第二次起，中途明暗會對調', '第三型態：冥河會淹沒戰場的一角；提燈點亮祭壇的魂燈能鎮住冥河。亮著的祭壇要有隊友守在旁邊才不會熄——四盞同時亮起就能重創死神', '永夜降臨時，只有魂燈與點亮的祭壇旁是安全的', '全隊共用 8 次倒地額度，用完就失敗；時限一到巫妖王會吞沒整座聖所'],
            R: 620, R3: 620, sc: [1, 1, 1, 1], otSc: 1, r0: 30, phHp: [0, 0.75, 0.35],
            hp: [0, 125000, 250000, 375000, 500000], // 每位隊員 12.5 萬（2026-12-24 由 11 萬調整）。拉長高輸出隊伍的是「need」要破解的機制次數，不是血量：血量再加，強隊只多幾秒，中段隊伍卻要多打半分鐘以上（tools/sim-raid.mjs）
            nAtk: [1, 1, 1, 0.92, 0.85], nMech: [1, 1, 1, 0.95, 0.9],
            grace: 140, picks: [9, 0, 7, 6], safeOpen: 27, safeMax: 25, safeMin: 4.2, pzCap: 50,
            spd: [0, 62, 104, 112], atkCd: [0, 3.4, 3, 2.6], dmg: [0, 54, 66, 80], touch: [0, 0, 0, 0],
            addHp: [0, 0], addSpd: [0, 0],
            phName: ['集結', '第一型態・巫妖之軀', '第二型態・離魂', '第三型態・永夜死神'],
            names: ['巫妖王', '巫妖王', '離魂・冥魂', '永夜死神'],
            mech: [[], ['orb'], ['scale', 'orb'], ['night', 'scale', 'orb']], mechCd: [0, 21, 17, 15],
            core: ['', 'orb', 'scale', 'lamp'], coreName: ['', '攔下遊魂', '魂秤', '同時點亮四盞魂燈'], gate3: 0.1, need: [0, 2, 2, 4], // need：每個型態要破解幾次核心機制，每次解開一段生命；第三型態＝同時點亮的魂燈盞數（四盞全亮才能擊殺）
            deaths: 8, revive: 0.3, ot: { warn: 3, gap: 4.5, max: 14 },
            armK: 0.3, // 沒被燈光照到（幽體）：傷害 ×0.5×0.3
            LR: 200, LR0: 140, burn: 18, lcd: 10, BR: 150, brLife: [0, 30, 30, 22, 14], brAt: 0.72, // brLife：祭壇的魂燈點亮後燒多久（依在場人數；旁邊有人守著就不會減少）——人越多越需要分頭守燈 // 魂燈：提著時的光照半徑／放在地上的半徑；提 burn 秒後落地，同一人 lcd 秒內不能再提。祭壇魂燈：光照半徑、點亮持續秒數、位置（戰場半徑的比例）
            txt: { ph1: '戰鬥開始！撿起魂燈——燈光照到巫妖王才打得痛', ph2: '巫妖王的靈魂離體了——聖所陷入永夜，跟緊魂燈！', ph3: '永夜死神現身——冥河開始上漲，點亮四盞魂燈！', ot: '時限已到——永夜吞沒了聖所！無法再擊殺', otName: '永夜吞噬', lose: '沒有在時限內擊敗巫妖王，永夜吞沒了聖所。' }
        }
    }
    const BOSS_ORDER = ['gobking', 'lichlord']
    const WHY = {
        off: '討伐團目前沒有開放。', bad: '操作有誤，請再試一次。', busy: '你的隊伍正在戰鬥中。', claim: '上一場討伐的獎勵正在發放，請稍等一下再試。', gone: '這支隊伍已經解散或已經出發了。', full: '這支隊伍已經滿了。',
        few: '至少要 2 位隊員才能出發。', unready: '還有隊員沒有準備好。', quota: '本週的討伐次數已經用完了。', dia: '鑽石不夠支付追加討伐。',
        nouser: '找不到這位勇者（名稱要完全相同，而且對方要能參加討伐團）。', limit: '邀請太頻繁了，稍後再試。', rslock: '伺服器即將重啟，暫時不能出發。',
        restart: '伺服器已經更新，請重新整理頁面。', ops: '討伐團維護中，暫時不能使用。', banned: '帳號已被停權。', net: '連不上伺服器，請再試一次。',
        old: '伺服器還沒有更新，討伐團暫時不能使用。', offline: '帳號還沒連上伺服器，連上後再試。', left: '你已經離開這一場討伐。', early: '結算確認中…', stale: '存檔同步中…',
        need: '還沒有解鎖這個團隊討伐。', tneed: '對方還沒有解鎖這個團隊討伐（需要先通關對應副本的地獄難度）。',
        cv: '遊戲有新版本：請重新整理頁面，更新後才能參加團隊討伐。', mute: '你目前被禁言，不能發招募訊息。', lead: '只有隊長能發招募訊息。', priv: '要先「公開招募」才能在聊天室招募。'
    }
    const why = (r) => {
        const k = (r && r.reason) || 'net', who = r && r.who ? `隊員「${r.who}」` : ''
        if (who && k === 'unready') return who + '還沒有準備好。'
        if (who && k === 'quota') return who + '本週的討伐次數已經用完了。'
        if (who && k === 'dia') return who + '的鑽石不夠支付追加討伐。'
        if (who && k === 'need') return who + '還沒有解鎖這個團隊討伐。'
        return WHY[k] || WHY.net
    }

    // 無獎勵參與（v3，2026-12-16）：伺服器 cfg.norw＝這位玩家可以在沒有獎勵資格時照常參戰。獎勵資格（mem[].w：free｜paid｜none）由伺服器在開戰當下決定
    const NORW = '本次為無獎勵挑戰，可正常參與戰鬥，但通關後不會獲得團本獎勵。'
    const nw = (st) => !!(st && st.cfg && st.cfg.norw)
    // R：大廳（城鎮）狀態。B：進行中的戰鬥（沒有就是 null）。R.pay＝這一場要不要用鑽石追加獎勵（玩家自己選；預設不用，系統不會自動扣鑽石）
    const R = { pay: false, known: false, on: false, off: false, st: null, at: 0, open: false, busy: false, pollT: 0, msg: '', boss: 'gobking', next: null, html: '', seenInv: new Set(), entering: false, autoT: 0 }
    let B = null

    // ───────────────────────── 大廳：討伐團長葛蕾塔的視窗 ─────────────────────────
    function dom() {
        if ($('#raid')) return
        const w = document.createElement('div'); w.id = 'raid'; w.className = 'hidden'
        w.innerHTML = '<div id="raidWin" class="win"><div class="wtitle"><span>團隊討伐</span><button class="wx" data-a="x" title="關閉 (Esc)">✕</button></div><div id="raidBody"></div></div>'
        document.body.appendChild(w)
        w.addEventListener('click', (e) => { if (e.target === w) return close(); const el = e.target.closest('[data-a]'); if (el) act(el.dataset.a, el) })
        w.addEventListener('keydown', (e) => { if (e.code === 'Enter' && e.target.id === 'raidCode') act('join'); else if (e.code === 'Enter' && e.target.id === 'raidInv') act('inv'); e.stopPropagation() })
        const chip = document.createElement('button'); chip.id = 'raidChip'; chip.className = 'hidden'; chip.onclick = () => open()
        const town = $('#town'); if (town) town.appendChild(chip)
        const hud = document.createElement('div'); hud.id = 'raidHud'; hud.className = 'hidden'
        hud.innerHTML = '<div id="raidCd"></div><div id="raidRage" class="hidden"><b></b></div><div id="raidInfo"></div><div id="raidDn"></div><div id="raidTeam"></div><div id="raidTip"></div><div id="raidCards" class="hidden"><div class="rct"><b id="raidCardTtl"></b><span id="raidCardSub"></span></div><div id="raidCardRow"></div><div id="raidCardBar"><i></i></div><div class="rch">點選或按 1 / 2 / 3　・　安全時間內王不會行動、不會受傷；時間到會自動選擇剩下的強化</div></div>'
        $('#hud').appendChild(hud)
        const menu = document.createElement('div'); menu.id = 'raidMenu'; menu.className = 'screen overlay hidden'
        menu.innerHTML = '<div class="box"><h2>討伐進行中</h2><div class="hint" style="font-size:15.5px;line-height:1.7;color:#e8dcb8">團隊討伐不能暫停：隊友還在戰鬥。<br>放棄之後沒有獎勵，也不會扣本週次數；隊友會繼續打下去。</div><button class="btn big" data-m="go">繼續戰鬥</button><button class="btn" data-m="quit">放棄討伐並返回城鎮</button></div>'
        document.body.appendChild(menu)
        menu.addEventListener('click', (e) => { const el = e.target.closest('[data-m]'); if (!el) return; E.show('#raidMenu', false); if (el.dataset.m === 'quit') leaveFight() })
        window.addEventListener('resize', layout)
    }
    const isOpen = () => R.open
    const show = () => R.on || (E.BETA && E.isTester())
    function open() {
        if (B) return
        dom(); E.initAudio(); E.tone(660, 0.08, 'triangle', 0.05); E.hideTip()
        R.open = true; R.msg = ''; R.html = ''; if (R.view === 'info') R.view = ''; E.show('#raid', true); E.loadSet(BOSSES[R.boss].set || 'raid'); render(); poll(true)
    }
    function close() { R.open = false; E.show('#raid', false); chip() }
    function layout() {
        if (!R.open) return
        const w = $('#raidWin'), port = E.W < 600 && E.H > E.W
        w.classList.toggle('port', port); w.classList.toggle('land', !port && E.H < 520); w.style.zoom = ''
    }
    const room = () => (R.st && R.st.room) || null
    function take(r) {
        if (!r) return
        if (r.ok && r.on) { R.known = true; R.on = true; R.st = r; R.at = performance.now(); watch() }
        else if (!r.ok) { if (r.reason === 'off') { R.known = true; R.on = false; R.st = null } R.msg = why(r) }
    }
    async function call(fn, args, quiet) {
        if (R.busy) return null
        if (!E.acct()) { R.msg = WHY.offline; render(); return null }
        R.busy = true; if (!quiet) R.msg = ''
        let r = null
        try { r = await E.rpc(fn, args || {}); take(r) }
        catch (e) { if (E.noFn(e)) { R.off = true; R.on = false; R.known = true; R.msg = WHY.old } else if (!quiet) R.msg = WHY.net }
        R.busy = false; R.pollT = 0; render(); chip()
        return r
    }
    function poll(force) {
        if (R.off || R.busy || B || R.entering || !E.acct()) { if (force) render(); return }
        R.pollT = 0
        call('raid_state', { p_list: R.open && !room() }, true)
    }
    // 城鎮裡每秒檢查一次：視窗開著或在隊伍裡 → 每 2 秒輪詢（也是在告訴伺服器「我還在」）；其他時候每 30 秒看一次有沒有邀請
    setInterval(() => {
        if (E.state !== 'town' || B || document.hidden) return
        R.pollT++; autoStart()
        if (!R.known ? R.pollT >= 2 : (R.open || room()) ? R.pollT >= 2 : R.on && R.pollT >= 30) poll() // 只等邀請：30 秒一次（邀請 3 分鐘內有效；T-W02 前是 20 秒，全服最常呼叫的函式）
        R.recPT = (R.recPT || 0) + 1; if (R.recPT >= 15 && REC.size) recPoll() // 聊天室的招募訊息：每 15 秒更新一次狀態（沒有有效的訊息就不查）
        if (R.open && R.recT && R.recT > performance.now() - 1500) render() // 再次招募的倒數
    }, 1000)
    // 收到新的房間狀態：開戰了就進場；匹配房間人到齊就由隊長開戰；有新邀請就在聊天欄提示
    let watch = function () {
        const st = R.st, rm = st && st.room
        if (st && Array.isArray(st.inv)) for (const v of st.inv) if (!R.seenInv.has(v.id)) { R.seenInv.add(v.id); if (!R.open) E.chatLine('sys', '', `☠ ${v.n} 邀請你加入討伐隊。找風車旁的討伐團長葛蕾塔回覆。`) }
        if (REC.size) for (const id of REC.keys()) recPaint(id) // 「你的隊伍」標示跟著目前所在的隊伍
        if (!rm) { R.autoT = 0; return }
        if (rm.state === 'run' && rm.key && !B && !R.entering && E.state === 'town') return enter(rm)
    }
    // 匹配房間：人到齊（或已達最少人數並等了一會兒）就由隊長的用戶端開戰。每秒檢查一次（收到狀態的當下通常還在請求中）
    function autoStart() {
        const st = R.st, rm = st && st.room; if (!rm || rm.state !== 'open' || !rm.auto || !rm.lead || R.busy || B || R.entering) return
        const c = (st.cfg.boss || {})[rm.boss] || {}, n = rm.mem.length
        if (n >= (c.max || 4) || (n >= (c.min || 2) && rm.idle >= 12)) call('raid_start', {}, true)
    }
    function chip() {
        const el = $('#raidChip'); if (!el) return
        const rm = room(), inv = R.st && R.st.inv && R.st.inv.length
        let t = ''
        if (rm && rm.state === 'open') t = rm.auto ? `☠ 匹配中 ${rm.mem.length}/${maxOf(rm.boss)}` : `☠ 討伐隊 ${rm.mem.length}/${maxOf(rm.boss)}`
        else if (inv) t = '☠ 討伐邀請'
        el.textContent = t; el.classList.toggle('hidden', !t || R.open || !R.on)
    }
    const maxOf = (b) => ((R.st && R.st.cfg && R.st.cfg.boss && R.st.cfg.boss[b]) || {}).max || 4
    const minOf = (b) => ((R.st && R.st.cfg && R.st.cfg.boss && R.st.cfg.boss[b]) || {}).min || 2
    const clsName = (c) => (E.CLASSES[c] ? E.CLASSES[c].name : '勇者')
    // ── 討伐團長的視窗（設計依據：AI自我開發/產品與介面設計Skill〈五〉資訊層級）
    //    ①焦點：會動的哥布林王（舞台畫布）→ ②一個主要動作 → ③次要動作 → ④狀態：次數用點點、花費寫在按鈕上 → ⑤規則收進 ⓘ
    const nextCost = (w) => (w ? w.cost : null)
    const flatPrice = (st) => { const p = st && st.cfg && st.cfg.price; return Array.isArray(p) && p.length && p.every((x) => +x === +p[0]) ? +p[0] : 0 } // 追加價格每場都一樣時，規則頁直接寫出來
    function weekHtml(w, beta) { // 本週次數：免費（金）＋鑽石追加（藍）的點點；下一次的花費；重置時間
        if (!w) return ''
        const used = w.fu + w.pu, all = w.free + w.extra, left = Math.max(0, w.reset - Date.now()), d = Math.floor(left / 86400000), h = Math.floor((left % 86400000) / 3600000)
        let pips = ''; for (let i = 0; i < all; i++) pips += `<i class="${i < w.free ? 'f' : 'd'}${i < used ? ' u' : ''}"></i>`
        const c = nextCost(w), next = c == null ? '<b class="no">本週已滿</b>' : +c === 0 ? '<b class="ok">下次免費</b>' : `<b class="dia">下次 ◆ ${c}</b>`
        return `<div class="rwk" title="每週 ${w.free} 次免費＋${w.extra} 次鑽石追加；只有討伐成功才扣"><div class="rpips">${pips}</div><span class="rwn">${used} / ${all}</span>${next}<span class="rrs">${d ? d + '天' : ''}${h}時後重置</span></div>`
            + (c > 0 ? `<div class="rdia">持有${beta ? '測試' : ''}鑽石 ◆ ${Math.floor(w.dia).toLocaleString()}・成功才扣</div>` : '')
    }
    const myWpn = () => { let k = E.myCls(); while (E.CLASSES[k] && E.CLASSES[k].base) k = E.CLASSES[k].base; return ({ knight: 'sword', mage: 'staff', archer: 'bow', swordsman: 'blade' })[k] || 'sword' } // 二轉職業用它的一轉職業對照武器種類（以前二轉都顯示成騎士劍）
    function lootHtml() { // 戰利品：直接給玩家看圖示（名稱在提示），稀有裝備用玩家自己職業的武器
        const lp = BOSSES[R.boss].loot || 'g_', ks = ['purse2', 'stone', 'jobbook', lp + myWpn() + '2', lp + myWpn() + '3', lp + myWpn() + '4']
        return '<div class="rloot">' + ks.filter((k) => E.ITEMS[k]).map((k) => { const I = E.ITEMS[k]; return `<span class="slot q${I.q || 0}" title="${esc(I.name)}"><i class="ico" style="${E.icoPos(I)}"></i></span>` }).join('') + '<em>？</em></div>'
    }
    // 可以選的團本（伺服器設定裡有、而且對這位玩家開放的；伺服器沒回傳的不顯示）。已經在隊伍裡時跟著隊伍的目標，不能換
    const bossList = (st) => BOSS_ORDER.filter((k) => BOSSES[k] && st && st.cfg && st.cfg.boss && st.cfg.boss[k])
    function tabsHtml(st, rm) {
        const L = bossList(st); if (L.length < 2 || rm) return ''
        return '<div class="rtabs">' + L.map((k) => `<button class="rtab${k === R.boss ? ' on' : ''}" data-a="boss" data-b="${k}" data-keep="1">${BOSSES[k].chap ? '<small>' + BOSSES[k].chap + '</small>' : ''}${BOSSES[k].name}${st.unl && st.unl[k] === false ? ' 🔒' : ''}</button>`).join('') + '</div>'
    }
    function heroHtml(D, lock, sm, st) {
        const tags = D.tag.split('・').map((t) => `<i>${t}</i>`).join('')
        return `<div class="rhero${D.kit ? ' k-' + D.kit : ''}${lock ? ' lock' : ''}${sm ? ' sm' : ''}"><canvas id="raidHeroC"></canvas><div class="rht"><b>${D.name}</b><span>${D.title}</span></div><div class="rhc">${tags}</div>`
            + `<button class="rinfo" data-a="info" data-keep="1" title="討伐規則">?</button>${lock ? '<div class="rhl">🔒</div>' : ''}</div>`
    }
    function infoHtml(st, D) { // 規則：需要時才看
        const w = st && st.week, beta = st && st.env === 'beta'
        return `<div class="rsec rinfoP"><div class="rlt">討伐規則</div><div class="rbl">${D.lore}</div><ul class="rtips">${D.tips.map((t) => '<li>' + t + '</li>').join('')}</ul>`
            + `<div class="rlt">戰利品</div><div class="rbl">討伐成功時，每位隊員<b>各自獨立</b>獲得 1～4 樣戰利品：一定有<b>大金幣袋</b>，並有機會獲得強化石、勇者手記，以及〈${D.lootName || '哥布林之夜'}〉稀有裝備（<span style="color:#7fb4ff">藍</span>／<span style="color:#c98aff">紫</span>／<span style="color:#ff6a5a">紅</span>）。不撿也不會遺失。</div>`
            + `<div class="rlt">次數與入場</div><ul class="rtips">${w ? `<li>每週 ${w.free} 次免費＋最多 ${w.extra} 次鑽石追加（所有團本共用）${flatPrice(st) ? `（每場 ◆ ${flatPrice(st)}）` : ''}，週一 00:00 重置</li>` : ''}<li>只有<b>討伐成功</b>才扣次數與鑽石，失敗或放棄都不扣</li>${nw(st) ? '<li>次數用完或不使用鑽石追加時，也能照常組隊與參戰（<b>無獎勵挑戰</b>，不扣次數也不扣鑽石）；鑽石追加只在你自己選擇時才扣</li>' : ''}<li>入場資格：${needTxt(st, R.boss)}（通關一次就永久解鎖，全隊每個人都要符合）</li><li>組隊後可以先關閉視窗在村裡走動，隊伍會保留（畫面左上有隊伍標記）</li></ul>`
            + (beta ? '<div class="hint rbeta">🧪 Beta：追加次數只扣測試鑽石；掉落的裝備只在戰場與結算畫面展示，不會放進背包。</div>' : '')
            + '<button class="btn" data-a="home" data-keep="1">返回</button></div>'
    }
    function render() {
        if (!R.open) return
        const st = R.st, rm = st && st.room
        if (rm && BOSSES[rm.boss] && R.boss !== rm.boss) { R.boss = rm.boss; E.loadSet(BOSSES[R.boss].set || 'raid') } // 在隊伍裡：畫面跟著隊伍的目標
        else if (!rm && st && st.cfg && st.cfg.boss && !st.cfg.boss[R.boss]) R.boss = bossList(st)[0] || 'gobking' // 這個團本沒有對我開放：回到第一個可以選的
        const D = BOSSES[R.boss], lock = !!(st && st.unl && st.unl[R.boss] === false)
        let h = ''
        if (R.view === 'info') h = heroHtml(D, lock, true, st) + infoHtml(st, D)
        else {
            const sm = !!(rm || R.view === 'list')
            let side = ''
            if (!E.acct()) side += '<div class="rmsg">團隊討伐需要連上伺服器的帳號（訪客帳號也可以）。請確認已經登入並連線。</div>'
            else if (R.off) side += '<div class="rmsg">伺服器還沒有更新，討伐團暫時不能使用。</div>'
            else if (!st) side += `<div class="rmsg">${esc(R.msg || '正在向討伐團確認…')}</div>`
            else {
                side += weekHtml(st.week, st.env === 'beta')
                if (rm && rm.state === 'open') side += roomHtml(rm, st)
                else if (rm) side += '<div class="rsec"><button class="btn big" data-a="back">重返戰場</button></div>'
                else if (lock) side += lockHtml(st)
                else side += homeHtml(st)
                if (R.msg) side += `<div class="rmsg">${esc(R.msg)}</div>`
            }
            h = `<div class="rgrid${sm ? ' sm' : ''}"><div class="rcolL">${tabsHtml(st, rm)}${heroHtml(D, lock, sm, st)}${!sm && !lock ? lootHtml() : ''}</div><div class="rcolR">${side}</div></div>`
        }
        if (h !== R.html) { R.html = h; $('#raidBody').innerHTML = h }
        for (const b of document.querySelectorAll('#raidBody button')) if (!b.dataset.keep) b.disabled = R.busy || b.dataset.off === '1'
        layout(); heroGo()
    }
    // 舞台：火盆、餘燼與待機的哥布林王（只在視窗開著時畫；圖集沒下載完就先畫背景）
    let heroRaf = 0
    function heroGo() { if (!heroRaf && R.open) heroRaf = requestAnimationFrame(heroDraw) }
    function heroDraw(now) {
        heroRaf = 0; if (!R.open) return
        const cv = $('#raidHeroC'); if (!cv) return heroGo()
        const W = cv.clientWidth, H = cv.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
        if (!W || !H) return heroGo()
        if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr) }
        const c = cv.getContext('2d'), t = now / 1000, lock = cv.parentNode.classList.contains('lock'), sm = cv.parentNode.classList.contains('sm')
        c.setTransform(dpr, 0, 0, dpr, 0, 0); c.imageSmoothingEnabled = false
        const HD = BOSSES[R.boss], lk = !!HD.kit, g0 = E.img(HD.ground || 'raidGround')
        if (g0 && g0.width) { c.globalAlpha = 0.55; const s = 0.5; for (let x = 0; x < W; x += g0.width * s) for (let y = 0; y < H; y += g0.height * s) c.drawImage(g0, x, y, g0.width * s, g0.height * s); c.globalAlpha = 1 }
        else { c.fillStyle = '#1a0f0a'; c.fillRect(0, 0, W, H) }
        const vg = c.createRadialGradient(W / 2, H * 0.62, 10, W / 2, H * 0.62, Math.max(W, H) * 0.75); vg.addColorStop(0, lock ? 'rgba(40,40,50,0.1)' : lk ? 'rgba(30,120,110,0.26)' : 'rgba(150,40,15,0.30)'); vg.addColorStop(1, lk ? 'rgba(2,4,8,0.94)' : 'rgba(5,3,2,0.92)'); c.fillStyle = vg; c.fillRect(0, 0, W, H)
        let kx = sm ? W * 0.78 : W / 2, ky = H * (sm ? 1.18 : 0.94), ks = (sm ? H * 1.9 : H * 1.45) / 200
        // 第二章（HD.hh＝王的圖從腳底到頭頂的高度，已含圖的縮放）：整隻王要完整放進宣傳圖——高度佔 88%、腳踩在底邊上方；寬度不夠（直式手機的窄圖）時再縮。
        //   隊伍裡的窄條（sm）：只露出上半身，頭頂留 4px，不會被切掉
        if (HD.hh) { if (sm) { ks = H / (HD.hh * 0.57); ky = 4 + HD.hh * ks } else { ks = Math.min(H * 0.88 / HD.hh, W * 0.5 / (HD.hw || HD.hh)); ky = H * 0.97 } }
        const br = E.img(lk ? 'r2_brazier' : 'rp_brazier')
        if (!sm) for (const bx of [W * 0.13, W * 0.87]) { // 兩邊的火盆（第二章：祭壇上的魂火）
            const bs = H / 230, fl = 0.75 + 0.25 * Math.sin(t * 9 + bx) * Math.sin(t * 5.3)
            const fg = c.createRadialGradient(bx, H * 0.62, 2, bx, H * 0.62, 70 * bs * 1.6); fg.addColorStop(0, lk ? `rgba(110,255,220,${0.3 * fl})` : `rgba(255,150,60,${0.35 * fl})`); fg.addColorStop(1, lk ? 'rgba(40,200,170,0)' : 'rgba(255,90,20,0)'); c.fillStyle = fg; c.fillRect(bx - 120, 0, 240, H)
            if (br && br.width) { if (lk) c.drawImage(br, bx - 46 * bs, H * 0.99 - 127 * bs, 92 * bs, 127 * bs); else c.drawImage(br, bx - 56 * bs, H * 0.97 - 128 * bs * 0.9, 112 * bs, 128 * bs) }
        }
        // 王腳下的光
        c.fillStyle = lock ? 'rgba(0,0,0,0.4)' : lk ? `rgba(70,255,210,${0.13 + 0.05 * Math.sin(t * 2)})` : `rgba(255,70,30,${0.16 + 0.05 * Math.sin(t * 2)})`; c.beginPath(); c.ellipse(kx, ky - 4, 60 * ks * (HD.hh ? 1.1 : 1.4), 22 * ks * (HD.hh ? 1.1 : 1.4), 0, 0, TAU); c.fill()
        if (lock) c.filter = 'grayscale(1) brightness(0.45)'
        const hs = HD.spr || 'king', n = E.nfOf(hs, 'idle') || 1
        E.sprTo(c, hs, 'idle', 0, Math.floor(t * n * 0.9) % n, kx, ky, ks)
        c.filter = 'none'
        if (!lock) { // 往上飄的餘燼
            c.globalCompositeOperation = 'lighter'
            for (let i = 0; i < 22; i++) { const u = (t * (0.08 + (i % 5) * 0.02) + i * 0.137) % 1, x = ((i * 97.3) % 1 * 0 + (i * 0.618 % 1)) * W + Math.sin(t + i) * 8, y = H * (1 - u); c.globalAlpha = Math.sin(u * Math.PI) * 0.8; c.fillStyle = lk ? (i % 3 ? '#5fe8c8' : '#c8fff0') : i % 3 ? '#ff8a3a' : '#ffd27a'; c.fillRect(x, y, 2, 2) }
            c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
        }
        heroGo()
    }
    // 入場資格（伺服器 boss.<id>.need）：曾經通關對應副本的難度。資格由伺服器驗證，這裡只負責說明
    const needTxt = (st, b) => { const n = (((st && st.cfg && st.cfg.boss) || {})[b] || {}).need, L = Array.isArray(n) ? n : n ? [n] : []; return L.length ? L.map((x) => `曾經通關「${E.dgName(x.dg, x.df | 0)}」`).join('，並且') : '沒有條件' }
    function lockHtml(st) {
        return `<div class="rsec"><div class="rmsg rlockm">🔒 ${needTxt(st, R.boss)}後解鎖</div><div class="hint">通關一次就永久解鎖；組隊時全隊每個人都要符合。</div></div>`
    }
    function homeHtml(st) {
        const can = st.week && st.week.cost != null
        let h = '<div class="rsec">'
        for (const v of st.inv || []) h += `<div class="rinv"><span>☠ <b>${esc(v.n)}</b> 邀請你加入討伐隊</span><button class="btn" data-a="invy" data-id="${v.id}">加入</button><button class="btn" data-a="invn" data-id="${v.id}">拒絕</button></div>`
        const ls = st.list || []
        if (R.view === 'list') { // 隊伍列表：公開招募中的隊伍
            h += `<div class="rlt">隊伍列表<span>公開招募中的隊伍 ${ls.length} 支</span></div><div class="rlist big">`
            if (!ls.length) h += '<div class="hint rempty">目前沒有公開招募的隊伍</div>'
            for (const x of ls) h += `<div class="rl"><span><b>${esc(x.lead || '勇者')}</b> 的討伐隊・${(BOSSES[x.boss] || {}).name || ''}</span><i>${x.n} / ${maxOf(x.boss)}</i><button class="btn" data-a="joinr" data-id="${x.id}" data-off="${x.n >= maxOf(x.boss) ? 1 : 0}">${x.n >= maxOf(x.boss) ? '已滿' : '加入'}</button></div>`
            h += '</div><div class="rrow3"><button class="btn" data-a="home">返回</button><button class="btn" data-a="refresh">重新整理</button></div>'
            return h + '</div>'
        }
        const c = nextCost(st.week)
        if (nw(st)) { // 沒有獎勵次數也能出發；有追加次數時由玩家自己決定要不要用鑽石換獎勵
            const pay = R.pay && c > 0 && st.week.dia >= c
            h += `<button class="btn big rgo" data-a="match" title="和其他勇者組成 2–4 人隊伍，人到齊就自動出發">隨機匹配${pay ? `<small>◆ ${c}</small>` : ''}</button>`
            if (c > 0) h += `<button class="rpay${pay ? ' on' : ''}" data-a="paytg" data-off="${st.week.dia >= c ? 0 : 1}"><i>${pay ? '✓' : ''}</i>使用 ◆ ${c} 領取本場獎勵${st.week.dia >= c ? '' : '（鑽石不足）'}</button>`
            if (c == null || !pay) h += `<div class="rnorw">${NORW}</div>`
        } else h += `<button class="btn big rgo" data-a="match" data-off="${can ? 0 : 1}" title="和其他勇者組成 2–4 人隊伍，人到齊就自動出發">${can ? '隨機匹配' : '本週次數已用完'}${c > 0 ? `<small>◆ ${c}</small>` : ''}</button>`
        h += `<div class="rrow3"><button class="btn" data-a="create" title="用隊伍代碼或邀請找朋友，隊長決定何時出發">建立隊伍</button><button class="btn" data-a="list">隊伍列表${ls.length ? '（' + ls.length + '）' : ''}</button></div>`
        h += '<div class="rjoin"><input id="raidCode" class="field" maxlength="8" placeholder="隊伍代碼" autocomplete="off" spellcheck="false"><button class="btn" data-a="join">加入</button></div>'
        return h + '</div>'
    }
    function roomHtml(rm, st) {
        const mx = maxOf(rm.boss), mn = minOf(rm.boss), n = rm.mem.length, me = rm.mem.find((m) => m.me), allReady = rm.mem.every((m) => m.r)
        let h = '<div class="rsec">'
        if (rm.auto) h += `<div class="rhd"><b>隨機匹配中…</b><span>已找到 ${n} / ${mx} 人${n >= mn ? '，人到齊或再等一下就出發' : ''}</span></div>`
        else h += `<div class="rhd"><b>討伐隊</b><span>隊伍代碼 <i class="rcode">${esc(rm.code)}</i></span><span>${rm.pub ? '公開招募中' : '不公開'}</span>${rm.lead ? `<button class="btn" data-a="${rm.pub ? 'priv' : 'pub'}">${rm.pub ? '改為不公開' : '公開招募'}</button>` : ''}</div>`
            + (rm.lead && rm.pub && n < mx && R.recOn !== false ? recBar() : '')
        if (nw(st) && me && me.w) h += rwHtml(me.w, st) // 自己這一場的獎勵資格：放在隊伍最上面，手機橫向不用捲動就看得到
        h += soulHtml()
        h += '<div class="rmem">'
        for (let s = 0; s < mx; s++) {
            const m = rm.mem.find((x) => x.s === s)
            h += m ? `<div class="rm${m.me ? ' me' : ''}"><span class="rn${m.me || !E.peek ? '' : ' peek'}"${m.me || !E.peek ? '' : ` data-a="peek" data-n="${esc(m.n)}" title="查看角色資訊"`}>${m.l ? '♛ ' : ''}${esc(m.n)}</span><span class="rc">${clsName(m.c)}</span>${m.w === 'none' && !m.me ? '<span class="rw0" title="這位隊員本場沒有團本獎勵（照常參戰）">無獎勵</span>' : ''}<span class="rr ${m.r ? 'ok' : ''}">${m.r ? '已準備' : '未準備'}</span>${rm.lead && !m.me && !rm.auto ? `<button class="btn rk" data-a="kick" data-s="${m.s}">請離</button>` : ''}</div>` : '<div class="rm empty"><span class="rn">— 等待隊員 —</span></div>'
        }
        h += '</div>'
        if (!rm.auto && n < mx && E.friends) { // 在城鎮的在線戰友：一鍵邀請（v1.21.0）
            const fl = E.friends().filter((f) => !rm.mem.some((m) => String(m.n || '').toLowerCase() === f.n.toLowerCase())).slice(0, 8)
            if (fl.length) h += `<div class="rfr"><span>🤝 在線戰友</span>${fl.map((f) => E.frInvited(f.v) ? `<button class="btn dim" disabled>${esc(f.n)}・已邀請</button>` : `<button class="btn" data-a="finv" data-v="${f.v}" data-n="${esc(f.n)}" title="邀請加入討伐隊">☠ ${esc(f.n)}</button>`).join('')}</div>`
        }
        if (!rm.auto) h += '<div class="rjoin"><input id="raidInv" class="field" maxlength="24" placeholder="輸入勇者名稱邀請" autocomplete="off" spellcheck="false"><button class="btn" data-a="inv">邀請</button></div>'
        h += '<div class="rrow3 ract">'
        if (rm.auto) h += '<button class="btn" data-a="leave">取消匹配</button>'
        else {
            if (rm.lead) h += `<button class="btn big" data-a="start" data-off="${n >= mn && allReady ? 0 : 1}">出發討伐${n < mn ? `（至少 ${mn} 人）` : allReady ? '' : '（等待準備）'}</button>`
            else h += me && me.r ? '<button class="btn" data-a="unready">取消準備</button>' : '<button class="btn big" data-a="ready">準備完成</button>'
            h += '<button class="btn" data-a="leave">離開隊伍</button>'
        }
        h += '</div>' + (!(nw(st) && me && me.w) && st.week && st.week.cost > 0 ? `<div class="rcost">討伐成功時消耗 ◆ ${st.week.cost}${st.env === 'beta' ? '（測試鑽石）' : ''}</div>` : '') + '</div>'
        return h
    }
    // 等待室：這一場帶的魂魄（出征選的那一隻；開戰進場時才扣招魂幡，可以選擇這場不帶）
    function soulHtml() {
        const sp = E.soulPick ? E.soulPick() : null; if (!sp) return ''
        if (R.noSoul) return `<div class="rrw no">👻 這場不帶魂魄（不消耗招魂幡）<button class="btn" data-a="soultg">帶上 ${esc(sp.name)}</button></div>`
        if (!(sp.sc > 0)) return `<div class="rrw no">👻 <b>${esc(sp.name)}</b>・沒有招魂幡，這場不會入體</div>`
        return `<div class="rrw ok" title="${esc(sp.brief || '')}">👻 <b>${esc(sp.name)}</b> 入體・開戰時消耗招魂幡 1（持有 ${sp.sc}）<button class="btn" data-a="soultg">不帶</button></div>`
    }
    // 等待室：自己這一場的獎勵資格（伺服器依次數、鑽石與自己的選擇估算；開戰當下定案）
    function rwHtml(w, st) {
        const c = st.week && st.week.cost, td = st.env === 'beta' ? '（測試鑽石）' : ''
        if (w === 'free') return '<div class="rrw ok">🎁 本場有團本獎勵（使用免費次數）</div>'
        if (w === 'paid') return `<div class="rrw dia">🎁 本場有團本獎勵・討伐成功時消耗 ◆ ${c}${td}<button class="btn" data-a="nopay">不使用</button></div>`
        return `<div class="rrw no">${NORW}${c > 0 && st.week.dia >= c ? `<button class="btn" data-a="pay">使用 ◆ ${c} 領取獎勵</button>` : ''}</div>`
    }
    // 進入隊伍後：在大廳選了「使用鑽石領取獎勵」→ 帶進這個隊伍（只改自己的選擇；開戰時才判定、成功才扣）
    async function payIn(r) {
        const st = R.st, rm = st && st.room, me = rm && rm.mem.find((m) => m.me)
        if (!r || !r.ok || !nw(st) || !R.pay || !me || me.w !== 'none' || !(st.week && st.week.cost > 0 && st.week.dia >= st.week.cost)) return
        await call('raid_set', { p_op: 'pay', p_slot: null }, true)
    }
    async function act(a, el) {
        if (a === 'x') return close()
        if (a === 'peek') { if (E.peek && el.dataset.n) E.peek(el.dataset.n); return } // 點隊員的名字：查看角色資訊（等待室留著）
        if (R.busy) return
        E.tone(700, 0.05, 'triangle', 0.04)
        if (a === 'match') await call('raid_match', nw(R.st) ? { p_boss: R.boss, p_pay: !!(R.pay && R.st.week && R.st.week.cost > 0) } : { p_boss: R.boss })
        else if (a === 'boss') { const b = el.dataset.b; if (BOSSES[b] && b !== R.boss && !room()) { R.boss = b; R.msg = ''; E.loadSet(BOSSES[b].set || 'raid'); render() } }
        else if (a === 'paytg') { R.pay = !R.pay; render() }
        else if (a === 'soultg') { R.noSoul = !R.noSoul; render() }
        else if (a === 'pay' || a === 'nopay') { R.pay = a === 'pay'; await call('raid_set', { p_op: a, p_slot: null }) }
        else if (a === 'info') { R.view = R.view === 'info' ? '' : 'info'; render() }
        else if (a === 'list' || a === 'home') { R.view = a === 'list' ? 'list' : ''; R.msg = ''; render(); if (a === 'list') poll(true) }
        else if (a === 'refresh') poll(true)
        else if (a === 'create') await payIn(await call('raid_create', { p_boss: R.boss, p_pub: false }))
        else if (a === 'join') { const c = ($('#raidCode') || {}).value || ''; if (c.trim().length < 4) { R.msg = '請輸入隊伍代碼。'; return render() } await payIn(await call('raid_join', { p_room: null, p_code: c.trim() })) }
        else if (a === 'joinr') await payIn(await call('raid_join', { p_room: el.dataset.id, p_code: null }))
        else if (a === 'invy' || a === 'invn') { const r = await call('raid_inv', { p_id: +el.dataset.id, p_yes: a === 'invy' }); if (a === 'invy') await payIn(r) }
        else if (a === 'inv') { const i = $('#raidInv'), nm = ((i && i.value) || '').trim(); if (!nm) return; const r = await invite(nm); if (r && r.ok && $('#raidInv')) $('#raidInv').value = '' }
        else if (a === 'finv') { if (E.frInvite) await E.frInvite(el.dataset.v, el.dataset.n); render() } // 邀請在線戰友（另外送提示，對方的視窗馬上查邀請）
        else if (a === 'ready' || a === 'unready' || a === 'pub' || a === 'priv' || a === 'leave') { const r = await call('raid_set', { p_op: a, p_slot: null }); if (a === 'pub' && r && r.ok) recPost() } // 公開招募：同時在聊天室發招募訊息
        else if (a === 'rec') recPost()
        else if (a === 'kick') await call('raid_set', { p_op: 'kick', p_slot: +el.dataset.s })
        else if (a === 'start') await call('raid_start', {})
        else if (a === 'back') { const rm = room(); if (rm && rm.state === 'run') enter(rm) }
    }
    async function invite(nm) { const r = await call('raid_invite', { p_name: nm }); if (r && r.ok) { R.msg = `已經向「${nm}」送出邀請（3 分鐘內有效）。`; render() } return r }
    // ───────────────────────── 聊天室的招募訊息（團本 1.20） ─────────────────────────
    // 公開招募的隊長發一則招募訊息到聊天室（伺服器檢查資格與防洗頻，寫進世界廣播 kind = raid）；大家在聊天室直接看到目標、隊長、人數與狀態，按「加入」就進隊。
    // 狀態（招募中／額滿／已出發／取消招募／已解散）在城鎮裡每 15 秒向伺服器查一次（raid_rec；只查畫面上還有效的訊息，戰鬥中不查）。
    const REC = new Map() // 房間 id → { at 收到的時間, st 狀態, n, mx, boss, mem }
    const REC_LIFE = 10 * 60 * 1000, REC_FIN = { run: 1, gone: 1 }
    function recBar() { // 等待室：招募訊息的狀態與「再次招募」
        const left = Math.ceil(((R.recT || 0) - performance.now()) / 1000)
        return `<div class="rrecb"><span>📢 ${left > 0 ? `招募訊息已發到聊天室・${left} 秒後可以再發` : '在聊天室發招募訊息，大家可以直接加入'}</span><button class="btn" data-a="rec" data-off="${left > 0 || R.recBusy ? 1 : 0}">${left > 0 ? '已招募' : '📢 聊天室招募'}</button></div>`
    }
    async function recPost() {
        if (R.recBusy || !E.acct()) return
        R.recBusy = true; render()
        let r = null
        try { r = await E.rpc('raid_rec_post', {}) } catch (e) { r = E.noFn(e) ? { ok: false, reason: 'nofn' } : null }
        R.recBusy = false
        if (r && r.ok && r.bc) { R.recT = performance.now() + (+r.gap || 60) * 1000; E.bcSend(r.bc); R.msg = '📢 已經在聊天室發出招募訊息。' }
        else if (r && r.reason === 'wait') { R.recT = performance.now() + (+r.wait || 30) * 1000; R.msg = `招募訊息剛發過，${Math.max(1, r.wait | 0)} 秒後可以再發（避免洗頻）。` }
        else if (r && (r.reason === 'nofn' || r.reason === 'off')) R.recOn = false // 伺服器還沒開放招募訊息：不顯示這個功能（公開招募照舊）
        else if (r && r.reason !== 'full') R.msg = why(r)
        else if (!r) R.msg = WHY.net
        render()
    }
    const REC_ST = { open: ['招募中', 'open'], full: ['已額滿', 'full'], run: ['已出發', 'run'], priv: ['已取消招募', 'end'], gone: ['已解散', 'end'] }
    // 聊天室的一則招募訊息（game.js 的 bcShow 收到 kind = raid 時呼叫）。同一個房間只留最新的一則
    function recNode(x) {
        const d = x.d || {}, D = BOSSES[d.boss], id = typeof d.room === 'string' ? d.room : ''
        if (!D || !/^[0-9a-f-]{36}$/.test(id) || !show()) return null
        if (d.v && E.blocked && E.blocked(d.v)) return null // 封鎖的人的招募不顯示
        for (const o of document.querySelectorAll(`[data-rr="${id}"]`)) o.remove()
        const o = REC.get(id) || {}; REC.set(id, { at: performance.now(), st: o.st && o.at > performance.now() - 5000 ? o.st : 'open', n: clamp(d.cnt | 0, 1, 8), mx: clamp(d.mx | 0, 1, 8), boss: d.boss, mem: o.mem || null, lead: E.clean(d.n) || '勇者', c: d.c })
        if (REC.size > 30) REC.delete(REC.keys().next().value)
        const el = document.createElement('div'); el.className = 'bc rrec'; el.dataset.rr = id
        el.innerHTML = `<div class="rr1"><i class="rri">☠</i><b>討伐招募</b><span class="rrb">${esc(D.name)}</span><span class="rrs"></span></div><div class="rr2"></div><button type="button" class="bcgo rrj" data-rrj="${id}"></button>`
        recPaint(id, el); R.recPT = Math.min(R.recPT || 0, 10) // 有新的招募：5 秒內查一次狀態
        return el
    }
    function recPaint(id, only) {
        const o = REC.get(id); if (!o) return
        const [tx, k] = REC_ST[o.st] || REC_ST.gone, my = room(), mine = my && my.id === id, lock = !!(R.st && R.st.unl && R.st.unl[o.boss] === false)
        const mem = o.mem && o.mem.length ? o.mem : [[o.lead, o.c, true]]
        const names = mem.map(([n, c, l]) => `<a class="rrn${l ? ' l' : ''}" data-rrn="${esc(n)}" title="查看角色資訊">${l ? '♛ ' : ''}${esc(n)}</a><small>${esc(clsName(c))}</small>`).join('')
        const btn = mine ? ['你的隊伍', 1] : o.st === 'open' ? (lock ? ['🔒 未解鎖', 1] : ['⚔ 加入', 0]) : [tx, 1]
        const pk = [o.st, o.n, o.mx, names, btn[0], lock, mine].join('|'); if (!only && pk === o.pk) return; o.pk = pk
        for (const el of only ? [only] : document.querySelectorAll(`[data-rr="${id}"]`)) {
            el.classList.toggle('fin', o.st !== 'open'); el.querySelector('.rrs').className = 'rrs ' + k; el.querySelector('.rrs').textContent = REC_FIN[o.st] ? tx : `${tx} ${o.n}/${o.mx}` // 已出發／已解散不再顯示人數（解散時是 0，卡上仍留著當初招募的隊長）
            el.querySelector('.rr2').innerHTML = names
            const b = el.querySelector('.rrj'); b.textContent = btn[0]; b.disabled = !!btn[1]; b.title = lock && o.st === 'open' ? needTxt(R.st, o.boss) + '後解鎖' : ''
        }
    }
    let recWait = 0
    async function recJoin(id, b) {
        const o = REC.get(id); if (!o || o.st !== 'open') return
        if (E.state !== 'town' || B || R.entering) return E.chatLine('sys', '', '☠ 回到中央村才能加入討伐隊。')
        const my = room()
        if (my && my.id === id) return open()
        if (my && my.state === 'run') return E.chatLine('sys', '', '☠ ' + WHY.busy)
        if (my && b && recWait !== id) { recWait = id; b.textContent = '換到這隊？'; setTimeout(() => { if (recWait === id) { recWait = 0; recPaint(id) } }, 4000); return } // 已經在別的隊伍：再按一次才換
        recWait = 0; E.tone(700, 0.05, 'triangle', 0.04)
        for (let i = 0; i < 40 && R.busy; i++) await sleep(100) // 正在輪詢：等它回來再加入
        const r = await call('raid_join', { p_room: id, p_code: null })
        R.view = ''; open()
        if (r && !r.ok && (r.reason === 'gone' || r.reason === 'full')) { o.st = r.reason === 'full' ? 'full' : 'gone'; recPaint(id) }
        R.recPT = 10
    }
    async function recPoll() {
        R.recPT = 0
        const now = performance.now(), ids = []
        for (const [id, o] of REC) if (now - o.at < REC_LIFE && !REC_FIN[o.st] && document.querySelector(`[data-rr="${id}"]`)) ids.push(id)
        if (!ids.length || R.recQ || !E.acct()) return
        R.recQ = true
        try {
            const r = await E.rpc('raid_rec', { p_ids: ids.slice(-12) })
            if (r && r.ok && Array.isArray(r.rows)) {
                const got = new Set()
                for (const x of r.rows) { const o = REC.get(x.id); if (!o) continue; got.add(x.id); o.st = REC_ST[x.st] ? x.st : 'gone'; o.n = x.n | 0; o.mx = x.mx | 0 || o.mx; if (Array.isArray(x.mem) && x.mem.length) o.mem = x.mem.slice(0, 8).map((m) => [E.clean(m[0]) || '勇者', m[1], !!m[2]]); recPaint(x.id) }
                for (const id of ids.slice(-12)) if (!got.has(id)) { REC.get(id).st = 'gone'; recPaint(id) }
            }
        } catch (_) { } // 查不到就下次再查（招募訊息只是顯示用）
        R.recQ = false
    }
    document.addEventListener('click', (e) => { // 聊天室（和戰鬥中的聊天副本）裡的招募訊息：加入、查看角色
        const j = e.target.closest('[data-rrj]'); if (j) { e.stopPropagation(); return recJoin(j.dataset.rrj, j) }
        const n = e.target.closest('[data-rrn]'); if (n && n.closest('.rrec')) { e.stopPropagation(); if (E.state !== 'town') return E.chatLine('sys', '', '回到中央村就能查看角色資訊。'); if (E.peek) E.peek(n.dataset.rrn) }
    }, true)

    // 單人出征：離開等待中的隊伍（戰鬥中的隊伍不會走到這裡）
    function solo() { const rm = room(); if (rm && rm.state === 'open' && E.acct()) { R.st.room = null; E.rpc('raid_set', { p_op: 'leave', p_slot: null }).catch(() => { }) } close() }

    // ───────────────────────── 進場 ─────────────────────────
    async function enter(rm) {
        if (B || R.entering || !BOSSES[rm.boss]) return
        R.entering = true; close(); E.banner('討伐隊出發：正在前往戰場…')
        const el0 = (+rm.el || 0), at0 = R.at
        const spr = E.sprOf(E.myCls(), E.mySkin()), hg = E.heroG(spr)
        // 魂魄入體（2026-12-24 Beta）：和素材下載同時向伺服器登記並扣招魂幡；中途重返（el0 大）不帶選擇也問一次，拿回這一場原本帶的魂魄。失敗不擋進場
        const sp0 = E.soulPick && !R.noSoul ? E.soulPick() : null, want = sp0 && sp0.sc > 0 ? sp0.k : ''
        const sq = E.raidSoul && (want || el0 > 20) ? E.raidSoul(rm.id, want).catch(() => ({ k: '', why: want ? 'net' : '' })) : Promise.resolve({ k: '', why: '' })
        let ok = false
        for (let i = 0; i < 4 && !ok; i++) ok = (await Promise.all([E.loadSet(BOSSES[rm.boss].set || 'raid'), E.loadSet('goblin'), hg ? E.need([hg]) : true])).every(Boolean)
        const so = await sq
        R.entering = false
        if (!ok) { E.banner('網路不穩，戰場素材沒有下載完成。請到討伐團長那裡按「重返戰場」'); return }
        if (E.state !== 'town') return
        const cfg = ((R.st && R.st.cfg && R.st.cfg.boss) || {})[rm.boss] || {}
        R.next = { rm, t: el0 + (performance.now() - at0) / 1000, limit: +cfg.limit || 480, grace: +cfg.grace || BOSSES[rm.boss].grace || 60, nf: so.k, nfWhy: so.why, late: el0 > 20 }
        if (!E.raidGo()) { R.next = null; E.banner('現在不能進入戰場，請稍後再試。') }
    }
    const pre = () => !!R.next
    // newGame 的最後：把這一場佈置成團本
    function setup() {
        const G = E.G, N = R.next, rm = N.rm, D = BOSSES[rm.boss]; R.next = null
        D.pzCap = Math.max(50, (N.grace || 60) - 40) // 不計入時限的安全時間上限：跟著伺服器的結算緩衝走，留 40 秒給結算與網路（緩衝 140 → 100 秒，足夠開場＋兩次轉換的完整選卡）
        dom()
        G.raid = true; G.pot = null; G.pk = 0; G.gk = null
        G.dg = Object.assign({}, G.dg, { name: D.name + '・' + D.title, ground: D.ground || 'raidGround', props: [], raid: true })
        B = {
            id: rm.id, key: rm.key, boss: rm.boss, D, me: rm.me | 0, t: N.t, t0: N.t, limit: N.limit, n0: rm.mem.length, slots: rm.mem.map((m) => m.s | 0).sort((a, b) => a - b),
            mem: {}, mates: {}, cast: [], noCap: false, S: null, lastS: performance.now(), host: false, joinAt: performance.now(), evMax: 0, dc: 0, dv: 0, adc: {}, pubT: 0, sT: 0, hudT: 0,
            ents: new Map(), boss0: null, bound: false, lvInit: false, lvPh: 1, lvTot: 0, lvDone: 0, pick: false, waitTip: 0, cards: null, cardT: 0, ended: false, endT: 0, res: null, sent: false, tip: '', tipT: 0, props: [], drops: 0, lootT: 0, shown: false,
            held: false, cdN: 0, cdK: '', die: null, spew: null, spewDone: false, chgT: 0
        }
        for (const m of rm.mem) { B.mem[m.s] = { n: m.n || '勇者', c: E.CLASSES[m.c] ? m.c : 'knight', dy: Math.min(255, Math.max(0, m.dy | 0)) } }
        const idx = B.slots.indexOf(B.me), a0 = Math.PI / 2 + (idx - (B.slots.length - 1) / 2) * 0.5
        G.p.x = Math.cos(a0) * 300; G.p.y = Math.sin(a0) * 300 * 0.7; G.p.dir = 4
        for (const s of B.slots) if (s !== B.me) {
            const i = B.slots.indexOf(s), a = Math.PI / 2 + (i - (B.slots.length - 1) / 2) * 0.5
            B.mates[s] = { k: 7, s, name: B.mem[s].n, cls: B.mem[s].c, skin: '', dy: B.mem[s].dy | 0, x: Math.cos(a) * 300, y: Math.sin(a) * 210, tx: Math.cos(a) * 300, ty: Math.sin(a) * 210, dir: 4, moving: false, atk: false, down: false, hp: 100, lvl: 1, dc: 0, adc: {}, seen: 0, at: Math.random() * 3, dt: 0 }
        }
        // 戰場物件：外圍一圈木柵，圖騰與火盆（有自己戰鬥流程的王：場景由它佈置）
        const P = (im, w, h, base, r) => ({ img: im, w, h, base, r })
        if (D.kit) LK.props(P); else {
        const pal = P('rp_pal', 192, 160, 0.9, 0), tot = P('rp_totem', 128, 176, 0.93, 0), bra = P('rp_brazier', 112, 128, 0.9, 0)
        for (let i = 0; i < 30; i++) { const a = (i / 30) * TAU, rr = D.R + 62; B.props.push({ k: 3, t: pal, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.7 + 40 }) }
        for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + (i / 4) * TAU, rr = D.R + 8; B.props.push({ k: 3, t: tot, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.7 + 16 }) }
        for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU, rr = D.R - 6; B.props.push({ k: 3, t: bra, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.7 + 10, fire: 1 }) }
        }
        B.tk = topicOf(B.key); B.mk = macKey(B.key); B.sq = Date.now(); B.bad = 0
        const c = E.net(); if (c) c.sub('r/' + B.tk + '/#')
        fxHook()
        E.show('#raidHud', true); E.show('#raidCards', false); E.show('#raidMenu', false); $('#raidTip').textContent = ''; rage(0); $('#raidDn').textContent = ''; cdSet('')
        E.playBgm(D.bgm || 'boss'); E.banner('討伐隊集結・' + D.name)
        if (N.nf && E.nfBegin) E.nfBegin(N.nf, N.late) // 魂魄入體：伺服器已經登記並扣了招魂幡（能力、附體、靈魂傷害照單人副本）
        else if (N.nfWhy) tip('魂魄沒有入體：' + E.soulWhy(N.nfWhy), 6)
        const mine = rm.mem.find((m) => m.me); B.norw = !!(mine && mine.w === 'none') // 無獎勵挑戰：開場選卡結束後提示一次（選卡畫面會擋住提示）
        bossEnt()
    }
    function bossEnt() {
        const G = E.G, ty = B.D.kit ? LK.ent(B.S) : 'rking', e = E.spawnEnemy(ty, { at: B.S && B.D.kit ? [B.S.x, B.S.y] : [0, -150] })
        e.rty = ty; e.rid = 0; e.tx = e.x; e.ty = e.y; e.hp = e.maxHp = B.D.hp[clamp(B.n0, 1, 4)]; e.noTouch = true; e.name = B.D.names[0]; e.tier = 2
        G.boss = e; B.boss0 = e
        $('#bossname').textContent = e.name; $('#bossbar').classList.remove('hidden'); barMode(true); B.barH = ''
        return e
    }
    // 團本的王血條：名字＋狀態（堅甲／虛弱／王甲）＋生命數字與百分比＋階段門檻刻度＋受傷殘影。
    // 數字來自主控端的戰況（S.hp、S.mx），全隊看到的一樣；每 0.25 秒更新，戰鬥中不多送任何封包。一般副本的王血條不受影響。
    function barMode(on) {
        const bb = $('#bossbar'); if (!bb) return
        bb.classList.toggle('raid', !!on); if (!on) { bb.classList.remove('vu', 'arm', 'hard'); if (B) B.barH = ''; return }
        if (!$('#bossSt')) {
            const st = document.createElement('span'); st.id = 'bossSt'; bb.insertBefore(st, bb.querySelector('.track'))
            const tr = bb.querySelector('.track'), lag = document.createElement('div'); lag.id = 'bossLag'; tr.insertBefore(lag, tr.firstChild)
            const num = document.createElement('span'); num.id = 'bossNum'; tr.appendChild(num)
        }
        const tr = bb.querySelector('.track'); for (const m of tr.querySelectorAll('.bmk')) m.remove()
        for (const f of B.D.phHp.slice(1)) { const m = document.createElement('i'); m.className = 'bmk'; m.style.left = f * 100 + '%'; tr.appendChild(m) }
        const D = B.D; if (D.need) for (const ph of [1, 2]) for (let i = 1; i < D.need[ph]; i++) { const a = ph > 1 ? D.phHp[ph - 1] : 1, m = document.createElement('i'); m.className = 'bmk'; m.style.left = (a - (a - D.phHp[ph]) * i / D.need[ph]) * 100 + '%'; m.style.opacity = 0.45; tr.appendChild(m) } // 階段內的分段（淡）
    }
    const fmtN = (n) => String(Math.max(0, Math.ceil(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    function bar() {
        const S = B.S, bb = $('#bossbar'); if (!S || !bb || S.res === 'win') return
        const f = clamp(S.hp / S.mx, 0, 1), pc = f * 100, pct = pc > 0 && pc < 1 ? pc.toFixed(1) : String(Math.ceil(pc))
        const vu = !!S.vu && !S.arm, arm = !!S.arm, gt = !!S.gt && !S.res
        let st = '', k = ''
        if (S.ph === 0) { st = '備戰中'; k = 'idle' }
        else if (S.ot && !S.res) { st = '最終狂暴'; k = 'ot' }
        else if (S.sf && !S.res) { st = '✦ 型態轉換・暫時不受傷害'; k = 'sf' }
        else if (gt) { st = B.D.kit ? '🔒 不死・' + coreTx(S) : '🔒 王甲・完成合作機制'; k = 'gt' }
        else if (arm) { st = B.D.kit ? '👻 幽體・把魂燈帶到牠身邊' : '🛡 王甲護體・傷害大減'; k = 'arm' }
        else if (vu) { const a = S.a, left = a && a.k === 'stun' ? Math.max(0, a.dur - a.t) : 0; st = `⚡ 虛弱！全力輸出${left ? '　' + Math.ceil(left) + ' 秒' : ''}`; k = 'vu' }
        else { st = B.D.kit ? '🏮 現形・傷害減半' : '🛡 堅甲・傷害減半'; k = 'hard' }
        const h = k + '|' + st + '|' + Math.ceil(S.hp) + '|' + S.mx
        if (h === B.barH) return; B.barH = h
        const se = $('#bossSt'); se.textContent = st; se.className = k
        bb.classList.toggle('vu', vu); bb.classList.toggle('arm', arm || gt); bb.classList.toggle('hard', k === 'hard')
        $('#bossNum').textContent = `${fmtN(S.hp)} / ${fmtN(S.mx)}　${pct}%`
        $('#bossLag').style.width = pc + '%'
    }
    function stop() { // 離開戰場（回城、回主選單）：退訂頻道、收起介面
        barMode(false)
        if (B) { const c = E.net(); if (c) c.unsub('r/' + B.tk + '/#') }
        B = null; R.next = null
        if ($('#raidHud')) { E.show('#raidHud', false); E.show('#raidMenu', false); rage(0) }
        if ($('#over')) $('#over').classList.remove('raid')
        if (R.open) close()
    }
    function town() { stop(); R.pollT = 99; R.known = R.known && R.on; chip() }

    // ───────────────────────── 戰鬥：共用 ─────────────────────────
    // 某個位置的隊員現在的狀態（自己用本機的角色，其他人用最近收到的）
    function pos(s) {
        if (s === B.me) { const p = E.G.p; return { x: p.x, y: p.y, down: !!p.dead, on: true, dc: B.dc, dv: B.dv, adc: B.adc, pick: !!B.pick } }
        const m = B.mates[s]; if (!m) return { x: 0, y: 0, down: true, on: false, dc: 0, adc: {} }
        const q = performance.now() - m.seen
        return { x: m.tx, y: m.ty, down: m.down, on: q < 6000, near: !!m.seen && q < AWAY_MS, dc: m.dc, dv: m.dv, adc: m.adc, pick: !!m.pick } // near：暫離寬限內（還算在隊伍的人數裡）
    }
    const alive = () => B.slots.filter((s) => { const o = pos(s); return o.on && !o.down })
    const inArena = (x, y, pad) => { const R0 = B.D.R - (pad || 0), d = Math.hypot(x, y / 0.7); return d > R0 ? [x * R0 / d, y * R0 / d] : [x, y] }
    function tip(t, sec) { B.tip = t; B.tipT = sec || 3; const el = $('#raidTip'); el.textContent = t; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }

    // 中繼訊息
    function msg(sub, bytes) {
        if (!B || !sub.startsWith('r/' + B.tk + '/')) return
        const k = sub.slice(B.tk.length + 3)
        if ((k !== 'p' && k !== 's') || bytes.length > 32768) return // 正常的團本封包遠小於 32 KB（中繼也擋在 32 KB）：過大的不解碼、不驗簽
        const str = tdec.decode(bytes), body = str.slice(16)
        if (str.length < 18 || str.slice(0, 16) !== mac(B.mk, k + '|' + body)) { B.bad++; return } // 簽章不對：不是隊員送的（或被竄改），丟掉
        let a; try { a = JSON.parse(body) } catch (_) { return }
        if (k === 'p') {
            if (a && !Array.isArray(a) && typeof a === 'object') { if (a.c && typeof a.c === 'object' && E.partyIn) E.partyIn(a.c); return } // 隊伍聊天（2026-12-19）：裡面是一則簽章的聊天訊息，交給聊天的驗章流程；舊版只收陣列，會略過
            if (!Array.isArray(a)) return
            const s = a[0] | 0, m = B.mates[s]
            if (s === B.me) { if (typeof a[14] === 'string' && a[14] && E.seatLoad && a[14] !== E.seatLoad() && E.seatDup) E.seatDup(); return } // a[14]：送出的那一次載入。自己的位置出現另一次載入送的封包 = 同一個角色在別的裝置／分頁也進了這場（單一操作權：向伺服器確認，被取代的一方回到登入畫面）
            if (!m) return
            const sq = +a[13] || 0; if (sq <= (m.sq || 0)) return; m.sq = sq // 序號只會遞增：重播的舊封包無效
            const fl = a[4] | 0
            m.tx = clamp(+a[1] || 0, -900, 900); m.ty = clamp(+a[2] || 0, -700, 700); m.dir = (a[3] | 0) & 7; m.moving = !!(fl & 1); m.atk = !!(fl & 2); m.down = !!(fl & 4); m.pick = !!(fl & 8)
            m.hp = clamp(+a[5] || 0, 0, 100); m.lvl = clamp(a[6] | 0, 1, 99); m.dc = Math.max(0, +a[7] || 0); m.dv = a[12] == null ? null : clamp(+a[12] || 0, 0, m.dc); m.adc = a[8] && typeof a[8] === 'object' ? a[8] : {}
            if (E.CLSK[a[9] | 0]) m.cls = E.CLSK[a[9] | 0]; m.skin = a[10] === 'royal' ? 'royal' : ''
            if (!m.seen) { m.x = m.tx; m.y = m.ty } m.seen = performance.now()
            if (E.soulMateSet) { try { E.soulMateSet(m, a[15]) } catch (e) { console.warn('raid soul', e) } }
            if (a[11]) { try { E.ofxTake(s, a[11]) } catch (e) { console.warn('raid fx', e) } }
        } else if (k === 's') {
            if (!a || typeof a !== 'object' || !isFinite(a.ep) || !isFinite(a.h)) return
            const S = B.S
            if (B.host) { // 我是主控端：聽到「更新一輪」或「同一輪、位置比我前面」的主控端就讓位
                if (a.h === B.me) return
                if (a.ep > S.ep || (a.ep === S.ep && a.h < B.me)) { B.host = false } else return
            } else if (S && (a.ep < S.ep || (a.ep === S.ep && a.h === S.h && a.q <= S.q))) return // 舊的封包
            B.S = a; B.lastS = performance.now()
            if (Math.abs(a.t - B.t) > 1.5) B.t = a.t; else B.t += (a.t - B.t) * 0.25
        }
    }
    const AP = Array.prototype.push, fxPack = E.ofxPack // 特效封包的格式與收下（分類、其他玩家技能特效的設定）都在 game.js 的「多人戰鬥特效管理」（OFX），之後的大型多人內容共用
    // 接上這一場的特效與投射物陣列：我自己放出來的（不是王的、不是隊友的）記下來，下一次回報位置時一起送
    function fxHook() {
        const G = E.G, my = B
        const mk = (kind) => function () {
            for (let i = 0; i < arguments.length; i++) { const f = arguments[i]; if (B === my && !my.noCap && f && typeof f === 'object' && !f.mir && !f.nc && f.type !== 'puff' && (f.pr || my.cast.length < 14)) { try { if (f.pr) { my.cast.unshift([kind, fxPack(f)]); if (my.cast.length > 14) my.cast.length = 14 } else my.cast.push([kind, fxPack(f)]) } catch (_) { } } } // pr：能量技的天穹、光環等長時間特效排在最前面，連射的箭再多也不會把它擠掉（每次最多 14 個不變）
            return AP.apply(this, arguments)
        }
        G.fx.push = mk(0); G.shots.push = mk(1)
    }
    // 隊伍聊天：用團本房間的頻道（隊員才有房間金鑰），內容是簽章過的聊天訊息（名字、禁言、封鎖照聊天的規則）
    function say(m) { const c = E.net(); if (!B || !B.tk || !c || !c.online) return false; sealPub(c, 'p', JSON.stringify({ c: m })); return true }
    function pubMe() {
        const c = E.net(); if (!c || !c.online) return
        const G = E.G, p = G.p
        sealPub(c, 'p', JSON.stringify([B.me, Math.round(p.x), Math.round(p.y), p.dir, (p.moving ? 1 : 0) | (p.atkT > 0 ? 2 : 0) | (p.dead ? 4 : 0) | (B.pick ? 8 : 0), Math.round(clamp(p.hp / p.maxHp, 0, 1) * 100), p.lvl, Math.round(B.dc), B.adc, Math.max(0, E.CLSK.indexOf(G.cls)), E.mySkin(), B.cast, Math.round(B.dv), ++B.sq, E.seatLoad ? E.seatLoad() : '', E.soulPub ? E.soulPub() : 0])) // [15]：魂魄（種類、入體儀式進度、能量技施放中）——隊友端用來演附體，舊版用戶端不讀
        B.cast = []
    }

    // ───────────────────────── 戰鬥：主控端的模擬 ─────────────────────────
    function simNew() {
        const D = B.D, mx = D.hp[clamp(B.n0, 1, 4)]
        const Tb = Math.max(B.t + 8, 13) // 原本的集結時間；開場選卡最多再加 safeOpen 秒（多出來的不算進時限）
        const S0 = { ep: 1, h: B.me, q: 0, t: B.t, Tb, T0: Tb + D.safeOpen, z0: B.t0 > 6 ? B.t : 0, pz: 0, sf: 0, s0: 0, ph: 0, ok: 0, gt: 0, mc: [0, 0, 0, 0], mf: [0, 0, 0, 0], hp: mx, mx, x: 0, y: -150, d: 0, sc: 1, R: D.R, en: 0, arm: 0, vu: 0,
            a: { k: 'idle', t: 0 }, an: 0, ak: 0, ap: 0, tg: -1, cd: { atk: 3, mech: 7, tgt: 0, add: 30, bomb: 6, ok: 0 }, mi: 0, m: null, ad: [], ai: 1, pl: {}, ev: [], ei: 1, res: null, why: '', wp: 0,
            dn: dnLoad(), ot: 0, okT: 0 }; if (D.kit) LK.init(S0); return S0 // dn：全隊累計倒地次數（全隊重開也延續這台裝置記得的次數）；ot：進入最終狂暴的時間
    }
    // 全隊倒地次數記在這台裝置（分頁）：所有人都斷線、重新開一場時不會歸零
    const dnKey = () => 'olRaidDn:' + B.id
    function dnLoad() { try { return Math.max(0, +sessionStorage.getItem(dnKey()) || 0) } catch (e) { return 0 } }
    function dnSave(n) { if (n > (B.dnS || 0)) { B.dnS = n; try { sessionStorage.setItem(dnKey(), String(n)) } catch (e) { } } }
    const ev = (...a) => { const S = B.S; S.ev.push([S.ei++, +S.t.toFixed(2), ...a]) }
    const tele = (sh, x, y, Rr, life, dmg, o) => ev('tg', sh, Math.round(x), Math.round(y), Math.round(Rr), +life.toFixed(2), Math.round(dmg), o || 0)
    const pickNot = (list, no) => { const c = list.filter((s) => s !== no); return c.length ? c[(Math.random() * c.length) | 0] : list[0] }
    const nOn = () => clamp(B.slots.filter((s) => s === B.me || pos(s).near).length, 1, 4) // 場上的人數：暫離（背景、斷線）60 秒內仍然算——不能靠切背景讓王的出手變慢
    function addSpawn(ty, x, y) {
        const S = B.S, D = B.D; if (S.ad.length >= 10) return
        const hp = Math.round(D.addHp[ty] * (0.55 + 0.45 * B.n0)), [ax, ay] = inArena(x, y, 30)
        S.ad.push([S.ai++, ty, Math.round(ax), Math.round(ay), hp, hp])
    }
    function addWave(nG, nW) {
        const S = B.S
        for (let i = 0; i < nG + nW; i++) { const a = rnd(0, TAU), rr = S.R * 0.88; addSpawn(i < nW ? 1 : 0, Math.cos(a) * rr, Math.sin(a) * rr * 0.7) }
    }
    // ── 核心合作機制的進度（S.cs 成功次數、S.cf 失敗次數；換階段歸零）。D.need[階段]＝要破解幾次（沒寫＝1 次）。
    //    每破解一次，王的生命才能再往下打一段（floorOf）；失敗兩次抵一次成功，但至少要成功一次——不熟的隊伍不會永遠卡住。
    const needOf = (S) => (B.D.need && B.D.need[S.ph]) || 1
    const coreN = (S) => { const n = needOf(S), c = S.cs || 0, h = Math.floor((S.cf || 0) / 2); return Math.min(n, c ? c + h : Math.min(h, n - 1)) }
    const floorOf = (S) => { const D = B.D, n = needOf(S), a = S.ph > 1 ? D.phHp[S.ph - 1] : 1, b = S.ph < 3 ? D.phHp[S.ph] : D.gate3; return a - (a - b) * (Math.min(coreN(S), n - 1) + 1) / n }
    function core(k, ok) { const S = B.S; if (B.D.core[S.ph] !== k) return; if (ok) S.cs = (S.cs || 0) + 1; else S.cf = (S.cf || 0) + 1; if (S.cs > 0 && coreN(S) >= needOf(S)) S.ok = 1 }
    const coreTx = (S) => B.D.coreName[S.ph] + (needOf(S) > 1 ? ` ${coreN(S)}/${needOf(S)}` : '')
    const GC = 3 // 開場與階段轉換結束前的倒數秒數
    // 王受到的傷害倍率：全團本唯一的判定點（主控端扣血、每個人畫面上的傷害數字都用它）。
    // 虛弱 ×1.6（原本就有）；不是虛弱的時候一律 ×0.5（團本 1.20）——王甲 ×0.2 之上再減半。所有職業、技能、持續傷害、召喚物都走同一個累計傷害，不分來源。
    const NOWEAK = 0.5
    const bossK = (vu, arm) => { const k = B && B.D.nw != null ? B.D.nw : NOWEAK; return arm ? (B && B.D.armK != null ? B.D.armK : 0.2) * k : vu ? 1.6 : k } // D.nw：只給本機測試比較「調整前（1）」用，設定檔沒有這個值
    function endSim(res, w) { const S = B.S; if (S.res) return; S.res = res; S.why = w; S.te = S.t; S.m = null; S.arm = 0; ev('end', res, w) }
    function sim(dt) {
        const S = B.S, D = B.D
        S.t = B.t; S.q++
        const P = (s) => S.pl[s] || (S.pl[s] = { on: 0, dn: 0, rv: 0, dc: -1, ac: {}, dd: 0, mp: 0, dt: 0, ra: -9 })
        if (B.vuWas && !S.vu) B.vuEnd = S.t; B.vuWas = !!S.vu // 虛弱剛結束的時間：隊友在虛弱最後一刻打的傷害，封包晚一點到也照虛弱算（最多 1.5 秒）
        const live = new Set(S.ad.map((a) => a[0]))
        for (const s of B.slots) {
            const o = pos(s), p = P(s); p.on = o.on ? 1 : 0
            if (o.on && o.down && !p.dn) { p.dz = (p.dz || 0) + 1; if (S.ph > 0 && !S.res && !S.ot) { S.dn = (S.dn || 0) + 1; ev('dn', s, S.dn) } } // 全隊共用的倒地額度：每倒下一次算一次（階段轉換、起身、斷線、換主控都不會重置）
            p.dn = o.down ? 1 : 0
            if (!o.on) continue
            if (p.dc < 0 || S.ph === 0 || o.dc < p.dc) { p.dc = o.dc; p.dv = o.dv || 0 } // 還沒開打／對方重新進場（累計值歸零）：只對齊，不算傷害
            else if (o.dc > p.dc) {
                const d = o.dc - p.dc; p.dc = o.dc
                // 這段傷害裡有多少是在「虛弱」時打的：以出手的人畫面上的狀態為準（和他看到的傷害數字一致），封包延遲不會把虛弱的傷害算成減半；
                // 主控端只接受虛弱中、或虛弱剛結束 1.5 秒內送到的；舊版用戶端沒有這個欄位：照主控端現在的狀態
                let w = o.dv == null ? (S.vu && !S.arm ? d : 0) : clamp(o.dv - (p.dv || 0), 0, d)
                if (o.dv != null) p.dv = Math.max(p.dv || 0, o.dv)
                if (!S.vu && !(S.t - (B.vuEnd == null ? -99 : B.vuEnd) < 1.5)) w = 0
                if (!S.res && !S.sf && !S.ot) { S.hp -= w * bossK(1, 0) + (d - w) * bossK(0, S.arm); p.dd += d } // 安全時間、最終狂暴：王不會受傷
            }
            for (const a of S.ad) { const c = +(o.adc && o.adc[a[0]]) || 0, v = p.ac[a[0]] || 0; if (c > v) { p.ac[a[0]] = c; a[4] -= c - v; p.dd += (c - v) * 0.5 } }
            for (const k in p.ac) if (!live.has(+k)) delete p.ac[k]
        }
        // 核心機制還沒完成：生命停在這個階段的門檻（王甲），並且很快再放一次核心機制——只靠輸出跳不過任何一個階段
        // 機制做完了也一樣停在門檻：進下一個階段之前，生命不會低於這個階段的下限（高輸出隊伍在虛弱時一次打穿整個階段的問題，2026-12-24）
        if (S.ph >= 1 && !S.res) {
            const fl = S.mx * floorOf(S)
            if (S.hp <= fl && (S.ph < 3 || !S.ok)) S.hp = fl
            if (!S.ok && S.hp <= fl) { S.gt = 1; if (!S.m && S.cd.mech > 2) S.cd.mech = 2; if (D.need && S.ph < 3 && S.a.k === 'stun' && S.a.dur - S.a.t > 0.8) S.a.dur = S.a.t + 0.8 } // 這一段已經削完：王提早站起來放下一次機制，不讓玩家對著打不動的王空等
             else S.gt = 0
        }
        S.ev = S.ev.filter((v) => S.t - v[1] < 3)
        for (let i = S.ad.length - 1; i >= 0; i--) if (S.ad[i][4] <= 0) { const a = S.ad[i]; ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad.splice(i, 1) }
        if (S.res) return
        const al = alive()
        const busy = () => B.slots.some((s) => { const o = pos(s); return o.on && o.pick }) // 還有人在選卡
        if (S.ph === 0) { // 集結＋開場選卡：全員選完就提早開戰（至少等到原本的集結時間前 3 秒）
            if (S.T0 - S.t > 3 && S.t >= S.Tb - 3 && !busy()) S.T0 = S.t + 3
            if (S.t >= S.T0) { S.pz = clamp(S.t - (S.z0 || 0), 0, D.pzCap); S.ph = 1; S.a = { k: 'roar', t: 0, dur: 2.2, s0: 1, s1: 1 }; ev('ph', 1); S.cd.mech = 6 }
            return
        }
        if (S.sf) { // 階段轉換的安全時間：王在變身、不行動也不受傷；全員選完（或時間到）才繼續
            const a = S.a; a.t += dt; S.an = 4; S.ak = 7; S.ap = clamp(a.t / a.dur, 0, 1); S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1))
            const el = S.t - S.s0
            if (!S.gc && el >= D.safeMin && (S.t >= S.sf || !busy())) S.gc = S.t + GC // 全員選完（或時間到）：3、2、1 倒數後才繼續
            if (S.gc && S.t >= S.gc) {
                S.gc = 0; S.pz = Math.min(D.pzCap, S.pz + el); S.sf = 0; S.sc = a.s1; S.a = { k: 'move', t: 0 }; S.cd.atk = 2.6; S.cd.mech = 4.5; S.cd.bomb = 7; S.cd.tgt = 0
                ev('go', S.ph)
                if (D.kit) LK.go(S); else { tele(0, S.x, S.y, 250, 2.2, D.dmg[S.ph] * 1.4); if (S.ph === 2) addWave(B.n0 + 1, 0); else addWave(B.n0, 2) }
            }
            return
        }
        if (!S.ot && S.t - S.pz >= B.limit) otStart() // 有效討伐時間用完：不直接失敗，王進入最終狂暴
        if (S.ot) return otTick(dt, al)
        for (const s of al) { const q = P(s), o = pos(s); if (q.lx !== undefined) q.mv = (q.mv || 0) + Math.min(40, Math.hypot(o.x - q.lx, o.y - q.ly)); q.lx = o.x; q.ly = o.y } // 走位量：判斷有沒有實際參與
        if (!al.length) { S.wp += dt; if (S.wp > 2.5) return endSim('fail', 'wipe') } else S.wp = 0
        if (S.hp <= 0) { S.hp = 0; return endSim('win', '') }
        if ((S.dn || 0) >= D.deaths) return endSim('fail', 'dead') // 全隊倒地額度用完
        // 倒地與救援：隊友站在身邊 3 秒救起；沒人救的話 25 秒後自己爬起來（只要還有隊友站著）
        for (const s of B.slots) {
            const p = S.pl[s]; if (!p.on) continue
            if (!p.dn) { p.rv = 0; p.dt = 0; continue }
            p.dt += dt
            const o = pos(s), near = al.filter((a) => { const q = pos(a); return ed(q.x, q.y, o.x, o.y) < 64 })
            p.rv = near.length ? Math.min(1, p.rv + dt / 3) : Math.max(0, p.rv - dt * 0.5)
            if ((p.rv >= 1 || p.dt >= 25) && al.length && S.t - p.ra > 2) { p.ra = S.t; if (p.rv >= 1) for (const a of near) S.pl[a].mp += 0.5; p.rv = 0; ev('rev', s) }
        }
        if (S.ph < 3 && S.ok && al.length && S.hp <= S.mx * D.phHp[S.ph]) return phaseUp() // 到了門檻、核心機制也完成：不管王正在做什麼都立刻轉換（虛弱、出招中也一樣——不讓玩家對著打不動的王輸出）
        if (D.kit) return LK.sim(dt, al) // 有自己戰鬥流程的王（第二章起）：以下是哥布林王的流程
        if (S.ph === 3 && S.R > D.R3) S.R = Math.max(D.R3, S.R - dt * 7)
        if (S.ph === 3) { S.cd.add -= dt; if (S.cd.add <= 0) { S.cd.add = 34; if (S.ad.length < 5) addWave(B.n0, 0) } }
        if (S.ph >= 2 && S.a.k !== 'roar' && S.a.k !== 'stun' && S.a.k !== 'slam') { // 落石：每個人腳下一個紅圈，逼大家持續走位
            S.cd.bomb -= dt
            if (S.cd.bomb <= 0) {
                S.cd.bomb = (S.ph === 3 ? 6 : 8.5) * rnd(0.85, 1.15)
                const ts = S.a.k === 'cast' ? al.slice().sort(() => Math.random() - 0.5).slice(0, Math.max(1, al.length - 1)) : al
                for (const s of ts) { const o = pos(s); tele(0, o.x, o.y, 84, 1.5, D.dmg[S.ph] * 0.75, { kind: 'env' }) }
            }
        }
        bossAct(dt, al); mechTick(dt, al)
        // 小怪：追最近的隊員
        for (const a of S.ad) {
            let best = null, bd = 1e9
            for (const s of al) { const o = pos(s), d = Math.hypot(o.x - a[2], o.y - a[3]); if (d < bd) { bd = d; best = o } }
            const en = B.ents.get(a[0]), k = en && en.freeze > 0 ? 0 : en && en.slow > 0 ? 0.45 : 1
            if (best && bd > 16) { const v = D.addSpd[a[1]] * k * dt; a[2] += (best.x - a[2]) / bd * v; a[3] += (best.y - a[3]) / bd * v }
        }
    }
    // 最終狂暴：時限到了，王停止一般行動，原地咆哮並反覆施放全場秒殺（無視防禦、護盾、減傷與無敵）。不能再擊殺王、不能救人；
    //   全員倒下 2.5 秒或狂暴滿 ot.max 秒就以「時限」失敗結束——起身、斷線重連都延長不了
    function otStart() {
        const S = B.S, D = B.D
        S.ot = S.t; S.m = null; S.arm = 0; S.vu = 0; S.gt = 0; S.wp = 0; S.hp = Math.max(1, S.hp)
        S.a = { k: 'roar', t: 0, dur: 2.4, s0: S.sc, s1: S.sc * (D.otSc || 1.18) }; S.cd.ok = 0.3; S.okT = 0; if (D.kit) LK.clear(S)
        for (const a of S.ad) ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad = []
        ev('ot')
    }
    function otTick(dt, al) {
        const S = B.S, O = B.D.ot, a = S.a
        a.t += dt; S.an = 4; S.ak = 7
        if (a.k === 'roar') { S.ap = clamp(a.t / a.dur, 0, 1); S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1)); if (a.t >= a.dur) S.a = { k: 'rage', t: 0, s1: a.s1 } }
        else { S.ap = (a.t * 0.8) % 1; S.sc = a.s1 * (1 + 0.03 * Math.sin(a.t * 9)) }
        S.cd.ok -= dt
        if (S.cd.ok <= 0 && !S.okT && al.length) { S.cd.ok = O.gap; S.okT = S.t + O.warn; ev('okw', O.warn) }
        if (S.okT && S.t >= S.okT) { S.okT = 0; ev('okl') }
        if (!al.length) { S.wp += dt; if (S.wp > 2.5) return endSim('fail', 'time') } else S.wp = 0
        if (S.t - S.ot >= O.max) return endSim('fail', 'time')
    }
    function phaseUp() {
        const S = B.S, D = B.D
        S.ok = 0; S.gt = 0; S.cs = 0; S.cf = 0
        S.ph++; S.a = { k: 'roar', t: 0, dur: 3.2, s0: S.sc, s1: D.sc[S.ph] }; S.mi = 0; S.m = null; S.arm = 0; S.vu = 0
        S.sf = S.t + D.safeMax; S.s0 = S.t; S.gc = 0 // 進入安全時間：清掉小怪、救起倒地的人，變身演出與選卡結束後才繼續（見 sim 的 S.sf）
        for (const a of S.ad) ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad = []
        for (const s of B.slots) { const p = S.pl[s]; if (p && p.on && p.dn) { p.ra = S.t; p.rv = 0; p.dt = 0; ev('rev', s) } }
        if (D.kit) LK.phase(S)
        ev('ph', S.ph)
    }
    function bossAct(dt, al) {
        const S = B.S, D = B.D, a = S.a; a.t += dt
        S.cd.tgt -= dt
        if (!al.includes(S.tg) || S.cd.tgt <= 0) { const no = S.m && S.m.k === 'chain' ? S.m.s : -1, c = al.filter((s) => s !== S.tg && s !== no); S.tg = c.length ? c[(Math.random() * c.length) | 0] : al.length ? al[0] : -1; S.cd.tgt = 7 }
        const T = S.tg >= 0 ? pos(S.tg) : null
        const face = (x, y) => { if (Math.abs(x) + Math.abs(y) > 1) S.d = E.dirOf(x, y) }
        if (a.k === 'idle') { S.an = 0; S.ak = 0 }
        else if (a.k === 'roar') {
            S.an = 4; S.ak = 7; S.ap = a.t / a.dur; S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1))
            if (a.t >= a.dur) { S.sc = a.s1; S.a = { k: 'move', t: 0 }; S.cd.atk = 1.2 }
        } else if (a.k === 'move') {
            S.an = 0; S.ak = 0
            if (!T) return
            const dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy) || 1, sp = D.spd[S.ph] * (1 + 0.05 * S.en)
            if (d > 80 * Math.sqrt(S.sc)) { S.x += dx / d * sp * dt; S.y += dy / d * sp * dt }
            face(dx, dy); S.cd.atk -= dt; S.cd.mech -= dt
            if (S.cd.mech <= 0 && !S.m) return mechStart(al)
            if (S.cd.atk <= 0) atkStart(T)
        } else if (a.k === 'wind') {
            S.an = 1; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.kind === 'leap') { const k = smooth(clamp((a.t - a.dur * 0.3) / (a.dur * 0.7), 0, 1)); S.x = a.x0 + (a.ex - a.x0) * k; S.y = a.y0 + (a.ey - a.y0) * k }
            if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: a.rec, kind: a.kind, x0: S.x, y0: S.y, ex: a.ex, ey: a.ey }
        } else if (a.k === 'rec') {
            S.an = 2; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.kind === 'charge') { const k = clamp(a.t / 0.32, 0, 1); S.x = a.x0 + (a.ex - a.x0) * k; S.y = a.y0 + (a.ey - a.y0) * k }
            if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = D.atkCd[S.ph] * D.nAtk[nOn()] * (1 - 0.06 * S.en) * rnd(0.85, 1.15) }
        } else if (a.k === 'slam') { // 集合分攤：王躍上半空，落在藍圈上
            S.an = 1; S.ak = 4; S.ap = clamp(a.t / a.dur, 0, 1)
            if (S.m) { const k = smooth(clamp((a.t - 0.5) / (a.dur - 1), 0, 1)); S.x = a.x0 + (S.m.x - a.x0) * k; S.y = a.y0 + (S.m.y - a.y0) * k }
        } else if (a.k === 'cast') { // 王之咆哮：回到場中央詠唱
            S.an = 4; S.ak = 5; const k = smooth(clamp(a.t / 1.1, 0, 1)); S.x = a.x0 * (1 - k); S.y = a.y0 * (1 - k); S.ap = S.m ? clamp((S.t - S.m.t0) / (S.m.t1 - S.m.t0), 0, 1) : 1
        } else if (a.k === 'stun') {
            S.an = 3; S.ak = 6; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.t >= a.dur) { S.vu = 0; S.a = { k: 'move', t: 0 }; S.cd.atk = 1 }
        }
    }
    function atkStart(T) {
        const S = B.S, D = B.D, dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy), dm = D.dmg[S.ph] * (1 + 0.1 * S.en), sc = S.sc, r = Math.random()
        let kind
        if (S.ph === 3 && r < 0.22) kind = 'nova'
        else if (d < 190 * Math.sqrt(sc)) kind = r < 0.7 ? 'sweep' : 'leap'
        else if (d > 330) kind = r < 0.6 ? 'charge' : 'leap'
        else kind = r < 0.4 ? 'sweep' : r < 0.7 ? 'leap' : 'charge'
        const wk = 1 - 0.04 * S.en
        if (kind === 'sweep') { const w = 0.9 * wk, Rr = 195 * Math.pow(sc, 0.6); tele(1, S.x, S.y, Rr, w, dm * 0.95, { a: +Math.atan2(dy / 0.7, dx).toFixed(3), w: 0.95 }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 0.8 }; S.ak = 1 }
        else if (kind === 'leap') { const w = 1.15 * wk, [tx, ty] = inArena(T.x, T.y, 40); tele(0, tx, ty, 150 * Math.pow(sc, 0.6), w, dm * 1.5); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 1, x0: S.x, y0: S.y, ex: tx, ey: ty }; S.ak = 3 }
        else if (kind === 'charge') { const w = 1.05 * wk, an = Math.atan2(dy, dx), [ex, ey] = inArena(S.x + Math.cos(an) * 540, S.y + Math.sin(an) * 540, 50), len = Math.hypot(ex - S.x, ey - S.y); tele(2, S.x, S.y, 0, w, dm * 1.3, { a: +an.toFixed(3), w: Math.round(50 * Math.sqrt(sc)), len: Math.round(len) }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 0.9, ex, ey }; S.ak = 2 }
        else { const w = 1.6, a0 = rnd(0, TAU); for (let i = 0; i < 8; i++) tele(2, S.x, S.y, 0, w, dm * 1.1, { a: +(a0 + i * TAU / 8).toFixed(3), w: 30, len: 780 }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 1 }; S.ak = 1 }
        S.d = E.dirOf(dx, dy)
        if (kind !== 'nova') { const ot = alive().filter((s) => s !== S.tg); if (ot.length >= 2) { const o = pos(ot[(Math.random() * ot.length) | 0]); tele(0, o.x, o.y, 92, 1.5, dm * 0.8, { kind: 'env' }) } } // 人數縮放：三人以上多一個副目標落點
    }
    function mechStart(al) {
        const S = B.S, D = B.D, list = D.mech[S.ph]
        S.cd.mech = D.mechCd[S.ph] * D.nMech[nOn()]
        if (!list.length || !al.length) return
        let k = list[S.mi % list.length]; S.mi++
        if (!S.ok && D.core[S.ph]) k = D.core[S.ph] // 這個階段的核心機制還沒完成：先放它
        if (k === 'chain' && al.length < 2) k = 'spread'
        if (k === 'stk' && al.length < 2 && S.ok) k = 'spread'
        const id = S.ei
        if (k === 'stk') { const s = pickNot(al, S.tg), o = pos(s); S.m = { k, id, s, t0: S.t, t1: S.t + 4.5, R: 112, x: o.x, y: o.y }; S.a = { k: 'slam', t: 0, dur: 4.5, x0: S.x, y0: S.y } }
        else if (k === 'chain') { const s = pickNot(al, S.tg), o = pos(s); S.m = { k, id, s, t0: S.t, t1: S.t + 9, pr: 0, x: Math.round(o.x), y: Math.round(o.y) }; for (let i = 0; i < 2; i++) addSpawn(0, S.x + rnd(-60, 60), S.y + rnd(-40, 40)) }
        else if (k === 'spread') S.m = { k, id, t0: S.t, t1: S.t + 4.2, R: 105 }
        else if (k === 'rune') {
            const n = al.length, a0 = rnd(0, TAU), pl = []
            for (let i = 0; i < n; i++) { const an = a0 + i * TAU / n, rr = S.R * 0.6; pl.push([Math.round(Math.cos(an) * rr), Math.round(Math.sin(an) * rr * 0.7), 0]) }
            S.m = { k, id, t0: S.t, t1: S.t + 12, pl, hd: 0 }; S.arm = 1; S.a = { k: 'cast', t: 0, x0: S.x, y0: S.y }; S.cd.bomb = 3.5
        }
        ev('m', k, S.m.s == null ? -1 : S.m.s)
    }
    function mechTick(dt, al) {
        const S = B.S, m = S.m; if (!m) return
        const cnt = (a) => { if (!S[a]) S[a] = [0, 0, 0, 0]; S[a][S.ph] = (S[a][S.ph] || 0) + 1 } // 結算紀錄用：各階段合作機制成功／失敗次數
        const en = (n) => { S.en = Math.min(8, S.en + n); cnt('mf') }
        const good = (k) => { ev('good', k); cnt('mc'); core(k, 1) }
        if (m.k === 'stk') {
            const o = pos(m.s); if (o.on && !o.down) { m.x = Math.round(o.x); m.y = Math.round(o.y) }
            if (S.t < m.t1) return
            const ins = al.filter((s) => { const q = pos(s); return ed(q.x, q.y, m.x, m.y) < m.R })
            const need = al.length >= 3 ? al.length - 1 : al.length, ok = ins.length >= need && ins.length >= Math.min(2, al.length)
            const pct = ins.length <= 1 ? (al.length <= 1 ? 0.4 : 0.65) : ins.length === 2 ? 0.5 : ins.length === 3 ? 0.34 : 0.26
            ev('stk', m.x, m.y, m.R, ins, pct, ok ? 1 : 0)
            S.x = m.x; S.y = m.y; S.m = null
            if (ok) { for (const s of ins) S.pl[s].mp++; good('stk'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 3.5 } } else { en(1); S.a = { k: 'rec', t: 0, dur: 1.2 } }
        } else if (m.k === 'chain') {
            const o = pos(m.s)
            if (!o.on || o.down) { ev('chx', m.s, 0); en(1); S.m = null; return }
            const res = al.filter((s) => { if (s === m.s) return false; const q = pos(s); return ed(q.x, q.y, m.x, m.y) < 82 })
            if (res.length) m.pr = Math.min(1, m.pr + dt * (0.42 + 0.2 * (res.length - 1)))
            if (m.pr >= 1) { ev('chx', m.s, 1); for (const s of res) S.pl[s].mp++; S.pl[m.s].mp += 0.5; good('chain'); S.m = null }
            else if (S.t >= m.t1) { ev('chx', m.s, 0); en(1); S.m = null }
        } else if (m.k === 'spread') {
            if (S.t < m.t1) return
            let bad = 0
            for (let i = 0; i < al.length; i++) for (let j = i + 1; j < al.length; j++) { const a = pos(al[i]), b = pos(al[j]); if (ed(a.x, a.y, b.x, b.y) < m.R) bad++ }
            ev('spx', m.R); S.m = null
            if (!bad && al.length >= 2) { for (const s of al) S.pl[s].mp++; good('spread') } else if (bad >= 2) en(1)
        } else if (m.k === 'rune') {
            if (al.length && m.pl.length > al.length) m.pl.length = al.length // 有人倒下：少一塊符文石（剩下的人還是打斷得了）
            let all = m.pl.length > 0
            const used = new Set()
            for (const pl of m.pl) { let oc = -1; for (const s of al) { if (used.has(s)) continue; const q = pos(s); if (ed(q.x, q.y, pl[0], pl[1]) < 54) { oc = s; break } } pl[2] = oc + 1; if (oc < 0) all = false; else used.add(oc) }
            m.hd = all ? m.hd + dt : Math.max(0, m.hd - dt * 1.5)
            if (m.hd >= 1.4) { ev('rnx', 1); for (const pl of m.pl) if (pl[2] && S.pl[pl[2] - 1]) S.pl[pl[2] - 1].mp++; good('rune'); S.arm = 0; S.vu = 1; S.a = { k: 'stun', t: 0, dur: 8 }; S.m = null }
            else if (S.t >= m.t1) { ev('rnx', 0); S.arm = 0; en(2); S.a = { k: 'rec', t: 0, dur: 1.5 }; S.m = null }
        }
    }
    // ── 暫離（2026-12-19）：切到背景、畫面被凍結、自己的網路斷線時，這台裝置不在場——不能因此躲掉王的攻擊或合作機制。
    //    · 隊友那邊：60 秒內仍算在隊伍人數裡（nOn），王的出手頻率不變；隊伍列顯示「暫離」。
    //    · 自己回來時：期間的戰況事件（主控端保留最近 3 秒）照樣結算——已經落地的攻擊在原地立刻判定（catchUp）；
    //      扣掉安全時間（選卡、階段轉換）後缺席超過 ABS_LIM 秒，錯過的攻擊已經無從補算，直接倒地（佔全隊倒地額度，隊友可以救起）。
    //    · 例外：自己是主控端而且畫面一直在跑（只是網路斷了）＝王也在自己的畫面上繼續打，沒有躲掉什麼。
    //    這是對「正常用戶端」的規則；改過的用戶端屬於主控端權威的問題（待辦 T-A03）。
    const AWAY_MS = 60000, ABS_GAP = 1, ABS_LIM = 3
    const pausedRaw = (S) => (S.pz || 0) + (S.res ? 0 : S.sf ? Math.max(0, S.t - S.s0) : S.ph === 0 ? Math.max(0, S.t - (S.z0 || 0)) : 0) // 不設上限的安全時間累計
    function absStart(gap, online) {
        const S = B.S, out = gap > ABS_GAP || !online, a = B.abs
        if (a) { if (out) { a.end = 0; if (gap > ABS_GAP) a.gap = true } return }
        if (!S) return
        if (out && B.sT !== undefined) { B.abs = { t: B.sT, pz: B.sPz, end: 0, host: B.host, gap: gap > ABS_GAP }; B.catchUp = true }
        else if (!out) { B.sT = S.t; B.sPz = pausedRaw(S) }
    }
    function absEnd(nowT) {
        const a = B.abs; if (!a) return
        if (!a.end) { a.end = nowT; return } // 這一幀剛回來：先套用手上的戰況事件，再等回來之後的第一份戰況（主控端可能已經換人）
        if (B.lastS <= a.end && nowT - a.end < 2500) return
        B.abs = null; B.catchUp = false
        const S = B.S, p = E.G.p
        if (!S || S.res || B.ended || p.dead) return
        if (a.host && B.host && !a.gap) return
        const lost = (S.t - a.t) - Math.max(0, pausedRaw(S) - a.pz)
        B.sT = S.t; B.sPz = pausedRaw(S)
        if (lost > ABS_LIM) awayDown(lost)
    }
    function awayDown(lost) {
        const p = E.G.p; if (p.dead) return
        p.hp = 0; p.dead = 0.0001; p.god = 0; p.inv = 0; B.bound = false; B.awDn = (B.awDn || 0) + 1
        E.addNum(p.x, p.y - 60, '暫離倒地', '#c8c0b0', true); E.sfx('death-man', 0.9, 0)
        tip(`離開戰場 ${Math.round(lost)} 秒——倒地了，等隊友來救`, 4)
    }
    // ───────────────────────── 戰鬥：每一幀（所有人） ─────────────────────────
    function tick(dt) {
        if (!B) return
        const c = E.net(), online = !!(c && c.online), nowT = performance.now()
        // 團本的時間走真實經過時間（不是被夾住的畫面 dt）：掉幀或分頁被降速的人，時鐘與王的行動都不會變慢
        B.noCap = true
        const gap = B.lastT ? (nowT - B.lastT) / 1000 : 0
        const fdt = dt; dt = clamp((nowT - (B.lastT || nowT)) / 1000, 0, 1.5) || fdt; B.lastT = nowT
        absStart(gap, online)
        B.t += dt
        // 主控端：沒有人在廣播戰況時依位置順序接手
        if (!B.host && online) {
            const silent = (nowT - B.lastS) / 1000
            if (!B.S) { const late = B.t0 > 6; if (silent > (late ? 6 : 1.2) + B.slots.indexOf(B.me) * 1.3) { B.S = simNew(); if (late) B.S.ep = 0; B.host = true } } // 中途進場：多等一會兒；真的沒有人在廣播才重開，而且世代最低（一聽到原本的戰況就讓出）
            else { const rank = B.slots.filter((s) => s !== B.S.h && (s === B.me || pos(s).on)).indexOf(B.me); if (rank >= 0 && silent > 2.6 + rank * 1.3) { B.S.ep++; B.S.h = B.me; B.host = true } }
        }
        if (B.host) { try { for (let left = dt; left > 0.0005; left -= 0.05) sim(Math.min(0.05, left)) } catch (e) { console.warn('raid sim', e) } }
        B.pubT += dt
        if (B.pubT >= 0.125) {
            B.pubT = 0; pubMe()
            if (B.host && online) sealPub(c, 's', JSON.stringify(B.S, (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)))
        }
        for (const s in B.mates) { const m = B.mates[s], k = Math.min(1, dt * 10); m.x += (m.tx - m.x) * k; m.y += (m.ty - m.y) * k; m.at += dt; m.dt = m.down ? m.dt + dt : 0; if (m.sk && E.soulMateTick) E.soulMateTick(m, dt) }
        applyS(dt)
        absEnd(nowT)
        lvTick(dt)
        endTick(dt)
        holdTick(dt)
        if (B.okEnd) { // 秒殺預警：倒數與越來越急的心跳
            const left = B.okEnd - B.t, el = $('#raidRage b')
            if (left > -0.5) { const on = (B.D.txt && B.D.txt.otName) || '滅世咆哮', tx = left > 0 ? on + '　' + Math.ceil(left) : on; if (el && el.textContent !== tx) el.textContent = tx; B.okBeat -= dt; if (B.okBeat <= 0 && left > 0) { B.okBeat = left > 1.5 ? 0.5 : 0.25; E.tone(left > 1.5 ? 70 : 92, 0.14, 'sine', 0.16, -20); E.tone(left > 1.5 ? 140 : 185, 0.1, 'square', 0.05, 0, 0.02) } }
        } else { const el = $('#raidRage b'); if (el && el.textContent) el.textContent = '' }
        B.hudT += dt; if (B.hudT > 0.25) { B.hudT = 0; hud() }
        if (B.tipT > 0) { B.tipT -= dt; if (B.tipT <= 0) $('#raidTip').textContent = '' }
        for (const f of E.G.fx) if (f.mfol) { const m = B.mates[f.ms]; if (m) { f.x = m.x; f.y = m.y + (f.oy || 0) } } // 跟著施放者的特效（光環、蓄力圈）
        B.noCap = false
    }
    function applyS(dt) {
        const S = B.S, G = E.G, D = B.D, p = G.p; if (!S) return
        if (S.dn) dnSave(S.dn)
        for (const v of S.ev) if (v[0] > B.evMax) { B.evMax = v[0]; try { applyEv(v) } catch (e) { console.warn('raid ev', e) } }
        if (S.res !== 'win') {
            let e = B.boss0; if (!e || e.hp <= 0 || G.enemies.indexOf(e) < 0) e = bossEnt()
            if (D.kit && e.rty !== LK.ent(S) && E.etOf(LK.ent(S))) { e.rty = LK.ent(S); e.d = E.etOf(e.rty) } // 型態轉換：同一個目標換外觀（不重生、不放大）
            e.tx = S.x; e.ty = S.y; e.maxHp = S.mx; e.hp = Math.max(1, S.hp); e.dir = S.d & 7; e.scale = S.sc; e.r = (D.r0 || 34) * S.sc
            e.dmg = D.touch[S.ph] * (1 + 0.1 * S.en); e.noTouch = S.ph === 0 || S.an >= 3 || S.ak === 4 || !!S.res
            if (S.an === 1) { e.state = 'wind'; e.windLen = 1; e.stT = S.ap }
            else if (S.an === 2) { e.state = 'recover'; e.stT = S.ap * 0.45 }
            else if (S.an === 4) { e.state = 'wind'; e.windLen = 1; e.stT = (G.t * 1.3) % 1 }
            else e.state = 'chase'
            e.hurt = S.an === 3 ? 0.1 : 0; e.idle = S.ph === 0
            if (S.ak === 3 && S.an === 1) e.z = Math.sin(Math.PI * clamp((S.ap - 0.3) / 0.7, 0, 1)) * 120
            else if (S.ak === 4) e.z = (S.ap < 0.12 ? smooth(S.ap / 0.12) : S.ap > 0.93 ? 1 - smooth((S.ap - 0.93) / 0.07) : 1) * 340
            else e.z = 0
            const nm = D.names[S.ph] + (S.en ? '・狂暴 ×' + S.en : ''); if (e.name !== nm) { e.name = nm; $('#bossname').textContent = nm }
        }
        const seen = new Set()
        for (const a of S.ad) {
            seen.add(a[0]); let en = B.ents.get(a[0])
            if (!en || G.enemies.indexOf(en) < 0) { en = E.spawnEnemy(a[1] ? 'rwar' : 'rgob', { at: [a[2], a[3]] }); en.rid = a[0]; en.sum = true; B.ents.set(a[0], en) }
            en.tx = a[2]; en.ty = a[3]; en.maxHp = a[5]; en.hp = Math.max(1, a[4]); en.dmg = (a[1] ? 20 : 12) * (1 + 0.15 * (S.ph - 1)); en.noTouch = !!S.res
        }
        for (const [id, en] of B.ents) if (!seen.has(id)) { en.hp = 0; B.ents.delete(id); delete B.adc[id] }
        // 自己身上的持續效果
        const m = S.m
        B.bound = !!(m && m.k === 'chain' && m.s === B.me && !p.dead && !S.res)
        if (B.bound) { B.bx = m.x; B.by = m.y; B.dotT = (B.dotT || 0) + dt; if (B.dotT >= 1) { B.dotT = 0; trueHit(0.025) } }
        if (S.ph === 3 && !S.res && !p.dead && Math.hypot(p.x, p.y / 0.7) > S.R) { B.fireT = (B.fireT || 0) + dt; if (B.fireT >= 0.5) { B.fireT = 0; trueHit(0.045) } }
        if (D.kit) LK.apply(dt)
    }
    // 怪物的位置（updateEnemies 每幀呼叫）：主控端直接照戰況，其他人平滑追上
    function ent(e, dt) {
        if (!B || e.tx === undefined) return
        const ox = e.x, oy = e.y
        if (B.host) { e.x = e.tx; e.y = e.ty } else { const k = Math.min(1, dt * 10); e.x += (e.tx - e.x) * k; e.y += (e.ty - e.y) * k }
        e.kx = e.ky = 0
        if (e !== B.boss0) { const dx = e.x - ox, dy = e.y - oy; if (Math.abs(dx) + Math.abs(dy) > 0.05) e.dir = E.dirOf(dx, dy) }
    }
    function move(p) {
        if (!B) return
        if (B.bound) { p.x = B.bx; p.y = B.by; return }
        const q = inArena(p.x, p.y, 18); p.x = q[0]; p.y = q[1]
    }
    // 我打中怪物：記在累計傷害裡，由主控端結算（血量以主控端的戰況為準）
    function hit(e, dmg, crit, col) {
        const S = B && B.S; if (!S || S.ph === 0 || S.res) return
        const G = E.G; let shown = dmg
        if (e === B.boss0) { shown = S.gt || S.ot || S.sf ? 0 : Math.max(1, Math.round(dmg * bossK(S.vu, S.arm))); B.dc += dmg; if (S.vu && !S.arm) B.dv += dmg }
        else if (e.rid) { B.adc[e.rid] = (B.adc[e.rid] || 0) + dmg; e.hurt = 0.14 }
        G.dmgDealt += shown
        if (e === B.boss0 && !shown) { // 打不動的時候寫原因，不跳數字；同樣的字 0.35 秒一個，不洗版
            if (G.t - (B.noT || -9) >= 0.35) { B.noT = G.t; E.addNum(e.x, e.y - 30 * e.scale - (e.z || 0), S.ot ? '狂暴' : S.sf ? '轉換中' : B.D.kit ? '不死' : '王甲', S.sf ? '#ffe08a' : '#9aa4b0', false) }
            E.sfx('hit', 0.2, 0.12); return
        }
        E.addNum(e.x, e.y - 30 * e.scale - (e.z || 0), crit ? shown + '!' : shown, S.arm && e === B.boss0 ? '#9aa4b0' : crit ? '#ffd04a' : col || (shown >= 40 ? '#ffd04a' : '#fff'), crit || shown >= 40)
        E.sfx('hit', 0.35, 0.07)
    }
    // 合作機制的傷害：按最大生命的比例（不看防禦，翻滾也躲不掉——只能靠配合）
    function trueHit(pct) {
        const G = E.G, p = G.p; if (!B || p.dead || B.ended) return
        const dmg = Math.max(1, Math.round(p.maxHp * pct)); p.hp -= dmg
        if (window.__bot) (window.__bot.hits = window.__bot.hits || []).push(['true', pct, Math.round(B.t - B.S.T0)])
        E.addNum(p.x, p.y - 60, '-' + dmg, '#ff5a5a', true); if (pct >= 0.1) { E.sfx('hurt-man', 0.6, 0.1); G.shake = Math.max(G.shake, 7) }
        if (p.hp <= 0) { p.hp = 0; p.dead = 0.0001; E.sfx('death-man', 0.9, 0) }
    }
    // 最終狂暴的畫面：1＝持續的紅色脈動、2＝秒殺預警（倒數）、3＝秒殺的閃光；0＝收起
    function rage(m) {
        const el = $('#raidRage'); if (!el) return
        if (!m) { el.className = 'hidden'; return }
        el.classList.remove('hidden', 'hit'); el.classList.add('on'); if (m === 2) el.classList.add('warn'); else el.classList.remove('warn')
        if (m === 3) { void el.offsetWidth; el.classList.add('hit') }
    }
    // 最終狂暴的秒殺：直接倒地（不看防禦、護盾、格擋、減傷、無敵）
    function trueKill() {
        const G = E.G, p = G.p; if (!B || p.dead || B.ended) return
        p.hp = 0; p.dead = 0.0001; p.god = 0; p.inv = 0; B.bound = false
        E.addNum(p.x, p.y - 60, (B.D.txt && B.D.txt.otName) || '滅世咆哮', '#ff3a2a', true); E.sfx('death-man', 0.9, 0)
    }
    function heal(pct) { const p = E.G.p; if (p.dead) return; const h0 = p.hp; p.hp = Math.min(p.maxHp, p.hp + Math.round(p.maxHp * pct)); const v = Math.round(p.hp - h0); E.addNum(p.x, p.y - 70, '+' + v, '#8fe08a', true) /* 顯示實際回復的量（多人戰鬥的治療量是原本的 40%） */ }
    function teleDo(v) {
        const G = E.G, sh = v[3], x = v[4], y = v[5], Rr = v[6], dmg = v[8], o = v[9] || {}, left = v[1] + v[7] - B.t
        if (left < -0.4 && !B.catchUp) return // 剛從背景／斷線回來（catchUp）：期間已經落地的攻擊照樣在原地結算，不會因為不在場而躲掉
        const life = Math.max(0.05, left), my = B
        const tg = E.tgAdd(x, y, Rr || 60, life, 0, sh === 1 ? { k: 1, a: o.a, w: o.w } : sh === 2 ? { k: 2, a: o.a, w: o.w, len: o.len } : sh >= 5 && o.s ? Object.assign({ k: sh }, o.s) : null) // 5 環形、6 棋盤、7 放射（第二章團本起；形狀參數放在 o.s）
        G.pending.push({ t: life, fn: () => {
            if (B !== my) return
            const p = G.p
            if (sh === 0) G.fx.push({ type: 'quake', x, y, R: Rr, t: 0, life: 0.4, nc: 1 })
            if (o.fx) E.sprFx(o.fx, x, y - (o.fy || 0), 0.6, { s: o.fs || 1 })
            E.sfx(sh === 1 ? 'heavy-slash' : 'monster-landing', sh === 0 && Rr < 100 ? 0.35 : 0.7, 0.1); G.shake = Math.max(G.shake, sh === 0 && Rr < 100 ? 4 : 9)
            if (p.dead || B.ended) return
            let inS
            if (sh === 0) inS = ed(p.x, p.y, x, y) < Rr
            else if (sh === 1) { const sx = p.x - x, sy = (p.y - y) / 0.7; let da = Math.atan2(sy, sx) - o.a; da = Math.atan2(Math.sin(da), Math.cos(da)); inS = Math.hypot(sx, sy) < Rr && Math.abs(da) < o.w }
            else if (sh >= 5) inS = !!E.tgHitAt && E.tgHitAt(tg, p.x, p.y)
            else { const ux = Math.cos(o.a), uy = Math.sin(o.a), rx = p.x - x, ry = p.y - y, al = rx * ux + ry * uy, pe = Math.abs(rx * uy - ry * ux); inS = al > -10 && al < o.len && pe < o.w }
            if (inS) { const h0 = p.hp; E.hurtPlayer(dmg, o.kind || 'slam'); if (window.__bot) (window.__bot.hits = window.__bot.hits || []).push([sh, Rr, dmg, Math.round(h0 - p.hp), Math.round(B.t - B.S.T0)]) } // __bot：只有測試機器人在場時記錄（tools/raid-bot.js）
        } })
    }
    const nameOf = (s) => (s === B.me ? '你' : (B.mem[s] && B.mem[s].n) || '隊友')
    function applyEv(v) {
        const G = E.G, p = G.p, k = v[2], S = B.S
        if (k === 'tg') teleDo(v)
        else if (k === 'ph') {
            const ph = v[3]; E.banner(B.D.phName[ph]); G.shake = Math.max(G.shake, ph > 1 ? 16 : 8)
            if (ph > 1) { G.telegraphs.length = 0; G.p.god = Math.max(G.p.god || 0, 1); if (!G.p.dead && B.revAt !== v[1]) heal(0.25) } // 階段轉換：清掉地上的攻擊預告、喘口氣回復 25% 生命（同一刻被扶起的人只回到 30%，不再疊加）
            E.tone(70, 1.4, 'sawtooth', 0.13, -28); E.tone(140, 0.9, 'square', 0.05, -60, 0.1); E.sfx('monster-landing', 1, 0)
            if (ph === 1) cdGo('') // 開戰：數字收掉，交給「第一階段」橫幅與音效
            else B.chgT = 0
            if (ph > 1) { tip(`${ph === 2 ? '第一' : '第二'}階段突破！型態轉換中，暫時打不動`, 3.5); for (let i = 0; i < 3; i++) G.pending.push({ t: 0.18 * i, fn: () => { if (B) G.fx.push({ type: 'quake', x: B.S.x, y: B.S.y, R: 170 + i * 90, t: 0, life: 0.55 }) } }); E.sprFx('shock', S.x, S.y - 40, 0.6, { s: 1.6 + ph * 0.5 }); E.tone(52, 1.8, 'sawtooth', 0.1, 20, 0.3) }
            { const X = B.D.txt, my = B, txt = X ? X['ph' + ph] : ph === 1 ? '戰鬥開始！看地上的記號，和隊友配合' : ph === 2 ? '哥布林王巨獸化——小心鎖鏈與落石！' : '滅世巨王現身——戰場開始燃燒，站上符文石打斷咆哮！'; G.pending.push({ t: 2.4, fn: () => { if (B === my && !B.S.m && !B.S.sf) tip(txt, 4) } }) }
        }
        else if (k === 'go') { cdGo('迎戰！'); E.sprFx('shock', S.x, S.y - 40, 0.7, { s: 2.2 + v[3] * 0.4 }); G.shake = Math.max(G.shake, 16); E.sfx('monster-landing', 1, 0); E.tone(58, 1.2, 'sawtooth', 0.13, -20); E.tone(196, 0.5, 'sawtooth', 0.08, 30); E.tone(392, 0.25, 'triangle', 0.07, 0, 0.1); tip(B.D.txt ? B.D.txt['ph' + v[3]] : v[3] === 2 ? '巨獸化完成——小心鎖鏈與落石！' : '滅世巨王現身——戰場開始燃燒，站上符文石打斷咆哮！', 4) }
        else if (k === 'm') {
            const mk = v[3], s = v[4]
            E.tone(880, 0.12, 'square', 0.06); E.tone(1175, 0.2, 'square', 0.06, 0, 0.12)
            if (mk === 'stk') tip(`集合分攤！全隊站進${s === B.me ? '你腳下' : '「' + nameOf(s) + '」身上'}的藍圈`, 4.5)
            else if (mk === 'chain') tip(s === B.me ? '你被鎖鏈束縛了！等隊友靠近解開' : `「${nameOf(s)}」被鎖鏈束縛！靠近替他解開`, 5)
            else if (mk === 'spread') tip('分散！和隊友拉開距離（紫圈不要重疊）', 4.2)
            else if (mk === 'rune') tip('王之咆哮！每人各站一塊符文石，同時站滿才能打斷', 6)
            else if (B.D.kit) LK.mtip(mk)
        }
        else if (k === 'stk') {
            const x = v[3], y = v[4], Rr = v[5], ins = v[6] || [], pct = v[7], ok = v[8]
            G.fx.push({ type: 'quake', x, y, R: Rr * 1.3, t: 0, life: 0.5 }); E.sprFx('shock', x, y - 20, 0.5, { s: 2 }); E.sfx('monster-landing', 1, 0); G.shake = Math.max(G.shake, 15)
            if (ins.indexOf(B.me) >= 0) trueHit(pct); else if (!ok) trueHit(0.3) // 沒進圈的人：分攤失敗時也會被震波波及
            tip(ok ? '分攤成功！王的武器卡在地上——全力輸出！' : '分攤的人不夠——王更加狂暴了', 3)
        }
        else if (k === 'chx') {
            const s = v[3], ok = v[4], o = pos(s)
            if (ok) { E.sprFx('shock', o.x, o.y - 24, 0.4, { s: 1 }); E.tone(1300, 0.15, 'triangle', 0.07, 500) }
            if (s === B.me) { B.bound = false; if (!ok) trueHit(0.45) }
            tip(ok ? '鎖鏈解開了！' : '鎖鏈沒有解開——王更加狂暴了', 2.5)
        }
        else if (k === 'spx') {
            const Rr = v[3]; let n = 0
            for (const s of B.slots) { const o = pos(s); if (!o.on || o.down) continue; G.fx.push({ type: 'quake', x: o.x, y: o.y, R: Rr, t: 0, life: 0.35 }); if (s !== B.me && !p.dead && ed(o.x, o.y, p.x, p.y) < Rr) n++ }
            E.sfx('monster-landing', 0.6, 0); if (!p.dead && n) trueHit(0.1 + 0.3 * n) // 正確分散（紫圈裡沒有隊友）：不受傷；和 n 位隊友重疊：10%＋每人 30%
        }
        else if (k === 'rnx') {
            if (v[3]) { E.sprFx('holy', S.x, S.y, 0.9, { s: 1.4 }); E.tone(660, 0.2, 'triangle', 0.09); E.tone(990, 0.4, 'triangle', 0.09, 0, 0.15); tip('咆哮被打斷！王陷入虛弱——全力輸出！', 4) }
            else { G.fx.push({ type: 'quake', x: 0, y: 0, R: B.D.R, t: 0, life: 0.7 }); E.sfx('monster-landing', 1, 0); G.shake = Math.max(G.shake, 18); trueHit(0.55); tip('王之咆哮震撼全場——王更加狂暴了', 3) }
        }
        else if (k === 'good') { heal(0.12); E.tone(784, 0.12, 'triangle', 0.07); E.tone(1047, 0.25, 'triangle', 0.07, 0, 0.1) }
        else if (k === 'rev') {
            const s = v[3], o = pos(s); E.sprFx('holy', o.x, o.y, 0.8, { s: 0.8 })
            if (s === B.me) B.revAt = v[1]
            if (s === B.me && p.dead) { p.dead = 0; p.hp = Math.max(1, Math.round(p.maxHp * B.D.revive)); p.god = 2.5; p.inv = 0; E.tone(523, 0.15, 'triangle', 0.09); E.tone(784, 0.3, 'triangle', 0.09, 0, 0.12); tip('你被救起來了！', 2) }
        }
        else if (k === 'dn') { // 全隊倒地額度
            const left = Math.max(0, B.D.deaths - v[4]), s = v[3]
            if (left > 0) tip(`${s === B.me ? '你' : '「' + nameOf(s) + '」'}倒下了——全隊倒地額度剩 ${left} 次`, 2.6)
            if (left <= 2 && left > 0) { E.tone(220, 0.18, 'square', 0.07); E.tone(165, 0.3, 'square', 0.07, 0, 0.18) }
            const el = $('#raidDn'); if (el) { el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit') }
        }
        else if (k === 'ot') { // 最終狂暴
            E.banner('⚠ 最終狂暴 ⚠'); G.shake = Math.max(G.shake, 22); G.telegraphs.length = 0
            E.sfx('monster-landing', 1, 0); E.tone(55, 2.6, 'sawtooth', 0.16, -18); E.tone(82, 2.2, 'square', 0.06, -30, 0.15); E.tone(41, 3, 'sawtooth', 0.12, 8, 0.5)
            E.sprFx('shock', S.x, S.y - 40, 0.8, { s: 3.4 })
            rage(1); tip((B.D.txt && B.D.txt.ot) || '時限已到——哥布林王進入最終狂暴！無法再擊殺', 5)
        }
        else if (k === 'okw') { // 全場紅色預警：warn 秒後秒殺
            B.okEnd = v[1] + v[3]; B.okBeat = 0
            E.tgAdd(0, 0, B.D.R + 70, Math.max(0.1, B.okEnd - B.t), 0, null)
            E.tone(98, 0.5, 'sawtooth', 0.12, 40); rage(2)
        }
        else if (k === 'okl') { // 秒殺
            B.okEnd = 0; rage(3); G.shake = Math.max(G.shake, 34)
            G.fx.push({ type: 'quake', x: 0, y: 0, R: B.D.R + 40, t: 0, life: 0.9 }); E.sprFx('shock', S.x, S.y - 30, 0.9, { s: 4 })
            E.sfx('monster-landing', 1, 0); E.tone(36, 1.4, 'sawtooth', 0.2, -10); E.tone(70, 0.8, 'square', 0.1, -40)
            trueKill()
        }
        else if (k === 'adx') G.corpses.push({ k: 2, spr: v[6] ? 'warrior' : 'goblin', dir: 0, x: v[4], y: v[5], t: 0, scale: 1, L: 0.9 })
        else if (B.D.kit) LK.ev(v)
    }
    // ── 戰場成長：只在安全時間選卡——開場一批、進入第二／第三階段各一批（D.picks）。戰鬥中不再跳出技能卡。
    //    安全時間結束時還沒選的，自動選品質最高的；中途重新進場的人直接補齊（自動選）。
    const safeNow = (S) => !!S && !S.res && (S.ph === 0 || !!S.sf)
    const paused = (S) => (S ? Math.min(B.D.pzCap, (S.pz || 0) + (S.res ? 0 : S.sf ? Math.max(0, S.t - S.s0) : S.ph === 0 ? Math.max(0, S.t - (S.z0 || 0)) : 0)) : 0) // 不算進時限的秒數：開場選卡從頭算起（中途全隊重開時從重開那一刻算）
    const fightT = () => (B.S && B.S.res ? B.S.te || B.t : B.t) - paused(B.S) // 算進時限的經過時間
    function grant(n) { const G = E.G; if (n <= 0) return; G.p.lvl += n; if (!G.sgMax) { if (!G.lvlQueue && !B.cards) { B.lvTot = 0; B.lvDone = 0 } G.lvlQueue += n; B.lvTot += n } }
    const bestOf = (list) => { let b = 0, bv = -1; list.forEach((ch, i) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = i } }); return b }
    const bonusHp = () => { const p = E.G.p; p.maxHp += 3; p.hp = Math.min(p.maxHp, p.hp + 3) } // 團本的選卡張數比單人副本少：每張多 3 點最大生命
    function autoAll() { // 把還沒選的全部自動選完（不跳視窗）
        const G = E.G
        if (B.cards) { const ch = B.cards[bestOf(B.cards)]; B.cards = null; E.show('#raidCards', false); if (E.cardApply(ch)) bonusHp() }
        for (let i = 0; i < 60 && G.lvlQueue > 0 && !G.sgMax; i++) { const list = E.rollChoices(); if (!list.length) { G.sgMax = 1; break } G.lvlQueue--; if (E.cardApply(list[bestOf(list)])) bonusHp() }
        if (G.sgMax) G.lvlQueue = 0
    }
    function lvTick(dt) {
        const G = E.G, S = B.S, D = B.D; if (!S) return
        const safe = safeNow(S)
        if (!B.lvInit && S.pl[B.me] && S.pl[B.me].dn && S.ph > 0 && !S.res) { const p = G.p; p.hp = 0; p.dead = 0.0001 } // 倒地時重新進場：仍然是倒地狀態（等隊友救援或自動起身），不能靠重新整理站起來
        if (!B.lvInit) { B.lvInit = true; B.lvPh = Math.max(1, S.ph); let n = D.picks[0]; for (let i = 2; i <= S.ph; i++) n += D.picks[i]; grant(n) } // 中途重新進場：補回已經過的階段
        else if (S.ph > B.lvPh) { for (let i = B.lvPh + 1; i <= S.ph; i++) grant(D.picks[i] || 0); B.lvPh = S.ph }
        if (!safe || B.shown) { if (B.cards || G.lvlQueue > 0) autoAll() }
        else if (S.sf && S.t - S.s0 < 1.8 && !B.cards) { } // 階段突破的演出先看得到，再跳出選卡
        else if (!B.cards && G.lvlQueue > 0 && !G.sgMax) {
            const list = E.rollChoices()
            if (!list.length) { G.lvlQueue = 0; G.sgMax = 1 }
            else {
                G.lvlQueue--; B.cards = list; B.cardT = 0
                const row = $('#raidCardRow'); row.innerHTML = ''
                list.forEach((ch, i) => { const el = E.cardEl(ch, i); el.onclick = () => key(i); row.appendChild(el) })
                $('#raidCardTtl').textContent = S.ph === 0 ? '備戰・選擇強化' : S.ph === 2 ? '第二階段・選擇強化' : '第三階段・選擇強化'
                E.show('#raidCards', true); cardLayout(); E.tone(659, 0.08, 'triangle', 0.05); E.tone(988, 0.12, 'triangle', 0.05, 0, 0.07)
            }
        }
        B.pick = safe && !!(B.cards || (G.lvlQueue > 0 && !G.sgMax))
        if (safe) G.p.god = Math.max(G.p.god || 0, 0.6) // 安全時間：不會受傷
        if (B.cards) {
            B.cardT += dt
            const left = Math.max(0, (S.ph === 0 ? S.T0 : S.sf) - S.t), all = S.ph === 0 ? D.safeOpen + 8 : D.safeMax
            $('#raidCardBar').firstChild.style.width = clamp(left / all * 100, 0, 100) + '%'
            const sub = `第 ${Math.min(B.lvTot, B.lvDone + 1)} / ${B.lvTot} 張　・　剩 ${Math.ceil(left)} 秒`, se = $('#raidCardSub'); if (se.textContent !== sub) se.textContent = sub
        }
        if (B.norw && !B.norwTip && !B.pick && !B.cards && !S.res) { B.norwTip = 1; tip(NORW, 6) }
        if (safe && !B.pick && S.ph > 1 && !B.waitTip) { B.waitTip = S.ph; tip('強化完成——等待隊友，戰鬥即將繼續', 3) } else if (!safe) B.waitTip = 0
    }
    function cardLayout() { const el = $('#raidCards'); el.style.zoom = ''; el.style.bottom = '' }
    function key(i) {
        if (!B || !B.cards || !B.cards[i] || B.cardT < 0.3) return
        const ch = B.cards[i]; B.cards = null; B.lvDone++; E.show('#raidCards', false)
        if (E.cardApply(ch)) { bonusHp(); E.tone(880, 0.12, 'sine', 0.07, 400); if (ch.q >= 3) E.tone(1320, 0.3, 'triangle', 0.06, 0, 0.08) }
    }
    // ── 結束與結算
    const sleep = (ms) => new Promise((f) => setTimeout(f, ms))
    function actives(S) { // 有實際參與的隊員：有在走位，而且輸出達到平均的兩成，或合作機制完成數達到隊上最高者的一半
        let tot = 0, n = 0, mpx = 0; for (const s of B.slots) { const q = S.pl[s]; if (q) { tot += q.dd; n++; mpx = Math.max(mpx, q.mp) } }
        const avg = tot / Math.max(1, n)
        return B.slots.filter((s) => { const q = S.pl[s]; return q && (q.mv || 0) >= 400 && ((q.dd > 0 && q.dd >= 0.2 * avg) || (q.mp >= 3 && q.mp >= 0.5 * mpx)) })
    }

    // ── 演出（各用戶端自己播放，不同步、不影響戰鬥與結算）
    // 不自動攻擊的時候：開場集結與選卡、階段轉換（含倒數）、戰鬥結束後
    const hold = () => { const S = B && B.S; return !!S && (S.ph === 0 || !!S.sf || !!S.res) }
    function clearAtk() { // 進入安全時間：收掉殘留的攻擊動作、投射物、持續傷害區域與隊友的技能特效
        const G = E.G; G.p.atkT = 0; G.shots.length = 0
        for (let i = G.fx.length - 1; i >= 0; i--) { const f = G.fx[i]; if (f.dmg != null || f.mir || f.type === 'fire' || f.type === 'cloud' || f.type === 'hole') G.fx.splice(i, 1) }
    }
    function cdSet(t, k) { const el = $('#raidCd'); if (!el) return; if (B) { B.cdK = t } el.textContent = t; el.className = t ? (k || '') : ''; if (t) { void el.offsetWidth; el.classList.add('pop') } }
    function cdGo(t) { cdSet(t, t ? 'go' : ''); E.tone(523, 0.12, 'square', 0.07); E.tone(784, 0.35, 'triangle', 0.09, 0, 0.08); const my = B; E.G.pending.push({ t: 1.1, fn: () => { if (B === my && B.cdK === t) cdSet('') } }) }
    function holdTick(dt) {
        const S = B.S, G = E.G; if (!S) return
        const h = hold(); B.held = h
        if (h) clearAtk() // 每一格都清：隊友晚到的攻擊封包、多段連射的後續彈也不會在安全時間出現
        // 3、2、1 倒數：開場（集結時間最後 3 秒）與階段轉換（全員選完後）
        const left = S.res ? 0 : S.ph === 0 ? S.T0 - S.t : S.sf && S.gc ? S.gc - S.t : 0, n = left > 0 && left <= GC + 0.05 ? Math.ceil(left) : 0
        if (n !== B.cdN) { B.cdN = n; if (n) { if (n === GC && B.tipT > 0 && B.tip.indexOf('強化完成') === 0) { B.tipT = 0; $('#raidTip').textContent = '' } cdSet(String(n), 'num'); E.tone(n === 1 ? 660 : 440, 0.14, 'square', 0.07); E.tone(n === 1 ? 330 : 220, 0.2, 'sine', 0.06) } }
        // 階段轉換：王蓄力、地面震動、低沉的轟鳴
        if (S.sf && !S.res) {
            B.chgT += dt; const k = S.gc ? 1.6 : 1
            if ((B.chgT % 0.55) < dt) { G.shake = Math.max(G.shake, 3 * k); G.fx.push({ type: 'puff', x: S.x + rnd(-70, 70), y: S.y + rnd(-14, 20), t: 0, life: 0.6, c: '#8a7458' }) }
            if ((B.chgT % 1.3) < dt) E.tone(46, 0.7, 'sawtooth', 0.05 * k, 12)
        }
        if (S.res === 'win') dieTick(dt)
    }
    // 王的死亡：身體震動、連續小爆炸、火花與煙霧，逐漸淡出（DIE 秒）；戰利品從王身上依序噴出，全部落地後才能撿
    const DIE = 4.6
    function dieTick(dt) {
        const G = E.G, d = B.die
        if (d) {
            d.t += dt; d.at = (d.at || 0) + dt
            const sc = d.scale, bx = () => d.x + rnd(-38, 38) * sc, by = () => d.y - rnd(20, 130) * sc
            if (d.t < 3 && d.at >= 0.17) { d.at = 0; E.sprFx('explosion', bx(), by(), 0.45, { s: rnd(0.45, 0.85) }); G.fx.push({ type: 'puff', x: bx(), y: by(), t: 0, life: 0.22, c: '#ffd27a' }); E.tone(rnd(90, 150), 0.12, 'sawtooth', 0.05, -40) }
            if (d.t > 2.2 && d.at >= 0.12) { d.at = 0; G.fx.push({ type: 'puff', x: d.x + rnd(-50, 50) * sc, y: d.y - rnd(0, 90) * sc, t: 0, life: 0.9, c: '#3c3430' }) }
            if (!d.boom && d.t >= 3) { d.boom = 1; E.sprFx('shock', d.x, d.y - 50 * sc, 0.8, { s: 2.6 }); E.sprFx('explosion', d.x, d.y - 60 * sc, 0.6, { s: 1.8 }); G.shake = Math.max(G.shake, 16); E.sfx('monster-death', 1, 0); E.tone(48, 1, 'sawtooth', 0.12, -20) }
        }
        const sp = B.spew; if (!sp || B.spewDone) return
        if (d && d.t < 0.9) return // 先讓大家看王倒下，再開始噴寶
        sp.next -= dt
        if (sp.i < sp.q.length && sp.next <= 0) {
            const o = sp.q[sp.i], to = sp.spots[sp.i]; sp.i++
            sp.fly.push({ k: 7, fl: 1, it: o, x0: sp.x, y0: sp.y, x1: to[0], y1: to[1], x: sp.x, y: sp.y, z: 0, t: 0, dur: 0.62, h: 110 + rnd(0, 40) })
            E.tone(300 + (o.q || 0) * 60, 0.16, 'triangle', 0.05, 500)
            const nx = sp.q[sp.i]; sp.next = !nx ? 0 : sp.i === sp.q.length - 1 && (nx.q | 0) >= 3 ? 0.75 : 0.3 // 最後一件是紫色以上：多停一下
        }
        for (let i = sp.fly.length - 1; i >= 0; i--) {
            const f = sp.fly[i]; f.t += dt; const k = Math.min(1, f.t / f.dur)
            f.x = f.x0 + (f.x1 - f.x0) * k; f.y = f.y0 + (f.y1 - f.y0) * k; f.z = 4 * f.h * k * (1 - k)
            if (k >= 1) {
                sp.fly.splice(i, 1); const o = f.it
                E.dropAdd({ type: 'gear', k: o.k, n: o.n, x: f.x1, y: f.y1, t: 0, hold: 1 })
                G.fx.push({ type: 'puff', x: f.x1, y: f.y1, t: 0, life: 0.3, c: '#d8c8a0' })
                E.tone(700 + (o.q || 0) * 140, 0.1, 'triangle', 0.06); if ((o.q | 0) >= 4) E.rareSfx(o.q | 0)
            }
        }
        if (sp.i >= sp.q.length && !sp.fly.length) { // 全部落地：開放拾取
            B.spewDone = true; B.lootT = 0
            for (const it of G.items) if (it.hold) { delete it.hold; it.rest = 1.6 } // 落地後先在原位停一下（看得到落點與品質光柱），之後才會被吸過來
            tip('戰利品掉落了！不撿也不會遺失', 6)
        }
    }
    // 戰利品的落點：排在王的前方（畫面下方）的弧上，不會被倒下的王擋住；半徑跟著王的體型，彼此不重疊、不超出戰場。
    // 最後噴出的（最稀有的）落在正前方。團本 1.20：原本繞王一圈、半徑 105～135，比裝備的吸取範圍（吸力 ×1.8 ≈ 180）還小——
    // 站在王旁邊的人一落地就被吸走，看起來像「掉在自己腳下／位置錯了」；後半圈又被倒下的王蓋住。
    function spots(n, x, y, sc) {
        const out = [], A0 = -0.14 * Math.PI, A1 = 1.14 * Math.PI, base = 92 + 34 * (sc || 1), arc = []
        for (let i = 0, row = 0; i < n; row++) {
            const R = base + row * 58, cap = Math.max(3, Math.floor(((A1 - A0) * R * 0.8) / 54)), m = Math.min(cap, n - i), off = rnd(-0.5, 0.5) / m
            for (let j = 0; j < m; j++, i++) arc.push([A0 + (A1 - A0) * ((j + 0.5) / m + off * (row ? 1 : 0.6)), R + rnd(-8, 8)])
        }
        arc.sort((a, b) => Math.abs(b[0] - Math.PI / 2) - Math.abs(a[0] - Math.PI / 2)) // 依序噴出：先兩側、後正前方
        for (const [a, r] of arc) {
            let p = inArena(x + Math.cos(a) * r, y + 16 + Math.sin(a) * r * 0.62, 40)
            for (let j = 0; j < 8 && out.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 46); j++) p = inArena(p[0] + Math.cos(a) * 30, p[1] + Math.sin(a) * 20, 40)
            out.push(p)
        }
        return out
    }
    function dieDraw(o) {
        const c = E.ctx, t = o.t, a = t < 3.2 ? 1 : Math.max(0, 1 - (t - 3.2) / (DIE - 3.2)); if (a <= 0) return
        const sh = t < 3 ? 5 * (1 - t / 4) : 0, x = o.x + rnd(-sh, sh), y = o.y + rnd(-sh * 0.4, sh * 0.4)
        let act = 'hurt', fr = Math.floor(t * 9) % 2
        const ds = o.spr || 'king'
        if (t >= 2.6) { act = 'death'; const nd = E.nfOf(ds, 'death'); fr = Math.min(nd - 1, Math.floor((t - 2.6) / 1.4 * nd)) }
        c.fillStyle = `rgba(0,0,0,${0.34 * a})`; c.beginPath(); c.ellipse(o.x, o.y, 34 * o.scale * 1.5, 34 * o.scale * 0.62, 0, 0, TAU); c.fill()
        c.globalAlpha = a; E.drawSpr(ds, act, o.dir, fr, x, y, o.scale)
        if (t < 3) { c.globalCompositeOperation = 'lighter'; c.globalAlpha = (0.25 + 0.2 * Math.sin(t * 22)) * (1 - t / 3); c.fillStyle = '#ffb060'; c.beginPath(); c.ellipse(o.x, o.y - 70 * o.scale, 50 * o.scale, 70 * o.scale, 0, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over' }
        c.globalAlpha = 1
    }
    function flyDraw(o) { // 飛行中的戰利品：圖示＋品質色光暈，地上有影子
        const c = E.ctx, I = E.ITEMS[o.it.k] || {}, q = I.q | 0, col = E.RARITY[q][1], gy = o.y - 14 - o.z
        c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(o.x, o.y + 2, 10, 4, 0, 0, TAU); c.fill()
        c.globalCompositeOperation = 'lighter'; c.globalAlpha = 0.5; c.fillStyle = col; c.beginPath(); c.arc(o.x, gy, 14 + q * 2, 0, TAU); c.fill(); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
        const tfc = E.img('tfc'), loot = E.img('loot'); c.imageSmoothingEnabled = false
        if (tfc && I.ti != null) c.drawImage(tfc, (I.ti % 7) * 32, Math.floor(I.ti / 7) * 32, 32, 32, o.x - 17, gy - 17, 34, 34)
        else if (loot && I.li != null) c.drawImage(loot, (I.li % 10) * 32, Math.floor(I.li / 10) * 32, 32, 32, o.x - 17, gy - 17, 34, 34)
        else { c.fillStyle = col; c.beginPath(); c.arc(o.x, gy, 8, 0, TAU); c.fill() }
        c.imageSmoothingEnabled = true
    }
    function endTick(dt) {
        const S = B.S, G = E.G; if (!S || !S.res) return
        if (!B.ended) {
            B.ended = true; B.res = S.res; B.endT = 0; B.bound = false; G.p.god = 9999; G.telegraphs.length = 0; B.okEnd = 0; rage(S.res === 'win' || !S.ot ? 0 : 1)
            if (S.res === 'win') {
                const e = B.boss0 // 王倒下的位置＝主控端的王位置（每個人畫面上的王是內插的，會差幾十像素；屍體與掉寶都以這裡為準，全隊一致）
                const ex = S.x, ey = S.y; B.die = { k: 7, die: 1, x: ex, y: ey, dir: e ? e.dir : 0, scale: e ? e.scale : S.sc || 1, t: 0, spr: B.D.kit ? LK.spr(S) : 'king' }; B.bx0 = ex; B.by0 = ey; if (e) e.hp = 0
                G.boss = null; B.boss0 = null; $('#bossbar').classList.add('hidden')
                G.shake = 18; tip('討伐成功！', 5); E.tone(70, 0.9, 'sawtooth', 0.12, -30)
                E.tone(523, 0.2, 'triangle', 0.12); E.tone(659, 0.2, 'triangle', 0.12, 0, 0.18); E.tone(784, 0.2, 'triangle', 0.12, 0, 0.36); E.tone(1047, 0.6, 'triangle', 0.12, 0, 0.54)
                if (G.p.dead) { G.p.dead = 0; G.p.hp = Math.max(1, Math.round(G.p.maxHp * B.D.revive)) }
            } else { tip(S.why === 'time' ? (S.ot ? '最終狂暴——討伐失敗' : '時限已到——討伐失敗') : S.why === 'dead' ? '全隊倒地額度用完——討伐失敗' : '全員倒下——討伐失敗', 6); E.tone(196, 0.5, 'sawtooth', 0.09, -60); E.tone(131, 0.9, 'sawtooth', 0.09, -40, 0.35) }
        }
        B.endT += dt
        if (!B.sent && B.endT > (S.res === 'win' ? 1 : 1.6)) { B.sent = true; settle() } // 勝利：早一點送出結算，戰利品才能在王倒下的演出中噴出
        if (B.result && !B.shown) {
            if (B.spewDone) B.lootT += dt // 噴寶演出結束後才開始計時：留時間看、走過去撿
            const left = G.items.some((it) => it.type === 'gear')
            if (!B.result.win || !B.drops || (B.spewDone && (!B.die || B.die.t >= DIE + 0.6) && (B.lootT > 14 || (!left && B.lootT > 3)))) showResult()
        }
    }
    async function settle() {
        const my = B, S = B.S, act = actives(S)
        // 結算紀錄：這個用戶端看到的戰鬥統計（伺服器只存下來給 GM 分析，不影響判定與獎勵）
        const pl = {}; for (const s of B.slots) { const q = S.pl[s]; if (q) pl[s] = [Math.round(q.dd || 0), Math.round((q.mp || 0) * 2) / 2, q.dz || 0, Math.round(q.mv || 0)] }
        const mcf = (a) => [1, 2, 3].map((i) => (a && a[i]) || 0)
        act.push({ v: 1, me: B.me, h: S.h, ep: S.ep, n: B.n0, ph: S.ph, hp: Math.max(0, Math.round(S.hp)), mx: S.mx, en: S.en, why: S.why || '', mc: mcf(S.mc), mf: mcf(S.mf), d: Math.round(B.dc || 0), lv: E.G.p.lvl, pl,
            pz: Math.round(S.pz || 0), ft: Math.round(Math.max(0, (S.te || B.t) - (S.pz || 0))), dn: S.dn || 0, ot: S.ot ? 1 : 0 }) // pz＝安全時間（選卡、變身）合計秒數、ft＝扣掉安全時間與集結的實際戰鬥秒數；p_t 仍是含安全時間的經過秒數，和伺服器的時間一致
        let r = null
        for (let i = 0; i < 45 && B === my; i++) {
            r = await E.endRpc({ p_room: my.id, p_res: my.res, p_t: Math.round(S.te || my.t), p_act: act })
            if (B !== my) return
            if (r && r.ok && !r.wait) break
            if (r && !r.ok && ['early', 'stale', 'net', 'offline'].indexOf(r.reason) < 0) { r = { win: false, err: r.reason }; break }
            if (i === 3) tip('正在和隊友確認戰果…', 30)
            await sleep(r && r.wait ? 1500 : 2000); r = null
        }
        if (B !== my) return
        my.result = r || { win: false, err: 'net' }; my.lootT = 0
        const it = (my.result.win && my.result.items) || [], q = []
        const bag = (my.result.win && Array.isArray(my.result.bag) && my.result.bag) || [] // 通關道具：金幣袋等（撿起來只是演出——伺服器結算時已經給了）
        for (const [k, n] of bag) if (E.ITEMS[k]) q.push({ k, n: n | 0, q: E.ITEMS[k].q | 0, g: 0 })
        for (const k of it) if (E.ITEMS[k]) q.push({ k, q: E.ITEMS[k].q | 0, g: 1 })
        q.sort((a, b) => a.q - b.q || a.g - b.g) // 低品質先噴、稀有裝備最後
        my.drops = q.length
        if (q.length && !my.spew) { const d = my.die, x = d ? d.x : my.bx0 || 0, y = d ? d.y : my.by0 || 0; my.spew = { q, spots: spots(q.length, x, y, d ? d.scale : 1), i: 0, next: 0, fly: [], x, y: y - 50 * (d ? d.scale : 1) } }
        if (my.result.bc) E.bcSend(my.result.bc)
        if (my.result.week && R.st) R.st.week = my.result.week
    }
    function showResult() {
        const G = E.G, r = B.result, S = B.S, D = B.D; B.shown = true
        E.show('#raidCards', false); E.show('#raidMenu', false); B.cards = null
        let tot = 0; for (const s of B.slots) tot += (S.pl[s] && S.pl[s].dd) || 0
        const rows = B.slots.map((s) => { const q = S.pl[s] || { dd: 0, mp: 0 }, nm = (B.mem[s] || {}).n || ''; return `<div class="rrow${s === B.me ? ' me' : ''}"><span>${esc(nm || '隊友')}${s === B.me ? '（你）' : ''}</span>${s !== B.me && nm && E.frBtn ? E.frBtn(nm) : ''}<b>輸出 ${tot > 0 ? Math.round(q.dd / tot * 100) : 0}%・合作 ${Math.floor(q.mp)} 次</b></div>` }).join('')
        $('#overTitle').textContent = r.win ? (r.norw ? '挑戰成功！' : '討伐成功！') : '討伐失敗'
        $('#overStats').innerHTML = `<div><span>團隊討伐</span><b>${D.name}・${D.title}</b></div><div><span>戰鬥時間</span><b>${E.fmtTime(Math.max(0, (S.te || B.t) - (S.pz || 0)))}</b></div><div><span>到達階段</span><b>${D.phName[S.ph] || ''}</b></div>${rows}`
        let h = ''
        if (r.err) h += `<div class="hint">${esc(r.err === 'net' ? '連不上伺服器，沒有取得結算結果。如果隊伍已經討伐成功，回到城鎮後會自動補領。' : r.err === 'ops' ? '討伐團暫停中：這一場的戰果已保留，恢復後回到城鎮會自動發放。' : WHY[r.err] || '這一場沒有結算。')}</div>`
        else if (!r.win) h += '<div class="hint">' + (S.res === 'win' ? '隊友回報的戰果不一致，伺服器判定這一場沒有通過。' : S.why === 'time' ? (D.txt && D.txt.lose) || '沒有在時限內擊敗哥布林王，王進入最終狂暴。' : S.why === 'dead' ? `全隊的倒地額度（${D.deaths} 次）用完了。` : '全隊都倒下了。') + '失敗不會扣本週的討伐次數，整備好再來一次。</div>'
        else if (r.norw) h += '<div class="hint rnorwr">本次為無獎勵挑戰。</div>'
        else if (r.afk) h += '<div class="hint">隊友回報你這一場沒有實際參與戰鬥：沒有獎勵，也沒有扣本週次數。</div>'
        else if (r.quota) h += '<div class="hint">本週的討伐次數已經用完：這一場沒有獎勵。</div>'
        else if (r.nodia) h += '<div class="hint">鑽石不夠支付這一場追加討伐：沒有獎勵，也沒有扣次數。</div>'
        else {
            const it = (r.items || []).filter((k) => E.ITEMS[k]).map((k) => [k, 1]).concat((Array.isArray(r.bag) ? r.bag : []).filter((x) => E.ITEMS[x[0]]))
            h += '<div class="rloot">' + (it.length ? '戰利品：' + it.map(([k, n]) => { const I = E.ITEMS[k]; return `<b style="color:${E.RARITY[I.q || 0][1]}">${esc(I.name)}${n > 1 ? ' ×' + n : ''}</b>` }).join('、') : '這一次沒有掉落。') + '</div>'
            if (r.mail) h += '<div class="hint">背包放不下：裝備已經寄到信箱（48 小時內領取）。</div>'
            if (+r.cost > 0) h += `<div class="hint">追加討伐：消耗 ◆ ${r.cost} ${r.cur === 'tdia' ? '測試鑽石' : '鑽石'}</div>`
            if (r.test) h += '<div class="hint">🧪 Beta 測試：這裡的掉落只作展示，不會放進背包。</div>'
            else if (it.length) h += '<div class="hint">戰利品已經放進背包（放不下的寄到信箱）。</div>'
        }
        if (r.week) h += `<div class="hint">本週討伐：${r.week.fu + r.week.pu} / ${r.week.free + r.week.extra} 次${r.week.cost == null ? '（已達上限）' : +r.week.cost > 0 ? `，下一次需要 ◆ ${r.week.cost}` : `，還有 ${r.week.free - r.week.fu} 次免費`}</div>`
        $('#overLoot').innerHTML = h
        E.show('#btnEndless', false); E.show('#pause', false)
        $('#over').classList.add('raid')
        E.state = 'over'; G.over = true; E.joyStop(); E.show('#over', true); E.playBgm('menu'); if (E.overAuto) E.overAuto(20) // 結算畫面只有「返回城鎮」：自動倒數回城（碰一下畫面就停，方便加戰友、慢慢看）
    }
    function menu(open) { const m = $('#raidMenu'); if (!m || !B || B.shown) return; E.show('#raidMenu', !!open || m.classList.contains('hidden')) } // open：只打開不關（進背景時）
    function leaveFight() {
        if (!B) return
        if (!B.result) E.rpc('raid_set', { p_op: 'leave', p_slot: null }).catch(() => { })
        if (R.st) R.st.room = null
        stop(); E.enterTown(true)
    }
    // 回城後發現上一場已經結束、自己還沒領（結算時斷線）：補領一次
    function claim(rm) {
        if (R.claiming === rm.id) return; R.claiming = rm.id
        E.endRpc({ p_room: rm.id, p_res: rm.result === 'win' ? 'win' : 'fail', p_t: 0, p_act: [rm.me | 0] }).then((r) => {
            if (r && r.ok && r.win && !r.afk && !r.quota && !r.nodia && !r.norw) { const it = (r.items || []).filter((k) => E.ITEMS[k]).map((k) => E.ITEMS[k].name).concat((Array.isArray(r.bag) ? r.bag : []).filter((x) => E.ITEMS[x[0]]).map(([k, n]) => E.ITEMS[k].name + (n > 1 ? ' ×' + n : ''))); E.chatLine('sys', '', `☠ 上一場團隊討伐成功：${it.length ? '獲得 ' + it.join('、') + (r.test ? '（Beta 測試，只作展示）' : '') : '這一次沒有掉落'}。`) }
            R.pollT = 99
            if (r && r.reason === 'ops') setTimeout(() => { if (R.claiming === rm.id) R.claiming = '' }, 60000) // P0-17：團本停止中，獎勵保留在伺服器；之後再試
        })
    }
    const watch0 = watch
    watch = function () { const rm = room(); if (rm && rm.state === 'done' && !B) { claim(rm); R.st.room = null; return } watch0() }

    // ───────────────────────── 繪製 ─────────────────────────
    function ell(c, x, y, r) { c.beginPath(); c.ellipse(x, y, r, r * 0.7, 0, 0, TAU) }
    function ground(L, T, vw, vh) {
        if (!B) return
        const c = E.ctx, D = B.D, S = B.S, G = E.G, t = G.t, p = G.p
        c.save()
        c.beginPath(); c.rect(L - 30, T - 30, vw + 60, vh + 60); c.ellipse(0, 0, D.R + 34, (D.R + 34) * 0.7, 0, 0, TAU, true); c.fillStyle = D.kit ? 'rgba(3,5,9,0.9)' : 'rgba(9,6,4,0.84)'; c.fill('evenodd')
        if (D.kit) B.view = [L, T, vw, vh]
        c.strokeStyle = D.kit ? 'rgba(30,44,52,0.95)' : 'rgba(48,30,16,0.95)'; c.lineWidth = 12; ell(c, 0, 0, D.R + 30); c.stroke()
        if (S) {
            if (S.R < D.R - 1) { // 第三階段：往內燒的火圈
                c.beginPath(); c.ellipse(0, 0, D.R + 30, (D.R + 30) * 0.7, 0, 0, TAU); c.ellipse(0, 0, S.R, S.R * 0.7, 0, 0, TAU, true)
                c.fillStyle = `rgba(255,${(70 + Math.sin(t * 7) * 20) | 0},20,${0.3 + 0.06 * Math.sin(t * 11)})`; c.fill('evenodd')
                c.strokeStyle = 'rgba(255,190,80,0.9)'; c.lineWidth = 4; c.setLineDash([16, 10]); c.lineDashOffset = -t * 50; ell(c, 0, 0, S.R); c.stroke(); c.setLineDash([])
            }
            const m = S.m
            const at = (s) => (s === B.me ? p : B.mates[s])
            if (D.kit) LK.ground(c, S, t)
            if (m && m.k === 'stk') { // 藍圈：集合分攤（跟著被點名的隊員）
                const o = pos(m.s), q = o.on && !o.down ? at(m.s) : m, x = q.x, y = q.y, k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1), pl = 0.5 + 0.5 * Math.sin(t * 10)
                c.fillStyle = `rgba(90,190,255,${0.2 + pl * 0.14})`; ell(c, x, y, m.R); c.fill(); c.strokeStyle = 'rgba(90,190,255,0.95)'; c.lineWidth = 4; c.stroke()
                c.strokeStyle = 'rgba(235,250,255,0.95)'; c.lineWidth = 3; c.beginPath(); c.ellipse(x, y, m.R + 7, (m.R + 7) * 0.7, 0, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - k)); c.stroke()
                for (let i = 0; i < 4; i++) { const a = t * 1.5 + i * TAU / 4, r0 = m.R + 30 - ((t * 40) % 24); c.strokeStyle = 'rgba(160,220,255,0.8)'; c.lineWidth = 3; c.beginPath(); c.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0 * 0.7); c.lineTo(x + Math.cos(a) * (r0 - 14), y + Math.sin(a) * (r0 - 14) * 0.7); c.stroke() }
            } else if (m && m.k === 'chain') { // 束縛：解救範圍與進度
                c.fillStyle = 'rgba(255,210,90,0.13)'; ell(c, m.x, m.y, 82); c.fill(); c.strokeStyle = 'rgba(255,210,90,0.85)'; c.lineWidth = 3; c.setLineDash([10, 8]); c.lineDashOffset = t * 30; c.stroke(); c.setLineDash([])
                c.strokeStyle = '#9be08a'; c.lineWidth = 5; c.beginPath(); c.ellipse(m.x, m.y, 90, 63, 0, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(m.pr, 0, 1)); c.stroke()
            } else if (m && m.k === 'spread') { // 紫圈：分散
                const k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1)
                for (const s of B.slots) { const o = pos(s); if (!o.on || o.down) continue; const q = at(s), x = q.x, y = q.y; c.fillStyle = 'rgba(190,110,255,0.16)'; ell(c, x, y, m.R); c.fill(); c.fillStyle = 'rgba(190,110,255,0.26)'; ell(c, x, y, m.R * k); c.fill(); c.strokeStyle = 'rgba(200,130,255,0.95)'; c.lineWidth = 3; ell(c, x, y, m.R); c.stroke() }
            } else if (m && m.k === 'rune') { // 符文石
                for (const pl of m.pl) {
                    const on = pl[2] > 0, x = pl[0], y = pl[1], col = on ? '130,240,140' : '255,215,110', bob = Math.sin(t * 5) * 6
                    c.fillStyle = `rgba(${col},${on ? 0.34 : 0.16 + 0.08 * Math.sin(t * 6)})`; ell(c, x, y, 54); c.fill(); c.strokeStyle = `rgba(${col},0.95)`; c.lineWidth = 4; c.stroke()
                    c.lineWidth = 2; c.beginPath(); for (let i = 0; i < 6; i++) { const a = t * 0.8 + i * TAU / 6, b = a + TAU / 3; c.moveTo(x + Math.cos(a) * 38, y + Math.sin(a) * 27); c.lineTo(x + Math.cos(b) * 38, y + Math.sin(b) * 27) } c.stroke()
                    if (!on) { c.strokeStyle = `rgba(${col},0.75)`; c.lineWidth = 4; c.beginPath(); c.moveTo(x, y - 96 - bob); c.lineTo(x, y - 62 - bob); c.stroke(); c.beginPath(); c.moveTo(x - 10, y - 74 - bob); c.lineTo(x, y - 60 - bob); c.lineTo(x + 10, y - 74 - bob); c.stroke() }
                }
            }
            for (const s of B.slots) { // 倒地的隊員：救援範圍與進度
                const q = S.pl[s]; if (!q || !q.on || !q.dn) continue
                const o = at(s), x = o.x, y = o.y
                c.strokeStyle = 'rgba(140,235,150,0.8)'; c.lineWidth = 2.5; c.setLineDash([8, 7]); c.lineDashOffset = t * 24; ell(c, x, y, 64); c.stroke(); c.setLineDash([])
                if (q.rv > 0) { c.strokeStyle = '#8fe08a'; c.lineWidth = 5; c.beginPath(); c.ellipse(x, y, 70, 49, 0, -Math.PI / 2, -Math.PI / 2 + TAU * q.rv); c.stroke() }
            }
        }
        c.restore()
    }
    function list(dl) {
        if (!B) return
        const nowT = performance.now()
        for (const s in B.mates) { const m = B.mates[s]; if (m.seen && nowT - m.seen < 6000) dl.push(m) }
        for (const o of B.props) dl.push(o)
        if (B.D.kit) LK.list(dl)
        if (B.die && B.die.t < DIE) dl.push(B.die)
        if (B.spew) for (const f of B.spew.fly) dl.push(f)
    }
    function souls() { if (!B || !E.soulMateDraw) return; const nowT = performance.now(); for (const s in B.mates) { const m = B.mates[s]; if (m.sk && m.seen && nowT - m.seen < 6000) E.soulMateDraw(m) } } // 隊友的魂魄（地面層）
    function mate(o) {
        if (o.die) return dieDraw(o)
        if (o.fl) return flyDraw(o)
        if (o.lk) return LK.draw(o)
        const c = E.ctx, spr = E.sprOf(o.cls, o.skin); let act, fr
        if (o.down) { act = 'death'; const n = E.nfOf(spr, 'death'); fr = Math.min(n - 1, Math.floor(o.dt / 0.9 * n)) }
        else if (o.atk && !hold()) { act = o.moving && E.nfOf(spr, 'runatk') ? 'runatk' : 'attack'; const n = E.nfOf(spr, act); fr = Math.floor(o.at * n / 0.3) % n }
        else { act = o.moving ? 'walk' : 'idle'; const n = E.nfOf(spr, act); fr = Math.floor(o.at * (o.moving ? 10 * n / 6 : n * 1.25)) % n }
        E.dyeSet(o.skin || o.cls !== (B.mem[o.s] || {}).c ? 0 : o.dy); E.drawSpr(spr, act, o.dir, fr, o.x, o.y); E.dyeSet(0) // 角色染色：隊友的配色（伺服器名單帶出）
        const w = 40, y = o.y - 74
        c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
        const nm = o.name + (o.down ? '（倒地）' : ''); c.strokeText(nm, o.x, y - 4); c.fillStyle = o.down ? '#ff9a7a' : '#bfe4ff'; c.fillText(nm, o.x, y - 4)
        c.fillStyle = '#000a'; c.fillRect(o.x - w / 2, y, w, 5); c.fillStyle = o.hp > 35 ? '#6fd66a' : '#ff5a3a'; c.fillRect(o.x - w / 2 + 1, y + 1, (w - 2) * o.hp / 100, 3)
    }
    function under(o) {
        const c = E.ctx, S = B && B.S, t = E.G.t
        if (!B || o !== B.boss0) return
        const zk = 1 - Math.min(0.5, (o.z || 0) / 700)
        c.fillStyle = 'rgba(0,0,0,0.34)'; c.beginPath(); c.ellipse(o.x, o.y, o.r * 1.5 * zk, o.r * 0.62 * zk, 0, 0, TAU); c.fill()
        if (!S) return
        if (B.D.kit) return LK.under(o, S, t)
        if (S.en) { c.fillStyle = `rgba(255,50,30,${Math.min(0.5, 0.14 + 0.05 * S.en) + 0.05 * Math.sin(t * 8)})`; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2, o.r * 0.85, 0, 0, TAU); c.fill() }
        if (S.arm || S.gt) { c.strokeStyle = `rgba(255,220,120,${0.7 + 0.2 * Math.sin(t * 9)})`; c.lineWidth = 5; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2.6, o.r * 1.1, 0, 0, TAU); c.stroke(); c.lineWidth = 2; c.beginPath(); c.ellipse(o.x, o.y, o.r * 3 + Math.sin(t * 4) * 6, o.r * 1.27, 0, 0, TAU); c.stroke() }
        if (S.sf && !S.res) { const k = (t * (S.gc ? 1.6 : 0.9)) % 1; c.strokeStyle = `rgba(255,${S.gc ? 110 : 180},70,${0.6 * (1 - k)})`; c.lineWidth = 3; c.beginPath(); c.ellipse(o.x, o.y, o.r * (1.2 + k * 2.2), o.r * (0.5 + k * 0.9), 0, 0, TAU); c.stroke() } // 蓄力：腳下往外擴散的能量環
        if (S.vu) { c.fillStyle = `rgba(120,220,255,${0.2 + 0.1 * Math.sin(t * 10)})`; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2.2, o.r * 0.95, 0, 0, TAU); c.fill() }
    }
    function over(o) {
        const c = E.ctx, S = B && B.S; if (!S || o !== B.boss0) return
        if (B.D.kit) return LK.over(o, S)
        if (S.sf && !S.res) { // 階段轉換：能量往王身上聚集（倒數時更快、更紅）
            const t = E.G.t, sp = S.gc ? 1.3 : 0.75, n = 26, cy = o.y - 70 * o.scale, R = 170 * o.scale
            c.globalCompositeOperation = 'lighter'
            for (let i = 0; i < n; i++) {
                const u = t * sp + i / n, ph = u % 1, a = i * 2.399 + Math.floor(u) * 1.7, r = (1 - ph) * R
                c.globalAlpha = Math.sin(ph * Math.PI) * 0.85; c.fillStyle = S.gc ? (i % 3 ? '#ff6a3a' : '#ffd08a') : (i % 3 ? '#ffb24a' : '#fff0c0')
                c.fillRect(o.x + Math.cos(a) * r - 2, cy + Math.sin(a) * r * 0.6 - 2, i % 4 ? 3 : 5, i % 4 ? 3 : 5)
            }
            const g = c.createRadialGradient(o.x, cy, 4, o.x, cy, 90 * o.scale); g.addColorStop(0, `rgba(255,${S.gc ? 120 : 190},80,${0.32 + 0.12 * Math.sin(t * 10)})`); g.addColorStop(1, 'rgba(255,120,40,0)')
            c.globalAlpha = 1; c.fillStyle = g; c.beginPath(); c.arc(o.x, cy, 90 * o.scale, 0, TAU); c.fill()
            c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
        }
        const top = o.y - 160 * o.scale - (o.z || 0)
        c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
        const txt = S.sf && !S.res ? '階段突破！變身中不受傷害' : S.gt ? `王甲：完成「${coreTx(S)}」才能繼續削減生命` : S.arm ? '王甲：傷害大幅降低' : S.vu ? '虛弱：受到的傷害提高' : ''
        if (txt) { c.strokeText(txt, o.x, top); c.fillStyle = S.arm || S.gt ? '#ffe08a' : '#9fe4ff'; c.fillText(txt, o.x, top) }
        const m = S.m
        if (m && m.k === 'rune') { // 咆哮的詠唱條與「同時站滿」的進度
            const w = 120, k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1), y = top + 8
            c.fillStyle = '#000b'; c.fillRect(o.x - w / 2, y, w, 8); c.fillStyle = '#ff7a4a'; c.fillRect(o.x - w / 2 + 1, y + 1, (w - 2) * k, 6)
            c.fillStyle = '#000b'; c.fillRect(o.x - w / 2, y + 10, w, 6); c.fillStyle = '#8fe08a'; c.fillRect(o.x - w / 2 + 1, y + 11, (w - 2) * clamp(m.hd / 1.4, 0, 1), 4)
        }
    }
    function top() {
        if (!B) return
        const c = E.ctx, S = B.S, G = E.G, p = G.p, t = G.t
        c.globalCompositeOperation = 'lighter'
        for (const o of B.props) if (o.fire) { const g = c.createRadialGradient(o.x, o.y - 70, 4, o.x, o.y - 70, 70 + Math.sin(t * 9 + o.x) * 6); g.addColorStop(0, 'rgba(255,170,70,0.28)'); g.addColorStop(1, 'rgba(255,120,30,0)'); c.fillStyle = g; c.fillRect(o.x - 80, o.y - 150, 160, 160) } // 火盆的火光
        c.globalCompositeOperation = 'source-over'
        if (!S) return
        if (B.D.kit) LK.top(c, S, t)
        const m = S.m
        if (m && m.k === 'chain' && B.boss0) { // 鎖鏈
            const o = pos(m.s), e = B.boss0, x0 = e.x, y0 = e.y - 60 * e.scale, x1 = m.x, y1 = m.y - 24
            if (o.on) { c.strokeStyle = '#2a2018'; c.lineWidth = 6; c.setLineDash([10, 5]); c.beginPath(); c.moveTo(x0, y0); c.quadraticCurveTo((x0 + x1) / 2, Math.max(y0, y1) + 40, x1, y1); c.stroke(); c.strokeStyle = '#c9b48a'; c.lineWidth = 3; c.stroke(); c.setLineDash([]) }
        }
        c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'
        if (p.dead && !S.res) { c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'; c.strokeText('倒地：等待隊友救援', p.x, p.y - 70); c.fillStyle = '#ff9a7a'; c.fillText('倒地：等待隊友救援', p.x, p.y - 70) }
        if (B.bound) { c.strokeStyle = '#c9b48a'; c.lineWidth = 3; for (let i = 0; i < 3; i++) { c.beginPath(); c.ellipse(p.x, p.y - 14 - i * 14, 16, 6, 0, 0, TAU); c.stroke() } }
    }
    // ── 戰鬥介面：階段、狂暴、隊伍狀態
    const clock = () => (B ? E.fmtTime(Math.max(0, B.limit - fightT())) : '')
    function hud() {
        const S = B.S, D = B.D, G = E.G
        bar()
        let info = '等待隊友進場…'
        if (S) info = S.ph === 0 ? `備戰・選擇強化：${Math.max(0, Math.ceil(S.T0 - S.t))} 秒後開戰` : S.sf && !S.res ? `${D.phName[S.ph]}　安全時間 ${Math.max(0, Math.ceil(S.sf - S.t))} 秒${paused(S) < D.pzCap ? '（時限暫停）' : ''}` : D.phName[S.ph] + (S.en ? `　狂暴 ×${S.en}` : '') + (B.limit - fightT() < 60 && !S.res ? '　⚠ 時間快到了' : '')
        if (S && S.gt && !S.res) info = `${D.kit ? '不死之身' : '王甲'}！完成「${coreTx(S)}」才能繼續`
        if (S && S.ot && !S.res) info = '⚠ 最終狂暴：時限已到，無法再擊殺' + D.name
        { const el = $('#raidDn'), left = S ? Math.max(0, D.deaths - (S.dn || 0)) : D.deaths, tx = S && S.ph > 0 ? `倒地額度 ${'♥'.repeat(left)}${'♡'.repeat(D.deaths - left)}　剩 ${left} / ${D.deaths}` : `全隊倒地額度 ${D.deaths} 次`
            if (el.textContent !== tx) { el.textContent = tx; el.classList.toggle('low', left <= 2) } }
        const c = E.net(); if (!c || !c.online) info = '⚠ 連線中斷，正在重新連線…'
        const el = $('#raidInfo'); if (el.textContent !== info) el.textContent = info
        if (B.tipOn !== B.tipT > 0) { B.tipOn = B.tipT > 0; $('#raidHud').classList.toggle('tipon', B.tipOn) }
        let h = ''
        for (const s of B.slots) {
            const me = s === B.me, m = B.mates[s], o = pos(s), hp = me ? Math.round(clamp(G.p.hp / G.p.maxHp, 0, 1) * 100) : m.hp, lv = me ? G.p.lvl : m.lvl
            const tag = !o.on ? (o.near ? '暫離' : '離線') : o.down ? '倒地' : S && S.m && S.m.k === 'chain' && S.m.s === s ? '束縛' : S && S.m && S.m.k === 'stk' && S.m.s === s ? '集合' : S && D.kit ? LK.tag(S, s) : ''
            h += `<div class="rt${me ? ' me' : ''}${!o.on ? ' off' : o.down ? ' dn' : ''}"><span class="n">${esc((B.mem[s] || {}).n || '')}</span><span class="l">Lv ${lv}</span><span class="b"><i style="width:${o.on ? hp : 0}%"></i></span>${tag ? `<span class="t">${tag}</span>` : ''}</div>`
        }
        if (h !== B.teamH) { B.teamH = h; $('#raidTeam').innerHTML = h }
        if (S && D.kit) { if (B.tipT <= 0 && !S.res && S.ph > 0 && !S.sf) LK.hint(S) }
        else if (S && S.m && B.tipT <= 0 && !S.res) { const mk = S.m.k; tip(mk === 'stk' ? '集合分攤！站進藍圈' : mk === 'chain' ? (S.m.s === B.me ? '你被束縛了！等隊友解開' : '靠近被束縛的隊友') : mk === 'spread' ? '分散！紫圈不要重疊' : '每人各站一塊符文石', 1.2) }
    }

    // ───────────────────────── 第二章團本：永夜聖所・巫妖王（LK） ─────────────────────────
    // 記憶點＝魂燈。戰場上只有一盞魂燈：
    //   ・巫妖王是幽體，燈光照到牠（S.lit）才打得痛；沒照到＝幽體（S.arm，傷害 ×armK）。提燈的人要跟著王走位，其他人跟著燈打。
    //   ・提燈的人會被魂火灼燒（每秒 1% 生命），提滿 D.burn 秒燈會落地，同一個人 D.lcd 秒內不能再提——全隊輪流接手，不綁任何職業。
    //   ・噬魂（orb，第一型態核心）：遊魂從戰場邊緣飄向王。提著的燈光能淨化（王身邊的暗域裡無效），其他人用身體擋下（受傷）。漏掉太多＝王回復並狂暴。
    //   ・魂秤（scale，第二型態核心）：每個人被標上「明」或「暗」——明要站在光裡、暗要站在光外。全員站對＝冥魂被擊落（虛弱）。
    //   ・第三型態：冥河輪流淹沒戰場的一角（先預警）；提燈站到那一角的祭壇旁可以點亮魂燈、鎮住冥河。四盞同時亮著（lamp，核心）＝死神被重創（長虛弱）。
    //     永夜降臨（night）：全場只有魂燈與點亮的祭壇旁安全。
    // 型態（S.fm）：1 巫妖之軀（沿用第二章巫妖王的圖）→ 2 離魂：靈魂離體成為冥魂（新圖），軀殼（S.hk）留在原地每隔一陣子放出骸鳴棋陣 → 第三型態吞掉軀殼成為永夜死神。全程不放大。
    // 所有狀態都放在 S（純資料）：主控端換人時直接接手。傷害與判定沿用團本共用的規則（累計傷害、trueHit、倒地額度、最終狂暴）。
    const LK = (() => {
        const at = (s) => (s === B.me ? E.G.p : B.mates[s]) || { x: 0, y: 0 }
        const brPos = (i) => { const D = B.D, a = Math.PI / 4 + i * Math.PI / 2, r = D.R * D.brAt; return [Math.cos(a) * r, Math.sin(a) * r * 0.7] }
        const qOf = (x, y) => Math.floor((((Math.atan2(y / 0.7, x) % TAU) + TAU) % TAU) / (Math.PI / 2)) & 3 // 戰場的四個角（0 右下、1 左下、2 左上、3 右上；祭壇在每一角的中間）
        const lr = (S) => (S.L[0] >= 0 ? B.D.LR : B.D.LR0)
        const inLight = (S, x, y, pad) => {
            if (ed(x, y, S.L[1], S.L[2]) < lr(S) + (pad || 0)) return true
            if (S.ph === 3) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { const b = brPos(i); if (ed(x, y, b[0], b[1]) < B.D.BR + (pad || 0)) return true }
            return false
        }
        const cnt = (a) => { const S = B.S; if (!S[a]) S[a] = [0, 0, 0, 0]; S[a][S.ph] = (S[a][S.ph] || 0) + 1 }
        const bad = (n, k) => { const S = B.S; S.en = Math.min(8, S.en + n); cnt('mf'); core(k, 0) }
        const good = (k) => { ev('good', k); cnt('mc'); core(k, 1) }
        const later = (dly, ...a) => B.S.dq.push([+(B.S.t + dly).toFixed(2), ...a]) // 稍後才出現的預警（連段的第二下：第一下判定完才畫出來，不會把整片地面塗紅）
        const P = (s) => B.S.pl[s] || { mp: 0 }
        const lampXY = (S) => { const o = S.L[0] >= 0 ? at(S.L[0]) : null; return o && (S.L[0] === B.me || o.seen) ? [o.x, o.y] : [S.L[1], S.L[2]] } // 畫面上魂燈的位置（提著的人是內插的位置）

        // ── 主控端
        function init(S) { S.fm = 1; S.y = -170; S.L = [-1, 0, 120, 0]; S.Lc = {}; S.br = [0, 0, 0, 0]; S.bq = [0, 0, 0, 0]; S.fl = []; S.so = []; S.oi = 1; S.dq = []; S.hk = 0; S.hx = 0; S.hy = 0; S.lit = 0; S.par = 0; S.lk = ''; S.cd.env = 9; S.cd.fl = 7 }
        function clear(S) { S.so = []; S.dq = []; S.fl = []; S.m = null }
        function phase(S) { // 進入下一個型態（安全時間開始）
            S.bo = null; S.so = []; S.dq = []; S.fl = []; S.L[3] = 0
            if (S.ph === 2) { S.fm = 2; S.hk = 1; S.hx = Math.round(S.x); S.hy = Math.round(S.y); S.y -= 6 } // 靈魂離體：軀殼留在原地
            else if (S.ph === 3) S.hk = 2 // 軀殼崩解、被冥魂吞沒
        }
        function go(S) { // 安全時間結束
            const D = B.D
            if (S.ph === 3) { S.hk = 0; ev('hkx', S.hx, S.hy) }
            tele(0, S.x, S.y, 230, 2.2, D.dmg[S.ph] * 1.4, { fx: 'lnova', fs: 1.6 })
            S.cd.env = 8; S.cd.fl = 6; S.cd.atk = 3; S.cd.mech = 6
        }
        function drop(S, burnt) { const s = S.L[0], q = inArena(S.L[1], S.L[2], 40); S.L[0] = -1; S.L[3] = 0; S.L[1] = Math.round(q[0]); S.L[2] = Math.round(q[1]); S.Lc[s] = +(S.t + (burnt ? B.D.lcd : 2)).toFixed(2); ev('ld', s, burnt ? 1 : 0) }
        function lamp(dt, al) {
            const S = B.S, D = B.D, L = S.L
            if (L[0] >= 0) { const o = pos(L[0]); if (!o.on || o.down) drop(S, 0); else { L[1] = o.x; L[2] = o.y; L[3] += dt / D.burn; if (L[3] >= 1) drop(S, 1) } }
            if (L[0] < 0) { // 沒有人提：最靠近的人撿起來（剛被灼傷的人要等）
                let best = -1, bd = 42
                for (const s of al) { if ((S.Lc[s] || 0) > S.t) continue; const o = pos(s), d = ed(o.x, o.y, L[1], L[2]); if (d < bd) { bd = d; best = s } }
                if (best >= 0) { L[0] = best; L[3] = 0; ev('lp', best) }
            }
            if (S.ph === 3 && !S.vu) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { // 守燈：點亮的祭壇旁有人站著，燈就不會熄（提燈的人去點下一盞，隊友留下來守）
                const b = brPos(i); if (al.some((s) => { const o = pos(s); return ed(o.x, o.y, b[0], b[1]) < D.BR })) S.br[i] = +(S.br[i] + dt).toFixed(3)
            }
            if (S.ph === 3 && !S.vu) for (let i = 0; i < 4; i++) { // 祭壇的魂燈：提著燈站在旁邊 1.2 秒點亮
                if (S.br[i] > S.t) continue
                const b = brPos(i)
                if (L[0] >= 0 && ed(L[1], L[2], b[0], b[1]) < 66) {
                    S.bq[i] += dt / 1.2
                    if (S.bq[i] >= 1) {
                        S.bq[i] = 0; S.br[i] = +(S.t + D.brLife[clamp(nOn(), 1, 4)]).toFixed(2); P(L[0]).mp += 0.5; S.fl = S.fl.filter((f) => f[0] !== i)
                        const n = S.br.filter((u) => u > S.t).length; S.cs = Math.max(S.cs || 0, Math.min(3, n)); ev('bl', i, L[0], n) // 同時亮著的盞數越多，不死之身解開越多
                        if (n >= 4) { // 四盞同時亮著：死神被重創
                            for (const s of al) P(s).mp++
                            good('lamp'); ev('lamp'); S.fl = []; S.so = []; S.dq = []; S.m = null; S.br = S.br.map(() => +(S.t + 9).toFixed(2)); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 9 }
                        }
                    }
                } else S.bq[i] = Math.max(0, S.bq[i] - dt)
            }
        }
        function sim(dt, al) {
            const S = B.S, D = B.D
            lamp(dt, al)
            S.lit = inLight(S, S.x, S.y, 26) ? 1 : 0
            S.arm = S.lit || S.vu ? 0 : 1
            for (let i = S.dq.length - 1; i >= 0; i--) if (S.t >= S.dq[i][0]) { const q = S.dq.splice(i, 1)[0]; tele(q[1], q[2], q[3], q[4], q[5], q[6], q[7]) }
            env(dt, al); act(dt, al); mech(dt, al)
        }
        function env(dt, al) { // 環境威脅：第二型態＝軀殼的骸鳴（棋陣）；第三型態＝冥河漲潮＋追魂彈
            const S = B.S, D = B.D
            if (S.ph < 2 || S.a.k === 'stun') return
            S.cd.env -= dt
            if (S.cd.env <= 0) {
                if (S.ph === 2) { S.cd.env = 13 * rnd(0.9, 1.1); S.par ^= 1; tele(6, 0, 0, 0, 2.6, D.dmg[2], { s: { n: 8, cw: 160, par: S.par }, kind: 'env' }); ev('hkp') }
                else { S.cd.env = 7.5 * rnd(0.85, 1.15); for (const s of al) { const o = pos(s); tele(0, o.x, o.y, 82, 1.5, D.dmg[3] * 0.75, { kind: 'env', fx: 'lspike', fs: 0.55 }) } }
            }
            if (S.ph === 3) {
                S.fl = S.fl.filter((f) => S.t < f[2])
                S.cd.fl -= dt
                if (S.cd.fl <= 0 && !(S.m && S.m.k === 'night')) { // 永夜詠唱中不淹新的角落：躲進光裡和躲開冥河不會同時逼上來
                    S.cd.fl = 13 * rnd(0.9, 1.1)
                    const c = [0, 1, 2, 3].filter((i) => !(S.br[i] > S.t) && !S.fl.some((f) => f[0] === i))
                    if (c.length && S.fl.length < 2) { const i = c[(Math.random() * c.length) | 0]; S.fl.push([i, +(S.t + 3.6).toFixed(2), +(S.t + 25.6).toFixed(2)]); ev('fw', i) }
                }
            }
        }
        function act(dt, al) {
            const S = B.S, D = B.D, a = S.a; a.t += dt
            S.cd.tgt -= dt
            if (!al.includes(S.tg) || S.cd.tgt <= 0) { const c = al.filter((s) => s !== S.tg); S.tg = c.length ? c[(Math.random() * c.length) | 0] : al.length ? al[0] : -1; S.cd.tgt = 8 }
            const T = S.tg >= 0 ? pos(S.tg) : null
            if (a.k === 'idle') { S.an = 0; S.ak = 0 }
            else if (a.k === 'roar') { S.an = 4; S.ak = 7; S.ap = a.t / a.dur; if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = 1.6 } }
            else if (a.k === 'move') {
                S.an = 0; S.ak = 0
                if (!T) return
                const dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy) || 1, sp = D.spd[S.ph] * (1 + 0.05 * S.en), keep = S.fm === 1 ? 190 : 96 // 巫妖之軀是施法者：保持距離；冥魂貼身
                if (d > keep) { S.x += dx / d * sp * dt; S.y += dy / d * sp * dt }
                if (Math.abs(dx) + Math.abs(dy) > 1) S.d = E.dirOf(dx, dy)
                S.cd.atk -= dt; S.cd.mech -= dt
                if (S.cd.mech <= 0 && !S.m) return mstart(al)
                if (S.cd.atk <= 0) atk(T, al)
            }
            else if (a.k === 'wind') { S.an = 1; S.ak = 1; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: a.rec } }
            else if (a.k === 'rec') { S.an = 2; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = D.atkCd[S.ph] * D.nAtk[nOn()] * (1 - 0.06 * S.en) * rnd(0.85, 1.15) } }
            else if (a.k === 'chan') { S.an = 4; S.ak = 10; S.ap = S.m ? clamp((S.t - S.m.t0) / (S.m.t1 - S.m.t0), 0, 1) : 1; if (!S.m) S.a = { k: 'rec', t: 0, dur: 0.6 } }
            else if (a.k === 'blink') { // 冥魂遁入黑暗，在預警圈的位置現身
                S.an = 4; S.ak = 11; S.ap = clamp(a.t / a.dur, 0, 1)
                if (!a.done && a.t >= a.dur * 0.55) { a.done = 1; S.x = a.ex; S.y = a.ey }
                if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: 0.7 }
            }
            else if (a.k === 'stun') { S.an = 3; S.ak = 6; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) { S.vu = 0; S.a = { k: 'move', t: 0 }; S.cd.atk = 1.2 } }
        }
        function atk(T, al) {
            const S = B.S, D = B.D, dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy), dm = D.dmg[S.ph] * (1 + 0.1 * S.en), wk = 1 - 0.035 * S.en
            const pool = S.ph === 1 ? ['ring', 'bolt', 'band'] : S.ph === 2 ? ['scy', 'ring2', 'bolt', 'blink'] : ['scy', 'ring2', 'bolt', 'blink', 'scy']
            let c = pool.filter((k) => k !== S.lk); if (d > 300 && S.fm === 2 && S.lk !== 'blink' && Math.random() < 0.5) c = ['blink']
            const kind = c[(Math.random() * c.length) | 0]; S.lk = kind
            S.d = E.dirOf(dx, dy)
            if (kind === 'ring') { // 骨環：貼近王或退到外圈
                const w = 1.6 * wk; tele(5, S.x, S.y, 330, w, dm * 1.2, { s: { ri: 118 }, fx: 'lnova', fs: 1.5 }); S.a = { k: 'wind', t: 0, dur: w, rec: 0.9 }
            } else if (kind === 'ring2') { // 冥環：先炸身邊（退開），緊接著炸外圈（再貼回來）
                const w = 1.35 * wk; tele(0, S.x, S.y, 178, w, dm * 1.15, { fx: 'lnova', fs: 0.9 }); later(w + 0.05, 5, Math.round(S.x), Math.round(S.y), 400, 1.25, Math.round(dm * 1.15), { s: { ri: 178 } }); S.a = { k: 'wind', t: 0, dur: w, rec: 1.5 }
            } else if (kind === 'band') { // 冥河裂隙：從王往目標方向的一整條寬帶
                const w = 1.45 * wk, an = Math.atan2(dy, dx); tele(2, S.x - Math.cos(an) * 60, S.y - Math.sin(an) * 60, 0, w, dm * 1.3, { a: +an.toFixed(3), w: 92, len: 1100 }); S.a = { k: 'wind', t: 0, dur: w, rec: 0.9 }
            } else if (kind === 'bolt') { // 追魂連珠：每個人腳下連續三發，停下來就會被打中
                const ts = S.ph === 1 ? al.slice().sort(() => Math.random() - 0.5).slice(0, Math.max(1, al.length - 1)) : al
                for (const s of ts) { const o = pos(s); tele(0, o.x, o.y, 78, 1.15, dm * 0.7, { kind: 'env', fx: 'lspike', fs: 0.55 }) }
                S.bo = [ts, 2, +(S.t + 0.62).toFixed(2)]
                S.a = { k: 'wind', t: 0, dur: 1.1, rec: 1.3 }
            } else if (kind === 'scy') { // 鐮刃：先斬前方大半圈，緊接著斬後方——兩側的窄縫或「先後換位」才躲得掉
                const w = 1.05 * wk, an = Math.atan2(dy / 0.7, dx)
                tele(1, S.x, S.y, 250, w, dm * 1.15, { a: +an.toFixed(3), w: 1.3 }); later(w + 0.05, 1, Math.round(S.x), Math.round(S.y), 250, 0.95, Math.round(dm * 1.15), { a: +(an + Math.PI).toFixed(3), w: 1.3 })
                S.a = { k: 'wind', t: 0, dur: w, rec: 1.25 }
            } else { // blink：遁到離牠最遠的人身上
                let far = T, fd = d; for (const s of al) { const o = pos(s), q = Math.hypot(o.x - S.x, o.y - S.y); if (q > fd) { fd = q; far = o } }
                const [ex, ey] = inArena(far.x, far.y, 60), w = 1.6 * wk
                tele(0, ex, ey, 150, w, dm * 1.4, { fx: 'lnova', fs: 0.8 }); S.a = { k: 'blink', t: 0, dur: w, ex: Math.round(ex), ey: Math.round(ey) }
            }
        }
        function mstart(al) {
            const S = B.S, D = B.D, list = D.mech[S.ph]
            S.cd.mech = D.mechCd[S.ph] * D.nMech[nOn()]
            if (!list.length || !al.length) return
            let k = list[S.mi % list.length]; S.mi++
            const cr = D.core[S.ph]; if (!S.ok && cr && cr !== 'lamp' && (S.gt || !S.cs)) k = cr // 這個型態的核心機制還沒完成：先放它（第三型態的核心是四盞魂燈，不是王放的）
            const t0 = S.t
            if (k === 'orb') {
                const n = Math.min(8, al.length + 2 + (S.ph > 1 ? 1 : 0)), a0 = rnd(0, TAU)
                for (let i = 0; i < n; i++) { const an = a0 + i * TAU / n + rnd(-0.15, 0.15), rr = D.R * 0.9; S.so.push([S.oi++, Math.round(Math.cos(an) * rr), Math.round(Math.sin(an) * rr * 0.7)]) }
                S.m = { k, t0, t1: t0 + 15, n, miss: 0, v: S.cs ? 68 : 56 } // 第二波起遊魂飄得更快
            } else if (k === 'scale') {
                const mk = {}, ord = al.slice().sort(() => Math.random() - 0.5), car = S.L[0]; let i = 0
                if (al.includes(car)) mk[car] = 1 // 提燈的人一定是「明」
                for (const s of ord) { if (mk[s]) continue; mk[s] = i % 2 ? 1 : 2; i++ }
                const fl = S.cs || S.ph === 3 ? 1 : 0 // 破解過一次之後：魂秤中途會翻轉一次（提燈的人不變），要跟著換位置
                S.m = { k, t0, t1: t0 + (fl ? 9.5 : 6.5), mk, fl: fl ? +(t0 + 4.5).toFixed(2) : 0 }
            } else S.m = { k: 'night', t0, t1: t0 + 5.5 }
            S.a = { k: 'chan', t: 0 }
            ev('m', k, -1)
        }
        function mech(dt, al) {
            const S = B.S, D = B.D, m = S.m
            if (S.bo && S.t >= S.bo[2]) { // 追魂連珠的後兩發
                const b = S.bo; for (const s of b[0]) { const o = pos(s); if (o.on && !o.down) tele(0, o.x, o.y, 78, 1.05, D.dmg[S.ph] * 0.7, { kind: 'env', fx: 'lspike', fs: 0.55 }) }
                b[1]--; b[2] = +(S.t + 0.62).toFixed(2); if (b[1] <= 0) S.bo = null
            }
            if (!m) return
            if (m.k === 'orb') {
                const L = S.L
                for (let i = S.so.length - 1; i >= 0; i--) {
                    const o = S.so[i], dx = S.x - o[1], dy = S.y - o[2], d = Math.hypot(dx, dy) || 1, v = (m.v || 56) * dt
                    o[1] += dx / d * v; o[2] += dy / d * v
                    const dB = ed(o[1], o[2], S.x, S.y)
                    let r = -1, who = -1
                    if (dB < 46) r = 0
                    else if (dB > 150 && L[0] >= 0 && ed(o[1], o[2], L[1], L[2]) < D.LR) { r = 1; who = L[0]; P(who).mp += 0.34 }
                    else for (const s of al) { const q = pos(s); if (ed(q.x, q.y, o[1], o[2]) < 34) { r = 2; who = s; P(s).mp += 0.5; break } }
                    if (r < 0) continue
                    if (r === 0) { m.miss++; S.hp = Math.min(S.mx, S.hp + S.mx * 0.012) }
                    ev('ob', o[0], r, Math.round(o[1]), Math.round(o[2]), who); S.so.splice(i, 1)
                }
                if (!S.so.length || S.t >= m.t1) {
                    m.miss += S.so.length; S.so = []; S.m = null
                    const ok = m.miss <= (m.n >= 6 ? 1 : 0)
                    ev('obx', ok ? 1 : 0, m.miss)
                    if (ok) { good('orb'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 5 } } else { bad(1, 'orb'); S.a = { k: 'rec', t: 0, dur: 1 } }
                }
            } else if (m.k === 'scale') {
                if (m.fl && S.t >= m.fl) { m.fl = 0; for (const k in m.mk) if (+k !== S.L[0]) m.mk[k] = m.mk[k] === 1 ? 2 : 1; ev('scf') } // 現在提燈的人躲不開燈光：不翻
                if (S.t < m.t1) return
                const wrong = []
                for (const k in m.mk) { const s = +k, o = pos(s); if (!o.on || o.down) continue; if ((m.mk[k] === 1) !== inLight(S, o.x, o.y, 0)) wrong.push(s); else P(s).mp++ }
                const ok = !wrong.length && al.length > 0
                ev('scx', wrong, ok ? 1 : 0); S.m = null
                if (ok) { good('scale'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 6.5 } } else { bad(1, 'scale'); S.a = { k: 'rec', t: 0, dur: 1 } }
            } else if (m.k === 'night') {
                if (S.t < m.t1) return
                const hit = al.filter((s) => { const o = pos(s); return !inLight(S, o.x, o.y, 0) })
                ev('ngx', hit); S.m = null; S.a = { k: 'rec', t: 0, dur: 0.9 }
                if (!hit.length && al.length) { for (const s of al) P(s).mp += 0.5; good('night') } else bad(1)
            }
        }

        // ── 每個人的畫面
        function props(Pm) {
            const D = B.D
            const wall = Pm('r2_wall', 144, 128, 0.87, 0), ob = Pm('r2_obelisk', 128, 208, 0.93, 0), br = Pm('r2_brazier', 128, 176, 0.9, 0), ph = Pm('r2_phyl', 128, 160, 0.9, 0)
            for (let i = 0; i < 36; i++) { const a = (i / 36) * TAU, rr = D.R + 70; B.props.push({ k: 3, t: wall, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.7 + 34 }) }
            for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU, rr = D.R + 6; if (i !== 3) B.props.push({ k: 3, t: ob, x: Math.cos(a) * rr, y: Math.sin(a) * rr * 0.7 + 14 }) }
            B.props.push({ k: 3, t: ph, x: 0, y: -(D.R + 4) * 0.7 + 10 }) // 北端：巫妖王的命匣
            for (let i = 0; i < 4; i++) { const b = brPos(i); B.props.push({ k: 3, t: br, x: b[0], y: b[1] + 8, bi: i }) }
        }
        function mtip(mk) {
            const S = B.S, m = S && S.m
            if (mk === 'orb') { tip('噬魂！遊魂飄向巫妖王——用燈光淨化，或用身體擋下', 5); E.tone(196, 0.5, 'sine', 0.08, -60) }
            else if (mk === 'scale') { const me = m && m.mk ? m.mk[B.me] : 0; tip(me === 1 ? '魂秤：你是「明」——站進燈光裡' : me === 2 ? '魂秤：你是「暗」——離開所有燈光' : '魂秤！明站進光裡、暗離開光', 6); E.tone(523, 0.3, 'sine', 0.07); E.tone(262, 0.4, 'sine', 0.07, 0, 0.2) }
            else if (mk === 'night') { tip('永夜降臨！躲進魂燈或點亮的祭壇旁', 5); E.tone(58, 1.6, 'sawtooth', 0.12, -10) }
        }
        function evt(v) {
            const G = E.G, p = G.p, k = v[2], S = B.S
            if (k === 'lp') { const s = v[3]; E.tone(880, 0.1, 'triangle', 0.07); E.tone(1320, 0.25, 'triangle', 0.06, 0, 0.08); tip(s === B.me ? '你提起了魂燈——把燈光帶到巫妖王身邊' : `「${nameOf(s)}」提起了魂燈——跟著燈光打`, 3) }
            else if (k === 'ld') { const s = v[3]; E.tone(330, 0.2, 'triangle', 0.07, -120); tip(s === B.me ? (v[4] ? '魂火灼手——魂燈落地了，換隊友接手' : '魂燈落地了') : '魂燈落地了——去把它撿起來！', 3.5) }
            else if (k === 'ob') {
                const r = v[4], x = v[5], y = v[6]
                if (r === 1) { E.sprFx('holy', x, y, 0.5, { s: 0.6 }); E.tone(1175, 0.12, 'triangle', 0.05, 300) }
                else if (r === 2) { E.sprFx('lsoul', x, y - 20, 0.4, { s: 0.8 }); E.tone(520, 0.15, 'sine', 0.06, -200); if (v[7] === B.me) trueHit(0.12) }
                else { E.sprFx('lrise', S.x, S.y, 0.6, { s: 1.2 }); E.tone(110, 0.5, 'sawtooth', 0.09, -30); G.shake = Math.max(G.shake, 6) }
            }
            else if (k === 'obx') tip(v[3] ? '遊魂全被攔下——巫妖王遭到反噬，全力輸出！' : `有 ${v[4]} 個遊魂被吞噬——巫妖王回復生命並更加狂暴`, 3.5)
            else if (k === 'scf') { const m = S.m, me = m && m.mk ? m.mk[B.me] : 0; E.sprFx('shock', S.x, S.y - 40, 0.4, { s: 1.6 }); E.tone(262, 0.18, 'square', 0.07); E.tone(523, 0.3, 'square', 0.07, 0, 0.14); G.shake = Math.max(G.shake, 6); tip(me === 1 ? '魂秤翻轉！你變成「明」——站進燈光裡' : me === 2 ? '魂秤翻轉！你變成「暗」——離開所有燈光' : '魂秤翻轉！明暗對調', 4.5) }
            else if (k === 'scx') {
                const wrong = v[3] || [], ok = v[4]
                G.fx.push({ type: 'quake', x: S.x, y: S.y, R: 200, t: 0, life: 0.5 }); E.sfx('monster-landing', 0.8, 0); G.shake = Math.max(G.shake, ok ? 8 : 14)
                if (wrong.indexOf(B.me) >= 0) trueHit(0.45)
                if (ok) { E.sprFx('holy', S.x, S.y, 0.9, { s: 1.4 }); E.tone(660, 0.2, 'triangle', 0.09); E.tone(990, 0.4, 'triangle', 0.09, 0, 0.15) }
                tip(ok ? '魂秤平衡！冥魂被擊落——全力輸出！' : '魂秤傾斜——站錯的人被審判，巫妖王更加狂暴了', 3.5)
            }
            else if (k === 'ngx') {
                const hit = v[3] || []; B.lkFlash = 1
                E.sfx('monster-landing', 1, 0); E.tone(40, 1.2, 'sawtooth', 0.16, -8); G.shake = Math.max(G.shake, 16)
                if (hit.indexOf(B.me) >= 0) trueHit(0.5)
                tip(hit.length ? '永夜吞沒了光外的人——巫妖王更加狂暴了' : '全員撐過了永夜！', 3)
            }
            else if (k === 'bl') { const b = brPos(v[3]); E.sprFx('holy', b[0], b[1] - 60, 0.7, { s: 0.9 }); E.tone(784, 0.15, 'triangle', 0.08); E.tone(1175, 0.3, 'triangle', 0.08, 0, 0.1); if (v[5] < 4) tip(`魂燈點亮 ${v[5]} / 4——留人守在亮著的祭壇旁，燈才不會熄`, 3.5) }
            else if (k === 'lamp') { E.sprFx('holy', S.x, S.y, 1, { s: 2 }); E.sprFx('shock', S.x, S.y - 40, 0.8, { s: 2.6 }); G.shake = Math.max(G.shake, 18); E.tone(523, 0.2, 'triangle', 0.1); E.tone(784, 0.2, 'triangle', 0.1, 0, 0.15); E.tone(1047, 0.5, 'triangle', 0.1, 0, 0.3); tip('四盞魂燈同時亮起——死神被光灼傷，全力輸出！', 5) }
            else if (k === 'fw') { E.tone(130, 0.9, 'sine', 0.1, -30); E.tone(98, 1.2, 'sine', 0.08, -20, 0.2); tip('冥河上漲！離開變暗的那一角——點亮那裡的魂燈可以鎮住它', 4) }
            else if (k === 'hkp') E.tone(82, 0.8, 'square', 0.05, -10)
            else if (k === 'hkx') { E.sprFx('lrise', v[3], v[4], 0.8, { s: 1.6 }); E.sfx('monster-death', 0.8, 0) }
        }
        function apply(dt) { // 每一幀：自己身上的持續效果、黑暗的濃度
            const S = B.S, p = E.G.p
            const want = S.res || S.ph < 2 ? 0 : S.m && S.m.k === 'night' ? 0.74 : S.ph === 3 ? 0.56 : 0.5
            B.lkA = (B.lkA || 0) + (want - (B.lkA || 0)) * Math.min(1, dt * 1.6)
            if (B.lkFlash > 0) B.lkFlash = Math.max(0, B.lkFlash - dt * 1.4)
            if (S.res || S.sf || S.ph === 0 || p.dead || B.ended) return
            if (S.L[0] === B.me) { B.lkBT = (B.lkBT || 0) + dt; if (B.lkBT >= 1) { B.lkBT = 0; trueHit(0.01) } } // 魂火灼身
            let wet = false; for (const f of S.fl) if (S.t >= f[1] && qOf(p.x, p.y) === f[0]) wet = true
            if (wet) { B.lkWT = (B.lkWT || 0) + dt; if (B.lkWT >= 0.5) { B.lkWT = 0; trueHit(0.05) } } else B.lkWT = 0.25
        }
        function hint(S) {
            const m = S.m
            if (m) { const me = m.mk ? m.mk[B.me] : 0; return tip(m.k === 'orb' ? '攔下遊魂：燈光淨化，或用身體擋下' : m.k === 'scale' ? (me === 1 ? '你是「明」：站進燈光裡' : me === 2 ? '你是「暗」：離開所有燈光' : '魂秤：明進光、暗離光') : '永夜降臨：躲進光裡', 1.2) }
            if (S.L[0] < 0) return tip((S.Lc[B.me] || 0) > S.t ? '魂火還在灼燒你——讓隊友去提燈' : '魂燈在地上——靠近把它撿起來', 1.2)
            if (S.arm) return tip(S.L[0] === B.me ? '把魂燈帶到巫妖王身邊' : '巫妖王在燈光外是幽體——跟著魂燈打', 1.2)
            if (S.ph === 3 && !S.ok) tip(`提燈點亮祭壇的魂燈（${S.br.filter((u) => u > S.t).length} / 4）、隊友守住亮著的祭壇；四盞同時亮著才能重創死神`, 1.2)
        }
        const tag = (S, s) => (S.L[0] === s ? '提燈' : S.m && S.m.k === 'scale' && S.m.mk[s] ? (S.m.mk[s] === 1 ? '明' : '暗') : '')

        // ── 繪製
        function sector(c, i, r) { const a0 = i * Math.PI / 2; c.save(); c.scale(1, 0.7); c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, r, a0, a0 + Math.PI / 2); c.closePath(); c.restore() }
        function ground(c, S, t) {
            const D = B.D, p = E.G.p, m = S.m
            if (S.ph === 0 || S.res) return
            // 冥河：預警（往外推的波紋、紅邊）→ 淹沒（深色水面）
            for (const f of S.fl) {
                const on = S.t >= f[1], k = on ? 1 : clamp(1 - (f[1] - S.t) / 3.6, 0, 1)
                sector(c, f[0], D.R + 30); c.fillStyle = on ? `rgba(8,40,60,${0.62 + 0.05 * Math.sin(t * 3)})` : `rgba(200,40,40,${0.1 + 0.08 * Math.sin(t * 9)})`; c.fill()
                if (!on) { sector(c, f[0], (D.R + 30) * k); c.fillStyle = 'rgba(200,40,40,0.2)'; c.fill() }
                sector(c, f[0], D.R + 30); c.strokeStyle = on ? 'rgba(255,90,70,0.85)' : 'rgba(255,80,60,0.95)'; c.lineWidth = 4; c.setLineDash(on ? [14, 10] : []); c.lineDashOffset = -t * 30; c.stroke(); c.setLineDash([])
                if (on) { c.save(); sector(c, f[0], D.R + 30); c.clip(); c.strokeStyle = 'rgba(120,220,230,0.22)'; c.lineWidth = 3; for (let r = 80 + ((t * 26) % 70); r < D.R + 30; r += 70) { ell(c, 0, 0, r); c.stroke() } c.restore() }
            }
            // 永夜降臨：全場危險（紅），光裡安全（藍）
            if (m && m.k === 'night') {
                const k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1)
                c.fillStyle = `rgba(190,20,30,${0.1 + 0.1 * k + 0.04 * Math.sin(t * 10)})`; ell(c, 0, 0, D.R + 30); c.fill()
                const safe = (x, y, r) => { c.fillStyle = 'rgba(90,190,255,0.3)'; ell(c, x, y, r); c.fill(); c.strokeStyle = 'rgba(160,225,255,0.95)'; c.lineWidth = 4; c.stroke(); c.strokeStyle = 'rgba(235,250,255,0.95)'; c.lineWidth = 3; c.beginPath(); c.ellipse(x, y, r + 7, (r + 7) * 0.7, 0, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - k)); c.stroke() }
                const l = lampXY(S); safe(l[0], l[1], lr(S))
                if (S.ph === 3) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { const b = brPos(i); safe(b[0], b[1], D.BR) }
            } else {
                // 魂燈的光
                const l = lampXY(S), r = lr(S), fl = 0.5 + 0.5 * Math.sin(t * 6)
                c.fillStyle = `rgba(110,255,215,${0.07 + 0.03 * fl})`; ell(c, l[0], l[1], r); c.fill()
                c.strokeStyle = `rgba(150,255,225,${S.L[0] >= 0 ? 0.6 : 0.35})`; c.lineWidth = 2.5; c.setLineDash([12, 9]); c.lineDashOffset = t * 18; c.stroke(); c.setLineDash([])
                if (S.ph === 3) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { const b = brPos(i), left = clamp((S.br[i] - S.t) / D.brLife[clamp(nOn(), 1, 4)], 0, 1); c.fillStyle = `rgba(110,255,215,${0.08 + 0.03 * fl})`; ell(c, b[0], b[1], D.BR); c.fill(); c.strokeStyle = 'rgba(150,255,225,0.3)'; c.lineWidth = 2; c.stroke()
                    if (!S.vu) { c.strokeStyle = left < 0.35 ? `rgba(255,170,90,${0.7 + 0.3 * Math.sin(t * 12)})` : 'rgba(170,255,230,0.9)'; c.lineWidth = 4; c.beginPath(); c.ellipse(b[0], b[1], D.BR, D.BR * 0.7, 0, -Math.PI / 2, -Math.PI / 2 + TAU * left); c.stroke() } } // 外圈＝剩餘時間（有人守著就不會減少；快熄時變橘色閃爍）
            }
            // 第三型態：還沒點亮的祭壇——可以點燈的位置
            if (S.ph === 3 && !S.vu) for (let i = 0; i < 4; i++) if (!(S.br[i] > S.t)) {
                const b = brPos(i)
                c.strokeStyle = `rgba(255,215,110,${0.5 + 0.3 * Math.sin(t * 5 + i)})`; c.lineWidth = 3; c.setLineDash([8, 7]); c.lineDashOffset = t * 20; ell(c, b[0], b[1], 66); c.stroke(); c.setLineDash([])
                if (S.bq[i] > 0) { c.strokeStyle = '#8fe08a'; c.lineWidth = 5; c.beginPath(); c.ellipse(b[0], b[1], 72, 50, 0, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(S.bq[i], 0, 1)); c.stroke() }
            }
            // 噬魂：王身邊的暗域（燈光在這裡淨化不了遊魂）
            if (m && m.k === 'orb') { c.fillStyle = 'rgba(60,20,90,0.22)'; ell(c, S.x, S.y, 150); c.fill(); c.strokeStyle = 'rgba(190,110,255,0.8)'; c.lineWidth = 3; c.setLineDash([10, 8]); c.lineDashOffset = -t * 26; c.stroke(); c.setLineDash([]) }
            // 魂秤：每個人腳下的記號（明＝白金、暗＝深紫）與倒數
            if (m && m.k === 'scale') {
                const k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1)
                for (const key in m.mk) { const s = +key, o = pos(s); if (!o.on || o.down) continue; const q = at(s), lt = m.mk[key] === 1, col = lt ? '255,240,170' : '170,90,255'
                    c.fillStyle = `rgba(${col},0.2)`; ell(c, q.x, q.y, 34); c.fill(); c.strokeStyle = `rgba(${col},0.95)`; c.lineWidth = 3; c.stroke()
                    c.lineWidth = 3; c.beginPath(); c.ellipse(q.x, q.y, 41, 29, 0, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - k)); c.stroke() }
            }
            // 地上的魂燈：可以撿的範圍
            if (S.L[0] < 0) { const cd = (S.Lc[B.me] || 0) > S.t; c.strokeStyle = cd ? 'rgba(160,160,170,0.6)' : `rgba(255,225,130,${0.6 + 0.3 * Math.sin(t * 7)})`; c.lineWidth = 3; ell(c, S.L[1], S.L[2], 42); c.stroke() }
        }
        function list(dl) { const S = B.S; if (S && S.hk && !S.res) dl.push({ k: 7, lk: 1, x: S.hx, y: S.hy }) }
        function draw(o) { // 軀殼：留在原地的巫妖之軀（離魂後失去色彩；第三型態開始時崩解）
            const c = E.ctx, S = B.S, t = E.G.t; if (!S) return
            const go = S.hk === 2 ? clamp((S.t - S.s0) / 3.2, 0, 1) : 0, sh = go ? 3 * (1 - go) : 0
            c.fillStyle = `rgba(0,0,0,${0.3 * (1 - go)})`; c.beginPath(); c.ellipse(o.x, o.y, 44, 18, 0, 0, TAU); c.fill()
            c.save(); c.globalAlpha = 0.85 * (1 - go); try { c.filter = 'grayscale(0.85) brightness(0.7)' } catch (_) { }
            E.drawSpr('lich', 'hurt', 0, 1, o.x + rnd(-sh, sh), o.y)
            c.restore()
            if (go > 0 && go < 1 && B.boss0) { c.globalCompositeOperation = 'lighter'; for (let i = 0; i < 14; i++) { const u = (t * 0.9 + i / 14) % 1, x = o.x + (B.boss0.x - o.x) * u + Math.sin(i * 2.4 + t * 3) * 16, y = o.y - 80 + (B.boss0.y - 90 - (o.y - 80)) * u + Math.cos(i * 1.7 + t * 2) * 12; c.globalAlpha = Math.sin(u * Math.PI) * 0.8; c.fillStyle = i % 3 ? '#6fffd6' : '#e8fff8'; c.fillRect(x - 2, y - 2, 4, 4) } c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1 }
        }
        function under(o, S, t) {
            const c = E.ctx
            if (S.en) { c.fillStyle = `rgba(255,50,30,${Math.min(0.5, 0.14 + 0.05 * S.en) + 0.05 * Math.sin(t * 8)})`; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2, o.r * 0.85, 0, 0, TAU); c.fill() }
            if (S.gt) { c.strokeStyle = `rgba(255,220,120,${0.7 + 0.2 * Math.sin(t * 9)})`; c.lineWidth = 5; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2.6, o.r * 1.1, 0, 0, TAU); c.stroke() }
            if (S.vu) { c.fillStyle = `rgba(120,220,255,${0.2 + 0.1 * Math.sin(t * 10)})`; c.beginPath(); c.ellipse(o.x, o.y, o.r * 2.4, o.r * 1.05, 0, 0, TAU); c.fill() }
            if (S.ph === 3 && !S.res) { c.fillStyle = `rgba(130,60,220,${0.16 + 0.05 * Math.sin(t * 4)})`; c.beginPath(); c.ellipse(o.x, o.y, o.r * 3, o.r * 1.3, 0, 0, TAU); c.fill() }
            let al = 1
            if (S.arm && !S.res && S.ph > 0 && !S.sf) al = 0.46 + 0.08 * Math.sin(t * 5) // 幽體：半透明
            if (S.ak === 11) al *= clamp(Math.abs(1 - 2.2 * S.ap), 0.04, 1) // 遁入黑暗
            if (S.sf && S.ph === 2 && !S.res) al *= clamp((S.t - S.s0) / 3, 0.04, 1) // 靈魂離體：冥魂慢慢成形
            if (al < 0.99) c.globalAlpha = al
        }
        function over(o, S) {
            const c = E.ctx, t = E.G.t; c.globalAlpha = 1
            if ((S.sf && !S.res) || (S.ph === 3 && !S.res)) { // 轉換中：魂火往王身上聚集；永夜死神：身上持續燃燒的紫色魂焰
                const n = S.sf ? 26 : 14, sp = S.sf ? (S.gc ? 1.3 : 0.8) : 0.55, cy = o.y - 80, R = S.sf ? 170 : 70
                c.globalCompositeOperation = 'lighter'
                for (let i = 0; i < n; i++) {
                    const u = t * sp + i / n, ph = u % 1, a = i * 2.399 + Math.floor(u) * 1.7, r = S.sf ? (1 - ph) * R : 20 + ph * R
                    c.globalAlpha = Math.sin(ph * Math.PI) * 0.8; c.fillStyle = S.ph === 3 ? (i % 3 ? '#a070ff' : '#e0c8ff') : i % 3 ? '#5fe8c8' : '#d8fff4'
                    c.fillRect(o.x + Math.cos(a) * r - 2, cy + Math.sin(a) * r * 0.6 - (S.sf ? 0 : ph * 50) - 2, i % 4 ? 3 : 5, i % 4 ? 3 : 5)
                }
                c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
            }
            const top = o.y - 190
            c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
            const txt = S.res || S.ph === 0 ? '' : S.sf ? '型態突破！轉換中不受傷害' : S.gt ? `不死：完成「${coreTx(S)}」才能繼續削減生命` : S.arm ? '幽體：魂燈照到才打得痛' : S.vu ? '虛弱：受到的傷害提高' : ''
            if (txt) { c.strokeText(txt, o.x, top); c.fillStyle = S.vu && !S.arm ? '#9fe4ff' : '#ffe08a'; c.fillText(txt, o.x, top) }
            const m = S.m
            if (m && S.a && S.a.k === 'chan') { const w = 120, k = clamp((S.t - m.t0) / (m.t1 - m.t0), 0, 1), y = top + 8; c.fillStyle = '#000b'; c.fillRect(o.x - w / 2, y, w, 8); c.fillStyle = m.k === 'night' ? '#ff5a4a' : m.k === 'scale' ? '#e8d890' : '#b98aff'; c.fillRect(o.x - w / 2 + 1, y + 1, (w - 2) * k, 6) }
        }
        let dcv = null
        function dark(c, S) { // 永夜：整個畫面變暗，光源的範圍挖亮（四分之一解析度的離屏畫布）
            const a = B.lkA || 0, V = B.view; if (a < 0.02 || !V) return
            const q = 4, w = Math.max(8, Math.ceil(V[2] / q)), h = Math.max(8, Math.ceil(V[3] / q))
            if (!dcv) dcv = document.createElement('canvas'); if (dcv.width !== w || dcv.height !== h) { dcv.width = w; dcv.height = h }
            const x = dcv.getContext('2d'); x.globalCompositeOperation = 'source-over'; x.clearRect(0, 0, w, h); x.fillStyle = `rgba(2,6,14,${a})`; x.fillRect(0, 0, w, h); x.globalCompositeOperation = 'destination-out'
            const hole = (px, py, r, k) => { const rr = r * 1.12 / q; x.save(); x.translate((px - V[0]) / q, (py - V[1]) / q); x.scale(1, 0.72); const g = x.createRadialGradient(0, 0, rr * 0.45, 0, 0, rr); g.addColorStop(0, `rgba(0,0,0,${k})`); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.beginPath(); x.arc(0, 0, rr, 0, TAU); x.fill(); x.restore() }
            const l = lampXY(S), p = E.G.p; hole(l[0], l[1] - 20, lr(S), 1)
            if (S.ph === 3) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { const b = brPos(i); hole(b[0], b[1] - 30, B.D.BR, 1) }
            hole(p.x, p.y - 30, 84, 0.55) // 自己身邊留一點亮度：看得到腳下
            if (S.vu) hole(S.x, S.y - 60, 150, 0.8)
            const sm = c.imageSmoothingEnabled; c.imageSmoothingEnabled = true; c.drawImage(dcv, V[0], V[1], V[2], V[3]); c.imageSmoothingEnabled = sm
        }
        function top(c, S, t) {
            const D = B.D, G = E.G, p = G.p
            if (S.ph === 0) return
            dark(c, S)
            if (B.lkFlash > 0 && B.view) { c.fillStyle = `rgba(0,0,0,${0.75 * B.lkFlash})`; c.fillRect(B.view[0], B.view[1], B.view[2], B.view[3]) }
            c.globalCompositeOperation = 'lighter'
            // 祭壇的魂火
            for (const o of B.props) if (o.bi != null && S.br[o.bi] > S.t && S.ph === 3) {
                const left = S.br[o.bi] - S.t, fl = (left < 6 ? 0.55 + 0.45 * Math.sin(t * 14) : 1) * (0.85 + 0.15 * Math.sin(t * 11 + o.bi)), fx = o.x, fy = o.y - 150
                const g = c.createRadialGradient(fx, fy, 3, fx, fy, 74); g.addColorStop(0, `rgba(120,255,220,${0.5 * fl})`); g.addColorStop(1, 'rgba(40,200,170,0)'); c.fillStyle = g; c.fillRect(fx - 80, fy - 80, 160, 160)
                for (let i = 0; i < 5; i++) { const u = (t * 1.6 + i / 5) % 1; c.globalAlpha = (1 - u) * fl; c.fillStyle = i % 2 ? '#7fffe0' : '#eafff8'; c.beginPath(); c.ellipse(fx + Math.sin(t * 5 + i * 2) * 5 * (1 - u), fy - u * 34, 9 * (1 - u) + 2, 13 * (1 - u) + 2, 0, 0, TAU); c.fill() }
                c.globalAlpha = 1
            }
            // 遊魂
            for (const o of S.so) { const bob = Math.sin(t * 4 + o[0]) * 5, x = o[1], y = o[2] - 26 + bob
                const g = c.createRadialGradient(x, y, 2, x, y, 26); g.addColorStop(0, 'rgba(235,255,250,0.95)'); g.addColorStop(0.35, 'rgba(110,240,215,0.6)'); g.addColorStop(1, 'rgba(60,200,180,0)'); c.fillStyle = g; c.beginPath(); c.arc(x, y, 26, 0, TAU); c.fill() }
            // 魂燈的光暈
            const l = lampXY(S), held = S.L[0] >= 0, lx = l[0], ly = held ? l[1] - 84 : l[1] - 22 + Math.sin(t * 3) * 3
            { const g = c.createRadialGradient(lx, ly, 2, lx, ly, 46); g.addColorStop(0, `rgba(170,255,230,${0.55 + 0.15 * Math.sin(t * 9)})`); g.addColorStop(1, 'rgba(60,220,190,0)'); c.fillStyle = g; c.beginPath(); c.arc(lx, ly, 46, 0, TAU); c.fill() }
            c.globalCompositeOperation = 'source-over'
            for (const o of S.so) { c.fillStyle = 'rgba(0,0,0,0.3)'; c.beginPath(); c.ellipse(o[1], o[2], 10, 4, 0, 0, TAU); c.fill() }
            const im = E.img('r2_lantern'); if (im && im.width) { const s = held ? 0.5 : 0.62; c.imageSmoothingEnabled = false; c.drawImage(im, lx - 48 * s, ly - 56 * s, 96 * s, 112 * s); c.imageSmoothingEnabled = true }
            c.font = `bold 13px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,0.85)'
            if (held) { // 魂火灼燒的進度：滿了燈就落地
                const w = 44, k = clamp(S.L[3], 0, 1), y = ly - 38; c.fillStyle = '#000b'; c.fillRect(lx - w / 2, y, w, 6); c.fillStyle = k > 0.75 ? '#ff7a4a' : '#7fffe0'; c.fillRect(lx - w / 2 + 1, y + 1, (w - 2) * (1 - k), 4)
            } else if (!S.res) { const cd = (S.Lc[B.me] || 0) > S.t, tx = cd ? `灼傷 ${Math.ceil(S.Lc[B.me] - S.t)}` : '魂燈'; c.strokeText(tx, lx, ly - 44); c.fillStyle = cd ? '#b8b8c0' : '#ffe08a'; c.fillText(tx, lx, ly - 44) }
            const m = S.m
            if (m && m.k === 'scale') { // 魂秤：頭上的「明／暗」
                c.font = `bold 22px ${E.FONT}`; c.lineWidth = 4
                for (const key in m.mk) { const s = +key, o = pos(s); if (!o.on || o.down) continue; const q = at(s), lt = m.mk[key] === 1, tx = lt ? '明' : '暗', y = q.y - 96 + Math.sin(t * 5) * 3; c.strokeText(tx, q.x, y); c.fillStyle = lt ? '#fff2b0' : '#c79aff'; c.fillText(tx, q.x, y) }
            }
            if (S.ph === 3 && !S.res && !S.vu) { c.font = `bold 12px ${E.FONT}`; c.lineWidth = 3; for (const o of B.props) if (o.bi != null && !(S.br[o.bi] > S.t)) { c.strokeText('未點亮', o.x, o.y - 172); c.fillStyle = '#c8c0a0'; c.fillText('未點亮', o.x, o.y - 172) } }
        }
        return { ent: (S) => (S && S.fm === 2 ? 'rwraith' : 'rlich'), spr: (S) => (S && S.fm === 2 ? 'rwraith' : 'lich'), init, clear, phase, go, sim, props, mtip, ev: evt, apply, hint, tag, ground, list, draw, under, over, top, inLight, brPos, qOf }
    })()

    dom()
    return {
        R, BOSSES, get B() { return B }, show, busy: () => R.open, isOpen, open, close, pre, setup, town, stop, solo, recNode, REC,
        invite, why, poke: () => { R.pollT = 99 }, recheck: () => { R.claiming = ''; R.pollT = 99 }, // recheck：團本恢復後，補領停止期間保留的獎勵（P0-17）；poke＝戰友：一鍵邀請、收到邀請提示時下一秒就查
        msg, say, tick, ent, move, hit, under, over, list, mate, souls, top, ground, clock, key, menu, quit: leaveFight, hold, crew: () => (B ? nOn() : 0),
        dbg: { simNew, alive, pos, applyEv, grant, trueHit, enter, LK }
    }
}
