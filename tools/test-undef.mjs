// 用戶端程式有沒有用到「沒有宣告」的識別字（例如一條線刪掉的東西，另一條線還在用）。執行到那一行才會出錯，畫面測試不一定走得到。
//   node tools/test-undef.mjs　　掃描 src/*.js（不含第三方檔案）
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const r = spawnSync(process.execPath, ['--expose-internals', path.join(HERE, 'undef-scan.cjs'), path.join(HERE, '..', 'src')], { encoding: 'utf8' })
if (r.status !== 0) { console.error(r.stderr); process.exit(1) }
const OKS = new Set(['OL_LAUNCH', 'OL_DYE', 'OL_JOBADV', 'OLNames', 'HTMLImageElement']) // 其他檔案掛在 window 上的
const bad = r.stdout.split(/\r?\n/).filter((l) => l && !/\.umd\.js|\.min\.js/.test(l) && !OKS.has(l.split(' ')[1]))
for (const l of bad) console.log('✗ ' + l)
console.log(bad.length ? `✗ ${bad.length} 項` : '✓ 沒有用到未宣告的識別字'); process.exit(bad.length ? 1 : 0)
