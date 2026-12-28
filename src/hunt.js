// 自動狩獵（T-K01，2026-12-19）：既有單人副本戰鬥的「另一種操作方式」，不是另一套戰鬥。
// 這個檔案有三塊：
//   一、戰鬥 AI：每一幀替玩家決定「往哪走、要不要翻滾」。只做玩家做得到的事（移動向量＋翻滾鍵），技能、傷害、冷卻、無敵時間全部照原本的規則。
//   二、流程：選卡、戰地寶箱、討伐寶箱（小瑪莉）、結算、回城、再次出征，以及所有停止條件。操作的是和玩家同一組按鈕／函式。
//   三、介面：討伐委託裡的「自動狩獵」視窗、戰鬥中的狀態列、停止原因。
// 伺服器：出征前 hunt_run_start（檢查開放對象與每日額度，同一個請求開場）、結算後 hunt_report（回報這一場 AI 操作的秒數）；
//   戰鬥中不發任何請求。月卡：mcard_use／mcard_daily。規則與數字都在伺服器（supabase/schema.sql 的 @hunt 段落）。
window.OL_HUNT_CFG = (c) => { c = c && typeof c === 'object' ? c : {}; const n = (v, a, b) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, Math.round(+v))) : a); return { st: c.st === 'atk' || c.st === 'bal' || c.st === 'eva' ? c.st : '', sp: n(c.sp, 1, 3), pot: !!c.pot, nf: !!c.nf, runs: n(c.runs, 0, 999), min: n(c.min, 0, 1440) } } // 設定的格式檢查（game.js 的 setOf 用）
// game.js 在自己的作用域裡，所以由它呼叫 OL_HUNT_MK(E) 把需要的東西交過來（和任務系統 OL_QUEST 相同的做法）。E.G、E.state、E.save… 是會變動的，每次都重新讀
window.OL_HUNT_MK = (E) => {
    'use strict'
    const TF = E.tf || null // 魂魄入體（game.js 交過來的小介面；沒有＝這個版本沒有招魂系統）
    const { persist, VORTEX, GK, CHUNK, chunkProps, dash, SG, BUFFS, OLA, ACCT, cloudPush, fgWait, useSave, putMeta, acctNote, refreshMenu, tone, POT, bagCount, DUNGEONS, dgCan, isTestDg, rsLocked, bagFree, expOpen, closeExp, dfOf, dfUnlocked, myRunCls, heroG, sprOf, mySkin, ADV_KIT, loadSet, need, claimGate, townBusy, startGame, banner, setOpen, togglePause, choose, chestPick, WH, whGo, whPay, whClose, canSpin, spinCost, spinMax, ITEMS, overLeave, bcOf, CLASSES, diffsOf, DIA_IMG, RARITY, setPut, renderExp, renderBag } = E
    const TAU = Math.PI * 2, ND = 16, DX = [], DY = []
    for (let i = 0; i < ND; i++) { DX.push(Math.cos((i / ND) * TAU)); DY.push(Math.sin((i / ND) * TAU)) }
    DX.push(0); DY.push(0) // 第 ND 個候選＝站著不動
    // ───────────────────────── 一、戰鬥 AI ─────────────────────────
    // 三種策略只差在「願意離怪多近」：pad 與怪保持的間距、touch 碰撞傷害的權重、tol 身邊可以容忍幾隻怪、crowd 超過之後的壓力、
    //   opp 貼近輸出的吸引力、panic 被圍到幾隻（且生命低於 hp）就翻滾脫身、od 會不會把翻滾當攻擊手段。
    //   躲紅圈、躲 BOSS 危險技能、躲投射物：三種策略完全相同（下面的 D 值，不看策略）。
    const STR = {
        atk: { name: '進攻型', tip: '衝進怪群快速清怪，會承受一般接觸傷害', pad: 3, touch: 0.5, tol: 9, crowd: 4, opp: 1.5, panic: 6, hp: 0.4, od: 2 },
        bal: { name: '均衡型', tip: '在怪群邊緣作戰，兼顧輸出與安全', pad: 20, touch: 1, tol: 5, crowd: 9, opp: 1, panic: 3, hp: 0.65, od: 1 },
        eva: { name: '迴避型', tip: '保持距離、邊走邊打，盡量不讓怪物近身', pad: 46, touch: 1.8, tol: 2, crowd: 15, opp: 0.55, panic: 2, hp: 1, od: 0 }
    }
    // 各職業（一轉核心）的作戰距離：melee 近戰、reach 主要攻擊大約打得到的距離；band＝三種策略想和目標保持的距離 [最近, 最遠]
    const CLS = {
        knight: { melee: 1, reach: 80, band: { atk: [0, 40], bal: [30, 66], eva: [52, 84] }, def: 'atk' },
        swordsman: { melee: 1, reach: 90, band: { atk: [0, 46], bal: [34, 74], eva: [58, 94] }, def: 'bal' },
        mage: { melee: 0, reach: 250, band: { atk: [60, 140], bal: [95, 170], eva: [130, 215] }, def: 'bal' },
        archer: { melee: 0, reach: 290, band: { atk: [70, 150], bal: [100, 180], eva: [140, 230] }, def: 'bal' }
    }
    const tgIn = (t, x, y, m) => {
        const dx = x - t.x, dy = y - t.y
        if (t.k === 2) { const ca = Math.cos(t.a), sa = Math.sin(t.a), u = dx * ca + dy * sa, v = -dx * sa + dy * ca; return u >= -m && u <= t.len + m && Math.abs(v) <= t.w + m }
        if (t.k === 6) { // 棋盤（第三、四章 BOSS）：腳底或四周 m 以內碰到會爆的格子
            const h = t.n / 2, ch = t.cw * 0.7, f = (qx, qy) => { const i = Math.floor(qx / t.cw + h), j = Math.floor(qy / ch + h); return i >= 0 && j >= 0 && i < t.n && j < t.n && ((i + j) & 1) === t.par }
            return f(dx, dy) || f(dx - m, dy) || f(dx + m, dy) || f(dx, dy - m * 0.7) || f(dx, dy + m * 0.7)
        }
        if (t.k === 7 && !t.wedge) { for (let i = 0; i < t.n; i++) { const a = t.a + (i / t.n) * TAU, ca = Math.cos(a), sa = Math.sin(a), u = dx * ca + dy * sa; if (u >= (t.ri || 0) - m && u <= t.len + m && Math.abs(-dx * sa + dy * ca) <= t.w + m) return true } return false } // 放射光束
        const de = Math.hypot(dx, dy / 0.7)
        if (t.k === 7) { if (de >= t.len + m || de < (t.ri || 0) - m) return false; const per = TAU / t.n, w = t.w + m / Math.max(50, de); let da = (Math.atan2(dy / 0.7, dx) - t.a) % per; if (da < 0) da += per; return da < w || da > per - w } // 扇形輻條
        if (t.k === 1) { if (de >= t.R + m) return false; let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.abs(da) < t.w + 0.1 + m / Math.max(50, de) }
        if (t.k === 5) return de >= (t.ri || 0) - m && de < t.R + m
        return de < t.R + m
    }
    const AI = { k: 'bal', mx: 0, my: 0, li: ND, side: 1, sx: 0, sy: 0, ix: 0, iy: 0, sT: 0, stuck: 0, hold: 0, keep: 0, lastHp: 0, hurtT: 9, cx: 1e9, cy: 1e9, props: [], dbg: null }
    const NE = [], NX = [], NY = [], NR = [], NW = [], TG = [], SH = [], GO = [], SC = new Float64Array(ND + 1), DD = new Float64Array(ND + 1)
    const aiReset = (k) => Object.assign(AI, { k: STR[k] ? k : 'bal', mx: 0, my: 0, li: ND, side: Math.random() < 0.5 ? 1 : -1, sT: 0, stuck: 0, hold: 0, keep: 0, hurtT: 9, cx: 1e9, cy: 1e9 })
    // BOSS 機制的專門動作（原本在 tools/sim-battle-page.js 的模擬機器人，移過來給正式的 AI 用）。回傳 1＝方向已經決定（AI.gx／gy 或 AI.hold）、0＝照一般走位
    function mech(p) {
        const b = E.G.boss, V = E.G.vortex
        const go = (x, y) => { const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy) || 1; AI.gx = dx / d; AI.gy = dy / d; return 1 }
        AI.wd = 0
        if (V) { // 死亡漩渦：提前離開；被吸住就翻滾掙脫
            const dx = p.x - V.x, dy = p.y - V.y, de = Math.hypot(dx, dy / 0.7)
            if (de < VORTEX.R + 25) { const d = Math.hypot(dx, dy) || 1; AI.gx = (dx || 1) / d; AI.gy = dy / d; if (V.t >= V.wind && de < VORTEX.R * 0.8) AI.wd = 1; return 1 }
        }
        if (E.G.duel && !E.G.duel.end) { const R = E.G.duel, de = Math.hypot(p.x - R.x, (p.y - R.y) / 0.8); if (de > R.R - 34) return go(R.x, R.y) } // 王城決鬥：留在槍陣裡（走出去會被刺傷）
        const C4 = E.G.c4
        if (C4) { // 第四章（凜冬熔爐）
            const H = E.G.telegraphs.find((t) => t.half && t.t < t.life && tgIn(t, p.x, p.y, 20)); if (H) { const ux = Math.cos(H.a), uy = Math.sin(H.a), u = (p.x - H.x) * ux + (p.y - H.y) * uy; return go(p.x - ux * (u + 45), p.y - uy * (u + 45)) } // 霜火天裂：越過裂縫到另一半（只越過一點，第二段才回得來）
            if (C4.safe && C4.safe.pts.length) { let z = null, zd = 1e9; for (const s of C4.safe.pts) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < zd) { zd = d; z = s } } if (z && zd > 14) return go(z.x, z.y); if (z) { AI.hold = 1; return 1 } } // 凜冬審判：躲進冰柱的影子或噴氣孔
            const a = b && b.mb && b.mb.act
            if (a && a.k === 'fstorm' && C4.pil.length) { // 暴風雪之矛：站到冰柱背後（冰矛撞碎冰柱 → 獵首者暈眩）
                let best = null, bd = 1e9; for (const o of C4.pil) { const d = Math.hypot(o.x - p.x, o.y - p.y); if (d < bd && d < 420 && o.life - o.t > 2) { bd = d; best = o } }
                if (best) { const dx = best.x - b.x, dy = best.y - b.y, l = Math.hypot(dx, dy) || 1, tx = best.x + dx / l * (best.r + 30), ty = best.y + dy / l * (best.r + 30); if (Math.hypot(tx - p.x, ty - p.y) > 10) return go(tx, ty); AI.hold = 1; return 1 }
            }
            if (C4.fr > 60 && !C4.warm && C4.warmPt && !E.G.telegraphs.some((t) => !t.c && !t.mob && t.t < t.life)) { const o = C4.warmPt, d = Math.hypot(o.x - p.x, o.y - p.y); if (d < 560) return go(o.x, o.y + (o.t.r + 40)) } // 太冷：沒有王的招式時走向最近的熱源
            const ER = b && b.fg && b.fg.act && b.fg.act.k === 'erupt' ? E.G.telegraphs.filter((t) => t.k === 5 && t.b2 && t.own === b.id && t.t < t.life) : null // 熔爐噴發（三圈火環由內往外依序爆發）：內圈炸完就往內走；站在最內圈先往外一步
            if (ER && ER.length) {
                const t0 = ER[0], d = Math.hypot(p.x - t0.x, (p.y - t0.y) / 0.7), mine = ER.find((t) => d >= (t.ri || 0) - 12 && d < t.R + 12)
                if (mine) {
                    const dx = p.x - t0.x, dy = p.y - t0.y, l = Math.hypot(dx, dy) || 1
                    if (!(mine.ri > 0)) return go(t0.x + dx / l * (mine.R + 60), t0.y + dy / l * (mine.R + 60) * 0.7)
                    if (!ER.some((t) => t.R === mine.ri)) return go(t0.x, t0.y)
                    const r = mine.ri + 18; if (d > r + 14) return go(t0.x + dx / l * r, t0.y + dy / l * r * 0.7) // 內圈還沒炸：先貼到內圈的外緣等
                    AI.hold = 1; return 1
                }
            }
        }
        const K3 = E.G.k3t
        if (K3 && b && b.hp > 0) { // 第三章（失落的王城）：罪印留在內圈、王威／萬軍箭雨第一波走到王身邊的藍圈（離外緣比較近就交給一般閃避往外走）；其他結構化預警交給一般閃避
            for (const t of E.G.telegraphs) {
                if (!t.k3 || t.t >= t.life) continue
                const de = Math.hypot(p.x - t.x, (p.y - t.y) / 0.7)
                if (t.k3 === 'brand' && de < t.R + 20) { if (de > t.ri * 0.5) return go(t.x, t.y); AI.hold = 1; return 1 }
                if ((t.k3 === 'awe' || t.k3 === 'rain1') && de > t.ri * 0.6 && de < t.R + 30 && t.R - de >= de - t.ri) return go(t.x, t.y)
            }
        }
        if (!b || !(b.hp > 0)) return 0
        for (const t of E.G.telegraphs) if (t.c === 1 && t.R > 0) { // 藍圈安全區（萬軍箭雨）：站在同心的紅圈裡時走進藍圈
            const inRed = E.G.telegraphs.some((r) => r !== t && !r.c && !r.k && r.x === t.x && r.y === t.y && Math.hypot(p.x - r.x, (p.y - r.y) / 0.7) < r.R + 20)
            if (inRed) { if (Math.hypot(p.x - t.x, (p.y - t.y) / 0.7) > t.R * 0.55) return go(t.x, t.y); AI.hold = 1; return 1 }
        }
        if (b.doom && b.doom.safe) { let z = null, zd = 1e9; for (const s of b.doom.safe) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < zd) { zd = d; z = s } } if (z && zd > 12) return go(z.x, z.y); if (z) { AI.hold = 1; return 1 } } // 末日審判：走進安全位置
        for (const t of E.G.telegraphs) { if (t.c === 1 || t.k === 3 || t.k === 2) continue; if (tgIn(t, p.x, p.y, 30)) return 0 } // 自己站在會受傷的預警裡：先交給一般的閃避
        if (b.lord && b.gd) { // 霸王格擋中：繞到側面（正面的傷害會被擋掉）
            let da = Math.atan2((p.y - b.y) / 0.7, p.x - b.x) - b.gd.a; da = Math.atan2(Math.sin(da), Math.cos(da))
            if (Math.abs(da) < GK.guard.arc + 0.25) { const s2 = da >= 0 ? 1 : -1, an = Math.atan2(p.y - b.y, p.x - b.x) + s2 * 0.9, R = Math.max(110, AI.lo + (b.r || 30)); return go(b.x + Math.cos(an) * R, b.y + Math.sin(an) * R) }
            return 0
        }
        if (b.lord) { // 引霸王的衝鋒撞障礙物
            const a = b.act, props = []; const cx = Math.floor(b.x / CHUNK), cy = Math.floor(b.y / CHUNK)
            if ((a && a.k === 'charge' && a.st < 2) || (!a && b.hp < b.maxHp * 0.7 && b.cds && b.cds.charge < 2.5 && !(b.stun > 0))) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of chunkProps(cx + i, cy + j)) props.push(o)
            if (a && a.k === 'charge' && a.st < 2) { // 路徑上（我前面）有障礙物 → 站著等牠撞；沒有 → 一般閃避
                const dp = (p.x - b.x) * a.ux + (p.y - b.y) * a.uy
                for (const o of props) { const al = (o.x - b.x) * a.ux + (o.y - b.y) * a.uy, pe = Math.abs((o.x - b.x) * a.uy - (o.y - b.y) * a.ux); if (al > 40 && al < dp - 20 && pe < o.t.r + 22) { AI.hold = 1; return 1 } }
                return 0
            }
            if (props.length) { // 衝鋒快好了：站到障礙物後面
                let best = null, bd = 1e9; for (const o of props) { const d = Math.hypot(o.x - b.x, o.y - b.y); if (d > 120 && d < 420 && d < bd) { bd = d; best = o } }
                if (best) { const ux = (best.x - b.x) / bd, uy = (best.y - b.y) / bd, tx = best.x + ux * (best.t.r + 95), ty = best.y + uy * (best.t.r + 95) / 1.3; if (Math.hypot(tx - p.x, ty - p.y) > 14) return go(tx, ty); AI.hold = 1; return 1 }
            }
        }
        return 0
    }
    // 每一幀：決定移動向量（AI.mx／my）與要不要翻滾。做法：16 個方向＋原地共 17 個候選，各自估「危險」與「好處」，選分數最高的。
    function steer(dt) {
        const p = E.G.p, C = CLS[E.G.bc] || CLS.knight
        const hpK = p.hp / p.maxHp, P = E.G.pot
        let pots = 0; if (P) for (const k in P.have) pots += Math.max(0, P.have[k] - P.used[k])
        // 生命很低又沒有藥水：不管選哪種策略都先保命（改用迴避型的距離），補回來再恢復
        const S = hpK < 0.3 && !pots && AI.k !== 'eva' ? STR.eva : STR[AI.k], band = C.band[S === STR.eva ? 'eva' : AI.k]
        const hpMul = hpK < 0.35 ? 2.3 : hpK < 0.6 ? 1.45 : 1
        const sp = E.G.st.speed * (p.slowT > 0 ? 0.6 : 1)
        if (p.hp < AI.lastHp - 0.5) AI.hurtT = 0; else AI.hurtT += dt
        AI.lastHp = p.hp; AI.hold = 0; AI.lo = band[0]
        const dashOk = p.dashCd <= 0 && p.dashT <= 0
        let wantDash = 0
        // 1. BOSS 機制（絕對優先，和模擬機器人驗證過的做法相同）
        if (mech(p)) {
            if (AI.hold) { AI.mx = AI.my = 0 } else { AI.mx = AI.gx; AI.my = AI.gy }
            AI.li = ND; if (AI.wd && dashOk) wantDash = 1
            return finish(p, wantDash, dt)
        }
        // 2. 蒐集附近的怪、預警、投射物
        NE.length = NX.length = NY.length = NR.length = NW.length = TG.length = SH.length = GO.length = 0 // NX／NY／NR／NW 和 NE 同步清空（原本漏清：每次判斷都往後加，連續狩獵每場多佔約 10 MB）
        const b = E.G.boss, t1 = 0.24
        let nd = 1e9, ne = null, sx = 0, sy = 0, sn = 0, touchN = 0, pri = null, prd = 1e9, prk = 0, fe = null, fd2 = 1e12
        for (const e of E.G.enemies) {
            if (!(e.hp > 0)) continue
            const dx = e.x - p.x, dy = e.y - p.y, d2 = dx * dx + dy * dy
            if (d2 > 250000) { const q = e === b ? d2 / 1e4 : d2; if (q < fd2) { fd2 = q; fe = e } continue } // 太遠：不參與走位評分，只記下最近的一隻（正在打的王優先）
            const d = Math.sqrt(d2) || 1
            // 優先目標：魂匣（儀式中）＞ 終局王 ＞ 王／精英
            const k = e.type === 'phyl' ? 4 : e === b && b.tier === 2 ? 3 : e.d.boss ? 2 : e.elite ? 1 : 0
            if (k > prk || (k === prk && k > 0 && d < prd)) { prk = k; pri = e; prd = d }
            if (d < nd) { nd = d; ne = e }
            if (d2 > 160000 || (NE.length >= 110 && d > 210)) continue
            // 預測 t1 秒後的位置：一般的怪朝玩家走；撲擊中的照撲擊方向；不會動／被定住的留在原地
            let ex = e.x, ey = e.y
            if (e.lg === 2) { ex += e.lgX * e.lgV * Math.min(t1, e.lgT > 0 ? e.lgT : t1); ey += e.lgY * e.lgV * Math.min(t1, e.lgT > 0 ? e.lgT : t1) }
            else if (e.fixed) { ex += e.fixed.vx * t1; ey += e.fixed.vy * t1 }
            else if (!e.d.still && !(e.stun > 0) && !(e.freeze > 0) && e.lg !== 1 && e.state !== 'wind') { const m = Math.min(e.spd * (e.slow > 0 ? 0.5 : 1) * t1, Math.max(0, d - e.r - 10)); ex -= (dx / d) * m; ey -= (dy / d) * m }
            const harm = e.dmg > 0 && !(e.stun > 0) && !e.noTouch && e.state !== 'wind'
            NE.push(e); NX.push(ex); NY.push(ey); NR.push(e.r + 13)
            NW.push(harm ? Math.min(4, Math.max(0.35, (e.dmg / p.maxHp) * 12)) * (e.d.boss ? 1.5 : 1) : 0)
            if (d < 300) { sx += e.x; sy += e.y; sn++ }
            if (harm && d < e.r + 19) touchN++
        }
        let tMin = 9 // 我現在站的位置上，最快爆發的那個預警還有幾秒
        for (const t of E.G.telegraphs) {
            if (t.c === 1 || t.k === 3) continue // 藍圈＝安全區、漩渦由 mech 處理
            const far = t.k === 2 ? t.len + 260 : t.R + 260
            if (Math.abs(t.x - p.x) > far || Math.abs(t.y - p.y) > far) continue
            TG.push(t)
            if (!(t.c === 2 && t.life > 3) && tgIn(t, p.x, p.y, 10)) tMin = Math.min(tMin, t.life - t.t)
        }
        for (const s of E.G.eshots) { const dx = p.x - s.x, dy = p.y - 22 - s.y; if (dx * dx + dy * dy < 78400) SH.push(s) }
        // 障礙物（樹、石頭）：換到新的區塊才重抓
        const cx = Math.floor(p.x / CHUNK), cy = Math.floor(p.y / CHUNK)
        if (cx !== AI.cx || cy !== AI.cy) { AI.cx = cx; AI.cy = cy; AI.props.length = 0; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (const o of chunkProps(cx + a, cy + c)) AI.props.push(o) }
        // 3. 目標（吸引力）：GO = [方向 x, 方向 y, 權重]
        const goal = (x, y, w) => { const dx = x - p.x, dy = y - p.y, d = Math.hypot(dx, dy); if (d > 1) GO.push(dx / d, dy / d, w) }
        const ranged = !C.melee
        let tx = 0, ty = 0, td = 1e9, tr = 0
        if (pri && (prk >= 3 || prd < 520)) { tx = pri.x; ty = pri.y; td = prd; tr = pri.r }
        else if (ranged && sn) { tx = sx / sn; ty = sy / sn; td = Math.hypot(tx - p.x, ty - p.y); if (ne && nd < td) { tx = ne.x; ty = ne.y; td = nd; tr = ne.r } }
        else if (ne) { tx = ne.x; ty = ne.y; td = nd; tr = ne.r }
        // 附近一隻敵人都沒有：走向遠處的敵人。終局王的獨立戰場不再出怪，躲招式拉開到 500 以外時，以前會照原方向一直走、王永遠追不上，這一場就打不完
        if (td === 1e9 && fe) { tx = fe.x; ty = fe.y; td = Math.hypot(tx - p.x, ty - p.y); tr = fe.r; if (fe.d.boss) prk = 2 }
        const lo = band[0] + tr, hi = band[1] + tr
        const weak = b && b.vuln > 0 && b.stun > 0, eat = b && b.lord && b.act && b.act.k === 'eat' // 王虛弱／啃肉回血：近戰貼上去全力輸出
        if (td < 1e9) {
            if ((weak || eat) && pri === b && C.melee) { if (td > b.r + 36) goal(tx, ty, 2.6) }
            else if (td > hi) goal(tx, ty, prk >= 2 ? 1.7 : 1.15)
            else if (td < lo) { // 太近：往外退，同時帶一點側向（繞著怪群走，不是直進直退）
                const k = Math.min(1, (lo - td) / 50), ox = (p.x - tx) / (td || 1), oy = (p.y - ty) / (td || 1), w = 0.9 + (lo - td) / 60
                GO.push(ox, oy, w * (0.55 + 0.45 * k)); GO.push(-oy * AI.side, ox * AI.side, w * 0.55 * (1 - k * 0.5))
            }
            else if (S !== STR.atk || ranged) goal(p.x - (ty - p.y) * AI.side, p.y + (tx - p.x) * AI.side, ranged ? 0.45 : 0.25) // 距離剛好：沿著怪群邊緣繞（不原地發呆、不來回抖動）
        }
        // 撿東西：討伐寶箱 ＞ 戰地寶箱 ＞ 藥水（受傷時）＞ 經驗寶石 ＞ 金幣。身邊越危險越不貪
        const safe = nd > 120 ? 1 : nd > 70 ? 0.6 : 0.3
        let bi = null, bv = 0
        if (!E.G.vac) for (const it of E.G.items) {
            const w = it.type === 'bchest' ? 60 : it.type === 'chest' ? 9 : it.type === 'potion' ? (hpK < 0.8 || pots < 3 ? 6 : 2.5) : it.type === 'coin' ? 1.2 : 0; if (!w) continue
            const d = Math.hypot(it.x - p.x, it.y - p.y), v = w / (d + 60); if (v > bv && (d < 620 || it.type === 'bchest')) { bv = v; bi = it }
        }
        else for (const it of E.G.items) if (it.type === 'bchest') { bi = it; bv = 1 }
        if (bi) goal(bi.x, bi.y, bi.type === 'bchest' ? 5 : Math.min(1.6, bv * 110) * safe)
        if (E.G.gems.length && !(bi && bi.type === 'bchest')) {
            const mr = E.G.st.magnet || 60, n = E.G.gems.length, step = n > 240 ? 3 : 1; let gb = null, gv = 0
            const gt = S === STR.eva ? 2 : S === STR.atk ? 6 : 3 // 寶石旁邊有幾隻怪就先不撿（等清掉或被吸過來）：不為了撿東西反覆進出怪群
            for (let i = 0; i < n; i += step) {
                const q = E.G.gems[i], d = Math.hypot(q.x - p.x, q.y - p.y); if (d > 420 || d < mr * 0.8) continue
                const v = (q.v || 1) / (d + 50); if (v <= gv) continue
                let c = 0; for (let j = 0; j < NE.length && c <= gt; j++) if (NW[j] && Math.abs(NX[j] - q.x) < 80 && Math.abs(NY[j] - q.y) < 80) c++
                if (c <= gt) { gv = v; gb = q }
            }
            if (gb) goal(gb.x, gb.y, Math.min(0.9, 0.35 + gv * 12) * safe * (td > hi + 80 || td === 1e9 ? 1.6 : 1))
        }
        if (!GO.length && AI.li < ND) GO.push(DX[AI.li], DY[AI.li], 0.3) // 什麼都沒有：照原方向前進（怪會自己圍過來）
        // 4. 幫每個候選方向打分
        const wT = 62 * S.touch * hpMul, pad = S.pad + (hpK < 0.35 ? 14 : 0)
        let best = ND, bs = -1e9, bHit = 0, ls = -1e9
        for (let i = 0; i <= ND; i++) {
            const ux = DX[i], uy = DY[i], qx = p.x + ux * sp * t1, qy = p.y + uy * sp * t1
            let D = 0, hit = 0
            for (const t of TG) {
                const rem = t.life - t.t
                if (t.c === 2 && t.life > 3) { if (tgIn(t, qx, qy, 12)) D += 240; continue } // 持續的毒霧／凋零地面：站在裡面會持續受傷並緩速
                const th = Math.min(rem, 1.1), x = p.x + ux * sp * th * 0.92, y = p.y + uy * sp * th * 0.92
                if (tgIn(t, x, y, 16)) { D += rem < 1.5 ? 1000 : 380; if (rem < 0.7) hit = 1 } else if (tgIn(t, x, y, 40)) D += 45
            }
            for (const s of SH) { // 投射物：算最接近的距離（玩家的受擊點在腳底上方 22）
                const rx = p.x - s.x, ry = p.y - 22 - s.y, vx = ux * sp - s.vx, vy = uy * sp - s.vy, vv = vx * vx + vy * vy || 1
                const tc = Math.max(0, Math.min(0.75, -(rx * vx + ry * vy) / vv)), dm = Math.hypot(rx + vx * tc, ry + vy * tc), hr = (s.hr || 16) + 9
                if (dm < hr) D += 520 * (1 - tc * 0.6); else if (dm < hr + 16) D += 70
            }
            let touch = 0, crowd = 0, reach = 0, blk = 0
            for (let j = 0; j < NE.length; j++) {
                const dx = qx - NX[j], dy = qy - NY[j], d = Math.hypot(dx, dy), cr = NR[j]
                if (NW[j] && d < cr + pad) touch += NW[j] * Math.min(1, (cr + pad - d) / (pad + 10))
                if (d < 115) crowd++
                if (d < C.reach + NE[j].r) reach++
                const e = NE[j]
                if (e.lg === 1) { const al = (qx - e.x) * e.lgX + (qy - e.y) * e.lgY, pe = Math.abs((qx - e.x) * e.lgY - (qy - e.y) * e.lgX); if (al > -10 && al < e.lgV * e.lgD + e.r + 20 && pe < e.r + 22) D += 230 } // 蓄力要撲過來：離開牠的撲擊路線
                if (i < ND && d < 150) { const c = ((NX[j] - p.x) * ux + (NY[j] - p.y) * uy) / (Math.hypot(NX[j] - p.x, NY[j] - p.y) || 1); if (c > 0.8) blk++ } // 這個方向被擋住的程度
            }
            D += touch * wT + Math.max(0, crowd - S.tol) * S.crowd
            if (S !== STR.atk || hpK < 0.5) D += Math.min(6, blk) * (S === STR.eva ? 9 : 5)
            for (const o of AI.props) { const dx = qx - o.x, dy = (qy - o.y) * 1.6; if (dx * dx + dy * dy < (o.t.r + 12) * (o.t.r + 12)) { D += 130; break } }
            let A = S.opp * 0.45 * Math.min(reach, 6) / 6
            for (let g = 0; g < GO.length; g += 3) A += GO[g + 2] * (ux * GO[g] + uy * GO[g + 1])
            if (i < ND && AI.li < ND) A += 0.42 * (ux * DX[AI.li] + uy * DY[AI.li]) // 慣性：不左右抖動
            if (i === ND) A -= ranged ? 0.25 : 0.12 // 站著不動要有理由
            if (AI.stuck > 0 && i < ND && GO.length) A += 0.9 * AI.side * (-uy * GO[0] + ux * GO[1]) // 卡住了：沿著障礙物的一側繞過去
            const sc = A * 100 - D
            SC[i] = sc; DD[i] = D + hit * 1e4
            if (sc > bs) { bs = sc; best = i }
            if (i === AI.li) ls = sc
        }
        // 不無故掉頭：要轉超過約 110 度，必須是因為原方向比較危險；只是「那邊有東西想去」就改成往那邊拐（選原方向兩側 90 度內最好的）
        if (best < ND && AI.li < ND && DD[AI.li] - DD[best] < 60) {
            let df = Math.abs(best - AI.li); if (df > ND / 2) df = ND - df
            if (df > 5) { let b2 = AI.li, s2 = SC[AI.li]; for (let k = -4; k <= 4; k++) { const j = (AI.li + k + ND) % ND; if (SC[j] > s2) { s2 = SC[j]; b2 = j } } best = b2; bs = s2 }
        }
        // 差不多就不換方向；剛換過方向的 0.2 秒內除非明顯比較好（躲預警、躲投射物一定明顯）否則不再換
        if (best !== AI.li && bs - ls < (AI.keep > 0 ? 70 : 16)) best = AI.li
        if (best !== AI.li) AI.keep = 0.2; else if (AI.keep > 0) AI.keep -= dt
        AI.li = best; AI.mx = DX[best]; AI.my = DY[best]; bHit = DD[best] >= 1e4 ? 1 : 0
        // 5. 翻滾（無敵時間照原本的規則：翻滾／閃現／瞬步期間不受傷）
        if (dashOk) {
            const boss2 = b && b.tier === 2 && b.hp > 0
            if (tMin <= 0.22 && bHit) wantDash = 1 // 走不出預警範圍：在爆發的瞬間翻滾穿過去
            else if (tMin > E.G.dashCd + 0.4) {
                let shot = 0; for (const s of SH) { const rx = p.x - s.x, ry = p.y - 22 - s.y, vx = AI.mx * sp - s.vx, vy = AI.my * sp - s.vy, vv = vx * vx + vy * vy || 1, tc = -(rx * vx + ry * vy) / vv; if (tc > 0 && tc < 0.12 && Math.hypot(rx + vx * tc, ry + vy * tc) < (s.hr || 16)) shot = 1 }
                if (shot && S !== STR.atk) wantDash = 1 // 來不及走開的投射物
                else if (touchN >= S.panic && hpK < S.hp && AI.hurtT < 0.6 && best < ND) wantDash = 1 // 被圍住又在掉血：往最空的方向脫身
                else if (hpK < 0.25 && touchN >= 1 && AI.hurtT < 0.4 && best < ND) wantDash = 1
                else if (S.od && !boss2 && !TG.length && best < ND && hpK > 0.5) { // 把翻滾當攻擊：武士瞬步斬過一排怪、弓手翻滾後射速提高
                    if (E.G.bc === 'swordsman') { let ln = 0; for (let j = 0; j < NE.length; j++) { const al = (NE[j].x - p.x) * AI.mx + (NE[j].y - p.y) * AI.my, pe = Math.abs((NE[j].x - p.x) * AI.my - (NE[j].y - p.y) * AI.mx); if (al > 10 && al < 170 && pe < 34) ln++ } if (ln >= (S.od > 1 ? 3 : 5)) wantDash = 1 }
                    else if (E.G.bc === 'archer' && !(E.G.quickT > 0) && sn >= (S.od > 1 ? 5 : 9) && nd > 60) wantDash = 1
                }
            }
        }
        if (HN.dbg) AI.dbg = { best, bs: Math.round(bs), tMin, touchN, nd: Math.round(nd), n: NE.length, tg: TG.length }
        { const C4 = E.G.c4; if (C4 && C4.frT <= 0 && C4.fr > 80 && dashOk && p.moving !== false) wantDash = 1 } // 第四章：寒氣快滿，順著移動方向翻滾抖落冰霜
        return finish(p, wantDash, dt)
    }
    function finish(p, wantDash, dt) {
        // 卡住偵測：想走但 0.6 秒內幾乎沒有移動（被樹或石頭擋住）→ 換邊繞
        AI.sT += dt; AI.ix += AI.mx * dt; AI.iy += AI.my * dt // ix／iy：這段時間「想走」的方向累積（一直想往同一邊走卻沒動＝被擋住；自己繞圈不算）
        if (AI.sT >= 0.6) { const mv = Math.hypot(p.x - AI.sx, p.y - AI.sy), want = Math.hypot(AI.ix, AI.iy) * E.G.st.speed; if (want > E.G.st.speed * 0.4 && mv < want * 0.3 && p.dashT <= 0) { AI.stuck = 1.2; AI.side = -AI.side } AI.sx = p.x; AI.sy = p.y; AI.sT = 0; AI.ix = AI.iy = 0 }
        if (AI.stuck > 0) AI.stuck -= dt
        if (wantDash && (AI.mx || AI.my)) { p.fa = Math.atan2(AI.my, AI.mx); dash() }
    }
    // 選卡：先看品質（規則：最高品質優先），同品質再估哪一張讓整體輸出提高最多（集中投資主力技能）
    function pickCard(cs) {
        const W = E.G.weapons || {}, gwOf = (k) => (E.G.gw && E.G.gw[k]) || {}
        const sgX = (k) => { const S = SG[k], L = S && S.l.find((x) => x[0] === 'd'); return L ? L[2][0] / 15 : 0.5 }
        let tot = 0; const share = {}; for (const k in W) { share[k] = sgX(k) * (1 + (gwOf(k).d || 0) / 100) * Math.max(1, W[k]); tot += share[k] }
        const gain = (c) => {
            const S = SG[c.k]; if (!S) return 0
            const L = typeof c.li === 'number' ? S.l[c.li] : null, key = L ? L[0] : c.li, cur = gwOf(c.k)[key] || 0, v = c.v || 0
            if (!c.lv) return 0.6 * (sgX(c.k) / ((tot || 1) / Math.max(1, Object.keys(W).length) + sgX(c.k)) * 0.8)
            const sh = share[c.k] / (tot || 1)
            const g = key === 'sig' ? 0.5 : key === 'gx' ? 0.7 : cur >= (L ? L[3] : 1) ? 0.01 : key === 'd' ? v / (100 + cur) : key === 'c' ? v / Math.max(10, 100 - cur) : key === 'n' ? (L[4] === 'x' ? 0.5 : v / (2 + cur)) : key === 'e' ? 0.5 * v / (100 + cur) : key === 'a' ? 0.4 * v / 100 : key === 'j' ? 0.08 * v : 0.06
            return g * sh
        }
        let b = 0, bv = -1
        cs.forEach((c, i) => { const v = (c.q | 0) * 100 + Math.min(99, gain(c) * 100); if (v > bv) { bv = v; b = i } })
        return b
    }
    // 戰地寶箱的祝福：受重傷時先補血；否則拿稀有度最高的（同級拿第一張）
    function pickBuff(cs) {
        const p = E.G.p, hi = cs.findIndex((c) => c.kind === 'heal'); if (hi >= 0 && p.hp < p.maxHp * 0.4) return hi
        let b = 0, bv = -1; cs.forEach((c, i) => { const v = c.kind === 'b' && BUFFS[c.k] ? (BUFFS[c.k].r | 0) + 1 : 0; if (v > bv) { bv = v; b = i } }); return b
    }

    // ───────────────────────── 二、流程 ─────────────────────────
    const $q = (s) => document.querySelector(s)
    const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch])
    const mmss = (s) => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') }
    const HN = {
        on: false, ai: false, after: false, view: null, vAt: 0, busy: false, pre: null,
        t0: 0, runs: 0, wins: 0, secs: 0, run: null, runSecs: 0, free: true, acc: 0, lu: 0, next: 0, why: '', end: null, lock: null, dbg: false, daily: 0, init: false, gold: 0, deaths: 0, lost: 0, down: false, runAt: 0
    }
    const cfgOf = window.OL_HUNT_CFG
    let LP = null // 低耗能模式與背景續打（src/huntlp.js；沒載到＝切到背景會暫停，同以前）
    const cfg = () => { const c = cfgOf(E.save.set && E.save.set.hunt); if (!c.st) c.st = (CLS[bcOf(myRunCls())] || CLS.knight).def; return c } // 沒選過策略：照職業的建議
    const cfgPut = (k, v) => { const c = cfgOf(E.save.set && E.save.set.hunt); c[k] = v; setPut('hunt', cfgOf(c)); persist() } // persist：存檔並排程上傳（只在城鎮的狩獵視窗改；go() 開場前會先把它送出）。沒存檔的話，開帶魂魄場次時伺服器回來的存檔會蓋掉這個設定 → 第 2 場起不再招魂
    const WHY = {
        dead: '角色倒下了', manual: '你已接手操作', user: '已依你的指示停止', bag: '背包已滿', pot: '治癒藥水用完了', runs: '已完成設定的場數', time: '已達到設定的時間',
        seat: '您的帳號已於其他裝置登入', quota: '今日免費時間已用完', card: '冒險者月卡已到期，今日免費時間也已用完', hunt_off: '自動狩獵目前沒有開放', ops: '自動狩獵暫停中（營運維護）', restart: '伺服器即將維護', rslock: '伺服器即將維護', banned: '帳號無法出征',
        locked: '這個難度還沒解鎖', dungeon: '這個副本目前不能出征', hunt_dg: '這個副本不能自動狩獵', hunt_clear: '要先手動通關這個副本與難度一次', busy: '出征太頻繁，請稍後再開始', net: '連線中斷，無法確認下一場', settle: '這一場還沒完成結算', quit: '你已撤退', cls: '職業資料異常'
    }
    const left = () => { const v = HN.view; if (!v) return 0; return Math.max(0, v.left_s - (HN.on && HN.run && HN.free ? Math.floor(HN.runSecs) : 0)) }
    const unlAll = () => !!(HN.view && HN.view.unl) // 這一站所有人不限時（P0-09）：不顯示額度、剩餘時間與月卡
    const unl = () => !!(HN.view && (HN.view.unl || (HN.view.card && HN.view.card.on)))
    const avail = () => !!(HN.view && HN.view.on)
    async function sync(force) {
        if (!OLA || !ACCT.user || !ACCT.ready) return null
        if (!force && HN.view && performance.now() - HN.vAt < 60000) return HN.view
        try { const r = await OLA.rpc('hunt_state', {}); if (r && typeof r === 'object' && 'on' in r) setView(r) } catch (e) { if (!HN.view) HN.view = null }
        return HN.view
    }
    function setView(v) { if (!v) return; HN.view = v; HN.vAt = performance.now(); if (winOpen()) renderWin(); hud(); if (expOpen() && !$q('#expBody [data-hunt]') && v.on) renderExp() }
    // 進城時：確認狀態、領月卡的每日鑽石（一天一次，伺服器決定；失敗不重試到下次進城）
    async function townSync() {
        const v = await sync(false); if (!v || !v.on) return
        if (v.card && v.card.on && v.daily && !v.daily.got && Date.now() - HN.daily > 30000) {
            HN.daily = Date.now()
            try {
                for (let i = 0; i < 25 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy && (!i || !ACCT.fails)) cloudPush(); else if (!ACCT.busy) break; await fgWait(200) }
                if (ACCT.dirty) return
                const r = await OLA.rpc('mcard_daily', { p_rev: ACCT.rev })
                if (r && r.ok) { ACCT.rev = r.rev; ACCT.dirty = false; useSave(E.saveKey, r.data); putMeta(); setView(r.hunt); acctNote(`冒險者月卡：今天的 ${r.n} 鑽石已送達`, 5000); if (refreshMenu) refreshMenu() }
                else if (r && r.hunt) setView(r.hunt)
            } catch (e) { console.warn('mcard_daily', e) }
        }
    }
    // 使用月卡（背包裡點「使用」）
    async function useCard(k) {
        k = k === 'mcard7' ? 'mcard7' : 'mcard'
        if (HN.busy) return
        if (!OLA || !ACCT.ready) return acctNote('目前連不上伺服器，請稍後再試', 4000)
        HN.busy = true
        try {
            for (let i = 0; i < 25 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy && (!i || !ACCT.fails)) cloudPush(); else if (!ACCT.busy) break; await fgWait(200) }
            const r = ACCT.dirty ? { ok: false, reason: 'stale' } : await OLA.rpc('mcard_use', k === 'mcard' ? { p_rev: ACCT.rev } : { p_rev: ACCT.rev, p_k: k })
            if (r && r.ok) {
                ACCT.rev = r.rev; ACCT.dirty = false; useSave(E.saveKey, r.data); putMeta(); setView(r.hunt)
                const u = new Date(r.hunt.card.until); acctNote(`冒險者月卡已生效：自動狩獵不限時，到期時間 ${dstr(u)}`, 7000); tone(784, 0.14, 'triangle', 0.09); tone(1047, 0.3, 'triangle', 0.09, 0, 0.12)
                if (refreshMenu) refreshMenu(); townSync()
            } else acctNote({ off: '冒險者月卡目前還不能使用', ops: '這個功能暫停中（營運維護）', noitem: '背包裡沒有冒險者月卡', stale: '資料同步中，請再試一次', restart: '伺服器即將維護，請稍後再使用', banned: '帳號無法使用' }[r && r.reason] || '使用失敗，請稍後再試', 5000)
        } catch (e) { console.warn('mcard_use', e); acctNote('目前連不上伺服器，月卡沒有被使用', 5000) }
        HN.busy = false
        if (renderBag) try { renderBag() } catch (_) { }
    }
    const dstr = (d) => `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    const potsBag = () => POT.list.reduce((a, k) => a + bagCount(k), 0)
    // 出征前的檢查（不能出征的原因；空字串＝可以）
    const curDf = (i, D) => { let f = dfOf(D, E.save.dfSel | 0); while (f > 0 && !dfUnlocked(i, f)) f--; return f } // 實際會出征的難度（和 go() 相同的算法）
    function preWhy(first) {
        const c = cfg(), i = E.save.dgSel | 0, D = DUNGEONS[i]
        if (!D || !dgCan(i) || isTestDg(D)) return 'dungeon'
        if (!E.cleared(D.id, curDf(i, D))) return 'hunt_clear' // 只有通關過的副本・難度才能自動狩獵（伺服器開場時也會檢查）
        if (rsLocked()) return 'restart'
        if (bagFree() <= 0) return 'bag'
        if (c.pot && potsBag() <= 0) return 'pot'
        if (!first) { if (c.runs && HN.runs >= c.runs) return 'runs'; if (c.min && (Date.now() - HN.t0) / 60000 >= c.min) return 'time' }
        return ''
    }
    async function start() {
        if (HN.on || HN.busy || E.state !== 'town') return
        const w = preWhy(true); if (w) { tone(180, 0.15, 'square', 0.05); return acctNote('現在不能開始自動狩獵：' + WHY[w], 5000) }
        Object.assign(HN, { on: true, ai: true, after: false, t0: Date.now(), runs: 0, wins: 0, secs: 0, run: null, runSecs: 0, why: '', opsEnd: false, end: null, next: 0, warned: false, out: false, pend: false, autoPause: false, nfOut: false, gold: 0, deaths: 0, lost: 0, frz: null, frzN: 0, hz: null, hzO: 0, down: false, runAt: 0 }) // gold 已結算帶回的金幣、deaths 倒下次數、lost 系統凍結網頁而沒有狩獵的秒數、frz 最近一次凍結、frzN 次數、hz 這一場的凍結統計（隨結算送出，hzPack）、hzO 場與場之間凍結的秒數、runAt 這一場開始的時刻（低耗能畫面與背景補算用）
        closeWin(); if (expOpen()) closeExp(); wake(true); hud()
        if (typeof chatLine === 'function') chatLine('sys', '', '🤖 自動狩獵開始', null, 'combat') // 只進「戰鬥」分頁（2026-12-25：戰場狩獵的訊息不進「全部」「系統」）
        go()
    }
    // 開一場：先把副本素材載好，再向伺服器開場（額度不夠、沒開放、維護中都在這裡被擋下），成功才進戰場
    async function go() {
        if (!HN.on || HN.busy) return
        const w = preWhy(!HN.runs); if (w) return stop(w)
        HN.busy = true; HN.next = 0; hud()
        const dgi = E.save.dgSel | 0, D = DUNGEONS[dgi]; let dfi = dfOf(D, E.save.dfSel | 0); while (dfi > 0 && !dfUnlocked(dgi, dfi)) dfi--
        const cls = myRunCls(), hg = heroG(sprOf(cls, mySkin())), xg = ADV_KIT[cls] ? ADV_KIT[cls].fx : null
        let r = null, why = '', tf = ''
        try {
            const ok = await Promise.all([D.set ? loadSet(D.set) : true, hg ? need(xg ? [hg, xg] : [hg]) : true])
            if (!ok[0] || !ok[1]) why = 'net'
            else {
                // 存檔還在送出、或帳號正在重新同步（例如另一個動作剛改過伺服器存檔）：等它完成。沒就緒就開場會變成沒有伺服器場次的一場
                for (let i = 0; i < 60 && (ACCT.dirty || ACCT.busy || ACCT.syncing || !ACCT.ready); i++) { if (ACCT.ready && !ACCT.busy && !ACCT.syncing && ACCT.dirty) cloudPush(); await fgWait(200) }
                await claimGate()
                if (!ACCT.ready || ACCT.syncing) why = 'net'; else {
                // 魂魄入體（選項，預設關）：用玩家在討伐委託選好的魂魄，照原本的規則每場消耗 1 張招魂幡；招魂幡用完、魂魄不能用就照常出征（不會自動購買）
                const nf = cfg().nf && TF ? TF.want(D) : ''
                if (cfg().nf && TF && !nf && !HN.nfOut && HN.runs) { HN.nfOut = true; acctNote('招魂幡用完了：之後的場次不帶魂魄出征', 6000) }
                const args = { p_dungeon: D.id, p_diff: dfi, p_cls: cls }
                if (nf) {
                    const id = D.id + '|' + dfi + '|' + nf, old = HN.tfKey && HN.tfKey.id === id && Date.now() - HN.tfKey.at < 120000 ? HN.tfKey.key : '' // 上一次沒收到回應：沿用同一個識別碼，伺服器只會開一場、只扣一張
                    HN.tfKey = { id, key: old || TF.key(), at: Date.now() }
                    for (let a = 0; a < 3; a++) {
                        r = await OLA.rpc('hunt_run_start', Object.assign({ p_form: nf, p_rev: ACCT.rev, p_key: HN.tfKey.key }, args))
                        if (!r || r.reason !== 'stale') break
                        ACCT.dirty = true; for (let i = 0; i < 25 && (ACCT.dirty || ACCT.busy); i++) { if (!ACCT.busy && (!i || !ACCT.fails)) cloudPush(); else if (!ACCT.busy) break; await fgWait(200) } // 雲端比手上新：先同步再試（和手動帶魂魄出征相同）
                    }
                    if (r && r.ok) { HN.tfKey = null; TF.done(r); tf = nf }
                    else if (r && ['off', 'bad', 'tflock', 'noscroll', 'stale'].includes(r.reason)) { HN.tfKey = null; r = null; if (!HN.nfOut) { HN.nfOut = true; acctNote('這一場沒有帶魂魄出征（魂魄或招魂幡目前不能使用），也沒有消耗招魂幡', 6000) } } // 魂魄這一步被拒絕：伺服器沒有開場、沒有扣招魂幡，改成不帶魂魄出征
                }
                if (!r) r = await OLA.rpc('hunt_run_start', args)
                }
                if (r && r.hunt) setView(r.hunt)
                if (!r || !r.ok) why = (r && r.reason) || 'net'
            }
        } catch (e) { console.warn('hunt_run_start', e); why = 'net' }
        HN.busy = false
        if (!HN.on) { return } // 等待期間玩家按了停止：開好的場次沒有進場，下次開場時伺服器會結清（不會佔用時間：沒有 AI 秒數可回報的場次只算到被取代為止）
        if (why === 'quota' && HN.view && HN.view.card && HN.view.card.until && !HN.view.card.on && HN.runs) why = 'card'
        if (why) return stop(why)
        if (E.state !== 'town' || townBusy()) { return stop('manual') }
        if (!ACCT.ready || ACCT.syncing || ACCT.banned) return stop('net') // 開場回來的這一刻帳號不在就緒狀態：不進場（開好的場次下次開場時伺服器會結清）
        HN.pre = { run: r.run, sk: r.sk, dg: D.id, df: dfi, tf, at: Date.now() }
        HN.run = r.run; HN.runSecs = 0; HN.free = !unl(); HN.lu = 0; HN.ai = true; HN.down = false; aiReset(cfg().st); HN.runAt = performance.now(); HN.hz = { n: 0, g: 0, c: 0, m: 0, w: 0, o: Math.round(HN.hzO) }; HN.hzO = 0
        startGame(dgi, dfi)
        if (E.state !== 'play' || !battle()) { HN.pre = null; return stop('net') }
        hud()
    }
    // game.js 的 runBegin 呼叫：這一場已經由 hunt_run_start 開好了
    function takePre(R) {
        const p = HN.pre; HN.pre = null
        if (!p || !HN.on || !R.srv || p.dg !== R.dg || p.df !== R.df || Date.now() - p.at > 60000) return false
        R.id = p.run; R.sk = typeof p.sk === 'string' && /^[0-9a-f]{64}$/.test(p.sk) ? p.sk : ''; R.hunt = 1; if (p.tf) R.tf = p.tf
        return true
    }
    // 凍結統計（營運觀察，T-K04）：跟著既有的 run_settle 送出（p_sg.hz），不多送請求，伺服器不拿它計算任何東西。
    //   n 次數、g 暫停秒數、c 補打秒數、m 最長一次、w 其中單調時鐘沒有走的秒數、o 上一場到這一場之間暫停的秒數、d 裝置類型（只有分類，不含完整 User-Agent）
    const hzPack = (R) => { const z = HN.hz; if (!z || !R || R.hunt !== 1 || R.id !== HN.run) return null; const o = { d: E.dev }; for (const k in z) o[k] = Math.round(z[k]); return o }
    const battle = () => !!E.G && !E.G.raid && !E.G.demo && !E.G.ghost && !!E.G.run && E.G.run.hunt === 1 && E.G.run.id === HN.run
    const driving = () => HN.on && HN.ai && E.state === 'play' && battle() && !E.G.p.dead && !E.G.over
    // game.js 的 readMove 呼叫：玩家一動搖桿或方向鍵就接手（AI 立刻放手，不再干擾）
    function move(manual) {
        if (!driving()) return null
        if (manual) { takeover(); return null }
        return [AI.mx, AI.my, AI.mx || AI.my ? 1 : 0]
    }
    function tick(dt) { // game.js 的 update 每一幀呼叫（updatePlayer 之前）
        if (!HN.on || !battle()) return
        { const x = !!E.G.p.dead; if (x && !HN.down) HN.deaths++; HN.down = x }
        if (HN.ai && !E.G.over && !E.G.p.dead) { HN.runSecs += dt; if (E.state === 'play') steer(dt) }
        if ((HN.acc += dt) >= 0.5) { HN.acc = 0; hud() }
    }
    function takeover() { if (!HN.on || !HN.ai) return; HN.ai = false; AI.mx = AI.my = 0; E.chat('take'); banner('已接手操作'); tone(660, 0.08, 'triangle', 0.06); hud() }
    function resume() { if (!HN.on || HN.ai || !battle() || E.G.over) return; HN.ai = true; aiReset(cfg().st); E.chat('resume'); banner('自動狩獵繼續'); tone(880, 0.08, 'triangle', 0.06); hud() }
    function opsStop() { HN.opsEnd = true } // game.js：自動狩獵（或這個副本）被緊急停止，這一場正在安全結束 → 結算後停下來，不再開下一場
    function stop(why, quiet) {
        if (!HN.on) return
        const secs = Math.floor((Date.now() - HN.t0) / 1000)
        HN.on = false; HN.ai = false; HN.next = 0; HN.pre = null; HN.why = why; wake(false); E.chat('stop')
        HN.end = { why, runs: HN.runs, wins: HN.wins, secs, at: Date.now() }
        hud(); if (!quiet) endShow()
        if (typeof chatLine === 'function') chatLine('sys', '', `🤖 自動狩獵已停止：${WHY[why] || '已停止'}（${HN.end.runs} 場・${mmss(secs)}）`, null, 'combat')
    }
    // 轉盤停下之後：照設定再轉一次，或收下結算（前景的 drive 與背景的 src/huntlp.js 共用）
    function wheelNext() {
        const c = cfg(), k = WH.k // 已經轉了 k 次。規則照原本的：第 2 次金幣或鑽石、第 3 次只能鑽石；設定只決定要不要轉
        if (k < c.sp && canSpin() && !E.G.run.void) {
            const g = spinCost('gold'), d = spinCost('dia'), pay = g && (E.save.gold | 0) >= g ? 'gold' : c.sp >= 3 && d && (E.save.dia | 0) >= d ? 'dia' : ''
            if (pay) return whPay(pay)
        }
        return whClose(false)
    }
    // 流程驅動（每 0.3 秒）：像玩家一樣按掉選卡、寶箱、轉盤、結算、回城與再次出征。只在自動狩獵中、AI 操作時才動手
    function drive() {
        if (!HN.on) return
        if (E.state === 'town') { if (HN.next && !HN.busy) { if (townBusy() || winOpen()) HN.next = Date.now() + 2500; else if (Date.now() >= HN.next) go(); hud() } return }
        if (!battle()) { if (E.state !== 'over') return }
        const now = performance.now()
        if (E.state === 'pause' && HN.ai && HN.autoPause && !document.hidden && $q('#pause') && !$q('#pause').classList.contains('hidden') && !setOpen()) { HN.autoPause = false; togglePause(); return } // 切到背景時自動暫停的：回來就繼續
        if (!HN.ai) return
        if (E.state === 'levelup') { if (!HN.lu) HN.lu = now + 650; else if (now >= HN.lu && now >= E.chooseLock) { HN.lu = 0; choose(pickCard(E.choices)) } return }
        if (E.state === 'chest') { if (!HN.lu) HN.lu = now + 650; else if (now >= HN.lu && now >= E.chooseLock && E.chestIt && E.chestIt.cards) { HN.lu = 0; chestPick(pickBuff(E.choices)) } return }
        HN.lu = 0
        if (E.state === 'wheel' && WH.on) {
            if (WH.paying) return
            if (WH.drawn && !WH.n && !WH.done) return whGo()
            if (WH.done) {
                if (!HN.wt) { HN.wt = now + 1500; return } if (now < HN.wt) return
                HN.wt = 0
                return wheelNext()
            }
            return
        }
        HN.wt = 0
    }
    // 這一場結束（game.js 的結算完成或失敗時呼叫 runDone；倒下、撤退也會經過結算）
    async function runDone(ok, sum) {
        if (!HN.on || !E.G || !E.G.run || E.G.run.id !== HN.run || HN.fin === HN.run) return
        HN.fin = HN.run; HN.pend = true
        const g = E.G, won = !!g.won, dead = !!g.p.dead && !won, quit = !!g.quit, secs = Math.floor(HN.runSecs), manual = !HN.ai
        HN.runs++; if (won) HN.wins++; HN.secs += secs; if (sum) HN.gold += (sum.gold | 0) + (sum.clear | 0) + (sum.first | 0)
        let why = ''
        if (ok) { try { const r = await OLA.rpc('hunt_report', { p_run: HN.run, p_secs: secs }); if (r && r.hunt) setView(r.hunt) } catch (e) { console.warn('hunt_report', e) } }
        HN.run = null; HN.runSecs = 0; HN.pend = false
        if (!HN.on) return
        if (HN.opsEnd) why = 'ops'; else if (dead) why = 'dead'; else if (quit) why = 'quit'; else if (!ok) why = 'settle'; else if (manual) why = 'manual'; else if (HN.after) why = 'user'
        else if (sum && sum.mail && Array.isArray(sum.mail.items) && sum.mail.items.length) why = 'bag'
        else why = preWhy(false)
        if (!why && HN.view && !HN.view.on) why = 'hunt_off'
        if (!why && HN.view && !unl() && HN.view.left_s <= 0) why = HN.view.card && HN.view.card.until ? 'card' : 'quota'
        if (why) { stop(why, true); if (E.state === 'town') endShow(); return } // 停止原因在回城後顯示（結算畫面照常）
        if (E.state === 'town') HN.next = Date.now() + 3500
        else { HN.next = -1; setTimeout(() => { if (HN.on && HN.next === -1 && E.state === 'over') overLeave() }, 3000) } // 繼續狩獵：結算畫面停 3 秒就回城（碰過結算視窗＝玩家想看，就等玩家自己按）
        hud()
    }
    function onTown() { // game.js 的 enterTown 呼叫
        if (HN.on && HN.next === -1) { HN.next = Date.now() + 3500; hud() }
        else if (HN.on && !HN.busy && !HN.next && !HN.pend) stop('manual', false) // 不是正常結算回來的（例如中途離開）
        if (!HN.on && HN.end && !HN.end.shown) endShow()
        if (E.state === 'town') townSync()
    }
    // 螢幕不休眠（手機鎖屏後瀏覽器會停止執行，自動狩獵無法在鎖屏／背景繼續）
    function wake(on) {
        try {
            if (on && navigator.wakeLock && !HN.lock) navigator.wakeLock.request('screen').then((l) => { HN.lock = l; l.addEventListener('release', () => { if (HN.lock === l) HN.lock = null }) }).catch(() => { })
            else if (!on && HN.lock) { HN.lock.release().catch(() => { }); HN.lock = null }
        } catch (_) { }
    }

    // ───────────────────────── 三、介面 ─────────────────────────
    const CSS = `
