// 團本伺服器主持：戰鬥在服務裡算（不經資料庫與中繼）。真正的用戶端程式當測試玩家，封包有延遲。
import crypto from 'node:crypto'
import { Rig, KEY, SK } from './raidsrv/rig.mjs'
import { LIM } from './raidsrv/room.mjs'
import { bootGame } from './raidsrv/engine.mjs'
let pass = 0, fail = 0
const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const hm = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex').slice(0, 16)
const eng = (R, s) => R.room.P.get(s).eng
const inp = (R, s, a, sk = SK(s), key = KEY) => { const j = JSON.stringify(a), b = JSON.stringify([s, 0, 0, 0, 0, 100, 1, 9e9, { 1: 9e9 }, 0, 0, [], 9e9, a[0], '', 0, hm(sk, 'i|' + j) + j]); return Buffer.from(hm(key, 'p|' + b) + b) }

// ① 兩隻王各打一場，13 個職業都上場
const all = Object.keys(bootGame({ clock: 0, warn() { } }, () => { }).CLASSES)
const seen = new Set()
for (const [boss, cls, soul] of [['gobking', ['paladin', 'sharpshooter', 'archmage', 'kensei'], ''], ['lichlord', ['darkknight', 'bloodarcher', 'cleric', 'asura'], ''], ['gobking', ['warlock', 'knight', 'mage', 'archer'], ''], ['lichlord', ['swordsman', 'archer', 'mage', 'knight'], 'gking']]) {
    const R = new Rig({ boss, cls, soul, hpMul: 0.15, e: 12 }); let n = 0, hp = 0, pos = 0
    const end = R.run(400, () => { if (R.i % 30 === 0 && R.room.B.S.ph > 0) for (let s = 0; s < 4; s++) { const e = eng(R, s); if (!e) continue; const p = R.bots[s].G.p, q = e.G.p; n++; hp += Math.abs(p.hp - q.hp) / q.maxHp; pos += Math.hypot(p.x - q.x, p.y - q.y) } return R.room.done && R.bots.every((b) => b.B.ended) })
    const D = R.room.done || {}
    ok(end && ['win', 'fail'].includes(D.res) && R.bots.every((b) => b.B.res === D.res), `${boss}（${cls.join('、')}${soul ? '，帶魂魄' : ''}）：打到分出勝負，四位隊員看到同一個結果：${D.res}，${D.t} 秒`, D)
    ok(R.room.P.size === 4 && [...R.room.P.values()].every((P) => P.eng && P.eng.errs === 0 && P.eng.B.dc > 500), '　四位隊員的傷害都由服務算出來，引擎沒有錯誤', [...R.room.P.values()].map((P) => P.eng && [P.eng.errs, P.eng.lastErr, P.eng.B.dc]))
    ok(R.bots.every((b) => b.errs === 0 && b.B.bad === 0), '　用戶端沒有錯誤、沒有簽章不符', R.bots.map((b) => [b.errs, b.lastErr, b.B.bad]))
    ok(hp / n < 0.04 && pos / n < 25, `　畫面和服務一致：生命平均差 ${(hp / n * 100).toFixed(1)}%、位置平均差 ${(pos / n).toFixed(1)}`)
    ok(R.bots.every((b, s) => JSON.stringify(b.B.log) === JSON.stringify(eng(R, s).B.log) && b.B.log.length >= 9), '　成長卡：服務與用戶端的紀錄完全相同', R.bots.map((b, s) => [b.B.log.length, eng(R, s).B.log.length]))
    if (soul) ok([0, 1, 2, 3].every((s) => eng(R, s).nf === soul && R.bots[s].G.p.maxHp === eng(R, s).G.p.maxHp), '　魂魄入體：最大生命兩邊相同')
    cls.forEach((c) => seen.add(c))
}
ok(all.every((c) => seen.has(c)), `全部 ${all.length} 個職業都實際打過`, all.filter((c) => !seen.has(c)))

