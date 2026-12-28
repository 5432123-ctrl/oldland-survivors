// 村莊衝刺（T-DASH）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-town-dash.mjs [--port 位移] [--shots 資料夾] [--cpu 4] [--only logic|col|net|perf|touch]
//   touch 要單獨一組（載入前就開觸控）；各組互不相依，可以用不同的 --port 同時跑；perf 量時間，要單獨跑
// 驗證：13 職業的距離與冷卻、移動中＝衝刺／站著＝互動、視窗與冷卻期間、碰撞（含掉幀 20 fps）、封包頻率與大小、別人的畫面、手機手勢、
//       不寫存檔不呼叫伺服器、80 人同畫面的繪製成本。沒涵蓋：真手機、正式中繼（mosquitto）。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, SHOTS = opt('shots', ''), ONLY = opt('only', ''), on = (k) => !ONLY || ONLY === k
let kill = () => {}, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
try {
    const { c, kill: k0 } = await boot({ port: +opt('port', 70), limit: 200000, touch: ONLY === 'touch' }); kill = k0
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
    const ev = (x) => evaluate(c, x)
    await ev(`(() => { const g = window.__game, D = window.D = {}
        D.key = (code, up) => window.dispatchEvent(new KeyboardEvent(up ? 'keyup' : 'keydown', { code, key: code, bubbles: true, cancelable: true }))
        D.free = () => { for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft']) D.key(k, 1) }
        D.at = (x, y) => { const p = g.T.p; p.x = x; p.y = y; p.dashT = p.dashCd = p.blT = 0; p.moving = false }
        D.busy = () => g.townBusy(); g.Q.dlg = false
        window.__send = (i, x, y, dir, mv, cls) => { const k = 'k' + i.toString(16).padStart(15, '0'), id = 'dsh' + i; g.WHO.m.set(k, { rec: { k, i: id, n: '衝刺' + i, g: 0, v: '' }, t: performance.now() }); const a = [x, y, dir, mv, 0, 'x', 0, 0, 0, cls, 0, 0, 0, 0, '', '', 1, 0, '', 0, 0, '', 0, '', 0, '', k, 1]; g.netMsg('p/' + id, new TextEncoder().encode(JSON.stringify(a))); return g.NET.others.get(id) }
        document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); return D.busy() })()`)
    ok(!(await ev('D.busy()')), '進城、沒有視窗開著')

    if (on('logic')) {
    console.log('職業：距離與冷卻')
    const CD = { knight: 2.2, mage: 2.6, archer: 1.8, swordsman: 1.9, paladin: 2.2, darkknight: 2.0, archmage: 2.6, warlock: 2.6, cleric: 2.6, sharpshooter: 1.8, bloodarcher: 1.8, kensei: 1.7, asura: 1.9 }
    const cl = await ev(`(() => { const g = window.__game, out = {}, on = g.ADVT.on, c0 = g.ADVT.cls
        for (const k of ${JSON.stringify(Object.keys(CD))}) { g.ADVT.on = true; g.ADVT.cls = k; D.free(); D.at(850, 1010); const p = g.T.p
            D.key('KeyD'); g.updateTown(1e-6); D.key('Space'); const cd = p.dashCd, t0 = p.dashT; D.key('KeyD', 1); let mv = 0; const x0 = 850
            for (let i = 0; i < 40; i++) g.updateTown(1 / 60)
            out[k] = { cd, t0, d: Math.round(p.x - x0), y: Math.round(p.y - 1010) } }
        g.ADVT.on = on; g.ADVT.cls = c0; D.free(); return out })()`)
    for (const k in CD) { const blink = ['mage', 'archmage', 'warlock', 'cleric'].includes(k), w = blink ? 175 : 129; ok(cl[k].cd === CD[k] && cl[k].t0 === 0.3 && Math.abs(cl[k].d - w) <= 1 && !cl[k].y, `${k}：${cl[k].d} px、冷卻 ${cl[k].cd} 秒`, cl[k]) }

    console.log('操作')
    const op = await ev(`(() => { const g = window.__game, p = g.T.p, r = {}, sm = g.NPCS.find((n) => n.id === 'smith'); let opened = 0; const f0 = Object.getOwnPropertyDescriptor(sm, 'fn'); sm.fn = () => { opened++ }; const tk = g.Q.talk; g.Q.talk = () => false
        D.free(); D.at(sm.x, sm.y + 30); g.updateTown(1 / 60); r.near = !!g.T.near
        D.key('Space'); r.idleOpen = opened; r.idleDash = p.dashT; D.key('Space', 1)
        D.key('KeyA'); g.updateTown(1 / 60); D.key('Space'); r.moveOpen = opened; r.moveDash = p.dashT; D.key('Space', 1)
        for (let i = 0; i < 30; i++) g.updateTown(1 / 60)
        D.at(sm.x, sm.y + 30); p.dashCd = 1; g.updateTown(1 / 60); D.key('Space'); r.cdOpen = opened; r.cdDash = p.dashT; D.key('Space', 1)
        D.key('KeyE'); r.eOpen = opened
        D.at(900, 1000); g.updateTown(1 / 60); D.key('ShiftLeft'); r.shift = p.dashT; D.free()
        D.at(900, 1000); D.key('KeyD'); g.Q.dlg = true; r.busyDash = g.townDash(); r.busyT = p.dashT; g.Q.dlg = false
        g.townDash(); g.updateTown(1 / 60); g.Q.dlg = true; g.updateTown(1 / 60); r.cut = p.dashT; g.Q.dlg = false; D.free()
        Object.defineProperty(sm, 'fn', f0); g.Q.talk = tk; return r })()`)
    ok(op.near && op.idleOpen === 1 && !op.idleDash, '站著按空白鍵＝互動、不衝刺', op)
    ok(op.moveOpen === 1 && op.moveDash === 0.3, '移動中按空白鍵＝衝刺、不開 NPC 視窗', op)
    ok(op.cdOpen === 1 && !op.cdDash, '移動中、冷卻還沒好：不衝刺，也不會誤開視窗', op)
    ok(op.eOpen === 2, 'E 照舊互動', op); ok(op.shift === 0.3, 'Shift 也能衝刺')
    ok(op.busyDash === false && !op.busyT && op.cut === 0, '視窗開著不能衝刺；衝刺中開視窗就停下', op)

    }
    if (on('col')) {
    console.log('碰撞')
    const col = await ev(`(() => { const g = window.__game, p = g.T.p, W = [...g.TOWN_OBJ.filter((o) => o.t.r).map((o) => [o.x, o.y, o.t.r]), ...g.NPCS.filter((n) => !n.on || n.on()).map((n) => [n.x, n.y, 6])]
        const on0 = g.STALL.on, rows0 = g.STALL.rows; g.STALL.on = true; g.STALL.rows = [{ id: -1, x: 900, y: 1000, r: 60, items: [] }]; W.push([900, 1000, 40])
        const inside = () => { let m = 0; for (const [x, y, r] of W) m = Math.max(m, r + 10 - Math.hypot(p.x - x, (p.y - y) * 1.6)); return m }
        const r = { n: 0, roll: 0, blink: 0, base: 0, cross: 0, out: 0 }, a0 = g.ADVT.on, c0 = g.ADVT.cls; g.ADVT.on = true
        const walkable = (x, y) => { p.x = x; p.y = y; for (let i = 0; i < 4; i++) g.townCollide(p); return inside() < 1 }
        let seed = 7; const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647
        for (const dt of [1 / 60, 0.05]) for (const cls of ['knight', 'mage']) { g.ADVT.cls = cls
            for (let i = 0; i < 1500; i++) { let a, x, y
                if (i % 2) { const w = W[(R() * W.length) | 0]; a = R() * 6.2832; const d = w[2] + 12 + R() * 60; x = w[0] - Math.cos(a) * d; y = w[1] - Math.sin(a) * d } else { a = R() * 6.2832; x = 40 + R() * 1700; y = 90 + R() * 1200 }
                if (!walkable(x, y)) continue; const x0 = p.x, y0 = p.y; r.n++
                p.dashCd = 0; p.dashT = 0; D.key('KeyD'); if (!g.townDash(a)) { r.fail = 1; continue } D.key('KeyD', 1)
                let px = cls === 'knight' ? x0 : p.x, py = cls === 'knight' ? y0 : p.y
                for (let k = 0; k < 24; k++) { g.updateTown(dt); if (p.x < 24 || p.x > 1786 || p.y < 70 || p.y > 1341) r.out++
                    if (cls === 'knight') for (const [ox, oy, or] of W) { const vx = p.x - px, vy = (p.y - py) * 1.6, L = vx * vx + vy * vy; if (L < 1) continue; const u = Math.max(0, Math.min(1, ((ox - px) * vx + (oy - py) * 1.6 * vy) / L)), d = Math.hypot(px + (p.x - px) * u - ox, (py + (p.y - py) * u - oy) * 1.6); if (d < (or + 10) * 0.45) r.cross++ }
                    px = p.x; py = p.y }
                r[cls === 'knight' ? 'roll' : 'blink'] = Math.max(r[cls === 'knight' ? 'roll' : 'blink'], inside()) } }
        g.STALL.on = on0; g.STALL.rows = rows0; g.ADVT.on = a0; g.ADVT.cls = c0; D.free(); D.at(950, 780); return r })()`)
    ok(!col.fail && col.n > 4000 && !col.out && !col.cross, `隨機與正對障礙物衝刺 ${col.n} 次（60／20 fps）：沒有穿過物件、沒有出界`, col)
    ok(col.roll < 1 && col.blink < 1, `停下時沒有卡在建築、NPC、攤位裡（最深 ${Math.max(col.roll, col.blink).toFixed(2)} px）`, col)

    }
    if (on('net')) {
    console.log('同步與資料')
    const net = await ev(`(() => { const g = window.__game, p = g.T.p, c0 = g.NET.c, f0 = window.fetch, a0 = g.ADVT.on, k0 = g.ADVT.cls; let out = [], fx = 0
        g.NET.c = { online: true, conn: 1, status: 'online', pub: (s, m) => { out.push([s, m]); return true }, sub() {}, unsub() {} }
        window.fetch = (...a) => { fx++; return f0(...a) }; 
        const run = (cls, mode, fps) => { g.ADVT.on = true; g.ADVT.cls = cls; D.free(); out = []; D.at(700, 1040); g.NET.hello = ''; g.NET.acc = 0; const n = fps * 61; let dir = 0, nd = 0, seen = 0
            for (let i = 0; i < n; i++) { if (mode !== 'idle' && i % (fps * 2) === 0) { D.free(); D.key(dir++ % 2 ? 'KeyA' : 'KeyD') }
                if (mode === 'dash' && i < fps * 60) { const c1 = p.dashCd; g.townDash(); if (p.dashCd > c1) nd++ } else if (mode === 'idle') g.townDash()
                g.updateTown(1 / fps); g.netTick(1 / fps) }
            let prev = 0; for (const [s, m] of out) if (s === 'm') { const a = window.OLNet.lobby.move(m); if (a.f === 2 && prev !== 2) seen++; prev = a.f }
            D.free(); return { pps: +(out.length / 61).toFixed(2), max: Math.max(0, ...out.filter((x) => x[0] === 'm').map((x) => x[1].length)), nd, seen } }
        const r = {}; for (const k of ['kensei', 'mage']) run(k, 'walk', 30) // 暖機：換職業時補上的預設欄位和衝刺無關
        fx = 0; const s0 = JSON.stringify(g.save), dirty = g.ACCT.dirty
        for (const fps of [30, 60, 120]) for (const cls of ['kensei', 'mage']) r[cls + fps] = { walk: run(cls, 'walk', fps), dash: run(cls, 'dash', fps), idle: run(cls, 'idle', fps) }
        r.fx = fx; { const A = JSON.parse(s0), B = JSON.parse(JSON.stringify(g.save)); r.diff = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) => JSON.stringify(A[k]) !== JSON.stringify(B[k])).map((k) => [k, JSON.stringify(A[k]), JSON.stringify(B[k])].join('|').slice(0, 200)); r.dirty = [dirty, g.ACCT.dirty] } window.fetch = f0; g.NET.c = c0; g.ADVT.on = a0; g.ADVT.cls = k0; return r })()`)
    for (const k in net) if (net[k] && net[k].walk) { const n = net[k]; ok(n.dash.pps <= 4 && n.walk.pps <= 2.5 && n.dash.max <= 64 && n.idle.pps <= 0.1 && n.dash.seen === n.dash.nd && n.dash.nd > 20, `${k} fps：走路 ${n.walk.pps} 則/秒 → 加衝刺 ${n.dash.pps}；站著 ${n.idle.pps}；${n.dash.nd} 次衝刺全部送出；最大 ${n.walk.max}→${n.dash.max} B`, n) }
    ok(net.fx === 0 && !net.diff.length && net.dirty[0] === net.dirty[1], '衝刺不呼叫伺服器、不動存檔', { fx: net.fx, diff: net.diff, dirty: net.dirty })

    console.log('別人的畫面')
    const oth = await ev(`(() => { const g = window.__game, r = {}; D.at(950, 800)
        const o = __send(1, 800, 900, 2, 1, 0); r.name = o.name; __send(1, 830, 900, 2, 2, 0); r.t = o.dashT; r.bl = o.blT || 0; __send(1, 880, 900, 2, 2, 0); r.once = o.dshAt; for (let i = 0; i < 10; i++) g.updateTown(1 / 60); r.slide = o.x > 800 && o.x < 880; __send(1, 930, 900, 2, 2, 0); r.same = o.dshAt === r.once
        for (let i = 0; i < 20; i++) g.updateTown(1 / 60); r.end = o.dashT; r.mv = o.moving
        const m = __send(2, 800, 1000, 2, 1, 1); m.x = 800; __send(2, 980, 1000, 2, 2, 1); r.snap = m.x; r.blx = m.blx; r.mb = m.blT
        o.dshAt -= 1700; __send(1, 1000, 900, 2, 2, 0); r.next = o.dashT; return r })()`)
    ok(oth.name && oth.t === 0.3 && oth.same && oth.end <= 0 && oth.slide, '收到衝刺：播一次動作、平滑移動、播完恢復', oth)
    ok(oth.snap === 980 && oth.blx === 800 && oth.mb === 0.5 && !oth.bl, '法師閃現：直接到落點，不滑過去', oth); ok(oth.next === 0.3, '中間封包掉了，下一次衝刺照樣播放', oth)
    if (SHOTS) for (let f = 0; f < 3; f++) { const u = await ev(`(() => { const g = window.__game; D.at(950, 800); [0, 2, 3, 1].forEach((k, i) => { const o = __send(10 + i, 800 + i * 95, 860, 2, 1, k); o.x = o.tx; o.dshAt = 0; __send(10 + i, 800 + i * 95, 860, 2, 2, k); o.dashT = 0.27 - ${f} * 0.1; if (k === 1) { o.blx = o.x - 60; o.bly = o.y + 60; o.blT = 0.4 - ${f} * 0.1 } }); g.renderTown(); const s = document.querySelector('#game'), q = document.createElement('canvas'); q.width = 640; q.height = 360; q.getContext('2d').drawImage(s, s.width / 2 - 320, s.height / 2 - 130, 640, 360, 0, 0, 640, 360); return q.toDataURL('image/png') })()`); fs.writeFileSync(path.join(SHOTS, `dash-${f}.png`), Buffer.from(u.split(',')[1], 'base64')) }

    }
    if (on('perf')) {
    console.log('效能（80 位玩家擠在同一個畫面）')
    if (+opt('cpu', 4) > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: +opt('cpu', 4) })
    const pf = await ev(`(async () => { const g = window.__game; g.NET.others.clear(); D.free(); D.at(950, 800); const S = []; for (let i = 0; i < 80; i++) { const o = __send(100 + i, 700 + (i % 16) * 32, 720 + ((i / 16) | 0) * 40, i % 8, 1, i % 4); o.x = o.tx; o.y = o.ty; S.push(o) }
        const cx = document.querySelector('#game').getContext('2d'), T = [[], [], []] // 0 走路、1 全員同時衝刺、2 全員同時衝刺＋法師的傳送光；三種逐幀輪流量，背景雜訊平均落在三邊
        for (let i = 0; i < 900; i++) { const m = i % 3; for (const [j, o] of S.entries()) { o.seen = performance.now(); if (!m) o.at += 1 / 60; o.dashT = m ? 0.3 * (1 - (((i / 3 | 0) + j) % 18) / 18) : 0; o.blT = m === 2 && j % 4 === 1 ? 0.3 : 0; o.blx = o.x; o.bly = o.y }
            const t = performance.now(); g.renderTown(); cx.getImageData(0, 0, 1, 1); T[m].push(performance.now() - t); if (i % 15 === 14) await new Promise((r) => setTimeout(r, 0)) }
        const st = (a) => { a = a.slice(20).sort((x, y) => x - y); return [a[a.length >> 1], a[(a.length * 0.95) | 0]].map((x) => +x.toFixed(2)) }
        return { n: g.NET.others.size, walk: st(T[0]), dash: st(T[1]), full: st(T[2]) } })()`)
    await c.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    ok(pf.n === 80 && [pf.dash, pf.full].every((x) => x[0] < pf.walk[0] * 1.2 && x[1] < pf.walk[1] * 1.25), `每次繪製（CPU ÷${opt('cpu', 4)}，中位／p95）走路 ${pf.walk.join('／')} ms → 全員衝刺 ${pf.dash.join('／')} → 加傳送光 ${pf.full.join('／')}`, pf)
    if (SHOTS) { const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 75 }); fs.writeFileSync(path.join(SHOTS, 'crowd.jpg'), Buffer.from(s.data, 'base64')) }

    }
    if (ONLY === 'touch') {
    console.log('手機手勢（觸控事件）')
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true }); await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await sleep(500)
    const touch = (type, pts) => c.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) })
    const rst = () => ev(`(() => { window.__game.NET.others.clear(); D.free(); D.at(900, 1010); window.__n = 0; return document.elementFromPoint(190, 420).id })()`)
    ok((await rst()) === 'game', '畫面中央可以拖曳')
    await touch('touchStart', [[190, 420, 1]]); await touch('touchMove', [[160, 420, 1]]); await sleep(300); const t0 = await ev('({cd:__game.T.p.dashCd,mv:__game.T.p.moving})')
    await touch('touchStart', [[160, 420, 1], [300, 300, 2]]); await sleep(60); const t1 = await ev('({cd:__game.T.p.dashCd,dx:__game.T.p.dvx,busy:__game.townBusy()})'); await touch('touchEnd', []); await sleep(200)
    ok(t0.mv && !(t0.cd > 0) && t1.cd > 1.5 && t1.dx < -0.99 && !t1.busy, '按著搖桿、第二指點一下＝往移動方向衝刺', { t0, t1 })
    const fl = async () => { await rst(); await touch('touchStart', [[120, 420, 1]]); for (let i = 1; i <= 5; i++) await touch('touchMove', [[120 + i * 45, 420, 1]]); await sleep(60); const v = await ev('({cd:__game.T.p.dashCd,dx:__game.T.p.dvx,mv:__game.T.p.moving})'); await touch('touchEnd', []); await sleep(600); return v }
    const t2 = await fl(); ok(t2.cd > 1.5 && t2.dx > 0.9, '甩動＝往甩的方向衝刺', t2)
    await ev(`(window.__game.save.set = window.__game.save.set || {}).flick = false`); const t3 = await fl(); await ev(`window.__game.save.set.flick = true`); ok(t3.mv && !(t3.cd > 0), '設定關掉「甩動翻滾」：同一個手勢在村莊只會移動', t3)
    await rst(); await touch('touchStart', [[150, 420, 1]]); for (let i = 1; i <= 8; i++) { await touch('touchMove', [[150 + i * 5, 420, 1]]); await sleep(50) } const t4 = await ev('({cd:__game.T.p.dashCd,mv:__game.T.p.moving})'); await touch('touchEnd', []); ok(t4.mv && !(t4.cd > 0), '一般拖曳移動不會誤觸衝刺', t4)
    }
    const err = await ev(`(window.__errs || []).length + (window.__game.AWV.err ? window.__game.AWV.err.size : 0)`); ok(!err, '沒有繪製錯誤', err)
} catch (e) { console.error('✗', e.message); bad++ } finally { kill() }
console.log(bad ? `✗ ${bad} 項失敗` : '✓ 全部通過'); process.exit(bad ? 1 : 0)
