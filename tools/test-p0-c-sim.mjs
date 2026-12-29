// 團本戰鬥模擬拆成共用模組（src/raidsim.js）後，結果和拆分前逐場相同：同一組亂數種子的 16 場對照拆分前錄下的結果。node tools/test-p0-c-sim.mjs
// 之後調整 BOSS 數值或流程，這裡的對照值要一起更新（把印出來的新值貼回來），並在提交說明寫明改了什麼。
import crypto from 'node:crypto'
import fs from 'node:fs'
import { fight } from './sim-raid.mjs'
const file = new URL('../src/raid.js', import.meta.url), real = Math.random
const seeded = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const digest = (o, seed, over) => { Math.random = seeded(seed); try { const r = fight(file, o, over); return crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16) + ' ' + r.res + ' ' + r.total.toFixed(2) } finally { Math.random = real } }
const CASES = [['gobking', 4, 19400, 0.8], ['gobking', 3, 4300, 0.8], ['gobking', 2, 1500, 0.5], ['gobking', 1, 3000, 0.8], ['lichlord', 4, 15600, 0.8], ['lichlord', 4, 4300, 0.6], ['lichlord', 3, 8000, 1], ['lichlord', 2, 3000, 0.4]]
const GOLD = [
    '0 1 00b127a6c1ea5624 win 94.70',
    '0 2 c3f7736f729024d3 win 94.95',
    '1 1 30426b4a33cf9f1f win 150.95',
    '1 2 744c7ddabc18090a win 150.30',
    '2 1 bd656aef9ea18856 win 251.30',
    '2 2 233901755614e97d win 253.20',
    '3 1 853cf52cb47ee27b fail 505.30',
    '3 2 e1cfa77b45befce7 fail 505.30',
    '4 1 09ec9ff73e2b9ed1 win 139.75',
    '4 2 8732ed5f76c88ddc win 139.65',
    '5 1 56faba9812d1b8b9 win 265.95',
    '5 2 88aea77a2365ba73 win 248.20',
    '6 1 883c5407fe382056 win 144.65',
    '6 2 a266e9b53bae011b win 148.25',
    '7 1 add12196c1a9fd5b win 210.55',
    '7 2 debb0cef8ff040e2 win 210.60',
]
// 現在的規則（P1-05 合作機制開啟）錄下的對照值
const GOLD2 = process.argv.includes('--record') ? [] : [
    '0 1 d570efac6d797173 win 126.60',
    '0 2 5fe2c9278cca5819 win 125.90',
    '1 1 3751a9fe4bb59b52 win 165.90',
    '1 2 e856d00611b55ba1 win 167.40',
    '2 1 fa0729efc2fc833b win 259.80',
    '2 2 31d2afb3075db9d5 win 261.20',
    '3 1 f9add7d951eafe6d fail 498.85',
    '3 2 4a1e310f0e0d4bf0 fail 498.85',
    '4 1 676f2baf1fe018df win 143.15',
    '4 2 ac75897a2ee466cf win 142.55',
    '5 1 791eed43100462ca win 266.05',
    '5 2 0978437194fefa96 win 257.05',
    '6 1 883c5407fe382056 win 144.65',
    '6 2 a266e9b53bae011b win 148.25',
    '7 1 3f99ea6f30a756ed win 213.50',
    '7 2 c8fe96d97b3e2acd win 210.70',
]
if (process.argv.includes('--record')) CASES.forEach((c, i) => { for (const s of [1, 2]) console.log(`    '${i} ${s} ${digest({ boss: c[0], n: c[1], dps: c[2], skill: c[3] }, s * 1000 + i)}',`) })
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('✗', m) } }
const OLD = { gobking: { cp: null }, lichlord: { cp: null } } // P1-05 的合作機制設定拿掉＝修改前的規則：要和原本的對照值逐場相同（保證可以完整退回）
for (const g of GOLD) { const [i, s] = g.split(' ').map(Number), c = CASES[i], d = `${i} ${s} ` + digest({ boss: c[0], n: c[1], dps: c[2], skill: c[3] }, s * 1000 + i, OLD); ok(d === g, `${c[0]} ${c[1]} 人（合作機制關閉）：拆分前 ${g}｜現在 ${d}`) }
for (const g of GOLD2) { const [i, s] = g.split(' ').map(Number), c = CASES[i], d = `${i} ${s} ` + digest({ boss: c[0], n: c[1], dps: c[2], skill: c[3] }, s * 1000 + i); ok(d === g, `${c[0]} ${c[1]} 人（P1-05 合作機制）：錄下的 ${g}｜現在 ${d}`) }
const sim = fs.readFileSync(new URL('../src/raidsim.js', import.meta.url), 'utf8'), raid = fs.readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8'), html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8')
ok(!/\bdocument\b|\bE\.|sessionStorage|performance/.test(sim), '模擬模組不碰畫面、儲存空間與時鐘')
ok(!/function (sim|simNew|bossAct|mechTick|phaseUp)\(/.test(raid), '用戶端沒有另一份模擬')
ok(html.indexOf('src/raidsim.js') > 0 && html.indexOf('src/raidsim.js') < html.indexOf('src/raid.js'), 'index.html 先載入 raidsim.js')
console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
