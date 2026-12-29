// 四人團本合作機制（P1-05）：設定表、每個機制的人數與失敗／挽回規則、火力跳不過、退回開關、用戶端與伺服器同一份、檢查點接回。
//   node tools/test-p1-r-raid.mjs　（不開埠、不連網路）
import fs from 'node:fs'
import { Room, loadSrcOnce } from './raidsrv/room.mjs'
import { Rig } from './raidsrv/rig.mjs'
import { fight } from './sim-raid.mjs'
import { bootGame } from './raidsrv/engine.mjs'
import { sampleSave } from './raidsrv/sample.mjs'
let pass = 0, fail = 0
const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 400))) }
const RS = loadSrcOnce(), RAID = new URL('../src/raid.js', import.meta.url), src = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8')

// ── 場景：直接擺好隊員的位置與狀態，推進戰鬥模擬
function scene(boss, n, ph, set) {
    const D = { ...RS.BOSSES[boss], pzCap: 100 }; if (set !== undefined) { RS.setCoop(boss, set); D.cp = RS.BOSSES[boss].cp; RS.setCoop(boss, undefined) }
    const M = Array.from({ length: n }, (_, s) => ({ x: 380 - s * 20, y: 240, on: true, near: true, down: false, pick: false, dc: 0, dv: 0, adc: {} }))
    const B = { D, me: -1, slots: M.map((_, s) => s), n0: n, t: 40, t0: 0, limit: 480, S: null, ents: { get: () => null } }
    const sim = RS.create({ clamp: (v, a, b) => Math.max(a, Math.min(b, v)), rnd: (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a)), dirOf: () => 0, pos: (s) => M[s], dn: () => 0 })
    sim.bind(B); const S = B.S = sim.simNew()
    Object.assign(S, { ph, pz: 30, a: { k: 'move', t: 0 }, x: 0, y: 0 }); S.cd.atk = 1e9; S.cd.bomb = 1e9; S.cd.add = 1e9; S.cd.env = 1e9; S.cd.fl = 1e9; S.cd.mech = 1e9
    if (ph === 3 && D.kit) S.fm = 2
    const W = { S, M, B, sim, D, evs: [], step(sec, f) { for (let t = 0; t < sec - 1e-6; t += 0.05) { if (f) f(W); B.t += 0.05; sim.sim(0.05); for (const v of S.ev) if (!W.seen.has(v[0])) { W.seen.add(v[0]); W.evs.push(v) } } return W }, seen: new Set(), at(s, x, y) { M[s].x = x; M[s].y = y }, mech() { S.cd.mech = 0; W.step(0.05); return S.m }, res(k) { return W.evs.filter((v) => v[2] === k) }, floor() { S.hp = 1; W.step(0.05); return S.hp / S.mx } }
    return W
}
const others = (W, s) => W.B.slots.filter((q) => q !== s)

