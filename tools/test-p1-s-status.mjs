// BUFF／DEBUFF 狀態列（src/status.js，P1-03）：登記、顯示、倒數、層數、溢出、左右分開、不擋操作、版面不重疊、開關前後戰鬥結果不變。
//   node tools/test-p1-s-status.mjs [--only core|pc|phone] [--shots 資料夾] [--port 起始埠]
//   三組互不相依，可以同時跑：core 只用 Node（沒有畫面的戰鬥引擎）；pc、phone 各開一個無頭瀏覽器。只連本機。
//   埠：pc 用 起始～+2、phone 用 +3～+5（預設 54520 起）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
import { bootGame } from './raidsrv/engine.mjs'
import { sampleSave } from './raidsrv/sample.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d }
const ONLY = opt('only', ''), SHOTS = opt('shots', ''), P0 = +opt('port', 54520), on = (k) => !ONLY || ONLY === k
let pass = 0, bad = 0
const ok = (v, t, x) => { v ? pass++ : bad++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 600))) }

// ───────── core：沒有畫面的戰鬥引擎（和團本伺服器同一個載入方式）
if (on('core')) {
    const SRC = fs.readFileSync(path.join(ROOT, 'src/status.js'), 'utf8')
    const GAME = fs.readFileSync(path.join(ROOT, 'src/game.js'), 'utf8'), uniq = (re) => [...new Set([...GAME.matchAll(re)].map((m) => m[1]))], WPN = uniq(/gwOf\('(\w+)'\)/g), JNS = uniq(/\bJ\('(\w+)'\)/g)
    // 同一個亂數種子、同一串操作打 secs 秒；bar：0 沒載入、1 載入並顯示、2 載入但關掉
    const fight = (cls, bar, secs) => {
        const errs = [], eng = { clock: 1000, warn: (a) => errs.push(a.map((x) => (x && x.stack) || String(x)).join(' ').slice(0, 300)) }; let run = null, ST = null
        const H = bootGame(eng, (E) => { run = Object.values(E).find((f) => typeof f === 'function' && f.constructor).constructor; if (bar) { run(SRC)(); ST = run('return window.OL_ST')(); if (bar === 3) ST.add({ key: 'evil', kind: 'buff', name: '壞', read: (G) => { G.p.x += 0.001; return 0 } }) } })
        let a = 20251229, calls = 0; const M = run('return Math')(); M.random = () => { calls++; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
        H.LOWP.q = false; const sv = sampleSave(cls, 4, 7, 70); for (const b of ['knight', 'mage', 'archer', 'swordsman', 'samurai']) sv.job[b] = { lv: 70, xp: 0, n: {}, load: null, rs: 0, xv: 9 }; H.load(sv, []); H.state = 'play'; H.newGame(0, 0); H.state = 'play'
        const G = H.G; if (G.cls !== cls) throw new Error('職業不對 ' + cls); if (ST) ST.on = bar !== 2
        G.gear = Object.assign({}, G.gear, { atk: 30, hp: 4000 }); G.p.maxHp = G.p.hp = 4000
        for (const w of WPN) if (!G.weapons[w]) { G.weapons[w] = 3; G.cd[w] = 0.5 } // 每個職業只會用到自己的技能
        G.jn = Object.assign({}, G.jn, ...JNS.map((k) => ({ [k]: 1 })))
        const seen = new Set(); let draws = 0
        for (let i = 0; i < secs * 30; i++) {
            eng.clock += 1000 / 30; const t = i / 30
            H.joy.on = true; H.joy.touch = false; H.joy.ox = H.joy.oy = 200; H.joy.x = 200 + Math.cos(t * 0.7) * 60; H.joy.y = 200 + Math.sin(t * 0.7) * 60
            if (i % 75 === 40) H.dash(); if (i % 450 === 200) G.ovC = 1e6; if (i === 300) G.p.gold = 6; if (i === 600) G.p.bub = 5; if (i === 700) G.p.slowT = 2
            H.update(1 / 30); H.state = 'play'
            if (bar === 1) { for (const o of ST._def.values()) if (o.on) { seen.add(o.d.key); draws++ } }
        }
        const r = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)
        const flat = {}; for (const k in G) if (typeof G[k] === 'number' || typeof G[k] === 'boolean') flat[k] = r(G[k]); for (const k in G.p) if (typeof G.p[k] === 'number') flat['p.' + k] = r(G.p[k])
        return { sum: JSON.stringify([calls, flat, G.enemies.map((e) => [r(e.x), r(e.y), r(e.hp)])]), errs, seen, draws, k: G.kills, t: G.t }
    }
    const cls = Object.keys(bootGame({ clock: 0, warn() { } }, () => { }).CLASSES), all = new Set(), diff = [], errs = [], k = {}
    for (const c of cls) { const A = fight(c, 0, 45), B = fight(c, 1, 45), C = fight(c, 2, 45); if (A.sum !== B.sum || A.sum !== C.sum) diff.push(c); errs.push(...A.errs, ...B.errs, ...C.errs); B.seen.forEach((x) => all.add(x)); k[c] = [A.k, Math.round(A.t), B.seen.size] }
    ok(cls.length >= 13 && !diff.length, `${cls.length} 個職業各打 45 秒：沒載入、顯示、關掉三種情況，亂數次數、生命、位置、擊殺、每一隻怪的狀態完全相同`, diff)
    ok(fight('knight', 0, 10).sum !== fight('knight', 3, 10).sum, '　反向驗證：故意登記一個會改位置的狀態，這個比對抓得到')
    ok(Object.values(k).every((x) => x[1] >= 44 && x[0] > 0 && x[2] > 0), '　每一場都真的在打（有擊殺、時間有走、狀態列有讀到狀態）', k)
    ok(!errs.length, '　沒有畫面的環境：沒有任何錯誤（沒有載入 status.js 時掛鉤也不出錯）', errs.slice(0, 3))
    console.log('　實戰中出現過的狀態：' + [...all].join(' '))
}

