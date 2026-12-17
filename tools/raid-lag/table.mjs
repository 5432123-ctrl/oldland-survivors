// 把多個量測結果 JSON 排成一張比較表（markdown）：node tools/raid-lag/table.mjs <資料夾> [名稱前綴…] [--trim 8]
// 每列＝一次量測；欄位以「主控端」「隊員中最差的一位」分開，方便看出主控端效能不足有沒有拖慢隊員。
import fs from 'node:fs'
import path from 'node:path'
import { summarize } from './analyze.mjs'
const dir = process.argv[2], pre = process.argv.slice(3).filter((a) => !a.startsWith('--'))
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && (!pre.length || pre.some((p) => f.startsWith(p)))).sort()
const f1 = (x) => (x == null ? '–' : typeof x === 'number' ? (Math.abs(x) >= 100 ? Math.round(x) : +x.toFixed(1)) : x)
const rows = []
for (const f of files) {
    let s; try { s = summarize(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) } catch (e) { continue }
    if (!s.inst.length || s.inst.every((o) => o.fps == null)) continue
    const H = s.inst[0], M = s.inst.filter((o) => o !== H) // H＝1 號（房主，原本的主控端；弱裝置實驗都放在 1 號或 4 號）
    const worst = (g, k) => (M.length ? Math.max(...M.map((o) => g(o) ?? 0)) : null)
    const ages = Object.values(s.age), acks = Object.values(s.ack || {}), be = Object.values(s.bossErr)
    const rxms = (o) => Object.values(o.rx).reduce((a, b) => a + b.msPerSec, 0)
    rows.push([f.replace('.json', ''), s.args.N, (s.args.cpu || []).slice(0, s.args.N).join('/'), (s.args.nets || []).slice(0, s.args.N).join('/'), s.args.TOWN || 0, (s.args.voice || []).slice(0, s.args.N).join(''),
        f1(H.fps), f1(H.frame.p95), f1(H.slow.gt50), f1(H.jsCost.mean), f1(rxms(H)), H.sSendGap ? H.sSendGap.p95 : '–', H.sSendGap ? H.sSendGap.max : '–',
        f1(M.length ? Math.min(...M.map((o) => o.fps)) : null), f1(worst((o) => o.frame.p95)), f1(worst((o) => o.slow.gt50)), f1(M.length ? Math.max(...M.map(rxms)) : null),
        f1(worst((o) => o.sRecvGap && o.sRecvGap.p95)), f1(worst((o) => o.sRecvGap && o.sRecvGap.max)), f1(worst((o) => o.sRecvGap && o.sRecvGap.over250)),
        f1(ages.length ? Math.max(...ages.map((a) => a.p50)) : null), f1(ages.length ? Math.max(...ages.map((a) => a.p95)) : null), f1(ages.length ? Math.max(...ages.map((a) => a.max)) : null),
        f1(acks.length ? Math.max(...acks.map((a) => a.p50)) : null), f1(acks.length ? Math.max(...acks.map((a) => a.p95)) : null),
        f1(be.length ? Math.max(...be.map((b) => b.rendered_px.p95)) : null), s.final.map((x) => (x && x.host ? 'H' : '-')).join('') + (s.hostSwitch ? ' 換過主控' : '')])
}
const hdr = ['run', 'N', 'cpu×', '網路', '城鎮人', '語音', '主控 FPS', '主控 幀p95', '主控 >50ms%', '主控 JS/幀', '主控 收包ms/s', '主控 S送出p95', '主控 S送出max', '隊員最低 FPS', '隊員 幀p95', '隊員 >50ms%', '隊員 收包ms/s', '隊員 收S間隔p95', '收S間隔max', '收S>250ms次', '戰況年齡p50', '年齡p95', '年齡max', '出手→血條p50', 'p95', '王位置誤差p95px', '結束時主控']
console.log('| ' + hdr.join(' | ') + ' |\n|' + hdr.map(() => '---').join('|') + '|')
for (const r of rows) console.log('| ' + r.join(' | ') + ' |')
