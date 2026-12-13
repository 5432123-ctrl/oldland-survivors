// 武器定位資料產生器（高階強化覺醒的武器光效用）
//
//   node tools/weapon-anchor.mjs                 產生四職業的武器定位，和 game.js 現有的 AWK_WP 比對，印出檢查結果
//   node tools/weapon-anchor.mjs --sheet knight  另外輸出檢查圖（每格畫出量到的武器線，青線＝握柄→尖端，洋紅點＝尖端）
//   node tools/weapon-anchor.mjs --write         把結果寫回 src/game.js 的 AWK_WP 與 AWK_SRC（換素材後用）
//
// 讀的是 src/atlas.js 與 assets/v2/pk/ 的 PNG 圖頁（pack_assets.py 的產物），不需要瀏覽器或額外套件。
// 起點（每個方向待機第一格的武器線段）放在 tools/weapon-anchor-seeds.json，換素材時要先人工更新這 8 條線（見 Skill）。
// 方法是 v1.10.0 實測後最終有效的那一套，已證明無效的做法（整張霍夫直線、全圖最遠點、骨架追蹤）不要再加回來。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const WRITE = args.includes('--write')
const SHEET = args.includes('--sheet') ? args[args.indexOf('--sheet') + 1] : null
const SEEDS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/weapon-anchor-seeds.json'), 'utf8'))

// ── 圖集 ───────────────────────────────────────────────
const win = {}; new Function('window', fs.readFileSync(path.join(ROOT, 'src/atlas.js'), 'utf8'))(win)
const ATL = win.OL_ATLAS, PAGES = win.OL_PAGES
const ROW = { idle: 0, walk: 8, attack: 16, hurt: 24, death: 32, roll: 40, runatk: 48 }
const ACTS = ['idle', 'walk', 'attack', 'hurt', 'death', 'roll', 'runatk']
// 素材版本：該職業圖頁 PNG 檔名裡的內容雜湊。遊戲執行時核對，不一致就不畫武器光（寧可不畫，也不要畫歪）
const srcSig = (key) => PAGES[ATL[key].g].map(p => p[1].split('.').slice(-2, -1)[0]).join('+')

// ── 最小 PNG 解碼／編碼（pack_assets.py 輸出的 8 位元 RGBA、不交錯） ──
function pngDecode(buf) {
    let p = 8, W = 0, H = 0, ct = 0; const idat = []
    while (p < buf.length) {
        const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len)
        if (type === 'IHDR') { W = d.readUInt32BE(0); H = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8 || d[12]) throw new Error('只支援 8 位元、不交錯的 PNG') }
        else if (type === 'IDAT') idat.push(d)
        p += 12 + len
    }
    const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (!bpp) throw new Error('只支援 RGB / RGBA PNG')
    const raw = zlib.inflateSync(Buffer.concat(idat)), out = new Uint8Array(W * H * 4), st = W * bpp, prev = new Uint8Array(st), cur = new Uint8Array(st)
    for (let y = 0; y < H; y++) {
        const f = raw[y * (st + 1)], r = raw.subarray(y * (st + 1) + 1, (y + 1) * (st + 1))
        for (let i = 0; i < st; i++) {
            const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0
            let v = r[i]
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1
            else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
            cur[i] = v & 255
        }
        for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255 }
        prev.set(cur)
    }
    return { W, H, d: out }
}
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
function pngEncode(W, H, d) {
    const raw = Buffer.alloc((W * 4 + 1) * H); for (let y = 0; y < H; y++) Buffer.from(d.buffer, d.byteOffset + y * W * 4, W * 4).copy(raw, y * (W * 4 + 1) + 1)
    const chunk = (t, b) => { const h = Buffer.alloc(8); h.writeUInt32BE(b.length); h.write(t, 4, 'ascii'); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([h.subarray(4), b]))); return Buffer.concat([h, b, c]) }
    const ih = Buffer.alloc(13); ih.writeUInt32BE(W); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 6
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ── 取一格（和遊戲一樣：圖頁上的 [sx,sy,w,h] 貼到格子的 [ox,oy]） ──
const pageCache = {}
const page = (g, i) => pageCache[g + i] || (pageCache[g + i] = pngDecode(fs.readFileSync(path.join(ROOT, 'assets/v2', PAGES[g][i][1]))))
const frameCache = {}
function px(key, idx) {
    const ck = key + idx; if (ck in frameCache) return frameCache[ck]
    const a = ATL[key], j = idx * 7, f = a.f
    if (j >= f.length || f[j] < 0) return (frameCache[ck] = null)
    const P = page(a.g, f[j]), W = a.cw, H = a.ch, d = new Uint8Array(W * H * 4)
    const [sx, sy, w, h, ox, oy] = f.slice(j + 1, j + 7)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const tx = x + ox, ty = y + oy; if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue
        const s = ((sy + y) * P.W + sx + x) * 4, t = (ty * W + tx) * 4
        d[t] = P.d[s]; d[t + 1] = P.d[s + 1]; d[t + 2] = P.d[s + 2]; d[t + 3] = P.d[s + 3]
    }
    return (frameCache[ck] = { W, H, d })
}
const ck = (F, i) => (F.d[i] << 16 | F.d[i + 1] << 8 | F.d[i + 2])
const opaque = (F, x, y) => x >= 0 && y >= 0 && x < F.W && y < F.H && F.d[(y * F.W + x) * 4 + 3] >= 100

