// 背包擴充的畫面測試（只連本機）：node tools/test-bagx-ui.mjs　　SHOT=<資料夾> 存截圖（不提交）；PART=old 只跑舊版頁面；OLD=<版本> 舊版頁面的來源（預設 33f4ff0＝?v=382）
//   莉娜兩個頁籤、背包三頁與鎖頭、確認才扣款、回應遺失不多扣、重新登入、倉庫／班洛／擺攤／交易用得到第 2、3 頁；最後讓真的舊版頁面載入 144 格的帳號再存檔，一件都不能少。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
import '../src/loot.js'
const C = globalThis.OL_LOOT.CFG, SHOT = process.env.SHOT || '', PART = process.env.PART || ''
const off = PART === 'old' ? 1 : 0, ports = { db: 54644 + off, web: 5644 + off, cdp: 9644 + off }
let n = 0, bad = 0
const ok = (c, m, x) => { n++; if (!c) bad++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
const gears = (q) => Object.keys(C.items).filter((k) => C.items[k].sell && C.items[k].q === q && !C.items[k].c && !C.stack[k] && /^g_/.test(k)), G = [1, 2, 3].map((q) => gears(q))
const items = (a, b, u0 = 2000) => { const o = Array(b).fill(null); for (let i = 0; i < a; i++) o[i] = { u: u0 + i, k: G[i % 3][i % G[i % 3].length], ...(i % 7 === 3 ? { e: 1 + (i % 9) } : {}), ...(i % 11 === 5 ? { lk: 1 } : {}) }; return o }
const net = (p) => async (q) => { const r = await (await fetch(`http://localhost:${p}/__sql`, { method: 'POST', body: JSON.stringify({ q }) })).json(); if (r && r.message) throw new Error(r.message); return r }
const J = JSON.stringify, all = (d) => [...d.bag, ...Object.values(d.eq || {}), ...d.box, ...(d.wh || [])].filter(Boolean)
const tot = (d) => { const t = {}; for (const o of all(d)) { const k = C.stack[o.k] ? o.k : [o.k, o.u, o.e | 0, o.lk | 0].join(); t[k] = (t[k] || 0) + (o.n || 1) } return J([d.dia, d.bagx | 0, Object.keys(t).sort().map((k) => [k, t[k]])]) }
const session = async (opt = {}) => {
    const { c, until, kill } = await boot({ ports, w: 1280, h: 720, limit: 400000, ...opt }), sql = net(ports.db), ev = (x) => evaluate(c, x)
    const uid = (await sql(`select user_id from public.saves limit 1`))[0].user_id
    await sql(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    for (const k of ['trade', 'stall', 'gearlock']) await sql(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}'::jsonb where k = '${k}'`)
    await sql(`update public.game_config set v = v || '{"staff":true,"ask_n":999,"cool":0,"cur":"dia","env":["prod","beta"]}'::jsonb where k in ('stall', 'trade')`)
    const sv = async () => (await sql(`select data, rev from public.saves where user_id = '${uid}'`))[0]
    const put = (o) => sql(`update public.saves set rev = rev + 1, data = (data - 'bagx') || '${J(o)}'::jsonb where user_id = '${uid}'`)
    const enter = async () => {
        const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
        await until(`window.__game && ['town','menu'].includes(window.__game.gstate) && window.__game.ACCT.ready`, 40000); await sleep(800)
        await until(`(window.__game.gstate === 'town' || (document.querySelector('#btnStart').click(), false))`, 40000); await sleep(1500)
        await ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); document.querySelectorAll('.qtip,.tipcard,#qtrack').forEach((e) => e.classList.add('hidden')); document.querySelector('#info').classList.add('hidden'); return 1 })()`)
    }
    const click = (s) => ev(`(() => { const e = document.querySelector(${J(s)}); if (!e || e.disabled) return false; e.click(); return true })()`)
    const size = async (w, h) => { const m = w < 1000; await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: m }); await c.send('Emulation.setTouchEmulationEnabled', m ? { enabled: true, maxTouchPoints: 5 } : { enabled: false }); await sleep(500) }
    const shot = async (f) => { if (!SHOT) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOT, f + '.png'), Buffer.from(r.data, 'base64')) }
    const idle = async () => { await sleep(250); await until(`!window.__game.ACCT.busy && !window.__game.ACCT.dirty`, 20000); await sleep(150) }
    return { c, until, kill, sql, ev, uid, sv, put, enter, click, size, shot, idle }
}
const SIZES = [[1280, 720], [1920, 1080], [390, 844], [844, 390]]
const HID = `['#info', '#depot', '#gshop', '#stall'].forEach((k) => document.querySelector(k).classList.add('hidden'))`
const probe = (win, sel) => `(() => { const r = document.querySelector(${J(win)}).getBoundingClientRect(), t = [...document.querySelectorAll(${J(sel)})].map((e) => e.getBoundingClientRect()); return { in: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1, h: Math.round(Math.min(...t.map((x) => x.height))), w: Math.round(Math.min(...t.map((x) => x.width))) } })()`

if (PART !== 'old') {
    const S = await session(), { ev, click, sv, put, enter, size, shot, idle, until, sql, uid } = S
    try {
        // ── 1. 還沒擴充：背包三頁、後兩頁鎖住；莉娜兩個頁籤
        await put({ gold: 300000, dia: 3500, uid: 9000, eq: {}, box: [], wh: items(5, 5, 7000), bag: items(48, 48) }); await enter(); const t0 = tot((await sv()).data)
        await ev(`(window.__game.toggleGear('bag', true), 1)`); let r = await ev(`({ tabs: [...document.querySelectorAll('#bagTabs button')].map((b) => b.textContent.trim() + (b.classList.contains('lock') ? '鎖' : '')), cells: document.querySelectorAll('#bagGrid .slot').length, n: document.querySelector('#bagCount').textContent })`)
        ok(J(r.tabs) === J(['第 1 頁', '第 2 頁鎖', '第 3 頁鎖']) && r.cells === 48 && r.n === '48 / 48', '背包：三個頁籤，後兩頁鎖住；48 / 48', r)
        await click('#bagTabs [data-p="1"]'); await click('#bagGrid [data-bx]'); r = await ev(`({ lock: document.querySelectorAll('#bagGrid .slot.lock').length, t: document.querySelector('#gtoast').textContent })`); ok(r.lock === 48 && /莉娜/.test(r.t) && /1,000/.test(r.t), '點鎖住的格子：提示向莉娜購買', r)
        await ev(`(window.__game.toggleGear('bag', false), window.__game.openStore(), 1)`); const rows = () => ev(`[...document.querySelectorAll('#infoBody .sitem .txt')].map((e) => e.firstChild.textContent)`)
        r = await rows(); ok(r.includes('治癒藥水') || r.some((x) => /藥水/.test(x)) && !r.includes('背包擴充') && !r.includes('更名卷軸'), '金幣商品頁籤：只有金幣商品', r); const gold = r
        await click('#infoBody .gtab:nth-child(2)'); r = await rows(); ok(r[0] === '背包擴充' && !r.some((x) => gold.includes(x)), '鑽石商品頁籤：背包擴充等，沒有金幣商品', r)
        for (const [w, h] of SIZES) { await size(w, h); await ev(`(window.__game.openStore(), 1)`); await sleep(200); r = await ev(probe('#info .box', '#infoBody .gtab, .bagx .btn')); ok(r.in && r.h >= (w < 1000 ? 40 : 30), `商店 ${w}×${h}：視窗在畫面內、按鈕夠大（重開商店停在上次的頁籤）`, r); await shot(`shop-dia-${w}x${h}`); if (w !== 1920) { await click('#infoBody .gtab:nth-child(1)'); await shot(`shop-gold-${w}x${h}`); await click('#infoBody .gtab:nth-child(2)') } }
        await size(1280, 720)
        // ── 2. 購買：要按兩次；連點不算
        await click('.bagx .btn'); await click('.bagx .btn'); await sleep(500); ok((await sv()).data.dia === 3500 && await ev(`document.querySelector('.bagx .btn').textContent`) === '確認購買', '連點兩下：停在確認，不扣款'); await shot('shop-confirm')
        await click('.bagx .btn'); await until(`(window.__game.save.bagx | 0) === 1`, 15000); await idle(); let s = await sv()
        r = await ev(`({ t: document.querySelector('#gtoast').textContent, x: document.querySelector('.bagx .bxn').textContent, len: window.__game.save.bag.length })`); ok(s.data.dia === 2500 && s.data.bagx === 1 && s.data.bag.length === 60 && /48 格 → 60 格/.test(r.t) && /60 → 72/.test(r.x) && r.len === 60, '確認後：背包全滿也能擴充到 60 格，扣 1,000', r)
        ok(tot({ ...s.data, dia: 3500, bagx: 0 }) === t0, '原有道具完全不變')
        // 回應遺失：伺服器已經成交，頁面沒收到
        await ev(`(() => { const f = window.fetch; window.__lost = 0; window.fetch = async (...a) => { const r = await f(...a); if (String(a[0].url || a[0]).includes('/rpc/shop_buy') && !window.__lost) { window.__lost = 1; throw new TypeError('Failed to fetch') } return r }; return 1 })()`)
        await click('.bagx .btn'); await sleep(500); await click('.bagx .btn'); await until(`(window.__game.save.bagx | 0) === 2`, 25000); await idle(); await sleep(400); s = await sv()
        r = await ev(`({ lost: window.__lost, t: document.querySelector('#gtoast').textContent })`); ok(r.lost === 1 && s.data.dia === 1500 && s.data.bagx === 2, '回應遺失：頁面同步後認出已經買到，只扣一次', [r, s.data.dia, s.data.bagx]); ok(/背包擴充完成/.test(r.t), '回應遺失後的提示', r)
        await click('.bagx .btn'); await sleep(500); await click('.bagx .btn'); await until(`(window.__game.save.bagx | 0) === 3`, 15000); await idle(); r = await ev(`(() => { const b = document.querySelector('.bagx .btn'); return [b.disabled, b.title] })()`); ok(r[0] && r[1] === '鑽石不足' && (await sv()).data.dia === 500, '剩 500 鑽石：按鈕停用', r)
        // ── 3. 144 格：重新登入、三頁、各視窗
        const B = items(110, 144); B[143] = { u: 2900, k: G[1][2], e: 3 }; B[120] = { u: 2901, k: 'stone', n: 80 }; B[130] = { u: 2902, k: G[2][0] }
        await put({ bagx: 8, dia: 5000, gold: 300000, bag: B, eq: {} }); await enter(); const t1 = tot((await sv()).data)
        await ev(`(window.__game.toggleGear('bag', true), 1)`); r = await ev(`({ lock: document.querySelectorAll('#bagTabs .lock').length, n: document.querySelector('#bagCount').textContent })`); ok(!r.lock && r.n === '113 / 144', '重新登入：144 格都在', r)
        await click('#bagTabs [data-p="2"]'); r = await ev(`(() => { const e = [...document.querySelectorAll('#bagGrid .slot')]; return [e.length, e[0].dataset.k, e[47].dataset.k, e.filter((x) => x.querySelector('.ico')).length] })()`); ok(J(r) === J([48, 'b96', 'b143', 17]), '第 3 頁：第 97～144 格', r)
        for (const [w, h] of SIZES) { await size(w, h); await ev(`(window.dispatchEvent(new Event('resize')), 1)`); await sleep(500); r = { ...await ev(probe('#bagWin', '#bagTabs button, #bagGrid .slot')), clear: await ev(`document.querySelector('#bagWin').getBoundingClientRect().right <= document.querySelector('#townSide').getBoundingClientRect().left + 1`) }; ok(r.in && r.clear && r.w >= (w < 1000 ? 30 : 40), `背包 ${w}×${h}：在畫面內、沒有被右側按鈕蓋住`, r); await shot(`bag-p3-${w}x${h}`) }
        await ev(`(window.__game.toggleGear('eq', true), 1)`); await sleep(200); await shot('bag-eq-844x390'); await size(1280, 720); await shot('bag-eq-1280x720')
        // 從第 3 頁穿上、第 1 頁滿時卸下會翻到那一頁
        r = await ev(`(() => { const g = window.__game, i = g.save.bag.findIndex((o, j) => j >= 96 && o && g.ITEMS[o.k].slot && !g.ITEMS[o.k].cls), u = g.save.bag[i].u; g.gearAct('b' + i); const s = Object.keys(g.save.eq).find((k) => g.save.eq[k] && g.save.eq[k].u === u); g.save.bag[i] = null; document.querySelector('#bagTabs [data-p="0"]').click(); g.gearAct('e' + s); const j = g.save.bag.findIndex((o) => o && o.u === u); return [i, s, j, document.querySelector('#bagTabs .on').dataset.p] })()`); ok(r[1] && r[2] >= 96 && r[3] === '2', '穿上第 3 頁的裝備再卸下：翻到裝備所在的頁', r)
        await idle(); ok(tot((await sv()).data) === t1, '穿脫後存檔：總數不變')
        await ev(`(document.querySelector('#btnSort').click(), 1)`); await idle(); s = await sv(); ok(tot(s.data) === t1 && s.data.bag.length === 144 && s.data.bag.findIndex((o) => !o) === 113, '整理：144 格一起排，總數不變', s.data.bag.findIndex((o) => !o))
        await ev(`(window.__game.toggleGear('bag', false), window.__game.toggleGear('eq', false), window.__game.openDepot(), 1)`)
        for (const [w, h] of SIZES) { await size(w, h); await ev(`(window.dispatchEvent(new Event('resize')), 1)`); await click('#depot [data-bpg][data-p="2"]'); await sleep(200); r = await ev(probe('#depotWin', '#depot [data-bpg]')); ok(r.in, `倉庫 ${w}×${h}：在畫面內`, r); await shot(`depot-${w}x${h}`) } await size(1280, 720)
        const k3 = await ev(`(() => { const e = [...document.querySelectorAll('#depot .slot[data-k^="b"]')].find((x) => x.querySelector('.ico')); const u = window.__game.save.bag[+e.dataset.k.slice(1)].u; e.click(); e.click(); return [e.dataset.k, u] })()`); await sleep(400); await until(`window.__game.save.wh.some((o) => o.u === ${k3[1]})`, 15000); ok(+k3[0].slice(1) >= 96, '倉庫：第 3 頁的道具存得進去', k3)
        // 班洛、擺攤
        await ev(`(${HID}, window.__game.openGShop(), document.querySelector('[data-gtab="sell"]').click(), 1)`); await click('#gshop [data-bpg][data-p="1"]'); await ev(`([...document.querySelectorAll('#gshop [data-gs]')].filter((e) => !e.classList.contains('noenh')).slice(0, 2).forEach((e) => document.querySelector('#gshop [data-gs="' + e.dataset.gs + '"]').click()), 1)`); await click('#gshop [data-bpg][data-p="0"]')
        r = await ev(`[...document.querySelectorAll('#gshop [data-bpg]')].map((e) => e.textContent.trim())`); ok(/✔2/.test(r[1]) && r.length === 3, '班洛：第 2 頁選了 2 件，回第 1 頁仍看得到', r); for (const [w, h] of SIZES) { await size(w, h); await ev(`(window.dispatchEvent(new Event('resize')), 1)`); await sleep(200); r = await ev(probe('#gshopWin', '#gshop [data-bpg]')); ok(r.in, `班洛販售 ${w}×${h}：在畫面內`, r); await shot(`sell-${w}x${h}`) } await size(1280, 720)
        await ev(`(${HID}, document.querySelector('#btnStall').click(), 1)`); await sleep(1500); if (await ev(`!document.querySelector('#stall').classList.contains('hidden')`)) { await click('#stall [data-bpg][data-p="2"]'); r = await ev(`document.querySelector('#stall [data-sb]').dataset.sb`); ok(r === 'b96', '擺攤：第 3 頁可以選', r); for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) { await size(w, h); await ev(`(window.dispatchEvent(new Event('resize')), 1)`); await sleep(200); r = await ev(probe('#stallWin', '#stall [data-bpg]')); ok(r.in, `擺攤 ${w}×${h}：在畫面內`, r); await shot(`stall-${w}x${h}`) } await size(1280, 720) } else ok(false, '擺攤視窗沒有打開')
        // 交易：另一位玩家提出邀請
        await ev(`(${HID}, 1)`); const tk = (await (await fetch(`http://localhost:${ports.db}/auth/v1/signup`, { method: 'POST', body: '{}' })).json()).access_token, rpc = async (f, a = {}) => (await fetch(`http://localhost:${ports.db}/rest/v1/rpc/${f}`, { method: 'POST', headers: { authorization: 'Bearer ' + tk, 'x-ol-client': 'prod.400.0' }, body: J(a) })).json()
        await rpc('account_bootstrap'); await rpc('save_put', { p_data: { ep: 1, gold: 0, bag: [], eq: {}, box: [], wh: [], uid: 1, name: 'y' }, p_rev: 0 }); await sql(`update public.profiles set name = '交易對象' where name is null or id = (select id from auth.users order by email_confirmed_at desc limit 1)`).catch(() => {}); const me = (await sql(`select name from public.profiles where id = '${uid}'`))[0].name
        const a = await rpc('trade_ask', { p_name: me }); if (a.ok) {
            await ev(`(window.__game.TRADE && window.__game.TRADE.poll && window.__game.TRADE.poll(), 1)`); await until(`document.querySelector('#trAsk') && !document.querySelector('#trAsk').classList.contains('hidden')`, 60000); await click('#trAsk [data-tr="yes"]'); await until(`!!document.querySelector('#trade [data-bpg]')`, 15000)
            await click('#trade [data-bpg][data-p="1"]'); await ev(`([...document.querySelectorAll('#trade [data-tb]')].find((e) => !e.classList.contains('noenh') && e.querySelector('.ico')).click(), 1)`); await sleep(300); await click('#trade [data-bpg][data-p="2"]'); await sleep(200)
            r = await ev(`({ tabs: [...document.querySelectorAll('#trade [data-bpg]')].map((e) => e.textContent.trim()), first: document.querySelector('#trade [data-tb]').dataset.tb })`); ok(/✔1/.test(r.tabs[1]) && r.first === 'b96', '交易：第 2 頁放入一件、翻到第 3 頁', r); for (const [w, h] of [[1280, 720], [390, 844], [844, 390]]) { await size(w, h); await ev(`(window.dispatchEvent(new Event('resize')), 1)`); await sleep(400); r = await ev(probe('#tradeWin', '#trade [data-bpg]')); ok(r.in, `交易 ${w}×${h}：在畫面內`, r); await shot(`trade-${w}x${h}`) } await size(1280, 720)
            await click('#btnTradeClose'); await sleep(300); await click('#btnTradeClose'); await sleep(600) // 按兩次才取消交易
        } else ok(false, '交易邀請', a)
        await ev(`(window.__game.openStore(), 1)`); await click('#infoBody .gtab:nth-child(2)'); r = await ev(`(() => { const b = document.querySelector('.bagx .btn'); return b && [b.disabled, b.textContent, document.querySelector('.bagx .txt').textContent] })()`); ok(r && r[0] && r[1] === '已達上限' && /144/.test(r[2]), '144 格：按鈕停用、顯示已達上限', r); await shot('shop-max')
        const er = await ev(`window.__errs`); ok(!er.filter((e) => !/Failed to fetch/.test(e)).length, '沒有程式錯誤', er)
    } catch (e) { ok(false, '中斷：' + e.message); await shot('fail') } finally { S.kill() }
    await sleep(2500)
}
{ // ── 4. 真的舊版頁面（?v=382 的 src）載入 144 格的帳號
    const OLD = process.env.OLD || '33f4ff0', dir = fs.mkdtempSync(path.join(os.tmpdir(), 'olbagx-')), files = {}
    for (const f of ['game.js', 'loot.js', 'trade.js', 'quest.js', 'huntlp.js']) { files[f] = path.join(dir, f); fs.writeFileSync(files[f], execSync(`git show ${OLD}:src/${f}`, { cwd: ROOT, maxBuffer: 1 << 26 })) }
    Object.assign(ports, { db: 54645, web: 5645, cdp: 9645 }) // 換一組埠：上一段的瀏覽器不一定已經放開
    const S = await session({ files }), { ev, sv, put, enter, idle, until } = S
    try {
        const B = items(144, 144); B[70] = { u: 5000, k: 'stone', n: 44 }; B[5] = null; B[6] = null; B.fill(null, 110); const X = Array.from({ length: 55 }, (_, i) => ({ u: 6000 + i, k: G[0][0] }))
        await put({ bagx: 8, dia: 4321, gold: 50000, uid: 9000, bag: B, box: X, eq: {}, wh: items(20, 20, 7000) }); await enter(); const a = (await sv()).data, t = tot(a)
        let r = await ev(`({ cap: document.querySelector('#bagCount').textContent, bag: window.__game.save.bag.length, box: window.__game.save.box.length })`); ok(r.bag === 48 && r.box > 100, '確認是舊版頁面：只認得 48 格，其餘在暫存箱', r)
        await ev(`(() => { const g = window.__game, s = g.save; const o = s.bag[10]; s.bag[10] = s.bag[5]; s.bag[5] = o; g.persist ? g.persist() : 0; g.ACCT.dirty = true; g.ACCT.seq++; return 1 })()`)
        await ev(`(document.querySelector('#btnBag').click(), document.querySelector('#btnSort').click(), 1)`); await idle(); let s = await sv(); ok(tot(s.data) === t && s.data.bagx === 8 && s.data.bag.length === 144, '舊版頁面整理背包並存檔：道具、鑽石、容量都不變', [s.data.bagx, s.data.bag.length, s.data.box.length])
        await ev(`(window.__game.openStore(), 1)`); await ev(`(document.querySelector('#infoBody .pbuy > .btn').click(), 1)`); await sleep(2500); await idle(); s = await sv(); const pots = (d) => all(d).filter((o) => o.k === 'pot_r').reduce((x, o) => x + o.n, 0)
        ok(pots(s.data) > 0 && s.data.bagx === 8 && all(s.data).filter((o) => !/^pot/.test(o.k)).length === all(a).length && s.data.bag.length === 144, `舊版頁面買東西後：道具都在（藥水 ${pots(s.data)}）`, [all(s.data).length, all(a).length])
        await enter(); await idle(); s = await sv(); ok(s.data.bagx === 8 && all(s.data).filter((o) => !/^pot/.test(o.k)).length === all(a).length, '舊版頁面重新整理後：道具都在')
    } catch (e) { ok(false, '舊版頁面中斷：' + e.message); await S.shot('fail-old') } finally { S.kill(); fs.rmSync(dir, { recursive: true, force: true }) }
}
console.log(`\n${n - bad}／${n} 通過`); process.exit(bad ? 1 : 0)
