// 世界公告新規則（T-BCRULE）的畫面測試：真正的遊戲用戶端＋PGlite，只連 localhost。
//   node tools/test-bcrule-ui.mjs [--mobile] [--port 位移] [--shots 資料夾]
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, MOB = argv.includes('--mobile'), O = +opt('port', 60), SHOTS = opt('shots', '')
let kill = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SQL = (q) => fetch(`http://localhost:${54371 + O}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 150000, touch: MOB }); kill = k0
    const ev = (x) => evaluate(c, x)
    if (MOB) await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, (MOB ? 'mob-' : 'pc-') + n + '.png'), Buffer.from(r.data, 'base64')) }
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing`)
    await ev(`(async () => { const g = window.__game; window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); g.ACCT.firsts = g.ACCT.firsts || new Set(); g.ACCT.firsts.add('goblin@0'); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        window.lines = (t) => { document.querySelector('#chatTabs [data-t="' + t + '"]').click(); return [...document.querySelectorAll('#chatLog > div')].map((d) => d.textContent) }; await g.HUNT.sync(true); return 1 })()`)
    await ev('(window.__game.HUNT.start(), 1)'); await until(`window.__game.gstate === 'play' && window.__game.HUNT.driving()`, 40000); await sleep(3000)
    await SQL(`update public.runs set started_at = started_at - interval '600 seconds' where settled_at is null`)
    await ev(`(() => { const g = window.__game; g.HUNT.stop('user'); const p = g.G.p; p.hp = 0; p.dead = 0.0001; return 1 })()`)
    await until(`window.__game.gstate === 'town'`, 60000).catch(async () => { await ev(`(window.__game.enterTown && window.__game.enterTown(), 1)`); await sleep(1500) })
    const n = await SQL(`select count(*)::int n from public.world_bc where kind = 'run'`)
    const HUNT = /🤖|討伐成功|戰鬥結束|存活|造成 |撿到|✨ 獲得|通關了|撐了|施放必殺技|魂魄輸出/
    const L = { all: await ev(`lines('all')`), sys: await ev(`lines('sys')`), combat: await ev(`lines('combat')`) }
    ok(!L.all.some((x) => HUNT.test(x)) && !L.sys.some((x) => HUNT.test(x)), '打完一場自動狩獵：「全部」「系統」沒有狩獵訊息', L)
    ok(L.combat.some((x) => /自動狩獵/.test(x)) && L.combat.some((x) => /存活/.test(x)), '「戰鬥」分頁照舊有紀錄', L.combat)
    ok(/"n":0/.test(JSON.stringify(n)), '伺服器沒有新的戰報廣播', n)
    const run = await SQL(`select count(*)::int n from public.runs where settled_at is not null`); ok(!/"n":0/.test(JSON.stringify(run)), '後台的場次紀錄照常寫入', run)
    // 公告：新規則要顯示的與不顯示的
    await ev(`(() => { const g = window.__game, q = (n) => Object.keys(g.ITEMS).find((k) => g.ITEMS[k].slot && (g.ITEMS[k].q | 0) === n), P = q(3), R = q(4), B = q(2); let i = 9000
        const s = (kind, d) => g.bcShow({ id: ++i, kind, d: Object.assign({ n: '測試勇者', k: P, q: 3 }, d) })
        s('drop', { src: 'king', dg: 'castle', df: 2, k: B, q: 2 }); s('enh', { to: 9, ok: true }); s('enh', { to: 11, ok: false, gone: true }); s('run', { dg: 'goblin', df: 0, w: true, t: 99 })
        s('drop', { src: 'king', dg: 'castle', df: 2 }); s('wheel', { src: 'wheel', dg: 'goblin', df: 1 }); s('drop', { src: 'raid', rb: 'gobking' }); s('drop', { src: 'raid', rb: 'lichlord', k: R, q: 4 }); s('drop', { src: 'wb', k: R, q: 4 }); s('drop', { src: 'wbc' }); s('drop', { src: 'xbox', k: R, q: 4 }); s('enh', { to: 10, ok: true }); return 1 })()`)
    await sleep(600); const bc = (await ev(`lines('sys')`)).filter((x) => /測試勇者/.test(x)); console.log(bc.map((x) => '      ' + x).join('\n'))
    ok(bc.length === 8, '12 則裡只顯示 8 則（藍色、+9、強化失敗、戰報不顯示）', bc)
    ok([/單人副本〈.+・地獄〉擊敗首領/, /單人副本〈.+・困難〉從討伐寶箱/, /多人團本〈王座討伐戰〉/, /多人團本〈永夜聖所〉/, /世界 BOSS〈血月降臨〉/, /血月古龍狩獵寶箱/, /隨機紅色裝備箱/, /\+10/].every((r, i) => r.test(bc[i])), '每一則的來源正確')
    await ev(`(document.querySelector('#chat').classList.add('open'), 1)`); await sleep(300); await shot('announce')
    await ev(`(document.querySelector('#chatTabs [data-t="flt"]').click(), 1)`); await sleep(200); const flt = await ev(`document.querySelector('#chFlt').innerText`); ok(!/戰鬥事件|普通戰利品/.test(flt), '訊息篩選：「全部」不再有戰場選項', flt); await shot('filter')
    ok(!(await ev('__errs')).length, '沒有程式錯誤', await ev('__errs'))
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `✗ ${bad} 項不通過` : '✓ 全部通過'); process.exit(bad ? 1 : 0)
