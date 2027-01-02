// 自動狩獵低耗能模式與背景續打：本機測試（PGlite＋server.mjs＋真正的 Chrome；不連任何正式環境）。
//   node tools/test-hunt-lp.mjs --mode bg --minutes 8 --hide tab|min      真實的背景節能：量背景狩獵的推進、結算、請求次數
//   node tools/test-hunt-lp.mjs --mode perf --secs 40                     CPU／GPU／記憶體：正常畫面 對 低耗能 對 背景（同一場、同一時間長度）
//   node tools/test-hunt-lp.mjs --mode ui --shots 資料夾                  三個啟動條件、返回、按鍵隔離、停止原因、截圖（桌機與手機尺寸）
//   node tools/test-hunt-lp.mjs --mode flow                               模擬每分鐘才醒一次：完整跑完一場→結算→下一場，核對資料庫
//   node tools/test-hunt-lp.mjs --mode edge                               凍結 10 分鐘、斷線、被其他裝置登入；--mode freeze 用 Chrome 真的凍結網頁 200 秒
//   node tools/test-hunt-lp.mjs --mode thaw --headless [--slow 6]         T-K04：凍結後回到前景的補打（不卡頓、不重複結算、結算資料）與網頁被關掉後的扣時；--slow 模擬慢手機
//   node tools/test-hunt-lp.mjs --mode flow --quota --runs 99               每日免費 60 分鐘用完
//   node tools/test-hunt-lp.mjs --mode eff --headless --minutes 8 [--lp]    前景效率：正常畫面 對 低耗能
//   node tools/test-hunt-lp.mjs --mode flow --dg castle|crypt|forge          其他副本（王的獨立戰場與轉場演出）
//   其他：--base（改用 git 的 origin/main 版本的 src，量「改善前」）、--port 位移、--mobile（手機尺寸＋觸控）、--headless（只驗畫面；背景行為要用有視窗的）、--quick（ui 只跑前景部分）、--limit 分鐘
// Chrome 有視窗、不帶任何關閉背景節能的旗標（soak 測試有帶，所以那邊看不出背景的真實限制）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHROME, connect, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2), has = (k) => argv.includes('--' + k), opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d }
const MODE = opt('mode', 'ui'), O = +opt('port', 0), P = { db: 54571 + O, web: 5521 + O, cdp: 9581 + O }, MOB = has('mobile'), BASE = has('base'), HEAD = has('headless')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const kids = []; let profile = '', bad = 0
const kill = () => { for (const k of kids) try { k.kill() } catch (_) { } try { if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch (_) { } }
const guard = setTimeout(() => { console.error('逾時，收掉測試程式'); kill(); process.exit(2) }, +opt('limit', 25) * 60000)
const ok = (c, t, x = '') => { say(c ? '✓' : '✗', t, x); if (!c) bad++ }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const up = async (u) => { for (let i = 0; i < 100; i++) { try { await fetch(u); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時 ' + u) }
const reqs = []
async function boot() {
    kids.push(spawn(process.execPath, ['tools/pg-mock.mjs', String(P.db)], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, MOCK_EMAIL: 'hunt-lp@example.test' } }), spawn(process.execPath, ['server.mjs', String(P.web)], { cwd: ROOT, stdio: 'ignore' }))
    await up(`http://localhost:${P.db}/__state`); await up(`http://localhost:${P.web}/index.html`)
    profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ollp-'))
    // 有視窗的 Chrome 被別的視窗蓋住時會把頁面當成背景（2026-12-29 誤判過）：關掉這個判斷；切換分頁的背景行為不受影響
    const cp = spawn(CHROME, [...(HEAD ? ['--headless=new'] : []), `--remote-debugging-port=${P.cdp}`, `--user-data-dir=${profile}`, MOB ? '--window-size=560,960' : '--window-size=1296,808', MOB ? '--window-position=1330,10' : '--window-position=20,20', '--autoplay-policy=no-user-gesture-required', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', '--mute-audio', '--disable-features=CalculateNativeWinOcclusion', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' }); kids.push(cp)
    await up(`http://127.0.0.1:${P.cdp}/json/version`); const c = await connect(P.cdp)
    const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    const old = {}, git = (f) => (old[f] ||= execFileSync('git', ['show', 'origin/main:' + f], { cwd: ROOT, maxBuffer: 1 << 27 }))
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url), id = { requestId: e.requestId }, js = (b, t = 'text/javascript') => c.send('Fetch.fulfillRequest', { ...id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: t + '; charset=utf-8' }], body: Buffer.from(b).toString('base64') })
        if (u.port === String(P.db)) if (e.request.method !== 'OPTIONS') reqs.push([Date.now(), u.pathname.split('/').pop()])
        const q = u.hostname !== 'localhost' ? c.send('Fetch.failRequest', { ...id, errorReason: 'BlockedByClient' }) : u.pathname === '/src/config.js' ? js(cfg) // 絕不連到外面
            : BASE && /^\/src\/(game|hunt)\.js$/.test(u.pathname) ? js(git(u.pathname.slice(1))) : c.send('Fetch.continueRequest', id)
        q.catch(() => { })
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Performance.enable')
    if (MOB) { await c.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }); await c.send('Emulation.setDeviceMetricsOverride', { width: +opt('vp', '390x844').split('x')[0], height: +opt('vp', '390x844').split('x')[1], deviceScaleFactor: opt('shots', '') ? 2 : 3, mobile: !opt('shots', '') }); // 截圖時只套尺寸：手機模擬＋截圖會讓無頭 Chrome 卡住（同 tools/hunt-shots.mjs 的 SHOT_MOB=0）
        if (!opt('shots', '')) await c.send('Emulation.setTouchEmulationEnabled', { enabled: true }) }
    const ev = (x) => evaluate(c, x), until = async (x, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(250) } throw new Error('等不到：' + x + '　目前 ' + await ev('window.__game && window.__game.gstate').catch(() => '?')) }
    c.on('Page.frameNavigated', (e) => { if (!e.frame.parentId) say('頁面載入', e.frame.url, e.type) }); c.on('Page.frameRequestedNavigation', (e) => say('頁面要求跳轉', e.reason, e.url)); c.on('Inspector.targetCrashed', () => say('頁面當掉')); c.on('Runtime.exceptionThrown', (e) => say('例外', String(e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text).slice(0, 300)))
    await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await until(`window.OL_CONFIG && window.OLAccount && window.__game && document.readyState === 'complete'`); await sleep(1500)
    if (await ev('window.OL_CONFIG.supabaseUrl') !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
    await ev(`(window.__errs = [], addEventListener('error', (e) => __errs.push(String(e.message))), addEventListener('unhandledrejection', (e) => __errs.push('rej ' + String(e.reason && e.reason.message || e.reason))), 1)`)
    await ev('window.OLAccount.signInGuest()'); await until(`window.__game.gstate === 'create'`)
    await ev(`(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '巡路人甲'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`); await until(`window.__game.gstate === 'town'`)
    await ev(`(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await sleep(3500)
    await SQL(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'hunt'`)
    if (!has('quota')) await SQL(`update public.game_config set v = jsonb_set(v, '{unl,prod}', '"all"') where k = 'hunt'`)
    await SQL('insert into public.run_firsts (user_id, dungeon, diff) select p.id, d, 0 from public.profiles p, unnest(array[\'goblin\', \'crypt\', \'castle\', \'forge\']) d on conflict do nothing'); const DG = ['goblin', 'crypt', 'castle', 'forge'].indexOf(opt('dg', 'goblin')), GM = +opt('gear', [1, 6, 14, 24][DG])
    // 測試裝備：每一場開始時給同一組數值（不經過伺服器的資產），讓 AI 打得完整場；兩個版本用同一組
    await ev(`(async () => { const g = window.__game, H = g.HUNT; g.ACCT.firsts = g.ACCT.firsts || new Set(); for (const d of ['goblin', 'crypt', 'castle', 'forge']) g.ACCT.firsts.add(d + '@0'); if (${DG}) { g.save.dgSel = ${DG}; g.save.dfSel = 0; g.persist ? g.persist() : 0; g.ACCT.dirty = true } await H.sync(true); g.setPut('hunt', { st: 'atk', sp: 1, pot: false, nf: false, runs: 0, min: 0 })
        window.__runs = []; let last = null; const gear = () => { const G = g.G; if (G && G !== last && g.state === 'play' && G.run && G.run.hunt) { last = G; G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; for (const k of ['atk', 'hp', 'def']) G.gear[k] *= ${GM}; G.p.maxHp = G.p.hp = ${(has('pots') ? 260 : 380) * GM}; if (${has('pots')}) { G.gear.regen = 0; G.gear.def = 4; const P = G.pot; if (P) for (const k in P.set) P.set[k] = [true, 70] } g.calcStats(); __runs.push({ id: G.run.id, at: Date.now(), G: new WeakRef(G) }) } }
        const go = H.takePre; const st = g.HUNT.HN; Object.defineProperty(st, 'run', { get() { return this._r || null }, set(v) { this._r = v; if (v) { const k = setInterval(() => { if (g.G && g.G.run && g.G.run.id === v) { clearInterval(k); gear() } }, 50) } } }); window.__gear = gear; return 1 })()`)
    return { c, ev, until, pid: cp.pid }
}
const DB = async () => (await SQL(`select (select count(*)::int from public.runs) runs, (select count(*)::int from public.runs where settled_at is not null) settled, (select count(*)::int from public.hunt_runs) hruns, (select coalesce(sum(used_s),0)::int from public.hunt_day) used, (select count(*)::int from public.asset_flags) flags`))[0]
const snap = (ev) => ev(`(() => { const g = window.__game, H = g.HUNT.HN, G = g.G; return { state: g.state, t: G ? Math.round(G.t) : 0, k: G ? G.kills : 0, on: H.on, runs: H.runs, wins: H.wins, secs: Math.round(H.secs + H.runSecs), gold: H.gold, lost: Math.round(H.lost || 0), why: H.why, hidden: document.hidden, lp: g.HUNTLP ? { on: g.HUNTLP.L.on, why: g.HUNTLP.L.why, ...g.HUNTLP.L.stat } : null, errs: window.__errs.slice(0, 5) } })()`)
// Chrome 全部行程的 CPU 時間、GPU 引擎使用率、記憶體（Windows 效能計數器）
const PS = (s) => execFileSync('powershell', ['-NoProfile', '-Command', s], { encoding: 'utf8', maxBuffer: 1 << 26 })
function procs(pid) { return JSON.parse(PS(`$all=Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"; $ids=@(${pid}); $ids+=($all | ? { $_.ParentProcessId -eq ${pid} }).ProcessId; $o=foreach($p in $all){ if($ids -contains $p.ProcessId){ $t='browser'; if($p.CommandLine -match '--type=([a-z-]+)'){ $t=$matches[1] }; $x=Get-Process -Id $p.ProcessId -EA SilentlyContinue; [pscustomobject]@{id=$p.ProcessId;t=$t;cpu=($p.KernelModeTime+$p.UserModeTime)/1e7;mb=[math]::Round($x.PrivateMemorySize64/1MB)} } }; ConvertTo-Json @($o) -Compress`)) }
function gpu(ids, n) { const out = PS(`$s=Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -SampleInterval 1 -MaxSamples ${n} -EA SilentlyContinue; $s | % { $v=0; foreach($c in $_.CounterSamples){ if($c.InstanceName -match 'pid_(\\d+)_' -and (@(${ids.join(',')}) -contains [int]$matches[1])){ $v+=$c.CookedValue } }; [math]::Round($v,2) }`); const a = out.trim().split(/\s+/).map(Number).filter((x) => !isNaN(x)); return a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length * 100) / 100 : null }
async function measure(x, name, secs) {
    const s0 = await snap(x.ev), a = procs(x.pid), t0 = Date.now(), g = gpu(a.filter((p) => p.t === 'gpu-process').map((p) => p.id), Math.max(5, secs - 12)), left = secs * 1000 - (Date.now() - t0); if (left > 0) await sleep(left)
    const b = procs(x.pid), dt = (Date.now() - t0) / 1000, s1 = await snap(x.ev), cpu = (t) => Math.round(b.filter((p) => !t || p.t === t).reduce((n, p) => { const o = a.find((q) => q.id === p.id); return n + (o ? p.cpu - o.cpu : p.cpu) }, 0) / dt * 1000) / 10, mb = (t) => b.filter((p) => !t || p.t === t).reduce((n, p) => n + p.mb, 0)
    const r = { 狀態: name, 秒: Math.round(dt), 'CPU合計%': cpu(), '遊戲頁%': cpu('renderer'), 'GPU行程CPU%': cpu('gpu-process'), 'GPU引擎%': g, '記憶體合計MB': mb(), '遊戲頁MB': mb('renderer'), 'GPU行程MB': mb('gpu-process'), 推進秒: s1.t - s0.t, 狩獵效率: Math.round((s1.secs - s0.secs) / dt * 100) + '%', 狀態後: s1.state }
    say(JSON.stringify(r)); return r
}
const hide = async (x, how) => { if (how === 'min') { const w = await x.c.send('Browser.getWindowForTarget'); await x.c.send('Browser.setWindowBounds', { windowId: w.windowId, bounds: { windowState: 'minimized' } }); x.show = () => x.c.send('Browser.setWindowBounds', { windowId: w.windowId, bounds: { windowState: 'normal' } }) } else { const t = await (await fetch(`http://127.0.0.1:${P.cdp}/json/new?about:blank`, { method: 'PUT' })).json(); x.show = async () => { await fetch(`http://127.0.0.1:${P.cdp}/json/close/${t.id}`); await x.c.send('Page.bringToFront') } } }
const shot = async (x, f) => { const d = opt('shots', ''); if (!d) return; await x.c.send('Page.bringToFront'); fs.mkdirSync(d, { recursive: true }); const r = await Promise.race([x.c.send('Page.captureScreenshot', { format: 'png' }), sleep(8000)]); if (r) fs.writeFileSync(path.join(d, f), Buffer.from(r.data, 'base64')); else say('（截圖沒有回應）', f, 'hidden=' + await x.ev('document.hidden')) }
const startHunt = async (x) => { await x.ev('(window.__game.HUNT.start(), 1)'); await x.until(`window.__game.state === 'play' && !!window.__game.G.run.id`) }

