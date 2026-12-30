// 招魂保底・融合保底・招魂卷軸的畫面測試：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。
//   node tools/test-soulpity-ui.mjs [--port 位移] [--shots 資料夾]
// 進度條與剩餘次數、卷軸持有數、確認視窗列出實際消耗、結果的「保底獲得」、融合保底、機率公開的說明；電腦與手機尺寸各看一次。
// 沒涵蓋：手機實機的觸控手感、Beta 測試錢包的實際扣款（伺服器測試 test-soulpity.mjs 有）。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 150), SHOTS = opt('shots', '')
let kill = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 400000 }); kill = k0
    const ev = (x) => evaluate(c, x), DB = `http://localhost:${54371 + O}`
    const sql = async (q) => (await fetch(DB + '/__sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) })).json()
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const txt = (s) => ev(`(document.querySelector(${JSON.stringify(s)}) || {}).textContent || ''`)
    const click = (s) => ev(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true })()`)
    const done = () => until(`window.__game.ALT.ph === 'done' && !window.__game.TFS.busy`, 30000)
    await ev(`(() => { window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    // 這一站開放招魂、保底與卷軸；給金幣、鑽石、卷軸（背包道具）、接近保底的進度、可以融合的魂魄
    const uid = (await sql(`select user_id from public.saves limit 1`))[0].user_id
    await sql(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{pity,prod}', '"all"') where k = 'tf'`)
    await sql(`update public.game_config set v = jsonb_set(jsonb_set(jsonb_set(jsonb_set(v, '{items,sscn}', '{"q":2}'), '{items,ssch}', '{"q":3}'), '{stack,sscn}', '999'), '{stack,ssch}', '999') where k = 'loot'`)
    await sql(`update public.game_config set v = jsonb_set(jsonb_set(v, '{tf,sum,n,p}', '[85.5,14.5,0]'), '{tf,sum,h,p}', '[70,30,0,0,0]') where k = 'loot'`) // 藍色以上的自然機率歸零：出現藍、紫只可能是保底（否則提前抽中會讓進度歸零，測試偶爾失敗）
    await ev(`(async () => { const g = window.__game; for (let i = 0; i < 40 && (g.ACCT.dirty || g.ACCT.busy); i++) { g.cloudPush && g.cloudPush(); await new Promise((r) => setTimeout(r, 250)) } return 1 })()`).catch(() => 0)
    await sleep(1500)
    await sql(`update public.saves set rev = rev + 1, data = data || jsonb_build_object('gold', 500000, 'dia', 3000, 'bag', jsonb_set(jsonb_set(data -> 'bag', '{0}', '{"u":9001,"k":"sscn","n":3}'), '{1}', '{"u":9002,"k":"ssch","n":14}')) where user_id = '${uid}'`)
    await sql(`insert into public.soul_pity (user_id, env, k, n) values ('${uid}', 'prod', 'n2', 297), ('${uid}', 'prod', 'h2', 28), ('${uid}', 'prod', 'h3', 395), ('${uid}', 'prod', 'f0', 9)`)
    await sql(`insert into public.soul_bank (user_id, form, n, env) select '${uid}', t.key, 8, 'prod' from jsonb_each((select v -> 'tf' -> 'forms' from public.game_config where k = 'loot')) t where (t.value ->> 'q')::int = 0 limit 1`)
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
    await until(`window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(1000)
    await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); return 1 })()`); await until(`window.__game.gstate === 'town'`, 20000); await sleep(2500)
    let a = await ev(`(() => { const g = window.__game; g.Q.dlg = false; return { gold: g.save.gold, dia: g.save.dia, n: g.save.bag.filter((o) => o && o.k === 'sscn').map((o) => o.n), h: g.save.bag.filter((o) => o && o.k === 'ssch').map((o) => o.n) } })()`)
    ok(a.gold === 500000 && a.n[0] === 3 && a.h[0] === 14, '存檔載入：金幣、鑽石與兩種卷軸在背包', a)
    await ev(`window.__game.openTf('sum')`); await until(`!!document.querySelector('#infoBody .sgpv') && !!window.__game.TFS.pv`, 15000); await sleep(1200)
    console.log('招魂分頁')
    a = await ev(`(() => { const B = document.querySelector('#infoBody'); return { bars: [...B.querySelectorAll('.sgpv')].map((e) => e.textContent.replace(/\\s+/g, ' ')), my: B.querySelector('.tfmy').textContent, btn: [...B.querySelectorAll('[data-sg]')].map((e) => e.dataset.sg + ':' + e.textContent.replace(/\\s+/g, ' ')) } })()`)
    ok(a.bars.length === 3 && /藍色魂魄保底.*297 \/ 300.*再 3 次內必定獲得/.test(a.bars[0]) && /藍色以上魂魄保底.*28 \/ 30.*再 2 次/.test(a.bars[1]) && /紫色以上魂魄保底.*395 \/ 400.*再 5 次/.test(a.bars[2]), '三條保底進度條：累積次數與剩餘次數', a.bars)
    ok(/普通卷軸 ×3/.test(a.my) && /高級卷軸 ×14/.test(a.my), '招魂師介面顯示兩種卷軸的持有數', a.my)
    ok(a.btn.length === 4 && /n1:招魂.*卷軸 ×1$/.test(a.btn[0]) && /n10:十連招魂.*卷軸 ×3 ＋ ◉ 70,000/.test(a.btn[1]) && /h1:.*卷軸 ×1/.test(a.btn[2]) && /h10:.*卷軸 ×10$/.test(a.btn[3]), '按鈕寫明這一次實際消耗（卷軸優先、不足才收錢）', a.btn)
    await shot('pc-sum')
    // 高級十連：確認視窗 → 結果
    await click('[data-sg="h10"]'); await sleep(300)
    a = await txt('.sgcf'); ok(/高級招魂・十連/.test(a) && /高級招魂卷軸−10張持有14/.test(a.replace(/\s+/g, '')) && /鑽石不扣/.test(a.replace(/\s+/g, '')), '確認視窗列出卷軸、鑽石、金幣的實際消耗', a)
    await shot('pc-confirm'); await click('[data-tfa="cfno"]'); await sleep(200); ok(!(await txt('.sgcf')), '取消：關閉確認視窗、不招魂')
    await click('[data-sg="h10"]'); await sleep(200); await click('[data-tfa="cfok"]'); await sleep(300); await click('[data-tfa="skip"]'); await done(); await sleep(400)
    a = await ev(`(() => { const g = window.__game, B = document.querySelector('#infoBody'); return { res: g.ALT.res.map((x) => [x.q === undefined ? null : x.q, x.pity ? 1 : 0, x.f]), tags: B.querySelectorAll('.sgc s').length, use: (B.querySelector('.sguse') || {}).textContent, h: g.save.bag.filter((o) => o && o.k === 'ssch').map((o) => o.n), dia: g.save.dia, pv: g.TFS.pv.n } })()`)
    ok(a.res[1][1] === 1 && a.res[4][1] === 1 && a.tags >= 2, '十連結果：第 2 抽（藍保底）與第 5 抽（紫保底）標示「保底」', a.res)
    ok(/高級招魂卷軸 ×10/.test(a.use) && !/鑽石/.test(a.use) && a.h[0] === 4 && a.dia === 3000, '結果列出本次消耗；背包卷軸 14 → 4、鑽石不動', a)
    await ev(`(() => { const g = window.__game; g.ALT.pick = 4; g.tfRender(); return 1 })()`); await sleep(300); ok(/保底獲得/.test(await txt('.sgdet')), '選到保底的魂魄：詳細資料標示「保底獲得」'); await shot('pc-result')
    await click('[data-tfa="again"]'); await sleep(300)
    await click('[data-sg="h10"]'); await sleep(200); a = (await txt('.sgcf')).replace(/\s+/g, ''); ok(/高級招魂卷軸−4張持有4/.test(a) && /鑽石−600持有3,000/.test(a), '卷軸不足的十連：確認視窗列出 4 張卷軸＋ 600 鑽石', a); await shot('pc-confirm-mix')
    await click('[data-tfa="cfok"]'); await sleep(300); await click('[data-tfa="skip"]'); await done(); a = await ev(`(() => { const g = window.__game; return { dia: g.save.dia, use: document.querySelector('.sguse').textContent, h: g.save.bag.filter((o) => o && o.k === 'ssch').length } })()`)
    ok(a.dia === 2400 && /高級招魂卷軸 ×4、鑽石 600/.test(a.use) && a.h === 0, '實際扣除：4 張卷軸＋ 600 鑽石', a); await click('[data-tfa="again"]'); await sleep(300)
    // 普通招魂：單抽不另外確認；第 3 抽觸發保底
    let last = null; for (let i = 0; i < 3; i++) { await click('[data-sg="n1"]'); await sleep(250); if (await txt('.sgcf')) { ok(false, '普通單抽不該跳確認視窗'); break } await click('[data-tfa="skip"]'); await done(); last = await ev(`(() => { const g = window.__game; return { r: g.ALT.res[0], gold: g.save.gold, n: g.save.bag.filter((o) => o && o.k === 'sscn').length, det: document.querySelector('.sgdet').textContent } })()`); await click('[data-tfa="again"]'); await sleep(250) }
    ok(last && last.r.pity && /保底獲得/.test(last.det) && last.gold === 500000 && last.n === 0, '普通招魂第 300 次：藍魂保底獲得（3 張卷軸折抵、金幣不動）', last)
    a = await ev(`[...document.querySelectorAll('#infoBody .sgpv')].map((e) => e.textContent.replace(/\\s+/g, ' '))`); ok(/0 \/ 300/.test(a[0]), '保底後進度條歸零', a)
    await click('[data-sg="n10"]'); await sleep(200); a = (await txt('.sgcf')).replace(/\s+/g, ''); ok(/普通招魂・十連/.test(a) && /普通招魂卷軸不使用持有0/.test(a) && /金幣−100,000/.test(a), '普通十連（沒有卷軸）：確認視窗列出金幣 100,000', a); await click('[data-tfa="cfno"]')
    await click('[data-tfa="odds"]'); await sleep(300); a = await txt('.sgodds'); ok(/300 次內必得藍色魂魄/.test(a) && /30 次內必得藍色以上魂魄/.test(a) && /400 次內必得紫色以上魂魄/.test(a) && /60 次內必定晉升/.test(a) && /紅色魂魄沒有招魂保底/.test(a) && !/沒有保底。/.test(a), '機率公開：列出各項保底與卷軸說明', a.slice(0, 200))
    await ev(`document.querySelector('.sgodds').scrollIntoView()`); await shot('pc-odds'); await click('[data-tfa="odds"]')
    // 融合保底
    console.log('融合分頁')
    await sql(`update public.game_config set v = jsonb_set(v, '{tf,fuse,up}', '[0,0,0,0]') where k = 'loot'`) // 晉升率歸零：第 10 次只可能是保底
    await click('[data-tft="fuse"]'); await sleep(400); a = (await txt('#infoBody .sgpv')).replace(/\s+/g, ' '); ok(/白色 → 綠色 晉升保底.*9 \/ 10.*下一次必定晉升/.test(a), '融合分頁：這一階的保底進度條', a); await shot('pc-fuse')
    await click('[data-tfa="auto"]'); await sleep(200); await click('[data-tfa="fuse"]'); await sleep(400); await click('[data-tfa="skip"]'); await done(); await sleep(300)
    a = await ev(`(() => { const g = window.__game; return { up: g.ALT.up, r: g.ALT.res[0], t: document.querySelector('.sgup').textContent, det: document.querySelector('.sgdet').textContent } })()`)
    ok(a.up && a.r.pity && /保底晉升/.test(a.t) && /保底獲得/.test(a.det), '融合第 10 次：保底晉升並標示', a); await shot('pc-fuse-result'); await click('[data-tfa="again"]'); await sleep(300)
    a = (await txt('#infoBody .sgpv')).replace(/\s+/g, ' '); ok(/0 \/ 10/.test(a), '融合保底後歸零', a)
    // 手機尺寸
    console.log('手機尺寸')
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await sleep(800)
    await sql(`update public.saves set rev = rev + 1, data = jsonb_set(data, '{bag,1}', '{"u":9003,"k":"ssch","n":6}') where user_id = '${uid}'`)
    await click('[data-tft="sum"]'); await sleep(600)
    a = await ev(`(() => { const B = document.querySelector('#infoBody'), W = innerWidth; const over = [...B.querySelectorAll('.sgpv, .sgopt, .sgopt .btn, .tfmy')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > W + 1 || r.left < -1) }).length; return { over, bars: B.querySelectorAll('.sgpv').length, sw: document.documentElement.scrollWidth, W } })()`)
    ok(a.over === 0 && a.bars === 3, '手機直向：進度條與按鈕都在畫面內', a); await shot('m-sum')
    await ev(`document.querySelector('.sgside').scrollIntoView()`); await sleep(200); await shot('m-sum2')
    await click('[data-sg="h10"]'); await sleep(300); a = await ev(`(() => { const r = document.querySelector('.sgcfb').getBoundingClientRect(), b = document.querySelector('[data-tfa="cfok"]').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, bh: b.height, W: innerWidth, H: innerHeight } })()`)
    ok(a.l >= 0 && a.r <= a.W && a.t >= 0 && a.b <= a.H && a.bh >= 36, '手機直向：確認視窗完整在畫面內、按鈕夠大', a); await shot('m-confirm'); await click('[data-tfa="cfno"]')
    await c.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true }); await sleep(800); await ev(`window.__game.tfRender()`); await sleep(400)
    a = await ev(`(() => { const B = document.querySelector('#infoBody'); return { bars: [...B.querySelectorAll('.sgpv')].filter((e) => e.getBoundingClientRect().width > 40).length } })()`); ok(a.bars === 3, '手機橫向：進度條有顯示', a); await shot('m-land')
    await click('[data-sg="n10"]'); await sleep(300); a = await ev(`(() => { const r = document.querySelector('.sgcfb').getBoundingClientRect(); return { t: r.top, b: r.bottom, H: innerHeight } })()`); ok(a.t >= 0 && a.b <= a.H + 1, '手機橫向：確認視窗完整在畫面內', a); await shot('m-land-confirm'); await click('[data-tfa="cfno"]')
    a = await ev(`window.__errs`); ok(a.length === 0, '沒有程式錯誤', a)
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `\n✗ ${bad} 項失敗` : '\n全部通過'); process.exit(bad ? 1 : 0)