// ───────── 畫面
const HELP = `(() => { const g = window.__game, ST = window.OL_ST
    window.__errs = []; addEventListener('error', (e) => __errs.push(String(e.message)))
    const vis = (e) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0.02 && r.width > 1 && r.height > 1 && !e.closest('.hidden') }
    window.__box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10) }
    const SEL = ['#xpbar', '#slots .chip', '#timer', '#counters span', '#bossbar', '#tfbar', '#btnPause', '#btnMute', '#btnSet', '#btnChat', '#btnDash', '#hpbar', '#potbox', '#hunthud', '#raidInfo', '#raidDn', '#raidTeam', '#raidTip', '#raidCd', '#raidCards', '#wbCamp', '#bchat', '#perf', '#banner']
    // 狀態列和其他看得到的介面、角色有沒有重疊；回傳重疊的名單
    window.__lap = () => { const it = [...document.querySelectorAll('#olst .it:not(.off)')], B = it.flatMap((e) => [e, e.querySelector('.t'), e.querySelector('.n')]).filter(vis).map(__box), bad = [], seen = []
        const chk = (n, r, pad = 0) => { seen.push(n); for (const b of B) if (b[0] < r[2] + pad && b[2] > r[0] - pad && b[1] < r[3] + pad && b[3] > r[1] - pad) { bad.push([n, r, b]); return } }
        for (const s of SEL) for (const e of document.querySelectorAll(s)) if (vis(e)) chk(s, __box(e), s === '#btnDash' ? 18 : 0)
        const cx = innerWidth / 2, cy = innerHeight / 2; chk('角色', [cx - 34, cy - 74, cx + 34, cy + 20])
        const out = B.filter((b) => b[0] < 0 || b[1] < 0 || b[2] > innerWidth || b[3] > innerHeight); return { n: it.length, bad, out, seen: [...new Set(seen)] } }
    window.__row = () => { const q = (s) => [...document.querySelectorAll('#olst .' + s + ' .it:not(.off)')], f = (e) => ({ ic: e.querySelector('.fr span').textContent, t: e.querySelector('.t').textContent, n: e.querySelector('.n').textContent, cls: e.className, k: e.querySelector('.fr').style.getPropertyValue('--k'), x: __box(e)[0], y: __box(e)[1] }); return { hid: !document.querySelector('#olst') || !vis(document.querySelector('#olst')), b: q('b').map(f), d: q('d').map(f) } }
    // 測試專用的假狀態（遊戲裡沒有這些效果）：只證明介面支援時間、層數、警示與溢出
    window.__F = {}; window.__fake = (o) => { for (const k in __F) delete __F[k]; Object.assign(__F, o); ST.tick(true); return __row() }
    for (const [k, kind, g, c, pri] of [['b0', 'buff', '甲', '#ffe27a', 99], ['b1', 'buff', '乙', '#9fe0ff', 98], ['b2', 'buff', '丙', '#9be36a', 97], ['b3', 'buff', '丁', '#ffb0c8', 96], ['b4', 'buff', '戊', '#fff', 95], ['b5', 'buff', '己', '#ffb04a', 94], ['b6', 'buff', '庚', '#b07aff', 93], ['b7', 'buff', '辛', '#9dffc0', 92], ['d0', 'debuff', '蝕', '#ff8a4a', 99], ['d1', 'debuff', '毒', '#c8f08a', 98], ['d2', 'debuff', '寒', '#a8e4ff', 97], ['d3', 'debuff', '縛', '#e8cf9a', 96], ['d4', 'debuff', '弱', '#c79bff', 95], ['d5', 'debuff', '咒', '#ff9a9a', 94]])
        ST.add({ key: 't_' + k, kind, name: '測試' + g, g, c, pri, desc: '測試用的說明文字，看看長度稍微長一點的時候會不會超出畫面', read: () => __F[k] || 0 })
    window.__dg = () => { for (const d of g.DUNGEONS) { (g.save.dg[d.id] = g.save.dg[d.id] || { m: [0, 0, 0], best: 0, clear: 0 }).clear = 7; if (g.ACCT.firsts) for (const k of [0, 1, 2]) g.ACCT.firsts.add(d.id + '@' + k) } }
    window.__full = () => __fake({ b0: 12, b1: { t: 5, n: 3 }, b2: 30, b3: true, b4: 8, b5: 7, b6: 4, b7: 2, d0: { t: 9, n: 8, max: 10, warn: 1 }, d1: 6, d2: { n: 72, max: 100 }, d3: 2.4 })
    return !!ST })()`