// ── 方法一：樣板追蹤（騎士、弓手、武士的第一順位）──
// 把起點格武器線段附近的像素當樣板，在下一格的小範圍內平移＋旋轉找最像的位置
const segD = (x, y, m) => { let b = 1e9; for (let q = 0; q + 3 < m.length; q += 2) { const ax = m[q], ay = m[q + 1], vx = m[q + 2] - ax, vy = m[q + 3] - ay, L2 = vx * vx + vy * vy || 1; let t = ((x - ax) * vx + (y - ay) * vy) / L2; t = Math.max(0, Math.min(1, t)); b = Math.min(b, Math.hypot(x - ax - t * vx, y - ay - t * vy)) } return b }
function tplP(F, m, w = 2.6) {
    const xs = [], ys = []; for (let q = 0; q < m.length; q += 2) { xs.push(m[q]); ys.push(m[q + 1]) }
    const pts = []
    for (let y = Math.floor(Math.min(...ys) - w); y <= Math.max(...ys) + w; y++) for (let x = Math.floor(Math.min(...xs) - w); x <= Math.max(...xs) + w; x++) {
        if (!opaque(F, x, y) || segD(x, y, m) > w) continue
        const i = (y * F.W + x) * 4; pts.push([x - m[0], y - m[1], F.d[i], F.d[i + 1], F.d[i + 2]])
    }
    return { m, pts }
}
function scP(F, T, px0, py0, a) {
    const c = Math.cos(a), s = Math.sin(a); let sc = 0
    for (const [rx, ry, r, g, b] of T.pts) {
        const x = Math.round(px0 + rx * c - ry * s), y = Math.round(py0 + rx * s + ry * c)
        if (x < 0 || y < 0 || x >= F.W || y >= F.H) { sc -= 0.5; continue }
        const i = (y * F.W + x) * 4; if (F.d[i + 3] < 100) { sc -= 0.6; continue }
        const dd = Math.abs(F.d[i] - r) + Math.abs(F.d[i + 1] - g) + Math.abs(F.d[i + 2] - b); sc += dd < 24 ? 1 : dd < 90 ? 0.35 : 0
    }
    return sc / T.pts.length
}
function trP(F, T, p, R, RA) {
    let best = { s: -9 }; const st = R > 8 ? 2 : 1
    for (let dy = -R; dy <= R; dy += st) for (let dx = -R; dx <= R; dx += st) for (let da = -RA; da <= RA + 1e-9; da += (RA > 0.4 ? 0.08 : 0.04)) { const s = scP(F, T, p[0] + dx, p[1] + dy, p[2] + da); if (s > best.s) best = { s, x: p[0] + dx, y: p[1] + dy, a: p[2] + da } }
    const b0 = best
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (let da = -0.04; da <= 0.041; da += 0.02) { const s = scP(F, T, b0.x + dx, b0.y + dy, b0.a + da); if (s > best.s) best = { s, x: b0.x + dx, y: b0.y + dy, a: b0.a + da } }
    return best
}
function fullP(F, T, cx, cy, R = 24) { // 大範圍（任何角度）找一次，用在一列的第一格
    let best = { s: -9 }
    for (let ai = 0; ai < 63; ai++) { const a = ai * 0.1; for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) { const s = scP(F, T, cx + dx, cy + dy, a); if (s > best.s) best = { s, x: cx + dx, y: cy + dy, a } } }
    const b0 = best
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) for (let da = -0.06; da <= 0.061; da += 0.02) { const s = scP(F, T, b0.x + dx, b0.y + dy, b0.a + da); if (s > best.s) best = { s, x: b0.x + dx, y: b0.y + dy, a: b0.a + da } }
    return best
}
const xf = (m, x, y, a) => { const c = Math.cos(a), s = Math.sin(a), out = []; for (let q = 0; q < m.length; q += 2) { const rx = m[q] - m[0], ry = m[q + 1] - m[1]; out.push(Math.round(x + rx * c - ry * s), Math.round(y + rx * s + ry * c)) } return out }

