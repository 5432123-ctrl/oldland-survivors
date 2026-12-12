// 法師二轉設定更新檔的驗證（本機 PGlite：node tools/pg-mock.mjs 54332 起好後執行 node tools/test-adv-mage-patch.mjs）
// 從 197b642（套用前）的 loot-beta.sql／loot.sql 出發：套用 patch-adv-mage.sql == 3ce1f9c 產生的設定；可重複套用；還原檔只拿掉 adv／nodes、保留 base。跑完把本機設定放回原樣。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
const SQL = async (q) => { const r = await fetch('http://localhost:54332/__sql', { method: 'POST', body: JSON.stringify({ q }) }); const t = await r.text(); try { return JSON.parse(t) } catch { return t } }
const get = (rev, f, k) => { const s = execSync(`git show ${rev}:supabase/${f}`).toString(); const key = `('${k}', '`; let i = s.indexOf(key) + key.length, j = i; for (;;) { j = s.indexOf("'", j); if (s[j + 1] === "'") { j += 2; continue } break } return JSON.parse(s.slice(i, j).replace(/''/g, "'")) }
const oldB = get('197b642', 'loot-beta.sql', 'loot_beta'), newB = get('3ce1f9c', 'loot-beta.sql', 'loot_beta'), oldL = get('197b642', 'loot.sql', 'loot'), newL = get('3ce1f9c', 'loot.sql', 'loot')
const esc = (o) => JSON.stringify(o).replace(/'/g, "''")
const cur = async () => Object.fromEntries((await SQL(`select k, v from public.game_config where k in ('loot','loot_beta')`)).map((r) => [r.k, typeof r.v === 'string' ? JSON.parse(r.v) : r.v]))
const eq = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b)); const sort = (o) => Array.isArray(o) ? o.map(sort) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sort(o[k])])) : o
const save = await cur()
const strip = (s) => s.split(/\r?\n/).filter((l) => !l.startsWith('--') && l.trim() && l.trim() !== 'begin;' && l.trim() !== 'commit;')
const run = async (file) => { for (const l of strip(fs.readFileSync(file, 'utf8'))) { const r = await SQL(l); if (r && r.error) throw new Error(file + ': ' + JSON.stringify(r).slice(0, 300)) } }
let ok = 0, bad = 0; const ck = (n, c) => { console.log((c ? '✓ ' : '✗ ') + n); c ? ok++ : bad++ }
await SQL(`update public.game_config set v = '${esc(oldB)}'::jsonb where k = 'loot_beta'`); await SQL(`update public.game_config set v = '${esc(oldL)}'::jsonb where k = 'loot'`)
await run('supabase/patch-adv-mage.sql'); let c = await cur()
ck('套用後 loot_beta 與新版 loot-beta.sql 完全相同', eq(c.loot_beta, newB))
const expL = JSON.parse(JSON.stringify(oldL)); for (const k of ['archmage', 'warlock', 'cleric']) expL.job.base[k] = 'mage'
ck('套用後 loot 只多 job.base 三個職業', eq(c.loot, expL)); ck('正式 loot 沒有法師二轉的 job.adv／nodes', !['archmage', 'warlock', 'cleric'].some((k) => (c.loot.job.adv || {})[k] || (c.loot.job.nodes || {})[k]))
ck('loot 的 job.base 與新版 loot.sql 一致', eq(c.loot.job.base, newL.job.base))
await run('supabase/patch-adv-mage.sql'); c = await cur(); ck('重複套用結果不變', eq(c.loot_beta, newB) && eq(c.loot, expL))
await run('supabase/patch-adv-mage-rollback.sql'); c = await cur()
const expB = JSON.parse(JSON.stringify(newB)); for (const k of ['archmage', 'warlock', 'cleric']) { delete expB.job.adv[k]; delete expB.job.nodes[k] }
ck('還原後 loot_beta 沒有法師二轉 adv／nodes、保留 base（伺服器拒絕出征）', eq(c.loot_beta, expB)); ck('還原不動 loot', eq(c.loot, expL))
ck('還原後騎士二轉設定不變', eq(c.loot_beta.job.adv.paladin, newB.job.adv.paladin) && eq(c.loot_beta.job.nodes.darkknight, newB.job.nodes.darkknight))
await run('supabase/patch-adv-mage.sql'); c = await cur(); ck('還原後再套用回到新版', eq(c.loot_beta, newB))
await SQL(`update public.game_config set v = '${esc(save.loot_beta)}'::jsonb where k = 'loot_beta'`); await SQL(`update public.game_config set v = '${esc(save.loot)}'::jsonb where k = 'loot'`)
console.log(`\n${ok}／${ok + bad} 通過`)
