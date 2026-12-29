// 團本伺服器主持・瀏覽器：一位隊員用真正的遊戲頁面（無頭 Chrome），另外三位是測試玩家；中繼與團本伺服器都在本機。看畫面、選卡、移動、生命是否跟著服務。
//   node tools/test-p0-c-page.mjs [--shots 資料夾] [--boss gobking|lichlord] [--mobile] [--n 隊伍人數 2～4] [--port 起始埠]　　埠 預設 54424（中繼）、54425（網頁）、54426（Chrome）
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate } from './cdp.mjs'
import { Bot } from './raidsrv/bot.mjs'
import { sampleSave } from './raidsrv/sample.mjs'
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] || true }
const SHOTS = arg('shots', ''), BOSS = arg('boss', 'gobking'), MOB = process.argv.includes('--mobile'), N = Math.min(4, Math.max(2, +arg('n', 4))), HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), PORT = +arg('port', 54424), MQ = PORT, WEB = PORT + 1, CDP = PORT + 2, DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'raidpage-'))
let pass = 0, fail = 0; const ok = (c, n, x) => { c ? pass++ : fail++; console.log((c ? '✓ ' : '✗ ') + n + (c || x === undefined ? '' : ' ' + JSON.stringify(x).slice(0, 500))) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), W = {}; new Function('window', fs.readFileSync(path.join(ROOT, 'src/net.js'), 'utf8'))(W)
const kids = [], node = (f, a) => { const p = spawn(process.execPath, [path.join(HERE, f), ...a.map(String)], { stdio: ['ignore', 'pipe', 'pipe'] }); p.out = ''; for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { p.out += d }); kids.push(p); return p }
const T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp3': 'audio/mpeg', '.json': 'application/json' }
const web = http.createServer((q, s) => {
    let p = decodeURIComponent(new URL(q.url, 'http://x').pathname); if (p === '/') p = '/index.html'; const f = path.join(ROOT, p)
    if (!f.startsWith(path.normalize(ROOT)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end() }
    let b = fs.readFileSync(f); if (p === '/src/config.js') b = Buffer.from(b.toString().replace(/supabaseUrl:\s*'[^']*'/, "supabaseUrl: ''").replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: ''")) // 不連任何帳號後台
    s.writeHead(200, { 'content-type': T[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); s.end(b)
}).listen(WEB, '127.0.0.1')
const CLS = ['knight', 'archer', 'mage', 'swordsman'].slice(0, N), KEY = 'cd'.repeat(32), sk = (i) => String(i + 1).repeat(64), mem = CLS.map((c, i) => ({ s: i, n: ['你', '阿弓', '小法', '武藏'][i], c, sk: sk(i), save: sampleSave(c, 4, 10), un: [], soul: null, left: false }))
fs.writeFileSync(DIR + '/r.json', JSON.stringify([{ id: 'demo1', key: KEY, boss: BOSS, n: N, limit: 480, grace: 140, el: 0, mem }]))
const view = (i) => ({ id: 'demo1', key: KEY, sk: sk(i), boss: BOSS, srv: true, me: i, state: 'run', mem: mem.map((x) => ({ s: x.s, n: x.n, c: x.c, on: true })) })
let code = 1, cc = null
try {
    node('raid-lag/broker.mjs', [MQ, 'limit']); kids.push(await launch({ port: CDP, profile: DIR + '/prof', w: MOB ? 844 : 1280, h: MOB ? 390 : 720 }))
    const c = cc = await connect(CDP), ev = (x) => evaluate(c, x), until = async (x, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(x).catch(() => 0)) return true; await sleep(200) } return false }
    const errs = []; c.on('Runtime.exceptionThrown', (e) => errs.push((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text)); await c.send('Runtime.enable'); await c.send('Page.enable')
    if (MOB) { await c.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true }); await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) }
    await c.send('Page.navigate', { url: `http://127.0.0.1:${WEB}/` }); await until(`window.__game && window.OLNet && document.readyState === 'complete'`); await sleep(1500)
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(SHOTS, `${BOSS}-${MOB ? 'm-' : ''}${N < 4 ? N + 'p-' : ''}${n}.jpg`), Buffer.from(r.data, 'base64')) }
    const prep = await ev(`(async () => { const g = window.__game, R = g.RAID; Object.assign(g.save, ${JSON.stringify(mem[0].save)}); await Promise.all([g.loadSet(R.BOSSES['${BOSS}'].set || 'raid'), g.loadSet('goblin')]); const n = window.OLNet.create({ url: 'ws://127.0.0.1:${MQ}', base: 'raidtest/v1/dev', id: 'page', subs: [], onStatus() {}, onMsg: (t, b) => R.msg(t, b) }); window.__n = n; g.NET.c = n; return 1 })()`)
    ok(prep === 1, '頁面載入、素材與中繼就緒', [prep, errs])
    const srv = node('raidsrv/raid-server.mjs', ['--mqtt', `ws://127.0.0.1:${MQ}`, '--rooms', DIR + '/r.json', '--devhp', '0.25'])
    const bots = [1, 2, 3].slice(0, N - 1).map((i) => { const b = { bot: null }; b.net = W.OLNet.create({ url: `ws://127.0.0.1:${MQ}`, base: 'raidtest/v1/dev', id: 'b' + i, subs: [], onStatus() { }, onMsg: (t, x) => b.bot && b.bot.msg(t, x) }); return b }); await sleep(800)
    bots.forEach((b, k) => { b.bot = new Bot({ rm: view(k + 1), save: mem[k + 1].save, net: b.net }) })
    let last = performance.now(), live = true; (function loop() { const n = performance.now(); let dt = Math.min(0.25, (n - last) / 1000); last = n; while (dt > 1e-4) { const s = Math.min(1 / 30, dt); for (const b of bots) b.bot.step(s); dt -= s } if (live) setTimeout(loop, 15) })()
    await ev(`(() => { const g = window.__game; g.RAID.R.next = { rm: ${JSON.stringify(view(0))}, t: 0, limit: 480, grace: 140, nf: '', nfWhy: '', late: false }; g.startGame.raid = true; try { g.startGame(0, 0) } finally { g.startGame.raid = false } return 1 })()`)
    ok(await until(`window.__game.RAID.B && window.__game.RAID.B.S && window.__game.RAID.B.srv === 'cli'`), '頁面進入伺服器主持的戰場，收到戰況', [errs, srv.out.slice(-400)])
    ok(await until(`!document.querySelector('#raidCards').classList.contains('hidden') && document.querySelectorAll('#raidCardRow > *').length >= 2`), '選卡視窗出現（選項由服務抽）'); await sleep(400); await shot('1-cards')
    const n0 = await ev(`window.__game.RAID.B.log.length`); await ev(`document.querySelector('#raidCardRow > *').click()`); await sleep(200); if (await ev(`window.__game.RAID.B.log.length === ${n0} && !!window.__game.RAID.B.cards`)) { await sleep(1200); await ev(`document.querySelector('#raidCardRow > *').click()`) }
    ok(await until(`window.__game.RAID.B.log.length > ${n0}`, 5000), '點選後由服務確認、能力生效')
    await ev(`window.__t = setInterval(() => { const g = window.__game, B = g.RAID.B, G = g.G, j = g.joy; if (!B || !B.S || !G) return; const c = document.querySelector('#raidCardRow > *'); if (B.cards && c && B.cardT > 1.2) c.click(); const p = G.p, a = Math.atan2(p.y - B.S.y, p.x - B.S.x) + 0.3, dx = B.S.x + Math.cos(a) * 150 - p.x, dy = B.S.y + Math.sin(a) * 105 - p.y; j.on = Math.hypot(dx, dy) > 12; j.ox = j.oy = 0; const q = Math.atan2(dy, dx); j.x = Math.cos(q) * 60; j.y = Math.sin(q) * 60 }, 60)`)
    ok(await until(`window.__game.RAID.B.S.ph > 0`, 40000), '開打'); await sleep(6000); await shot('2-fight')
    const d = []; for (let i = 0; i < 20; i++) { d.push(await ev(`(() => { const g = window.__game, B = g.RAID.B, p = g.G.p, u = B.u; return [p.hp, u.hp, p.maxHp, u.mh, Math.hypot(p.x - u.x, p.y - u.y), p.dead ? 1 : 0, u.dn] })()`)); await sleep(300) }
    const avg = (f) => d.reduce((a, x) => a + f(x), 0) / d.length
    ok(avg((x) => Math.abs(x[0] - x[1]) / x[3]) < 0.08 && d.every((x) => Math.abs(x[2] - x[3]) < 1), `頁面的生命跟著服務（平均差 ${(avg((x) => Math.abs(x[0] - x[1]) / x[3]) * 100).toFixed(1)}%）`, d.slice(0, 4))
    ok(avg((x) => x[4]) < 90, `位置一致（含延遲差，平均 ${avg((x) => x[4]).toFixed(0)}）`)
    await until(`window.__game.RAID.B.S.ph >= 2 && !window.__game.RAID.B.S.sf`, 60000); await sleep(2500); await shot('3-phase2')
    if (BOSS === 'gobking') { ok(await until(`(window.__game.RAID.B.S.m || {}).k === 'chain' || window.__game.RAID.B.S.res`, 60000) && await ev(`(() => { const m = window.__game.RAID.B.S.m || {}; return m.k === 'chain' && !!m.st === ${N > 2} })()`), N > 2 ? '第二階段的鎖鏈：頁面收到鎖樁（P1-05）' : '第二階段的鎖鏈：兩人隊沒有鎖樁，一位隊友就能解開（P1-05E）'); await sleep(900); await shot('3b-chain') }
    else {
        // 團本專屬的狀態圖示：在真的團本裡逐一設定（同一格內改完就還原，不影響戰鬥），確認讀得到、結束後會消失，而且登記的每一個都驗到
        const st = await ev(`(() => { const R = window.__game.RAID.B, S = R.S, p = window.__game.Gx.p, me = R.me, L = OL_ST.keys().filter((k) => /^raid_/.test(k)), save = { sl: S.sl, lg: S.lg, ph: S.ph, br: S.br, m: S.m, res: S.res, sf: S.sf, ot: S.ot, x: p.x, y: p.y, dead: p.dead }, miss = []
            const base = () => { S.sl = {}; S.lg = 0; S.ph = 2; S.br = [0, 0, 0, 0]; S.res = null; S.sf = 0; S.ot = 0; p.dead = false }, on = (k) => !!OL_ST._def.get(k).d.read()
            const set = { raid_soul: () => { S.sl = { [me]: [0, 0, S.t + 9] } }, raid_dim: () => { S.lg = -1 }, raid_glow: () => { S.lg = 1 }, raid_ward: () => { S.ph = 3; S.br = [S.t + 9, S.t + 9, S.t + 9, S.t + 9]; let hit = false; for (let a = 0; a < 64 && !hit; a++) for (let d = 0; d < 620 && !hit; d += 40) { p.x = Math.cos(a / 10) * d; p.y = Math.sin(a / 10) * d * 0.7; hit = on('raid_ward') } } }
            for (const k of L) { base(); if (on(k)) miss.push(k + ' 沒設定就有'); if (!set[k]) { miss.push(k + ' 沒有驗證'); continue } set[k](); if (!on(k)) miss.push(k); base(); if (on(k)) miss.push(k + ' 沒有消失') }
            for (const k of ['sl', 'lg', 'ph', 'br', 'm', 'res', 'sf', 'ot']) S[k] = save[k]; p.x = save.x; p.y = save.y; p.dead = save.dead; return { n: L.length, miss } })()`)
        ok(st.n >= 4 && !st.miss.length, `團本專屬狀態 ${st.n} 個都讀得到、結束後都會消失`, st)
        // P1-05C：魂燈明暗、離魂、守燈——第一次看到各拍一張（頁面這位只繞著王走，機制多半會失敗）
        const W3 = { guard: 'S.bw', soul: 'S.sl && S.sl[0] && !S.m', dim: '(S.lg || 0) < 0 && !S.m && !S.sf', glow: '(S.lg || 0) > 0 && !S.m && !S.sf && !S.vu' }, seen = {}
        for (const t0 = Date.now(); Date.now() - t0 < 100000 && Object.keys(seen).length < 4;) { for (const k in W3) if (!seen[k] && await ev(`(() => { const S = window.__game.RAID.B.S; return !S.res && !!(${W3[k]}) })()`)) { seen[k] = await ev(`[...document.querySelectorAll('#olst .it:not(.off)')].map((e) => e.textContent).join(' ')`); await sleep(350); await shot('3b-' + k) } if (await ev(`!!window.__game.RAID.B.S.res`)) break; await sleep(100) }
        ok(seen.soul !== undefined || seen.dim !== undefined || seen.glow !== undefined, '巫妖王的新狀態出現在頁面（魂燈明暗、離魂）', seen); console.log('  狀態列：', JSON.stringify(seen))
    }
    ok(await until(`window.__game.RAID.B.S.res`, 200000), '打到分出勝負'); await sleep(3500); await shot('4-end')
    ok(await ev(`window.__game.RAID.B ? window.__game.RAID.B.bad : 0`) === 0, '沒有簽章錯誤'); ok(errs.length === 0, '頁面沒有程式錯誤', errs.slice(0, 3))
    live = false; for (const b of bots) b.net.close(); code = fail ? 1 : 0
} catch (e) { fail++; console.log('✗ 例外', e.stack) }
console.log(`\n${pass} 通過, ${fail} 失敗`); if (cc) await Promise.race([cc.send('Browser.close').catch(() => 0), sleep(2000)]); for (const k of kids) k.kill(); web.close(); await sleep(600); try { fs.rmSync(DIR, { recursive: true, force: true }) } catch { } process.exit(code)
