// 擺攤（鑽石）與即時交易的兩視窗測試：兩個獨立的無頭 Chrome（一個 Google 帳號、一個訪客），連到本機 PGlite 後台、本機網頁伺服器與本機的小型訊息中繼。
//   node tools/test-p0-d-browser.mjs            SHOT=<資料夾> 會把截圖存進去（不提交）
// 完全不連線上：fetch 除了 localhost 一律擋掉；WebSocket 一律改連本機中繼。資料只在記憶體。
// 流程（桌機寬度、手機寬度各走一次）：開攤 → 另一人走近購買 → 攤主信箱領鑽石；從勇者資訊提出交易 → 接受 → 放入 → 改內容取消確認 → 雙方鎖定 → 最終確認 → 結果。手機再走一次贈送。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { launch, evaluate } from './cdp.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'), SHOT = process.env.SHOT || ''
const P = { db: 54437, web: 54438, mq: 54439, a: 0, b: 0 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), kids = []
let pass = 0, fail = 0
const ok = (c, m, x) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 500)) } }
const node = (args, env = {}) => { const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore' }); kids.push(p); return p }
const waitHttp = async (u) => { for (let i = 0; i < 600; i++) { try { await fetch(u); return } catch (_) { await sleep(250) } } throw new Error('timeout ' + u) }
const SQL = async (q) => { const r = await (await fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) })).json(); if (r && r.message) throw new Error(r.message + ' ← ' + q.slice(0, 200)); return r }

