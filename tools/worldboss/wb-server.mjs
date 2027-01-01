// 世界 BOSS「血月降臨」伺服器服務：古龍的唯一權威。連到大廳中繼（MQTT），收玩家輸入、每秒 8 份快照送給全場；排程、名單與結算走資料庫的 wb_svc。
//   正式用法（VPS，和 mosquitto 同一台，直接連本機 listener）：
//     WB_KEY=olw_… node wb-server.mjs --mqtt ws://127.0.0.1:9011/int --base oldland-survivors/v1/beta1 --db https://<專案>.supabase.co --anon <publishable key> --env beta
//   本機原型／壓測（不接資料庫；位置代號自動加入）：
//     node tools/worldboss/wb-server.mjs --mqtt ws://127.0.0.1:18883 --base wbtest --nodb --secret test --gather 5 --intro 2
//   這支程式不持有任何玩家資產的寫入權：它只把「戰鬥結果」交給資料庫的 wb_svc，獎勵由資料庫依設定擲出並寫入，玩家自己領取。
import fs from 'node:fs'
import crypto from 'node:crypto'
import { WbSim } from './wb-sim.mjs'
import { XmasSim } from './xmas-sim.mjs'
// 場次設定的 boss 決定用哪一套模擬：沒有＝血月古龍（WbSim，原樣不動）；'xmas'＝聖誕節限定的黑化聖誕老人（XmasSim，介面相同）
const simOf = (cfg) => (cfg && cfg.boss === 'xmas' ? XmasSim : WbSim)
globalThis.window = globalThis
const here = (f) => new URL(f, import.meta.url)
const netSrc = fs.existsSync(here('./net.js')) ? here('./net.js') : here('../../src/net.js')
new Function(fs.readFileSync(netSrc, 'utf8'))()
const { D, macKey, mac, chainMake, topicOf, playerKey, packOut } = globalThis.OL_WBDEF
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
const MQTT = arg('mqtt', 'ws://127.0.0.1:18883'), BASE = arg('base', 'wbtest'), DB = arg('db', ''), ANON = arg('anon', ''), ENV = arg('env', 'beta'), NODB = !!arg('nodb', false)
const KEY = process.env.WB_KEY || ''
const STATE = arg('state', ''), SID = String(arg('id', ENV)).replace(/[^a-z0-9_-]/gi, '') || ENV // 存檔點目錄（有設定才啟用）：戰鬥中每 2 秒寫一次，服務被重啟時 4 分鐘內接回同一場
const ckFile = () => STATE + '/' + SID + '.json' // 一個服務一個檔（內測服與公開測試服的站別都是 prod）
function ckSave(E) { if (!STATE) return; try { fs.writeFileSync(ckFile() + '.tmp', JSON.stringify({ v: 1, id: E.id, secret: E.secret, at: Date.now(), sim: E.sim.dump(), full: E.full || null }), { mode: 0o600 }); fs.renameSync(ckFile() + '.tmp', ckFile()) } catch (e) { if (!ckSave.warned) { ckSave.warned = true; log('ALERT 存檔點寫入失敗（服務重啟時這一場接不回來）', String(e.message || e)) } } }
function ckDrop() { if (STATE) try { fs.rmSync(ckFile(), { force: true }) } catch (_) { } }
function ckLoad() { if (!STATE) return null; try { const o = JSON.parse(fs.readFileSync(ckFile(), 'utf8')); return o && o.v === 1 && Date.now() - o.at < 240000 ? o : null } catch (_) { return null } }
const HZ = D.HZ, log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function svc(what, a = {}) { // 資料庫接口（HTTPS、專用金鑰；失敗回 null，由呼叫的地方決定要不要重試）
    const t0 = Date.now()
    try {
        const r = await fetch(DB + '/rest/v1/rpc/wb_svc', { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON, authorization: 'Bearer ' + ANON, 'x-ol-wb-key': KEY, 'x-ol-client': ENV + '.0.0' }, body: JSON.stringify({ p_what: what, p_arg: { ...a, env: ENV } }), signal: AbortSignal.timeout(8000) })
        const j = await r.json().catch(() => null)
        dbHealth(r.status < 500 && !!j, t0)
        if (!r.ok || !j || j.ok === false) { svc.why = (j && j.reason) || ''; log('wb_svc', what, r.status, j && (j.reason || j.message)); return null }
        return j
    } catch (e) { dbHealth(false, t0); log('wb_svc', what, String(e.message || e)); return null }
}
// 資料庫健康（T-W02）：看最近 5 分鐘所有呼叫的失敗與緩慢比例，不看「連續失敗幾次」。
//   事故當晚資料庫斷斷續續逾時，中間偶爾成功一次就把連續計數歸零，告警一直沒有送出。
//   最近 5 分鐘至少 6 次呼叫、其中 30% 以上失敗或超過 5 秒 → ALERT（15 分鐘內不重複）；之後連續 5 分鐘正常 → 送一次恢復。
const DBH = { w: [], bad: false, at: 0 }
function dbHealth(ok, t0) {
    const now = Date.now(), ms = now - t0
    DBH.w.push([now, ok && ms < 5000]); while (DBH.w.length && now - DBH.w[0][0] > 300000) DBH.w.shift()
    const n = DBH.w.length, bad = DBH.w.filter((x) => !x[1]).length
    if (n >= 6 && bad / n >= 0.3) {
        if (!DBH.bad || now - DBH.at > 900000) log(`ALERT 資料庫異常：最近 5 分鐘 ${n} 次呼叫有 ${bad} 次失敗或超過 5 秒（${svc.why || (ok ? '緩慢 ' + ms + 'ms' : '逾時／連線失敗')}）`)
        if (!DBH.bad || now - DBH.at > 900000) DBH.at = now
        DBH.bad = true
    } else if (DBH.bad && bad === 0 && n >= 6 && now - DBH.at > 300000) { DBH.bad = false; log('ALERT 已恢復：資料庫最近 5 分鐘的呼叫都正常') }
}