// ② 用戶端送的數字不算數
{
    const R = new Rig({ hpMul: 1 }); R.fight(); R.run(3)
    const e = eng(R, 0), S = R.room.B.S, bad0 = R.room.bad, hp0 = S.hp, dc0 = e.B.dc, x0 = e.G.p.x, y0 = e.G.p.y
    R.cut.add(0); let q = e.sq + 1000
    // 外層封包自稱超大傷害、輸入自稱瞬間移動
    R.room.msg(inp(R, 0, [q++, R.room.B.t, -x0 * 3 - 500, y0, 0, 1, e.dN, 0, 0, 0, 0, 99])); R.run(0.5)
    ok(Math.hypot(e.G.p.x - x0, e.G.p.y - y0) < 200, '瞬間移動的輸入：角色只以正常速度移動', [x0, e.G.p.x])
    ok(e.B.dc - dc0 < 20000 && hp0 - S.hp < S.mx * 0.2, '封包裡自稱的傷害不算：只有服務算的傷害', [dc0, e.B.dc, hp0, S.hp])
    const d0 = e.dN; let dash = 0; const od = e.H.dash; e.H.dash = () => { const b = e.G.p.dashCd <= 0; od(); if (b && e.G.p.dashCd > 0) dash++ }
    for (let i = 1; i <= 40; i++) { R.room.msg(inp(R, 0, [q++, R.room.B.t, e.G.p.x, e.G.p.y, 0, 0, d0 + i, 0, R.room.B.t, 0, 0, 99])); R.run(0.05) }
    ok(dash >= 1 && dash <= 3, `2 秒內要求閃避 40 次：依冷卻只發動 ${dash} 次`, dash)
    // 重播、別人的金鑰、錯誤的房間金鑰、過大與亂碼
    const old = inp(R, 0, [1, R.room.B.t, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), rx = R.room.rx; R.room.msg(old); ok(R.room.rx === rx, '重播舊的輸入：不接受')
    const b1 = R.room.bad, s1 = eng(R, 1).sq; R.room.msg(inp(R, 1, [9e15, R.room.B.t, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], SK(0))); ok(R.room.bad === b1 + 1 && eng(R, 1).sq === s1, '隊友用自己的金鑰冒充別人的輸入：不接受')
    R.room.msg(inp(R, 0, [q++, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], SK(0), 'cd'.repeat(32))); ok(R.room.bad === b1 + 2, '不是這一隊的人送的封包：不接受')
    for (const x of ['', 'x', '{}', '~', 'a'.repeat(LIM.bytes + 5)]) R.room.msg(Buffer.from(x))
    const n0 = R.room.rx; for (const a of [[q++], [q++, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [q++, 'a', {}, [], 0, 0, 0, 0, 0, 0, 0, 0], [q++, 1e999, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]]) R.room.msg(inp(R, 0, a))
    ok(R.room.rx === n0, '格式不對的輸入：不接受'); R.run(1.1)
    const n1 = R.room.rx; for (let i = 0; i < 200; i++) R.room.msg(inp(R, 0, [q++, R.room.B.t, 0, 0, 0, 0, d0 + 40, 0, 0, 0, 0, 99])); ok(R.room.rx - n1 <= LIM.inPerS, `一秒內送 200 個輸入：最多處理 ${LIM.inPerS} 個`, R.room.rx - n1)
    // 隊友冒充服務
    const b = R.bots[1], f = JSON.parse(R.last.toString().slice(2 + 64)); f.q += 1e6; f.S.hp = 1; const body = JSON.stringify(f), S0 = b.B.S.hp, bd = b.B.bad
    b.msg('r/' + R.tk + '/s', Buffer.from('~4' + [0, 1, 2, 3].map(() => hm(SK(0), 'v|' + body)).join('') + body)); b.msg('r/' + R.tk + '/s', Buffer.from(hm(KEY, 's|' + body) + body))
    ok(b.B.S.hp === S0 && b.B.bad === bd + 1, '隊友冒充服務送戰況（自己的金鑰、房間金鑰）：用戶端都不接受')
    const q0 = b.B.rq; b.msg('r/' + R.tk + '/s', R.last); ok(b.B.rq === q0 || b.B.rq === f.q - 1e6, '重播舊的戰況：不倒退')
}

// ③ 離線與重新連線
{
    const R = new Rig({ hpMul: 3, e: 12 }); R.fight(); R.run(2)
    R.cut.add(3); R.run(2); const e = eng(R, 3), d0 = e.B.dc; ok(R.room.pos(3).on, '離線 2 秒：仍在場（王可以打他）')
    R.run(6); const d1 = e.B.dc; R.run(4); ok(!R.room.pos(3).on && e.B.dc === d1 && d1 >= d0, '離線超過 6 秒：不再點名，也不再造成傷害')
    ok(!R.room.done, '其他隊員照常戰鬥')
    // 重新整理頁面：全新的用戶端接回同一場
    const cards = e.B.log.length; R.cut.delete(3); R.bots[3] = R.bot(3, R.room.B.t); R.run(1.5)
    ok(e.G.p.dead > 0 && R.bots[3].G.p.dead > 0, '回來時是倒地狀態（等隊友救援）', [e.G.p.dead, R.bots[3].G.p.dead])
    ok(R.bots[3].B.log.length === cards && cards >= 9, '重新整理後成長卡依服務的紀錄補齊', [R.bots[3].B.log.length, cards])
    const up = R.run(40, () => !e.G.p.dead || R.room.done); ok(up && !R.room.done && R.run(1.5) && !R.bots[3].G.p.dead === !e.G.p.dead, '被救起來後兩邊都站著', [e.G.p.dead, R.bots[3].G.p.dead, R.room.done])
}

// ④ 服務重新啟動：從檢查點接回
{
    const R = new Rig({ boss: 'lichlord', hpMul: 0.4, e: 12, soul: 'gking' }); R.fight(); R.run(6)
    const a = R.room.B.S, dc = [0, 1, 2, 3].map((s) => eng(R, s).B.dc), mh = [0, 1, 2, 3].map((s) => eng(R, s).G.p.maxHp), dmg = [0, 1, 2, 3].map((s) => JSON.stringify(eng(R, s).G.st)), hp = a.hp, t = a.t
    const ck = R.restart(), b = R.room.B.S
    ok(b.hp === hp && b.t === t && b.ph === a.ph, '王的生命、時間、階段接續', [hp, b.hp])
    ok([0, 1, 2, 3].every((s) => eng(R, s).B.dc === dc[s] && eng(R, s).G.p.maxHp === mh[s] && JSON.stringify(eng(R, s).G.st) === dmg[s]), '每位隊員的累計傷害、最大生命、能力值接續', [mh, [0, 1, 2, 3].map((s) => eng(R, s).G.p.maxHp)])
    ok(!JSON.stringify(ck).includes('undefined') && JSON.stringify(ck).length < 200000, `檢查點大小 ${JSON.stringify(ck).length} 位元組`)
    ok(R.run(400, () => R.room.done && R.bots.every((x) => x.B.ended)) && R.bots.every((x) => x.B.res === R.room.done.res && x.errs === 0), '接回後用戶端不用重新整理就打完', R.room.done)
}

// ⑤ 時限：沒有人攻擊，時間到就是失敗（服務自己判定）
{
    const R = new Rig({ hpMul: 50, limit: 40, cls: ['knight', 'archer'] }); R.run(300, () => { for (const P of R.room.P.values()) if (P.eng) P.eng.G.p.god = 1; return R.room.done })
    ok(R.room.done && R.room.done.res === 'fail', `時限到：失敗（${R.room.done && R.room.done.why}）`, R.room.done)
}
console.log(`\n${pass} 通過, ${fail} 失敗`); process.exit(fail ? 1 : 0)
