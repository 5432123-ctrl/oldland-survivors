// v1.24.1 畫面測試（真正的遊戲用戶端＋PGlite，只連 localhost）：寒冷扣血、強化模式不自動切換、裝備鎖、批量合成。
//   node tools/test-gearsoul-ui.mjs [--port 位移] [--shots 資料夾]
// 沒涵蓋：手機實機的觸控手感；寒冷對各職業存活率的影響另用 sim-hunt-page.js 量。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep, ROOT } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 170), SHOTS = opt('shots', ''), PART = opt('part', '') // --part forge|fuse|cold：只跑一段（各給不同的 --port 可以同時跑）
const part = (k) => !PART || PART === k
let kill = () => { }, bad = 0, num = 0; const ok = (v, t, x) => { num++; console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SIZES = [[1024, 768, 'pc'], [740, 360, 'land'], [375, 812, 'port']]
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 500000 }); kill = k0
    const ev = (x) => evaluate(c, x), DB = `http://localhost:${54371 + O}`
    const sql = async (q) => (await fetch(DB + '/__sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) })).json()
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const size = async ([w, h]) => { await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1.5, mobile: w < 1000 }); await sleep(700) }
    const txt = (s) => ev(`(document.querySelector(${JSON.stringify(s)}) || {}).textContent || ''`)
    const click = (s) => ev(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true })()`)
    const idle = async () => { await sleep(250); await until(`!window.__game.FG.busy && !window.__game.ACCT.busy`, 15000); await sleep(150) }
    const fits = (win) => ev(`(() => { const r = document.querySelector(${JSON.stringify(win)}).getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 })()`)
    const uid = (await sql(`select user_id from public.saves limit 1`))[0].user_id
    await sql(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    await sql(`update public.game_config set v = v || '{"on":{"prod":"all","beta":"all"}}' where k = 'bless'`)
    await sql(`update public.game_config set v = '{"on":{"prod":"all","beta":"all"}}' where k = 'gearlock'`)
    await sql(`update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{pity,prod}', '"all"'), '{fz,prod}', v -> 'fz' -> 'beta') where k = 'tf'`)
    const C = await ev(`(() => { const I = window.OL_LOOT.CFG.items, G = window.OL_LOOT.GEAR; const p = (q, s) => Object.keys(G).find((k) => G[k].q === q && G[k].slot === s && !G[k].cls); return { blue: p(2, 'head') || p(2, 'ring') || p(2, 'belt'), blue2: p(2, 'foot') || p(2, 'legs'), purp: p(3, 'ring') || p(3, 'neck') || p(3, 'head') } })()`)
    const bag = [{ u: 9001, k: C.blue }, { u: 9002, k: C.blue2, e: 7 }, { u: 9003, k: 'stone', n: 500 }, { u: 9004, k: 'bstone', n: 200 }, { u: 9005, k: C.purp, e: 5 }]
    await sql(`update public.saves set rev = rev + 1, data = data || jsonb_build_object('gold', 900000, 'uid', 9100, 'bag', '${JSON.stringify([...bag, ...Array(43).fill(null)])}'::jsonb) where user_id = '${uid}'`)
    await sql(`insert into public.soul_bank (user_id, form, n, env) select '${uid}', t.key, 60 + 7 * (row_number() over (order by t.key))::int, 'prod' from jsonb_each((select v -> 'tf' -> 'forms' from public.game_config where k = 'loot')) t where (t.value ->> 'q')::int in (0, 1)`)
    await sql(`insert into public.tf_unlocks (user_id, form, env) select '${uid}', t.key, 'prod' from jsonb_each((select v -> 'tf' -> 'forms' from public.game_config where k = 'loot')) t where (t.value ->> 'q')::int in (0, 1)`)
    await sql(`insert into public.soul_pity (user_id, env, k, n) values ('${uid}', 'prod', 'f1', 17)`)
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
    await until(`window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(1000)
    await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); return 1 })()`); await until(`window.__game.gstate === 'town'`, 20000); await sleep(2500)
    await ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await size(SIZES[0])

    let a
    if (part('forge')) {
    console.log('強化模式')
    await ev(`window.__game.openForge()`); await sleep(1500)
    const F = () => ev(`(() => { const g = window.__game, B = document.querySelector('#forgeBody'), on = B.querySelector('.fmode .on'), e = B.querySelector('[data-enh]'), o = g.save.bag.find((x) => x && x.u === 9001); return { mode: g.FG.mode, on: on && on.dataset.fmode, enh: e && e.textContent, dis: e && e.disabled, e: o ? o.e || 0 : null, why: (B.querySelector('.fwarn') || {}).textContent, safe: !!B.querySelector('[data-safe]'), bs: g.save.bag.filter((x) => x && x.k === 'bstone').reduce((a, x) => a + x.n, 0) } })()`)
    await click('[data-f="b1"]'); await click('[data-fmode="b"]'); await sleep(200); a = await F(); ok(a.mode === 'b' && a.on === 'b' && /祝福強化到 \+8/.test(a.enh) && !a.dis, '+7 的裝備切到祝福強化', a)
    await click('[data-f="b0"]'); await sleep(200); a = await F(); ok(a.mode === 'b' && a.on === 'b', '改選 +0 的藍色裝備：仍然停在祝福強化（不會跳回一般）', a)
    ok(a.dis && /不能使用祝福/.test(a.enh) && /一般強化/.test(a.why) && !a.safe, '安定值內：按鈕停用並說明原因', a); for (const s of SIZES) { await size(s); ok(await fits('#forgeWin'), `強化視窗在畫面內（${s[2]}）`); await shot('forge-safe-' + s[2]) } await size(SIZES[0])
    await ev(`(() => { window.__game.renderForge(); return 1 })()`); a = await F(); const bs0 = a.bs
    await click('[data-fmode="n"]'); await sleep(150); a = await F(); ok(a.on === 'n' && !a.dis && a.safe, '玩家切換成一般強化：可以強化', a)
    for (let i = 0; i < 5; i++) { await click('[data-enh]'); await sleep(1100); await idle() } a = await F(); ok(a.e === 5 && a.mode === 'n' && a.on === 'n' && /強化到 \+6/.test(a.enh) && !/祝福/.test(a.enh), '一般強化到 +5：模式停在一般，不會自動切回祝福', a); ok(a.bs === bs0, '祝福強化石沒有被動用', [bs0, a.bs]); await shot('forge-5')
    console.log('裝備鎖')
    await click('[data-flock]'); await idle(); a = await ev(`(() => { const g = window.__game, o = g.save.bag.find((x) => x && x.u === 9001), B = document.querySelector('#forgeBody'); return { lk: o.lk, dis: B.querySelector('[data-enh]').disabled, t: B.querySelector('[data-enh]').textContent, w: (B.querySelector('.fwarn') || {}).textContent, ic: B.querySelectorAll('.fgrid .lki').length, btn: B.querySelector('[data-flock]').textContent } })()`)
    ok(a.lk === 1 && a.dis && /已上鎖/.test(a.t) && /不能強化/.test(a.w) && a.ic === 1 && /解鎖/.test(a.btn), '強化視窗上鎖：格子有鎖頭、強化停用、說明原因', a)
    a = (await sql(`select data -> 'bag' -> 0 as x from public.saves where user_id = '${uid}'`))[0].x; ok(a.lk === 1 && a.e === 5, '鎖存在伺服器的存檔', a)
    for (const s of SIZES) { await size(s); ok(await fits('#forgeWin'), `上鎖的強化視窗在畫面內（${s[2]}）`); await shot('forge-lock-' + s[2]) } await size(SIZES[0]); await click('#btnForgeClose'); await sleep(200)
    await ev(`window.__game.toggleGear('bag', true)`); await sleep(400); await click('#gearWrap .slot[data-k="b0"]'); await sleep(300)
    a = await txt('#tip'); ok(/已上鎖/.test(a) && /解鎖/.test(a), '背包說明：已上鎖與解鎖按鈕', a.slice(-160))
    for (const s of SIZES) { await size(s); await ev(`window.__game.renderGear && window.__game.renderGear()`); await click('#gearWrap .slot[data-k="b0"]'); await sleep(600); a = await ev(`(() => { const r = document.querySelector('#tip').getBoundingClientRect(), b = [...document.querySelectorAll('#tip .btn')].map((x) => Math.round(x.getBoundingClientRect().height)); return { in: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight + 1, b } })()`); ok(a.in && a.b.length === 2 && a.b.every((h) => h >= 30), `背包說明框與按鈕在畫面內（${s[2]}）`, a); await shot('bag-lock-' + s[2]); await sleep(450) } await size(SIZES[0])
    await click('#gearWrap .slot[data-k="b4"]'); await sleep(200); await click('#tip [data-lock]'); await idle(); a = await ev(`({ lk: window.__game.save.bag[4].lk, tip: document.querySelector('#tip').textContent, pin: document.querySelector('#tip').classList.contains('pin') })`); ok(a.lk === 1 && a.pin && /已上鎖/.test(a.tip), '背包裡上鎖：說明框留著並更新', a)
    await click('#tip [data-act]'); await sleep(1800); a = await ev(`Object.values(window.__game.save.eq).find((o) => o && o.u === 9005)`); ok(a && a.lk === 1, '上鎖的裝備可以穿上，鎖還在', a); await idle()
    await ev(`window.__game.toggleGear('bag', false)`)
    await ev(`window.__game.openGShop()`); await sleep(300); await click('[data-gtab="sell"]'); await sleep(200); await click('#gshopBody [data-gs="b0"]'); await sleep(200)
    a = await ev(`({ n: window.__game.GS.pick.length, say: document.querySelector('#gshopBody .fq').textContent, dim: document.querySelector('#gshopBody [data-gs="b0"]').classList.contains('noenh') })`); ok(a.n === 0 && /鎖/.test(a.say) && a.dim, '班洛：點上鎖的裝備不會選取、說明原因', a)
    await click('[data-gq="2"]'); await sleep(150); a = await ev(`window.__game.GS.pick`); ok(!a.includes(9001), '班洛快速選取：跳過上鎖的', a); await shot('shop-lock'); await click('#btnGShopClose')
    await ev(`window.__game.openDepot()`); await sleep(400); await click('#depot .slot[data-k="b0"]'); await sleep(200); a = await txt('#tip'); ok(/存入倉庫/.test(a) && /解鎖/.test(a), '倉庫視窗：存入與解鎖都在', a.slice(-80)); await click('#tip [data-wh]'); await idle(); await sleep(400)
    a = await ev(`window.__game.save.wh.find((o) => o.u === 9001)`); ok(a && a.lk === 1, '上鎖的裝備可以存倉庫', a); await shot('depot-lock'); await click('#depot .slot[data-k="w0"]'); await sleep(200); await click('#tip [data-lock]'); await idle(); a = await ev(`window.__game.save.wh.find((o) => o.u === 9001)`); ok(a && !a.lk, '在倉庫解鎖', a); await click('#btnDepotClose')

    }
    if (part('fuse')) {
    console.log('批量合成')
    await ev(`window.__game.openTf('fuse')`); await until(`!!window.__game.TFS.pv`, 15000); await sleep(1000); await click('[data-tft="fuse"]'); await sleep(300)
    const S = () => ev(`(() => { const g = window.__game, B = document.querySelector('#infoBody'), f = B.querySelector('[data-tfa="fuse"]'); return { t: (B.querySelector('.tfsm') || {}).textContent, od: (B.querySelector('.tfodds') || {}).textContent, pv: (B.querySelector('.sgpv') || {}).textContent, f: f && f.textContent, dis: f && f.disabled, tot: Object.values(g.TFS.fuse).reduce((a, b) => a + b, 0) } })()`)
    a = await S(); ok(/綠色 20%/.test(a.od) && !a.pv && a.dis, '白色：20%、沒有保底條、沒放材料不能按', a)
    await click('[data-tfa="auto"]'); await sleep(150); a = await S(); const wtot = a.tot; ok(a.tot > 4 && a.tot % 4 === 0 && a.tot <= 400 && !a.dis && new RegExp(`合成 ${a.tot / 4} 次`).test(a.f), '自動放入：放到最多的 4 的倍數', a)
    await click('[data-tfa="clr"]'); await click('[data-tfs="1"]'); for (let i = 0; i < 3; i++) await click('#infoBody [data-tfp]'); a = await S(); ok(a.tot === 3 && a.dis && /還差 1 個/.test(a.t), '手動 ＋1 三次：還差 1 個、不能合成', a)
    await click('[data-tfs="4"]'); await click('#infoBody [data-tfp]'); a = await S(); ok(a.tot === 7 && a.dis, '手動 ＋4：7 個'); await click('[data-tfs="1"]'); await click('#infoBody [data-tfp]'); a = await S(); ok(a.tot === 8 && !a.dis && /合成 2 次/.test(a.t) && /200/.test(a.t), '8 個：合成 2 次、◉ 200', a)
    await click('[data-tfs="x"]'); await click('#infoBody [data-tfp]'); a = await S(); ok(a.tot === 0, '取出'); await click('[data-tfs="a"]'); await click('#infoBody [data-tfp]'); a = await S(); ok(a.tot > 40, '全部放入', a)
    await click('[data-tfq="1"]'); await sleep(150); await click('[data-tfa="auto"]'); await sleep(150); a = await S(); ok(/藍色 12%/.test(a.od) && /17 \/ 20/.test(a.pv) && /第 3 次以內必定晉升/.test(a.pv), '綠色：12%、保底沿用 17／20、提示這一批第 3 次以內必定晉升', a)
    for (const s of SIZES) { await size(s); await ev(`window.__game.tfRender()`); await sleep(300); a = await ev(`(() => { const B = document.querySelector('#infoBody'); return { over: [...B.querySelectorAll('.tfgrid .tfc, .tfst .fbtn, .tfbtn .btn, .tfsm, .sgpv')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1) }).length } })()`); ok(a.over === 0, `融合分頁沒有超出畫面（${s[2]}）`, a); await shot('fuse-' + s[2]); await ev(`document.querySelector('[data-tfa="fuse"]').scrollIntoView({ block: 'center' })`); await sleep(150); await shot('fuse-btn-' + s[2]) } await size(SIZES[0]); await ev(`window.__game.tfRender()`)
    const g0 = await ev(`({ gold: window.__game.save.gold, tot: Object.values(window.__game.TFS.fuse).reduce((a, b) => a + b, 0) })`)
    await click('[data-tfa="fuse"]'); await sleep(900); await shot('fuse-charge'); await click('[data-tfa="skip"]'); await until(`window.__game.ALT.ph === 'done' && !window.__game.TFS.busy`, 30000); await sleep(500)
    a = await ev(`(() => { const g = window.__game, B = document.querySelector('#infoBody'); return { bat: g.ALT.bat, sum: g.ALT.res.reduce((a, x) => a + x.n, 0), q: g.ALT.res.map((x) => g.soulQ(x.f)), up: B.querySelector('.sgup').textContent, head: B.querySelector('.sghead').textContent, gold: g.save.gold, cells: B.querySelectorAll('.sggrid .sgc').length } })()`)
    ok(a.bat.n === g0.tot / 4 && a.sum === a.bat.n && a.bat.up >= 1 && /批量合成的結果/.test(a.head) && a.gold === g0.gold - a.bat.n * 300, '結果彙總：次數、晉升數、金幣都正確', a); ok(a.q.every((q, i) => !i || a.q[i - 1] >= q), '結果依品質排序，最好的在最前面', a.q)
    for (const s of SIZES) { await size(s); await ev(`window.__game.tfRender()`); await sleep(500); ok(await ev(`(() => { const r = document.querySelector('.sgres').getBoundingClientRect(), b = document.querySelector('[data-tfa="again"]'); b.scrollIntoView({ block: 'end' }); const q = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && q.bottom <= innerHeight + 1 })()`), `結果面板與返回按鈕在畫面內（${s[2]}）`); await ev(`document.querySelector('.sgres').scrollTop = 0`); await shot('fuse-res-' + s[2]) } await size(SIZES[0])
    await click('[data-tfa="again"]'); await sleep(300); await click('[data-tfq="0"]'); await sleep(150); await ev(`document.querySelector('[data-tfqf="0"]').click()`); await sleep(1500); await idle(); await click('[data-tfa="auto"]'); await sleep(200); await click('[data-tfa="fuse"]'); await until(`!window.__game.TFS.busy && !!window.__game.TFS.last`, 20000); await sleep(400)
    a = await ev(`(() => { const g = window.__game, B = document.querySelector('.tfres.bat'); return { ph: g.ALT.ph, t: B && B.textContent, n: g.TFS.last.bat && g.TFS.last.bat.n } })()`); ok(a.ph === 'idle' && a.n === wtot / 4 && /合成/.test(a.t), '快速融合：批量結果直接列在分頁上，不播演出', a); for (const s of SIZES) { await size(s); await ev(`(() => { window.__game.tfRender(); document.querySelector('.tfres.bat').scrollIntoView({ block: 'end' }) })()`); await sleep(250); await shot('fuse-quick-' + s[2]) } await size(SIZES[0])
    await click('[data-tft="sum"]'); await sleep(200); await click('[data-tfa="odds"]'); await sleep(200); a = await txt('.sgodds'); ok(/綠色 20%/.test(a) && /藍色 12%/.test(a) && /紫色 11%/.test(a) && /紅色 10%/.test(a) && (a.match(/20 次內必定晉升/g) || []).length === 3 && /沒有保底/.test(a) && /批量合成/.test(a), '機率公開：新的晉升率、三階 20 次保底、白色沒有保底、批量說明', a.slice(-500)); await ev(`document.querySelector('.sgodds').scrollIntoView({ block: 'end' })`); await shot('odds')
    await ev(`document.querySelector('#btnInfoClose').click()`).catch(() => 0)

    }
    if (part('cold')) {
    console.log('寒冷')
    await c.send('Runtime.evaluate', { expression: fs.readFileSync(path.join(ROOT, 'tools/sim-hunt-page.js'), 'utf8') })
    const cold = (hunt, extra = '') => ev(`(async () => {
        const g = window.__game, H = g.HUNT, tick = (ms) => new Promise((r) => setTimeout(r, ms)); g.ACCT.firsts = g.ACCT.firsts || new Set(); for (const d of g.DUNGEONS) for (let j = 0; j < 3; j++) g.ACCT.firsts.add(d.id + '@' + j)
        if (g.gstate !== 'town') { g.enterTown(true); await tick(400) }
        g.start(3, 0); for (let i = 0; i < 200 && g.gstate !== 'play'; i++) await tick(100)
        const G = g.G, p = G.p; G.run = { srv: false, id: null, sk: '', q: Promise.resolve(), void: true, trial: true, dg: G.dg.id, df: 0, hunt: ${hunt ? 1 : 0} }
        p.maxHp = p.hp = 1000; p.regen = 0; if (${hunt}) { Object.assign(H.HN, { on: true, ai: true, run: null, runSecs: 0, t0: Date.now() }); H._drive('bal') }
        const out = { c4: !!G.c4, n: [], hp: [] }; ${extra}
        const step = (sec, fr, warm) => { const h = p.hp, n0 = G.stat ? G.stat.coldN | 0 : 0, d0 = G.stat ? G.stat.coldD | 0 : 0; for (let t = 0; t < sec; t += 1 / 60) { G.enemies.length = 0; G.telegraphs.length = 0; p.god = 0; p.dashT = 0; if (fr != null && !(G.c4.frT > 0)) G.c4.fr = fr; if (warm) { G.c4.fr = 0 } g.update(1 / 60); if (g.gstate !== 'play') g.setState('play') } return { n: (G.stat.coldN | 0) - n0, d: (G.stat.coldD | 0) - d0, dh: Math.round(h - p.hp) } }
        out.warm = step(3, 20); out.chill = step(5.05, 60); out.back = step(2, 10); out.bite = step(2.5, 101); out.hunt = !!H.HN.on; out.fr = G.c4.frT
        out.sh = (() => { p.shield = true; G.c4.frT = 0; const r = step(2.05, 60); return { keep: p.shield, ...r } })(); p.shield = false
        p.hp = 5; G.c4.frT = 0; G.jn = {}; step(1.5, 60); out.dead = !!p.dead || p.hp <= 0
        Object.assign(H.HN, { on: false, ai: false, run: null }); return out })()`)
    for (const h of [false, true]) {
        a = await cold(h); const w = h ? '自動狩獵' : '手動戰鬥'
        ok(a.c4 && a.hunt === h && a.warm.n === 0, `${w}：寒氣未滿一半不扣血`, a); ok(a.chill.n === 5 && a.chill.d === 40, `${w}：冷顫 5 秒扣 5 次、每次 0.8%（共 40／1000）`, a.chill); ok(a.back.n === 0, `${w}：取暖後停止扣血`, a.back)
        ok(a.bite.n >= 4 && a.bite.n <= 6 && a.bite.d === a.bite.n * 15, `${w}：凍傷每 0.5 秒扣 1.5%`, a.bite); ok(a.sh.keep && a.sh.n === 2, `${w}：魔力護盾不會被寒冷消耗，也擋不掉`, a.sh); ok(a.dead, `${w}：生命歸零會倒下`)
    }
    }
    a = await ev(`window.__errs`); ok(a.length === 0, '沒有程式錯誤', a)
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `\n✗ ${bad} 項失敗` : `\n全部通過（${num} 項）`); process.exit(bad ? 1 : 0)
