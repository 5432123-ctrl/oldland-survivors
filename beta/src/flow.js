// 全遊戲共用的資料庫流量管理（T-W04，2026-12-21）。所有資料庫請求都經過 src/account.js 的 rpc()，這裡決定「現在要不要送、要等多久」。
// 原則：
//   一、平常（等級 0）完全不介入：不延遲、不排隊、不限同時數量——一般情況下不增加任何延遲。
//   二、尖峰時把請求分三類：
//       asset 資產與進度（存檔、領獎、開箱、信件領取、交易、強化、結算…）：永遠優先，不延遲、不丟棄、不自動重送（重送由各功能用同一個請求編號處理，見 cq／rid）；
//       play  一般操作（進場、查看角色…）：小幅隨機錯開；
//       bg    背景查詢（人數、清單、提示、排行…）：繁忙時一半、過載時八成五「這一輪不問」（本來就定期重問），其餘延後、隨機錯開、同時最多一個、逾時放棄。
//   三、等級來源：伺服器（restart_state 每 45 秒本來就會問，回應裡多帶一個 flow 等級：GM 手動設定或資料庫連線數自動判斷），
//       加上這個用戶端自己看到的延遲與失敗（伺服器還沒來得及告訴大家時也能自己先放慢）。兩者取大。沒有新增任何請求、服務或中央排隊器。
//   四、恢復：等級降下來以後，延後的背景查詢照原本的隨機時間送出；本機的等級在 30 秒內沒有新的失敗就逐步回到 0。
// 瀏覽器：window.OL_FLOW；Node（測試／負載模擬）：module.exports。
; (function (root) {
    'use strict'
    // 背景查詢（只讀、晚一點沒關係）。和 account.js 原本的 CALM 清單相同，另外加上幾個查詢
    const BG = new Set(['raid_state', 'raid_rec', 'wb_info', 'friend_list', 'mail_count', 'stall_list', 'hunt_state', 'awk_state', 'tf_state', 'bless_state', 'rank_title_ok', 'rank_get', 'enh_fx_ok', 'soul_show_ok', 'chat_who', 'voice_status', 'bc_list', 'dg_fast_get', 'dye_state', 'dye_show_ok',
        'rank_list', 'mail_list', 'fast_list', 'peek_get', 'stall_mine', 'news_get', 'nbp_state', 'revive_info'])
    // 資產與進度：尖峰時優先（名稱前綴＋清單；沒列到的就是 play）
    const ASSET = new Set(['save_put', 'run_settle', 'run_drop', 'run_claim', 'run_revive', 'run_start', 'submit_clear', 'raid_end', 'wb_claim', 'wb_chest_open', 'wb_join', 'mail_claim', 'shop_buy', 'hunt_report', 'hunt_run_start',
        'job_reset', 'item_use', 'mcard_use', 'mcard_daily', 'use_jobbook', 'use_jobreset', 'rename_with_item', 'enhance_item', 'enhance_bless', 'bless_craft', 'bless_t_enh', 'bless_t_craft', 'soul_op', 'awaken_roll', 'awaken_claim',
        'legend_take', 'act_claim', 'vw_spin', 'handoff_claim', 'seat_claim', 'seat_state', 'account_bootstrap', 'claim_name'])
    const ASSET_PRE = ['stall_', 'wh_', 'gw_', 'siege_', 'guild_', 'trade_', 'auction_'] // 交易、倉庫、公會戰、攻城戰（之後的功能沿用同樣的命名就自動列為優先）
    const cls = (fn) => (BG.has(fn) ? 'bg' : ASSET.has(fn) || ASSET_PRE.some((p) => fn.startsWith(p)) ? 'asset' : 'play')
    const kind = (fn, live) => { const k = cls(fn); return live && k === 'bg' ? 'play' : k } // live：這一次不是背景查詢（人在討伐隊裡的 raid_state 就是「我還在」，伺服器 25 秒沒收到會移出隊伍；2026-12-29）
    function make(o) {
        o = o || {}
        const now = o.now || (() => Date.now()), rand = o.rand || Math.random, sleep = o.sleep || ((ms) => new Promise((ok) => setTimeout(ok, ms)))
        const S = { srv: 0, srvAt: 0, loc: 0, ewma: 0, fail: 0, lastFail: 0, calm: 0, bgIn: 0, inflight: 0, wait: [], stat: { sent: 0, bgDelayed: 0, bgDropped: 0, delayMs: 0 } }
        const level = () => Math.max(now() - S.srvAt < 180000 ? S.srv : 0, local())
        function local() { // 本機觀察：連續失敗或延遲變高就放慢；30 秒沒有新的失敗，每 30 秒降一級
            if (!S.loc) return 0
            const q = Math.floor((now() - S.lastFail) / 30000)
            if (q > 0) { S.loc = Math.max(0, S.loc - q); S.lastFail += q * 30000; if (!S.loc) S.fail = 0 }
            return S.loc
        }
        // 伺服器給的等級（restart_state 的 flow）；0～2
        function server(lv) { const n = Math.max(0, Math.min(2, lv | 0)); S.srv = n; S.srvAt = now() }
        // 錯峰：一大群人同時做同一件事（例如世界 BOSS 結算後一起回村莊）時，這段時間裡背景查詢延後（舊的 api.calm 的行為）
        function calm(ms) { S.calm = Math.max(S.calm, now() + Math.max(0, Math.min(60000, ms | 0))) }
        // 送出前等多久（毫秒）。回傳 -1＝這個背景查詢現在不要送（呼叫端當作失敗，下一輪再問）
        function plan(fn, live) {
            const k = kind(fn, live), lv = level(), t = now()
            if (k === 'bg') {
                if (S.calm > t) return S.calm - t + rand() * 8000
                // 尖峰時「少問」而不只是「晚問」：背景查詢本來就定期重問，跳過這一輪沒有損失（下一輪照常）
                if (lv >= 2) return S.bgIn >= 1 || rand() < 0.85 ? -1 : 10000 + rand() * 30000
                if (lv === 1) return rand() < 0.5 ? -1 : 2000 + rand() * 8000
                return 0
            }
            if (k === 'play') return lv >= 2 ? rand() * 1500 : lv === 1 ? rand() * 400 : 0
            return 0 // asset：永遠不延遲
        }
        // 包住一個請求：send() 回傳 Promise。asset 不加任何條件；bg 在高負載時逾時放棄（不讓背景查詢在伺服器忙的時候排長隊）
        async function run(fn, send, live) {
            const k = kind(fn, live), d = plan(fn, live)
            if (d < 0) { S.stat.bgDropped++; const e = new Error('flow: deferred'); e.flow = true; throw e }
            if (d > 0) { S.stat.delayMs += d; if (k === 'bg') S.stat.bgDelayed++; await sleep(d) }
            if (k === 'bg') {
                if (level() >= 2 && S.bgIn >= 1) { S.stat.bgDropped++; const e = new Error('flow: deferred'); e.flow = true; throw e }
                S.bgIn++
            }
            S.inflight++; S.stat.sent++
            const t0 = now()
            try { const r = await send(level() >= 1 && k === 'bg' ? 15000 : 0); seen(now() - t0, true); return r }
            catch (e) { seen(now() - t0, !(e && (e.net || e.status >= 500 || e.status === 429 || e.name === 'AbortError'))); throw e }
            finally { S.inflight--; if (k === 'bg') S.bgIn-- }
        }
        function seen(ms, ok) {
            S.ewma = S.ewma ? S.ewma * 0.8 + ms * 0.2 : ms
            if (ok) { if (S.ewma < 800 && S.fail > 0) S.fail--; if (S.ewma > 1200) { const n = S.ewma > 3000 ? 2 : 1; if (n > S.loc) S.loc = n; S.lastFail = now() } return } // 成功但很慢也算吃緊
            S.fail++; S.lastFail = now()
            const n = S.fail >= 6 || S.ewma > 3000 ? 2 : S.fail >= 3 || S.ewma > 1200 ? 1 : 0
            if (n > S.loc) S.loc = n
        }
        // 重送的等待時間（full jitter）：等級越高等越久；attempt 從 0 開始
        const backoff = (attempt, base) => { const b = (base || 500) * (1 + level()), cap = 15000 * (1 + level()); return rand() * Math.min(cap, b * 2 ** Math.min(attempt, 6)) }
        // 定期存檔的間隔（平常 2.5 秒；尖峰時拉長並隨機錯開。玩家主動的存檔—領獎、開箱、交易前—不經過這裡，照常立即送出）
        const saveGap = () => { const lv = level(); return lv >= 2 ? 8000 + rand() * 8000 : lv === 1 ? 2500 + rand() * 3000 : 2500 }
        return { cls, level, server, calm, plan, run, backoff, saveGap, S, get calmUntil() { return S.calm } }
    }
    const api = { make, cls, BG, ASSET }
    if (typeof module === 'object' && module.exports) module.exports = api
    else root.OL_FLOW = api
})(typeof window !== 'undefined' ? window : globalThis)
