// 效能模式（低／中／高，P1-08）的測試：三檔只改變「怎麼畫」，不改變戰鬥判定；每一種攻擊預警在三檔的形狀、範圍、顏色、時間都相同。
//   node tools/test-p1-p-perf.mjs [--only set|same|warn|big|step|ui] [--ports 網頁,瀏覽器] [--shots <資料夾>]
// 只連本機（靜態伺服器＋無頭瀏覽器，不登入、不需要資料庫）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, connect, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const [WEB, CDP] = opt('ports', '54564,54565').split(',').map(Number), ONLY = opt('only', '').split(',').filter(Boolean), SHOTS = opt('shots', ''), run = (k) => !ONLY.length || ONLY.includes(k)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))); if (!v) bad++ }

// ── 程式碼檢查：讀效能模式的地方只能是畫圖或介面的函式。新增讀取點時，先確認那個函式不在戰鬥更新裡，再登記到這裡 ──
const DRAW = new Set(['resize', 'c4Ground', 'c4Mark', 'c4Screen', 'c4Air', 'c4Prop', 'drawAmbient', 'drawBeams', 'k3Rr', 'k3Air', 'k3Screen', 'tfAura', 'soulFollow', 'soulMateDraw', 'soulcDraw', 'townSouls', 'altarFit', 'altarDraw', 'altarTick', 'ngDraw', 'cvHero', 'ftnStep', 'scnFlies', 'scnProp', 'dnClouds', 'shrineFx', 'dnNight', 'fxAirFlat', 'render', 'lichOver', 'lordOver', 'drawSoulBurst', 'drawTgShape', 'awWpn0', 'awAtkDraw', 'C4FX', 'K3FX',
    'renderTown', 'specRecv', 'updateWatch', 'loginBgStill', 'ofxSync', 'qlApply', 'qlReset', 'qlKeep', 'qlTick', 'QL', 'perfHud', 'plRow', 'plText', 'fpRate', 'frame', 'renderSet', 'WBOSS', 'XMAS', '__game'])
