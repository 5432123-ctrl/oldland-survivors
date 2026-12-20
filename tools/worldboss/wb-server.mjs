// 世界 BOSS「血月降臨」伺服器服務：古龍的唯一權威。連到大廳中繼（MQTT），收玩家輸入、每秒 8 份快照送給全場；排程、名單與結算走資料庫的 wb_svc。
//   正式用法（VPS，和 mosquitto 同一台，直接連本機 listener）：
//     WB_KEY=olw_… node wb-server.mjs --mqtt ws://127.0.0.1:9011/int --base oldland-survivors/v1/beta1 --db https://<專案>.supabase.co --anon <publishable key> --env beta
//   本機原型／壓測（不接資料庫；位置代號自動加入）：
//     node tools/worldboss/wb-server.mjs --mqtt ws://127.0.0.1:18883 --base wbtest --nodb --secret test --gather 5 --intro 2
//   這支程式不持有任何玩家資產的寫入權：它只把「戰鬥結果」交給資料庫的 wb_svc，獎勵由資料庫依設定擲出並寫入，玩家自己領取。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { WbSim } from './wb-sim.mjs'
globalThis.window = globalThis
const here = (f) => new URL(f, import.meta.url)
const netSrc = fs.existsSync(here('./net.js')) ? here('./net.js') : here('../../src/net.js')
new Function(fs.readFileSync(netSrc, 'utf8'))()
const { D, macKey, mac, chainMake, topicOf, playerKey, packOut } = globalThis.OL_WBDEF
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
const MQTT = arg('mqtt', 'ws://127.0.0.1:18883'), BASE = arg('base', 'wbtest'), DB = arg('db', ''), ANON = arg('anon', ''), ENV = arg('env', 'beta'), NODB = !!arg('nodb', false)
const KEY = process.env.WB_KEY || ''
const HZ = D.HZ, log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function svc(what, a = {}) { // 資料庫接口（HTTPS、專用金鑰；失敗回 null，由呼叫的地方決定要不要重試）
    try {
        const r = await fetch(DB + '/rest/v1/rpc/wb_svc', { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON, authorization: 'Bearer ' + ANON, 'x-ol-wb-key': KEY, 'x-ol-client': ENV + '.0.0' }, body: JSON.stringify({ p_what: what, p_arg: { ...a, env: ENV } }), signal: AbortSignal.timeout(8000) })
        const j = await r.json().catch(() => null)
        if (!r.ok || !j || j.ok === false) { svc.why = (j && j.reason) || ''; log('wb_svc', what, r.status, j && (j.reason || j.message)); return null }
        return j
    } catch (e) { log('wb_svc', what, String(e.message || e)); return null }
}

let net = null, online = false
function connect() {
    net = window.OLNet.create({ url: MQTT, base: BASE, id: 'wbsrv', subs: [], onMsg, onStatus: (s) => { online = s === 'online'; log('mqtt', s) } })
}
let EV = null // 進行中的場次：{ id, secret, tin, tout, chain, sim, keys, … }
const ST = { rx: 0, bad: 0, tx: 0, txB: 0, tickMs: 0, tickN: 0, tickMax: 0 }
const dec = new TextDecoder()
function onMsg(sub, bytes) {
    const E = EV; if (!E || sub !== E.inT) return
    ST.rx++
    const s = dec.decode(bytes); if (s.length < 20 || s.length > 600) { ST.bad++; return }
    const slot = parseInt(s.substr(16, 2), 16), K = E.keys.get(slot)
    if (!K) { if (NODB && slot >= 0 && slot < 250) addBot(E, slot); else E.wantRoster = true; return }
    if (mac(K, s.slice(16)) !== s.slice(0, 16)) { ST.bad++; return }
    let a; try { a = JSON.parse(s.slice(18)) } catch (_) { ST.bad++; return }
    E.sim.input(slot, a, performance.now() / 1000)
}
function addPlayer(E, r) { // r：{ slot, uid, name, cls, base, skin, lv, party }
    if (!E.keys.has(r.slot)) E.keys.set(r.slot, macKey(playerKey(E.secret, r.slot, r.uid)))
    E.sim.wall = performance.now() / 1000
    E.sim.join(r.slot, r)
}
function addBot(E, slot) { addPlayer(E, { slot, uid: 'bot' + slot, name: '測試' + slot, cls: ['knight', 'mage', 'archer', 'swordsman'][slot % 4], skin: '', lv: 50, party: 0 }) }

function openEvent(id, secret, simCfg) {
    const sim = new WbSim(simCfg), n = Math.ceil((sim.C.gather + sim.C.intro + sim.C.limit + 150) * HZ)
    const chain = chainMake(crypto.createHash('sha256').update('oldland-wb-chain|' + secret).digest('hex'), n)
    return { id, secret, sim, chain, n, inT: 'r/' + topicOf(secret, 'in') + '/p', outT: 'r/' + topicOf(secret, 'out') + '/s', keys: new Map(), ro: 0, endSent: false, endTicks: 0, gone: 0, wantRoster: true, rosterAt: 0, res: null }
}
function publish(E) {
    const sim = E.sim, s = sim.snapshot()
    if (s.q >= E.n) return false
    // 名單：每份快照帶 6 個人（輪流），新加入的人最多 1 秒內全場都認得
    const all = sim.roster(); if (all.length) { s.ro = []; for (let i = 0; i < Math.min(6, all.length); i++) s.ro.push(all[(E.ro + i) % all.length]); E.ro = (E.ro + 6) % all.length }
    if (E.res) s.res = E.res
    s.now = Date.now()
    const json = JSON.stringify(s), pkt = packOut(E.chain[s.q], E.chain[s.q - 1], json)
    if (net.pub(E.outT, pkt)) { ST.tx++; ST.txB += pkt.length }
    return true
}
const summary = (r) => ({ res: r.res, t: r.t, n: r.n, titles: r.titles, brk: r.brk, rows: r.rows.map((x) => [x.slot, x.tier, Math.round(x.sc * 100), x.dmg, x.res, Math.round(x.bz)]) })

