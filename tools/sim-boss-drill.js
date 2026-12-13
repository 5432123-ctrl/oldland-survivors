// BOSS 演習對照測試（開發工具，不會被遊戲載入）。
// 在本機 Beta（node tools/beta.mjs . 之後的 http://localhost:5273/beta/，測試帳號登入、進城）於主控台執行：
//   await import('/tools/sim-boss-drill.js'); console.table(await bdMatrix())
// 做法：用遊戲自己的 BOSS 演習（window.__game.bossDrill）開場，直接呼叫 update() 加速跑完王戰，由簡單的機器人走位。
//   bot：'stand' 站著打　'orbit' 繞著王轉圈　'kite' 保持遠距離　'smart' 看得懂預警會走開、平常貼著王打　'bait' smart＋引衝鋒撞障礙物
// 機器人不是真人：數字只當「原版 vs AI 版」的相對比較。god = 不會死（只看行為與節奏）；hp = 把玩家生命設成固定值。
(() => {
    const g = window.__game, $ = (s) => document.querySelector(s)
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    const props = (G, x, y) => { const out = [], cx = Math.floor(x / g.CHUNK), cy = Math.floor(y / g.CHUNK); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of g.chunkProps(cx + i, cy + j)) out.push(o); return out }
    // 站在會受傷的預警裡 → 回傳離開的方向；否則 null
    function dodge(G) {
        const p = G.p; let ax = 0, ay = 0
        for (const t of G.telegraphs) {
            if (t.c === 1 || t.t >= t.life) continue
            const dx = p.x - t.x, dy = p.y - t.y, d = Math.hypot(dx, dy) || 1
            if (t.k === 1) { let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); if (Math.hypot(dx, dy / 0.7) < t.R + 30 && Math.abs(da) < t.w + 0.3) { const s = da >= 0 ? 1 : -1; ax += (-dy / d) * 2 * s + (dx / d); ay += (dx / d) * 2 * s + (dy / d) } }
            else if (t.k === 2) { const ux = Math.cos(t.a), uy = Math.sin(t.a), al = dx * ux + dy * uy, pe = dx * uy - dy * ux; if (al > -30 && al < t.len + 30 && Math.abs(pe) < t.w + 40) { const s = pe >= 0 ? 1 : -1; ax += uy * 3 * s; ay += -ux * 3 * s } }
            else if ((!t.k || t.k === 3) && d < t.R + 30) { ax += dx / d; ay += dy / d } // 圓形範圍、死亡漩渦
        }
        return ax || ay ? Math.atan2(ay, ax) : null
    }
    const BOT = {
        stand: () => null,
        // 巫妖王用：看得懂預警；末日審判躲進藍圈、儀式去打魂匣、汲取去殺被連結的亡者；平常貼著打（ward:'brk' 時魂盾的紅圈不躲，留下來打破它）
        lich: (G, b, st) => {
            const p = G.p, to = (x, y, near) => (Math.hypot(x - p.x, y - p.y) > near ? Math.atan2(y - p.y, x - p.x) : null)
            if (b && b.doom) { let z = null, zd = 1e9; for (const s of b.doom.safe) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < zd) { zd = d; z = s } } if (z) return to(z.x, z.y, 12) }
            const wardOn = b && b.bar && st.ward === 'brk'
            if (!wardOn) { const a = dodge(G); if (a != null) return a }
            if (b && b.ritual) { let z = null, zd = 1e9; for (const o of G.enemies) if (o.type === 'phyl' && o.hp > 0) { const d = Math.hypot(o.x - p.x, o.y - p.y); if (d < zd) { zd = d; z = o } } if (z) return to(z.x, z.y, 70) }
            if (b && b.cast && b.cast.k === 'sip' && b.cast.links && st.sip !== 'ignore') { const l = b.cast.links.find((o) => o.hp > 0); if (l) return to(l.x, l.y, 60) }
            if (!b) return null
            return to(b.x, b.y, st.range || 95)
        },
        // 墮落之王用：萬軍箭雨躲進王腳下的藍圈；決鬥時留在槍陣裡躲三招；近衛在場先打近衛（孤立破防）；其餘看預警走開、貼著王打
        king: (G, b, st) => {
            const p = G.p, to = (x, y, near) => (Math.hypot(x - p.x, y - p.y) > near ? Math.atan2(y - p.y, x - p.x) : null), m = b && b.fk, a = m && m.act
            if (a && a.k === 'rain' && a.st < 2) return to(b.x, b.y, 50)
            const dg = dodge(G)
            if (G.duel && !G.duel.end) { const R = G.duel, dd = Math.hypot(p.x - R.x, (p.y - R.y) / 0.8); if (dd > R.R - 70) return to(R.x, R.y, 10); return dg }
            if (dg != null) return dg
            if (m && m.gN > 0 && st.guard !== 'ignore') { let z = null, zd = 1e9; for (const o of m.guards) if (o.hp > 0) { const d = Math.hypot(o.x - p.x, o.y - p.y); if (d < zd) { zd = d; z = o } } if (z) return to(z.x, z.y, 70) }
            if (!b) return null
            return to(b.x, b.y, st.range || 95)
        },
        orbit: (G, b, st) => { if (!b) return null; const dx = G.p.x - b.x, dy = G.p.y - b.y, d = Math.hypot(dx, dy) || 1, a = Math.atan2(dy, dx); return a + st.side * (Math.PI / 2 + (d > 240 ? 0.5 : d < 200 ? -0.4 : 0)) },
        hug: (G, b, st) => { if (!b) return null; const dx = G.p.x - b.x, dy = G.p.y - b.y, d = Math.hypot(dx, dy) || 1, a = Math.atan2(dy, dx); return a + st.side * (Math.PI / 2 + (d > 120 ? 0.6 : d < 90 ? -0.4 : 0)) }, // 貼著王繞（近戰常見的走法）
        kite: (G, b) => { if (!b) return null; const dx = G.p.x - b.x, dy = G.p.y - b.y, d = Math.hypot(dx, dy) || 1; return d < 470 ? Math.atan2(dy, dx) + 0.5 : d > 560 ? Math.atan2(-dy, -dx) : null },
        smart: (G, b) => { const a = dodge(G); if (a != null) return a; if (!b) return null; const dx = b.x - G.p.x, dy = b.y - G.p.y; return Math.hypot(dx, dy) > 95 ? Math.atan2(dy, dx) : null },
        bait: (G, b, st) => {
            if (!b) return null
            const p = G.p, a = b.act
            if (b.stun > 0) { const dx = b.x - p.x, dy = b.y - p.y; return Math.hypot(dx, dy) > 85 ? Math.atan2(dy, dx) : null }
            if (a && a.k === 'charge' && a.st < 2) { const dp = (p.x - b.x) * a.ux + (p.y - b.y) * a.uy; for (const o of props(G, b.x, b.y)) { const al = (o.x - b.x) * a.ux + (o.y - b.y) * a.uy, pe = Math.abs((o.x - b.x) * a.uy - (o.y - b.y) * a.ux); if (al > 40 && al < dp - 20 && pe < o.t.r + 22) return null } }
            const dg = dodge(G); if (dg != null) return dg
            if (!a && b.hp < b.maxHp * 0.7 && b.cds.charge < 2.5) { // 衝鋒快好了：站到障礙物後面
                let best = null, bd = 1e9; for (const o of props(G, b.x, b.y)) { const d = Math.hypot(o.x - b.x, o.y - b.y); if (d > 120 && d < 420 && d < bd) { bd = d; best = o } }
                if (best) { const ux = (best.x - b.x) / bd, uy = (best.y - b.y) / bd, tx = best.x + ux * (best.t.r + 95), ty = best.y + uy * (best.t.r + 95) / 1.3; return Math.hypot(tx - p.x, ty - p.y) > 14 ? Math.atan2(ty - p.y, tx - p.x) : null }
            }
            const dx = b.x - p.x, dy = b.y - p.y; return Math.hypot(dx, dy) > 95 ? Math.atan2(dy, dx) : null
        }
    }
    async function bdRun({ ai = true, df = 0, temper = '', bot = 'smart', seed = 1, god = false, hp = 0, max = 240, log = false, bossHp = 0, roll = true, ver = null, gear = null, dg = 0, ward = '', sip = '', range = 0, guard = '' } = {}) { // dg：0 哥布林之夜／1 亡骨墓穴／2 失落的王城（bot:'king'） // ver：0 原版／1 AI 版／2 新版霸王（有給就蓋過 ai）　gear：直接指定裝備能力（例 { atk: 30, crit: 8 }）
        const rnd0 = Math.random; if (seed) Math.random = mulberry(seed)
        const now0 = performance.now; let fake = 1e9
        g.BD.temper = temper; g.bossDrill(ver != null ? ver : ai, df, dg)
        for (let i = 0; i < 300 && g.state !== 'play'; i++) await tick()
        if (g.state !== 'play') { Math.random = rnd0; throw new Error('演習沒有開始') }
        performance.now = () => (fake += 34)
        const G = g.G, p = G.p, joy = g.joy, dt = 1 / 30, st = { side: 1, ward, sip, range, guard }, lines = [], picks = {}, seq = []
        if (gear) { G.gear = { ...gear }; g.calcStats() }
        if (hp) p.maxHp = p.hp = hp
        let b = null, lastWhy = '', lastSay = null, lastAct = null, crash = 0, wasStun = false, weakDmg = 0, hpPrev = 0, tAI = 0, nAI = 0, minHp = 1, dashes = 0
        try {
            for (let i = 0; i < (max + 8) / dt; i++) {
                if (g.state === 'levelup') g.choose(0)
                if (g.state === 'levelup' || g.state === 'chest') { g.setState('play'); G.lvlQueue = 0; $('#levelup').classList.add('hidden'); $('#chest').classList.add('hidden') }
                if (g.state !== 'play' || G.over) break
                if (!b && G.boss && G.boss.tier === 2) { b = G.boss; hpPrev = b.hp; if (bossHp) b.hp = b.maxHp * bossHp }
                if (god) p.hp = p.maxHp
                if (Math.random() < 0.004) st.side = -st.side
                const a = BOT[bot](G, b && b.hp > 0 ? b : null, st)
                if (a == null) joy.on = false; else { joy.on = true; joy.ox = joy.oy = 0; joy.x = Math.cos(a) * 60; joy.y = Math.sin(a) * 60 }
                if (roll && (bot === 'smart' || bot === 'bait' || bot === 'lich' || bot === 'king') && p.dashCd <= 0 && p.dashT <= 0 && G.telegraphs.some((t) => !t.c && t.life - t.t < 0.25 && dodge(G) != null)) { $('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); dashes++ }
                const t0 = now0.call(performance); g.update(dt); tAI += now0.call(performance) - t0; nAI++
                minHp = Math.min(minHp, p.hp / p.maxHp)
                if (b) {
                    if (b.stun > 0) { if (!wasStun) { wasStun = true; crash++ } weakDmg += Math.max(0, hpPrev - b.hp) } else wasStun = false
                    hpPrev = b.hp
                    { const ac = b.act || b.cast; if (ac && ac !== lastAct) { lastAct = ac; picks[ac.k] = (picks[ac.k] | 0) + 1; seq.push(ac.k[0]) } }
                    { const bm = b.m || b.fk; if (bm && bm.why !== lastWhy) { lastWhy = bm.why; if (log) lines.push((G.t - ((G.bd && G.bd.t0) || 0)).toFixed(1) + ' ' + lastWhy) } }
                }
                if (G.say && G.say !== lastSay) { lastSay = G.say; if (log) lines.push((G.t - ((G.bd && G.bd.t0) || 0)).toFixed(1) + ' 「' + G.say.s + '」') }
                if (i % 240 === 0) await tick()
            }
        } finally { performance.now = now0; Math.random = rnd0; joy.on = false }
        const bd = G.bd || {}, S = G.stat || {}, m = b && (b.m || b.fk)
        const row = { ver: bd.v2 ? 2 : bd.ai ? 1 : 0, gk: m ? JSON.stringify(m.n) : '', ai, temper: m ? m.tk : '-', df, bot, seed, killed: !!bd.t1, dead: !!p.dead, sec: +(((bd.t1 || G.t) - (bd.t0 || G.t))).toFixed(1), bossLeft: b ? +(Math.max(0, b.hp) / b.maxHp).toFixed(2) : 1, slamN: S.slamN | 0, slamD: S.slamD | 0, minHp: +minHp.toFixed(2), crash, weakDmg: Math.round(weakDmg), fury: m ? m.n.fury | 0 : 0, say: m ? m.n.say : 0, picks: JSON.stringify(picks), seq: seq.join(''), msFrame: +(tAI / Math.max(1, nAI)).toFixed(3), lvl: p.lvl, build: Object.entries(G.weapons).map(([k, v]) => k + v).join(' ') }
        if (log) row.lines = lines
        if (!G.over) { G.pot = null; G.over = true; g.setState('over') }
        g.enterTown(true); await tick()
        return row
    }
    async function bdMatrix(list) {
        list = list || []
        if (!list.length) for (const bot of ['smart', 'bait', 'orbit', 'kite', 'stand']) for (const seed of [1, 2]) for (const ai of [false, true]) list.push({ ai, bot, seed, hp: 4000 })
        const out = []; for (const c of list) { try { out.push(await bdRun(c)) } catch (e) { out.push({ ...c, err: String(e) }) } }
        return out
    }
    window.bdRun = bdRun; window.bdMatrix = bdMatrix
})()
