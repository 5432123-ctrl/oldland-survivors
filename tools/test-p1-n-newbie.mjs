// P1-07 新手引導「一次對話就出征」：node tools/test-p1-n-newbie.mjs　　（SHOT=資料夾 會存截圖）
//   全新訪客用真的滑鼠／觸控走完登入 → 創角 → 巴洛克 → 挑武器 → 出征，並數按鍵；四個一轉職業都走到開戰。
//   ＋ 按兩下、網路慢、領取失敗（請求沒送到／送到了但回應遺失）、領完就關網頁、先逛逛村子、選別的職業的武器、舊版新手進度接續、第一場回來的回報與穿裝備教學。
//   三個瀏覽器同時跑（桌機 1280×720、手機 390×844、舊進度），共用一個本機 PGlite 後台；參數 pc／phone／old 只跑其中一組。只連本機。埠 54540～54544
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), P = { db: 54540, web: 54541, pc: 54542, phone: 54543, old: 54544 }, SHOT = process.env.SHOT || ''
if (SHOT) fs.mkdirSync(SHOT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), kids = [], g = 'window.__game'
let n = 0, bad = 0
const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const end = (code) => { for (const k of kids) try { k.kill() } catch (_) { } process.exit(code) }
setTimeout(() => { console.log('逾時'); end(2) }, 420000)
const node = (a) => kids.push(spawn(process.execPath, a, { cwd: ROOT, stdio: 'ignore' }))
const up = async (u) => { for (let i = 0; i < 400; i++) { try { await fetch(u); return } catch (_) { await sleep(150) } } throw new Error('啟動逾時 ' + u) }
const SQL = async (q) => { const r = await (await fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) })).json(); if (r && r.message) throw new Error(r.message + '　' + q.slice(0, 200)); return r }
const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")