#hunthud{position:absolute;bottom:calc(66px + env(safe-area-inset-bottom,0px));left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:4px 6px 4px 10px;border:1px solid var(--gold2,#8a6a2a);border-radius:16px;background:#14110dd9;color:#e9dfc6;font-size:13px;white-space:nowrap;pointer-events:auto;z-index:3;box-shadow:0 2px 8px #000a}
#hunthud.man{border-color:#7a7466;color:#b9b09a}
#hunthud .hs{display:flex;align-items:center;gap:6px}
#hunthud .dot{width:8px;height:8px;border-radius:50%;background:#7ee08a;box-shadow:0 0 6px #7ee08a;animation:hnp 1.6s infinite}
#hunthud.man .dot{background:#8a8474;box-shadow:none;animation:none}
#hunthud b{color:#ffe9a8;font-weight:bold}
#hunthud .tm{font-variant-numeric:tabular-nums;color:#cfe6ff}
#hunthud .tm.low{color:#ff8a6a}
#hunthud em{font-style:normal;color:#a99f88}
#hunthud button{font:inherit;font-size:12px;color:#f6e7bd;cursor:pointer;padding:3px 10px;border:1px solid var(--gold2,#8a6a2a);border-radius:12px;background:#2a2219;min-height:26px}
#hunthud button.on{background:#5a2a14;border-color:#ffb070;color:#ffd9a8}
#hunthud button:hover{filter:brightness(1.3)}
@keyframes hnp{50%{opacity:.35}}
#huntbar{position:fixed;left:50%;bottom:calc(150px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:9;display:flex;align-items:center;gap:10px;padding:7px 8px 7px 14px;border:1px solid var(--gold,#d9b45a);border-radius:8px;background:#14110df2;color:#ffe9a8;font-size:14px;white-space:nowrap;box-shadow:0 4px 14px #000c}
#huntbar button{font:inherit;font-size:13px;color:#f6e7bd;cursor:pointer;padding:4px 12px;border:1px solid var(--gold2,#8a6a2a);border-radius:4px;background:#2a2219}
#huntwrap{position:fixed;inset:0;z-index:12;display:flex;align-items:center;justify-content:center;background:#05050c99}
#huntWin{width:380px;max-width:calc(100vw - 8px);max-height:calc(100vh - 8px);display:flex;flex-direction:column;animation:winpop .14s backwards}
#huntBody{overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:8px;font-size:13px;color:#e3d6b4}
#huntBody .hq{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid #d9b45a44;border-radius:6px;background:#0f0c09}
#huntBody .hq .big{font-size:22px;font-weight:bold;color:#ffe9a8;font-variant-numeric:tabular-nums;line-height:1.1}
#huntBody .hq small{display:block;color:#a99f88;font-size:11px;margin-top:2px}
#huntBody .hq .hcard{margin-left:auto;text-align:right;white-space:nowrap;padding-left:8px;font-size:12px;color:#cdbf9c}
#huntBody .hq .hcard b{color:#9be36a}
#huntBody .hq .big.low{color:#ff9a7a}
#huntBody .hq.unl .big{color:#9be36a;font-size:18px}
#huntBody .hl{font-size:12px;color:#a99f88;letter-spacing:1px;margin:2px 0 -3px}
#huntBody .hst{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
#huntBody .hst button,#huntBody .hop button{font:inherit;color:#e3d6b4;cursor:pointer;border:1px solid #6a5a3a;border-radius:5px;background:#1b1610;padding:7px 4px;min-height:44px}
#huntBody .hst button b{font-size:15px;color:#f6e7bd}
#huntBody .htip{font-size:11.5px;color:#a99f88;text-align:center;margin-top:-3px}
#huntBody .hop em.hx{font-style:normal;font-size:11.5px;color:#a99f88}#huntBody .hop em.hx.warn{color:#ff9a7a}
#huntBody .hst button i{font-style:normal;font-size:10px;color:#9be36a;margin-left:4px}
#huntBody button.on{border-color:#ffd98a;background:#3a2a12;box-shadow:inset 0 0 0 1px #ffd98a66}
#huntBody .hop{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
#huntBody .hop>span{flex:0 0 86px;color:#cdbf9c}
#huntBody .hop button{padding:4px 9px;min-height:32px;font-size:12.5px}
#huntBody .hnote{font-size:11.5px;color:#a99f88;line-height:1.5}
#huntBody .hgo{display:flex;flex-direction:column;gap:4px;position:sticky;bottom:0;background:#1d1812;padding-top:4px}
#huntBody .hgo .btn{min-width:0;width:100%}
#huntBody .hwarn{color:#ff9a7a;font-size:12px;text-align:center}
.xgo .xgr{display:flex;gap:6px}.xgo .xgr .btn.big{flex:1 1 0}
.xgo .btn.hbtn{flex:0 0 auto;min-width:0;padding:5px 10px;font-size:13px;letter-spacing:0;line-height:1.2;background:linear-gradient(#27405a,#0f1c2a);display:flex;flex-direction:column;align-items:center;justify-content:center}
.xgo .btn.hbtn small{font-size:10.5px;color:#bcd7f0;font-variant-numeric:tabular-nums}
@media (max-height:520px){#hunthud{bottom:calc(5px + env(safe-area-inset-bottom,0px));left:calc(57% + 44px);font-size:12px}#hunthud em.x{display:none}}
@media (max-width:520px){#hunthud{bottom:auto;top:calc(146px + env(safe-area-inset-top,0px));gap:5px;padding-left:8px}#hunthud em.x{display:none}}
@media (max-width:400px){#hunthud{gap:4px;padding:4px 4px 4px 7px;font-size:12px}#hunthud button{padding:3px 8px}#hunthud .hs{gap:4px}}
`
    function mount() {
        if (HN.init) return; HN.init = true
        const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st)
        const h = document.createElement('div'); h.id = 'hunthud'; h.className = 'hidden'; $q('#hud').appendChild(h)
        h.addEventListener('pointerdown', (e) => e.stopPropagation())
        h.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.a === 'lp') LP && LP.enter('user'); else if (b.dataset.a === 'take') takeover(); else if (b.dataset.a === 'res') resume(); else if (b.dataset.a === 'after') { HN.after = !HN.after; tone(HN.after ? 520 : 700, 0.06, 'triangle', 0.05); hud() } })
        const bar = document.createElement('div'); bar.id = 'huntbar'; bar.className = 'hidden'; document.body.appendChild(bar)
        bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.a === 'lp') LP && LP.enter('user'); else if (b.dataset.a === 'stop') stop('user', true), endHide(); else if (b.dataset.a === 'ok') endHide() })
        const w = document.createElement('div'); w.id = 'huntwrap'; w.className = 'hidden'
        w.innerHTML = '<div id="huntWin" class="win"><div class="wtitle"><span>自動狩獵</span><button class="wx" data-a="x" title="關閉">✕</button></div><div id="huntBody"></div></div>'
        document.body.appendChild(w)
        w.addEventListener('click', (e) => {
            if (e.target === w) return closeWin()
            const b = e.target.closest('button'); if (!b) return
            const a = b.dataset.a, v = b.dataset.v
            if (a === 'x') return closeWin()
            if (a === 'go') return start()
            tone(760, 0.05, 'sine', 0.04)
            if (a === 'st') cfgPut('st', v); else if (a === 'sp') cfgPut('sp', +v); else if (a === 'pot') cfgPut('pot', !cfg().pot); else if (a === 'runs') cfgPut('runs', +v); else if (a === 'min') cfgPut('min', +v); else if (a === 'nf') cfgPut('nf', !cfg().nf)
            renderWin()
        })
        setInterval(drive, 300)
        setInterval(() => { if (winOpen()) renderQuota() }, 1000)
        document.addEventListener('visibilitychange', () => { if (document.hidden) { if (HN.on && HN.ai && (E.state === 'play' || E.state === 'pause') && battle() && !(LP && E.state === 'play')) HN.autoPause = true } else if (HN.on) wake(true) })
    }
    const winOpen = () => { const w = $q('#huntwrap'); return !!w && !w.classList.contains('hidden') }
    function openWin() { mount(); if (E.state !== 'town') return; $q('#huntwrap').classList.remove('hidden'); renderWin(); sync(true) }
    function closeWin() { const w = $q('#huntwrap'); if (w) w.classList.add('hidden') }
    // 額度區塊：一般玩家顯示今日剩餘時間與重置時間；月卡玩家顯示不限時、剩餘天數與到期時間、今日鑽石
    function quotaHtml() {
        const v = HN.view; if (!v) return '<div class="hq"><div><div class="big">--:--</div><small>正在向伺服器確認…</small></div></div>'
        if (v.unl) return '<div class="hq unl"><div><div class="big">自動狩獵：不限時</div><small>想狩獵多久都可以，沒有每日時間限制</small></div></div>'
        const c = v.card || {}, rs = new Date(v.reset), rt = `${String(rs.getHours()).padStart(2, '0')}:${String(rs.getMinutes()).padStart(2, '0')}`
        if (c.on) {
            const days = Math.max(1, Math.ceil((c.until - Date.now()) / 86400000))
            return `<div class="hq unl"><div><div class="big">自動狩獵：不限時</div><small>冒險者月卡・剩餘 ${days} 天（${dstr(new Date(c.until))} 到期）</small></div><div class="hcard">今日鑽石<br><b>${v.daily && v.daily.got ? '已領取 ✔' : '登入後發放'}</b></div></div>`
        }
        const l = left()
        return `<div class="hq"><div><div class="big${l <= 300 ? ' low' : ''}">${mmss(l)} <span style="font-size:13px;color:#a99f88">/ ${mmss(v.free_s)}</span></div><small>今日剩餘・每天 ${rt} 重置${l <= 0 ? '（今天的免費時間已用完）' : ''}</small></div>`
            + `<div class="hcard">${bagCount('mcard') + bagCount('mcard7') > 0 ? '背包有冒險者月卡<br><b>使用後不限時</b>' : c.until ? '月卡已到期' : ''}</div></div>`
    }
    function renderQuota() { const el = $q('#huntBody .hqw'); if (el) el.innerHTML = quotaHtml() }
    function renderWin() {
        const el = $q('#huntBody'); if (!el) return
        const c = cfg(), bc = bcOf(myRunCls()), def = (CLS[bc] || CLS.knight).def, v = HN.view
        const i = E.save.dgSel | 0, D = DUNGEONS[i], F = D ? diffsOf(D)[dfOf(D, E.save.dfSel | 0)] : null
        const on = (x) => (x ? ' class="on"' : '')
        let h = `<div class="hqw">${quotaHtml()}</div>`
        h += '<div class="hst">' + Object.keys(STR).map((k) => `<button data-a="st" data-v="${k}"${on(c.st === k)}><b>${STR[k].name}</b>${k === def ? '<i>建議</i>' : ''}</button>`).join('') + `</div><div class="htip">${STR[c.st].tip}</div>`
        // 這個副本・難度的轉盤價格（和 game.js 的 spinCost 同一份設定；這裡還沒有進場，所以自己查表）
        const L = E.LCFG, lc = D && L.dg[D.id], dj = D ? dfOf(D, E.save.dfSel | 0) : 0, dOn = E.diaOn()
        const g2 = lc && lc.spin && (L.respin | 0) > 0 ? E.LOOT.at(lc.spin, dj) | 0 : 0, d3 = dOn && lc && lc.spind && lc.spind[1] ? E.LOOT.at(lc.spind[1], dj) | 0 : 0
        const mx = 1 + (dOn ? Math.max(L.dia.n | 0, L.respin | 0) : L.respin | 0)
        h += '<div class="hop"><span>討伐寶箱</span>'
            + `<button data-a="sp" data-v="1"${on(c.sp === 1 || mx < 2)}>1 轉</button>`
            + (mx >= 2 && g2 ? `<button data-a="sp" data-v="2"${on(c.sp === 2 || (c.sp === 3 && mx < 3))}>2 轉 ◉${g2.toLocaleString()}</button>` : '')
            + (mx >= 3 && d3 ? `<button data-a="sp" data-v="3"${on(c.sp === 3)}>3 轉 ${DIA_IMG}${d3}</button>` : '') + '</div>'
        // 魂魄入體：只在招魂系統開放時顯示；用的是討伐委託裡選好的魂魄，每場 1 張招魂幡（和手動出征相同），用完就不帶、不會自動購買
        if (TF && TF.on()) { const k = TF.pick(), n = TF.sc(); h += `<div class="hop"><span>魂魄入體</span><button data-a="nf"${on(c.nf)}>${c.nf ? '使用 ✔' : '不使用'}</button><em class="hx${c.nf && (!k || n <= 0) ? ' warn' : ''}">${!k ? '還沒選魂魄' : esc(TF.name(k)) + '・招魂幡 ' + n}</em></div>` }
        h += '<div class="hl">自動停止</div>'
            + `<div class="hop"><span>藥水用完</span><button data-a="pot"${on(c.pot)}>${c.pot ? '停止 ✔' : '不停止'}</button></div>`
            + '<div class="hop"><span>場數上限</span>' + [0, 5, 10, 30].map((n) => `<button data-a="runs" data-v="${n}"${on(c.runs === n)}>${n || '不限'}</button>`).join('') + '</div>'
            + '<div class="hop"><span>時間上限</span>' + [0, 30, 60, 120].map((n) => `<button data-a="min" data-v="${n}"${on(c.min === n)}>${n ? n + ' 分' : '不限'}</button>`).join('') + '</div>'
        h += `<div class="hnote">倒下、背包滿${unlAll() ? '' : '、時間用完'}時，打完這一場就停。狩獵時手機請保持螢幕開著，電腦請避免睡眠；網頁被系統暫停時，回來最多補打 10 分鐘${unlAll() ? '' : '，沒打到的不扣免費時間'}。</div>`
        const w = !v ? '' : !v.on ? WHY.hunt_off : !unl() && left() <= 0 ? WHY.quota : preWhy(true) ? WHY[preWhy(true)] : ''
        h += `<div class="hgo">${w ? `<div class="hwarn">${esc(w)}</div>` : ''}<button class="btn big" data-a="go"${!v || w ? ' disabled' : ''}>開始自動狩獵${D && F ? `<small style="display:block;font-size:12px;letter-spacing:0;color:#e9c9a0">${esc(D.name)}${diffsOf(D).length > 1 ? '・' + esc(F.name) : ''}</small>` : ''}</button></div>`
        el.innerHTML = h
    }
    // 戰鬥中的狀態列（HUD 上方中央）：狀態・策略・今日剩餘（月卡顯示不限時，不逐秒倒數月卡）・本次時間・場數・接手／停止
    const LPB = '<button data-a="lp" title="停下畫面與聲音，只顯示狩獵狀態；狩獵照常進行">低耗能</button>'
    function hud() {
        if (LP && LP.on()) return // 低耗能畫面開著：狀態列不更新，返回時會重畫一次
        const el = $q('#hunthud'); if (!el) return
        const inB = HN.on && !!E.G && battle() && (E.state === 'play' || E.state === 'levelup' || E.state === 'chest' || E.state === 'pause' || E.state === 'wheel')
        el.classList.toggle('hidden', !inB)
        if (inB) {
            const l = left(), u = unl(), ses = Math.floor((Date.now() - HN.t0) / 1000)
            if (!u && HN.ai && l <= 300 && l > 0 && !HN.warned) { HN.warned = true; banner('自動狩獵：今日剩餘不到 5 分鐘') }
            if (!u && HN.ai && l <= 0 && !HN.out) { HN.out = true; banner('今日免費時間已用完：打完這一場後停止') }
            el.classList.toggle('man', !HN.ai)
            el.innerHTML = `<span class="hs"><i class="dot"></i><b>${HN.ai ? '自動狩獵中' : '手動操作中'}</b>${HN.ai ? `<em class="x">${STR[AI.k].name}</em>` : ''}</span>`
                + (unlAll() ? '' : `<span class="tm${!u && l <= 300 ? ' low' : ''}">${u ? '不限時' : '剩餘 ' + mmss(l)}</span>`) + `<em class="x">本次 ${mmss(ses)}・第 ${HN.runs + 1} 場</em>`
                + (HN.ai ? `<button data-a="take" title="立刻改成自己操作（也可以直接動搖桿或方向鍵）">接手</button><button data-a="after"${HN.after ? ' class="on"' : ''} title="打完並結算這一場之後不再出征">${HN.after ? '本場後停止 ✔' : '本場後停止'}</button>${LPB}` : '<button data-a="res">繼續自動</button>')
        }
        // 城鎮裡：下一場倒數
        const bar = $q('#huntbar'); if (!bar) return
        if (HN.on && E.state === 'town') { const s = HN.busy ? 0 : Math.max(0, Math.ceil((HN.next - Date.now()) / 1000)); bar.classList.remove('hidden'); bar.innerHTML = `<span>自動狩獵・第 ${HN.runs + 1} 場${HN.busy ? '準備中…' : HN.next > 0 ? `　${s} 秒後出征` : ''}</span>${LPB}<button data-a="stop">停止</button>` }
        else if (!(HN.end && HN.end.shown === 1)) bar.classList.add('hidden')
    }
    function endShow() {
        const e = HN.end, bar = $q('#huntbar'); if (!e || !bar || E.state !== 'town') return
        e.shown = 1; bar.classList.remove('hidden')
        bar.innerHTML = `<span>自動狩獵已停止｜${esc(WHY[e.why] || '已停止')}　<small style="color:#a99f88">${e.runs} 場・${mmss(e.secs)}</small></span><button data-a="ok">知道了</button>`
        if (e.why !== 'user' && e.why !== 'manual') { tone(440, 0.18, 'triangle', 0.07); tone(330, 0.3, 'triangle', 0.07, 0, 0.16) }
    }
    function endHide() { if (HN.end) HN.end.shown = 2; const bar = $q('#huntbar'); if (bar) bar.classList.add('hidden') }
    // 討伐委託視窗的入口（renderExp 呼叫）：回傳要放在「出征」旁邊的按鈕
    function expBtn(can) {
        if (!avail() || !can) return ''
        const t = unl() ? '不限時' : '今日 ' + mmss(left())
        return `<button class="btn hbtn" data-hunt="1" title="自動狩獵：由 AI 代為戰鬥並自動再次出征">自動狩獵<small>${t}</small></button>`
    }
    return {
        cfgOf, STR, CLS, HN, AI, steer, pickCard, pickBuff, mount, init() { mount() },
        WHY, battle, hzPack, go, wheelNext, hud, endShow, setLp: (x) => { LP = x }, move, tick, takePre, runDone, onTown, expBtn, openWin, closeWin, winOpen, useCard, sync, townSync, start, stop, opsStop, takeover, resume,
        on: () => HN.on, driving, pub: () => (HN.on && (HN.ai || E.state === 'town' || E.state === 'over') ? 1 : 0), // pub：大廳封包用（別人看到「自動狩獵中」）
        // 開發測試：讓 AI 操作目前這一場（不經過伺服器的額度，場次照一般出征；tools/sim-hunt-page.js 用）
        _drive(k) { aiReset(k || 'bal'); return { steer, AI } }
    }
}