// ── 方法二：武器專屬顏色找直線（武士刀身；樣板追不到時才用）──
function spec(key, seeds) { // 只出現在武器上的顏色：武器線段 1.6px 內的次數 ÷ 整格的次數 ≥ 0.3
    const cin = new Map(), call = new Map(), cols = ATL[key].cols
    for (let d = 0; d < 8; d++) {
        const F = px(key, d * cols), m = seeds[d]; if (!F || !m) continue
        for (let y = 0; y < F.H; y++) for (let x = 0; x < F.W; x++) {
            const i = (y * F.W + x) * 4; if (F.d[i + 3] < 100) continue
            const k = ck(F, i); call.set(k, (call.get(k) || 0) + 1); if (segD(x, y, m) <= 1.6) cin.set(k, (cin.get(k) || 0) + 1)
        }
    }
    const S = new Map(); for (const [k, n] of cin) { const r = n / call.get(k); if (r >= 0.3 && n >= 3) S.set(k, r) }
    return S
}
function sc2(F, S, x0, y0, a, L) {
    const c = Math.cos(a), s = Math.sin(a); let h = 0, n = 0, miss = 0
    for (let t = 0; t <= L; t += 1) {
        const x = Math.round(x0 + c * t), y = Math.round(y0 + s * t); n++
        if (x < 0 || y < 0 || x >= F.W || y >= F.H) { miss++; continue }
        let best = 0
        for (const [ox, oy] of [[0, 0], [-s, c], [s, -c]]) { const xx = Math.round(x + ox), yy = Math.round(y + oy); if (!opaque(F, xx, yy)) continue; best = Math.max(best, S.get(ck(F, (yy * F.W + xx) * 4)) || 0) }
        if (!best) miss++; h += best
    }
    return h / n - 0.3 * miss / n
}
function find2(F, S, L, cx, cy, R = 40) {
    let best = { s: -9 }
    for (let ai = 0; ai < 72; ai++) { const a = ai * Math.PI / 36; for (let dy = -R; dy <= R; dy += 2) for (let dx = -R; dx <= R; dx += 2) { const s = sc2(F, S, cx + dx, cy + dy, a, L); if (s > best.s) best = { s, x: cx + dx, y: cy + dy, a } } }
    const b0 = best
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) for (let da = -0.06; da <= 0.061; da += 0.02) { const s = sc2(F, S, b0.x + dx, b0.y + dy, b0.a + da, L); if (s > best.s) best = { s, x: b0.x + dx, y: b0.y + dy, a: b0.a + da } }
    return best
}
function ext(F, S, b, L) { // 沿直線往兩端延伸，直到連續 3px 沒有武器色
    const c = Math.cos(b.a), s = Math.sin(b.a)
    const okAt = (t) => { const x = Math.round(b.x + c * t), y = Math.round(b.y + s * t); for (const [ox, oy] of [[0, 0], [-s, c], [s, -c]]) { const xx = Math.round(x + ox), yy = Math.round(y + oy); if (opaque(F, xx, yy) && S.has(ck(F, (yy * F.W + xx) * 4))) return true } return false }
    let t0 = 0, t1 = L, g = 0
    for (let t = -1; t > -20; t--) { if (okAt(t)) { t0 = t; g = 0 } else if (++g > 2) break }
    g = 0; for (let t = L + 1; t < L + 25; t++) { if (okAt(t)) { t1 = t; g = 0 } else if (++g > 2) break }
    return [b.x + c * t0, b.y + s * t0, b.x + c * t1, b.y + s * t1]
}
const orient = (m, an) => { const cx = an.ax, cy = an.ay - 34; const r = Math.hypot(m[0] - cx, m[1] - cy) <= Math.hypot(m[2] - cx, m[3] - cy) ? m : [m[2], m[3], m[0], m[1]]; return r.map(Math.round) } // 靠近身體的一端當握柄

