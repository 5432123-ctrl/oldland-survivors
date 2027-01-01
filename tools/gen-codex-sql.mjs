// 把 src/codexdef.js 的收藏內容寫進 supabase/schema.sql 的 @codex-data 區塊（game_config 'codex' 的 sets／ranks／qp／em）：
//   node tools/gen-codex-sql.mjs [--check]
// 伺服器只需要登錄資格與點數（每一格要哪一種裝備、最低強化等級）和階級獎勵；名稱與永久能力只有用戶端用（能力由用戶端依完成的藏品組計算，和魂魄收藏相同）。
import fs from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
require('../src/codexdef.js')
const D = globalThis.OL_CODEX, F = new URL('../supabase/schema.sql', import.meta.url)
export const codexCfg = () => ({ v: D.v, qp: D.qp, em: D.em,
    sets: Object.fromEntries(Object.entries(D.sets).map(([id, s]) => [id, { vol: s.vol, cat: s.cat, s: s.s }])),
    ranks: D.ranks.map((r) => ({ id: r.id, p: r.p, name: r.name, rw: r.rw })) })
export const codexSql = () => `update public.game_config set v = v || '${JSON.stringify(codexCfg()).replace(/'/g, "''")}'::jsonb, updated_at = now() where k = 'codex';`
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
    const raw = fs.readFileSync(F, 'utf8'), nl = raw.includes('\r\n') ? '\r\n' : '\n'
    const re = /(-- @codex-data-begin\r?\n)[\s\S]*?(-- @codex-data-end)/
    if (!re.test(raw)) { console.error('找不到 @codex-data 區塊'); process.exit(1) }
    const out = raw.replace(re, (m, a, b) => a + codexSql() + nl + b)
    if (process.argv.includes('--check')) { const same = out === raw; console.log(same ? '✓ schema.sql 的收藏內容和 src/codexdef.js 相同' : '✗ schema.sql 的收藏內容過期了：請重跑 node tools/gen-codex-sql.mjs'); process.exit(same ? 0 : 1) }
    fs.writeFileSync(F, out); console.log('已寫入', Object.keys(D.sets).length, '個藏品組、', D.ranks.length, '個階級')
}
