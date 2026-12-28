// P1-04 量測的執行器：把一串場次分給 W 個互相隔離的無頭瀏覽器同時跑，結果逐行寫進 JSONL（只連本機）。
//   node tools/p1m/run.mjs <輸出.jsonl> <W> '<場次設定 JSON 陣列，或 {欄位:[多個值]} 的組合表>' [每組重複次數] [埠起點]
import fs from 'node:fs'
process.setMaxListeners(40)
import path from 'node:path'
import { boot, ROOT } from '../page-boot.mjs'
import { evaluate } from '../cdp.mjs'
const [out, W0, spec, rep = '1', P0 = '54500'] = process.argv.slice(2), W = +W0, P = +P0
const S = JSON.parse(spec); let list = Array.isArray(S) ? S : [{}]
if (!Array.isArray(S)) for (const k in S) list = list.flatMap((x) => S[k].map((v) => ({ ...x, [k]: v })))
const jobs = []; for (let r = 0; r < +rep; r++) for (const x of list) jobs.push({ ...x, r })
if (fs.existsSync(out)) { const key = (o) => JSON.stringify([...Object.keys(list[0]), 'r'].map((k) => o[k])), D = new Set(fs.readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter((o) => !o.err).map(key)); for (let k = jobs.length - 1; k >= 0; k--) if (D.has(key(jobs[k]))) jobs.splice(k, 1) } // 接續：已完成的場次不重跑
const src = fs.readFileSync(path.join(ROOT, 'tools/p1m/page.js'), 'utf8'), t0 = Date.now(); let i = 0, n = 0
import net from 'node:net'
for (const q of [P, P + 1, ...Array.from({ length: W }, (_, w) => P + 2 + w)]) await new Promise((r) => { const s = net.connect(q, '127.0.0.1'); s.on('connect', () => { console.log(`埠 ${q} 已有人用，停止`); process.exit(2) }); s.on('error', () => r()) }) // 不碰別條線的瀏覽器與資料庫
const boots = []
async function worker(w) {
    const b = await boot({ ports: { db: P, web: P + 1, cdp: P + 2 + w }, share: w ? 0 : null, name: '量測' + '甲乙丙丁戊己庚辛壬癸子丑寅卯'[w], limit: 1500000, wait: 60000 }); boots.push(b)
    await b.c.send('Runtime.evaluate', { expression: src })
    while (i < jobs.length) { const j = jobs[i++]; let r; try { r = await evaluate(b.c, `window.p1mRun(${JSON.stringify(j)})`) } catch (e) { r = { ...j, err: String(e.message || e).slice(0, 200) } } fs.appendFileSync(out, JSON.stringify(r) + '\n'); n++ }
}
const first = worker(0); await new Promise((r) => setTimeout(r, 4000))
await Promise.all([first, ...Array.from({ length: W - 1 }, (_, w) => worker(w + 1).catch((e) => console.log('瀏覽器', w + 1, '沒有啟動，其他繼續：', String(e.message).slice(0, 80))))])
boots.reverse().forEach((b) => b.kill()); console.log(`${n} 場，${Math.round((Date.now() - t0) / 1000)} 秒`); process.exit(0)