// ① 沒動到的東西：生命、傷害、倒地額度、復活、時限後的最終狂暴
{
    const g = RS.BOSSES.gobking, l = RS.BOSSES.lichlord
    ok(JSON.stringify([g.hp, g.dmg, g.touch, g.addHp, g.deaths, g.revive, g.atkCd, g.spd, g.ot]) === '[[0,86000,172000,258000,344000],[0,40,54,70],[0,18,26,34],[520,1900],8,0.3,[0,3.3,2.8,2.4],[0,80,90,98],{"warn":3,"gap":4.5,"max":14}]', '哥布林王：生命、傷害、出手間隔、倒地額度 8 次、復活 30% 都沒變')
    ok(JSON.stringify([l.hp, l.dmg, l.deaths, l.revive, l.atkCd, l.spd, l.need, l.burn, l.brLife]) === '[[0,125000,250000,375000,500000],[0,54,66,80],8,0.3,[0,3.4,3,2.6],[0,62,104,112],[0,2,2,4],18,[0,30,30,22,14]]', '巫妖王：生命、傷害、倒地額度 8 次、機制次數、魂燈秒數都沒變')
    const r = src('src/raid.js'), i = r.indexOf("k === 'okl'")
    ok((r.match(/trueKill\(\)/g) || []).length === 2 && i > 0 && r.indexOf('trueKill()', i) - i < 600, '直接倒地只有原本的時限最終狂暴（沒有新增必死招式）')
    const pct = [...r.matchAll(/trueHit\((0\.\d+)( \+ 0\.3 \* n)?\)/g)].map((m) => m[1]).sort().join()
    ok(pct === '0.01,0.025,0.045,0.05,0.1,0.12,0.3,0.45,0.45,0.5,0.55', '機制失敗的傷害比例和修改前相同', pct)
    ok(!/BOSSES = \{|need: \[null/.test(r) && Object.keys(RS.COOP).join() === 'gobking,lichlord', '用戶端沒有另一份規則：設定只在 raidsim.js 的 COOP')
}

// ② 鎖鏈：三人以上要兩個人分工
for (const n of [3, 4]) {
    const W = scene('gobking', n, 2), m = W.mech(); ok(m && m.k === 'chain' && Array.isArray(m.st), `${n} 人：第二階段先放鎖鏈，而且有鎖樁`, m)
    const [a, b] = others(W, m.s), st = m.st; ok(RS.ed(st[0], st[1], m.x, m.y) > 82 + RS.POST_R && Math.hypot(st[0], st[1] / 0.7) < W.S.R, '　鎖樁在場內，而且一個人站不到兩邊', st)
    for (const q of others(W, m.s)) W.at(q, 0, -400)
    W.at(a, m.x, m.y); W.step(3); ok(W.S.m && W.S.m.pr === 0, '　只有人解鎖、沒人站樁：進度不動')
    W.at(a, st[0], st[1]); W.step(1); ok(W.S.m && W.S.m.pr === 0 && W.S.m.st[2] === a + 1, '　只有人站樁、沒人解鎖：進度不動')
    W.at(b, m.x, m.y); W.S.en = 3; W.step(2.6); ok(!W.S.m && W.S.cs === 1 && W.res('chx').at(-1)[4] === 1, '　兩個人同時就位約 2.4 秒：解開', [W.S.m, W.S.cs])
    ok(W.S.en === 3 - RS.COOP.gobking.calm, `　完成核心機制：狂暴退 ${RS.COOP.gobking.calm} 層`, W.S.en)
}
{
    let W = scene('gobking', 2, 2), m = W.mech(); ok(m.k === 'chain' && !m.st, '兩人隊：沒有鎖樁，一位隊友就能解開'); W.at(1 - m.s, m.x, m.y); W.step(2.6); ok(!W.S.m && W.S.cs === 1, '　兩人隊解開鎖鏈')
    W = scene('gobking', 4, 2); m = W.mech(); const [a, b, c] = others(W, m.s); W.M[b].down = W.M[c].down = true; W.at(a, m.x, m.y); W.step(2.8); ok(!W.S.m && W.S.cs === 1, '進行中有兩位隊友倒下：鎖樁取消，剩下的人仍解得開（可以挽回）')
    W = scene('gobking', 4, 2); m = W.mech(); for (const q of others(W, m.s)) W.at(q, 0, -400); W.step(RS.COOP.gobking.win.chain + 0.2); ok(!W.S.m && W.S.en === 1 && W.S.cf === 1 && !W.S.res, '時間到沒解開：狂暴 +1、王繼續打，不會直接失敗', [W.S.en, W.S.cf])
}

// ③ 集合分攤、分散、符文石
{
    let W = scene('gobking', 4, 1), m = W.mech(); ok(m.k === 'stk', '第一階段先放集合分攤'); const [a, b, c] = others(W, m.s)
    W.at(a, W.M[m.s].x, W.M[m.s].y); W.at(b, 0, -400); W.at(c, 0, -400); W.step(RS.COOP.gobking.win.stk + 0.1); ok(W.S.en === 1 && !W.S.cs, '四人只有兩人進圈：失敗')
    W.S.cd.mech = 1e9; W.S.a = { k: 'move', t: 0 }; W.step(0.1); m = W.mech(); for (const q of others(W, m.s)) W.at(q, W.M[m.s].x, W.M[m.s].y); W.step(RS.COOP.gobking.win.stk + 0.1); ok(W.S.cs === 1 && W.S.vu === 1, '全員進圈：成功、王虛弱')
    W.S.vu = 0; W.S.a = { k: 'move', t: 0 }; m = W.mech(); ok(m.k === 'spread', '同一階段的第二個核心機制是分散（一定會出現）', m)
    W.at(0, 300, 0); W.at(1, 310, 0); W.at(2, -300, 0); W.at(3, 0, 300); W.S.en = 0; W.step(4.3); ok(W.S.en === 0 && W.S.cs === 1, '只有一對隊友重疊：不罰，但也不算完成（要重做一次）', [W.S.en, W.S.cs]); W.S.a = { k: 'move', t: 0 }; W.S.cf = 0; W.mech(); W.at(2, 305, 0); W.step(4.3); ok(W.S.en === 1 && W.S.cs === 1, '三個人擠在一起：失敗，狂暴 +1', W.S.en); W.at(2, -300, 0)
    W.S.a = { k: 'move', t: 0 }; W.mech(); W.at(1, 0, -300); W.step(4.3); ok(W.S.cs === 2 && W.S.ok === 1, '全員分開：成功，這個階段的機制完成')
    W = scene('gobking', 4, 1, null); W.S.ok = 1; W.S.mi = 0; W.D.mech = [[], ['spread'], [], []]; W.mech(); W.at(0, 300, 0); W.at(1, 310, 0); W.at(2, -300, 0); W.at(3, 0, 300); W.step(4.3); ok(W.S.en === 0, '（關閉設定時）一對重疊不算失敗，和修改前相同')
    W = scene('gobking', 4, 3); W.S.cs = 1; m = W.mech(); ok(m.k === 'rune' && m.pl.length === 4, '第三階段的最後一個核心是符文石，四人四塊', m)
    for (const q of [1, 2, 3]) W.M[q].down = true; W.at(0, m.pl[0][0], m.pl[0][1]); W.step(4); ok(W.S.m && W.S.m.pl.length === 2 && W.S.m.hd === 0, '三人倒下：符文石最少留兩塊，一個人打斷不了')
    W.M[1].down = false; W.at(1, W.S.m.pl[1][0], W.S.m.pl[1][1]); W.step(1.6); ok(!W.S.m && W.S.ok === 1, '救起一位隊友、兩人站滿：打斷咆哮（可以挽回）')
}

// ④ 只剩一個人站著：先救人
for (const boss of ['gobking', 'lichlord']) {
    let W = scene(boss, 3, 1); W.M[1].down = W.M[2].down = true; W.mech(); ok(!W.S.m && W.S.cd.mech > 1 && W.sim.short(), `${boss}：只剩一個人站著，王不放機制`); W.step(1); W.M[1].down = false; W.S.cd.mech = 0; W.step(0.1); ok(!!W.S.m, '　救起一位之後，機制照常開始')
    W = scene(boss, 2, 1); W.M[1].on = W.M[1].near = false; W.mech(); ok(!!W.S.m, '　隊友真的離開（場上只剩一人）：照原本的規則，不會停住')
}

// ⑤ 失敗與挽回：失敗兩次抵一次，但至少要成功一次
{
    const W = scene('gobking', 4, 1), S = W.S, bad = () => { S.a = { k: 'move', t: 0 }; S.vu = 0; const m = W.mech(); for (const q of W.B.slots) W.at(q, q * 5, m.k === 'spread' ? 0 : -400 + q * 260); W.step(RS.COOP.gobking.win.stk + 0.1) }
    bad(); ok(S.cf === 1 && /0\/2/.test(W.sim.coreTx(S)), '失敗一次：還沒有進度', W.sim.coreTx(S)); bad(); ok(/分散 1\/2/.test(W.sim.coreTx(S)) && !S.ok, '失敗兩次：抵一次，換下一個機制', W.sim.coreTx(S))
    for (let i = 0; i < 6; i++) bad(); ok(!S.ok, '再怎麼失敗都不會自動過關：至少要成功一次', [S.cs, S.cf]); ok(S.en === 8, '狂暴最多 8 層（和修改前相同）', S.en)
}

// ⑥ 火力跳不過：生命停在分段；每個機制都真的出現
for (const n of [2, 3, 4]) {
    const W = scene('gobking', n, 1), a = W.floor(); W.S.cs = 1; const b = W.floor(); ok(Math.abs(a - 0.89) < 0.01 && Math.abs(b - 0.78) < 0.01, `${n} 人：第一階段分成兩段（${(a * 100).toFixed(0)}%、${(b * 100).toFixed(0)}%）`, [a, b])
    const r = Array.from({ length: 5 }, () => fight(RAID, { boss: 'gobking', n, dps: 400000, skill: 1 })), need = n === 2 ? 5 : 6
    ok(r.every((x) => x.res === 'win' && x.mc[1] >= 2 && x.mc[2] >= 2 && x.mc[3] >= (n === 2 ? 1 : 2)), `　全隊每秒 40 萬輸出也要完成 ${need} 次機制（最快 ${Math.round(Math.min(...r.map((x) => x.fight)))} 秒有效戰鬥）`, r.map((x) => [x.res, x.mc]))
    const o = Array.from({ length: 5 }, () => fight(RAID, { boss: 'gobking', n, dps: 400000, skill: 1 }, { gobking: { cp: null } })); ok(Math.min(...r.map((x) => x.fight)) > 1.5 * Math.max(...o.map((x) => x.fight)), `　修改前同樣的隊伍最慢只要 ${Math.round(Math.max(...o.map((x) => x.fight)))} 秒`)
}

// ⑦ 四盞魂燈：第四盞要有隊友守燈
{
    const run = (n, guards, set, down = 0) => {
        const W = scene('lichlord', n, 3, set), LK = W.sim.LK, S = W.S, br = [0, 1, 2, 3].map(LK.brPos); S.L = [0, 0, 0, 0]; S.br = [W.B.t + 60, W.B.t + 60, W.B.t + 60, 0]
        for (let q = 0; q < n; q++) W.at(q, 0, 0); W.at(0, br[3][0], br[3][1]); for (let g = 0; g < guards; g++) W.at(g + 1, br[g][0], br[g][1]); for (let g = 0; g < down; g++) W.M[n - 1 - g].down = true
        W.step(2); return { ok: S.ok, bw: S.bw || 0, W }
    }
    { const W = scene('lichlord', 2, 1); W.M[1].down = true; W.mech(); ok(!!W.S.m && !W.sim.short(), '2 人：隊友倒下時機制照常開始（維持修改前的規則）') }
    for (const [n, g] of [[4, 3], [3, 2], [2, 1]]) {
        const a = run(n, g - 1), b = run(n, g); ok(!a.ok && a.bw === 1, `${n} 人：守燈的隊友少一位，第四盞點不亮（提示還差 1 位）`, [a.ok, a.bw]); ok(b.ok === 1 && b.W.S.vu === 1, `${n} 人：${g} 位隊友守燈，四盞同時亮起、死神重創`, [b.ok, b.bw])
    }
    { const a = run(4, 2); a.W.at(3, a.W.sim.LK.brPos(2)[0], a.W.sim.LK.brPos(2)[1]); a.W.step(0.3); ok(a.W.S.ok === 1, '等到隊友就位：立刻點亮（不用重來）') }
    ok(run(4, 1, undefined, 2).ok === 1, '四人隊有兩人倒下：剩下的那位隊友守燈就能點亮（可以挽回）')
    ok(run(4, 0, null).ok === 1, '（關閉設定時）一個人就能點亮四盞，和修改前相同')
    const W = scene('lichlord', 4, 3), r3 = RS.COOP.lichlord.rush; W.S.cs = 0; W.S.cd.mech = 12; W.floor(); ok(W.S.gt === 1 && r3 >= 3 && W.S.cd.mech <= r3 && W.S.cd.mech > r3 - 0.2, `第三型態打不動時，隔 ${r3} 秒再放機制（留時間給守燈的人）`, W.S.cd.mech)
    const V = scene('lichlord', 4, 2); V.S.cd.mech = 12; V.floor(); ok(V.S.gt === 1 && V.S.cd.mech <= 2, '其他型態照舊：打不動就很快再放一次核心機制')
}

{ // 會配合的隊伍不會因為守燈而卡在第三型態（火力再高也一樣）
    for (const n of [2, 3, 4]) { const r = Array.from({ length: 6 }, () => fight(RAID, { boss: 'lichlord', n, dps: 100000, skill: 1 })); ok(r.every((x) => x.res === 'win' && x.p[2] < 200), `巫妖王 ${n} 人：照機制走都能點亮四盞（第三型態 ${r.map((x) => Math.round(x.p[2])).join('、')} 秒）`, r.map((x) => [x.res, x.p])) }
}

// ⑦之一 依開場人數（P1-05E）：少人不能比較容易，但仍打得完；隊友中途離開不會變難、不會卡住
{
    const G = RS.COOP.gobking, L = RS.COOP.lichlord, sum = (a) => a.reduce((x, y) => x + y, 0)
    ok(sum(G.need[2]) >= sum(G.need[4]) && sum(L.need[2]) > sum(L.need[4]) && sum(L.need[3]) > sum(L.need[4]), '兩、三人隊要完成的機制次數不比四人隊少', [G.need, L.need])
    ok(/各要破解三次機制，四人隊兩次/.test(L.tips.join()) && L.need[2][1] === 3 && L.need[3][2] === 3 && L.need[4][1] === 2 && L.need[4][2] === 2 && G.need[2][2] === G.need[4][2] + 1 && /第二階段要多解一次/.test(G.tips.join()), '入口說明的次數和實際規則相同')
    ok(G.need[2][1] === 2, '哥布林王兩人隊：集合分攤不加次數（每次兩人各扣一半生命，連續三次會直接倒下）')
    for (const [boss, n, ph, t] of [['lichlord', 2, 1, 3], ['lichlord', 3, 2, 3], ['lichlord', 4, 1, 2], ['gobking', 2, 2, 3], ['gobking', 4, 2, 2]]) {
        const W = scene(boss, n, ph); W.S.cs = 1; ok(W.sim.coreTx(W.S).endsWith(` 1/${t}`), `${boss} ${n} 人第 ${ph} 階段：畫面顯示要完成 ${t} 次`, W.sim.coreTx(W.S))
        const f0 = W.floor(); for (let q = 1; q < n; q++) W.M[q].on = W.M[q].near = false; W.step(0.1); ok(W.sim.coreTx(W.S).endsWith(` 1/${t}`) && W.floor() === f0, '　隊友離開後：次數與血條分段照開場人數，不會突然變多', [f0, W.floor()])
    }
    for (const n of [2, 3, 4]) { // 第三型態：隊友全部斷線（60 秒內）或真的離開，剩下的人都點得亮
        for (const near of [true, false]) { const W = scene('lichlord', n, 3), S = W.S, br = [0, 1, 2, 3].map(W.sim.LK.brPos); S.L = [0, 0, 0, 0]; S.br = [W.B.t + 60, W.B.t + 60, W.B.t + 60, 0]; W.at(0, br[3][0], br[3][1]); for (let q = 1; q < n; q++) { W.M[q].on = false; W.M[q].near = near } W.step(2); ok(S.ok === 1, `${n} 人隊只剩一人在線（隊友${near ? '剛斷線' : '已離開'}）：第四盞點得亮`, S.bw) }
    }
    const b = [2, 3, 4].map((n) => RS.brSec(RS.BOSSES.lichlord, n)); ok(b[0] >= b[1] && b[1] >= b[2], '隊友離開時，祭壇的魂燈不會燒得更快', b)
    ok(RS.BOSSES.gobking.rec[1] === '一轉 JOB 50、紫色武器 +8、紫色防具 +7' && RS.BOSSES.lichlord.rec[1] === '二轉 JOB 20、紫色武器 +9、紫色防具 +8', '入口顯示的建議裝備')
    // 建議裝備不是入場條件：用戶端只有顯示用到 rec；伺服器的入場檢查沒有讀裝備或強化等級
    const c = src('src/raid.js'), used = [...c.matchAll(/\.rec\b[^\n]{0,40}/g)].map((m) => m[0]); ok(used.length && used.every((t) => /^\.rec(\b \?|\[\d\])/.test(t)), '用戶端：建議裝備只用來顯示', used)
    const q = src('supabase/schema.sql').replace(/\r/g, ''), fn = (f) => { const i = q.lastIndexOf(`function public.${f}(`); return q.slice(i, q.indexOf('\nend $$;', i) > 0 ? Math.min(q.indexOf('\nend $$;', i), q.indexOf('\n$$;', i) > 0 ? q.indexOf('\n$$;', i) : 1e9) : i).replace(/--.*$/gm, '') }
    for (const f of ['_raid_need', '_raid_enter', 'raid_create', 'raid_join', 'raid_match', 'raid_start', '_raid_go']) ok(fn(f).length > 80 && !/'eq'|'job'|'e'\)|enh|gear/.test(fn(f)), `伺服器 ${f}：沒有裝備、強化或 JOB 的硬性條件`, [fn(f).length, (fn(f).match(/'eq'|'job'|'e'\)|enh|gear/) || [])[0]])
}

