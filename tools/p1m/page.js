// P1-04 單人 BOSS 與自動狩獵的量測（開發工具，不會被遊戲載入；由 tools/p1m/run.mjs 注入）。
// 用遊戲自己的 update() 加速跑完整場。操作者（who）：
//   ai     正式的自動狩獵 AI（每一格都重新判斷，看到預警的那一格就反應）
//   slow   同一個 AI，但加上人的限制：預警與投射物出現 react 秒後才看得到、每 1/hz 秒才改一次方向（看「沒有零延遲」時差多少）
//   noroll 同一個 AI，但不能翻滾（看翻滾有沒有價值）
//   orbit  不看預警，只繞著王固定半徑轉圈（小怪階段用 AI；看固定繞圈能不能破解）；orbitr 同 orbit，但翻滾一好就滾
//   stand  王戰站著不動（下限）
// 王戰統計只算「王活著、沒有暈眩」的時間。施招＝王開始一個新動作（和 AI 內部的動作物件對應），不是預警圖形的數量。
(() => {
    const g = window.__game, H = g.HUNT
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const sleep = async (ms) => { const t = Date.now() + ms; while (Date.now() < t) await tick() }
    // 裝備合計（沿用 sim-hunt-page.js）：開服初期 blue5、中期 purple7、封測後期 red10
    const GEAR = {
        green4: { atk: 15, hp: 80, def: 6, spd: 5, regen: 0.1, crit: 3, magnet: 10 },
        blue5: { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 },
        purple7: { atk: 54, boss: 20, hp: 171, def: 15.6, regen: 0.25, spd: 11, dash: 10, fury: 27, crit: 3, dmg: 14, cdr: 4, magnet: 20 },
        red10: { atk: 104, area: 10, hp: 241, def: 20.4, regen: 0.3, spd: 11, dash: 10, crit: 3, dmg: 14, fury: 12, cdr: 4, boss: 8, magnet: 20 },
        red10x: { atk: 130, area: 10, hp: 301, def: 25.5, regen: 0.4, spd: 11, dash: 10, crit: 5, dmg: 18, fury: 15, cdr: 5, boss: 12, magnet: 20 }
    }
    const act = (e) => e.act && typeof e.act === 'object' && e.lord ? e.act : e.cast || (e.fk && e.fk.act) || (e.fg && e.fg.act) || (e.mb && e.mb.act) || null // 王目前的動作物件
    const inside = (t, x, y) => { const dx = x - t.x, dy = y - t.y
        if (t.k === 2) { const c = Math.cos(t.a), s = Math.sin(t.a), u = dx * c + dy * s, v = -dx * s + dy * c; return u >= 0 && u <= t.len && Math.abs(v) <= t.w }
        if (t.k === 6 || t.k === 7) return null // 棋盤、放射：交給 tgHitAt（沒有匯出）→ 不列入可走開統計
        const de = Math.hypot(dx, dy / 0.7); if (t.k === 1) { let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return de < t.R && Math.abs(da) < t.w }
        if (t.k === 5) return de >= (t.ri || 0) && de < t.R; return de < t.R }
    async function run(o) {
        const { cls = 'knight', dg = 0, df = 2, gear = 'purple7', job = 30, who = 'ai', st = '', pots = 30, bk = true, react = 0.25, hz = 8, dt = 1 / 60, maxMin = 12 } = o
        const save = g.save, cls0 = save.cls, GR = GEAR[gear]; save.cls = cls; save.dg = save.dg || {}
        for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id, r = (save.dg[k] = save.dg[k] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) }
        if (g.BK) { g.BK.on = !!bk; g.BK.chk.on = !!o.chk; g.BK.c00 = g.BK.c00 || { ...g.BK.chk }; Object.assign(g.BK.chk, { life: o.life || g.BK.c00.life, R: o.R || g.BK.c00.R }); g.BK.q0 = g.BK.q0 || JSON.parse(JSON.stringify(g.BK.q)); g.BK.r0 = g.BK.r0 || g.BK.rec; g.BK.q = o.q ? Object.fromEntries(Object.keys(g.BK.q0).map((k) => [k, [o.q, o.q, o.q]])) : g.BK.q0; g.BK.rec = o.rec || g.BK.r0; g.BK.c0 = g.BK.c0 || g.BK.cast.slice(); g.BK.cast = o.cast ? [1, o.cast, o.cast] : g.BK.c0 }
        // tree：用遊戲自己的技能樹規則配點（一轉職業＝JOB job；二轉職業＝一轉滿級＋二轉 JOB job），和真實玩家同一條路
        const line = o.tree ? (g.CLASSES[cls].base ? [[g.CLASSES[cls].base, 50], [cls, job]] : [[cls, job]]) : []
        if (o.tree) { save.job = save.job || {}
            for (const [c, lv] of line) { const r = (save.job[c] = { lv, xp: 0, n: {}, load: null, rs: 0 }); g.jobRec(c); const N = g.NODES[c], ids = Object.keys(N), st1 = g.CLASSES[c].start + '_m', rk = (id) => (id === st1 ? 0 : N[id].kind === 'sk' ? 1 : /_m$/.test(id) ? 2 : N[id].kind === 'p' ? 3 : 4)
                ids.sort((a, b) => rk(a) - rk(b)); for (let k = 0, go = 1; go && k < 400; k++) { go = 0; for (const id of ids) if (!g.jobWhy(c, id)) { const q = g.jobRec(c); q.n[id] = (q.n[id] || 0) + 1; go = 1; break } } g.jobRec(c) } }
        if (g.state !== 'town') g.enterTown()
        g.start(dg, df); for (let i = 0; i < 300 && g.state !== 'play'; i++) await sleep(100)
        if (g.state !== 'play') throw new Error('副本沒有開始')
        const G = g.G, p = G.p, bc = g.CLASSES[G.cls].base || G.cls
        if (!o.tree) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; J0[{ knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[bc] + '_vit'] = m; G.jn = J0; G.jobLv0 = job }
        G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi, hunt: 1 }; G.ckId = null; G.gear = { ...GR }
        p.maxHp = p.hp = Math.round((G.C.hp + GR.hp) * (1 + 0.04 * (G.jn.kp_vit || 0)) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); G.dashCd = G.C.dashCd * (1 - (GR.dash || 0) / 100); g.calcStats(); g.setState('play')
        if (G.pot) for (const k in G.pot.have) { G.pot.have[k] = Array.isArray(pots) ? pots[['pot_r', 'pot_o', 'pot_w'].indexOf(k)] : pots; G.pot.set[k] = G.pot.set[k] || [1, 60] }
        const def = { knight: 'atk', swordsman: 'bal', mage: 'bal', archer: 'bal' }[bc], HN = H.HN, st0 = st || def
        Object.assign(HN, { on: true, ai: true, run: null, runSecs: 0, t0: Date.now() }); H._drive(st0)
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000)
        // 操作者：包住正式 AI 的 tick／move（遊戲仍從 readMove → HUNT.move 取得方向）
        const tick0 = H.tick, move0 = H.move; let mv = [0, 0, 0], acc = 1
        const boss = () => G.boss && G.boss.hp > 0 ? G.boss : null
        const orbiting = () => (who === 'orbit' || who === 'orbitr' || who === 'stand') && boss()
        H.tick = (d) => {
            if (orbiting()) {
                const b = boss(), dx = p.x - b.x, dy = p.y - b.y, l = Math.hypot(dx, dy) || 1, R = (bc === 'knight' || bc === 'swordsman' ? 95 : 210) + (b.r || 30) * 0.5
                if (who === 'stand') { mv = l > R + 30 ? [-dx / l, -dy / l, 1] : [0, 0, 0]; return }
                const a = Math.atan2(dy, dx) + Math.PI / 2 + (l > R + 25 ? 0.8 : l < R - 25 ? -0.6 : 0); mv = [Math.cos(a), Math.sin(a), 1]
                if (who === 'orbitr' && p.dashCd <= 0) { p.fa = a; g.dash() }
                return
            }
            if (who === 'noroll') { const c = p.dashCd; p.dashCd = 9; tick0(d); p.dashCd = c; mv = null; return }
            if (who === 'slow') {
                if ((acc += d) < 1 / hz) return; acc = 0
                const T = G.telegraphs, S = G.eshots; for (const s of S) s.p1t = s.p1t || G.t
                G.telegraphs = T.filter((t) => t.t >= react); G.eshots = S.filter((s) => G.t - s.p1t >= react); G.telegraphs.push = (...a) => T.push(...a)
                try { tick0(d) } finally { G.telegraphs = T; G.eshots = S }
                mv = null; return
            }
            tick0(d); mv = null
        }
        H.move = (m) => mv || move0(false)
        // 統計：mid＝小王、fin＝終局王
        const B = () => ({ t: 0, stun: 0, casts: 0, tg: 0, near: 0, dist: 0, rolls: 0, hits: 0, dmg: 0, pots: 0, wind: 0, rec: 0, idle: 0, tgT: 0, nT: 0, walk: 0, thr: 0, kinds: {} })
        const CK = { n: 0, L: [], B: {} }, M = { mid: B(), fin: B(), mob: B() }, BY = {}, POS = new WeakMap(), seen = new WeakSet(), last = new WeakMap()
        let rolls = 0, cd0 = 0, hp0 = p.hp, pu0 = 0, steps = 0, minHp = 1, bx = 0, by = 0, bid = 0, killMid = 0, finAt = 0, finHp = 0, midAt = 0, dead = ''
        const potN = () => (G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0)
        try {
            while (!p.dead && !G.won && G.t < maxMin * 60) {
                if (g.state === 'levelup') { g.choose(H.pickCard(g.choices)); if (g.state === 'levelup') g.setState('play') }
                else if (g.state === 'chest') { g.chestPick(H.pickBuff(g.choices)); if (g.state === 'chest') g.setState('play') }
                else if (g.state !== 'play') g.setState('play')
                const b0 = boss(); if (o.god || (o.only === 'boss' && !b0)) { p.hp = p.maxHp; p.dead = 0 }
                g.update(dt)
                const L = b0 ? [b0].concat(G.enemies.filter((e) => e !== b0 && e.d.boss && e.hp > 0)) : [], S = b0 ? (b0.tier === 2 ? M.fin : M.mid) : M.mob
                S.t += dt
                if (b0) {
                    if (b0.tier === 2) { if (!finAt) finAt = G.t; finHp = Math.max(0, b0.hp / b0.maxHp) } else if (!midAt) midAt = G.t
                    if (b0.stun > 0) S.stun += dt
                    const d = Math.hypot(p.x - b0.x, p.y - b0.y); if (d < 150) S.near += dt
                    if (bid === b0.id) S.dist += Math.min(60, Math.hypot(b0.x - bx, b0.y - by)); bid = b0.id; bx = b0.x; by = b0.y
                    if (o.dx) for (const e of L) if (!e.p1dx) { e.p1dx = 1; e.dmg *= o.dx } // 只在量測裡：王的傷害倍率（給裁定用的試算，遊戲沒有改）
                    for (const e of L) { // 每一隻王各自的節奏（同場的另一隻王不混在一起）
                        const y = (BY[e.type] = BY[e.type] || { t: 0, casts: 0, wind: 0, rec: 0, idle: 0, dist: 0, mvT: 0, spd: 0 }), q = POS.get(e), a = act(e); POS.set(e, [e.x, e.y])
                        if (e.stun > 0) continue
                        y.t += dt; y.spd = Math.round(e.spd); if (a && last.get(e) !== a && a.k !== 'rage') y.casts++
                        if (!a) { y.idle += dt; if (q) { y.dist += Math.min(60, Math.hypot(e.x - q[0], e.y - q[1])); y.mvT += dt } } else if (a.st === 2 || a.done === true) y.rec += dt; else y.wind += dt
                    }
                    for (const e of L) { const a = act(e); if (a && last.get(e) !== a) { last.set(e, a); if (a.k !== 'rage') { S.casts++; S.kinds[a.k] = (S.kinds[a.k] | 0) + 1 } } }
                    const a = act(b0); if (b0.stun > 0) { } else if (!a) S.idle += dt; else if (a.st === 2 || a.done === true) S.rec += dt; else S.wind += dt
                }
                for (const t of G.telegraphs) { // 新預警：玩家此刻在範圍裡的話，用走的（現在的移動速度）來不來得及離開
                    if (seen.has(t)) continue; seen.add(t); if (t.c === 1 || t.k === 3 || t.mob) continue
                    if (t.chk) { CK.n++; CK.L.push(t) }
                    S.tg++; const x0 = inside(t, p.x, p.y); if (!x0) continue
                    const sp = G.st.speed * (p.slowT > 0 ? 0.6 : 1); let best = 9
                    for (let i = 0; i < 16; i++) { const ux = Math.cos(i * Math.PI / 8), uy = Math.sin(i * Math.PI / 8); for (let s = 10; s < 420; s += 10) if (!inside(t, p.x + ux * s, p.y + uy * s)) { best = Math.min(best, s / sp); break } }
                    S.thr++; S.nT += t.life; S.tgT += best; if (best < t.life) S.walk++
                }
                for (let i = CK.L.length - 1; i >= 0; i--) { const t = CK.L[i]; if (t.t < t.life) continue; CK.L.splice(i, 1); const y = (CK.B[b0 ? b0.type : '-'] = CK.B[b0 ? b0.type : '-'] || [0, 0, 0]); y[0]++; if (p.hp < hp0 - 0.01) { y[1]++; y[2] += (hp0 - p.hp) / p.maxHp } } // 追身重擊第一下：判定那一格有沒有扣血、扣多少
                if (p.dashCd > cd0 + 0.5) { S.rolls++; rolls++ } cd0 = p.dashCd
                if (p.hp < hp0 - 0.01) { S.hits++; S.dmg += hp0 - p.hp } hp0 = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp)
                const pu = potN(); S.pots += pu - pu0; pu0 = pu
                if (b0 && b0.tier !== 2 && !(b0.hp > 0) && !killMid) killMid = G.t
                if (++steps % 90 === 0) await tick()
            }
        } finally { performance.now = now0; H.tick = tick0; H.move = move0; save.cls = cls0; Object.assign(HN, { on: false, ai: false, run: null }) }
        const T = G.stat || {}, used = G.pot ? { ...G.pot.used } : {}
        const f = (S) => { const at = Math.max(0.01, S.t - S.stun), r = (v, n = 2) => +v.toFixed(n); return { t: r(S.t, 1), cpm: r(S.casts / at * 60, 1), tgm: r(S.tg / at * 60, 1), spd: r(S.dist / at, 0), nearP: r(S.near / Math.max(0.01, S.t) * 100, 0), windP: r(S.wind / at * 100, 0), recP: r(S.rec / at * 100, 0), idleP: r(S.idle / at * 100, 0), rolls: S.rolls, hits: S.hits, dmgP: r(S.dmg / p.maxHp * 100, 0), pots: S.pots, thr: S.thr, walk: S.walk, life: r(S.nT / (S.thr || 1)), need: r(S.tgT / (S.thr || 1)), kinds: S.kinds } }
        const row = { ...o, gr: ((window.OL_LOOT.CFG.dg[G.dg.id].gr || [])[df]) ?? 1, st: st0, won: !!G.won, gold: Math.round(G.gold || 0) + (G.won ? G.df.clear | 0 : 0), kills: G.kills, gcls: G.cls, jl: G.jobLv0, nn: Object.keys(G.jn || {}).length, dps: Math.round((G.dmgB || 0)), dead: !!p.dead, at: Math.round(G.t), finAt: Math.round(finAt), finHp: +finHp.toFixed(2), rolls, minHp: +minHp.toFixed(2), used, maxHp: Math.round(p.maxHp), spd: Math.round(G.st.speed), lvl: p.lvl, chkN: CK.n, chkB: CK.B, byK: ['slam', 'touch', 'shot', 'env', 'dot'].map((k) => T['K' + k] | 0), byL: ['slam', 'touch', 'shot', 'env', 'dot'].map((k) => T['L' + k] | 0), by: Object.fromEntries(Object.entries(BY).map(([k, y]) => [k, { t: +y.t.toFixed(1), n: y.casts, w: +y.wind.toFixed(1), r: +y.rec.toFixed(1), i: +y.idle.toFixed(1), d: Math.round(y.dist), m: +y.mvT.toFixed(1), spd: y.spd }])), mob: f(M.mob), mid: f(M.mid), fin: f(M.fin) }
        G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); try { localStorage.removeItem(g.CK_KEY()) } catch (_) { }
        await sleep(150); return row
    }
    window.p1mRun = run
})()
