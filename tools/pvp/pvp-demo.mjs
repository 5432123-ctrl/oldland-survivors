// 競技場特效驗收用的示範回放（只給開發用，不會部署）：每個職業各產生幾場 AI 對 AI 的回放檔（.olr），
//   合起來涵蓋這個職業的全部招式（一轉 6 招分兩套出征配置、二轉 4 招＋混搭一轉招式）與能量技。
//   用法：node tools/pvp/pvp-demo.mjs <輸出資料夾> [職業…]　→ 每場一個 <職業>-<n>.olr，另有 index.json（每場用到的招式）
//   回放檔用遊戲裡「戰報 → 匯入回放」就能播放；匯入的回放不上傳、不影響排名。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const S = await import(pathToFileURL(path.join(ROOT, 'tools/sim-pvp.mjs')).href)
const P = globalThis.OL_PVP, EV = P.EV
const out = process.argv[2]; if (!out) { console.error('用法：node tools/pvp/pvp-demo.mjs <輸出資料夾> [職業…]'); process.exit(1) }
const only = process.argv.slice(3)
fs.mkdirSync(out, { recursive: true })
const index = {}
for (const c of P.CLSK) {
    if (only.length && !only.includes(c)) continue
    const adv = P.bcOf(c) !== c, T = S.TIERS[adv ? 4 : 2], want = new Set([P.CLS[c].start, P.CLS[c].ult, ...(adv ? P.KIT_ADV[c] : P.KIT_BASE[c])]), seen = new Set(), files = []
    for (let i = 0; i < 12 && [...want].some((k) => !seen.has(k)); i++) {
        const init = { a: S.buildFor(c, T, i), d: S.buildFor(c, T, i + 1) }; init.a.n = P.CLS[c] ? c + ' 甲' : c; init.d.n = c + ' 乙'
        const r = P.run(init, 9001 + i * 77 + P.CLSK.indexOf(c) * 13, null, { aiA: true })
        const used = new Set(); for (const t of r.rep.ev) for (const e of t[1]) if (e[0] === EV.CAST || e[0] === EV.BUFF || e[0] === EV.ULT || e[0] === EV.ZNEW) used.add(e[0] === EV.ZNEW ? e[3] : e[2])
        const fresh = [...used].filter((k) => want.has(k) && !seen.has(k)); if (!fresh.length) continue
        for (const k of used) seen.add(k)
        const name = `${c}-${files.length + 1}.olr`, data = zlib.deflateRawSync(JSON.stringify(r.rep)).toString('base64')
        fs.writeFileSync(path.join(out, name), JSON.stringify({ olr: 1, id: '', at: null, data }))
        files.push({ file: name, sec: Math.round(r.res.t / P.HZ), skills: [...used].sort() })
    }
    index[c] = { files, missing: [...want].filter((k) => !seen.has(k)) }
    console.log(c.padEnd(13), files.length, '場', index[c].missing.length ? '沒用到：' + index[c].missing.join(' ') : '全部招式都有')
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1))
