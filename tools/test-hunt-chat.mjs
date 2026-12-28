// 自動狩獵中聊天（T-HCHAT）：真正的遊戲用戶端＋PGlite 記憶體資料庫，只連 localhost。用 Chrome 的真實鍵盤、輸入法、觸控事件操作。
//   node tools/test-hunt-chat.mjs [--mobile | --land] [--only type|flow|town] [--port 位移] [--shots 資料夾]
//   三組互不相依，可以用不同的 --port 同時跑（每組約一分鐘）
// 驗證：打字與注音選字時戰鬥不停、不接手、不衝刺；戰鬥→選卡→撿寶→結算→村莊→下一場，聊天列、焦點、選字、草稿都不斷；
//       狩獵停止後聊天列仍在；玩家接手、換回自動、手動戰鬥（照舊暫停）、設定視窗、草稿保留。沒涵蓋：真手機的鍵盤、真正的中繼。
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, has = (k) => argv.includes('--' + k)
const LAND = has('land'), MOB = has('mobile') || LAND, O = +opt('port', 90), SHOTS = opt('shots', ''), ONLY = opt('only', ''), on = (k) => !ONLY || ONLY === k
let kill = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SQL = (q) => fetch(`http://localhost:${54371 + O}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 280000, touch: MOB }); kill = k0
    const ev = (x) => evaluate(c, x), S = () => ev('snap()')
    if (MOB) await c.send('Emulation.setDeviceMetricsOverride', { width: LAND ? 740 : 390, height: LAND ? 360 : 844, deviceScaleFactor: 1, mobile: true })
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, (LAND ? 'land-' : MOB ? 'mob-' : 'pc-') + n + '.png'), Buffer.from(r.data, 'base64')) }
    const VK = { Enter: 13, Escape: 27, Space: 32, Tab: 9 }
    const key = async (code, text = '') => { const k = code === 'Space' ? ' ' : text || code.replace(/^Key/, '').toLowerCase(), vk = VK[code] || k.toUpperCase().charCodeAt(0), t = code === 'Space' ? ' ' : code.startsWith('Key') || code.startsWith('Digit') ? k : code === 'Enter' ? '\r' : ''
        await c.send('Input.dispatchKeyEvent', { type: t ? 'keyDown' : 'rawKeyDown', code, key: code === 'Enter' ? 'Enter' : k, text: t, windowsVirtualKeyCode: vk }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: k, windowsVirtualKeyCode: vk }) }
    const tap = async (x, y) => { if (MOB) { await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) } else for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); await sleep(150) }
    const tapEl = async (s) => { const r = await ev(`(() => { const r = document.querySelector(${JSON.stringify(s)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] })()`); await tap(r[0], r[1]) }
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing`)
    await ev(`(async () => { const g = window.__game; window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push('rej ' + (e.reason && e.reason.message || e.reason)))
        g.ACCT.firsts = g.ACCT.firsts || new Set(); g.ACCT.firsts.add('goblin@0'); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); { const m = Object.fromEntries((window.OL_NEWS || []).flatMap((n) => [n.feature, n.gfeature]).concat('dyetip').filter(Boolean).map((k) => [k, 1])); g.save.ann = { p: m, b: { ...m } } } /* 改版專題視窗：進村 2.5 秒後會跳出來蓋住聊天室，這裡先當成看過 */ document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        const $ = (s) => document.querySelector(s), I = $('#bchatIn')
        window.snap = () => { const G = g.G, H = g.HUNT.HN; return { st: g.gstate, t: G ? +G.t.toFixed(2) : 0, on: H.on, ai: H.ai, runs: H.runs, why: H.why, open: !$('#bchat').classList.contains('hidden'), foc: document.activeElement === I, v: I.value, tv: $('#chatIn').value, dash: window.__dash | 0, tag: $('.bctag').textContent, x: $('#bchatX').textContent } }
        window.__log = { hide: 0, blur: 0, cend: 0, st: {} }; I.addEventListener('blur', () => __log.blur++); I.addEventListener('compositionend', () => __log.cend++)
        new MutationObserver(() => { if ($('#bchat').classList.contains('hidden')) __log.hide++ }).observe($('#bchat'), { attributes: true, attributeFilter: ['class'] })
        setInterval(() => { __log.st[g.gstate] = (__log.st[g.gstate] | 0) + 1; const G = g.G; if (G && G.run && !G.__g) { G.__g = 1; G.gear = { atk: 200, crit: 8, hp: 9000, def: 200, regen: 9, spd: 9, dmg: 50, critd: 15, magnet: 20 }; g.calcStats(); G.p.hp = G.p.maxHp } }, 30)
        await g.HUNT.sync(true); return 1 })()`)
    const start = async () => { await ev('(window.__game.HUNT.start(), 1)'); await until(`window.__game.gstate === 'play' && window.__game.HUNT.driving()`, 40000) }

    await start(); await sleep(1500); let a, b
    if (MOB) await tapEl('#btnChat'); else await key('Enter')
    await sleep(200)
    const back = () => SQL(`update public.runs set started_at = started_at - interval '600 seconds' where settled_at is null`) // 伺服器的時間檢查照樣有效：把開場時間往前調
    const win = async () => { await until(`window.__game.gstate === 'play'`, 9000); await back(); await ev(`(() => { const g = window.__game; g.G.won = true; g.victory(); return 1 })()`) }

    if (on('type')) {
    console.log('戰鬥中打字'); a = await S(); ok(a.open && a.foc && a.st !== 'pause', '開聊天：輸入欄聚焦、戰鬥沒有暫停', a); ok(/自動狩獵繼續/.test(a.tag) && a.x === '收起', '標示與按鈕', a)
    const pos = await ev('[window.__game.G.p.x, window.__game.G.p.y, window.__game.G.p.dashCd]')
    for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyP', 'KeyM', 'KeyO', 'KeyV', 'Digit1', 'Space']) await key(k, k.startsWith('Digit') ? '1' : '')
    a = await S(); ok(a.v === 'wasdpmov1 ' && a.ai && a.foc, 'WASD、P、M、O、V、1、空白只進輸入欄', a)
    ok(await ev(`!window.__game.save.mute && document.querySelector('#settings').classList.contains('hidden')`), '沒有觸發靜音或設定')
    const t0 = a.t; await sleep(3000); a = await S(); const p2 = await ev('[window.__game.G.p.x, window.__game.G.p.y]')
    ok(a.t - t0 > 1.2 && Math.hypot(p2[0] - pos[0], p2[1] - pos[1]) > 5, 'AI 照常移動、時間照常前進', [t0, a.t, pos, p2]); await shot('battle')
    ok(await ev(`(() => { const o = (a, b) => { a = document.querySelector(a).getBoundingClientRect(); b = document.querySelector(b).getBoundingClientRect(); return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top) }; return !o('#bchat', '#hunthud') && !o('#bchat', '#hpbox') && !o('#bchat', '#potbox') })()`), '聊天列沒有蓋住狩獵狀態列、生命條與藥水')

    if (MOB) { // 模擬螢幕鍵盤（game.js 由 visualViewport 算出 --kb）：聊天列要整個在鍵盤上方、沒有超出畫面
        const kb = LAND ? 190 : 336; await ev(`(document.documentElement.style.setProperty('--kb', '${kb}px'), document.documentElement.classList.add('kbo'), 1)`); await sleep(200)
        const r = await ev(`(() => { const r = document.querySelector('#bchat').getBoundingClientRect(); return [r.top, r.bottom, innerHeight].map(Math.round) })()`); ok(r[0] >= 0 && r[1] <= r[2] - kb, '鍵盤彈出：聊天列在鍵盤上方、沒有超出畫面', r); await shot('kb')
        await ev(`(document.documentElement.style.setProperty('--kb', '0px'), document.documentElement.classList.remove('kbo'), 1)`)
    }
    }
    if (on('flow')) {
    console.log('注音選字，一路打過整個流程')
    await ev(`(document.querySelector('#bchatIn').value = '', Object.assign(__log, { hide: 0, blur: 0, cend: 0, st: {} }), 1)`)
    await c.send('Input.imeSetComposition', { text: 'ㄋㄧˇ', selectionStart: 3, selectionEnd: 3 })
    await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'Space', key: 'Process', windowsVirtualKeyCode: 229 }); await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'Enter', key: 'Process', windowsVirtualKeyCode: 229 }); await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'Escape', key: 'Process', windowsVirtualKeyCode: 229 })
    a = await S(); ok(a.foc && a.v === 'ㄋㄧˇ' && a.ai, '選字中的空白、Enter、Esc 不送出、不離開輸入欄', a)
    await ev(`(() => { const g = window.__game, G = g.G; G.p.xp = g.xpNeed(G.p.lvl) + 1; return 1 })()`); await until('!!__log.st.levelup', 30000) // 討伐成功之後不再跳選卡：先確認選過卡再打倒終局王
    await back()
    await ev(`(() => { const g = window.__game; g.spawnBoss(2); const e = g.G.enemies.find((o) => o.tier === 2); e.x = g.G.p.x + 60; e.y = g.G.p.y; e.hp = 1; g.hitEnemy(e, 50); return 1 })()`)
    await until(`window.__game.gstate === 'over'`, 75000); await sleep(400); await shot('over')
    await until(`window.__game.gstate === 'over'`, 30000); await sleep(900); await shot('over'); a = await S(); ok(a.open && a.foc && a.v === 'ㄋㄧˇ', '結算畫面：聊天列、焦點、選字都在', a)
    await until(`window.__game.gstate === 'town'`, 30000); await sleep(600); await shot('town'); a = await S(); ok(a.open && a.foc && a.v === 'ㄋㄧˇ', '回到村莊：聊天列、焦點、選字都在', a)
    ok(await ev(`(() => { const o = (a, b) => { a = document.querySelector(a).getBoundingClientRect(); b = document.querySelector(b).getBoundingClientRect(); return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top) }; return !o('#bchat', '#huntbar') })()`), '村莊的倒數列沒有被蓋住')
    await until(`window.__game.gstate === 'play' && window.__game.HUNT.HN.runs === 1`, 40000); a = await S(); let L = await ev('__log')
    ok(a.open && a.foc && a.v === 'ㄋㄧˇ' && a.ai, '自動進入下一場：接著打字', a); ok(!L.hide && !L.blur && !L.cend, '全程沒有收起、失焦或中斷選字', L); ok(L.st.levelup && !L.st.wheel && L.st.over && L.st.town, '確實經過選卡、結算、村莊（沒有轉盤）', L.st)
    await c.send('Input.insertText', { text: '你好' }); await until('!!window.__game.SK.kid', 15000).catch(() => { }); await key('Enter'); await sleep(300)
    a = await S(); const said = await ev(`document.querySelector('#bcLog').innerText`); ok(a.v === '' && a.foc && a.ai && /你好/.test(said), 'Enter 送出、聊天列留著、狩獵繼續', [a, said])

    }
    if (on('type')) {
    console.log('點戰場、設定、接手、換回自動'); await ev(`document.querySelector('#bchatIn').value = ''`)
    const mx = LAND ? 480 : MOB ? 200 : 700, my = LAND ? 170 : MOB ? 330 : 330
    await tap(mx, my); a = await S(); ok(!a.foc && a.open && a.ai, '打字時點戰場：只收起鍵盤，AI 不放手', a)
    await ev(`(document.querySelector('#btnSet').click(), 1)`); await sleep(200); const s1 = await S(); await ev(`(document.querySelector('#btnSetClose').click(), 1)`); await sleep(1500); a = await S(); ok(s1.st === 'pause' && a.st !== 'pause' && a.ai, '設定視窗：照舊暫停，關掉就繼續', [s1, a])
    await ev(`document.querySelector('#bchatIn').focus()`); await key('KeyH'); await key('KeyI'); await ev(`(document.querySelector('#hunthud [data-a=take]').click(), 1)`); await sleep(200)
    a = await S(); ok(!a.ai && !a.open && a.tv === 'hi', '接手：聊天列收起、草稿留著', a)
    await until(`window.__game.gstate === 'play'`, 5000).catch(() => { }); await ev(`(document.querySelector('#btnChat').click(), 1)`); await sleep(200); a = await S(); const tp = a.t; await sleep(900); b = await S()
    ok(a.st === 'pause' && b.t === tp && a.v === 'hi' && a.x === '回到戰鬥', '手動操作時開聊天：照舊暫停，草稿還在', [a, b])
    await ev(`(document.querySelector('#hunthud [data-a=res]').click(), 1)`); await sleep(1500); b = await S(); ok(b.ai && b.open && b.st !== 'pause' && b.t > tp && b.v === 'hi', '繼續自動：暫停解除，聊天列與文字留著', b)
    await ev(`(document.querySelector('#bchatX').click(), 1)`); a = await S(); ok(!a.open && a.ai && a.st !== 'pause', '收起聊天：狩獵繼續', a)

    }
    if (on('town')) {
    console.log('從村莊的輸入欄開始打字；狩獵停止'); const n0 = (await S()).runs
    await ev(`(document.querySelector('#bchatIn').value = 'hi', document.querySelector('#bchatX').click(), 1)`)
    await win(); await until(`window.__game.gstate === 'town'`, 40000); await sleep(300)
    a = await S(); ok(a.tv === 'hi', '回村莊：草稿在村莊的輸入欄', a); await tapEl('#chatIn'); await sleep(150); await key('KeyX'); a = await S(); ok(a.open && a.foc && a.v.includes('x') && a.v.length === 3, '點村莊輸入欄：接到同一個聊天列', a)
    await until(`window.__game.gstate === 'play' && window.__game.HUNT.HN.runs === ${n0 + 1}`, 40000); a = await S(); ok(a.open && a.foc && a.v.length === 3 && a.ai, '自動出征時文字與焦點都在', a)
    await ev(`(window.__game.HUNT.HN.after = true, 1)`); await win()
    await until(`window.__game.gstate === 'town'`, 40000); await sleep(1200); a = await S(); ok(!a.on && a.why === 'user' && a.open && a.foc && a.v.length === 3 && !/繼續/.test(a.tag), '「本場後停止」照常停止；聊天列不會被關掉', a); await shot('stopped')
    await ev(`(document.querySelector('#bchatX').click(), 1)`); a = await S(); ok(!a.open && a.tv.length === 3 && await ev(`getComputedStyle(document.querySelector('#chat')).visibility === 'visible'`), '收起後村莊聊天室回來、草稿還在', a)
    }
    const er = await ev('__errs'); ok(!er.length, '沒有程式錯誤', er)
} catch (e) { console.error('失敗：', e.stack || e); bad++ } finally { kill(); console.log(bad ? `✗ ${bad} 項不通過` : '✓ 全部通過'); process.exit(bad ? 1 : 0) }
