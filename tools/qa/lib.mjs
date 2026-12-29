// 驗收帳號開真的網頁（登入狀態在 ../OLDLAND-驗收帳號/chrome/pNN，這裡不讀取、不顯示憑證）
import { launch, connect, evaluate } from '../cdp.mjs'
export const DIR = process.env.QA_DIR || 'C:/Users/FANG/Desktop/Project/OLDLAND-驗收帳號', U = { int: 'https://5432123-ctrl.github.io/oldland-survivors/', beta: 'https://5432123-ctrl.github.io/oldland-survivors/beta/' }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const T0 = Date.now(); let bad = 0; export const fails = () => bad
export const ok = (c, m, x) => { if (!c) bad++; console.log(((Date.now() - T0) / 1000).toFixed(0) + 's', (c ? '✓ ' : '✗ ') + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) }
export async function open(st, no, base = 9700) {
    const port = base + no, p = await launch({ port, profile: `${DIR}/chrome/p${String(no).padStart(2, '0')}`, args: ['--host-resolver-rules=MAP nothing.invalid 127.0.0.1', '--disable-component-update', '--use-angle=d3d11', '--ignore-gpu-blocklist'] })
    const c = await connect(port), errs = [], ev = (s) => evaluate(c, s), until = async (x, ms = 20000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(200) } return false }
    await c.send('Page.enable'); await c.send('Runtime.enable'); c.on('Runtime.exceptionThrown', (e) => errs.push(((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text).slice(0, 200)))
    const P = { c, ev, until, errs, async go() { await c.send('Page.navigate', { url: U[st] }); const a = await until('window.OLAccount && OLAccount.user && OLAccount.client && window.__game && __game.ACCT.ready', 45000), b = a && await until(`__game.gstate === 'town' || (__game.gstate === 'menu' && (__game.lgEnter(), false))`, 30000); if (!b) throw new Error(no + ' 沒有進村'); await sleep(1500); await ev(`(() => { for (const id of ['#ann', '#info', '#dyeTip']) { const e = document.querySelector(id); if (e) e.classList.add('hidden') } return 1 })()`) },
        async close() { await until('!__game.ACCT.dirty && !__game.ACCT.busy', 8000); try { const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r }); w.send('{"id":1,"method":"Browser.close"}') } catch (_) { p.kill() } await sleep(1200) } }
    await P.go(); return P
}
