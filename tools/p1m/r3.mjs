// 第三輪（P1-04F、P0-02E）場次清單：四章地獄 × 四個裝備階段 × 4 職業。node tools/p1m/r3.mjs [階段=1,2,3,4] → JSON
//   4畢業：紅 +10 的數值再乘 1.25（傷害、生命、防禦），代表再加上強化、魂魄與寶寶之後的長期狀態（假設值，不是實際配裝）
const A = ['knight', 'mage', 'archer', 'swordsman'], B = ['paladin', 'archmage', 'sharpshooter', 'kensei'], L = [], W = (process.argv[2] || '1,2,3,4').split(',')
for (const dg of [0, 1, 2, 3]) for (const [gs, gear, cl, job] of [['1初期', 'blue5', A, 12], ['2中期', 'purple7', dg < 2 ? A : B, dg < 2 ? 28 : 16], ['3後期', 'red10', B, 28], ['4畢業', 'red10x', B, 45]]) if (W.includes(gs[0])) for (const cls of cl) L.push({ v: 'r3', gs, dg, df: 2, cls, gear, job, tree: 1, bk: true, chk: true, pots: [100, 30, 10] })
console.log(JSON.stringify(L))