// ── 小型 MQTT 3.1.1 中繼（QoS 0，只給這個測試用）
let DROP_HINT = false // 測試「提示沒收到」：丟掉交易提示
{
    const cs = new Set(), srv = http.createServer(); kids.push({ kill: () => srv.close() })
    const enc = (n) => { const o = []; do { let d = n % 128; n = (n / 128) | 0; if (n) d |= 128; o.push(d) } while (n); return o }
    const pk = (h, b) => Buffer.concat([Buffer.from([h, ...enc(b.length)]), b])
    const fr = (b) => Buffer.concat([b.length < 126 ? Buffer.from([0x82, b.length]) : b.length < 65536 ? Buffer.from([0x82, 126, b.length >> 8, b.length & 255]) : Buffer.concat([Buffer.from([0x82, 127, 0, 0, 0, 0]), (() => { const x = Buffer.alloc(4); x.writeUInt32BE(b.length); return x })()]), b])
    const hit = (f, t) => { const a = f.split('/'), b = t.split('/'); for (let i = 0; i < a.length; i++) { if (a[i] === '#') return true; if (a[i] !== '+' && a[i] !== b[i]) return false } return a.length === b.length }
    srv.on('upgrade', (rq, s) => {
        s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Protocol: mqtt\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(rq.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n')
        const c = { s, subs: new Set() }; cs.add(c); let raw = Buffer.alloc(0), mq = Buffer.alloc(0)
        const end = () => cs.delete(c); s.on('close', end); s.on('error', end)
        const pub = (body) => { const tl = body.readUInt16BE(0), t = body.subarray(2, 2 + tl).toString(); if (DROP_HINT && /\/f\//.test(t) && body.subarray(2 + tl).toString() === 't') return; const m = fr(pk(0x30, body)); for (const o of cs) if ([...o.subs].some((f) => hit(f, t))) try { o.s.write(m) } catch (_) { } }
        const onMq = () => { for (;;) { if (mq.length < 2) return; let i = 1, len = 0, mul = 1, d; do { if (i >= mq.length) return; d = mq[i++]; len += (d & 127) * mul; mul *= 128 } while (d & 128); if (mq.length < i + len) return
            const ty = mq[0] >> 4, b = mq.subarray(i, i + len); mq = mq.subarray(i + len)
            if (ty === 1) s.write(fr(Buffer.from([0x20, 2, 0, 0]))); else if (ty === 3) pub(b); else if (ty === 12) s.write(fr(Buffer.from([0xD0, 0])))
            else if (ty === 8 || ty === 10) { let o = 2; while (o < b.length) { const l = b.readUInt16BE(o), t = b.subarray(o + 2, o + 2 + l).toString(); o += 2 + l + (ty === 8 ? 1 : 0); ty === 8 ? c.subs.add(t) : c.subs.delete(t) } s.write(fr(Buffer.from(ty === 8 ? [0x90, 3, b[0], b[1], 0] : [0xB0, 2, b[0], b[1]]))) } } }
        s.on('data', (d) => { raw = Buffer.concat([raw, d]); for (;;) { if (raw.length < 6) return; const op = raw[0] & 15; let n = raw[1] & 127, o = 2; if (n === 126) { n = raw.readUInt16BE(2); o = 4 } else if (n === 127) { n = raw.readUInt32BE(6); o = 10 } if (raw.length < o + 4 + n) return
            const k = raw.subarray(o, o + 4), b = Buffer.from(raw.subarray(o + 4, o + 4 + n)); for (let i = 0; i < n; i++) b[i] ^= k[i & 3]; raw = raw.subarray(o + 4 + n); if (op === 8) { s.end(); return } if (op <= 2) { mq = Buffer.concat([mq, b]); onMq() } } })
    }).listen(P.mq)
}
const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'").replace(/mqtt:\s*'[^']*'/, "mqtt: ''")
// Chrome 的偵錯連接埠：從 54431～54435 找沒有人用的（上一次的 Chrome 有時要一陣子才放開）
const free = (p) => new Promise((ok) => { const s = net.createServer(); s.once('error', () => ok(false)); s.listen(p, '127.0.0.1', () => s.close(() => ok(true))) })
async function chrome(tag) {
    for (let p = 54431; p <= 54435; p++) {
        if (!(await free(p))) continue
        try { kids.push(await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1', '--disable-background-networking', '--disable-component-update', '--disable-sync'], port: p, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'olp0d-' + tag + '-')), w: 1280, h: 720 })); return p } catch (_) { }
    }
    throw new Error('Chrome 開不起來（54431～54435 都不能用）')
}
async function attach(port, name) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), t = list.find((x) => x.type === 'page')
    const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0; const wait = new Map(), on = new Map()
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { const [r, j] = wait.get(d.id); wait.delete(d.id); d.error ? j(new Error(d.error.message)) : r(d.result) } else if (d.method && on.has(d.method)) on.get(d.method)(d.params) }
    const c = { name, errs: [], send: (method, params = {}) => new Promise((r, j) => { const i = ++id; wait.set(i, [r, j]); ws.send(JSON.stringify({ id: i, method, params })) }), on: (m, f) => on.set(m, f) }
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(P.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') }).catch(() => { })
        if (!['localhost', '127.0.0.1'].includes(u.hostname)) return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => { })
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => { })
    })
    c.on('Runtime.exceptionThrown', (e) => c.errs.push((e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text).slice(0, 300)))
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable'); await c.send('Runtime.enable')
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const W = window.WebSocket; window.WebSocket = class extends W { constructor(u, p) { super('ws://localhost:${P.mq}/mqtt', p); this._u = u } } }` }) // 所有即時連線都改到本機中繼
    return c
}
const until = async (c, expr, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(200) } return false }
const vp = (c, w, h, m) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: m ? 2 : 1, mobile: !!m }).then(() => c.send('Emulation.setTouchEmulationEnabled', { enabled: !!m }))
const shot = async (c, name) => { if (!SHOT) return; fs.mkdirSync(SHOT, { recursive: true }); await sleep(250); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOT, name + '.png'), Buffer.from(r.data, 'base64')) }
// 失敗當下印出兩個視窗與伺服器的交易狀態（查原因用）
let CS = []
const dump = async () => {
    for (const c of CS) { await shot(c, 'dump-' + c.name); console.log('  〔' + c.name + '〕', JSON.stringify(await evaluate(c, `(() => { const T = window.__game.TRADE.T, t = T.t; return { t: t && { id: t.id, st: t.st, ask: t.ask, mk: t.mk, yk: t.yk }, busy: T.busy, open: T.open, on: T.on, last: Math.round(performance.now() - T.last), down: T.down, gs: window.__game.gstate, vis: document.visibilityState, toast: (document.querySelector('#toast') || {}).textContent, chat: [...document.querySelectorAll('#chatLog > *')].slice(-3).map((x) => x.textContent.slice(0, 60)), rpc: performance.getEntriesByType('resource').filter((x) => /rpc/.test(x.name)).slice(-8).map((x) => [x.name.split('/').pop(), Math.round(performance.now() - x.startTime), Math.round(x.duration)]) } })()`).catch((e) => String(e)))) }
    console.log('  〔伺服器〕', JSON.stringify(await SQL('select id, st, ver, ak, bk, at, now() as now from public.trades order by id desc limit 2').catch((e) => String(e))))
}
// 真的點下去：元素要看得到、沒有被別的東西蓋住
const tap = async (c, sel, ms = 15000) => {
    const f = `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.offsetParent !== null || getComputedStyle(x).position === 'fixed'); if (!el || el.disabled) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, h = document.elementFromPoint(x, y); return h && (h === el || el.contains(h) || h.contains(el)) ? [x, y] : null })()`
    let p = null; const t = Date.now() + ms; while (!p && Date.now() < t) { p = await evaluate(c, f).catch(() => null); if (!p) await sleep(150) }
    if (!p) { await dump(); await shot(c, 'fail-' + c.name); throw new Error(`${c.name} 點不到 ${sel}：` + await evaluate(c, `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e ? e.outerHTML.slice(0, 200) : '沒有這個元素' })()`)) }
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 })
    await sleep(120)
}
const type = async (c, sel, txt) => { await tap(c, sel); await evaluate(c, `document.querySelector(${JSON.stringify(sel)}).select()`); await c.send('Input.insertText', { text: String(txt) }); await sleep(120) }
const txt = (c, sel) => evaluate(c, `(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`)
const sv = async (u) => (await SQL(`select data, rev from public.saves where user_id = '${u}'`))[0]
async function login(c, how, name) {
    await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); if (!(await until(c, 'window.OL_CONFIG && window.OLAccount && window.__game'))) throw new Error('頁面沒有載入')
    if ((await evaluate(c, 'window.OL_CONFIG.supabaseUrl')) !== `http://localhost:${P.db}` || (await evaluate(c, 'window.OL_CONFIG.mqtt')) !== '') throw new Error('隔離檢查失敗')
    await evaluate(c, `(window.OLAccount.${how}(), 1)`); await sleep(2500)
    if (!(await until(c, 'window.OLAccount.user && window.__game && window.__game.ACCT.ready', 60000))) throw new Error('登入失敗')
    if (!(await until(c, `window.__game.gstate === 'create'`, 60000))) throw new Error('沒有到建立角色：' + await evaluate(c, 'window.__game.gstate'))
    await evaluate(c, `(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`)
    if (!(await until(c, `window.__game.gstate === 'town'`))) throw new Error('沒有進城')
    return evaluate(c, 'window.__game.ACCT.user.id')
}
// 換上測試用的存檔（直接改伺服器）後重新整理進城
async function load(c, uid, o) {
    await SQL(`update public.saves set data = data || '${JSON.stringify(o)}'::jsonb, rev = rev + 1 where user_id = '${uid}'`)
    await c.send('Page.navigate', { url: `http://localhost:${P.web}/?t=${Math.random().toString(36).slice(2)}` }); await sleep(1500)
    if (!(await until(c, 'window.OLAccount && window.OLAccount.user && window.__game && window.__game.ACCT.ready', 60000))) throw new Error('重新整理後沒有登入')
    if (!(await until(c, `(window.__game.gstate === 'town') || (window.__game.lgEnter(), false)`, 60000))) throw new Error('沒有進城：' + await evaluate(c, 'window.__game.gstate'))
    await until(c, 'window.__game.TRADE.T.on !== null'); await evaluate(c, `(() => { for (const id of ['#ann', '#info', '#dyeTip', '#mail']) { const e = document.querySelector(id); if (e) e.classList.add('hidden') } return 1 })()`)
}
const gears = (q) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q && /^g_/.test(k)), [G2, G3, G4] = [2, 3, 4].map((q) => gears(q)[0])
const bagOf = (a) => { const b = Array(C.bag).fill(null); a.forEach((o, i) => { b[i] = o }); return b }
const at = (c, x, y) => evaluate(c, `(() => { const p = window.__game.T.p; p.x = ${x}; p.y = ${y}; return 1 })()`)
const cnt = (d, k) => d.bag.reduce((a, o) => a + (o && o.k === k ? o.n || 1 : 0), 0)

