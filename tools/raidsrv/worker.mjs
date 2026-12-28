// 團本伺服器・房間執行緒：一條執行緒推進好幾個房間（固定 HZ），寫檢查點、把要送的戰況與結果交給主程式。
// 主程式（raid-server.mjs）負責中繼連線與資料庫。執行緒當掉時主程式會換一條新的，從檢查點接回。
import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { Room, loadSrcOnce } from './room.mjs'

const { HZ = 30, STATE = '', SID = 'x', SRC = '', DEV = null } = workerData || {}
loadSrcOnce(SRC || undefined)
const PUB = 1 / 8, CK = 2, GONE = 90 // 每秒 8 份戰況；每 2 秒一個檢查點；全隊都沒有連線超過 90 秒＝失敗
const rooms = new Map(), log = (...a) => parentPort.postMessage({ k: 'log', a: a.map(String).join(' ') })
const file = (id) => path.join(STATE, `${SID}-${id}.json`)
const enc = new TextEncoder()
let paused = false, stop = false
function ckSave(R) { if (!STATE) return; try { const f = file(R.id); fs.writeFileSync(f + '.tmp', JSON.stringify({ at: Date.now(), ck: R.save() }), { mode: 0o600 }); fs.renameSync(f + '.tmp', f) } catch (e) { log('ALERT 檢查點寫不進去', R.id, e.message) } }
function finish(R, res, why) { if (!R.done) { R.B.S.res = res; R.B.S.why = why; R.B.S.te = R.B.t; R.done = R.result() } }
function add(r, ck) {
    if (rooms.has(r.id)) return
    const t0 = performance.now(), R = new Room(r, ck, DEV); R.fail = 0; R.ck = 0; R.sent = false; R.endT = 0; R.idle = 0; R.mx = 0
    rooms.set(r.id, R); parentPort.postMessage({ k: 'open', id: r.id, tk: R.tk }); ckSave(R)
    log(ck ? 'ALERT 服務重啟，接回房間' : '房間開始', r.id, r.boss, '人數', r.mem.length, 't', R.B.t.toFixed(1), '建立', (performance.now() - t0).toFixed(0) + 'ms')
}
function close(id) { const R = rooms.get(id); if (!R) return; rooms.delete(id); if (STATE) try { fs.unlinkSync(file(id)) } catch { } parentPort.postMessage({ k: 'closed', id, tk: R.tk }) }
parentPort.on('message', (m) => {
    const R = m.id && rooms.get(m.id)
    if (m.k === 'p') { if (R) R.msg(m.b) }
    else if (m.k === 'add') { try { add(m.r, m.ck) } catch (e) { log('ALERT 房間建立失敗', m.r.id, e.stack); parentPort.postMessage({ k: 'end', id: m.r.id, d: { res: 'fail', why: 'fault', t: 0, act: [], st: {} } }) } }
    else if (m.k === 'mem') { if (R) { R.roster(m.mem); if (![...R.P.values()].some((P) => !P.left)) finish(R, 'fail', 'left') } }
    else if (m.k === 'ended') { if (R) R.ok = true }
    else if (m.k === 'close') close(m.id)
    else if (m.k === 'pause') paused = m.on
    else if (m.k === 'stop') { stop = true; for (const R of rooms.values()) ckSave(R); parentPort.postMessage({ k: 'bye' }) }
})
function tick(R, dt) {
    try {
        if (!R.done) {
            R.step(dt)
            const act = [...R.P.values()].some((P) => !P.left && R.now - P.seen < GONE); if (!act && R.now > GONE) finish(R, 'fail', 'gone')
            if (R.fault) { log('ALERT', R.id, R.fault); R.fault = '' }
        } else R.endT += dt
        if (R.done && !R.sent) { R.sent = true; ckSave(R); log('結束', R.id, R.done.res, R.done.why, R.done.t + '秒', '每格', (R.ms / Math.max(1, R.steps)).toFixed(2) + 'ms 最長', R.mx.toFixed(0) + 'ms'); parentPort.postMessage({ k: 'end', id: R.id, d: R.done }) }
        R.pub += dt; const every = R.done ? 0.5 : PUB
        if (R.pub >= every) { R.pub = R.pub % every; const b = enc.encode(R.packet()); parentPort.postMessage({ k: 's', tk: R.tk, b }, [b.buffer]) }
        if (!R.done && (R.ck += dt) >= CK) { R.ck = 0; ckSave(R) }
        if (R.done && R.ok && R.endT > 45) close(R.id) // 結束後再送 45 秒：晚回來的隊員也看得到結果
    } catch (e) { if (++R.fail === 1 || R.fail === 60) log('ALERT 房間錯誤', R.id, e.stack.split('\n').slice(0, 4).join(' | ')); if (R.fail >= 60) { R.fail = -1e9; finish(R, 'fail', 'fault') } }
}
let last = performance.now(), rep = 0, busy = 0, mx = 0
function loop() {
    if (stop) return
    const now = performance.now(), dt = Math.min(0.25, (now - last) / 1000); last = now // 主機忙不過來時戰鬥時間變慢，不會跳過判定
    if (!paused) for (const R of rooms.values()) { const a = performance.now(); let l = dt; while (l > 1e-4) { const s = Math.min(1 / 20, l); tick(R, s); l -= s } R.mx = Math.max(R.mx, performance.now() - a) }
    const u = performance.now() - now; busy += u; mx = Math.max(mx, u)
    if ((rep += dt) >= 10) { parentPort.postMessage({ k: 'stat', n: rooms.size, busy: busy / (rep * 1000), mx }); rep = 0; busy = 0; mx = 0 }
    setTimeout(loop, Math.max(1, 1000 / HZ - (performance.now() - now)))
}
loop(); parentPort.postMessage({ k: 'ready' })
