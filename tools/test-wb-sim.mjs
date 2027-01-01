// 世界 BOSS「血月古龍」v3（2027-01 全面重整）伺服器模擬的快轉測試：機器人直接餵 WbSim（不經網路）。
//   機器人模型在 tools/worldboss/sim-v3.mjs（會看預警、會倒地、沒有藥水）。改版前後的比較表：node tools/worldboss/sim-v3.mjs
//   node tools/test-wb-sim.mjs [--v]
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { WbSim, SIM_DEF } from './worldboss/wb-sim.mjs'
import { run } from './worldboss/sim-v3.mjs'
const { D, ed } = globalThis.OL_WBDEF
const V = process.argv.includes('--v'), DT = 1 / 8
let seed = 777; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '  ok  ' : 'FAIL  ') + m + (x !== undefined ? '  ' + JSON.stringify(x) : '')) }
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0)
// 小場景：n 個人站在營地，開戰後回傳 { s, feed, tick }。feed(i, o)：第 i 位送一份封包（o：{ dead, dc, ep, pots, x, y, away, ck, ex }）
function mini(n, cfg = {}) {
    const s = new WbSim({ gather: 2, intro: 1, ...cfg }, rnd); let w = 0.1; const sq = []
    for (let i = 0; i < n; i++) { s.wall = 0; s.join(i, { uid: 'u' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50 }); sq.push(0) }
    const st = Array.from({ length: n }, () => ({ dc: [0, 0, 0, 0, 0], dead: 0, ep: 1, x: 0, y: 300 }))
    const feed = (i, o = {}) => { Object.assign(st[i], o); const q = st[i]; return s.input(i, [++sq[i], q.x, q.y, 0, (q.dead ? 4 : 0) | (q.away ? 16 : 0) | 1, q.dead ? 0 : 80, q.dc.slice(), 0, 0, q.ep, q.pots || 0, q.ck || [0, 0], q.ex || [0, q.dead ? 3 : 0, 0, [0, 0, 0]]], w) }
    const tick = (sec = DT, who) => { for (let k = 0; k < Math.round(sec / DT); k++) { w += DT; for (let i = 0; i < n; i++) if (!who || who.includes(i)) feed(i); s.step(DT, w) } }
    while (s.st < D.ST.FIGHT) tick()
    return { s, feed, tick, st, get w() { return w } }
}
const quiet = (s) => { s.cd.rs = 1e9; s.gcdT = 1e9 } // 讓古龍先不出招、不開共鳴（只測單一規則）

console.log('── 數值與速度（創辦人指定的測試基準）')
{
    const C = SIM_DEF
    ok(C.hp12 === 20000000 && Math.round(C.hp12 / 12) === 1666667, '每人對應生命 167 萬（12 人 2,000 萬）', Math.round(C.hp12 / 12))
    ok(C.ph2 === 0.75 && C.ph3 === 0.5, '第二階段 75%、第三階段 50%', [C.ph2, C.ph3])
    ok(C.clash.cd === 65, '龍焰對抗週期 65 秒', C.clash.cd)
    ok(C.spd === 200 && C.spd3 === 256 && C.turn === 6.4, '移動速度與轉身速度＝v2.1 的 200%（100→200、128→256、3.2→6.4）', [C.spd, C.spd3, C.turn])
    ok(['breath', 'quake', 'roar', 'tail', 'wing', 'pounce', 'orb', 'spin'].every((k) => C.cdk[k] === { breath: 19, quake: 23, roar: 26, tail: 8, wing: 11, pounce: 11, orb: 9, spin: 27 }[k] / 2), '每一招的冷卻都是 v2.1 的一半（施招頻率 200%）', C.cdk)
    ok(C.revSec === 30 && C.revHp === 0.5 && C.revInv === 3, '倒地 30 秒自動復活、生命 50%、保護 3 秒', [C.revSec, C.revHp, C.revInv])
    ok(C.wave === 900 && C.limit === 3275, '固定的討伐時間上限不變（一次討伐 15 分鐘）', [C.wave, C.limit])
    const s = new WbSim({ gather: 2, intro: 1 }, rnd); ok(s.hpFor(12) === 2e7 && s.hpFor(6) === 1e7 && s.hpFor(24) === 4e7, '生命依參戰人數等比例（不看戰力）', [s.hpFor(6), s.hpFor(12), s.hpFor(24)])
    s.ph = 1; const d1 = s.dm('claw'); s.ph = 2; const d2 = s.dm('claw'); s.ph = 3; const d3 = s.dm('claw'); ok(d1 < d2 && d2 < d3, '同一招的傷害逐階段升高（第三階段最痛）', [d1, d2, d3])
}