const RAIDGO = `(async () => { const g = window.__game; await g.RAID.dbg.enter({ id: 'x', boss: 'gobking', key: 'k'.repeat(32), me: 0, el: 0, mem: [{ s: 0, n: '甲隊長', c: 'knight', me: 1 }, { s: 1, n: '乙', c: 'mage' }, { s: 2, n: '丙', c: 'archer' }, { s: 3, n: '丁', c: 'swordsman' }] }); return 1 })()`
const WBGO = `(async () => { const g = window.__game, w = g.WBOSS, E = w.dbg.E; await w.art(); await E.loadSet(E.wbSet()); w.W.next = { id: 'x', slot: 0, key: 'ab'.repeat(16), tin: 'a', tout: 'b', anchor: 'cd'.repeat(16), t0: Date.now() - 400000, gather: 300, intro: 25, now: Date.now() }; return E.wbGo() })()`
const WBTAKE = `(() => { const g = window.__game, G = g.Gx, M = g.WBOSS, B = M.B; g.setState('hold'); M.dbg.take({ q: (B.S ? B.S.q : 0) + 1, t: B.t, st: 3, hp: 8e5, mx: 1e6, ht: 0, m: '', ev: [], pl: [], pt: [1000, 1000, 1000], bz: [40, 0, 100, 0], bn: 3, bl: [0, 0, 0, 0], b: [170, -150, 4, 0, 0, 1] }); g.setState('play'); G.p.x = 0; G.p.y = 0; g.step(30); G.p.x = 0; G.p.y = 0; g.setState('hold'); return !G.p.dead && !!G.wb })()`
async function page(touch, port, body) {
    let kill = () => { }
    try {
        const { c, until, kill: k0 } = await boot({ ports: { db: port, web: port + 1, cdp: port + 2 }, touch, limit: 280000, name: touch ? '巡路人乙' : '巡路人甲' }); kill = k0
        const ev = (x) => evaluate(c, x)
        if (!(await ev(HELP))) throw new Error('沒有載入 status.js')
        const size = async (w, h) => { await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: touch ? 2 : 1, mobile: !!touch }); await sleep(500); await ev('(dispatchEvent(new Event("resize")), 1)') }
        const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await ev(`(window.__game.render(), 1)`); const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 86 }); fs.writeFileSync(path.join(SHOTS, n + '.jpg'), Buffer.from(s.data, 'base64')) }
        const play = async (i = 0, df = 0) => { await ev(`(() => { const g = window.__game; g.setState('town'); __dg(); g.start(${i}, ${df}); return 1 })()`); await until(`window.__game.Gx && !window.__game.Gx.ghost && !window.__game.Gx.over && window.__game.Gx.t < 60 && window.__game.Gx.t > 0 && ['play', 'levelup'].includes(window.__game.gstate)`, 60000); await sleep(600) }
        const town = async () => { await ev(`(window.__game.setState('town'), window.__game.enterTown(), 1)`); await sleep(1200) }
        // 有王的戰鬥畫面：王血條、變身條、藥水都在
        const stage = () => ev(`(() => { const g = window.__game, G = g.Gx; g.setState('play'); G.p.god = 60; G.p.hp = G.p.maxHp; G.enemies.length = 0; if (!G.raid) { G.p.x = G.p.y = 0; g.spawnBoss(2); G.tf = { F: Object.values(g.FORMS)[0], t: 20, dur: 30 } } try { g.step(8) } catch (e) { __errs.push('stage ' + e.message) } g.setState('hold'); if (!G.raid) G.tf = null; return document.querySelector('#bossbar').className })()`)
        await body({ c, ev, until, size, shot, play, town, stage, port })
        ok(!(await ev('__errs.length')), '頁面沒有錯誤', await ev('__errs'))
    } catch (e) { console.error(e); bad++ } finally { kill() }
}
const lapOk = async (ev, name, min = 3) => { const r = await ev('(__full(), __lap())'); ok(r.n >= min && !r.bad.length && !r.out.length, `${name}：${r.n} 個圖示，和 ${r.seen.length} 種介面都不重疊、沒有超出畫面`, r); return r }

