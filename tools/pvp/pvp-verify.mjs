// 競技場：一場戰鬥的重演驗證（純函式；驗證服務與測試共用）。
//   輸入＝資料庫給的 { seed, init, inp 操作序列, el 交出時距離開場的秒數 }；輸出＝{ res, rep, bad }。
//   用戶端只交「每一格往哪走、有沒有按閃避」；生命、傷害、冷卻、勝負全部在這裡用伺服器保存的開場配置重新算出來，用戶端自己算的結果不採信。
import fs from 'node:fs'
import zlib from 'node:zlib'
const here = (f) => new URL(f, import.meta.url)
const pick = (n) => (fs.existsSync(here('./' + n)) ? here('./' + n) : here('../../src/' + n))
if (!globalThis.OL_LOOT) await import(pick('loot.js').href)
if (!globalThis.OL_PVP) new Function(fs.readFileSync(pick('pvpcore.js'), 'utf8'))()
export const P = globalThis.OL_PVP
export const CORE_V = P.V
// 回放的包裝：JSON → deflate-raw → base64（瀏覽器用 DecompressionStream('deflate-raw') 解開）
export const packRep = (rep) => zlib.deflateRawSync(Buffer.from(JSON.stringify(rep)), { level: 9 }).toString('base64')
export const unpackRep = (s) => JSON.parse(zlib.inflateRawSync(Buffer.from(s, 'base64'), { maxOutputLength: 4 << 20 }).toString())
export function verify(job, opt = {}) {
    const capKb = opt.capKb || 96
    const init = job.init
    if (!init || typeof init !== 'object' || !init.a || !init.d) return { res: null, rep: null, bad: 'init' }
    const tmax = Math.min(600, Math.max(5, +init.tmax || P.PVP_BAL.tmax))
    const inp = P.decInp(String(job.inp == null ? '' : job.inp), tmax * P.HZ + 30)
    // 操作序列的格式不對或長度超過時間上限：直接判負（要帶一份結果，伺服器才能結算；2026-12-23 在真實環境發現沒帶結果時這一場會卡在「驗證中」反覆重試）
    if (!inp) return { res: { w: 0, t: 0, s: 0, ha: 0, hd: 1000, why: 'bad', v: P.V, n: 0 }, rep: null, bad: 'fmt' }
    let out
    try { out = P.run(init, +job.seed, inp) } catch (e) { return { res: null, rep: null, bad: 'sim', err: String(e && e.message || e) } }
    const res = Object.assign({}, out.res, { s: Math.round(out.res.t / P.HZ * 10) / 10, n: inp.length })
    // 時間對不上：交出來的時候，從開場到現在經過的時間比戰鬥本身還短（加速或預先算好的操作）
    const el = +job.el
    if (el === el && el + 1.5 < Math.min(inp.length, res.t) / P.HZ * 0.97) return { res, rep: null, bad: 'time' }
    // 操作序列比戰鬥短很多（中途離開）不是違規：剩下的時間視為站著不動，結果照算。
    if (el === el && el > res.t / P.HZ * 1.6 + 20) res.slow = 1 // 只記錄（放慢遊戲速度的可能；不影響結果）
    let rep = null
    try { rep = packRep(out.rep); if (rep.length > capKb * 1024) rep = null } catch (_) { rep = null }
    return { res, rep, bad: null }
}
