// 必殺技（能量技）實驗室（開發工具，不會被遊戲載入；不改任何遊戲數值）。
// 本機測試環境（node server.mjs 5273 ＋ node tools/pg-mock.mjs 54332，src/config.js 暫時指向本機後台，不要提交）登入測試玩家後，於主控台：
//   await import('/tools/sim-battle-page.js'); await import('/tools/sim-ult.js')
//   console.table([await ulab({ cls: 'knight', scen: 'dense', mode: 'force' }), await ulab({ cls: 'knight', scen: 'dense', mode: 'off' })])
// 做法：同一個隨機種子、同一身裝備（GEAR）、同樣的戰場卡片數，站在原地，用固定的敵人模型（scen）打一段時間；
//   mode 'force'＝第 tF 秒把能量補到差一點點，下一次累積就施放；'off'＝整場不施放（能量門檻設成無限大）；'nat'＝從零能量自然累積。
//   force 與 off 前 tF 秒完全相同，之後的差＝必殺技在這段時間的「邊際價值」（直接傷害＋聚怪／減傷／增益帶來的間接效果－施放期間的機會成本）。
// 永久養成：一轉一律用「標準 Lv50 配點」（stdBase，55 點），二轉試玩繼承同一份一轉配點，再加上試玩的推薦配點（Lv lv）。
//   這會暫時改寫記憶體裡測試帳號的一轉紀錄，結束時還原；不要在正式帳號上跑。
// 限制：站著不動（不走位、不翻滾）；不模擬隊友；敵人模型是哥布林與哥布林戰士的強化版，不是正式副本的怪物配置。只當相對比較。
(() => {
    const g = window.__game
    const tk = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const mul = (seed) => { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
    // 一轉的出征技能（四招）與 p2 節點（v＝0／1 兩種流派）
    const LOAD = { knight: ['flame', 'giant', 'kice', 'judge'], mage: ['chain', 'ice', 'meteor', 'poison'], archer: ['multi', 'rain', 'bomb', 'snipe'], swordsman: ['wave', 'thrust', 'iai', 'parry'] }
    const P2 = { knight: ['kp_storm', 'kp_iron'], mage: ['mp_over', 'mp_surge'], archer: ['ap_storm', 'ap_dead'], swordsman: ['sp_thousand', 'sp_final'] }
    // 標準一轉 Lv50 配點（55 點）：六招全學、四招出征技能精通 5、被動第一層 5／5、第二層 3／3、p2 一個、前兩招奧義與分歧 3、第三招分歧 1
    function stdBase(base, v = 0) {
        const N = g.NODES[base], n = {}, L = LOAD[base]
        for (const k of g.JT[base].skills) n[k] = 1
        for (const k of L) n[k + '_m'] = 5
        for (const q of Object.values(N)) if (q.kind === 'p' && q.tier !== 2) n[q.id] = q.max
        n[P2[base][v]] = 1
        n[L[0] + '_x'] = 1; n[L[1] + '_x'] = 1; n[L[0] + '_a'] = 3; n[L[1] + '_a'] = 3; n[L[2] + '_a'] = 1
        let cost = 0; for (const id in n) cost += (N[id].cost || 0) * n[id]
        return { n, cost }
    }
    // 敵人模型：ring＝維持的數量、R＝出生距離（R0～R1）、hpX／dmgX＝強度倍率、eliteS＝每幾秒加一隻精英戰士、dummy＝木樁王
    const SCEN = { // 強度以「一轉騎士 Lv50 紫裝 +7、20 張卡、不施放必殺技」校準：被包圍每秒損血約 3.6%、約 29 秒倒下
        clear: { ring: 18, R0: 260, R1: 420, hpX: 3, dmgX: 1.5, eliteS: 0 },              // 一般清怪
        dense: { ring: 60, R0: 200, R1: 420, hpX: 6, dmgX: 2, eliteS: 6 },                // 高密度
        surround: { ring: 36, R0: 120, R1: 195, hpX: 12, dmgX: 2, eliteS: 4 },            // 被包圍（同 sim-surround.js 的強化設定）
        lowhp: { ring: 36, R0: 120, R1: 195, hpX: 12, dmgX: 2, eliteS: 4, hp0: 0.25 },    // 低血量被包圍：第 tF 秒生命設成 25%
        boss: { ring: 0, R0: 200, R1: 320, hpX: 1, dmgX: 1, eliteS: 0, dummy: true, slam: 1.6 }, // 單體王（木樁，沒有雜兵；每 1.6 秒被王打 6%）
        future: { ring: 70, R0: 160, R1: 420, hpX: 12, dmgX: 3, eliteS: 3 },              // 未來副本的高密度高壓（假設：怪物生命 ×2、傷害 ×1.5 於現在的高密度）
        futureSur: { ring: 44, R0: 120, R1: 195, hpX: 12, dmgX: 3, eliteS: 3 }            // 未來副本的包圍
    }
    async function ulab({ cls = 'knight', lv = 70, v = 0, gear = 'purple7', cards = 20, dg = 1, df = 2, scen = 'dense', mode = 'force', secs = 30, tF = 3, win = 12, seed = 11, once = true, noPull = false, load = null, S: S0 = null, soul = '' } = {}) { // soul：帶哪個魂魄（PLAN-011 魂魄戰鬥原型的輸出占比）
        const S = { ...SCEN[scen], ...(S0 || {}) }
        if (g.gstate !== 'town') g.enterTown(true)
        const adv = !!g.ADV_KIT[cls], base = g.CLASSES[cls].base || cls, rec = g.save.job[base] || (g.save.job[base] = { lv: 1, xp: 0, n: {}, load: null, rs: 1 })
        const bak = JSON.stringify({ lv: rec.lv, n: rec.n, load: rec.load, cls: g.save.cls })
        const sb = stdBase(base, v); rec.lv = 50; rec.n = sb.n; rec.load = LOAD[base].slice()
        if (adv) g.advtStart(cls, lv); else { g.advtEnd(); g.save.cls = cls }
        if (adv && load) { const r = g.jobRec(cls); r.load = load.slice() } // 出征配置（load：四招技能代號；不指定＝試玩的推薦配置）
        const rnd0 = Math.random, now0 = performance.now; Math.random = mul(seed)
        try {
            g.start(dg, df); for (let i = 0; i < 200 && g.gstate !== 'play'; i++) await new Promise((r) => setTimeout(r, 50))
            if (g.gstate !== 'play') throw new Error('副本沒有開始')
            const G = g.Gx, p = G.p, GR = window.SIM.GEAR[gear]
            G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.ckId = null
            G.gear = { ...GR }; p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * (G.jn.kp_vit || 0)) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); g.calcStats()
            let fake = 1e9; performance.now = () => (fake += 1e5)
            for (let i = 0; i < cards; i++) { G.lvlQueue = 1; if (g.gstate === 'levelup') g.setState('play'); g.openLevelUp(); if (g.gstate !== 'levelup') break; g.choose(window.SIM.pickCard('', 'sane')); if (g.gstate === 'levelup') g.setState('play') }
            G.lvlQueue = 0; if (g.gstate !== 'play') g.setState('play'); g.calcStats(); G.pot = null; if (soul) g.nfBegin(soul)
            for (let i = 0; i < 600 && !G.enemies.length; i++) g.update(1 / 30)
            const tpl = G.enemies[0], mine = new Set()
            G.enemies.length = 0; p.hp = p.maxHp; G.eliteT = 1e9; G.ovC = 0; G.ovT = 0; G.fury = 0
            const ox = p.x, oy = p.y, t0 = G.t, types = ['goblin', 'goblin', 'goblin', 'warrior']
            const tough = (e) => { e.hp *= S.hpX; e.maxHp = e.hp; e.dmg *= S.dmgX; mine.add(e); return e }
            const ring = () => { let n = 0; for (const e of G.enemies) if (e.hp > 0 && mine.has(e) && !e.dum) n++; for (let i = n; i < S.ring; i++) { const a = Math.random() * Math.PI * 2, d = S.R0 + Math.random() * (S.R1 - S.R0); tough(g.spawnEnemy(types[Math.floor(Math.random() * types.length)], { at: [p.x + Math.cos(a) * d, p.y + Math.sin(a) * d * 0.8] })) } }
            let dum = null
            if (S.dummy) { dum = { ...tpl, id: 61000, dum: true, d: { ...tpl.d, still: 1, dmg: 0, spd: 0, ranged: false, fast: 0, boss: false }, hp: 1e9, maxHp: 1e9, dmg: 0, spd: 0, elite: true, scale: 1.45, r: tpl.r * 1.4, hurt: 0, slow: 0, freeze: 0, burn: 0 }; mine.add(dum) }
            let dumDealt = 0
            const m = { cls, lv: adv ? lv : 50, v: adv ? '' : P2[base][v] + (noPull ? '/noPull' : ''), scen, mode, gear, cards, maxHp: Math.round(p.maxHp), ult: 0, ult1: 0, tFire: 0, ovDur: 0 }
            let eT = 0, sT = 0, last = p.hp, fired = false, dead = 0
            const W = { dealt: 0, dum0: 0, kills: 0, taken: 0, heal: 0, minHp: 1, uniq: new Set(), clump: 0, clumpN: 0, ctl: 0 }
            const T = { dealt: 0, dum: 0, kills: 0, taken: 0, heal: 0, uDealt: 0, upT: 0, gaps: [], last: -1 }
            let d0 = G.dmgDealt, k0 = G.kills, prevHp = new Map()
            for (let f = 0; f < secs * 30; f++) {
                const t = G.t - t0
                G.lvlQueue = 0; G.eliteT = 1e9
                if (g.gstate === 'chest') { g.chestPick(0); if (g.gstate === 'chest') g.setState('play') }
                if (g.gstate === 'levelup') { g.choose(0); if (g.gstate === 'levelup') g.setState('play') }
                if (g.gstate !== 'play' && !p.dead) g.setState('play')
                for (let i = G.enemies.length - 1; i >= 0; i--) { const e = G.enemies[i]; if (!mine.has(e) && !e.ally && !e.summon && !e.own) G.enemies.splice(i, 1) } // 只留下情境自己的敵人（召喚物、友軍保留）
                G.boss = null
                if (f % 10 === 0) ring()
                if (dum) { dum.x = p.x; dum.y = p.y - 95; dum.kx = dum.ky = 0; dum.hp = 1e9; if (G.enemies.indexOf(dum) < 0) G.enemies.push(dum) }
                if (S.eliteS && (eT += 1 / 30) >= S.eliteS) { eT = 0; const a = Math.random() * Math.PI * 2; tough(g.spawnEnemy('warrior', { elite: true, at: [p.x + Math.cos(a) * S.R0, p.y + Math.sin(a) * S.R0 * 0.8] })) }
                if (S.slam && (sT += 1 / 30) >= S.slam) { sT = 0; g.hurtPlayer(p.maxHp * 0.06, 'slam') }
                if (mode === 'off' || (mode === 'force' && once && m.ult >= 1 && !(G.ovT > 0))) { G.ovC = 0; G.ovNeed = 1e9 } // once：只量第一次施放（之後不再累積）
                if (mode === 'force' && !fired && t >= tF) { fired = true; if (S.hp0) { p.hp = p.maxHp * S.hp0; last = p.hp } G.ovC = G.ovNeed * 0.999 }
                if (mode === 'off' && !fired && t >= tF) { fired = true; if (S.hp0) { p.hp = p.maxHp * S.hp0; last = p.hp } }
                const ov0 = G.ovT
                p.x = ox; p.y = oy
                const dd0 = G.dmgDealt, kk0 = G.kills
                // noPull：只在測試裡把迴旋斬的吸怪位移抵銷（和遊戲裡吸怪的算式相同：精英 80、一般 210 每秒，王不受影響），用來分離「吸怪」本身的價值
                const pull = []
                if (noPull && G.ovT > 0 && G.bc === 'knight' && !G.C.ult) for (const e of G.enemies) { if (e.hp <= 0 || e.d.boss) continue; const dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy); if (d < G.spinPR + e.r && d > 44) { const v = Math.min(d - 44, (e.elite ? 80 : 210) / 30); pull.push([e, (dx / d) * v, (dy / d) * v]) } }
                g.update(1 / 30)
                for (const [e, vx, vy] of pull) { e.x -= vx; e.y -= vy }
                if (!(ov0 > 0) && G.ovT > 0) { m.ult++; if (!m.ult1) m.ult1 = +t.toFixed(1); if (m.ult === 1) m.tFire = +t.toFixed(1) }
                if (G.ovT > 0 && m.ult === 1) m.ovDur = +(m.ovDur + 1 / 30).toFixed(2)
                const dHit = dum ? Math.max(0, 1e9 - dum.hp) : 0; dumDealt += dHit
                const dDealt = G.dmgDealt - dd0, dK = G.kills - kk0, dHp = p.hp - last
                T.dealt += dDealt; T.kills += dK; if (dHp < 0) T.taken -= dHp; else T.heal += dHp
                if (G.ovT > 0 || ov0 > 0) { T.uDealt += dDealt; T.upT += 1 / 30 } // 必殺技期間（含施放那一格）的傷害與時間：nat 模式看「必殺技佔多少輸出、多久放一次」
                if (!(ov0 > 0) && G.ovT > 0) { if (T.last >= 0) T.gaps.push(t - T.last); T.last = t }
                const inW = t >= tF && t < tF + win
                if (inW) {
                    W.dum0 += dHit; W.dealt += dDealt; W.kills += dK; if (dHp < 0) W.taken -= dHp; else W.heal += dHp; W.minHp = Math.min(W.minHp, p.hp / p.maxHp)
                    let near = 0, ctl = 0; for (const e of G.enemies) { if (e.hp <= 0 || e.dum) continue; if (Math.hypot(e.x - p.x, e.y - p.y) < 130) near++; if (e.freeze > 0 || e.stun > 0) ctl++ }
                    W.clump += near; W.clumpN++; W.ctl += ctl / 30
                    if (G.ovT > 0) for (const e of G.enemies) { const h0 = prevHp.get(e); if (h0 != null && e.hp < h0) W.uniq.add(e) }
                }
                prevHp.clear(); for (const e of G.enemies) prevHp.set(e, e.hp)
                last = p.hp
                if (p.dead || p.hp <= 0) { dead = +t.toFixed(1); break }
                if (f % 150 === 0) await tk()
            }
            const el = Math.max(1, Math.min(secs, dead || secs))
            Object.assign(m, {
                wDealt: Math.round(W.dealt), wDum: Math.round(W.dum0), wKills: W.kills, wTaken: Math.round(W.taken), wTakenPct: +(W.taken / p.maxHp * 100).toFixed(0), wHealPct: +(W.heal / p.maxHp * 100).toFixed(0), wMinHp: +W.minHp.toFixed(2),
                uniq: W.uniq.size, clump: +(W.clump / Math.max(1, W.clumpN)).toFixed(1), ctlES: Math.round(W.ctl),
                casts: m.ult, cpm: +(m.ult / el * 60).toFixed(2), upPct: +(T.upT / el * 100).toFixed(1), uShare: T.dealt ? +(T.uDealt / T.dealt * 100).toFixed(1) : 0, gap: T.gaps.length ? +(T.gaps.reduce((a, b) => a + b, 0) / T.gaps.length).toFixed(1) : 0,
                dps: Math.round(T.dealt / el), dumDps: dum ? Math.round(dumDealt / el) : 0, kpm: +(T.kills / el * 60).toFixed(0), takenPctS: +(T.taken / el / p.maxHp * 100).toFixed(2), dead, maxHpEnd: Math.round(p.maxHp)
            })
            { const Sc = G.nf && G.nf.c; if (Sc) Object.assign(m, { soul, soulN: Sc.n.join('/'), soulDps: Math.round(Sc.dmg / el), soulPct: +(Sc.dmg / Math.max(1, T.dealt - Sc.dmg) * 100).toFixed(1) }) } // 魂魄占主人輸出的比例
            void d0; void k0
            G.over = true; g.setState('over'); g.enterTown(true)
            return m
        } finally {
            Math.random = rnd0; performance.now = now0; if (adv) g.advtEnd()
            const b = JSON.parse(bak); rec.lv = b.lv; rec.n = b.n; rec.load = b.load; g.save.cls = b.cls
        }
    }
    // 成對量測：同一個設定跑 force 與 off，回傳差值（必殺技的邊際價值）
    async function upair(o) {
        const a = await ulab({ ...o, mode: 'force' }), b = await ulab({ ...o, mode: 'off' })
        return { cls: a.cls, lv: a.lv, v: a.v, scen: a.scen, fire: a.tFire, dur: a.ovDur, dDealt: a.wDealt - b.wDealt, dDealtPct: b.wDealt ? Math.round((a.wDealt / b.wDealt - 1) * 100) : 0, dKills: a.wKills - b.wKills, dTakenPct: a.wTakenPct - b.wTakenPct, onTakenPct: a.wTakenPct, offTakenPct: b.wTakenPct, healPct: a.wHealPct, minOn: a.wMinHp, minOff: b.wMinHp, uniq: a.uniq, clumpOn: a.clump, clumpOff: b.clump, ctlOn: a.ctlES, ctlOff: b.ctlES, deadOn: a.dead, deadOff: b.dead, dumOn: a.dumDps, dumOff: b.dumDps, on: a, off: b }
    }
    // 完整副本（機器人走位，從零能量開始）：ult＝true 照常施放、false 整場不施放。回傳 simRun 的列＋施放次數、第一次的秒數、施放期間的總秒數
    async function ufull({ cls = 'knight', lv = 70, v = 0, ult = true, dg = 1, df = 2, gear = 'purple7', skill = 'avg', seed = 5, maxMin = 14, bd = null, load = null } = {}) {
        if (g.gstate !== 'town') g.enterTown(true)
        const adv = !!g.ADV_KIT[cls], base = g.CLASSES[cls].base || cls, rec = g.save.job[base]
        const bak = JSON.stringify({ lv: rec.lv, n: rec.n, load: rec.load, cls: g.save.cls })
        rec.lv = 50; rec.n = stdBase(base, v).n; rec.load = LOAD[base].slice()
        if (adv) g.advtStart(cls, lv); else g.advtEnd()
        if (adv && load) g.jobRec(cls).load = load.slice()
        const up0 = g.update; let n = 0, t1 = 0, upT = 0, was = false
        g.update = function (dt) { const G = g.Gx; if (G && !ult) { G.ovC = 0; G.ovNeed = 1e9 } const r = up0.apply(this, arguments); if (G) { const on = G.ovT > 0; if (on && !was) { n++; if (!t1) t1 = Math.round(G.t) } if (on) upT += dt; was = on } return r }
        try {
            const row = await window.simRun({ cls, dg, df, gear, skill, maxMin, pick: 'sane', seed, drill: true, pace: 2, ...(bd != null ? { bd } : {}) }) // bd：BOSS 演習（2＝直接從新版霸王開打）
            return Object.assign({ cls, lv: adv ? lv : 50, v: adv ? '' : P2[base][v], ult, casts: n, ult1: t1, upPct: row.min ? Math.round(upT / (row.min * 60) * 100) : 0 }, row)
        } finally { g.update = up0; if (adv) g.advtEnd(); const b = JSON.parse(bak); rec.lv = b.lv; rec.n = b.n; rec.load = b.load; g.save.cls = b.cls }
    }
    window.ulab = ulab; window.upair = upair; window.ufull = ufull; window.ULAB = { stdBase, LOAD, P2, SCEN }
})()