// ⑦之二 魂燈明暗、離魂、守燈的收穫（P1-05C）
{
    const C = RS.COOP.lichlord, G = C.glow, W = scene('lichlord', 4, 2), S = W.S, LK = W.sim.LK, bk = (...a) => W.sim.bossK(...a)
    const scale = (right) => { S.a = { k: 'move', t: 0 }; S.vu = 0; S.m = null; S.mi = 0; W.D.core = ['', 'orb', 'scale', 'lamp']; const m = W.mech(); m.fl = 0; W.at(S.L[0] < 0 ? 0 : S.L[0], 0, 0); W.step(0.1); S.L[3] = 0; for (const k in m.mk) { if (+k === S.L[0]) continue; const inL = (m.mk[k] === 1) === right; W.at(+k, inL ? S.L[1] + 10 : S.L[1] + 330, S.L[2]) } W.step(6.7); return m }
    S.L = [0, 0, 0, 0]; W.at(0, 0, 0)
    ok(G.k[1] === 0.5 && G.r[1] === W.D.LR && bk(0, 0) === 0.5 && bk(1, 0) === 1.6 && Math.abs(bk(0, 1) - 0.15) < 1e-9, '平穩時和修改前相同：燈光下 ×0.5、虛弱 ×1.6、幽體 ×0.15、光照 200')
    let m = scale(true); ok(m.k === 'scale' && S.lg === 1 && bk(0, 0) === G.k[2] && LK.lr(S) === G.r[2] && G.k[2] > 0.5, `魂秤成功：燈火熾亮（傷害 ×${G.k[2]}、光照 ${G.r[2]}）`, [m.k, S.lg]); ok(!Object.keys(S.sl).length, '　沒有人離魂')
    S.cs = 0; S.ok = 0; scale(false); const lost = Object.keys(S.sl).map(Number); ok(S.lg === 0 && lost.length >= 1, '魂秤失敗：暗一階，站錯的人離魂', [S.lg, S.sl])
    const s0 = lost[0], q = S.sl[s0], o = W.M[s0]; ok(Math.hypot(q[0], q[1] / 0.7) < W.D.R - 40 && RS.ed(q[0], q[1], o.x, o.y) > C.soul.r, '　魂魄在場內、離本人有一段距離', [q, o])
    ok(Math.abs(bk(0, 0, s0) - 0.5 * C.soul.k) < 1e-9 && bk(0, 0, W.B.slots.find((x) => !lost.includes(x)) ?? 9) === 0.5, `　只有離魂的人傷害 ×${C.soul.k}，別人不受影響`)
    { S.a = { k: 'move', t: 0 }; S.arm = 0; const h0 = S.hp; S.pl[s0].dc = W.M[s0].dc; W.M[s0].dc += 1000; W.at(S.L[0], S.x, S.y); W.step(0.05); ok(Math.abs(h0 - S.hp - 1000 * bk(0, 0, s0)) < 1, '　王實際扣的血照離魂的倍率算', h0 - S.hp) }
    if (S.sl[s0]) { const h = W.B.slots.find((x) => x !== s0 && x !== S.L[0]); const mp = S.pl[h].mp; W.at(h, S.sl[s0][0], S.sl[s0][1]); W.step(0.1); ok(!S.sl[s0] && S.pl[h].mp > mp && W.res('slx').at(-1)[4] === h, '隊友碰到魂魄：立刻回來，記一次合作') } else ok(false, '魂魄太早回來')
    S.cs = 0; S.ok = 0; scale(false); scale(false); ok(S.lg === -1 && bk(0, 0) === G.k[0] && LK.lr(S) === G.r[0], `再失敗：燈火黯淡（傷害 ×${G.k[0]}、光照 ${G.r[0]}），最多暗到這裡`, S.lg)
    const n = Object.keys(S.sl).length; W.S.a = { k: 'move', t: 0 }; for (const x of W.B.slots) W.at(x, 0, 0); for (const k in S.sl) S.sl[k][0] = 500; W.step(C.soul.dur + 0.2); ok(n > 0 && !Object.keys(S.sl).length, `沒人撿：${C.soul.dur} 秒後自己回來（不會永久）`, [n, S.sl])
    S.cs = 0; S.ok = 0; scale(true); ok(S.lg === 0, '破解下一次機制就恢復一階（可以補救）', S.lg)
    const Z = scene('lichlord', 4, 2, null); Z.S.lg = -1; ok(Z.sim.bossK(0, 0) === 0.5 && Z.sim.LK.lr({ ...Z.S, L: [0, 0, 0, 0] }) === 200, '（關閉設定時）明暗不影響傷害與光照，和修改前相同')
}
{
    const C = RS.COOP.lichlord, V = scene('lichlord', 4, 3), S = V.S, L = V.sim.LK; S.L = [0, 0, 0, 0]
    V.step(0.05); S.m = { k: 'night', t0: S.t, t1: S.t + 0.05 }; V.at(0, 0, 0); V.at(1, 400, 0); V.at(2, 20, 0); V.at(3, 30, 0); V.step(0.1); ok(Object.keys(S.sl).join() === '1', '永夜沒躲進光裡的人也會離魂', S.sl)
    V.M[1].down = true; V.step(0.1); ok(!S.sl[1], '倒地的人不會帶著離魂起來')
    ok(L.nLit(S) === 0, '一開始沒有亮著的祭壇'); S.br = [V.B.t + 50, V.B.t + 50, 0, 0]; ok(L.nLit(S) === 2, '亮著的祭壇數')
    const fl = (lit) => { let a = 0; for (let i = 0; i < 60; i++) { const X = scene('lichlord', 4, 3); X.S.br = lit ? [X.B.t + 50, 0, 0, 0] : [0, 0, 0, 0]; X.S.cd.fl = 0; X.step(0.05); a += X.S.cd.fl } return a / 60 }; const a = fl(false), b = fl(true); ok(a < b * (C.ward.dry + 0.08), `一盞都沒亮：冥河漲得更快（平均 ${a.toFixed(1)} 秒，有亮著的 ${b.toFixed(1)} 秒）`)
    ok(C.ward.heal > 0 && C.ward.heal <= 0.03, '守燈回復的量', C.ward.heal)
}
// ⑦之三 哥布林王：成功後的破綻與時限
{
    const C = RS.COOP.gobking; let W = scene('gobking', 4, 2), m = W.mech(); ok(Math.abs(m.t1 - m.t0 - C.win.chain) < 1e-6 && C.win.chain > 9, `鎖鏈的時限 ${C.win.chain} 秒（要兩個人分工）`)
    const [a, b] = others(W, m.s); W.at(a, m.st[0], m.st[1]); W.at(b, m.x, m.y); W.step(3); ok(!W.S.m && W.S.vu === 1 && W.S.a.k === 'stun' && W.S.a.dur <= C.gap.chain, `解開鎖鏈：王露出 ${C.gap.chain} 秒破綻`, W.S.a)
    W = scene('gobking', 4, 2); W.S.cs = 1; m = W.mech(); W.at(0, 300, 0); W.at(1, -300, 0); W.at(2, 0, 280); W.at(3, 0, -280); W.step(4.4); ok(m.k === 'spread' && W.S.vu === 1, '正確分散：王露出破綻', [m.k, W.S.vu])
}
// ⑦之四 難度不看玩家：設定只依王與人數，沒有任何勝率、連敗、裝備的輸入
{
    const t = src('src/raidsim.js').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n'), hit = t.match(/winRate|streak|clearRate|勝率|連敗|\bgear\b|\bpower\b|\.job\b|\.eq\b/g)
    ok(!hit, '戰鬥規則裡沒有依勝率、連敗或裝備調整的程式', hit)
    const mk = (q, e) => { const R = new Room({ id: 'x', key: 'ab'.repeat(32), boss: 'lichlord', n: 1, limit: 540, grace: 140, el: 0, mem: [{ s: 0, n: 'a', c: 'knight', sk: 'a'.repeat(64), save: sampleSave('knight', q, e), un: [], soul: null, left: false }] }); return JSON.stringify([R.B.D, R.B.S.mx, R.B.S.hp]) }; ok(mk(0, 0) === mk(4, 10), '同一隻王、同樣人數：裝備再強再弱，規則與生命都一樣')
}

