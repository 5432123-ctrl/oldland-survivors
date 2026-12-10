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
            G.gear = { ...GR }; G.p.maxHp = G.p.hp = Math.round((G.C.hp + (GR.hp || 0)) * (1 + 0.04 * (bot.job ? (bot.job >= 30 ? 5 : 3) : 0))); g.calcStats()
        }
        if (B.cards && B.cardT > (window.__bot.pickT || 0.5)) { let b = 0, bv = -1; B.cards.forEach((ch, i) => { const q = (ch.q | 0) + (ch.lv ? 0.5 : 0); if (q > bv) { bv = q; b = i } }); RA.key(b) }
        const S = B.S, p = G.p; if (!S || p.dead) { for (const k of KEYS) press(k, false); return }
        const me = B.me, at = (s) => (s === me ? p : B.mates[s]), alive = RA.dbg.alive(), m = S.m
        let tx = null, ty = null
        if (bot.mode === 'good' && !S.res) {
            const down = B.slots.find((s) => s !== me && S.pl[s] && S.pl[s].on && S.pl[s].dn)
            if (m && m.k === 'stk') { if (m.s !== me) { const o = at(m.s); tx = o.x; ty = o.y } else { tx = p.x; ty = p.y } }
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
