// 團本伺服器負載測試（只用本機）：N 個四人房同時打，隊員是輕量機器人（只送真的輸入封包、收戰況），看服務的處理器、記憶體與每格時間。
//   node tools/raidsrv/loadtest.mjs <房間數> <秒數> [執行緒] [Hz]　　埠 54423（中繼）
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sampleSave } from './sample.mjs'
const [N = 10, SEC = 90, NW = 1, HZ = 30] = process.argv.slice(2).map(Number), PORT = 54423, HERE = path.dirname(fileURLToPath(import.meta.url)), DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'raidload-'))
const W = {}; new Function('window', fs.readFileSync(path.join(HERE, '../../src/net.js'), 'utf8'))(W)
const hm = (k, s) => crypto.createHmac('sha256', k).update(s).digest('hex').slice(0, 16), sha = (s) => crypto.createHash('sha256').update(s).digest('hex'), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ALL = ['paladin', 'sharpshooter', 'archmage', 'kensei', 'darkknight', 'bloodarcher', 'cleric', 'asura', 'warlock', 'knight', 'mage', 'archer', 'swordsman']
const rooms = Array.from({ length: N }, (_, r) => ({ id: 'demo' + r, key: sha('load' + r), boss: r % 2 ? 'lichlord' : 'gobking', n: 4, limit: 480, grace: 140, el: 0, mem: [0, 1, 2, 3].map((s) => ({ s, n: 'B' + s, c: ALL[(r * 4 + s) % ALL.length], sk: sha('load' + r + '|' + s), save: sampleSave(ALL[(r * 4 + s) % ALL.length], 4, 9), un: [], soul: null, left: false })) }))
fs.writeFileSync(DIR + '/rooms.json', JSON.stringify(rooms))
const node = (f, a) => { const p = spawn(process.execPath, [path.join(HERE, f), ...a.map(String)], { stdio: ['ignore', 'pipe', 'inherit'] }); p.out = ''; p.stdout.on('data', (d) => { p.out += d }); return p }
const br = node('../raid-lag/broker.mjs', [PORT, 'limit']); await sleep(700)
const B = rooms.map((r, k) => { const o = { r, S: null, T: 0, at: 0, n: 0, by: 0, gap: 0, last: 0, q: Date.now(), tk: sha('oldland-raid-topic|' + r.key).slice(0, 32) }; o.net = W.OLNet.create({ url: `ws://127.0.0.1:${PORT}`, base: 'raidtest/v1/dev', id: 'L' + k, subs: ['r/' + o.tk + '/#'], onStatus() { }, onMsg: (t, x) => { if (!t.endsWith('/s')) return; const s = Buffer.from(x).toString(), a = JSON.parse(s.slice(2 + 64)), n = performance.now(); if (o.last && n - o.last > o.gap && o.n > 40) o.gap = n - o.last; o.last = n; o.S = a.S; o.T = a.S.t; o.at = n; o.n++; o.by += x.length } }); return o })
await sleep(1000)
const srv = node('raid-server.mjs', ['--mqtt', `ws://127.0.0.1:${PORT}`, '--rooms', DIR + '/rooms.json', '--state', DIR + '/st', '--max', N, '--workers', NW, '--hz', HZ, '--devhp', 1])
const t0 = Date.now(); while (Date.now() - t0 < SEC * 1000) {
    for (const o of B) { if (!o.S) continue; const S = o.S, now = o.T + (performance.now() - o.at) / 1000; o.q++
        for (let s = 0; s < 4; s++) { const a = now * 0.8 + s * 1.57, j = JSON.stringify([o.q, +(now - 0.05).toFixed(3), Math.round(S.x + Math.cos(a) * 130), Math.round(S.y + Math.sin(a) * 90), +((a + 1.57) % 6.283).toFixed(2), 1, 0, 0, 0, 0, 0, 0]), b = JSON.stringify([s, Math.round(S.x), Math.round(S.y), 0, 1, 100, 10, 0, {}, 0, '', [], 0, o.q, '', 0, hm(o.r.mem[s].sk, 'i|' + j) + j]); o.net.pub('r/' + o.tk + '/p', hm(o.r.key, 'p|' + b) + b) } }
    await sleep(125)
}
const rate = B.map((o) => o.n), cpu = [...srv.out.matchAll(/處理器 (\d+)%.*?執行緒 (.*?) \| 記憶體 (\d+) MB/g)].map((m) => m.slice(1).join('／'))
console.log(JSON.stringify({ 房間: N, 玩家: N * 4, 執行緒: NW, Hz: HZ, '每房戰況封包／秒': +(rate.reduce((a, b) => a + b, 0) / N / SEC).toFixed(1), '平均封包位元組': Math.round(B.reduce((a, o) => a + o.by, 0) / rate.reduce((a, b) => a + b, 0)), '戰況最長間隔毫秒': Math.round(Math.max(...B.map((o) => o.gap))), '階段': [...new Set(B.map((o) => o.S && o.S.ph))].join(','), '處理器%／忙碌%・最長一格／記憶體': cpu, '警報': (srv.out.match(/ALERT.*/g) || []).slice(0, 5) }, null, 1))
for (const o of B) o.net.close(); srv.kill(); br.kill(); await sleep(500); fs.rmSync(DIR, { recursive: true, force: true }); process.exit(0)