async function browser(port, phone, tag) {
    const [w, h] = phone ? [390, 844] : [1280, 720], B = { phone, clicks: 0, errs: [], net: {}, tag }
    kids.push(await launch({ port, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'oln-')), w, h }))
    const c = B.c = await connect(port), ev = B.ev = (x) => evaluate(c, x)
    // net[函式]：'drop' 請求沒送到；'lost' 伺服器做完了、回應遺失；'cut' 照常處理，但之後的存檔都送不出去；數字＝延遲毫秒。'*' 套用到全部資料庫請求
    c.on('Fetch.requestPaused', async (e) => {
        const u = new URL(e.request.url), id = { requestId: e.requestId }, fn = u.port === String(P.db) && e.request.method === 'POST' ? u.pathname.split('/').pop() : '', how = fn ? B.net[fn] ?? B.net['*'] : 0
        try {
            if (/\/src\/config\.js$/.test(u.pathname)) return await c.send('Fetch.fulfillRequest', { ...id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') })
            if (!['localhost', '127.0.0.1'].includes(u.hostname)) return await c.send('Fetch.failRequest', { ...id, errorReason: 'BlockedByClient' })
            if (how === 'lost') { const hd = { ...e.request.headers }; delete hd['Content-Length']; await fetch(e.request.url, { method: 'POST', headers: hd, body: e.request.postData }); delete B.net[fn] }
            if (how === 'lost' || how === 'drop') return await c.send('Fetch.failRequest', { ...id, errorReason: 'ConnectionReset' })
            if (how === 'cut') B.net.save_put = 'drop'
            if (how > 0) await sleep(how)
            await c.send('Fetch.continueRequest', id)
        } catch (_) { }
    })
    c.on('Runtime.exceptionThrown', (e) => B.errs.push(((e.exceptionDetails.exception || {}).description || e.exceptionDetails.text || '').slice(0, 300)))
    c.on('Runtime.consoleAPICalled', (e) => { const a = (e.args[0] || {}).value; if (e.type === 'warning' && /^quest( |$)/.test(a || '')) B.errs.push(e.args.map((x) => x.value || x.description).join(' ').slice(0, 300)) }) // Q.emit 等會把例外接住只印警告
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Runtime.enable')
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super('ws://127.0.0.1:9/', p) } } }` })
    B.size = async (W, H, m) => { await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: !!m }); await sleep(400) }
    if (phone) { await B.size(w, h, true); await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) } else await B.size(1280, 720)
    B.shot = async (name) => { if (!SHOT) return; const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 }); fs.writeFileSync(path.join(SHOT, name + '.jpg'), Buffer.from(s.data, 'base64')) }
    B.until = async (x, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(60) } return false }
    B.must = async (x, m, ms) => { if (!(await B.until(x, ms))) { await B.shot('失敗-' + B.tag); throw new Error('等不到：' + (m || x)) } }
    B.tap = async (x, y) => { B.clicks++; if (phone) { await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) } else for (const t of ['mouseMoved', 'mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type: t, x, y, button: t === 'mouseMoved' ? 'none' : 'left', clickCount: t === 'mouseMoved' ? 0 : 1 }) }
    // 只按「畫面上真的按得到」的元件：看得見、沒停用、中心點沒有被別的東西蓋住
    const FIND = `(sel, txt) => { for (const e of document.querySelectorAll(sel)) { const r = e.getBoundingClientRect(); if (r.width < 5 || r.height < 5 || e.disabled || (txt && !e.textContent.includes(txt))) continue; const x = r.x + r.width / 2, y = r.y + r.height / 2, t = document.elementFromPoint(x, y); if (t && (t === e || e.contains(t))) return [x, y] } return null }`
    B.at = (sel, txt = '') => ev(`(${FIND})(${JSON.stringify(sel)}, ${JSON.stringify(txt)})`)
    B.press = async (sel, txt = '', ms = 15000) => { const t = Date.now(); let p; while (!(p = await B.at(sel, txt)) && Date.now() - t < ms) await sleep(50); if (!p) { await B.shot('失敗-' + B.tag); throw new Error('按不到 ' + sel + ' ' + txt) } await B.tap(p[0], p[1]); return p }
    B.claim = async () => { const p = await B.press('#infoBody [data-nbx=claim]'); await sleep(430); if (await B.ev(`(() => { const b = document.querySelector('#infoBody [data-nbx=claim]'); return !!b && b.classList.contains('arm') })()`)) { if (B.size1) { await B.shot('手機-確認武器'); B.size1 = 0 } await B.press('#infoBody [data-nbx=claim]') } return p } // P1-07C：按「拿起」→ 再按一次確認
    B.key = async (code, key) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key }) }
    B.walk = (id) => ev(`new Promise((ok) => { const g = ${g}, n = g.NPCS.find((n) => n.id === '${id}'), k = (t, c) => window.dispatchEvent(new KeyboardEvent(t, { code: c, bubbles: true })); let held = [], t0 = performance.now(), lx = 0, ly = 0, st = 0; const set = (L) => { for (const c of held) if (!L.includes(c)) k('keyup', c); for (const c of L) if (!held.includes(c)) k('keydown', c); held = L }; const f = () => { const p = g.T.p, dx = n.x - p.x, dy = n.y + 30 - p.y, nr = g.T.near && g.T.near.id === '${id}'; if (nr || performance.now() - t0 > 20000) { set([]); return setTimeout(() => ok(!!nr), 150) } st = Math.hypot(p.x - lx, p.y - ly) < 0.3 ? st + 1 : 0; lx = p.x; ly = p.y; const L = []; if (st > 20) { L.push(st % 80 < 40 ? 'KeyA' : 'KeyS'); if (st > 100) st = 0 } else { if (Math.abs(dx) > 8) L.push(dx > 0 ? 'KeyD' : 'KeyA'); if (Math.abs(dy) > 8) L.push(dy > 0 ? 'KeyS' : 'KeyW') } set(L); requestAnimationFrame(f) }; f() })`)
    B.act = async () => { if (phone) await B.press('#btnAct'); else { await B.key('KeyE', 'e'); B.clicks++ } }
    B.dlg = () => ev(`(() => { const e = document.querySelector('#qdlg'); return e.classList.contains('hidden') ? '' : e.querySelector('.qd-text').textContent })()`)
    B.st = () => ev(`(() => { const q = ${g}.save.q || {}; return { s: q.s, g: q.g, done: q.done, r1: q.r1, w: (${g}.save.eq.weapon || {}).k || '', st: ${g}.gstate } })()`)
    B.bag = async (k) => (await ev(`${g}.save.bag.filter((o) => o && o.k === '${k}').length`))
    B.open = async () => { await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await B.must(`!!document.querySelector('#login:not(.hidden) #lgMain button') || (window.__game && ${g}.gstate !== 'menu')`, '登入畫面', 60000) }
    // 全新訪客：從登入畫面到進村（三次按鍵：訪客、名字欄、啟程）
    B.fresh = async (cls, name) => {
        await c.send('Page.navigate', { url: 'about:blank' }); await c.send('Storage.clearDataForOrigin', { origin: `http://localhost:${P.web}`, storageTypes: 'local_storage,cookies,indexeddb' })
        B.net = {}; await B.open(); await B.ev(`sessionStorage.clear()`); B.clicks = 0
        for (let i = 0; i < 4; i++) { B.clicks = 0; await B.press('#lgMain button', '訪客'); if (await B.until(`${g}.gstate === 'create' || !document.querySelector('#lgMain').innerText.includes('以訪客身分遊玩')`, 4000)) break } await B.must(`${g}.gstate === 'create'`, '創角畫面', 60000) // 清空儲存後的頁面偶爾會自己重新整理一次，按到的那一下就不算; await sleep(500)
        if (cls !== 'knight') await ev(`${g}.crPick('${cls}')`) // 換職業多一次點擊；和舊流程一樣，不算在比較裡
        await B.press('#crName'); await c.send('Input.insertText', { text: name }); await B.must(`(() => { const b = [...document.querySelectorAll('#crForm button')].find((b) => b.classList.contains('big')) || document.querySelector('#crGo'); return b && !b.disabled })()`, '名字可用'); await sleep(700)
        await B.press('#crForm button.big, #crGo'); await B.must(`${g}.gstate === 'town' && ${g}.save.cls === '${cls}'`, '進村', 60000); await sleep(700)
        B.uid = await ev(`window.OLAccount.user.id`)
    }
    // 重新開網頁。drop：連本機快取的存檔也清掉（等於換一台裝置），只剩雲端那一份
    B.reload = async (drop) => { await c.send('Page.navigate', { url: 'about:blank' }); await sleep(200); B.net = {}; await c.send('Page.navigate', { url: `http://localhost:${P.web}/robots.txt` }); await sleep(150); if (drop) await ev(`(() => { for (const k of Object.keys(localStorage)) if (/^oldland-survivors-acct-/.test(k)) localStorage.removeItem(k) })()`); await B.open(); await B.until(`${g}.gstate === 'town'`, 2500); if ((await ev(`${g}.gstate`)) !== 'town') { await B.press('#lgMain button', '', 30000); await B.must(`${g}.gstate === 'town'`, '重新進村', 40000) } await sleep(700) }
    B.sv = async () => (await SQL(`select rev, data from public.saves where user_id = '${B.uid}'`))[0]
    B.logs = async () => (await SQL(`select (select count(*)::int from public.nbpack_log where user_id = '${B.uid}') as pack, (select coalesce(string_agg(q, ',' order by q), '') from public.quest_log where user_id = '${B.uid}') as q`))[0]
    B.saved = async (m) => { // 雲端存檔和畫面一致：武器在身上、版本號相同、沒有待上傳
        await B.until(`!${g}.ACCT.dirty && !${g}.ACCT.busy`, 12000); const s = await B.sv(), a = await ev(`({ rev: ${g}.ACCT.rev, w: (${g}.save.eq.weapon || {}).u, bag: ${g}.save.bag.filter(Boolean).length, uid: ${g}.save.uid })`)
        ok(s.rev === a.rev && !!s.data.eq.weapon && s.data.eq.weapon.u === a.w && s.data.bag.filter(Boolean).length === a.bag, m, [s.rev, a, s.data.eq.weapon]) }
    // 走到巴洛克說話，看完兩句
    B.talk = async () => { ok(await B.walk('hunt'), `${B.tag}：走得到巴洛克`); await B.act(); await B.must(`!document.querySelector('#qdlg').classList.contains('hidden')`, '對白'); const T = [await B.dlg()]; await sleep(320); await B.press('.qd-next'); await sleep(220); T.push(await B.dlg()); await B.press('.qd-next'); return T }
    B.go = async () => { await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`, '出征對白'); await sleep(450); await B.press('.qd-next', '出征') }
    B.fight = () => B.must(`${g}.gstate === 'play' && ${g}.G.dg.id === 'goblin' && ${g}.G.dfi === 0`, '哥布林之夜・普通開戰', 40000)
    // 打滿時間後撤退回城。loot：伺服器記在這一場的掉落（場次的開始時間往前調，伺服器就當成打了一分鐘）
    B.home = async (loot = [], secs = 60) => { await B.must(`!!(${g}.G.run && ${g}.G.run.id)`, '伺服器開場'); await SQL(`update public.runs set started_at = started_at - interval '${secs} seconds', loot = loot || '${JSON.stringify(loot)}'::jsonb where user_id = '${B.uid}' and settled_at is null`); await ev(`(${g}.G.t = ${secs}, 1)`); await ev(`(document.querySelector('#btnQuit').click(), 1)`); await B.must(`${g}.gstate === 'over' && !document.querySelector('#btnMenu').disabled`, '結算', 30000) }
    return B
}
const WEAPON = { knight: 'w_sword2', mage: 'w_staff2', archer: 'w_bow2', swordsman: 'w_blade2' }
// 主按鈕要整顆在畫面裡，而且夠大
const big = (B, sel) => B.ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.height >= 40, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom), innerWidth, innerHeight] })()`)

