// 線上團本實測：用四個驗收帳號在真的網頁組隊、開打，看王有沒有扣血、四邊是不是同一場。
//   node tools/qa/raid-smoke.mjs beta|int <王代號> <四個帳號編號> [觀察次數，每次 3.5 秒]
//   例：node tools/qa/raid-smoke.mjs beta gobking 5,6,7,8
//   BOT=1：每一頁用 tools/raid-bot.js 模擬按鍵照機制打（不改角色數值），打到分出勝負，再列出獎勵與存檔前後差（觀察次數給 170，約 10 分鐘）
// 上線檢核用：團本服務換版後一定要跑（結果「失敗」就不能開放團本）。會留下真的團本場次紀錄。
import fs from 'node:fs'
import { launch, connect, evaluate } from '../cdp.mjs'
const BOT = process.env.BOT ? fs.readFileSync(new URL('../raid-bot.js', import.meta.url), 'utf8') : ''
const SAVE = `JSON.stringify((() => { const s = __game.save, m = {}; for (const o of [...s.bag, ...(s.box || [])]) if (o) m[o.k + (o.e ? '+' + o.e : '')] = (m[o.k + (o.e ? '+' + o.e : '')] || 0) + (o.n || 1); return { g: s.gold, d: s.dia | 0, m } })())`
const DIR = process.env.QA_DIR || 'C:/Users/FANG/Desktop/Project/OLDLAND-驗收帳號'
const [site, boss, idl, nn] = process.argv.slice(2), ids = idl.split(',').map(Number), N = Number(nn || 9), U = site === 'play' ? 'https://play.oldland.tw/' : 'https://5432123-ctrl.github.io/oldland-survivors/' + (site === 'beta' ? 'beta/' : '')
if (!['beta', 'int', 'play'].includes(site) || (site === 'play' && !BOT)) throw new Error('用法：beta|int|play；play（公開服，P2-04D）一定要 BOT=1，而且只能在重置前的維護中執行')
let gain = null
const sl = (m) => new Promise((r) => setTimeout(r, m)), P = [], T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1), ...a), err = []
const until = async (c, x, ms) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, x).catch(() => 0)) return true; await sl(250) } return false }
let code = 1; const ALL = []
async function end() { await Promise.all(P.map(async ({ port, p }) => { try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r }); w.send('{"id":1,"method":"Browser.close"}') } catch (_) { p.kill() } })); await sl(1500); process.exit(code) }
setTimeout(end, 60000 + N * 3500)
const open = async (i) => {
    const port = 9800 + i, p = await launch({ port, profile: DIR + '/chrome/p' + String(i).padStart(2, '0'), args: ['--host-resolver-rules=MAP nothing.invalid 127.0.0.1', '--disable-component-update', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--window-size=700,400'] }); P.push({ port, p })
    const c = await connect(port); await c.send('Page.enable'); await c.send('Runtime.enable'); c.on('Runtime.exceptionThrown', (e) => err.push(i + ' ' + ((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text).slice(0, 200)))
    await c.send('Emulation.setDeviceMetricsOverride', { width: 700, height: 390, deviceScaleFactor: 1, mobile: false }); await c.send('Page.navigate', { url: U })
    await until(c, 'window.OLAccount && OLAccount.user && OLAccount.client && __game.ACCT.ready', 30000); await until(c, `__game.gstate === 'town' || (__game.gstate === 'menu' && (__game.lgEnter(), false))`, 20000); return c
}
const RM = '(__game.RAID.R.st || {}).room', ME = `(((${RM} || {}).mem || []).find((m) => m.me) || {})`
const press = async (c, sel, done, pre) => { for (let n = 1; n <= 5; n++) { if (await evaluate(c, done).catch(() => 0)) return n - 1; await until(c, `(() => { if (__game.RAID.R.busy) return false; const e = document.querySelector('${sel}'); if (!e) return false; ${pre || ''}; e.click(); return true })()`, 4000); if (await until(c, done, 4000)) return n } throw new Error('按不動 ' + sel + ' ' + await evaluate(c, 'JSON.stringify([__game.RAID.R.msg, __game.RAID.R.boss])')) }
try {
    const C = await Promise.all(ids.map(open)); ALL.push(...C); log('進村', C.length); await sl(6000)
    const s0 = BOT ? await Promise.all(C.map((c) => evaluate(c, SAVE).then(JSON.parse))) : null
    for (const c of C) await evaluate(c, '(__game.RAID.open(), 1)'); await Promise.all(C.map((c) => until(c, '__game.RAID.R.known', 8000)))
    await Promise.all(C.map((c) => press(c, '[data-a="leave"]', `!(${RM})`)))
    await press(C[0], `[data-a="boss"][data-b="${boss}"]`, `__game.RAID.R.boss === '${boss}'`)
    await press(C[0], '[data-a="create"]', `!!(${RM})`); const rc = await evaluate(C[0], `${RM}.code`)
    await Promise.all(C.slice(1).map((c) => press(c, '[data-a="join"]', `!!(${RM})`, `document.querySelector('#raidCode').value = '${rc}'`)))
    await Promise.all(C.slice(1).map((c) => press(c, '[data-a="ready"]', `!!${ME}.r`)))
    await until(C[0], `${RM}.mem.length === ${ids.length} && ${RM}.mem.every((m) => m.l || m.r)`, 10000)
    await press(C[0], '[data-a="start"]', `${RM}.state === 'run' || __game.RAID.R.entering || !!__game.RAID.B`)
    const inn = await Promise.all(C.map((c) => until(c, '__game.RAID.B && __game.RAID.B.S', 30000))); log('進場', inn.join())
    for (const c of C) await evaluate(c, `(window.__pk = setInterval(() => { const B = __game.RAID.B, e = document.querySelector('#raidCardRow > *'); if (B && B.cards && e) e.click() }, 700), 1)`)
    if (BOT) for (const c of C) await evaluate(c, BOT)
    const h = []
    for (let k = 0; k < N; k++) {
        await sl(3500); const v = await Promise.all(C.map((c) => evaluate(c, '(() => { const g = __game, B = g.RAID.B, S = B && B.S, p = g.G && g.G.p; return S ? [Math.round(S.t), S.ph, S.res || "-", Math.round(S.x), Math.round(S.y), Math.round(S.hp), p ? Math.round(p.hp) : -1] : null })()').catch(() => null)))
        h.push(v); if (!BOT || k % 6 === 0 || v.some((x) => x && x[2] !== '-')) log(v.map((x) => x ? `${x[0]}秒 階段${x[1]} ${x[2]} 王(${x[3]},${x[4]}) ${x[5]} 自己${x[6]}` : '—').join(' ｜ '))
        if (BOT && v.every((x) => !x || x[2] !== '-')) break
    }
    if (BOT) {
        await sl(9000); console.log('結算畫面', JSON.stringify(await Promise.all(C.map((c) => evaluate(c, `[...document.querySelectorAll('[id^="raid"]')].filter((e) => e.offsetParent && e.innerText).map((e) => e.innerText.replace(/\\s+/g, ' ').slice(0, 260)).slice(0, 2)`)))))
        const s1 = await Promise.all(C.map((c) => evaluate(c, SAVE).then(JSON.parse))); gain = s1.map((b, i) => Object.keys(b.m).some((k) => (b.m[k] || 0) > (s0[i].m[k] || 0))); s1.forEach((b, i) => { const a = s0[i], d = {}; for (const k of new Set([...Object.keys(a.m), ...Object.keys(b.m)])) if ((a.m[k] || 0) !== (b.m[k] || 0)) d[k] = (b.m[k] || 0) - (a.m[k] || 0); console.log('存檔變化', ids[i], '金幣', b.g - a.g, '鑽石', b.d - a.d, JSON.stringify(d)) })
    }
    const f = h[0].filter(Boolean), l = h[h.length - 1].filter(Boolean), fell = f.length === ids.length && l.length === ids.length && l.every((x, i) => x[5] < f[i][5]), syn = h.filter((v) => v.every(Boolean) && Math.max(...v.map((x) => x[5])) - Math.min(...v.map((x) => x[5])) <= f[0][5] * 0.01).length
    const won = l.every((x) => x[2] === 'win'), paid = !!gain && gain.every(Boolean)
    code = inn.every(Boolean) && fell && !err.length && (site !== 'play' || (won && paid)) ? 0 : 1
    log(code ? '失敗' : '通過', '王有扣血', fell, '打贏', won, '獎勵入帳', paid, `四邊血量一致 ${syn}／${h.length}`, '頁面錯誤', JSON.stringify(err.slice(0, 3)))
} catch (e) { log('失敗', e.stack.slice(0, 300)); for (const c of ALL) console.log(await evaluate(c, `(() => { const R = __game.RAID.R, e = document.querySelector('[data-a="join"]'), i = document.querySelector('#raidCode'); const net = performance.getEntriesByType('resource').filter((x) => /rest\\/v1/.test(x.name)).slice(-14).map((x) => x.name.split('/').pop().slice(0, 18) + ' ' + Math.round(x.startTime) + '+' + Math.round(x.duration)); return JSON.stringify({ now: Math.round(performance.now()), hid: document.hidden, net, state: __game.gstate, busy: R.busy, msg: R.msg, on: R.on, room: (R.st || {}).room ? [R.st.room.code, R.st.room.mem.length] : null, join: e ? [e.disabled, e.offsetParent !== null] : null, code: i && i.value, txt: (document.querySelector('#raid') || {}).innerText.replace(/\\s+/g, ' ').slice(0, 400) }) })()`).catch((x) => x.message)) }
await end()
