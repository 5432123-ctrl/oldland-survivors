// 正式開服 P0-01：取消討伐寶箱小瑪莉後的通關流程（真正的遊戲用戶端＋PGlite 記憶體資料庫＋無頭 Chrome）。
//   node tools/test-p0-a-flow.mjs [--mobile] [--only manual|hunt|forge] [--dg 0..3] [--df 0..2] [--shots 資料夾]
// 手動與自動狩獵各打完一場：王前加速（遊戲自己的 update），從終局王快倒下開始用真實時間看畫面。
// 保證：討伐成功 → 戰利品吸回 → 結算，中間沒有轉盤、等待按鈕、說明文字；畫面上的金幣＝伺服器入帳的金幣；自動狩獵照常回城開下一場。
// 只連本機：Chrome 的網域解析全部關掉（包含 WebSocket），頁面的後端改成本機資料庫。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CHROME, connect, evaluate } from './cdp.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : d }, MOB = argv.includes('--mobile'), ONLY = opt('only', ''), SHOTS = opt('shots', ''), DG = +opt('dg', 0), DF = +opt('df', 0)
const B = +opt('base', 54400) + (MOB ? 3 : 0), P = { db: B, web: B + 1, cdp: B + 2 }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), kids = []
let bad = 0, n = 0; const ok = (v, t, x) => { n++; if (!v) bad++; console.log((v ? '✓ ' : '✗ ') + t + (v || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 700))) }
// 先請瀏覽器自己關（啟動的行程可能會再開一個，照 PID 關不到），再停其他自己開的程序
const stop = async () => { try { const v = await (await fetch(`http://127.0.0.1:${P.cdp}/json/version`)).json(), w = new WebSocket(v.webSocketDebuggerUrl); await new Promise((r) => { w.onopen = r; setTimeout(r, 3000) }); w.send('{"id":1,"method":"Browser.close"}'); for (let i = 0; i < 25; i++) { await sleep(200); try { await fetch(`http://127.0.0.1:${P.cdp}/json/version`) } catch (_) { break } } } catch (_) { }
    for (const p of kids) try { process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']) : p.kill('SIGKILL') } catch (_) { } }
const guard = setTimeout(async () => { console.error('✗ 逾時'); await stop(); process.exit(2) }, 560000)
const node = (a) => kids.push(spawn(process.execPath, a, { cwd: ROOT, stdio: 'ignore' })), up = async (u) => { for (let i = 0; i < 600; i++) { try { await fetch(u); return } catch (_) { await sleep(200) } } throw new Error('啟動逾時 ' + u) }
const SQL = (q) => fetch(`http://localhost:${P.db}/__sql`, { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
try {
    node(['tools/pg-mock.mjs', String(P.db)]); node(['server.mjs', String(P.web)]); await up(`http://localhost:${P.db}/__state`); await up(`http://localhost:${P.web}/index.html`)
    kids.push(spawn(CHROME, ['--headless=new', `--remote-debugging-port=${P.cdp}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'olp0a-'))}`, '--window-size=1280,720', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--autoplay-policy=no-user-gesture-required', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank'], { stdio: 'ignore' }))
    await up(`http://127.0.0.1:${P.cdp}/json/version`)
    const c = await connect(P.cdp), ev = (x) => evaluate(c, x), until = async (x, ms = 30000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await ev(x).catch(() => false)) return true; await sleep(150) } throw new Error('等不到：' + x + '　目前 ' + await ev('window.__game && window.__game.gstate').catch(() => '?')) }
    const cfg = fs.readFileSync(path.join(ROOT, 'src/config.js'), 'utf8').replace(/supabaseUrl:\s*'[^']*'/, `supabaseUrl: 'http://localhost:${P.db}'`).replace(/supabaseKey:\s*'[^']*'/, "supabaseKey: 'mock'")
    c.on('Fetch.requestPaused', (e) => { const u = new URL(e.request.url), id = { requestId: e.requestId }; (/\/src\/config\.js$/.test(u.pathname) ? c.send('Fetch.fulfillRequest', { ...id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/javascript; charset=utf-8' }], body: Buffer.from(cfg).toString('base64') }) : u.hostname !== 'localhost' ? c.send('Fetch.failRequest', { ...id, errorReason: 'BlockedByClient' }) : c.send('Fetch.continueRequest', id)).catch(() => { }) })
    await c.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }); await c.send('Page.enable')
    if (MOB) { await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }) }
    const shot = async (name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); const r = await c.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, `a-${MOB ? 'mob' : 'pc'}-${name}.png`), Buffer.from(r.data, 'base64')) }
    await c.send('Page.navigate', { url: `http://localhost:${P.web}/` }); await until(`window.OL_CONFIG && window.OLAccount && window.__game && document.readyState === 'complete'`, 60000); await sleep(1500)
    if (await ev('window.OL_CONFIG.supabaseUrl') !== `http://localhost:${P.db}`) throw new Error('隔離檢查失敗')
    await ev(`(window.__errs = [], addEventListener('error', (e) => __errs.push(String(e.message))), addEventListener('unhandledrejection', (e) => __errs.push('rej ' + String(e.reason && e.reason.message || e.reason))), 1)`)
    await ev('window.OLAccount.signInGuest()'); await until(`window.__game.gstate === 'create'`, 60000)
    await ev(`(async () => { const g = window.__game; g.crPick('knight'); const i = document.querySelector('#crName'); i.value = '巡路人甲'; i.dispatchEvent(new Event('input', { bubbles: true })); if (g.CR.upd) g.CR.upd(); await g.CR.submit(); return 1 })()`); await until(`window.__game.gstate === 'town'`, 60000)
    await ev(`(() => { const g = window.__game; g.save.q = Object.assign(g.save.q || {}, { done: 1, old: 1 }); return 1 })()`)
    await SQL(`update public.game_config set v = jsonb_set(jsonb_set(v, '{on,prod}', '"all"'), '{unl,prod}', '"all"') where k = 'hunt'`)
    await SQL(`insert into public.run_firsts (user_id, dungeon, diff) select p.id, d, x from public.profiles p, unnest(array['goblin', 'crypt', 'castle', 'forge']) d, generate_series(0, 2) x on conflict do nothing`)
    await ev(`(async () => { const g = window.__game; g.ACCT.firsts = g.ACCT.firsts || new Set(); for (const d of ['goblin', 'crypt', 'castle', 'forge']) for (const x of [0, 1, 2]) g.ACCT.firsts.add(d + '@' + x); await g.HUNT.sync(true); await import('/tools/sim-battle-page.js'); await import('/tools/promo-scenes.js'); return 1 })()`)
    // ann＝登入時的公告視窗，和通關流程無關（自動操作不會去關它）：截圖前藏起來
    await ev(`(document.head.insertAdjacentHTML('beforeend', '<style>#ann{display:none!important}</style>'), 1)`)
    // 記錄：每 0.1 秒一筆狀態；所有伺服器呼叫的名稱
    await ev(`(() => { const T = window.__T = { st: [], rpc: [], ui: [] }, f0 = window.fetch; window.fetch = (u, o) => { const m = String(u && u.url || u).match(/\\/rpc\\/([a-z_0-9]+)/); if (m) T.rpc.push(m[1]); return f0(u, o) }
        const vis = (e) => !!e && !e.classList.contains('hidden') && e.getClientRects().length > 0
        setInterval(() => { const g = window.__game, G = g.Gx; T.st.push([performance.now(), g.gstate, G && G.endT > 0 ? 1 : 0, G ? Math.floor(G.gold) : 0]); if (document.querySelector('#wheel, #endbar, .wmid')) T.ui.push('舊介面'); if (G && G.endT > 0 && g.gstate === 'play') for (const b of document.querySelectorAll('.screen')) if (vis(b) && b.id !== 'ann') T.ui.push('遮罩 ' + b.id) }, 100); return 1 })()`)
    const boost = `const G = g.Gx; G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; for (const k of ['atk', 'hp', 'def']) G.gear[k] *= ${[1, 6, 14, 24][DG] * [1, 3, 9][DF]}; G.p.maxHp = G.p.hp = ${380 * [1, 6, 14, 24][DG] * [1, 3, 9][DF]}; g.calcStats()`
    // 加速到終局王快倒下（剩 3% 生命），之後交給真實時間
    const ff = `const p0 = performance.now, lock = (f) => { performance.now = () => p0.call(performance) + 1e6; try { f() } finally { performance.now = p0 } }
        const H = g.HUNT, st = { t: 0, a: 0, side: 1, near: 1e9 }, low = () => g.Gx.enemies.some((e) => e.tier === 2 && !e.dying && e.hp > 0 && e.hp < e.maxHp * 0.03); let k = 0
        while (!G.over && !G.won && !low() && !G.p.dead) { if (g.gstate === 'levelup') lock(() => g.choose(H.pickCard(g.choices))); else if (g.gstate === 'chest') lock(() => g.chestPick(H.pickBuff(g.choices))); else if (g.gstate !== 'play') { await new Promise((r) => setTimeout(r, 100)); continue } else { if (!G.run.hunt) { window.SIM.steer(G, window.SIM.SKILL.good, st, 1 / 30, 'A'); g.joy.on = true; g.joy.ox = g.joy.oy = 0; g.joy.x = Math.cos(st.a) * 60; g.joy.y = Math.sin(st.a) * 60 } g.update(1 / 30) } if (++k % 90 === 0) await new Promise((r) => setTimeout(r, 0)) }
        g.joy.on = false; g.joy.x = g.joy.y = 0; if (G.run.q) await Promise.race([G.run.q, new Promise((r) => setTimeout(r, 30000))]); return { t: Math.round(G.t), won: !!G.won, dead: !!G.p.dead, lvl: G.p.lvl }`
    const finish = async (name, hunt) => {
        const r0 = await ev(`(async () => { const g = window.__game; ${boost}; await new Promise((r) => { const t = setInterval(() => { if (G.run.id) { clearInterval(t); r() } }, 100) }); return G.run.id })()`)
        await SQL(`update public.runs set started_at = now() - interval '900 seconds' where id = '${r0}'`); if (hunt) await SQL(`update public.hunt_runs set at = now() - interval '900 seconds' where run = '${r0}'`)
        const f = await ev(`(async () => { const g = window.__game, G = g.Gx; ${ff} })()`); ok(!f.dead, `${name}：打到終局王（${f.t} 秒、戰場 ${f.lvl} 級）`, f)
        const before = (await SQL(`select (data ->> 'gold')::numeric::int g from public.saves`))[0].g
        await ev(`(window.__T.st.length = 0, window.__T.ui.length = 0, 1)`)
        if (!hunt) await ev(`(psAuto({ mech: 'A' }), 1)`)
        await until(`window.__game.Gx && window.__game.Gx.won`, 60000); const t0 = Date.now()
        await sleep(700); await shot(name + '-1-win'); await sleep(1300); await shot(name + '-2-loot')
        const mid = await ev(`(() => { const G = window.__game.Gx; return { st: window.__game.gstate, endT: G.endT > 0, items: G.items.length, wait: G.run.wait | 0 } })()`)
        await until(`window.__game.gstate === 'over'`, 15000); const el = (Date.now() - t0) / 1000
        ok(el >= 2.5 && el <= 9.5, `${name}：王倒下 ${el.toFixed(1)} 秒後自動進結算（3～9 秒，不用按任何按鈕）`, [el, mid])
        await until(`!document.querySelector('#btnMenu').disabled`, 20000); await sleep(400); await shot(name + '-3-over')
        if (!hunt) await ev(`(psStop(), 1)`)
        const T = await ev(`window.__T`), G = await ev(`(() => { const G = window.__game.Gx; return { gold: Math.floor(G.gold), cD: Math.round(G.stat.cD || 0), left: G.items.filter((i) => i.type === 'coin').length, loot: (G.lootDone || []), txt: document.querySelector('#over').innerText } })()`)
        G.gold = Math.max(...T.st.map((x) => x[3])) // 結算後 G.gold 會歸零：用戰場上最後看到的數字
        const seq = T.st.map((x) => x[1]).filter((x, i, a) => x !== a[i - 1]); ok(!seq.includes('wheel') && !T.ui.length, `${name}：沒有轉盤狀態、舊介面或遮住戰場的畫面`, [seq, T.ui.slice(0, 5)])
        const wi = T.st.findIndex((x) => x[2]), after = T.st.slice(wi).map((x) => x[1]).filter((x, i, a) => x !== a[i - 1]); ok(after[0] === 'play' && after[1] === 'over', `${name}：討伐成功後只有「戰場 → 結算」，沒有跳出選卡或寶箱`, after)
        ok(!T.rpc.includes('run_respin'), `${name}：沒有呼叫 run_respin`)
        const rr = (await SQL(`select r.settled_at is not null as s, r.outcome, r.board, r.wheel, r.spins, r.loot, r.stones, r.lords, (select (data ->> 'gold')::numeric::int from public.saves v where v.user_id = r.user_id) as g from public.runs r where r.id = '${r0}'`))[0]
        const C = await ev(`(() => { const D = window.OL_LOOT.CFG.dg[window.__game.Gx.run.dg]; return { clear: D.clear[${hunt ? 0 : DF}], dg: window.__game.Gx.run.dg } })()`)
        ok(rr.s && rr.outcome === 'win' && rr.lords === 1 && rr.board == null && rr.wheel == null && !rr.spins && rr.loot.every((x) => x[2] === 0), `${name}：伺服器正常勝利結算，沒有盤面與轉盤戰利品`, rr)
        ok(G.gold > 0 && G.left === 0 && rr.g - before === G.gold + C.clear, `${name}：畫面撿到的金幣 ${G.gold}＋通關 ${C.clear}＝伺服器入帳 ${rr.g - before}（地上沒有剩下的金幣）`, { rr, before, G })
        ok(new RegExp('\\+' + (G.gold + C.clear)).test(G.txt.replace(/,/g, '')) && !/寶箱|轉盤|小瑪莉|抽取|立即結算/.test(G.txt), `${name}：結算畫面的金幣相同，沒有轉盤的文字`, G.txt)
        return { el, G, rr }
    }
    if (!ONLY || ONLY === 'manual') {
        await sleep(3000); await ev(`(window.__game.start(${DG}, ${DF}), 1)`); await until(`window.__game.gstate === 'play'`, 40000); await finish('manual', false)
        await ev(`(document.querySelector('#btnMenu').click(), 1)`); await until(`window.__game.gstate === 'town'`, 20000); ok(true, 'manual：按「返回城鎮」回村莊'); await sleep(4000)
    }
    if (!ONLY || ONLY === 'hunt') {
        await ev(`(async () => { const g = window.__game; g.HUNT.openWin(); await g.HUNT.sync(true); return 1 })()`); await sleep(1200); await shot('hunt-0-window')
        const w = await ev(`document.querySelector('#huntBody').innerText`); ok(!/寶箱|轉盤|小瑪莉|轉動/.test(w), 'hunt：設定視窗沒有討伐寶箱的選項與說明', w)
        await ev(`(() => { const g = window.__game; g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', sp: 3, pot: false, nf: false, runs: 0, min: 0 }); g.HUNT.closeWin(); g.HUNT.start(); return 1 })()`) // sp：舊設定殘留也不影響
        await until(`window.__game.gstate === 'play'`, 60000); await sleep(1000); await finish('hunt', true)
        await until(`window.__game.gstate === 'town'`, 30000); await sleep(500); await shot('hunt-4-town'); await until(`window.__game.gstate === 'play' && window.__game.HUNT.HN.runs === 1`, 40000)
        const s = await ev(`(() => { const H = window.__game.HUNT.HN; return { on: H.on, runs: H.runs, wins: H.wins, gold: H.gold } })()`); ok(s.on && s.runs === 1 && s.wins === 1, 'hunt：自動回城並開始下一場，計入 1 場勝利', s); await sleep(800); await shot('hunt-5-next')
    }
    if (!ONLY || ONLY === 'forge') { // 鐵匠：畫面的費用＝設定的費用，手機寬度放得下
        await ev(`(() => { const g = window.__game; if (g.HUNT.HN.on) g.HUNT.stop('user'); return 1 })()`).catch(() => { }); if (await ev(`window.__game.gstate !== 'town'`)) { await ev(`(async () => { const g = window.__game; g.Gx.over = true; g.setState('over'); g.enterTown(true); return 1 })()`); await until(`window.__game.gstate === 'town'`, 20000); await sleep(4000) }
        const K = await ev(`(() => { const I = window.__game.ITEMS; return Object.keys(I).find((k) => I[k].q === 3 && I[k].slot === 'weapon' && I[k].cls === 'knight') || Object.keys(I).find((k) => I[k].q === 3 && I[k].slot === 'weapon') })()`)
        const bagJ = JSON.stringify([[1, K, 14], [2, 'stone', 0]].map(([u, k, e]) => k === 'stone' ? { u: 9000 + u, k, n: 200 } : { u: 9000 + u, k, e }))
        await ev(`(() => { const g = window.__game, s = g.save; s.gold = 5000000; const L = ${bagJ}; L.forEach((o, i) => { s.bag[i] = o }); g.openForge(); return 1 })()`); await sleep(1500); await ev(`(() => { const e = [...document.querySelectorAll('#forge [data-k]')].find((x) => x.dataset.k === 'b0'); if (e) e.click(); return !!e })()`); await sleep(500); await shot('forge-1')
        const t = await ev(`document.querySelector('#forge').innerText.replace(/,/g, '')`); ok(/100000/.test(t), 'forge：+14 → +15 顯示 100,000 金幣', t)
        await ev(`(() => { const b = document.querySelector('#forge [data-rules="1"]'); if (b) b.click(); return !!b })()`); await sleep(600); await shot('forge-2-rules')
        const R = await ev(`(() => { const tb = document.querySelector('.frules table'); if (!tb) return null; const w = tb.getBoundingClientRect(), p = document.querySelector('.frules'); return { g: [...tb.querySelectorAll('tbody tr')].map((x) => +x.children[4].innerText.replace(/,/g, '')), fit: w.right <= innerWidth + 1 || p.scrollWidth > p.clientWidth, want: window.OL_LOOT.CFG.enh.g } })()`)
        ok(R && JSON.stringify(R.g) === JSON.stringify(R.want), 'forge：規則表 +1～+15 的金幣和設定相同', R); ok(R && R.fit, 'forge：規則表沒有超出畫面', R)
    }
    const errs = await ev('window.__errs'); ok(!errs.length, '沒有程式錯誤', errs)
} catch (e) { bad++; console.log('✗ ' + (e.stack || e)) }
clearTimeout(guard); await stop(); console.log(`\n${n - bad}／${n} 項通過`); process.exit(bad ? 1 : 0)
