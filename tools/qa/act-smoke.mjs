// 線上活躍任務實測（真實存檔）：手動打一場指定副本 → 得分 → 按「領取」→ 鑽石入帳。約 7～9 分鐘。node tools/qa/act-smoke.mjs int|beta <帳號編號> <副本> <難度>；副本填 - ＝不打，直接領已經有的點數
import { open, ok, sleep, fails } from './lib.mjs'
const [st, no, dg, df] = process.argv.slice(2); let P
try {
    P = await open(st, +no); await P.ev('(__game.ACTV && __game.ACTV.sync(true), 1)').catch(() => 0); const V = () => P.ev(`OLAccount.rpc('act_sync', {}).then((r) => JSON.stringify(r))`).then(JSON.parse), v0 = await V(), d0 = await P.ev('__game.save.dia | 0')
    ok(v0.ok && v0.on, '活躍任務開放', [v0.pts, v0.tasks, v0.tiers])
    if (dg !== '-') {
    await P.ev(`(() => { const g = __game, held = {}, K = ['KeyW', 'KeyA', 'KeyS', 'KeyD'], pr = (c, on) => { if (!!held[c] === on) return; held[c] = on; dispatchEvent(new KeyboardEvent(on ? 'keydown' : 'keyup', { code: c, bubbles: true })) }
        window.__mv = setInterval(() => { const G = g.Gx; if (g.gstate === 'levelup' && Date.now() > (window.__ck || 0)) { window.__ck = Date.now() + 1200; g.choose(0) } else if (g.gstate === 'chest' && Date.now() > (window.__ck || 0)) { window.__ck = Date.now() + 1200; g.chestPick(0) } const a = performance.now() / 1400; const on = g.gstate === 'play'; pr('KeyW', on && Math.sin(a) < -0.38); pr('KeyS', on && Math.sin(a) > 0.38); pr('KeyA', on && Math.cos(a) < -0.38); pr('KeyD', on && Math.cos(a) > 0.38) }, 120); return 1 })()`)
    await P.ev(`(__game.startGame ? __game.startGame(__game.DUNGEONS.findIndex((d) => d.id === '${dg}'), ${df}) : 0, 1)`); let on = await P.until(`__game.gstate === 'play'`, 25000)
    if (!on) { await P.ev(`(__game.openExp(), 1)`); await sleep(800); console.log(await P.ev(`JSON.stringify([...document.querySelectorAll('#exped [data-go], #exped [data-dg], #exped [data-df]')].map((e) => e.outerHTML.slice(0, 90)))`)); await P.ev(`(() => { const e = document.querySelector('[data-go]'); if (e) e.click(); return 1 })()`); on = await P.until(`__game.gstate === 'play'`, 25000) }
    ok(on, '手動出征', await P.ev('__game.gstate')); let last = ''
    for (let i = 0; on && i < 55; i++) { await sleep(10000); last = await P.ev(`JSON.stringify([__game.gstate, __game.Gx && Math.round(__game.Gx.t), __game.Gx && __game.Gx.p && Math.round(__game.Gx.p.hp), __game.Gx && __game.Gx.lv])`); if (i % 5 === 0) console.log('   ', last, await P.ev(`JSON.stringify([...document.body.children].filter((e) => e.offsetParent && e.id && !/hud|joy|canvas/i.test(e.id)).map((e) => e.id).slice(0, 8))`)); if (/"over"|"win"|"town"|"revive"/.test(last)) break }
    await sleep(6000); console.log('結束', last, (await P.ev('(document.querySelector("#over") || {}).innerText || ""')).replace(/\s+/g, ' ').slice(0, 300)); await P.ev('(clearInterval(window.__mv), 1)'); await P.go()
    }
    const v1 = await V(); ok(v1.pts >= 25, `活躍度 ${v0.pts} → ${v1.pts}`, v1.tasks); const d1 = await P.ev('__game.save.dia | 0')
    await P.ev(`(document.querySelector('#btnWeek').click(), 1)`); await sleep(1500); ok(await P.until(`(() => { const b = document.querySelector('#actW [data-a="get"]'); if (!b || b.disabled) return false; b.click(); return true })()`, 8000), '按下領取'); await sleep(3000)
    const d2 = await P.ev('__game.save.dia | 0'); ok(d2 - d1 === 200, '鑽石入帳 200', [d0, d1, d2]); await P.go(); ok(await P.ev('__game.save.dia | 0') === d2, '重新整理後仍在'); const r2 = await P.ev(`OLAccount.rpc('act_claim', { p_rev: __game.ACCT.rev }).then((r) => JSON.stringify([r.ok, r.n, r.reason]))`); ok(await P.ev('__game.save.dia | 0') === d2 && !/true,[1-9]/.test(r2), '再領一次：不會重複發', r2); ok(!P.errs.length, '沒有程式錯誤', P.errs)
} catch (e) { ok(false, '中斷 ' + e.message) }
if (P) await P.close(); process.exit(fails() ? 1 : 0)