async function counted(B, cls, name, tag) {
    await B.fresh(cls, name); ok(B.clicks === 3, `${B.tag}：登入到進村 3 次按鍵`, B.clicks); await B.shot(`${tag}-1進村`)
    const T = await B.talk(); ok(T[0].includes('巴洛克') && T[0].includes('哥布林王') && T[1].includes('武器') && T[0] !== T[1], `${B.tag}：巴洛克的兩句對白`, T)
    await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`, '挑一把武器'); await sleep(250); await B.shot(`${tag}-2挑一把武器`)
    ok(await B.ev(`document.querySelectorAll('#infoBody .nbcard').length === 4 && document.querySelector('#infoBody .nbcard.on').dataset.nbp === '${WEAPON[cls]}'`), `${B.tag}：四把都能選，職業能用的那把預先選好`)
    const b = await big(B, '#infoBody [data-nbx=claim]'); ok(b[0], `${B.tag}：領取鈕不用捲動就按得到`, b)
    await B.claim(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`, '出征對白'); await sleep(450); await B.shot(`${tag}-3出征`)
    const v = await B.st(), b2 = await big(B, '#qdlg .qd-next'); ok(v.w === WEAPON[cls] && v.s === 'nb3', `${B.tag}：按一次就領取並穿上【${WEAPON[cls]}】`, v); ok(b2[0], `${B.tag}：「出征」整顆在畫面裡`, b2)
    ok(!!(await B.at('#qdlg .qd-skip', '先逛逛村子')), `${B.tag}：旁邊有「先逛逛村子」`)
    await B.press('.qd-next', '出征'); await B.fight(); const N = B.clicks; ok(N <= 9, `${B.tag}：登入畫面到開戰共 ${N} 次按鍵（目標 9 次以內）`, N)
    const L = await B.logs(), pot = await B.ev(`['pot_r', 'pot_o', 'pot_w', 'stone', 'tfscroll'].map((k) => k + ${g}.save.bag.reduce((n, o) => n + (o && o.k === k ? o.n || 1 : 0), 0)).join()`)
    ok(L.pack === 1 && L.q === 'nb1' && pot === 'pot_r150,pot_o50,pot_w10,stone10,tfscroll10', `${B.tag}：禮包內容完整、只領一次`, [L, pot]); await B.saved(`${B.tag}：穿上的武器已經存到雲端`)
    return N
}

