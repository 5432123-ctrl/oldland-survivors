// 團本伺服器（正式開服優化 P0-15）：團隊首領戰鬥的唯一權威。連到大廳中繼（MQTT）收隊員的輸入、每秒 8 份戰況送回；房間與結果走資料庫的 raid_svc。
//   正式用法（和中繼同一台主機，直接連本機入口；見 deploy/）：
//     RAID_KEY=olr_… node raid-server.mjs --mqtt ws://127.0.0.1:9011 --base oldland-survivors/v1/<大廳> --db https://<專案>.supabase.co --anon <publishable key> --env prod --id int --state /state
//   本機測試（不接資料庫）：--rooms <房間檔.json>（內容＝raid_svc poll 的 fresh 陣列）
//   這支程式沒有玩家資產的寫入權：只把戰鬥結果交給 raid_svc，獎勵、次數、鑽石由資料庫在隊員各自領取時結算。
//   程式和遊戲用同一份 src/（raidsim.js、raid.js、game.js…）：遊戲改版時服務要一起更新。
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'

globalThis.window = globalThis
const HERE = path.dirname(fileURLToPath(import.meta.url)), SRCD = fs.existsSync(path.join(HERE, 'src')) ? path.join(HERE, 'src') : path.join(HERE, '../../src')
new Function(fs.readFileSync(path.join(SRCD, 'net.js'), 'utf8'))()
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
const MQTT = arg('mqtt', 'ws://127.0.0.1:54421'), BASE = arg('base', 'raidtest/v1/dev'), DB = arg('db', ''), ANON = arg('anon', ''), ENV = arg('env', 'beta'), ROOMS = arg('rooms', ''), STATE = arg('state', '')
const SID = String(arg('id', ENV)).replace(/[^a-z0-9_-]/gi, '') || ENV
const MAX = Math.max(1, +arg('max', 12)), NW = Math.max(1, +arg('workers', 1)), HZ = Math.min(60, Math.max(15, +arg('hz', 30))), KEY = process.env.RAID_KEY || '', VER = String(arg('ver', '1'))
const DEV = +arg('devhp', 0) > 0 ? { hpMul: +arg('devhp', 0) } : null // 只給本機測試：王的生命倍率
const CK_MAX = 120, LATE = 45 // 檢查點超過幾秒就不接回；沒有檢查點而且開戰超過幾秒的房間不接手（都以失敗結束，不扣次數）
if (DEV && !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(DB + '/') && !ROOMS) { console.error('--devhp 只能用在本機測試'); process.exit(1) }
if (!ROOMS && (!KEY || !DB)) { console.error('需要 RAID_KEY 與 --db'); process.exit(1) }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (STATE) fs.mkdirSync(STATE, { recursive: true, mode: 0o700 })

