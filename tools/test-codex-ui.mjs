// 典藏錄（T-CODEX）畫面測試（真正的遊戲用戶端＋PGlite，只連 localhost）：入口 NPC、三種尺寸的版面、登錄流程與確認、能力生效、階級晉升、魂魄分冊、招魂師簡化。
//   node tools/test-codex-ui.mjs [--port 位移] [--shots 資料夾]
// 這裡走的是正式站的路徑（消耗背包裡的裝備）；Beta 測試裝備的路徑在 tools/test-codex.mjs。沒涵蓋：手機實機的觸控手感。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 190), SHOTS = opt('shots', '')
let kill = () => { }, bad = 0, num = 0; const ok = (v, t, x) => { num++; console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SIZES = [[1024, 768, 'pc'], [740, 360, 'land'], [375, 812, 'port']]
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 500000 }); kill = k0
    const ev = (x) => evaluate(c, x), DB = `http://localhost:${54371 + O}`
    const sql = async (q) => (await fetch(DB + '/__sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) })).json()
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const size = async ([w, h]) => { await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1.5, mobile: w < 1000 }); await sleep(700) }
    const click = (s) => ev(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true })()`)
    const idle = async () => { await sleep(250); await until(`!window.__game.CODEX.C.busy && !window.__game.ACCT.busy`, 15000); await sleep(200) }
    const fits = () => ev(`(() => { const r = document.querySelector('#cxW .cx').getBoundingClientRect(); return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 })()`)
    const noX = () => ev(`(() => { const e = document.querySelector('#cxW .cls'); return e.scrollWidth <= e.clientWidth + 1 })()`)
    const uid = (await sql(`select user_id from public.saves limit 1`))[0].user_id
    await sql(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    await sql(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'codex'`)
    await sql(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'tf'`)
    const bag = [{ u: 9001, k: 'w_sword1' }, { u: 9002, k: 'w_staff1', lk: 1 }, { u: 9003, k: 'w_bow1' }, { u: 9004, k: 'w_blade1', e: 3 }, { u: 9005, k: 'w_sword1', e: 6 }, { u: 9006, k: 'w_sword1', e: 2 },
        ...['w_head1', 'w_body1', 'w_hand1', 'w_legs1', 'w_foot1', 'w_belt1'].map((k, i) => ({ u: 9010 + i, k })), { u: 9020, k: 'w_sword2' }, { u: 9021, k: 'w_staff2' },
        { u: 9030, k: 'g_sword2' }, { u: 9031, k: 'g_sword2', e: 7 }, { u: 9032, k: 'g_sword3' }, { u: 9033, k: 'g_sword4', e: 2 }, { u: 9034, k: 'g_head1' }, { u: 9035, k: 'c_ring3' }, { u: 9036, k: 'stone', n: 40 }]
    await sql(`update public.saves set rev = rev + 1, data = data || jsonb_build_object('gold', 90000, 'uid', 9100, 'bag', '${JSON.stringify([...bag, ...Array(48 - bag.length).fill(null)])}'::jsonb) where user_id = '${uid}'`)
    await sql(`insert into public.tf_unlocks (user_id, form, env) select '${uid}', t.key, 'prod' from jsonb_each((select v -> 'tf' -> 'forms' from public.game_config where k = 'loot')) t where (t.value ->> 'q')::int in (0, 1)`)
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
    await until(`window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(1000)
    await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); return 1 })()`); await until(`window.__game.gstate === 'town'`, 20000); await sleep(2500)
    await ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await size(SIZES[0])
    await until(`window.__game.CODEX && window.__game.CODEX.on()`, 15000)

    console.log('入口與能力')
    let a = await ev(`(() => { const g = window.__game, n = g.NPCS.find((x) => x.id === 'codex'); return { npc: !!n, on: n && n.on(), act: n && n.act, ready: g.CODEX.ready(), hp: g.gearTotal().st.hp || 0 } })()`)
    ok(a.npc && a.on && a.ready && /有藏品可以登錄/.test(a.act), '典藏官出現在村莊，背包有可以登錄的裝備時互動鈕會提示', a)
    const hp0 = a.hp
    a = await ev(`(() => { const g = window.__game, n = g.NPCS.find((x) => x.id === 'codex'), m = g.TOWN_OBJ && g.TOWN_OBJ.find((o) => o.img === 'museum'); return { n: [n.x, n.y], m: m ? [m.x, m.y, m.t.r] : null } })()`)
    ok(a.m && Math.hypot(a.n[0] - a.m[0], a.n[1] - a.m[1]) > a.m[2] + 14 && Math.hypot(a.n[0] - a.m[0], a.n[1] - a.m[1]) < 150, '典藏官站在典藏館門口（職業公會右邊那棟），沒有卡在建築的阻擋範圍裡', a)
    // 走到典藏官旁邊截一張村莊畫面
    await ev(`(() => { const g = window.__game; g.T.p.x = 600; g.T.p.y = 330; return 1 })()`); await sleep(1200); await shot('01-town-npc')
    await ev(`window.__game.CODEX.open()`); await sleep(900)
    a = await ev(`(() => { const w = document.querySelector('#cxW'); return { vol: window.__game.CODEX.C.vol, vols: w.querySelectorAll('.cv').length, rdy: w.querySelectorAll('.slot.rdy').length, dots: [...w.querySelectorAll('.cv u')].map((x) => x.textContent), sets: w.querySelectorAll('.cs').length } })()`)
    ok(a.vol === 'base' && a.vols === 6 && a.sets === 7 && a.rdy >= 10, '打開典藏錄：六個分冊（五章＋魂魄），自動翻到有東西可以登錄的那一冊，可登錄的格子會發光', a)
    for (const S of SIZES) { await size(S); ok(await fits() && await noX(), `${S[2]}（${S[0]}×${S[1]}）：視窗不超出畫面、陳列架不用左右捲`); await shot('02-book-' + S[2]) }
    await size(SIZES[0])

    console.log('登錄流程')
    await click('#cxW [data-s="b1:1"]'); await sleep(300)
    a = await ev(`(() => { const d = document.querySelector('#cxW .cdt'); return { txt: d.textContent, reg: d.querySelector('[data-a=reg]').disabled, cc: d.querySelectorAll('.cc').length } })()`)
    ok(/已上鎖/.test(a.txt) && a.reg && a.cc === 1, '上鎖的裝備：列出來但不能選，登錄鍵不能按', a)
    await click('#cxW [data-s="b5:0"]'); await sleep(300)
    a = await ev(`(() => { const d = document.querySelector('#cxW .cdt'); return { txt: d.textContent, n: d.querySelectorAll('.cc').length, no: d.querySelectorAll('.cc.no').length, on: { c: ((d.querySelector('.cc.on') || {}).dataset || {}).c } } })()`)
    ok(a.n === 3 && a.no === 2 && a.on && a.on.c === '9005' && /強化不足/.test(a.txt) && /葛倫/.test(a.txt), '需要 +6 的格子：三把木劍只有 +6 的能選，其餘標示強化不足，並提示去找葛倫強化', a)
    await click('#cxW [data-s="b1:0"]'); await sleep(300)
    a = await ev(`(() => { const d = document.querySelector('#cxW .cdt'); return { on: { c: ((d.querySelector('.cc.on') || {}).dataset || {}).c }, src: /取得方式/.test(d.textContent) && /班洛/.test(d.textContent), txt: d.textContent.slice(0, 200) } })()`)
    ok(a.on && a.on.c === '9001' && a.src, '木劍格：預設選強化等級最低的那一把（+0），並列出取得方式（副本與商店）', a)
    await shot('03-detail-pc')
    await click('#cxW [data-a="reg"]'); await sleep(300)
    a = await ev(`(() => { const f = document.querySelector('#cxW .cf'); return f ? { txt: f.textContent, dis: f.querySelector('[data-a=cfok]').disabled } : null })()`)
    ok(a && /永久交給典藏館/.test(a.txt) && /不能取回/.test(a.txt) && !a.dis, '登錄前一定先確認：寫明永久消耗、不能取回', a); await shot('04-confirm-pc')
    await click('#cxW [data-a="cfno"]'); await sleep(200)
    ok((await sql(`select count(*)::int n from public.codex_slots`))[0].n === 0, '按取消：什麼都沒有登錄')
    await click('#cxW [data-a="reg"]'); await sleep(200); await click('#cxW [data-a="cfok"]'); await idle()
    a = await ev(`(() => { const g = window.__game, C = g.CODEX.C; return { pts: C.st.pts, got: C.st.got, sel: C.sel, msg: C.msg, bag: g.ACCT.rev } })()`)
    { const s = (await sql(`select data -> 'bag' b, rev from public.saves where user_id = '${uid}'`))[0]
      ok(a.pts === 1 && a.got.b1 && a.got.b1['0'] === 0 && !s.b.some((o) => o && o.u === 9001) && s.b.some((o) => o && o.u === 9005), '確認後登錄成功：+0 的木劍消耗了，+6 的那一把還在', a)
      ok(a.sel && a.sel[0] === 'b1' && a.sel[1] === 2, '登錄後自動跳到同一組下一個可以登錄的格子', a.sel) }
    // 超過需要等級：+3 的木刀交到不需要強化的格子 → 警告＋確認鍵延遲
    await click('#cxW [data-s="b1:3"]'); await sleep(200); await click('#cxW [data-a="reg"]'); await sleep(250)
    a = await ev(`(() => { const f = document.querySelector('#cxW .cf'); return { warn: !!f.querySelector('p.w'), txt: (f.querySelector('p.w') || {}).textContent, dis: f.querySelector('[data-a=cfok]').disabled } })()`)
    ok(a.warn && /多出來的強化不會退還/.test(a.txt) && a.dis, '強化超過需要等級的裝備：特別警告，確認鍵要等一下才能按', a); await shot('05-confirm-over-pc')
    await click('#cxW [data-a="cfok"]'); await sleep(300); ok((await sql(`select count(*)::int n from public.codex_slots`))[0].n === 1, '確認鍵還在倒數時按下去不會登錄')
    await sleep(1600); await click('#cxW [data-a="cfok"]'); await idle()
    await click('#cxW [data-s="b1:2"]'); await sleep(200); await click('#cxW [data-a="reg"]'); await sleep(200); await click('#cxW [data-a="cfok"]'); await idle()
    ok((await sql(`select count(*)::int n from public.codex_slots`))[0].n === 3, '三格登錄完成')
    // 解鎖法杖（伺服器端）後完成第一組
    await sql(`update public.saves set rev = rev + 1, data = jsonb_set(data, '{bag}', (select jsonb_agg(case when x ->> 'u' = '9002' then x - 'lk' else x end order by n) from jsonb_array_elements(data -> 'bag') with ordinality t(x, n))) where user_id = '${uid}'`)
    await ev(`(async () => { const g = window.__game; g.CODEX.close(); await g.cloudPull?.(); return 1 })()`).catch(() => { })
    { const d2 = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d2, sleep(20000)])
      await until(`window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(800)
      await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); return 1 })()`); await until(`window.__game.gstate === 'town'`, 20000); await sleep(2000)
      await ev(`(() => { const g = window.__game; g.Q.dlg = false; return 1 })()`); await size(SIZES[0]); await until(`window.__game.CODEX && window.__game.CODEX.on()`, 15000) }
    a = await ev(`window.__game.CODEX.C.st.pts`); ok(a === 3, '重新載入頁面：進度由伺服器讀回（3 點）', a)
    await ev(`window.__game.CODEX.open('base')`); await sleep(700)
    await click('#cxW [data-s="b1:1"]'); await sleep(200); await click('#cxW [data-a="reg"]'); await sleep(200); await click('#cxW [data-a="cfok"]'); await idle()
    a = await ev(`(() => { const g = window.__game; return { done: !!document.querySelector('#cxW .cs.ok[data-set=b1]'), hp: g.gearTotal().st.hp || 0, msg: g.CODEX.C.msg, b: g.CODEX.bonus() } })()`)
    ok(a.done && a.hp === hp0 + 5 && /完成/.test(a.msg), '第一組完成：陳列架亮起，最大生命 +5 立刻生效', a); await shot('06-set-done-pc')
    // 一路登錄到 12 點 → 階級晉升
    for (const [sid, i] of [['b2', 0], ['b2', 1], ['b2', 2], ['b2', 3], ['b2', 4], ['b2', 5], ['b3', 0], ['b3', 1]]) {
        if (await ev(`!!document.querySelector('#cxW .cup')`)) { await shot('07-rank-up-pc'); await click('#cxW .cup'); await sleep(200) }
        await click(`#cxW [data-s="${sid}:${i}"]`); await sleep(150); await click('#cxW [data-a="reg"]'); await sleep(150); await click('#cxW [data-a="cfok"]'); await idle() }
    a = await ev(`(() => { const C = window.__game.CODEX.C; return { pts: C.st.pts, marks: C.st.marks, name: window.__game.CODEX.rankName() } })()`)
    { const m = await sql(`select items, kind from public.mails where user_id = '${uid}' and kind = 'codex'`)
      ok(a.pts === 12 && a.marks.length === 1 && a.name === '見習蒐藏家' && m.length === 1, '12 點：晉升「見習蒐藏家」，獎勵信寄出一封', { a, m: m.length }) }
    if (await ev(`!!document.querySelector('#cxW .cup')`)) { await shot('07-rank-up-pc'); await click('#cxW .cup'); await sleep(200) }
    // 需要 +6 的格子
    await click('#cxW [data-s="b5:0"]'); await sleep(150); await click('#cxW [data-a="reg"]'); await sleep(150); await click('#cxW [data-a="cfok"]'); await idle()
    ok((await ev(`window.__game.CODEX.C.st.pts`)) === 14, '需要 +6 的格子：點數 ×2')

    console.log('篩選、搜尋、分冊、階級')
    await click('#cxW [data-f="rdy"]'); await sleep(200); a = await ev(`document.querySelectorAll('#cxW .cs').length + '|' + document.querySelector('#cxW .cls').textContent.slice(0, 40)`); ok(/^0\|/.test(a) && /沒有這一冊可以登錄/.test(a), '「可登錄」：這一冊手上沒有可以交的了，告訴玩家怎麼找', a)
    await click('#cxW [data-f="todo"]'); await sleep(200); a = await ev(`[...document.querySelectorAll('#cxW .cs')].map((x) => x.dataset.set).join()`); ok(!a.split(',').includes('b1') && a.split(',').includes('b3'), '「未完成」：完成的組不列', a)
    await click('#cxW [data-f="all"]'); await sleep(150)
    await ev(`(() => { const i = document.querySelector('#cxW .cft input'); i.value = '皮革'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`); await sleep(200)
    a = await ev(`[...document.querySelectorAll('#cxW .cs')].map((x) => x.dataset.set).join()`); ok(a.includes('b3') && a.includes('b4') && !a.includes('b1'), '搜尋「皮革」：只留下相關的藏品組', a)
    await ev(`(() => { const i = document.querySelector('#cxW .cft input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return 1 })()`)
    await click('#cxW [data-v="goblin"]'); await sleep(300); a = await ev(`({ sets: document.querySelectorAll('#cxW .cs').length, rdy: document.querySelectorAll('#cxW .slot.rdy').length })`); ok(a.sets === 12 && a.rdy === 5, '哥布林之夜：12 組，背包裡的 5 件對應的格子發光（+7 的血牙劍同時符合兩格）', a)
    await click('#cxW [data-s="g7:0"]'); await sleep(250); for (const S of SIZES) { await size(S); ok(await fits() && await noX(), `${S[2]}：選了格子之後版面仍然不超出畫面`); await shot('08-goblin-detail-' + S[2]) } await size(SIZES[0])
    await click('#cxW [data-s="g11:0"]'); await sleep(200); await click('#cxW [data-a="reg"]'); await sleep(250)
    a = await ev(`(() => { const f = document.querySelector('#cxW .cf'); return { warn: (f.querySelector('p.w') || {}).textContent, dis: f.querySelector('[data-a=cfok]').disabled } })()`); ok(/多出來的強化/.test(a.warn) && a.dis, '紅色裝備（+2）：警告並延遲確認', a); await click('#cxW [data-a="cfno"]')
    await click('#cxW [data-a="rank"]'); await sleep(250); a = await ev(`({ rows: document.querySelectorAll('#cxW .crw').length, got: document.querySelectorAll('#cxW .crw.got').length })`); ok(a.rows === 8 && a.got === 1, '點階級徽章：八個階級、獎勵與進度', a)
    for (const S of SIZES) { await size(S); ok(await fits(), `${S[2]}：階級頁不超出畫面`); await shot('09-ranks-' + S[2]) } await size(SIZES[0])
    await click('#cxW [data-v="soul"]'); await sleep(300); a = await ev(`({ sets: document.querySelectorAll('#cxW .csoul').length, ok: document.querySelectorAll('#cxW .csoul.ok').length, flt: !!document.querySelector('#cxW .cft') })`)
    const soulN = await ev(`(() => { const g = window.__game, T = window.OL_LOOT.CFG.tf; return { n: Object.keys(T.sets).length, ok: Object.keys(T.sets).filter((id) => T.sets[id].f.every((f) => g.TFS.un.has(f))).length } })()`)
    ok(a.sets === soulN.n && a.ok === soulN.ok && !a.flt, '魂魄分冊：和招魂系統同一份資料（組數與完成數相同），只顯示、不能在這裡操作', { a, soulN })
    for (const S of SIZES) { await size(S); ok(await fits() && await noX(), `${S[2]}：魂魄分冊不超出畫面`); await shot('10-soul-' + S[2]) } await size(SIZES[0])
    await ev(`(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true })); return 1 })()`); await sleep(200); ok(!(await ev(`!!document.querySelector('#cxW')`)), 'Esc 關閉典藏錄')

    console.log('招魂師簡化')
    const tb0 = await ev(`JSON.stringify(window.__game.gearTotal().st)`)
    await ev(`window.__game.openTf()`); await sleep(1200)
    a = await ev(`(() => { const t = [...document.querySelectorAll('#infoBody .tftabs [data-tft]')].map((x) => x.textContent); return { tabs: t, cx: !!document.querySelector('#infoBody [data-tfa=codex]') } })()`)
    ok(a.tabs.join() === '招魂,魂魄,融合' && a.cx, '招魂師：只剩招魂、魂魄、融合，另有一顆通往典藏錄的「魂魄收藏」', a)
    for (const S of SIZES) { await size(S); await shot('11-summoner-' + S[2]) } await size(SIZES[0])
    await click('#infoBody [data-tfa=codex]'); await sleep(600); a = await ev(`({ open: !!document.querySelector('#cxW'), vol: window.__game.CODEX.C.vol, info: document.querySelector('#info').classList.contains('hidden') })`); ok(a.open && a.vol === 'soul' && a.info, '按下去：關掉招魂師視窗，直接翻到典藏錄的魂魄分冊', a)
    ok(await ev(`JSON.stringify(window.__game.gearTotal().st)`) === tb0, '魂魄收藏的能力沒有因為搬家而重複計算或消失')
    await ev(`window.__game.CODEX.close()`)
    // 典藏錄關閉的站別：招魂師維持原本的四個分頁
    await sql(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"off"') where k = 'codex'`); await ev(`window.__game.CODEX.sync(true)`); await sleep(800)
    await ev(`window.__game.openTf('sets')`); await sleep(900)
    a = await ev(`({ tabs: [...document.querySelectorAll('#infoBody .tftabs [data-tft]')].map((x) => x.textContent).join(), sets: document.querySelectorAll('#infoBody .tfset').length, npc: window.__game.NPCS.find((x) => x.id === 'codex').on(), hp: window.__game.gearTotal().st.hp || 0 })`)
    ok(a.tabs === '招魂,魂魄,融合,收藏' && a.sets === soulN.n && !a.npc && a.hp === hp0, '典藏錄沒開放的站別：招魂師保留原本的「收藏」分頁、典藏官不出現、裝備收藏的能力不計', a)
    a = await ev(`window.__errs`); ok(!a.length, '整個流程沒有任何頁面錯誤', a)
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `\n✗ ${bad}／${num} 項失敗` : `\n✓ ${num} 項全部通過`); process.exit(bad ? 1 : 0)