const pc = () => page(false, P0, async ({ c, ev, until, size, shot, play, town, stage }) => {
    await size(1280, 720); await play(); await stage()
    // 登記
    ok(await ev(`OL_ST.add({ key: 'x' }) === false && OL_ST.add({ key: 'x', kind: 'zzz', read() {} }) === false && !OL_ST.has('x')`), '登記：資料不完整的不收')
    // 顯示與左右分開
    let r = await ev(`__fake({ b0: 10, d0: 6 })`)
    ok(!r.hid && r.b.length === 1 && r.d.length === 1 && r.b[0].ic === '甲' && r.d[0].ic === '蝕' && r.b[0].x < r.d[0].x, '增益在左、減益在右，單列', r)
    const sty = await ev(`(() => { const f = (s) => { const e = document.querySelector('#olst .' + s + ' .it:not(.off)'), a = getComputedStyle(e.querySelector('.fr')), m = getComputedStyle(e.querySelector('.mk'), '::before'); return [a.borderRadius, a.clipPath, m.clipPath] }; return [f('b'), f('d')] })()`)
    ok(sty[0][0] === '50%' && sty[0][1] === 'none' && sty[1][1].startsWith('polygon') && sty[0][2] !== sty[1][2], '不只靠顏色區分：外框形狀與角落符號都不同', sty)
    // 倒數、總秒數自動推得、延長、快結束
    ok(r.b[0].t === '10' && r.b[0].k === '20', '剛開始：剩 10 秒、遮罩全滿', r.b)
    r = await ev(`__fake({ b0: 5, d0: 6 })`); ok(r.b[0].t === '5' && r.b[0].k === '10' && !/end/.test(r.b[0].cls), '過一半：剩 5 秒、遮罩一半', r.b)
    r = await ev(`__fake({ b0: 2.2, d0: 6 })`); ok(r.b[0].t === '3' && /end/.test(r.b[0].cls), '剩不到 3 秒：有快結束的提示', r.b)
    r = await ev(`__fake({ b0: 12 })`); ok(r.b[0].t === '12' && r.b[0].k === '20' && !/end/.test(r.b[0].cls) && !r.d.length, '延長後重新算總秒數；結束的減益消失', r)
    r = await ev(`__fake({ b0: { t: 4, T: 8 } })`); ok(r.b[0].k === '10', '登記自己給總秒數：照它算', r.b)
    r = await ev(`__fake({ b3: true })`); ok(r.b.length === 1 && r.b[0].t === '', '沒有時間的狀態：只顯示圖示', r.b)
    // 層數與警示
    r = await ev(`__fake({ b0: 20, d0: { t: 9, n: 3, max: 10 }, d1: 5 })`); ok(r.d[0].ic === '蝕' && r.d[0].n === '3' && r.d[0].t === '9' && !/warn/.test(r.d[0].cls), '累積型減益：層數角標＋剩餘秒數', r.d)
    r = await ev(`__fake({ b0: 20, d0: 5, d5: { t: 9, n: 9, max: 10, warn: 1 } })`); ok(r.d[0].ic === '咒' && r.d[0].n === '9' && /warn/.test(r.d[0].cls), '快到頂：警示樣式，而且排到最前面', r.d)
    // 溢出：減益優先
    r = await ev(`(() => { const e = document.querySelector('#olst'); e.style.width = '215px'; OL_ST._s.dirty = true; const r = __full(); e.style.width = ''; OL_ST._s.dirty = true; return r })()`)
    ok(r.d.length === 4 && r.d.every((x) => !/more/.test(x.cls)) && r.b.length >= 1 && /more/.test(r.b[r.b.length - 1].cls), '空間不夠：減益全留、增益收成「+N」', r)
    ok(+r.b[r.b.length - 1].ic.slice(1) + r.b.length - 1 === 8, '　「+N」的數字＝沒顯示的數量', r.b)
    ok(await ev(`JSON.stringify([OL_ST.split(8, 4, 6), OL_ST.split(0, 9, 6), OL_ST.split(8, 9, 6), OL_ST.split(3, 0, 6)])`) === '[[2,4],[0,6],[1,5],[3,0]]', '　分配：減益先拿位置，增益至少留一格')
    // 一個壞掉的登記不影響其他
    r = await ev(`(OL_ST.add({ key: 't_bad', kind: 'debuff', name: '壞', g: '壞', read() { throw new Error('x') } }), __fake({ b0: 5 }))`); ok(r.b.length === 1 && !r.d.length, '一筆登記讀取出錯：其他照常顯示'); await ev(`OL_ST.remove('t_bad')`)
    // （raid_ 開頭的只在團本裡有，由 test-p0-c-page.mjs --boss lichlord 在真的團本裡逐一驗證）
    // 遊戲裡真正的狀態：逐一設定，確認讀得到；而且 tick 前後 G 完全沒有被改動、沒有用亂數
    const real = await ev(`(() => { const g = window.__game, G = g.Gx, p = G.p, t = G.t, set = { ult: () => { G.ovT = 5 }, god: () => { p.god = 3 }, king: () => { G.kingT = 9 }, forge: () => { G.fsT = t + 8 }, wall: () => { G.awWallT = t + 5 }, star: () => { G.aw = Object.assign({}, G.aw, { starMax: 6 }); G.awStar = 4 }, soulN: () => { G.soulN = 200 }, gold: () => { p.gold = 8 }, bub: () => { p.bub = 5 }, flame: () => { G.flameT = 3 }, aegis: () => { G.aegT = 6 }, oath: () => { G.oathT = 3 }, sanct: () => { G.sancIn = t + 0.3 }, blade: () => { G.bladeT = 4 }, fiend: () => { G.fiendT = 6 }, scythe: () => { G.scyT = 4 }, icearm: () => { G.iceT = t + 2 }, throne: () => { G.throneT = t + 0.2 }, ritual: () => { G.ritIn = t + 0.3 }, hymn: () => { G.hymnT = t + 7 }, hymnA: () => { G.cbT = t + 0.3 }, grace: () => { G.hasteT = t + 0.3 }, holy: () => { G.hbT = t + 5 }, quick: () => { G.bc = 'archer'; G.quickT = 2 }, tempo: () => { G.ssT = 6 }, frenzy: () => { G.baFz = t + 4 }, pact: () => { G.baPact = t + 3 }, dance: () => { G.danceT = 6 }, zen: () => { G.zenT = 4 }, draw: () => { G.stepT = 1.2 }, flow: () => { G.ksFlow = t + 3 }, molt: () => { G.ksMolt = t + 1.5 }, sha: () => { G.asK = 60 }, karma: () => { G.ovT = 5; G.asKm = 7 }, field: () => { G.asFieldIn = t + 0.3 }, slow: () => { p.slowT = 0.35 }, pull: () => { p.pulled = 0.15 }, cold: () => { G.c4 = { fr: 62, frT: 0 } }, bite: () => { G.c4 = { fr: 0, frT: 2.5 } } }
        __fake({}); const miss = [], K = [...Object.keys(set)], own = OL_ST.keys().filter((k) => !/^t_|^r_|^raid_/.test(k)), S0 = Object.assign({}, G), P0 = Object.assign({}, p); let wr = 0, rnd = 0
        const back = () => { for (const [o, s] of [[G, S0], [p, P0]]) { for (const k in o) if (!(k in s)) delete o[k]; Object.assign(o, s) } p.god = 0 }
        const snap = () => JSON.stringify([Object.entries(G).filter(([, v]) => typeof v !== 'object' && typeof v !== 'function'), Object.entries(p).filter(([, v]) => typeof v !== 'object' && typeof v !== 'function'), G.c4, G.aw, G.enemies.length, G.fx.length])
        const mr = Math.random; back()
        for (const k of K) { set[k](); const a = snap(); Math.random = () => { rnd++; return mr() }; OL_ST.tick(true); Math.random = mr; if (snap() !== a) wr++; const o = OL_ST._def.get(k); if (!o || !o.on) miss.push(k); back(); G.t += 2; OL_ST.tick(true); if (o && o.on) miss.push(k + ' 沒有消失'); G.t -= 2 }
        G.p.god = 60; return { miss, wr, rnd, n: K.length, un: own.filter((k) => !K.includes(k)) } })()`)
    ok(!real.miss.length && !real.un.length, `遊戲裡 ${real.n} 個狀態都讀得到、結束後都會消失`, real); ok(!real.wr && !real.rnd, '讀取前後戰鬥資料完全沒有被改動、沒有用到亂數', real)
    // 滿版與版面
    await stage(); await lapOk(ev, '桌機 1280×720 單人（有王、有變身條）', 10); await shot('pc-solo')
    // 滑鼠點圖示：說明出現；角色操作照常收到
    const at = await ev(`(() => { const r = document.querySelector('#olst .d .it').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).id] })()`)
    ok(at[2] === 'game', '手動戰鬥：圖示完全穿透，點到的是戰場', at)
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 })
    let tip = await ev(`({ c: document.querySelector('#olsttip').className, t: document.querySelector('#olsttip').textContent, b: __box(document.querySelector('#olsttip')) })`); ok(tip.c === 'd' && /測試蝕.*8 \/ 10.*剩 9 秒/.test(tip.t) && tip.b[0] >= 0 && tip.b[2] <= 1280, '點圖示：看得到名稱、層數、剩餘時間與說明', tip); await shot('pc-tip')
    // 更新頻率與 DOM：真的打 4 秒
    await ev(`(() => { const g = window.__game, G = g.Gx; __fake({}); G.p.god = 60; window.__f0 = G.t; __F.b0 = 0; window.__cnt = { add: 0, tick: 0, t: performance.now(), g: G.t }; const T0 = G.t; for (const [k, L] of [['b0', 20], ['b1', 15], ['d0', 12]]) Object.defineProperty(__F, k, { configurable: true, get: () => { if (k === 'b0') __cnt.tick++; return Math.max(0, L - (G.t - T0)) } }); OL_ST.tick(true); __cnt.dom = OL_ST._s.dom; __cnt.tick = 0
        window.__mo = new MutationObserver((L) => { for (const m of L) __cnt.add += m.type === 'childList' && m.target.closest && !m.target.closest('.t, .n') ? 1 : 0 }); __mo.observe(document.querySelector('#olst'), { childList: true, subtree: true }); g.setState('play'); window.__iv = setInterval(() => { if (g.gstate === 'levelup') g.choose(0); G.p.hp = G.p.maxHp; G.p.god = 60 }, 100); return 1 })()`)
    await sleep(4000)
    const f = await ev(`(() => { clearInterval(__iv); __mo.disconnect(); window.__game.setState('hold'); const s = (performance.now() - __cnt.t) / 1000; const o = { s, hz: __cnt.tick / s, dom: (OL_ST._s.dom - __cnt.dom) / s, add: __cnt.add, g: window.__game.Gx.t - __cnt.g, row: __row() }; for (const k of ['b0', 'b1', 'd0']) delete __F[k]; return o })()`)
    ok(f.g > 1 && f.hz > 2 && f.hz <= 11, `戰鬥中每秒更新 ${f.hz.toFixed(1)} 次（上限約 10 次）`, f); ok(f.add === 0 && f.dom < 40, `　不重建圖示；每秒只寫入 ${f.dom.toFixed(1)} 個有變的屬性`, f); ok(f.row.b.length >= 2 && +f.row.b[0].t < 20 && +f.row.b[0].t >= 14, '　秒數跟著戰鬥時間倒數', f.row)
    const us = await ev(`(() => { __full(); const t = performance.now(); for (let i = 0; i < 2000; i++) OL_ST.tick(true); return (performance.now() - t) / 2 })()`); ok(us < 500, `　一次更新平均 ${us.toFixed(0)} 微秒`, us)
    // 不適用的場合
    r = await ev(`(() => { const G = window.__game.Gx, o = []; for (const [k, a, b] of [['ghost', 1, undefined], ['demo', 1, undefined], ['pvp', 1, undefined], ['over', true, false]]) { __full(); const x = __row().hid; const v = G[k]; G[k] = a; OL_ST.tick(true); o.push([k, x, __row().hid]); G[k] = v } __full(); G.p.dead = true; OL_ST.tick(true); o.push(['dead', false, __row().hid]); G.p.dead = false; OL_ST.on = false; o.push(['off', false, __row().hid]); OL_ST.on = true; __full(); o.push(['on', false, !__row().hid]); return o })()`)
    ok(r.every((x) => x[1] === false && x[2] === true), '觀戰、選角示範、競技場、結束、倒地、關掉：都不顯示', r)
    // 小視窗的桌機
    await size(1024, 640); await stage(); await lapOk(ev, '桌機 1024×640 單人', 10)
    await size(1280, 720)
    // 團本
    await town(); await ev(RAIDGO); await until(`window.__game.Gx && window.__game.Gx.raid && window.__game.RAID.B`, 40000); await sleep(800); await stage()
    r = await ev(`(() => { const g = window.__game, B = g.RAID.B; let S = B.S; const S0 = B.S; if (!S) S = B.S = { t: 20, m: null, res: '' }; const m0 = S.m, bd = B.bound, res = S.res, o = {}; S.res = 0
        const go = (m, b, k) => { S.m = m; B.bound = b; __fake({}); const e = OL_ST._def.get(k); o[k] = [e.on, Math.round(e.t * 10) / 10, Math.round(e.T * 10) / 10] }
        go({ k: 'chain', s: B.me, t0: S.t - 3, t1: S.t + 6 }, 1, 'r_bind'); go({ k: 'stk', s: B.me, t0: S.t - 1, t1: S.t + 3.5 }, 0, 'r_mark'); go({ k: 'scale', t0: S.t, t1: S.t + 5, mk: { [B.me]: 1 } }, 0, 'r_scale1'); go({ k: 'scale', t0: S.t, t1: S.t + 5, mk: { [B.me]: 2 } }, 0, 'r_scale2'); go({ k: 'stk', s: B.me + 1, t0: S.t, t1: S.t + 4 }, 0, 'r_mark'); o.other = o.r_mark[0]; go({ k: 'stk', s: B.me, t0: S.t - 1, t1: S.t + 3.5 }, 0, 'r_mark')
        S.m = m0; B.bound = bd; S.res = res; B.S = S0; return o })()`)
    ok(r && r.r_bind[0] && r.r_bind[1] === 6 && r.r_bind[2] === 9 && r.r_mark[0] && r.r_mark[1] === 3.5 && r.r_scale1[0] && r.r_scale2[0] && r.other === false, '團本機制（束縛、集合點名、魂秤）：只有自己被點到時顯示，秒數照戰況', r)
    await lapOk(ev, '桌機 1280×720 四人團本', 10); await shot('pc-raid'); await ev(`window.__game.RAID.stop() || 1`)
    // 世界 BOSS
    await town(); await ev(WBGO); await until(`window.__game.Gx && window.__game.Gx.wb`, 40000); await sleep(800); ok(await ev(WBTAKE), '進入世界 BOSS 戰場')
    await lapOk(ev, '桌機 1280×720 世界 BOSS', 10); await shot('pc-wb')
})