async function svc(what, a) { // 失敗回 null；svc.why＝原因
    try {
        const r = await fetch(DB + '/rest/v1/rpc/raid_svc', { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON, authorization: 'Bearer ' + ANON, 'x-ol-raid-key': KEY, 'x-ol-client': ENV + '.0.0' }, body: JSON.stringify({ p_what: what, p_arg: a }), signal: AbortSignal.timeout(10000) })
        const j = await r.json().catch(() => null)
        if (!r.ok || !j || j.ok === false) { svc.why = (j && j.reason) || 'http' + r.status; health(false); return null }
        health(true); svc.why = ''; return j
    } catch (e) { svc.why = 'net'; health(false); return null }
}
const H = { bad: 0, warned: false }
function health(ok) { // 連續 20 次以上失敗才警報（輪詢每秒一次）
    if (ok) { if (H.warned) log('ALERT 已恢復：資料庫連線正常'); H.bad = 0; H.warned = false } else if (++H.bad >= 20 && !H.warned) { H.warned = true; log('ALERT 資料庫連不上：', svc.why) }
}
// ── 房間與執行緒
const rooms = new Map() // id → { w 執行緒, tk, r, end 結果, ok 已寫進資料庫 }
const byTk = new Map(), W = []
const NET = [], PER = 5 // 中繼連線：每 5 個房間一條。中繼的流量保護是每條連線每秒 60 則（tools/mqtt/oldland-limit.c），一個房間每秒送 8 則，全部擠在一條連線上超過 7 個房間就會被丟封包
let online = false, rx = 0, tx = 0, txB = 0, closing = false
function spawn(i) {
    const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { HZ, STATE, SID, SRC: SRCD, DEV }, resourceLimits: { maxOldGenerationSizeMb: 512 } })
    const o = W[i] = { i, w, n: 0, stat: null, beat: Date.now() }
    w.on('message', (m) => {
        o.beat = Date.now()
        if (m.k === 's') { const id = byTk.get(m.tk), R = id && rooms.get(id); if (R && NET[R.nc].c.pub('r/' + m.tk + '/s', m.b)) { tx++; txB += m.b.length } }
        else if (m.k === 'log') log(m.a)
        else if (m.k === 'open') { const R = rooms.get(m.id); if (R) { R.tk = m.tk; byTk.set(m.tk, m.id); if (R.nc === undefined) { R.nc = 0; const n = NET.map((_, k) => [...rooms.values()].filter((x) => x !== R && x.nc === k).length); n.forEach((x, k) => { if (x < n[R.nc]) R.nc = k }) } NET[R.nc].c.sub('r/' + m.tk + '/#') } } // 訂閱的寫法要和用戶端一樣（r/<代號>/#）：中繼的白名單只收這一種，寫成 /p 會被拒絕而且不會有錯誤（2026-12-29）
        else if (m.k === 'end') { const R = rooms.get(m.id); if (R && !R.end) { R.end = m.d; sendEnd(m.id, R) } }
        else if (m.k === 'closed') drop(m.id)
        else if (m.k === 'stat') { o.stat = m }
        else if (m.k === 'bye') o.bye = true
    })
    w.on('error', (e) => log('ALERT 房間執行緒錯誤', i, e.message))
    w.on('exit', () => { if (closing || W[i] !== o) return; log('ALERT 房間執行緒停止，重新啟動', i); spawn(i); for (const [id, R] of rooms) if (R.w === i) { R.end = R.ok ? R.end : null; revive(id, R) } })
    if (NET.length && !online) w.postMessage({ k: 'pause', on: true })
}
const ckRead = (id) => { if (!STATE) return null; try { return JSON.parse(fs.readFileSync(path.join(STATE, `${SID}-${id}.json`), 'utf8')) } catch { return null } }
const ckDrop = (id) => { if (STATE) try { fs.unlinkSync(path.join(STATE, `${SID}-${id}.json`)) } catch { } }
function drop(id) { const R = rooms.get(id); if (!R) return; rooms.delete(id); if (R.tk) { byTk.delete(R.tk); NET[R.nc].c.unsub('r/' + R.tk + '/#') } ckDrop(id) }
function start(r, ck) { let i = 0; const n = W.map((_, k) => [...rooms.values()].filter((R) => R.w === k).length); n.forEach((x, k) => { if (x < n[i]) i = k }); rooms.set(r.id, { w: i, r, tk: '', end: null, ok: false }); W[i].w.postMessage({ k: 'add', r, ck }) }
function lost(id, r, why) { const R = { w: -1, r, tk: '', end: { res: 'fail', why, t: 0, act: [], st: {} }, ok: false }; rooms.set(id, R); log('ALERT 房間接不回來', id, why); sendEnd(id, R) }
function revive(id, R) { const c = ckRead(id); if (c && Date.now() - c.at < CK_MAX * 1000) W[R.w].w.postMessage({ k: 'add', r: c.ck.r, ck: c.ck }); else { rooms.delete(id); lost(id, R.r, 'fault') } }
async function sendEnd(id, R) { // 資料庫只收一次（重送安全）；失敗就一直重試
    for (let i = 0; !closing; i++) {
        const r = ROOMS ? { ok: true } : await svc('end', { id, ...R.end })
        if (r || ['none', 'state'].includes(svc.why)) { R.ok = true; if (r && r.dup && r.res !== R.end.res) log('ALERT 資料庫已有不同的結果', id, r.res); if (R.w < 0) drop(id); else W[R.w].w.postMessage({ k: 'ended', id }); return }
        if (svc.why === 'bad') { log('ALERT 結果格式不被接受', id); R.end = { ...R.end, act: Array.isArray(R.end.act) ? R.end.act : [], st: {} } }
        if (i === 10) log('ALERT 結果寫不進資料庫，持續重試', id, svc.why)
        await sleep(svc.why === 'early' ? 3000 : Math.min(15000, 1000 * (i + 1)))
    }
}
function onMsg(sub, bytes) { // r/<代號>/p（自己送的 /s 也會收到，略過）
    if (!sub.endsWith('/p')) return
    const id = byTk.get(sub.slice(2, 34)); if (!id || bytes.length > 32768) return
    const R = rooms.get(id), s = Date.now() / 1000 | 0; if (R.sec !== s) { R.sec = s; R.cnt = 0 } if (++R.cnt > 400 || R.w < 0) return // 每個房間每秒的封包上限
    rx++; R.rx = (R.rx || 0) + 1; const b = new Uint8Array(bytes); W[R.w].w.postMessage({ k: 'p', id, b }, [b.buffer])
}
for (let k = 0; k < Math.ceil(MAX / PER); k++) { const N = NET[k] = { c: null, on: false }; N.c = window.OLNet.create({ url: MQTT, base: BASE, id: 'raidsrv' + (k || ''), subs: [], onMsg, onStatus: (s) => { N.on = s === 'online'; const o = NET.every((x) => x.on); if (o === online) return; online = o; log('mqtt', s); for (const x of W) x.w.postMessage({ k: 'pause', on: !o }) } }) } // 中繼斷線時戰鬥時間停住，不讓隊員在收不到畫面時被判定
for (let i = 0; i < NW; i++) spawn(i)
for (let i = 0; i < 100 && !online; i++) await sleep(100)

