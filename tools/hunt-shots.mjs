// 自動狩獵的實機截圖與短片（官網改版專題、遊戲公告用）：本機 PGlite 後台＋無頭 Chrome，不連任何正式環境。
//   node tools/hunt-shots.mjs <輸出資料夾> [--only ann,win,battle,boss,take,end,mobile,video]（SHOW_ANN=1 才拍改版視窗；SD=2 手機截圖的像素比）
//   注意：無頭 Chrome 用軟體繪圖，戰鬥中把像素比切到 3 會讓頁面卡住（遊戲畫布本身上限 2），手機截圖用 SD=2。
// 畫面都是真的遊戲流程：訪客登入→建立角色→手動通關紀錄（隔離後台寫入 run_firsts）→開啟自動狩獵→戰鬥→結算→再次出征。
// 用每日免費時間（不開不限時、不用月卡），狀態列顯示的是一般玩家看到的「今日剩餘」。
// 「打到中段」用遊戲自己的 update() 加速，截圖前回到即時；不改機率、不改數值。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHROME, connect, evaluate } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2), OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || 'hunt-shots')
const only = (() => { const i = argv.indexOf('--only'); return i >= 0 ? new Set(argv[i + 1].split(',')) : null })(), want = (k) => !only || only.has(k)
const PORTS = { db: 54441, web: 5401, cdp: 9401 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const kids = [], say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
fs.mkdirSync(OUT, { recursive: true })
function node(args, env = {}) { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' }); kids.push(p); return p }
async function waitHttp(url, ms = 20000) { const t = Date.now() + ms; while (Date.now() < t) { try { await fetch(url); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時：' + url) }
const SQL = (q) => fetch(`http://localhost:${PORTS.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
async function until(c, expr, ms = 20000) { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(250) } return false }
const page = (c, js) => evaluate(c, js)
async function view(c, w, h, dpr = 1.5, mobile = false) {
    const T = (p, k) => Promise.race([p, sleep(8000).then(() => { throw new Error('逾時：' + k) })])
    await T(c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: mobile && process.env.SHOT_MOB !== '0', screenWidth: w, screenHeight: h }), 'metrics')
    await T(c.send('Emulation.setTouchEmulationEnabled', mobile && process.env.SHOT_TOUCH !== '0' ? { enabled: true, maxTouchPoints: 5 } : { enabled: false }), 'touch')
    await T(page(c, `window.dispatchEvent(new Event('resize')), 1`), 'resize'); await sleep(700)
}
async function shot(c, name) {
    const r = await Promise.race([c.send('Page.captureScreenshot', { format: 'png' }), sleep(10000).then(() => null)])
    if (!r) { const st = await Promise.race([page(c, `JSON.stringify({ s: window.__game.state, t: window.__game.G && Math.round(window.__game.G.t), h: document.hidden, w: innerWidth, hh: innerHeight })`), sleep(5000).then(() => '頁面沒有回應')]); throw new Error('截圖逾時：' + name + ' ' + st) }
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64')); say('　截圖', name)
}
// 遊戲時間往前推 s 秒（升級卡、討伐寶箱照自動狩獵的選法）
const ff = (c, s) => page(c, `(async () => { const g = window.__game, H = g.HUNT, G = g.G; const end = G.t + ${s}; let n = 0
    const pn = performance.now, lock = (f) => { performance.now = () => pn.call(performance) + 1e6; try { f() } finally { performance.now = pn } }
    while (g.G === G && !G.over && G.t < end) { if (g.state === 'levelup') lock(() => g.choose(H.pickCard(g.choices))); else if (g.state === 'chest') lock(() => g.chestPick(H.pickBuff(g.choices))); else if (g.state !== 'play') { await new Promise((r) => setTimeout(r, 200)); continue } else g.update(1 / 30)
        if (++n % 90 === 0) await new Promise((r) => setTimeout(r, 0)) }
    H.HN.t0 = Date.now() - Math.round(G.t + 6) * 1000 // 狀態列的「本次」跟著遊戲時間（加速推進時現實時間沒有經過）
    return { t: Math.round(G.t), n: G.enemies.length, state: g.state } })()`)
// 畫面上只留玩家實際看得到的東西：本機開發用的提示隱藏
const clean = (c) => page(c, `(() => { const st = document.getElementById('shotcss') || Object.assign(document.createElement('style'), { id: 'shotcss' }); st.textContent = '#gmHud,#devbar,.devtag,#testbar,#betaTag,#netbar,#townNet,.qstrip,:has(> .qt-hd)${process.env.SHOW_ANN ? '' : ',#ann'}{display:none!important}'; document.head.appendChild(st); return 1 })()`)

async function boot() {
    node(['tools/pg-mock.mjs', String(PORTS.db)], { MOCK_EMAIL: 'hunt-shots@example.test' }); node(['server.mjs', String(PORTS.web)])
    await waitHttp(`http://localhost:${PORTS.db}/__state`); await waitHttp(`http://localhost:${PORTS.web}/index.html`)
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'olshots-'))
    kids.push(spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORTS.cdp}`, `--user-data-dir=${profile}`, '--window-size=1280,720', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run',
        '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' }))
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${PORTS.cdp}/json/version`); break } catch (_) { await sleep(250) } }
    const c = await connect(PORTS.cdp)
    const cfg = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${PORTS.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(PORTS.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') })
        if (!['localhost', '127.0.0.1'].includes(u.hostname) && !/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { }) // 不連正式後端、MQTT、語音（字型例外）
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => { })
    })
    c.on('Page.javascriptDialogOpening', (e) => { say('　對話框', e.type, e.message.slice(0, 80)); c.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => { }) })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    await view(c, 1280, 720)
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.navigate', { url: `http://localhost:${PORTS.web}/` }); await Promise.race([d, sleep(20000)]); await sleep(1500)
    if ((await page(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${PORTS.db}`) throw new Error('隔離檢查失敗：頁面沒有指向本機後台')
    await page(c, 'window.OLAccount.signInGuest()')
    if (!(await until(c, `window.__game.gstate === 'create'`, 30000))) throw new Error('沒有進到建立角色')
    await page(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '巡路人'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    if (!(await until(c, `window.__game.gstate === 'town'`, 30000))) throw new Error('建立角色後沒有進城')
    await page(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await sleep(3000)
    // 隔離後台：照正式開放的設定（所有玩家、每日免費 60 分鐘、沒有不限時）＋這個角色通關過〈哥布林之夜〉普通
    await SQL(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'hunt'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing`)
    await page(c, `(async () => { const g = window.__game; if (g.ACCT.firsts) g.ACCT.firsts.add('goblin@0'); else g.ACCT.firsts = new Set(['goblin@0']); await g.HUNT.sync(true); return 1 })()`)
    // 中段的戰力：JOB 與裝備照一般玩家打完一章的程度（只影響這個隔離帳號）
    await page(c, `(() => { const g = window.__game; g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'bal', runs: 0, min: 0, pot: true, nf: false }); return 1 })()`)
    // 背包放一些紅色治癒藥水（「藥水用完就停止」是預設開啟的停止條件）
    await page(c, `(() => { const g = window.__game, b = g.save.bag; const i = b.findIndex((o) => !o); if (i >= 0) b[i] = { k: 'pot_r', n: 60 }; if (g.refreshTown) g.refreshTown(); return 1 })()`)
    await clean(c)
    return c
}
const gearUp = (c) => page(c, `(() => { const g = window.__game, G = g.G; G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; G.p.maxHp = G.p.hp = 380; g.calcStats(); return 1 })()`)
const backdate = async (c) => { const id = await page(c, 'window.__game.G.run.id'); await SQL(`update public.runs set started_at = now() - interval '700 seconds' where id = '${id}'`); await SQL(`update public.hunt_runs set at = now() - interval '700 seconds' where run = '${id}'`) }

let c

try {
    c = await boot(); say('準備完成，輸出到', OUT)
    if (want('ann')) { // 遊戲內大型改版視窗（進城後自動跳出一次；建立角色那次進城不跳，所以重新進城一次）
        await page(c, 'window.__game.enterTown(), 1')
        for (let i = 0; i < 40 && !(await page(c, `!!document.querySelector('#ann')`)); i++) await sleep(250)
        await sleep(1500); await shot(c, 'ann'); await page(c, `(() => { const b = document.querySelector('#ann .ascroll, #ann [class*=scroll], #ann .abody'); if (b) b.scrollTop = 900; return 1 })()`); await sleep(600); await shot(c, 'ann2')
        await view(c, 390, 844, 2, true); await sleep(1200); await shot(c, 'm-ann'); await view(c, 844, 390, 2, true); await sleep(1200); await shot(c, 'm-ann-land'); await view(c, 1280, 720); await sleep(600)
        if (only && only.size === 1) throw new Error('只拍改版視窗：完成')
    }
    if (want('win')) { await page(c, 'window.__game.HUNT.openWin()'); await sleep(1500); await shot(c, 'win'); await view(c, 390, 844, 3, true); await sleep(800); await shot(c, 'm-win'); await view(c, 1280, 720); await page(c, 'window.__game.HUNT.closeWin()'); await sleep(500) }
    await page(c, 'window.__game.HUNT.start()')
    if (!(await until(c, `window.__game.state === 'play' && !!window.__game.G.run.id`, 30000))) throw new Error('沒有開場')
    await gearUp(c); await backdate(c); await sleep(2500)
    say('中段', JSON.stringify(await ff(c, 95)))
    if (want('battle')) { await sleep(1800); await shot(c, 'battle') }
    if (want('boss')) { // 2:30 小王：紅圈預警與閃避
        say('小王', JSON.stringify(await ff(c, Math.max(0, 152 - (await page(c, 'window.__game.G.t'))))))
        for (let i = 0; i < 40; i++) { const k = await page(c, `(() => { const G = window.__game.G; return (G.tele || G.warn || G.marks || []).length || (G.hz || []).length || 0 })()`).catch(() => 0); if (k) break; await sleep(250) }
        for (let i = 1; i <= 8; i++) { await sleep(700); await shot(c, 'boss' + i) }
    }
    if (want('video')) { // 10 秒即時畫面：AI 走位、閃紅圈、自動拾取
        const frames = []; const on = (p) => { frames.push({ t: p.metadata.timestamp, d: p.data }); c.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => { }) }
        c.on('Page.screencastFrame', on); await c.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1280, maxHeight: 720, everyNthFrame: 1 }); await sleep(10500); await c.send('Page.stopScreencast')
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olvid-')), list = []
        frames.forEach((f, i) => { const fn = path.join(dir, `f${String(i).padStart(4, '0')}.jpg`); fs.writeFileSync(fn, Buffer.from(f.d, 'base64')); const nx = frames[i + 1]; list.push(`file '${fn.replace(/\\/g, '/')}'`, `duration ${nx ? Math.max(0.001, nx.t - f.t).toFixed(4) : 0.04}`) })
        fs.writeFileSync(path.join(dir, 'list.txt'), list.join('\n'))
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'fps=30,scale=854:-2:flags=lanczos', '-c:v', 'libx264', '-crf', '27', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', path.join(OUT, 'hunt.mp4')])
        say('　短片', frames.length, '格')
    }
    if (want('take')) { await page(c, 'window.__game.HUNT.takeover()'); await sleep(900); await shot(c, 'take'); say('　接手後恢復'); await page(c, 'void window.__game.HUNT.resume(), 1'); say('　已恢復'); await sleep(600) }
    if (want('mobile')) { say('　手機橫向'); await view(c, +(process.env.SW || 844), +(process.env.SH || 390), +(process.env.SD || 3), true); for (let i = 1; i <= 4; i++) { await sleep(1300); await shot(c, 'm-land' + i) } await view(c, 390, 844, +(process.env.SD || 3), true); await sleep(1500); await shot(c, 'm-port'); await view(c, 1280, 720); await sleep(800) }
    if (want('end')) { // 打完這一場：轉盤 → 結算 → 回城 → 下一場倒數（連拍，事後挑）
        say('終盤', JSON.stringify(await ff(c, 400)))
        for (let i = 1; i <= 22; i++) { await sleep(2500); await shot(c, 'end' + String(i).padStart(2, '0')) }
    }
    say('完成')
} catch (e) { console.error('失敗：', e.stack || e); process.exitCode = 1 } finally {
    try { c && c.close() } catch (_) { }
    for (const k of kids) try { k.kill() } catch (_) { }
}