const phone = () => page(true, P0 + 3, async ({ c, ev, until, size, shot, play, town, stage, port }) => {
    const V = [[375, 812], [390, 844], [740, 360]], all = async (name, tag, min, pre) => { for (const [w, h] of V) { await size(w, h); if (pre) await pre(); await lapOk(ev, `手機 ${w}×${h} ${name}`, min); await shot(`m${w}-${tag}`) } }
    await size(375, 812); ok(await ev(`matchMedia('(pointer:coarse)').matches`), '模擬的是觸控裝置')
    await play(); await all('單人（有王、有變身條）', 'solo', 6, stage)
    if (SHOTS) { await size(390, 844); await ev(`(() => { __fake({}); __fake({ b0: 12, b1: { t: 8, n: 3 }, d0: { t: 9, n: 8, max: 10, warn: 1 }, d1: 6, d3: 8 }); __fake({ b0: 8, b1: { t: 2, n: 3 }, d0: { t: 6, n: 8, max: 10, warn: 1 }, d1: 2, d3: 6 }); return 1 })()`); const b = await ev(`__box(document.querySelector('#olst'))`), s = await c.send('Page.captureScreenshot', { format: 'png', clip: { x: b[0] - 8, y: b[1] - 14, width: b[2] - b[0] + 20, height: 50, scale: 3 } }); fs.writeFileSync(path.join(SHOTS, 'm390-close.png'), Buffer.from(s.data, 'base64')) }
    // 觸控：點圖示＝看說明，搖桿照常開始；拖曳不會跳說明
    await size(390, 844); await ev(`(() => { const g = window.__game; __full(); g.Gx.p.god = 60; g.setState('play'); return 1 })()`)
    const T = (type, pts) => c.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) }), mid = () => ev(`(() => { const r = document.querySelector('#olst .b .it').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`), tip = () => ev(`document.querySelector('#olsttip').className`)
    let p = await mid(); await T('touchStart', [p]); const j = await ev('window.__game.joy.on'); await T('touchEnd', []); await sleep(60)
    ok(j && await tip() === 'b' && !(await ev('window.__game.joy.on')), '手動戰鬥點圖示：說明出現，搖桿照常開始與結束', [j, await tip()])
    await ev(`(window.__game.setState('hold'), 1)`); const tb = await ev(`__box(document.querySelector('#olsttip'))`); ok(tb[0] >= 0 && tb[2] <= 390, '　說明沒有超出畫面', tb); await shot('m390-tip')
    ok(await ev(`(() => { const r = document.querySelector('#olsttip').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).id })()`) === 'game', '　說明視窗不擋戰場的操作')
    await ev(`(() => { OL_ST._s.tip.end = 0; OL_ST.tick(true); window.__game.setState('play'); return 1 })()`); p = await mid(); await T('touchStart', [p]); await T('touchMove', [[p[0] + 30, p[1] - 30]]); const mv = await ev(`(() => { const j = window.__game.joy; return j.on && Math.hypot(j.x - j.ox, j.y - j.oy) > 30 })()`); await T('touchEnd', []); await sleep(60)
    ok(mv && await tip() === 'hidden', '從圖示上開始拖曳：是搖桿，不會跳出說明', [mv, await tip()])
    await ev(`(window.__game.setState('hold'), 1)`)
    // 團本
    await town(); await ev(RAIDGO); await until(`window.__game.Gx && window.__game.Gx.raid && window.__game.RAID.B`, 40000); await sleep(800); await all('四人團本', 'raid', 6, stage); await ev(`window.__game.RAID.stop() || 1`)
    // 世界 BOSS
    await town(); await ev(WBGO); await until(`window.__game.Gx && window.__game.Gx.wb`, 40000); await sleep(800); await ev(WBTAKE); await all('世界 BOSS', 'wb', 6); await ev(`window.__game.WBOSS.stop() || 1`)
    // 自動狩獵：真的開始一場
    const SQL = (q) => fetch(`http://localhost:${port}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`); await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select p.id, 'goblin', 0 from public.profiles p on conflict do nothing`)
    await size(390, 844); await town(); await ev(`(async () => { const g = window.__game, H = g.HUNT; g.save.dgSel = 0; g.save.dfSel = 0; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); await H.sync(true); g.setPut('hunt', { st: 'atk', sp: 1, pot: false, nf: false, runs: 0, min: 0 }); H.start(); return 1 })()`)
    await until(`window.__game.HUNT.driving()`, 40000); await sleep(1500)
    await ev(`(() => { const G = window.__game.Gx; G.p.god = 60; __full(); return 1 })()`); p = await mid(); await T('touchStart', [p]); await T('touchEnd', []); await sleep(120)
    ok(await ev('window.__game.HUNT.HN.ai') && await tip() === 'b', '自動狩獵中點圖示：看得到說明，不會變成接手操作', [await ev('window.__game.HUNT.HN.ai'), await tip()])
    await ev(`(OL_ST._s.tip && (OL_ST._s.tip.end = 0), OL_ST.tick(true), 1)`)
    await all('自動狩獵（有王）', 'hunt', 6, async () => { await ev(`(() => { const g = window.__game, G = g.Gx; G.p.god = 60; if (g.gstate === 'levelup') g.choose(0); return 1 })()`); await stage(); ok(await ev(`!document.querySelector('#hunthud').classList.contains('hidden')`), '　狩獵狀態列有在畫面上') })
})
const jobs = []; if (on('pc')) jobs.push(pc()); if (on('phone')) jobs.push(phone()); await Promise.all(jobs)
console.log(bad ? `\n✗ ${bad} 項失敗，${pass} 項通過` : `\n全部通過（${pass} 項）`)
process.exit(bad ? 1 : 0)
