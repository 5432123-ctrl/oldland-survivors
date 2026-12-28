// 每週活躍度的畫面流程（本機資料庫＋無頭瀏覽器，桌機與手機各走一次），順便確認村莊小瑪莉的最小介面會正確更新存檔
//   node tools/test-p0-f-ui.mjs [截圖資料夾]　　埠：54450～54455
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const OUT = process.argv[2] || ''
let fails = 0, n = 0
const ok = (c, m, x) => { n++; if (!c) { fails++; console.log('✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 700)) } else console.log('✓ ' + m) }
for (const M of [{ tag: '桌機', id: 'pc', touch: false, w: 1280, h: 800, base: 54450 }, { tag: '手機', id: 'mb', touch: true, w: 375, h: 812, base: 54453 }]) {
    const { c, until, kill } = await boot({ ports: { db: M.base, web: M.base + 1, cdp: +process.env['CDP_' + M.id] || M.base + 2 }, touch: M.touch, limit: 400000, name: '活躍測試' })
    const ev = (s) => evaluate(c, `(0, eval)(${JSON.stringify(s)})`), sql = async (q) => { const r = await fetch(`http://localhost:${M.base}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }); const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j }
    const size = (w, h) => c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: M.touch ? 2 : 1, mobile: M.touch })
    const shot = async (f) => { if (!OUT) return; const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(OUT, `act-${M.id}-${f}.png`), Buffer.from(r.data, 'base64')) }
    const tap = async (sel) => { const p = JSON.parse(await ev(`JSON.stringify((() => { const e = document.querySelector('${sel}'); if (!e) return null; const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, t = document.elementFromPoint(x, y); return { x, y, w: r.width, h: r.height, hit: !!t && (t === e || e.contains(t) || t.contains(e)) } })())`)); if (!p || !p.hit) return p
        if (M.touch) { await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: p.x, y: p.y }] }); await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) } else for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); await sleep(500); return p }
    try {
        await size(M.w, M.h); await sleep(500)
        await ev(`window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push(String(e.reason)))`)
        for (let i = 0; i < 8; i++) if (await ev(`!!(__game.Q && __game.Q.dlg)`).catch(() => false)) { await ev(`__game.Q.key({ code: 'Escape', preventDefault() {}, stopPropagation() {} })`); await sleep(400) }
        ok(await ev(`document.querySelector('#btnWeek').classList.contains('hidden')`), `${M.tag}：沒開放時沒有入口`)
        const U = (await sql(`select user_id from public.saves limit 1`))[0].user_id
        await sql(`update public.game_config set v = v || jsonb_build_object('on', '{"prod":"all","beta":"tester"}'::jsonb, 'from', jsonb_build_object('prod', to_char(public._act_wk(), 'YYYY-MM-DD'), 'beta', '2026-12-28')) where k = 'act'`)
        await ev(`__game.ACT.A.at = 0; __game.ACT.town()`); await until(`!document.querySelector('#btnWeek').classList.contains('hidden')`); await sleep(1800)
        ok((await sql(`select pts from public.act_week`))[0].pts === 5 && await ev(`document.querySelector('#gtoast').textContent.includes('簽到完成')`), `${M.tag}：開放後進村莊自動簽到並提示`, await ev(`document.querySelector('#gtoast').textContent`)); await shot('1-村莊')
        ok(!(await ev(`document.querySelector('#btnWeek').classList.contains('unread')`)), `${M.tag}：還沒有可領的：沒有紅點`)
        let p = await tap('#btnWeek'); ok(p && p.hit && p.w >= 42 && await ev(`!!document.querySelector('#actW')`), `${M.tag}：入口按得到，打開面板`, p); await sleep(900); await shot('2-剛開始')
        ok(await ev(`document.querySelectorAll('#actW .at').length`) === 2, `${M.tag}：只列出有開放的任務`)
        await tap('#actW .wx'); ok(await ev(`!document.querySelector('#actW')`), `${M.tag}：關閉鈕按得到`)
        await sql(`select public._act('${U}', 'prod', 'raid', 'r:ui', '{"win":true,"part":true,"n":4}')`)
        for (let i = 1; i < 5; i++) await sql(`select public._act('${U}', 'prod', 'sign', 'ui-${i}', '{}')`)
        await ev(`__game.ACT.A.at = 0; __game.ACT.town()`); await until(`document.querySelector('#btnWeek').classList.contains('unread')`); ok(true, `${M.tag}：有獎勵可領時出現紅點`)
        await tap('#btnWeek'); await sleep(900); await shot('3-可領取'); const d0 = await ev(`__game.save.dia | 0`)
        const L = JSON.parse(await ev(`JSON.stringify((() => { const w = document.querySelector('#actW .aw').getBoundingClientRect(), b = document.querySelector('[data-a=get]').getBoundingClientRect(), x = document.querySelector('#actW .wx').getBoundingClientRect(), ov = [...document.querySelectorAll('#actW .an')].map((e) => e.getBoundingClientRect()); return { in: w.left >= 0 && w.top >= 0 && w.right <= innerWidth && w.bottom <= innerHeight, bh: b.height, xw: x.width, xh: x.height, lap: ov.some((r, i) => i && r.left < ov[i - 1].right - 12), txt: document.querySelector('[data-a=get]').textContent } })())`))
        ok(L.in && L.bh >= 44 && L.xw >= 40 && !L.lap && /600/.test(L.txt), `${M.tag}：面板完整在畫面內、按鈕夠大、階段不重疊、顯示合計 600`, L)
        p = await tap('[data-a=get]'); await until(`(__game.save.dia | 0) === ${d0 + 600}`, 15000); const s = (await sql(`select rev, data ->> 'dia' d from public.saves where user_id = '${U}'`))[0]
        ok(+s.d === d0 + 600 && await ev('__game.ACCT.rev') === s.rev, `${M.tag}：按領取 → 鑽石到帳，存檔版本一致`, s); await sleep(900); await shot('4-領完'); ok(!(await ev(`document.querySelector('#btnWeek').classList.contains('unread')`)) && await ev(`document.querySelectorAll('#actW .an.got').length`) === 2 && await ev(`document.querySelector('[data-a=get]').disabled`), `${M.tag}：領完後紅點消失、兩個階段打勾、按鈕不能再按`)
        // 另一台裝置改過存檔（版本變新）時領取：自動同步後領到，不會多發
        for (const k of ['a', 'b']) await sql(`select public._act('${U}', 'prod', 'sign', 'ux-${k}', '{}')`); await sql(`update public.game_config set v = jsonb_set(v, '{tasks}', (select jsonb_agg(case when e ->> 'k' = 'wb' then e else e || '{"on":true}' end) from jsonb_array_elements(v -> 'tasks') e)) where k = 'act'`)
        await sql(`select public._act('${U}', 'prod', 'raid', 'r:u2', '{"part":true}')`); await sql(`select public._act('${U}', 'prod', 'enh', 'e:1', '{}', 10)`); await sql(`select public._act('${U}', 'prod', 'soul', 's:1', '{}', 3)`); await sql(`select public._act('${U}', 'prod', 'run', 'x:1', '{"win":true,"man":true,"dg":"goblin","df":1}')`)
        await sql(`update public.saves set rev = rev + 1 where user_id = '${U}'`); await ev(`__game.ACT.sync(true)`); await sleep(700); await shot('5-全部任務'); const d1 = await ev(`__game.save.dia | 0`); await ev(`__game.ACT.claim()`); await sleep(1500)
        const s2 = (await sql(`select rev, data ->> 'dia' d from public.saves where user_id = '${U}'`))[0]; ok(+s2.d === d1 + 600 && await ev(`__game.save.dia | 0`) === d1 + 600 && await ev('__game.ACCT.rev') === s2.rev, `${M.tag}：存檔版本落後時領取：自動同步再領，只發一次`, [s2, d1, await ev(`document.querySelector('.amsg').textContent`)])
        const F = JSON.parse(await ev(`JSON.stringify((() => { const l = document.querySelector('#actW .als'), f = document.querySelector('#actW .ft').getBoundingClientRect(); return { n: l.children.length, scroll: l.scrollHeight > l.clientHeight, h: l.clientHeight, ft: f.bottom <= innerHeight } })())`)); ok(F.n === 10 && F.h > 90 && F.ft, `${M.tag}：任務多時清單可以捲動，頁尾仍在畫面內`, F); ok(await ev(`[...document.querySelectorAll('#actW img, #btnWeek img')].every((i) => i.complete && i.naturalWidth > 0)`), `${M.tag}：所有圖示都載得到`)
        if (M.touch) { await size(740, 360); await sleep(700); await shot('6-橫式'); const H = JSON.parse(await ev(`JSON.stringify((() => { const w = document.querySelector('#actW .aw').getBoundingClientRect(), b = document.querySelector('[data-a=get]').getBoundingClientRect(), l = document.querySelector('#actW .als').getBoundingClientRect(); return { in: w.top >= 0 && w.bottom <= innerHeight && b.bottom <= innerHeight, l: l.height, x: b.right <= l.left } })())`)); ok(H.in && H.l > 150 && H.x, `${M.tag}橫式：左邊進度與按鈕、右邊任務`, H); await tap('#actW .wx'); await shot('7-橫式村莊'); await size(M.w, M.h) }
        else { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Escape', key: 'Escape' }); await sleep(200); ok(await ev(`!document.querySelector('#actW')`), `${M.tag}：Esc 關閉`) }
        // 停在村莊跨過 00:00：自動排一次同步
        await ev(`__game.ACT.A.day = '2000-01-01'`); await sleep(1500); ok(await ev(`__game.ACT.A.due > Date.now() + 500 && __game.ACT.A.due < Date.now() + 45000`), `${M.tag}：停在村莊跨日：隨機錯開後補問一次`)
        // 週末補發：面板歸零、提示
        await sql(`update public.act_week set wk = wk - 7; `); await sql(`insert into public.act_weeks select env, wk - 7, tiers from public.act_weeks on conflict do nothing`); await sql(`update public.act_week set got = '[25]'`); await ev(`__game.ACT.A.at = 0; __game.ACT.sync()`); await sleep(5500)
        ok((await sql(`select count(*)::int c from public.mails where title = '上週活躍獎勵補發'`))[0].c === 1 && await ev(`document.querySelector('#gtoast').textContent.includes('寄到信箱')`), `${M.tag}：上週沒領的補發到信箱並提示`, await ev(`document.querySelector('#gtoast').textContent`))
        // 村莊小瑪莉：沒有獎池＝沒有開放；有測試獎池時轉一次，存檔跟著伺服器走
        ok(await ev(`__game.VWH.test()`) === false, `${M.tag}：村莊小瑪莉沒有獎池時不開放`); await sql(`update public.game_config set v = v || '{"on":{"prod":"all"},"pool":[{"k":"none","p":0.5},{"k":"dia","n":8,"p":0.5}]}' where k = 'vwheel'`)
        await until(`!__game.ACCT.busy && !__game.ACCT.dirty`); await sql(`update public.saves set data = data || '{"gold":500000}', rev = rev + 1 where user_id = '${U}'`); await ev(`__game.VWH.test()`); await sleep(400); await tap('#vwT [data-n="10"]'); await until(`/合計/.test(document.querySelector('#vwT .vr').textContent)`)
        const s3 = (await sql(`select rev, data ->> 'gold' g, data ->> 'dia' d from public.saves where user_id = '${U}'`))[0]; ok(+s3.g === 400000 && await ev(`__game.save.gold`) === 400000 && String(await ev(`__game.save.dia`)) === s3.d && await ev('__game.ACCT.rev') === s3.rev, `${M.tag}：村莊小瑪莉測試介面轉 10 次：金幣、鑽石與存檔版本一致`, [s3, await ev(`document.querySelector('#vwT .vr').textContent`)])
        const er = await ev(`JSON.stringify(__errs)`); ok(er === '[]', `${M.tag}：沒有程式錯誤`, er)
    } catch (e) { fails++; console.log(`✗ ${M.tag} 中斷：` + e.stack.slice(0, 500)); await shot('中斷').catch(() => {}) } finally { await Promise.race([c.send('Browser.close').catch(() => {}), sleep(3000)]); kill(); await sleep(1500) } // 用瀏覽器自己的關閉指令：只停父行程會留下佔著埠的 Chrome
}
console.log(fails ? `失敗 ${fails}／${n}` : `全部通過 ${n}`); process.exit(fails ? 1 : 0)
