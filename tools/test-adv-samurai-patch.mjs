// 武士二轉設定更新檔的驗證（本機 PGlite：node tools/pg-mock.mjs 54332 起好後執行 node tools/test-adv-samurai-patch.mjs）
// 從 48ea7c0（套用前，弓手二轉已上 Beta）的 loot-beta.sql／loot.sql 出發：套用 patch-adv-samurai.sql == 目前 supabase/ 裡產生的設定；可重複套用；
// 還原檔只拿掉 adv／nodes、保留 base；騎士、法師、弓手二轉不受影響。跑完把本機設定放回原樣。
import { execSync } from 'node:child_process'
import fs from 'node:fs'
const SQL = async (q) => { const r = await fetch('http://localhost:54332/__sql', { method: 'POST', body: JSON.stringify({ q }) }); const t = await r.text(); try { return JSON.parse(t) } catch { return t } }
const get = (rev, f, k) => { const s = rev ? execSync(`git show ${rev}:supabase/${f}`).toString() : fs.readFileSync('supabase/' + f, 'utf8'); const key = `('${k}', '`; let i = s.indexOf(key) + key.length, j = i; for (;;) { j = s.indexOf("'", j); if (s[j + 1] === "'") { j += 2; continue } break } return JSON.parse(s.slice(i, j).replace(/''/g, "'")) }
const OLD = process.argv[2] || '48ea7c0', NEW = process.argv[3] || '' // NEW 空白 = 工作目錄裡的檔案
const oldB = get(OLD, 'loot-beta.sql', 'loot_beta'), newB = get(NEW, 'loot-beta.sql', 'loot_beta'), oldL = get(OLD, 'loot.sql', 'loot'), newL = get(NEW, 'loot.sql', 'loot')
const esc = (o) => JSON.stringify(o).replace(/'/g, "''")
const cur = async () => Object.fromEntries((await SQL(`select k, v from public.game_config where k in ('loot','loot_beta')`)).map((r) => [r.k, typeof r.v === 'string' ? JSON.parse(r.v) : r.v]))
const eq = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b)); const sort = (o) => Array.isArray(o) ? o.map(sort) : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sort(o[k])])) : o
const save = await cur()
const strip = (s) => s.split(/\r?\n/).filter((l) => !l.startsWith('--') && l.trim() && l.trim() !== 'begin;' && l.trim() !== 'commit;')
const run = async (file) => { for (const l of strip(fs.readFileSync(file, 'utf8'))) { const r = await SQL(l); if (r && r.error) throw new Error(file + ': ' + JSON.stringify(r).slice(0, 300)) } }
let ok = 0, bad = 0; const ck = (n, c) => { console.log((c ? '✓ ' : '✗ ') + n); c ? ok++ : bad++ }
await SQL(`update public.game_config set v = '${esc(oldB)}'::jsonb where k = 'loot_beta'`); await SQL(`update public.game_config set v = '${esc(oldL)}'::jsonb where k = 'loot'`)
await run('supabase/patch-adv-samurai.sql'); let c = await cur()
ck('套用後 loot_beta 與新版 loot-beta.sql 完全相同', eq(c.loot_beta, newB))
const expL = JSON.parse(JSON.stringify(oldL)); for (const k of ['kensei', 'asura']) expL.job.base[k] = 'swordsman'
ck('套用後 loot 只多 job.base 兩個職業', eq(c.loot, expL)); ck('正式 loot 沒有武士二轉的 job.adv／nodes', !['kensei', 'asura'].some((k) => (c.loot.job.adv || {})[k] || (c.loot.job.nodes || {})[k]))
ck('loot 的 job.base 與新版 loot.sql 一致', eq(c.loot.job.base, newL.job.base))
await run('supabase/patch-adv-samurai.sql'); c = await cur(); ck('重複套用結果不變', eq(c.loot_beta, newB) && eq(c.loot, expL))
await run('supabase/patch-adv-samurai-rollback.sql'); c = await cur()
const expB = JSON.parse(JSON.stringify(newB)); for (const k of ['kensei', 'asura']) { delete expB.job.adv[k]; delete expB.job.nodes[k] }
ck('還原後 loot_beta 沒有武士二轉 adv／nodes、保留 base（伺服器拒絕出征）', eq(c.loot_beta, expB)); ck('還原不動 loot', eq(c.loot, expL))
ck('還原後騎士、法師、弓手二轉設定不變', eq(c.loot_beta.job.adv.paladin, newB.job.adv.paladin) && eq(c.loot_beta.job.nodes.darkknight, newB.job.nodes.darkknight) && eq(c.loot_beta.job.adv.archmage, newB.job.adv.archmage) && eq(c.loot_beta.job.nodes.cleric, newB.job.nodes.cleric) && eq(c.loot_beta.job.adv.sharpshooter, newB.job.adv.sharpshooter) && eq(c.loot_beta.job.nodes.bloodarcher, newB.job.nodes.bloodarcher))
ck('套用前後其他二轉設定完全相同', eq(oldB.job.nodes.warlock, newB.job.nodes.warlock) && eq(oldB.job.nodes.sharpshooter, newB.job.nodes.sharpshooter) && eq(oldB.job.nodes.bloodarcher, newB.job.nodes.bloodarcher) && eq(oldB.job.adv, Object.fromEntries(Object.entries(newB.job.adv).filter(([k]) => !['kensei', 'asura'].includes(k)))))
await run('supabase/patch-adv-samurai.sql'); c = await cur(); ck('還原後再套用回到新版', eq(c.loot_beta, newB))
await SQL(`update public.game_config set v = '${esc(save.loot_beta)}'::jsonb where k = 'loot_beta'`); await SQL(`update public.game_config set v = '${esc(save.loot)}'::jsonb where k = 'loot'`)
console.log(`\n${ok}／${ok + bad} 通過`)
