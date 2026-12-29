// 跑全部 tools/test-*.mjs，輸出每一支的結果；可和另一次的結果比較，只列出「變壞」的。
//   node tools/test-all.mjs <輸出資料夾> [--jobs 5] [--only 正則] [--base 另一次的輸出資料夾] [--kind sql|heavy|all|history]
// sql＝只用 PGlite（可平行）；heavy＝會開瀏覽器或真的 PostgreSQL（共用連接埠，一次一支）。每支有逾時，逾時就停掉它的整個程序樹。
import fs from 'node:fs'
import path from 'node:path'
// history＝歷史演練（tools/test-history.json）：以前每次上線的「舊版＋更新檔＝當時的新版」。前提只在當時的版本成立，所以預設不跑、不計入通過數，只列出名單；
//   指定 --kind history 時，每一支在當時的提交（暫時的 git worktree）執行，跑完移除。現在的升級路徑（線上版 → 正式開服版）由 test-p0-upgrade.mjs 驗證，那一支在預設裡。
import { spawn, spawnSync, execFileSync } from 'node:child_process'
const a = process.argv.slice(2), out = a[0], opt = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1] }
if (!out || out.startsWith('--')) { console.error('用法：node tools/test-all.mjs <輸出資料夾>'); process.exit(1) }
fs.mkdirSync(out, { recursive: true })
const only = opt('only') && new RegExp(opt('only')), kind = opt('kind', 'all'), jobs = +opt('jobs', 5), base = opt('base')
const HIST = JSON.parse(fs.readFileSync('tools/test-history.json', 'utf8')).list, past = new Set(HIST.filter((h) => !h.part).map((h) => h.test)) // part＝那支測試只有一段是歷史演練，其他部分照常跑
for (const h of HIST) if (!fs.existsSync('tools/' + h.test)) { console.error('test-history.json 列了不存在的測試：' + h.test); process.exit(1) }
const all = fs.readdirSync('tools').filter((f) => /^test-.*\.mjs$/.test(f) && f !== 'test-all.mjs' && !past.has(f) && (!only || only.test(f)))
// 不能直接執行的測試：pg＝先開拋棄式資料庫（pg-run.mjs）；skip＝不執行，只列出原因
const PG = new Set(['test-nbpack-concurrency.mjs']), SKIP = {
    'test-seat-live.mjs': '會連公開的 MQTT 中繼，只有獲得授權時才手動執行',
    'test-stall-concurrency.mjs': '由 test-p0-d-concurrency.mjs 開資料庫帶著跑',
    'test-wb-notice.mjs': '要先開 node tools/worldboss/wb-dev.mjs --web 5491 --pg 54651 --mq 18993，再手動執行'
}
const heavy = (f) => /cdp\.mjs|chrome|initdb|PGBIN|psql/i.test(fs.readFileSync('tools/' + f, 'utf8'))
const res = {}
const run = (f, ms, o = {}) => new Promise((done) => {
    const t0 = Date.now(), log = fs.openSync(path.join(out, f + '.log'), 'w'), p = spawn(process.execPath, [...(PG.has(f) ? ['tools/pg-run.mjs'] : []), 'tools/' + f, ...(o.args || [])], { stdio: ['ignore', log, log], cwd: o.cwd, env: { ...process.env, ...(o.env || {}) } })
    let to = false
    const t = setTimeout(() => { to = true; process.platform === 'win32' ? spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']) : p.kill('SIGKILL') }, ms)
    p.on('close', (c) => {
        clearTimeout(t); fs.closeSync(log)
        const s = fs.readFileSync(path.join(out, f + '.log'), 'utf8'), bad = s.split(/\r?\n/).filter((l) => /^\s*(✗|FAIL)/.test(l))
        res[f] = { ok: c === 0 && !to, code: to ? 'timeout' : c, s: +((Date.now() - t0) / 1000).toFixed(1), bad }
        console.log(`${res[f].ok ? '✓' : '✗'} ${f} ${res[f].s}s${res[f].ok ? '' : ` [${res[f].code}] ${bad.length} 項`}`); done()
    })
})
const pool = async (list, k, ms) => { const q = [...list]; await Promise.all(Array.from({ length: k }, async () => { while (q.length) await run(q.shift(), ms) })) }
if (kind === 'history') { // 一支一支跑：共用同一個暫時的 worktree
    const dir = path.resolve(out, 'history'), wt = path.join(dir, 'wt'), link = path.join(dir, 'node_modules'), git = (...x) => execFileSync('git', x, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), port = opt('port', '54600')
    fs.mkdirSync(dir, { recursive: true }); fs.symlinkSync(fs.realpathSync('node_modules'), link, 'junction') // 連結放在 worktree 外層：移除 worktree 時不會碰到共用的套件資料夾
    git('worktree', 'add', '-q', '--detach', wt, 'HEAD')
    try {
        for (const h of HIST.filter((x) => !x.manual && (!only || only.test(x.test)))) {
            git('-C', wt, 'checkout', '-q', '-f', h.at); const f = path.join(wt, 'tools', h.test); let srv
            for (const [a, b] of [...(h.sub || []), ...(h.port ? [[h.port, port]] : [])]) fs.writeFileSync(f, fs.readFileSync(f, 'utf8').split(a).join(b))
            if (h.port) { srv = spawn(process.execPath, ['tools/pg-mock.mjs', port], { cwd: wt, stdio: 'ignore' }); for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 500)); try { await fetch(`http://localhost:${port}/__state`); break } catch { } } }
            await run(h.test, 180000, { cwd: wt, args: h.args, env: h.env }); if (srv) { srv.kill(); await new Promise((r) => (srv.exitCode !== null || srv.signalCode ? r() : srv.on('exit', r))) }
        }
    } finally { fs.rmdirSync(link); git('worktree', 'remove', '--force', wt); fs.rmdirSync(dir) }
} else if (kind !== 'heavy') await pool(all.filter((f) => !heavy(f)), jobs, 300000) // test-p0-a-loot 單獨跑約 2 分鐘，幾支同時跑會超過 3 分鐘
if (kind === 'heavy' || kind === 'all') { await pool(all.filter((f) => heavy(f) && !SKIP[f]), 1, 400000); for (const f of all) if (SKIP[f]) console.log(`－ ${f} 沒有執行：${SKIP[f]}`) }
fs.writeFileSync(path.join(out, `result-${kind}.json`), JSON.stringify(res, null, 1))
const L = Object.entries(res), nb = L.filter(([, r]) => !r.ok)
console.log(`\n${L.length - nb.length}／${L.length} 支通過${kind === 'history' ? '（歷史演練，各自在當時的版本執行）' : ''}`)
if (kind !== 'history') { const p = HIST.filter((h) => !only || only.test(h.test)); if (p.length) console.log(`不計入：歷史演練 ${p.length} 項（--kind history 才執行；理由與現在由哪支測試保護見 tools/test-history.json）\n   ` + p.map((h) => h.test.replace(/^test-|\.mjs$/g, '') + (h.part ? '（其中一段）' : '')).join('、')) }
if (base) {
    const B = {}; for (const f of fs.readdirSync(base).filter((f) => /^result-.*\.json$/.test(f))) Object.assign(B, JSON.parse(fs.readFileSync(path.join(base, f), 'utf8')))
    const strip = (x) => x.replace(/[\d.]+/g, '#').slice(0, 60)
    const worse = nb.filter(([f, r]) => !B[f] || B[f].ok || r.bad.some((b) => !B[f].bad.some((x) => strip(x) === strip(b))) || (r.code === 'timeout' && B[f].code !== 'timeout'))
    console.log(worse.length ? '比基準變壞：' : '沒有比基準變壞'); for (const [f, r] of worse) console.log('  ' + f, r.code, r.bad.slice(0, 6).join('\n     '))
    process.exit(worse.length ? 1 : 0)
}
process.exit(nb.length ? 1 : 0)