const pc = async (B) => {
    // 騎士：完整走一次 → 第一場打完回到巴洛克身邊 → 自動回報 → 帶回新裝備時教背包
    await counted(B, 'knight', '測試騎士', '桌機')
    await B.home([['w_body2', 1, 0]]); ok(await B.ev(`(document.querySelector('#over .qstrip') || {}).textContent.includes('巴洛克')`), '結算畫面說明回城回報'); await B.press('#btnMenu', '返回城鎮'); await B.must(`${g}.gstate === 'town'`)
    ok(await B.ev(`Math.hypot(${g}.T.p.x - 1108, ${g}.T.p.y - 706) < 72`), '第一場打完：回到巴洛克身邊'); await B.must(`!document.querySelector('#qdlg').classList.contains('hidden')`, '自動回報對白', 8000); await sleep(300); await B.shot('桌機-4回城回報')
    ok(await B.ev(`${g}.save.bag.some((o) => o && o.k === 'w_body2')`), '戰利品在背包裡')
    const g0 = await B.ev(`${g}.save.gold`); for (let i = 0; i < 3; i++) { await sleep(220); if (i === 2) ok((await B.dlg()).includes('打到的裝備穿上'), '有新裝備：巴洛克提醒穿上', await B.dlg()); await B.press('.qd-next') }
    await B.must(`${g}.save.q.s === 'nb4'`, '進到下一個任務'); ok((await B.ev(`${g}.save.gold`)) === g0 + 300 && (await B.logs()).q === 'nb1,nb3', '回報的酬勞 300 金幣只由伺服器發一次', await B.logs())
    await sleep(200); ok(await B.ev(`document.querySelector('#btnBag').classList.contains('qpulse') && document.querySelector('#qtrack').textContent.includes('點兩下穿上')`), '第一場回來才教背包與穿裝備'); await B.shot('桌機-5教背包')
    const row = await B.ev(`${g}.save.bag.findIndex((o) => o && o.k === 'w_body2')`)
    await B.press('#btnBag'); await sleep(400); ok(await B.ev(`!!document.querySelector('#bagGrid .slot[data-k="b${row}"].qpulse')`), '背包裡亮出要穿的那一格'); await B.shot('桌機-6背包')
    await B.press(`#bagGrid .slot[data-k="b${row}"]`); await B.press(`#bagGrid .slot[data-k="b${row}"]`); await B.must(`(${g}.save.eq.body || {}).k === 'w_body2'`, '穿上新衣服'); await sleep(200)
    ok(await B.ev(`${g}.save.q.g.gear === 1 && !document.querySelector('.qpulse') && ${g}.save.q.s === 'nb4'`), '學會了：提示收掉，任務不受影響')
    ok(await B.ev(`${g}.NPCS.some((n) => n.id === 'guild') && document.querySelector('#qtrack').textContent.includes('雷恩')`), '接著找雷恩')

    // 法師：按兩下＋網路慢（每個請求 1.2 秒）
    await B.fresh('mage', '測試法師'); B.net = { '*': 1200 }; await B.walk('hunt'); await B.key('KeyE', 'e'); await B.key('KeyE', 'e'); await sleep(300); ok((await B.dlg()).startsWith('新面孔'), '說話鍵連按兩下：不會跳過第一句')
    for (let i = 0; i < 2; i++) { await B.press('.qd-next'); await B.tap(640, 300); await sleep(250) }
    ok(await B.ev(`document.querySelector('#qdlg .qd-next').disabled && document.querySelector('#qdlg .qd-next').textContent === '稍等…'`), '網路慢：對白留著，按鈕變成「稍等…」'); await B.shot('桌機-網路慢'); await B.key('KeyE', 'e'); await B.key('KeyE', 'e')
    await B.must(`!!document.querySelector('#infoBody.nbq')`, '挑一把武器', 20000); ok(await B.ev(`document.querySelector('#exped').classList.contains('hidden')`), '等待時多按的鍵不會打開別的視窗')
    { const p = await B.press('#infoBody [data-nbx=claim]'); await B.tap(p[0], p[1]); await sleep(120); ok(await B.ev(`document.querySelector('#infoBody [data-nbx=claim]').textContent.includes('確定拿')`) && (await B.logs()).pack === 0, '連點兩下：停在確認，不會直接領走'); await sleep(420); await B.shot('桌機-確認武器'); await B.press('#infoBody [data-nbx=claim]'); await B.tap(p[0], p[1]); await B.tap(p[0], p[1]); await sleep(100); ok(await B.ev(`document.querySelector('#infoBody [data-nbx=claim]').textContent === '領取中…'`), '確認後連按：只送一次，顯示「領取中…」') }
    await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`, '出征對白', 20000); { const L = await B.logs(), v = await B.st(); ok(L.pack === 1 && L.q === 'nb1' && v.w === 'w_staff2', '連按不會重複領取', [L, v]) }
    B.net = {}; await sleep(450); await B.press('.qd-skip', '先逛逛村子'); await sleep(200); ok((await B.st()).st === 'town' && !(await B.dlg()), '先逛逛村子：留在村裡')
    ok(await B.ev(`document.querySelector('#qtrack').textContent.includes('巴洛克')`), '追蹤面板仍然指向巴洛克'); await B.shot('桌機-先逛逛村子')
    await B.walk('item'); await B.walk('hunt'); await B.key('KeyE', 'e'); await B.go(); await B.key('KeyE', 'e'); await B.fight(); ok((await B.st()).w === 'w_staff2', '法師：逛完回來一句話就出征'); await B.saved('法師：武器存到雲端')

    // 弓手：任務獎勵沒送到 → 再談一次；禮包回應遺失（伺服器其實發了）→ 再按一次就接上，不會多一把
    await B.fresh('archer', '測試弓手'); B.net = { quest_claim: 'drop' }; await B.talk(); await B.must(`document.querySelector('#qdlg').classList.contains('hidden')`); await sleep(300); ok((await B.st()).s === 'nb1' && !(await B.ev(`!!document.querySelector('#infoBody.nbq') && !document.querySelector('#info').classList.contains('hidden')`)), '獎勵沒領到：停在原來的步驟')
    B.net = { nbpack_claim: 'lost' }; await B.talk(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`, '挑一把武器'); await B.claim(); await B.must(`!!document.querySelector('#infoBody [data-nbx=later]')`, '失敗提示'); await sleep(250); await B.shot('桌機-領取失敗')
    ok((await B.logs()).pack === 1 && (await B.bag('w_bow2')) === 0, '回應遺失：伺服器已發、畫面還不知道'); await B.claim(); await B.go(); await B.fight()
    { const L = await B.logs(), d = (await B.sv()).data, all = [...d.bag, ...Object.values(d.eq)].filter((o) => o && o.k === 'w_bow2').length; ok(L.pack === 1 && all === 1 && (await B.st()).w === 'w_bow2', '弓手：再按一次就接上，只有一把弓', [L, all]) } await B.saved('弓手：武器存到雲端')
}

