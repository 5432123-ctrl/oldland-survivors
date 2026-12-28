// 封測 PVP 資料匯出（P0-20B）：對戰雙方的配置、裝備、職業、結果、傷害與時間、還留著的回放，整理成可以長期保存與分析的檔案。
//   資料庫全程唯讀（tools/pvp/export-cbt.sql：repeatable read、read only）。用 psql 連線，密碼放環境變數 PGPASSWORD，不要寫在指令列。
//   node tools/pvp/export-cbt.mjs --db "host=localhost port=5433 dbname=restore user=postgres" [--db "…"] [--out 資料夾] [--env prod|all]
//   node tools/pvp/export-cbt.mjs --verify 資料夾          ← 重新核對校驗碼與筆數
//
// 為什麼可以給很多個 --db：資料庫裡的雙方配置（init）、操作紀錄（inp）與回放在戰鬥 24 小時後就會清掉，較早的戰鬥只有當時的備份才有完整內容。
//   把每一份備份各自還原成一個資料庫（還原演練的步驟見災難復原操作手冊），一次全部給這支腳本：同一場戰鬥以編號合併，每個欄位取「還在」的那一份。
//   人物代號是每次執行隨機編的，所以要合併的來源要在同一次執行裡給完；分兩次執行的結果不能互相對照。
//
// 誰、什麼時候執行：由有 VPS 主機與備份金鑰權限的人，在正式重置（_season_reset）之前做，而且要先確認結果才可以重置。
//   1. 先把 12/23（競技場上線）到關服當天的每日備份複製到 keep 資料夾：每日備份只保留 7 份，超過就會輪替刪除。
//   2. 每一份備份各自解密、還原到本機或 VPS 上的臨時資料庫（不要還原到正式資料庫），全部用 --db 一次給這支腳本。關服備份或正式資料庫的唯讀連線再加一個，
//      用來補排行榜與每場的結果。來源的先後順序不用排。
//   3. 看輸出的 missing_init：還缺雙方配置的場數。要補就再加更早的備份重跑一次（輸出到新的資料夾）。
//   4. 執行 --verify 通過之後，把整個資料夾和 SHA256SUMS 存到 VPS 的 keep 與創辦人的電腦各一份，再刪掉臨時資料庫。不要放進倉庫。
//
// 去識別化：帳號編號與名稱只在記憶體裡用來合併，輸出一律換成代號（P001…、戰鬥 B0001…），沒有信箱；回放解開後把名稱換成代號再存。
//   寫檔前整份再掃一次，出現帳號編號格式、信箱格式或沒換掉的名稱就停止、不產生任何檔案。
// 輸出（預設 封測資料/pvp/，已列在 .gitignore）：
//   battles.jsonl 每場一列的完整資料｜battles.csv 每場一列的摘要（試算表用）｜replays.jsonl 回放（data＝遊戲的回放格式，可以在 src/pvp.js 播放）
//   ladder.json／weeks.json／config.json｜pvpcore.js、loot.js 當時的戰鬥核心與裝備表（用 seed＋init＋inp 可以整場重演）｜manifest.json、SHA256SUMS
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { P, CORE_V, packRep, unpackRep } from './pvp-verify.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url)), OUT = path.join(ROOT, '封測資料', 'pvp')
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, MAIL = /[^\s"@]+@[^\s"@]+\.[^\s"@]+/
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const KINDS = ['battle', 'replay', 'ladder', 'part', 'week', 'reward']

// 一個來源的輸出（每列一筆 JSON）→ { meta, battle: [], … }；筆數和資料庫自己數的不同就停止
export function parse(text, label = '來源') {
    const S = { label, meta: null }; for (const k of KINDS) S[k] = []
    for (const line of text.split('\n')) { const s = line.trim(); if (s[0] !== '{') continue; const r = JSON.parse(s); if (r.t === 'meta') S.meta = r; else S[r.t].push(r) }
    if (!S.meta) throw new Error(label + '：沒有讀到資料')
    for (const k of KINDS) if (S[k].length !== +S.meta.n[k]) throw new Error(`${label}：${k} 讀到 ${S[k].length} 筆，資料庫有 ${S.meta.n[k]} 筆`)
    return S
}

const Q = () => (globalThis.OL_LOOT || {}).GEAR || {}
// 裝備摘要：件數、強化總和、各品質件數（白綠藍紫紅金）、武器
function gear(eq) {
    const it = Q(), q = [0, 0, 0, 0, 0, 0]; let n = 0, enh = 0
    for (const sl in eq || {}) { const [k, e] = eq[sl]; n++; enh += e | 0; q[(it[k] || {}).q | 0]++ }
    return { n, enh, q, wpn: eq && eq.weapon ? eq.weapon[0] : '', wpe: eq && eq.weapon ? eq.weapon[1] | 0 : 0 }
}
const side = (s, code) => (s ? { p: code, c: s.c, lv: s.lv, sk: s.sk || '', dy: s.dy, rk: s.rk, eq: s.eq || {}, job: s.job || {}, soul: s.soul || null, un: s.un || [] } : null)

// 合併、去識別化、重演核對。回傳 { files: { 檔名: 內容 }, manifest }
export function build(sources, opt = {}) {
    const env = opt.env || 'prod', keepEnv = (r) => env === 'all' || r.env === env
    const B = new Map(), R = new Map(), names = new Set(), seen = []
    const srcs = [...sources].sort((a, b) => Date.parse(a.meta.at) - Date.parse(b.meta.at))
    for (const S of srcs) {
        for (const b of S.battle) {
            if (!keepEnv(b)) continue
            const o = B.get(b.id); if (!o) { B.set(b.id, { ...b }); continue }
            for (const k in b) if (b[k] !== null && b[k] !== undefined) o[k] = b[k] // 較新的來源優先；已經清掉（null）的欄位保留較舊來源的內容
        }
        for (const r of S.replay) if (B.has(r.id)) R.set(r.id, r)
    }
    const last = srcs[srcs.length - 1], pick = (k) => last[k].filter(keepEnv) // 排行榜與週紀錄：用最新、而且還有資料的來源
    const from = (k) => { for (let i = srcs.length - 1; i >= 0; i--) { const v = srcs[i][k].filter(keepEnv); if (v.length) return v } return pick(k) }
    const ladder = from('ladder'), part = from('part'), week = from('week'), reward = from('reward')
    // 人物代號：隨機順序
    const uids = new Set(); for (const b of B.values()) { uids.add(b.atk); uids.add(b.def); names.add(b.an); names.add(b.dn) }
    for (const r of [...ladder, ...part, ...reward]) uids.add(r.uid)
    const code = new Map([...uids].map((u) => [u, crypto.randomBytes(8).toString('hex')]).sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([u], i) => [u, 'P' + String(i + 1).padStart(3, '0')]))
    const rows = [], reps = [], csv = [], cov = { init: 0, inp: 0, replay: 0, replay_made: 0, damage: 0, resim: 0, resim_ok: 0, bad_replay: 0 }
    const list = [...B.values()].sort((a, b) => Date.parse(a.t0) - Date.parse(b.t0) || (a.id < b.id ? -1 : 1))
    list.forEach((b, i) => {
        const id = 'B' + String(i + 1).padStart(4, '0'), pa = code.get(b.atk), pd = code.get(b.def), ini = b.init, res = b.res || null
        if (ini && ini.a) names.add(ini.a.n); if (ini && ini.d) names.add(ini.d.n)
        const init = ini ? { ...ini, a: side(ini.a, pa), d: side(ini.d, pd) } : null
        if (init) cov.init++; if (b.inp) cov.inp++
        let sim = null, made = null
        if (init && b.inp && res && (res.v === undefined || res.v === CORE_V)) { // 用保存的配置與操作整場重演：結果要和伺服器當時算的一樣，這份資料才算可以重現
            const inp = P.decInp(b.inp, (Math.min(600, Math.max(5, +init.tmax || P.PVP_BAL.tmax))) * P.HZ + 30)
            if (inp) { cov.resim++; const o = P.run({ ...init, a: { ...init.a, n: pa }, d: { ...init.d, n: pd } }, +b.seed, inp); sim = { ok: o.res.w === res.w && o.res.t === res.t && o.res.ha === res.ha && o.res.hd === res.hd, w: o.res.w, t: o.res.t, da: o.res.da, dd: o.res.dd }; if (sim.ok) { cov.resim_ok++; made = o.rep } }
        }
        const da = res && typeof res.da === 'number' ? res.da : sim && sim.ok ? sim.da : null, dd = res && typeof res.dd === 'number' ? res.dd : sim && sim.ok ? sim.dd : null
        if (da !== null) cov.damage++
        rows.push({ id, env: b.env, a: pa, d: pd, ac: b.ac, dc: b.dc, alv: b.alv, dlv: b.dlv, ark: b.ark, drk: b.drk, ark1: b.ark1, drk1: b.drk1, st: b.st, win: b.win, vok: b.vok, flag: b.flag, tries: b.tries, cv: b.cv, t0: b.t0, sub_at: b.sub_at, done_at: b.done_at, seed: b.seed, dmg: { a: da, d: dd }, res, claim: b.claim, init, inp: b.inp, sim })
        const r = R.get(b.id); let rep = null
        if (r) { try { rep = unpackRep(r.data); names.add(rep.a.n); names.add(rep.d.n); rep.a.n = pa; rep.d.n = pd; cov.replay++ } catch (_) { cov.bad_replay++; rep = null } }
        if (!rep && made) { rep = made; cov.replay_made++ } // 伺服器的回放已經清掉，但配置與操作還在：重演出來的回放和當時的相同
        if (rep) reps.push({ id, src: r && !(made === rep) ? 'server' : 'resim', data: packRep(rep) })
        const ga = init && gear(init.a.eq), gd = init && gear(init.d.eq), g = (x) => (x ? [x.n, x.enh, x.q.join('/'), x.wpn, x.wpe] : ['', '', '', '', ''])
        csv.push([id, b.env, b.t0, b.st, pa, b.ac, b.alv, b.ark, ...g(ga), pd, b.dc, b.dlv, b.drk, ...g(gd), b.win === null || b.win === undefined ? '' : b.win ? 'a' : 'd', res ? res.why : '', res && res.s !== undefined ? res.s : res ? Math.round(res.t / P.HZ * 10) / 10 : '', res ? res.ha : '', res ? res.hd : '', da ?? '', dd ?? '', b.vok ? 1 : 0, b.flag || '', init ? 1 : 0, rep ? 1 : 0])
        seen.push(b.id)
    })
    const who = (r) => { const o = { ...r, p: code.get(r.uid) }; delete o.uid; delete o.t; return o }, cfg = last.meta.cfg || {}
    const jl = (a) => a.map((x) => JSON.stringify(x)).join('\n') + (a.length ? '\n' : '')
    const HEAD = ['id', 'env', 't0', 'st', 'a', 'a_cls', 'a_lv', 'a_rank', 'a_gear', 'a_enh', 'a_q白/綠/藍/紫/紅/金', 'a_wpn', 'a_wpn_enh', 'd', 'd_cls', 'd_lv', 'd_rank', 'd_gear', 'd_enh', 'd_q白/綠/藍/紫/紅/金', 'd_wpn', 'd_wpn_enh', 'win', 'why', 'sec', 'a_hp‰', 'd_hp‰', 'a_dmg', 'd_dmg', 'verified', 'flag', 'has_init', 'has_replay']
    const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s }
    const files = {
        'battles.jsonl': jl(rows), 'replays.jsonl': jl(reps), 'battles.csv': '\ufeff' + [HEAD, ...csv].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n',
        'ladder.json': JSON.stringify({ ladder: ladder.map(who), part: part.map(who) }, null, 1), 'weeks.json': JSON.stringify({ weeks: week.map(({ t, ...o }) => o), rewards: reward.map(who) }, null, 1), 'config.json': JSON.stringify(cfg, null, 1)
    }
    // 去識別化的最後一關：帳號編號、信箱、名稱欄位都不能出現在任何一個檔案
    names.delete(undefined); names.delete(null); names.delete('')
    const walk = (v, k, f) => {
        if (typeof v === 'string') {
            if (UUID.test(v) || (k !== 'data' && MAIL.test(v))) throw new Error(`去識別化檢查沒有通過：${f} 的 ${k}`)
            if (['n', 'an', 'dn', 'name'].includes(k) && names.has(v)) throw new Error(`去識別化檢查沒有通過：${f} 還有名稱`)
        } else if (v && typeof v === 'object') for (const q in v) { if (['atk', 'def', 'uid', 'user_id', 'email', 'an', 'dn'].includes(q)) throw new Error(`去識別化檢查沒有通過：${f} 有 ${q} 欄位`); walk(v[q], q, f) }
    }
    for (const r of rows) walk(r, '', 'battles.jsonl')
    for (const r of reps) { walk({ id: r.id }, '', 'replays.jsonl'); walk(unpackRep(r.data), '', 'replays.jsonl') }
    for (const f of ['ladder.json', 'weeks.json', 'config.json']) walk(JSON.parse(files[f]), '', f)
    if (UUID.test(files['battles.csv']) || MAIL.test(files['battles.csv'])) throw new Error('去識別化檢查沒有通過：battles.csv')
    const st = {}; for (const r of rows) st[r.st] = (st[r.st] || 0) + 1
    const manifest = {
        what: 'OLDLAND 封測 NPC 競技場對戰資料（已去識別化）', made_at: new Date().toISOString(), env, core_v: CORE_V,
        sources: srcs.map((S) => ({ label: S.label, db_time: S.meta.at, rows: S.meta.n, with_init: S.battle.filter((b) => b.init).length })),
        counts: { battles: rows.length, by_state: st, replays: reps.length, players: code.size, ladder: ladder.length, weeks: week.length, rewards: reward.length },
        coverage: cov, missing_init: rows.filter((r) => !r.init).length
    }
    return { files, manifest, check: { battles: seen.length === new Set(srcs.flatMap((S) => S.battle.filter(keepEnv).map((b) => b.id))).size } }
}

