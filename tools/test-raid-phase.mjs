// 團本階段鎖定（T-RAID2b）：不管全隊輸出多高，三個階段都要依序經歷；生命不會低於這個階段的下限；打不動的隊伍也不會永遠卡住。
//   node tools/test-raid-phase.mjs　（用 tools/sim-raid.mjs 直接跑 src/raid.js 的主控端流程）
import { fight } from './sim-raid.mjs'
let ok = 0, bad = 0
const t = (n, c, x) => { c ? ok++ : bad++; console.log((c ? '✓ ' : '✗ ') + n + (c ? '' : '　' + JSON.stringify(x))) }
const many = (o, n = 4) => Array.from({ length: n }, () => fight('src/raid.js', o))
for (const boss of ['gobking', 'lichlord']) for (const n of [2, 4]) for (const dps of [7500 * n, 100000 * n]) {
    const r = many({ boss, n, dps, skill: 1 }), v = r.map((x) => [x.res, x.ph, ...x.p.map((q) => Math.round(q))])
    t(`${boss} ${n} 人、全隊每秒 ${dps}：全部通關而且走完三個階段`, r.every((x) => x.res === 'win' && x.ph === 3 && x.p.every((q) => q > 3)), v)
    if (boss === 'lichlord') { const m = Math.min(...r.map((x) => x.fight)); t(`　巫妖王有效戰鬥 ≥ 60 秒（最短 ${Math.round(m)}）`, m >= 60, v); t(`　開戰到擊殺高於伺服器最短通關時間 75 秒（最短 ${Math.round(Math.min(...r.map((x) => x.total)))}）`, r.every((x) => x.total > 75), v) }
}
{ const r = many({ boss: 'lichlord', n: 4, dps: 4300, skill: 0.6 }); t('lichlord 一般隊伍（每秒 4300）能走到第三型態並通關', r.every((x) => x.ph === 3) && r.filter((x) => x.res === 'win').length >= 3, r.map((x) => [x.res, x.ph, Math.round(x.fight)])) }
console.log(`${ok} 通過, ${bad} 失敗`); process.exit(bad ? 1 : 0)
