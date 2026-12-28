// 跑全部 tools/test-*.mjs，輸出每一支的結果；可和另一次的結果比較，只列出「變壞」的。
//   node tools/test-all.mjs <輸出資料夾> [--jobs 5] [--only 正則] [--base 另一次的輸出資料夾] [--kind sql|heavy|all]
// sql＝只用 PGlite（可平行）；heavy＝會開瀏覽器或真的 PostgreSQL（共用連接埠，一次一支）。每支有逾時，逾時就停掉它的整個程序樹。
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
const a = process.argv.slice(2), out = a[0], opt = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1] }
if (!out || out.startsWith('--')) { console.error('用法：node tools/test-all.mjs <輸出資料夾>'); process.exit(1) }
fs.mkdirSync(out, { recursive: true })
const only = opt('only') && new RegExp(opt('only')), kind = opt('kind', 'all'), jobs = +opt('jobs', 5), base = opt('base')
const all = fs.readdirSync('tools').filter((f) => /^test-.*\.mjs$/.test(f) && f !== 'test-all.mjs' && (!only || only.test(f)))
const heavy = (f) => /cdp\.mjs|chrome|initdb|PGBIN|psql/i.test(fs.readFileSync('tools/' + f, 'utf8'))
const res = {}
const run = (f, ms) => new Promise((done) => {
    const t0 = Date.now(), log = fs.openSync(path.join(out, f + '.log'), 'w'), p = spawn(process.execPath, ['tools/' + f], { stdio: ['ignore', log, log] })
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
if (kind !== 'heavy') await pool(all.filter((f) => !heavy(f)), jobs, 180000)
if (kind !== 'sql') await pool(all.filter(heavy), 1, 240000)
fs.writeFileSync(path.join(out, `result-${kind}.json`), JSON.stringify(res, null, 1))
const L = Object.entries(res), nb = L.filter(([, r]) => !r.ok)
console.log(`\n${L.length - nb.length}／${L.length} 支通過`)
if (base) {
    const B = {}; for (const f of fs.readdirSync(base).filter((f) => /^result-.*\.json$/.test(f))) Object.assign(B, JSON.parse(fs.readFileSync(path.join(base, f), 'utf8')))
    const strip = (x) => x.replace(/[\d.]+/g, '#').slice(0, 60)
    const worse = nb.filter(([f, r]) => !B[f] || B[f].ok || r.bad.some((b) => !B[f].bad.some((x) => strip(x) === strip(b))) || (r.code === 'timeout' && B[f].code !== 'timeout'))
    console.log(worse.length ? '比基準變壞：' : '沒有比基準變壞'); for (const [f, r] of worse) console.log('  ' + f, r.code, r.bad.slice(0, 6).join('\n     '))
    process.exit(worse.length ? 1 : 0)
}
process.exit(nb.length ? 1 : 0)
