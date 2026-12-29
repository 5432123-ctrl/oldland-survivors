// P1 第二輪完整實測的場次清單：4 章 × 3 難度 × 3 裝備階段 × 4 職業（整場真打、1/60 秒一步、藥水 紅 100／橙 30／白 10）
//   node tools/p1m/matrix.mjs [難度=0,1,2] [版本=chk] → JSON。版本：base＝P1 修改前、chk＝第二輪（移速＋頻率＋追身重擊）
//   裝備階段：初期＝藍 +5（一轉 JOB 12）、中期＝紫 +7（第一、二章一轉 JOB 28，第三、四章二轉 JOB 16）、後期＝紅 +10（二轉 JOB 28）
const [dfs = '0,1,2', vs = 'chk'] = process.argv.slice(2), A = ['knight', 'mage', 'archer', 'swordsman'], B = ['paladin', 'archmage', 'sharpshooter', 'kensei'], L = []
for (const v of vs.split(',')) for (const df of dfs.split(',').map(Number)) for (const dg of [0, 1, 2, 3]) for (const [gs, gear, cl, job] of [['1初期', 'blue5', A, 12], ['2中期', 'purple7', dg < 2 ? A : B, dg < 2 ? 28 : 16], ['3後期', 'red10', B, 28]]) for (const cls of cl) L.push({ v, gs, dg, df, cls, gear, job, tree: 1, bk: v !== 'base', chk: v === 'chk', pots: [100, 30, 10] })
console.log(JSON.stringify(L))
