// P0-17 三級處置與 P0-09 不限時（開發線 E，2026-12-28）的瀏覽器測試：真正的遊戲用戶端＋PGlite，只連 localhost。
//   一個瀏覽器是玩家、一個是 GM；GM 用「營運管理」的畫面操作（不直接呼叫函式），玩家端看實際反應。
//   node tools/test-p0-e-ui.mjs [--shots 資料夾]　　埠：54440（資料庫）54441（網頁）54442～54449 之中兩個空的（瀏覽器）
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : ''
let kills = [], bad = 0, n = 0; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))); if (!v) bad++ }
const SQL = (q) => fetch('http://localhost:54440/__sql', { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const CDP = []; for (let p = 54442; p < 54450 && CDP.length < 2; p++) if (await new Promise((r) => { const s = net.createServer().once('error', () => r(false)).listen(p, '127.0.0.1', () => s.close(() => r(true))) })) CDP.push(p) // 找兩個空的埠
try {
    const A = await boot({ ports: { db: 54440, web: 54441, cdp: CDP[0] }, limit: 560000, name: '玩家甲' }); kills.push(A)
    const B = await boot({ ports: { db: 54440, web: 54441, cdp: CDP[1] }, share: 0, limit: 540000, name: '巡路人乙' }); kills.push(B)
    const a = (x) => evaluate(A.c, x), b = (x) => evaluate(B.c, x)
    const shot = async (P, nm) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await P.c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, nm + '.png'), Buffer.from(r.data, 'base64')) }
    const size = (P, w, h, m) => P.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing`)
    await SQL(`update public.profiles set role = 'gm' where name = '巡路人乙'`)
    // ── GM：進營運管理
    await B.c.send('Page.reload'); await B.until(`window.__game && ['town','menu'].includes(window.__game.gstate) && window.__game.ACCT.ready && window.__game.ACCT.role === 'gm'`, 40000)
    await b(`(window.confirm = () => true, window.__ans = '', window.prompt = (t) => { window.__ask = t; const m = /請輸入：(.+)$/.exec(t); return m ? m[1] : '' }, 1)`)
    if (await b(`window.__game.gstate`) === 'menu') { await b(`(window.__game.enterTown ? window.__game.enterTown() : document.querySelector('#btnStart').click(), 1)`); await B.until(`window.__game.gstate === 'town'`, 20000) }
    await b(`(document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()), document.querySelector('#btnTownGM').click(), 1)`)
    const tab = async (g, t) => { const clk = (sel, x) => `(() => { const e = [...document.querySelectorAll('#infoBody ${sel} .gmtab')].find((z) => z.textContent === ${JSON.stringify(x)}); if (!e) return false; e.click(); return true })()`; await B.until(clk('.gmnav', g), 25000); if (t) await B.until(clk('.gmsub', t), 8000); await sleep(600); await B.until(`!document.querySelector('#infoBody').innerText.includes('載入中')`, 20000); await sleep(300) }
    const press = async (t) => { const r = await b(`(() => { const e = [...document.querySelectorAll('#infoBody button')].findLast((z) => z.textContent.replace(/・(暫停|停止)$/, '') === ${JSON.stringify(t)} && !z.closest('.gmnav,.gmsub')); if (!e) return false; e.click(); return true })()`); if (!r) throw new Error('GM 畫面沒有按鈕：' + t); await sleep(300); await B.until(`!document.querySelector('#infoBody').innerText.includes('載入中')`, 20000); await sleep(200) }
    const put = (ph, v) => b(`(() => { const e = [...document.querySelectorAll('#infoBody input')].find((z) => z.placeholder.startsWith(${JSON.stringify(ph)})); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input')); return 1 })()`)
    const txt = () => b(`document.querySelector('#infoBody').innerText`)
    const apply = async (why, msg) => { await put('原因', why); await put('給玩家看的說明', msg || ''); const t = await b(`(() => { const e = [...document.querySelectorAll('#infoBody button')].find((z) => /^(套用|恢復全部)/.test(z.textContent)); const t = e.textContent; e.click(); return t })()`); await sleep(1500); return t }
    await tab('伺服器與緊急', '營運狀態與緊急'); let T = await txt()
    ok(['出征與戰鬥', '自動狩獵', '即時交易與贈送', '村莊小瑪莉', '每週活躍度', '世界 BOSS', '① 選擇處置', '緊急停止'].every((x) => T.includes(x)), 'GM 畫面：三級處置與完整功能清單', T.slice(0, 500)); await shot(B, 'gm-ops-desktop')
    // ── 玩家：不限時的自動狩獵
    await a(`(async () => { const g = window.__game; window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push('rej ' + (e.reason && e.reason.message || e.reason)))
        g.ACCT.firsts = g.ACCT.firsts || new Set(); g.ACCT.firsts.add('goblin@0'); g.Q.dlg = false; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove())
        setInterval(() => { const G = g.G; if (G && G.run && !G.__g) { G.__g = 1; G.gear = { atk: 200, crit: 8, hp: 9000, def: 200, regen: 9, spd: 9, dmg: 50, critd: 15, magnet: 20 }; g.calcStats(); G.p.hp = G.p.maxHp } }, 100); await g.HUNT.sync(true); g.HUNT.openWin(); return 1 })()`); await sleep(800)
    const BADW = /免費|月卡|剩餘|今日|60 分/; T = await a(`document.querySelector('#huntBody').innerText`); ok(T.includes('不限時') && !BADW.test(T.replace(/60 分/g, '')), '狩獵視窗：不限時，沒有每日額度、月卡、剩餘時間的文字', T); await shot(A, 'hunt-win-desktop')
    await size(A, 390, 844, 1); await sleep(400); await shot(A, 'hunt-win-mobile'); await size(A, 1100, 700)
    await a(`(window.__game.HUNT.start(), 1)`); await A.until(`window.__game.gstate === 'play' && window.__game.HUNT.driving()`, 60000); await sleep(1200)
    T = await a(`document.querySelector('#hunthud').innerText`); ok(/自動狩獵中/.test(T) && !BADW.test(T), '戰鬥中的狀態列：沒有剩餘時間', T); await shot(A, 'hunt-battle')
    const back = (s = 400) => SQL(`update public.runs set started_at = started_at - interval '${s} seconds' where settled_at is null`)
    const kill1 = () => a(`(() => { const g = window.__game; g.G.gold = 40; g.spawnBoss(1); const e = g.G.enemies.find((o) => o.d.boss); e.x = g.G.p.x + 60; e.y = g.G.p.y; e.hp = 1; g.hitEnemy(e, 50); return 1 })()`)
    await back(); await a(`(window.__game.G.gold = 40, 1)`); await sleep(500)
    // ── 緊急停止自動狩獵（GM 用畫面操作）
    await press('正式站'); await press('緊急停止'); await press('自動狩獵'); T = await txt(); ok(/緊急停止：自動狩獵/.test(T), 'GM：確認內容寫明這次的變更'); await shot(B, 'gm-ops-stop')
    T = await apply('狩獵結算異常', '自動狩獵維修中，預計 30 分鐘。'); T = await txt(); ok(/緊急停止：自動狩獵/.test(T) && T.includes('狩獵結算異常') && T.includes('巡路人乙'), 'GM：目前狀態列出處置、原因、操作者', T.slice(0, 600)); await shot(B, 'gm-ops-stopped')
    await kill1(); await A.until(`window.__game.gstate === 'over'`, 20000); await sleep(2500); T = await a(`document.querySelector('#over').innerText`); ok(/恢復後會自動發放/.test(T), '玩家：下一次和伺服器往來時安全結束，結算畫面說明收穫保留', T); await shot(A, 'stop-over')
    ok(await a(`!document.querySelector('#btnMenu').disabled`), '玩家：可以回城，沒有卡住')
    await A.until(`window.__game.gstate === 'town'`, 30000); await sleep(1500); T = await a(`document.body.innerText`); ok(await a(`!window.__game.HUNT.HN.on && window.__game.HUNT.HN.why === 'ops'`) && /暫停中/.test(T), '玩家：回到村莊，自動狩獵停下並說明原因', await a(`window.__game.HUNT.HN.why`)); await shot(A, 'stop-town')
    ok((await SQL(`select settled_at, stop_at from public.runs order by started_at desc limit 1`))[0].settled_at === null && (await a(`Object.keys(localStorage).filter((k) => k.endsWith('-runs')).map((k) => localStorage[k]).join('')`)).includes('p_gold'), '停止期間：場次與金幣都還留著')
    // 手動出征不受影響
    const manual = async () => { await a(`(document.querySelectorAll('.aclose').forEach((e) => e.click()), window.__game.HUNT.closeWin(), 1)`); await sleep(400); await a(`(window.__game.openExp(0), 1)`); await A.until(`!!document.querySelector('#exped [data-go]:not([disabled])')`, 15000); await a(`(document.querySelector('#exped [data-go]').click(), 1)`) }
    await SQL(`update public.runs set started_at = started_at - interval '1 hour' where settled_at is not null`)
    await manual(); await A.until(`window.__game.gstate === 'play' && window.__game.G.run && window.__game.G.run.id`, 30000).then(() => ok(true, '玩家：手動出征照常')).catch((e) => ok(false, '玩家：手動出征照常', String(e)))
    // ── 一般暫停：進行中的打完、正常結算
    await press('全部恢復'); await press('一般暫停：所有新的出征'); T = await apply('一般維修', ''); T = await txt(); ok(/暫停：.*副本出征/.test(T) && !/緊急停止：自動/.test(T.split('① ')[0].split('最近的切換')[0].split('狀態：')[0]), 'GM：恢復狩獵並改成一般暫停'); await shot(B, 'gm-ops-paused')
    await back(300); await kill1(); await sleep(2500); ok(await a(`['play','levelup','chest','wheel'].includes(window.__game.gstate)`), '一般暫停：進行中的戰鬥繼續', await a(`window.__game.gstate`))
    await a(`(() => { const g = window.__game; g.G.quit = true; g.gstate !== 'play' && (g.gstate = 'play'); g.gameOver(); return 1 })()`); await sleep(3500); T = await a(`document.querySelector('#over').innerText`); ok(/帶回的金幣/.test(T), '一般暫停：照常結算', T); await A.until(`window.__game.gstate === 'town'`, 30000); await sleep(1500)
    const r1 = (await SQL(`select count(*)::int c from public.runs`))[0].c; await manual(); await sleep(3500); ok((await SQL(`select count(*)::int c from public.runs`))[0].c === r1 && (await a(`window.__game.gstate`) !== 'play' || await a(`!window.__game.G.run.id`)), '一般暫停：不能開新的一場', await a(`window.__game.gstate`)); await shot(A, 'pause-town')
    ok(await a(`/暫停中/.test(document.body.innerText)`), '玩家：看得到簡短的說明')
    // 恢復 → 停止期間保留的收穫自動發放
    if (await a(`window.__game.gstate`) !== 'town') { await a(`(window.__game.enterTown(true), 1)`); await sleep(1000) }
    await press('全部恢復'); await apply('維修完成', ''); await a(`(window.OLAccount.onOps && window.OLAccount.onOps(), 1)`)
    await A.until(`!Object.keys(localStorage).some((k) => k.endsWith('-runs'))`, 60000).catch(() => { }); await sleep(2000)
    ok((await SQL(`select count(*)::int c from public.runs where settled_at is null`))[0].c === 0 && (await SQL(`select outcome from public.runs where stop_at is not null`)).every((x) => x.outcome === 'stop'), '恢復後：保留的場次自動補發', await SQL(`select outcome, settled_at, stop_at from public.runs`)); await shot(A, 'resumed-town')
    // ── 指定功能停用
    await press('暫停'); await press('商店'); await apply('商店檢查', ''); ok(/暫停：商店/.test(await txt()), 'GM：指定功能停用'); const r0 = await a(`window.OLAccount.rpc('shop_buy', { p_k: 'potion1', p_rev: window.__game.ACCT.rev, p_n: 1 })`); ok(r0.reason === 'ops', '玩家：商店被擋', r0); await sleep(1500); await shot(A, 'shop-paused')
    await press('全部恢復'); await apply('檢查完成', '')
    // ── GM 其他頁面，桌機與手機
    for (const [w, h, mob, tag] of [[1100, 700, 0, 'desktop'], [390, 844, 1, 'mobile']]) {
        await size(B, w, h, mob); await sleep(400)
        const wide = () => b(`(() => { const e = document.querySelector('#infoBody'); return e.scrollWidth - e.clientWidth })()`)
        await tab('伺服器與緊急', '營運狀態與緊急'); await press('緊急停止'); await press('自動狩獵'); ok(await wide() <= 1, `${tag}：營運狀態頁沒有超出寬度`, await wide()); await b(`(document.querySelector('.opsbr').scrollIntoView(), 1)`); await sleep(200); await shot(B, 'gm-ops-form-' + tag); await press('自動狩獵')
        await tab('經濟與市場', '經濟'); await sleep(1500); T = await txt(); if (tag === 'desktop') ok(T.includes('自動狩獵與手動'), '經濟頁：自動與手動對照', T.slice(0, 400)); await b(`(() => { const e = [...document.querySelectorAll('#infoBody .gml')].find((z) => z.textContent.startsWith('自動狩獵與手動')); if (e) e.scrollIntoView(); return 1 })()`); await sleep(300); await shot(B, 'gm-econ-' + tag)
        await tab('經濟與市場', '收支與鑽石'); await sleep(1000); T = await txt(); if (tag === 'desktop') ok(T.includes('依來源') && T.includes('副本結算'), '收支頁：每日依來源', T.slice(0, 500)); ok(await wide() <= 1, `${tag}：收支頁沒有超出寬度`); await shot(B, 'gm-res-' + tag)
        await press('鑽石逐筆'); await sleep(800); await shot(B, 'gm-dia-' + tag); ok(!/載入失敗/.test(await txt()), `${tag}：鑽石逐筆`); await press('每日收支')
        await tab('紀錄'); await press('保存與容量'); await sleep(900); T = await txt(); ok(T.includes('資料庫容量') && T.includes('長期'), `${tag}：保存與容量`, T.slice(0, 300)); await shot(B, 'gm-retain-' + tag); await press('操作紀錄')
    }
    ok(!(await a('window.__errs')).length, '玩家端沒有程式錯誤', await a('window.__errs'))
} catch (e) { bad++; console.log('✗ 中斷', String(e && e.stack || e).slice(0, 900)) } finally { for (const k of kills) { await Promise.race([k.c.send('Browser.close').catch(() => {}), sleep(3000)]); k.kill() } }
console.log(`\n${n - bad} / ${n} 通過`); process.exit(bad ? 1 : 0)
