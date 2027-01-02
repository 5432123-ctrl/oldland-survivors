// 晨曦城全民重建（T-REBUILD，2027-01-02 Beta）：重建工頭、工程與捐獻視窗、貢獻榜／紀念碑名錄、六種限定稱號的造型、結算時的建築材料、完工演出。
// 規則與數字都在伺服器（supabase/schema.sql 的 @rebuild 段落）；這支只負責畫面與操作：
//   一、重建狀態：rb_state（只在城鎮：進城、每 60 秒、操作後、收到完工廣播時）。on:false＝這一站沒開放，工頭與貢獻榜不出現，遺跡照舊是廢墟。
//   二、工程點的外觀跟著所屬工程：未開放＝廢墟、開放或暫停＝建設中、完工＝完工（siteSt）。game.js 的 ruinSync 依它換圖、換碰撞、開通橋面。
//   三、捐獻：一律由伺服器結算（rb_donate）。這裡只送「想捐多少」與這一次操作的代號；收多少、扣多少、工程有沒有完工以回覆為準。
//       連線失敗時同一個代號可以重送（伺服器只算一次）。戰鬥中不發任何請求。
//   四、貢獻榜每天更新一次（伺服器刷新），自己的累計貢獻是即時的；重建期間只預覽名次對應的稱號。全部完工後變成紀念碑名錄（所有捐獻者）。
// game.js 呼叫 OL_REBUILD(E) 把需要的東西交過來（和 OL_XMAS 相同的做法）。
window.OL_REBUILD = (E) => {
    'use strict'
    const TAU = Math.PI * 2
    const fmt = (v) => Math.max(0, Math.floor(+v || 0)).toLocaleString('en-US')
    const esc = E.esc
    const MAT = [['wood', '木材'], ['stone', '石材'], ['iron', '鐵礦']]
    const ICO = { wood: 'items/rb-wood.png', stone: 'items/rb-stone.png', iron: 'items/rb-iron.png' }
    const PROJ = (E.RMAP && E.RMAP.proj) || []
    const PN = (id) => (PROJ.find((p) => p.id === id) || { n: id }).n
    const SITE2P = {}; for (const p of PROJ) for (const s of p.sites) SITE2P[s] = p.id
    const STN = { locked: '尚未開放', open: '施工中・開放捐獻', paused: '暫停施工', done: '已完工' }
    const WHY = { off: '重建工程還沒有開放。', locked: '這項工程還沒有開放捐獻，沒有扣任何東西。', paused: '這項工程暫停施工中，沒有扣任何東西。', done: '這項工程已經完工，沒有扣任何東西。', short: '手上的數量不夠，沒有扣任何東西。',
        none: '這些還換不到 1 點貢獻，沒有扣任何東西。', stale: '資料剛剛更新過，請再按一次。', bad: '這次操作沒有成功，沒有扣任何東西。', ops: '重建捐獻暫時停止使用，請稍後再試。', restart: '伺服器即將重啟，暫時不能捐獻。',
        banned: '帳號已被停權。', offline: '帳號還沒連上伺服器，連上後再試。', net: '連不上伺服器。這一筆會用同一個代號重送，不會重複扣。', old: '伺服器還在更新，請稍後再試。' }
    const R = { on: false, v: null, at: 0, q: null, w: null, tab: 'proj', pid: '', amt: { wood: 0, stone: 0, iron: 0, gold: 0, dia: 0 }, key: '', cf: false, busy: false, msg: '', msgOk: false, rank: null, rq: null, pv: null, fx: null, known: null }

    // ───────────────────────── 狀態 ─────────────────────────
    const projOf = (id) => (R.v && R.v.proj || []).find((p) => p.id === id)
    // 工程點的外觀：0 廢墟／1 建設中／2 完工。pv＝測試玩家的外觀預覽（只在自己的畫面）
    function siteSt(sid) {
        if (R.pv !== null) return R.pv
        if (!R.on || !R.v) return 0
        if (sid === 'monument') return R.v.final ? 2 : (projOf('base') || {}).st === 'done' ? 1 : 0
        const p = projOf(SITE2P[sid]); return !p ? 0 : p.st === 'done' ? 2 : p.st === 'locked' ? 0 : 1
    }
    function apply(r) {
        R.at = Date.now()
        const was = R.on, old = R.known
        R.on = !!(r && r.ok && r.on)
        if (R.on) {
            R.v = r
            const now = {}; for (const p of r.proj) now[p.id] = p.st
            if (old) for (const p of r.proj) if (p.st === 'done' && old[p.id] && old[p.id] !== 'done') celebrate(p.id, !!r.final) // 看著它完工
            R.known = now
        } else { R.v = null; R.known = null }
        E.sync(was !== R.on)
        if (R.w) render()
    }
    // 回覆裡帶著最新的重建狀態（捐獻成功或被擋下都會帶）：直接採用，不必再問一次
    function take(r) { if (r && Array.isArray(r.proj) && r.me) apply({ ...r, ok: true, on: true }) }
    function poll(force) {
        if (R.q || !E.acct() || E.state !== 'town') return R.q
        if (!force && Date.now() - R.at < 60000) return null
        R.q = E.rpc('rb_state', {}).then((r) => { R.q = null; apply(r) }, (e) => { R.q = null; R.at = Date.now() - 40000; if (E.noFn(e)) { R.at = Date.now() + 3600000; apply(null) } }) // 伺服器還沒有這個功能：一小時內不再問
        return R.q
    }
    function town() { R.at = Math.min(R.at, Date.now() - 55000); poll(false) }
    function townTick() { poll(false) }

    // ───────────────────────── 完工演出 ─────────────────────────
    function celebrate(pid, fin) {
        R.fx = { t: 0, n: PN(pid), fin, p: Array.from({ length: 90 }, (_, i) => ({ x: Math.random(), v: 0.25 + Math.random() * 0.5, ph: Math.random() * TAU, c: ['#ffd75a', '#ff8a5a', '#7fd4ff', '#9fe08a', '#fff'][i % 5], s: 2 + (i % 3) })) }
        try { E.banner(fin ? '🎉 晨曦城重建完成！' : `🎉 ${PN(pid)} 完工！`); [523, 659, 784, 1047].forEach((f, i) => E.tone(f, 0.5, 'triangle', 0.06, 0, i * 0.12)) } catch (_) { }
        if (R.w && R.cf) R.cf = false
    }
    // 畫面上的彩帶與完工字樣（螢幕座標）。每一幀由 game.js 在城鎮畫面的最後呼叫
    function drawFx() {
        const f = R.fx; if (!f) return
        const now = performance.now(); f.t += Math.min(0.1, (now - (f.at || now)) / 1000); f.at = now; if (f.t > 6) { R.fx = null; return }
        const c = E.ctx, W = E.W, H = E.H, a = Math.min(1, f.t * 2, (6 - f.t) * 1.2)
        c.save(); c.globalAlpha = a
        for (const p of f.p) { const y = ((f.t * p.v + p.ph / TAU) % 1) * (H + 40) - 20, x = p.x * W + Math.sin(f.t * 2 + p.ph) * 24; c.fillStyle = p.c; c.fillRect(Math.round(x), Math.round(y), p.s, p.s + 2) }
        const y0 = Math.max(120, H * 0.3), big = W < 520 ? 24 : 34
        c.font = `bold ${big}px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'; c.lineWidth = 6; c.strokeStyle = 'rgba(30,16,4,0.9)'
        const s1 = f.fin ? '晨曦城　重建完成' : `${f.n}　完工`
        c.strokeText(s1, W / 2, y0); c.fillStyle = '#ffe9a8'; c.fillText(s1, W / 2, y0)
        c.font = `bold ${W < 520 ? 13 : 15}px ${E.FONT}`; c.lineWidth = 4
        const s2 = f.fin ? '重建紀念碑落成，所有捐獻者的名字永遠留在碑上' : '感謝全服勇者的捐獻'
        c.strokeText(s2, W / 2, y0 + big); c.fillStyle = '#fff'; c.fillText(s2, W / 2, y0 + big)
        c.restore()
    }
    // 全服廣播（world_bc kind = rebuild）：在城鎮的人順便重讀狀態。回傳聊天列的片段
    function onBc(d) {
        if (E.state === 'town') { R.at = 0; setTimeout(() => poll(true), 400 + Math.random() * 1200) }
        const who = E.clean(d.n, 20)
        return ['🏗', 'aw', '晨曦城重建！', ...(who ? [[who, '#fff'], ' 補上最後一塊磚，'] : []), ['〈' + PN(d.p) + '〉', '#ffd75a'], d.fin ? ' 完工——整座晨曦城重建完成，紀念碑落成！' : ' 完工！']
    }

    // ───────────────────────── 六種限定稱號的造型 ─────────────────────────
    // 每一種的輪廓都不一樣（不是同一塊牌子換顏色）：c＝畫布、x／y＝名字的中心與基線、a＝透明度、t＝秒。回傳 true＝已經畫了
    const rr = (c, x, y, w, h, r) => { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h) } // 稱號牌也會畫在視窗裡的小畫布上：不能用主畫面的 rrect
    const PLATE = {
        rb1(c, x, y, w, t) { // 這座城我買的：金色地契牌，兩端是城堡塔樓、正上方一頂皇冠，金光掃過
            const g = c.createLinearGradient(0, y - 15, 0, y + 6); g.addColorStop(0, '#fff3b0'); g.addColorStop(0.5, '#f2b632'); g.addColorStop(1, '#a86a10')
            c.fillStyle = '#3a2204'; rr(c, x - w / 2 - 3, y - 17, w + 6, 25, 5); c.fill()
            c.fillStyle = g; rr(c, x - w / 2, y - 15, w, 21, 4); c.fill()
            for (const s of [-1, 1]) { const tx = x + s * (w / 2 + 2); c.fillStyle = '#3a2204'; c.fillRect(tx - 7, y - 24, 14, 33); c.fillStyle = '#f7cf55'; c.fillRect(tx - 5, y - 20, 10, 27); c.fillStyle = '#3a2204'; c.fillRect(tx - 1, y - 8, 2, 6); c.fillStyle = '#f7cf55'; for (const k of [-5, -1, 3]) c.fillRect(tx + k, y - 24, 3, 4) }
            c.fillStyle = '#3a2204'; c.beginPath(); c.moveTo(x - 11, y - 15); c.lineTo(x - 12, y - 27); c.lineTo(x - 6, y - 21); c.lineTo(x, y - 30); c.lineTo(x + 6, y - 21); c.lineTo(x + 12, y - 27); c.lineTo(x + 11, y - 15); c.fill()
            c.fillStyle = '#ffe37a'; c.beginPath(); c.moveTo(x - 9, y - 16); c.lineTo(x - 10, y - 24); c.lineTo(x - 5, y - 19); c.lineTo(x, y - 27); c.lineTo(x + 5, y - 19); c.lineTo(x + 10, y - 24); c.lineTo(x + 9, y - 16); c.fill()
            c.fillStyle = '#ff5a5a'; c.fillRect(x - 1, y - 21, 2, 2)
            const sx = x - w / 2 + ((t * 0.45) % 1) * (w + 40) - 20; c.save(); rr(c, x - w / 2, y - 15, w, 21, 4); c.clip(); c.globalAlpha *= 0.55; c.fillStyle = '#fff'; c.beginPath(); c.moveTo(sx, y - 15); c.lineTo(sx + 8, y - 15); c.lineTo(sx - 2, y + 6); c.lineTo(sx - 10, y + 6); c.fill(); c.restore()
            return ['#4a2a00', '#fff6cf']
        },
        rb2(c, x, y, w, t) { // 差點蓋到破產：銀色牌子裂了一角、打著補丁，旁邊一枚長翅膀飛走的金幣
            const g = c.createLinearGradient(0, y - 15, 0, y + 6); g.addColorStop(0, '#f4f8ff'); g.addColorStop(1, '#8fa0b8')
            c.fillStyle = '#1c2533'; c.beginPath(); c.moveTo(x - w / 2 - 2, y - 17); c.lineTo(x + w / 2 - 8, y - 17); c.lineTo(x + w / 2 + 2, y - 7); c.lineTo(x + w / 2 + 2, y + 8); c.lineTo(x - w / 2 - 2, y + 8); c.fill()
            c.fillStyle = g; c.beginPath(); c.moveTo(x - w / 2, y - 15); c.lineTo(x + w / 2 - 9, y - 15); c.lineTo(x + w / 2, y - 6); c.lineTo(x + w / 2, y + 6); c.lineTo(x - w / 2, y + 6); c.fill()
            c.strokeStyle = '#1c2533'; c.lineWidth = 1; c.beginPath(); c.moveTo(x + w / 2 - 16, y - 15); c.lineTo(x + w / 2 - 12, y - 9); c.lineTo(x + w / 2 - 15, y - 4); c.lineTo(x + w / 2 - 10, y + 1); c.stroke()
            c.fillStyle = '#c98a4a'; c.fillRect(x - w / 2 + 3, y - 2, 9, 7); c.strokeStyle = '#5a3210'; c.setLineDash([2, 2]); c.strokeRect(x - w / 2 + 3.5, y - 1.5, 8, 6); c.setLineDash([])
            const cy = y - 24 + Math.sin(t * 3) * 2.5, cx = x + w / 2 + 6 + Math.sin(t * 1.3) * 2, fl = Math.sin(t * 14) * 3
            c.fillStyle = '#fff'; c.strokeStyle = '#1c2533'; for (const s of [-1, 1]) { c.beginPath(); c.moveTo(cx + s * 4, cy); c.lineTo(cx + s * 12, cy - 5 + fl); c.lineTo(cx + s * 9, cy + 2); c.closePath(); c.fill(); c.stroke() }
            c.fillStyle = '#1c2533'; c.beginPath(); c.arc(cx, cy, 6, 0, TAU); c.fill(); c.fillStyle = '#ffd24a'; c.beginPath(); c.arc(cx, cy, 4.5, 0, TAU); c.fill(); c.fillStyle = '#a86a10'; c.fillRect(cx - 0.5, cy - 2.5, 1.5, 5)
            return ['#1c2533', '#ffffff']
        },
        rb3(c, x, y, w, t) { // 工地主任：黃黑斜紋的工地警示牌，左上一頂工地帽
            c.fillStyle = '#1a1406'; rr(c, x - w / 2 - 3, y - 18, w + 6, 27, 3); c.fill()
            c.save(); rr(c, x - w / 2 - 1, y - 16, w + 2, 23, 2); c.clip(); c.fillStyle = '#ffc21f'; c.fillRect(x - w / 2 - 2, y - 17, w + 4, 25)
            c.fillStyle = '#1a1406'; const o = (t * 8) % 12; for (let i = -w; i < w + 24; i += 12) { c.beginPath(); c.moveTo(x - w / 2 + i + o, y - 17); c.lineTo(x - w / 2 + i + 6 + o, y - 17); c.lineTo(x - w / 2 + i - 6 + o, y + 8); c.lineTo(x - w / 2 + i - 12 + o, y + 8); c.fill() }
            c.restore()
            c.fillStyle = '#fff4c8'; rr(c, x - w / 2 + 3, y - 12, w - 6, 15, 2); c.fill()
            const hx = x - w / 2 + 2, hy = y - 17
            c.fillStyle = '#1a1406'; c.beginPath(); c.arc(hx, hy, 10, Math.PI, 0); c.lineTo(hx + 13, hy + 3); c.lineTo(hx - 13, hy + 3); c.fill()
            c.fillStyle = '#ff9a1f'; c.beginPath(); c.arc(hx, hy, 8, Math.PI, 0); c.fill(); c.fillRect(hx - 11, hy, 22, 2); c.fillStyle = '#ffd98a'; c.fillRect(hx - 1, hy - 8, 2, 8)
            return ['#3a2600', '#fff4c8']
        },
        rb4(c, x, y, w) { // 不要問我花多少：一張長長的收據（下緣鋸齒），金額被塗掉，角落蓋著問號章
            c.fillStyle = '#2a1840'; c.beginPath(); c.moveTo(x - w / 2 - 2, y - 17); c.lineTo(x + w / 2 + 2, y - 17); c.lineTo(x + w / 2 + 2, y + 7); for (let i = w / 2 + 2; i > -w / 2 - 2; i -= 6) { c.lineTo(x + i - 3, y + 12); c.lineTo(x + i - 6, y + 7) } c.lineTo(x - w / 2 - 2, y - 17); c.fill()
            c.fillStyle = '#f3e9ff'; c.beginPath(); c.moveTo(x - w / 2, y - 15); c.lineTo(x + w / 2, y - 15); c.lineTo(x + w / 2, y + 6); for (let i = w / 2; i > -w / 2; i -= 6) { c.lineTo(x + i - 3, y + 10); c.lineTo(x + i - 6, y + 6) } c.lineTo(x - w / 2, y - 15); c.fill()
            c.fillStyle = '#c9a0ff'; c.fillRect(x - w / 2 + 3, y - 14, w - 6, 2); c.fillStyle = '#3b2458'; c.fillRect(x - w / 2 + 4, y + 2, w * 0.42, 3)
            c.save(); c.translate(x + w / 2 - 2, y - 14); c.rotate(0.3); c.strokeStyle = '#d23a6a'; c.lineWidth = 1.5; c.beginPath(); c.arc(0, 0, 8, 0, TAU); c.stroke(); c.fillStyle = '#d23a6a'; c.font = `bold 11px ${E.FONT}`; c.textAlign = 'center'; c.fillText('?', 0, 4); c.restore()
            return ['#3b2458', '#f3e9ff']
        },
        rb5(c, x, y, w, t) { // 搬磚搬到懷疑人生：一面磚牆，頭上一滴汗
            c.fillStyle = '#2a120a'; rr(c, x - w / 2 - 2, y - 17, w + 4, 25, 2); c.fill()
            c.save(); c.beginPath(); c.rect(x - w / 2, y - 15, w, 21); c.clip()
            for (let r = 0; r < 3; r++) for (let i = -1; i < w / 14 + 1; i++) { c.fillStyle = ['#c96a4a', '#b5583c', '#d27a56'][(i + r) % 3]; c.fillRect(x - w / 2 + i * 14 + (r % 2 ? 7 : 0), y - 15 + r * 7, 13, 6) }
            c.restore()
            const dy = (t * 14) % 16, dx = x + w / 2 - 6
            c.fillStyle = '#9fdcff'; c.strokeStyle = '#123'; c.lineWidth = 1; c.beginPath(); c.moveTo(dx, y - 30 + dy * 0.4); c.quadraticCurveTo(dx + 4, y - 23 + dy * 0.4, dx, y - 21 + dy * 0.4); c.quadraticCurveTo(dx - 4, y - 23 + dy * 0.4, dx, y - 30 + dy * 0.4); c.fill(); c.stroke()
            return ['#2a120a', '#fff1e0']
        },
        rb6(c, x, y, w, t) { // 這裡有我的一塊磚：一塊小磚頭，上面長出一株嫩芽
            c.fillStyle = '#1f2a14'; c.beginPath(); c.moveTo(x - w / 2 - 2, y - 13); c.lineTo(x - w / 2 + 4, y - 18); c.lineTo(x + w / 2 + 6, y - 18); c.lineTo(x + w / 2 + 6, y + 3); c.lineTo(x + w / 2, y + 8); c.lineTo(x - w / 2 - 2, y + 8); c.fill()
            c.fillStyle = '#8fbf6a'; c.fillRect(x - w / 2, y - 12, w, 18)
            c.fillStyle = '#b4dc90'; c.beginPath(); c.moveTo(x - w / 2, y - 12); c.lineTo(x - w / 2 + 5, y - 16); c.lineTo(x + w / 2 + 4, y - 16); c.lineTo(x + w / 2, y - 12); c.fill()
            c.fillStyle = '#6a9a4a'; c.beginPath(); c.moveTo(x + w / 2, y - 12); c.lineTo(x + w / 2 + 4, y - 16); c.lineTo(x + w / 2 + 4, y + 2); c.lineTo(x + w / 2, y + 6); c.fill()
            const sw = Math.sin(t * 2) * 1.5, bx = x - w / 2 + 8
            c.strokeStyle = '#2f6a22'; c.lineWidth = 2; c.beginPath(); c.moveTo(bx, y - 15); c.quadraticCurveTo(bx + sw, y - 21, bx + sw, y - 25); c.stroke()
            c.fillStyle = '#5fc04a'; c.beginPath(); c.ellipse(bx + sw - 4, y - 25, 5, 2.5, -0.5, 0, TAU); c.fill(); c.beginPath(); c.ellipse(bx + sw + 4, y - 26, 5, 2.5, 0.5, 0, TAU); c.fill()
            return ['#1f2a14', '#f4ffe8']
        }
    }
    function plate(c, sk, name, x, y, a, t) {
        const f = PLATE[sk]; if (!f) return false
        c.save(); c.globalAlpha = a; c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic'; c.lineJoin = 'round'
        const w = Math.ceil(c.measureText(name).width) + 20
        const [ol, fg] = f(c, x, y, w, t)
        c.font = `bold 12px ${E.FONT}`; c.textAlign = 'center'; c.lineWidth = 3; c.strokeStyle = ol; c.strokeText(name, x, y); c.fillStyle = fg; c.fillText(name, x, y)
        c.restore(); return true
    }
    const TITLES = { rb1: '這座城我買的', rb2: '差點蓋到破產', rb3: '工地主任', rb4: '不要問我花多少', rb5: '搬磚搬到懷疑人生', rb6: '這裡有我的一塊磚' }
    const TRANK = { rb1: '第 1 名', rb2: '第 2 名', rb3: '第 3 名', rb4: '第 4～10 名', rb5: '第 11～20 名', rb6: '第 21～30 名' }
    // 視窗裡的稱號牌：畫在小畫布上（會動的那幾種由 anim 每幀重畫）
    function plateCanvas(sk) { return `<canvas class="rbpl" data-sk="${sk}" width="400" height="104"></canvas>` }
    function platePaint() {
        if (!R.w) return
        const t = performance.now() / 1000
        for (const cv of R.w.querySelectorAll('canvas.rbpl')) { const c = cv.getContext('2d'); c.setTransform(2, 0, 0, 2, 0, 0); c.clearRect(0, 0, 200, 52); plate(c, cv.dataset.sk, TITLES[cv.dataset.sk] || '', 100, 36, 1, t) }
    }
    let raf = 0
    function anim() { raf = 0; if (!R.w) return; if (R.tab === 'rank') platePaint(); raf = requestAnimationFrame(anim) }

    // ───────────────────────── 視窗 ─────────────────────────
    function css() {
        if (document.getElementById('rbcss')) return
        const s = document.createElement('style'); s.id = 'rbcss'
        s.textContent = `#rbw{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(8,6,4,.62);touch-action:manipulation}
#rbw .win{position:relative;width:min(600px,96vw);max-height:min(92vh,92dvh);display:flex;flex-direction:column;background:linear-gradient(#3a2c1c,#241a10);border:2px solid #b08a4a;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.6);color:#f3e6c8;font-size:14px;overflow:hidden}
#rbw .hd{display:flex;align-items:center;gap:10px;padding:10px 46px 8px 14px;border-bottom:1px solid rgba(176,138,74,.5)}
#rbw .hd b{font-size:17px;color:#ffe2a0;white-space:nowrap}
#rbw .hd .all{flex:1;min-width:0}
#rbw .bar{position:relative;height:14px;border-radius:7px;background:#14100a;border:1px solid #6a5230;overflow:hidden}
#rbw .bar i{position:absolute;left:0;top:0;bottom:0;background:linear-gradient(#ffd75a,#d08a1a);border-radius:6px;min-width:2px}
#rbw .bar.dn i{background:linear-gradient(#9fe08a,#4a9a3a)}
#rbw .bar em{position:absolute;inset:0;font-style:normal;font-size:11px;line-height:13px;text-align:center;color:#fff;text-shadow:0 1px 2px #000}
#rbw .x{position:absolute;right:6px;top:6px;width:36px;height:36px;border:0;border-radius:8px;background:rgba(0,0,0,.35);color:#f3e6c8;font-size:18px;cursor:pointer}
#rbw .tabs{display:flex;gap:6px;padding:8px 12px 0}
#rbw .tabs button{flex:1;min-height:38px;border:1px solid #6a5230;border-bottom:0;border-radius:8px 8px 0 0;background:#1c140c;color:#c9b48a;font-size:14px;cursor:pointer}
#rbw .tabs button.on{background:#4a3822;color:#ffe2a0;font-weight:bold}
#rbw .bd{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#6b5a3a #0000;padding:10px 12px 12px;background:#2c2014;-webkit-overflow-scrolling:touch}
#rbw .pj{display:flex;gap:10px;align-items:center;padding:9px 10px;margin-bottom:7px;border:1px solid #5a4528;border-radius:10px;background:#221810}
#rbw .pj.open{border-color:#ffd75a;background:#33260f}
#rbw .pj.done{border-color:#5f9a4a}
#rbw .pj.locked{opacity:.62}
#rbw .no{flex:none;width:34px;height:34px;border-radius:50%;background:#14100a;border:2px solid #b08a4a;display:flex;align-items:center;justify-content:center;font-weight:bold;color:#ffe2a0}
#rbw .pj.done .no{border-color:#9fe08a;color:#9fe08a}
#rbw .pj .m{flex:1;min-width:0}
#rbw .pj .n{display:flex;justify-content:space-between;gap:8px;align-items:baseline;margin-bottom:4px}
#rbw .pj .n b{font-size:15px;color:#fff1cf}
#rbw .pj .n span{font-size:12px;color:#c9b48a;white-space:nowrap}
#rbw .pj.open .n span{color:#ffd75a}
#rbw .pj.done .n span{color:#9fe08a}
#rbw .pj p{margin:4px 0 0;font-size:12px;color:#b8a680;line-height:1.35}
#rbw .btn2{flex:none;min-height:40px;padding:0 14px;border:1px solid #ffd75a;border-radius:8px;background:linear-gradient(#e8b03a,#b87a14);color:#2a1800;font-weight:bold;font-size:14px;cursor:pointer}
#rbw .btn2:disabled{filter:grayscale(1);opacity:.5}
#rbw .btn3{min-height:36px;padding:0 10px;border:1px solid #6a5230;border-radius:8px;background:#1c140c;color:#e6d4a8;font-size:13px;cursor:pointer}
#rbw .btn3.on{border-color:#ffd75a;color:#ffd75a}
#rbw .me{display:flex;flex-wrap:wrap;gap:6px 14px;padding:8px 10px;margin-bottom:8px;border-radius:8px;background:#1a130b;font-size:13px}
#rbw .me b{color:#ffe2a0}
#rbw .row{display:grid;grid-template-columns:34px 1fr auto;gap:6px 8px;align-items:center;padding:7px 8px;margin-bottom:6px;border:1px solid #4a3a22;border-radius:9px;background:#221810}
#rbw .row img,#rbw .row .ic{width:32px;height:32px;image-rendering:pixelated;display:flex;align-items:center;justify-content:center;font-size:20px}
#rbw .row .t{min-width:0}
#rbw .row .t b{color:#fff1cf}
#rbw .row .t small{display:block;color:#b8a680;font-size:11.5px}
#rbw .row input{width:96px;min-height:38px;padding:0 6px;border:1px solid #6a5230;border-radius:7px;background:#120d07;color:#fff;font-size:15px;text-align:right}
#rbw .row .q{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}
#rbw .row .q button{flex:1;min-width:58px}
#rbw .sum{position:sticky;bottom:-12px;margin:8px -12px -12px;padding:9px 12px;display:flex;gap:10px;align-items:center;background:#1a130b;border-top:1px solid #6a5230}
#rbw .sum div{flex:1;min-width:0;font-size:13px;line-height:1.35}
#rbw .sum div b{color:#ffd75a;font-size:16px}
#rbw .msg{margin:0 0 8px;padding:7px 10px;border-radius:8px;background:#3a1c14;color:#ffc9b0;font-size:13px}
#rbw .msg.ok{background:#1f3a1c;color:#c8f0b8}
#rbw .cf{position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;background:rgba(10,7,4,.78);padding:12px}
#rbw .cf>div{width:min(420px,100%);padding:14px;border:2px solid #ffd75a;border-radius:12px;background:#2c2014}
#rbw .cf h3{margin:0 0 8px;font-size:16px;color:#ffe2a0}
#rbw .cf ul{margin:0 0 8px;padding:0;list-style:none}
#rbw .cf li{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dashed #4a3a22}
#rbw .cf .warn{font-size:12.5px;color:#ffb48a;margin:6px 0 10px;line-height:1.4}
#rbw .cf .bt{display:flex;gap:8px}
#rbw .cf .bt button{flex:1;min-height:44px}
#rbw .rk{display:grid;grid-template-columns:44px 1fr auto;gap:8px;align-items:center;padding:5px 8px;border-bottom:1px solid #3a2c1a;font-size:13.5px}
#rbw .rk.mine{background:#3a2c10}
#rbw .rk .r{text-align:center;font-weight:bold;color:#c9b48a}
#rbw .rk.t1 .r{color:#ffd75a;font-size:17px}#rbw .rk.t2 .r{color:#e8eef6;font-size:16px}#rbw .rk.t3 .r{color:#ffb347;font-size:15px}
#rbw .rk .nm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#rbw .rk .nm small{display:block;color:#c9a0ff;font-size:11.5px}
#rbw .rk .p{color:#ffe2a0;font-variant-numeric:tabular-nums}
#rbw .note{font-size:12px;color:#b8a680;line-height:1.45;margin:6px 0}
#rbw .tl{display:grid;grid-template-columns:repeat(auto-fill,minmax(176px,1fr));gap:4px 6px;margin:6px 0 10px}
#rbw .tl div{display:flex;flex-direction:column;align-items:center;padding:2px 0 4px;border-radius:8px;background:#1a130b}
#rbw .tl canvas{width:200px;height:52px;max-width:100%}
#rbw .tl small{color:#c9b48a;font-size:11.5px;margin-top:-4px}
#rbw .tst{margin-top:10px;padding-top:8px;border-top:1px dashed #5a4528;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:#b8a680}
@media (max-height:460px){#rbw .win{max-height:98dvh}#rbw .hd{padding-top:6px;padding-bottom:5px}#rbw .tabs{padding-top:5px}#rbw .tabs button{min-height:32px}#rbw .bd{padding:7px 10px 10px}#rbw .pj p{display:none}#rbw .pj{padding:6px 9px;margin-bottom:5px}}
@media (max-width:420px){#rbw .row input{width:84px}#rbw .hd b{font-size:15px}}`
        document.head.appendChild(s)
    }
    const isOpen = () => !!R.w
    function close() { if (R.w) R.w.remove(); R.w = null; R.cf = false; if (raf) { cancelAnimationFrame(raf); raf = 0 } }
    function open(tab) {
        if (!R.on || !R.v) { E.chat('（重建工程還沒有開放）'); return }
        close(); css(); E.hideTip(); E.joyStop()
        R.tab = tab || (R.v.final ? 'rank' : 'proj'); R.msg = ''; R.cf = false
        const opn = R.v.proj.find((p) => p.st === 'open'); if (!projOf(R.pid) || projOf(R.pid).st !== 'open') R.pid = opn ? opn.id : ''
        const w = document.createElement('div'); w.id = 'rbw'; R.w = w; w.innerHTML = '<div class="win"></div>'
        document.body.appendChild(w)
        w.addEventListener('click', onClick); w.addEventListener('input', onInput)
        render(); poll(true); if (R.tab === 'rank') loadRank(0)
        try { E.tone(392, 0.1, 'square', 0.04); E.tone(523, 0.16, 'triangle', 0.05, 0, 0.09) } catch (_) { }
        if (!raf) raf = requestAnimationFrame(anim)
    }
    const hold = (k) => { const v = R.v, m = v.me || {}; return k === 'gold' ? (v.tw ? +v.tw.gold || 0 : E.save.gold | 0) : k === 'dia' ? (v.tw ? +v.tw.dia || 0 : E.save.dia | 0) : +m[k] || 0 }
    const ptOf = (k) => +((R.v.pt || {})[k]) || 0
    const want = () => { const a = R.amt, g = ptOf('gold'); return a.wood * ptOf('wood') + a.stone * ptOf('stone') + a.iron * ptOf('iron') + (g > 0 ? Math.floor(a.gold / g) : 0) + a.dia * ptOf('dia') }
    const bar = (p, n, dn) => `<div class="bar${dn ? ' dn' : ''}"><i style="width:${Math.min(100, n > 0 ? p / n * 100 : 0).toFixed(1)}%"></i><em>${fmt(p)}／${fmt(n)}</em></div>`
    const icon = (k) => (ICO[k] ? `<img src="${E.aurl(ICO[k])}" alt="">` : `<span class="ic">${k === 'gold' ? '◉' : '◆'}</span>`)
    function render() {
        if (!R.w || !R.v) return
        const v = R.v, tot = v.proj.reduce((a, p) => a + p.pts, 0), need = v.proj.reduce((a, p) => a + p.need, 0), dn = v.proj.filter((p) => p.st === 'done').length
        const sc = R.w.querySelector('.bd'), top = sc ? sc.scrollTop : 0
        let h = `<button class="x" data-a="x" aria-label="關閉">✕</button><div class="hd"><b>${v.final ? '重建紀念碑' : '晨曦城重建'}</b><div class="all">${bar(tot, need, v.final)}</div><span>${dn}／${v.proj.length}</span></div>`
        h += `<div class="tabs"><button data-t="proj" class="${R.tab === 'proj' ? 'on' : ''}">工程</button>${v.final ? '' : `<button data-t="give" class="${R.tab === 'give' ? 'on' : ''}">捐獻</button>`}<button data-t="rank" class="${R.tab === 'rank' ? 'on' : ''}">${v.final ? '紀念碑名錄' : '貢獻榜'}</button></div><div class="bd">`
        if (R.msg) h += `<div class="msg${R.msgOk ? ' ok' : ''}">${esc(R.msg)}</div>`
        h += R.tab === 'give' && !v.final ? giveHtml() : R.tab === 'rank' ? rankHtml() : projHtml()
        if (E.tester()) h += `<div class="tst">測試玩家：<button class="btn3" data-a="kit">測試補給</button><span>外觀預覽</span>${[['實際', null], ['廢墟', 0], ['建設中', 1], ['完工', 2]].map(([n, x]) => `<button class="btn3${R.pv === x ? ' on' : ''}" data-pv="${x}">${n}</button>`).join('')}</div>`
        h += '</div>'
        if (R.cf) h += confirmHtml()
        R.w.firstChild.innerHTML = h
        const sc2 = R.w.querySelector('.bd'); if (sc2) sc2.scrollTop = top
        if (R.tab === 'rank') platePaint()
    }
    function projHtml() {
        const v = R.v
        let h = `<div class="me"><span>我的累計貢獻 <b>${fmt(v.me.pts)}</b> 點</span><span>貢獻榜 <b>${v.me.r ? '第 ' + v.me.r + ' 名' : '未上榜'}</b></span><span>捐獻者 <b>${fmt(v.donors)}</b> 人</span></div>`
        v.proj.forEach((p, i) => {
            const P = PROJ.find((q) => q.id === p.id) || {}
            h += `<div class="pj ${p.st}"><div class="no">${p.st === 'done' ? '✓' : i + 1}</div><div class="m"><div class="n"><b>${esc(P.n || p.id)}</b><span>${STN[p.st] || ''}</span></div>${bar(p.pts, p.need, p.st === 'done')}<p>${esc(P.d || '')}</p></div>${p.st === 'open' ? `<button class="btn2" data-give="${p.id}">捐獻</button>` : ''}</div>`
        })
        if (v.final) h += '<p class="note">六項工程全部完成。所有捐獻者的名字都刻在重建紀念碑上，前 30 名獲得限定稱號（在裝備視窗的稱號收藏裡佩戴）。</p>'
        else h += '<p class="note">工程由重建工頭依序開放。工程完成後建築會修復，裡面的設施之後才會陸續開放。捐獻不會得到任何獎勵或能力，只會留下你的名字。</p>'
        return h
    }
    function giveHtml() {
        const v = R.v, p = projOf(R.pid)
        if (!p || p.st !== 'open') return '<p class="note">目前沒有開放捐獻的工程。工程開放時，重建工頭會在這裡收建材、金幣與鑽石。</p>' + holdHtml()
        const left = Math.max(0, p.need - p.pts), w = want(), opens = v.proj.filter((q) => q.st === 'open')
        let h = opens.length > 1 ? `<div class="me">${opens.map((q) => `<button class="btn3${q.id === p.id ? ' on' : ''}" data-pid="${q.id}">${esc(PN(q.id))}</button>`).join('')}</div>` : ''
        h += `<div class="pj open"><div class="m"><div class="n"><b>${esc(PN(p.id))}</b><span>還需要 ${fmt(left)} 點</span></div>${bar(p.pts, p.need)}</div></div>`
        const row = (k, n, unit, quick) => {
            const pt = ptOf(k); if (!(pt > 0)) return ''
            return `<div class="row">${icon(k)}<div class="t"><b>${n}</b><small>持有 ${fmt(hold(k))}・${k === 'gold' ? `每 ${fmt(pt)} 枚 ＝ 1 點` : `1 ${unit} ＝ ${fmt(pt)} 點`}</small></div><input type="number" inputmode="numeric" min="0" data-k="${k}" value="${R.amt[k] || ''}" placeholder="0">
<div class="q">${quick.map((q) => `<button class="btn3" data-add="${k}:${q}">+${fmt(q)}</button>`).join('')}<button class="btn3" data-add="${k}:all">全部</button><button class="btn3" data-add="${k}:0">清除</button></div></div>`
        }
        for (const [k, n] of MAT) h += row(k, n, '個', [10, 100])
        h += row('gold', v.tw ? '金幣（測試錢包）' : '金幣', '', [10000, 100000]) + row('dia', v.tw ? '鑽石（測試錢包）' : '鑽石', '顆', [10, 100])
        h += `<div class="sum"><div>這次貢獻 <b>+${fmt(Math.min(w, left))}</b> 點${w > left ? '<br><small>超過工程需要的部分不會收，也不會扣。</small>' : ''}</div><button class="btn2" data-a="cf"${w > 0 && !R.busy ? '' : ' disabled'}>捐獻</button></div>`
        return h
    }
    const holdHtml = () => `<div class="me">${MAT.map(([k, n]) => `<span>${n} <b>${fmt(hold(k))}</b></span>`).join('')}</div><p class="note">建築材料在副本擊敗精英怪、首領與終局王時額外掉落（手動與自動狩獵都有），不會占用背包。</p>`
    function confirmHtml() {
        const p = projOf(R.pid), a = R.amt, left = Math.max(0, p.need - p.pts), w = want(), li = []
        for (const [k, n] of MAT) if (a[k] > 0) li.push(`<li><span>${n}</span><b>${fmt(a[k])}</b></li>`)
        if (a.gold > 0) li.push(`<li><span>金幣</span><b>${fmt(a.gold)}</b></li>`)
        if (a.dia > 0) li.push(`<li><span>鑽石</span><b>${fmt(a.dia)}</b></li>`)
        return `<div class="cf"><div><h3>捐獻給〈${esc(PN(p.id))}〉？</h3><ul>${li.join('')}<li><span>貢獻點數</span><b>+${fmt(Math.min(w, left))}</b></li></ul>
<p class="warn">捐出去的建材、金幣與鑽石會永久消耗，不會退還，也不會得到任何獎勵或能力。${w > left ? '工程只差 ' + fmt(left) + ' 點：依建材、金幣、鑽石的順序收到補滿為止，用不到的不會扣。' : ''}</p>
<div class="bt"><button class="btn3" data-a="back">返回</button><button class="btn2" data-a="go"${R.busy ? ' disabled' : ''}>${R.busy ? '捐獻中…' : '確認捐獻'}</button></div></div></div>`
    }
    function rankHtml() {
        const v = R.v, k = R.rank
        let h = ''
        if (!v.final) h += `<div class="me"><span>我的累計貢獻（即時）<b>${fmt(v.me.pts)}</b> 點</span><span>榜上名次 <b>${k && k.me ? '第 ' + k.me.r + ' 名' : '未上榜'}</b></span></div>`
        if (!k) return h + '<p class="note">讀取中…</p>'
        const when = k.at ? new Date(k.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
        h += v.final ? `<p class="note">重建於 ${when} 完成，名次已永久凍結。共 ${fmt(k.total)} 位捐獻者留名。</p>`
            : `<p class="note">貢獻榜每天 00:00 更新一次（上次更新：${when}）；名次看累計貢獻，不會歸零。稱號在全部工程完成時，依當下的實際累計結算後才發放。</p>`
        h += `<div class="tl">${Object.keys(TITLES).map((sk) => `<div>${plateCanvas(sk)}<small>${TRANK[sk]}</small></div>`).join('')}</div>`
        if (!k.rows.length) h += '<p class="note">還沒有人上榜。今天的捐獻明天 00:00 之後才會出現在榜上。</p>'
        for (const x of k.rows) h += `<div class="rk${x.r >= 1 && x.r <= 3 ? ' t' + x.r : ''}${k.me && x.r === k.me.r && x.r > 0 ? ' mine' : ''}"><span class="r">${x.r > 0 ? x.r : '—'}</span><span class="nm">${esc(x.name)}${x.t && TITLES[x.t] ? `<small>${v.final ? '' : '預覽・'}${TITLES[x.t]}</small>` : ''}</span><span class="p">${fmt(x.pts)}</span></div>`
        if (k.rows.length < k.total) h += `<p style="text-align:center;margin:8px 0 0"><button class="btn3" data-a="more">再看 100 名</button></p>`
        return h
    }
    function loadRank(off) {
        if (R.rq) return
        R.rq = E.rpc('rb_rank', { p_off: off }).then((r) => { R.rq = null; if (r && r.ok) { R.rank = off && R.rank ? { ...r, rows: R.rank.rows.concat(r.rows) } : r; if (R.w && R.tab === 'rank') render() } }, () => { R.rq = null })
    }
    const newKey = () => { const a = new Uint8Array(12); crypto.getRandomValues(a); return 'rb' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('') }
    function setAmt(k, n) { R.amt[k] = Math.max(0, Math.min(Math.floor(+n || 0), hold(k))); if (k === 'gold') { const g = ptOf('gold'); if (g > 0) R.amt.gold -= R.amt.gold % g } }
    function onInput(ev) { const k = ev.target && ev.target.dataset && ev.target.dataset.k; if (!k) return; R.amt[k] = Math.max(0, Math.floor(+ev.target.value || 0)); const s = R.w.querySelector('.sum'); if (s) { const p = projOf(R.pid), left = Math.max(0, p.need - p.pts), w = want(); s.firstChild.innerHTML = `這次貢獻 <b>+${fmt(Math.min(w, left))}</b> 點${w > left ? '<br><small>超過工程需要的部分不會收，也不會扣。</small>' : ''}`; s.lastChild.disabled = !(w > 0) || R.busy } }
    async function onClick(ev) {
        const b = ev.target.closest('button'); if (!b) { if (ev.target === R.w) close(); return }
        const d = b.dataset
        if (d.a === 'x') return close()
        if (d.t) { R.tab = d.t; R.msg = ''; if (d.t === 'rank') loadRank(0); return render() }
        if (d.give) { R.pid = d.give; R.tab = 'give'; R.msg = ''; return render() }
        if (d.pid) { R.pid = d.pid; return render() }
        if (d.add) { const [k, q] = d.add.split(':'); setAmt(k, q === 'all' ? hold(k) : q === '0' ? 0 : (R.amt[k] || 0) + +q); return render() }
        if ('pv' in d) { R.pv = d.pv === 'null' ? null : +d.pv; E.sync(true); return render() }
        if (d.a === 'kit') { const r = await E.rpc('tester_rb_kit', {}).catch(() => null); if (r && r.ok) { take(r); R.msg = '已補給：建材各 500、測試金幣與測試鑽石。'; R.msgOk = true } else { R.msg = '測試補給只在 Beta 站提供給測試玩家。'; R.msgOk = false } return render() }
        if (d.a === 'more') return loadRank(R.rank ? R.rank.rows.length : 0)
        if (d.a === 'cf') { for (const k of Object.keys(R.amt)) setAmt(k, R.amt[k]); if (!(want() > 0)) { R.msg = WHY.none; R.msgOk = false; return render() } R.key = newKey(); R.cf = true; R.msg = ''; return render() }
        if (d.a === 'back') { R.cf = false; return render() }
        if (d.a === 'go') return donate()
    }
    async function donate() {
        if (R.busy) return
        R.busy = true; render()
        const a = R.amt, pid = R.pid
        const r = await E.townRpc('rb_donate', { p_proj: pid, p_wood: a.wood, p_stone: a.stone, p_iron: a.iron, p_gold: a.gold, p_dia: a.dia, p_key: R.key })
        R.busy = false
        if (r && r.ok) {
            const u = r.used || {}, parts = []
            for (const [k, n] of MAT) if (u[k] > 0) parts.push(`${n} ${fmt(u[k])}`)
            if (u.gold > 0) parts.push(`金幣 ${fmt(u.gold)}`); if (u.dia > 0) parts.push(`鑽石 ${fmt(u.dia)}`)
            R.msg = `${r.dup ? '這一筆先前已經完成：' : '捐獻完成！'}貢獻 +${fmt(r.pts)} 點（收下 ${parts.join('、')}）。`; R.msgOk = true
            R.amt = { wood: 0, stone: 0, iron: 0, gold: 0, dia: 0 }; R.cf = false; R.key = ''
            try { E.tone(196, 0.08, 'square', 0.06); E.tone(262, 0.1, 'square', 0.05, 0, 0.1); E.tone(784, 0.3, 'triangle', 0.05, 0, 0.22) } catch (_) { }
            take(r); if (r.bc) E.bcSend(r.bc)
            if (r.done) { close(); return }
        } else {
            const why = r && r.reason
            R.msg = WHY[why] || WHY.bad; R.msgOk = false
            if (why !== 'net') { R.cf = false; R.key = '' } // 連不上：留在確認畫面，同一個代號可以再送一次（伺服器只算一次）
            take(r)
        }
        render()
    }
    // 結算畫面的一行：這一場入帳的建築材料
    function sumHtml(s) {
        const m = s && s.rb; if (!m || !R.on) return ''
        const a = [['w', 'wood', '木材'], ['s', 'stone', '石材'], ['i', 'iron', '鐵礦']].filter(([k]) => m[k] > 0)
        if (!a.length) return ''
        if (R.v && R.v.me) for (const [k, kk] of a) R.v.me[kk] = (+R.v.me[kk] || 0) + (m[k] | 0)
        return `<div><span>建築材料</span><b>${a.map(([k, kk, n]) => `<img src="${E.aurl(ICO[kk])}" alt="" style="width:18px;height:18px;vertical-align:-4px;image-rendering:pixelated"> ${n} +${m[k] | 0}`).join('　')}</b></div>`
    }
    return { R, town, townTick, poll, open, close, isOpen, siteSt, on: () => R.on, final: () => !!(R.v && R.v.final), proj: projOf, projName: PN, siteProj: (sid) => SITE2P[sid], plate, drawFx, onBc, sumHtml, STN, celebrate }
}
