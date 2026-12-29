// 流量管理（src/flow.js，T-W04）的單元測試：用假的時鐘與亂數，不連網路
// 執行：node tools/test-flow.mjs
import fs from 'fs'
// src/flow.js 是瀏覽器腳本（package.json 是 ES module，不能 require）：直接執行它，從 globalThis 取
new Function(fs.readFileSync(new URL('../src/flow.js', import.meta.url), 'utf8'))()
const F = globalThis.OL_FLOW
let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓ ' + m) } else { fail++; console.log('✗ ' + m) } }
function mk(rv) {
    const C = { t: 1e6, slept: [], r: rv == null ? 0.5 : rv }
    const f = F.make({ now: () => C.t, rand: () => C.r, sleep: async (ms) => { C.slept.push(ms); C.t += ms } })
    return { f, C }
}
// 分類
ok(F.cls('wb_info') === 'bg' && F.cls('mail_count') === 'bg' && F.cls('chat_who') === 'bg', '背景查詢分類')
ok(['save_put', 'wb_claim', 'wb_chest_open', 'mail_claim', 'raid_end', 'run_settle', 'hunt_report', 'shop_buy', 'enhance_item', 'stall_buy', 'gw_report', 'siege_settle', 'trade_offer'].every((k) => F.cls(k) === 'asset'), '資產與進度分類（含交易、公會戰、攻城戰的命名）')
ok(F.cls('stall_list') === 'bg', '擺攤清單是背景查詢（不因前綴變成資產）')
ok(F.cls('char_view') === 'play' && F.cls('restart_state') === 'play', '其他是一般操作')
{ // 等級 0：完全不延遲
    const { f, C } = mk()
    for (const k of ['wb_info', 'save_put', 'char_view']) ok(f.plan(k) === 0, `等級 0：${k} 不延遲`)
    let n = 0; await Promise.all([1, 2, 3, 4, 5].map(() => f.run('wb_info', async () => { n++; return 1 })))
    ok(n === 5 && C.slept.length === 0, '等級 0：背景查詢同時送出、不排隊')
    ok(f.saveGap() === 2500, '等級 0：定期存檔間隔不變')
}
{ // 伺服器等級 1
    const { f } = mk(); f.server(1)
    ok(f.level() === 1, '伺服器等級 1')
    const d = f.plan('wb_info'); ok(d >= 2000 && d <= 10000, '等級 1：背景查詢延後 2～10 秒（隨機）')
    { const { f: g } = mk(0.3); g.server(1); ok(g.plan('wb_info') === -1, '等級 1：一半的背景查詢這一輪不問') }
    ok(f.plan('char_view') <= 400, '等級 1：一般操作最多錯開 0.4 秒')
    ok(f.plan('save_put') === 0 && f.plan('wb_chest_open') === 0, '等級 1：資產請求不延遲')
}
{ // 伺服器等級 2：背景查詢同時最多一個，其他延後到下一輪
    const { f, C } = mk(0.9); f.server(2)
    ok(f.plan('mail_claim') === 0, '等級 2：信件領取不延遲')
    const d = f.plan('wb_info'); ok(d >= 10000 && d <= 40000, '等級 2：剩下的背景查詢延後 10～40 秒')
    { const { f: g } = mk(0.5); g.server(2); ok(g.plan('wb_info') === -1, '等級 2：大部分背景查詢這一輪不問') }
    let rel; const p1 = f.run('friend_list', (tmo) => { ok(tmo === 15000, '等級 2：背景查詢 15 秒逾時'); return new Promise((r) => { rel = r }) })
    await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0))
    let dropped = false; try { await f.run('mail_count', async () => 1) } catch (e) { dropped = !!e.flow }
    ok(dropped, '等級 2：已經有一個背景查詢在跑，第二個延到下一輪')
    let assetRan = false; await f.run('save_put', async (tmo) => { assetRan = tmo === 0; return 1 })
    ok(assetRan, '等級 2：存檔照常立即送出，沒有逾時限制')
    rel(1); await p1
    ok(f.saveGap() >= 8000, '等級 2：定期存檔間隔拉長')
    C.t += 181000; ok(f.level() === 0, '伺服器等級 3 分鐘沒更新就失效（回到 0）')
}
{ // 人在討伐隊裡的 raid_state 是「我還在」：繁忙時也要準時送（2026-12-29：以前會被略過，滿 25 秒被移出隊伍、按鈕卡住）
    for (const r of [0, 0.3, 0.5, 0.99]) { const { f } = mk(r); f.server(2); ok(f.plan('raid_state', true) >= 0 && f.plan('raid_state', true) <= 1500, `在隊伍裡：等級 2 也照常送（亂數 ${r}）`); f.calm(30000); ok(f.plan('raid_state', true) <= 1500, `在隊伍裡：不受錯峰影響（亂數 ${r}）`) }
    const { f } = mk(0.5); f.server(2); ok(f.plan('raid_state') === -1, '不在隊伍裡：仍是背景查詢')
    let rel; const p = f.run('raid_state', (t) => { ok(t === 0, '在隊伍裡：不套用背景查詢的逾時'); return new Promise((r) => { rel = r }) }, true); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); ok(f.S.bgIn === 0, '在隊伍裡：不佔背景查詢名額'); rel(1); await p
}
{ // 本機觀察：連續失敗 → 放慢；30 秒沒有新的失敗逐步恢復
    const { f, C } = mk()
    for (let i = 0; i < 3; i++) { try { await f.run('char_view', async () => { const e = new Error('x'); e.status = 503; throw e }) } catch (_) { } }
    ok(f.level() === 1, '本機：連續 3 次 503 → 等級 1')
    for (let i = 0; i < 3; i++) { try { await f.run('char_view', async () => { const e = new Error('x'); e.net = true; throw e }) } catch (_) { } }
    ok(f.level() === 2, '本機：連續 6 次失敗 → 等級 2')
    C.t += 31000; ok(f.level() === 1, '本機：30 秒沒有新的失敗降一級')
    C.t += 30000; ok(f.level() === 0, '本機：再 30 秒回到 0')
    try { await f.run('char_view', async () => { const e = new Error('x'); e.status = 400; throw e }) } catch (_) { }
    ok(f.level() === 0, '本機：一般的錯誤（400）不算伺服器吃緊')
}
{ // 錯峰（舊的 calm）仍然有效
    const { f } = mk(); f.calm(20000)
    const d = f.plan('wb_info'); ok(d >= 20000 && d <= 28000, '錯峰：背景查詢延到時間到再隨機錯開')
    ok(f.plan('wb_claim') === 0, '錯峰：領獎不延後')
}
{ // 重送等待（full jitter）
    const { f } = mk()
    ok(f.backoff(0) === 250 && f.backoff(3) === 2000, '重送等待：指數成長、隨機（亂數 0.5）')
    ok(f.backoff(20) <= 15000, '重送等待：有上限')
    f.server(2); ok(f.backoff(0) === 750, '重送等待：等級越高等越久')
}
console.log(`\n${pass} / ${pass + fail} 通過`)
if (fail) process.exit(1)
