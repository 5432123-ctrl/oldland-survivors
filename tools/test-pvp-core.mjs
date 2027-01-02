// 競技場戰鬥核心的自我測試：確定性（同樣的輸入一定得到同樣的結果）、操作編碼、回放格式檢查、不用會跨引擎不一致的數學函式。
//   node tools/test-pvp-core.mjs
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { TIERS, buildFor } from './sim-pvp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const P = globalThis.OL_PVP
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('✗ ' + m) } else console.log('✓ ' + m) }
const src = fs.readFileSync(path.join(ROOT, 'src/pvpcore.js'), 'utf8').replace(/\/\/[^\n]*/g, '')
ok(!/Math\.(sin|cos|tan|atan2?|pow|hypot|exp|log|random|cbrt)\b/.test(src) && !/\*\*/.test(src) && !/Date\.|performance\./.test(src), '核心沒有用跨引擎不一致的數學函式、亂數或時間')
// 1. 同種子、同操作 → 完全相同
const rnd = (() => { let a = 99; return () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff } })()
let same = true, sizes = [], n = 0
for (const T of [TIERS[0], TIERS[2], TIERS[4]]) for (const a of P.CLSK) {
    const d = P.CLSK[(P.CLSK.indexOf(a) * 5 + T.id) % 13]
    const init = { a: buildFor(a, T, 1), d: buildFor(d, T, 2) }, seed = 123456789 + n * 7919 + T.id * 4294967296 * 3
    const inp = []; let cur = 0; for (let i = 0; i < 1800; i++) { if (rnd() < 0.08) cur = Math.floor(rnd() * 17); inp.push(cur | (rnd() < 0.01 ? 32 : 0)) }
    const r1 = P.run(init, seed, inp), r2 = P.run(JSON.parse(JSON.stringify(init)), seed, P.decInp(P.encInp(inp), 4000))
    if (JSON.stringify(r1.res) !== JSON.stringify(r2.res) || JSON.stringify(r1.rep) !== JSON.stringify(r2.rep)) { same = false; console.log('  不一致', a, d, T.id) }
    const err = P.checkReplay(JSON.parse(JSON.stringify(r1.rep))); if (err) { same = false; console.log('  回放格式檢查沒過', a, d, err) }
    sizes.push([JSON.stringify(r1.rep).length, zlib.deflateRawSync(JSON.stringify(r1.rep), { level: 9 }).length, P.encInp(inp).length]); n++
}
ok(same, n + ' 場隨機操作的對戰：重跑結果、回放逐位元相同，回放通過格式檢查')
const mx = (i) => Math.max(...sizes.map((s) => s[i])), av = (i) => Math.round(sizes.reduce((s, x) => s + x[i], 0) / sizes.length)
console.log(`  回放 JSON 平均 ${av(0)}／最大 ${mx(0)} 位元組；壓縮後平均 ${av(1)}／最大 ${mx(1)}；操作序列平均 ${av(2)}／最大 ${mx(2)} 字元`)
ok(mx(1) < 60000, '壓縮後的回放小於 60 KB')
// 2. 操作編碼
ok(P.decInp('A10B5c', 100).join() === [0,0,0,0,0,0,0,0,0,0,1,1,1,1,1,34].join(), '操作編碼可以還原')
ok(P.decInp('A10;', 100) === null && P.decInp('R', 100) === null && P.decInp('A999999', 100) === null && P.decInp('a3', 100) === null && P.decInp('A0', 100) === null, '不合法的操作序列會被拒絕')
// 3. 壞掉的回放
const good = P.run({ a: buildFor('knight', TIERS[2], 0), d: buildFor('mage', TIERS[2], 0) }, 5, null, { aiA: true }).rep
const bad = (f) => { const o = JSON.parse(JSON.stringify(good)); f(o); return P.checkReplay(o) }
ok(bad((o) => { o.a.n = '<img src=x onerror=alert(1)>'.repeat(3) }) && bad((o) => { o.a.c = 'hacker' }) && bad((o) => { o.fr[3][0] = 'x' }) && bad((o) => { o.ev[0][1][0][1] = '<script>' }) && bad((o) => { o.v = 2 }) && bad((o) => { o.fr.length = 1 }) && bad((o) => { o.a.kit = ['__proto__'] }) && bad((o) => { o.res.w = 5 }), '被竄改或格式錯誤的回放會被拒絕')
// 4. 防守 AI 沒有額外能力：雙方角色互換後，數值（生命、攻擊倍率、冷卻）一致
const s = new P.Sim({ a: buildFor('asura', TIERS[4], 0), d: buildFor('asura', TIERS[4], 0) }, 42, { aiA: true })
ok(s.f[0].maxHp === s.f[1].maxHp && s.f[0].pm === s.f[1].pm && s.f[0].dashCdMax === s.f[1].dashCdMax && s.f[0].speed === s.f[1].speed && s.f[0].ab.every((a, i) => a.cd0 === s.f[1].ab[i].cd0), '同配置的進攻方與防守方，生命、攻擊、移動速度、閃避與技能冷卻完全相同')
// 5. 閃避冷卻：每一格都按閃避，也只會照冷卻觸發
{ const sim = new P.Sim({ a: buildFor('archer', TIERS[2], 0), d: buildFor('knight', TIERS[2], 0) }, 7, {}); let dg = 0; while (!sim.done) { sim.step(1 | 32); for (const e of sim.ev) if (e[0] === P.EV.DODGE && e[1] === 0) dg++ } ok(dg <= Math.ceil(sim.t / sim.f[0].dashCdMax) + 1, `每一格都按閃避：${sim.t.toFixed(1)} 秒內只觸發 ${dg} 次（冷卻 ${sim.f[0].dashCdMax.toFixed(2)} 秒）`) }
// 6. 平手與時間到：防守方勝
{ const r = P.run({ a: buildFor('knight', TIERS[0], 0), d: buildFor('knight', TIERS[0], 0), bal: { dmgX: 0 } }, 9, null, { rec: false }); ok(r.res.w === 0 && r.res.why === 'time' && r.res.t === 1800, '時間到而生命比例相同：防守方勝') }
// 7. 驗證服務：格式不對的操作要帶一份「落敗」的結果（伺服器沒有結果就不能結算；真實環境發現的問題）
{ const { verify } = await import('./pvp/pvp-verify.mjs'); const init = { a: buildFor('knight', TIERS[2], 0), d: buildFor('mage', TIERS[2], 0) }
    for (const bad of ['m1.2,3:d-4_5', 'b2', 'A999999', '']) { const v = verify({ id: 'x', init, seed: 5, inp: bad, el: 99 }); if (bad === '') ok(v.res && (v.res.w === 0 || v.res.w === 1), '空的操作＝整場站著不動，照常重演'); else ok(v.bad === 'fmt' && v.res && v.res.w === 0, '格式不對的操作「' + bad + '」：判負並帶結果') }
    // 8. 完美閃避：每個參數都在場上生效，而且雙方規則相同
    let pd = 0, miss = 0; for (let i = 0; i < 30; i++) P.run({ a: buildFor('asura', TIERS[3], i), d: buildFor('darkknight', TIERS[3], i) }, 100 + i, null, { aiA: true, rec: false, onTick: (s) => { for (const e of s.ev) { if (e[0] === P.EV.BLOCK && e[2] === 6) pd++; if (e[0] === P.EV.MISS) miss++ } } })
    ok(pd > 0 && pd <= miss, '完美閃避會發生，而且只在真的躲掉攻擊時（' + pd + ' 次／躲掉 ' + miss + ' 次）')
    // 9. 單一一擊不超過最大生命的上限（不會秒殺）
    let worst = 0; for (const [x, y, t] of [['archmage', 'sharpshooter', 5], ['darkknight', 'archmage', 5], ['asura', 'kensei', 3], ['sharpshooter', 'mage', 2]]) for (let i = 0; i < 12; i++) P.run({ a: buildFor(x, TIERS[t], i), d: buildFor(y, TIERS[Math.max(0, t - 2)], i) }, 500 + i, null, { aiA: true, rec: false, onTick: (s) => { for (const e of s.ev) if (e[0] === P.EV.HIT) worst = Math.max(worst, e[2] / s.f[e[1]].maxHp) } })
    ok(worst <= P.PVP_BAL.hitCap + 0.005, '高兩階打低階：單一一擊最多打掉 ' + (worst * 100).toFixed(1) + '% 生命（上限 ' + P.PVP_BAL.hitCap * 100 + '%）')
}
// T-AWQ：開場資料帶 aq 時，低於這個品質的裝備沒有覺醒；沒帶 aq（內測服、公開服、舊場次）完全不變；紫裝以上不受影響
{
    const GG = globalThis.OL_LOOT.GEAR, KN = (q) => Object.keys(GG).filter((k) => GG[k].q === q && !GG[k].noEnh && GG[k].set !== 'novice')
    const go = (q, e, aq) => { const a = buildFor('knight', TIERS[2], 1), d = buildFor('mage', TIERS[2], 2); for (const b of [a, d]) b.eq = eqOf(b, q, e); const o = { a, d }; if (aq !== undefined) o.aq = aq; const r = P.run(o, 4242, null, { aiA: true }); return JSON.stringify([r.res, r.rep]) }
    const eqOf = (b, q, e) => { const o = {}; for (const s of ['weapon', 'head', 'body', 'foot', 'cape', 'acc']) { const k = KN(q).find((x) => GG[x].slot === s && (!GG[x].cls || [].concat(GG[x].cls).includes('knight'))); if (k) o[s] = [k, e] } return o }
    for (const q of [0, 1, 2]) ok(Object.keys(eqOf(0, q, 15)).length > 0 && go(q, 15, 3) !== go(q, 15) && go(q, 15, 0) === go(q, 15), '品質 ' + q + ' 的 +15 裝：aq 3 沒有覺醒、aq 0 或沒帶和以前相同')
    for (const q of [3, 4]) ok(go(q, 15, 3) === go(q, 15), '品質 ' + q + ' 的 +15 裝：不受影響')
    for (const q of [0, 1, 2]) ok(go(q, 9, 3) === go(q, 9), '品質 ' + q + ' 的 +9 裝：本來就沒有覺醒，不受影響')
}
// 魂魄附體（PLAN-011）：開場資料帶 sc 才生效；雙方各自看自己的出征魂魄；結果仍然完全確定
{
    const TFc = globalThis.OL_LOOT.CFG.tf, red = Object.keys(TFc.forms).find((k) => TFc.forms[k].q === 4), pur = Object.keys(TFc.forms).find((k) => TFc.forms[k].q === 3), low = Object.keys(TFc.forms).find((k) => TFc.forms[k].q < 3)
    const SC = { r: { 3: 0.15, 4: 0.23 }, reso: 2, resoT: 4 }, T = TIERS[2]
    const mk = (sa, sd, sc, una) => { const a = buildFor('knight', T, 1), d = buildFor('swordsman', T, 2); a.soul = sa; a.un = una || (sa ? [sa] : []); d.soul = sd; d.un = sd ? [sd] : []; const o = { a, d }; if (sc) o.sc = sc; return o }
    const go = (init) => P.run(init, 987654321, null, { aiA: true })
    const soulHits = (r, side) => { let n = 0, sum = 0; for (const t of r.rep.ev) for (const e of t[1]) if (e[0] === P.EV.HIT && e[3] === 8 && e[1] === 1 - side) { n++; sum += e[2] } return { n, sum } }
    const base = go(mk('', '', null)), off = go(mk(red, pur, null)), on1 = go(mk(red, pur, SC)), on2 = go(JSON.parse(JSON.stringify(mk(red, pur, SC))))
    ok(JSON.stringify(base.res) === JSON.stringify(off.res) && JSON.stringify(base.rep.ev) === JSON.stringify(off.rep.ev) && soulHits(off, 0).n === 0, '沒有 sc 的場次：帶不帶魂魄結果完全相同（舊場次、沒開放的站不受影響）')
    ok(JSON.stringify(on1.res) === JSON.stringify(on2.res) && JSON.stringify(on1.rep) === JSON.stringify(on2.rep) && !P.checkReplay(JSON.parse(JSON.stringify(on1.rep))), '有 sc 的場次：重跑逐位元相同，回放通過格式檢查')
    const ha = soulHits(on1, 0), hd = soulHits(on1, 1)
    ok(ha.n > 3 && hd.n > 3 && on1.rep.a.so === red && on1.rep.d.so === pur, `雙方的魂魄都附體並追擊（進攻方 ${ha.n} 次共 ${ha.sum}、防守方 ${hd.n} 次共 ${hd.sum}），回放帶魂魄種類`)
    // 追擊＝那一下普攻實際傷害 × 比例（共鳴期間 × 2）：逐筆核對前一筆普攻傷害
    let bad = 0, reso = 0, cnt = 0; for (const t of on1.rep.ev) { const E = t[1]; for (let i = 1; i < E.length; i++) { const e = E[i], p = E[i - 1]; if (e[0] !== P.EV.HIT || e[3] !== 8) continue; cnt++; const q = e[1] === 1 ? 0.23 : 0.15; if (p[0] !== P.EV.HIT || p[1] !== e[1]) { bad++; continue } const x1 = Math.max(1, Math.round(p[2] * q)), x2 = Math.max(1, Math.round(p[2] * q * 2)); if (e[2] === x2 && x2 !== x1) reso++; else if (e[2] !== x1) bad++ } }
    ok(cnt > 6 && bad === 0, `追擊傷害＝普攻實際傷害 × 品質比例（紅 23%、紫 15%；${cnt} 筆逐筆核對，其中 ${reso} 筆在能量技後的共鳴期間 × 2）`)
    const lo = go(mk(low, '', SC)), nu = go(mk(red, '', SC, []))
    ok(soulHits(lo, 0).n === 0 && lo.rep.a.so === '' && JSON.stringify(lo.res) === JSON.stringify(base.res), '藍色以下的魂魄不附體（結果和沒帶一樣）')
    ok(soulHits(nu, 0).n === 0 && nu.rep.a.so === '', '沒有收服的魂魄不算（開場資料的 un 沒有它）')
    const tot = (r) => r.sim.f[0].dmg, ra = go(mk(red, '', SC)); console.log(`  同一場（進攻方騎士）：不帶 ${tot(base)}、帶紅魂 ${tot(ra)} 總傷害（追擊 ${soulHits(ra, 0).sum}，佔 ${(soulHits(ra, 0).sum / tot(ra) * 100).toFixed(1)}%）`)
}
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過'); process.exit(fail ? 1 : 0)
