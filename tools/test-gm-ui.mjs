// 營運管理視窗的版面（2026-12-30）：真正的遊戲用戶端＋PGlite，只連 localhost。
//   視窗寬度與還原、左側選單／手機兩排按鈕、每一頁都打得開而且主要操作都在、危險操作取消後不會送出、隱身狀態的掛點、非 GM 打不開、獨立入口 gm.html。
//   node tools/test-gm-ui.mjs [--shots 資料夾]　　埠：54610（資料庫）5610（網頁）9610（瀏覽器）
import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from './cdp.mjs'
import { boot, sleep } from './page-boot.mjs'
const argv = process.argv.slice(2), SHOTS = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : ''
const P = { db: 54610, web: 5610, cdp: 9610 }
let bad = 0, n = 0, B = null; const ok = (v, t, x) => { n++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))); if (!v) bad++ }
const SQL = async (q) => { const r = await (await fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) })).json(); if (r && r.message) throw new Error(r.message + ' ← ' + q.slice(0, 160)); return r }
// 每一頁打開後要看得到的字（主要操作與欄位）。少一個就是功能不見了
const PAGES = {
    home: ['遊戲狀態', '待處理', '重新整理', '唯讀檢查異常', '例行整理', '保留期限清理'], events: ['待處理', '觀察中', '已結案', '全部', '測試事件', '記錄一筆營運事件'], legend: ['正在出征的玩家', '最近的事件', '重新整理'], flags: ['唯讀檢查', '記錄到清單'],
    profile: ['搜尋'], players: ['一般玩家', '測試玩家', 'GM', '寄信', '檔案', '資產', '改名', '停權'], assets: ['搜尋'],
    bugs: ['待處理', '已確認', '已修正', '重複回報', '無效回報', '背包打開後畫面卡住'], mail: ['指定玩家', '全體玩家', '寄件人', '標題', '內容', '附件', '加入', '預覽並確認'], log: ['維修補償'], voice: ['開放設定', '清空房間', '檢舉', '文字禁言中', '語音禁言中'],
    econ: ['今天', '30 天', '所有環境', '更新持有量快照', '金幣流向', '自動狩獵與手動'], res: ['每日收支', '鑽石逐筆'], stalls: ['全部', '只看某位玩家', '建立 GM 供應攤', '營業中的攤位', '收攤'], trades: ['成交紀錄'], tf: ['功能開關', '融合', '重新整理'], bless: ['功能開關'], recall: ['新增回收案件', '測試回收案件'],
    ops: ['目前狀態', '停機維護', '預覽並確認', '① 選擇處置', '暫停', '緊急停止', '恢復', '② 點選功能', '一般暫停：所有新的出征', '指定副本', '③ 確認內容', '全服緊急維護', '最近的切換與維護紀錄'], restart: ['目前的重啟倒數', '排定重啟', '幾分鐘後重啟', '重啟前幾分鐘停止副本入場', '重啟原因', '公告內容', '預覽並確認', '操作紀錄'],
    act: ['設定', '異常標記', '查個別玩家'], vwheel: ['設定', '最近 14 天', '每日'], history: ['操作紀錄', '設定變更', '監控門檻', '保存與容量']
}
try {
    B = await boot({ ports: P, limit: 240000, name: '巡路人乙' })
    const b = (x) => evaluate(B.c, x), size = (w, h, m) => B.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: !!m })
    const shot = async (nm) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await B.c.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); fs.writeFileSync(path.join(SHOTS, nm + '.jpg'), Buffer.from(r.data, 'base64')) }
    const txt = () => b(`document.querySelector('#infoBody').innerText`)
    // 一般視窗的寬度（之後要一樣）；不是 GM 打不開
    await size(1280, 720); const other = async () => { const r = []; for (const f of ['openNews', 'openStore']) { await b(`(window.__game.${f}(), 1)`); await sleep(500); r.push(await b(`(() => { const x = document.querySelector('#info .box'), c = getComputedStyle(x); return [x.offsetWidth, c.padding, c.maxHeight, document.querySelector('#infoTitle').offsetHeight, document.querySelector('#btnInfoClose').offsetHeight].join() })()`)); await b(`(document.querySelector('#btnInfoX').click(), 1)`) } return r }
    const W0 = await other(); ok(W0[0].startsWith('420,22px,'), '公告、道具商店：平常的寬度', W0)
    await b(`(document.querySelector('#btnTownGM').click(), 1)`); await sleep(500); ok(await b(`document.querySelector('#info').classList.contains('hidden') && document.querySelector('#btnTownGM').classList.contains('hidden')`), '不是 GM：沒有按鈕，也打不開')
    // 測試資料與 GM 身分
    const me = (await SQL(`select id from public.profiles limit 1`))[0].id, id = (i) => `00000000-0000-4000-8000-00000000000${i}`
    for (let i = 1; i <= 3; i++) {
        await SQL(`insert into auth.users (id, email) values ('${id(i)}', 'player${i}@example.com')`); await SQL(`insert into public.profiles (id) values ('${id(i)}') on conflict do nothing`)
        await SQL(`insert into public.saves (user_id, data) select '${id(i)}', data from public.saves where user_id = '${me}'`)
        await SQL(`insert into public.ops_events (kind, sev, title) values ('incident', ${i}, '測試事件 ${i}')`); await SQL(`insert into public.bug_reports (user_id, name, title, body) values ('${id(i)}', '測試玩家${i}', '背包打開後畫面卡住 ${i}', '內容')`)
        await SQL(`insert into public.mail_batches (sender, target, target_user, target_name, title, recipients) values ('營運', 'one', '${id(i)}', '測試玩家${i}', '維修補償 ${i}', 1)`); await SQL(`insert into public.recall_cases (title, reason, filter) values ('測試回收案件 ${i}', '測試', '{}')`)
    }
    await SQL(`insert into public.trades (env, a, b, an, bn, st) values ('prod', '${id(1)}', '${id(2)}', '甲', '乙', 'done')`); await SQL(`insert into public.stalls (env, user_id, owner, name, x, y, left_n, expires_at) values ('prod', '${id(1)}', '甲', '便宜賣', 900, 900, 1, now() + interval '5 hours')`)
    await SQL(`update public.profiles set role = 'gm' where id = '${me}'`)
    await B.c.send('Page.reload'); await B.until(`window.__game && window.__game.ACCT.ready && window.__game.ACCT.role === 'gm'`, 40000); await B.until(`(window.__game.gstate === 'town' || (document.querySelector('#btnStart').click(), false))`, 40000)
    await b(`(() => { window.__errs = []; addEventListener('error', (e) => __errs.push(e.message)); addEventListener('unhandledrejection', (e) => __errs.push('rej ' + (e.reason && e.reason.message || e.reason))); window.__rpc = []; window.__dlg = []; const o = window.OLAccount.rpc; window.OLAccount.rpc = function (k) { __rpc.push(k); return o.apply(this, arguments) }
        window.confirm = (t) => { __dlg.push(t); return !!window.__yes }; window.prompt = (t) => { __dlg.push(t); return null }; document.querySelectorAll('.qtip,.tipcard').forEach((e) => e.remove()); return 1 })()`)
    await b(`(document.querySelector('#btnTownGM').click(), 1)`); await B.until(`!!document.querySelector('#infoBody .gmnav')`, 20000)
    const click = (sel, x) => `(() => { const e = [...document.querySelectorAll('#infoBody ${sel} .gmtab')].find((z) => z.textContent === ${JSON.stringify(x)}); if (!e) return false; e.click(); return true })()`
    const tab = async (g, t) => { await B.until(click('.gmnav', g), 10000); if (t) await B.until(click('.gmsub', t), 10000) }
    const press = async (t, sel = 'button') => { const r = await b(`(() => { const e = [...document.querySelectorAll('.gmmain ${sel}')].find((z) => z.textContent.startsWith(${JSON.stringify(t)})); if (!e || e.disabled) return false; e.click(); return true })()`); if (!r) throw new Error('按不到：' + t); await sleep(350) }
    const wide = () => b(`(() => { const e = document.querySelector('#infoBody'), x = document.querySelector('#info .box'); return Math.max(e.scrollWidth - e.clientWidth, x.scrollWidth - x.clientWidth) })()`)
    // ── 每一頁 × 四種畫面
    const G = await b(`window.OL_GMO.GROUPS`), all = G.flatMap((g) => g[2].map((p) => [g[1], g[2].length > 1 ? p[1] : null, p[0]]))
    ok(all.length === 23 && all.every((p) => PAGES[p[2]]), '23 個分頁都在清單裡', all.map((p) => p[2]))
    for (const [tag, w, h, m, side] of [['PC 1280×720', 1280, 720, 0, 1], ['PC 1920×1080', 1920, 1080, 0, 1], ['手機 390×844', 390, 844, 1, 0], ['手機橫向 844×390', 844, 390, 1, 1]]) {
        await size(w, h, m); await sleep(300); const fail = [], over = []
        for (const [g, t, k] of all) {
            await tab(g, t); const want = PAGES[k]
            if (w === 1280) await B.until(`(() => { const t = document.querySelector('.gmmain') && document.querySelector('.gmmain').textContent; return t && !/載入中…/.test(t) && ${JSON.stringify(want)}.every((x) => t.includes(x)) })()`, 6000).catch(async () => fail.push([k, (await txt()).slice(0, 200)])); else await sleep(120)
            if (await wide() > 1) over.push(k); if (SHOTS) { await sleep(500); await shot(`${w}-${k}`) }
        }
        if (w === 1280) ok(!fail.length, '每一頁都打得開，主要操作都在', fail)
        ok(!over.length, `${tag}：每一頁都沒有左右溢出`, over)
        const L = await b(`(() => { const r = (s) => { const x = document.querySelector(s).getBoundingClientRect(); return [x.left, x.top, x.right, x.bottom] }; const x = r('#btnInfoX'); return { box: document.querySelector('#info .box').offsetWidth, side: r('.gmside'), main: r('.gmmain'), x, hit: document.elementFromPoint((x[0] + x[2]) / 2, (x[1] + x[3]) / 2).id, small: [...document.querySelectorAll('.gmside .gmtab')].filter((e) => e.offsetHeight < ${side ? 34 : 42}).length } })()`)
        ok(side ? L.side[2] <= L.main[0] && L.main[2] - L.main[0] > w * 0.6 * (w > 1200 ? 1180 / w : 1) : L.side[3] <= L.main[1] + 1, `${tag}：${side ? '選單在左、內容在右' : '選單在上、內容在下'}`, L)
        ok(L.hit === 'btnInfoX' && !L.small && L.box <= w, `${tag}：✕ 按得到、選單按鈕夠大`, L); if (w >= 1280) ok(L.box === 1180, `${tag}：視窗加寬`, L.box)
        // 捲到底：✕ 與選單還在畫面上；目前的分頁在選單裡看得到
        await tab('經濟與市場', '資產回收'); await tab('伺服器與緊急', '營運狀態與緊急'); await sleep(500); await b(`(document.querySelector('#info .box').scrollTop = 9999, 1)`); await sleep(150)
        const S = await b(`(() => { const at = (e) => { const r = e.getBoundingClientRect(), t = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2); return t === e }; return { y: document.querySelector('#info .box').scrollTop, x: at(document.querySelector('#btnInfoX')), on: [...document.querySelectorAll('.gmside .on')].map(at) } })()`)
        ok(S.y > 100 && S.x && S.on.every(Boolean), `${tag}：捲到底還看得到 ✕ 與目前分頁`, S)
    }
    // ── 掛點：沒有函式時不佔空間；有的時候每次重畫都呼叫
    await size(1280, 720); await tab('總覽'); { const R = await b(`(() => { const s = document.querySelector('#gmSelfBox'), r = s.getBoundingClientRect(), k = s.querySelector('button'); return [s.offsetHeight, s.innerText, !!k && k.getBoundingClientRect().right <= r.right + 1] })()`); ok(R[0] >= 34 && /隱身中/.test(R[1]) && /顯示我的角色/.test(R[1]) && R[2], '真的隱身狀態與切換鈕在選單最上方', R); await shot('1280-self') }
    await b(`(delete window.OL_GMSELF, 1)`); await tab('總覽'); ok(await b(`document.querySelector('#gmSelfBox').offsetHeight`) === 0, '沒有隱身功能時不佔空間')
    await b(`(window.__self = 0, window.OL_GMSELF = (el) => { __self++; el.textContent = '我的狀態：隱身中' }, 1)`); await tab('玩家', '角色與停權'); await tab('總覽')
    const SB = await b(`(() => { const s = document.querySelector('#gmSelfBox'), r = s.getBoundingClientRect(), q = document.querySelector('.gmnav .gmtab').getBoundingClientRect(); return [__self, s.offsetHeight, r.bottom <= q.top] })()`); ok(SB[0] >= 3 && SB[1] >= 34 && SB[2], '隱身狀態放在選單最上方，每次重畫都呼叫', SB)
    await b(`(window.OL_GMSELF = () => { throw new Error('x') }, 1)`); await tab('總覽'); ok(await b(`!!document.querySelector('.gmnav')`), '掛點出錯時面板照常'); await b(`(delete window.OL_GMSELF, 1)`)
    // ── 危險操作：取消就不送出
    const danger = async (nm, rpc, go) => { await b(`(__rpc.length = 0, __dlg.length = 0, 1)`); await go(); const r = await b(`[__dlg.length, __rpc]`); ok(r[0] > 0 && !r[1].includes(rpc), `取消不送出：${nm}`, r) }
    await danger('例行整理', 'gm_upkeep', async () => { await tab('總覽'); await sleep(500); await press('例行整理') }); await danger('保留期限清理', 'gm_upkeep', () => press('保留期限清理'))
    await tab('玩家', '角色與停權'); await B.until(`!!document.querySelector('.gmrow .btn')`, 8000)
    await danger('停權', 'gm_set_banned', () => b(`([...document.querySelectorAll('.gmrow .btn')].find((e) => e.textContent === '停權' && !e.disabled).click(), 1)`)); await danger('改名', 'gm_rename', () => press('改名'))
    await danger('改角色', 'gm_set_role', () => b(`(() => { const s = [...document.querySelectorAll('.gmrow select')].find((e) => !e.disabled); s.value = 'tester'; s.onchange(); return 1 })()`))
    await danger('收攤', 'gm_stall_close', async () => { await tab('經濟與市場', '市場'); await sleep(700); await press('收攤') }); await danger('全服緊急維護', 'gm_ops_set', async () => { await tab('伺服器與緊急', '營運狀態與緊急'); await sleep(500); await b(`(() => { const e = [...document.querySelectorAll('.gmmain input')].find((z) => z.placeholder.startsWith('原因')); e.value = '測試'; e.oninput(); return 1 })()`); await press('全服緊急維護') })
    await b(`(window.__yes = 1, 1)`); await tab('玩家', '角色與停權'); await B.until(`!!document.querySelector('.gmrow .btn')`, 8000); await b(`([...document.querySelectorAll('.gmrow .btn')].find((e) => e.textContent === '停權' && !e.disabled).click(), 1)`); await B.until(`document.querySelector('.gmrow.ban')`, 5000)
    ok((await SQL(`select count(*)::int c from public.profiles where banned`))[0].c === 1, '確認後才送出：停權'); await b(`(window.__yes = 0, 1)`)
    // ── 寄信：兩欄表單 → 預覽 → 勾選 → 發送
    await tab('玩家', '角色與停權'); await B.until(`!!document.querySelector('.gmrow .btn')`, 8000); await press('寄信'); ok(await b(`(() => { const c = [...document.querySelectorAll('.gm2c > .gmcol')].map((e) => e.getBoundingClientRect()); return c.length === 2 && c[1].left >= c[0].right })()`), '寄送郵件：PC 兩欄'); await b(`(() => { const e = [...document.querySelectorAll('.gmmail input')].find((z) => z.placeholder.startsWith('例如：維修')); e.value = '測試信'; e.oninput(); return 1 })()`); await press('加入'); await press('預覽並確認'); await sleep(500)
    ok(await b(`[...document.querySelectorAll('.gmmain button')].find((e) => e.textContent === '確認發送').disabled`), '寄信：沒有勾選不能發送'); await b(`(document.querySelector('.gmck input').click(), 1)`); await press('確認發送'); await sleep(900); ok((await SQL(`select count(*)::int c from public.mail_batches where title = '測試信'`))[0].c === 1, '寄信：勾選後送出')
    // ── 全服重啟：排定 → 倒數 → 取消
    await tab('伺服器與緊急', '全服重啟'); await B.until(`/排定重啟/.test(document.querySelector('.gmmain').textContent)`, 6000); await press('版本更新'); await b(`(() => { const e = document.querySelector('.gmmain .gmck input'); if (e.checked) e.click(); return 1 })()`); await press('預覽並確認'); await sleep(400); ok(await b(`[...document.querySelectorAll('.gmmain button')].find((e) => e.textContent === '確認排定').disabled`), '重啟：沒有勾選不能排定')
    await b(`(document.querySelector('.gmck input').click(), 1)`); await press('確認排定'); await B.until(`!!document.querySelector('.gmmain .rsnow .cd')`, 8000); ok(true, '重啟：排定後看得到倒數'); await danger('取消重啟', 'gm_restart_cancel', () => press('取消這次重啟')); await b(`(window.__yes = 1, 1)`); await press('取消這次重啟'); await B.until(`/目前沒有排定的重啟/.test(document.querySelector('.gmmain').textContent)`, 8000); ok(true, '重啟：可以取消')
    // ── 關閉後其他視窗還原
    await b(`(document.querySelector('#btnInfoX').click(), 1)`); const W1 = await other(); ok(String(W1) === String(W0), '關閉後公告、道具商店的視窗和原本一樣', [W0, W1])
    ok(!(await b('__errs')).length, '沒有程式錯誤', await b('__errs'))
    // ── 獨立入口 gm.html：同一份選單（訪客登入會被擋下，所以把本機這個測試帳號改成 Google 登入的樣子）
    await SQL(`update auth.users set is_anonymous = false, email = 'gm@example.com' where id = '${me}'`)
    await b(`(() => { for (const k of Object.keys(localStorage)) { const v = localStorage[k]; if (/"anon":true/.test(v)) localStorage[k] = v.replace('"anon":true', '"anon":false') } return 1 })()`)
    for (const [w, h, m] of [[1280, 720, 0], [390, 844, 1]]) {
        await size(w, h, m); await B.c.send('Page.navigate', { url: `http://localhost:${P.web}/gm.html?w=${w}#stalls` }); await B.until(`!!document.querySelector('#infoBody .gmnav') && /營業中的攤位/.test(document.querySelector('.gmmain').textContent)`, 20000); await sleep(200)
        ok(await b(`document.documentElement.scrollWidth <= innerWidth + 1`) && await b(`document.querySelector('.gmsub .on').textContent`) === '市場', `gm.html ${w}×${h}：打開指定分頁、沒有溢出`, await b(`document.documentElement.scrollWidth`)); await shot(`web-${w}`)
        await tab('總覽'); await B.until(`/遊戲狀態/.test(document.querySelector('.gmmain').textContent)`, 8000)
    }
} catch (e) { bad++; console.log('✗ 中斷', String(e && e.stack || e).slice(0, 900)) } finally { if (B) { await Promise.race([B.c.send('Browser.close').catch(() => { }), sleep(3000)]); B.kill() } }
console.log(`\n${n - bad} / ${n} 通過`); process.exit(bad ? 1 : 0)
