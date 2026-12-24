// 戰鬥／藥水經濟模擬（開發工具，不會被遊戲載入）。
// 在本機測試環境（node server.mjs ＋ tools/pg-mock.mjs，src/config.js 暫時指向本機後台）登入後，於瀏覽器主控台執行：
//   await import('/tools/sim-battle-page.js'); const rows = await simMatrix(); console.table(rows)
// 做法：用遊戲自己的 window.__game（start／update／choose／chestPick）加速跑完整場副本，由簡單的機器人操作走位；
//   藥水設成無限（只算「需要喝多少」），統計受傷量、藥水消耗、帶回金幣與通關率。
// 機器人不是真人：走位比熟練玩家差、不會刻意繞圈集怪，結果只能當「相對比較與數量級」的參考，
//   正式判斷仍要看 GM 面板「經濟」頁的實際玩家數據（pot_use／pot_gold／gold_in:pickup）。
(() => {
    const g = window.__game
    // 讓出執行緒／等待：用 MessageChannel，不用 setTimeout（分頁在背景時 setTimeout 會被瀏覽器節流到每秒甚至每分鐘一次）
    const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
    const sleep = async (ms) => { const t = Date.now() + ms; while (Date.now() < t) await tick() }
    // 裝備組合：tools/power-calc.mjs 用 src/loot.js 實際裝備算出的套裝能力（騎士；法師的數字相近）。atk 是固定攻擊力（v70 起）
    const GEAR = {
        none: {},                                                                                         // 新手：沒有裝備
        wood: { atk: 4 }, // 新帳號：只有任務送的木製武器（木劍／木杖／木弓／木刀）
        white: { atk: 5, hp: 40, def: 2.5, spd: 2, regen: 0.05 },                                         // 一身白裝 +0
        green4: { atk: 15, hp: 80, def: 6, spd: 5, regen: 0.1, crit: 3, magnet: 10 },                    // 綠裝 +4（適度強化，v1.11.0 平衡校準用的估計值）
        blue5: { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }, // 藍裝 +5
        purple7: { atk: 54, boss: 20, hp: 171, def: 15.6, regen: 0.25, spd: 11, dash: 10, fury: 27, crit: 3, dmg: 14, cdr: 4, magnet: 20 }, // 紫裝 +7
        red10: { atk: 104, area: 10, hp: 241, def: 20.4, regen: 0.3, spd: 11, dash: 10, crit: 3, dmg: 14, fury: 12, cdr: 4, boss: 8, magnet: 20 } // 紅裝 +10
    }
    // 操作水準：see 注意多遠內的敵人、plan 幾秒重新判斷一次方向、noise 方向誤差（弧度）、dash 會不會翻滾、shot 會不會閃投射物
    const SKILL = {
        good: { see: 280, plan: 0.05, noise: 0.05, dash: true, shot: 1, lunge: 3 },
        avg: { see: 190, plan: 0.3, noise: 0.45, dash: true, shot: 0.4, lunge: 1.5 },
        poor: { see: 140, plan: 0.55, noise: 0.8, dash: false, shot: 0, lunge: 1 }
    }
    // mech：BOSS 機制的應對方式（BOSS 戰對照測試用）。
    //   'A' 主動應對：看得懂扇形／直線／漩渦預警並走開、被漩渦吸住會翻滾、末日審判走進藍圈、儀式時優先打魂匣、王虛弱時貼上去打、引哥布林霸王的衝鋒撞障礙物
    //   'B' 無視機制：不躲任何預警、不翻滾、不打魂匣、不利用障礙物；被漩渦吸住只會反方向走
    //   ''  原本的機器人：只會躲圓形預警
    function steer(G, S, st, dt, mech) {
        const p = G.p
        st.dash = false
        if (mech) { const o = mechSteer(G, st, mech); if (o) { st.t = 0; return } }
        if ((st.t -= dt) > 0) return
        st.t = S.plan
        let ax = 0, ay = 0, near = 1e9
        for (const e of G.enemies) {
            const dx = p.x - e.x, dy = p.y - e.y, d2 = dx * dx + dy * dy
            if (d2 > S.see * S.see) continue
            const d = Math.sqrt(d2) || 1, w = (e.elite || e.d.boss ? 3 : 1) * (e.lg ? S.lunge : 1) / (d2 / 8000 + 0.04)
            ax += (dx / d) * w; ay += (dy / d) * w; if (d < near) near = d
            if (e.lg === 1 && S.lunge > 1 && d < 170) { ax += -e.lgY * w * 1.5 * st.side; ay += e.lgX * w * 1.5 * st.side } // 看到蓄力：往側邊閃
        }
        if (S.shot) for (const s of G.eshots) {
            const dx = p.x - s.x, dy = p.y - 22 - s.y, d = Math.hypot(dx, dy) || 1; if (d > 200) continue
            const sv = Math.hypot(s.vx, s.vy) || 1, c = (dx * s.vx + dy * s.vy) / (d * sv); if (c < 0.85) continue
            ax += (-s.vy / sv) * 60 * S.shot * st.side; ay += (s.vx / sv) * 60 * S.shot * st.side
        }
        if (mech !== 'B') for (const t of G.telegraphs) {
            const dx = p.x - t.x, dy = p.y - t.y, d = Math.hypot(dx, dy) || 1
            if (t.b2 && g.tgHitAt) { // 第三、四章的結構化攻擊（棋盤、放射、環形、半場…）：站在裡面就走向最近的安全點（mech B 不躲）
                if (!g.tgHitAt(t, p.x, p.y)) continue
                let bx = 0, by = 0, bd = 1e9
                for (let r = 40; r <= 260 && bd > 1e8; r += 30) for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, qx = p.x + Math.cos(a) * r, qy = p.y + Math.sin(a) * r; if (!G.telegraphs.some((o) => o.b2 && (o.c | 0) !== 1 && g.tgHitAt(o, qx, qy))) { bx = qx - p.x; by = qy - p.y; bd = r; break } }
                if (bd < 1e8) { const l = Math.hypot(bx, by) || 1; ax += (bx / l) * 900; ay += (by / l) * 900 }
                continue
            }
            if (t.k && t.k !== 4) { // k 4（亡魂爆發的法陣）是圓形，照一般紅圈躲
                if (mech !== 'A') continue
                if (t.k === 1) { let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); if (Math.hypot(dx, dy / 0.7) < t.R + 30 && Math.abs(da) < t.w + 0.35) { const s = da >= 0 ? 1 : -1; ax += (-dy / d) * 500 * s + (dx / d) * 250; ay += (dx / d) * 500 * s + (dy / d) * 250 } } // 扇形：往側面繞出去
                else if (t.k === 2) { const ux = Math.cos(t.a), uy = Math.sin(t.a), al = dx * ux + dy * uy, pe = dx * uy - dy * ux; if (al > -30 && al < t.len + 30 && Math.abs(pe) < t.w + 40) { const s = pe >= 0 ? 1 : -1; ax += uy * 700 * s; ay += -ux * 700 * s } } // 直線：往垂直方向離開
                continue
            }
            if (t.c === 1) continue // 藍圈是安全區，不用躲
            if (d < t.R + 30) { ax += (dx / d) * 400; ay += (dy / d) * 400 }
        }
        // 沒有威脅時去撿經驗寶石與金幣
        let gx = 0, gy = 0, gd = 1e9
        if (near > 110) {
            for (const q of G.gems) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < gd) { gd = d; gx = q.x - p.x; gy = q.y - p.y } }
            for (const q of G.items) { const d = Math.hypot(q.x - p.x, q.y - p.y) * 0.6; if (d < gd) { gd = d; gx = q.x - p.x; gy = q.y - p.y } }
        }
        // BOSS 戰對照（mech A／B 都一樣）：身邊沒有威脅時走向終局王持續輸出，不去撿東西（原本的機器人不會追王，會高估王戰時間）
        if (mech && near > 110 && G.boss && G.boss.tier === 2 && G.boss.hp > 0) { const bx = G.boss.x - p.x, by = G.boss.y - p.y, bd = Math.hypot(bx, by); if (bd > 95) { gd = bd; gx = bx; gy = by } else gd = 1e9 }
        const al = Math.hypot(ax, ay)
        let a
        if (al > 6) { a = Math.atan2(ay, ax) + st.side * 0.5; if (gd < 1e9) { const ga = Math.atan2(gy, gx), k = Math.min(0.5, 30 / al); a = Math.atan2(Math.sin(a) * (1 - k) + Math.sin(ga) * k, Math.cos(a) * (1 - k) + Math.cos(ga) * k) } }
        else if (gd < 1e9) a = Math.atan2(gy, gx)
        else a = st.a + 0.15
        a += (Math.random() * 2 - 1) * S.noise
        st.a = a; st.near = near; st.pick = near > 110 && gd < 1e9 // 正在去撿東西（統計撿東西時受到的傷害）
        if (Math.random() < 0.02) st.side = -st.side
    }
    // BOSS 機制的專門動作：回傳 true = 這一幀的方向已經決定（st.a），不走一般的走位
    function mechSteer(G, st, mech) {
        const p = G.p, b = G.boss, V = G.vortex, VX = g.VORTEX
        const go = (x, y) => { st.a = Math.atan2(y - p.y, x - p.x); st.near = 1e9; st.pick = false; return true }
        if (V) { // 死亡漩渦
            const dx = p.x - V.x, dy = p.y - V.y, de = Math.hypot(dx, dy / 0.7)
            if (de < VX.R + 25) {
                if (mech === 'B') { if (V.t < V.wind) return false; st.a = Math.atan2(dy, dx || 1); return true } // 被拉了才反方向走
                st.a = Math.atan2(dy, dx || 1); if (V.t >= V.wind && de < VX.R * 0.8 && p.dashCd <= 0 && p.dashT <= 0) st.dash = true // 提前離開；被吸住就翻滾
                return true
            }
        }
        const C4 = G.c4
        if (mech === 'A' && C4) { // 第四章（凜冬熔爐）：同 src/hunt.js 的 mech()——凜冬審判躲進安全點、暴風雪之矛躲到冰柱後、太冷走向熱源
            const H = G.telegraphs.find((t) => t.half && t.t < t.life && (p.x - t.x) * Math.cos(t.a) + (p.y - t.y) * Math.sin(t.a) > -20); if (H) { const ux = Math.cos(H.a), uy = Math.sin(H.a), u = (p.x - H.x) * ux + (p.y - H.y) * uy; return go(p.x - ux * (u + 45), p.y - uy * (u + 45)) } // 霜火天裂：越過裂縫到另一半（只越過一點，第二段才回得來）
            if (C4.safe && C4.safe.pts.length) { let z = null, zd = 1e9; for (const s of C4.safe.pts) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < zd) { zd = d; z = s } } if (z && zd > 14) return go(z.x, z.y); if (z) { st.hold = true; return true } }
            const a = b && b.mb && b.mb.act, ga = b && b.fg && b.fg.act
            const pilK = a && a.k === 'fstorm' ? 420 : a && a.k === 'flunge' && !a.go ? 200 : ga && ga.k === 'charge' && !ga.go ? 240 : 0 // 暴風雪之矛、獵殺突進、熔心巨人的衝撞：躲到冰柱後（讓王撞上冰柱）
            if (pilK && C4.pil.length) {
                let best = null, bd = 1e9; for (const o of C4.pil) { const d = Math.hypot(o.x - p.x, o.y - p.y); if (d < bd && d < pilK && o.life - o.t > 2) { bd = d; best = o } }
                if (best) { const dx = best.x - b.x, dy = best.y - b.y, l = Math.hypot(dx, dy) || 1, tx = best.x + dx / l * (best.r + 30), ty = best.y + dy / l * (best.r + 30); if (Math.hypot(tx - p.x, ty - p.y) > 10) return go(tx, ty); st.hold = true; return true }
            }
            if (C4.fr > 60 && !C4.warm && C4.warmPt && !G.telegraphs.some((t) => !t.c && !t.mob && t.t < t.life)) { const o = C4.warmPt, d = Math.hypot(o.x - p.x, o.y - p.y); if (d < 560) return go(o.x, o.y + (o.t.r + 40)) }
            if (C4.frT <= 0 && C4.fr > 80 && p.dashCd <= 0 && p.dashT <= 0) st.dash = true // 寒氣快滿：翻滾抖落冰霜
            const ER = ga && ga.k === 'erupt' ? G.telegraphs.filter((t) => t.k === 5 && t.b2 && t.own === b.id && t.t < t.life) : [] // 熔爐噴發（同心火環由內往外依序爆發）：內圈炸完就往內走；最內圈先往外一步
            if (ER.length) {
                const t0 = ER[0], d = Math.hypot(p.x - t0.x, (p.y - t0.y) / 0.7), mine = ER.find((t) => d >= (t.ri || 0) - 12 && d < t.R + 12)
                if (mine) {
                    if (!(mine.ri > 0)) { const dx = p.x - t0.x, dy = p.y - t0.y, l = Math.hypot(dx, dy) || 1; return go(t0.x + dx / l * (mine.R + 60), t0.y + dy / l * (mine.R + 60) * 0.7) }
                    if (!ER.some((t) => t.R === mine.ri)) return go(t0.x, t0.y)
                    const dx = p.x - t0.x, dy = p.y - t0.y, l = Math.hypot(dx, dy) || 1, r = mine.ri + 18 // 內圈還沒炸：先貼到內圈的外緣等
                    if (d > r + 14) return go(t0.x + dx / l * r, t0.y + dy / l * r * 0.7)
                    st.hold = true; return true
                }
            }
        }
        if (mech === 'A' && G.k3t && b && b.hp > 0) { // 第三章（失落的王城）：同 src/hunt.js 的 mech()——決鬥留在槍陣裡、罪印留在內圈、王威／萬軍箭雨第一波走到王身邊的藍圈
            if (G.duel && !G.duel.end) { const R = G.duel, de = Math.hypot(p.x - R.x, (p.y - R.y) / 0.8); if (de > R.R - 34) return go(R.x, R.y) }
            for (const t of G.telegraphs) {
                if (!t.k3 || t.t >= t.life) continue
                const de = Math.hypot(p.x - t.x, (p.y - t.y) / 0.7)
                if (t.k3 === 'brand' && de < t.R + 20) { if (de > t.ri * 0.5) return go(t.x, t.y); st.hold = true; return true }
                if ((t.k3 === 'awe' || t.k3 === 'rain1') && de > t.ri * 0.6 && de < t.R + 30 && t.R - de >= de - t.ri) return go(t.x, t.y)
            }
        }
        if (mech !== 'A' || !b || b.hp <= 0) return false
        for (const t of G.telegraphs) if (t.c === 1 && t.R > 0) { // 藍圈安全區（例：墮落之王的萬軍箭雨）：站在同心的紅圈裡時走進藍圈
            const inRed = G.telegraphs.some((r) => r !== t && !r.c && !r.k && r.x === t.x && r.y === t.y && Math.hypot(p.x - r.x, (p.y - r.y) / 0.7) < r.R + 20)
            if (inRed && Math.hypot(p.x - t.x, (p.y - t.y) / 0.7) > t.R * 0.6) return go(t.x, t.y)
        }
        if (b.doom) { let z = null, zd = 1e9; for (const s of b.doom.safe) { const d = Math.hypot(s.x - p.x, s.y - p.y); if (d < zd) { zd = d; z = s } } if (z && zd > 12) return go(z.x, z.y); if (z) { st.a += 0; st.hold = true; return true } }
        for (const t of G.telegraphs) { // 自己站在會受傷的預警裡：先交給一般的閃避（不為了打魂匣或引衝鋒而硬吃一招）；衝鋒的直線預警由下面判斷要不要躲在障礙物後面
            if (t.c === 1 || t.k === 3 || t.k === 2) continue
            const dx = p.x - t.x, dy = p.y - t.y
            if (t.k === 1) { let da = Math.atan2(dy / 0.7, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); if (Math.hypot(dx, dy / 0.7) < t.R + 30 && Math.abs(da) < t.w + 0.35) return false }
            else if (Math.hypot(dx, dy) < t.R + 30) return false
        }
        if (b.ritual) { let z = null, zd = 1e9; for (const e of G.enemies) if (e.type === 'phyl' && e.hp > 0) { const d = Math.hypot(e.x - p.x, e.y - p.y); if (d < zd) { zd = d; z = e } } if (z && zd > 70) return go(z.x, z.y); return false } // 優先打魂匣
        if (b.vuln > 0 && b.stun > 0) { const d = Math.hypot(b.x - p.x, b.y - p.y); if (d > 85) return go(b.x, b.y); return false } // 虛弱：貼上去全力輸出
        if (b.lord && b.gd) { // 新版霸王格擋中：繞到側面／背後（正面的傷害會被擋掉）
            let da = Math.atan2((p.y - b.y) / 0.7, p.x - b.x) - b.gd.a; da = Math.atan2(Math.sin(da), Math.cos(da))
            if (Math.abs(da) < g.GK.guard.arc + 0.25) { const s2 = da >= 0 ? 1 : -1, an = Math.atan2(p.y - b.y, p.x - b.x) + s2 * 0.9, R = 120; return go(b.x + Math.cos(an) * R, b.y + Math.sin(an) * R) }
            return false
        }
        if (b.lord && b.act && b.act.k === 'eat') { const d = Math.hypot(b.x - p.x, b.y - p.y); if (d > 90) return go(b.x, b.y); return false } // 啃肉：貼上去打斷
        if (b.lord) { // 引衝鋒撞障礙物
            const props = []; const cx = Math.floor(b.x / g.CHUNK), cy = Math.floor(b.y / g.CHUNK)
            for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of g.chunkProps(cx + i, cy + j)) props.push(o)
            const a = b.act
            if (a && a.k === 'charge' && a.st < 2) { // 路徑上（我前面）有障礙物 → 站著等牠撞；沒有 → 交給一般的閃避
                const dp = (p.x - b.x) * a.ux + (p.y - b.y) * a.uy
                for (const o of props) { const al = (o.x - b.x) * a.ux + (o.y - b.y) * a.uy, pe = Math.abs((o.x - b.x) * a.uy - (o.y - b.y) * a.ux * 1.0); if (al > 40 && al < dp - 20 && pe < o.t.r + 22) { st.hold = true; return true } }
                return false
            }
            if (!a && b.hp < b.maxHp * 0.7 && b.cds.charge < 2.5 && !(b.stun > 0)) { // 衝鋒快好了：站到障礙物後面
                let best = null, bd = 1e9; for (const o of props) { const d = Math.hypot(o.x - b.x, o.y - b.y); if (d > 120 && d < 420 && d < bd) { bd = d; best = o } }
                if (best) { const ux = (best.x - b.x) / bd, uy = (best.y - b.y) / bd, tx = best.x + ux * (best.t.r + 95), ty = best.y + uy * (best.t.r + 95) / 1.3; if (Math.hypot(tx - p.x, ty - p.y) > 14) return go(tx, ty); st.hold = true; return true }
            }
        }
        return false
    }
    // 升級選卡（v1.11.0 技能隨機成長）：pick = ''（照第一張，等同隨機）、'q'（拿品質最高的）、'dmg'（優先傷害／冷卻，其次品質）、'new'（先把技能拿齊）
    //   舊版（v1.10.0 以前，卡片沒有品質）一律照第一張；mag 參數只對舊版的磁石卡有意義
    function pickCard(mag, pick) {
        const cs = g.choices || [], isM = (c) => c && c.kind === 'p' && c.k === 'magnet'
        if (mag === 'force') { const i = cs.findIndex(isM); if (i >= 0) return i }
        if (mag === 'avoid' && isM(cs[0])) { const i = cs.findIndex((c) => !isM(c)); if (i >= 0) return i }
        if (!pick || !cs.length || cs[0].q == null) return 0
        if (pick === 'rnd') return Math.floor(Math.random() * cs.length)
        if (pick === 'sane' || pick === 'opt' || pick === 'xd' || pick === 'xs') return smartPick(cs, pick)
        const sc =(c) => { const L = typeof c.li === 'number' ? g.SG[c.k].l[c.li][0] : c.li; return (pick === 'new' && !c.lv ? 100 : 0) + c.q * 10 + (pick === 'dmg' ? (L === 'd' ? 25 : L === 'c' || L === 'sig' || L === 'gx' ? 18 : L === 'n' || L === 'e' ? 12 : 0) : 0) }
        let b = 0; for (let i = 1; i < cs.length; i++) if (sc(cs[i]) > sc(cs[b])) b = i
        return b
    }
    // v1.11.0 平衡校準用的選卡策略（估算每張卡讓整體輸出提高多少）：
    //   sane 一般玩家：偏好主力技能、傷害／冷卻／數量／質變與高品質，帶一點隨性；opt 熟悉機制：挑估計輸出增幅最大的卡、集中投資主力技能；
    //   xd 極端集中傷害：只要有傷害成長就拿最大的；xs 極端攻速／冷卻／數量：只要有冷卻、數量、貫穿、持續就拿
    const sgX = (k) => { const S = g.SG[k], L = S && S.l.find((x) => x[0] === 'd'); return L ? L[2][0] / 15 : 0.5 } // 該招傷害成長的倍率（≈ 這招在整體輸出裡的份量）
    function cardGain(c) {
        const G = g.G, S = g.SG[c.k], gw = (G.gw && G.gw[c.k]) || {}, L = typeof c.li === 'number' ? S.l[c.li] : null, key = L ? L[0] : c.li, cur = gw[key] || 0, v = c.v || 0
        if (!c.lv) return 0.6 // 新技能：多一個輸出來源
        if (key === 'sig') return 0.5
        if (key === 'gx') return 0.7
        if (cur >= (L ? L[3] : 1)) return 0.01
        if (key === 'd') return v / (100 + cur)
        if (key === 'c') return v / Math.max(10, 100 - cur)
        if (key === 'n') return L[4] === 'x' ? 0.5 : v / (2 + cur)
        if (key === 'e') return 0.5 * v / (100 + cur)
        if (key === 'a') return 0.4 * v / 100
        if (key === 'j') return 0.08 * v
        return 0.06
    }
    function smartPick(cs, pick) {
        const G = g.G, W = G.weapons
        let tot = 0; const share = {}
        for (const k in W) { share[k] = sgX(k) * (1 + (((G.gw && G.gw[k]) || {}).d || 0) / 100) * Math.max(1, W[k]); tot += share[k] }
        const core = Object.keys(W).filter((k) => k !== G.C.start).sort((a, b) => share[b] - share[a]).slice(0, 2)
        const keyOf = (c) => (typeof c.li === 'number' ? g.SG[c.k].l[c.li][0] : c.li)
        const val = (c) => {
            const sh = c.lv ? share[c.k] / (tot || 1) : sgX(c.k) / ((tot || 1) / Object.keys(W).length + sgX(c.k)) * 0.8, gain = cardGain(c) * sh, key = keyOf(c)
            if (pick === 'opt') return gain
            if (pick === 'xd') return (key === 'd' || key === 'e' ? 10 + (c.v || 0) : 0) + gain
            if (pick === 'xs') return (key === 'c' || key === 'n' || key === 'j' || key === 't' ? 10 + cardGain(c) : 0) + gain
            return ({ d: 1, c: 1, n: 1, sig: 1.2, gx: 1.3 }[key] || 0.45) * (1 + c.q * 0.3) * (core.includes(c.k) || !c.lv ? 1.3 : 1) + Math.random() * 0.4 // sane
        }
        let b = 0; for (let i = 1; i < cs.length; i++) if (val(cs[i]) > val(cs[b])) b = i
        return b
    }
    // 固定亂數種子：同一個 seed 的兩場（有磁石／沒磁石）在第一次選卡不同之前完全相同，之後才各自分歧
    const mulberry = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    async function simRun({ dg = 0, df = 0, gear = 'white', skill = 'avg', pots = true, maxMin = 40, dt = 1 / 30, cls = 'knight', mag = '', seed = 0, potN = null, pace = 15, job = 0, mech = '', pick = '', pool = null, drill = false, aw = false, bd = null, temper = '', soul = '' } = {}) { // soul：帶哪個魂魄（PLAN-011 魂魄戰鬥原型；只在本機與 Beta 有戰鬥行為）
        const D = g.DUNGEONS[dg], S = SKILL[skill], GR = GEAR[gear], save = g.save, cls0 = save.cls
        save.cls = cls
        // 解鎖難度（只在本機測試帳號）
        save.dg = save.dg || {}; for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) { const k = j ? d.id + '@' + j : d.id, r = (save.dg[k] = save.dg[k] || { clear: 0, best: 0, m: [0, 0, 0] }); r.clear = Math.max(1, r.clear | 0); if (g.ACCT && g.ACCT.firsts) g.ACCT.firsts.add(d.id + '@' + j) } // 紀錄的鍵：普通 = id，其他難度 = id@難度（dgRec）
        if (g.state !== 'town') g.enterTown()
        // bd：Beta BOSS 演習的版本（0 原版／1 AI 版／2 新版霸王：直接從終局王開打；3 完整副本・新節奏＋新版霸王）。演習場次，不擲掉落
        if (bd != null) { g.BD.temper = temper; g.BD.next = { ai: bd > 0, v2: bd >= 2, full: bd === 3, temper, at: Date.now(), t0: 0, t1: 0 } }
        g.start(dg, df)
        for (let i = 0; i < 200 && g.state !== 'play'; i++) await sleep(100) // 等副本素材
        if (g.state !== 'play') throw new Error('副本沒有開始')
        const G = g.G, p = G.p
        if (G.dfi !== df || G.dg.id !== D.id) { G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); throw new Error('副本或難度沒有解鎖') }
        // job：模擬 JOB 等級（0 = 照帳號實際的技能樹）。15 ≈ 各技能精通 3、生命 +12%；30 ≈ 精通 5、生命 +20%、主武器精通 3
        if (job) { const m = job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; const pre = { knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[cls]; J0[pre + '_vit'] = job >= 30 ? 5 : 3; if (job >= 30) J0[{ knight: 'kp_sword', mage: 'mp_orb', archer: 'ap_bow', swordsman: 'sp_blade' }[cls]] = 3; G.jn = J0; G.jobLv0 = job }
        if (drill) { G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: G.dfi }; G.ckId = null } // drill：演習場次（不開伺服器場次、不擲掉落）——只比較戰鬥強度與節奏時用，快很多
        if (pool) G.pool = pool.slice() // 指定這場帶的技能（不看帳號的技能樹）
        G.gear = { ...GR }; if (aw) G.aw = { as: 18, ba: 30, critd: 50, fury: 15, echo: 10, hpP: 18, slam: 8, touch: 8, dr: 5, spd: 6, dash: 10, regen: 0.8, lifek: 0.3, crit: 5, dmg: 9, cdr: 6, boss: 12 } // aw：高階強化覺醒（紅裝 +15 一身的大約能力）
        p.maxHp = p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * ((G.jn.kp_vit || 0))) * (G.C.base && g.advHpX ? g.advHpX(G.cls, G.jn, g.jobBuild(G.cls)) : 1)); G.dashCd = G.C.dashCd * (1 - (GR.dash || 0) / 100); g.calcStats(); if (soul) g.nfBegin(soul); g.setState('play')
        // 本機模擬後台（tools/pg-mock.mjs）：伺服器用「實際經過的時間」驗證掉落（精英數上限、終局王 590 秒），模擬是加速跑的，
        //   所以把這一場的開始時間往前調，讓伺服器的掉落（裝備、強化石、藥水）照常擲骰。只在本機後台有效
        const SQL = (q) => fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q }) })
        if (/localhost/.test((window.OL_CONFIG || {}).supabaseUrl || '')) { for (let i = 0; i < 60 && G.run && G.run.srv && !G.run.id; i++) await sleep(100); if (G.run && G.run.id) await SQL(`update public.runs set started_at = now() - interval '2 hours' where id = '${G.run.id}'`) }
        if (G.pot) for (const k in G.pot.have) G.pot.have[k] = potN ? potN[k] | 0 : pots ? 1e6 : 0 // potN：只帶這些藥水（有限）；否則無限（只算需要喝多少）
        const have0 = G.pot ? { ...G.pot.have } : {}
        const rnd0 = Math.random; if (seed) Math.random = mulberry(seed)
        const now0 = performance.now; let fake = 1e9; performance.now = () => (fake += 1000) // 跳過選卡的防誤觸延遲
        const st = { t: 0, a: 0, side: 1, near: 1e9 }, joy = g.joy
        let sb0 = null; let lvBoss = 0, tBoss = 0, kBoss = 0, xpBoss = 0, dmgBoss = 0, tMax = 0 // 終局王出現時的戰鬥等級、時間、擊殺數、累積經驗
        const MARK = [3, 6, 9, 12, 15, 20], tl = {} // 各時間點（分）：戰鬥等級／累積經驗／技能強度 pl／傷害倍率 might／擊殺數／金幣／精英／寶箱
        const cumXp = () => { let s = p.xp; for (let l = 1; l < p.lvl; l++) s += g.xpNeed(l); return Math.round(s) }
        const bs = { by: {}, bigBy: {}, mbBy: {}, on: false, pot0: 0, hp: 0, taken: 0, big: 0, weakSec: 0, weakDmg: 0, weakN: 0, wk: false, vort: 0, vortHit: 0, vx: null } // 終局王戰：受傷、被重擊次數（單次 ≥ 12% 生命）、虛弱期間的輸出、漩渦次數／被中心爆發打中次數
        let taken = 0, hits = 0, maxHit = 0, maxHitT = 0, lastHp = p.hp, steps = 0, healed = 0, minHp = 1, lowT = 0, pickDmg = 0, slow = 0
        // 壓迫感（王戰的節奏）：王登場後，王與小王建立的危險預警（不含小怪 mob、藍色安全區 c 1）——
        //   tgN 個數、forced 建立當下玩家就在範圍裡（不移動就會被打中）的個數、up 玩家站在危險預警裡的時間比例、
        //   dist 王與玩家的平均距離、act 王在出招（起手＋收招）的時間比例、stun 王暈眩的時間比例、gap 兩次出招開始的平均間隔
        const bt = new Map()
        const PR = () => ({ on: false, t: 0, tgN: 0, forced: 0, up: 0, dist: 0, act: 0, stun: 0, starts: 0, lastAct: null, kinds: {} }), pr = PR(), pm = PR() // pr 終局王登場後、pm 小王階段（還沒有終局王）
        const inTg = (t) => { if (g.tgHitAt) return g.tgHitAt(t, p.x, p.y); const dx = p.x - t.x, dy = p.y - t.y
            if (t.k === 2) { const ca = Math.cos(t.a), sa = Math.sin(t.a), u = dx * ca + dy * sa, v = -dx * sa + dy * ca; return u >= 0 && u <= t.len && Math.abs(v) <= t.w }
            if (t.k === 1) { const sy = dy / 0.7; let da = Math.atan2(sy, dx) - t.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(dx, sy) < t.R && Math.abs(da) < t.w }
            const de = Math.hypot(dx, dy / 0.7); return t.k === 5 ? de >= (t.ri || 0) && de < t.R : de < t.R }
        const emit0 = g.Q.emit
        g.Q.emit = function (ev, t) { const q = pr.on ? pr : pm.on ? pm : null; if (ev === 'telegraph' && q && t && !t.mob && t.c !== 1) { q.tgN++; if (inTg(t)) q.forced++ } return emit0.apply(this, arguments) }
        try {
            while (!p.dead && !G.won && G.t < maxMin * 60) {
                if (g.state === 'levelup') { g.choose(pickCard(mag, pick)); if (g.state === 'levelup') g.setState('play') }
                else if (g.state === 'chest') { g.chestPick(0); if (g.state === 'chest') g.setState('play') }
                else if (g.state !== 'play') g.setState('play')
                for (const m of MARK) if (!tl[m] && G.t >= m * 60) tl[m] = [p.lvl, cumXp(), p.pl, +(G.st.might || 0).toFixed(2), G.kills, Math.floor(G.gold), (G.stat && G.stat.el) | 0, (G.stat && G.stat.ch) | 0]
                if (!tBoss && G.boss && G.boss.tier === 2) { tBoss = G.t; lvBoss = p.lvl; kBoss = G.kills; xpBoss = cumXp(); dmgBoss = G.dmgDealt; sb0 = [G.dmgB || 0, G.nf && G.nf.c ? G.nf.c.dmgB : 0, G.nf && G.nf.c ? G.nf.c.dmgE : 0, G.dmgE || 0] }
                if (!tMax && G.sgMax) tMax = G.t
                st.hold = false; steer(G, S, st, dt, mech)
                joy.on = !st.hold; joy.ox = joy.oy = 0; joy.x = Math.cos(st.a) * 60; joy.y = Math.sin(st.a) * 60
                // BOSS 戰統計（終局王登場後）
                const B = G.boss && G.boss.tier === 2 ? G.boss : null
                if (B) {
                    if (!bs.on) { bs.on = true; bs.pot0 = G.pot ? Object.keys(G.pot.used).reduce((s2, k) => s2 + G.pot.used[k] * window.OL_LOOT.CFG.pot.buy[k], 0) : 0; bs.hp = B.hp; bs.max = Math.round(B.maxHp) }
                    if (B.vuln > 0 && B.stun > 0) { bs.weakSec += dt; bs.weakDmg += Math.max(0, bs.hp - B.hp); if (!bs.wk) { bs.wk = true; bs.weakN++ } } else bs.wk = false
                    bs.hp = B.hp
                    if (G.vortex && !bs.vx) { bs.vx = G.vortex; bs.vort++ }
                    if (bs.vx && !G.vortex) { const v = bs.vx; if (v.t >= v.life - 0.05 && Math.hypot(p.x - v.x, (p.y - v.y) / 0.7) < g.VORTEX.core) bs.vortHit++; bs.vx = null }
                }
                for (const e of G.enemies) if (e.d.boss && !e.sum) { let r = bt.get(e); if (!r) bt.set(e, (r = { tier: e.tier | 0, max: e.maxHp, t: 0, dmg: 0 })); if (e.hp > 0) r.t += dt; r.dmg = Math.max(r.dmg, r.max - Math.max(0, e.hp)) } // 每隻王：存活秒數與受到的傷害（估計擊殺時間＝生命 ÷ 對牠的每秒傷害，陣亡的場次也估得出來）
                const Bm = !B && G.boss && G.boss.mb && G.boss.hp > 0 ? G.boss : null
                for (const [q, X] of [[pr, B && B.hp > 0 ? B : null], [pm, Bm]]) { // 壓迫感
                    if (!X) { q.on = false; continue }
                    q.on = true; q.t += dt; q.dist += Math.hypot(X.x - p.x, X.y - p.y) * dt
                    const M = X.fk || X.fg || X.mb, a = M && M.act; if (a) q.act += dt; if (X.stun > 0) q.stun += dt
                    if (a && a !== q.lastAct) { q.starts++; q.kinds[a.k] = (q.kinds[a.k] || 0) + 1 } q.lastAct = a
                    if (G.telegraphs.some((t) => !t.mob && t.c !== 1 && t.t < t.life && inTg(t))) q.up += dt
                }
                if ((mech !== 'B' && S.dash && st.near < 46 || st.dash) && p.dashCd <= 0 && p.dashT <= 0) document.querySelector('#btnDash').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
                const used0 = G.pot ? Object.values(G.pot.used).reduce((a, b) => a + b, 0) : 0
                const f0 = now0.call(performance); g.update(dt); if (now0.call(performance) - f0 > 16) slow++ // 一幀模擬超過 16ms（桌機上；手機約慢 3～5 倍）
                if (p.hp < lastHp - 0.01 && !bs.on && G.boss && G.boss.mb && G.boss.hp > 0) { const a = G.boss.mb.act, k = a ? a.k : (G.c4 && G.c4.frT > 0 ? 'frost' : 'other'); bs.mbBy[k] = (bs.mbBy[k] || 0) + Math.round(lastHp - p.hp) } // mbBy：小王在場時的受傷（依小王的招式；other＝小怪、地面）
                if (p.hp < lastHp - 0.01 && bs.on) { bs.taken += lastHp - p.hp; if (lastHp - p.hp >= p.maxHp * 0.12) bs.big++; const B = G.boss, k = B && B.fg ? (B.fg.act ? B.fg.act.k : '~' + (B.fg.last || '')) : B && B.mb && B.mb.act ? B.mb.act.k : 'other'; bs.by[k] = (bs.by[k] || 0) + Math.round(lastHp - p.hp); if (lastHp - p.hp >= p.maxHp * 0.12) bs.bigBy[k] = (bs.bigBy[k] || 0) + 1 } // bossBy：王戰受傷依「當時王正在放的招」分類（第四章調整用）
                if (G.k3t) { if (p.hp < lastHp - 0.01) { const k = G.k3k || 'other', v = Math.round(lastHp - p.hp), B3 = bs.k3By || (bs.k3By = {}), M3 = bs.k3Max || (bs.k3Max = {}); B3[k] = (B3[k] || 0) + v; if (v > (M3[k] || 0)) M3[k] = v } G.k3k = '' } // 第三章：受傷依「打中的招式」分類（斧.＝王城處刑人、王.＝墮落之王；other＝小怪、地面），k3Max 每一招最大的單次傷害
                if (p.hp < lastHp - 0.01) { taken += lastHp - p.hp; hits++; if (lastHp - p.hp > maxHit) { maxHit = lastHp - p.hp; maxHitT = G.t } if (st.pick) pickDmg += lastHp - p.hp } else if (p.hp > lastHp) healed += p.hp - lastHp
                lastHp = p.hp; minHp = Math.min(minHp, p.hp / p.maxHp); if (p.hp < p.maxHp * 0.3) lowT += dt
                if (++steps % 30 === 0) await sleep(pace) // 每一遊戲秒讓出 pace 毫秒：伺服器擲骰（run_drop）的結果才來得及在戰鬥中落地（掉落的藥水要撿得到）
                void used0
            }
        } finally { performance.now = now0; joy.on = false; Math.random = rnd0; save.cls = cls0; g.Q.emit = emit0 }
        if (G.run && G.run.q) await Promise.race([G.run.q.catch(() => { }), sleep(3000)]) // 等最後幾筆伺服器擲骰回來（裝備、強化石）
        const F = G.df, u = G.pot ? { ...G.pot.used } : {}, P = window.OL_LOOT.CFG.pot
        const potGold = Object.keys(u).reduce((s, k) => s + u[k] * P.buy[k], 0), potHp = Object.keys(u).reduce((s, k) => s + u[k] * P.heal[k], 0)
        const gold = Math.floor(G.gold), clear = G.won ? F.clear : 0
        const row = { maxHit: Math.round(maxHit), maxHitT: Math.round(maxHitT), dg: D.id, df: F.name, gear, job, skill, might: +(G.st.might || 0).toFixed(2), pl: p.pl, min: +(G.t / 60).toFixed(1), tBoss: +(tBoss / 60).toFixed(1), lvBoss, kBoss, xpBoss, xpEnd: cumXp(), won: !!G.won, dead: !!p.dead, lvl: p.lvl, kills: G.kills, maxHp: Math.round(p.maxHp), dmg: Math.round(taken), hits, dmgMin: +(taken / (G.t / 60)).toFixed(1),
            r: u.pot_r | 0, o: u.pot_o | 0, w: u.pot_w | 0, potHp, potGold, gold, clear, net: gold + clear - potGold, pct: gold + clear ? +(potGold / (gold + clear) * 100).toFixed(0) : 0, minHp: +minHp.toFixed(2), lowSec: Math.round(lowT) }
        const T = G.stat || {}, pd = T.pd || {}, pp = T.pp || {}
        Object.assign(row, { end: g.state + (G.over ? '/over' : '') + (G.endless ? '/endless' : '') + (G.run && G.run.lordDone ? '/lord' : ''), cls, mag: mag || '-', seed, magLv: (G.passives && G.passives.magnet) | 0, pick: pick || '-', wl: Object.values(G.weapons).reduce((a, b) => a + b, 0), wn: Object.keys(G.weapons).length, tMax: +(tMax / 60).toFixed(1), dealt: Math.round(G.dmgDealt), dps6: tBoss ? Math.round(dmgBoss / tBoss) : 0, dpsB: tBoss && G.t > tBoss + 1 ? Math.round((G.dmgDealt - dmgBoss) / (G.t - tBoss)) : 0, build: G.gw ? Object.keys(G.weapons).map((k) => k + G.weapons[k] + ':' + g.sgSummary(k).join(',')).join(' | ') : Object.keys(G.weapons).map((k) => k + G.weapons[k]).join(' ') + ' / ' + Object.keys(G.passives || {}).map((k) => k + G.passives[k]).join(' '), magR: Math.round(G.st.magnet || 0),
            elites: T.el | 0, eKill: T.ek | 0, chests: T.ch | 0, bq: (T.bq || []).join('/'), scD: T.scD | 0, scP: T.scP | 0,
            xpEff: T.xpD ? +(T.xpP / T.xpD * 100).toFixed(0) : 0, goldEff: T.cD ? +(T.cP / T.cD * 100).toFixed(0) : 0, goldDrop: T.cD | 0,
            pDrop: ['pot_r', 'pot_o', 'pot_w'].map((k) => pd[k] | 0).join('/'), pGot: ['pot_r', 'pot_o', 'pot_w'].map((k) => pp[k] | 0).join('/'),
            pLeft: potN && G.pot ? ['pot_r', 'pot_o', 'pot_w'].map((k) => (G.pot.have[k] - G.pot.used[k]) | 0).join('/') : '', pickDmg: Math.round(pickDmg), slowF: slow, // pLeft：帶出去的＋撿到的－喝掉的
            tl, perHr: G.t ? Math.round((gold + clear - potGold) / (G.t / 3600)) : 0, loot: (G.loot || []).length, stones: G.stones | 0, lootK: (G.loot || []).map((x) => x[0] + (x[1] > 1 ? '*' + x[1] : '')).join(',') })
        { const S = G.nf && G.nf.c; if (S) { const sb = sb0 || [G.dmgB || 0, S.dmgB, S.dmgE, G.dmgE || 0], lordAll = (G.dmgB || 0) - sb[0], lordS = S.dmgB - sb[1], mobAll = sb[3], mobS = sb[2]; Object.assign(row, { soul, soulN: S.n.join('/'), soulDmg: Math.round(S.dmg), soulPct: +(S.dmgE / Math.max(1, G.dmgE - S.dmgE) * 100).toFixed(1), lordAll: Math.round(lordAll), lordSoul: Math.round(lordS), lordPct: lordAll > lordS ? +(lordS / (lordAll - lordS) * 100).toFixed(1) : 0, clearPct: mobAll > mobS ? +(mobS / (mobAll - mobS) * 100).toFixed(1) : 0 }) } } // 魂魄輸出占主人輸出的比例：整場／終局王戰／王戰之前
        void have0
        Object.assign(row, { slamN: T.slamN | 0, slamD: T.slamD | 0, envN: T.envN | 0, envD: T.envD | 0, dotD: T.dotD | 0 }) // 依傷害種類（hurtPlayer 的 kind）統計的命中次數與傷害
        for (const [q, n] of [[pr, 'pr'], [pm, 'pm']]) if (q.t > 1) { const mn = q.t / 60; Object.assign(row, { [n + 'Min']: +mn.toFixed(2), [n + 'Tg']: +(q.tgN / mn).toFixed(1), [n + 'Forced']: +(q.forced / mn).toFixed(1), [n + 'Up']: +(q.up / q.t).toFixed(2), [n + 'Dist']: Math.round(q.dist / q.t), [n + 'Act']: +(q.act / q.t).toFixed(2), [n + 'Stun']: +(q.stun / q.t).toFixed(2), [n + 'Gap']: q.starts ? +(q.t / q.starts).toFixed(2) : 0, [n + 'Kinds']: JSON.stringify(q.kinds) }) }
        { const est = (tr) => { const L = [...bt.values()].filter((r) => r.tier === tr); if (!L.length) return null; return L.map((r) => r.dmg >= r.max - 1 ? Math.round(r.t) : r.dmg > 0 && r.t > 3 ? -Math.round(r.max / (r.dmg / r.t)) : null) }; row.ttkK = est(1); row.ttkL = est(2); row.hpK = [...bt.values()].filter((r) => r.tier === 1).map((r) => Math.round(r.max)); row.hpL = [...bt.values()].filter((r) => r.tier === 2).map((r) => Math.round(r.max)) } // ttk：正數＝實際擊殺秒數；負數＝沒打死，依每秒傷害估計的擊殺秒數
        Object.assign(row, { bd: bd == null ? '-' : bd, gk: G.bd && G.bd.m ? JSON.stringify(G.bd.m.n) : '', tk: G.bd && G.bd.m ? G.bd.m.tk : '', mech: mech || '-', bossSec: tBoss ? Math.round(G.t - tBoss) : 0, bossTaken: Math.round(bs.taken), bossBig: bs.big, bossBy: JSON.stringify(bs.by), mbBy: JSON.stringify(bs.mbBy), bigBy: JSON.stringify(bs.bigBy), bossPot: bs.on ? potGold - bs.pot0 : 0, weakN: bs.weakN, weakSec: +bs.weakSec.toFixed(1), weakDmg: Math.round(bs.weakDmg), bossMax: bs.max | 0, vort: bs.vort, vortHit: bs.vortHit })
        if (bs.k3By) Object.assign(row, { k3By: JSON.stringify(bs.k3By), k3Max: JSON.stringify(bs.k3Max) }) // 第三章
        // 放棄這一場（不結算）：回城鎮
        G.pot = null; G.over = true; g.setState('over'); g.enterTown(true); try { localStorage.removeItem(g.CK_KEY()) } catch (_) { }
        await sleep(300)
        return row
    }
    // old = true：把怪物攻擊行為暫時調回調整前（沒有撲擊、包抄、預判；弓手舊的射程與間隔），用來比較調整前後的受傷量
    const NEW = { L: { ...g.LUNGE }, R: { ...g.RANGED } }
    function oldAI(old) {
        Object.assign(g.LUNGE, NEW.L); Object.assign(g.RANGED, NEW.R)
        if (old) { Object.assign(g.LUNGE, { reach: -999, reachFast: -999, eliteReach: 0, catchUp: 1, flank: 0, lead: 0 }); Object.assign(g.RANGED, { range: 300, cd: 2.4, cdElite: 1.1, arrow: 240, soul: 200, lead: 0 }) }
    }
    async function simMatrix(list) {
        list = list || []
        if (!list.length) for (const dg of [0, 1]) for (const df of [0, 1, 2]) for (const [gear, skill] of [['white', 'poor'], ['white', 'avg'], ['blue5', 'avg'], ['purple7', 'avg'], ['red10', 'avg']]) list.push({ dg, df, gear, skill })
        const out = (window.__sim = window.__sim || [])
        for (const c of list) { try { oldAI(c.old); const r = await simRun(c); r.old = !!c.old; r.pots = c.pots !== false; out.push(r) } catch (e) { out.push({ ...c, err: String(e) }) } window.__simN = out.length; try { localStorage.setItem('__simRows', JSON.stringify(out)) } catch (_) { } } // 每場存一份：分頁當掉也不會整批遺失
        oldAI(false); window.__simDone = true
        return out
    }
    window.simRun = simRun; window.simMatrix = simMatrix; window.simOldAI = oldAI; window.SIM = { GEAR, SKILL, pickCard, steer } // steer：tools/promo-scenes.js 的即時自動操作也用同一套走位
})()
