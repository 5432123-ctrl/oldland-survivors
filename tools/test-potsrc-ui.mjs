// 取消隨機藥水產出（T-POTSRC）的畫面檢查：真正的遊戲用戶端＋PGlite，只連 localhost。
//   node tools/test-potsrc-ui.mjs [--mobile] [--port 位移] [--shots 資料夾]
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, MOB = argv.includes('--mobile'), O = +opt('port', 70), SHOTS = opt('shots', '')
let kill = () => { }, bad = 0; const ok = (v, t, x) => { console.log((v ? '  ✓ ' : '  ✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x))); if (!v) bad++ }
const SQL = (q) => fetch(`http://localhost:${54371 + O}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
try {
    const { c, until, kill: k0 } = await boot({ port: O, limit: 80000, touch: MOB }); kill = k0
    const ev = (x) => evaluate(c, x)
    if (MOB) await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, (MOB ? 'mob-' : 'pc-') + n + '.png'), Buffer.from(r.data, 'base64')) }
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{boss,lichlord,on,prod}', '"all"') where k = 'raid'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, d, x from public.profiles, unnest(array['goblin', 'crypt', 'castle', 'forge']) d, generate_series(0, 2) x on conflict do nothing`)
    await ev(`(() => { const g = window.__game; window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); return 1 })()`)
    // 出征畫面：逐一看每個副本、難度的說明
    const F = await ev(`window.__game.DUNGEONS.map((d) => [d.id, (d.diffs || []).map((x) => (x.feats || []).join('｜'))])`)
    ok(F.length >= 4 && !/治癒藥水/.test(JSON.stringify(F)) && /戰地寶箱/.test(JSON.stringify(F)), '所有副本・難度的說明沒有藥水掉落、保留戰地寶箱', F)
    await ev(`(window.__game.openExp(), 1)`); await sleep(900); const ex = await ev(`document.querySelector('#exped').innerText`); ok(ex.length > 50 && !/藥水/.test(ex), '出征視窗沒有提到藥水掉落', ex); await shot('exped'); await ev(`(document.querySelector('#exped').classList.add('hidden'), 1)`)
    // 團本：戰利品圖示與規則頁
    await ev(`(window.__game.RAID.open(), 1)`); await until(`document.querySelector('.rloot, .rtabs')`, 15000); await sleep(800)
    for (const b of ['gobking', 'lichlord']) {
        await ev(`(() => { const t = document.querySelector('[data-a="boss"][data-b="${b}"]'); if (t) t.click(); return 1 })()`); await sleep(700)
        const L = await ev(`[...document.querySelectorAll('.rloot .slot')].map((e) => e.title)`); ok(L.length === 6 && L.includes('大金幣袋') && !L.some((x) => /藥水/.test(x)), `${b}：戰利品預覽 6 樣、沒有藥水（${L.join('、')}）`, L); await shot(b)
        await ev(`(document.querySelector('[data-a="info"]').click(), 1)`); await sleep(400); const t = await ev(`document.querySelector('.rinfoP').innerText`); ok(/1～4 樣/.test(t) && !/白色治癒藥水/.test(t), `${b}：規則寫 1～4 樣、沒有藥水`, t); await shot(b + '-info'); await ev(`(document.querySelector('.rinfoP [data-a="home"]').click(), 1)`); await sleep(400)
    }
    ok(!(await ev('__errs')).length, '沒有程式錯誤', await ev('__errs'))
} catch (e) { console.error(e); bad++ } finally { kill() }
console.log(bad ? `✗ ${bad} 項不通過` : '✓ 全部通過'); process.exit(bad ? 1 : 0)