// ⑦之五 斷線重連、伺服器重啟：明暗與離魂在狀態裡，純資料可以接回
{
    const W = scene('lichlord', 4, 2), S = W.S; S.lg = -1; S.sl = { 1: [100, 50, W.B.t + 9] }; const T = JSON.parse(JSON.stringify(S)); ok(T.lg === -1 && T.sl[1][0] === 100, '魂燈明暗與魂魄位置可以存進檢查點', [T.lg, T.sl])
    delete S.sl; delete S.lg; W.at(S.L[0] < 0 ? 0 : S.L[0], 0, 0); W.step(0.5); ok(!S.res && W.sim.bossK(0, 0) === 0.5, '舊檢查點沒有這兩個欄位：照平穩處理，不會出錯')
}

// ⑧ 伺服器房間：同一份規則、檢查點接回、封包可以轉 JSON
{
    const R = new Rig({ cls: ['knight', 'archer', 'mage', 'swordsman'], hpMul: 1, q: 4, e: 10 }), S = () => R.room.B.S
    ok(R.room.B.D.cp === RS.COOP.gobking && Object.keys(bootGame({ clock: 0, warn() { } }, () => { }).RAID.BOSSES.gobking.cp.seq[2]).length === 2, '服務的房間與隊員引擎用同一份合作設定')
    const got = R.run(240, () => S().m && S().m.k === 'chain' && S().m.st || R.room.done), s0 = JSON.stringify(S().m && S().m.st && S().m.st.slice(0, 2)); ok(got && !R.room.done, '真正的用戶端隊伍打到第二階段的鎖鏈', R.room.done)
    R.run(0.4); ok(R.bots.every((b) => b.B.S.m && JSON.stringify(b.B.S.m.st.slice(0, 2)) === s0), '四位隊員都看得到同一根鎖樁')
    R.restart(); ok(JSON.stringify(S().m && S().m.st.slice(0, 2)) === s0 && R.room.B.D.cp === RS.COOP.gobking, '服務重新啟動：鎖樁與合作設定接續')
    ok(R.run(500, () => R.room.done && R.bots.every((b) => b.B.ended)) && R.bots.every((b) => b.errs === 0 && b.B.res === R.room.done.res), `打到分出勝負，四位看到同一個結果：${(R.room.done || {}).res}`, [R.room.done, R.bots.map((b) => b.lastErr)])
}
{ const c = src('supabase/launch/cfg-r.sql'); ok(/cv/.test(c) && !/^\s*update/im.test(c.replace(/^--.*$/gm, '')), '部署設定檔：提高最低版本的指令只寫在註解（不會被誤跑）') }
console.log(`\n${pass} 通過, ${fail} 失敗`); process.exit(fail ? 1 : 0)