// ── 方法三：法杖寶珠的專屬顏色（法師；連施法、翻滾都有）──
function orb(F, color) { // 最大的一團寶珠色（2px 內相連），回傳 [中心 x, 中心 y, 像素數]
    const seen = new Uint8Array(F.W * F.H); let best = null
    for (let y = 0; y < F.H; y++) for (let x = 0; x < F.W; x++) {
        const i = (y * F.W + x) * 4; if (seen[y * F.W + x] || F.d[i + 3] < 100 || ck(F, i) !== color) continue
        const st = [[x, y]], cm = []; seen[y * F.W + x] = 1
        while (st.length) { const [qx, qy] = st.pop(); cm.push([qx, qy]); for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = qx + dx, ny = qy + dy; if (nx < 0 || ny < 0 || nx >= F.W || ny >= F.H || seen[ny * F.W + nx]) continue; const j = (ny * F.W + nx) * 4; if (F.d[j + 3] >= 100 && ck(F, j) === color) { seen[ny * F.W + nx] = 1; st.push([nx, ny]) } } }
        if (!best || cm.length > best.length) best = cm
    }
    if (!best || best.length < 4) return null
    let sx = 0, sy = 0; for (const p of best) { sx += p[0]; sy += p[1] }
    return [sx / best.length, sy / best.length, best.length]
}

