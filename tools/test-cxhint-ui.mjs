// 收藏提示（T-CXHINT）與白綠藍裝取消覺醒（T-AWQ）的畫面測試（真正的遊戲用戶端＋PGlite，只連 localhost）：
//   背包、裝備說明、班洛、別人的攤位、收購單的標記與「收藏缺件」篩選；登錄後立即更新；鐵匠預覽與覺醒計算。
//   node tools/test-cxhint-ui.mjs [--port 位移] [--shots 資料夾]　　沒涵蓋：手機實機的觸控手感
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }
const O = +opt('port', 230), SHOTS = opt('shots', '')
let kill = () => { }, bad = 0, num = 0; const ok = (v, t, x) => { num++; console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SIZES = [[1024, 768, 'pc'], [740, 360, 'land'], [375, 812, 'port']]
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 300000 }); kill = k0
    const ev = (x) => evaluate(c, x), DB = `http://localhost:${54371 + O}`
    const sql = async (q) => (await fetch(DB + '/__sql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) })).json()
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(r.data, 'base64')) }
    const size = async ([w, h]) => { await c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1.5, mobile: w < 1000 }); await sleep(400) }
    const click = (s) => ev(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true })()`)
    const noX = (s) => ev(`[...document.querySelectorAll(${JSON.stringify(s)})].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.className + ' ' + e.scrollWidth + '>' + e.clientWidth)`)
    const inside = (root) => ev(`(() => { const r = document.querySelector('${root}').getBoundingClientRect(); return [...document.querySelectorAll('${root} .cxf, ${root} .cxi, ${root} .cxm')].filter((e) => e.offsetParent).every((e) => { const q = e.getBoundingClientRect(); return q.left >= r.left - 1 && q.right <= r.right + 1 && q.width > 0 }) })()`)
    const uid = (await sql(`select user_id from public.saves limit 1`))[0].user_id, S2 = '00000000-0000-4000-8000-000000000009'
    await sql(`update public.game_config set v = '"all"'::jsonb where k = 'loot_strict'`)
    await sql(`update public.game_config set v = jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}') where k = 'codex'`)
    await sql(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on}', '{"prod":"all","beta":"tester"}'), '{want}', '{"prod":"all","beta":"tester"}') where k = 'stall'`)
    await sql(`update public.game_config set v = '{"on":{"prod":"all","beta":"tester"},"minq":{"prod":3,"beta":3}}' where k = 'awk'`)
    const bag = [{ u: 9001, k: 'w_sword1' }, { u: 9005, k: 'w_sword1', e: 6 }, { u: 9006, k: 'w_sword1', e: 2 }, { u: 9030, k: 'g_sword2' }, { u: 9036, k: 'stone', n: 90 }, { u: 9040, k: 'g_sword2', e: 11 }, { u: 9041, k: 'g_sword3', e: 11 }]
    await sql(`update public.saves set rev = rev + 1, data = data || jsonb_build_object('gold', 90000, 'dia', 90000, 'uid', 9100, 'bag', '${JSON.stringify([...bag, ...Array(48 - bag.length).fill(null)])}'::jsonb) where user_id = '${uid}'`)
    await sql(`insert into auth.users (id, email) values ('${S2}', 'seller@example.com')`); await sql(`insert into public.profiles (id) values ('${S2}') on conflict do nothing`)
    await sql(`insert into public.stalls (env, user_id, owner, name, x, y, left_n, want_n, expires_at) values ('prod', '${S2}', '賣家', '收藏測試攤', 900, 900, 3, 0, now() + interval '5 hours')`)
    const sid = (await sql(`select id from public.stalls limit 1`))[0].id
    for (const [k, u, e, q, p] of [['w_sword1', 1, 0, 0, 100], ['w_sword1', 2, 7, 0, 300], ['g_sword2', 3, 2, 2, 500]]) await sql(`insert into public.stall_items (stall_id, env, seller, k, u, e, q, price) values (${sid}, 'prod', '${S2}', '${k}', ${u}, ${e}, ${q}, ${p})`)
    const d = new Promise((r) => c.on('Page.loadEventFired', r)); await c.send('Page.reload'); await Promise.race([d, sleep(20000)])
    await until(`window.__game && (window.__game.gstate === 'town' || window.__game.gstate === 'menu')`, 30000); await sleep(800)
    await ev(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes('進入遊戲')); if (b) b.click(); window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason))); return 1 })()`)
    await until(`window.__game.gstate === 'town'`, 20000); await ev(`(() => { const g = window.__game; g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`); await size(SIZES[0])
    await until(`window.__game.CODEX && window.__game.CODEX.on() && window.__game.STALL.on`, 20000)
    const marks = () => ev(`(() => { const g = window.__game; g.toggleGear('bag', true); const o = {}; g.save.bag.forEach((b, i) => { if (!b) return; const e = document.querySelector('#bagGrid [data-k="b' + i + '"]'); const m = e && e.querySelector('.cxm'); o[b.u] = e ? (m ? m.className.replace('cxm ', '') : '') : '?' }); return o })()`)
    const tip = (u) => ev(`(() => { const g = window.__game, o = g.save.bag.find((b) => b && b.u === ${u}), e = document.createElement('div'); e.innerHTML = g.itemTipHtml(o, 'knight'); const x = e.querySelector('.cxi'); return x ? { c: x.className, t: x.textContent, n: x.querySelectorAll('div').length } : null })()`)

    console.log('背包')
    let a = await marks(); ok(a[9001] === 'ok' && a[9005] === 'ok' && a[9006] === 'ok' && a[9030] === 'ok' && a[9036] === '', '還沒登錄：木劍、哥布林劍都是可收藏，強化石沒有標記', a)
    a = await tip(9001); ok(a && /cxi ok/.test(a.c) && a.n === 2 && /新兵的木製兵器/.test(a.t) && /0／/.test(a.t) && /不需強化/.test(a.t) && /淬鍊・木製兵器/.test(a.t) && /需要 \+6 以上・還差 \+6/.test(a.t), '木劍 +0 的說明：列出兩組收藏、各自的進度與強化需求', a)
    const reg = async (slot, u) => { await ev(`window.__game.CODEX.open()`); await sleep(500); await click(`#cxW [data-v="base"]`); await sleep(150); await click(`#cxW [data-s="${slot}"]`); await sleep(150); await click(`#cxW [data-c="${u}"]`); await sleep(100); await click('#cxW [data-a="reg"]'); await sleep(200); await click('#cxW [data-a="cfok"]'); await until(`!window.__game.CODEX.C.busy && !window.__game.ACCT.busy`, 15000); await sleep(300); await ev(`window.__game.CODEX.close()`) }
    await reg('b1:0', 9001)
    a = await ev(`[...document.querySelectorAll('#bagGrid [data-k^="b"]')].map((e) => [e.dataset.k, (e.querySelector('.cxm') || {}).className || ''])`); const at = await ev(`window.__game.save.bag.findIndex((b) => b && b.u === 9006)`)
    ok((a.find((x) => x[0] === 'b' + at) || [])[1] === 'cxm miss', '登錄木劍後：背包不必重開，+2 木劍立刻變成「強化不足」', { at, a: a.slice(0, 8) })
    a = await marks(); ok(a[9001] === undefined && a[9005] === 'ok' && a[9006] === 'miss', '+6 木劍仍然可收藏（淬鍊那一格）', a)
    a = await tip(9006); ok(/cxi miss/.test(a.c) && a.n === 1 && /收藏缺件・強化不足/.test(a.t) && /還差 \+4/.test(a.t) && !/新兵/.test(a.t), '+2 木劍的說明：只列還沒完成的收藏，還差 +4', a)
    for (const S of SIZES) { await size(S); await shot('01-bag-' + S[2]) } await size(SIZES[0])

    console.log('班洛')
    await ev(`window.__game.openGShop()`); await sleep(500)
    a = await ev(`(() => { const b = document.querySelector('#gshop [data-gall="2"]'); return b && { t: b.textContent, all: window.__game.GS.all } })()`); ok(a && /收藏缺件 \d+/.test(a.t), '班洛有「收藏缺件」分頁與件數', a); const nL = +(a.t.match(/\d+/) || [0])[0]
    await click('#gshop [data-gall="2"]'); await sleep(200)
    a = await ev(`({ n: document.querySelectorAll('#gshop .gcell').length, m: document.querySelectorAll('#gshop .ggrid .cxm').length, i: (document.querySelector('#gshop .cxi') || {}).textContent, buy: !!document.querySelector('#gshop .fd button, #gshop .fr button, #gshop .mbtn') })`)
    ok(a.n === nL && a.m === nL && /收藏|／/.test(a.i || ''), '篩選後只剩還缺的收藏，每一件都有標記，右邊列出收藏名稱', { a, nL })
    for (const S of SIZES) { await size(S); ok(!(await noX('#gshop .fl, #gshop .fr, #gshop .fmain')).length && await inside('#gshop'), `${S[2]}：班洛版面不超出`, await noX('#gshop .fl, #gshop .fr, #gshop .fmain')); await shot('02-gshop-' + S[2]) } await size(SIZES[0])
    await click('#gshop [data-gtab="sell"]'); await sleep(200); await shot('03-gshop-sell'); await ev(`(document.querySelector('#gshop').classList.add('hidden'), 1)`)

    console.log('別人的攤位')
    await ev(`window.__game.openStall(${sid})`); await until(`window.__game.STALL.v`, 10000); await sleep(300)
    const cells = () => ev(`[...document.querySelectorAll('#stall .gcell')].map((e) => [(e.querySelector('.en') || {}).textContent || '', (e.querySelector('.cxm') || {}).className || '', (e.textContent.match(/\\d{3}/) || [''])[0]].join())`)
    a = await cells(); ok(a.length === 3 && a.includes(',cxm miss,100') && a.includes('+7,cxm ok,300') && a.includes('+2,cxm ok,500'), '攤位三件商品各自依我的進度與強化等級標記，價格照原本顯示', a)
    await click('#stall [data-scx="1"]'); await sleep(200); a = await cells(); ok(a.length === 3, '木劍還有淬鍊那格沒完成：三件都算收藏缺件', a)
    for (const S of SIZES) { await size(S); ok(!(await noX('#stall .fl, #stall .fr, #stall .fmain')).length && await inside('#stall'), `${S[2]}：攤位版面不超出`, await noX('#stall .fl, #stall .fr, #stall .fmain')); await shot('04-stall-' + S[2]) } await size(SIZES[0])
    await reg('b5:0', 9005); await sleep(300)
    a = await cells(); ok(a.length === 1 && /500/.test(a[0]), '攤位開著時把木劍的兩格都登錄：兩把木劍立刻從篩選裡消失', a)
    await click('#stall [data-scx="0"]'); await sleep(200); a = await cells(); ok(a.length === 3 && a.filter((x) => /cxm/.test(x)).length === 1, '切回全部：已完成收藏的商品不再標記，仍然可以買', a)
    await click('#stall .gcell'); await sleep(200); a = await ev(`({ i: (document.querySelector('#stall .cxi') || {}).textContent, b: [...document.querySelectorAll('#stall .fr button')].map((x) => x.textContent + x.disabled) })`); ok(/相關收藏已完成/.test(a.i || ''), '已完成的商品：說明只有一行灰字', a)
    a = await tip(9006); ok(a && /done/.test(a.c), '背包裡多出來的木劍：已完成，不再標記', a)
    await ev(`(document.querySelector('#stall').classList.add('hidden'), window.__game.STALL.mode = '', 1)`)

    console.log('收購單')
    await ev(`window.__game.openStallSetup()`); await sleep(400); await click('#stall [data-stab="want"]'); await sleep(300)
    const n0 = await ev(`document.querySelectorAll('#stall [data-wadd]').length`); await click('#stall [data-wcx]'); await sleep(250)
    a = await ev(`({ n: document.querySelectorAll('#stall [data-wadd]').length, sw: !!document.querySelector('#stall [data-wadd="w_sword1"]'), st: !!document.querySelector('#stall [data-wadd="stone"]'), g: !!document.querySelector('#stall [data-wadd="g_sword2"]'), on: document.querySelector('#stall [data-wcx]').className })`)
    ok(a.n > 0 && a.n < n0 && !a.sw && !a.st && a.g, '收購清單的篩選：木劍（已完成）與材料不列出，缺的才列', { a, n0 })
    await click('#stall [data-wadd="g_sword2"]'); await sleep(200)
    a = await ev(`(() => { const w = document.querySelector('#stall .witem.edit'), i = w.querySelector('[data-we]'); const r = { n: w.querySelector('.cxn').textContent, m: w.querySelector('.cxs i').className }; i.value = '7'; i.dispatchEvent(new Event('input', { bubbles: true })); return { ...r, e: window.__game.STALL.want[0].e, en: w.querySelector('.en').textContent } })()`)
    ok(/收藏需要/.test(a.n) && a.m === 'cxm ok' && a.e === 7 && a.en === '+7', '收購單：寫出收藏需要的強化等級，改 + 值照常', a)
    for (const S of SIZES) { await size(S); ok(!(await noX('#stall .fl, #stall .fr, #stall .witem')).length && await inside('#stall'), `${S[2]}：收購單版面不超出`, await noX('#stall .fl, #stall .fr, #stall .witem')); await shot('05-want-' + S[2]) } await size(SIZES[0])
    await ev(`(document.querySelector('#stall').classList.add('hidden'), window.__game.STALL.mode = '', 1)`)

    console.log('白綠藍裝取消覺醒')
    a = await ev(`(() => { const g = window.__game, q = (k, e) => g.awItem({ u: 1, k, e }, 'knight').out.length, K = (n) => Object.keys(g.ITEMS).find((k) => g.ITEMS[k].slot === 'weapon' && (g.ITEMS[k].q || 0) === n && g.ITEMS[k].set !== 'novice' && !g.ITEMS[k].noEnh); return [0, 1, 2, 3, 4].map((n) => [n, q(K(n), 10), q(K(n), 12), q(K(n), 15)]) })()`)
    ok(a.slice(0, 3).every((x) => !x[1] && !x[2] && !x[3]) && a.slice(3).every((x) => x[1] && x[2] && x[3]), '白、綠、藍 +10／+12／+15 沒有覺醒；紫、紅照舊', a)
    a = await ev(`(() => { const g = window.__game; return [g.itemTipHtml(g.save.bag.find((b) => b && b.u === 9040), 'knight'), g.itemTipHtml(g.save.bag.find((b) => b && b.u === 9041), 'knight'), g.itemTipHtml({ u: 1, k: 'g_sword2', e: 5 }, 'knight')].map((h) => ({ a: /未解鎖|已覺醒/.test(h), n: /只有紫色以上/.test(h), en: /\\+11/.test(h) })) })()`)
    ok(!a[0].a && a[0].n && a[0].en && a[1].a && !a[1].n && !a[2].a && !a[2].n, '說明：+11 藍劍保留 +11、只有一行說明；紫劍照舊列出覺醒；低強化的藍裝不提覺醒', a)
    for (const [u, nm] of [[9040, 'blue'], [9041, 'purple']]) {
        await ev(`(() => { const g = window.__game; g.toggleGear('bag', false); g.openForge(); g.FG.sel = 'b' + g.save.bag.findIndex((b) => b && b.u === ${u}); g.renderForge(); return 1 })()`); await sleep(500)
        a = await ev(`document.querySelector('#forge').innerText`); ok(nm === 'blue' ? !/霸者共鳴|已覺醒|未解鎖/.test(a) : /覺醒/.test(a), `鐵匠：${nm === 'blue' ? '藍劍 +11→+12 不再出現覺醒預覽' : '紫劍照舊預覽覺醒'}`, a.slice(0, 500)); await shot('06-forge-' + nm)
    }
    a = await ev(`window.__errs`); ok(!a.length, '整個流程沒有任何頁面錯誤', a)
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `\n✗ ${bad}／${num} 項失敗` : `\n✓ ${num} 項全部通過`); process.exit(bad ? 1 : 0)