if (run('set')) {
    console.log('程式碼：誰在讀效能模式')
    const L = fs.readFileSync(path.join(ROOT, 'src/game.js'), 'utf8').split('\n'), who = {}
    let fn = ''; L.forEach((l, i) => {
        const m = /^(?:async )?function (\w+)|^(?:const|let) (\w+) = /.exec(l) || /^ {0,4}window\.(__game) = /.exec(l) || /(WBOSS|XMAS) = window\.OL/.exec(l); if (m) fn = m[1] || m[2]
        const code = l.replace(/\/\/ .*$/, ''); if (/\bQL\b|setOf\(\)\.q\b/.test(code)) (who[fn] = who[fn] || []).push(i + 1)
    })
    const un = Object.entries(who).filter(([k]) => !DRAW.has(k)); ok(!un.length, `game.js 有 ${Object.keys(who).length} 個函式讀效能模式，全部是畫圖或介面`, un)
    const other = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => /\.js$/.test(f) && !['game.js', 'xmas.js', 'news.js'].includes(f) && /\bQL\.|\.lowFx\b|E\.q\(\)|setOf\(\)\.q\b/.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')))
    ok(other.join() === 'wb.js,xmasboss.js', '其他檔案只有兩個世界王讀它（只用來簡化其他玩家的人影）', other)
}
if (!ONLY.length || ONLY.some((k) => k !== 'code')) {
    const srv = spawn(process.execPath, [path.join(ROOT, 'server.mjs'), String(WEB)], { stdio: 'ignore' }), prof = fs.mkdtempSync(path.join(os.tmpdir(), 'olp1p-')); let ch = null
    const guard = setTimeout(() => { console.error('逾時'); if (ch) ch.kill(); srv.kill(); process.exit(2) }, 600000)
    try {
        ch = await launch({ port: CDP, profile: prof, w: 844, h: 390 }); const c = await connect(CDP); await c.send('Page.enable')
        const vp = (w, h, d = 2, m = false) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: d, mobile: m }); await vp(844, 390)
        const ev = (x) => evaluate(c, x), until = async (x, ms = 60000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => 0)) return; await sleep(200) } throw new Error('等不到 ' + x) }
        await c.send('Page.navigate', { url: `http://localhost:${WEB}/index.html` })
        await until(`!!(window.__game && /Enter|進入城鎮/.test((document.getElementById('loading') || {}).textContent || ''))`)
        await ev(fs.readFileSync(path.join(ROOT, 'tools/test-p1-p-page.js'), 'utf8'))
        const shot = async (nm) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const s = await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 }); fs.writeFileSync(path.join(SHOTS, nm + '.jpg'), Buffer.from(s.data, 'base64')) }

        if (run('set')) {
            console.log('設定：舊存檔對應、自動、細項')
            const r = await ev(`(async () => { const P = P1P, g = P.g, QL = g.QL, o = {}
                const as = (set, ql) => { g.save.set = set; if (ql === undefined) localStorage.removeItem('ol-ql'); else localStorage.setItem('ol-ql', ql); g.qlReset(); g.OFX && (o._ = 0); return [g.setOf().q, QL.lvl, QL.mid, QL.lite, +g.DPR.toFixed(2), g.setOf().ofx, g.OFX.m].join() }
                o.none = as(null); o.auto = as({ q: 'auto', ofx: 'full' }); o.high = as({ q: 'high', ofx: 'full' }); o.fast = as({ q: 'fast', ofx: 'full' }); o.mid = as({ q: 'mid' }); o.junk = as({ q: 'zzz', ofx: 9 })
                o.lite = as({ q: 'high', ofx: 'lite' }); o.off = as({ q: 'mid', ofx: 'off' }); o.on = as({ q: 'fast', ofx: 'on' })
                o.dev3 = as({ q: 'auto' }, '3'); o.dev2 = as({ q: 'auto' }, '2'); o.dev1 = as({ q: 'auto' }, '1')
                o.keep = (g.save.set = { q: 'mid', ofx: 'off', joy: 7 }, g.setPut('q', 'high'), JSON.stringify([g.save.set.q, g.save.set.ofx, g.save.set.joy]))
                // 自動：連續太慢 → 高、中、低一檔一檔降，最低停在低；順了再升回來。手動選的檔不會自己動
                as({ q: 'auto' }); const S = []; const feed = (ms, sec) => { for (let i = 0; i < sec * 1000 / ms; i++) g.qlTick(ms) }
                for (let i = 0; i < 4; i++) { feed(30, 4.2); S.push(QL.lvl) } o.down = S.join(); o.follow = g.OFX.m; o.saved = localStorage.getItem('ol-ql')
                const P0 = performance.now.bind(performance); performance.now = () => P0() + 3600000; try { feed(16.7, 24) } finally { performance.now = P0 } o.up = QL.lvl
                as({ q: 'high' }); feed(40, 20); o.fixHigh = QL.lvl; as({ q: 'fast' }); feed(16, 40); o.fixLow = QL.lvl
                g.save.set = null; localStorage.removeItem('ol-ql'); g.qlReset(); return o })()`)
            ok(r.none === 'auto,0,false,false,2,auto,full' && r.auto === r.none && r.junk === r.none, '沒設定過／舊的「自動」／看不懂的值 → 自動，從高開始', [r.none, r.auto, r.junk])
            ok(r.high === 'high,0,false,false,2,auto,full', '舊的「高畫質」→ 高（解析度 2x、隊友特效完整）', r.high)
            ok(r.mid === 'mid,1,true,false,1.5,auto,lite', '中：1.5x、隊友特效簡化', r.mid)
            ok(r.fast === 'fast,2,true,true,1,auto,lite', '舊的「流暢」→ 低：1x、隊友特效簡化', r.fast)
            ok(/lite,lite$/.test(r.lite) && /off,off$/.test(r.off) && /on,full$/.test(r.on), '玩家自己選的隊友特效不被效能模式改掉（高＋簡化、中＋關閉、低＋完整）', [r.lite, r.off, r.on])
            ok(r.dev3.startsWith('auto,2') && r.dev2.startsWith('auto,2') && r.dev1.startsWith('auto,1'), '自動：這台裝置以前記住的等級照樣沿用（舊的 2、3 → 低）', [r.dev3, r.dev2, r.dev1])
            ok(r.keep === '["high","off",7]', '換效能模式只改效能模式，其他設定都不動', r.keep)
            ok(r.down === '1,2,2,2' && r.saved === '2' && r.follow === 'lite' && r.up < 2, '自動：太慢時高 → 中 → 低，順了再升回去；隊友特效跟著走', r)
            ok(r.fixHigh === 0 && r.fixLow === 2, '自己選的檔不會被自動改掉', [r.fixHigh, r.fixLow])
        }

        if (run('same')) {
            console.log('判定一致：同一場戰鬥（固定亂數、固定走位）用三檔各打一次，另外一次完全不畫')
            await ev(`P1P.open({ dg: 0, cls: 'mage' }).then(() => 1)`)
            for (const [dg, cls, boss, nm, sec] of [[0, 'knight', 2, '哥布林霸王', 12], [1, 'archer', 2, '巫妖王', 12], [1, 'paladin', 1, '墓穴小王', 12], [2, 'swordsman', 2, '墮落之王', 30], [3, 'mage', 2, '熔心巨人', 30], [3, 'archmage', 1, '凜冬獵首者', 12]]) {
                const r = await ev(`(async () => { const P = P1P, o = []; await P.open({ dg: ${dg}, cls: '${cls}', boss: ${boss} }); for (const m of ['high', 'mid', 'fast', null]) { P.mode(m || 'fast'); await P.open({ dg: ${dg}, cls: '${cls}', boss: ${boss}, gt: 200 }); const t = P.trap(); let s; try { s = P.sim({ sec: ${sec}, draw: !!m, watch: t.watch }) } finally { s = [s, t.off()] } o.push({ dg: s[0].dg.join(), end: s[0].end, dmg: s[0].dmg, hits: s[0].hits, kills: s[0].kills, boss: Math.round(s[0].boss), rd: s[1] }) } return o })()`)
                const same = r.every((x) => x.end === r[0].end && x.dg === r[0].dg)
                ok(same && r[0].hits > 0, `${nm}・${cls}：${sec} 秒逐秒的全部戰鬥狀態完全相同（受傷 ${r[0].hits} 次 ${Math.round(r[0].dmg)} 點、擊殺 ${r[0].kills}、王 −${r[0].boss}）`, r.map((x) => [x.end, x.dmg, x.hits, x.kills]))
                ok(r.every((x) => !x.rd.length), `${nm}：戰鬥更新期間沒有任何程式讀效能模式`, r.map((x) => x.rd))
            }
        }

        if (run('warn')) {
            console.log('預警：每一種形狀 × 顏色在三檔畫的內容相同')
            const r = await ev(`(async () => { const P = P1P, g = P.g, G = await P.open({ dg: 2, boss: 0 }), T = G.telegraphs, bad = [], px = []; let n = 0
                const SH = { 圓: null, 扇形: { k: 1, a: 0.4, w: 0.6 }, 直線: { k: 2, a: 0.25, len: 300, w: 34 }, 半場: { k: 2, a: 0.25, len: 700, w: 700, half: 1 }, 漩渦: { k: 3, len: 60, pt: 0.6 }, 法陣: { k: 4 }, 環形: { k: 5, ri: 70 }, 棋盤: { k: 6, n: 6, cw: 60, par: 0 }, 放射: { k: 7, n: 6, a: 0.2, len: 260, w: 22, ri: 30 }, 輻條: { k: 7, n: 5, a: 0.2, len: 240, w: 0.25, ri: 30, wedge: 1 } }
                for (const s in SH) for (const c of [0, 1, 2, 3, 4]) for (const u of [0, 0.5, 0.95]) {
                    const t = g.tgAdd(30, 10, 150, 2, c, Object.assign({}, SH[s], c === 4 ? { ig: 1 } : null)); t.t = 2 * u; n++
                    const d = P.digestInk(P.inkOf(t, T)), dot = (x) => /^fill\\|arc[-\\d.,]+,(\\d(\\.\\d)?),0,6\\.3\\|/.test(x) // 漩渦被吸進去的小光點（半徑 3.5 以下的裝飾）
                    if (!d.n[2] || d.missMid.length || d.extra.length || d.miss.some((x) => !(SH[s] && SH[s].k === 3 && dot(x)))) bad.push([s, c, u, d.n, d.miss.slice(0, 2), d.extra.slice(0, 2)])
                    if (u === 0.5 && (c === 0 || c === 1 || c === 4)) { const m = P.maskOf(t, T); px.push([s, c, m.n, m.mid, m.low]) }
                    T.splice(T.indexOf(t), 1)
                } return { n, bad, px } })()`)
            ok(!r.bad.length, `${r.n} 種組合（10 種形狀 × 5 種顏色 × 剛出現／一半／快爆）的線、填色、斜紋、進度在三檔逐筆相同`, r.bad)
            const lo = Math.min(...r.px.map((x) => Math.min(x[3], x[4]))); ok(lo >= 0.99 && r.px.every((x) => x[2].every((v) => v > 300)), `畫面像素：低、中和高互相涵蓋的預警範圍 ${(lo * 100).toFixed(1)}% 以上（容許邊緣 2 個像素）`, r.px.filter((x) => Math.min(x[3], x[4]) < 0.99))
            console.log('預警：實際打王時出現過的每一種預警、特效、投射物')
            const seen = await ev(`(async () => { const P = P1P, g = P.g, out = { tg: {}, fx: {}, es: {}, zero: [], bad: [] }
                for (const [dg, boss, df] of [[0, 1, 2], [0, 2, 2], [1, 1, 2], [1, 2, 2], [2, 1, 2], [2, 2, 2], [3, 1, 2], [3, 2, 2], [2, 2, 0], [3, 2, 1]]) {
                    P.mode('high'); await P.open({ dg, boss, df, gt: 120 }); g.Gx.boss.dmg = 1
                    P.sim({ sec: 45, hz: 30, walk: dg % 2, each: (G, el) => { if (el > 15 && el < 15.04) G.boss.hp = G.boss.maxHp * 0.62; if (el > 30 && el < 30.04) G.boss.hp = G.boss.maxHp * 0.25; if (G.boss.hp < G.boss.maxHp * 0.1) G.boss.hp = G.boss.maxHp * 0.2
                        for (const t of G.telegraphs) { const s = P.sigOf(t); if (Math.abs(t.x - G.p.x) > 500 || Math.abs(t.y - G.p.y) > 380) continue
                            if (t.t < 0.001 + 1 / 30 && !out.tg[s]) { const d = P.digestInk(P.inkOf(t, G.telegraphs)); out.tg[s] = { n: d.n, dg: G.dg.id }; if (!d.n[2] || d.miss.length || d.extra.length || d.missMid.length) out.bad.push([s, d.n, d.miss.slice(0, 2), d.extra.slice(0, 2)]) } }
                        for (const f of G.fx) { const s = f.type + (f.type === 'spr' ? ':' + f.key : '') + (f.od ? ':od' : ''); if (out.fx[s] || f.mir || f.t < f.life * 0.2 || f.type === 'kcine' || Math.abs(f.x - G.p.x) > 400 || Math.abs(f.y - G.p.y) > 300) continue; const d = P.digestInk(P.inkOf(f, G.fx)); if (!d.n[0]) continue; out.fx[s] = d.n; if (!d.n[2] || !d.n[1]) out.zero.push([s, d.n]) }
                        for (const e of G.eshots) { const s = e.type || 'arrow'; if (out.es[s] || Math.abs(e.x - G.p.x) > 400 || Math.abs(e.y - G.p.y) > 250) continue; const d = P.digestInk(P.inkOf(e, G.eshots)); if (!d.n[0]) continue; out.es[s] = d.n; if (d.miss.length || d.missMid.length) out.bad.push(['投射物 ' + s, d.n]) } } })
                } return out })()`)
            console.log('    預警（形狀／顏色／標記）：' + Object.keys(seen.tg).join('　')); console.log('    投射物：' + Object.keys(seen.es).join('　') + '　特效 ' + Object.keys(seen.fx).length + ' 種')
            ok(!seen.bad.length && Object.keys(seen.tg).length >= 12, `實戰的 ${Object.keys(seen.tg).length} 種預警：剛出現的第一幀，三檔就畫得完全一樣；敵方投射物也一樣`, seen.bad)
            ok(seen.zero.every((x) => x[0] === 'fvent:od'), `實戰的 ${Object.keys(seen.fx).length} 種地面與空中特效，低模式沒有整個消失的（只有熔爐噴發的火柱少一半）`, seen.zero)
        }

        if (run('big')) {
            console.log('團本、世界王、活動王的戰場')
            const shapes = `(() => { const P = P1P, g = P.g, G = g.Gx, T = G.telegraphs, bad = []; T.length = 0; G.p.x = G.p.y = 0; let n = 0; const st = g.gstate; g.setState('hold'); P.vt(performance.now())
                for (const [R, o] of [[120, null], [150, { k: 1, a: 0, w: 0.6 }], [60, { k: 2, a: 0.25, len: 420, w: 34 }], [150, { k: 5, ri: 80 }]]) for (const c of [0, 1, 4]) { const t = g.tgAdd(40, 30, R, 2, c, Object.assign({}, o, c === 4 && o ? { ig: 1 } : null)); t.t = 0.9; const d = P.digestInk(P.inkOf(t, T)); n++; if (!d.n[2] || d.miss.length || d.extra.length || d.missMid.length) bad.push([R, o, c, d.n, d.miss.slice(0, 1), d.extra.slice(0, 1)]); T.length = 0 }
                g.setState(st); return { n, bad } })()`
            const town = async () => { await ev(`(P1P.mode('high'), window.__game.enterTown(true), 1)`); await sleep(900) }
            await town(); await ev(`(async () => { const g = window.__game; for (const b of ['gobking']) await g.RAID.dbg.enter({ id: 'x', boss: b, key: 'k'.repeat(32), me: 0, el: 0, mem: [{ s: 0, n: '甲', c: 'knight', me: 1 }, { s: 1, n: '乙', c: 'mage' }] }); return 1 })()`)
            await until(`window.__game.Gx && window.__game.Gx.raid && window.__game.RAID.B`); await sleep(700); let r = await ev(shapes); ok(!r.bad.length, `團本：${r.n} 種預警三檔相同`, r.bad); await ev(`window.__game.RAID.stop() || 1`)
            for (const k of ['wb', 'xmas']) {
                const X = k === 'xmas'
                await town(); await ev(`(async () => { const g = window.__game, w = g.WBOSS, E = w.dbg.E; await w.art(); ${X ? 'if (w.xm) await w.xm.art();' : ''} await E.loadSet(E.wbSet()); w.W.next = { id: 'x', slot: 0, key: 'ab'.repeat(16), tin: 'a', tout: 'b', anchor: 'cd'.repeat(16), t0: Date.now() - 400000, gather: 300, intro: 25, now: Date.now()${X ? ', xm: 1' : ''} }; window.__go = E.wbGo(); return 1 })()`)
                await until(`window.__game.Gx && window.__game.Gx.wb`); await sleep(700)
                await ev(`(() => { const g = window.__game, w = g.WBOSS, M = ${X ? 'w.xm' : 'w'}, B = M.B; g.setState('hold'); M.dbg.take({ q: (B.S ? B.S.q : 0) + 1, t: B.t, st: 3, hp: 8e5, mx: 1e6, ht: 0, m: '', ev: [], pl: [], pt: [1000, 1000, 1000], bz: [40, 0, 100, 0], bn: 3, bl: [0, 0, 0, 0], b: [170, 150, 4, 0, 0, 1] }); return 1 })()`)
                r = await ev(shapes); ok(!r.bad.length, `${X ? '活動王' : '世界王'}：${r.n} 種預警三檔相同`, r.bad)
                if (!X) { // 旋轉噴火的預告與火焰（世界王自己畫的）：低模式（簡化其他玩家）時畫的內容相同
                    r = await ev(`(() => { const P = P1P, g = P.g, B = g.WBOSS.B, o = {}; B.R = 620; B.S.m = 'a'; for (const [nm, dt] of [['warn', 0.6], ['fire', -1.2]]) { const br = { x: 170, y: 150, t0: B.t + dt, warn: 1.8, dur: 4, a0: 2.4, a1: 2.4 + 6.28, w: 0.6, R: 420, spin: 1, resT: 0 }, got = [0, 1].map((low) => { B.low = low; P.mode(low ? 'fast' : 'high'); B.breath = br; const a = P.record(P.frameOf); B.breath = null; const b = P.record(P.frameOf); return P.minus(a, b) }); o[nm] = [got[0].length, got[1].length, P.near(got[0], got[1]).length, P.near(got[0], got[1]).slice(0, 3)] } B.low = 0; return o })()`)
                    ok(r.warn[0] > 0 && r.warn[2] === 0 && r.fire[0] > 0 && r.fire[2] === 0, '世界王：旋轉噴火的預告與火焰範圍，低模式一筆都沒有少', r)
                }
                await ev(`window.__game.WBOSS.stop() || 1`)
            }
        }

        if (run('step')) {
            console.log('畫面更新率與判定')
            const r = await ev(`(async () => { const P = P1P, g = P.g, o = { n: {}, roll: {}, tg: {}, blast: {} }; await P.open({ dg: 0, boss: 0 })
                for (const hz of [20, 30, 45, 60, 90, 120, 144]) {
                    const G = await P.open({ dg: 0, boss: 0, gt: 5 }), p = G.p, j = g.joy; let steps = 0, big = 0; const u = P.sealed(() => { // 翻滾距離、無敵時間、預警到爆炸的時間
                        G.spawnAcc = -1e9; j.on = true; j.ox = j.oy = 0; j.x = 46; j.y = 0; g.setState('play'); for (let i = 0; i < 3; i++) g.battleStep(1 / hz); p.dashCd = 0; const x0 = p.x, t0 = G.t; g.dash(); j.on = false; let t1 = 0, x1 = 0, hitAt = 0
                        const sp = Object.getOwnPropertyDescriptor(G, 't'); let gt = G.t, h0 = Infinity, tH = 0; h0 = -1; Object.defineProperty(G, 't', { configurable: true, get: () => gt, set: (v) => { if (!t1 && h0 > 0 && p.dashT <= 0) { t1 = gt - t0; x1 = p.x - x0 } if (!hitAt && p.hp < h0) hitAt = gt - tH; steps++; big = Math.max(big, v - gt); gt = v } })
                        g.hazard(p.x + 400, p.y, 900, 1, 7, {}); let el = 0, fr = 0; p.hp = p.maxHp; h0 = p.hp; tH = gt
                        while (el < 1.3) { g.battleStep(1 / hz); el += 1 / hz; fr++; }
                        Object.defineProperty(G, 't', { configurable: true, writable: true, enumerable: true, value: gt }); g.setState('freeze'); return { per: steps / fr, big, t1, x1, hitAt } })
                    o.n[hz] = [+u.per.toFixed(2), +(u.big * 1000).toFixed(2)]; o.roll[hz] = [Math.round(u.x1), Math.round(u.t1 * 1000)]; o.blast[hz] = Math.round(u.hitAt * 1000)
                } return o })()`)
            console.log('    每幀幾步／最大步長 ms：' + JSON.stringify(r.n)); console.log('    翻滾距離 px／無敵 ms：' + JSON.stringify(r.roll)); console.log('    1 秒預警實際爆炸 ms：' + JSON.stringify(r.blast))
            ok(Object.values(r.n).every((x) => x[1] <= 1000 / 55 + 0.01), '任何更新率的戰鬥步長都不超過 18.2 毫秒（20 FPS 切三步、30 FPS 切兩步）', r.n)
            ok(r.n[60][0] === 1 && r.n[120][0] === 1, '60 FPS 以上維持一幀一步（沒有多做事）', r.n)
            const R = Object.values(r.roll), spread = (a) => Math.max(...a) - Math.min(...a); ok(spread(R.map((x) => x[0])) <= 9 && spread(R.map((x) => x[1])) <= 20, '20～144 FPS 的翻滾距離差 9 px 以內、無敵時間差一步以內', r.roll)
            ok(spread(Object.values(r.blast)) <= 20, '預警到爆炸的時間差一個戰鬥步長以內', r.blast)
            const b = await ev(`(async () => { const P = P1P, g = P.g, G = await P.open({ dg: 0, boss: 0 }); let k = 0; const f = Object.getOwnPropertyDescriptor(G, 'lvlQueue'); G.lvlQueue = 1; G.p.dead = 0; g.setState('play'); const t0 = G.t; g.battleStep(0.05); const st = g.gstate, adv = G.t - t0; g.setState('play'); return { st, adv, sub: [g.SUB.i, g.SUB.n] } })()`)
            ok(b.st === 'levelup' && b.adv < 0.02 && b.sub.join() === '0,1', '升級選卡一出現，這一幀剩下的小步就不再推進', b)
        }

        if (run('ui')) {
            console.log('設定視窗')
            await ev(`(P1P.mode('auto'), window.__game.enterTown(true), window.__game.save.set = null, window.__game.save.ann = { p: new Proxy({}, { get: () => 1 }) }, window.__game.openSet(), 1)`); await sleep(400)
            for (const [nm, w, h, m] of [['desk', 1280, 720, false], ['port', 390, 844, true], ['land', 740, 360, true]]) {
                await vp(w, h, m ? 2 : 1, m); await sleep(350)
                for (const q of ['auto', 'fast', 'mid', 'high']) {
                    const r = await ev(`(() => { const b = document.querySelector('#setBody [data-q="${q}"]'); b.click(); const s = document.querySelector('#setBody .setq'), g = window.__game; s.scrollIntoView({ block: 'center' }); const box = document.querySelector('#setBody').getBoundingClientRect(), B = [...document.querySelectorAll('#setBody .setq button')].map((x) => x.getBoundingClientRect()); return { q: g.setOf().q, on: [...document.querySelectorAll('#setBody [data-q].on')].map((x) => x.textContent).join(), tx: [...document.querySelectorAll('#setBody [data-q]')].map((x) => x.textContent).join(), rows: document.querySelectorAll('#setBody .setq').length, out: B.filter((r) => r.right > box.right + 1 || r.left < box.left - 1).length, line: new Set(B.map((r) => Math.round(r.top))).size, wrap: B.filter((r) => r.height > 40).length } })()`)
                    if (q === 'mid' || nm === 'desk') ok(r.q === q && r.on === { auto: '自動', fast: '低', mid: '中', high: '高' }[q] && r.tx === '自動,低,中,高' && r.rows === 2 && !r.out && !r.wrap && r.line === 2, `${nm}：選「${r.on}」立刻套用；按鈕都在視窗內、沒有折行`, r)
                    if (q === 'mid') await shot('設定-' + nm)
                }
            }
        }
        c.ws && c.ws.close()
    } catch (e) { console.error(e); bad++ } finally { clearTimeout(guard); if (ch) ch.kill(); srv.kill() }
}
console.log(bad ? `失敗 ${bad}／${n} 項` : `全部通過（${n} 項）`)
process.exit(bad ? 1 : 0)