let x
try {
    x = await boot(); say('準備完成', MODE, BASE ? '（改善前：origin/main）' : '', MOB ? '手機尺寸' : '')
    if (MODE === 'perf') {
        const n = +opt('secs', 40); await startHunt(x); await sleep(+opt('warm', 60) * 1000); await measure(x, '正常畫面', n)
        if (!BASE) { await x.ev(`(window.__game.HUNTLP.enter('user'), 1)`); await sleep(4000); await measure(x, '低耗能（前景）', n); await x.ev('(window.__game.HUNTLP.leave(), 1)'); await sleep(3000) }
        await hide(x, opt('hide', 'min')); await sleep(5000); await measure(x, '背景（剛切走）', n)
        if (!BASE) { await sleep(65000); await measure(x, '背景超過 1 分鐘（低耗能）', n) }
        await x.show(); await sleep(1500); say('結束', JSON.stringify(await snap(x.ev)))
    } else if (MODE === 'bg') {
        await startHunt(x); await sleep(10000); const cpu = async () => (await x.c.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value, c0 = await cpu(); if (opt('slow', '')) await x.c.send('Emulation.setCPUThrottlingRate', { rate: +opt('slow') }); const s0 = await snap(x.ev), t0 = Date.now(), n0 = reqs.length; say('切走前', JSON.stringify(s0)); await hide(x, opt('hide', 'tab'))
        for (let m = 1; m <= +opt('minutes', 8); m++) { await sleep(60000); say('第', m, '分鐘', JSON.stringify(await snap(x.ev)), JSON.stringify(await DB())) }
        const s1 = await snap(x.ev), el = (Date.now() - t0) / 1000; say('背景期間的請求', JSON.stringify(reqs.slice(n0).reduce((o, r) => (o[r[1]] = (o[r[1]] || 0) + 1, o), {})))
        await x.show(); await sleep(6000); const s2 = await snap(x.ev); say('回到前景', JSON.stringify(s2), JSON.stringify(await DB()))
        say(`背景 ${Math.round(el)} 秒，狩獵 ${s2.secs - s0.secs} 秒，效率 ${Math.round((s2.secs - s0.secs) / el * 100)}%；主執行緒 ${(await cpu() - c0).toFixed(1)} 秒；最長間隔 ${Math.round(s2.lp.maxGap)} 秒；凍結未補 ${s2.lost} 秒；錯誤 ${s2.errs.length}`)
        await shot(x, 'bg-return.png')
    } else if (MODE === 'pip') { // T-FLOAT：浮動狩獵視窗（子母畫面）。真的開系統子母畫面、切到別的分頁 N 分鐘，量計時器醒來的間隔、狩獵效率、結算；再測停止、收回、網頁被關掉的紀錄
        const gest = (e) => x.c.send('Runtime.evaluate', { expression: e, userGesture: true, awaitPromise: true, returnByValue: true }).then((r) => r.result.value) // 帶使用者手勢（子母畫面只接受點擊當下的要求）
        const pip = () => x.ev('(() => { const X = window.__game.HUNTPIP; return X ? { mode: X.MODE, on: X.on(), el: !!document.pictureInPictureElement, s: X.P.s, note: X.note(), err: X.P.err, paused: X.P.v ? X.P.v.paused : null, vw: X.P.v ? X.P.v.videoWidth : 0 } : null })()')
        await startHunt(x); await sleep(8000)
        ok(!!(await pip()), '浮動模組已掛上（本機開發主機）'); ok((await pip()).mode === 'std', '這個瀏覽器支援子母畫面', (await pip()).mode)
        await x.ev("(window.__game.HUNTLP.enter('user'), 1)"); await sleep(1500)
        ok(await x.ev("(() => { const b = document.querySelector('#lowp [data-a=float]'); return !!b && !b.classList.contains('hidden') && b.getBoundingClientRect().height >= 30 && b.textContent === '縮成浮動視窗' })()"), '低耗能畫面有「縮成浮動視窗」按鈕')
        await shot(x, 'pip-1-lowp.png')
        await gest("(document.querySelector('#lowp [data-a=float]').click(), 1)"); await x.until('window.__game.HUNTPIP.on() && !!document.pictureInPictureElement', 8000)
        let p = await pip(); ok(p.on && p.el && !p.paused && p.vw === 382, '子母畫面已開啟、影片播放中', JSON.stringify({ vw: p.vw, paused: p.paused }))
        ok(await x.ev("document.querySelector('#lowp [data-a=float]').textContent === '收回浮動視窗'"), '按鈕變成「收回浮動視窗」'); await shot(x, 'pip-2-open.png')
        const s0 = await snap(x.ev), t0 = Date.now(), n0 = reqs.length, d0 = await DB(); say('切走前', JSON.stringify(s0)); await hide(x, opt('hide', 'tab'))
        for (let m = 1; m <= +opt('minutes', 7); m++) { await sleep(60000); p = await pip(); say('第', m, '分鐘', JSON.stringify(await snap(x.ev)), 'PIP', JSON.stringify({ on: p.on, el: p.el, paused: p.paused, g: p.s && p.s.g, max: p.s && Math.round(p.s.max * 10) / 10, hid: p.s && p.s.hid, beats: p.s && p.s.beats }), JSON.stringify(await DB())) }
        const el = (Date.now() - t0) / 1000, s1 = await snap(x.ev), d1 = await DB(); p = await pip(); say('背景期間的請求', JSON.stringify(reqs.slice(n0).reduce((o, r) => (o[r[1]] = (o[r[1]] || 0) + 1, o), {})))
        say('浮動紀錄\n' + await x.ev('window.__game.HUNTPIP.rep()'))
        const eff = Math.round((s1.secs - s0.secs) / el * 100); say('浮動視窗＋背景 ' + Math.round(el) + ' 秒，狩獵 ' + (s1.secs - s0.secs) + ' 秒，效率 ' + eff + '%，完成 ' + (s1.runs - s0.runs) + ' 場，結算 ' + (d1.settled - d0.settled) + ' 場')
        ok(p.on && p.el, '背景 ' + Math.round(el / 60) + ' 分鐘後子母畫面還開著'); ok(s1.on && s1.lost === 0 && p.s.frz === 0 && p.s.g[4] === 0, '沒有被凍結、沒有少打', JSON.stringify({ lost: s1.lost, g: p.s.g }))
        ok(eff >= 70, '背景狩獵效率 ≥ 70%', eff + '%'); ok(s1.runs - s0.runs >= 1 && d1.settled - d0.settled === s1.runs - s0.runs, '背景期間完成並結算下一場', JSON.stringify({ runs: s1.runs - s0.runs, settled: d1.settled - d0.settled })); ok(d1.flags === d0.flags && !s1.errs.length, '沒有資產異常、沒有錯誤', JSON.stringify(s1.errs))
        await x.show(); await sleep(3000)
        // 收回（從按鈕）
        await gest("(document.querySelector('#lowp [data-a=float]').click(), 1)"); await x.until('!window.__game.HUNTPIP.on() && !document.pictureInPictureElement', 8000); await sleep(800)
        p = await pip(); ok(/狩獵沒有中斷/.test(p.note), '收回後寫明這一次有沒有中斷', p.note); ok(await x.ev("window.__game.HUNTLP.L.on && window.__game.HUNT.on()"), '收回後仍在低耗能、狩獵照常'); await shot(x, 'pip-3-back.png')
        // 再開一次：狩獵停止時小視窗顯示停止原因；按「返回遊戲畫面」會一起收掉小視窗
        await gest("(document.querySelector('#lowp [data-a=float]').click(), 1)"); await x.until('window.__game.HUNTPIP.on()', 8000); await sleep(1500)
        const px = () => x.ev("(() => { const X = window.__game.HUNTPIP, d = X.P.cx.getImageData(29, 51, 22, 22).data; let r = 0, g = 0, n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 60) { r += d[i]; g += d[i + 1]; n++ } return n ? [Math.round(r / n), Math.round(g / n)] : [0, 0] })()")
        const c1 = await px(); await x.ev("(window.__game.HUNT.stop('user', true), 1)"); await sleep(2500); const c2 = await px(); p = await pip()
        ok(c1[1] > c1[0] && c2[0] >= c2[1] - 40 && p.s.stop === 'user', '狩獵停止：小視窗的圓點由綠變色、紀錄停止原因', JSON.stringify({ c1, c2, stop: p.s.stop })); await shot(x, 'pip-4-stop.png')
        await x.ev("(document.querySelector('#lowp button').click(), 1)"); await x.until('!window.__game.HUNTPIP.on() && !window.__game.HUNTLP.L.on', 8000); ok(true, '「返回遊戲畫面」一起收掉小視窗')
        // 浮動期間網頁被關掉：下次開啟看得到上一次停在哪裡
        await x.ev('(window.__game.HUNTPIP._begin(), 1)'); await sleep(12500) // 只驗紀錄的保存：直接開始量測（不必真的開小視窗）
        await x.c.send('Page.reload'); await x.until("window.__game && window.__game.HUNTPIP && document.readyState === 'complete'", 40000)
        const pv = await x.ev('window.__game.HUNTPIP.P.prev'); ok(pv && pv.killed === 1 && !pv.end && pv.beats >= 10, '網頁在浮動期間被關掉：留下紀錄（沒有正常結束）', JSON.stringify(pv && { killed: pv.killed, beats: pv.beats })); say(await x.ev('window.__game.HUNTPIP.rep()'))
        say('最後資料庫', JSON.stringify(await DB()))
    } else if (MODE === 'pipperf') { // T-FLOAT：小視窗本身花多少（同一場、同樣秒數）：低耗能 對 低耗能＋小視窗 對 小視窗＋切到背景
        const n = +opt('secs', 40); await startHunt(x); await sleep(+opt('warm', 45) * 1000); const R = [await measure(x, '正常畫面', n)]
        await x.ev("(window.__game.HUNTLP.enter('user'), 1)"); await sleep(4000); R.push(await measure(x, '低耗能', n))
        await x.c.send('Runtime.evaluate', { expression: "(document.querySelector('#lowp [data-a=float]').click(), 1)", userGesture: true }); await x.until('window.__game.HUNTPIP.on()', 8000); await sleep(3000); R.push(await measure(x, '低耗能＋浮動視窗', n))
        await hide(x, 'tab'); await sleep(4000); R.push(await measure(x, '浮動視窗＋切到背景', n)); await x.show(); await sleep(1500); console.table(R); say('結束', JSON.stringify(await snap(x.ev)))
    } else if (MODE === 'freeze') { // 手機系統會做的事：分頁在背景時把整個網頁凍結（Chrome 的 Page.setWebLifecycleState），200 秒後才回來
        await startHunt(x); await sleep(5000); await hide(x, 'tab'); await sleep(3000); const a = await snap(x.ev), t0 = Date.now(); await x.c.send('Page.setWebLifecycleState', { state: 'frozen' }); await sleep(200000)
        await x.c.send('Page.setWebLifecycleState', { state: 'active' }); await x.show(); await sleep(4000); const b = await snap(x.ev), el = (Date.now() - t0) / 1000; say(JSON.stringify(a), JSON.stringify(b)); await shot(x, 'freeze.png')
        ok(b.on && b.t - a.t <= 186 && b.lost >= 15 && b.lost <= el - 175, '凍結後回來：同一場接著打，超過 180 秒的部分寫明是系統暫停', JSON.stringify([Math.round(el), b.t - a.t, b.lost])); ok(b.lp.on, '回來看到低耗能畫面'); const db = await DB(); ok(db.flags === 0, '伺服器沒有異常紀錄', JSON.stringify(db))
    } else if (MODE === 'eff') { // 前景效率對照：同樣 N 分鐘、同樣裝備，正常畫面 對 低耗能（無頭即可，和 CPU 無關）
        await startHunt(x); if (has('lp')) await x.ev(`(window.__game.HUNTLP.enter('user'), 1)`); const t0 = Date.now(), s0 = await snap(x.ev); await sleep(+opt('minutes', 8) * 60000); const s1 = await snap(x.ev), el = (Date.now() - t0) / 1000
        say(`${has('lp') ? '低耗能' : '正常畫面'} ${Math.round(el)} 秒：狩獵 ${s1.secs - s0.secs} 秒（${Math.round((s1.secs - s0.secs) / el * 100)}%），完成 ${s1.runs} 場`, JSON.stringify(s1), JSON.stringify(await DB()))
    } else if (MODE === 'flow' || MODE === 'edge') { // 用假的「背景」與手動醒來模擬每分鐘一次：伺服器時間同步往前調，所以掉落、結算、額度的時間檢查照樣有效
        await x.ev(`(async () => { const pn = performance.now.bind(performance); window.__off = 0; performance.now = () => pn() + window.__off; const dn = Date.now.bind(Date); Date.now = () => dn() + window.__off; Object.defineProperty(document, 'hidden', { get: () => !!window.__hid, configurable: true }); const st = window.setTimeout; window.setTimeout = (f, ms, ...a) => (window.__hid && ms >= 200 ? st(f, 1e8, ...a) : st(f, ms, ...a)); window.__vis = (h) => { window.__hid = h; document.dispatchEvent(new Event('visibilitychange')) }; return 1 })()`) // 背景中 ≥0.2 秒的計時器一律不會到：流程只能靠「上一步完成」接下去
        const wake = async (sec = 60) => {
            await x.ev(`(window.__off += ${sec * 1000}, 1)`); await SQL(`update public.runs set started_at = started_at - interval '${sec} seconds' where settled_at is null`); await SQL(`update public.hunt_runs set at = at - interval '${sec} seconds' where secs is null`)
            await x.ev(`(async () => { const L = window.__game.HUNTLP; clearTimeout(L.L.tm); L.L.tm = 0; L._watch(); clearTimeout(L.L.tm); L.L.tm = 0; await Promise.race([L._loop(), new Promise((r) => { const c = new MessageChannel(), t = window.__off + Date.now(); c.port1.onmessage = () => (Date.now() + window.__off - t > 12000 ? r() : c.port2.postMessage(0)); c.port2.postMessage(0) })]); return 1 })()`)
            const s = await snap(x.ev); say('醒來', JSON.stringify({ state: s.state, t: s.t, runs: s.runs, wins: s.wins, secs: s.secs, gold: s.gold, lost: s.lost, lp: s.lp.on, why: s.why, errs: s.errs })); return s
        }
        const N = +opt('runs', 3), PT = has('pots'), pk = await x.ev('window.OL_LOOT.CFG.pot.list[0]'), pots = async () => { const f = (bag) => (bag || []).filter((o) => o && o.k === pk).reduce((n, o) => n + (o.n || 1), 0); return [f(await x.ev('window.__game.save.bag')), f((await SQL("select data->'bag' b from public.saves"))[0].b)] }
        if (PT) { // 藥水：背包放 90 瓶、開自動喝水，裝備弱一點讓它真的會喝
            await SQL(`update public.saves set data = jsonb_set(data, '{bag,0}', '{"k":"${pk}","n":90}'), rev = rev + 1`); await x.ev(`(async () => { const g = window.__game; g.ACCT.dirty = true; g.HUNT.openWin(); await g.HUNT.sync(true); document.querySelector('#huntBody [data-a=runs][data-v="0"]').click(); g.HUNT.closeWin(); return 1 })()`); await sleep(4500); say('藥水（遊戲／伺服器）', JSON.stringify(await pots()))
        }
        await startHunt(x); await x.ev(`(window.__vis(true), 1)`)
        if (MODE === 'flow') {
            for (let k = 0; k < 120; k++) { const s = await wake(); if (!s.on || s.runs >= N) break }
            const s = await snap(x.ev), db = await DB(), rows = await SQL(`select r.dungeon, r.elites, r.kings, r.lords, r.spins, r.wheel, r.outcome, h.secs, extract(epoch from r.settled_at - r.started_at)::int as real from public.runs r left join public.hunt_runs h on h.run = r.id where r.settled_at is not null order by r.started_at`).catch((e) => String(e))
            say('資料庫', JSON.stringify(db)); say('各場', JSON.stringify(rows)); ok(s.runs >= 1, '每分鐘才醒一次也能完成整場並接著開下一場', `${s.runs} 場`)
            ok(db.settled === s.runs && db.flags === 0, '每一場只結算一次、沒有異常紀錄', JSON.stringify(db)); ok(Array.isArray(rows) && rows.every((r) => !r.spins && r.wheel == null), '沒有轉動討伐寶箱（2026-12-28 取消）', JSON.stringify(rows)); ok(s.lp.on && s.lp.why === 'bg', '背景超過 1 分鐘進入低耗能'); ok(!s.errs.length, '沒有程式錯誤', s.errs.join('；'))
            if (has('quota')) ok(!s.on && s.why === 'quota' && db.used >= 3600 && db.used <= s.secs, '今日免費 60 分鐘用完就停', JSON.stringify([s.why, db.used, s.secs]))
            if (PT) { const u = (await SQL(`select coalesce(sum((pots->>'${pk}')::int),0)::int used, coalesce(sum((pgot->>'${pk}')::int),0)::int got from public.runs where settled_at is not null`))[0], p = await pots(); ok(u.used > 0 && p[0] === p[1] && p[0] === 90 - u.used + u.got, '藥水：剩餘＝原有－喝掉＋撿到，遊戲與伺服器一致', JSON.stringify([u, p])) }
        } else {
            let s = await wake(); s = await wake(); const t1 = s.t; s = await wake(600); const did = s.secs - t1; ok(s.runs === 1 && did > 100 && did <= 600 && Math.abs(s.lost + did - 600) <= 40, '系統凍結 10 分鐘：補完當時那一場就停，其餘記為少打', JSON.stringify([did, s.lost, s.runs])); for (let k = 0; k < 10 && !(s.state === 'play' && s.t > 20); k++) s = await wake(); const R0 = s.runs
            await x.c.send('Network.enable'); const off = (o) => x.c.send('Network.emulateNetworkConditions', { offline: o, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
            await x.ev(`(window.__vis(false), 1)`); await sleep(400); let tx = await x.ev(`document.querySelector('#lowp').innerText`); ok(/系統暫停/.test(tx) && /少打/.test(tx) && /已補打/.test(tx), '回到前景看得到暫停了多久', JSON.stringify(tx.slice(0, 60).replace(/\n/g, '｜')))
            await off(true); await sleep(1500); tx = await x.ev(`document.querySelector('#lowp').innerText`); ok(/連線異常/.test(tx), '斷線時顯示連線異常'); await x.ev(`(window.__vis(true), 1)`); const t2 = (await snap(x.ev)).t; s = await wake(); ok(s.on && s.t > t2 + 40, '斷線時戰鬥照打'); await off(false); await sleep(500)
            for (let k = 0; k < 8 && s.runs <= R0; k++) s = await wake(); let db = await DB(); ok(s.runs === R0 + 1 && db.settled === s.runs, '恢復連線後照常結算', JSON.stringify(db))
            s = await wake(); const db0 = await DB(); await x.ev(`(window.__vis(false), window.OLAccount.onMoved({ gen: 99 }), 1)`); await sleep(1500); tx = await x.ev(`document.querySelector('#lowp').innerText`); s = await snap(x.ev); ok(!s.on && s.why === 'seat' && /其他裝置登入/.test(tx), '帳號在其他裝置登入：立刻停止並寫明原因', JSON.stringify(tx.slice(0, 40).replace(/\n/g, '｜')))
            await x.ev(`(document.querySelector('#lowp button').click(), 1)`); await sleep(1500); s = await snap(x.ev); db = await DB(); ok(s.state === 'menu' && !s.lp.on && db.settled === db0.settled, '返回後在登入畫面，被取代的這一場沒有由這台再結算', JSON.stringify([s.state, db])); ok(!s.errs.length, '沒有程式錯誤', s.errs.join('；'))
        }
    } else if (MODE === 'thaw') { // T-K04
        const ev = x.ev, fake = `(() => { const pn = performance.now.bind(performance), dn = Date.now.bind(Date); window.__off = 0; performance.now = () => pn() + window.__off; Date.now = () => dn() + window.__off; Object.defineProperty(document, 'hidden', { get: () => !!window.__hid, configurable: true }); window.__vis = (h) => { window.__hid = h; document.dispatchEvent(new Event('visibilitychange')) }; window.__lt = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) __lt.push(Math.round(e.duration)) }).observe({ entryTypes: ['longtask'] }); return 1 })()`
        const jump = async (sec) => { await SQL(`update public.runs set started_at = started_at - interval '${sec} seconds' where settled_at is null`); await SQL(`update public.hunt_runs set at = at - interval '${sec} seconds' where secs is null`); return ev(`(window.__off += ${sec} * 1000, window.__lt.length = 0, 1)`) }
        const slow = +opt('slow', 0); await ev(fake); await startHunt(x); await sleep(9000); if (slow) await x.c.send('Emulation.setCPUThrottlingRate', { rate: slow })
        // 1. 凍結 5 分鐘、回到前景：馬上看到「正在補打」，提早按返回也會補完
        const id0 = await ev('window.__game.G.run.id'), a = await snap(ev); await ev('(window.__vis(true), 1)'); await jump(300); const t0 = Date.now(), n0 = reqs.length; await ev('(window.__vis(false), 1)'); await sleep(slow ? 1200 : 350)
        const tx = await ev(`document.querySelector('#lowp').innerText`), busy = await ev('!!window.__game.HUNTLP.L.cu'); say('補打中', busy, JSON.stringify(tx.slice(0, 60).replace(/\n/g, '｜'))); if (busy) ok(/正在補打/.test(tx) && /%/.test(tx), '補打中有寫進度'); await ev(`(document.querySelector('#lowp button').click(), 1)`)
        for (let i = 0; i < 160 && await ev('window.__game.HUNTLP.L.on'); i++) await sleep(100); const ms = Date.now() - t0, b = await snap(ev), lt = await ev('window.__lt.slice()'), z = await ev('JSON.parse(JSON.stringify(window.__game.HUNT.HN.hz))'), F = await ev('window.__game.HUNT.HN.frz')
        say('補打', JSON.stringify({ 毫秒: ms, 補了: Math.round(F.did), 少打: Math.round(F.lost), 最長工作: Math.max(0, ...lt), 長工作數: lt.length, 請求: reqs.slice(n0).map((r) => r[1]) }), await ev('window.__game.HUNTLP.frzText()').then((s) => s.replace(/\n/g, '｜')))
        ok(!b.lp.on && ms < 16000, '補打完自動返回遊戲畫面，最多約 10 秒', ms); ok(Math.max(0, ...lt) < (slow ? 600 : 200), '補打期間沒有長時間卡住畫面', Math.max(0, ...lt)); ok(Math.abs(F.did + F.pk + F.lost - F.gap) < 1 && F.did <= 600, '補打＋少打＝暫停的時間'); if (!slow) ok(F.did > 200, '5 分鐘的暫停大部分都補上', F.did)
        if (opt('shots', '')) { await ev(`(window.__game.HUNTLP.enter('user'), 1)`); await sleep(700); await shot(x, 'thaw.png'); await ev(`(window.__game.HUNT.HN.frz.lost = 754, window.__game.HUNT.HN.frzN = 3, window.__game.HUNT.HN.free = true, 1)`); await sleep(900); await shot(x, 'thaw-miss.png'); await ev(`(window.__game.HUNTLP.leave(), 1)`); await sleep(500) }
        // 2. 打完這一場：只結算一次，結算資料帶凍結統計與裝置類型
        if (slow) await x.c.send('Emulation.setCPUThrottlingRate', { rate: 1 }); for (let i = 0; i < 24 && (await snap(ev)).runs < 1; i++) { await ev('(window.__vis(true), 1)'); await jump(60); await ev('(window.__vis(false), 1)'); await sleep(2500) }
        await sleep(3000); const row = (await SQL(`select r.id, r.settled_at is not null as done, r.play_s, h.secs, extract(epoch from r.settled_at - r.started_at)::int as real, o.c -> 'hz' as hz from public.runs r left join public.hunt_runs h on h.run = r.id left join public.run_obs o on o.run = r.id where r.id = '${id0}'`))[0]; say(JSON.stringify(row))
        ok(row.done && row.hz && row.hz.n >= 1 && row.hz.g >= 290 && row.hz.c > 0 && /^(ios|win|other|mac|android)\//.test(row.hz.d), '結算資料有凍結秒數與裝置類型', JSON.stringify(row.hz)); ok(row.secs <= row.play_s + 1 && row.play_s <= row.real, '只扣實際戰鬥時間、戰鬥時間不超過真實時間'); ok(reqs.filter((r) => r[1] === 'run_settle').length === (await DB()).settled, '每一場只送一次結算')
        // 3. 打到一半網頁被關掉，1 小時後才回來：補結算只發一次，只扣實際戰鬥時間
        await SQL(`update public.game_config set v = jsonb_set(v, '{fair}', '{"prod":"all","beta":"all"}') where k = 'hunt'`); for (let i = 0; i < 60 && !(await ev(`window.__game.gstate === 'play' && window.__game.G.run && window.__game.G.t > 12`)); i++) await sleep(1000)
        const id1 = await ev('window.__game.G.run.id'), t1 = await ev('(window.__game.ckSave(), window.__game.G.t)'); await x.c.send('Page.navigate', { url: 'about:blank' }); await SQL(`update public.runs set started_at = started_at - interval '3600 seconds' where id = '${id1}'`); await SQL(`update public.hunt_runs set at = at - interval '3600 seconds' where run = '${id1}'`)
        await x.c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await x.until(`window.__game && document.readyState === 'complete' && window.__game.ACCT && window.__game.ACCT.ready`); await sleep(1500); await ev(`(window.__game.lgEnter(), 1)`); await x.until(`window.__game.gstate === 'town'`); await sleep(4000); await ev('window.__game.HUNT.sync(true)'); await sleep(800)
        const k = (await SQL(`select r.settled_at is not null as done, r.outcome, r.play_s, h.secs, o.c from public.runs r left join public.hunt_runs h on h.run = r.id left join public.run_obs o on o.run = r.id where r.id = '${id1}'`))[0]; say(Math.round(t1), JSON.stringify(k))
        ok(k.done && k.secs !== null && k.secs <= Math.ceil(t1) + 5, '網頁中斷 1 小時：只扣實際戰鬥時間', JSON.stringify([k.secs, Math.round(t1)])); ok(k.c && k.c.rc >= 0 && k.c.hz, '中斷的場次也有裝置與中斷紀錄'); ok((await DB()).flags === 0, '沒有異常紀錄')
    } else { // ui
        const ev = x.ev; await startHunt(x); await sleep(8000); await shot(x, 'hud.png')
        const box = await ev(`(() => { const r = document.querySelector('#hunthud').getBoundingClientRect(); return [r.left, r.right, innerWidth].map(Math.round) })()`); ok(box[0] >= 0 && box[1] <= box[2], '狀態列沒有超出畫面', JSON.stringify(box))
        const id0 = await ev('window.__game.G.run.id'); await ev(`(document.querySelector('#hunthud [data-a=lp]').click(), 1)`); await sleep(2500); await shot(x, 'low.png')
        const a = await snap(ev); await sleep(5000); const b = await snap(ev); ok(a.lp.on && a.lp.why === 'user', '手動進入'); ok(b.t - a.t >= 4 && b.t - a.t <= 6, '低耗能中戰鬥照真實時間前進', `5 秒推進 ${b.t - a.t} 秒`)
        const raf = await ev(`(async () => { const g = window.__game; const c = document.querySelector('canvas'); return { stop: g.LOWP.stop, cw: c.width, hud: getComputedStyle(document.querySelector('#hud')).display, ac: g.ac && g.ac.state, nums: g.G.nums.length, corpses: g.G.corpses.length } })()`); ok(raf.stop && raf.cw === 1 && raf.hud === 'none' && raf.ac !== 'running' && !raf.nums && !raf.corpses, '畫面迴圈、畫布、介面、音訊、數字、屍體都停下', JSON.stringify(raf))
        await x.c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 }); await x.c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 }); await sleep(600)
        ok(await ev('window.__game.HUNT.HN.ai && window.__game.HUNTLP.L.on'), '方向鍵不會變成手動接手')
        await ev(`(document.querySelector('#lowp button').click(), 1)`); await sleep(1500); await shot(x, 'back.png')
        const c2 = await snap(ev), r2 = await ev(`(() => { const g = window.__game, c = document.querySelector('canvas'); return { id: g.G.run.id, cw: c.width, ai: g.HUNT.HN.ai, stop: g.LOWP.stop } })()`); ok(!c2.lp.on && r2.id === id0 && r2.ai && r2.cw > 100 && c2.t >= b.t && c2.state !== 'pause', '返回：同一場、AI 照打、畫面恢復', JSON.stringify(r2))
        await ev(`(window.__game.HUNTLP.L.act = performance.now() - 299000, 1)`); await sleep(400); ok(!(await snap(ev)).lp.on, '未滿 5 分鐘不進入'); await sleep(2500); const d = await snap(ev); ok(d.lp.on && d.lp.why === 'idle', '5 分鐘沒操作自動進入')
        if (!has('quick')) {
        await ev(`(window.__game.HUNTLP.leave(), 1)`); await hide(x, 'tab'); await sleep(20000); await x.show(); await sleep(1500); const e = await snap(ev); ok(!e.lp.on && e.state !== 'pause' && e.t > d.t + 15, '切走不到 1 分鐘：繼續打，回來直接是遊戲畫面', `推進 ${e.t - d.t} 秒`)
        await hide(x, 'tab'); await sleep(66000); const f0 = await snap(ev); await x.show(); await sleep(2500); await shot(x, 'bg.png'); const f = await snap(ev); ok(f.lp.on && f.lp.why === 'bg', '切走超過 1 分鐘進入低耗能', JSON.stringify([f0.t, f.t]))
        }
        // 倒下：停止並顯示原因、死亡次數
        await ev(`(window.__game.G.p.hp = 0.01, window.__game.G.p.maxHp = 1, window.__game.G.gear = {}, 1)`); for (let i = 0; i < 90 && (await snap(ev)).on; i++) await sleep(1000)
        await sleep(9000); await shot(x, 'dead.png'); const h = await snap(ev), tx = await ev(`document.querySelector('#lowp').innerText`); ok(!h.on && /已中斷/.test(tx) && /倒下/.test(tx) && /1 次/.test(tx), '倒下後停止並寫明原因', JSON.stringify(tx.replace(/\n/g, '｜')))
        await ev(`(document.querySelector('#lowp button').click(), 1)`); await sleep(2500); await shot(x, 'town.png'); const z = await snap(ev), db = await DB(); ok(z.state === 'town' || z.state === 'over', '返回後在結算或城鎮', z.state); ok(db.runs === db.settled && db.flags === 0, '只結算一次、沒有異常紀錄', JSON.stringify(db)); ok(!z.errs.length, '沒有程式錯誤', z.errs.join('；'))
    }
} catch (e) { console.error('失敗：', e.stack || e); bad++ } finally { clearTimeout(guard); try { x && x.c.close() } catch (_) { } kill(); console.log(bad ? `✗ ${bad} 項不通過` : '✓ 完成'); process.exit(bad ? 1 : 0) }
