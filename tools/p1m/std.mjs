// 標準角色的場次清單：每章地獄用封測「首次挑戰的中位數」條件（JOB／武器），二轉章節用二轉職業。node tools/p1m/std.mjs <組> → JSON
//   base 修改前、bk 移速＋施招頻率、chk 再加追身重擊（原型）；only:boss＝小怪階段不會死（只考王戰）；full＝整場都真打
const [which = 'boss', part = '0', parts = '1', dfs = '2'] = process.argv.slice(2), L = []
const A = ['knight', 'mage', 'archer', 'swordsman'], B = ['paladin', 'archmage', 'sharpshooter', 'kensei'], C = [[0, A, 'purple7', 21], [1, A, 'purple7', 28], [2, B, 'purple7', 16], [3, B, 'red10', 28]]
for (const df of dfs.split(',')) for (const [dg, cl, gear, job] of C) for (const cls of cl) for (const v of ['base', 'bk', 'chk']) L.push({ v, cls, dg, df: +df, gear: +df === 1 ? (dg > 1 ? 'purple7' : 'blue5') : gear, job: +df === 1 ? Math.max(8, job - 8) : job, tree: 1, bk: v !== 'base', chk: v === 'chk', ...(which === 'full' ? {} : { only: 'boss' }) })
console.log(JSON.stringify(L.filter((_, i) => i % +parts === +part)))