// ── 每個職業的量測流程 ────────────────────────────────
function bake(key) {
    const C = SEEDS.classes[key], cols = ATL[key].cols, an = C.anchor, nf = C.frames, out = {}
    const seeds = C.seeds.map(s => s && s.slice())
    const S = C.method === 'template+color' ? spec(key, seeds) : null
    for (let dir = 0; dir < 8; dir++) {
        const ref = seeds[dir]; if (!ref || (C.skipDirs || []).includes(dir)) continue
        const F0 = px(key, dir * cols), T = tplP(F0, ref, C.w || 2.6)
        const ro = C.method === 'orb' ? orb(F0, parseInt(C.color, 16)) : null
        for (const r8 of C.rows) {
            const act = ACTS[r8], n = nf[act]; let p = [ref[0], ref[1], 0], have = false
            for (let f = 0; f < n; f++) {
                const idx = (ROW[act] + dir) * cols + f, F = px(key, idx); if (!F) continue
                let seg = null
                if (C.method === 'orb') {
                    const o = orb(F, parseInt(C.color, 16))
                    if (o && ro && o[2] <= 45 && Math.hypot(o[0] - ro[0], o[1] - ro[1]) < 40) { const dx = o[0] - ro[0], dy = o[1] - ro[1]; seg = [ref[0] + dx, ref[1] + dy, o[0], o[1]].map(Math.round) } // 寶珠移多少，整支法杖跟著平移
                } else {
                    const b = trP(F, T, p, 5, 0.2)
                    if (b.s >= 0.55) { seg = xf(ref, b.x, b.y, b.a); p = [b.x, b.y, b.a] }
                    else if (S) { const g = find2(F, S, C.colorLen, an.ax, an.ay - 34, 30); if (g.s >= 0.45) seg = orient(ext(F, S, g, C.colorLen), an) }
                    else if (C.method === 'template+chain' && f === 0 && act !== 'idle') { const g = fullP(F, T, ref[0], ref[1], 20); if (g.s >= 0.38) { seg = xf(ref, g.x, g.y, g.a); p = [g.x, g.y, g.a] } }
                    else if (C.method === 'template+chain' && have) { const b2 = trP(F, T, p, 6, 0.25); if (b2.s >= 0.35) { seg = xf(ref, b2.x, b2.y, b2.a); p = [b2.x, b2.y, b2.a] } }
                }
                if (seg) { out[idx] = seg; have = true }
            }
        }
        if (C.method === 'template+chain') { // 弓手行走：用前一格當樣板一路接下去（弓在行走時會轉，和待機樣板差太多）
            const wr = (ROW.walk + dir) * cols, g = fullP(px(key, wr), T, ref[0], ref[1], 20)
            chain(key, dir, C.walkSeeds && C.walkSeeds[dir] ? C.walkSeeds[dir] : xf(ref, g.x, g.y, g.a), C.walkSeeds && C.walkSeeds[dir] ? 0.45 : 0.5, nf.walk, out)
        }
    }
    return filter(key, out, seeds)
}
function chain(key, dir, seed, minS, n, out) {
    const cols = ATL[key].cols; let Fp = px(key, (ROW.walk + dir) * cols), m = seed
    out[(ROW.walk + dir) * cols] = m
    for (let f = 1; f < n; f++) {
        const idx = (ROW.walk + dir) * cols + f, F = px(key, idx); if (!F) break
        const b = trP(F, tplP(Fp, m, 3), [m[0], m[1], 0], 5, 0.25); if (b.s < minS) break
        m = xf(m, b.x, b.y, b.a); out[idx] = m; Fp = F
    }
}
function filter(key, out, seeds) { // 同一列的離群值：握柄離中位數 > 16、長度不合理、離身體太遠
    const cols = ATL[key].cols, an = SEEDS.classes[key].anchor, rows = {}, keep = {}; let drop = 0
    for (const [i, v] of Object.entries(out)) { const r = Math.floor(+i / cols); (rows[r] = rows[r] || []).push([+i, v]) }
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1]
    for (const [r, list] of Object.entries(rows)) {
        const ref = seeds[r % 8] || list[0][1], refL = Math.hypot(ref[2] - ref[0], ref[3] - ref[1])
        const mx = med(list.map(e => e[1][0])), my = med(list.map(e => e[1][1]))
        for (const [i, v0] of list) {
            const v = [v0[0], v0[1], v0[v0.length - 2], v0[v0.length - 1]].map(Math.round)
            const L = Math.hypot(v[2] - v[0], v[3] - v[1])
            if (Math.hypot(v[0] - mx, v[1] - my) > 16 || L < refL * 0.45 || L > refL * 1.7 || Math.hypot(v[0] - an.ax, v[1] - (an.ay - 34)) > 60) { drop++; continue }
            keep[i] = v
        }
    }
    return { seg: keep, drop }
}

