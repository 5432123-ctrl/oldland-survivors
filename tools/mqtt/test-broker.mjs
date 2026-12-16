// 自架 MQTT broker 的隔離測試（直接連 VPS 本機的 listener，不經過 Caddy；用遊戲自己的 src/net.js）。
// 在 VPS 上：docker run --rm --network host -v /opt/oldland-mqtt:/t -w /t node:22-alpine node test-broker.mjs
//   （net.js 要放在同一個目錄）。檢查：同環境互通、不同環境（mount_point）互不相通、非遊戲主題被擋、$SYS 讀不到、
//   監控 listener 不能碰遊戲主題、超過大小上限的封包被拒。
import fs from 'node:fs'
import net from 'node:net'
globalThis.window = globalThis
new Function(fs.readFileSync(new URL('./net.js', import.meta.url), 'utf8'))()
const E = process.env, INT = `ws://127.0.0.1:${E.OLM_INT || 9011}/int`, PUB = `ws://127.0.0.1:${E.OLM_PUB || 9013}/pub`, R = 'oldland-survivors/v1/' // 埠可用環境變數換（test-limit.sh 的隔離 broker）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let n = 0, bad = 0
const ok = (c, name, got) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + name + (c ? '' : '  → ' + JSON.stringify(got))) }
function client(url, base, subs) {
    const got = []
    const c = window.OLNet.create({ url, base, id: Math.random().toString(36).slice(2, 8), subs, onMsg: (s, b) => got.push([s, Buffer.from(b).toString()]), onStatus() { } })
    c.got = got
    return c
}
const online = async (...cs) => { for (let i = 0; i < 50 && cs.some((c) => !c.online); i++) await sleep(100); return cs.every((c) => c.online) }

const a = client(INT, R + 'town1', ['c', 'p/#']), b = client(INT, R + 'town1', ['c', 'p/#'])
const p = client(PUB, R + 'town1', ['c', 'p/#']), q = client(PUB, R + 'pub1', ['c'])
const beta = client(INT, R + 'beta1', ['c'])
ok(await online(a, b, p, q, beta), '五個連線都連上（內測服入口 3、公開測試服入口 2）')
a.pub('c', 'hello-int'); q.pub('c', 'hello-pub'); await sleep(500)
ok(b.got.some((x) => x[1] === 'hello-int'), '同環境同頻道：收得到')
ok(!p.got.some((x) => x[1] === 'hello-int'), '公開測試服入口訂同名頻道 town1：收不到內測服的訊息（mount_point 隔離）', p.got)
ok(!beta.got.some((x) => x[1] === 'hello-int'), '同一入口的 beta1 頻道收不到 town1（頻道隔離照舊）')
p.pub('c', 'from-pub-town1'); await sleep(400)
ok(!a.got.some((x) => x[1] === 'from-pub-town1') && !b.got.some((x) => x[1] === 'from-pub-town1'), '公開測試服入口發到 town1：內測服收不到')

// 非遊戲主題：被 ACL 擋（另一個人訂同一個主題也收不到）
const x1 = client(INT, 'other/app', ['t']), x2 = client(INT, 'other/app', ['t'])
await online(x1, x2); x1.pub('t', 'relay'); await sleep(400)
ok(!x2.got.length, '非遊戲主題不能拿來當中繼', x2.got)
const s1 = client(INT, '$SYS/broker', ['clients/connected']); await online(s1); await sleep(800)
ok(!s1.got.length, '遊戲入口讀不到 $SYS 統計', s1.got)

// 位置訊息
const wa = client(INT, R + 'town1', ['p/#']); await online(wa); const wid = Math.random().toString(36).slice(2, 8)
const dead = window.OLNet.create({ url: INT, base: R + 'town1', id: wid, subs: [], onMsg() { }, onStatus() { } }); await online(dead)
dead.pub('p/' + wid, '[1,2]'); await sleep(300)
ok(wa.got.some((x) => x[0] === 'p/' + wid && x[1] === '[1,2]'), '位置訊息送得到')

// 超過 64 KB 的封包：broker 斷開那個連線
const big = client(INT, R + 'town1', ['k']); await online(big); const nb = b.got.length
big.pub('c', 'x'.repeat(70000)); await sleep(800)
ok(!b.got.slice(nb).some((x) => x[1].length > 65536), '超過大小上限（64 KB）的封包：不會轉送給別人', { online: big.online, got: b.got.slice(nb).map((x) => x[1].length) })
const ok32 = client(INT, R + 'town1', ['k']); await online(ok32); const n32 = b.got.length
ok32.pub('s/zz', 'y'.repeat(32768)); await sleep(500)
ok(ok32.online && b.got.slice(n32).some((x) => x[0] === 's/zz' && x[1].length === 32768) === false, '觀戰快照大小（32 KB）：送得出去（b 沒訂 s/ 所以收不到）')

// 監控 listener（TCP 1883）：讀得到 $SYS，不能發遊戲主題
const mon = await new Promise((res) => {
    const s = net.connect(+(E.OLM_MON || 1883), '127.0.0.1'), chunks = []
    const str = (t) => { const b = Buffer.from(t); return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]) }
    const pkt = (h, body) => { const len = []; let m = body.length; do { let d = m % 128; m = Math.floor(m / 128); if (m) d |= 128; len.push(d) } while (m); return Buffer.concat([Buffer.from([h, ...len]), body]) }
    s.on('data', (d) => chunks.push(d))
    s.on('connect', () => {
        s.write(pkt(0x10, Buffer.concat([str('MQTT'), Buffer.from([4, 2, 0, 30]), str('mon-test')])))
        setTimeout(() => s.write(pkt(0x82, Buffer.concat([Buffer.from([0, 1]), str('$SYS/broker/clients/connected'), Buffer.from([0])]))), 200)
        setTimeout(() => s.write(pkt(0x30, Buffer.concat([str('int/' + R + 'town1/c'), Buffer.from('from-monitor')]))), 400)
        setTimeout(() => { s.destroy(); res(Buffer.concat(chunks).toString('latin1')) }, 2500)
    })
})
ok(mon.includes('$SYS/broker/clients/connected'), '監控 listener 讀得到 $SYS 統計')
await sleep(300)
ok(!a.got.some((x) => x[1] === 'from-monitor') && !b.got.some((x) => x[1] === 'from-monitor'), '監控 listener 不能發遊戲主題')

for (const c of [a, b, p, q, beta, x1, x2, s1, wa, dead, big, ok32]) c.close()
console.log(`${n - bad}/${n} 通過`)
process.exit(bad ? 1 : 0)
