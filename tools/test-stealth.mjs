// GM 隱身（2026-12-30）：伺服器規則（PGlite）＋三個真正的瀏覽器（玩家、GM、舊版頁面）＋本機中繼（照正式流量外掛的規則）。只連 localhost。
//   node tools/test-stealth.mjs [--only db|ui] [--shots 資料夾] [--port 位移]
// 驗證：登入預設隱身、中繼上沒有 GM 的任何位置與在線訊息、發言看得到、伺服器確認後才顯示、切回馬上消失、重新整理後又是隱身、玩家呼叫被拒、
//       自己改用戶端或開舊版頁面照樣看不到、出征與斷線也不外漏。沒有涵蓋：真的 mosquitto、實體手機。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
import { broker } from './mqtt-local.mjs'
import { boot as pg } from './pg-mock.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, SHOTS = opt('shots', ''), ONLY = opt('only', ''), P = +opt('port', 0)
const OLD = '33f4ff0' // 隱身功能之前的用戶端（?v=382）
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '  ✓ ' : '  ✗ ') + t + (typeof x === 'string' ? '　' + x : v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 900))); if (!v) bad++ }

if (ONLY !== 'ui') {
    console.log('伺服器')
    const { db, rpc, user } = await pg()
    const q = async (s, a) => (await db.query(s, a)).rows
    await q(`insert into public.game_config (k, v) values ('seat', '{"on":{"prod":"all","beta":"off"}}') on conflict (k) do update set v = excluded.v`)
    await q(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'friend'`)
    await q(`update public.game_config set v = jsonb_set(v, '{rl}', '[0, 1000]') where k = 'chat'`)
    const dev = () => ({ sid: crypto.randomUUID(), tab: Math.random().toString(36).slice(2, 10), nid: Math.random().toString(36).slice(2, 10) })
    const pub = async () => Buffer.from(await crypto.subtle.exportKey('raw', (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])).publicKey)).toString('base64url')
    const call = async (u, d, fn, a = {}, ch = 'prod.382.0') => { const r = await rpc(u, fn, a, ch, d.sid, 'devdevde.' + d.tab + '.ldldldld'); return r.status === 200 ? r.body : { _err: r.status, ...r.body } }
    const mk = async (role, name) => { const u = await user(name + '@example.test'), d = dev(); await call(u, d, 'account_bootstrap'); await q(`update public.profiles set role = $2, name = $3 where id = $1`, [u, role, name]); await call(u, d, 'seat_claim', { p_take: true }); return [u, d] }
    const key = async (u, d, ch) => call(u, d, 'chat_key', { p_pub: await pub(), p_nid: d.nid }, ch)
    const [g, gd] = await mk('gm', 'gmone'), [p, pd] = await mk('player', 'plone'), [t, td] = await mk('tester', 'teone')
    const who = async (k, ch) => (await call(p, pd, 'chat_who', { p_kids: [k] }, ch))[0]
    let k = await key(g, gd), kp = await key(p, pd), r
    ok(k.ok && k.h === 1 && (await who(k.kid)).h === 1 && (await who(k.kid)).n === 'gmone', '登記金鑰：GM 預設隱身，聊天用的名字與公鑰照常查得到')
    ok(kp.ok && !('h' in kp) && !('h' in (await who(kp.kid))), '一般玩家的回傳內容和以前一樣（沒有 h）')
    for (const [u, d, w] of [[p, pd, '玩家'], [t, td, '測試玩家']]) for (const on of [true, false]) { r = await call(u, d, 'gm_self_show', { p_on: on, p_nid: d.nid }); ok(r._err === 403, `${w}呼叫切換（${on ? '顯示' : '隱身'}）：拒絕`, r) }
    ok((await rpc(null, 'gm_self_show', { p_on: true, p_nid: gd.nid })).status !== 200, '沒有登入：拒絕')
    ok((await call(g, gd, 'gm_self_show', { p_on: true, p_nid: 'notmine1' })).reason === 'nokey' && (await call(g, gd, 'gm_self_show', { p_on: true, p_nid: null })).reason === 'nokey', '不是自己登記中的大廳代號：不顯示')
    const last = async () => (await q(`select max(extract(epoch from last_seen)) x from public.profiles where id = '${g}'`))[0].x > 0
    await q(`insert into public.friends (env, user_id, fid) values ('prod', '${p}', '${g}'), ('prod', '${g}', '${p}')`)
    const fr = async () => (await call(p, pd, 'friend_list')).fr[0][4]
    ok(await last() && await fr() === 0, '戰友名單：隱身中的 GM 不透露最後上線時間')
    r = await call(g, gd, 'gm_self_show', { p_on: true, p_nid: gd.nid }); ok(r.ok && r.on && !('h' in (await who(k.kid))) && await fr() > 0, 'GM 主動顯示：伺服器改成可見', r)
    await call(g, gd, 'gm_self_show', { p_on: true, p_nid: gd.nid })
    ok((await q(`select action from public.audit_log where action in ('gm_show', 'gm_hide')`)).length === 1, '操作紀錄：狀態真的改變才記一筆')
    const kb = await key(g, gd, 'beta.382.0'); ok(kb.ok && kb.h === 1, '各站分開：正式站顯示時 Beta 仍是隱身', kb)
    ok((await key(g, gd)).h === 0, '同一頁換新的聊天金鑰：維持顯示')
    { const d2 = { ...gd, nid: 'reload01' }; const k2 = await key(g, d2); ok(k2.h === 1 && (await who(k2.kid)).h === 1 && (await who(k.kid)).h === 1, '重新整理（新的大廳代號）：又是隱身，舊的登記也失效') }
    k = await key(g, gd); await call(g, gd, 'gm_self_show', { p_on: true, p_nid: gd.nid }); { const k2 = await key(g, { ...gd, sid: crypto.randomUUID() }); ok(k2._err || k2.h === 1, '別的登入工作階段拿不到「顯示」', k2) }
    { const d2 = dev(); await call(g, d2, 'seat_claim', { p_take: true }); r = (await q(`select public._gm_hid('${g}', 'prod', '${gd.nid}') h`))[0].h; ok(r === true, '換一台裝置登入：之前的顯示立刻失效'); r = await call(g, gd, 'gm_self_show', { p_on: true, p_nid: gd.nid }); ok(r._err === 400 && r.message === 'moved', '被取代的裝置不能再切換', r)
        const k2 = await key(g, d2); ok(k2.h === 1, '新的登入：隱身'); await call(g, d2, 'gm_self_show', { p_on: true, p_nid: d2.nid }); r = await call(g, d2, 'gm_self_show', { p_on: false, p_nid: d2.nid }); ok(r.ok && r.on === false && (await who(k2.kid)).h === 1, '切回隱身：馬上生效')
        await call(g, d2, 'gm_self_show', { p_on: true, p_nid: d2.nid }); await q(`update public.profiles set role = 'player' where id = '${g}'`); ok(!('h' in (await who(k2.kid))) && (await call(g, d2, 'gm_self_show', { p_on: false, p_nid: d2.nid }))._err === 403, '不再是 GM：不適用隱身，也不能切換') }
    const sc = (await q(`select public._season_scope() s`))[0].s; ok(!sc.unknown.length && !sc.gone.length && !sc.both.length && sc.wipe.includes('gm_shown'), '重置範圍已登記', sc.unknown)
    ok((await q(`select has_table_privilege('authenticated', 'public.gm_shown', 'select') or has_table_privilege('authenticated', 'public.gm_shown', 'insert') or has_function_privilege('authenticated', 'public._gm_hid(uuid,text,text)', 'execute') or has_function_privilege('anon', 'public.gm_self_show(boolean,text)', 'execute') x`))[0].x === false, '資料表與內部函式不對外開放')
    await db.exec(fs.readFileSync(path.join(ROOT, 'supabase/schema.sql'), 'utf8')); ok(true, 'schema.sql 重複套用沒有錯誤')
}

if (ONLY !== 'db') {
    const DB = 54620 + P, WEB = 5620 + P, CDP = 9620 + P, MQ = 9820 + P, kills = [], tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olstealth-'))
    const old = {}; for (const f of execFileSync('git', ['diff', '--name-only', OLD, '--', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((x) => /^src\/[\w.-]+\.js$/.test(x)).map((x) => x.slice(4))) { old[f] = path.join(tmp, f); fs.writeFileSync(old[f], execFileSync('git', ['show', `${OLD}:src/${f}`], { cwd: ROOT, maxBuffer: 1 << 27 })) }
    const SQL = (q) => fetch(`http://localhost:${DB}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
    const page = async (cdp, name, cls, o = {}) => {
        const { c, until, kill } = await boot({ ports: { db: DB, web: WEB, cdp }, mq: MQ, name, cls, limit: 600000, w: 1280, h: 860, ...o }); kills.push(kill)
        const X = { c, until, name, errs: [], ev: (x) => evaluate(c, x) }
        c.on('Runtime.exceptionThrown', (e) => X.errs.push(String(e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text).slice(0, 300))); await c.send('Runtime.enable')
        X.prep = async () => { await X.ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); g.save.news = 999; document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); window.O = (n) => { const o = [...g.NET.others.values()].find((o) => o.name === n); return o ? { x: Math.round(o.x), y: Math.round(o.y), st: o.st, say: o.sayT > 0 ? o.say : '' } : null }; return 1 })()`); X.id = await X.ev('window.__game.NET.id') }
        X.wait = async (x, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await X.ev(x).catch(() => false)) return Date.now() - t; await sleep(50) } return -1 }
        X.say = (t) => X.ev(`(() => { const i = document.querySelector('#chatIn'); i.value = ${JSON.stringify(t)}; return window.__game.sendChat(i) })()`)
        X.move = async (ms = 900) => { for (const u of [0, 1]) { await X.ev(`(window.dispatchEvent(new KeyboardEvent('${u ? 'keyup' : 'keydown'}', { code: 'KeyD', key: 'd', bubbles: true })), 1)`); await sleep(u ? 300 : ms) } }
        X.reload = async (role) => { await c.send('Page.reload'); await sleep(800); await until(`window.__game && window.__game.gstate === 'menu' && window.__game.ACCT.ready && window.__game.ACCT.role === '${role}'`, 40000); await until(`(window.__game.gstate === 'town' || (window.__game.lgEnter(), false))`, 40000); await X.prep() }
        X.size = (w, h, m) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
        X.shot = async (f) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, f + '.png'), Buffer.from(r.data, 'base64')) }
        await X.prep(); return X
    }
    const B = await broker(MQ, { rules: true })
    const from = (X, t0) => B.log.filter((l) => l.t >= t0 && (l.id.includes('-' + X.id + '-') || l.topic === 'p/' + X.id)) // 這一頁連線送出的，加上中繼代發的遺囑
    const leak = (X, t0) => from(X, t0).filter((l) => /^(p\/|m$|s\/|f\/)/.test(l.topic) || (l.topic.startsWith('w/') && l.txt[0] === '@') || (l.topic.startsWith('w/') && l.txt === '?' + X.id)) // 位置、在線、觀戰畫面、回覆報到、用自己的代號問人
    const DUMP = `(() => { const g = window.__game, W = g.WHO; return { st: g.gstate, on: !!(g.NET.c && g.NET.c.online), o: [...g.NET.others.values()].map((o) => [o.id, o.name || '', o.kid, o.st]), pres: g.NET.pres.size, q: W ? W.q.size : '', busy: W && W.busy, back: W ? Math.round(W.back - performance.now()) : '', m: W ? [...W.m].map(([k, e]) => [k, e.rec ? e.rec.n + (e.rec.h ? '(隱)' : '') : null]) : '' } })()`
    const cnt = (X, k) => X.ev(`(window.__game.townHud(), +(/在線 (\\d+) 人/.exec(document.querySelector('#townNet').textContent) || [])[1]) === ${k}`)
    try {
        console.log('進村')
        const a = await page(CDP, '巡路人甲', 'knight'), g = await page(CDP + 1, '巡路人乙', 'archer', { share: 0 })
        await a.until(`!!O('巡路人乙')`, 40000); ok(true, '兩個一般玩家互相看得到（行為不變）')
        await SQL(`update public.profiles set role = 'gm' where name = '巡路人乙'`)
        let t0 = Date.now(); await g.reload('gm')
        ok(await g.wait(`!!O('巡路人甲')`, 60000) >= 0, 'GM 看得到別的玩家'); await g.move(1500); await sleep(4000)
        ok(await g.ev('window.__game.gmHid()') === true, 'GM 登入後預設隱身'); ok(!await a.ev(`O('巡路人乙')`) && await cnt(a, 1), '玩家看不到 GM，在線人數也沒有他')
        ok(!leak(g, t0).length, '中繼上沒有 GM 的位置、移動、在線訊息', leak(g, t0).map((l) => [l.topic, l.txt.slice(0, 60)]))
        console.log('    （隱身時送出：' + JSON.stringify(Object.entries(from(g, t0).reduce((s, l) => { const k = l.topic.replace(/\/.*/, '/…') + ' ' + l.txt[0]; s[k] = (s[k] || 0) + 1; return s }, {}))) + '）')

        console.log('發言')
        await g.wait(`!!window.__game.SK.kid`, 20000); await g.say('大家好我是管理員')
        ok(await a.wait(`document.querySelector('#chatLog, #chat').textContent.includes('大家好我是管理員')`, 20000) >= 0, '玩家的資訊欄看得到 GM 的發言')
        ok(await a.ev(`/GM\\s*巡路人乙/.test(document.querySelector('#chatLog, #chat').textContent)`) && !await a.ev(`O('巡路人乙')`), '名字與 GM 標記照常，村莊裡仍沒有角色與泡泡')

        console.log('權限')
        ok((await a.ev(`window.OLAccount.rpc('gm_self_show', { p_on: true, p_nid: window.__game.NET.id }).then(() => 'ok', (e) => e.status)`)) === 403, '玩家自己呼叫切換：伺服器拒絕')
        await g.ev(`(() => { const G = window.__game; Object.assign(G.GMV, { on: true, uid: G.ACCT.user.id }); return 1 })()`); await sleep(500); await g.move(600); await sleep(4000)
        ok(leak(g, t0).length > 0 && !await a.ev(`O('巡路人乙')`) && await cnt(a, 1), '用戶端自己當作已顯示、送出位置：伺服器沒有登記，別人照樣看不到'); await g.ev(`(window.__game.GMV.on = false, 1)`); await sleep(500)

        console.log('主動顯示與切回')
        await g.ev(`(() => { const b = document.createElement('div'); b.id = 'tbox'; b.style.cssText = 'position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);width:min(420px,92vw);background:#1c1710;border:2px solid #8a6a34;padding:12px;z-index:99'; window.OL_GMSELF(b); document.body.appendChild(b); return 1 })()`)
        const press = () => g.ev(`(() => { const b = document.querySelector('#tbox button'), t = b.textContent; b.click(); return t })()`), txt = () => g.ev(`document.querySelector('#tbox').innerText`)
        ok((await txt()).includes('目前：隱身中'), '切換介面：目前隱身中'); for (const [w, h, m, k] of [[1280, 720, 0, 'pc1280'], [1920, 1080, 0, 'pc1920'], [390, 844, 1, 'm390'], [844, 390, 1, 'm844']]) { await g.size(w, h, m); await sleep(700); await g.shot('hid-panel-' + k); await g.ev(`(document.querySelector('#tbox').style.display = 'none', 1)`); await sleep(200); await g.shot('hid-' + k); await g.ev(`(document.querySelector('#tbox').style.display = '', 1)`) } await g.size(1280, 720)
        const tS = Date.now(); await press(); const dt = await a.wait(`!!O('巡路人乙')`, 12000); ok(dt >= 0, '按「顯示我的角色」：玩家看得到', dt + ' ms'); ok((await txt()).includes('目前：已顯示') && await g.ev(`document.querySelector('#btnTownGM').dataset.v`) === '已顯示', '介面與按鈕標示同步'); ok(await cnt(a, 2), '在線 2 人')
        await g.move(); await sleep(500); { const p = await g.ev('({ x: Math.round(window.__game.T.p.x), y: Math.round(window.__game.T.p.y) })'), o = await a.ev(`O('巡路人乙')`); ok(o && Math.abs(o.x - p.x) <= 3 && Math.abs(o.y - p.y) <= 3, '顯示後位置同步', { p, o }) }
        await g.say('現在看得到我'); ok(await a.wait(`(O('巡路人乙') || {}).say === '現在看得到我'`, 8000) >= 0, '顯示中發言：頭上有泡泡'); await g.ev(`(document.querySelector('#tbox').style.display = 'none', 1)`); await g.shot('shown'); await g.ev(`(document.querySelector('#tbox').style.display = '', 1)`)
        await press(); const d2 = await a.wait(`!O('巡路人乙')`, 5000); ok(d2 >= 0 && d2 < 1000, '按「回到隱身」：馬上消失', d2 + ' ms'); await sleep(1200); let t1 = Date.now(); await g.move(1500); await sleep(17000)
        ok(!leak(g, t1).length && !await a.ev(`O('巡路人乙')`) && await cnt(a, 1), '切回之後（含一次心跳週期）沒有再送任何位置', leak(g, t1).map((l) => [l.topic, l.txt.slice(0, 60)]))
        await press(); ok(await a.wait(`!!O('巡路人乙')`, 12000) >= 0, '再切一次顯示：看得到')

        console.log('重新整理、出征、斷線')
        t1 = Date.now(); const id0 = g.id; await g.reload('gm'); ok(await a.wait(`!O('巡路人乙')`, 3000) >= 0 && id0 !== g.id, '重新整理：角色消失'); await g.move(); await sleep(4000)
        ok(await g.ev('window.__game.gmHid()') && !leak(g, t1).length && !await a.ev(`O('巡路人乙')`), '重新整理後又是隱身，沒有送出位置', leak(g, t1).map((l) => [l.topic, l.txt.slice(0, 60)]))
        await g.ev(`(window.__game.start(0, 0), 1)`); await g.until(`window.__game.gstate === 'play'`, 60000); await sleep(4000); ok(!(await a.ev(`window.__game.mirList().length`)), '隱身出征：千里魔鏡沒有他'); await g.ev(`(window.__game.enterTown(true), 1)`); await g.until(`window.__game.gstate === 'town'`); await sleep(2000)
        B.cut(g.id); await sleep(1500); ok(await g.wait(`window.__game.NET.c && window.__game.NET.c.online`, 20000) >= 0, '斷線後重新連上'); await sleep(3000)
        ok(!leak(g, t1).length && !await a.ev(`O('巡路人乙')`), '出征、回村、斷線重連：都沒有外漏（中繼也沒有代發暫離）', leak(g, t1).map((l) => [l.topic, l.txt.slice(0, 60)]))
        ok(await g.ev(`(() => { const A = window.__game.ACCT, r = A.role, o = A.roleOf; A.role = 'player'; A.roleOf = ''; const h = window.__game.gmHid(); A.role = r; A.roleOf = o; return h })()`), '身分還沒問到之前：當成隱身')

        console.log('私訊')
        await g.wait(`!!O('巡路人甲') && !!window.__game.SK.kid`, 30000); await g.say('/w 巡路人甲 需要幫忙嗎'); ok(await a.wait(`document.body.textContent.includes('需要幫忙嗎')`, 30000) >= 0, '隱身中的 GM 私訊玩家：收得到'); await sleep(2500)
        await a.say('/w 巡路人乙 謝謝管理員'); ok(await g.wait(`document.body.textContent.includes('謝謝管理員')`, 30000) >= 0, '玩家可以直接回覆'); ok(!await a.ev(`O('巡路人乙')`), '村莊裡仍看不到')

        console.log('舊版頁面（?v=382）')
        const c = await page(CDP + 2, '巡路人丙', 'mage', { share: 0, files: old }); ok(await c.ev(`typeof window.OL_GMSELF`) === 'undefined', '載入的是舊版用戶端')
        { const w1 = await a.wait(`!!O('巡路人丙')`, 60000), w2 = await c.wait(`!!O('巡路人甲')`, 60000); ok(w1 >= 0 && w2 >= 0, '舊版玩家與新版玩家互相看得到', w1 >= 0 && w2 >= 0 ? `${w1}／${w2} ms` : { w1, w2, a: await a.ev(DUMP), c: await c.ev(DUMP) }) }; ok(!await c.ev(`O('巡路人乙')`), '舊版玩家看不到隱身中的 GM')
        await g.ev(`(window.__game.gmvSet(true), 1)`); ok(await c.wait(`!!O('巡路人乙')`, 40000) >= 0, 'GM 顯示：舊版玩家看得到'); await g.ev(`(window.__game.gmvSet(false), 1)`); ok(await c.wait(`!O('巡路人乙')`, 4000) >= 0, 'GM 隱身：舊版玩家也馬上看不到')
        await SQL(`update public.profiles set role = 'gm' where name = '巡路人丙'`); t1 = Date.now(); await c.reload('gm'); await c.move(); await sleep(6000)
        const hs = await a.wait(`[...window.__game.WHO.m.values()].some((e) => e.rec && e.rec.i === '${c.id}' && e.rec.h === 1)`, 40000); ok(hs >= 0 && leak(c, t1).length > 0 && !await a.ev(`O('巡路人丙')`) && await cnt(a, 1), 'GM 開舊版頁面、仍在送位置：新版玩家看不到、不計人數'); await c.wait(`!!window.__game.SK.kid`, 20000); await c.say('舊版頁面的管理員'); ok(await a.wait(`document.querySelector('#chatLog, #chat').textContent.includes('舊版頁面的管理員')`, 20000) >= 0, '他的發言照常顯示')
        t1 = Date.now(); await g.ev(`(window.OLAccount.signOut(), 1)`); ok(await g.wait(`window.__game.gstate === 'menu' && !window.__game.ACCT.user`, 20000) >= 0, 'GM 登出：回到登入畫面'); await sleep(1500); ok(!leak(g, t1).length, '登出的過程沒有外漏', leak(g, t1).map((l) => [l.topic, l.txt.slice(0, 60)]))
        ok(!B.bad.length, '中繼規則 0 次違規', B.bad.slice(0, 4)); for (const X of [a, g, c]) ok(!X.errs.length, X.name + ' 沒有例外', X.errs)
    } catch (e) { ok(false, '中斷：' + (e.stack || e)) } finally { for (const k of kills) k(); B.close(); fs.rmSync(tmp, { recursive: true, force: true }) }
}
console.log(bad ? `${bad} 項失敗（共 ${n}）` : `全部通過（${n} 項）`); process.exit(bad ? 1 : 0)