// ── 服務重新啟動：檢查點還新的房間接回原本的戰鬥，太舊的以失敗結束
if (STATE) for (const f of fs.readdirSync(STATE)) {
    const m = f.match(/^(.+)-([0-9a-f]{8}-[0-9a-f-]{27}|demo\d+)\.json$/); if (!m || m[1] !== SID) continue
    const c = ckRead(m[2]); if (!c) { ckDrop(m[2]); continue }
    if (c.ck.done) { const R = { w: -1, r: c.ck.r, tk: '', end: c.ck.done, ok: false }; rooms.set(m[2], R); sendEnd(m[2], R) } // 打完了、還沒確定寫進資料庫：再送一次
    else if (Date.now() - c.at < CK_MAX * 1000) start(c.ck.r, c.ck); else lost(m[2], c.ck.r, 'restart')
}
if (ROOMS) for (const r of JSON.parse(fs.readFileSync(ROOMS, 'utf8'))) if (!rooms.has(r.id)) start(r)

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { // 正常停止：寫好檢查點再離開
    if (closing) return; closing = true; log('停止服務，進行中', rooms.size); for (const x of W) x.w.postMessage({ k: 'stop' })
    for (let i = 0; i < 30 && W.some((x) => !x.bye); i++) await sleep(100); for (const N of NET) try { N.c.close() } catch { } process.exit(0)
})
log('團本伺服器啟動', ENV, SID, '房間上限', MAX, '執行緒', NW, HZ + 'Hz')
let cpu = process.cpuUsage(), cpuAt = Date.now(), hotOn = false
for (let n = 0; ; n++) {
    await sleep(1000); if (closing) continue
    if (!ROOMS) {
        const hot = W.every((o) => o.stat && o.stat.busy > 0.85); if (hot !== hotOn) { hotOn = hot; log(hot ? 'ALERT 處理器忙不過來：暫停接新的隊伍' : 'ALERT 已恢復：可以接新的隊伍') }
        const j = await svc('poll', { have: [...rooms.keys()], max: online && !hot ? MAX : 0, v: VER }) // 中繼斷線或處理器忙不過來時不接新的隊伍（隊伍會看到「已滿」）
        if (j) {
            for (const r of j.fresh || []) if (!rooms.has(r.id)) { if (r.el > LATE) lost(r.id, { id: r.id }, 'late'); else start(r) }
            for (const id in j.live || {}) { const R = rooms.get(id), v = j.live[id]; if (!R || R.w < 0) continue; if (v.over) { if (!R.ok && !R.end) { R.ok = true; W[R.w].w.postMessage({ k: 'close', id }) } } else if (v.mem) { const h = JSON.stringify(v.mem); if (h !== R.mh) { R.mh = h; W[R.w].w.postMessage({ k: 'mem', id, mem: v.mem }) } } }
        }
    }
    for (const o of W) if (rooms.size && Date.now() - o.beat > 25000) { log('ALERT 房間執行緒沒有回應', o.i); o.beat = Date.now(); o.w.terminate() }
    for (const [id, R] of rooms) if (R.w >= 0 && !R.end && !R.ok && online) { R.sec0 = (R.sec0 || 0) + 1; if (R.sec0 === 45 && !R.rx) log('ALERT 45 秒收不到任何隊員的輸入', id) } // 真的沒有人進場也會出現；連續出現＝中繼的訂閱或權限壞了
    if (n % 30 === 29 && rooms.size) { const u = process.cpuUsage(cpu), sec = (Date.now() - cpuAt) / 1000; cpu = process.cpuUsage(); cpuAt = Date.now(); log(`房間 ${rooms.size} | 收 ${(rx / 30).toFixed(0)}/s 送 ${(tx / 30).toFixed(0)}/s ${(txB / 30720).toFixed(0)} KB/s | 處理器 ${((u.user + u.system) / 1e4 / sec).toFixed(0)}% | 執行緒 ${W.map((o) => o.stat ? (o.stat.busy * 100).toFixed(0) + '%／' + o.stat.mx.toFixed(0) + 'ms' : '-').join(' ')} | 記憶體 ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`); rx = tx = txB = 0 }
}