const phone = async (B) => {
    await counted(B, 'swordsman', '測試武士', '手機')
    // 橫式手機：兩個新畫面的主按鈕都按得到
    await B.fresh('swordsman', '橫式武士'); await B.size(740, 360, true); await B.talk(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`); await sleep(300); await B.shot('手機橫式-1挑一把武器'); { const b = await big(B, '#infoBody [data-nbx=claim]'); ok(b[0], '橫式 740×360：領取鈕在畫面裡', b) }
    // 選別的職業的武器：要再確認一次；選了就照給，不會替他穿
    await B.press('#infoBody [data-nbp=w_sword2]'); await B.press('#infoBody [data-nbx=claim]'); await sleep(150); ok(await B.ev(`document.querySelector('#infoBody [data-nbx=claim]').textContent.includes('不能用')`) && (await B.logs()).pack === 0, '選別的職業的武器：先提醒，不直接領'); await B.shot('手機橫式-2選別的職業')
    await B.press('#infoBody [data-nbp=w_blade2]'); await B.claim(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`); await sleep(450); await B.shot('手機橫式-3出征'); { const b = await big(B, '#qdlg .qd-next'); ok(b[0], '橫式 740×360：「出征」在畫面裡', b) }
    await B.size(390, 844, true)
    // 領完馬上關掉網頁、武器還沒存上雲端 → 換一台裝置回來
    await B.fresh('knight', '關網頁騎士'); await B.talk(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`); B.net = { nbpack_claim: 'cut' }; await B.claim(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`)
    { const d = (await B.sv()).data; ok(!d.eq.weapon && d.bag.some((o) => o && o.k === 'w_sword2'), '（前提）雲端：武器在背包、還沒穿上') }
    await B.ev(`(window.fetch = () => Promise.reject(new TypeError('斷線')), 1)`); await B.reload(true); { const v = await B.st(); ok(v.s === 'nb2' && !v.w, '回來時停在「穿上武器」', v) } await B.shot('手機-關網頁回來')
    await B.walk('hunt'); await B.act(); await B.go(); await B.fight(); ok((await B.st()).w === 'w_sword2' && (await B.logs()).pack === 1, '再找巴洛克：替他穿上並出征，沒有重複領'); await B.saved('關網頁回來：武器存到雲端')
}