async function roster(E) {
    E.wantRoster = false; E.rosterAt = Date.now()
    const sim = E.sim, r = await svc('roster', { id: E.id, st: sim.st, hp: Math.round(sim.hp / sim.mx * 1000), n: sim.n, t: Math.round(sim.t) })
    if (!r) { if (svc.why === 'state' && EV === E && ++E.gone >= 2) { log('場次已被資料庫取消（營運作廢或逾時）：停止', E.id); EV = null } return } // 連不上資料庫不算（繼續打，結算會重試）
    E.gone = 0; if (EV !== E) return
    for (const p of r.rows || []) { if (p.ok === false) { const q = sim.pl.get(p.slot); if (q) q.gone = true } else if (!sim.pl.has(p.slot) || sim.pl.get(p.slot).gone) { addPlayer(E, p); const q = sim.pl.get(p.slot); if (q) q.gone = false } }
}
async function runEvent(E) {
    EV = E; net.sub(E.inT.replace(/p$/, '#'))
    log('場次開始', E.id, '集結', E.sim.C.gather, '秒', E.inT, E.outT)
    let last = performance.now(), acc = 0
    while (EV === E) {
        await sleep(Math.max(1, 1000 / HZ - (performance.now() - last) % (1000 / HZ)))
        const now = performance.now(), dt = Math.min(0.5, (now - last) / 1000); last = now
        const sim = E.sim, t0 = performance.now()
        sim.step(dt, now / 1000)
        if (sim.st >= D.ST.WIN) {
            if (!E.res) { const r = sim.result(); E.res = summary(r); E.full = r; log('結束', r.res, r.t, '秒', '人數', r.n); if (!NODB) sendEnd(E) }
            if (++E.endTicks > 90 * HZ) break
            if (E.endTicks % 4 === 0 && !publish(E)) break // 結束後每秒 2 份，送 90 秒（晚回來的人也看得到結果）
        } else if (!publish(E)) break
        const ms = performance.now() - t0; ST.tickMs += ms; ST.tickN++; if (ms > ST.tickMax) ST.tickMax = ms
        if (!NODB && sim.st < D.ST.WIN && (E.wantRoster ? Date.now() - E.rosterAt > 500 : Date.now() - E.rosterAt > (sim.st === D.ST.FIGHT ? 4000 : 2000))) roster(E)
        if ((acc += dt) >= 10) { acc = 0; log(`st ${sim.st} t ${sim.t.toFixed(0)} hp ${(sim.hp / sim.mx * 100).toFixed(1)}% ph ${sim.ph}${sim.mode} n ${sim.n} | 收 ${(ST.rx / 10).toFixed(0)}/s 壞 ${ST.bad} 送 ${(ST.tx / 10).toFixed(1)}/s ${(ST.txB / ST.tx | 0)}B | tick ${(ST.tickMs / ST.tickN).toFixed(2)}ms 最大 ${ST.tickMax.toFixed(1)}ms`); ST.rx = ST.tx = ST.txB = ST.tickMs = ST.tickN = ST.tickMax = 0 }
    }
    net.unsub(E.inT.replace(/p$/, '#')); if (EV === E) EV = null
    log('場次關閉', E.id)
}
async function sendEnd(E) { // 交出戰鬥結果：資料庫只收一次（重送安全），失敗就一直重試到成功
    for (let i = 0; i < 40; i++) { const r = await svc('end', { id: E.id, result: E.full }); if (r) { if (E.res) { E.res.heart = r.heart ?? -1; E.res.beams = r.beams || []; E.res.rw = 1 } log('結算已寫入', JSON.stringify(r).slice(0, 200)); return } await sleep(3000 + i * 500) }
    log('!! 結算寫入失敗：請人工處理場次', E.id)
}

connect()
for (let i = 0; i < 100 && !online; i++) await sleep(100)
if (NODB) {
    const E = openEvent('local', String(arg('secret', 'test')), { gather: +arg('gather', 5), intro: +arg('intro', 2), limit: +arg('limit', 900), perHp: +arg('perhp', 189200) })
    await runEvent(E); net.close(); process.exit(0)
}
if (!KEY || !DB) { console.error('需要 WB_KEY 與 --db'); process.exit(1) }
// 排程：平常每 20 秒問一次資料庫「下一場是什麼時候」；距離開場 2 分鐘內就準備好金鑰鏈並登記，時間到開始集結
for (;;) {
    const s = await svc('sched', {})
    if (s && s.ev && s.ev.left <= 120) {
        const secret = crypto.randomBytes(24).toString('hex'), E = openEvent(s.ev.id, secret, s.sim || {})
        const o = await svc('open', { id: s.ev.id, secret, anchor: E.chain[0], hz: HZ })
        if (o) { await sleep(Math.max(0, (o.left ?? s.ev.left) * 1000)); await runEvent(E); continue }
    }
    await sleep(20000)
}
