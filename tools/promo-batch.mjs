// 行銷用實機錄影批次工具（開發工具，不會被遊戲載入）。在完全隔離的本機環境裡開遊戲、演出、錄影（含遊戲音效，不含背景音樂），
// 輸出影片與行銷部的素材清單（oldland-marketing contracts/README.md 第 4 節，oldland.mkt.footage/2）。
//
//   node tools/promo-batch.mjs --requests <行銷部的 footage-requests.json> [--out <資料夾>]
//   node tools/promo-batch.mjs --class asura --class archmage --boss 王城處刑人 --dungeon castle --skill asura:<技能id>
//   選項：--out <資料夾>（預設 ../OLDLAND-footage）　--seconds <秒>（預設依需求，否則 10）　--audio sfx|all|none（預設 sfx）
//         --only <key>（只錄這一筆，可重複）　--priority P0（只錄這個優先度以上）　--eval <JS>（除錯：登入後先在頁面執行並印出結果，可重複）　--strict（有任何一筆失敗就以代碼 1 結束；預設一律 0，不阻斷發版流程）
//
// 需求清單：行銷部 `node src/cli.js footage --json <檔案>` 匯出（oldland.mkt.footage-requests/1）。key 支援：
//   class:<職業 id>　二轉職業的演習戰＋能量技（一轉職業也可以，沒有能量技時只錄戰鬥）
//   skill:<職業 id>:<技能 id>　只讓這一招出手（fx-stage 的 fxCast）
//   dungeon:<副本 id>　該副本的戰鬥與怪群
//   boss:<名稱>　找出名稱對應的副本與王，直接叫出來錄
//   system:<id>　介面類題材，各自的演出腳本（見下面 SYSTEM；沒有腳本的跳過並記錄原因）
//
// 新手階段（2026-12-15，行銷部 XD-006）：一轉職業的 class:、dungeon:、boss: 與 system:* 改用 tools/promo-scenes.js——
//   真的出征（不是演習）、新手到中期的能力（JOB 15、綠裝 +4／藍裝 +5）、用遊戲自己的 update() 加速打到那個時間點再即時錄；
//   每個題材用新的訪客帳號（訪客是一種登入方式，規則和 Google 帳號相同），城鎮與建立角色都是正式版的畫面。
//   一支影片可以由幾段錄影交叉淡入接成（例如白天＋入夜、新手引導＋死騎降臨），每段都是真的畫面，manifest 的 notes 寫明怎麼錄的。
//   二轉職業與二轉技能仍用原本的演習戰（promo-capture.js）。
// 背景音樂分軌：--stem（預設開）另外輸出 <影片>.bgm.m4a，和影片同長、對齊；manifest 的 stems.bgm 寫它的來源與授權。--no-stem 關閉。
//   招魂 BGM 授權是 blocked：錄到它的分軌一律不輸出。
//
// 隔離（不碰正式環境）：
//   - 後台用 tools/pg-mock.mjs（PGlite，記憶體資料庫＋假登入，結束就清空），遊戲用 server.mjs，都開在獨立的連接埠。
//   - src/config.js 不修改：在瀏覽器層攔截 /src/config.js，改回應成指向本機後台的設定；localhost 以外的請求一律擋掉（Google 字型除外），
//     開錄前再確認頁面的後台確實是 localhost，否則整批中止。正式的 Supabase、玩家帳號與資產完全不會被連到。
//   - 測試帳號只存在記憶體資料庫；錄影用的是二轉試玩的演習戰（不掉寶、不結算、不寫存檔）。Chrome 使用暫存設定檔，靜音執行。
// 授權：錄到的聲音來源依 tools/promo-audio-license.json 判斷；有任何一項不是 cleared，整條音軌就標 unconfirmed（license pending）。工具不會自行認定可商用。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate, record } from './cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const opts = (n) => argv.flatMap((a, i) => (a === '--' + n ? [argv[i + 1]] : []))
const flag = (n) => argv.includes('--' + n)
const PORTS = { db: +opt('db-port', 54329), web: +opt('web-port', 5279), cdp: +opt('cdp-port', 9339) }
const OUT = path.resolve(opt('out', path.join(ROOT, '..', 'OLDLAND-footage')))
const AUDIO = opt('audio', 'sfx'), STRICT = flag('strict'), STEM = !flag('no-stem')
const W = 1280, H = 720

// ── 需求 ─────────────────────────────────────────────────
function loadShots() {
    const shots = []
    const file = opt('requests')
    if (file) {
        const j = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (j.schema !== 'oldland.mkt.footage-requests/1') throw new Error('需求清單格式不符：' + j.schema)
        for (const r of j.requests || []) shots.push({ key: r.key, subject: r.subject, seconds: r.seconds, cls: r.cls || null, priority: r.priority || null, from: 'marketing' })
    }
    for (const k of ['class', 'boss', 'dungeon', 'skill', 'system']) for (const v of opts(k)) shots.push({ key: `${k}:${v}`, from: 'cli' })
    const only = opts('only'), pri = opt('priority')
    return shots.filter((s) => (!only.length || only.includes(s.key)) && (!pri || (s.priority || 'P9') <= pri))
}

// ── 授權 ─────────────────────────────────────────────────
const LIC = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'promo-audio-license.json'), 'utf8'))
const BGM_FILE = { menu: 'lonely-wandering', battle: 'start-fight', boss: 'scent-danger', soul: 'soul-bgm' }
function audioMeta(a) {
    if (!a) return { track: 'none' }
    const sources = Object.keys(a.samples).map((n) => 'sample:' + n)
    if (a.synth.oscillators + a.synth.buffers > 0) sources.push('synth')
    if (a.bgm) sources.push('bgm:' + (BGM_FILE[a.bgm] || a.bgm))
    const st = sources.map((s) => (LIC.sources[s] || {}).status || LIC.default)
    const license = !sources.length ? 'unconfirmed' : st.includes('blocked') ? 'blocked' : st.every((x) => x === 'cleared') ? 'cleared' : 'unconfirmed'
    return { track: a.track, license, licenseLabel: { cleared: 'cleared', unconfirmed: 'license pending', blocked: 'blocked' }[license], sources, counts: { ...Object.fromEntries(Object.entries(a.samples).map(([k, v]) => ['sample:' + k, v])), synth: a.synth.oscillators + a.synth.buffers } }
}

// 背景音樂分軌的授權：分軌裡出現過的每一首都要 cleared 才算 cleared；有 blocked（招魂 BGM）就不輸出這條分軌
function stemMeta(bgms) {
    const sources = [...new Set((bgms || []).map((k) => 'bgm:' + (BGM_FILE[k] || k)))]
    const st = sources.map((s) => (LIC.sources[s] || {}).status || LIC.default)
    const license = !sources.length ? 'unconfirmed' : st.includes('blocked') ? 'blocked' : st.every((x) => x === 'cleared') ? 'cleared' : 'unconfirmed'
    return { track: 'bgm', license, licenseLabel: { cleared: 'cleared', unconfirmed: 'license pending', blocked: 'blocked' }[license], sources }
}

