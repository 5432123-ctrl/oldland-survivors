// 創辦人驗收帳號：每個帳號一個獨立的 Chrome 使用者資料夾（登入狀態只留在這台電腦的那個資料夾；這支不讀取、不顯示登入憑證）。
//   node tools/qa/profiles.mjs create [名字 …]      用訪客登入內測服並取名（已經有角色的跳過）
//   node tools/qa/profiles.mjs check beta|int [名字 …]  開啟檢查：角色、職業、裝備、測試者權限；SHOT=<資料夾> 存截圖
//   node tools/qa/profiles.mjs links                產生桌面捷徑
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launch, connect, evaluate, CHROME } from '../cdp.mjs'
import { ACCOUNTS } from './presets.mjs'
export const DIR = process.env.QA_DIR || 'C:/Users/FANG/Desktop/Project/OLDLAND-驗收帳號'
const URLS = { int: 'https://5432123-ctrl.github.io/oldland-survivors/', beta: 'https://5432123-ctrl.github.io/oldland-survivors/beta/' }
// 不下載 Chrome 內建模型與元件（每個資料夾都會各下載一份，很佔硬碟）
const FL = ['--no-first-run', '--no-default-browser-check', '--disable-component-update', '--disable-sync', '--disable-features=OptimizationGuideModelDownloading,OptimizationHintsFetching,OptimizationTargetPrediction,OptimizationGuideOnDeviceModel']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), [mode, ...A] = process.argv.slice(2)
const prof = (i) => path.join(DIR, 'chrome', 'p' + String(i + 1).padStart(2, '0')).replace(/\\/g, '/')
const until = async (c, x, ms = 45000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, x).catch(() => false)) return true; await sleep(300) } return false }
async function withPage(i, url, f) {
    fs.mkdirSync(prof(i), { recursive: true }); const port = 9600 + i, p = await launch({ port, profile: prof(i), args: ['--host-resolver-rules=MAP nothing.invalid 127.0.0.1', ...FL] })
    try { const c = await connect(port); await c.send('Page.enable'); await c.send('Page.navigate', { url }); if (!(await until(c, 'window.OLAccount && window.__game && window.OL_CONFIG'))) throw new Error('頁面沒有載入'); return await f(c) }
    finally { try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r }); w.send('{"id":1,"method":"Browser.close"}') } catch (_) { p.kill() } await sleep(1500) } // 正常關閉，登入狀態才會寫進資料夾
}
const town = async (c) => { await until(c, 'window.OLAccount.user && window.OLAccount.client && window.__game.ACCT.ready'); return until(c, `window.__game.gstate === 'town' || (window.__game.gstate === 'menu' && (window.__game.lgEnter(), false))`) }
if (mode === 'create') for (const [i, [nm]] of ACCOUNTS.entries()) {
    const only = A.slice(); if (only.length && !only.includes(nm)) continue
    try { console.log(nm, await withPage(i, URLS.int, async (c) => {
        await sleep(3000); if (await evaluate(c, '!!window.OLAccount.user')) return '已經有登入，跳過'
        await evaluate(c, '(window.OLAccount.signInGuest(), 1)')
        if (!(await until(c, `window.OLAccount.user && window.__game.ACCT.ready && window.__game.gstate === 'create'`))) return '✗ 沒有到建立角色：' + await evaluate(c, 'window.__game.gstate')
        await evaluate(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = ${JSON.stringify(nm)}; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
        if (!(await until(c, `window.__game.gstate === 'town'`))) return '✗ 沒有進村：' + await evaluate(c, `window.__game.gstate + ' ' + (document.querySelector('#crTip,.crtip') || {}).textContent`)
        await until(c, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy && window.__game.ACCT.rev > 0', 15000); return '✓ 建立完成 ' + await evaluate(c, `window.__game.ACCT.name + ' rev ' + window.__game.ACCT.rev`)
    })) } catch (e) { console.log(nm, '✗', e.message.slice(0, 200)) }
}
if (mode === 'check') { const st = A.shift(), Q = [...ACCOUNTS.entries()].filter(([, [nm]]) => !A.length || A.includes(nm)); await Promise.all(Array.from({ length: 4 }, async () => { for (let q; (q = Q.shift());) { const [i, [nm]] = q // 同時開 4 個
    try { console.log(nm, JSON.stringify(await withPage(i, URLS[st], async (c) => {
        const errs = []; await c.send('Runtime.enable'); c.on('Runtime.exceptionThrown', (e) => errs.push((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text))
        if (!(await town(c))) return { err: '沒有進村', s: await evaluate(c, 'window.__game.gstate') }
        await until(c, 'window.__game.TRADE.T.on !== null', 6000); const o = await evaluate(c, `(() => { const g = window.__game, s = g.save, r = s.job[s.cls] || {}; return { n: g.ACCT.name, role: g.ACCT.role, cls: s.cls, lv: r.lv, sk: r.load, nodes: Object.keys(r.n || {}).length, eq: Object.values(s.eq).filter(Boolean).map((x) => x.k + '+' + (x.e || 0)).join(' '), bag: s.bag.filter(Boolean).length, gold: s.gold, dia: s.dia, trade: g.TRADE && g.TRADE.T.on, firsts: [...(g.ACCT.firsts || [])].map((x) => x.replace(/@.*/, '')).reduce((a, k) => (a[k] = (a[k] || 0) + 1, a), {}), ver: (document.documentElement.innerHTML.match(/v=(\\d+)/) || [])[1] } })()`)
        if (process.env.SHOT) { fs.mkdirSync(process.env.SHOT, { recursive: true }); await evaluate(c, `(() => { for (const id of ['#ann', '#info', '#dyeTip']) { const e = document.querySelector(id); if (e) e.classList.add('hidden') } return 1 })()`); const r = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 }); fs.writeFileSync(path.join(process.env.SHOT, `${st}-${String(i + 1).padStart(2, '0')}.jpg`), Buffer.from(r.data, 'base64')) }
        await until(c, '!window.__game.ACCT.dirty && !window.__game.ACCT.busy', 8000); return { ...o, errs: errs.slice(0, 2) }
    }))) } catch (e) { console.log(nm, '✗', e.message.slice(0, 200)) } } })) }
if (mode === 'links') {
    const T = [['1 Beta（小瑪莉、活躍、招魂用測試錢包）', URLS.beta], ['2 內測服（全部是真實存檔）', URLS.int]], L = []
    for (const [d, u] of T) { fs.mkdirSync(path.join(DIR, d), { recursive: true }); L.push([path.join(DIR, d, '00 全新新手（第一次按會是登入畫面）.lnk'), path.join(DIR, 'chrome', 'p00'), u]); ACCOUNTS.forEach(([nm], i) => L.push([path.join(DIR, d, `${String(i + 1).padStart(2, '0')} ${nm}.lnk`), prof(i), u])) }
    const ps = L.map(([f, p, u]) => `$s=$w.CreateShortcut('${path.resolve(f)}');$s.TargetPath='${path.resolve(CHROME)}';$s.Arguments='--user-data-dir="${path.resolve(p)}" ${FL.join(' ')} --new-window ${u}';$s.Save()`).join('\n')
    const tmp = path.join(DIR, 'links.ps1'); fs.writeFileSync(tmp, '\ufeff$w=New-Object -ComObject WScript.Shell\n' + ps); execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp]); fs.unlinkSync(tmp); console.log('捷徑', L.length)
}
process.exit(0)
