// v1.18.3 團本封包簽章（src/raid.js 的 SHA-256／HMAC）：和 Node 的 crypto 比對、量效能。node tools/test-raid-sig.mjs
import { readFileSync } from 'node:fs'
import { createHash, createHmac, randomBytes } from 'node:crypto'
const src = readFileSync(new URL('../src/raid.js', import.meta.url), 'utf8')
const a = src.indexOf('    const SHA_K'), b = src.indexOf('    function sealPub')
const f = new Function('tenc', src.slice(a, b) + '\nreturn { sha256, mac, macKey, topicOf, hex }')
const S = f(new TextEncoder())
let pass = 0, fail = 0
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('✗', m) } }
for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 5000]) {
    const m = randomBytes(n)
    ok(S.hex(S.sha256(new Uint8Array(m)), 32) === createHash('sha256').update(m).digest('hex'), `sha256 長度 ${n}`)
}
const key = randomBytes(32).toString('hex'), K = S.macKey(key)
for (const body of ['[1,2,3]', '{"ep":1,"h":0,"名":"王"}', 'x'.repeat(4000)]) {
    ok(S.mac(K, 'p|' + body) === createHmac('sha256', key).update('p|' + body).digest('hex').slice(0, 16), 'hmac ' + body.length)
}
ok(S.topicOf(key) === createHash('sha256').update('oldland-raid-topic|' + key).digest('hex').slice(0, 32), '頻道代號')
ok(S.topicOf(key) !== key.slice(0, 32) && !key.includes(S.topicOf(key)), '頻道代號不含金鑰')
ok(S.mac(K, 'p|[1]') !== S.mac(S.macKey(key.replace(/./, (c) => (c === 'a' ? 'b' : 'a'))), 'p|[1]'), '不同金鑰簽章不同')
// 效能：一場 4 人，每秒收 3×8 個 p（~200 字）＋ 8 個 s（~3000 字）、送 8 個 p＋8 個 s
const p = JSON.stringify([1, 100, -200, 3, 5, 88, 12, 123456, { a: 1, b: 2 }, 2, '', [], 0, Date.now()]), st = JSON.stringify({ ep: 1, h: 0, t: 12.3, m: Array.from({ length: 120 }, (_, i) => ({ i, x: i * 3.1, y: i * 2.2, hp: 1000 })) })
const t0 = performance.now(), N = 200
for (let i = 0; i < N; i++) { for (let j = 0; j < 32; j++) S.mac(K, 'p|' + p); for (let j = 0; j < 16; j++) S.mac(K, 's|' + st) }
const ms = (performance.now() - t0) / N
console.log(`每秒的簽章與驗證：${ms.toFixed(2)} 毫秒（p ${p.length} 字、s ${st.length} 字）`)
ok(ms < 20, '每秒簽章成本低於 20 毫秒（桌機）')
console.log(`${pass} 通過, ${fail} 失敗`)
process.exit(fail ? 1 : 0)
