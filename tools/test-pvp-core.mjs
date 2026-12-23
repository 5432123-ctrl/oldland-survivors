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
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過'); process.exit(fail ? 1 : 0)
