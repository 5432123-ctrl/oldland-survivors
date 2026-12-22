// 角色染色的繪製核心（T-DYE，2026-12-23）：把職業圖的「頭髮」「服裝」兩區換成色票的顏色，不修改角色美術、不為每位玩家複製整份圖集。
//   分區遮罩：tools/gen-dye-masks.py 從職業原圖離線產生（assets/v2/dye/<圖集>.<雜湊>.bin，對照表 src/dyemap.js），有人染色的職業才下載（約 200～300 KB）。
//   換色：玩家職業的圖是固定調色盤的像素畫；遮罩內的像素依原本的明度換成色票色階上的顏色（原本幾階明暗，換完還是幾階；描邊、皮膚、金屬、武器本體不在遮罩裡）。
//   快取：只有「實際畫到的那一格」才換色一次，存進幾張共用的快取畫布（每張 1024×1024，手機 4 張、電腦 8 張，約 16／32 MB 上限）；
//     放滿了就整張回收最舊的一張（裡面的圖格之後再畫到時重做）。同職業同配色的玩家共用同一批圖格；沒有人染色＝一張都不建立。
//   保護：遮罩和圖集對不上（換了素材沒重跑工具）、下載失敗、瀏覽器不給讀像素 → 那個職業不染色，照原圖畫（不會染錯）；
//     同一個畫面要新做的圖格太多時（滿場染色玩家同時出現）每個畫面最多做 LIM 格（手機 10、電腦 28；實測電腦每格約 0.1 毫秒），其餘先照原圖畫、之後的畫面補上。
// 配色代碼 code = 頭髮色票 × 16 + 服裝色票（0＝那一區維持原色）。色票的順序和數量要和伺服器 game_config 'dye' 的 nh／no 一致，只能往後加。
(() => {
    const F = window.OL_DYEF || {}, ATL = window.OL_ATLAS || {}
    // 色票：[名稱, 色相, 彩度, 最暗明度, 最亮明度]。色階：暗部色相往藍紫偏一點、亮部彩度降一點（像素畫常用的畫法）
    const HAIR = [null,
        ['烏黑', 250, 0.20, 0.07, 0.42], ['栗棕', 22, 0.62, 0.16, 0.74], ['亞麻金', 44, 0.60, 0.40, 1.00], ['銀白', 220, 0.10, 0.44, 1.00],
        ['緋紅', 356, 0.78, 0.22, 0.95], ['櫻粉', 332, 0.50, 0.40, 1.00], ['湖藍', 208, 0.68, 0.20, 0.95], ['翠綠', 140, 0.62, 0.16, 0.86]]
    const OUTF = [null,
        ['緋紅', 356, 0.80, 0.18, 0.88], ['赤橙', 22, 0.82, 0.22, 0.96], ['金黃', 44, 0.78, 0.28, 1.00], ['翠綠', 128, 0.66, 0.14, 0.80],
        ['青碧', 172, 0.68, 0.14, 0.82], ['天藍', 200, 0.62, 0.22, 0.98], ['寶藍', 226, 0.74, 0.14, 0.86], ['紫羅蘭', 272, 0.62, 0.16, 0.86],
        ['桃粉', 328, 0.52, 0.34, 1.00], ['雪白', 215, 0.08, 0.46, 1.00], ['鐵灰', 220, 0.10, 0.16, 0.66], ['墨黑', 250, 0.16, 0.06, 0.38]]
    const hsv = (h, s, v) => { h = ((h % 360) + 360) % 360 / 60; const i = h | 0, f = h - i, p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f)); const c = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6]; return [Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255)] }
    const ramp = (P, u) => { let d = 260 - P[1]; if (d > 180) d -= 360; if (d < -180) d += 360; return hsv(P[1] + Math.max(-14, Math.min(14, d)) * (1 - u), P[2] * (1 - 0.35 * u * u), P[3] + (P[4] - P[3]) * u) }
    const css = (P) => { const c = ramp(P, 0.62); return `rgb(${c[0]},${c[1]},${c[2]})` }
    const MOB = (navigator.maxTouchPoints || 0) > 0 && Math.min(screen.width, screen.height) < 900
    const SZ = 1024, MAXS = MOB ? 4 : 8, LIM = MOB ? 10 : 28
    const M = {}          // 圖集 → 遮罩 { st: 1 下載中｜2 可用｜3 不能用, offs, data, rg: [髮 lo, 髮 hi, 衣 lo, 衣 hi, 淺色衣 lo, 淺色衣 hi], lut }
    const C = new Map()   // 「圖集|格|代碼」→ { cv, x, y }
    const SH = []         // 快取畫布
    let cur = -1, bt = 0, bn = 0, dead = false, made = 0, evict = 0
    let scv = null, sctx = null
    const chkOf = (a) => { let c = 0; const f = a.f; for (let i = 0, n = f.length / 7; i < n; i++) if (f[i * 7] >= 0) c = (c + (f[i * 7 + 3] * 31 + f[i * 7 + 4]) * (i + 1)) % 4294967296; return c }
    function load(k) {
        const m = (M[k] = M[k] || { st: 0, tries: 0, wait: 0 }); if (m.st || !F[k] || !ATL[k] || performance.now() < m.wait) return
        m.st = 1; m.tries++
        fetch('assets/v2/dye/' + F[k]).then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.arrayBuffer() }).then((buf) => {
            const b = new Uint8Array(buf), dv = new DataView(buf); let p = 6
            if (b[0] !== 79 || b[1] !== 76 || b[2] !== 68 || b[3] !== 89 || b[4] !== 2) throw new Error('format')
            const nl = b[p++]; p += nl
            const n = dv.getUint16(p, true), chk = dv.getUint32(p + 2, true); p += 6
            const rg = [b[p], b[p + 1], b[p + 2], b[p + 3], b[p + 4], b[p + 5]]; p += 6
            if (n !== ATL[k].f.length / 7 || chk !== chkOf(ATL[k])) { m.st = 3; console.warn('dye: 遮罩和圖集對不上，這個職業不染色', k); return } // 換了素材或重新打包後沒有重跑 gen-dye-masks.py
            const offs = new Uint32Array(n + 1); for (let i = 0; i <= n; i++) offs[i] = dv.getUint32(p + i * 4, true)
            m.offs = offs; m.data = b.subarray(p + (n + 1) * 4); m.rg = rg; m.lut = {}; m.st = 2
        }).catch((e) => { m.st = m.tries >= 3 ? 3 : 0; m.wait = performance.now() + 5000; if (m.st) console.warn('dye: 遮罩下載失敗', k, e && e.message) }) // 失敗：5 秒後再試，最多 3 次
    }
    const LK = 0.45       // 和 tools/gen-dye-masks.py 的 LK 相同
    function lutOf(m, zone, pal) { // 明度 0–255 → RGB（依這個職業這一區原本的明度範圍攤到色階上）
        const key = zone * 16 + pal; let L = m.lut[key]; if (L) return L
        const P = (zone === 1 ? HAIR : OUTF)[pal]; if (!P) return (m.lut[key] = null)
        const lo = m.rg[zone * 2 - 2], hi = Math.max(lo + 1, m.rg[zone * 2 - 1]); L = m.lut[key] = new Uint8Array(768)
        // 第 3 區＝淺色服裝（白袍）：和服裝同一個色票，但只用色階 LK～1 這一段，染完仍是這個顏色的淺色布料，原本的陰影層次照樣留著
        for (let l = 0; l < 256; l++) { let u = Math.max(0, Math.min(1, (l - lo) / (hi - lo))); if (zone === 3) u = LK + (1 - LK) * u; const c = ramp(P, u); L[l * 3] = c[0]; L[l * 3 + 1] = c[1]; L[l * 3 + 2] = c[2] }
        return L
    }
    function slot(w, h, key) {
        let s = SH[cur]
        if (s && s.x + w + 1 > SZ) { s.x = 0; s.y += s.rh + 1; s.rh = 0 }
        if (!s || s.y + h + 1 > SZ) {
            cur = (cur + 1) % MAXS; s = SH[cur]
            if (!s) { const cv = document.createElement('canvas'); cv.width = cv.height = SZ; s = SH[cur] = { cv, ctx: cv.getContext('2d'), x: 0, y: 0, rh: 0, keys: [] } }
            else { for (const k of s.keys) C.delete(k); s.keys.length = 0; s.ctx.clearRect(0, 0, SZ, SZ); s.x = s.y = s.rh = 0; evict++ } // 回收最舊的一張
        }
        const e = { cv: s.cv, x: s.x, y: s.y, s }
        s.x += w + 1; if (h > s.rh) s.rh = h; s.keys.push(key)
        return e
    }
    const NONE = { none: true }
    // 取得（必要時製作）一格換好色的圖：回傳 { cv, x, y }（和原圖格同尺寸）；NONE＝這一格沒有可染的部分；null＝現在不能染（照原圖畫）
    function frame(k, idx, code, im, sx, sy, w, h) {
        if (dead) return null
        const m = M[k]; if (!m || m.st !== 2) { if (!m || !m.st) load(k); return null }
        const key = k + '|' + idx + '|' + code, hit = C.get(key); if (hit) return hit
        const a = m.offs[idx], b = m.offs[idx + 1]; if (a === undefined || a === b) return NONE
        const LH = lutOf(m, 1, code >> 4), LO = lutOf(m, 2, code & 15), LL = LO ? lutOf(m, 3, code & 15) : null; if (!LH && !LO) return NONE
        const now = performance.now(); if (now - bt > 12) { bt = now; bn = 0 } if (++bn > LIM) return null
        try {
            if (!scv) { scv = document.createElement('canvas'); scv.width = scv.height = 256; sctx = scv.getContext('2d', { willReadFrequently: true }) }
            if (w > scv.width || h > scv.height) { scv.width = Math.max(scv.width, w); scv.height = Math.max(scv.height, h) }
            sctx.clearRect(0, 0, w, h); sctx.drawImage(im, sx, sy, w, h, 0, 0, w, h)
            const id = sctx.getImageData(0, 0, w, h), px = id.data, D = m.data; let p = a
            for (let y = 0; y < h; y++) for (let x = 0; x < w;) {
                const v = D[p++], z = v >> 6, n = (v & 63) + 1, L = z === 1 ? LH : z === 2 ? LO : z === 3 ? LL : null
                if (L) for (let o = (y * w + x) * 4, e = o + n * 4; o < e; o += 4) {
                    if (px[o + 3] !== 255) continue
                    const l = ((px[o] * 299 + px[o + 1] * 587 + px[o + 2] * 114) / 1000 | 0) * 3
                    px[o] = L[l]; px[o + 1] = L[l + 1]; px[o + 2] = L[l + 2]
                }
                x += n
            }
            const e = slot(w, h, key); e.s.ctx.putImageData(id, e.x, e.y); C.set(key, e); made++
            return e
        } catch (err) { dead = true; console.warn('dye: 這個瀏覽器不能讀取圖格像素，停用染色顯示', err && err.message); return null }
    }
    // 把一格（可能已換色）畫到任意畫布：預覽、頭像用。回傳有沒有畫出來
    function draw(c, k, idx, code, im, f, j, dx, dy, s) {
        const w = f[j + 3], h = f[j + 4], e = code ? frame(k, idx, code, im, f[j + 1], f[j + 2], w, h) : null
        if (e && !e.none) c.drawImage(e.cv, e.x, e.y, w, h, dx + f[j + 5] * s, dy + f[j + 6] * s, w * s, h * s)
        else c.drawImage(im, f[j + 1], f[j + 2], w, h, dx + f[j + 5] * s, dy + f[j + 6] * s, w * s, h * s)
        return true
    }
    window.OL_DYE = {
        F, HAIR, OUTF, css, frame, draw, NONE,
        has: (k) => !!F[k],
        ready: (k) => { const m = M[k]; if (!m || !m.st) load(k); return !!m && m.st === 2 },
        state: (k) => (M[k] ? M[k].st : 0), // 0 還沒載、1 下載中、2 可用、3 不能用
        code: (h, o) => (h | 0) * 16 + (o | 0),
        stats: () => ({ sheets: SH.length, frames: C.size, made, evict, masks: Object.keys(M).filter((k) => M[k].st === 2).length, mb: SH.length * SZ * SZ * 4 / 1048576, dead }),
        clear: () => { for (const s of SH) { s.keys.length = 0; s.ctx.clearRect(0, 0, SZ, SZ); s.x = s.y = s.rh = 0 } C.clear() }
    }
})()