// ── 打包格式（和 game.js 的 awkW 對應）：格子編號差值（1 碼 36 進位，或 ~差值.）＋ 4 個 2 碼 16 進位座標 ──
function pack(seg) {
    let s = '', prev = -1
    for (const i of Object.keys(seg).map(Number).sort((a, b) => a - b)) {
        const d = i - prev; prev = i
        s += (d < 36 ? d.toString(36) : '~' + d.toString(36) + '.') + seg[i].map(x => Math.max(0, Math.min(255, x)).toString(16).padStart(2, '0')).join('')
    }
    return s
}
function unpack(s) {
    const o = {}; let i = 0, idx = -1
    while (i < s.length) { let d; if (s[i] === '~') { const j = s.indexOf('.', i); d = parseInt(s.slice(i + 1, j), 36); i = j + 1 } else d = parseInt(s[i++], 36); idx += d; const v = []; for (let k = 0; k < 4; k++, i += 2) v.push(parseInt(s.slice(i, i + 2), 16)); o[idx] = v }
    return o
}

// ── 快速檢查：缺格、相鄰格跳動、尖端落在透明處 ──
function check(key, seg) {
    const C = SEEDS.classes[key], cols = ATL[key].cols, rep = { 有資料: 0, 缺格: 0, 跳動: [], 尖端透明: [] }
    for (const r8 of C.rows) for (let dir = 0; dir < 8; dir++) {
        if ((C.skipDirs || []).includes(dir)) continue
        let prev = null
        for (let f = 0; f < C.frames[ACTS[r8]]; f++) {
            const idx = (r8 * 8 + dir) * cols + f, v = seg[idx]
            if (!v) { rep.缺格++; prev = null; continue }
            rep.有資料++
            if (prev && Math.hypot(v[0] - prev[0], v[1] - prev[1]) > 12) rep.跳動.push(idx)
            const F = px(key, idx); let ok = false; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) ok ||= opaque(F, v[2] + dx, v[3] + dy)
            if (!ok) rep.尖端透明.push(idx)
            prev = v
        }
    }
    return rep
}
function sheet(key, seg) {
    const C = SEEDS.classes[key], a = ATL[key], cols = a.cols, cw = a.cw, ch = a.ch
    const rows = []; for (const r8 of C.rows) for (let dir = 0; dir < 8; dir++) rows.push([r8, dir])
    const W = cw * cols, H = ch * rows.length, d = new Uint8Array(W * H * 4)
    for (let i = 0; i < W * H; i++) { d[i * 4] = 46; d[i * 4 + 1] = 74; d[i * 4 + 2] = 46; d[i * 4 + 3] = 255 }
    const put = (x, y, r, g, b) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = (y * W + x) * 4; d[o] = r; d[o + 1] = g; d[o + 2] = b }
    rows.forEach(([r8, dir], ri) => {
        for (let f = 0; f < C.frames[ACTS[r8]]; f++) {
            const idx = (r8 * 8 + dir) * cols + f, F = px(key, idx), ox = f * cw, oy = ri * ch; if (!F) continue
            for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const s = (y * cw + x) * 4, al = F.d[s + 3] / 255; if (!al) continue; const o = ((oy + y) * W + ox + x) * 4; for (let k = 0; k < 3; k++) d[o + k] = Math.round(d[o + k] * (1 - al) + F.d[s + k] * al) }
            const v = seg[idx]; if (!v) { for (let k = 0; k < 10; k++) { put(ox + 4 + k, oy + 4 + k, 255, 60, 60); put(ox + 13 - k, oy + 4 + k, 255, 60, 60) } continue } // 紅叉＝沒有資料
            const n = Math.ceil(Math.hypot(v[2] - v[0], v[3] - v[1])) || 1
            for (let t = 0; t <= n; t++) put(ox + Math.round(v[0] + (v[2] - v[0]) * t / n), oy + Math.round(v[1] + (v[3] - v[1]) * t / n), 0, 255, 255)
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) put(ox + v[2] + dx, oy + v[3] + dy, 255, 0, 255)
        }
    })
    const dir = path.join(os.tmpdir(), 'oldland-weapon-anchor'); fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, key + '.png'); fs.writeFileSync(file, pngEncode(W, H, d)); return file
}