console.log('── 改版前後（同一組機器人餵新舊兩版模擬）')
let Old = null
{
    const tmp = new URL('./worldboss/.wb-sim-old.mjs', import.meta.url)
    try { fs.writeFileSync(tmp, execSync('git show origin/codex:tools/worldboss/wb-sim.mjs', { cwd: new URL('.', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 24 })); Old = (await import(tmp.href)).WbSim } catch (e) { console.log('  （讀不到改版前的模擬：略過比較）') } finally { try { fs.unlinkSync(tmp) } catch {} }
}
const A = run(WbSim, { n: 20, dps: 2900 })
if (Old) {
    const O = run(Old, { n: 20, dps: 2900, old: true, v2: { hp12: 20000000, ph2: 0.75, ph3: 0.5, phK: [1, 0.75, 1.15, 1.45], clash: { cd: 65 } } })
    const rate = (x) => (Object.values(x.st.casts).reduce((a, b) => a + b, 0) - (x.st.casts.dive || 0)) / (x.st.gT / 60)
    const brO = O.st.evs.filter((v) => v[2] === 'br' && v[13] === 1), brN = A.st.evs.filter((v) => v[2] === 'br' && v[13] === 1)
    console.log(`  改版前 ${O.r.res} ${O.r.t} 秒、地面出招 ${rate(O).toFixed(1)}/分　｜　改版後 ${A.r.res} ${A.r.t} 秒、地面出招 ${rate(A).toFixed(1)}/分`)
    ok(rate(A) >= rate(O) * 1.6, '地面出招頻率實際提高到 1.6 倍以上（預警時間不縮，所以不到整整兩倍）', [+rate(O).toFixed(1), +rate(A).toFixed(1)])
    ok(brO.length && brN.length && Math.abs(brN[0][9] - brO[0][9] / 2) < 0.01, '旋轉噴火一圈的時間減半（轉速 200%）', [brO[0] && brO[0][9], brN[0] && brN[0][9]])
    ok(brN.filter((v) => v[8] > 1.2).every((v) => v[8] >= 1.6), '旋轉噴火的蓄力預警沒有縮短（第一圈至少 1.6 秒）', [...new Set(brN.map((v) => v[8]))])
    ok(A.st.turn / A.st.fightT > O.st.turn / O.st.fightT * 1.4 && A.st.dist / A.st.fightT > O.st.dist / O.st.fightT * 1.3, '古龍實際的轉身與移動量明顯變多', [+(O.st.turn / O.st.fightT).toFixed(2), +(A.st.turn / A.st.fightT).toFixed(2), Math.round(O.st.dist / O.st.fightT), Math.round(A.st.dist / A.st.fightT)])
    ok(O.r.res === 'win' && A.r.res === 'win' && A.r.t > O.r.t * 1.2, '同樣的火力，改版後要打更久（弱點與保護讓輸出時間變少）', [O.r.t, A.r.t])
    ok(sum(A.r.rows, (r) => r.downs) > sum(O.r.rows, (r) => r.downs) * 3, '同樣的閃避率，改版後倒地次數大幅增加（壓力實際提高）', [sum(O.r.rows, (r) => r.downs), sum(A.r.rows, (r) => r.downs)])
}

console.log('── 一般隊伍（20 人、每人每秒 2900、閃避率 0.8、做機制）')
{
    const r = A.r, T = r.tel
    console.log(`  ${r.res} ${r.t} 秒　階段 ${r.phT}　斷 ${r.brk}　機制 ${JSON.stringify(T.mech)}　倒地 ${T.dth.n}　保護 ${T.seal} 秒`)
    ok(r.res === 'win' && r.wave === 1 && r.t > 400 && r.t < 900, '正確走位、做機制：第一次討伐（15 分鐘內）打得完，而且不是秒殺', [r.t, r.wave])
    ok(T.mech.rs[0] >= 1 && T.mech.bz[0] >= 1 && T.mech.cl[0] >= 1, '三個階段的機制各至少破解一次才打得完', T.mech)
    ok(r.rows.every((x) => x.tier >= 0 && x.tier <= 3) && r.rows.some((x) => x.tier === 3), '每個人都有等級')
    ok(r.brk.length >= 1 && r.brk.length <= 3 && r.brk.every((i) => i >= 1 && i <= 3), '部位斷裂還在（龍角／龍尾／胸甲；原本的部位寶箱照發）', r.brk)
    ok(Math.abs(sum(r.rows, (x) => x.dmg) + Math.round(r.mx * A.sim.C.clash.hit) * r.clash[0] - r.mx) < r.mx * 0.02, '所有人的有效傷害＋龍焰反噬＝古龍的生命（沒有重複計算）', [Math.round(sum(r.rows, (x) => x.dmg)), r.mx])
    ok(T.v === 3 && T.ph.length === 3 && T.zd.length === 5 && T.open.length === 5 && T.dth.n === sum(r.rows, (x) => x.downs) && T.cls && Object.keys(T.cls).length === 4 && T.dps.length === 4 && T.erMax.length === 7, '營運紀錄：階段時間、各部位有效／免疫傷害、保護時間、機制成敗、死因、侵蝕層數、各職業', Object.keys(T))
    ok(r.rows.every((x) => x.pots === undefined), '結算不帶任何藥水（資料庫不會扣藥水）')
    let overlap = 0; const s2 = run(WbSim, { n: 20, dps: 2900, max: 700, onTick: (sim) => { if (sim.st === D.ST.FIGHT && (sim.mode === 'g' || sim.mode === 's' || sim.mode === 'c') && !sim.jump && sim.b.act !== D.ACT.indexOf('fly')) for (const o of D.OBS) { const d = ed(sim.b.x, sim.b.y, o[0], o[1]); if (d < o[2] + D.BR + 34) overlap = Math.max(overlap, o[2] + D.BR + 34 - d) } } })
    ok(overlap < 1 && s2, '古龍在地面時不會擠進障礙物（玩家不會被夾住）', Math.round(overlap))
}

console.log('── 驗收 ①：高戰力不能靠火力跳過機制')
{
    const x = run(WbSim, { n: 20, dps: 8700, rs: false, bz: false, tap: 0, skill: 0.9 }), T = x.r.tel
    console.log(`  火力 3 倍、不做機制：${x.r.res} ${x.r.t} 秒　階段 ${x.r.phT}　門檻擋下 ${Math.round(T.gate / 1e4)} 萬　機制 ${JSON.stringify(T.mech)}`)
    ok(x.r.res === 'fail', '火力 3 倍但完全不做機制：打不倒', x.r.res)
    ok(T.gate > x.r.mx && x.r.ph <= 2 && x.r.hp > x.r.mx * A.sim.C.ph3, '生命被護鱗門檻擋住：沒破解機制就進不了下一個階段', [x.r.ph, +(x.r.hp / x.r.mx).toFixed(3)])
    const y = run(WbSim, { n: 20, dps: 8700, skill: 0.9 })
    ok(y.r.res === 'win' && y.r.tel.mech.rs[0] >= 1 && y.r.tel.mech.bz[0] >= 1 && y.r.tel.mech.cl[0] >= 1, '同樣的火力做了機制就打得倒——而且每個階段的機制都至少做過一次', [y.r.t, y.r.tel.mech])
}

console.log('── 驗收 ②：不能站樁')
{
    const x = run(WbSim, { n: 20, dps: 2900, still: 20, max: 1500 }), T = x.sim.result().tel
    console.log(`  20 人站著不動：${x.sim.res || '還在打'}　討伐 ${x.sim.wave}　全滅 ${x.sim.wipes}　死因 ${JSON.stringify(T.dth)}`)
    ok(x.sim.wipes >= 3 && x.sim.res !== 'win' && x.sim.ph === 1, '站著不動的隊伍不斷全滅，連第一階段都過不了', [x.sim.wipes, x.sim.ph])
    const h = run(WbSim, { n: 20, dps: 2900, still: 6 }), st = h.r.rows.filter((r) => r.slot >= 14), mv = h.r.rows.filter((r) => r.slot < 14)
    ok(sum(st, (r) => r.downs) / 6 > sum(mv, (r) => r.downs) / 14 * 2.5, '混在隊伍裡站樁的人，倒地次數是其他人的好幾倍', [+(sum(st, (r) => r.downs) / 6).toFixed(1), +(sum(mv, (r) => r.downs) / 14).toFixed(1)])
    ok(sum(st, (r) => r.dth[1]) > 0, '站樁的人有被血月侵蝕疊滿而倒地的', sum(st, (r) => r.dth[1]))
}

console.log('── 驗收 ④：單一弱點，範圍技不重複計算')
{
    const x = run(WbSim, { n: 20, dps: 2900, aoe: true }), T = x.r.tel
    console.log(`  範圍技同時報三處：${x.r.res} ${x.r.t} 秒　有效 ${Math.round(sum(T.zd, (v) => v) / 1e4)} 萬　免疫 ${Math.round(sum(T.imm, (v) => v) / 1e4)} 萬`)
    ok(x.r.t > A.r.t * 0.8, '同一份傷害同時報在頭、身、尾：擊殺時間沒有變成三分之一', [x.r.t, A.r.t])
    ok(sum(T.imm, (v) => v) > sum(T.zd, (v) => v) * 1.5, '另外兩處的傷害都被判定為免疫', [Math.round(sum(T.imm, (v) => v)), Math.round(sum(T.zd, (v) => v))])
    const m = mini(3), s = m.s; quiet(s)
    s.wk = 0; s.wkSh = 0; s.wkT = 1e9; const h0 = s.hp
    s.hit(s.pl.get(0), 1, 5000); s.hit(s.pl.get(0), 2, 5000); ok(s.hp === h0 && s.pl.get(0).imm === 10000, '弱點在龍身時，打龍首、龍尾：古龍不扣血、記成免疫', [h0 - s.hp, s.pl.get(0).imm])
    s.hit(s.pl.get(0), 0, 5000); ok(h0 - s.hp === 5000, '打在弱點上：照實扣血', h0 - s.hp)
    s.hit(s.pl.get(0), 3, 5000); ok(h0 - s.hp === 5000, '舊版頁面的第四個部位不再計算', h0 - s.hp)
    s.wk = 1; m.tick(1); quiet(s); const h1 = s.hp; m.st[1].dc = [3000, 3000, 3000, 0, 0]; m.tick(0.25); ok(Math.round(h1 - s.hp) === 3000, '一份封包同時報三處各 3000：只算弱點那一份', Math.round(h1 - s.hp))
    s.wkT = 0; s.setWk(2); ok(s.wkNow() === -1 && s.snapshot().wk[1] === 2 && s.snapshot().wk[2] > 0, '弱點轉移的瞬間全身沒有弱點（快照帶新的位置與剩餘秒數）', s.snapshot().wk)
    const h2 = s.hp; s.hit(s.pl.get(0), 2, 5000); ok(s.hp === h2, '轉移中打不到'); m.tick(1.2); quiet(s); ok(s.wkNow() === 2, '轉移完成後新的弱點打得到', s.wkNow())
    s.mode = 'a'; ok(s.wkNow() === -1, '升空＝全身保護'); s.mode = 'k'; ok(s.wkNow() === -1, '龍焰對抗中＝全身保護'); s.mode = 'c'; ok(s.wkNow() === 1, '墜地＝龍首弱點'); s.mode = 'g'
    s.rs = { id: 1, t1: s.t + 9, need: 1, p: [[0, 0]] }; ok(s.wkNow() === -1, '月石共鳴進行中＝全身保護'); s.rs = null
    s.heartT = s.t + 5; ok(s.wkNow() === 4, '心臟顯露＝只有心臟打得到'); s.heartT = 0
    m.feed(2, { ex: [0, 0, 0, [700, 800, 900]] }); m.feed(2, { ex: [0, 0, 0, [700, 800, 900]] }); ok(s.pl.get(2).imm === 2400 && s.tel.imm[1] >= 800, '用戶端回報「打在免疫處」的累計：只做紀錄、重送不會多算', [s.pl.get(2).imm, s.tel.imm])
    const f = run(WbSim, { n: 20, dps: 2900, follow: Infinity, blind: true, max: 1000 }); ok(f.sim.res !== 'win' && f.sim.tel.imm.reduce((a, b) => a + b, 0) > f.sim.tel.zd.reduce((a, b) => a + b, 0), '不跟著弱點換位置（各打各的）：大半傷害打在免疫處，一次討伐打不完', [f.sim.res || '還在打', f.sim.wave])
}

console.log('── 藥水霜化（伺服器）與驗收 ⑤')
{
    const x = run(WbSim, { n: 6, dps: 2900, pots: true, max: 200 }), r = x.sim.result()
    ok(r.rows.every((q) => q.pots === undefined), '用戶端回報喝了藥水：伺服器不採計，結算不帶藥水（資料庫扣不到任何一瓶）')
    ok(r.flags.filter((q) => q.kind === 'pot_frost').length === 6 && r.tel.frost === 6, '回報喝藥水的人各留一筆異常紀錄（只記一次）', r.flags.filter((q) => q.kind === 'pot_frost').length)
    ok(x.sim.snapshot().fr === 1, '快照帶藥水霜化的旗標')
    const off = new WbSim({ gather: 2, intro: 1, v2: { frost: 0 } }, rnd); ok(off.C.frost === 0, '藥水霜化可以從資料庫設定關掉（frost: 0；預設開）')
}

console.log('── 倒地與復活、驗收 ⑤ ⑥')
{
    const m = mini(4), s = m.s; quiet(s)
    m.tick(3); m.feed(0, { dead: 1, ex: [5, 1, 0, [0, 0, 0]] }); ok(s.pl.get(0).dead && s.tel.dth[1] === 1 && s.tel.erD[5] === 1, '用戶端回報倒地（原因：血月侵蝕）：伺服器記錄倒地與死因', s.tel.dth)
    const t0 = s.t; m.st[0].dead = 0; m.st[0].ex = null; m.tick(5); ok(s.pl.get(0).dead, '用戶端自己說站起來了：不算，伺服器仍然判定倒地')
    m.st[0].ep = 2; m.tick(3); ok(s.pl.get(0).dead, '重新整理頁面（新的載入代號）：仍然倒地')
    const h0 = s.hp; s.wk = 0; s.wkT = 1e9; s.wkSh = 0; m.feed(0, { dc: [99999, 0, 0, 0, 0] }); m.feed(0, { dc: [199999, 0, 0, 0, 0] }); ok(s.hp === h0, '倒地期間送來的傷害不採計', h0 - s.hp)
    m.tick(1, [1, 2, 3]); m.tick(3); ok(s.pl.get(0).dead, '斷線再連回來：仍然倒地')
    ok(s.snapshot().pl[3] & 32 && s.snapshot().rv === 30, '快照告訴本人「伺服器判定你倒地」與復活秒數', [s.snapshot().pl[3], s.snapshot().rv])
    m.tick(30 - (s.t - t0) - 0.5); ok(s.pl.get(0).dead, '29.5 秒：還沒復活'); m.tick(1)
    const ev = s.ev.find((v) => v[2] === 'rev' && v[3] === 0)
    ok(!s.pl.get(0).dead && ev && ev[4] === -3 && ev[7] === 0.5 && ev[8] === 3, '30 秒：伺服器自動復活（生命 50%、保護 3 秒、回到復活點）', ev && ev.slice(3))
    ok(s.pl.get(0).downs === 1 && s.pl.get(0).deadT > 29 && s.pl.get(0).deadT < 31, '倒地次數與等待時間有記錄', [s.pl.get(0).downs, +s.pl.get(0).deadT.toFixed(1)])
    m.st[0].dead = 1; m.tick(0.5); ok(!s.pl.get(0).dead, '剛復活時殘留的倒地封包不會馬上又算一次'); m.st[0].dead = 0; m.tick(3)
    s.ph = 3; s.pl.get(1).dead = true; s.pl.get(1).dnAt = s.t - 31; m.tick(0.25); const e3 = s.ev.filter((v) => v[2] === 'rev' && v[3] === 1).pop()
    ok(e3 && Math.hypot(e3[5], e3[6] / D.YS) < D.R3 - 40, '第三階段（戰場縮小）：復活點在場內', e3 && [e3[5], e3[6]]); s.ph = 1
    // 全滅
    m.tick(3); for (let i = 0; i < 4; i++) m.st[i].dead = 1
    m.tick(0.6); ok(s.wipes === 0 && s.mode !== 'w', '全員倒地 0.6 秒：還沒判定'); m.tick(1.2)
    ok(s.wipes === 1 && s.mode === 'w' && s.ev.some((v) => v[2] === 'wipe'), '全員同時倒地：立刻判定這一次討伐失敗（古龍退回崖邊）', [s.wipes, s.mode])
    ok([0, 1, 2, 3].every((i) => !s.pl.get(i).dead), '討伐之間所有人站起來')
    const m2 = mini(4), s2 = m2.s; quiet(s2); m2.tick(3); for (let i = 0; i < 3; i++) m2.st[i].dead = 1
    m2.tick(4); ok(s2.wipes === 0, '還有一個人站著：不算全滅')
    m2.st[3].away = 1; m2.tick(2); ok(s2.wipes === 1, '剩下的那一位切到背景（暫離）：不算站著 → 全滅', s2.wipes)
    const m3 = mini(4), s3 = m3.s; quiet(s3); m3.tick(3); for (let i = 0; i < 3; i++) m3.st[i].dead = 1
    m3.tick(6, [0, 1, 2]); ok(s3.wipes === 0, '站著的那一位斷線不到 20 秒（轉接站閃斷）：先不判定全滅'); m3.tick(16, [0, 1, 2]); ok(s3.wipes === 1, '斷線超過 20 秒：判定全滅', s3.wipes)
    const m4 = mini(3), s4 = m4.s; m4.tick(3); m4.tick(30, []); ok(s4.wipes === 0, '所有人都斷線（沒有人倒地）：不算全滅')
    const m5 = mini(2, { limit: 400, v2: { wave: 300, rest: 60 } }), s5 = m5.s; quiet(s5); m5.tick(100); m5.st[0].dead = m5.st[1].dead = 1; m5.tick(2.5)
    ok(s5.res === 'fail' && s5.st === D.ST.FAIL, '剩下的時間不夠再打一次完整的討伐時全滅：整場直接失敗', [s5.res, Math.round(s5.t)])
    const x = run(WbSim, { n: 20, dps: 2900, restarts: [-1, 120, 400] }); ok(x.r.res === 'win' && x.r.rows.length === 20 && Math.abs(x.r.t - A.r.t) < 200, '服務重啟三次後接回同一場：弱點、共鳴、倒地、紀錄都接得回來', [x.r.t, x.r.tel.mech])
    const o = WbSim.load(JSON.parse(JSON.stringify({ ...s.dump(), C: { ...s.C, rs: undefined, wk: undefined } })), m.w, rnd); ok(o.C.rs && o.C.rs.dur === s.C.rs.dur && o.C.wk.hold === s.C.wk.hold, '舊版服務的存檔點接回來也有新設定')
}

console.log('── 月石共鳴與生命門檻')
{
    const m = mini(4), s = m.s; s.cd.rs = 0; s.gcdT = 1e9; s.b.busy = 0; m.tick(0.5)
    ok(s.rs && s.rs.p.length === 3 && s.rs.need === 1 && s.wkNow() === -1, '4 人：3 根月石柱、每根 1 人；共鳴期間全身保護', s.rs && [s.rs.p.length, s.rs.need])
    const pil = s.rs.p.map((q) => D.PIL[q[0]]), h0 = s.hp
    s.hit(s.pl.get(0), 0, 9999); ok(s.hp === h0, '共鳴期間打不到古龍')
    for (let i = 0; i < 3; i++) { m.st[i].x = pil[i][0]; m.st[i].y = pil[i][1] + D.RSY + 20 }
    m.tick(2); ok(s.rs && s.rs.p.every((q) => q[1] > 0.3 && q[1] < 1), '站進圈裡開始累積', s.rs && s.rs.p.map((q) => +q[1].toFixed(2)))
    ok(s.snapshot().rs && s.snapshot().rs[3].length === 3 && s.snapshot().rs[3][0][1] > 30, '快照帶每一根的進度', s.snapshot().rs)
    m.tick(2.5); const ev = s.ev.find((v) => v[2] === 'rsr')
    ok(!s.rs && ev && ev[4] === 1 && s.mode === 's' && s.wkNow() === 1 && s.vuT > s.t && s.W.rs === 1, '三根都充滿：護鱗碎裂、古龍虛弱、龍首成為弱點（×1.5）', ev && ev.slice(3))
    const h1 = s.hp; s.hit(s.pl.get(0), 1, 1000); ok(Math.round(h1 - s.hp) === 1500, '虛弱中打龍首 ×1.5', h1 - s.hp)
    ok(s.pl.get(0).rsS > 3 && s.pl.get(3).rsS === 0, '站圈的秒數記進每個人的機制貢獻', [+s.pl.get(0).rsS.toFixed(1), s.pl.get(3).rsS])
    m.tick(s.C.rs.vu + 0.5); ok(s.mode === 'g' && !(s.vuT > s.t), '虛弱結束後恢復行動', s.mode)
    const n = mini(4), q = n.s; q.cd.rs = 0; q.gcdT = 1e9; q.b.busy = 0; n.tick(0.5); const id = q.rs.id; n.tick(q.C.rs.dur + 0.5)
    const e2 = q.ev.find((v) => v[2] === 'rsr' && v[3] === id); ok(e2 && e2[4] === 0 && e2[5] === q.C.rs.fail && q.rsBad === 1 && q.cd.rs <= q.C.rs.retry, '沒人站：共鳴失敗（血月衝擊），很快再來一次', e2 && e2.slice(3))
    const big = mini(30), b = big.s; b.cd.rs = 0; b.gcdT = 1e9; b.b.busy = 0; big.tick(0.5); ok(b.rs && b.rs.need === 3 && b.rs.p.length === 3, '30 人：每根月石柱要 3 人（人數門檻跟著人數）', b.rs && [b.rs.need, b.rs.p.length])
    // 門檻
    const g = mini(4), t = g.s; quiet(t); t.wk = 0; t.wkT = 1e9; t.wkSh = 0
    t.hit(t.pl.get(0), 0, t.mx); ok(Math.abs(t.hp / t.mx - (t.C.ph2 + t.C.gatePad)) < 1e-6 && t.tel.gate > 0, '第一階段還沒完成過月石共鳴：生命停在第二階段門檻前（多的傷害被護鱗擋下）', +(t.hp / t.mx).toFixed(4))
    ok(t.snapshot().gt === 1 && t.ev.some((v) => v[2] === 'gate'), '快照與事件告訴用戶端「被門檻擋住」')
    t.W.rs = 1; t.hit(t.pl.get(0), 0, t.mx * 0.02); g.tick(0.3); ok(t.ph === 2, '完成過共鳴：打得進第二階段', t.ph)
    const off = mini(2, { v2: { gate: 0 } }); quiet(off.s); off.s.wk = 0; off.s.wkT = 1e9; off.s.hit(off.s.pl.get(0), 0, off.s.mx * 0.5); ok(off.s.hp < off.s.mx * 0.6, '生命門檻可以從資料庫設定關掉（gate: 0）')
}

console.log('── 第三階段：龍焰對抗、血月墜殺、旋轉噴火反轉')
{
    const r = A.r, cl = A.st.evs.filter((v) => v[2] === 'cl'), clr = A.st.evs.filter((v) => v[2] === 'clr')
    ok(r.clash[0] >= 2 && cl.every((v) => v[1] >= r.phT[3]), '龍焰對抗只在第三階段、每次都擋下來', r.clash)
    ok(cl.length >= 2 && cl.slice(1).every((v, i) => v[1] - cl[i][1] >= 64), '兩次龍焰對抗至少相隔 65 秒', cl.map((v) => Math.round(v[1])))
    ok(clr.every((v) => v[4] === 1 && v[6] === A.sim.C.clash.vu), '成功：古龍虛弱（龍首弱點）')
    const dm = A.st.evs.filter((v) => v[2] === 'tg' && v[9] && v[9].n === 'doom'), dv = A.st.evs.filter((v) => v[2] === 'tg' && v[9] && v[9].n === 'dive')
    ok(dm.length >= 3 && dm.every((v) => v[9].le === 1 && v[7] >= 1.5 && v[1] >= r.phT[3]), '血月墜殺（即死）只在第三階段，預警至少 1.5 秒', dm.length)
    ok(dv.length >= 2 && dv.every((v) => v[9].le === 1 && v[7] >= 2), '第二階段的俯衝是即死招式，預警 2 秒', dv.length)
    const sp = A.st.evs.filter((v) => v[2] === 'br' && v[13] === 1), p3 = sp.filter((v) => v[1] >= r.phT[3]), rev = p3.filter((v) => v[8] < 1.2)
    ok(rev.length >= 1 && rev.length >= Math.floor(p3.length / 2) - 1, '第三階段的旋轉噴火：第一圈之後反方向再轉一圈', [p3.length, rev.length])
    ok(sp.every((v) => v[14] === 1) && A.st.evs.filter((v) => v[2] === 'br' && !v[13]).every((v) => v[14] === 1), '噴火帶血月侵蝕（一次事件＝一層：用戶端用事件編號去重）')
    const nm = (n) => A.st.evs.filter((v) => v[2] === 'tg' && v[9] && v[9].n === n)
    ok(nm('claw').every((v) => !v[9].er) && nm('wing').every((v) => !v[9].er) && nm('met').every((v) => !v[9].er) && nm('tail').every((v) => v[9].er === 1) && nm('pounce').every((v) => v[9].er === 1), '血月侵蝕只來自指定的重招（甩尾、撲擊、噴火、震地、血焰彈、審判、機制失敗）；爪擊、振翅、隕石、咆哮不加')
    const z = run(WbSim, { n: 20, dps: 2900, tap: 0, max: 1500 }); ok(z.sim.res !== 'win' && z.sim.clBad >= 2 && z.sim.hp >= z.sim.mx * z.sim.C.heartAt, '沒有人抵抗龍焰：過不了第三階段的門檻', [z.sim.clBad, +(z.sim.hp / z.sim.mx).toFixed(3)])
    const c = run(WbSim, { n: 20, dps: 2900, cheat: true }); const r0 = c.r.rows.find((q) => q.slot === 0), avg = sum(c.r.rows, (q) => q.dmg) / 20
    ok(r0.dmg < avg * 8 && c.r.flags.filter((f) => f.kind === 'dmg_over').length === 1, '改封包灌傷害的人：最多是一般玩家的幾倍，而且留下紀錄', +(r0.dmg / avg).toFixed(1))
    ok(c.r.flags.some((f) => f.kind === 'clash_fast' && f.slot === 0), '龍焰對抗用巨集連點：留下紀錄')
}

console.log('── 人數與弱隊')
{
    const a6 = run(WbSim, { n: 6, dps: 2900 }), a50 = run(WbSim, { n: 50, dps: 2900 }), w = run(WbSim, { n: 12, dps: 900 })
    console.log(`  6 人 ${a6.r.res} ${a6.r.t} 秒（討伐 ${a6.r.wave}）｜ 50 人 ${a50.r.res} ${a50.r.t} 秒（討伐 ${a50.r.wave}）｜ 12 人每秒 900：${w.r.res} ${w.r.t} 秒 階段 ${w.r.ph}`)
    ok(a6.r.res === 'win' && a50.r.res === 'win', '6 人與 50 人都打得倒（機制的人數門檻跟著人數）', [a6.r.t, a50.r.t])
    ok(a50.r.rows.length === 50 && JSON.stringify(a50.sim.snapshot()).length < 6000, '50 人：快照大小合理', JSON.stringify(a50.sim.snapshot()).length)
    ok(w.r.res === 'fail', '火力不足的隊伍：打不倒（不為弱隊降低難度）', [w.r.res, w.r.ph])
    const t0 = Date.now(); const s = new WbSim({ gather: 2, intro: 1 }, rnd); let wl = 0; for (let i = 0; i < 50; i++) { s.wall = 0; s.join(i, { uid: 'u' + i }) }
    for (let k = 0; k < 8 * 120; k++) { wl += DT; for (let i = 0; i < 50; i++) s.input(i, [k + 1, (i - 25) * 20, 200, 0, 1, 80, [k * 300, 0, 0, 0, 0], 0, 0, 1, 0, [0, 0], [0, 0, 0, [0, 0, 0]]], wl); s.step(DT, wl); s.snapshot() }
    const ms = (Date.now() - t0) / (8 * 120); ok(ms < 5, '50 人時伺服器每一拍的計算時間遠小於 125 毫秒', +ms.toFixed(3) + ' ms')
}
if (V) console.log(JSON.stringify(A.r.tel, null, 1))
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過')
process.exit(fail ? 1 : 0)