let net = null, online = false, offAt = 0
function connect() {
    net = window.OLNet.create({ url: MQTT, base: BASE, id: 'wbsrv', subs: [], onMsg, onStatus: (s) => { online = s === 'online'; if (!online && !offAt) offAt = Date.now(); if (online) offAt = 0; log('mqtt', s) } })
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

// 演練同伴（只有 Beta 的測試場，場次設定帶 bots）：服務自己扮演 N 位玩家，讓一個人也能看到多人討伐的畫面。
//   它們不在資料庫的名單上：結算時資料庫找不到這些位置，不會產生任何獎勵。位置從 49 往回排；真的玩家被分到同一個位置就讓位。
const TB_CLS = ['knight', 'mage', 'archer', 'swordsman']
function botsInit(E, n) {
    E.bots = []
    for (let i = 0; i < Math.min(n | 0, 45); i++) { const slot = 49 - i; addPlayer(E, { slot, uid: 'tb' + slot, name: '演練兵' + String(i + 1).padStart(2, '0'), cls: TB_CLS[i % 4], skin: '', lv: 50, party: 0 }); E.bots.push({ slot, sq: 0, x: (Math.random() - 0.5) * 500, y: 300 + Math.random() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, dnT: 0, tgt: [0, 2, 3, 1, 0][i % 5], ox: (Math.random() - 0.5) * 260, oy: (Math.random() - 0.5) * 120 }) }
}
function botsBack(E) { E.bots = []; for (const p of E.sim.pl.values()) if (String(p.uid).startsWith('tb')) E.bots.push({ slot: p.s, sq: p.sq, x: p.x, y: p.y, dc: p.dc.slice(), k: p.kc, dead: p.dead ? 1 : 0, dnT: p.dnAt || 0, tgt: [0, 2, 3, 1, 0][p.s % 5], ox: (Math.random() - 0.5) * 260, oy: (Math.random() - 0.5) * 120 }) }
function botsTick(E, dt, wall) {
    if (E.sim.botsTick) return E.sim.botsTick(E.bots, dt, wall) // 聖誕 BOSS：同伴的走位（敲鐘、解凍）由它自己的模擬決定
    const sim = E.sim, fight = sim.st === D.ST.FIGHT, dps = +sim.C.botDps || 290
    E.humans = 0; for (const p of sim.pl.values()) if (!String(p.uid).startsWith('tb') && sim.alive(p)) E.humans++
    E.bots.forEach((b, i) => { b.bi = i })
    for (const b of E.bots) {
        const p = sim.pl.get(b.slot); if (!p) continue
        if (b.dead && !p.dead && (p.rvAt ?? -9) >= b.dnT) { b.dead = 0; b.x = p.x; b.y = p.y } // 伺服器讓他復活了（倒地 30 秒後，或討伐之間）
        if (fight && !b.dead) {
            // v3：同伴跟著弱點打（反應慢 0.6～1.6 秒：切換時會有幾下打在免疫的地方）；全身保護時停手
            const w = sim.wkNow(); if (w >= 0 && w !== b.tw) { if (b.twW !== w) { b.twW = w; b.twT = sim.t + 0.6 + Math.random() } else if (sim.t >= b.twT) b.tw = w }
            let tgt = b.tw ?? 0
            const L2 = sim.rs, ri = L2 ? b.bi % L2.p.length : -1
            // 月石共鳴：每根柱子派「需要的人數」去站，但第一根故意少一位——留給真人（全部交給同伴就不是合作機制的演練了）；沒有真人在場時補滿
            if (L2 && Math.floor(b.bi / L2.p.length) < L2.need - (ri === 0 && E.humans > 0 ? 1 : 0)) { const z = D.PIL[L2.p[ri][0]]; b.x += (z[0] + b.ox * 0.2 - b.x) * 0.25; b.y += (z[1] + 40 + b.oy * 0.15 - b.y) * 0.25 }
            else if (sim.mode === 'a' && b.slot % 2) { const z = D.BZ[(b.slot >> 1) % 4]; b.x += (z[0] + b.ox * 0.25 - b.x) * 0.2; b.y += (z[1] + b.oy * 0.25 - b.y) * 0.2 }
            else { const B = sim.b, ang = b.slot * 2.39996, r = b.slot % 3 ? 230 : 430; b.x += (B.x + Math.cos(ang) * r + b.ox * 0.3 - b.x) * 0.04 + (Math.random() - 0.5) * 14; b.y += (B.y + Math.sin(ang) * r * D.YS + b.oy * 0.3 - b.y) * 0.04 + (Math.random() - 0.5) * 6 } // 圍著會移動的古龍（近戰貼近、遠程拉開）
            if (sim.heartT > sim.t) tgt = 4
            if (w >= 0) b.dc[tgt] += dps * (0.6 + Math.random() * 0.8) * dt
            if (Math.random() < 0.3 * dt) b.k++
            if (sim.mode !== 'k' && sim.mode !== 'w' && Math.random() < 0.0012 * dt * (sim.ph + 1)) { b.dead = 1; b.dnT = sim.t }
        }
        // 龍焰對抗：同伴各自完成自己那一份的 bot（預設 99%，每位快慢差一成）——勝負落在真人有沒有跟著點
        const L = sim.cl; let ck = [0, 0]
        if (L && L.ph === 1 && !b.dead) { if (b.clId !== L.id) { b.clId = L.id; b.clN = 0; b.clK = 0.9 + Math.random() * 0.2 } b.clN += sim.C.clash.per * sim.C.clash.bot * b.clK * dt; ck = [L.id, Math.floor(b.clN)] }
        sim.input(b.slot, [++b.sq, Math.round(b.x), Math.round(b.y), 0, (b.dead ? 4 : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1, 0, ck, [0, b.dead ? 3 : 0, 0]], wall)
    }
}
function openEvent(id, secret, simCfg) {
    const sim = new (simOf(simCfg))(simCfg), n = Math.ceil((sim.C.gather + sim.C.intro + sim.C.limit + 150) * HZ)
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
const summary = (r) => ({ res: r.res, t: r.t, n: r.n, titles: r.titles, brk: r.brk, ...(r.clash ? { clash: r.clash } : {}), ...(r.tel ? { v3: 1, wipes: r.wipes, rsn: r.rsn, crash: r.crash } : {}), rows: r.rows.map((x) => [x.slot, x.tier, Math.round(x.sc * 100), x.dmg, r.boss ? x.res : x.downs, Math.round(x.bz + (x.rs || 0))].concat(r.boss ? [x.bell | 0] : [])), ...(r.boss ? { boss: r.boss, storm: r.storm } : {}) })

async function roster(E) {
    E.wantRoster = false; E.rosterAt = Date.now()
    const sim = E.sim, r = await svc('roster', { id: E.id, st: sim.st, hp: Math.round(sim.hp / sim.mx * 1000), n: sim.n, t: Math.round(sim.t) })
    if (!r) { if (svc.why === 'state' && EV === E && ++E.gone >= 2) { log('場次已被資料庫取消（營運作廢或逾時）：停止', E.id); EV = null } return } // 連不上資料庫不算（繼續打，結算會重試）
    E.gone = 0; if (EV !== E) return
    for (const p of r.rows || []) { if (E.bots && p.ok !== false) { const i = E.bots.findIndex((b) => b.slot === p.slot); if (i >= 0) { E.bots.splice(i, 1); sim.pl.delete(p.slot); E.keys.delete(p.slot) } } if (p.ok === false) { const q = sim.pl.get(p.slot); if (q) q.gone = true } else if (!sim.pl.has(p.slot) || sim.pl.get(p.slot).gone) { addPlayer(E, p); const q = sim.pl.get(p.slot); if (q) q.gone = false } }
}
async function runEvent(E) {
    EV = E; net.sub(E.inT.replace(/p$/, '#'))
    log('場次開始', E.id, '集結', E.sim.C.gather, '秒', E.inT, E.outT)
    let last = performance.now(), acc = 0, ck = 0, offWarn = false
    while (EV === E) {
        await sleep(Math.max(1, 1000 / HZ - (performance.now() - last) % (1000 / HZ)))
        const now = performance.now(), dt = Math.min(0.5, (now - last) / 1000); last = now
        const sim = E.sim, t0 = performance.now()
        if (E.bots && E.bots.length) botsTick(E, dt, now / 1000)
        sim.step(dt, now / 1000)
        if (sim.st >= D.ST.WIN) {
            if (!E.res) { const r = E.full || sim.result(); E.res = summary(r); E.full = r; log('結束', r.res, r.t, '秒', '人數', r.n); ckSave(E); if (!NODB) sendEnd(E) }
            if (++E.endTicks > 90 * HZ) break
            if (E.endTicks % 4 === 0 && !publish(E)) break // 結束後每秒 2 份，送 90 秒（晚回來的人也看得到結果）
        } else if (!publish(E)) break
        if ((ck += dt) >= 2 && sim.st < D.ST.WIN) { ck = 0; ckSave(E) }
        if (offAt && Date.now() - offAt > 20000 && !offWarn) { offWarn = true; log('ALERT 戰鬥中和中繼斷線超過 20 秒', E.id) }
        const ms = performance.now() - t0; ST.tickMs += ms; ST.tickN++; if (ms > ST.tickMax) ST.tickMax = ms
        if (!NODB && sim.st < D.ST.WIN && (E.wantRoster ? Date.now() - E.rosterAt > 500 : Date.now() - E.rosterAt > (sim.st === D.ST.FIGHT ? 4000 : 2000))) roster(E)
        if ((acc += dt) >= 10) { acc = 0; log(`st ${sim.st} t ${sim.t.toFixed(0)} hp ${(sim.hp / sim.mx * 100).toFixed(1)}% ph ${sim.ph}${sim.mode} n ${sim.n} | 收 ${(ST.rx / 10).toFixed(0)}/s 壞 ${ST.bad} 送 ${(ST.tx / 10).toFixed(1)}/s ${(ST.txB / ST.tx | 0)}B | tick ${(ST.tickMs / ST.tickN).toFixed(2)}ms 最大 ${ST.tickMax.toFixed(1)}ms`); ST.rx = ST.tx = ST.txB = ST.tickMs = ST.tickN = ST.tickMax = 0 }
    }
    net.unsub(E.inT.replace(/p$/, '#')); if (EV === E) EV = null
    if (!E.full || E.endOk || NODB) ckDrop() // 結算還沒寫進資料庫就留著存檔點：服務重啟後會再送一次
    log('場次關閉', E.id)
}
// 領獎排隊（T-W02）：伺服器決定每個人領獎的先後間隔（毫秒），用戶端照自己在名單裡的順序等 順序 × 間隔 再領；
//   人越多間隔越短，最後一位最多約 25 秒。舊版用戶端不看這個欄位（照舊立刻領）。
const claimGap = (res) => { const n = (res.rows || []).filter((x) => x[1] > 0).length; return n <= 1 ? 0 : Math.round(Math.min(400, 25000 / n)) }
async function sendEnd(E) { // 交出戰鬥結果：資料庫只收一次（重送安全），失敗就一直重試到成功
    for (let i = 0; i < 40; i++) { const r = await svc('end', { id: E.id, result: E.full }); if (r) { if (E.res) { E.res.heart = r.heart ?? -1; E.res.beams = r.beams || []; E.res.cq = claimGap(E.res); E.res.rw = 1 } E.endOk = true; ckDrop(); if (r.bc > 0) net.pub('b', String(r.bc)); log('結算已寫入', JSON.stringify(r).slice(0, 200)); return } await sleep(3000 + i * 500) }
    log('ALERT 結算寫入失敗：這一場的獎勵還沒產生，請人工處理場次', E.id)
}

connect()
for (let i = 0; i < 100 && !online; i++) await sleep(100)
if (NODB) {
    const E = openEvent('local', String(arg('secret', 'test')), { gather: +arg('gather', 5), intro: +arg('intro', 2), limit: +arg('limit', 900), ...(+arg('hp12', 0) > 0 ? { v2: { hp12: +arg('hp12', 0) } } : {}) })
    await runEvent(E); net.close(); process.exit(0)
}
if (!KEY || !DB) { console.error('需要 WB_KEY 與 --db'); process.exit(1) }
{ // 服務被重啟：4 分鐘內的存檔點＝接回同一場（快照編號往前跳，用戶端沿著金鑰鏈接得上；重啟那幾秒戰鬥時間不走）
    const c = ckLoad()
    if (c) {
        const E = openEvent(c.id, c.secret, c.sim.C); E.sim = simOf(c.sim.C).load(c.sim, performance.now() / 1000); E.sim.q += HZ * 8; E.full = c.full || null
        for (const p of E.sim.pl.values()) E.keys.set(p.s, macKey(playerKey(E.secret, p.s, p.uid)))
        botsBack(E)
        log('ALERT 服務重啟，接回場次', c.id, '中斷', ((Date.now() - c.at) / 1000).toFixed(0), '秒，階段', E.sim.st, '人數', E.sim.pl.size)
        await runEvent(E)
    } else ckDrop()
}
// 排程：平常每 20 秒問一次資料庫「下一場是什麼時候」；距離開場 2 分鐘內就準備好金鑰鏈並登記，時間到開始集結
for (;;) {
    const s = await svc('sched', {})
    if (s && s.ev && s.ev.left <= 120) {
        const cfg = s.sim || {}; if (ENV === 'beta' && s.ev.kind === 'test' && cfg.testHp12 > 0) cfg.v2 = { ...(cfg.v2 || {}), hp12: Math.max(60000, +cfg.testHp12) } // 2026-12-22：Beta 演練預設用正式的生命公式（以前吃舊設定的 perHp 20 萬，血量只有正式的六分之一，驗收不準）；要縮短測試才在場次設定指定 testHp12 // Beta 的測試場可以把血量調小（排測試場時指定）；正式活動一律用 v2 的數值
        const secret = crypto.randomBytes(24).toString('hex'), E = openEvent(s.ev.id, secret, cfg)
        const o = await svc('open', { id: s.ev.id, secret, anchor: E.chain[0], hz: HZ })
        if (o) { if (ENV === 'beta' && s.ev.kind === 'test' && E.sim.C.bots > 0) botsInit(E, E.sim.C.bots); await sleep(Math.max(0, (o.left ?? s.ev.left) * 1000)); await runEvent(E); continue }
    }
    await sleep(20000)
}