// ── 主程式 ───────────────────────────────────────────
const GAME = path.join(ROOT, 'src/game.js')
let game = fs.readFileSync(GAME, 'utf8')
const WP_RE = /const AWK_WP = \{\r?\n([\s\S]*?)\r?\n\}/ // game.js 在 Windows 取出時可能是 CRLF
const curWP = {}; for (const m of (game.match(WP_RE)?.[1] || '').matchAll(/(\w+): '([^']*)'/g)) curWP[m[1]] = m[2]
const result = {}, src = {}
{ // 一致性檢查：AWK_WP 的每個職業都要在 AWK_ROWS 有資料列（否則遊戲端 awkW 不畫光）
    const rows = (game.match(/const AWK_ROWS = \{([^}]*)\}/) || [])[1] || ''
    for (const key of Object.keys(SEEDS.classes)) if (!new RegExp('\\b' + key + ': \\[').test(rows)) console.log(`⚠ ${key}：game.js 的 AWK_ROWS 沒有這個職業（遊戲裡不會畫武器光）→ 執行 --write`)
}
for (const key of Object.keys(SEEDS.classes)) {
    const t0 = Date.now(), r = bake(key), s = pack(r.seg)
    result[key] = s; src[key] = srcSig(key)
    const cur = unpack(curWP[key] || ''), ks = new Set([...Object.keys(cur), ...Object.keys(r.seg)])
    let same = 0, diff = 0, maxD = 0
    for (const k of ks) { const a = cur[k], b = r.seg[k]; if (a && b) { const dd = Math.max(...a.map((v, i) => Math.abs(v - b[i]))); maxD = Math.max(maxD, dd); dd <= 1 ? same++ : diff++ } else diff++ }
    const c = check(key, r.seg)
    console.log(`${key}: ${Object.keys(r.seg).length} 格（離群剔除 ${r.drop}），${((Date.now() - t0) / 1000).toFixed(1)} 秒；和現有資料相同 ${same}、不同 ${diff}（同格最大差 ${maxD}px）`)
    console.log(`  檢查：有資料 ${c.有資料}、缺格 ${c.缺格}（遊戲裡用同一列最近的格子代替）、相鄰跳動 >12px ${c.跳動.length}${c.跳動.length ? ' ' + c.跳動.slice(0, 12).join(',') : ''}、尖端在透明處 ${c.尖端透明.length}${c.尖端透明.length ? ' ' + c.尖端透明.slice(0, 12).join(',') : ''}`)
    console.log(`  素材版本 ${src[key]}${game.includes(`${key}: '${src[key]}'`) ? '（和 game.js 的 AWK_SRC 相同）' : '（和 game.js 的 AWK_SRC 不同：素材換過了，需要 --write）'}`)
    if (SHEET === key || SHEET === 'all') console.log('  檢查圖：' + sheet(key, r.seg))
}
if (WRITE) {
    const eol = game.includes('\r\n') ? '\r\n' : '\n', wp = 'const AWK_WP = {' + eol + Object.entries(result).map(([k, v]) => `    ${k}: '${v}',`).join(eol) + eol + '}'
    game = game.replace(WP_RE, () => wp)
    const sl = 'const AWK_SRC = { ' + Object.entries(src).map(([k, v]) => `${k}: '${v}'`).join(', ') + ' }'
    game = game.replace(/const AWK_SRC = \{[^\n]*\}/, () => sl)
    // AWK_ROWS（有量測資料的動作列）也一起寫：v1.15.0 新增聖騎士／闇騎士時只寫了 AWK_WP，手寫的 AWK_ROWS 漏了這兩個職業，遊戲每幀拋例外（2026-12-14 P0）
    const rl = Object.entries(SEEDS.classes).map(([k, c]) => `${k}: [${c.rows.join(', ')}]`).join(', ')
    game = game.replace(/const AWK_ROWS = \{[^}]*\}/, () => 'const AWK_ROWS = { ' + rl + ' }')
    fs.writeFileSync(GAME, game); console.log('已寫回 src/game.js（AWK_WP、AWK_SRC、AWK_ROWS）。記得換 ?v= 並在 Beta 實機看一遍。')
}
