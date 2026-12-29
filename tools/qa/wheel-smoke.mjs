// 村莊小瑪莉線上實測：用驗收帳號開真的網頁轉（會真的花金幣）。node tools/qa/wheel-smoke.mjs beta|int <帳號編號> <1|10> [截圖資料夾]
//   先確認沒有人正在用這個帳號；同一個帳號一次只能開一站。
import fs from 'node:fs'
import { launch, connect, evaluate } from '../cdp.mjs'
const [st, no, n, out] = process.argv.slice(2), DIR = process.env.QA_DIR || 'C:/Users/FANG/Desktop/Project/OLDLAND-驗收帳號', port = 9640 + +no, U = { int: '', beta: 'beta/' }[st], sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (U === undefined || !['1', '10'].includes(n)) throw new Error('用法：beta|int 帳號編號 1|10')
const p = await launch({ port, profile: `${DIR}/chrome/p${no.padStart(2, '0')}`, args: ['--host-resolver-rules=MAP nothing.invalid 127.0.0.1', '--no-first-run', '--no-default-browser-check', '--disable-component-update', '--disable-sync', '--disable-features=OptimizationGuideModelDownloading,OptimizationGuideOnDeviceModel'] })
let bad = 0; const ok = (c, m, x) => { if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) }
try {
    const c = await connect(port), ev = (s) => evaluate(c, s), until = async (x, ms = 45000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(250) } throw new Error('等不到 ' + x) }
    const errs = []; await c.send('Page.enable'); await c.send('Runtime.enable'); c.on('Runtime.exceptionThrown', (e) => errs.push((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text))
    await c.send('Page.navigate', { url: 'https://5432123-ctrl.github.io/oldland-survivors/' + U }); await until('window.OLAccount && window.__game && window.__game.ACCT && window.__game.ACCT.ready'); await until(`window.__game.gstate === 'town' || (window.__game.gstate === 'menu' && (window.__game.lgEnter(), false))`)
    await until('window.__game.VWH && window.__game.VWH.ready()'); const S = () => ev(`JSON.stringify((() => { const g = window.__game, v = g.VWH.V.info; return { v: (document.querySelector('script[src*="vwheel"]') || {}).src.split('=').pop(), g: g.save.gold, d: g.save.dia | 0, st: [...g.save.bag, ...(g.save.box || []), ...(g.save.wh || [])].reduce((a, x) => a + (x && x.k === 'stone' ? x.n || 1 : 0), 0), tg: v.tg, td: v.tdia, pool: v.pool.length } })())`).then(JSON.parse)
    await ev(`(() => { for (const id of ['#ann', '#info', '#dyeTip']) { const e = document.querySelector(id); if (e) e.classList.add('hidden') } window.__game.VWH.open(); return 1 })()`); await sleep(900); const a = await S(); ok(a.pool === 16 && await ev(`document.querySelectorAll('#vwW .vc').length === 16 && new Set(window.__game.VWH.V.ring).size === 16`), `${st} ?v=${a.v}：16 種獎項都在盤面上`, a)
    await ev(`(document.querySelector('#vwW [data-n="${n}"]').click(), 1)`); await until(`!window.__game.VWH.V.run && !!window.__game.VWH.V.last`, 30000); await sleep(300); const L = JSON.parse(await ev('JSON.stringify(window.__game.VWH.V.last)')), b = await S(), sum = (k) => L.res.filter((x) => x[1] === k).reduce((q, x) => q + +x[2], 0), dg = sum('gold') - 1e4 * n
    if (st === 'int') ok(b.g - a.g === dg && b.d - a.d === sum('dia') && (b.st - a.st === sum('stone') || L.mail), '真實存檔：金幣、鑽石、強化石和結果相同', { 結果: L.res.map((x) => x[1] + '×' + x[2]), 前: a, 後: b })
    else ok(b.tg - a.tg === dg && b.td - a.td === sum('dia') && b.g === a.g && b.d === a.d && b.st === a.st, '測試錢包：金幣、鑽石正確；真實存檔不變', { 結果: L.res.map((x) => x[1] + '×' + x[2]), 前: a, 後: b })
    if (out) { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${out}/live-${st}.png`, Buffer.from(r.data, 'base64')) }
    ok(!errs.length, '沒有程式錯誤', errs.slice(0, 2)); await until('!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 10000)
} catch (e) { bad++; console.log('✗ 中斷：', e.message) } finally { try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r }); w.send('{"id":1,"method":"Browser.close"}') } catch (_) { p.kill() } await sleep(1500) }
process.exit(bad ? 1 : 0)
