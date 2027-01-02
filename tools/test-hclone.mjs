// 村莊掛機分身（T-HCLONE）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-hclone.mjs [--port 位移] [--shots 資料夾] [--cpu 4] [--only rule|walk|act|say|bg|perf|shot] [--touch]
// 驗證：生成與消失規則（自動狩獵名片、兩場之間、停止、離開、名冊過期、同帳號本人在村莊、同帳號兩條連線、封鎖、上限）、
//       路線不離開村道也不進建築、碎念的頻率與不重疊、背景狩獵回名片、繪製成本。沒涵蓋：真手機、正式中繼、兩台真的裝置。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, SHOTS = opt('shots', ''), ONLY = opt('only', ''), on = (k) => !ONLY || ONLY === k, TOUCH = argv.includes('--touch')
let kill = () => {}, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
try {
    const { c, kill: k0 } = await boot({ port: +opt('port', 84), limit: 600000, touch: TOUCH, ...(TOUCH ? { w: 740, h: 360 } : {}) }); kill = k0
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
    const ev = (x) => evaluate(c, x)
    const shot = async (n) => { if (!SHOTS) return; const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }); fs.writeFileSync(path.join(SHOTS, n + (TOUCH ? '-m' : '') + '.jpg'), Buffer.from(s.data, 'base64')) }
    await ev(`(() => { const g = window.__game, D = window.D = {}; g.Q.dlg = false
        const hex = (i) => i.toString(16).padStart(15, '0')
        D.id = (i) => 'hc' + i
        // 一位玩家的名片：st 0 村莊／1 出征／3 自動狩獵；t 戰鬥秒數（0＝人在村莊）；acct 帳號（預設每人一個）
        D.card = (i, st, t, o = {}) => { const k = 'k' + hex(i), id = D.id(i), v = 'v' + hex(o.acct || i)
            g.WHO.m.set(k, { rec: { k, i: id, n: o.name || '掛機' + i, g: 0, v, p: 'x' }, t: performance.now() })
            const a = [o.x || 900, o.y || 800, 2, 0, st, '', 0, 0, t, o.cls || 0, 0, 0, 0, 0, '', '', 30, 0, '', 0, 0, '', 0, '', 0, '', k, o.conn || 1]
            g.netMsg('p/' + id, new TextEncoder().encode(JSON.stringify(a))); return g.NET.others.get(id) }
        D.raw = (i, txt) => g.netMsg('p/' + D.id(i), new TextEncoder().encode(txt))
        D.sync = () => { g.hcSync(performance.now()); return [...g.HC.m.keys()] }
        D.has = (i) => g.HC.m.has(D.id(i))
        D.drawn = (i) => { g.renderTown(); const o = g.NET.others.get(D.id(i)); return !!o && !o.st && !o.far }
        D.reset = () => { g.NET.others.clear(); g.NET.pres.clear(); g.HC.h.clear(); g.HC.m.clear() }
        D.at = (x, y) => { const p = g.T.p; p.x = x; p.y = y; p.moving = false }
        document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); return 1 })()`)

    if (on('rule')) {
    console.log('生成與消失')
    const r = await ev(`(() => { const g = window.__game, r = {}; D.reset()
        D.card(1, 3, 40); D.sync(); r.spawn = D.has(1); r.name = g.HC.m.get(D.id(1)).tag; r.one = g.HC.m.size
        D.card(1, 3, 41); D.card(1, 3, 42); D.sync(); r.still1 = g.HC.m.size                                   // 重複的名片：還是一個
        const c1 = g.HC.m.get(D.id(1))
        D.card(1, 3, 0); D.sync(); r.between = D.has(1) && g.HC.m.get(D.id(1)) === c1; r.betweenReal = D.drawn(1) // 兩場之間人回到村莊：分身不換、不畫本人
        D.card(1, 3, 55); D.sync(); r.again = g.HC.m.get(D.id(1)) === c1
        D.card(1, 1, 60); r.manual = D.has(1)                                                                 // 接手操作（一般出征）：不等核對，馬上消失
        D.card(1, 3, 70); D.sync(); r.re = D.has(1) && g.HC.m.get(D.id(1)) !== c1                             // 再開始自動狩獵：重新生成
        D.card(1, 0, 0); r.town = D.has(1); r.townReal = D.drawn(1)                                           // 停止、回到村莊：分身消失、本人出現
        D.card(2, 3, 30); D.sync(); D.raw(2, ''); r.leave = D.has(2)                                          // 離開（登出、關頁面）
        D.card(3, 3, 30); D.sync(); D.raw(3, 'A1'); D.sync(); r.away = D.has(3)                               // 切到背景：先留著
        D.raw(3, 'H1,k' + (3).toString(16).padStart(15, '0')); g.NET.others.delete(D.id(3)); D.sync(); r.beat = D.has(3) // 背景狩獵的訊號：村莊名單清掉了，分身還在
        g.NET.pres.get(D.id(3)).exp = 0; D.sync(); r.expire = D.has(3)                                        // 名冊過期
        D.card(4, 3, 30, { acct: 44 }); D.sync(); r.a4 = D.has(4)
        D.card(5, 0, 0, { acct: 44 }); D.sync(); r.sameReal = D.has(4)                                        // 同一個帳號的本人在村莊（另一條連線）
        D.reset(); D.card(6, 3, 30, { acct: 66 }); D.sync(); const c6 = g.HC.m.get(D.id(6)); c6.x = 777
        const o7 = D.card(7, 3, 30, { acct: 66 }); o7.first = performance.now() + 5; D.sync(); r.dup = [D.has(6), D.has(7), g.HC.m.size, g.HC.m.get(D.id(7)).x] // 同帳號兩條連線：只留新的，位置接著走
        D.reset(); const hex = (i) => i.toString(16).padStart(15, '0'); g.save.set = g.save.set || {}; const b0 = g.save.set.blk; g.save.set.blk = [['v' + hex(8), 'x']]; D.card(8, 3, 30); D.sync(); r.block = D.has(8); r.blkOn = g.setOf().blk.length; g.save.set.blk = b0
        D.reset(); D.card(9, 3, 30); g.WHO.m.delete('k' + hex(9)); D.sync(); r.noName = D.has(9)               // 名字還沒向伺服器核對：不畫
        D.reset(); for (let i = 0; i < 40; i++) D.card(100 + i, 3, 30, { cls: 0 }); D.sync(); r.cap = g.HC.m.size
        D.reset(); for (let i = 0; i < 13; i++) D.card(200 + i, 3, 30, { cls: i }); D.sync(); r.pages = new Set([...g.HC.m.values()].map((c) => c.cls)).size; r.pn = g.HC.m.size
        r.mob = 'ontouchstart' in window; r.self = [...g.HC.m.values()].some((c) => c.name === g.save.name)
        D.reset(); return r })()`)
    ok(r.spawn && r.one === 1 && r.name.startsWith('🤖 掛機1'), '自動狩獵中 → 生成一個分身，名字前有 🤖', r)
    ok(r.still1 === 1 && r.between && !r.betweenReal && r.again, '重複名片、兩場之間回村：還是同一個分身，不同時畫本人', r)
    ok(!r.manual && r.re, '接手操作立刻消失；再次自動狩獵重新生成', r)
    ok(!r.town && r.townReal, '停止狩獵回到村莊：分身消失、本人出現', r)
    ok(!r.leave, '離開遊戲：立刻消失'); ok(r.away && r.beat && !r.expire, '切到背景繼續掛：分身留著；在線名冊過期就消失', r)
    ok(r.a4 && !r.sameReal, '同一個帳號的本人出現在村莊：不顯示分身', r)
    ok(!r.dup[0] && r.dup[1] && r.dup[2] === 1 && r.dup[3] === 777, '同一個帳號兩條連線：只有一個分身（留新的、位置延續）', r.dup)
    ok(!r.block && !r.noName, '封鎖的人、名字還沒核對的人：不顯示', r)
    const cap = r.mob ? 6 : 12, pg = r.mob ? 1 : 3
    ok(r.cap === cap, `40 人同時掛機：最多 ${cap} 個分身`, r); ok(r.pages <= pg + 1 && r.pn <= cap, `13 種職業：最多多載 ${pg} 組職業圖（畫了 ${r.pages} 種職業、${r.pn} 個）`, r)
    }

    if (on('walk')) {
    console.log('路線（模擬 20 分鐘）')
    const w = await ev(`(() => { const g = window.__game; D.reset(); for (let i = 0; i < 12; i++) D.card(300 + i, 3, 30); D.sync()
        const N = g.HC_N, E = g.HC_E, seg = []; E.forEach((nb, a) => nb.forEach((b) => { if (a < b) seg.push([N[a], N[b]]) }))
        const sym = E.every((nb, a) => nb.every((b) => E[b].includes(a))), W = g.TOWN_OBJ.filter((o) => o.t.r).map((o) => [o.x, o.y, o.t.r]), WN = [...W, ...g.NPCS.filter((n) => !n.on || n.on()).map((n) => [n.x, n.y, 6])] // 路線本身離碰撞範圍（含 NPC）至少 18 px：分身各自左右偏 16 px 也碰不到
        const edgeIn = []; for (const [a, b] of seg) for (let s = 0; s <= 20; s++) { const x = a[0] + (b[0] - a[0]) * s / 20, y = a[1] + (b[1] - a[1]) * s / 20; for (const [ox, oy, r] of WN) if (Math.hypot(x - ox, (y - oy) * 1.6) < r + 18) edgeIn.push([Math.round(x), Math.round(y), ox, oy, r]) }
        let offN = 0, off = 0, inB = 0, stop = 0, tot = 0, maxStill = 0; const visit = new Set(), still = new Map()
        for (let f = 0; f < 20 * 60 * 30; f++) { g.hcTick(1 / 30)
            if (f % 6) continue
            for (const c of g.HC.m.values()) { tot++; visit.add(c.node); if (!c.walk) { stop++; still.set(c, (still.get(c) || 0) + 0.2); maxStill = Math.max(maxStill, still.get(c)) } else still.set(c, 0)
                let d = 1e9; for (const [a, b] of seg) { const ux = b[0] - a[0], uy = b[1] - a[1], t = Math.max(0, Math.min(1, ((c.x - a[0]) * ux + (c.y - a[1]) * uy) / (ux * ux + uy * uy))); d = Math.min(d, Math.hypot(c.x - a[0] - ux * t, c.y - a[1] - uy * t)) }
                if (d > 24 && !c.go) off++; if (c.go) offN++
                for (const [ox, oy, r] of W) if (Math.hypot(c.x - ox, (c.y - oy) * 1.6) < r) inB++ } }
        return { n: g.HC.m.size, sym, edgeIn, off, offN, inB, stopPct: Math.round(stop / tot * 100), nodes: visit.size, all: N.length, maxStill: +maxStill.toFixed(1) } })()`)
    ok(w.n === (TOUCH ? 6 : 12) && w.sym && !w.edgeIn.length, '路線圖對稱，沒有一段路穿過建築、樹、水池的碰撞範圍', w)
    ok(w.off === 0 && w.inB === 0 && w.offN > 0, `走路都在村道上（偏離 ${w.off} 次）；到路旁空地做動作的取樣 ${w.offN} 次，進入碰撞範圍 ${w.inB} 次`, w)
    ok(w.nodes >= w.all - 2 && w.stopPct > 5 && w.stopPct < 60 && w.maxStill <= 40, `走遍 ${w.nodes}／${w.all} 個節點，${w.stopPct}% 的時間停著，最久停 ${w.maxStill} 秒`, w)
    }

    if (on('act')) {
    console.log('閒晃行為（模擬 20 分鐘）')
    const a = await ev(`(() => { const g = window.__game, r = {}; D.reset(); for (let i = 0; i < 12; i++) D.card(700 + i, 3, 30); D.sync()
        const cs = [...g.HC.m.values()], per = cs.map(() => ({ act: [0, 0, 0, 0], stop: 0, n: 0, dash: 0, ra: 0 })), seen = [0, 0, 0, 0]; let maxLie = 0, maxSame = 0, dash = 0, ra = 0, sw = 0, bad = 0
        for (let f = 0; f < 20 * 60 * 30; f++) { g.hcTick(1 / 30); if (f % 6) continue
            const now = [0, 0, 0, 0]; cs.forEach((c, i) => { const p = per[i]; p.n++; if (c.wait > 0) { p.stop++; p.act[c.act]++; now[c.act]++; seen[c.act]++; if (c.walk || c.dash > 0 || c.ra > 0) bad++ } else { if (c.dash > 0) { p.dash++; dash++ } if (c.ra > 0) { p.ra++; ra++ } } })
            maxLie = Math.max(maxLie, now[3]); maxSame = Math.max(maxSame, now[2], now[3]) }
        for (let i = 1; i < per.length; i++) sw += 0
        r.seen = seen; r.maxLie = maxLie; r.maxSame = maxSame; r.dash = dash; r.ra = ra; r.bad = bad
        r.kinds = new Set(cs.map((c) => c.kind)).size; r.stop = per.map((p) => Math.round(p.stop / p.n * 100)); r.spd = cs.map((c) => Math.round(c.spd)); r.fav = per.map((p) => p.act.indexOf(Math.max(...p.act)))
        const c0 = cs[0], k0 = [c0.kind, c0.pz, c0.spd]; D.reset(); D.card(700, 3, 30); D.sync(); const c1 = g.HC.m.get(D.id(700)); r.same = c1 !== c0 && c1.kind === k0[0] && c1.pz === k0[1] && c1.spd === k0[2]
        c1.act = 3; c1.T = 20; c1.wait = 15; r.lie = g.hcLie(c1); g.renderTown(); D.card(700, 0, 0); r.gone = g.HC.m.has(D.id(700))
        D.reset(); return r })()`)
    ok(a.seen.every((n) => n > 0) && a.dash > 0 && a.ra > 0 && !a.bad, `四種停留行為都出現（發呆／張望／練武／躺下取樣 ${a.seen.join('／')} 次），走路時有翻滾 ${a.dash}、邊走邊練 ${a.ra}`, a)
    ok(a.maxLie <= 3, `同時躺著的最多 ${a.maxLie} 個（12 個分身）；同時做同一件事（練武或躺下）最多 ${a.maxSame} 個`, a)
    ok(a.kinds >= 3 && new Set(a.stop).size >= 6 && Math.max(...a.spd) - Math.min(...a.spd) >= 12 && new Set(a.fav).size >= 2, `每個分身節奏不同：${a.kinds} 種個性，停留時間佔 ${Math.min(...a.stop)}～${Math.max(...a.stop)}%，步伐 ${Math.min(...a.spd)}～${Math.max(...a.spd)}`, a)
    ok(a.same && a.lie && !a.gone, '同一位玩家每次都是同一種個性；躺著的分身在本人回村時一樣立刻消失', a)
    }

    if (on('say')) {
    console.log('碎念（模擬 30 分鐘，鏡頭在廣場）')
    const s = await ev(`(() => { const g = window.__game; D.reset(); D.at(950, 640); g.renderTown(); for (let i = 0; i < 12; i++) D.card(400 + i, 3, 30); D.sync()
        let n = 0, zn = 0, maxTalk = 0, near = 0, rep = 0, fast = 1e9; const last = new Map(), lines = new Set(), prev = new Map(), hist = []
        for (let f = 0; f < 30 * 60 * 30; f++) { g.hcTick(1 / 30); const t = f / 30; let talk = 0; const sp = []
            for (const c of g.HC.m.values()) { if (c.sayT > 0) { talk++; sp.push(c) } const was = prev.get(c) || 0
                if (c.sayT > was + 1) { n++; lines.add(c.say); const zz = g.HC_ZZ.includes(c.say); if (zz) zn++; else { if (hist.slice(-5).includes(c.say)) rep++; hist.push(c.say) } if (last.has(c)) fast = Math.min(fast, t - last.get(c)); last.set(c, t); if (!c.vis) near++ }
                prev.set(c, c.sayT) }
            maxTalk = Math.max(maxTalk, talk) }
        const q = g.Q.dlg; g.Q.dlg = true; let busy = 0; for (const c of g.HC.m.values()) { c.sayT = 0; c.cd = 0 } g.HC.sayT = 0; for (let f = 0; f < 600; f++) { g.hcTick(1 / 30); for (const c of g.HC.m.values()) if (c.sayT > 0) busy++ } g.Q.dlg = q
        return { n, perMin: +(n / 30).toFixed(1), maxTalk, off: near, rep, fast: +fast.toFixed(0), zn, lines: [...lines].filter((x) => !g.HC_ZZ.includes(x)).length, total: g.HC_LINES.length, busy, chat: document.querySelectorAll('#chatLog *').length } })()`)
    ok(s.n > 20 && s.perMin <= 9 && s.maxTalk <= 2, `30 分鐘說了 ${s.n} 句（每分鐘 ${s.perMin} 句），同時最多 ${s.maxTalk} 個泡泡`, s)
    ok(s.fast >= 45 && s.off === 0 && s.rep === 0, `同一個分身兩句至少隔 ${s.fast} 秒；畫面外的不說；最近 5 句不重複`, s)
    ok(s.lines >= s.total * 0.8 && s.busy === 0, `用到 ${s.lines}／${s.total} 句台詞（另有 ${s.zn} 句夢話）；開著視窗時不冒新的泡泡`, s)
    }

    if (on('bg')) {
    console.log('背景狩獵：回名片給剛進村的人')
    const b = await ev(`(() => { const g = window.__game, out = [], c = g.NET.c, r = {}
        const hid = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden'); Object.defineProperty(document, 'hidden', { get: () => true, configurable: true })
        const c0 = g.NET.c, on0 = g.NET.bon, kid0 = g.SK.kid, H = g.hcHunt, pub0 = H && H.pub
        g.NET.c = { conn: 7, online: true, pub: (s, m) => { out.push([s, m]); return true }, wake() {}, sub() {}, unsub() {}, close() {} }; g.NET.bon = 1; g.SK.kid = g.SK.kid || 'k00000000000000f'; g.NET.tk.n = 8
        if (H) H.pub = () => 1
        g.netAnswer('newbie1', 'c'); r.hunt = out.map((x) => x[1].split('|')[1][0]).join(''); r.to = out.every((x) => x[0] === 'w/newbie1'); r.len = out.map((x) => x[1].length)
        const card = out[0] && out[0][1]; out.length = 0
        if (H) H.pub = () => 0
        g.netAnswer('newbie2', 'c'); r.idle = out.map((x) => x[1].split('|')[1][0]).join('')
        out.length = 0; if (H) H.pub = () => 1; g.NET.tk.n = 1; g.NET.tk.t = performance.now(); g.netAnswer('newbie3', 'c'); r.low = out.map((x) => x[1].split('|')[1][0]).join('')
        if (H) H.pub = pub0; g.NET.c = c0; g.NET.bon = on0; g.SK.kid = kid0; if (hid) delete document.hidden
        // 收的那一邊：把名片當成別人（換一個大廳代號）回給我的
        D.reset(); const a = JSON.parse(card.slice(card.indexOf('[')))
        r.st = a[4]; const k = 'k' + (777).toString(16).padStart(15, '0'); a[26] = k; g.WHO.m.set(k, { rec: { k, i: 'bgpeer', n: '背景掛機', g: 0, v: 'v' + (777).toString(16).padStart(15, '0'), p: 'x' }, t: performance.now() })
        const te = new TextEncoder(); g.netMsg('w/' + g.NET.id, te.encode('@bgpeer|C' + g.LOBBY.hash(JSON.stringify(a)) + JSON.stringify(a))); g.netMsg('w/' + g.NET.id, te.encode('@bgpeer|H7,' + k))
        D.sync(); r.clone = g.HC.m.has('bgpeer'); r.exp = Math.round((g.NET.pres.get('bgpeer').exp - performance.now()) / 1000)
        g.NET.others.delete('bgpeer'); D.sync(); r.keep = g.HC.m.has('bgpeer'); D.reset(); return r })()`).catch((e) => ({ err: String(e) }))
    ok(b.hunt === 'CH' && b.to && b.st === 3, `背景狩獵中收到報到：先回名片再回在線訊號，只回給那個人（${(b.len || []).join('＋')} 字元）`, b)
    ok(b.idle === 'H' && b.low === 'H', '沒有在狩獵、或額度不夠：只回在線訊號（和以前一樣）', b)
    ok(b.clone && b.keep && b.exp > 120, `收到的人畫出分身，在線名冊有效 ${b.exp} 秒`, b)
    }

    if (on('perf')) {
    console.log('繪製成本（鏡頭在廣場）')
    if (+opt('cpu', 4) > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: +opt('cpu', 4) })
    const pf = await ev(`(async () => { const g = window.__game; D.reset(); D.at(950, 640); for (let i = 0; i < 12; i++) D.card(500 + i, 3, 30, { cls: 0 }); D.sync()
        const keep = new Map(g.HC.m), ring = [0, 1, 2, 3, 4, 5, 6, 7]; let j = 0; for (const c of keep.values()) { const n = g.HC_N[ring[j++ % 8]]; c.x = n[0] + (j > 8 ? 30 : 0); c.y = n[1]; c.born = 1; c.walk = true; c.say = ''; c.sayT = 0 } // 全部擺在畫面裡的圓環上
        const cx = document.querySelector('#game').getContext('2d'), T = [[], [], []] // 0 沒有分身、1 分身、2 分身＋一個泡泡；逐幀輪流量
        const one = keep.values().next().value
        for (let i = 0; i < 900; i++) { const m = i % 3; g.HC.m.clear(); if (m) for (const [k, v] of keep) { v.at += 1 / 60; g.HC.m.set(k, v) } one.say = '怎麼都沒掉寶？'; one.sayT = m === 2 ? 3 : 0
            const t = performance.now(); g.renderTown(); cx.getImageData(0, 0, 1, 1); T[m].push(performance.now() - t); if (i % 15 === 14) await new Promise((r) => setTimeout(r, 0)) }
        const t0 = performance.now(); for (let i = 0; i < 20000; i++) g.hcTick(1 / 60); const tick = (performance.now() - t0) / 20000
        const t1 = performance.now(); for (let i = 0; i < 2000; i++) g.hcSync(performance.now()); const sync = (performance.now() - t1) / 2000
        const st = (a) => { a = a.slice(20).sort((x, y) => x - y); return [a[a.length >> 1], a[(a.length * 0.95) | 0]].map((x) => +x.toFixed(2)) }
        return { n: keep.size, base: st(T[0]), clone: st(T[1]), say: st(T[2]), tick: +(tick * 1000).toFixed(1), sync: +(sync * 1000).toFixed(1) } })()`)
    await c.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    ok(pf.clone[0] - pf.base[0] < 1.5 && pf.say[0] - pf.base[0] < 2, `每次繪製（CPU ÷${opt('cpu', 4)}，中位／p95）沒有分身 ${pf.base.join('／')} ms → ${pf.n} 個分身 ${pf.clone.join('／')} → 加一個泡泡 ${pf.say.join('／')}；每幀更新 ${pf.tick} µs、每秒核對 ${pf.sync} µs`, pf)
    }

    if (on('shot') && SHOTS) {
    console.log('畫面')
    await ev(`(() => { const g = window.__game; D.reset(); const cls = [0, 1, 2, 3, 0, 1, 2, 3, 0, 1, 2, 3]; for (let i = 0; i < 12; i++) D.card(600 + i, 3, 30, { cls: cls[i], name: ['夜貓勇者', '阿明', '打寶不睡覺', '月光騎士', '小雨', '紅裝在哪裡', 'Kevin', '肝帝', '奶茶半糖', '路過的法師', '阿嬤的孫子', '掛網王'][i] }); D.card(620, 0, 0, { x: 1010, y: 650, cls: 1, name: '真人玩家' }); D.sync()
        const ring = [0, 5, 1, 7, 2, 6, 3, 4, 8, 21, 25, 12]; let j = 0; for (const c of g.HC.m.values()) { const a = g.HC_N[ring[j % 12]], nb = g.HC_E[ring[j % 12]], b = g.HC_N[nb[j % nb.length]], k = 0.25 + (j % 3) * 0.2; c.node = nb[j % nb.length]; c.prev = ring[j % 12]; c.x = a[0] + (b[0] - a[0]) * k + c.ox; c.y = a[1] + (b[1] - a[1]) * k + c.oy; c.tx = b[0] + c.ox; c.ty = b[1] + c.oy; c.wait = 0; c.born = 1; c.cd = 999; j++ }
        const v = [...g.HC.m.values()]; v[0].say = '掛了一整晚，紅裝呢？'; v[0].sayT = 99; D.at(950, 640); return 1 })()`)
    await sleep(1500); await shot('plaza')
    await ev(`(() => { const g = window.__game, v = [...g.HC.m.values()]; v[0].sayT = 0; v[5].say = '+9 衝 +10 手會抖。還好我是分身，沒有手。'; v[5].sayT = 99; D.at(800, 760); return 1 })()`)
    await sleep(1200); await shot('south')
    // 閒晃行為：四個職業各擺一個練武、躺下，另外翻滾與邊走邊練
    for (const [nm, el] of [['acts-a', -0.3], ['acts-b', 3]]) {
        await ev(`(() => { const g = window.__game, v = [...g.HC.m.values()], N = g.HC_N; v.forEach((c, j) => { const m = j % 3, col = j % 4, row = (j / 4) | 0; c.go = 0; c.x = c.tx = 690 + col * 150 + row * 20; c.y = c.ty = 800 + row * 100; c.sayT = 0; c.cd = 999; c.dir = [0, 7, 1][row]; c.walk = false; c.dash = 0; c.ra = 0
            if (row === 0) { c.act = 2; c.P = 9; c.T = 500; c.wait = 500 + 0.42 } else if (row === 1) { c.act = 3; c.T = 500; c.wait = 500 - ${el} } else { c.act = 1; c.T = 500; c.wait = 499; c.lk = 999 } })
            v[5].say = 'Zzz……紅裝……'; v[5].sayT = 99; D.at(930, 900); return 1 })()`)
        await sleep(700); await shot(nm) }
    // 路線圖疊在整張村莊地面圖上（世界座標），連同建築、樹、NPC 的碰撞範圍：確認節點真的在村道上
    const map = await ev(`(async () => { const g = window.__game, im = new Image(); im.src = 'assets/town/ground.jpg'; await im.decode(); const k = 0.7, cv = document.createElement('canvas'); cv.width = 1810 * k; cv.height = 1357 * k; const cx = cv.getContext('2d'); cx.scale(k, k); cx.drawImage(im, 0, 0, 1810, 1357)
        cx.fillStyle = 'rgba(255,0,0,0.45)'; for (const o of g.TOWN_OBJ) if (o.t.r) { cx.beginPath(); cx.ellipse(o.x, o.y, o.t.r, o.t.r / 1.6, 0, 0, 7); cx.fill() }
        cx.fillStyle = 'rgba(255,255,0,0.8)'; for (const n of g.NPCS) if (!n.on || n.on()) { cx.beginPath(); cx.arc(n.x, n.y, 12, 0, 7); cx.fill() }
        cx.strokeStyle = 'rgba(255,0,255,0.9)'; cx.lineWidth = 4; cx.fillStyle = '#0ff'; cx.font = 'bold 22px sans-serif'
        g.HC_E.forEach((nb, a) => nb.forEach((b) => { cx.beginPath(); cx.moveTo(...g.HC_N[a]); cx.lineTo(...g.HC_N[b]); cx.stroke() })); g.HC_N.forEach((p, i) => { cx.fillRect(p[0] - 6, p[1] - 6, 12, 12); cx.fillText(i, p[0] + 8, p[1] - 8) })
        return cv.toDataURL('image/jpeg', 0.8) })()`)
    fs.writeFileSync(path.join(SHOTS, 'road-map.jpg'), Buffer.from(map.split(',')[1], 'base64'))
    }
    console.log(bad ? `\n${bad} 項沒過` : '\n全部通過')
} catch (e) { console.error(e); bad++ } finally { kill(); process.exit(bad ? 1 : 0) }
