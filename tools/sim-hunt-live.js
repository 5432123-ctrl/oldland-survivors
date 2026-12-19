// 自動狩獵「完整流程」測試工具（本機用）：在遊戲頁面裡載入，跑真正的開場→戰鬥→轉盤→結算→回城→再出征。
//   需要：本機靜態伺服器＋tools/pg-mock.mjs（頁面的 src/config.js 指向它），已登入並在城鎮。
//   await import('/tools/sim-hunt-live.js'); await huntLive.setup(); huntLive.run({ runs: 20, fast: true })
// fast: true  → 用程式推進遊戲時間（一場約 20 秒），並把伺服器場次的開始時間往前調，讓結算的時間檢查通過
// fast: false → 真實時間：照實際經過的時間推進（預覽窗格在背景時畫面更新會被瀏覽器降速，所以由這裡補推進）
// 每場記錄：記憶體用量、畫面元素數、仍存活的舊場次物件數（WeakRef：場次物件沒被回收＝有東西還抓著它）
const g = window.__game, H = g.HUNT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const SQL = (q) => fetch((window.OL_CONFIG.supabaseUrl) + '/__sql', { method: 'POST', body: JSON.stringify({ q }) }).then((r) => r.json())
const tick = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0) })
const heap = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0)
const L = { rows: [], done: false, errs: [], refs: [], stopAsk: false }
window.addEventListener('error', (e) => L.errs.push(String(e.message).slice(0, 160)))
window.addEventListener('unhandledrejection', (e) => L.errs.push('rej ' + String(e.reason && e.reason.message || e.reason).slice(0, 160)))
const alive = () => L.refs.filter((w) => w.deref()).length
// 逼瀏覽器做一次完整回收：配置大量短命物件（沒有 gc() 可呼叫）
async function pressure() { for (let k = 0; k < 6; k++) { let j = []; for (let i = 0; i < 200; i++) j.push(new Array(20000).fill(i)); j = null; await sleep(60) } }
async function setup({ card = true } = {}) {
    await SQL("update public.profiles set role = 'tester' where id is not null")
    await SQL(`update public.game_config set v = jsonb_set(v, '{on,prod}', '"all"') where k = 'hunt'`)
    if (card) await SQL(`update public.game_config set v = jsonb_set(v, '{unl,prod}', '"all"') where k = 'hunt'`) // 測試用：不限時（不走月卡，省掉寄信）
    await SQL("insert into public.run_firsts (user_id, dungeon, diff) select id, 'goblin', 0 from public.profiles on conflict do nothing") // 自動狩獵只開放通關過的副本・難度
    if (g.ACCT.firsts) g.ACCT.firsts.add('goblin@0'); else g.ACCT.firsts = new Set(['goblin@0'])
    await H.sync(true); return H.HN.view
}
async function oneFast(G) {
    const p = G.p
    G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; p.maxHp = p.hp = 380; g.calcStats()
    await SQL(`update public.runs set started_at = now() - interval '700 seconds' where id = '${G.run.id}'`)
    await SQL(`update public.hunt_runs set at = now() - interval '700 seconds' where run = '${G.run.id}'`)
    const pn = performance.now, lock = (f) => { performance.now = () => pn.call(performance) + 1e6; try { f() } finally { performance.now = pn } }
    let n = 0
    while (g.G === G && !G.over && g.state !== 'over' && !L.stopAsk) {
        if (g.state === 'levelup') lock(() => g.choose(H.pickCard(g.choices)))
        else if (g.state === 'chest') lock(() => g.chestPick(H.pickBuff(g.choices)))
        else if (g.state === 'wheel' || g.state === 'pause') { await sleep(250); continue }
        else g.update(1 / 30)
        if (++n % 60 === 0) await tick()
    }
}
async function oneReal(G, gear) {
    if (gear) { G.gear = { atk: 30, crit: 8, hp: 122, def: 12, regen: 0.18, spd: 9, dmg: 10, critd: 15, magnet: 20 }; G.p.maxHp = G.p.hp = 380; g.calcStats() }
    // 真實時間：遊戲自己的畫面迴圈有在跑就不插手；被降速（兩次更新間隔 > 0.25 秒）才補推進
    let last = performance.now(), lt = G.t
    while (g.G === G && !G.over && g.state !== 'over' && !L.stopAsk) {
        await sleep(100)
        const now = performance.now(), el = (now - last) / 1000; last = now
        if (g.state !== 'play') { lt = G.t; continue }
        const adv = G.t - lt, lack = el - adv
        if (lack > 0.05) { let r = Math.min(lack, 2); while (r > 0 && g.state === 'play' && !G.over) { g.update(Math.min(1 / 30, r)); r -= 1 / 30 } }
        lt = G.t
    }
}
async function run({ runs = 10, fast = true, cfg = {}, gear = true, clean = true, press = true } = {}) {
    L.rows = []; L.done = false; L.stopAsk = false; L.refs = []; L.t0 = Date.now()
    g.setPut('hunt', { ...(g.setOf().hunt || {}), st: 'atk', runs: 0, min: 0, pot: false, nf: false, ...cfg })
    if (!H.HN.on) H.start()
    for (let i = 0; i < runs && !L.stopAsk; i++) {
        for (let k = 0; k < 600 && g.state !== 'play' && H.HN.on; k++) await sleep(100)
        if (!H.HN.on || g.state !== 'play') { L.rows.push({ i: i + 1, r: 'no-start', why: H.HN.why, state: g.state }); break }
        const G = g.G; for (let k = 0; k < 80 && !G.run.id; k++) await sleep(100)
        if (!G.run.id) { L.rows.push({ i: i + 1, r: 'no-run-id', why: H.HN.why }); break }
        L.refs.push(new WeakRef(G))
        const w0 = Date.now()
        if (fast) await oneFast(G); else await oneReal(G, gear)
        const row = { i: i + 1, won: !!G.won, dead: !!(G.p && G.p.dead), t: Math.round(G.t), wall: Math.round((Date.now() - w0) / 1000) }
        for (let k = 0; k < 400 && !(g.state === 'play' && g.G !== G) && H.HN.on; k++) { await sleep(250); if (clean && k % 8 === 0) await SQL('delete from public.runs where settled_at is not null') }
        if (press) await pressure()
        Object.assign(row, { heap: heap(), dom: document.getElementsByTagName('*').length, alive: alive(), on: H.HN.on, why: H.HN.why || '' })
        L.rows.push(row)
        if (!H.HN.on) break
    }
    L.ms = Date.now() - L.t0; L.end = H.HN.end && { why: H.HN.end.why, runs: H.HN.end.runs }; L.view = H.HN.view && { used: H.HN.view.used_s, left: H.HN.view.left_s, runs: H.HN.view.runs }
    L.done = true; return L
}
const brief = () => ({ done: L.done, n: L.rows.length, rows: L.rows.map((r) => [r.i, r.r || (r.won ? 'W' : r.dead ? 'D' : '-'), 't' + r.t, 'w' + r.wall, 'heap' + r.heap, 'dom' + r.dom, 'alive' + r.alive, r.why || ''].join(' ')), end: L.end, view: L.view, errs: L.errs.slice(0, 6), min: Math.round((Date.now() - (L.t0 || Date.now())) / 60000) })
window.huntLive = { L, SQL, sleep, setup, run, brief, heap, alive, pressure, stop() { L.stopAsk = true; H.stop('manual') } }
