// 多人團本的測試機器人（只給 tools/raid-harness.html 用，不會部署到遊戲裡）：
// 在遊戲頁面裡執行（harness 的 run()／all() 會 eval 這個檔案），用模擬按鍵操作角色：照機制走位（集合、解鎖鏈、分散、站符文石、救隊友），平常繞著王打。
// window.__bot = { on, mode }　mode：'good' 照機制走　'afk' 完全不動　'bad' 只追著王打、不理機制
(function () {
    if (window.__bot) { window.__bot.on = true; return 'bot: already running' }
    const bot = (window.__bot = { on: true, mode: 'good', log: [] })
    const GEARS = {
        blue5: { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 },
        purple7: { atk: 54, boss: 20, hp: 171, def: 15.6, regen: 0.25, spd: 11, dash: 10, fury: 27, crit: 3, dmg: 14, cdr: 4, magnet: 20 },
        red10: { atk: 104, area: 10, hp: 241, def: 20.4, regen: 0.3, spd: 11, dash: 10, crit: 3, dmg: 14, fury: 12, cdr: 4, boss: 8, magnet: 20 }
    }
    const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD'], held = {}
    const press = (code, on) => { if (!!held[code] === on) return; held[code] = on; window.dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code, bubbles: true })) }
    const go = (dx, dy) => { const d = Math.hypot(dx, dy); if (d < 10) { for (const k of KEYS) press(k, false); return } press('KeyW', dy < -d * 0.38); press('KeyS', dy > d * 0.38); press('KeyA', dx < -d * 0.38); press('KeyD', dx > d * 0.38) }
    setInterval(() => {
        const RA = window.__game && window.__game.RAID, B = RA && RA.B, G = window.__game && window.__game.Gx
        if (!bot.on || !B || !G || window.__game.gstate !== 'play' || bot.mode === 'afk') { for (const k of KEYS) press(k, false); return }
        // 模擬有裝備的角色（數值取自 tools/sim-battle-page.js 的套裝表）：bot.gear = 'blue5' | 'purple7' | 'red10'，bot.job = 15 | 30
        if (bot.gear && B !== bot.geared) {
            bot.geared = B; const GR = GEARS[bot.gear], g = window.__game, cls = G.cls
            if (bot.job) { const m = bot.job >= 30 ? 5 : 3, J0 = {}; for (const k in g.WEAPONS || {}) J0[k + '_m'] = m; J0[{ knight: 'kp', mage: 'mp', archer: 'ap', swordsman: 'sp' }[cls] + '_vit'] = m; G.jn = J0; G.jobLv0 = bot.job }
            G.gear = { ...GR }; G.p.maxHp = G.p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * (bot.job ? (bot.job >= 30 ? 5 : 3) : 0))); g.calcStats(); G.p.hp = G.p.maxHp
        }
        if (B.cards && B.cardT > (window.__bot.pickT || 0.5)) { let b = 0, bv = -1; B.cards.forEach((ch, i) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = i } }); RA.key(b) }
        if (bot.god && G.p && !G.p.dead) G.p.hp = G.p.maxHp // bot.god：不會倒（只看機制與流程有沒有照常運作，不能拿來評估難度）
        const S = B.S, p = G.p; if (!S || p.dead) { for (const k of KEYS) press(k, false); return }
        const me = B.me, at = (s) => (s === me ? p : B.mates[s]), alive = RA.dbg.alive(), m = S.m
        let tx = null, ty = null
        if (B.D.kit && !S.res) { // 第二章團本（巫妖王）：good 照機制（輪流提燈、把燈帶到王身邊、攔遊魂、魂秤、躲冥河、點祭壇、永夜躲進光裡）；bad 只追著王打
            const LK = RA.dbg.LK, L = S.L, held = L[0] >= 0, mine = L[0] === me, i = alive.indexOf(me), lit = (x, y) => LK.inLight(S, x, y, -12)
            if (bot.mode === 'good') {
                const down = B.slots.find((s) => s !== me && S.pl[s] && S.pl[s].on && S.pl[s].dn)
                const wet = S.fl.some((f) => LK.qOf(p.x, p.y) === f[0])
                if (m && m.k === 'night') { // 提燈的人往最近的乾角落走，其他人跟著燈
                    let bx = p.x, by = p.y; const fq = S.fl.map((f) => f[0]); if (fq.includes(LK.qOf(p.x, p.y)) || Math.hypot(p.x, p.y / 0.7) < 110) { let bd = 1e9; for (let k = 0; k < 4; k++) if (!fq.includes(k)) { const b = LK.brPos(k), n = Math.hypot(b[0], b[1] / 0.7) || 1, x = b[0] / n * 170, y = b[1] / n * 170, d = Math.hypot(x - p.x, y - p.y); if (d < bd) { bd = d; bx = x; by = y } } }
                    if (mine) { tx = bx; ty = by } else { const r = Math.hypot(L[1], L[2]) || 1; tx = L[1] + L[1] / r * 20 * i; ty = L[2] + L[2] / r * 20 * i } }
                else if (m && m.k === 'scale') { const mk = m.mk[me]; if (mk === 1 && !mine) { tx = L[1] + 30; ty = L[2] } else if (mk === 2) { const a = Math.atan2(p.y - L[2], p.x - L[0 + 1]) || 1, d = 330; tx = L[1] + Math.cos(a) * d; ty = L[2] + Math.sin(a) * d * 0.7; if (Math.hypot(tx, ty / 0.7) > S.R - 60) { tx = -tx * 0.3; ty = -ty * 0.3 } } else { tx = p.x; ty = p.y } }
                else if (!held && !((S.Lc[me] || 0) > S.t)) { const near = alive.filter((s) => !((S.Lc[s] || 0) > S.t)).sort((a, b) => Math.hypot(at(a).x - L[1], at(a).y - L[2]) - Math.hypot(at(b).x - L[1], at(b).y - L[2]))[0]; if (near === me) { tx = L[1]; ty = L[2] } }
                if (tx === null && mine) {
                    if (S.ph === 3 && !S.vu) { let bi = -1, bd = 1e9; const fq = S.fl.map((f) => f[0]); for (let k = 0; k < 4; k++) if (!(S.br[k] > S.t + 4)) { const b = LK.brPos(k), d = Math.hypot(b[0] - p.x, b[1] - p.y) + (fq.includes(k) ? (p.hp > p.maxHp * 0.6 ? -500 : 900) : 0); if (d < bd) { bd = d; bi = k } } if (bi >= 0) { const b = LK.brPos(bi); tx = b[0] * 0.94; ty = b[1] * 0.94 } }
                    if (tx === null && m && m.k === 'orb' && S.so.length) { const o = S.so.slice().sort((a, b) => Math.hypot(a[1] - S.x, a[2] - S.y) - Math.hypot(b[1] - S.x, b[2] - S.y))[0], a = Math.atan2(o[2] - S.y, o[1] - S.x); tx = S.x + Math.cos(a) * 250; ty = S.y + Math.sin(a) * 250 * 0.7 }
                    if (tx === null) { const a = Math.atan2(p.y - S.y, p.x - S.x) + 0.2; tx = S.x + Math.cos(a) * 120; ty = S.y + Math.sin(a) * 120 * 0.8 }
                }
                if (tx === null && m && m.k === 'orb' && S.so.length) { const mineO = S.so.filter((o, k) => k % alive.length === i).sort((a, b) => Math.hypot(a[1] - S.x, a[2] - S.y) - Math.hypot(b[1] - S.x, b[2] - S.y))[0]; if (mineO && Math.hypot(mineO[1] - S.x, mineO[2] - S.y) < 300) { tx = mineO[1]; ty = mineO[2] } }
                if (tx === null && !mine && S.ph === 3 && !S.vu) { const lit = [0, 1, 2, 3].filter((k) => S.br[k] > S.t), j = alive.filter((s) => s !== L[0]).indexOf(me); if (lit[j] !== undefined) { const b = LK.brPos(lit[j]); tx = b[0] * 0.9; ty = b[1] * 0.9 } } // 守燈：沒提燈的人各守一盞亮著的祭壇
                if (wet && !mine && !(m && m.k === 'night')) { tx = p.x * 0.2; ty = p.y * 0.2 }
                if (tx === null && down !== undefined) { const o = at(down); tx = o.x + 20; ty = o.y }
            }
            if (tx === null) { const far = G.cls === 'mage' || G.cls === 'archer' ? 190 : 100, a = Math.atan2(p.y - S.y, p.x - S.x) + 0.25; tx = S.x + Math.cos(a) * far; ty = S.y + Math.sin(a) * far * 0.8; if (Math.hypot(tx, ty / 0.7) > S.R - 40) { tx *= 0.8; ty *= 0.8 } }
            // 躲預警：站在紅色範圍裡就往外走（good 才躲）
            if (bot.mode === 'good' && window.__game.tgHitAt) for (const t of (G.telegraphs || [])) if (window.__game.tgHitAt(t, p.x, p.y) && t.t > t.life * 0.25) { const dx = p.x - t.x, dy = p.y - t.y, d = Math.hypot(dx, dy) || 1; if (t.k === 5 && d < (t.ri + t.R) / 2) { tx = t.x + dx / d * (t.ri - 40); ty = t.y + dy / d * (t.ri - 40) * 0.7 } else { tx = p.x + dx / d * 200; ty = p.y + dy / d * 200 } break }
            return go(tx - p.x, ty - p.y)
        }
        if (bot.mode === 'good' && !S.res) {
            const down = B.slots.find((s) => s !== me && S.pl[s] && S.pl[s].on && S.pl[s].dn)
            if (m && m.k === 'stk') { if (m.s !== me) { const o = at(m.s); tx = o.x; ty = o.y } else { tx = p.x; ty = p.y } }
            else if (m && m.k === 'chain' && m.st && m.s !== me && me === alive.find((s) => s !== m.s)) { tx = m.st[0]; ty = m.st[1] } // 鎖樁
            else if (m && m.k === 'chain') { if (m.s !== me) { tx = m.x + 30; ty = m.y } else { tx = p.x; ty = p.y } }
            else if (m && m.k === 'spread') { const i = alive.indexOf(me), a = (i / Math.max(1, alive.length)) * Math.PI * 2 + 0.6; tx = S.x + Math.cos(a) * 260; ty = S.y + Math.sin(a) * 180 }
            else if (m && m.k === 'rune') { const i = alive.indexOf(me), pl = m.pl[i % m.pl.length]; if (pl) { tx = pl[0]; ty = pl[1] } }
            else if (down !== undefined) { const o = at(down); tx = o.x + 20; ty = o.y }
        }
        if (tx === null) { // 平常：站在王旁邊（法師、弓手遠一點），慢慢繞圈
            const far = G.cls === 'mage' || G.cls === 'archer' ? 210 : 95 + 40 * S.sc, a = Math.atan2(p.y - S.y, p.x - S.x) + 0.25
            tx = S.x + Math.cos(a) * far; ty = S.y + Math.sin(a) * far * 0.8
            if (S.ph === 3 && Math.hypot(tx, ty / 0.7) > S.R - 40) { tx *= 0.8; ty *= 0.8 }
        }
        go(tx - p.x, ty - p.y)
    }, 80)
    return 'bot: started'
})()
