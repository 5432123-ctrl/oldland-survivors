// 競技場驗證服務：把玩家交出的操作序列在伺服器重演一次，用重演的結果結算排行。
//   正式用法（VPS；一個環境一個實例，見 deploy/oldland-pvp@.service）：
//     PVP_KEY=olp_… node pvp-server.mjs --db https://<專案>.supabase.co --anon <publishable key>
//   站別由金鑰決定（資料庫的 pvp_keys），這支程式不需要、也不採信自己的站別設定。
//   它不持有任何玩家資產的寫入權：只把「重演結果」交給資料庫的 pvp_svc，名次交換與獎勵都由資料庫依規則處理。
//   沒有對外開放的連接埠；不連 MQTT；記憶體用量與一場戰鬥無關（一次只重演一場）。
import { verify, CORE_V } from './pvp-verify.mjs'
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
const DB = String(arg('db', '')).replace(/\/+$/, ''), ANON = arg('anon', ''), KEY = process.env.PVP_KEY || '', ONCE = !!arg('once', false)
const IDLE = +arg('idle', 6000), BUSY = +arg('busy', 1200), CAP = +arg('cap', 96)
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (!DB || !ANON || !KEY) { console.error('需要 --db、--anon 與環境變數 PVP_KEY'); process.exit(2) }
const H = { w: [], bad: false, at: 0 }
function health(ok) { // 最近 5 分鐘的呼叫有三成以上失敗 → 記一行 ALERT（VPS 的監看腳本會轉成 Telegram 通知）
    const now = Date.now(); H.w.push([now, ok]); while (H.w.length && now - H.w[0][0] > 300000) H.w.shift()
    const n = H.w.length, bad = H.w.filter((x) => !x[1]).length
    if (n >= 6 && bad / n >= 0.3) { if (!H.bad || now - H.at > 900000) { log(`ALERT 競技場驗證服務：最近 5 分鐘 ${n} 次資料庫呼叫有 ${bad} 次失敗`); H.at = now } H.bad = true }
    else if (H.bad && bad === 0 && n >= 6) { H.bad = false; log('ALERT 已恢復：競技場驗證服務的資料庫呼叫恢復正常') }
}
async function svc(what, a = {}) {
    try {
        const r = await fetch(DB + '/rest/v1/rpc/pvp_svc', { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON, authorization: 'Bearer ' + ANON, 'x-ol-pvp-key': KEY, 'x-ol-client': 'svc.0.0' }, body: JSON.stringify({ p_what: what, p_arg: a }), signal: AbortSignal.timeout(10000) })
        const j = await r.json().catch(() => null)
        health(r.status < 500 && !!j)
        if (!r.ok || !j || j.ok === false) { log('pvp_svc', what, r.status, j && (j.reason || j.message || j.code)); return null }
        return j
    } catch (e) { health(false); log('pvp_svc', what, String(e.message || e)); return null }
}
const ST = { n: 0, bad: 0, ms: 0, max: 0 }
async function round() {
    const r = await svc('next')
    if (!r || !Array.isArray(r.jobs) || !r.jobs.length) return 0
    for (const job of r.jobs) {
        const t0 = Date.now(), v = verify(job, { capKb: CAP }), ms = Date.now() - t0
        ST.n++; ST.ms += ms; if (ms > ST.max) ST.max = ms; if (v.bad) ST.bad++
        if (v.bad === 'sim') log('ALERT 競技場：重演時發生錯誤', job.id, v.err) // 核心的問題，不是玩家的問題：不結算，留給下一輪（20 次後資料庫會作廢並通知）
        if (v.bad === 'sim' || v.bad === 'init') continue
        const d = await svc('done', { id: job.id, res: v.res, rep: v.rep, bad: v.bad })
        log('done', job.id.slice(0, 8), v.bad || (v.res.w ? '挑戰成功' : '防守成功'), v.res ? v.res.s + 's' : '', ms + 'ms', d ? (d.dup ? 'dup' : 'ok') : 'fail')
    }
    return r.jobs.length
}
const p = await svc('ping')
if (!p) { log('無法連上資料庫或金鑰無效'); if (ONCE) process.exit(1) } else log('競技場驗證服務啟動：站別', p.env, '核心版本', CORE_V)
let stop = false; for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { stop = true })
let last = Date.now()
while (!stop) {
    let n = 0; try { n = await round() } catch (e) { log('round', String(e && e.stack || e)) }
    if (ONCE) break
    if (Date.now() - last > 3600000) { last = Date.now(); log(`每小時統計：驗證 ${ST.n} 場（不合法 ${ST.bad}），平均 ${ST.n ? Math.round(ST.ms / ST.n) : 0} ms、最久 ${ST.max} ms，記憶體 ${Math.round(process.memoryUsage().rss / 1048576)} MB`); ST.n = ST.bad = ST.ms = ST.max = 0 }
    await sleep(n ? BUSY : IDLE)
}
log('結束')