export function write(dir, { files, manifest, check }) {
    if (!check.battles) throw new Error('合併後的場次數和來源不符')
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('輸出資料夾不是空的：' + dir + '（不覆蓋舊的匯出）')
    fs.mkdirSync(dir, { recursive: true })
    const all = { ...files, 'pvpcore.js': fs.readFileSync(path.join(ROOT, 'src/pvpcore.js')), 'loot.js': fs.readFileSync(path.join(ROOT, 'src/loot.js')) }
    manifest.files = {}
    for (const f in all) { const b = Buffer.from(all[f]); fs.writeFileSync(path.join(dir, f), b); manifest.files[f] = { bytes: b.length, sha256: sha(b), ...(f.endsWith('.jsonl') ? { rows: b.toString('utf8').split('\n').filter(Boolean).length } : {}) } }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), [...Object.keys(all), 'manifest.json'].map((f) => sha(fs.readFileSync(path.join(dir, f))) + '  ' + f).join('\n') + '\n')
    return verify(dir)
}
// 重新核對：每個檔案的校驗碼、每場一列的筆數、摘要表的列數。回傳錯誤清單（空的＝通過）
export function verify(dir) {
    const bad = [], rd = (f) => fs.readFileSync(path.join(dir, f)); let M
    try { M = JSON.parse(rd('manifest.json')) } catch (_) { return ['讀不到 manifest.json'] }
    for (const l of rd('SHA256SUMS').toString().trim().split('\n')) { const [h, f] = l.split('  '); if (!fs.existsSync(path.join(dir, f)) || sha(rd(f)) !== h) bad.push('校驗碼不符：' + f) }
    if (bad.length) return bad
    const n = (f) => rd(f).toString('utf8').split('\n').filter((x) => x.trim()).length
    if (n('battles.jsonl') !== M.counts.battles) bad.push('battles.jsonl 筆數不符'); if (n('battles.csv') - 1 !== M.counts.battles) bad.push('battles.csv 筆數不符'); if (n('replays.jsonl') !== M.counts.replays) bad.push('replays.jsonl 筆數不符')
    return bad
}
const readDb = (conn, label) => new Promise((res, rej) => {
    const p = spawn((process.env.PGBIN ? process.env.PGBIN + '/' : '') + 'psql', ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', conn, '-f', fileURLToPath(new URL('./export-cbt.sql', import.meta.url))], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } })
    const ob = [], eb = []; p.stdout.on('data', (d) => ob.push(d)); p.stderr.on('data', (d) => eb.push(d)); p.on('error', rej)
    p.on('close', (c) => { if (c) return rej(new Error(label + '：' + Buffer.concat(eb).toString('utf8').slice(0, 600))); try { res(parse(Buffer.concat(ob).toString('utf8'), label)) } catch (e) { rej(e) } })
})

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const A = process.argv.slice(2), dbs = []; let out = '', env = 'prod', ver = ''
    for (let i = 0; i < A.length; i++) { const v = A[i + 1]; if (A[i] === '--db') { dbs.push(v); i++ } else if (A[i] === '--out') { out = v; i++ } else if (A[i] === '--env') { env = v; i++ } else if (A[i] === '--verify') { ver = v; i++ } else { console.error('看不懂的參數：' + A[i]); process.exit(2) } }
    if (ver) { const b = verify(ver); console.log(b.length ? b.join('\n') : '校驗碼與筆數都正確'); process.exit(b.length ? 1 : 0) }
    if (!dbs.length) { console.error('用法：node tools/pvp/export-cbt.mjs --db "<psql 連線字串>" [--db …] [--out 資料夾]'); process.exit(2) }
    const dir = path.resolve(out || path.join(OUT, new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')))
    if (!path.relative(ROOT, dir).startsWith('..') && !path.isAbsolute(path.relative(ROOT, dir)) && spawnSync('git', ['check-ignore', '-q', path.join(dir, 'battles.jsonl')], { cwd: ROOT }).status !== 0) { console.error('輸出資料夾在倉庫裡但沒有被 .gitignore 排除：' + dir); process.exit(2) }
    const S = []; for (let i = 0; i < dbs.length; i++) S.push(await readDb(dbs[i], '來源 ' + (i + 1)))
    const r = build(S, { env }), bad = write(dir, r)
    console.log(JSON.stringify({ ...r.manifest, files: undefined }, null, 2)); console.log(bad.length ? '✗ ' + bad.join('\n') : '✓ 已寫入並核對：' + dir); process.exit(bad.length ? 1 : 0)
}
