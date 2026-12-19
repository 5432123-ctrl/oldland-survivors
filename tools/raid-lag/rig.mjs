// 團本延遲盤查的量測台（開發工具，遊戲不會載入）。用真正的遊戲用戶端（src/game.js＋src/raid.js）在本機跑 2～4 人團本，
// 每位隊員一個獨立的無頭 Chrome（各自的行程與設定檔，可各自 CPU 降速與網路輪廓），後台是 PGlite 跑正式 schema（tools/pg-mock.mjs），
// 大廳中繼是 tools/raid-lag/broker.mjs（QoS 0 的 MQTT over WebSocket，可注入延遲／卡頓）。頁面內探針 probe.js 量每幀、事件迴圈延遲、
// 每則封包的處理時間與收發時間；結果存成原始 JSON，再用 analyze.mjs 算彙整。
//
//   node tools/raid-lag/rig.mjs up [--root <遊戲資料夾>] [--over <程式快照資料夾>]   啟動後台、靜態伺服器、中繼（背景，PID 記在暫存檔）
//   node tools/raid-lag/rig.mjs run --name <名稱> [--n 4] [--cpu 1,1,1,1] [--vp d,d,d,d] [--net lan,lan,lan,lan] [--sec 90] [--town 0] [--voice 0,0,0,0] [--out <資料夾>]
//        --cpu：每位隊員的 CPU 降速倍率（1＝不降；4、6＝近似中、低階手機）　--vp：d＝桌機 1280×720×1、p＝手機 844×390×3
//        --net：lan／wifi／4g／bad（上下行延遲、抖動、偶發卡頓；見 NETS）　--town：同時有幾個假的城鎮玩家（模擬大廳流量，每人 8 Hz）　--voice：該隊員開語音代理負載
//        --ofx：每位隊員的「其他玩家技能特效」設定 full／lite／off（例 off,full,full,full；多人戰鬥特效管理，2026-12-19）
//        第 1 位隊員是房主（通常也是主控端）。
//   node tools/raid-lag/rig.mjs down                                                    關掉全部
// 量測限制：無頭 Chrome 在桌機上；CPU 降速只是近似手機（同一點兩次可差到 2 倍，所以每個情境重複並取中位數）；本機網路是回環，網路輪廓由中繼模擬；
//   語音只量客戶端的 WebRTC 編解碼與音訊處理負載（不連 LiveKit 伺服器）；量不到手機發熱、耗電、真實行動網路與 VPS 的負載。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../..')
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p))
const SITE = (process.argv.includes('--site') ? process.argv[process.argv.indexOf('--site') + 1] : '') // 真實站台（例 Beta）：不用本機後台與中繼，帳號留在固定的設定檔資料夾
const WEB = +(process.argv.includes('--web') ? process.argv[process.argv.indexOf('--web') + 1] : 5280), PG = 54500, BR = 18883, CDP0 = 9410
// --bport：改連另一個中繼埠（例：SSH 通道到 VPS 上正式 mosquitto 的本機埠，用來驗證正式中繼；頻道仍是本機開發的 dev，玩家看不到）。不呼叫本機中繼的管理介面
const EXT = +(process.argv.includes('--bport') ? process.argv[process.argv.indexOf('--bport') + 1] : 0)
const STATE = path.join(os.tmpdir(), 'oldland-raidlag-state.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const NETS = { lan: {}, self: { up: 37, down: 37, jit: 8 }, pub: { up: 87, down: 87, jit: 10, lim: 10.5, burst: 10 }, publim: { up: 0, down: 0, jit: 0, lim: 10.5, burst: 10 }, selfp: { up: 87, down: 87, jit: 10 }, kl: { up: 70, down: 70, jit: 20, stall: 0.002, stallms: 300 }, kl4g: { up: 95, down: 95, jit: 50, stall: 0.004, stallms: 450 }, emqx: { up: 140, down: 140, jit: 40, stall: 0.003, stallms: 350 }, wifi: { up: 15, down: 15, jit: 8 }, '4g': { up: 40, down: 40, jit: 30, stall: 0.004, stallms: 350 }, bad: { up: 100, down: 100, jit: 80, stall: 0.01, stallms: 800 } }
const VPS = { d: { w: 1280, h: 720, dpr: 1, mobile: false }, p: { w: 844, h: 390, dpr: 3, mobile: true } }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const [cmd] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (cmd === 'up') {
    const root = path.resolve(arg('root', REPO)), over = arg('over') ? path.resolve(arg('over')) : null
    const kids = []
    const sp = (args, name) => { const p = spawn(process.execPath, args, { detached: true, stdio: ['ignore', fs.openSync(path.join(os.tmpdir(), 'raidlag-' + name + '.log'), 'w'), fs.openSync(path.join(os.tmpdir(), 'raidlag-' + name + '.log'), 'a')], cwd: REPO }); p.unref(); kids.push(p.pid) }
    sp(['tools/pg-mock.mjs', String(PG)], 'pg')
    for (let i = 0; i < 120; i++) { try { await fetch(`http://127.0.0.1:${PG}/__state`); break } catch (_) { await sleep(500) } }
    const ep = (await (await fetch(`http://127.0.0.1:${PG}/__sql`, { method: 'POST', body: JSON.stringify({ q: `select v from public.game_config where k = 'epoch'` }) })).json())
    const epoch = JSON.stringify(ep).match(/"v":\s*(\d+)/)?.[1] || '2'
    sp(['tools/raid-lag/srv.mjs', root, String(WEB), String(PG), epoch, ...(over ? [over] : [])], 'srv')
    sp(['tools/raid-lag/broker.mjs', String(BR)], 'broker')
    fs.writeFileSync(STATE, JSON.stringify({ kids, root, over, epoch }))
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${WEB}/index.html`); await fetch(`http://127.0.0.1:${BR}/stats`); log('ready: web', WEB, 'pg', PG, 'broker', BR, 'epoch', epoch, over ? 'over ' + over : ''); process.exit(0) } catch (_) { await sleep(300) } }
    console.error('did not start'); process.exit(1)
} else if (cmd === 'down') {
    if (fs.existsSync(STATE)) { for (const pid of JSON.parse(fs.readFileSync(STATE, 'utf8')).kids) { try { process.kill(pid) } catch (_) { } } fs.unlinkSync(STATE) }
    console.log('down'); process.exit(0)
}


// ───────────────────────── CDP ─────────────────────────
async function launch(i, vp) {
    const port = CDP0 + i, dir = SITE ? path.join(os.tmpdir(), 'raidlag-live-' + i) : path.join(os.tmpdir(), 'raidlag-prof-' + i + '-' + Date.now()), V = VPS[vp]
    const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, `--window-size=${V.w},${V.h}`, '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-extensions', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', 'about:blank'], { stdio: 'ignore' })
    for (let k = 0; k < 80; k++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); break } catch (_) { await sleep(250) } }
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) } else if (d.method && on.has(d.method)) for (const f of on.get(d.method)) f(d.params) }
    const send = (method, params = {}) => new Promise((r, j) => { const n = ++id; wait.set(n, [r, j]); ws.send(JSON.stringify({ id: n, method, params })); setTimeout(() => { if (wait.has(n)) { wait.delete(n); j(new Error('cdp timeout ' + method)) } }, 120000) })
    const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: `(async () => { return (${expr}) })()`, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails.text); return r.result.value }
    return { i, vp, V, ch, send, ev, on: (m, f) => { if (!on.has(m)) on.set(m, []); on.get(m).push(f) }, close: () => { try { ws.close() } catch (_) { } try { ch.kill() } catch (_) { } } }
}
const sql = (q) => SITE ? Promise.resolve([]) : fetch(`http://127.0.0.1:${PG}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())

async function run() {
    const N = +arg('n', 4), name = arg('name', 'run'), SEC = +arg('sec', 90), TOWN = +arg('town', 0)
    const cpu = arg('cpu', '1,1,1,1').split(',').map(Number), vps = arg('vp', 'd,d,d,d').split(','), nets = arg('net', 'lan,lan,lan,lan').split(','), voice = arg('voice', '0,0,0,0').split(',').map(Number)
    const outDir = arg('out', path.join(os.tmpdir(), 'raidlag-out')); fs.mkdirSync(outDir, { recursive: true })
    const probeSrc = fs.readFileSync(path.join(HERE, 'probe.js'), 'utf8'), botSrc = fs.readFileSync(path.join(REPO, 'tools/raid-bot.js'), 'utf8')
    const SUF = Date.now().toString(36).slice(-4).replace(/[0-9]/g, (d) => 'abcdefghij'[d]), NAMES = ['甲', '乙', '丙', '丁'].map((x) => 'Bot' + x.charCodeAt(0).toString(36).slice(-1) + SUF), CLS = ['騎士', '法師', '弓手', '武士']
    log('run', name, { N, cpu, vps, nets, SEC, TOWN, voice })
    if (!SITE && !EXT) await fetch(`http://127.0.0.1:${BR}/reset`)
    const inst = []
    try {
        for (let i = 0; i < N; i++) {
            const c = await launch(i, vps[i] || 'd'); inst.push(c)
            await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Performance.enable'); await c.send('Emulation.setFocusEmulationEnabled', { enabled: true }) // 每個視窗都當成有焦點（輸入文字、遊戲不會因失焦暫停）
            await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }) // 建角與組隊都在桌機尺寸（手機版面的建角畫面要捲動）；進戰鬥後才換成手機尺寸
            await c.send('Page.addScriptToEvaluateOnNewDocument', { source: probeSrc.replaceAll('__INST__', 'I' + i).replaceAll('__BPORT__', arg('real', '') || SITE ? '0' : String(EXT || BR)) })
            const n = NETS[nets[i] || 'lan']; if (!SITE && !EXT) await fetch(`http://127.0.0.1:${BR}/profile?inst=I${i}&up=${n.up || 0}&down=${n.down || 0}&jit=${n.jit || 0}&stall=${n.stall || 0}&stallms=${n.stallms || 0}&lim=${n.lim || 0}&burst=${n.burst || 0}`)
            c.shot = async (f) => { const r = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }); fs.writeFileSync(path.join(outDir, f), Buffer.from(r.data, 'base64')) }
        }
        log('chrome up', N)
        await sql(`update public.game_config set v = jsonb_set(v,'{on,prod}','"all"') where k='raid'`)
        for (const c of inst) { await c.send('Page.navigate', { url: SITE ? SITE + '?rl=' + Date.now() : `http://localhost:${WEB}/index.html?rl=${Date.now()}` }) }
        // 等遊戲載入完（#loading 出現可以進入）
        for (const c of inst) { let ok = false; for (let k = 0; k < 240 && !ok; k++) { ok = await c.ev(`!!(window.__game && document.getElementById('loading') && ${SITE ? '/進入城鎮|Google|建立角色/' : '/Enter|進入城鎮|訪客/'}.test(document.body.innerText))`).catch(() => false); if (!ok) await sleep(500) } if (!ok) { await c.shot('fail-load-' + c.i + '.jpg'); throw new Error('load ' + c.i) } }
        log('loaded'); if (SITE) await sleep(3000)
        // 訪客登入
        for (const c of inst) log('guest', c.i, await c.ev(`[...document.querySelectorAll('button')].filter(b=>b.textContent.includes('訪客')&&b.offsetWidth).map(b=>(b.click(),1)).length`))
        for (const c of inst) { let ok = false; for (let k = 0; k < 40 && !ok; k++) { ok = await c.ev(`__game.gstate==='create'||__game.gstate==='menu'||__game.gstate==='town'`).catch(() => false); if (!ok) await sleep(500) } }
        const click = async (c, x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }) }
        const rectOf = (c, sel, txt) => c.ev(`(()=>{const c=document.querySelector('#create');const e=[...c.querySelectorAll('${sel}')].find(e=>e.offsetWidth&&(!${JSON.stringify(txt)}||e.textContent.includes(${JSON.stringify(txt)})));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
        for (const c of inst) { // 建立角色：用真的滑鼠與鍵盤事件（選職業、填名字、啟程）；沒進城就重試
            let r = ''; for (let k = 0; k < 6; k++) {
                r = await c.ev('__game.gstate'); if (r !== 'create') break
                const cls = await c.ev(`(()=>{const c=document.querySelector('#create');const e=[...c.querySelectorAll('*')].find(e=>e.children.length<4&&e.textContent.trim().startsWith('${CLS[c.i]}')&&e.offsetWidth>40);if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`).catch(() => null)
                if (cls) await click(c, cls[0], cls[1]); await sleep(600)
                const inp = await rectOf(c, 'input', ''); if (inp) { await click(c, inp[0], inp[1]); await c.send('Input.insertText', { text: NAMES[c.i] }); if (!(await c.ev(`document.querySelector('#create input').value`))) await c.ev(`(()=>{const i=document.querySelector('#create input');i.value='${NAMES[c.i]}';i.dispatchEvent(new Event('input',{bubbles:true}))})()`) } await sleep(500)
                const btn = await rectOf(c, 'button', '啟程'); if (btn) await click(c, btn[0], btn[1]); await sleep(1500)
                if (k >= 1 && (await c.ev('__game.gstate')) === 'create') { // 後援：用原生 setter 填名字、直接點按鈕（不改遊戲，只是換一種輸入方式）
                    await c.ev(`(()=>{const i=document.querySelector('#create input');if(!i)return;i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'${NAMES[c.i]}');i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`).catch(() => { }); await sleep(400)
                    await c.ev(`(()=>{const b=[...document.querySelectorAll('#create button')].find(b=>b.offsetWidth&&b.textContent.includes('啟程'));if(b)b.click()})()`).catch(() => { }); await sleep(1500)
                }
            }
            log('create', c.i, await c.ev('__game.gstate'))
        }
        await sleep(3000)
        await sql(`insert into public.profiles (id, role) select user_id, 'tester' from public.saves on conflict (id) do update set role='tester'`)
        await sql(`insert into public.run_firsts (user_id, dungeon, diff) select user_id, 'goblin', 2 from public.saves on conflict do nothing`).catch(() => { })
        const NORW = arg('norw', '') // 例 0101：1＝這位隊員本週次數已用完（無獎勵挑戰）。同時把 raid.norw.on 打開（和內測服 v1.18.4 起一樣）
        if (NORW) {
            await sql(`update public.game_config set v = jsonb_set(v, '{norw}', '{"on":{"prod":"all","beta":"all"}}'::jsonb) where k = 'raid'`)
            for (let i = 0; i < N; i++) if (NORW[i] === '1') log('norw used-up', i, JSON.stringify(await sql(`insert into public.raid_week (user_id, env, wk, free, paid) select user_id, e, public._raid_wk(), 99, 99 from public.saves, (values ('prod'), ('beta')) v(e) where data::text like '%${NAMES[i]}%' on conflict (user_id, env, wk) do update set free = 99, paid = 99 returning user_id`)).slice(0, 120))
        }
        for (const c of inst) { // 一直點到進入城鎮為止（建角後可能先到選單或結算畫面）
            let s = ''; for (let k = 0; k < 60 && s !== 'town'; k++) { s = await c.ev(`(()=>{const b=document.querySelector('#btnStart'); if(__game.gstate==='menu'&&b)b.click(); const o=[...document.querySelectorAll('#over button')].find(b=>b.offsetWidth&&b.textContent.includes('城鎮')); if(__game.gstate==='over'&&o)o.click(); return __game.gstate})()`).catch(() => ''); if (s !== 'town') await sleep(500) }
            log('town', c.i, s); if (s !== 'town') { await c.shot('fail-town-' + c.i + '.jpg'); throw new Error('not in town: ' + c.i + ' ' + s) }
        }
        if (SITE && arg('phase', '') === 'setup') { const who = await Promise.all(inst.map((c) => c.ev(`(__game.Gx && __game.Gx.name) || (window.save && save.name) || ''`).catch(() => ''))); log('setup names', JSON.stringify(NAMES), JSON.stringify(who)); fs.writeFileSync(path.join(outDir, 'live-names.json'), JSON.stringify({ NAMES, who, at: new Date().toISOString() })); return }
        await sleep(2500)
        if (TOWN) { await fetch(`http://127.0.0.1:${BR}/town?n=${TOWN}&hz=8&sec=${SEC + 120}`); log('town bots', TOWN) }
        // 組隊：1 號建房，其他人用代碼加入並準備，1 號開戰
        await sleep(SITE ? 6000 : 0); const inRun = SITE && (await Promise.all(inst.map((c) => c.ev(`!!__game.RAID.B`).catch(() => false)))).every(Boolean)
        if (inRun) log('rejoined running raid')
        if (!inRun) for (const c of inst) await c.ev(`__game.RAID.open()`)
        if (!inRun) await sleep(2500)
        if (!inRun) for (const c of inst) { const left = await c.ev(`(()=>{const b=document.querySelector('[data-a=leave]');if(b){b.click();return 1}return 0})()`).catch(() => 0); if (left) { log('left old room', c.i); await sleep(2500) } } // 上一次中斷留下的隊伍：先離開
        if (!inRun) for (let k = 0; k < 8; k++) { const ok = await inst[0].ev(`(()=>{const b=document.querySelector('[data-a=create]');if(b){b.click();return 1}return 0})()`); if (ok) break; log('no create button', JSON.stringify(await inst[0].ev(`JSON.stringify({msg:__game.RAID.R.msg,room:__game.RAID.R.st&&__game.RAID.R.st.room&&__game.RAID.R.st.room.state,txt:(document.querySelector('#raid')||{}).innerText?.slice(0,240)})`))); await inst[0].shot('nocreate-' + k + '.jpg'); await inst[0].ev(`__game.RAID.open()`).catch(() => { }); await sleep(2500) }
        if (!inRun) await sleep(1500)
        const code = inRun ? '' : await inst[0].ev(`__game.RAID.R.st.room.code`); if (!inRun) log('room', code)
        if (!inRun) for (const c of inst.slice(1)) { let ok = false; for (let k = 0; k < 6 && !ok; k++) { await c.ev(`(()=>{const i=document.querySelector('#raidCode'),j=document.querySelector('[data-a=join]');if(i&&j){i.value='${code}';j.click()}})()`); await sleep(3500); ok = await c.ev(`(()=>{const b=document.querySelector('[data-a=ready]');if(b){b.click();return true}return !!document.querySelector('[data-a=unready]')})()`); if (!ok) { log('join retry', c.i, await c.ev(`JSON.stringify({msg:__game.RAID.R.msg,room:!!(__game.RAID.R.st&&__game.RAID.R.st.room),txt:(document.querySelector('#raid')||{}).innerText?.slice(0,200)})`)); await c.shot('join-' + c.i + '-' + k + '.jpg') } } }
        if (!inRun) { await sleep(3000); await inst[0].ev(`document.querySelector('[data-a=start]').click()`) }
        let ok = false; for (let k = 0; k < 60 && !ok; k++) { await sleep(500); ok = (await Promise.all(inst.map((c) => c.ev(`!!__game.RAID.B`).catch(() => false)))).every(Boolean) }
        if (!ok) { for (const c of inst) await c.shot('fail-raid-' + c.i + '.jpg'); throw new Error('raid did not start') }
        log('raid started'); if (NORW) log('rw', JSON.stringify(await Promise.all(inst.map((c) => c.ev(`(__game.RAID.R.st && __game.RAID.R.st.room && __game.RAID.R.st.room.mem || []).map((m) => (m.me ? '*' : '') + m.s + ':' + m.w).join(' ')`).catch(() => '?')))))
        await sleep(2500)
        for (const c of inst) { await c.ev(botSrc); await c.ev(SITE ? `(()=>{__bot.mode='good';__bot.on=true})()` : `(()=>{__bot.gear='purple7';__bot.job=15;__bot.mode='good';__bot.on=true})()`) }
        const OFXA = arg('ofx', ''); if (OFXA) { const ms = OFXA.split(','); for (const c of inst) log('ofx', c.i, await c.ev(`(()=>{__game.setPut('ofx',${JSON.stringify(ms[c.i] || 'full')});__game.OFX.st.in=__game.OFX.st.keep=__game.OFX.st.drop=0;return __game.OFX.m})()`)) }
        // 語音代理負載（選用）
        for (const c of inst) if (voice[c.i]) log('voice proxy', c.i, await c.ev(VOICE_PROXY))
        // 手機實例換成手機視窗（844×390、DPR 3、觸控）；暖機後開始量測
        for (const c of inst) if (c.V.mobile) await c.send('Emulation.setDeviceMetricsOverride', { width: c.V.w, height: c.V.h, deviceScaleFactor: c.V.dpr, mobile: true })
        await sleep(12000)
        for (const c of inst) { if (cpu[c.i] > 1) await c.send('Emulation.setCPUThrottlingRate', { rate: cpu[c.i] }) }
        await sleep(3000)
        // CPU 剖析器開始時會讓頁面停頓 1～3 秒（降速時更久），所以先開剖析器、等它穩定，再開始計量（不然這次停頓會被算成主控端卡頓、甚至觸發換主控端）
        const prof = arg('profile', ''); if (prof) { for (const k of prof.split(',').map(Number)) { await inst[k].send('Profiler.enable'); await inst[k].send('Profiler.setSamplingInterval', { interval: 1000 }); await inst[k].send('Profiler.start') } await sleep(8000) }
        const m0 = await Promise.all(inst.map((c) => c.send('Performance.getMetrics')))
        await Promise.all(inst.map((c) => c.ev(`__probe.reset()`)))
        if (!SITE && !EXT) await fetch(`http://127.0.0.1:${BR}/reset`)
        const t0 = Date.now()
        for (const h of arg('hold', '').split(';').filter(Boolean)) { const [hi, at, ms] = h.split(':').map(Number); setTimeout(() => { log('  hold I' + hi + ' ' + ms + 'ms (網路完全中斷)'); fetch(`http://127.0.0.1:${BR}/hold?inst=I${hi}&ms=${ms}`) }, at * 1000) } // --hold 實例:第幾秒:毫秒;…　模擬某位隊員的網路完全中斷（換基地台、進電梯）
        log('measuring', SEC, 's')
        for (let s = 0; s < SEC; s += 15) { await sleep(Math.min(15000, SEC * 1000 - s * 1000)); const st = await Promise.all(inst.map((c) => c.ev(`(()=>{const B=__game.RAID.B,S=B&&B.S;return S?[B.host?'H':'-','ph'+S.ph,'hp'+Math.round(S.hp),S.res||'',__game.Gx.p.dead?'D':'',__game.NET.c&&__game.NET.c.online?'on':'OFF','bad'+B.bad, 'fps'+Math.round(1000/(__probe.fr.slice(-60).reduce((a,b)=>a+b,0)/Math.max(1,__probe.fr.slice(-60).length)))].join(','):__game.gstate})()`).catch((e) => 'err'))); log('  +' + Math.round((Date.now() - t0) / 1000) + 's', st.join(' | ')) }
        const m1 = await Promise.all(inst.map((c) => c.send('Performance.getMetrics')))
        const probes = await Promise.all(inst.map((c) => c.ev(`(()=>{__probe.stop();return JSON.stringify({inst:__probe.inst,fr:__probe.fr,cost:__probe.cost,lag:__probe.lag,long:__probe.long,rx:__probe.rx,tx:__probe.tx,st:__probe.st,fetch:__probe.fetch,heap:__probe.heap,cnt:__probe.cnt,ms:__probe.ms})})()`).then(JSON.parse)))
        const profs = {}; if (prof) for (const k of prof.split(',').map(Number)) { const r = await inst[k].send('Profiler.stop'); profs[k] = r.profile }
        const bstats = SITE || EXT ? { stats: {} } : await (await fetch(`http://127.0.0.1:${BR}/stats`)).json()
        const final = await Promise.all(inst.map((c) => c.ev(`(()=>{const B=__game.RAID.B,S=B&&B.S,G=__game.Gx;return S?{res:S.res,why:S.why,ph:S.ph,hp:S.hp,dn:S.dn,host:B.host?1:0,bad:B.bad,ofx:__game.OFX.m,ofxSt:{...__game.OFX.st},fx:G.fx.length,mir:G.fx.filter(f=>f.mir).length,pages:Object.keys(__game.PG).filter(k=>k.startsWith('fx_'))}:__game.gstate})()`).catch(() => null)))
        const met = (a, b) => { const o = {}; for (const x of a.metrics) o[x.name] = [x.value]; for (const x of b.metrics) o[x.name].push(x.value); return Object.fromEntries(Object.entries(o).filter(([k]) => /Duration|JSHeapUsed|Nodes|Documents/.test(k)).map(([k, [x, y]]) => [k, /Duration/.test(k) ? +(y - x).toFixed(3) : y])) }
        const res = { name, args: { N, cpu, vps, nets, SEC, TOWN, voice, root: arg('root', ''), norw: arg('norw', ''), real: arg('real', ''), web: arg('web', ''), site: SITE }, t0, probes, cdp: inst.map((c, i) => met(m0[i], m1[i])), broker: bstats, final, profiles: Object.fromEntries(Object.entries(profs).map(([k, p]) => [k, topFns(p)])) }
        fs.writeFileSync(path.join(outDir, name + '.json'), JSON.stringify(res))
        log('saved', path.join(outDir, name + '.json'), 'final', JSON.stringify(final))
        for (const c of inst) await c.shot('end-' + name + '-' + c.i + '.jpg').catch(() => { })
        if (SITE) { for (let k = 0; k < 72; k++) { const res = await inst[0].ev(`(()=>{const B=__game.RAID.B;return B&&B.S?B.S.res||'':__game.gstate})()`).catch(() => '?'); if (res && res !== '?') { log('fight end', res); break } await sleep(5000) } await sleep(10000); log('after end', JSON.stringify(await Promise.all(inst.map((c) => c.ev(`__game.gstate`).catch(() => '?'))))) }
    } finally { for (const c of inst) c.close() }
    process.exit(0)
}
// CPU profile → 依函式累計自身時間（毫秒）前 25 名
function topFns(p) {
    const self = new Map(), dt = p.timeDeltas; const byId = new Map(p.nodes.map((n) => [n.id, n]))
    for (let i = 0; i < p.samples.length; i++) { const n = byId.get(p.samples[i]); const k = n.callFrame.functionName + ' ' + path.basename(n.callFrame.url || '') + ':' + n.callFrame.lineNumber; self.set(k, (self.get(k) || 0) + (dt[i] || 0) / 1000) }
    const tot = [...self.values()].reduce((a, b) => a + b, 0)
    return { total: +tot.toFixed(0), top: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, +v.toFixed(0)]) }
}
// 語音代理負載：在頁面內建立 3 條本機 WebRTC 對接（每條各一路 Opus 音訊來回），加上麥克風擷取（假裝置）與回音消除／降噪，近似「自己說話＋聽 3 位隊友」的客戶端負載。
const VOICE_PROXY = `(async()=>{
  const mic = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}})
  const ac = new AudioContext({latencyHint:'interactive'}); window.__vp = { pcs: [], ac }
  for (let k = 0; k < 3; k++) {
    const a = new RTCPeerConnection(), b = new RTCPeerConnection()
    a.onicecandidate = e => e.candidate && b.addIceCandidate(e.candidate); b.onicecandidate = e => e.candidate && a.addIceCandidate(e.candidate)
    const osc = ac.createOscillator(), dst = ac.createMediaStreamDestination(); osc.frequency.value = 180 + k * 60; osc.connect(dst); osc.start()
    for (const t of mic.getAudioTracks()) a.addTrack(t, mic)
    b.addTrack(dst.stream.getAudioTracks()[0], dst.stream)
    b.ontrack = e => { const el = new Audio(); el.srcObject = new MediaStream([e.track]); el.play().catch(()=>{}); const s = ac.createMediaStreamSource(new MediaStream([e.track])); s.connect(ac.createGain()) }
    a.ontrack = e => { const el = new Audio(); el.srcObject = new MediaStream([e.track]); el.play().catch(()=>{}) }
    const o = await a.createOffer(); await a.setLocalDescription(o); await b.setRemoteDescription(o); const an = await b.createAnswer(); await b.setLocalDescription(an); await a.setRemoteDescription(an)
    window.__vp.pcs.push(a, b)
  }
  await new Promise(r => setTimeout(r, 1500)); return window.__vp.pcs.map(p => p.connectionState).join(',')
})()`

if (cmd === 'run') await run()
else if (cmd !== 'up' && cmd !== 'down') { console.log('usage: up | run | down'); process.exit(1) }