// ── 隔離環境 ─────────────────────────────────────────────
const kids = []
function node(args, env = {}) {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let log = ''; p.stdout.on('data', (d) => { log += d }); p.stderr.on('data', (d) => { log += d }); p.log = () => log
    kids.push(p); return p
}
async function waitHttp(url, ms = 15000) { const t = Date.now() + ms; while (Date.now() < t) { try { await fetch(url); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時：' + url) }
async function portFree(port) { try { await fetch(`http://127.0.0.1:${port}/`); return false } catch (_) { return true } }

async function boot() {
    for (const [k, p] of Object.entries(PORTS)) if (!(await portFree(p))) throw new Error(`連接埠 ${p}（${k}）已被使用；用 --${k}-port 換一個`)
    node(['tools/pg-mock.mjs', String(PORTS.db)], { MOCK_EMAIL: 'promo-recorder@example.test' })
    node(['server.mjs', String(PORTS.web)])
    await waitHttp(`http://localhost:${PORTS.db}/__state`); await waitHttp(`http://localhost:${PORTS.web}/index.html`)
    await prodMirror()
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'olpromo-'))
    kids.push(await launch({ port: PORTS.cdp, profile, w: W, h: H }))
    const c = await connect(PORTS.cdp)
    const cfg = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8')
        .replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${PORTS.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    const blocked = new Set()
    c.on('Fetch.requestPaused', (e) => {
        const u = new URL(e.request.url)
        if (u.port === String(PORTS.web) && /\/src\/config\.js$/.test(u.pathname)) return c.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') }).catch(() => {})
        if (!['localhost', '127.0.0.1'].includes(u.hostname) && !/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) { blocked.add(u.host); return c.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => {}) }
        c.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {})
    })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    await c.send('Page.enable')
    await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
    return { c, blocked, profile }
}
// 本機資料庫的預設是「新功能正式站關閉」（schema.sql）；正式站已經開放的功能照各版 release-*.sql 打開，畫面才會和正式站一樣：
//   ng 命危・死騎降臨（release-1181）、tf 招魂（release-180）、bless 祝福（release-190）、awk 覺醒展示（release-1100）、raid 團本與招募（release-1140／1200）、
//   friend 戰友（release-1210）、loot_strict all（正式服設定）。只改這個記憶體資料庫，結束就消失
const SQLQ = (q) => fetch(`http://localhost:${PORTS.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
async function prodMirror() {
    await SQLQ(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k in ('ng', 'tf', 'bless', 'awk', 'friend', 'raid') and v ? 'on'`)
    await SQLQ(`update public.game_config set v = jsonb_set(v, '{rec,on,prod}', '"all"') where k = 'raid' and v ? 'rec'`)
    await SQLQ(`update public.game_config set v = '"all"' where k = 'loot_strict'`)
    const r = await SQLQ(`select k, v -> 'on' ->> 'prod' p from public.game_config where k in ('ng', 'tf', 'bless', 'awk', 'friend', 'raid', 'stall') order by k`)
    return Object.fromEntries(r.map((x) => [x.k, x.p]))
}
async function nav(c, url) { const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.navigate', { url }); await Promise.race([d, sleep(20000)]); await sleep(1500) }
async function until(c, expr, ms = 15000) { const t = Date.now() + ms; while (Date.now() < t) { if (await evaluate(c, expr).catch(() => false)) return true; await sleep(300) } return false }

async function legacyLogin(c) { // 二轉演習戰用：tester 角色（二轉試玩只給測試玩家）
    const home = `http://localhost:${PORTS.web}/`
    await nav(c, home)
    const backend = await evaluate(c, 'window.OL_CONFIG && window.OL_CONFIG.supabaseUrl')
    if (backend !== `http://localhost:${PORTS.db}`) throw new Error('隔離檢查失敗：頁面的後台是 ' + backend + '，中止')
    await evaluate(c, 'window.OLAccount.signIn()')
    await until(c, `location.search === '' && !!window.__game && !!window.__game.ACCT.user`, 20000)
    const r = await (await fetch(`http://localhost:${PORTS.db}/__role?email=promo-recorder@example.test&role=tester`)).json()
    if (!r.ok) throw new Error('設定測試角色失敗')
    await nav(c, home)
    await until(c, `['create', 'town'].includes(window.__game.gstate)`, 20000)
    if ((await evaluate(c, 'window.__game.gstate')) === 'create') {
        await evaluate(c, `(async () => { const i = document.querySelector('#crName'); i.value = '錄影員'; i.dispatchEvent(new Event('input', { bubbles: true })); const g = window.__game; if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return true })()`)
    }
    if (!(await until(c, `window.__game.gstate === 'town'`, 20000))) throw new Error('沒有進到城鎮（狀態：' + (await evaluate(c, 'window.__game.gstate')) + '）')
    // 錄影帳號是新帳號，第二、三章要先通關前一章才能進：只在這個頁面的記憶體裡標成「已通關」（帳號本身只存在本機記憶體資料庫，演習戰也不結算）
    await evaluate(c, `(() => { const g = window.__game; for (const D of g.DUNGEONS) { if (g.ACCT.firsts && g.ACCT.firsts.add) g.ACCT.firsts.add(D.id + '@0'); const r = g.save.dg[D.id] || (g.save.dg[D.id] = { m: [0, 0, 0], best: 0, clear: 0 }); r.clear = Math.max(1, r.clear | 0) } return true })()`)
    await evaluate(c, `(async () => { await import('/tools/sim-battle-page.js'); await import('/tools/fx-stage.js'); await import('/tools/promo-capture.js'); return true })()`)
    const info = await evaluate(c, `(() => { const g = window.__game; return { role: g.ACCT.role, classes: Object.keys(g.CLASSES), adv: Object.keys(g.ADV_KIT || {}), dungeons: g.DUNGEONS.map((D, i) => ({ i, id: D.id, name: D.name, king: D.king, lord: D.lord, names: (D.diffs || []).map((d) => d && d.names ? { k: d.names.king || d.names[D.king], l: d.names.lord || d.names[D.lord] } : null) })) } })()`)
    return info
}

// 新的訪客帳號（新手階段的題材）：清掉這個暫存瀏覽器的登入，重新以訪客身分開始。create＝建立角色（名字、職業）後進城
const HOME = () => `http://localhost:${PORTS.web}/`
async function guest(c, { name = null, cls = 'knight' } = {}) {
    await evaluate(c, '(() => { localStorage.clear(); sessionStorage.clear(); return 1 })()').catch(() => {})
    await nav(c, HOME())
    const backend = await evaluate(c, 'window.OL_CONFIG && window.OL_CONFIG.supabaseUrl')
    if (backend !== `http://localhost:${PORTS.db}`) throw new Error('隔離檢查失敗：頁面的後台是 ' + backend + '，中止')
    await evaluate(c, 'window.OLAccount.signInGuest()')
    if (!(await until(c, `window.__game.gstate === 'create'`, 20000))) throw new Error('新訪客沒有進到建立角色（' + (await evaluate(c, 'window.__game.gstate')) + '）')
    await evaluate(c, `(async () => { await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); return true })()`)
    if (!name) return 'create'
    await evaluate(c, `(async () => { const g = window.__game; g.crPick(${JSON.stringify(cls)}); const i = document.querySelector('#crName'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return true })()`)
    if (!(await until(c, `window.__game.gstate === 'town'`, 20000))) throw new Error('建立角色後沒有進城')
    await sleep(1500)
    return 'town'
}
// 錄戰鬥與城鎮用的帳號：新手引導已經走完、各章已通關（第二章要先通關第一章；只在這個頁面的記憶體裡標記，帳號只存在本機記憶體資料庫）
const NAMES = ['冒險者', '旅行者', '拓荒者', '探險家', '守望者', '巡林人', '流浪劍客', '見習騎士', '學徒法師', '獵手'] // 角色名全服唯一：每個帳號用不同的通用稱呼（不像真實玩家名）
let nameN = 0
async function veteran(c, cls = 'knight') {
    await guest(c, { name: NAMES[nameN++ % NAMES.length] + (nameN > NAMES.length ? String.fromCharCode(0x4e00 + nameN) : ''), cls })
    await evaluate(c, `(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); // old：不再出現第一次出征的教學提示（那是新手引導題材才要的）
         for (const D of g.DUNGEONS) { if (g.ACCT.firsts && g.ACCT.firsts.add) g.ACCT.firsts.add(D.id + '@0'); const r = g.save.dg[D.id] || (g.save.dg[D.id] = { m: [0, 0, 0], best: 0, clear: 0 }); r.clear = Math.max(1, r.clear | 0) } return true })()`)
    // 伺服器那邊也要有第一章的通關紀錄，第二章的場次才會有掉落（run_start 的 locked 檢查）；只寫進隔離後台的測試帳號
    await evaluate(c, `(async () => { const g = window.__game, u = g.ACCT.user.id; await fetch(window.OL_CONFIG.supabaseUrl + '/__sql', { method: 'POST', body: JSON.stringify({ q: "insert into public.run_firsts (user_id, dungeon, diff) values ('" + u + "', 'goblin', 0) on conflict do nothing" }) }); return true })()`)
}

// ── 演出 ─────────────────────────────────────────────────
const HIDE = `(() => { let st = document.getElementById('promoBatchCss'); if (!st) { st = document.createElement('style'); st.id = 'promoBatchCss'; document.head.appendChild(st) } st.textContent = '#qhint{display:none!important}'; return true })()`
async function back(c) { await evaluate(c, `(() => { const g = window.__game; if (g.gstate !== 'town') g.enterTown(true); return g.gstate })()`).catch(() => {}); await sleep(800) }
const ADV_DEFAULT = 'asura' // 首領／副本題材的主角（畫面的焦點是王與副本，不是職業）

function findBoss(info, name) {
    for (const D of info.dungeons) for (let f = 0; f < D.names.length; f++) {
        const n = D.names[f]; if (!n) continue
        if (n.k === name) return { dg: D.i, df: f, tier: 1, dungeon: D.name }
        if (n.l === name) return { dg: D.i, df: f, tier: 2, dungeon: D.name }
    }
    // 需求單的名稱可能省略稱號（「哥布林霸王」＝普通難度的「終焉・哥布林霸王」）：找名稱結尾相同的，最低難度優先
    for (const D of info.dungeons) for (let f = 0; f < D.names.length; f++) {
        const n = D.names[f]; if (!n) continue
        if (n.l && n.l.endsWith(name)) return { dg: D.i, df: f, tier: 2, dungeon: D.name, full: n.l }
        if (n.k && n.k.endsWith(name)) return { dg: D.i, df: f, tier: 1, dungeon: D.name, full: n.k }
    }
    return null
}
async function stage(c, info, shot) {
    const [kind, ...rest] = shot.key.split(':'), id = rest.join(':')
    const meta = { cls: null, skills: [], dungeon: null, boss: null }
    const battle = async (cls, o) => {
        const st = await evaluate(c, `promoBattle(${JSON.stringify(cls)}, ${JSON.stringify(o)})`)
        if (st !== 'play') throw new Error('演習戰沒有開始（' + st + '）')
        await evaluate(c, HIDE)
        meta.cls = cls
        if (o.dg != null) { const id = await evaluate(c, 'window.__game.Gx.dgi'); if (id !== o.dg) throw new Error(`進錯副本（要 ${o.dg}，實際 ${id}）`) }
        Object.assign(meta, await evaluate(c, `(() => { const g = window.__game, G = g.Gx, D = G.dg; return { dungeon: D && (D.name || D.id) || null, skills: Object.keys(G.weapons || {}) } })()`))
    }
    if (kind === 'class') {
        if (!info.classes.includes(id)) throw new Error('沒有這個職業：' + id)
        await battle(id, { dg: 0, zoom: 1.3 })
        await evaluate(c, `promoCrowd({ n: 26 })`)
        const ult = info.adv.includes(id)
        if (ult) meta.skills.push('能量技')
        return { meta, js: ult ? 'promoUlt(0.4)' : null, caption: `實機畫面・${await evaluate(c, `window.__game.CLASSES[${JSON.stringify(id)}].name`)}` }
    }
    if (kind === 'skill') {
        const [cls, sk] = id.split(':')
        if (!info.classes.includes(cls)) throw new Error('沒有這個職業：' + cls)
        await battle(cls, { dg: 0, zoom: 1.3 })
        const has = await evaluate(c, `${JSON.stringify(sk)} in window.__game.Gx.weapons`)
        if (!has) throw new Error(`${cls} 的演習戰裡沒有技能 ${sk}（可用：${meta.skills.join(',')}）`)
        await evaluate(c, `promoCrowd({ n: 26 })`)
        meta.skills = [sk]
        return { meta, js: `(() => { const t = setInterval(() => fxCast(${JSON.stringify(sk)}), 700); setTimeout(() => clearInterval(t), 12000); fxCast(${JSON.stringify(sk)}); return 1 })()`, caption: `實機畫面・${await evaluate(c, `window.__game.CLASSES[${JSON.stringify(cls)}].name`)} 技能` }
    }
    if (kind === 'dungeon') {
        const D = info.dungeons.find((d) => d.id === id || d.name === id); if (!D) throw new Error('沒有這個副本：' + id)
        await battle(ADV_DEFAULT, { dg: D.i, zoom: 1.2 })
        await evaluate(c, `promoCrowd({ n: 30 })`)
        meta.dungeon = D.name
        return { meta, js: 'promoUlt(2.5)', caption: `實機畫面・${D.name}` }
    }
    if (kind === 'boss') {
        const B = findBoss(info, id); if (!B) throw new Error('找不到這個首領：' + id)
        await battle(ADV_DEFAULT, { dg: B.dg, df: B.df, zoom: 1.15 })
        await evaluate(c, `(() => { const g = window.__game; g.Gx.enemies.length = 0; g.spawnBoss(${B.tier}); const b = g.Gx.boss, p = g.Gx.p; if (b) { b.x = p.x + 230; b.y = p.y - 20 } return b && b.name })()`)
        await evaluate(c, `promoCrowd({ n: 12, elite: false, keep: true })`)
        meta.dungeon = B.dungeon; meta.boss = id
        return { meta, js: 'promoUlt(3.5, [])', caption: `實機畫面・${id}` }
    }
    throw new Error(kind === 'system' ? '介面類題材需要各自的演出腳本，目前不支援' : '不支援的需求類型：' + kind)
}

// ── 新手階段的演出（tools/promo-scenes.js）──────────────────────
// 一轉職業與 XD-006 指定的技能（出征配置的技能組）；ult：能量技（鬥氣／魔力／專注／劍意集滿時自然施放）
const BASIC = {
    knight: { pool: ['flame', 'giant', 'guard'], dash: false },
    mage: { pool: ['chain', 'meteor', 'ice'], dash: true },
    archer: { pool: ['multi', 'rain', 'bomb'], dash: true },
    swordsman: { pool: ['iai', 'parry', 'wave'], dash: true }
}
// 中期玩家身上的治癒藥水（新手禮包與商店的量級；只影響畫面下方的藥水列與自動喝水）
const POTS = { pot_r: 320, pot_o: 85, pot_w: 24 }
// 能力：新手到中期（JOB 15）。第一章用綠裝 +4、第二章用藍裝 +5（tools/sim-battle-page.js 的 GEAR，用實際裝備算出的套裝能力）
const dashOpt = (B) => (B.dash ? ', dashMs: 2600' : '')
const STAGE = { goblin: { job: 15, gear: 'green4' }, crypt: { job: 15, gear: 'blue5' } }
const J = JSON.stringify
const ev = (c, js) => evaluate(c, js)
// 一場錄影的片段：每段各自錄成暫存檔，最後交叉淡入接成一支
function partsCtx(c, tmp) {
    const parts = []
    return {
        parts,
        async rec(secs, js, { trim = null, stem = STEM } = {}) {
            const f = path.join(tmp, `p${parts.length}.mp4`)
            const r = await record(c, f, secs, { js, audio: AUDIO, stem })
            const log = await ev(c, 'window.PS_AUTO ? window.PS_AUTO.log : []').catch(() => [])
            const part = { file: f, seconds: r.seconds, audio: r.audio, log, trim }
            parts.push(part); return part
        }
    }
}
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', f]).toString())
// 片段裁切＋交叉淡入（影片 xfade、音軌 acrossfade；背景音樂分軌照同樣的時間接）
function joinParts(parts, out, fade = 0.35) {
    const tmp = path.dirname(parts[0].file), seg = []
    parts.forEach((p, i) => {
        const info = probe(p.file), dur = +info.format.duration, hasA = (info.streams || []).some((s) => s.codec_type === 'audio')
        const [ss, tt] = p.trim || [0, dur]
        const f = path.join(tmp, `s${i}.mp4`)
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(ss), '-t', String(tt), '-i', p.file, ...(hasA ? [] : ['-f', 'lavfi', '-t', String(tt), '-i', 'anullsrc=r=48000:cl=stereo']), '-map', '0:v', '-map', hasA ? '0:a' : '1:a', '-vf', 'fps=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'fast', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-shortest', f])
        const st = p.audio && p.audio.stem ? path.join(tmp, p.audio.stem.file) : null, sf = st && fs.existsSync(st) ? path.join(tmp, `b${i}.m4a`) : null
        if (sf) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(ss), '-t', String(tt), '-i', st, '-c:a', 'aac', '-ar', '48000', '-ac', '2', sf])
        seg.push({ f, d: +probe(f).format.duration, sf })
    })
    const venc = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-preset', 'slow', '-movflags', '+faststart']
    if (seg.length === 1) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', seg[0].f, ...venc, '-c:a', 'aac', '-b:a', '160k', out])
    else {
        let fv = '', fa = '', off = 0, lv = '[0:v]', la = '[0:a]'
        for (let i = 1; i < seg.length; i++) {
            off += seg[i - 1].d - fade
            const ov = i === seg.length - 1 ? '[v]' : `[v${i}]`, oa = i === seg.length - 1 ? '[a]' : `[a${i}]`
            fv += `${lv}[${i}:v]xfade=transition=fade:duration=${fade}:offset=${off.toFixed(3)}${ov};`; lv = ov
            fa += `${la}[${i}:a]acrossfade=d=${fade}${oa};`; la = oa
        }
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...seg.flatMap((s) => ['-i', s.f]), '-filter_complex', (fv + fa).replace(/;$/, ''), '-map', '[v]', '-map', '[a]', ...venc, '-c:a', 'aac', '-b:a', '160k', out])
    }
    // 背景音樂分軌：每一段都有分軌才輸出（少一段就對不齊）
    let stem = null
    if (seg.every((s) => s.sf)) {
        stem = out.replace(/\.mp4$/i, '') + '.bgm.m4a'
        if (seg.length === 1) fs.copyFileSync(seg[0].sf, stem)
        else { let fa = '', la = '[0:a]'; for (let i = 1; i < seg.length; i++) { const oa = i === seg.length - 1 ? '[a]' : `[a${i}]`; fa += `${la}[${i}:a]acrossfade=d=${fade}${oa};`; la = oa } execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...seg.flatMap((s) => ['-i', s.sf]), '-filter_complex', fa.replace(/;$/, ''), '-map', '[a]', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', stem]) }
    }
    // 音軌資訊合併（裁掉的部分也算進來，只會多列、不會漏列來源）
    const A = parts.map((p) => p.audio).filter(Boolean)
    const audio = A.length ? { track: A[0].track, samples: {}, synth: { oscillators: 0, buffers: 0 }, bgm: A.find((a) => a.bgm) ? A.find((a) => a.bgm).bgm : null, bgms: [...new Set(A.flatMap((a) => (a.stem ? a.stem.bgms : a.bgms) || []))] } : null
    for (const a of A) { for (const [k, v] of Object.entries(a.samples)) audio.samples[k] = (audio.samples[k] || 0) + v; audio.synth.oscillators += a.synth.oscillators; audio.synth.buffers += a.synth.buffers }
    return { out, seconds: +probe(out).format.duration, audio, stem }
}
// 版本把關：只錄正式版公開內容中的一轉（不能出現二轉職業、二轉技能、王城）
async function assertBasic(c) {
    const r = await ev(c, `(() => { const g = window.__game, G = g.Gx; return { cls: G && G.cls, base: !!(G && G.C && G.C.base), dg: G && G.dg && G.dg.id, adv: G ? Object.keys(G.weapons || {}).filter((k) => g.WEAPONS[k] && (g.WEAPONS[k].cls || g.WEAPONS[k].job === 2)) : [] } })()`)
    if (r.base || !BASIC[r.cls]) throw new Error('出現二轉職業：' + r.cls)
    if (r.dg === 'castle') throw new Error('出現王城內容')
    return r
}
const runInfo = (c) => ev(c, `(() => { const g = window.__game, G = g.Gx, I = g.CINFO[G.cls]; return { cls: G.cls, clsName: g.CLASSES[G.cls].name, dungeon: G.dg.name, diff: G.df && G.df.name, skills: Object.keys(G.weapons).map((k) => g.WEAPONS[k].name).concat(I && I.ult ? [I.ult.name] : []).concat(g.CLASSES[G.cls].dash ? [g.CLASSES[G.cls].dash] : []), t: Math.round(G.t), lvl: G.p.lvl } })()`)
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`

// 首領：在錄到的事件裡挑一段（有衝鋒撞暈最好，其次招式種類最多）
function bestWindow(log, total, len) {
    const ev = log.filter(([, k]) => /^boss:/.test(k)), cand = []
    for (let s = 0; s + len <= total + 0.01; s += 0.5) {
        const w = ev.filter(([t]) => t >= s + 0.3 && t <= s + len - 0.8), kinds = new Set(w.map(([, k]) => k))
        cand.push({ s, score: (kinds.has('boss:stun') ? 10 : 0) + (kinds.has('boss:charge') ? 3 : 0) + (kinds.has('boss:leap') ? 3 : 0) + kinds.size })
    }
    cand.sort((a, b) => b.score - a.score || a.s - b.s)
    return cand.length ? cand[0] : { s: 0, score: 0 }
}

async function scene(c, info, shot, P) {
    const [kind, ...rest] = shot.key.split(':'), id = rest.join(':')
    const secs = Math.min(15, Math.max(8, +opt('seconds', shot.seconds || 10)))
    const notes = []
    // ── 一轉職業 ──
    if (kind === 'class' && BASIC[id]) {
        await veteran(c, id)
        const B = BASIC[id], S = STAGE.goblin, T = 200
        await ev(c, `psRun(${J(id)}, { dg: 0, df: 0, job: ${S.job}, gear: ${J(S.gear)}, pool: ${J(B.pool)}, pots: ${J(POTS)} })`)
        const f = await ev(c, `psFast(${T})`)
        await ev(c, 'psClean()'); await assertBasic(c); await ev(c, 'psGauge(0.9)')
        const ri = await runInfo(c)
        await P.rec(secs, `psAuto({ dashMs: ${B.dash ? 2600 : 0} })`)
        await ev(c, 'psQuit()')
        notes.push(`真實出征〈${ri.dungeon}〉${ri.diff}；JOB 15、${S.gear === 'green4' ? '綠裝 +4' : '藍裝 +5'}；用遊戲自己的戰鬥加速打到 ${mmss(T)}（戰場等級 ${f.lvl}）後即時錄影，自動操作（同 AI 測試機器人的走位）`, '必殺技從快集滿的地方開始（集氣規則不變），錄影中自然施放')
        return { meta: { cls: id, skills: ri.skills, dungeon: ri.dungeon, boss: null }, caption: `實機畫面・${ri.clsName}（一轉）`, notes }
    }
    // ── 副本（一轉）：開場到第一次升級＋戰地寶箱 ──
    if (kind === 'dungeon') {
        const D = info.dungeons.find((d) => d.id === id || d.name === id); if (!D) throw new Error('沒有這個副本：' + id)
        if (D.id === 'castle') return null // 王城：交給原本的演習戰（不是新手內容）
        const cls = shot.cls || (D.id === 'goblin' ? 'archer' : 'swordsman'), B = BASIC[cls], S = STAGE[D.id] || STAGE.goblin
        await veteran(c, cls)
        // 第一章「從開場」：剛起步的樣子——JOB 1（帳號實際的技能樹）、一身白裝；第二章：中期（JOB 15、藍裝 +5）
        const S1 = D.id === 'goblin' ? { job: 0, gear: 'white', pool: null } : { ...S, pool: B.pool }
        await ev(c, `psRun(${J(cls)}, { dg: ${D.i}, df: 0, job: ${S1.job}, gear: ${J(S1.gear)}, pool: ${J(S1.pool)}, pots: ${J(POTS)} })`)
        await ev(c, 'psClean()'); await assertBasic(c)
        if (D.id === 'goblin') {
            const a = 4.5, b = 4.5, d = dashOpt(B)
            await P.rec(a, `psAuto({ cardMs: 1500${d} })`) // 開場：「守住奧蘭德」
            await ev(c, 'psStop()')
            const f1 = await ev(c, `psFast(60, { stop: (G) => G.p.lvl >= 2 && G.p.xp >= window.__game.xpNeed(G.p.lvl) * 0.75 })`)
            await P.rec(b, `psAuto({ cardMs: 1600${d} })`) // 升級卡三選一
            await ev(c, 'psStop()')
            const f2 = await ev(c, `psFast(200, { skill: 'avg', stop: (G) => G.items.some((it) => it.type === 'chest') })`)
            await P.rec(secs - a - b + 0.7, `psAuto({ chestMs: 1700, skill: 'poor', goChest: true${d} })`) // 戰地寶箱三選一＋受傷時自動喝水
            const log = P.parts.flatMap((p) => p.log.map(([, k]) => k))
            notes.push(`真實出征〈哥布林之夜〉普通；剛起步的角色（JOB 1、白裝）。三段：開場、第一次升級前（加速到 ${mmss(f1.t)}，升級卡停 1.6 秒再選）、精英掉出戰地寶箱（加速到 ${mmss(f2.t)}，寶箱停 1.7 秒再選）`, `錄到：${['levelup', 'chest', 'pot'].filter((k) => log.includes(k)).map((k) => ({ levelup: '升級卡', chest: '戰地寶箱', pot: '自動喝水' })[k]).join('、') || '（沒有錄到升級卡或寶箱）'}`)
        } else {
            const f = await ev(c, `psFast(${210})`)
            await P.rec(secs, `psAuto({ dashMs: ${B.dash ? 2600 : 0} })`)
            notes.push(`真實出征〈${D.name}〉普通；JOB 15、藍裝 +5；用遊戲自己的戰鬥加速打到 ${mmss(f.t)}（戰場等級 ${f.lvl}）後即時錄影`)
        }
        const ri = await runInfo(c)
        await ev(c, 'psQuit()')
        return { meta: { cls, skills: ri.skills, dungeon: D.name, boss: null }, caption: `實機畫面・${D.name}`, notes }
    }
    // ── 終局王（一轉）──
    if (kind === 'boss') {
        const B0 = findBoss(info, id); if (!B0) throw new Error('找不到這個首領：' + id)
        const D = info.dungeons[B0.dg]; if (D.id === 'castle') return null
        const cls = shot.cls || 'knight', B = BASIC[cls], S = STAGE[D.id] || STAGE.goblin
        await veteran(c, cls)
        await ev(c, `psRun(${J(cls)}, { dg: ${B0.dg}, df: ${B0.df}, job: ${S.job}, gear: ${J(S.gear)}, pool: ${J(B.pool)}, pots: ${J(POTS)} })`)
        const tier = B0.tier
        const f = await ev(c, `psFast(900, { stop: (G) => G.boss && G.boss.tier === ${tier} && G.boss.hp > 0 })`)
        if (!f || !(await ev(c, `!!(window.__game.Gx.boss && window.__game.Gx.boss.tier === ${tier})`))) throw new Error('首領沒有出現（' + JSON.stringify(f) + '）')
        await ev(c, 'psClean()'); await assertBasic(c)
        const RAW = 24, raw = await P.rec(RAW, `psAuto({ mech: 'A' })`)
        await ev(c, 'psStop()')
        const segA = tier === 2 ? 4.2 : Math.min(7, secs - 3), w = bestWindow(raw.log, raw.seconds, segA); raw.trim = [w.s, segA]
        const kinds = [...new Set(raw.log.filter(([t, k]) => /^boss:/.test(k) && t >= w.s && t <= w.s + segA).map(([, k]) => k.slice(5)))]
        // 後段：繼續打到首領快倒下，錄倒下與討伐寶箱
        const g2 = await ev(c, `psFast(1500, { stop: (G) => !G.boss || G.boss.hp < G.boss.maxHp * 0.06 })`)
        await ev(c, 'psDrain()') // 加速跑時排隊的掉落先擲完，終局王倒下時討伐寶箱的盤面才會馬上到
        const kp = await P.rec(tier === 2 ? 12 : secs - segA + 0.35, `psAuto({ mech: 'A', goChest: true, wheelMs: 900 })`)
        if (tier === 2) { // 終局王：倒下、走去開討伐寶箱、小瑪莉轉完停在獎勵上。整支控制在 12 秒內（契約 8–12 秒）
            const L = Math.min(7.8, 12 - segA), sp = kp.log.find(([, k]) => k === 'spin'), e = sp ? Math.min(kp.seconds, sp[0] + 4.8) : kp.seconds
            kp.trim = [Math.max(0, e - L), L]
        }
        const end = await ev(c, `(() => { const G = window.__game.Gx; return { won: !!G.won || G.endT > 0, wheel: window.__game.gstate, spun: (window.PS_AUTO.log || []).some(([, k]) => k === 'spin'), board: !!(G.run && G.run.board) } })()`)
        await ev(c, 'psQuit()')
        notes.push(`真實出征〈${D.name}〉${['普通', '困難', '地獄'][B0.df]}；JOB 15、${S.gear === 'green4' ? '綠裝 +4' : '藍裝 +5'}。用遊戲自己的戰鬥加速到首領登場（${mmss(f.t)}，戰場等級 ${f.lvl}），前段即時錄首領招式（${kinds.join('、') || '一般攻擊'}），後段加速到首領剩 6% 生命再即時錄倒下${end.won ? (end.spun ? '與討伐寶箱（小瑪莉）抽取' : '與討伐寶箱') : ''}`)
        const ri = await runInfo(c).catch(() => ({ skills: [] }))
        return { meta: { cls, skills: ri.skills || [], dungeon: D.name, boss: id }, caption: `實機畫面・${id}`, notes }
    }
    if (kind === 'system' && SKIP_WHY[id]) throw new Error('目前不支援：' + SKIP_WHY[id])
    if (kind === 'system') return SYSTEM[id] ? SYSTEM[id](c, info, shot, P, secs, notes) : (() => { throw new Error('介面類題材 ' + id + ' 還沒有演出腳本，目前不支援') })()
    return null // 交給原本的演出（二轉職業、技能）
}

// 隔離環境錄不了的題材（寫明原因，批次報告列為「跳過」）
const SKIP_WHY = {
    raid: '團隊討伐的戰鬥同步走公開的 MQTT 中繼（src/net.js 的 broker），隔離錄影環境封鎖所有非 localhost 連線，而且需要 2～4 個同時在線的帳號；要錄得先在本機架 MQTT 中繼並讓錄影環境指向它',
    'castle-legion': '王城（第三章）不屬於新手階段素材（XD-006 要求一轉、新手到中期）；要錄請另外提出王城階段的需求',
}
// ── 介面類題材 ──
const SYSTEM = {
    // 建立角色：新訪客的建立角色畫面，四個職業依序在訓練場示範（遊戲自己的示範輪播：初學 Lv.1）
    async 'char-select'(c, info, shot, P, secs, notes) {
        await guest(c)
        await ev(c, 'psClean()')
        const each = secs / 4, plan = [['knight', 'flame'], ['mage', 'dash'], ['archer', 'rain'], ['swordsman', 'iai']]
        await ev(c, `(() => { const g = window.__game; g.crPick('swordsman'); return 1 })()`); await sleep(600)
        await P.rec(secs, `(async () => { const g = window.__game, plan = ${J(plan)}; for (const [k, s] of plan) { g.crPick(k); const i = g.CR.slots.findIndex((x) => s === 'dash' ? x.dash : x.k === s); if (i > 0) g.crPlay(i); await new Promise((r) => setTimeout(r, ${Math.round(each * 1000)})) } return 1 })()`)
        notes.push('新訪客帳號第一次進入的建立角色畫面（正式版畫面，名字欄空白）；依序切換騎士、法師、弓手、武士，每個職業示範一招（烈火斬、閃現、箭雨、居合斬，皆為初學 Lv.1 示範）')
        return { meta: { cls: null, skills: ['烈火斬', '閃現', '箭雨', '居合斬'], dungeon: null, boss: null }, caption: '實機畫面・建立角色', notes }
    },
    // 中央村：白天一段、入夜一段（天色固定在該時段；正式版是 20 分鐘一輪的日夜循環）
    async town(c, info, shot, P, secs, notes) {
        await veteran(c, 'knight')
        await ev(c, 'psClean()')
        const half = secs / 2 + 0.2
        await ev(c, '(psTod(300), psPlace(720, 800))'); await sleep(1200)
        await P.rec(half, `(async () => { const t = await psWalk([[960, 800], [1180, 790], [1420, 760]]); return t })()`)
        await ev(c, '(psTod(860), psPlace(820, 760))'); await sleep(1200)
        await P.rec(half, `(async () => { const t = await psWalk([[640, 860], [470, 940], [330, 990]]); return t })()`)
        notes.push('隔離環境的新帳號（畫面上沒有其他玩家），聊天視窗隱藏。白天走過噴水池、勇者榜與巴洛克往風車；入夜走到招魂祭壇與招魂師莫迪恩。天色是把日夜循環固定在白天（300 秒）與夜晚（860 秒）各錄一段，正式版是 20 分鐘一輪')
        return { meta: { cls: 'knight', skills: [], dungeon: null, boss: null }, caption: '實機畫面・奧蘭德中央村', notes }
    },
    // 新手引導：新帳號第一次進城 → 走到巴洛克、對話；第一次普通討伐快倒下時死騎降臨
    async tutorial(c, info, shot, P, secs, notes) {
        await guest(c, { name: '新手冒險者', cls: 'knight' })
        await ev(c, 'psClean({ quest: true, hint: true })')
        const a = Math.min(7.5, secs / 2 + 0.5)
        await P.rec(a, `(async () => { const g = window.__game, n = g.NPCS.find((x) => x.id === 'hunt'); await new Promise((r) => setTimeout(r, 900)); await psWalk([[n.x - 40, n.y + 30]]); await new Promise((r) => setTimeout(r, 300)); for (let i = 0; i < 3; i++) { psKey('e'); await new Promise((r) => setTimeout(r, 1300)) } return 1 })()`)
        // 走完對話（不錄），出征第一場普通討伐
        await ev(c, `(async () => { for (let i = 0; i < 8 && window.__game.gstate === 'town'; i++) { psKey('e'); await new Promise((r) => setTimeout(r, 500)) } return 1 })()`)
        await ev(c, `(async () => { const g = window.__game; g.start(0, 0); for (let i = 0; i < 100 && g.gstate !== 'play'; i++) await new Promise((r) => setTimeout(r, 200)); return g.gstate })()`)
        if (!(await until(c, `!!(window.__game.Gx.run && window.__game.Gx.run.ng)`, 8000))) throw new Error('第一場普通討伐沒有拿到死騎降臨的資格（ng_roll）')
        await ev(c, 'psClean({ quest: true, hint: true })'); await assertBasic(c)
        const f = await ev(c, `psFast(40, { skill: 'avg' })`)
        // 被身邊的怪打中致命的一擊（傷害用那隻怪自己的攻擊力；先把生命放到那一擊會倒下的程度）→ 遊戲自己的死騎降臨演出
        await P.rec(secs - a + 0.35, `(async () => { psAuto({ skill: 'avg' }); await new Promise((r) => setTimeout(r, 1100)); const g = window.__game, G = g.Gx, p = G.p; let e = null, d = 1e9; for (const o of G.enemies) { const k = Math.hypot(o.x - p.x, o.y - p.y); if (o.hp > 0 && k < d) { d = k; e = o } } const dmg = Math.max(4, Math.round((e && e.dmg) || 8)); for (let i = 0; i < 60 && (p.inv > 0 || p.dashT > 0 || p.god > 0 || G.ovT > 0 || p.bub > 0); i++) await new Promise((r) => setTimeout(r, 50)); p.hp = 1; g.hurtPlayer(dmg); return dmg })()`)
        await ev(c, 'psQuit()')
        notes.push('新訪客帳號（訪客與 Google 帳號規則相同）：建立角色後第一次進城的新手引導（移動提示、任務追蹤、和巴洛克對話）', `第一場普通討伐（伺服器 ng_roll 給的死騎降臨資格）加速到 ${mmss(f.t)} 後即時錄影：生命先降到 1（剛被圍攻、喝水來不及的狀況），等閃避無敵、能量技與保護罩結束後，再受到身邊那隻怪攻擊力的一擊，之後是遊戲自己的「命危・死騎降臨」演出`)
        return { meta: { cls: 'knight', skills: [], dungeon: '哥布林之夜', boss: null }, caption: '實機畫面・新手引導與命危・死騎降臨', notes }
    },
    // 掉落光柱：外觀示範。正式掉落表裡藍、紫非常稀有（普通難度：精英不掉藍、一般王藍 0.5%、終局王藍 1%、沒有紫；地獄終局王紫 0.6%），
    //   照實際機率錄不到，所以用遊戲內建的「掉落光束預覽」（Beta 測試玩家用的假光束：和真的掉落同一套繪製，不是道具、不經過伺服器）在真的戰鬥中排出白→紅。
    //   金色（金裝封鎖中、未公開）不放。manifest 標 staged，行銷部不能拿它暗示掉落機率
    async loot(c, info, shot, P, secs, notes) {
        const cls = 'knight', B = BASIC[cls]
        await veteran(c, cls)
        await ev(c, `psRun(${J(cls)}, { dg: 0, df: 0, job: ${STAGE.goblin.job}, gear: ${J(STAGE.goblin.gear)}, pool: ${J(B.pool)}, pots: ${J(POTS)} })`)
        await ev(c, 'psClean()'); await assertBasic(c)
        const f = await ev(c, `psFast(14, { skill: 'good' })`)
        await P.rec(secs, `(async () => { psAuto({ hold: () => true }); await new Promise((r) => setTimeout(r, 700)); const G = window.__game.Gx; for (let q = 0; q <= 4; q++) G.items.push({ type: 'fxbeam', q, x: G.p.x + (q - 2) * 92, y: G.p.y + 105 - Math.abs(q - 2) * 18, t: -q * 0.45 }); return 1 })()`)
        await ev(c, 'psQuit()')
        notes.push(`光柱外觀示範（不是實際掉落）：真實出征〈哥布林之夜〉普通（騎士，JOB 15、綠裝 +4）加速到 ${mmss(f.t)} 後即時錄影，用遊戲內建的「掉落光束預覽」在角色前方依序排出白、綠、藍、紫、紅五種品質的光柱（和真的掉落是同一套繪製；預覽光柱不是道具、不會被撿走）`,
            '實際掉落機率很低：普通難度的精英不掉藍裝、一般王藍 0.5%、終局王藍 1%、沒有紫；地獄終局王紫 0.6%、紅 0.1%（src/loot.js 的 pe／pk／pl）。照實際機率錄不到藍紫，所以這支是外觀示範；文案不能暗示掉落機率或「很容易掉紫裝」',
            '金色光柱（金裝封鎖中、未公開）沒有放；預覽光柱沒有稀有掉落的音效')
        return { meta: { cls, skills: [], dungeon: '哥布林之夜', boss: null }, caption: '實機畫面・裝備光柱外觀（示範，非實際掉落）', notes, staged: '光柱是遊戲內建的掉落光束預覽，不是實際掉落；不可暗示掉落機率' }
    },
    // 鐵匠葛倫：中期騎士帶著幾把 +6 的藍色武器來強化（成功的金光、失敗碎裂的暗紅火星），最後看 +10 覺醒武器
    async enhance(c, info, shot, P, secs, notes) {
        await veteran(c, 'knight')
        await ev(c, `psSave((d) => { d.gold = Math.max(d.gold | 0, 400000); for (let i = 0; i < 5; i++) psBagPut(d, 'g_sword2', { e: 6 }); for (let i = 0; i < 3; i++) psBagPut(d, 'stone', { n: 99 }); d.eq = d.eq || {}; d.uid = (d.uid | 0) + 1; d.eq.weapon = { u: d.uid, k: 'g_sword3', e: 10 } })`)
        await ev(c, `(() => { psPlace(1600, 360); psClean(); window.__game.openForge(); return window.__game.gstate })()`)
        await sleep(1500)
        const RAW = 22, raw = await P.rec(RAW, `psForge({ k: 'g_sword2', every: 1300, maxE: 9 })`)
        const lg = await ev(c, 'psForgeStop()')
        raw.log = lg
        const segA = secs - 3, ev2 = lg.filter(([, k]) => /^enh:/.test(k)), ok = ev2.find(([, k]) => k === 'enh:ok'), bad = ev2.find(([, k]) => k === 'enh:bad')
        let s0 = Math.max(0, (ev2[0] ? ev2[0][0] : 2) - 2.2)
        if (ok && bad) { const a = Math.min(ok[0], bad[0]), b = Math.max(ok[0], bad[0]); s0 = b - a <= segA - 3 ? Math.max(0, a - 2.2) : Math.max(0, b - segA + 1.2) }
        raw.trim = [Math.min(s0, Math.max(0, raw.seconds - segA)), segA]
        await sleep(2600)
        await ev(c, `(() => { psClick('#forge [data-f="eweapon"]'); return 1 })()`)
        await sleep(400)
        await P.rec(3.6, `(async () => { await new Promise((r) => setTimeout(r, 1500)); psClick('#forge [data-awp="1"]'); return 1 })()`)
        await ev(c, '(window.__game.FG.busy || document.querySelector("#btnForgeClose").click(), 1)')
        const nOk = lg.filter(([, k]) => k === 'enh:ok').length, nBad = lg.filter(([, k]) => k === 'enh:bad').length
        notes.push(`鐵匠葛倫的強化視窗（正式版畫面）：騎士帶 5 把 +6 的血牙戰刃（藍）連續強化，每一次都是本機隔離後台照正式機率擲出的結果（這次錄影 ${nOk} 次成功、${nBad} 次失敗碎裂），挑同時有成功與失敗的一段`, '最後一段選取身上 +10 的狂戰士裂顱斧（紫），看覺醒的光芒與覺醒說明', '裝備、強化石與金幣是在隔離後台直接放進測試帳號（相當於這個階段的玩家打到的東西），強化本身走遊戲正式的伺服器流程')
        if (!(ok && bad)) notes.push(ok ? '這次錄影沒有擲出失敗' : '這次錄影沒有擲出成功')
        return { meta: { cls: 'knight', skills: [], dungeon: null, boss: null }, caption: '實機畫面・鐵匠葛倫的強化', notes }
    },
    // JOB 技能樹（一轉騎士 JOB 12）：點選節點、學習，再到出征配置把新學的技能帶上
    async skilltree(c, info, shot, P, secs, notes) {
        await veteran(c, 'knight')
        await ev(c, `psSave((d) => { d.job = d.job || {}; d.job.knight = { lv: 12, xp: 0, n: {}, load: null } })`)
        await ev(c, `(() => { psClean(); const g = window.__game; g.openJob({ tab: 'knight' }); return 1 })()`)
        await sleep(1200)
        const plan = await ev(c, `(() => { const g = window.__game, N = g.NODES.knight, ids = Object.keys(N).filter((id) => !g.jobWhy('knight', id)); const sk = ids.filter((id) => N[id].kind === 'sk'), ot = ids.filter((id) => N[id].kind !== 'sk'); return [...sk.slice(0, 1), ...ot.slice(0, 2)].map((id) => [id, N[id].name, N[id].kind]) })()`)
        if (!plan.length) throw new Error('JOB 12 沒有可以學的節點')
        const sk = (plan.find(([, , k]) => k === 'sk') || [])[0] || ''
        await P.rec(secs, `(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)), plan = ${J(plan)}; await w(700)
            for (const [id] of plan) { psClick('#job .jn[data-id="' + id + '"]'); await w(650); psClick('#job [data-learn="' + id + '"]'); await w(900) }
            psClick('#job [data-jt="load"]'); await w(900)
            ${sk ? `const el = document.querySelector('#job [data-sk="${sk}"]'); if (el) { const L = window.__game.jobRec('knight').load; if (!L.includes(${J(sk)})) { if (L.length >= 4) { psClick('#job [data-slot="3"]'); await w(500) } psClick(el) } }` : ''}
            return 1 })()`)
        notes.push(`一轉騎士 JOB Lv 12 的技能樹（正式版畫面）：依序學習 ${plan.map(([, n]) => n).join('、')}，再到出征配置${sk ? '把新學的技能帶上' : ''}（出征最多帶 4 招）`, 'JOB 等級是在隔離後台直接設定測試帳號（相當於玩到這個階段）；配點與出征配置走遊戲本身的流程')
        return { meta: { cls: 'knight', skills: plan.filter(([, , k]) => k === 'sk').map(([, n]) => n), dungeon: null, boss: null }, caption: '實機畫面・JOB 技能樹與出征配置', notes }
    },
    // 討伐委託：哥布林之夜的三種難度，再切到亡骨墓穴
    async 'quest-board'(c, info, shot, P, secs, notes) {
        await veteran(c, 'knight')
        await ev(c, `(() => { psClean(); window.__game.openExp(0); return 1 })()`)
        await sleep(1500)
        await P.rec(secs, `(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); await w(1300)
            for (const d of [1, 2, 0]) { psClick('#exped [data-df="' + d + '"]'); await w(1250) }
            psClick('#exped [data-dg="1"]'); await w(1500); psClick('#exped [data-df="1"]'); return 1 })()`)
        notes.push('討伐委託視窗（正式版畫面）：〈哥布林之夜〉依序切換困難、地獄、普通，再切到第二章〈亡骨墓穴〉', '最快紀錄欄讀的是伺服器的合法通關紀錄；隔離後台是空的資料庫，所以顯示的是沒有紀錄的樣子（不放假紀錄）')
        return { meta: { cls: 'knight', skills: [], dungeon: null, boss: null }, caption: '實機畫面・討伐委託', notes }
    },
    // 招魂祭壇：莫迪恩的高級十連招魂（伺服器擲出的結果）。招魂 BGM 的授權是 blocked：主音軌本來就只有音效，配樂分軌會因授權被拿掉
    async soul(c, info, shot, P, secs, notes) {
        await veteran(c, 'knight')
        await ev(c, `psSave((d) => { d.dia = Math.max(d.dia | 0, 20000) })`)
        await ev(c, `(() => { psPlace(250, 930); psClean(); window.__game.openTf('sum'); return 1 })()`)
        await sleep(3500)
        const cost = await ev(c, `(() => { const b = document.querySelector('#infoBody [data-sg="h10"]'); return b ? b.textContent.replace(/\\D+/g, '') : '' })()`)
        if (!cost) throw new Error('招魂祭壇沒有開放（tf 設定）')
        // 鑽石招魂會跳出瀏覽器的確認框（「確定要舉行儀式嗎？」）；自動錄影時當作玩家按下確定
        const raw = await P.rec(secs + 3, `(async () => { window.confirm = () => true; await new Promise((r) => setTimeout(r, 900)); psClick('#infoBody [data-sg="h10"]'); return 1 })()`)
        raw.trim = [0.4, secs]
        const res = await ev(c, `(() => { const g = window.__game; return { ph: g.ALT.ph, n: (g.ALT.res || []).length } })()`)
        notes.push(`招魂師莫迪恩的招魂祭壇（正式版畫面）：高級十連招魂（◆ ${cost}），結果是本機隔離後台照正式機率擲出的；鑽石是在隔離後台直接放進測試帳號`, '鑽石招魂的確認框（確定要舉行儀式嗎？）在自動錄影時當作按下確定，畫面上不會出現這個瀏覽器對話框', '招魂 BGM 授權未取得：主音軌只有音效，不提供配樂分軌')
        return { meta: { cls: 'knight', skills: [], dungeon: null, boss: null }, caption: '實機畫面・招魂祭壇', notes }
    }
}

// ── 素材清單 ─────────────────────────────────────────────
function writeManifest(clips) {
    const f = path.join(OUT, 'manifest.json')
    const old = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { clips: [] }
    const keep = (old.clips || []).filter((c) => !clips.some((n) => n.file === c.file))
    const out = { schema: 'oldland.mkt.footage/2', updatedAt: new Date().toISOString(), producer: 'OLDLAND-Survivors tools/promo-batch.mjs', clips: [...keep, ...clips], ...(old.retired ? { retired: old.retired } : {}) } // retired：作廢的舊素材（行銷部要重看用它做過的內容），之後重跑也保留
    fs.writeFileSync(f, JSON.stringify(out, null, 2))
    return f
}
const build = () => {
    const b = (fs.readFileSync(path.join(ROOT, 'src', 'game.js'), 'utf8').match(/const BUILD = '([^']+)'/) || [])[1] || '?'
    const v = (fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').match(/game\.js\?v=(\d+)/) || [])[1]
    let commit = null, dirty = false
    try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim(); dirty = execFileSync('git', ['status', '--porcelain', '--', 'src', 'index.html', 'assets'], { cwd: ROOT }).toString().trim() !== '' } catch (_) {}
    return { build: b, client: v ? +v : null, commit, dirty }
}
const safe = (s) => s.replace(/[^\p{L}\p{N}_-]+/gu, '_')

// ── 主流程 ───────────────────────────────────────────────
const report = { startedAt: new Date().toISOString(), out: OUT, ok: [], failed: [], skipped: [] }
let exitCode = 0
// 除錯：--serve <埠>　開好隔離環境（不登入）後留著，用 HTTP 操作：POST /eval（本文＝頁面 JS）、GET /shot?f=<png>、GET /guest、GET /quit
if (opt('serve')) {
    const http = await import('node:http')
    const { c, blocked } = await boot()
    const home = `http://localhost:${PORTS.web}/`
    await nav(c, home)
    http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x'); let body = ''; for await (const d of req) body += d
        const ok = (v) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(v)) }
        try {
            if (u.pathname === '/eval') return ok(await evaluate(c, body))
            if (u.pathname === '/shot') { const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(u.searchParams.get('f'), Buffer.from(r.data, 'base64')); return ok(true) }
            if (u.pathname === '/nav') { await nav(c, home); return ok(true) }
            if (u.pathname === '/blocked') return ok([...blocked])
            if (u.pathname === '/quit') { ok(true); for (const k of kids) try { k.kill() } catch (_) {} process.exit(0) }
            ok({ err: 'unknown' })
        } catch (e) { ok({ err: String(e.message || e) }) }
    }).listen(+opt('serve'), '127.0.0.1', () => console.log('serve ready', opt('serve')))
    const maxS = +opt('serve-max', 1800) // 逾時自動收掉（準則〈六〉背景工具要有逾時）
    setTimeout(() => { console.log('serve timeout'); for (const k of kids) try { k.kill() } catch (_) {} process.exit(0) }, maxS * 1000)
    await new Promise(() => {})
}
try {
    const shots = loadShots()
    if (!shots.length) throw new Error('沒有要錄的項目（--requests 或 --class/--boss/--dungeon/--skill/--system）')
    fs.mkdirSync(OUT, { recursive: true })
    const { c, blocked } = await boot()
    await nav(c, HOME())
    const info = await evaluate(c, `(() => { const g = window.__game; return { classes: Object.keys(g.CLASSES), adv: Object.keys(g.ADV_KIT || {}), dungeons: g.DUNGEONS.map((D, i) => ({ i, id: D.id, name: D.name, king: D.king, lord: D.lord, names: (D.diffs || []).map((d) => d && d.names ? { k: d.names.king || d.names[D.king], l: d.names.lord || d.names[D.lord] } : null) })) } })()`)
    const B = build(), day = new Date().toISOString().slice(0, 10), clips = []
    report.build = B; report.prodMirror = await prodMirror()
    console.log(`隔離環境就緒：後台 localhost:${PORTS.db}、遊戲 localhost:${PORTS.web}（${B.build} ?v=${B.client}${B.dirty ? '，工作目錄有未提交的遊戲變更' : ''}）；${shots.length} 筆`)
    let legacy = false
    for (const shot of shots) {
        const t0 = Date.now(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olshot-'))
        try {
            const P = partsCtx(c, tmp), file = `${safe(shot.key)}-${B.build}.mp4`, out = path.join(OUT, file)
            let s = await scene(c, info, shot, P)
            if (s) legacy = false
            else { // 原本的演出（二轉職業與技能的演習戰）
                if (!legacy) { await legacyLogin(c); await evaluate(c, `(async () => { await import('/tools/fx-stage.js'); await import('/tools/promo-capture.js'); return true })()`); legacy = true }
                for (const js of opts('eval')) console.log('eval', js, '→', JSON.stringify(await evaluate(c, js).catch((e) => 'ERR ' + e.message)))
                await back(c)
                const st = await stage(c, info, shot)
                await P.rec(Math.min(12, Math.max(8, +opt('seconds', shot.seconds || 10))), st.js)
                s = { ...st, notes: ['二轉試玩的演習戰（不掉寶、不結算）＋周圍放一圈一般怪＋能量技（tools/promo-capture.js）'] }
            }
            const j = joinParts(P.parts, out)
            const audio = audioMeta(j.audio)
            let stems = null
            if (j.stem) {
                const sm = stemMeta(j.audio && j.audio.bgms)
                if (sm.license === 'blocked' || !sm.sources.length) { fs.rmSync(j.stem, { force: true }); if (sm.license === 'blocked') s.notes.push('背景音樂分軌含授權 blocked 的曲目，沒有輸出') }
                else stems = { bgm: { file: path.basename(j.stem), ...sm } }
            }
            const clip = { subject: shot.key, file, caption: s.caption, build: B.build, client: B.client, commit: B.commit, capturedAt: day, ...s.meta, audio, ...(stems ? { stems } : {}), env: 'local-pglite', size: [W, H], seconds: +j.seconds.toFixed(2), parts: P.parts.length, ...(s.staged ? { staged: s.staged } : {}), notes: s.notes }
            clips.push(clip)
            report.ok.push({ key: shot.key, file, seconds: clip.seconds, parts: P.parts.length, audio: audio.licenseLabel || 'none', stem: stems ? stems.bgm.licenseLabel : null, sources: audio.sources || [], ms: Date.now() - t0 })
            console.log(`✓ ${shot.key} → ${file}（${clip.seconds} 秒，${P.parts.length} 段，音軌 ${audio.track}／${audio.licenseLabel || '無'}${stems ? '，配樂分軌 ' + stems.bgm.sources.join('+') : ''}）`)
        } catch (e) {
            const why = String(e.message || e).slice(0, 300)
            ;(/不支援/.test(why) ? report.skipped : report.failed).push({ key: shot.key, why })
            console.log(`✗ ${shot.key}：${why}`)
            await evaluate(c, 'window.psQuit ? psQuit() : 0').catch(() => {})
        } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
    }
    report.manifest = writeManifest(clips)
    report.blockedHosts = [...blocked]
    if (STRICT && report.failed.length) exitCode = 1
} catch (e) {
    report.fatal = String(e.message || e)
    console.error('批次中止：' + report.fatal)
    if (STRICT) exitCode = 1 // 預設不阻斷：發版流程照常進行，失敗原因寫在報告裡
} finally {
    for (const k of kids) try { k.kill() } catch (_) {}
    report.endedAt = new Date().toISOString()
    try { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'batch-report.json'), JSON.stringify(report, null, 2)) } catch (_) {}
    console.log(`完成：成功 ${report.ok.length}、失敗 ${report.failed.length}、跳過 ${report.skipped.length}；報告 ${path.join(OUT, 'batch-report.json')}`)
}
process.exit(exitCode)