// 綁定的強化材料（P0-12H）：背包說明、鐵匠的持有數、合成前先說明成品有幾顆綁定
async function matUi(c, tag) {
    const tip = await evaluate(c, `(() => { const g = window.__game, o = g.save.bag.find((x) => x && x.k === 'stone'); return g.itemTipHtml(o, 'knight') })()`); ok(/15 顆綁定・無法交易/.test(tip) && /強化後的裝備照常可以交易/.test(tip), '背包說明寫明幾顆綁定', tip)
    await evaluate(c, `(() => { const g = window.__game; g.openForge(); return 1 })()`); await until(c, 'window.__game.BL.real && window.__game.BL.cfg'); await evaluate(c, `(() => { const g = window.__game; g.FG.tab = 'craft'; g.FG.cn = 5; g.renderForge(); return 1 })()`); await sleep(300)
    const h = await txt(c, '#forge'); await shot(c, tag + '-0-合成綁定'); ok(/綁定 15/.test(h), '鐵匠的持有數寫明綁定幾顆', h); ok(/成品有 3 顆是綁定的/.test(h), '合成 5 顆：預告有 3 顆是綁定的', h)
    await evaluate(c, `(document.querySelector('#forge').classList.add('hidden'), 1)`)
}

try {
    node(['tools/pg-mock.mjs', String(P.db)], { MOCK_EMAIL: 'p0d@example.test', MOCK_BETA: '0' }); node(['server.mjs', String(P.web)])
    await waitHttp(`http://localhost:${P.db}/__state`); await waitHttp(`http://localhost:${P.web}/index.html`)
    for (const k of ['peek', 'friend']) await SQL(`insert into public.game_config (k, v) values ('${k}', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`) // 查看角色、戰友：線上都已開放
    await SQL(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"},"ask":120,"gone":180,"ttl":900}' where k = 'trade'`); await SQL(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}' where k = 'stall'`)
    await SQL(`insert into public.game_config (k, v) values ('bless', '{"on":{"prod":"all","beta":"all"}}'::jsonb) on conflict (k) do update set v = public.game_config.v || excluded.v`)
    P.a = await chrome('a'); P.b = await chrome('b')
    const A = await attach(P.a, 'A'), B = await attach(P.b, 'B'); CS = [A, B]
    await vp(A, 1280, 720); await vp(B, 1280, 720)
    const ua = await login(A, 'signIn', '賣家阿明'), ub = await login(B, 'signInGuest', '買家小華')
    ok((await SQL(`select guest from public.profiles where id = '${ub}'`))[0].guest === true, 'A 是 Google 帳號、B 是訪客')
    for (const [w, h, mob, tag] of [[1280, 720, false, 'pc'], [375, 812, true, 'phone']]) {
        console.log(`── ${mob ? '手機寬度 375×812' : '桌機寬度 1280×720'}`)
        await SQL(`delete from public.trades where true`); await SQL(`delete from public.mails where true`); await SQL(`update public.stalls set closed_at = now() where closed_at is null`)
        await vp(A, w, h, mob); await vp(B, w, h, mob)
        await load(A, ua, { gold: 5000, dia: 300, uid: 300, q: { done: 1, old: 1 }, bag: bagOf([{ u: 201, k: G3, e: 7 }, { u: 202, k: G2 }, { u: 203, k: 'stone', n: 65 }, { u: 204, k: G4, lk: 1 }, { u: 205, k: 'shard', n: 90 }]), mb: { stone: 15 } }) // P0-12H：65 顆裡 15 顆綁定，能交易的是 50 顆
        await matUi(A, tag)
        await load(B, ub, { gold: 5000, dia: 4000, uid: 50, q: { done: 1, old: 1 }, bag: bagOf([{ u: 7, k: G2, e: 3 }, { u: 8, k: 'stone', n: 5 }]) })
        // ── 擺攤
        await at(A, 1104, 814); for (let i = 0; i < 30 && !(await until(A, 'window.__game.STALL.on', 2000)); i++) await evaluate(A, '(window.__game.stallPoll(true), 1)') // 攤位清單是背景查詢，電腦忙碌時會自動延後
        await tap(A, '#btnStall')
        await tap(A, '#stallBody [data-sb="b0"]'); await type(A, '#stallBody [data-sp="0"]', 1500)
        await tap(A, '#stallBody [data-sb="b2"]'); ok((await evaluate(A, `document.querySelector('#stallBody [data-sn="1"]').value`)) === '50', '強化石上架：預設帶入可以賣的 50 顆（扣掉綁定的 15 顆）'); await type(A, '#stallBody [data-sn="1"]', 51); await type(A, '#stallBody [data-sp="1"]', 201); ok(/超過可以賣的數量/.test(await txt(A, '#stallSum')), '上架 51 顆：擋下並說明', await txt(A, '#stallSum')); await type(A, '#stallBody [data-sn="1"]', 40); await type(A, '#stallBody [data-sp="1"]', 201)
        const sum = await txt(A, '#stallSum'); await shot(A, `${tag}-1-開攤準備`)
        ok(/◆ 1,615/.test(sum) && /◆ 1,701/.test(sum) && /◉ 500/.test(sum) && /48 小時/.test(sum), '擺攤準備：以鑽石計價、手續費無條件進位（75＋11）、租金 500 金幣、48 小時', sum)
        await tap(A, '#stallBody [data-sdo="place"]'); await until(A, `!document.querySelector('#btnStallHere').disabled`); await tap(A, '#btnStallHere')
        ok(await until(A, '!!window.__game.STALL.mine'), '開張成功'); const s1 = await sv(ua); ok(s1.data.gold === 4500 && s1.data.dia === 300 && cnt(s1.data, 'stone') === 25, '租金扣金幣、商品離開背包', [s1.data.gold, s1.data.dia])
        await at(B, 1104, 930); for (let i = 0; i < 30 && !(await until(B, 'window.__game.STALL.rows.length === 1', 2000)); i++) await evaluate(B, '(window.__game.stallPoll(true), 1)').catch(() => 0)
        ok(await until(B, 'window.__game.STALL.rows.length === 1', 1000), '另一人看得到攤位'); const sid = await evaluate(B, 'window.__game.STALL.rows[0].id')
        await evaluate(B, `(window.__game.STALL.map.get(${sid}).fn(), 1)`); await until(B, `document.querySelectorAll('#stallBody [data-sv]').length === 2`); await tap(B, '#stallBody [data-sv]'); await tap(B, '#stallBody [data-sdo="arm"]'); const cf = await txt(B, '#stallBody .sconf')
        await shot(B, `${tag}-2-購買確認`); ok(/◆ 1,500 鑽石/.test(cf), '購買確認寫清楚是鑽石', cf)
        await tap(B, '#stallBody [data-sdo="buy"]'); ok(await until(B, 'window.__game.save.dia === 2500'), '買家扣 1,500 鑽石'); const b1 = await sv(ub); ok(b1.data.gold === 5000 && b1.data.bag.some((o) => o && o.k === G3 && o.e === 7), '裝備進背包、金幣不動')
        await until(B, '!window.__game.STALL.busy'); await tap(B, '#btnStallClose'); ok(await until(B, `document.querySelector('#stall').classList.contains('hidden')`), '關掉攤位視窗'); const m = (await SQL(`select items, kind from public.mails where user_id = '${ua}'`))[0]; ok(m && m.items[0].k === 'dia' && m.items[0].n === 1425, '攤主收到 1,425 鑽石的信（手續費 75）', m)
        // ── 即時交易：B 從勇者資訊向 A 提出
        await at(B, 1010, 930); await at(A, 960, 930); if (mob) DROP_HINT = true // 手機這一輪：提示全部丟掉，只靠輪詢也要走得完
        ok(await until(B, `[...window.__game.NET.others.values()].some((o) => o.name === '賣家阿明' && Math.hypot(o.x - 960, o.y - 930) < 60)`, 30000), '兩個視窗在村莊看得到彼此')
        await evaluate(B, `(window.__game.cvOpen('賣家阿明'), 1)`); await until(B, `!!document.querySelector('#cvBody [data-trask]')`); await shot(B, `${tag}-3-勇者資訊`); await tap(B, '#cvBody [data-trask]')
        if (mob) { await until(B, `!!window.__game.TRADE.T.t`); await evaluate(A, '(window.__game.TRADE.poll(), 1)') } // 沒收到提示的人：下一次查詢（進城、重新整理）才看得到邀請
        ok(await until(A, `/買家小華.*想和你交易/.test((document.querySelector('#trAsk:not(.hidden)') || {}).textContent || '')`, 20000), '對方跳出交易邀請'); await shot(A, `${tag}-4-邀請`); await tap(A, '#trAsk [data-tr="yes"]')
        ok(await until(A, 'window.__game.TRADE.isOpen()') && await until(B, 'window.__game.TRADE.isOpen()'), '兩邊都打開交易視窗')
        ok(await evaluate(A, `(() => { window.__game.openExp(); const x = document.querySelector('#exped').classList.contains('hidden') || !!document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('#trade'); document.querySelector('#exped').classList.add('hidden'); return x })()`), '交易視窗蓋住其他操作（不能出征）')
        await tap(A, '#tradeBody [data-tb="b1"]'); await type(A, '#tradeBody [data-tk="stone"]', 25); ok((await evaluate(A, `document.querySelector('#tradeBody [data-tk="stone"]').value`)) === '10' && /\/ 10/.test(await txt(A, '#tradeBody .trstk')), '交易放強化石：最多 10 顆（剩下的 15 顆是綁定的）', await txt(A, '#tradeBody .trstk')); await type(B, '#trDia', 1000)
        ok(await until(B, `/實收 ◆ 950/.test(document.querySelector('#tradeBody').textContent) && !!document.querySelector('#tradeBody .trc:not(.me) .slot[data-ti="y0"]') && !window.__game.TRADE.T.pushT && !window.__game.TRADE.T.sending`), '看得到對方放的裝備與自己付出的手續費', await txt(B, '#tradeBody'))
        ok(await until(A, `/你實收 ◆ 950（手續費 50）/.test(document.querySelector('#tradeBody').textContent)`), '收款方看得到實收與手續費'); await shot(A, `${tag}-5-放入`)
        await tap(A, '#tradeBody [data-tb="b3"]'); ok(!(await evaluate(A, 'window.__game.TRADE.T.d.items.length > 1')), '上鎖的裝備放不進去')
        await tap(A, '#tradeBody [data-tr="lock"]'); await tap(B, '#tradeBody [data-tr="lock"]'); await until(B, `!!document.querySelector('#tradeBody [data-tr="final"]:not([disabled])')`)
        await tap(B, '#tradeBody [data-tr="edit"]'); ok(await until(A, 'window.__game.TRADE.T.t.mk === 0'), 'B 按「改內容」：A 的鎖定也取消'); await type(B, '#trDia', 800)
        ok(await until(A, 'window.__game.TRADE.T.t.your.dia === 800'), 'A 看到新的內容'); await tap(A, '#tradeBody [data-tr="lock"]'); await tap(B, '#tradeBody [data-tr="lock"]'); await until(B, `!!document.querySelector('#tradeBody [data-tr="final"]:not([disabled])')`); await shot(B, `${tag}-6-最終確認`)
        const rv = await txt(B, '#tradeBody .trrev'); ok(/◆ 800/.test(rv) && /強化石 ×10/.test(rv) && /不能反悔/.test(rv), '最終確認列出雙方內容', rv)
        await tap(B, '#tradeBody [data-tr="final"]'); await tap(A, '#tradeBody [data-tr="final"]')
        ok(await until(A, `!!document.querySelector('#tradeBody .trdone')`) && await until(B, `!!document.querySelector('#tradeBody .trdone')`), '成交：兩邊都看到結果'); await shot(A, `${tag}-7-完成`); await shot(B, `${tag}-7-完成-對方`)
        const a2 = await sv(ua), b2 = await sv(ub), ca = await evaluate(A, '({ dia: window.__game.save.dia, rev: window.__game.ACCT.rev })'), cb = await evaluate(B, '({ dia: window.__game.save.dia, rev: window.__game.ACCT.rev })')
        ok(a2.data.dia === 300 + 760 && b2.data.dia === 2500 - 800 && cnt(b2.data, G2) === 2 && cnt(b2.data, 'stone') === 15 && cnt(a2.data, 'stone') === 15 && a2.data.mb.stone === 15 && !b2.data.mb && cnt(a2.data, G2) === 0, '伺服器存檔：鑽石 800 收 40、裝備與強化石換手', [a2.data.dia, b2.data.dia])
        ok(ca.dia === a2.data.dia && cb.dia === b2.data.dia, '兩邊的畫面都換成新的存檔', { ca, cb })
        await tap(A, '#tradeBody [data-tr="end"]'); await tap(B, '#tradeBody [data-tr="end"]'); DROP_HINT = false
        // ── 贈送：A 把鑽石送給 B
        ok(await until(A, `[...window.__game.NET.others.values()].some((o) => o.name === '買家小華' && !o.st)`, 60000), 'A 也看得到 B', await evaluate(A, `({ s: window.__game.NET.c && window.__game.NET.c.status, o: [...window.__game.NET.others.values()].map((o) => [o.name, o.st, o.x, o.y]) })`).then(async (a) => [a, await evaluate(B, `({ s: window.__game.NET.c.status, last: window.__game.NET.last, bt: window.__game.NET.bt, now: performance.now(), st: window.__game.gstate })`)]))
        await evaluate(A, `(window.__game.cvOpen('買家小華'), 1)`); await tap(A, '#cvBody [data-trask]'); await tap(B, '#trAsk [data-tr="yes"]', 30000); await type(A, '#trDia', 100); await until(B, 'window.__game.TRADE.T.t && window.__game.TRADE.T.t.your.dia === 100')
        await tap(A, '#tradeBody [data-tr="lock"]'); await tap(B, '#tradeBody [data-tr="lock"]'); await until(A, `!!document.querySelector('#tradeBody [data-tr="final"]:not([disabled])')`); const gf = await txt(A, '#tradeBody'); await shot(A, `${tag}-8-贈送確認`); ok(/沒有放任何東西。這是贈送，送出後拿不回來/.test(gf) && /確認贈送/.test(gf), '贈送：最終確認前明確警告', gf)
        await tap(A, '#tradeBody [data-tr="final"]'); await tap(B, '#tradeBody [data-tr="final"]'); await until(B, `!!document.querySelector('#tradeBody .trdone')`); await shot(B, `${tag}-9-收到贈送`); ok((await sv(ub)).data.dia === 1700 + 95 && (await SQL(`select gift from public.trades where st = 'done' order by id desc limit 1`))[0].gift, '贈送 100 鑽：對方收到 95，紀錄標明贈送')
        await tap(B, '#tradeBody [data-tr="end"]'); await until(A, `!!document.querySelector('#tradeBody .trdone')`); await tap(A, '#tradeBody [data-tr="end"]')
        // ── 重新整理接回、對方取消
        await evaluate(A, `(window.__game.cvOpen('買家小華'), 1)`); await tap(A, '#cvBody [data-trask]'); await tap(B, '#trAsk [data-tr="yes"]', 30000); await until(A, 'window.__game.TRADE.isOpen()')
        await load(B, ub, {}); ok(await until(B, 'window.__game.TRADE.isOpen()'), '交易中重新整理：回來接回同一筆交易'); const r0 = [(await sv(ua)).data.dia, (await sv(ub)).data.dia]
        await tap(B, '#btnTradeClose'); await tap(B, '#btnTradeClose'); ok(await until(A, '!window.__game.TRADE.isOpen()'), '一方取消：兩邊都關閉'); ok(JSON.stringify(r0) === JSON.stringify([(await sv(ua)).data.dia, (await sv(ub)).data.dia]), '取消後沒有任何變動')
        // 橫向檢查：視窗沒有超出畫面
    }
    // ── GM 查核頁：獨立管理入口（gm.html，和遊戲內同一份 gm-ops.js／gm-assets.js）
    console.log('── GM 查核'); await SQL(`update public.profiles set role = 'gm' where id = '${ua}'`); await vp(A, 1280, 900, false)
    await A.send('Page.navigate', { url: `http://localhost:${P.web}/gm.html?t=${Math.random()}#trades` }); await sleep(1500)
    const gmTab = async (t, want) => { await evaluate(A, `(location.hash = '#${t}', location.reload(), 1)`); await sleep(1500); const y = await until(A, `(() => { const e = document.querySelector('#infoBody'); return !!e && !e.classList.contains('hidden') && ${want}.test(e.textContent) })()`, 40000), s = await txt(A, '#infoBody'); await shot(A, 'gm-' + t); return [y && !/undefined|NaN|載入失敗|\[object/.test(s), s] }
    let g = await gmTab('trades', '/成交紀錄（最近 \\d+ 筆）/'); ok(g[0] && /贈送/.test(g[1]) && /買家小華/.test(g[1]) && /手續費/.test(g[1]), '交易・贈送：雙方、內容、鑽石、手續費、贈送標示', g[1])
    g = await gmTab('stalls', '/上架與成交紀錄/'); ok(g[0] && /成交貨幣 鑽石/.test(g[1]) && /◆ 1,500/.test(g[1]), '市場：以鑽石顯示規則、成交與手續費', g[1])
    g = await gmTab('econ', '/鑽石流向/'); ok(g[0], '經濟：鑽石流向另外一張表', g[1]); g = await gmTab('home', '/24 小時交易與贈送/'); ok(g[0], '總覽：交易與贈送摘要', g[1])
    ok(!A.errs.length && !B.errs.length, '兩個視窗都沒有程式錯誤', [A.errs, B.errs])
} catch (e) { fail++; console.log('✗ 中斷：' + (e && e.stack || e)) }
console.log(`\n${pass}/${pass + fail} 通過${fail ? `，${fail} 失敗` : ''}`)
for (const p of [P.a, P.b]) try { const v = await (await fetch(`http://127.0.0.1:${p}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r; w.onerror = r }); w.send('{"id":1,"method":"Browser.close"}'); await sleep(800) } catch (_) { } // Windows 上直接結束行程會留下 Chrome
for (const k of kids) try { k.kill() } catch (_) { }
setTimeout(() => process.exit(fail ? 1 : 0), 500)