const older = async (B) => {
    // 一直領不到：先出征 → 打完回來領禮包 → 直接回報
    await B.fresh('mage', '先打再領'); await B.talk(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`); B.net = { nbpack_claim: 'drop' }; await B.claim(); await B.press('#infoBody [data-nbx=later]'); await B.go(); await B.fight(); B.net = {}
    await B.home(); await B.press('#btnMenu', '返回城鎮'); await B.must(`${g}.gstate === 'town'`); await sleep(500); await B.walk('hunt'); await B.act(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`); await B.claim(); await B.must(`!document.querySelector('#qdlg').classList.contains('hidden')`, '回報對白')
    for (let i = 0; i < 3; i++) { await sleep(320); await B.press('.qd-next') } await B.must(`${g}.save.q.s === 'nb4'`, '回報完成'); { const L = await B.logs(); ok(L.pack === 1 && L.q === 'nb1,nb3' && (await B.st()).w === 'w_staff2', '領不到也能先出征，回來補領並回報', L) }

    // 舊版的新手進度：直接改雲端存檔，重新登入後接著走（同一個帳號，每次重設）
    const old = async (q, { pack, worn, logs = [], bag = [] }) => {
        await SQL(`delete from public.nbpack_log where user_id = '${B.uid}'`); await SQL(`delete from public.quest_log where user_id = '${B.uid}'`)
        for (const x of logs) await SQL(`insert into public.quest_log (user_id, q) values ('${B.uid}', '${x}')`)
        if (pack) await SQL(`insert into public.nbpack_log (user_id, stage, env, lv, pick, got) values ('${B.uid}', 1, 'prod', 1, 'w_staff2', '{"items":[["w_staff2",1]],"ded":{},"u":[7001]}')`)
        const items = [...(pack && !worn ? [{ u: 7001, k: 'w_staff2' }] : []), ...bag], b = Array.from({ length: 48 }, (_, i) => items[i] || null)
        await SQL(`update public.saves set data = data || '${JSON.stringify({ q: { v: 1, tip: { mv: 1 }, ...q }, bag: b, uid: 7100, gold: 0 })}'::jsonb || jsonb_build_object('eq', '${JSON.stringify(worn ? { weapon: { u: 7001, k: 'w_staff2' } } : {})}'::jsonb), rev = rev + 1 where user_id = '${B.uid}'`); await B.reload(true)
    }
    await old({ s: 'nb2', g: {}, t: { nb1: 1 } }, { logs: ['nb1'] }); await B.walk('hunt'); await B.act(); await B.must(`!!document.querySelector('#infoBody.nbq [data-nbx=claim]')`, '舊進度：挑武器'); await B.claim(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`); ok((await B.logs()).pack === 1 && (await B.st()).w === 'w_staff2', '舊進度「還沒開背包」：接到挑武器 → 出征')
    await old({ s: 'nb2', g: { bag: 1, box: 1 }, t: { nb1: 1 } }, { logs: ['nb1'], pack: 1 }); await B.walk('hunt'); await B.act(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`, '舊進度：出征'); ok((await B.logs()).pack === 1 && (await B.st()).w === 'w_staff2' && (await B.bag('w_staff2')) === 0, '舊進度「領了禮包還沒穿」：穿上 → 出征，不重複領')
    await old({ s: 'nb3', g: { go1: 1 }, t: { nb1: 1, eq: 1, nb2: 1 } }, { logs: ['nb1'], pack: 1, worn: 1 }); await B.walk('hunt'); await B.act(); await B.must(`document.querySelector('#qdlg.go:not(.hidden)')`, '舊進度：出征'); ok(true, '舊進度「聽過任務還沒出征」：直接出征')
    await old({ s: 'nb3', g: { go: 1, run: 1 }, w: 1, t: { nb1: 1, eq: 1, nb2: 1, run: 1, end: 1 } }, { logs: ['nb1'], pack: 1, worn: 1 }); await B.walk('hunt'); await B.act(); await sleep(300); ok((await B.dlg()).includes('哥布林王倒下'), '舊進度「打完還沒回報」：回報對白', await B.dlg()); for (let i = 0; i < 3; i++) { await sleep(320); await B.press('.qd-next') } await B.must(`${g}.save.q.s === 'nb4'`, '舊進度：回報完成'); ok((await B.logs()).q === 'nb1,nb3', '舊進度：回報領到酬勞')
    await old({ s: 'nb4', g: {}, t: { nb1: 1, eq: 1, nb2: 1, nb3: 1 } }, { logs: ['nb1', 'nb3'], pack: 1, worn: 1, bag: [{ u: 7002, k: 'w_body2' }] }); ok(await B.ev(`!document.querySelector('#btnBag').classList.contains('qpulse') && !document.querySelector('#qtrack').textContent.includes('點兩下') && document.querySelector('#qtrack').textContent.includes('雷恩')`), '舊進度「自己穿過裝備的」：不再教一次')
    // 還沒學穿裝備時，教學不擋下一個任務；跳過指引後，完整的禮包視窗照舊（自選要再確認一次、不自動穿）
    await old({ s: 'nb4', g: {}, aw: 1, t: { nb1: 1, eq: 1, nb2: 1, nb3: 1 } }, { logs: ['nb1', 'nb3'], pack: 1, worn: 1, bag: [{ u: 7002, k: 'w_body2' }] }); await B.ev(`(() => { const p = ${g}.T.p, n = ${g}.NPCS.find((n) => n.id === 'guild'); p.x = n.x + 20; p.y = n.y + 36 })()`); await B.walk('guild'); await B.act(); for (let i = 0; i < 3; i++) { await sleep(320); await B.press('.qd-next') }
    await B.must(`${g}.save.q.g.talk === 1`, '雷恩的對話完成'); ok(await B.ev(`document.querySelector('#qtrack').textContent.includes('點兩下穿上') && document.querySelector('#qtrack').textContent.includes('技能樹')`), '沒穿新裝備也能先找雷恩，教學還留著')
    await old({ s: 'nb2', g: {}, t: { nb1: 1 } }, { logs: ['nb1'] }); await B.press('#qtrack [data-skip=ask]'); await B.press('#qtrack [data-skip="1"]'); await sleep(300); await B.walk('hunt'); await B.act(); const see = (q) => B.ev(`document.querySelector('${q}').scrollIntoView({ block: 'center' })`) /* 完整視窗比較長，要捲動 */; await B.must(`!!document.querySelector('#infoBody [data-nbx=claim]')`); await see('#infoBody .nbcard[data-nbp=w_staff2]'); await B.press('#infoBody .nbcard[data-nbp=w_staff2]'); await see('#infoBody [data-nbx=claim]'); await B.press('#infoBody [data-nbx=claim]'); await sleep(450); const p0 = (await B.logs()).pack; await see('#infoBody [data-nbx=claim]'); await B.press('#infoBody [data-nbx=claim]'); await B.must(`!!document.querySelector('#infoBody [data-nbx=bag]')`, '完整禮包視窗領取')
    ok(p0 === 0 && (await B.logs()).pack === 1 && !(await B.st()).w && (await B.st()).done === 1, '跳過指引：完整的禮包視窗照舊')
}

try {
    node(['tools/pg-mock.mjs', String(P.db)]); node(['server.mjs', String(P.web)]); await up(`http://localhost:${P.db}/__state`); await up(`http://localhost:${P.web}/index.html`)
    await SQL(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') || '{"fresh":null}' where k = 'nbpack'`); await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{since,prod}', '"2026-01-01T00:00:00+00:00"') where k = 'quest'`)
    const only = process.argv[2], S = [['pc', false, '桌機', pc], ['phone', true, '手機', phone], ['old', false, '舊進度', older]].filter((x) => !only || x[0] === only)
    await Promise.all(S.map(async ([k, ph, tag, run]) => {
        const B = await browser(P[k], ph, tag)
        try { await run(B) } catch (e) { ok(false, tag + '流程中斷：' + e.stack) }
        ok(!B.errs.length, `${tag}：頁面沒有程式錯誤`, B.errs)
    }))
} catch (e) { ok(false, e.stack) }
console.log(`\n${n - bad}/${n} 通過`); setTimeout(() => end(bad || !n ? 1 : 0), 300) // 先讓連線關完（Windows 的 Node.js 馬上結束會異常中止）；一項都沒跑也算失敗
